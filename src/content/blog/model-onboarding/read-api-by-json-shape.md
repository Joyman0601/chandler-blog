---
# import-articles-sha256: f31e59f0835eee131c7bc3fc4f7161409018b82d42523ef513c08a1667f29f2f
# Imported by scripts/import-articles.mjs from posts/model-onboarding/read-api-by-json-shape.md
# Source date: 2026-12-12
title: "读懂模型接口，从一条天气查询的 JSON 开始"
description: "同样是「奥斯陆 7 度」，模型怎么知道这是工具返回的结果？顺着 JSON 找到类型和调用编号，再看一次渠道配置为什么只让 Chat 报了 400。"
pubDate: 2026-12-13
updatedDate: 2026-12-16
tags: ["API 网关","模型接入","错误处理","AI 编程","文档"]
series: model-onboarding
seriesLabel: "模型接入"
---

> 一句话总结：看一段模型请求，先认内容的类型和配对的编号。遇到不认识的参数，再查哪个接口接收它，网关在哪一步把它加了进去。

## 0. 一句「奥斯陆 7 度」是谁说的

模型怎么知道「奥斯陆 7 度」是工具查回来的结果？难道有个专门叫 answer 的字段？

我在给一个接了多家上游的 API 网关做回归。AI 编程助手讲到一个工具调用的 bug，说模型要调用编号 A，客户端交回编号 A 的天气结果。比方听懂了，可要我指出那句话在请求的什么位置，我还是不知道。

我请它把请求贴出来。后来读迁移指南时，我又卡在两个接口的返回结构上，也靠对着 JSON 找字段才看明白。

## 1. 找到结果，再找它对应的调用

助手第二版讲解贴了一段请求（Anthropic Messages 格式，删短了）：

```json
[
  {"role": "user", "content": "帮我查一下奥斯陆现在的天气。"},
  {"role": "assistant", "content": [
    {"type": "text", "text": "好的，我来查一下。"},
    {"type": "tool_use", "id": "toolu_A", "name": "get_weather", "input": {"city": "Oslo"}}
  ]},
  {"role": "user", "content": [
    {"type": "tool_result", "tool_use_id": "toolu_A", "content": "Oslo: 7°C, light rain"},
    {"type": "text", "text": "奥斯陆现在几度？"}
  ]}
]
```

看着这段，三件事就清楚了：

- **先看历史是谁带来的。** 这次请求里，客户端把用户的问题、模型的工具调用和工具的结果一起发了过去。
- **每条消息由几块组成，每块用 `type` 说自己是什么。** `text` 是普通的话；`tool_use` 是模型要调工具，带一个 `id`；`tool_result` 是客户端交回的结果，用 `tool_use_id` 指回是哪一次调用。
- **编号必须配得上。** 每个 `tool_result` 的 `tool_use_id`，必须在紧挨着的上一条模型消息里找到同编号的 `tool_use`，找不到就 400（文档）。

原来天气和提问都能出现在同一条 `user` 消息里。区分它们要读到下一层。`type` 是 `tool_result` 的那一块才放着工具结果，沿着它的 `tool_use_id` 回去找，就能对上编号 `toolu_A`。

**bug 就出在编号这条规矩上。** 一个客户的应用，在用户点「停止」以后，往历史里补了一块写着「已取消」的 `tool_result`，却没把模型那条 `tool_use` 写进历史。这块没头的回执留在历史里，客户端每次重发整段历史，每次都 400，会话就卡死了。

网关的修法是：上游回这一类 400 时，只删一字不差的那句固定取消文案，同渠道重发一次。真实的工具结果不删。比如一块写着「已退款」的结果，删掉以后模型会以为没退过，可能再退一次。

## 2. 同一个模型，两种接口，返回结构不同

第二件事发生在一次回归没通过以后。一个文本大模型挂在网关上，能从三个接口调：

| 接口 | 这个网关收到的格式 | 这次回归 |
|---|---|---|
| `/v1/chat/completions` | OpenAI Chat Completions，下面简称 Chat | 流式、非流式都返回 400，报「未知参数 `background`」 |
| `/v1/responses` | OpenAI Responses，支持后台模式 | 正常 |
| `/v1/messages` | Anthropic 的格式，网关转成 OpenAI 的请求再发 | 正常 |

为什么偏偏是 Chat？我去读 [OpenAI 迁移指南](https://developers.openai.com/api/docs/guides/migrate-to-responses)，看见 `choices` 和 `output` 两个数组。助手把示例删短以后，两种返回里的正文位置就很好找了。以下分别是 Chat 和 Responses 的返回。

```json
{"object": "chat.completion",
 "choices": [{"index": 0,
   "message": {"role": "assistant", "content": "从前有一只独角兽……"},
   "finish_reason": "stop"}]}
```

```json
{"id": "resp_…", "object": "response",
 "output": [
   {"type": "reasoning", "id": "rs_…", "summary": []},
   {"type": "message", "id": "msg_…", "role": "assistant",
    "content": [{"type": "output_text", "text": "从前有一只独角兽……"}]}
 ]}
```

先找两段相同的「从前有一只独角兽」。Chat 的 `choices` 里，每一项是一个候选答案。这个例子从 `choices[0].message.content` 取文字。支持 `n` 的型号还可以一次要多个候选。

Responses 的 `output` 里，每一项是这次响应的一部分。这里第一项是推理，第二项才是消息。还可能有函数调用。写死 `output[0]` 就会取错，要按 `type` 找消息里的 `output_text`，也可以用 SDK 提供的同名辅助属性。

**能按编号查询、能接着聊、能在后台执行，是三个独立的问题。** 已保存的 Chat 结果也能[按 ID 取回](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/retrieve)。Responses 可以用 `previous_response_id` 续接前一轮，还能设置 `background` 来[后台运行](https://developers.openai.com/api/docs/guides/background)。我原先引用了助手的推断，把后台模式归因于能按编号取回，这个解释站不住。

同样，不能从这张回归表推断哪些接口能联网搜索。[官方搜索指南](https://developers.openai.com/api/docs/guides/tools-web-search)也列出了 Chat 可用的专用搜索模型。具体还要看这次用的型号和入口。

## 3. 参数属于接口，配置却按渠道写

这次的 400 还有个奇怪的地方。需要关闭的是 Responses 的后台模式，收到这个参数的却还有 Chat。

网关给这个模型的渠道配了一份参数覆盖，里面写了 `"background": false`，本意是关掉 Responses 的后台模式。原因是后台模式下网关只在建单时收一笔，上游照常执行，后面的费用没有结算。

问题在于覆盖是按渠道写的，接口却有三个（读代码，另一个模型交叉审补全）：

- Chat 的两条出站路径，都会把整份覆盖并进请求体，不分端点。Chat 接口没有 `background`，上游就拒了。
- `/v1/messages` 走另一套处理，不套这份覆盖，所以正常。
- 管理后台启用渠道时的「测试」按钮也不套覆盖。启用后点测试，测不出这个问题。

后来的修法换了方向：网关只在 `/v1/responses` 出站前删掉顶层的 `background`，直接返回结果、按回执计费，渠道覆盖里不再需要写这个参数。修复上线后的回归里，Chat 的 400 没有再出现。

这类「配置按渠道写、参数按接口认」的问题，在网关里不止这一处。改写类漏洞的验证方法见[网关改写请求的漏洞](/blog/model-onboarding/gateway-outbound-body-pitfalls/)第 8 节。

## 4. 读接口时先问的三个问题

两件事整理下来，读一个陌生接口或一段报错时，我先问三个问题：

1. **外层对象是什么，装结果的数组里一格是什么？** `choices` 的一格是一个候选答案，`output` 的一格是一个步骤，`content` 的一格是一块内容。
2. **靠哪个字段区分类型，靠哪个字段把两块对上？** 通常是 `type` 和某个 `*_id`。
3. **这个参数是哪个接口的，这次请求走的是哪个接口？** 配置是按渠道写的还是按接口写的，哪条出站路径套用它。

比如，渠道给 Responses 写了覆盖参数，同一个模型从 `/v1/messages` 调用也会出错吗？

只看第 2 节的接口名还答不了。参数归哪个接口收，要查请求规范。它有没有被加到这一次请求里，要读网关代码或检查出站请求。那次 Messages 恰好绕过了这份配置。换一版网关还得重查。

现在我请助手讲解报错，先让它贴一段请求或返回，标出关键字段，再讲比方。读文档遇到两种相近的说法，也把示例一起拿来比。

## 5. function 是谁执行的，`strict` 管什么

迁移指南里还有一条关于 `strict` 默认值的区别。我先问了两个更基本的问题。函数由谁定义和执行？模型要按什么要求把参数交出来？

**function 由调用方定义，也由调用方执行。** 模型从头到尾不运行它，只说「我想调这个函数，参数是这些」。请求里带的是函数说明：名字、用途、参数格式（一份 JSON Schema），没有函数代码。模型回的不是答案，是一个调用请求；我的程序自己执行，再把结果发回去：

```json
// 模型返回
{"type": "function_call", "call_id": "call_1",
 "name": "get_weather", "arguments": "{\"city\":\"Oslo\"}"}

// 我的程序执行后发回
{"type": "function_call_output", "call_id": "call_1",
 "output": "Oslo: 7°C, light rain"}
```

和第 1 节是同一套：靠类型标签认，靠编号对上。内置工具是另一回事，联网搜索这类由厂商定义、在厂商的服务器上执行，请求里只写一个类型，结果直接进回答。所以看到「工具」先分两种：我执行的要问参数谁来校验，厂商执行的要问怎么收费。

**`strict` 管的是模型生成的参数。** 参数是模型写的，我的代码要拿它去执行：

- `strict: false`：schema 只是提示。模型大概率照着写，但可能漏字段、多字段、写错枚举值，收到后要自己校验。
- `strict: true`：生成时被约束住，只能出符合 schema 的 JSON。代价是 schema 自己要满足一些限制，比如字段都列进 `required`、写上 `additionalProperties: false`。

那段话讲的确实是两个接口的区别，只是区别落在默认值上：

| 接口 | 不写 `strict` 时 | 想要另一种 |
|---|---|---|
| Chat Completions | 按非严格处理 | 显式写 `strict: true` |
| Responses | 尝试把 schema 调整成严格模式可用的格式，无法调整时退回非严格，返回的工具定义里标 `strict: false` | 显式写 `strict: false` |

这里约束的是参数的结构。比如城市名必须是字符串，格式合规的城市名也可能和用户问的城市不同。调用方仍得检查值的含义。

表格依据是迁移指南和[函数调用说明](https://developers.openai.com/api/docs/guides/function-calling)。省略 `strict` 时的回退我没实测过。显式传 `strict: true` 又是另一种情况，定义不符合要求时请求会被拒。至于网关转协议时是否原样保留了这个选项，助手提过疑问，这里没核过代码。

## 6. 同族旧型号的三句话，搬到新型号上都不成立

leader 接了一个新的文本型号，让我核一遍、补文档站。新型号的说明文字里，有三句是照同族的旧型号或照模型卡片写的。助手对着官方文档逐句核，再加实测，三句都站不住：

| 照搬的说法 | 新型号实际 | 依据 |
|---|---|---|
| Chat Completions 的 `max_tokens` 管不住思考 token（旧型号的行为） | `max_tokens` 同时管思考和回答 | 官方接口文档（助手引的）；直连上游实测，上限设 64 时输出正好 64 个 token，其中 60 个是思考；上线后经网关再测，输出全是思考，正文为空，`finish_reason` 是 `length` |
| 输出是最贵的计费维度 | 有一类非文本输入的单价比输出高 | 官方价目 |
| 联网搜索只有 Responses 支持 | Messages 也支持 | 官方模型列表；实测 Messages 带搜索工具返回 200，真搜了 1 次 |

第一行和 OpenAI 的 `max_output_tokens` 是同一个问题：推理算在上限里，推理能在出正文之前就把额度用完。「输出上限含不含思考」，每家、每个型号、每个接口都要单独问。这次同一个族里的新旧两个型号，答案就相反。

实测的范围也要说清。Responses 的小上限，这次只在同时上线的另一个型号上测到了：上限 600，思考用掉 506，正文只剩 94。这个型号的 Responses 没有单独测。

这三句不是我发现的，是助手逐句对出来的。leader 看过以后的回话，我转述给助手的大意是：前端这类表述性的文字问题，直接改掉就行，下次注意。

记下来的做法是：新型号的说明照同族旧型号改出来时，挑三类句子逐句问「在新型号上核过吗」：上限含不含思考，哪一项最贵，哪个接口支持哪个工具。

## 收尾

要让另一个人看懂这次 400，我会把渠道配置和两份实际发出的请求并排摆出来。两条 Chat 路径带上了 `background`，Messages 没带。后台测试按钮又绕开了覆盖，单点一次测试当然看不出差别。

讲天气查询时同理。给出 `tool_use` 和 `tool_result`，让读者沿着同一个编号走一遍，比再说几遍「工具返回了结果」清楚得多。
