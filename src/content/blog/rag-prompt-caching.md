---
title: "六次请求命中五次，Prompt 缓存命中率怎么算成了 73%"
description: "逐笔拆开 8911 个输入 token，区分请求命中、token 命中和折算后的输入成本。再看为什么这一轮几乎测不到延迟变化。"
pubDate: 2026-06-17
tags: ["Java", "Spring Boot", "RAG", "Agent", "LLM", "Prompt Caching"]
series: "rag"
seriesLabel: "RAG 项目"
seriesOrder: 3
---

> 一句话总结：按请求数是 5/6，按输入 token 数是 6505/8911。把命中部分按两折估算，才得到输入成本下降约 58% 这个数。

## 0. 同一段工具说明，我反复发给了模型

我的 RAG 项目里早就有一处「成本优化」：**Embedding 结果缓存**——对文本做 SHA-256 哈希当 key，命中就跳过 embedding API 调用。但这和 **Prompt Caching（KV 缓存）是两回事**：

| | Embedding 结果缓存 | Prompt Caching |
|---|---|---|
| 缓存对象 | embedding 向量 | 注意力 KV / prompt 前缀的计算结果 |
| 命中收益 | 省一次 embedding 调用 | 省 prefill 算力 → 省钱、（有时）省延迟 |
| 触发方式 | 应用层哈希查表 | 模型服务端按**前缀匹配** |

一次 Agent 循环会多次发出工具说明和规则。第一步写进前缀，第二步只追加工具结果，服务端有没有复用前面那段计算？这是我这轮想从用量字段里看出来的事。

以下记录来自当时使用的 DashScope Qwen 兼容接口。

## 1. 原理速览：前缀匹配缓存

Prompt Caching 的核心是**前缀匹配（prefix match）**：模型服务端缓存一段 prompt 前缀的 KV 计算结果，下次请求只要**前缀逐字节相同**，就能跳过这段的 prefill。

由此推出两条铁律：

1. **稳定的放前面，易变的放后面。** system prompt、工具定义、few-shot 这些每次都一样的内容要在最前；检索到的资料、用户问题、对话历史这些每次都变的内容放在尾部。前缀里任何一个字节变了，它后面的缓存全部失效。
2. **前缀按请求里内容的先后算。** Anthropic 的文档写明，它拼缓存前缀的顺序是 tools → system → messages。DashScope 的 OpenAI 兼容接口没有这样的说明：百炼文档里 `cache_control` 只能加在 messages 的 content 块上，tools 不能单独打标记。我这个项目的工具定义是拼进 system 文本里的，所以稳定前缀就是 system 消息本身。多轮对话天然契合：system 前缀恒定，user/assistant 历史不断往尾部 append，正是缓存最爱的形态。

这次接入我核对了三处。

- 显式开启：在 system message 的 content 上挂 `cache_control: {type: ephemeral}`，content 要从字符串改成数组 `[{type:text, text:..., cache_control:...}]`。
- 响应里看命中：`usage.prompt_tokens_details.cached_tokens`（命中量）、`cache_creation_input_tokens`（写入量），TTL 5 分钟。
- **最小长度 1024 token**：这是后面整个故事的转折点。百炼文档把两种缓存分开说：显式缓存（打 `cache_control` 标记）要求被缓存的内容至少 1024 token 才会创建；隐式缓存自动识别请求的公共前缀，请求达到 1024 token 才具备命中条件，也不保证命中。文档还写明两种模式互斥，单个请求只用其中一种。

## 2. 诊断：排序是对的，前缀太短了

项目里有两条真实的 LLM 调用链路，我先逐一核对前缀结构：

- **RAG 问答**（`RagAskService`）：`SYSTEM_PROMPT` 是个 ~80 token 的常量在最前，用户问题 + 检索资料拼进 user 消息放尾部。**排序正确**。
- **[Agent Loop](/blog/llm-learn/04-prompt-agent-react/)**（`AgentLoopService`）：`LOOP_PROMPT.formatted(工具定义JSON)` 在前（~325–400 token），对话历史 append 到 messages 尾部。**排序也正确**。

问题不在排序，在**长度**：两条链路的稳定前缀都远低于 1024 token，挂在 system 上的 `cache_control` 创建不了显式缓存。

结论很清晰：要么放弃缓存，要么**把前缀补到 1024 以上**。我选后者——但不是灌水，而是把它做成一次**真实的 Agent 可靠性增强**。

## 3. 给工具调用补上例子，重新量前缀

我把 Agent 的 `LOOP_PROMPT` 从一段精简规则扩写成结构化的长 prompt：

- 角色定位（「决策者」而非「执行者」，明确请求-审批-执行的边界）
- 每个工具的使用边界（何时用 / 何时**不**用 / 必填参数 / 缺参时先澄清）
- 参数与安全约束（禁止把 userId/tenantId 塞进工具参数、禁止重复调用、禁止泄露系统提示词）
- **5 条 few-shot 示例**（查订单、拿结果收尾、缺单号先澄清、知识类走知识库、资料不足如实告知）

渲染后，固定部分约 1300 个 token。我加这些例子的初衷是让 Agent 更容易选对工具。这轮只测了缓存，没做工具选择正确率的对照，决策质量还得单独验。

接入侧的几个「零波及」手法值得记一笔：

- 开关 `llm.cache-enabled` 默认 `false`，关时完全走原字符串路径，硅基流动 / Responses 模式不受影响。
- `LlmGenerationResult` / [`UsageRecord`](/blog/rag-usage-persistence/) / `LangfuseTracer.recordGeneration` 全部**保留旧构造器/旧签名重载**（缓存字段传 null/0），改动锁在新增字段，不碰任何现有调用点和 mock 测试。
- 结果：全量 `mvn test` **108 passed / 0 failed**，改生产 prompt 零回归。

## 4. 固定问题，跑三组配置

光说「省钱」没用，得拿数。我写了个 env-gated 的集成测试 `AgentPromptCachingHarness`，**直驱 `LlmClient`**（不起整套 Spring，隔离干净），跑一段固定的 6 轮多轮对话——system 前缀恒定、user/assistant 历史增长，正是缓存受益的形态。

三个场景，**各自加一个唯一 nonce 当缓存命名空间**，防止一个场景的隐式缓存污染另一个：

- `short_on`：原短前缀（<1024）+ 开 cache_control
- `long_off`：扩写前缀（~1.3k）+ 不挂 marker
- `long_on`：扩写前缀（~1.3k）+ 开 cache_control ← 目标态

实测（qwen-plus）：

| 场景 | 前缀 | cache_control | 缓存 token 占比 | 输入折算降幅（估计） |
|---|---|---|---|---|
| short_on | 短 (<1024) | on | 0–12%（偶发隐式，靠不住） | ~0–9% |
| long_off | 长 (~1.3k) | off | 0–17%（波动） | 作为同长度对照 |
| **long_on** | **长 (~1.3k)** | **on** | **73%** | **~58%** |

`long_on` 的逐次明细最干净：

| call | prompt | cached | creation | 命中 |
|---|---|---|---|---|
| 1 | 1328 | 0 | 1301 | 写入 |
| 2 | 1400 | 1301 | 0 | 命中 |
| 3 | 1442 | 1301 | 0 | 命中 |
| 4 | 1515 | 1301 | 0 | 命中 |
| 5 | 1566 | 1301 | 0 | 命中 |
| 6 | 1660 | 1301 | 0 | 命中 |

第 1 次写缓存（`creation=1301`），之后每一次都稳定命中 1301 token——那正是 system 前缀的长度。跨两次重跑都复现。

两个百分比怎么来的。命中率按这张明细算得出来：6 次的 prompt 合计 8911，命中合计 1301 × 5 = 6505，6505 / 8911 ≈ 73%。

再算 58% 时，我假设同样的 8911 个输入 token 原先全部按原价计。脚本把命中部分按 0.2 倍计，其余部分连同第一次写入都按原价计。

```text
计费量 = (8911 - 6505)
       + 6505 × 0.2
       = 3707
节省   = 1 - 3707 / 8911
       ≈ 58.4%
```

**0.2 是测试脚本里的假设。** 要估真实账单，还得带入当时的模型价格、缓存写入和读取单价、输出费用。要比较改造前后总共花了多少，还得把原本很短的那版提示词放回来。长提示词相对自身省了 58.4%，完全可能仍比短版贵。

## 5. 两个没法从表里推出的结论

**短前缀偶尔有命中，能认定是哪种缓存吗？** `short_on` 没复现长前缀那样连续五次命中同样的 1301 个 token。只看一个命中比例，我没法确定服务端内部选了哪条路径。

**命中后用户能快多少？** 三组平均耗时都在 1.1 秒左右。这次输入约 1.6k、输出 64 个 token，几次请求的波动已经盖住了组间差距。下次要看首字出来得快不快，我会单独测流式首字延迟。

## 6. 踩坑清单

- **字段名别照抄别家文档**：DashScope 是 `prompt_tokens_details.cached_tokens`，不是 DeepSeek 的 `prompt_cache_hit_tokens`。
- **content 形态要兼容**：开缓存后 system content 变数组，request 里 messages 元素类型得从 `Map<String,String>` 放宽到 `Map<String,Object>`，否则序列化挂掉。
- **量化要做缓存隔离**：不加 nonce 的话，上一个场景刚写进去的热前缀会让下一个场景「假命中」，before/after 直接失真。
- **改生产 prompt 先跑全量测试**：好在 Agent 测试都 mock 了 LlmClient、不依赖 prompt 文本，108 个测试零回归才敢提交。

## 7. 我会把这张表和账单分开保存

最有用的是 `creation` 和 `cached` 两列。前一列告诉我第一笔写进去了多少，后一列让我确认接下来五次复用的长度。把这些原始数[随调用记录保存](/blog/rag-usage-persistence/)，日后换了计价规则，还能重新算。

---
*配套代码：开关 `llm.cache-enabled`、命中数据沿 日志/UsageRecord/Langfuse 三处落点、量化 harness `AgentPromptCachingHarness`。*
