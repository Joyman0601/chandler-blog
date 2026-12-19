---
title: "给 RAG 搭评估，26 题跑出了什么"
description: "26 道有答案的问题，纯向量检索有 8 次回答找不到资料，换混合检索后有 3 次。对照四种方案的三项实测指标，再看扩到 53 题后能多回答哪些问题。"
pubDate: 2026-06-26
tags: ["Java", "Spring Boot", "RAG", "RAGAS", "评估", "LLM-as-Judge"]
series: "rag"
seriesLabel: "RAG 项目"
seriesOrder: 7
---

> 一句话总结：同一批 26 题里，混合检索减少了答不出来的次数。加精排后，上下文精度最高，回答的忠实度和切题度却都低了一些。

## 0. 明明有答案，为什么回了八次「无法回答」

26 道题在语料里都有答案。翻出纯向量检索的记录，有 8 道的回答却以「根据现有资料无法回答」开头。换成混合检索，同样的开头出现了 3 次。

少答了几次「不知道」，还不能说明多答对了几道。要看回答有没有依据，得拿它跟检索到的原文比。要看有没有漏掉必需的信息，还得知道完整答案是什么。

**公开版本能查到什么。** 这篇第 3 节的数据来自 26 道题、3 项指标。[题集](https://github.com/Joyman0601/RAG/blob/eb7310fba759eeb20cfc4a8dfac96c55fcec17a0/src/test/resources/measurement/questions.json)只有文档标注和关键词。[公开脚本](https://github.com/Joyman0601/RAG/blob/eb7310fba759eeb20cfc4a8dfac96c55fcec17a0/eval/ragas_eval.py)也只计算这 3 项。下面两节记录扩充方案和实现思路，53 题和另外两项指标没有计入这次成绩。

## 1. 给题集加上标准答案

原来的关键词可以帮忙查有没有找到目标文档，很难判断回答漏了哪些条件。我把题集扩到 53 题，每题补上 `groundTruthAnswer` 和题型 `category`，按四种问法分开看。

| 题型 | 数量 | 是什么 |
| --- | --- | --- |
| faq | 25 | 规范的标准问法 |
| colloquial | 9 | 口语化长问（啰嗦的自然提问） |
| multi_hop | 11 | 多跳，答案要跨 ≥2 篇文档 |
| no_answer | 8 | 语料里根本没有答案，应触发兜底「根据现有资料无法回答。」 |

我最想单独看的是最后 8 题。题目有答案时，模型说「无法回答」可能暴露了检索问题。题目本来就超出资料范围时，同一句话恰好合格。把两组混在一起数拒答次数，结论会反过来。

光有数据还不够，我加了个 `EvalSetSchemaTest`（纯 JUnit，不联网）当守门员，校验：题量在 50–100 之间、必填字段齐、`category` 合法、**`expectedKeys` 引用的文档在语料里真实存在**、no_answer 题不能有引用且标准答案就是兜底串、多跳题至少引 2 篇、题目不重复、各题型有数量下限。

这些检查能抓住不存在的引用、重复的题目等结构问题。标准答案有没有写错，仍然要对照原文。

## 2. 哪些指标依赖标准答案

| 阶段 | 指标 | 需要的依据 | 要回答的问题 |
|---|---|---|---|
| 检索 | context_precision | 本轮用模型回答作参照 | 相关片段排得靠前吗 |
| 检索 | context_recall | 标准答案 | 答案里的要点都能在片段中找到吗 |
| 生成 | faithfulness | 检索上下文 | 回答里的说法有依据吗 |
| 生成 | answer_relevancy | 原问题 | 回答切题吗 |
| 生成 | answer_correctness | 标准答案 | 事实和语义对得上吗 |
| 文档命中 | Hit@K / Recall@K / MRR | 文档级标注 | 目标文档有没有出现、排第几 |

最后一行由 Java 侧计算。其余几项交给 RAGAS。扩展版的设计里，Java 负责采集，Python 在评分时补入标准答案。

```text
RagMeasurementHarnessTest
（Java，真 API）
  └─ 跑四种模式：
     vector / hybrid /
     hybrid_rerank / vector_rewrite
  └─ 导出 ragas-dataset-<mode>.json
     （question / contexts / answer）
        │
        ▼
eval/ragas_eval.py
（Python，判官 LLM）
  └─ 从 questions.json 实时读
     question → groundTruthAnswer
  └─ 按 question 把【完整标准答案】
     join 进每行的 reference 字段
  └─ 全部行都有 reference 时
     才启用 reference-based 指标
  └─ 输出 ragas-comparison.md
```

这样拆开后，**已有问题只改参考答案**，可以复用原来的检索片段和回答。新增问题要先为它采集这两样东西。改了问题文本，也要检查按 `question` 关联时还能否匹配到旧记录。

还有两个工程细节：

- **版本兼容**：`context_recall` / `answer_correctness` 在 RAGAS 0.1→0.2 之间改过类名，`build_metrics` 用 try/except 同时兼容 `LLMContextRecall`/`ContextRecall` 这种新旧命名，不至于升级个库就炸。
- **离线可测**：RAGAS 的 import 全塞进函数体内部，这样 `test_ragas_eval.py` 不联网、不 import ragas 也能跑——校验 join 逻辑、选指标逻辑这些纯函数，不必每次都连判官 LLM。

## 3. 实测结果

reference-free 三指标我已经用真实判官跑出来了（判官 `Qwen2.5-72B-Instruct` + 嵌入 `bge-m3`，26 题）：

| mode | faithfulness | answer_relevancy | context_precision |
| --- | --- | --- | --- |
| vector | 0.8540 | 0.3703 | 0.6528 |
| hybrid | **0.9484** | **0.5261** | 0.8431 |
| hybrid_rerank | 0.9171 | 0.4429 | **0.8889** |
| vector_rewrite | 0.8807 | 0.3618 | 0.8111 |

**混合检索和纯向量比。** 三项分数都升了。前面那 8 次和 3 次兜底给了一个值得追的方向，统一的兜底句和不同问题的语义往往隔得很远。要算清它对切题度的影响，还得把兜底和非兜底的题拆开统计。

**在混合检索上加精排。** 上下文精度从 0.8431 提到 0.8889，忠实度从 0.9484 降到 0.9171，切题度从 0.5261 降到 0.4429。这一轮没有重复评分的波动范围，暂时分不清差异有多少来自排序，有多少来自评分。

**只给向量检索加改写。** 上下文精度从 0.6528 升到 0.8111，切题度却从 0.3703 降到 0.3618。值得回到具体题目，逐条比对改写前后的问题。

[第一轮评估](/blog/llm-learn/03-rag-evaluation-ragas/)里，纯向量的忠实度是 0.942，上下文精度是 0.967。虽然同为 26 道题，采集方式变过，复核本轮四种方案时请使用上面这张表。

## 4. 复核表格和重做实验

要核表格，可以直接打开[四组评分文件](https://github.com/Joyman0601/RAG/blob/eb7310fba759eeb20cfc4a8dfac96c55fcec17a0/eval/ragas-scores.json)。文件里的 `llm_context_precision_without_reference` 对应上表最后一列。运行 `python eval/ragas_eval.py` 会用配置的模型重新评分，涉及真实调用，结果可能变化。

要扩成五项，还需要带标准答案的题集、覆盖新增题目的采集结果，以及读取标准答案的扩展脚本。公开版本没有这套组合。当时没有可用的判官 API，`context_recall` 和 `answer_correctness` 都没出分。

## 5. 下一轮先拆开两类失败

我想把「该答却没答」和「没依据却答了」分别列出来。前一种先回查文档有没有进候选集，后一种对照真正送进模型的内容。这样才能判断该改[混合检索与精排](/blog/llm-learn/02-rag-retrieval-quality/)、[分块与父块](/blog/rag-chunking-parent-contextual/)，还是回答时的约束。

固定窗口、按标题切分并回填父块、再加定位前缀的三组对照还没跑。[图片](/blog/rag-multimodal/)和[多轮追问](/blog/rag-conversational/)也有各自容易出错的地方，这张单轮问答表没有覆盖它们。
