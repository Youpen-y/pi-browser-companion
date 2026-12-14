/**
 * Shared types for the pi Browser Extension
 */

// ─── Bridge Protocol ────────────────────────────────────────────────────

export interface PageContext {
  url: string;
  title: string;
  content?: string;
  textContent?: string;
  excerpt?: string;
  byline?: string;
  length?: number;
  extractedAt: number;
  selection?: string;
  viewport?: { width: number; height: number };
  meta?: Record<string, string>;
  /** The largest images on the page (photos, screenshots…), biggest first — the agent can OCR them with `ocr_image`. */
  images?: PageInfo[];
}

/** An image on the page worth telling the agent about. */
export interface PageInfo {
  /** Absolute image URL. */
  src: string;
  alt?: string;
  width: number;
  height: number;
}

export type BridgeToExtension =
  | { type: "auth_ok"; sessionId: string; bridgeVersion: string }
  | { type: "auth_error"; message: string }
  | { type: "response"; command: string; success: boolean; error?: string; data?: unknown }
  | { type: "agent_start" }
  | { type: "agent_end" }
  | { type: "turn_start" }
  | { type: "turn_end" }
  | { type: "message_delta"; delta: string }
  | { type: "message_update"; assistantMessageEvent: AssistantMessageEvent }
  | { type: "tool_call"; toolCallId: string; toolName: string; args: Record<string, unknown> }
  | { type: "tool_execution_start"; toolCallId: string; toolName: string; args: Record<string, unknown> }
  /** Progress of a running tool (e.g. OCR text streaming in). UI-only; the end event carries the real result. */
  | { type: "tool_execution_update"; toolCallId: string; toolName: string; result: ToolResultSummary }
  /** A tool finished. `result` is a UI-safe summary (text truncated, images counted). */
  | { type: "tool_execution_end"; toolCallId: string; toolName: string; isError: boolean; durationMs?: number; result: ToolResultSummary }
  | { type: "models"; models: ModelInfo[]; current: { provider: string; modelId: string } | null }
  | { type: "error"; code: string; message: string };

/** Minimal model descriptor for the settings model picker. */
export interface ModelInfo {
  provider: string;
  modelId: string;
  name: string;
}

export type AssistantMessageEvent =
  | { type: "start" }
  | { type: "text_start"; contentIndex: number; partial: unknown }
  | { type: "text_delta"; contentIndex: number; delta: string; partial: { text: string } }
  | { type: "text_end"; contentIndex: number; content: string }
  | { type: "thinking_start"; contentIndex: number }
  | { type: "thinking_delta"; contentIndex: number; delta: string }
  | { type: "thinking_end"; contentIndex: number; thinking: string }
  | { type: "toolcall_start"; contentIndex: number; toolCall: { id: string; name: string } }
  | { type: "toolcall_delta"; contentIndex: number; delta: string }
  | { type: "toolcall_end"; contentIndex: number; toolCall: { id: string; name: string; arguments: string } }
  | { type: "done"; reason: "stop" | "length" | "toolUse" | "end_turn" }
  | { type: "error"; reason: "aborted" | "error" };

export interface ToolResultContent {
  type: "text";
  text: string;
}

/** UI-facing summary of a finished tool call (built by the bridge). */
export interface ToolResultSummary {
  /** Joined text blocks, truncated to a display-friendly length. */
  text: string;
  /** Number of image blocks in the full result (not forwarded to the UI). */
  imageCount: number;
}

// ─── Chat State ─────────────────────────────────────────────────────────

/** Lifecycle of a single tool call, for the activity rows in the panel. */
export interface ToolCallInfo {
  name: string;
  args?: Record<string, unknown>;
  status: "running" | "done" | "error";
  /** UI-safe result text: while running, the tool's live output so far (if it streams any); when finished, the final summary. */
  result?: string;
  imageCount?: number;
  startedAt: number;
  durationMs?: number;
}

/** Timing for a model reasoning ("thinking") block. */
export interface ThinkingInfo {
  startedAt: number;
  /** Set when the block finished; absent while streaming. */
  durationMs?: number;
}

export interface ChatMessage {
  id: string;
  /** `reasoning` = the model's visible thinking (collapsible in the UI). */
  role: "user" | "assistant" | "system" | "tool" | "reasoning";
  content: string;
  timestamp: number;
  isStreaming?: boolean;
  /** Links a tool message back to the SDK tool call it describes. */
  toolCallId?: string;
  /** Structured info for `role: "tool"` messages. */
  tool?: ToolCallInfo;
  /** Timing for `role: "reasoning"` messages. */
  thinking?: ThinkingInfo;
  /** Visual tone for `role: "system"` messages. */
  tone?: "info" | "warning" | "error";
}

export interface AppState {
  connected: boolean;
  pageContext: PageContext | null;
  messages: ChatMessage[];
  isProcessing: boolean;
  bridgeVersion?: string;
  error?: string;
  /** Page style mods for the current tab's origin (null = unknown/loading). */
  pageMods: PageModsStatus | null;
  /** Reply language preference ("auto" = follow user/page language). */
  language: string;
  /** Models with auth configured (fetched from the bridge for the picker). */
  availableModels: ModelInfo[];
  /** Currently active model, or null when unknown/not connected. */
  currentModel: { provider: string; modelId: string } | null;
}

export interface PageModsStatus {
  /** Current origin (e.g. "https://github.com"). */
  origin: string;
  /** Whether any CSS is saved for this origin. */
  count: number;
  /** Whether the saved CSS is currently applied to the DOM. */
  applied: boolean;
  /** The full CSS snapshot (empty string if none). */
  css: string;
}

/** Page mods stored per-origin in local:pi_page_css. */
export interface StoredPageMods {
  css: string;
  applied: boolean;
  updatedAt: number;
}

// ─── Storage Keys ───────────────────────────────────────────────────────

export const STORAGE_KEYS = {
  BRIDGE_URL: "pi_bridge_url",
  BRIDGE_TOKEN: "pi_bridge_token",
  LANGUAGE: "pi_language",
} as const;
