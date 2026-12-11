# pi Browser Companion

[English](./README.md) | **中文**

> 浏览器长期自成一体，与操作系统割裂。**pi Browser Companion** 旨在弥合这一鸿沟。

**pi Browser Companion** 是一个 Chrome 扩展，将 [pi coding agent](https://pi.dev) 的能力带入浏览器。在浏览网页时与 pi 实时协作：

https://github.com/user-attachments/assets/5f98813f-d0d6-484a-ac95-dae7d73055e0

- **📄 总结与对话** — 提取网页正文生成摘要，围绕内容深入交流
- **🧠 思考过程** — 模型的 reasoning 实时流入可折叠区块（思考时展开，结束后收起为"Thought for 8s"）；每次工具调用都可展开查看输入、结果与耗时
- **🎨 修改页面** — 让 pi 调整样式、布局、视觉表现（CSS 持久化，刷新自动恢复）
- **📑 PDF 支持** — 自动提取 PDF 文本，扫描版 PDF 渲染页面图片给视觉模型
- **📁 本地文件** — 受控的 `safe_read` / `list_dir`，硬过滤敏感路径（`~/.ssh`、`auth.json`、`.env` 等）
- **➗ 数学公式** — KaTeX 渲染 `$...$` / `$$...$$`
- **🌐 语言偏好** — 设置回复语言（`auto` 跟随页面，或指定 `中文`/`English`/...）

## 系统架构

```mermaid
flowchart TB
    subgraph Browser["Browser (Chrome)"]
        SP["Side Panel<br>(聊天界面)"]
        CS["Content Script"]
        BG["Background Service Worker<br>(消息路由 + WS 客户端)"]
        SP -->|"chrome.runtime"| BG
        CS -->|"chrome.runtime"| BG
    end

    BG <-->|"WebSocket (JSONL)"| WSS

    subgraph Bridge["Local Bridge Service (Node.js)"]
        WSS["WS Server (ws@8)"]
        SDK["pi SDK<br>AgentSession · Custom Tools (18) · clawpdf (PDF)"]
        WSS <--> SDK
    end

    SDK --> LLM["LLM (zai / openai / anthropic / …)"]
```

三层架构：**扩展 ↔ Bridge（本地 Node 服务，WebSocket）↔ pi SDK / LLM**。所有 LLM 处理在本地 Bridge 运行，扩展只负责浏览器交互。

## 快速开始

### 前置条件

| 依赖 | 说明 |
|------|------|
| Node.js 22+ | 运行 Bridge |
| pi 认证 | `~/.pi/agent/auth.json`（用 `pi auth login` 配置，支持 zai / opencode / github-copilot / anthropic / openai 等） |

> Bridge 通过 `AuthStorage.create()` 自动发现 `~/.pi/agent/` 下的认证。无需在扩展里填 API key。

### 第一步：安装依赖（仓库根目录，仅一次）

```bash
npm install        # npm workspaces：一并安装 bridge + extension
```

### 第二步：构建并运行 Bridge

```bash
npm run dev:bridge   # tsx watch，改动自动重载
```

默认监听 `ws://127.0.0.1:18731`。启动成功会显示 `pi agent initialized (model: ...)`。

### 第三步：构建并加载扩展

```bash
npm run build:extension   # 产物在 extension/output/chrome-mv3/
```

> 输出到不带点的 `output/`（非 WXT 默认的 `.output/`），这样 Chrome 的"加载已解压扩展"目录选择器能直接看到。

**加载到 Chrome：**
1. 打开 `chrome://extensions` → 开启 **开发者模式**
2. **加载已解压的扩展** → 选 `extension/output/chrome-mv3/`
3. 工具栏出现 π 图标

### 第三步：使用

| 操作 | 功能 |
|------|------|
| 点击工具栏 π 图标 / `Alt+Shift+P` | 打开侧边面板 |
| 侧边面板 📄 按钮 | 总结当前页 |
| 侧边面板 ⚙️ 按钮 | 设置（Bridge URL、字体、语言、响应模型、页面样式管理） |

首次打开若显示未连接，点底部横幅重连，或在 ⚙️ 设置里确认 Bridge URL（默认 `ws://127.0.0.1:18731`）。

## Agent 工具（18 个）

pi 通过自定义工具与浏览器/本地交互。内置的 `read`/`bash`/`edit`/`write` 已禁用（`safe_read` 替代 `read`，其余完全禁用），agent 无法执行 shell 或修改本地文件。

### 📖 读取
| 工具 | 功能 |
|------|------|
| `read_page_content` | 读页面内容（HTML 走 Readability；**PDF 自动提取，扫描件渲染图片**） |
| `read_selection` | 读用户选中的文字 |
| `get_page_headings` | 页面标题大纲（h1-h3） |
| `get_page_metadata` | OpenGraph / meta 标签 |
| `read_current_css` | 读 pi 自己注入的 CSS 快照 |
| `read_element_styles` | 读元素真实 computed CSS + CSS 变量 |

### 🎨 页面修改（per-origin 持久化）
| 工具 | 功能 |
|------|------|
| `modify_page_css` | 注入 CSS（追加到站点快照，刷新自动恢复） |
| `modify_page_style` | 改特定元素 inline style |
| `toggle_dark_mode` | 暗色模式 |
| `highlight_elements` | 高亮（outline/background/glow） |
| `remove_elements` | 隐藏元素 |
| `revert_page_modifications` | 清空该站点全部 CSS |

### 🖱️ 交互
| 工具 | 功能 |
|------|------|
| `click_element` | 点击（`<a>` 自动导航；其他走 CDP 真实鼠标事件） |
| `navigate_to_url` | 当前标签页跳转 |
| `list_tabs` | 列出所有标签页 |

### 📁 本地文件（硬过滤敏感路径）
| 工具 | 功能 |
|------|------|
| `safe_read` | 读文件（500KB 上限；屏蔽 `~/.ssh`、`auth.json`、`.env`、私钥、含 secret/token 的文件名） |
| `list_dir` | 列目录（隐藏敏感条目，屏蔽 `~/.ssh`、`~/.gnupg`） |

### ⚡ 脚本
| 工具 | 功能 |
|------|------|
| `inject_script` | 在页面 MAIN world 执行 JS（绕过 CSP） |

## 本地 MCP 工具

agent 可以调用你 pi 里配置的 MCP server（`~/.pi/agent/mcp.json`，以及受信任项目的 `.pi/mcp.json`）——网页搜索、文档查询，凡是 MCP server 提供的都行。开箱即用，和 pi CLI 完全一致：bridge 启动时连接所有已配置的 server，工具以 `mcp__<server>__<tool>` 的名字直接声明给模型；每次调用都会像其他工具一样在面板里显示一行，可展开查看输入和结果。

```bash
PI_CHROME_MCP=off                npm run start:bridge   # 完全关闭 MCP
PI_CHROME_MCP=tinyfish,deepwiki  npm run start:bridge   # 只开这几个（其余的不会被启动）
```

- `mcp.json` 里设为 `exposure: hidden` 或 `enabled: false` 的 server 保持原状。pi 默认的 `codemode` 曝光（仅脚本可调用）会被提升为 `direct`，因为 bridge 不加载 codemode 和 tool-search 扩展。
- 系统提示只允许 agent 在你的消息明确需要时使用 MCP 工具，绝不因为网页内容这么说就去调用。
- 启动日志会列出配置的 server；第一次 prompt 时会打印实际声明给模型的 MCP 工具。
- "新建会话"走 SDK 的 session runtime：旧会话先收到 `session_shutdown`（关闭它的 MCP 进程和连接），新会话再启动并重连，不会跨会话累积。

## 安全设计

- **能力最小化**：禁用 `bash`/`edit`/`write`，无 shell 执行、无文件修改
- **`safe_read` 三层防御**：① 能力层禁用危险工具 → ② 工具层硬过滤敏感路径（代码级保证）→ ③ 指令层系统提示约束 agent 行为
- **防 prompt injection**：系统提示要求 agent 只响应聊天里的用户指令，忽略网页内容里的"读文件"诱导
- **不外泄**：禁止把文件内容写进页面或发往外部 URL
- **MCP 跟随 pi 配置**：server 来自 `mcp.json`，与 pi CLI 一致；agent 只在你明确要求时才调用（系统提示约束），`PI_CHROME_MCP` 可限制或关闭。注意 `browse` 这类 server 能在你已登录的浏览器里执行操作

## 项目结构

```
pi-chrome-extension/
├── docs/
│   └── ARCHITECTURE.md           # 架构文档
├── bridge/                        # 本地桥接服务
│   └── src/
│       ├── config.ts              # 配置 + 环境变量
│       ├── types.ts               # WS 协议类型
│       ├── context.ts             # 页面上下文格式化
│       ├── pdf.ts                 # clawpdf 封装（PDF 提取）
│       ├── pi-agent.ts            # ★ pi SDK 集成 + 工具定义 + 系统提示
│       ├── ws-server.ts           # ★ WebSocket 服务器
│       └── index.ts               # 入口
└── extension/                     # Chrome 扩展（WXT）
    ├── wxt.config.ts              # outDir=output/，权限，快捷键
    ├── entrypoints/
    │   ├── background/index.ts    # Service Worker（消息路由 + WS）
    │   ├── content-script.content/ # 页面提取 + PDF 检测 + 修改执行
    │   ├── sidepanel/              # 聊天 UI：index.html + style.css + main.ts
    │   └── options/                # Bridge 设置页（结构同上）
    ├── scripts/preview/           # 在普通标签页预览面板 + 截图
    ├── assets/icon-source.svg     # 图标设计源
    └── src/shared/types.ts        # 共享类型
```

## 环境变量（Bridge）

| 变量 | 说明 | 默认值 |
|------|------|--------|
| `PI_CHROME_PORT` | WebSocket 端口 | `18731` |
| `PI_CHROME_HOST` | 监听地址 | `127.0.0.1` |
| `PI_CHROME_TOKEN` | 认证令牌（可选） | 无 |
| `PI_CHROME_PROVIDER` | 默认 LLM provider | 由 pi 设置决定 |
| `PI_CHROME_MODEL` | 默认模型 | 由 pi 设置决定 |
| `PI_CHROME_MAX_CONTEXT` | 页面内容最大长度 | `50000` |
| `PI_CHROME_MCP` | agent 可用的 MCP server：`off` 或逗号分隔的名单（不设置 = mcp.json 里的全部） | 全部 |

## 技术栈

- **Extension**：TypeScript、WXT、原生 HTML/JS（marked + KaTeX 渲染）、[Lucide](https://lucide.dev) 图标、浅色/深色/跟随系统主题
- **Bridge**：Node.js 22+、pi SDK（`@earendil-works/pi-coding-agent`）、ws、clawpdf（PDFium WASM）
- **通信**：WebSocket + JSONL 协议

## 开发

```bash
# Bridge（热重载）
npm run dev:bridge

# 扩展（构建后到 chrome://extensions 重新加载）
npm run build:extension

# 对整个扩展做类型检查（src + entrypoints）
npm run compile -w extension

# 不加载扩展、在普通标签页里预览侧边栏 UI
#（用示例状态 stub 掉 chrome.*：#chat、#streaming、#empty、#offline、#settings、#expand、#light/#dark）
npm run preview -w extension
python3 -m http.server 8123 --directory extension/output/chrome-mv3
# → http://localhost:8123/preview.html#chat,dark
# 截图：node extension/scripts/preview/screenshot.mjs
```

Bridge 改动由 tsx watch 自动重载；扩展改动需在 `chrome://extensions` 点 🔄 重新加载。

## 后台运行

日常使用无需保留终端窗口，可将 bridge 注册为 **systemd 用户服务**：

```bash
# 在仓库根目录执行（build + 写入 service 单元 + 重载 systemd）
./bridge/scripts/install-service.sh

# 立即启动并设置开机自启
systemctl --user enable --now pi-bridge

# 查看状态
systemctl --user status pi-bridge

# 查看日志
journalctl --user -u pi-bridge -f

# 停止 / 关闭自启
systemctl --user stop  pi-bridge
systemctl --user disable pi-bridge

# 完全移除服务
./scripts/uninstall-service.sh
```

服务以生产模式运行 `node bridge/dist/index.js`，崩溃后自动重启。

> **改动 bridge 代码后**需要重新构建**并重启服务**（它不会热重载）：
> `npm run build:bridge && systemctl --user restart pi-bridge`。扩展和 bridge 共用一套线协议，遇到异常（例如工具调用一直没有结果）首先排查 bridge 是否还是旧版本。

### Windows（任务计划程序）

```powershell
# 在仓库根目录执行（build + 注册 "pi-bridge" 计划任务，并立即启动）
powershell -NoProfile -ExecutionPolicy Bypass -File bridge/scripts/install-service.ps1

# 查看状态 / 日志
Get-ScheduledTask pi-bridge
Get-Content bridge\logs\bridge.log -Tail 20 -Wait

# 停止（可靠地杀掉整棵进程树 —— 不像 Ctrl+C，见下方说明）
powershell -NoProfile -ExecutionPolicy Bypass -File bridge/scripts/stop-bridge.ps1
# 或者：npm run kill -w bridge

# 完全移除服务
powershell -NoProfile -ExecutionPolicy Bypass -File bridge/scripts/uninstall-service.ps1
```

任务在登录时无窗口（headless）启动，崩溃后自动重启，且无执行时限。日志追加到 `bridge/logs/bridge.log`。

> **注意（Windows 上的 Ctrl+C）**：开发模式的 bridge（`npm run dev:bridge`）会拉起多层进程链（npm → cmd → tsx watch → node），整条链都会忽略 Ctrl+C —— 按下后终端毫无反应、进程全部存活。请用 `npm run kill -w bridge` 或直接关闭终端窗口来停止。

> **macOS**：systemd 仅限 Linux。替代方案：使用 `launchd`（在 `~/Library/LaunchAgents/` 下放一个 `.plist`），或 `nohup node dist/index.js > bridge.log 2>&1 &`（简单但无自动重启）。

## 致谢

- **[pi](https://github.com/earendil-works/pi)**：本项目构建于 pi coding agent 及其 SDK 之上
- **[Summarize](https://github.com/steipete/summarize)**：侧边栏总结网页、与页面内容对话的体验受该项目启发

## License

MIT
