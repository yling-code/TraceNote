import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CourseNotesService,
  MINIMAL_1X1_PNG_BASE64,
  QuestionSchema,
  applyQuestionOverride,
  buildAnkiCards,
  buildSyntheticPdf,
  chapterizeCourse,
  computeExerciseBatchInputHash,
  computeQuestionDedupeHash,
  detectFigureQuestion,
  exportCourseNotesToMarkdown,
  exportMistakeBookToMarkdown,
  extractAnswerKeyEntriesFromPages,
  extractExerciseBatch,
  matchAndBackfillQuestions,
  parseProblemNumber,
  resolveEffectiveExerciseSolveMode,
  resolveQuestionAnswerStatus,
  sanitizeDiagramSvg,
  sha256Hex,
  solveSingleQuestion,
  splitExercisePagesIntoBatches,
  testModelConnection,
  type Chapter,
  type ChapterNotesJSON,
  type LLMProvider,
  type Question,
  type Segment,
  type Source,
  type VLMProvider,
} from '../src/index.js';
import { EXERCISE_PROMPT_VERSION, SCHEMA_VERSION } from '../src/types/constants.js';

const tmpDirs: string[] = [];
async function mkTmp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-v03-core-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tmpDirs.length) {
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('v0.3.0 Core Engine: Diagrams, Solve Modes, Answer Key Backfill, Overrides, Solver, Streaming & Markdown', () => {
  it('sanitizes SVG diagrams against XSS/external URLs, preserves safe geometry/local markers, generalizes detectFigureQuestion, and derives legacy answerStatus', () => {
    // Valid geometric SVG with local <defs><marker> arrow reference
    const safeSvg = `
      <svg viewBox="0 0 240 120" width="240" height="120">
        <defs>
          <marker id="arrow" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto">
            <path d="M0,0 L0,6 L9,3 z" fill="#334155" />
          </marker>
        </defs>
        <line x1="20" y1="60" x2="210" y2="60" stroke="#1e293b" stroke-width="2" marker-end="url(#arrow)" />
        <circle cx="110" cy="60" r="18" fill="none" stroke="#2563eb" />
        <text x="110" y="95" text-anchor="middle" font-size="12">x &lt; 0</text>
      </svg>
    `;
    const cleanedSafe = sanitizeDiagramSvg(safeSvg);
    expect(cleanedSafe).not.toBeNull();
    expect(cleanedSafe).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(cleanedSafe).toContain('marker-end="url(#arrow)"');
    expect(cleanedSafe).toContain('<circle');
    expect(cleanedSafe).toContain('x &lt; 0');

    // Strips <script>, <foreignObject>, <iframe>, on* handlers, javascript:, and external URLs while keeping valid shapes
    const xssMixed = `
      <svg viewBox="0 0 100 100" onload="alert(1)">
        <script>if (1 < 2) alert('xss')</script>
        <foreignObject width="50" height="50"><body xmlns="http://www.w3.org/1999/xhtml"><img src=x onerror=alert(1)/></body></foreignObject>
        <iframe src="https://evil.example"></iframe>
        <rect x="10" y="10" width="80" height="80" onclick="steal()" fill="url(https://evil.example/a.svg)" stroke="#000" style="fill:red;background:url(javascript:alert(1));stroke-width:2" />
        <a href="javascript:alert(1)"><text x="20" y="20">bad</text></a>
        <path d="M0 0 L10 10" stroke="&#x6a;avascript:alert(1)" />
      </svg>
    `;
    const cleanedMixed = sanitizeDiagramSvg(xssMixed);
    expect(cleanedMixed).not.toBeNull();
    expect(cleanedMixed).not.toMatch(
      /script|foreignObject|iframe|onload|onclick|onerror|javascript:|evil\.example/i,
    );
    expect(cleanedMixed).toContain('<rect');
    // Tainted style containing javascript: is completely stripped (fail-closed)
    expect(cleanedMixed).not.toContain('style=');
    // Clean safe style attributes are preserved
    const cleanStyled = sanitizeDiagramSvg(
      '<svg viewBox="0 0 100 100"><rect x="10" y="10" width="80" height="80" style="fill:red;stroke-width:2" /></svg>',
    );
    expect(cleanStyled).toContain('style="fill:red;stroke-width:2"');

    // Pure malicious or empty SVGs return null
    expect(sanitizeDiagramSvg('<svg><script>alert(1)</script></svg>')).toBeNull();
    expect(
      sanitizeDiagramSvg('<svg><defs><marker id="a"><path d="M0 0 L5 5"/></marker></defs></svg>'),
    ).toBeNull();
    expect(sanitizeDiagramSvg('<div>not svg</div>')).toBeNull();
    expect(sanitizeDiagramSvg('')).toBeNull();

    // All-discipline detectFigureQuestion coverage (without false positives on pure prose)
    const figureStems = [
      '如图所示，求滑块沿斜面的加速度。',
      '已知下图电路图中电阻 R1=10 欧姆，求节点电压。',
      '给定一棵二叉树的中序与前序遍历，画出该树结构。',
      '根据状态图写出有限自动机的状态转移表。',
      '画出微观经济学中的供需曲线并标出均衡点。',
      '请分析函数图像在坐标系中的渐近线与单调区间。',
      '根据流程图判断循环终止条件与时间复杂度。',
      '在平面几何图形中求阴影部分面积。',
      '已知输入方框图与波形图，求输出响应。',
    ];
    for (const stem of figureStems) {
      expect(
        detectFigureQuestion({
          stem,
          citations: [{ kind: 'pdf', label: 'pdf:p3', page: 3, confidence: 'high' }],
        }).hasFigure,
        `expected figure match for: ${stem}`,
      ).toBe(true);
    }
    expect(
      detectFigureQuestion({
        stem: '简述拉格朗日中值定理的几何意义与树立严谨证明思路的重要性。',
        citations: [{ kind: 'pdf', label: 'pdf:p2', page: 2, confidence: 'high' }],
      }).hasFigure,
    ).toBe(false);

    // Backward-compatible QuestionSchema parsing: derives answerStatus & accepts empty diagram object
    const legacyOfficial = QuestionSchema.parse({
      id: 'q1',
      courseId: 'crs_1',
      chapterId: 'ch_01',
      type: 'short_answer',
      difficulty: 'easy',
      stem: '什么是特征值？',
      answer: '满足 Ax=λx 的标量 λ',
      explanation: '线性代数定义',
      diagram: {},
      citations: [],
      inferred: false,
      confidence: 'high',
      dedupeHash: 'abc1234567890123',
    });
    expect(legacyOfficial.answerStatus).toBe('official');
    expect(legacyOfficial.diagram).toBeUndefined();

    const legacyInferred = QuestionSchema.parse({
      ...legacyOfficial,
      id: 'q2',
      answerStatus: undefined,
      answerInferred: true,
    });
    expect(legacyInferred.answerStatus).toBe('inferred');

    const legacyPending = QuestionSchema.parse({
      ...legacyOfficial,
      id: 'q3',
      answerStatus: undefined,
      answerInferred: false,
      answer: '',
    });
    expect(legacyPending.answerStatus).toBe('pending');
    expect(resolveQuestionAnswerStatus({ answer: '  ', answerInferred: false })).toBe('pending');
  });

  it('keeps solve_all computeExerciseBatchInputHash byte-identical to v0.2.2, supports extract_only zero blind solving, and skips pending cards in buildAnkiCards', async () => {
    const ch: Chapter = {
      id: 'ch_01',
      courseId: 'crs_ex',
      index: 1,
      title: '第四章 习题',
      level: 0,
      kind: 'exercise',
      origin: 'pdf_outline',
      pdfSourceId: 'src_1',
      pageStart: 1,
      pageEnd: 1,
      pdfSegmentIds: ['seg_1'],
      transcriptSegmentIds: [],
      alignment: null,
      charCount: 120,
      warnings: [],
    };
    const seg: Segment = {
      id: 'seg_1',
      sourceId: 'src_1',
      kind: 'pdf_page',
      index: 0,
      page: 1,
      pageKind: 'text',
      text: '习题4-1 求传递函数 G(s)=1/(s+1) 的阶跃响应。\n习题4-2 已知闭环极点在左半平面，系统是否稳定？\n答：稳定。',
    };
    const src: Source = {
      id: 'src_1',
      courseId: 'crs_ex',
      order: 0,
      kind: 'pdf',
      name: 'ex.pdf',
      relativePath: 'raw/ex.pdf',
      byteSize: 100,
      sha256: 'abc',
      pageCount: 1,
      charCount: 120,
      createdAt: new Date().toISOString(),
    };
    const batch = splitExercisePagesIntoBatches({ chapter: ch, pdfSegments: [seg] })[0]!;

    // Byte-identical golden v0.2.2 hash check for solve_all / undefined
    const v022GoldenHash = sha256Hex(
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        promptVersion: EXERCISE_PROMPT_VERSION,
        chapterId: ch.id,
        batchIndex: batch.batchIndex,
        pageStart: batch.pageStart,
        pageEnd: batch.pageEnd,
        providerModel: 'deepseek-chat',
        pureTextMode: true,
        prevTailHash: '',
        nextHeadHash: '',
        segments: [
          {
            id: seg.id,
            pageKind: seg.pageKind,
            manual: false,
            vlmOk: undefined,
            text: seg.text,
          },
        ],
      }),
      16,
    );
    const hashDefault = computeExerciseBatchInputHash({
      chapter: ch,
      batch,
      providerModel: 'deepseek-chat',
      pureTextMode: true,
    });
    const hashSolveAll = computeExerciseBatchInputHash({
      chapter: ch,
      batch,
      providerModel: 'deepseek-chat',
      pureTextMode: true,
      solveMode: 'solve_all',
    });
    const hashExtractOnly = computeExerciseBatchInputHash({
      chapter: ch,
      batch,
      providerModel: 'deepseek-chat',
      pureTextMode: true,
      solveMode: 'extract_only',
    });
    expect(hashDefault).toBe(v022GoldenHash);
    expect(hashSolveAll).toBe(v022GoldenHash);
    expect(hashExtractOnly).not.toBe(v022GoldenHash);

    // Auto solveMode resolution
    expect(resolveEffectiveExerciseSolveMode('auto', [{ contentMode: 'exercise' }])).toBe(
      'solve_all',
    );
    expect(
      resolveEffectiveExerciseSolveMode('auto', [
        { contentMode: 'exercise' },
        { contentMode: 'answer_key' },
      ]),
    ).toBe('extract_only');
    expect(resolveEffectiveExerciseSolveMode('solve_all', [{ contentMode: 'answer_key' }])).toBe(
      'solve_all',
    );

    // extract_only prompt & zero blind solving (even if an LLM tries to infer an answer, materialize strips it)
    let capturedSystemPrompt = '';
    const mockExtractLlm: LLMProvider = {
      modelName: 'test-extract-only',
      async completeJson(req) {
        capturedSystemPrompt = req.systemPrompt;
        return {
          content: JSON.stringify({
            questions: [
              {
                sourceNumber: '习题4-1',
                answerInferred: false,
                type: 'calculation',
                difficulty: 'medium',
                stem: '求传递函数 G(s)=1/(s+1) 的阶跃响应。',
                answer: '',
                explanation: '',
                refs: ['P1'],
              },
              {
                sourceNumber: '习题4-2',
                answerInferred: false,
                type: 'short_answer',
                difficulty: 'easy',
                stem: '已知闭环极点在左半平面，系统是否稳定？',
                answer: '稳定。',
                explanation: '原页已有答案',
                refs: ['P1'],
              },
            ],
            answerEntries: [],
            questionTypes: ['稳定性'],
            pitfalls: [],
            formulas: [],
          }),
          model: 'test-extract-only',
          finishReason: 'stop',
          inputTokens: 100,
          outputTokens: 120,
          estimatedCost: 0.001,
          currency: 'CNY',
        };
      },
    };

    const art = await extractExerciseBatch({
      courseId: 'crs_ex',
      chapter: ch,
      batch,
      modality: 'pdf_only',
      pureTextMode: true,
      sources: [src],
      segmentMap: new Map([[seg.id, seg]]),
      llm: mockExtractLlm,
      jsonMode: 'json_object',
      maxOutputTokens: 6144,
      inputHash: hashExtractOnly,
      solveMode: 'extract_only',
    });

    expect(capturedSystemPrompt).toContain('禁止盲解');
    expect(art.questions).toHaveLength(2);
    const qPending = art.questions.find((q) => q.sourceNumber === '习题4-1')!;
    const qOfficial = art.questions.find((q) => q.sourceNumber === '习题4-2')!;
    expect(qPending.answer).toBe('');
    expect(qPending.answerStatus).toBe('pending');
    expect(qPending.answerInferred).toBe(false);
    expect(qOfficial.answer).toBe('稳定。');
    expect(qOfficial.answerStatus).toBe('official');

    // buildAnkiCards MUST skip pending questions so zero empty-back cards are generated
    const cards = buildAnkiCards({
      courseId: 'crs_ex',
      notesList: [],
      questions: art.questions,
    });
    expect(cards).toHaveLength(1);
    expect(cards[0]!.questionId).toBe(qOfficial.id);
  });

  it('parses all-discipline answer-key numbering, stitches cross-page solutions, disambiguates chapters, protects user_edited, and backfills existing courses with ZERO chapter re-runs', async () => {
    // 1. Problem number parsing across all required formats
    expect(parseProblemNumber('习题4-20')).toMatchObject({
      chapterNum: 4,
      itemNum: '20',
      canonical: '4-20',
    });
    expect(parseProblemNumber('4-20')).toMatchObject({
      chapterNum: 4,
      itemNum: '20',
      canonical: '4-20',
    });
    expect(parseProblemNumber('4.20')).toMatchObject({
      chapterNum: 4,
      itemNum: '20',
      canonical: '4-20',
    });
    expect(parseProblemNumber('第12题')).toMatchObject({
      chapterNum: null,
      itemNum: '12',
      canonical: '12',
    });
    expect(parseProblemNumber('12.')).toMatchObject({
      chapterNum: null,
      itemNum: '12',
      canonical: '12',
    });
    expect(parseProblemNumber('(12)')).toMatchObject({
      chapterNum: null,
      itemNum: '12',
      canonical: '12',
    });
    expect(parseProblemNumber('T12')).toMatchObject({
      chapterNum: null,
      itemNum: '12',
      canonical: '12',
    });
    expect(parseProblemNumber('一、1')).toMatchObject({ sectionPrefix: '1', itemNum: '1' });

    // 2. Cross-page stitching + chapter disambiguation unit test
    const entries = await extractAnswerKeyEntriesFromPages({
      pages: [
        {
          sourceId: 'src_ak',
          sourceName: '配套答案册.pdf',
          page: 1,
          segmentId: 'seg_ak1',
          text: [
            '第一章 绪论与基础',
            '1. B',
            '第2题 答：闭环负反馈可以有效抑制扰动。',
            '一、1. 答案：A  解析：按定义直接选 A。',
          ].join('\n'),
        },
        {
          sourceId: 'src_ak',
          sourceName: '配套答案册.pdf',
          page: 2,
          segmentId: 'seg_ak2',
          text: [
            '第四章 根轨迹分析',
            '1. D',
            '习题4-20（哈工大2021）解：',
            '（1）开环极点为 $p_1=0, p_2=-2$，实轴根轨迹段为 $[-2, 0]$。',
          ].join('\n'),
        },
        {
          sourceId: 'src_ak',
          sourceName: '配套答案册.pdf',
          page: 3,
          segmentId: 'seg_ak3',
          text: [
            '（2）由分离点方程得 $d=-1$，代入特征方程求得临界增益。',
            '综上，使系统稳定的范围为 $K > 0$。',
            'T12：答案：$\\frac{1}{2}$',
          ].join('\n'),
        },
      ],
    });

    const e420 = entries.find((e) => e.parsedNumber.canonical === '4-20')!;
    expect(e420).toBeTruthy();
    // Cross-page stitched solution preserves BOTH pages in citations!
    expect(e420.pages).toEqual([2, 3]);
    expect(e420.citations.map((c) => c.label)).toEqual(['答案册·p2', '答案册·p3']);
    expect(e420.explanation).toContain('开环极点');
    expect(e420.explanation).toContain('分离点方程');
    expect(e420.answer).toContain('K > 0');

    // Chapter disambiguation: Ch 1 #1 -> 'B', Ch 4 #1 -> 'D'
    const ch1: Chapter = {
      id: 'ch_01',
      courseId: 'crs_1',
      index: 1,
      title: '第一章 绪论习题',
      level: 0,
      kind: 'exercise',
      origin: 'pdf_outline',
      pdfSegmentIds: [],
      transcriptSegmentIds: [],
      alignment: null,
      charCount: 100,
      warnings: [],
    };
    const ch4: Chapter = {
      ...ch1,
      id: 'ch_04',
      index: 4,
      title: '第四章 根轨迹习题',
    };
    const mkQ = (
      id: string,
      ch: Chapter,
      num: string,
      status: Question['answerStatus'],
      ans = '',
    ): Question => ({
      id,
      courseId: 'crs_1',
      chapterId: ch.id,
      sourceNumber: num,
      answerStatus: status,
      answerInferred: status === 'inferred',
      type: 'choice',
      difficulty: 'medium',
      stem: `${num} 测试题干`,
      options: ['A. 1', 'B. 2', 'C. 3', 'D. 4'],
      answer: ans,
      explanation: '',
      citations: [{ kind: 'pdf', label: 'pdf:p1', page: 1, confidence: 'high' }],
      inferred: false,
      confidence: status === 'inferred' ? 'low' : 'high',
      dedupeHash: computeQuestionDedupeHash(`${num} 测试题干`, ans, [
        'A. 1',
        'B. 2',
        'C. 3',
        'D. 4',
      ]),
    });

    const qCh1Num1 = mkQ('q_c1_1', ch1, '1.', 'pending', '');
    const qCh4Num1 = mkQ('q_c4_1', ch4, '(1)', 'inferred', 'A');
    const qCh4_20 = mkQ('q_c4_20', ch4, '4.20', 'pending', '');
    const qCh4UserEdited = mkQ('q_c4_12', ch4, '第12题', 'user_edited', '我的手改答案');

    const bf = matchAndBackfillQuestions({
      targets: [
        { question: qCh1Num1, chapter: ch1, effectiveStatus: 'pending' },
        { question: qCh4Num1, chapter: ch4, effectiveStatus: 'inferred' },
        { question: qCh4_20, chapter: ch4, effectiveStatus: 'pending' },
        { question: qCh4UserEdited, chapter: ch4, effectiveStatus: 'user_edited' },
      ],
      entries,
    });

    expect(bf.matchedCount).toBe(3);
    expect(bf.preservedUserEditedCount).toBe(1);
    expect(bf.updatedQuestionsById.get('q_c1_1')?.answer).toBe('B');
    expect(bf.updatedQuestionsById.get('q_c4_1')?.answer).toBe('D');
    expect(bf.updatedQuestionsById.get('q_c4_1')?.answerStatus).toBe('official');
    expect(bf.updatedQuestionsById.get('q_c4_1')?.answerInferred).toBe(false);
    expect(bf.updatedQuestionsById.get('q_c4_20')?.citations.map((c) => c.label)).toEqual([
      'pdf:p1',
      '答案册·p2',
      '答案册·p3',
    ]);
    // User-edited question MUST NOT be touched!
    expect(bf.updatedQuestionsById.has('q_c4_12')).toBe(false);

    // 3. End-to-end zero-rerun backfill after appending answer_key PDF to an already-built course
    const dir = await mkTmp();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });
    const ledgerPath = path.join(dir, 'ledger.jsonl');

    const exPdf = buildSyntheticPdf({
      bookmarks: [{ title: '第四章 习题练习', page: 1, level: 0 }],
      pages: [
        {
          lines: [
            { text: '第四章 课后习题', size: 15, bold: true },
            { text: '习题4-1 求一阶系统单位阶跃响应的调节时间。', size: 11 },
            { text: '习题4-2 判断极点 s=-2 对应模态的收敛性。', size: 11 },
          ],
        },
      ],
    });
    const akPdf = buildSyntheticPdf({
      pages: [
        {
          lines: [
            { text: '第四章 参考答案', size: 15, bold: true },
            { text: '习题4-1 答案：ts = 3T（5%误差带）或 4T（2%误差带）。', size: 11 },
            { text: '解析：由一阶阶跃响应指数衰减推导可得。', size: 11 },
            { text: '习题4-2 答案：单调指数衰减收敛。', size: 11 },
            { text: '解析：实部为负 -2 < 0，故响应收敛至零。', size: 11 },
          ],
        },
      ],
    });

    const course = await svc.createCourse({
      title: '零重跑答案回填测试课',
      files: [{ name: '01_习题册.pdf', buffer: exPdf, contentMode: 'exercise' }],
    });
    await svc.ingestCourse(course.id);

    // Build initially with extract_only so both questions start pending
    const buildJob = await svc.startBuildJob(course.id, {
      mode: 'full',
      exerciseSolveMode: 'extract_only',
      useMock: true,
      mockOptions: { ledgerPath },
      awaitCompletion: true,
    });
    expect(buildJob.status).toBe('completed');
    const qsBefore = await svc.getCourseQuestions(course.id);
    expect(qsBefore).toHaveLength(2);
    expect(qsBefore.every((q) => q.answerStatus === 'pending')).toBe(true);
    // Pending questions produce 0 question flashcards
    expect(
      (await svc.getCourseAnkiCards(course.id)).filter((c) => c.kind === 'question'),
    ).toHaveLength(0);

    // Manually edit 习题4-2 -> locks user_edited
    const q42 = qsBefore.find((q) => q.sourceNumber?.includes('4-2'))!;
    await svc.updateQuestionOverride(course.id, q42.id, {
      answer: '用户自定义标准答案：左半平面极点必然收敛',
      userNote: '务必熟记劳斯判据',
    });

    // Append answer_key PDF -> must add ZERO chapters & keep old chapter status 'ready'
    const appended = await svc.appendSourcesToCourse(course.id, {
      files: [{ name: '02_配套答案册.pdf', buffer: akPdf, contentMode: 'answer_key' }],
    });
    expect(appended.addedChapters).toHaveLength(0);
    expect(appended.chapters).toHaveLength(1);
    const ovBeforeBackfill = await svc.getCourseOverview(course.id);
    expect(ovBeforeBackfill!.chapters[0]!.notesStatus).toBe('ready');

    // Clear ledger before backfill to prove ZERO chapter LLM calls happen during backfill!
    await fs.writeFile(ledgerPath, '', 'utf8');
    const bfJob = await svc.startBackfillAnswersJob(course.id, {
      useMock: true,
      mockOptions: { ledgerPath },
      awaitCompletion: true,
    });
    expect(bfJob.status).toBe('completed');
    expect(bfJob.type).toBe('backfill_answers');

    const ledgerAfter = (await fs.readFile(ledgerPath, 'utf8')).trim();
    expect(ledgerAfter).toBe(''); // ZERO chapter LLM re-runs!

    const qsAfter = await svc.getCourseQuestions(course.id);
    const q41After = qsAfter.find((q) => q.sourceNumber?.includes('4-1'))!;
    const q42After = qsAfter.find((q) => q.sourceNumber?.includes('4-2'))!;
    expect(q41After.answerStatus).toBe('official');
    expect(q41After.answer).toContain('3T');
    expect(q41After.citations.some((c) => c.label.includes('答案册·p1'))).toBe(true);
    // User-edited answer MUST remain untouched!
    expect(q42After.answerStatus).toBe('user_edited');
    expect(q42After.answer).toContain('用户自定义标准答案');
    expect(q42After.userNote).toBe('务必熟记劳斯判据');
    // Flashcards now include both answered questions!
    expect(
      (await svc.getCourseAnkiCards(course.id)).filter((c) => c.kind === 'question'),
    ).toHaveLength(2);
    // Chapter remains ready (inputHash untouched)
    expect((await svc.getCourseOverview(course.id))!.chapters[0]!.notesStatus).toBe('ready');

    // chapterizeCourse also directly skips answer_key sources
    expect(
      chapterizeCourse({
        courseId: course.id,
        sources: appended.addedSources,
        segmentsBySource: new Map(),
        scanWarnings: [],
      }),
    ).toHaveLength(0);
  });

  it('solves single questions via text and vision (mock + finish_reason=length guard), persists overrides/images without breaking mastery dedupeHash', async () => {
    // 1. Direct solveSingleQuestion tests: figure auto -> vision, non-figure auto -> text, finish_reason=length rejected
    const figQ: Question = {
      id: 'q_fig',
      courseId: 'crs_1',
      chapterId: 'ch_01',
      sourceNumber: '习题2-1',
      type: 'calculation',
      difficulty: 'medium',
      stem: '如图所示，由信号流图求闭环传递函数。',
      answer: '',
      explanation: '',
      answerStatus: 'pending',
      citations: [{ kind: 'pdf', label: 'pdf:p5', sourceId: 'src_1', page: 5, confidence: 'high' }],
      inferred: false,
      confidence: 'high',
      dedupeHash: computeQuestionDedupeHash('如图所示，由信号流图求闭环传递函数。'),
    };
    const textQ: Question = {
      ...figQ,
      id: 'q_txt',
      stem: '求极限 $\\lim_{x\\to 0}\\frac{\\sin 2x}{x}$。',
      dedupeHash: computeQuestionDedupeHash('求极限 $\\lim_{x\\to 0}\\frac{\\sin 2x}{x}$。'),
    };

    let visionCalled = 0;
    let textCalled = 0;
    const mockVlm: VLMProvider = {
      modelName: 'mock-vlm-solver',
      async ocrPage() {
        visionCalled++;
        return {
          text: JSON.stringify({
            answer: '$G(s)=\\frac{G_1}{1+G_1H}$',
            explanation: '由梅森增益公式读图得前向通路 $G_1$ 与回路 $-G_1H$。',
            diagram: {
              kind: 'mermaid',
              code: 'flowchart LR\n  R --> G1 --> C',
              caption: '流图简图',
            },
          }),
          model: 'mock-vlm-solver',
          finishReason: 'stop',
          inputTokens: 900,
          outputTokens: 120,
        };
      },
    };
    const mockLlm: LLMProvider = {
      modelName: 'mock-text-solver',
      async completeJson() {
        textCalled++;
        return {
          content: JSON.stringify({
            answer: '2',
            explanation: '利用等价无穷小 $\\sin 2x \\sim 2x$ 即得 2。',
          }),
          model: 'mock-text-solver',
          finishReason: 'stop',
          inputTokens: 150,
          outputTokens: 80,
          estimatedCost: 0.001,
          currency: 'CNY',
        };
      },
    };

    const visRes = await solveSingleQuestion({
      courseId: 'crs_1',
      question: figQ,
      mode: 'auto',
      pdfPageInfo: { pdfPath: 'fake.pdf', sourceId: 'src_1', page: 5 },
      llm: mockLlm,
      vlm: mockVlm,
      hasPdftoppm: true,
      renderPdfPage: async () => Buffer.from(MINIMAL_1X1_PNG_BASE64, 'base64'),
    });
    expect(visRes.solvedBy).toBe('vision');
    expect(visionCalled).toBe(1);
    expect(visRes.diagram?.kind).toBe('mermaid');

    const txtRes = await solveSingleQuestion({
      courseId: 'crs_1',
      question: textQ,
      mode: 'auto',
      includeDiagram: false,
      pdfPageInfo: { pdfPath: 'fake.pdf', sourceId: 'src_1', page: 5 },
      llm: mockLlm,
      vlm: mockVlm,
      hasPdftoppm: true,
      renderPdfPage: async () => Buffer.from(MINIMAL_1X1_PNG_BASE64, 'base64'),
    });
    expect(txtRes.solvedBy).toBe('text');
    expect(textCalled).toBe(1);
    expect(txtRes.diagram).toBeUndefined();

    // finish_reason=length on VLM must reject rather than saving truncated answer
    const truncVlm: VLMProvider = {
      modelName: 'trunc-vlm',
      async ocrPage() {
        return {
          text: '{"answer":"half...',
          model: 'trunc-vlm',
          finishReason: 'length',
          inputTokens: 900,
          outputTokens: 4096,
        };
      },
    };
    await expect(
      solveSingleQuestion({
        courseId: 'crs_1',
        question: figQ,
        mode: 'vision',
        pdfPageInfo: { pdfPath: 'fake.pdf', sourceId: 'src_1', page: 5 },
        llm: mockLlm,
        vlm: truncVlm,
        hasPdftoppm: true,
        renderPdfPage: async () => Buffer.from(MINIMAL_1X1_PNG_BASE64, 'base64'),
      }),
    ).rejects.toThrow(/finish_reason=length/);

    // 2. Service-level overrides + image upload + mastery stability + delete restore
    const dir = await mkTmp();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });
    const pdf = buildSyntheticPdf({
      pages: [
        {
          lines: [
            { text: '习题1-1 如图所示，根据电路图求等效电阻。', size: 11 },
            { text: '习题1-2 求导数 $(x^3)^{\\prime}$。', size: 11 },
          ],
        },
      ],
    });
    const course = await svc.createCourse({
      title: '单题求解与覆盖测试',
      files: [{ name: 'ex.pdf', buffer: pdf, contentMode: 'exercise' }],
    });
    await svc.ingestCourse(course.id);
    await svc.startBuildJob(course.id, {
      exerciseSolveMode: 'extract_only',
      useMock: true,
      awaitCompletion: true,
    });

    const qs = await svc.getCourseQuestions(course.id);
    const q1 = qs[0]!;
    const origDedupe = q1.dedupeHash;
    await svc.setQuestionMastery(course.id, { questionId: q1.id, status: 'wrong' });

    // On-demand vision solve
    const solved = await svc.solveQuestion(course.id, q1.id, {
      mode: 'vision',
      useMock: true,
      mockVlm: true,
      renderPdfPage: async () => Buffer.from(MINIMAL_1X1_PNG_BASE64, 'base64'),
    });
    expect(solved.solvedBy).toBe('vision');
    expect(solved.question.answerStatus).toBe('inferred');
    expect(solved.question.solvedBy).toBe('vision');
    expect(solved.question.dedupeHash).toBe(origDedupe);

    // Upload valid PNG image & verify invalid file rejected
    const imgSaved = await svc.saveQuestionImage(course.id, q1.id, {
      bytes: Buffer.from(MINIMAL_1X1_PNG_BASE64, 'base64'),
      mimeType: 'image/png',
    });
    expect(imgSaved.imageId).toMatch(/^qimg_[a-f0-9]{16}\.png$/);
    expect(imgSaved.question.userImageIds).toContain(imgSaved.imageId);
    await expect(
      svc.saveQuestionImage(course.id, q1.id, {
        bytes: Buffer.from('<svg><script>alert(1)</script></svg>', 'utf8'),
        mimeType: 'image/svg+xml',
      }),
    ).rejects.toThrow();

    // Manual PATCH edit locks user_edited & rejects malicious SVG
    await expect(
      svc.updateQuestionOverride(course.id, q1.id, {
        diagram: { kind: 'svg', code: '<svg><script>alert(1)</script></svg>' },
      }),
    ).rejects.toThrow();

    const edited = await svc.updateQuestionOverride(course.id, q1.id, {
      answer: '$R_{eq} = 6\\,\\Omega$',
      explanation: '串并联化简得 $2 + (6 \\parallel 12) = 6\\,\\Omega$',
      userNote: '注意并联节点短路',
    });
    expect(edited.answerStatus).toBe('user_edited');
    expect(edited.answerInferred).toBe(false);
    expect(edited.confidence).toBe('high');
    expect(edited.dedupeHash).toBe(origDedupe);

    // Mastery binding stays 100% intact across solve & manual edits
    const mastery = await svc.getCourseMastery(course.id);
    expect(mastery.items[q1.id]?.status).toBe('wrong');

    // DELETE override restores original pending state
    const restored = await svc.deleteQuestionOverride(course.id, q1.id);
    expect(restored.answerStatus).toBe('pending');
    expect(restored.answer).toBe('');
    expect(restored.userNote).toBeUndefined();

    // applyQuestionOverride helper directly merges safely
    const merged = applyQuestionOverride(q1, {
      [q1.id]: {
        questionId: q1.id,
        answer: '42',
        answerStatus: 'user_edited',
        updatedAt: new Date().toISOString(),
      },
    });
    expect(merged.answer).toBe('42');
    expect(merged.dedupeHash).toBe(origDedupe);
  });

  it('supports streaming tempFilePath import, provider connection ping hints, course rename, and Markdown exports', async () => {
    const dir = await mkTmp();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });

    // 1. Streaming import from tempFilePath moves into raw/ and removes temp file
    const pdfBuf = buildSyntheticPdf({
      pages: [{ lines: [{ text: '第一章 流式导入测试讲义：设 $f(x)=x^2$。', size: 12 }] }],
    });
    const tempFile = path.join(dir, 'upload-temp.pdf');
    await fs.writeFile(tempFile, pdfBuf);
    const created = await svc.createCourse({
      title: '初始课程名',
      files: [{ name: 'streamed.pdf', tempFilePath: tempFile }],
    });
    expect(created.sources[0]!.byteSize).toBe(pdfBuf.length);
    expect(created.sources[0]!.sha256).toBe(sha256Hex(pdfBuf));
    await expect(fs.access(tempFile)).rejects.toThrow(); // temp file removed after move

    // 2. Rename course + guard demo course
    const renamed = await svc.renameCourse(created.id, {
      title: '重命名后的高数课',
      description: '新版简介',
    });
    expect(renamed.title).toBe('重命名后的高数课');
    expect(renamed.description).toBe('新版简介');
    await svc.ensureDemoCourse();
    await expect(svc.renameCourse('crs_demo_calculus', { title: '非法改名' })).rejects.toThrow();

    // 3. Provider connection test (LLM + VLM 1x1 PNG + masked key fallback + 401/404/402/network hints)
    await svc.saveConfig({
      llm: {
        preset: 'deepseek',
        baseUrl: 'http://127.0.0.1:19999/v1',
        apiKey: 'sk-real-secret-key-9999',
        model: 'deepseek-chat',
        supportsVision: false,
        jsonMode: 'json_object',
        maxOutputTokens: 6144,
        timeoutMs: 10_000,
        concurrency: 2,
        pricing: {
          inputPerMTok: 2,
          outputPerMTok: 8,
          imagePerPage: 0,
          currency: 'CNY',
          charsPerToken: 1.6,
        },
      },
      vlm: 'same',
    });
    const savedCfg = await svc.getConfig();
    const origFetch = globalThis.fetch;
    try {
      let seenAuth = '';
      let seenBody: Record<string, unknown> = {};
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        seenAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
        seenBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(
          JSON.stringify({ model: 'deepseek-chat', choices: [{ message: { content: 'OK' } }] }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }) as typeof fetch;

      // Masked key falls back to saved real key!
      const okLlm = await testModelConnection({
        target: 'llm',
        draft: { apiKey: 'sk-****9999' },
        savedConfig: savedCfg,
      });
      expect(okLlm.ok).toBe(true);
      expect(seenAuth).toBe('Bearer sk-real-secret-key-9999');

      // VLM sends 1x1 PNG image_url and checks pdftoppmAvailable boolean
      const okVlm = await testModelConnection({
        target: 'vlm',
        draft: { apiKey: '' },
        savedConfig: savedCfg,
      });
      expect(okVlm.ok).toBe(true);
      expect(typeof okVlm.pdftoppmAvailable).toBe('boolean');
      expect(JSON.stringify(seenBody)).toContain(MINIMAL_1X1_PNG_BASE64);

      // 401 / 402 / 404 / network hints
      for (const [status, expectedKw] of [
        [401, 'API Key'],
        [402, '余额'],
        [404, 'Base URL'],
      ] as const) {
        globalThis.fetch = (async () => new Response('err', { status })) as typeof fetch;
        const failRes = await testModelConnection({ target: 'llm', savedConfig: savedCfg });
        expect(failRes.ok).toBe(false);
        expect(failRes.hint).toContain(expectedKw);
      }
      globalThis.fetch = (async () => {
        throw new Error('fetch failed: ECONNREFUSED');
      }) as typeof fetch;
      const netFail = await testModelConnection({ target: 'llm', savedConfig: savedCfg });
      expect(netFail.ok).toBe(false);
      expect(netFail.hint).toContain('无法连接');
    } finally {
      globalThis.fetch = origFetch;
    }

    // 4. Markdown exports preserve $...$ LaTeX, citations, user notes, and Mermaid code blocks
    const ch: Chapter = {
      id: 'ch_01',
      courseId: 'crs_md',
      index: 1,
      title: '第一章 微分中值定理',
      level: 0,
      kind: 'lecture',
      origin: 'pdf_outline',
      pageStart: 1,
      pageEnd: 3,
      pdfSegmentIds: [],
      transcriptSegmentIds: [],
      alignment: null,
      charCount: 300,
      warnings: [],
    };
    const notes: ChapterNotesJSON = {
      schemaVersion: SCHEMA_VERSION,
      promptVersion: 'v1.0',
      inputHash: 'h1',
      courseId: 'crs_md',
      chapterId: 'ch_01',
      chapterTitle: ch.title,
      generatedAt: new Date().toISOString(),
      providerModel: 'mock',
      usage: { inputTokens: 10, outputTokens: 20, estimatedCost: 0, currency: 'CNY' },
      summary: {
        overview: "核心定理串联 $f'(\\xi)=0$。",
        keyTakeaways: [
          {
            text: '罗尔定理需闭区间连续。',
            citations: [{ kind: 'pdf', label: 'pdf:p1', page: 1, confidence: 'high' }],
            inferred: false,
            confidence: 'high',
          },
        ],
        examFocus: [],
      },
      formulas: [
        {
          id: 'f1',
          name: '拉格朗日中值定理',
          latex: "\\frac{f(b)-f(a)}{b-a} = f'(\\xi)",
          variables: '\\xi \\in (a,b)',
          citations: [{ kind: 'pdf', label: 'pdf:p2', page: 2, confidence: 'high' }],
          inferred: false,
          confidence: 'high',
        },
      ],
      full: {
        concepts: [
          {
            title: '定理推导链',
            explanation: '费马 -> 罗尔 -> 拉格朗日。',
            diagram: {
              kind: 'mermaid',
              code: 'flowchart LR\n  F[费马] --> R[罗尔] --> L[拉格朗日]',
              caption: '中值定理递进关系',
            },
            citations: [{ kind: 'pdf', label: 'pdf:p1', page: 1, confidence: 'high' }],
            inferred: false,
            confidence: 'high',
          },
        ],
        derivations: [],
        examples: [],
        pitfalls: [],
      },
      supplements: [],
      warnings: [],
    };
    const qWrong: Question = {
      id: 'q_w1',
      courseId: 'crs_md',
      chapterId: 'ch_01',
      sourceNumber: '习题1-5',
      type: 'calculation',
      difficulty: 'hard',
      stem: '证明 $e^x \\ge 1+x$。',
      answer: '构造 $h(x)=e^x-1-x$',
      explanation: '求导检验驻点 $x=0$。',
      answerStatus: 'user_edited',
      userNote: '考前重点复习差函数法',
      diagram: {
        kind: 'mermaid',
        code: 'flowchart TD\n  A[构造差函数] --> B[求导找驻点]',
      },
      citations: [{ kind: 'pdf', label: 'pdf:p3', page: 3, confidence: 'high' }],
      inferred: false,
      confidence: 'high',
      dedupeHash: computeQuestionDedupeHash('证明 $e^x \\ge 1+x$。'),
    };

    const notesMd = exportCourseNotesToMarkdown({
      course: { title: '高等数学笔记' },
      chapters: [ch],
      notesByChapterId: { ch_01: notes },
      questionsByChapterId: { ch_01: [qWrong] },
    });
    expect(notesMd).toContain('# 高等数学笔记');
    expect(notesMd).toContain("$f'(\\xi)=0$");
    expect(notesMd).toContain('`[pdf:p1]`');
    expect(notesMd).toContain('```mermaid');
    expect(notesMd).toContain('F[费马] --> R[罗尔] --> L[拉格朗日]');
    expect(notesMd).toContain('考前重点复习差函数法');

    const mistakesMd = exportMistakeBookToMarkdown({
      course: { title: '高等数学笔记' },
      chapters: [ch],
      questions: [qWrong],
      masteryMap: {
        q_w1: {
          questionId: 'q_w1',
          chapterId: 'ch_01',
          dedupeHash: qWrong.dedupeHash,
          status: 'wrong',
          attempts: 2,
          lastAnswer: '漏写单调区间',
          updatedAt: new Date().toISOString(),
        },
      },
    });
    expect(mistakesMd).toContain('错题与待复习本');
    expect(mistakesMd).toContain('证明 $e^x \\ge 1+x$');
    expect(mistakesMd).toContain('`[pdf:p3]`');
    expect(mistakesMd).toContain('```mermaid');
    expect(mistakesMd).toContain('考前重点复习差函数法');
    expect(mistakesMd).toContain('漏写单调区间');
  });

  it('auto-switches to extract_only + runs backfill on full build with answer_key, caches scanned answer_key VLM pages, and falls back to LLM on messy pages', async () => {
    // 1. Messy answer-key page falls back to LLM structured extraction (no blind solving)
    let fallbackCalled = false;
    const messyLlm: LLMProvider = {
      modelName: 'test-ak-fallback',
      async completeJson(req) {
        fallbackCalled = true;
        expect(req.systemPrompt).toContain('只做原文摘录');
        return {
          content: JSON.stringify({
            entries: [
              {
                sourceNumber: '习题3-5',
                chapterHint: '第3章',
                answer: '$\\lambda = -3$',
                explanation: '特征根为 -3，系统渐近稳定。',
              },
            ],
          }),
          model: 'test-ak-fallback',
          finishReason: 'stop',
          inputTokens: 120,
          outputTokens: 90,
          estimatedCost: 0.001,
          currency: 'CNY',
        };
      },
    };
    const messyEntries = await extractAnswerKeyEntriesFromPages({
      pages: [
        {
          sourceId: 'src_messy',
          sourceName: '杂乱答案页.pdf',
          page: 1,
          segmentId: 'seg_m1',
          text: '本题综合解析部分记录如下：第三章第五小题最终求得特征根为负三，满足渐近稳定判据，完整步骤见课堂讲义补充推导记录。',
        },
      ],
      llm: messyLlm,
    });
    expect(fallbackCalled).toBe(true);
    expect(messyEntries).toHaveLength(1);
    expect(messyEntries[0]!.extractedBy).toBe('llm');
    expect(messyEntries[0]!.parsedNumber.canonical).toBe('3-5');

    // 2. Full build with exercise PDF + answer_key PDF together:
    //    auto mode picks extract_only -> extracts pending -> backfills official answers automatically!
    const dir = await mkTmp();
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });
    const exPdf = buildSyntheticPdf({
      bookmarks: [{ title: '第二章 同步练习', page: 1, level: 0 }],
      pages: [
        {
          lines: [
            { text: '第二章 同步练习', size: 15, bold: true },
            { text: '习题2-1 求函数 y = e^{2x} 的导数。', size: 11 },
            { text: '习题2-2 求定积分 \\int_0^1 x dx。', size: 11 },
          ],
        },
      ],
    });
    const akPdf = buildSyntheticPdf({
      pages: [
        {
          lines: [
            { text: '第二章 参考答案', size: 15, bold: true },
            { text: '习题2-1 答案：2e^{2x}。解析：复合函数链式求导。', size: 11 },
            { text: '习题2-2 答案：1/2。解析：原函数为 x^2/2，代入上下限得 1/2。', size: 11 },
          ],
        },
      ],
    });

    const created = await svc.createCourse({
      title: '全课构建自动回填测试',
      files: [
        { name: '01_习题.pdf', buffer: exPdf, contentMode: 'exercise' },
        { name: '02_答案册.pdf', buffer: akPdf, contentMode: 'answer_key' },
      ],
    });
    const ing = await svc.ingestCourse(created.id);
    // answer_key PDF does NOT create any chapter!
    expect(ing.chapters).toHaveLength(1);

    const job = await svc.startBuildJob(created.id, {
      mode: 'full',
      exerciseSolveMode: 'auto',
      useMock: true,
      awaitCompletion: true,
    });
    expect(job.status).toBe('completed');
    expect(job.stages.some((s) => s.stage === 'backfill_answers' && s.status === 'completed')).toBe(
      true,
    );

    const qs = await svc.getCourseQuestions(created.id);
    expect(qs).toHaveLength(2);
    expect(qs.every((q) => q.answerStatus === 'official')).toBe(true);
    expect(qs.some((q) => q.answer.includes('2e^{2x}'))).toBe(true);
    expect(qs.some((q) => q.answer.includes('1/2'))).toBe(true);

    // 3. Scanned answer-key PDF VLM OCR permanent cache reuse (0 duplicate VLM calls on 2nd backfill)
    const scanAkPdf = buildSyntheticPdf({ pages: [{ scanned: true }] });
    const ledgerPath = path.join(dir, 'vlm-ak-ledger.jsonl');
    const dir2 = await mkTmp();
    const svc2 = new CourseNotesService({ dataDir: path.join(dir2, 'data') });
    const c2 = await svc2.createCourse({
      title: '扫描答案册VLM缓存测试',
      files: [
        { name: '01_ex.pdf', buffer: exPdf, contentMode: 'exercise' },
        { name: '02_scan_ak.pdf', buffer: scanAkPdf, contentMode: 'answer_key' },
      ],
    });
    await svc2.ingestCourse(c2.id);
    const hasPoppler = (await svc2.checkCapabilities()).hasPdftoppm;
    if (hasPoppler) {
      const akSrc = (await svc2.getCourse(c2.id))!.sources.find(
        (s) => s.contentMode === 'answer_key',
      )!;
      const bf1 = await svc2.startBackfillAnswersJob(c2.id, {
        useMock: true,
        mockVlm: true,
        mockOptions: { ledgerPath },
        awaitCompletion: true,
      });
      expect(bf1.status).toBe('completed');
      const vlmCached = await svc2.store.loadVlmPage(c2.id, akSrc.id, 1);
      expect(vlmCached).not.toBeNull();
      const callsRun1 = (await fs.readFile(ledgerPath, 'utf8'))
        .trim()
        .split(/\r?\n/)
        .filter(Boolean);
      const vlmCalls1 = callsRun1.filter((l) => l.includes('"kind":"vlm"')).length;
      expect(vlmCalls1).toBe(1);

      // Second backfill run MUST reuse artifacts/vlm/ cache with 0 new VLM calls!
      await fs.writeFile(ledgerPath, '', 'utf8');
      const bf2 = await svc2.startBackfillAnswersJob(c2.id, {
        useMock: true,
        mockVlm: true,
        mockOptions: { ledgerPath },
        awaitCompletion: true,
      });
      expect(bf2.status).toBe('completed');
      const callsRun2 = (await fs.readFile(ledgerPath, 'utf8'))
        .trim()
        .split(/\r?\n/)
        .filter(Boolean);
      const vlmCalls2 = callsRun2.filter((l) => l.includes('"kind":"vlm"')).length;
      expect(vlmCalls2).toBe(0);
    }
  });
});
