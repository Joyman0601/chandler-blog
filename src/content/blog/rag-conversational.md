---
title: "「它的内存呢？」把上一轮的主语还给检索器"
description: "12 组追问在 51 篇文档里找答案。直接检索命中 6 组，结合历史改写命中 12 组。还有一组关键对照，我当时没跑。"
pubDate: 2026-06-26
tags: ["Java", "Spring Boot", "RAG", "多轮对话", "Query 改写", "指代消解"]
series: "rag"
seriesLabel: "RAG 项目"
seriesOrder: 6
---

> 一句话总结：把「它」换回「ThinkPad X1」，检索器才知道该找哪台电脑。我把补全后的句子交给检索器，会话里仍然存用户的原话。

## 0. 两句话分开看，第二句少了什么

我项目里早就有[单轮 query 改写](/blog/llm-learn/05-advanced-rag-patterns/)（`QueryRewriterService.rewrite(String)`），但它只看当前这一句。问题出在多轮对话的追问上：

- 第 1 轮：「ThinkPad X1 的价格是多少？」→ 答「9999 元」。
- 第 2 轮：「**它的**内存呢？」

检索器只拿到第二句。库里只要有几台电脑的配置表，每一台都能回答「内存呢」。上一句里最值钱的是型号，改写时我想保住它，让检索器拿到「ThinkPad X1 的内存大小」。

还有个连带问题：**历史会无限增长**。对话几十轮后，把全部历史塞进改写 prompt 又贵又超长。所以超过阈值时要把早期轮次**压成摘要**，只留最近 N 轮原文 + 一段滚动摘要。

## 1. 架构：在单轮改写上加一层

我没有另起炉灶，而是复用现有的 `QueryRewriterService`（它已经持有 `LlmClient` 和配置），加两个方法：

```java
// 结合历史的指代消解改写。会话关 / 总开关关 / 历史空 → 回退单轮 rewrite(question)；失败降级原问题。
String rewrite(String question, ConversationHistory history);

// 把已有摘要 + 较早轮次压成新摘要。无可压缩轮次 → 返回原摘要；LLM 失败/空 → 返回 null。
String summarizeHistory(String existingSummary, List<ConversationTurn> turnsToSummarize);
```

会话历史我新建了一个**轻量内存 store**，而不是复用退款 Agent 那套 `ConversationState`：

```java
ConversationTurn(userMessage, assistantMessage)        // 一轮问答
ConversationHistory(summary, recentTurns)              // 滚动摘要 + 最近若干轮原文
ConversationHistoryStore                               // ConcurrentHashMap, key = userId:conversationId
```

为什么不复用 `ConversationState`？它是退款 Agent 的会话态（currentOrderId / pendingConfirmationId / lastTool），字段和「问答轮历史」语义对不上，硬塞会把两个领域耦在一起。各管各的更干净。

改写时喂给 LLM 的 user 消息长这样：

```
对话历史摘要：
<summary>                ← 仅当有摘要时

最近对话：
用户：ThinkPad X1 的价格是多少
助手：ThinkPad X1 售价 9999 元

当前追问：它的内存呢
```

system 是固定的对话式改写说明，LLM 只输出改写后的 query，比如「ThinkPad X1 的内存大小」。

## 2. 接入问答链路：客户端只多带一个 conversationId

`RagAskService` 新增 `ask(question, conversationId, debug)`，旧的 `ask(question)` 委派进来传 `conversationId=null`（零回归）。核心逻辑：

```
conversational = 会话开关开 && conversationId 非空
retrievalQuery = conversational
    ? rewrite(question, store.get(userId, conversationId))   // 指代消解
    : rewrite(question)                                       // 单轮（与改造前完全一致）
... 检索 + 生成 ...
if (conversational) recordTurn(userId, conversationId, question, answer)  // 自动记录本轮
```

我比较满意的一点是**自动记录**：拿到 `conversationId` 且会话开着时，`ask` 在成功生成答案后会自动把 `(question, answer)` 追加进 store，下一轮就能用来指代消解。**客户端每轮只需要带同一个 conversationId**，不用额外调任何记录接口。Controller 那边也只多透传一个字段。

**历史压缩**放在 `recordTurn` 里：追加后如果累计轮数超过 `summary-threshold`，就把最旧的几轮交给 `summarizeHistory` 压成摘要，只保留最近 `history-turns` 轮原文。

配置嵌在 `query-rewrite` 下，做成分层开关：

```yaml
rag:
  query-rewrite:
    enabled: false                  # 单轮改写总开关
    conversation:
      enabled: false                # 多轮指代消解，需上面 enabled=true 作前提
      history-turns: 5              # 改写纳入 & 压缩后保留的最近轮数
      summary-threshold: 10         # 累计超过此轮数触发早期轮摘要
```

## 3. 不传会话 ID 时走哪条路

默认 `conversation.enabled=false`，`ask` 永不触碰 store，检索 query 走 `rewrite(question)`，与改造前逐字节一致。开启后任一不利条件都降级到「更弱但正确」的行为：

| 条件 | 行为 |
| --- | --- |
| 会话开关关 / 总开关关 | 回退单轮 `rewrite(question)` |
| 无 conversationId / 空历史 | 回退单轮改写（首轮天然无历史，即走此路） |
| 改写 LLM 抛异常 / 返回空 | 降级返回**原追问** |
| 摘要 LLM 抛异常 / 返回空 | 放弃本次压缩、**保留完整历史** |

有两个降级我想强调一下，因为它们体现了「宁可弱一点也别出错」的取舍：

- **改写失败返回原追问**，而不是报错中断——大不了这一轮检索差点，对话不能断。
- **摘要失败就放弃压缩、保留完整历史**。压缩本质是「删原文换摘要」，如果摘要没生成成功就把原文删了，等于凭空丢上下文。宁可让历史暂时偏长（下一轮再试压缩），也绝不丢信息。

这个降级理念和我之前的单轮改写、[Contextual Retrieval](/blog/rag-chunking-parent-contextual/) 是一脉相承的：增强类功能失败时，回退到「未增强」的正确路径。

## 4. 12 组追问，原样检索漏了 6 组

这次只看第二轮的前三条结果里有没有目标文档。第一轮用来建立历史，不计入分母。

项目里原有的评估集都是单轮问题，量不了多轮，所以我另建了 `conversational-questions.json`——**12 组「指代追问对」**：turn-1 自包含建立实体（「病假需要提交什么材料？」），turn-2 用代词/省略追问同一实体（「那它的工资怎么算？」），期望文档是同一篇。

harness（`ConversationalRetrievalHarnessTest`）入库 51 篇真实语料后，对每组：先真实跑 turn-1 拿到答案写进会话历史，再对 turn-2 比两条检索路径的 Hit@3——

- **baseline**：turn-2 原样检索（指代没消解）；
- **treatment**：用历史做对话式改写，把指代消解成自包含 query 再检索。

结果（语料 51 篇 / 12 组 / top-K=3）：

| 路径 | turn-2 Hit@3 | 命中数 |
| --- | --- | --- |
| baseline（追问原样检索） | 50.0% | 6/12 |
| **treatment（会话改写后检索）** | **100.0%** | **12/12** |

指代消解把追问轮的检索命中率 **+50pp**（pp 指百分点）。6 个 baseline 漏召的，正是代词最重的那几个追问——「那它的工资」「它需要上传什么证明」「那男员工的呢」「它需要经过谁审批」……改写成「病假期间的工资计算方式」「男员工陪产假有多少天」这种自包含 query 后，全部召回。

这里少了一列。原有系统已经会改写单句，我却把追问原文当了基线。**多命中 6 组**是整套改写相对原文检索的差距。要量出历史本身值多少，还得用同样的 12 组题跑一遍只改写单句的版本。

这轮用 DashScope 的 `qwen3-vl-embedding` 做向量化。默认中转当时返回 HTTP 402，我临时用 `qwen-plus` 做改写和回答。题目刻意挑了带指代的追问，12/12 不能外推到所有对话。

## 5. 下次我会再加一类追问

这一版有三个取舍，都会影响下一轮拿到的上下文。

- 历史**存原话还是存改写后的 query**？存原话——因为下一轮的指代消解需要「它」「那个」出现的真实语境，存改写后的会丢掉对话自然性。
- 历史压缩**失败了怎么办**？放弃压缩、保留完整历史，绝不为了省 token 丢上下文。
- 会话能力**默认开还是关**？默认关——每轮多一次改写调用、变长还要摘要，有成本和延迟，需要多轮体验时再开。

比如第一轮问 X1，第二轮改问另一台电脑，第三轮才说「它」。这时光把历史塞进去还不够，得看改写选中了哪个型号。下次我会把这类换过话题的对话单列，留下改写前后的原句和前三条结果。

命中目标文档之后，还要看答案有没有用对那段话。[检索与生成评估](/blog/rag-evaluation/)分开算这两笔账。

---
*配套代码：`QueryRewriterService` 的 `rewrite(q, history)` / `summarizeHistory`、`ConversationHistoryStore` / `ConversationHistory` / `ConversationTurn`、`RagAskService.ask(q, conversationId, debug)`、配置 `rag.query-rewrite.conversation`。实测明细见仓库 `docs/conversational-rag.md` 与 `conversational-measurement-report.md`。*
