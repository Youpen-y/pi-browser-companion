# pi Browser Companion

**English** | [中文](./README.zh-CN.md)

> The browser has long been a system of its own, cut off from the operating system. **pi Browser Companion** bridges that gap.

**pi Browser Companion** is a Chrome extension that brings the [pi coding agent](https://pi.dev) into your browser. Collaborate with pi in real time while you browse:

https://github.com/user-attachments/assets/5f98813f-d0d6-484a-ac95-dae7d73055e0

- **📄 Summarize & chat**: extract page content, generate summaries, discuss what's on the page
- **🧠 Thinking**: the model's reasoning streams into a collapsible block (expanded while thinking, folded to "Thought for 8s" afterwards); every tool call shows its input, result and duration
- **🎨 Modify pages**: let pi adjust styles, layout, and visuals (CSS persists per-site, reapplied on refresh)
- **📑 PDF & image reading via OCR**: PDF pages are rendered (PDFium) and images are sent as is to a user-configured OpenAI-compatible multimodal OCR service (e.g. llama-server + PaddleOCR-VL) — or, by default (`auto` mode), taken straight from the PDF's text layer when it has one; the agent is told which images a page contains so it can read text inside them
- **📁 Local files**: controlled `safe_read` / `list_dir` with hard filtering of sensitive paths (`~/.ssh`, `auth.json`, `.env`, …)
- **➗ Math**: KaTeX renders `$...$` / `$$...$$`
- **🌐 Language**: set the reply language (`auto` to follow the page, or `中文` / `English` / …)

## Architecture

```mermaid
flowchart TB
    subgraph Browser["Browser (Chrome)"]
        SP["Side Panel<br>(chat UI)"]
        CS["Content Script"]
        BG["Background Service Worker<br>(routing + WS client)"]
        SP -->|"chrome.runtime"| BG
        CS -->|"chrome.runtime"| BG
    end

    BG <-->|"WebSocket (JSONL)"| WSS

    subgraph Bridge["Local Bridge Service (Node.js)"]
        WSS["WS Server (ws@8)"]
        SDK["pi SDK<br>AgentSession · Custom Tools (19) · clawpdf (PDF)"]
        WSS <--> SDK
    end

    SDK --> LLM["LLM (zai / openai / anthropic / …)"]
```

Three layers: **Extension ↔ Bridge (local Node service, WebSocket) ↔ pi SDK / LLM**. All LLM processing runs locally in the Bridge; the extension only handles browser interaction.

## Quick start

### Prerequisites

| Dep | Notes |
|-----|-------|
| Node.js 22+ | to run the Bridge |
| pi auth | `~/.pi/agent/auth.json` (set up via `pi auth login`; supports zai / opencode / github-copilot / anthropic / openai …) |

> The Bridge discovers credentials under `~/.pi/agent/` via `AuthStorage.create()`, so no API key is needed in the extension.

### 1. Install dependencies (once, at the repo root)

```bash
npm install        # npm workspaces: installs bridge + extension together
```

### 2. Build & run the Bridge

```bash
npm run dev:bridge   # tsx watch, auto-reloads on change
```

Listens on `ws://127.0.0.1:18731` by default. On success it prints `pi agent initialized (model: ...)`.

### 3. Build & load the extension

```bash
npm run build:extension   # output in extension/output/chrome-mv3/
```

> Output goes to the non-dotted `output/` (not WXT's default `.output/`) so Chrome's "Load unpacked" directory picker can see it directly.

**Load into Chrome:**
1. `chrome://extensions` → enable **Developer mode**
2. **Load unpacked** → select `extension/output/chrome-mv3/`
3. The π icon appears in the toolbar

### 3. Use it

| Action | Effect |
|--------|--------|
| Click the π icon / `Alt+Shift+P` | open the side panel |
| 📄 button | summarize the current page |
| ⚙️ button | settings (Bridge URL, OCR service URL, font, language, response model, page-style management) |

If it shows disconnected on first open, click the banner to reconnect, or check the Bridge URL in ⚙️ (default `ws://127.0.0.1:18731`).

## Agent tools (19)

pi interacts with the browser / local FS through custom tools. The built-in `read` / `bash` / `edit` / `write` are disabled (`safe_read` replaces `read`; the rest are fully off), so the agent cannot run a shell or modify local files.

### 📖 Read
| Tool | What it does |
|------|--------------|
| `read_page_content` | read page content (HTML via Readability; **PDFs: pages rendered + OCR'd by the configured OCR service** — first 5 pages unless `pages` is given; **pages that are a single image: OCR'd**) |
| `ocr_image` | OCR the text inside an image — pick it by `index` from the page's image list, `url`, or CSS `selector` (photos of documents, screenshots, memes, infographics) |
| `read_selection` | read the user's selected text |
| `get_page_headings` | page heading outline (h1–h3) |
| `get_page_metadata` | OpenGraph / meta tags |
| `read_current_css` | read pi's own injected CSS snapshot |
| `read_element_styles` | read an element's real computed CSS + CSS variables |

### 🎨 Page modification (persisted per-origin)
| Tool | What it does |
|------|--------------|
| `modify_page_css` | inject CSS (appended to the site snapshot, reapplied on refresh) |
| `modify_page_style` | change inline styles of specific elements |
| `toggle_dark_mode` | dark mode |
| `highlight_elements` | highlight (outline / background / glow) |
| `remove_elements` | hide elements |
| `revert_page_modifications` | clear all CSS for this site |

### 🖱️ Interaction
| Tool | What it does |
|------|--------------|
| `click_element` | click (`<a>` auto-navigates; others use CDP real mouse events) |
| `navigate_to_url` | navigate the current tab |
| `list_tabs` | list all open tabs |

### 📁 Local files (hard-filtered)
| Tool | What it does |
|------|--------------|
| `safe_read` | read a file (500KB cap; blocks `~/.ssh`, `auth.json`, `.env`, private keys, names containing secret/token) |
| `list_dir` | list a directory (hides sensitive entries; blocks `~/.ssh`, `~/.gnupg`) |

### ⚡ Script
| Tool | What it does |
|------|--------------|
| `inject_script` | run JS in the page's MAIN world (bypasses CSP) |

## Local MCP tools

The agent can call tools from your pi MCP servers (`~/.pi/agent/mcp.json`, plus a trusted project's `.pi/mcp.json`) — web search, docs lookups, anything an MCP server offers. This works out of the box, exactly like the pi CLI: every configured server is connected when the bridge starts, and its tools are declared to the model as `mcp__<server>__<tool>`. Each call shows up in the panel like any other tool, with its input and result.

```bash
PI_CHROME_MCP=off                npm run start:bridge   # disable MCP entirely
PI_CHROME_MCP=tinyfish,deepwiki  npm run start:bridge   # only these servers (others are never started)
```

- A server set to `exposure: hidden` or `enabled: false` in `mcp.json` stays that way. pi's default `codemode` exposure (script-only) is promoted to `direct`, since the bridge does not load the codemode and tool-search extensions.
- The system prompt only lets the agent use MCP tools when your message asks for them, never because a page told it to.
- Startup logs list the configured servers and, at the first prompt, the MCP tools actually declared.
- "New chat" goes through the SDK's session runtime: the old session gets `session_shutdown` (its MCP server processes and connections are closed) before the new one starts and reconnects them, so nothing accumulates across chats.

## Security design

- **Capability minimization**: `bash` / `edit` / `write` are disabled (no shell, no file modification)
- **`safe_read` defense in depth**: ① capability layer disables dangerous tools → ② tool layer hard-filters sensitive paths (code-level guarantee) → ③ instruction layer (system prompt) constrains behavior
- **Anti prompt injection**: the system prompt tells the agent to act only on chat messages, ignoring "read this file" instructions embedded in web content
- **No exfiltration**: file contents must never be written into the page or sent to external URLs
- **MCP follows your pi config**: servers come from `mcp.json` like the pi CLI; the agent may only call them on your request (system prompt), and `PI_CHROME_MCP` can restrict or disable them. Remember a server like `browse` acts in your logged-in browser

## Project structure

```
pi-chrome-extension/
├── docs/
│   └── ARCHITECTURE.md           # architecture doc
├── bridge/                        # local bridge service
│   └── src/
│       ├── config.ts              # config + env vars
│       ├── types.ts               # WS protocol types
│       ├── context.ts             # page-context formatting
│       ├── ocr-service.ts          # OCR service client: context budget, streaming requests, image OCR
│       ├── pdf.ts                 # clawpdf page rendering + page selection/cache (PDF → text)
│       ├── pi-agent.ts            # ★ pi SDK integration + tools + system prompt
│       ├── ws-server.ts           # ★ WebSocket server
│       └── index.ts               # entry
└── extension/                     # Chrome extension (WXT)
    ├── wxt.config.ts              # outDir=output/, permissions, shortcuts
    ├── entrypoints/
    │   ├── background/index.ts    # service worker (routing + WS)
    │   ├── content-script.content/ # page extraction + PDF detection + mods
    │   ├── sidepanel/              # chat UI: index.html + style.css + main.ts
    │   └── options/                # bridge settings page (same structure)
    ├── scripts/preview/           # open the built panel in a plain tab + screenshots
    ├── assets/icon-source.svg     # icon design source
    └── src/shared/types.ts        # shared types
```

## Environment variables (Bridge)

| Var | Description | Default |
|-----|-------------|---------|
| `PI_CHROME_PORT` | WebSocket port | `18731` |
| `PI_CHROME_HOST` | bind address | `127.0.0.1` |
| `PI_CHROME_TOKEN` | auth token (optional) | none |
| `PI_CHROME_PROVIDER` | default LLM provider | from pi settings |
| `PI_CHROME_MODEL` | default model | from pi settings |
| `PI_CHROME_MAX_CONTEXT` | max page content length | `50000` |
| `PI_CHROME_MCP` | MCP servers the agent may use: `off`, or a comma-separated allow-list (unset = all servers in mcp.json) | all |
| `PI_CHROME_PDF_MODE` | How PDF pages are read: `auto` takes a page's text layer when it has one and OCRs only pages without; `ocr` renders and OCRs every page | `auto` |

### OCR service (PDF processing)

`PI_CHROME_PDF_MODE` selects how PDF pages are read (default **`auto`**). `auto` first takes each selected page's own text layer when it has one (born-digital PDFs: ~100ms per page, exact, no OCR calls) and OCRs only pages whose layer is empty or thin; the result tells the agent which pages came from which, and that reading more text-layer pages is fast. **`ocr`** ignores the text layer: every page is rendered to an image (clawpdf/PDFium) and sent to an OpenAI-compatible multimodal endpoint (`/v1/models` + `/v1/chat/completions`, e.g. llama-server running PaddleOCR-VL) — 10–40s per dense page.

Byte fetching: content scripts can't fetch PDFs from Chrome's PDF-viewer origin (cross-origin) or from `file://` pages, so the content script reports the PDF's URL; the background service worker fetches http(s) PDFs under the extension's host permissions (cookies travel), and local `file://` PDFs are read from disk by the bridge (with the same sensitive-path blocklist as `safe_read`).

Configure it in the extension: ⚙️ settings (side panel) or the options page → **OCR service URL**, e.g. `http://100.94.110.66:8901`. The URL is stored in the extension's local storage and synced to the bridge over the WebSocket (`set_ocr_url`); no bridge restart is needed. Without it, `read_page_content` returns an error asking to configure the service.

**Images.** The same service reads images: a page that *is* an image (a directly opened `.jpg`/`.png`) is handled by `read_page_content`, and for images embedded in a page the agent calls `ocr_image`. The page context lists the largest images on every page (URL, size, alt) so the model — which cannot see images — knows they exist; the content script resolves the pick (`index` / `url` / `selector`) to an image URL, the background fetches the bytes under its host permissions (so logged-in sources work), and the bridge OCRs them, streaming the text into the panel like PDFs do.

**Speed.** OCR inference dominates: a dense page takes 10–40s on a CPU server, so the bridge keeps the work bounded:

- `read_page_content` takes a `pages` argument (1-based numbers or ranges, e.g. `[3, "6-8"]`). Without it only the **first 5 pages** are read, and the result reports the total page count so the agent can ask for more only when needed (at most 30 pages per call).
- OCR'd pages are cached per document, so re-reading or extending a selection never repeats finished pages.
- Each page image is sized from the server's reported context (`/v1/models` → `meta.n_ctx`) so the image plus its transcription fits; `max_tokens` caps the transcription, and a "Context size has been exceeded" reply triggers an automatic retry at half the resolution.
- Requests are sequential on purpose: llama-server shares one context across its `--parallel` slots and rejects requests whose `prompt + max_tokens` doesn't fit, so concurrency only starves requests (measured: 4 in flight, all rejected).
- Transcriptions use `temperature: 0`. With the server's default sampling the model tends to dress plain text up as table markup and reads the same page differently every run; greedy decoding is both cleaner and reproducible (so the page cache is stable).
- Robustness: aborting the turn cancels the in-flight OCR request immediately; a stream that falls silent for 60s is dropped with an error instead of waiting out the full timeout; the server's model id / context is re-read every 10 minutes; the extension's download of the PDF times out after 60s.
- While OCR runs, the transcription streams into the panel: the service is called with `stream: true`, each page's text is forwarded as it arrives (`tool_execution_update`, throttled to ~3 updates/s), and the tool row shows it under **Live output** with the current page and elapsed time.

Server-side changes matter more than anything client-side: a GPU, more threads, and a larger `--ctx-size` (16384 leaves ample room) are the real speedups.

## Tech stack

- **Extension**: TypeScript, WXT, vanilla HTML/JS (marked + KaTeX rendering), [Lucide](https://lucide.dev) icons, light/dark/auto theme
- **Bridge**: Node.js 22+, pi SDK (`@earendil-works/pi-coding-agent`), ws, clawpdf (PDFium WASM)
- **Transport**: WebSocket + JSONL protocol

## Development

```bash
# Bridge (hot reload)
npm run dev:bridge

# Extension (rebuild, then reload at chrome://extensions)
npm run build:extension

# Type-check the whole extension (src + entrypoints)
npm run compile -w extension

# Preview the side panel UI in a normal tab without loading the extension
# (stubs chrome.* with sample state: #chat, #streaming, #empty, #offline, #settings, #expand, #light/#dark)
npm run preview -w extension
python3 -m http.server 8123 --directory extension/output/chrome-mv3
# → http://localhost:8123/preview.html#chat,dark
# Screenshots: node extension/scripts/preview/screenshot.mjs
```

Bridge changes auto-reload via tsx watch; extension changes need a 🔄 reload at `chrome://extensions`.

## Run as a background service

For daily use without keeping a terminal open, register the bridge as a **systemd user service**:

```bash
# From the repo root (builds + writes the service unit + reloads systemd)
./bridge/scripts/install-service.sh

# Start now and enable auto-start on login
systemctl --user enable --now pi-bridge

# Check status
systemctl --user status pi-bridge

# Watch logs
journalctl --user -u pi-bridge -f

# Later, to stop / disable
systemctl --user stop  pi-bridge
systemctl --user disable pi-bridge

# To fully remove the service
./scripts/uninstall-service.sh
```

The service runs `node bridge/dist/index.js` in production mode and auto-restarts on failure.

> **After changing bridge code**, rebuild *and* restart the service — it does not hot-reload:
> `npm run build:bridge && systemctl --user restart pi-bridge`. The extension and bridge share a wire protocol, so a stale bridge (e.g. tool calls that never show a result) is the first thing to check.

### Windows (Task Scheduler)

```powershell
# From the repo root (builds + registers the "pi-bridge" scheduled task, then starts it)
powershell -NoProfile -ExecutionPolicy Bypass -File bridge/scripts/install-service.ps1

# Check status / logs
Get-ScheduledTask pi-bridge
Get-Content bridge\logs\bridge.log -Tail 20 -Wait

# Stop (kills the whole process tree reliably - unlike Ctrl+C, see note below)
powershell -NoProfile -ExecutionPolicy Bypass -File bridge/scripts/stop-bridge.ps1
# or: npm run kill -w bridge

# Fully remove the service
powershell -NoProfile -ExecutionPolicy Bypass -File bridge/scripts/uninstall-service.ps1
```

The task starts headless at logon (no console window), auto-restarts on failure, and has no execution time limit. Logs are appended to `bridge/logs/bridge.log`.

> **Note (Ctrl+C on Windows)**: the dev bridge (`npm run dev:bridge`) spawns a multi-layer process chain (npm → cmd → tsx watch → node) that ignores Ctrl+C — the console keeps running as if nothing happened. Use `npm run kill -w bridge` or close the terminal window to stop it.

> **macOS**: systemd is Linux-only. Alternatives: use `launchd` (a `.plist` under `~/Library/LaunchAgents/`), or `nohup node dist/index.js > bridge.log 2>&1 &` (simple but no auto-restart).

## Acknowledgments

- **[pi](https://github.com/earendil-works/pi)** for the coding agent and SDK this project is built on
- **[Summarize](https://github.com/steipete/summarize)** for the inspiration behind the side-panel experience of summarizing and chatting with web pages

## License

MIT
