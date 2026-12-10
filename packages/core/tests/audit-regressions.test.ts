import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CourseLockedError,
  CourseNotesService,
  OpenAICompatProvider,
  alignChaptersWithTranscripts,
  buildAnkiCards,
  buildSyntheticPdf,
  chapterizeCourse,
  estimateCourseCost,
  generateChapterArtifacts,
  gradeChoiceAnswer,
  parsePdfFile,
  parseTextContent,
  parseTimestamp,
  repairAndParseJson,
  resolvePdfPageWarning,
  QuestionSchema,
  type Chapter,
  type LLMProvider,
  type Segment,
  type Source,
} from '../src/index.js';

const tmpDirs: string[] = [];
const mkTmp = async () => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-audit-'));
  tmpDirs.push(d);
  return d;
};
afterEach(async () => {
  vi.restoreAllMocks();
  while (tmpDirs.length)
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
});

describe('Audit Regressions: C2, H2, H3 (Locking, Recovery, VLM Failure, Cancel Sync)', () => {
  it('blocks same-process lock theft, skips live running jobs on recovery, and blocks deleteCourse while locked', async () => {
    const dir = await mkTmp();
    const svc1 = new CourseNotesService({ dataDir: dir });
    const svc2 = new CourseNotesService({ dataDir: dir });
    const c = await svc1.createCourse({
      title: '锁与恢复验证',
      pastedText: '00:00:05 导数定义与微分中值定理。\n00:02:00 泰勒展开与误差估计。',
    });
    await svc1.ingestCourse(c.id);

    const job = await svc1.startBuildJob(c.id, {
      mode: 'full',
      useMock: true,
      mockOptions: { delayMs: 400 },
      awaitCompletion: false,
    });
    // Wait until svc1 acquires lock
    for (let i = 0; i < 30 && !(await svc1.store.getActiveCourseLock(c.id)); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }

    // Same-process second engine MUST NOT steal lock or touch active job
    await expect(svc2.startBuildJob(c.id, { mode: 'full', useMock: true })).rejects.toBeInstanceOf(
      CourseLockedError,
    );
    await expect(svc2.deleteCourse(c.id)).rejects.toBeInstanceOf(CourseLockedError);
    const resumed = await svc2.resumeInterruptedJobs({ autoResume: true, awaitCompletion: false });
    expect(resumed).toHaveLength(0);

    // Cancel and verify course status is NOT stuck in 'building'
    const cancelled = await svc1.cancelJob(job.id);
    expect(cancelled.status).toBe('cancelled');
    const afterCancel = await svc1.getCourse(c.id);
    expect(afterCancel?.status).not.toBe('building');
  });

  it('recovers only the latest crashed/queued job per course and marks older duplicates cancelled', async () => {
    const dir = await mkTmp();
    const svc = new CourseNotesService({ dataDir: dir });
    const c = await svc.createCourse({
      title: '多中断去重',
      pastedText: '00:00:05 线性变换与矩阵特征值。\n00:02:00 正交对角化定理。',
    });
    const ing = await svc.ingestCourse(c.id);
    const oldAt = new Date(Date.now() - 120_000).toISOString();
    const newAt = new Date(Date.now() - 60_000).toISOString();
    const base = {
      courseId: c.id,
      type: 'build' as const,
      mode: 'full' as const,
      useMock: true,
      targetChapterIds: ing.chapters.map((x) => x.id),
      currentStage: 'vlm_ocr' as const,
      progressPercent: 0,
      stages: [
        { stage: 'vlm_ocr' as const, status: 'pending' as const, totalUnits: 0, completedUnits: 0 },
        {
          stage: 'generate_chapters' as const,
          status: 'pending' as const,
          totalUnits: 0,
          completedUnits: 0,
        },
        {
          stage: 'build_anki' as const,
          status: 'pending' as const,
          totalUnits: 1,
          completedUnits: 0,
        },
      ],
      failedUnits: [],
      bootId: 'dead-boot-x',
    };
    await svc.store.saveJob({
      ...base,
      id: 'job_old',
      status: 'queued',
      heartbeatAt: oldAt,
      createdAt: oldAt,
      updatedAt: oldAt,
    });
    await svc.store.saveJob({
      ...base,
      id: 'job_new',
      status: 'queued',
      heartbeatAt: newAt,
      createdAt: newAt,
      updatedAt: newAt,
    });

    const fresh = new CourseNotesService({ dataDir: dir });
    const resumed = await fresh.resumeInterruptedJobs({ autoResume: true, awaitCompletion: true });
    expect(resumed.map((j) => j.id)).toEqual(['job_new']);
    expect(resumed[0]!.status).toBe('completed');
    expect((await fresh.getJob('job_old', c.id))?.status).toBe('cancelled');
  });

  it('marks VLM failure / missing pdftoppm as failed stage + failed job and downgrades scanned citations to low', async () => {
    const dir = await mkTmp();
    const svc = new CourseNotesService({ dataDir: dir });
    await svc.saveConfig({ pdftoppmPath: path.join(dir, 'nonexistent-pdftoppm-bin') });
    const pdfBuf = buildSyntheticPdf({
      bookmarks: [{ title: '第一章 含扫描页专题', page: 1, level: 0 }],
      pages: [
        {
          lines: [
            { text: '第一章 含扫描页专题', size: 16 },
            { text: '可导必连续与中值定理基础说明。', size: 11 },
          ],
        },
        { scanned: true },
      ],
    });
    const c = await svc.createCourse({
      title: 'VLM 失败校验',
      files: [{ name: 'scan.pdf', buffer: pdfBuf }],
    });
    await svc.ingestCourse(c.id);

    const job = await svc.startBuildJob(c.id, {
      mode: 'full',
      useMock: true,
      mockVlm: true,
      awaitCompletion: true,
    });
    expect(job.status).toBe('failed');
    expect(job.stages.find((s) => s.stage === 'vlm_ocr')?.status).toBe('failed');
    expect(job.failedUnits.some((u) => u.stage === 'vlm_ocr')).toBe(true);

    const updated = await svc.getCourse(c.id);
    expect(updated?.sources[0]?.pages?.[1]?.ocrStatus).toBe('vlm_failed');
    expect(updated?.scanWarnings.some((w) => w.reason === 'pdftoppm_missing')).toBe(true);

    const detail = await svc.getChapterDetail(c.id, 'ch_01');
    const p2Cites =
      detail?.notes?.summary.keyTakeaways
        .flatMap((k) => k.citations)
        .filter((ci) => ci.page === 2) ?? [];
    expect(p2Cites.length).toBeGreaterThan(0);
    expect(p2Cites.every((ci) => ci.confidence === 'low')).toBe(true);
  });
});

describe('Audit Regressions: H1, H6, L2 (EN Aligner, Multi-source, Chapterer Limits, SRT/Markdown)', () => {
  it('rejects unrelated English coffee transcript against English calculus PDF and never creates inverted multi-source time ranges', async () => {
    const dir = await mkTmp();
    const pdfPath = path.join(dir, 'calc.pdf');
    await fs.writeFile(
      pdfPath,
      buildSyntheticPdf({
        bookmarks: [
          { title: 'Chapter 1 Derivatives and Limits', page: 1, level: 0 },
          { title: 'Chapter 2 Integrals and Series', page: 2, level: 0 },
        ],
        pages: [
          {
            lines: [
              { text: 'Chapter 1 Derivatives and Limits', size: 15 },
              {
                text: 'The derivative of a function measures instantaneous rate of change or slope at a point.',
                size: 11,
              },
            ],
          },
          {
            lines: [
              { text: 'Chapter 2 Integrals and Series', size: 15 },
              {
                text: 'Riemann integrals converge to area under curves as partition mesh goes to zero.',
                size: 11,
              },
            ],
          },
        ],
      }),
    );
    const parsedPdf = await parsePdfFile(pdfPath, 'src_pdf', 'calc.pdf', false);
    const coffeeSrt = [
      '1',
      '00:00:05,000 --> 00:00:40,000',
      'Today we roast espresso beans to bring out notes of caramel or chocolate as we pour hot water.',
      '',
      '2',
      '00:00:45,000 --> 00:01:20,000',
      'Grind coffee to medium fine so extraction is balanced in a ceramic dripper at ninety degrees.',
    ].join('\n');
    const parsedCoffee = parseTextContent(coffeeSrt, 'srt', 'src_coffee');
    const pdfSrc: Source = {
      id: 'src_pdf',
      courseId: 'c',
      order: 0,
      kind: 'pdf',
      name: 'calc.pdf',
      relativePath: 'raw/calc.pdf',
      byteSize: 100,
      sha256: 'a',
      pageCount: 2,
      pages: parsedPdf.pages,
      outline: parsedPdf.outline,
      charCount: parsedPdf.charCount,
      createdAt: new Date().toISOString(),
    };
    const coffeeSrc: Source = {
      id: 'src_coffee',
      courseId: 'c',
      order: 1,
      kind: 'srt',
      name: 'coffee.srt',
      relativePath: 'raw/coffee.srt',
      byteSize: 100,
      sha256: 'b',
      hasTimestamps: true,
      durationSec: parsedCoffee.durationSec,
      paragraphCount: parsedCoffee.paragraphCount,
      charCount: parsedCoffee.charCount,
      createdAt: new Date().toISOString(),
    };
    const chs = chapterizeCourse({
      courseId: 'c',
      sources: [pdfSrc],
      segmentsBySource: new Map([['src_pdf', parsedPdf.segments]]),
      scanWarnings: [],
    });
    const aligned = alignChaptersWithTranscripts({
      chapters: chs,
      sources: [pdfSrc, coffeeSrc],
      segmentsBySource: new Map<string, Segment[]>([
        ['src_pdf', parsedPdf.segments],
        ['src_coffee', parsedCoffee.segments],
      ]),
    });
    expect(aligned.every((c) => c.alignment === null)).toBe(true);
  });

  it('enforces maxChapterChars on heading transcripts, handles single root PDF bookmark, preserves short bookmarks, and fixes SRT/MD/timestamp edge cases', async () => {
    // L2: timestamp validation, single-newline SRT, leading pasted text
    expect(parseTimestamp('12:75')).toBeNull();
    expect(parseTimestamp('1:60:00')).toBeNull();
    expect(parseTimestamp('01:05:12')).toBe(3912);

    const tightSrt =
      '1\n00:00:01,000 --> 00:00:05,000\n第一句字幕\n2\n00:00:06,000 --> 00:00:10,000\n第二句字幕';
    expect(parseTextContent(tightSrt, 'srt', 's1').segments).toHaveLength(2);

    const pastedLead = '开场导语介绍本节目标\n00:00:10 第一段核心内容\n00:01:00 第二段核心内容';
    const parsedLead = parseTextContent(pastedLead, 'pasted_text', 's2');
    expect(parsedLead.segments).toHaveLength(3);
    expect(parsedLead.segments[0]!.text).toContain('开场导语');

    // H6: Markdown fenced code blocks ignored, ### not treated as chapter heading, oversized heading chapter split
    const bigPara = '线性代数特征值与正交分解核心结论。'.repeat(40);
    const md = `# 第一章 特征值\n\n\`\`\`python\n# not a heading\nprint(1)\n\`\`\`\n\n### 子小节\n\n${bigPara}\n\n${bigPara}\n\n# 第二章 奇异值\n\n${bigPara}`;
    const parsedMd = parseTextContent(md, 'md', 's_md');
    expect(parsedMd.segments.some((s) => s.headingCandidates?.includes('not a heading'))).toBe(
      false,
    );
    expect(parsedMd.segments.some((s) => s.headingCandidates?.includes('子小节'))).toBe(false);
    const mdSrc: Source = {
      id: 's_md',
      courseId: 'c',
      order: 0,
      kind: 'md',
      name: 'notes.md',
      relativePath: 'raw/notes.md',
      byteSize: 100,
      sha256: 'm',
      charCount: parsedMd.charCount,
      createdAt: new Date().toISOString(),
    };
    const mdChs = chapterizeCourse({
      courseId: 'c',
      sources: [mdSrc],
      segmentsBySource: new Map([['s_md', parsedMd.segments]]),
      scanWarnings: [],
      maxChapterChars: 900,
    });
    expect(mdChs.length).toBeGreaterThanOrEqual(3);
    expect(mdChs.every((c) => c.charCount <= 900)).toBe(true);

    // H6: Single level:0 bookmark falls back to level:1 & short explicit outline page not swallowed
    const dir = await mkTmp();
    const pdfPath = path.join(dir, 'root.pdf');
    await fs.writeFile(
      pdfPath,
      buildSyntheticPdf({
        bookmarks: [
          { title: '全书根目录', page: 1, level: 0 },
          { title: '1. 绪论', page: 1, level: 1 },
          { title: '2. 微积分', page: 2, level: 1 },
          { title: '3. 级数', page: 3, level: 1 },
        ],
        pages: [
          { lines: [{ text: '1. 绪论简短页', size: 14 }] },
          { lines: [{ text: '2. 微积分基本定理', size: 14 }] },
          { lines: [{ text: '3. 幂级数收敛半径', size: 14 }] },
        ],
      }),
    );
    const parsedRoot = await parsePdfFile(pdfPath, 's_root', 'root.pdf', false);
    const rootSrc: Source = {
      id: 's_root',
      courseId: 'c',
      order: 0,
      kind: 'pdf',
      name: 'root.pdf',
      relativePath: 'raw/root.pdf',
      byteSize: 100,
      sha256: 'r',
      pageCount: 3,
      pages: parsedRoot.pages,
      outline: parsedRoot.outline,
      charCount: parsedRoot.charCount,
      createdAt: new Date().toISOString(),
    };
    const rootChs = chapterizeCourse({
      courseId: 'c',
      sources: [rootSrc],
      segmentsBySource: new Map([['s_root', parsedRoot.segments]]),
      scanWarnings: [],
    });
    expect(rootChs).toHaveLength(3);
    expect(rootChs.every((c) => c.parentTitle === '全书根目录')).toBe(true);
  });
});

describe('Audit Regressions: M2, M3, M4, M5, M6 (JSON Repair, Retries/Usage, Settings, Grading, Scan Skip, Anki)', () => {
  it('repairs negated LaTeX, preserves tabs & interior code fences, fails fast on 401, and accumulates retry usage', async () => {
    const raw =
      '```json\n{"formula":"\\not\\in \\nexists \\nleq","tab":"col1\\tcol2","md":"```py\\nx=1\\n```"}\n```';
    const parsed = repairAndParseJson(raw) as { formula: string; tab: string; md: string };
    expect(parsed.formula).toBe('\\not\\in \\nexists \\nleq');
    expect(parsed.tab).toBe('col1\tcol2');
    expect(parsed.md).toContain('```py');

    // M3: HTTP 401 fails immediately without retrying 4 times
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('Unauthorized', { status: 401 }));
    const prov = new OpenAICompatProvider({
      preset: 'custom',
      baseUrl: 'https://example.test/v1',
      apiKey: 'bad',
      model: 'm',
      supportsVision: false,
      jsonMode: 'json_object',
      maxOutputTokens: 2048,
      timeoutMs: 5000,
      concurrency: 1,
      pricing: {
        inputPerMTok: 2,
        outputPerMTok: 8,
        imagePerPage: 0,
        currency: 'CNY',
        charsPerToken: 1.6,
      },
    });
    await expect(
      prov.completeJson({
        systemPrompt: 's',
        userPrompt: 'u',
        jsonMode: 'json_object',
        maxOutputTokens: 1024,
      }),
    ).rejects.toThrow('HTTP 401');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // M3 + M6: pure-scan chapter skips LLM; retry accumulates tokens/cost & attempts
    const src: Source = {
      id: 's1',
      courseId: 'c1',
      order: 0,
      kind: 'pdf',
      name: 's.pdf',
      relativePath: 'raw/s.pdf',
      byteSize: 10,
      sha256: 'x',
      pageCount: 1,
      charCount: 0,
      createdAt: new Date().toISOString(),
    };
    const scanSeg: Segment = {
      id: 'seg_1',
      sourceId: 's1',
      kind: 'pdf_page',
      index: 0,
      page: 1,
      pageKind: 'scanned',
      text: '',
    };
    const scanCh: Chapter = {
      id: 'ch_01',
      courseId: 'c1',
      index: 1,
      title: '扫描章',
      level: 0,
      origin: 'pdf_outline',
      pdfSourceId: 's1',
      pageStart: 1,
      pageEnd: 1,
      pdfSegmentIds: ['seg_1'],
      transcriptSegmentIds: [],
      alignment: null,
      charCount: 0,
      warnings: [],
    };
    let llmCalls = 0;
    const llm: LLMProvider = {
      modelName: 'test-m',
      async completeJson() {
        llmCalls++;
        if (llmCalls === 1)
          return {
            model: 'test-m',
            finishReason: 'length',
            inputTokens: 120,
            outputTokens: 300,
            estimatedCost: 0.005,
            currency: 'CNY',
            content: '{',
          };
        return {
          model: 'test-m',
          finishReason: 'stop',
          inputTokens: 130,
          outputTokens: 200,
          estimatedCost: 0.004,
          currency: 'CNY',
          content: JSON.stringify({
            summary: { overview: 'ok', keyTakeaways: [{ text: 'k', refs: ['P1'] }], examFocus: [] },
            formulas: [{ name: 'F', latex: '$$a^2+b^2=c^2$$', variables: '', refs: ['P1'] }],
            full: { concepts: [], derivations: [], examples: [], pitfalls: [] },
            supplements: [],
            questions: [],
          }),
        };
      },
    };

    const skipped = await generateChapterArtifacts({
      courseId: 'c1',
      chapter: scanCh,
      modality: 'pdf_only',
      pureTextMode: true,
      sources: [src],
      segmentMap: new Map([['seg_1', scanSeg]]),
      llm,
      jsonMode: 'json_object',
      maxOutputTokens: 2048,
      inputHash: 'h0',
    });
    expect(llmCalls).toBe(0);
    expect(skipped.notes.providerModel).toBe('skipped-unreadable-scan');

    const textSeg: Segment = { ...scanSeg, pageKind: 'text', text: '勾股定理推导' };
    const retried = await generateChapterArtifacts({
      courseId: 'c1',
      chapter: scanCh,
      modality: 'pdf_only',
      pureTextMode: true,
      sources: [src],
      segmentMap: new Map([['seg_1', textSeg]]),
      llm,
      jsonMode: 'json_object',
      maxOutputTokens: 2048,
      inputHash: 'h1',
    });
    expect(retried.attempts).toBe(2);
    expect(retried.notes.usage.inputTokens).toBe(250);
    expect(retried.notes.usage.outputTokens).toBe(500);
    expect(retried.notes.usage.attempts).toBe(2);

    // M6: Anki strips existing $$ delimiters on formula latex
    const cards = buildAnkiCards({ courseId: 'c1', notesList: [retried.notes], questions: [] });
    expect(cards.find((x) => x.kind === 'formula')?.back).not.toContain('$$$$');
  });

  it('grades prefixless choices accurately, validates choice options, clears pdftoppmPath, and converts mixed-currency estimates', async () => {
    expect(
      gradeChoiceAnswer({ answer: '函数连续', options: ['函数连续', '函数可导'] }, '函数可导'),
    ).toBe(false);
    expect(
      gradeChoiceAnswer({ answer: '函数连续', options: ['函数连续', '函数可导'] }, '函数连续'),
    ).toBe(true);
    expect(
      QuestionSchema.safeParse({
        id: 'q1',
        courseId: 'c1',
        chapterId: 'ch_01',
        type: 'choice',
        difficulty: 'easy',
        stem: 's',
        options: ['only-one'],
        answer: 'A',
        explanation: 'e',
        citations: [],
        inferred: true,
        confidence: 'low',
        dedupeHash: 'h',
      }).success,
    ).toBe(false);
    expect(
      resolvePdfPageWarning(
        {
          page: 1,
          kind: 'scanned',
          charCount: 0,
          imageOpCount: 1,
          mathSymbolCount: 0,
          garbledCount: 0,
          ocrStatus: 'skipped_no_vlm',
          warning: 'old',
        },
        true,
      ),
    ).toBeUndefined();

    const dir = await mkTmp();
    const svc = new CourseNotesService({ dataDir: dir });
    await svc.saveConfig({ pdftoppmPath: '/custom/pdftoppm' });
    expect((await svc.getConfig()).pdftoppmPath).toBe('/custom/pdftoppm');
    await svc.saveConfig({ pdftoppmPath: '' });
    expect((await svc.getConfig()).pdftoppmPath).toBeUndefined();

    const est = estimateCourseCost(
      {
        id: 'c1',
        title: 't',
        isDemo: false,
        modality: 'pdf_only',
        status: 'estimated',
        sources: [
          {
            id: 's1',
            courseId: 'c1',
            order: 0,
            kind: 'pdf',
            name: 'a.pdf',
            relativePath: 'raw/a.pdf',
            byteSize: 10,
            sha256: 'x',
            pageCount: 1,
            pages: [
              {
                page: 1,
                kind: 'scanned',
                charCount: 0,
                imageOpCount: 1,
                mathSymbolCount: 0,
                garbledCount: 0,
                ocrStatus: 'not_needed',
              },
            ],
            charCount: 100,
            createdAt: new Date().toISOString(),
          },
        ],
        scanWarnings: [],
        stats: { chapterCount: 1, completedChapterCount: 0, questionCount: 0, ankiCardCount: 0 },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      [
        {
          id: 'ch_01',
          courseId: 'c1',
          index: 1,
          title: 'c',
          level: 0,
          origin: 'pdf_outline',
          pdfSourceId: 's1',
          pageStart: 1,
          pageEnd: 1,
          pdfSegmentIds: [],
          transcriptSegmentIds: [],
          alignment: null,
          charCount: 100,
          warnings: [],
        },
      ],
      {
        llm: {
          preset: 'deepseek',
          baseUrl: 'https://api.deepseek.com/v1',
          apiKey: 'k1',
          model: 'deepseek-chat',
          supportsVision: false,
          jsonMode: 'json_object',
          maxOutputTokens: 6144,
          timeoutMs: 90000,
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
          preset: 'gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
          apiKey: 'k2',
          model: 'gemini-2.5-flash',
          supportsVision: true,
          jsonMode: 'json_object',
          maxOutputTokens: 6144,
          timeoutMs: 90000,
          concurrency: 2,
          pricing: {
            inputPerMTok: 0.15,
            outputPerMTok: 0.6,
            imagePerPage: 0.01,
            currency: 'USD',
            charsPerToken: 1.6,
          },
        },
      },
    );
    expect(est.warnings.some((w) => w.includes('折算'))).toBe(true);
    expect(est.estimatedCost).toBeGreaterThan(0.07);
  });
});
