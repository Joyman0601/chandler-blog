---
title: "搜「红色」却先找到蓝图，4096 维向量哪里出了问题"
description: "一红一蓝两张 64 像素方图，测出了两种图文检索接法的差异。记录请求结构、余弦相似度和图片进入 PDF 检索的过程。"
pubDate: 2026-06-26
tags: ["Java", "Spring Boot", "RAG", "多模态", "Embedding", "Qwen-VL", "PDFBox"]
series: "rag"
seriesLabel: "RAG 项目"
seriesOrder: 5
---

> 一句话总结：两张纯色图就能做一次有答案的检索。第一套接法里，「红色」和红图相似度 0.302，和蓝图却有 0.354。

## 0. 两条路：图转文 vs 同一向量空间

把图片接进 RAG，有两条路，差别很大：

1. **图转文再 embedding**：先用一个 caption / OCR 模型把图描述成文字，再对那段文字做普通文本 embedding。检索时其实是「文字 query × 文字描述」——图片信息在「描述」那一步就被有损压扁了，描述里没提到的视觉细节，永远召不回。
2. **真·多模态向量空间**（我想做的）：用 VL embedding 模型直接对**图像本身**打向量，让它落在和文本 embedding **同一个**向量空间里。文本 query 的向量和图像向量直接算 cosine，「文字找图」就是一次普通的同空间近邻检索。

我选了第二条路。它有个很容易漏掉的条件。两边输出同样长的向量，只能保证能做点积。要让距离有意义，训练和推理时还得把图像和文字放到能比较的空间里。

## 1. 坑：4096 维的向量，连红图和蓝图都分不开

我先用手头的 SiliconFlow `Qwen/Qwen3-VL-Embedding-8B`，它是 OpenAI 兼容的 `/v1/embeddings` 端点。我的 `embedImage` 实现很直觉：把图片编码成 data URL，丢进 `input` 字段。

```java
// 把图片当成一个字符串塞进 OpenAI /v1/embeddings 的 input
embedImage(bytes, mime) -> POST /v1/embeddings { "input": "data:image/png;base64,iVBORw0..." }
```

返回了 4096 维向量，HTTP 200，看着一切正常。但我写了个最朴素的验证：造一张**纯红** 64×64 图、一张**纯蓝**图，再造对应的中英文文本「红色」「蓝色」，算 cosine 看看「红色文本」是不是离红图更近。

把「红色」固定下来，比较两张图的得分。

| | 红色文本 · 红图 | 红色文本 · 蓝图 |
| --- | --- | --- |
| SiliconFlow `/v1/embeddings` | 0.302 | **0.354** ← 反而离蓝图更近 |

请求里的 data URL 占的是一个字符串位置。我怀疑服务按普通文本处理了这串 base64。响应里看不到服务端到底怎么解码，能确定的是，这次接法连「搜红色时红图排在蓝图前面」这个最小目标都没做到。

## 2. 让请求明确标出哪一段是图片

第二次我改用 **DashScope 的原生多模态 embedding 端点** `qwen3-vl-embedding`。区别在 **API 形状**——它把图片作为结构化的 content 项，而不是字符串：

```java
// DashScope 原生：文本和图像都走结构化 contents 数组，同一模型同一空间
embed(text)            -> { "input": { "contents": [ { "text":  text } ] } }
embedImage(bytes,mime) -> { "input": { "contents": [ { "image": "data:...;base64,..." } ] } }
// 响应取 output.embeddings[0].embedding，文本和图像同为 2560 维，可直接 cosine
```

换上它再跑同一个红蓝测试：

| | 匹配（同色） | 不匹配（异色） |
| --- | --- | --- |
| 红色文本 · 图 | **0.738**（红图） | 0.433（蓝图） |
| 蓝色文本 · 图 | **0.683**（蓝图） | 0.443（红图） |

同一行横着看，红图领先 0.305，蓝图领先 0.240。这回两个问题都找对了。

要说明一点：这组红蓝对照里变量不止一个。两边不只 API 形状不同，服务商、模型版本、向量维度（4096 对 2560）也都不同。它能说明 SiliconFlow 这条路分不开颜色、DashScope 这条路分得开，但不能单独证明差别全来自 API 形状。

所以我在 `EmbeddingClient` 里加了一个 `llm.embedding-style` 开关：

- `openai` 保留原有文本路径。图片以字符串传入时，要另行验证具体端点会如何解释它。
- `dashscope-multimodal`：文本和图像都走 DashScope 原生端点，图片放进 `image` 字段，按多模态请求发送。

> 验收时我只比较每一行里谁排在前面。不同模型的相似度量尺可能不同，不能把 0.738 除以 0.302 当成质量提升倍数。

## 3. PDF 里的图片怎样变成一条可检索的记录

确认端点真能吃图之后，剩下的就是把图片接进入库链路。

```text
上传 png/jpg
  → 整张图 = 1 个 IMAGE chunk

上传 pdf → PDFBox 解析
  ├→ 正文文本
  │    → 现有文本分块链路
  │    = TEXT chunk
  └→ 内嵌图片对象
       → 每张图 = 1 个 IMAGE chunk

上传 txt/md
  → 现有文本链路（完全不变）

TEXT chunk
  → EmbeddingClient.embed(text)
IMAGE chunk
  → EmbeddingClient.embedImage(bytes)
两路向量
  → 同一向量空间 → VectorStore
```

**检索链路完全不用动**：query 文本 embedding 后在同一向量空间里做近邻（vector / hybrid / rerank 都照旧），命中的 IMAGE chunk 和 TEXT chunk 一起按分数排序返回。这是「同一向量空间」最大的好处——多模态不是另起一套检索，而是让图像 chunk 混进现有检索里一起排。

几个组件：

- **`PdfParser`**（PDFBox，手写不引框架）：`PDFTextStripper` 抽正文走文本链路；遍历每页 XObject，把 `PDImageXObject` 渲染成 PNG 字节。我特意选**抽内嵌图片对象**而非整页渲染——只 embed 文档里真实存在的图，免得纯文字页也产出一张图污染召回。单张图解码失败只跳过、不中断整篇。
- **`ImageStore`**（demo 内存实现）：IMAGE chunk 不把图片字节塞进向量库，只存一个 `imageRef`，字节由 ImageStore 按 ref 持有，供展示/回填取回。生产里整体换成对象存储就行，`imageRef` 就是 objectKey 的占位，调用方不用改。
- **`DocumentChunk` 加 `modality`（TEXT 默认 / IMAGE）+ `imageRef`**：入库时按 modality 分派走 `embed` 还是 `embedImage`。IMAGE chunk 的 `content` 存一句展示用说明（如 `[图片] org-chart.png`），向量来自图像本身，content 只供 source 预览和 BM25 命中。

## 4. 原来的纯文本路径还得能跑

老规矩，新功能不许动老路径：

- `rag.multimodal.enabled` 默认 **false**：关时上传仍只收 txt/md/markdown，一律按 UTF-8 文本走，和功能引入前逐字节一致。
- `modality` 列默认 `TEXT`，pgvector schema 加 `modality` / `image_ref` 两列（默认 TEXT / null），旧数据无需迁移。
- 构造器保留无 `PdfParser` / `ImageStore` 的重载，存量测试零改动。

测试先 TDD，新增 14 个：data URL 构造、DashScope 请求体构造、PDF 抽文本+图、ImageStore 增删查、图片上传建 IMAGE chunk 且走 `embedImage`（不走 `embed`）、纯文本零回归、开关行为、**图文混排小语料里纯文本 query 召回 IMAGE chunk**，再加一个 env-gated 的真实 DashScope 集成测试（就是上面红蓝图那个，用于检查颜色能否匹配）。全量 **149 通过 / 0 失败**。

## 5. 红蓝图测不到什么

我会把这两张图留下来做接入检查。要评估 PDF 检索，还得换成有图例的折线图、颜色相近的截图，甚至两张只有标签不同的图。纯色块答对了，离读懂这些图还有距离。

另外，两条路径的维度分别是 4096 和 2560。切换时要给查询和库里的图片选同一套模型，已有向量也要一起处理。[pgvector 迁移记录](/blog/rag-pgvector-migration/)里有我在维度上付过的学费。

[下一篇](/blog/rag-conversational/)写**多轮会话 RAG**：怎么让「它的价格呢」这种带指代的追问，也能被检索正确理解。

---
*配套代码：`EmbeddingClient`（`embedImage` + `llm.embedding-style` 两风格）、`PdfParser`、`ImageStore`、`DocumentChunk.modality`、`EmbeddingClientLiveIT`（红蓝图真实端点验证）。设计与实测见仓库 `docs/multimodal-rag.md`。*
