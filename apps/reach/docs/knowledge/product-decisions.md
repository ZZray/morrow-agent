# 产品决定及来源

作者：Ray Zhang（Ray）。

日期：2026-11-02（Asia/Taipei）。适用范围：Reach 产品设计与后续实施。

来源为当前 Codex 会话 `01a19608-9d09-7421-be3e-a157a2f3672f` 的用户直接要求。下列内容确认产品方向，不证明已有实现或运行验收。

<a id="device-management-20261215"></a>
## 设备别名、禁用和移除（2026-12-15）

nmrkit 上两台电脑同名，短 ID 能区分设备，但很难记住哪台在哪个机柜。用户在 Codex 会话 `01a27842-59d8-7571-a962-ecb32510d297` 中提出“绑定后让用户起一个名字吧，别名”，随后要求设备右键支持移除、重命名、置顶、禁用和按状态筛选。

在“连接设备”窗口生成配对码后，保持窗口打开。配对成功会提示输入别名，可以稍后再填。服务用独立查询 ID 找到本次配对的设备，避免同时接入两台同名电脑时选错。原电脑名不变，清空别名即可恢复。重名时仍显示短 ID。换账户配对不会带走旧账户的别名或管理状态。

右键设备卡片或点“⋯”打开菜单。置顶、禁用可以和在线或离线状态同时存在。禁用后仍收心跳和回执，暂停新任务、排队投递和配置下发，已投递的操作和已有连接可能继续。启用后排队任务会继续投递。

移除已配对设备会解绑，取消排队任务并请求停止执行中的操作。历史记录保留。“已移除”里的“移回列表”只把设备放回“已解绑”，重新配对后才能使用。

本地用同名模拟节点核对了配对、保存和重启、筛选、暂停投递与移回列表。Chrome 检查覆盖 1280 像素暗色与 390 像素亮色。回滚前要检查禁用设备和排队任务，旧版服务不识别禁用状态。

## 独立项目，产品能力可选

用户要求：

> 对于这个功能来说，qspin 只是一个工具而已，实际上它可以调度任何产品。因此，我们应该新建一个 Git 来进行操作。

此时先建立独立 Git 骨架；仓库归属随后按 2026-11-02 的修正调整。QSpin、LabSlot 等作为可选接入方，Agent 可以不绑定业务产品而使用。

## 迁入 ARA 子项目（2026-11-02）

同一会话中用户明确要求：

> 这个项目放入到，ara-github的子项目吧，然后我们新开会话继续。

随后补充：

> 完成后提交推送，并写交接文档。

当前归属为 ARA 仓库的 `apps/reach/`，由父仓统一管理 Git。原空仓库元数据在本机备份，没有导入历史、建立嵌套仓库或 Git submodule。该要求替代此前单独建仓的安排，不改变产品独立使用、完全控制和复用 Lite/Harness 的方向，也不恢复冻结的 Full Rust 移植。

## 本地 Agent 分析，外部系统提供入口

最初用户说明本地 Codex 知道源码，分析仍需要本地 Agent；云端只需服务与管理页面，不需要 HandWave 聊天界面。这仍是默认 Reach 的边界；本页末尾 2026-11-02 的后续要求新增可选 HandWave 云端对话扩展。

随后澄清：

> 这是一个通用能力，可以被集成到其他系统，包括控制页面，比如在 lab slot 里面，我增加一个菜单项，点进去以后就会自动认证。

据此，管理服务和页面独立交付，允许复用 LabSlot 的登录。单点登录技术和稳定身份映射仍待设计，同机部署不自动完成认证接入。

## 完全控制，取消权限模式

最初讨论曾提出工具范围、独立权限管理和 Auto / Full Access 模式。用户随后明确修正：

> 默认权限有什么作用？不需要，就是完全控制就行了，没有什么权限。

这条修正替代此前的权限分层建议。当前要求是配对后完全控制，不设置模式选择、默认只读、工具权限开关、角色权限分层或逐次操作审批。此前拟议的授权页改为 Agent、连接、配对与运行记录管理。

用户仍要求登录接入和命令配对，故保留身份识别与配对连接；不把这些重新扩展成工具授权中心。

## 一键安装与命令配对

用户要求：

> 双击一键安装完成……安装完以后直接服务启动。

并要求安装后有命令进行首次或再次配对、命令注册到环境变量。

据此，目标体验为自动安装、注册服务、加入 PATH、启动服务并退出安装器。具体命令参数、配对替换关系和安装技术仍是讨论项。用户明确要求安装后启动服务；服务启动类型（例如开机自启动）由后续安装设计确定，不列为已明确要求。

## 项目创建与当前阶段

用户授权：

> 创建项目 然后在项目中将 doc 和知识库文档以及源码目录 我们先讨论文档设计

最初交付范围为独立 Git 骨架、技术文档、知识库和源码目录；后续已授权迁入 ARA 并提交推送，仍不包含功能实现、安装或部署。

用户否决了此前的 RyLink 和 RyPilot 名称，并最终选择 `reach`。当前产品名为 Reach，命令名为 `reach`，项目目录名为 `reach`。旧名称只保留在本段历史说明中。

## 作者与命名空间

用户在确定名称时要求：

> reach 以后我写的所有东西，作者至少要写上 Ray，然后是 Ray Zhang。如果有类似的 namespace，应该是 RY

以后为用户创作的项目、文档和作品，在适用的作者字段使用完整名 Ray Zhang；需要简写时使用 Ray。命名空间使用 RY。保留既有第三方作者和许可证声明。

本项目已在文档中应用该约定，代码命名空间在后续实现时应用。命名与署名不表示 CLI 或业务功能已经实现。

## 后续维护

### 首版实现与 Ray 部署授权（2026-11-02）

来源：当前 Codex 会话 `01a19a2e-6694-7a51-a3fb-37a35a8946a6` 的用户目标：

> 按照人物清实现一个版本，部署到ray工作台服务器 "E:\repos\ara\apps\reach\docs\task-checklist.md"

结合明确引用的任务清单，执行范围为按 52 项清单实现 Reach 首版并部署到 Ray 工作台服务器。这一要求将阶段从仅讨论文档推进到设计、实现、验证和部署；未缩减原清单目标，也不恢复 Full Rust 移植。实际任务进度以 task-checklist.md 为准，部署成功须有运行证据。

用户更正本页中的产品方向时，更新本页及[产品范围](../product-scope.md)，再同步受影响的设计。架构建议放在设计文档中，运行结论需附实际证据，不以本页要求替代验收。

### 首版独立应用与 Ray 工作台入口（2026-11-02）

来源：当前会话 `01a19a2e-6694-7a51-a3fb-37a35a8946a6`，用户对集成入口问题的直接答复：

> 暂时不集成labslot，做成一个独立的ray工作台的程序。并更新ray工作台的入口增加

首版以独立 Reach 程序部署到 Ray 工作台服务器，在工作台增加 Reach 入口，保留 Reach 自身登录、数据与服务。LabSlot 菜单、身份交换及真实 SSO 验收延期，不再作为本次交付前置；未来接入仍可单独设计。该修正替换清单 A04–A06 的首版验收内容，保留任务 ID 和变更记录；并未宣告这些任务已完成，也没有取消其余系统、桌面、安装、远端委托和可选产品能力。

### Ray 登录后直接进入 Reach（2026-11-02）

来源：同一会话，用户在工作台入口上线并正常登录后明确要求：

> Ray平台登录后，不用再次登录reach了

Ray 工作台浏览器登录同时作为 Reach 的进入条件，不再展示第二套密码登录；退出工作区应停止浏览器中的 Reach 访问。该要求覆盖上条对工作台浏览器“再次独立登录”的描述。Reach 的服务、操作账本、Node 身份仍独立，原生 CLI/MCP 登录与配对继续使用自己的可信凭据；LabSlot 仍延期。具体桥接与会话复用合同见 integrations.md，实现和运行验收另记证据。

### HandWave 作为 Reach 的可选云端对话扩展（2026-11-02）

来源：同一会话，Ray 统一登录验收后，用户直接要求：

> 有了reach以后，我觉得，handwave就不需要了。特别的，我希望handwave可以作为reach的扩展，也就是云端支持直接对话。默认不集成，但是ray可以集成。

Reach 继续作为独立基础产品；HandWave 的方向调整为云端对话扩展，不再作为重复的远程连接产品建设。默认 Reach 不集成该扩展，Ray 可以选择集成。此要求将此前“无云端聊天”的绝对范围改为“基础包不含聊天，选装扩展可提供聊天”，不取消本地 Codex、CLI/MCP、远端委托和完全控制的要求。

扩展的部署边界、复用范围和迁移顺序见[Reach Desk 扩展设计](../platform-extension.md)。本次仅确认产品方向及实施计划；尚未实现扩展、在 Ray 启用或停用现有 HandWave。旧入口、已有会话及被控端需在对应迁移验证后处理，不能以改名或隐藏入口当作迁移完成。

### 云端平台迁入 Reach 子项目并定名 Reach Desk（2026-11-02）

同一会话中用户随后要求：

> 不叫handwave了，叫Reach XX这个XX叫啥没想好，你想想

> 并把那个平台集成到reach内部来子项目，不要在那个项目维护了

用户随后明确确认：

> **Reach Desk**   ok的

正式产品名为 **Reach Desk**，命令名为 `reach-desk`，不再使用 HandWave 作为新产品品牌。源码目录使用中性 platform/，归 Reach 子项目和 ARA 父仓统一维护，不建立独立 Git，也不继续回旧项目开发平台功能。

这条要求推进实际源码迁入，覆盖平台应用、测试、静态资源及 Ray 上的平台界面适配来源。旧名可保留在来源、兼容协议、历史会话和许可证中，不能据此继续维护平行产品。默认不集成、Ray 可选装的边界不变；线上服务切换与历史迁移仍须以实际验收为依据。

### 本地开发测试与部署暂缓（2026-11-03）

来源：同一会话，用户为服务器关机备案明确要求：

> 代码都写完了吗，服务器我要关机了，备案

> 你先本地测试先不部署，

当前执行阶段改为本地开发和测试，暂停服务器访问、模型探测和部署，不要求用户维持服务器在线。保留原首版范围；没有因此宣告代码完成，也不把先前部署授权当作继续上线的依据。后续服务器访问和部署等待用户明确恢复。当前实现状态、失败原件与接续事项仍以清单和交接为准。


## 迁入 Morrow Agent（2026-11-13）

来源：当前用户直接要求“写一个交接文档 然后提交推送 reach项目”，随后说明“那个ara项目暂时不用了，现在更新到morrow了，不叫ara了。请把reach挪到morrow的子项目，相当于是一个用例对吧。”用户最终指定推送仓库 `https://github.com/ZZray/morrow-agent.git`。

当前维护位置改为该仓库的 `apps/reach/`。Reach 是 Morrow Agent 的远程协助子项目和实际业务用例；设备、身份、HTTP/SQLite、操作账本与业务验收归 Reach，通用循环复用父仓 `morrow-agent-*`。不将旧 ARA 整仓或第二份 Core 迁入，不回旧项目继续维护。源码迁入、运行接线与完整验收分别记录。

本次明确授权迁移、提交和推送，覆盖旧交接中针对这些 Git 动作的限制；没有恢复服务器访问、远端模型探测、安装或部署。原 ARA 工作区留作核对。基础 0/52、Desk 0/5 和旧 R06 失败状态不因迁移改变。当前范围与验证见[迁移交接](../handoffs/2026-11-13-morrow-subproject.md)。

## 先接入适配 Morrow 新 Agent 能力并按 tasks.md 执行（2026-11-13）

来源：OMP 会话 `01a1d3b5-a33a-7141-8659-07fe325e5117` 中用户的直接指示：

> 写Reach的时候，morrow还没有，所以可能要先接入morrow，适配新的agent能力。然后你列一个tasks.md按照计划执行。你需要测试key的话，env:  CAS_API_KEY。 （）我们讨论的内容要记录在案哦。

生效范围与约束：

1. **优先完成 Morrow 新能力接入与协议收敛**：由于 Reach 首轮编码早于 Morrow Agent 建仓与新协议演进，当前首要工作是将 Reach 从旧 ARA 工作区时期的私有侧车接口收敛到 Morrow 标准机制（包括 `ToolArtifact` 结构化产物审查与溯源、`continue_reviewed` 已审核续作、`guidance` 运行中引导、`@ry/morrow-agent/management` 会话/上下文/方法管理，以及在 Morrow 公共层补齐通用多模态图片工具结果与中断恢复能力），再推进后续首版任务。
2. **建立专项执行清单 `docs/tasks.md`**：用 [tasks.md](../tasks.md) 跟踪 Morrow 能力适配、R06 截图崩溃恢复与本地真实模型验证的分步执行；首版 52 项基础任务与 5 项选装任务的最终验收台账仍保持 [task-checklist.md](../task-checklist.md) 不变。
3. **授权本地真实模型测试环境，保持服务器暂停与零密钥落盘**：允许在本地测试中从环境变量 `CAS_API_KEY` 读取测试凭据并连接本机已配置的 CAS OpenAI-compatible 模型入口验证真实文本/视觉委托与 Reach Desk 对话。这仅开放本地真实模型联调；Ray 服务器访问与线上部署仍保持暂停，且严禁将任何 API Key、令牌或本机私密配置文件写入仓库、日志或证据文档。

## 常驻服务与 Starferry 合并（2026-11-13）

来源：2026-11-13 Codex 会话 `01a1a973-7823-77f1-b547-1a77b78cbe39` 中用户的直接要求（同日同步并入本仓知识库）：

> 我建议也是合并，合并交reach。也就是把starferry的功能接入到reach。默认开启ssh即可。

> 服务在目标机器应该常驻。这样以后有问题就不用远程过去，直接在后台处理就行。远端服务定时心跳（分钟级别，远程可控，无网络则执行退避规则）

据此，Starferry 的连接能力归入 Reach；目标机采用独立后台常驻服务、默认启用 SSH，支持分钟级可远程调整的心跳及无网退避。现有 Starferry 的一次性配对和退出清钥匙行为仍是旧实现事实，不代表已具备新的持久安装身份和配对合同。

用户同时要求：

> 我们先做计划。总之就是安装后，第一次启动输入服务器服务地址，后续通过命令（注册系统命令，ryreach 修改和一些配置问题）。

当前配置命令采用 `ryreach`，替代早期 `reach` 命令示意（旧 `reach` 是否保留兼容别名在 D03/D05 确定）。首次输入地址的交互由 CLI 承担，未配置的系统服务保持运行并报告等待初始化。服务地址已由安装器预配置时不重复询问，衔接独立安装与第三方随装两种路径。地址配置不代替可信登录和配对。

常驻、分钟级心跳和退避是已确定需求；自动启动类型、崩溃恢复参数、心跳默认值及范围、持久配对和服务器迁移合同仍是待确定设计。

## 取消 QSpin 运行时集成，安装接线归 QSpin（2026-11-13）

同一会话中用户最初提出将功能集成到 QSpin 网关并讨论子进程；随后明确修正：

> 算了，不要集成到qspin了，qspin到时候安装的时候直接默认安装不就行了，且安装完配置好qspin的服务器地址。这个都是qspin那边的事情了。我们不用管。

以最后修正为准：Reach 独立常驻交付，QSpin 将来仅负责安装时默认安装 Reach 并配置服务器地址，具体安装器接线及地址选择由 QSpin 处理。Reach 仅提供通用安装/预配置/查询合同，不设计或实施 QSpin 网关、IPC、产品托管子进程或进程内嵌入。

可选产品 API/MCP 仍是原计划中的工具来源；它不等于将 Reach 运行时集成到产品进程。QSpin 的安装工作不成为独立 Reach 的前置条件，也不列入本项目的实现验收。需求编号与验收条件见[产品范围](../product-scope.md#2026-11-13-新增需求与验收条件)，职责和异常边界见[架构](../architecture.md)。

## 当前实现检查、机器安装测试与域名入口（2026-11-14）

来源：会话 `01a1a973-7823-77f1-b547-1a77b78cbe39`，用户要求：

> 写完了，检查一下，看看能否在隔离环境测试一下，同时，你可以使用RyDev以及其他机器安装来测试。

随后指定：

> 服务器采用 https://bigrayzhang.cn/ray/login?next=%2F，我加了域名，就是之前的ray工作站。目前ray工作站到E:\repos\RayWorkbench

据此，本轮检查当前 Reach 工作区并执行本地隔离测试、RyDev 安装前置和域名入口验证；机器安装测试已获用户授权，不重复请求同一授权。RayWorkbench 负责浏览器登录和应用入口，Reach 实现仍在本仓 `apps/reach/`。原生 Node 的服务地址合同允许 origin 或 `/reach` 挂载，浏览器登录 URL 不能直接作为 Node 地址。

本轮没有生产服务部署、重启、认证重置或修复代码授权。RyDev 执行安装器的动作另被工具自动审批拒绝，拒绝不等于用户未授权，也不能换机制绕过。实际结果和未覆盖项见[独立复验记录](../evidence/independent-validation-20261114.md)，没有因安装未执行增加验收计数。

### 同日修复授权

用户在收到复验结果后明确要求“修复遇到的问题”。据此修复 M14 多候选握手、SSH 绑定用户、离线 OpenSSH 准备、收据退避及双端 STUN，并修复 RayWorkbench 本地源码中的 Reach 首配健康路由。原始失败和后续修复证据保留在同一案例中。生产服务部署、重启和认证状态变更继续按独立授权处理。

<a id="release-web-20261124"></a>
## 双端 Git 发布与独立 Web 管理（2026-11-24）

来源为 Codex 会话 `01a20b0e-dd9f-7b02-8151-9404cb5fe93f` 中用户的直接要求和后续修正。

- **维护归属已确认。** 后续开发统一在 `E:/repos/morrow-agent`，Reach 位于 `apps/reach/`。本机与 GitHub `main` 在核对时指向迁移合并 `4f258264405049ace92afba31b0497e21f6057b8`。历史 ARA 工作只用于核对来源，独立构建和验收不计入 Morrow 当前版本。
- **2026-11-24 发行要求。** 当时的自更新方案以 Git 发行版本为源；GitHub `ZZray/morrow-agent` 与 Gitee `rzjw/morrow-agent` 的相关授权推送使用同一提交与标签。本机已添加 `gitee` 远端。远端读取未返回分支或标签，首次同步及发行附件当时待发布核验；GitHub 不可达时用 Gitee，并建议预留 Reach 同版本 HTTPS 下载缓存。2026-11-28 用户将 Windows Worker + Agent 更新改为[绑定站点分发](#site-worker-updates-20261128)，双端继续同步源码与标签；更新及回退以[安装更新合同](../installation-update.md)为准。
- **常驻要求已确认。** Windows 核心守护以服务形式安装，并安排系统在异常退出后自动重启。当前安装源仅配置自动延迟启动，新恢复行为仍待实现与真实 SCM 验收。
- **Web 方向已确认。** 为 `https://nmrkit.ciqtek.com/reach/` 设计独立控制台，范围是设备管理、配置和操作、上线通知、下载和 MCP。采用 Microsoft 登录并让 Windows Hello 处理 PIN，账户范围和租户留待接入。该入口使用 Reach 独立会话，LabSlot 不参与。见[前端设计交接](../handoffs/2026-11-24-web-control.md)。本次要求用于交接，目标入口上的新版本处于待部署状态。


## Windows 双击安装后配置地址（2026-11-24）

用户要求双击 Setup 完成服务安装后弹出地址输入窗口。窗口默认留空，首次设置和以后改地址都走已安装的 `ryreach`，其中 `https://127.0.0.1:43143` 仅是 RyDev 的临时验证地址。已配置设备进入安装维护时直接保留已有地址，静默与预配置入口沿用安装参数。

窗口在安装事务提交后由原启动身份运行，配置失败不改变安装事务结果。采用单列 WinForms 布局，输入框默认获得焦点，Enter 保存，Esc 或「稍后」关闭。连通性提示位于输入框下，连接期间禁用重复提交。使用系统控件与字体，无自定义动效。独立复核和隔离 Windows 界面结果见[双击安装修订](../evidence/2026-11-24-rydev-service-update.md#双击安装修订)。

<a id="console-pin-20261124"></a>
## Web 控制台改用 PIN 登录（2026-11-24）

来源：Claude Code 会话中用户的直接回答。用户问「Reach 账号是啥，微软登录是啥」，并说原本只想要令牌加 PIN 登录。给出三种方案后，用户选择「只用 PIN」，并补充「默认 2026，最多重试 3 次，锁定 1h」。

- **登录方式已确认。** 网页控制台只用 PIN 登录，不再提供 Microsoft 登录和账号密码入口。这一条取代上一节「采用 Microsoft 登录并让 Windows Hello 处理 PIN」的方向。
- **规则已确认。** 默认 PIN 为 `2026`；连续输错 3 次锁定 1 小时。
- **实现口径（设计建议，已实现，未经真实部署验收）。** 只有一个所有者 PIN，绑定到服务里的第一个账户；没有账户时，首次 PIN 登录会创建一个只能用 PIN 进入的所有者账户。失败计数是全局的，不按 IP 区分：这样换 IP 也无法穷举，代价是别人连续输错会把所有者锁在外面 1 小时。仍在用默认 PIN 时，控制台每页都会提示修改；新 PIN 为 4–12 位数字，且不能是 2026。服务端可用环境变量 `REACH_PIN` 设置首次启动时的 PIN；`REACH_PIN_RESET=1` 启动时会重置 PIN 并解除锁定。本机控制器用 `login --pin`（PIN 从 `REACH_PIN` 环境变量读取）登录同一账户，网页和 MCP 看到的是同一批设备。
- **风险已告知用户。** 入口在公网时，4 位默认 PIN 只靠锁定规则保护，用户仍选择这个方案。

<a id="worker-agent-desk-20261124"></a>
## Windows 必装 Agent、SSH 按需启用及 nmrkit 对话（2026-11-24）

来源为 Codex 会话 `01a20b0e-dd9f-7b02-8151-9404cb5fe93f` 中用户在新机 SSH 安装排查后的产品修正。

- 默认 Windows 安装包必须安装常驻 Reach Worker 和 Morrow Agent，并随包带离线 OpenSSH。Worker 通过 Reach 服务地址配对和上线，再接收远端 Agent 任务。SSH 作为独立能力显示状态，现场或远端按需启用，SSH 缺失或准备失败时仍允许 Worker 与 Agent 运行。
- 已配对的控制端通过 Reach 派发 Agent 任务。具备本机维护权限的 Agent 可用包内离线组件启用或排查 SSH，结果走已有操作回执。验证要先在 SSH 未启用时收到真实 Agent 回执，再启用 SSH 并核对监听和登录。旧部署中已存在的 SSH 配置、主机密钥和授权按原归属维护。
- `https://nmrkit.ciqtek.com/reach/` 是 Reach Desk 的启用目标。沿用 Morrow 中的活动 Desk Host 和界面，参考 HandWave 的对话及工具过程交互。浏览器继续用现有 Reach PIN 会话，选定已配对设备后通过 Reach 投递任务并查看原回执。云端对话依赖由站点装配，Windows 基础安装独立交付。

- **模型设置入口已决定。** 用户通过 Reach PIN 登录后在网页配置、测试和启用 Desk 云端模型及现场 Agent 模型。生产凭据由服务端保管。设置 API 和页面待接入。[设置与 Desk 前端交接](../handoffs/2026-11-24-reach-desk-settings-frontend.md)

这项决定更新了 11 月 13 日的默认 SSH 启用要求，并明确了 11 月 2 日 Reach Desk 的启用站点。本地 0.1.8 预览已验证包内 Worker 和 Agent 在无 SSH 条件下运行，新机安装待验。2026-11-24 对 nmrkit 的公开 GET 检查中，`/reach/healthz` 返回 200，`/reach/desk/` 返回 404。Desk 的 PIN 会话已在本地候选接线，正式启用待验。[0.1.8 验证](../evidence/2026-11-24-rydev-service-update.md#018-worker-和-agent-首装预览) · [云端对话启用设计](../platform-extension.md#nmrkit-启用目标)

<a id="model-providers-20261124"></a>
## 模型设置：多供应商、立即切换（2026-11-24）

来源：Claude Code 会话中用户的直接回答。我把「启用后要重启服务才生效」作为可选项提出后，用户回复「改成立即切换」。随后补充：「agent配置是一个多Provider模型哦，不是单独的一个，兼容openai接口即可。自定以请求地址，获取模型，指定是否支持图片识别。上下文（默认支持，上下文1M)」。

- **已确认。** 网页模型设置启用后立即生效，不需要重启服务。
- **已确认。** 模型配置是多个 OpenAI 兼容供应商：请求地址可自定义，可以从供应商获取模型列表，逐个模型指定是否支持图片识别，上下文默认按 1M 处理。
- **实现口径（设计建议，已实现，未经真实部署验收）。**
  - 供应商表由 Reach Desk 和现场 Agent 共用，两个用途各自选定一个模型。
  - 启用前须通过连接测试。
  - 切换后新任务立即使用新模型；按旧配置开始的任务不改用新模型，其后续模型请求按既有合同报告路由已变化。
  - 单次输出上限默认 8192，这是当前 Agent 模型通道的上限。

<a id="unified-frontend-20261124"></a>
## 统一前端：对话是 Reach 的默认页面（2026-11-24）

来源：Claude Code 会话中用户的原话。先是「Reach项目，的助手那 handwave，调整主题符合当前reach主题，后面要部署到rayworkbench里面」，接着「要集成到Reach，融入一体」，随后补充：「跟之前Rayworkbench里面的应用一样，用同一个auth认证。对了，目前你只需要实现融合前端即可。统一前端，以后Reach就默认带一套聊天云端agent」「不要割裂哦，是一套，跟目前reach」。

- **已确认。** Reach 只有一套前端，云端对话（原 Reach Desk 界面）是其中一个页面，与设备、操作、设置同一外框、同一导航、同一登录会话。今后 Reach 默认带云端对话 Agent。
- **已确认，尚未实现。** 部署到 RayWorkbench 时，与工作台里其他应用使用同一套认证。
- **本次范围（用户限定）。** 只实现前端融合。服务端是否默认加载对话运行时、RayWorkbench 认证接入、部署都未改。
- **实现口径（设计建议，已实现，本地验证）。**
  - 对话页路由为 `#/desk/<对话 ID>`；旧的 `/desk/?c=` 链接由基础服务 308 跳转到这个路由。
  - 服务端没有加载对话运行时、或没有启用模型时，对话页如实说明原因，并给出设置入口。
- **服务端默认组合对话运行时（用户 2026-11-24 回复「接着做服务端」）。已实现，本地验证。**
  - 普通入口 `src/service/main.ts` 启动时默认组合 Desk Host。
  - 运行组件 `morrow-agent-jsonl` 取自 `REACH_DESK_SIDECAR` 或 PATH；状态目录默认为数据目录下的 `desk/`，可用 `REACH_DESK_STATE_DIR` 覆盖。
  - 缺少运行组件时，服务照常启动，设置页与对话页显示原因；有运行组件而没有启用模型时，在设置里启用后当场创建运行时，不用重启。
  - 两份 AGENTS.md 中「默认不加载 Desk」的规则已按本决定更新。

<a id="desk-shared-memory-20261126"></a>
## 对话记忆按用户共享（2026-11-26）

来源：Claude Code 会话中用户对「第 3 期记忆：每个用户共享一个 Morrow 环境，还是保持对话隔离？」的回答「Share per user」。背景是用户要求 Reach 对话复刻 HandWave 的技能、记忆等核心能力（2026-11-25「handwave的，技能，记忆等核心工具……补上」）。

- **已确认。** 新对话按用户共享一个 Morrow 环境目录（知识库、Agent 建的技能、环境工具），记忆跨对话延续。
- **实现口径（设计建议，已实现，本地验证）。**
  - 共享目录 `desk/users/<用户哈希>/environment`。已有独立环境的旧对话继续用原目录（运行声明含环境路径，换路径会让续接与结算不一致）；每个对话首次运行时的选择写入 `environment-path.txt`，之后不变。
  - 并发：Morrow 对知识库与技能库写入加独占文件锁，冲突时该次工具调用返回 busy，不写坏数据。Reach 写「我的笔记」只在该用户没有进行中的回答时进行。
  - 「记忆」面板：我的笔记可增删改（存 `knowledge/reach-notes/`，链接写在 `INDEX.md` 受管块之外，Agent 可检索）；Agent 记下的知识与 Agent 建的技能只读，不改 Morrow 受管块。
- **未做。** HandWave 知识库与 Ray 云端记忆的数据迁入；旧对话独立环境的内容合并进共享目录。

<a id="desk-memory-recall-20261212"></a>
## Morrow 跨对话记忆与 Hindsight 评估（2026-12-12）

用户在本轮提出「Reach的记忆系统，使用这个，你看看怎么嵌入，不用python，纯rust，或者提核心思想。morrow agent的记忆。」参考项目为 [Hindsight](https://github.com/hindsightai/hindsight)。后续明确要求「你改吧，发挥你的能力，不要保留。可使用RyDev测试。或者通过nmr opus使用JingBing」。已把检索与受管版本校验接到 Morrow Rust Core，沿用 Desk 的用户环境和只读工具。实际使用 RyDev 验证侧车，未部署。实现、范围和复测命令见[跨会话记忆设计](../../../../docs/design/memory-recall.md)。

### Desk 受管笔记实验

在 `a51aab9` 的临时环境中，按 [Core 清单格式](../../../../crates/morrow-agent-core/src/environment_library.rs)创建 `notes/<id>-<正文 SHA-256>.md`。在 `INDEX.md` 受管块的 manifest 中将 n1 标为 `revoked`，n2 标为 `observed` 后仅改正文，n3 保留新旧两份文件但只登记当前版本。每份文件使用不同的检索词。用 [MemoryToolsHost.invoke](../../platform/src/memory.ts) 对每份分别传入独立调用 ID 搜索正文、按路径读取，共得到 8 份回执。没有复用先前的查询结果。

| 合成正文 | 改前搜索命中数 | 改前按路径读取 | 接入 Rust 后的新调用 |
|---|---:|---|---|
| n1 已撤销 | 1 | 可读 | 排除，拒绝读取 |
| n2 哈希不符 | 1 | 可读 | 排除，报告一项不可用，拒绝读取 |
| n3 旧版 | 0 | 可读 | 排除，拒绝读取 |
| n3 当前版 | 1 | 可读 | 命中，可读，返回正文摘要 |

原实现只按文件路径读正文。现行 [Desk 环回测试](../../platform/tests/cloud.integration.test.ts)用相同检索词覆盖四份文件，检验搜索只返回当前版，并逐项检查按路径读取的回执和发给模型的工具结果。[面板测试](../../platform/tests/memory.test.ts)另测审计查看。用户可以查看清单中仍保留且摘要一致的已撤销记录，Agent 不能在新调用中复用。旧的任务回执仍保留原始内容。

默认检索开启。消息带 `options.memory=false` 时不声明两个跨对话工具，继续原任务时沿用原声明。原 Session 的记忆和资料引用仍按原规则处理。没有自动共享对话、写入模型推断或启用通用本机工具。升级时需同时更新 Desk 和 JSONL 侧车。

用户随后要求「验证真实模型」。本机 Desk 接入 CAS，模型返回 `deepseek-v4.1-flash-1017`。14 个新对话的回答均符合预期，另有 7 个对话收到了同一账号下其他设备的相似记录，未误引。关闭检索、切换账号、删除个人笔记和撤销受管记录均未返回失效或越权的校验码。详见[两轮真实模型测试与首轮未通过项](../../../../docs/design/memory-recall.md#desk-live-recall-20261212)。

用户追问「那就说明还待优化，对吧」，并指定四个目标。

> **实体识别**：准确区分设备、项目、人员。
>
> **相关性过滤**：无关记忆尽量不进入上下文。
>
> **记忆演化**：自动处理新旧事实、矛盾和失效。
>
> **经验提炼**：从多次任务中归纳可复用的经验。

本次实现把用户原问题同时用于搜索和直读，先检查主体与事实是否有效，再按查询排序。支持同名异类、显式更正、日期、冲突提示和按独立任务计数的建议。新建议按来源现算，撤回依据后不再沿用。个人记录里的任务号来自记录者，原生会话经验另查任务身份、采纳记录和工具证据。见[规则和例子](../../../../docs/design/memory-recall.md#facts-and-lessons)与[优化后的复测记录](../../../../docs/design/memory-recall.md#desk-memory-quality-20261212)。未部署。

用户进一步要求「继续优化，复杂语义、别名和隐含关系也要解决，还是纯 Rust，用真实模型验证。」Morrow Core 现在能按明确别名合并同一主体的当前事实，沿有来源的关系查联系人或部署属性。常见故障可按不同说法检索。开启本机多语向量后，还能检索没有共享关键词的记录。保留账号、原问题和事实有效性限制。见[配置、验证与局限](../../../../docs/design/memory-recall.md#desk-semantic-20261212)。

用户随后要求「继续优化」。在合成笔记上复现了口语别名、设备名重合、负责人邮箱与公共邮箱混淆、无线故障误用有线记录等问题。检索现支持三次有出处的关系跳转。多次搜索在预算不足时可省略已展示的重复批次，保留原始工具回执。见[新反例、真实对话和摘要复测](../../../../docs/design/memory-recall.md#desk-colloquial-20261212)。尚未部署。

个人笔记还能回答“我当时住在哪”“替谁订座”“搭档有什么忌口”等问题。明确场合只在适用的情境中使用，关系和属性可以分开保存。问过去的事时，以用户原话给出的日期为准。失败记录会阻止同一条件下的重复成功建议。能力范围、验证结果与暂不支持的问法见[日常记忆与反例](../../../../docs/design/memory-recall.md#desk-everyday-20261212)。

<a id="desk-handwave-layout-20261126"></a>
## 对话页严格采用 HandWave 原版布局与队列交互（2026-11-26）

来源：用户 2026-11-26 在本地控制台（`http://127.0.0.1:18921/`）查看阶段 0–5 实现后的直接要求（附对照截图）：

> 从用户角度设计，这一块应该简单一些，至少上面两个空不应该显示到这，之前ui设计的底部是一个+号。
> 之前还有区分机器显示目录，执行工具显示，之前很多功能的。队列这些之前都是发送后默认队列，点队列中的发送可以立即发送给模型。跟codex一样
> 全部要采用handwave方式布局功能，只能适配当前项目微调，不能大改

- **已确认方向。**
  - 输入区上方不得常驻「执行位置 / 设备工作目录 / 刷新设备」占位控件，也去掉底部多余页脚；输入框底部收拢为 `＋` 号菜单（附件 / 技能）、目标胶囊、模型胶囊和圆形发送/停止按钮。
  - 左侧边栏严格对齐 HandWave 工作区树：统一双栏容器、`新建会话 (Ctrl+N)` 与 `新建工作区` 操作、可折叠工作区文件夹（含当前绑定设备徽标与各工作区独立记忆的默认设备/目录）、置顶排序与视口限位右键/`⋯` 菜单（工作区新建会话/绑定设备目录/改名/删除，会话置顶/改名/删除）、顶栏侧栏折叠/展开钮及窄屏浮层抽屉。
  - 远程主机切换（按机器 ID 记忆目录）、设备目录树、记忆概览和工具明细收纳进右侧可展开的「工具与连接」抽屉，并双向同步到当前活动工作区，在 Reach `tokens.css` / `controls.css` 明暗主题体系内还原原 HandWave 比例与手感。
  - 忙时发送默认进入输入框上方的紧凑队列卡；点击队列头「立即发送」或单条发送箭头，运行中直接作为引导发给当前模型，空闲时直接发送下一轮。
- **实现口径（已实现并完成本轮回归与真实验收）。** 后端在 `platform/src/store.ts` 与 `host.ts` 通过独立表 `desk_workspaces` 与 `conversation_meta`（保持 `PRAGMA user_version = 3`）持久化工作区和置顶状态；只读笔记检索（`reach_memory_search`、`reach_memory_read`）与只读 PNG 原图读取（`reach_attachment_image`）通过 Reach Desk Host 宿主工具接入；`POST /api/v1/desk/skills/generate` 提供 AI 技能草稿生成；`messageSchema` 增加 `options.memory` 支持按消息开关记忆检索。前端改动限定在 `apps/reach/src/admin/desk*` 与 `src/service/admin.ts`，补齐安全 Markdown 渲染与代码块/回答复制、输入区模型切换菜单（沿用 `PUT -> POST /test -> POST /enable`）、侧边栏筛选框、以及右抽屉「对话选项（记忆检索 / 远程设备工具）」与「+ 笔记」入口；不修改 `crates/` 目录。
- **响应式与窄屏/移动端约束（2026-11-27 补充修复）。** `controls.css` / `admin.css` 在 `1080px` 处将三栏 `.top` 切为双行布局（避免 7 个导航项把右侧同步状态折行、把 `.btn.icon` 压扁成椭圆），并为 `.fresh`、`brand`、`btn.icon`、`.round` 强制 `flex: none` 与 `white-space: nowrap`；`.nav` 在窄屏横向可滚并在 `placeNavIndicator` 中滚动当前项到视野内。`desk.css` 修复 `.model-menu` 宽度偏移溢出、`popover` 窄屏限宽（`min(380px, calc(100vw - 24px))`）、`<= 720px` 仅对 `.drawer-toggle` 隐藏文字收成 `32×32` 圆钮（保留「记忆」文字），以及 `<= 860px / 520px / 360px` 移动端全屏高度与内边距收紧。

<a id="codex-remote-agent-test-20261127"></a>
## Codex 直接调用远端 Agent 验收（2026-11-27）

用户在 Codex 会话 `01a21ae3-af6c-7183-b296-c8aff7265e7a` 确认：「测试，从codex调用远端agent即可。」后续远端 Agent 验收由 Codex 直接调用远端 Agent，依据[委托合同](../agent-delegation.md)核对执行结果和回执。

本次 [Ray Desk 线上验收](../plans/2026-11-25-desk-handwave-parity.md#desk-ray-live-20261127)覆盖登录、生产模型回复、笔记检索和续聊。工具面板展开时的一次发送异常暂缓处理。

RyDev 的 0.1.8 和 0.1.9 预览版已分别从 Codex 完成现场 Agent 委托，并按同一操作 ID 对照 Ray 与设备的原始事件。[验收记录](../evidence/2026-11-24-rydev-service-update.md#rydev-019-preview-20261127)

<a id="installer-download-oss-20261127"></a>
## 安装包通过阿里云 OSS 下载（2026-11-27）

用户在 Codex 会话 `01a21ae3-af6c-7183-b296-c8aff7265e7a` 提出：「下载传递到阿里云，从阿里云地址下ok？」并要求记录到知识库。方向是发布时将 Reach 安装包上传到阿里云 OSS，由下载页提供对应的 OSS 下载地址。

**2026-11-27 状态。** 这一方向当时尚未实施或验证。两站的 `0.1.9-preview` 清单指向站点服务器上的安装包，实际下载和 SHA-256 见[站点发布记录](../evidence/2026-11-24-nmrkit-web-pin.md#nmrkit-model-download-20261127)。完整 Worker + Agent 自动更新当时尚未实现。

**当时待确认。** 选定 OSS 存储位置与访问方式、版本化文件名及下载链接有效期；发布时核对清单中的版本和 SHA-256 与 OSS 下载的实际文件一致，并检查页面缓存和旧版本链接。

2026-11-28 用户确认正式包从 Git 发行提交构建，先使用 `ciqtek-update-dev` 桶下的独立 `reach/` 前缀和 Gitee 更新；随后改为设备向绑定站点查询更新：nmrkit 返回 OSS 地址，Ray 返回本站文件。两站的 0.1.13 安装包字节和 SHA-256 一致，旧设备首次切换需手动安装。[站点更新决定](#site-worker-updates-20261128) · [Windows 整包更新](../installation-update.md#site-worker-update)

<a id="desk-bubble-multidownload-20261127"></a>
## 对话气泡悬浮操作栏与多平台下载页（2026-11-27）

来源：用户 2026-11-27 在控制台查看现场效果后提出的两项交互与布局要求（「这个样式要改改，对话气泡，改完我看看效果。有些操作按钮可以悬浮的时候显示」与「同时设计，这里应该是多平台的，注意好好设计下载页面」）。

- **对话气泡与悬浮胶囊小工具栏（已实现并本地验收）。** 用户消息右对齐渲染为带柔和强调边线的 `.user-bubble-wrap` 圆角气泡（隐藏冗余文本标题、保留 `.sr-only`）与悬浮「复制」胶囊（有技能/目标/附件标签时保持 `+10px` 净距不压字）；助手回复正文渲染进柔和卡片（`:empty` 隐藏），将「复制回答 / 重新回答 / 查询原记录」收拢到 Reach 风格半透明圆角胶囊 `.message-actions`（点击仅高亮当前复制钮 `.is-copied`）。桌面精确指针（`> 720px`）默认隐藏且不占垂直空间，悬停气泡下缘、键盘聚焦或复制锁定时以 `140ms / 160ms` 平滑显现；**正常完成态（`completed`）隐藏「回答已保存」文字（`.message-status.is-settled` 视觉零高隐身）**，仅在进行中、已停止及失败/未确认/断连态内联显示状态文字并常驻操作胶囊；`<= 720px` / 触屏端操作胶囊保持右对齐内联常显（注：`platform/tests/` 内依赖 `.message-status('回答已保存')` 的 Playwright 集成用例因环境无 `REACH_PLAYWRIGHT_ENTRY` 尚待直接跑通确认）。
- **多平台下载页与安装后具体指令直出（已实现并本地+隔离清单一览验收）。** `src/service/releases.ts` 与 `src/admin/model.ts`、`admin.ts`、`admin.css` 支持 `Windows / macOS / Linux` 切换（自动识别本机系统并允许切换，保留 macOS/Linux 仅便携 Worker 归档约束，且兼容省略 `os` 的旧清单），提供架构筛选、单/多包平衡版式、各系统原生 SHA-256 校验命令（`Get-FileHash` / `shasum -a 256` / `sha256sum`）、可按平台切换的历史版本及未发布平台的如实说明与源码构建路径。页面直接基于实时 `M.serverBase(location.href)` 与 `M.isDevelopmentServer(server)` 输出当前要填的服务地址与可一键复制的具体 CLI 命令：`config set server-url`（本地环回 HTTP 自动加 `--development`）、`pair <配对码> --server ...`、`ryreach status` / `./ryreach run`，并对 Windows `Agent` / `完整包` 按需补充 `ryreach ssh enable`、对 macOS/Linux 便携归档补充 `tar -xzf` / `unzip` 与 `./ryreach` 前缀、对未发布空态给源码编译二进制路径；`<= 640px` 使用自适应等高单行胶囊，避免「待发布」折行挤压。

<a id="desk-ctxmenu-viewport-20261127"></a>
## 侧栏右键与「⋯」菜单视口定位约束（2026-11-27）

来源：用户 2026-11-27 晚间反馈（「右键位置不对，需要修复」），附截图显示在左侧「默认工作区」右键时菜单漂移到主对话欢迎区中部。

- **根因**：`.desk` 容器同时声明 `backdrop-filter: blur(18px)` 与 `overflow: hidden`，使挂在其内部的 `position: fixed` 子节点（`.ctx-menu`、`.desk-scrim`、`.desk-aside`、`<= 960px` `.sidebar.sheet-open`）以 `.desk` 内框而非视口为包含块，`event.clientX`/`clientY` 与 `getBoundingClientRect()` 被叠加 `.desk` 的视口偏移量并在贴边时被裁切。
- **当前约束**：
  - `.desk` 的毛玻璃与卡片底色拆入 `.desk::before`（`backdrop-filter: blur(18px); z-index: -1; pointer-events: none`），容器本身保持 `isolation: isolate; background: transparent`，不得再在 `.desk` 或外层壳体上直接放置会创建 `position: fixed` 包含块的属性（`backdrop-filter`、`transform`、`filter`、`contain`）。
  - `.ctx-menu` 挂入 `document.body` 并在 `desk.ts` `reset()` 销毁，定位逻辑抽至无 DOM 副作用的 `src/admin/desk-menu.ts`（并已在 `src/service/admin.ts` 注册 `/assets/desk-menu.js`）；贴近视口下/右边沿（`8px` 边距）时按触发源反向翻转并同步 `transform-origin`，键盘 `0,0` `contextmenu` 回退至行锚点，行内重命名 `<input>` 保留原生右键。
- **验证与当前边界**：`npm run check`、`npm run build:admin`、管理端 12 份测试（54/54）、服务端测试（11/11）及平台单元测试（55/55）全部通过；本地 `127.0.0.1:18921` 无头浏览器验证桌面明暗主题（工作区右键、底边会话上翻、工作区 `⋯` 按钮、`.desk-aside` 抽屉）与 `390×844` 窄屏抽屉下坐标零偏移且无溢出/控制台报错。改动已通过提交 `40bd8a6` 同步至 `origin/main` 与 `gitee/main` 并切换上线至 Ray（`531052`）与 nmrkit（`3121422`），两站服务端静态资源哈希已核对；真实触屏长按、`prefers-reduced-motion` 及生产站登录态后交互待用户实机刷新确认。

<a id="ssh-transport-20261128"></a>
## SSH 中转、UDP 打洞和连接方式查询（2026-11-28）

用户在 Codex 会话 `01a21fb9-d0e6-7681-aae2-4aab0ff6edd6` 确认，Reach 要支持本机经平台连接目标机的 SSH 中转和 UDP 打洞，管理后台要显示连接方式，MCP 要能查询连接信息。

**安装包和密钥。** 核验的 Windows Worker + Agent 包为 `0.1.9-preview`，SHA-256 为 `41fc956066c8dff4b385649ecf9e8c00ac716afe11b9cac54e074be9c2f4cea5`。包内 6 个载荷条目包括原厂 OpenSSH，其 ZIP 有 34 项，无预置平台 SSH 登录密钥或 `authorized_keys`。Windows 上可用 `ryreach ssh enable` 按需准备 sshd，目标机沿用已有的主机密钥，首次安装随包 sshd 时在目标机生成缺少的主机密钥。每次开隧道时，本机控制器生成临时 Ed25519 密钥对，私钥留在本机，已配对 Worker 为目标账户临时授权公钥。控制器校验目标主机公钥，正常收尾时清理这次授权和临时私钥。[打包规则](../../packaging/windows/prepare-openssh.ps1) · [控制器](../../src/controller/starferry.ts) · [目标机](../../src/node/starferry.rs)

**SSH 数据路径。** 控制器 CLI 的 `ssh-exec` 和 MCP 的 `reach_ssh_exec` 执行单条 SSH 命令。默认先尝试本机与 Worker 的 UDP 直连，握手成功后由两端直接传 SSH 数据。直连协商失败或指定 `allowDirect=false` 时，数据经本机 → Reach 平台 → Worker → 该机 sshd。已开始的命令中途断线，返回 `unknown`，同一隧道中后续新开的流可以走中转。每次独立的 CLI 或 MCP 调用都会按本次参数重新选路。普通命令、文件操作和 Agent 委托另走 Worker 与平台的控制通道。当前 SSH 入口的目标固定为 Worker 本机的 sshd，公开入口只提供单命令，交互登录和 SFTP 尚无入口。[控制端入口](../../src/controller/main.ts) · [平台中转](../../src/service/starferry-store.ts) · [Worker 控制通道](../../src/node/runtime.rs)

**后台与 MCP。** 设备页显示在线状态、心跳和 SSH 就绪情况。服务端可按隧道 ID 读取最近选择的 `selectedPath`，单次 SSH 结果返回该命令所选路径，Worker 收尾回执另有直连与中转的流数。隧道记录的路径可能已经为下一条流切换。设备页与 `reach_node_runtime` 尚缺按设备查询的当前或最近 SSH 路径。[设备详情](../../src/admin/admin.ts) · [设备运行状态](../../src/service/node-runtime-store.ts) · [隧道接口](../../src/service/server.ts)

建议后台与 MCP 共用一份设备连接摘要，分别列出 Worker 最近心跳、sshd 就绪状态、进行中的 SSH 隧道。对已结束的连接标明时间、本次命令所选路径及操作 ID。设备在线但从未开过 SSH 时显示“无 SSH 会话”。下一条流准备走中转时，上一条中断的命令仍保留原路径和结果。展示字段单独选取，握手材料留在控制器协议中。

**Agent 调用与验证。** 本次独立 Codex 子代理发现了 29 个 Reach MCP 工具。主、子会话对当前配置的 `reach_protocol` 均收到 HTTP 401。另在已登录的本机隔离服务上，`reach_protocol`、`reach_nodes`、`reach_node_runtime` 三项只读查询均成功。目标机安装并上报 `agent.delegate` 时，控制器可通过 `reach_submit` 委托设备端 Morrow Agent。设备 Agent 可用命令、文件和已提供的桌面工具，运行时拒绝递归委托。11 月 27 日的 RyDev 0.1.9 真机委托执行成功，平台与设备的 13 条原始事件一致。[MCP 工具](../../src/controller/mcp.ts) · [设备 Agent](../../src/node/agent.rs) · [RyDev 回执](../evidence/2026-11-24-rydev-service-update.md#rydev-019-preview-20261127)

本次使用 Morrow 工作树（HEAD `446c8eb1a811`）的控制器和服务端、上述预览包对应的 Worker、Node.js 24.22.3 及系统 `ssh.exe`。本机 SSH 协议夹具下，受管公钥、直连和中转、握手选路、STUN 回退共 4 项通过，覆盖传输中断后效果只发生一次。正式验收还需在两个独立公网出口核对实际直连，再强制中转，按同一操作对照控制器结果、后台、MCP 与目标机回执，并检查隧道结束后的显示。[SSH 公钥测试](../../tests/ssh-m13.integration.test.ts) · [SSH 数据通路测试](../../tests/starferry-m14.integration.test.ts) · [握手与 STUN 测试](../../tests/starferry-transport.test.ts)

11 月 28 日，RyDev 0.1.9 在生产 Ray 通过两次 `hostname` SSH 实测。默认选中 `udp_direct`，禁用直连时选中 `cloud_relay`。两条路径均有原操作和 Worker 回执，跨公网双 NAT 待验。[RyDev 双路径实测](../evidence/2026-11-24-rydev-service-update.md#rydev-starferry-20261128)

同日，保留 `allowDirect=true`，在控制器进程内丢弃 Starferry `HELLO`，RyDev 的 `hostname` 自动走 `cloud_relay` 成功。Worker 确认 1 条中转流并完成清钥。[握手失败自动中转](../evidence/2026-11-24-rydev-service-update.md#rydev-starferry-auto-relay-20261128)

11 月 28 日另用手机热点连接 RyDev 的办公网出口。两端实际会话的 STUN 公网 IPv4 不同，UDP 握手超时后在 `allowDirect=true` 下自动选择 `cloud_relay`，原 SSH 命令成功。这组出口的 UDP 直连未打通。[跨公网实测](../evidence/2026-11-24-rydev-service-update.md#rydev-dual-nat-20261128)

<a id="starferry-ipv6-20261128"></a>
### SSH 的 IPv6 直连（2026-11-28）

用户确认 Reach 要支持 IPv6。前述现场测试使用的 0.1.9 Worker 只支持 IPv4 直连。本机手机热点已有全局 IPv6，RyDev 的活动以太网未获得全局 IPv6 或 IPv6 默认路由。[手机热点 IPv6 现场复查](../evidence/2026-11-24-rydev-service-update.md#rydev-ipv6-hotspot-recheck-20261128)

新版控制器和 Worker 各用一个双栈 UDP 套接字探测两族候选。IPv6 使用两端可路由的本机地址，IPv4 公网候选仍通过 STUN 获取。Worker 会响应多个来源发来的已认证 `HELLO`，到首个有效 `OPEN` 才固定对端，避免单向可达的候选抢占路径。所有候选都未完成握手时自动走平台中转，也可显式强制中转。CLI `ssh-exec` 与 MCP `reach_ssh_exec` 的单命令结果用 `directAddressFamily` 记录 `IPv4`、`IPv6` 或 `null`（中转）。传输中断后保留原路径和地址族，命令结果为 `unknown`，不会自动重放。[控制器选路与结果](../../src/controller/starferry.ts) · [Worker 握手](../../src/node/starferry.rs)

在 `446c8eb1a811` 工作树上用 Windows OpenSSH 和本机 SSH 夹具验证。实际 `::1` 与 `127.0.0.1` 直连分别返回 `IPv6` 与 `IPv4`，每次 Worker 收尾均为 1 条直连流、0 条中转流，临时公钥已撤销。强制中转、直连握手失败后的自动中转和传输中断不重放也通过。双栈竞争用例先复现第二候选收不到应答，修正后同一用例确认第二候选可开流，原候选的后续 `OPEN` 被拒。[单地址族 SSH](../../tests/starferry-ipv6.integration.test.ts) · [直连和中转回归](../../tests/starferry-m14.integration.test.ts)

新版控制器配合 0.1.9 Worker，以及 `446c8eb1a811` 的 IPv4 控制器配合新版 Worker，两组混合版本均通过本机 SSH 与中转回归。新版 Worker 的 Debug 编译与 `cargo-test` 通过，QBuild 任务为 `0148ab3467c04ef2907ccc885d4f1723`。新版尚未部署，两个独立公网 IPv6 出口之间的直连待验。

<a id="operations-search-pagination-cleanup-20261128"></a>
## 操作记录搜索聚焦、服务端分页与安全清理（2026-11-28）

来源：用户 2026-11-28 反馈操作页搜索框 `.find` 聚焦时左侧出现一条白色竖线，随后通过确认问答明确了操作记录分页（真服务端分页、可选 `20`/`50` 条每页）、右键单删与 `清理记录` 物理删库+受保护隔离+确认弹窗的规则。

- **`.find` 焦点环与窄屏换行修复**：`admin.css` 全局 `:focus-visible` 权重高于 `input { outline: 0; }`，且 `.find-slot` 仅设左内边距并启用 `overflow: hidden`，把四边聚焦框裁成输入框左侧一条 32px 竖线。修复后由 `.find-slot input:focus, :focus-visible { outline: 0; }` 关掉原生内嵌轮廓，改由 `.find.open:focus-within` 绘制胶囊外环；同步在 `<= 860px / 640px` 放开 `.card-h` 换行并禁止 `.chip` 折行，避免 390px 手机端卡片标题被压成竖排。
- **真服务端分页与检索**：`GET /api/v1/operations` 由固定 `LIMIT 200` 改为接收 `limit`（默认 200，前端切 `20`/`50`）、`offset`、`filter`（`all`/`active`/`attention`/`done`）与 `q`（转义 `LIKE` 通配符并支持中文类型名匹配），返回 `{ operations, total, limit, offset, counts, summary }`，使状态统计与分页全集突破 200 条限制；前端 `finder` 增加 `220ms` 防抖且保持焦点状态（背景自动刷新在 `.find` 聚焦或右键菜单打开时不抢焦点）。
- **物理清理、7 天滚动保留与外键/活跃保护边界**：为避免破坏 Agent 多阶段执行上下文、资料库来源证据链与 Starferry 隧道记录，`ReachStore` 对非独立终态（`execution` 不在 `succeeded/failed/cancelled` 或 `delivery='uncertain'`）以及被 16 个关联表引用的操作禁止删除——列表接口附带 `protected` 字段，右键菜单直接禁用并通过 `title` 提示原因（按用户要求不渲染菜单底部的 `.ctx-note` 小字备注），`DELETE /api/v1/operations/:id` 返回 `409 operation_protected`。仅独立已结束记录允许单删或通过 `GET/POST /api/v1/operations/cleanup` 按四种范围（`failed_cancelled` / `older_7d` / `older_30d` / `done`）经实时预览计数与二次确认后事务级联清理（`operation_reconciliations`、`operation_events`、`operations`）；同时在 `reachServer` 启动时与每小时 `unref` 定时器自动执行 `ReachStore.pruneExpiredOperations(7)`（可通过 `REACH_OPERATION_RETENTION_DAYS` 调整）滚动清理 `updated_at` 早于 7 天的独立已结束记录，清理后同步反映至 `#/stats`。
- **当前验证与边界**：最终改动后 `npm run check`、`npm run build:admin`、服务端 `14/14`（含 7 天启动剪除与滚动定时器用例）、管理端 12 份 `55/55`、平台单元测试 `55/55` 共 `124/124` 全部通过；此前在本地隔离测试服务（`18931`）实测通过暗/亮主题搜索聚焦、`20/50` 分页切换、受保护行禁用、单删（`28 -> 27`）、批量清理 4 范围实时预览与执行（`27 -> 24`）、`#/stats` 同步、`#/devices` 最近操作右键菜单与 `390×844` 移动端布局。改动已通过提交 `4bbc977` 同步至 `origin/main` 与 `gitee/main` 并部署上线至 Ray（`733752`，启动时已将超 7 天记录从 9 条剪除至 7 条）与 nmrkit（`956058`，17 条保留），回环/公网 6 项前端资源 SHA-256 核对一致；真实触屏、`prefers-reduced-motion` 与移除操作右键 `.ctx-note` 后的在线交互待实机核对。

<a id="site-worker-updates-20261128"></a>

## 2026-11-28 Worker 从绑定站点更新

用户要求每台 Worker 自行向其绑定的服务器查询更新，由服务器提供下载地址。nmrkit 使用阿里云 OSS；Ray 工作台使用自身服务器提供安装包。Windows Worker + Agent 仍从 Git 指定提交构建，使用已固定的 Ed25519 公钥校验发行清单和安装包，再交给既有安装事务。站点切换、解绑和签名失败时不得把旧站点的更新当作当前站点的结果。

0.1.10 的 Worker + Agent 更新器查询 Gitee，不能自行发现新站点通道；切换时需先手动安装支持站点更新的版本。后续自动升级应核对站点、下载来源、版本、服务重启、安装事务和原配对。Desktop 载荷与其他操作系统按各自已支持的更新能力验收，不由 Windows 整包替代。

状态：两站已发布 0.1.15。RyDev 经 Ray 自动从 0.1.14 升至 0.1.15，安装事务、原配对及双端心跳均核对；此前四次失败和原因缺口保留在[现场记录](../evidence/2026-11-24-rydev-service-update.md#2026-11-29-0114-现场升级)。
