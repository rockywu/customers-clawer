# 获客雷达服务器部署

生产目录为 `/opt/customers-clawer`。主机 Nginx 只接受 LB 转来的两个域名，端口为 8000。根路径分别进入 [管理后台](https://radar.wujialei.com:8000/) 和 [API 健康检查](https://api-radar.wujialei.com:8000/)。健康检查验证控制页面和模型 HTTP 服务，模型额度及上游可用性要用真实请求核对。

## 账号和数据

- 正式环境使用 `-admin-host` 和 `-admin-password-file`。仅初始化管理员 `admin`，禁用静态管理令牌，不开 17839，不创建开发软件账号。密码不匹配会拒绝启动。管理员在「账号管理 → 新建账号」开户，初始密码至少 12 字符，软件用户首次登录需要改密。
- 本机私密目录为 `~/.config/codex/secrets/`，生产凭据用 `customers-clawer-prod-` 前缀，文件权限 0600。管理员密码文件后缀为 `admin-password`。设备私钥和令牌留在客户端，服务器只登记公钥和令牌摘要。发布私钥不进入服务器。
- Linux 主机上两个非 root 容器共用宿主网络，只监听 127.0.0.1。Control 独占 `data/control.db`，通过 HTTPS 17837 服务。Model 在 17836 接收本机请求。Nginx 为每次模型请求核验设备、会话和授权，覆盖客户端提供的身份头，按软件用户隔离回执。客户端需同时提供 X-Device-Token、Authorization 和 X-Grant-Id。
- 线上走签名版本 5。独立数据库不会继承开发库中的 JSON 脚本状态。上传、激活、撤销各自单独操作，见 [脚本发布](../../../../docs/workflow/release.md)。
- 现有 LB 终止公网 TLS，内网到主机 Nginx 为 HTTP，读取超时为 60 秒。模型可能运行 90 秒，超时后使用原始请求摘要查回执，切勿自动重复提交。生产证书和机密文件不包含在发布包里。

## 自动化验收

在本机仓库根目录执行。需要 Node 22.12 以上、生产管理员密码文件，浏览器检查另需已安装的 apps/app 依赖与 Chrome。

```sh
cd apps/service/deploy/production/check
CI=true npm ci --ignore-scripts --no-audit --no-fund
CI=true npm test
CI=true node browser.mjs
```

默认通过公网检查域名隔离、未授权请求、管理员登录和登出、控制台数据、脚本正文摘要和发布签名。不创建用户、不改业务配置、不调用模型。首次上线可加 `--empty` 断言无软件用户。控制台读取会按正常业务规则检查租约。

仅在首次投产前或独立验收环境使用下面的写入模式。需确认控制容器的 /state 挂载独立验收目录，并由两个站点在验收期间返回 `X-Radar-Acceptance: 1`。正式配置不包含此标记。不得给正在使用的正式库加标记。切换正式库前先撤除验收标记，确认 Nginx 重载成功。验收库包含独立的测试账号和审计记录。

```sh
CI=true node browser.mjs --acceptance
CI=true node test.mjs --acceptance --model
```

浏览器写入模式验证管理员实际开户。API 写入模式验证首次改密、挑战登录、授权轮换、词库、任务与签名脚本领取、取消和停用。加 `--model` 会发起六次真实 MiniMax 请求，核对回执和跨账号隔离。测试生成草稿，不启动平台采集或发送消息。真实平台授权、线索归档、JSON 发布和桌面端业务闭环需另行验收。

## 更新与恢复

从仓库根目录运行 `apps/service/deploy/production/build.sh > /tmp/radar.tgz`。构建使用当前提交中的 Go 源码、签名脚本和生产配置，目标为 Linux amd64。传输后核对压缩包 SHA-256 和包内 REVISION。以下路径均相对生产目录。

1. 先核对运行镜像、.env、容器 /state 挂载、磁盘和任务状态。在维护窗口停止控制服务，确认独占进程已退出后备份 data/control.db、.env、compose.yaml、nginx 和 secrets，限制备份访问。禁止直接复制运行中的 bbolt 文件。
2. 解压到全新的 releases/提交号，核对脚本版本和镜像构建目录。通过 `docker build --network=none -t customers-clawer:提交号 releases/提交号/image` 构建。保留之前镜像、脚本与持久化目录。更新 RELEASE、Compose 文件和项目站点配置，保持独立凭据和证书。验证 nginx -t，通过后平滑重载。
3. 运行 `docker compose up -d --wait`，读回实际镜像、挂载、日志与健康状态。在 Mac 运行默认 API 和浏览器检查，并核对同一入口下的 IM 站点。
4. 如需回退，恢复上一版 RELEASE、Compose 和 Nginx 配置后重建容器并重新检查。先确认数据格式兼容。涉及数据恢复时保留当前库，核对备份之后新增的数据并单独确认恢复范围。
