---
title: "Java 与 Spring 阅读路线，从搭服务、接模块到读源码"
description: "20 篇文章按三种任务分组。自己拆服务看电商练习，接手现有模块看 RuoYi，追框架内部实现看 JeecgBoot。"
pubDate: 2026-02-23
tags: ["Java", "Spring", "后端", "索引"]
---

> 如果你正卡在一个具体报错上，直接从下面找症状。想系统地读，先看电商练习里一个组件为什么出现，再看接手项目时谁在维护它。

## 自己拆一个电商应用

- [一笔订单经过哪几个进程](/blog/ms-learn/00-overview/) · 从用户、订单、库存三个进程出发，按下单请求经过的位置读 Nacos、网关、远程调用、会话、熔断、事务、消息和追踪。
- [关掉 9012 后谁还在连它](/blog/ms-learn/01-nacos-discovery-config/) · 用 Nacos 注册两个用户服务实例，观察调用方在实例下线后怎样更新列表，再用同一套环境测试配置刷新。
- [网关放行后为什么又报 400](/blog/ms-learn/02-gateway-auth/) · 沿 Spring Cloud Gateway 的一条路径看过滤器、路由和后端映射。一个问候接口，最后竟然在做字符串转 Long。
- [在订单服务里写三种远程调用](/blog/ms-learn/03-feign-vs-dubbo/) · 把订单服务查用户的调用换三种写法，比较接口放哪、谁构造请求、单模块怎么构建，再复盘两组各 30 次的计时。
- [同一个登录态，两个进程怎么读](/blog/ms-learn/04-distributed-session/) · 沿着 Sa-Token 写入 Redis 的两条记录看 loginId 如何跨进程传递，再分清响应正文里的 401 和真正的 HTTP 状态码。
- [每次都报错却不熔断](/blog/ms-learn/05-sentinel/) · 把异常比例、最小请求数和一秒统计窗口摆在一起看。再从 fallback 和 blockHandler 的返回值判断，调用到底发出去没有。
- [两次 500 相差五件库存](/blog/ms-learn/06-seata-at/) · 沿三次下单读懂 Seata AT 的本地提交、全局锁和 undo_log。响应码相同，数据库里的库存却能看出谁做了补偿。
- [积分消息发出后如何确认](/blog/ms-learn/07-rabbitmq/) · 一笔积分可能没发出、没进队列、消费失败，也可能被记两遍。沿订单事件找每一段的确认信号，区分跑过的 demo 和后补的可靠投递示例。
- [用一个 traceId 追到库存服务](/blog/ms-learn/08-observability/) · 先按 ID 找回被监控请求挤走的 POST，再检查 Feign 出站和库存服务入站。最终串起了两个后端进程，网关这一段仍未打通。

## 接手一个已有的 RuoYi 模块

- [第一次交付先看哪几篇](/blog/ruoyi-newbie/00-overview/) · 从 Unknown database 到测试环境找不到 Dubbo 方法，记录我怎样把一个新模块接进已有系统。八篇可按故障跳读。
- [沿请求找到新模块的位置](/blog/ruoyi-newbie/01-architecture/) · 沿一条请求分清网关、业务模块、公共接口和系统服务的职责。接着看租户条件为什么没出现在写下的查询里。
- [第一次启动从哪条错误查起](/blog/ruoyi-newbie/02-environment-setup/) · 从缺业务库到读错 Nacos 命名空间，再到网关 404 和接口 403。每一步先找发出错误的组件，再查它实际读到的配置。
- [本地有方法，远端却找不到](/blog/ruoyi-newbie/03-remote-collaboration/) · 一项按姓名查区域的需求牵动了三个模块。沿配置库、业务库和服务版本拆开看，为什么共享数据还不够。
- [一个区域关联三个网点，按谁分页](/blog/ruoyi-newbie/04-code-patterns/) · 从区域列表的主表分页和批量回填开始，看关联表更新、租户内重名校验、远程服务注入和字段翻译分别发生在哪一步。
- [导出能用，导回去却丢值](/blog/ruoyi-newbie/05-dict-and-excel/) · 一个类型字段在页面显示中文、数据库存一位编码。把编码、标签和陌生值各走一遍，再处理单行错误拖累整批导入的问题。
- [19 位 ID 的最后几位去了哪儿](/blog/ruoyi-newbie/06-snowflake-id-precision/) · 把列表原始响应、页面拿到的值和详情请求逐位比对。用两条相邻的雪花 ID 演示 JavaScript Number 为什么会把它们认成同一个数。
- [同步主分支后的五个报错](/blog/ruoyi-newbie/07-dependency-avalanche/) · Nacos 超时、包不存在、命令行过长，再加上联调失败。按重新构建和服务地址变更两条线，拆开这次同步后的五个问题。
- [把接口文档和真实响应对上](/blog/ruoyi-newbie/08-collaboration-and-summary/) · 从分页参数、成功码和按钮权限，到哪些改动需要带教一起部署。回看第一次接手模块，哪些约定值得在联调前写清楚。

## 顺着 JeecgBoot 3.9.2 读源码

- [本地接口怎么变成一次 Feign 调用](/blog/jeecgboot/microservice-analysis/) · 顺着 ISysBaseAPI 看单体和微服务两种装配，再跟一次请求穿过 Gateway、Shiro 和下游服务，最后看失败时那个 null 交给了谁。
- [租户条件在哪一步加进查询](/blog/jeecgboot/multitenancy-lowcode/) · 对照 3.9.2 的租户上下文、表配置和 SQL 拦截器，再看 Online 元数据。哪些路径能从公开源码确认，哪些还需要运行记录。

## 把同一个问题换个项目看

在电商练习里，我把网关放在统一入口。读 JeecgBoot 时，又看到下游服务自己验证身份。把两篇并排看，先画出谁发请求、谁接请求、哪一跳重新构造请求头，两个设计放在什么位置就清楚了。

想继续看 Java 服务怎么接入检索和模型，可以转到[大模型应用学习路线](/blog/llm-learn/00-overview/)。
