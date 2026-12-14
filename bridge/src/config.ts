/**
 * Bridge Service Configuration
 */

export interface BridgeConfig {
  /** WebSocket server port (default: 18731) */
  port: number;
  /** Host to bind (default: "127.0.0.1") */
  host: string;
  /** Authentication token (optional, set via PI_CHROME_TOKEN env) */
  authToken?: string;
  /** pi agent dir (default: ~/.pi/agent) */
  agentDir?: string;
  /** Default model provider */
  defaultProvider?: string;
  /** Default model ID */
  defaultModel?: string;
  /** Default thinking level */
  defaultThinkingLevel?: string;
  /** Session storage directory */
  sessionDir?: string;
  /**
   * MCP servers (from the agent dir's mcp.json and a trusted project's .pi/mcp.json) the agent may
   * use, like the pi CLI: "all" (default), a list of server names, or "off". The system prompt only
   * lets the agent call them on the user's request — a page cannot ask for them.
   */
  mcpServers: string[] | "all" | "off";
  /** Max page context length in characters (default: 50000) */
  maxPageContextLength: number;
  /** Log level: "debug" | "info" | "warn" | "error" */
  logLevel: string;
  /**
   * How PDF pages are read (default "auto"): pages with a text layer are taken
   * straight from it (fast, exact) and only pages without one (scans, photos)
   * are rendered and OCR'd; "ocr" renders and OCRs every page regardless.
   */
  pdfMode: "ocr" | "auto";
}

import { getAgentDir } from "@earendil-works/pi-coding-agent";

const DEFAULT_CONFIG: BridgeConfig = {
  port: 18731,
  host: "127.0.0.1",
  agentDir: getAgentDir(),
  maxPageContextLength: 50_000,
  logLevel: "info",
  mcpServers: "all",
  pdfMode: "auto",
};

/** unset or `auto` → "auto" · `PI_CHROME_PDF_MODE=ocr` → "ocr" */
export function parsePdfMode(raw: string | undefined): "ocr" | "auto" {
  return raw?.trim().toLowerCase() === "ocr" ? "ocr" : "auto";
}

/** unset → "all" · `PI_CHROME_MCP=off` (or none/false/0) → "off" · `PI_CHROME_MCP=a,b` → ["a","b"] */
export function parseMcpServers(raw: string | undefined): string[] | "all" | "off" {
  const value = raw?.trim().toLowerCase();
  if (!value || value === "all" || value === "*") return "all";
  if (["off", "none", "disabled", "false", "0"].includes(value)) return "off";
  return [...new Set(value.split(",").map((n) => n.trim()).filter(Boolean))];
}

export function loadConfig(overrides?: Partial<BridgeConfig>): BridgeConfig {
  return {
    ...DEFAULT_CONFIG,
    port: parseInt(process.env.PI_CHROME_PORT ?? "", 10) || DEFAULT_CONFIG.port,
    host: process.env.PI_CHROME_HOST ?? DEFAULT_CONFIG.host,
    authToken: process.env.PI_CHROME_TOKEN ?? DEFAULT_CONFIG.authToken,
    agentDir: process.env.PI_AGENT_DIR ?? DEFAULT_CONFIG.agentDir,
    defaultProvider: process.env.PI_CHROME_PROVIDER ?? DEFAULT_CONFIG.defaultProvider,
    defaultModel: process.env.PI_CHROME_MODEL ?? DEFAULT_CONFIG.defaultModel,
    defaultThinkingLevel: process.env.PI_CHROME_THINKING ?? DEFAULT_CONFIG.defaultThinkingLevel,
    sessionDir: process.env.PI_CHROME_SESSION_DIR ?? DEFAULT_CONFIG.sessionDir,
    maxPageContextLength:
      parseInt(process.env.PI_CHROME_MAX_CONTEXT ?? "", 10) || DEFAULT_CONFIG.maxPageContextLength,
    logLevel: process.env.PI_CHROME_LOG_LEVEL ?? DEFAULT_CONFIG.logLevel,
    mcpServers: parseMcpServers(process.env.PI_CHROME_MCP) ?? DEFAULT_CONFIG.mcpServers,
    pdfMode: parsePdfMode(process.env.PI_CHROME_PDF_MODE),
    ...overrides,
  };
}
