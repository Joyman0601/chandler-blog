---
title: "两小时的录屏彩排，一句「怎么请年假」报了三次错"
description: "第一次工具调用失败，下一次超了 token 预算，再下一次卡在字符上限。沿同一个问题看 Agent 如何走到 SUCCESS，再回头查面板上的两个零。"
pubDate: 2026-08-01
tags: ["Agent", "LLM", "重试", "可观测性", "Langfuse", "RAG"]
series: "rag"
seriesLabel: "RAG 项目"
seriesOrder: 11
---

> 一句话总结：年假流程这道题，先后卡在连接重置、2650 个 token 和 3183 个字符上。我每修一处，就拿原题从头再走一次。

## 0. 我原本给 Agent 留了两分钟

录屏脚本是我提前一天写好的，7 分钟 6 段：

1. 首页架构图（30s）
2. Ask 页三模式对比（2min）
3. Agent 页三工具授权（2min）
4. RAGAS 评估结果（1min）
5. Langfuse trace 展示（1min）
6. 收尾（30s）

按脚本从头走到尾要 8-10 分钟（含解说），我打算录 3-5 遍剪一个最好的。第一遍开始：

- 段 1 首页架构图 → OK
- 段 2 三模式对比 → OK
- 段 3 Agent 演示「公司请年假」→ **报错 `TOOL_EXECUTION_FAILED`**
- 段 5 Langfuse trace → **latency: 0ms, cost: $0.00**

我把脚本先放到一边。第 5 段有两个零，看起来是一个问题，得分开查。第 3 段更麻烦，修完第一处才看得到下一处。

## 1. Langfuse 上的耗时和费用为什么都是零

**现象**：Langfuse 面板打开，随便挑一条 trace，右上角显示 `Latency: 0ms`、`Cost: $0`。子 generation 里 token usage 有值、内容也完整，就是耗时和成本全零。

**排查**：我的 `LangfuseTracer.buildGenerationEvent` 里长这样：

```java
private Map<String, Object> buildGenerationEvent(
    String traceId, String genId, String model,
    Object input, Object output, long latencyMs, Usage usage) {
  return Map.of(
    "type", "generation-create",
    "body", Map.of(
      "id", genId,
      "traceId", traceId,
      "model", model,
      "input", input,
      "output", output,
      "startTime", Instant.now(),      // ← 两个都是 now
      "endTime", Instant.now(),        // ← 完全没用到 latencyMs
      "usage", usage,
      ...
    )
  );
}
```

我在参数里传了 `latencyMs`——LLM 调用时用 `System.currentTimeMillis()` 记的起止时间差——但**根本没塞进事件体**。startTime 和 endTime 都取 `Instant.now()`，Langfuse UI 拿两者相减自然是 0。

cost 为 0 是另一回事，我原来写的「cost 按 latency 比例呈现」不对。Langfuse 的成本是用量乘以模型价格表算出来的，和耗时无关。用量这一半没问题：generation 里的 token usage 有值，说明字段被识别了。出问题的是价格表：我用的 Langfuse 版本内置的模型价格表里没有 `qwen-plus`，按模型名匹配不上，成本就算不出来，显示为 0。补法是在 Langfuse 的模型设置里给 `qwen-plus` 加一条自定义模型定义，按模型名匹配，填上输入、输出单价。成本是在 trace 写入时算的，这条定义只对加完之后新进来的 trace 生效，旧 trace 的 cost 还是 0。

**修复**：latency 这边，从 endTime 倒推 startTime：

```java
Instant endInstant = Instant.now();
Instant startInstant = endInstant.minusMillis(Math.max(0L, latencyMs));

return Map.of(
  "body", Map.of(
    ...
    "startTime", startInstant,
    "endTime", endInstant,
    ...
  )
);
```

**为什么倒推而不是提前记 startTime？** 因为 `LangfuseTracer.recordGeneration` 是在 LLM 调用**完成后**才被调用的——SDK 拿到的是「已经花了 300ms」这个事实，不是「300ms 前」这个时间点。倒推最方便，也不需要在 LLM 调用前后各插一个埋点。

**单测**：

```java
@Test
void generationBody_startTimeIsLatencyMsBeforeEndTime() {
  Map<String, Object> event = tracer.buildGenerationEvent(
      "trace-1", "gen-1", "qwen-plus", input, output, 300L, usage);

  Map<String, Object> body = (Map) event.get("body");
  Instant start = (Instant) body.get("startTime");
  Instant end = (Instant) body.get("endTime");

  long actualMs = Duration.between(start, end).toMillis();
  assertThat(actualMs).isBetween(290L, 310L);  // ±10ms 容忍
}
```

复查时可以选同一条新 generation，先用两个时间戳相减，再拿输入、输出用量分别乘对应单价。两个零靠两套数据才能解释。

## 2. 年假问题停在 TOOL_EXECUTION_FAILED

**现象**：Agent 页选「公司请年假流程是什么」，稳定失败。日志：

```
com.yhl.rag.llm.LlmException: Embedding 接口调用失败：Connection reset
  at com.yhl.rag.llm.EmbeddingClient.embed(EmbeddingClient.java:87)
  ...
Caused by: java.net.SocketException: Connection reset
```

工具 `search_knowledge_base` 因为外部 embedding API 抖了一下（`Connection reset`）就直接抛错，整个 Agent 循环崩掉。

当时的日志能定位到 embedding 请求遇到了连接重置。至于连接在哪一端断开、为什么断开，仅凭这一条异常还看不出来。原来的实现遇到它就结束整个工具调用。

**修复**：加**有选择的一次重试**：

```java
private HttpResponse<String> sendWithOneRetry(HttpRequest request)
    throws IOException, InterruptedException {
  try {
    return client.send(request, HttpResponse.BodyHandlers.ofString());
  } catch (IOException ex) {
    if (isRetriableIoError(ex)) {
      log.warn("Embedding IO error, retrying once: {}", ex.getMessage());
      try {
        Thread.sleep(300L);
      } catch (InterruptedException ie) {
        Thread.currentThread().interrupt();
        throw ie;
      }
      return client.send(request, HttpResponse.BodyHandlers.ofString());
    }
    throw ex;
  }
}

private boolean isRetriableIoError(IOException ex) {
  // Connection reset / RST 等瞬时错误重试
  // Timeout / 主动中断 / 业务错不重试
  if (ex instanceof HttpTimeoutException) return false;
  if (ex instanceof InterruptedIOException) return false;
  String msg = ex.getMessage();
  return msg != null && (msg.contains("Connection reset")
                      || msg.contains("Broken pipe")
                      || msg.contains("Connection closed"));
}
```

关键在于「**有选择**」——不是所有错误都重试：

| 错误类型 | 这次重试吗 | 原因 |
|---|---|---|
| Connection reset / RST | 重试一次 | 瞬时网络抖动，重试通常能过 |
| HttpTimeoutException | 不重试 | 这条链路没为第二次等待留预算 |
| HTTP 4xx | 本次不处理 | 需要按具体错误区分，例如参数错误与限流 |
| HTTP 4xx | 不重试 | 请求本身有错，重试没用 |
| HTTP 5xx | 这次没加 | 502、503 这类多半是瞬时的，可以带退避重试一次；这次先只处理连接层错误 |
| LlmException（自己抛的） | 不重试 | 业务层已经判定是错，重试放大成本 |
| InterruptedException | 不重试 | 上层要中断，别继续 |

`RerankClient` 用同一套 helper。

## 3. chat 通路为什么没加同样的重试

写完 embed 和 rerank 的重试，我特意确认了一下 `LlmClient.generateWithUsage` / `streamChat`——**这两个 chat 通路这次没加重试**。

我能接受为这次检索再做一次向量化或精排，也得把额外耗时和可能的费用记上。换成聊天请求，我先要知道第一份请求走到了哪儿。

**客户端没收到首字节，仍有可能是上游已经在生成。** 这时重发，可能多付一次钱。流式答案如果已经显示了一半，从头再发还会让用户看到重复或接不上的文字。

这次我保留了 chat 的原行为。以后要加重试，我会先区分能确认请求没发出、已经发出但结果未知、已有部分输出这三种情况，每一次尝试单独记耗时和用量。[网关那边的重发判断](/blog/model-onboarding/resend-by-stage-not-error-text/)讲得更细。

## 4. 工具返回三段原文，输入超了 1150 个 token

修完连接问题，「公司请年假」不报 TOOL_EXECUTION_FAILED 了。跑一遍——**新报 `TOKEN_BUDGET_EXCEEDED: 2650 > 1500`**。

**现象**：Agent 循环走了两步：
1. 第 1 步：调 `search_knowledge_base` 检索「公司请年假」，返回 3 篇 chunk。
2. 第 2 步：把 observation（3 篇 chunk 拼接）塞进 user message 生成最终答案，token 预算 checker 报 2650 tokens 超了 1500 的上限。

**根因**：我把 chat/RAG/Agent 三条通路的 token 预算全部用同一个配置 `chatMaxInputTokens=1500`。这个 1500 是给 RAG 单轮 ask 设的。**Agent 通路不一样**——它每一步都要把 [tool observation 累积到上下文里](/blog/llm-learn/04-prompt-agent-react/)，这次年假那篇的 3 个 chunk 拼起来就超过了 2000 token。RAG ask 同样会把检索到的 chunk 放进 prompt，但它没撞上 1500，因为 RAG 拼资料时另有一道上下文预算：`buildContext` 按 `ragMaxContextTokens`（默认 1200）往里装 chunk，装不下的直接截掉；调 LLM 前的那次检查，上限也是 1500 加上这 1200。Agent 的 observation 没有这道截断，3 个 chunk 原样拼进去，就超了。

工具返回的三段原文也算下一轮输入。这笔开销在我挑 1500 这个数时漏掉了。

**修复**：Agent 独立预算：

```java
@ConfigurationProperties(prefix = "cost")
public record CostProperties(
    long chatMaxInputTokens,           // RAG/chat 通路,保持 1500
    long agentMaxInputTokens,          // Agent 独立通路,4000
    long maxOutputTokens
) {}
```

`AgentLoopService` 和 `AgentChatService` 里的 `checkBeforeLlm` 三处调用点全部切到 `agentMaxInputTokens`：

```java
tokenBudget.checkBeforeLlm(estimatedTokens, props.agentMaxInputTokens());
```

`RAG` 通路（`RagAskService`）的 1500 完全不动——RAG 单轮 ask 没必要放宽。

## 5. 修完 token 又撞字符预算——第二层护栏

以为放宽 Agent 的 token 预算就够了，rebuild、部署、再跑「公司请年假」。**新的报错**：

```
LlmException: 输入长度超限：3183 > 2000 (maxInputChars)
  at LlmClient.validateInputLength(LlmClient.java:120)
```

我以为 token 预算就够了，没意识到还有**第二层护栏**：`LlmClient.validateInputLength` 里有个 `maxInputChars=2000` 的字符预算。这是我很早期加的 **defensive coding**——挡「万一 token 估算错了、或者输入是奇怪字符导致 token 少但字符多」的边缘情况。

Agent observation 塞了 3 篇年假 md chunk 拼接的 3000+ 字符，直接撞上这个护栏。

**修复**：`docker-compose.prod.yml` 里补透传 `LLM_MAX_INPUT_CHARS`：

```yaml
app:
  environment:
    LLM_MAX_INPUT_CHARS: ${LLM_MAX_INPUT_CHARS:-8000}    # 补透传
    LLM_MAX_OUTPUT_TOKENS: ${LLM_MAX_OUTPUT_TOKENS:-2000}
```

`.env.prod` 里 `LLM_MAX_INPUT_CHARS=8000` 早就设了，但**没在 compose.yml 的 environment 段列出来，就不会进容器**。env 文件只用来替换 compose 文件里的 `${...}`，见[部署那篇的坑 2](/blog/rag-deploy-compose-pitfalls/)。教训是：`.env.prod` 里加了新变量，`compose.yml` 里也要跟着列一遍。

这两个数很容易看串。2650 是 Agent 拼完消息后估的 token 数，3183 是客户端检查的字符数。改前者的上限，后者照样能拒绝请求。

## 6. 最终验收

四次提交部署后，我重新走了一遍录屏脚本。

- 段 1-2：OK
- 段 3 Agent「公司请年假」：**跑通了**，Agent 3 步返回完整流程答案，`stopReason: SUCCESS`
- 段 5 的新 trace 显示 4.2 秒和 $0.0012。前者来自修好的起止时间，后者按面板里的 `qwen-plus` 价格估算。这里记录的是面板读数，不能当作供应商结算凭证。

段 5 的 chat 气泡也正常显示（这个是[自建 Langfuse 那篇](/blog/rag-langfuse-selfhost/)里的第 6 个坑修的），Agent 那段的 sources 也命中了年假 md。

彩排一共花了 2 小时——1 小时修 bug + 1 小时来回部署 + 排 env 透传。第二天正式录屏一遍过，7 分钟按脚本走完。

## 下次彩排，我还会带上这篇年假文档

本地那几段短材料拼起来只有约 800 个 token，换成演示站的年假文档，三段就够把预算顶穿。要是我修完连接问题就换一道短问题，后面两处可能一直藏到正式录屏。

所以这道题值得留在回归里。把文档、问题、工具返回的片段数一起留住，走到 `SUCCESS` 后还要打开那一条 trace，看来源、耗时和用量能不能跟刚才看到的答案对上。
