# Customers Clawer

抖音、快手本地获客桌面端。支持从关键词、同行主页或直播间启动浏览器采集，保留按平台和方式保存草稿的功能。平台页面和登录状态会影响实际执行结果。

本机[网页后台](http://127.0.0.1:17839/admin/)使用管理员 `admin`，桌面端开发账号为全小写的 `user`。两者分表存储，登录凭据独立。本版本只适配 PC 浏览器，详见[开发环境规则](AGENTS.md)和[服务端启动方式](apps/service/README.md#启动获客控制服务)。

## 桌面端改版

桌面端按 [设计稿](demo/index.html) 提供工作台、平台账号、获客任务、定时任务、线索和设置。本机联调使用软件账号登录，业务记录按软件用户保存在本机。

1. 启动[本机授权服务](apps/service/README.md)，登录桌面端。在「平台账号」添加抖音或快手账号，在 Chrome 官方页面完成登录。
2. 在「获客任务」新建一条手动触达任务，选择已经核验的账号和找客方式，填写来源和目标人数。
3. 点击「开始获客」后，桌面端领取、验签和解密本轮脚本，通过进程管道传给采集组件。任务详情展示服务端脚本版本和任务编号。
4. 手动执行抖音关键词获客时，先检查搜索页。若抖音要求验证，采集暂停，请本人在 Chrome 官方页面处理。状态解除后再核对账号并开始正式采集。可从[中断日志](http://127.0.0.1:17839/admin/#interruptions)查看中断或验证后恢复的任务，详情关联当次脚本请求。
5. 可在「定时任务」保存规则，手动运行一次，或打开设置中的「自动执行定时任务」。通过「线索」查看累计结果。

开发时可在 `apps/app` 执行 `pnpm exec vite` 在浏览器查看原稿的示例记录。真实桌面端从本机数据库读取数据。

| 路径 | 当前职责 |
| --- | --- |
| `apps/app/src` | Vue 桌面端页面 |
| `apps/app/src-tauri` | 本机任务、账号、定时和线索 |
| `apps/app/runner` | 校验发布签名，管理浏览器、风险停止和本机写库 |
| [apps/service/scripts/behaviors](apps/service/scripts/behaviors) | 平台登录、身份解析和获客流程的 TypeScript 源码 |
| [apps/service/scripts/releases/3/programs](apps/service/scripts/releases/3/programs) | 10 份可独立下发的完整 JavaScript 及签名清单 |
| `apps/service` | [授权、脚本签发和网页管理后台](apps/service/README.md) |

## 启动桌面端

安装 Node.js 22.12+、pnpm 9、Go 1.24+、Rust stable 和 [Tauri 2 对应系统的构建依赖](https://v2.tauri.app/start/prerequisites/)。macOS 使用 Xcode，Windows 使用 MSVC 和 WebView2。首次使用 rustup 后若终端找不到 `cargo`，macOS 可执行 `source "$HOME/.cargo/env"`。

```sh
cd apps/app
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm build:web` 构建脚本宿主、会话组件和界面，并复制当前机器的 Node 运行时和依赖到 `runner/dist`。构建机和目标系统及架构须一致。`pnpm build` 在当前系统构建应用，分发签名需在各自的构建环境配置。

## 验证

在 `apps/app` 目录执行以下命令。

```sh
pnpm --dir ../service/scripts/behaviors install --frozen-lockfile
CI=true pnpm test:plugins
CI=true pnpm build:web
CI=true node --test runner/program.test.mjs runner/diagnostics.test.mjs
CI=true cargo check --locked --manifest-path src-tauri/Cargo.toml
```

在仓库根目录执行 `go -C apps/service vet .` 检查服务接口。

## 接入边界

Go 控制服务已实现[软件账号、设备会话、获客授权和管理后台](apps/service/README.md)，支持任务创建、领取、续期、停止和脚本版本管理。服务端配置位于 [apps/service/scripts](apps/service/scripts)，[启动与发布](apps/service/README.md)可独立验证。本机联动版需要控制服务在线。桌面端通过随应用打包的 Go 进程完成登录、续期及脚本领取验签，每次操作领取一个完整入口和所需业务函数，解密后通过管道传给独立的 Node 任务进程。脚本能访问本次浏览器页面，只接受可信发布者签名的代码。桌面端保留授权、身份一致性、风险停止和本地存储校验。可在[脚本库](http://127.0.0.1:17839/admin/#programs)查看发布代码，在[客户端请求](http://127.0.0.1:17839/admin/#requests)核对具体签发记录。

登录使用平台官方网页和独立浏览器资料目录，不是开放平台 OAuth。软件不会导入日常浏览器或其他应用的登录资料。运行数据位于 Tauri 的本地应用目录 `com.customers-clawer.desktop/users/<软件用户 ID>` 中。旧版根目录资料保留原位，不自动分配给新用户，`profiles` 保存平台浏览器资料，`collection.sqlite` 保存本地账号标识、任务和线索，`drafts.sqlite` 保存草稿。SQLite 文件未加密，请保护系统账号，不要共享该目录。

自动回复和自动私信仅能保存为草稿。采集程序不执行对外发送、定时任务或 AI 筛选。Go 服务独立启动，桌面端不会把评论传给它或 MiniMax。
