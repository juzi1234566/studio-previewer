# 极速预览台（`studio-previewer`）v2.6.0

参照 ChatGPT 与 Apple 极简圆润黑白灰设计的轻量 Antigravity 文件查找与预览插件：44px 舒展顶栏、全套 `1.5` 等宽圆头图标、真实视频首帧缩略图、顶部面包屑左列零遮挡透视、HTML/Markdown/PDF 直渲染看成品，**内置软件级双通道自动更新**。

## 安装与开启自动更新

### 方式一：Antigravity 对话口令（最推荐，自动开启更新）
直接把下面这句话发给 Antigravity：
> 帮我执行 `git clone https://github.com/juzi1234566/studio-previewer ~/.gemini/config/plugins/studio-previewer` 把极速预览台安装为全局 Antigravity 插件（若目录已存在且不是 git 仓库先备份再替换），校验通过后告诉我怎么打开。

### 方式二：命令行直接克隆（推荐，支持自动更新）
```bash
git clone https://github.com/juzi1234566/studio-previewer ~/.gemini/config/plugins/studio-previewer
```

### 方式三：`agy` CLI 安装（静态拷贝，不含自动拉取）
```bash
agy plugin install https://github.com/juzi1234566/studio-previewer
```

## 自动更新机制
- **通道 1（开新对话即查）**：`SessionStart` 钩子在后台秒级静默检查并 `git pull --ff-only origin main`（`<30ms` 放行，0 阻塞对话启动）。
- **通道 2（打开预览台自动检查 + 定时巡检）**：启动 2 秒后检查一次，之后每 30 分钟检查一次；若后端有变动，顶栏下方自动弹出重启提示条。
- **手动检查**：打开预览台 → 右上角 **「更多」** 菜单 → **「检查插件更新」**。
- **安全保护**：仅在跟踪文件干净时拉取，不覆盖本地修改；5 分钟节流。
- **关闭自动检查**：设置环境变量 `STUDIO_PREVIEWER_NO_AUTO_UPDATE=1`。

### 环境前提
- **必选**：Node.js 18+（已预打包零依赖 `mcp-app/dist/server.bundle.mjs`，无需 `npm install`）。
- **可选**：Git（开启自动更新必备）。
- **默认目录与星标**：默认打开桌面或主目录；可通过环境变量 `STUDIO_PREVIEWER_WORKSPACE` 或 `~/.config/studio-previewer/defaults.json` 自定义默认工作区与星标目录。

## 核心功能与快捷键
- **真实视频首帧缩略图**：macOS `qlmanage` + `sips` 双档缓存与 `<video poster>`，失败优雅退回播放图标。
- **零遮挡面包屑透视与速览墙**：`⌘↑` 展开同级列表，`↑`/`↓` 透视预览，停 `›` `240ms` 自动展开子层。
- **文件直操作**：`⌘K` / `/` 快搜、`⌘C` 真拷贝文件/图片本体进剪贴板、`⌥⌘C` 复制路径、`F2` 重命名、`⌘O` 访达定位、`⌘⌫` 安全移入废纸篓、`E` 切换侧栏、`Z`/`0`/双击 缩放切换。
