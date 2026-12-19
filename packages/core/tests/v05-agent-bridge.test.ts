import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BRIDGE_EXERCISE_BATCH_CHAR_BUDGET,
  BRIDGE_HASH_MODEL,
  BRIDGE_LECTURE_CHAR_BUDGET,
  CourseNotesService,
  DEMO_COURSE_ID,
  EXERCISE_EXTRACT_ONLY_SYSTEM_PROMPT,
  EXERCISE_SYSTEM_PROMPT,
  MINIMAL_1X1_PNG_BASE64,
  PDFTOPPM_MISSING_HINT,
  ReadOnlyCourseError,
  ReadOnlyDemoError,
  VLM_OCR_ANSWER_KEY_PROMPT,
  VLM_OCR_DEFAULT_PROMPT,
  VLM_OCR_EXERCISE_PROMPT,
  ValidationError,
  VlmPageArtifactSchema,
  applyQuestionOverride,
  buildSyntheticPdf,
  diagnoseJsonTruncation,
  importBridgeResult,
  parseAnkiCsv,
  parseBridgeTaskId,
  repairAndParseJson,
  resolveQuestionMastery,
  validateMermaidSyntax,
} from '../src/index.js';

const tmpDirs: string[] = [];

async function makeTmpDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-v05-bridge-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tmpDirs.length > 0) {
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('v0.5.0 Core Agent Bridge Engine (Zero-API Subscription Ecosystem)', () => {
  it('1. covers all 4 task kinds (vlm_page, lecture_chapter, exercise_batch extract_only/solve_all, question_solve & diagram_only) with PNG hook + graceful pdftoppm fallback', async () => {
    const dir = await makeTmpDir();
    const dataDir = path.join(dir, 'data');
    const svc = new CourseNotesService({ dataDir });

    // Build a synthetic PDF containing:
    // p1: lecture chapter (text)
    // p2: scanned page (vlm_page with default prompt)
    // p3-p6: exercise chapter (4 pages -> 2 batches of 2 pages each!)
    const pdfBuf = buildSyntheticPdf({
      bookmarks: [
        { title: '第一章 微分学基础', page: 1, level: 0 },
        { title: '第二章 扫描补充讲义', page: 2, level: 0 },
        { title: '第三章 课后习题集', page: 3, level: 0 },
      ],
      pages: [
        {
          lines: [
            { text: '第一章 微分学基础', size: 16, bold: true },
            {
              text: "设函数 f(x) 在点 x0 的某邻域内有定义，导数定义为差商极限 f'(x0)=lim (f(x)-f(x0))/(x-x0)。",
              size: 11,
            },
            { text: "常见求导公式：(x^n)' = n x^{n-1}，(sin x)' = cos x。", size: 11 },
          ],
        },
        { scanned: true },
        {
          lines: [
            { text: '习题一 导数计算', size: 15, bold: true },
            { text: '习题3-1 求函数 y = x^3 的导数。', size: 11 },
            { text: '习题3-2 求函数 y = e^{2x} 的导数。', size: 11 },
          ],
        },
        {
          lines: [
            { text: '习题3-3 求函数 y = ln(x) 的导数。', size: 11 },
            { text: '习题3-4 求函数 y = cos(x) 的导数。', size: 11 },
          ],
        },
        {
          lines: [
            { text: '习题3-5 计算定积分 int_0^1 x dx。', size: 11 },
            { text: '答：1/2', size: 11 },
          ],
        },
        {
          lines: [{ text: '习题3-6 如图所示，求函数图像在 x=1 处的切线斜率。', size: 11 }],
        },
      ],
    });

    const course = await svc.createCourse({
      title: 'v0.5 零API桥接全链路课',
      files: [
        {
          name: 'calculus-bridge.pdf',
          kind: 'pdf',
          buffer: pdfBuf,
          contentMode: 'auto',
          exercisePageRanges: [{ start: 3, end: 6 }],
        },
      ],
    });
    const ing = await svc.ingestCourse(course.id);
    const srcId = ing.course.sources[0]!.id;
    expect(ing.chapters.length).toBe(3);
    expect(ing.chapters[0]!.kind).toBe('lecture');
    expect(ing.chapters[1]!.kind).toBe('lecture');
    expect(ing.chapters[2]!.kind).toBe('exercise');

    // A. Task ordering: vlm_page FIRST -> lecture_chapter / exercise_batch
    const initialList = await svc.listBridgeTasks(course.id);
    expect(initialList.solveMode).toBe('solve_all');
    expect(initialList.tasks[0]!.kind).toBe('vlm_page');
    expect(initialList.tasks[0]!.taskId).toBe(`vlm_page:${srcId}:2`);
    expect(initialList.tasks[0]!.requiresVision).toBe(true);
    expect(initialList.tasks[0]!.status).toBe('pending');
    expect(initialList.summary.byKind.vlm_page.pending).toBe(1);
    expect(initialList.summary.byKind.lecture_chapter.pending).toBe(2);
    expect(initialList.summary.byKind.exercise_batch.pending).toBe(2);
    // ch_02 depends on vlm_page:<srcId>:2
    const ch2Task = initialList.tasks.find((t) => t.taskId === 'lecture_chapter:ch_02')!;
    expect(ch2Task.dependsOn).toContain(`vlm_page:${srcId}:2`);
    expect(ch2Task.requiresVision).toBe(true);
    // ch_01 is plain text -> requiresVision=false
    const ch1Task = initialList.tasks.find((t) => t.taskId === 'lecture_chapter:ch_01')!;
    expect(ch1Task.requiresVision).toBe(false);

    // B. Export vlm_page with custom PNG hook -> writes PNG into safe outDir
    const renderOutDir = path.join(dir, 'agent-renders');
    const vlmExportedWithPng = await svc.exportBridgeTask(course.id, `vlm_page:${srcId}:2`, {
      renderPng: true,
      outDir: renderOutDir,
      renderPdfPage: async () => Buffer.from(MINIMAL_1X1_PNG_BASE64, 'base64'),
    });
    expect(vlmExportedWithPng.systemPrompt).toBe(VLM_OCR_DEFAULT_PROMPT);
    expect(vlmExportedWithPng.imagePaths).toHaveLength(1);
    expect(vlmExportedWithPng.imagePaths[0]!).toContain(`${srcId}_p2.png`);
    const renderedStat = await fs.stat(vlmExportedWithPng.imagePaths[0]!);
    expect(renderedStat.isFile()).toBe(true);
    expect(renderedStat.size).toBeGreaterThan(0);

    // Graceful missing-pdftoppm handling (must NOT throw, must emit PDFTOPPM_MISSING_HINT; immune to env var override!)
    const prevEnvPdftoppm = process.env.COURSE_NOTES_PDFTOPPM_PATH;
    delete process.env.COURSE_NOTES_PDFTOPPM_PATH;
    const prevCfg = await svc.configStore.load();
    await svc.configStore.save({ pdftoppmPath: path.join(dir, 'nonexistent-bin', 'pdftoppm') });
    try {
      const noPopplerExport = await svc.exportBridgeTask(course.id, `vlm_page:${srcId}:2`, {
        renderPng: true,
      });
      expect(noPopplerExport.imagePaths).toEqual([]);
      expect(noPopplerExport.meta.hasPdftoppm).toBe(false);
      expect(noPopplerExport.warnings.some((w) => w.includes('poppler-utils'))).toBe(true);
      expect(noPopplerExport.warnings).toContain(PDFTOPPM_MISSING_HINT);
    } finally {
      await svc.configStore.save({ pdftoppmPath: prevCfg.pdftoppmPath ?? '' });
      if (prevEnvPdftoppm === undefined) delete process.env.COURSE_NOTES_PDFTOPPM_PATH;
      else process.env.COURSE_NOTES_PDFTOPPM_PATH = prevEnvPdftoppm;
    }

    // Import vlm_page result via JSON wrapped in Markdown fence -> writes canonical artifacts/vlm/ cache
    const vlmImport = await svc.importBridgeResult(course.id, `vlm_page:${srcId}:2`, {
      rawText:
        '```json\n{"text": "第二章 扫描补充讲义\\n罗尔定理：若 $f(a)=f(b)$ 则存在 $\\\\xi$ 使 $f\'(\\\\xi)=0$。"}\n```',
      providerLabel: 'claude-code-sub',
    });
    expect(vlmImport.kind).toBe('vlm_page');
    expect(vlmImport.details.page).toBe(2);
    const storedVlm = await svc.store.loadVlmPage(course.id, srcId, 2);
    expect(storedVlm).not.toBeNull();
    expect(() => VlmPageArtifactSchema.parse(storedVlm)).not.toThrow();
    expect(storedVlm!.text).toContain('罗尔定理');
    expect(storedVlm!.providerModel).toBe('claude-code-sub');

    // After vlm_page import, vlm_page is skipped by default and ch_02 export sees hydrated OCR text!
    const afterVlmList = await svc.listBridgeTasks(course.id);
    expect(afterVlmList.tasks.some((t) => t.kind === 'vlm_page')).toBe(false);
    expect(afterVlmList.summary.byKind.vlm_page.completed).toBe(1);
    const ch2Export = await svc.exportBridgeTask(course.id, 'lecture_chapter:ch_02');
    expect(ch2Export.userPrompt).toContain('罗尔定理');
    expect(ch2Export.allowedRefs).toEqual(['P2']);

    // C. Import lecture_chapter:ch_01 with Markdown fence + single-backslash LaTeX tolerant repair
    const ch1Export = await svc.exportBridgeTask(course.id, 'lecture_chapter:ch_01');
    expect(ch1Export.allowedRefs).toEqual(['P1']);
    expect(ch1Export.combinedPrompt).toContain('【系统指令】');
    expect(ch1Export.combinedPrompt).toContain('【任务输入】');

    const ch1MarkdownPayload = [
      '好的，下面是本章结构化笔记与习题（含集合 {a, b} 说明）：',
      '```json',
      '{',
      '  "summary": {',
      '    "overview": "本章讲解导数定义与基本求导公式。",',
      '    "keyTakeaways": [{"text": "导数是函数在一点处的瞬时变化率", "refs": ["P1"]}],',
      '    "examFocus": [{"text": "幂函数与三角函数求导公式", "refs": ["P1"]}]',
      '  },',
      '  "formulas": [',
      '    {"name": "导数定义", "latex": "\\frac{df}{dx}=\\lim_{h\\to 0}\\frac{f(x+h)-f(x)}{h}", "variables": "x:自变量", "refs": ["P1"]}',
      '  ],',
      '  "full": {',
      '    "concepts": [{"title": "导数定义", "explanation": "差商极限存在即函数在该点可导。", "refs": ["P1"]}],',
      '    "derivations": [{"title": "基本求导", "steps": ["写出差商 \\frac{\\Delta y}{\\Delta x}", "取极限得导数"], "refs": ["P1"]}],',
      '    "examples": [{"title": "幂函数求导", "problem": "求 $x^2$ 导数", "solution": "$2x$", "refs": ["P1"]}],',
      '    "pitfalls": [{"text": "注意可导必连续，连续未必可导", "refs": ["P1"]}]',
      '  },',
      '  "supplements": [],',
      '  "questions": [',
      '    {',
      '      "type": "choice",',
      '      "difficulty": "easy",',
      '      "stem": "函数 $y = \\sin x$ 的导数是？",',
      '      "options": ["A. $\\cos x$", "B. $-\\cos x$", "C. $\\sin x$", "D. $-\\sin x$"],',
      '      "answer": "A",',
      '      "explanation": "由基本求导表直接得 $(\\sin x)\'=\\cos x$。",',
      '      "refs": ["P1"]',
      '    }',
      '  ]',
      '}',
      '```',
    ].join('\n');

    const ch1Imp = await svc.importBridgeResult(course.id, 'lecture_chapter:ch_01', {
      rawText: ch1MarkdownPayload,
      providerLabel: 'antigravity-sub',
    });
    expect(ch1Imp.courseStatus).toBe('partial');
    expect(ch1Imp.stats.completedChapterCount).toBe(1);
    expect(ch1Imp.details.formulaCount).toBe(1);
    expect(ch1Imp.details.questionCount).toBe(1);

    // Check LaTeX backslash repair preserved \frac and \to intact!
    const ch1Notes = await svc.store.loadChapterNotes(course.id, 'ch_01');
    expect(ch1Notes).not.toBeNull();
    expect(ch1Notes!.formulas[0]!.latex).toContain('\\frac{df}{dx}');
    expect(ch1Notes!.formulas[0]!.latex).toContain('\\to');
    expect(ch1Notes!.summary.keyTakeaways[0]!.citations[0]!.kind).toBe('pdf');
    expect(ch1Notes!.summary.keyTakeaways[0]!.citations[0]!.page).toBe(1);

    // Import ch_02 (verified by VLM -> citation confidence MUST be 'high'!)
    await svc.importBridgeResult(course.id, 'lecture_chapter:ch_02', {
      rawText: JSON.stringify({
        summary: {
          overview: '罗尔中值定理核心条件与结论。',
          keyTakeaways: [{ text: '闭区间连续、开区间可导且端点值相等必有驻点', refs: ['P2'] }],
          examFocus: [{ text: '中值定理证明题', refs: ['P2'] }],
        },
        formulas: [
          { name: '罗尔定理', latex: "f'(\\xi)=0", variables: '\\xi \\in (a,b)', refs: ['P2'] },
        ],
        full: { concepts: [], derivations: [], examples: [], pitfalls: [] },
        supplements: [],
        questions: [
          {
            type: 'short_answer',
            difficulty: 'medium',
            stem: '简述罗尔定理的三个前提条件。',
            answer: '闭区间连续、开区间可导、两端点函数值相等。',
            explanation: '由原页定理表述直接给出。',
            refs: ['P2'],
          },
        ],
      }),
      providerLabel: 'antigravity-sub',
    });
    const ch2Notes = await svc.store.loadChapterNotes(course.id, 'ch_02');
    expect(ch2Notes!.formulas[0]!.confidence).toBe('high');

    // D. Exercise batch dual modes: first test extract_only (blanking unanswered & inferred answers!)
    const exExport1 = await svc.exportBridgeTask(course.id, 'exercise_batch:ch_03:b01', {
      solveMode: 'extract_only',
    });
    expect(exExport1.taskId).toBe('exercise_batch:ch_03:b1');
    expect(exExport1.systemPrompt).toBe(EXERCISE_EXTRACT_ONLY_SYSTEM_PROMPT);
    expect(exExport1.allowedRefs).toEqual(['P3', 'P4']);

    const exImp1 = await svc.importBridgeResult(course.id, 'exercise_batch:ch_03:b1', {
      solveMode: 'extract_only',
      providerLabel: 'codex-sub',
      rawText: JSON.stringify({
        questions: [
          {
            sourceNumber: '习题3-1',
            answerInferred: true, // Even if agent accidentally inferred in extract_only, engine MUST blank it!
            type: 'calculation',
            difficulty: 'easy',
            stem: '求函数 $y = x^3$ 的导数。',
            answer: '3x^2',
            explanation: '不应该保留的猜答',
            refs: ['P3'],
          },
          {
            sourceNumber: '习题3-2',
            answerInferred: false,
            type: 'calculation',
            difficulty: 'easy',
            stem: '求函数 $y = e^{2x}$ 的导数。',
            answer: '',
            explanation: '',
            refs: ['P3'],
          },
        ],
        answerEntries: [],
        questionTypes: ['求导计算题'],
        pitfalls: [{ text: '复合函数求导勿漏链式法则系数', refs: ['P3'] }],
        formulas: [],
      }),
    });
    expect(exImp1.details.assembledChapter).toBe(false);
    expect(exImp1.details.completedBatches).toBe(1);
    expect(exImp1.details.totalBatches).toBe(2);

    // Import batch 2 in extract_only -> all 2/2 batches complete -> auto-assembles ch_03!
    const exImp2 = await svc.importBridgeResult(course.id, 'exercise_batch:ch_03:b2', {
      solveMode: 'extract_only',
      providerLabel: 'codex-sub',
      rawText: JSON.stringify({
        questions: [
          {
            sourceNumber: '习题3-5',
            answerInferred: false,
            type: 'calculation',
            difficulty: 'medium',
            stem: '计算定积分 $\\int_0^1 x\\,dx$。',
            answer: '1/2',
            explanation: '原书直接给出答案 1/2。',
            refs: ['P5'],
          },
          {
            sourceNumber: '习题3-6',
            answerInferred: false,
            type: 'calculation',
            difficulty: 'medium',
            stem: '如图所示，求函数图像在 $x=1$ 处的切线斜率。',
            answer: '',
            explanation: '',
            refs: ['P6'],
          },
        ],
        answerEntries: [],
        questionTypes: ['定积分计算'],
        pitfalls: [],
        formulas: [],
      }),
    });
    expect(exImp2.details.assembledChapter).toBe(true);
    expect(exImp2.details.completedBatches).toBe(2);
    expect(exImp2.courseStatus).toBe('ready');
    expect(exImp2.stats.completedChapterCount).toBe(3);

    // Verify extract_only stripped inferred answer on 习题3-1 (status='pending') and kept official 习题3-5
    const ch3Questions = await svc.getCourseQuestions(course.id, { chapterId: 'ch_03' });
    const q31 = ch3Questions.find((q) => q.sourceNumber === '习题3-1')!;
    const q35 = ch3Questions.find((q) => q.sourceNumber === '习题3-5')!;
    const q36 = ch3Questions.find((q) => q.sourceNumber === '习题3-6')!;
    expect(q31.answer).toBe('');
    expect(q31.answerStatus).toBe('pending');
    expect(q35.answer).toBe('1/2');
    expect(q35.answerStatus).toBe('official');
    expect(q36.answerStatus).toBe('pending');

    // Verify getCourseOverview reports ALL 3 chapters as 'ready' (100% hash parity!)
    const overview = (await svc.getCourseOverview(course.id))!;
    expect(overview.chapters.every((c) => c.notesStatus === 'ready')).toBe(true);

    // Pending tasks now surface ONLY the pending unanswered questions as question_solve!
    const pendingSolveList = await svc.listBridgeTasks(course.id, { solveMode: 'extract_only' });
    expect(pendingSolveList.tasks.every((t) => t.kind === 'question_solve')).toBe(true);
    expect(pendingSolveList.tasks.map((t) => t.questionId)).toContain(q31.id);
    expect(pendingSolveList.tasks.find((t) => t.questionId === q36.id)?.requiresVision).toBe(true);

    // E. question_solve: solve mode on pending q31 -> writes inferred override
    const solveExp = await svc.exportBridgeTask(course.id, `question_solve:${q31.id}`, {
      questionMode: 'solve',
    });
    expect(solveExp.userPrompt).toContain('习题3-1');
    const solveImp = await svc.importBridgeResult(course.id, `question_solve:${q31.id}`, {
      questionMode: 'solve',
      rawText: JSON.stringify({
        answer: '$3x^2$',
        explanation: "应用幂函数求导法则 $(x^n)'=nx^{n-1}$，取 $n=3$ 得 $3x^2$。",
      }),
    });
    expect(solveImp.kind).toBe('question_solve');
    expect(solveImp.details.questionMode).toBe('solve');
    const q31AfterSolve = (await svc.getCourseQuestions(course.id)).find((q) => q.id === q31.id)!;
    expect(q31AfterSolve.answer).toBe('$3x^2$');
    expect(q31AfterSolve.answerStatus).toBe('inferred');

    // F. question_solve: diagram_only on official q35 -> STRICTLY preserves official answer & explanation!
    await svc.updateQuestionOverride(course.id, q35.id, { userNote: '我的专属错题批注' });
    const diagExp = await svc.exportBridgeTask(course.id, `question_solve:${q35.id}`, {
      questionMode: 'diagram_only',
    });
    expect(diagExp.userPrompt).toContain('已有答案');
    const diagImp = await svc.importBridgeResult(course.id, `question_solve:${q35.id}`, {
      questionMode: 'diagram_only',
      rawText: JSON.stringify({
        diagram: {
          kind: 'svg',
          code: '<svg viewBox="0 0 560 320" xmlns="http://www.w3.org/2000/svg"><polygon points="60,260 360,260 360,60" fill="#155E5F" fill-opacity="0.2" stroke="#155E5F" stroke-width="2"/><text x="210" y="290" font-size="13" fill="#141920">Area = 1/2</text></svg>',
          caption: '定积分几何面积示意图',
        },
      }),
    });
    expect(diagImp.details.hasDiagram).toBe(true);
    const q35AfterDiag = (await svc.getCourseQuestions(course.id)).find((q) => q.id === q35.id)!;
    expect(q35AfterDiag.answer).toBe('1/2');
    expect(q35AfterDiag.explanation).toBe('原书直接给出答案 1/2。');
    expect(q35AfterDiag.answerStatus).toBe('official');
    expect(q35AfterDiag.userNote).toBe('我的专属错题批注');
    expect(q35AfterDiag.diagram?.kind).toBe('svg');
    expect(q35AfterDiag.diagram?.caption).toBe('定积分几何面积示意图');

    // Also test exercise_batch in solve_all mode end-to-end (retaining answerInferred: true + auto-assembling!)
    const solveAllExp = await svc.exportBridgeTask(course.id, 'exercise_batch:ch_03:b1', {
      solveMode: 'solve_all',
    });
    expect(solveAllExp.systemPrompt).toBe(EXERCISE_SYSTEM_PROMPT);
    const solveAllB1 = await svc.importBridgeResult(course.id, 'exercise_batch:ch_03:b1', {
      solveMode: 'solve_all',
      providerLabel: 'gemini-sub',
      rawText: JSON.stringify({
        questions: [
          {
            sourceNumber: '习题3-1',
            answerInferred: true,
            type: 'calculation',
            difficulty: 'easy',
            stem: '求函数 $y = x^3$ 的导数。',
            answer: '$3x^2$',
            explanation: '由幂函数求导法则得 $3x^2$。',
            refs: ['P3'],
          },
        ],
        answerEntries: [],
        questionTypes: ['求导计算题'],
        pitfalls: [],
        formulas: [],
      }),
    });
    expect(solveAllB1.details.solveMode).toBe('solve_all');
    expect(solveAllB1.details.assembledChapter).toBe(false);
    const solveAllB2 = await svc.importBridgeResult(course.id, 'exercise_batch:ch_03:b2', {
      solveMode: 'solve_all',
      providerLabel: 'gemini-sub',
      rawText: JSON.stringify({
        questions: [
          {
            sourceNumber: '习题3-5',
            answerInferred: false,
            type: 'calculation',
            difficulty: 'medium',
            stem: '计算定积分 $\\int_0^1 x\\,dx$。',
            answer: '1/2',
            explanation: '原书直接给出答案 1/2。',
            refs: ['P5'],
          },
        ],
        answerEntries: [],
        questionTypes: ['定积分计算'],
        pitfalls: [],
        formulas: [],
      }),
    });
    expect(solveAllB2.details.assembledChapter).toBe(true);
    const ch3SolveAllQs = await svc.getCourseQuestions(course.id, { chapterId: 'ch_03' });
    const q31SolveAll = ch3SolveAllQs.find((q) => q.sourceNumber === '习题3-1')!;
    expect(q31SolveAll.answer).toBe('$3x^2$');
    expect(q31SolveAll.answerInferred).toBe(true);
    expect(q31SolveAll.answerStatus).toBe('inferred');
    const overviewAfterSolveAll = (await svc.getCourseOverview(course.id))!;
    expect(overviewAfterSolveAll.chapters.find((c) => c.id === 'ch_03')?.notesStatus).toBe('ready');
  });

  it('2. returns precise field-path ValidationError on invalid JSON/schema/unsafe SVG and supports resume + mastery/override preservation', async () => {
    const dir = await makeTmpDir();
    const dataDir = path.join(dir, 'data');
    const svc = new CourseNotesService({ dataDir });

    const mdContent = [
      '# 第一章 特征值与特征向量',
      '',
      '矩阵特征值与特征向量是线性代数的核心概念，若存在非零向量 x 满足 Ax = lambda x，则称 lambda 为矩阵 A 的特征值，x 为对应的特征向量。特征多项式 det(A - lambda I) = 0 的根即为全部特征值，且特征值之和等于矩阵的迹，特征值之积等于矩阵的行列式。',
      '',
      '# 第二章 正交变换与对称矩阵',
      '',
      '实对称矩阵的不同特征值对应的特征向量必然相互正交，因此任意实对称矩阵均可通过正交矩阵 Q 相似对角化，其中正交矩阵满足 Q^T Q = I。利用施密特正交化过程可以将同一特征空间内的线性无关特征向量化为标准正交基，进而构造所需的正交变换矩阵。',
    ].join('\n');
    const course = await svc.createCourse({
      title: '校验与断点续跑测试课',
      files: [{ name: 'linear-algebra.md', kind: 'md', content: mdContent }],
    });
    const ing = await svc.ingestCourse(course.id);
    expect(ing.chapters.length).toBe(2);

    // Invalid taskId format
    expect(() => parseBridgeTaskId('bad_task')).toThrow(ValidationError);
    expect(() => parseBridgeTaskId('vlm_page:src_1:0')).toThrow(ValidationError);
    expect(() => parseBridgeTaskId('exercise_batch:ch_01:x1')).toThrow(ValidationError);

    // Missing required fields + choice question with <2 options -> field-path ValidationError!
    await expect(
      svc.importBridgeResult(course.id, 'lecture_chapter:ch_01', {
        rawText: JSON.stringify({
          summary: { keyTakeaways: [] }, // missing overview!
          formulas: [],
          full: { concepts: [], derivations: [], examples: [], pitfalls: [] },
          supplements: [],
          questions: [
            {
              type: 'choice',
              difficulty: 'easy',
              stem: '单选项非法题',
              options: ['A. 唯一选项'],
              answer: 'A',
              explanation: '解析',
              refs: ['§1'],
            },
          ],
        }),
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ValidationError);
      const msg = (err as Error).message;
      expect(msg).toContain('summary.overview');
      expect(msg).toContain('questions[0].options');
      return true;
    });

    // Malformed non-JSON string -> ValidationError
    await expect(
      svc.importBridgeResult(course.id, 'lecture_chapter:ch_01', {
        rawText: '这不是 JSON，只是一段普通对话回复。',
      }),
    ).rejects.toThrow(ValidationError);

    // Valid import for ch_01
    await svc.importBridgeResult(course.id, 'lecture_chapter:ch_01', {
      rawText: JSON.stringify({
        summary: { overview: '特征值章节综述', keyTakeaways: [], examFocus: [] },
        formulas: [
          { name: '特征方程', latex: '\\det(A-\\lambda I)=0', variables: 'A:方阵', refs: ['§1'] },
        ],
        full: { concepts: [], derivations: [], examples: [], pitfalls: [] },
        supplements: [],
        questions: [
          {
            type: 'short_answer',
            difficulty: 'easy',
            stem: '写出特征方程。',
            answer: '$\\det(A-\\lambda I)=0$',
            explanation: '由 $(A-\\lambda I)x=0$ 有非零解推得。',
            refs: ['§1'],
          },
        ],
      }),
    });

    // Record user mastery + manual user_edited override on ch_01 question
    const ch1Q = (await svc.getCourseQuestions(course.id, { chapterId: 'ch_01' }))[0]!;
    await svc.setQuestionMastery(course.id, { questionId: ch1Q.id, status: 'wrong' });
    await svc.updateQuestionOverride(course.id, ch1Q.id, {
      answer: '用户手改标准答案',
      userNote: '考前必背',
    });

    // Reject unsafe <script> SVG in diagram_only with field path diagram.code
    await expect(
      svc.importBridgeResult(course.id, `question_solve:${ch1Q.id}`, {
        questionMode: 'diagram_only',
        rawText: JSON.stringify({
          diagram: {
            kind: 'svg',
            code: '<svg viewBox="0 0 100 100"><script>alert(1)</script></svg>',
          },
        }),
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as Error).message).toContain('diagram.code');
      return true;
    });

    // Resume check: listBridgeTasks skips completed ch_01 and lists only pending ch_02!
    const resumeList = await svc.listBridgeTasks(course.id);
    expect(resumeList.tasks.map((t) => t.taskId)).toEqual(['lecture_chapter:ch_02']);
    expect(resumeList.summary.completed).toBeGreaterThanOrEqual(1);
    const fullList = await svc.listBridgeTasks(course.id, { includeCompleted: true });
    expect(
      fullList.tasks.some((t) => t.taskId === 'lecture_chapter:ch_01' && t.status === 'completed'),
    ).toBe(true);

    // Import ch_02 and verify ch_01 mastery & user_edited override are 100% preserved!
    await svc.importBridgeResult(course.id, 'lecture_chapter:ch_02', {
      rawText: JSON.stringify({
        summary: { overview: '正交变换章节综述', keyTakeaways: [], examFocus: [] },
        formulas: [],
        full: { concepts: [], derivations: [], examples: [], pitfalls: [] },
        supplements: [],
        questions: [
          {
            type: 'short_answer',
            difficulty: 'easy',
            stem: '正交矩阵满足什么等式？',
            answer: '$Q^T Q = I$',
            explanation: '正交矩阵逆等于转置。',
            refs: ['§3'],
          },
        ],
      }),
    });

    const masteryAfter = await svc.getCourseMastery(course.id);
    expect(masteryAfter.items[ch1Q.id]?.status).toBe('wrong');
    const q1After = (await svc.getCourseQuestions(course.id)).find((q) => q.id === ch1Q.id)!;
    expect(q1After.answer).toBe('用户手改标准答案');
    expect(q1After.answerStatus).toBe('user_edited');
    expect(q1After.userNote).toBe('考前必背');
  });

  it('3. finalizeBridgeCourse reclassifies scanned exercise chapters while protecting existing notes, backfills answer_key offline (zero LLM), rebuilds Anki & enforces readOnly guards', async () => {
    const dir = await makeTmpDir();
    const dataDir = path.join(dir, 'data');
    const svc = new CourseNotesService({ dataDir });

    // Course with:
    // - Source 1 (auto): ch_01 (scanned page with existing notes -> MUST BE PROTECTED!), ch_02 (scanned pages without notes & neutral bookmark -> MUST BE PROMOTED lecture -> exercise!)
    // - Source 2 (answer_key): answer key PDF with scanned page + text page
    const mainPdf = buildSyntheticPdf({
      bookmarks: [
        { title: '第一章 已有笔记扫描章', page: 1, level: 0 },
        { title: '第二章 扫描巩固专题', page: 2, level: 0 },
      ],
      pages: [{ scanned: true }, { scanned: true }, { scanned: true }],
    });
    const answerKeyPdf = buildSyntheticPdf({
      pages: [
        {
          lines: [
            { text: '第二章 参考答案', size: 15, bold: true },
            { text: '习题2-1 答案：42。解析：直接由线性性质得出。', size: 11 },
            { text: '习题2-2 答案：B。解析：选项 B 满足约束条件。', size: 11 },
          ],
        },
        { scanned: true },
      ],
    });

    const created = await svc.createCourse({
      title: '收尾重分类与离线答案回填课',
      files: [
        { name: 'main-scan.pdf', kind: 'pdf', buffer: mainPdf, contentMode: 'auto' },
        { name: 'answers.pdf', kind: 'pdf', buffer: answerKeyPdf, contentMode: 'answer_key' },
      ],
    });
    const ing = await svc.ingestCourse(created.id);
    const mainSrcId = ing.course.sources[0]!.id;
    const akSrcId = ing.course.sources[1]!.id;
    // Before VLM OCR, both scanned chapters with neutral bookmarks start as lecture
    expect(ing.chapters[0]!.kind).toBe('lecture');
    expect(ing.chapters[1]!.kind).toBe('lecture');

    // Verify answer_key scanned page uses VLM_OCR_ANSWER_KEY_PROMPT
    const akVlmExp = await svc.exportBridgeTask(created.id, `vlm_page:${akSrcId}:2`);
    expect(akVlmExp.systemPrompt).toBe(VLM_OCR_ANSWER_KEY_PROMPT);

    // Import VLM text for p1, p2, p3 of mainPdf (all look heavily like exercises!)
    const exerciseLookingText = [
      '习题1-1 计算极限 lim (sin x)/x。',
      '习题1-2 求函数导数。',
      '习题1-3 证明中值定理。',
      '1. 选择题 A. 1 B. 2 C. 3 D. 4',
    ].join('\n');
    await svc.importBridgeResult(created.id, `vlm_page:${mainSrcId}:1`, {
      rawText: exerciseLookingText,
    });
    await svc.importBridgeResult(created.id, `vlm_page:${mainSrcId}:2`, {
      rawText: [
        '第二章 课后习题',
        '习题2-1 已知线性变换，求最终结果。',
        '习题2-2 下列哪项正确？A. 错 B. 对 C. 错 D. 错',
        '习题2-3 额外练习题。',
      ].join('\n'),
    });
    await svc.importBridgeResult(created.id, `vlm_page:${mainSrcId}:3`, {
      rawText: '习题2-4 求矩阵秩。\n习题2-5 证明线性无关。\n习题2-6 计算行列式。',
    });

    // Generate lecture notes for ch_01 BEFORE finalize -> ch_01 MUST be protected from reclassification!
    await svc.importBridgeResult(created.id, 'lecture_chapter:ch_01', {
      rawText: JSON.stringify({
        summary: {
          overview: '已有笔记的第一章，受保护不被重分类覆盖。',
          keyTakeaways: [{ text: '极限与导数核心结论', refs: ['P1-1'] }],
          examFocus: [],
        },
        formulas: [],
        full: { concepts: [], derivations: [], examples: [], pitfalls: [] },
        supplements: [],
        questions: [],
      }),
    });

    // Run finalize #1: ch_01 protected, ch_02 promoted to exercise!
    const fin1 = await svc.finalizeBridgeCourse(created.id);
    expect(fin1.reclassification.protectedChapterIds).toContain('ch_01');
    expect(fin1.reclassification.promotedExerciseChapterIds).toContain('ch_02');
    expect(fin1.chapters.find((c) => c.id === 'ch_01')?.kind).toBe('lecture');
    expect(fin1.chapters.find((c) => c.id === 'ch_02')?.kind).toBe('exercise');
    // ch_01 notes remain intact!
    expect((await svc.store.loadChapterNotes(created.id, 'ch_01'))?.summary.overview).toContain(
      '受保护',
    );

    // Verify promoted exercise page uses VLM_OCR_EXERCISE_PROMPT when exported
    const exVlmExp = await svc.exportBridgeTask(created.id, `vlm_page:${mainSrcId}:2`);
    expect(exVlmExp.systemPrompt).toBe(VLM_OCR_EXERCISE_PROMPT);

    // Now import ch_02 exercise batch in auto (which resolves to extract_only due to answer_key!)
    const exList = await svc.listBridgeTasks(created.id, { kinds: ['exercise_batch'] });
    expect(exList.solveMode).toBe('extract_only');
    expect(exList.tasks).toHaveLength(1);
    await svc.importBridgeResult(created.id, exList.tasks[0]!.taskId, {
      rawText: JSON.stringify({
        questions: [
          {
            sourceNumber: '习题2-1',
            answerInferred: false,
            type: 'calculation',
            difficulty: 'medium',
            stem: '已知线性变换，求最终结果。',
            answer: '',
            explanation: '',
            refs: ['P1-2'],
          },
          {
            sourceNumber: '习题2-2',
            answerInferred: false,
            type: 'choice',
            difficulty: 'easy',
            stem: '下列哪项正确？',
            options: ['A. 错', 'B. 对', 'C. 错', 'D. 错'],
            answer: '',
            explanation: '',
            refs: ['P1-2'],
          },
        ],
        answerEntries: [],
        questionTypes: ['计算题', '选择题'],
        pitfalls: [],
        formulas: [],
      }),
    });

    // Manually edit 习题2-2 before backfill -> finalize MUST preserve user_edited and backfill 习题2-1!
    const ch2QsBefore = await svc.getCourseQuestions(created.id, { chapterId: 'ch_02' });
    const q21 = ch2QsBefore.find((q) => q.sourceNumber === '习题2-1')!;
    const q22 = ch2QsBefore.find((q) => q.sourceNumber === '习题2-2')!;
    expect(q21.answerStatus).toBe('pending');
    await svc.updateQuestionOverride(created.id, q22.id, { answer: '手改答案B+' });

    // Run finalize #2: triggers zero-LLM offline answer_key backfill + Anki CSV rebuild!
    const fin2 = await svc.finalizeBridgeCourse(created.id);
    expect(fin2.backfill.ran).toBe(true);
    expect(fin2.backfill.extractedCount).toBeGreaterThanOrEqual(2);
    expect(fin2.backfill.matchedCount).toBe(1);
    expect(fin2.backfill.preservedUserEditedCount).toBe(1);
    expect(fin2.course.status).toBe('ready');
    expect(fin2.stats.ankiCardCount).toBeGreaterThan(0);

    const ch2QsAfter = await svc.getCourseQuestions(created.id, { chapterId: 'ch_02' });
    const q21After = ch2QsAfter.find((q) => q.id === q21.id)!;
    const q22After = ch2QsAfter.find((q) => q.id === q22.id)!;
    expect(q21After.answer).toContain('42');
    expect(q21After.answerStatus).toBe('official');
    expect(q22After.answer).toBe('手改答案B+');
    expect(q22After.answerStatus).toBe('user_edited');

    const ankiRes = await svc.exportAnkiCsv(created.id, { format: 'anki-csv', writeFile: false });
    expect(parseAnkiCsv(ankiRes.csv).rows.length).toBeGreaterThanOrEqual(2);

    // Read-only demo guards (both CourseNotesService({ readOnly: true }) AND built-in demo course)
    await svc.ensureDemoCourse();
    await expect(
      svc.importBridgeResult(DEMO_COURSE_ID, 'lecture_chapter:ch_01', { rawText: '{}' }),
    ).rejects.toThrow(ReadOnlyCourseError);
    await expect(svc.finalizeBridgeCourse(DEMO_COURSE_ID)).rejects.toThrow(ReadOnlyCourseError);

    const roSvc = new CourseNotesService({ dataDir: dir, readOnly: true });
    await expect(roSvc.listBridgeTasks(created.id)).rejects.toThrow(ReadOnlyDemoError);
    await expect(roSvc.exportBridgeTask(created.id, 'lecture_chapter:ch_01')).rejects.toThrow(
      ReadOnlyDemoError,
    );
    await expect(
      roSvc.importBridgeResult(created.id, 'lecture_chapter:ch_01', { rawText: '{}' }),
    ).rejects.toThrow(ReadOnlyDemoError);
    await expect(roSvc.finalizeBridgeCourse(created.id)).rejects.toThrow(ReadOnlyDemoError);
  });

  it('4. [C-P0-1 / D-P2-2] protects official & user_edited answers from solve overwrite unless forced, enforces diagram_only mode identity, and blocks diagram-only payload in solve mode', async () => {
    const dir = await makeTmpDir();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });

    const pdfBuf = buildSyntheticPdf({
      bookmarks: [{ title: '第一章 同步习题', page: 1, level: 0 }],
      pages: [
        {
          lines: [
            { text: '第一章 同步习题', size: 15, bold: true },
            { text: "习题1-1 求导数 (x^2)'。答：2x", size: 11 },
            { text: "习题1-2 求导数 (x^3)'。", size: 11 },
          ],
        },
      ],
    });
    const created = await svc.createCourse({
      title: '单题答案保护回归课',
      files: [{ name: 'ex.pdf', kind: 'pdf', buffer: pdfBuf, contentMode: 'exercise' }],
    });
    await svc.ingestCourse(created.id);
    await svc.importBridgeResult(created.id, 'exercise_batch:ch_01:b1', {
      solveMode: 'extract_only',
      rawText: JSON.stringify({
        questions: [
          {
            sourceNumber: '习题1-1',
            answerInferred: false,
            type: 'calculation',
            difficulty: 'easy',
            stem: "求导数 $(x^2)'$。",
            answer: '2x',
            explanation: '原书直接给出。',
            refs: ['P1'],
          },
          {
            sourceNumber: '习题1-2',
            answerInferred: false,
            type: 'calculation',
            difficulty: 'easy',
            stem: "求导数 $(x^3)'$。",
            answer: '',
            explanation: '',
            refs: ['P1'],
          },
        ],
        answerEntries: [],
        questionTypes: ['计算题'],
        pitfalls: [],
        formulas: [],
      }),
    });

    const qs = await svc.getCourseQuestions(created.id);
    const qOfficial = qs.find((q) => q.sourceNumber === '习题1-1')!;
    const qUserEdited = qs.find((q) => q.sourceNumber === '习题1-2')!;
    await svc.updateQuestionOverride(created.id, qUserEdited.id, { answer: '我的手改答案 3x^2' });

    // Refuses overwriting official answer without force
    await expect(
      svc.importBridgeResult(created.id, `question_solve:${qOfficial.id}`, {
        rawText: JSON.stringify({ answer: 'AI胡猜答案', explanation: '不应写入' }),
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as Error).message).toContain('official');
      return true;
    });

    // Refuses overwriting user_edited answer without force
    await expect(
      svc.importBridgeResult(created.id, `question_solve:${qUserEdited.id}`, {
        rawText: JSON.stringify({ answer: 'AI覆盖手改', explanation: '不应写入' }),
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as Error).message).toContain('user_edited');
      return true;
    });

    // Refuses diagram-only payload accidentally submitted in solve mode (on a pending/inferred question)
    await svc.importBridgeResult(created.id, `question_solve:${qOfficial.id}`, {
      force: true,
      rawText: JSON.stringify({ answer: '2x（强制覆盖）', explanation: '显式 force 允许覆盖' }),
    });
    expect(
      (await svc.getCourseQuestions(created.id)).find((q) => q.id === qOfficial.id)?.answer,
    ).toBe('2x（强制覆盖）');

    await expect(
      svc.importBridgeResult(created.id, `question_solve:${qOfficial.id}`, {
        questionMode: 'solve',
        rawText: JSON.stringify({
          diagram: { kind: 'mermaid', code: 'flowchart LR\n  A[x^2] --> B[2x]' },
        }),
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as Error).message).toContain('--mode diagram_only');
      return true;
    });

    // Explicit taskId suffix `question_solve:<id>:diagram_only` works without --mode and preserves user_edited answer!
    const diagList = await svc.listBridgeTasks(created.id, {
      kinds: ['question_solve'],
      questionMode: 'diagram_only',
    });
    expect(diagList.tasks.map((t) => t.taskId)).toContain(
      `question_solve:${qUserEdited.id}:diagram_only`,
    );

    const diagRes = await svc.importBridgeResult(
      created.id,
      `question_solve:${qUserEdited.id}:diagram_only`,
      {
        rawText: JSON.stringify({
          diagram: {
            kind: 'mermaid',
            code: 'flowchart TD\n  A[x^3] --> B[3x^2]',
            caption: '幂函数求导',
          },
        }),
      },
    );
    expect(diagRes.details.questionMode).toBe('diagram_only');
    const qUserAfter = (await svc.getCourseQuestions(created.id)).find(
      (q) => q.id === qUserEdited.id,
    )!;
    expect(qUserAfter.answer).toBe('我的手改答案 3x^2');
    expect(qUserAfter.answerStatus).toBe('user_edited');
    expect(qUserAfter.diagram?.kind).toBe('mermaid');

    // Mode mismatch between taskId suffix and questionMode option fails fast
    await expect(
      svc.importBridgeResult(created.id, `question_solve:${qUserEdited.id}:diagram_only`, {
        questionMode: 'solve',
        rawText: '{}',
      }),
    ).rejects.toThrow(ValidationError);
  });

  it('5. [C-P2-2 / D-P0-1 / D-P1-6] shares unified cache identity across CLI/Web bridge & paid API resume (zero re-billing/overwrite) and prevents partial solve_all disguise', async () => {
    const dir = await makeTmpDir();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });

    const pdfBuf = buildSyntheticPdf({
      bookmarks: [
        { title: '第一章 扫描讲义', page: 1, level: 0 },
        { title: '第二章 同步习题', page: 2, level: 0 },
      ],
      pages: [
        { scanned: true },
        {
          lines: [
            { text: '第二章 同步习题（第一页）', size: 14, bold: true },
            {
              text: '习题2-1 设函数 f(x) = sin(x) 在全体实数域上连续可导，请根据导数定义与基本求导公式求其一阶导函数。',
              size: 11,
            },
          ],
        },
        {
          lines: [
            { text: '第二章 同步习题（第二页）', size: 14, bold: true },
            {
              text: '习题2-2 设函数 g(x) = cos(x) 在全体实数域上连续可导，请根据导数定义与三角函数求导公式求其一阶导函数。',
              size: 11,
            },
          ],
        },
        {
          lines: [
            { text: '第二章 同步习题（第三页）', size: 14, bold: true },
            {
              text: '习题2-3 设指数函数 h(x) = e^x 在全体实数域上连续可导，请写出其一阶导函数及二阶导函数表达式。',
              size: 11,
            },
          ],
        },
      ],
    });
    const created = await svc.createCourse({
      title: '桥接与正常构建互通测试课',
      files: [
        {
          name: 'mix.pdf',
          kind: 'pdf',
          buffer: pdfBuf,
          contentMode: 'auto',
          exercisePageRanges: [{ start: 2, end: 4 }],
        },
      ],
    });
    const ing = await svc.ingestCourse(created.id);
    const srcId = ing.course.sources[0]!.id;

    // 1. Import VLM, lecture, and 2 exercise batches with DIFFERENT providerLabels (CLI + Web)
    await svc.importBridgeResult(created.id, `vlm_page:${srcId}:1`, {
      providerLabel: 'agent-subscription',
      rawText: '第一章 扫描讲义\n微积分基本定理建立微分与积分之间的互逆联系。',
    });
    const vlmArt = await svc.store.loadVlmPage(created.id, srcId, 1);
    expect(vlmArt?.hashModel).toBe(BRIDGE_HASH_MODEL);

    await svc.importBridgeResult(created.id, 'lecture_chapter:ch_01', {
      providerLabel: 'agent-subscription',
      rawText: JSON.stringify({
        summary: {
          overview: '微积分基本定理核心内容（桥接精校版）。',
          keyTakeaways: [{ text: '牛顿-莱布尼茨公式连接定积分与原函数', refs: ['P1'] }],
          examFocus: [],
        },
        formulas: [],
        full: { concepts: [], derivations: [], examples: [], pitfalls: [] },
        supplements: [],
        questions: [],
      }),
    });

    await svc.importBridgeResult(created.id, 'exercise_batch:ch_02:b1', {
      providerLabel: 'agent-subscription',
      solveMode: 'solve_all',
      rawText: JSON.stringify({
        questions: [
          {
            sourceNumber: '习题2-1',
            answerInferred: true,
            type: 'calculation',
            difficulty: 'easy',
            stem: '求 $\\sin(x)$ 的导数。',
            answer: '$\\cos(x)$',
            explanation: '桥接批1精校解析。',
            refs: ['P2'],
          },
          {
            sourceNumber: '习题2-2',
            answerInferred: true,
            type: 'calculation',
            difficulty: 'easy',
            stem: '求 $\\cos(x)$ 的导数。',
            answer: '$-\\sin(x)$',
            explanation: '桥接批1精校解析。',
            refs: ['P3'],
          },
        ],
        answerEntries: [],
        questionTypes: ['求导'],
        pitfalls: [],
        formulas: [],
      }),
    });
    const exB2Res = await svc.importBridgeResult(created.id, 'exercise_batch:ch_02:b2', {
      providerLabel: 'web-ai-paste',
      solveMode: 'solve_all',
      rawText: JSON.stringify({
        questions: [
          {
            sourceNumber: '习题2-3',
            answerInferred: true,
            type: 'calculation',
            difficulty: 'easy',
            stem: '求 $e^x$ 的导数。',
            answer: '$e^x$',
            explanation: '桥接批2精校解析。',
            refs: ['P4'],
          },
        ],
        answerEntries: [],
        questionTypes: ['求导'],
        pitfalls: [],
        formulas: [],
      }),
    });
    expect(exB2Res.details.assembledChapter).toBe(true);

    // 2. Now configure real LLM + VLM models and run normal build resume -> ZERO paid LLM/VLM calls & ZERO overwrites!
    await svc.configStore.save({
      llm: {
        preset: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-test-fake',
        model: 'deepseek-chat',
        supportsVision: false,
        jsonMode: 'json_object',
        maxOutputTokens: 4096,
        timeoutMs: 30_000,
        concurrency: 2,
        pricing: {
          inputPerMTok: 2,
          outputPerMTok: 8,
          imagePerPage: 0,
          currency: 'CNY',
          charsPerToken: 1.6,
        },
      },
      vlm: {
        preset: 'qwen',
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiKey: 'sk-test-vlm',
        model: 'qwen-vl-max',
        supportsVision: true,
        jsonMode: 'json_object',
        maxOutputTokens: 4096,
        timeoutMs: 30_000,
        concurrency: 2,
        pricing: {
          inputPerMTok: 3,
          outputPerMTok: 9,
          imagePerPage: 0.015,
          currency: 'CNY',
          charsPerToken: 1.6,
        },
      },
    });
    const ledgerPath = path.join(dir, 'resume-ledger.jsonl');
    const job = await svc.startBuildJob(created.id, {
      mode: 'full',
      useMock: true,
      mockVlm: true,
      mockOptions: { ledgerPath },
      awaitCompletion: true,
    });
    expect(job.status).toBe('completed');
    const ledgerExists = await fs.access(ledgerPath).then(
      () => true,
      () => false,
    );
    const ledgerLines = ledgerExists
      ? (await fs.readFile(ledgerPath, 'utf8')).trim().split('\n').filter(Boolean)
      : [];
    expect(ledgerLines).toHaveLength(0);
    // Bridge-imported curated notes stayed intact (never overwritten!)
    const ch1NotesAfter = await svc.store.loadChapterNotes(created.id, 'ch_01');
    expect(ch1NotesAfter?.summary.overview).toContain('桥接精校版');

    // 3. [D-P1-6] Partial solve_all chapter (:partial) + appended answer_key MUST mark old solve_all batch pending in BOTH list & export!
    const ch2Notes = (await svc.store.loadChapterNotes(created.id, 'ch_02'))!;
    await svc.store.saveChapterNotes(created.id, {
      ...ch2Notes,
      inputHash: `${ch2Notes.inputHash}:partial`,
    });
    await svc.appendSourcesToCourse(created.id, {
      files: [
        {
          name: 'ak.pdf',
          kind: 'pdf',
          contentMode: 'answer_key',
          buffer: buildSyntheticPdf({
            pages: [{ lines: [{ text: '习题2-1 答案：cos(x)', size: 11 }] }],
          }),
        },
      ],
    });
    const listAfterAk = await svc.listBridgeTasks(created.id, {
      kinds: ['exercise_batch'],
      includeCompleted: true,
    });
    expect(listAfterAk.solveMode).toBe('extract_only');
    expect(listAfterAk.tasks.every((t) => t.status === 'pending')).toBe(true);
    const expAfterAk = await svc.exportBridgeTask(created.id, 'exercise_batch:ch_02:b1');
    expect(expAfterAk.status).toBe('pending');
  });

  it('6. [D-P0-2 / D-P1-4 / D-P1-5 / D-P2-1 / D-P2-5] rejects empty shells, omitted answerInferred, forged refs, malformed diagrams (Mermaid/SVG/unknown kind), and warns on lecture array cap slicing', async () => {
    const dir = await makeTmpDir();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });

    const pdfBuf = buildSyntheticPdf({
      bookmarks: [
        { title: '第一章 讲义', page: 1, level: 0 },
        { title: '第二章 习题', page: 2, level: 0 },
      ],
      pages: [
        { lines: [{ text: '第一章 讲义正文：牛顿第二定律 F = ma。', size: 11 }] },
        { lines: [{ text: '习题2-1 已知 m=2, a=3，求 F。', size: 11 }] },
      ],
    });
    const created = await svc.createCourse({
      title: '严格契约校验课',
      files: [
        {
          name: 'strict.pdf',
          kind: 'pdf',
          buffer: pdfBuf,
          contentMode: 'auto',
          exercisePageRanges: [{ start: 2, end: 2 }],
        },
      ],
    });
    await svc.ingestCourse(created.id);

    // D-P0-2: Empty shell rejected for both exercise_batch ({}) and lecture_chapter ({"summary":{"overview":"x"}})
    await expect(
      svc.importBridgeResult(created.id, 'exercise_batch:ch_02:b1', {
        solveMode: 'extract_only',
        rawText: '{}',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as Error).message).toContain('questions');
      return true;
    });

    await expect(
      svc.importBridgeResult(created.id, 'lecture_chapter:ch_01', {
        rawText: JSON.stringify({ summary: { overview: 'x' } }),
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as Error).message).toContain('full');
      return true;
    });

    // D-P1-4: Omitted answerInferred rejected in exercise_batch (both solve_all and non-empty extract_only)
    await expect(
      svc.importBridgeResult(created.id, 'exercise_batch:ch_02:b1', {
        solveMode: 'extract_only',
        rawText: JSON.stringify({
          questions: [
            {
              sourceNumber: '习题2-1',
              type: 'calculation',
              difficulty: 'easy',
              stem: '求 F。',
              answer: '6',
              explanation: 'F=ma=6',
              refs: ['P2'],
            },
          ],
          answerEntries: [],
          questionTypes: ['计算题'],
          pitfalls: [],
          formulas: [],
        }),
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as Error).message).toContain('questions[0].answerInferred');
      return true;
    });

    // D-P1-5: Forged refs ("P999") & unauthorized supplements fail with exact field paths
    await expect(
      svc.importBridgeResult(created.id, 'lecture_chapter:ch_01', {
        rawText: JSON.stringify({
          summary: {
            overview: '综述',
            keyTakeaways: [{ text: '结论', refs: ['P1', 'P999'] }],
            examFocus: [],
          },
          formulas: [],
          full: { concepts: [], derivations: [], examples: [], pitfalls: [] },
          supplements: [{ title: '伪造补充', content: '讲义外', refs: ['P1'] }],
          questions: [],
        }),
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ValidationError);
      const msg = (err as Error).message;
      expect(msg).toContain('summary.keyTakeaways[0].refs[1]');
      expect(msg).toContain('P999');
      expect(msg).toContain('supplements');
      return true;
    });

    // D-P2-1: Malformed optional diagram (unknown kind / broken Mermaid / unsafe SVG) fails with diagram.* path!
    expect(validateMermaidSyntax('not a valid mermaid diagram').ok).toBe(false);
    expect(validateMermaidSyntax('flowchart TD\n  A[unclosed').ok).toBe(false);
    expect(validateMermaidSyntax('flowchart TD\n  A[开始] --> B[结束]').ok).toBe(true);

    await expect(
      svc.importBridgeResult(created.id, 'lecture_chapter:ch_01', {
        rawText: JSON.stringify({
          summary: {
            overview: '综述',
            keyTakeaways: [{ text: '结论', refs: ['P1'] }],
            examFocus: [],
          },
          formulas: [],
          full: {
            concepts: [
              {
                title: '牛顿第二定律',
                explanation: 'F=ma',
                diagram: { kind: 'plantuml', code: '@startuml' },
                refs: ['P1'],
              },
            ],
            derivations: [],
            examples: [],
            pitfalls: [],
          },
          supplements: [],
          questions: [
            {
              type: 'short_answer',
              difficulty: 'easy',
              stem: '写出牛顿第二定律。',
              answer: 'F=ma',
              explanation: '基本定律',
              diagram: { kind: 'mermaid', code: 'gibberish invalid diagram' },
              refs: ['P1'],
            },
          ],
        }),
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ValidationError);
      const msg = (err as Error).message;
      expect(msg).toContain('full.concepts[0].diagram.kind');
      expect(msg).toContain('questions[0].diagram.code');
      return true;
    });

    // D-P2-5 + D-P1-4: Lecture import with 10 formulas warns about cap (8) and defaults lecture question answerInferred=true
    const tenFormulas = Array.from({ length: 10 }, (_, idx) => ({
      name: `公式${idx + 1}`,
      latex: `F_${idx + 1} = m a_${idx + 1}`,
      variables: 'F:力',
      refs: ['P1'],
    }));
    const lecImp = await svc.importBridgeResult(created.id, 'lecture_chapter:ch_01', {
      rawText: JSON.stringify({
        summary: {
          overview: '牛顿力学核心综述',
          keyTakeaways: [{ text: 'F=ma', refs: ['P1'] }],
          examFocus: [],
        },
        formulas: tenFormulas,
        full: { concepts: [], derivations: [], examples: [], pitfalls: [] },
        supplements: [],
        questions: [
          {
            type: 'short_answer',
            difficulty: 'easy',
            stem: '写出牛顿第二定律表达式。',
            answer: '$F = ma$',
            explanation: '由讲义直接给出。',
            refs: ['P1'],
          },
        ],
      }),
    });
    expect(lecImp.details.formulaCount).toBe(8);
    expect(
      lecImp.warnings.some((w) => w.includes('formulas') && w.includes('10') && w.includes('8')),
    ).toBe(true);
    const lecQ = (await svc.getCourseQuestions(created.id, { chapterId: 'ch_01' }))[0]!;
    expect(lecQ.answerInferred).toBe(true);
    expect(lecQ.answerStatus).toBe('inferred');
  });

  it('7. [D-P1-1 / D-P1-2 / D-P1-3 / D-P2-4] handles think tags, untagged fences, plain math starting with {, multi-candidate draft/ambiguity, full LaTeX escape repair + valid JSON round-trip, and truncation diagnostics', async () => {
    // D-P1-3: Comprehensive LaTeX command repair without control-char corruption AND lossless valid JSON round-trip!
    const latexBroken = String.raw`{"tex": "\boldsymbol{x} + \bm{y} + \tfrac{1}{2} + \textcolor{red}{a} + \tag{1} + \therefore + \rightleftharpoons + \rVert + \nRightarrow"}`;
    const repaired = repairAndParseJson(latexBroken) as { tex: string };
    expect(repaired.tex).toContain('\\boldsymbol{x}');
    expect(repaired.tex).toContain('\\bm{y}');
    expect(repaired.tex).toContain('\\tfrac{1}{2}');
    expect(repaired.tex).toContain('\\textcolor{red}{a}');
    expect(repaired.tex).toContain('\\tag{1}');
    expect(repaired.tex).toContain('\\therefore');
    expect(repaired.tex).toContain('\\rightleftharpoons');
    expect(repaired.tex).toContain('\\rVert');
    expect(repaired.tex).toContain('\\nRightarrow');
    expect(/[\x08\x09\x0c\x0d]/.test(repaired.tex)).toBe(false);

    // Reverse direction: valid JSON `"line1\natural number"` MUST keep literal LF!
    const validNaturalJson = '{"text":"line1\\natural number"}';
    const roundTrip = repairAndParseJson(validNaturalJson) as { text: string };
    expect(roundTrip.text).toBe('line1\natural number');

    // D-P2-4: Truncation diagnostics pinpoint innermost unfinished field path
    const truncDiag = diagnoseJsonTruncation(
      '{"questions":[{"stem":"Q1","answer":"A","explanation":"step 1"},{"stem":"Q2","explanation":"being cut off mid sentence',
    );
    expect(truncDiag.truncated).toBe(true);
    expect(truncDiag.fieldPath).toBe('questions[1].explanation');

    const dir = await makeTmpDir();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });
    const created = await svc.createCourse({
      title: '格式容错与候选选择测试课',
      files: [
        {
          name: 'scan.pdf',
          kind: 'pdf',
          buffer: buildSyntheticPdf({
            bookmarks: [{ title: '第一章 扫描章', page: 1, level: 0 }],
            pages: [{ scanned: true }, { scanned: true }, { scanned: true }],
          }),
        },
      ],
    });
    const ing = await svc.ingestCourse(created.id);
    const srcId = ing.course.sources[0]!.id;

    // D-P1-1: <think> + fenced JSON -> extracts clean text without think/wrapper
    await svc.importBridgeResult(created.id, `vlm_page:${srcId}:1`, {
      rawText:
        '<think>先检查示例 {"draft":true}</think>\n```json\n{"text":"真正正文：极限定义"}\n```',
    });
    expect((await svc.store.loadVlmPage(created.id, srcId, 1))?.text).toBe('真正正文：极限定义');

    // D-P1-1: Explanatory prefix + untagged ``` fence containing JSON -> extracts clean text
    await svc.importBridgeResult(created.id, `vlm_page:${srcId}:2`, {
      rawText: '识别结果如下：\n```\n{"text":"无标签围栏正文"}\n```',
    });
    expect((await svc.store.loadVlmPage(created.id, srcId, 2))?.text).toBe('无标签围栏正文');

    // D-P1-1: Plain math text starting with `{` is NOT wrongly rejected as broken JSON!
    await svc.importBridgeResult(created.id, `vlm_page:${srcId}:3`, {
      rawText: '{x | x > 0} 表示正实数集，满足 $x \\in \\mathbb{R}^+$。',
    });
    expect((await svc.store.loadVlmPage(created.id, srcId, 3))?.text).toBe(
      '{x | x > 0} 表示正实数集，满足 $x \\in \\mathbb{R}^+$。',
    );

    // D-P1-2: <think> containing set `{a,b}` followed by valid JSON succeeds!
    const validLectureObj = {
      summary: {
        overview: '最终版综述',
        keyTakeaways: [{ text: '核心结论', refs: ['P1'] }],
        examFocus: [],
      },
      formulas: [],
      full: { concepts: [], derivations: [], examples: [], pitfalls: [] },
      supplements: [],
      questions: [],
    };
    const thinkPlusJson = `<think>先考虑集合 {a, b} 与草稿 {"draft": true}</think>\n${JSON.stringify(validLectureObj)}`;
    const impThink = await svc.importBridgeResult(created.id, 'lecture_chapter:ch_01', {
      rawText: thinkPlusJson,
    });
    expect(impThink.courseStatus).toBe('ready');

    // D-P1-2: Two DIFFERENT valid JSON candidates trigger ambiguity error instead of silently picking draft!
    const secondValidObj = {
      ...validLectureObj,
      summary: { ...validLectureObj.summary, overview: '完全不同的第二个合法综述' },
    };
    await expect(
      svc.importBridgeResult(created.id, 'lecture_chapter:ch_01', {
        rawText:
          '草稿：\n```json\n' +
          JSON.stringify(validLectureObj) +
          '\n```\n终稿：\n```json\n' +
          JSON.stringify(secondValidObj) +
          '\n```',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as Error).message).toContain('冲突');
      return true;
    });

    // D-P2-4: Truncated JSON reports truncated: true and innermost unfinished field path
    await expect(
      svc.importBridgeResult(created.id, 'lecture_chapter:ch_01', {
        rawText: '{"summary":{"overview":"综述","keyTakeaways":[{"text":"很长的一段结论被截断',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ValidationError);
      const msg = (err as Error).message;
      expect(msg).toContain('truncated: true');
      expect(msg).toContain('summary.keyTakeaways[0].text');
      return true;
    });
  });

  it('8. [C-P1-2 / D-P1-7 / D-P1-8 / D-P1-9 / D-P1-11 / D-P2-3 / C-P2-4] verifies transactional rollback, snapshotHash staleness, persisted batchSize, budget sharding+merge, hash-safe reorder isolation, manual-override VLM recovery, and core outDir guard', async () => {
    const dir = await makeTmpDir();
    const dataDir = path.join(dir, 'data');
    const svc = new CourseNotesService({ dataDir });

    // A. Persisted exerciseBatchSize=3 + snapshotHash staleness + manual-override VLM recovery + core outDir guard + transactional rollback
    const pdfBuf = buildSyntheticPdf({
      bookmarks: [
        { title: '第一章 扫描讲义', page: 1, level: 0 },
        { title: '第二章 习题三页批', page: 2, level: 0 },
      ],
      pages: [
        { scanned: true },
        { lines: [{ text: '习题2-1 计算 1+1。', size: 11 }] },
        { lines: [{ text: '习题2-2 计算 2+2。', size: 11 }] },
        { lines: [{ text: '习题2-3 计算 3+3。', size: 11 }] },
      ],
    });
    const created = await svc.createCourse({
      title: '事务与快照与批大小测试课',
      files: [
        {
          name: 'course.pdf',
          kind: 'pdf',
          buffer: pdfBuf,
          contentMode: 'auto',
          exercisePageRanges: [{ start: 2, end: 4 }],
        },
      ],
    });
    const ing = await svc.ingestCourse(created.id, { exerciseBatchSize: 3 });
    const srcId = ing.course.sources[0]!.id;
    expect(ing.course.exerciseBatchSize).toBe(3);

    // D-P1-8: listBridgeTasks inherits exerciseBatchSize=3 -> 3 exercise pages = 1 batch (NOT 2 batches of 2)!
    const listInherited = await svc.listBridgeTasks(created.id, { kinds: ['exercise_batch'] });
    expect(listInherited.exerciseBatchSize).toBe(3);
    expect(listInherited.tasks).toHaveLength(1);
    expect(listInherited.tasks[0]!.pageStart).toBe(2);
    expect(listInherited.tasks[0]!.pageEnd).toBe(4);

    // C-P2-4: Core exportBridgeTask rejects unsafe outDir inside dataDir (including .lock / artifacts/notes)
    await expect(
      svc.exportBridgeTask(created.id, `vlm_page:${srcId}:1`, {
        renderPng: true,
        outDir: path.join(dataDir, 'courses', created.id, 'artifacts', 'notes'),
        renderPdfPage: async () => Buffer.from(MINIMAL_1X1_PNG_BASE64, 'base64'),
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as Error).message).toContain('安全拦截');
      return true;
    });

    // D-P1-7: Export lecture BEFORE VLM OCR -> import VLM OCR -> importing with old snapshotHash MUST fail!
    const staleLectureExport = await svc.exportBridgeTask(created.id, 'lecture_chapter:ch_01');
    expect(staleLectureExport.snapshotHash).toMatch(/^[a-f0-9]{16}$/);

    // D-P2-3: Set manual override, import VLM cache while manual active, then clear manual -> VLM cache automatically restored!
    await svc.saveManualPageText(created.id, {
      sourceId: srcId,
      page: 1,
      text: '临时手动补录文本',
    });
    await svc.importBridgeResult(created.id, `vlm_page:${srcId}:1`, {
      rawText: '第一章 扫描讲义\nVLM识别正文：拉格朗日中值定理。',
    });
    const cleared = await svc.saveManualPageText(created.id, {
      sourceId: srcId,
      page: 1,
      text: '',
    });
    const restoredPageMeta = cleared.course.sources[0]!.pages!.find((p) => p.page === 1)!;
    expect(restoredPageMeta.ocrStatus).toBe('vlm_done');
    const freshLectureExport = await svc.exportBridgeTask(created.id, 'lecture_chapter:ch_01');
    expect(freshLectureExport.userPrompt).toContain('拉格朗日中值定理');
    expect(freshLectureExport.snapshotHash).not.toBe(staleLectureExport.snapshotHash);

    await expect(
      svc.importBridgeResult(created.id, 'lecture_chapter:ch_01', {
        expectedSnapshotHash: staleLectureExport.snapshotHash,
        rawText: JSON.stringify({
          summary: {
            overview: '过期提示词产物',
            keyTakeaways: [{ text: '旧结论', refs: ['P1'] }],
            examFocus: [],
          },
          formulas: [],
          full: { concepts: [], derivations: [], examples: [], pitfalls: [] },
          supplements: [],
          questions: [],
        }),
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as Error).message).toContain('快照已过期');
      return true;
    });

    // C-P1-2: Transactional rollback when sync/commit fails mid-transaction!
    await expect(
      importBridgeResult(
        {
          store: svc.store,
          configStore: svc.configStore,
          onBeforeFinalizeStats: () => {
            throw new Error('simulated disk failure before commit');
          },
        },
        created.id,
        'lecture_chapter:ch_01',
        {
          expectedSnapshotHash: freshLectureExport.snapshotHash,
          rawText: JSON.stringify({
            summary: {
              overview: '应被回滚的笔记',
              keyTakeaways: [{ text: '回滚项', refs: ['P1'] }],
              examFocus: [],
            },
            formulas: [],
            full: { concepts: [], derivations: [], examples: [], pitfalls: [] },
            supplements: [],
            questions: [],
          }),
        },
      ),
    ).rejects.toThrow('simulated disk failure');
    // Both notes and questions files must NOT exist after rollback!
    expect(await svc.store.loadChapterNotes(created.id, 'ch_01')).toBeNull();
    expect(await svc.store.loadChapterQuestions(created.id, 'ch_01')).toBeNull();

    // B. D-P1-11: Lecture question reorder [A, B] -> [B, A] NEVER cross-contaminates mastery or overrides!
    const qA = {
      type: 'short_answer' as const,
      difficulty: 'easy' as const,
      stem: '题目 A：什么是拉格朗日中值定理？',
      answer: '存在中值点',
      explanation: '解析 A',
      refs: ['P1'],
    };
    const qB = {
      type: 'short_answer' as const,
      difficulty: 'easy' as const,
      stem: '题目 B：什么是柯西中值定理？',
      answer: '双函数中值',
      explanation: '解析 B',
      refs: ['P1'],
    };
    await svc.importBridgeResult(created.id, 'lecture_chapter:ch_01', {
      expectedSnapshotHash: freshLectureExport.snapshotHash,
      rawText: JSON.stringify({
        summary: {
          overview: '首版 [A, B]',
          keyTakeaways: [{ text: '中值定理', refs: ['P1'] }],
          examFocus: [],
        },
        formulas: [],
        full: { concepts: [], derivations: [], examples: [], pitfalls: [] },
        supplements: [],
        questions: [qA, qB],
      }),
    });
    const firstQs = await svc.getCourseQuestions(created.id, { chapterId: 'ch_01' });
    const origA = firstQs.find((q) => q.stem.includes('题目 A'))!;
    const origB = firstQs.find((q) => q.stem.includes('题目 B'))!;
    await svc.setQuestionMastery(created.id, { questionId: origA.id, status: 'wrong' });
    await svc.updateQuestionOverride(created.id, origA.id, { userNote: '只属于 A 的批注' });

    // Re-import with reversed order [B, A]
    await svc.importBridgeResult(created.id, 'lecture_chapter:ch_01', {
      rawText: JSON.stringify({
        summary: {
          overview: '重排 [B, A]',
          keyTakeaways: [{ text: '中值定理', refs: ['P1'] }],
          examFocus: [],
        },
        formulas: [],
        full: { concepts: [], derivations: [], examples: [], pitfalls: [] },
        supplements: [],
        questions: [qB, qA],
      }),
    });
    const reorderedQs = await svc.getCourseQuestions(created.id, { chapterId: 'ch_01' });
    const newA = reorderedQs.find((q) => q.stem.includes('题目 A'))!;
    const newB = reorderedQs.find((q) => q.stem.includes('题目 B'))!;
    expect(newA.id).toBe(origA.id);
    expect(newB.id).toBe(origB.id);
    expect(newA.userNote).toBe('只属于 A 的批注');
    expect(newB.userNote).toBeUndefined();
    const masteryMap = (await svc.getCourseMastery(created.id)).items;
    expect(resolveQuestionMastery(newA, masteryMap)?.status).toBe('wrong');
    expect(resolveQuestionMastery(newB, masteryMap)).toBeUndefined();

    // Also verify legacy positional-ID collision guard directly in applyQuestionOverride & resolveQuestionMastery
    const legacyOverrides = {
      ch_01_q1: {
        questionId: 'ch_01_q1',
        dedupeHash: 'hash_of_A',
        userNote: 'legacy note for A',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    };
    const fakeNewQ1IsB = { ...newB, id: 'ch_01_q1', dedupeHash: 'hash_of_B', userNote: undefined };
    const fakeNewQ2IsA = { ...newA, id: 'ch_01_q2', dedupeHash: 'hash_of_A', userNote: undefined };
    expect(applyQuestionOverride(fakeNewQ1IsB, legacyOverrides).userNote).toBeUndefined();
    expect(applyQuestionOverride(fakeNewQ2IsA, legacyOverrides).userNote).toBe('legacy note for A');

    // C. D-P1-9: Context budget & automatic `:p1/N .. :pN/N` sharding + merge for oversized lecture & dense exercise batch
    const hugePara1 = '第一部分讲义内容：线性空间与基变换。'.repeat(900); // ~16k chars
    const hugePara2 = '第二部分讲义内容：内积空间与正交投影。'.repeat(900); // ~16k chars (total > 28k)
    expect(hugePara1.length + hugePara2.length).toBeGreaterThan(BRIDGE_LECTURE_CHAR_BUDGET);

    const hugeCourse = await svc.createCourse({
      title: '超长预算分片测试课',
      files: [
        {
          name: 'huge.md',
          kind: 'md',
          content: `# 第一章 超长线性代数\n\n${hugePara1}\n\n${hugePara2}`,
        },
      ],
    });
    await svc.ingestCourse(hugeCourse.id);
    const hugeChapters = await svc.store.loadChapters(hugeCourse.id);
    // Force a single oversized chapter by merging segments if chapterizer split it
    const allSegs = await svc.store.loadParsedSegments(hugeCourse.id, hugeCourse.sources[0]!.id);
    await svc.store.saveChapters(hugeCourse.id, [
      {
        ...hugeChapters[0]!,
        id: 'ch_01',
        pdfSegmentIds: [],
        transcriptSegmentIds: allSegs.map((s) => s.id),
      },
    ]);

    const hugeList = await svc.listBridgeTasks(hugeCourse.id, { kinds: ['lecture_chapter'] });
    expect(hugeList.tasks.length).toBeGreaterThanOrEqual(2);
    expect(hugeList.tasks[0]!.taskId).toMatch(/^lecture_chapter:ch_01:p1\/\d+$/);

    // Exporting unsharded parent returns budget.status='too_large' with splitPlan
    const unshardedExp = await svc.exportBridgeTask(hugeCourse.id, 'lecture_chapter:ch_01');
    expect(unshardedExp.budget?.status).toBe('too_large');
    expect(unshardedExp.budget?.splitPlan?.length).toBe(hugeList.tasks.length);

    // Import each sharded part -> auto-merges into standard completed chapter!
    for (let i = 0; i < hugeList.tasks.length; i++) {
      const t = hugeList.tasks[i]!;
      const partExp = await svc.exportBridgeTask(hugeCourse.id, t.taskId);
      expect(partExp.budget?.status).toBe('ok');
      const ref0 = partExp.allowedRefs[0]!;
      const partImp = await svc.importBridgeResult(hugeCourse.id, t.taskId, {
        expectedSnapshotHash: partExp.snapshotHash,
        rawText: JSON.stringify({
          summary: {
            overview: `分片 ${i + 1} 综述`,
            keyTakeaways: [{ text: `分片 ${i + 1} 核心结论`, refs: [ref0] }],
            examFocus: [],
          },
          formulas: [],
          full: { concepts: [], derivations: [], examples: [], pitfalls: [] },
          supplements: [],
          questions: [],
        }),
      });
      expect(partImp.details.assembledParent).toBe(i === hugeList.tasks.length - 1);
    }
    const afterMergeList = await svc.listBridgeTasks(hugeCourse.id, { kinds: ['lecture_chapter'] });
    expect(afterMergeList.summary.pending).toBe(0);
    const mergedOverview = (await svc.getCourseOverview(hugeCourse.id))!;
    expect(mergedOverview.chapters[0]!.notesStatus).toBe('ready');

    // Dense exercise batch (> BRIDGE_EXERCISE_BATCH_CHAR_BUDGET) auto-shards & merges too!
    const denseExCourse = await svc.createCourse({
      title: '高密度习题分片课',
      files: [
        {
          name: 'dense-ex.pdf',
          kind: 'pdf',
          contentMode: 'exercise',
          buffer: buildSyntheticPdf({
            bookmarks: [{ title: '第一章 密集习题', page: 1, level: 0 }],
            pages: [{ scanned: true }, { scanned: true }],
          }),
        },
      ],
    });
    const denseIng = await svc.ingestCourse(denseExCourse.id);
    const denseSrcId = denseIng.course.sources[0]!.id;
    const densePage1Text = Array.from(
      { length: 120 },
      (_, i) =>
        `习题1-${i + 1} 设函数 f(x) = x^${(i % 5) + 2} + ${i}x，试求该多项式函数在闭区间 [0, 1] 上的导数与定积分，并分析单调性、凹凸性与极值点特征。`,
    ).join('\n');
    const densePage2Text = Array.from(
      { length: 120 },
      (_, i) =>
        `习题1-${i + 121} 设函数 g(x) = e^{${(i % 4) + 1}x} + ${i}x，试求其在区间 [0, 2] 上的泰勒展开与极限性质，并讨论收敛域。`,
    ).join('\n');
    expect(densePage1Text.length + densePage2Text.length).toBeGreaterThan(
      BRIDGE_EXERCISE_BATCH_CHAR_BUDGET,
    );
    await svc.importBridgeResult(denseExCourse.id, `vlm_page:${denseSrcId}:1`, {
      rawText: densePage1Text,
    });
    await svc.importBridgeResult(denseExCourse.id, `vlm_page:${denseSrcId}:2`, {
      rawText: densePage2Text,
    });

    const denseExList = await svc.listBridgeTasks(denseExCourse.id, { kinds: ['exercise_batch'] });
    expect(denseExList.tasks.length).toBeGreaterThanOrEqual(2);
    expect(denseExList.tasks[0]!.taskId).toMatch(/^exercise_batch:ch_01:b1:p1\/\d+$/);

    // Import each exercise shard -> auto-merges into standard batch & assembles chapter!
    for (let i = 0; i < denseExList.tasks.length; i++) {
      const t = denseExList.tasks[i]!;
      const pExp = await svc.exportBridgeTask(denseExCourse.id, t.taskId);
      const ref0 = pExp.allowedRefs[0]!;
      const pImp = await svc.importBridgeResult(denseExCourse.id, t.taskId, {
        expectedSnapshotHash: pExp.snapshotHash,
        rawText: JSON.stringify({
          questions: [
            {
              sourceNumber: `习题1-${i + 1}`,
              answerInferred: true,
              type: 'calculation',
              difficulty: 'medium',
              stem: `分片 ${i + 1} 代表题目求导。`,
              answer: `$${i + 1}x$`,
              explanation: '分片解析。',
              refs: [ref0],
            },
          ],
          answerEntries: [],
          questionTypes: ['微积分计算'],
          pitfalls: [],
          formulas: [],
        }),
      });
      expect(pImp.details.assembledParent).toBe(i === denseExList.tasks.length - 1);
      expect(pImp.details.assembledChapter).toBe(i === denseExList.tasks.length - 1);
    }
    const denseOverview = (await svc.getCourseOverview(denseExCourse.id))!;
    expect(denseOverview.chapters[0]!.notesStatus).toBe('ready');
    expect(denseOverview.questionCount).toBe(denseExList.tasks.length);
  });
});
