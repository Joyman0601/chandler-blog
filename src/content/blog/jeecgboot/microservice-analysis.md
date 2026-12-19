---
title: "JeecgBoot 3.9.2 源码笔记，同一个接口如何从本地调用走到 Feign"
description: "顺着 ISysBaseAPI 看单体和微服务两种装配，再跟一次请求穿过 Gateway、Shiro 和下游服务，最后看失败时那个 null 交给了谁。"
pubDate: 2026-03-17
tags: ["JeecgBoot", "微服务", "Spring Cloud", "认证"]
series: "jeecgboot"
seriesLabel: "JeecgBoot 项目"
---

> 读这套代码时，我选了一个很小的入口。业务层按用户名查人，哪一行决定它调用本机实现，还是要跨网络去找另一个服务？

## 一、核心设计：同一套业务代码，两种运行模式

只看业务方法，很难一眼看出两种部署模式的区别。我把接口的调用方和实现方放在一起，再顺着 Spring 最终注入的对象往下读。

实现方式是**接口 + 两套实现**，核心接口是 `ISysBaseAPI`。

```text
jeecg-system-api/
├── jeecg-system-local-api/
│   └── ISysBaseAPI.java
└── jeecg-system-cloud-api/
    └── ISysBaseAPI.java
```

- `jeecg-system-local-api`：单体模式用，普通 Java 接口，没有 HTTP 注解；
- `jeecg-system-cloud-api`：微服务模式用，`@FeignClient`，带 HTTP 注解。

两个模块的接口同名、同包：`org.jeecg.common.system.api.ISysBaseAPI`。

**local-api**（单体，同 JVM 内直接调用）：

```java
public interface ISysBaseAPI extends CommonAPI {
    void sendSysAnnouncement(MessageDTO message);
    LoginUser getUserById(String id);
}
```

**cloud-api**（微服务，方法变成 HTTP 调用）：

```java
@FeignClient(value = "jeecg-system", fallbackFactory = SysBaseAPIFallbackFactory.class)
@ConditionalOnMissingClass("org.jeecg.modules.system.service.impl.SysBaseApiImpl")
public interface ISysBaseAPI extends CommonAPI {
    @PostMapping("/sys/api/sendSysAnnouncement")
    void sendSysAnnouncement(@RequestBody MessageDTO message);
}
```

**切换机制的关键**是 `@ConditionalOnMissingClass`：

- 单体模式：`SysBaseApiImpl` 在 classpath，Feign 客户端**不实例化**，用本地实现
- 微服务模式：该实现类不在当前服务 classpath，Feign 客户端**自动生效**，走 HTTP

业务 Controller 注入 `ISysBaseAPI` 时，完全不感知切换。

## 二、微服务各组件全貌

按请求经过的顺序分层：

1. **前端**（3100）
2. **Gateway**（9999）：Spring Cloud Gateway，基于 WebFlux 的响应式[网关](/blog/ms-learn/02-gateway-auth/)，靠 Nacos 做服务发现
3. **Nacos**（8848）：服务注册 + 配置中心
4. **业务服务**
   - `jeecg-system`：系统服务（用户、角色、权限、字典）
   - `jeecg-demo`：Demo 独立微服务
5. **周边组件**（`jeecg-visual/`）
   - Monitor（9111）：Spring Boot Admin
   - Sentinel（9000）：流控熔断控制台
   - XXL-Job（9080）：分布式任务调度

两种启动方式对比：

| | 单体模式 | 微服务模式 |
|---|---|---|
| 入口模块 | `jeecg-system-start` | `jeecg-system-cloud-start` |
| 依赖的 API 模块 | `jeecg-system-local-api` | `jeecg-boot-starter-cloud` |
| 激活方式 | 默认 | `mvn -P SpringCloud` |
| Gateway | 无 | `jeecg-cloud-gateway`（端口 9999） |
| 服务注册 | 无 | Nacos（端口 8848） |

## 三、请求先到 Gateway，路径和请求头各怎么变

### 3.1 动态路由

`DynamicRouteLoader` 可以从不同位置取得路由。先看 `dataType`，再决定是去找静态文件，还是追配置变更。

| `dataType` | 路由从哪来 |
|---|---|
| `nacos` | 从 Nacos Config 读路由 JSON，并注册监听器，配置变更自动推送 |
| `database` | 从 Redis 读路由，由 `jeecg-system` 服务写入 |
| `yml` | 静态路由，写死在 `application.yml` |

路由示例（最终形态）：

```yaml
id: jeecg-system
uri: lb://jeecg-system     # lb:// = 负载均衡，服务名由 Nacos 解析
predicates:
  - Path=/jeecg-boot/sys/**
```

### 3.2 全局 Token 透传（GlobalAccessTokenFilter）

这是理解微服务认证的关键入口。Filter 做两件事：

**① 裁路径（StripPrefix）**

浏览器请求 `/jeecg-boot/sys/login`，Gateway 转发给 `jeecg-system` 时要裁掉第一段，变成 `/sys/login`。

**② 注入 `X_GATEWAY_BASE_PATH`**

把 Gateway 自身的域名+端口传给下游服务，用于生成正确的文件下载等绝对 URL。

`X-Access-Token` 本身不需要在 Filter 里处理：Spring Cloud Gateway 默认就把请求头原样转发给下游服务，Filter 只是在此基础上追加了 `X_GATEWAY_BASE_PATH`。跨域配置里的 `allowed-headers: "*"` 管的是浏览器跨域预检时允许带哪些头，和转发无关。

## 四、认证链路全流程

### 4.1 JWT 结构

JWT 是一个自描述字符串，三段用 `.` 连接：

```text
header . payload . signature

例：eyJhbGciOiJIUzI1NiJ9.eyJ1c2VybmFtZSI6ImFkbWluIn0.abc123xyz
```

本项目的 JWT payload 只存了 `username`（3.9.2 登录时还会多写一个 `clientType`），**签名密钥是库里存的密码密文**（HMAC256）。这里的「密码」是 `sys_user.password` 字段的值，也就是 `PasswordUtil.encrypt(用户名, 明文密码, salt)` 加密后的结果，不是用户输入的明文。

签名时（登录）：

```java
JWT.create()
   .withClaim("username", username)
   .withExpiresAt(expireDate)
   .sign(Algorithm.HMAC256(password));   // password：库里的密码密文
```

验签时：

```java
Algorithm algorithm = Algorithm.HMAC256(password);       // 用同一份密文重建算法
JWTVerifier verifier = JWT.require(algorithm)
                          .withClaim("username", username)
                          .build();
verifier.verify(cacheToken);   // 重算签名，和 token 的 signature 段比对
```

**验证的不是「和某个东西比对」，而是密码学自证明**：重新用密码密文计算一遍签名，看能不能和 token 的 signature 段对上。能对上，说明这个 token 确实是用这份密文签出来的。

用户改密码后签名密钥变了，按理旧 token 验签会失败。但旧会话不会因此掉线，原因在 4.3 的续期逻辑：验签失败会被当成「过期」处理，直接用新密码重签。

> 更正：初稿这里写的是「用户改密码 → 所有旧 token 自动失效」，和 6.3 节的说法相反。按 3.9.2 源码核对，这句不成立，见 4.3。

### 4.2 为什么还要 Redis

JWT 自带过期时间，按理不需要 Redis。但有一个需求它做不到：**活跃不掉线，闲置自动退出**。

纯 JWT 只能设固定过期时间，做不到「用户一直用就一直有效，一直不用就过期」这种效果。

解决方案是「双 token」机制：

```text
Key:   prefix_user_token:<原始 token>
Value: 服务器存的最新 token（会续期）
TTL:   JWT 有效期 × 2
```

key 前缀来自 `CommonConstant.PREFIX_USER_TOKEN`。有效期按 3.9.2 `JwtUtil` 的常量算：PC 端是 `(7 * 12) * 60 * 60 * 1000L`，即 84 小时，缓存 7 天；APP 端是 15 天，缓存 30 天。常量上方的注释写的是「PC 端 7 天、APP 端 30 天，缓存两倍」，和常量值对不上，以常量为准。

### 4.3 完整验证流程

请求带着 `X-Access-Token: <原始 token>` 到达后，依次经过三层：

1. **`JwtFilter.executeLogin()`**：从 Header 取出原始 token，包装成 `JwtToken`，交给 Shiro 的 `subject.login(jwtToken)`。
2. **`ShiroRealm.doGetAuthenticationInfo()`**：
   1. `JWT.decode(原始 token)` 取出 username。这一步不需要密钥，payload 只是 Base64 编码的明文。
   2. 从 Redis 取 `LoginUser` 缓存，优先走缓存，避免每次查数据库。
   3. 校验用户状态（是否被锁定）。
   4. 进入 `jwtTokenRefresh()`，见下面单列。
   5. 校验租户 ID 是否匹配（多租户场景）。
   6. 返回 `LoginUser`，存入 Shiro Subject。
3. **Controller**：通过 `SecurityUtils.getSubject().getPrincipal()` 取当前用户。

第 4 步 `jwtTokenRefresh()` 的逻辑：

1. 用 `prefix_user_token:` + 原始 token 去 Redis 取 `cacheToken`。
2. 取不到：非法 token，或已经空闲超时，拒绝。
3. 取到了：用库里当前的密码密文调 `JwtUtil.verify(cacheToken, username, password)`。
4. 验签通过：直接放行。
5. 验签失败：不区分原因，过期和密码已改都走这一支。用当前密码密文重签一个新 token，写回 Redis 并重置 TTL，然后放行。

`JwtUtil.verify` 把所有异常都吞掉、只返回 `false`，所以第 5 步分不出「过期」和「签名对不上」。这就是改密码后旧会话还能继续用的原因。

注意：**verify 校验的是 Redis 里的 cacheToken，不是浏览器发来的原始 token**。原始 token 只是 Redis 的 key（一把永不变的「钥匙」），cacheToken 才是真正被校验和续期的令牌。

### 4.4 微服务间 Feign 调用如何带 Token

业务服务之间通过 [Feign](/blog/ms-learn/03-feign-vs-dubbo/) 互调时，没有浏览器，Token 从 FeignInterceptor 取：

```java
// 情况1：用户请求触发的 Feign（有 HTTP 上下文）
String token = request.getHeader("X-Access-Token");
requestTemplate.header("X-Access-Token", token);   // 转发给下游

// 情况2：定时任务/MQ 消费者触发的 Feign（无 HTTP 上下文）
String token = UserTokenContext.getToken();          // 从 ThreadLocal 取
requestTemplate.header("X-Access-Token", token);
```

下游服务收到 Feign 请求后，走同样的 JwtFilter + ShiroRealm 验证流程。

## 五、Feign 熔断兜底（Fallback）

以 `SysBaseAPIFallback` 为例。配置启用且调用进入 fallback 时，要继续看调用方如何解释返回值。

- `void` 方法：打印错误日志，静默失败
- 有返回值方法：返回 `null` 或空集合

```java
@Override
public LoginUser getUserByName(String username) {
    log.error("jeecg-system 服务节点不通：" + cause.getMessage(), cause);
    return null;   // 熔断后的兜底值，调用方需自行判空
}
```

## 六、设计取舍分析

### 6.1 谁发现凭据需要刷新

拿客户端使用刷新令牌的流程来对照。两种方案里，客户端需要知道的事情不一样，服务端对存储的依赖也不同。

| 方案 | 刷新触发者 | 用户感知 | 额外开销 |
|---|---|---|---|
| OAuth2 双 token | 客户端，access_token 过期后主动换 | 偶尔出现 401，需重试 | 额外 HTTP 往返 |
| 本项目 | 服务端处理请求时查会话 | 仍使用原来的凭据 | 读取 Redis，续期时还需更新 |

### 6.2 Redis 成为关键基础设施

这里仍然有共享状态。验证逻辑要从 Redis 读取会话信息，读不到时，仅靠客户端交过来的内容无法走完图里的正常流程。

代码中有一处注释揭示了这个取舍（`TokenUtils.java:170`）：

```java
// 【重要】此处通过 redis 原生获取缓存用户，是为了解决微服务下
// system 服务挂了，其他服务互调不通问题
if (redisUtil.hasKey(loginUserKey)) {
    loginUser = (LoginUser) redisUtil.get(loginUserKey);
```

用户信息也缓存在 Redis，目的是让 `jeecg-demo` 这类业务服务在 `jeecg-system` 挂掉时，仍能通过 Redis 独立完成 token 验证，避免级联故障。

**Redis 高可用是整套认证能正常工作的前提**，生产环境需配置主从/哨兵/集群。

### 6.3 这样做换来了什么

- **强制下线能力**：删 Redis key 立即踢人，纯无状态 JWT 做不到
- **客户端少做一步**。正常续期交给服务端，会话失效时客户端仍要处理重新登录
- **代价**：每次请求多一次 Redis 读，以及 Redis 成为单点依赖
- **副作用：改密码不踢人**：旧 cacheToken 验签失败后会用新密码重签，旧会话继续有效。3.9.2 的两个改密码接口（`SysUserServiceImpl.resetPassword`、`changePassword`）只清了用户信息缓存，没有删 `prefix_user_token:*`。要「改密码即下线」，得在改密码时自己删掉该用户的 token key

## 七、完整链路图

```text
用户登录
→ sign(username, 密码密文)
→ Redis 存 token，TTL = 有效期×2
→ 返回 token 给浏览器

单体模式，后续每次请求
→ JwtFilter → ShiroRealm
→ 用原始 token 取 cacheToken
→ verify(cacheToken)
→ 验签失败就重签续期
→ 放行

微服务模式，后续每次请求
→ Gateway：裁路径
  Token 随 Header 默认转发
→ jeecg-system
  JwtFilter + ShiroRealm
  （逻辑与单体相同）
→ Controller 执行

jeecg-demo 用 Feign 调 jeecg-system
→ FeignInterceptor 注入 Token
  （来自请求上下文或 ThreadLocal）
→ 下游 JwtFilter 照常验证
```

图里最值得停一下的是最后一跳。浏览器带来的请求头经过网关转发，业务服务再发起 Feign 请求时，却已经是在构造另一条 HTTP 请求。对应的拦截器负责把上下文接过去，下游仍会做自己的验证。

再回到开头那次查人。业务方法仍然只看见 `ISysBaseAPI`，但远程调用失败也可能拿到 `null`。读到这里，我还会沿调用方再追一层，看它能不能区分「用户不存在」和「这次没查到结果」。

[另一篇源码笔记](/blog/jeecgboot/multitenancy-lowcode/)接着看，通过认证后，租户信息怎样影响实际查询。
