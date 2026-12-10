# 课程笔记工厂（course-notes）阶段一交接文档（HANDOFF.md）

> **交接范围**：已完成 **M0 + M1 + M2**（Monorepo 基建、`packages/core` 全部逻辑与单测/E2E、`packages/cli` 命令行闭环、真实 API 独立脚本、代码量红线监控）。`pnpm build && pnpm test` 与 `pnpm lint` 全绿。
> **下一阶段目标**：新开对话完成 **M3 + M4**（`packages/web` Next.js 全栈应用、`一键启动.bat`、`Dockerfile` + `docker-compose.yml`、真实浏览器截图验收、`验收报告.md`、`README.md`、打 `v0.1.0` tag）。

---

## 1. 项目绝对路径与本机环境

- **项目根目录绝对路径**：`d:\Coding\Project\course-notes`
- **本机已探测环境**：
  - OS：Windows
  - Node.js：`v24.21.0`（满足 `>= 22`）
  - pnpm：`12.6.0`（已在 `pnpm-workspace.yaml` 配置 `allowBuilds: { esbuild: true }`）
  - `pdftoppm`：`25.12.0`（已安装于系统 PATH，可本地实测 VLM 渲染）
  - Docker：**本机未安装 Docker 守护进程**（下一阶段需交付完整合规的 `Dockerfile` 与 `docker-compose.yml`，在 `验收报告.md` 中如实说明，并在本机直接实测 Next.js 生产服务及 kill 重启续跑）
- **源码行数现状（`pnpm loc`）**：
  - 当前总计：**4,926 / 7,000 行**（`packages/core/src` 3,592 + `packages/core/tests` 839 + `packages/cli/src` 236 + `packages/cli/tests` 108 + `scripts` 132 + vitest 配置 19）
  - **留给下一阶段（`packages/web` + `一键启动.bat` + `Dockerfile` + `docker-compose.yml`）的剩余预算：2,074 行**。建议 `packages/web/src` 控制在 **1,650–1,850 行**以内，确保最终总行数稳稳低于 7,000 行红线。

---

## 2. 当前目录结构

```text
d:\Coding\Project\course-notes\
├── package.json                       # 根脚本：build / test / lint / format / loc / cli
├── pnpm-workspace.yaml                # packages/* + allowBuilds: { esbuild: true }
├── tsconfig.base.json                 # TS strict + noUncheckedIndexedAccess + NodeNext ESM
├── eslint.config.mjs                  # ESLint 9 flat config
├── .prettierrc / .gitignore / .env.example
├── PLAN.md                            # 经 P0-P3 审查修订后的完整架构计划
├── DECISIONS.md                       # 11 项已拍板的技术与产品决策（D-01 ~ D-11）
├── HANDOFF.md                         # 本文档
├── scripts/
│   ├── count-loc.mjs                  # 源码行数红线统计脚本（pnpm loc）
│   └── e2e-real-api.mjs               # 真实 API Key 端到端验证脚本
└── packages/
    ├── core/                          # @course-notes/core（双导出 "." 和 "./shared"）
    │   ├── package.json               # 依赖仅 pdfjs-dist@4.10.38 与 zod（零 C++ 原生编译）
    │   ├── src/
    │   │   ├── index.ts               # Node 端公开门面出口
    │   │   ├── shared.ts              # 浏览器安全出口（已单测校验 0 个 Node 内置依赖）
    │   │   ├── service.ts             # CourseNotesService 唯一主服务类
    │   │   ├── types/
    │   │   │   ├── constants.ts       # 固定降级文案、阈值、预设 Provider、DEMO_COURSE_ID
    │   │   │   └── schemas.ts         # 唯一类型真相（Zod Schema + z.infer 导出所有 TS 类型）
    │   │   ├── utils/
    │   │   │   ├── citation-format.ts # 时间/引用标签格式化与解析（pdf:pN / transcript:MM:SS / text:§N / 推断）
    │   │   │   ├── csv.ts             # Anki 2.1.55+ 3 列 RFC 4180 CSV 编解码与独立解析器
    │   │   │   ├── json-repair.ts     # LLM JSON 提取 + LaTeX 反斜杠(\frac/\theta/\beta/\nabla/\right)修复
    │   │   │   └── text-utils.ts      # 零原生依赖中文 2-4 字 n-gram / 英文 / LaTeX 分词与相似度
    │   │   ├── storage/
    │   │   │   ├── fs-store.ts        # 原子写入(Windows EPERM 退避)、排他锁、跨进程取消文件、JSONL 重建索引
    │   │   │   └── config-store.ts    # env + data/config.json 合并、API Key 脱敏
    │   │   ├── parsers/
    │   │   │   ├── pdf-parser.ts      # pdfjs-dist legacy + 本地 cmaps；书签/文本/算子；text/formula_dense/scanned 三分类
    │   │   │   ├── pdf-vlm.ts         # pdftoppm 封装 + PdftoppmMissingError 中文指引
    │   │   │   └── text-parser.ts     # .srt/.vtt/.md/.txt 及飞书/听悟/SRT 粘贴自动识别
    │   │   ├── pipeline/
    │   │   │   ├── estimator.ts       # 免费页数/扫描页/公式页/字符/Token/币种费用预估（全课+试跑）
    │   │   │   ├── chapterer.ts       # 全文档稳定切章（书签优先 + 超长按节拆 + 字号/正则 + TextTiling）
    │   │   │   ├── aligner.ts         # 确定性单调 DP 跨模态对齐（IDF 关键词 + 标题 + 时间窗 + 无依据丢弃）
    │   │   │   ├── citation-validator.ts # 短号([P3]/[T001]/[§8])展开校验 + 置信度计算 + 口头补充新颖度检查
    │   │   │   ├── chapter-generator.ts  # 单次 LLM 产出三层 ChapterNotesJSON + 题库（带 inputHash）
    │   │   │   ├── question-deduper.ts   # 标准化哈希 + Jaccard >= 0.78 去重
    │   │   │   └── anki-builder.ts       # 从三层笔记与题库确定性派生 AnkiCard[] 并导出 CSV
    │   │   ├── providers/
    │   │   │   ├── types.ts / factory.ts
    │   │   │   ├── openai-compat.ts   # 统一适配 DeepSeek / Qwen-VL / Gemini OpenAI / OpenAI（含 429 退避）
    │   │   │   └── mock-provider.ts   # 离线确定性 MockProvider（支持跨进程 JSONL 调用账本）
    │   │   ├── engine/
    │   │   │   └── job-engine.ts      # 产物即真相（inputHash）断点续跑状态机 + bootId 心跳 + 自动恢复
    │   │   └── demo/
    │   │       ├── pdf-builder.ts     # 纯 TS PDF 1.4 生成器（CJK STSong-Light + 书签 + 光栅扫描页）
    │   │       ├── demo-data.ts       # 内置示例课高质量手写内容数据（只读，不计入源码行数）
    │   │       └── seed-demo.ts       # 幂等初始化内置示例课（零 Key 开箱即用）
    │   └── tests/                     # 7 个测试文件，20 项测试全部通过
    └── cli/                           # @course-notes/cli（course-notes build / status / export）
        ├── src/index.ts & formatters.ts
        └── tests/cli.test.ts          # 2 项 CLI 端到端测试通过
```

---

## 3. 核心数据模型速查（均由 `schemas.ts` 导出）

- **`Course`**：`{ id, title, description?, isDemo, modality: 'pdf_only'|'transcript_only'|'mixed', status: 'draft'|'ingesting'|'estimated'|'building'|'partial'|'ready'|'failed', sources: Source[], scanWarnings: ScanPageWarning[], estimate?: CostEstimate, latestJobId?, stats: { chapterCount, completedChapterCount, questionCount, ankiCardCount }, createdAt, updatedAt }`
- **`Source`**：`{ id, courseId, order, kind: 'pdf'|'srt'|'vtt'|'md'|'txt'|'pasted_text', name, relativePath, byteSize, sha256, pageCount?, pages?: PdfPageMeta[], outline?: PdfOutlineItem[], hasTimestamps?, durationSec?, paragraphCount?, charCount, createdAt }`
- **`Segment`**：`{ id, sourceId, kind: 'pdf_page'|'transcript_cue'|'text_paragraph', index, text, page?, pageKind?: 'text'|'scanned'|'formula_dense', startSec?, endSec?, paragraphIndex?, headingCandidates?, warning? }`
- **`Chapter`**：`{ id, courseId, index, title, parentTitle?, level, origin: 'pdf_outline'|'pdf_heading'|'semantic_chunk', pdfSourceId?, pageStart?, pageEnd?, pdfSegmentIds, transcriptSourceId?, transcriptSegmentIds, alignment: AlignmentEvidence | null, charCount, warnings: ScanPageWarning[] }`
- **`AlignmentEvidence`**：`{ matchedKeywords: string[], titleMatched: boolean, score: number, timeRange?: { startSec, endSec }, paragraphRange?: { start, end }, segmentIds: string[], reason: string }`
- **`Citation`**：`{ kind: 'pdf'|'transcript'|'text'|'inferred', label: string, sourceId?, segmentId?, page?, startSec?, endSec?, paragraphIndex?, quote?, confidence: 'high'|'medium'|'low' }`
  - `label` 规范：`pdf:p37` / `transcript:12:34` / `transcript:1:05:12` / `text:§8` / `推断`（多同模态来源为 `<来源短名>·p37`）。
- **`ChapterNotesJSON`**（单次 LLM 调用输出，前端切三视图）：
  - `summary`: `{ overview, keyTakeaways: CitedPoint[], examFocus: CitedPoint[] }`
  - `formulas`: `FormulaItem[]`（含 `latex`, `variables`, `conditions?`, `citations`, `inferred`, `confidence`）
  - `full`: `{ concepts: ConceptBlock[], derivations: DerivationBlock[], examples: ExampleBlock[], pitfalls: CitedPoint[] }`
  - `supplements`: `SupplementItem[]`（单模态或无依据时严格为 `[]`；每条含 `citations` 与 `evidence: { matchedKeywords, timeRange?, paragraphRange?, transcriptExcerpt }`）
  - 另含 `inputHash`, `promptVersion`, `providerModel`, `usage: { inputTokens, outputTokens, estimatedCost, currency }`, `warnings: string[]`。
- **`Question`**：`{ id, courseId, chapterId, type: 'choice'|'fill_blank'|'short_answer'|'calculation', difficulty: 'easy'|'medium'|'hard', stem, options?, answer, explanation, citations, inferred, confidence, dedupeHash }`
- **`AnkiCard`**：`{ id, courseId, chapterId, kind: 'formula'|'concept'|'pitfall'|'question'|'supplement', front, back, tags, citations, dedupeHash }`
- **`Job`**：`{ id, courseId, type: 'ingest'|'build', mode: 'trial'|'full', useMock, trialConfig?, targetChapterIds, status: 'queued'|'running'|'interrupted'|'cancelled'|'failed'|'completed', currentStage, progressPercent, stages: JobStageState[], failedUnits, bootId?, heartbeatAt?, createdAt, updatedAt, finishedAt? }`
- **`AppConfig`**：`{ llm: ProviderConfig | null, vlm: ProviderConfig | 'same' | null, pdftoppmPath?: string }`
- **`Capabilities`**：`{ hasTextLLM, hasVLM, hasPdftoppm, mode: 'unconfigured'|'text_only'|'multimodal', llmModel?, vlmModel?, pdftoppmHint? }`

---

## 4. `packages/core` 全部公开 API 签名与使用约定

### 4.1 入口隔离铁律（务必遵守）
- **Next.js 服务端（Route Handlers / Server Components / `instrumentation.ts`）**：`import { CourseNotesService, ... } from '@course-notes/core'`
- **Next.js 客户端组件（`'use client'`）**：**只能** `import { ... } from '@course-notes/core/shared'`（绝对禁止从 `@course-notes/core` 导入，否则浏览器打包会因 `fs`/`child_process` 报错）。

### 4.2 `CourseNotesService` 完整方法签名（`@course-notes/core`）

```ts
class CourseNotesService {
  constructor(options?: { dataDir?: string });
  readonly store: FSStore;
  readonly configStore: ConfigStore;
  readonly jobEngine: JobEngine;

  // 配置与运行能力
  getConfig(): Promise<AppConfig>;                 // 含完整 Key，仅限服务端内部使用
  getMaskedConfig(): Promise<AppConfig>;           // API Key 已脱敏，供 /api/config GET 返回前端
  saveConfig(patch: Partial<AppConfig>): Promise<AppConfig>; // 传入含 **** 占位符会自动保留原 Key，返回脱敏配置
  checkCapabilities(): Promise<Capabilities>;      // 检测 LLM/VLM/pdftoppm 状态与中文安装提示

  // 示例课与课程管理
  ensureDemoCourse(): Promise<Course>;             // 幂等初始化内置只读示例课 (DEMO_COURSE_ID = 'crs_demo_calculus')
  listCourses(): Promise<Course[]>;
  getCourse(courseId: string): Promise<Course | null>;
  createCourse(input: CreateCourseInput): Promise<Course>;
  // CreateCourseInput = { title, description?, files?: [{ name, kind?, buffer?, content?, filePath? }], pastedText?, pastedTextName? }
  deleteCourse(courseId: string): Promise<boolean>;

  // 免费本地解析与费用预估（零 API 消耗）
  ingestCourse(courseId: string, options?: { trialMaxChapters?: number; trialMaxPages?: number }): Promise<IngestResult>;
  // IngestResult = { course, chapters, estimate }
  estimateCourse(courseId: string, options?: { trialMaxChapters?: number; trialMaxPages?: number }): Promise<CostEstimate>;

  // 分片读取产物（避免一次性传输 500 页 PDF 全部文本）
  getCourseOverview(courseId: string): Promise<CourseOverview | null>;
  // CourseOverview = { course, chapters: ChapterSummary[], questionCount, ankiCardCount }
  // ChapterSummary = Chapter & { notesStatus: 'ready' | 'pending' }
  getChapterDetail(courseId: string, chapterId: string): Promise<ChapterDetail | null>;
  // ChapterDetail = { chapter, notes: ChapterNotesJSON | null, questions, ankiCards, pdfSegments, transcriptSegments }
  getSourceSegments(courseId: string, sourceId: string, opts?: { offset?: number; limit?: number }): Promise<{ total: number; segments: Segment[] }>;
  getSourceFilePath(courseId: string, sourceId: string): Promise<{ filePath: string; source: Source } | null>;
  getCourseQuestions(courseId: string, chapterId?: string): Promise<Question[]>;
  getCourseAnkiCards(courseId: string, chapterId?: string): Promise<AnkiCard[]>;

  // 收费构建与断点续跑任务引擎
  startBuildJob(courseId: string, options?: StartBuildOptions): Promise<Job>;
  // StartBuildOptions = { mode?: 'trial'|'full', maxChapters?, maxPages?, useMock?, mockVlm?, mockOptions?, awaitCompletion?: boolean }
  // 约定：Web API 务必传 awaitCompletion: false（立即返回 jobId，后台异步执行）；CLI/测试传 true
  // 约定：对 isDemo === true 的示例课调用会抛错拦截
  getJob(jobId: string, courseId?: string): Promise<Job | null>;
  getJobLogs(jobId: string, courseId?: string, limit?: number): Promise<JobLogEntry[]>;
  listJobs(courseId?: string): Promise<Job[]>;
  cancelJob(jobId: string): Promise<Job>;          // 支持同进程 AbortController + 跨进程 .cancel 信号文件
  retryJob(jobId: string, options?: ResumeBuildOptions): Promise<Job>;
  resumeJob(jobId: string, options?: ResumeBuildOptions): Promise<Job>;
  resumeInterruptedJobs(options?: ResumeBuildOptions & { autoResume?: boolean }): Promise<Job[]>;
  // 约定：服务启动钩子调用 resumeInterruptedJobs({ autoResume: true, awaitCompletion: false })

  // 导出
  exportAnkiCsv(courseId: string, options?: { chapterId?: string; writeFile?: boolean }): Promise<AnkiExportResult>;
  // AnkiExportResult = { filename, csv, cardCount, outputPath? }
}
```

### 4.3 `@course-notes/core/shared` 公开导出（浏览器安全）
- **常量**：`SCHEMA_VERSION`, `PROMPT_VERSION`, `SCAN_PAGE_WARNING_TEXT`, `FORMULA_DENSE_WARNING_TEXT`, `PDFTOPPM_MISSING_HINT`, `ALIGNMENT_THRESHOLDS`, `CHAPTER_LIMITS`, `DEMO_COURSE_ID`, `PROVIDER_PRESETS`
- **全部 Zod Schema 与 TypeScript 类型**：见第 3 节
- **工具函数**：
  - `formatTimestamp(sec)` / `parseTimestamp(str)` / `shortSourceLabel(name)` / `formatCitationLabel(cite, multiSourceName?)` / `parseCitationLabel(label)`
  - `escapeHtml(s)` / `toAnkiMathHtml(raw)` / `encodeCsvField(v)` / `formatAnkiCsv(cards, deckName)` / `parseAnkiCsv(csv)`
  - `repairAndParseJson(raw)` / `repairJsonLatexEscapes(text)`
  - `extractTokens(text)` / `selectDistinctKeywords(kws, limit?)` / `extractChar3Grams(text)` / `jaccardSimilarity(a, b)` / `containmentRatio(cand, ref)` / `normalizeForDedupe(text)`

---

## 5. 下一阶段做 `packages/web` 与部署验收时的关键注意事项

1. **Web 层零业务逻辑原则**：
   - API 路由只做 HTTP 入参校验、调用 `CourseNotesService`、返回 JSON 或文件流；严禁在 `packages/web` 重新实现切章、对齐、引用校验、费用估算、CSV 转义或任务调度。
2. **Next.js 启动初始化与自动续跑（避免 HMR 重复实例化）**：
   - 在 `packages/web/src/lib/core-bridge.ts` 将 `CourseNotesService` 挂在 `globalThis.__courseNotesService` 单例上（数据目录默认指向 monorepo 根下的 `data/`，可通过 `COURSE_NOTES_DATA_DIR` 覆盖）。
   - 在 `packages/web/src/instrumentation.ts` 导出 `register()`，仅在 `process.env.NEXT_RUNTIME === 'nodejs'` 时调用 `await svc.ensureDemoCourse()` 与 `await svc.resumeInterruptedJobs({ autoResume: true, awaitCompletion: false })`；同时在首页服务端兜底 `ensureDemoCourse()`，保证首次打开 `http://localhost:3000` 无需任何 API Key 即可看到预生成示例课。
3. **`pdfjs-dist` 离线 Canvas 查看器与 Next.js 配置**：
   - `packages/web/package.json` 需锁定与 `core` 完全一致的 `pdfjs-dist@4.10.38`（防止 worker 版本不匹配报错），并引入 `katex`（纯本地 CSS + 字体，**严禁使用 `next/font/google` 或外部 CDN**）。
   - `next.config.ts` 中配置 `serverExternalPackages: ['@course-notes/core', 'pdfjs-dist']`，且 `output: process.env.DOCKER_BUILD === '1' ? 'standalone' : undefined`（避免 Windows + pnpm 下 `standalone` symlink 触发 EPERM）。
   - 在 `packages/web` 增加轻量复制脚本（`predev` / `prebuild`）将 `pdfjs-dist/build/pdf.worker.min.mjs` 与 `pdfjs-dist/cmaps/` 复制到 `packages/web/public/pdfjs/`，`PdfPane` 配置 `GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs'` 和 `cMapUrl: '/pdfjs/cmaps/'` 实现 100% 离线中文渲染与精确跳页。
   - `/api/courses/[id]/files/[sourceId]/route.ts` 必须通过 `service.getSourceFilePath()` 查表定位文件（防路径穿越），并支持 HTTP `Range` 请求头。
4. **正文格式与 UI 联动约定**：
   - `ChapterNotesJSON`、`Question`、`AnkiCard` 的正文均约定为「**纯文本 + 行内 `$...$` / 块级 `$$...$$` LaTeX + `\n` 换行**」——前端 `MathText` 组件用正则拆分 `$$...$$` / `$...$` 交给 `katex.renderToString(..., { throwOnError: false })` 渲染，普通文本按 `\n` 换行即可，无需引入重型 Markdown 库。
   - 点击 `CitationBadge`：
     - `kind === 'pdf'` -> 左侧切换到 PDF 面板并跳至 `cite.page`（若该页 `pageKind === 'scanned'` 且无 VLM，顶部显式展示 `SCAN_PAGE_WARNING_TEXT` 提示条）。
     - `kind === 'transcript'` 或 `kind === 'text'` -> 左侧切换到逐字稿/文本面板，滚动并高亮 `cite.segmentId`（如果该片段不在当前章预加载数组内，按 `sourceId` 拉取对应分段定位）。
     - `inferred === true` 显示「推断」徽章；`confidence === 'low'` 标黄警示（包括纯文本模式下命中公式密集页/扫描页的条目）。
   - 单模态自动隐藏：`modality === 'pdf_only'` 时隐藏逐字稿 Tab 与口头补充区块；`modality === 'transcript_only'` 时隐藏 PDF 面板与口头补充区块；`modality === 'mixed'` 但本章 `supplements.length === 0` 时同样隐藏口头补充区块。
   - 视觉审美：保持克制、清晰的阅读与学习工具风（暖纸墨亮色 + 深石板暗色双主题切换，等宽字体用于引用徽章与代码，响应式布局），避免廉价 AI 紫蓝渐变模板风。
5. **7,000 行代码红线控制**：
   - 当前已用 4,926 行，剩余 **2,074 行**。建议合并薄 API 路由（例如 `/api/courses/[id]/route.ts` 支持 GET 概览 / DELETE 删课 / POST `{ action: 'ingest' | 'estimate' | 'build' }`，`/api/jobs/[jobId]/route.ts` 支持 GET 状态+日志 / POST `{ action: 'cancel' | 'retry' | 'resume' }`），保持单组件精炼无冗余，每完成一个页面就跑一次 `pnpm loc`。
6. **部署与双保险交付清单（M4）**：
   - `一键启动.bat`（根目录）：无 BOM UTF-8、首行 `chcp 65001 >nul`、检查 Node >= 22 与 pnpm（缺失用中文打印安装步骤并 `pause` 不闪退）、自动 `pnpm install` + 按需 `pnpm build`、启动 `127.0.0.1:3000`、`curl.exe` 轮询 `/api/health` 就绪后自动 `start "" http://localhost:3000`。
   - `Dockerfile` & `docker-compose.yml`（根目录）：Node 22 slim + `poppler-utils` + `poppler-data` + 轻量 CJK 字体（严禁装 `ffmpeg`），端口绑定 `127.0.0.1:3000:3000`，挂载 `./data:/app/data`。
   - 实机启动 Next.js 生产服务，用真实浏览器访问 `http://localhost:3000` 验证并截取真实截图存入 `docs/screenshots/`（至少含：示例课首页、三层笔记切换与点击引用跳转 PDF 页、刷题页、Anki CSV 导出预览）。
   - 交付 `验收报告.md`（含截图、测试摘要、Next.js 生产服务 kill 重启续跑实证、`pnpm loc` 输出与无 Docker 环境如实说明）与 `README.md`（中文为主 + 英文摘要、架构图、Windows 双击 & Docker 三步启动、5 分钟快速开始、Provider 配置含纯 DeepSeek 模式、FAQ、v0.2 Roadmap 含 PPTX/照片导入）。
   - 全绿运行 `pnpm build && pnpm test && pnpm lint && pnpm loc`，无 TODO stub，Git 提交并打 tag `v0.1.0`。
