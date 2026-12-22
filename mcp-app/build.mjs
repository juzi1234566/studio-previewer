import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENTRY_JS = path.join(__dirname, "src", "app.js");
const ENTRY_CSS = path.join(__dirname, "src", "style.css");
const SERVER_ENTRY = path.join(__dirname, "server.mjs");
const OUT_DIR = path.join(__dirname, "dist");
const OUT_HTML = path.join(OUT_DIR, "previewer.html");
const OUT_SERVER = path.join(OUT_DIR, "server.bundle.mjs");

fs.mkdirSync(OUT_DIR, { recursive: true });

const [jsRes, cssRes] = await Promise.all([
  esbuild.build({
    entryPoints: [ENTRY_JS],
    bundle: true,
    format: "esm",
    minify: true,
    treeShaking: true,
    target: ["es2022"],
    write: false,
    platform: "browser",
  }),
  esbuild.transform(fs.readFileSync(ENTRY_CSS, "utf-8"), {
    loader: "css",
    minify: true,
    target: ["es2022"],
  }),
]);

const bundleJs = jsRes.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const minCss = cssRes.code.replace(/<\/style/gi, "<\\/style");

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>极速预览台</title>
<style>${minCss}</style>
</head>
<body>
<div id="root"></div>
<script type="module">${bundleJs}</script>
</body>
</html>
`;

fs.writeFileSync(OUT_HTML, html, "utf-8");
console.log(
  `Built ${OUT_HTML} (${Math.round(Buffer.byteLength(html) / 1024)} KB | JS ${Math.round(Buffer.byteLength(bundleJs) / 1024)} KB | CSS ${Math.round(Buffer.byteLength(minCss) / 1024)} KB)`,
);

await esbuild.build({
  entryPoints: [SERVER_ENTRY],
  bundle: true,
  format: "esm",
  minify: false,
  target: ["node18"],
  platform: "node",
  outfile: OUT_SERVER,
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
});

const serverStat = fs.statSync(OUT_SERVER);
console.log(`Built ${OUT_SERVER} (${Math.round(serverStat.size / 1024)} KB)`);
