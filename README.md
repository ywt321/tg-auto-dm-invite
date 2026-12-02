# TG 自动私聊与批量群拉人工作台

一个基于 **Node.js 20**、**Teleproto (MTProto)** 与 **Telegram Bot API** 构建的本地化 Web 可视化工具。专注于 **Telegram 多账号批量自动私聊（自动发消息）**、**自动进群批量拉人**、**大批量 Session 登录管理**、**群组广播** 与 **AI 辅助群活跃**。

---

## 核心功能

### 1. TG 自动私聊（批量发消息）
- **多格式目标解析**：支持一行一个手机号（自动识别国际区号）、`@用户名`、`t.me/用户名` 或 `t.me/+手机号` 链接，自动去重。
- **丰富消息类型**：支持纯文本、`[文字](链接)` 超链接、图片 / 文件 / 语音附件发送，支持 `@PostBot` 行内卡片发送及图文外链自动转换。
- **多账号防风控调度**：
  - 多账号并发轮询发送，支持配置**单账号发送上限**、**全局随机/固定间隔**与**单用户消息间隔**。
  - 支持先导入通讯录再发送、仅发双向/联系人、静默发送、发送后自动置顶或定时撤回。
  - 遇到 `FLOOD_WAIT`、`PEER_FLOOD` 或账号受限时自动标记异常并停用该账号，避免连带风控。
  - 实时统计成功/失败/未处理名单，支持一键导出 CSV 执行报表。

### 2. TG 批量群拉人（自动进群拉人）
- **多维目标支持**：支持按手机号、Telegram 数字 ID、`@用户名`、`t.me` 链接批量导入待拉用户；支持公开群链接、`@群用户名`、群 ID 以及私有群邀请链接（`t.me/+...` / `joinchat`）。
- **精细化配额与策略**：
  - 支持多账号并发协作，自动检测并加入目标群组后执行拉人。
  - 可自由设置**单号总拉人上限**、**单号单群上限**、**单群总拉人上限**、**单号最大进群数**以及**任务完成后自动退群**。
  - 短时间 `FLOOD_WAIT` 自动冷却等待，连续限流或群组禁止拉人（如 `CHAT_MEMBER_ADD_FAILED`、`CHAT_RESTRICTED`）时自动熔断跳过。

### 3. 多账号管理与批量 Session 导入
- **多种登录方式**：支持手机 Telegram **扫码登录**、**手机号验证码登录**（支持两步验证密码 2FA）。
- **大批量导入**：支持一键导入 Telethon `.session`（含同名 `.json`）、Telegram Desktop `tdata` 文件夹或 `.zip` 压缩包，单次最高支持 **3,000 个账号**并发验活入库。
- **在线会话与群发**：内置 Web 消息中心，支持查看个人会话、公开群搜索加入、提取群内发言人名单并定向私信、多账号并行群发消息。

### 4. Bot 机器人矩阵与 AI 炒群互动
- **Bot 群管广播**：支持多 Bot Token 绑定、群组/频道定时广播、关键词与正则自动回复（含冷却时间）、跨群监控转发。
- **AI 模型辅助**：兼容 **OpenAI Chat Completions** 接口及 **Anthropic Messages / Azure Foundry Claude** 接口，支持按账号配置独立 AI 人格，辅助生成私聊草稿与群内活跃对话。

---

## 项目目录结构

```text
.
├── src/                          # 后端核心服务与业务逻辑
│   ├── server.mjs                # HTTP 服务入口、工作台鉴权与会话路由
│   ├── workspace-runtime.mjs     # 核心运行时、数据加密持久化与 API 调度
│   ├── bulk-dm.mjs               # 批量自动私聊（发消息）核心引擎
│   ├── bulk-invite.mjs           # 批量自动进群拉人核心引擎
│   ├── bulk-history.mjs          # 批量任务历史持久化与汇总
│   ├── personal-accounts.mjs     # 个人账号连接、公开群搜索与状态管理
│   ├── qr-login.mjs              # Telegram 扫码登录流程
│   ├── phone-login.mjs           # 手机号验证码与两步验证登录流程
│   ├── session-import.mjs        # Telethon Session / tdata / ZIP 批量导入解析
│   ├── personal-chats.mjs        # 个人会话消息中心与群内发言人提取
│   ├── community.mjs             # Bot 群组广播、自动回复与监控转发
│   ├── ai-model.mjs              # OpenAI / Claude 兼容模型调用封装
│   └── engagement-tasks.mjs      # AI 群内活跃与炒群任务调度
├── public/                       # 前端 Web 界面与静态资源
│   ├── index.html / login.html   # 工作台主页面与登录页面
│   ├── bulk-dm.js                # 批量私发交互界面
│   ├── bulk-invite.js            # 批量拉人交互界面
│   ├── personal-accounts.js      # 账号管理与扫码/导入弹窗界面
│   ├── personal-chats.js         # 在线聊天与群成员名单界面
│   ├── community-ui.js           # 仪表盘与 Bot 广播规则界面
│   └── *.css / *.svg             # 界面样式表与背景资源
├── tests/                        # 模块单元测试套件与 Mock 固件
│   ├── fixtures/                 # 离线测试模拟服务
│   └── *.test.mjs                # 98 项自动化单元测试
├── .env.example                  # 环境变量配置模板
├── .gitignore                    # Git 敏感文件与依赖忽略规则
├── package.json                  # 项目配置与依赖声明
└── start.ps1                     # Windows PowerShell 一键启动脚本
```

---

## 环境要求与快速启动

### 1. 环境要求
- **操作系统**：Windows / macOS / Linux
- **运行环境**：[Node.js](https://nodejs.org/) **20.0.0** 或更高版本

### 2. 安装与启动

```bash
git clone https://github.com/ywt321/tg-auto-dm-invite.git
cd tg-auto-dm-invite
npm install
npm start
```

Windows PowerShell 下也可以直接运行启动脚本：

```powershell
.\start.ps1
```

启动后在浏览器打开 `http://127.0.0.1:4173`，首次使用在本机注册一个工作台管理员账号即可进入系统。

---

## 首次使用配置

1. **配置 Telegram API 凭据（个人账号功能必填）**
   - 前往 [https://my.telegram.org](https://my.telegram.org) 登录并进入 **API development tools** 获取 `api_id` 和 `api_hash`。
   - 打开工作台左侧 **「TG 账号 → 应用设置」**，填入 `api_id` 与 `api_hash` 保存（加密存储于本地 `data/telegram-api.enc`，无需重启）。
2. **配置本地代理（可选）**
   - 若本机直连 Telegram 超时，可在启动前设置本机 SOCKS5 代理端口（仅连接 `127.0.0.1`）：
     ```powershell
     $env:TG_SOCKS5_PORT = '7890'
     npm start
     ```
3. **配置 AI 模型（可选）**
   - 打开左侧 **「AI 模型」**，填写接口地址（如 `https://.../v1` 或以 `/anthropic/v1/messages` 结尾的 Claude 地址）、模型名称与 API Key，测试通过后保存即可。

---

## 环境变量说明

所有环境变量均为可选，详见 [`.env.example`](./.env.example)：

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | 监听地址（默认仅限本机访问；可信内网可设为 `0.0.0.0`） |
| `PORT` | `4173` | Web 服务监听端口 |
| `TG_DATA_DIR` | `./data` | 本地加密数据与状态持久化目录 |
| `TG_MASTER_KEY` | 自动生成 | 主加密密钥；未设置时首次启动自动生成 `data/master.key` |
| `TG_API_ID` | 空 | 服务端默认 Telegram `api_id`（优先于网页端保存的配置） |
| `TG_API_HASH` | 空 | 服务端默认 Telegram `api_hash` |
| `TG_SOCKS5_PORT` | 空 | 本机 `127.0.0.1` 上的 SOCKS5 代理端口 |

---

## 校验与测试

```bash
# 运行前后端语法检查
npm run check

# 运行全部单元测试
npm test
```

---

## 安全与隐私须知

- 运行期间产生的所有敏感数据（`data/master.key`、`data/state.json`、`data/telegram-api.enc`、已登录账号 Session、AI 模型 API Key 等）均使用 **AES-256-GCM** 加密保存在本地 `data/` 目录。
- `.gitignore` 已默认排除 `data/`、`*.key`、`*.enc`、`*.session`、`.env` 及所有日志文件，**切勿手动将这些文件上传到公开仓库**。
