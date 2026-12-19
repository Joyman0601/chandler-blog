---
title: "演示站一天能问多少次？从 Nginx 限流到模型配额"
description: "把日配额从 100 改到 500，第 101 次还是被拒。沿请求走过 Nginx、访问校验、只读知识库和进程内计数器，找到真正生效的配置。"
pubDate: 2026-07-30
tags: ["Spring Boot", "安全", "限流", "Filter", "Nginx", "RAG"]
series: "rag"
seriesLabel: "RAG 项目"
seriesOrder: 9
---

> 一句话总结：一条提问可以触发多次模型调用。Nginx 数请求，应用数 chat 调用，账单还得看实际用量。

## 0. 私发出去的网址，也可能被转到群里

当时我顾虑的是那 100 块预充值，知识库里只放了 5 篇脱敏文档。我想让收到链接的人直接试问答，又不想让访客改掉下一位要看的材料。

这就有三个不同的决定要做。谁能进来？进来以后能改什么？如果链接被转发，一天愿意让模型跑多少次？我把检查放在下面四个位置。

```text
公网请求
  ↓
第 1 道：Nginx limit_req_zone
  按 IP 限制速率和并发数
  ↓
第 2 道：DemoTokenFilter
  Token 校验，可选严格模式
  ↓
第 3 道：UploadEndpointGuard
  关闭 upload/delete 接口，返 403
  ↓
业务逻辑
  ↓
第 4 道：LlmQuotaService
  日切配额，只计 chat（贵的）
  ↓
LLM API
```

图里的最后一层只管当前 Java 进程发起的 chat 调用。输入长短、模型单价、向量化和精排费用都不在这个计数器里。

## 1. Nginx 先管速率和并发

放最外面的原因很简单——**恶意流量还没进 Spring Boot 就被拒**，省了应用层的处理成本。

配置在 `frontend/nginx.conf` 里：

```nginx
http {
  limit_req_zone $binary_remote_addr zone=rag_api:10m rate=30r/m;
  limit_conn_zone $binary_remote_addr zone=rag_conn:10m;

  server {
    location /api/ {
      limit_req zone=rag_api burst=20 nodelay;
      limit_req_status 429;
      limit_conn rag_conn 10;
      proxy_pass http://app:19090;
    }
  }
}
```

几个参数解释一下：

- `rate=30r/m`：每个 IP 每分钟 30 个请求。折算 2 秒一个，看演示的人正常操作完全够。
- `burst=20`：在速率之外，允许瞬时多出 20 个（比如打开页面时并发的几个 API 请求；静态资源不在 `/api/` 下，不受这条限制）。
- `nodelay`：突发请求立刻处理，不排队。排队反而会拖高延迟。
- `limit_conn rag_conn 10`：单 IP 同时在处理的请求不超过 10 个。防止长连接被恶意占用。
- `limit_req_status 429`：返 HTTP 429 而不是默认的 503，让客户端知道是限流不是服务挂了。注意它只管 `limit_req`；`limit_conn` 拒绝时的状态码由 `limit_conn_status` 决定，我没配，所以还是默认的 503。

**为什么不用 Spring Boot 层的 Bucket4j？** 主要是**分层原则**：Nginx 挡得住的就在 Nginx 挡，别让请求进 Java 应用层。Bucket4j 是应用内的更精细控制（比如按 userId 限流），演示项目用不到。

## 2. DemoTokenFilter 决定谁能进来

我用 `OncePerRequestFilter` 做校验，给它较高的执行优先级 `@Order(HIGHEST_PRECEDENCE + 10)`。

核心逻辑非常朴素：

```java
@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 10)
public class DemoTokenFilter extends OncePerRequestFilter {

  private final DemoProperties props;

  @Override
  protected void doFilterInternal(HttpServletRequest req,
                                  HttpServletResponse res,
                                  FilterChain chain) throws ... {
    // 1) bypass 无关请求
    String uri = req.getRequestURI();
    if (uri.equals("/error") || uri.equals("/favicon.ico")
        || "OPTIONS".equals(req.getMethod())) {
      chain.doFilter(req, res);
      return;
    }

    // 2) 关键设计:token 为空 = 放行
    String expected = props.getToken();
    if (expected == null || expected.isBlank()) {
      chain.doFilter(req, res);
      return;
    }

    // 3) 非空 → 严格校验 header 或 query
    String provided = req.getHeader("X-Demo-Token");
    if (provided == null) provided = req.getParameter("token");
    if (!expected.equals(provided)) {
      write401(res);
      return;
    }
    chain.doFilter(req, res);
  }
}
```

关键设计点是**「Token 为空 = 放行」**。因为演示环境默认是**开放访问**的，访客不用带任何 header 都能玩。等某天发现被爬虫刷了，只需要在 `.env.prod` 里填一个非空 token + `dcp up -d --force-recreate app`，立刻切到强鉴权模式。

这个「同一份代码两种模式」的写法比「两套 filter」优雅——不用改代码、不用重新编译，只改一个环境变量。

**踩坑警告**：docker compose 的 `${DEMO_TOKEN:?required}` 语法**把空字符串也算 missing**。想让 token 可选（空=放行，非空=校验），必须用 `${DEMO_TOKEN-}`（未设置或空都用默认空）。带冒号的 `:?` 和不带冒号的 `?` 差一个字符，语义完全不同。

## 3. UploadEndpointGuard 让文档保持只读

演示环境的知识库是**只读**的——我灌了 5 篇脱敏 markdown，不希望任何人上传新文档、或者删掉已有的。

`HandlerInterceptor` 实现：

```java
@Component
public class UploadEndpointGuard implements HandlerInterceptor {

  private final DemoProperties props;
  private static final Set<String> BLOCKED_METHODS =
      Set.of("POST", "PUT", "DELETE");
  private static final List<String> BLOCKED_PATHS = List.of(
      "/api/documents",       // 新链 DocumentController
      "/api/rag/documents"    // 老链 RagController(评估脚本用)
  );

  @Override
  public boolean preHandle(HttpServletRequest req,
                           HttpServletResponse res,
                           Object handler) throws ... {
    if (props.isUploadEnabled()) return true;              // 开关开着直接放行

    String method = req.getMethod();
    if (!BLOCKED_METHODS.contains(method)) return true;    // GET 请求(列表/详情)不挡

    String uri = req.getRequestURI();
    boolean matched = BLOCKED_PATHS.stream()
        .anyMatch(p -> uri.equals(p) || uri.startsWith(p + "/"));

    if (matched) {
      write403(res);
      return false;
    }
    return true;
  }
}
```

为什么用 `HandlerInterceptor` 而不是 Filter？

- **Filter** 更靠前，能拦所有请求（包括静态资源）。
- **HandlerInterceptor** 只在 Spring MVC 路由匹配后才跑，能拿到具体的 controller handler。

上传接口只在 controller 层，用 Interceptor 更合适——如果 URL 没匹配到任何 controller，让 Spring 自己返 404 就行，不用我先挡。

**要挡两条数据链**：`/api/documents/**`（新链，前端 Docs 页用）和 `/api/rag/documents(/**)`（老链，评估脚本用）。写 blocklist 的时候差点漏了老链，因为前端根本不调它，靠 grep 全项目 `POST.*documents` 才补上。

## 4. 在发起 chat 的地方计数

一次 Agent 提问可能先决定调工具，再读结果、写答案。按入口请求扣一次，就漏掉了后面的模型调用。所以我把计数放进模型客户端。

设计目标：

1. **只计 chat，不计 embed/rerank**：chat 贵 embed 便宜，配额只挡贵的。
2. **每天自动重置**：演示可能连续几天进行，每天有新额度。
3. **不引依赖**：不要 Redis，就用 JVM 内的 `AtomicLong`。演示环境单实例够用。
4. **超限返 429 JSON**：客户端能识别是配额问题不是服务挂了。

核心实现：

```java
@Service
public class LlmQuotaService {

  private final AtomicLong count = new AtomicLong();
  private volatile LocalDate windowDate;
  private final DemoProperties props;
  private static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");

  public synchronized void assertAndIncrement() {
    LocalDate today = LocalDate.now(ZONE);
    if (!today.equals(windowDate)) {
      windowDate = today;
      count.set(0);
    }
    long current = count.incrementAndGet();
    long limit = props.getMaxDailyLlmCalls();
    if (current > limit) {
      throw new LlmQuotaExceededException(limit);
    }
  }
}
```

几个细节值得说：

**按北京时间过零点。** 容器如果使用 UTC，默认时区的零点对应北京时间早上 8 点。显式指定 `Asia/Shanghai` 后，演示站按我预期的日期换新额度。

**`AtomicLong` + `volatile LocalDate` + `synchronized`**：`AtomicLong` 单独用不够，因为「检查日期 + 判断计数」不是原子的。我一开始想避免用 `synchronized`（觉得会拖并发），但演示环境 QPS 也就个位数，简单可靠比什么都强。

**只在 chat 通路里 assert**：`LlmClient.generateWithUsage` 和 `streamChat` 各调一次 `assertAndIncrement`。`EmbeddingClient` 和 `RerankClient` **不调**——embed 用来 ingest 文档，一次上传要几十次调用，一起算配额一天就没了。

**超限用异常传递**：

```java
public class LlmQuotaExceededException extends RuntimeException {
  private final long limit;
  ...
}

@RestControllerAdvice
public class LlmQuotaExceptionHandler {
  @ExceptionHandler(LlmQuotaExceededException.class)
  public ResponseEntity<Map<String, Object>> handle(LlmQuotaExceededException ex) {
    return ResponseEntity.status(429).body(Map.of(
        "error", "demo_quota_exhausted",
        "limit", ex.getLimit(),
        "message", "演示额度已用完，请查看录屏地址：..."
    ));
  }
}
```

`@RestControllerAdvice` 统一转成 429 JSON。流式接口稍微特殊——SSE 通路里得手动 `emitter.completeWithError(quotaEx)`，让异常沿 emitter 传给客户端。

## 5. 配额从 100 调到 500，第 101 次还是失败

部署后我把 `.env.prod` 里的日配额 `DEMO_MAX_DAILY_LLM_CALLS` 从 100 改成 500，然后 `dcp restart app`。按新配置要到第 501 次调用才该被拒，实际第 101 次就被拒了，进容器 `printenv` 一看还是 100。原因是 `restart` 不重建容器、不会重读 env，要用 `dcp up -d --force-recreate app`，细节见[部署那篇的番外](/blog/rag-deploy-compose-pitfalls/)。Token 配置也因为同一个原因白改过一次。

## 6. 收到拒绝响应，先看哪一层回的

验收时我会先用普通访客的身份做两件事。问一次年假流程，应该能看到答案和来源。尝试写入文档，应该收到 403。两者都成立，才说明知识库能查又能保持原样。

我原先还给 40 个同时到达的请求写了一个固定比例的预期，回头看，连单位都没对上。`30r/m` 控制平均速率，`burst` 允许短时突发，`limit_conn` 看的是同一时刻仍在处理的请求。模型答得越慢，并发名额就占得越久。

| 看到什么 | 接着查什么 |
| --- | --- |
| Nginx 返回 429 | 对照访问日志和速率限制 |
| Nginx 返回 503 | 看错误日志有没有并发限制记录，也要排除上游故障 |
| 应用返回带配额说明的 429 | 核对容器实际读到的上限和当天 chat 计数 |

我愿意为单实例演示接受一个限制。重启进程会丢掉计数，横向扩容后每个实例也会各算一份。真要控制花费，还得按模型和用量对账，核实供应商侧能设置的消费上限。[调用记录落库](/blog/rag-usage-persistence/)是我接着做的一步。
