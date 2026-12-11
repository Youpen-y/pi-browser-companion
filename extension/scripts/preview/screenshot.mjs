/**
 * Screenshots the preview panel (see make-preview.mjs) with headless Chrome via CDP.
 *
 *   node scripts/preview/screenshot.mjs [--out dir] [--width 380] [--height 860] scenario...
 *
 * Scenarios are preview.html hashes (default: chat,dark · chat,light · streaming,dark ·
 * empty,dark · empty,light · offline,dark · settings,dark · settings,light).
 * Requires the preview server: `python3 -m http.server 8123 --directory output/chrome-mv3`
 * and `google-chrome-stable` on PATH (set CHROME=/path/to/chrome to override).
 */
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";

const require = createRequire(import.meta.url);
const WebSocket = require("ws"); // dev-only dependency, provided by the bridge workspace

const args = process.argv.slice(2);
const arg = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const scenarios = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--")));
const list = scenarios.length ? scenarios : ["chat,dark", "chat,light", "streaming,dark", "empty,dark", "empty,light", "offline,dark", "settings,dark", "settings,light"];
const outDir = resolve(arg("--out", "output/preview-shots"));
const width = Number(arg("--width", 380));
const height = Number(arg("--height", 860));
const base = arg("--url", "http://127.0.0.1:8123/preview.html");
const port = 9333;
const chrome = arg("--chrome", process.env.CHROME ?? "google-chrome-stable");

mkdirSync(outDir, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), "pi-preview-"));
const child = spawn(chrome, [
  "--headless=new", "--disable-gpu", "--no-sandbox", "--hide-scrollbars",
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--window-size=600,900", "about:blank",
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, idc = 0; const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++idc; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params }));
});

try {
  let targets;
  for (let i = 0; i < 50; i++) {
    try { targets = await (await fetch(`http://localhost:${port}/json`)).json(); break; } catch { await sleep(200); }
  }
  const page = targets.find((t) => t.type === "page");
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => (ws.on("open", r)));
  ws.on("message", (d) => { const m = JSON.parse(d); const p = pending.get(m.id); if (!p) return; pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); });
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });

  for (const scenario of list) {
    // Fragment-only navigation would not reload the page (the stub reads the hash once).
    await send("Page.navigate", { url: "about:blank" });
    await sleep(50);
    await send("Page.navigate", { url: `${base}#${scenario}` });
    await sleep(1400); // real time: let storage promises + first state render settle
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    const file = join(outDir, `${scenario.replace(/,/g, "-")}.png`);
    writeFileSync(file, Buffer.from(data, "base64"));
    console.log("wrote", file);
  }
} finally {
  ws?.close();
  child.kill();
}
