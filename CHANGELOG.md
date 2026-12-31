# 更新日志 · Changelog

本文件记录 **溯记 · TraceNote** 每个发布版本的核心新增功能与体验修复；GitHub Releases 发版流程会自动截取对应版本的更新说明并展示在发布页顶部。

## v0.7.2

### 体验精修与门面刷新：预估扣除已缓存 VLM 页 · 一键保留识图重切章 · 阅读器可拖拽分隔线 · 全套高清截图与演示动图焕新
- **预估卡片真实扣除已缓存 VLM 页（Core + `EstimateCard`）**：
  - `CostEstimateSchema` 新增向后兼容可选字段 `cachedVlmPages`，`EstimateOptions` 新增可选 `cachedVlmPageKeys?: Set<string>`（键格式 `${sourceId}:${page}`）；
  - `estimateCourseCost` 在计算 `vlmPagesToProcess`、`trialScope.vlmPages`、视觉识图费用与纯文本未识图提醒时精准扣除命中缓存的页面（未传 `cachedVlmPageKeys` 时完全保持原有行为）；
  - `CourseNotesService` 在 `estimateCourse`、`ingestCourse`、`appendSources`、`reconcileManualOverrides` 与 `getCourseOverview` 中统一复用 `isVlmPageArtifactValid`（结合当前生效 VLM 模型与 PPTX 幻灯片图片指纹）实时统计有效缓存页并注入预估；
  - `EstimateCard` 当 `cachedVlmPages > 0` 时展示绿色徽标与提示条 **`已缓存 X 页 · 需新扫 Y 页`**（当 `vlmPagesToProcess === 0` 时明确提示「全部识图页已命中缓存，本次零视觉费用」），消除重跑时误报“需重扫几百页”的焦虑。
- **构建页新增一键「重切章并重建（保留识图）」**：
  - Core 新增 `CourseNotesService.rechapterizeCourseKeepingVlm(courseId)`（在 `withCourseLock(courseId, 'rechapterize')` 内执行，严守只读与示例课保护）：调用 `clearDerivedCourseArtifacts` 仅清空 `notes/`、`questions/`、`exercise-batches/`、`anki-cards.json`，**100% 保留 `artifacts/vlm/`、`manual-pages/`、`mastery.jsonl`、`question-overrides.json`、`question-images/`、`study-activity.jsonl` 与 `slide-media/`**；升级 `chapterizerVersion` 并按最新规则（含 v0.6.2 跳过封面/目录/参考文献与 v0.7.x PPTX 规则）重新切章，同步刷新缓存感知预估并返回 `{ course, chapters, estimate, preservedVlmPages }`；
  - `POST /api/courses/[id]` 新增 `action: 'rechapterize_keep_vlm'`（自动受 `guardMutationRequest` 保护，覆盖 `403 READONLY_DEMO` 与同源 CSRF）；
  - 「构建」Tab 操作区新增克制二级按钮 **`重切章并重建（保留识图）`**（仅非只读、非示例课且无构建运行中可见），带二次确认与完成后提示直接点击「全课构建」。
- **三栏阅读器 PDF/PPTX ↔ 笔记 可拖拽调宽分隔线（`CourseWorkspace` & `globals.css`）**：
  - 在 `.source-pane` 与 `.notes-pane` 之间新增 6px 极简可拖拽分隔条（`col-resize`，悬停亮起极淡松烟青细线，支持键盘微调与双击恢复默认宽度）；
  - 通过 CSS 变量 `--reader-source-pct` 动态控制中间栏占比（默认 `42.5%`，严格夹紧在 `28% ~ 65%`，并存入 `localStorage` 键 `tracenote:reader-split:v1` 自动记忆），配合 CSS `clamp(...)` 防止任何拖拽导致右侧笔记栏挤压或横向溢出；
  - `@media (max-width: 1024px)` 窄屏与 `@media print` 打印模式下自动隐藏分隔条并保持原有单列/白底排版。
- **门面刷新与测试/发版说明**：
  - 升级 `scripts/capture-readme-media.mjs`（严格运行于 `os.tmpdir()` 无 Key 隔离临时目录 + 合成演示数据，绝不触碰 `./data`），全量重拍 `docs/screenshots/` 1280×800 高清截图与 `demo-walkthrough.gif`（0.77 MB），完整展示 12 周热力图、阅读器拖拽分隔线、专注单题与错因标签、零 API 桥接、已缓存识图预估、重切章按钮与多模型配置方案；
  - 零新增生产依赖，`pnpm-lock.yaml` 零变动；新增 Core / Web API / Playwright E2E 回归测试，全部版本号同步至 `0.7.2`。

## v0.7.1

### 发版后双重复核补丁：无位图 VLM/Bridge 死锁清零 · 真实 ZIP CRC 局部隔离 · VLM 水合哈希强校验 · 媒体目录事务交换 · 多源引用前缀消歧
- **无位图 PPTX 页不再制造必败 VLM 任务或 Bridge 死锁依赖（P1-1）**：
  - `pptx-parser.ts` 明确区分「原生 OMML 数学已完整提取且无未提取视觉对象」（`ocrStatus: 'not_needed'`，不附位图提取警告，`pageKind` 可保留 `formula_dense` 供展示/置信度参考）与「确有不可提取的 SVG/矢量/不支持格式/超限插图且 0 位图」（保留明确页面警告引导阅读器人工核对/手动补录，`ocrStatus: 'skipped_no_vlm'`，不预置位图 VLM 失败）；`SlidePane` 同步显示该页面警告并提供「手动补录本页」入口；
  - `JobEngine` 对 `source.kind === 'pptx'` 仅当 `slideImageIds.length > 0` 才纳入位图 VLM 队列，无位图页不再触发确定性本地失败污染 `job.failedUnits` 导致整场构建 `failed` 或课程降级 `partial`；
  - `listBridgeTasks` 不再为 0 位图 PPTX 页生成无法导入 `vlm_done` 的 `pending vlm_page` 任务，也不再写入 `vlmPendingByPageKey` 或下游章节/习题批 `dependsOn`，消除永远无法完成的死锁依赖。
- **XML 炸弹上限与真实 ZIP 损坏分流隔离（P1-2）**：
  - 新增并导出 `PptxXmlLimitError`（继承 `ValidationError`，兼容既有 `instanceof ValidationError` 调用方），仅在 `parseXmlTree` 节点数/属性数/嵌套深度超限时抛出；单 XML 条目超过 `PPTX_MAX_XML_ENTRY_BYTES`（2 MiB）显式校验并抛 `PptxXmlLimitError` 硬拒绝，嵌套深度超限改为显式抛错而非静默截断；
  - slide XML / slide `.rels` / notes 三处局部 `catch` 仅重抛 `PptxXmlLimitError`，移除 `err.message.includes('XML')` 字符串嗅探；真实 ZIP CRC32 校验失败、解压失败等 `ValidationError` 一律本地降级：slide XML 损坏补空占位页（保持 1..N 页码连续）并写页面警告；slide `.rels` 损坏保留正文、跳过该页备注与内嵌图并写入「幻灯片关系文件损坏，已跳过备注与内嵌图片提取」；notes 损坏保留正文与图片、清空备注并写警告。
- **全入口 VLM 水合统一 `isVlmPageArtifactValid` 校验（P1-3）**：
  - `service.ts`（`loadHydratedCourseSegments`、`getSourceSegments`、`loadCitedTutorPageContexts`）与 `job-engine.ts` 水合回退分支统一在循环外解析一次 `targetModel = resolveEffectiveVlm(config)?.model ?? null`，对每个候选 VLM 产物执行含 `slideImageIds` 指纹的 `isVlmPageArtifactValid` 校验；
  - 仅校验通过的产物参与 `hydrateSegmentText` 与 `verifiedPages` 统计（Bridge 缓存兼容分支保留），失效 `inputHash` 的旧缓存不再混入 SlidePane `vlmOcrText`、不再喂给 LLM/追加出题/辅导上下文，也不会让章节 `notesStatus` 误判为 `ready`（与 Bridge `listBridgeTasks` / 缓存命中判定完全同口径）。
- **slide-media 目录双 rename 事务交换（P2-1）**：`replaceDirAtomically` 不再先删目标目录，改为「旧目录先 rename 至同级 `.bak-<pid>-<nonce>` 备份 → 暂存目录 rename 就位（带 `EPERM`/`EBUSY`/`EACCES` 退避重试）→ 就位后才清理备份」；第二步任何失败立即把备份 rename 回 `targetDir` 完整恢复旧图再抛错，消除新旧图同时丢失的窗口与失败态。
- **多源引用短标签统一消歧可逆（P2-2）**：`citation-format.ts` 新增导出 `buildUniqueShortSourceLabels`，多源碰撞时优先用文件名自然后缀扩展（如 `第01章复习资料A` / `第01章复习资料B`）保留可区分信息，完全同名时追加 `(2)`/`(3)`；`formatCitationLabel` 新增向后兼容的可选第 3 参数 `{ preShortened?: boolean }` 避免二次截断；`citation-validator.ts` 与答案册多源 `makeAnswerKeyCitation` 共用该去重映射，保证 `ppt:<前缀>·pN` 在笔记、题库、公式手账、Anki/Excel 导出中唯一可区分且经 `parseCitationLabel` 精确还原。
- **兼容与依赖说明**：零新增生产依赖，`pnpm-lock.yaml` 零变动；全部版本号（根/core/web/cli `package.json`、`APP_VERSION`、便携包工作流与构建脚本、CLI 版本断言与 E2E 版本断言）同步至 `0.7.1`。

## v0.7.0

### 核心能力升级：原生 `.pptx` 课件引擎 · 丝滑阅读翻页 · 示例课管理与置顶归档 · 多套模型方案 · 专注单题快刷与错因标签
- **零新增生产依赖的原生纯 JS `.pptx` 课件引擎与幻灯片阅读器（`pptx-parser.ts` / `SlidePane.tsx`）**：
  - 直接复用加固版 `zip-archive.ts`（防 Zip Slip / Zip Bomb / 符号链接），不引入 LibreOffice、Python 或任何新 npm 运行时包，Windows 便携版开箱即用；
  - 严格按 `ppt/presentation.xml` 的 `<p:sldIdLst>` 真实演示顺序（支持任意 OOXML 命名空间前缀与 `%20`/中文 percent-encoding 路径）与 `<p14:sectionLst>` 分节大纲解析每页幻灯片，保障 `1..N` 页码连续不偏移；
  - 完整提取标题、缩进与编号列表（遵守 `<a:buNone/>` 优先与 `<a:buAutoNum>` 编号）、Markdown 表格（支持 `<a:tblGrid>`、`gridSpan`、保留空行与 `firstRow="0"` 无表头表）、Office 数学公式 `<m:oMath>` / `<m:oMathPara>`（精准转义字面特殊字符、处理相邻公式防 `$$` 拼接错位，并支持 `\binom`、`\underline`、`\begin{aligned}`、`\begin{cases}`、`sepChr` 与标准算子 `\sin`/`\cos` 等）以及 XML 实体与 CDATA；
  - 独立提取 **演讲者备注**（`notesSlides/notesSlide*.xml`，支持 `notesMaster` 占位继承、`type="obj"`/自由文本框与备注表格、自动过滤 `<a:fld type="slidenum">` 与格式化页码），分离存储 `slideBodyText` 与 `speakerNotes`（防止口语备注干扰切章与习题页识别），并在左侧 `SlidePane` 独立卡片展示；
  - 仅提取画布实际引用的 `ppt/media/*` 嵌入原图（PNG/JPEG/WebP/GIF 魔数校验、像素宽高 ≤ 8192×8192 且 ≤ 40MP 防解码炸弹、过滤 < 1 KiB 装饰图标、单页 ≤ 6 张 / 单图 ≤ 10 MiB / 全包 ≤ 150 MiB，拒绝 SVG 外链与路径穿越，原子暂存落盘并自动清理旧媒体）；纯图/矢量/公式密集页准确识别 `scanned` / `formula_dense`，**PPTX 扫描页 VLM 识图、单题看图求解与看图追问直接读取已提取原图，无需 `pdftoppm`**；友好拦截老版 2003 `.ppt`（后缀及 OLE2 魔数 `D0 CF 11 E0`）；
  - 全链路打通：`ppt:pN` / 多来源可逆 `ppt:<文件名>·pN` 引用跳转与高亮、混合 `.pptx` + `.pdf` + 逐字稿建课与追加、PPTX 配套答案册（`kind: 'pptx'`）、`GET /api/courses/[id]/slide-media/[sourceId]/[imageId]`（`CSP: default-src 'none'` + `nosniff` + 原子读写）、`.tracenote.zip` 仅打包被引用的课件图片、公式总表跨页直达、零 API 桥接（统一 `normRef` 支持 `pptx:`/`ppt:`）与 CLI `build --pptx` / `ingest --pptx`。
- **PDF & 幻灯片阅读器体验升级（`ReaderNavControls.tsx`）**：
  - 阅读区左右两侧新增轻量化 **悬浮边缘翻页按钮**（1280px 亮/暗双主题均绝不遮挡 PDF 画布）；
  - 页码栏点击即切换 **数字输入框页码直达**（`Enter` 跳页 / `Esc` 取消 / 自动钳位边界）；
  - 新增 **滚轮边界翻页**（采用边界累计 `deltaY` 阈值 + 180ms 触控板惯性静默锁，杜绝短幻灯片连跳与反向误翻）与 **聚焦键盘翻页**（`←/→` / `PageUp/PageDown`，放大横向滚动时优先横向滚动、不抢占 `Shift` 选字与输入框）。
- **本地一键移除内置示例课（永不复活）+ 首页课程置顶 / 归档 / 分类标签**：
  - 首页内置高数示例课支持一键 **「移除示例课」**（走 `POST /api/courses/demo` `{ action: 'dismiss' }` 与 `dismissDemoCourse()`），在 `withConfigLock` 互斥锁内先删目录再原子写入 `demoDismissed: true`，本地重启永不复活；随时可在「设置」页一键 **「恢复内置示例课」**（`COURSE_NOTES_READONLY_DEMO=1` 只读演示模式恒忽略 `demoDismissed` 且全部写操作返回 403 `READONLY_DEMO`）；
  - **API 契约变更提示**：为防止直接删除示例课目录未置 `demoDismissed: true` 导致重启立即复活，自 v0.7.0 起 `DELETE /api/courses/crs_demo_calculus`（及 `CourseNotesService.deleteCourse(DEMO_COURSE_ID)`）统一返回 `ReadOnlyCourseError`（403），移除示例课请使用专用 `POST /api/courses/demo`（`{ action: 'dismiss' }`）或 `dismissDemoCourse()`；
  - 首页课程卡片新增 **置顶（`pinned`）**、**归档折叠（`archived`，默认折叠在「显示已归档 (N)」内）** 与 **自定义分类标签（`category`，≤24 字）**，课程列表确定性按「活跃优先 → 置顶优先 → 最近更新」排序。
- **多套模型配置方案（Profiles）一键切换与防密钥外泄**：
  - 设置页新增 **「模型配置方案」** 管理栏（支持保存最多 20 套主力/备用方案、一键切换、另存为、更新与删除），`AppConfigSchema` 新增 `profiles` 与 `activeProfileId`；
  - 严守安全红线：`getMaskedConfig()` 递归脱敏每套方案的 LLM / VLM API Key；精确匹配 `maskApiKey` 掩码格式（不误伤含字面 `****` 的真实长 Key）；保存或切换时仅当同 `profile.id` 且归一化 `baseUrl` 一致才回填已存密钥；`testConnection` 与 `listProviderModels` 均支持传入 `profileId` 按方案归属独立校验，彻底杜绝跨方案或跨域名盗用密钥。
- **刷题「专注单题键盘快刷」+ 5 项轻量错因标签（`mistakeTag`）**：
  - 刷题页新增 **「专注单题」** 模式：单卡片聚焦呈现，支持全局快捷键 `Space`（翻转答案）、`1 / 2 / 3`（已掌握 / 再看一遍 / 不会，带防连按去抖）与 `← / →`（切题），严格屏蔽输入框、IME 输入法组合、按键长按重复、`Shift` 组合、聚焦按钮/链接上的 `Space`、追问 AI 抽屉（`data-shortcut-block`）与任何可见弹窗；
  - 标记「不会」或「再看一遍」后可一键打上 5 项错因标签（`概念不清` / `公式记错` / `计算粗心` / `不会画图` / `思路卡壳`）并支持顶部按错因筛选；**仅修改错因标签绝不推进 SM-2 间隔、不增加 `attempts`、不写入 `study-activity.jsonl` 热力图**；标记「已掌握」自动清空错因标签；只读演示模式 `localStorage` 读改写同步合并最新状态，杜绝跨标签页覆盖丢更新。

### 双模型终审安全与稳定性加固（全部 P0 / P1 / P2 / P3 清零）
- **PPTX 与 VLM 流水线加固**：XML 解析器增加节点数（200k）、单元素属性数（256）与单 XML 体积（2 MiB）上限；单页坏图片/坏备注关系与损坏备注 XML 局部降级保留健康正文；PPTX VLM `inputHash` 与桥接 `snapshotHash` 纳入有序 `slideImageIds` 指纹与 Prompt 版本，任一内嵌图缺失即中止识图、严禁缓存残缺 OCR；`getSourceSegments` 同步返回 VLM 水合文本供 `SlidePane` 独立卡片展示；`SlidePane` 严格按物理页码查找、移除下标错位回退；桥接 `question_solve` 保持 PDF+PPTX 原引用顺序并仅在显式 `usedVision: true` 时标 `solvedBy: 'vision'`。
- **课程包、并发与回滚加固**：`config.json` 与示例课移除/恢复共用进程内+跨进程 `withConfigLock` 互斥锁；`.tracenote.zip` 导入强制重置 `isDemo: false`、对 `slide-media` 实施体积/张数/扩展名一致/像素尺寸全量校验并自动清理分段中缺失的悬空图片 ID；`QuestionMasteryEntrySchema.mistakeTag` 支持字段级向后兼容降级，防止未来版本新增标签导致旧版丢弃整行学习记录；模考落盘失败回滚的 `stillOurs` 乐观锁补全 `mistakeTag`、`lastAnswer` 与 SM-2 全字段比对，绝不覆盖并发错因标签修改；`setQuestionMastery` 对省略 `status` 同时携带 `lastAnswer` / `incrementAttempt: true` 返回 400，并对未标记/已掌握题的 `mistakeTag: null` 清除提供幂等清洗语义。

## v0.6.2

### 从源头根治「目录 / 前言 / 版权页被切章并编造水题」
- **切章层源头拦截（`chapterer.ts`）**：
  - 新增导出高精确辅助函数 `isNonContentMetaBookmarkTitle`：忽略空白与标点后精确匹配明确的封面/封底/书名页/扉页/版权/内容简介/内容提要/编委会/前言/序言/致谢/后记/目录/参考文献/索引及常见英文元信息书签，**严格不匹配** `绪论`、`引言`、`导论`、`概论`、`概述`、`第X章 ...`、`Chapter 1 ...`、`Introduction`、`Overview` 等学科正文章节；
  - 新增导出 `isLikelyFrontMatterPages`：识别首个书签之前的封面/版权/出版社/ISBN/内容简介/前言/目录关键词与点线目录行、纯扫描封面或极少非公式短文本，同时避开含 LaTeX 公式推导或高密度定理定义正文的实质内容；
  - 书签切章先在原始相邻书签上计算页区间再剔除元信息书签章节——被跳过的书签页既不单独成章，也绝不并入前一章范围；书前页判定为前衬页时直接跳过，不再生成 `课程导言与目录概览` 且不把第一章起始页倒推回 p.1；仅当书前页确有实质正文（无公式/前衬特征且 ≥400 字）时才保留前置章；若全部为元信息书签导致 0 章则兜底保留避免空课报错。保持既有 `CURRENT_CHAPTERIZER_VERSION` 与 v0.1/v0.2 旧课冻结兼容。
- **出题 Prompt 防废题铁律与非空契约校准（`chapter-generator.ts` / `agent-bridge.ts`）**：
  - `LECTURE_CHAPTER_SYSTEM_PROMPT` 与 `buildLectureChapterUserPrompt` 同步加入明确禁令：严禁围绕图书目录、章节编排（如“第几章讲什么”）、前言/序言、内容简介、作者/出版社/版次/页码/ISBN 等元信息出题；若本章文本仅含目录、导言说明、参考文献等无实质学科知识点内容，允许且必须返回 `questions: []`，绝不为凑题量编造水题（`summary.overview` 客观说明部分性质即可）；
  - 桥接讲义非空契约 `validateStrictLectureContract` 在 `summary.overview` 为有效概述（≥10 字）时放行模型按规矩返回的 `questions: []`，同时继续拦截可读正文下的完全空壳笔记；API 直连生成路径 Schema 原生支持空 `questions` 且不触发重试失败。
- **刷题页一键「隐藏 / 恢复废题」全链路联动（Core 统一收口）**：
  - `BaseQuestionSchema` 与 `QuestionOverrideEntrySchema` 新增可选 `hidden?: boolean`（100% 向后兼容旧数据），通过既有 `question-overrides.json` 覆盖层软隐藏、不改动题目产物本体；`applyQuestionOverride` 合并 `hidden`；
  - `CourseNotesService.getCourseQuestions` 默认过滤 `hidden === true`（`includeHidden: true` 显式找回），刷题列表、模考组卷、3D 闪卡与 Anki 导出、全局搜索、薄弱章与课程学习统计、掌握度汇总、Markdown 导出及课程题数自动 100% 联动剔除；生成「再来一组」与变式的内部题干去重池仍纳入全部题目（含隐藏），防止刚隐藏的废题被重复生成；
  - `PATCH /api/courses/[id]/questions/[questionId]` 支持 `{ hidden: true | false }`（非布尔值返回 400）：仅切换 `hidden` 时完整保留原题 `answer / explanation / answerStatus / userNote / userImageIds / stemImageIds`，绝不把官方答案标为用户手改；`mutateQuestionOverrides` 新增锁内 `afterCommit` 钩子，在 `question-overrides` 写队列与文件锁持有期间、覆盖层落盘后同步刷新 `anki-cards.json` 与 CSV/课程计数并调用 `invalidateAnalyticsCaches` 与 `invalidateSearchIndexCache`（与正在运行的构建课程锁无互斥冲突）；`DELETE` 重置覆盖后 `hidden` 自动恢复未隐藏并同步刷新；
  - `GET /api/courses/[id]?view=questions` 新增准确 `hiddenCount`，支持 `?view=questions&includeHidden=1` 一并返回隐藏题供管理恢复；写接口继续走既有 `guardMutationRequest`（`COURSE_NOTES_READONLY_DEMO=1` 返回 403 `READONLY_DEMO`）；
  - 前端刷题卡片头部新增克制「隐藏」按钮（`hide-question-btn`，非只读且非内置只读课可见）：点击立即从当前列表移除并显示带一键「撤销」的轻提示；筛选栏末尾显示「已隐藏 N 题」胶囊按钮（`toggle-hidden-questions-btn`），点击展开查看已隐藏题目并点「恢复显示」（`{ hidden: false }`）随时还原；全部复用既有样式类与亮/暗主题 token，不破坏 1280px 布局。

## v0.6.1

### 新增：设置页一键「获取模型列表」
- **一键拉取 `/v1/models`**：在「设置」页文本生成模型与独立视觉模型（`separate`）的模型标识字段旁新增克制的 **「获取列表」** 按钮（只读演示模式隐藏）。点击后请求 OpenAI 兼容接口 `GET ${baseUrl}/models`，兼容 `{ data: [{ id, owned_by }] }`、顶层数组 `[{ id }]` 与 `{ models: [{ id | name }] }` 三种返回格式，自动去重并按字典序排序；输入框下方渲染紧凑可搜索候选面板（显示模型数量/匹配数、关键词过滤、点击即填入并自动收起、`Esc` 关闭），完整保留手动输入能力；修改 `Base URL` 或 `API Key` 时自动清空过期列表并中止在途请求。
- **凭据安全与资源防护**：与 `testModelConnection` 抽取共用凭据/Base URL 安全校验门——用户变更 `Base URL` 而未重新输入明文 Key（留空或 `****` 掩码）时直接拒绝并给出友好中文提示，绝不把已存 Key 发往变更后的地址；仅允许 `http://` / `https://`；超时严格封顶 15 秒，流式读取响应体设 2 MiB 上限防超大响应 OOM；对不支持 `/models`（404/405）的服务商返回「该服务商暂不支持自动拉取模型列表，请手动填写模型标识」。
- **薄封装 API 与测试**：新增 `POST /api/config/models` 统一走 `guardMutationRequest`（403 `READONLY_DEMO` + 同源 CSRF 防护），严格校验 `target` 并仅白名单提取 `draft.baseUrl / apiKey / timeoutMs`；Core 新增 `fetchProviderModels` 与 `CourseNotesService.listProviderModels`，保持零新增生产依赖。

### 修复：v0.6.0 发版后复核问题闭环
- **旧版已同步考试回填活动流不再翻倍（P1）**：`ensureStudyActivityBackfilledFromMastery` 先将历史有效考试（有作答或已同步掌握度）迁移为 `kind: 'exam'` 活动事件，再将无 `sourceExamId` 但命中对应 `masterySynced` 考试题集且时间戳相差 ≤ 10 秒的旧 `mastery.jsonl` `set` 行归属到该 `sourceExamId`；迁移时间戳统一规范化为合法带时区 ISO（兼容回退 `rec.at → lastReviewedAt → updatedAt`、纯日期与非标准分隔符，拒绝不存在的日历日期），保证 10 题旧同步考试在回填前后均严格计 10 次、`totalExamSessions` 计 1 次，且重复执行幂等不重复写入。
- **交卷回滚纳入 mastery 写锁与活动写入容错补偿（P2）**：移除写队列外的整文件备份与覆盖回滚，改为在 `mutateCourseMastery` 写锁回调内按“本场修改前后快照 + 当前值仍属本场写入”逐键生成补偿 `set`/`delete` 记录，既不误伤也不覆盖窗口期内的并发单题掌握度写入；交卷末尾 `study-activity.jsonl` 写入改为独立 `try/catch`（异常仅 `console.warn` 告警不误报交卷失败，统计层自动补偿未覆盖考试）；`submissionId` 幂等重放命中已有考试时顺手检查并补写缺失的 `act_exam_<id>` 活动事件（已存在不重复追加）。
- **变式纯文本年份/题号干扰与拒收文案精修（P3）**：无 `$...$` 数学式的纯文本题干在提取数字参数前剔除年份（如 `2024年` / `2025 年`）与题首编号（如 `第3题` / `习题1-2` / `例2`），同步作用于概念归一化文本，防止仅改年份/题号绕过文本去重且不误伤真实参数换数；变式物化新增独立的题型/格式不符过滤计数，API 与零 API 桥接在候选全部被拒时分别展示「重复或同义复述」与「题型/格式不符」数量，不再出现全因题型不符却提示 `共过滤 0 题`。

## v0.6.0

### 核心能力升级：考前冲刺与知识贯通（定时模拟组卷 · 学习热力图 · 全课秒搜与公式总表 · 错题变式强化）
- **定时模拟组卷引擎与沉浸式考场（Mock Exam Mode）**：
  - 核心层新增纯函数组卷与判分引擎（`@course-notes/core/shared` 统一导出，本地模式与只读演示模式共用一套实现）：支持按章节范围多选、题源（全部 / 原书习题 / AI 巩固题）、掌握池（全题库 / 错题与待复习 / 今日到期 / 未练习）、严格题型配比（`typeMix`）或总数（1–60 题）以及确定性随机种子抽题，自动按章均衡抽取并基于保结构数学签名严格去重；
  - 课程顶栏新增 **「模考」** 工作台：配置抽卷 → 沉浸式无剧透倒计时答题（标旗存疑、悬浮题号答题卡、题图放大）→ 交卷诊断与逐题人工复核自评；支持一键将已确认结果批量原子同步回错题本与艾宾浩斯（SM-2）复习计划，并支持独立导出/白底打印 **纯空白考卷** 与 **答案解析卷**（Markdown / `@media print` A4 打印）；
  - 模考记录独立持久化至 `data/courses/<id>/exams.jsonl`（默认隐私不打包进 `.tracenote.zip`，仅在显式勾选 `includeMastery` 时才打包）。
- **12 周学习打卡热力图 & 薄弱章节诊断（Study Analytics）**：
  - 首页工作台顶部新增近 12 周（84 天）学习打卡热力图与核心 KPI 卡片（当前连续打卡、最长连续天数、累计练习题次、今日待复习直达）；模考页内置各章掌握率排行与 **TOP 薄弱章节诊断卡**，支持一键「专刷本章错题」或「以薄弱章一键联合组卷」；
  - 新增永不因 `mastery.jsonl` 状态压缩而截断的只追加学习活动事件流 `study-activity.jsonl`（及只读演示模式 `localStorage` 独立活动日志），支持 IANA 时区夏令时（DST）精准按日分桶，并采用经验贝叶斯（Beta 先验收缩）薄弱章评分，将“错题薄弱”与“未练覆盖缺口”彻底分离。
- **`Ctrl+K` 全课全局秒搜 & 全书公式速查手账（Global Search & Formula Handbook）**：
  - 课程内任意视图按 **`Ctrl+K` / `Cmd+K`**（或点击顶栏搜索按钮）即可跨全课所有章节秒级检索 **公式（名称 / LaTeX / 符号 / 条件）**、**核心概念与推导**、**易错点** 与 **题目（题号 / 题干 / 答案解析 / 个人笔记）**，一键直达阅读器定位、刷题卡片或左侧 PDF 物理原页；
  - 顶栏新增 **「公式总表」** 弹窗：自动聚合全书公式，按大小写敏感 LaTeX 规范化与适用条件去重合并、保留每章归属与精准跨章引用跳页，支持按章筛选、导出 Markdown 公式手账与白底打印 A4 考前公式速查页。
- **错题「同考点变式强化」生成（支持 API + 零 API 桥接双模式）**：
  - 刷题页每道原题答案区新增 **「生成变式题」** 与 **「桥接变式」** 入口：基于原题题干、答案、解析、题型、难度与用户错题笔记，要求模型保留核心考点并实质更换数值/函数形式/问法，生成 1–3 道不重复变式题落盘至 `questions-extra/`（归入 AI 巩固题并标注 `原题变式 · <原题号>`，自动刷新 Anki 闪卡）；
  - 零 API 桥接协议同步扩展第 5 类轻量任务 `question_variant:<questionId>[:c1|:c2|:c3]`，无 API Key 用户也可通过网页 AI 或本地订阅 Agent 免费生成并导入同考点变式强化题。

### 双模型交叉终审与安全可靠性加固（全部 P0 / P1 / P2 / P3 清零）
- **考场判分与防篡改加固**：彻底分离「自动建议」与「已确认成绩」，所有主观题及低置信/复杂 LaTeX 填空一律标记 `pending_review`（未手动点击确认前计 0 分、禁止同步 SM-2 且服务端拒绝入库）；服务端持久化签发试卷并重查真题与分值，Web 接口禁止客户端直接提交预评分 `record`；引入 `submissionId` 幂等键防重试重复落库与 SM-2 膨胀，两阶段原子提交（先同步 mastery + 失败回滚，再追加 `exams.jsonl` 与 `study-activity.jsonl`），并校验交卷时间防未来偏移与历史倒拨。
- **归一化、检索与变式精度全面升级**：选择题支持全角 NFKC、`$...$`、`【】`、`。`、`和/与` 与带选项正文的 `"A. 甲，B. 乙"` 多选解析；填空题支持 Unicode 负号 `−`、`\dfrac`/`\tfrac`、单字符花括号、科学计数法、相对+绝对容差与多空无序二分匹配按比例折分；题干去重改用保结构数学归一化（`\frac{1}{23}` 与 `\frac{12}{3}`、`f(x)` 与 `fx` 零碰撞）；LaTeX 检索按符号/宏 Token 边界匹配（`$x$` 绝不误命中 `\xi`/`\max`/`\exp`），多词检索强制 AND/覆盖门槛；变式去重双向修正（放行真换数值变式、拦截零参数改动同义复述），强化题型一致、禁止链式变式并自动过采样重试。
- **性能、读写安全与体验打磨**：全库读写引入零依赖 8 路并发上限 `mapLimit`、`O(n)` 增量掌握度哈希索引、LRU 缓存全课检索索引与 5 秒首页全局统计缓存；5 个新增只读 GET 路由全部接入 `assertSafeReadRequest` 防跨站读取与 DNS Rebinding；JSONL 写入补齐断行换行符保护与损坏行告警，课程包导入 `exams.jsonl` 单行损坏容错跳过并输出告警；Playwright 实测 1280×720/1280×800 亮暗双主题顶栏零溢出与 `@media print` A4 PDF 输出。

## v0.5.0

### 核心能力升级：零 API 订阅生态（Agent 原生 CLI 桥接 + 网页轻量桥接）
- **Core 桥接引擎（`agent-bridge` + 统一缓存有效性模块）**：
  - 新增 4 类标准化零 API 任务协议：`vlm_page:<sourceId>:<page>`（扫描页 OCR，100% 互通 API VLM 缓存）、`lecture_chapter:<chapterId>`（讲义章三层笔记+练习题）、`exercise_batch:<chapterId>:b<N>`（习题章双模式分批拆题，集齐自动组装汇总）、`question_solve:<questionId>[:diagram_only]`（单题按需求解或无损补画解析图）；
  - 课程服务新增 `listBridgeTasks` / `exportBridgeTask`（支持 `pdftoppm` 页面渲染 PNG 供多模态 Agent 看图，无 `pdftoppm` 优雅降级）/ `importBridgeResult` / `finalizeBridgeCourse` 四个高内聚方法，**零新增生产依赖**，100% 向后兼容既有 `data/`、`mastery.jsonl` 与 `question-overrides.json`；
  - **超长章与高密度习题页上下文预算自动分片**：超出预算自动拆分 `:p<k>/<N>` 子分片并在最后一片导入时自动无损合并，避免外部模型输出截断或漏题；
  - **桥接与付费 API 缓存统一互通**：桥接产物写入规范哈希身份（`bridge`），日后配置真实 LLM/VLM API Key 续跑时自动识别并跳过已完成章节，零重复扣费、绝不覆盖已校对产物。
- **Agent 原生 CLI 子命令 + 通用技能书（`docs/AGENT_SKILL.md`）**：
  - CLI 新增 `course-notes ingest`（免费离线导入 PDF / 逐字稿 / 配套答案册并持久化 `--exercise-batch-pages`）与 `course-notes bridge <list|export|import|finalize>`（支持 `--file -` 标准输入导入、`--render-png`、`--snapshot`、`--mode`、`--force` 与结构化 `--json` 输出）；
  - 新增 `docs/AGENT_SKILL.md` 标准操作指南，Antigravity / Claude Code / Codex CLI / Cursor / Windsurf / Kimi CLI 等任意本地订阅 Coding Agent 读完即可 100% 合规、零 API Key 完成整本书解析入库、答案册回填与 Anki/Excel 导出。
- **网页端「零 API 订阅模式」面板与单章 / 单题复制粘贴弹窗**：
  - 课程「构建」Tab 新增「零 API 订阅模式」双路径面板（未配 API Key 时自动展开）：左侧一键复制发给本地订阅 Agent 的整书执行指令，右侧面向网页版 AI（ChatGPT / Gemini / Claude / DeepSeek）提供单章/分批提示词一键复制与粘贴导入弹窗；
  - 刷题卡片内新增「用网页 AI 求解 / 补画解析图」入口（支持 `solve` 与 `diagram_only` 切换），导入后立即同步渲染 KaTeX 公式与 SVG/Mermaid 示意图，全程绝不暴露本机路径并严格遵守 `COURSE_NOTES_READONLY_DEMO=1` 只读演示边界。

### 安全与可靠性加固（双模型交叉终审全部清零）
- **权威答案与覆盖保护**：`question_solve` 的 `solve` 模式默认拒绝覆盖已有 `official`（官方答案册）或 `user_edited`（用户手改）答案（需显式 `force`）；`diagram_only` 纳入任务标识与模式一致性校验，绝不误改既有答案文字。
- **输入快照指纹与多文件事务回滚**：`exportBridgeTask` 返回 `snapshotHash`，导入比对防止过期提示词覆盖新 OCR 结果；所有多文件写入均采用两阶段提交 + 异常自动回滚，杜绝半残状态；清空扫描页手动补录时自动认领已有有效 VLM 缓存。
- **高严格度 JSON / 公式 / 引用 / 图示校验**：支持剥离 `<think>` 推理块、按任务 Schema 多候选精准匹配、完整 LaTeX 命令表无损修复（如 `\boldsymbol` / `\tfrac` / `\rightleftharpoons` 且保护合法 `\n` 转义往返）与 JSON 截断字段精准定位；强拦截空壳笔记/空批次、强制显式 `answerInferred`、逐条校验 `refs` 白名单与 `supplements` 逐字稿限定、严格校验 SVG 白名单与 Mermaid 语法，并对超上限讲义数组输出明确告警。
- **路径安全、竞态与 Web 防护**：核心层与 CLI 统一基于 `realpath` + `path.relative` 白名单防护 `--out` / `--out-dir`（默认 `wx` 防静默覆盖与符号链接，禁止写入 `data/` 内部状态文件）；Web 未知错误统一脱敏 500 零泄露本机路径，`GET /bridge/tasks` 补齐 Host 回环与同源防 DNS Rebinding 保护；修复课程锁释放前在途心跳竞态，讲义新题升级内容派生稳定 ID 并按 `dedupeHash` 防错题/覆盖错位，弹窗补齐草稿按任务隔离、定时器清理与 `AbortController` 取消保护。

## v0.4.0

### 核心能力升级
- **单题「追问 AI 助教」（多轮上下文 + 视觉看图 + 一键存入笔记）**：
  - 刷题页每道题的答案区新增 **「追问 AI」** 对话抽屉，自动组装题干、当前生效解析（含个人覆盖层）与原书精准引用页片段，支持最多 6 轮完整多轮追问与 KaTeX 公式渲染；
  - 支持勾选 **「附带原书页图」** 调用视觉模型（VLM）看图答疑，若视觉模型不可用或调用失败自动降级纯文本并给出明确提示；
  - 严格区分官方答案 / 用户自订 / AI 参考解答权威等级，服务端 HMAC 签名防历史伪造、XML 数据隔离防提示词注入、LaTeX 安全截断与统一 Token 预算保护；助教解答支持原子追加 **「存入本题笔记」**。
- **艾宾浩斯遗忘曲线 / SM-2 间隔重复调度（100% 无损兼容旧版记录）**：
  - 每次刷题标记「已掌握 / 再看一遍 / 不会」自动按 SM-2 调度下次复习时间（`1 天 → 3 天 → 递增至 180 天`），内置到期门槛与幂等保护，连续重复点击不会虚高膨胀复习间隔；评分与「取消标记」彻底拆分为独立按钮，过期复习后点击「巩固已掌握」即可平滑推进下一轮间隔；
  - 首页课程卡片展示 **「当前待复习 N 题 · 一键直达 →」** 轻量缓存入口，刷题页新增 **「当前已到期」** 紧急度排序档位与实时到期时钟；旧版 `mastery.jsonl` 无损兼容且不会用历史已掌握题淹没到期队列，只读演示模式 `localStorage` 同步支持 SM-2 与跨标签页刷新。
- **整课分享包（`.tracenote.zip`）一键导出 / 导入（零新增依赖 + 隐私安全）**：
  - 纯 JS + Node `node:zlib` 实现流式 ZIP 写入与加固解析（支持 UTF-8、Info-ZIP Unicode 路径 `0x7075` 与 ZIP64 读取），导出端与导入端共享统一 2 GB 限额预检，默认剥离个人笔记与刷题记录且**绝不读取或打包 `config.json`、`.env`、`jobs/`、`.lock` 或任何 API Key**，仅打包被题目引用的有效图片；
  - 工作台与导入页支持一键拖拽导入 `.tracenote.zip`，免 API Key 秒级还原三层笔记、题库、闪卡与裁剪题图；每次导入强制分配全新独立 `courseId` 绝不覆盖已有课程，并校验原文 SHA-256/字节数、拦截 Zip Slip / 符号链接 / Zip Bomb 与跨平台路径碰撞，索引失败自动回滚。
- **原书题图手动框选高清裁剪（`stemImageIds`）**：
  - 在刷题页展开原书 PDF 预览后，点击 **「框选裁为题图」** 可直接拖拽矩形框选电路图/函数图/几何题图；保存时自动以高分辨率离屏重绘裁剪并落盘至本题 `stemImageIds`（单题最多 4 张，与解析配图 `userImageIds` 服务端严格隔离）；
  - 裁剪后的干净原书题图直接展示在题干下方，核对答案前即可零剧透看图做题，并同步支持 Markdown 与 Anki 导出标注。

## v0.3.3

### 新增与优化
- **设置页内置「版本与更新」手动检查**：点击「检查更新」按需对比 GitHub Releases 最新版本，直接展示新版本号、本次更新日志，并按当前运行方式（Windows 便携版 / 源码部署 / Docker 容器）给出对应下载按钮或一键复制更新命令；平时纯本地离线不偷偷联网，只读演示模式严格拦截。
- **源码版一键无损更新脚本（`更新溯记.bat` / `scripts/local-updater.mjs`）**：双击自动检测活动构建锁与本地未提交改动，安全停服后执行 `git pull --ff-only` → `pnpm install` → `pnpm build` 并静默重启，100% 保留 `data/` 课程、缓存与错题记录。
- **文档补齐无损更新指南**：中英文 README 完善便携版、源码/AI Agent 版与 Docker 版的一键无损升级说明。

## v0.3.2

### 新增与优化
- **刷题页彻底分离「原书习题」与「AI 巩固题」**：顶部新增 `全部题目 / 原书习题 / AI 巩固题` 主切换，掌握度计数、来源筛选、考前打印与导出 Markdown 全部自动联动；讲义章 AI 生成的巩固题正名为 `AI 巩固题` 徽章，不再与答案册回填的 `官方答案` 混淆。
- **清理答案册回填首行元信息**：`splitAnswerAndExplanation` 自动跳过开头 `难度：★★☆`、`考点：...`、`知识点：...`、`出处：...` 等元信息行，让简要答案栏直接展示真正的公式与结论（完整解析原文一字不丢保留在解析区）。

## v0.3.1

### 新增与修复
- **一键「补画解析图」（`diagram_only` 模式）**：在刷题页答案区新增「补画解析图 / 重画解析图」按钮，**100% 保留现有官方答案、手改答案与解析文字不动**，仅针对本题专门绘制一张数图结合示意图（纯几何 SVG 或 Mermaid）。
- **刷题页原书图默认收起 + 防讲义剧透**：所有原书预览与答案册原页图默认收起，需看图时再一键原地展开/全屏放大；讲义巩固题在点击「核对答案」前不展示原书讲义页入口；收紧全学科带图识别规则，避免纯公式计算题被误标为带图题。
- **修复视觉模型连通性测试兼容性**：测试图由 `1×1` 升级为 `32×32`（仅 95 字节），兼容通义 `qwen3-vl-plus` 等对最小图片尺寸有限制的视觉模型。

## v0.3.0

### 核心能力升级
- **通用「配套答案册」来源模式（`answer_key`）+ 一键全课按题号回填**：支持整本/分章、文字版/扫描版、有无书签的独立答案 PDF；自动跨页拼接长解析、通用题号归一化与章号消歧，覆盖空白与模型解答并追加 `答案册·pN` 跳页引用，严格保护用户手改答案，旧课零重跑。
- **极速拆题策略可选（「仅拆原题」vs「构建时自动 AI 求解」）**：无答案习题页支持仅拆原题提速 5–10 倍，并支持无答案多题页按题号自动拆分为独立单题并行求解与全局并发限流。
- **全学科 `<DiagramBlock />` 数图结合引擎**：支持客户端按需加载 Mermaid（`securityLevel: 'strict'`）与严格白名单清洗的安全纯几何 SVG，亮/暗双主题与打印自动适配。
- **刷题页按需「单题 AI 求解 / 看原图重解」+「原地编辑答案 & `Ctrl+V` 贴图」**：支持调用视觉模型直接看着原书页 PNG 单题求解；支持内联编辑答案/解析/个人笔记并直接粘贴剪贴板截图，独立落盘于 `question-overrides.json`，重跑构建与答案回填绝不覆盖。
- **200 MB+ 整本大 PDF 流式支持 + 选章构建 + 课内秒搜与考前打印**：流式上传落盘 + `pdf.js` 256 KB HTTP Range 分片加载 + 原地内嵌高清预览与 Lightbox 全屏放大；支持按 PDF / 单章勾选构建；新增设置页 LLM/VLM 一键测试连接、课程重命名、课内题号/关键词/公式秒搜、笔记与错题本 Markdown 导出及 `@media print` 考前打印排版。

## v0.2.2

- 视觉识图并发提速（共用并发池）与「三禁一标」严格防解题 OCR 提示词 + `finish_reason=length` 截断拦截。
- 扫描版习题册 OCR 后自动二次识别并切换习题拆题模式（排除讲义例题与目录子列表误判），保护已有 VLM 缓存零重复扫图。
- 修复填空下划线 `____` 触发 KaTeX 双下标红字错误；刷题页新增带图题原页跳转与 `模型解答` 醒目标识。
- 修复 Windows 静默构建时 `pdftoppm.exe` 闪黑框问题；放宽 LLM 题型/难度中英文缩写枚举校验。

## v0.2.1

- 支持向已有课程增量追加新 PDF / 习题册 / 逐字稿（已完成旧章零重跑）；多 PDF 与无书签切分按文件名自动折叠归组。
- 刷题与闪卡彻底拆分「错题与待复习（不含未做）」与「未做新题」；新增带列宽/换行/表头冻结的原生 Excel `.xlsx` 导出。
- 新增零黑框静默启动器（`启动溯记.vbs`）、定制 `.ico` 桌面快捷方式与安全停服机制。

## v0.2.0

- 新增习题册无损拆题模式、三态错题本（`mastery.jsonl`）、精炼高信号 3D 闪卡与免安装 Windows 便携版 CI 自动打包发布。
