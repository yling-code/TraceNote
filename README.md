# 溯记 · TraceNote

> **面向大学生、考研党与自学者的本地学术精读桌面级工作台——把「PDF 讲义 + 课堂逐字稿 / 字幕」炼成「句尾可点击溯源跳页的三层 KaTeX 笔记 + 按章题库 + 实体翻面 Anki 闪卡」。**  
> 极低门槛 · 零音视频与原生编译依赖 · 纯本地文件系统存储（`./data`） · 严格可溯源 · 内置免 Key 示例课。

[界面速览](#界面速览) · [核心特性](#核心特性) · [系统架构](#系统架构) · [5 分钟快速启动](#5-分钟快速启动) · [模型配置](#provider-配置指南纯-deepseek-可用) · [CLI 命令](#cli-命令行工具) · [FAQ](#常见问题-faq) · [English Overview](#english-overview--quick-start)

---

## 界面速览

**溯记（TraceNote）** 采用「冷白宣纸 + 松烟青墨」亮色主题与「石墨夜读台」暗色主题，以 **单层 48px 一体化应用顶栏** 与 **去套娃细线分栏** 把最大屏幕视野交还给 PDF 原文、数学公式与专注记忆闪卡：

| 高频清爽课程工作台（零营销首屏） | 单层顶栏三栏精读 + 点击引用跳 PDF 物理页 |
| :---: | :---: |
| ![溯记课程工作台](./docs/screenshots/01-home-demo.png) | ![三栏溯源阅读器与公式速查](./docs/screenshots/02-reader-pdf-jump.png) |

| 3D 专注翻面 Anki 闪卡工作台（原始 CSV 默认收起） | 石墨夜读暗色主题 & 扫描页降级提示 |
| :---: | :---: |
| ![Anki 3D 专注闪卡工作台](./docs/screenshots/05-anki-csv-preview.png) | ![暗色主题精读工作台](./docs/screenshots/06-dark-theme-scan-warning.png) |

| 按章在线刷题与实时判题解析 | 本地免费切章预估 & 分层模型设置 |
| :---: | :---: |
| ![按章刷题页](./docs/screenshots/04-quiz-page.png) | ![导入预估与构建进度监控](./docs/screenshots/07-import-estimate-job.png) |

---

## 核心特性

1. **零 API Key 开箱体验**：首次启动自动幂等初始化内置只读示例课《高等数学核心专题：微分中值定理与泰勒展开》（含 6 页带书签目录/公式/模拟扫描页 PDF + 14 分钟课堂逐字稿 + 3 章三层笔记 + 12 道配套习题 + 49 张 Anki 闪卡）。
2. **极低门槛，零音视频与 C++ 编译依赖**：不安装 `ffmpeg`，不下载 Whisper 大模型，不编译原生 C++ 模块。只需配置一个文本 LLM（如 DeepSeek）即可跑通完整流程；扫描页自动降级提示，配置视觉模型（VLM）与轻量 `poppler-utils` 后可一键升级识图。
3. **费用透明 & 试跑无缝升级全课**：导入后先执行纯本地免费 `ingest`（解析 PDF 文本/目录/扫描页/公式密集页、全文档稳定切章、跨模态单调 DP 对齐），以等宽数字清晰展示首章试跑与全课费用预估；先试跑第 1 章，满意后升级全课构建，已完成章节按 `inputHash` 自动跳过、零重复计费。
4. **桌面级单顶栏三层溯源阅读器**：每章单次 LLM 调用产出三层笔记（**精简提要 / 公式速查 / 完整笔记**，离线 KaTeX 渲染并兼容裸下标/未闭合裸公式自动提纯）与本章题库。每条结论句尾紧跟内联引用锚点（`pdf:p2` / `transcript:03:46` / `推断`），点击直达左侧离线 PDF Canvas 物理页或逐字稿高亮段落。
5. **可证伪跨模态对齐与防抄袭口头补充**：混合模态下仅保留有明确标题或关键词 IDF 依据的对齐；课堂口头补充额外做讲义 3-gram 重叠率过滤，杜绝复述讲义冒充补充。单模态自动切换清爽单源工具栏并隐藏无关区块。
6. **断点续跑与崩溃自愈**：采用「产物即真相（`inputHash`）」与 `bootId` 心跳 + 排他锁 + 跨进程取消文件；服务意外被杀重启后自动恢复中断任务，已完成单元零重复调用。
7. **按章刷题 & 实体手感 Anki 闪卡工作台**：去重后的题库支持在线按章刷题与自检；Anki 页面内置 **「专注翻卡（支持点击与空格/方向键切卡）」** 与 **「网格总览」** 双视图，自动剥离机械前缀与技术标签、支持卡面直跳原文页码，一键导出 Anki 2.1.55+ 合规 UTF-8 无 BOM 三列 `Basic` CSV（原始 CSV 可按需展开预览或一键复制）。

---

## 系统架构

> 说明：品牌展示名升级为 **溯记 · TraceNote**，底层 Workspace 包名（`@course-notes/core`、`@course-notes/cli`、`@course-notes/web`）、环境变量前缀（`COURSE_NOTES_*`）与本地 `./data` 存储契约保持 100% 向后兼容。

```mermaid
flowchart TB
    subgraph Surfaces["交付入口（薄壳层，零核心业务逻辑）"]
        WEB["packages/web (溯记 · TraceNote Web 工作台：Next.js App Router + 离线 pdfjs + KaTeX)"]
        CLI["packages/cli (course-notes build / status / export)"]
    end

    subgraph Core["packages/core (纯 TypeScript 逻辑库，零 UI/C++ 依赖)"]
        SHARED["@course-notes/core/shared (浏览器安全类型 / Zod Schema / CSV / 引用工具)"]
        FACADE["CourseNotesService 唯一对外门面"]
        INGEST["免费 ingest：PDF/文本解析 + 扫描/公式页分类 + 稳定切章 + DP 对齐 + 费用预估"]
        BUILD["收费 build：VLM 识图 + 单次三层笔记与题库 + 去重 + Anki 派生"]
        ENGINE["产物即真相 JobEngine：inputHash + bootId 心跳 + 锁文件 + 跨进程取消"]
        STORE["FSStore：Windows 安全原子写入 + 可重建 JSONL 索引"]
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

## 5 分钟快速启动

### 方式一：Windows 双击一键启动（推荐）

前置要求：**Node.js >= 22** 与 **pnpm**（缺失时脚本会打印清晰中文安装步骤并 `pause` 防止闪退）。

1. 解压或克隆本仓库到本地目录；
2. 直接双击根目录 **`一键启动.bat`**；
3. 脚本自动检查 Node/pnpm -> 安装依赖 -> 构建生产产物 -> 后台启动 `127.0.0.1:3000` -> 等待 `/api/health` 就绪后自动打开浏览器 **`http://localhost:3000`**。

> 如需在终端手动启动：
> ```bash
> pnpm install
> pnpm build
> pnpm web:start
> ```

### 方式二：Docker 三步部署（自带 `poppler-utils`）

内置 `Dockerfile` 基于 `node:22-slim`，仅预装轻量 `poppler-utils`、`poppler-data` 与基础中文字体（**不安装 `ffmpeg`**），端口仅绑定本机 `127.0.0.1:3000`，数据持久化挂载至 `./data`。

```bash
# 1. 复制环境变量模板（可选：跳过此步也可直接启动体验免 Key 示例课，稍后在网页「模型设置」填写 Key）
cp .env.example .env

# 2. 构建并后台启动容器
docker compose up -d --build

# 3. 浏览器打开
# http://localhost:3000
```

---

## Provider 配置指南（纯 DeepSeek 可用）

支持网页端「**模型设置**（`/settings`，保存到 `data/config.json`，主视野聚焦模型与密钥，折叠分层管理 `jsonMode` / 并发数 / 最大输出 Token / 超时 / `pdftoppm` 路径，界面自动脱敏 API Key）」或根目录 `.env` 环境变量（本地 Web、CLI 与 Docker 均自动加载根目录 `.env` 并共享根目录 `./data`，详见 [.env.example](./.env.example)）：

| 模式 | 适用场景 | 配置要点 |
| :--- | :--- | :--- |
| **模式 1：纯文本模式（最低门槛）** | 只有 DeepSeek 等文本模型 Key | 只配 `COURSE_NOTES_LLM_API_KEY`（预设选 DeepSeek）。PDF 文本层 + 逐字稿完整跑通；遇到扫描页显示固定降级提示，公式密集页标记待核对提醒。 |
| **模式 2：单多模态模型通配** | 使用 `qwen-vl-max` / `gemini-2.5-flash` / `gpt-4o-mini` | 选择对应预设并将 VLM 模式设为「复用当前模型（`COURSE_NOTES_VLM_MODE=same`）」。 |
| **模式 3：LLM + VLM 拆分（推荐性价比）** | 文本走 DeepSeek，扫描/公式页走 Qwen-VL 或 Gemini | 文本 LLM 填 DeepSeek，VLM 模式选「独立视觉模型（`separate`）」并填视觉模型 Key。 |

> **扫描页识图依赖**：启用 VLM 对扫描页/公式密集页出图时需本机有 `pdftoppm`（Docker 镜像已内置；Windows 可执行 `winget install oschwartz10612.Poppler` 或 `scoop install poppler`，macOS 执行 `brew install poppler`，Linux 执行 `sudo apt install poppler-utils poppler-data`）。未安装时程序不崩溃，会给出中文安装指引并允许切回纯文本模式。

---

## CLI 命令行工具

```bash
# 初始化内置示例课并查看课程库状态
pnpm cli status --seed-demo

# 免费预分析与费用预估（零 API 调用）
pnpm cli build --title "概率论第1章" --pdf ./slides.pdf --transcript ./lecture.srt --estimate-only

# 试跑第 1 章（加 --mock 可离线演练零费用）
pnpm cli build --title "概率论第1章" --pdf ./slides.pdf --transcript ./lecture.srt --trial --mock

# 查看任务进度 / 跨进程取消 / 断点续跑
pnpm cli status --job <jobId>
pnpm cli status --cancel <jobId>
pnpm cli build --resume <jobId>

# 导出 Anki 2.1.55+ 三列 RFC 4180 CSV
pnpm cli export --course crs_demo_calculus --format anki-csv --out ./demo-anki.csv
```

---

## 真实 API 端到端测试脚本

仓库提供独立的真实 API 验证脚本 [scripts/e2e-real-api.mjs](./scripts/e2e-real-api.mjs)，使用您自己的 API Key 验证完整「创建 -> 免费预估 -> 真实构建 -> Anki CSV 往返校验」闭环：

```powershell
# Windows PowerShell（纯 DeepSeek 示例）
$env:COURSE_NOTES_LLM_API_KEY="sk-your-deepseek-key"
$env:COURSE_NOTES_LLM_BASE_URL="https://api.deepseek.com/v1"
$env:COURSE_NOTES_LLM_MODEL="deepseek-chat"
node scripts/e2e-real-api.mjs --pdf .\slides.pdf --transcript .\lecture.srt --trial
```

---

## 常见问题 FAQ

- **Q：没有 API Key 可以先体验吗？**  
  可以。启动后直接进入课程工作台，内置只读示例课支持完整 PDF 跳页、KaTeX 三层笔记、按章刷题、3D 闪卡翻面与 Anki CSV 导出；导入自己资料时也可免费切章预估或勾选「离线演练」验证全流程。
- **Q：遇到纯图片扫描 PDF 但没配视觉模型怎么办？**  
  系统不会崩溃，会在 PDF 查看器、章节列表和预估提示中显式标注 `该页为扫描页，配置视觉模型（VLM）后可解析`；对于纯文本模式下的公式密集页，也会将相关引用条目自动标记提醒核对原文。
- **Q：构建中途关闭窗口或断电会重复扣费吗？**  
  不会。每个 VLM 页与章节产物落盘时均绑定 `inputHash`，重启服务后 `instrumentation.ts` 会自动检测中断任务并断点续跑，已完成单元调用次数严格为 `0`。
- **Q：导出的 CSV 如何导入 Anki？**  
  打开 Anki Desktop（2.1.55+）-> 点击「导入文件」-> 选择导出的 `.csv` -> Anki 会自动识别文件头部的 `#separator:Comma`、`#html:true`、`#tags column:3`、`#notetype:Basic` 与 `#deck:` 元数据，直接点击导入即可（公式已自动转换为 MathJax `\(...\)` / `\[...\]`）。

---

## v0.2 Roadmap

- 原生 **PPTX** 幻灯片文本/备注解析与页码溯源
- 课堂板书与习题 **照片批量导入 / OCR 归章**
- 刷题错题本持久化与 AnkiConnect 一键增量同步
- 多课程跨章知识点检索与自定义笔记模板

---

## English Overview & Quick Start

**TraceNote (`溯记`, monorepo `course-notes`)** is a local-first desktop-grade academic study workbench that transforms lecture **PDF handouts/textbooks** and **course transcripts** (`.srt`, `.vtt`, `.md`, `.txt`, or pasted notes) into **verifiable three-layer study notes (Summary / Formula Sheet / Full Notes with KaTeX)**, **chapter practice quizzes**, and **interactive flashcards with Anki 2.1.55+ RFC 4180 CSV export**.

- **Zero audio/video or native C++ dependencies**: No `ffmpeg`, no Whisper downloads, pure local filesystem storage (`./data`).
- **Strict clean architecture**: `packages/core` holds all domain logic, Zod schemas, deterministic alignment, citation validation, and crash-resilient `JobEngine`; `packages/web` (Next.js App Router) and `packages/cli` are thin shells calling `CourseNotesService` only.
- **Crafted for 2–3 hour daily study**: Single 48px unified workspace bar, full-height split PDF/transcript + 3-layer notes reader with inline end-of-sentence source anchors, 3D tactile flashcard studio (Focus Deck + Grid Overview), and eye-friendly Light ("Alabaster & Pine Ink") / Dark ("Graphite Night Desk") themes.
- **Cost-transparent & resumable**: Free local ingest & cost estimation before spending tokens; trial Chapter 1 first and upgrade to full build with zero duplicate LLM calls (`inputHash` product-as-truth).

### Quick Start (English)

```bash
# Local (Node.js >= 22 + pnpm)
pnpm install
pnpm build
pnpm web:start
# Open http://localhost:3000  (On Windows, double-click 一键启动.bat)

# Docker (includes lightweight poppler-utils, NO ffmpeg, bound to 127.0.0.1:3000)
cp .env.example .env
docker compose up -d --build

# Run full build, test suite, lint, and format checks
pnpm build && pnpm test && pnpm lint && pnpm format:check
```

---

## License

MIT © [yling-code](https://github.com/yling-code) — see [LICENSE](./LICENSE) for details.
