---
# import-articles-sha256: 14091996e0c207028a52a99ef334dae80390798d5bd2c492eaf4ebbe2729665b
# Imported by scripts/import-articles.mjs from posts/frontend/attribution-consent-data-flow.md
# Source date: 2026-11-03
title: "拒绝统计后再登录，访客编号怎么又出现了"
description: "进站采集已经停止，登录时的读取函数却可能把新编号写回浏览器。沿访客、来源和账号之间的数据流，分开查首次拒绝、分类接受、撤回后的排队回调与网络请求。"
pubDate: 2026-11-03
updatedDate: 2026-12-17
tags: ["前端","测试设计","文档","工作方法","复盘"]
series: frontend
seriesLabel: "前端实践"
---

> 一句话总结：空存储下，登录路径可以补出一个没有来源的新编号。要判断用户选择有没有生效，得分别看本地写入、网络外发和触发它们的代码。

## 0. 新编号带回了旧来源吗

助手说「拒绝后会重建归因」。我追问下去，才发现这句话很容易让人以为，刚清掉的来访渠道和历史记录又全回来了。把函数单独拿出来看，空存储里多了一个新访客编号，来源字段依然是空的。

我还有个疑问。首次拒绝就挡住了脚本，为什么还要管已经运行的代码？这要看访客是一直拒绝，还是先接受、后来撤回。后一条路径上，定时器可能已经排好了。

先把 GA、GTM 和自家来源记录各自做什么分清楚，再沿进站、登录、回调和后端发送逐步查。下面用通用例子讨论工程行为，具体站点的配置和各地法律要求另行判断。

## 1. 先分四层：目的、工具、数据、控制

我现在先把概念放进下面这张表。不同层的东西可以互相联系，但不能互相替代：

| 层次 | 例子 | 应回答的问题 |
|---|---|---|
| 业务目的 | 改善页面、衡量渠道效果、计算邀请关系 | 为什么需要这些数据 |
| 工具与代码 | 分析平台、广告标签、自写记录函数 | 谁采集、谁处理、发往哪里 |
| 数据与存储 | 来源参数、事件、访客编号、Cookie、本地存储 | 记了什么、怎样连接、保存多久 |
| 控制与说明 | 用户选择、触发条件、清理策略、政策文字 | 哪些用途何时允许、怎样停止与解释 |

Google Analytics，简称 GA，是流量与事件分析产品；Google Tag Manager，简称 GTM，是管理标签及其触发规则的工具。GTM 不是一份政策，也不是它所装载的每个服务。它更像一处配置入口，里面可以管理多种用途的代码。[GTM 官方介绍](https://support.google.com/tagmanager/answer/6102821?hl=en)、[Analytics 设置说明](https://support.google.com/analytics/answer/9304153?hl=en)。

Clarity 提供行为分析、热力图与会话回放；Google Ads 的网站转化衡量，则关心广告之后是否发生了指定动作。一个页面同时出现这些产品名，仍需继续核对实际功能和配置。[Clarity 官方概览](https://learn.microsoft.com/en-us/clarity/setup-and-installation/about-clarity)、[Ads 转化衡量](https://support.google.com/google-ads/answer/1722054?hl=en)。

工具名也不能直接决定分类。同一工具可能服务不同目的；某个容器被加载，更不能推导出它包含的全部标签都获得了许可。

## 2. 自家归因：把一次来访与后续动作连接起来

假设一个虚构网站在社区文章里放了带来源参数的链接。访客打开页面，网站希望知道这批来访后来有没有注册，而不是只知道页面被打开了几次。

![链接带 utm_source=community 进站，浏览器获得访客编号 V1，记录首次来源与最近一次明确来源，注册成为账号 U1 后，按约定把 V1、来源与 U1 的事件关联](figures/attribution-consent-data-flow-attribution-chain.svg)

这里有三个不同对象。UTM 参数是入口信息；访客编号用于识别某次浏览器环境；账号编号属于注册后的业务身份。把它们连接起来，才形成跨阶段的归因。它们不会因为名字相近就自动属于同一个平台。

`first-touch` 可以表示最早记录的来源，`last-touch` 可以表示转化前最近的明确来源。直接访问是否覆盖旧来源、跨设备如何处理，都要由具体规则决定，不能只凭字段名推断。

下面是一种写法：进站时只把来源参数记在内存里，同意统计以后才落到持久存储并上报。它用到第 3 节的 `readAttribution` 和 `KEY`：

```js
// 演示：进站时来源参数只放在内存里；同意统计以后才写入持久存储并上报
let pendingSource = null

function captureSource(url = location.href) {
  const p = new URL(url).searchParams
  const source = p.get('utm_source')
  if (source) pendingSource = { source, medium: p.get('utm_medium'), at: Date.now() }
}

function onAnalyticsGranted() {
  if (!pendingSource) return
  const rec = readAttribution() ?? { visitorId: crypto.randomUUID() }
  rec.firstTouch ??= pendingSource                    // 最早的明确来源只记一次
  rec.lastTouch = pendingSource                       // 最近一次明确来源
  localStorage.setItem(KEY, JSON.stringify(rec))
  navigator.sendBeacon('/collect', JSON.stringify({ visitorId: rec.visitorId, ...pendingSource }))
  pendingSource = null
}
```

内存里的值整页跳转后就没了。要跨页面保留，放不放进会话存储，也是许可策略要定的事。

这类数据可以有业务价值。判断它是否影响核心功能，还要看调用链：少了来源信息，登录是否仍能成功？分析发送失败时，是否会拖住主请求？某些显式邀请输入是否还承担独立的权益确认用途？

因此要把用途拆开核，不因同在一份存储里就一起删除，也不因业务希望保留就把所有用途归成一种。本文只讨论怎样查清工程事实，具体许可与告知要求仍需按实际场景确定。

## 3. 拒绝后再写入：漏的是另一条入口

**反例**：一个名字像读取函数的辅助方法，实际会「读取存储、补一个缺失编号、写回存储」。如果进站组件尊重选择，登录路径仍调用这个方法，本地记录就可能再次出现。

需要把触发条件写完整：

![假设产品采用拒绝后清理对应归因记录的方案：进站采集停止，后来发生登录，登录路径读取空存储，辅助函数生成新编号 V2 并写回](figures/attribution-consent-data-flow-login-rewrite.svg)

离线验证只跑到了图里的最后几步。给固定函数一份空存储，调用后读到新编号，来源仍为空。能复现的是这次写入。访客点拒绝后，线上登录流程究竟会不会调到它，还要从页面操作一路跟到函数入口。

如果产品要求拒绝后不再生成这类标识，就得把每个能补编号的调用方列出来。即使删掉原来的记录，下一次读空值也可能再次触发写入。

一种拆法是让读取函数只读，补编号的函数显式接收许可状态：

```js
// 演示：读取函数只读；补编号的函数显式接收许可状态，不许可就不生成、不写回
const KEY = 'attribution'

function readAttribution() {
  const raw = localStorage.getItem(KEY)
  return raw ? JSON.parse(raw) : null                 // 没有就返回 null，不顺手补
}

function ensureVisitorId(consent) {
  if (!consent.analytics) return null                 // ← 拒绝状态下到此为止
  const rec = readAttribution() ?? { visitorId: crypto.randomUUID() }
  localStorage.setItem(KEY, JSON.stringify(rec))
  return rec.visitorId
}

// 登录路径：拿到编号就带上，拿不到登录照常进行
function loginPayload(credentials, consent) {
  return { ...credentials, visitorId: ensureVisitorId(consent) }
}
```

登录路径照常调用 `loginPayload`。拒绝状态下拿到的编号是 `null`，存储保持为空。

查找时不要只搜 `setItem`。写入可能藏在名为 `get`、`ensure`、`sync` 的封装里，浏览器和后端也可能各有一套入口。函数名字是线索，实际副作用才是依据。怎样给函数记下它真正承担的职责，另写在[函数职责记录](/blog/methods/function-contract-impact-checks/)里。

## 4. 分类接受：共同入口不等于共同用途

假设产品已经明确支持「允许统计、拒绝广告」。那么页面加载了某个共享容器以后，还需要保证其中广告用途的标签不会沿原来的全站规则触发。

可以用一张用途矩阵先写下预期：

| 状态 | 已确定的统计用途 | 广告用途 | 核对重点 |
|---|---|---|---|
| 尚未选择 | 按既定默认策略 | 按既定默认策略 | 初始状态是否在调度之前建立 |
| 仅允许统计 | 允许相应处理 | 阻止相应处理 | 容器内标签是否分别控制 |
| 全部允许 | 按实际配置处理 | 按实际配置处理 | 数据和接收方是否与说明一致 |
| 后来撤回 | 停止对应后续处理 | 停止对应后续处理 | 已运行代码、队列和存储怎样处理 |

这张表不是普遍的默认政策；真正的项目要先确定承诺，再填写预期。它的作用是阻止实现者用一个总开关，默默代替所有用途的决定。

Google 官方也区分支持内置同意检查的标签，以及需要额外配置的标签。设置一组 Google 状态，并不意味着自定义脚本或第三方标签会自动跟随。[Consent mode 官方说明](https://developers.google.com/tag-platform/security/concepts/consent-mode)。

## 5. 撤回：同时处理正在运行和等待运行的代码

可以把撤回安排在两个时点之间。允许统计时排一个空闲回调，等它真正执行前撤回。这时移除 `<script>` 元素，之前注册的监听器和排队的回调仍可能运行，已经发出的请求也收不回来。

所以排队时检查一次，执行前再读最新选择。能取消的回调及时取消，已经运行的订阅或监听则调用各自的停止接口。历史记录保留哪些，由产品确定的策略决定。

把这几条写成最小代码，大致是这样：

```js
// 演示：同意前不加载统计脚本；排队任务执行时再查一次；撤回时取消队列
const consent = { analytics: false }
const queue = new Set()

function grantAnalytics() {
  consent.analytics = true
  if (document.querySelector('script[data-analytics]')) return
  const s = Object.assign(document.createElement('script'), { src: '/analytics.js', async: true })
  s.dataset.analytics = ''
  document.head.append(s)                             // 首次就拒绝时，这一步从未发生
}

function schedule(event, delay = 2000) {
  if (!consent.analytics) return                      // 调度时查一次
  const id = setTimeout(() => {
    queue.delete(id)
    if (!consent.analytics) return                    // 执行时再查最新状态
    navigator.sendBeacon('/collect', JSON.stringify(event))
  }, delay)
  queue.add(id)
}

function revokeAnalytics() {
  consent.analytics = false
  for (const id of queue) clearTimeout(id)            // 等待中的任务直接取消
  queue.clear()
  // 已经运行的第三方脚本：调用它自己提供的停止接口（名字因产品而异）
}
```

首次就拒绝时，`grantAnalytics` 从未调用，脚本不加载、队列为空。先接受再撤回时，`revokeAnalytics` 清掉还没执行的任务；执行时的那次检查兜住已经出队、正在跑的回调。

还要区分「不写 Cookie」与「不发送数据」。Google 的 basic 模式会在许可之前阻挡标签；advanced 模式可以在拒绝存储时发送无 Cookie 的测量请求。因此验收目标如果是「此前零统计外发」，仅看到 Cookie 为空不够。[两种模式的区别](https://developers.google.com/tag-platform/security/concepts/consent-mode#basic-versus-advanced-consent-mode)。

后端独立发送也是同样的问题。浏览器停止某个脚本，不会自动关闭服务器的分析路径。需要核对实际调用方、运行开关，以及用户选择怎样传到那里；源码里默认关闭，也不能直接写成生产正在关闭。

## 6. 保存多久：归属窗口与删除时间分开核

另一处容易读错的是「窗口」。例如代码只把最近一段时间内的来源用于归因，说明的是计算规则；它不一定让浏览器记录在同一天自动过期。

我会分别确认：记录何时写入、是否带过期信息、每次读取是否判断、是否有主动清理，以及服务器副本有没有独立保存期。只找到一个天数，无法回答整条链路保存多久。

用途、保留时间与实际运行配置之间，需要有明确对应。代码提交可以解释当初为什么加入功能；当前源码可以说明存在什么路径；后台配置和实际请求，才支持它现在是否启用。三种证据不要合成一句「已确认」，来源怎么分级见[信息来源分三级](/blog/methods/source-tiers-meeting-transcript/)。

## 7. 一份沿数据流执行的检查清单

我会把检查对象写成下表，每行都有输入条件和能观察的结果：

| 路径 | 操作 | 观察 |
|---|---|---|
| 首次进入 | 清除测试偏好，尚未选择 | 脚本、网络、标识和本地写入分别是什么 |
| 分类接受 | 只允许一种用途 | 共享容器中的其他标签是否仍触发 |
| 登录与注册 | 在对应拒绝状态下继续核心动作 | 核心动作可用，归因辅助方法是否补写 |
| 排队任务 | 调度后、执行前改变选择 | 任务取消或按最新状态停止 |
| 接受后撤回 | 先触发一次，再撤回并继续操作 | 新请求停止，旧存储按策略处理 |
| 后端发送 | 核运行配置与实际调用方 | 是否独立外发，选择是否传到发送边界 |
| 保存期限 | 推进测试时间或读取过期记录 | 归属计算与真实清理各自成立 |

最后再核说明文字能否准确描述这些行为。按钮标签、Cookie 数量和一张截图都只能证明局部；链路正确需要看到写入与发送边界。

## 8. 按地区区分：两种默认状态，和一次差点读反的对照

一个多月后，我又碰到这个题目的另一半：同意控制如果要按地区区分，访客在哪个地区由谁判断，同类站点怎么做。这一轮调研是助手做的。下面只记工程上要分清的三点，仍然不下法律结论。

**两种默认状态**。助手调研了十几个地区的公开条文。落到工程测试，可以先画两条路径。一条在访客同意前不加载统计和广告脚本，另一条初次进入时就加载，并提供退出入口。如果配置还要识别全球隐私控制信号（GPC），就把请求带 `Sec-GPC: 1` 的情况也列进去。第 7 节的「首次进入」该用哪套预期，需要对照目标地区已确认的策略。

**地区在哪一层判**。助手用真实浏览器清空 Cookie 后打开十个同类站点，抓请求（实测；测试机只能从一个地区访问，其他地区的表现只有条文和各家公开的配置可看）。能看出判断方式的 6 家，全是服务器按访客 IP 的国家判，没有一家用时区或浏览器语言。这里还有一个缓存带来的约束：整页缓存在 CDN（内容分发网络）上的页面，不能把国家写进页面本身，否则一个地区的访客可能拿到给另一个地区的那一份。因人而异的部分，要走一个不缓存的小接口单独返回。听到「按地区区分」，要先问清的是谁来判，判的结果会不会被缓存带给别人。

**差别是谁造成的**。报告里有一段 GPC 的对照，我读了没看懂，追问后才知道它改过方向。现象是：开着 GPC 打开一个站点，一个会话回放类的统计脚本不加载，看起来像这个站点认了 GPC。查下来不是站点认的。那个脚本分两步加载：先下一个很小的引导脚本，再由它去下主程序。浏览器带着 GPC 请求引导脚本时，第三方的服务器自己回了一个 22 字节的空壳；不带时回的是 726 字节的正常内容（实测）。

报告初稿写的是「开 GPC 前后没有变化」，方向就是错的。另一个模型拿原始抓包核对时，指出少了一个脚本。随后重测 3 次，再绕开页面，对引导脚本的地址带和不带信号各请求一次，才确定差别出在第三方：

```bash
curl -s "$LOADER_URL" | wc -c                    # 不带信号
curl -s -H 'Sec-GPC: 1' "$LOADER_URL" | wc -c    # 带信号
```

第三方地址单独请求时，两个响应体大小仍然不同，足以解释这次主程序为什么消失。至于站点自己是否也读取信号，得另外看站点代码。以后引导脚本改了返回规则，旧抓包也就解释不了新行为。

## 收尾

要复查开头那句话，我会留三份记录。清理前记下访客编号和来源，拒绝后读一次存储，登录后再读一次，同时保留这段时间的网络请求。

如果出现的是 V2，来源为空，报告就写「登录后新增编号」。只有追到旧来源的值从哪里读、向哪里发，才能继续回答历史有没有恢复、数据有没有离开浏览器。
