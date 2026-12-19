---
title: "开发环境排查四则，从 Maven 配置覆盖到终端叠字"
description: "同一个 POM 激活两个 profile，谁的值生效？容器停了去哪找？WSL 怎样打开 Windows 文件？最后看一眼终端里没擦干净的旧字。"
pubDate: 2026-03-06
tags: ["Maven", "Docker", "WSL", "开发环境"]
series: "dev-env"
seriesLabel: "Windows 开发环境排错"
---

> 四个问题可以分开读。第一个最容易被命令行顺序误导，把 dev 和 local 的位置调换，最后读到的数据库地址可能完全没变。

## 一、Maven 同时勾选 dev 和 local 会有影响吗？

Maven Profile 是一套独立的构建配置块，常见的有 `dev`（开发）、`local`（本机调试）、`prod`（线上）：

```xml
<profiles>
  <profile>
    <id>dev</id>
    <properties><db.url>jdbc:mysql://localhost:3306/devdb</db.url></properties>
  </profile>
  <profile>
    <id>local</id>
    <properties><db.url>jdbc:mysql://localhost:3306/localdb</db.url></properties>
  </profile>
</profiles>
```

**同时启用多个 profile 会怎样？**

```bash
mvn clean package -Pdev,local
```

上面的两个 profile 在同一个 POM 里。按 [Maven 的 Profile Order 规则](https://maven.apache.org/guides/introduction/introduction-to-profiles.html)，同名属性取后定义的值。想亲眼确认，可以分别用 `-Pdev,local` 和 `-Plocal,dev` 运行 `mvn help:effective-pom`，在两份结果里找 `db.url`。

| 情况 | 结果 |
|------|------|
| 两个 profile 设不同属性 | 都保留 |
| 两个 profile 设相同属性（如 `db.url`） | POM 里后声明的覆盖先声明的；上例中 `-Pdev,local` 和 `-Plocal,dev` 结果都是 `localdb` |
| 不同依赖版本差异大 | 可能编译成功但运行异常 |

构建要不要同时启用两组配置，取决于它们是不是有意组合使用。如果我只是想让已经打好的 Spring Boot 包在开发环境运行，我会单独指定 Spring 的运行时 profile。

```bash
java -jar app.jar --spring.profiles.active=dev
```

---

## 二、昨天的容器在 docker ps 里消失了

先别急着重新创建。`docker ps` 默认只列正在运行的容器，已经退出的实例要把范围放宽才能找到。

```bash
# 所有容器（运行 + 停止）
docker ps -a

# 只看已停止（Exited）的
docker ps -a --filter status=exited

# 把 my-app 换成上一条命令列出的容器名
docker inspect --format '{{.State.Status}} {{.State.ExitCode}}' my-app
docker logs --tail 50 my-app
```

找到 `Exited`，说明容器还在，先看退出码和最后几行日志。连 `-a` 都找不到时，再核对当前连接的 Docker 环境，以及启动时有没有指定退出后自动删除。

---

## 三、WSL 中访问 Windows 本地文件

默认挂载下，我找 Windows 文件会先把盘符变成小写，再放到 `/mnt/` 后面。比如资源管理器里看到的 E 盘，在 WSL 里从 `/mnt/e` 找起。

| Windows 路径 | WSL 路径 |
|--------------|----------|
| `C:\Users\你\Desktop` | `/mnt/c/Users/你/Desktop` |
| `E:\data\test.txt` | `/mnt/e/data/test.txt` |

```bash
ls /mnt/c                       # 列出 C 盘
cd /mnt/c/Users/你/Desktop       # 进入桌面
explorer.exe .                  # 在当前目录打开 Windows 资源管理器
```

**反向访问**（Windows 看 WSL 文件）：资源管理器地址栏输入 `\\wsl$`，可看到各发行版的 Linux 文件系统。

**路径互转**：

```bash
wslpath -w /mnt/d/Projects/MyApp        # WSL → Windows: D:\Projects\MyApp
wslpath "C:\Users\你\Desktop"            # Windows → WSL: /mnt/c/Users/你/Desktop
```

> 注意：在 `/mnt/c` 频繁读写大量小文件会比 WSL 自身 ext4 慢；不要改 `/mnt/c/Program Files` 等系统目录。

---

## 四、管理员模式 CMD/PowerShell 与流式输出「行重叠」

现象：在管理员模式终端里看流式输出，输出行重叠、闪烁、覆盖错乱。管理员模式下代理表现也不一样，那是另一个问题，见 [Windows 代理之谜](/blog/dev-env/windows-proxy-mystery/)。

有些命令行程序会先用回车 `\r` 把光标移回行首，再用 `\x1b[K` 清除行尾。新一帧比上一帧短时，只回行首、不清掉后面的字，旧字就留住了。下面是现象示意。

```text
我
我懂
我懂了
我懂了我懂你...   ← 每次少清几位旧内容
```

我会先在 Windows Terminal 和原来的窗口里各跑一次相同命令，固定权限和窗口宽度。换宿主就恢复，优先看终端对控制序列的支持。两个窗口都叠字，再看程序是否只发了回车，以及长行换行后光标回到了哪一行。

VS Code 和 IDEA 的内置终端当时也能正常显示。这个对照比直接改全局控制台设置更容易还原，尤其是「以管理员身份运行」恰好还换了窗口的时候。
