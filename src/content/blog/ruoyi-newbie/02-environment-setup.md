---
title: "02 RuoYi 第一次启动，先找哪条报错？"
description: "从缺业务库到读错 Nacos 命名空间，再到网关 404 和接口 403。每一步先找发出错误的组件，再查它实际读到的配置。"
pubDate: 2026-06-12
tags: ["RuoYi", "Nacos", "API 网关", "Sa-Token", "环境搭建"]
series: "ruoyi-newbie"
seriesLabel: "微服务新人踩坑实录"
---

> 系列第 2 篇。启动日志里好几个服务一起报错时，我先看最早停下来的那个。底下的数据库没准备好，上面的报错就会一层层跟着来。

## 1. Unknown database 里的库名是谁在用

**现象：** 满怀期待启动 `ruoyi-system`，直接报 `Unknown database 'ry-cloud'`。

**根因：** 我以为「拉下代码就能跑」，但**数据库和表结构都不存在**。框架的系统表（用户、菜单、字典、租户……）需要先用初始化脚本建出来。

**解决：**
```sql
-- 1. 先建库
CREATE DATABASE `ry-cloud` CHARACTER SET utf8mb4;
-- 2. 导入框架系统表
--    mysql -uroot -p ry-cloud < script/sql/ry-cloud.sql
-- 3. 业务库同理：先建库，再跑业务 DDL
CREATE DATABASE `biz-db` CHARACTER SET utf8mb4;
--    mysql -uroot -p biz-db < script/sql/biz-module.sql
```

**经验：** 每次有新模块要上，**先确认对应的库和表存在再启动服务**。脚手架的 `script/sql/*.sql` 是必跑项，不是可选项。

## 2. 配置从哪个 Nacos 命名空间来

这是微服务对新人最大的认知颠覆。**业务服务的大部分配置不在 `application.yml`，而在 Nacos 配置中心。** 本地 `application.yml` 往往只有一句「Nacos 在哪」，剩下的（数据源、Redis、网关路由……）都从 Nacos 拉。

由此引出三个连环坑：

### 坑 2.1：配置导错了命名空间，服务死活拉不到

Nacos 用**命名空间**隔离环境。这套脚手架在各服务的 `application.yml` 里写的是：

```yaml
spring:
  cloud:
    nacos:
      config:
        namespace: ${spring.profiles.active}   # 拿 profile 名当命名空间 ID
```

所以 profile 是 `dev`，服务就去 ID 为 `dev` 的命名空间拉配置。我一开始导进了 `public`，服务按 `dev` 去拉，自然一片空白。

> **经验：** 「命名空间和 profile 同名」是这套脚手架的约定，不是 Nacos 的规则。Nacos 只认服务配置里写的命名空间 ID。启动拉不到配置，先看 `application.yml` 里 `namespace` 指向哪个 ID，再确认配置导进了那个命名空间。

### 坑 2.2：中文注释把配置写进库时炸了

用 API 往 Nacos 推配置时，含 **4 字节 Unicode（某些中文/emoji）** 的注释会触发 MySQL `Incorrect string value` —— 因为底层 `ry-config` 库是 `utf8mb3` 字符集，存不下 4 字节字符。表现是：UI 里导入看着成功，**Nacos 一重启配置就丢了或回退到旧版**。

> **解决：** 推含特殊字符注释的配置前，先把注释去掉再推；或把库字符集升到 `utf8mb4`。
> **经验：** 「配置重启后丢失」别第一时间怀疑代码，先看推送时有没有静默的字符集错误。

### 坑 2.3：内嵌 Nacos 也要先初始化它自己的库

这套脚手架的 Nacos 是**内嵌源码启动**的（`ruoyi-visual/ruoyi-nacos`），它自己也要一个 `ry-config` 库存配置。这个库同样得先用 Nacos 官方对应版本的 `mysql-schema.sql` 初始化。

> **经验：** 「Nacos 起不来」可能是它自己的存储库没建。注意用**和 Nacos 版本号匹配**的 schema 脚本。

## 3. 一个依赖没起来，几个服务跟着报错

这是我这套环境的启动顺序。它的用处是把依赖列出来，前一个服务还没准备好时，后一个服务的连接错误先记下，等依赖就绪再确认。

```
Nacos
  ↓
ruoyi-system
  ↓
ruoyi-auth
  ↓
ruoyi-gateway
  ↓
业务模块
```

Nacos 必须第一个（大家都要从它拿配置/注册）；`ruoyi-system` 是地基（很多模块依赖它的 Dubbo 服务）；网关和业务模块最后。

> 还踩过一个端口冲突：业务模块和 `ruoyi-system` 默认端口撞了，同时跑必须改其中一个。**新模块定端口前先看现有服务占了哪些。**（这套环境后来把端口规则整体改过一轮，见[第 07 篇](/blog/ruoyi-newbie/07-dependency-avalanche/)。）

## 4. 新模块已经启动，网关还缺一条路由

**现象：** 业务模块明明起来了，前端/Postman 打过去全是 404 或被拦。

**根因：** 网关不认识这个新模块。**每新增一个模块，都要在网关配置里加一条路由**，告诉它「这个路径前缀转发给哪个服务名」：

```yaml
- id: biz-module
  uri: lb://biz-module          # lb = 走服务发现的负载均衡
  predicates:
    - Path=/biz/**              # 命中这个前缀的请求
  filters:
    - StripPrefix=1             # 转发前剥掉第一段路径
```

网关路由支持 Nacos 热更新，改完推上去**不用重启网关**。

> 报 404 时，先在网关和业务服务两边找同一个请求。业务服务看见请求了，就对照转发后的路径和 Controller 映射。

## 5. 三次 403，分别停在三个位置

当时让我绕路的是「没有访问权限」这句话。登录那次连业务方法都没到，另一次已经查到了按钮权限。把它们归成一个账号问题，就会一直在错误的地方找。

| 出现 403 的位置 | 我需要核对的事 |
| --- | --- |
| 调用业务服务入口 | 客户端是否使用了约定的网关地址，网关和服务端的请求记录能否对应 |
| 登录请求 | 客户端使用的请求格式是否和服务端约定一致，登录流程在哪一步结束 |
| 已登录后的某个按钮 | 测试角色被授予的菜单、按钮和接口要求的权限标识是否对应 |

验证角色权限时，我会保留原来的检查，用有权和无权的测试角色各走一次。两组结果一起看，才知道该放行和该拒绝的请求分别去了哪里。

## 换一套环境，先记下这四个值

数据库名、Nacos 命名空间、实际启动的服务名、网关转发的目标。把它们写在同一行，切环境时比翻几屏连接失败日志有用。

[下一篇](/blog/ruoyi-newbie/03-remote-collaboration/)里，我还要在这行后面补上一个值，远端运行的服务版本。
