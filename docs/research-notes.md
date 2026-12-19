# 调研结论：三个开放问题和 Polymarket 接入（2026-12-16）

> 阶段编号：MVP（M1）不下单，只跳转，见第 7 节。第 0 到 5 节讲的是应用内下单（M2）和插件（M3）要用到的结论。

> 方法：查官方文档和一手资料，加上在本机做实验（macOS 26.6.2，Apple Silicon）。
> 每条结论都标了依据：**【实验】**本机实测；**【文档】**官方文档；**【报告】**开发者报告或源码；**【推断】**我的判断。

## 0. 结论

| 问题 | 结论 | 放在哪 |
|---|---|---|
| Secure Enclave 包裹私钥 | **做得到，但必须有 Apple Developer Program 的 Developer ID 签名和描述文件。** 开发构建和 CI 里用不了，所以代码里要留一个可替换的接口 | 应用内下单的第一步设计接口，默认用软件实现；第二步接入 Secure Enclave |
| 插件沙箱 | **可行，已在本机验证。** 用系统自带的 Seatbelt 沙箱（`sandbox-exec`）加一份"默认全部拒绝"的配置；不用 App Sandbox | 插件开放之前（M3） |
| 默认规则 | 见第 3 节的数值表。依据是 Polymarket 的手续费和下单规则，加上常见的仓位管理做法 | 应用内下单时 |
| Polymarket 先做 | 钱包方案是 **Deposit Wallet 加会话密钥**；需要一个 Builder 账号；很多地区在 API 层面只能平仓 | 见第 4 节 |

下面三件事都要等别人审批。MVP 改成跳转之后，第 1 件在 M1 打包时就需要；第 2、3 件可以等到应用内下单（M2）之前再办：

1. **注册 Apple Developer Program，创建 Developer ID Application 证书。** 你机器上现在只有开发用的 Apple Development 证书，没有 Developer ID。签名公证和 Secure Enclave 都需要后者。
2. **在 Polymarket 注册 Builder 账号**，拿到 builder code；准备好资料去申请 Verified（未认证的 builder 每天只有 100 次中继交易额度）。
3. **确认你和目标用户所在的地区能交易。** 从这台机器直连 Polymarket 不通，走你配置的代理可以访问，出口在香港，不受限制。

## 1. Secure Enclave 包裹私钥

### 结论

做得到，工作量大约 3 到 4 天的编码，风险全在签名和打包上。Chromium 的通行密钥就是这样做的：Developer ID 签名、不加沙箱、密钥放在 Secure Enclave 里、用"用户在场"保护。

**建议放在应用内下单的第二步。** 第一步先把接口定下来并用软件实现。Developer ID 在 M1 打包时就要拿到，因为签名和公证需要它。

### 本机实验【实验】

我没有用你的签名证书，只用临时签名（ad-hoc）测了系统在各种情况下的反应：

| 测试 | 结果 |
|---|---|
| 普通命令行程序，没有任何授权 | 失败，错误码 -34018（缺少授权）。连不涉及 Secure Enclave 的数据保护钥匙串也一样失败 |
| 打成 `.app` 包，带 App Sandbox 授权，临时签名 | 同样失败，-34018 |
| 打成 `.app` 包，带"钥匙串访问组"或"应用标识"授权，临时签名 | 启动时直接被系统杀掉。这类授权只认正规签名 |

这说明系统层面卡得很死，没有绕过的办法。

### 系统要求【文档】

- 不需要 App Sandbox。Developer ID 签名的应用可以直接用 Secure Enclave。
- 需要两个授权：`com.apple.application-identifier` 和 `com.apple.developer.team-identifier`。它们必须由描述文件授权，描述文件要嵌在辅助程序的包里。
- 描述文件由 Xcode 自动签名生成：在 Xcode 里选好团队，打开 Keychain Sharing 能力即可。开发构建可以用免费的个人团队。
- 不存在"Secure Enclave 授权"这种东西。编造出来的授权名会让程序一启动就崩溃。

### 设计【文档】【推断】

- **形态**：一个很小的 Swift 程序（`whale-se`），放在应用包里，签名服务通过标准输入输出和它通信，每行一个 JSON。以后需要再改成 XPC。
- **接口**只有五个调用：查状态、创建密钥、包裹、解包、删除。解包时会弹 Touch ID。
- **包裹方式**：Secure Enclave 里的密钥不能直接保管 secp256k1 的私钥，所以用它把"主密钥"加密一层。主密钥再用来加密钱包私钥。
- **保护级别**：MVP 用 `userPresence`（Touch ID 或登录密码），不用"仅限当前指纹"。原因有两个：没装 Touch ID 的 Mac 也能用；重新录入指纹后密钥不会作废，否则等于丢钱包。
- **防冒充**：辅助程序要检查调用它的父进程的代码签名，不是 Whale 自己就退出。
- **迁移**：先创建新密钥、包裹现有主密钥、成功解包一次之后，才删除旧的存储方式。

### 还没法确认的事【推断】

这些只能在拿到 Developer ID 之后、在真机上验证：

- 签名和公证过的应用升级后，密钥是否还在（应该还在，前提是团队和包名不变）。
- 锁屏或重启后的行为。
- 没装 Touch ID 的 Mac 上，登录密码的回退流程。
- 打包：electron-builder 默认不会给这种嵌套的辅助程序签上它自己的授权，需要自定义签名步骤。

## 2. 插件沙箱

### 结论

**用 Seatbelt（`sandbox-exec`），不用 App Sandbox。** 这条路已经在本机完整验证过，包括用 `npx` 从零启动一个官方的 MCP server 并完成握手。

### 本机实验【实验】

我写了一个探测脚本，只测试"某个操作是否被允许"，不读任何文件内容。它在三种环境里的表现：

| 操作 | 不加沙箱 | Seatbelt | App Sandbox |
|---|---|---|---|
| 打开钥匙串数据库文件 | 允许 | **拒绝** | 允许 |
| 通过系统安全框架查询钥匙串 | 能查到 | **拒绝**（连不上钥匙串服务） | 能查到 |
| 打开应用的数据文件 | 允许 | **拒绝** | 拒绝 |
| 打开家目录里的配置文件 | 允许 | **拒绝** | 拒绝 |
| 列出家目录 | 允许 | **拒绝** | 拒绝 |
| 往应用数据目录写文件 | 允许 | **拒绝** | 拒绝 |
| 往自己的目录写 | 允许 | 允许 | 允许 |
| 子进程读应用数据（是否继承沙箱） | 允许 | **拒绝** | 拒绝 |
| 连接本机的回环地址 | 允许 | **拒绝**（可以配置） | 允许 |
| 访问外网 | 允许 | 允许 | 允许 |
| 用 `npx` 冷启动 MCP server 并握手 | 成功 | **成功** | 没测（见下） |

`npx` 那一项的细节：npm 的 40MB 缓存全部写进了插件自己的目录，家目录里的 `.npm` 一个新文件都没有。前提是启动器要做三件事：把工作目录设成插件目录，把 npm 缓存目录指到插件目录，只传白名单里的环境变量。

App Sandbox 被排除的原因：

- **挡不住钥匙串。** 这是 Whale 最在意的一项，它做不到。
- 裸的可执行文件加不上沙箱，必须打成 `.app` 包。
- 读不到用户自己装的 Node（装在家目录的 `.nvm` 下），要额外开例外。

### 需要知道的风险

- **`sandbox-exec` 是非公开接口。** Apple 的文档标它为"已弃用"，开发者论坛上苹果工程师说它"从来不是给第三方用的"【报告】。
- 但它一直都在，而且 Codex CLI 和 Anthropic 给 Claude Code 做的沙箱（srt）在 macOS 上都靠它【报告】。
- 对策：把沙箱封装在一个很小的启动模块后面，接口保持简单；CI 里放一条集成测试，一旦系统不再强制执行就失败；如果将来真的不能用，按原定方案退回"只开放官方插件"。

### 设计要点【实验】【推断】

- **启动器**：Whale 的核心进程不直接启动插件的 MCP server，而是通过一个启动模块，由它调用 `sandbox-exec` 并转发标准输入输出。配置由程序生成，路径用参数传入。
- **环境变量**：白名单。Whale 自己的密钥和令牌不传给插件。
- **目录**：每个插件有独立的目录和临时目录；工作目录设成插件目录。
- **Node**：建议随应用打包一份给插件用，不要让插件执行用户自己安装的任意程序。
- **钥匙串**：配置里不放行 `com.apple.SecurityServer` 和 `com.apple.securityd.xpc`。实验证明这样 Node 的 HTTPS 仍然正常。
- **回环地址**：禁止，防止插件连接 Whale 本地的任何服务。
- **联网域名**：Seatbelt 本身不能按域名过滤，需要再配一个本地代理（srt 就是这么做的）。所以 M2 刚开始时"联网域名"仍然只是声明，按域名强制放到之后。

### 还没验证的【推断】

- 用正规签名打包后的真实应用里的表现（实验用的是临时签名）。
- 本地代理的防绕过：非 HTTP 的连接、直接写 IP、DNS 重绑定。
- 逃逸面：继承的文件描述符、`-D` 参数注入、配置的编译耗时。
- Apple 的 `container` 虚拟机方案太重（每个容器默认 1GB 内存），不考虑。

实验用的配置（去掉了个人信息）留在 `reference/seatbelt-experiment.sb`，只作参考，不是生产配置。

## 3. 默认规则

### 依据的平台事实【文档】

- **挂单不收费，吃单要收费。** 吃单手续费是"股数 × 费率 × 价格 ×（1 − 价格）"。体育（含 NBA）、金融、科技、选举类市场的费率是 0.05，在 50¢ 处约等于名义金额的 1.25%；其它多数市场是 0.01；地缘政治类免费。
- **GTD 订单**的实际到期时间比设定的早一分钟，而且到期时间至少要在 3 分钟以后。
- 支持 post-only（只挂单、不吃单）。
- 市场的最小下单量按"股"计算，每个市场有自己的最小报价单位。
- 市场由 UMA 仲裁，有 2 小时的质疑期；有争议时要 4 到 6 天。

### 建议的默认值

平台事实之外，下面的数字是我的判断【推断】，没有权威标准可以引用。它们是保守的起点，建议在应用内下单时用真实行情校准。

| 规则 | 默认值 | 理由 |
|---|---|---|
| 执行模式 | 逐笔确认 | 应用内下单的第一步只有"仅建议"和"逐笔确认"两档（M1 不下单，没有执行模式） |
| 单笔上限 | 交易钱包余额的 5% | 预测市场的仓位可能全部归零，投入的本金就是最大亏损。常见的单笔仓位建议在 1% 到 5% 之间 |
| 单个事件的上限 | 余额的 15% | 同一事件里的各个结果高度相关；仲裁有争议的风险 |
| 每日累计 | 余额的 15%，并且 AI 提出的交易每天最多 10 笔 | 防止连续误判，也防止刷单 |
| 价格合理性 | 限价和中间价的偏离不超过"2 个最小报价单位"和"中间价的 3%"中较大的那个 | 挡住离谱的限价 |
| AI 提出的订单类型 | 默认只挂单（post-only，GTD，有效期不超过 1 小时，而且不晚于事件开始）。吃单允许，但确认窗口必须显示预估手续费 | 挂单免费；GTD 避免挂单在消息出来后被吃掉 |
| 可交易的市场 | 24 小时成交量不低于 5 万美元，买卖价差不超过 5¢，上市超过 24 小时，没有"规则澄清中"的提示 | 流动性和仲裁风险 |
| 最小订单 | 不低于市场的最小股数，金额不低于 5 美元 | 避免无意义的小单 |
| 提现 | 只能提到白名单里的地址，经确认窗口和 Touch ID | 提现不可逆 |
| 返佣 | 默认附带 builder code；费率建议吃单 20 bps、挂单 10 bps；用户可以关闭 | 上限是吃单 100 bps、挂单 50 bps。手续费是用户额外付的，要公开说明 |

## 4. Polymarket 先做需要知道的事实

2026 年 Polymarket 的接入方式变了很多。下面每条我都打开官方文档核对过。

### 钱包：Deposit Wallet 加会话密钥

| 事实 | 依据 | 对 Whale 的影响 |
|---|---|---|
| 普通账户（EOA）不能直接交易。原文是"如果你的 EOA 在白名单里"【文档】。怎么进白名单没有文档；有一个未回复的 issue 报告下单被拒【报告】 | wallets-auth | 不能把 EOA 当作默认方案 |
| 从 2026 年 5 月 4 日起，默认使用 **Deposit Wallet**：由你的密钥控制的智能钱包，通过中继器部署，交易不用付 gas【文档】 | wallets-auth | 这是默认路径 |
| Deposit Wallet 的合约逻辑 Polymarket 可以远程升级（ERC-1967）。用户可以选择退出，把版本固定下来，但之后就收不到安全修复【文档】 | wallets-auth | 需要向你说明并由你决定。见下面 |
| **会话密钥**：所有者可以授权另一把密钥替自己下单。它的权限范围是 CLOB 或 Combos，**不能提现**，有效期固定 180 天，可以提前吊销【文档】 | session-keys | 正是 Whale 需要的"只能交易、不能提现"的密钥。AI 用它签名，协议层就保证拿不走资金 |
| 会话密钥只支持 Deposit Wallet【文档】 | session-keys | 老的 Gnosis Safe 钱包暂时用不了 |

**这改变了之前的判断。** 之前建议先做 Hyperliquid，理由是它的 Agent Wallet 在协议层就不能提现。现在 Polymarket 的会话密钥也有同样的性质，所以先做 Polymarket 并不牺牲安全模型。

**需要你决定：Deposit Wallet 能被 Polymarket 远程升级，算不算"托管"？** 我的建议是不算，但要如实说明。理由：只有你的密钥能下单和动资金；这是 Polymarket 所有新账户的默认方式；选择固定版本会失去安全修复，而且暂停后提现要等 48 小时。Whale 应该提供"固定版本"作为高级选项，并写明代价。

### 中继和 Builder 账号

| 事实 | 依据 | 对 Whale 的影响 |
|---|---|---|
| 部署钱包、授权、授权会话密钥都通过中继器，需要 Relayer API key 或 Builder API key【文档】 | wallets-auth、session-keys | 必须有其中一种 |
| **Builder API key 是机密。** 原文是"保管在你的服务器上，绝不要暴露或分享"；官方给第三方的方案是"远程 Builder 签名"，由服务器保管【文档】 | wallets-auth | **给用户做顺畅的开箱体验，Whale 需要一个很小的服务端。** 这推翻了"MVP 完全不需要服务器" |
| Relayer API key 由用户自己在 Polymarket 的设置里创建，只授权自己账户的操作【文档】 | wallets-auth | **自己用的阶段可以用它，保持无服务器** |
| 注册 Builder 不需要审批；未认证的每天 100 次中继交易，认证后 1 万次；认证要发邮件申请，几个工作日【文档】 | builders/tiers | 尽早申请认证 |
| builder code 是签进订单里的一个字段，不是请求头【文档】 | builders/fees、place-orders | 返佣不需要服务端 |
| 返佣上限：吃单 100 bps，挂单 50 bps；每天结算；费率每 7 天只能改一次，3 天后生效【文档】 | builders/fees | 见第 3 节 |

### 地区限制

| 事实 | 依据 | 对 Whale 的影响 |
|---|---|---|
| 在前端和 API 上都只能平仓的地区包括：美国、英国、法国、德国、意大利、新加坡、台湾、波兰、澳大利亚、巴西、阿根廷、加拿大（4 个省）、比利时、俄罗斯等【文档】 | geoblock | 这些地区的用户不能通过 Whale 开新仓 |
| 官方提供检查接口 `GET polymarket.com/api/geoblock`【文档】 | geoblock | 首次使用时检查；被限制时禁止下单 |
| 服务条款禁止用 VPN 绕过限制【文档】 | ToS | Whale 不提供任何绕过功能 |

### 协议和工具

| 事实 | 依据 | 对 Whale 的影响 |
|---|---|---|
| 抵押品是 **pUSD**，不再是 USDC.e。USDC.e 通过 CollateralOnramp 包装成 pUSD【文档】 | pusd | 充值流程多一步 |
| 从 12 月 29 日起，pUSD 的授权只接受最大额度【文档】 | changelog | 授权一步到位 |
| 订单通过 EIP-712 签名，无需 gas。授权、拆分、合并、赎回是链上交易，Deposit Wallet 走中继器【文档】 | order-lifecycle、wallets-auth | 签名服务只签订单和授权类的消息 |
| 12 月 1 日起新建的加密、金融、大宗、天气市场用"Protocol V2"，签名域的版本不同；老市场和体育类仍是 CTF【文档】 | changelog | 两套签名都要支持。先做 CTF（体育赛事在这里） |
| 官方 TypeScript SDK 是 `@polymarket/client`（MIT，持续更新，要求 Node 24 以上）。老的 `clob-client` 仓库已归档【报告】 | GitHub、npm | 核心运行时用它调接口；签名服务里的签名要自己实现，并用 SDK 的结果做对拍 |
| Protocol V2 的签名可以在 Amoy 测试网（链 ID 80002）上测【文档】 | changelog | 端到端测试有测试网可用 |
| 平台有"心跳"机制：开启后 10 秒没有心跳就自动撤掉全部订单，而且不能关闭【文档】 | manage-orders | 很适合将来的云端运行；M1 不开 |

### 只读数据接口（2026-12-19 核对）【实验】【文档】

| 事实 | 依据 | 对 Whale 的影响 |
|---|---|---|
| CLOB 的价格历史接口 `clob.polymarket.com/prices-history` 已下线，返回 410，提示迁移到 `data-api.polymarket.com/v2/prices-history`【实验】 | 实测 | 价格图表读 Data API |
| v2 价格历史用 `token_id`，返回 `data: [{timestamp, price, resolution_seconds}]`，从旧到新。不指定分桶宽度时，一周返回 1393 个点；要自己指定 `bucket_seconds`【实验】 | 实测 | 每个范围指定一个宽度，让点数在 60 个左右；超过 200 个点等距抽稀 |
| 冷门市场"过去 1 天"可能返回空数组（这段时间没有成交）【实验】 | 实测 | 界面明确提示，不画假线 |
| 持仓在 `data-api.polymarket.com/v2/positions?user=<地址>`，返回每个持仓的份额、均价、现价、市值、盈亏、是否可赎回。只读，不需要登录【文档】【实验】 | 实测 + 文档 | "持仓"视图只用这一个接口，不取任何能标识代币的字段 |
| 全零地址是协议合约地址，持仓接口对它返回 400【实验】 | 实测 | 冒烟测试用别的空地址 |

## 5. 推翻或修正了之前的哪些说法

| 之前的说法 | 现在 |
|---|---|
| 自己用阶段不需要服务器 | MVP 完全不需要；对外开放应用内下单之前，需要一个很小的服务端来保管 Builder API key |
| 先做 Hyperliquid，因为它在协议层就不能提现 | 按你的决定先做 Polymarket。它的会话密钥同样在协议层不能提现 |
| Secure Enclave 包裹是"第 0 周验证后再定" | 明确可行，放在应用内下单的第二步；前提是拿到 Developer ID |
| 沙箱化的插件宿主"做不做得出来"不知道 | 本机已验证可行，用 Seatbelt |
| Polymarket 的抵押品是 USDC，用普通账户直接交易 | 抵押品是 pUSD；默认用 Deposit Wallet；普通账户需要白名单 |
| MVP 在应用内下单 | MVP 不下单，只跳转。见第 7 节 |

## 7. MVP 改成跳转之后

你决定 MVP 先不支持下单，改成跳转到 Polymarket。下面是与此相关的核实结果。

### 跳转带不上 builder 返佣【文档】

- builder code 是挂在订单上的。官方原话是"你的应用把 builder code 加到每一笔订单上"，以及"成交量记在你的 builder 账户上，前提是你的 code 挂在这笔成交上"。
- 文档索引里没有任何页面描述通过链接归因 builder。所以用户在 polymarket.com 上自己下的单，不会算到 Whale 名下。

### 链接能带来的只有推荐计划【文档】

| 条件 | 内容 |
|---|---|
| 谁能赚 | 累计成交量达到 1 万美元的用户。没达到之前可以分享链接，但没有收益 |
| 谁算被推荐 | 点击链接后 30 天内注册的新用户 |
| 赚多少 | 直接推荐人净手续费的 10%，间接的 5%。只算注册后的前 30 天 |
| 链接从哪来 | Polymarket 页面上的分享按钮。格式没有公开文档 |
| 限制 | 不允许自我推荐；条款可以随时变更 |

所以 MVP 阶段的返佣接近于零。

### 链接格式【实验】

我用公开接口取了一个真实的赛事，然后请求了几种链接：

| 链接 | 结果 |
|---|---|
| `https://polymarket.com/event/<事件 slug>` | 200，可用 |
| `https://polymarket.com/market/<市场 slug>` | 307，自动跳到事件页 |
| `https://polymarket.com/market/<市场 slug>/<结果 slug>` | 404。我猜的格式不对，或者没有这种页面 |

事件 slug、市场 slug、各结果的名字和价格都能从公开的 Gamma 接口拿到，不需要登录。

### 对设计的影响

- **M1 不持有任何密钥**，所以钱包、签名服务、交易意图、确认窗口、规则引擎都可以不做。范围从约 7 周缩到约 2–3 周。
- **跳转链接是 M1 唯一的出口**，所以它是这个阶段最主要的安全点：链接只能由应用按市场生成，只允许 `polymarket.com`，不采用 AI 输出或网页里出现的原始链接。
- **AI 可以用 harness 默认的权限方式**，由用户逐次批准工具调用。因为 Whale 不持有密钥，而你现有的技能需要运行脚本。
- **Secure Enclave 和插件沙箱的结论不变**，只是分别用在上面的第二阶段和第三阶段。
- **Developer ID 证书在 M1 就需要**，因为签名和公证安装包要用。

## 6. 来源

**Polymarket 官方文档**（都核对过原文）：

- 钱包与认证：`https://docs.polymarket.com/trading/wallets-auth`
- 会话密钥：`https://docs.polymarket.com/trading/session-keys`
- pUSD：`https://docs.polymarket.com/concepts/pusd`
- 下单：`https://docs.polymarket.com/trading/place-orders`
- 手续费：`https://docs.polymarket.com/trading/fees`
- Builder 费用与等级：`https://docs.polymarket.com/programs/builders/fees`、`.../builders/tiers`
- 地区限制：`https://docs.polymarket.com/api-reference/geoblock`；服务条款 `https://polymarket.com/tos`
- 更新日志：`https://docs.polymarket.com/changelog/predictions`
- SDK：`https://github.com/Polymarket/ts-sdk`（npm 包 `@polymarket/client`）

**Apple 文档和开发者论坛**（由调研代理查证）：

- 钥匙串技术说明 TN3137：`https://developer.apple.com/documentation/technotes/tn3137-on-mac-keychains`
- 描述文件 TN3125：`https://developer.apple.com/documentation/technotes/tn3125-inside-code-signing-provisioning-profiles`
- 用受限授权签名守护进程：`https://developer.apple.com/documentation/xcode/signing-a-daemon-with-a-restricted-entitlement`
- 用 Secure Enclave 保护密钥：`https://developer.apple.com/documentation/security/protecting-keys-with-the-secure-enclave`
- 沙箱继承（开发者论坛）：`https://developer.apple.com/forums/thread/706390`
- `sandbox-exec` 不受支持（开发者论坛）：`https://developer.apple.com/forums/thread/777509`

**参考实现**：

- Chromium 在 macOS 上用 Secure Enclave 存通行密钥：`device/fido/mac/credential_store.mm`
- `antelle/node-secure-enclave`（给 Electron 用的 Node 模块，需要描述文件）
- Anthropic 的 srt：`https://github.com/anthropic-experimental/sandbox-runtime`
- OpenAI Codex CLI 的沙箱实现：`openai/codex` 仓库的 `codex-rs/sandboxing/src`
