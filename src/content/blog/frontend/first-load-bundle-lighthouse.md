---
# import-articles-sha256: 71a3462938c94c9f6dfbe931f4a1b41ab158e379b365fbd6e5b71a4569be902b
# Imported by scripts/import-articles.mjs from posts/frontend/first-load-bundle-lighthouse.md
# Source date: 2026-09-29
title: "Lighthouse 慢了 150ms，差在这 404 B 吗"
description: "拆出共享估算器后，首屏 JS 从 275 kB 降到 223 kB，同类页面的性能分却反复差一两分。HTML 多出的 404 B，能解释模拟网络里那一轮 150 ms 的等待吗？"
pubDate: 2026-09-29
tags: ["前端","性能","Lighthouse","Next.js","开发环境"]
series: frontend
seriesLabel: "前端实践"
---

> 一句话总结：先查首屏加载了哪些共享模块，再对照文档传输量和长任务起点。这次多出的 150ms 和 Lighthouse 的模拟参数有关。

## 0. 只差一两分，值得继续查吗

一个图像模型页迁移完，移动端 Lighthouse 要跑 3 次取中位数，性能分至少 90，还要和一个已上线的同类页面交替对照。两个页面结构相近，首屏 JS 传输量看着也差不多。偏偏迁移页每一轮都低一两分，最多差 3 分。

起初我把它当成波动。轮次增加，落后的方向一直没变。翻到具体请求，发现价格区用的一小块估算器把几十个模型的注册表和多种语言的文案都带进了首屏。

再把两页的绘制时间排在一起，还有一处很整齐的差值，约 150ms。要解释它，得从压缩后的 HTML 大小算起。

## 1. 共享估算器：为了「同数」，带进了全量数据

**现象**：低分的页面 TBT（总阻塞时间）比对照页多了约 60ms。`mainthread-work-breakdown` 里脚本执行时间明显更长，注水（hydration）阶段多出一段长任务。对比两边的 chunk，多出来的那个只出现在几个复用了同一个估算器的页面上。

**根因**：价格区要和站点的价格总览页永远显示同一个数，最直接的办法是复用总览页的估算器组件。这个组件在模块顶层从一个覆盖几十个模型的注册表里取自己的配置，调用方又从总览页的多语言文案里取文案。注册表和文案都是大对象字面量，tree-shaking 摇不掉，整个进了首屏包，注水时还要全部执行一遍。

传输量差得不多，是因为这类数据压缩率很高；但执行时间不看压缩后的体积，这就是 TBT 能差出 60ms 的原因。

**修复**：把用到估算器的那一小块拆成单独的客户端文件，大注册表和文案只在这个文件里 import，调用方改成按需加载。

```tsx
// PricingSection.tsx：调用方不再静态引入估算器
'use client' // ← 前提：ssr: false 只能写在 Client Component 里

import dynamic from 'next/dynamic'

const SharedEstimator = dynamic(() => import('./SharedEstimator.client'), {
  ssr: false, // ← 关键：只在客户端加载，不进首屏包
  loading: () => <div className="h-[420px] md:h-[360px] lg:h-[320px]" aria-hidden />, // 按实测高度占位
})

export function PricingSection() {
  return (
    <section id="pricing">
      {/* 首屏需要的静态内容照常渲染 */}
      <SharedEstimator />
    </section>
  )
}
```

几个细节：

- **调用方要是 Client Component**。官方文档写明，`ssr: false` 只能在 Client Component 里用；Next.js 15 起，在 Server Component 里这样写会直接报错（文档）。调用方本来是服务端组件的，就把这一小段包进一个带 `'use client'` 的文件。
- **为什么要 `ssr: false`**。当时的分析结论是：App Router 下默认的 `ssr: true` 仍会在 HTML 里预载这个 chunk，只有关掉服务端渲染才能真正移出首屏。这一条没有单独做对照实验验证，是读文档和产物得出的。
- **占位高度要实测**。各个断点都量一遍估算器加载后的真实高度，`loading` 占位设成同样的高度，否则加载完成时页面会跳，CLS（累计布局偏移）变差。改完 CLS 是 0（实测）。
- **测试要改成异步等待**。组件变成异步挂载以后，原来的 `getBy…` 会在它出现之前就找，要改成 `await findBy…`。

最后加一条守卫，防止以后有人又把它改回静态引入。断言打在「模块有没有被执行」这个行为上，而不是去 grep 源码：

```ts
// PricingSection.guard.test.ts：渲染调用方时，大注册表模块不应该被执行
const mockEvaluated: string[] = [] // jest.mock 工厂只能引用 mock 开头的变量
jest.mock('@/data/modelRegistry', () => { mockEvaluated.push('registry'); return { registry: {} } })
jest.mock('@/messages/pricingOverview', () => { mockEvaluated.push('copy'); return { copy: {} } })

test('价格区首屏不加载全量注册表和多语言文案', async () => {
  const { PricingSection } = await import('./PricingSection')
  expect(PricingSection).toBeDefined()
  expect(mockEvaluated).toEqual([]) // 静态引入时这里会是 ['registry', 'copy']
})
```

**结果**（实测，同一轮）：

| 指标 | 改前 | 改后 | 同类对照页 |
|---|---|---|---|
| 首屏 JS | 275 kB | 223 kB | — |
| Lighthouse 性能分 | 82 | 89 | 85 |
| TBT | 82ms | 26ms | — |
| CLS | — | 0 | — |

这一轮首屏 JS 少了 52 kB，总阻塞时间（TBT）从 82ms 降到 26ms，性能分到了 89。已经高过这轮的对照页，离验收线还差 1 分。代价也写进了交付说明，服务端输出的 HTML 里不再有这个交互组件。如果要让其他页面一起受益，还可以按模型拆注册表、按语言拆文案，这次没动共享代码。

## 2. HTML 多了 404 B：Lantern 的 RTT 阶梯

回到改前的报告。低分页的 FCP（首次内容绘制）、速度指数和文档解析任务的起点，都比对照页晚约 150ms，偏偏两边的 `render-blocking` 审计完全一样。

**根因**：Lighthouse 默认的移动端节流不是真的限速，而是模拟出来的。它的模拟器叫 Lantern，参数是 RTT 150ms、吞吐 1638.4 Kbps，按 TCP 慢启动一轮一轮估算下载时间。按 Lighthouse 13 源码里的参数复算：初始拥塞窗口 10 段，之后每轮翻倍，上限 21 段，每段 1460 B。

```text
10 + 20 + 21 = 51 段
51 × 1460 B = 74,460 B（一个轮次边界）
```

在这组模拟参数下，前三轮合计能传 74,460 B。压缩后的 HTML 如果还差几个字节，就得等下一轮。文档解析晚开始，依赖它的资源发现和后续绘制也可能跟着推迟。

那个页面正好踩在这里（实测）：

- 文档 74,864 B，超出边界 404 B，FCP 1.96s；同类页面 1.81s。
- 估算器改成仅客户端加载以后，它不再出现在 HTML 里，文档降到 73,746 B，FCP 回到 1.51s。这一轮里还有 JS 减少的影响，不全是 RTT 的功劳。

查这个问题，看 Lighthouse 报告 JSON 里的两个字段就够了：

```bash
# 文档的传输大小，以及第一个长任务（文档解析）的开始时间
node -e '
const r = require(require("path").resolve(process.argv[1]));
const doc = r.audits["network-requests"].details.items.find((i) => i.resourceType === "Document");
const first = r.audits["long-tasks"].details.items[0];
console.log("document transferSize:", doc.transferSize, doc.transferSize > 74460 ? "← 跨过阈值" : "");
console.log("first long task start:", first && first.startTime);
' ./lh-run-1.json
```

如果一份文档刚好在边界上方，另一份在下方，再看长任务是不是也差了约 150ms。还要回到时间线确认两边比的是同一类任务，列表里的第一项未必总是文档解析。

74,460 B 是按上面的 Lantern 参数算出来的。改网络参数、换桌面预设或用 `--throttling-method=devtools`，都要重新判断这个边界是否存在。仅凭模拟分数，推不出真实读者多下 404 B 就会多等 150ms。

## 3. 跑 Lighthouse 的几条规矩

单次 Lighthouse 分数的波动比预想的大。一次验收里，同一个页面 5 次的分数是 96、94、93、87、87，中位数 93；对照页是 90、93、94、90、91，中位数 91（实测）。只跑一次，两个页面谁高谁低完全可能反过来。

后来固定的做法：

1. **至少 3 次取中位数**，3 次不稳就加到 5 次。
2. **服务启动后先预热一次，不计分**。第一次是冷启动，分数会低几分：有一次冷启动跑出 88，预热后是 91。
3. **两个页面交替跑**，不要先跑完 A 的 5 次再跑 B。机器状态随时间变化，交替跑能让两边吃到同样的干扰。
4. **`NO_NAVSTART` 就重跑**。Lighthouse 偶尔报这个错，是录制失败，和页面无关。自动重跑一次，并让两页的有效次数一致。

写成脚本大概是这样：

```bash
#!/usr/bin/env bash
# lh-compare.sh：两页交替跑，各预热一次，各取 5 次有效结果
set -u
A="$1"; B="$2"; N=5
run() { npx lighthouse "$1" --port=9222 --only-categories=performance \
          --output=json --output-path="$2" --quiet; }

run "$A" /dev/null; run "$B" /dev/null          # 预热，不计分
for i in $(seq 1 "$N"); do
  for page in A B; do
    url="${!page}"; out="lh-${page}-${i}.json"
    until run "$url" "$out" && ! grep -q NO_NAVSTART "$out"; do
      echo "重跑 $page #$i"
    done
  done
done
for page in A B; do
  printf '%s: ' "$page"
  for f in lh-"$page"-*.json; do node -p "Math.round(require('./$f').categories.performance.score*100)"; done \
    | sort -n | tr '\n' ' '; echo
done
```

`--port=9222` 是因为要自己启动 Chrome，再让 Lighthouse 连上去，原因在下一节。

## 4. 本地生产构建，会打到正式的第三方

Lighthouse 要在生产构建上跑才有意义，于是在本地做了一次生产构建。构建日志里写着：同时加载了本地环境文件和生产环境文件。

**第一层问题：环境文件是合并的**。本地文件只覆盖同名键，本地没有的键（统计 ID、客服插件的地址和 token）取的是生产值。也就是说，本地跑的每一次 Lighthouse，页面都会加载正式的统计脚本和客服插件。

先用 Lighthouse 的 `--blocked-url-patterns` 拦了统计和客服的域名，统计请求确实变成了 0。但控制台出现了一条 frame-ancestors 的报错，指向客服的域名。翻网络记录，每次运行都有一次对正式客服 `/widget` 的 Document 请求，返回 200。18 次运行就是 18 次请求（实测）。

**第二层问题：URL 拦截管不到跨进程的 iframe**。`--blocked-url-patterns` 作用在主页面上，客服插件的 iframe 是跨进程的独立目标，拦截规则没有带到它身上。客服系统加载 widget 时可能会创建匿名访客，测试流量就进了正式的客服后台。漏出去的那几轮结果删掉了，换了拦截方式重跑，影响（哪个系统、多少次、什么时间）如实写进了给验收人的说明。

**修复**：自己启动 Chrome，给它单独配一个 PAC（代理自动配置）文件，把要拦的域名指向一个不存在的代理，再让 Lighthouse 连上这个 Chrome。PAC 对所有进程都生效，包括跨进程的 iframe（实测）。

```js
// block.pac：要拦的宿主域名指向不存在的代理；不写「; DIRECT」就不会回退
function FindProxyForURL(url, host) {
  if (host === 'localhost' || host === '127.0.0.1') return 'DIRECT'
  if (dnsDomainIs(host, 'analytics.example.com') ||
      dnsDomainIs(host, 'chat-widget.example.com') ||
      dnsDomainIs(host, 'chat-sdk.example.com')) return 'PROXY 127.0.0.1:9'
  return 'DIRECT' // 本机有系统代理时换成它，保持测量条件不变
}
```

```bash
PAC=$(base64 < block.pac | tr -d '\n')
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless=new --remote-debugging-port=9222 --user-data-dir="$(mktemp -d)" \
  --proxy-pac-url="data:application/x-ns-proxy-autoconfig;base64,${PAC}" &
npx lighthouse http://localhost:3000/<页面> --port=9222 --output=json --output-path=lh-1.json
```

中间试过两条不通的路：

- **`--host-resolver-rules` 做 DNS 层拦截**。本机开着系统 HTTP 代理时，Chrome 把域名交给代理去解析，这条规则被绕过了：映射成 `~NOTFOUND` 以后，请求照样返回 200（实测）。hosts 文件推断同理，没测。先用 `scutil --proxy`（macOS）看有没有系统代理。
- **按文件名拦**。在 Playwright 里一开始用文件名的正则拦，只拦到了同源的客服 SDK 文件；SDK 随后对客服宿主域发的 `/widget` 请求没被拦。拦截表要列宿主域名：统计域、客服宿主域、SDK 所在域各一条。

Playwright 那边简单一些：在 context 上注册的 `route` 对 iframe 同样生效。拦完还要用监听器核实，不能只看控制台：

```ts
// 按宿主域名拦截，并核实拦截确实生效
const BLOCKED = new Set(['analytics.example.com', 'chat-widget.example.com', 'chat-sdk.example.com'])
await context.route((url) => BLOCKED.has(url.hostname), (route) => route.abort())

const leaks: string[] = []
page.on('requestfailed', (r) => console.log('已拦截', new URL(r.url()).hostname))
page.on('response', (r) => { if (BLOCKED.has(new URL(r.url()).hostname)) leaks.push(r.url()) })
// …跑完第一个页面就检查一次
if (leaks.length) throw new Error(`第三方请求漏出：${leaks.length} 次`)
```

核对泄漏也要按宿主域名比对。用 URL 子串（「包含 chat」）会把同源的 `localhost/…chat-sdk.js` 误报成泄漏。

还有三个小坑：

- 用 Playwright 的 `connectOverCDP` 连上自起的 Chrome 验证 PAC 时，结束不要调 `browser.close()`。对通过 CDP（Chrome DevTools Protocol）连上的浏览器，它会把那个 Chrome 关掉，后面 `lighthouse --port` 就一直等端口。
- **每跑完一次就检查**报告的 `network-requests` 里有没有被拦域名（状态码在 1–599 之间就算漏了），一旦发现立即中止，不要等全部跑完。
- 只做验收时，直接调底层命令（`next build`、`next start -p <端口>`）。仓库的构建脚本可能有 `pre` 钩子改写受跟踪的文件，`start` 脚本可能写死了别人正在用的端口。

## 5. 本地命令的假结果：先怀疑工具环境

跑性能验收的那几天，本地命令给过好几次「看起来正常」的假结果。共同点是：命令没真正执行，但输出看起来像成功。

**新 worktree 里 `npx tsc` 报「0 错误」**。git worktree 是干净检出，不带 `node_modules`。`npx tsc` 在本地找不到 TypeScript 的 `tsc`，就去 npm 上装了一个同名的占位包来跑。它的 stderr 是一句 "This is not the tsc command you are looking for"，退出码 1。当时的命令是 `npx tsc --noEmit | grep <文件>`，管道只看 stdout，过滤后什么都不剩。「没有输出」在类型检查里正是成功信号（实测）。

**macOS 没有 `timeout`**。`timeout 600 npx tsc …` 在 macOS 上退出码 127（命令不存在），同样被当成「跑过了」。

**`pnpm install` 退出码 1，但依赖其实装好了**。新版 pnpm 遇到带构建脚本、又没有声明是否允许运行的依赖，会报 `ERR_PNPM_IGNORED_BUILDS` 并以 1 退出，顺手生成一个未跟踪的 `pnpm-workspace.yaml` 模板。依赖其实已经装到磁盘上了。`pnpm exec next dev` 也会先做这道检查，直接退出，端口一直不通。

**dev server 和 build 共写 `.next`**。包体检查报「构建产物缺少某条路由」，和改动毫无关系；停掉同一目录的 dev server 以后就没了。

现在的固定写法：

```bash
ls node_modules/.bin/tsc || pnpm install --frozen-lockfile   # 判依赖看 .bin，不看退出码
./node_modules/.bin/tsc --noEmit -p tsconfig.json; echo "exit=$?"   # 不用 npx，带上退出码
git status --short                                            # 看有没有工具生成的未跟踪文件
lsof -i :3000 || ./node_modules/.bin/next build               # 构建前确认 dev server 已停
```

给子任务派活时，命令路径也写死成 `./node_modules/.bin/…`，并要求汇报「0 错误」时附上命令和退出码。

## 收尾

再遇到一两分的差距，我会先把两份报告的 `network-requests` 和 `long-tasks` 并排放好。先问多加载了什么，再问解析从什么时候开始。一个问题能追到共享组件的导入，另一个可能得去读模拟器参数。

这次移走估算器，JS 和 HTML 一起变小了。可以报告两次测量的差值，要单独算出那 404 B 值几分，还缺一轮只改 HTML 大小的对照。
