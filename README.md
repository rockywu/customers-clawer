# Customers Clawer

抖音、快手本地获客桌面端。支持从关键词、同行主页或直播间启动浏览器采集，保留按平台和方式保存草稿的功能。平台页面和登录状态会影响实际执行结果。

## 桌面端改版

新布局已接入 `apps/app`，按 [桌面端设计稿](demo/index.html) 实现六个页面、详情抽屉和表单。打开浏览器预览可使用原稿的示例记录。

```sh
cd apps/app
pnpm exec vite
```

macOS 的界面验收包使用 `vite build --mode layout` 打包，可在软件登录后查看同一组示例。新界面的账号、任务、定时、线索和设置尚处于 UI 阶段，表单和开关的修改只在当前页面会话中生效。旧版采集操作如下。

## 旧版使用

1. 启动[本机授权服务](apps/service/README.md)，登录软件账号。本机安装 Google Chrome。选择平台和找客方式，点击“授权抖音账号”或“授权快手账号”，在官方网页完成登录。也可以直接开始获客，首次登录后自动继续。
2. 输入关键词或来源链接，选择“仅采集，手动触达”，设置目标人数。评论关键词可留空，填写多个时匹配其中任意一个。
3. 点击“开始获客”。软件会打开独立的 Chrome 窗口，重新核验账号并读取来源。“最近核验”表示最近一次成功核验的账号，不保证当前在线。切换账号后请先单独重新核验。
4. 查看进度或点击停止。下拉列表可回看本平台最近 100 条任务和授权记录。结果按任务内不同用户计数，展开可复制昵称、评论、主页与来源。另起任务可能再次收录同一用户。

每个平台一次运行一个任务，登录等待上限 5 分钟，采集上限 1 小时。采集中出现平台验证会中断任务。抖音关键词任务触发验证后，再次开始获客时会先打开搜索页，等待本人完成验证，确认结果出现并重新核验账号后再开始采集。已保存的线索保留在本机，重启后不会自动续跑。关闭软件会结束本次执行。请勿在采集时手动操作任务窗口。

| 路径 | 当前职责 |
| --- | --- |
| `apps/app/src` | Vue 3 授权、任务、线索和草稿界面 |
| `apps/app/src-tauri` | Rust / Tauri 2 桌面端，校验输入，管理任务进程，读取本地记录 |
| `apps/app/plugins` | 从 AAAS Apps `4db159d6` 提取的两平台插件、Playwright 公共库、AI 筛选和意向校验 |
| `apps/app/runner` | 按需启动 Node 和 Playwright，核验登录、执行采集并保存结果 |
| `apps/service` | Go 服务包含[获客脚本控制接口](apps/service/scripts/README.md)和 [MiniMax 分析与回复接口](apps/service/README.md)，分别启动 |

## 启动桌面端

安装 Node.js 22.12+、pnpm 9、Go 1.24+、Rust stable 和 [Tauri 2 对应系统的构建依赖](https://v2.tauri.app/start/prerequisites/)。macOS 使用 Xcode，Windows 使用 MSVC 和 WebView2。首次使用 rustup 后若终端找不到 `cargo`，macOS 可执行 `source "$HOME/.cargo/env"`。

```sh
cd apps/app
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm build:web` 构建插件、采集程序和界面，并复制当前机器的 Node 运行时和依赖到 `runner/dist`。构建机和目标系统及架构须一致。`pnpm build` 在当前系统构建应用，分发签名需在各自的构建环境配置。

## 验证

在 `apps/app` 目录执行以下命令。

```sh
CI=true pnpm test:plugins
CI=true pnpm build:web
cargo check --locked --manifest-path src-tauri/Cargo.toml
```

在仓库根目录执行 `go -C apps/service vet .` 检查服务接口。

## 接入边界

Go 控制服务已实现[软件账号、设备会话、获客授权和管理后台](apps/service/README.md)，支持任务创建、领取、续期、停止和脚本版本管理。服务端配置位于 [apps/service/scripts](apps/service/scripts)，[启动与发布](apps/service/README.md)可独立验证。本机联动版需要控制服务在线。桌面端通过随应用打包的 Go 进程完成登录、续期及脚本领取验签，采集动作仍由本地插件负责，未切换为下发脚本驱动。

登录使用平台官方网页和独立浏览器资料目录，不是开放平台 OAuth。软件不会导入日常浏览器或其他应用的登录资料。运行数据位于 Tauri 的本地应用目录 `com.customers-clawer.desktop/users/<软件用户 ID>` 中。旧版根目录资料保留原位，不自动分配给新用户，`profiles` 保存平台浏览器资料，`collection.sqlite` 保存本地账号标识、任务和线索，`drafts.sqlite` 保存草稿。SQLite 文件未加密，请保护系统账号，不要共享该目录。

自动回复和自动私信仅能保存为草稿。采集程序不执行对外发送、定时任务或 AI 筛选。Go 服务独立启动，桌面端不会把评论传给它或 MiniMax。
