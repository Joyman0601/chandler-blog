---
# import-articles-sha256: 6adc275879146335d2ce4b82cfc6c768e0fcd5693629d8bc749e2e47a6ea0126
# Imported by scripts/import-articles.mjs from posts/ai-workflow/codex-and-claude-code.md
# Source date: 2026-10-15
title: "从 Claude Code 搬到 Codex，检查为何没拦"
description: "同一套检查在 Claude Code 上能拦住派任务，搬到 Codex 却一直没动静。我从本机日志对照工具名、消息内容和文件权限，再让 Codex 复述流程，找出两边各自漏掉的步骤。"
pubDate: 2026-10-15
updatedDate: 2026-12-21
tags: ["Codex","Claude Code","Skill","Hooks","多代理"]
series: ai-workflow
seriesLabel: "AI 辅助开发"
---

> 一句话总结：迁移技能时可以复用做事的方法。迁移检查时，我会在目标环境做一次本该被拦下的操作，再对照脚本收到的事件。

## 0. 同一个工作区，两种回答

Claude 告诉我，Codex 不支持 hook。翻开本机日志，Codex 明明已经拦过操作。更奇怪的是，到了派审视子代理这一步，我装的检查又确实一次都没拦住。

10 月 11 日，我开始在原来的工作区里用 Codex。此前三周，我在 Claude Code 里用顺了团队的代码审视技能（skill），也写了自己的每日汇总和多窗口分工流程。还有一组随工具事件自动执行的脚本（hook），会在条件不满足时叫停一次操作，我把这样的检查叫「闸」。

两套工具能共用多少东西？我先把文件和事件并排放在一起，再看它们实际做了什么。下面的「实测」来自当时的本机环境，「文档」指两边的官方说明。

## 1. 两边各从哪里读取约定

| 概念 | Claude Code | Codex | 依据 |
|---|---|---|---|
| 指令文件 | `CLAUDE.md`（全局在 `~/.claude/`，项目里一份） | `AGENTS.md`（全局在 `~/.codex/`，项目里一份） | 文档 |
| 生成指令文件 | `/init` | 也有一个内置的初始化提示：先查有没有 `AGENTS.md`，有就不动，没有才写一份贡献者指南 | 文档 + 实测 |
| skill | `SKILL.md`（`name`、`description`、正文），放在 `.claude/skills/` | 同样的 `SKILL.md` 格式，放在项目的 `.agents/skills/` 或用户级 skill 目录，用 `$名字` 调用 | 文档 + 实测 |
| 读文件 | 有 Read 工具，按 `offset` / `limit` 分段 | 没有 Read，全走 shell，输出上限是模型自己给的 `max_output_tokens` | 实测 |
| 改文件 | Edit / Write | `apply_patch` | 实测 |
| 子代理 | Agent 工具，带 `subagent_type` | `spawn_agent`，带 `task_name`、`message`，可以关掉继承父会话的上下文 | 实测 |
| hook | `settings.json` 里配 | `hooks.json` 里配，事件名基本相同（`UserPromptSubmit`、`PreToolUse`、`PostToolUse`、`Stop`、`SubagentStop`），新 hook 要人在 `/hooks` 里信任一次，定义改了要重新信任 | 文档 + 实测 |
| 跨窗口传消息 | 同一个会话树里能列出其他代理、直接发消息 | 没有对应工具，改用登记表加只追加的 inbox 文件 | 实测 |
| 自动审批 | 自动模式下有分类器判断能不能执行 | 有一个审查代理，每次给出风险等级、授权程度、放不放行和理由 | 实测 |
| 常驻上下文 | 全局 CLAUDE.md 引入的经验库目录页常驻，hook 按关键词注入条目正文 | 不会自动注入，开工时要自己读 | 实测 |

两点补充：

- **我这边 Claude Code 也会读工作区的 `AGENTS.md`。** Codex 10 月 11 日在工作区根目录生成了一份 `AGENTS.md`，之后我把多窗口协作、本地 mock 测试的约定都追加在里面。翻会话记录发现，最近 40 个 Claude Code 会话里有 39 个，开头的上下文都带着这份文件（实测）。所以两边共用的规矩我只写在 `AGENTS.md` 一处；只对某一边成立的，才分别写进 `CLAUDE.md` 或 Codex 的全局 `AGENTS.md`。
- **两边都不让代理改自己的配置。** Codex 装 skill 时要往工作区根目录的 `.codex/`、`.agents/` 写入口，被自动审批拒了，这两个目录在当前权限下是只读的。Claude Code 的自动模式也一样，写它自己的设置文件和会话记录会被拒。所以凡是要动代理自身配置的安装步骤，我一开始就留给自己在终端里跑，代理只负责把命令写好交出来。

## 2. 搬第一个 skill：代码审视

团队的代码审视 skill 是按 Claude Code 的用法写的，`SKILL.md` 加一组检查卡和脚本。我问 Codex 能不能直接用，它的判断分得很清楚（实测，10 月 11 日）：

- **格式兼容**：`SKILL.md` 的结构符合 Codex 的 skill 规范。
- **但不会自动加载**：它放在一个普通项目目录里，Codex 只从 skill 目录里发现 skill。另外它引用了另一个复核 skill、hook 和外部脚本，要把这些依赖都接上才跑得完整。

搬的时候，审查方法本身一个字没改，只加了一层适配：

1. 在工作目录、几个主仓库和已有的 worktree 里装 skill 入口，一共 60 处。之后新建的 worktree 要再跑一次安装脚本才有。
2. 新写一份「Codex 执行约定」放在 skill 的参考目录里，`SKILL.md` 把它列为必读。约定里写了只有 Codex 才需要知道的事：用 `$名字` 调用；派子代理用 Codex 自己的参数，不要传 Claude 的 `subagent_type`；没有可用的独立子代理时，要明说复核这一步没做，不能把主会话的自审写成独立复核；hook 要人去 `/hooks` 里信任。
3. 写 12 个集成测试。

有一个意外收获：Codex 给适配层写测试时，顺带发现了原版检查器的两个漏洞，一个会放过缺了审查项的报告，一个是证据包没核对报告里写的基线分支（实测）。搬家相当于换一个人从头读一遍代码，原来没测到的地方会暴露出来。

这份「Codex 执行约定」后来在 Claude Code 这边惹了麻烦。我的读取守卫会核对 skill 里列的必读文件读没读全；Claude 会话用这个 skill 时，也被要求去读这份只对 Codex 有用的文件，一天里被拦了好几次，每次都得写一句「跳过必读：这份只适用于 Codex」才放行（实测，10 月 17 日）。后来改成在 `SKILL.md` 里分两行写：通用的必读一行，「必读（Codex）」另起一行，读取守卫只在 Codex 会话里认后一行。**只对某一个工具成立的说明，单独放一个文件，必读也只对那个工具生效。**

## 3. 搬第二个 skill：每日汇总

第二个是从会话记录汇总每天做了什么的 skill（做法见[从会话记录汇总每天做了什么](/blog/ai-workflow/daily-report-from-sessions/)）。这次我没让 Codex 改原版，只让它参照原版另写一个自己的（实测，10 月 12 日）。它改了这几处：

- **两种会话都读。** Codex 的会话记录按日期分目录存，每行是 `type` 加 `payload`，开头一条带 cwd 等会话信息；Claude Code 按项目分目录，每行是 `type`、`message`、`timestamp`。新版两种都解析，跨天和时区的处理照原版。
- **查不到的写「未统计」。** 试跑时发现有的仓库没配作者身份，按作者数提交会数出 0。它改成显示「未统计」，免得把「没法数」报成「没有」。
- **远端查询失败就标「未知」**，不当成没有。
- 生活类话题留到成稿时再按语义过滤，脚本里不硬写。

一共 12 项测试。到这一步，两边就有了两个**同名**的 skill，背后是两份实现。一周后这件事咬了我一口，见第 5 节。

## 4. 日志有拦截记录，为什么派任务照样通过

10 月 15 日，我在 Claude Code 里做了一个读取守卫。它根据会话记录，核对每轮结束和子代理交回时，点名必读的文件有哪些行真的进过上下文。缺行就要求补读。

写总结时 Claude 才给出开头那句判断。接着检查配置和日志，我们找到了 10 月 11 日装的审视闸和实际拦截记录。这证明当时 Codex 已经能跑 hook，但还有个更具体的问题，它能不能收到读取守卫需要的数据？

既然能接，就先量 Codex 那边读文件的情况（实测，截至 10 月 15 日）：70 个会话、6187 次工具输出，其中 711 次被截断，56 个会话碰到过。截法是从中间砍，只留头尾，中间换成一行「…N tokens truncated…」。被截的输出上限就是模型自己给的 `max_output_tokens`，多数在 1000–5000，最多约 1 万。被截得最多的恰好是最需要读全的：`SKILL.md`、审视报告、多窗口协作约定。

Codex 这边的修法是在全局 `AGENTS.md` 里写一条读法规则，我现在用的是这样：

```markdown
## 读文件要读全

- 规范、清单、SKILL.md 这类要读全的文件：一段一条 `sed -n '起,止p' <文件>`，每段不超过约 2 万字节，`max_output_tokens` 给 10000。不要 `cat` 整份，也不要把几段拼进一条命令。
- 输出里出现 `tokens truncated` 或 `truncated output`，就是这一段没读全：缩小范围重读，不要拿着头尾继续干。
- 写了「必读」的文件就读全，不要先读一部分，再看会不会被拦。
```

写进去之后，截断比例的变化（实测，10 月 23 日重跑）：

| 时间段 | 有工具输出的会话 | 工具输出 | 被截断 | 比例 |
|---|---|---|---|---|
| 10-11 到 10-14 | 62 | 6095 | 692 | 11.4% |
| 10-15（当天改规则） | 18 | 179 | 22 | 12.3% |
| 10-16 之后 | 33 | 5231 | 145 | 2.8% |

改规则前后的任务不同，表里从 11.4% 到 2.8% 的差别，不能全归给分段读取。下面的脚本可以拿来查自己的记录，先找哪些工具调用有截断标记，再顺着调用找文件。

```python
"""数一数 Codex 会话里有多少次工具输出被截断，以及被截的那次调用读的是哪些文件。"""
import collections, json, re, sys
from pathlib import Path

TRUNC = re.compile(r"tokens truncated|truncated output")
DOC = re.compile(r"[\w./~-]+\.(?:md|txt|json|patch)\b")

root = Path(sys.argv[1] if len(sys.argv) > 1 else "~/.codex/sessions").expanduser()
total = cut = 0
sessions = set()
docs = collections.Counter()
for f in root.rglob("*.jsonl"):
    calls = {}
    for line in f.open(encoding="utf-8", errors="replace"):
        try:
            r = json.loads(line)
        except json.JSONDecodeError:
            continue
        if r.get("type") != "response_item":
            continue
        p = r.get("payload", {})
        kind = p.get("type", "")
        if kind in ("custom_tool_call", "function_call"):
            calls[p.get("call_id")] = str(p.get("input") or p.get("arguments") or "")
        elif kind.endswith("_call_output"):
            total += 1
            out = p.get("output")
            out = out if isinstance(out, str) else json.dumps(out, ensure_ascii=False)
            if TRUNC.search(out):
                cut += 1
                sessions.add(f.name)
                for d in set(DOC.findall(calls.get(p.get("call_id"), ""))):
                    docs[Path(d).name] += 1

print(f"工具输出 {total} 次，被截 {cut} 次（{cut / max(total, 1):.0%}），涉及 {len(sessions)} 个会话")
for name, n in docs.most_common(5):
    print(f"  {n:>4}  {name}")
```

文件名那一栏只能当线索：Codex 一次工具调用常常并行跑好几条命令，命令里出现过的文件都会被算进去，不一定就是被截的那个。

接 hook 的过程中，又碰到四处和 Claude Code 不一样的地方，全是实测出来的（Codex 0.162.1）：

1. **派子代理的工具名对不上。** hook 收到的工具名是命名空间和工具名直接拼在一起的 `collaborationspawn_agent`，照文档写的 matcher `collaboration\.spawn_agent` 匹配不到。
2. **派子代理的消息是密文。** 不管是 hook 收到的，还是会话记录里存的，`message` 字段都是一串 `gAAAA…` 开头的密文。在 Claude Code 里，我是把「必读：…」写进子代理提示词，让 hook 去读；在 Codex 里谁也读不到这一行。改成派之前，父线程先跑一条登记命令，hook 按明文的 `task_name` 去查登记。
3. **命令跑在沙箱里。** 那条登记命令写不了 `~/.claude` 下的状态目录，所以它只把登记打成一行输出，由跑在沙箱外的 hook 去父线程的会话记录里找。
4. **`codex exec --json` 里看不到 hook 给人看的提示。** Claude Code 会在终端显示一行「Stop says: …」，Codex 的非交互模式下没有。

还有一处两边都适用：我一开始在 `AGENTS.md` 里写了「这次确实用不上，就写一行『跳过必读』」这个出口，结果模型还没被拦，就先写了一行跳过。删掉以后，这个出口只出现在 hook 的拦截消息里（实测）。**给模型的常驻规则里不要写「可以不做」的出口，出口只在拦下它的那一刻给。**

把前两项对回 10 月 11 日的审视闸，才解释得通最初的矛盾。其他操作有拦截记录，但派审视子代理时，第一步工具名就没匹配上，脚本根本没被调用。即便把名字改对，原先那套从 `message` 读要求的办法也行不通。这一路从未拦下过一次，也没有报错（实测）。

## 5. 让 Codex 复述一遍流程，查出我文档里的错

10 月 19 日，我让 Claude 写了一份给其他代理读的文档，讲这台机器上做工作任务时 skill 怎么串着用：分几个阶段，每个阶段用哪个 skill，哪几步有闸。发给 Codex 时，提示词末尾加了一段，要它先复述、别动手：

```text
读完先不动手，回我四行：
1. 我手上的任务属于哪一类，要走哪几个阶段；没有任务就写「暂无」。
2. 每个阶段用哪个 skill，以及各自 SKILL.md 的绝对路径。
3. 哪几步有闸会拦。
4. 文档里和你当前环境对不上的地方（路径不存在、skill 不在列表里）；没有就写「无」。
```

前三行用来看它读懂没有，答错一眼就能看出来。真正有用的是第 4 行。Codex 回了两处（实测）：

- 它那边还注册了一个每日汇总的 skill，可我在文档里写的是「其余 skill 没有 Codex 版」。这就是第 3 节那个同名、两份实现的 skill。
- 它那边经验库的目录不会自动注入，文档没交代 Codex 开工时怎么调经验。

我让 Claude 逐个核了 Codex 实际的 skill 目录和 hook 配置，文档的错比 Codex 指出的还多。这套工作流程里我在 Claude Code 这边一共挂了六道 hook：读取守卫、审视闸、经验库提示、项目说明卡片、页面规范闸、上下文闸（[hook 那篇](/blog/ai-workflow/claude-code-hooks-inject-context/)讲的是其中四类，没讲审视闸和项目说明卡片）。Codex 里只接了两道，读取守卫和审视闸；另外四道都没有。项目说明卡片在 Claude Code 里靠 hook 自动推，在 Codex 里是另一个按需调用的 skill。

错的根源是写文档时，照着 Claude 这边的配置去推 Codex 那边。**把流程搬到另一种代理上，先列清它实际装了哪些 skill、挂了哪些 hook，再写说明；同名的 skill 在两边可能是两份实现，要写清楚以哪份为准。**

## 6. 标为「已接入」的功能，证明到了哪一层

两个月后又出现了一次类似的误判。我为本机的数据库容器制定了一条规则：使用时启动，用完即关闭，两边的代理都要遵守。Codex 完成修改后，我询问这条规则在使用 Claude 时是否同样生效。

它给出了一张表。Codex 一栏的「开工主动检查、收尾主动停」标为 ✅，Claude 一栏标为 ⚠️。

我让 Claude 核实这张表，结果双方的说法都有错误：

- Codex 标注 ✅ 的依据是规则已经写入文件。Claude 统计了当月的 167 个 Claude 会话，其中 54 个读取过该文件；实际启动过容器的有 6 个会话，启动之前读取过规则的只有 1 个。Codex 一侧的比例没有统计过。
- Claude 认为提醒只对 Claude 生效，也不正确。它根据文件名判断某个脚本另有用途，没有打开查看。实际上 Codex 一侧早已在转调同一个提醒。Claude 在下一轮更正了这个结论。

「已接入」至少包含四层，前一层不能代替后一层：

| 层 | 证明方式 |
|---|---|
| 已写入配置 | 打开文件可以看到 |
| 客户端已加载 | 出现在客户端自己的清单中，并且已被信任 |
| 实际执行过 | 真实会话中有触发记录 |
| 模拟可以通过 | 用构造的输入运行一遍 |

之后 Codex 新增了三个 hook，其中一次核对恰好处于中间状态：配置已写入，客户端也已列出，但尚未信任，也没有真实执行记录，而模拟回放全部通过。如果只看回放结果，就会误认为它们已经投入使用。

核对过程中还发现了一处不可靠的「全部通过」。数据库改为默认关闭之后，网关测试中约 83 处依赖 Redis 的用例不会报错，而是直接跳过，整套测试仍显示通过（静态统计）。其中多数原本就需要设置环境变量才会运行，也就是说一直没有执行。普通的 `go test ./...` 不会列出被跳过的用例，需要自行统计：

```bash
# 列出被跳过的用例；没有跳过时无输出
go test -count=1 -json ./... | jq -r 'select(.Action=="skip" and .Test!=null) | "\(.Package) \(.Test)"'
```

看到 ✅ 时，应当确认它依据的是文件内容还是执行记录；看到「全部通过」时，还应当确认跳过了多少用例。让两个代理互相核对是有效的，这次就更正了多处错误。但它们都可能仅凭文件名或规则文字得出结论，因此还要检查它们是否真正打开过文件、运行过命令。

## 7. 我现在怎么分工

这一节不是哪个工具更好的结论，只是我目前的用法。

- **Codex** 主要跑流程已经定好的任务：每日汇总、按回归规范跑一遍测试、调研类的读文档，还有多窗口任务（10 月 14 日那次 7 个窗口全开在 Codex 里）。多窗口时我在第一条消息里给每个窗口一个「逻辑身份」，窗口之间靠登记表和 inbox 文件传消息（细节见[多窗口并行开发](/blog/ai-workflow/multi-window-parallel-dev/)）。
- **Claude Code** 是新规矩先落地的地方：读取守卫这类闸大多先在这边写好、测好，再接到 Codex 上（Codex 那边的适配层有的是 Codex 自己写的，见第 2、3 节）。原因很实际，第 5 节数的那六道 hook 在 Claude Code 里都有，Codex 只接了两道，新规矩在 Claude Code 里先拦得住，我才放心往外搬。

## 收尾

再搬一次，我会给每项检查留一条能在目标环境里复跑的例子，再按下面三步核对。

1. 让目标助手列出实际加载的指令、技能目录和 hook。两边共用的约定写进 `AGENTS.md`，工具各自的操作单独写。重名的 skill 要核对哪一份生效。
2. 跑一次应该触发检查的操作。先在日志找事件，再看脚本拿到的字段，最后确认工具真的停下了。需要人信任的新 hook，写清安装步骤，等确认后再验。
3. 让助手用四行复述做法，最后一行专讲「说明里哪些地方和你的环境对不上」。这一问，既查工具也查文档。

想继续看脚本怎么做，可以读[提示和拦截的区别](/blog/ai-workflow/claude-code-hooks-inject-context/)和[长规范的读取守卫](/blog/ai-workflow/long-rulebook-partial-read/)。
