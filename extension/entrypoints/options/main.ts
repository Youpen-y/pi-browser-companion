/** Options page: bridge connection settings. Mirrors the side panel's settings sheet. */
import "./style.css";
import { createElement, Pi, type IconNode } from "lucide";
import { storage } from "wxt/utils/storage";
import { browser } from "wxt/browser";

const STORE = {
  url: "local:pi_bridge_url",
  token: "local:pi_bridge_token",
  ocrUrl: "local:pi_ocr_url",
  theme: "local:pi_theme",
} as const;

const bridgeUrl = document.getElementById("bridgeUrl") as HTMLInputElement;
const bridgeToken = document.getElementById("bridgeToken") as HTMLInputElement;
const ocrUrlInput = document.getElementById("ocrUrl") as HTMLInputElement;
const statusDot = document.getElementById("statusDot") as HTMLElement;
const statusText = document.getElementById("statusText") as HTMLElement;
const statusLine = document.getElementById("statusLine") as HTMLElement;
const btnSave = document.getElementById("btnSave") as HTMLButtonElement;
const btnTest = document.getElementById("btnTest") as HTMLButtonElement;

// ─── Icons ──────────────────────────────────────────────────────────
function icon(node: IconNode, size = 16, strokeWidth = 1.75): SVGSVGElement {
  const svg = createElement(node) as unknown as SVGSVGElement;
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("stroke-width", String(strokeWidth));
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("icon");
  return svg;
}
document.querySelectorAll<HTMLElement>("[data-icon]").forEach((el) => {
  // The options page only needs the brand glyph; keep it explicit rather than shipping a name map.
  el.appendChild(icon(Pi, Number(el.dataset.iconSize) || 16, Number(el.dataset.iconStroke) || 1.75));
});

// ─── Theme (follows the side panel's preference) ────────────────────
const colorSchemeQuery = window.matchMedia("(prefers-color-scheme: dark)");
function applyTheme(pref: string) {
  const resolved = pref === "light" || pref === "dark" ? pref : colorSchemeQuery.matches ? "dark" : "light";
  document.documentElement.dataset.resolved = resolved;
}
colorSchemeQuery.addEventListener("change", () => applyTheme(document.documentElement.dataset.theme ?? "auto"));
storage.getItem<string>(STORE.theme).then((pref) => {
  document.documentElement.dataset.theme = pref ?? "auto";
  applyTheme(pref ?? "auto");
}).catch(() => applyTheme("auto"));

// ─── Settings ───────────────────────────────────────────────────────
async function load() {
  bridgeUrl.value = (await storage.getItem<string>(STORE.url)) ?? "ws://127.0.0.1:18731";
  bridgeToken.value = (await storage.getItem<string>(STORE.token)) ?? "";
  ocrUrlInput.value = (await storage.getItem<string>(STORE.ocrUrl)) ?? "";
}

function setStatus(text: string, cls: "" | "ok" | "err" = "") {
  statusLine.textContent = text;
  statusLine.className = `status-line${cls ? ` ${cls}` : ""}`;
}

async function save() {
  await storage.setItem(STORE.url, bridgeUrl.value.trim());
  await storage.setItem(STORE.token, bridgeToken.value.trim());
  await storage.setItem(STORE.ocrUrl, ocrUrlInput.value.trim());
  // The OCR URL is applied live via the background page; no reconnect needed,
  // but a bridge restart also picks it up from storage on connect.
  browser.runtime.sendMessage({ type: "set_ocr_url", url: ocrUrlInput.value.trim() }).catch(() => {});
  browser.runtime.sendMessage({ type: "reconnect" }).catch(() => {});
  setStatus("Saved — reconnecting…", "ok");
  setTimeout(checkState, 1500);
}

async function testConnection() {
  const url = bridgeUrl.value.trim();
  setStatus("Connecting…");
  try {
    const ws = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => { ws.close(); resolve(); };
      ws.onerror = () => reject(new Error("Connection failed"));
      setTimeout(() => reject(new Error("Timeout")), 3000);
    });
    setStatus("Connection successful", "ok");
  } catch (err) {
    setStatus((err as Error).message, "err");
  }
}

async function checkState() {
  try {
    const state = await browser.runtime.sendMessage({ type: "get_state" });
    if (state?.connected) {
      statusDot.className = "status-dot connected";
      statusText.textContent = `Connected${state.bridgeVersion ? ` · bridge v${state.bridgeVersion}` : ""}`;
    } else {
      statusDot.className = "status-dot disconnected";
      statusText.textContent = "Not connected";
    }
  } catch {
    statusDot.className = "status-dot disconnected";
    statusText.textContent = "Not connected";
  }
}

btnSave.addEventListener("click", save);
btnTest.addEventListener("click", testConnection);

load();
checkState();
