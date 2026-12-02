# Telegram 社群自动化与多账号工作台

一个基于 **Node.js 20**、**Teleproto (MTProto)** 与 **Telegram Bot API** 构建的本地化 Web 可视化运营工作台。支持多个人账号登录与批量 Session 导入、批量自动私信、批量自动拉人、群组/频道定时广播、关键词自动回复以及 AI 辅助群活跃等功能。

---

## 核心功能

### 1. 批量自动私信（自动发消息）
- **多格式目标解析**：支持一行一个手机号（含国际区号自动识别）、`@用户名`、`t.me/用户名` 或 `t.me/+手机号` 链接，自动去重。
- **丰富消息类型**：支持纯文本、`[文字](链接)` 超链接、图片 / 文件 / 语音附件发送，支持 `@PostBot` 行内机器人卡片发送及图文外链自动转换。
- **多账号防风控调度**：
  - 多账号并发轮询发送，支持配置**单账号发送上限**、**全局随机/固定间隔**与**单用户消息间隔**。
  - 支持先导入通讯录再发送、仅发双向/联系人、静默发送、发送后自动置顶或定时删除。
  - 遇到 `FLOOD_WAIT`、`PEER_FLOOD` 或账号受限时自动标记异常并停用该账号，避免连带风控。
  - 实时统计成功/失败/未处理名单，支持一键导出 CSV 执行报表。

### 2. 批量自动拉人（自动进群拉人）
- **多维目标支持**：支持按手机号、Telegram 数字 ID、`@用户名`、`t.me` 链接批量导入待拉用户；支持公开群链接、`@群用户名`、群 ID 以及私有群邀请链接（`t.me/+...` / `joinchat`）。
- **精细化配额与策略**：
  - 支持多账号并发协作，自动检测并加入目标群组后执行拉人。
  - 可自由设置**单号总拉人上限**、**单号单群上限**、**单群总拉人上限**、**单号最大进群数**以及**任务完成后自动退群**。
  - 短时间 `FLOOD_WAIT` 自动冷却等待，连续限流或群组禁止拉人（如 `CHAT_MEMBER_ADD_FAILED`、`CHAT_RESTRICTED`）时自动熔断跳过。

### 3. 多账号管理与批量 Session 导入
- **多种登录方式**：支持手机 Telegram **扫码登录**、**手机号验证码登录**（支持两步验证密码 2FA）。
- **大批量导入**：支持一键导入 Telethon `.session`（含同名 `.json`）、Telegram Desktop `tdata` 文件夹或 `.zip` 压缩包，单次最高支持 **3,000 个账号**并发验活入库。
- **在线会话与群发**：内置 Web 消息中心，支持查看个人会话、公开群搜索加入、提取群内发言人名单并定向私信、多账号并行群发消息。

### 4. Bot 机器人矩阵与群管
- 支持绑定多个 Bot Token，后台自动轮询同步群组、超级群组与频道。
- 支持已授权群组/频道的**立即广播**与**定时重复广播**。
- 支持**关键词 / 正则表达式自动回复**（含会话冷却时间）与**跨群/频道消息监控转发**。

### 5. AI 模型接入与群内互动
- 兼容 **OpenAI Chat Completions** 接口（如本地模型、各类 OpenAI 兼容服务）以及 **Anthropic Messages / Azure Foundry Claude** 接口。
- 支持为每个 Telegram 个人账号配置独立的人格、语气与写作规则，辅助生成公告文案、私信草稿与群内互动话题。

---

## 环境要求

- **操作系统**：Windows / macOS / Linux
- **运行环境**：[Node.js](https://nodejs.org/) **20.0.0** 或更高版本

---

## 快速开始

### 1. 克隆仓库并安装依赖

```bash
git clone https://github.com/ywt321/-xt.git
cd -xt
npm install
```

### 2. 启动服务

```bash
npm start
```

Windows PowerShell 下也可以直接运行启动脚本：

```powershell
.\start.ps1
```

启动成功后，在浏览器访问：

```text
http://127.0.0.1:4173
```

首次打开页面时，请在本机浏览器注册一个工作台本地管理员账号即可进入系统。

---

## 首次使用配置

1. **配置 Telegram API 凭据（用于个人账号功能）**
   - 前往 [https://my.telegram.org](https://my.telegram.org) 登录并进入 **API development tools** 获取 `api_id` 和 `api_hash`。
   - 打开工作台左侧 **「TG 账号 → 应用设置」**，填入 `api_id` 与 `api_hash` 保存即可（加密存储于本地 `data/telegram-api.enc`，无需重启）。
2. **配置本地代理（可选）**
   - 若本机直连 Telegram 超时，可在启动前设置本机 SOCKS5 端口环境变量（仅连接 `127.0.0.1`）：
     ```powershell
     $env:TG_SOCKS5_PORT = '7890'
     npm start
     ```
3. **配置 AI 模型（可选）**
   - 打开左侧 **「AI 模型」**，填写接口地址（如 `https://.../v1` 或以 `/anthropic/v1/messages` 结尾的 Claude 地址）、模型名称与 API Key，点击「发送 hi 测试」验证通过后保存即可。

---

## 环境变量说明

所有环境变量均为可选，也可参考仓库中的 [`.env.example`](./.env.example)：

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | 监听地址（默认仅限本机访问；可信内网可设为 `0.0.0.0`） |
| `PORT` | `4173` | Web 服务监听端口 |
| `TG_DATA_DIR` | `./data` | 本地加密数据与状态持久化目录 |
| `TG_MASTER_KEY` | 自动生成 | 主加密密钥；未设置时首次启动自动生成 `data/master.key` |
| `TG_API_ID` | 空 | 服务端默认 Telegram `api_id`（优先于网页端保存的配置） |
| `TG_API_HASH` | 空 | 服务端默认 Telegram `api_hash` |
| `TG_SOCKS5_PORT` | 空 | 本机 `127.0.0.1` 上的 SOCKS5 代理端口（供个人账号 MTProto 连接使用） |

---

## 目录结构

```text
.
├── server.mjs                 # HTTP 服务入口、工作台鉴权与会话路由
├── workspace-runtime.mjs      # 核心运行时、数据加密持久化与 API 调度
├── bulk-dm.mjs / bulk-dm.js   # 批量自动私信后端引擎与前端界面
├── bulk-invite.mjs / .js      # 批量自动拉人后端引擎与前端界面
├── personal-accounts.mjs / .js# 个人账号管理、群搜索与风控状态同步
├── qr-login.mjs               # Telegram 扫码登录流程
├── phone-login.mjs            # 手机号验证码与两步验证登录流程
├── session-import.mjs         # Telethon Session / tdata / ZIP 批量导入解析
├── personal-chats.mjs / .js   # 个人会话消息中心与群内发言人提取
├── community.mjs / -ui.js     # Bot 群组广播、自动回复与监控转发
├── ai-model.mjs               # OpenAI / Claude 兼容模型调用封装
├── model-settings.js          # AI 模型配置与访问 Key 管理界面
├── engagement-tasks.mjs / .js # AI 群内活跃与炒群任务管理
├── index.html / login.html    # 工作台主界面与登录页
├── start.ps1                  # Windows PowerShell 快速启动脚本
├── .env.example               # 环境变量配置模板
└── *.test.mjs                 # 模块单元测试套件
```

---

## 开发校验与测试

```bash
# 运行全部 JS/MJS 语法检查
npm run check

# 运行单元测试套件
npm test
```

---

## 安全与隐私须知

- 工作台运行期间产生的所有敏感数据（`data/master.key`、`data/state.json`、`data/telegram-api.enc`、已登录账号的加密 Session、AI 模型 API Key 以及本地登录账户信息）均使用 **AES-256-GCM** 加密保存在本地 `data/` 目录。
- `.gitignore` 已默认排除 `data/`、`*.key`、`*.enc`、`*.session`、`.env` 及所有日志文件，**请勿强行将这些文件提交到公开的 Git 仓库或分享给他人**。
- 个人账号接口默认仅允许本机回环地址（`127.0.0.1` / `localhost`）访问，请勿直接将服务端口裸露在公网环境。
