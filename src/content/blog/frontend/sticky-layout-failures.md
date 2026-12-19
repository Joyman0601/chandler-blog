---
# import-articles-sha256: 87bbfca80c642bb5698ca6d513251110fc66d2f5c47a6cea85657d61b34bfbe5
# Imported by scripts/import-articles.mjs from posts/frontend/sticky-layout-failures.md
# Source date: 2026-10-05
title: "筛选结果只剩一条，为什么吸顶搜索框也消失了"
description: "模型列表的 sticky 在独立样稿里正常，放进站点却五次出问题。沿着顶栏、包装层、底部留白和滚动锚定排查，再用两个窗口高度量位置、查遮挡。"
pubDate: 2026-10-05
tags: ["前端","CSS","Playwright","验收","React"]
series: frontend
seriesLabel: "前端实践"
---

> 一句话总结：先量固定顶栏、吸顶元素和包含块的位置。输入时突然失焦，就对照结果变化前后的页面高度、可滚动距离和焦点。

## 0. 搜索框把自己筛没了

滚到模型列表深处，吸顶侧栏里有个搜索框。输入一个只剩一条结果的词，页面突然跳回上方，搜索框消失，后面敲的字也丢了。换个还能搜出十几条的词，一切正常。

我和 Claude Code（下文叫助手）做[筛选改版](/blog/frontend/facet-filter-redesign/)时，给桌面筛选栏、左侧栏和手机工具栏都用了 `sticky`。独立 HTML 样稿里三处都能吸住，接进站点先后遇到五种问题。按眼前的现象，可以从这里查起。

1. 吸住了，但被盖住 → 查 `top` 有没有算站点的固定顶栏（情形 1）；
2. 根本没吸，跟着页面滚走 → 查直接父元素是不是只有自身高的包装层（情形 2）；
3. 平时正常，结果少、页面短时被顶上去 → 查父容器的 `padding-bottom`，或者页脚进了视野（情形 3、5）；
4. 窗口一矮就压住别的内容 → 查哪里用了 sticky bottom 当浮层（情形 4）；
5. 输入时控件消失、页面跳回页头 → 看 `scrollHeight` 变没变（情形 5）。

定位时先找两个边界。吸到哪里，要看最近的滚动容器和 `top` 等偏移。还能跟着滚多远，受包含块限制。下面这些布局里，直接父元素常常就是那个限制范围的盒子，换一层包装就会改变结果。

## 1. 被固定顶栏盖住：top 不能写 0

**现象**：样稿里筛选栏 `top: 0`，吸顶位置正好。放进站点以后，吸住的那一条整条藏在顶栏下面。

**根因**：站点的顶栏（公告条加导航）是 `position: fixed`，一共 112px。样稿没有站点外壳，`top: 0` 就是视口顶；站点里视口顶被顶栏占着。顶栏的高度写在布局常量里，页面上看不出来。

**修复**：`top` 取站点的高度常量，不写 0，也不写手算的魔法数。站里已经有吸顶组件的，照它的写法来。样稿里也把固定顶栏做进去，否则样稿上验过的东西换个环境就不成立。

```css
:root { --chrome-h: 112px; }            /* 公告条 + 导航，和站点布局常量同源 */
.filter-bar { position: sticky; top: var(--chrome-h); }
```

改对以后又暴露了第二个问题：占比。手机上「顶栏 + 吸顶栏」已经占了首屏约 26%，评审时想再加一行常驻搜索，按高度估算会到 31%。最后的规则是：搜索要随时够得着，但不为它单独多占一行，桌面端把它放进本来就吸顶的那一行里。

**检查点**：方案对比时，桌面和手机各算一次「固定 + 吸顶」占首屏的比例，写进对比表。

## 2. 包装层只有自身高：永远吸不住

**现象**：手机工具栏在样式面板里 `position: sticky; top: 112px` 都在，没有任何报错，元素却跟着页面滚走了。滚过一屏去量，它的 `top` 是负数。样稿里能吸，抽成组件以后就不行。

**根因**：抽组件时外面多包了一层按断点显隐的 div（`lg:hidden` 这种），sticky 的直接父元素变成了这一层。它的高度只有工具栏自己那么高，活动范围等于零：父元素一滚出视口，工具栏就跟着走了。

```tsx
// ✗ 包装层成了直接父元素，高度 = 工具栏自身
<div className="lg:hidden">
  <div className="sticky" style={{ top: CHROME_H }}>…</div>
</div>
```

**修复**：包装层改成 `display: contents`，它自己不生成盒子，工具栏的直接父元素变回内容列。Tailwind 里小屏 `contents`、大屏 `hidden`：

```tsx
// ✓ 小屏 display: contents，大屏 display: none
<div className="contents lg:hidden">
  <div className="sticky" style={{ top: CHROME_H }}>…</div>
</div>
```

也可以干脆不要包装层，把显隐的类直接加在 sticky 元素上。

**检查点**：看 sticky 元素的直接父元素，是不是你打算当活动范围的那个容器。

## 3. 父容器的 padding-bottom 把侧栏顶上去

结果很多时，侧栏在顶栏下面停得好好的。搜到只剩两三行，滚到底，侧栏标题却往上钻了几十像素。即使侧栏比视口矮，也可能先碰到另一个边界。

这页的侧栏和结果列共用一个 flex 容器，底部留了 96px 的 padding。滚到底时，父容器的内容区已经结束，后面那 96px 只剩留白，侧栏只能跟着内容区的底边一起上移。

**修复**：底部留白挪到结果列（侧栏的兄弟）上，父容器不留底部 padding：

```css
.layout  { display: flex; align-items: flex-start; }        /* 不在这里留底部 padding */
.side    { position: sticky; top: calc(var(--chrome-h) + 16px); }
.content { flex: 1; min-width: 0; padding-bottom: 96px; }   /* ← 留白放在内容列 */
```

`align-items: flex-start` 也要有：flex 子项默认会被拉伸到和父容器一样高，侧栏一旦和父容器等高，就没有可以滑动的空间了。

**检查点**：造一个「结果很少、滚到页面最底」的状态，量侧栏的 `getBoundingClientRect().top`，应该等于设定的 `top`。

## 4. sticky bottom 在矮窗口盖住列表

**现象**：侧栏里能力列表在上、提供商列表在下。为了让提供商「不用滚就看得到」，助手把提供商那一行用 `sticky; bottom: 0` 钉在侧栏底边。在 1440×900 下截图和断言全部通过。我反馈「提供商那一行卡住不动」，助手换到 1440×760 复现：钉住的那一行压在能力列表上，盖住了第 2 项以后的标签和「展开全部」按钮，滚动列表时它卡着不动（实测）。

**根因**：sticky 元素在正常流里仍然保留原位的空间，不占位的是 fixed 和 absolute。窗口矮的时候，这一行的自然位置落在可见区域以下。sticky 把它推到 `bottom: 0`，它在视觉上就叠到了能力列表上，列表从它身后滚过。空间够的时候，自然位置本来就在可见区域内，它停在原处，看起来和普通元素一样。所以 900 高下看不出它会叠住别人。助手的断言只量了目标（它可见、可点），没量副作用（它盖住了别人）。

**修复**：取消钉住，提供商排在能力区之后，跟着侧栏一起滚。想让它默认可见，就把上面的内容做短（折叠、默认只露前几项），而不是让它浮在上面。

代价是提供商不再一直可见。这个代价写进了交付说明，后来另做了几版页头，把「第一眼能看到提供商」作为一条要求，并且给每一版算出「提供商进首屏所需的最小窗口高度」。

**检查点**：自己加的、需求里没有的「增强」（比如钉住），交付时单独列出来，写明它在什么条件下会变差。

## 5. 结果变少、吸顶解除：输入框在输入中消失

先把搜索框消失前后的动作连起来。页头滚出视口，搜索框才显示。输入后结果变少，如果原来的滚动位置超过新页面的最大值，浏览器就会把位置调回来。页头一露出来，侧栏解除吸顶，输入框隐藏、失焦。

在样稿里补了最小高度，到了真实页面又多出两个变量。

- **滚动锚定**：Chrome 在内容变化时会按某个锚点元素调整滚动位置，结果变少时它把页面滚回了页头附近。这时页面并没有变短，`scrollHeight` 没变。
- **页脚**：真实页面底部有页脚，滚到页脚时吸顶必然被顶走，「内容列最小高度」救不回来。

排查时同时记 `scrollHeight`、`clientHeight` 和 `scrollTop`。先算新的最大滚动距离，看看原位置是否已经超出。若高度没变、位置却变了，再临时关掉结果列的滚动锚定做对照。单看高度不变，还不能认定是锚定造成的。

**修复**：分四件事。

```css
/* 1. 内容列最小高度 = 视口高 - 吸顶位置，多 1px 防取整 */
/* 2. 关掉结果列的滚动锚定 */
.main { min-height: calc(100vh - var(--dock-top) + 1px); overflow-anchor: none; }

/* 4. 控件位置一直留着，出现时只改可见性，下方区块不跳 */
.side .search        { visibility: hidden; opacity: 0; }
.side.docked .search { visibility: visible; opacity: 1; }
```

第 3 件是有页脚时的兜底：搜索框聚焦时，把结果列的高度锁成当时的值，失焦再放开。

```tsx
function SidebarSearch({ resultsRef }: { resultsRef: React.RefObject<HTMLElement> }) {
  const lock = () => {
    const el = resultsRef.current
    if (el) el.style.minHeight = `${el.getBoundingClientRect().height}px` // 锁住当前高度
  }
  const unlock = () => {
    if (resultsRef.current) resultsRef.current.style.minHeight = ''
  }
  return <input type="search" onFocus={lock} onBlur={unlock} />
}
```

**检查点**：控件出现前后，量它下方第一个区块的位置，两次应该相同；在搜索框里输入到只剩 1 个结果，断言控件、焦点、吸顶都还在。

## 6. 验收方法：用脚本量，不看样式面板

五种情形里，样式面板都显示 `position: sticky` 和正确的 `top`，没有一种能靠看样式发现。验收后来固定成四条：

1. **量 rect，不看样式**：滚过一屏后，断言 sticky 元素的 `getBoundingClientRect().top` 等于设定值。
2. **至少两个视口高度**：设计用的那个，和一个明显更矮的。「首屏放得下」「某入口一直可见」这类结论，在矮视口下最容易翻车。
3. **断言不重叠**：用 sticky 或 fixed 让东西「一直可见」时，同时断言它不和相邻内容重叠，重叠数期望是 0。
4. **跑极端状态**：结果只剩 1 个、滚到页面最底、在依赖滚动才显示的输入框里输入。

写成 Playwright 用例大概是这样：

```ts
// sticky.spec.ts：两个视口高度 × 吸顶位置 + 不重叠
import { test, expect, type Page } from '@playwright/test'

const CHROME_H = 112
const LIST_PATH = '/catalog' // 列表页的路径

async function overlapCount(page: Page, pinned: string, list: string) {
  return page.evaluate(([p, l]) => {
    const a = document.querySelector(p)!.getBoundingClientRect()
    return [...document.querySelector(l)!.children].filter((e) => {
      const b = e.getBoundingClientRect()
      return b.bottom > a.top + 1 && b.top < a.bottom - 1 // 允许 1px 取整误差
    }).length
  }, [pinned, list])
}

for (const height of [900, 760]) {
  test(`1440×${height} 侧栏吸顶且不遮挡`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height })
    await page.goto(LIST_PATH)
    await page.mouse.wheel(0, 1200)
    await page.waitForTimeout(200)

    const top = await page.locator('.side').evaluate((el) => el.getBoundingClientRect().top)
    expect(Math.round(top)).toBe(CHROME_H + 16)
    expect(await overlapCount(page, '.side .providers', '.side .capabilities')).toBe(0)
  })
}

test('输入到只剩 1 个结果，搜索框和焦点都还在', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 760 })
  await page.goto(LIST_PATH)
  await page.mouse.wheel(0, 3000)
  const box = page.locator('.side .search input')
  await box.click()
  await box.pressSequentially('一个只剩一个结果的词')
  await expect(box).toBeVisible()
  await expect(box).toBeFocused()
})
```

还有一条容易省掉：**新断言先在修复之前的版本上跑一次，确认它会红**。第 4 种情形里，「提供商不压在能力列表上」这条断言在修复前的版本上是失败的，修复后整套自检全部通过（实测）。如果它在修复前也是绿的，说明它量的根本不是这个问题。

最后，样稿上验过的结论，搬进真实页面后要再跑一遍。第 5 种情形里的滚动锚定和页脚，样稿里都不存在。

## 收尾

复测这页，最有用的一步是把那个只剩一条结果的词再多打一个字。结果数变了，搜索框还在视口里吗？光标还在输入框里吗？多打的字进去了没有？

再把窗口拉矮，滚到页脚，量一次列表和侧栏有没有重叠。这些动作都能在样式面板明明写着 `sticky` 的时候，把问题重新带出来。
