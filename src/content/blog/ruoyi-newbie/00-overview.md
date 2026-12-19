---
title: "第一次接手 RuoYi 微服务模块，从起不来到交给别人联调"
description: "从 Unknown database 到测试环境找不到 Dubbo 方法，记录我怎样把一个新模块接进已有系统。八篇可按故障跳读。"
pubDate: 2026-06-10
tags: ["RuoYi", "微服务", "Spring Cloud", "Dubbo", "系列导读"]
series: "ruoyi-newbie"
seriesLabel: "微服务新人踩坑实录"
---

> 在自己的电脑上，搜负责人姓名能找到区域。到了测试环境，同样的操作却报「找不到方法」。我把调用方发过去了，实现那个方法的服务还停在旧版本。

## 这八篇共用一套业务名字

为避免暴露具体业务，本系列把真实业务统一抽象为：

> **某公共事业服务商的「现场作业与资产管理平台」**（下称「平台」）。

涉及的实体一律用通用名替代，对应关系如下（仅为叙事方便，与任何真实系统无关）：

| 本系列用的名字 | 含义 |
|---|---|
| 客户档案（`biz_customer`） | 平台服务的终端用户主数据 |
| 资产主表（`biz_asset`） | 现场登记的核心资产/设备 |
| 附属设备（`biz_device`） | 挂在客户名下的附属设备，有「是否过保」之类的派生状态 |
| 区域 / 网点 / 区域-网点关联（`biz_area` / `biz_site` / `biz_area_site`） | 一组「多对多 + 全量覆盖」的组织结构 |

所有**技术细节（框架机制、报错、解决方案）都是真实的**，只对业务名词做了替换。

## 技术背景一句话

- 框架：**RuoYi-Cloud-Plus 2.6.1**（Spring Boot 3.x + Spring Cloud 2025.x + Dubbo 3 + Nacos + Sa-Token + MyBatis-Plus）
- 我的角色：在已有微服务集群里，**新增并独立交付一个业务模块**，同时和「带教」(资深同事) 联合开发、共用一套远程数据。
- 我的起点：对 RuoYi 全家桶、Dubbo、Nacos 配置中心都不熟。

## 先按问题选一篇

| 篇 | 我当时卡在哪儿 | 文里能找到什么 |
|---|---|---|
| 01 | [新模块的请求从哪儿进来？](/blog/ruoyi-newbie/01-architecture/) | 入口、契约和实现的分工 |
| 02 | [找不到库、拿不到配置，还是路由没到？](/blog/ruoyi-newbie/02-environment-setup/) | 数据库、Nacos、启动顺序和响应来源 |
| 03 | [测试环境怎么会少一个方法？](/blog/ruoyi-newbie/03-remote-collaboration/) | 本地配置、共享数据和 Dubbo 两端版本 |
| 04 | [列表一对多，按什么分页？](/blog/ruoyi-newbie/04-code-patterns/) | 主表分页、批量回填与租户内重名判断 |
| 05 | [原样导回 Excel 为什么会丢值？](/blog/ruoyi-newbie/05-dict-and-excel/) | 标签与编码的来回转换、坏行如何单独处理 |
| 06 | [雪花 ID 在前端精度丢失](/blog/ruoyi-newbie/06-snowflake-id-precision/) | 19 位 ID 超过 JS 安全整数，列表有数据但详情查不到 |
| 07 | [同步主分支后的连锁故障](/blog/ruoyi-newbie/07-dependency-avalanche/) | profile 污染、`-am`、classpath 过长、端口前缀、前端代理 |
| 08 | [协作规范与经验总结](/blog/ruoyi-newbie/08-collaboration-and-summary/) | 接口文档口径、权限串、和带教协作、整体复盘 |

## 如果明天就要接手一个模块

我会先选一个已经能用的列表页，照第 1 篇画出它从浏览器到数据库的路径，再按第 2、3 篇把自己的环境接进去。等能查出第一行数据，回头看第 4 篇里的分页和关联关系，就知道那些类为什么要分开。

如果你已经能跑起来，只是遇到一个说不通的现象，可以直接从第 6 篇开始。列表里那串 19 位 ID，去详情页的路上只变了几个数字。
