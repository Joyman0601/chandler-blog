---
# import-articles-sha256: 4a4012540b264d7f2014dd7ca4b102c3cddef9342912759757ceffe5f6200e97
# Imported by scripts/import-articles.mjs from posts/testing/empty-result-check-the-query-ran.md
# Source date: 2026-11-22
title: "一条日志都没查到，命令跑成了吗"
description: "排查鼠标卡顿，WindowServer 和接收器日志都为空，查到最后才发现系统日志工具一次都没启动。再看远端分支、SQL 和误报的例子，把查询出错、结果为空和确有命中分开记录。"
pubDate: 2026-11-22
tags: ["测试设计","命令行","zsh","macOS","AI 编程"]
series: testing
seriesLabel: "测试与验收"
---

> 一句话总结：写下「没查到」之前，先看调用了哪个程序、退出码和报错，再换一组肯定有记录的条件，确认它确实能查出东西。

## 0. 两次空结果，零次系统日志查询

排查鼠标卡顿时，助手告诉我，最近 15 分钟没有 WindowServer 卡住的记录，近 3 小时无线接收器也没有断开重连。两次查询都是空的。后来才发现，macOS 的系统日志工具一次都没启动。

11 月下旬那一周，同类问题还出现在远端分支核对和 SQL 检查里。多数错误是助手自己发现并更正的，我当时没参与，事后才把几次执行记录放在一起复盘。

[测试全绿之前](/blog/testing/prove-target-assertion-goes-red/)追问的是测试跑到了哪条断言。这次往前退一步，先看命令跑了没有。

## 1. 同名内置命令顶掉了真命令：zsh 里的 `log`

把过滤条件拿掉后，屏幕上终于出现了一行字。

```text
(eval):log:1: too many arguments
```

**根因**：助手的命令跑在 zsh 里。zsh 有一个同名的内置命令 `log`，用途是列出登录的用户（文档：zsh 手册的内置命令一节），和 macOS 查日志的 `/usr/bin/log` 毫无关系。没写全路径时内置命令优先，`/usr/bin/log` 一次都没被调用，一条日志也没读到。

**修复**：助手收回了那两句结论，改用 `/usr/bin/log` 重查。更稳的写法是先问一句「这个名字解析到了哪里」，查日志一律写全路径；再先跑一条肯定有输出的查询（比如 `/usr/bin/log show --last 1m | head`），确认它能读出日志，再信后面的空结果：

```zsh
whence -wa log   # zsh：第一行是 log: builtin，就说明被顶掉了；bash 里用 type -a log
/usr/bin/log show --last 15m --predicate 'process == "WindowServer"'   # 写全路径
```

当时的完整命令没留下，下面只能解释空结果可能怎样产生。比如 `log show ... 2>&1 | grep -i usb`，报错里没有 usb，过滤后什么也不剩。光看最后一个 `grep` 的退出码 1，分不清前面是在日志里没找到，还是根本没读到日志。

## 2. 凭证看不到的仓：失败行混在正常输出里

**现象**：生成日报时，助手说各仓库的远端分支头都核过了。其实核对脚本里有 4 个仓库的远端没查通，脚本也打印了「ls-remote 失败或超时」。脚本跑了两次，两次的输出一模一样，助手没看出来。它在下一条回复里自己更正了，改用 GitHub CLI（`gh`）的凭证重查，分支头和日报里写的一致。

**根因**：脚本里的 `git ls-remote` 走的是 macOS 钥匙串里的 GitHub 凭证，这份凭证看不到那几个私有仓。复盘时对同一个仓库实测了一次：钥匙串凭证查出 0 行，`gh` 的凭证查出 627 行。

**修复**：复盘时给脚本加了一步：查不到就换 `gh` 的凭证再问一次，换过会打印出来。改完重跑，两条已推送的分支显示「已推送」，和记录一致。思路写成最小例子：

```bash
ask_remote() {   # $1 = 仓库地址
  heads=$(git ls-remote --heads "$1" 2>/dev/null)   # 这里有意丢掉报错：查不到一律走下面的重试，再不行就报「状态未知」
  if [ -z "${heads}" ]; then
    echo "默认凭证查不到 ${1}，换 gh 凭证重试" >&2          # ← 换过要说出来
    heads=$(git -c credential.helper= \
                -c 'credential.helper=!gh auth git-credential' \
                ls-remote --heads "$1" 2>/dev/null)
  fi
  [ -n "${heads}" ] || { echo "远端查不到：状态未知" >&2; return 1; }
  printf '%s\n' "${heads}"
}
```

`credential.helper=` 先清空已配置的凭证助手，再指定 `gh` 那一个，只对这一条命令生效。两次都查不到时输出「状态未知」，不退回去写「没有」或「核过」。

加这一步时还踩了个坑。提示语里原本写的是 `$remote，`，bash 3.2 把紧跟的中文逗号算进了变量名，开着 `set -u` 的脚本直接报 `unbound variable` 退出，改成 `${remote}` 才过。原因见 [zsh 和 bash 的展开坑](/blog/tooling/zsh-expansion-gotchas/)第 5 节。这一处读代码看不出来，要真跑一遍。

这件事是「查不到当成没有」的又一次。[推送状态只问远端](/blog/git-collab/push-status-ask-remote/)那篇里，同一种错法把查不到写成了「未推送」；这次把查不到写成了「核过了」。

## 3. 这台 Mac 没装 `timeout`，对照命令也没启动

改完日报脚本后，助手对新旧两版做对照，命令里套了一层 `timeout`。这台 macOS 上没有这个命令，对照其实没跑起来。助手自己发现了，去掉 `timeout` 重跑。

命令不存在时，shell 返回 127，标准错误里有一行 `command not found`。只看标准输出的人，看到的就是空。[首屏包体那篇](/blog/frontend/first-load-bundle-lighthouse/)里也碰到过同一件事。要给命令加超时，可以用 `perl -e 'alarm shift; exec @ARGV' 20 <命令>`。

## 4. 探针自己报错，被记成了通过

有一次验证准备上线的 SQL，要在四套排序规则（collation）下跑同一条查询。其中三套连查询都报错了，共用工具还显示「通过」。

助手绕过工具、修正查询后，四套环境各拿到 8 行数据。工具误判的问题当时还留着。只说「修好了」，下一个人就可能继续相信它打印的通过。

我会先让查询函数只回答执行情况，把业务判断交给上层。

```python
def run_probe(conn, sql):
    try:
        rows = conn.execute(sql).fetchall()
    except Exception as e:      # ← 报错单独一类，不能落进「通过」
        return "出错", str(e)
    if not rows:
        return "空", None       # 空也单独一类：真的没有，还是条件写错了，要再判
    return "有结果", len(rows)
```

可以拿本地内存里的 SQLite 试这三种返回，表里只放一条已经完成的任务。

```python
import sqlite3

db = sqlite3.connect(":memory:")
db.execute("create table tasks (status text)")
db.execute("insert into tasks values ('done')")
assert run_probe(db, "select state from tasks")[0] == "出错"
assert run_probe(db, "select status from tasks where status='waiting'")[0] == "空"
assert run_probe(db, "select status from tasks where status='done'") == ("有结果", 1)
db.close()
```

第一条把列名写错，应该停下来改查询。第二条查等待中的任务，确实是空。光看这一次的空结果，还不能确定连到的就是刚刚写入数据的库。第三条只换筛选值，找回那条已知记录，才给第二条提供了对照。查线上日志也是一样，先保留同一台机器、同一个时间窗，只去掉最窄的过滤条件。

还有一个很容易忽略的地方。业务验收时，查询已经跑通，结果也确实是空，仍然可能缺一组对照。

假如要验的是「失败任务最终都退款了」，查出零条未退款任务还不够。窗口里压根没有失败任务，也会得到同样的结果。可以先列出失败任务，再逐笔核退款。要是连一笔可核的失败任务都没有，报告就写「这段时间没有可验证的样本」，别让一个零替整条退款逻辑作证。

上游接口的探测也是同一个道理，见[上游接口实测](/blog/model-onboarding/upstream-probe-evidence/)第 2 节的「判拒先问原因」。

## 5. 三处命中，原来读到的是分支名

推送一个笔记仓库之前扫了一遍凭证，命中 3 处。逐条看，都是分支名里 `task-` 这样的片段：`sk-` 是不少 API key 的开头，扫描的正则把它当成了密钥。

这 3 处要回到命中位置逐条看。反过来，假如一次都没命中，也得先确认规则覆盖了要查的格式。

## 6. 说「没有」「核过」之前的清单

| 要问的 | 怎么核 |
|---|---|
| 这个名字解析到哪个程序？ | zsh 用 `whence -wa`，bash 用 `type -a`；内置命令、别名、函数排在可执行文件前面 |
| 命令真的跑成了吗？ | 先看原命令的退出码和标准错误，别把错误丢掉或和正文一起过滤 |
| 输出里有没有失败行？ | 搜「失败」「超时」「error」；两次输出一模一样时更要看 |
| 阳性对照能命中吗？ | 换一个肯定有结果的输入先跑一遍，它查不出来，后面的「空」就不算数 |
| 出错、空、有结果分开记了吗？ | 探针和脚本给三类结论，报错不落进「通过」 |
| 命中是真的吗？ | 逐条看命中片段；零命中先问规则覆盖了没有 |

其中看退出码、看标准错误、把「空」单独报出来这几步，可以做成一个小函数，跑查询时把三类结果分开报：

```bash
# 用法：classify_query <命令> [参数...]，适合输出不大的文本查询
classify_query() {
  local err out rc
  err=$(mktemp) || return 1
  if out=$("$@" 2>"${err}"); then rc=0; else rc=$?; fi
  if [ "${rc}" -ne 0 ] || [ -s "${err}" ]; then
    echo "需复核（rc=${rc}）：$(head -1 "${err}")" >&2
    rm -f "${err}"
    return 1
  elif [ -z "${out}" ]; then
    echo "空，先用已知有记录的条件复查"
  else
    echo "有结果，$(printf '%s\n' "${out}" | wc -l | tr -d ' ') 行"
  fi
  rm -f "${err}"
}

classify_query printf '%s\n' '已知记录'   # 有结果
classify_query true                      # 空
classify_query false || :                # 需复核，rc=1
```

这个函数把非零退出码或标准错误有内容都归到「需复核」，退出码非零便于上层停下来。`grep` 没匹配时也会返回 1，git、curl 正常工作时也可能写进度，所以要先看原命令，再决定如何解释。命令替换还会去掉末尾换行，想逐字节核对时就直接保存原始输出。

## 收尾

再看到「最近 15 分钟没有卡顿记录」，我想先看一条更普通的结果。同一台机器、同一个 shell，拿掉过滤条件，能不能读出最近的一行系统日志？这条都拿不到，那 15 分钟里发生了什么就还没查清。

怎么确认一条真的执行过的测试量到了目标行为，见[测试全绿之前](/blog/testing/prove-target-assertion-goes-red/)。
