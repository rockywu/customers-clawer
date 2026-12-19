# 获客脚本与 Go 服务对接方案

当前桌面版使用[协议 2 与软件登录](../README.md#软件账号和获客接口)，以 `schema: 3` 领取 [v5 完整行为脚本](behavior-design.md)。[发布操作](../README.md#修改和发布脚本)与[请求追踪](../README.md#客户端请求记录)见服务端说明。下文保留协议 1 的历史设计、字段和规则样例，仅适用于旧版开发入口。

下一阶段的[文件协议](../../../docs/workflow/format.md)与[发布迁移](../../../docs/workflow/release.md)单独维护。下列旧协议示例不能作为新版通用脚本导入。

## 一次任务怎么运行

以“抖音关键词找客，筛出 3 人”为例。用户在本机输入关键词。服务端只知道平台、模式、目标人数和是否启用本地筛选。它分配 `acquisitionId`，选择当前版关键词流程和抖音的关键词定位规则。客户端拿到两份 JSON 后，把关键词填到本机搜索框。服务端只收进度数量和状态。

```mermaid
sequenceDiagram
  participant D as 桌面端 Rust
  participant G as Go 控制服务
  participant W as 一次性采集进程
  D->>G: 创建任务，requestId 和四项业务字段
  G-->>D: acquisitionId，固定发布版本
  D->>G: 领取，schema 和全新 nonce
  G-->>D: attemptId，90 秒租约，签名加密包
  D->>D: 验签、解密、检查任务与设备绑定
  D->>W: 内存管道传入流程与页面规则
  W->>W: 核验账号，用本地输入执行，结果本地去重
  loop 每 30 秒或进度变化
    D->>G: attemptId，seq，累计人数
    G-->>D: 续期或要求停止
  end
  W-->>D: 关闭所属浏览器，清理脚本，进程退出
  D->>G: 报告完成、中断或确认停止
  opt 中断后继续
    D->>G: 原 acquisitionId，新 nonce
    G-->>D: 原发布版，新 attemptId，新密文
  end
```

**版本规则**  新任务自动取当前版本。在跑的任务继续使用创建时的版本。中断后继续也固定原版，防止脚本改动让已采集的 2 人和剩下的 1 人遵循不同规则。旧版有问题时撤销它，终止旧任务，按新版本另建任务。客户端只有接入这套协议后才会受控，旧版离线程序仍能独立运行。

## 从现有桌面端提取什么

以下源码路径相对 `apps/app`。样例来自 `8c5de8a`。保持桌面端不变，所以这些文件是服务端初始版本，后续发布不从客户端反向覆盖。

| 行为 | 现有代码 | 服务端可调整 | 桌面端必须保留 |
| --- | --- | --- | --- |
| 登录和本人核验 | `runner/local-login.ts`、`identity.ts`、`kuaishou-live-owner.ts` | 规定核验步骤和最长等待时间 | 官方站点、本人身份、会话和直播账号归属核验 |
| 搜索和同行作品 | `plugins/douyin-crawler/src/douyin.ts`、`douyin-search-submission.ts`，`plugins/kuaishou-crawler/src/kuaishou.ts`、`keyword-player.ts` | 搜索框、作品卡片、等待条件 | 来源域名、搜索响应归属、卡片与作品匹配 |
| 评论和直播采集 | `plugins/playwright-tools/src/collect-chain.ts`、`comment-pagination.ts` | 评论入口、直播行、正文和用户定位 | 翻页、解析响应、来源证据、时效、目标限制 |
| 筛选和保存 | `runner/worker.ts`、`src-tauri/src/jobs.rs` | 选择本地筛选类型 | 关键词、原始评论、用户标识和 SQLite 去重 |
| 回到原作品、定位原评论 | `plugins/playwright-tools/src/source.ts`、`comment-target.ts`、`outreach-chain.ts` | 仅参考样例 | 按作品、评论 ID、作者与正文交叉核验，不用列表序号猜测 |
| 公开回复和私信 | `outreach-chain.ts` 的 `originalComment`、`profileMessage`，`plugins/douyin-crawler/src/private-message.ts` | 仅参考样例 | 独立发送授权、收件人、内容、去重和回执。结果未知不得重发 |
| 判断验证、等待人工完成 | `runner/risk-guard.ts`、`verification-snapshot.ts`、`verification-text.ts`、`search-recheck.ts` | 仅参考样例 | 采集遇到验证中断，由本人处理。恢复时复核账号和来源，禁止关闭检测 |

[抖音参考动作](reference/douyin.json)和[快手参考动作](reference/kuaishou.json)含定位、回复、私信和验证的拆分。服务只读取 `releases` 下的固定文件。协议 1 没有对外发送能力，也不会调用 MiniMax。当前本地线索表没有保存完整 `SourcePath`，以后接入定位须在本机补齐作品 ID、评论链、主体 ID 类型和来源证据。

## 两份脚本

| 下发字段 | 当前脚本来源 | 使用方式 |
| --- | --- | --- |
| `scripts.flow` | [关键词](releases/1/flows/keyword.json)、[同行](releases/1/flows/peer.json)、[直播](releases/1/flows/live.json) 三选一 | 按模式选取步骤、等待条件和超时 |
| `scripts.selectors` | [抖音](releases/1/platforms/douyin.json)、[快手](releases/1/platforms/kuaishou.json) 二选一，再取对应模式 | 只下发本次用到的命名定位规则 |

例如抖音改变搜索输入框时，复制发布版，改 `platforms/douyin.json` 的 `keyword.search`。如果输入框出现较慢，同时调整 `flows/keyword.json` 中 `wait.visible` 的 `timeoutMs`。两份脚本封装在同一个签名包中，客户端不能从不同版本拼接。

每个模式有固定的必需步骤。`account.verify` 上限 300 秒，其余必需步骤每次上限 60 秒，最小 1 秒。可选 `wait.visible` 每次 1～30 秒，只允许在以下步骤之前各插入一次。

| 下一步 | 允许等待的定位名 |
| --- | --- |
| `search.submit` | `search` |
| `works.list` | `cards` |
| `comments.read` | `commentButton` |
| `messages.read` | `liveRows` |

视频模式的 `works.list → work.open → comments.read → filter.local → lead.save` 由现有采集循环按作品和评论重复，直播模式按消息重复读取、筛选和保存。达到目标、用户停止、来源耗尽、授权失效或本地硬时限到达时结束。`target` 统计整项任务的不同用户数，恢复时不重新计数。

服务端以固定文件名、步骤顺序、定位名称和长度校验配置。发布者须可信。服务没有验证 CSS 在网页上实际命中的元素。**桌面端必须独立校验**定位语法、页面域名、目标元素角色及操作结果，不能把定位字符串交给通用点击器。不得接受任意 JS、命令、下载地址、外部请求、绕过核验或新增发送动作。新增解析算法、平台登录机制或未内置的动作仍需升级桌面端。当前配置只支持已有操作的组合和参数。

## 接口协议 1

独立入口 `apps/service/cmd/control`，仅在 `-dev-v1` 模式提供 `http://127.0.0.1:17838/api/v1/acquisitions`。下表路径相对于该地址。每次携带 `Authorization: Bearer <设备令牌>`。POST 体为 JSON 对象，`Content-Type: application/json`，上限 4096 字节，不带查询串。业务字段之外只允许协议所需的标识和状态，不附带关键词、链接、账号、昵称、Cookie 或评论。设备标识为控制服务分配的随机代号，与平台账号无关。

| 方法 | 相对路径 | 请求和结果 |
| --- | --- | --- |
| GET | `/release` | 返回 `{"schema":1,"version":1}`。启动或空闲时可查询，创建任务时由服务端重新取当前版本 |
| POST | 根路径 | 创建，返回任务状态。相同设备、相同 `requestId` 和相同输入读回原任务，改变输入返回 409 |
| GET | `/{acquisitionId}` | 查询任务及最后确认的序号、人数和租约，不返回脚本 |
| POST | `/{acquisitionId}/claim` | 领取两份脚本，返回任务状态及 `envelope` |
| POST | `/{acquisitionId}/events` | 上报累计进度、续期或结束，返回最新任务状态 |
| POST | `/{acquisitionId}/cancel` | 请求体 `{}`。未执行可直接取消，执行中要等停止确认 |

**创建请求**

```json
{"requestId":"11111111111111111111111111111111","platform":"douyin","mode":"keyword","target":3,"filter":"local_any"}
```

`platform` 允许 `douyin | kuaishou`，`mode` 允许 `keyword | peer | live`，`target` 为 1～10000 的整数。`filter` 为 `none` 或 `local_any`，后者在本机匹配任意一个筛选词。`requestId` 和 `nonce` 使用 16 字节加密随机数的 32 位小写十六进制表示。示例值仅用于说明结构。新业务请求必须换 `requestId`，网络重试沿用原值。

**创建响应**

```json
{"acquisitionId":"22222222222222222222222222222222","version":1,"state":"ready","seq":0,"saved":0}
```

**领取请求和响应结构**

```json
{"schema":1,"nonce":"33333333333333333333333333333333"}
```

```json
{
  "acquisitionId":"22222222222222222222222222222222",
  "version":1,"state":"running","seq":0,"saved":0,
  "attemptId":"44444444444444444444444444444444",
  "leaseUntil":1800000090,"envelope":"<JWS Compact>"
}
```

`acquisitionId` 贯穿任务、进度、本地线索和停止确认。`attemptId` 区分每轮执行。领取响应丢失且 `seq=0`、租约有效时，相同 nonce 可重取同一轮次的密文，不增加租期。不同 nonce 并发领取返回 409。已中断或过期再次领取必须用新 nonce。旧轮次事件被拒绝。

**事件请求**

```json
{"attemptId":"44444444444444444444444444444444","seq":1,"type":"progress","saved":2}
```

- 每次领取从 `seq=1` 开始上报，每次递增 1。`saved` 是全任务累计人数，不得倒退或超过目标。最后一条相同事件重放返回当前状态，不重复续期。
- `progress` 在未到期时续期 90 秒。建议每 30 秒发送一次，即使浏览器在等待。时间字段均为 Unix 秒。桌面端要看响应中的 `state` 和 `seq`，不能仅看 HTTP 200。
- `completed` 要求累计人数等于目标。不可恢复的失败用 `failed`，可恢复的中断用 `interrupted`。终态为 `completed`、`failed` 或 `cancelled`。状态来自设备上报，服务端不能独立证明真实获客人数。
- 停止时先关闭任务浏览器、确认进程已停，再报 `stopped`。执行中取消或撤销返回 `stopping`，此时普通进度不会续期或消耗序号。使用服务端最后确认的 `seq + 1` 报停止。服务端不会因超时伪造物理停止。
- 超期查询为 `expired`，旧轮次不能继续工作。恢复前在本机确认旧进程已停止，重新领取后核实原账号和已保存结果。若已有记录比服务端进度多，按本机记录继续并补报，人数更少时中断核对，禁止清空重跑。
- 失败响应为 `{"error":"..." }`。400 参数或协议错误，401 设备凭据无效，404 任务不存在或不属于该设备，409 输入冲突、版本被原地改写、nonce 重用或状态冲突，415 媒体类型错误，503 发布不可用。发生 409 先查任务。服务不可用时不得自行切换到未受控执行。

## 密钥和内存生命周期

1. 设备在本机生成 P-256 密钥对。独立设备令牌与公钥由可信渠道预登记。服务端只接受已登记的公钥，业务请求不能替换它。服务端签名使用独立的 Ed25519 私钥。设备内置可信签名公钥和对应 `kid`，禁止信任响应自带的公钥。
2. 服务端将清单编码为 UTF-8 JSON，以接收方设备的 P-256 公钥执行 JWE Compact，限定 `ECDH-ES` 和 `A256GCM`。再对完整 JWE 字符串签发 JWS Compact，限定 `EdDSA`、`typ=clawer-script+jws`。`kid` 是 Ed25519 原始 32 字节公钥的 SHA-256 小写十六进制值。
3. 桌面端初步检查长度和算法，使用预置信任根验签，再解密。清单字段为 `schema, acquisitionId, attemptId, deviceId, nonce, issuedAt, expiresAt, version, saved, input, scripts`。`input` 是原始创建请求的五个字段。核对所有绑定关系、当前请求、版本、时间窗口和本机能力，拒绝重放。`expiresAt` 限制首次打开包的时间，之后每次续期只在受认证连接内生效。
4. 未来由 Rust 处理密钥和验签解密。通过匿名管道将已校验配置送入本任务独占的 Node 进程，不经 Vue、命令行、环境变量、磁盘、日志、SQLite 或 HTTP 缓存。为现有 stdin 停止命令加分帧。正常、取消、超时和异常退出均清零可控缓冲区，关闭管道，回收进程。保留任务和进度，不保留脚本密文或明文。JS 垃圾回收、操作系统交换区和崩溃转储都可能留下副本，不能承诺物理内存绝对擦除，也不能阻止拥有本机调试权限的人查看运行内容。
5. 服务端在 bbolt 保存任务、版本快照和领取记录，重启后仍能重新签发。密钥轮换需先向桌面端发布新公钥，再切换签名私钥。设备注销需要更新登记并重启当前服务。公网接入前需要 HTTPS、用户与设备绑定、受控密钥管理、访问限流和审计。当前仅按设备隔离，没有企业租户和用户授权系统。

## 桌面端下一步接入顺序

| 入口 | 改动和验收条件 |
| --- | --- |
| `src-tauri/src/jobs.rs` 的 `launch` | 授权操作仍独立。采集先保存本地随机 `requestId` 和冻结输入，再向服务端创建。将远端 ID、轮次、版本和已确认序号关联本地 `jobs.id`，避免重试产生第二条本地任务 |
| `runner/worker.ts` 和 `runner/platforms.mjs` | 每次创建独立的配置对象，注入对应平台的 `ChainDefinition`。复用 `collectChain`，不修改进程全局定义。处理现有平台插件中闭包引用固定定位规则的地方，逐项证明确实采用下发值 |
| `runner/search-recheck.ts` 和平台插件 | 复核流程与正式采集共用本轮定位规则。验证风控、域名、账号和来源的本地硬限制不受脚本控制 |
| `jobs.rs` 的 `stop`、`reconcile` 和 `worker.ts` 的 `report` | 本机优先停止，离线时保存待确认事件。恢复复用原任务和原账号，按 `acquisitionId + subject` 去重。严格防止租约失效后继续采集 |

桌面端验收要包含一次只改服务端定位规则的升级、运行中切版、中断重领、过期停止、签名篡改、跨设备拒绝、发布撤销和运行目录无脚本残留。Windows 与 macOS 分别实测。旧客户端要先升级一次才能启用上述行为。
