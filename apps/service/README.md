# 智能获客 Go 服务

[生产部署、账号初始化和公网 API 自动检查](deploy/production/README.md)使用独立 Compose 配置。下文的本机配置仅供开发联调。

[软件登录与获客授权](auth-plan.md) 已接入 Go 控制服务和管理后台。受控入口使用 HTTPS 和协议 2。本地开发桌面端已接入软件登录与状态检查，联调范围见[验收记录](auth-plan.md#实施与验收记录)。

两个命令都在 `apps/service` 下运行，互不依赖。Go 最低版本为 1.24，来自 JWE/JWS 库 `go-jose/v4` 的要求。单机任务状态使用 bbolt，部署一个进程独占一个数据库文件。

| 命令 | 监听地址 | 功能 |
| --- | --- | --- |
| `cmd/control` | `127.0.0.1:17837` | [任务授权和完整脚本签发](scripts/README.md)，不读取 MiniMax 密钥 |
| `cmd/server` | `127.0.0.1:17836` | 生成搜索词、批量识别目标客户、生成回复草稿 |

## 用 Docker Compose 启动本地服务

在 `apps/service` 目录执行以下命令。Compose 会构建同一个 Go 镜像，统一管理控制服务、MiniMax 服务及各自的端口转发。桌面端仍在宿主机运行。

```sh
CLAWER_UID="$(id -u)" CLAWER_GID="$(id -g)" docker compose up --build -d --wait
docker compose ps
docker compose logs --tail 50 control model
docker compose down
```

Compose 复用本机 `~/.customers-clawer/control.db` 和 `~/.config/codex/secrets/` 中的既有凭据。可用 `CLAWER_CONTROL_DB` 与 `CLAWER_SECRETS_DIR` 改绑路径。首次使用前需按后文准备凭据，并用 `install -d -m 0700 ~/.customers-clawer` 和 `(umask 077; touch ~/.customers-clawer/control.db)` 准备状态目录和文件。已有数据库应直接复用。启动前先停止占用相同端口或数据库的旧进程。停止 Compose 会保留数据库和已签名版本。

- 控制服务的 HTTPS 在 `127.0.0.1:17837`，桌面端沿用原证书信任和软件账号。
- [本机管理后台](http://127.0.0.1:17839/admin/)支持查看和激活 JSON 脚本。第一次测试需要按[候选发布流程](../../docs/workflow/release.md#本地候选与发布)激活待测入口。
- [MiniMax 健康检查](http://127.0.0.1:17836/healthz)只验证本地服务。实际语义识别和生成回复会使用已配置的模型额度。
- 两组容器使用各自的 Docker 网络，端口只发布到宿主机的 `127.0.0.1`。凭据按进程所需分别只读挂载，发布者私钥、设备私钥和数据库备份均不进入镜像。此配置限本机开发联调。

## 启动获客控制服务

在 `apps/service` 目录构建。Windows 可执行文件增加 `.exe`，macOS 开发构建按本机规则签名并核验后运行。

```sh
go build -o target/customers-clawer-control ./cmd/control
```

首次使用前，在受保护的目录 `~/.config/codex/secrets/` 准备以下文件。开发环境目录权限 `0700`，文件 `0600`。不要将文件放入 Git。接入方在自己的设备上生成 P-256 密钥对，仅向服务端登记公钥。

| 默认文件 | 参数 | 格式 |
| --- | --- | --- |
| `customers-clawer-signing.pem` | `-signing-key` | Ed25519 私钥，PKCS#8 PEM，块名 `PRIVATE KEY`。公钥通过独立可信渠道随应用发布 |
| `customers-clawer-admin.json` | `-admin` | `{"name":"管理员代号","tokenSha256":"独立令牌的 SHA-256 小写十六进制摘要"}`，仅此身份拥有全局管理权限 |
| `customers-clawer-tls.crt` | `-tls-cert` | 客户端信任的 PEM 证书链，证书需覆盖 127.0.0.1 |
| `customers-clawer-tls.key` | `-tls-key` | 对应的 TLS 私钥，独立于脚本签名私钥 |
| `customers-clawer-devices.json` | `-devices` | JSON 数组，每台设备一行记录。格式如下 |

```json
[
  {
    "deviceId":"11111111111111111111111111111111",
    "tokenSha256":"<独立高熵令牌的 SHA-256 小写十六进制摘要>",
    "publicKeySpki":"<设备 P-256 公钥 SPKI DER 的标准 Base64>"
  }
]
```

`deviceId` 使用随机 16 字节的小写十六进制编码。设备令牌建议用独立随机 32 字节编码成 64 个十六进制字符，对编码后的字符串求摘要。不要复用 AI 令牌。设备 ID、令牌摘要和公钥都不能重复。服务读取登记文件的上限是 64 KiB，适用于少量预登记设备。登记文件仅在进程启动时读取，脚本版本在运行时读取。

```sh
./target/customers-clawer-control -scripts ./scripts
```

**本版本网页后台只适配 PC 浏览器。** 页面布局和交互以 PC 验收为准，手机端不在本版范围内。

**本机开发使用账号密码登录。** 按[开发环境规则](../../AGENTS.md)复用固定账号 `admin`。密码保存在 `~/.config/codex/secrets/customers-clawer-dev-admin-password`，单行 UTF-8，权限 0600。同时准备同目录的 `customers-clawer-dev-user-password`，用于桌面开发账号 `user`，字母均为小写，权限同上。完成配置后，单独构建开发程序。macOS 仍需在运行前签名并核验。

```sh
go build -o target/customers-clawer-control-dev ./cmd/control
./target/customers-clawer-control-dev -scripts ./scripts -dev-admin
```

打开[网页后台](http://127.0.0.1:17839/admin/)或[客户端请求](http://127.0.0.1:17839/admin/#requests)。此端口只接受本机管理页面和管理 API，不提供设备接口。开发模式的 HTTPS 管理页也使用账号密码表单。服务端核验后签发限时的管理会话，当前标签页用 `sessionStorage` 保存短期管理令牌。刷新时重新向服务器校验并恢复所在栏目。退出、8 小时到期或服务重启后需要重新登录。开发开关默认关闭，不能与 `-dev-v1` 同用。

| 开发身份 | bbolt 存储 | 用途 |
| --- | --- | --- |
| `admin` | 独立桶 `admin-accounts-v1` | 仅网页登录，服务启动时核对已存密码摘要 |
| `user` | `control-v2` 桶的 `user/` 记录 | 仅桌面软件登录，通过设备与授权校验后领取脚本 |

仅 `-dev-admin` 启动时初始化两个账号。原大写开发用户只迁移一次，保留 ID 和本地资料归属，旧会话撤销。不会覆盖同名普通用户，也不会在每次启动时重置密码或重新启用已停用的账号。两个账号的密码均以加盐摘要保存。平台账号另在 Chrome 官方页面登录。

**本地令牌模式**的管理页面在 [https://127.0.0.1:17837/admin/](https://127.0.0.1:17837/admin/)。管理员令牌和每台设备令牌分别生成，均建议使用 32 字节随机值编码成 64 个小写十六进制字符。对实际输入的令牌字符串求摘要，不含换行。管理员令牌仅由管理员持有，浏览器仅在当前页面内存中使用，退出或重新加载后需要重新输入。开户或重置时通过安全渠道交付初始密码，勿写入操作原因。审计记录最近 100 条可在界面查询，完整记录保存在数据库。

默认状态文件 `~/.customers-clawer/control.db`，可通过 `-db` 设置。备份时保护任务和脚本快照。当前不提供自动清理，运行规模扩大前需要制定保留期限。控制接口仅绑定本机回环地址，不能直接用于跨机器生产分发。

协议 1 仅限开发，须显式指定 `-dev-v1` 及独立的 `-signing-key` 和 `-devices`。此时只在 `127.0.0.1:17838` 监听旧接口，并向数据库文件名追加 `.dev-v1`。协议 2 使用单独的 bbolt 桶，旧任务不会自动归属软件用户。

## 本地桌面联动

先启动控制服务。桌面端打包时由 `apps/app/runner/stage.mjs` 编译 `cmd/desktop-session`，Rust 通过私有标准输入输出管道交互。该组件固定连接 `https://127.0.0.1:17837`，在上面的私有配置目录中读取 `customers-clawer-desktop.pem`（登记设备的 P-256 PKCS#8 私钥）、`customers-clawer-desktop-token`（无换行的设备凭据）、`customers-clawer-tls.crt`（本机服务器证书，须含 IP SAN 和 serverAuth）及 `customers-clawer-signing.pub`（Ed25519 SPKI PEM）。开发环境可用本地证书，无须安装系统根证书。普通新开户首次登录需要初始密码和新密码。开发账号 `user` 可直接登录。调试版支持通过 `--login-stdin` 从启动器的私有管道接收一次登录输入，普通启动显示登录页。

本机开发统一使用浏览器登录网页后台，不再使用历史 macOS 管理窗口或临时代理。网页和桌面端每 5 秒检查一次在线状态，桌面端登录续期间隔为 10 分钟。失联或授权失效时桌面端锁定并请求任务停止。

## 客户端请求记录

网页后台的「客户端请求」展示最近 200 条添加或核验平台账号、创建获客任务和领取获客脚本的请求。展开记录可查看方法、路径、请求编号、已校验的 JSON 请求、响应状态及签发信息。签发成功时还可查看加密前的完整脚本或旧版规则、实际 JWS 和 JWE 算法、密文片段、包 SHA-256 及接收公钥指纹。记录保存在服务端数据库，只有管理员可以查看。记录不含认证头、令牌、密码、Cookie、私钥或完整密文。

新版桌面端发送 `POST /api/v2/platform-accounts/claim`，携带设备凭据、软件会话与获客授权。请求正文只含 `platform`、`operation`（`add` 或 `verify`）、`nonce` 和 `schema: 3`。服务端用平台和操作选择完整实现，绑定用户、设备、会话、授权和随机数，以 ECDH-ES 和 A256GCM 加密，再用 Ed25519 签署外层 JWS。桌面端先验签再解密，并独立验证发布签名、摘要、入口与版本。单次租约最长 90 秒，`POST /api/v2/platform-accounts/renew` 携带本次票据和代码摘要续期，总时长不超过 330 秒。旧版 `schema: 2` 继续领取规则。

[脚本库](http://127.0.0.1:17839/admin/#programs)展示当前版本的 10 个入口。点击「查看代码」可展开依赖、查看函数正文和跳到入口。管理员通过 `GET /api/v2/admin/programs/{sha256}` 查阅代码。对照[客户端请求](http://127.0.0.1:17839/admin/#requests)中的签发摘要可以找回该次下发的代码。已下发只说明服务生成了成功响应，平台登录结果在桌面端查看。

## 抖音私信监听授权

桌面端先用现有 `douyin.verify` 脚本核对实际登录账号，再领取监听授权。以下接口使用与 `/api/v2/platform-accounts/sync` 相同的设备凭据、有效软件会话和获客授权：

| 接口 | 输入 | 成功响应 |
| --- | --- | --- |
| `POST /api/v2/inbox/claim` | `{account}`，当前用户的抖音 A1 账号 ID | `{ticket, leaseMs}` |
| `POST /api/v2/inbox/renew` | `{ticket}` | `{leaseMs}` |
| `POST /api/v2/inbox/release` | `{ticket}` | `{ok:true}`，重复释放不报错 |

同一平台账号跨软件用户独占，占用时返回 409 `inbox_in_use`，不透露占用方。同一软件用户在同一设备再领取会换发票据。每次租约最长 90 秒，且不超过获客授权截止时间；没有 330 秒总时长限制。账号不存在、不归当前用户或不是抖音，返回 404 `not_found`；账号停用返回 403 `account_paused`。票据过期、换发、非原会话或原设备、用户停用或会话撤销时不能续期。监听票据与核验票据不可互用，迟到的释放不会影响后来领取的租约。租约使用账号与票据的摘要索引，不进入客户端请求记录、中断日志或审计。

## 获客中断日志

打开[中断日志](http://127.0.0.1:17839/admin/#interruptions)，查看最近接收的 200 条记录。可按任务号、轮次、软件账号、平台或事件代码筛选。详情显示脚本入口和版本、领取时间、接收时间、执行阶段及相对耗时、触发规则、检查结果和读写计数。若对应的脚本领取记录仍在最近 200 条请求内，可直接打开原始请求和代码。旧版只有最终状态的记录标为“旧版补传”。

| 环节 | 实现 |
| --- | --- |
| 本地留存 | [任务进程](../app/runner/worker.ts)以白名单记录阶段，SQLite 保留最多 32 个阶段变化。错误堆栈只提取可识别的发布脚本行号。关键词、评论、身份资料、页面文本、URL、Cookie、原始异常与密钥不得写入上报正文 |
| 上报 | [桌面端](../app/src-tauri/src/jobs.rs)在软件账号在线时每 5 秒最多发送一条待确认记录，涵盖已领取服务端脚本的失败、停止和验证后完成的获客轮次。成功且没有验证信号的任务不上传诊断。账号登录任务和缺少服务端轮次的本地失败不走此接口 |
| 确认 | `POST /api/v2/acquisitions/{id}/interruptions` 使用原设备、同一软件用户及当前有效获客授权。[服务端](internal/control/interruptions.go)核对任务和轮次，按任务和轮次去重。同一内容重发返回原轮次号，内容冲突返回 409。日志独立于进度、续期和停止确认，不改变任务状态 |
| 失败恢复 | 收到匹配的轮次回执才标记已上传。未确认至少间隔 30 秒重试，应用重启或同账号重新登录后继续。未获授权时不会尝试用其他账号代传 |

`PLATFORM_VERIFICATION_REQUIRED` 表示检测到平台验证信号，不能仅凭此代码判断具体弹窗。`RISK_UNCONFIRMED` 表示检查时页面结构已经变化或不可读，仍停止采集。`VERIFICATION_RECOVERED` 要求服务端已确认完成、保存数达到目标且存在验证依据。分步记录来自桌面端，不能代替服务端的授权判断。

## 软件账号和获客接口

所有路径以 `/api/v2` 开头。不接受查询参数。写请求使用 JSON 对象，默认上限 4096 字节；线索归档与平台账号同步的上限另见各自说明。时间为服务端 Unix 秒，等于截止时间即失效。常规管理接口接受 `Authorization: Bearer <管理员令牌>`，开发网页登录成功后使用独立的 8 小时 Bearer 会话。设备端请求均须携带 `X-Device-Token`。登录后的请求另带 `Authorization: Bearer <sessionToken>`，任务接口和换钥还须提供 `X-Grant-Id`。

| 请求 | 输入与结果 |
| --- | --- |
| POST `/admin/login`、`/admin/logout` | 在正式密码模式或开发模式开放。登录提交 `username, password`，退出时带本次管理会话并提交空请求体 |
| GET `/admin/users` | 返回账号、会话与授权、运行中与待停任务、审计、服务端时间。在线数按 60 秒内联系过的有效设备去重 |
| POST `/admin/users` | `username, password`。账号大小写敏感，初始密码和新密码去除首尾空白后至少 12 字符，原文至多 256 字节 |
| POST `/admin/users/{id}/reset-password` | `password, reason`。强退全部设备，要求下次改密 |
| PUT `/admin/users/{id}/acquisition-access` | `enabled, reason`。重复设置同一值不递增版本。重新启用后需重新登录 |
| POST `/admin/sessions/{id}/revoke` | `reason`。只撤销目标会话。所有操作原因最多 160 字符 |
| POST `/auth/challenge` | `publicKeySpki` 为临时 P-256 公钥 DER 的标准 Base64。返回双层紧凑 JWE `challenge`，两层均使用 ECDH-ES、A256GCM。外层由已登记设备私钥解开，内层由临时私钥解开，明文为 `proof`。每设备只保留最新挑战，120 秒有效 |
| POST `/auth/login` | `username, password, proof`。首次登录或重置后另传不同的 `newPassword`，缺少时返回 403 `password_change_required`。成功返回 `sessionToken, refreshToken, sessionId, grantId, userId, deviceId, accessVersion, keyThumbprint, sessionUntil, grantUntil, serverTime` 等。单设备和单账号分别限 60 秒内 5 次失败或在途尝试 |
| GET `/me` | 返回当前会话、授权和时间，不延长有效期，不回传令牌 |
| POST `/auth/refresh` | `requestId, refreshToken`。每次使用新随机 16 字节小写十六进制请求号。成功后替换刷新令牌。响应丢失只可重试最近一次完全相同的请求，截止时间不再延长。建议每 10 分钟续期，最长 7 天 |
| POST `/acquisition-grants` | 用新密钥重新完成挑战，提交 `proof`。原授权失效，关联轮次待停，不延长会话 |
| POST `/auth/logout` | `{}`。撤销本会话，请求停止关联轮次 |

下表为[现行获客任务接口](internal/control/api.go)，相对路径以 `/api/v2/acquisitions` 为根。这里的版本为现有整版整数版本。[下一阶段的脚本生命周期](../../docs/workflow/lifecycle.md)尚未实施。

| 请求 | 行为 |
| --- | --- |
| GET `/release` | 查看当前整版版本号，不领取脚本 |
| POST 根路径 | 提交 `schema: 3`、`requestId`、`platform`（douyin 或 kuaishou）、`mode`（keyword、peer 或 live）、`target`（1～10000）、`filter`（none、local_any 或 semantic）。可选 `account` 为同步返回的平台账号 ID。创建时固定版本，返回任务 ID 与状态。同用户、设备和请求号下相同输入取回原任务，冲突返回 409 |
| GET `/{id}` | 查看最后确认的状态、序号、保存人数和租约 |
| POST `/{id}/claim` | 提交 `schema, nonce, saved`，领取任务状态、当前轮次、加密包和停止凭据。请求号和随机值均为 16 字节随机数的 32 位小写十六进制形式 |
| POST `/{id}/events` | 提交 `attemptId, seq, type, saved`。同一轮次序号从 1 递增，累计保存数不回退，最后一条相同事件可重放。支持 progress、completed、failed、interrupted。completed 要求人数达到目标 |
| POST `/{id}/cancel` | 提交空对象。未开始或已中断可取消，正在执行则等待停止确认。现有取消不等于新规划中的删除 |

领取和停止还应遵循以下约束。

1. 新版创建和领取均传 `schema: 3`，领取另传新 `nonce` 与本机累计 `saved`，首次为 0。仅在未上报事件时可用原 nonce 重试同一轮领取。签名加密包内新增 `userId, sessionId, grantId, accessVersion, keyThumbprint, grantUntil`，客户端须核对全部绑定。领取和心跳的租约最多 90 秒，不超过授权截止时间。
2. 进度可另报布尔值 `platformVerified`，仅代表客户端报告。进度事件禁止携带平台身份、关键词、链接、评论等内容。服务端仅核对软件账号、设备、轮次与已保存数，平台身份和本地去重由桌面端核验。
3. 授权中断、租约到期或取消后，轮次处于 `stopping`。退出进程后改用 POST `/acquisitions/{id}/stop-ack` 提交 `attemptId, type: "stopped", stopToken`。使用领取响应中的停止凭据和原设备令牌即可，7 天内有效，仅返回确认结果。凭据遗失或过期须由原用户在原设备重新登录，核实停止后使用会话和授权头，省略停止凭据。权限中断确认后为 `interrupted`，手动继续需新 nonce；取消或发布版撤销为 `cancelled`。
4. 401 表示凭据失效，403 表示权限、授权或首次改密限制，409 表示状态冲突，429 表示限速。停止本轮执行后先核对服务端和本地状态，不能自动重发外部操作。

## 平台账号登记与限额

| 接口 | 输入与结果 |
| --- | --- |
| `POST /api/v2/platform-accounts/sync` | 使用原设备、有效软件会话和获客授权。提交 `accounts`（1～50 条，整批不超过 64 KiB），每条含 `platform, owner, nickname, verifiedAt, health, day, used`。按输入顺序返回 `accounts`，每条含 `id, platform, owner, paused, reason, limits, revision`。 |
| `GET /api/v2/admin/platform-accounts` | 仅管理员。返回 `accounts` 和当前北京时间日期 `serverDay`。每条在同步响应字段之外另含 `userId, username, nickname, verifiedAt, health, day, used, syncedAt`。`used` 对应最近上报的 `day`；若与 `serverDay` 不同，后台显示「今日未上报」。 |
| `PUT /api/v2/admin/platform-accounts/{id}` | 仅管理员。提交当前 `revision`、`paused`、完整 `limits` 和 `reason`（1～160 字，无控制字符且不可仅填空白）。版本不符返回 409 `state_conflict`；成功返回单条策略、版本加 1，并记录审计。 |

- `platform` 为 `douyin`、`kuaishou` 或 `xhs`；同批平台与 `owner` 的组合不得重复。`owner` 为 1～128 字且不可仅填空白，`nickname` 为 0～80 字，两者都不能含控制字符。`verifiedAt` 是正整数 Unix 秒；`health` 为 `ok`、`verify` 或 `relogin`。
- `day` 为 `YYYY-MM-DD`，仅接受北京时间当天或前一天。`used` 的 `lead, comment, message` 均为 0～100000 的整数。同日逐项保留最大值；上报新日期后不再接受旧日期覆盖当前用量。用量仅用于展示，动作限额由桌面端执行。
- `id` 是按软件用户、平台和平台编号确定的 32 位小写十六进制值。同步不改变启停、操作原因、限额或版本。`limits` 的 `lead, comment, message, intervalMin, intervalMax` 默认分别为 `200, 50, 50, 50, 100`，初始版本为 `1`。线索上限为 0～10000，评论回复和私信各为 0～200（0 表示不允许）；最短间隔为 50～3600 秒，最长间隔不得小于最短间隔，最多 7200 秒。
- 创建任务时，提供的 `account` 不存在、归属其他软件用户或平台不一致，均返回 404 `not_found`。已停用账号的创建和领取返回 403 `account_paused`；已运行的关联任务进入 `stopping`，仍可按原流程 `stop-ack`。启用不会自动启动任务。旧任务省略 `account`，仍按原规则运行，后台显示「未登记账号」。
- 同步请求不进入客户端请求记录；平台编号和昵称不进入日志或审计。审计保留平台账号 ID、改动前后的版本及操作原因；原因中直接引用当前平台编号或昵称的文字会被隐去。

## 关键词管理与效果统计

| 接口 | 输入与结果 |
| --- | --- |
| `GET /api/v2/admin/keywords` | 仅管理员。返回 `keywords`，每条包含 `id, kind, userId, username, platform, text, note, enabled, revision, updatedAt`。 |
| `POST /api/v2/admin/keywords` | 仅管理员。提交 `kind, userId, platform, texts, note, reason`，请求最多 64 KiB。新增词条默认启用、版本为 1。同类、同账号和平台范围内的重复词（含已停用词）跳过，返回 `added, skipped`。 |
| `PUT /api/v2/admin/keywords/{id}` | 仅管理员。提交当前 `revision, enabled, note, reason`，不可修改词条内容或范围。成功返回更新后的词条，版本加 1；版本不符返回 409 `state_conflict`。 |
| `GET /api/v2/admin/keyword-stats` | 仅管理员。返回 `serverDay` 和最近 30 个北京时间日期（含当天）的 `stats`。每条含 `userId, platform, term, date, videos, reads, eligible, matches, saved`，按软件账号、平台、归一后的搜索词和日期汇总。 |
| `GET /api/v2/keywords` | 要求设备凭据、有效软件会话和获客授权。仅返回全局及当前软件账号的已启用词条：`search, stop, forbidden`（每项 `text, platform`）和 `digest`。各组按平台、词条文本排序，`digest` 是不含自身的三组内容的 SHA-256，不受备注或版本影响。 |
| `POST /api/v2/acquisitions/{id}/keywords` | 同线索归档的鉴权。只接受原软件账号、原设备的未删除关键词任务及当前 `attemptId`，轮次不符返回 409 `state_conflict`。提交 `attemptId` 和 `terms`（1～5 条），每条含 `term, videos, reads, eligible, matches, saved`，请求最多 128 KiB。成功返回 `{"ok":true}`。 |

- `kind` 为 `search`、`stop` 或 `forbidden`。`userId` 或 `platform` 留空表示不限制；指定的软件账号必须存在，平台须为 `douyin`、`kuaishou` 或 `xhs`。`texts` 为 1～100 条，每条 1～40 字；`note` 0～80 字，`reason` 1～160 字且不可只含空白。以上文本不能包含控制字符。比较时转小写并将连续空白合并为一个空格，忽略首尾空白；返回的词条保留保存时的写法（已去首尾空白）。词库总数含停用词，超过 5000 条时整批不写入，返回 409 `keyword_limit`。
- 统计上报的 `term` 归一后不得为空、重复或残留控制字符；五个计数须为 0～1000000 的整数。按任务和归一后的词逐项保留较大值，补报、重报不累加；全部词（含之后补报的词）归入任务首次成功上报的北京时间日期。30 天只限制汇总读取，不删除旧记录，也不改变任务首次日期。
- 关键词接口不写客户端请求记录、中断日志或普通日志。关键词审计保留词条 ID、批量增量和操作原因，不写词条正文、备注或统计；原因中含已知词库内容时隐去该原因。请勿在操作原因中填写词条或上报正文。停用词拦截、草稿及发送禁用词检查由桌面端同步后执行。

## 线索归档

桌面端在任务进程结束后从本地 SQLite 读取已保存的线索，登录期间每 5 秒最多提交一批。失败后至少间隔 60 秒补传。缺少服务端任务或轮次的历史线索仅保留在本地。该流程独立于 MiniMax 调用和中断日志。

| 接口 | 约束 |
| --- | --- |
| `POST /api/v2/acquisitions/{id}/leads` | 上限 512 KiB。提交 `attemptId`、实际搜索词或入口 `entry`、1～20 条 `leads`。核对任务轮次与目标人数，按任务和客户标识去重，内容相同返回批次摘要，有冲突返回 409。桌面会话组件校验摘要并读回首条 |
| `GET /api/v2/acquisitions/{id}/leads/{key}` | `key` 为客户标识 `subject` 的 SHA-256 十六进制摘要。仅允许原设备、原软件用户持有效会话和获客授权访问，写入同样受此限制 |

[归档记录](internal/control/leads.go)包含客户标识、昵称、主页、作品地址与标题、原评论和时间、任务来源，以及已有的意向评分、需求、理由、场景、回复草稿、发送状态和回执。原文存入控制服务 bbolt 数据库，默认位于 `~/.customers-clawer/control.db`，请保护数据库和备份。只有线索业务接口传输这些记录，管理后台的诊断与进度日志不记录正文。

## 修改和发布脚本

1. 在 [behaviors](scripts/behaviors) 修改业务代码。在 `scripts/releases/<新版本号>` 复制上一版的 `flows/`、`platforms/` 和 `account-login.json`，把登录配置的 `version` 改为新编号。保留历史目录，勿复制旧 `programs/`。
2. 在 `scripts/behaviors` 执行 `pnpm install --frozen-lockfile` 和 `CI=true pnpm test:plugins`。用受保护的 `~/.config/codex/secrets/customers-clawer-publisher.pem` 运行 `pnpm publish:local <新版本号>`。发布公钥须匹配 [publisher.pub](internal/control/publisher.pub)。已有文件只允许按字节复现。在线签发密钥不能替代发布密钥。
3. 审核生成的 10 份 ESM、依赖和 `programs/index.json`，核实各入口和行为。在同一目录原子替换 `scripts/current.json`，填写新版本并保留撤销列表。通过 `GET /api/v2/acquisitions/release` 与后台脚本库读回，实际领取后核对请求摘要。运行时不需要安装源码依赖。
4. 发布后不可原地修改。回滚时切回已验证、未撤销且包含完整脚本的版本。仅有规则的 v1 无法供新版桌面端执行。紧急停用时把版本加入 `revoked`，已领取的任务在续期失败或租约失效后停止。

脚本运行在本机专用 Node 任务进程中，能使用 Playwright 页面。这是可信代码执行环境，尚无抵御恶意发布者的强沙箱。只有可信发布者可签署代码。网页后台仅查看脚本，不能编辑或发布。

## 控制接口验证

```sh
CI=true go vet ./internal/control ./cmd/control
CI=true go test -c -o target/control.test ./internal/control
```

macOS 签名完成后执行下列测试，工作目录用于读取真实发布样例。测试仅使用一次性设备和临时数据库，不访问社交平台和模型。

```sh
(cd internal/control && CI=true ../../target/control.test -test.timeout=60s -test.run '^Test(DevelopmentAdmin|DevelopmentUser|DevelopmentUserRename|DevelopmentUserNameCollision|PlatformLoginScriptAndRequestHistory|InterruptionReceipts|RecoveredVerification|CompletePrograms|CurrentRelease|V2AccessBoundary|V2RenewAndExpiry|V2SignedScriptReleaseSwitch)$')
```

可选的管理后台浏览器回归复用 `apps/app` 已安装的 Playwright 和系统 Chrome。只在临时 HTTPS 测试服务中接受测试证书，测试完成后关闭浏览器。

```sh
(cd internal/control && CI=true CONTROL_BROWSER_TEST=1 ../../target/control.test -test.timeout=80s -test.run '^TestAdminBrowser$')
```

## MiniMax 分析与回复

在 `apps/service` 下运行已构建的 `target/customers-clawer-server`，默认监听 `127.0.0.1:17836`。在新环境可先执行 `go build -o target/customers-clawer-server ./cmd/server`，macOS 开发产物按本机规则签名后运行。Windows 构建时为文件名加 `.exe`。

| 用途 | 环境变量 | 未设置时从用户主目录读取 |
| --- | --- | --- |
| MiniMax 服务端密钥 | `MINIMAX_API_KEY` | `.config/codex/secrets/customers-clawer-minimax` |
| 本地客户端访问令牌 | `CUSTOMERS_CLAWER_TOKEN` | `.config/codex/secrets/customers-clawer-service-token` |

两项凭据各用独立值，至少 32 字符。本节所有 POST 接口使用 `Authorization: Bearer <本地客户端访问令牌>` 和 `Content-Type: application/json`。上游固定使用 [MiniMax OpenAI 兼容接口](https://platform.minimax.cn/docs/api-reference/text-openai-api)。桌面端通过本机任务宿主调用，外部发送由独立行为脚本执行。

## 请求示例

`GET /healthz` 检查服务是否运行。以下调用使用本机令牌文件，不在终端打印凭据。每个新的有效 POST 请求会消耗模型额度。

```sh
curl -fsS http://127.0.0.1:17836/healthz

clawer_post() {
  sed 's/^/Authorization: Bearer /' "$HOME/.config/codex/secrets/customers-clawer-service-token" |
    curl -sS -H @- -H 'Content-Type: application/json' --data-binary "$2" "http://127.0.0.1:17836/api/$1"
}

clawer_post analyze '{
  "requestId": "example-analysis-01",
  "persona": {"business":"住宅装修","target":"小户型业主"},
  "video": {"title":"小户型装修预算怎么做"},
  "keywords": ["报价"],
  "comments": [
    {"id":"c1","candidate":1,"text":"60 平的老房子翻新大概多少钱？"},
    {"id":"c2","candidate":2,"text":"配乐好听"}
  ],
  "replyLimit": 2
}'

clawer_post reply '{
  "requestId":"example-reply-01",
  "persona":{"business":"住宅装修","target":"小户型业主"},
  "channel":"comment_reply",
  "video":{"title":"小户型装修预算怎么做"},
  "comment":{"id":"c1","text":"60 平的老房子翻新大概多少钱？"}
}'
```

## 接口约定

- `POST /api/profile` 接收 `requestId` 与 1～1000 字的 `target`，调用一次 MiniMax Flash。返回 `profile`、缺失项 `missing` 和建议 `advice`。关键词获客可传入 `searchPlatform`（`douyin` 或 `kuaishou`），同一次请求额外返回 1～5 个有序去重的 `searchTerms`。自动建议通常覆盖 3～5 种作品搜索角度，商家指定的词优先。单一业务的地区与业务词在服务端组合，详细规则和公开资料见[如何选择作品搜索词](../../docs/workflow/customer-profile.md#如何选择作品搜索词)。原描述清晰度按行业、需求、范围、有效行动和排除项每项 20 分计算。只预览不会改变任务。
- 用户确认后，在 v4 分析请求附加 `profile`，包含 `version: 1`、行业 `industry`、可编辑描述 `description`、门槛 `minimum`（1～100 整数）和原描述清晰度 `clarity`。服务端使用画像专用分类提示，原脚本的 instruction 仍按 v4 校验，避免旧评分格式干扰新输出。只有达标的 yes 返回 `fit`，含版本、门槛、业务对象 object、本人项目 project、行动 action、总分 total 和评论原文片段 evidence。分值由服务端计算，控制服务归档时再次检查。未应用不传 profile，响应无 fit。详见[画像 v1 方案与示例](../../docs/workflow/customer-profile.md)。
- `POST /api/search` 使用 MiniMax-M3.1-Flash。传入 `requestId, target, instruction`，返回 `term`。旧版模型服务明确拒绝画像请求中的平台字段时，桌面端在任务创建前通过此接口逐词获取建议，最多 5 次。超时或结果不明确时不会自动重发。
- `POST /api/analyze` 传 `version: 4` 启用逐条判断。传入 `requestId, persona.target, instruction, comments`，可附上 `video.title, keywords, scenarios`。每次同一作品 1～20 条，场景按顺序最多 10 个。返回按输入顺序排列的 `decisions`，每条含从 1 开始的 `index`、`match`（yes、no、unsure）、`score`、`scenario`、`demand` 和 `reason`。yes 得 1～3 分，场景号从 1 开始，0 表示未命中。其余判断的分数和场景号均为 0。遗漏、重复、越界会拒绝整批结果。
- 省略版本或指定 v3 时，`POST /api/analyze` 默认使用 `MiniMax-M3.1-Flash`。一次分析同一作品下的 1～1000 条评论。`id` 为唯一字符串，`candidate` 是正整数，同一人用相同编号。可选 `keywords` 最多 10 项，`replyLimit` 默认 20，范围 1～50。兼容 v3 手动筛选字段，显式传入时使用 `version: 3`、`complete: true`、`channel: "manual"`。
- v3 返回 `plan.kind = "lead_selection"`，`plan.selections` 按意向排序，每人最多一条，包含 `commentId` 与 `reason`。无合适人选返回空数组。`intentScores.byCommentId` 按原评论 ID 给出 1 一般相关、2 明确咨询、3 询价或购买意向。
- `POST /api/reply` 默认使用 `MiniMax-M4`。传入一条 `comment`，通过 `channel` 选择 `comment_reply` 公开回复或 `private_message` 私信，返回 `commentId`、`channel` 和 `text`。可用 `instruction` 指定脚本的回复要求。
- `POST /api/inbox-reply` 使用 `MiniMax-M4`，接收 `{requestId,instruction,messages}`。`instruction` 为 1～1000 字；`messages` 按时间从早到晚传入 1～20 条 `{role,text}`，每条 1～2000 字，总计不超过 8000 字。角色只能是 `customer` 或 `self`，最后一条须为 `customer`。不传昵称或平台编号，不记录请求正文。正常返回 `{text}`；模型仅返回 `[HANDOFF]` 时，接口返回 `{handoff:true}`。空白、多行或超过 100 字的输出返回 502 `invalid_model_output`，不重试，也不发送私信。
- `/api/analyze` 和 `/api/reply` 均需非空 `persona` 对象及 `requestId`，可用 `model` 指定以上任一模型。模型接口请求体上限 128 KiB，单次上游超时 90 秒。分析和评论回复模型会收到人设、作品文字和评论正文，分析还会附带候选编号、筛选词以及场景条件或 v3 数量限制。评论 ID、视频 ID 和 URL 由服务端保留。
- `POST /api/receipt` 只查回执，使用相同 Bearer 凭据，提交 `op`（`profile`、`search`、`analyze`、`reply` 或 `inbox-reply`）、`requestId` 和 `digest`（原始 JSON 请求体字节的 SHA-256 小写十六进制）。返回原 HTTP 状态和结果。处理中或摘要冲突返回 409，缺失或过期返回 404，任何情况下都不会发起模型调用。404 不能证明原请求未计费。详见[运行器的等待策略](../../docs/workflow/runtime.md#2026-12-19-ai-服务等待与人工继续)。
- 同一接口内每次新操作使用新的 `requestId`，允许 1～128 个英文字母、数字和 `._:-`。同一进程保存已完成结果 15 分钟，重放时带有 `X-Idempotent-Replay: true`。同 ID 不同内容返回 409，同 ID 正在处理也返回 409。重启或到期会丢失记录，超时后请先核对上游用量。
- 400 表示输入无效，401 表示本地令牌无效，413 表示请求过大，415 表示格式错误，429 表示限流或服务繁忙，502 表示上游拒绝或返回内容校验失败，504 表示模型调用结果不明。服务不会自动重试。
