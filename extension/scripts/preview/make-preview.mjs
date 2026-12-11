/**
 * Builds `output/<target>/preview.html` — a copy of the built side panel with a
 * `chrome.*` stub injected — so the panel can be opened in a normal tab:
 *
 *   npm run preview            # builds, then prints the URL to open
 *   python3 -m http.server 8123 --directory output/chrome-mv3
 *   → http://localhost:8123/preview.html#chat   (see preview-stub.js for scenarios)
 *
 * Module scripts are blocked on file://, so serve the folder over HTTP.
 */
import { readFileSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const target = process.argv[2] ?? "chrome-mv3";
const outDir = resolve(here, "..", "..", "output", target);
const htmlPath = resolve(outDir, "sidepanel.html");

if (!existsSync(htmlPath)) {
  console.error(`No build found at ${htmlPath}. Run \`npm run build\` first.`);
  process.exit(1);
}

const stub = readFileSync(resolve(here, "preview-stub.js"), "utf8");
const html = readFileSync(htmlPath, "utf8").replace(
  "<head>",
  `<head>\n  <script src="./preview-stub.js"></script>`,
);
copyFileSync(resolve(here, "preview-stub.js"), resolve(outDir, "preview-stub.js"));
writeFileSync(resolve(outDir, "preview.html"), html);

console.log(`Preview written to ${resolve(outDir, "preview.html")}`);
console.log("Serve it over HTTP, e.g.:\n  python3 -m http.server 8123 --directory " + outDir + "\n  open http://localhost:8123/preview.html#chat   (#streaming, #empty, #offline, #light, #settings)");
