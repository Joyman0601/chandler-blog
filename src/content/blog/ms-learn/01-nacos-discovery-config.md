---
title: "停掉 9012，订单服务为什么还在连它？"
description: "用 Nacos 注册两个用户服务实例，观察调用方在实例下线后怎样更新列表，再用同一套环境测试配置刷新。"
pubDate: 2025-12-14
tags: ["微服务", "Nacos", "服务发现", "配置中心"]
series: "ms-learn"
seriesLabel: "从单体到微服务"
---

> 系列第 1 篇。我停掉 9012，连续请求时，成功和连接失败交替出现。等了一阵，流量才全落到 9011 上。

## 先看订单服务手里有什么地址

单体应用里，订单模块调用用户模块，就是一次普通的方法调用——同一个进程、同一块内存，JVM 直接跳过去就行。

拆成微服务后，ms-order 和 ms-user 是**两个独立的进程**，跑在不同端口（甚至不同机器）上。订单要查用户，就得发一次网络请求。问题来了：**ms-order 怎么知道 ms-user 在哪？**

最朴素的办法是把地址写死：`http://127.0.0.1:9011/user/1`。但这立刻就有麻烦：

- ms-user 换端口、换机器，所有调用方都要改。
- ms-user 起了两个实例做负载均衡，写死一个地址就用不上另一个。
- ms-user 挂了一个实例，调用方不知道，还往死实例发请求。

**服务注册与发现**就是来解决这个问题的：让服务启动时把自己的地址登记到一个中心（注册中心），调用方只报对方的「名字」，由注册中心告诉它当前有哪些可用实例。

## 服务靠「名字」存在

这套 demo 用 Nacos 作注册中心。接入只要两步：加 discovery 的 starter，然后在配置里声明自己的名字和 Nacos 地址。

```yaml
server:
  port: 9011          # 9001 被 Windows 的 svchost 占用, 改用 9011

spring:
  application:
    name: ms-user     # 服务名 = 别人调用我时用的逻辑名, 全项目靠它互相寻址, 不写 IP
  cloud:
    nacos:
      discovery:
        server-addr: 127.0.0.1:8848
```

`spring.application.name` 就是这个服务的**身份**。加上 `spring-cloud-starter-alibaba-nacos-discovery` 依赖，服务启动时**自动注册**到 Nacos，不需要写一行注册代码——这就是 starter 自动装配的威力。

启动后打开 Nacos 控制台（`http://localhost:8848/nacos`），服务列表里就会出现 `ms-user`、`ms-order`。它们现在是「在册」的了。

## 调用方只写名字：负载均衡如何发生

ms-order 调 ms-user，URL 里直接写**服务名**而不是 IP：

```java
@Configuration
public class RestConfig {

    // @LoadBalanced 是关键: 它给 RestTemplate 装上拦截器,
    // 使其能识别 http://{服务名}/... 形式的 URL, 通过 Nacos 解析成真实实例地址
    @Bean
    @LoadBalanced
    public RestTemplate restTemplate() {
        return new RestTemplate();
    }
}
```

调用时这样写：

```java
Map<String, Object> user = restTemplate.getForObject(
    "http://ms-user/user/" + userId, Map.class);
```

注意 URL 里的 `ms-user` 不是域名，是**服务名**。`@LoadBalanced` 给 RestTemplate 装的拦截器会拦下这个请求，把 `ms-user` 拿去问 Nacos 要实例列表，按轮询（round-robin）选一个，换成真实的 `ip:port` 再发出去。

> 注意：Nacos discovery **不自带**负载均衡，ms-order 需要额外加 `spring-cloud-starter-loadbalancer`，`@LoadBalanced` 才生效。

### 亲手验证负载均衡

让 ms-user 起两个实例（同名、不同端口）：

```bash
# 第二个实例
mvn -pl ms-user spring-boot:run -Dspring-boot.run.fork=false -Dspring-boot.run.arguments=--server.port=9012
```

ms-user 的接口返回里带了 `servedByPort`，标明是哪个实例响应的：

```java
@Value("${server.port}")
private String port;

@GetMapping("/{id}")
public Map<String, Object> getById(@PathVariable Long id) {
    return Map.of("id", id, "name", "user-" + id, "servedByPort", port);
}
```

连调 8 次 `/order/create?userId=1`，会看到 `servedByPort` 在 9011 和 9012 之间**完美轮询**。这就是注册发现 + 负载均衡在起作用。

## 关掉一个实例，再看是谁挑中了旧地址

这次交替出现的报错是 `Connection refused`，失败的请求仍然选了 9012。这个现象和轮询两台实例、其中一台已经停掉的情形吻合。过一会儿请求都到了 9011。

进程退出、注册中心更新、调用方拿到新列表，三个动作可能隔着一段时间。我没给每次刷新单独打时间戳，不能从这几次失败就断定究竟慢在哪一层。

调用方这边的缓存不止一层。除了 Nacos 客户端自己的服务列表，Spring Cloud LoadBalancer 默认还会把实例列表再缓存一份。按 Spring Cloud Commons 文档，这层缓存默认开启，TTL 是 35 秒（`spring.cloud.loadbalancer.cache.ttl`）。所以 Nacos 那边已经摘掉了死实例，调用方最长还可能按旧列表轮询一段时间。

下面是给本地实验换一个 TTL 的补充示例。实际项目先查使用的 DiscoveryClient 有没有缓存。[Spring Cloud LoadBalancer 文档](https://docs.spring.io/spring-cloud-commons/reference/spring-cloud-commons/loadbalancer.html)也提醒要避免重复缓存。

```yaml
spring:
  cloud:
    loadbalancer:
      cache:
        ttl: 5s          # 默认 35s；enabled: false 可整个关掉
```

还有一种错误要和它分清楚：把**两个实例都停掉**，报的是 `IllegalStateException: No instances available for ms-user`。

- `Connection refused` 表示已经选了地址，但连接被拒。这次对应刚停掉的 9012。
- `No instances available` 表示调用方当时没有可选实例。还得回到注册中心核对，才能知道服务端的列表是否也空了。

这两类错误我会分开记。前者可以追到具体实例，后者连目标地址都没选出来。[第 5 篇 Sentinel](/blog/ms-learn/05-sentinel/)接着看调用持续失败时怎么处理。

## 第二个问题：配置怎么集中管理

服务能互相找到了，下一个麻烦是**配置**。

单体只有一份 `application.yml`。拆成多个服务后，配置散落在每个服务里。如果有个参数要改（比如某个开关、某段文案），就得改 N 个文件、重启 N 个服务。能不能集中放一处、改了还不用重启？

这就是**配置中心**。Nacos 同时也是配置中心，接入同样简单：

```yaml
spring:
  cloud:
    nacos:
      config:
        server-addr: 127.0.0.1:8848
        file-extension: yml      # 配置内容格式
  # 启动时从 Nacos 拉取 dataId=ms-user.yml 的配置
  # optional: 表示拉不到也不阻断启动(否则 Nacos 没这个配置会启动失败)
  config:
    import:
      - optional:nacos:ms-user.yml
```

几个要点：

- `spring.config.import` 是 Spring Boot 2.4+ 引入的新方式，取代了老的 `bootstrap.yml`。
- `optional:` 前缀表示「拉不到也不阻断启动」——没这个前缀，Nacos 上还没建这个配置时服务会直接启动失败。
- dataId 默认就是 `${spring.application.name}.${file-extension}`，即 `ms-user.yml`。

## 不重启就生效：动态刷新

光集中存还不够，配置中心最香的能力是**改了不用重启**。读配置的 Bean 加上 `@RefreshScope`：

```java
// @RefreshScope: 当 Nacos 上的配置变化时, 这个 Bean 会被销毁重建,
// 重建时重新注入最新的 ${user.greeting}, 从而无需重启就能拿到新值
@RestController
@RefreshScope
public class GreetingController {

    // 冒号后是默认值: 万一 Nacos 上还没配 user.greeting, 就用这个兜底
    @Value("${user.greeting:default-greeting-from-code}")
    private String greeting;

    @GetMapping("/user/greeting")
    public Map<String, Object> greeting() {
        return Map.of("greeting", greeting);
    }
}
```

这个接口的路径是 `/user/greeting`，最初写的是 `/greeting`。为什么要挪，和下一篇网关的白名单有关，见[第 2 篇「白名单路径必须和后端真实路由严格对齐」](/blog/ms-learn/02-gateway-auth/)。

在 Nacos 控制台把 `user.greeting` 从 v1 改成 v2，**不重启** ms-user，约 1~2 秒后 `/user/greeting` 就自动返回 v2。

### 动态刷新的原理：是推送，不是轮询

很多人以为客户端是定时去问 Nacos「配置变了没」。其实不是：

> Nacos 和客户端之间维持一条 **gRPC 长连接**。配置一改 → Nacos **主动推送** `ConfigChangeNotifyRequest` → 客户端收到新内容 → Spring 的 `RefreshEventListener` 报 `Refresh keys changed: [user.greeting]` → 销毁并重建 `@RefreshScope` 标注的 Bean，注入新值。

是**服务端推送**，不是客户端轮询。这也是为什么生效那么快。

几个细节：

- 只有 `@RefreshScope`（或 `@ConfigurationProperties`）的 Bean 会热更；普通 `@Value` 注入的 Bean 不会。连接池核心参数等也未必能热更。
- 配置写入后立即回读，可能短暂提示「config data not exist」，这是写入的**传播延迟**，稍等一两秒即可——又一次印证了分布式系统里「最终一致」无处不在。

## 小结

| 问题 | 方案 | 关键点 |
|------|------|--------|
| A 怎么找到 B | 服务注册发现（Nacos discovery） | 服务靠 `spring.application.name` 存在，调用方只写服务名 |
| 怎么负载均衡 | `@LoadBalanced` + loadbalancer | 拦截器把服务名换成真实实例，轮询选一个 |
| 实例挂了为什么还发给它 | —— | 服务发现是**最终一致**，有传播延迟窗口 → 埋下熔断的伏笔 |
| 配置怎么集中、不重启生效 | 配置中心（Nacos config） | `@RefreshScope` + gRPC 长连接**推送**，非轮询 |

现在订单服务可以按名字找人了。外面的客户端还得记几个端口？[下一篇](/blog/ms-learn/02-gateway-auth/)把请求先送到 8888，结果一条看起来没问题的路径返回了 400。
