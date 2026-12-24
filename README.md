# dsh-checkin-all

[![npm](https://img.shields.io/npm/v/dsh-checkin-all?style=flat-square&logo=npm&color=cb3837)](https://www.npmjs.com/package/dsh-checkin-all)
[![npm downloads](https://img.shields.io/npm/dm/dsh-checkin-all?style=flat-square&color=blue)](https://www.npmjs.com/package/dsh-checkin-all)
[![license](https://img.shields.io/npm/l/dsh-checkin-all?style=flat-square&color=green)](./LICENSE)
[![node](https://img.shields.io/node/v/dsh-checkin-all?style=flat-square&logo=node.js)](https://nodejs.org)
[![dsh](https://img.shields.io/badge/dsh-%E2%89%A50.2.0-4B32C3?style=flat-square)](https://github.com/deepseek-ai/dsh)
[![tests](https://img.shields.io/badge/tests-351%20passing-brightgreen?style=flat-square)](./test)
[![services](https://img.shields.io/badge/%E5%86%85%E7%BD%AE%E6%9C%8D%E5%8A%A1-15-2f6bff?style=flat-square)](#支持的服务)

**签到 / 自动签到 / 每日签到 / 打卡 / 领积分 / 多账号 / DIY 自定义签到 / Epic 免费游戏 / 每周喜加一 / DeepSeek Harness 插件**

每天自动给 **MiniMax Code**、**WPS 灵犀**、**百度 DuMate（搭子）**、**AStudio（星火）**、**Qoder**、**Trae**、**豆包**、**华为 CodeArts**、**腾讯 WorkBuddy**（国内版 / 国际版）、**商汤小浣熊**、**天翼 AI（TeleAgent）**、**OfficeAce（华为云）**、**有道 LobsterAI** 签到领积分；顺带盯着 **Epic 每周免费游戏**——本周送哪几款、你领了没，到点提醒，多账号各领各的。

**没在列表里的服务，可以自己 DIY 签到**——面板点「＋ 添加签到服务」，让 DSH 的 AI 帮你查接口，或直接贴一份 JSON，导入就变成新卡片。

**每个服务都支持多账号**：同一个服务配多个号（本机 App 登着的那个 + 你添加的），逐个签、**逐个记账**，一个失败不影响其他，也只重试失败的那个。多个入口同时签（定时器、面板、AI、终端命令）也不会互相覆盖。

装进 [DeepSeek Harness](https://github.com/deepseek-ai/dsh)（dsh）之后，它会用本机 App 已经存好的登录凭据，每天到点调一次官方签到接口，签完记账，面板挂在 DSH 左侧栏「自动签到」（整页打开）。

> 你不用记着签，也不用把账号密码交给任何东西——凭据本来就是 App 自己存的（MiniMax Code 在 `~/.minimax/auth/`，灵犀和搭子在各自的 Cookies 里）。

> **为什么要自动签**：灵犀的连续签到断一天就归零（回退到第 1 天）。手动记着签太容易忘，这个插件就是替你记住的那一下。

## 四个重点能力

### 1. 内置 15 个服务，开箱即用

各服务的登录方式见下方「支持的服务」。Windows 和 Linux 上使用 [Qoder](#qoder) 需要个人访问令牌（PAT）。

面板上每个服务都配了官方图标（打包在 `web/icons/` 里，离线可用），卡片和详情页标题左边一眼能认出来；自定义服务没有图标时用品牌色首字母徽章兜底。

### 2. 没有的服务？自己 DIY 一个

内置之外还有一堆能签到的站点。面板底部有 **「＋ 添加签到服务」**，两条路：

**让 DSH 的 AI 帮你做**（推荐）

```
点「＋ 添加签到服务」→ 复制提示词 → 粘到 DSH 对话
→ 告诉 AI 是哪个 App / 网站、本机哪里登录着
→ AI 帮你查接口，给一段 JSON
→ 回来「粘贴定义」贴进去 → 立刻多一张卡片
```

**自己写定义**（知道接口长什么样的话）

一份 JSON 描述接口就行，不用改代码：

```json
{
  "id": "kuaKe",
  "name": "夸克网盘",
  "short": "夸克",
  "color": "#0ea5e9",
  "unit": "积分",
  "checkin": { "method": "POST", "url": "https://example.com/api/checkin",
               "headers": { "cookie": "{{cookie}}" } },
  "status":  { "url": "https://example.com/api/status",
               "claimedPath": "data.checked_in_today",
               "pointsPath": "data.today_points" },
  "successPath": "code",
  "successValue": 0
}
```

导入后它和内置服务**完全一样**：参与自动签到、有卡片、能记账、支持多账号。

> 限制：只覆盖「一个 HTTP 请求 + 一个状态查询」这种形态。需要签名（如华为云 HMAC）或多步流程的服务，还是得写代码。

### 3. 每个服务支持多账号

同一个服务可以配多个账号，签到时会逐个签、分别汇报。

```
面板「账号」卡片 → 填凭据 → 添加账号（可加备注名区分主号 / 小号）
```

命令行也行：

```bash
node bin/dsh-checkin-all.js set lingxi "<sid>" --name 主号
node bin/dsh-checkin-all.js set lingxi "<sid>" --name 小号
```

汇总规则：任一账号签上就算成功，积分累加，连续天数取最大值；单个账号失败不影响其他账号，消息里会点名是哪个失败。
**每个账号的结果单独记**：有账号没签上，定时器会在退避后再签一次（只要还有账号没签上就不算「今天签完了」）。

> **本地脚本服务（`kind: "script"`）的账号只提供 ID / 名字**：脚本账号不接受账号级 `env` / `args`（通用账号接口能被任意写入，允许注入环境变量等于任意代码执行）。需要按账号区分的凭据，请写在**服务级 `env`** 里，或让脚本自己按 `DSH_CHECKIN_ALL_ACCOUNT_ID` 去读本机的密钥文件。需要重新登录的账号不会被标成「今天已签」，修好凭据后手动点一次「立刻签到」即会重跑。

**本机 App 登录的账号和面板添加的账号可以一起签。** 例如在 macOS 上，面板添加第二个 Qoder 账号后，本机 Qoder App 登录的账号仍会参与签到。

支持多账号的：灵犀、DuMate、AStudio、Qoder、Trae、豆包、CodeArts、WorkBuddy（国内版 / 国际版）、小浣熊、TeleAgent、OfficeAce、LobsterAI，以及**所有 DIY 的自定义服务**。
（MiniMax 例外：凭据是 App 的 OAuth 文件且 refresh token 一次性，不适合多账号。）

### 4. Epic 每周免费游戏：到点提醒，多账号各领各的

Epic 每周四（北京时间周五 0:00 前后）换一批免费游戏，忘了领就没了。插件每天到点看一眼：

- **本周送什么**：当前免费、下一轮预告、假日神秘游戏（揭晓前保密，只写「假日神秘游戏 第 N 款」）
- **你领了没**：登录 Epic 就自动查游戏库（领完切回面板还会自动重查），不登录也能点「我领好了」手动记一笔
- **多账号、多地区**：国区号、美区号可以同时登录，各按各的地区判断能不能领（锁区的游戏标「可能领不了」，不算待领取、不提醒）
- **用这个号领**：每个待领取的号都有「用这个号领 ↗」，在插件给它开的专用 Chrome 窗口里打开游戏页，点「获取」→「下订单」即可；国区号、美区号互不串号
- **最近几周**：面板里留一份每周送了啥、领没领的记录

## 支持的服务

| 服务 | 凭据来源 | 签到单位 | 多账号 | 「今天」按哪算 |
| --- | --- | --- | :---: | --- |
| MiniMax Code | `~/.minimax/auth/`（OAuth） | 分 | — | **北京时间** |
| WPS 灵犀 | 灵犀自己的 Cookies（`wps_sid`） | 智点 | ✅ | **北京时间** |
| 百度 DuMate | `qianfan-desktop-app/auth.json`（加密 cookie） | 积分 | ✅ | **北京时间** |
| AStudio | `~/.acode/acode/userdata/astron-session.json` | 积分 | ✅ | **北京时间** |
| [Qoder](#qoder) | 面板或环境变量提供 PAT，macOS 也支持本机 App 登录 | 积分 | ✅ | **北京时间 10:00 起** |
| Trae | 本机 Trae App / Trae CLI 登录（自动读），也可面板加令牌 | 积分 | ✅ | **北京时间** |
| 豆包 | 登录 Cookie（面板「配置 Cookie」，或从本机豆包/浏览器读） | 额度 | ✅ | **北京时间** |
| 华为 CodeArts | 浏览器登录（自动续期；也可手填 AK/SK） | 积分 | ✅ | **北京时间** |
| 腾讯 WorkBuddy | 浏览器登录（点一下授权，打开国内版授权页；也可手贴 token） | 积分 | ✅ | **北京时间** |
| 腾讯 WorkBuddy 国际版 | 浏览器登录（点一下授权，打开国际版 `workbuddy.ai` 授权页；也可手贴 token） | 积分 | ✅ | **北京时间** |
| 商汤小浣熊 | 点「登录」弹一个独立浏览器窗口，自己登录即自动取 token（也可手贴 Cookie） | 积分 | ✅ | **北京时间** |
| 天翼 AI（TeleAgent） | 点「登录」弹一个独立浏览器窗口，自己登录即自动取 token（也可手贴 operationToken） | 积分 | ✅ | **北京时间** |
| OfficeAce（华为云，实验） | 点「登录」用华为云账号在浏览器里登录（每登一次加一个账号） | 积分 | ✅ | **北京时间** |
| 有道 LobsterAI | 自动读本机 LobsterAI 桌面端登录（只读），也可点「登录」在浏览器里授权，或手贴令牌 | 积分 | ✅ | **北京时间** |
| Epic 免费游戏 | 可选：设备码登录 Epic（一次长期有效），自动查游戏库；不登录就手动标记 | 款 | ✅ | **北京时间** |
| **自定义服务** | 面板「添加签到服务」，AI 生成或自己贴 JSON | 自定义 | ✅ | **北京时间** |

**全部服务一律按北京时间算「今天」和签到窗口，不跟随本机时区。**

（早期版本里 MiniMax 跟本机时区，结果美西晚上 8 点之后本机还是 4 号、北京已经是 5 号，
两条口径对不上，会出现重复签和连续天数错乱。现在统一成北京时间，本机在哪都一样。）

## 它做什么

- **每个服务每天到点自动签到**：默认 09:00，可给每个服务单独设时间
- **多账号**：同一个服务能配多个账号，逐个签、分别汇报，一个失败不影响其他
- **自定义服务**：面板「＋ 添加签到服务」，让 AI 查接口或自己贴 JSON，导入即成卡片
- **紧凑卡片**：每张卡两行——彩色服务名 + 连续天数 / 登录状态 + 今日签到
- **折叠**：未登录、无任务、还没到轮次的自动收起来，点一下展开
- **拖动排序**：拖卡片换位置，顺序记在本机
- **补签**：电脑睡过了、DSH 半夜才启动，醒来照样补上（可关）
- **不重复签**：今天已经签过（哪怕你是在 App 里点的）就不动
- **失败退避**：连续失败会拉长重试间隔（1/2/4/8/16/32 分钟），失败 6 次当天停手，不会白刷接口
- **自动续期**：access token 快过期时用 refresh token 换新的并**写回 App 的位置**，App 那边不受影响
- **记账**：每个服务分开记连续天数、累计积分、最近 14 天每天的结果
- **对话里能用**：说「帮我签到」「MiniMax 积分还有多少」「以后每天 8 点签」就行
- **登录兜底**：凭据失效时给一个设备码或浏览器授权（CodeArts / WorkBuddy），点一下就好
- **Epic 每周免费游戏（半自动）**：每天到点看本周免费的是哪几款、你领了没；有新的没领会提醒一次。
  点「去领取 ↗」直接打开 Epic 的 0 元下单页（在你自己的浏览器里，那边的登录一直保留），下单就入库。
  - **登录了 Epic**（卡片上「登录」→ 设备码，和电视、主机上登录一样）：一次登录长期有效，每天自动查游戏库，
    领完从浏览器切回来会自动再查一次，不用手动标记。支持多个账号。
  - **不登录**：领完点「我领好了」记一笔。
  - **多账号各领各的**：每个待领取的号都有「用这个号领 ↗」，在它自己的专用 Chrome 窗口里打开游戏页；
    窗口里还没登录这个号（第一次用或登录态过期了）会先开国区/对应地区的 Epic 登录页，登完跳回游戏页。
  - **假日神秘游戏**：活动期间卡片上有「🎁 假日神秘游戏」标记，揭晓前写「假日神秘游戏 第 N 款」，揭晓后照常提醒领取。
  - **最近几周**：面板里留一份每周送了啥、领没领的记录（按号写）。
  - 插件不替你下单——Epic 结账有风控和验证码，全自动既不稳也容易违反用户协议。
  - 说明：查游戏库借用的是 Epic 官方客户端公开流传的 client id（和开源启动器 Legendary / Heroic 一样），
    严格说不是 Epic 给第三方开放的用法。插件只保存 Epic 发的设备凭据（`secrets.json`，0600），不碰密码；
    改密码或在 Epic 账号设置里撤销后需要重新登录。
  地区：登录了就按 Epic 账号注册的国家（几个不同地区的账号可以同时登录，各按各的地区判断能不能领、领没领），没登录默认国区，环境变量 `DSH_CHECKIN_ALL_EPIC_COUNTRY=US` 之类可强制所有账号按某个地区算。几个号的时候每款游戏下面按号列一行（已入库 / 待领取 / 领不了），待领取的号有「用这个号领 ↗」：「去领取」用的是你平时浏览器里登录的那个 Epic 号，别的号各有一个插件专用的 Chrome 窗口（profile 在 `~/.dsh/dsh-checkin-all/epic-browser/<accountId>/`，只有自己能读，里面是这个号的 Epic 网页登录；号删掉后一起删），点按钮就在那个窗口里打开这款游戏的商店页（窗口里还没登录这个号——第一次用或登录态过期了——就先开 Epic 登录页，登完跳回游戏页；登录页照抄商店自己的参数带 `lang=zh-CN` 和 `/zh-CN/` 回跳地址，国区号登完落回国区商店，不会被带到外区登录页；不在专用窗口里直接开结账页——那边没完整商店登录态时 Epic 会回 400），点「获取」→「下订单」即可。「再加一个账号」时用来确认设备码的干净窗口就是它。本机没有 Chrome / Edge（比如 DSH 跑在服务器上）时退回为复制链接。提醒和「最近几周」也按号写。锁区的游戏（你的地区商店里没有的）也会列出来，标「可能领不了」，不算待领取、不提醒。Epic 假日神秘游戏期间卡片上有「🎁 假日神秘游戏」标记，揭晓前的写「假日神秘游戏 第 N 款」

## 安装

```bash
# 从 npm（推荐）
dsh plugin --profile desktop add dsh-checkin-all

# 或者从仓库
git clone https://github.com/AIcivilization/dsh-checkin-all.git
dsh plugin --profile desktop add /path/to/dsh-checkin-all
```

完全退出 DSH（macOS 按 Cmd+Q，不是关窗口）再重新打开。

装好后打开左侧栏「自动签到」就能整页打开面板；或者「设置 → 自动签到」。

## 命令行

不开 DSH 也能用：

```bash
node bin/dsh-checkin-all.js status          # 每个服务：登录状态 + 本周签到表 + 连续天数
node bin/dsh-checkin-all.js checkin         # 全部签到（--dry 只看不领）
node bin/dsh-checkin-all.js checkin lingxi  # 只签灵犀（或 minimax / dumate / astudio / qoder / trae / doubao）
node bin/dsh-checkin-all.js login           # 设备码登录 MiniMax Code
node bin/dsh-checkin-all.js time 08:30      # 改自动签到时间
node bin/dsh-checkin-all.js on | off        # 开 / 关自动签到
```

### 手动配置凭据（VPS 等没有 App 的机器）

灵犀、搭子、AStudio、Trae 默认读本机 App 的登录文件；在 VPS 上或没有装对应 App 时，
可以手动配置凭据（存 `~/.dsh/dsh-checkin-all/secrets.json`，0600）：

```bash
node bin/dsh-checkin-all.js set lingxi  "<wps_sid>"
node bin/dsh-checkin-all.js set dumate  "<完整 Cookie 串，含 bce-user-info>"
node bin/dsh-checkin-all.js set astudio "<accountId>,<token>,<ssoSessionId>"
node bin/dsh-checkin-all.js set trae    "<Cloud-IDE-JWT token>"
node bin/dsh-checkin-all.js set codearts "<access_key_id>,<secret_access_key>,<security_token>"

node bin/dsh-checkin-all.js unset lingxi   # 删除某个服务的手动凭据，回退到 App 文件
```

手动配置优先于 App 文件；删掉手动凭据后自动回退读 App。

也可以在面板里操作：打开左侧栏「自动签到」，切到对应服务，点「配置凭据」，粘贴值保存即可（清除后回退 App 文件）。

### 不依赖 DSH 常驻：挂到系统 crontab

```cron
5 10 * * * /usr/local/bin/node /path/to/dsh-checkin-all/bin/dsh-checkin-all.js cron >> ~/.dsh/dsh-checkin-all/cron.log 2>&1
```

`cron` 每次执行一轮就退出。示例按机器使用北京时间编写，请替换成实际路径，并按机器时区换算执行时间。
如果每天只跑一次且要签 Qoder，建议安排在**北京时间 10:05**。Windows 任务计划程序也适用。

## 在对话里

| 你说 | 会发生什么 |
| --- | --- |
| 帮我签到 / 领一下积分 | 调 `minimax_checkin`，三个服务都签（也可只签一个） |
| 灵犀连续多少天了 / 签到情况 | 调 `minimax_checkin_status`，给每个服务的一周表、连续天数 |
| 以后每天 8 点自动签 | 调 `minimax_checkin_config`，改时间（可只改一个服务） |
| MiniMax 登录失效了 | 调 `minimax_login`，给设备码和网址 |

命令：`/checkin 状态｜签到 [服务]｜时间 09:00｜开启｜关闭｜登录`（`/minimax` 是别名）

服务名：`minimax`（MiniMax Code）/ `lingxi`（WPS 灵犀）/ `dumate`（百度 DuMate）/ `astudio`（AStudio）/ `qoder`（Qoder）/ `trae`（Trae）/ `doubao`（豆包）/ `codearts`（华为 CodeArts）/ `buddy`（腾讯 WorkBuddy）/ `buddy-intl`（腾讯 WorkBuddy 国际版）/ `xiaohuanxiong`（商汤小浣熊）/ `teleagent`（天翼 AI）

## 加新的签到服务（不写代码）

内置 15 个服务，但外面还有一堆能签到的站点。面板底部有个 **「＋ 添加签到服务」**，
点开有两条路：

### 方式一：让 DSH 的 AI 帮你做（推荐）

1. 点「添加签到服务」→ 复制那段提示词
2. 粘到 DSH 对话里，告诉 AI 是哪个 App / 网站、本机哪里登录着
3. AI 帮你查接口，最后给一段 JSON
4. 回来切到「粘贴定义」，把 JSON 整段贴进去 → 导入

导入后**立刻变成一张新卡片**，和内置服务一样参与自动签到。

### 方式二：自己写定义

如果你已经知道接口长什么样，直接粘这份 JSON：

```json
{
  "id": "kuaKe",
  "name": "夸克网盘",
  "short": "夸克",
  "color": "#0ea5e9",
  "unit": "积分",
  "checkin": {
    "method": "POST",
    "url": "https://example.com/api/checkin",
    "headers": { "referer": "https://example.com/", "cookie": "{{cookie}}" },
    "body": { "type": "daily" }
  },
  "status": {
    "method": "GET",
    "url": "https://example.com/api/status",
    "claimedPath": "data.checked_in_today",
    "pointsPath": "data.today_points"
  },
  "successPath": "code",
  "successValue": 0,
  "alreadyPath": "data.already",
  "messagePath": "message"
}
```

字段说明：

| 字段 | 说明 |
|---|---|
| `id` | 唯一标识，字母开头，字母数字下划线连字符，2~32 位，不能和内置重名 |
| `short` / `color` / `unit` | 卡片上的名字、品牌色、积分单位 |
| `checkin` | 签到请求：method / url / headers / body |
| `status` | 状态查询（可选）：怎么看出今天签没签、得了多少 |
| `claimedPath` | 从响应里取「今天签没签」的路径，如 `data.checked_in_today` |
| `pointsPath` | 从响应里取「今天得了多少」 |
| `successPath` / `successValue` | 成功的判据，如 `code` 等于 `0` |
| `alreadyPath` | 这个字段为 true 表示今天已签（跳过重复请求） |

**路径写法**：点号分隔，数组下标用 `[0]`，例如 `data.list[0].status`。

**凭据**：在卡片详情的「账号」里填，字段名随便叫（`cookie` / `token` / `key`），
然后在 `url` / `headers` / `body` 里用 `{{字段名}}` 引用。这样一份定义能配多个账号。

定义存在 `~/.dsh/dsh-checkin-all/custom-services.json`（0600），可以随时删。

## 多账号

**每个服务都能配多个账号**，签到时会逐个签，结果分别汇报。

面板里：切到对应服务 → 「账号」卡片 → 填凭据 → 点「添加账号」。想区分就在「备注名」里写「主号 / 小号」。
已配的账号列在上面，每个后面有「删除」。

命令行：

```bash
# 加账号（同一个服务可以加多次）
node bin/dsh-checkin-all.js set lingxi "<wps_sid>" --name 主号
node bin/dsh-checkin-all.js set lingxi "<另一个 wps_sid>" --name 小号
```

存储结构（`~/.dsh/dsh-checkin-all/secrets.json`，0600）：

```json
{ "checkin": { "manual": {
  "lingxi": { "accounts": [
    { "id": "1", "name": "主号", "wps_sid": "..." },
    { "id": "2", "name": "小号", "wps_sid": "..." }
  ] }
} } }
```

**老的单个凭据会自动迁移**：升级后第一次读取会把扁平结构当成 1 个账号，不会丢数据。

汇总规则：任一账号签上就算 `claimed`，积分累加，连续天数取最大的那个；
部分账号失败不影响其他账号，消息里会点名是哪个失败了。

### 多账号、多入口同时签：互不冲突

- **逐账号记账**：`state.json` 里每个服务多一份 `accounts`（每个账号最近一次的结果，key 稳定、改备注名不变）。
  面板详情里两个以上账号时每个账号一行。有账号没签上（不是「没这玩法 / 要重新登录」），
  定时器按失败退避后再签，直到都签上或当天放弃；已经签上的账号再签只会得到「今天已签」，不会重复领。
- **本机 App 的登录 + 添加的账号一起签**：灵犀、DuMate、AStudio、Qoder（仅 macOS）、Trae 都会把本机 App 登着的账号也签上，
  同一个账号（同一个 sid / accountId / 用户 id）自动去重。
- **同一个服务同一时刻只跑一次**：定时器、面板按钮、AI 工具同时要签，后来的直接等前一次的结果；
  终端里的 `dsh-checkin-all` 命令也在签，就等它签完（锁文件 `~/.dsh/dsh-checkin-all/locks/`）。
  一次性的续期令牌（MiniMax、OfficeAce）不会被并发用两次。
- **不同服务并行**：默认最多同时签 4 个服务（`DSH_CHECKIN_ALL_CONCURRENCY` 可调）；
  同一个服务的多个账号逐个签，避免同一个 IP 短时间并发打同一家接口触发风控。
- **凭据 / 记账 / 设置文件读改写整段加锁**（进程内排队 + 跨进程锁文件）：续期写回、面板加账号、
  几个服务同时记账都不会互相覆盖。`secrets.json` 万一被改坏，会拒绝写入而不是当成空的把账号全清掉。

支持多账号的：灵犀、DuMate、AStudio、Qoder、Trae、豆包、CodeArts、WorkBuddy、WorkBuddy 国际版、小浣熊、TeleAgent、OfficeAce、LobsterAI。
**MiniMax 例外**——它的凭据是 App 里的 OAuth 文件（`~/.minimax/auth/`），
天然只有一份，且 refresh token 一次性，不适合手动塞多份 token。

## 配置

面板里改，或者 profile 的 `cordis.patch.yml` 里给 `id: dsh-checkin-all` 加 `config`：

```yaml
- id: dsh-checkin-all
  config:
    enabled: true      # 是否自动签到
    time: '09:00'      # 每天几点签（北京时间）
    catchUp: true      # 过了时间才开机是否补签
    notify: true       # 签完是否提示
```

面板里可以给每个服务单独设开关和时间（存在 `config.json` 的 `providers` 字段里）。

插件自己的数据（设置、签到历史）在 `~/.dsh/dsh-checkin-all/`：

- `config.json` — 设置（全局 + 每个服务的 `providers` 覆盖）
- `state.json` — 按服务分开记：最近一次结果、连续天数、累计积分、每天一条记录（保留 400 天）
  ```
  { "version": 2, "providers": { "minimax": {...}, "lingxi": {...} } }
  ```
  老版本的单服务 `state.json` 会自动迁移成 `providers.minimax`，历史不丢。

## 接口与凭据

### MiniMax Code

MiniMax Code 桌面端自己用的就是这两个接口，插件原样调用（`lib/signin.js`）：

```
GET  https://agent.minimax.io/minimax-cloud/api/v1/signin/status?timezone_id=<IANA>
POST https://agent.minimax.io/minimax-cloud/api/v1/signin/claim?timezone_id=<IANA>
Authorization: Bearer <access token>
x-timestamp: <unix 秒>
x-signature: md5("<unix 秒>" + <盐> + "<请求体原文>")     # GET 的请求体是空串
```

`agent.minimax.io` / `agent.minimax.cn` 按 region 分（`en` / `cn`）。**必须带 `timezone_id`**，
不带会报 `invalid timezone_id`——这是「按谁的一天算」的关键。

两条 2026-11-26 实测到的坑（都已在 `lib/signin.js` 里处理）：

1. **签名头是硬的**。不带 `x-timestamp` / `x-signature`，网关先查签名再查登录，任何请求直接
   `HTTP 400 {"error":"invalid signature"}`——这时 token 根本没被看一眼。盐是客户端明文里的常量
   （网页 bundle `mavis-chat` 的 axios 拦截器），换服端改版可能要跟着换。
2. **`agent.minimax.io` 是个区域路由器**。它对所有 `minimax-cloud` 请求回 `307` 跳到
   `agent.minimaxi.com`，而按 fetch 规范，跨源重定向会把 `Authorization` 丢掉——用 `fetch` 默认跟随时，
   真正落到服务上的是「没带 token 的请求」，只回一个空体 401，看着像 token 错，其实是 token 半路没了。
   所以这里自己用 `redirect: 'manual'` 跟跳转、每一跳都带着 token 重发，才能看到服务真正的原因。

未验证：盐与签名算法来自客户端 bundle 明文，服务端改版就要跟着换（`test/signin-sign.test.js` 会先红）。

**2026-12-17 起：网关按 User-Agent 判「真客户端」**。非浏览器 UA（旧版发的 `MiniMaxCode`）调
`claim` 仍会返回 HTTP 200，但那是**合成响应**——`claim_id` 约等于当前毫秒时间戳、`expire_at_ms`
是 `now + 30 天`，积分不会进账本，面板却记成「签到成功」。现在 `lib/signin.js` 发官方桌面端的浏览器
UA，并且 `lib/providers/minimax.js` 领完会读服务端账本（`GET /minimax-cloud/api/v1/credit/details`，
`credit_type=2` 的当天入账）复核：账本没多出这一笔就不算签到成功，返回 `failed` 让调度稍后重试；
面板显示已领但账本没有时也会用新 UA 再尝试补领。账本读不到时退回信接口结果并标明「未能复核」。
`fetchCredits` 显式带 `page_size=100` 并翻页——默认每页只给 20 条，账本攒多了累计值会少算。

**401 已经定论（2026-11-26 真签成功）**：签到服务只认**国内站**（`account.minimax.cn` 设备码登录，
`prod/cn` 命名空间）签出来的 token；海外 `prod/en` 那份在 `agent.minimax.io` / `agent.minimax.cn` /
`agent.minimaxi.com` 上都是 `invalid access token`，token 本身没坏（能正常刷新）。
要留意 `activeNamespace()` 是按「凭据 mtime 最新」挑的：桌面端刷新 en 之后，插件会切回 en 并重新 401，
所以 MiniMax 签到依赖 cn 那份凭据保持最新。详见 `docs/minimax-signin-400-2026-11-26.md`。

凭据（`lib/credentials.js`）：

```
~/.minimax/auth/<buildEnv>/<region>/mcode-public/auth.json        # { schemaVersion, records: { "<service>\0<account>": {...} } }
~/.minimax/auth/<buildEnv>/<region>/mcode-public/auth-state.json  # generation / expiresAtMs 必须和凭据对得上
```

- `service` = `com.minimax.mcode.oauth.<buildEnv>.<region>`
- `account` = `base64url(sha256("<authHome>\0mcode-public"))`
- 文件 `0600`、目录 `0700`（App 会检查，太宽直接拒绝读）
- 写回在 `auth.lock` 的锁里做，和 App 自己的 `proper-lockfile` 兼容
- refresh token 是一次性的：换一次旧的就作废，所以必须写回

### WPS 灵犀

```
GET  https://lingxi.wps.cn/api/public/v1/tasks                       # 任务列表
POST https://lingxi.wps.cn/api/public/v1/tasks/daily_check_in/claim  # 签到
Cookie: wps_sid=<...>
```

签到数据在 `tasks[].task_key === "daily_check_in"` 那条里：

```
extra.check_in_days      七天签到表 [{day, date, reward, status}]
extra.consecutive_days   连续签到天数（断一天就回 1）
extra.today_day          今天是第几天
data.total_claimed_credits  账户累计智点
status: claimed / available / locked
```

凭据（`lib/providers/lingxi.js`）：读灵犀自己的 `Cookies`（SQLite，用 `node:sqlite` 只读打开），
取 `wps_sid`。位置：`~/Library/Application Support/WPS 灵犀/Cookies`。

**日期按北京时间算**——服务器返回的 `date` 是北京日期。本机在美西时，晚上 8 点之后就已经是北京的第二天，
所以灵犀的签到窗口和 MiniMax 完全不同，代码里两个 provider 分开判断。

### 百度 DuMate（搭子）

```
GET  https://console.bce.baidu.com/api/dumate/points/loginBonusInfo   签到状态
POST https://console.bce.baidu.com/api/dumate/points/loginBonus       领今天的分
GET  https://console.bce.baidu.com/api/dumate/points/quota_overview   积分总览
Cookie: <解密出来的 cookie>; csrftoken: <bce-user-info 的值>
```

`loginBonusInfo` 返回：

```json
{"totalTimes":2,"totalPoints":1000,"hasIssued":true,"signInDays":["2026-11-01","2026-11-02"]}
```

**坑：必须带 `csrftoken` 头**（值来自 `bce-user-info` cookie，去掉引号）。
少了它服务端一律回 `{"success":false,"message":{"global":"登录凭证已过期，请重新登录"}}`——
这句话是误导的，cookie 其实好好的。注意不是 `X-Bce-Csrf-Token`，就叫 `csrftoken`。

**双端签到**：服务端按 `x-dumate-client-type` 区分网页端 / 客户端，两端每天**各能领一次**
（网页端 200 + 客户端 300 = 500）。`loginBonusInfo` 的 `hasIssued` 是「当前这一端」领没领，
`signInDays` / `totalPoints` 是账户共享的（双端都签的日子在 `signInDays` 里出现两次）。
插件两端各查一次、各领一次；客户端那端额外带 `dumate-version`，
`X-Dumate-Device-Id` / `X-Dumate-Channel` 读本机 App 数据目录，读不到就不带（不影响签到）。

凭据（`lib/providers/dumate.js`）：DuMate 把 cookie 加密存在
`~/Library/Application Support/qianfan-desktop-app/auth.json` 的 `cookies` 字段：

```
base64( iv(12) || authTag(16) || ciphertext )   AES-256-GCM
密钥：同目录 .cookie-key 的 32 字节
```

插件用 `node:crypto` 解密（不需要额外的原生模块）。

**签到顺带抽奖**（「成长计划」活动 `growth_plan_2026`，2026-12-31 结束）：

```
GET  /api/dumate/activity/growth-plan/draw/status?source=pc   剩余次数 + 奖池 + 我的中奖记录
POST /api/dumate/activity/growth-plan/draw                    抽一次（body 带 source:'pc' 和 x-bce-request-id）
POST /api/dumate/activity/growth-plan/prize/claim             领实物奖（要填收货人，插件不代领）
```

- 次数是活动白给的（邀请好友 +2/人、成长计划任务各 +1），**不花积分**；没次数时接口回
  `{"code":410112,"message":"抽奖次数不足"}`。
- `request-id` 要同时给 body 的 `x-bce-request-id` 和请求头 `X-Bce-Request-Id`（照 App 写法）。
- 顺序是先签到再抽：分数靠签到攒次数的场景反了会少抽。签到早签过、但次数后来才到账的，
  在面板上手动点一次「搭子」也会补抽（已签分支照样查次数）。
- 抽中的积分奖（`POINTS`）直接到账，计入当日积分；实物奖 / 会员卡只报名字，实物要去 App 里填收货信息。
- 抽奖失败（风控、次数不足）只写在消息末尾，不影响签到结果；`DUMATE_DRAW=0` 可整段关掉。

### AStudio（星火）

AStudio 的「签到」= **每日登录积分**：每天首次连上时自动到账，桌面端用「每日积分」弹窗提示。
插件复刻同一套调用（`lib/providers/astudio.js`）：

```
GET  points/balance                积分余额（通用 + 星火）
GET  points/summary                积分摘要
GET  membership/me                 当前套餐
GET  membership/plan-config        每日登录积分配置（按套餐给 dailyLoginPoints）
GET  client-popups/pending         待展示/待领取弹窗（每日积分在这里）
POST client-popups/complete        领取（body: { popupId, instanceKey }）
```

- 上游：`https://agent.xfyun.cn/xingchen-studio/`
- 认证：`Cookie` + 身份头 `clientType` / `studioVersion`
  - `clientType` 按平台自动上报：Windows `21`、macOS/Linux `22`
  - `studioVersion` 默认 `3.5.5`，可用环境变量 `ASTUDIO_VERSION` 覆盖
- 「今天」按**北京时间**算

凭据（`lib/providers/astudio.js`）读 AStudio 的登录态文件 `astron-session.json`：

```
# macOS / Linux
~/.acode/acode/userdata/astron-session.json
# Windows
%USERPROFILE%\.acode\acode\userdata\astron-session.json
# { accountId, uid, token, ssoSessionId, mobile, ... }
```

凭据目录可用 `ASTUDIO_DATA_DIR` 环境变量覆盖（VPS 部署时指到同步目录）。

拼出的 Cookie（和桌面端 `buildAstronCookieHeader` 一致）：

```
ssoSessionId=<ssoSessionId>; sso_sessionid=<ssoSessionId>; account_id=<accountId>; token=<token>
```

### Qoder

[Qoder 签到](lib/providers/qoder.js)领取用量面板的每日赠送积分（`CLAIM_BENEFIT`）。**每天北京时间 10:00 开始新一轮。** 全局或单独设置的自动签到时间早于 10:00 时，DSH 会等到 10:00 再签。设置在 10:00 之后的时间保持不变。

- 10:00 前手动签到、运行 CLI 或系统计划任务，会显示「未到轮次」（`not_yet`）。插件不发领取请求，不记为今天已签。开启自动签到的 DSH 会在到点后检查。
- 10:00 后如果列表里仍只有上一轮活动，DSH 会稍后重试。已签的账号不会挡住其他账号重试。旧版误记在今天 10:00 前的成功记录有明确时间戳时，也不会挡住新一轮。
- 单独运行的命令不会常驻等待。只用系统计划任务时，请安排在北京时间 10:00 之后运行。

#### 配置账号

**Windows 和 Linux 需要个人访问令牌（PAT）。** 插件在这两个系统上无法直接使用桌面 App 登录。macOS 支持读取本机 Qoder App 登录（国内版优先），也可以添加其他账号的 PAT。

1. 登录 Qoder 网页版，在[国内版](https://qoder.cn/account/integrations)或[海外版](https://qoder.com/account/integrations)的集成页面创建 PAT。
2. 在签到面板选择「Qoder → 配置令牌」，选择对应区域，粘贴 PAT，点「添加令牌」。支持多个账号。插件会先验证，再保存到 `~/.dsh/dsh-checkin-all/secrets.json`。
3. 用命令行时可先运行 `dsh-checkin-all checkin qoder --dry` 查看识别到的账号数。干跑不联网验证令牌，也不领取积分。

#### 用环境变量运行

如果已为 [Qoder 国内版 CLI](https://docs.qoder.cn/cli/authentication) 或[海外版 CLI](https://docs.qoder.com/zh/cli/authentication) 配置了 PAT，可以让插件使用同一进程环境里的令牌。

| 区域 | 令牌变量 |
| --- | --- |
| 国内版 | `QODERCN_PERSONAL_ACCESS_TOKEN` |
| 海外版 | `QODER_PERSONAL_ACCESS_TOKEN` |

默认关闭。需要时，在启动 DSH 或命令行的环境中设置 `DSH_CHECKIN_ALL_QODER_ENV=1`。例如，已配置上述令牌变量的 PowerShell 窗口可以运行以下命令。

```powershell
$env:DSH_CHECKIN_ALL_QODER_ENV = '1'
dsh-checkin-all checkin qoder --dry
```

环境变量里的账号在面板中只读，插件不会将这些令牌另存到文件。面板和环境变量中的相同 PAT 只使用一次，优先使用面板配置的区域。Windows 计划任务需在任务运行的账号和环境中配置变量。

### Trae

Trae（国内版 / SOLO）的每日签到，读本机 Trae 桌面 App 或 CLI 的登录（`lib/providers/trae.js`）：

```
POST https://api.trae.cn/trae/api/v2/ug/checkin_credits/status   今天签没签
POST https://api.trae.cn/trae/api/v2/ug/checkin_credits/claim    签到
```

- 凭据（全部读出来按账号去重，每个账号签一次）：
  1. 桌面 App 的 `storage.json` 加密信封
  2. 旧版 CLI 的 `~/.trae-cn/trae-jwt-token` / `~/.trae/trae-jwt-token`
  3. **Trae CLI**（`trae-cli` / `traecli`）的 `~/.trae/cli/auth.json`、`~/.trae-cn/cli/auth.json`：
     只读 `access_token`，不碰 refresh token、不续期，不和 CLI 抢令牌；海外区账号跳过（签到接口是国内版的）
  4. 面板「账号」卡片里添加的令牌（可以好几个，VPS 上也能签）

  本机的只读不落盘
- 桌面 App 位置：`{TRAE SOLO CN | Trae CN | Trae | TRAE SOLO}/User/globalStorage/storage.json`
- 「今天」按**北京时间**算

### 豆包

豆包的「天天领额度」每日签到（`lib/providers/doubao.js` + `browser-cookies.js`）：

```
POST https://www.doubao.com/alice/ug/campaign/v3/detail/        任务面板
POST https://www.doubao.com/alice/ug/campaign/landing/checkin   领取（幂等，重复返回 idempotent:true）
```

- 凭据：豆包登录 Cookie（`doubao.com`），在面板里手动粘贴，或点「从本机豆包读」（豆包电脑版 / Chrome / Edge / Brave）
- 「今天」按**北京时间**算

#### ⚠️ 只有个人账号有签到，工作版没有

**豆包工作版（DoubaoWork，`com.work.pc.doubao`）和飞书企业账号没有「每日签到」这个玩法。**
它们的任务面板长这样：

```
tasks[].task_kind = chat_activity   ← 全是聊天任务，没有 daily_signin
milestones[] = 累计 2000 / 5000 点额度里程碑
progress.total_amount = 0
```

直接调签到接口，服务端会回：

```json
{ "code": 710010702, "msg": "系统错误", "data": null }
```

**注意这个错误码不是登录失效**（失效是 `710012001`）。`710010702` 表示 cookie 是好的，
但这个账号没有可领的签到活动。插件会识别成 `no_task` 状态并说明原因，不当作故障重试。

判断账号类型：Cookie 里有 `feishu_dpop_keypair` / `has_biz_token` 基本就是工作/企业号，
换个人豆包账号（[doubao.com](https://www.doubao.com) 网页版登录后的 Cookie）即可。


### 华为 CodeArts

华为云 CodeArts 的每日登录积分（`lib/providers/codearts.js`）。四步，全部打同一个网关，
每个请求都要**华为云 SDK-HMAC-SHA256 签名**：

```
GET  https://snap-access.cn-north-4.myhuaweicloud.com/snap-manager/v1/statistics/plugin   账户信息
GET  .../v1/ops/delivery?channel=IDE                                                      活动列表
POST .../v1/ops/claim   {"campaignId":"1","channel":"IDE"}                                 领取
POST .../v1/ops/confirm {"campaignId":"1"}                                                 确认
```

- 凭据：**点面板的「登录」按钮，浏览器授权一次，之后自动续期**，不用手抠 AK/SK。
  旧版 ticket 登录和手动配置的 `{ access_key_id, secret_access_key, security_token? }` 仍兼容，
  但它们没有 `refresh_token`，临时凭据到期后需要重新授权。

#### 浏览器登录怎么走的

新版走官方 IAM OAuth（PKCE + DPoP，`lib/providers/codearts-refresh.js`，仅用 Node 内置 crypto）：

1. 本地起随机高位端口的回调服务器 `http://127.0.0.1:<port>/oauth/callback`
2. 打开 `https://codearts.huaweicloud.com/portal/authorize`，带 `client_id=codearts-agent`、PKCE 挑战和 ticket
3. 你在浏览器登录并同意授权，华为云把授权码回调到本地
4. `POST https://sts.cn-north-4.myhuaweicloud.com/v1/oauth2/tokens`：用授权码 + `code_verifier`
   和 DPoP proof 换临时 AK/SK/security_token（约 2 小时）以及 `refresh_token`
5. 用新凭据调签名接口 `/v5/caller-identity` 取真实账号名，写入 `secrets.json` 对应账号
6. 临时凭据距到期不足 10 分钟或已经过期时，用 `refresh_token` + 原 `code_verifier` + 持久化的
   DPoP 私钥静默换新；新临时密钥和轮换后的 `refresh_token` 一起原子写回原账号。
   按账号跨进程文件锁串行，避免并发消费同一个一次性 `refresh_token`

`refresh_token` 失效、密码变更或授权被撤销后需要重新点一次「登录」。
登录回调成功后旧 ticket 流程（`lib/providers/codearts-login.js`）保留作兼容代码。

- **不是所有账户都能签**：`is_credit_package=false`（Token 计费账户）直接判为没有这个活动。
  注意 `/snap-manager/v1/statistics/plugin` 返回的是**顶层业务对象**，不是 `{ code, data }`；
  而 `/v1/ops/*` 是 envelope。解包时两者都要认，否则会把正常积分账户误判成非积分账户。
- 幂等靠 `claimable` + `status`（`CLAIMED`/`CONFIRMED`/`CONSUMED` 算已领），不会重复 POST
- 多账号：同一账号重新授权更新原条目，新账号追加到 `accounts[]`，不会覆盖已有账号

签名有三个坑（实现里都处理了，`test/providers.test.js` 有逐字节比对）：

1. **参与签名的 URI 必须补尾斜杠**：`/v1/ops/claim` 要按 `/v1/ops/claim/` 签，但请求仍打不带斜杠的
2. `host` 参与签名但**不要手动设** header，交给运行时
3. claim 的 body 有 `channel`、confirm 的**没有** —— 两个 body 不同，签名必须各算各的

#### 浏览器登录怎么走的

和官方客户端同一条链路（`lib/providers/buddy-login.js`）：

1. `POST /v2/plugin/auth/state?platform=ide` → 拿 `state` 和授权地址
2. 打开授权页（补 `version` + `loginSessionId`），你在浏览器登录腾讯账号
3. 轮询 `GET /v2/plugin/auth/token?state=` —— 未确认时服务端回 `code 11217 "login ing..."`
4. 拿到 token 后查 `GET /v2/plugin/login/account?state=` 补 user_id / enterprise_id
5. 写进 `secrets.json` 的 `manual.buddy.accounts[]`

两个产品线各自注册成独立服务：国内版（`copilot.tencent.com`）是 `buddy`，填 `region: cn`；
国际版 WorkBuddy（`www.workbuddy.ai`）是 `buddy-intl`，填 `region: intl`。
两张卡片各自登录：点国内版的「登录」打开 `copilot.tencent.com` 授权页，点国际版的「登录」打开
`www.workbuddy.ai` 授权页，互不干扰。凭据都存在 `manual.buddy.accounts[]`，按 `region` 分给两张卡片。命令行：

```bash
node bin/dsh-checkin-all.js login buddy          # 国内版
node bin/dsh-checkin-all.js login buddy-intl     # 国际版（等价于老写法 login buddy intl）
```

### 腾讯 WorkBuddy（国内版 / 国际版）

腾讯 WorkBuddy 的每日领取（`lib/providers/buddy.js`）。国内版注册为 `buddy`，国际版注册为 `buddy-intl`，
协议相同，只是 endpoint / apiDomain / productCode / User-Agent 不同。

> 对外统一叫 **WorkBuddy**。底层有两个产品线，技术标识 `productCode` 分别是
> `codebuddy`（国内版）和 `workbuddy`（国际版）—— 那是发给服务端的，不能改。

```
POST {endpoint}/v2/billing/meter/checkin-activity-status   活动状态（active / today_checked_in / streak）
POST {endpoint}/v2/billing/meter/daily-checkin             领取
POST {endpoint}/v2/billing/meter/get-user-resource         余额
```

- 国内版 `https://copilot.tencent.com`（`buddy`）；国际版 `https://www.workbuddy.ai`（`buddy-intl`），
  两边都走上面这三个接口，登录也各用各的授权页
- 认证是一串头，少一个服务端只回 401 HTML（很难看出原因）：
  ```
  Authorization: Bearer <access_token>
  X-Domain: copilot.tencent.com        # 国际版是 www.workbuddy.ai
  X-Product: SaaS
  X-Product-Code: codebuddy            # 国际版是 workbuddy
  X-User-Id / X-Enterprise-Id / X-Tenant-Id   有就带
  User-Agent: CodeBuddyIDE/1.106.1     # 国际版是 WorkBuddy/5.5.2 ...
  ```
- 错误码：`10001`/`1001` = 今天已领；`1002` = 无资格；`1003` = 活动结束（后两个按 `no_task` 处理，不当故障重试）
- 支持多个 token（多账号），存 `manual.buddy.accounts[]`（`region` 区分国内 / 国际，两张卡片各读各的）

> **没做的渠道**：dsh-free-model 里另有 LobsterAI、Loomy、ZCode、Cline、Gemini，
> 但 Cline / Gemini **本身没有每日领取**（只有余额或额度查询），
> 另外三个需要另外的账号体系（有道 / 讯飞微信 / 智谱），本机没有登录态，没做。
> （Raccoon 就是下面的「商汤小浣熊」，已经做了。）

### 商汤小浣熊

商汤「小浣熊」（[xiaohuanxiong.com](https://xiaohuanxiong.com)）的每日积分（`lib/providers/xiaohuanxiong.js`）。

免费版每天可领 300 积分，实际额度和有效期以官网为准。插件先查当天的余额和流水。如果还没到账，或当天积分将在今天到期，就按 `dsh-model` 的方式调用 `user_info` 触发登录，再核对流水和有效期。仍未确认到账时，继续发登录心跳并尝试桌面端领取。

**面板显示「待确认」时**，插件会按自动签到设置重试。如果[小浣熊工作台](https://xiaohuanxiong.com/work/home)仍显示「今日积分待领取」，请用同一账号在当天结束前点「领取积分」，按网页提示完成验证。回来点「立刻签到」即可核对余额并更新签到记录。

```
GET  /api/web/points/v1/balance                                余额（available_points / user_category）
GET  /api/web/points/v2/bills?paging.limit=20&type=all         积分流水（biz_type=daily_grant / daily_expire）
GET  /api/web/office/v3/setting_info                           每日领取状态（团队号走 /api/web/org/user/office/v1/setting_info）
GET  /api/web/auth/v1/user_info                               触发当日登录（只读查询和刷新面板跳过此步）
POST /api/web/auth/v1/devices_current_heartbeat                登录心跳
POST /api/web/desktop/v1/login/points/grant                    尝试领取每日积分
```

签到、只读查询和面板都按北京时间核对当天的 `daily_grant` 流水。流水未刷新时，再查 `setting_info` 中的 `daily_point_claim.status` 是否为 `claimed`。

- 签到前已确认到账，返回 `already_claimed`，跳过心跳和领取。若登录后同一笔积分的 `expire_at` 延长到北京时间次日或更晚，显示续期日期，本次新增记 0 分。
- 登录、心跳或领取后首次确认到账，返回 `claimed`，跳过后续领取步骤。桌面接口返回 `granted: false` 仅表示本次未发放。
- 复查仍未确认到账，返回 `not_yet`，记 0 分并保留重试机会。登录失效时返回 `needs_login`。

**登录：点卡片上的「登录」，弹一个窗口，你自己登（`lib/providers/xiaohuanxiong-login.js`）**

不用复制粘贴 Cookie。点「登录」之后插件会：

1. 用**独立 profile** 起一个真的 Chrome 窗口（`~/.dsh/dsh-checkin-all/browser/xiaohuanxiong`），
   直接打开登录页 <https://xiaohuanxiong.com/login?product_code=work&redirect_url=%2Fwork%2Fhome>
   （手机号 / 微信扫码都在这个页面上，登完自动回办公端）
2. 你在那个窗口里照常登录 —— **账号密码只输给官网，插件全程不碰**
3. 插件通过 CDP 读那个窗口里 `xiaohuanxiong.com` 域的 cookie，挑出 `xhx_token` /
   `raccoon_token`，先调一次余额接口**验证真的能用**（游客 token 换不出余额，会被判为还没登录）
4. 验证通过 → 关窗口、把凭据写进 `secrets.json`、顺手把昵称记成账号名

窗口默认等 5 分钟；profile 会留着，下次点「登录」通常已经是登录态，一秒就取到 token。
同一个号重复登录会覆盖原来那条账号记录，不会越登越多；**要换另一个号**，先删掉
`~/.dsh/dsh-checkin-all/browser/xiaohuanxiong` 再点「登录」（新 profile 是干净的未登录态）。

也可以手填（不想开窗口的话）：浏览器打开 xiaohuanxiong.com 登录 → 开发者工具 → Application →
Cookies → 复制 `xhx_token` 的值，粘到面板「配置凭据」。整条 Cookie 或裸 Bearer token 都认；
旧版的 `<前缀>raccoon_token` 也认。

```bash
dsh-checkin-all set xiaohuanxiong xhx_token的值
dsh-checkin-all set xiaohuanxiong "整条 Cookie 串" --name 主号
```

> 为什么是「弹窗口」而不是直接读你日常浏览器的 Cookie：macOS 上读 Chrome/Edge 的 Cookies 库要过
> 沙箱和钥匙串两道（`Operation not permitted`），读不了；而且那样会把用户的浏览数据一起碰。
> 独立 profile 只装小浣熊这一件事，干净、可复用、还能随时删掉。
> 只在装了 Chrome / Edge / Brave / Chromium 的机器上可用；没有浏览器时退回手填。
> token 失效时返回 `needs_login`，面板会提示重新贴一次，不会当故障反复重试。

### 天翼 AI（TeleAgent）

中国电信「天翼 AI」（[agent.teleai.com.cn/teleagent](https://agent.teleai.com.cn/teleagent)）的每日积分
（`lib/providers/teleagent.js`）。

它的签到在「积分福利社」里：服务端每天挂一条活动，用户点「立即领取」才到账。
插件的流程和网页端一模一样：

```
GET  /user/portal/companyStore/userCenter                 账户（current_points_balance 余额）
GET  /user/portal/companyStore/v3/checkDayTask?theme=light 当日活动 activity_data[]
GET  <activity.jump_url>                                   领取（jump_url 就是领取地址）
GET  /user/portal/companyStore/checkTask                   首登礼 / 月度礼
```

- 可领判定：`action_status` ∈ `incomplete` / `not_joined` / `fixed`（和前端同一个集合）
- 领取地址：直接取 `jump_url`，把 `/superCowork/sapi` 前缀去掉后 GET（前端就是这么干的）
- `action_type === 'web'` 的活动只是跳转（不产生领取），跳过
- 接口前缀两套都试：先 `/meter/super-agent/user/portal`（web 门户），不通再退回
  `/superCowork/sapi/user/portal`（桌面端）

判定：有可领活动 → 逐个领 → 重读一次状态 → `claimed`（带本次拿到的积分）；
都已经领完 → `already_claimed`；有活动但服务端没给结果 → `not_yet`（稍后自动重试）。

**登录：和小浣熊一样，点「登录」弹窗口，你自己登**（`lib/providers/teleagent-login.js`）

1. 用独立 profile 起一个 Chrome（`~/.dsh/dsh-checkin-all/browser/teleagent`），打开
   <https://agent.teleai.com.cn/meter/teleagent-login/login>
2. 你在窗口里照常登录（手机号 / 扫码都行，账号密码只输给官网，插件不碰）
3. 插件通过 CDP 读那个窗口 `teleai.com.cn` 域的 cookie，挑出 `operationToken`
   （读不到就读 localStorage 的 `user_token` / `sso_token` / `console_token`），
   先调一次 userCenter **验证真的能用**，通过才写进 `secrets.json`

也可以手填：浏览器登录后开发者工具 → Application → Cookies 复制 `operationToken`，
粘到面板「配置凭据」；整条 Cookie 或裸 token 都认。

```bash
dsh-checkin-all set teleagent operationToken的值
dsh-checkin-all set teleagent "整条 Cookie 串" --name 主号
```

> token 失效（HTTP 401 / `code:"4001"`）时返回 `needs_login`，面板提示重新登一次，
> 不会当故障反复重试。要换另一个号，先删掉 `~/.dsh/dsh-checkin-all/browser/teleagent` 再点「登录」。

### OfficeAce（华为云，实验）

华为云 AgentArts 的办公助手每天可以领一次奖励积分（`lib/providers/officeace.js`，移植自 dsh-model 的签到）：

```
登录：华为云 OAuth（授权码 + PKCE + DPoP），回调在华为云 AgentArts，按 state 轮询取回授权码
      → STS 换临时 AK/SK + security token（约一天）和一次性 refresh token
领取：POST https://officeace.cn-southwest-2.huaweicloud-agentarts.com/v1/subscription/bonus/claim
      （华为云 APIG 签名 V11-HMAC-SHA256）
```

- 面板点「登录」→ 浏览器里用华为云账号登录 → 回到面板就好了；**每登录一次加一个账号**，同一个华为云项目再登录是更新那个账号
- 临时密钥快到期会自动续期，新的 refresh token **只能用一次**，换完立刻写回那一个账号（不碰别的账号）
- 所以这份登录**不能复制到别的机器**（两边会互相顶掉），每台机器各自登录
- 登录失效时那个账号显示「需要重新登录」，不影响其他账号，也不会反复重试
- 「今天」按**北京时间**算

### 有道 LobsterAI

有道 LobsterAI（`https://lobsterai.youdao.com/`）每天可以领一次「每日积分礼」（100 积分）。接口来自开源桌面端 `netease-youdao/LobsterAI`（`lib/providers/lobsterai.js`、`lib/providers/lobsterai-login.js`）：

```
活动位：GET  https://lobsterai-server.youdao.com/api/client-activities/slot?placement=desktop_sidebar
             &clientVersion=<版本>&containerApiVersion=2&platform=darwin
状态：  GET  /api/client-activities/<activityCode>/context?configRevision=<n>
             （Authorization: Bearer <accessToken>；返回 claimedToday / claimedDays / rewardCredits / actions）
领取：  POST /api/client-activities/<activityCode>/actions/check_in
             body: { configRevision, idempotencyKey, payload: {} }
             （已领时回 code 51104「活动奖励已领取」；51102 = 登录失效）
登录：  门户 https://lobsterai.youdao.com/portal#/login?source=electron&redirect_uri=http://127.0.0.1:<端口>/auth/callback?return_to=…&state=…
        → 本地回调拿 code → POST /api/auth/exchange { authCode } → { accessToken, refreshToken, user }
续期：  POST /api/auth/refresh { refreshToken } → 新的 accessToken / refreshToken
        （accessToken 30 天、refreshToken 180 天；旧 refreshToken 换完还能继续用）
```

- **零配置**：本机装了 LobsterAI 桌面端并登录着的，自动**只读**它的 SQLite（macOS `~/Library/Application Support/LobsterAI/lobsterai.sqlite`，Windows `%APPDATA%\LobsterAI\`，Linux `~/.config/LobsterAI/`）里 `kv` 表的 `auth_tokens` / `auth_user`，不用重新登录
- **也可以点「登录」**：在浏览器里打开 LobsterAI 门户登录页，登完回调到本机、自动换令牌保存，每登一次加一个账号（同一个账号再登录是更新那条）
- **VPS 上和其他服务一样**：本机 `bash scripts/sync-to-vps.sh <ssh目标>` 会把 `lobsterai.sqlite` 一起同步过去（`deploy-vps.sh` 生成的环境变量里带 `LOBSTERAI_DATA_DIR`），VPS 上不用登录、直接读就行；过期了重跑一次同步。想手动配也可以用 `dsh-checkin-all set lobsterai '<accessToken>,<refreshToken>'`（或面板「配置凭据」粘贴 `auth_tokens` 的 JSON）
- **VPS / 远程点「登录」**：LobsterAI 门户只把授权码回调到 `http://127.0.0.1:<随机端口>/auth/callback`（官方桌面端就是这么登的，不像 WorkBuddy / OfficeAce 那样服务端按 state 轮询），所以远程时多一步：在你自己电脑的浏览器里登录完，页面会**打不开**这个 127.0.0.1 地址（正常现象），把地址栏里那一整条地址（含 `code=…&state=…`）复制回来——
  - 面板：登录弹窗下面的输入框粘贴 → 点「提交回调地址」
  - 命令行：`dsh-checkin-all login lobsterai` 后直接粘贴到终端回车
  插件校验 state 后就会换令牌保存。在本机（浏览器和插件同一台机器）点「登录」不需要粘贴，和别的服务一样自动完成
- **多账号**：本机桌面端那个号 + 面板添加的号一起签；手动加了和本机同一个号的，以手动那条为准，不重复签
- 令牌过期自动用 refreshToken 续期，新令牌写回 `secrets.json`（手动账号）或 `manual.lobsterai.localRefreshed`（本机账号，不改桌面端数据）；续期被拒显示「登录已过期」
- 「今天」按**北京时间**算（活动时区 `Asia/Shanghai`）

### Epic 每周免费游戏

Epic 每周免费游戏（`lib/providers/epic.js`、`lib/providers/epic-login.js`）是半自动的：插件只看列表、查游戏库、提醒，**不替你下单**（结账有风控和验证码，全自动既不稳也容易违反用户协议）：

```
看列表：GET https://store-site-backend-static-ipv4.ak.epicgames.com/freeGamesPromotions?locale=zh-CN&country=CN&allowCountries=CN
        （免费 = discountSetting.discountPercentage === 0 且在促销时间窗内；打折的不算）
登录：  设备码登录（和电视、主机上登录一样）：POST /oauth/deviceAuthorization → 浏览器打开激活链接确认
        → POST /oauth/token grant_type=device_code → POST /public/account/<id>/deviceAuth
        → { accountId, deviceId, secret }，不过期，改密码或在 Epic 后台撤销才失效
查库：  GET https://entitlement-public-service-prod08.ol.epicgames.com/entitlement/api/account/<id>/entitlements
        （用 deviceAuth 换 token；同时读账号注册国家，决定按哪个地区判断）
```

- 地区：按 Epic 账号注册的国家算（没登录默认国区），几个不同地区的号可以同时登录，各按各的地区判断能不能领、领没领；环境变量 `DSH_CHECKIN_ALL_EPIC_COUNTRY=US` 之类可强制所有账号按某个地区算
- 多账号：每款游戏下面按号列一行（已入库 / 待领取 / 领不了）；「去领取 ↗」用你平时浏览器里登录的那个号，其它号各有专用 Chrome 窗口（`~/.dsh/dsh-checkin-all/epic-browser/<accountId>/`，0700，里面是这个号的 Epic 网页登录；号删掉后一起删）
- 「用这个号领 ↗」：在那个号的专用窗口里打开游戏商店页（不直接开 `/purchase` 结账页——专用窗口没完整商店登录态时 Epic 会回 400），点「获取」→「下订单」；窗口里没登录态（第一次用或过期了）会先开对应地区的 Epic 登录页，登完跳回游戏页
- 状态存在 `~/.dsh/dsh-checkin-all/epic.json`（手动标记、提醒过的、每周历史），登录凭据存在 `secrets.json`（0600）
- 本机没有 Chrome / Edge（如 DSH 跑在服务器上）时，退回为复制链接到你自己登录着 Epic 的浏览器里打开

## 隐私

- 不保存账号密码，只用 App 已经存好的 OAuth 凭据（或 Epic 的设备凭据）
- 除了各服务自己的签到 / 登录接口（含 Epic 的促销列表、账号与游戏库接口），不往任何地方发请求
- 签到历史只写在本机 `~/.dsh/dsh-checkin-all/`

## 部署到 VPS（无图形界面）

可以。三个服务都支持，详细步骤见 **[docs/VPS.md](docs/VPS.md)**。

三步：

```bash
# 1) 传代码
rsync -av ~/dsh/dsh-checkin-all/ vps:/opt/dsh-checkin-all/

# 2) 传凭据（在本机跑）
bash ~/dsh/dsh-checkin-all/scripts/sync-to-vps.sh vps

# 3) 装（在 VPS 上）
ssh vps 'bash /opt/dsh-checkin-all/scripts/deploy-vps.sh /opt/dsh-checkin-all'
```

要点（细节见 docs/VPS.md）：

- **时区**：VPS 多是 UTC，灵犀和搭子按北京时间算日期 → 签到时间设 **01:00**
- **MiniMax 的 refresh token 一次性**：VPS 默认只读（`DSH_CHECKIN_ALL_READONLY=1`），
  本机要定时 `sync-to-vps.sh` 同步；或者干脆只让 VPS 跑、本机关掉
- **灵犀和搭子不受限制**：cookie 多处使用不会互相失效

### 环境变量

| 变量 | 作用 |
| --- | --- |
| `MINIMAX_DATA_DIR` | MiniMax 数据根目录（默认 `~/.minimax`） |
| `LINGXI_DATA_DIR` | 灵犀数据目录（默认 macOS 的 `~/Library/Application Support/WPS 灵犀`） |
| `DUMATE_DATA_DIR` | DuMate 数据目录（默认 `~/Library/Application Support/qianfan-desktop-app`） |
| `DUMATE_DRAW` | `0` = 关掉 DuMate 签到后的成长计划抽奖（默认开） |
| `ASTUDIO_DATA_DIR` | AStudio 用户数据目录（默认 `~/.acode/acode/userdata`） |
| `ASTUDIO_VERSION` | AStudio 版本号（默认自动读 App 的版本，读不到用 `3.5.5`） |
| `DSH_CHECKIN_ALL_QODER_ENV` | 设为 `1` 后允许使用 [Qoder 的 PAT 环境变量](#qoder)，默认关闭 |
| `LOBSTERAI_DATA_DIR` | LobsterAI 桌面端数据目录（默认按系统找 `LobsterAI/lobsterai.sqlite`） |
| `LOBSTERAI_VERSION` | 上报给 LobsterAI 活动接口的客户端版本（默认自动读 App 版本，读不到用 `2026.12.17`） |
| `DSH_CHECKIN_ALL_READONLY` | `1` = 不刷新 refresh token |
| `DSH_CHECKIN_ALL_HOME` | 插件自己的状态目录（默认 `~/.dsh/dsh-checkin-all`） |

> 凭据文件的记录 key 里嵌了 **authHome 的绝对路径**，换目录后算出来的 key 对不上。
> 插件会自动按 service 前缀兜底找（`lib/credentials.js` 的 `pickRecord`），所以拷过去能用。

## 开发

```bash
node --test "test/*.test.js"
```

## 标签

方便搜索和归类：

**功能**
`签到` `自动签到` `每日签到` `连续签到` `打卡` `领取` `积分` `智点` `额度`
`多账号` `多账户` `账号池` `自定义签到` `自定义服务` `DIY` `扩展`
`Epic 免费游戏` `Epic 每周免费游戏` `每周免费游戏` `喜加一` `免费游戏` `游戏库` `多地区` `锁区` `epic-games` `free-games`

**服务**
`MiniMax Code` `WPS 灵犀` `百度 DuMate` `搭子` `AStudio` `星火` `Qoder` `Trae` `豆包`
`华为 CodeArts` `华为云` `OfficeAce` `腾讯 WorkBuddy` `WorkBuddy 国际版` `workbuddy.ai` `CodeBuddy` `商汤小浣熊` `小浣熊` `xiaohuanxiong`
`天翼 AI` `TeleAgent` `teleagent` `agent.teleai.com.cn`
`有道` `有道 LobsterAI` `LobsterAI` `lobsterai` `lobsterai.youdao.com` `网易有道`
`Epic Games` `Epic Games Store` `Epic游戏商城` `epicgames.com`

**技术**
`DeepSeek Harness` `dsh` `dsh-plugin` `cordis` `插件` `面板` `dashboard`
`北京时区` `beijing-time` `零配置` `本机凭据` `OAuth`

## 贡献者

感谢以下朋友的贡献：

- [@holyhigh-dodo10901](https://github.com/holyhigh-dodo10901)：支持 Qoder 国内版（CN）客户端的登录态识别（[#1](https://github.com/AIcivilization/dsh-checkin-all/pull/1)）
- [@lingkai0123](https://github.com/lingkai0123)：定位「设置 → 自动签到」页面空白的根因，并给出修复方案（[#2](https://github.com/AIcivilization/dsh-checkin-all/issues/2)）
- [@ink1453](https://github.com/ink1453)：修复 MiniMax Code 签到 HTTP 400/401——补上网关签名头、处理 307 丢 token、厘清区域账号结论（[#3](https://github.com/AIcivilization/dsh-checkin-all/pull/3)）
- [@appllove](https://github.com/appllove) 定位了 Windows 上 Qoder 桌面登录识别问题（[#4](https://github.com/AIcivilization/dsh-checkin-all/issues/4)），复现了换轮前误记「今天已签」的情况并提出修复方案（[#5](https://github.com/AIcivilization/dsh-checkin-all/issues/5)）。
- [@TTcheng](https://github.com/TTcheng)：定位 MiniMax Code 12-17 起签到「合成成功响应」不入账的根因——网关按 User-Agent 判真客户端，并给出浏览器 UA 与账本复核方案（[#6](https://github.com/AIcivilization/dsh-checkin-all/issues/6)）。
- [@xiedou9](https://github.com/xiedou9) 核对了小浣熊桌面端的领取流程，并用余额、流水和网页领取结果定位了误报已领的问题（[#8](https://github.com/AIcivilization/dsh-checkin-all/issues/8)、[#10](https://github.com/AIcivilization/dsh-checkin-all/issues/10)）。
- [@z291173301](https://github.com/z291173301)：修复 CodeArts 统计接口顶层对象被误读导致积分账户被误判的问题，并实现 IAM OAuth（PKCE + DPoP）登录与 `refresh_token` 自动续期、多账号写入修正（[#9](https://github.com/AIcivilization/dsh-checkin-all/pull/9)）。

欢迎提 Issue 和 PR。

## License

MIT
