# 智能获客 Go 服务

[软件登录、密钥有效期和后台停用规划](auth-plan.md) 处于讨论阶段。当前控制接口仍使用预登记的设备凭据。

两个命令都在 `apps/service` 下运行，互不依赖。Go 最低版本为 1.24，来自 JWE/JWS 库 `go-jose/v4` 的要求。单机任务状态使用 bbolt，部署一个进程独占一个数据库文件。

| 命令 | 监听地址 | 功能 |
| --- | --- | --- |
| `cmd/control` | `127.0.0.1:17837` | [任务协议、脚本分类与桌面端接入](scripts/README.md)，不读取 MiniMax 密钥 |
| `cmd/server` | `127.0.0.1:17836` | 分析与回复草稿，保留原接口 |

## 启动获客控制服务

在 `apps/service` 目录构建。Windows 可执行文件增加 `.exe`，macOS 开发构建按本机规则签名并核验后运行。

```sh
go build -o target/customers-clawer-control ./cmd/control
```

首次使用前，在受保护的目录 `~/.config/codex/secrets/` 准备以下两个文件。开发环境目录权限 `0700`，文件 `0600`。不要将文件放入 Git。接入方在自己的设备上生成 P-256 密钥对，仅向服务端登记公钥。

| 默认文件 | 参数 | 格式 |
| --- | --- | --- |
| `customers-clawer-signing.pem` | `-signing-key` | Ed25519 私钥，PKCS#8 PEM，块名 `PRIVATE KEY`。公钥通过独立可信渠道随应用发布 |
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

默认状态文件 `~/.customers-clawer/control.db`，可通过 `-db` 设置。备份时保护任务和脚本快照。当前不提供自动清理，运行规模扩大前需要制定保留期限。控制接口仅绑定本机回环地址，不能直接用于跨机器生产分发。

## 修改和发布脚本

1. 从 `scripts/releases/1` 复制一份完整目录到新版本，例如 `scripts/releases/2`。只修改新目录中的流程或平台规则，保留已经发布的文件。目录和文件只能由可信发布者写入。
2. 检查两平台三种模式的文件、定位和超时。以匹配的桌面端版本验证页面效果。服务仅校验结构与允许的操作，不会自动访问抖音或快手。
3. 在同一目录生成新版 `current.json`，再原子替换原文件，内容例如 `{"version":2,"revoked":[]}`。保留先前需要撤销的版本号。通过带设备身份的 `GET /api/v1/acquisitions/release` 读回版本号。第一次成功读取或创建任务会固定这版的完整配置快照。同一版本内容变化将返回 `409 version_modified`，配置损坏返回 503。
4. 需要回滚时把 `version` 切回已验证且未撤销的版本。紧急停用旧版可以设置 `{"version":2,"revoked":[1]}`。接入后的客户端通过下一次心跳或查询收到停止要求，离线客户端最迟在本轮租约失效时停止。普通切版不会自动中断正在执行的任务。

## 控制接口验证

```sh
CI=true go vet ./internal/control ./cmd/control
CI=true go test -c -o target/control.test ./internal/control
```

macOS 签名完成后执行下列测试，工作目录用于读取真实发布样例。测试仅使用一次性设备和临时数据库，不访问社交平台和模型。

```sh
(cd internal/control && CI=true ../../target/control.test -test.timeout=60s -test.run '^Test(RoutesAndEnvelope|IsolationAndLifecycle|CurrentRelease|AllowedWait|ReleaseRestartAndStop|CancelDuringBadRelease)$')
```

## MiniMax 分析与回复

在 `apps/service` 下运行已构建的 `target/customers-clawer-server`，默认监听 `127.0.0.1:17836`。在新环境可先执行 `go build -o target/customers-clawer-server ./cmd/server`，macOS 开发产物按本机规则签名后运行。Windows 构建时为文件名加 `.exe`。

| 用途 | 环境变量 | 未设置时从用户主目录读取 |
| --- | --- | --- |
| MiniMax 服务端密钥 | `MINIMAX_API_KEY` | `.config/codex/secrets/customers-clawer-minimax` |
| 本地客户端访问令牌 | `CUSTOMERS_CLAWER_TOKEN` | `.config/codex/secrets/customers-clawer-service-token` |

两项凭据各用独立值，至少 32 字符。两个 POST 接口使用 `Authorization: Bearer <本地客户端访问令牌>` 和 `Content-Type: application/json`。上游固定使用 [MiniMax OpenAI 兼容接口](https://platform.minimax.cn/docs/api-reference/text-openai-api)。服务只生成结果和草稿。桌面端需另行接入。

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

- `POST /api/analyze` 默认使用 `MiniMax-M3.1-Flash`。一次分析同一作品下的 1～1000 条评论。`id` 为唯一字符串，`candidate` 是正整数，同一人用相同编号。可选 `keywords` 最多 10 项，`replyLimit` 默认 20，范围 1～50。兼容 v3 手动筛选字段，显式传入时使用 `version: 3`、`complete: true`、`channel: "manual"`。
- 返回 `plan.kind = "lead_selection"`，`plan.selections` 按意向排序，每人最多一条，包含 `commentId` 与 `reason`。无合适人选返回空数组。`intentScores.byCommentId` 按原评论 ID 给出 1 一般相关、2 明确咨询、3 询价或购买意向。
- `POST /api/reply` 默认使用 `MiniMax-M4`。传入一条 `comment`，通过 `channel` 选择 `comment_reply` 公开回复或 `private_message` 私信，返回 `commentId`、`channel` 和 `text`。
- 两个接口均需非空 `persona` 对象及 `requestId`，可用 `model` 指定以上任一模型。请求体上限 128 KiB，单次上游超时 90 秒。模型会收到人设、作品文字和评论正文，分析还会附带候选编号、筛选词和数量限制。评论 ID、视频 ID 和 URL 由服务端保留。
- 同一接口内每次新操作使用新的 `requestId`，允许 1～128 个英文字母、数字和 `._:-`。同一进程保存已完成结果 15 分钟，重放时带有 `X-Idempotent-Replay: true`。同 ID 不同内容返回 409，同 ID 正在处理也返回 409。重启或到期会丢失记录，超时后请先核对上游用量。
- 400 表示输入无效，401 表示本地令牌无效，413 表示请求过大，415 表示格式错误，429 表示限流或服务繁忙，502 表示上游拒绝或返回内容校验失败，504 表示模型调用结果不明。服务不会自动重试。
