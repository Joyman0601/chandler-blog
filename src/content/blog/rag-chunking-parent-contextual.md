---
title: "RAG 分块切小了，丢掉的标题怎么找回来"
description: "同一句「点击申请」，可能在讲请假，也可能在讲报销。我把分块、检索和生成拆开处理，用标题定位小块，命中后再回填父块，最后区分单测验证了什么、召回效果还缺什么。"
pubDate: 2026-06-26
tags: ["Java", "Spring Boot", "RAG", "分块", "向量检索", "Contextual Retrieval"]
series: "rag"
seriesLabel: "RAG 项目"
seriesOrder: 4
---

> 一句话总结：检索时用小块定位，生成时按需回填父块。给向量加的定位说明单独处理，让用户点开的引用仍然是原文。

## 0. 切在「退款政策」和正文之间

假设一篇 FAQ 的第 600 个字符正好落在「退款政策」这个标题前后。读者向上看两行就知道接下来讲什么，检索拿到的却可能只有一句「七天内可以申请」。

我先前把心思放在[混合检索和精排](/blog/llm-learn/02-rag-retrieval-quality/)上。回头看入库代码，切分时根本没读文档结构。下面是固定窗口的简化写法，约定 `0 <= overlap < chunkSize`。

```java
// chunkSize = 600，overlap = 100
int start = 0;
while (start < text.length()) {
    int end = Math.min(start + chunkSize, text.length());
    chunks.add(text.substring(start, end));
    if (end == text.length()) break;
    start = end - overlap;
}
```

最后一块必须先判断是否到达末尾。长度恰好是 600 时，第一块就读完了。如果先回退 100，起点会反复停在 500。[项目实现](https://github.com/Joyman0601/RAG/blob/eb7310fba759eeb20cfc4a8dfac96c55fcec17a0/src/main/java/com/yhl/rag/chunk/FixedWindowSplitter.java#L50-L58)也在回退前退出。

重叠能补回一小段前文，却保证不了每个片段都带标题。把窗口调得很大，又容易把好几个话题混在一起。于是我把这个选择拆成三件事。在哪里切，检索时给片段加什么信息，生成时再补回多少原文。

## 1. 分块策略可插拔

第一步先把「只有一种分块」改成「可以换」。新建 `com.yhl.rag.chunk` 包，核心是一个接口：

```java
public interface TextSplitter {
    ChunkStrategy strategy();
    ChunkResult split(String documentId, String filename, String text, ChunkConfig config);
}
```

`ChunkResult` 同时返回 `List<DocumentChunk> children`（子块）和 `List<ParentBlock> parents`（父块）。三个实现：

- **`FixedWindowSplitter`** 保留旧窗口和编号规则，默认仍走这条路。增量索引依赖稳定的 chunkId，同一份输入重新切分要能对上。
- **`MarkdownSplitter`**：按 `#` / `##` / … 标题切 section，每个有正文的 section 当成一个独立父块；子块在 section 内按固定窗口切，并在正文前加**标题面包屑**（`标题：安装 > 环境要求\n<正文>`）帮助检索定位。
- **`SemanticSplitter`**：句子切分 → 逐句 embedding → 相邻句 cosine 跌破阈值处断块，让语义连续的句子留在同一子块。

`ChunkingService` 按 `config.strategy()` 取对应 splitter，新增策略只要注册一处。配置：

```yaml
rag:
  chunk:
    strategy: FIXED            # FIXED | MARKDOWN | SEMANTIC
    parent-document:
      enabled: false           # 开启后检索回填父块
    semantic:
      threshold: 0.6           # 相邻句断块阈值，仅 SEMANTIC
```

这里有个我比较在意的细节：**公开的 `chunkText(...)` API 永远走 FIXED，不读 strategy**。因为有存量调用方和测试直接调它，我不想让它的行为随配置漂移——策略切换只在入库主链路里生效。

## 2. 命中一句话，给模型看一整节

比如一次检索命中了「七天内可以申请」和「逾期不予受理」。如果它们同属退款政策这一节，模型只需要读一遍完整条款。检索命中的两个子块可以很短，交给模型的父块可以很长。

我考虑过两种存法。

- **反贴**：把父块正文复制进每个子块。简单，但冗余——一个父块切 N 个子块，正文就存 N 份。
- **独立父块存储**（我选的）：子块只存一个 `parentId`，父块正文放在独立的 store 里；检索命中后按 `parentId` 回查父块。无冗余，父块更新也只动一处。

独立存储少写了重复正文，代价是读的时候要回查，删文档、换版本时还得同步处理父块。实现里有下面几个落点。

- `ParentBlock`：parentId / documentId / content / version + 和子块对齐的租户、权限元数据。
- `ParentStore` 接口，两套实现按 `vectorstore.backend` 装配，跟之前 [pgvector 那篇](/blog/rag-pgvector-migration/) 里 `VectorStore` 的开关装配是同一套路：
  - `InMemoryParentStore`（默认）；
  - `JdbcParentStore`（pgvector），新建 `document_parent` 表，权限列对齐 `document_chunk`，方便复用同样的 SQL 过滤。
- `document_chunk` 加一个 `parent_id` 列，让子块的 parentId 在 pgvector 后端也能往返（回填时要用）。
- 入库时父块写 store、子块带 parentId；删除 / 换版本时同步删父块，不留孤儿。

回填发生在问答的 `buildContext`：

```text
命中子块：
  c1（parentId=p1）
  c2（parentId=p1）
  c3（无父块）
    ↓
上下文：
  父块 p1 正文
  （只出现一次，按 parentId 去重）
  + c3 原文
sources：
  [c1, c3]
  仍指向命中的子块，
  可追溯到精确命中点
```

这里有两套去重规则要分开看。`c1`、`c2` 都指向 `p1`，生成时只拼一次父块。引用列表里留下的是代表这次命中的 `c1` 和没有父块的 `c3`。用户点开引用，看到的仍是定位到的那一小段。

## 3. Contextual Retrieval：给小块补回被切掉的语境

父块能在命中之后补语境。可要是小块压根没被召回，回填就没有机会发生。比如下面两句。

- 子块正文是「需要 JDK 17 及以上。」——这属于「安装 / 环境要求」还是「升级 / 兼容性」？光看这一句，向量里分不出来，query「安装前要准备什么」可能就召不回它。
- 子块正文是「点击右上角『申请』按钮提交。」——申请什么？请假、报销还是离职？指代信息在父块标题里，子块自己丢了。

我参考了 Anthropic 的 [Contextual Retrieval](https://www.anthropic.com/news/contextual-retrieval)。先让模型根据父章节或全文给这句话写一行定位说明，比如「本片段说明请假流程中的提交步骤」。把这行放在正文前面，一起算向量。能否让我的检索效果变好，还需要同一批题的对照。

我新建了一个 `ContextualEnricher`，职责单一：

```java
// 返回待 embedding 文本：成功时为「定位前缀 + \n + 原文」，否则原文不变
String buildEmbeddingText(String content, String contextSource);
```

调 LLM 的方式我刻意贴合了之前 [Prompt Caching 那篇](/blog/rag-prompt-caching/) 的机制：

```text
system（instructions）
  固定任务说明
  + contextSource（父块/全文）
  cache_control 注入在这块
user（input）
  该子块正文
output
  ≤50 字定位说明
```

我把同一父块的内容放进 `system`，变化的子块放进 `user`。这样前缀有机会复用。按[这次缓存实验](/blog/rag-prompt-caching/)用的配置，前缀至少需要 1024 个 token。短章节可能达不到门槛，改用全文又会增加第一次写入的成本。实际省多少，要看返回用量里的写入和命中数。

两个我守得很死的约束：

- **只改 embedding 的输入，不改展示**。`embeddingText` 是个临时变量，不落库；`chunk.content` 保持原文。回填给 LLM、返回给前端的 source，都是干净的原文——前缀只为向量服务，绝不污染内容。所以我连 `DocumentChunk` 的字段都没加。这样做的代价是 BM25 用不上这段前缀：BM25 在应用层对 `chunk.content` 打分，而前缀只进了向量。Anthropic 原文是 embedding 和 BM25 两路都加前缀（他们叫 Contextual Embeddings 和 Contextual BM25），两路都加时检索失败率降得更多。我这里只做了向量那一路；想补 BM25，就得把前缀落库，单独存一列给 BM25 用，展示时仍用原文。
- **失败就降级**。开关关 / 没有 client / 子块或上下文为空 / LLM 抛异常 / 返回空串，全部回退成「不加前缀、直接用原文」，绝不让一次 LLM 抖动卡死整个入库。这个降级理念和我之前的单轮 query 改写是一致的。

## 4. 旧用例通过，说明了什么

这轮一口气加了三个功能，我给自己定的底线还是那条：**默认什么都不开，现有测试一个不挂。**

- 三个开关默认都是关 / FIXED：`strategy=FIXED`、`parent-document.enabled=false`、`contextual.enabled=false`。默认配置下，入库链路逐字节等同改造前。
- 新功能全部是「新增类 + 新增接口实现」，没去改老类的行为；构造器都保留了无依赖的重载，存量测试一行不用动。
- 每个功能先 TDD 写测试再实现：FixedWindow 行为/ID 稳定、Markdown 标题切分 + 面包屑 + 超长 section 回退、Semantic 断块（用假 EmbeddingClient 注入，不依赖真端点）、父块回填 + 去重、Contextual 前缀拼接 + 缓存前缀注入 + 失败降级……

跑下来分块 +17、Contextual +8 个测试，全量 **135 通过 / 0 失败**（加上后面多模态、多轮两轮，最终到 167）。

## 5. 还缺一次同题对照

比较时要固定题集、语料和检索模式，分别测固定窗口、Markdown 加父块、再加定位前缀这三组，观察 Hit@K、上下文精度和召回率。这轮还没有这组数据。最初的 26 题只有弱标注，后来的[评估记录](/blog/rag-evaluation/)也区分了已跑的指标和待验证的部分。

单测级已经确证的行为：MARKDOWN 对 `# 安装 / ## 环境要求 / ## 下载` 切出 3 个有正文的 section → 3 父块 3 子块、子块带面包屑、parentId 正确；超长 section 回退为多子块共享同一父块；SEMANTIC 在相似度跌破阈值处断块；回填按 parentId 去重、sources 指向子块；MARKDOWN 入库后 parentId 能在 ParentStore 查到、删文档时父块同步清除。

## 6. 拿一条没答好的问题倒推

召回列表里没有目标片段，先看分块边界和送去算向量的文本。片段找到了却只剩半句话，再看父块是否回填。答案能读懂但点开引用对不上，就去比 `sources` 和命中的子块。三种情况要查的代码分别在 `TextSplitter`、`ContextualEnricher`、`ParentStore` 和组装上下文的地方。

[下一篇](/blog/rag-multimodal/)把同一个问题换成了图片。要是向量连红图和蓝图都分不出来，改检索参数还有多少用？
