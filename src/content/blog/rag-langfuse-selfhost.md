---
title: "Langfuse 里有三条 trace，点进去为什么全是 null"
description: "自建 Langfuse v2 的两轮排查。先核对容器、反代和数据卷，再看 trace 与 generation 分别存了什么，最后把纯文本变成聊天气泡。"
pubDate: 2026-07-31
tags: ["Langfuse", "可观测性", "Docker Compose", "Nginx", "反向代理", "RAG"]
series: "rag"
seriesLabel: "RAG 项目"
seriesOrder: 10
---

> 一句话总结：数据库里明明有消息，页面上却是空的。我先查错了表，接着又把一组消息拼成了一个字符串。

> 版本说明：本文基于 Langfuse v2 自托管，架构是一个 server 容器加一个 Postgres，trace 和 observation 都存在 Postgres 里，所以第 6 节能直接查 `observations` 表。v3 起架构变了：trace、observation 迁到 ClickHouse，另外要 Redis（或 Valkey）、S3 类对象存储和一个 worker 容器（见 Langfuse 官方的 v2 → v3 升级指南）。照本文的配置部署 v3 会缺组件，直接查 Postgres 的写法也不适用。

## 0. 有数据、能看见、读得懂，是三次检查

三条问答都出现在列表里，点进详情却看不到提问。我第一反应是查数据库，查出来的 `observations.input` 偏偏有完整内容。已经搭好服务的读者可以直接跳到第 6 节，跟着这条记录走。

我想自己掌握演示记录的存储位置，也想让看演示的人能顺着一次请求看到模型读了哪些片段。这里先交代这套 v2 环境。自托管决定数据存在哪儿，对外展示还得单独检查访问范围和内容脱敏。

架构长这样：

```text
observability.rag.chandlerblog.com
  Cloudflare A 记录，DNS only
    ↓ HTTPS
Nginx（web 容器）
  TLS 终结，反代
    ↓ HTTP，走 docker 内网
langfuse-server
  Next.js，3000 端口
    ↓
langfuse-db
  Postgres 16
```

同时 Spring Boot 应用侧从 docker 内网直接上报到 `http://langfuse-server:3000`，**绕过公网 TLS**，省一次 TLS 握手 + 证书依赖。

## 1. 独立 stack + external network：观测栈解耦

第一个设计决策：`docker-compose.langfuse.yml` **不合并**进 `docker-compose.prod.yml`。

分开的原因：

- **可独立下线/升级**：观测栈更新不影响 RAG 主链路
- **可独立监控资源**：`docker stats` 看观测栈单独占多少内存
- **失败隔离**：Langfuse 挂了不能连锁把 app 拖挂

两个 stack 通过 external network 共享内网：

```yaml
# docker-compose.prod.yml (主 stack, 自动创建网络)
networks:
  rag-net:
    driver: bridge

# docker-compose.langfuse.yml (观测 stack, 引用已有网络)
networks:
  rag-net:
    external: true
    name: rag-prod_rag-net    # ← compose 默认命名规则:项目名_网络定义名
```

`rag-prod_rag-net` 这个名字来自 docker compose 的默认命名规则：**项目名（当前目录名 `rag-prod`）+ 下划线 + 网络定义名（`rag-net`）**。手动 `docker network ls` 能看到。

**启动顺序有依赖**：必须先起主 stack 创建网络，再起 langfuse stack 引用它。反过来会报「network rag-prod_rag-net not found」。

**小结**：这套设计的核心思想是「业务栈 vs 观测栈解耦」。配合 `LangfuseClient` 里的 **[fire-and-forget + `log.warn` 静默吞异常](/blog/llm-learn/07-engineering-ecosystem/)**——Langfuse 挂了，业务只是不上报 trace，不 fail 任何请求。

## 2. NEXTAUTH_URL 必须精确匹配对外 URL

这个版本用 NextAuth 处理登录。我先核对浏览器实际打开的网址和服务端生成回调地址时使用的 `NEXTAUTH_URL`。

一开始我照抄官方示例的 `docker-compose.yml`：

```yaml
langfuse-server:
  environment:
    NEXTAUTH_URL: http://localhost:3000
```

跑起来之后，本地 SSH tunnel 登录能进主页，但**任何操作都无限重定向到登录页**。cookie 也没设上。

示例里的本机地址和浏览器使用的 HTTPS 域名对不上。这里应该填对外访问的完整基础地址，包括协议和实际使用的端口。

**修复**：从 `.env.prod` 读并强校验：

```yaml
langfuse-server:
  environment:
    NEXTAUTH_URL: ${LANGFUSE_NEXTAUTH_URL:?LANGFUSE_NEXTAUTH_URL is required}
```

`.env.prod`:

```bash
LANGFUSE_NEXTAUTH_URL=https://observability.rag.chandlerblog.com
```

`:?` 强校验的原因是：这个变量忘了填一定会翻车，与其运行时排半天不如启动时立刻爆炸。

## 3. 我挂载的卷和 Postgres 写入的目录差了一层

这一步要连同镜像版本一起看。

一开始 langfuse-db 的 volume 挂成了这样：

```yaml
langfuse-db:
  image: postgres:16
  volumes:
    - langfuse_pg_data:/var/lib/postgresql   # ← 错误:挂到父目录
```

启动直接报：

```
initdb: directory "/var/lib/postgresql/data" exists but is not empty
FATAL: database directory appears to contain a database, but is missing files
```

我用的镜像在 `/var/lib/postgresql/data` 声明卷。我只给父目录挂了命名卷，子目录的数据可能落在 Docker 创建的匿名卷里。容器重建时能沿用它，不能说明以后把栈停掉再拉起，仍然接回同一份数据。

另一个线索是初始化报目录非空。我当时反复重建容器，初始化中途被打断也能造成这种现象。要确认这一点，得对照启动日志、实际挂载和目录里的 `PG_VERSION`。单凭目录非空推不出是哪次重建出了问题。

postgres 18 起默认路径改了，数据卷要挂 `/var/lib/postgresql`，用新版本时以镜像文档为准。

这套新环境里还没有要保留的记录。我清理了未完成的初始化数据，再把卷挂到下面这个目录。已有数据时应先确认实际卷并做可恢复的备份。

```yaml
volumes:
  - langfuse_pg_data:/var/lib/postgresql/data
```

**怎么判断**：挂数据卷前，先查镜像文档写的数据目录（postgres 是 `PGDATA`），不凭印象挂父目录。Redis（`/data`）、MySQL（`/var/lib/mysql`）也一样，照各自镜像的约定。

## 4. 反代配置里哪两行和这次故障无关

我把 `Upgrade` 和 `Connection` 也带上了，后来排查的这几个页面走的是普通 HTTP。本文没有证据表明需要 WebSocket 才能展示 trace。下面保留当时的配置，方便跟下一节镜像里的版本对照。

正确的反代块长这样：

```nginx
server {
  listen 443 ssl http2;
  server_name observability.rag.chandlerblog.com;

  ssl_certificate /etc/letsencrypt/live/observability.rag.chandlerblog.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/observability.rag.chandlerblog.com/privkey.pem;

  client_max_body_size 20m;    # Langfuse ingestion body 可能较大

  location / {
    proxy_pass http://langfuse-server:3000;
    proxy_http_version 1.1;              # ← WS 需要 HTTP/1.1
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 120s;             # SSE 长连接
  }
}
```

应用在容器网络里上报，浏览器却从公网看面板。两条路的访问范围不同，前者通了也得单独核对后者的登录和读取权限。

## 5. 修完还是 `SSL: no alternative certificate`——因为 `web` 镜像没 rebuild

这个坑最坑。前面 4 个都改完了，DNS 也解析到位、certbot 也签好了 observability 子域名的证书，`curl` 一测：

```bash
curl -I https://observability.rag.chandlerblog.com
# curl: (60) SSL: no alternative certificate subject name matches target host name
```

`no alternative certificate subject name`——SNI 匹配失败，fallback 到主域名的证书。可我明明在 `nginx.conf` 里加了 observability 子域名的 server 块啊。

进 web 容器 `cat /etc/nginx/nginx.conf`——**里面根本没有 observability 那段**。

**根因**：`frontend/nginx.conf` 是在 `frontend/Dockerfile` 的 build 阶段 **COPY 进镜像**的：

```dockerfile
FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/nginx.conf
```

我 `git pull` 拉到了新的 `nginx.conf`，但**没有 rebuild 镜像**。`docker compose restart web` / `docker compose up -d web`（不带 `--build`）都是**复用旧镜像**——旧镜像里的 nginx.conf 是拉取前的老版本。

**修复**：

```bash
dcp up -d --build web
```

带上 `--build` 才会重新跑 `docker build`，把新 nginx.conf COPY 进新镜像。

**小结**：Docker 里 **build-time 资产**（COPY 进的配置、静态文件）改了必须 `--build`；**run-time 资产**（挂 volume 的、env vars）改了 `up -d` recreate 就够。这是 Docker 生命周期里最容易搞混的两类。

## 6. Langfuse UI 里 trace input/output 显示 null——两轮修复

最后一个坑，也是耗时最久的。埋点代码写完，Spring Boot 侧上报了三条 `/api/rag/ask`，去 Langfuse UI 看：

**Trace 列表**：能看到 3 条 trace，时间、token 用量都有（latency 和 cost 当时显示为 0，是另外两个问题，见[录屏彩排那篇](/blog/rag-demo-rehearsal-bugs/)）。

**点进详情**：顶部 input / output 显示 `null`。子 generation 有内容。

第一直觉是「上报没塞进去」，进 langfuse-db 查：

```sql
SELECT input, output FROM observations WHERE trace_id = '...' LIMIT 5;
```

`observations.input` 是完整的 message 数组内容，**数据在数据库里**。

**根因（第一版）**：Langfuse UI 的 trace 概览**是从 trace 对象本身的 input/output 字段读的**——不是从子 generation 聚合上来。SDK 概念里，`trace` / `span` / `generation` 是三层独立的观察点，UI 每一层展示独立读取。我只在 generation 层塞了 input/output，trace 层为空。

**第一版修复**：`LangfuseTracer.buildTraceEvent` 也塞 input/output。注意 `Map.of` 不接受 null，input 或 output 为空时会直接抛 `NullPointerException`，所以 body 改用 `HashMap`，有值才放：

```java
private Map<String, Object> buildTraceEvent(TraceContext ctx, Object input, Object output) {
  Map<String, Object> body = new HashMap<>();
  body.put("id", ctx.traceId());
  body.put("name", ctx.name());
  if (input != null)  body.put("input", input);    // ← 新加
  if (output != null) body.put("output", output);  // ← 新加
  return Map.of("type", "trace-create", "body", body);
}
```

Rebuild、部署、跑问答、看 UI……**还是不对**。

进 DB 查 traces 表：`traces.input` 是我传的字符串 `"[system] xxx\n[user] xxx"`。UI 上不再是 null 了，但显示成一整段纯文本，分不出哪句是 system、哪句是 user。

**根因（第二版）**：input/output 本身可以是任意 JSON，字符串也能存、也能以纯文本显示。但 Langfuse UI 要把它渲染成 **chat 气泡**，需要的是 role / content 结构：

- `input`: `List<Map<String,String>>`，形如 `[{"role":"system","content":"..."}, {"role":"user","content":"..."}]`
- `output`: `Map<String,String>`，形如 `{"role":"assistant","content":"..."}`

我传的是拼接字符串，DB 存下来了，UI 只能把它原样当文本显示，渲染不出气泡。

**第二版修复**：

```java
// LlmClient 里埋点前构造 message 数组
List<Map<String, String>> messages = List.of(
    Map.of("role", "system", "content", systemPrompt),
    Map.of("role", "user", "content", userPrompt)
);
Map<String, String> output = Map.of(
    "role", "assistant",
    "content", answer
);

langfuseTracer.recordGeneration(ctx, messages, output, latencyMs, usage);
```

`LangfuseTracer.recordGeneration` 的参数类型也从 `String input, String output` 改成 `Object`，让 Jackson 按实际类型序列化。

Rebuild、部署、跑问答……**这次终于看到 chat 气泡了**：system 消息、user 消息、assistant 回复分块渲染。

## 我现在会用一条新 trace 对照三个位置

| 看到的症状 | 先对照哪一份数据 |
| --- | --- |
| 列表没有记录 | 应用的上报日志、目标项目和这次请求的 trace ID |
| 子调用有内容，顶部为空 | 同一 ID 下的 trace 输入输出和 generation 输入输出 |
| 能读到文字，角色挤在一块 | 输入输出的 JSON 结构，有没有分别保留角色和内容 |

排查时最容易省掉的是「同一 ID」。上一轮写进去的字符串不会随着代码更新自动变成数组，拿旧记录验证新格式，会白忙一趟。

上报失败时，我仍希望用户能拿到回答。这和[对话式改写](/blog/rag-conversational/)里的降级取舍相似。可以让观测失败留在日志里，但做演示前，我得亲自点开一条新记录，看看读者到底能看到什么。
