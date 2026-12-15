# Reach Web 正式部署与 PIN 验收

作者 Ray Zhang（Ray）。2026-11-24（Asia/Taipei）。

用户随后确认正式站使用 `2026`。现行版本和实测见文末。

正式入口为 [nmrkit.ciqtek.com/reach/](https://nmrkit.ciqtek.com/reach/)。GitHub 和 Gitee 的 `codex/reach-web` 均指向 `1e19868262abcdde8fc02ead618c92b9a4054773`。生产 `/opt/reach/current` 指向同一版本，systemd 进程 3776656 使用 Reach 独立的 Node 24.22.3。服务为 active，开机启动已启用。

| 证据 | 结果 |
| --- | --- |
| 发布包 SHA-256 | `f9033e320791a3103dee4b6f63f212351951c8979741c2c763edceaac124f63f` |
| 正式 `admin.js` SHA-256 | `84985c648b064d29e786609df36a272fd92cc8d80c1713c2739792cd001f6770` |
| 代码验证 | 从发布提交构建，TypeScript 检查、Web 26 项和服务 11 项通过。修订 PIN 找回提示后，Web 26 项重跑通过。 |
| 公网验证 | `/reach` 跳转到 `/reach/`，8 项网页资源完整回下载后与发布包 SHA-256 相同。匿名 API 返回 401，旧密码和 Ray 登录返回 404。 |
| PIN 与 API | 私有 PIN 在移除引导环境变量并重启后可用，Cookie 设置 `Path=/reach/`、`Secure`、`HttpOnly` 和 `SameSite=Strict`。验证设备概览、设备列表、通知、统计、发行接口、CSRF 拒绝、注销后会话失效和 MCP 设备列表。 |
| 浏览器 | 正式页面显示一个 PIN 输入框，包含三次失败锁一小时的提示与找回入口说明。 |
| 共用主机 | NMR 平台根路径保持 307，SSH 隧道健康入口保持 200。Reach 使用自己的服务账户、数据目录和登录会话。 |

首次 Nginx reload 后，检查请求仍落到旧入口，发布脚本恢复了原配置。重新切换时等到 `/reach/healthz` 返回与回环后端一致的正文，再核对旧入口状态。随后通过版本目录指针切换 PIN 找回提示修订，使用同一个 Reach 数据库。

生产库验收时有 0 台设备和 0 条操作。正式服务接收新设备、实际执行操作、发行清单与双源安装包更新另行验收。RyDev 既有配对和回执属于原测试实例。

[公网复核](../../outputs/web-pin-nmrkit/public-verification.json) · [服务发布收据](../../outputs/web-pin-nmrkit/final-deployment.txt) · [PIN 页面截图](../../outputs/web-pin-nmrkit/online-pin-login.jpg)

## 正式 PIN 修订

用户确认正式站只用 `2026` 后，GitHub、Gitee 的 `codex/reach-web` 与 Linux 正式服务同步到 `e3a4250e05cfdfc38f42fac3f16341787c9b9b33`。服务在同一个数据库上重置一次 PIN，移除一次性重置变量后正常重启。数据库失败计数为 0，锁定时间为空。公网用 `2026` 登录和注销均返回 200，旧密码登录返回 404。发布快照通过类型检查和 27 项 Web 测试。

[服务收据](../../outputs/web-pin-2026/deployment.txt) · [公网复核](../../outputs/web-pin-2026/public-verification.json)

## 2026-11-27 升级到统一 Reach

用户指定 `https://nmrkit.ciqtek.com/reach/` 后，将站点从 `ebd997134a7029d7f57ebee72ac34c7f3c8230d8` 升级到 `20261127-da3909f-nmrkit-c38fd34b`。发行归档 SHA-256 为 `c38fd34b2bb93cff6aec355ef52d8fc7865a8cae9989f79662db85db78a10897`，解包后的 973 个文件逐项核对。运行中的 Morrow 侧车 SHA-256 为 `b46a6406d1986d0a6c91df3c5b666d1bf3afdd83fab1214e8b00413160f868e6`。原站点发行清单以 SHA-256 `b7563217df6ed579d4115916ce1b6c0f61b9984546ba77441e0937dd0e723b6b` 保留在新发行目录。

升级前使用原数据库的隔离副本验证旧版到新版及回退。测试用 PIN、既有 Cookie 和 Controller Bearer 在版本切换后可用，下载清单内容一致。正式切换前备份数据库及环境文件，前后账户、设备、操作和事件计数均为 1、0、0、0。备份位于服务器 `/root/reach-nmrkit-backup-2ry2uf72`。

正式服务使用独立 Node 24.22.3，Reach 和 Nginx 均正常。公网控制台、健康检查、静态资源、既有下载清单和 SSH 隧道健康检查返回预期状态，匿名设备 API 返回 401。原浏览器 PIN 会话在刷新后仍可进入统计页，下载页当时显示 0.1.3 安装包。对话入口已显示，当时站点尚未配置云端对话模型；模型与下载更新结果见下节。

<a id="nmrkit-model-download-20261127"></a>
## 2026-11-27 更新模型与下载清单

按用户选择，nmrkit 的 Desk 和 Agent 使用与 Ray 相同的 `deepseek-flash` 模型。两项配置分别通过真实流式连接测试并启用；服务重启后均确认运行。浏览器使用既有 PIN 会话进入对话，首轮会话 `2e3f2a63-1fb9-48de-ac74-80be9da5cd84` 的回合 `7b52907e-5669-4192-9af1-44101d0c5e9c` 已完成，回复与指定标记一致。原任务的两次模型调用均收到响应，进程正常退出。该站点尚无配对设备；笔记检索和续聊未在该站验证。

nmrkit 与 Ray 均切换到发行目录 `20261127-87af0a7-download-0ca9c51c`。发行归档 SHA-256 为 `0ca9c51cbd48abbe1a93904efbeea6b859ae377158313d7f536563e7b9cf3885`，每站 973 个文件逐项核对。两站发行清单最新项为 `0.1.9-preview`，页面脚本支持 Worker + Agent 包。Ray 的已登录 Controller 实际读取到该清单；nmrkit 的运行代码和公网 `admin.js` 已核对，切换后的浏览器页面尚未复验。公网完整下载 `Reach-Setup-0.1.9-preview-41fc956066c8dff4.exe`，24,837,120 字节，SHA-256 为 `41fc956066c8dff4b385649ecf9e8c00ac716afe11b9cac54e074be9c2f4cea5`。

切换前后，nmrkit 保留 1 个对话、1 个回合和 6 条事件；Ray 保留 2 台设备、4 个操作及 37 条操作事件，Desk 保留 1 个对话和 3 个回合。两站模型及账户/PIN 指纹未变化。该安装器是未做 Windows 代码签名的手动安装预览版；完整 Worker + Agent 的自动更新尚未实现。GitHub/Gitee 预览标签已同步；核对时 GitHub 尚无该标签的 Release，Gitee 公开发行列表为空，发行附件尚未核验。

## 2026-11-27 晚间更新：悬浮胶囊工具栏与多平台下载指令（f26e9ae）

`origin/main` 与 `gitee/main` 已推送并核对为提交 `f26e9ae84526797226d5ab0fd27337c1bba5e60a`（范围限定为下载页多平台设计及安装指令、Desk 对话气泡悬浮胶囊工具栏与隐藏已保存状态，以及对应单元测试和知识库条目，共 12 个文件；同仓另一会话未暂存的便携版 Worker 改动保持原样）。提交前 `tsc --noEmit`、`tsc --project tsconfig.admin.json --noEmit`、`npm run build:admin`、管理端 12 份测试（53/53）、服务端测试（11/11）及平台单元测试（55/55）全部通过，共 119/119 通过；`platform/tests/web.browser.test.ts` 因本机未安装 Playwright（未设置 `REACH_PLAYWRIGHT_ENTRY`）未运行。

发行包基于该提交构建，合入从 `ray-dev` 提取的静态 Linux 侧车 `morrow-agent-jsonl`（SHA-256 为 `b46a6406d1986d0a6c91df3c5b666d1bf3afdd83fab1214e8b00413160f868e6`），发行归档 `reach-20261127-f26e9ae-ui.tar.gz` 共 973 个文件、9,284,981 字节，SHA-256 为 `c539b622ba362b74e9e27db465827a55e928f682bd826ed6c8d94c3c571e1949`；构建产物前端资源 SHA-256 为：

- `admin.js`: `415effe014f93ab8c84167afff5df6fafb8378b20e3fd96781db07d4c9f09627`
- `desk.js`: `935a41f88908edd6bf71b2f46768edddbc16f802d3f6e55acfcc79580137b934b`
- `admin.css`: `fa765392a898e3f885b1a72d5d4ff7bcffb1b8119e8327c0e3e4123e32c68c36`
- `desk.css`: `95ecae2834092d15477b0a07b6493ae6ad3280b786e0bf48cf08ac5bde6ddd8c`

两站均由 `/opt/reach/releases/20261127-87af0a7-download-0ca9c51c` 切换至 `/opt/reach/releases/20261127-f26e9ae-ui-c539b622`，保留现有 `/etc/reach/service.env` 与站点专属发行清单（`ray-releases.json` 与 `nmrkit-releases.json` 迁移后 SHA-256 均为 `72be31701b3249fc0793d17e070138542c8d871a639af941db2f74a21b696052`），临时切换文件均已清理：

- **Ray（`ray-dev`，`118.25.103.226`）**：状态 `updated-ledger-preserved`，`reach` 主进程 PID `523163`，备份目录 `/root/reach-deploy-backup-20261127-224459`。`reach` 与 `ray-front` 服务运行正常，`journalctl -u reach` 记录 `reach_model_enabled`（`agent` 与 `desk` 使用 `deepseek-flash`）及 `reach_listening` `127.0.0.1:18910`。账本保持为 1 位用户、2 台设备、4 个操作、37 条操作事件与 Desk 1 个对话、3 个回合、14 条事件。本机回环 `http://127.0.0.1:18910/assets/{admin.js,desk.js,admin.css,desk.css}` 返回 HTTP `200` 且 SHA-256 与发布包逐一吻合；公网 `https://bigrayzhang.cn/reach/healthz` 返回 `200`（`{"service":"Reach","version":"0.1.0-dev.1","protocol":1}`），`https://bigrayzhang.cn/reach/` 返回 `303` 跳转至 `https://bigrayzhang.cn/ray/login?next=%2Freach%2F`（登录页 `200`），未登录请求 `/reach/api/v1/auth/me` 与 `/reach/api/v1/releases` 返回 `401`。
- **nmrkit（`labslot-prod-root`，`101.37.76.80:31565`）**：状态 `updated-ledger-preserved`，`reach` 主进程 PID `3086684`，备份目录 `/root/reach-deploy-backup-20261127-224743`，`/etc/reach/service.env` 保持 `REACH_PIN_ONLY=1` 与 `REACH_PUBLIC_ORIGIN=https://nmrkit.ciqtek.com` 未变。`reach` 与 `nginx` 服务运行正常，`journalctl -u reach` 记录 `reach_model_enabled`（`agent` 与 `desk` 使用 `deepseek-flash`）及 `reach_listening` `127.0.0.1:18910`。账本保持为 1 位用户、1 台设备、17 个操作、375 条操作事件与 Desk 1 个对话、1 个回合、6 条事件。公网 HTTPS 下载 `https://nmrkit.ciqtek.com/reach/assets/{admin.js,desk.js,admin.css,desk.css}` 均返回 `200` 且 SHA-256 与发布包逐一吻合；`https://nmrkit.ciqtek.com/reach/healthz` 返回 `200`，`/reach/` 返回 `200`，主站 `/` 返回 `307`，未登录请求 `/reach/api/v1/auth/me` 与 `/reach/api/v1/releases` 返回 `401`。

上线后，两站在未登录态下的服务进程、静态资源哈希与鉴权入口已确认就绪；登录态浏览器（Ray SSO 与 nmrkit PIN）中的 Desk 悬浮工具栏及下载页交互未在生产站模拟账号测试，需由已登录用户实机页面确认。

## 2026-11-27 晚间更新：侧栏右键与「⋯」菜单视口包含块修复（40bd8a6）

`origin/main` 与 `gitee/main` 已推送并核对为提交 `40bd8a607103528fe553a12c738a007d746e15f6`（范围限定为 `.desk::before` 隔离 `backdrop-filter`、`.ctx-menu` 挂至 `document.body`、`desk-menu.ts` 视口翻转与键盘锚点、`/assets/desk-menu.js` 注册及对应单测与知识库条目，共 8 个文件；同仓另一会话未暂存 WIP 保留未动）。提交前 `tsc --noEmit`、`tsconfig.admin.json`、`npm run build:admin`、管理端 12 份测试（54/54）、服务端测试（11/11）及平台单元测试（55/55）全部通过，共 120/120 通过；本地 `127.0.0.1:18921` 无头 Chromium 核验工作区右键零偏差、底边上翻、`⋯` 按钮亮色、`.desk-aside` 视口边距与 `390×844` 窄屏表现。

发行包合入同一静态 Linux 侧车 `morrow-agent-jsonl`（SHA-256 `b46a6406d1986d0a6c91df3c5b666d1bf3afdd83fab1214e8b00413160f868e6`），打包 `reach-20261127-40bd8a6-ctx.tar.gz` 共 975 个文件、9,246,780 字节，SHA-256 为 `5d93f4c0f3be27283a1ba258debd8849ebf85c03479c878ceabbdb5f21e9c899`；静态资源 SHA-256 为：

- `admin.js`: `415effe014f93ab8c84167afff5df6fafb8378b20e3fd96781db07d4c9f09627`
- `desk.js`: `68c82d25fb4906a1d2e45d625449ed7fd8372fbb033924ba00ab80b864a1cbdd`
- `desk-menu.js`: `9f017f733fbd449e51d8eea5835c4b77fb2d907419d395a8377d35f21c32c724`
- `admin.css`: `fa765392a898e3f885b1a72d5d4ff7bcffb1b8119e8327c0e3e4123e32c68c36`
- `desk.css`: `720851c7d34d660be7a918d553f2301c30957e99e4cdf148f1a3603befc72cf5`

两站均由 `/opt/reach/releases/20261127-f26e9ae-ui-c539b622` 切换至 `/opt/reach/releases/20261127-40bd8a6-ctx-5d93f4c0`，保留 `/etc/reach/service.env` 与站点专属发行清单（`ray-releases.json` 与 `nmrkit-releases.json` SHA-256 均为 `72be31701b3249fc0793d17e070138542c8d871a639af941db2f74a21b696052`），临时部署文件已清理：

- **Ray（`ray-dev`，`118.25.103.226`）**：状态 `updated-ledger-preserved`，`reach` PID `531052`，备份 `/root/reach-deploy-backup-20261127-231930`。`reach` 与 `ray-front` 运行正常，`journalctl -u reach` 记录 `reach_model_enabled`（`agent` 与 `desk` 使用 `deepseek-flash`）及 `127.0.0.1:18910` 监听。账本保留 1 位用户、2 台设备、4 个操作、37 条操作事件及 Desk 1 个对话、3 个回合、14 条事件。本机回环 `/assets/{admin.js,desk.js,desk-menu.js,admin.css,desk.css}` 均返回 HTTP `200` 且 SHA-256 与发布包一致；公网 `https://bigrayzhang.cn/reach/healthz` 返回 `200`，`/reach/` 返回 `303` 跳转至 `/ray/login?next=%2Freach%2F`（`/ray/login` `200`），匿名 `/reach/api/v1/auth/me` 与 `/reach/api/v1/releases` 返回 `401`。
- **nmrkit（`labslot-prod-root`，`101.37.76.80:31565`）**：状态 `updated-ledger-preserved`，`reach` PID `3121422`，备份 `/root/reach-deploy-backup-20261127-232005`，`/etc/reach/service.env` 保持 `REACH_PIN_ONLY=1` 与 `REACH_PUBLIC_ORIGIN=https://nmrkit.ciqtek.com` 未变。`reach` 与 `nginx` 运行正常，`journalctl -u reach` 记录 `reach_model_enabled`（`agent` 与 `desk` 使用 `deepseek-flash`）及 `127.0.0.1:18910` 监听。账本保留 1 位用户、1 台设备、17 个操作、375 条操作事件及 Desk 1 个对话、1 个回合、6 条事件。公网 HTTPS 下载 `https://nmrkit.ciqtek.com/reach/assets/{admin.js,desk.js,desk-menu.js,admin.css,desk.css}` 均返回 `200` 且 SHA-256 与发布包一致；`/reach/healthz` 与 `/reach/` 返回 `200`，主站 `/` 返回 `307`，匿名 `/reach/api/v1/auth/me` 与 `/reach/api/v1/releases` 返回 `401`。

两站在登录态（Ray SSO / nmrkit PIN）浏览器中的右键菜单、抽屉与界面交互需由已登录用户实机刷新核对。

## 2026-11-28 更新：操作页搜索竖线、分页、清理与 7 天滚动保留（4bbc977）

`origin/main` 与 `gitee/main` 已推送并核对为提交 `4bbc9771ebacbd297308c9b548fe48270d05611c`（范围限定为 `.find` 焦点竖线修复与 `390px` 表头/筛选胶囊不折行、服务端 `GET /api/v1/operations` 分页检索与 `20/50 条/页`、去掉右键 `.ctx-note` 小字备注的单删与 4 范围批量物理清理、`ReachStore.pruneExpiredOperations(7)` 启动与每小时 `unref` 定时器 7 天滚动保留、对应测试及知识库条目，共 11 个文件；同仓另一会话 Starferry/便携包 WIP 保留未动）。提交前 `tsc --noEmit`、`tsconfig.admin.json`、`npm run build:admin`、服务端 `14/14`（含 7 天启动剪除与滚动定时器）、管理端 `55/55`、平台单元测试 `55/55` 共 `124/124` 全部通过；本地 `18931` 隔离无头 Chromium 验证亮/暗主题、分页、清理预览、统计联动与 `390×844` 移动端排版。

发行包基于该提交构建，合入同一静态 Linux 侧车 `morrow-agent-jsonl`（SHA-256 `b46a6406d1986d0a6c91df3c5b666d1bf3afdd83fab1214e8b00413160f868e6`），打包 `reach-20261128-4bbc977-ops.tar.gz` 共 1,028 个文件、9,301,438 字节，SHA-256 为 `64a5114cd44d7a7cd1258c28c005b55223e71c3fa9da664f8780b0e31205330e`；前端静态资源 SHA-256 为：

- `admin.js`: `1d2717288a57f6c5cca7c8007261d82be1157ee42c508dc94377bad280a11715`
- `model.js`: `82c5c692b83aef1325c9e6843968675f24eb8dd37b21d8e8385c9ff79da0f8ec`
- `desk.js`: `68c82d25fb4906a1d2e45d625449ed7fd8372fbb033924ba00ab80b864a1cbdd`
- `desk-menu.js`: `9f017f733fbd449e51d8eea5835c4b77fb2d907419d395a8377d35f21c32c724`
- `admin.css`: `5ad9c48e3429836ea269f28eaa4a3c03e1cee0df50e40fed78b21b3c169f7849`
- `desk.css`: `fc54a3789c73cefa4838f77fa95b501553f5146011dd7bf22786e487d0a9cb62`

两站均由 `/opt/reach/releases/20261127-40bd8a6-ctx-5d93f4c0` 切换至 `/opt/reach/releases/20261128-4bbc977-ops-64a5114c`，保留 `/etc/reach/service.env` 与站点专属清单（`ray-releases.json` 与 `nmrkit-releases.json` 均保持 `72be31701b3249fc0793d17e070138542c8d871a639af941db2f74a21b696052`），临时安装包均已清理：

- **Ray（`ray-dev`，`118.25.103.226`）**：状态 `updated-ledger-preserved`，`reach` PID `733752`，备份 `/root/reach-deploy-backup-20261128-141843`。`reach` 与 `ray-front` 运行正常，`journalctl -u reach` 记录 `reach_operations_pruned`（`retentionDays: 7, deleted: 2, skippedProtected: 0`）与 `127.0.0.1:18910` 监听；操作账本按预期由 9 条/56 事件滚动剪除超期记录后保留 7 条/46 事件，用户（1）、设备（2）与 Desk（1 对话 / 3 回合 / 14 事件）不变。回环 6 项前端资源均返回 `200` 且 SHA-256 与发布包一致；公网 `https://bigrayzhang.cn/reach/healthz` 返回 `200`，`/reach/` 返回 `303` 至 `/ray/login?next=%2Freach%2F`（`200`），匿名 `/reach/api/v1/auth/me` 与 `/reach/api/v1/releases` 返回 `401`。
- **nmrkit（`labslot-prod-root`，`101.37.76.80:31565`）**：状态 `updated-ledger-preserved`，`reach` PID `956058`，备份 `/root/reach-deploy-backup-20261128-141958`，`/etc/reach/service.env` 保持 `REACH_PIN_ONLY=1` 与 `REACH_PUBLIC_ORIGIN=https://nmrkit.ciqtek.com` 未变。`reach` 与 `nginx` 运行正常，账本保持 1 位用户、1 台设备、17 个操作、375 条事件（0 条超 7 天）及 Desk 1 对话/1 回合/6 事件。公网 HTTPS `/reach/assets/{admin.js,model.js,desk.js,desk-menu.js,admin.css,desk.css}` 均返回 `200` 且 SHA-256 与发布包一致；`/reach/healthz` 与 `/reach/` 返回 `200`，`/` 返回 `307`，匿名 API 返回 `401`。

两站在登录态（Ray SSO / nmrkit PIN）浏览器中去掉小字备注后的右键菜单与 `#/operations` 分页清理需由已登录用户实机刷新核对。

<a id="reach-worker-agent-0110-git-oss-20261128"></a>

## 2026-11-28 Windows Worker + Agent 0.1.10 下载发布

Windows x64 Worker、Agent 和 Setup 由 `reach-worker-agent-v0.1.10` 对应的 Git 提交 `4786bd65183db38cc9a127c12f29e04d7bb9d1bb` 构建。GitHub 和 Gitee 的标签均解析到该提交。安装器 `Reach-Worker-Agent-Setup-x64.exe` 为 24,843,776 字节，SHA-256 为 `8005da6c941a2ba6024be599fb8b4bb1564fd70de92ae2b1f8febedbd92f1d7d`。

`reach-update.json` 和 `reach-update.sig` 分别为更新清单和对应的 Ed25519 签名。清单绑定发行标签、源码提交、版本和安装包摘要。EXE 未加 Windows Authenticode 签名。GitHub 的三个发行附件已重新下载并核对摘要。Gitee 的源码和标签已推送，三个自动更新附件待有发行权限的账号登录后发布。 [GitHub 发行版](https://github.com/ZZray/morrow-agent/releases/tag/reach-worker-agent-v0.1.10) · [Gitee 发行页](https://gitee.com/rzjw/morrow-agent/releases)

手动安装包已上传到阿里云 `ciqtek-update-dev/reach/releases/` 下的 `reach-worker-agent-v0.1.10` 目录。nmrkit 使用公网 HTTPS 地址完整下载，响应为 HTTP 200，文件大小和 SHA-256 与 Git 构建产物一致。 [OSS 安装包](https://ciqtek-update-dev.oss-cn-hangzhou.aliyuncs.com/reach/releases/reach-worker-agent-v0.1.10/Reach-Worker-Agent-Setup-x64.exe)

Ray 和 nmrkit 的下载清单均已切换到 `0.1.10`，共用上述 OSS 地址。清单 SHA-256 由 `72be31701b3249fc0793d17e070138542c8d871a639af941db2f74a21b696052` 更新为 `e102fdb587c41813f8e4fccabb689ec2363028f343f0afaab9685e5bb5c9ecd3`。两站按实际运行服务的用户和读取入口复核，Reach PID 分别为 `733752` 与 `956058`，公网健康检查均返回 HTTP 200。Ray 的已登录 `/api/v1/releases` 返回 `0.1.10`、正确摘要和 OSS 地址。两站分别将旧清单备份到 `/root/reach-git-0.1.10-4786bd6/manifest-original.json`。

从 `0.1.9-preview` 迁移到该更新通道需先手动安装 0.1.10。Windows 安装事务 26 项和 OpenSSH 7 项回归通过。nmrkit 登录态页面、Windows 服务跨版本自动更新和公网 IPv6 SSH 仍待实测。

<a id="site-worker-updates-20261128"></a>

## 2026-11-28 两站 Worker 更新接口

用户改为由 Worker 向绑定站点查询更新：nmrkit 返回阿里云地址，Ray 由自身服务器提供文件。源码提交 `5a4f1895fbeca5b57cedefafbf095da441034511` 已同步 GitHub 和 Gitee。Windows 本机测试 38 项、服务与清单测试 17 项通过；暂存树 QBuild 编译及 `cargo-test` 通过，测试退出码 0。一次此前的工作区 QBuild 因沙箱目录访问被拒在编译前失败，保留[原记录](http://127.0.0.1:38420/#task/758e8e80e8674ec1b219a30a152cc268)；[暂存树验证](http://127.0.0.1:38420/#task/969d1669d1b54b34a1556e7f9ae8d352)与提交树一致。

两站从原 `4bbc977` 服务组装更新包：先核对原服务文件和已运行的 Linux sidecar 摘要，仅替换该 Git 提交的三个服务文件，再在各站隔离启动。nmrkit 与 Ray 正式服务分别于 18:43（Asia/Taipei）切换，PID 为 `1241666` 和 `795074`；用户、设备、操作与对话账本计数保持，公网健康检查均为 HTTP 200。旧 0.1.10 下载清单继续生效。

0.1.13 的 Worker、Agent 和安装器按同一 Git 提交构建，安装器为 25,267,200 字节，SHA-256 为 `b08ce64eec7336ded578007e4019a4957b6ca49479dc2651b4e323b7bdbf8fef`。nmrkit 从 OSS 完整回读安装器、签名清单及签名，摘要均匹配；Ray 已下载同一组文件到本机发行目录并核对摘要。0.1.12 和 0.1.13 标签在 GitHub、Gitee 均解析至 `5a4f1895fbeca5b57cedefafbf095da441034511`。

用户随后要求更新所有线上端。18:53（Asia/Taipei），nmrkit 与 Ray 的正式清单分别切到 0.1.13；两站以服务身份读取的版本、大小和摘要一致。nmrkit 返回 OSS 地址，Ray 返回本站的浏览器与设备下载接口。RyDev 使用原设备身份请求 Ray 更新接口并完整读取本站安装包，两个请求均为 HTTP 200，字节数和 SHA-256 与发行包一致。这是设备认证与下载链路验证，不是更新器自行安装。浏览器自动化入口超时，登录后的下载页本轮未验证。

GitHub 主仓 [checks](https://github.com/ZZray/morrow-agent/actions/runs/46136827291) 的 Rust Clippy 在 Morrow Core 的既有代码报错，退出码 101；[变更前基线](https://github.com/ZZray/morrow-agent/actions/runs/46120536122)已有相同的 `fetch_update` 弃用和 Clippy 报错。本次未修改该 Core 或将 CI 失败记为通过。

## 2026-11-29 Windows Worker + Agent 0.1.14

`reach-worker-agent-v0.1.14` 在 GitHub 和 Gitee 均解析到提交 `6bab7a808a2afd374d9e0a0f676083ea0867ef18`。Windows 安装器从该标签的 Git 归档构建，包含 5 项载荷，大小为 25,280,000 字节，SHA-256 为 `31089f4bc3bdf13deaa0b82c8838374e083686bae9a4b94bc2d4d966a36175f4`。发行清单的 Ed25519 签名通过校验；EXE 未加 Windows Authenticode 签名。

nmrkit 的下载和设备更新地址使用 [OSS 安装包](https://ciqtek-update-dev.oss-cn-hangzhou.aliyuncs.com/reach/releases/reach-worker-agent-v0.1.14/Reach-Worker-Agent-Setup-x64.exe)，已完整回读安装器、清单和签名并核对摘要。Ray 将同样三个文件保存在自身服务器，`reach` 服务账号实际读取安装包的摘要一致。两站正式清单均保留旧发行条目，服务账号可读取，公网健康检查返回 200；原清单分别备份在各站 `/root/reach-site-0.1.14-6bab7a8/`。

本机同一提交的 Rust 测试 47 项和 Worker 维护流程回归 5 项通过。精确暂存树的两次 QBuild 均在 600M 节点设置沙箱权限时失败，未开始编译；本机测试不替代该结果。RyDev 自动升级到 0.1.14 的前四次检查失败，第五次成功，回执和直连测速见[设备验收记录](2026-11-24-rydev-service-update.md#2026-11-29-0114-现场升级)。

## 2026-11-29 Windows Worker + Agent 0.1.15

`reach-worker-agent-v0.1.15` 在 GitHub 和 Gitee 均解析到同一提交 `6bab7a808a2afd374d9e0a0f676083ea0867ef18`。安装器由该标签的 Git 归档构建，包含 5 项载荷，大小为 25,280,000 字节，SHA-256 为 `7549ff7c8af2f30beb0fa8736d86cc21cef10264ce3c3ed6f8a5d2dfbcfa37dd`；发行清单通过 Ed25519 验签，EXE 未加 Windows Authenticode 签名。

nmrkit 使用 [OSS 安装包](https://ciqtek-update-dev.oss-cn-hangzhou.aliyuncs.com/reach/releases/reach-worker-agent-v0.1.15/Reach-Worker-Agent-Setup-x64.exe)，Ray 使用本站文件。两站分别完整核对安装器、清单和签名，Reach 服务账号可读取本地清单与 Ray 安装包，公网健康检查均返回 200。原清单分别备份在各站 `/root/reach-site-0.1.15-6bab7a8/`；RyDev 已从 0.1.14 经 Ray 自动升级到 0.1.15，回执见[设备验收记录](2026-11-24-rydev-service-update.md#2026-11-29-0115-现场升级)。

## 2026-12-12 两站上线跨对话记忆

用户要求提交、推送并部署 Reach，同时更新 OSS、nmrkit 和 Ray 工作台。此次发布只包含 Morrow 记忆、Desk 接口及相应测试和文档。工作区里另一批 PIN、控制台界面和知识库改动未随包发布。

GitHub 和 Gitee 上的 `reach-worker-agent-v0.1.16` 均解析到 `6637ac49e4fa94f42d360854bbdc673c8279bb71`，与通过验证的暂存树 `0b1b19cea3e3de08631ca4260160509b09a3f33d` 一致。两份 Git 归档的 SHA-256 均为 `a7f3023a4032a973f5a02fdf2ba7e6630ecee1733740045e4733ee20594ba842`。QBuild 任务 `77545bc18b224452b7ef85af84339dbe` 确认暂存树匹配，但拉取锁定的 pi-rust 依赖时连接 GitHub 超时，未完成编译。本地研发回归中，Rust 三个库共通过 391 项，忽略 3 项，记忆专项 93 项通过，Desk 环回 23 项通过。发布前另在干净暂存树上通过 20 项 Desk 单测和两组类型检查。[真实模型测试与限制](../../../../docs/design/memory-recall.md)单独记录。

两站都从 `20261212-751c3b8-desk` 切到 `/opt/reach/releases/20261212-6637ac4-memory`。部署前逐项核对旧文件，保留各站的 Web、登录配置和依赖，更新 Desk 的 environment、host、memory 模块、Node 管理客户端和 Linux x64 musl 侧车。侧车 SHA-256 为 `9fd2094e47729ca02a843d7742189c031f0883e10868a6e79c59a39ba3edb6f1`。新增 systemd 配置 `reach.service.d/50-recall.conf`，将 `MORROW_RECALL_MODEL_DIR` 指向 `/opt/reach/recall-b68f4122`。两站均按设计记录核对权重和分词器全文摘要，原 service.env 保持不变。

| 站点 | 备份目录 | 切换后 PID | 用户、设备、操作、操作事件 | 对话、回合、事件 |
|---|---|---|---|---|
| nmrkit | `/root/reach-backup-6637ac4-20261212-122112` | 3577270 | 1、3、24、420 | 4、5、388 |
| Ray | `/root/reach-backup-6637ac4-20261212-122137` | 1156868 | 1、2、6、43 | 1、3、14 |

停服务前后均无在途操作或对话，备份数据库 quick_check 通过，表中计数在切换前后相同。使用两站的 reach 账号、生产 Node 和独立测试目录，调用 MemoryToolsHost。用中文查 Maple 夜间值班，命中英文笔记，排除同设备的午餐记录和其他设备的值班记录。原文可读，删除后新调用拒读。未向生产用户对话写入测试数据。两站公网健康接口返回 200，匿名身份和发行接口均返回 401。Ray 入口返回 303，nmrkit 返回 200。健康接口报告的服务版本仍是 `0.1.0-dev.1`，服务部署以实际进程目录和文件摘要为准。

### Windows 0.1.17 与两站分发

`0.1.16` 标签保留，未分发。旧取件路径误取上版二进制，改用各自工作区的实际产物后，Worker 依赖审计又拦下了被撤回的 pin-project-lite 0.2.17 和 serde、serde_core、serde_derive 1.0.229。只更新 `apps/reach/Cargo.lock` 中这四项至 0.2.19 和 1.0.230。Worker 47 项测试和 10 项 Windows 维护写入测试通过。QBuild Release 任务 `18f3dc737c1a40eebd21c091ffce6d67` 编译通过，暂存树匹配。未在构建节点执行测试。

GitHub 和 Gitee 上的 `reach-worker-agent-v0.1.17` 都指向 `eb82c402ae933336ff939bb69ca9d9b31ec14ab5`，树为 `9480e313b7297509c8c1f304a9c9be7cbdf8b2ff`。本机从这个标签的干净归档构建 Windows x64 静态 CRT 发行包，使用锁定依赖。Worker、安装器和 Agent 三组原有审计均通过。Morrow 父工作区仍对上述四项给出撤回警告，未改父仓锁文件。Windows Agent 单独通过与站点相同的合成笔记测试。Worker 自报 0.1.17，通道为 `bound-reach`，公钥与原发行身份一致。安装器内嵌 Agent 摘要一致，`--verify-payload` 核验 5 个文件。更新清单通过 Ed25519 验签，EXE 未加 Authenticode 签名。

| 文件 | SHA-256 |
|---|---|
| Git 源码归档 | `b8a7d9df108c4b557fd99799f1d3764464f46ff369079360a6a0a965df40fd3f` |
| Worker | `870a8eb04851ad06aa7871160d77808c75a5bbe75312164de594a2c7c233eb12` |
| Windows Agent | `d714f2833ceca41f5ef2782871e085a7ec61eeda750a0d473373fb294943dd96` |
| Reach-Worker-Agent-Setup-x64.exe，26,877,440 字节 | `68e893607e1bf6d3341bd5c0bb0ec6b67794d9e33fb785a8a9de54c6920b6f4f` |
| reach-update.json | `f54e52982a76442811b625f51a1fc99a461b6bdd90e35151cd269e22093e2343` |
| reach-update.sig | `8fc702789c1f8866e322445fdf9f48695a11afceb748e6368c67ed47ba5f4b35` |
| Ray 活动清单 | `31ebe822549f743f7de4dc779eb73fca9e11499224b749be4d349ab101d5949f` |
| nmrkit 活动清单 | `45bbfcf48ddc5d0240c0ee646f0e5452b486d97bcacca67ecab444b392a78afd` |

Ray 通过本站提供 `/srv/reach-downloads/reach-worker-agent-v0.1.17/` 下的文件。nmrkit 使用 `ciqtek-update-dev/reach/releases/reach-worker-agent-v0.1.17/`。Ray 服务账号和 nmrkit 服务器分别完整回读三件套，两端大小和摘要一致。两站原清单备份为 `/root/reach-catalog-6637ac4-<站点>.json`。切换后用实际服务读取函数核对 0.1.17 排首位，原六条发行记录保留，并复跑两站 Desk 检索、读取与删除测试。

RyDev 从 Ray 自动升级并通过本机回执和站点心跳复核，见[设备记录](2026-11-24-rydev-service-update.md)。12:40（台北时间），nmrkit 两台在线 Windows 设备中，一台已从 0.1.15 回报 0.1.17，另一台仍回报 0.1.15。两台设备的本机安装回执未检查，尚不能判定后者未升级的原因。

## 2026-12-15 设备管理与配对命名

[设备管理](../knowledge/product-decisions.md#device-management-20261215)的源码提交为 `c6874ec9163e1c552039af840ee48775ff85e718`，GitHub 和 Gitee 的 main 均已核对。Node 24.24.0 在隔离目录完成服务与前端类型检查，9 份针对性测试通过 66 项。Chrome 用同名模拟设备验证配对后命名、右键与更多菜单、置顶、禁用、启用、筛选、移除和移回。Windows Worker 保持 0.1.17。

两站从 `20261212-6637ac4-memory` 切到 `/opt/reach/releases/20261215-c6874ec-devices`。上版网页未采用 `ba902b6` 的 MCP 接入说明。本次在发布目录仅对 `src/admin/admin.ts` 保留原站说明，用 `ba902b6` 到 `4bbc977` 的该文件差异还原，统一 LF。原版编译结果与两站旧 admin.js 摘要一致，保留原说明的新版再次通过 Chrome 验证。两站新 admin.js 的 SHA-256 均为 `d7c9851770d1abe71cd135f3967e73e46eb69c0fa929e72014d2e39f8fdbd407`。未改登录配置、更新目录或对话侧车。

| 站点 | 停服备份 | 启动 PID | 用户、设备、操作、操作事件、对话、回合 |
|---|---|---|---|
| Ray | `/root/reach-backup-c6874ec-20261215-ray` | 2145277 | 1、2、6、43、1、3 |
| nmrkit | `/root/reach-backup-c6874ec-20261215-nmrkit` | 3216854 | 1、3、24、420、4、5 |

切换前没有待投递或执行中的操作、对话。两站备份数据库 quick_check 均通过，表内计数在切换前后相同。两站运行目录和四个回环页面资源摘要已核对，公网健康接口均返回 200，匿名身份查询均返回 401。Ray 入口按预期跳转登录，nmrkit 入口返回 200。nmrkit 两台同名设备仍在线。未在生产设备上执行改名、禁用或移除。若需回滚，先核对禁用状态和排队操作，避免旧服务恢复投递。
