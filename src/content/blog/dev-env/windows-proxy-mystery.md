---
title: "同一台 Windows，为什么换个终端就能连上 API"
description: "普通窗口连不上，管理员窗口却能用。把那次没记全的现场拆开，看系统代理、进程环境和 Java 客户端各能解释哪一段。"
pubDate: 2026-01-18
tags: ["Windows", "代理", "网络", "开发环境"]
series: "dev-env"
seriesLabel: "Windows 开发环境排错"
---

> 我至今没能复现这次差异。最想补的一条记录，是当时两个窗口各自拿到了什么 HTTPS 代理变量。

## 当时记下的现象

- **普通模式** CMD/PowerShell/IDEA：必须开代理（Clash）才能和外部 API 对话，否则一直 `retrying`。
- **管理员模式**：不开代理、不设 `setx` 也能正常对话。
- 更诡异：普通模式下 `echo %http_proxy%` **为空**，`netsh winhttp show proxy` 也显示「直接访问」，却依然连不上。

---

## 一、Windows 的三层代理体系

很多人以为代理只有一处开关，其实 Windows 有**三套互相独立**的代理机制：

| 层级 | 控制位置 | 谁在用 | 与 `netsh winhttp` 同步 |
|------|---------|--------|------------------------|
| **WinINET 代理** | 控制面板 → Internet 选项 → 连接 → LAN 设置 | IE、Chrome、绝大多数桌面程序 | 不同步 |
| **WinHTTP 代理** | `netsh winhttp show/set proxy` | Windows Update、部分命令行/服务 | 就是这一层 |
| **环境变量代理** | `http_proxy` / `https_proxy` | curl、Python、Go 等命令行工具和运行时（各自约定是否读取） | 不同步 |

Java 默认不在这三层里。它既不读 WinINET 系统代理，也不读 `http_proxy` 环境变量，代理要靠启动参数指定：

- `-Dhttps.proxyHost=127.0.0.1 -Dhttps.proxyPort=7890`（HTTP 请求用 `http.` 开头的同名参数）；
- 或 `-Djava.net.useSystemProxies=true`，让 Java 去读系统代理设置。这个开关默认是 `false`。

> 更正：这张表原来把 Java 同时列进了 WinINET 和环境变量两层，两处都不对。依据是 Oracle 的 Java 网络属性文档：`http.proxyHost` 等默认为空，`java.net.useSystemProxies` 默认为 `false`。

关键结论：**这三层互不同步**。`netsh winhttp` 显示「直接访问」、环境变量为空，并不代表没有代理在生效——可能是 **WinINET 层**或 TUN 模式（代理软件建一块虚拟网卡，在网卡层接管流量）在拦截流量。

---

## 二、为什么环境变量为空却仍被代理影响

如果用过 Clash / V2RayN 等工具，它的「系统代理」开关可能：

1. **写 WinINET 注册表**（旧版 Clash for Windows）：

```bash
reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings" /v ProxyEnable
reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings" /v ProxyServer
```

若返回 `ProxyEnable=0x1`、`ProxyServer=127.0.0.1:7890`，说明 WinINET 层代理已启用，且**只对当前用户生效**。

2. **使用虚拟网卡转发选定流量**。哪些连接会经过它，还取决于路由和软件规则。只看控制面板，缺了这部分信息。

## 三、LAN 设置里少一个勾，能说明什么

我原先把「LAN 设置没勾但能上网」直接判成了 TUN。这个判断漏掉了最简单的可能，目标地址本来就能直连。

我会把控制面板当成一条线索，另看客户端自己的代理配置、虚拟网卡开关和同一时刻的连接日志。只有这几份记录指向同一条请求，才知道这个开关到底影响了谁。

## 四、为什么管理员模式行为不同（我的推测，未复现验证）

当时我的解释是「管理员账户不继承普通用户的代理设定，所以直连出网」。这个解释站不住：

- 用 UAC「以管理员身份运行」时，通常还是同一个用户，只是拿到了提权后的令牌。`HKCU` 下的 WinINET 设置是同一份。
- 虚拟网卡可能影响两边的连接。具体哪些请求被转发，还得看当时的路由和进程规则。

我之前用 `setx` 设过指向本机的代理，也在[Git 那次排查](/blog/dev-env/git-clone-sparse-checkout/)里清理过它。已经打开的进程和后来启动的进程，可能拿着不同时间的环境副本。是否提权本身说不清这件事。

这个猜测有一个明显的薄弱点。两项代理变量原本一起设置、一起清理，我只记下了 `http_proxy` 为空，却没有同时记下 `https_proxy`。也没有当时的进程环境快照能证明普通窗口还带着旧值。

要验证这个猜测，可以在两种模式下使用相同的客户端，分别留下这些记录。

1. 退出代理软件，确认本机 7890 端口没有进程在监听，记下状态。只关「系统代理」和 TUN 开关不够：进程还在监听的话，残留变量照样走得通。
2. 普通终端和管理员终端各跑一次 `whoami`、`set | findstr /i proxy`，确认用户和环境变量是否相同。按上面的推测，普通终端会多出一条 `https_proxy`。
3. 两个终端用同一条命令访问外部接口，例如 `curl -v https://目标地址`，看连接的是哪个 IP、是否经过 `127.0.0.1:7890`。
4. 再访问一个回显出口 IP 的服务，对比两边的实际出口。
5. 打开代理软件的连接日志，看两次请求有没有经过它。

两边出口相同也可能共用同一段代理，不能据此判定直连。如果进程环境相同，下一步再比客户端配置和连接记录。

---

## 五、本地接口为什么会报外部 HTTPS 握手失败

一个相关现象：本地接口（如 `/api/rag/ask`）开 VPN 时报
`Remote host terminated the handshake`（TLS 握手被中断）。

链路其实是：

1. Postman 调本机 `localhost:19090/api/rag/ask`；
2. Spring Boot 在内存里做 embedding 检索；
3. Spring Boot 调外部大模型的 HTTPS 地址，这一步要看 Java 客户端的实际网络路径；
4. Spring Boot 把答案返回给 Postman。

这里有两条连接。Postman 能到本地接口，只验证了第一条。要解释第二条的握手失败，还得看发起外部连接的是哪个 Java 客户端、它用的代理设置和对应时刻的异常链。握手中断本身不足以认定代理软件就是原因。

## 六、下次我会在两个 CMD 窗口各留一份记录

```bash
# 查 WinHTTP 层
netsh winhttp show proxy

# 查 WinINET 层（用户级系统代理）
reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings" /v ProxyEnable
reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings" /v ProxyServer

# 查环境变量
echo %http_proxy%
echo %https_proxy%
```

把上面几项和 `whoami`、启动时间、实际客户端版本放在一起。PowerShell 里要用环境变量提供程序读这两个值。贴出记录之前记得隐藏地址和账号。

如果只能再做一次对照，我会先在同一权限下重开一个窗口。新旧窗口已经不一样，就先查进程继承到的环境。只有两边一致，才值得单独改变权限再测。
