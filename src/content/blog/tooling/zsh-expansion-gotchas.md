---
# import-articles-sha256: f0fcd6b3be2218d1ed71a20bb73023e84d2e32443d5e1227c965ed03d119ad6e
# Imported by scripts/import-articles.mjs from posts/tooling/zsh-expansion-gotchas.md
# Source date: 2026-10-09
title: "zsh 把 Git 路径的冒号吃了，双引号也拦不住"
description: "同一段命令从 Linux 搬到 Mac，路径少了字符，变量后面的中文成了乱码。用七个实测例子拆开 zsh、bash 3.2 和 grep 的差别，再看怎么交付可粘贴的命令。"
pubDate: 2026-10-09
tags: ["zsh","命令行","macOS","开发环境"]
series: tooling
seriesLabel: "开发环境与工具"
---

> 一句话总结：先打印程序真正收到的参数。变量边界用花括号标清，模式加引号，多参数用数组。扫描没有结果时还要看退出码。

## 0. 为什么 Git 收到了 origin/mainommon

分支名是 `origin/main`，文件是 `common/config.go`。我想读主干上的文件，Git 报错时给出的却是 `origin/mainommon/config.go`。中间的冒号和第一个 c 一起没了。

换到 Mac 后，我和 Claude Code（下文叫助手）都沿用了不少 Linux 上的 bash 写法。接下来几周，一条 `echo =====` 能让后半段命令不执行，变量后面接全角标点也能让脚本中止。记过一次笔记，换个路径又会遇到。

实测时，这台机器的终端和助手命令用的是 zsh，系统 `/bin/bash` 是 3.2。把命令直接粘进终端、执行带 shebang 的脚本、显式调用 `bash script.sh`，解释器可能各不相同。先在出错的地方看进程，再查当前 PATH 里的 bash 版本。

```bash
ps -p $$ -o comm=
bash --version | head -1
```

同一段命令，在终端里敲、放进脚本里跑、交给 Claude Code 执行，可能是三个不同的解释器。下面每一条都注明了它出在哪个 shell 里。

## 1. 变量后紧跟「冒号加字母」，被当成修饰符

**现象**：

```zsh
T=origin/main
git show "$T:common/config.go"
```

```text
fatal: ambiguous argument 'origin/mainommon/config.go': unknown revision or path not in the working tree.
```

冒号和 c 都丢在 Git 启动之前。先把 `git show` 换成 `printf '%s\n'`，让 zsh 把实际传出的参数打印出来。试一次 `"$T:common/config.go"`，再试一次 `"${T}:common/config.go"`，两行的差别就是变量边界。

**根因**：zsh 的历史修饰符（`:h` 取目录、`:t` 取文件名、`:u` 转大写……）也作用于参数展开。`$T:c` 里的 `:c` 被当成修饰符，冒号和 `c` 一起被吃掉。实测下来，首字母是 a、c、e、h、l、q、r、t、u 时中招；s 开头时可能直接报 `bad substitution` 并中止；p、d 开头碰巧不受影响，`"$T:$x"` 也正常。这是展开语法本身，双引号挡不住。`chown $USER:staff file` 同样会中招。

**写法**：变量后面紧跟冒号时，一律加花括号。

```zsh
git show "${T}:common/config.go"
chown "${USER}:staff" file
```

## 2. 以等号开头的词，被当成命令路径

**现象**：打一条分隔线：

```zsh
echo =====
```

```text
zsh: ==== not found
```

更麻烦的是在 `zsh -c` 和 `eval` 里：报错之后，同一段剩下的命令全部不执行。Claude Code 把一串命令交给 shell 执行时就是这种情况。助手的一条「打分隔线，再跑测试」的命令就栽在这里，测试一行都没跑。

**根因**：zsh 默认打开 `EQUALS` 选项，`=foo` 会被替换成命令 `foo` 的完整路径，相当于 `$(which foo)`。`=====` 被当成「找一个叫 `====` 的命令」，找不到就报错。

**写法**：

```zsh
echo '====='
printf '%s\n' '-----'
```

## 3. 不加引号的星号，被当成文件名展开

**现象**：

```zsh
grep -rl 'TODO' --include=*.py .
```

```text
zsh: no matches found: --include=*.py
```

grep 根本没有启动。单条命令看得见报错，放进循环或者 `$(...)` 计数时就看不见了，每一轮都得 0，很容易当成「真的没命中」。

**根因**：zsh 默认打开 `NOMATCH`。含 `*`、`?`、`[...]` 的词先做文件名展开，当前目录里没有匹配，就报错、整条命令不执行。bash 在展开不到时会把原词原样传下去，所以同一条命令在 bash 里能跑。

**写法**：给程序看的模式一律加单引号，或者整条加 `noglob` 前缀。计数得 0 时，先看 stderr 里有没有 `no matches found`。

```zsh
grep -rl 'TODO' --include='*.py' --exclude-dir='.venv' .
noglob find . -name *.py
```

## 4. 拿 path、status 当变量名

**现象**：一个循环里写了 `path=/v1/$ep`，之后 `curl`、`cat`、`ls` 全报 `command not found`。另一处写了 `status=$(curl ...)`：

```text
zsh: read-only variable: status
```

脚本当场中断。而这一行的 curl 已经发出去了，结果却没记下来；重跑之前，得先清掉上一轮请求的副作用。

**根因**：zsh 里小写的 `path` 是和 `PATH` 联动的数组，给它赋值就等于改了 `PATH`。同类的还有 `fpath`、`cdpath`、`manpath`、`mailpath`。`status` 是只读的特殊变量，等于 `$?`。这些名字在 bash 里都是普通变量（文档：zsh 手册的 Parameters Used By The Shell 一节）。

**写法**：换名，比如 `ep_path`、`http_code`。一次性脚本第一次跑，先用一个没有副作用的用例试通。

## 5. 变量后面紧跟中文，被并进变量名

这一条 bash 3.2 和 zsh 都有，表现还不一样。

**现象**：bash 3.2 开了 `set -u` 时：

```bash
NEW=abc
echo "提交 $NEW，完成"
```

```text
NEW�: unbound variable
```

脚本中止，前面已经执行的步骤没有清理。不开 `set -u` 时，输出变成「提交 ��完成」：值丢了，逗号也成了乱码。

zsh 里 `"$NEW，"` 正常，`"[$NEW中]"` 却输出 `[]`，开了 `-u` 时报 `NEW中: parameter not set`。

临时切到 `LC_ALL=C`，两边输出碰巧都正常。要分辨是显示乱码还是变量名读错了，可以保留原来的 UTF-8 环境，只给变量名加上花括号再跑一次。

**根因**：bash 3.2 在 UTF-8 locale 下，把大于等于 0x80 的单个字节算成变量名的合法字符，吃掉了中文字或全角标点的第一个字节，剩下的字节成了乱码。zsh 按 locale 把中文字（不含全角标点）算作字母，整个字并进了变量名。`LC_ALL=C` 让两者都只认 ASCII 字母，所以看起来「修好了」，其实只是掩盖。

**写法**：中文和全角标点前面的变量，一律写 `${VAR}`。`set -u` 留着，让错误当场报出来，而不是静默变空。

```bash
echo "提交 ${NEW}，完成"
```

写完含中文输出的脚本，先用这一行 perl 扫一遍。它只读不改，报出「`$名字` 后面紧跟非 ASCII 字符」的行号：

```bash
perl -ne 'print "$ARGV:$.: $_" if /\$[A-Za-z_]\w*[^\x00-\x7F]/; close ARGV if eof' script.sh
```

零输出再跑。要批量修，可以用同样的正则给变量加花括号，改完再扫一遍、再跑一遍：

```bash
perl -pi -e 's/\$([A-Za-z_][A-Za-z0-9_]*)(?=[^\x00-\x7F])/\${$1}/g' script.sh
```

## 6. 变量不分词

当时把两个进程号放在同一个变量里，直接传给 `kill`。想看看程序究竟收到了什么参数，用 `printf` 复现最方便。

```zsh
L="123 456"
printf '<%s>\n' $L
```

这次打印和当时的错误分别是：

```text
<123 456>
zsh:kill:1: illegal pid: 123 456
```

打印结果只有一行。两个进程号被当成一个参数，所以两个进程都没停。把「命令加参数」存进变量也一样。

```zsh
R="python3 ./tool.py"
$R --test x
```

```text
zsh: no such file or directory: python3 ./tool.py
```

报错里的「文件名」中间带着空格，这就是线索。

**根因**：bash 对不加引号的变量展开做分词，zsh 默认不做（`SH_WORD_SPLIT` 关闭），整串成了一个参数。

**写法**：要拆就明说，或者一开始就用数组；命令简写用函数。

```zsh
printf '<%s>\n' ${=L}
L=(123 456)
printf '<%s>\n' "${L[@]}"
R() { python3 ./tool.py "$@"; }
```

上面两次打印都应该各有两行，说明程序收到两个参数。真正要停进程时，先核 PID 的归属，操作后再确认进程或端口的状态。

## 7. grep -E 的空分支，报错退出

**现象**：推送前用一条 grep 扫 diff 里有没有私钥：

```bash
git diff origin/main...HEAD | grep -cE 'BEGIN (RSA |)PRIVATE KEY'
```

输出是一行 `empty (sub)expression` 的报错，计数那一栏是空的，乍看像「0 命中」。退出码是 2。

**根因**：POSIX 的扩展正则不允许空的选择分支。macOS 自带的 BSD grep 按标准拒绝；Claude Code 的 Bash 工具里，`grep` 被包成了一个转给 ugrep 的 shell 函数，同样拒绝（实测）。GNU grep 接受这种写法，所以从 Linux 上抄来的正则，到这里就坏了。

**写法**：可选的组写成 `(RSA )?`。

```bash
printf '%s\n' 'BEGIN PRIVATE KEY' | grep -cE 'BEGIN (RSA )?PRIVATE KEY'
```

扫描类命令要分清三种退出码：0 是命中，1 是没命中，2 是出错。用在 `$(...)` 或循环里时，退出码 2 要当失败处理。最稳的做法是先拿一条一定该命中的样例跑一次，确认它能报出来。

## 8. 交给别人粘贴的命令块：按对方的用法实测

上面七条是自己写命令时的坑。还有一类是写给别人执行的命令：拿到的人会整段复制、粘贴进自己的终端。助手写过一段这样的示例：

```text
tool send "你好" --verbose   # 用默认配置
tool send "你好" profile=<配置名> --verbose
tool raw '{"name": "x", ...}'
```

整段粘贴进 zsh 以后，三行各坏各的：

- 第一行的注释没被丢掉，`#` 和后面的字变成了参数，请求里多出一个叫 `#` 的字段，被接口以「不支持的参数」拒绝。zsh 的交互模式默认不认 `#` 注释（`INTERACTIVE_COMMENTS` 关闭），只有脚本里才认；bash 的交互模式是认的，所以这个坑在自己的脚本里测不出来；
- 第二行报 `zsh: no such file or directory: 配置名`。尖括号在任何 shell 里都是重定向，`<配置名` 是「从文件配置名读输入」；占位符放在行尾时，则直接报语法错误；
- 第三行的省略号让 JSON 解析直接报错。

还有一条示例漏了必填参数，第一次真实执行才发现，说明它从没被跑过。粘贴的人看到的是一屏报错，第一反应是「功能坏了」。

**写法**：

- 一条命令一个代码块，至少一行一条，行内不带注释，解释写在代码块外面；
- 占位符换成真实可用的值。确实要对方填的，用不含 shell 元字符的写法，并在代码块外说明；
- 给工具加一个只打印、不发送的 `--dry` 开关，交出去之前把示例逐条空跑一遍。不花钱、没有副作用的那几条，直接真跑。

## 9. 检查清单

| 检查项 | 写法 |
|---|---|
| 变量后紧跟冒号加字母（`rev:path`、`user:group`） | `${VAR}` |
| 变量后紧跟中文或全角标点 | `${VAR}`；写完用 perl 扫一遍 |
| 给程序看的 `*`、`?`、`[...]` 模式 | 加单引号，或 `noglob` |
| 以 `=` 开头的参数 | 加单引号 |
| 变量名 | 不用 `path`、`fpath`、`cdpath`、`manpath`、`status` |
| 空格分隔的列表传给命令 | `${=VAR}` 或数组 |
| 「命令加参数」的简写 | 函数，不用字符串变量 |
| `grep -E` 的可选组 | `(a)?`，不写 `(a\|)`；区分退出码 1 和 2 |
| 计数得 0 | 先看 stderr 有没有报错 |
| 给别人粘贴的命令 | 一行一条、不带行内注释和尖括号，逐条跑过 |

最后一个小插曲。我让助手给这类报错写过自动提示：命令失败时按报错文本匹配，匹配上就把对应的笔记提示出来。其中一条按 `kill: illegal pid` 匹配，从来没触发过，因为 zsh 的真实报错是 `zsh:kill:1: illegal pid`，中间多了函数名和行号。按报错文本做匹配的规则，要拿真实的报错原文去测，不能照着记忆里的样子写。这类 hook 怎么写，见[用 Claude Code 的 hook 往对话里注入上下文](/blog/ai-workflow/claude-code-hooks-inject-context/)。

## 收尾

再收到 `ambiguous argument`，我会先把 Git 从命令里拿掉，用 `printf '<%s>\n'` 打印每个参数。路径先在这里少了两个字符，就不用去仓库里翻分支和文件了。

同一段命令要交给别人时，我还会按对方的方式粘贴一次。脚本文件里能跑过的注释和占位符，到了交互终端可能已经换了含义。环境排查另见[Mac 开发机的日常排障](/blog/tooling/mac-dev-machine-ops/)。
