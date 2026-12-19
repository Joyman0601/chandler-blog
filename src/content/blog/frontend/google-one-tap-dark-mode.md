---
# import-articles-sha256: 3e0d413311785e24405f9154b7abbeb499bdfa8d3b8edfe5f5035b2a3eb3e280
# Imported by scripts/import-articles.mjs from posts/frontend/google-one-tap-dark-mode.md
# Source date: 2026-10-12
title: "Google One Tap 暗色弹窗为什么多了一圈白框"
description: "边框已经是零，深色面板周围仍有一块白底。本地跨域页面复现了白框，但对照公开的条款链接和真机测试，首次授权和真实登录还有两处需要核实。"
pubDate: 2026-10-12
tags: ["前端","登录","CSS","Playwright","验收"]
series: frontend
seriesLabel: "前端实践"
---

> 一句话总结：检查 iframe 内外的色彩方案，再用旧样式做反向对照。白框消失、首次授权显示条款、账号成功登录要分别验。

## 0. 清了本站 Cookie，算首次授权吗

系统和站点都开深色，清掉本站 Cookie，在登录注册页以外刷新，右上角的 Google 账号卡片周围多出一圈白色矩形。产品还反馈，弹窗里没看到用户条款和隐私政策。

我当时先问是不是没配链接，又请 Codex 看看能不能在线下复现。白框可以用本地的两个页面查。要弄清条款为什么没出现，却得先知道手里的账号以前有没有授权过这个站点。

Codex 负责主要排查，我负责验收和最后的手测。手测还有一项一直没走通，普通登录按钮能用，首页 One Tap 选完账号却没有进入登录状态。

## 1. 不用真实凭证，在本地复现

本地环境一开始就有个障碍：没有配 One Tap 的 OAuth Client ID。真实的 Client ID 只对授权过的域名生效，本地拿到也走不通真实登录。

复现的做法是把「Google 那一侧」换成自己的夹具：

- 页面用真实的本地 Next.js 页面，挂原来的 One Tap 组件，不改业务代码；
- 用 Playwright 模拟系统主题、清掉 Cookie；
- 把 Google 的客户端脚本拦下来，换成一段桩代码，它按 Google 的 DOM 结构插一个 iframe；
- iframe 指向另一个端口上的夹具页面，保证它和线上一样是跨域的；夹具页面用 Google 当前公开的外层和内部 CSS，账号内容是假的。

整个过程不发送任何登录凭据。最小化以后大概是这样：

```ts
// repro.spec.ts：系统深色 + 站点深色 + 跨域 iframe，复现白框
import { test } from '@playwright/test'

const FIXTURE = 'http://127.0.0.1:4100/picker.html' // 另一个端口 = 跨域

const GSI_STUB = `
  window.google = { accounts: { id: {
    initialize(opts) { window.__gsiInit = opts },          // 记下传进来的参数，后面断言用
    prompt() {
      const box = document.createElement('div')
      box.id = 'credential_picker_container'
      const f = document.createElement('iframe')
      f.src = '${FIXTURE}'
      f.style.cssText = 'border:0;width:391px;height:220px;background:transparent'
      box.appendChild(f); document.body.appendChild(box)
    },
  } } }`

test('暗色下的 One Tap 白框', async ({ browser }) => {
  const context = await browser.newContext({ colorScheme: 'dark' }) // 模拟系统深色
  await context.route(/accounts\.google\.com\/gsi\/client/, (r) =>
    r.fulfill({ contentType: 'text/javascript', body: GSI_STUB }))
  const page = await context.newPage()
  await page.goto('http://localhost:3000/<任意非登录页>')
  await page.mouse.move(200, 200) // 组件在用户交互后才触发
  await page.waitForSelector('#credential_picker_container iframe')
  await page.screenshot({ path: 'mocked-dark-dark.png' }) // 文件名标明是模拟内容
})
```

用模拟内容截的图，Codex 在文件名和报告里都标明了「模拟账号内容」，和真实账号的截图分开放。它能证明渲染机制，证明不了「线上用户看到的就是这个」。

## 2. 白框不是边框：浏览器补的不透明画布

本地 Chromium 里也出现了那圈白色矩形。Google 外层样式的 `border` 已经是 0，再去掉一次边框当然没有用。真正露出来的是卡片圆角外面、本该透明的那块画布。

站点根节点设了 `color-scheme: dark`，嵌入文档没有声明同样的色彩方案。按 CSS Color Adjustment 规范，嵌入文档和 iframe 元素使用的色彩方案不匹配时，浏览器会给嵌入画布补上不透明背景。这就解释了为什么换成一个普通的跨域页面也能看到白底。

一个不依赖 Google 的最小复现：

```html
<!-- parent.html：站点根节点是 dark -->
<style>:root { color-scheme: dark; background: #111; }</style>
<iframe src="http://127.0.0.1:4100/child.html"
        style="border:0;width:300px;height:160px;background:transparent"></iframe>

<!-- child.html：透明背景，没有声明 color-scheme -->
<style>body { margin: 0; background: transparent; }
       .card { margin: 20px; height: 120px; border-radius: 8px; background: #131314; }</style>
<div class="card"></div>
```

打开 `parent.html`，深色卡片四周会是一圈浅色。在 iframe 上加 `color-scheme: normal`，或者让子文档也声明 `color-scheme: dark`，浅色就没了。

**修复**：子文档是 Google 的，改不了，只能改 iframe 元素这一侧。修复只对 One Tap 的两种 iframe 入口设 `color-scheme: normal`，其他 iframe 保持深色：

```css
/* 只隔离 Google One Tap 的两种 iframe 结构，恢复透明画布 */
#credential_picker_container iframe,
#credential_picker_iframe {
  color-scheme: normal;
}
```

范围要收这么窄，是因为站点里还有别的 iframe（比如嵌入的文档、视频），它们依赖继承来的深色方案。用一条全局的 `iframe { color-scheme: normal }` 会把它们一起改坏。本地回归里专门测了「无关的 iframe 仍然是 dark」。

## 3. 弹窗内部的配色：显式传 color_scheme

白框去掉以后还有一个疑问：Google 弹窗内部的深浅配色，是不是也依赖继承来的色彩方案？隔离了 iframe，会不会让弹窗内部退回浅色？

实测的结论是：系统和站点都是深色时，隔离 iframe 以后，iframe 里的媒体查询仍然读到深色，Google 的深色样式保留，内容背景是 rgb(19,19,20)；浅色时是 rgb(255,255,255)（实测）。

但系统和站点不一致时，弹窗里的媒体查询未必和站点一致，比如系统浅色、站点深色，弹窗就可能是浅色，和站点不搭。Google Identity Services 的 `initialize` 接受一个 `color_scheme` 参数，可以显式指定弹窗用哪种配色（[文档](https://developers.google.com/identity/gsi/web/reference/js-reference#color_scheme)）。初始化时传入站点当前解析出来的主题：

```ts
// 初始化 One Tap 时，用站点自己的主题，而不是系统主题
function resolvedSiteTheme(): 'light' | 'dark' {
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light'
}

google.accounts.id.initialize({
  client_id: CLIENT_ID,
  callback: onCredential,
  color_scheme: resolvedSiteTheme(), // ← 新加：系统和站点不一致时服从站点
})
```

有两个边界要写进交付说明：

- **主题只在初始化时读一次**。弹窗出现以后再切站点主题，它不会跟着变。要跟着变就得关掉再重新弹，这会改变原来的触发生命周期，这次没有做。
- **系统深色、站点浅色时，Google 弹窗仍然是深色**（实测）。这一格显式参数没能覆盖，属于 Google 那一侧的行为，单独列出来，不算这次修复的范围。

## 4. 条款：「还没设置」这个前提不成立

先看本次使用的客户端到底有没有条款链接。Codex 从站点公开的 One Tap 脚本确认客户端标识，在不带 Cookie 和账号凭据的情况下，读取了对应的 FedCM（浏览器联合身份凭证管理接口）公开元数据。返回里有 `privacy_policy_url` 和 `terms_of_service_url`，分别指向站点的隐私页和条款页（实测）。

链接已经配置。它们会出现在哪一步，还要看授权状态。当时查到的 Google 文档区分了两种界面。

- **首次授权**：这个 Google 账号从没授权过这个站点，会显示同意页，里面有条款和隐私链接；
- **返回用户**：已经授权过，只显示账号选择，不再显示同意文案。

清本站 Cookie 只能重置站点这一侧的状态。拿已授权的 Google 账号复测，依旧可能看到返回用户界面。这次没有改条款代码，验收改成首次授权和已授权分开测。

## 5. 验证：模拟、线上对照、真机

修复本身只有两个文件、十来行。验证花的时间比修复多得多，因为每一类证据能证明的东西不一样。

**本地模拟**（实测）：

- 已有的主题测试 78 项通过；
- 8 个模拟浏览器场景：系统和站点的四种深浅组合、站点跟随系统、两种 iframe 结构、无关 iframe 仍为深色；
- 登录页和注册页不注入 Google 脚本、不弹 One Tap；
- 桩代码里记下的 `initialize` 参数，`color_scheme` 和实际站点主题一致。

**线上对照**。修复上线以后，在线上页面里用脚本把 iframe 的样式改回旧值，白框能再次出现；恢复新样式，白框消失（实测）。这个反向对照比「修复后没看到白框」有说服力：它证明白框确实是这条样式管的，而不是这次碰巧没触发。

**白框检测器**。手机上肉眼看截图不稳定，Codex 写了一个按像素判断的检测器：在弹窗内容的外圈取一圈像素，统计接近白色的比例。用之前，先拿修复前的旧截图跑一次，必须判出白框（正例）；再拿修复后的截图跑一次，必须判不出（反例）。两头都对了，才拿它去判新截图。

```ts
// white-ring.ts：内容框外圈 6px 内，接近白色的像素占比
import { PNG } from 'pngjs'
import { readFileSync } from 'node:fs'

export function whiteRingRatio(file: string, box: { x: number; y: number; w: number; h: number }) {
  const png = PNG.sync.read(readFileSync(file))
  let white = 0, total = 0
  for (let y = box.y - 6; y < box.y + box.h + 6; y++) {
    for (let x = box.x - 6; x < box.x + box.w + 6; x++) {
      const inside = x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h
      if (inside || x < 0 || y < 0 || x >= png.width || y >= png.height) continue
      const i = (y * png.width + x) * 4
      total++
      if (png.data[i] > 230 && png.data[i + 1] > 230 && png.data[i + 2] > 230) white++
    }
  }
  return white / total // 深色页面上，白框截图接近 1，修复后接近 0
}
```

**真机和其他浏览器**（实测）：

- 一台 Android 16 真机上，「登录注册页不加载 One Tap」的 8 项检查通过，Firefox 四种系统 / 站点主题组合通过，检测器没检出白框；
- 桌面 Chrome 确认实际走的是 FedCM 调用；
- 原生 Safari 的自动化被系统设置挡住了（「允许远程自动化」没开），这一格留作待验。

还有一个提醒写进了验收清单：如果弹窗是浏览器原生的 FedCM 窗口，而不是网页里的 iframe，它根本不受页面 CSS 控制。先在 DOM 里确认弹窗是不是那两个 iframe 节点，再判断修复对它有没有效。

## 6. 视觉通过以后，真实登录要单独验

白框的验证基本完成以后，开始测真实登录。这一步当时没能走完。

**自动化浏览器被 Google 拦了**。脚本打开的浏览器登录 Google 时，被提示「这个浏览器可能不安全」。Google 的帮助文档里，自动化控制正是会触发这个提示的原因之一（文档）。同一台机器上的普通 Chrome 能正常登录 Google。所以这只能说明测试环境的表现，不能当成站点登录的缺陷。脚本也改成：遇到这个提示就立刻停下，不让人反复输入账号。

**我自己手测，结果分成三条**：

| 流程 | 结果 |
|---|---|
| A：普通的「用 Google 登录」按钮 | 通过 |
| B：首页 One Tap | 当时没走通：选完账号后弹窗静默消失，没有验证码，没有报错，也没有进入登录状态 |
| C：主题和条款的组合 | 未完成：多数时候 Google 提示根本不出现 |

**中间有一个被我推翻的推断**。在这之前，Codex 在一次自动化复测里看到 Cloudflare Turnstile 验证码的控件尺寸是 0×0，推断「验证码被藏起来了，用户点不到，所以登录失败」。我手测时验证码一直是可见的，这个推断和我看到的对不上。我们先撤回了这个根因，原来的采样保留，但不再把它当成 B 失败的证据。

这件事给我的教训是：**我手测看到的和脚本采样的 DOM 冲突时，先撤回那个过强的结论**，而不是去解释为什么人工看错了。0×0 可能只是某个时刻的状态，也可能是另一个元素，它本来就不足以支撑「这就是原因」。

**代码里有线索，但还没有证据链**。自动化复测时，Google 的凭证回调确实捕获到了，但验证码 token 是空的，之后也没有发出业务登录请求。读组件代码，有三处可能造成静默结束：

- 拿到 Google 凭证后，最多等 5 秒验证码 token；
- token 为空就直接返回，不提示用户；
- 登录异常被一个空的 `catch` 接住。

这是「可能的原因」，还没有同一轮的完整日志证明实际走了哪个分支。下一步要把整条链关联起来：凭证回调 → 验证码 token 或超时 → Firebase 登录 → 业务后台。不管最后是哪一环，这类「提前 return」和空 `catch` 都应该至少留下一条痕迹：

```ts
// 每个提前结束的分支都留痕，而不是静默 return
async function onCredential(resp: { credential: string }) {
  trace('gsi:credential')
  const token = await waitForCaptchaToken(5000).catch(() => null)
  if (!token) {
    trace('captcha:timeout')
    notify('验证没有完成，请再试一次') // ← 用户至少知道发生了什么
    return
  }
  try {
    await signInWithGoogleCredential(resp.credential, token)
    trace('login:ok')
  } catch (err) {
    trace('login:error', err) // ← 原来这里是空 catch
    notify('登录失败，请改用登录页')
  }
}
```

**提示不出现也有原因**。One Tap 只在本站未登录、并且用户滚动或移动鼠标之后才触发；关闭提示还可能触发 Google 的冷却期，反复关闭会让后面的复测更难触发（文档）。C 流程「多数时候不出现」，可能和这些有关，当时没能确定是哪一项。

自动化检测能稳定识别那圈白底，到了账号选择之后，关键读数就变成了本站有没有建立登录状态。上表里只有 A 走到了这一步。

## 收尾

白框这项可以结案。修复已经上线，线上换回旧样式能再现，真机也验过。条款链接有公开元数据作证，首次授权时的实际画面还缺一个真实新账号来验证。

首页 One Tap 仍停在选完账号、弹窗消失这一步。再查时要把提示有没有出现、凭证回调有没有到、本站有没有登录分开记。只盯着那个消失的弹窗，很难知道从哪里接着查。
