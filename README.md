# Customers Clawer

抖音、快手本地获客桌面端。支持从关键词、同行主页或直播间启动浏览器采集，保留按平台和方式保存草稿的功能。平台页面和登录状态会影响实际执行结果。

本机[网页后台](http://127.0.0.1:17839/admin/)使用管理员 `admin`，桌面端开发账号为全小写的 `user`。两者分表存储，登录凭据独立。本版本只适配 PC 浏览器，详见[开发环境规则](AGENTS.md)和[服务端启动方式](apps/service/README.md#启动获客控制服务)。

## 脚本开发规划

[JSON 脚本引擎与本地开发工作台](docs/workflow/README.md) 集中维护[代码减半与模块化](docs/workflow/modularization.md)、本地调试与导出、按入口发布以及[正式端按需领取、中断恢复与清理](docs/workflow/lifecycle.md)的规划。[抖音手动关键词 JSON 2.0.4](docs/workflow/examples/抖音关键词获客V2.json) 已支持一次搜索、普通筛选、AI 画像、评论和私信草稿，已接入发送节点，实发待验。[验收记录](docs/workflow/keyword-v2.md)列出真实任务与版本切换方式。保留[第一版 JSON](docs/workflow/examples/douyin.keyword.json) 和 [v5 签名 JavaScript](apps/service/scripts/README.md)。

## 桌面端改版

桌面端按 [设计稿](demo/index.html) 提供工作台、平台账号、获客任务、定时任务、线索和设置。本机联调使用软件账号登录，按软件用户隔离本机资料，已领取服务端任务的线索另存一份到本机 Go 控制服务。

1. 启动[本机授权服务](apps/service/README.md)，登录桌面端。在「平台账号」添加抖音或快手账号，在 Chrome 官方页面完成登录。
2. 在「获客任务」新建任务，选择已经核验的账号、找客方式和目标人数。可填写来源，也可在关键词模式勾选「用 AI 筛选目标客户」，只描述想找的人。使用 AI 前另行启动 [MiniMax 服务](apps/service/README.md#minimax-分析与回复)。

   0.2.0 新增可选的[客户画像优化和匹配评分](docs/workflow/customer-profile.md)。点击「AI 优化客户画像」查看原描述清晰度、缺失项与建议，编辑后点击「应用画像」。精准 70、均衡 60、广泛 30，也可自定义 1～100 分。修改原描述会移除已应用画像。不点击优化沿用原有筛选逻辑。

3. 点击「开始获客」后，桌面端领取、验签和解密本轮脚本，通过进程管道传给采集组件。任务详情展示服务端脚本版本和任务编号。
4. 手动执行抖音关键词 JSON 2.0.4 时，出现验证会暂停采集并保留任务窗口。请在该 Chrome 窗口完成平台验证，再点右上角「重新开始任务」。程序会复核账号后继续原任务。每次最多等待 5 分钟，任务到期或手动停止会提前结束。可从[中断日志](http://127.0.0.1:17839/admin/#interruptions)查看中断或验证后恢复的任务，详情关联当次脚本请求。
5. 可在「定时任务」保存规则，手动运行一次，或打开设置中的「自动执行定时任务」。在「线索」或任务详情查看来源作品标题、可复制的网址、原评论和发布时间，以及 AI 判断、草稿、发送结果和归档状态。可搜索、按意向或最低匹配分筛选和导出 CSV，旧记录没有的字段保留为空。

### 查看与复用任务

在「获客任务」点击一行，默认显示结果、筛选方式、发送限制和回复统计。点击「查看配置」在同一页展开该次执行的参数、语义场景和脚本版本。0.2.1 起额外记录发起时的目标人数和是否让 AI 生成搜索词。旧任务按当时保存的实际人数和搜索词展示与复用。

| 操作 | 执行方式 |
| --- | --- |
| 克隆任务 | 已完成、已中断、已停止的任务都可复制为可编辑的新任务。按单个执行账号复制，重新计算当日可用额度，进度从零开始。自动发送需再次勾选。定时记录克隆成手动任务，可再转为定时执行。 |
| 继续任务 | 支持恢复的手动 JSON 任务会先检查服务端脚本。版本相同则继续原任务，保留进度。版本变化时显示剩余人数，经确认后创建关联任务，只补剩余人数。原任务从列表移除，已有线索保留。 |

开发时可在 `apps/app` 执行 `pnpm exec vite` 在浏览器查看原稿的示例记录。真实桌面端从本机数据库读取数据。

| 路径 | 当前职责 |
| --- | --- |
| `apps/app/src` | Vue 桌面端页面 |
| `apps/app/src-tauri` | 本机任务、账号、定时和线索 |
| `apps/app/runner` | 校验发布签名，管理浏览器、风险停止和本机写库 |
| [apps/service/scripts/behaviors](apps/service/scripts/behaviors) | 平台登录、身份解析和获客流程的 TypeScript 源码 |
| [apps/service/scripts/releases/5/programs](apps/service/scripts/releases/5/programs) | 10 份可独立下发的完整 JavaScript 及签名清单 |
| `apps/service` | [授权、脚本签发和网页管理后台](apps/service/README.md) |

## 启动桌面端

先用 [Docker Compose 启动本地服务](apps/service/README.md#用-docker-compose-启动本地服务)，再打开已构建的桌面应用或运行下面的源码开发命令。

安装 Node.js 22.12+、pnpm 9、Go 1.24+、Rust stable 和 [Tauri 2 对应系统的构建依赖](https://v2.tauri.app/start/prerequisites/)。macOS 使用 Xcode，Windows 使用 MSVC 和 WebView2。首次使用 rustup 后若终端找不到 `cargo`，macOS 可执行 `source "$HOME/.cargo/env"`。

```sh
cd apps/app
pnpm install --frozen-lockfile
pnpm --dir ../service/scripts/behaviors install --frozen-lockfile
pnpm dev
```

`pnpm build:web` 构建脚本宿主、会话组件和界面，并复制当前机器的 Node 运行时和依赖到 `runner/dist`。构建机和目标系统及架构须一致。`pnpm build` 在当前系统构建应用，分发签名需在各自的构建环境配置。

### 浏览器窗口与打包检查

1. 平台 Chrome 使用 `viewport: null`，让浏览器跟随屏幕缩放。需要适配不同屏幕时，调整原生窗口的逻辑尺寸并限制在可用工作区内。不要写死视口或设备像素比。Mac Retina 实测固定视口会把 380 × 384 的验证框按 760 × 768 布局，导致鼠标点不到内部控件。
2. 用本次源码重新构建。核对安装包中 `runner/worker.js` 的启动配置及签名，macOS 文件位于 `Contents/Resources/runner/`。避免把调试探针、旧 runner 或本机账号数据带入包内。
3. 变更浏览器或窗口配置后，使用真实账号核对内嵌页面尺寸、鼠标点击、拖动和验证后恢复任务。覆盖普通屏、高分屏和跨屏移动，按实际测试的系统与缩放记录结果。平台验证由本人操作，未测的组合单独列出。

开发者可从登录页进入脚本工作台，或访问 [本地工作台](http://127.0.0.1:1420/?workflow-dev)。签名、候选发布与恢复流程见 [JSON 工作流文档](docs/workflow/README.md)。

## 验证

在 `apps/app` 目录执行以下命令。

```sh
pnpm --dir ../service/scripts/behaviors install --frozen-lockfile
CI=true pnpm check:routes
CI=true pnpm build:web
CI=true node --test runner/keyword-contract.test.mjs
CI=true cargo check --locked --manifest-path src-tauri/Cargo.toml
```

`ai-dialog.test.mjs` 使用已安装的 Chrome 检查构建后的任务等待弹窗，不访问真实平台。可在仓库根目录执行 `go -C apps/service vet .` 检查服务接口。

## 接入边界

Go 控制服务已实现[软件账号、设备会话、获客授权和管理后台](apps/service/README.md)，支持任务创建、领取、续期、停止和脚本版本管理。服务端配置位于 [apps/service/scripts](apps/service/scripts)，[启动与发布](apps/service/README.md)可独立验证。本机联动版需要控制服务在线。桌面端通过随应用打包的 Go 进程完成登录、续期及脚本领取验签，每次操作领取一个完整入口和所需业务函数，解密后通过管道传给独立的 Node 任务进程。脚本能访问本次浏览器页面，只接受可信发布者签名的代码。桌面端保留授权、身份一致性、风险停止和本地存储校验。可在[脚本库](http://127.0.0.1:17839/admin/#programs)查看发布代码，在[客户端请求](http://127.0.0.1:17839/admin/#requests)核对具体签发记录。

登录使用平台官方网页和独立浏览器资料目录，不是开放平台 OAuth。软件不会导入日常浏览器或其他应用的登录资料。运行数据位于 Tauri 的本地应用目录 `com.customers-clawer.desktop/users/<软件用户 ID>` 中。旧版根目录资料保留原位，不自动分配给新用户，`profiles` 保存平台浏览器资料，`collection.sqlite` 保存本地账号标识、任务和线索，`drafts.sqlite` 保存草稿。SQLite 文件未加密，请保护系统账号，不要共享该目录。

控制服务留存原始来源和入选线索，独立于 AI 开关，详见[线索归档](apps/service/README.md#线索归档)。桌面端目前从本机 SQLite 展示数据，尚未提供从服务端批量恢复、逐条编辑并确认发送、跨任务查看同一客户历史的入口。

## 按语义找客户和回复

例如填写「想报短视频剪辑课的初学者，排除同行招生」。关键词模式下留空搜索词，脚本会生成一个搜索词。同一作品的评论按批判断，评论关键词作为意向提示，同义表达也可以入选。只保存判断为目标客户的线索。默认仅筛选，选择「生成评论回复」或「生成私信」后可设置整体意图、希望传达的关键词、禁用词及最多 10 个场景。

| 当客户表达 | 回复方向或短语 |
| --- | --- |
| 想报名、询问开课时间 | 先了解学习基础，例如「你之前接触过剪辑吗？」 |
| 询问学费、预算 | 先确认课程类型，例如「你想了解线上课还是线下课？」 |

参考短语允许改写，固定话术使用第一条非空短语。勾选「仅回复命中场景的客户」后，未匹配场景的目标客户仍会保存。直播和定时任务只筛选。其他任务默认生成草稿，只有本次手动启动时明确勾选自动发送，采集达标后才尝试发送。抖音手动关键词任务可在「回复方式」选择每个作品自动发送的上限，默认 1 人，可选 1～50 人。其他入口仍为每作品 1 人。超过名额的回复保留为草稿。上限按账号和任务分别计算，不代表平台许可。发送结果不明会保留记录，禁止自动重发。

启用 AI 后，目标描述、作品标题、评论文本和配置的回复要求可能发送给 MiniMax 并消耗模型额度。脚本以编号代替客户标识，并遮盖常见联系方式，不能保证移除所有个人信息。仅处理获授权的数据。模型判断可能出错，建议先检查草稿。实测范围见[验收记录](apps/service/auth-plan.md#实施与验收记录)。
