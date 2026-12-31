# A3-1 监听进程与 Rust 接线

当前范围是监听、补查、入库、既有主动私信的出站识别、桌面端调度与设置、回复草稿及人工接管命令。没有收件箱界面、私信发送命令或「标记为已发送」。

## 进程协议

启动命令：`node <runner>/worker.js <用户工作区> --inbox <本机资料目录ID> <A1账号ID>`。复用现有 runner 打包及受限环境，关闭 stderr 并去掉 Node/Playwright 调试与覆盖率输出。两个 ID 均为 32 位小写十六进制。平台身份从该用户数据库的 `platform_accounts.owner` 读取，不放入命令行；`platform_account_policies` 必须能用本机 ID 查到同一 A1 ID。两个 ID 的用途不同：本机 ID 管理 Chrome 目录，A1 ID 是收件箱表的业务键。

1. Rust 取得现有账号目录锁，调用 `desktop-session` 的 `platform_login`（`platform: "douyin", mode: "verify"`）。启动后 15 秒内将 `{"op":"verify","scriptVersion":版本,"scripts":签名程序,"leaseMs":毫秒}` 写入 stdin 并以换行结束；之后用 `account_lease` 给核验票据续期，对 worker 发送 `{"op":"verify_lease","leaseMs":毫秒}`。核验仍有 330 秒总上限。
2. 收到 stdout 的 `verified` **才**调用 `inbox_claim`。worker 已完成 `douyin.verify`、核对实际身份及 Cookie、账号策略和平台验证状态；此时尚未订阅。Rust 校验领取结果和剩余租约后，发送 `{"op":"listen","leaseMs":毫秒}`。此帧只在 `verified` 后接受。核验票据不等于监听授权；票据留在 Rust 与 `desktop-session`，不传给 runner。
3. Rust 用 `inbox_renew` 续租，对 worker 发送 `{"op":"inbox_lease","leaseMs":毫秒}`。毫秒数应扣除 Rust 发起请求至下发所耗时间；worker 只接受 `1..=90000`，用墙钟与单调时钟中较早的期限，过期后不能续活。监听没有总时限。`listening` 表示订阅已建立、补查结果已经落库，**不保证补查完整**。
4. 控制行：`stop`（主动关闭、让位、退出或未知中断），以及 `account_paused`、`inbox_in_use`、`authorization_lost`、`network_interrupted`（失败即发送对应控制行，不补发续期帧）。读到 EOF 或 SIGTERM 也停止。停止请求后给 worker 4 秒退出；逾时终止本次启动的子进程，仍须确认 Chrome 资料目录及本机独占锁释放才允许让位，不以一条 stdout 作为退出确认。让位上限为 18 秒，超时不强启；定时任务记录启动失败与原因，不标为账号忙而跳过。正常停止、失败和启动中止均应尽力 `inbox_release`；网络不可达时依靠短租约到期，禁止以释放失败为由继续监听。

stdout 只输出固定状态、每行一个，不输出票据、平台身份或私信：`verified`、`listening`，以及终态 `stopped`、`off`、`lease_expired`、`settings_changed`、`verification_required`、`identity_changed`、`verify_failed`、`interrupted` 和上述四种授权失败。退出码：`0` 为正常 `stopped` / `off`，`1` 为其他终态，`2` 为清理存在异常（保留 stdout 的终态原因）；被外部终止可能没有终态。前台任务遇到验证且未完成时才阻断已有监听设置；监听的验证阻断不拦定时采集，只由显式核验成功清除。应用或软件账号退出先停止并回收 worker、尝试释放票据；若 Chrome 目录仍占用，只限时等待并记录 `cleanup_failed`，不强开该目录。软件会话仍有效时，`authorization_lost` 间隔 60 秒重试。

## desktop-session

| stdin JSON | 成功响应业务字段 |
| --- | --- |
| `{"op":"inbox_claim","account":"<A1账号ID>"}` | `ticket`、`leaseMs` |
| `{"op":"inbox_renew","ticket":"<ticket>"}` | `leaseMs` |
| `{"op":"inbox_release","ticket":"<ticket>"}` | `ok: true` |

成功行另有现成的 `userId`、`sessionId`、`remaining`。失败行的 `error` 是 `account_paused`、`inbox_in_use`、`authorization_lost`、`network_interrupted` 或 `interrupted`（未知中断或响应异常）。Go 已从服务租约减去 1000 毫秒作为服务端秒级取整余量；Rust 仍需扣除实际链路耗时。不要记录原始帧或票据。

## 本机数据库

在每个软件用户自己的 `collection.sqlite` 里，于既有 `jobs`、`leads`（含 `local_path`、`detail`）和平台账号相关表迁移完成后，执行 [`inbox-schema.sql`](inbox-schema.sql)。必须在任何监听、或可能主动发出抖音私信的 worker 启动前建好：`inbox_settings`、`inbox_conversations`、`inbox_messages`、`inbox_drafts`、`inbox_outbound`。不要由 runner 临时建表，不要归档这些表。

- 设置 JSON 用 `mode: "off"|"draft"`、`audience: "leads"|"all"`、`requirements`、`humanWords`、`quietStart`、`quietEnd`。有效变更递增设置版本，作废旧草稿、清除正文，并停止旧进程再按需启动。仅更新 `status` 不递增设置版本。
- 首次启用或主动关闭后重开，写入 `activation: "first"|"reopen"`、`activated_at`（启用命令时 Unix 毫秒）并将 `last_active` 清零；临时让位、中断、退出和重启均保留这两个时间戳及检查点。`last_active` 由 runner 在补查完成后更新。`status` 由 Rust 管理，`history` 和 `unmatched` 由 runner 管理；工作区只暴露状态和计数，不暴露消息正文。
- `gap=1` 是未覆盖已确认位置的持久风险，不会因后续某一次补查成功自动清除。`manual` 与 `other_until` 分开；24 小时的暂停到期不解除其他人工原因。`history=complete` 仅指所读取的 SDK 缓存证据，不是平台全量历史承诺。
- 现有本地工作流主动私信记录出站的会话、对方 UID、clientId、serverId 和确认结果；旧签名程序没有此回调，只能在监听时以同一账号、同一线索、已有成功私信的**精确平台回执**兼容识别。缺失回执仍按来源未知处理，不对比正文或发送时间，不修改已发布脚本。
- 范围内的双向文字均可入库，后续用 `direction='out'` 映射为 `role: self`。超过 5 分钟的未来时间不能推进检查点；同一时间的平台编号不同不算重复。中断期间手机回复的暂停截止时间按回复时间加 24 小时，无时间时以收到时间计算。
- `inbox_settings_read` / `inbox_settings_save` 接收 `sessionId` 和工作区平台账号 `id`（保存另传 `settings`），读取和写入的键仍为 A1 ID。旧版 `legacy-douyin` 目录不满足监听进程的 32 位本机 ID 协议，本段不迁移该目录。`accounts[].inbox` 只返回 `status`、`history`、`unmatched`、`manual`（人工处理、待人工查看或暂停未到期）、`gaps`、`pendingDrafts`（未过期的待查看草稿数）。

## 草稿处理

- 监听补查落库且 Rust 已将账号状态设为 `listening` 后，独立循环才取待处理会话。同一监听进程串行生成，请求等待不阻塞收消息、续租或健康检查。等待的起点、截止、末条消息和失效时间写库：首条等 10 秒，等待期间后续消息从到达起等 6 秒，最多 60 秒。旧版已经入库但没有等待记录的消息不回填任务。
- 处理前及接收结果后核对监听授权、会话版本、末条客户消息、设置版本、抖音及全局禁用词版本、时效、回复范围、人工接管／暂停、漏消息标记和不回复时段。服务端禁用词快照尚未同步时不生成。时段按北京时间解释，含开始不含结束；跨午夜有效，开始等于结束表示不限制。客户末条消息超过 30 分钟不生成，标记 `expired`；已生成草稿也按这条消息的时间失效，而非按生成时间续期。
- 复用 `semantic` 的模型请求、令牌与回执协议，只发送 `requestId`、`instruction` 和按时间正序的 `messages: [{role,text}]`。最多 20 条、合计 8000 Unicode 字、每条最多 2000 字，保留近端连续片段，末条必须是客户文字。不从会话或线索取昵称、平台编号、会话编号加入请求；客户自己写进聊天的文字仍属于输入。请求前写入编号和请求摘要，不另存请求正文。
- 明确未提交（本机连接拒绝、拒绝鉴权、限流或繁忙）时，10 秒后用原编号和相同正文重试。只要可能已提交（包括进程中断、响应丢失），就改用 `/api/receipt`；回执缺失、过期或模型服务重启也不重新提交。已被服务缓存的上游错误只查原回执，在 30 分钟窗口内不另开请求。`handoff`、非法输出、禁用词命中均转人工，不再请求。只在 `inbox_drafts` 保存成功草稿正文，作废时置空；不把私信、草稿或这些接口的正文写入线索、任务配置、日志、诊断或归档。这里的清除指更新数据库字段，不承诺 SQLite 文件、备份或 Chrome 缓存上的物理擦除。

## 收件箱命令（供界面接线）

通用输入 `sessionId` 为当前软件登录会话，`id` 为工作区的本机平台账号 ID，不是 A1 ID。所有查询使用该软件账号自己的数据库，校验已核验、未移除的抖音账号，再用其 A1 键读写。对指定会话的读写必须传 `conversationId` 与该会话最新 `version`，不匹配返回「会话已变化，请刷新后重试。」；其他账号的会话返回「未找到会话。」。`limit` 默认 30，范围 1–100。

| 命令 | 额外输入 | 输出 |
| --- | --- | --- |
| `inbox_list` | `cursor?: {conversationId, version}`、`limit?`；首屏没有目标会话，省略 `cursor` | `{conversations, nextCursor}`；`nextCursor`为下一页版本游标或 `null`。会话按最近已知消息时间倒序。 |
| `inbox_open` | `conversationId`、`version`、`offset?`（默认 0）、`limit?` | `{conversationId, version, messages, nextOffset, draft}`；从最新一页开始取，每页最新在后。`nextOffset` 为更早一页的偏移或 `null`。草稿为空时 `draft=null`。 |
| `inbox_pause` | `conversationId`、`version` | `{conversationId, version}`；转为不限期人工处理，直到用户恢复，清除等待并作废现有草稿。 |
| `inbox_resume` | `conversationId`、`version` | `{conversationId, version}`；清除人工处理、定时暂停、漏消息和旧等待。恢复时或之前的消息不会重新触发生成，历史文字只可作新消息的上下文。 |
| `inbox_draft_dismiss` | `conversationId`、`version` | `{conversationId, version}`；仅作废当前待查看草稿并清空正文，不转人工、不触发重新生成。 |

- `conversations[]`: `{conversationId, version, displayName, lastMessage, state, hasDraft, manualReason, gap, pausedUntil}`。`displayName` 来自该抖音账号的本地获客记录；缺失或身份冲突时为「抖音用户」。`lastMessage` 是消息对象或 `null`。`state` 为 `idle`、`waiting`、`draft`、`needs_review`、`manual` 或 `paused`；`pausedUntil` 为有效暂停的 Unix 毫秒或 `null`。`gap` 始终单独返回。
- `messages[]` 与 `lastMessage`: `{id, role, kind, at, text}`。`id` 是该会话内消息编号，`role` 为 `customer` 或 `self`，`kind` 是已入库的消息种类，`at` 是 Unix 毫秒或 `null`，非文字的 `text` 为 `null`。
- `draft`: `{state, text, reason, createdAt, lastMessageId}`。用户可见状态为 `pending`（待查看）或 `obsolete`（已作废，`text=null`）；尚未生成的请求和回执不暴露。时间均为 Unix 毫秒。
- `manualReason` 固定代码：`manual_pause`、`other_reply`、`history_gap`、`human_keyword`、`unsupported_message`、`unverified_time`、`out_of_order`、`expired`、`model_handoff`、`invalid_model_output`、`forbidden_word`，或 `null`。作废 `reason` 固定代码：`new_message`、`other_reply`、`settings_changed`（含禁用词版本变化）、`expired`、`history_gap`、`outside_scope`、`paused`、`resumed`、`dismissed`。界面自行翻译代码，不显示内部错误或模型的原始响应。

真机仍需验证：抖音的文字类型与账号 UID、网络断开或页面重载时补查覆盖、手机回复及主动私信回显、Chrome 退出和目录释放、窗口满的定时让位和自动恢复、设备间独占与停用、平台验证阻断、应用及软件账号退出释放。Chrome 自己的 SDK 缓存不属于此独立数据库，不能据此声称浏览器没有缓存平台内容。

草稿真机验收还须确认：真实回调与补查的顺序及连续消息合并；真实模型凭据、超时／回执、同编号重试及是否重复计费；生成期间手机本人回复、设置同步、切换软件账号或失去监听租约时，旧草稿确实不落库；跨午夜、离线重启及恢复会话后不补做旧消息；工作区计数、分页、草稿作废和权限边界与实际数据库一致。验收不发送私信。
