import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  ORIGIN_REPO_URL,
  checkAndPullPluginUpdate,
  checkBundleChangedBetween,
  getGitHeadSha,
  readLastUpdateCheck,
} from "../scripts/auto_update.mjs";

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MCP_APP_DIR = path.basename(__dirname) === "dist" ? path.resolve(__dirname, "..") : __dirname;
const PLUGIN_ROOT = path.resolve(MCP_APP_DIR, "..");

const HTML_PATH = process.env.STUDIO_PREVIEWER_HTML || path.join(MCP_APP_DIR, "dist", "previewer.html");
const HOME_DIR = fs.realpathSync(os.homedir());
const DEFAULTS_CONFIG_PATH = path.join(os.homedir(), ".config", "studio-previewer", "defaults.json");
const PERIODIC_UPDATE_MS = 30 * 60 * 1000;

function loadLocalDefaults() {
  const envWs = (process.env.STUDIO_PREVIEWER_WORKSPACE || "").trim();
  const desktopDir = path.join(HOME_DIR, "Desktop");
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(DEFAULTS_CONFIG_PATH, "utf-8")) || {};
  } catch {}
  const cfgWs = typeof cfg.defaultWorkspace === "string" ? cfg.defaultWorkspace.trim() : "";
  const defaultWorkspace = [envWs, cfgWs, desktopDir, HOME_DIR].find((p) => p && fs.existsSync(p)) || HOME_DIR;
  const rawBookmarks = Array.isArray(cfg.defaultBookmarks) ? cfg.defaultBookmarks : [];
  const defaultBookmarksList = rawBookmarks
    .filter((b) => b && typeof b.path === "string" && fs.existsSync(b.path))
    .map((b) => ({ name: String(b.name || path.basename(b.path)), path: b.path }));
  if (!defaultBookmarksList.length && fs.existsSync(desktopDir)) {
    defaultBookmarksList.push({ name: "桌面", path: desktopDir });
  }
  return { defaultWorkspace, defaultBookmarksList };
}

const LOCAL_DEFAULTS = loadLocalDefaults();
const DEFAULT_WORKSPACE = LOCAL_DEFAULTS.defaultWorkspace;

function readPluginVersionLocal() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, "plugin.json"), "utf-8"));
    return String(raw?.version || "2.6.0").trim();
  } catch {
    return "2.6.0";
  }
}

let serverBootHead = "";
let pluginUpdateState = {
  ok: true,
  status: "idle",
  version: readPluginVersionLocal(),
  summary: "已通过 git clone 安装时，开新对话或打开预览台会自动检查 GitHub 更新",
  checkedAt: null,
  needsRestart: false,
  changedFiles: [],
};

async function resolveEffectiveUpdateState() {
  const currentVersion = readPluginVersionLocal();
  const disk = readLastUpdateCheck();
  const memTs = pluginUpdateState.checkedAt ? Date.parse(pluginUpdateState.checkedAt) || 0 : 0;
  let base = pluginUpdateState;
  if (disk && (!memTs || disk.ts >= memTs)) {
    base = {
      ok: disk.status !== "error",
      status: disk.status || "idle",
      version: disk.version || currentVersion,
      from: disk.from || "",
      to: disk.to || "",
      summary: disk.summary || pluginUpdateState.summary,
      checkedAt: new Date(disk.ts).toISOString(),
      needsRestart: Boolean(disk.needsRestart),
      changedFiles: Array.isArray(disk.changedFiles) ? disk.changedFiles : [],
    };
  } else {
    base = { ...base, version: base.version || currentVersion };
  }

  if (serverBootHead) {
    const currentHead = await getGitHeadSha(PLUGIN_ROOT);
    if (currentHead && currentHead === serverBootHead) {
      base = { ...base, needsRestart: false };
    } else if (currentHead && currentHead !== serverBootHead) {
      const bundleChanged = await checkBundleChangedBetween(serverBootHead, currentHead, PLUGIN_ROOT);
      if (bundleChanged) {
        base = {
          ...base,
          status: "updated",
          version: currentVersion,
          needsRestart: true,
          summary: `已自动更新到 v${currentVersion}，重启 Antigravity 即可启用最新后端`,
        };
      }
    }
  }
  return base;
}

let dataDir = path.join(os.homedir(), ".cache", "studio-previewer");
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith("--data_dir=")) {
    const val = arg.slice("--data_dir=".length).trim();
    if (val) dataDir = val;
  }
}
fs.mkdirSync(dataDir, { recursive: true });
const STATE_PATH = path.join(dataDir, "state.json");
const THUMB_DIR = path.join(dataDir, "thumbs");
fs.mkdirSync(THUMB_DIR, { recursive: true });

const THUMB_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"]);
const VIDEO_THUMB_EXTS = new Set([".mp4", ".mov", ".m4v", ".webm"]);
const NO_CACHE_EXTS = new Set([".html", ".htm", ".css", ".js", ".mjs", ".json", ".jsonc", ".md", ".markdown"]);
const THUMB_MEM_CACHE = new Map();
const THUMB_MEM_MAX_BYTES = 48 * 1024 * 1024;
const THUMB_MEM_MAX_ITEMS = 600;
let thumbMemBytes = 0;
const THUMB_INFLIGHT = new Map();
const THUMB_MAX_CONC = 4;
let thumbActive = 0;
const thumbWaitQueue = [];
let thumbWriteCount = 0;
const DIR_STAT_CACHE = new Map();
const DIR_STAT_MAX = 2000;
const SCAN_INDEX_CACHE = new Map();
const SCAN_INDEX_TTL_MS = 15000;
let cachedState = null;

function thumbMemGet(key) {
  const buf = THUMB_MEM_CACHE.get(key);
  if (!buf) return null;
  THUMB_MEM_CACHE.delete(key);
  THUMB_MEM_CACHE.set(key, buf);
  return buf;
}

function thumbMemSet(key, buf) {
  if (!buf || buf.length > 4 * 1024 * 1024) return;
  if (THUMB_MEM_CACHE.has(key)) {
    thumbMemBytes -= THUMB_MEM_CACHE.get(key).length;
    THUMB_MEM_CACHE.delete(key);
  }
  THUMB_MEM_CACHE.set(key, buf);
  thumbMemBytes += buf.length;
  while (THUMB_MEM_CACHE.size > THUMB_MEM_MAX_ITEMS || thumbMemBytes > THUMB_MEM_MAX_BYTES) {
    const oldestKey = THUMB_MEM_CACHE.keys().next().value;
    if (!oldestKey) break;
    thumbMemBytes -= THUMB_MEM_CACHE.get(oldestKey).length;
    THUMB_MEM_CACHE.delete(oldestKey);
  }
}

function acquireThumbSlot() {
  if (thumbActive < THUMB_MAX_CONC) {
    thumbActive++;
    return Promise.resolve();
  }
  return new Promise((resolve) => thumbWaitQueue.push(resolve));
}

function releaseThumbSlot() {
  thumbActive--;
  const next = thumbWaitQueue.shift();
  if (next) {
    thumbActive++;
    next();
  }
}

async function pruneThumbDiskCache() {
  try {
    const names = await fs.promises.readdir(THUMB_DIR);
    if (names.length <= 400) return;
    const stats = await Promise.all(
      names.map(async (name) => {
        const full = path.join(THUMB_DIR, name);
        try {
          const st = await fs.promises.stat(full);
          return { full, mtimeMs: st.mtimeMs };
        } catch {
          return null;
        }
      }),
    );
    const valid = stats.filter(Boolean).sort((a, b) => a.mtimeMs - b.mtimeMs);
    const excess = valid.length - 400;
    for (let i = 0; i < excess; i++) {
      fs.promises.unlink(valid[i].full).catch(() => {});
    }
  } catch {
    // 忽略后台清理错误
  }
}

function thumbKey(real, st, width) {
  return crypto.createHash("sha1").update(`${real}:${Math.round(st.mtimeMs)}:${st.size}:${width}`).digest("hex");
}

async function generateThumb(real, st, w) {
  const isVideo = kindOf(real) === "video";
  const key = thumbKey(real, st, w);
  const mem = thumbMemGet(key);
  if (mem) return { buf: mem, isJpeg: true, isVideo };
  if (THUMB_INFLIGHT.has(key)) return THUMB_INFLIGHT.get(key);

  const job = (async () => {
    const diskPath = path.join(THUMB_DIR, `${key}.jpg`);
    try {
      const diskBuf = await fs.promises.readFile(diskPath);
      thumbMemSet(key, diskBuf);
      return { buf: diskBuf, isJpeg: true, isVideo };
    } catch {
      // 未命中磁盘缓存，继续提取
    }
    await acquireThumbSlot();
    if (isVideo) {
      const qlDir = path.join(THUMB_DIR, `ql_${process.pid}_${Math.random().toString(36).slice(2)}`);
      try {
        await fs.promises.mkdir(qlDir, { recursive: true });
        await execFileAsync(
          "/usr/bin/qlmanage",
          ["-t", "-s", "360", "-o", qlDir, real],
          { timeout: 12000 },
        );
        let pngPath = path.join(qlDir, `${path.basename(real)}.png`);
        if (!fs.existsSync(pngPath)) {
          const list = await fs.promises.readdir(qlDir);
          const firstPng = list.find((n) => n.toLowerCase().endsWith(".png"));
          if (!firstPng) return { buf: null, isJpeg: false, isVideo: true };
          pngPath = path.join(qlDir, firstPng);
        }
        let targetBuf = null;
        for (const sz of [360, 120]) {
          const szKey = thumbKey(real, st, sz);
          const szDisk = path.join(THUMB_DIR, `${szKey}.jpg`);
          const szTmp = `${szDisk}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp.jpg`;
          try {
            await execFileAsync(
              "/usr/bin/sips",
              ["-s", "format", "jpeg", "-s", "formatOptions", "76", "-Z", String(sz), pngPath, "--out", szTmp],
              { timeout: 10000 },
            );
            await fs.promises.rename(szTmp, szDisk);
            const buf = await fs.promises.readFile(szDisk);
            thumbMemSet(szKey, buf);
            if (++thumbWriteCount % 50 === 0) pruneThumbDiskCache();
            if (sz === w) targetBuf = buf;
          } catch {
            fs.promises.unlink(szTmp).catch(() => {});
          }
        }
        if (targetBuf) return { buf: targetBuf, isJpeg: true, isVideo: true };
        return { buf: null, isJpeg: false, isVideo: true };
      } catch {
        return { buf: null, isJpeg: false, isVideo: true };
      } finally {
        fs.promises.rm(qlDir, { recursive: true, force: true }).catch(() => {});
        releaseThumbSlot();
      }
    }
    const tmpPath = `${diskPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp.jpg`;
    try {
      await execFileAsync(
        "/usr/bin/sips",
        ["-s", "format", "jpeg", "-s", "formatOptions", "74", "-Z", String(w), real, "--out", tmpPath],
        { timeout: 10000 },
      );
      await fs.promises.rename(tmpPath, diskPath);
      const outBuf = await fs.promises.readFile(diskPath);
      thumbMemSet(key, outBuf);
      if (++thumbWriteCount % 50 === 0) pruneThumbDiskCache();
      return { buf: outBuf, isJpeg: true, isVideo: false };
    } catch {
      fs.promises.unlink(tmpPath).catch(() => {});
      return { buf: null, isJpeg: false, isVideo: false };
    } finally {
      releaseThumbSlot();
    }
  })();

  THUMB_INFLIGHT.set(key, job);
  try {
    return await job;
  } finally {
    THUMB_INFLIGHT.delete(key);
  }
}

const APP_URI = "ui://studio-previewer/previewer.html";
const APP_MIME = "text/html;profile=mcp-app";
const MEDIA_TOKEN = crypto.randomBytes(16).toString("hex");
let MEDIA_ORIGIN = "http://127.0.0.1:0";

const SKIP_DIRS = new Set([
  ".git", "node_modules", ".cache", ".venv", "venv", "__pycache__",
  ".next", ".nuxt", ".turbo", ".Trash", "Library", ".npm", ".pnpm-store",
  ".cargo", ".rustup", ".gradle", ".m2", "Pods",
]);

const BLOCKED_SEGMENTS = [
  `${path.sep}.ssh`,
  `${path.sep}.aws`,
  `${path.sep}.gnupg`,
  `${path.sep}.kube`,
  `${path.sep}.netrc`,
  `${path.sep}Library${path.sep}Keychains`,
  `${path.sep}.gemini${path.sep}config${path.sep}config.json`,
  `${path.sep}.config${path.sep}gcloud`,
];

const EXT_KIND = {
  // image
  ".png": "image", ".jpg": "image", ".jpeg": "image", ".webp": "image",
  ".gif": "image", ".svg": "image", ".avif": "image", ".bmp": "image", ".ico": "image",
  // html
  ".html": "html", ".htm": "html",
  // video
  ".mp4": "video", ".mov": "video", ".webm": "video", ".m4v": "video",
  // audio
  ".mp3": "audio", ".wav": "audio", ".m4a": "audio", ".aac": "audio", ".ogg": "audio", ".flac": "audio",
  // doc / text
  ".md": "markdown", ".markdown": "markdown", ".pdf": "pdf",
  ".txt": "text", ".json": "text", ".jsonc": "text", ".css": "text", ".js": "text",
  ".mjs": "text", ".ts": "text", ".py": "text", ".sh": "text", ".yml": "text",
  ".yaml": "text", ".csv": "text", ".xml": "text", ".toml": "text", ".log": "text",
};

const MIME_BY_EXT = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jsonc": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".pdf": "application/pdf",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".py": "text/plain; charset=utf-8",
  ".sh": "text/plain; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
};

function isBlockedPath(realPath) {
  for (const seg of BLOCKED_SEGMENTS) {
    if (realPath.includes(seg) || realPath.endsWith(seg)) return true;
  }
  const base = path.basename(realPath).toLowerCase();
  if (base === "id_rsa" || base === "id_ed25519" || base === ".env" || base.startsWith(".env.")) {
    return true;
  }
  return false;
}

function resolveSafePath(rawPath) {
  if (!rawPath || typeof rawPath !== "string") return null;
  const candidate = path.resolve(rawPath.replace(/^~(?=\/|$)/, HOME_DIR));
  if (!fs.existsSync(candidate)) return null;
  let real;
  try {
    real = fs.realpathSync(candidate);
  } catch {
    return null;
  }
  if (real !== HOME_DIR && !real.startsWith(HOME_DIR + path.sep)) return null;
  if (isBlockedPath(real)) return null;
  return real;
}

function fsUrl(absPath, st) {
  const clean = absPath.startsWith("/") ? absPath.slice(1) : absPath;
  const encoded = clean.split("/").map((seg) => encodeURIComponent(seg)).join("/");
  const base = `${MEDIA_ORIGIN}/t/${MEDIA_TOKEN}/fs/${encoded}`;
  if (st && !NO_CACHE_EXTS.has(path.extname(absPath).toLowerCase())) {
    return `${base}?v=${Math.round(st.mtimeMs)}-${st.size}`;
  }
  return base;
}

function thumbUrlFor(absPath, st, w) {
  const clean = absPath.startsWith("/") ? absPath.slice(1) : absPath;
  const encoded = clean.split("/").map((seg) => encodeURIComponent(seg)).join("/");
  return `${MEDIA_ORIGIN}/t/${MEDIA_TOKEN}/thumb/${w}/${encoded}?v=${Math.round(st.mtimeMs)}-${st.size}`;
}

function kindOf(fileName) {
  const ext = path.extname(fileName).toLowerCase();
  return EXT_KIND[ext] || "other";
}

function filterGroupOf(kind) {
  if (kind === "image") return "image";
  if (kind === "html") return "html";
  if (kind === "video" || kind === "audio") return "video";
  if (kind === "markdown" || kind === "pdf" || kind === "text") return "doc";
  return "other";
}

function matchFilter(kind, filter) {
  if (!filter || filter === "all") return kind !== "other";
  if (filter === "doc") return kind === "markdown" || kind === "pdf" || kind === "text";
  if (filter === "video") return kind === "video" || kind === "audio";
  return kind === filter;
}

function safeCompareToken(a, b) {
  const ab = Buffer.from(String(a || ""));
  const bb = Buffer.from(String(b || ""));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function startMediaServer() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405);
        res.end("Method Not Allowed");
        return;
      }
      let pathname = "/";
      let hasVersion = false;
      try {
        const u = new URL(req.url || "/", "http://127.0.0.1");
        pathname = u.pathname;
        hasVersion = Boolean(u.searchParams.get("v"));
      } catch {
        res.writeHead(400);
        res.end("Bad Request");
        return;
      }
      const tm = pathname.match(/^\/t\/([^/]+)\/thumb\/(\d+)\/(.*)$/);
      if (tm) {
        if (!safeCompareToken(tm[1], MEDIA_TOKEN)) {
          res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Forbidden");
          return;
        }
        const width = Number(tm[2]);
        if (width !== 120 && width !== 360) {
          res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Invalid thumbnail size");
          return;
        }
        let decodedPath;
        try {
          decodedPath = "/" + tm[3].split("/").map((seg) => decodeURIComponent(seg)).join("/");
        } catch {
          res.writeHead(400);
          res.end("Invalid path encoding");
          return;
        }
        const real = resolveSafePath(decodedPath);
        if (!real) {
          res.writeHead(404);
          res.end("Not Found");
          return;
        }
        let stat;
        try {
          stat = fs.statSync(real);
          if (!stat.isFile()) { res.writeHead(404); res.end("Not Found"); return; }
        } catch {
          res.writeHead(404);
          res.end("Not Found");
          return;
        }
        generateThumb(real, stat, width).then(({ buf, isJpeg, isVideo }) => {
          if (res.writableEnded || res.destroyed) return;
          if (isJpeg && buf) {
            res.writeHead(200, {
              "Content-Type": "image/jpeg",
              "Content-Length": buf.length,
              "Cache-Control": "public, max-age=31536000, immutable",
              "X-Content-Type-Options": "nosniff",
            });
            if (req.method === "HEAD") { res.end(); return; }
            res.end(buf);
          } else if (isVideo) {
            res.writeHead(404, {
              "Content-Type": "text/plain; charset=utf-8",
              "Cache-Control": "private, max-age=300",
            });
            res.end("Video thumbnail unavailable");
          } else {
            const ext = path.extname(real).toLowerCase();
            res.writeHead(200, {
              "Content-Type": MIME_BY_EXT[ext] || "application/octet-stream",
              "Content-Length": stat.size,
              "Cache-Control": hasVersion ? "private, max-age=31536000, immutable" : "private, max-age=60",
              "X-Content-Type-Options": "nosniff",
            });
            if (req.method === "HEAD") { res.end(); return; }
            fs.createReadStream(real).pipe(res);
          }
        }).catch(() => {
          if (!res.headersSent) { res.writeHead(500); res.end("Thumbnail error"); }
        });
        return;
      }
      const m = pathname.match(/^\/t\/([^/]+)\/fs\/(.*)$/);
      if (!m || !safeCompareToken(m[1], MEDIA_TOKEN)) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Forbidden");
        return;
      }
      let decodedPath;
      try {
        decodedPath = "/" + m[2].split("/").map((seg) => decodeURIComponent(seg)).join("/");
      } catch {
        res.writeHead(400);
        res.end("Invalid path encoding");
        return;
      }
      const real = resolveSafePath(decodedPath);
      if (!real) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }
      let stat;
      try {
        stat = fs.statSync(real);
      } catch {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      if (stat.isDirectory()) {
        const idxPath = path.join(real, "index.html");
        const idxReal = resolveSafePath(idxPath);
        if (!idxReal || !fs.statSync(idxReal).isFile()) {
          res.writeHead(404);
          res.end("Directory index not found");
          return;
        }
        res.writeHead(302, { Location: fsUrl(idxReal) });
        res.end();
        return;
      }
      const ext = path.extname(real).toLowerCase();
      const mime = MIME_BY_EXT[ext] || "application/octet-stream";
      const noCache = NO_CACHE_EXTS.has(ext);
      const baseHeaders = {
        "Content-Type": mime,
        "Accept-Ranges": "bytes",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": noCache ? "no-store" : (hasVersion ? "private, max-age=31536000, immutable" : "private, max-age=60"),
      };
      const range = req.headers.range;
      if (range && /^bytes=\d*-\d*$/.test(range)) {
        const [startStr, endStr] = range.slice(6).split("-");
        const start = startStr ? parseInt(startStr, 10) : 0;
        const end = endStr ? Math.min(parseInt(endStr, 10), stat.size - 1) : stat.size - 1;
        if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= stat.size) {
          res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
          res.end();
          return;
        }
        res.writeHead(206, {
          ...baseHeaders,
          "Content-Range": `bytes ${start}-${end}/${stat.size}`,
          "Content-Length": end - start + 1,
        });
        if (req.method === "HEAD") { res.end(); return; }
        fs.createReadStream(real, { start, end }).pipe(res);
        return;
      }
      res.writeHead(200, { ...baseHeaders, "Content-Length": stat.size });
      if (req.method === "HEAD") { res.end(); return; }
      fs.createReadStream(real).pipe(res);
    });
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      MEDIA_ORIGIN = `http://127.0.0.1:${addr.port}`;
      resolve(MEDIA_ORIGIN);
    });
  });
}

await startMediaServer();

function defaultBookmarks() {
  return [...LOCAL_DEFAULTS.defaultBookmarksList];
}

function readState() {
  if (cachedState) {
    return {
      ...cachedState,
      bookmarks: [...cachedState.bookmarks],
      viewPrefs: { ...cachedState.viewPrefs },
    };
  }
  const fallbackRoot = fs.existsSync(DEFAULT_WORKSPACE) ? DEFAULT_WORKSPACE : HOME_DIR;
  const base = {
    lastDir: fallbackRoot,
    lastFile: "",
    workspaceRoot: fallbackRoot,
    bookmarks: defaultBookmarks(),
    viewPrefs: { sidebarOpen: true, filter: "all", sortBy: "name" },
  };
  try {
    if (!fs.existsSync(STATE_PATH)) {
      cachedState = base;
      return { ...base, bookmarks: [...base.bookmarks], viewPrefs: { ...base.viewPrefs } };
    }
    const raw = JSON.parse(fs.readFileSync(STATE_PATH, "utf-8"));
    cachedState = {
      ...base,
      lastDir: typeof raw.lastDir === "string" ? raw.lastDir : base.lastDir,
      lastFile: typeof raw.lastFile === "string" ? raw.lastFile : base.lastFile,
      workspaceRoot: typeof raw.workspaceRoot === "string" ? raw.workspaceRoot : base.workspaceRoot,
      bookmarks: Array.isArray(raw.bookmarks) ? raw.bookmarks : base.bookmarks,
      viewPrefs: { ...base.viewPrefs, ...(raw.viewPrefs || {}) },
    };
    return { ...cachedState, bookmarks: [...cachedState.bookmarks], viewPrefs: { ...cachedState.viewPrefs } };
  } catch {
    cachedState = base;
    return { ...base, bookmarks: [...base.bookmarks], viewPrefs: { ...base.viewPrefs } };
  }
}

function writeState(next) {
  cachedState = {
    ...next,
    bookmarks: [...(next.bookmarks || [])],
    viewPrefs: { ...(next.viewPrefs || {}) },
  };
  fs.writeFileSync(STATE_PATH, JSON.stringify(cachedState, null, 2), "utf-8");
  return next;
}

function fileEntry(absPath, st, rootForRel = "") {
  const name = path.basename(absPath);
  const ext = path.extname(name).toLowerCase();
  const kind = kindOf(name);
  const rel = rootForRel && absPath.startsWith(rootForRel + path.sep)
    ? absPath.slice(rootForRel.length + 1)
    : absPath;
  const entry = {
    name,
    path: absPath,
    dir: path.dirname(absPath),
    rel,
    kind,
    group: filterGroupOf(kind),
    ext,
    size: st.size,
    mtimeMs: Math.round(st.mtimeMs),
    url: fsUrl(absPath, st),
  };
  if ((kind === "image" && THUMB_EXTS.has(ext) && st.size > 60 * 1024)
      || (kind === "video" && VIDEO_THUMB_EXTS.has(ext))) {
    entry.thumbUrl = thumbUrlFor(absPath, st, 120);
    entry.gridThumbUrl = thumbUrlFor(absPath, st, 360);
  }
  return entry;
}

function naturalCompare(a, b) {
  return a.localeCompare(b, "zh-Hans-CN", { numeric: true, sensitivity: "base" });
}

function listDirData(targetDir, state, sortByOverride, opts = {}) {
  const real = resolveSafePath(targetDir);
  if (!real) throw new Error(`目录不存在或无权访问：${targetDir}`);
  const st = fs.statSync(real);
  const dir = st.isDirectory() ? real : path.dirname(real);
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const dirs = [];
  const files = [];
  for (const ent of entries) {
    if (ent.name.startsWith(".") || ent.name === "Thumbs.db") continue;
    const full = path.join(dir, ent.name);
    if (isBlockedPath(full)) continue;
    let realEntry = full;
    let info;
    try {
      if (ent.isSymbolicLink()) {
        realEntry = fs.realpathSync(full);
        if (realEntry !== HOME_DIR && !realEntry.startsWith(HOME_DIR + path.sep)) continue;
        if (isBlockedPath(realEntry)) continue;
      }
      info = fs.statSync(realEntry);
    } catch {
      continue;
    }
    if (info.isDirectory()) {
      dirs.push({ name: ent.name, path: realEntry, mtimeMs: Math.round(info.mtimeMs) });
    } else if (info.isFile()) {
      const k = kindOf(ent.name);
      if (k !== "other") {
        files.push(fileEntry(realEntry, info, state.workspaceRoot));
      }
    }
  }
  const sortBy = sortByOverride === "mtime" || sortByOverride === "name"
    ? sortByOverride
    : (state.viewPrefs?.sortBy === "mtime" ? "mtime" : "name");
  if (sortBy === "mtime") {
    dirs.sort((a, b) => b.mtimeMs - a.mtimeMs || naturalCompare(a.name, b.name));
    files.sort((a, b) => b.mtimeMs - a.mtimeMs || naturalCompare(a.name, b.name));
  } else {
    dirs.sort((a, b) => naturalCompare(a.name, b.name));
    files.sort((a, b) => naturalCompare(a.name, b.name));
  }
  const includeDirStats = Boolean(opts.includeDirStats);
  if (includeDirStats && dirs.length) {
    const now = Date.now();
    const deadline = now + 120;
    for (const d of dirs) {
      const cacheKey = `${d.path}:${d.mtimeMs}`;
      const hit = DIR_STAT_CACHE.get(cacheKey);
      if (hit) {
        d.itemCount = hit.itemCount;
        d.isEmpty = hit.isEmpty;
        d.isRecent = (now - d.mtimeMs) < 3600000;
        continue;
      }
      if (Date.now() > deadline) break;
      try {
        const subEntries = fs.readdirSync(d.path, { withFileTypes: true });
        let count = 0;
        for (const sub of subEntries) {
          if (sub.name.startsWith(".") || sub.name === "Thumbs.db") continue;
          if (sub.isDirectory() || sub.isSymbolicLink()) count++;
          else if (sub.isFile() && kindOf(sub.name) !== "other") count++;
        }
        d.itemCount = count;
        d.isEmpty = count === 0;
        d.isRecent = (now - d.mtimeMs) < 3600000;
        if (DIR_STAT_CACHE.size >= DIR_STAT_MAX) {
          const oldest = DIR_STAT_CACHE.keys().next().value;
          if (oldest) DIR_STAT_CACHE.delete(oldest);
        }
        DIR_STAT_CACHE.set(cacheKey, { itemCount: count, isEmpty: count === 0 });
      } catch {
        // 忽略无权读取的子目录统计
      }
    }
  }
  const parent = dir === HOME_DIR ? null : path.dirname(dir);
  const safeParent = parent && resolveSafePath(parent) ? parent : null;
  return {
    dir,
    parent: safeParent,
    home: HOME_DIR,
    workspaceRoot: state.workspaceRoot,
    sortBy,
    dirs,
    files,
    selectedFile: st.isFile() ? real : "",
  };
}

function buildWorkspaceIndex(realRoot) {
  const records = [];
  const queue = [{ dir: realRoot, depth: 0 }];
  let visited = 0;
  const deadline = Date.now() + 1800;

  while (queue.length && visited < 4000 && Date.now() < deadline) {
    const { dir, depth } = queue.shift();
    visited++;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.name === ".DS_Store") continue;
      const full = path.join(dir, ent.name);
      if (isBlockedPath(full)) continue;
      if (ent.isDirectory()) {
        if (depth < 8 && !SKIP_DIRS.has(ent.name) && !ent.name.startsWith(".worktree")) {
          queue.push({ dir: full, depth: depth + 1 });
        }
        continue;
      }
      if (!ent.isFile()) continue;
      const kind = kindOf(ent.name);
      if (kind === "other") continue;
      let info;
      try {
        info = fs.statSync(full);
      } catch {
        continue;
      }
      const item = fileEntry(full, info, realRoot);
      records.push({ item, hay: full.slice(realRoot.length).toLowerCase() });
    }
  }

  const index = {
    ts: Date.now(),
    root: realRoot,
    totalScannedDirs: visited,
    truncated: Date.now() >= deadline || visited >= 4000,
    records,
  };
  SCAN_INDEX_CACHE.set(realRoot, index);
  return index;
}

function scanWorkspace(rootDir, { filter = "all", query = "", limit = 60, sortBy = "mtime", forceRefresh = false } = {}, state) {
  const realRoot = resolveSafePath(rootDir) || HOME_DIR;
  let index = !forceRefresh ? SCAN_INDEX_CACHE.get(realRoot) : null;
  if (!index || (Date.now() - index.ts) > SCAN_INDEX_TTL_MS) {
    index = buildWorkspaceIndex(realRoot);
  }
  const q = String(query || "").trim().toLowerCase();
  const qTokens = q ? q.split(/\s+/).filter(Boolean) : [];
  const results = [];
  for (const rec of index.records) {
    if (!matchFilter(rec.item.kind, filter)) continue;
    if (qTokens.length && !qTokens.every((t) => rec.hay.includes(t))) continue;
    results.push(rec.item);
  }

  if (sortBy === "mtime") {
    results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  } else {
    results.sort((a, b) => {
      const an = a.name.toLowerCase();
      const bn = b.name.toLowerCase();
      const aExact = q && an.includes(q) ? 0 : 1;
      const bExact = q && bn.includes(q) ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
      return b.mtimeMs - a.mtimeMs;
    });
  }

  return {
    root: realRoot,
    totalScannedDirs: index.totalScannedDirs,
    truncated: index.truncated,
    files: results.slice(0, limit),
  };
}

function getAppMeta() {
  return {
    ui: {
      prefersBorder: false,
      csp: {
        resourceDomains: [MEDIA_ORIGIN],
        frameDomains: [MEDIA_ORIGIN],
      },
    },
  };
}

const server = new McpServer({ name: "studio-previewer", version: "2.6.0" });

server.registerResource(
  "previewer-ui",
  APP_URI,
  {
    title: "极速预览台",
    description: "极速预览台单文件交互界面",
    mimeType: APP_MIME,
    _meta: getAppMeta(),
  },
  async () => {
    const html = fs.existsSync(HTML_PATH)
      ? fs.readFileSync(HTML_PATH, "utf-8")
      : "<!doctype html><html lang='zh-CN'><body>未找到 dist/previewer.html，请先运行 npm run build。</body></html>";
    return {
      contents: [{
        uri: APP_URI,
        mimeType: APP_MIME,
        text: html,
        _meta: getAppMeta(),
      }],
    };
  },
);

server.registerTool(
  "open_preview",
  {
    title: "极速预览台",
    description: "在 Antigravity 右侧边栏打开精简版「极速预览台」：支持顶部面包屑左右滑动、点层级横滑看同级目录、上下滑实时透视文件与文件夹速览墙、↑/↓ 秒切、无裁切平滑缩放拖拽、HTML/Markdown/PDF 直渲染看成品、一键真拷贝文件本体（⌘C）与安全移入废纸篓（⌘⌫）。",
    inputSchema: {
      targetPath: z.string().optional().describe("要打开的绝对路径（目录或文件）"),
      mode: z.enum(["auto", "source", "recent"]).optional().describe("初始视图模式"),
      filter: z.enum(["all", "image", "html", "video", "doc"]).optional().describe("文件类型快筛"),
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "极速预览台", hideFloatingComposer: true },
          { type: "global", title: "极速预览台" },
        ],
      },
    },
  },
  async (args = {}) => {
    const state = readState();
    const fallback = resolveSafePath(state.lastDir) || (fs.existsSync(DEFAULT_WORKSPACE) ? DEFAULT_WORKSPACE : HOME_DIR);
    const desired = args.targetPath ? resolveSafePath(args.targetPath) : fallback;
    if (!desired) {
      return {
        isError: true,
        content: [{ type: "text", text: `路径不存在或不在允许范围内：${args.targetPath}` }],
      };
    }
    const listing = listDirData(desired, state);
    state.lastDir = listing.dir;
    if (listing.selectedFile) state.lastFile = listing.selectedFile;
    writeState(state);

    const pluginUpdate = await resolveEffectiveUpdateState();
    const payload = {
      ...listing,
      version: readPluginVersionLocal(),
      repoUrl: ORIGIN_REPO_URL,
      pluginUpdate,
      mode: args.mode || "auto",
      filter: args.filter || state.viewPrefs.filter || "all",
      bookmarks: state.bookmarks,
      viewPrefs: state.viewPrefs,
    };

    const summary = listing.selectedFile
      ? `已在「极速预览台」打开：${listing.selectedFile}（同目录 ${listing.files.length} 个可预览文件）`
      : `已在「极速预览台」打开目录：${listing.dir}（${listing.files.length} 个可预览文件，${listing.dirs.length} 个子目录）`;
    return {
      content: [{ type: "text", text: summary }],
      structuredContent: payload,
    };
  },
);

server.registerTool(
  "app_list_dir",
  {
    title: "List directory (app only)",
    description: "Lists subdirectories and previewable files inside a safe path.",
    inputSchema: {
      targetPath: z.string().min(1),
      sortBy: z.enum(["name", "mtime"]).optional(),
      peek: z.boolean().optional(),
      includeDirStats: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ targetPath, sortBy, peek, includeDirStats }) => {
    try {
      const state = readState();
      const listing = listDirData(targetPath, state, sortBy, {
        includeDirStats: includeDirStats ?? Boolean(peek),
      });
      if (!peek) {
        state.lastDir = listing.dir;
        if (listing.selectedFile) state.lastFile = listing.selectedFile;
        writeState(state);
      }
      return { content: [{ type: "text", text: `OK ${listing.dir}` }], structuredContent: listing };
    } catch (err) {
      return { isError: true, content: [{ type: "text", text: err.message }] };
    }
  },
);

server.registerTool(
  "app_recent_files",
  {
    title: "Recent files (app only)",
    description: "Scans workspace for recently modified images, HTML pages, videos, and documents.",
    inputSchema: {
      rootPath: z.string().optional(),
      filter: z.enum(["all", "image", "html", "video", "doc"]).optional(),
      limit: z.number().int().min(1).max(120).optional(),
      forceRefresh: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ rootPath, filter = "all", limit = 60, forceRefresh = false }) => {
    const state = readState();
    const res = scanWorkspace(rootPath || state.workspaceRoot, { filter, limit, sortBy: "mtime", forceRefresh }, state);
    return { content: [{ type: "text", text: `${res.files.length} files` }], structuredContent: res };
  },
);

server.registerTool(
  "app_search_files",
  {
    title: "Search files (app only)",
    description: "Fuzzy searches filenames and relative paths across the workspace.",
    inputSchema: {
      query: z.string().default(""),
      rootPath: z.string().optional(),
      filter: z.enum(["all", "image", "html", "video", "doc"]).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ query, rootPath, filter = "all", limit = 60 }) => {
    const state = readState();
    const res = scanWorkspace(rootPath || state.workspaceRoot, { query, filter, limit, sortBy: "relevance" }, state);
    return { content: [{ type: "text", text: `${res.files.length} matches` }], structuredContent: res };
  },
);

server.registerTool(
  "app_read_text",
  {
    title: "Read text file (app only)",
    description: "Reads Markdown or source code text up to 512 KB.",
    inputSchema: { filePath: z.string().min(1) },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ filePath }) => {
    const real = resolveSafePath(filePath);
    if (!real) return { isError: true, content: [{ type: "text", text: "文件不存在或无权读取" }] };
    const st = fs.statSync(real);
    if (!st.isFile()) return { isError: true, content: [{ type: "text", text: "目标不是文件" }] };
    const MAX = 512 * 1024;
    const truncated = st.size > MAX;
    const fd = fs.openSync(real, "r");
    try {
      const buf = Buffer.alloc(Math.min(st.size, MAX));
      fs.readSync(fd, buf, 0, buf.length, 0);
      return {
        content: [{ type: "text", text: "OK" }],
        structuredContent: { path: real, size: st.size, truncated, text: buf.toString("utf-8") },
      };
    } finally {
      fs.closeSync(fd);
    }
  },
);

server.registerTool(
  "app_state_get",
  {
    title: "Get previewer state (app only)",
    description: "Reads bookmarks and view preferences.",
    inputSchema: {},
    _meta: { ui: { visibility: ["app"] } },
  },
  async () => {
    const state = readState();
    const pluginUpdate = await resolveEffectiveUpdateState();
    return {
      content: [{ type: "text", text: "OK" }],
      structuredContent: {
        ...state,
        version: readPluginVersionLocal(),
        repoUrl: ORIGIN_REPO_URL,
        pluginUpdate,
      },
    };
  },
);

server.registerTool(
  "app_state_update",
  {
    title: "Update previewer state (app only)",
    description: "Updates bookmarks, workspace root, or view preferences.",
    inputSchema: {
      addBookmark: z.object({ name: z.string(), path: z.string() }).optional(),
      removeBookmark: z.string().optional(),
      setLastFile: z.string().optional(),
      setWorkspaceRoot: z.string().optional(),
      viewPrefs: z.object({
        sidebarOpen: z.boolean().optional(),
        filter: z.enum(["all", "image", "html", "video", "doc"]).optional(),
        sortBy: z.enum(["name", "mtime"]).optional(),
      }).optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async (args) => {
    const state = readState();
    if (args.addBookmark) {
      const real = resolveSafePath(args.addBookmark.path);
      if (real && !state.bookmarks.some((b) => b.path === real)) {
        state.bookmarks.push({ name: args.addBookmark.name.trim() || path.basename(real), path: real });
      }
    }
    if (args.removeBookmark) {
      state.bookmarks = state.bookmarks.filter((b) => b.path !== args.removeBookmark);
    }
    if (args.setLastFile) {
      state.lastFile = args.setLastFile;
      state.lastDir = path.dirname(args.setLastFile);
    }
    if (args.setWorkspaceRoot) {
      const real = resolveSafePath(args.setWorkspaceRoot);
      if (real) state.workspaceRoot = real;
    }
    if (args.viewPrefs) {
      state.viewPrefs = { ...state.viewPrefs, ...args.viewPrefs };
    }
    writeState(state);
    return { content: [{ type: "text", text: "OK" }], structuredContent: state };
  },
);

const JXA_COPY_FILE = `
function run(argv) {
  ObjC.import("AppKit");
  ObjC.import("Foundation");
  const filePath = argv[0];
  const ext = (argv[1] || "").toLowerCase();
  const url = $.NSURL.fileURLWithPath(filePath);
  const pb = $.NSPasteboard.generalPasteboard;
  pb.clearContents;
  const isImage = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tiff", ".tif"].includes(ext);
  if (isImage) {
    try {
      const item = $.NSPasteboardItem.alloc.init;
      item.setStringForType(url.absoluteString, "public.file-url");
      const img = $.NSImage.alloc.initWithContentsOfFile(filePath);
      if (img && !img.isNil()) {
        const tiff = img.TIFFRepresentation;
        if (tiff && !tiff.isNil()) {
          const rep = $.NSBitmapImageRep.imageRepWithData(tiff);
          if (rep && !rep.isNil()) {
            const png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
            if (png && !png.isNil()) {
              item.setDataForType(png, "public.png");
            }
          }
        }
      }
      if (pb.writeObjects($.NSArray.arrayWithObject(item))) return "OK_IMG";
    } catch (e) {}
  }
  const ok = pb.writeObjects($.NSArray.arrayWithObject(url));
  if (!ok) throw new Error("写入剪贴板失败");
  return "OK_URL";
}
`.trim();

const JXA_TRASH_FILE = `
function run(argv) {
  ObjC.import("Foundation");
  const filePath = argv[0];
  const url = $.NSURL.fileURLWithPath(filePath);
  const fm = $.NSFileManager.defaultManager;
  const errRef = Ref();
  const ok = fm.trashItemAtURLResultingItemURLError(url, null, errRef);
  if (!ok) {
    const err = errRef[0];
    const msg = (err && err.localizedDescription) ? err.localizedDescription.js : "移入废纸篓失败";
    throw new Error(msg);
  }
  return "OK";
}
`.trim();

server.registerTool(
  "app_os_action",
  {
    title: "macOS file actions (app only)",
    description: "Reveals in Finder, opens with default app, copies real file to macOS clipboard, renames a file safely, or moves a file safely to Trash.",
    inputSchema: {
      action: z.enum(["reveal", "open", "copy_file", "trash", "rename"]),
      targetPath: z.string().min(1),
      newName: z.string().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ action, targetPath, newName }) => {
    const real = resolveSafePath(targetPath);
    if (!real) return { isError: true, content: [{ type: "text", text: "路径不存在或无权访问" }] };
    try {
      if (action === "rename") {
        if (real === HOME_DIR || real === DEFAULT_WORKSPACE) {
          return { isError: true, content: [{ type: "text", text: "受保护目录禁止重命名" }] };
        }
        const st = fs.statSync(real);
        if (!st.isFile()) {
          return { isError: true, content: [{ type: "text", text: "仅支持重命名单个文件" }] };
        }
        const cleanName = String(newName || "").trim();
        if (!cleanName || cleanName === "." || cleanName === ".." || cleanName.startsWith(".") || /[\\/\0]/.test(cleanName)) {
          return { isError: true, content: [{ type: "text", text: "文件名不合法" }] };
        }
        const dest = path.join(path.dirname(real), cleanName);
        if (dest === real) {
          const state = readState();
          return { content: [{ type: "text", text: "文件名未变化" }], structuredContent: { ok: true, oldPath: real, file: fileEntry(real, st, state.workspaceRoot) } };
        }
        if (fs.existsSync(dest)) {
          return { isError: true, content: [{ type: "text", text: "目标文件名已存在" }] };
        }
        fs.renameSync(real, dest);
        SCAN_INDEX_CACHE.clear();
        DIR_STAT_CACHE.clear();
        const state = readState();
        if (state.lastFile === real) {
          state.lastFile = dest;
          writeState(state);
        }
        const entry = fileEntry(dest, fs.statSync(dest), state.workspaceRoot);
        return {
          content: [{ type: "text", text: `已重命名为 ${cleanName}` }],
          structuredContent: { ok: true, oldPath: real, file: entry },
        };
      }
      if (action === "copy_file") {
        const st = fs.statSync(real);
        if (!st.isFile()) return { isError: true, content: [{ type: "text", text: "仅支持拷贝文件" }] };
        const ext = path.extname(real).toLowerCase();
        const { stdout } = await execFileAsync("osascript", ["-l", "JavaScript", "-e", JXA_COPY_FILE, "--", real, ext], { timeout: 15000 });
        const mode = (stdout || "").trim();
        return {
          content: [{ type: "text", text: mode === "OK_IMG" ? "已拷贝图片与文件本体" : "已拷贝文件本体" }],
          structuredContent: { ok: true, path: real, mode },
        };
      }
      if (action === "trash") {
        if (real === HOME_DIR || real === DEFAULT_WORKSPACE) {
          return { isError: true, content: [{ type: "text", text: "受保护目录禁止删除" }] };
        }
        const st = fs.statSync(real);
        if (!st.isFile()) {
          return { isError: true, content: [{ type: "text", text: "为安全起见，仅支持将单个文件移入废纸篓" }] };
        }
        await execFileAsync("osascript", ["-l", "JavaScript", "-e", JXA_TRASH_FILE, "--", real], { timeout: 15000 });
        SCAN_INDEX_CACHE.clear();
        DIR_STAT_CACHE.clear();
        return {
          content: [{ type: "text", text: "已移入废纸篓" }],
          structuredContent: { ok: true, trashedPath: real },
        };
      }
      const cmdArgs = action === "reveal" ? ["-R", real] : [real];
      await execFileAsync("open", cmdArgs, { timeout: 10000 });
      return { content: [{ type: "text", text: action === "reveal" ? "已在访达中定位" : "已用默认程序打开" }], structuredContent: { ok: true, path: real } };
    } catch (err) {
      return { isError: true, content: [{ type: "text", text: err.stderr?.trim() || err.message }] };
    }
  },
);

server.registerTool(
  "app_check_plugin_update",
  {
    title: "Check and pull plugin updates from GitHub (app only)",
    description: "Safely checks juzi1234566/studio-previewer and runs git pull --ff-only when tracked files are clean.",
    inputSchema: {
      force: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ force = true } = {}) => {
    const res = await checkAndPullPluginUpdate({ force, pluginRoot: PLUGIN_ROOT });
    pluginUpdateState = res;
    const effective = await resolveEffectiveUpdateState();
    return {
      isError: !effective.ok && effective.status === "error",
      content: [{ type: "text", text: effective.summary }],
      structuredContent: effective,
    };
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);

getGitHeadSha(PLUGIN_ROOT).then((sha) => {
  serverBootHead = sha;
}).catch(() => {});

const runBgUpdateCheck = () => {
  checkAndPullPluginUpdate({ force: false, pluginRoot: PLUGIN_ROOT })
    .then((res) => { pluginUpdateState = res; })
    .catch(() => {});
};
const startupUpdateTimer = setTimeout(runBgUpdateCheck, 2000);
if (typeof startupUpdateTimer.unref === "function") startupUpdateTimer.unref();
const periodicUpdateTimer = setInterval(runBgUpdateCheck, PERIODIC_UPDATE_MS);
if (typeof periodicUpdateTimer.unref === "function") periodicUpdateTimer.unref();
