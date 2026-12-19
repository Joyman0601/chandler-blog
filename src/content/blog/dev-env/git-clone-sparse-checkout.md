---
title: "Git 克隆报 early EOF，检出后又少了几个模块"
description: "一次拉取 RuoYi-Vue-Plus 的排查。浅克隆管历史，部分克隆管对象，稀疏检出管工作目录，最后再找出 Git 为什么要连本机 7890 端口。"
pubDate: 2025-12-20
tags: ["Git", "排查", "开发环境"]
series: "dev-env"
seriesLabel: "Windows 开发环境排错"
---

> 先分清命令停在哪一步。clone 没结束就断线，和 clone 成功但工作目录少了模块，要查的地方不同。

## 一、克隆大仓库时的 `early EOF` 错误

克隆大型仓库（如 Gitee 上的 RuoYi-Vue-Plus）时常见报错：

```text
error: RPC failed; curl 56 Failure when receiving data from the peer
error: 2241 bytes of body are still expected
fetch-pack: unexpected disconnect while reading sideband packet
fatal: early EOF
fatal: fetch-pack: invalid index-pack output
```

日志只能说明传输在预期结束前断掉了。大仓库让我先想到减少本次传输量，至于哪一段连接出了问题，`early EOF` 本身回答不了。

### 解决方案（按推荐顺序）

**1. 浅克隆，减少传输量**

只要最新代码、不需要完整历史时最有效：

```bash
git clone --depth 1 https://gitee.com/dromara/RuoYi-Vue-Plus.git
```

后续若需要补全历史（**必须先 `cd` 进仓库目录**）：

```bash
cd RuoYi-Vue-Plus
git fetch --unshallow
```

> 注意：在仓库外层目录执行 `git fetch --unshallow` 会报
> `fatal: not a git repository`，因为当前目录不是 git 仓库。

**2. 部分克隆，先不下载文件内容**

服务端支持[部分克隆](https://git-scm.com/docs/git-clone)时，`--filter=blob:none` 可以延后获取文件内容。注意 clone 默认还会检出工作树，当前版本要用的文件这时候就可能又取回来了。

```bash
git clone --filter=blob:none https://gitee.com/dromara/RuoYi-Vue-Plus.git
```

> 更正：这一步原来写的是调大 `http.postBuffer` 和 `http.maxRequestBuffer`，两条都不管用。`http.postBuffer` 只管 Git 向服务器 POST 的数据，克隆时大块数据是服务器回的响应，调它没用；`http.maxRequestBuffer` 不是 Git 的配置项。

**3. 换用 SSH 或镜像**

```bash
git clone git@gitee.com:dromara/RuoYi-Vue-Plus.git
```

**4. 检查网络**

`curl 56` 多为丢包/连接被关闭，可尝试有线网络、更稳定的 Wi-Fi 或临时热点。

---

## 二、仓库里有，工作目录里却没有

[稀疏检出](https://git-scm.com/docs/git-sparse-checkout)控制工作目录里出现哪些路径。我把它和浅克隆、部分克隆一起用。下面的目录名要按你检出的分支调整。

```bash
git clone --depth 1 --filter=blob:none --sparse https://gitee.com/dromara/RuoYi-Vue-Plus.git
cd RuoYi-Vue-Plus
git sparse-checkout set --cone ruoyi-admin ruoyi-framework
```

`--sparse` 让克隆完只检出根目录的文件，`set` 再指定要哪些目录。旧写法 `git sparse-checkout init --cone` 已被官方文档标为弃用，现在一条 `set --cone` 就够了。

有些终端主题会显示 `SPARSE`。更可靠的是在仓库里执行 `git sparse-checkout list`，查看自己到底选了哪些目录。

### 常见问题：提示某模块找不到

例如运行时提示 `ruoyi-common/extend/modules` 模块找不到。

先用 `git ls-tree -d HEAD -- 路径` 看当前提交里有没有这个目录。存在但没选中，才值得往稀疏列表里追加。提交里本来就没有的路径，换多少次检出规则也不会出现。

**解决方法**：

```bash
# 方法 1：追加需要的目录（可写完整深层路径），add 在现有列表上追加
git sparse-checkout add ruoyi-common/extend/modules

# 也可以用 set 重列一遍，set 会整体替换列表，原来的目录要一起写上
git sparse-checkout set ruoyi-admin ruoyi-framework ruoyi-common

# 方法 2：彻底关闭稀疏检出，检出全部文件
git sparse-checkout disable

# 方法 3：确认远程分支上是否真的存在该路径
git ls-tree -r origin/5.X --name-only | grep "ruoyi-common/extend/modules"
```

若方法 3 无输出，说明该路径在当前分支上确实不存在（可能版本/目录重构），需确认分支是否正确（如 `5.X`、`master`），用 `git branch -a` 查看分支列表。

---

## 三、Git 推送时的本地代理报错

```text
fatal: unable to access 'https://github.com/.../xxx.git/':
Failed to connect to 127.0.0.1 port 7890 after 2092 ms: Couldn't connect to server
```

这一次连不上的是 `127.0.0.1:7890`。我之前用 `setx` 配过[代理环境变量](/blog/dev-env/windows-proxy-mystery/)，代理程序关掉后，该端口没有服务在听。排查时要把 Git 配置和进程环境分开。

在 Windows CMD 里，我会先查 Git 配置的来源，再看当前窗口的变量。输出可能包含私人代理地址，分享日志前先遮掉。

```bat
git config --show-origin --get-regexp "http.*proxy"
set http_proxy
set https_proxy
```

如果值来自仓库配置，就回这个仓库核对。如果来自用户环境变量，改 Git 的全局配置也清不掉它。确认哪一项已经不用，再在原位置删除，重开终端复查。
---

## 小结

| 场景 | 关键命令 |
|------|---------|
| 大仓库克隆失败 | `git clone --depth 1` |
| 补全历史 | `cd 仓库 && git fetch --unshallow` |
| 只要部分模块 | `git sparse-checkout set --cone 模块...` |
| 追加模块 | `git sparse-checkout add 模块...` |
| 恢复全部文件 | `git sparse-checkout disable` |
| 推送时连接本机失败 | 核对报错端口、配置来源和当前进程环境 |
