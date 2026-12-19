---
title: "用 Spring Boot 做知识库问答，后端还要管什么"
description: "从一条请年假的提问出发，沿文档入库、检索、工具调用走到最后的用量记录。这份导读按问题串起 11 篇项目笔记，也列出了还在内存里、尚未落库的状态。"
pubDate: 2026-05-12
tags: ["Java", "Spring Boot", "RAG", "Agent", "LLM"]
series: "rag"
seriesLabel: "RAG 项目"
seriesOrder: 0
---

> 一句话总结：模型能提出要用什么工具。谁能读到资料、工具能不能执行、答案引用了哪一段，得由后端给出依据。

## 0. 从一句「公司请年假」开始

录屏前，我在 Agent 页面选了「公司请年假流程是什么」。这句话先触发了工具执行错误，修完又接连碰到 token 和字符两道上限。[彩排记录](/blog/rag-demo-rehearsal-bugs/)里有每一步的日志。

这是我从 Java 后端转向大模型应用时做的[企业知识库项目](https://github.com/Joyman0601/RAG)。5 月 12 日写下第一版提纲时，文档、向量和会话还全在内存里。沿着这次提问往回看，能看出后来每一层为什么会加进来。

## 1. 一个问题从哪里经过

要回答请假流程，系统得先把制度文档拆成能找到、读得懂、有权读的片段。如果模型提出调用检索工具，后端还得检查参数，再决定把多少结果交回去。

- **接口层**：Java 17 + Spring Boot 3.3，提供问答、文档管理、Agent 和用量查询接口。
- **入库**：上传 → 分块（固定窗口、按 Markdown 标题、按语义三种策略）→ 可选给子块加上下文前缀 → Embedding（图片走多模态端点）→ 写进 PostgreSQL + pgvector。
- **检索**：向量检索走 pgvector，BM25 在应用层算，两路用 RRF 融合，可选再精排；问题可以先做单轮或对话式改写；权限条件写在 SQL 的 WHERE 里。
- **生成**：DashScope 的 Qwen（OpenAI 兼容接口），开关打开时 system 前缀走显式缓存；回答里的 sources 由后端生成。
- **Agent**：模型只提出工具调用，后端统一校验、裁决、执行；循环有步数、时间和重复调用限制。
- **治理**：用量落 PostgreSQL；LLM 调用按天限额；Token 过滤器；Nginx 按 IP 限流；上传接口可关。
- **观测与评估**：自建 Langfuse 记录 trace；Java 侧采集问答结果，Python 侧用 RAGAS 判官打分。
- **部署**：Docker Compose 起三个容器：pgvector、Spring Boot 应用、Nginx 前端。

几个存储和开关都是「内存默认 + 配置切换」：不开 pgvector 时，整个项目仍能纯内存跑，单元测试不依赖数据库。

## 2. 按你遇到的问题选一篇

| 如果你在处理这个问题 | 建议先看 |
|---|---|
| 应用一重启，向量就得重新算 | [把内存里的向量库换成 pgvector](/blog/rag-pgvector-migration/) |
| 想查清一次问答用了多少 token | [用量写进 PostgreSQL](/blog/rag-usage-persistence/) |
| 每轮都在重复发同一段提示词 | [Prompt Caching 的账怎么算](/blog/rag-prompt-caching/) |
| 检索命中了正文，却丢了标题 | [分块与父块回填](/blog/rag-chunking-parent-contextual/) |
| 想知道向量里有没有图片信息 | [红图和蓝图的对照](/blog/rag-multimodal/) |
| 追问「它的价格呢」找不到答案 | [多轮问题改写](/blog/rag-conversational/) |
| 加了精排，回答真的更好了吗 | [26 道题的评估结果](/blog/rag-evaluation/) |
| 本机能跑，上云启动失败 | [Docker Compose 部署排错](/blog/rag-deploy-compose-pitfalls/) |
| 要把演示地址交给别人 | [限制调用和费用](/blog/rag-demo-hardening/) |
| 要追一笔请求花了多长时间 | [自建 Langfuse](/blog/rag-langfuse-selfhost/) |
| 单项测过了，演示还在报错 | [录屏前的彩排](/blog/rag-demo-rehearsal-bugs/) |

混合检索和精排的原理在另一个系列里：[RAG 检索质量：从纯向量到混合检索 + 重排](/blog/llm-learn/02-rag-retrieval-quality/)。

## 3. 哪些决定留在后端

假设一名员工问请假流程，检索同时找到了两个部门的制度。等答案出来再检查有没有泄露，模型已经看过两份资料了。所以我把检查放回各自能拿到证据的地方。

- **sources 由后端生成**。返回给用户的引用来自实际进入 context 的 chunk，不让模型自己编。
- **文档有 version 和 status**。解析失败、更新中的文档不参与检索，旧版本 chunk 不会被召回。
- **权限过滤在检索阶段完成**。不先把无权访问的 chunk 放进 prompt 再指望模型不说出来；pgvector 篇讲了怎么把它写成 SQL。
- **工具调用由后端裁决**。`userId`、`tenantId`、`topK`、`scoreThreshold` 这类参数不交给模型决定；高风险工具先建确认单，用户确认后才执行。
- **Agent 是受控的工作流**。限制步数和时间，记录每一步的模型调用、工具调用和停止原因，检测重复调用。
- **增强功能失败就降级**。改写、Contextual 前缀、观测上报失败时，回到「未增强」的正确路径，不让主链路报错。

## 4. 这个版本还缺什么

读源码时，最容易高估的是持久化的范围。向量和用量能留下来，确认单、会话这些状态还有各自的改造计划。下面是原提纲里仍待完成或验证的部分。

1. 确认单、审计日志、会话状态持久化。对话历史目前仍是内存 store。
2. 用户身份从 mock 换成 Spring Security + JWT。
3. 文档入库改成 MQ 异步任务，补失败重试和削峰。
4. 缓存和限流接 Redis（演示环境刻意没用，理由见 [加固篇](/blog/rag-demo-hardening/)）。
5. 指标接 Micrometer + Prometheus + Grafana。
6. 引用片段高亮。
7. Agent 侧的幂等控制、人工接管、失败补偿和更多安全回归测试。
8. 评估篇里待跑的部分：53 题全量、context_recall 和 answer_correctness 两个指标、三种分块方案的对比。

## 收尾

看一次 [Agent 循环](/blog/llm-learn/04-prompt-agent-react/)，我会先找三样东西。检索实际返回了哪些片段，后端批准了哪次调用，这轮最终为什么停下。对着一次请求把这三处连起来，比从头翻完所有类更容易看懂这个项目。
