# Customers Clawer

抖音、快手智能获客桌面端。当前版本支持分别配置两平台的关键词、同行主页、直播间草稿。每种方式在本机保留一份，重新保存会更新对应草稿。保存不会启动平台账号、采集、发送消息或调用模型。

| 路径 | 当前职责 |
| --- | --- |
| `apps/app/src` | Vue 3 配置界面，按平台和找客方式分别编辑 |
| `apps/app/src-tauri` | Rust / Tauri 2 桌面端，校验输入，在应用数据目录的 `drafts.sqlite` 保存草稿 |
| `apps/app/plugins` | 从 AAAS Apps `4db159d6` 提取的两平台插件、Playwright 公共库、AI 筛选和意向校验 |
| `apps/app/runner` | Node 端注册平台插件，构建时向界面提供可用找客方式 |
| `apps/service` | Go 版 MiniMax 服务接口和伪代码，调用返回 `ErrNotImplemented` |

## 启动桌面端

安装 Node.js 22.12+、pnpm 9、Rust stable 和 [Tauri 2 对应系统的构建依赖](https://v2.tauri.app/start/prerequisites/)。macOS 使用 Xcode，Windows 使用 MSVC 和 WebView2。首次使用 rustup 后若终端找不到 `cargo`，macOS 可执行 `source "$HOME/.cargo/env"`。

```sh
cd apps/app
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm build:web` 构建插件和界面，草稿读写由桌面端提供。`pnpm build` 在当前系统构建应用，分发签名需在各自的构建环境配置。

## 验证

在 `apps/app` 目录执行以下命令。

```sh
CI=true pnpm test:plugins
CI=true pnpm build:web
cargo check --locked --manifest-path src-tauri/Cargo.toml
```

在仓库根目录执行 `go -C apps/service vet .` 检查服务接口。

## 接入边界

Node 平台插件已保留采集、评论回复和私信代码。实际运行还需要桌面端提供已核验的账号、独占浏览器会话、任务队列、取消与停止确认、发送去重和结果回执。线索入库与定时执行也待接入。当前草稿只保存找客参数，执行前仍须核对账号和实际来源。

Go 伪代码按 MiniMax 的 OpenAI 兼容接口 `https://api.minimax.cn/v1/chat/completions` 设计，模型可选 `MiniMax-M4` 和 `MiniMax-M3.1-Flash`。后续服务端从 `MINIMAX_API_KEY` 读取密钥。运行本版桌面端无需密钥。
