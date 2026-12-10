# 溯记（TraceNote / course-notes）v0.2.0 阶段交接文档（HANDOFF_V0.2.md）

> **本阶段交付范围**：已完成 [PLAN_V0.2.md](./PLAN_V0.2.md)（架构终审修订版）、[DECISIONS.md](./DECISIONS.md)（D-13 ~ D-18）、`packages/core` 与 `packages/cli` 全部 v0.2 升级与自动化测试（**16 个测试文件 / 50 项测试 100% 全绿**，`pnpm build` / `pnpm test` / `pnpm lint` / `pnpm format:check` 全部通过）。
> **下一阶段目标（新对话接续）**：仅做 `packages/web` 薄壳接入（API 路由 + 界面交互 + 扫描式只读模式回归测试）与 GitHub Actions CI / Windows 免安装便携包打包发布（`.github/workflows/ci.yml`、`.github/workflows/release-portable.yml`、`scripts/build-portable-win.mjs`、`scripts/portable-launcher.bat` / `launcher.mjs`、`.gitattributes`、`next.config.ts` standalone 开关）。

---

## 1. 仓库状态与新增/变更文件清单

- **项目根目录**：`d:\Coding\Project\course-notes`
- **新增核心模块（`packages/core/src/`）**：
  - `pipeline/exercise-detector.ts`：习题页 & 参考答案页自动检测、连续页平滑、手动模式/区间优先级覆盖（零 LLM 成本）。
  - `pipeline/exercise-extractor.ts`：每 2 页分批（可配 `1..4`）无损拆题、前后页衔接参考（上页末 350 字 + 下页首 600 字）、三级截断降级（2 页 → 单页 → 单页精简）、批级独立 `inputHash` 落盘与客观汇总笔记。
  - `pipeline/question-generator.ts`：按章「再来一组（`generateMoreChapterQuestions`）」补题。
  - `pipeline/segment-hydrator.ts`：唯一文本水合优先级实现（`manual > vlm > text`）。
  - `utils/chapter-groups.ts`（`@course-notes/core/shared` 浏览器安全）：父章折叠分组 `groupChaptersByParent` 与范围解析 `resolveChapterIdsForScope`。
- **新增测试文件**：
  - `packages/core/tests/v02-compat.test.ts`（纯 v0.1.0 旧 `./data` 目录兼容、示例课 `demoSeedVersion` 无损刷新且保留 `mastery.jsonl`、合成 20 页教材零误判回归）
  - `packages/core/tests/exercise-mode.test.ts`（12 页合成讲义+习题册+答案页全流程、拆出 16 道原题突破 4–6 上限、数学近似题无损保留、答案页回填、手动覆盖与重切章守卫、批级断点续跑跨进程账本 0 重复调用、三级长度截断降级）
  - `packages/core/tests/more-questions.test.ts`（短章 4–6 / ≥8000 字长章 8–10 浮动题量、「再来一组」落盘 `questions-extra/` 重建不丢失、数学感知去重）
  - `packages/core/tests/mastery-anki-excel.test.ts`（`mastery.jsonl` 持久化 + `dedupeHash` 重建重绑、闪卡去水提纯、`includeConcepts` / `onlyUnmastered` + 全掌握 0 卡表头导出、UTF-8 BOM `excel-csv` + 公式注入防护、`core` 层 `readOnly: true` 403 纵深防御）
  - `packages/core/tests/scan-manual-override.test.ts`（扫描页缺失清单、文本清洗校验、`skipped-unreadable-scan` 翻 `pending`、单章 `regenerateChapter`、多模态下手动补录优先于旧 VLM 缓存、`ingestCourse` 保留补录不偏移章 ID）
  - `packages/cli/tests/cli.test.ts`（覆盖 `build --content-mode exercise --exercise-pages`、`export --format excel-csv --include-concepts`、`questions`、`mastery`、`manual-page --regenerate`）

---

## 2. 新增与变更的数据类型（均由 `@course-notes/core/shared` 导出）

所有新增字段均严格 `.optional()` 或带安全默认值，`schemaVersion` 保持 `'1.0'`，100% 向后兼容旧 `./data`。

### 2.1 新增枚举与结构
- `SourceContentMode`: `'auto' | 'lecture' | 'exercise'`
- `ChapterKind`: `'lecture' | 'exercise'`
- `MasteryStatus`: `'mastered' | 'review' | 'wrong'`
- `ExportFormat`: `'anki-csv' | 'excel-csv'`
- `PageRange`: `{ start: number; end: number }`（`start >= 1 && start <= end`）
- `ExerciseChapterMeta`: `{ totalBatches, completedBatches, batchSize, extractedCount, questionTypes: string[], failedBatches?: number[] }`
- `ExerciseAnswerEntry`: `{ sourceNumber: string; answer: string; citations: Citation[] }`
- `ExerciseBatchArtifact`（落盘 `artifacts/exercise-batches/<chId>_b<NN>.json`）
- `ChapterExtraQuestionsArtifact`（落盘 `artifacts/questions-extra/<chId>.json`，章节重建不覆盖）
- `QuestionMasteryEntry`: `{ questionId, chapterId, dedupeHash?, status: MasteryStatus, attempts, lastAnswer?, updatedAt }`
- `MasteryLogRecord`（落盘 `data/courses/<id>/mastery.jsonl`，`op: 'set' | 'delete' | 'reset_scope'`）
- `ManualPageOverride`（落盘 `artifacts/manual-pages/<srcId>-p<N>.json`）
- `MasterySummary`: `{ total, mastered, review, wrong, unmarked, unmastered }`
- `ChapterGroupNode<T>`: `{ key, isGroup, title, pageStart?, pageEnd?, chapters: T[], chapterIds, readyCount, hasWarnings, hasExercise }`

### 2.2 现有类型增量字段
- `Course`: `+ chapterizerVersion?: number`, `+ demoSeedVersion?: number`
- `Source`: `+ contentMode?: SourceContentMode`, `+ exercisePageRanges?: PageRange[]`
- `PdfPageMeta`: `ocrStatus` 新增 `'manual_override'`, `+ manualOverride?: boolean`, `+ isExercisePage?: boolean`, `+ isAnswerPage?: boolean`, `+ exerciseSignalScore?: number`
- `Segment`: `+ originalText?: string`, `+ isManualOverride?: boolean`, `+ manualOverrideAt?: string`
- `Chapter`: `+ kind: ChapterKind`（default `'lecture'`）, `+ answerPageNumbers?: number[]`
- `ChapterNotesJSON`: `+ hashModel?: string`, `+ chapterKind?: ChapterKind`, `+ exerciseMeta?: ExerciseChapterMeta`
- `ChapterQuestionsArtifact`: `+ hashModel?: string`
- `Question`: `+ sourceNumber?: string`, `+ answerInferred?: boolean`
- `AnkiCard`: `+ questionId?: string`, `+ questionDedupeHash?: string`
- `CostEstimate`: `+ exerciseChapters?: number`, `+ estimatedExerciseBatches?: number`
- `ChapterDetail`（`service.ts` 返回值扩展）: `+ missingScanPages: MissingScanPageInfo[]`, `+ manualOverrides: ManualPageOverride[]`

---

## 3. 新增与变更的 Core 公开 API 签名

### 3.1 `CourseNotesService`（`@course-notes/core` — 仅限服务端导入）

```ts
// 构造选项新增 readOnly（纵深防御：true 时所有写方法抛 ReadOnlyDemoError，statusCode=403, code='READONLY_DEMO'）
new CourseNotesService(options?: { dataDir?: string; readOnly?: boolean });

// 1. 创建与配置习题模式
createCourse(input: {
  title: string;
  description?: string;
  files?: Array<{
    name: string;
    kind?: SourceKind;
    buffer?: Buffer;
    content?: string;
    filePath?: string;
    contentMode?: SourceContentMode;       // 新增
    exercisePageRanges?: PageRange[];      // 新增
  }>;
  pastedText?: string;
  pastedTextName?: string;
}): Promise<Course>;

updateCourseSourceModes(
  courseId: string,
  updates: Array<{ sourceId: string; contentMode?: SourceContentMode; exercisePageRanges?: PageRange[] }>,
  opts?: { allowRechapterize?: boolean; resetDerivedArtifacts?: boolean; estimateOptions?: EstimateOptions },
): Promise<IngestResult>;

// 2. 构建、单章重生成与按章「再来一组」
startBuildJob(courseId: string, options?: {
  mode?: 'trial' | 'full';
  maxChapters?: number;
  maxPages?: number;
  chapterIds?: string[];                   // 新增：单章/子集构建
  exerciseBatchSize?: number;              // 新增：1..4，默认 2
  useMock?: boolean;
  mockVlm?: boolean;
  mockOptions?: MockProviderOptions;
  awaitCompletion?: boolean;
}): Promise<Job>;

regenerateChapter(
  courseId: string,
  chapterId: string,
  opts?: Omit<StartBuildOptions, 'mode' | 'chapterIds'>,
): Promise<Job>;

generateMoreQuestions(
  courseId: string,
  chapterId: string,
  options?: { count?: number; focus?: 'mixed' | 'choice' | 'calculation' | 'weak_points'; useMock?: boolean },
): Promise<{ added: Question[]; totalInChapter: number; droppedDuplicates: number; usage: UsageStats }>;

// 3. 题库与掌握状态三键持久化（mastery.jsonl + dedupeHash 重绑）
getCourseQuestions(courseId: string, filter?: string | { chapterId?: string; parentTitle?: string }): Promise<Question[]>;
getCourseMastery(courseId: string, filter?: { chapterId?: string; parentTitle?: string }): Promise<{
  items: Record<string, QuestionMasteryEntry>;
  summary: MasterySummary;
}>;
setQuestionMastery(courseId: string, input: {
  questionId: string;
  status: 'mastered' | 'review' | 'wrong' | null; // null 表示清除单题标记
  lastAnswer?: string;
  incrementAttempt?: boolean;
}): Promise<{ entry: QuestionMasteryEntry | null; summary: MasterySummary }>;
resetCourseMastery(courseId: string, scope?: { chapterId?: string; parentTitle?: string }): Promise<void>;

// 4. 精炼闪卡与双格式导出（anki-csv / excel-csv）
getCourseAnkiCards(courseId: string, opts?: string | {
  chapterId?: string;
  parentTitle?: string;
  includeConcepts?: boolean;   // 默认 false
  onlyUnmastered?: boolean;    // 默认 false
  excludeQuestionIds?: string[];
}): Promise<AnkiCard[]>;

exportAnkiCsv(courseId: string, opts?: {
  format?: 'anki-csv' | 'excel-csv'; // 默认 'anki-csv'
  chapterId?: string;
  parentTitle?: string;
  includeConcepts?: boolean;
  onlyUnmastered?: boolean;
  excludeQuestionIds?: string[];
  writeFile?: boolean;
}): Promise<{ filename: string; format: ExportFormat; csv: string; cardCount: number; outputPath?: string }>;

// 5. 扫描页缺失清单与手动补录
getMissingScanPages(courseId: string, chapterId?: string): Promise<MissingScanPageInfo[]>;
saveManualPageText(courseId: string, input: { sourceId: string; page: number; text: string }): Promise<{
  affectedChapterIds: string[];
  remainingMissingPages: MissingScanPageInfo[];
  course: Course;
  chapters: Chapter[];
}>;
reconcileManualOverrides(courseId: string): Promise<{ course: Course; chapters: Chapter[] }>;
```

### 3.2 `@course-notes/core/shared` 新增浏览器安全导出（客户端组件专用，已通过 0 Node 依赖测试）
- 常量：`EXERCISE_PROMPT_VERSION`, `CURRENT_CHAPTERIZER_VERSION`, `DEMO_SEED_VERSION`, `MANUAL_OVERRIDE_MAX_CHARS`, `EXCEL_CSV_HEADERS`
- 工具：
  - `groupChaptersByParent(chapters)` / `resolveChapterIdsForScope(chapters, scope)`
  - `parsePageRanges(expr, maxPage?)` / `formatPageRanges(ranges)` / `isPageInRanges(page, ranges)`
  - `getRecommendedQuestionRange(charCount)`
  - `summarizeMastery(questions, masteryMap)` / `filterQuestionsByMastery(questions, masteryMap, filter)` / `resolveQuestionMastery(q, masteryMap, hashIndex?)` / `buildMasteryHashIndex(masteryMap)`
  - `formatExcelCsv(cards)` / `parseExcelCsv(csv)` / `toPlainCellText(raw)` / `guardExcelFormulaInjection(v)`
  - `extractMathAware3Grams(text)` / `mathAwareContainmentRatio(cand, ref)` / `normalizeSourceNumber(raw?)`
- 错误类（从 `@course-notes/core` 服务端导入）：新增 `ReadOnlyDemoError`（`statusCode: 403, code: 'READONLY_DEMO'`），`core-bridge.ts` 中的 `jsonError(err)` 已自动按 `CourseNotesError` 映射其 `statusCode` 和 `code`！

---

## 4. 下一阶段 Web 接入要点（`packages/web`）

1. **`core-bridge.ts` 开启 core 纵深防御**：
   - `getService()` 构造 `CourseNotesService` 时传入 `readOnly: isReadOnlyDemoMode()`，注意 `ensureBootstrapped()` 首次在临时目录初始化内置示例课时（`ensureDemoCourse()`）仍需允许落盘（`ensureDemoCourse()` 内部直接调用 `seedDemoCourseIfNeeded(this.store)`，不受 `readOnly` 阻塞，但其余所有写方法全部在 core 层 403 拦截）。
2. **新增 / 扩展薄 API 路由（全部写操作同时经过路由 `readonlyDemoForbidden()` + core `readOnly`）**：
   - `POST /api/courses`：解析可选 `contentMode` 与 `exercisePageRanges`（`parsePageRanges`）。
   - `GET /api/courses/[id]`：
     - `?view=questions&chapterId=...&parentTitle=...` 返回 `{ questions, mastery, summary }`。
     - `?view=chapter&chapterId=...` 直接透传已含 `missingScanPages` 与 `manualOverrides` 的 `ChapterDetail`。
   - `POST /api/courses/[id]`：新增 `action: 'configure_sources'`、`action: 'regenerate_chapter'`、`action: 'generate_more_questions'`；`action: 'build'` 透传可选 `chapterIds` 与 `exerciseBatchSize`。
   - 新增 `packages/web/src/app/api/courses/[id]/mastery/route.ts`：`GET` / `PUT` / `DELETE`（写方法 403 `READONLY_DEMO`）。
   - 新增 `packages/web/src/app/api/courses/[id]/pages/route.ts`：`GET` / `PUT`（写方法 403 `READONLY_DEMO`）。
   - `GET /api/courses/[id]/export`：支持 `format=anki-csv|excel-csv`、`parentTitle`、`includeConcepts=0|1`、`onlyUnmastered=0|1`、`preview=1`。
   - **扫描式只读路由单测**：在 `packages/web/tests/web-api.test.ts` 中自动遍历 `src/app/api/**/route.ts`，凡导出 `POST`/`PUT`/`PATCH`/`DELETE` 的路由均在 `COURSE_NOTES_READONLY_DEMO=1` 下断言返回 `403` 与 `code === 'READONLY_DEMO'`。
3. **只读模式前端降级要点**：
   - `QuizPanel` 接收 `readOnlyDemo`：为 `true` 时三态按钮直接读写 `localStorage`（key: `tracenote:mastery:v1:<courseId>`），零写接口请求；「再来一组」按钮隐藏。
   - `AnkiPanel` 在 `readOnlyDemo === true` 且勾选 `onlyUnmastered` 时：直接用 `@course-notes/core/shared` 的 `formatAnkiCsv` / `formatExcelCsv` 在浏览器端结合 `localStorage` 掌握记录过滤并生成 Blob 下载（彻底避开 URL 长度限制）。
   - `NotesLayerView` & `PdfPane` 在 `readOnlyDemo === true || course.isDemo` 时仅展示缺失扫描页清单，隐藏手动补录表单与一键重生成按钮。
4. **视觉与交互红线**：
   - 严守「冷白宣纸 + 松烟青墨 / 石墨夜读」极简体系（复用现有 `--brand`/`--green`/`--amber`/`--danger`、`.segmented`、`.filter-chip`、`.notice-strip`、`.low-conf-mark`），禁止套娃圆角框与标签堆砌。
   - `QuizPanel` 客观题答错时高亮推荐标记「不会（入错题）」，四类题型答完或展开解析后均可一键切换三态；题目支持 `sourceNumber` 轻徽章与 `answerInferred`（「模型解答」）提示。
   - `AnkiPanel` 导出按钮旁附 1 行清晰提示说明 Anki 2.1.55+（无 BOM UTF-8）与 Windows Excel/WPS 双击打开（UTF-8 BOM `excel-csv`）的区别。
   - 左侧目录使用 `groupChaptersByParent(chapters)` 折叠聚合共用 `parentTitle` 的子章，默认展开当前激活章节所在父章。

---

## 5. 下一阶段 CI 与 Windows 免安装便携包打包约束

1. **`.github/workflows/ci.yml`（`ubuntu-latest`）**：
   - 无需在 `pnpm/action-setup@v4` 手写版本号（自动读取 `package.json` 的 `packageManager: pnpm@12.6.0`）。
   - 安装 `poppler-utils`（激活 `e2e-pipeline.test.ts` 的 VLM 缓存实测路径）。
   - 依次执行 `pnpm install --frozen-lockfile`、`pnpm build`、`pnpm test`、`pnpm lint`、`pnpm format:check`。
   - 独立 Job 跑真实 `docker build -t tracenote:ci .` 并拉起容器冒烟校验 `GET /api/health`（断言 `ok: true` 与 `capabilities.hasPdftoppm: true`）。
2. **`.github/workflows/release-portable.yml`（`windows-latest`）与配套文件**：
   - **Next.js standalone 开关**：更新 `packages/web/next.config.ts` 为 `output: process.env.DOCKER_BUILD === '1' || process.env.TRACENOTE_STANDALONE === '1' ? 'standalone' : undefined`。
   - **换行符锁死**：仓库根目录新增 `.gitattributes`，写入 `*.bat text eol=crlf`。
   - **彻底规避 Windows pnpm 软链接与超长路径（P1-9）**：便携构建 Job 必须使用 `pnpm install --frozen-lockfile --config.node-linker=hoisted`，并用 `7z` 压缩（不用 `Compress-Archive`）。
   - **运行时锁定与完整目录（P2-1 / P2-2 / P3-5）**：
     - Node 22 win-x64 zip 锁定具体版本与官方 `SHASUMS256.txt` 校验，提取至 `runtime/node/`。
     - Poppler Windows zip 锁定 `oschwartz10612/poppler-windows` 具体 Release 与 SHA256，去除顶层版本号目录后**完整保留 `Library/` 目录结构**（确保 `Library/bin/pdftoppm.exe` 相对 `../share/poppler` 编码数据完整）。
     - 在 hoisted 布局下拷贝单一完整 `pdfjs-dist`（含 `legacy/build`、`cmaps`、`standard_fonts`）至 `app/node_modules/pdfjs-dist`。
   - **启动器抗编码与 `.env` 路径修复（P1-8 / P2-3）**：
     - `启动溯记.bat` 只保留极简纯 ASCII 命令（避免 `chcp 65001` 下 cmd 解析中文多字节错位），调用 `"%~dp0runtime\node\node.exe" "%~dp0launcher.mjs"`。
     - `launcher.mjs` 负责中文提示、端口检测、以**绝对路径**注入 `COURSE_NOTES_DATA_DIR`、`COURSE_NOTES_PDFTOPPM_PATH`、`HOSTNAME=127.0.0.1`、`PORT=3000`，并以 `--env-file-if-exists=<根目录\.env>` 启动 `app/packages/web/server.js`（解决 standalone 内部 `process.chdir(__dirname)` 找不到根目录 `.env` 的问题），轮询 `/api/health` 就绪后拉起默认浏览器。
   - **打包前真实中文长路径隔离冒烟测试**：
     - 解压临时产物到**含中文与空格的长路径**（如 `C:\runner-smoke\溯记 便携版 测试目录\TraceNote`），剥离系统 `PATH` 中的 Node 与 Poppler，仅靠内置 `runtime` 启动并验证：
       1. `GET /api/health` 返回 `ok: true`、`demoCourseId: 'crs_demo_calculus'`、`capabilities.hasPdftoppm: true`；
       2. 根目录放置 `.env` 能被正确读取；
       3. `GET /api/courses/crs_demo_calculus/export?format=excel-csv` 返回 200 且以 `\uFEFF` 开头；
       4. 实际导入一份中文 PDF 提取文本并验证 `pdftoppm` 对中文路径（核心层 `renderPdfPageToPng` 已内置 Windows ASCII 桥接）渲染成功；
       5. 停服并清空冒烟临时 `data/`，再打 `TraceNote-windows-portable-<tag>.zip` + `.sha256` 发布至 GitHub Releases。
