# 溯记 · TraceNote — 本地订阅 Agent 零 API 桥接操作指南 (`AGENT_SKILL.md`)

> 适用对象：任意拥有本地文件与终端能力的订阅型 Coding Agent（Antigravity / Claude Code / Codex CLI / Cursor / Windsurf / Kimi CLI 等）。  
> 目标：**无需任何外部 OpenAI 兼容 API Key、零 API 费用、100% 合规**，直接用当前 Agent 自身订阅模型完成整本 PDF 讲义 / 习题册 / 配套答案册 / 课堂逐字稿的解析入库、题库构建与 Anki 闪卡导出。

---

## 一、铁律与红线（必读）

1. **零 API Key**：全程不要向用户索要 API Key，不要调用 `course-notes build`（除非显式 `--mock` 测试），不要触碰任何非官方反代或抓包脚本。
2. **禁止直接手改 `./data/` 内部文件**：严禁手写或直接编辑 `data/courses/<id>/course.json`、`artifacts/**`、`mastery.jsonl`、`question-overrides.json`、`courses.jsonl`。所有写入必须经 `bridge import` 与 `bridge finalize` 走核心 Schema 校验、快照比对与课程锁事务回滚落盘。
3. **全程支持断点续跑与付费 API 无缝互通**：每次 `bridge list --json` 自动跳过已通过哈希校验的完成单元；桥接产物采用统一规范哈希（`bridge`），用户日后即使配置真实付费 API Key 续跑也不会重复扣费或覆盖已完成章节；且绝不会覆盖已有 `mastery.jsonl` 刷题进度或用户手改 `question-overrides.json`。
4. **严格防幻觉与三禁一标**：
   - 扫描页 / 习题页 **严禁编造留白答案**；
   - `vlm_page` 严守 **三禁一标**（禁解题、禁推导补全、禁编造空白答案；空白/横线一律标 `____`，插图仅标 `[插图：图名]`）；
   - `exercise_batch` 的每道题都必须显式输出布尔字段 `answerInferred`；在 `extract_only` 模式下遇到原页无答案题，必须置 `"answer": ""`、`"explanation": ""`、`"answerInferred": false`，严禁擅自求解。
   - 对已有 `official`（官方答案册）或 `user_edited`（用户手改）答案的题目，`question_solve` 默认严格拒绝覆盖（仅当用户明确要求重解时方可附加 `--force`）。

---

## 二、标准端到端工作流

> 以下命令在仓库根目录执行。通过 `pnpm cli -- <子命令>` 调用（确保已执行过 `pnpm build`），也可直接执行 `node packages/cli/dist/index.js <子命令>`；建议文件路径尽量使用绝对路径。

### 第 1 步：免费离线入库（`ingest`）

创建新课程（零 API 调用，自动解析 PDF 文本层/书签/扫描页/习题页并切分章节）：

```bash
pnpm cli -- ingest \
  --title "高等数学上册" \
  --pdf "/abs/path/lecture.pdf" \
  --transcript "/abs/path/class.srt" \
  --content-mode auto \
  --json
```

常用变体：
- 纯习题册：`--content-mode exercise` 或指定页码区间 `--exercise-pages "12-24,30-35"`，并可用 `--exercise-batch-pages <1-4>` 持久化该课程的习题批大小（默认 `2`，后续所有 `bridge` 命令会自动继承，无需每次重传）
- 往已有课程追加配套答案册（零重跑旧章节）：
  ```bash
  pnpm cli -- ingest --course <courseId> --pdf "/abs/path/answer-key.pdf" --content-mode answer_key --json
  ```

记录输出中的 `courseId` 以及 `bridgeTasks.summary`。

### 第 2 步：拉取待办任务队列（`bridge list`）

```bash
pnpm cli -- bridge list --course <courseId> --json
```

队列已按推荐依赖顺序排好：**`vlm_page`（优先） → `lecture_chapter` / `exercise_batch` → `question_solve`（如有未解答或待补图题）**。

- **超长章 / 密集习题页自动分片**：当某讲义章或习题批次超出安全上下文预算时，`bridge list` 会自动拆出形如 `lecture_chapter:ch_01:p1/2`、`exercise_batch:ch_02:b1:p1/2` 的子分片任务；按相同流程逐片导出并导入，导入最后一片时系统会自动无损合并整章/整批产物，无需人工裁剪。

常用筛选参数：
- `--kind vlm_page` / `--kind lecture_chapter` / `--kind exercise_batch` / `--kind question_solve`
- `--chapter ch_01`（可重复传多个）
- `--solve-mode extract_only|solve_all`（默认 `auto`：有 `answer_key` 来源时自动 `extract_only`，否则 `solve_all`）
- `--mode solve|diagram_only`（筛查待求解题或待补解析图题；`diagram_only` 模式下返回的 `taskId` 会自动携带 `:diagram_only` 后缀）
- `--exercise-batch-pages <1-4>`（仅在显式覆盖课程默认批大小时使用）
- `--include-completed`（查看全部已完成与待办任务）

> **扫描版习题册提示**：若课程含扫描页，先完成全部 `vlm_page` 任务，然后可先执行一次 `bridge finalize --course <courseId> --json` 触发「OCR 后二次习题页探测」，系统会自动将扫描习题章切换为 `exercise_batch` 无损拆题模式（且严格保护已有笔记章不被改写），再重新 `bridge list --json`。

### 第 3 步：导出单任务提示词与页面 PNG（`bridge export`）

```bash
pnpm cli -- bridge export \
  --course <courseId> \
  --task <taskId> \
  --render-png \
  --out "/abs/path/tmp/task.json" \
  --json
```

返回 JSON 核心字段：
- `snapshotHash`：**输入快照指纹（重要）**，导入时建议通过 `--snapshot <snapshotHash>` 原样回传，防止导出后源页/OCR 变化导致把过期结果贴上新哈希
- `systemPrompt` / `userPrompt` / `combinedPrompt`：完整任务指令与输入原文（直接阅读即可）
- `allowedRefs`：本章/本批允许引用的短号白名单（如 `["P1", "P2", "T001"]`），**严禁编造或省略引用编号**
- `expectedFormatHint`：该任务对应的严格 JSON 结构示例
- `splitPlan`：若该任务处于自动分片或超预算提示状态，给出分片明细（`partIndex / totalParts` 及后续分片 `taskId`）
- `imagePaths`：当开启 `--render-png` 且本机已安装 `pdftoppm` 时，输出已渲染好的 PDF 页面 PNG 绝对路径，多模态 Agent 可直接 `read_file` 看图；若本机无 `pdftoppm`，不会崩溃，会在 `warnings` 中给出安装提示（此时纯文本页仍可正常处理）
- 安全路径保护：`--out` 默认拒绝静默覆盖已存在文件（需覆写时显式加 `--force`），且 `--out` / `--out-dir` 均禁止指向 `data/` 内部核心文件（仅允许 `data/courses/<id>/artifacts/bridge-renders/` 或 `data/` 之外的临时目录）。
- 单题补画解析图时，可传 `--mode diagram_only` 或直接使用带后缀的任务 ID `question_solve:<questionId>:diagram_only`。

### 第 4 步：使用当前订阅模型生成结果并原子导入（`bridge import`）

将当前订阅模型产出的 JSON（或 `vlm_page` 纯文本/JSON）写入临时文件，再通过 `--file`（或 stdin `--file -`）导入，并携带上一步导出的 `--snapshot <snapshotHash>`：

```bash
pnpm cli -- bridge import \
  --course <courseId> \
  --task <taskId> \
  --file "/abs/path/tmp/result.json" \
  --snapshot <snapshotHash> \
  --provider "agent-subscription" \
  --json
```

单题补画解析图务必显式锁定模式（二选一，推荐在 `taskId` 中带 `:diagram_only`）：

```bash
pnpm cli -- bridge import \
  --course <courseId> \
  --task question_solve:<questionId>:diagram_only \
  --file "/abs/path/tmp/diagram.json" \
  --snapshot <snapshotHash> \
  --json
```

或通过管道从标准输入导入（避免大文本命令行参数超长）：

```bash
cat /abs/path/tmp/result.json | pnpm cli -- bridge import --course <courseId> --task <taskId> --snapshot <snapshotHash> --file - --json
```

**自纠重试规范（重要）**：
- `bridge import` 内置 `<think>` 剥离、多候选块按任务 Schema 精准选择、全量 LaTeX 命令反斜杠修复、JSON 截断字段定位与严格契约校验；
- 若返回退出码非 0 且提示字段路径错误（例如 `- questions[2].options：选择题至少需要 2 个选项`、`- summary.keyTakeaways[0].refs[0]："P999" 不在允许引用列表中` 或 `- questions[1].explanation：JSON 在该字段处被截断`），**严格按报错字段路径修正或精简 JSON 后重试 1 次**即可成功落盘；
- 对于 `exercise_batch:<chId>:b<N>` 与自动分片 `:p<k>/<N>`，每导入一片即事务落盘；当全部批次/分片集齐时，系统自动无损合并并调用 `assembleExerciseChapter` 生成整章笔记与全量题库；写入任意一步失败自动回滚不留半残状态。

### 第 5 步：并行子 Agent 分片策略（处理大书推荐）

当整本书有数十页或数十章时，可按以下安全模式并行加速：
1. 先串行或并行完成全部 `vlm_page` 任务的**识图与临时结果文件生成**，再顺序调用 `bridge import` 入库（因为每个课程有互斥文件锁 `withCourseLock`，并发直接 `import` 同一课程可能触发 `409 COURSE_LOCKED` 锁冲突；若遇锁冲突等待 1–2 秒重试即可）。
2. 完成 `vlm_page` 后执行一次 `bridge finalize`，再把剩余 `lecture_chapter` / `exercise_batch` 列表按章节分片派发给多个子 Agent：
   - 每个子 Agent 独立执行 `bridge export`（只读 + 写独立临时文件）并用模型生成各自的结果 JSON 文件；
   - 主 Agent 按顺序对所有结果 JSON 文件逐一执行 `bridge import --file ...`。

### 第 6 步：课程收尾与验收（`bridge finalize` & `status` / `export`）

全部待办导入完成后执行收尾：

```bash
pnpm cli -- bridge finalize --course <courseId> --json
```

`bridge finalize` 会自动完成：
1. 扫描页 OCR 后置习题重分类（严格保护已有笔记章节不误删）；
2. 若课程含 `answer_key` 配套答案册，触发零 LLM 确定性离线回填（升级 `pending`/`inferred` 题目为 `official`，绝不覆盖用户手改 `user_edited` 与 `mastery.jsonl`）；
3. 重建 `anki-cards.json`、`exports/anki.csv`、课程统计与 `courses.jsonl` 索引。

最后确认课程状态为 `ready` 并按需导出闪卡：

```bash
pnpm cli -- status <courseId> --json
pnpm cli -- export --course <courseId> --format anki-csv --out "/abs/path/anki.csv"
```

---

## 三、4 类任务的 JSON 字段约束与格式规范

### 通用公式与排版规范

- 正文采用 **纯文本 + 标准 LaTeX（行内 `$...$`、独立块 `$$...$$`）+ `\n` 换行**；
- 在 JSON 字符串内部，LaTeX 反斜杠**必须双写**（例如 `"$\\frac{dy}{dx} = 2x$"`、`"\\begin{aligned}...\\end{aligned}"`）；
- **严禁输出 ASCII 字符画**；仅当示意图明显比纯文字更易懂时输出可选 `diagram`：
  - `diagram: { "kind": "svg" | "mermaid", "code": "...", "caption": "可选中文图题" }`
  - `svg` 必须带 `viewBox` 且为安全纯几何标签，严禁 `<script>` / `<foreignObject>` / `on*` 事件 / 外部 URL；
  - `mermaid` 使用标准 `flowchart TD/LR`、`stateDiagram-v2`、`sequenceDiagram` 等。

---

### 1. `vlm_page:<sourceId>:<page>`（扫描页 / 公式密集页 OCR 转录）

- **输出格式**：推荐 JSON `{"text": "..."}`（也兼容直接输出纯文本），落盘至 `artifacts/vlm/<sourceId>-p<page>.json`，与 API VLM 缓存 100% 互通。
- **必填字段**：
  - `text`（非空字符串，≤ 100,000 字符）
- **铁律（三禁一标）**：
  1. 严禁解答原页题目；
  2. 严禁推导或补全原页未写出的步骤；
  3. 严禁编造或补写空白答案；
  4. 留白/答题区/空白横线一律输出 `____`；插图仅标注 `[插图：图名]`。

```json
{
  "text": "习题 1-1 求函数 $f(x)=x^2$ 的导数：____\n[插图：图 1-1 抛物线切线示意图]"
}
```

---

### 2. `lecture_chapter:<chapterId>`（讲义章三层笔记 + 练习题）

- **顶层必填结构**：
  - `summary`: `{ overview: string(非空), keyTakeaways: [{ text, refs }](≤6), examFocus: [{ text, refs }](≤4) }`
  - `formulas`: `[{ name, latex, variables, conditions?, refs }](≤8)`
  - `full`: `{ concepts: [{ title, explanation, diagram?, refs }](≤6), derivations: [{ title, steps: string[](≥1), diagram?, refs }](≤3), examples: [{ title, problem, solution, refs }](≤3), pitfalls: [{ text, refs }](≤5) }`
  - `supplements`: `[{ title, content, refs }](≤4)`（仅在混合模态且有已对齐逐字稿的讲义外补充时输出，且 `refs` 只能引 `T*`/`§*`；否则必须返回 `[]`）
  - `questions`: `[{ type, difficulty, stem, options?, answer, explanation, diagram?, refs }]`
- **严格契约与枚举约束**：
  - 不可提交空壳结果：可读章节必须包含 `full` 与 `questions` 字段且实质内容不可全空；超出字段上限（如 `formulas > 8`、`concepts > 6`）会在 `warnings` 中明确列出丢弃条目数；
  - `type`：仅限 `"choice" | "fill_blank" | "short_answer" | "calculation"`
  - `difficulty`：仅限 `"easy" | "medium" | "hard"`
  - `type === "choice"` 时，`options` **必须为长度 ≥ 2 的字符串数组**；讲义生成题默认标记为 `inferred`（AI 巩固题）
  - 所有 `refs` 必须非空且严格取自导出结果 `allowedRefs`（如 `["P1"]`、`["T002"]`、`["§3"]`），`supplements[].refs` 仅允许已对齐逐字稿短号；
  - 可选 `diagram` 若提供非空对象，必须通过 SVG 安全白名单或 Mermaid 语法检查，否则报错定位到 `*.diagram.code`（不需要配图时请直接省略或置 `null`）。

---

### 3. `exercise_batch:<chapterId>:b<batchIndex>`（习题章分批无损拆题，大页自动拆 `:p<k>/<N>`）

- **顶层必填字段**：
  - `questions`: 原题数组（无题量上限，保留原题号 `sourceNumber`，仅提取题干起始落在本批页码范围内的题目；`choice` 题必须含 ≥ 2 个 `options`；每道题必须显式提供布尔字段 `answerInferred` 与有效 `refs`）
  - `answerEntries`: `[{ sourceNumber, answer, refs }]`（集中参考答案页时提取）
  - `questionTypes`: `string[]`（本批高频题型标签）
  - `pitfalls`: `[{ text, refs }]`
  - `formulas`: `[{ name, latex, variables, conditions?, refs }]`
  - 可读且非空白的批次不得同时将 `questions` 与 `answerEntries` 留空。
- **双模式差异**：
  - `solve_all`（默认无答案册）：原书有答案时 `answerInferred: false`；原书无答案时完整求解并置 `answerInferred: true`，`answer` 与 `explanation` 均不能为空。
  - `extract_only`（有配套答案册或显式指定 `--solve-mode extract_only`）：原页印有答案才原样摘录并置 `answerInferred: false`；**原页未印答案时严禁求解或猜答，必须置 `"answer": ""`、`"explanation": ""`、`"answerInferred": false`**！

---

### 4. `question_solve:<questionId>` / `question_solve:<questionId>:diagram_only`（单题求解 / 单题补图）

- **求解模式（`--mode solve`，默认）**：
  - 必填：`answer`（非空字符串）、`explanation`（非空字符串）
  - 可选：`diagram`（`{ kind: "svg" | "mermaid", code, caption? }`，须通过 SVG/Mermaid 严格校验）
  - 写入 `question-overrides.json`，标记 `answerStatus: "inferred"`，不破坏已有 `userNote` 与配图；
  - **官方/手改答案保护**：若该题当前已是 `official` 或 `user_edited`，`solve` 模式默认拒绝覆盖（防止误覆盖权威答案），仅当显式附加 `--force` 时才允许覆写；且若载荷仅含 `diagram` 不含 `answer/explanation`，会自动提示改用 `--mode diagram_only` 或 `question_solve:<questionId>:diagram_only`。
- **补图模式（`--mode diagram_only` 或任务 ID `question_solve:<questionId>:diagram_only`）**：
  - 仅输出：`{ "diagram": { "kind": "svg" | "mermaid", "code": "...", "caption": "简短中文图题" } }`
  - **严格只追加/更新示意图，绝不改动既有官方答案、手改答案或解析文字**。

```json
{
  "diagram": {
    "kind": "mermaid",
    "code": "flowchart LR\n  A[特征方程] --> B[求根判定稳定性]",
    "caption": "线性系统稳定性判定流程"
  }
}
```
