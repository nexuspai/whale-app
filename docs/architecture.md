# Whale 研发架构（v0.4）

> 输入：[product-plan.md](product-plan.md)、[requirements.md](requirements.md)、[research-notes.md](research-notes.md)。
> 参考：Orca（<https://github.com/stablyai/orca>，MIT 协议）的源码，commit `6fc39c1d`。文中 Orca 的文件路径都相对它的仓库根目录。
> v0.4 按你的决定，MVP 先不下单，改成跳转到 Polymarket；应用内下单整体后移到 M2。v0.3 落实了三个开放问题的调研结论。已确认的决定和仍然开放的问题在第 12 节。

## 0. 结论

- **技术栈**：Electron + React + TypeScript 的 pnpm monorepo，和 Orca 同栈，可以直接借鉴它的代码和做法。
- **仓库数量**：现在只需要 **1 个公开 monorepo**。M3 加 1 个公开的插件目录仓库。M2 对外开放应用内下单时，monorepo 里会多一个很小的服务端。私有的部署仓库等到部署变复杂时再建。
- **MVP 不下单，只跳转**：M1 不持有任何密钥。AI 用只读行情做分析，用户点一下跳到 Polymarket，用自己的账户下单。大约 2–3 周。
- **应用内下单从 M2 起**：先是钱包、签名服务、交易意图、确认窗口、规则引擎（约 4 周），然后是 Secure Enclave、Polymarket 的第二套协议和结算、Codex（约 3 周）。插件和自动化在 M3，Hyperliquid 和 DeFi 排在 M3 之后。
- **目标架构的五个最重要的决定**（M2 起完整生效；M1 只涉及第 2 条，以及第 3 条的弱化形式）：
  1. **签名服务是唯一的权威。** 只有它持有私钥，只有它判定规则是否放行，而且它只认一个封闭的动作集合。其它所有部分（包括 AI、插件、甚至核心运行时）就算被完全攻破，也拿不到规则之外的签名。
  2. **核心运行时从第一天起就是独立进程，并且是纯 Node。** 桌面应用和将来的云端运行时用的是同一份代码。Orca 现在还在为"核心逻辑从主进程迁到后台进程"还债，Whale 不走这条路。
  3. **AI 默认在受限模式下运行。** 它只能使用 Whale 提供的工具和已启用的插件工具，默认没有 shell 和任意联网能力。
  4. **在 Polymarket 上，AI 的订单用"会话密钥"签名。** 这把密钥在协议层就不能提现，有效期 180 天，可以随时吊销。所以即使签名服务被攻破，损失也限于被乱下单，本金拿不走。
  5. **承认一条边界：独立进程不是沙箱。** Whale 的所有进程都以同一个系统用户运行。所以确认必须由主进程独立持有的窗口来完成，敏感信息必须"失败即拒绝"，第三方插件代码必须进系统沙箱（方案已在本机验证）。

## 1. 从 Orca 学到什么

Orca 是一个 4 万多个文件的 monorepo，比 Whale 最终的规模大一到两个数量级。它值得借鉴的是十几个关键做法，不是代码量本身。

### 1.1 Orca 的仓库是怎么分的

| 仓库 | 公开还是私有 | 内容 |
|---|---|---|
| `stablyai/orca` | 公开，MIT | 一个 monorepo：Electron 桌面端（`src/main`、`src/preload`、`src/renderer`）、CLI（`src/cli`）、无头 server（和桌面端同一份源码）、守护进程、`cloud/`（独立的 pnpm workspace，放中继、推送网关和线协议）、`mobile/`（Expo，独立 workspace）、`docs/site`（文档站，独立 lockfile）、`skills/`、`examples/plugins`、`native/`（Rust 和 Swift 原生模块） |
| `stablyai/orca-plugins` | 公开 | 官方插件目录，根目录是 `orca-catalog.json`，客户端用 git 读取 |
| `stablyai/orca-cloud` | 私有 | Terraform、部署配置、运维工具；固定引用公开仓库的某个 commit |
| `stablyai/orca-marketing-website` | 私有 | 官网首页 |

另外还有几个托管服务不在任何公开仓库里（connector 服务、登录服务、分享服务）。

**可借鉴的思路**：运行时代码和线协议公开，部署配置私有并且钉死公开代码的版本；插件目录是一个静态的 git 仓库，不需要服务器。

### 1.2 值得借鉴的做法

| # | 做法 | Orca 出处 | Whale 怎么用 |
|---|---|---|---|
| 1 | 一份纯 Node 的运行时，桌面端、无头 server、后台进程都包着它 | `src/main/backend/shared-runtime-construction.ts` | 核心运行时（下文叫 Core）是纯 Node 包，桌面和云端共用 |
| 2 | 桌面核心逻辑可以放到独立的后台进程里，目前靠一个开关在迁移 | `src/shared/backend/desktop-core-owner-switch.ts` | Whale 一开始就放到独立进程 |
| 3 | 调用方的权限范围由传输层打标；每个 RPC 方法的参数都有 zod schema | `src/main/runtime/rpc/callers/rpc-caller-scope.ts` | 借鉴做法，但要更严（见 1.3） |
| 4 | 只接受来自主框架的运行时调用 | `src/main/ipc/runtime-client/backend-runtime-forwarding.ts` | 照搬 |
| 5 | 用官方 agent SDK 驱动用户自己安装的 Claude Code，应用自己管理子进程 | `src/main/claude/claude-stream-json-connection.ts` | 照搬，SDK 精确锁版本 |
| 6 | 和传输相关的命令行参数归应用所有，用户自己保存的参数不能覆盖 | `src/main/claude/structured/launch/claude-structured-launch-args.ts` | 照搬 |
| 7 | 权限提示走 provider 的回调；决定先写进日志库，再回复 agent | `src/main/claude/structured/permissions/claude-structured-inbound-control.ts`、`src/main/claude/structured/journal/claude-structured-prompt-ownership.ts` | 照搬，决定写入审计日志后才回复 |
| 8 | 会话日志是唯一的事实来源，界面只是它的投影 | `src/shared/agent-session/journal/agent-session-journal-types.ts` | 照搬，用 SQLite |
| 9 | Codex 走 app-server（stdio 上的 JSON-RPC）；其它 agent 走 ACP，新增一个只需一条启动配置 | `src/main/codex/`、`src/main/acp/launch/acp-launch-registry.ts` | M1 做 Claude Code，M2 加 Codex，ACP 留到 P2 |
| 10 | MCP server 按会话注入，从不修改用户自己的配置文件 | `src/main/bots/bot-tools-claude.ts`、`src/main/plugins/contributions/plugin-mcp-server-sync.ts` | Whale 的内置工具和插件工具都这样注入 |
| 11 | 插件有执行级别阶梯和能力清单；用户同意的是一个指纹，绑定能力、执行级别和内容哈希；权限闸门是不依赖 Electron 的纯函数，未知方法一律拒绝 | `src/shared/plugins/contributions/plugin-execution-profile.ts`、`src/shared/plugins/capabilities/plugin-capability-gate.ts`、`src/shared/plugins/approval/plugin-consent-fingerprint.ts` | 借鉴它的结构，级别按 Whale 的需要重新定义（见 4.3）。有一处不照搬，见 1.3 |
| 12 | 插件发布钉在 commit 和 SHA-256 内容哈希上；自动更新前有 12 小时滞回；另有停用清单 | `src/main/plugins/artifacts/plugin-content-hash.ts`、`src/main/plugins/catalog/plugin-auto-updater.ts` | 照搬，并给目录和停用清单加签名（见 4.3） |
| 13 | 秘密存储有统一抽象，桌面端用 Electron 的 `safeStorage` | `src/shared/secure-storage/secret-store.ts`、`src/main/host/electron-secret-store.ts` | 用同类抽象。但 Whale 不提供明文或仅混淆的降级存储（Orca 把明文当作一种可识别的落盘状态，见 `src/shared/secure-storage/secret-at-rest-protection.ts`） |
| 14 | 依赖有 72 小时冷却期，并限制哪些包可以执行安装脚本 | `pnpm-workspace.yaml`（`minimumReleaseAge: 4320`、`allowBuilds`） | 照搬，钱包应用尤其需要 |
| 15 | 用 SQLite 时直接用 Node 内置的 `node:sqlite`，不引入需要编译的原生模块 | `src/main/sqlite/sync-database.ts` | 照搬 |

### 1.3 不照搬的两个做法

- **权限范围不是默认拒绝。** Orca 里，传输层没有打标的调用会被当作所有者，没声明权限的方法对已配对的调用方也放行。这是它作为本地开发工具的合理取舍。Whale 里，没有归类的方法和没有打标的调用方一律拒绝。
- **纯数据插件的更新不需要重新确认。** Orca 的同意指纹里不含纯数据内容。Whale 不能照搬：技能文本就是给 AI 的指令，内容变了就要重新确认（见 4.3）。

### 1.4 不需要照搬的部分

IDE 功能（git、浏览器、终端、worktree）、三十多个 agent 适配器、bots 和 connectors、WSL、computer-use、移动端 App，以及复杂的发布通道（hourly、adhoc）。

## 2. 总体架构

```
Renderer ──IPC──▶ Main ──转发──▶ Core ──HTTPS──▶ Polymarket（CLOB、中继器、行情），之后是其它市场
(React 界面)       │              ▲ │
                   │              │ ├──▶ Harness 子进程（Claude Code、Codex）
    Touch ID       │              │ └──▶ 插件 MCP 子进程（第三方代码，运行在 Seatbelt 沙箱里）
      │            ▼              │
      └────────▶ Signer ◀─────────┘
                唯一持有私钥

Main 把一条私有消息通道的一端交给 Core，Core 只能用它提交"签这个意图"。
Main 和 Signer 之间另有一条通道，只用来解锁、设置规则、转达本人的确认。
Main 还独立持有一个确认窗口（见 4.1），这是唯一可信的显示位置。
```

- **Renderer（界面）**：React 应用，只显示内容和收集操作。它显示的内容来自互联网和 AI，所以信任级别低。M1 里有两个视图：对话，以及"市场"（搜索 Polymarket 的市场、看价格和盘口）。两个视图里都没有链接和图片，唯一能点开浏览器的入口是 Whale 自己签发的链接卡片。
- **Main（主进程）**：只管窗口、托盘、确认窗口、Touch ID、启动和监管其它进程、转发消息。不写业务逻辑。
- **Core（核心运行时）**：纯 Node，管行情、AI 会话、交易意图、规则预检、自动化、插件、持久化、提交订单。它处理大量不可信输入，所以信任级别中等，**没有私钥**。
- **Signer（签名服务）**：独立进程，代码量很小，不联网，依赖极少。只有它持有私钥。M2 起它的主密钥由 Secure Enclave 包裹。
- **Harness（AI 进程）和插件 MCP 进程**：由 Core 启动的子进程，运行的是不可信代码。

**M1 只有 Renderer、Main、Core、Harness 四个部分。** Signer 和确认窗口从 M2 起加入，插件沙箱从 M3 起加入。下图和第 3 节描述的是 M2 之后的完整形态。

## 3. 信任边界

**M1 的信任边界简单得多**：没有私钥，唯一敏感的出口是跳转链接（见 4.4）。下面的表描述 M2 之后的完整形态。

| 进程 | 信任级别 | 能做什么 | 受什么约束 |
|---|---|---|---|
| Renderer | 低 | 以"界面"身份调用 Core 的 RPC；请求确认 | 开启 `sandbox` 和 `contextIsolation`，严格的 CSP；只能调用白名单方法；MVP 不嵌入任何网页视图；它显示的卡片不是确认的依据 |
| Main | 高，但代码很少 | 拥有确认窗口；发起 Touch ID；向 Signer 发"本人已确认" | 只有主框架发来的调用会被接受；每个 IPC 都做参数校验 |
| Core | 中 | 一切业务逻辑；向 Signer 提交预览和签名请求 | 没有私钥；对 Signer 只有两个方法可调；崩溃不影响界面 |
| Signer | 最高，最小可信范围 | 解密私钥、判定规则、生成待签数据、签名 | 不联网；只有两条私有通道；规则文件带校验码；闲置自动锁定 |
| Harness | 低 | 调用 Whale 的内置工具和已启用插件的工具 | 调用身份是"AI"；默认没有 shell；不能提现、不能签名 |
| 插件 MCP 进程 | 最低 | 向 AI 提供工具 | 没有任何通向 Whale 内部的通道（见 4.3）；必须运行在 Seatbelt 沙箱里 |

**RPC 方法按调用方放行。** 下面是 M1 实际存在的方法，清单在 `packages/contracts/src/rpc.ts` 的 `RPC_METHODS` 里，代码和这一节必须一起改：

| 方法 | 界面 | 说明 |
|---|---|---|
| `app.ping`、`app.getStatus` | ✓（主进程也调用） | 探活；报告核心版本、Claude Code 的路径与版本、是否有回合正在进行 |
| `claude.detect` | ✓ | 重新查找 Claude Code，例如用户刚安装完 |
| `chat.send`、`chat.interrupt` | ✓ | 开始一轮对话、打断它 |
| `approval.respond` | ✓ | 回答一次工具调用的审批 |
| `market.search`、`market.orderbook` | ✓ | 搜索市场、查盘口。AI 的内置工具和界面里的"市场"视图都经这两个方法读行情 |
| `market.history` | ✓ | 一段时间内的价格，每个结果一条序列，给"市场"视图里的价格图表用 |
| `positions.list` | ✓ | 被关注的钱包持有什么。不接受参数：地址来自设置项 `watchAddress`，界面无法查看读者没有选择关注的钱包 |
| `market.showLink` | ✓ | 为用户在"市场"视图里选中的市场签发一张链接卡片，并记进会话日志。返回给界面的只有卡片的编号和标题 |
| `session.current`、`session.start`、`session.list`、`session.open` | ✓ | 读取当前对话、新开一个、列出对话、切回之前的对话。有回合正在进行时，新开和切换会被拒绝 |
| `settings.get` | ✓（主进程也调用） | 读取设置 |
| `settings.update` | ✓ | 修改设置 |
| `market.link`、`market.resolveLink` | — | 只有主进程调用。它们返回链接的 URL，界面永远拿不到；主进程在打开浏览器之前用它们复核 |

M1 没有签名的对象，所以没有 `intent.*`、`wallet.*`、`rules.*`；它们从 M2 起加进这张表。AI 不经过 RPC：它通过会话里注入的三个内置工具调用核心内部的功能。没有归类的方法和没有打标的调用方一律拒绝。

### 3.1 威胁模型

**前提**：Whale 的所有进程、Harness、插件 MCP 进程都以同一个系统用户身份运行，彼此之间没有操作系统级的隔离。"独立进程"挡得住意外和误用（比如某个 bug 让 Core 读到了私钥），挡不住蓄意的同用户代码。下面的表写明了每种攻击者能被挡在哪一步，以及还挡不住什么。

| 攻击者 | 能做什么 | 什么挡住它 | 还挡不住什么 |
|---|---|---|---|
| 控制 AI 进程，或通过注入影响 AI | 调用放行给"AI"身份的工具；提出意图 | 受限模式（没有 shell）；规则引擎；确认窗口加 Touch ID；签名契约；会话密钥不能提现 | 诱导用户去确认一笔其实不划算的交易。靠确认窗口把细节列全来缓解 |
| 控制插件的 MCP 进程 | 以沙箱内的身份运行任意代码 | 运行在 Seatbelt 沙箱里：读不到用户的文件和钥匙串，连不上本机回环地址（已在本机验证）；没有宿主接口 | 联网域名在 M3 初期还只是声明，按域名强制要等本地代理做完 |
| 来自互联网、被 AI 读到的内容 | 影响 AI 的判断 | 同第一行，外加价格合理性规则 | 同第一行 |
| 控制界面（渲染进程） | 显示假内容；冒充用户发 RPC | 确认窗口由 Main 独立持有，内容来自 Signer 的预览；Touch ID | 主界面上误导性的内容。确认窗口是唯一可信的显示 |
| 以同一用户身份运行的任意代码（上面几种的后果） | 读文件；读钥匙串条目（系统可能弹一次提示）；用调试参数启动应用 | 失败即拒绝；关闭 Electron 的 `runAsNode` 等开关；子进程只拿到白名单里的环境变量；Signer 的规则文件带校验码；M2 起 Secure Enclave 包裹主密钥 | 没有系统级的保护。开放应用内下单前要完成安全审计 |

### 3.2 签名契约

Signer 只认一个封闭的动作集合。每个动作在 `contracts` 里有明确的 schema，不在这个表里的动作一律不签。新增一种动作必须同时改 `contracts` 和 Signer，并经过安全审查。

Polymarket 上有两把密钥，分工不同：

- **主密钥**：Deposit Wallet 的所有者。只签"所有者动作"，每个都要经过确认窗口和 Touch ID。
- **会话密钥**：由主密钥授权，只能下单。AI 提出的订单都由它签名。

| 市场 | 动作 | 用哪把密钥 | 谁能发起 |
|---|---|---|---|
| Polymarket | 下单（先支持 CTF 订单，M2 的第二步加上 Protocol V2 订单） | 会话密钥 | AI、手动 |
| Polymarket | 撤单 | 用会话密钥创建的 API 凭据 | 界面、AI、自动化 |
| Polymarket | 创建 API 凭据（ClobAuth 签名） | 会话密钥 | 应用自动，属于设置 |
| Polymarket | 授权、吊销会话密钥 | 主密钥 | 手动，经确认窗口 |
| Polymarket | 部署交易钱包、包装 pUSD、授权额度 | 主密钥（经中继器） | 手动，经确认窗口。属于一次性的设置 |
| Polymarket | 结算后赎回 | 主密钥（经中继器） | 手动，经确认窗口 |
| Polymarket | 提现 | 主密钥 | 只允许手动，经确认窗口，且只能提到白名单地址 |
| Polymarket | 固定合约版本（退出远程升级） | 主密钥 | 高级功能，经确认窗口 |
| 主账户 | 转账、提现 | 主密钥 | 只允许手动，经确认窗口，且只能提到白名单地址 |

具体的签名格式以第 0 周的技术验证为准（见第 11 节）。以后接入新市场时，在这个表里加一组行。

## 4. 三条关键流程

### 4.1 交易意图（M2 起，对应 SAFE-01 到 SAFE-20）

```
来源：AI 工具、自动化、手动界面
  │  intent.propose（结构化意图，zod 校验）
  ▼
Core   规范化 → 计算哈希 → 规则预检 → 落库（待确认 / 已拦截）→ 通知界面
  │
  │  逐笔确认：用户在卡片上点确认
  ▼
Main   1. 按意图 id 向 Core 取回意图
       2. 向 Signer 请求预览。Signer 自己构造出"将要签名的数据"，
          返回这份数据的哈希和一份人能读懂的完整说明
       3. 打开确认窗口，只显示这份说明
       4. 用户核对后用 Touch ID 确认
       5. Main 通知 Signer："这个哈希已由本人确认"
  ▼
Core   向 Signer 提交"签这个意图"
         Signer 依次做：
           1. 重算哈希，必须和被确认的哈希一致
           2. 这份确认只能用一次：签过就作废，并持久化记录
           3. 检查是否过期
           4. 核对动作在签名契约之内，再用自己保存的规则判一次
           5. 自己生成 nonce 等易变字段，构造待签数据并签名，只返回签名
  ◀──── 签名，或者拒绝原因
Core   提交订单 → 写审计日志和会话日志
```

设计要点：

- **规则引擎只有一个实现，跑在两处。** 它是一个纯函数包，Core 用它做预检（给界面快速反馈），Signer 用它做权威判定。这样即使 Core 被完全攻破，也拿不到规则之外的签名。
- **AI 的订单用会话密钥签名。** 这是 Polymarket 的协议规定的：会话密钥不能提现。所以就算签名服务整个被攻破，攻击者也只能乱下单，拿不走资金。主密钥只签所有者动作，每个都要经过确认窗口和 Touch ID。
- **确认只能用一次。** 没有这一条，一次 Touch ID 的确认可以被反复重签，直到意图过期。nonce 等易变字段也由 Signer 生成，Core 没有机会换一份内容来重放。
- **用户看到的和被签名的是同一份数据。** 确认窗口里的说明由 Signer 从待签数据生成，不是界面或 Core 给的。说明里要有市场问题、买的是哪个结果、价格、数量、名义金额、预估手续费、有效期，以及完整的目标地址。
- **确认窗口由 Main 独立持有。** 它加载应用自带的静态页面，不加载任何远程内容。规则变更（显示改动前后的对比）、提现（显示完整目标地址）、各种授权类动作，都走这个窗口。
- **确认信息不经过 Core。** "本人已确认"只从 Main 直达 Signer。Core 即使伪造，也伪造不出 Touch ID。
- **撤单不需要确认。** 撤单只会降低风险，所以界面、AI、自动化都可以直接撤单（SAFE-15）。
- **提现只有一条路**：用户在钱包页面发起，经确认窗口和 Touch ID，而且只能提到白名单里的地址。
- **应用内下单的第一步只有两种模式**："仅建议"和"逐笔确认"。"规则内自动执行"连同 Signer 的完整额度账本放在 M3。M2 里 Signer 的权威判定覆盖单笔限额、集中度、每日累计、价格合理性，以及市场白名单。
- **默认规则是保守的**，具体数值见 research-notes.md 第 3 节。

### 4.2 AI 会话（对应 AI-01 到 AI-06）

1. 应用检测本机安装的 Claude Code 和 Codex，由用户选择。
2. Core 启动对应的适配器。Claude Code 走官方 agent SDK，可执行文件指向用户自己的 CLI，用的是用户自己的订阅；Codex 走 `codex app-server`。
3. 会话拿到三类能力：Whale 的内置工具、已启用插件的 MCP server、技能（skill）。都是按会话注入，不改用户自己的配置文件。
4. 内置工具。M1 有三个：搜市场、查盘口、生成跳转链接。M2 起加上查余额、查持仓、提出交易意图。**没有签名，没有转账。**
5. AI 的每一次工具调用都经过 Whale 的策略，在界面里请用户批准。M1 里 Whale 不持有密钥，所以用 harness 默认的权限方式，由用户逐次批准，这样用户现有的技能可以照常运行脚本。M2 起默认切到受限模式：只有只读工具和"提出意图"自动放行，其它一律拒绝，除非用户主动打开"完整模式"。"提出意图"本身没有副作用，只是生成一张待确认的卡片，所以可以放行；但要限速，防止刷屏。
   - **已确认（2026-12-18）：权限规则和 harness 保持一致。** 会话始终以 Claude Code 的 `default` 权限模式启动。Whale 只自动放行自己的只读工具（`decidePermission`），其余一切在界面里逐次请用户批准；用户在 Claude Code 设置里写的允许规则照常生效，和直接使用 Claude Code 时一样。不使用用户配置里的自动模式。
   - **配置隔离由用户选。** 设置项 `claudeConfig` 默认为 `harness`：通过 `settingSources: ['user']` 加载用户全局的 `~/.claude` 设置（技能、hooks、MCP、允许规则）。可选 `isolated`：`settingSources: []`，不加载任何 Claude Code 设置，只用 Whale 自己的工具。项目级和本地设置始终不加载，因为工作目录是 Whale 自己的工作区。设置保存在核心数据目录的 `settings.json`，界面顶栏可切换。
   - **界面语言。** 英文和简体中文，文案在 `apps/desktop/src/renderer/src/locales/`。默认跟随系统语言：按 macOS 的语言列表的偏好顺序，取第一个 Whale 支持的语言。用户可以在顶栏固定选择，设置项是 `language`（`system`、`en`、`zh`），保存在 `settings.json`。中文字符用系统字体，不打包；日期和金额按语言格式化，价格一律用美分。
6. 会话里发生的每件事（消息、工具调用、审批、提问、状态）都写进 SQLite 的会话日志。界面只是日志的投影，所以刷新、重启之后都能恢复。可以同时保存多个对话：最近使用的那个是当前对话，用户可以新开一个或切回之前的。**有回合正在进行时不能新开或切换对话**，因为这一回合剩下的事件会记到当时恰好是"当前"的那个对话里。新开的对话会另起一个 Claude Code 会话，不接着上一个对话的上下文。

**Whale 的 AI 适配器只需要四个**：Claude Code（M1）、Codex（M2）、用户自己的 API Key（M2）、ACP 通用适配器（P2，一个适配器覆盖二十多个 agent）。

### 4.3 插件（M3 起，对应 PLG-01 到 PLG-13）

**插件系统的第一版只有两种东西：MCP server 和技能（SKILL.md）。** 不提供宿主接口，插件不能直接调用 Whale 的任何功能。插件影响交易的唯一途径，是给 AI 提供工具，再由 AI 决定是否提出意图；而意图必须走 4.1 的流程。

开放第三方插件时，要同时满足下面四条：

1. **第三方代码运行在 Seatbelt 沙箱里。** 已在本机验证可行（见 research-notes.md 第 2 节）。实现上是一个插件启动模块：生成沙箱配置、调用 `sandbox-exec`、转发标准输入输出、把工作目录和缓存目录指到插件自己的目录、只传白名单里的环境变量。沙箱不可用时，只开放官方插件。
2. **技能内容变了就要重新确认。** 技能文本就是给 AI 的指令，是注入的入口。官方签名的插件可以自动更新。
3. **账户数据要门控。** 只要会话里加载了第三方插件工具，AI 就可能把账户数据当作参数传给它们。所以在这种会话里，每次读取账户数据都要用户确认；默认使用不带第三方工具的"干净会话"。
4. **目录和停用清单要有签名。** Orca 的目录靠仓库地址和内容哈希保证完整性。Whale 再加一层：目录索引和停用清单用离线私钥签名，应用里内置公钥。

**清单（manifest）**采用 Claude Code 插件格式的扩展（已确认）：

- 基础部分沿用 Claude Code 插件的约定（`.claude-plugin/plugin.json`、`.mcp.json`、`skills/` 目录），这样现有的 Claude Code 技能和 MCP server 不改就能在 Whale 里用。
- 另加一个 `whale-plugin.json`，声明执行级别、能力清单、`engines.whale`。

**执行级别阶梯**（从低到高）：

| 级别 | 内容 | 阶段 |
|---|---|---|
| `data` | 只有技能和提示文本 | M3 |
| `mcp` | 声明 MCP server | M3 |
| `host` | 可以调用 Whale 的宿主接口（按能力授权） | M3 之后 |

**安装和更新**借鉴 Orca 的做法：目录是 git 仓库，每个版本钉在 commit 和内容哈希上；安装时校验；用户同意的是一个绑定"能力、执行级别、内容哈希"的指纹；权限变大的更新要重新确认；新版本上架满 12 小时才会自动更新；网站上有静态的停用清单。

### 4.4 MVP：跳转到 Polymarket（对应 LNK-01、LNK-02）

**M1 不持有任何密钥，也不下单。** 流程是：

```
用户提问
  │
  ▼
AI 用只读工具查行情和盘口，调用技能做分析
  │
  ▼
结论卡片：观点、依据、风险，以及一个"去 Polymarket"按钮
  │  用户点击
  ▼
系统默认浏览器打开这个事件的页面
  │
  ▼
用户在 Polymarket 上用自己的账户下单
```

设计要点：

- **链接只能由应用生成。** Core 按 Polymarket 返回的事件 slug 拼出 `https://polymarket.com/event/<slug>`（注意是事件的 slug，不是市场的 slug；`/market/<市场 slug>` 会自动跳到事件页，但 Whale 不用它）。界面点击时只传链接的编号，主进程向 Core 要回链接对象、重新生成 URL、再校验一次才交给浏览器。AI 输出或网页里出现的原始链接一律不用，可点击的链接只允许 `polymarket.com` 这一个域名。跳转是 M1 唯一的出口，钓鱼链接是这个阶段最主要的风险。
- **已验证的链接格式**：事件页返回 200；`/market/<slug>` 会自动跳到事件页。"直达某个结果"的格式还没找到，所以 M1 只跳到事件页，由用户在 Polymarket 上选结果。
- **在系统默认浏览器里打开**，不在应用里嵌入网页视图。用户在 Polymarket 上用的是自己已有的登录状态和钱包。
- **行情数据来自公开接口**，不需要登录，也不需要任何密钥。
- **AI 用 harness 默认的权限方式**，由用户在界面里逐次批准工具调用。M1 里 Whale 不持有密钥，而用户现有的技能需要运行脚本。
- **返佣在 M1 阶段几乎没有。** builder code 是挂在订单上的，跳转带不上；推荐计划只对通过链接注册的新用户有效，而且有门槛。见 research-notes.md 第 7 节。
- 可选：用户可以填入自己的 Polymarket 钱包地址，Whale 只读地显示持仓（LNK-05）。

## 5. 代码结构

```
whale/
├─ apps/
│  ├─ desktop/          Electron 壳：main、preload、renderer
│  │  ├─ confirm/         确认窗口：独立的页面和 preload，只显示 Signer 给出的说明（M2）
│  │  ├─ plugin-host/     插件启动器：生成沙箱配置，调用 sandbox-exec，转发输入输出（M3）
│  │  └─ whale-se/        Secure Enclave 辅助程序，Swift 写，单独打包和签名（M2）
│  ├─ cli/              `whale` 命令行（P1）
│  └─ web/              官网和文档（Next.js + fumadocs）
├─ packages/
│  ├─ contracts/        所有端共享的 schema：RPC；交易意图、签名契约、规则从 M2 起；插件清单从 M3 起
│  ├─ rule-engine/      纯函数规则引擎，Core 和 Signer 共用（M2）
│  ├─ wallet-core/      纯函数：密钥派生、地址、待签数据的构造和说明文本（M2）
│  ├─ signer/           签名服务：独立进程，不联网，依赖极少（M2）
│  │  └─ keywrap/         主密钥的包裹接口：软件实现（开发和 CI）、Secure Enclave 实现（M2）
│  └─ core/             运行时：纯 Node，桌面和云端共用
│     ├─ rpc/             调度、调用方范围、传输
│     ├─ agent/           会话、适配器、会话日志、工具策略
│     ├─ intents/         意图生命周期
│     ├─ markets/         市场适配器（polymarket，之后是 hyperliquid）
│     ├─ automation/      触发器、定时
│     ├─ plugins/         目录、安装、同意、注入
│     ├─ persistence/     SQLite
│     ├─ audit/           审计日志
│     └─ signer-client/   唯一和 Signer 通信的代码
├─ plugins/             官方插件源码
├─ cloud/               服务端（M2 对外开放应用内下单时：保管 Builder API key 的小服务；M4 起加云端运行时）
└─ docs/
```

**为什么是这样分**：包的边界对应进程边界和依赖方向，不按功能拆。

- `signer` 只依赖 `contracts`、`rule-engine`、`wallet-core`。它不依赖 `core`，也不碰网络。
- `rule-engine` 和 `wallet-core` 是纯函数，没有 I/O，可以高强度测试。
- 碰网络的代码（`core/markets`）和碰私钥的代码（`wallet-core`、`signer`）是分开的。
- `core` 不依赖 Electron，所以可以脱离界面测试，也可以直接搬到云端运行。

**签名服务的接口**很小：查状态、解锁、锁定、设置规则（仅 Main）、预览、转达确认（仅 Main）、签名（仅 Core）、紧急停止。

**钱包里的三样东西**：

- 主密钥：Deposit Wallet 的所有者，也是 Whale 主账户的密钥。
- 会话密钥：Signer 生成并保管，只用来签订单和创建 API 凭据。
- Polymarket 的 API 凭据：由会话密钥派生，Core 用它调交易接口。它只能下单和撤单。

**市场适配器的统一接口**：支持哪些功能、查行情和盘口、查余额和持仓、提交已签名的订单、撤单、订阅事件。M1 直接读 Polymarket 公开的 Gamma 和 CLOB 接口（只读、GET、带超时和大小上限），因为官方 SDK `@polymarket/client` 会带进签名相关的依赖，而 M1 不签名。M2 需要签名和下单时再引入它；签名在 `wallet-core` 里自己实现，并用 SDK 的结果对拍。新增一个市场只需要实现这个接口，不动 AI 层和规则引擎（MKT-03）。

**本地数据**都在 Core 的一个 SQLite 文件里：会话日志、意图、审计日志（只增不改）、自动化的状态、插件锁文件、行情缓存。**私钥永远不进 SQLite**，它由 Signer 加密后存进 macOS Keychain，加密它的主密钥从 M2 的第二步起由 Secure Enclave 包裹。

## 6. 关键设计决策

| # | 决定 | 理由 | 代价或替代方案 |
|---|---|---|---|
| 6.1 | **用 Electron，不用 Tauri** | agent SDK、MCP SDK、Orca 的代码都是 Node 生态；Electron 的 `safeStorage`、`utilityProcess` 正好用得上 | 安装包 100MB 以上。Tauri 包更小，但后端要换成 Rust，Orca 的东西基本没法借鉴 |
| 6.2 | **全栈 TypeScript，云端服务也是**（已确认） | 一个语言；界面、Core、云端共用同一份 zod 契约 | Secure Enclave 辅助程序是唯一的例外，它只能用 Swift |
| 6.3 | **Core 从第一天就是独立进程** | UI 卡顿和崩溃不影响交易逻辑；同一份代码能在云端跑 | 多一层消息通道的样板代码 |
| 6.4 | **Signer 是规则的权威**（已确认） | 这是"AI 碰不到你的钱"这条底线的落地方式 | M2 先做单笔规则和一个简单的当日累计额；完整的额度账本随自动模式在 M3 加入 |
| 6.5 | **会话日志是事实来源** | 崩溃可恢复；审计有依据 | 比把状态放在界面里复杂一些 |
| 6.6 | **MVP 的插件没有宿主接口** | 任意代码的通道越少越安全 | 插件拿不到用户数据，要靠 AI 转一手（所以有 4.3 的第三条） |
| 6.7 | **M1 没有服务器，也不需要服务器** | M1 只读公开行情、生成跳转链接；更新源是静态文件 | M2 对外开放应用内下单之前，需要一个很小的服务端（见 6.17） |
| 6.8 | **应用内下单之后，AI 默认受限模式**（M2 起） | 交易场景里，shell 和任意联网是被注入攻击的主要入口 | M1 用 harness 默认的权限方式，因为 Whale 不持有密钥。受限模式下的能力不如在 IDE 里用的 Claude Code 全面；用户可以主动打开完整模式 |
| 6.9 | **签名服务用 Electron 的 utilityProcess（M2 起），并且做四件加固的事** | 独立进程挡不住同一用户下的蓄意代码，所以：(a) 失败即拒绝，钥匙串不可用就不存私钥；(b) 关闭 Electron 的 `runAsNode`、`nodeOptions`、`nodeCliInspect` 开关，并校验应用包的完整性；(c) 子进程只拿到白名单里的环境变量；(d) Signer 的规则文件带校验码，密钥存在钥匙串里 | 这些都是代码层面的约束。系统级的保护见 6.10 和 6.15 |
| 6.10 | **M2 用 Secure Enclave 包裹主密钥**（调研后确认可行） | 同一用户下的其它进程拿不到主密钥，也伪造不了解锁。Chromium 的通行密钥就是这么做的 | 必须有 Developer ID 签名和描述文件；开发构建和 CI 用不了，所以要留一个软件实现的接口。细节见 research-notes.md 第 1 节 |
| 6.11 | **应用代码用 AGPL-3.0；契约、插件 SDK 和示例用 Apache-2.0**（已确认） | AGPL 防止别人拿去做闭源的商用版本或托管服务，也给你保留以后调整授权的余地。插件作者不该被 AGPL 约束，所以契约和 SDK 用宽松协议 | AGPL 对"组合作品"的要求更严：agent SDK 这类非开源依赖要保持独立，不并进同一个包。发布前确认 agent SDK 的再分发条款 |
| 6.12 | **官网和文档放在 monorepo 的 `apps/web` 里**（已确认） | 少维护一个仓库，star 集中 | 仓库变大。拆分的时机见第 8 节 |
| 6.13 | **M1 是链接版，应用内下单从 M2 起**（你定的） | 先用最小的范围验证"AI 分析"有没有价值，再投入钱包和签名这一整套 | M1 阶段几乎没有返佣 |
| 6.14 | **默认规则是保守的** | 用户不改设置时也应该是安全的 | 数值见 research-notes.md 第 3 节，是判断值，要在 M2 用真实行情校准 |
| 6.15 | **插件沙箱用 Seatbelt，不用 App Sandbox**（M3 起；调研后在本机验证） | Seatbelt 挡得住文件读取、钥匙串服务和本机回环连接，`npx` 启动的 MCP server 也能正常运行。App Sandbox 挡不住钥匙串 | `sandbox-exec` 是 Apple 不支持的私有接口。对策见 research-notes.md 第 2 节 |
| 6.16 | **Polymarket 上用 Deposit Wallet 加会话密钥**（M2 起） | 普通账户需要白名单才能交易，不可靠。会话密钥在协议层就不能提现，正好是"AI 只能交易"的落地方式 | Deposit Wallet 的合约逻辑可以被 Polymarket 远程升级。要如实说明，并提供"固定版本"的高级选项。见第 12 节 |
| 6.17 | **对外开放应用内下单之前，加一个很小的服务端来保管 Builder API key** | Polymarket 明确要求 Builder API key 只能放在服务器上。有了它，用户不需要手动创建 Relayer API key | 推翻了"MVP 完全不需要服务器"。代码放进 monorepo 的 `cloud/`，公开 |
| 6.18 | **遵守 Polymarket 的地区限制，不提供任何绕过** | 服务条款禁止用 VPN 绕过；很多地区在接口层面只能平仓 | 目标市场比想象的小。首次使用时调用官方的检查接口 |

**分阶段**：

| 阶段 | 内容 | 大约用时 |
|---|---|---|
| **M1 链接版 MVP** | 不持有密钥，不下单：Electron 壳和 Core、Claude Code、Polymarket 只读行情、AI 对话和分析、跳转链接、工具调用审批、签名公证的安装包 | 约 2–3 周 |
| **M2 应用内下单，第一步** | 钱包、签名服务（含 6.9 的加固）、Deposit Wallet 和会话密钥、Polymarket 的 CTF 订单、交易意图、确认窗口、规则引擎（仅建议、逐笔确认）、急停、最小的手动安全网 | 约 4 周 |
| **M2 应用内下单，第二步** | Secure Enclave 辅助程序、Polymarket 的 Protocol V2 订单和结算赎回、Codex | 约 3 周 |
| **M3 插件和自动化** | 插件规范和沙箱、插件市场、规则内自动执行、自动化和提醒、可选的 Hyperliquid | 另行估算 |
| **M4 云端** | 见第 9 节 | |

## 7. 技术选型

| 层 | 选择 | 说明 |
|---|---|---|
| 语言 | TypeScript；Secure Enclave 辅助程序用 Swift | Orca 已经在用 TypeScript 7 |
| 运行时 | Node 24、pnpm | 用 `node:sqlite`，不需要编译原生模块。Polymarket 的官方 SDK 也要求 Node 24 |
| 桌面 | Electron（当前稳定版）、electron-vite、electron-builder、electron-updater | Orca 目前在 Electron 45 |
| 界面 | React 19、react-markdown、原生 CSS（oklch 色彩变量，跟随系统浅色/深色）、i18next | M1 的界面很小，也不引入组件库：少一层供应链，样式完全可见。之后界面变复杂时再评估 Tailwind 和组件库 |
| 校验 | zod | 所有契约和 RPC 参数 |
| AI 接入 | `@anthropic-ai/claude-agent-sdk`（精确锁版本）、`codex app-server`、`@modelcontextprotocol/sdk` | Orca 把 SDK 精确锁在 `0.3.346` |
| Polymarket | M1 直接读公开接口：Gamma（搜索和市场）、CLOB（盘口）、Data API（价格历史、持仓）。官方 SDK `@polymarket/client`（MIT）到应用内下单时再引入 | 行情适配器只在一个目录里（`packages/core/src/markets/polymarket`），测试全部用录制的响应；官方 SDK 会带进签名相关的依赖，M1 不需要 |
| 密码学 | `@noble/curves`、`@noble/hashes`、`@scure/bip39`；EIP-712 的哈希自己实现 | 都经过审计、体积小，适合放进签名服务 |
| 链上交互 | viem（EVM） | 只在 Core 里用，不进签名服务 |
| 存储 | SQLite（`node:sqlite`）、Keychain（`safeStorage`）、Secure Enclave（M2） | |
| 插件沙箱 | `sandbox-exec`（Seatbelt） | 见 6.15 |
| 测试 | vitest、fast-check、Playwright | |
| 检查 | oxlint、oxfmt、tsc | 和 Orca 一致 |
| 网页 | Next.js、fumadocs | 官网和文档，静态托管 |
| 小服务端（M2） | 待定 | 可以是一个 Cloudflare Worker |
| 云端运行时（M4） | 待定 | 见第 9 节 |

## 8. 仓库划分

**回答"要建几个仓库"：**

| 仓库 | 公开还是私有 | 放什么 | 什么时候建 |
|---|---|---|---|
| `whale` | 公开 | **一个 monorepo**：桌面应用、Core、Signer、CLI、官方插件源码、官网和文档、测试。M2 对外开放应用内下单时加上保管 Builder API key 的小服务端，M4 起加上云端运行时的代码 | 现在 |
| `whale-plugins` | 公开 | 插件目录：一份静态的目录索引，加上每个版本的元数据。插件源码可以放在这个仓库里，也可以放在作者自己的仓库 | M3 |
| `whale-deploy` | 私有 | Terraform、部署配置、密钥引用、运维脚本。它固定引用 `whale` 仓库的某个 commit | 部署变复杂时（M4 前后）。M2 的小服务端可以先手动部署，密钥放在托管平台的后台 |
| `whale-web`（可选） | 公开 | 官网和文档，从 monorepo 里拆出来 | 有非研发同学参与，或者发布权限需要分开的时候 |

**稳态是 2 个公开仓库加 1 个私有仓库**。官网先留在 monorepo 里（已确认），以后视情况拆成第 4 个。

几条原则：

- **应用和服务的运行时代码不拆仓库。** 它们共用 `core` 和 `contracts`，一次契约修改必须能在同一个 PR 里改完。Orca 的做法也是公开仓库放运行时，私有仓库只放部署。
- **公开代码和部署配置拆开。** 部署配置含密钥引用和环境信息，必须私有。公开的 CI 在没有云凭证的情况下也能构建和测试服务端代码。
- **Core、Signer、契约不拆仓库。** 它们总是一起变，跨仓库最容易出问题的恰恰是安全边界上的契约。用包边界和 CI 来约束，比拆仓库有效。
- **官网一开始放在 monorepo 的 `apps/web` 里。** 这样只有一个仓库要维护，star 也集中。拆分的时机是：改文档的人不该拿到应用代码的写权限，或者仓库大到改文档的人不想克隆。在这之前，用按路径触发的 CI 保证改文档不会触发钱包应用的构建。
- **签名密钥不进任何仓库。** 插件目录的签名私钥离线保管；Builder API key 只存在于服务端的密钥存储里。

## 9. 云端架构预案

**M2：一个很小的服务端。** Polymarket 要求 Builder API key 只能放在服务器上，所以对外开放之前要加一个服务，替应用给中继请求签名。它只做这一件事，加上限流。

**M4：云端增值服务。**

| 服务 | 职责 | 要点 |
|---|---|---|
| API | 账号、订阅和支付、设备配对 | TypeScript，和 Core 共用契约 |
| Runner | 每个用户一个隔离的运行环境，跑的就是 `core` | **非托管**：只持有会话密钥，它在协议层就不能提现，180 天到期，随时可吊销 |
| Push | 手机推送（APNs、FCM） | |
| Confirm | 手机上查看并确认意图的网页 | 用 WebAuthn（手机上的面容或指纹）作为本人证明 |
| Sync | 多设备同步配置、规则、插件、对话 | 端到端加密，服务器无法解密 |

会话密钥正好适合云端运行时：它只能下单，所以把它交给云端，风险是有边界的。

可以借鉴 Orca 的 `cloud/`：手机和桌面各自向中继发起出站连接，中继只转发密文帧；配对用一次性票据换成每个设备自己的令牌；桌面持有一个长期密钥，用它向推送网关证明身份。Orca 的线协议契约在 `cloud/packages/` 下，是 MIT 协议。

## 10. 工程实践

**测试**

| 层 | 工具 | 重点 |
|---|---|---|
| 纯函数 | vitest | 规则引擎用表驱动测试；哈希和规范化用 fast-check 做性质测试；EIP-712 签名用官方测试向量，并和 Polymarket 官方 SDK 的结果对拍 |
| 进程集成 | vitest | 启动真实的 Core 和 Signer 进程，证明四条安全不变量（见下） |
| 沙箱 | vitest | 在真实的 `sandbox-exec` 里启动一个假插件，断言它读不到指定文件、连不上钥匙串服务和回环地址。这条测试失败时，构建必须失败 |
| 端到端 | 无窗口的冒烟测试（`pnpm --filter @whale/desktop smoke`），之后换成 Playwright | M1 只留一条关键路径：启动真实的应用和核心，搜索、生成链接、校验、界面挂载。M2 起加上从提出意图到在测试网（Amoy）上签名成交 |

M1 必须由测试直接证明的一条：应用只打开由自己生成、指向 `polymarket.com` 的链接。

M2 起必须由测试直接证明的四条不变量（对应 requirements 第 5 节）：

1. 除了 Signer，任何进程都读不到私钥。
2. 任何交易都只能走"意图、规则、确认、签名"这一条路。测试要覆盖各种绕过尝试。
3. 插件默认没有权限，授出的权限可以撤销。
4. Signer 只签签名契约里的动作，每份确认只能用一次。

不设整体覆盖率的数字，但 `rule-engine`、`wallet-core`、`signer` 这三个包要求接近 100% 的分支覆盖。测试要用真实代码、尽量少 mock。

CI 的机器上没有 Touch ID，也没有 Developer ID，所以主密钥的包裹接口要有两个实现：软件实现给开发和 CI 用，Secure Enclave 实现给正式构建用。真机上的行为靠一条手动检查清单。

**CI**（GitHub Actions）

- PR：类型检查、lint 和格式、单元测试、进程集成测试、沙箱测试。按路径触发，改文档不触发应用构建。
- 发布：打 tag 之后构建、签名、公证、发到 GitHub Releases。自动更新直接用 GitHub Releases 作为更新源。
- 签名和公证从第 1 周就开始跑。开发者账号的审批和 CI 凭证的配置都可能拖时间，不要留到最后。
- 供应链：依赖只接受精确版本或 lockfile；新发布的包等满 72 小时再允许引入；限制可以执行安装脚本的包；签名服务的依赖单独审核。

**发布**：先做 Apple Silicon，签名并公证，官网直接下载，不上 Mac App Store。渠道只分稳定版和测试版。

## 11. 技术验证

### M1 开工前要验证的

1. **链接和归因**：确认事件页链接 `https://polymarket.com/event/<slug>` 对各类市场都可用；在 Polymarket 页面点一次分享按钮，看推荐链接的格式；问一下有没有"直达某个结果"的链接格式。
2. **Claude Code**：✅ 已在本机验证（CLI 2.1.347，SDK 精确锁在 0.3.346）：流式输出、按会话注入的内置工具、链接卡片。还没验证：审批卡片在真实会话里的表现，以及 `settingSources` 各取值下加载了用户哪些全局配置。
3. **只读行情**：✅ 搜索、按条件 id 查市场、盘口都已在冒烟测试里跑通。还没验证：频率限制；各类市场（加密、政治、多结果）的事件页链接是否都可用。
4. **登录态和配置隔离**：怎样既用上用户已有的订阅登录和已有技能，又不让会话之间互相干扰。参考 Orca 的 `src/main/claude/structured/launch/claude-config-dir-pin.ts` 和 `src/main/claude-accounts/`。
5. **打包**：签名和公证一个 Electron 应用。需要先注册 Apple Developer Program，拿到 Developer ID 证书。

### 应用内下单（M2）开工前要验证的

6. **Polymarket 的 Builder 账号**：注册，拿到 builder code，提交 Verified 申请。确认 Builder API key 和 Relayer API key 各自怎么用。
7. **Polymarket 的完整钱包流程**：用官方 SDK 走一遍"创建密钥、部署 Deposit Wallet、充值并包装成 pUSD、授权、授权会话密钥、用会话密钥下单、撤单、吊销会话密钥"。记下每一步签名的内容，这就是签名契约的依据。
8. **Polymarket 的下单**：各订单类型、从市场数据里读手续费、结算后的赎回。确认体育赛事市场用的是哪一套协议。
9. **地区资格**：从你和目标用户所在的网络调用 `GET polymarket.com/api/geoblock`。
10. **签名服务**：utilityProcess 加 `safeStorage` 加 Touch ID。确认 Electron 的 Touch ID 接口够用，以及 6.9 的四项加固都能做到。
11. **Secure Enclave 辅助程序**：拿到 Developer ID 之后的第一件事，在真机上创建密钥、包裹、解包一次。
12. **Codex**：跑通 `codex app-server` 的握手、开线程、发回合、审批请求。

插件沙箱和 `npx` 的兼容性已经验证过，不用再排期。

## 12. 风险、已确认的决定和开放问题

**风险**

| 风险 | 应对 |
|---|---|
| 同一用户下没有操作系统级隔离 | 6.9 的加固、6.10 的 Secure Enclave 包裹、6.15 的插件沙箱；公开发布前做安全审计 |
| 用户被诱导确认了一笔不划算的交易 | 确认窗口把细节列全（含市场问题和买的是哪个结果）；价格合理性规则；默认规则保守 |
| Deposit Wallet 可以被 Polymarket 远程升级 | 如实说明；提供"固定版本"的高级选项并写明代价 |
| Polymarket 的规则变化很快（2026 年改了抵押品、钱包、签名协议、builder code） | 市场适配器隔离；每个适配器有一组契约测试；更新日志列入例行检查 |
| 地区限制缩小了目标市场 | 首次使用时检查；不提供绕过；其它市场排在后面 |
| Builder 的中继额度不够 | 尽早申请 Verified；自用阶段用用户自己的 Relayer API key |
| `sandbox-exec` 是不受支持的接口 | 封装在小模块后面；CI 里有沙箱测试；不可用时退回"只开放官方插件" |
| 提示词注入无法完全防住 | 不指望 AI 自觉；靠受限模式、规则引擎、确认窗口三道防线 |
| M1 阶段几乎没有返佣 | 把 M1 当作验证产品价值的一步；返佣从 M2 的应用内下单开始 |
| 跳转链接被换成钓鱼链接 | 链接只能由应用生成，只允许 `polymarket.com`；有测试 |
| 一个人做，范围容易失控 | M1 只做只读分析和跳转；严格按 requirements 第 7 节的范围 |

**已确认的决定**（2026-12-16）

| 决定 | 结论 | 落在哪 |
|---|---|---|
| 技术栈 | 全栈 TypeScript，云端服务也是 | 6.2、第 7 节 |
| 先做哪个市场 | 先做 Polymarket，先做预测市场。其它产品之后再加 | 6.13、第 7 节 |
| MVP 的范围 | 先不下单，改成跳转到 Polymarket（你定的） | 4.4、6.13 |
| 插件格式 | Claude Code 插件格式的扩展，另加 `whale-plugin.json` | 4.3 |
| 签名服务 | 作为规则的权威，有自己的额度账本 | 6.4、4.1 |
| 官网和文档 | 先放在 monorepo | 6.12、第 8 节 |
| 开源协议 | 应用代码 AGPL-3.0；契约、插件 SDK 和示例 Apache-2.0 | 6.11 |
| Secure Enclave | 可行，放在 M2 的第二步 | 6.10 |
| 插件沙箱 | 用 Seatbelt，本机已验证 | 6.15 |
| MVP 的范围 | 见 requirements 第 8 节 | requirements |

开源协议是替你选的。在你拥有全部版权的时候可以随时改；等外部贡献进来之后再改，就需要贡献者同意。

**仍然开放的问题**

- **Deposit Wallet 算不算"托管"？** 我的建议是不算，但要如实说明（见 6.16）。这需要你确认。
- **推荐链接的格式。** 在 Polymarket 页面点一次分享按钮就能看到。它决定 M1 能不能带归因。
- **"直达某个结果"的链接格式。** 找到的话，M1 的体验会好很多。
- **返佣费率**（M2 起）。建议吃单 20 bps、挂单 10 bps，上限是 100 和 50 bps。
- **默认规则的具体数值。** 见 research-notes.md 第 3 节，是判断值。
- **目标用户在哪些地区。** 这决定 Polymarket 能覆盖多少人。
- 正式品牌名。
