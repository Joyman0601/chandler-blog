---
# import-articles-sha256: d7cb777b326375517b6b0f901deacf69346d5d0e0aa09db23cd32dd88332052f
# Imported by scripts/import-articles.mjs from posts/testing/guard-tests-three-rules.md
# Source date: 2026-10-09
title: "把 bug 放回去，这条守卫测试还会通过吗"
description: "折扣徽标还在，断言却找不到它，回到改动前的代码才发现没选中的标签页和两个不同的减号。再用共享格式化函数、过期夹具和失败集合，检验一条测试到底能拦住什么。"
pubDate: 2026-10-09
tags: ["守卫测试","测试设计","TypeScript","Go","Code Review"]
series: testing
seriesLabel: "测试与验收"
---

> 一句话总结：拿旧代码试新测试，先看目标断言能不能抓住原来的错。期望值从改动之外取，动了共享函数还要逐个比对调用方。

## 0. 徽标还在，测试却说找不到

价格表改版，实时价更低时要去掉划线的官方价和折扣徽标。助手写的测试渲染价格表，断言找不到划线价，也找不到 `-\d+%`。新代码上通过了。复核时把三份源文件换回改动前的版本，还是通过。

我这个月带着 Claude Code 修了不少 bug，几乎每次都留一条守卫测试，盼着以后有人改回旧行为，它能拦住。可这一次，旧行为就在眼前，测试怎么一点反应都没有？

## 1. 第一关，把新测试放到旧代码上

### 正则里的减号和徽标上的不一样

旧版确实会显示划线价和 `−N%`。用例同时漏了两件事。

1. 价格表组件默认停在另一个分类的标签页上，目标那一行根本没渲染。「找不到划线价」当然成立。
2. 徽标里的减号是 U+2212（`−`），断言的正则写的是 ASCII 连字符 `-`。就算那一行渲染出来，也匹配不上。

我得先知道测试正在看哪一行，才能相信它说那里少了什么。修复后的用例先切标签页，找到目标行后只查这一行，折扣正则同时匹配两种减号。

```tsx
it('实时价更低时不显示划线价和折扣徽标', async () => {
  render(<PriceTable prices={livePrices} />)
  await user.click(screen.getByRole('tab', { name: 'Image' }))   // ← 先切到目标标签
  const row = screen.getByRole('row', { name: /Model X/ })         // ← 正向对照：目标行在页面上
  expect(row.querySelector('del')).toBeNull()                      // 不出现划线价
  expect(row.textContent).not.toMatch(/[−-]\d+%/)                  // ← 同形字符都收进来
})
```

修完再放到改动前的代码上跑，这组 7 条全红，才算过了第一关。

### 怎么在改动前的代码上跑

保留当前工作区，在新目录检出改动前的版本。下面的脚本假设两边依赖兼容、这个测试文件是新增的。先确认共同祖先就是待测修复之前的版本。

```bash
set -eu
base=$(git merge-base origin/main HEAD)
scratch=$(mktemp -d)
wt="$scratch/baseline"
git worktree add --detach "$wt" "$base"
printf '本轮基线目录：%s\n' "$wt"
testfile=src/__tests__/priceTable.guard.test.tsx
test ! -e "$wt/$testfile"
mkdir -p "$wt/src/__tests__"
ln -s "$PWD/node_modules" "$wt/node_modules"
cp "$testfile" "$wt/$testfile"
(cd "$wt" && ./node_modules/.bin/jest --runTestsByPath "$testfile")
# 保留这个临时检出查看失败行，确认只含本轮文件后再清理
```

用 `./node_modules/.bin/jest` 而不是 `npx`：新检出里如果没有依赖，`npx` 可能去拉一个同名占位包，跑出一个看着正常的假结果。Go 项目不用另外检出，`go test -overlay` 能在编译时把改过的文件换回基线版本，第 4 节会讲。

### 红也要红在对的那一行

过了「改动前会红」也不一定守住了。有一次，表单里不支持某个选项的变体改成不列这个选项，助手加了一条「A 档选了它，切到 B 档不串过去」的用例。它在改动前的代码上确实是红的，但红在「按钮不存在」那一行：旧代码是把按钮置灰显示，不是不显示。

真正守串档的那句，断言的是「切到 B 档后 Auto 处于按下状态」，也就是回到了默认值：

```ts
expect(screen.getAllByRole('button', { name: 'Auto' }).some(isPressed)).toBe(true)
```

页面上另一行（纵横比）也有个同名的 Auto 按钮，默认就是按下的，所以这句在任何代码上都成立。复核子代理做了一个变异：故意让切档时把选项带过去，整份 41 条用例照样全过。

同一轮还有一条「不出现某句提示」的断言，能成立只是因为渲染那句话的上传组件在测试里被 mock 掉了，真实页面上照样有这句。

**修复**：用 `within(行容器)` 把断言限定在目标控件那一行；再补一条行为断言，检查生成的请求体里不带这个参数，然后套上同一个变异，确认它会红。

### 变异要只让被测那一条失效

用变异证明一条断言有效时，还要防一个坑。助手给 changelog 测试加了一条「正文里的生效日期等于常量」，为了证明它有效，把测试里的日期常量从 8 日改成 9 日，7 个语种全红，就当作证明了。

复核子代理指出：同一个常量还驱动着「front matter 日期等于常量」那条旧断言。只改常量，旧断言本来就会红，这次变异证明不了新断言有用。

正确的做法是只让被测断言读的那份输入失效：把其它断言共用的输入一起改到一致，只留正文日期不动；看失败位置，报错行号应当正好是新断言那一行。变异在临时检出里做，不动正在跑全量测试的工作区。

## 2. 第二关：断言打在行为和值上，不打在源码和格式上

### 按源码文本 grep 的断言两头不占

为了保证「站内链接不能丢」，早期写过一条在源码里 grep `href` 的测试。后来卡片改成从数据源派生链接，这条立刻变红，可链接一个都没丢。反过来，数据里的链接真丢了，它也抓不到。源码文本是实现细节，grep 测的是「代码长什么样」，不是「页面上有什么」。改成两条断言：数据源解析出的每个链接都存在，对应区块确实渲染了。

### 「不出现某种格式」会把实现往错的方向推

**现象**：一个新模型的倍率说明串里，一个三分之几的倍率被原样转成字符串，渲染成一长串循环小数（下面用自编的数说明：7/3 会渲染成 `2.3333333333333335`）。修法是改一个多个模型共享的格式化函数，加了一条守卫：「倍率串里不出现 4 位以上的小数」。

问题在于另一些模型的表值本来就是三四位的有限小数（形如 1.125、0.3125）。为了让守卫过，实现顺理成章地对一切做了 `toFixed(2)`。结果是旧模型页面上的倍率从 ×1.125 变成 ×1.13、从 ×0.3125 变成 ×0.31，不再等于实际乘的倍率。套件全绿。

**根因**：守卫断言的是一种格式性质，而不是「显示的值等于表里的值」。格式性质的守卫，会奖励任何满足格式的实现，包括错的那种。

**修复**：只处理真正的无限小数，其余原样输出；守卫改成「渲染串里的每个数，要么等于表值，要么是表值的分数写法」。

```ts
function formatFactor(v: number): string {
  if (Number.isInteger(v)) return String(v)
  const thirds = v * 3
  if (Math.abs(thirds - Math.round(thirds)) < 1e-9) return `${Math.round(thirds)}/3`
  return String(v)                      // 1.125 仍是 1.125；7/3 走上一行，得到 "7/3"
}

const toNumber = (s: string) => {
  const [a, b] = s.split('/')
  return b === undefined ? Number(a) : Number(a) / Number(b)
}

it.each(ALL_FACTORS)('%s 的显示值等于表值', (v) => {
  expect(toNumber(formatFactor(v))).toBeCloseTo(v, 9)   // ← 断言值，不断言格式
})
```

### 期望值不能从实现里抄

还有一种更隐蔽的空转：测试的期望值本身就是从被测实现里抄来的。一次复查旧页面的退役重定向时发现，旧页默认打开的是一个档位，退役映射却把它送到另一个档位。原有的测试把实现里那张错误的映射原样当作 expected，于是一直是绿的。

这条测试守住的是「实现等于实现」。修复时期望值改成从改动之外取：旧页面初始化时实际选中的档位、当初的退役公告。期望值从哪来，验收时同样要问，另一篇[当验收者而不是开发者](/blog/testing/acceptance-as-reviewer/)专门讲。

### 输入形状要取自被测的那个出口

一次给任务 worker 加错误策略，要验证「某个 403 从换渠道的出口返回时，不记入渠道健康」。这个用例在新版本通过、旧版本失败，输入还取自生产样本。

问题就出在样本。那些样本全是任务终态的文案，末尾附带状态码和错误码。审查时看本地栈日志，换渠道的出口收到的文案根本没有那段后缀。按这个形状输入，当时的策略匹配不上，退回按 HTTP 403 判致命，正常渠道也可能被禁用。

该不该继续这一单、该不该禁用整个渠道，得在对应出口分别验证。先去找这个出口的回调体或日志。没有样本，就让一条可控请求走完这段路，再拿它写用例。

同类的还有一条随交测试：它只配置了建任务的地址，没配查询地址，三个子用例因此失败；超时用例又被错误响应体提前判成 failed，根本没走到超时。这种情况要写成「测试夹具错误」，不能写成「业务修复无效」。后来另写了一条接线正确的测试，再拿旧的轮询器做负对照，才确认业务修复本身是有效的。

## 3. 第三关：改共享函数，比对全部调用方的前后输出

上面那个格式化函数，助手第一轮自审写的是「其它模型的显示不变」，只核了两个恰好是有限小数的值。下一轮两个子代理各自查了全部调用方，才发现 6 处调用里有 3 个模型的值被舍入了。

改共享函数的验证流程是固定的：

1. 列出全部调用方（grep 函数名，加上间接引用它的那一层）；
2. 对每个调用方，把改前、改后的输出各打一份；
3. diff 为空，或者每一条差异都解释得了，才算验证完。

「打一份输出」最省事的办法是写一个只负责导出的测试，放在仓库外，改前改后各跑一次：

```ts
// dump-factors.test.ts：只导出，不断言
import { writeFileSync } from 'node:fs'
import { formatFactor } from './format'
import { ALL_MODELS } from './catalog'

it('dump', () => {
  const out = Object.fromEntries(ALL_MODELS.map((m) => [m.id, m.factors.map(formatFactor)]))
  writeFileSync(process.env.DUMP_OUT!, JSON.stringify(out, null, 2))
})
```

```bash
DUMP_OUT=/tmp/before.json ./node_modules/.bin/jest --roots /tmp/checks ...   # 在基线检出里跑
DUMP_OUT=/tmp/after.json  ./node_modules/.bin/jest --roots /tmp/checks ...   # 在当前分支跑
diff /tmp/before.json /tmp/after.json
```

后来一次批量改多语言文案也用的这一招：导出全部文案字段，改前改后一比，147 个字段里只有 6 个变了，而且都是预期要改的那一种语言。这比「我只改了那几行」有说服力得多。

变异测试是同一思路的另一面。一次给错误分类加规则后，做了 19 个变异（逐条删规则、改匹配），新加的 4 个用例抓到 16 个；没抓到的 3 个是「只在代码默认规则里删」，因为代码里还有更宽泛的规则接住，属于预期。这 3 个由另一条测试抓到：它断言代码默认规则和交给运维的配置文件逐字一致。每个变异是谁抓的，都要能说出来。

## 4. 红了以后：先分清存量失败和自己引入的

守卫测试写对了，全量跑一遍还会冒出别的红。「这个失败跟我无关」是一个需要证据的结论。

最基本的证据是在不含自己改动的基线上复跑，按用例名做集合差，不看失败条数：条数相同也可能是一个修好、一个新坏。

基线放在单独的 worktree 里跑。示例把两份结果写进本轮新目录，先检查有没有套件被中断，再按相对路径加用例名求差集。

```bash
set -eu
out=$(mktemp -d)
base=$(git merge-base HEAD origin/main)
printf '本轮证据和基线：%s\n' "$out"
git worktree add --detach "$out/base" "$base"
(cd "$out/base" && pnpm install --frozen-lockfile)
run_jest_report() {
  local rc=0
  ./node_modules/.bin/jest --json --outputFile="$1" || rc=$?
  printf '%s rc=%s\n' "$1" "$rc"
  test -s "$1"
  test "$rc" -le 1
}
run_jest_report "$out/branch.json"
(cd "$out/base" && run_jest_report "$out/base.json")

python3 -B - "$out" <<'EOF'
import json, sys
from pathlib import Path

out = Path(sys.argv[1])
def failed(path, root):
    d = json.loads(path.read_text())
    if d.get("wasInterrupted") or not d["numTotalTests"]:
        raise SystemExit(f"未跑完或没有用例：{path}")
    if any(r["status"] == "failed" and not r["assertionResults"] for r in d["testResults"]):
        raise SystemExit(f"有套件未执行到断言：{path}")
    print(path.name, "用例总数", d["numTotalTests"], "跳过", d["numPendingTests"])
    return {(str(Path(r["name"]).resolve().relative_to(root.resolve())), a["fullName"])
            for r in d["testResults"] for a in r["assertionResults"] if a["status"] == "failed"}
base = failed(out / "base.json", out / "base")
branch = failed(out / "branch.json", Path.cwd())
print("仅本分支失败：", sorted(branch - base) or "无")
print("仅基线失败：", sorted(base - branch) or "无")
EOF
```

更正：这里原先用的是 `git stash -u` 跑基线、跑完 `git stash pop`。这个写法有两个坑。一是改动已经提交时，stash 收不走它们，跑的还是分支 HEAD，不是基线。二是工作区干净时，`git stash -u` 只打印「No local changes to save」，退出码照样是 0，接着的 `pop` 会把以前存的一个无关 stash 弹出来。我在一个假仓库里实测了第二个：

```text
$ git stash list
stash@{0}: On main: 上周的旧实验
$ git stash -u; echo $?
No local changes to save
0
$ git stash pop; echo $?
...
	modified:   app.txt
Dropped refs/stash@{0} (...)
0
```

worktree 的做法两种情况都不受影响：基线检出在另一个目录，当前工作区和 stash 列表都不动。新 worktree 里没有 `node_modules`，要按锁文件装一次依赖。

Go 的对应写法是 `go test -json ./...`，取 `Action == "fail"` 且带 `Test` 字段的行，按「包名加用例名」求差集。汇报写成「全量和主干按用例名比，存量失败集合相同，没有新增」，并附上复跑方法。

几个会让对比失真的情况：

- **Go 的 panic 会中断整个包**。panic 之后的用例两边都没跑，失败集合看起来「完全相同」，其实什么也没比；有时还会让分支「看起来更好」，差集里冒出几条「修好了」的用例。先比两边每个包的通过数，少了一大截就是包被打断了。panic 也不一定来自出错的那个用例，可能是前面某个用例起的后台 goroutine 在测试的空数据库上解引用，要从栈里的 `created by` 反查。
- **基线跑不起来**。多仓项目用相对路径的 `replace`，临时目录里的基线编译不过。这时用 `go test -overlay=o.json`：把改过的文件逐个映射成基线版本（`git show <merge-base>:<path>` 导出），新增的文件映射成空串，就地得到一份基线。
- **按日期触发的哨兵测试**。同一棵树上午全绿、下午两套红，失败信息是「到期后必须已改回原值」这类：哨兵在截止时刻之后自动变红。先在主干单独检出上跑同样的套件确认也红，再写「与本分支无关」。
- **负载造成的假失败**。全量测试和构建、另一门语言的测试同时跑，会冒出几条超时或进程被信号终止的失败。原因清一色不是断言不符，就把这几个套件单独重跑；单独跑全过，才能写成「并发负载下的偶发」。

`-overlay` 的映射文件长这样，两边用同一条命令（同样的 `-skip`、同样的包列表）各跑一遍再求差集：

```json
{"Replace": {"/abs/repo/pkg/changed.go": "/tmp/base/pkg__changed.go", "/abs/repo/pkg/added_test.go": ""}}
```

存量失败查清「不是我的」也不算结束，要记下来告诉相关的人。

## 5. 夹具别钉死会变的数据行

有一类假红是夹具自己过期了。我有一份由脚本从远端实况生成、再由对账脚本逐行核对的分支清单页，还配了反向对账：故意篡改页面，看对账能不能抓到。

有次重采数据后，两条用例一起红了。一条把「待检查」篡成「搁置」，对账却报 NOT CAUGHT。另一条给待检查行加一个打开的 PR，等不到「PR 已开」。

两条都写死了同一个分支。昨天它确实待检查，今天已经合并。`replace('data-status="review"', ...)` 连要改的字都没找到，页面当然和原来一样。

改成按条件找行，动手前后各确认一次。先查行还在不在，再查篡改到底改了什么。

```python
victim = next((r for r in rows if r["status"] == "review" and not r["pull_requests"]), None)
assert victim, "fixture stale: no review row without PR"

before = page_html
after = before.replace(f'id="{victim["id"]}" data-status="review"', f'id="{victim["id"]}" data-status="held"', 1)
assert after != before, "fixture stale: tamper was a no-op"
```

按条件选行也可能一行都选不到。后来有一轮，全部待检查分支都被合了，满足条件的行一行没有，`next()` 直接抛异常，整个校验脚本崩掉。处理方式是让用例按当前状态分支：有可选行时照旧测；没有时改测互补的那条规则（在一条被固定说明的行上塞 PR，期望生成器拒绝）。不能删用例，也不能放宽条件凑一行，更不能静默跳过。

## 6. 只验收、不改仓库：借仓库的 jest 配置跑临时用例

验收别人的改动时，常要补一条仓库里没有的断言，但约定是不改仓库。办法是把测试文件放在仓库外的临时目录，在仓库目录下运行 jest：

```bash
cd <仓库前端目录>
./node_modules/.bin/jest --roots "$TMP/checks" \
  --modulePaths "$PWD/node_modules" \
  --testMatch '**/headerPrice.probe.test.tsx'
```

- `--roots` 让 jest 只在临时目录里找测试；
- `--modulePaths` 把仓库的依赖加进解析路径。测试文件在仓库外时，`react/jsx-runtime` 这类依赖从文件所在目录往上找会找不到，带 JSX 的用例一定要加；
- 仓库配置里的路径别名、转译和 setup 文件照常生效，可以直接 import 仓库里的组件和夹具。

有一次验收就是这样抓到问题的：临时用例把一个模型的实时价改得比兜底价低，页头立刻显示出划线价和一个折扣百分比，而规则要求这里不能出现折扣。仓库里原有的测试只覆盖了「两个价相等」的情况，线上碰巧也相等，所以一直看不出来。

这类用例是验收证据，不是仓库资产。覆盖缺口写成建议交给维护者，不要顺手加进仓库。结束后看一眼 `git status`，确认没有生成物落进去。另外注意可选链返回的是 `undefined` 不是 `null`：`el?.closest(...)` 找不到时，`toBeNull()` 会失败，先写成 `?? null` 再断言。

## 收尾

回到价格表，现在我会先要一份旧版的失败输出。要是失败信息写的是找不到 Model X，得先把目标行调出来。等到它指出这一行多了划线价或折扣徽标，才轮得到我看新版有没有通过。

整套检查都通过，交付仍可能漏掉需求，见[两次「假完成」之后](/blog/testing/fake-done-and-gates/)。
