# 课程笔记工厂（course-notes）v0.1 架构与实施计划（架构审查修订版）

> **定位**：把「PDF 讲义/教材/习题集 + 网课逐字稿/字幕/纯文本」自动转化为「可点击跳转原文的三层逐章笔记 + 题库 + Anki CSV 卡片」。极低门槛、零音视频依赖、纯本地文件系统存储、严格可溯源。
> 本版已吸收全部 P0–P3 架构审查诊断，关键取舍详见 [DECISIONS.md](./DECISIONS.md)。

---

## 1. Monorepo 目录结构与代码量预算

代码总量硬红线 **≤ 7,000 行**（统计口径见 DECISIONS.md：含 `packages/*/src`、`packages/*/tests`、`scripts`、`一键启动.bat`、`Dockerfile`、`docker-compose.yml`；不含依赖、锁文件、`fixtures`、手写示例数据 JSON、`docs/` 与运行产物）。本版目标控制在 **≤ 6,000 行**，零 TODO stub。

```text
course-notes/
├── package.json                       # Workspace 根脚本（build / test / lint / format / loc）
├── pnpm-workspace.yaml                # packages/*
├── tsconfig.base.json                 # TypeScript strict 公共配置（Node >= 22, ESM）
├── eslint.config.mjs                  # ESLint 9 flat config
├── .prettierrc                        # Prettier 配置
├── .env.example                       # 环境变量模板（纯 DeepSeek / 多模态 / LLM+VLM 拆分）
├── .gitignore
├── 一键启动.bat                        # [阶段二] Windows 双击启动（无 BOM UTF-8, chcp 65001, health 轮询）
├── Dockerfile                         # [阶段二] Node 22 slim + poppler-utils + poppler-data（严禁 ffmpeg）
├── docker-compose.yml                 # [阶段二] 绑定 127.0.0.1:3000，挂载 ./data
├── PLAN.md                            # 本架构与实施计划
├── DECISIONS.md                       # 已拍板的产品与技术决策记录
├── HANDOFF.md                         # 本里程碑（core + cli）完成后的完整交接文档
├── scripts/
│   ├── e2e-real-api.mjs               # 真实 API Key 端到端运行脚本
│   └── count-loc.mjs                  # 源码行数红线统计脚本
└── packages/
    ├── core/                          # 【核心层】纯 TypeScript 逻辑库，零 UI/Web/C++ 原生依赖（预算 ~2,200 行）
    │   ├── package.json               # exports: "." (Node 门面) & "./shared" (浏览器安全子路径)
    │   ├── tsconfig.json
    │   ├── vitest.config.ts
    │   ├── src/
    │   │   ├── index.ts               # Node 公开门面导出（CourseNotesService 等）
    │   │   ├── shared.ts              # 浏览器安全子路径导出（纯类型、Zod Schema、引用/CSV 工具、常量）
    │   │   ├── types/
    │   │   │   ├── schemas.ts         # 唯一类型真相：Zod Schema + z.infer 导出全部 Domain 与 LLM 输出类型
    │   │   │   └── constants.ts       # 固定降级文案、阈值、默认定价与 Provider 预设
    │   │   ├── utils/
    │   │   │   ├── citation-format.ts # 引用徽章格式化/解析、时间格式化（MM:SS / H:MM:SS）
    │   │   │   ├── csv.ts             # RFC 4180 + Anki 2.1.55+ CSV 编码与独立解析器（供 core/web/test 共用）
    │   │   │   ├── json-repair.ts     # LLM JSON 提取 + LaTeX 反斜杠(\frac/\theta/\beta/\nabla/\right)无损修复
    │   │   │   └── text-utils.ts      # 中文 2-4 字 n-gram + 英文/LaTeX 分词、停用词、SHA-256 哈希
    │   │   ├── storage/
    │   │   │   ├── fs-store.ts        # 原子写入（temp+rename 含 Windows EPERM/EBUSY 退避）、锁文件、JSONL 缓存索引与目录重建
    │   │   │   └── config-store.ts    # env + data/config.json 合并读取、Key 脱敏输出
    │   │   ├── parsers/
    │   │   │   ├── pdf-parser.ts      # pdfjs-dist (legacy + 本地 cmaps) 提取文本/书签/算子 + 三分类页面检测(text/formula_dense/scanned)
    │   │   │   ├── pdf-vlm.ts         # pdftoppm 渲染（可注入路径测试 + 中文安装指引）+ VLM 识图 + 纯文本降级
    │   │   │   └── text-parser.ts     # .srt / .vtt / .md / .txt / 飞书妙记·通义听悟粘贴文本时间戳识别与段落切分
    │   │   ├── pipeline/
    │   │   │   ├── estimator.ts       # 免费预估：页数/扫描页/公式页/字符量/Token/按币种费用（全课+试跑）
    │   │   │   ├── chapterer.ts       # 全文档稳定切章（书签优先 + 超长按节拆分 + 无目录字号/正则 + 逐字稿 TextTiling）
    │   │   │   ├── aligner.ts         # 确定性单调 DP 跨模态对齐（标题 + IDF n-gram + 时间窗 + 阈值丢弃）
    │   │   │   ├── citation-validator.ts # 短号引用([P37]/[T042]/[§8])展开校验 + 置信度计算 + 口头补充新颖度防抄袭检查
    │   │   │   ├── chapter-generator.ts  # 单次 LLM 调用产出完整三层 ChapterNotesJSON + 本章题库（带 inputHash & usage）
    │   │   │   ├── question-deduper.ts   # 跨章标准化哈希 + Jaccard 题库去重
    │   │   │   └── anki-builder.ts       # 从已校验三层笔记与题库确定性派生 AnkiCard[] 并输出合规 CSV
    │   │   ├── providers/
    │   │   │   ├── openai-compat.ts   # 统一 OpenAI 兼容适配器（覆盖 DeepSeek / Qwen-VL / Gemini OpenAI / OpenAI；含 429 退避与 AbortSignal）
    │   │   │   ├── mock-provider.ts   # 确定性 MockProvider（支持跨进程 JSONL 调用账本验证零重复调用）
    │   │   │   └── factory.ts         # 按 AppConfig 组装单模型 / 纯文本 / LLM+VLM 拆分实例
    │   │   ├── engine/
    │   │   │   └── job-engine.ts      # 产物即真相（inputHash）断点续跑引擎（bootId 心跳、锁文件、跨进程 cancel 文件、串行写盘、自动恢复）
    │   │   ├── demo/
    │   │   │   ├── pdf-builder.ts     # 纯 TS PDF 1.4 生成器（支持 CJK STSong-Light/UniGB-UCS2-H、书签、数学文本与真实光栅扫描图页）
    │   │   │   ├── demo-data.ts       # 示例课手写高质量预生成数据（只读，与生成器页码/时间戳严格对应）
    │   │   │   └── seed-demo.ts       # 幂等初始化内置示例课
    │   │   └── service.ts             # CourseNotesService 唯一对外门面类
    │   └── tests/                     # 单元 + 合成 fixtures 端到端 + 子进程 kill 续跑验证（预算 ~1,100 行）
    │       ├── fixtures/
    │       │   └── synthetic-course.ts # 程序化生成 20 页含目录/公式/扫描页 PDF + 30 分钟时间戳逐字稿 + 离题负样本逐字稿
    │       ├── utils-repair-csv.test.ts # JSON 反斜杠修复、引用解析、Anki CSV 独立往返解析
    │       ├── parsers.test.ts          # PDF 解析、书签、扫描/公式页检测、缺失 pdftoppm 提示、字幕与飞书粘贴解析
    │       ├── chapterer-aligner.test.ts # 书签优先/超长拆分/语义切章、带依据对齐、离题丢弃、口头补充重复丢弃
    │       ├── generator-citation.test.ts # 单次 JSON 生成、短号展开、越界降级、公式密集页纯文本低置信标黄、题库去重
    │       ├── estimator-demo.test.ts     # 费用预估、内置示例课 100% 引用反查验收
    │       ├── e2e-pipeline.test.ts       # 20页+30分钟全流程验收（≥5章/≥20题/≥50卡、纯文本降级、试跑升级全课零重跑）
    │       └── kill-resume.test.ts        # 真实子进程 mid-build kill + 重启续跑，断言跨进程账本已完成章调用数=0
    ├── cli/                           # 【命令行层】零多余依赖（Node util.parseArgs）（预算 ~400 行）
    │   ├── package.json
    │   ├── tsconfig.json
    │   └── src/
    │       ├── index.ts               # course-notes build / status / export
    │       └── formatters.ts          # 终端表格、费用预估、扫描页警示与进度渲染
    └── web/                           # 【阶段二交付】Next.js App Router 全栈应用，只调 core 公开 API（预算 ~2,100 行）
```

---

## 2. 系统架构与模块边界

```mermaid
flowchart TB
    subgraph Surfaces["交付入口（薄壳层）"]
        WEB["packages/web (阶段二 Next.js App Router)"]
        CLI["packages/cli (course-notes CLI)"]
    end

    subgraph Core["packages/core (纯 TS 逻辑库，零 UI/Web/C++ 依赖)"]
        SHARED["@course-notes/core/shared (浏览器安全类型/Schema/CSV/引用工具)"]
        FACADE["CourseNotesService 公开门面"]
        INGEST["免费阶段 ingest: 解析 + 扫描/公式检测 + 全文档稳定切章 + 确定性对齐 + 预估"]
        BUILD["收费阶段 build: VLM识图 + 单次三层笔记与题库 + 去重 + Anki派生"]
        ENGINE["产物即真相 JobEngine: inputHash + bootId心跳 + 锁文件 + 跨进程取消"]
        PROV["Provider 层: openai-compat (DeepSeek/Qwen/Gemini/OpenAI) + Mock"]
        STORE["FSStore: 原子写入(Win退避) + JSONL可重建索引"]
    end

    WEB -.->|"客户端组件仅引入"| SHARED
    WEB -->|"Server/Route 仅调用"| FACADE
    CLI -->|"仅调用"| FACADE
    FACADE --> INGEST
    FACADE --> BUILD
    BUILD --> ENGINE
    ENGINE --> PROV
    FACADE --> STORE
    ENGINE --> STORE
```

### 严格边界约束

| 模块 | 允许依赖 | 禁止事项 | 对外契约 |
| :--- | :--- | :--- | :--- |
| `@course-notes/core/shared` | `zod`（纯 JS） | 禁止引入任何 Node 内置模块（`fs`/`path`/`child_process`/`crypto`） | 供 Web 客户端与服务端共同导入纯类型、Schema、引用徽章与 CSV 解析工具 |
| `@course-notes/core` | `pdfjs-dist`, `zod`, Node 内置模块 | 禁止 React / Next.js / 原生 C++ 模块（如 `better-sqlite3`, `@napi-rs/canvas`, `nodejieba`） | 导出 `CourseNotesService`、Provider 工厂、错误类、示例课初始化器 |
| `packages/cli` | `@course-notes/core`, Node `util.parseArgs` | 禁止直接读写磁盘产物、禁止拼 Prompt 或调 LLM API | 提供 `course-notes build / status / export` |
| `packages/web`（阶段二） | `@course-notes/core`, `@course-notes/core/shared`, Next.js, KaTeX, pdfjs-dist | 严禁在 web 层写切章、对齐、引用校验、费用估算、CSV 转义或任务状态机 | 通过 `instrumentation.ts` + `globalThis` 初始化单例并自动恢复中断任务 |

### `CourseNotesService` 公开 API 契约

- **配置与能力**：`getConfig()` / `getMaskedConfig()` / `saveConfig(patch)` / `checkCapabilities()`
- **示例与课程 CRUD**：`ensureDemoCourse()` / `listCourses()` / `getCourse(courseId)` / `createCourse(input)` / `deleteCourse(courseId)` / `getCourseOverview(courseId)` / `getChapterDetail(courseId, chapterId)` / `getSourceSegments(courseId, sourceId, range?)` / `getSourceFilePath(courseId, sourceId)`
- **免费预分析与预估（零 API 调用）**：`ingestCourse(courseId, options?)`（同步/异步解析 + 扫描检测 + 全文档稳定切章 + 混合模态对齐 + 生成 `CostEstimate`）
- **收费构建与断点续跑**：`startBuildJob(courseId, options)`（`mode: 'trial' | 'full'`, `maxChapters`, `maxPages`, `useMock`）/ `runJob(jobId)` / `getJob(jobId)` / `getJobLogs(jobId, limit?)` / `listJobs(courseId?)` / `cancelJob(jobId)` / `retryJob(jobId)` / `resumeJob(jobId)` / `resumeInterruptedJobs()`
- **导出**：`exportAnkiCsv(courseId, options?)`（支持按章筛选，返回 `{ filename, csv, cardCount, outputPath }`）

---

## 3. 核心数据模型（以 Zod 为唯一真相，`z.infer` 推导类型）

### 3.1 配置与定价模型（补齐 P2-1 / P2-6）

```ts
export interface ProviderPricing {
  inputPerMTok: number;      // 每百万输入 token 单价
  outputPerMTok: number;     // 每百万输出 token 单价
  imagePerPage: number;      // VLM 单页识图单价（估算用）
  currency: 'CNY' | 'USD';
  charsPerToken: number;     // 默认中英混合 1.6 字符/token，可配
}

export interface ProviderConfig {
  id?: string;
  preset?: 'deepseek' | 'qwen' | 'gemini' | 'openai' | 'custom';
  baseUrl: string;           // 统一走 OpenAI 兼容端点（含 Gemini /v1beta/openai/ 与 DashScope compatible-mode/v1）
  apiKey: string;
  model: string;
  supportsVision: boolean;
  jsonMode: 'json_object' | 'prompt_only';
  maxOutputTokens: number;   // 默认 6144（DeepSeek 上限 8192 内安全余量）
  timeoutMs: number;         // 默认 90_000
  concurrency: number;       // 默认 2
  pricing: ProviderPricing;
}

export interface AppConfig {
  llm: ProviderConfig | null;
  vlm: ProviderConfig | 'same' | null;  // 'same' = 单多模态模型通配；null = 纯文本模式
  pdftoppmPath?: string;                // 可自定义路径（同时便于测试缺失提示）
}
```

### 3.2 `Course` 与 `Source`

- `CourseModality`: `'pdf_only' | 'transcript_only' | 'mixed'`
- `CourseStatus`: `'draft' | 'ingesting' | 'estimated' | 'building' | 'partial' | 'ready' | 'failed'`
- `ScanPageWarning`: `{ sourceId, sourceName, page, kind: 'scanned' | 'formula_dense', reason: 'scanned_no_vlm' | 'formula_no_vlm' | 'vlm_failed' | 'pdftoppm_missing', message }`
  - 纯文本模式扫描页固定包含：`该页为扫描页，配置视觉模型（VLM）后可解析`
  - 纯文本模式公式密集页固定包含：`该页公式/图表密集，当前仅使用文本层解析，配置视觉模型（VLM）可提升准确度`
- `CostEstimate`: 记录总页数、文本页/扫描页/公式密集页数、待 VLM 页数、字符量、预估章节数、输入/输出 Token、按配置币种计价的全课费用与试跑费用（`pricingAssumption` 透明标注定价假设）、模式（`text_only` | `multimodal`）与警告列表。
- `Source`: 增加 `order: number`（支持多 PDF / 多逐字稿排序；第一份 PDF 为主章节骨架，其余 PDF 顺序追加）；页码统一定义为 **1-based 物理页序号**。

### 3.3 `Segment` 与短号引用协议 `Citation`（解决 P0-2 / P2-2）

- `Segment`: 统一原文溯源单元（`pdf_page` / `transcript_cue` / `text_paragraph`），携带稳定 `id`、`sourceId`、`index`、`text`、`page`、`pageKind`、`startSec`、`endSec`、`paragraphIndex`、`headingCandidates`、`warning`。
- **LLM 短号协议**：
  - Prompt 为每个进入上下文的 Segment 分配短号：`P<page>`（多 PDF 时 `P<order>-<page>`）、`T<seq>`（展示时间戳）、`§<para>`（多纯文本时 `S<order>-§<para>`）。
  - LLM 仅输出 `refs: string[]`（如 `["P3", "T012"]`），**严禁让模型填写 `sourceId / segmentId / page / startSec / confidence / inferred`**。
- **Domain `Citation`（由 `core` 确定性展开与核验）**：
  - `kind`: `'pdf' | 'transcript' | 'text' | 'inferred'`
  - `label`: 单来源为 `pdf:p37` / `transcript:12:34` / `transcript:1:05:12` / `text:§8` / `推断`；多同模态来源为 `<来源短名>·p37`
  - `sourceId`, `segmentId`, `page`, `startSec`, `endSec`, `paragraphIndex`, `quote`（由 core 从真实 Segment 截取，防幻觉）, `confidence: 'high' | 'medium' | 'low'`（由 core 按引用是否缺失、是否落在纯文本模式扫描/公式密集页确定性计算）。

### 3.4 `Chapter` 与可证伪跨模态对齐

- `Chapter` 增补：`parentTitle?: string`, `level: number`, `charCount: number`, `notesStatus`（运行时由产物文件 + `inputHash` 派生，不重复存盘）。
- `AlignmentEvidence`: `{ matchedKeywords: string[], titleMatched: boolean, score: number, timeRange?: { startSec, endSec }, paragraphRange?: { start, end }, segmentIds: string[], reason: string }`。
- 单模态或未达阈值时 `alignment` 严格为 `null`。

### 3.5 `ChapterNotesJSON`、`Question`、`AnkiCard`

- **文本格式约定（P2-11）**：所有 prose 字段为「纯文本 + 行内 `$...$` / 块级 `$$...$$` + `\n` 换行」，前端 `MathText` 仅需 KaTeX 解析，零 Markdown 歧义。
- **`ChapterNotesJSON`**（单次 LLM 调用连同本章 `Question[]` 一并产出并落盘）：
  - 含 `schemaVersion: '1.0'`, `promptVersion`, `inputHash`, `providerModel`, `usage: { inputTokens, outputTokens, estimatedCost, currency }`, `summary`, `formulas`, `full`（`concepts / derivations / examples / pitfalls`）, `supplements`（仅混合模态且经对齐集合校验 + 新颖度防抄袭校验后保留，否则严格 `[]`）, `warnings`。
  - Schema 数组上限保证输出稳定在 6K–8K Token 内：`keyTakeaways ≤ 6`, `examFocus ≤ 4`, `formulas ≤ 8`, `concepts ≤ 6`, `derivations ≤ 3`, `examples ≤ 3`, `pitfalls ≤ 5`, `supplements ≤ 4`, `questions: 4..6`。若 provider 返回 `finishReason === 'length'` 直接判定截断失败并触发重试，绝不续写拼接。
- **`Question`**：支持 `choice` / `fill_blank` / `short_answer` / `calculation`，带 `difficulty`, `stem`, `options?`, `answer`, `explanation`, `citations`, `inferred`, `confidence`, `dedupeHash`（归一化题干+答案 SHA-256 前 16 位 + 章节内 Jaccard ≥ 0.85 去重）。
- **`AnkiCard`**：由已校验 `ChapterNotesJSON`（公式、概念、易错点、口头补充）+ 去重后的 `Question[]` 确定性派生（零额外 Token），导出为 **Anki 2.1.55+ 兼容的 3 列 RFC 4180 CSV**（含 `#separator:Comma`, `#html:true`, `#tags column:3`, `#notetype:Basic`, `#deck:<课名>`，引用徽章内嵌于 `Back` HTML，LaTeX 转为 `\(...\)` / `\[...\]`，无 BOM UTF-8）。

### 3.6 `Job`（产物即真相的断点续跑引擎）

- `JobType`: `'ingest' | 'build'`
- `JobStage`: `ingest` 含 `parse -> chapterize -> align -> estimate`；`build` 含 `vlm_ocr -> generate_chapters -> build_anki`
- `JobStatus`: `'queued' | 'running' | 'interrupted' | 'cancelled' | 'failed' | 'completed'`
- 关键可靠机制：
  - **产物即真相**：每个单元产物（`vlm/<src>-p<N>.json`、`notes/<ch>.json`、`questions/<ch>.json`）自带 `inputHash`。续跑或「试跑 → 全课」时，只检查磁盘产物是否存在且 `inputHash` 匹配，**不依赖易漂移的二次计数表**。
  - **跨容器/Windows 重启检测**：以进程启动随机 `bootId` + 心跳时间（30s 超时）判定崩溃中断（不依赖 Docker 内恒为 1 的 PID）；配合 `fs.open('.lock', 'wx')` 防止 CLI 与 Web 并发构建同一门课。
  - **跨进程取消**：写入 `jobs/<id>.cancel` 信号文件，引擎在每个单元边界检查；进程内同时触发 `AbortController`。
  - **独立追加日志**：日志写入 `jobs/<id>.log.jsonl`，不每次心跳重写全量日志；`job.json` 通过串行队列 + Windows EPERM 退避原子写入。
  - **JSONL 索引**：`courses.jsonl` / `jobs.jsonl` 定位为可重建快速索引，损坏或缺失时可由目录扫描自动重建。

---

## 4. CLI 命令表（`packages/cli`）

| 命令 | 核心参数 | 行为与输出 | 退出码 |
| :--- | :--- | :--- | :--- |
| `course-notes build` | `--title <名称>`<br>`--pdf <path>`（可多次）<br>`--transcript <path>`（.srt/.vtt/.md/.txt，可多次）<br>`--course <id>`（对已有课程运行/升级全课）<br>`--trial`（试跑第 1 章）<br>`--max-chapters <N>` / `--max-pages <N>`<br>`--estimate-only`（仅免费 ingest + 预估，不调模型）<br>`--resume <jobId>` / `--retry <jobId>`<br>`--mock`（使用内置 MockProvider）<br>`--data-dir <dir>`（默认 `./data`） | 执行免费 `ingest` 展示页数/扫描页/费用预估；若非 `--estimate-only` 则启动收费 `build` 任务，输出阶段进度、扫描页降级提示、引用反查率与产物统计。 | `0` 成功<br>`1` 失败<br>`2` 参数/配置错<br>`130` 取消 |
| `course-notes status` | `[courseId]`（可选）<br>`--job <jobId>`<br>`--cancel <jobId>`（支持跨进程取消）<br>`--seed-demo`（初始化内置示例课）<br>`--json`<br>`--data-dir <dir>` | 展示课程列表/单课详情（模态、章节/题数/卡片数、扫描页警告）或 Job 阶段进度、已完成产物数、失败明细。 | `0` 成功<br>`1` 未找到 |
| `course-notes export` | `--course <id>`（必填）<br>`--format anki-csv`<br>`--chapter <chapterId>`<br>`--out <path>`（默认 `exports/anki.csv`，`-` 输出到 stdout）<br>`--data-dir <dir>` | 导出符合 Anki 2.1.55+ 与 RFC 4180 规范的 CSV，打印卡片数量与目标路径。 | `0` 成功<br>`1` 课程未就绪 |

---

## 5. 里程碑与验收门禁

### 本阶段交付（M0 + M1 + M2：完成后写 `HANDOFF.md` 停止）

- **M0 — 基建与高风险技术验证门禁**
  - 初始化 Git、pnpm workspace、strict TS、ESLint 9 flat config、Prettier、`.env.example`、`DECISIONS.md`、`scripts/count-loc.mjs`。
  - 技术验证：纯 TS 生成中文+公式+书签+光栅扫描图 PDF → Node 端 `pdfjs-dist`（配本地 `cMapUrl`）提取文字/书签/图像算子 → `pdftoppm` 出图验证 → JSON LaTeX 反斜杠修复器验证。
- **M1 — `packages/core` 数据层、解析层、预估、切章与跨模态对齐**
  - Zod 唯一真相 Schema + `@course-notes/core/shared` 隔离导出；Windows 安全原子 FS 存储与可重建 JSONL 索引；PDF/VLM/纯文本降级解析器；SRT/VTT/MD/TXT/飞书·听悟粘贴文本解析器；免费费用预估器；全文档稳定切章器（书签优先 + 超长按节拆 + 逐字稿 TextTiling）；确定性单调 DP 跨模态对齐器。
- **M2 — `packages/core` 单次生成/题库/Anki/断点续跑/示例课 + `packages/cli` 全绿交付**
  - `OpenAICompatProvider` + 跨进程账本 `MockProvider`；单次 LLM 产出三层 `ChapterNotesJSON` + 本章题库；短号引用展开校验 + 公式密集页纯文本低置信降级 + 口头补充新颖度防抄袭检查；题库去重；Anki 卡片派生与 3 列合规 CSV 导出/解析；产物即真相 `JobEngine`（试跑无缝升级全课、`bootId` 心跳、锁文件、跨进程取消、kill 自动续跑）；手写高质量只读内置示例课 + 引用 100% 反查单测；`packages/cli`；`scripts/e2e-real-api.mjs`。
  - **本阶段硬性验收**：
    - `pnpm build && pnpm test` 100% 全绿并原样贴出完整终端输出。
    - 合成 20 页含目录/公式/扫描页 PDF + 30 分钟时间戳逐字稿 E2E：产出 **≥5 章、≥20 题、≥50 张 Anki 卡片**，非推断条目引用 100% 可反查。
    - 纯文本模式（无 VLM Key）完整跑通且扫描页有固定降级提示、公式密集页置信度降级。
    - 跨模态对齐带匹配依据，离题负样本无依据自动丢弃，抄袭讲义的口头补充自动剔除。
    - 真实子进程 `kill` 后重启续跑，跨进程调用账本断言已完成章节 LLM 调用次数为 `0`。
    - 独立 RFC 4180 解析器完整还原导出 Anki CSV 且转义无误。
    - 输出 [HANDOFF.md](./HANDOFF.md) 后立即停止。

### 下一阶段交付（新对话接续：M3 + M4）
- **M3**：`packages/web`（Next.js App Router，`instrumentation.ts` + `globalThis` 自动续跑、薄 API 路由、首页示例课、导入预估与试跑/全课、三层阅读器 + 离线 Canvas PDF 跳页 + 逐字稿高亮、按章刷题、Anki 预览与导出、Provider 设置、亮暗双主题）。
- **M4**：`一键启动.bat`、`Dockerfile` + `docker-compose.yml`、真实浏览器截图、`验收报告.md`、`README.md`、总代码行数 < 7,000 审计、打 `v0.1.0` tag。
