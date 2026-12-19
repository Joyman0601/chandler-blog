---
title: "pgvector 迁移后检索正常，HNSW 索引却没建成"
description: "集成测试用了 2 维向量，应用表却是 4096 维。回看一次只验证了读写的迁移，以及权限过滤和近邻检索怎样配合。"
pubDate: 2026-06-19
tags: ["Java", "Spring Boot", "RAG", "pgvector", "PostgreSQL", "向量检索"]
series: "rag"
seriesLabel: "RAG 项目"
seriesOrder: 1
---

> 一句话总结：我的 4096 维向量能存、能查，靠的是精确扫描。测试表只有 2 维，测试通过时我还没发现正式建索引那句 SQL 已经失败。

## 0. 重启前，我得先接受上传的文档会消失

这是我边学边搭的一个 RAG 项目。某天回头看代码，发现「向量检索」这个我一直挂在嘴边的核心能力，实现居然是这样的：

```java
// InMemoryVectorStore：把所有 chunk 塞进一个 HashMap
private final ConcurrentMap<String, Entry> entries = new ConcurrentHashMap<>();

// 检索时：遍历全部 entry，逐个算余弦相似度，排序取 topK
entries.values().stream()
        .filter(entry -> matchesFilter(entry.chunk(), request))
        .map(entry -> toSearchResult(entry, queryVector, ...))
        .sorted(...)
        .limit(request.getTopK())
```

当 demo 跑当然没问题，但它有两个我自己都过不去的硬伤：

1. **重启即丢**——数据全在内存，进程一停，上传的所有文档和 embedding 全没了。每次重启都要重新灌一遍数据，烦。
2. **线性扫描**——每次检索都把所有向量算一遍。几百条无所谓，真到几十万条就慢得没法用了。

遍历一遍算余弦当然也算向量检索。它还给了我一个很好的对照组，换存储后可以拿同一个查询核对结果和可见范围。

目标我定得很克制：**只换向量库后端**，别的不动。新增一个 pgvector 实现，用开关切换，内存实现保留下来当默认值和单元测试用。我给自己定的成功标准就一条——**开关一关，一切照旧，107 个测试一个不挂**。

## 1. pgvector 是什么

PostgreSQL 大家都熟，关系型数据库。**pgvector 是它的一个扩展**，装上之后 PG 就多了一个 `vector` 数据类型和一套向量运算能力。

```sql
CREATE EXTENSION IF NOT EXISTS vector;        -- 装扩展
embedding vector(4096)                         -- 一个能存 4096 维向量的列
```

存 4096 维没问题，但这个维度建不了 HNSW 索引，见第 5 节。

它支持三种距离运算符：

- `<=>` 余弦距离（cosine）
- `<->` 欧氏距离（L2）
- `<#>` 负内积

我用 `<=>`，因为原来的内存实现算的就是余弦相似度，得对齐语义，不然结果会对不上。

pgvector 默认可以做精确近邻查询，也可以另建近似最近邻索引。迁移存储、创建索引、让查询用上索引，是三个可以独立验收的步骤。

为什么选 pgvector 而不是 Qdrant / Elasticsearch？主要是图省事：一个 PostgreSQL 实例，既能做向量检索，又能顺手把后面想做的 usage 持久化、文档元数据落库一起解决，不用再多引入一个组件。学习项目，能少装一个是一个。

## 2. 改了哪些东西

```text
pom.xml
  加 jdbc、postgresql 依赖
db/init/01_schema.sql
  建表、HNSW 索引、预留 usage 表
docker-compose.pgvector.yml
  一键起 pgvector 容器
vector/PgVectorStore.java
  新：pgvector 后端实现（核心）
vector/Bm25Scorer.java
  新：抽出共享的 BM25 打分
vector/InMemoryVectorStore.java
  改：加一行开关注解，逻辑不动
application.yml
  加开关和 datasource 配置
vector/PgVectorStoreIT.java
  新：连真 PG 的集成测试
```

文件不多。真正让我琢磨了挺久的是接下来三个设计点（第 3–5 节），下面我尽量讲「我当时为什么这么想」，而不是干巴巴列「做了什么」。

---

## 3. 先保住没有数据库的测试环境

### 我担心的事

我要新增 `PgVectorStore`，但**特别不想动** `InMemoryVectorStore`。因为现有测试代码里到处直接 `new InMemoryVectorStore()`，甚至有个测试还继承了它：

```java
// RagSearchCacheTest 里
private static class CountingVectorStore extends InMemoryVectorStore { ... }
```

只要我把内存实现删了或者改了构造函数，这些测试就得跟着改一圈。改测试这种事一旦开始就停不下来，很容易越改越乱，所以我一开始就告诉自己：内存实现一个字都别动。

### Spring 怎么决定用哪个实现

先补个背景，怕后来的我自己忘了。Spring 管理一堆「Bean」（被它托管的对象）。当 `RagSearchService` 说「我需要一个 `VectorStore`」，Spring 会从所有候选实现里挑一个注入进去。

问题来了：现在有**两个** `VectorStore` 实现（内存的、pgvector 的）。Spring 默认就懵了——「俩都行，我给你哪个？」然后启动直接报错。

### 解法：@ConditionalOnProperty

我给两个实现各加一个**条件注解**，让它们「自己看配置决定要不要被启用」：

```java
// 内存实现：当 vectorstore.backend=memory 时启用；没配置时也默认启用（matchIfMissing）
@Component
@ConditionalOnProperty(name = "vectorstore.backend", havingValue = "memory", matchIfMissing = true)
public class InMemoryVectorStore implements VectorStore { ... }

// pgvector 实现：只有当 vectorstore.backend=pgvector 时才启用
@Component
@ConditionalOnProperty(name = "vectorstore.backend", havingValue = "pgvector")
public class PgVectorStore implements VectorStore { ... }
```

`@ConditionalOnProperty` 的意思就是「**只有某个配置项等于某个值时，这个 Bean 才存在**」。

- 配 `vectorstore.backend=memory`（或者干脆不配，靠 `matchIfMissing=true` 兜底）→ 只有内存实现存在。
- 配 `vectorstore.backend=pgvector` → 只有 pgvector 实现存在。

按上面两种有效配置，Spring 每次只装配一个实现。拼错开关值还要另查，条件注解不会替我纠正配置。

### 107 个测试到底覆盖了什么

- 默认值是 `memory`，所以什么都不改、直接跑测试，用的还是内存实现，行为和以前一模一样。
- 测试里的 `new InMemoryVectorStore()` 是**手动 new**，绕过了 Spring 的装配，跟开关压根没关系，照样能跑。
- pgvector 实现只在显式打开开关时才登场。

这就是「零回归」的底层逻辑：**新增而不是修改，用配置把两条路径隔开**。我跑完全量测试，107 个全过，包括那个验证「Spring 容器能正常启动」的 `ApplicationContextSmokeTest`——说明默认 memory 模式下容器装配没被我搞坏，这下放心了。

> 中途还踩了个隐藏的坑：加了数据库依赖后，Spring 默认会尝试连数据库，没 DB 就启动失败。但 memory 模式根本不该需要数据库啊。于是我在默认配置里**排除了数据库自动配置**（`DataSourceAutoConfiguration`），只在 pgvector 模式下才把它重新启用。这样 memory 模式裸启动，完全不碰数据库。

---

## 4. 设计点二：用 SQL WHERE 表达权限过滤

这一点是我整个改造里最有意思、也最费脑子的地方。

原来的内存实现里，权限过滤是用 Java 代码一条条判断的。比如「这个 chunk 当前用户能不能看见」：

```java
// InMemoryVectorStore.canAccess（简化）
if (visibility == PRIVATE)    return userId.equals(chunk.getOwnerId());          // 私有：只有主人能看
if (visibility == DEPARTMENT) return departmentIds.contains(chunk.getDepartmentId()); // 部门：同部门能看
if (visibility == TENANT || visibility == PUBLIC) return true;                   // 租户/公开：都能看
if (visibility == CUSTOM)     return 命中 allowedUserIds 或 allowedRoleIds;        // 自定义：白名单
```

它的逻辑是：**先把所有 chunk 拉进内存，再用这些 if 一个个过滤掉没权限的**。

但到了 pgvector，数据在数据库里，我总不能把几十万条全拉进内存再过滤吧——那数据库不就白用了。正确的做法是：**把这套权限逻辑翻译成 SQL 的 WHERE 条件，让数据库在检索时就只返回有权限的数据。** 这个「翻译」过程我前前后后改了好几版才对齐。

### 翻译后长这样

```sql
SELECT *, 1 - (embedding <=> ?::vector) AS score
FROM document_chunk
WHERE tenant_id = ?                              -- 租户隔离：只看自己租户的
  AND status = ? AND document_status = ?         -- 状态过滤：只看 ACTIVE/READY 的
  AND (                                           -- 权限分支（对应上面那些 if）：
        visibility IN ('TENANT', 'PUBLIC')                          -- 租户/公开
     OR (visibility = 'PRIVATE'    AND owner_id = ?)                -- 私有：是我的
     OR (visibility = 'DEPARTMENT' AND department_id IN (?, ?))     -- 部门：我的部门
     OR (visibility = 'CUSTOM'     AND (                            -- 自定义白名单：
            allowed_user_ids @> ARRAY[?]::text[]                    --   用户白名单含我
         OR allowed_role_ids && ?::text[]                           --   或角色白名单和我有交集
        ))
      )
ORDER BY embedding <=> ?::vector                  -- 按余弦距离排序（最像的在前）
LIMIT ?                                            -- 取 topK
```

几个我自己觉得有点东西的细节：

**1）`1 - (embedding <=> ?::vector) AS score`**
`<=>` 算的是余弦**距离**（越小越像，范围 0~2），而原代码用的是余弦**相似度**（越大越像，范围 -1~1）。`相似度 = 1 - 距离`，加这一步换算，是为了让新后端返回的 score 和老实现语义完全一致，上层那套「分数阈值过滤」就不用动了。一开始我忘了换算，结果排序全反了，debug 了好一会儿才反应过来。

**2）数组运算符 `@>` 和 `&&`**
CUSTOM 可见性有两个白名单：允许的用户列表、允许的角色列表，在 PG 里存成数组类型 `text[]`。

- `allowed_user_ids @> ARRAY['user_001']`：「这个数组**包含** user_001 吗」——判断用户在不在白名单。
- `allowed_role_ids && ['finance','hr']`：「两个数组**有没有交集**」——判断用户的角色和白名单角色有没有重叠。

数组条件也可以考虑 GIN 索引。实际计划还取决于租户条件、候选规模和排序方式。

**3）参数化查询，不是拼字符串**
所有用户传进来的值（userId、部门、角色）都用 `?` 占位、用参数传进去，**绝不直接拼进 SQL 字符串**。这是防 SQL 注入的基本功——要是把 userId 直接拼进去，别人传个 `' OR 1=1 --` 就能绕过所有权限了。

### 为什么我觉得这步值得

把权限过滤「下推到数据库」，是真实系统里该有的做法。写完之后我自己想通了两件以前模模糊糊的事：

- 为什么不能把数据全捞出来在应用层过滤——又慢又有安全隐患，数据多了直接拖垮内存。
- 租户隔离、行级权限这些事，SQL 天然就能做，而且能做得又快又安全，不用自己在 Java 里堆 if。

把 visibility 的五种可见性翻译成 SQL 的 OR 分支、租户隔离放 WHERE 第一条、CUSTOM 白名单用数组运算符配 GIN 索引——这套东西真正写一遍，比看十篇博客都记得牢。

### 带过滤条件时，HNSW 可能返回不足 topK

权限 WHERE 和 `ORDER BY 距离 LIMIT` 写在一起，有个坑当时没想到。走 HNSW 索引时，pgvector 先从图里取一批候选，再拿 WHERE 过滤。候选数由 `hnsw.ef_search` 决定，默认 40。README 举的例子是：条件只匹配 10% 的行时，平均只剩 4 行。条件越严，返回的行数越可能不足 topK。

两种补法都写在 pgvector README 里：

```sql
-- 1) 调大候选数（只影响当前事务）
BEGIN;
SET LOCAL hnsw.ef_search = 200;
SELECT ... ORDER BY embedding <=> ?::vector LIMIT 10;
COMMIT;

-- 2) pgvector 0.8.0 起：结果不够就接着扫索引
SET hnsw.iterative_scan = relaxed_order;
-- 最多再扫多少条由 hnsw.max_scan_tuples 控制，默认 20000
```

`relaxed_order` 返回的结果可能略微乱序。README 建议外面再按距离排一次：

```sql
WITH r AS MATERIALIZED (
  SELECT chunk_id, embedding <=> ?::vector AS distance
  FROM document_chunk
  WHERE tenant_id = ?
  ORDER BY distance LIMIT 10
)
SELECT * FROM r ORDER BY distance;
```

要严格保持顺序，可以用 `strict_order`，代价是多扫一些。我这个项目在 4096 维期间其实没建成索引（见第 5 节），检索走的是精确扫描，WHERE 过滤完再排序，不会少返回；后来换成 1024 维、索引建上之后才需要留意这一条。

---

## 5. 4096 维的建索引语句为什么没跑通

### 先看我原本想省掉哪一步

回到最开始的痛点：内存实现每次检索都把**所有**向量算一遍余弦相似度，这叫**暴力检索（brute-force）**，复杂度 O(N)，N 是文档数。十万条就是十万次计算，慢。

**ANN（Approximate Nearest Neighbor，近似最近邻）** 是解法：不追求「绝对找到最像的那个」，而是「极大概率找到最像的那几个」，用一点点精度换巨大的速度。

**HNSW（Hierarchical Navigable Small World，分层可导航小世界）** 是现在最主流的 ANN 索引。我自己理解的时候打了个比方：

> 想象你要在一座城市找离你最近的咖啡店。暴力法是挨家挨户量遍全城。HNSW 像是「先看高速路网，快速跳到大概区域；再看城市主干道，缩小到那个街区；最后走街串巷精确定位」。它把向量组织成**多层图**：上层稀疏、跳得远，下层密集、找得准。查询时从上往下逐层逼近，跳过绝大多数无关向量。

下面是原来的 SQL。**在前面的 4096 维表上它会失败**，我把它留在这里，方便对照建表语句。

```sql
CREATE INDEX ON document_chunk USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);
```

- `vector_cosine_ops`：告诉索引「我用余弦距离」（要和查询用的 `<=>` 对应）。
- `m = 16`：每个节点在图里连多少条边。越大越准，但索引越大、建得越慢。
- `ef_construction = 64`：建索引时每步考察多少候选。越大越准，建得越慢。

[pgvector 的维度限制](https://github.com/pgvector/pgvector#hnsw)按索引和数据类型分别列出。HNSW 和 IVFFlat 对普通 `vector` 最多索引 2000 维，`halfvec` 最多 4000 维。4096 两个都超了。

所以在 4096 维期间，这条索引一次也没建成过。`01_schema.sql` 是容器首次初始化时执行的，跑到这句就报错中断：前面的建表已经生效，这句和它后面的语句都没执行。表上没有向量索引，检索一直走的是全表精确扫描。我当时没察觉，有两个原因：一是数据量小，精确扫描也不慢；二是集成测试 `PgVectorStoreIT` 自己建了一张 2 维向量的测试表，在那张表上建 HNSW 没问题，测不到维度上限。直到部署上云时换成 1024 维的模型、删卷重新初始化（见[部署那篇](/blog/rag-deploy-compose-pitfalls/)的坑 4、坑 5），这条索引才真正建上。

4096 维想走索引，有几条路可选：

1. **降维**：不少 Embedding 模型有输出维度参数，直接要 1024 维这类较低维度，列改成 `vector(1024)`。我最后走的是这条：部署时换成了 1024 维的模型。
2. **二值量化加重排**：用 `binary_quantize` 建表达式索引（`bit` 类型最多 64000 维），先按汉明距离粗召回，再用原向量重排。半精度 `halfvec` 上限 4000，装不下 4096。
3. **不建索引**：数据量小的时候走精确扫描，结果和暴力检索一样，本节说的 HNSW 收益也就没有了。4096 维那段时间，我实际就处在这个状态，只是不是主动选的。

第 2 条的写法，照 README 的例子改成本文的表：

```sql
CREATE INDEX ON document_chunk USING hnsw
  ((binary_quantize(embedding)::bit(4096)) bit_hamming_ops);

SELECT * FROM (
  SELECT * FROM document_chunk
  ORDER BY binary_quantize(embedding)::bit(4096)
           <~> binary_quantize(?::vector)
  LIMIT 100                       -- 先粗召回 100 条
) t
ORDER BY embedding <=> ?::vector  -- 再按余弦距离重排
LIMIT 10;
```

上面是可选方案，我实际走的是第一条。以后要比较近似检索，就在同一批数据上保留精确查询当参照，同时记录前 K 条有多少重合、耗时分布怎样变化。

### 那 BM25 呢？为什么留在应用层

我这项目是**[混合检索](/blog/llm-learn/02-rag-retrieval-quality/)**：向量检索（找语义相似）+ BM25 关键词检索（找字面精确匹配，比如订单号 A12345）+ RRF 融合。

向量这一路交给 pgvector 计算距离，另一条关键词检索该放在哪儿？

1. **用 PG 的全文检索**（`to_tsvector` / `ts_rank`）。但中文分词得额外装 `zhparser` / `pg_jieba` 扩展，装起来麻烦，而且跟我原来手写的 BM25 行为不一定一致。
2. **BM25 继续在应用层算**：先用 SQL（带上面那套权限 WHERE）把候选 chunk 捞出来，再在 Java 内存里跑原来那套 BM25 打分。

我选了 **2**。理由：

- 改动最小，**行为和内存实现完全一致**（用的就是同一份 BM25 代码）。
- 大语料下加了个候选上限（`LIMIT 2000`）兜底，不会把全表拉进内存。
- 整体也说得通：稠密召回走 HNSW 索引，关键词召回在应用层用 BM25，两路结果再 RRF 融合。

折腾全文检索的中文分词，对一个学习项目来说收益不大，留个 TODO 以后真有需要再说。

### 顺手做的一个小重构：抽出 Bm25Scorer

原来 BM25 的分词和打分逻辑（约 80 行）写死在 `InMemoryVectorStore` 里，是私有方法。现在两个后端都要用它，我把它抽成了一个独立的工具类 `Bm25Scorer`：

```java
public final class Bm25Scorer {
    // 内存和 pgvector 两个后端共用这一份打分逻辑，保证混合检索行为一致
    public static List<VectorSearchResult> score(String queryText, List<DocumentChunk> corpus, int topK) { ... }
}
```

两个实现都调它，**不重复代码、行为天然一致**。这也是为什么 `keywordSearch` 相关的测试不用改——逻辑搬了个家，但算出来的分数一模一样。

---

## 6. 怎么验证的

**默认 memory 模式（不需要数据库）：**

```bash
mvn test    # 107 passed, 0 failed —— 证明零回归
```

**pgvector 真路径：**

```bash
# 1. 一键起带 pgvector 的 PostgreSQL，初始化 SQL 自动执行
docker compose -f docker-compose.pgvector.yml up -d

# 2. 跑连真库的集成测试（默认禁用，设了 PG_URL 才跑）
PG_URL=jdbc:postgresql://localhost:5432/rag PG_USER=rag PG_PASSWORD=rag \
  mvn test -Dtest=PgVectorStoreIT

# 3. 想看索引到底有没有生效，连进去 EXPLAIN ANALYZE 看执行计划是否命中 HNSW
```

我没保留当时的执行计划。能断定的是，未建成的索引不可能被使用。换成 1024 维后，即使索引存在，表很小时规划器也可能选顺序扫描。验证时要用实际的权限条件、距离升序和 `LIMIT`，再去执行计划里核对 `Index Scan` 后面的索引名。

集成测试 `PgVectorStoreIT` 我故意做成「只在设了 `PG_URL` 时才运行」，没有 PG 的环境自动跳过，不影响默认全绿。它覆盖的场景和内存实现的单元测试一一对应：权限过滤、版本过滤、私有/部门/自定义可见性、关键词检索、向量 round-trip——就是为了确认 SQL 翻译之后的行为，和内存语义真的完全一致。

## 7. 要补的是一张和应用同维度的测试表

如果只再加一个测试，我会让它从空库执行应用的初始化脚本，确认最后一张表和指定索引都存在，再按应用使用的维度插入向量。这样 2 维小表仍然负责测查询逻辑，部署脚本失败也不会被它遮住。

这还牵涉下一篇的 [usage 记录](/blog/rag-usage-persistence/)。它的表也写在同一份 SQL 里，脚本中途停掉，出问题的就不止检索了。

---
*配套代码：开关 `vectorstore.backend`、pgvector 实现 `PgVectorStore`、共享打分 `Bm25Scorer`、建表 `db/init/01_schema.sql`、集成测试 `PgVectorStoreIT`。*
