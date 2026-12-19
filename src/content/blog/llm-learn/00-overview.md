---
title: "从 Java 后端学大模型应用，先做一个能查证的问答系统"
description: "以企业知识库为例，按检索、评估、工具调用和上线排查串起七篇学习笔记。每一步都标明哪些有实测数据，哪些只做了代码实现或概念梳理。"
pubDate: 2026-06-01
tags: ["AI", "LLM", "RAG", "Agent", "学习路线"]
series: "llm-learn"
seriesLabel: "大模型应用岗学习"
---

> 系列导读。拿一个有标准答案的问题跑完一轮问答。答错了，你能查出是资料没找到、模型没用好，还是工具执行失败吗？

## 先挑一道能检查答案的题

比如「病假需要提交什么材料？」先找到制度原文，划出答案必须提到的几项材料。再把同一个问题交给系统，看它找到了哪份文件、具体选了哪几段、最后又漏了什么。

这是学检索增强生成（RAG）的一条短路线。每次只改一个环节，拿原题回来再问一遍。

主线项目是一个基于 Java + Spring Boot 的企业知识库问答系统：文档上传、chunk 切分、embedding、向量检索、RAG 问答、Tool Calling、受控 Agent Loop。项目本身的复盘见 [企业知识库 RAG + Agent 助手项目复盘](/blog/rag-agent-backend/)。

## 七篇笔记，三种读法

| 你想解决的问题 | 从哪篇开始 | 证据到哪一步 |
|---|---|---|
| 模型能看到什么，为什么会编答案 | [注意力、采样与上下文](/blog/llm-learn/01-llm-fundamentals/) | 概念梳理 |
| 明明有这份文档，怎么找不着 | [混合检索和重排](/blog/llm-learn/02-rag-retrieval-quality/) | 有检索实现和算例 |
| 三套方案全都命中，真没差别吗 | [重新读第一次评估](/blog/llm-learn/03-rag-evaluation-ragas/) | 有前后两轮数据，口径变过 |
| 模型提议调工具，谁真正执行 | [受控的 Agent 循环](/blog/llm-learn/04-prompt-agent-react/) | 有代码和最小示例 |
| 先改写问题能找得更准吗 | [改写问题的得与失](/blog/llm-learn/05-advanced-rag-patterns/) | 改写有实测，其他方法讲思路 |
| 要更新资料，还是改变回答方式 | [微调与本地部署](/blog/llm-learn/06-finetune-and-deployment/) | 概念梳理，未在项目里训练 |
| 一次问答很慢，时间花在哪 | [框架选择和链路追踪](/blog/llm-learn/07-engineering-ecosystem/) | 有接入记录，未做性能对照 |

第一次接触模型可以顺着读。已经做过问答，先把第 2、3、5 篇放在一起看，比较同一批题怎样判命中。准备把项目交给别人试用，建议先看第 4、7 篇，再看[录屏彩排的错误记录](/blog/rag-demo-rehearsal-bugs/)。

### 想看实现，从这里切入

- 文档怎么存、怎么找，读 [pgvector 迁移](/blog/rag-pgvector-migration/)和[分块回填](/blog/rag-chunking-parent-contextual/)。检查是否改得更好，看[评估结果](/blog/rag-evaluation/)。
- 输入换成代词或图片，看[多轮追问](/blog/rag-conversational/)和[红蓝图片对照](/blog/rag-multimodal/)。
- 想核对费用，从[提示词缓存](/blog/rag-prompt-caching/)到[用量持久化](/blog/rag-usage-persistence/)，再按请求查 [Langfuse](/blog/rag-langfuse-selfhost/)。
- 准备部署，先看 [Compose 上云](/blog/rag-deploy-compose-pitfalls/)，再看[演示环境的限制](/blog/rag-demo-hardening/)。

## 后端视角：模型是一个外部服务

站在后端的角度，先把模型当成一个外部服务来对待，而不是万能的逻辑层。Prompt 只能提高模型守规矩的概率，替代不了后端校验。各阶段之外，后端要一直接住这几类工程问题：

- **调用模型**：API Key、Base URL、model 的配置管理；超时、重试、错误分类和降级；输入长度和输出 token 上限；流式输出；JSON 等结构化输出的解析；日志、requestId 和用量统计。
- **RAG 链路**：sources 由后端按检索结果生成，避免模型编造引用；文档更新后旧版本 chunk 怎么下线；用户权限在检索阶段就过滤，越权内容不进 prompt；用评估集持续跟踪召回和回答质量。
- **上线之后**：requestId 串起整条链路；token 用量和成本统计；LLM 错误率、RAG 无答案率、工具失败率；限流和额度控制；灰度发布和 Shadow Mode（新版本旁路跑真实流量、只记录不返回）；安全回归测试。

Tool Calling 和 Agent 的后端检查清单在 [Prompt 工程与 Agent 原理](/blog/llm-learn/04-prompt-agent-react/) 里。

## 怎么知道自己学到了哪一步

还是用开头的病假问题。把一条回答交给另一个人，他能不能点回原文，核对材料有没有漏，知道哪个步骤花了最多时间？如果只能看到一段流畅的回答，就从还缺的那份记录开始补。
