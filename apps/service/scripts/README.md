# 现行 v5 脚本与代码入口

[现行控制接口](../README.md#软件账号和获客接口) · [构建与发布](../README.md#修改和发布脚本) · [版本验收](../auth-plan.md#实施与验收记录)

下一阶段的[通用 JSON 脚本规划](../../../docs/workflow/README.md)独立维护。现有发布物为签名 JavaScript，不能直接运行规划中的 JSON 文件。

## 当前运行路径

1. [发布工具](behaviors/publish.mjs)在构建期将所需模块和流程参数合成每个入口的 ESM。发布私钥与在线签发密钥分离。已发布目录不可原地修改。
2. [控制服务](../internal/control/api.go)在创建获客任务时固定整版版本号。[服务端脚本模块](../internal/control/program.go)核验发布清单、入口、摘要和签名，按会话授权签发。添加和核验账号分别使用平台操作票据。
3. [桌面会话组件](../cmd/desktop-session/main.go)以 `schema: 3` 领取、验签和解密。[Rust](../../app/src-tauri/src/jobs.rs)通过管道转交给本轮 Node 进程，[加载器](../../app/runner/program.ts)再次验证发布签名后动态加载。受信代码可访问 Playwright 页面。当前未对新规划中的暂停释放、删除和跨版恢复做验收。
4. [手动抖音关键词预检](behaviors/runner/search-recheck.ts)与正式采集分离。若需本人验证，处理后重新核对账号。正式采集中再次遇到验证时中断。任务结果、线索归档、诊断日志与签发记录分开保存。

## 当前 AI 行为

[当前清单](releases/5/programs/index.json)仍按平台和操作签发 10 个完整入口。下列行为是独立源码模块，由[采集流程](behaviors/runner/collection.ts)组合并随对应入口一起签名，不需要为每条评论重新领取脚本。脚本发布版本与模型分析接口版本独立，v5 继续使用分析接口 v4。

| 顺序 | 行为脚本 | 执行规则 |
| --- | --- | --- |
| 1 | [生成搜索词](behaviors/runner/search-term.ts) | 优先使用用户指定的来源。关键词模式只提供目标描述时，向 Go 申请一个搜索词并记入本次任务 |
| 2 | [识别客户](behaviors/runner/identify.ts) | 同一作品每批最多 20 条，使用临时编号和处理过的文字。整批校验结果，同一人优先选高分评论，先保存线索与原始来源 |
| 3 | [选择话术](behaviors/runner/reply-strategy.ts) | 独立判断是否应回复。未命中指定场景时可只留线索。只将当前场景的要求和参考短语交给生成环节 |
| 4 | [生成回复](behaviors/runner/answer.ts) | 固定话术直接取首条非空短语，其他情况使用 Go 回复接口。仅筛选时不生成 |
| 5 | [校验回复](behaviors/runner/reply-check.ts) | 两种话术都校验长度、禁用词和风险内容，先保存草稿 |
| 6 | [执行回复](behaviors/runner/delivery.ts) | 手动任务明确选择自动发送且采集达标后，按原评论或私信渠道发送。按作品累计触达名额，跨批次生效。不切换渠道补发 |

[桌面宿主](../../app/runner/worker.ts)负责本机凭据、授权和身份复核。[发送记录](../../app/runner/delivery-ledger.ts)按平台、发送账号与目标客户跨任务去重。发出操作前在同一事务中预留并记为结果未知，只有核对回执后才标为已确认，失去确认后不能重发。任务结束后独立[归档线索](../README.md#线索归档)。

v4 首次接入语义识别与回复。v5 修正同一视频多个客户可能超过任务触达上限的问题。v4 仅保留作历史签发依据，不用于自动发送。
