import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

const app = new App({ name: "studio-previewer", version: "2.6.0" }, {});
let toolResultReceived = false;
let navSeq = 0;
let crumbMenuSeq = 0;
let crumbPeekSeq = 0;
let crumbPeekTimer = null;
let crumbGlideTimer = null;
let crumbDrillTimer = null;
let crumbDrillTargetIdx = -1;
let crumbDrillArmed = true;
let crumbDrillLockXY = { x: -1, y: -1 };
let lastPointerXY = { x: -1, y: -1 };
let stageSwapSeq = 0;
let zoomRafId = 0;
let zoomRafAnimate = false;
let panSurfCache = { w: 0, h: 0 };
const PEEK_CACHE = new Map();
const PEEK_TTL_MS = 10000;
const PRELOAD_CACHE = new Map();
const PRELOAD_MAX = 24;

function thumbSrc(f) {
  return f ? (f.thumbUrl || f.url) : "";
}

function gridThumbSrc(f) {
  return f ? (f.gridThumbUrl || f.thumbUrl || f.url) : "";
}

function preloadImage(url) {
  if (!url || PRELOAD_CACHE.has(url)) return;
  const img = new Image();
  img.decoding = "async";
  img.src = url;
  if (img.decode) img.decode().catch(() => {});
  PRELOAD_CACHE.set(url, img);
  while (PRELOAD_CACHE.size > PRELOAD_MAX) {
    const oldest = PRELOAD_CACHE.keys().next().value;
    PRELOAD_CACHE.delete(oldest);
  }
}

function scheduleIdle(fn) {
  if (typeof requestIdleCallback === "function") requestIdleCallback(fn, { timeout: 250 });
  else setTimeout(fn, 60);
}

function preloadNeighbors(list, idx) {
  if (!list || !list.length || idx < 0) return;
  scheduleIdle(() => {
    for (const off of [1, 2, -1]) {
      const target = list[(idx + off + list.length) % list.length];
      if (target && target.kind === "image") preloadImage(target.url);
    }
  });
}

const STATE = {
  ready: false,
  sideOpen: window.innerWidth > 540,
  sideTab: "dir", // dir | recent | bookmarks
  sideQuery: "",
  filter: "all",  // all | image | html | video | doc
  sortBy: "name", // name | mtime
  dir: "",
  parent: null,
  home: "",
  workspaceRoot: "",
  dirs: [],
  files: [],
  recentFiles: [],
  bookmarks: [],
  selectedPath: "",
  selectedItem: null,
  imgDim: "",
  peekImgDim: "",
  htmlView: "render", // render | source
  htmlWidth: "auto",  // auto | 1440 | 390
  mdView: "render",   // render | source
  zoom: 1,
  panX: 0,
  panY: 0,
  videoRate: 1,
  textCache: {},
  editingPath: false,
  crumbSegs: [],
  crumbMenu: null,
  moreMenu: false,
  filterMenu: null,   // { top, left }
  ctxMenu: null,      // { x, y, file }
  paletteOpen: false,
  paletteQuery: "",
  paletteResults: [],
  paletteIdx: 0,
  paletteTimer: null,
  confirmTrash: null,
  renameTarget: null,
  cacheBust: 0,
  toastTimer: null,
  version: "2.6.0",
  pluginUpdate: null,
  updateBannerDismissed: false,
  updateToastShownKey: "",
};

const rootEl = document.getElementById("root");

const ICONS = {
  sidebar: `<svg class="sp-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="2.5"/><path d="M6 2.5v11"/></svg>`,
  search: `<svg class="sp-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L13.8 13.8"/></svg>`,
  searchSm: `<svg class="sp-ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L13.8 13.8"/></svg>`,
  copy: `<svg class="sp-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="2"/><path d="M10.5 5.5V4.2A1.7 1.7 0 0 0 8.8 2.5H4.2A1.7 1.7 0 0 0 2.5 4.2v4.6a1.7 1.7 0 0 0 1.7 1.7h1.3"/></svg>`,
  folder: `<svg class="sp-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 4.8A1.8 1.8 0 0 1 3.8 3h2.6l1.3 1.5h4.5A1.8 1.8 0 0 1 14 6.3v5a1.8 1.8 0 0 1-1.8 1.8H3.8A1.8 1.8 0 0 1 2 11.3z"/></svg>`,
  trash: `<svg class="sp-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.6 4.4h10.8M6 4.4V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.4M4.3 4.4l.6 8a1.4 1.4 0 0 0 1.4 1.2h3.4a1.4 1.4 0 0 0 1.4-1.2l.6-8"/></svg>`,
  more: `<svg class="sp-ico" viewBox="0 0 16 16" fill="currentColor"><circle cx="3.2" cy="8" r="1.25"/><circle cx="8" cy="8" r="1.25"/><circle cx="12.8" cy="8" r="1.25"/></svg>`,
  filter: `<svg class="sp-ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.8 3.6h10.4L9.2 8.4v3.6l-2.4-1.1V8.4z"/></svg>`,
  sort: `<svg class="sp-ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3.2v9.6M2.9 5.3L5 3.2l2.1 2.1M11 12.8V3.2M8.9 10.7L11 12.8l2.1-2.1"/></svg>`,
  refresh: `<svg class="sp-ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8a5 5 0 1 1-1.3-3.4M13 2.6v2.7h-2.7"/></svg>`,
  back: `<svg class="sp-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6.4 4.2L3 7.6 6.4 11"/><path d="M3 7.6h7a3 3 0 0 1 3 3V12"/></svg>`,
  star: `<svg class="sp-ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.4l1.7 3.5 3.9.6-2.8 2.7.7 3.9L8 11.2l-3.5 1.9.7-3.9-2.8-2.7 3.9-.6z"/></svg>`,
  starFill: `<svg class="sp-ico-sm" viewBox="0 0 16 16" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"><path d="M8 2.4l1.7 3.5 3.9.6-2.8 2.7.7 3.9L8 11.2l-3.5 1.9.7-3.9-2.8-2.7 3.9-.6z"/></svg>`,
  chevLeft: `<svg class="sp-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9.8 3.6L5.4 8l4.4 4.4"/></svg>`,
  chevRight: `<svg class="sp-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6.2 3.6L10.6 8l-4.4 4.4"/></svg>`,
  chevTiny: `<svg class="sp-ico-xs" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4.6 2.6L8 6 4.6 9.4"/></svg>`,
  chevBack: `<svg class="sp-ico-xs" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M7.4 2.6L4 6l3.4 3.4"/></svg>`,
  globe: `<svg class="sp-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="5.5"/><path d="M2.6 8h10.8M8 2.5c1.7 1.8 2.4 3.6 2.4 5.5S9.7 11.7 8 13.5M8 2.5C6.3 4.3 5.6 6.1 5.6 8S6.3 11.7 8 13.5"/></svg>`,
  play: `<svg class="sp-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5.2 3.8l7 4.2-7 4.2z"/></svg>`,
  playFill: `<svg viewBox="0 0 12 12" fill="currentColor"><path d="M3.4 2.3a.6.6 0 0 1 .9-.5l5.4 3.7a.6.6 0 0 1 0 1l-5.4 3.7a.6.6 0 0 1-.9-.5z"/></svg>`,
  music: `<svg class="sp-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 11.8V4.2l7-1.4v7.6"/><circle cx="4.5" cy="11.8" r="1.5"/><circle cx="11.5" cy="10.4" r="1.5"/></svg>`,
  doc: `<svg class="sp-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4.2 2.5h4.9L12.5 5.9v6.2a1.4 1.4 0 0 1-1.4 1.4H4.2a1.4 1.4 0 0 1-1.4-1.4V3.9a1.4 1.4 0 0 1 1.4-1.4z"/><path d="M9 2.6v3.4h3.4M5.8 8.6h4.4M5.8 11h2.8"/></svg>`,
  pdf: `<svg class="sp-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4.2 2.5h4.9L12.5 5.9v6.2a1.4 1.4 0 0 1-1.4 1.4H4.2a1.4 1.4 0 0 1-1.4-1.4V3.9a1.4 1.4 0 0 1 1.4-1.4z"/><path d="M9 2.6v3.4h3.4"/></svg>`,
  edit: `<svg class="sp-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.8 2.8l2.4 2.4-7.8 7.8H3v-2.4z"/></svg>`,
  openExt: `<svg class="sp-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 3H13v3.5M13 3L7 9M6.5 4.5H4.3A1.5 1.5 0 0 0 2.8 6v5.7a1.5 1.5 0 0 0 1.5 1.5H10a1.5 1.5 0 0 0 1.5-1.5V9.5"/></svg>`,
  link: `<svg class="sp-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6.8 9.2l2.4-2.4M5.4 10.6l-1.2 1.2a2.1 2.1 0 0 1-3-3l2-2a2.1 2.1 0 0 1 3 0M10.6 5.4l1.2-1.2a2.1 2.1 0 0 1 3 3l-2 2a2.1 2.1 0 0 1-3 0"/></svg>`,
  check: `<svg class="sp-ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 8.2l3.1 3.1 6.5-6.6"/></svg>`,
  minus: `<svg class="sp-ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3.5 8h9"/></svg>`,
  plus: `<svg class="sp-ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3.5 8h9M8 3.5v9"/></svg>`,
  close: `<svg class="sp-ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>`,
};

function kindIcon(kind) {
  if (kind === "html") return ICONS.globe;
  if (kind === "video") return ICONS.play;
  if (kind === "audio") return ICONS.music;
  if (kind === "pdf") return ICONS.pdf;
  return ICONS.doc;
}

function renderThumbInner(f, { grid = false } = {}) {
  if (!f) return ICONS.doc;
  if (f.kind === "image") {
    return `<img src="${esc(grid ? gridThumbSrc(f) : thumbSrc(f))}" alt="" loading="lazy" decoding="async" />`;
  }
  if (f.kind === "video" && (f.thumbUrl || f.gridThumbUrl)) {
    const src = grid ? gridThumbSrc(f) : thumbSrc(f);
    return `<span class="sp-vid-thumb-wrap"><img src="${esc(src)}" alt="" loading="lazy" decoding="async" data-vid-thumb="1" /><span class="sp-vid-pip"><span class="sp-vid-pip-dot">${ICONS.playFill}</span></span><span class="sp-vid-fallback">${ICONS.play}</span></span>`;
  }
  return kindIcon(f.kind);
}

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function showToast(msg, ms = 1900) {
  clearTimeout(STATE.toastTimer);
  let t = document.getElementById("sp-toast");
  if (!t) {
    t = document.createElement("div");
    t.id = "sp-toast";
    t.className = "sp-toast";
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.hidden = false;
  STATE.toastTimer = setTimeout(() => { if (t) t.hidden = true; }, ms);
}

function fmtSize(bytes) {
  if (!bytes && bytes !== 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fmtTime(ms) {
  if (!ms) return "";
  const diff = Date.now() - ms;
  if (diff < 60000) return "刚刚";
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function urlWithBust(u) {
  if (!STATE.cacheBust) return u;
  return `${u}${u.includes("?") ? "&" : "?"}_t=${STATE.cacheBust}`;
}

function isEditableTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

function matchSideQuery(name, extra = "") {
  const q = STATE.sideQuery.trim().toLowerCase();
  if (!q) return true;
  return name.toLowerCase().includes(q) || extra.toLowerCase().includes(q);
}

function currentDirFiles() {
  const byType = STATE.filter === "all" ? STATE.files : STATE.files.filter((f) => f.group === STATE.filter);
  return byType.filter((f) => matchSideQuery(f.name, f.rel));
}

function currentDirFolders() {
  return STATE.dirs.filter((d) => matchSideQuery(d.name));
}

function visibleList() {
  if (STATE.sideTab === "recent") {
    const byType = STATE.filter === "all" ? STATE.recentFiles : STATE.recentFiles.filter((f) => f.group === STATE.filter);
    return byType.filter((f) => matchSideQuery(f.name, f.rel));
  }
  return currentDirFiles();
}

function resolveRelativeUrl(baseFile, relPath) {
  if (!baseFile || !relPath) return relPath;
  if (/^(https?:|data:|blob:|mailto:|#)/i.test(relPath)) return relPath;
  const cleanRel = relPath.split("?")[0].split("#")[0];
  const baseParts = baseFile.dir.split("/").filter(Boolean);
  for (const seg of cleanRel.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") baseParts.pop();
    else baseParts.push(seg);
  }
  try {
    const u = new URL(baseFile.url);
    const m = u.pathname.match(/^(\/t\/[^/]+\/fs\/)/);
    if (!m) return relPath;
    return `${u.origin}${m[1]}${baseParts.map((s) => encodeURIComponent(s)).join("/")}`;
  } catch {
    return relPath;
  }
}

/* ---------- 安全 Markdown 渲染 ---------- */
function renderMarkdown(mdText, baseFile) {
  const inline = (raw) => {
    let s = esc(raw);
    s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
    s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, src) => {
      const resolved = resolveRelativeUrl(baseFile, src.trim());
      return `<img src="${esc(resolved)}" alt="${alt}" loading="lazy" />`;
    });
    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, txt, href) => {
      if (/^(https?:|mailto:)/i.test(href.trim())) {
        return `<a href="${esc(href.trim())}" target="_blank" rel="noopener">${txt}</a>`;
      }
      return `<a href="#" data-md-link="${esc(href.trim())}">${txt}</a>`;
    });
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    return s;
  };
  const lines = String(mdText || "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const codeLines = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) { codeLines.push(lines[i]); i++; }
      i++;
      out.push(`<pre><code>${esc(codeLines.join("\n"))}</code></pre>`);
      continue;
    }
    if (/^#{1,6}\s+/.test(line)) {
      const m = line.match(/^(#{1,6})\s+(.*)$/);
      out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`);
      i++;
      continue;
    }
    if (/^(\s*[-*_]){3,}\s*$/.test(line)) { out.push("<hr />"); i++; continue; }
    if (/^>\s?/.test(line)) {
      const q = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) { q.push(lines[i].replace(/^>\s?/, "")); i++; }
      out.push(`<blockquote>${q.map((x) => `<p>${inline(x)}</p>`).join("")}</blockquote>`);
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]+\s*$/.test(lines[i + 1])) {
      const parseRow = (r) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const head = parseRow(line);
      i += 2;
      const body = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        body.push(parseRow(lines[i]));
        i++;
      }
      out.push(`<table><thead><tr>${head.map((h) => `<th>${inline(h)}</th>`).join("")}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const txt = lines[i].replace(/^\s*[-*+]\s+/, "");
        if (/^\[x\]\s+/i.test(txt)) items.push(`<li>☑ ${inline(txt.slice(4))}</li>`);
        else if (/^\[ \]\s+/.test(txt)) items.push(`<li>☐ ${inline(txt.slice(4))}</li>`);
        else items.push(`<li>${inline(txt)}</li>`);
        i++;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\s*\d+\.\s+/, ""))}</li>`);
        i++;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|>|\s*[-*+]\s|\s*\d+\.\s)/.test(lines[i])) {
      para.push(lines[i]);
      i++;
    }
    out.push(`<p>${inline(para.join(" "))}</p>`);
  }
  return out.join("\n");
}

/* ---------- 阻尼感缩放与边界钳制 ---------- */
function clampPan() {
  if (STATE.zoom <= 1.01) { STATE.panX = 0; STATE.panY = 0; return; }
  const surf = rootEl.querySelector("[data-pan-surface]");
  if (surf && (!panSurfCache.w || !panSurfCache.h)) {
    panSurfCache.w = surf.clientWidth;
    panSurfCache.h = surf.clientHeight;
  }
  const vpW = surf ? surf.clientWidth : panSurfCache.w;
  const vpH = surf ? surf.clientHeight : panSurfCache.h;
  if (!vpW || !vpH) return;
  const img = document.getElementById("sp-main-img");
  const baseW = img && img.clientWidth ? img.clientWidth : vpW;
  const baseH = img && img.clientHeight ? img.clientHeight : vpH;
  const imgW = baseW * STATE.zoom;
  const imgH = baseH * STATE.zoom;
  const pad = 24;
  const maxX = imgW > vpW ? (imgW - vpW) / 2 + pad : 0;
  const maxY = imgH > vpH ? (imgH - vpH) / 2 + pad : 0;
  STATE.panX = Math.max(-maxX, Math.min(maxX, STATE.panX));
  STATE.panY = Math.max(-maxY, Math.min(maxY, STATE.panY));
}

function flushZoomTransform() {
  zoomRafId = 0;
  clampPan();
  const tf = `translate3d(${STATE.panX}px, ${STATE.panY}px, 0) scale(${STATE.zoom})`;
  const node = rootEl.querySelector(".sp-img-transform");
  if (node) {
    node.classList.toggle("is-animating", zoomRafAnimate);
    node.style.transform = tf;
  }
  const vp = rootEl.querySelector("[data-pan-surface]");
  if (vp) vp.classList.toggle("is-zoomed", STATE.zoom > 1.01);
  const readout = rootEl.querySelector(".sp-zoom-readout");
  if (readout) readout.textContent = `${Math.round(STATE.zoom * 100)}%`;
  const slider = document.getElementById("sp-zoom-slider");
  if (slider) slider.value = String(Math.round(Math.max(20, Math.min(500, STATE.zoom * 100))));
  zoomRafAnimate = false;
}

function applyZoomTransform(animate = false) {
  if (animate) zoomRafAnimate = true;
  if (!zoomRafId) {
    zoomRafId = requestAnimationFrame(flushZoomTransform);
  }
}

function resetZoom() {
  STATE.zoom = 1;
  STATE.panX = 0;
  STATE.panY = 0;
}

function toggleActualZoom(clientX, clientY) {
  if (STATE.zoom > 1.05) { resetZoom(); return; }
  const img = document.getElementById("sp-main-img");
  let nextZoom = 2;
  if (img && img.naturalWidth && img.clientWidth) {
    const ratio = img.naturalWidth / img.clientWidth;
    nextZoom = ratio > 1.05 ? Math.min(10, ratio) : 2;
  }
  STATE.zoom = nextZoom;
  if (typeof clientX === "number" && typeof clientY === "number") {
    const surf = rootEl.querySelector("[data-pan-surface]");
    if (surf) {
      const rect = surf.getBoundingClientRect();
      panSurfCache = { w: rect.width, h: rect.height };
      const cx = clientX - (rect.left + rect.width / 2);
      const cy = clientY - (rect.top + rect.height / 2);
      STATE.panX = cx * (1 - nextZoom);
      STATE.panY = cy * (1 - nextZoom);
      clampPan();
      return;
    }
  }
  STATE.panX = 0;
  STATE.panY = 0;
}

/* ---------- 服务端通信 ---------- */
async function callAppTool(name, args = {}) {
  const res = await app.callServerTool({ name, arguments: args });
  if (res?.isError) throw new Error(res?.content?.[0]?.text || "操作失败");
  return res?.structuredContent || {};
}

function closeTransientOverlays({ restoreCrumb = true } = {}) {
  STATE.moreMenu = false;
  STATE.filterMenu = null;
  STATE.ctxMenu = null;
  if (STATE.crumbMenu) closeCrumbMenu({ restore: restoreCrumb });
}

function dirnamePosix(p) {
  if (!p || p === "/") return "/";
  const clean = p.length > 1 ? p.replace(/\/+$/, "") : p;
  const idx = clean.lastIndexOf("/");
  if (idx <= 0) return "/";
  return clean.slice(0, idx);
}

function isInsideHome(p) {
  if (!STATE.home || !p) return true;
  return p === STATE.home || p.startsWith(STATE.home + "/");
}

function safeParentOf(p) {
  const parent = dirnamePosix(p);
  if (parent === p || !isInsideHome(parent)) return p;
  return parent;
}

function getCachedPeek(dirPath) {
  const key = `${STATE.sortBy}::${dirPath}`;
  const entry = PEEK_CACHE.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > PEEK_TTL_MS) {
    PEEK_CACHE.delete(key);
    return null;
  }
  return entry.data;
}

async function peekDirCached(dirPath) {
  const cached = getCachedPeek(dirPath);
  if (cached) return cached;
  const data = await callAppTool("app_list_dir", {
    targetPath: dirPath,
    sortBy: STATE.sortBy,
    peek: true,
    includeDirStats: true,
  });
  const key = `${STATE.sortBy}::${dirPath}`;
  PEEK_CACHE.set(key, { ts: Date.now(), data });
  return data;
}

function clearPeekCache() {
  PEEK_CACHE.clear();
}

function syncCrumbBtnActive() {
  const openIdx = STATE.crumbMenu ? STATE.crumbMenu.crumbIdx : -1;
  rootEl.querySelectorAll(".sp-crumb-btn[data-crumb-idx]").forEach((el) => {
    el.classList.toggle("is-open", Number(el.dataset.crumbIdx) === openIdx);
  });
}

function buildCrumbPopItems(dirs, files) {
  return [
    ...(dirs || []).map((d) => ({ type: "dir", data: d })),
    ...(files || []).map((f) => ({ type: "file", data: f })),
  ];
}

function computeCrumbGeometry() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (vw < 400) {
    const maxHeight = Math.max(160, Math.round(vh * 0.42));
    return { mode: "stack", left: 6, top: 46, width: vw - 12, maxHeight, shiftX: 0, shiftY: maxHeight + 10 };
  }
  const aside = rootEl.querySelector(".sp-side");
  const dockedSide = Boolean(STATE.sideOpen && vw > 540 && aside && !aside.classList.contains("is-closed"));
  const sideW = dockedSide ? Math.round(aside.getBoundingClientRect().width) : 0;
  const width = dockedSide
    ? Math.min(228, Math.max(204, sideW - 12))
    : (vw <= 540 ? Math.min(204, Math.round(vw * 0.46)) : 220);
  const shiftX = dockedSide ? Math.max(0, (6 + width + 6) - sideW) : (6 + width + 6);
  return { mode: "side", left: 6, top: 50, width, maxHeight: Math.max(200, vh - 58), shiftX, shiftY: 0 };
}

function applyCrumbStageShift(geom) {
  const wrap = rootEl.querySelector(".sp-stage-wrap");
  if (!wrap) return;
  if (!geom) {
    wrap.style.marginLeft = "";
    wrap.style.marginTop = "";
    return;
  }
  wrap.style.marginLeft = geom.shiftX ? `${geom.shiftX}px` : "";
  if (geom.mode === "stack") {
    wrap.style.marginTop = geom.shiftY ? `${geom.shiftY}px` : "";
    requestAnimationFrame(() => {
      const pop = document.getElementById("sp-crumb-pop");
      if (!pop || !STATE.crumbMenu || STATE.crumbMenu.geom?.mode !== "stack") return;
      const actualH = Math.round(pop.getBoundingClientRect().height);
      wrap.style.marginTop = `${Math.min(geom.shiftY, actualH + 10)}px`;
    });
  } else {
    wrap.style.marginTop = "";
  }
}

function clearCrumbDrillHover() {
  clearTimeout(crumbDrillTimer);
  crumbDrillTimer = null;
  crumbDrillTargetIdx = -1;
  document.querySelectorAll(".sp-crumb-drill.is-hover-arming").forEach((el) => el.classList.remove("is-hover-arming"));
}

function renderCrumbPopBodyInner(menu) {
  const dirTitle = menu.dir.split("/").filter(Boolean).pop() || menu.dir;
  const head = menu.stack.length > 0
    ? `<div class="sp-crumb-pop-head">
         <button type="button" class="sp-crumb-back-btn" data-crumb-back="1" title="返回上一级 (←)">${ICONS.chevBack}<span>返回</span></button>
         <span class="sp-crumb-head-title" title="${esc(menu.dir)}">${esc(menu.label)}</span>
       </div>`
    : `<div class="sp-crumb-pop-head">
         <span class="sp-crumb-head-title" style="padding-left:4px;color:var(--fg-2);" title="${esc(menu.dir)}">${esc(dirTitle)} · 同级</span>
       </div>`;
  let listHtml = "";
  if (menu.loading) {
    listHtml = `<div class="sp-crumb-empty">正在读取目录...</div>`;
  } else if (!menu.items.length) {
    listHtml = `<div class="sp-crumb-empty">此目录为空</div>`;
  } else {
    const dirItems = [];
    const fileItems = [];
    menu.items.forEach((it, idx) => {
      if (it.type === "dir") dirItems.push({ it, idx });
      else fileItems.push({ it, idx });
    });
    const renderDir = ({ it, idx }) => {
      const d = it.data;
      const isCur = d.path === menu.activePath;
      const isFocus = idx === menu.focusIdx;
      const countBadge = d.isEmpty
        ? `<span>空</span>`
        : (typeof d.itemCount === "number" ? `<span>${d.itemCount}</span>` : "");
      return `
        <div class="sp-crumb-row${d.isEmpty ? " is-empty-dir" : ""}${isCur ? " is-current" : ""}${isFocus ? " is-focus" : ""}" role="option" tabindex="-1" data-crumb-row="${idx}" title="${esc(d.path)}">
          <span class="sp-crumb-ico">${ICONS.folder}</span>
          <span class="sp-crumb-name">${esc(d.name)}</span>
          <span class="sp-crumb-meta">
            ${d.isRecent ? `<span class="sp-crumb-dot" title="1 小时内更新"></span>` : ""}
            ${countBadge}
            ${isCur ? `<span class="sp-crumb-check">${ICONS.check}</span>` : ""}
          </span>
          <button type="button" class="sp-crumb-drill" data-crumb-drill="${idx}" title="停留或点击展开此目录 (→)" aria-label="展开">${ICONS.chevTiny}</button>
        </div>`;
    };
    const renderFile = ({ it, idx }) => {
      const f = it.data;
      const isCur = f.path === menu.activePath;
      const isFocus = idx === menu.focusIdx;
      const ico = renderThumbInner(f);
      return `
        <div class="sp-crumb-row is-file${isCur ? " is-current" : ""}${isFocus ? " is-focus" : ""}" role="option" tabindex="-1" data-crumb-row="${idx}" title="${esc(f.path)}">
          <span class="sp-crumb-ico">${ico}</span>
          <span class="sp-crumb-name">${esc(f.name)}</span>
          <span class="sp-crumb-meta">
            ${isCur ? `<span class="sp-crumb-check">${ICONS.check}</span>` : ""}
            <span class="sp-crumb-acts">
              <button type="button" class="sp-crumb-act" data-crumb-copy="${idx}" title="拷贝文件本体 (⌘C)" aria-label="拷贝文件">${ICONS.copy}</button>
              <button type="button" class="sp-crumb-act" data-crumb-copypath="${idx}" title="复制路径 (⌥⌘C)" aria-label="复制路径">${ICONS.link}</button>
            </span>
          </span>
        </div>`;
    };
    listHtml = dirItems.map(renderDir).join("")
      + (dirItems.length && fileItems.length ? `<div class="sp-crumb-sep-line"></div>` : "")
      + fileItems.map(renderFile).join("");
  }
  return `${head}
    <div class="sp-crumb-pop-list" role="listbox">${listHtml}</div>
    <div class="sp-crumb-pop-foot"><span>滑过预览 · 点击跳转</span><span>停 › 进子层 · Esc 还原</span></div>`;
}

function patchCrumbPopBody(animDir = "") {
  const menu = STATE.crumbMenu;
  if (!menu) return;
  const body = document.getElementById("sp-crumb-pop-body");
  if (!body) {
    patchOverlays();
    return;
  }
  body.classList.remove("anim-right", "anim-left");
  body.innerHTML = renderCrumbPopBodyInner(menu);
  if (animDir === "right" || animDir === "left") {
    void body.offsetWidth;
    body.classList.add(animDir === "right" ? "anim-right" : "anim-left");
  }
  if (menu.geom?.mode === "stack") applyCrumbStageShift(menu.geom);
}

function scrollCrumbRowIntoView(idx) {
  const row = document.querySelector(`#sp-crumb-pop-body [data-crumb-row="${idx}"]`);
  if (row) row.scrollIntoView({ block: "nearest" });
}

function getEffectivePeekState() {
  return STATE.crumbMenu?.peek || null;
}

function getEffectiveStageFile() {
  const peek = getEffectivePeekState();
  if (peek?.kind === "file") return { file: peek.file, isPeek: true, peekLabel: peek.file.name };
  if (peek?.kind === "dir") {
    if (!peek.loading && peek.dirs.length === 0 && peek.files.length === 1) {
      return { file: peek.files[0], isPeek: true, peekLabel: `${peek.dirName} / ${peek.files[0].name}` };
    }
    return { file: null, isPeek: true, isFolderPeek: true, peek };
  }
  return { file: STATE.selectedItem, isPeek: false, peekLabel: "" };
}

function bindStageMedia() {
  const { file, isPeek } = getEffectiveStageFile();
  const video = document.getElementById("sp-video");
  if (video) video.playbackRate = STATE.videoRate;

  const img = document.getElementById("sp-main-img");
  if (img) {
    const syncDim = () => {
      if (img.naturalWidth && img.naturalHeight) {
        const dim = `${img.naturalWidth}×${img.naturalHeight}`;
        if (isPeek) STATE.peekImgDim = dim;
        else STATE.imgDim = dim;
        updateStatusMeta();
      }
    };
    if (img.complete) syncDim();
    else img.addEventListener("load", syncDim, { once: true });
  }
  if (file && isPeek) {
    if (file.kind === "markdown" || file.kind === "text" || (file.kind === "html" && STATE.htmlView === "source")) {
      loadTextIfNeeded(file, { stageOnly: true });
    }
  }
}

function swapStageImage(targetFile, { isPeek = false, resetTransform = false } = {}) {
  const imgEl = document.getElementById("sp-main-img");
  if (!imgEl || !targetFile || targetFile.kind !== "image") return false;
  const seq = ++stageSwapSeq;
  const nextUrl = targetFile.url;
  const applyNow = (natW, natH) => {
    if (seq !== stageSwapSeq) return;
    const liveImg = document.getElementById("sp-main-img");
    if (!liveImg) return;
    liveImg.src = nextUrl;
    liveImg.alt = targetFile.name;
    if (resetTransform) {
      const node = rootEl.querySelector(".sp-img-transform");
      if (node) {
        node.classList.remove("is-animating");
        node.style.transform = isPeek
          ? "translate3d(0px, 0px, 0) scale(1)"
          : `translate3d(${STATE.panX}px, ${STATE.panY}px, 0) scale(${STATE.zoom})`;
      }
      const vp = rootEl.querySelector("[data-pan-surface]");
      if (vp) vp.classList.toggle("is-zoomed", !isPeek && STATE.zoom > 1.01);
    }
    if (natW && natH) {
      const dim = `${natW}×${natH}`;
      if (isPeek) STATE.peekImgDim = dim;
      else STATE.imgDim = dim;
    }
    updateStatusMeta();
  };
  const pre = PRELOAD_CACHE.get(nextUrl);
  if (pre && pre.complete && pre.naturalWidth) {
    applyNow(pre.naturalWidth, pre.naturalHeight);
    return true;
  }
  const loader = new Image();
  loader.decoding = "async";
  loader.src = nextUrl;
  const onReady = () => applyNow(loader.naturalWidth, loader.naturalHeight);
  if (loader.complete && loader.naturalWidth) onReady();
  else if (loader.decode) loader.decode().then(onReady, onReady);
  else {
    loader.addEventListener("load", onReady, { once: true });
    loader.addEventListener("error", onReady, { once: true });
  }
  return true;
}

function patchStatusBarOnly(f) {
  const bar = rootEl.querySelector(".sp-statusbar");
  if (!bar) return;
  const tmp = document.createElement("div");
  tmp.innerHTML = renderStatusBar(f);
  const nextBar = tmp.firstElementChild;
  if (nextBar) bar.replaceWith(nextBar);
}

function patchStageOnly() {
  const wrap = rootEl.querySelector(".sp-stage-wrap");
  if (!wrap) return;
  const f = STATE.selectedItem;
  const eff = getEffectiveStageFile();
  const hasImg = Boolean(document.getElementById("sp-main-img"));
  if (hasImg && !eff.isFolderPeek && eff.file && eff.file.kind === "image") {
    patchStatusBarOnly(f);
    const filmEl = wrap.querySelector(".sp-filmstrip");
    if (eff.isPeek && filmEl) filmEl.remove();
    else if (!eff.isPeek && !filmEl) {
      const fh = renderFilmstrip(f);
      if (fh) wrap.insertAdjacentHTML("beforeend", fh);
    }
    swapStageImage(eff.file, { isPeek: eff.isPeek, resetTransform: true });
    return;
  }
  stageSwapSeq++;
  panSurfCache = { w: 0, h: 0 };
  wrap.innerHTML = `${renderStage(f)}${renderStatusBar(f)}${renderFilmstrip(f)}`;
  bindStageMedia();
}

function syncCrumbsRail(scrollToEnd = false) {
  const wrap = rootEl.querySelector(".sp-crumbs-wrap");
  const rail = document.getElementById("sp-crumbs");
  if (!wrap || !rail) return;
  if (scrollToEnd) rail.scrollLeft = rail.scrollWidth;
  wrap.classList.toggle("has-left", rail.scrollLeft > 4);
  wrap.classList.toggle("has-right", rail.scrollLeft + rail.clientWidth < rail.scrollWidth - 4);
}

function bindCrumbsScroll() {
  const rail = document.getElementById("sp-crumbs");
  if (!rail) return;
  rail.addEventListener("scroll", () => syncCrumbsRail(false), { passive: true });
}

function closeCrumbMenu({ restore = true } = {}) {
  clearTimeout(crumbPeekTimer);
  clearTimeout(crumbGlideTimer);
  clearCrumbDrillHover();
  crumbDrillArmed = true;
  crumbMenuSeq++;
  crumbPeekSeq++;
  const prev = STATE.crumbMenu;
  if (!prev) return;
  const snap = prev.originSnapshot;
  const hadPeek = Boolean(prev.peek);
  STATE.crumbMenu = null;
  STATE.peekImgDim = "";
  syncCrumbBtnActive();
  applyCrumbStageShift(null);
  patchOverlays();
  if (restore && hadPeek && snap) {
    STATE.zoom = snap.zoom;
    STATE.panX = snap.panX;
    STATE.panY = snap.panY;
    STATE.imgDim = snap.imgDim;
    patchStageOnly();
  }
}

async function loadCrumbLevel(targetDir, activePath, menuSeq, { animDir = "", autoPreviewFirst = false } = {}) {
  const cached = getCachedPeek(targetDir);
  if (cached && STATE.crumbMenu && menuSeq === crumbMenuSeq) {
    const items = buildCrumbPopItems(cached.dirs, cached.files);
    const curIdx = activePath ? items.findIndex((it) => it.data.path === activePath) : -1;
    STATE.crumbMenu.dirs = cached.dirs || [];
    STATE.crumbMenu.files = cached.files || [];
    STATE.crumbMenu.items = items;
    STATE.crumbMenu.loading = false;
    STATE.crumbMenu.focusIdx = curIdx >= 0 ? curIdx : (autoPreviewFirst && items.length ? 0 : -1);
    patchCrumbPopBody(animDir);
    if (STATE.crumbMenu.focusIdx >= 0) scrollCrumbRowIntoView(STATE.crumbMenu.focusIdx);
    if (autoPreviewFirst && STATE.crumbMenu.focusIdx >= 0) {
      triggerCrumbPeek(items[STATE.crumbMenu.focusIdx], { immediate: true });
    }
    return;
  }
  if (STATE.crumbMenu && menuSeq === crumbMenuSeq) {
    STATE.crumbMenu.loading = true;
    patchCrumbPopBody(animDir);
  }
  try {
    const data = await peekDirCached(targetDir);
    if (!STATE.crumbMenu || menuSeq !== crumbMenuSeq) return;
    const items = buildCrumbPopItems(data.dirs, data.files);
    const curIdx = activePath ? items.findIndex((it) => it.data.path === activePath) : -1;
    STATE.crumbMenu.dirs = data.dirs || [];
    STATE.crumbMenu.files = data.files || [];
    STATE.crumbMenu.items = items;
    STATE.crumbMenu.loading = false;
    STATE.crumbMenu.focusIdx = curIdx >= 0 ? curIdx : (autoPreviewFirst && items.length ? 0 : -1);
    patchCrumbPopBody("");
    if (STATE.crumbMenu.focusIdx >= 0) scrollCrumbRowIntoView(STATE.crumbMenu.focusIdx);
    if (autoPreviewFirst && STATE.crumbMenu.focusIdx >= 0) {
      triggerCrumbPeek(items[STATE.crumbMenu.focusIdx], { immediate: true });
    }
  } catch (err) {
    if (!STATE.crumbMenu || menuSeq !== crumbMenuSeq) return;
    STATE.crumbMenu.loading = false;
    STATE.crumbMenu.items = [];
    patchCrumbPopBody("");
    showToast(err.message || "无法读取目录");
  }
}

function openCrumbMenu(crumbIdx, anchorEl, { preserveSnapshot = false } = {}) {
  const seg = STATE.crumbSegs[crumbIdx];
  if (!seg || !anchorEl) return;
  if (STATE.crumbMenu && !preserveSnapshot && STATE.crumbMenu.crumbIdx === crumbIdx && STATE.crumbMenu.stack.length === 0) {
    closeCrumbMenu({ restore: true });
    return;
  }
  clearTimeout(crumbPeekTimer);
  clearTimeout(crumbGlideTimer);
  clearCrumbDrillHover();
  crumbDrillArmed = true;
  const seq = ++crumbMenuSeq;
  crumbPeekSeq++;
  const targetDir = seg.parentDir || seg.path;

  const reusing = Boolean(preserveSnapshot && STATE.crumbMenu && document.getElementById("sp-crumb-pop"));
  const geom = reusing && STATE.crumbMenu.geom ? STATE.crumbMenu.geom : computeCrumbGeometry();
  const originSnapshot = reusing
    ? STATE.crumbMenu.originSnapshot
    : {
        selectedItem: STATE.selectedItem,
        selectedPath: STATE.selectedPath,
        zoom: STATE.zoom,
        panX: STATE.panX,
        panY: STATE.panY,
        imgDim: STATE.imgDim,
      };

  if (!reusing) {
    STATE.moreMenu = false;
    STATE.filterMenu = null;
    STATE.ctxMenu = null;
  }

  STATE.crumbMenu = {
    crumbIdx,
    dir: targetDir,
    label: seg.label,
    activePath: seg.path,
    geom,
    dirs: [],
    files: [],
    items: [],
    focusIdx: -1,
    loading: !getCachedPeek(targetDir),
    stack: [],
    peek: reusing ? STATE.crumbMenu.peek : null,
    originSnapshot,
    entering: !reusing,
  };

  syncCrumbBtnActive();
  anchorEl.scrollIntoView({ inline: "nearest", behavior: "smooth" });
  applyCrumbStageShift(geom);

  if (reusing) {
    const pop = document.getElementById("sp-crumb-pop");
    if (pop) {
      pop.classList.remove("is-entering");
      pop.style.left = `${geom.left}px`;
      pop.style.top = `${geom.top}px`;
      pop.style.width = `${geom.width}px`;
      pop.style.maxHeight = `${geom.maxHeight}px`;
    }
  } else {
    patchOverlays();
    if (STATE.crumbMenu) STATE.crumbMenu.entering = false;
  }

  loadCrumbLevel(targetDir, seg.path, seq);
}

function triggerCrumbPeek(item, { immediate = false } = {}) {
  const menu = STATE.crumbMenu;
  if (!menu || !item) return;
  clearTimeout(crumbPeekTimer);
  const pSeq = ++crumbPeekSeq;

  const run = async () => {
    if (!STATE.crumbMenu || pSeq !== crumbPeekSeq) return;
    if (item.type === "file") {
      if (item.data.path === STATE.crumbMenu.originSnapshot.selectedPath) {
        if (STATE.crumbMenu.peek) {
          STATE.crumbMenu.peek = null;
          STATE.peekImgDim = "";
          const snap = STATE.crumbMenu.originSnapshot;
          STATE.zoom = snap.zoom;
          STATE.panX = snap.panX;
          STATE.panY = snap.panY;
          patchStageOnly();
        }
        return;
      }
      STATE.crumbMenu.peek = { kind: "file", file: item.data };
      STATE.peekImgDim = "";
      patchStageOnly();
      return;
    }

    const dir = item.data;
    const cached = getCachedPeek(dir.path);
    if (cached) {
      STATE.crumbMenu.peek = {
        kind: "dir",
        path: dir.path,
        dirName: dir.name,
        loading: false,
        dirs: cached.dirs || [],
        files: cached.files || [],
      };
      STATE.peekImgDim = "";
      patchStageOnly();
      return;
    }

    STATE.crumbMenu.peek = {
      kind: "dir",
      path: dir.path,
      dirName: dir.name,
      loading: true,
      dirs: [],
      files: [],
    };
    STATE.peekImgDim = "";
    patchStageOnly();
    try {
      const data = await peekDirCached(dir.path);
      if (!STATE.crumbMenu || pSeq !== crumbPeekSeq) return;
      STATE.crumbMenu.peek = {
        kind: "dir",
        path: dir.path,
        dirName: dir.name,
        loading: false,
        dirs: data.dirs || [],
        files: data.files || [],
      };
      STATE.peekImgDim = "";
      patchStageOnly();
    } catch {
      if (!STATE.crumbMenu || pSeq !== crumbPeekSeq) return;
      STATE.crumbMenu.peek = {
        kind: "dir",
        path: dir.path,
        dirName: dir.name,
        loading: false,
        dirs: [],
        files: [],
      };
      patchStageOnly();
    }
  };

  if (immediate || (item.type === "dir" && getCachedPeek(item.data.path))) {
    run();
  } else {
    crumbPeekTimer = setTimeout(run, item.type === "file" ? 60 : 85);
  }
}

function focusCrumbRow(idx, { scroll = false, preview = true } = {}) {
  const menu = STATE.crumbMenu;
  if (!menu || idx < 0 || idx >= menu.items.length) return;
  menu.focusIdx = idx;
  document.querySelectorAll("#sp-crumb-pop-body .sp-crumb-row").forEach((el) => {
    el.classList.toggle("is-focus", Number(el.dataset.crumbRow) === idx);
  });
  if (scroll) scrollCrumbRowIntoView(idx);
  if (preview) {
    triggerCrumbPeek(menu.items[idx]);
    scheduleIdle(() => {
      if (!STATE.crumbMenu) return;
      for (const off of [1, 2, -1]) {
        const t = STATE.crumbMenu.items[idx + off];
        if (t && t.type === "file" && t.data.kind === "image") preloadImage(t.data.url);
      }
    });
  }
}

function drillCrumbFolder(dirItem) {
  const menu = STATE.crumbMenu;
  if (!menu || !dirItem) return;
  clearTimeout(crumbPeekTimer);
  clearCrumbDrillHover();
  menu.stack.push({
    dir: menu.dir,
    label: menu.label,
    activePath: menu.activePath,
    dirs: menu.dirs,
    files: menu.files,
    items: menu.items,
    focusIdx: menu.focusIdx,
  });
  menu.dir = dirItem.path;
  menu.label = dirItem.name;
  menu.activePath = "";
  const seq = ++crumbMenuSeq;
  loadCrumbLevel(dirItem.path, "", seq, { animDir: "right", autoPreviewFirst: true });
}

function popCrumbStack() {
  const menu = STATE.crumbMenu;
  if (!menu) return;
  clearCrumbDrillHover();
  crumbDrillArmed = true;
  if (menu.stack.length > 0) {
    clearTimeout(crumbPeekTimer);
    crumbMenuSeq++;
    const prev = menu.stack.pop();
    menu.dir = prev.dir;
    menu.label = prev.label;
    menu.activePath = prev.activePath;
    menu.dirs = prev.dirs;
    menu.files = prev.files;
    menu.items = prev.items;
    menu.focusIdx = prev.focusIdx;
    menu.loading = false;
    patchCrumbPopBody("left");
    if (menu.focusIdx >= 0) {
      scrollCrumbRowIntoView(menu.focusIdx);
      triggerCrumbPeek(menu.items[menu.focusIdx], { immediate: true });
    }
    return;
  }
  if (menu.crumbIdx > 0) {
    const prevIdx = menu.crumbIdx - 1;
    const prevBtn = rootEl.querySelector(`.sp-crumb-btn[data-crumb-idx="${prevIdx}"]`);
    if (prevBtn) openCrumbMenu(prevIdx, prevBtn, { preserveSnapshot: true });
  }
}

async function applyPayload(payload, keepView = false) {
  if (!payload || !payload.dir) return;
  const dirChanged = payload.dir !== STATE.dir;
  STATE.dir = payload.dir;
  STATE.parent = payload.parent || null;
  STATE.home = payload.home || STATE.home;
  STATE.workspaceRoot = payload.workspaceRoot || STATE.workspaceRoot;
  if (payload.sortBy) STATE.sortBy = payload.sortBy;
  STATE.dirs = payload.dirs || [];
  STATE.files = payload.files || [];
  if (dirChanged) STATE.sideQuery = "";
  if (payload.bookmarks) STATE.bookmarks = payload.bookmarks;
  if (payload.filter) STATE.filter = payload.filter;
  if (payload.viewPrefs) {
    if (payload.viewPrefs.sortBy) STATE.sortBy = payload.viewPrefs.sortBy;
    if (typeof payload.viewPrefs.sidebarOpen === "boolean" && !keepView && window.innerWidth > 540) {
      STATE.sideOpen = payload.viewPrefs.sidebarOpen;
    }
  }

  let pick = null;
  if (payload.selectedFile) {
    pick = STATE.files.find((f) => f.path === payload.selectedFile) || null;
    if (pick && STATE.filter !== "all" && pick.group !== STATE.filter) STATE.filter = "all";
  }
  const list = currentDirFiles();
  if (!pick && list.length) pick = list[0];
  if (!pick && STATE.files.length) pick = STATE.files[0];

  if (payload.mode === "recent") {
    STATE.sideTab = "recent";
    await loadRecent();
  } else if (payload.mode === "source") {
    STATE.htmlView = "source";
    STATE.mdView = "source";
  } else if (!keepView) {
    STATE.htmlView = "render";
    STATE.mdView = "render";
  }

  if (payload.version) STATE.version = payload.version;
  if (payload.pluginUpdate) {
    STATE.pluginUpdate = payload.pluginUpdate;
    if (payload.pluginUpdate.status === "updated" && !payload.pluginUpdate.needsRestart && payload.pluginUpdate.to && STATE.updateToastShownKey !== payload.pluginUpdate.to) {
      STATE.updateToastShownKey = payload.pluginUpdate.to;
      showToast(`已自动更新到 v${payload.pluginUpdate.version || STATE.version}`);
    }
  }
  selectFile(pick, { reset: true });
}

async function openPath(targetPath, opts = {}) {
  const seq = ++navSeq;
  try {
    const data = await callAppTool("app_list_dir", { targetPath, sortBy: STATE.sortBy });
    if (seq !== navSeq) return;
    STATE.sideTab = "dir";
    STATE.confirmTrash = null;
    STATE.renameTarget = null;
    closeTransientOverlays({ restoreCrumb: false });
    await applyPayload({ ...data, mode: opts.mode || "auto" }, opts.keepView);
    if (seq !== navSeq) return;
    if (opts.closePalette) STATE.paletteOpen = false;
    if (opts.closeDrawer && window.innerWidth <= 540) STATE.sideOpen = false;
    render();
  } catch (err) {
    if (seq !== navSeq) return;
    showToast(err.message || "无法打开路径");
  }
}

async function loadRecent(forceRefresh = false) {
  try {
    const data = await callAppTool("app_recent_files", { filter: STATE.filter, limit: 60, forceRefresh });
    STATE.recentFiles = data.files || [];
    render();
  } catch (err) {
    showToast("扫描最近文件失败：" + err.message);
  }
}

async function toggleSortBy() {
  STATE.sortBy = STATE.sortBy === "mtime" ? "name" : "mtime";
  clearPeekCache();
  callAppTool("app_state_update", { viewPrefs: { sortBy: STATE.sortBy } }).catch(() => {});
  const curFile = STATE.selectedPath;
  try {
    const data = await callAppTool("app_list_dir", { targetPath: STATE.dir, sortBy: STATE.sortBy });
    STATE.dirs = data.dirs || [];
    STATE.files = data.files || [];
    if (curFile) STATE.selectedItem = STATE.files.find((f) => f.path === curFile) || STATE.selectedItem;
    patchSidebarControls();
    patchSidebarList();
    showToast(STATE.sortBy === "mtime" ? "已按最新排序" : "已按名称排序");
  } catch (err) {
    showToast(err.message);
  }
}

async function loadTextIfNeeded(file, { stageOnly = false } = {}) {
  if (!file || !["markdown", "text", "html"].includes(file.kind)) return;
  if (file.kind === "html" && STATE.htmlView !== "source") return;
  if (STATE.textCache[file.path]) return;
  try {
    const data = await callAppTool("app_read_text", { filePath: file.path });
    STATE.textCache[file.path] = data;
  } catch (err) {
    STATE.textCache[file.path] = { text: `读取失败：${err.message}`, truncated: false };
  }
  if (stageOnly) patchStageOnly();
  else render();
}

function selectFile(file, { reset = true } = {}) {
  const prevFile = STATE.selectedItem;
  const prevPath = STATE.selectedPath;
  const shellReady = Boolean(rootEl.querySelector(".sp-shell") && !STATE.editingPath && !STATE.crumbMenu && !STATE.confirmTrash && !STATE.renameTarget);

  STATE.selectedItem = file || null;
  STATE.selectedPath = file ? file.path : "";
  STATE.imgDim = "";
  STATE.confirmTrash = null;
  STATE.renameTarget = null;
  closeTransientOverlays({ restoreCrumb: false });
  if (reset) resetZoom();
  if (file) {
    callAppTool("app_state_update", { setLastFile: file.path }).catch(() => {});
    if (file.kind === "markdown" || file.kind === "text" || (file.kind === "html" && STATE.htmlView === "source")) {
      loadTextIfNeeded(file, { stageOnly: shellReady });
    }
  }

  const list = visibleList();
  const curIdx = file ? list.findIndex((x) => x.path === file.path) : -1;

  if (shellReady && file && prevFile && prevFile.dir === file.dir) {
    const crumbsEl = document.getElementById("sp-crumbs");
    if (crumbsEl) { crumbsEl.innerHTML = renderBreadcrumbs(); syncCrumbsRail(true); }
    const copyBtn = rootEl.querySelector("[data-copy-file]");
    const trashBtn = rootEl.querySelector("[data-trash-ask]");
    if (copyBtn) copyBtn.disabled = !file;
    if (trashBtn) trashBtn.disabled = !file;

    if (prevPath) {
      rootEl.querySelectorAll(".sp-side-list .sp-item.is-selected").forEach((el) => el.classList.remove("is-selected"));
    }
    const sideRow = Array.from(rootEl.querySelectorAll(".sp-side-list .sp-item[data-select-file]"))
      .find((el) => el.dataset.selectFile === file.path);
    if (sideRow) { sideRow.classList.add("is-selected"); sideRow.scrollIntoView({ block: "nearest" }); }

    const filmStrip = rootEl.querySelector(".sp-filmstrip");
    if (filmStrip && prevFile.kind === "image" && file.kind === "image") {
      filmStrip.querySelectorAll(".sp-film.is-selected").forEach((el) => el.classList.remove("is-selected"));
      const filmBtn = Array.from(filmStrip.querySelectorAll(".sp-film[data-select-file]"))
        .find((el) => el.dataset.selectFile === file.path);
      if (filmBtn) { filmBtn.classList.add("is-selected"); filmBtn.scrollIntoView({ inline: "center", block: "nearest" }); }
    }

    patchStageOnly();
    preloadNeighbors(list, curIdx);
    return;
  }

  render();
  preloadNeighbors(list, curIdx);
  requestAnimationFrame(() => {
    const sel = rootEl.querySelector(".sp-side-list .sp-item.is-selected");
    if (sel) sel.scrollIntoView({ block: "nearest" });
    const film = rootEl.querySelector(".sp-film.is-selected");
    if (film) film.scrollIntoView({ inline: "center", block: "nearest" });
  });
}

function stepSelection(delta) {
  const list = visibleList();
  if (!list.length) return;
  const idx = list.findIndex((f) => f.path === STATE.selectedPath);
  const nextIdx = idx < 0 ? 0 : (idx + delta + list.length) % list.length;
  const next = list[nextIdx];
  if (STATE.sideTab === "recent" && next.dir !== STATE.dir) {
    openPath(next.path, { keepView: true });
  } else {
    selectFile(next, { reset: true });
  }
}

/* ---------- 文件基础操作 ---------- */
function fallbackCopyText(text, label) {
  const ta = document.createElement("textarea");
  ta.value = text;
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand("copy"); showToast(label); } catch { showToast("复制失败：" + text); }
  ta.remove();
}

function copyPathText(file = STATE.selectedItem) {
  const p = file ? file.path : STATE.dir;
  if (!p) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(p).then(() => showToast("已复制文件路径"), () => fallbackCopyText(p, "已复制文件路径"));
  } else {
    fallbackCopyText(p, "已复制文件路径");
  }
}

async function copyRealFile(file = STATE.selectedItem) {
  if (!file) { copyPathText(); return; }
  try {
    const res = await callAppTool("app_os_action", { action: "copy_file", targetPath: file.path });
    showToast(res.mode === "OK_IMG" ? "已拷贝图片（直接 ⌘V 粘贴）" : "已拷贝文件（直接 ⌘V 粘贴）");
  } catch (err) {
    showToast("拷贝失败：" + err.message);
  }
}

async function revealInFinder(file = STATE.selectedItem) {
  const p = file ? file.path : STATE.dir;
  if (!p) return;
  try {
    await callAppTool("app_os_action", { action: "reveal", targetPath: p });
    showToast("已在访达中定位");
  } catch (err) {
    showToast(err.message);
  }
}

async function openWithSystem(file = STATE.selectedItem) {
  const p = file ? file.path : STATE.dir;
  if (!p) return;
  try {
    await callAppTool("app_os_action", { action: "open", targetPath: p });
    showToast("已用默认程序打开");
  } catch (err) {
    showToast(err.message);
  }
}

function askRename(file = STATE.selectedItem) {
  if (!file) return;
  closeTransientOverlays();
  STATE.confirmTrash = null;
  STATE.renameTarget = file;
  patchOverlays();
  requestAnimationFrame(() => {
    const inp = document.getElementById("sp-rename-input");
    if (inp) {
      inp.focus();
      const dot = inp.value.lastIndexOf(".");
      inp.setSelectionRange(0, dot > 0 ? dot : inp.value.length);
    }
  });
}

async function commitRename() {
  const f = STATE.renameTarget;
  const inp = document.getElementById("sp-rename-input");
  if (!f || !inp) return;
  const nextName = inp.value.trim();
  if (!nextName || nextName === f.name) {
    STATE.renameTarget = null;
    patchOverlays();
    return;
  }
  try {
    const res = await callAppTool("app_os_action", { action: "rename", targetPath: f.path, newName: nextName });
    const nf = res.file;
    if (nf) {
      const idx = STATE.files.findIndex((x) => x.path === f.path);
      if (idx >= 0) STATE.files[idx] = nf;
      const ridx = STATE.recentFiles.findIndex((x) => x.path === f.path);
      if (ridx >= 0) STATE.recentFiles[ridx] = nf;
      if (STATE.textCache[f.path]) {
        STATE.textCache[nf.path] = STATE.textCache[f.path];
        delete STATE.textCache[f.path];
      }
      if (STATE.selectedPath === f.path) {
        STATE.selectedPath = nf.path;
        STATE.selectedItem = nf;
      }
    }
    clearPeekCache();
    STATE.renameTarget = null;
    render();
    showToast(`已重命名为 ${nextName}`);
  } catch (err) {
    showToast("重命名失败：" + err.message);
  }
}

function askTrash(file = STATE.selectedItem) {
  if (!file) return;
  closeTransientOverlays();
  STATE.renameTarget = null;
  STATE.confirmTrash = file;
  patchOverlays();
}

async function confirmTrashFile() {
  const f = STATE.confirmTrash;
  if (!f) return;
  try {
    await callAppTool("app_os_action", { action: "trash", targetPath: f.path });
    const oldList = currentDirFiles();
    const oldIdx = oldList.findIndex((x) => x.path === f.path);
    const wasSelected = STATE.selectedPath === f.path;
    STATE.files = STATE.files.filter((x) => x.path !== f.path);
    STATE.recentFiles = STATE.recentFiles.filter((x) => x.path !== f.path);
    delete STATE.textCache[f.path];
    clearPeekCache();
    STATE.confirmTrash = null;
    if (wasSelected) {
      const nextList = currentDirFiles();
      const nextPick = nextList[Math.min(Math.max(oldIdx, 0), nextList.length - 1)] || STATE.files[0] || null;
      selectFile(nextPick, { reset: true });
    } else {
      patchSidebarList();
      patchOverlays();
      updateStatusMeta();
    }
    showToast("已移入废纸篓（可在访达还原）");
  } catch (err) {
    STATE.confirmTrash = null;
    patchOverlays();
    showToast("移入废纸篓失败：" + err.message);
  }
}

async function toggleBookmarkCurrentDir() {
  if (!STATE.dir) return;
  const exists = STATE.bookmarks.some((b) => b.path === STATE.dir);
  try {
    const res = exists
      ? await callAppTool("app_state_update", { removeBookmark: STATE.dir })
      : await callAppTool("app_state_update", {
          addBookmark: { name: STATE.dir.split("/").filter(Boolean).pop() || STATE.dir, path: STATE.dir },
        });
    STATE.bookmarks = res.bookmarks || STATE.bookmarks;
    patchSidebarControls();
    showToast(exists ? "已取消星标" : "已加入星标");
  } catch (err) {
    showToast(err.message);
  }
}

/* ---------- 局部无闪烁更新 ---------- */
function toggleSidebar(nextOpen) {
  STATE.sideOpen = typeof nextOpen === "boolean" ? nextOpen : !STATE.sideOpen;
  const aside = rootEl.querySelector(".sp-side");
  const backdrop = rootEl.querySelector(".sp-side-backdrop");
  const btn = rootEl.querySelector("[data-toggle-side]");
  if (aside) aside.classList.toggle("is-closed", !STATE.sideOpen);
  if (backdrop) backdrop.classList.toggle("is-hidden", !STATE.sideOpen);
  if (btn) btn.classList.toggle("is-active", STATE.sideOpen);
  callAppTool("app_state_update", { viewPrefs: { sidebarOpen: STATE.sideOpen } }).catch(() => {});
}

function buildSidebarControlsActions() {
  const isBookmarked = STATE.bookmarks.some((b) => b.path === STATE.dir);
  const filterBtn = `<button type="button" class="icon-xs${STATE.filter !== "all" ? " is-active" : ""}" data-filter-menu="1" title="按类型筛选" aria-label="筛选">${ICONS.filter}${STATE.filter !== "all" ? `<span class="sp-filter-dot"></span>` : ""}</button>`;
  if (STATE.sideTab === "recent") {
    return `${filterBtn}<button type="button" class="icon-xs" data-refresh-recent="1" title="刷新最近文件" aria-label="刷新">${ICONS.refresh}</button>`;
  }
  if (STATE.sideTab === "bookmarks") {
    return "";
  }
  return `${filterBtn}<button type="button" class="icon-xs${STATE.sortBy === "mtime" ? " is-active" : ""}" data-toggle-sort="1" title="${STATE.sortBy === "mtime" ? "当前：按最新排序（点击切回名称）" : "当前：按名称排序（点击按最新）"}" aria-label="排序">${ICONS.sort}</button><button type="button" class="icon-xs" data-toggle-bm="1" title="${isBookmarked ? "取消星标" : "加入星标"}" aria-label="星标">${isBookmarked ? ICONS.starFill : ICONS.star}</button>`;
}

function patchSidebarControls() {
  const holder = rootEl.querySelector(".sp-side-ctl-btns");
  if (!holder) return;
  holder.innerHTML = buildSidebarControlsActions();
}

function buildSidebarListHtml() {
  if (STATE.sideTab === "bookmarks") {
    const items = STATE.bookmarks.filter((b) => matchSideQuery(b.name, b.path));
    return items.map((b) => `
      <div class="sp-bm-row">
        <button type="button" class="sp-item${b.path === STATE.dir ? " is-selected" : ""}" data-nav-dir="${esc(b.path)}" title="${esc(b.path)}">
          <span class="sp-item-thumb">${ICONS.starFill}</span>
          <span class="sp-item-text"><span class="sp-item-name">${esc(b.name)}</span><span class="sp-item-sub">${esc(b.path)}</span></span>
        </button>
        <button type="button" class="sp-bm-del" data-bm-del="${esc(b.path)}" title="移除星标">×</button>
      </div>
    `).join("") || `<div class="sp-side-empty">还没有星标目录</div>`;
  }
  if (STATE.sideTab === "recent") {
    const items = visibleList();
    return items.map((f) => renderFileRow(f, true)).join("") || `<div class="sp-side-empty">没有匹配的最近文件</div>`;
  }
  const folders = currentDirFolders();
  const files = currentDirFiles();
  const parentBtn = STATE.parent && !STATE.sideQuery.trim() ? `
    <button type="button" class="sp-item" data-nav-dir="${esc(STATE.parent)}">
      <span class="sp-item-thumb">${ICONS.back}</span>
      <span class="sp-item-text"><span class="sp-item-name">返回上一级</span></span>
    </button>` : "";
  const dirBtns = folders.map((d) => `
    <button type="button" class="sp-item" data-nav-dir="${esc(d.path)}">
      <span class="sp-item-thumb">${ICONS.folder}</span>
      <span class="sp-item-text"><span class="sp-item-name">${esc(d.name)}</span></span>
    </button>`).join("");
  const fileBtns = files.map((f) => renderFileRow(f, false)).join("");
  return (parentBtn + dirBtns + fileBtns) || `<div class="sp-side-empty">当前筛选下无内容</div>`;
}

function patchSidebarList() {
  const listEl = rootEl.querySelector(".sp-side-list");
  if (!listEl) { render(); return; }
  listEl.innerHTML = buildSidebarListHtml();
}

function buildStatusMetaHtml(f) {
  const eff = getEffectiveStageFile();
  if (eff.isFolderPeek) {
    const pk = eff.peek;
    if (pk.loading) return `<span class="sp-peek-badge">预览中</span><span>${esc(pk.dirName)}</span>`;
    const parts = [];
    if (pk.dirs.length) parts.push(`${pk.dirs.length} 个文件夹`);
    if (pk.files.length) parts.push(`${pk.files.length} 个文件`);
    return `<span class="sp-peek-badge">预览中</span><span>${esc(pk.dirName)} · ${parts.length ? parts.join(" · ") : "空目录"}</span>`;
  }
  if (eff.isPeek && eff.file) {
    const pf = eff.file;
    const parts = [eff.peekLabel || pf.name];
    if (pf.kind === "image" && STATE.peekImgDim) parts.push(STATE.peekImgDim);
    parts.push(fmtSize(pf.size));
    return `<span class="sp-peek-badge">预览中</span><span>${esc(parts.filter(Boolean).join(" · "))}</span>`;
  }
  if (!f) return `${esc(`${currentDirFiles().length} 项`)}`;
  const list = visibleList();
  const idx = list.findIndex((x) => x.path === f.path);
  const parts = [];
  if (list.length > 0) parts.push(`${idx >= 0 ? idx + 1 : 1} / ${list.length}`);
  if (f.kind === "image" && STATE.imgDim) parts.push(STATE.imgDim);
  parts.push(fmtSize(f.size));
  return esc(parts.filter(Boolean).join(" · "));
}

function updateStatusMeta() {
  const el = rootEl.querySelector(".sp-status-meta");
  if (el) el.innerHTML = buildStatusMetaHtml(STATE.selectedItem);
}

function renderStatusBar(f) {
  const eff = getEffectiveStageFile();
  let tools = "";
  if (eff.isFolderPeek) {
    tools = `<span class="sp-peek-hint">点击进入 · → 展开子层 · Esc 还原</span>`;
  } else if (eff.isPeek) {
    tools = `<span class="sp-peek-hint">点击打开 · Esc 还原</span>`;
  } else if (f && f.kind === "image") {
    const pct = Math.round(STATE.zoom * 100);
    tools = `
      <button type="button" class="icon-st" data-zoom="out" title="缩小 (-)">${ICONS.minus}</button>
      <input id="sp-zoom-slider" class="sp-zoom-slider" type="range" min="20" max="500" step="1" value="${Math.max(20, Math.min(500, pct))}" aria-label="缩放比例" />
      <button type="button" class="icon-st" data-zoom="in" title="放大 (+)">${ICONS.plus}</button>
      <span class="sp-zoom-readout">${pct}%</span>
      <button type="button" data-zoom="fit" title="适配窗口 (0)">适配</button>
      <button type="button" data-zoom="actual" title="1:1 原寸 (Z / 双击)">原寸</button>`;
  } else if (f && f.kind === "html") {
    tools = `
      <button type="button" class="${STATE.htmlView === "render" && STATE.htmlWidth === "auto" ? "is-active" : ""}" data-html-w="auto">自适应</button>
      <button type="button" class="${STATE.htmlView === "render" && STATE.htmlWidth === "1440" ? "is-active" : ""}" data-html-w="1440">桌面</button>
      <button type="button" class="${STATE.htmlView === "render" && STATE.htmlWidth === "390" ? "is-active" : ""}" data-html-w="390">手机</button>
      <button type="button" class="icon-st" data-refresh-html="1" title="刷新预览 (R)" aria-label="刷新">${ICONS.refresh}</button>
      <button type="button" class="${STATE.htmlView === "source" ? "is-active" : ""}" data-html-src="1">源码</button>`;
  } else if (f && f.kind === "markdown") {
    tools = `
      <button type="button" class="${STATE.mdView === "render" ? "is-active" : ""}" data-md-view="render">排版</button>
      <button type="button" class="${STATE.mdView === "source" ? "is-active" : ""}" data-md-view="source">源码</button>`;
  } else if (f && f.kind === "video") {
    tools = [0.5, 1, 1.5, 2].map((r) => `<button type="button" class="${STATE.videoRate === r ? "is-active" : ""}" data-v-rate="${r}">${r}x</button>`).join("");
  }
  return `
    <footer class="sp-statusbar">
      <div class="sp-status-meta">${buildStatusMetaHtml(f)}</div>
      <div class="sp-status-tools">${tools}</div>
    </footer>`;
}

function renderOverlaysHtml() {
  let html = "";
  if (STATE.filterMenu) {
    const opts = [["all", "全部"], ["image", "图片"], ["html", "网页 HTML"], ["video", "视频与音频"], ["doc", "文档"]];
    const left = Math.min(STATE.filterMenu.left, Math.max(8, window.innerWidth - 168));
    html += `
      <div class="sp-menu-scrim" data-close-menus="1"></div>
      <div class="sp-menu" style="top:${STATE.filterMenu.top}px;left:${left}px;min-width:146px;" role="menu">
        ${opts.map(([k, lbl]) => `
          <button type="button" data-pick-filter="${k}">
            <span class="sp-menu-lbl">${lbl}</span>
            <span>${STATE.filter === k ? ICONS.check : ""}</span>
          </button>`).join("")}
      </div>`;
  }
  if (STATE.crumbMenu) {
    const m = STATE.crumbMenu;
    const g = m.geom || computeCrumbGeometry();
    html += `
      <div class="sp-crumb-scrim" data-close-crumb="1"></div>
      <div class="sp-crumb-pop${m.entering ? " is-entering" : ""}" id="sp-crumb-pop" style="top:${g.top}px;left:${g.left}px;width:${g.width}px;max-height:${g.maxHeight}px;" role="dialog" aria-label="目录导航">
        <div class="sp-crumb-pop-body" id="sp-crumb-pop-body">${renderCrumbPopBodyInner(m)}</div>
      </div>`;
  }
  if (STATE.moreMenu) {
    const f = STATE.selectedItem;
    html += `
      <div class="sp-menu-scrim" data-close-menus="1"></div>
      <div class="sp-menu" style="top:48px;right:10px;" role="menu">
        <button type="button" data-menu-act="reveal" data-menu-target="${esc(f ? f.path : STATE.dir)}"><span class="sp-menu-lbl">${ICONS.folder}在访达中定位</span><span class="sp-menu-key">⌘O</span></button>
        <button type="button" data-menu-act="open" data-menu-target="${esc(f ? f.path : STATE.dir)}"><span class="sp-menu-lbl">${ICONS.openExt}默认程序打开</span></button>
        <button type="button" data-menu-act="edit_path"><span class="sp-menu-lbl">${ICONS.edit}编辑路径</span><span class="sp-menu-key">⌘L</span></button>
        ${f ? `
          <div class="sp-menu-sep"></div>
          <button type="button" data-menu-act="rename" data-menu-target="${esc(f.path)}"><span class="sp-menu-lbl">${ICONS.edit}重命名</span><span class="sp-menu-key">F2</span></button>
          <button type="button" data-menu-act="copy_path" data-menu-target="${esc(f.path)}"><span class="sp-menu-lbl">${ICONS.link}复制路径</span><span class="sp-menu-key">⌥⌘C</span></button>
          <div class="sp-menu-sep"></div>
          <button type="button" class="is-danger" data-menu-act="trash" data-menu-target="${esc(f.path)}"><span class="sp-menu-lbl">${ICONS.trash}移入废纸篓</span><span class="sp-menu-key">⌘⌫</span></button>
        ` : ""}
        <div class="sp-menu-sep"></div>
        <button type="button" data-menu-act="check_update"><span class="sp-menu-lbl">${ICONS.refresh}检查插件更新</span><span class="sp-menu-key">v${esc(STATE.version || "2.6.0")}</span></button>
      </div>`;
  }
  if (STATE.ctxMenu) {
    const { x, y, file } = STATE.ctxMenu;
    const left = Math.min(x, Math.max(8, window.innerWidth - 190));
    const top = Math.min(y, Math.max(8, window.innerHeight - 220));
    html += `
      <div class="sp-menu-scrim" data-close-menus="1"></div>
      <div class="sp-menu" style="top:${top}px;left:${left}px;" role="menu">
        <button type="button" data-menu-act="copy_file" data-menu-target="${esc(file.path)}"><span class="sp-menu-lbl">${ICONS.copy}拷贝文件</span><span class="sp-menu-key">⌘C</span></button>
        <button type="button" data-menu-act="copy_path" data-menu-target="${esc(file.path)}"><span class="sp-menu-lbl">${ICONS.link}复制路径</span><span class="sp-menu-key">⌥⌘C</span></button>
        <div class="sp-menu-sep"></div>
        <button type="button" data-menu-act="rename" data-menu-target="${esc(file.path)}"><span class="sp-menu-lbl">${ICONS.edit}重命名</span><span class="sp-menu-key">F2</span></button>
        <button type="button" data-menu-act="reveal" data-menu-target="${esc(file.path)}"><span class="sp-menu-lbl">${ICONS.folder}在访达中定位</span><span class="sp-menu-key">⌘O</span></button>
        <button type="button" data-menu-act="open" data-menu-target="${esc(file.path)}"><span class="sp-menu-lbl">${ICONS.openExt}默认程序打开</span></button>
        <div class="sp-menu-sep"></div>
        <button type="button" class="is-danger" data-menu-act="trash" data-menu-target="${esc(file.path)}"><span class="sp-menu-lbl">${ICONS.trash}移入废纸篓</span><span class="sp-menu-key">⌘⌫</span></button>
      </div>`;
  }
  if (STATE.renameTarget) {
    html += `
      <div class="sp-rename-bar" role="dialog" aria-label="重命名文件">
        <input id="sp-rename-input" class="sp-rename-input" value="${esc(STATE.renameTarget.name)}" autocomplete="off" spellcheck="false" />
        <button type="button" class="xs primary" data-rename-yes="1">确定</button>
        <button type="button" class="xs" data-rename-no="1">取消</button>
      </div>`;
  }
  if (STATE.confirmTrash) {
    html += `
      <div class="sp-confirm-bar" role="dialog" aria-label="确认移入废纸篓">
        <span>移入废纸篓</span>
        <span class="sp-confirm-name" title="${esc(STATE.confirmTrash.path)}">${esc(STATE.confirmTrash.name)}</span>
        <button type="button" class="xs danger" data-trash-yes="1">确认</button>
        <button type="button" class="xs" data-trash-no="1">取消</button>
      </div>`;
  }
  if (STATE.paletteOpen) {
    const rows = STATE.paletteResults.map((f, i) => `
      <button type="button" class="sp-item${i === STATE.paletteIdx ? " is-selected" : ""}" data-palette-pick="${i}">
        <span class="sp-item-thumb">${renderThumbInner(f)}</span>
        <span class="sp-item-text">
          <span class="sp-item-name">${esc(f.name)}</span>
          <span class="sp-item-sub">${esc(fmtTime(f.mtimeMs))} · ${esc(f.rel)}</span>
        </span>
      </button>`).join("");
    html += `
      <div class="sp-overlay" id="sp-palette-overlay">
        <div class="sp-modal">
          <input id="sp-palette-input" class="sp-modal-input" placeholder="输入文件名或路径秒搜（↑/↓ 选择 · Enter 打开）..." value="${esc(STATE.paletteQuery)}" autocomplete="off" />
          <div class="sp-modal-list">${rows || `<div class="sp-side-empty">未找到匹配文件</div>`}</div>
        </div>
      </div>`;
  }
  return html;
}

function patchOverlays() {
  const host = document.getElementById("sp-overlays-host");
  if (!host) { render(); return; }
  host.innerHTML = renderOverlaysHtml();
}

/* ---------- 渲染 ---------- */
function buildCrumbSegments() {
  const dir = STATE.dir || "/";
  const parts = dir.split("/").filter(Boolean);
  let startIdx = 0;
  let rootPrefix = "";

  if (STATE.workspaceRoot && (dir === STATE.workspaceRoot || dir.startsWith(STATE.workspaceRoot + "/"))) {
    const wsParts = STATE.workspaceRoot.split("/").filter(Boolean);
    startIdx = Math.max(0, wsParts.length - 1);
  } else if (STATE.home && (dir === STATE.home || dir.startsWith(STATE.home + "/"))) {
    const homeParts = STATE.home.split("/").filter(Boolean);
    if (parts.length === homeParts.length) {
      STATE.crumbSegs = [
        { label: "~", path: STATE.home, parentDir: STATE.home, isFile: false, isLast: !STATE.selectedItem, title: STATE.home },
      ];
      if (STATE.selectedItem) {
        STATE.crumbSegs.push({
          label: STATE.selectedItem.name,
          path: STATE.selectedItem.path,
          parentDir: STATE.dir,
          isFile: true,
          isLast: true,
          title: `${STATE.selectedItem.path}（点击查看同级文件）`,
        });
      }
      return STATE.crumbSegs;
    }
    startIdx = homeParts.length;
  }

  let acc = "";
  const segs = [];
  for (let i = 0; i < parts.length; i++) {
    acc += "/" + parts[i];
    if (i < startIdx) continue;
    segs.push({
      label: parts[i],
      path: acc,
      parentDir: safeParentOf(acc),
      isFile: false,
      isLast: i === parts.length - 1 && !STATE.selectedItem,
      title: `${acc}（点击查看同级目录）`,
    });
  }
  if (!segs.length) {
    segs.push({ label: rootPrefix || "/", path: dir, parentDir: safeParentOf(dir), isFile: false, isLast: !STATE.selectedItem, title: dir });
  }
  if (STATE.selectedItem) {
    segs.push({
      label: STATE.selectedItem.name,
      path: STATE.selectedItem.path,
      parentDir: STATE.dir,
      isFile: true,
      isLast: true,
      title: `${STATE.selectedItem.path}（点击查看同级文件）`,
    });
  }
  STATE.crumbSegs = segs;
  return segs;
}

function renderBreadcrumbs() {
  if (STATE.editingPath) {
    const val = STATE.selectedItem ? STATE.selectedItem.path : STATE.dir;
    return `<input id="sp-path-input" class="sp-path-input" value="${esc(val)}" spellcheck="false" autocomplete="off" />`;
  }
  const segs = buildCrumbSegments();
  const openIdx = STATE.crumbMenu ? STATE.crumbMenu.crumbIdx : -1;
  return segs.map((s, i) => (
    `<button type="button" class="sp-crumb-btn${s.isLast ? " is-last" : ""}${i === openIdx ? " is-open" : ""}" data-crumb-idx="${i}" title="${esc(s.title)}">${esc(s.label)}</button>`
  )).join(`<span class="sp-crumb-sep">${ICONS.chevTiny}</span>`);
}

function renderFileRow(f, showRel) {
  const isSel = f.path === STATE.selectedPath;
  const thumb = renderThumbInner(f);
  const sub = showRel
    ? `${fmtTime(f.mtimeMs)} · ${f.rel}`
    : (STATE.sortBy === "mtime" ? `${fmtTime(f.mtimeMs)} · ${fmtSize(f.size)}` : fmtSize(f.size));
  return `
    <button type="button" class="sp-item${isSel ? " is-selected" : ""}" data-select-file="${esc(f.path)}" data-from-recent="${showRel ? "1" : "0"}" data-ctx-file="${esc(f.path)}" title="${esc(f.path)}">
      <span class="sp-item-thumb">${thumb}</span>
      <span class="sp-item-text">
        <span class="sp-item-name">${esc(f.name)}</span>
        <span class="sp-item-sub">${esc(sub)}</span>
      </span>
    </button>`;
}

function renderSidebar() {
  return `
    <div class="sp-side-backdrop${STATE.sideOpen ? "" : " is-hidden"}" data-close-drawer="1"></div>
    <aside class="sp-side${STATE.sideOpen ? "" : " is-closed"}">
      <div class="sp-side-tabs">
        <button type="button" data-side-tab="dir" class="${STATE.sideTab === "dir" ? "is-active" : ""}">目录</button>
        <button type="button" data-side-tab="recent" class="${STATE.sideTab === "recent" ? "is-active" : ""}">最近</button>
        <button type="button" data-side-tab="bookmarks" class="${STATE.sideTab === "bookmarks" ? "is-active" : ""}">星标</button>
      </div>
      <div class="sp-side-controls">
        <div class="sp-side-search-wrap">
          ${ICONS.searchSm}
          <input id="sp-side-filter" value="${esc(STATE.sideQuery)}" placeholder="筛选..." autocomplete="off" spellcheck="false" />
        </div>
        <span class="sp-side-ctl-btns" style="display:inline-flex;align-items:center;gap:2px;">${buildSidebarControlsActions()}</span>
      </div>
      <div class="sp-side-list">${buildSidebarListHtml()}</div>
    </aside>`;
}

function renderFolderPeek(peek) {
  if (peek.loading) {
    return `<div class="sp-stage is-solid"><div class="sp-empty"><p>正在查看目录...</p></div></div>`;
  }
  const dirs = peek.dirs || [];
  const files = peek.files || [];
  const visuals = files.filter((x) => x.kind === "image" || x.kind === "video");
  const imgCount = visuals.filter((x) => x.kind === "image").length;
  const vidCount = visuals.length - imgCount;
  const otherFiles = files.filter((x) => x.kind !== "image" && x.kind !== "video");
  const statsParts = [];
  if (dirs.length) statsParts.push(`${dirs.length} 个文件夹`);
  if (files.length) statsParts.push(`${files.length} 个文件`);
  const statsTxt = statsParts.length ? statsParts.join(" · ") : "空目录";

  let body = "";
  if (!dirs.length && !files.length) {
    body = `<div class="sp-empty" style="margin:48px auto 0;"><p>此目录为空</p></div>`;
  } else {
    if (visuals.length) {
      const shownVis = visuals.slice(0, 12);
      const rest = visuals.length - shownVis.length;
      const visTitle = imgCount && vidCount
        ? `图片与视频 (${visuals.length})`
        : (vidCount ? `视频 (${vidCount})` : `图片 (${imgCount})`);
      body += `
        <div class="sp-peek-sec-title">${visTitle}</div>
        <div class="sp-peek-grid">
          ${shownVis.map((media) => `
            <div class="sp-peek-card" title="${esc(media.name)}">
              <div class="sp-peek-thumb">${renderThumbInner(media, { grid: true })}</div>
              <div class="sp-peek-cap">${esc(media.name)}</div>
            </div>`).join("")}
        </div>
        ${rest > 0 ? `<div class="sp-peek-more">另有 ${rest} 项媒体</div>` : ""}`;
    }
    const chips = [
      ...dirs.map((d) => ({
        icon: ICONS.folder,
        name: d.name,
        meta: d.isEmpty ? "空" : (typeof d.itemCount === "number" ? `${d.itemCount} 项` : ""),
      })),
      ...otherFiles.map((x) => ({
        icon: kindIcon(x.kind),
        name: x.name,
        meta: fmtSize(x.size),
      })),
    ];
    if (chips.length) {
      const shownChips = chips.slice(0, 12);
      const restChips = chips.length - shownChips.length;
      const secTitle = dirs.length && otherFiles.length
        ? `子目录与文件 (${chips.length})`
        : (dirs.length ? `子目录 (${dirs.length})` : `文件 (${otherFiles.length})`);
      body += `
        <div class="sp-peek-sec-title"${visuals.length ? ` style="margin-top:14px;"` : ""}>${secTitle}</div>
        <div class="sp-peek-list">
          ${shownChips.map((c) => `
            <div class="sp-peek-chip" title="${esc(c.name)}">
              ${c.icon}
              <span class="sp-peek-chip-name">${esc(c.name)}</span>
              ${c.meta ? `<span class="sp-peek-chip-meta">${esc(c.meta)}</span>` : ""}
            </div>`).join("")}
        </div>
        ${restChips > 0 ? `<div class="sp-peek-more">另有 ${restChips} 项</div>` : ""}`;
    }
  }

  return `
    <div class="sp-stage is-solid">
      <div class="sp-folder-peek">
        <div class="sp-peek-head">
          <div class="sp-peek-title">${ICONS.folder}<span class="sp-peek-title-txt">${esc(peek.dirName)}</span></div>
          <span class="sp-peek-stats">${esc(statsTxt)}</span>
        </div>
        ${body}
      </div>
    </div>`;
}

function renderStage(selectedItem) {
  const eff = getEffectiveStageFile();
  if (eff.isFolderPeek) {
    return renderFolderPeek(eff.peek);
  }
  const f = eff.file;
  const isPeek = eff.isPeek;
  if (!f) {
    return `<div class="sp-stage is-solid"><div class="sp-empty">
      <h3>这里还没有选中文件</h3>
      <p>从左侧浏览目录、查看「最近」，或按 <code>⌘K</code> 跨目录秒搜。</p>
      <button type="button" class="primary" data-open-palette="1">⌘K 快速找文件</button>
    </div></div>`;
  }

  const list = visibleList();
  const arrows = !isPeek && list.length > 1
    ? `<button type="button" class="sp-nav-arrow prev" data-step="-1" title="上一项 (↑ / ←)" aria-label="上一项">${ICONS.chevLeft}</button>
       <button type="button" class="sp-nav-arrow next" data-step="1" title="下一项 (↓ / →)" aria-label="下一项">${ICONS.chevRight}</button>`
    : "";

  if (f.kind === "image") {
    const tf = isPeek
      ? "translate3d(0px, 0px, 0) scale(1)"
      : `translate3d(${STATE.panX}px, ${STATE.panY}px, 0) scale(${STATE.zoom})`;
    return `
      <div class="sp-stage">
        <div class="sp-img-viewport${!isPeek && STATE.zoom > 1.01 ? " is-zoomed" : ""}" data-pan-surface="1" title="${isPeek ? "点击打开 · Esc 还原" : "双指捏合缩放 · 双指滑动/拖拽移动 · 双击定点原寸"}">
          ${arrows}
          <div class="sp-img-transform" style="transform:${tf}"><img id="sp-main-img" src="${esc(f.url)}" alt="${esc(f.name)}" /></div>
        </div>
      </div>`;
  }

  if (f.kind === "html") {
    if (!isPeek && STATE.htmlView === "source") {
      return `<div class="sp-stage is-solid">${arrows}${renderSourceInner(f)}</div>`;
    }
    const isFramed = !isPeek && STATE.htmlWidth !== "auto";
    const widthStyle = isFramed ? `width:${STATE.htmlWidth}px;max-width:100%;` : "width:100%;";
    return `
      <div class="sp-stage is-solid">
        ${arrows}
        <div class="sp-html-stage${isFramed ? " is-framed" : ""}">
          <div class="sp-html-frame-box" style="${widthStyle}">
            <iframe id="sp-html-frame" src="${esc(urlWithBust(f.url))}" sandbox="allow-scripts allow-same-origin allow-forms allow-popups"></iframe>
          </div>
        </div>
      </div>`;
  }

  if (f.kind === "video") {
    const posterAttr = (f.gridThumbUrl || f.thumbUrl) ? ` poster="${esc(gridThumbSrc(f))}"` : "";
    return `<div class="sp-stage is-solid">${arrows}<div class="sp-media-stage"><video id="sp-video" src="${esc(f.url)}"${posterAttr} preload="metadata" controls></video></div></div>`;
  }

  if (f.kind === "audio") {
    return `
      <div class="sp-stage is-solid">
        ${arrows}
        <div class="sp-audio-card">
          <div style="font-weight:500;">${esc(f.name)}</div>
          <div style="font-size:11px;color:var(--fg-3);margin-top:4px;">${fmtSize(f.size)}</div>
          <audio src="${esc(f.url)}" controls></audio>
        </div>
      </div>`;
  }

  if (f.kind === "pdf") {
    return `<div class="sp-stage is-solid">${arrows}<iframe class="sp-pdf-frame" src="${esc(f.url)}"></iframe></div>`;
  }

  if (f.kind === "markdown" && (isPeek || STATE.mdView === "render")) {
    const entry = STATE.textCache[f.path];
    if (!entry) return `<div class="sp-stage is-solid">${arrows}<div class="sp-empty"><p>正在读取排版...</p></div></div>`;
    return `<div class="sp-stage is-solid">${arrows}<div class="sp-doc-scroll"><article class="sp-md">${renderMarkdown(entry.text, f)}</article></div></div>`;
  }

  return `<div class="sp-stage is-solid">${arrows}${renderSourceInner(f)}</div>`;
}

function renderSourceInner(f) {
  const entry = STATE.textCache[f.path];
  if (!entry) return `<div class="sp-empty"><p>正在读取文本...</p></div>`;
  let txt = entry.text || "";
  if (f.ext === ".json") {
    try { txt = JSON.stringify(JSON.parse(txt), null, 2); } catch {}
  }
  const lines = txt.split("\n");
  return `
    <div class="sp-doc-scroll">
      ${entry.truncated ? `<p style="color:#d29922;font-size:12px;margin-top:0;">文件较大，仅显示前 512 KB。</p>` : ""}
      <div class="sp-source">
        ${lines.map((ln, idx) => `<div class="sp-source-line"><span class="sp-source-ln">${idx + 1}</span><span>${esc(ln)}</span></div>`).join("")}
      </div>
    </div>`;
}

function renderFilmstrip(f) {
  if (getEffectivePeekState()) return "";
  if (!f || f.kind !== "image") return "";
  const imgs = currentDirFiles().filter((x) => x.kind === "image");
  if (imgs.length <= 1) return "";
  return `
    <div class="sp-filmstrip">
      ${imgs.map((x) => `<button type="button" class="sp-film${x.path === f.path ? " is-selected" : ""}" data-select-file="${esc(x.path)}" title="${esc(x.name)}"><img src="${esc(thumbSrc(x))}" alt="" loading="lazy" decoding="async" /></button>`).join("")}
    </div>`;
}

function render() {
  const f = STATE.selectedItem;
  rootEl.innerHTML = `
    <div class="sp-shell">
      <header class="sp-top">
        <button type="button" class="icon-xs${STATE.sideOpen ? " is-active" : ""}" data-toggle-side="1" title="展开/收起目录栏 (E)" aria-label="目录栏">${ICONS.sidebar}</button>
        <div class="sp-crumbs-wrap">
          <div class="sp-crumbs" id="sp-crumbs">${renderBreadcrumbs()}</div>
        </div>
        <div class="sp-top-actions">
          <button type="button" class="icon-xs" data-open-palette="1" title="跨目录快搜 (⌘K / /)" aria-label="快搜">${ICONS.search}</button>
          <button type="button" class="xs sp-top-copy" data-copy-file="1" ${f ? "" : "disabled"} title="拷贝文件本体进剪贴板 (⌘C)">${ICONS.copy}<span>拷贝</span></button>
          <button type="button" class="icon-xs danger-ghost" data-trash-ask="1" ${f ? "" : "disabled"} title="移入废纸篓 (⌘⌫)" aria-label="移入废纸篓">${ICONS.trash}</button>
          <button type="button" class="icon-xs" data-more-menu="1" title="更多操作" aria-label="更多">${ICONS.more}</button>
        </div>
      </header>
      ${STATE.pluginUpdate?.needsRestart && !STATE.updateBannerDismissed ? `
        <div class="sp-update-banner" role="status">
          ${ICONS.refresh}
          <span class="sp-update-banner-text">已自动更新到 v${esc(STATE.pluginUpdate.version || STATE.version)}，重启 Antigravity 即可启用最新后端</span>
          <button type="button" class="icon-xs" data-dismiss-update="1" title="关闭提示" aria-label="关闭">${ICONS.close}</button>
        </div>` : ""}
      <div class="sp-main">
        ${renderSidebar()}
        <main class="sp-stage-wrap">
          ${renderStage(f)}
          ${renderStatusBar(f)}
          ${renderFilmstrip(f)}
        </main>
      </div>
      <div id="sp-overlays-host">${renderOverlaysHtml()}</div>
    </div>`;

  bindStageMedia();
  bindCrumbsScroll();
  if (!STATE.editingPath) {
    syncCrumbsRail(true);
  } else {
    const inp = document.getElementById("sp-path-input");
    if (inp) { inp.focus(); inp.select(); }
  }
}

/* ---------- 跨目录快搜 ---------- */
function openPalette() {
  closeTransientOverlays();
  STATE.paletteOpen = true;
  STATE.paletteIdx = 0;
  patchOverlays();
  requestAnimationFrame(() => {
    const pinp = document.getElementById("sp-palette-input");
    if (pinp) pinp.focus();
  });
  runPaletteSearch(STATE.paletteQuery);
}

function runPaletteSearch(q) {
  STATE.paletteQuery = q;
  clearTimeout(STATE.paletteTimer);
  STATE.paletteTimer = setTimeout(async () => {
    try {
      const data = await callAppTool("app_search_files", { query: q, filter: STATE.filter, limit: 40 });
      STATE.paletteResults = data.files || [];
      STATE.paletteIdx = 0;
      if (STATE.paletteOpen) {
        const listEl = rootEl.querySelector(".sp-modal-list");
        if (listEl) {
          listEl.innerHTML = STATE.paletteResults.map((f, i) => `
            <button type="button" class="sp-item${i === 0 ? " is-selected" : ""}" data-palette-pick="${i}">
              <span class="sp-item-thumb">${renderThumbInner(f)}</span>
              <span class="sp-item-text">
                <span class="sp-item-name">${esc(f.name)}</span>
                <span class="sp-item-sub">${esc(fmtTime(f.mtimeMs))} · ${esc(f.rel)}</span>
              </span>
            </button>`).join("") || `<div class="sp-side-empty">未找到匹配文件</div>`;
        }
      }
    } catch {}
  }, 90);
}

function findFileByPath(p) {
  return STATE.files.find((x) => x.path === p)
    || STATE.recentFiles.find((x) => x.path === p)
    || (STATE.selectedItem && STATE.selectedItem.path === p ? STATE.selectedItem : null);
}

/* ---------- 点击、悬停与右键事件委托 ---------- */
rootEl.addEventListener("contextmenu", (e) => {
  if (e.target.closest("#sp-crumbs")) {
    e.preventDefault();
    closeCrumbMenu({ restore: true });
    STATE.editingPath = true;
    render();
    return;
  }
  const row = e.target.closest("[data-ctx-file]");
  if (!row) return;
  e.preventDefault();
  const f = findFileByPath(row.dataset.ctxFile);
  if (!f) return;
  closeTransientOverlays({ restoreCrumb: true });
  STATE.ctxMenu = { x: e.clientX, y: e.clientY, file: f };
  patchOverlays();
});

/* 视频首帧缩略图加载失败时优雅退回单色圆润播放图标（无内联 JS，兼容严格 CSP） */
rootEl.addEventListener("error", (e) => {
  const t = e.target;
  if (t && t.tagName === "IMG" && t.dataset && t.dataset.vidThumb === "1") {
    const wrap = t.closest(".sp-vid-thumb-wrap");
    if (wrap) wrap.classList.add("is-fallback");
  }
}, true);

rootEl.addEventListener("pointermove", (e) => {
  const rowNow = STATE.crumbMenu ? e.target.closest("[data-crumb-row]") : null;
  if (Math.abs(e.clientX - lastPointerXY.x) < 1 && Math.abs(e.clientY - lastPointerXY.y) < 1) {
    if (!rowNow || Number(rowNow.dataset.crumbRow) === STATE.crumbMenu?.focusIdx) return;
  }
  lastPointerXY = { x: e.clientX, y: e.clientY };
  if (!STATE.crumbMenu) return;

  const drillBtn = e.target.closest("[data-crumb-drill]");
  if (!crumbDrillArmed) {
    const dist = Math.hypot(lastPointerXY.x - crumbDrillLockXY.x, lastPointerXY.y - crumbDrillLockXY.y);
    if (!drillBtn || dist >= 16) crumbDrillArmed = true;
  }

  if (drillBtn) {
    clearTimeout(crumbGlideTimer);
    const idx = Number(drillBtn.dataset.crumbDrill);
    if (idx !== STATE.crumbMenu.focusIdx) {
      focusCrumbRow(idx, { scroll: false, preview: true });
    }
    if (crumbDrillArmed && crumbDrillTargetIdx !== idx) {
      clearCrumbDrillHover();
      crumbDrillTargetIdx = idx;
      drillBtn.classList.add("is-hover-arming");
      crumbDrillTimer = setTimeout(() => {
        if (!STATE.crumbMenu) return;
        const item = STATE.crumbMenu.items[idx];
        if (!item || item.type !== "dir") return;
        crumbDrillArmed = false;
        crumbDrillLockXY = { ...lastPointerXY };
        clearCrumbDrillHover();
        drillCrumbFolder(item.data);
      }, 240);
    }
    return;
  }

  clearCrumbDrillHover();

  const row = e.target.closest("[data-crumb-row]");
  if (row) {
    clearTimeout(crumbGlideTimer);
    const idx = Number(row.dataset.crumbRow);
    if (idx !== STATE.crumbMenu.focusIdx) {
      focusCrumbRow(idx, { scroll: false, preview: true });
    }
    return;
  }

  const crumbBtn = e.target.closest("[data-crumb-idx]");
  if (crumbBtn) {
    const nextIdx = Number(crumbBtn.dataset.crumbIdx);
    if (nextIdx !== STATE.crumbMenu.crumbIdx) {
      clearTimeout(crumbGlideTimer);
      crumbGlideTimer = setTimeout(() => {
        if (!STATE.crumbMenu) return;
        const freshBtn = rootEl.querySelector(`.sp-crumb-btn[data-crumb-idx="${nextIdx}"]`);
        if (freshBtn) openCrumbMenu(nextIdx, freshBtn, { preserveSnapshot: true });
      }, 45);
    }
  }
});

rootEl.addEventListener("click", async (e) => {
  const target = e.target;
  if (target.id === "sp-palette-overlay") { STATE.paletteOpen = false; patchOverlays(); return; }

  const copyBtn = target.closest("[data-crumb-copy]");
  if (copyBtn) {
    e.stopPropagation();
    const item = STATE.crumbMenu?.items[Number(copyBtn.dataset.crumbCopy)];
    if (item && item.type === "file") copyRealFile(item.data);
    return;
  }

  const copyPathBtn = target.closest("[data-crumb-copypath]");
  if (copyPathBtn) {
    e.stopPropagation();
    const item = STATE.crumbMenu?.items[Number(copyPathBtn.dataset.crumbCopypath)];
    if (item) copyPathText(item.data);
    return;
  }

  const drillBtn = target.closest("[data-crumb-drill]");
  if (drillBtn) {
    e.stopPropagation();
    const item = STATE.crumbMenu?.items[Number(drillBtn.dataset.crumbDrill)];
    if (item && item.type === "dir") drillCrumbFolder(item.data);
    return;
  }

  const btn = target.closest("[data-toggle-side],[data-close-drawer],[data-nav-dir],[data-edit-path],[data-crumb-idx],[data-close-crumb],[data-crumb-back],[data-crumb-row],[data-side-tab],[data-filter-menu],[data-pick-filter],[data-select-file],[data-step],[data-zoom],[data-html-w],[data-html-src],[data-refresh-html],[data-md-view],[data-v-rate],[data-copy-file],[data-trash-ask],[data-trash-yes],[data-trash-no],[data-rename-yes],[data-rename-no],[data-more-menu],[data-close-menus],[data-menu-act],[data-toggle-sort],[data-toggle-bm],[data-bm-del],[data-refresh-recent],[data-open-palette],[data-palette-pick],[data-md-link]");
  if (!btn) {
    if (target.id === "sp-crumbs" || target.classList?.contains("sp-crumbs-wrap")) {
      closeCrumbMenu({ restore: true });
      STATE.editingPath = true;
      render();
    }
    return;
  }

  if (btn.dataset.closeCrumb) {
    closeCrumbMenu({ restore: true });
  } else if (btn.dataset.crumbIdx !== undefined) {
    openCrumbMenu(Number(btn.dataset.crumbIdx), btn);
  } else if (btn.dataset.crumbBack) {
    popCrumbStack();
  } else if (btn.dataset.crumbRow !== undefined) {
    const item = STATE.crumbMenu?.items[Number(btn.dataset.crumbRow)];
    if (!item) return;
    closeCrumbMenu({ restore: false });
    if (item.type === "dir") {
      openPath(item.data.path);
    } else if (item.data.dir === STATE.dir && STATE.files.some((x) => x.path === item.data.path)) {
      selectFile(item.data, { reset: true });
    } else {
      openPath(item.data.path);
    }
  } else if (btn.dataset.toggleSide) {
    toggleSidebar();
  } else if (btn.dataset.closeDrawer) {
    toggleSidebar(false);
  } else if (btn.dataset.closeMenus) {
    closeTransientOverlays({ restoreCrumb: true });
    patchOverlays();
  } else if (btn.dataset.filterMenu) {
    const rect = btn.getBoundingClientRect();
    const opening = !STATE.filterMenu;
    closeTransientOverlays({ restoreCrumb: true });
    if (opening) STATE.filterMenu = { top: rect.bottom + 4, left: rect.left - 80 };
    patchOverlays();
  } else if (btn.dataset.pickFilter) {
    STATE.filter = btn.dataset.pickFilter;
    closeTransientOverlays({ restoreCrumb: true });
    patchOverlays();
    callAppTool("app_state_update", { viewPrefs: { filter: STATE.filter } }).catch(() => {});
    if (STATE.sideTab === "recent") await loadRecent();
    else { patchSidebarControls(); patchSidebarList(); updateStatusMeta(); }
  } else if (btn.dataset.moreMenu) {
    const opening = !STATE.moreMenu;
    closeTransientOverlays({ restoreCrumb: true });
    STATE.moreMenu = opening;
    patchOverlays();
  } else if (btn.dataset.menuAct) {
    const act = btn.dataset.menuAct;
    const f = findFileByPath(btn.dataset.menuTarget);
    closeTransientOverlays({ restoreCrumb: true });
    patchOverlays();
    if (act === "copy_file") copyRealFile(f);
    else if (act === "copy_path") copyPathText(f);
    else if (act === "reveal") revealInFinder(f);
    else if (act === "open") openWithSystem(f);
    else if (act === "edit_path") { STATE.editingPath = true; render(); }
    else if (act === "rename") askRename(f);
    else if (act === "trash") askTrash(f);
    else if (act === "check_update") {
      showToast("正在检查更新...", 4000);
      try {
        const res = await callAppTool("app_check_plugin_update", { force: true });
        STATE.pluginUpdate = res;
        if (res.version) STATE.version = res.version;
        if (res.status === "updated") STATE.updateBannerDismissed = false;
        if (res.status === "not_git") {
          const cmd = "帮我把 ~/.gemini/config/plugins/studio-previewer 切换为 git clone https://github.com/juzi1234566/studio-previewer 安装（旧目录先备份），开启自动更新。";
          try { await navigator.clipboard.writeText(cmd); } catch {}
          showToast("当前非 git 安装，已复制一键切换口令", 3800);
        } else {
          showToast(res.summary || "检查完成", 3200);
        }
        render();
      } catch (err) {
        showToast(`检查更新失败：${err.message}`, 3200);
      }
    }
  } else if (btn.dataset.dismissUpdate) {
    STATE.updateBannerDismissed = true;
    render();
  } else if (btn.dataset.navDir) {
    openPath(btn.dataset.navDir);
  } else if (btn.dataset.editPath) {
    closeCrumbMenu({ restore: true });
    STATE.editingPath = true;
    render();
  } else if (btn.dataset.sideTab) {
    STATE.sideTab = btn.dataset.sideTab;
    STATE.sideQuery = "";
    const finp = document.getElementById("sp-side-filter");
    if (finp) finp.value = "";
    if (STATE.sideTab === "recent") await loadRecent();
    else render();
  } else if (btn.dataset.toggleSort) {
    await toggleSortBy();
  } else if (btn.dataset.selectFile) {
    const pool = btn.dataset.fromRecent === "1" ? STATE.recentFiles : STATE.files;
    const item = pool.find((x) => x.path === btn.dataset.selectFile);
    if (item) {
      if (window.innerWidth <= 540) STATE.sideOpen = false;
      if (btn.dataset.fromRecent === "1" && item.dir !== STATE.dir) {
        openPath(item.path, { keepView: true, closeDrawer: true });
      } else {
        selectFile(item, { reset: true });
      }
    }
  } else if (btn.dataset.step) {
    stepSelection(Number(btn.dataset.step));
  } else if (btn.dataset.zoom) {
    const act = btn.dataset.zoom;
    if (act === "fit") resetZoom();
    else if (act === "actual") toggleActualZoom();
    else if (act === "in") STATE.zoom = Math.min(10, STATE.zoom * 1.25);
    else if (act === "out") STATE.zoom = Math.max(0.2, STATE.zoom * 0.8);
    applyZoomTransform(true);
  } else if (btn.dataset.htmlW) {
    STATE.htmlView = "render";
    STATE.htmlWidth = btn.dataset.htmlW;
    render();
  } else if (btn.dataset.htmlSrc) {
    STATE.htmlView = STATE.htmlView === "source" ? "render" : "source";
    if (STATE.htmlView === "source") loadTextIfNeeded(STATE.selectedItem);
    render();
  } else if (btn.dataset.refreshHtml) {
    STATE.cacheBust = Date.now();
    render();
    showToast("已刷新");
  } else if (btn.dataset.mdView) {
    STATE.mdView = btn.dataset.mdView;
    if (STATE.selectedItem) loadTextIfNeeded(STATE.selectedItem);
    render();
  } else if (btn.dataset.vRate) {
    STATE.videoRate = Number(btn.dataset.vRate);
    const v = document.getElementById("sp-video");
    if (v) v.playbackRate = STATE.videoRate;
    render();
  } else if (btn.dataset.copyFile) {
    copyRealFile();
  } else if (btn.dataset.trashAsk) {
    askTrash();
  } else if (btn.dataset.trashYes) {
    confirmTrashFile();
  } else if (btn.dataset.trashNo) {
    STATE.confirmTrash = null;
    patchOverlays();
  } else if (btn.dataset.renameYes) {
    commitRename();
  } else if (btn.dataset.renameNo) {
    STATE.renameTarget = null;
    patchOverlays();
  } else if (btn.dataset.toggleBm) {
    toggleBookmarkCurrentDir();
  } else if (btn.dataset.bmDel) {
    const res = await callAppTool("app_state_update", { removeBookmark: btn.dataset.bmDel });
    STATE.bookmarks = res.bookmarks || [];
    patchSidebarList();
  } else if (btn.dataset.refreshRecent) {
    await loadRecent(true);
  } else if (btn.dataset.openPalette) {
    openPalette();
  } else if (btn.dataset.palettePick !== undefined) {
    const item = STATE.paletteResults[Number(btn.dataset.palettePick)];
    if (item) openPath(item.path, { closePalette: true, closeDrawer: true });
  } else if (btn.dataset.mdLink) {
    e.preventDefault();
    const raw = btn.dataset.mdLink.split("#")[0];
    if (raw && STATE.selectedItem) {
      const parts = STATE.selectedItem.dir.split("/").filter(Boolean);
      for (const seg of raw.split("/")) {
        if (!seg || seg === ".") continue;
        if (seg === "..") parts.pop();
        else parts.push(seg);
      }
      openPath("/" + parts.join("/"));
    }
  }
});

/* 输入事件：局部无闪烁更新，保护中文输入法 */
rootEl.addEventListener("input", (e) => {
  if (e.target.id === "sp-palette-input") runPaletteSearch(e.target.value);
  else if (e.target.id === "sp-side-filter") {
    STATE.sideQuery = e.target.value;
    patchSidebarList();
  } else if (e.target.id === "sp-zoom-slider") {
    const pct = Number(e.target.value);
    STATE.zoom = Math.max(0.2, Math.min(8, pct / 100));
    applyZoomTransform(false);
  }
});

rootEl.addEventListener("blur", (e) => {
  if (e.target.id === "sp-path-input") {
    STATE.editingPath = false;
    render();
  }
}, true);

/* 双击图片平滑切换 适配 ↔ 定点原寸 */
rootEl.addEventListener("dblclick", (e) => {
  const surf = e.target.closest("[data-pan-surface]");
  if (!surf || e.target.closest("button")) return;
  toggleActualZoom(e.clientX, e.clientY);
  applyZoomTransform(true);
});

/* 拖拽平移与连续阻尼感指针中心缩放 */
let dragging = false;
let dragStartX = 0, dragStartY = 0, panStartX = 0, panStartY = 0;

rootEl.addEventListener("pointerdown", (e) => {
  const surf = e.target.closest("[data-pan-surface]");
  if (!surf || e.target.closest("button") || STATE.zoom <= 1.01) return;
  panSurfCache = { w: surf.clientWidth, h: surf.clientHeight };
  dragging = true;
  dragStartX = e.clientX;
  dragStartY = e.clientY;
  panStartX = STATE.panX;
  panStartY = STATE.panY;
  surf.classList.add("is-dragging");
});

window.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  STATE.panX = panStartX + (e.clientX - dragStartX);
  STATE.panY = panStartY + (e.clientY - dragStartY);
  applyZoomTransform(false);
});

window.addEventListener("pointerup", () => {
  if (dragging) {
    dragging = false;
    rootEl.querySelectorAll(".is-dragging").forEach((el) => el.classList.remove("is-dragging"));
  }
});

rootEl.addEventListener("wheel", (e) => {
  const crumbs = e.target.closest(".sp-crumbs");
  if (crumbs) {
    if (crumbs.scrollWidth > crumbs.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      crumbs.scrollLeft += e.deltaY;
      syncCrumbsRail(false);
    }
    return;
  }
  const film = e.target.closest(".sp-filmstrip");
  if (film) {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      film.scrollLeft += e.deltaY;
    }
    return;
  }
  if (STATE.crumbMenu) return;
  const surf = e.target.closest("[data-pan-surface]");
  if (!surf) return;
  e.preventDefault();
  const mult = e.deltaMode === 1 ? 24 : e.deltaMode === 2 ? 120 : 1;
  const rawX = e.deltaX * mult;
  const rawY = e.deltaY * mult;

  // 通道 A：缩放（macOS 触控板双指捏合 / ⌘+滚轮 / Ctrl+滚轮）
  if (e.ctrlKey || e.metaKey) {
    const rect = surf.getBoundingClientRect();
    panSurfCache = { w: rect.width, h: rect.height };
    const cx = e.clientX - (rect.left + rect.width / 2);
    const cy = e.clientY - (rect.top + rect.height / 2);
    const oldZoom = STATE.zoom;
    const clamped = Math.max(-120, Math.min(120, rawY));
    const factor = Math.exp(-clamped * 0.019);
    const nextZoom = Math.max(0.2, Math.min(10, oldZoom * factor));
    if (oldZoom > 1.02 && nextZoom < oldZoom && nextZoom <= 1.04 && nextZoom >= 0.90) {
      resetZoom();
      applyZoomTransform(false);
      return;
    }
    const ratio = nextZoom / oldZoom;
    STATE.panX = cx - (cx - STATE.panX) * ratio;
    STATE.panY = cy - (cy - STATE.panY) * ratio;
    STATE.zoom = nextZoom;
    applyZoomTransform(false);
    return;
  }

  // 通道 B：双指直接平移（无需点按拖拽，1:1 跟手 + 原生惯性）
  if (STATE.zoom > 1.01) {
    STATE.panX -= rawX;
    STATE.panY -= rawY;
    applyZoomTransform(false);
  }
}, { passive: false });

/* 键盘快捷键 */
window.addEventListener("keydown", (e) => {
  const meta = e.metaKey || e.ctrlKey;
  if (meta && (e.key.toLowerCase() === "k" || e.key.toLowerCase() === "p")) { e.preventDefault(); openPalette(); return; }
  if (meta && e.key.toLowerCase() === "l") { e.preventDefault(); closeCrumbMenu({ restore: true }); STATE.editingPath = true; render(); return; }
  if (meta && e.altKey && e.key.toLowerCase() === "c") {
    e.preventDefault();
    const focused = STATE.crumbMenu && STATE.crumbMenu.focusIdx >= 0 ? STATE.crumbMenu.items[STATE.crumbMenu.focusIdx] : null;
    copyPathText(focused ? focused.data : STATE.selectedItem);
    return;
  }
  if (meta && e.key === "ArrowUp" && !isEditableTarget(e.target)) {
    e.preventDefault();
    if (STATE.crumbMenu) {
      closeCrumbMenu({ restore: true });
      return;
    }
    let dirIdx = -1;
    for (let i = STATE.crumbSegs.length - 1; i >= 0; i--) {
      if (!STATE.crumbSegs[i].isFile) { dirIdx = i; break; }
    }
    if (dirIdx < 0 && STATE.crumbSegs.length) dirIdx = STATE.crumbSegs.length - 1;
    const btn = rootEl.querySelector(`.sp-crumb-btn[data-crumb-idx="${dirIdx}"]`);
    if (btn) openCrumbMenu(dirIdx, btn);
    return;
  }
  if (meta && e.key.toLowerCase() === "c" && !isEditableTarget(e.target)) {
    const selText = window.getSelection ? window.getSelection().toString() : "";
    if (!selText) {
      const focused = STATE.crumbMenu && STATE.crumbMenu.focusIdx >= 0 ? STATE.crumbMenu.items[STATE.crumbMenu.focusIdx] : null;
      if (focused && focused.type === "file") { e.preventDefault(); copyRealFile(focused.data); return; }
      if (STATE.selectedItem) { e.preventDefault(); copyRealFile(); return; }
    }
  }
  if (meta && e.key.toLowerCase() === "o") { e.preventDefault(); revealInFinder(); return; }
  if (meta && e.key === "Backspace" && STATE.selectedItem) { e.preventDefault(); askTrash(); return; }
  if (e.target.id === "sp-path-input") {
    if (e.key === "Enter") { e.preventDefault(); const v = e.target.value.trim(); STATE.editingPath = false; v ? openPath(v) : render(); }
    else if (e.key === "Escape") { STATE.editingPath = false; render(); }
    return;
  }
  if (e.target.id === "sp-rename-input") {
    if (e.key === "Enter") { e.preventDefault(); commitRename(); }
    else if (e.key === "Escape") { STATE.renameTarget = null; patchOverlays(); }
    return;
  }
  if (STATE.confirmTrash) {
    if (e.key === "Enter") { e.preventDefault(); confirmTrashFile(); return; }
    if (e.key === "Escape") { e.preventDefault(); STATE.confirmTrash = null; patchOverlays(); return; }
  }
  if (STATE.crumbMenu) {
    const m = STATE.crumbMenu;
    if (e.key === "Escape") { e.preventDefault(); closeCrumbMenu({ restore: true }); return; }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!m.items.length) return;
      const next = m.focusIdx < 0 ? 0 : (m.focusIdx + 1) % m.items.length;
      focusCrumbRow(next, { scroll: true, preview: true });
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!m.items.length) return;
      const next = m.focusIdx <= 0 ? m.items.length - 1 : m.focusIdx - 1;
      focusCrumbRow(next, { scroll: true, preview: true });
      return;
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      const it = m.focusIdx >= 0 ? m.items[m.focusIdx] : null;
      if (it && it.type === "dir") {
        drillCrumbFolder(it.data);
      } else if (m.crumbIdx < STATE.crumbSegs.length - 1) {
        const nextIdx = m.crumbIdx + 1;
        const nextBtn = rootEl.querySelector(`.sp-crumb-btn[data-crumb-idx="${nextIdx}"]`);
        if (nextBtn) openCrumbMenu(nextIdx, nextBtn, { preserveSnapshot: true });
      }
      return;
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      popCrumbStack();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const it = m.focusIdx >= 0 ? m.items[m.focusIdx] : null;
      if (!it) { closeCrumbMenu({ restore: true }); return; }
      closeCrumbMenu({ restore: false });
      if (it.type === "dir") openPath(it.data.path);
      else if (it.data.dir === STATE.dir && STATE.files.some((x) => x.path === it.data.path)) selectFile(it.data, { reset: true });
      else openPath(it.data.path);
      return;
    }
  }
  if (STATE.moreMenu || STATE.filterMenu || STATE.ctxMenu) {
    if (e.key === "Escape") { closeTransientOverlays(); patchOverlays(); return; }
  }
  if (STATE.paletteOpen) {
    if (e.key === "Escape") { STATE.paletteOpen = false; patchOverlays(); }
    else if (e.key === "ArrowDown") {
      e.preventDefault();
      STATE.paletteIdx = Math.min(STATE.paletteResults.length - 1, STATE.paletteIdx + 1);
      rootEl.querySelectorAll(".sp-modal-list .sp-item").forEach((el, i) => el.classList.toggle("is-selected", i === STATE.paletteIdx));
      const cur = rootEl.querySelector(".sp-modal-list .sp-item.is-selected");
      if (cur) cur.scrollIntoView({ block: "nearest" });
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      STATE.paletteIdx = Math.max(0, STATE.paletteIdx - 1);
      rootEl.querySelectorAll(".sp-modal-list .sp-item").forEach((el, i) => el.classList.toggle("is-selected", i === STATE.paletteIdx));
      const cur = rootEl.querySelector(".sp-modal-list .sp-item.is-selected");
      if (cur) cur.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      e.preventDefault();
      const item = STATE.paletteResults[STATE.paletteIdx];
      if (item) openPath(item.path, { closePalette: true, closeDrawer: true });
    }
    return;
  }
  if (isEditableTarget(e.target)) return;

  const k = e.key;
  if (k === "/") { e.preventDefault(); openPalette(); return; }
  if (k === "F2" && STATE.selectedItem) { e.preventDefault(); askRename(); return; }
  if (k === "ArrowDown" || k === "ArrowRight") { e.preventDefault(); stepSelection(1); return; }
  if (k === "ArrowUp" || k === "ArrowLeft") { e.preventDefault(); stepSelection(-1); return; }
  if (k === "e" || k === "E") { toggleSidebar(); return; }
  if (k === "r" || k === "R") {
    clearPeekCache();
    if (STATE.selectedItem?.kind === "html") { STATE.cacheBust = Date.now(); render(); showToast("已刷新"); }
    else openPath(STATE.selectedItem ? STATE.selectedItem.path : STATE.dir, { keepView: true });
    return;
  }
  if (k === "0") { resetZoom(); applyZoomTransform(true); return; }
  if (k === "z" || k === "Z") { toggleActualZoom(); applyZoomTransform(true); return; }
  if (k === "+" || k === "=") { STATE.zoom = Math.min(10, STATE.zoom * 1.25); applyZoomTransform(true); return; }
  if (k === "-") { STATE.zoom = Math.max(0.2, STATE.zoom * 0.8); applyZoomTransform(true); return; }
  if (k === " " && STATE.selectedItem?.kind === "video") {
    e.preventDefault();
    const v = document.getElementById("sp-video");
    if (v) v.paused ? v.play() : v.pause();
    return;
  }
  if (k === ",") {
    const v = document.getElementById("sp-video");
    if (v) { v.pause(); v.currentTime = Math.max(0, v.currentTime - 1 / 30); }
    return;
  }
  if (k === ".") {
    const v = document.getElementById("sp-video");
    if (v) { v.pause(); v.currentTime = Math.min(v.duration || v.currentTime + 1, v.currentTime + 1 / 30); }
    return;
  }
});

/* ---------- MCP Apps 生命周期 ---------- */
app.ontoolinput = () => {
  if (!STATE.ready) {
    rootEl.innerHTML = `<div class="sp-stage is-solid"><div class="sp-empty"><p>正在打开极速预览台...</p></div></div>`;
  }
};

app.ontoolresult = (result) => {
  const sc = result?.structuredContent;
  if (sc && sc.dir) {
    toolResultReceived = true;
    STATE.ready = true;
    navSeq++;
    applyPayload(sc, false);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) {
    document.documentElement.setAttribute("data-theme", ctx.theme);
    applyDocumentTheme(ctx.theme);
  }
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

let resizeTimer = null;
window.addEventListener("resize", () => {
  panSurfCache = { w: 0, h: 0 };
  if (STATE.crumbMenu) closeCrumbMenu({ restore: true });
  if (STATE.editingPath || STATE.paletteOpen || STATE.renameTarget) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => render(), 140);
});

async function init() {
  render();
  try {
    await app.connect();
    const ctx = app.getHostContext();
    if (ctx?.theme) {
      document.documentElement.setAttribute("data-theme", ctx.theme);
      applyDocumentTheme(ctx.theme);
    }
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    await new Promise((r) => setTimeout(r, 250));
    if (toolResultReceived) return;
    const state = await callAppTool("app_state_get", {});
    if (toolResultReceived) return;
    STATE.bookmarks = state.bookmarks || [];
    STATE.workspaceRoot = state.workspaceRoot || "";
    if (state.version) STATE.version = state.version;
    if (state.pluginUpdate) STATE.pluginUpdate = state.pluginUpdate;
    if (state.viewPrefs?.sortBy) STATE.sortBy = state.viewPrefs.sortBy;
    if (state.lastDir) await openPath(state.lastFile || state.lastDir);
    if (!toolResultReceived) STATE.ready = true;
  } catch (err) {
    rootEl.innerHTML = `<div class="sp-stage is-solid"><div class="sp-empty"><h3>连接预览服务失败</h3><p>${esc(err.message)}</p></div></div>`;
  }
}

init();
