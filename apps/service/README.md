# 智能获客本地 API

使用 Go 1.23+。在 `apps/service` 下运行已构建的 `target/customers-clawer-server`，默认监听 `127.0.0.1:17836`。在新环境可先执行 `go build -o target/customers-clawer-server ./cmd/server`，macOS 开发产物按本机规则签名后运行。Windows 构建时为文件名加 `.exe`。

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
