# 溯记 · TraceNote

[![CI](https://github.com/yling-code/TraceNote/actions/workflows/ci.yml/badge.svg)](https://github.com/yling-code/TraceNote/actions/workflows/ci.yml)
[![Windows Portable Release](https://github.com/yling-code/TraceNote/actions/workflows/release-portable.yml/badge.svg)](https://github.com/yling-code/TraceNote/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-155e5f.svg)](./LICENSE)

**简体中文** · [English](./README_EN.md)

**PDF 讲义 / 习题册 + 逐字稿 → 可跳页溯源的三层笔记 + 全量拆题错题本 + 3D 翻卡（纯本地运行）**

- 零音视频、零 `ffmpeg`、零原生 C++ 编译依赖，数据全存在本地 `./data`；Windows 提供内置 Node 22 + Poppler 的免安装便携包
- 内置免 API Key 高数示例课，打开即体验；接入单个 DeepSeek 文本 Key 即可跑通完整链路
- 每条公式、要点与习题均附原文引用（`pdf:p2` / `transcript:03:46`），点击直达原页；支持习题册按每 2 页无损拆题、持久化错题三键、3D 翻卡及 Anki / Excel 双格式 CSV 导出

[界面速览](#界面速览) · [核心特性](#核心特性) · [v0.2 新能力](#v02-新能力概览) · [快速启动](#快速启动) · [模型配置](#模型配置支持纯-deepseek) · [系统架构](#系统架构) · [CLI](#cli-命令行工具) · [FAQ](#常见问题-faq)

---

## 界面速览

| 三栏溯源阅读器（点击引用直达 PDF 物理页） | 暗色石墨夜读台 · 内置 3D 专注翻卡与双格式导出 |
| :---: | :---: |
| ![三栏溯源阅读器与公式速查](./docs/screenshots/02-reader-pdf-jump.png) | ![暗色主题 3D 闪卡专注翻面](./docs/screenshots/06b-dark-anki-studio.png) |

<details>
<summary>展开查看更多界面截图（课程工作台 / 三态错题刷题 / 亮色闪卡筛选 / 扫描页补录与降级提示 / 习题模式导入预估）</summary>

| 课程工作台 | 刷题三键（已掌握 / 再看一遍 / 不会）与错题筛选 |
| :---: | :---: |
| ![溯记课程工作台](./docs/screenshots/01-home-demo.png) | ![按章刷题与三键错题页](./docs/screenshots/04-quiz-page.png) |

| 亮色模式 3D 翻卡（轻量筛选 + Anki / Excel 双导出） | 暗色阅读器与扫描缺失页清单 / 手动补录 |
| :---: | :---: |
| ![亮色 Anki 闪卡工作台](./docs/screenshots/05-anki-csv-preview.png) | ![暗色主题阅读器与扫描页提示](./docs/screenshots/06-dark-theme-scan-warning.png) |

| 习题模式配置、免费切章预估与构建进度监控 | 分层降噪的模型与环境设置 |
| :---: | :---: |
| ![导入习题模式预估与构建进度](./docs/screenshots/07-import-estimate-job.png) | ![模型与运行环境设置页](./docs/screenshots/08-settings-advanced.png) |

</details>

---

## 核心特性

1. **零 API Key 开箱体验**：首次启动自动载入内置示例课《高等数学核心专题：微分中值定理与泰勒展开》（6 页带书签/公式/模拟扫描页 PDF + 14 分钟逐字稿 + 3 章三层笔记 + 12 道题 + 高信号精炼闪卡），不填任何密钥即可完整试用。
2. **极简依赖，纯本地隐私存储**：不装 `ffmpeg`、不编译 `better-sqlite3`，全部课程与错题记录保存在本地 `./data` 目录。仅配一个 DeepSeek 文本 Key 即可运行；遇扫描页可手动粘贴补录文字单章重建，或启用视觉模型（VLM）+ `poppler-utils` 自动识图转 LaTeX。
3. **习题册全量拆题 & 试跑无缝升级全课**：支持自动识别或手动标注整份 PDF / 页码区间为「习题模式」，按每 2 页分批无损提取原题并自动匹配参考答案页（突破每章 4–6 题上限）；基于 `inputHash` 自动跳过已完成章节、VLM 页与拆题批次，零重复扣费。
4. **单次生成三层笔记 + 精准溯源跳页**：讲义章通过单次结构化 LLM 调用产出 **精简提要 / 公式速查 / 完整笔记**（离线 KaTeX 渲染）与浮动题量练习题，句尾内联引用（`pdf:p2` / `transcript:03:46` / `推断`）点击直达原页或逐字稿高亮段落。
5. **刷题三态错题本 + 按章「再来一组」**：选择、填空、简答、计算证明全题型支持 **「已掌握 / 再看一遍 / 不会（入错题）」** 三键标记，持久化至 `mastery.jsonl` 并按内容哈希自动重绑（重建章节不丢错题）；支持按章点击「再来一组」去重追加新题。
6. **高信号 3D 翻卡 + Anki / Excel 双格式导出**：彻底去除凑数摘要卡，聚焦公式、易错点、习题与口头补充，提供「含核心概念」「仅错题/未掌握」轻量开关；支持一键导出 **Anki 2.1.55+ 专用无 BOM CSV** 或 **Windows Excel / WPS 双击零乱码 CSV（带 UTF-8 BOM）**。
7. **长教材父章折叠 & 崩溃自愈续跑**：超长拆分章节自动按 `parentTitle` 折叠归组；基于 `bootId` 心跳 + 排他锁 + 跨进程取消文件，中途断网或关闭窗口后点击续跑零重复计费。

---

## v0.2 新能力概览

- **习题册 / 拼合讲义全量拆题模式**：零 LLM 成本检测题号密集页与答案页，支持在导入页或构建页手动设置「自动识别 / 习题模式 / 纯讲义」及页码区间（如 `12-24, 35-42`）；习题专章按每 2 页分批（附上下页衔接上下文与三级截断降级）无损提取原题并合并书末答案。
- **持久化三态错题闭环与按章补题**：支持父章/子章范围 + `全部 / 错题与未掌握 / 已掌握` 实时筛选；每题解析下方三键落盘 `mastery.jsonl`；按章「再来一组」独立落盘 `questions-extra/`，重建章节不覆盖。
- **闪卡去水提纯与双 CSV 导出**：新增「含核心概念」「仅错题/未掌握」轻量筛选，并列提供「导出 Anki 专用 CSV」与「导出 Excel 可读 CSV（带 BOM）」。
- **长教材目录折叠与扫描页手动补录**：阅读器左侧目录按父章折叠聚合；扫描章清晰展示缺失页码清单，点击页码定位原图即可「手动补录文本并重建本章」。
- **只读在线演示模式 & Windows 免安装便携包**：支持 `COURSE_NOTES_READONLY_DEMO=1` 双层 403 纵深防御（刷题三键自动降级浏览器 `localStorage`，闪卡浏览器端直出 Blob 下载）；GitHub Actions 自动打包内置 Node 22 + Poppler 的 Windows 免安装便携 ZIP。

---

## 快速启动

### 方式一：Windows 免安装便携版（零依赖，推荐直接下载）

无需安装 Node.js、pnpm、Python 或 Poppler，开箱即用：

1. 前往 [**GitHub Releases**](https://github.com/yling-code/TraceNote/releases) 下载最新 `TraceNote-windows-portable-v*.zip`；
2. 将压缩包**完整解压**到任意本地目录（已通过含中文与空格长路径隔离冒烟验证）；
3. 双击目录下的 **`启动溯记.bat`**（内置 Node 22 运行时与完整 Poppler `pdftoppm` 渲染引擎），就绪后自动在默认浏览器打开 **`http://localhost:3000`**。

> **数据升级无损继承**：便携版所有课程与错题记录均存放在解压目录下的 `data/` 文件夹中；后续升级新版本时，只需将旧版 `data/` 文件夹整体复制到新版目录即可 100% 保留数据。

### 方式二：从源码启动（需 Node.js >= 22 与 pnpm）

- **Windows 源码一键启动**：克隆仓库后双击根目录 **`一键启动.bat`**，自动按需安装依赖、增量构建并拉起 `http://localhost:3000`。
- **终端手动启动（Windows / macOS / Linux）**：
  ```bash
  pnpm install
  pnpm build
  pnpm web:start
  # 浏览器打开 http://localhost:3000
  ```

### 方式三：Docker Compose（内置 `poppler-utils`，不含 `ffmpeg`）

```bash
# 1. 复制环境变量模板（可选：跳过也可先体验免 Key 示例课，后续在网页 /settings 填写 Key）
cp .env.example .env

# 2. 构建并后台启动（仅绑定本机 127.0.0.1:3000，数据持久化至 ./data）
docker compose up -d --build

# 3. 浏览器打开 http://localhost:3000
```

> **在线只读演示模式**：部署公共只读体验站时设置环境变量 `COURSE_NOTES_READONLY_DEMO=1`（Vercel 环境默认开启），Core 层与 Web 路由双层拦截全部写接口返回 `403 READONLY_DEMO`，前端刷题掌握状态自动降级至浏览器 `localStorage`。

---

## 模型配置（支持纯 DeepSeek）

打开网页端 **「设置」(`/settings`)** 配置（保存在本地 `data/config.json`，页面自动脱敏密钥），或通过根目录 `.env` 配置（详见 [.env.example](./.env.example)）：

| 模式 | 适用场景 | 配置要点 |
| :--- | :--- | :--- |
| **纯文本模式（最低门槛）** | 只有 DeepSeek 等文本模型 Key | 只填 `COURSE_NOTES_LLM_API_KEY`（预设选 DeepSeek）。文本 PDF + 习题册 + 逐字稿完整跑通；扫描页支持手动补录文字并单章重建。 |
| **单多模态模型通配** | `qwen-vl-max` / `gemini-2.5-flash` / `gpt-4o-mini` 或本地聚合网关 | 填模型地址与 Key，VLM 选「复用当前模型（`same`）」。 |
| **LLM + VLM 拆分（推荐性价比）** | 文本走 DeepSeek，扫描/公式页走 Qwen-VL 或 Gemini | 文本模型选 DeepSeek，VLM 选「独立视觉模型（`separate`）」并填视觉模型信息。 |

> **扫描页识图依赖**：启用 VLM 识图时需本机有 `pdftoppm`（**Windows 免安装便携版与 Docker 镜像均已内置**；源码运行时 Windows 可执行 `winget install oschwartz10612.Poppler`，macOS 执行 `brew install poppler`，Linux 执行 `sudo apt install poppler-utils poppler-data`）。

---

## 系统架构

> 底层 Workspace 包名（`@course-notes/core`、`@course-notes/cli`、`@course-notes/web`）、环境变量前缀（`COURSE_NOTES_*`）与本地 `./data` 存储契约 100% 向后兼容 v0.1 数据，完整架构决策见 [DECISIONS.md](./DECISIONS.md)（D-01 ~ D-18）。

```mermaid
flowchart TB
    subgraph Surfaces["交付入口（薄壳层，零核心业务逻辑）"]
        WEB["packages/web (溯记 · TraceNote Web 工作台：Next.js App Router + 离线 pdfjs + KaTeX)"]
        CLI["packages/cli (course-notes build / status / export / questions / mastery / manual-page)"]
    end

    subgraph Core["packages/core (纯 TypeScript 逻辑库，零 UI/C++ 依赖)"]
        SHARED["@course-notes/core/shared (浏览器安全类型 / 父章分组 / 三态筛选 / 双格式 CSV / 引用工具)"]
        FACADE["CourseNotesService 唯一对外门面（内置 readOnly 403 纵深防御）"]
        INGEST["免费 ingest：PDF/文本解析 + 扫描/公式/习题/答案页检测 + 稳定切章 + DP 对齐 + 费用预估"]
        BUILD["收费 build：VLM 识图 + 三层笔记/2页分批无损拆题 + 按章补题 + 去水闪卡派生"]
        ENGINE["产物即真相 JobEngine：批级/章级 inputHash + 文本水合 (manual>vlm>text) + bootId 心跳锁"]
        STORE["FSStore：Windows 安全原子写入 + mastery.jsonl 错题日志 + manual-pages 补录真相源"]
    end

    WEB -.->|"客户端组件仅引入"| SHARED
    WEB -->|"Server / API Routes 仅调用"| FACADE
    CLI -->|"仅调用"| FACADE
    FACADE --> INGEST
    FACADE --> BUILD
    BUILD --> ENGINE
    FACADE --> STORE
    ENGINE --> STORE
```

---

## CLI 命令行工具

```bash
# 初始化内置示例课并查看课程库状态（含习题章标记、错题统计、缺失扫描页清单）
pnpm cli status --seed-demo
pnpm cli status crs_demo_calculus

# 免费预分析与费用预估（支持指定习题模式与页码区间，零 API 调用）
pnpm cli build --title "高数习题册" --pdf ./workbook.pdf --content-mode exercise --exercise-pages "5-20" --estimate-only

# 试跑第 1 章或指定单章构建（加 --mock 可离线演练零费用）
pnpm cli build --title "概率论第1章" --pdf ./slides.pdf --transcript ./lecture.srt --trial --mock

# 按章「再来一组」补充不重复新题（独立落盘 questions-extra/）
pnpm cli questions --course <courseId> --chapter ch_01 --count 5 --mock

# 查询或标记刷题掌握状态（mastered / review / wrong / clear）
pnpm cli mastery --course <courseId> --set <questionId>:wrong

# 手动补录扫描页文字并一键仅重生成受影响章节
pnpm cli manual-page --course <courseId> --source <sourceId> --page 6 --text "罗尔定理证明..." --regenerate --mock

# 双格式导出：Anki 2.1.55+ 专用 CSV 或 Windows Excel 零乱码 BOM CSV（支持仅导出错题/未掌握）
pnpm cli export --course crs_demo_calculus --format anki-csv --out ./demo-anki.csv
pnpm cli export --course crs_demo_calculus --format excel-csv --include-concepts --only-unmastered --out ./demo-excel.csv
```

### 真实 API 端到端测试脚本

提供独立验证脚本 [scripts/e2e-real-api.mjs](./scripts/e2e-real-api.mjs)，用于填入个人 Key 验证全链路闭环：

```powershell
$env:COURSE_NOTES_LLM_API_KEY="sk-your-deepseek-key"
$env:COURSE_NOTES_LLM_BASE_URL="https://api.deepseek.com/v1"
$env:COURSE_NOTES_LLM_MODEL="deepseek-chat"
node scripts/e2e-real-api.mjs --pdf .\slides.pdf --transcript .\lecture.srt --trial
```

---

## 常见问题 FAQ

- **Q：没有安装 Node.js、也没有 API Key 可以体验吗？**  
  可以。Windows 用户直接下载 Releases 中的免安装便携包解压双击 `启动溯记.bat` 即可体验内置高数示例课（支持 PDF 跳页、KaTeX 三层笔记、三态刷题、3D 闪卡翻面与双格式 CSV 导出）；导入个人资料也可免费切章预估或勾选「离线演练」。
- **Q：遇到纯图片扫描 PDF 但没配视觉模型怎么办？**  
  系统不会崩溃：不仅明确列出缺失扫描页清单（点击页码直达左侧 PDF 原页），还支持直接在阅读器内**手动粘贴补录该页文字并一键重建当前章**，不改变整书切章结构。
- **Q：整本习题集或讲义末尾附带的几页课后习题会被限制在 4–6 题吗？**  
  不会。系统会自动检测（也支持手动指定整份 PDF 或页码区间为「习题模式」），将习题页按每 2 页分批全量提取原题、保留相似数学小题并自动匹配书末参考答案页。
- **Q：导出 Anki CSV 和 Excel 可读 CSV 有什么区别？**  
  - **导出 Anki 专用 CSV**（`anki-csv`）：严格采用 **无 BOM UTF-8**，附带 `#separator:Comma`、`#html:true`、`#deck:` 等 Anki 2.1.55+ 原生指令头与 MathJax 公式，打开 Anki Desktop 直接导入即可。
  - **导出 Excel 可读 CSV（带 BOM）**（`excel-csv`）：带 **UTF-8 BOM** 与中文三列表头，自动清理 HTML 标签并防止公式注入，在 Windows 下用 Excel 或 WPS 直接双击打开零乱码。

---

## 致谢与开源协议

- **多模型协作**：本项目由 **Gemini**、**Claude** 与 **DeepSeek** 合力完成（架构开发、交叉审校、UI 重设计与产品演进）。
- **英文文档**：[README_EN.md](./README_EN.md)
- **License**：MIT © [yling-code](https://github.com/yling-code) — 详见 [LICENSE](./LICENSE)。
