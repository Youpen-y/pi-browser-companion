/**
 * Side panel UI.
 *
 * Architecture notes kept from the original single-file version:
 *  - Messages render incrementally: one DOM node per message id, markdown is
 *    only re-parsed once a message stops streaming, and tool rows only rebuild
 *    when their state signature changes.
 *  - Streaming text arrives as tiny per-delta port messages from the background
 *    (full-state snapshots would hit port size limits on long answers).
 */
import "./style.css";
import { marked } from "marked";
import "katex/dist/katex.min.css";
import markedKatex from "marked-katex-extension";
import { storage } from "wxt/utils/storage";
import { browser, type Browser } from "wxt/browser";
import {
  createElement,
  ArrowDown, ArrowUp, Braces, Check, ChevronDown, CircleAlert, Cpu, EyeOff, ExternalLink, File, FileText,
  FolderOpen, Globe, Highlighter, Layers, Lightbulb, List, ListChecks, LoaderCircle, Monitor, Moon,
  Brain, MousePointerClick, Paintbrush, Pi, Plug, PlugZap, ScanSearch, ScanText, Settings, Square, SquarePen, Sun,
  Tags, Terminal, TextSelect, Undo2, Wrench, X,
  type IconNode,
} from "lucide";
import type { AppState, ChatMessage } from "../../src/shared/types";

// ─── Icons (Lucide) ──────────────────────────────────────────────────
// All icons in the panel come from one place so sizing/stroke stay consistent.
// Import icons individually (not `*`) so the bundler can tree-shake the set.

function icon(node: IconNode, size = 16, strokeWidth = 1.75): SVGSVGElement {
  const svg = createElement(node) as unknown as SVGSVGElement;
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("stroke-width", String(strokeWidth));
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("icon");
  return svg;
}

const ICONS: Record<string, IconNode> = {
  "file-text": FileText, moon: Moon, paintbrush: Paintbrush, "square-pen": SquarePen, settings: Settings,
  x: X, "arrow-up": ArrowUp, "arrow-down": ArrowDown, "chevron-down": ChevronDown, check: Check,
  "circle-alert": CircleAlert, globe: Globe, cpu: Cpu, monitor: Monitor, sun: Sun,
  "plug-zap": PlugZap, square: Square, lightbulb: Lightbulb, "list-checks": ListChecks, pi: Pi,
};

/** Replace a button's icon (keeps the button node, swaps the svg). */
function setIcon(btn: HTMLElement, node: IconNode, size = 16) {
  btn.querySelector("svg")?.remove();
  btn.appendChild(icon(node, size));
}

/** Fill every `[data-icon]` placeholder under `root` (idempotent). */
function hydrateIcons(root: ParentNode = document) {
  root.querySelectorAll<HTMLElement>("[data-icon]").forEach((el) => {
    if (el.querySelector("svg")) return;
    const node = ICONS[el.dataset.icon ?? ""];
    if (!node) return;
    el.appendChild(icon(node, Number(el.dataset.iconSize) || 16));
  });
}

/** Replace an element's children, dropping null/false (for conditional children). */
function setChildren(el: HTMLElement, ...children: (Node | string | false | null | undefined)[]) {
  el.replaceChildren(...children.filter((c): c is Node | string => c != null && c !== false));
}

/** Minimal element builder for structured rows (tool calls, menus). */
function h(tag: string, attrs: Record<string, string> = {}, ...children: (Node | string | false | null | undefined)[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  for (const c of children) if (c != null && c !== false) el.append(c);
  return el;
}

/** Human-readable label + glyph per tool (anything unknown falls back to a wrench). */
const TOOL_META: Record<string, { label: string; icon: IconNode }> = {
  read_page_content: { label: "Read page", icon: FileText },
  ocr_image: { label: "OCR image", icon: ScanText },
  read_selection: { label: "Read selection", icon: TextSelect },
  get_page_headings: { label: "Get headings", icon: List },
  get_page_metadata: { label: "Get metadata", icon: Tags },
  read_current_css: { label: "Read injected CSS", icon: Braces },
  read_element_styles: { label: "Inspect element", icon: ScanSearch },
  modify_page_css: { label: "Modify page CSS", icon: Paintbrush },
  modify_page_style: { label: "Modify element styles", icon: Paintbrush },
  toggle_dark_mode: { label: "Toggle dark mode", icon: Moon },
  highlight_elements: { label: "Highlight elements", icon: Highlighter },
  remove_elements: { label: "Hide elements", icon: EyeOff },
  revert_page_modifications: { label: "Revert page changes", icon: Undo2 },
  inject_script: { label: "Run script", icon: Terminal },
  navigate_to_url: { label: "Navigate", icon: ExternalLink },
  list_tabs: { label: "List tabs", icon: Layers },
  click_element: { label: "Click element", icon: MousePointerClick },
  safe_read: { label: "Read file", icon: File },
  list_dir: { label: "List directory", icon: FolderOpen },
};

// ─── Drag guard (Chromium side-panel bug workaround) ────────────────
// Blink bug: rapid repeated text drags can lose `dragend`, leaving the
// renderer's drag state stuck — afterwards ALL mouse/keyboard input to the
// panel is silently swallowed (wheel scrolling still works) until the
// document is reloaded.
//
// `-webkit-user-drag: none` does NOT prevent this: selection drags bypass it
// entirely (DragController::DraggableNode returns early with
// kDragSourceActionSelection when the press lands inside an existing
// selection, without consulting user-drag style; that style only gates
// element/link/image drags).
//
// Canceling `dragstart` is the reliable guard: MouseEventManager::TryStartDrag
// bails out before StartDrag()/DoSystemDrag(), so no browser-level drag
// session ever begins and the teardown race can't be entered. Selection and
// copy are unaffected — dragging text *out of* the panel just stops working.
// (Pasting text into the input still works: that's dragover/drop, not dragstart.)
document.addEventListener("dragstart", (e) => e.preventDefault(), true);

// Render $...$ (inline) and $$...$$ (block) math via KaTeX. nonStandard lets
// us parse $...$ even when not surrounded by spaces (AI output is often
// $E=mc^2$ glued to text). throwOnError falls back to raw text on failure.
marked.use(markedKatex({ throwOnError: false, nonStandard: true }));

// ─── DOM ────────────────────────────────────────────────────────────
const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

const messagesEl = $("messages");
const emptyState = $("emptyState");
const emptyPage = $("emptyPage");
const emptyHint = $("emptyHint");
const pendingRow = $("pendingRow");
const jumpBottom = $<HTMLButtonElement>("jumpBottom");
const chatInput = $<HTMLTextAreaElement>("chatInput");
const sendBtn = $<HTMLButtonElement>("sendBtn");
const modelChip = $<HTMLButtonElement>("modelChip");
const modelName = $("modelName");
const brand = $("brand");
const statusDot = $("statusDot");
const pageTitle = $("pageTitle");
const pageChip = $("pageChip");
const notice = $("notice");
const btnNewChat = $<HTMLButtonElement>("btnNewChat");
const btnSettings = $<HTMLButtonElement>("btnSettings");
const btnSummarize = $<HTMLButtonElement>("btnSummarize");
const btnPageDark = $<HTMLButtonElement>("btnPageDark");
const btnPageMods = $<HTMLButtonElement>("btnPageMods");

const settingsOverlay = $("settingsOverlay");
const settingsBridgeUrl = $<HTMLInputElement>("settingsBridgeUrl");
const settingsLanguage = $<HTMLInputElement>("settingsLanguage");
const settingsToken = $<HTMLInputElement>("settingsToken");
const settingsOcrUrl = $<HTMLInputElement>("settingsOcrUrl");
const modelSelect = $("modelSelect");
const modelSelectBtn = $<HTMLButtonElement>("modelSelectBtn");
const modelSelectLabel = $("modelSelectLabel");
const modelSelectMenu = $("modelSelectMenu");
const settingsSave = $<HTMLButtonElement>("settingsSave");
const settingsTest = $<HTMLButtonElement>("settingsTest");
const settingsStatus = $("settingsStatus");
const btnSettingsClose = $<HTMLButtonElement>("btnSettingsClose");
const themeSeg = $("themeSeg");

// ─── Theme (auto / light / dark) ─────────────────────────────────────
const THEME_KEY = "local:pi_theme";
type ThemePref = "auto" | "light" | "dark";
let themePref: ThemePref = "auto";
const colorSchemeQuery = window.matchMedia("(prefers-color-scheme: dark)");

function applyTheme(pref = themePref) {
  themePref = pref;
  const resolved = pref === "auto" ? (colorSchemeQuery.matches ? "dark" : "light") : pref;
  document.documentElement.dataset.theme = pref;
  document.documentElement.dataset.resolved = resolved;
  themeSeg.querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", String(b.dataset.theme === pref));
  });
}
colorSchemeQuery.addEventListener("change", () => applyTheme());
themeSeg.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-theme]");
  if (!btn) return;
  const pref = btn.dataset.theme as ThemePref;
  applyTheme(pref);
  storage.setItem(THEME_KEY, pref).catch(() => {});
});

// ─── Text size (global) ─────────────────────────────────────────────
const FONT_SCALE_KEY = "local:pi_font_scale";
const FONT_SCALE_MIN = 0.8;
const FONT_SCALE_MAX = 1.6;
let currentFontScale = 1;

function applyFontScale(scale: number) {
  currentFontScale = Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, scale));
  document.documentElement.style.setProperty("--font-scale", String(currentFontScale));
  $<HTMLButtonElement>("scalePct").textContent = `${Math.round(currentFontScale * 100)}%`;
  $<HTMLButtonElement>("scaleDown").disabled = currentFontScale <= FONT_SCALE_MIN + 0.001;
  $<HTMLButtonElement>("scaleUp").disabled = currentFontScale >= FONT_SCALE_MAX - 0.001;
}
async function loadFontScale() {
  const s = (await storage.getItem<number>(FONT_SCALE_KEY)) ?? 1;
  applyFontScale(Number(s) || 1);
}
async function saveFontScale(scale: number) {
  applyFontScale(scale);
  await storage.setItem(FONT_SCALE_KEY, currentFontScale);
}

// ─── State ──────────────────────────────────────────────────────────
let messages: ChatMessage[] = [];
let connected = false;
let isProcessing = false;
let autoScrolling = true;
let availableModels: { provider: string; modelId: string; name: string }[] = [];
let currentModel: { provider: string; modelId: string } | null = null;
let pageMods: { origin: string; count: number; applied: boolean; css: string } | null = null;
let bridgeVersion: string | undefined;
let stateError: string | undefined;

// ─── Connect to background ──────────────────────────────────────────
let port: Browser.runtime.Port | null = null;

function connectState() {
  if (port) {
    try { port.disconnect(); } catch { /* ignore */ }
  }
  try {
    port = browser.runtime.connect({ name: "state" });
    port.onMessage.addListener((msg: { type: string; state?: AppState; messageId?: string; delta?: string }) => {
      if (msg.type === "state" && msg.state) {
        updateFromState(msg.state);
      } else if (msg.type === "delta") {
        handleDelta(msg.messageId!, msg.delta!);
      }
    });
    port.onDisconnect.addListener(() => {
      port = null;
      // Reconnect after a short delay
      setTimeout(connectState, 500);
    });
  } catch (err) {
    console.error("[sidepanel] Failed to connect:", err);
    setTimeout(connectState, 2000);
  }
}

// Initialize the state connection once. Guard against script re-execution
// (e.g. WXT HMR / chunk reload) creating duplicate ports + listeners, which
// is the most likely cause of the intermittent duplicated-text bug.
// Legitimate reconnects still work: they go through the onDisconnect →
// setTimeout(connectState) path inside the function, not this top-level call.
if ((window as unknown as { __piStateConnected?: boolean }).__piStateConnected) {
  console.warn("[pi] state connection already initialized — skipping");
} else {
  (window as unknown as { __piStateConnected?: boolean }).__piStateConnected = true;
  connectState();
}

// ─── State → UI ─────────────────────────────────────────────────────
function updateFromState(state: AppState) {
  const wasConnected = connected;
  connected = state.connected;
  isProcessing = state.isProcessing;
  messages = state.messages || [];
  availableModels = state.availableModels || [];
  currentModel = state.currentModel || null;
  pageMods = state.pageMods ?? null;
  bridgeVersion = state.bridgeVersion;
  stateError = state.error;

  renderStatus();
  renderNotice(wasConnected);
  renderPageChip(state);
  renderMessages();
  renderModelChip();
  renderModelSelect();
  updatePageModsButton();
  updateComposer();
}

function renderStatus() {
  const cls = isProcessing ? "busy" : connected ? "online" : "offline";
  statusDot.className = `status-dot ${cls}`;
  brand.title = isProcessing
    ? "pi is working…"
    : connected
      ? `Bridge connected${bridgeVersion ? ` · v${bridgeVersion}` : ""}`
      : "Bridge disconnected";
}

function renderPageChip(state: AppState) {
  const ctx = state.pageContext;
  let label = "No page";
  if (ctx) {
    label = ctx.title?.trim() || (ctx.url ? safeHostname(ctx.url) : "") || "Untitled page";
  }
  pageTitle.textContent = label;
  pageChip.title = ctx?.url || label;
  emptyPage.textContent = ctx ? `Summarize, explain, or change what you're reading on ${safeHostname(ctx.url) || "this page"}.` : "Open a web page to ask about it.";
}

function safeHostname(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}

/** Slim banner: only rendered when something needs attention. */
function renderNotice(wasConnected: boolean) {
  let tone: "error" | "warning" | null = null;
  let text = "";
  let action: { label: string; onClick: () => void } | null = null;

  if (!connected) {
    if (wasConnected) {
      tone = "warning";
      text = "Reconnecting to the bridge…";
    } else {
      tone = "error";
      text = stateError || "Bridge not connected";
      action = { label: "Reconnect", onClick: () => browser.runtime.sendMessage({ type: "reconnect" }).catch(() => {}) };
    }
  }

  const sig = JSON.stringify([tone, text, action?.label]);
  if (notice.dataset.sig === sig) return;
  notice.dataset.sig = sig;
  if (!tone) {
    notice.hidden = true;
    notice.replaceChildren();
    return;
  }
  notice.hidden = false;
  notice.className = `notice ${tone}`;
  setChildren(notice,
    icon(ICONS["plug-zap"], 14, 2),
    h("span", { class: "text", title: text }, text),
    action ? h("button", { class: "btn", type: "button" }, action.label) : null,
  );
  if (action) notice.querySelector(".btn")?.addEventListener("click", action.onClick);
}

function renderModelChip() {
  const m = currentModel ? availableModels.find((x) => x.provider === currentModel!.provider && x.modelId === currentModel!.modelId) : null;
  const label = currentModel ? (m?.name && m.name !== m.modelId ? m.name : currentModel.modelId) : "No model";
  modelName.textContent = label;
  modelChip.title = connected ? "Response model — click to change" : "Connect to the bridge to pick a model";
  modelChip.disabled = !connected;
}

function updateComposer() {
  const hasText = !!chatInput.value.trim();
  const mode = isProcessing ? "stop" : "send";
  sendBtn.classList.toggle("stop", isProcessing);
  sendBtn.disabled = mode === "send" && (!connected || !hasText);
  sendBtn.title = mode === "stop" ? "Stop generating" : "Send";
  if (sendBtn.dataset.mode !== mode) {
    sendBtn.dataset.mode = mode;
    setIcon(sendBtn, mode === "stop" ? Square : ArrowUp, mode === "stop" ? 13 : 16);
  }
  emptyHint.hidden = connected || messages.length > 0;
}

// Shown in the empty state while the bridge is offline (the notice above carries the reconnect button).
emptyHint.replaceChildren("Start the bridge with ", h("code", {}, "npm run start:bridge"), " — the panel reconnects on its own.");

// ─── Handle streaming delta (tiny payload — avoids port size limits) ──
function handleDelta(messageId: string, delta: string) {
  const msg = messages.find((m) => m.id === messageId);
  if (!msg) {
    // Out of sync — fetch a fresh full state and apply it to recover.
    browser.runtime.sendMessage({ type: "get_state" }).then((s: AppState | undefined) => {
      if (s) updateFromState(s);
    }).catch(() => {});
    return;
  }
  // Ignore deltas for a message that's already been finalized by a full-state update.
  if (msg.isStreaming === false) return;
  msg.content += delta;
  const el = msgElements.get(messageId);
  if (el) {
    renderMessage(el, msg);
    if (autoScrolling) scrollToBottom();
  }
}

// ─── Render Messages (incremental — no full rebuilds) ──────────────
const msgElements = new Map<string, HTMLElement>(); // messageId → element
const expandedTools = new Set<string>(); // message ids with open details

/** Find the next DOM element that should come after the given message */
function findNextSibling(msgId: string, allMessages: ChatMessage[]): HTMLElement | null {
  const idx = allMessages.findIndex((m) => m.id === msgId);
  for (let i = idx + 1; i < allMessages.length; i++) {
    const existing = msgElements.get(allMessages[i].id);
    if (existing) return existing;
  }
  return pendingRow; // keep the pending caret + jump button last
}

function scrollToBottom() {
  requestAnimationFrame(() => { messagesEl.scrollTop = messagesEl.scrollHeight; });
}

function renderMessages() {
  const empty = messages.length === 0;
  emptyState.hidden = !empty;
  updatePendingRow();

  let hasNew = false;
  let hasStreaming = false;

  for (const msg of messages) {
    let el = msgElements.get(msg.id);
    if (!el) {
      el = document.createElement("div");
      el.dataset.id = msg.id;
      messagesEl.insertBefore(el, findNextSibling(msg.id, messages));
      msgElements.set(msg.id, el);
      hasNew = true;
    }
    renderMessage(el, msg);
    if (msg.isStreaming) hasStreaming = true;
  }

  // Remove stale elements (messages that were removed)
  for (const [id, el] of msgElements) {
    if (!messages.find((m) => m.id === id)) {
      el.remove();
      msgElements.delete(id);
      expandedTools.delete(id);
      expandedReasoning.delete(id);
      collapsedReasoning.delete(id);
    }
  }

  if (autoScrolling || hasNew || hasStreaming) scrollToBottom();
  updateJumpButton();
}

function renderMessage(el: HTMLElement, msg: ChatMessage) {
  if (msg.role === "tool") {
    renderToolRow(el, msg);
    return;
  }
  if (msg.role === "reasoning") {
    renderReasoning(el, msg);
    return;
  }
  const cls = `msg ${msg.role}${msg.tone ? ` ${msg.tone}` : ""}${msg.isStreaming ? " streaming" : ""}`;
  if (el.className !== cls) el.className = cls;
  if (msg.isStreaming) {
    el.innerHTML = `<div class="md">${renderContentSimple(msg.content)}</div>`;
    el.dataset.rendered = "";
  } else if (!el.dataset.rendered) {
    el.innerHTML = `<div class="md">${renderContentFull(msg.content)}</div>`;
    el.dataset.rendered = "1";
  }
}

/** Bare caret where the answer will appear, until the model emits anything. */
function updatePendingRow() {
  const hasStreamingText = messages.some((m) => m.isStreaming && m.content && (m.role === "assistant" || m.role === "reasoning"));
  const hasRunningTool = messages.some((m) => m.tool?.status === "running");
  pendingRow.hidden = !(isProcessing && !hasStreamingText && !hasRunningTool);
}

function updateJumpButton() {
  jumpBottom.hidden = autoScrolling || messages.length === 0;
}

// ─── Reasoning ("thinking") blocks ────────────────────────────────
// Expanded while the model is thinking, auto-collapsed to a one-line summary once done.
// The two sets record explicit user toggles so they survive re-renders.
const expandedReasoning = new Set<string>(); // opened by the user (kept open after it finishes)
const collapsedReasoning = new Set<string>(); // closed by the user while still streaming

function isReasoningExpanded(msg: ChatMessage): boolean {
  return msg.isStreaming ? !collapsedReasoning.has(msg.id) : expandedReasoning.has(msg.id);
}

function renderReasoning(el: HTMLElement, msg: ChatMessage) {
  const expanded = isReasoningExpanded(msg);
  const sig = JSON.stringify([msg.isStreaming, expanded, msg.isStreaming ? msg.content.length : msg.content, msg.thinking?.durationMs]);
  if (el.dataset.sig === sig) return;
  el.dataset.sig = sig;

  // Build the shell once, then update in place so the pulsing dots don't restart on every delta.
  if (!el.firstElementChild) {
    el.append(
      h("button", { class: "reasoning-toggle", type: "button", "aria-expanded": "false" },
        h("span", { class: "reasoning-icon" }, icon(Brain, 14, 2)),
        h("span", { class: "reasoning-label" }),
        h("span", { class: "dots reasoning-dots" }, h("i"), h("i"), h("i")),
        h("span", { class: "reasoning-caret" }, icon(ChevronDown, 14, 2)),
      ),
      h("div", { class: "reasoning-body" }),
    );
  }
  const label = el.querySelector<HTMLElement>(".reasoning-label")!;
  const body = el.querySelector<HTMLElement>(".reasoning-body")!;
  const d = msg.thinking?.durationMs;
  label.textContent = msg.isStreaming ? "Thinking" : d !== undefined ? `Thought for ${formatDuration(d)}` : "Thought process";
  el.className = `msg reasoning${msg.isStreaming ? " streaming" : ""}${expanded ? " expanded" : ""}`;
  (el.firstElementChild as HTMLElement).setAttribute("aria-expanded", String(expanded));
  if (msg.isStreaming) {
    body.innerHTML = `<div class="md">${renderContentSimple(msg.content)}</div>`;
    el.dataset.rendered = "";
  } else if (!el.dataset.rendered) {
    body.innerHTML = `<div class="md">${renderContentFull(msg.content)}</div>`;
    el.dataset.rendered = "1";
  }
}

// ─── Tool call rows ─────────────────────────────────────────────────
function renderToolRow(el: HTMLElement, msg: ChatMessage) {
  let t = msg.tool;
  if (!t) {
    // Rows persisted by older versions were plain text like "🔧 read_page_content…".
    const name = msg.content.replace(/^[^\w]+\s*/, "").replace(/…$/, "").trim();
    t = { name: name || "tool", status: "done", startedAt: msg.timestamp };
  }
  const expanded = expandedTools.has(msg.id);
  // A running tool that streams output (e.g. PDF OCR) shows it live, expanded, until it finishes.
  const live = t.status === "running" && !!t.result;
  const sig = JSON.stringify([t.name, t.status, t.args, t.result, t.imageCount, t.durationMs, expanded]);
  if (el.dataset.sig === sig) return;
  el.dataset.sig = sig;

  const meta = TOOL_META[t.name] ?? mcpToolMeta(t.name) ?? { label: humanize(t.name), icon: Wrench };
  const summary = summarizeArgs(t.name, t.args ?? {});
  // The lead icon doubles as status: spinner while running, alert on error, else the tool's glyph.
  const lead = t.status === "running" ? LoaderCircle : t.status === "error" ? CircleAlert : meta.icon;

  el.className = `msg tool ${t.status}${expanded || live ? " expanded" : ""}`;
  // Keep the live view pinned to the newest text unless the user scrolled up to read.
  const oldLive = el.querySelector<HTMLElement>(".tool-live");
  const stickToBottom = !oldLive || oldLive.scrollHeight - oldLive.scrollTop - oldLive.clientHeight < 24;
  setChildren(el,
    h("div", { class: "tool-row", role: "button", tabindex: "0", "aria-expanded": String(expanded) },
      h("span", { class: "tool-status" }, icon(lead, 14, 2)),
      h("span", { class: "tool-label" }, meta.label),
      summary ? h("span", { class: "tool-arg", title: summary }, summary) : null,
      t.durationMs !== undefined ? h("span", { class: "tool-dur" }, formatDuration(t.durationMs)) : null,
      h("span", { class: "tool-caret" }, icon(ChevronDown, 14, 2)),
    ),
    expanded || live
      ? h("div", { class: "tool-details" },
          expanded && t.args && Object.keys(t.args).length
            ? h("div", { class: "tool-section" },
                h("div", { class: "tool-section-title" }, "Input"),
                h("pre", {}, JSON.stringify(t.args, null, 2)))
            : null,
          live
            ? h("div", { class: "tool-section live" },
                h("div", { class: "tool-section-title" }, "Live output"),
                h("pre", { class: "tool-live" }, t.result))
            : null,
          t.status !== "running"
            ? h("div", { class: "tool-section result" },
                h("div", { class: "tool-section-title" }, t.status === "error" ? "Error" : "Result"),
                h("pre", {}, (t.result || "(no output)") + (t.imageCount ? `\n[${t.imageCount} image${t.imageCount > 1 ? "s" : ""} sent to the model]` : "")))
            : null,
        )
      : null,
  );
  const liveEl = el.querySelector<HTMLElement>(".tool-live");
  if (liveEl && stickToBottom) liveEl.scrollTop = liveEl.scrollHeight;
}

/** `mcp__<server>__<tool>` (pi's naming for MCP tools) → "server · tool". */
function mcpToolMeta(name: string): { label: string; icon: IconNode } | null {
  const m = /^mcp__([\w-]+)__([\w-]+)$/.exec(name);
  if (!m) return null;
  return { label: `${m[1]} · ${m[2].replace(/_/g, " ")}`, icon: Plug };
}

function humanize(name: string): string {
  return name.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)}s`;
}

/** One-line description of what a tool was called with. */
function summarizeArgs(name: string, args: Record<string, unknown>): string {
  const s = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
  const list = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).map(s).join(", ") : s(v));
  const oneLine = (v: string) => { const line = v.trim().split("\n")[0] ?? ""; return v.trim().includes("\n") ? `${line} …` : line; };
  switch (name) {
    case "navigate_to_url": return s(args.url);
    case "read_element_styles":
    case "click_element": return s(args.selector) + (args.text ? ` · “${s(args.text)}”` : "");
    case "modify_page_style": return s(args.selector);
    case "safe_read":
    case "list_dir": return s(args.path);
    case "modify_page_css": return typeof args.css === "string" ? oneLine(args.css) : "";
    case "inject_script": return typeof args.code === "string" ? oneLine(args.code) : "";
    case "highlight_elements":
    case "remove_elements": return list(args.selectors);
    case "toggle_dark_mode": return args.enable === undefined ? "" : args.enable ? "on" : "off";
    default: {
      const keys = Object.keys(args);
      if (!keys.length) return "";
      return keys.map((k) => `${k}=${s(args[k])}`).join(" ");
    }
  }
}

messagesEl.addEventListener("click", (e) => {
  const target = e.target as HTMLElement;
  const reasoningToggle = target.closest<HTMLElement>(".reasoning-toggle");
  if (reasoningToggle) {
    const id = reasoningToggle.closest<HTMLElement>(".msg")?.dataset.id;
    const msg = messages.find((m) => m.id === id);
    const el = msgElements.get(id ?? "");
    if (msg && el && id) {
      if (isReasoningExpanded(msg)) {
        collapsedReasoning.add(id);
        expandedReasoning.delete(id);
      } else {
        collapsedReasoning.delete(id);
        expandedReasoning.add(id);
      }
      el.dataset.sig = "";
      renderReasoning(el, msg);
    }
    return;
  }
  const row = target.closest<HTMLElement>(".tool-row");
  if (row) {
    const id = row.closest<HTMLElement>(".msg")?.dataset.id;
    if (!id) return;
    if (expandedTools.has(id)) expandedTools.delete(id); else expandedTools.add(id);
    const msg = messages.find((m) => m.id === id);
    const el = msgElements.get(id);
    if (msg && el) { el.dataset.sig = ""; renderToolRow(el, msg); }
    return;
  }
  const chip = target.closest<HTMLButtonElement>(".chip");
  if (chip && !chip.disabled) {
    const prompt = chip.dataset.prompt;
    if (prompt === "__summarize__") summarize();
    else if (prompt) sendPrompt(prompt);
    return;
  }
});
messagesEl.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  const row = (e.target as HTMLElement).closest<HTMLElement>(".tool-row");
  if (row) { e.preventDefault(); row.click(); }
});

// ─── Markdown renderers ────────────────────────────────────────────
/** Streaming: fast regex renderer that tolerates truncated Markdown. */
function renderContentSimple(text: string): string {
  if (!text) return "";
  // Fenced code goes into a stash first (closed *or* still-open while streaming), so the
  // paragraph/line-break passes below can never mangle newlines inside a block.
  const blocks: string[] = [];
  const stash = (html: string) => `\u0000${blocks.push(html) - 1}\u0000`;
  let html = text.replace(/```(\w*)\n([\s\S]*?)(?:```|$)/g, (_m, _lang: string, code: string) =>
    stash(`<pre><code>${escapeHtml(code.replace(/\n$/, ""))}</code></pre>`),
  );
  html = html.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  html = html.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
  html = html.replace(/^- (.+)$/gm, "<li>$1</li>");
  html = html.replace(/((?:<li>.*<\/li>\n?)+)/g, "<ul>$1</ul>");
  html = html.replace(/\n\n/g, "</p><p>").replace(/\n/g, "<br>");
  html = html.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => blocks[Number(i)]);
  return `<p>${html}</p>`;
}

/** Finished: full Markdown (GFM + KaTeX), parsed once. */
function renderContentFull(text: string): string {
  if (!text) return "";
  try {
    marked.setOptions({ breaks: true, gfm: true });
    // Tables get their own scroll container so narrow panels scroll them instead of
    // squeezing columns (a `display:block` + `max-width` table still re-wraps its cells).
    return (marked.parse(text) as string)
      .replace(/<table>/g, '<div class="table-wrap"><table>')
      .replace(/<\/table>/g, "</table></div>");
  } catch {
    return renderContentSimple(text);
  }
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// ─── Actions ────────────────────────────────────────────────────────
function sendPrompt(text: string) {
  if (!text || !connected || isProcessing) return;
  browser.runtime.sendMessage({ type: "prompt", message: text }).catch(() => {});
}

function sendMessage() {
  const text = chatInput.value.trim();
  if (!text) return;
  chatInput.value = "";
  autoResizeInput();
  sendPrompt(text);
  updateComposer();
}

function autoResizeInput() {
  // Chrome lays the side panel out at a tiny width first. A wrapped placeholder counts toward a
  // textarea's scrollHeight, which used to inflate the first measurement to the 160px cap and
  // stick until the user typed. Measure with the placeholder removed and the box collapsed so
  // only the real value decides the height.
  const placeholder = chatInput.placeholder;
  chatInput.placeholder = "";
  chatInput.style.height = "0px";
  const content = chatInput.scrollHeight;
  chatInput.placeholder = placeholder;
  chatInput.style.height = Math.min(Math.max(content, 30), 160) + "px";
}
// Re-measure when the panel is resized (text re-wraps) and once web fonts are ready.
window.addEventListener("resize", autoResizeInput);
document.fonts?.ready.then(autoResizeInput).catch(() => {});

function summarize() {
  if (!connected || isProcessing) return;
  browser.runtime.sendMessage({ type: "summarize" }).catch(() => {});
}

chatInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});
chatInput.addEventListener("input", () => {
  autoResizeInput();
  updateComposer();
});

sendBtn.addEventListener("click", () => {
  if (isProcessing) {
    browser.runtime.sendMessage({ type: "abort" }).catch(() => {});
  } else {
    sendMessage();
  }
});

btnSummarize.addEventListener("click", summarize);
btnSummarize.disabled = false;

btnPageDark.addEventListener("click", async () => {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) {
    await browser.tabs.sendMessage(tab.id, {
      type: "execute_tool",
      toolCallId: "sidepanel-dark",
      toolName: "toggle_dark_mode",
      args: {},
    }).catch(() => {});
  }
});

btnNewChat.addEventListener("click", () => {
  if (messages.length && !confirm("Start a new chat? The current conversation will be cleared.")) return;
  browser.runtime.sendMessage({ type: "clear_messages" }).catch(() => {});
});

// Page styles (header button): single click toggles the saved CSS on/off.
btnPageMods.addEventListener("click", () => {
  browser.runtime.sendMessage({ type: "toggle_page_mods", action: "toggle" }).catch(() => {});
});

function updatePageModsButton() {
  const desc = $("pageModsDesc");
  const preview = $("pageModsPreview");
  const toggleBtn = $<HTMLButtonElement>("pageModsToggle");
  const revertBtn = $<HTMLButtonElement>("pageModsRevert");
  const pm = pageMods;
  if (!pm || pm.count === 0) {
    btnPageMods.disabled = true;
    btnPageMods.classList.remove("on");
    btnPageMods.title = pm ? "No page styles saved for this site" : "Open a web page to manage its styles";
    desc.textContent = pm ? `No saved CSS for ${pm.origin}.` : "Open a web page to manage its styles.";
    preview.classList.remove("has-content");
    preview.textContent = "";
    toggleBtn.disabled = true;
    revertBtn.disabled = true;
    return;
  }
  btnPageMods.disabled = false;
  btnPageMods.classList.toggle("on", pm.applied);
  btnPageMods.title = pm.applied ? `Page styles on · ${pm.origin} — click to turn off` : `Page styles off · ${pm.origin} — click to turn on`;
  desc.textContent = `${pm.applied ? "Applied" : "Disabled"} · ${pm.origin}`;
  preview.textContent = pm.css.slice(0, 2000) + (pm.css.length > 2000 ? "\n…" : "");
  preview.classList.add("has-content");
  toggleBtn.disabled = false;
  toggleBtn.textContent = pm.applied ? "Turn off" : "Turn on";
  revertBtn.disabled = false;
}

$<HTMLButtonElement>("pageModsToggle").addEventListener("click", () => {
  browser.runtime.sendMessage({ type: "toggle_page_mods", action: "toggle" }).catch(() => {});
});

// Revert with double-click confirmation (button turns red, must click again).
let revertConfirmTimer: ReturnType<typeof setTimeout> | null = null;
$<HTMLButtonElement>("pageModsRevert").addEventListener("click", () => {
  const btn = $<HTMLButtonElement>("pageModsRevert");
  if (!btn.classList.contains("confirm")) {
    btn.classList.add("confirm");
    btn.textContent = "Click again to delete";
    revertConfirmTimer = setTimeout(() => {
      btn.classList.remove("confirm");
      btn.textContent = "Revert";
    }, 3000);
    return;
  }
  clearTimeout(revertConfirmTimer ?? undefined);
  btn.classList.remove("confirm");
  btn.textContent = "Revert";
  browser.runtime.sendMessage({ type: "revert_page_mods" }).catch(() => {});
});

// ─── Settings sheet ─────────────────────────────────────────────────
let pendingModelValue = ""; // "provider/modelId" while a switch is in flight

function modelLabel(m: { provider: string; modelId: string; name: string }): string {
  return m.name && m.name !== m.modelId ? m.name : m.modelId;
}

function renderModelSelect() {
  const cur = currentModel ? `${currentModel.provider}/${currentModel.modelId}` : "";
  if (!availableModels.length) {
    modelSelectBtn.disabled = true;
    modelSelectLabel.textContent = connected
      ? "No models found — check pi auth, or restart the bridge"
      : "— connect to load models —";
    modelSelect.classList.remove("open");
    modelSelectMenu.replaceChildren();
    return;
  }
  modelSelectBtn.disabled = false;
  const curModel = availableModels.find((m) => `${m.provider}/${m.modelId}` === cur);
  modelSelectLabel.textContent = curModel ? modelLabel(curModel) : "Select a model…";
  modelSelectMenu.replaceChildren(...availableModels.map((m) => {
    const v = `${m.provider}/${m.modelId}`;
    return h("button", { type: "button", class: `model-select-opt${v === cur ? " current" : ""}`, role: "option", "data-value": v, "aria-selected": String(v === cur) },
      h("span", { class: "name" }, modelLabel(m)),
      h("span", { class: "prov" }, m.provider),
      icon(Check, 14, 2),
    );
  }));
  // A pending switch just landed — confirm it in the status line.
  if (pendingModelValue && cur === pendingModelValue) {
    pendingModelValue = "";
    setSettingsStatus("Model switched", "ok");
  }
}

function setSettingsStatus(text: string, cls: "" | "ok" | "err" = "") {
  settingsStatus.textContent = text;
  settingsStatus.className = `sheet-status${cls ? ` ${cls}` : ""}`;
}

async function openSettings() {
  settingsBridgeUrl.value = (await storage.getItem<string>("local:pi_bridge_url")) ?? "ws://127.0.0.1:18731";
  settingsToken.value = (await storage.getItem<string>("local:pi_bridge_token")) ?? "";
  settingsLanguage.value = (await storage.getItem<string>("local:pi_language")) ?? "auto";
  settingsOcrUrl.value = (await storage.getItem<string>("local:pi_ocr_url")) ?? "";
  renderModelSelect();
  // Ask the bridge for a fresh model list while the panel is open.
  browser.runtime.sendMessage({ type: "refresh_models" }).catch(() => {});
  setSettingsStatus("");
  settingsOverlay.classList.add("open");
}
function closeSettings() {
  settingsOverlay.classList.remove("open");
  modelSelect.classList.remove("open");
}

btnSettings.addEventListener("click", openSettings);
modelChip.addEventListener("click", openSettings);
btnSettingsClose.addEventListener("click", closeSettings);

$<HTMLButtonElement>("scaleDown").addEventListener("click", () => saveFontScale(currentFontScale - 0.1));
$<HTMLButtonElement>("scaleUp").addEventListener("click", () => saveFontScale(currentFontScale + 0.1));
$<HTMLButtonElement>("scalePct").addEventListener("click", () => saveFontScale(1));

settingsOverlay.addEventListener("click", (e) => {
  if (e.target === settingsOverlay) closeSettings();
});

// Custom model dropdown interactions (native <select> popups are unreliable in side panels)
modelSelectBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  if (modelSelectBtn.disabled) return;
  modelSelect.classList.toggle("open");
});
modelSelectMenu.addEventListener("click", (e) => {
  const opt = (e.target as HTMLElement).closest<HTMLElement>(".model-select-opt");
  if (!opt) return;
  modelSelect.classList.remove("open");
  const value = opt.dataset.value ?? "";
  const slash = value.indexOf("/");
  const provider = value.slice(0, slash);
  const modelId = value.slice(slash + 1);
  pendingModelValue = value;
  modelSelectLabel.textContent = opt.querySelector(".name")?.textContent ?? value;
  browser.runtime.sendMessage({ type: "set_model", provider, modelId }).catch(() => {});
  setSettingsStatus("Switching model…");
});
document.addEventListener("click", (e) => {
  if (!(e.target as HTMLElement).closest(".model-select")) modelSelect.classList.remove("open");
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (modelSelect.classList.contains("open")) modelSelect.classList.remove("open");
  else if (settingsOverlay.classList.contains("open")) closeSettings();
});

settingsSave.addEventListener("click", async () => {
  await storage.setItem("local:pi_bridge_url", settingsBridgeUrl.value.trim());
  await storage.setItem("local:pi_bridge_token", settingsToken.value.trim());
  const lang = settingsLanguage.value.trim() || "auto";
  await storage.setItem("local:pi_language", lang);
  const ocrUrl = settingsOcrUrl.value.trim();
  await storage.setItem("local:pi_ocr_url", ocrUrl);
  browser.runtime.sendMessage({ type: "set_language", language: lang }).catch(() => {});
  browser.runtime.sendMessage({ type: "set_ocr_url", url: ocrUrl }).catch(() => {});
  browser.runtime.sendMessage({ type: "reconnect" }).catch(() => {});
  setSettingsStatus("Saved — reconnecting…", "ok");
  setTimeout(closeSettings, 800);
});

settingsTest.addEventListener("click", async () => {
  const url = settingsBridgeUrl.value.trim();
  setSettingsStatus("Connecting…");
  try {
    const ws = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => { ws.close(); resolve(); };
      ws.onerror = () => reject(new Error("Connection failed"));
      setTimeout(() => reject(new Error("Timeout")), 3000);
    });
    setSettingsStatus("Connection successful", "ok");
  } catch (err) {
    setSettingsStatus((err as Error).message, "err");
  }
});

// ─── Scrolling ──────────────────────────────────────────────────────
messagesEl.addEventListener("scroll", () => {
  const threshold = 30;
  autoScrolling = (messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight) < threshold;
  updateJumpButton();
});
jumpBottom.addEventListener("click", () => {
  autoScrolling = true;
  scrollToBottom();
  updateJumpButton();
});

// ─── Init ───────────────────────────────────────────────────────────
hydrateIcons();
$("brandMark").appendChild(icon(Pi, 15, 2.25));
applyTheme();
storage.getItem<string>(THEME_KEY).then((pref) => {
  if (pref === "auto" || pref === "light" || pref === "dark") applyTheme(pref);
}).catch(() => {});
loadFontScale();
autoResizeInput();
updateComposer();
chatInput.focus();
