# 课程笔记工厂（course-notes）架构与产品决策记录（DECISIONS.md）

本文档记录项目在架构设计、审查修订与实施过程中拍板的关键决策与取舍依据。

---

## D-01：Zod 作为唯一类型真相，双出口隔离浏览器与 Node 代码
- **决策**：所有领域模型与 LLM 协议模型在 `packages/core/src/types/schemas.ts` 用 Zod 定义并通过 `z.infer` 推导 TypeScript 类型；`packages/core` 通过 `package.json` 的 `exports` 提供两个入口：
  - `@course-notes/core`：完整 Node 端 `CourseNotesService`、存储、解析与任务引擎。
  - `@course-notes/core/shared`：纯浏览器安全的类型、Zod Schema、引用徽章解析/格式化、Anki CSV 解析器和文案常量（零 Node 内置依赖）。
- **原因**：消除 `models.ts` 与 `schemas.ts` ~350 行重复定义与漂移风险；防止下一阶段 Next.js 客户端组件导入类型/工具时误将 `fs`、`child_process` 打入浏览器 bundle，同时坚守「web 层零业务逻辑」原则。

## D-02：短号引用协议 + Core 确定性计算置信度与「推断」标记
- **决策**：LLM 仅输出短号数组 `refs: ["P3", "T012", "§8"]`，由 `packages/core` 的 `citation-validator` 确定性映射为完整 `Citation` 对象（含 `sourceId`, `segmentId`, `page`, `startSec`, `quote`）并校验边界；越界或不存在的短号一律剔除。`inferred` 与 `confidence` 不采信模型自报，完全由 core 根据有效引用数、页面类型（纯文本模式下公式密集页/扫描页强制降为 `low`）计算。
- **原因**：杜绝模型编造 `segmentId`/页码，并将每章输出引用 Token 开销压减 70%+，确保单次 JSON 输出稳定落在 DeepSeek 等模型的 8K 输出上限内。

## D-03：单次 LLM 调用同时产出三层笔记与本章题库（受控长度 + LaTeX 反斜杠修复）
- **决策**：每章严格仅发起 1 次 LLM 调用，输出完整三层 `ChapterNotesJSON`（`summary` / `formulas` / `full` / `supplements`）及本章 `4–6` 道练习题；若遭遇 `finishReason === 'length'` 则视为失败重试，不做残缺续写拼接。解析前内置状态机式 JSON LaTeX 反斜杠修复器（准确处理 `\frac`、`\theta`、`\beta`、`\nabla`、`\right`、`\alpha` 等未双写反斜杠而不破坏真实 `\n` 换行与 `\\`）。
- **单次定义**：1 次成功响应即产出全量结构化 JSON；网络错误或格式异常允许最多 1 次重试，且重试次数与实际 Token 消耗计入任务日志与 `usage`。
- **原因**：调用次数与续跑单元减半、省费用，同时确保笔记与题目共享完全一致的原文上下文与短号表。

## D-04：免费 `ingest` 与收费 `build` 分离，全文档稳定切章 + `inputHash` 产物即真相
- **决策**：
  1. 导入后先执行纯本地、零 API 消耗的 `ingest`（解析 PDF 文本/算子/书签与逐字稿、扫描/公式页检测、全文档稳定切章、混合模态对齐、费用预估）。
  2. 切章按生成单元 Token 上限（默认 24,000 字符）自动拆分过长章节（优先沿用二级书签，次按页边界），并记录 `parentTitle` 与 `level`；扫描页按物理页位置归入章节，VLM 完成后不重切章。
  3. 试跑模式（`--trial` / 第 1 章或前 N 页覆盖章节）选取全文档切章结果的章节子集执行；后续升级「全课」时，按磁盘产物内嵌的 `inputHash = sha256(章原文 + 对齐片段 + promptVersion + model + schemaVersion)` 自动跳过已完成的 VLM 与章节生成单元，零重复调用。
  4. 任务续跑以「磁盘原子落盘产物 + `inputHash`」为唯一真相，`courses.jsonl` / `jobs.jsonl` 定位为可从目录重建的快速索引。
- **原因**：消除「试跑切章边界与全课不同导致错误复用」和「job.json 与产物文件双写崩溃漂移」两大隐患。

## D-05：跨容器/Windows 可靠崩溃恢复（`bootId` + 心跳 + 排他锁 + 跨进程取消文件）
- **决策**：
  - 不使用 `PID` 判定进程存活（Docker 容器重启后 PID 恒为 1，Windows 亦可能复用 PID）；改为每次进程启动生成随机 `bootId` + 定期心跳（默认 30s 超时）判定任务异常中断。
  - 课程目录通过 `fs.open('.lock', 'wx')` 加排他锁防止 CLI 与 Web 并发写同一门课。
  - 跨进程取消通过写入 `jobs/<jobId>.cancel` 信号文件实现，进程内同时触发 `AbortController`。
  - 原子文件替换（`tmp -> rename`）在 Windows 下内置 `EPERM` / `EBUSY` 指数退避重试（5 次，20–200ms），避免杀软或读句柄引发偶发崩溃。

## D-06：纯文本模式（无 VLM）对扫描页与公式密集页的分级降级
- **决策**：PDF 每页基于文本字符数、图像算子数、数学符号/乱码比例分为 `text` / `formula_dense` / `scanned` 三类：
  - 未配置 VLM 时，`scanned` 页不崩溃，输出固定警告 `「该页为扫描页，配置视觉模型（VLM）后可解析」` 并在课程/章节/CLI/Web 显式提示；
  - `formula_dense` 页保留本地文本层继续生成，但引用落在公式密集页的公式与要点置信度自动降为 `low`（前端标黄），同时提示 `「该页公式/图表密集，当前仅使用文本层解析，配置视觉模型（VLM）可提升准确度」`。

## D-07：零原生依赖的中文跨模态对齐与口头补充新颖度防抄袭
- **决策**：
  - 不引入 `nodejieba`（C++ 原生模块）；使用「中文 2–4 字 n-gram + 英文词 + LaTeX 宏词 + 停用词过滤」提取关键词并计算跨章 IDF 权重。
  - 采用单调动态规划（支持跳窗/空配）将逐字稿时间窗对齐至 PDF 章节，硬门槛为 `(命中章节标题 || 命中核心关键词 ≥ 2) && 综合分 ≥ 0.22`，未达标一律丢弃且 `alignment = null`。
  - 针对 LLM 产出的 `supplements`（老师口头补充），除验证其引用必须属于本章已对齐的逐字稿 `segmentIds` 外，还强制执行对本章 PDF 原文的字符 3-gram 覆盖率检查（覆盖率 ≥ 0.55 视为复述讲义而非口头补充，直接丢弃）。

## D-08：Provider 收敛为 `openai-compat` + `mock`
- **决策**：DeepSeek、通义千问 Qwen-VL（DashScope `compatible-mode/v1`）、Gemini（`/v1beta/openai/`）与 OpenAI 均原生提供兼容 OpenAI Chat Completions 协议的端点（含 Vision `image_url` 与 `response_format: json_object`），因此只实现一个强健的 `OpenAICompatProvider` + 离线确定性 `MockProvider`（含跨进程文件调用账本），内置各主流服务预设配置，减少冗余代码与测试面。

## D-09：Anki 卡片确定性派生 + Anki 2.1.55+ 三列 RFC 4180 CSV
- **决策**：Anki 卡片由已校验的三层笔记（公式、概念、易错点、口头补充）与去重题库确定性派生，零额外 LLM 成本且引用 100% 一致。导出采用无 BOM UTF-8、Anki 2.1.55+ 原生头（`#separator:Comma`, `#html:true`, `#tags column:3`, `#notetype:Basic`, `#deck:<课程名>`）+ 3 列 `Front,Back,Tags`（引用徽章内嵌于 `Back` HTML，正文 HTML 转义，换行转 `<br>`，LaTeX 统一转为 MathJax `\(...\)` / `\[...\]`），保证开箱直接导入 Anki Desktop 默认 Basic 模板，并由独立 RFC 4180 解析器验证往返无损。

## D-10：多来源命名、物理页码、正文格式与定价币种约定
- **决策**：
  - 页码统一采用 **1-based 物理页序号**（不依赖不稳定印刷页码 labels）。
  - 单 PDF 显示 `pdf:p37`，多 PDF 显示 `<来源短名>·p37`；时间格式 `< 1h` 用 `MM:SS`，`≥ 1h` 用 `H:MM:SS`；多 PDF 时第 1 份为主骨架，后续 PDF 按 `source.order` 顺序切章追加。
  - 文本字段统一约定为「纯文本 + `$…$` / `$$…$$` + `\n` 换行」，避免 Web 层引入额外 Markdown 解析歧义。
  - 费用预估统一按所配置 Provider 的 `pricing.currency`（`CNY` 或 `USD`）与定价假设输出，不硬编码浮动汇率。

## D-11：内置示例课策略与源码行数统计口径
- **决策**：
  - 内置示例课（《高等数学核心专题：微分中值定理与泰勒展开》，`crs_demo_calculus`，只读不可重复触发构建）的 PDF 由纯 TS PDF 生成器确定性构建（含目录书签、中英公式文本与 1 页真实光栅扫描页），笔记/题库/卡片使用手写高质量预生成结构化数据，并由自动化单元测试断言所有非推断引用 100% 能在生成的 PDF 与逐字稿中反查命中。
  - **源码行数统计口径**（由 `scripts/count-loc.mjs` 强制度量）：计入 `packages/*/src/**/*.{ts,tsx,css}`、`packages/*/tests/**/*.ts`、`scripts/*.{mjs,ts}`、`一键启动.bat`、`Dockerfile`、`docker-compose.yml`；排除 `node_modules`、`dist`、`.next`、锁文件、`fixtures`、`demo-data.ts`（手写示例课程内容数据）、`docs/`、运行产物 `data/`。~~总硬上限 7,000 行。~~（已由下方 **D-12** 废止）

## D-12：废止 7,000 行硬上限，恢复标准 Prettier 格式与全量透明统计（v0.1.1 修订）
- **决策**：废止 D-11 中的「7,000 行硬上限」；全仓恢复标准 `.prettierrc`（`printWidth: 100`）并通过 `pnpm format:check` 强制门禁；`scripts/count-loc.mjs` 不再做任何隐藏排除，分项透明打印生产源码、内置示例静态数据与测试/夹具的真实 LOC / SLOC。
- **原因**：在完成 C1–L3 终审修复、全套回归测试与 TraceNote Web UI 重构后，强守 7,000 行人为红线只会导致删注释、挤压单行等损害可维护性的反模式；保持可读性与测试完备度远优于凑行数指标。
