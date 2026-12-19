---
title: "同一次查用户，分别用 RestTemplate、Feign 和 Dubbo 写"
description: "把订单服务查用户的调用换三种写法，比较接口放哪、谁构造请求、单模块怎么构建，再复盘两组各 30 次的计时。"
pubDate: 2026-01-03
tags: ["微服务", "Feign", "Dubbo", "RPC"]
series: "ms-learn"
seriesLabel: "从单体到微服务"
---

> 系列第 3 篇。Feign 平均 7.4 毫秒，Dubbo 平均 8.5 毫秒。这两个数测的是一次下单请求，真正换掉的却只有中间查用户的那一跳。

## 从同一个 getById 开始

在一个进程里，订单模块手里有个对象就能调 `userService.getById(1)`。拆开以后，得有人把编号送到另一个进程，再把用户对象带回来。第一版里，这些事都写在调用方。

```java
// 【方式1: RestTemplate】手写 URL, 手动指定返回类型
@GetMapping("/create")
public Map<String, Object> create(@RequestParam Long userId) {
    @SuppressWarnings("unchecked")
    Map<String, Object> user = restTemplate.getForObject(
        "http://ms-user/user/" + userId, Map.class);
    return Map.of("via", "RestTemplate", "orderId", System.currentTimeMillis(),
        "userId", userId, "userFromRemote", user);
}
```

能用，但有几个不爽的地方：要手拼 URL 字符串（容易写错）、要手动指定返回类型（`Map.class`，拿不到强类型）、调用代码和「远程」这件事强耦合。

有没有办法让远程调用**像调本地方法一样**？这就引出了 Feign 和 Dubbo。

## 公共契约模块：ms-api

在讲两种方式之前，先说一个设计：新增一个 `ms-api` **公共契约模块**，里面放调用双方共享的东西——DTO、Feign 接口、Dubbo 接口。

为什么要单独抽一个模块？因为调用方和被调方需要**对同一份接口定义达成一致**。把契约放在公共模块，两边都依赖它，就不会出现「一方改了字段、另一方不知道」的问题。

## 方式二：Feign —— 声明式 HTTP

Feign 的核心思想是：**你只声明「接口长什么样」，Feign 在运行期自动帮你生成实现。**

在 ms-api 里声明一个接口：

```java
// 声明式 HTTP 客户端: 只写"接口长什么样", Feign 在运行期自动生成实现。
// name = 目标服务名(ms-user), Feign 会结合 Nacos + 负载均衡解析真实地址。
// 方法上的 @GetMapping("/user/{id}") 必须与 ms-user 的真实接口一致。
@FeignClient(name = "ms-user")
public interface UserFeignClient {

    @GetMapping("/user/{id}")
    UserDTO getById(@PathVariable("id") Long id);
}
```

ms-order 加 `@EnableFeignClients`，注入这个接口，调用就像调本地方法——而且是**强类型**的（返回 `UserDTO` 而不是 `Map`）：

```java
// 【方式2: Feign】像调本地方法一样, 无需拼 URL、无需指定返回类型
@GetMapping("/create-feign")
public Map<String, Object> createFeign(@RequestParam Long userId) {
    UserDTO user = userFeignClient.getById(userId);
    return Map.of("via", "Feign", "orderId", System.currentTimeMillis(),
        "userId", userId, "userFromRemote", user);
}
```

底层 Feign 还是发 HTTP 请求，但它**复用了 Nacos 服务发现 + 负载均衡**：`@FeignClient(name = "ms-user")` 里写的也是服务名。对比 RestTemplate，Feign 把「拼 URL、选实例、反序列化」全藏起来了，调用代码干净很多。

## 方式三：Dubbo —— RPC

Dubbo 是另一条路：不走 HTTP，而是用自定义的 **TCP 长连接 + 二进制协议**做 RPC（远程过程调用）。

Dubbo 接口也放 ms-api，但它是**纯 Java 接口、不带任何注解**：

```java
// Dubbo RPC 接口: 纯 Java 接口, 不带任何注解。
// provider(ms-user) 实现它并用 @DubboService 暴露; consumer(ms-order) 用 @DubboReference 注入调用。
// 接口本身不依赖 dubbo 包, 所以 ms-api 无需引入 dubbo。
public interface UserDubboService {
    UserDTO getById(Long id);
}
```

**provider 端（ms-user）** 实现它，用 `@DubboService`（注意是 `org.apache.dubbo` 的注解，不是 Spring 的 `@Service`）暴露：

```java
// @DubboService: 把这个实现注册为可被远程调用的 Dubbo 服务, 并注册到 Nacos。
@DubboService
public class UserDubboServiceImpl implements UserDubboService {

    @Value("${server.port}")
    private String port;

    @Override
    public UserDTO getById(Long id) {
        // 这段逻辑运行在 ms-user 进程里; servedByPort 用来证明确实是远程执行
        return new UserDTO(id, "user-" + id, port);
    }
}
```

**consumer 端（ms-order）** 用 `@DubboReference` 注入——注入的是 Dubbo 生成的远程代理，调用时实际走 RPC：

```java
// @DubboReference: 注入的是 Dubbo 生成的远程代理, 调用时实际走 RPC 到 ms-user
@DubboReference
private UserDubboService userDubboService;

@GetMapping("/create-dubbo")
public Map<String, Object> createDubbo(@RequestParam Long userId) {
    UserDTO user = userDubboService.getById(userId);
    return Map.of("via", "Dubbo", "orderId", System.currentTimeMillis(),
        "userId", userId, "userFromRemote", user);
}
```

Dubbo 配置比 Feign 多。provider 端 yml：

```yaml
dubbo:
  application:
    name: ms-user-dubbo
  registry:
    # Dubbo 也用 Nacos 作注册中心, 与服务发现同一个 Nacos
    address: nacos://127.0.0.1:8848
  protocol:
    name: dubbo
    port: -1          # -1 表示自动分配可用端口
  scan:
    base-packages: com.example.user   # 扫描 @DubboService
```

注意 Dubbo 是**单独**用 dubbo 协议端口（默认 20880 这类）注册到 Nacos 的，和 HTTP 服务发现是两套注册信息。consumer 端还要配 `dubbo.consumer.check=false`，启动时不检查 provider 是否就绪，避免启动顺序依赖。

## 三种方式并存，对比看差异

这套 demo 让三种方式同时存在，都返回同一份 user 数据（`servedByPort` 证明确实是远程执行）：

- `/order/create` —— RestTemplate（手写 URL）
- `/order/create-feign` —— Feign（声明接口，像调本地方法）
- `/order/create-dubbo` —— Dubbo（RPC）

| 维度 | Feign | Dubbo |
|------|-------|-------|
| 协议 | HTTP/1.1 + JSON（文本） | 自定义 TCP 长连接 + 二进制（hessian2/fastjson2） |
| 编程模型 | 接口 + spring-mvc 注解（`@GetMapping` 等） | 纯 Java 接口 + `@DubboService`/`@DubboReference` |
| 注册 | 复用 Nacos discovery（服务名） | 单独注册 dubbo 协议地址到 Nacos |
| 配置量 | 少（一个注解） | 多（application/registry/protocol/scan） |
| 性能 | 一般（HTTP + JSON 开销） | 高并发/大流量/频繁调用下更优（长连接 + 二进制） |
| 跨语言/调试 | 好（就是 HTTP，可 curl/浏览器直调） | 二进制不能直接 curl；偏 Java 生态（Triple 协议可跨语言） |
| 生态 | Spring Cloud 标配 | Spring Cloud Alibaba / Dubbo 体系 |

简单说：**Feign 胜在简单、通用、好调试，是 Spring Cloud 的默认选择；Dubbo 胜在高并发场景的性能，但配置重、偏 Java 生态。**

补一句选型上的变化：Spring Cloud OpenFeign 的官方文档写明，这个项目已经视为功能完备（feature-complete），之后不再加新特性，并建议迁移到 Spring 自带的 HTTP Service Client（也叫 HTTP Interface，用 `@HttpExchange` 系列注解声明接口）。写法和 Feign 很像，也是「声明接口、运行期生成实现」。新项目选声明式 HTTP 客户端时，可以先看它。

## 平均差 1.1 毫秒，能归到协议头上吗

我做了个小测试：用 curl 各跑 30 次，量平均延迟。结果是 Feign ~7.4ms、Dubbo ~8.5ms——**Dubbo 居然还慢一点？**

我只留下两个平均值。计时覆盖了客户端到订单服务、订单服务自己的逻辑、远程查用户和返回响应。两组只有第三段不同。我原先还把 curl 进程的启动算进去了，`curl -w` 的请求计时不包括这一段。

一次发一个请求，各跑 30 次，没保留逐次分布，也没有单独量连接建立和预热。仅凭这些记录，我分不清那 1.1 毫秒来自哪儿。

如果重做，我会用相同大小的响应，分别记冷启动和预热后的结果，给查用户那一跳单独计时。在相同并发下同时看吞吐、错误率和 P99。

## 踩坑：单模块构建依赖本地仓库

用 `mvn -pl ms-order` 单独构建某个模块时，可能报 `Could not find artifact com.example:ms-learn:pom` 或找不到 `ms-api`。

原因：单模块构建会去**本地 Maven 仓库**找父 pom 和依赖模块。解决办法：

```bash
mvn -N install            # 先把父 pom 装进本地仓库
mvn -pl ms-api install    # 再把契约模块装进本地仓库
```

而且 **ms-api 每次改动后都要重新 `install`**，否则依赖它的服务拿到的还是旧契约。或者改用 `mvn -pl ms-order -am ...`（`-am` 会同时构建依赖的模块）。

另外，Dubbo 启动时会有 `Received empty url address list ... error code: 1-37` 的 WARN，这是 configurators 订阅的无害提示，不影响调用，不用管。

## 下一次接服务，我会先看已有的接口

已有 HTTP 接口，想少写手拼 URL 的代码，我会先看 Feign。团队已经共享服务接口、用 Dubbo 管理服务，再沿现有契约接入。RestTemplate 那一版我也会保留，读它最容易看清地址、参数和返回类型。

不管怎么调用，还有个对象不能随着进程一起拆丢。[第 2 篇](/blog/ms-learn/02-gateway-auth/)的网关要认得用户服务签发的登录凭据。[下一篇](/blog/ms-learn/04-distributed-session/)去 Redis 里看它们怎样共享这份状态。
