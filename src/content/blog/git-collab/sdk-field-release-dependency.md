---
# import-articles-sha256: f7309a506bf78405a0a3bb37943825c8ede5626ded11aa433362a99975ba7ec4
# Imported by scripts/import-articles.mjs from posts/git-collab/sdk-field-release-dependency.md
# Source date: 2026-10-29
title: "SDK 加了字段，为什么执行器还按旧规则跑"
description: "网关发出的 JSON 已带新配置，旧版执行器却能顺利解码并忽略它。用一组本地发版模拟，拆开依赖替换、发布清单、解码测试和实际产物之间的差别。"
pubDate: 2026-10-29
tags: ["Go","多仓库","Code Review","测试设计","协作"]
series: git-collab
seriesLabel: "Git 与协作"
---

> 一句话总结：新字段要在接收端直接断言。再用发版时选择的 SDK 跑构建和测试，确认执行器真正读到了发送方写下的值。

## 0. 请求成功了，配置去哪儿了

一次跨仓修复里，网关要把新的错误隔离规则发给任务执行器。共享 SDK（软件开发工具包）加了字段，网关填好值，JSON 也发出去了。执行器没报解码错误，处理上游错误时却仍按旧规则走。

执行器发布时用的是旧 SDK。直接在代码里访问新字段，旧结构体通常过不了编译。只通过 JSON 接收配置，旧结构体却可能安静地把那一项跳过去。

线上问题来自当时的提交说明。我核对了新增字段、下游升级和解码测试的代码差异，也回看了保存的本地发版模拟。下面用改写过的例子把这两种失败分开。

## 1. JSON 兼容，不等于新语义已经生效

Go 的 `encoding/json` 提供了拒绝未知字段的显式选项。使用普通解码方式时，发送方增加字段，并不会自动迫使旧接收方升级。严格解码的行为可查[官方文档](https://pkg.go.dev/encoding/json#Decoder.DisallowUnknownFields)。

下面的例子模拟一个新发送方和旧消费者。字段名为本文自编，程序只使用标准库：

```go
package main

import (
    "encoding/json"
    "fmt"
)

type OldConfig struct {
    Limit int `json:"limit"`
}

type NewConfig struct {
    Limit         int  `json:"limit"`
    SeparatePools bool `json:"separate_pools"`
}

func main() {
    wire := []byte(`{"limit":4,"separate_pools":true}`)
    var old OldConfig
    var current NewConfig
    if err := json.Unmarshal(wire, &old); err != nil {
        panic(err)
    }
    if err := json.Unmarshal(wire, &current); err != nil {
        panic(err)
    }
    fmt.Printf("old limit=%d\n", old.Limit)
    fmt.Printf("new separate_pools=%t\n", current.SeparatePools)
}
```

旧消费者读到了它认识的限额，整个解码成功；新增开关没有进入它的结构体。协议层面允许这种演进，但业务要求可能已经变了。

因此，需要分别回答两个问题：旧消费者能否继续运行，新行为是否必须由所有消费者同时支持。前一个答案为「能」，不能代替后一个答案。

也不能把全局启用严格解码当作唯一修法。滚动升级时，新旧进程并存是正常情况。是否拒绝新字段、增加协议版本、显式协商能力，或者先升级消费者，都要按兼容契约选择。这里的最低要求，是把旧消费者忽略字段的结果明确写出来。

## 2. 本地替换让两个不同问题看起来像一个

多仓开发常把依赖指向兄弟目录，方便同时修改接口两侧。假设有这样一份通用配置：

```go
require example.org/task-sdk v1.2.0

replace example.org/task-sdk => ../task-sdk
```

`require` 中记录的版本，与本地真正使用的源码可能不同。`replace` 可以用本地目录替换模块内容，这是 Go 模块机制本身的行为，见[模块参考](https://go.dev/ref/mod#go-mod-file-replace)。

在这台机器上，兄弟目录已经有新字段，即使 `require` 还写着旧版，本地也能通过。换到发布机，得看脚本到底把什么放进了 `../task-sdk`，有没有改写替换规则，什么时候生成 `vendor`。看到 CI 三个字，猜不出用了哪一份源码。

我会把声明版本、实际依赖和打包时的输入分别记下来。

| 组合 | 要证明什么 |
|---|---|
| 本地多个仓库的工作版本 | 开发中的接口两侧可以协作 |
| 清单锁定的依赖版本 | 将要发布的代码包含必需变更 |
| 持续集成检出的版本 | 自动检查使用了预期的依赖 |
| 最终二进制中的依赖 | 交付产物与前面的记录一致 |

这几行可能恰好一致，也可能不同。写成一行「SDK 已升级」会丢掉最有价值的信息。

## 3. 从字段出发，列全编码方和解码方

审查时我会从新字段出发画一条数据路径：谁创建它，谁序列化，经过哪些缓存或队列，谁解码，最终哪个分支读取它。

HTTP（超文本传输协议）接口只是其中一种传输方式。JSON 还可能被写进数据库、缓存或任务消息。另一个进程从历史消息恢复任务时，也可能成为消费者。

对应的检查表应该按消费者列，而不是按修改文件列：

| 消费者 | 使用共享类型的方式 | 最低验证 |
|---|---|---|
| 网关 | 直接构造包含新字段的结构体 | 按发布依赖编译 |
| 任务执行器 | 解码远端配置 | 新字段解码后值正确 |
| 恢复或重放程序 | 读取持久化消息 | 新旧消息各有明确结果 |
| 旁路工具 | 只关心少量旧字段 | 明确允许忽略哪些信息 |

表里的后两行是通用排查方向，不表示这次事故涉及这些程序。列清单的目的，是主动找出可能没有改源码、却已经受到协议变化影响的一方。

对每个消费者，再记录其依赖版本是否包含字段变更。在线性或保留祖先关系的历史中，可以用 `git merge-base --is-ancestor` 检查包含关系。压缩合并或挑选提交会改变祖先关系，这时需要核内容和行为，不能只靠提交哈希判定。

## 4. 解码夹具直接断言新字段

原来的接口测试可能只断言请求成功，以及某个旧字段值正确。这样的用例对新增字段没有约束，旧版 SDK 同样能通过。

这次下游修复在配置响应夹具里加入新字段，并直接断言解码后的值。引用该字段的测试在旧类型下会编译失败，也就不会再默默忽略这次依赖升级。

下面这个表驱动测试演示第一层：同一个解码函数，喂新消息和旧消息，各自给出独立写下的期望值。结构体字面量里直接写了 `SeparatePools`，SDK 版本旧了就编译不过：

```go
func TestDecodeConfig(t *testing.T) {
	for _, tc := range []struct {
		name, wire string
		want       sdk.Config
	}{
		{"新消息", `{"limit":4,"separate_pools":true}`, sdk.Config{Limit: 4, SeparatePools: true}},
		{"旧消息", `{"limit":4}`, sdk.Config{Limit: 4}}, // 约定：缺省时不隔离，沿用旧行为
	} {
		t.Run(tc.name, func(t *testing.T) {
			var got sdk.Config
			if err := json.Unmarshal([]byte(tc.wire), &got); err != nil {
				t.Fatal(err)
			}
			if got != tc.want {
				t.Errorf("解码得到 %+v，期望 %+v", got, tc.want)
			}
		})
	}
}
```

我更倾向于保留两层验证：第一层断言新字段确实解出来，第二层验证它驱动的行为。例如，在本文的虚构例子里，不能只看 `SeparatePools` 为真，还要检查两个资源池是否按新规则隔离。

旧消息也需要独立预期。字段缺省时继续沿用旧行为，还是拒绝执行，应由兼容要求决定。测试不要从当前实现里读取默认值再当答案，否则实现和测试可能一起错。

最小验证矩阵可以这样写：

| 发送内容与消费者 | 预期 |
|---|---|
| 新消息、新消费者 | 新字段被读取，新行为生效 |
| 旧消息、新消费者 | 按约定的缺省行为处理 |
| 新消息、旧消费者 | 记录实际兼容结果，限制不安全组合 |
| 只升级本地目录，发布仍锁旧版 | 发布预检或目标测试明确失败 |

这和[守卫测试的三个要求](/blog/testing/guard-tests-three-rules/)是一件事：测试需要识别错误组合，失败位置还必须能说明它在守什么。

## 5. 按发布入口复现，能区分三种失败

保存下来的发版模拟很有帮助。它没有只跑一次本地构建，而是比较了不同依赖组合：

| 组合 | 当时的实际结果 | 能得出的结论 |
|---|---|---|
| 本地依赖较新，清单仍锁旧版 | 版本一致性预检失败 | 本地组合不能直接当发布组合 |
| 本地依赖退回清单版本 | 预检通过，编译报告缺少新字段 | 清单版本不满足源码要求 |
| 清单和依赖更新到兼容版本 | 预检与构建通过 | 这组本地发布输入可构建 |

第一行连版本检查都没过。第二行终于让发布输入彼此一致，反而暴露出旧依赖缺字段。第三行证明这组本地输入可构建，线上究竟运行哪一版，还得查产物。

没有现成发版脚本时，可以在临时 worktree 做一份简化对照。下面用 Bash，在副本里关闭工作区覆盖、去掉这一条本地替换，再按模块模式运行。若真实发布使用 `vendor`，还得单独跑项目原来的打包步骤。

```bash
(
  set -eu
  tmp=$(mktemp -d)
  echo "预检副本 $tmp/precheck"
  git worktree add --detach "$tmp/precheck" HEAD
  (
    cd "$tmp/precheck"
    export GOWORK=off
    go mod edit -dropreplace=example.org/task-sdk
    go list -mod=readonly -m example.org/task-sdk
    go build -mod=readonly ./...
    go test -mod=readonly ./...
  )
  # 只清理由本次命令新建且预检成功的副本，失败时保留现场
  git worktree remove --force "$tmp/precheck"
  rmdir "$tmp"
)
```

我用一个本地文件代理（`GOPROXY=file://...`）模拟了发版：代理上只有不带新字段的 `v1.2.0`，兄弟目录里已经加了字段。结果如下：

```text
本地（带 replace）
  go test ./...  → ok
预检（去掉 replace）
  go list -m
    → example.org/task-sdk v1.2.0
  go build ./... → 通过
    （新字段只在测试里引用）
  go test ./...
    → unknown field SeparatePools
      in struct literal of type
      sdk.Config  [build failed]
发布 v1.3.0，go get 后再跑
  → 新消息、旧消息两个子测试都 PASS
```

中间那行值得注意：消费方的业务代码不直接引用新字段时（本文的情形就是只经 JSON 接收），`go build` 是绿的，只有引用了字段的测试会挡住旧版本。所以预检里要跑 `go test`，测试里要有第 4 节那种直接断言新字段的用例。

如果项目使用 `vendor`，还要核生成步骤。它是依赖源码的一份快照，旧快照不会因为兄弟仓改了就自动更新。Go 会检查部分清单一致性，但不能替代对实际构建过程的核对，见[官方 vendoring 说明](https://go.dev/ref/mod#vendoring)。

在排查副本里，可以记录 `go env GOWORK`、`go list -m -json` 的结果，以及 `go version -m` 输出的产物模块信息。它们分别帮助确认工作区影响、模块选择和二进制元数据。具体能读到什么，要以实际构建方式为准。

## 6. 持续集成状态要读到步骤层

CI（持续集成）显示失败，也不代表新字段已经被测试发现。流程可能在检出依赖、读取凭证或启动执行环境时就停了，编译和测试根本没开始。

反过来，一个绿色任务如果只检查格式，也无法证明发布依赖正确。判断检查是否有效，需要找到负责这项契约的具体步骤，看它是否执行、用了什么版本、产生了什么结果。

本地执行发布脚本，能补上对构建输入的验证；它不能代替托管平台上的真实运行状态。我会把「本地模拟通过」和「远端检查已执行」写成两个结论，避免自动化的图标掩盖证据缺口。

## 收尾

如果发布前只来得及补一条用例，我会把新字段设成一个和缺省值不同的值，让执行器解码，再直接断言这个值。然后把依赖换回旧版，看看它会在编译时失败，还是在解码后读到缺省值。

最后把用例跑过的 SDK 版本和构建产物里的版本放在一起。两者对不上，本地那次成功就解释不了线上行为。
