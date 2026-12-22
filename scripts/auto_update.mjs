#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolvePluginRoot(dir) {
  const base = path.basename(dir);
  if (base === "dist") return path.resolve(dir, "..", "..");
  if (base === "scripts") return path.resolve(dir, "..");
  return path.resolve(dir, "..");
}

export const PLUGIN_ROOT = resolvePluginRoot(__dirname);
export const UPDATE_CACHE_FILE = path.join(os.homedir(), ".cache", "studio-previewer", "last-update-check.json");
const UPDATE_LOCK_FILE = path.join(os.homedir(), ".cache", "studio-previewer", "update.lock");
export const AUTO_UPDATE_INTERVAL_MS = 5 * 60 * 1000;
const ERROR_RETRY_COOLDOWN_MS = 60 * 1000;
const LOCK_STALE_MS = 60 * 1000;
export const ORIGIN_REPO_URL = "https://github.com/juzi1234566/studio-previewer";
const ORIGIN_REPO_RE = /github\.com[:/]juzi1234566\/studio-previewer(?:\.git)?$/i;

export function readLastUpdateCheck() {
  try {
    const raw = JSON.parse(fs.readFileSync(UPDATE_CACHE_FILE, "utf-8"));
    return typeof raw?.ts === "number" ? raw : null;
  } catch {
    return null;
  }
}

function writeLastUpdateCheck(payload) {
  try {
    fs.mkdirSync(path.dirname(UPDATE_CACHE_FILE), { recursive: true });
    fs.writeFileSync(
      UPDATE_CACHE_FILE,
      JSON.stringify({ ...payload, ts: Date.now() }, null, 2) + "\n",
      "utf-8",
    );
  } catch {}
}

function readPluginVersion(pluginRoot = PLUGIN_ROOT) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(pluginRoot, "plugin.json"), "utf-8"));
    return String(raw?.version || "").trim();
  } catch {
    return "";
  }
}

function tryAcquireLock() {
  try {
    fs.mkdirSync(path.dirname(UPDATE_LOCK_FILE), { recursive: true });
    if (fs.existsSync(UPDATE_LOCK_FILE)) {
      const st = fs.statSync(UPDATE_LOCK_FILE);
      if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
        try { fs.unlinkSync(UPDATE_LOCK_FILE); } catch {}
      }
    }
    const fd = fs.openSync(UPDATE_LOCK_FILE, "wx");
    fs.writeSync(fd, `${process.pid}:${Date.now()}\n`);
    fs.closeSync(fd);
    return true;
  } catch {
    return false;
  }
}

function releaseLock() {
  try { fs.unlinkSync(UPDATE_LOCK_FILE); } catch {}
}

export async function isInstalledGitPlugin(pluginRoot = PLUGIN_ROOT) {
  if (!fs.existsSync(path.join(pluginRoot, ".git"))) return false;
  const normalizedRoot = pluginRoot.split(path.sep).join("/");
  if (
    !normalizedRoot.includes("/.gemini/config/plugins/") &&
    !normalizedRoot.includes("/.agents/plugins/")
  ) {
    return false;
  }
  try {
    const { stdout } = await execFileAsync("git", ["remote", "get-url", "origin"], {
      cwd: pluginRoot,
      timeout: 5000,
    });
    return ORIGIN_REPO_RE.test(stdout.trim());
  } catch {
    return false;
  }
}

export async function getGitHeadSha(pluginRoot = PLUGIN_ROOT) {
  if (!fs.existsSync(path.join(pluginRoot, ".git"))) return "";
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], {
      cwd: pluginRoot,
      timeout: 4000,
    });
    return stdout.trim();
  } catch {
    return "";
  }
}

export async function checkBundleChangedBetween(fromSha, toSha, pluginRoot = PLUGIN_ROOT) {
  if (!fromSha || !toSha || fromSha === toSha) return false;
  try {
    const { stdout } = await execFileAsync("git", ["diff", "--name-only", `${fromSha}..${toSha}`], {
      cwd: pluginRoot,
      timeout: 8000,
    });
    return stdout.split(/\r?\n/).some((line) => line.includes("server.bundle.mjs"));
  } catch {
    return false;
  }
}

export async function checkAndPullPluginUpdate({ force = false, pluginRoot = PLUGIN_ROOT } = {}) {
  const checkedAt = new Date().toISOString();
  const currentVersion = readPluginVersion(pluginRoot);

  if (process.env.STUDIO_PREVIEWER_NO_AUTO_UPDATE === "1" && !force) {
    return {
      ok: true,
      status: "disabled",
      version: currentVersion,
      summary: "已通过环境变量 STUDIO_PREVIEWER_NO_AUTO_UPDATE=1 关闭自动更新",
      checkedAt,
      needsRestart: false,
      changedFiles: [],
    };
  }

  const eligible = await isInstalledGitPlugin(pluginRoot);
  if (!eligible) {
    return {
      ok: true,
      status: "not_git",
      version: currentVersion,
      summary: "当前非 git clone 安装，无法自动拉取更新（可通过 git clone 重装开启无感自动更新）",
      checkedAt,
      needsRestart: false,
      changedFiles: [],
    };
  }

  if (!force) {
    const last = readLastUpdateCheck();
    if (last) {
      const age = Date.now() - last.ts;
      const withinInterval = last.status !== "error" ? age < AUTO_UPDATE_INTERVAL_MS : age < ERROR_RETRY_COOLDOWN_MS;
      if (withinInterval) {
        return {
          ok: last.status !== "error",
          status: last.status || "throttled",
          version: last.version || currentVersion,
          from: last.from || "",
          to: last.to || "",
          summary: last.summary || "已是最新版本（自动更新已开启）",
          checkedAt: new Date(last.ts).toISOString(),
          needsRestart: Boolean(last.needsRestart),
          changedFiles: Array.isArray(last.changedFiles) ? last.changedFiles : [],
          throttled: true,
        };
      }
    }
  }

  if (!tryAcquireLock()) {
    const last = readLastUpdateCheck();
    return {
      ok: true,
      status: last?.status || "busy",
      version: last?.version || currentVersion,
      from: last?.from || "",
      to: last?.to || "",
      summary: "另一个更新检查正在进行中，请稍候",
      checkedAt,
      needsRestart: Boolean(last?.needsRestart),
      changedFiles: Array.isArray(last?.changedFiles) ? last.changedFiles : [],
      throttled: true,
    };
  }

  try {
    const stRes = await execFileAsync("git", ["status", "--porcelain", "--untracked-files=no"], {
      cwd: pluginRoot,
      timeout: 8000,
    });
    if (stRes.stdout.trim()) {
      const state = {
        ok: true,
        status: "dirty",
        version: currentVersion,
        summary: "检测到本地有未提交改动，已跳过自动拉取以免覆盖",
        checkedAt,
        needsRestart: false,
        changedFiles: [],
      };
      writeLastUpdateCheck(state);
      return state;
    }

    await execFileAsync("git", ["fetch", "--quiet", "origin", "main"], {
      cwd: pluginRoot,
      timeout: 20000,
    });
    const headRes = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: pluginRoot, timeout: 5000 });
    const remoteRes = await execFileAsync("git", ["rev-parse", "origin/main"], { cwd: pluginRoot, timeout: 5000 });
    const fromSha = headRes.stdout.trim();
    const toSha = remoteRes.stdout.trim();

    if (fromSha === toSha) {
      const state = {
        ok: true,
        status: "up_to_date",
        version: currentVersion,
        from: fromSha.slice(0, 7),
        to: toSha.slice(0, 7),
        summary: "已是最新版本（自动更新已开启）",
        checkedAt,
        needsRestart: false,
        changedFiles: [],
      };
      writeLastUpdateCheck(state);
      return state;
    }

    const diffRes = await execFileAsync("git", ["diff", "--name-only", `${fromSha}..${toSha}`], {
      cwd: pluginRoot,
      timeout: 8000,
    });
    const changedFiles = diffRes.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    await execFileAsync("git", ["pull", "--ff-only", "origin", "main"], {
      cwd: pluginRoot,
      timeout: 20000,
    });

    const newVersion = readPluginVersion(pluginRoot) || currentVersion;
    const needsRestart = changedFiles.some((f) => f.includes("server.bundle.mjs"));
    const state = {
      ok: true,
      status: "updated",
      version: newVersion,
      from: fromSha.slice(0, 7),
      to: toSha.slice(0, 7),
      changedFiles,
      needsRestart,
      checkedAt,
      summary: needsRestart
        ? `已自动拉取 v${newVersion}（${fromSha.slice(0, 7)} → ${toSha.slice(0, 7)}），重启 Antigravity 即可启用最新后端`
        : `已自动拉取 v${newVersion} 并立即生效（${fromSha.slice(0, 7)} → ${toSha.slice(0, 7)}，更新 ${changedFiles.length} 个文件）`,
    };
    writeLastUpdateCheck(state);
    return state;
  } catch (err) {
    const rawMsg = String(err?.stderr || err?.message || "网络或 Git 异常").trim().slice(0, 160);
    const state = {
      ok: false,
      status: "error",
      version: currentVersion,
      summary: `检查更新失败：${rawMsg}`,
      checkedAt,
      needsRestart: false,
      changedFiles: [],
    };
    writeLastUpdateCheck(state);
    return state;
  } finally {
    releaseLock();
  }
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  path.basename(process.argv[1]) === "auto_update.mjs" &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  const args = new Set(process.argv.slice(2));
  if (args.has("--hook")) {
    try {
      const hasGit = fs.existsSync(path.join(PLUGIN_ROOT, ".git"));
      const disabled = process.env.STUDIO_PREVIEWER_NO_AUTO_UPDATE === "1";
      const last = readLastUpdateCheck();
      const shouldSpawn =
        hasGit &&
        !disabled &&
        (!last ||
          (last.status !== "error"
            ? Date.now() - last.ts >= AUTO_UPDATE_INTERVAL_MS
            : Date.now() - last.ts >= ERROR_RETRY_COOLDOWN_MS));
      if (shouldSpawn) {
        const child = spawn(process.execPath, [__filename, "--bg"], {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        });
        child.unref();
      }
    } catch {}
    process.stdout.write("{}\n");
    process.exit(0);
  } else if (args.has("--bg")) {
    checkAndPullPluginUpdate({ force: false })
      .catch(() => {})
      .finally(() => process.exit(0));
  } else {
    const force = args.has("--force");
    checkAndPullPluginUpdate({ force })
      .then((res) => {
        process.stdout.write(JSON.stringify(res, null, 2) + "\n");
      })
      .catch((err) => {
        process.stdout.write(JSON.stringify({ ok: false, status: "error", summary: String(err?.message || err) }) + "\n");
        process.exit(1);
      });
  }
}
