# Reach 提交、构建与站点发布流程

作者：Ray Zhang（Ray）。更新：2026-11-29（Asia/Taipei）。

本文记录 Windows x64 Worker + Agent 整包的发布顺序。产品合同见[安装与更新](../installation-update.md#site-worker-update)，用户决定见[绑定站点更新](product-decisions.md#site-worker-updates-20261128)。macOS、Linux、Node-only 和带 Desktop 的包按各自合同验证，不以本流程的结果代替。

## 边界与输入

- Reach 在父仓 `morrow-agent` 的 `apps/reach/` 中维护；确认本轮授权的文件、版本、目标站点和设备。提交、推送、发布及设备操作按用户授权执行，本文本身不授予额外操作权限。
- 保留已有 staged、unstaged、untracked 和其他仓库的改动。只暂存本次范围；发现远端分支或同名标签已有不同内容时停止核对，不强推、不覆盖。
- GitHub `origin` 与 Gitee `gitee` 保存同一源码提交和发行标签。Windows Worker 根据绑定站点查询更新：Ray 从本站提供安装包，nmrkit 返回阿里云 OSS 地址；GitHub/Gitee 发行附件不是此通道的前置条件。若用户指定发行附件或处理旧 Gitee 更新器，再分别验证相应附件。
- 准备已验证的 Worker、Agent、原厂 OpenSSH 载荷、版本号和既有发行签名身份。私钥、设备令牌、线上配置与现场数据库不得进入仓库或日志。不可更换签名身份来让包通过发布。

## 1. 验证、提交和同步源码

1. 在父仓确认分支、工作区、两个远端及本次变更范围。运行与变更匹配的项目测试和独立复核；按项目和工具规则使用 QBuild，并记录暂存树、任务和测试结果。QBuild 失败、被阻断或未执行都要保留，不能用本地测试冒充通过。
2. 精确暂存本次文件，核对 `git diff --cached`、`git diff --cached --check` 和验证对象；确认无凭据、运行状态和无关 WIP 后提交。不要使用 `git add -A` 等把其他改动一并带入。
3. 按授权将同一提交推送到 `origin` 和 `gitee`，用 `git ls-remote --heads` 分别核对目标分支的远端 SHA。某一端失败时保留已成功状态，查明远端实际引用后再处理，不回滚另一端或强制覆盖。

## 2. 固定标签并从 Git 构建

1. 在本地和两个远端确认目标版本的 `reach-worker-agent-v<版本>` 标签不存在，或已由本次发布明确采用且都解析到预期提交。新标签以完整提交 SHA 和 `git tag -a` 创建，推送两端并核对带 `^{}` 的解引用 SHA；既有轻量标签没有单独的 `^{}` 行时，核对原始标签引用是否直接指向预期提交。版本和标签不可原地覆盖。
2. 从该标签 `git archive` 导出源码，在导出的源码上构建 Worker 和 Morrow Agent；构建产物的版本、源码提交和标签必须相符。发行后的纯文档提交可以让 `main` 前进，但不能改变已发布包对应的构建提交。
3. 使用受版本管理的 [build-complete.ps1](../../packaging/windows/build-complete.ps1) 的 `-AgentWorkerOnly` 模式，传入已核对的 Worker/Agent 摘要及 OpenSSH 载荷。检查 Worker 的 `--version`、`update-channel` 和固定公钥，并保留构建记录。
4. 使用 [release-assets.ts](../../packaging/windows/release-assets.ts) 生成 `Reach-Worker-Agent-Setup-x64.exe`、`reach-update.json` 和 `reach-update.sig`。签名密钥只经受保护的输入提供；核对 Ed25519 签名、清单中的版本/标签/提交、安装包大小与 SHA-256、Agent 摘要，并运行安装器 `--inspect` 和 `--verify-payload`。Ed25519 更新验签与 Windows Authenticode 签名是两件事，分别记录实际状态。

Git 归档、构建环境及上传包装所需的本机路径见本机知识库 DEV-042，该知识库不随项目仓库分发。`outputs/` 中的历史辅助脚本不受 Git 版本控制，不能当作跨机器或任意版本均可复用的一键发布器。使用前需检查固定版本、路径、哈希、站点基线和已有对象。

2026-12-12 的发布中，Windows 上的 Cargo 1.102.0（huacnlee/cargo）明确提示忽略 `CARGO_TARGET_DIR`，将最终文件放在各 workspace 的 `target` 下。旧脚本在编译成功后取到了上次发布的 Agent，实测拒绝 `memory_search`，随后 Worker 版本检查拦下了打包。使用这套工具链时，在各自 manifest 上用 `cargo metadata --format-version 1 --no-deps` 核对 `target_directory`，分别定位 Agent、Worker 和安装器。让 `REACH_SETUP_TARGET_DIR` 与安装器的实际输出目录一致。打包前检查取件路径、版本、公钥和摘要，用本次取出的 Agent 做一次合成笔记检索。安装器验包后再比对内嵌摘要。

若固定标签后依赖审计发现已撤回的版本，保留失败标签和原审计规则。先在隔离目录核对最小锁文件差异，重跑测试和审计，再用新提交和新标签发布。未分发的标签不进入站点清单。

## 3. 先发布文件，再切换站点清单

1. 只读核对两个站点的运行版本、当前清单、服务读取权限和目标文件是否已存在，记录旧清单摘要与备份位置。同一站点在本次切换期间保持单一发布者；仅在已获授权的范围内操作。
2. nmrkit 的正式对象放在用户指定的 `ciqtek-update-dev/reach/releases/<标签>/`；Ray 的对象放在其配置的 `REACH_RELEASE_ASSET_DIR/<标签>/`，由 Ray 本站接口提供。版本化对象不覆盖已有不同字节；正式发布不使用临时分享目录或限时 URL。
3. 在两站完整回读安装器、清单和签名，核对字节数、摘要及签名；确认 Ray 的 Reach 服务账号能读取本站文件。设备只向绑定站点发送设备凭据，OSS 等外部下载不携带该凭据。
4. 从各站实际旧清单生成候选，保留旧发行条目和各站的手动/设备下载地址；按现行 schema 验证并核对签名和目标 URL。备份旧清单，在切换前复核基线，再以原子替换发布。基线检查加文件替换并非原子比较交换，不能与其他发布者并发。
5. 复读实际清单及服务读取结果，核对版本、摘要、下载来源、旧条目和站点健康。需要时使用已授权的设备身份实际读取安装包，不把服务器文件存在或 HTTP 200 当作设备自动更新通过。无需修改服务代码时，不因更换清单自行重启服务。

## 4. 设备自动更新与收尾

1. 选已授权且在线的设备，记录当前版本、安装 ID、节点 ID、epoch、服务 PID、站点和心跳。Worker 服务启动后约 30 秒首次检查；一次检查结束后间隔约 300 秒再查。观察自然检查，不为取得回执手动重放未知动作。
2. 关联 `update/last-check.json` 和对应 `attempt-*.json`，核对版本、站点、下载来源、安装器摘要及确认结果。`installer_started` 只表示已启动安装器，不代表安装完成。
3. 同时核对 `last-install-result.json` 的 `automatic`、`validationPassed`，`install-journal.json` 的 `committed`，重启后的服务版本/PID、实际 Worker 和 Agent 摘要、原配对与设备及站点心跳。故障、回滚、未完成和未知结果都保留原始回执。
4. 若要验证新版更新器本身，先确认设备已安装该版本，再发布更高版本并观察它执行下一次更新。成功的正常路径不证明慢速超时、维护重试、其他站点或其他平台均已实测。
5. 将来源、标签、提交、各站路径、摘要、测试结果、设备回执和缺口写入既有发布/现场记录；只提交本次文档并同步两个 Git 远端。超时、断连或上传中断后先只读核对对象、清单、备份、设备状态和回执，明确副作用再决定下一步。

## 已有证据与限制

2026-11-29 的 `0.1.15` 由标签对应提交 `6bab7a808a2afd374d9e0a0f676083ea0867ef18` 构建。两站分发与摘要见[站点发布记录](../evidence/2026-11-24-nmrkit-web-pin.md)，RyDev 从 `0.1.14` 自动升级到 `0.1.15` 的签名、安装、服务重启和双端心跳见[设备验收记录](../evidence/2026-11-24-rydev-service-update.md#2026-11-29-0115-现场升级)。此前多次更新查询失败的原因仍未明；nmrkit 设备侧自动更新和公网 IPv6 直连尚未实测。该次 QBuild 暂存树验证在执行器沙箱权限设置时失败，未开始编译；本机测试结果与此分别记录。
