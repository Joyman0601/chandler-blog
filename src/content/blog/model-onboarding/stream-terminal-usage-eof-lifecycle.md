---
# import-articles-sha256: c5efbec4a13daa034b76c5120ff233e19902b02ccce23c125c2a3b8784ba6b8a
# Imported by scripts/import-articles.mjs from posts/model-onboarding/stream-terminal-usage-eof-lifecycle.md
# Source date: 2026-11-01
title: "流式输出完了，网关还要等什么"
description: "终端已经显示完整内容，连接还挂着，收到终态就关又可能截掉最后半行用量。让 HTTP 假上游模拟慢传用量和持续发送保活注释，检查客户端在什么条件下才会退出。"
pubDate: 2026-11-01
tags: ["Go","API 网关","错误处理","测试设计","回归测试"]
series: model-onboarding
seriesLabel: "模型接入"
---

> 一句话总结：这条链路收到正常 EOF 就结束读取。如果上游迟迟不断开，要等业务终态和完整有效的用量都到齐，才开始算空闲宽限。

## 0. 关早了少记用量，关晚了用户一直等

我处理过一轮流式回归。终端里最后一个字都出来了，连接还挂着。可要是收到业务终态就立即返回，慢一点到达的用量又会被截掉。

两种现象都像该调超时。把最后几条消息按顺序摆出来，才发现问题在于从哪一条开始计时，以及谁来通知还在发保活的协程退出。

下面只讨论当时这条链路的收尾约定。SSE（Server-Sent Events，服务端发送事件）规定了事件怎么分隔，是否需要等用量由应用决定。

## 1. 四个信号，各回答一个问题

| 信号 | 表示什么 | 不能据此推出什么 |
|---|---|---|
| 业务终态 | 按应用协议，生成阶段结束 | TCP 已关闭、用量一定完整 |
| 有效用量 | 已取得契约认可的计量数据 | 后面没有其他有效尾帧 |
| EOF | 响应体已经读完 | 一定是正常业务成功 |
| 保活 | 连接仍可传输或避免空闲断开 | 业务有进展、用量已经到齐 |

SSE 用空行划分事件，冒号开头的行是注释；注释本身不是业务数据。[HTML 标准的事件流解释规则](https://html.spec.whatwg.org/multipage/server-sent-events.html#event-stream-interpretation)

应用还要继续解析事件里的内容，识别自己的终态和用量。标准规定的事件边界，与应用定义的「可以结算了」，也不是同一层。

## 2. 完成通知不能被某一个协程吃掉

一个典型实现有读取协程、主控制循环和保活协程。读取结束后发一个 stop 值，主循环和保活都在收。看起来都订阅了结束，实际上普通 channel 上的一次发送只会被一个接收方消费。

如果保活先拿到通知，主循环可能继续等待；如果主循环拿到通知，保活又可能迟迟不退出。共享一个名字叫 stop 的通道，不代表具备广播语义。

下面是一个能跑的对照。两个观察者各等 100 毫秒，先用一次发送通知，再换成关闭通道：

```go
func watch(name string, done <-chan struct{}, wg *sync.WaitGroup) {
	defer wg.Done()
	select {
	case <-done:
		fmt.Println("  ", name, "收到结束")
	case <-time.After(100 * time.Millisecond):
		fmt.Println("  ", name, "没收到，还在等")
	}
}

// 关闭可以广播；sync.Once 保证 EOF 和读错误两条路径都调用也只关一次
type doneSignal struct {
	once sync.Once
	ch   chan struct{}
}

func (d *doneSignal) Close() { d.once.Do(func() { close(d.ch) }) }

func main() {
	var wg sync.WaitGroup
	stop := make(chan struct{})
	wg.Add(2)
	go watch("主循环", stop, &wg)
	go watch("保活", stop, &wg)
	stop <- struct{}{} // 错误：一次发送只被一个接收方拿走
	wg.Wait()

	d := &doneSignal{ch: make(chan struct{})}
	wg.Add(2)
	go watch("主循环", d.ch, &wg)
	go watch("保活", d.ch, &wg)
	d.Close() // 读到 EOF
	d.Close() // 读错误路径也调了一次，不会 panic
	wg.Wait()
}
```

我连跑三次，输出都一样：前半段只有一个观察者收到，后半段两个都收到。我这台机器上每次都是后启动的保活抢到，语言并不保证是谁，这正是竞争消费：

```text
   保活 收到结束
   主循环 没收到，还在等
   保活 收到结束
   主循环 收到结束
```

我现在会区分事件通知和生命周期关闭。读取完成用专属信号，所有观察者只读；实际停止工作由明确的取消路径负责。关闭通道可以广播，但关闭权应唯一，不能让多个协程各自尝试关闭。

还要看等待依赖：如果「读取完成」要等一个仍在等待的保活协程退出，读取明明已经 EOF，也会被后者拖住。通知应该在真正的读取结束点发出，资源汇合另行完成。

这些是并发设计判断，不是看到某个 channel 就机械替换。已有实现可能使用 context、WaitGroup 或其他协调方式，关键仍是信号不会被竞争消费，也不会产生循环等待。

## 3. 宽限从完整有效的业务事件开始

假设终态先到，接着只收到半行用量。这时候就启动一段很短的宽限，网关有机会在剩下半行到达之前关掉连接。文本看起来完全正常，用量却可能归零，缓存明细也没了。

这条链路的计时条件是「见过业务终态」和「解析出完整、有效的用量」同时成立。哪一项后到，就等哪一项。后面若仍有有效的业务尾帧，可以更新进展时间。注释、空行和本地保活都不算新进展。

正常 EOF 又是独立的结束入口。上游已经关掉响应体，没有必要为了凑满宽限继续空等。读错误、取消、回调停止和 panic 也需要各自正确释放响应体与协程。

无用量时怎么办必须有契约。有些协议允许无用量结束，有些要继续等 EOF 或原超时。不能因为没收到收费依据，就把整个请求改成永远等待。

## 4. 让假上游一直不发 EOF

拿一段字符串当响应，在最后放上终态和用量，测试很容易过。因为字符串一读完就有 EOF，连只会等 EOF 的实现也能过。

我想验的是另一件事。上游不肯关，网关能不能自己结束？让本地 HTTP 服务发完终态和用量就 Flush，之后每隔一会儿只发一条注释。只有请求的 context 取消，handler 才退出。

![假上游发业务终态与完整用量，再持续发送注释、保持响应体不 EOF；网关应在应用宽限结束后返回，假上游观察到取消后退出 handler](figures/stream-terminal-usage-eof-lifecycle-hanging-fixture.svg)

下面用 `httptest` 写这个夹具。`readUntilSettled` 代表被测函数，示例给它 100 毫秒的宽限，用两次等待分别检查它有没有返回、上游有没有看到取消。

```go
func TestEndsAfterGraceWithoutEOF(t *testing.T) {
	canceled := make(chan struct{})
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f := w.(http.Flusher)
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"done\":true,\"usage\":{\"in\":3,\"out\":5}}\n\n")
		f.Flush()
		tick := time.NewTicker(20 * time.Millisecond)
		defer tick.Stop()
		for {
			select {
			case <-r.Context().Done(): // 只有网关断开，handler 才退出
				close(canceled)
				return
			case <-tick.C:
				fmt.Fprint(w, ": ping\n\n") // 有字节，没有业务进展
				f.Flush()
			}
		}
	}))
	defer up.Close()
	defer up.CloseClientConnections() // 先于 Close 执行：被测函数挂住时，Close 也不会跟着卡死

	got := make(chan string, 1)
	go func() { u, _ := readUntilSettled(up.URL, 100*time.Millisecond); got <- u }()
	select {
	case u := <-got:
		if u != `{"in":3,"out":5}` {
			t.Fatalf("用量丢了: %q", u)
		}
	case <-time.After(time.Second):
		t.Fatal("1 秒内没返回")
	}
	select {
	case <-canceled:
	case <-time.After(time.Second):
		t.Fatal("上游没观察到取消")
	}
}
```

`httptest.Server.Close` 会等所有在途请求结束，handler 又只在请求取消时退出。被测函数要是一直不断开，测试会卡在 `Close` 里，看不到失败信息；所以先断开客户端连接。

我按第 3 节的规则写了一个最小读取函数，这个测试约 100 毫秒返回，用量完整，上游观察到取消，带 `-race` 连跑 20 次都通过。再把被测函数换成只等 EOF 的写法，测试在 1 秒处失败，报「1 秒内没返回」。夹具能区分这两种实现，才说明它测的是主动收尾。

## 5. 慢传用量要故意晚于短宽限

为了抓提前截断，我会把用量行分多段写出，每段之间等待。总传输时间超过夹具设置的短宽限，让错误实现有机会在半行时结束。

固定预期包括输入、输出、缓存命中和缓存创建明细。仅断言「总 token 大于零」，可能放过丢失某个明细字段的实现。

还要给每个宽限配置留独立预期。默认值按需求字面值验证，禁用配置按原有语义验证；不能让测试同时从被测配置读取实际值和 expected，改坏常量仍一起变绿。

历史回归曾用去掉用量前置条件的最小变异，触发慢传数据归零；恢复竞争消费的完成通知，又触发 EOF 延迟。它们证明对应断言能抓目标缺陷，不证明所有真实供应商的尾部行为已覆盖。

## 6. 哪些信号要交叉测试

| 夹具 | 重点预期 |
|---|---|
| 正常 EOF，保活开与关 | 都及时返回，内容不丢 |
| 终态、完整用量、不 EOF | 按应用宽限结束，上游取消 |
| 终态、没有用量 | 按已约定的无用量规则处理 |
| 终态后迟到用量 | 完整解析后再进入宽限 |
| 用量半行慢传 | 不截断输入、输出和缓存明细 |
| 宽限期间只有注释 | 不无限延长业务空闲时间 |
| 有效尾帧或慢业务回调 | 按实际业务处理完成时刻计时 |
| 禁用、负值或热更新 | 符合配置契约，在途请求语义明确 |
| 取消、读错、panic | 响应体和自有协程收尾 |

重复运行用于发现竞争，但重复次数不等于独立覆盖数。一个场景跑很多轮，应报告为「这个场景的重复检查」，不能混进新场景数量背书。

时间断言也需要合理余量。负载较高时出现一次超限，要保留失败，判断是应用行为还是调度噪声；单独重跑通过不能直接删除第一次证据。更好的证明是目标变异稳定失败，候选在同样条件下满足宽容区间。

## 7. 收尾之后，还有账务边界

读取器保留了 usage，只证明数据到达了该层。后续 handler 是否传入正确结算入口、缓存明细是否选对价格角色、失败费用怎样处理，都需要另外核账。

同样，本地悬挂上游通过，只能说明夹具覆盖的状态机成立。生产是否运行对应版本、配置是否同步、真实供应商是否发送另一种尾帧，不由本地测试总数证明。

## 收尾

这轮回归里我最想保留的是两条看起来有点别扭的用例。一条让上游不停地发字节，网关仍该退出。另一条让最后半行用量迟迟不到，网关却得等它。两条放在一起，才能看出代码究竟在等什么。

长请求在传输途中超时，见[长非流式请求与 CDN 超时](/blog/billing-regression/cdn-524-long-non-stream/)。收到用量后怎样追到结算，见[长请求计费生命周期](/blog/billing-regression/long-request-lease-durable-settlement/)。
