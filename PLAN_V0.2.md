# 溯记（TraceNote / course-notes）v0.2.0 增量升级设计与实施计划（架构终审修订版）

> **基线状态**：仓库当前为 `v0.1.0` + `COURSE_NOTES_READONLY_DEMO` 只读演示模式，含完整 `packages/core`、`packages/cli`、`packages/web`，已通过 35 项自动化测试与 Prettier / ESLint 门禁。
> **修订说明**：本版已完整吸收架构审查全部 P0–P3 诊断（涵盖章节冻结、哈希模型统一、文本水合优先级、习题无损去重、跨页前瞻与答案页合并、掌握记录防漂移、`mastery.jsonl` 并发安全、核心层 `readOnly` 纵深防御及 Windows 便携包 hoisted/中文路径防护），关键架构取舍同步落盘于 [DECISIONS.md](./DECISIONS.md)（D-13 至 D-19）。

---

## 1. 升级范围、工程红线与明确边界

### 1.1 四大核心升级总览
1. **习题册 / 拼合习题页全量拆题模式 + 浮动题量与「再来一组」**：自动题号密度与答案页检测 + 手动整份/页码区间标记；`kind='exercise'` 章节按每 2 页分批无损拆题（含前后页衔接上下文、三级截断降级与批级独立 `inputHash` 断点续跑）；普通讲义章节按有效字符数动态建议题量；按章「再来一组（`generateMoreQuestions`）」去重追加至独立 `questions-extra/<chId>.json`。
2. **刷题「已掌握 / 再看一遍 / 不会（入错题）」三键 + 持久化错题本**：课程目录 `mastery.jsonl`（append-only + 定期压缩，多进程并发安全）记录掌握状态与 `dedupeHash` 内容绑定，重建不丢错题；刷题页支持「全部 / 错题与未掌握 (N) / 已掌握」及父章/子章筛选。
3. **闪卡去水提纯 + 双格式导出**：彻底移除两类低价值凑数摘要卡；默认仅由 `formula + pitfall + question + supplement` 派生高信号卡片，可选开关 `includeConcepts` 与 `onlyUnmastered`；保留 Anki 2.1.55+ 无 BOM CSV，新增 Windows Excel / WPS 零乱码 `excel-csv`（UTF-8 BOM `\uFEFF` + 中文三列表头 + 清理 HTML + 公式注入防护）。
4. **长教材阅读优化 + GitHub Actions CI & Windows 免安装便携包**：左侧目录与刷题/闪卡页父章折叠聚合；扫描页缺失清单 + `manual-pages/` 手动补录真相源 + `reconcileManualOverrides` 幂等同步 + 一键重生成该章；新增 `.github/workflows/ci.yml` 与 `.github/workflows/release-portable.yml`（hoisted 布局 + Node 22 + Poppler + `launcher.mjs` + 中文长路径冒烟）。

### 1.2 必须守住的四条工程红线
1. **100% 向后兼容已有 `./data` 数据**：所有新增 Schema 字段一律 `.optional()` 或带默认值；旧课通过 `chapterizerVersion` 冻结既有切章结构不漂移；旧课讲义章保持 v0.1.0 `inputHash` 结构不变；旧示例课通过 `demoSeedVersion` 自动无损升级并保留 `mastery.jsonl`。
2. **严格三层解耦**：全部领域逻辑、拆题批处理、补题去重、错题持久化、闪卡筛选、双格式 CSV 编码、父章聚合与扫描页补录写在 `packages/core`（浏览器安全工具置于 `@course-notes/core/shared`，零 Node 内置依赖）；`packages/web` 与 `packages/cli` 仅做薄壳调用。
3. **纵深防御 `COURSE_NOTES_READONLY_DEMO=1`**：`CourseNotesService` 内置 `readOnly` 开关（所有写方法抛 `ReadOnlyDemoError` 403 `READONLY_DEMO`），Web API 路由继续叠加 `readonlyDemoForbidden()` 守卫，并用扫描式路由测试覆盖全部写端点；只读模式下刷题三键降级浏览器 `localStorage`，闪卡导出支持浏览器端直接经 `core/shared` 生成 Blob 下载（无 URL 长度限制）。
4. **守住 TraceNote 极简视觉体系**：沿用「冷白宣纸 + 松烟青墨 / 石墨夜读」设计体系，禁止套娃圆角框与标签堆砌。

### 1.3 明确不做（严守边界）
- 不做手机拍照 OCR 归章
- 不做跨课程向量检索 / RAG
- 不做音视频 / ASR 转写
- 不做多用户登录 / 云端账号同步

---

## 2. 新增与变更的数据模型及向后兼容策略

所有类型继续以 `packages/core/src/types/schemas.ts`（Zod）为唯一真相，通过 `@course-notes/core/shared` 安全导出。

### 2.1 现有 Schema 增量扩展（全部 optional / default）

| Schema | 新增/变更字段 | 默认值与兼容说明 |
| :--- | :--- | :--- |
| `SourceContentModeSchema`（新增） | `z.enum(['auto', 'lecture', 'exercise'])` | 缺省视为 `'auto'` |
| `PageRangeSchema`（新增） | `{ start: int>0, end: int>0 }`（校验 `start <= end`） | — |
| `SourceSchema` | `contentMode?: SourceContentMode`<br>`exercisePageRanges?: PageRange[]` | 旧 `course.json` 缺省视为 `auto` + `[]` |
| `PdfPageMetaSchema` | `ocrStatus` 新增 `'manual_override'`<br>`manualOverride?: boolean`<br>`isExercisePage?: boolean`<br>`isAnswerPage?: boolean`<br>`exerciseSignalScore?: number` | 纯增量，读取 v0.1 数据 100% 兼容（v0.2 写入含 `manual_override` 后不可回退旧二进制，已记入 DECISIONS.md） |
| `SegmentSchema` | `originalText?: string`<br>`isManualOverride?: boolean`<br>`manualOverrideAt?: string` | 首次补录时保留 `originalText`，清空补录可无损还原 |
| `CourseSchema` | `chapterizerVersion?: number`<br>`demoSeedVersion?: number` | 新建课写入 `chapterizerVersion: 2`；旧课缺省视为 `1`，冻结原有切章边界 |
| `ChapterSchema` | `kind: z.enum(['lecture', 'exercise']).default('lecture')`<br>`answerPageNumbers?: number[]` | 旧 `chapters.json` 自动解析为 `'lecture'` |
| `ChapterNotesJSONSchema` | `schemaVersion` 保持 `'1.0'`<br>`hashModel?: string`<br>`chapterKind?: 'lecture' \| 'exercise'`<br>`exerciseMeta?: { totalBatches, completedBatches, batchSize, extractedCount, questionTypes: string[], failedBatches?: number[] }` | 保留 `schemaVersion: '1.0'`；`hashModel` 消除 OpenAI/Gemini 带版本后缀 `data.model` 与 `inputHash` 漂移 |
| `ChapterQuestionsArtifactSchema` | `hashModel?: string` | 可选，与 notes 一致 |
| `QuestionSchema` | `sourceNumber?: string`（如 `"习题1-24"`、`"例1-1"`）<br>`answerInferred?: boolean`（原书无答案由模型解答时标 `true`） | 旧 `questions/*.json` 100% 兼容 |
| `AnkiCardSchema` | `questionId?: string`<br>`questionDedupeHash?: string` | 可选，供 `onlyUnmastered` 精准匹配掌握记录 |
| `CostEstimateSchema` | `exerciseChapters?: number`<br>`estimatedExerciseBatches?: number` | 可选字段 |

### 2.2 新增 Schema（独立产物存储）

```ts
// 1. 习题拆题批次产物：artifacts/exercise-batches/<chapterId>_b<01..NN>.json
export const ExerciseBatchArtifactSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  promptVersion: z.string(), // EXERCISE_PROMPT_VERSION = 'v0.2-ex1'
  inputHash: z.string(),
  hashModel: z.string().optional(),
  courseId: z.string(),
  chapterId: z.string(),
  batchIndex: z.number().int().positive(),
  totalBatches: z.number().int().positive(),
  pageStart: z.number().int().positive(),
  pageEnd: z.number().int().positive(),
  providerModel: z.string(),
  generatedAt: z.string(),
  usage: UsageStatsSchema,
  questions: z.array(QuestionSchema),
  answerEntries: z
    .array(z.object({ sourceNumber: z.string(), answer: z.string(), refs: z.array(z.string()).default([]) }))
    .default([]),
  questionTypes: z.array(z.string()).default([]),
  pitfalls: z.array(CitedPointSchema).default([]),
  formulas: z.array(FormulaItemSchema).default([]),
});

// 2. 「再来一组」追加题库（独立落盘，章节重建不覆盖）：artifacts/questions-extra/<chapterId>.json
export const ChapterExtraQuestionsArtifactSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  courseId: z.string(),
  chapterId: z.string(),
  updatedAt: z.string(),
  questions: z.array(QuestionSchema),
});

// 3. 题目掌握状态（append-only JSONL，多进程并发安全）：data/courses/<courseId>/mastery.jsonl
export const MasteryStatusSchema = z.enum(['mastered', 'review', 'wrong']);
export const QuestionMasteryEntrySchema = z.object({
  questionId: z.string(),
  chapterId: z.string(),
  dedupeHash: z.string().optional(), // 内容绑定，重建后 ID 变动仍可自动重匹配
  status: MasteryStatusSchema,
  attempts: z.number().int().nonnegative().default(1),
  lastAnswer: z.string().optional(),
  updatedAt: z.string(),
});
export const MasteryLogRecordSchema = z.object({
  op: z.enum(['set', 'delete', 'reset_scope']).default('set'),
  questionId: z.string().optional(),
  chapterId: z.string().optional(),
  parentTitle: z.string().optional(),
  entry: QuestionMasteryEntrySchema.optional(),
  at: z.string(),
});

// 4. 扫描页手动补录真相源：artifacts/manual-pages/<sourceId>-p<page>.json
export const ManualPageOverrideSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  sourceId: z.string(),
  page: z.number().int().positive(),
  text: z.string(),
  updatedAt: z.string(),
});
```

### 2.3 磁盘目录布局增量（100% 兼容旧 `./data/courses/<id>/`）

```text
data/courses/<courseId>/
├── course.json                                 # 已有（新增字段均 optional）
├── mastery.jsonl                               # [v0.2 新增] append-only 掌握日志（崩溃最多丢末行，定期压缩）
├── raw/                                        # 已有（原始文件只读）
├── artifacts/
│   ├── chapters.json                           # 已有（kind 缺省为 'lecture'）
│   ├── parsed/<sourceId>.json                  # 已有
│   ├── vlm/<sourceId>-p<N>.json                # 已有
│   ├── manual-pages/<sourceId>-p<N>.json       # [v0.2 新增] 扫描页手动补录唯一真相源
│   ├── exercise-batches/<chId>_b<NN>.json      # [v0.2 新增] 习题批级续跑产物
│   ├── notes/<chId>.json                       # 已有
│   ├── questions/<chId>.json                   # 已有（主构建题库）
│   ├── questions-extra/<chId>.json             # [v0.2 新增] 「再来一组」追加题库（重建不丢失）
│   └── anki-cards.json                         # 已有
├── exports/
│   ├── anki.csv                                # 已有（仅全量默认导出落盘）
│   └── excel.csv                               # [v0.2 新增，显式落盘时分文件保存不互覆]
└── jobs/                                       # 已有
```

### 2.4 关键向后兼容与一致性保障（吸收 P0-1 / P0-2 / P0-3 / P0-5 / P1-6）
1. **章节冻结防错位（P0-1）**：
   - 旧课缺少 `chapterizerVersion`（视为 `1`）时，`ingestCourse` 在 `auto` 模式下不拆分已有讲义章；仅当新建课（`chapterizerVersion: 2`）或用户显式调用 `updateCourseSourceModes(..., { allowRechapterize: true })` 时按新规则拆分习题子章（若结构变动且已有笔记，要求显式确认清理旧派生产物）。
   - `chapterizeCourse` 永远只基于 PDF 原始文本层切章；`manual-pages/` 补录文字在切章**之后**经 `reconcileManualOverrides` 叠加，杜绝补录字数触发 `splitOversized` 导致后续章 ID 整体偏移。
2. **统一文本水合优先级与 `hashModel`（P0-2 / P0-3）**：
   - 抽取唯一共享函数 `hydrateSegmentText(seg, pageMeta, vlmArtifact, manualOverride)`，严格规定优先级：**手动补录 (`manual`) > VLM 识图 (`vlm`) > PDF 文本层 (`text`)**。
   - `JobEngine`（VLM 目标过滤自动跳过已补录页）、`getCourseOverview`、`generateMoreQuestions` 与 `citation-validator` 四处统一调用该函数，彻底消除多模态下 VLM 缓存与手动补录叠加冲突导致的哈希漂移。
   - 新生成的 `ChapterNotesJSON` 写入 `hashModel = providers.llm.modelName`；概览优先用 `notes.hashModel ?? notes.providerModel` 校验，旧版讲义章 `computeChapterInputHash` 负载字段与 v0.1.0 完全一致（`ready` 状态零破坏）。
   - 纯扫描占位章（`providerModel === 'skipped-unreadable-scan'`）不拿占位模型名重算哈希，改为直接检测章内是否已有任意页经 `manual_override` / `vlm_done` 获得可读文字：仍全空则保持 `ready`，一旦有可读文字立即翻为 `pending`。
3. **错题记录内容绑定与补题隔离（P0-5）**：
   - `mastery.jsonl` 记录 `dedupeHash`；读取时先按 `questionId` 匹配，未命中则按 `dedupeHash` 自动重绑到新题 ID，重建章节后错题进度不丢失。
   - 「再来一组」追加题独立存于 `artifacts/questions-extra/<chId>.json`，单章或全课重建绝不覆盖用户手动补出的题目。
4. **内置示例课自动无损刷新（P1-6）**：
   - 新增 `DEMO_SEED_VERSION = 2` 与 `Course.demoSeedVersion`；旧示例课版本 `< 2` 时 `seedDemoCourseIfNeeded` 自动刷新示例产物（保留已有 `mastery.jsonl`），示例 PDF 固定 `contentMode: 'lecture'` 确保 `DEMO_CHAPTER_OUTPUTS` 映射 100% 稳定。
   - `getCourseOverview` / `getCourseAnkiCards` / `exportAnkiCsv` 全程内存派生，GET 请求零磁盘写操作。

---

## 3. 核心引擎与流水线设计（`packages/core`）

### 3.1 习题页 & 答案页自动识别与手动标记（`pipeline/exercise-detector.ts`）
1. **单页信号分析（零 LLM 成本）**：
   - **习题标题**（`+3.0`）：行首 `习题|练习题?|思考题|课后习题|同步练习|自测题|总复习题|复习题|真题|模拟题|Exercises?|Problems?`
   - **独立题号锚点**（每行至多计 1 次，`+1.0`）：`习题\s*\d+[-–—.]\d+`、`例\s*\d+[-–—.]\d+`、`^\s*\d{1,3}\s*[.、．)）](?!\d)`（显式排除 `1.1 小节` 标题及目录虚线 `.... 12`）、`^\s*[（(]\s*\d{1,2}\s*[）)]`、`^\s*[①-⑩]`
   - **选项簇**（`+2.0`）：同页出现 ≥ 3 个 `A./B./C./D.` 选项
   - **解答词**（`+1.2`）：行首 `解：|答：|答案：|参考答案：|解析：|证明：|证：|Solution:|Answer:`
   - **答案页识别（`isAnswerPage`）**：页标题或首行含 `参考答案|习题答案|部分习题答案|答案与提示|Answer Key|Solutions`，且呈现密集短答案条目（题号+简短答案，无完整长题干）。
   - **防误判守卫**：目录页（`目录`/`Contents` 或 ≥ 3 行点状导引线）与参考文献页强制判 `false`；合成 20 页教材 PDF 与内置高数示例 PDF 纳入「零误判回归测试」断言全部为 `lecture`。
2. **连续页平滑与手动覆盖优先级**：
   - 若 `p-1` 与 `p+1` 均为习题页，且 `p` 非空且无新章大标题，自动桥接 `p` 为习题页。
   - 手动优先级：`contentMode === 'lecture'` 全讲义 > `contentMode === 'exercise'`（无区间=全习题；有区间=仅区间习题） > `contentMode === 'auto'`（自动检测 ∪ `exercisePageRanges`）。
3. **切章联动（`chapterer.ts`）**：
   - 仅当 `allowExerciseSplit === true`（新建课 `chapterizerVersion >= 2` 或用户显式 `configure_sources`）时：混合章内若出现连续 ≥ 2 页习题页，自动拆出 `kind: 'exercise'` 兄弟子章（共用 `parentTitle`）；整章 ≥ 70% 为习题页时直接标 `kind: 'exercise'`；无书签全习题 PDF 按每章 10 页自然分章。

### 3.2 习题无损全量拆题批处理与断点续跑（`pipeline/exercise-extractor.ts`）

```mermaid
flowchart LR
    CH["kind='exercise' 章节"] --> SPLIT["按 batchSize=2 页切分 b01..bM\n每批附前页末350字 + 下页首600字"]
    SPLIT --> CHECK{"exercise-batches/<chId>_bXX.json\ninputHash 匹配?"}
    CHECK -- "命中" --> REUSE["跳过 LLM，零重复调用"]
    CHECK -- "未命中" --> T1["Tier1: 2页完整拆题"]
    T1 -- "finish_reason=length\n且含2+页" --> T2["Tier2: 拆单页分别提取"]
    T2 -- "仍截断" --> T3["Tier3: 单页精简解析模式"]
    T1 -- "成功" --> SAVE["短号展开 + 落盘 bXX.json"]
    T2 -- "成功" --> SAVE
    T3 -- "成功" --> SAVE
    T3 -- "失败" --> FAIL["仅记该批 failedUnit\n不丢弃已完成批次"]
    REUSE --> MERGE["精确读取 b01..bM 合并\n按题号归并答案页 + 边界去重"]
    SAVE --> MERGE
```

- **跨页断题归属协议（P1-1）**：
  - 批 `b(k)` 覆盖页 `[pStart..pEnd]`，Prompt 同时附带：
    - `[上页衔接参考]`（`pStart - 1` 末 350 字，仅用于识别哪些内容是从上一批延续过来的以便跳过）
    - `[下页衔接参考]`（`pEnd + 1` 首 600 字，用于补全题干起始于本批但延续到下一页的题目）
  - 严格规则：**只提取题干起始位置落在本批 `[pStart..pEnd]` 内的完整题目**。
  - `computeExerciseBatchInputHash` 纳入 `prevTailHash` 与 `nextHeadHash`，保证输入变化精准触发重跑。
- **答案页合并与模型解答标注（P1-2）**：
  - 批产物 `answerEntries` 收集答案页中的 `{ sourceNumber, answer, refs }`；章节汇总时按归一化题号自动回填对应原题并合并答案页引用 `pdf:pYY`。
  - 原书确实不含答案、由模型自行求解的题目：置 `answerInferred: true`（若模型给出参考解答，清晰标注「模型解答」），原题干依然保留准确 `pdf:pXX` 引用。
- **三级截断降级与单批容错（P1-3）**：
  - Tier 1（2 页全量） -> Tier 2（拆 1 页全量） -> Tier 3（1 页精简解析，保留 100% 原题干、选项与准确答案）。
  - 单批彻底失败仅记录 `failedUnits: [{ unitKey: 'exercise_batch:<chId>:b<NN>', ... }]`，已完成的批次依然合成为部分可用章节并附警告；重试时仅重跑失败批次。
  - 合并时**严格按当前 `b01..bM` 列表与 `batchInputHash` 加载**，不扫目录通配符，杜绝孤儿旧批文件污染。
  - 章节最终 `inputHash = sha256(batchSize + ordered batchInputHashes)`。
- **无损习题专用去重（P0-4）**：
  - 习题章**禁用**整章范围的 3-gram Jaccard 去重（防止 `lim sin x/x` 与 `lim tan x/x` 等同类小题被误删）。
  - 仅执行：① 同章归一化 `sourceNumber` 合并（保留更完整题干并合并答案）；② 精确哈希（`stem + options + answer`）；③ 仅在相邻批次交界页间检查 `containmentRatio >= 0.80`（截断半题被完整题包含时保留完整题）。
  - 习题题 ID 采用内容锚定格式 `${chapterId}_b${pad2}_q${pad2}_${dedupeHash.slice(0, 6)}`。
- **客观习题汇总笔记（零编造）**：
  - 全批完成后零额外 LLM 调用合成 `ChapterNotesJSON`：`chapterKind: 'exercise'`、`full.concepts = []`、`full.derivations = []`、`full.examples = []`，`summary.overview` 客观汇总题量/页码/题型，`full.pitfalls` 汇总各批易错点，`usage` 累加各批真实 Token 与费用。

### 3.3 讲义章节浮动题量与按章「再来一组」
1. **浮动题量（`getRecommendedQuestionRange(charCount)` 置于 `core/shared`）**：
   - `< 8000` 有效字符：`4–6` 题；`>= 8000` 有效字符：`8–10` 题（同时提示长章略精简 concepts/examples 控制在 6144 输出预算内）。
   - `LLMChapterOutputSchema.questions` 截断上限放宽至 `12`，`SYSTEM_PROMPT` 移除写死的 `4-6 题` 改为由 User Prompt 动态声明。
2. **按章「再来一组」（`pipeline/question-generator.ts`）**：
   - 经 `withCourseLock` 持有课程锁并开启 **5 秒心跳**（P1-4），防止 90 秒 LLM 调用期间锁超 30 秒被抢占。
   - 注入已有题干摘要（最多 50 条），使用数学符号保留型 3-gram（`extractMathAware3Grams`）+ 精确哈希过滤（Jaccard `>= 0.72` 或 Containment `>= 0.80` 剔除）。
   - 净新增题独立写入 `artifacts/questions-extra/<chapterId>.json`（ID 为 `${chapterId}_qx_${dedupeHash.slice(0, 8)}`），绝不破坏原 `inputHash` 与 `notesStatus`，章节重建也不会覆盖。

### 3.4 刷题三态持久化（`mastery.jsonl` + 内容重绑）
- 采用 `data/courses/<courseId>/mastery.jsonl`（P2-9）：每次标记追加单行 JSON（`op: 'set' | 'delete' | 'reset_scope'`），多进程 CLI / Web 并发写入不丢更新；行数 `> 400` 或全量清空时自动持锁压缩为最小快照。
- 读取时回放日志得到当前映射，并支持 **ID 优先 + `dedupeHash` 兜底重绑**（P0-5）。
- 共享纯函数 `summarizeMastery` / `filterQuestionsByMastery` 置于 `@course-notes/core/shared`。

### 3.5 闪卡去水提纯与双格式 CSV（`anki-builder.ts` + `utils/csv.ts`）
- **去水提纯**：彻底删除 `keyTakeaways` 与 `examFocus` 凑数摘要卡循环；默认仅派生 `formula` + `pitfall` + `question` + `supplement`；可选 `includeConcepts`（默认 `false`）与 `onlyUnmastered`（默认 `false`，仅导出 `kind==='question'` 且 `status !== 'mastered'`，按 `wrong -> review -> 未标记` 排序）。
- **全掌握空集合友好处理（P3-3）**：当开启 `onlyUnmastered` 且所有题均已掌握（0 张匹配卡）时，返回仅含表头的合法 CSV 与 `cardCount: 0`，不抛 400 错。
- **双格式导出（均位于 `@course-notes/core/shared`）**：
  - `formatAnkiCsv`（默认 `anki-csv`）：无 BOM UTF-8 + Anki 2.1.55+ 指令头 + MathJax + HTML。
  - `formatExcelCsv`（`excel-csv`）：UTF-8 BOM `\uFEFF` + CRLF（绝不加 `sep=,`）+ 中文三列表头 `正面（问题与公式）,背面（答案解析与来源）,标签` + `toPlainCellText` 彻底清 HTML + 公式注入防护（`/^[=@+\t\r]|^-(?![0-9.])/` 加前导 `'`，保留 `-1/2` 等负数值）。
- **导出落盘隔离（P1-7）**：仅在非只读、全量无筛选且 `format==='anki-csv'`（或显式 `writeFile: true`）时落盘，并按格式区分 `exports/anki.csv` 与 `exports/excel.csv`，绝不互相覆盖。

### 3.6 父章折叠聚合与扫描页手动补录
- `groupChaptersByParent(chapters)` 置于 `@course-notes/core/shared`，折叠连续共用同一 `parentTitle` 的子章（`>= 2` 节），同时供阅读器目录、刷题与闪卡范围筛选复用。
- `saveManualPageText(courseId, { sourceId, page, text })`：
  - 经 `withCourseLock` 排他持锁写入（P1-5），拒绝 Demo 课与非法页码/非 PDF 源，清洗 NUL/控制字符、统一 LF、限制 `<= 20,000` 字符。
  - 写入/删除 `artifacts/manual-pages/<sourceId>-p<page>.json`，随即执行幂等 `reconcileManualOverrides(courseId)` 同步更新 `parsed/`、`course.json` 与 `chapters.json`（保留 `Segment.originalText` 供清空还原）。
  - `ingestCourse`（在切章之后）与 `JobEngine.syncCourseState` 均调用 `reconcileManualOverrides`，确保补录永不被覆盖。
- `JobEngine.startBuildJob` 支持 `chapterIds?: string[]` 单章构建，并由 `service.regenerateChapter(courseId, chapterId, opts?)` 封装；`VLM` 阶段自动跳过已 `manual_override` 页；`renderPdfPageToPng` 在 Windows 非 ASCII 路径下自动借道 ASCII 临时文件以兼容 Poppler（P1-10）。

---

## 4. 新增与变更的公开 API 与 CLI 契约

### 4.1 `CourseNotesService` 公开 API（`packages/core`）
- 构造选项扩展：`CourseNotesServiceOptions` 新增 `readOnly?: boolean`（为 `true` 时全部写方法直接抛 `ReadOnlyDemoError` 403 `READONLY_DEMO`）。
- 新增 / 扩展方法：
  - `createCourse(input)`：文件项支持可选 `contentMode`、`exercisePageRanges`。
  - `updateCourseSourceModes(courseId, updates, opts?: { allowRechapterize?: boolean; resetDerivedArtifacts?: boolean })`
  - `startBuildJob(courseId, opts)`：新增 `chapterIds?: string[]`、`exerciseBatchSize?: number`。
  - `regenerateChapter(courseId, chapterId, opts?)`
  - `generateMoreQuestions(courseId, chapterId, opts?: { count?, focus?, useMock?, mockOptions? })`
  - `getCourseQuestions(courseId, filter?: string | { chapterId?: string; parentTitle?: string })`
  - `getCourseMastery(courseId)` / `setQuestionMastery(courseId, input)` / `resetCourseMastery(courseId, scope?)`
  - `getCourseAnkiCards(courseId, opts?: string | AnkiFilterOptions)`
  - `exportAnkiCsv(courseId, opts?: ExportCsvOptions)`（支持 `format: 'anki-csv' | 'excel-csv'`、`parentTitle`、`includeConcepts`、`onlyUnmastered`、`excludeQuestionIds`）
  - `getMissingScanPages(courseId, chapterId?)` / `saveManualPageText(courseId, { sourceId, page, text })`

### 4.2 Web HTTP API 契约（下一阶段 `packages/web` 接入，全部写端点经 core + route 双重 403 守卫）
- `POST /api/courses`：扩展 `contentMode`、`exercisePageRanges`（403 in `READONLY_DEMO`）
- `GET /api/courses/[id]`：`?view=questions` 支持 `parentTitle` 并附带 `mastery` / `summary`；`?view=chapter` 附带 `missingScanPages` / `manualOverrides`
- `POST /api/courses/[id]`：新增 `action: 'configure_sources' | 'regenerate_chapter' | 'generate_more_questions'`（403 in `READONLY_DEMO`）
- `GET / PUT / DELETE /api/courses/[id]/mastery`（写操作 403 in `READONLY_DEMO`，只读前端自动降级 `localStorage`）
- `GET / PUT /api/courses/[id]/pages`（写操作 403 in `READONLY_DEMO`）
- `GET /api/courses/[id]/export`：支持 `format=anki-csv|excel-csv`、`parentTitle`、`includeConcepts`、`onlyUnmastered`、`preview=1`（只读模式下客户端亦可用 `core/shared` 直接生成带本地错题筛选的 CSV Blob 下载，避开 URL 长度限制）

### 4.3 CLI 契约（`packages/cli`，本阶段落地）
- `course-notes build`：新增 `--content-mode <auto|lecture|exercise>`、`--exercise-pages <ranges>`、`--exercise-batch-pages <N>`、`--chapter <chapterId>`
- `course-notes export`：扩展 `--format <anki-csv|excel-csv>`、`--parent <parentTitle>`、`--include-concepts`、`--only-unmastered`
- `course-notes questions`（新增）：`--course <id> --chapter <chId> [--count 5] [--mock] [--json] [--data-dir <dir>]`
- `course-notes mastery`（新增轻量查询/标记）：`--course <id> [--set <qId>:<mastered|review|wrong|clear>] [--reset] [--json] [--data-dir <dir>]`
- `course-notes status`：补充展示习题章标记、错题/已掌握统计、缺失扫描页清单

---

## 5. Web 交互改动点与 Windows 便携包打包约束（下一阶段接入指南）

### 5.1 Web 交互要点
- 导入页与构建页：PDF 习题模式选择（自动/习题/讲义）+ 页码区间输入（实时 `parsePageRanges` 校验）+ 构建前重新预估。
- 阅读器：左侧调用 `groupChaptersByParent` 父章折叠目录；习题章专属概览与直达刷题入口；扫描页缺失页码清单 + 非只读模式「手动补录文字」与「一键重生成本章」。
- 刷题页：父章/子章筛选 + `全部 / 错题与未掌握 (N) / 已掌握` + 全题型三键（选择错题高亮推荐「不会」）+ 单章「再来一组」+ 只读模式 `localStorage` 降级。
- 闪卡页：`含核心概念` / `仅错题/未掌握题卡` 开关 + `导出 Anki CSV` / `导出 Excel CSV` 双按钮 + 1 行清晰提示；只读模式下「仅未掌握」导出在浏览器端直出 Blob。

### 5.2 CI 与 Windows 免安装便携包关键约束（吸收 P1-8 / P1-9 / P1-10 / P2-1~P2-4）
- `.github/workflows/ci.yml`：ubuntu-latest 安装 `poppler-utils`（同时激活 VLM 缓存测试），执行 `pnpm install --frozen-lockfile`、`pnpm build`、`pnpm test`、`pnpm lint`、`pnpm format:check`、`docker build .` + 容器健康冒烟。
- `.github/workflows/release-portable.yml`：
  1. `next.config.ts` 支持 `TRACENOTE_STANDALONE=1` 输出 standalone；新增 `.gitattributes` 锁定 `*.bat text eol=crlf`。
  2. 便携构建 job 使用 `pnpm install --frozen-lockfile --config.node-linker=hoisted`，从源头消除 Windows pnpm 软链、深层路径超 260 字符与 `pdfjs-dist` 双副本问题。
  3. 锁定 Node 22 与 Poppler Windows 版本号及 SHA256；完整保留 Poppler `Library/` 结构（保证 `../share/poppler` CJK 编码相对路径有效）。
  4. 极简 ASCII `启动溯记.bat` 调用内嵌 `runtime\node\node.exe` 启动 `launcher.mjs`（中文提示由 Node 输出防 65001 解析错位），以绝对路径注入 `COURSE_NOTES_DATA_DIR`、`COURSE_NOTES_PDFTOPPM_PATH` 与 `--env-file-if-exists`（解决 Next.js standalone `process.chdir(__dirname)` 找不到根目录 `.env` 的问题）。
  5. 7z 打包前先解压至**含中文与空格的长路径**、在隔离 PATH 下真机冒烟验证 `/api/health`、`hasPdftoppm: true`、导入真实中文 PDF 提取文本与 `pdftoppm` 渲染及 `.env` 加载，再发布 GitHub Release。

---

## 6. 自动化测试清单（本阶段 core + cli 全绿交付）

1. **原有 35 项测试回归**：保持全绿（同步更新示例课卡片数断言 `>= 30` -> `>= 25` 并增补零水卡断言）。
2. **`v02-compat.test.ts`**：纯 v0.1.0 旧课程目录直开、`inputHash` 不变维持 `ready`、旧 `anki-cards.json` 自动去水、示例课 `demoSeedVersion` 无损升级且保留 `mastery.jsonl`、已有 20 页合成教材与示例 PDF 零误判为习题页。
3. **`exercise-mode.test.ts`**：合成 12 页习题集/拼合教材 PDF（含讲义 4 页 + 连续习题 6 页 16 道原题 + 参考答案页 2 页），验证自动识别/手动覆盖优先级、无损拆出 `>10` 道原题（突破 4-6 题上限）、原题号与答案页合并、不编造讲义概念、三级截断降级、**每批独立落盘中断续跑（跨进程账本断言已完成批次调用次数 `= 0`）**。
4. **`more-questions.test.ts`**：讲义短章（4–6 题）vs ≥8000 字长章（8–10 题）浮动题量；`generateMoreQuestions` 追加至 `questions-extra/`、精确哈希与数学感知 3-gram 去重、章节重建不丢失追加题、Demo 课拒绝。
5. **`mastery-anki-excel.test.ts`**：`mastery.jsonl` 持久化与多写入合并、`dedupeHash` 重建重绑、按父章/子章/状态筛选；闪卡零凑数摘要卡、`includeConcepts`、`onlyUnmastered`（含全掌握返回 0 卡表头 CSV）；`excel-csv` UTF-8 BOM `\uFEFF` + 中文三列表头 + 零 HTML + 防公式注入 + `parseExcelCsv` 往返解析；`readOnly` 服务拒绝所有写操作；`@course-notes/core/shared` 传递零 Node 内置依赖。
6. **`scan-manual-override.test.ts`**：缺失扫描页清单、手动补录文本（含清洗与校验）、`reconcileManualOverrides` 清除警告、纯扫描占位章由 `ready` 翻 `pending`、多模态下手动补录优先于 VLM 缓存、`regenerateChapter` 单章重生成并升级引用置信度为 `high`、再次 `ingestCourse` 不覆盖补录且不改变章节 ID。
7. **`packages/cli/tests/cli.test.ts`**：新增 CLI 习题模式构建、双格式（`excel-csv`）与筛选导出、`questions` 补题及 `mastery` 命令测试。
