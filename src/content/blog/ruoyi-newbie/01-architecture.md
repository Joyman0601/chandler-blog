---
title: "01 接手 RuoYi 先追一条请求，从浏览器到业务表"
description: "沿一条请求分清网关、业务模块、公共接口和系统服务的职责。接着看租户条件为什么没出现在写下的查询里。"
pubDate: 2026-06-11
tags: ["RuoYi", "微服务", "API 网关", "Dubbo", "多租户"]
series: "ruoyi-newbie"
seriesLabel: "微服务新人踩坑实录"
---

> 系列第 1 篇。我接到的任务是给一套正运行的后端加模块。读目录时最容易混淆的是，一处定义了接口，另一处才真正提供服务。

## 新模块要接进哪几处

一句话：**在一套已经在跑的微服务后端里，新增一个业务模块，并独立交付到测试环境。**

听起来简单，但「已经在跑的微服务」这几个字背后，是一整套我当时并不熟悉的东西：服务注册发现、配置中心、网关路由、服务间 RPC、多租户、统一鉴权……新增一个模块，不是写个 Controller 那么简单，而是要让它**正确地长进这套体系里**。

## 技术栈全景

| 层 | 技术 | 作用 |
|---|---|---|
| 框架底座 | RuoYi-Cloud-Plus 2.6.1 | 把下面这些整合好的脚手架 |
| 运行时 | Spring Boot 3.x + Spring Cloud 2025.x | 微服务基础 |
| 语言 | JDK 17 | — |
| 注册/配置中心 | Nacos | 服务发现 + 配置热更新（按环境分命名空间） |
| 服务间调用 | Apache Dubbo 3 | 模块之间走 RPC，不走 HTTP |
| 网关 | Spring Cloud Gateway（响应式） | 所有外部请求的唯一入口 |
| 认证 | Sa-Token + JWT | 登录态、权限校验 |
| ORM | MyBatis-Plus | 自动分页、多数据源、多租户拦截 |
| 缓存 | Redis（Redisson 客户端） | — |
| Excel | FastExcel | 导入导出 |

如果你和我一样是新手，看到这张表的第一反应是「东西好多」。但其实**真正每天要打交道的就三四个**：Nacos（配置在哪）、Gateway（请求怎么进来）、Dubbo（怎么调别人）、MyBatis-Plus（怎么写库）。其余的框架都替你接好了。

## 模块是怎么切的

整个后端是一个 Maven 多模块工程，大致分三类：

```
ruoyi-api/
  # Dubbo 接口契约：各模块对外的
  # RPC 接口定义，只有接口没有实现
ruoyi-auth/
  # 认证服务（登录、发 Token）
ruoyi-common/
  # 公共组件，一堆子模块：
  # core/security/mybatis/
  # redis/excel/tenant...
ruoyi-gateway/
  # 网关（唯一入口）
ruoyi-modules/
  ruoyi-system/
    # 系统管理：用户/角色/部门/
    # 菜单/租户，几乎所有模块都依赖它
  biz-module/
    # 【我负责的业务模块】
  ...
    # 代码生成、任务调度、
    # 文件存储、工作流等
```

几个对新人很关键的认知：

1. **`ruoyi-api` 里只有接口，没有实现。** 它是「契约层」。比如「根据用户 ID 查昵称」这个能力，接口定义在 `ruoyi-api`，**实现在 `ruoyi-system`**。我的业务模块想用，就 `@DubboReference` 引这个接口。这个设计后面[第 03 篇](/blog/ruoyi-newbie/03-remote-collaboration/)会狠狠坑我一次。

2. **`ruoyi-common` 是一堆子模块**，不是一个。`common-core`、`common-mybatis`、`common-tenant`、`common-excel`…… 我的模块按需依赖。这点在[第 07 篇](/blog/ruoyi-newbie/07-dependency-avalanche/)「编译报包不存在」时很关键。

3. **`ruoyi-system` 是地基。** 用户、部门、菜单、租户都在它那。几乎任何业务模块都要通过 Dubbo 找它要数据。

## 一个请求是怎么流动的

这是我花了最久才在脑子里建立起来的图。以「前端查一个列表」为例：

```
浏览器
  │  GET /biz/asset/v0.1/list
  │  （前端只知道一个地址：网关）
  ▼
[ 网关 Gateway :端口X ]
  │  1. 校验 Token（Sa-Token）
  │  2. 按路径前缀 /biz/** 匹配路由
  │  3. StripPrefix 去掉前缀，
  │     转发给服务名 lb://biz-module
  │     （服务名→实例地址，
  │       靠 Nacos 服务发现）
  ▼
[ 业务模块 biz-module :端口Y ]
  │  Controller → Service
  │    → Mapper → MySQL
  │  如果要「用户昵称」这种跨模块数据：
  │     @DubboReference 调
  │     ruoyi-system 的 RPC 接口
  ▼
[ ruoyi-system ]  ← Dubbo RPC
```

**关键点：前端永远只跟网关说话，端口只认网关那一个。** 后面的业务模块端口随便改，前端都感知不到——因为[网关](/blog/ms-learn/02-gateway-auth/)靠「服务名」而不是「写死端口」去找它们。这个事实在第 07 篇会成为破案的关键。

## 查询里没写租户，条件是在哪儿加的

以这里的业务表为例，先确认实体里的租户字段，再顺着执行路径找拦截器。

- 业务实体都继承 `TenantEntity`，自带 `tenant_id` 字段；
- 这条查询经过启用的租户拦截器，属于它处理的表。最终执行时才会出现对应的租户条件。

所以我写「校验名称在租户内唯一」时，**根本不需要手写 `tenant_id` 条件**：

```java
// 框架会自动补 tenant_id 过滤，这里只管业务字段
boolean exists = mapper.exists(Wrappers.<BizArea>lambdaQuery()
    .eq(BizArea::getAreaName, areaName));
```

判断这条查询有没有限定在当前租户，要看实际配置和最终 SQL。实体里有字段，或者 Mapper 里没写条件，单看其中任何一处都不够。

## 一个真实的「两个包共存」的故事

我的模块里有个细节挺能说明「联合开发」的味道：模块里**并存两个顶层包**——一个是带教先写的，一个是我写的。主类上于是要显式声明扫描两个包：

```java
// org.dromara.xxx 代表业务模块包，已脱敏
@SpringBootApplication(scanBasePackages = {"org.dromara.xxx", "org.dromara.system"})
```

> 默认情况下 Spring Boot 只扫描主类所在包及其子包。两个人各起一个顶层包，就必须手动把两个都加进 `scanBasePackages`，否则**另一个人的 Bean 全都不会被注册**，启动起来一切正常、调接口却 404 或找不到 Bean。

这是「多人往同一个模块塞代码」时一个很典型的小坑，单人项目永远遇不到。

## 读到哪里可以开始动手

我会拿一个已有接口自测。浏览器发出的路径，网关转给了谁？业务模块调用的远程方法，在哪个包里声明，又在哪个进程里实现？最后那条查询，租户条件在哪里补上？

能沿着这条线找到代码，就可以开始跑环境了。我第一次启动 `ruoyi-system`，第一条拦住我的消息是 [Unknown database](/blog/ruoyi-newbie/02-environment-setup/)。
