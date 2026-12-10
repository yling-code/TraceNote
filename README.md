# 课程笔记工厂（course-notes）

> **把「PDF 讲义 / 教材 / 习题集 + 网课逐字稿 / 字幕 / 纯文本」自动转化为「可点击跳转原文的三层逐章笔记 + 按章题库 + Anki CSV 卡片」。**
> 极低门槛 · 零音视频依赖 · 纯本地文件系统存储 · 严格可溯源 · 内置免 Key 示例课。

[English Summary & Quick Start](#english-overview--quick-start) · [架构概览](#系统架构) · [Windows 一键启动](#方式一windows-双击一键启动推荐) · [Docker 部署](#方式二docker-三步部署自带-poppler-utils) · [模型配置](#provider-配置指南纯-deepseek-可用) · [CLI 命令](#cli-命令行工具) · [真实 API 端到端测试](#真实-api-端到端测试脚本) · [FAQ](#常见问题-faq) · [v0.2 路线图](#v02-roadmap)

---

## 核心特性

1. **零 API Key 开箱体验**：首次启动自动幂等初始化内置只读示例课《高等数学核心专题：微分中值定理与泰勒展开》（含 6 页带书签目录/公式/模拟扫描页 PDF + 14 分钟课堂逐字稿 + 3 章三层笔记 + 12 道配套习题 + 35+ 张 Anki 卡片）。
2. **极低门槛，零音视频与 C++ 编译依赖**：不安装 `ffmpeg`，不下载 Whisper 大模型，不编译原生 C++ 模块。只需配置一个文本 LLM（如 DeepSeek）即可跑通完整流程；扫描页自动降级提示，配置视觉模型（VLM）与轻量 `poppler-utils` 后可一键升级识图。
3. **费用透明 & 试跑无缝升级全课**：导入后先执行纯本地免费 `ingest`（解析 PDF 文本/目录/扫描页/公式密集页、全文档稳定切章、跨模态单调 DP 对齐），展示按配置币种计价的全课与试跑费用预估；先试跑第 1 章，满意后升级全课构建，已完成章节按 `inputHash` 自动跳过、零重复计费。
4. **严格可溯源三层阅读器**：每章单次 LLM 调用产出三层笔记（**精简提要 / 公式速查 / 完整笔记**，KaTeX 离线渲染）与本章题库。每条结论附短号展开核验后的引用徽章（`pdf:p3` / `transcript:02:11` / `text:§8` / `推断`），点击直达左侧离线 PDF Canvas 物理页或逐字稿高亮段落。
5. **可证伪跨模态对齐与防抄袭口头补充**：混合模态下仅保留有明确标题或关键词 IDF 依据的对齐；老师口头补充额外做讲义 3-gram 重叠率过滤，杜绝复述讲义冒充口头补充。单模态自动隐藏无关面板与口头补充区块。
6. **断点续跑与崩溃自愈**：采用「产物即真相（`inputHash`）」与 `bootId` 心跳 + 排他锁 + 跨进程取消文件；服务意外被杀重启后自动恢复中断任务，已完成单元零重复调用。
7. **按章刷题 & Anki 2.1.55+ 合规导出**：去重后的题库支持在线按章刷题与自检；Anki 卡片由已校验笔记与题库确定性派生（零额外 Token），导出 UTF-8 无 BOM、RFC 4180 三列 `Basic` CSV（含 MathJax `\(...\)` / `\[...\]` 与引用徽章），开箱导入 Anki Desktop。

---

## 系统架构

```mermaid
flowchart TB
    subgraph Surfaces["交付入口（薄壳层，零业务逻辑）"]
        WEB["packages/web (Next.js App Router + 离线 pdfjs Canvas + KaTeX)"]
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

支持网页端「**模型设置**（`/settings`，保存到 `data/config.json`，支持配置 `jsonMode` / 并发数 / 最大输出 Token / 超时与清空 `pdftoppm` 路径，界面自动脱敏 API Key）」或根目录 `.env` 环境变量（本地 Web、CLI 与 Docker 均自动加载根目录 `.env` 并共享根目录 `./data`，详见 [.env.example](./.env.example)）：

| 模式 | 适用场景 | 配置要点 |
| :--- | :--- | :--- |
| **模式 1：纯文本模式（最低门槛）** | 只有 DeepSeek 等文本模型 Key | 只配 `COURSE_NOTES_LLM_API_KEY`（预设选 DeepSeek）。PDF 文本层 + 逐字稿完整跑通；遇到扫描页显示固定降级提示，公式密集页标黄低置信提醒。 |
| **模式 2：单多模态模型通配** | 使用 `qwen-vl-max` / `gemini-2.5-flash` / `gpt-4o-mini` | 选择对应预设并将 VLM 模式设为「复用上方多模态模型（`COURSE_NOTES_VLM_MODE=same`）」。 |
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
  可以。启动后首页直接展示内置只读示例课（含真实 PDF 跳页、KaTeX 三层笔记、按章刷题、Anki CSV 预览与下载）；导入自己资料时也可免费切章预估或勾选「离线 Mock 演练」验证全流程。
- **Q：遇到纯图片扫描 PDF 但没配视觉模型怎么办？**
  系统不会崩溃，会在 PDF 查看器、章节列表和预估警告中显式标注 `该页为扫描页，配置视觉模型（VLM）后可解析`；对于纯文本模式下的公式密集页，也会将相关引用条目自动标黄为「低置信」提醒核对原文。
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

**Course Notes Factory (`course-notes`)** converts lecture **PDF handouts/textbooks** and **course transcripts** (`.srt`, `.vtt`, `.md`, `.txt`, or pasted notes) into **verifiable three-layer study notes (Summary / Formula Sheet / Full Notes with KaTeX)**, **chapter practice quizzes**, and **Anki 2.1.55+ RFC 4180 CSV flashcards**.

- **Zero audio/video or native C++ dependencies**: No `ffmpeg`, no Whisper downloads, pure local filesystem storage (`./data`).
- **Strict architecture**: `packages/core` holds all domain logic, Zod schemas, deterministic alignment, citation validation, and crash-resilient `JobEngine`; `packages/web` (Next.js App Router) and `packages/cli` are thin shells calling `CourseNotesService` only.
- **Zero-key onboarding**: Launches directly into a built-in read-only demo calculus course with offline `pdfjs-dist` Canvas page-jumping, transcript highlighting, interactive quizzes, and Anki CSV preview/download.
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

# Run full build, test suite, lint, and LOC budget check
pnpm build && pnpm test && pnpm lint && pnpm loc
```
