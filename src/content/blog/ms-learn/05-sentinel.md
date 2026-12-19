---
title: "请求次次失败，Sentinel 为什么迟迟不熔断？"
description: "把异常比例、最小请求数和一秒统计窗口摆在一起看。再从 fallback 和 blockHandler 的返回值判断，调用到底发出去没有。"
pubDate: 2026-01-24
tags: ["微服务", "Sentinel", "限流", "熔断"]
series: "ms-learn"
seriesLabel: "从单体到微服务"
---

> 系列第 5 篇。每次都见到 fallback，意味着调用还在发生。要等到 Sentinel 拦住下一次，才会走到我写的 circuit-open 分支。

## 实例仍在，调用却越来越慢

还记得[第 1 篇](/blog/ms-learn/01-nacos-discovery-config/)的核心结论吗？**服务发现是「最终一致」的**——实例挂了，调用方的本地缓存还没刷新，仍会把请求发给死实例，于是连接失败。注册发现解决「找得到」，但解决不了「找到的恰好是个刚死、或正在变慢的」。

更现实的场景是：下游服务**没死，但生病了**——响应越来越慢，或者大面积报错。这时候如果调用方还傻乎乎地一直调它、一直等它，会发生什么？

- 调用方的线程都阻塞在等下游响应上，线程池被占满。
- 新请求进不来，调用方自己也开始变慢、甚至崩溃。
- 故障从下游**蔓延**到上游——这就是雪崩。

光靠注册发现兜不住这个瞬间。我们需要两样东西：**限流**（控住进来的量）和**熔断**（隔离生病的下游）。这套 demo 用 Sentinel 实现，给 ms-order 加这两道保护。规则直接写在代码里（不接 Dashboard），便于看清机制。

## Sentinel 的核心模型

记住一个公式：**资源（Resource）+ 规则（Rule）+ 兜底**。

- **资源**：一段被保护的代码（用 `@SentinelResource` 标注，给它起个名字）。
- **规则**：对这个资源的约束（限流规则 / 熔断规则）。
- **兜底**：触发约束时走的备用逻辑。

两类规则、两个兜底，分工一定要记牢，这是最容易混的地方：

| | 管什么 | 触发后 |
|---|--------|--------|
| **FlowRule 限流** | 进来的量（保护自己别被打爆） | 超额请求抛 `BlockException` → 走 `blockHandler` |
| **DegradeRule 熔断** | 出去的调用健不健康（别被病了的下游拖垮） | 跳闸后请求被拦（`DegradeException`，是 `BlockException` 子类）→ 走 `blockHandler` |

`@SentinelResource` 的两个兜底参数：

- **`fallback`**：处理**原方法抛出的业务异常**（下游真报错时走这里）。
- **`blockHandler`**：处理 **`BlockException`**（限流/熔断拦截时走这里）。

两个都配，才能在输出里清楚区分「下游报错」和「被 Sentinel 拦截」这两种不同情况。

## 规则怎么定义

ms-order 加 `spring-cloud-starter-alibaba-sentinel`，然后用 `@PostConstruct` 在启动时把规则加载到内存：

```java
@Configuration
public class SentinelConfig {

    // 资源名: 后面在 @SentinelResource(value=...) 里用同一个名字, 二者必须一致
    public static final String RES_FLOW = "order-flow-test";
    public static final String RES_DEGRADE = "order-call-unstable";

    @PostConstruct
    public void initRules() {
        // ---- 流控规则 (限流) ----
        FlowRule flow = new FlowRule();
        flow.setResource(RES_FLOW);                  // 对哪个资源限流
        flow.setGrade(RuleConstant.FLOW_GRADE_QPS);  // 按 QPS 限 (另一种是按并发线程数)
        flow.setCount(2);                            // 阈值: 每秒最多 2 次, 第 3 次起这一秒内被拒
        FlowRuleManager.loadRules(List.of(flow));

        // ---- 降级规则 (熔断) ----
        DegradeRule degrade = new DegradeRule();
        degrade.setResource(RES_DEGRADE);
        // 熔断策略: 按"异常比例"。另有 慢调用比例 / 异常数 两种
        degrade.setGrade(RuleConstant.DEGRADE_GRADE_EXCEPTION_RATIO);
        degrade.setCount(0.5);             // 阈值: 异常比例 > 50% 就跳闸
        degrade.setStatIntervalMs(1000);   // 统计窗口: 1 秒
        degrade.setMinRequestAmount(5);    // 窗口内至少 5 个请求才开始判定(样本太少不熔断)
        degrade.setTimeWindow(5);          // 跳闸后保持 OPEN 5 秒, 期间直接拒绝; 然后进入半开试探
        DegradeRuleManager.loadRules(List.of(degrade));
    }
}
```

> 真实项目里规则一般放在 Sentinel Dashboard 或 Nacos 里动态下发，这里写死在代码里是为了看清机制。

## 第一条规则数入口请求

限流资源 `order-flow-test`，QPS 阈值设 2：

```java
@GetMapping("/flow-test")
@SentinelResource(value = SentinelConfig.RES_FLOW, blockHandler = "flowTestBlocked")
public Map<String, Object> flowTest() {
    return Map.of("via", "flow-test", "result", "ok", "ts", System.currentTimeMillis());
}

// 被限流时走这里。真实场景可返回排队提示、降级数据等
public Map<String, Object> flowTestBlocked(BlockException ex) {
    return Map.of("via", "flow-test", "result", "blocked",
        "msg", "请求太快, 被限流了 (QPS>2)", "ts", System.currentTimeMillis());
}
```

注意 `blockHandler` 方法的**签名要求**：返回类型和参数要和原方法一致，末尾**多一个 `BlockException` 参数**，而且默认要和原方法**在同一个类里**。

**验证**：并发打 `/order/flow-test` 10 个请求，同一秒内只放行 2 个（`result:ok`），其余 8 个返回 `blocked`（走了 blockHandler，**业务根本没执行**）。下一秒配额刷新，再放行 2 个。

## 第二条规则看下游的失败比例

先在 ms-user 造一个「生病的下游」——约 70% 概率抛异常：

```java
// 模拟一个"不稳定的下游": 约 70% 概率抛异常 → HTTP 500。
@GetMapping("/unstable")
public Map<String, Object> unstable() {
    if (ThreadLocalRandom.current().nextInt(100) < 70) {
        throw new RuntimeException("ms-user unstable: boom");
    }
    return Map.of("result", "ok", "servedByPort", port);
}
```

ms-order 调它，同时配 `fallback` 和 `blockHandler`，把熔断的不同阶段区分开：

```java
@GetMapping("/unstable")
@SentinelResource(value = SentinelConfig.RES_DEGRADE,
    fallback = "unstableFallback", blockHandler = "unstableBlocked")
public Map<String, Object> unstable() {
    @SuppressWarnings("unchecked")
    Map<String, Object> r = restTemplate.getForObject("http://ms-user/user/unstable", Map.class);
    return Map.of("via", "unstable", "result", "ok", "downstream", r);
}

// 下游真的报错时走这里(熔断器还没跳闸的阶段): 真调了下游, 但失败 → 返回兜底
public Map<String, Object> unstableFallback(Throwable t) {
    return Map.of("via", "unstable", "result", "degraded",
        "reason", "下游异常, 走fallback兜底", "err", t.getClass().getSimpleName());
}

// 熔断器已 OPEN 时走这里: 没调下游, 直接被拒
public Map<String, Object> unstableBlocked(BlockException ex) {
    return Map.of("via", "unstable", "result", "circuit-open",
        "reason", "熔断器跳闸, 直接拒绝, 未调用下游", "block", ex.getClass().getSimpleName());
}
```

### 熔断器的三个状态

并发猛打 `/order/unstable`，能观察到熔断器在三个状态之间转换：

1. **CLOSED（闭合，正常）**：真调下游，约 70% 失败 → 每次失败走 `fallback`，返回 `degraded`。这个阶段每个请求都真的打到了下游。
2. **OPEN（跳闸）**：1 秒窗口内异常比例稳超 50% → 熔断器跳闸。之后请求**瞬间**返回 `circuit-open`、**完全不碰下游**。这就是「隔离」——不再去打扰那个生病的服务。
3. **HALF-OPEN（半开试探）**：跳闸保持 5 秒（`timeWindow`）后，放**一个**探针请求去试下游。本例下游仍 70% 坏 → 探针多半失败 → 立即重新 OPEN，如此反复。如果下游恢复健康，某次探针成功，熔断器就自动回到 CLOSED。

**关键收获**：熔断让调用方**快速失败、自我保护**，并周期性探测、自动恢复——不需要人工干预。这正是注册发现给不了的能力。

### 补充：下游「慢」而不是「错」时怎么配

开头讲的雪崩，起因是下游变慢、线程被占满；上面的实验演示的却是异常比例。下游只是慢、不报错时，异常比例熔断永远不会跳闸，要换成慢调用比例。下面是补充示例（不是这套 demo 里跑过的代码），资源名 `order-call-slow` 是示意：

```java
// 慢调用比例熔断: RT 超过 500 ms 记为慢调用, 1 秒内慢调用占比超过 50% 就跳闸
DegradeRule slow = new DegradeRule();
slow.setResource("order-call-slow");
slow.setGrade(RuleConstant.DEGRADE_GRADE_RT);  // 慢调用比例策略
slow.setCount(500);                 // 最大允许 RT(ms), 超过记为慢调用
slow.setSlowRatioThreshold(0.5);    // 慢调用比例阈值(1.8.0 起)
slow.setMinRequestAmount(5);
slow.setStatIntervalMs(1000);
slow.setTimeWindow(5);              // 跳闸后保持 5 秒
```

光有熔断还不够。熔断只统计已经结束的调用，跳闸之前，每个慢请求仍会一直占着线程。所以调用方还要给 HTTP 客户端设超时，让单次调用最多占线程这么久：

```java
@Bean
@LoadBalanced
public RestTemplate restTemplate() {
    SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
    factory.setConnectTimeout(1000);   // 建连超时 1 秒
    factory.setReadTimeout(2000);      // 等响应超时 2 秒, 超时抛异常
    return new RestTemplate(factory);
}
```

两者分工：超时管「一次调用最多等多久」，慢调用比例熔断管「大多数调用都慢时干脆别调了」。读超时要设得比慢调用阈值大，不然慢请求还没被记成慢调用，就先超时变成了异常，这时起作用的是异常比例规则。

## 失败率够高，还要看这一秒里完成了几次请求

这次我先盯住了 50%，漏看了同一条规则里的另两个数。

现象：按熔断规则，异常比例超 50% 就该跳闸，可顺序 curl 打 `/order/unstable`，**熔断器死活不跳**，每次都走 fallback，看不到 `circuit-open`。

这里设了 `minRequestAmount=5`，统计窗口只有 1 秒。假设一秒内只完成 4 次，4 次全错，异常比例也有 100%，却还没达到判定需要的最小请求数。我当时没有逐窗口计数，不能把每一次没触发都归给 curl 的启动开销。

我换了个办法，在本机同时发出一批请求，看看能不能走到另一个分支。

```bash
for i in $(seq 20); do curl -s --noproxy '*' http://127.0.0.1:9002/order/unstable & done; wait
```

这一次我看到了 `circuit-open`。同一套规则在更密集的调用下触发了。

下一次要把原因量准，我会一起记每个窗口的完成数、异常数和状态切换时刻。只数终端里出现过多少行错误，很容易把几个不同窗口的样本加在一起。

## 限流 vs 熔断：两个正交的概念

最后理清这两个常被混淆的概念：

- **限流**：控**入口流量**——「我不想接这么多请求」。保护的是**自己**。
- **熔断**：做**故障隔离**——「下游病了，先别去找它」。保护的是**自己不被下游拖垮**。

两者**正交**，常一起用：限流挡住外部洪峰，熔断隔离内部故障。一个管「进来多少」，一个管「出去的调用健不健康」。

## 小结

| 概念 | 作用 | 触发后 |
|------|------|--------|
| FlowRule 限流 | 控入口流量，保护自己 | 超额 → blockHandler，业务不执行 |
| DegradeRule 熔断 | 隔离生病下游 | 跳闸 → 瞬间拒绝，不碰下游 |
| fallback | 下游真报错（CLOSED 阶段） | 真调了，失败兜底 |
| blockHandler | 被 Sentinel 拦截（OPEN 阶段） | 没调下游，直接拒 |
| 熔断三状态 | CLOSED → OPEN → HALF-OPEN | 自动跳闸、自动试探恢复 |
| 慢调用比例 + 超时 | 下游变慢不报错时用 | 超时限住单次占用，熔断挡住后续调用 |

还有一类失败，熔断器帮不上忙。库存服务已经扣完，订单服务随后抛了异常。看[下一篇的库存对照](/blog/ms-learn/06-seata-at/)，同一个 500 会留下两种不同的结果。
