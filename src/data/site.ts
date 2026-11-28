export const site = {
  url: "https://chandlerblog.com",
  title: "Chandler的博客",
  name: "Chandler",
  avatar: "/avatar.jpg",
  tagline: "从 Java 后端走到大模型 API · 边做边记",
  description: "记录技术、项目和长期学习",
  seoDescription:
    "Chandler 的个人技术博客，记录大模型 API 的接入、计费与验收，和 AI 一起写代码的工作方法，以及 Java、Spring 后端和 RAG 项目实践。",
  keywords: ["Chandler", "技术博客", "大模型 API", "模型接入", "计费", "测试与验收", "AI 辅助开发", "Claude Code", "RAG", "Java", "Spring Boot", "微服务"],
  nav: [
    { href: "/", label: "首页" },
    { href: "/blog/", label: "文章" },
    { href: "/tags/", label: "标签" },
    { href: "/projects/", label: "项目" },
    { href: "/about/", label: "关于" },
  ],
  links: [
    { label: "GitHub", href: "https://github.com/Joyman0601" },
    { label: "B站", href: "https://b23.tv/AXk25Qc" },
  ],
  // 项目卡片数据：首页「在做，也在记录」取 featured；/projects 网格列出除 site 外的全部，site 单列「这个网站」。
  // href 以 / 开头的是站内文章系列（代码不公开，入口是文章），按钮显示「读这组文章 →」；其余是源码仓库。
  projects: [
    {
      title: "大模型 API 接入、计费与验收",
      meta: "API 网关 / Go / Python / Redis / MySQL",
      summary:
        "工作里做的事：把新的大模型接进 API 网关，核计费和对账，上线前后跑回归。代码不公开，踩过的坑和验收方法整理成了文章。",
      details: [
        "模型接入：上游接口实测、网关改写请求、错误分类与重试、换渠道和停渠道。",
        "异步任务：从建任务到结算的本地全栈测试，结果存在哪、换一台 worker 还拿不拿得到。",
        "计费与上线回归：计费规则的暗坑、长请求的结算，用真实账号逐单对账。",
        "测试与验收：守卫测试先证明会红，按次付费接口的测试设计，每条结论自己跑出来。",
      ],
      href: "/blog/#series-model-onboarding",
      featured: true,
    },
    {
      title: "和 AI 一起写代码的工作流",
      meta: "Claude Code / Codex / Skill / Hooks / 多代理",
      summary:
        "日常开发和 Claude Code、Codex 一起做。为了让 AI 交付的东西可信，我给它搭了规则、检查和复核，这组文章记录这些做法怎么来的、哪里管用、哪里还会漏。",
      details: [
        "规则和检查：用 hooks 拦命令、长规范的读取守卫、交付闸按风险分级。",
        "复核：子代理的审查发现只当线索，交付前用新上下文复核。",
        "并行和成本：多窗口并行开发，上下文花费和压缩阈值。",
        "沉淀：会自己调出的经验库，知识分执行规则、个人理解、公开文章三处落地。",
      ],
      href: "/blog/#series-ai-workflow",
      featured: false,
    },
    {
      title: "企业知识库 RAG + Agent 助手",
      meta: "Java 17 / Spring Boot 3.3 / LLM / RAG / Tool Calling",
      summary:
        "基于 Spring Boot 实现的大模型应用后端项目，目标是把企业文档入库、向量检索、LLM 问答、工具调用、权限校验和生产治理串成一套可演示、可扩展的 Agent 后端框架。",
      details: [
        "文档链路：支持 txt / markdown 上传、chunk 切分、embedding、文档更新删除和 version/status 生命周期管理。",
        "问答链路：问题向量化后按权限与状态过滤 chunk，基于相似度召回上下文，并由后端生成可信 sources。",
        "Agent 链路：通过 ToolRegistry、ToolExecutionService 和受控 Agent Loop 管理工具调用、参数校验、高风险确认与审计日志。",
        "工程治理：包含 debug 检索、评估接口、成本耗时统计、错误码、安全自检和自动化测试。",
      ],
      href: "https://github.com/Joyman0601/RAG",
      featured: true,
    },
    {
      title: "从单体到微服务电商 demo",
      meta: "Spring Boot 3.2 / Spring Cloud Alibaba / Nacos / Seata / RabbitMQ",
      summary:
        "一套极简电商微服务学习项目，用 用户/订单/库存 三个服务加一个网关，把单体拆开后冒出来的问题逐个攻克，从注册发现一路跑到可观测性，每一步都有能跑起来的检查点和亲手验证过的实验现象。",
      details: [
        "服务治理：Nacos 注册发现与配置中心、Spring Cloud Gateway 网关统一鉴权、Feign 与 Dubbo 两种通信方式对比。",
        "稳定性：Sa-Token + Redis 分布式会话、Sentinel 限流与熔断降级、Seata AT 跨服务分布式事务。",
        "异步与可观测：RabbitMQ 事件驱动配套幂等与死信队列、Prometheus / Grafana / Zipkin 指标与链路追踪。",
        "工程沉淀：大量篇幅记录版本配套、Docker 镜像挂载、容器网络等真实环境踩坑与排查心法。",
      ],
      href: "https://github.com/Joyman0601/ms-learn",
      featured: false,
    },
    {
      title: "个人技术博客",
      meta: "Astro / Markdown / Cloudflare",
      summary:
        "当前正在维护的个人网站，用于发布技术文章、项目复盘和长期学习记录，已绑定 chandlerblog.com。",
      details: [
        "使用 Astro 生成静态页面，文章通过 Markdown 管理。",
        "通过 GitHub 和 Cloudflare 自动部署，支持自定义域名和基础 SEO。",
      ],
      href: "https://github.com/Joyman0601/chandler-blog",
      featured: false,
      site: true,
    },
  ],
  // giscus 评论（基于 GitHub Discussions）。
  // category / categoryId 需在仓库开启 Discussions 后到 giscus.app 获取并填入；
  // 二者为空时评论区不渲染，不影响站点其它部分。
  giscus: {
    repo: "Joyman0601/chandler-blog",
    repoId: "R_kgDOSo_EFg",
    category: "Announcements",
    categoryId: "DIC_kwDOSo_EFs4C_AM8",
  },
};
