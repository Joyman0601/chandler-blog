---
title: "五篇文档都显示 SUCCESS，为什么 RAG 一条来源也找不到"
description: "第一次用 Compose 部署，应用连不上数据库，换了上传接口又查不到来源。最后发现 Java 要 1024 维，旧卷里的表还写着 4096。"
pubDate: 2026-07-29
tags: ["Docker", "Docker Compose", "pgvector", "PostgreSQL", "部署", "RAG"]
series: "rag"
seriesLabel: "RAG 项目"
seriesOrder: 8
---

> 一句话总结：我改过环境变量，也改过建表文件。直到进数据库看了实际列类型，才发现运行中的表一次都没变过。

## 0. 本地一个个启动，上云后一起启动

项目是一个基于 Spring Boot + pgvector 的 RAG 系统，本地开发时是这样跑的：

- Spring Boot 直接在 IDEA 里启动
- 前端 `npm run dev` 跑 Vite dev server
- pgvector 用 `docker-compose.pgvector.yml` 起一个单独的容器

现在要上云，改成 3 容器同时起：

```text
pgvector
  PostgreSQL 16 + pgvector 扩展
    ↓
app
  Spring Boot jar
  maven → jre 两阶段构建
    ↓
web
  Vue 打包 + Nginx
  反代 /api → app:19090
```

我提前一天把 `docker-compose.prod.yml` / 后端 `Dockerfile` / 前端 `Dockerfile` / `nginx.conf` / `.env.prod.example` 都写好了，看着挺完整的。真到服务器上一跑——每一个都出问题。

## 1. 首次启动，为什么 app 连接数据库被拒

现象：

```bash
docker compose -f docker-compose.prod.yml up -d
```

跑完立刻 `docker compose ps`，看到：

```text
rag-pgvector     Up 45 seconds (health: starting)
rag-app          Exited (1)
rag-web          Up 45 seconds
```

app 直接退出了。日志翻上去，是 Spring Boot 启动时连 pgvector 报 `Connection refused`——但 pgvector 明明在跑啊。

我先翻出服务依赖配置。

```yaml
app:
  depends_on:
    pgvector:
      condition: service_healthy
```

意思是「等 pgvector healthy 了再起 app」。

我起初把它解释成「等超时了，Compose 就放行」。这是我写错了。[Compose 对启动顺序的说明](https://docs.docker.com/compose/how-tos/startup-order/)讲得很清楚，`service_healthy` 要等健康检查通过。问题在于我检查的到底是什么。

**第一次启动有两件事需要分别查。**

1. [Postgres 镜像](https://github.com/docker-library/docs/blob/master/postgres/README.md)初始化时的临时实例只监听 Unix socket。我当时用的 `pg_isready` 没有指定主机，可能在本地先报 ready。应用连的是 TCP。这个时间差可以解释连接被拒，但一张事后的 `ps` 截图还原不了启动顺序。
2. 初始化 SQL 建完 `vector(4096)` 列，接下来就建 HNSW 索引。这一步确定有问题。[pgvector 的 HNSW 说明](https://github.com/pgvector/pgvector#hnsw)给普通 `vector` 列的上限是 2000 维。脚本在这里停掉，后面的建表语句也跟着落下了。

我当时又跑了一次 `docker compose up -d`，应用起来了。已有数据目录让入口脚本跳过了初始化，缺的对象却没补上。到第 5 节重建演示库，才把它们补齐。

先改对第 4 节的列定义，再处理启动时序。下面三处都救不了一条执行必定失败的建索引语句。

1. healthcheck 用 `pg_isready -h localhost`，强制走 TCP，初始化阶段的临时实例不会让它提前报 ready；
2. 加 `start_period`，给首次初始化留时间，这段时间里检查失败不计入 `retries`；
3. app 自己也要能重试连接：最省事的是 `restart: on-failure`，或者给连接池配启动等待（比如 HikariCP 的 `initializationFailTimeout`）。

```yaml
services:
  pgvector:
    image: pgvector/pgvector:pg16
    healthcheck:
      # 走 TCP，避开初始化阶段只听 socket 的临时实例
      test: ["CMD-SHELL", "pg_isready -h localhost -U $${POSTGRES_USER} -d $${POSTGRES_DB}"]
      interval: 5s
      timeout: 3s
      retries: 10
      start_period: 60s   # ← 首次 initdb 留足时间
  app:
    depends_on:
      pgvector:
        condition: service_healthy
    restart: on-failure   # ← 万一还是连早了，崩了自己再起
```

`$$` 是 compose 文件里对 `$` 的转义，让变量在容器里展开。

## 2. `docker compose ps` 报 `PG_PASSWORD is missing`——只有 `up` 带了 `--env-file`

第二个坑发生在几分钟后。我想看看容器状态：

```bash
docker compose -f docker-compose.prod.yml ps
```

结果直接报错：

```text
required variable PG_PASSWORD is missing a value: err
```

明明 `up -d` 时是能起来的啊？我 `.env.prod` 就在旁边。

**根因**：我在 `docker-compose.prod.yml` 里对敏感变量用了强校验语法：

```yaml
pgvector:
  environment:
    POSTGRES_PASSWORD: ${PG_PASSWORD:?PG_PASSWORD is required}
```

这个语法要求变量必须有值，否则报错。我当时以为 `docker compose` 只有 `up` 读 env 文件，这不对。Compose 文档的说法是：没给 `--env-file` 时，它在项目目录找 `.env`（项目目录默认是第一个 `-f` 文件所在的目录），`up`、`ps`、`logs`、`down`、`exec` 都一样。**它只认 `.env` 这个名字，不会自动读 `.env.prod`。**

我的变量写在 `.env.prod`。`up` 那次能起来，是因为带了 `--env-file .env.prod`；`ps` 没带，Compose 去找 `.env`，没找到，`PG_PASSWORD` 就没有值。所以只要文件不叫 `.env`，每条子命令都得带上：

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod ps
```

顺带一点：这类 env 文件里的变量只用来替换 compose 文件里的 `${...}`，不会自动进容器。要进容器，得在服务的 `environment` 里列出来，或者用 `env_file` 指定。

**修复**：在服务器 `~/.bashrc` 里加了个 alias（另一个办法是把文件直接命名成 `.env`，放在 compose 文件旁边）：

```bash
alias dcp='docker compose -f /opt/rag/docker-compose.prod.yml --env-file /opt/rag/.env.prod'
```

以后所有命令都用 `dcp` 前缀。教训是：env 文件不叫 `.env` 时，每条 compose 命令都要带 `--env-file`；用了 `${VAR:?...}` 强校验，漏带会直接报错，反倒容易发现。

## 3. 灌 seed 文档返 415——错走了另一个 controller

第三个坑发生在灌演示文档时。我要往新起的 pgvector 里灌 5 篇脱敏 markdown。直觉写了：

```bash
curl -X POST https://rag.chandlerblog.com/api/rag/documents \
  -H "Content-Type: multipart/form-data" \
  -F "file=@01-年假.md"
```

得到 `415 Unsupported Media Type`。改 `application/json`？也不对。换 form-data？还是不对。

**根因**：项目里其实**有两条独立的上传数据链**：

| 端点 | Controller | Service | 用途 |
|---|---|---|---|
| `POST /api/documents/upload` | `DocumentController` | `DocumentService` | 前端 Docs 页正式用，multipart 上传，异步 ingest 到 pgvector |
| `POST /api/rag/documents` | `RagController` | `RagService` | 老接口，吃 JSON body（`{title, content}`），独立老 store |

这俩是历史演进留下来的：早期只有 `RagService`（内存链），后面加了正式的 `DocumentService` 支持权限过滤、parent-child chunk、异步 ingest。**它们共用 pgvector schema 但 controller 层是解耦的**。老接口保留是为了回归测试和评估脚本还在用。

我一开始按接口 URL 里的 `/rag/` 直觉走了老链，走错了。

**修复**：换成正确端点：

```bash
curl -X POST https://rag.chandlerblog.com/api/documents/upload \
  -F "file=@01-年假.md;type=text/markdown"
```

这个坑真正的教训是**要看清楚项目里有几条数据链**。怎么判断：调接口前先按 URL 找到 controller，再看它调的 service 写到哪个 store；同一类资源有两个入口时，查清楚前端和脚本各用哪一个，别按 URL 里的词猜。

## 4. 灌完但检索为空：pgvector 的维度写死在建表 SQL 里

灌 5 篇 markdown 时都是 `SUCCESS`，`GET /api/documents` 也能看到列表。然后跑问答：

```bash
curl -X POST https://rag.chandlerblog.com/api/rag/ask \
  -H "Content-Type: application/json" \
  -d '{"question": "公司请年假的流程"}'
```

返回：

```json
{
  "answer": "根据我掌握的知识，公司年假流程一般是……",
  "sources": []
}
```

回答有一整段，`sources` 却是空的。我需要的是能指回这五篇文档的答案，于是回头查写入日志。

翻 app 日志才发现，向量写进 pgvector 时报错了，只是 ingest 状态没反映出来：

```text
ERROR: expected 4096 dimensions, not 1024
```

我 `.env.prod` 里明明写的 `VECTORSTORE_DIMENSION=1024`（用的 DashScope `text-embedding-v4`，1024 维）。

**根因**：pgvector 里的向量列**在建表时就把维度写死了**。我 `db/init/01_schema.sql` 里长这样：

```sql
CREATE TABLE document_chunk (
  chunk_id UUID PRIMARY KEY,
  document_id UUID NOT NULL,
  embedding vector(4096),   -- ← 这里硬编码 4096
  content TEXT,
  ...
);
```

这个 `vector(4096)` 是**数据库表结构层的强约束**。（4096 维本身也建不了 HNSW 索引，见 [pgvector 篇的更正](/blog/rag-pgvector-migration/)。）`.env.prod` 里的 `VECTORSTORE_DIMENSION=1024` 只是 Java 侧的向量长度断言，两处**是完全独立的配置**。

我最初按 4096 维的多模态模型建表，后来演示只做文本 FAQ，换成输出 1024 维的模型。切换时我只改了应用配置。

**修复**：

```bash
# 服务器上先 sed 改本地 SQL
sed -i 's/vector(4096)/vector(1024)/' db/init/01_schema.sql
```

改完还不够——见坑 5。

**怎么判断**：换 Embedding 模型前，先列出维度出现在哪几处。我这里是两处：Java 侧的 env 和 SQL 建表语句。我在 SQL 注释里标了这个联动关系。更规范的做法是用 Flyway 这类工具做版本化迁移，改维度就是一条迁移脚本。

## 5. `docker-entrypoint-initdb.d` 只在空卷首次初始化时跑

改完 SQL，我 `dcp restart pgvector` 想让新 schema 生效。重启后跑问答，**还是报 `expected 4096 dimensions`**。

以为 sed 没生效？`cat db/init/01_schema.sql` 一看，确实改成 1024 了。进容器 `psql` 看 pgvector 表结构，`\d document_chunk`——embedding 还是 `vector(4096)`。

**根因**：pgvector 官方镜像的 `docker-entrypoint-initdb.d/*.sql` 只在 `/var/lib/postgresql/data` **为空目录时**执行一次。只要数据卷里已经存在数据库（哪怕表全空），后续任何 pull 到的 schema.sql 改动都**不会自动执行**。

这个机制其实是合理的——避免每次 restart 都把生产数据 truncate 一遍——但作为部署新手很容易踩。

这次演示库里只有五篇可以重新导入的材料。我确认数据可以丢弃后，才移除旧卷，用改好的定义初始化新库，再把五篇重新入库。

**已有业务数据时别照搬。** 先备份并验证恢复，按现有表结构写迁移。模型和维度一起换时，可以另建向量列或新表，从原文重新生成向量、建索引，确认查询切到新数据后再处理旧列。直接重跑一份含 `CREATE TABLE IF NOT EXISTS` 的初始化脚本，已有列照样可能保持原样。

## 番外：改 `.env.prod` 后 `restart` 不生效

这个不算独立坑，但连着踩的。改完 `.env.prod` 想让新变量生效，本能反应是 `dcp restart app`。发现变量根本没进容器。

[Docker 对 restart 的说明](https://docs.docker.com/reference/cli/docker/compose/restart/)里专门提到环境变量。即使 Compose 读到了新值，旧容器仍按创建时的配置重启。

改 env 后想让变化生效，必须让 compose **recreate 容器**：

```bash
dcp up -d                        # compose 检测到 env 变化会自动 recreate
dcp up -d --force-recreate app   # 或者显式强制
```

区分：`restart` 是「进程重启，容器不变」，`up -d` 是「必要时重建容器」。

**怎么判断**：改了 env 之后，进容器 `printenv` 看一眼新值到了没有。这个坑后来[做演示加固](/blog/rag-demo-hardening/)时又碰到两次，都是同一个原因。

同类的还有一个：`${VAR:?err}` 把空字符串也当成缺失，想允许空值要用不带冒号的写法，比如 `${VAR-}`。

## 这次我认哪条验收结果

3.5 小时踩完这 5 个坑，最后端到端跑通了：

- `docker compose ps` 三容器全 Up
- 5 篇脱敏 markdown 通过 `POST /api/documents/upload` 灌入，异步 ingest 全 `SUCCESS`
- `POST /api/rag/ask` 返回中文答案 + sources 指向源 md + tokenUsage
- 浏览器 `https://rag.chandlerblog.com` 首页可访问，HTTPS 锁绿

四项里，第三项最能把前面几个问题串起来。容器活着、列表有文档、任务标成成功，这些我之前都见过。问一句只能从演示文档里找到答案的问题，点回来源，才真正走过了上传、入库、检索和回答这条路。
