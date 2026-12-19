---
# import-articles-sha256: 673c34daf87cc6425dc8b737f3e2cbd64d9f38e28387ef9ee65df014904771d9
# Imported by scripts/import-articles.mjs from posts/methods/directory-migration-compatibility.md
# Source date: 2026-11-02
title: "报告挪了个目录，为什么从旧路径打开才有图"
description: "同一份 HTML 留了旧路径的符号链接，从两个入口打开，图片却可能只在一边显示。我整理研究目录时，把静态文件、相对链接和运行中的任务分开处理，留下迁移清单和回退依据。"
pubDate: 2026-11-02
tags: ["工作方法","文档","命令行","Git"]
series: methods
seriesLabel: "工作方法"
---

> 一句话总结：文件一个字节没变，相对链接也可能换了目标。迁移前先找出谁还在用旧路径，迁移后从新旧两个入口分别打开。

## 0. 两个入口，打开的明明是同一份报告

假设把一份 HTML 报告往下挪一层，旧位置留一条符号链接。文件摘要相同，两个入口都能打开报告。点开一看，旧入口有图，新入口却可能只剩文字。第 3 节有一段可以自己跑的例子。

我整理研究目录时，最担心的就是这种迁完以后不容易察觉的变化。目录一部分按日期存，一部分按项目命名，里面又混着来源、过程笔记、会话归档和交付快照。我原本只想让入口好找一点。

盘点后才发现，已有脚本和报告引用旧的绝对路径，有些 HTML 用相对链接，还有后台任务持续写状态文件。最后我保留了日期分组，给独立项目建集中入口，只移动适合归类的静态维护材料。相对链接复杂的文档留在原地，用索引串起来。Git 已经跟踪的内容也没顺手改写。

下面只讲我核过的文件系统这一层。各项目能不能跑，得分别验证。

## 1. 分类之前：先分清对象与依赖

我先把目录里的东西按使用方式分组，而不是按扩展名分组。

| 对象 | 主要依赖 | 处理思路 |
|---|---|---|
| 对外或已发报告 | 固定入口、配套图片和相对链接 | 优先保留完整目录与原入口 |
| 静态过程材料 | 历史引用、检索路径 | 可归类，记录新旧映射 |
| Git 跟踪文件 | 仓库根、工作树状态、工具配置 | 本次保留原位，用索引连接 |
| 运行状态文件 | 进程持有路径、持续写入 | 先确认所有者与运行状态 |
| 缓存和构建产物 | 工具预期位置、可重建条件 | 单独盘点，不混入文档迁移 |

这张表的作用是限定动作。看到一个文件名像日志，不足以判定可以移动；看到目录叫临时，也不代表没人使用。

我还区分「内容分类」和「物理搬迁」。读者需要按用途找到材料，不一定要求每个文件都换位置。索引、说明页和链接已经能解决一部分查找问题，成本更低。

分类要靠盘点结果，不靠看文件名。下面三条命令分别回答：哪些文件写死了旧的绝对路径，目录里有哪些符号链接、指向哪里，此刻有没有进程开着这个目录下的文件。

```zsh
OLD=/path/to/old-root          # 迁移前的绝对路径（占位）
ROOT=${1:-/path/to/project}    # 要整理的目录

print '== 写死旧绝对路径的文本文件'
grep -rIl -- "${OLD}" "${ROOT}"            # -I 跳过二进制，-l 只列文件名

print '== 符号链接和它们的目标（断链标 BROKEN）'
find "${ROOT}" -type l | while IFS= read -r l; do
  if [[ -e "$l" ]]; then print -r -- "$l -> $(readlink "$l")"
  else print -r -- "$l -> $(readlink "$l")  BROKEN"; fi
done

print '== 此刻开着这个目录下文件的进程'
lsof +D "${ROOT}"   # 只看得到此刻开着的；间歇写入的进程要多看几次
```

在一个假目录上跑的结果（一个后台进程开着 `state/run.log`，用户名换成了 `me`）：

```text
== 写死旧绝对路径的文本文件
/tmp/demo/scripts/run.sh
/tmp/demo/reports/index.md
== 符号链接和它们的目标（断链标 BROKEN）
/tmp/demo/scripts/broken.md -> ../missing.md  BROKEN
/tmp/demo/scripts/index-link.md -> ../reports/index.md
== 此刻开着这个目录下文件的进程
COMMAND   PID USER FD   TYPE DEVICE SIZE/OFF     NODE NAME
sleep   19363 me     3w   REG   1,17        0 54914390 /private/tmp/demo/state/run.log
```

`lsof +D` 会递归扫整棵树，大目录要等一会儿；macOS 上它有输出时退出码也可能是 1，看输出，不看退出码。它只能看到这一刻开着的文件，每隔几分钟写一次、写完就关的任务，要靠所有者确认。

## 2. 谁在用旧路径，就按谁的用法留入口

我给每个准备移动的对象记五件事，旧路径、新路径、对象类型、谁在用、要不要保留旧入口。知道谁在用以后，才好决定入口怎么留。

| 旧路径用在什么地方 | 可以保留什么 | 从哪里验 |
|---|---|---|
| 本机脚本里的绝对路径 | 符号链接 | 用原来的路径读，核对内容 |
| 外部网页上的链接 | 重定向 | 从旧 URL 打开，核对最终页面 |
| 已经有人在用的命令 | 旧命令的包装脚本 | 按原来的调用方式执行只读操作 |
| 打包交付的离线 HTML | 包内可用的相对引用 | 换目录解压，从交付入口打开 |

我这次只验了本机目录。表里最后一行尤其容易漏，开发机支持的链接方式，换个打包工具或平台未必能保住。

## 3. 相对链接：同一文件也可能走向不同目标

我最需要留意的是「文件没变，链接却变了」。下面是重新编写的目录例子：

![notes/ 目录下两个子目录：draft/ 里放 report.html，assets/ 里放 diagram.svg](figures/directory-migration-compatibility-notes-tree.svg)

假设报告通过 `../assets/diagram.svg` 引用图片。把报告单独移到 `notes/archive/draft/`，相同字符串会尝试定位另一层目录。文件摘要完全一致，浏览器也可能打不开图片。

即使保留指向报告的旧符号链接，也应分别用旧入口和新入口打开。不同使用工具可能按访问 URL、物理路径或解析后的路径处理相对引用；只验证「链接指向同一 inode」不足以回答最终页面引用。

下面这段可以直接复现。它把报告搬进 `archive/draft/`，旧位置留一个符号链接，再用无头浏览器分别打开两个入口；图片加载成功或失败时，页面会改自己的标题：

```zsh
mkdir -p notes/{draft,assets,archive/draft}
print '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>' > notes/assets/diagram.svg
cat > notes/archive/draft/report.html <<'HTML'
<img src="../assets/diagram.svg"
     onload="document.title='图片已加载'" onerror="document.title='图片加载失败'">
HTML
ln -s ../archive/draft/report.html notes/draft/report.html   # 旧入口留兼容链接

for p in draft archive/draft; do   # CHROME 指向本机的 Chrome 或 chrome-headless-shell
  print -n "${p}: "
  "$CHROME" --headless --virtual-time-budget=2000 --dump-dom "file://$PWD/notes/${p}/report.html" 2>/dev/null |
    grep -o '<title>[^<]*</title>'
done
```

我用 Chromium 的无头版跑的结果：

```text
draft: <title>图片已加载</title>
archive/draft: <title>图片加载失败</title>
```

浏览器沿着地址栏里的 URL 算 `../assets/`。从旧入口进，得到 `notes/assets/`，图片就在那儿。从新入口进，得到 `notes/archive/assets/`，图就丢了。先取 `realpath` 再拼路径的脚本，又会把两边都算成后者。这就解释了为什么检查器和浏览器可能给出两种结果。

这次整理还遇到报告引用目录树以外的资料。碰到这种链接，我得先找到它原来指的材料，再决定文件留在原位、调整目录结构，还是补兼容入口。临时放一份同名文件能让「路径存在」通过，却可能把读者带到另一份报告。

## 4. 执行清单：每一项移动都有反向记录

真正移动前，我先形成机器可读的清单，再核冲突。下面是通用示意，不是原任务的数据。

```json
[
  {
    "operation": "move-file",
    "source": "notes/draft/context.md",
    "destination": "notes/_maintenance/context.md",
    "compatibility": "symlink",
    "expected_type": "regular-file",
    "sha256": "<盘点时算出的摘要>"
  }
]
```

清单应在写入前检查目标是否已有内容、旧路径是否已经是链接、源是否仍与盘点时相同。执行后再记录实际结果，计划与执行日志分开保存。

我不会用执行日志里的一条「成功」替代现场核对。进程可能在移动后、写记录前中断，也可能只完成一半操作。恢复时要对照源、目标和兼容入口的实际状态。

回滚也不是简单反向遍历。如果迁移后已有新文件写入目标目录，直接移回可能覆盖内容。回滚预检应核目标身份、占位冲突和新增写入，满足条件才执行。我这次保存了回滚清单并完成预检，没有为了展示可逆而再把全部目录搬一遍。

下面是一个只处理「移动文件 + 旧路径留符号链接」的最小脚本，读上面那种清单。不加参数只预检、打印要做什么；加 `--apply` 才动手；`--rollback` 换成反向，预检核的是「旧路径还是本次留的链接」「目标从迁移后没被改过」。任何一项不过，整批都不动：

```python
#!/usr/bin/env python3
"""按清单移动文件、在旧路径留符号链接。默认只预检和打印；加 --apply 才动手；--rollback 换成反向。"""
import hashlib, json, os, sys
from pathlib import Path

def sha(p): return hashlib.sha256(Path(p).read_bytes()).hexdigest()
def link_text(src, dst): return os.path.relpath(dst, src.parent)

def precheck(op, rollback):
    src, dst = Path(op["source"]), Path(op["destination"])
    if not rollback:
        if src.is_symlink() or not src.is_file(): return "源不是普通文件（已经迁过？）"
        if dst.exists() or dst.is_symlink(): return "目标已存在"
        if sha(src) != op["sha256"]: return "源在盘点之后被改过"
    else:
        if not src.is_symlink() or os.readlink(src) != link_text(src, dst): return "旧路径不是本次留的链接"
        if not dst.is_file() or sha(dst) != op["sha256"]: return "目标在迁移之后被改过"

def main(plan, apply, rollback):
    ops = json.load(open(plan))
    bad = [(op["source"], e) for op in ops if (e := precheck(op, rollback))]
    for s, e in bad: print("拒绝", s, "：", e)
    if bad: return 1                                  # 有一项不过，整批都不动
    for op in ops:
        src, dst = Path(op["source"]), Path(op["destination"])
        print("执行" if apply else "预演", "回滚" if rollback else "移动", src, dst)
        if apply and not rollback:
            dst.parent.mkdir(parents=True, exist_ok=True)
            src.rename(dst); src.symlink_to(link_text(src, dst))   # 旧路径留兼容链接
        elif apply:
            src.unlink(); dst.rename(src)
    return 0

sys.exit(main(sys.argv[1], "--apply" in sys.argv, "--rollback" in sys.argv))
```

在假目录上依次跑预演、执行、重复执行、目标被改后回滚、恢复内容后回滚：

```text
$ python3 migrate.py plan.json
预演 移动 notes/draft/context.md notes/_maintenance/context.md
$ python3 migrate.py plan.json --apply
执行 移动 notes/draft/context.md notes/_maintenance/context.md
$ python3 migrate.py plan.json --apply            # 第二次：源已经是链接
拒绝 notes/draft/context.md ： 源不是普通文件（已经迁过？）
$ python3 migrate.py plan.json --rollback         # 目标在迁移后被追加了一行
拒绝 notes/draft/context.md ： 目标在迁移之后被改过
$ python3 migrate.py plan.json --rollback --apply # 内容恢复后
执行 回滚 notes/draft/context.md notes/_maintenance/context.md
```

摘要比对是最严的条件：迁移后正常写入的文件也会被拒绝回滚。这正是想要的结果，有新写入就该人来决定怎么合，不该被脚本覆盖。

## 5. 四层验证：完整性、入口、仓库与运行状态

这次我分别验证四类预期，避免把一个总数当作完成证据。

第一层是内容完整性。普通文件比对摘要；符号链接比对链接目标；目录检查条目类型和映射关系。对无需修改的材料，整理前后字节应一致。对仍在写入的状态文件，不能套用静态摘要结论，需要先处理并发条件。

第二层是入口。旧兼容路径、新导航和代表性外部相对引用分别检查。有条件时按真实使用工具打开 HTML、运行只读命令，确认路径解析的结果。

第三层是 Git 状态。整理前保存各仓库的 HEAD、已跟踪改动和未跟踪文件清单；整理后按原路径核对。本来就有未提交内容，不能把它当成整理制造的新变化，更不能为了得到干净状态而清掉。

第四层是运行状态。仍在运行的任务是否使用旧目录、是否持续写入，需要所有者和进程证据。一个静态扫描器看不到所有打开的文件句柄，也不能自动判断服务已经闲置。

这次文件摘要、兼容入口、导航目标和原 Git 状态都核过，说明文件系统整理做完了；每个项目的服务和功能能不能用，要各自另验。

## 6. 导航与维护：迁移后只保留一个内容维护点

兼容入口解决了旧引用，也容易带来新的困惑：看起来两处都有同一份文件，以后该改哪一处。

我会在总索引说明新的维护位置，并让旧入口只承担兼容作用。过程记录继续记真实目标，新增链接尽量指向维护入口。避免复制两份正文，让它们随着修改逐渐分叉。

兼容链接也应有清单。将来确认旧引用已迁走，可以按清单评估是否移除；没有使用情况证据，就不凭目录看起来重复而删除。

最后留下的应是能回答问题的入口：想看结论去哪里，想核证据去哪里，想继续工作先读什么。目录的层数多少是次要的，读者不用猜哪一份才有效更重要。

## 收尾

以后整理目录，我会挑一份别人已经拿到的旧报告，先把它当作验收样本。按旧路径打开，点进引用，核对看到的是原来那份资料。再从新索引走一遍。

如果从这两头进去，读者都能找到同一份结论，维护者也知道下次只改哪一处，这次搬家才算帮上了忙。
