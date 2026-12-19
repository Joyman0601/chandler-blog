---
# import-articles-sha256: 2a44d3b7c701246b6308965aa52261fc13136fe2a6e0c483731db53be3b510a0
# Imported by scripts/import-articles.mjs from posts/frontend/bounded-navigation-browser-focus.md
# Source date: 2026-11-02
title: "长报告的目录跳转变快了，为什么返回还晃眼"
description: "点目录能到末尾，返回时却还得看整篇报告滚过屏幕。把远跳和折叠恢复放在同一次过渡里，再用普通单击和组合键单击，核实打开外链后哪一页还在前台。"
pubDate: 2026-11-02
tags: ["前端","CSS","验收","Playwright","工作方法"]
series: frontend
seriesLabel: "前端实践"
---

> 一句话总结：远跳时隐藏大段位移，返回时先恢复折叠状态再定位。打开外链后要留在原页，还得看浏览器如何处理这次点击。

## 0. 从最后一章点一次返回

长报告加了目录，我先嫌跳到末尾太慢，请助手把时间缩短一点。整篇文字还是要从眼前掠过，只是掠得更快了。后来正向跳转改好了，点一次返回，熟悉的长距离滚动又来了。

读到一半打开外链也有类似的问题。我想把资料留在新标签里，自己继续读报告。助手最初把「弹出」理解成了页内弹窗。等我们说清楚要保留的是哪个标签的焦点，就得分开看两件事。报告能控制页面怎么移动，切不切到新标签还要看浏览器。

## 1. 远跳：缩短时间之外，还要减少掠过的内容

假设从页面开头到某章节相隔很多屏。把整个滚动过程压缩到很短时间，意味着每秒掠过的文字更多。时间变短，并不自动代表视觉运动更轻。

我采用的处理是区分近跳与远跳。近处保留短距离移动，帮助读者理解章节位置；远处先做短暂淡化，在不可见阶段完成主要定位，再在目标附近做少量移动。

下面是一个最小写法。它按距离分近跳和远跳，并先读减少动态效果的偏好：

```js
// 演示：近跳直接平滑滚；远跳先淡出，看不见时瞬间定位，再在目标附近小幅平滑滚动
const HEADER = 64                       // 固定顶栏高度
const FAR = () => innerHeight * 2       // 超过两屏算远跳
const reduce = matchMedia('(prefers-reduced-motion: reduce)')

const wait = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms)
  signal.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason) }, { once: true })
})

async function jumpTo(el, signal) {
  const y = el.getBoundingClientRect().top + scrollY - HEADER
  if (reduce.matches) return scrollTo({ top: y, behavior: 'instant' })   // 减少动态效果：直接定位
  if (Math.abs(y - scrollY) < FAR()) return scrollTo({ top: y, behavior: 'smooth' })

  const main = document.querySelector('main')
  main.style.transition = 'opacity 120ms'
  main.style.opacity = '0'
  try {
    await wait(120, signal)                                  // 等淡出完成
    scrollTo({ top: y - 80, behavior: 'instant' })           // 不可见阶段完成主要定位
    main.style.opacity = '1'
    scrollTo({ top: y, behavior: 'smooth' })                 // 可见阶段只移动 80px
  } finally {
    main.style.opacity = '1'                                 // 被取消也要恢复可见
  }
}
```

`behavior: 'instant'` 让这一次滚动跳过页面上的 `scroll-behavior: smooth`。远跳时读者只看到淡出、淡入和最后 80px 的移动。120ms、80px 和两屏都是示意值，按页面实测再定。

这里需要分清三种量：

| 观察量 | 回答的问题 |
|---|---|
| 总耗时 | 用户发出动作后，多久稳定到达目标 |
| 可见位移 | 过渡期间实际看到多少内容移动 |
| 最终位置 | 目标是否清楚、是否被固定导航盖住 |

历史浏览器记录中，桌面与手机的远跳约三分之一秒完成，可见移动限制在目标附近。这个结果只证明当时页面在指定视口下满足了本次目标。它不能证明所有人都不会不适，也不能把某个时长直接当作所有网站的标准。

选择动画参数以前，先决定是否需要动画。对查阅频繁的工具页，直接定位可能已经足够；对需要解释空间关系的近距离切换，适量运动才有清楚的用途。

## 2. 返回：恢复的是阅读状态，不只是一个坐标

假设离开目录前，我把上一章折叠了。返回时它多展开了一屏，浏览器即使精确恢复原来的 `scrollY`，眼前的段落也会差一屏。历史记录得把那次离开时的折叠状态一并记下来。

我把恢复动作挪到了远跳的淡化阶段。先还原这一条历史里的章节开合，等布局稳定，再按锚点、相对偏移或坐标定位。读者重新看见文字时，目标段落已经在附近了。

一次返回可以按这个顺序检查。

![一次返回依次是：接收返回动作，结束尚未完成的导航，恢复这一条历史对应的折叠状态，等待需要的布局变化完成，定位到原阅读位置，再使用与正向一致的显示策略](figures/bounded-navigation-browser-focus-back-restore.svg)

浏览器前进、后退与页面自己的返回按钮，都应进入相同的状态恢复约定。快速连续点击时，还要防止旧动画结束回调覆盖新一条历史。这里检查的是最终稳定状态，不能只看一次慢速操作成功。

做法是给每次导航发一个 `AbortController`。新导航先取消旧的那个，旧过渡等待中的步骤随之作废。滚轮和触摸也走同一个取消口：

```js
// 演示：新导航、滚轮、触摸都会取消上一段过渡，旧过渡的后续步骤不再执行
let current = null

function navigate(el) {
  current?.abort()                                   // 新的意图优先
  const ctrl = new AbortController()
  current = ctrl
  const opts = { once: true, passive: true, signal: ctrl.signal }
  addEventListener('wheel', () => ctrl.abort(), opts)
  addEventListener('touchstart', () => ctrl.abort(), opts)

  jumpTo(el, ctrl.signal)
    .catch((e) => { if (e.name !== 'AbortError') throw e })
    .finally(() => {
      if (current === ctrl) current = null           // 只清理自己这一次
      ctrl.abort()                                   // 顺带移除上面两个监听
    })
}
```

上一段的 `wait` 在取消时直接 reject，后面的定位不再执行。淡出途中被打断，`finally` 会把页面恢复可见。

## 3. 中断与减少动态效果：操作优先于动画

动画开始以后，用户可能滚动、触摸或点另一个章节。这些是新的意图，原过渡应当让位。如果旧动画继续抢滚动位置，界面会像在和人争夺控制。

历史验收覆盖了滚轮中断、快速再次导航，以及减少动态效果偏好。对于偏好减少动态效果的环境，采用直接定位，避免只是把同一段长距离运动加快。

[`prefers-reduced-motion`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-reduced-motion) 用来读取设备上的相关偏好。CSS 和 JavaScript 各自实现的运动，都需要纳入处理。只覆盖一个过渡类，脚本仍可能继续执行滚动动画。

下面是独立编写的样式示意，用于说明默认无平滑滚动、仅在没有减少动态效果偏好时启用的思路：

```css
html {
  scroll-behavior: auto;
}

@media (prefers-reduced-motion: no-preference) {
  html {
    scroll-behavior: smooth;
  }
}
```

它没有实现本文的远跳策略；如果脚本自己计算每一帧的位置，仍需在那里读取偏好并取消运动。不要把这几行 CSS 当成完整的无障碍验收。

## 4. 后台新标签：先确认能力归哪一层

我说希望外链打开以后继续留在原页，助手最初准备做页内预览。这是两个完全不同的产品行为：一个仍在当前文档内显示内容，一个需要浏览器创建新的浏览上下文。

进一步验证发现，普通 HTML 调用 `window.open()` 后再请求原窗口 `focus()`，不能可靠保证原页留在前台。`target="_blank"` 也只表达打开新上下文，不承诺它一定处于后台。MDN 的[`window.open()`](https://developer.mozilla.org/en-US/docs/Web/API/Window/open) 说明了用户设置、原生打开方式及脚本打开的限制。 <!-- check:ok -->

因此先拆成三层：

| 层次 | 可以考虑的控制 |
|---|---|
| 页面 | 提供真实链接、说明是否打开新页，保存本页阅读状态 |
| 浏览器原生操作 | 按平台习惯用修饰键或鼠标操作选择打开方式 |
| 浏览器扩展 | 在获得权限后使用标签管理能力，另行安装与维护 |

当时准备过最小扩展，并在隔离浏览器中验证了后台创建标签。最后我选择不启用，继续使用原生操作。隔离验证成功与日常浏览器已经安装是不同状态，记录时必须分开。

正文可以提供真实 `<a href>`，保留复制链接、右键和修饰键打开能力。若特定场景决定在新页打开，可用明确说明，不必把链接改成只有脚本认识的空地址。

## 5. 焦点测试：先排除工具改变了现象

第一次探测，父页和新标签都说自己有焦点。光看两个真值，根本分不出读者眼前是哪一页。自动化工具的焦点仿真干扰了观察。

后来改用独立启动、带界面的 Chrome，关闭焦点仿真。先普通单击，前台切到新标签。再按住 Meta 单击，原页保住了焦点和滚动位置。这组结果只对应当时的浏览器与操作方式。

下面的脚本复现这组对照。页面里放一个带 `target="_blank"` 的链接，Chrome 用独立的临时配置启动：

```js
// 演示：独立启动的有界面 Chrome，关掉焦点仿真，对照普通单击和 Meta+单击后谁在前台
// 先启动：<Chrome 可执行文件> --remote-debugging-port=9347 --user-data-dir=<临时目录>
const { chromium } = require('playwright')

async function probe(modifiers) {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9347')
  const context = browser.contexts()[0]
  const page = await context.newPage()
  const noEmu = async (p) =>
    (await context.newCDPSession(p)).send('Emulation.setFocusEmulationEnabled', { enabled: false })
  await page.goto(process.env.PAGE_URL)            // 页面里有 <a id="ext" target="_blank">
  await noEmu(page)
  await page.bringToFront()
  await page.evaluate(() => scrollTo(0, 1200))

  const opened = context.waitForEvent('page')
  await page.click('#ext', { modifiers })          // 真实输入，不是合成事件
  const child = await opened
  await noEmu(child)
  await page.waitForTimeout(500)

  const parent = await page.evaluate(() => [document.hasFocus(), scrollY])
  const kid = await child.evaluate(() => document.hasFocus())
  console.log(modifiers[0] ?? '普通单击', { parent, kid })
  await child.close(); await page.close()
}

;(async () => {
  await probe([])          // 对照：新标签到前台，父页应失焦
  await probe(['Meta'])    // macOS：Meta+单击，父页应保留焦点和滚动位置
})()
```

我在 macOS 上重跑了一遍（实测）：普通单击后父页 `hasFocus()` 为 false、子页为 true；Meta+单击后父页为 true、子页为 false，父页滚动位置不变。

这里的有效范围是当时的 macOS Chrome。其他平台的 Ctrl、鼠标中键或浏览器偏好，需要各自验证。通过脚本构造一个带修饰键字段的事件，也不能直接当成真实输入的等价证据。

这种检查方法比记住某个快捷键更通用：只要被测目标与浏览器窗口、焦点、剪贴板或权限有关，都应先确认测试工具有没有接管或模拟同一件事。

## 6. 导航验收清单：沿完整路径观察

我会用下面的矩阵核长报告导航。数字目标由具体页面确定，保留相同条件下的改前、改后对照：

| 场景 | 至少观察什么 |
|---|---|
| 近距离跳转 | 到达位置、固定顶栏遮挡、是否有多余运动 |
| 跨多屏远跳 | 总耗时、可见位移、淡化后是否清楚定位 |
| 页面返回按钮 | 原阅读位置、折叠状态、返回控件的生命周期 |
| 浏览器前进后退 | 历史位置正确，快速连续操作不被旧回调覆盖 |
| 用户中断 | 滚轮、触摸、新导航能停止旧过渡，无残留遮罩 |
| 减少动态效果 | 直接定位或合适替代，页面与脚本都生效 |
| 外链 | 当前页位置、子页创建、实际前台状态分别记录 |
| 无脚本或加载失败 | 原生链接仍有合理行为，关键内容可访问 |

自动化适合量位置和耗时，目视适合判断过渡是否突兀；二者要针对同一最终页面。不能用脚本配置里的时长，冒充浏览器实际完成时间。

我还会把视觉到达与键盘阅读分开记录：只看到章节出现在视口里，尚未说明接下来的键盘操作会从哪里继续。是否移动焦点、返回后怎样承接，应该按导航方式确定，并用相应输入验证。这次保存的时长与位移结果，不能替代对所有辅助技术的兼容检查。

## 收尾

最能说明问题的一次走查，可以从正文里的半句话开始。记住它，折叠上一章，跳到文末，再点返回。先别看滚动坐标，看看能不能接着读那半句。

然后从这里打开一份资料。新标签出现是一个结果，报告还在不在前台是另一个。把两项分开记，才能知道下一步该改页面，还是向读者说明浏览器原生的打开方式。
