import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  APP_VERSION,
  PROVIDER_PRESETS,
  SCHEMA_VERSION,
  buildSyntheticPdf,
  computeVlmPageInputHash,
  crc32Buffer,
  MINIMAL_1X1_PNG_BASE64,
  openZipArchive,
  sha256Hex,
  writeZipArchiveToFile,
} from '@course-notes/core';
import {
  DEMO_COURSE_ID,
  EXCEL_CSV_HEADERS,
  EXCEL_XLSX_MIME,
  parseAnkiCsv,
  parseExcelCsv,
} from '@course-notes/core/shared';
import { getService, jsonError } from '@/lib/core-bridge';
import {
  cleanupStaleUploadTempFiles,
  parseCourseUploadRequest,
  streamReadableToTempFile,
} from '@/lib/course-upload';
import {
  cancelAndAwaitRenderTask,
  PdfDocumentCache,
  type CachedPdfDocProxy,
  type PdfRenderTask,
} from '@/lib/pdf-doc-cache';
import { GET as getHealth } from '@/app/api/health/route';
import { GET as getConfig, PUT as putConfig } from '@/app/api/config/route';
import { POST as postConfigTest } from '@/app/api/config/test/route';
import { POST as postConfigModels } from '@/app/api/config/models/route';
import { GET as listCourses, POST as createCourse } from '@/app/api/courses/route';
import {
  GET as getCourse,
  PATCH as patchCourse,
  POST as postCourseAction,
  DELETE as deleteCourse,
} from '@/app/api/courses/[id]/route';
import { POST as appendCourseSources } from '@/app/api/courses/[id]/sources/route';
import { GET as getCourseFile } from '@/app/api/courses/[id]/files/[sourceId]/route';
import { GET as getSlideMedia } from '@/app/api/courses/[id]/slide-media/[sourceId]/[imageId]/route';
import { POST as postCourseDemo } from '@/app/api/courses/demo/route';
import { GET as getAnkiExport } from '@/app/api/courses/[id]/export/route';
import {
  GET as getMastery,
  PUT as putMastery,
  DELETE as deleteMastery,
} from '@/app/api/courses/[id]/mastery/route';
import { GET as getPages, PUT as putPages } from '@/app/api/courses/[id]/pages/route';
import {
  PATCH as patchQuestion,
  DELETE as deleteQuestionOverride,
} from '@/app/api/courses/[id]/questions/[questionId]/route';
import { POST as postSolveQuestion } from '@/app/api/courses/[id]/questions/[questionId]/solve/route';
import {
  POST as postQuestionImage,
  DELETE as deleteQuestionImage,
} from '@/app/api/courses/[id]/questions/[questionId]/images/route';
import { POST as postAskQuestionTutor } from '@/app/api/courses/[id]/questions/[questionId]/ask/route';
import { GET as getCourseBundle } from '@/app/api/courses/[id]/bundle/route';
import { POST as postImportBundle } from '@/app/api/courses/import-bundle/route';
import { GET as getQuestionImage } from '@/app/api/courses/[id]/question-images/[imageId]/route';
import { GET as getJob } from '@/app/api/jobs/[jobId]/route';
import { POST as postServerShutdown } from '@/app/api/server/shutdown/route';
import { POST as postServerUpdateCheck } from '@/app/api/server/update-check/route';
import {
  GET as getBridgeTasks,
  POST as postBridgeTasks,
} from '@/app/api/courses/[id]/bridge/tasks/route';
import { POST as postBridgeExport } from '@/app/api/courses/[id]/bridge/export/route';
import { POST as postBridgeImport } from '@/app/api/courses/[id]/bridge/import/route';
import { POST as postBridgeFinalize } from '@/app/api/courses/[id]/bridge/finalize/route';
import { GET as getGlobalAnalytics } from '@/app/api/analytics/route';
import { GET as getCourseAnalytics } from '@/app/api/courses/[id]/analytics/route';
import {
  GET as getCourseExams,
  POST as postCourseExams,
  DELETE as deleteCourseExams,
} from '@/app/api/courses/[id]/exams/route';
import { GET as getCourseSearch } from '@/app/api/courses/[id]/search/route';
import { GET as getCourseFormulas } from '@/app/api/courses/[id]/formulas/route';
import { POST as postQuestionVariants } from '@/app/api/courses/[id]/questions/[questionId]/variants/route';

async function findAllApiRouteFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await findAllApiRouteFiles(full)));
    } else if (entry.isFile() && entry.name === 'route.ts') {
      results.push(full);
    }
  }
  return results.sort();
}

async function waitForJobCompletion(jobId: string): Promise<string> {
  let status = 'queued';
  for (let i = 0; i < 40 && (status === 'queued' || status === 'running'); i++) {
    await new Promise((r) => setTimeout(r, 80));
    const j = (await (
      await getJob(new Request(`http://localhost/api/jobs/${jobId}`), {
        params: Promise.resolve({ jobId }),
      })
    ).json()) as { job: { status: string } };
    status = j.job.status;
  }
  return status;
}

describe('packages/web thin API routes (delegating strictly to @course-notes/core)', () => {
  let tmpDir = '';
  const prevDir = process.env.COURSE_NOTES_DATA_DIR;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-web-test-'));
    process.env.COURSE_NOTES_DATA_DIR = tmpDir;
  });

  afterAll(async () => {
    if (prevDir === undefined) delete process.env.COURSE_NOTES_DATA_DIR;
    else process.env.COURSE_NOTES_DATA_DIR = prevDir;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('bootstraps zero-key demo course via /api/health, serves PDF Range requests, and exports valid Anki & Excel BOM CSVs', async () => {
    const hRes = await getHealth();
    expect(hRes.status).toBe(200);
    const h = (await hRes.json()) as { ok: boolean; demoCourseId: string };
    expect(h.ok).toBe(true);
    expect(h.demoCourseId).toBe(DEMO_COURSE_ID);

    const list = (await (await listCourses()).json()) as {
      courses: Array<{ id: string; isDemo: boolean }>;
    };
    expect(list.courses.some((c) => c.id === DEMO_COURSE_ID && c.isDemo)).toBe(true);

    const ovRes = await getCourse(new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}`), {
      params: Promise.resolve({ id: DEMO_COURSE_ID }),
    });
    const ov = (await ovRes.json()) as {
      course: { sources: Array<{ id: string; kind: string }> };
      chapters: Array<{ id: string }>;
    };
    expect(ov.chapters.length).toBeGreaterThanOrEqual(3);

    const pdfSrc = ov.course.sources.find((s) => s.kind === 'pdf')!;
    const rangeRes = await getCourseFile(
      new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/files/${pdfSrc.id}`, {
        headers: { range: 'bytes=0-15' },
      }),
      { params: Promise.resolve({ id: DEMO_COURSE_ID, sourceId: pdfSrc.id }) },
    );
    expect(rangeRes.status).toBe(206);
    expect(Buffer.from(await rangeRes.arrayBuffer()).toString('ascii')).toContain('%PDF-');

    // L1: suffix byte range bytes=-16 must return 206, not 416
    const suffixRes = await getCourseFile(
      new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/files/${pdfSrc.id}`, {
        headers: { range: 'bytes=-16' },
      }),
      { params: Promise.resolve({ id: DEMO_COURSE_ID, sourceId: pdfSrc.id }) },
    );
    expect(suffixRes.status).toBe(206);
    expect((await suffixRes.arrayBuffer()).byteLength).toBe(16);

    // Default Anki CSV (UTF-8 without BOM)
    const expRes = await getAnkiExport(
      new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/export`),
      { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
    );
    expect(expRes.status).toBe(200);
    const ankiText = await expRes.text();
    expect(ankiText.startsWith('\uFEFF')).toBe(false);
    const parsedAnki = parseAnkiCsv(ankiText);
    expect(parsedAnki.rows.length).toBeGreaterThanOrEqual(25);

    // Excel CSV (UTF-8 with BOM + Chinese 3-column headers + zero HTML tags)
    const excelRes = await getAnkiExport(
      new Request(
        `http://localhost/api/courses/${DEMO_COURSE_ID}/export?format=excel-csv&includeConcepts=1`,
      ),
      { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
    );
    expect(excelRes.status).toBe(200);
    const rawBytes = new Uint8Array(await excelRes.arrayBuffer());
    expect(Array.from(rawBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const parsedExcel = parseExcelCsv(
      new TextDecoder('utf-8', { ignoreBOM: true }).decode(rawBytes),
    );
    expect(parsedExcel.hasBom).toBe(true);
    expect(parsedExcel.headerRow).toEqual([...EXCEL_CSV_HEADERS]);
    expect(parsedExcel.rows.length).toBeGreaterThan(parsedAnki.rows.length);
  });

  it('handles import + estimate + mock trial build + config key masking + delete via API routes', async () => {
    const cRes = await createCourse(
      new Request('http://localhost/api/courses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Web API 集成测试课程',
          pastedText:
            '00:00:10 线性代数特征值满足 Ax = lambda x。\n\n00:02:00 相似对角化要求存在 n 个线性无关特征向量。',
        }),
      }),
    );
    expect(cRes.status).toBe(201);
    const created = (await cRes.json()) as {
      course: { id: string };
      estimate: { estimatedChapters: number };
    };
    expect(created.estimate.estimatedChapters).toBeGreaterThanOrEqual(1);

    const bRes = await postCourseAction(
      new Request(`http://localhost/api/courses/${created.course.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'build', mode: 'trial', maxChapters: 1, useMock: true }),
      }),
      { params: Promise.resolve({ id: created.course.id }) },
    );
    expect(bRes.status).toBe(202);
    const { job } = (await bRes.json()) as { job: { id: string } };
    expect(await waitForJobCompletion(job.id)).toBe('completed');

    const putRes = await putConfig(
      new Request('http://localhost/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          llm: {
            preset: 'deepseek',
            baseUrl: 'https://api.deepseek.com/v1',
            apiKey: 'sk-1234567890abcdef',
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
          vlm: null,
        }),
      }),
    );
    expect(putRes.status).toBe(200);
    const cfg = (await (await getConfig()).json()) as { config: { llm: { apiKey: string } } };
    expect(cfg.config.llm.apiKey).toContain('****');

    const delRes = await deleteCourse(
      new Request(`http://localhost/api/courses/${created.course.id}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: created.course.id }) },
    );
    expect(delRes.status).toBe(200);
  });

  it('covers v0.2 Web API features: PDF exercise mode, configure_sources, scan manual override + regenerate, mastery 3-state, onlyUnmastered export, and generate_more_questions', async () => {
    const pdfBuf = buildSyntheticPdf({
      bookmarks: [
        { title: '第一章 导数讲义', page: 1, level: 0 },
        { title: '第二章 扫描补充页', page: 2, level: 0 },
      ],
      pages: [
        {
          lines: [
            { text: '第一章 导数讲义', size: 16, bold: true },
            { text: '设函数 f(x) 在点 x0 的某邻域内有定义，导数刻画瞬时变化率。', size: 11 },
          ],
        },
        { scanned: true },
      ],
    });

    // Rejects invalid page range syntax with 400
    const badRes = await createCourse(
      new Request('http://localhost/api/courses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: '非法页码测试',
          contentMode: 'exercise',
          exercisePageRanges: 'abc-xyz',
          files: [{ name: 'test.pdf', kind: 'pdf', base64: pdfBuf.toString('base64') }],
        }),
      }),
    );
    expect(badRes.status).toBe(400);

    // Valid import with lecture mode first
    const createRes = await createCourse(
      new Request('http://localhost/api/courses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'v0.2 Web 全功能联调课',
          contentMode: 'auto',
          files: [{ name: 'calculus-scan.pdf', kind: 'pdf', base64: pdfBuf.toString('base64') }],
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const ingested = (await createRes.json()) as {
      course: { id: string; sources: Array<{ id: string }> };
      chapters: Array<{ id: string; kind: string }>;
    };
    const cid = ingested.course.id;
    const srcId = ingested.course.sources[0]!.id;
    expect(ingested.chapters.length).toBe(2);

    // Reconfigure source 1 page 1 as exercise mode before building
    const cfgSrcRes = await postCourseAction(
      new Request(`http://localhost/api/courses/${cid}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'configure_sources',
          updates: [{ sourceId: srcId, contentMode: 'auto', exercisePageRanges: [] }],
          allowRechapterize: true,
        }),
      }),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(cfgSrcRes.status).toBe(200);

    // Build full course with mock LLM
    const buildRes = await postCourseAction(
      new Request(`http://localhost/api/courses/${cid}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'build', mode: 'full', useMock: true }),
      }),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(buildRes.status).toBe(202);
    const buildJob = ((await buildRes.json()) as { job: { id: string } }).job;
    expect(await waitForJobCompletion(buildJob.id)).toBe('completed');

    // Verify missing scan page p.2 is reported on GET /pages & chapter detail
    const pagesRes = await getPages(new Request(`http://localhost/api/courses/${cid}/pages`), {
      params: Promise.resolve({ id: cid }),
    });
    expect(pagesRes.status).toBe(200);
    const pagesData = (await pagesRes.json()) as {
      missingScanPages: Array<{ page: number; sourceId: string }>;
    };
    expect(pagesData.missingScanPages.some((p) => p.page === 2 && p.sourceId === srcId)).toBe(true);

    // Save manual override text for scanned page 2 and trigger single-chapter regeneration
    const putPageRes = await putPages(
      new Request(`http://localhost/api/courses/${cid}/pages`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceId: srcId,
          page: 2,
          text: '第二章 扫描页补录：罗尔定理指出若 f(a)=f(b) 则存在驻点 f^{\\prime}(\\xi)=0。',
          regenerate: true,
          chapterId: ingested.chapters[1]!.id,
          useMock: true,
        }),
      }),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(putPageRes.status).toBe(200);
    const putPageBody = (await putPageRes.json()) as {
      remainingMissingPages: unknown[];
      job: { id: string } | null;
    };
    expect(putPageBody.remainingMissingPages).toHaveLength(0);
    expect(putPageBody.job?.id).toBeTruthy();
    expect(await waitForJobCompletion(putPageBody.job!.id)).toBe('completed');

    // Generate more questions (再来一组) for chapter 1
    const qBeforeRes = await getCourse(
      new Request(`http://localhost/api/courses/${cid}?view=questions`),
      { params: Promise.resolve({ id: cid }) },
    );
    const qBefore = (await qBeforeRes.json()) as {
      questions: Array<{ id: string }>;
      summary: { total: number; mastered: number; unmastered: number };
    };
    expect(qBefore.questions.length).toBeGreaterThanOrEqual(4);

    const moreRes = await postCourseAction(
      new Request(`http://localhost/api/courses/${cid}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'generate_more_questions',
          chapterId: ingested.chapters[0]!.id,
          count: 3,
          useMock: true,
        }),
      }),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(moreRes.status).toBe(200);
    const moreData = (await moreRes.json()) as {
      added: Array<{ id: string }>;
      totalInChapter: number;
    };
    expect(moreData.added.length).toBeGreaterThanOrEqual(1);

    // Mark mastery states (wrong, mastered) and test onlyUnmastered export (including all-mastered 0-card CSV)
    const allQs = (
      (await (
        await getCourse(new Request(`http://localhost/api/courses/${cid}?view=questions`), {
          params: Promise.resolve({ id: cid }),
        })
      ).json()) as { questions: Array<{ id: string }> }
    ).questions;

    const firstQ = allQs[0]!;
    const putM1 = await putMastery(
      new Request(`http://localhost/api/courses/${cid}/mastery`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: firstQ.id, status: 'wrong', lastAnswer: 'A' }),
      }),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(putM1.status).toBe(200);
    const mGet = (await (
      await getMastery(new Request(`http://localhost/api/courses/${cid}/mastery`), {
        params: Promise.resolve({ id: cid }),
      })
    ).json()) as { summary: { wrong: number } };
    expect(mGet.summary.wrong).toBe(1);

    // Mark all questions mastered -> onlyUnmastered export must succeed with 0 rows (P3-3)
    for (const q of allQs) {
      await putMastery(
        new Request(`http://localhost/api/courses/${cid}/mastery`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ questionId: q.id, status: 'mastered' }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
    }

    const zeroExp = await getAnkiExport(
      new Request(
        `http://localhost/api/courses/${cid}/export?format=excel-csv&onlyUnmastered=1&preview=1`,
      ),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(zeroExp.status).toBe(200);
    const zeroBody = (await zeroExp.json()) as { cardCount: number; csv: string };
    expect(zeroBody.cardCount).toBe(0);
    expect(parseExcelCsv(zeroBody.csv).rows).toHaveLength(0);

    // Reset mastery
    const resetRes = await deleteMastery(
      new Request(`http://localhost/api/courses/${cid}/mastery`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(resetRes.status).toBe(200);
    expect(((await resetRes.json()) as { summary: { mastered: number } }).summary.mastered).toBe(0);

    await deleteCourse(new Request(`http://localhost/api/courses/${cid}`, { method: 'DELETE' }), {
      params: Promise.resolve({ id: cid }),
    });
  });

  it('auto-scans ALL src/app/api/**/route.ts modules, enforces 403 READONLY_DEMO on every mutating method, and blocks non-demo files & jobs under COURSE_NOTES_READONLY_DEMO=1', async () => {
    // First create a non-demo course with a PDF and a build job while writable
    const nonDemoPdf = buildSyntheticPdf({
      pages: [{ lines: [{ text: '私有课程机密讲义内容', size: 12 }] }],
    });
    const privCreateRes = await createCourse(
      new Request('http://localhost/api/courses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: '私有非示例课',
          files: [{ name: 'private.pdf', kind: 'pdf', base64: nonDemoPdf.toString('base64') }],
        }),
      }),
    );
    expect(privCreateRes.status).toBe(201);
    const privCreated = (await privCreateRes.json()) as {
      course: { id: string; sources: Array<{ id: string }> };
    };
    const privCid = privCreated.course.id;
    const privSrcId = privCreated.course.sources[0]!.id;
    const privJobRes = await postCourseAction(
      new Request(`http://localhost/api/courses/${privCid}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'build', mode: 'trial', useMock: true }),
      }),
      { params: Promise.resolve({ id: privCid }) },
    );
    expect(privJobRes.status).toBe(202);
    const privJobId = ((await privJobRes.json()) as { job: { id: string } }).job.id;
    await waitForJobCompletion(privJobId);

    const prevFlag = process.env.COURSE_NOTES_READONLY_DEMO;
    process.env.COURSE_NOTES_READONLY_DEMO = '1';
    try {
      // Defense-in-depth: underlying core service also switches to readOnly: true
      expect(getService().readOnly).toBe(true);

      // Non-demo raw PDF file, question image, and non-demo job MUST be blocked (404) in readonly demo mode (Audit #6)
      const privFileRes = await getCourseFile(
        new Request(`http://localhost/api/courses/${privCid}/files/${privSrcId}`),
        { params: Promise.resolve({ id: privCid, sourceId: privSrcId }) },
      );
      expect(privFileRes.status).toBe(404);

      const privImgRes = await getQuestionImage(
        new Request(
          `http://localhost/api/courses/${privCid}/question-images/qimg_1234567890abcdef.png`,
        ),
        { params: Promise.resolve({ id: privCid, imageId: 'qimg_1234567890abcdef.png' }) },
      );
      expect(privImgRes.status).toBe(404);

      const privJobGetRes = await getJob(new Request(`http://localhost/api/jobs/${privJobId}`), {
        params: Promise.resolve({ jobId: privJobId }),
      });
      expect(privJobGetRes.status).toBe(404);

      // Demo course raw PDF file MUST remain accessible (200)
      const demoFileRes = await getCourseFile(
        new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/files/src_demo_pdf`),
        { params: Promise.resolve({ id: DEMO_COURSE_ID, sourceId: 'src_demo_pdf' }) },
      );
      expect(demoFileRes.status).toBe(200);

      const hRes = await getHealth();
      expect(hRes.status).toBe(200);
      const h = (await hRes.json()) as { ok: boolean; readOnlyDemo: boolean };
      expect(h.ok).toBe(true);
      expect(h.readOnlyDemo).toBe(true);

      const listRes = await listCourses();
      expect(listRes.status).toBe(200);
      const list = (await listRes.json()) as { courses: Array<{ id: string; isDemo: boolean }> };
      expect(list.courses.length).toBeGreaterThanOrEqual(1);
      expect(list.courses.every((c) => c.isDemo)).toBe(true);

      const expRes = await getAnkiExport(
        new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/export?format=excel-csv`),
        { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
      );
      expect(expRes.status).toBe(200);

      // Non-demo bundle export MUST return 403 READONLY_DEMO; demo bundle export MUST succeed (200) and force includesMastery=false
      const privBundleRes = await getCourseBundle(
        new Request(`http://localhost/api/courses/${privCid}/bundle`),
        { params: Promise.resolve({ id: privCid }) },
      );
      expect(privBundleRes.status).toBe(403);
      expect(((await privBundleRes.json()) as { code?: string }).code).toBe('READONLY_DEMO');

      const demoBundleRes = await getCourseBundle(
        new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/bundle?includeMastery=1`),
        { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
      );
      expect(demoBundleRes.status).toBe(200);
      expect(demoBundleRes.headers.get('content-type')).toBe('application/zip');
      const demoBundleBuf = Buffer.from(await demoBundleRes.arrayBuffer());
      const demoBundleTmp = path.join(tmpDir, 'ro-demo-bundle.tracenote.zip');
      await fs.writeFile(demoBundleTmp, demoBundleBuf);
      const demoZip = await openZipArchive(demoBundleTmp);
      try {
        const manifest = JSON.parse(
          (await demoZip.readEntryBuffer('manifest.json')).toString('utf8'),
        ) as { includesMastery: boolean };
        expect(manifest.includesMastery).toBe(false);
        expect(demoZip.getEntry('mastery.jsonl')).toBeUndefined();
      } finally {
        await demoZip.close();
        await fs.rm(demoBundleTmp, { force: true });
      }

      // Dynamic filesystem scan of every route.ts under src/app/api
      const apiRoot = path.resolve(import.meta.dirname, '../src/app/api');
      const routeFiles = await findAllApiRouteFiles(apiRoot);
      expect(routeFiles.length).toBeGreaterThanOrEqual(18);

      const mutatingMethods = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;
      let checkedMutatingHandlers = 0;

      for (const routeFile of routeFiles) {
        const mod = (await import(pathToFileURL(routeFile).href)) as Record<string, unknown>;
        for (const method of mutatingMethods) {
          const handler = mod[method];
          if (typeof handler !== 'function') continue;
          checkedMutatingHandlers++;
          const req = new Request('http://localhost/api/readonly-scan-check', {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'build',
              target: 'llm',
              title: 'blocked',
              questionId: 'q1',
              sourceId: 's1',
              page: 1,
            }),
          });
          const ctx = {
            params: Promise.resolve({
              id: DEMO_COURSE_ID,
              jobId: 'job_fake',
              sourceId: 'src_fake',
              questionId: 'q_fake',
              imageId: 'qimg_1234567890abcdef.png',
            }),
          };
          const res = (await (handler as (r: Request, c: unknown) => Promise<Response>)(
            req,
            ctx,
          )) as Response;
          const relPath = path.relative(apiRoot, routeFile).replace(/\\/g, '/');
          expect(res.status, `${method} ${relPath} must return 403`).toBe(403);
          const payload = (await res.json()) as { code?: string };
          expect(payload.code, `${method} ${relPath} must return READONLY_DEMO`).toBe(
            'READONLY_DEMO',
          );
        }
      }

      // Verify we scanned all expected mutating handlers across v0.1-v0.6 routes
      expect(checkedMutatingHandlers).toBeGreaterThanOrEqual(22);
    } finally {
      if (prevFlag === undefined) delete process.env.COURSE_NOTES_READONLY_DEMO;
      else process.env.COURSE_NOTES_READONLY_DEMO = prevFlag;
      await deleteCourse(
        new Request(`http://localhost/api/courses/${privCid}`, { method: 'DELETE' }),
        { params: Promise.resolve({ id: privCid }) },
      ).catch(() => undefined);
    }
  });

  it('covers v0.2.1 Web APIs: append sources without invalidating old chapters, native .xlsx export + needs_review separation, and local server shutdown + pid cleanup', async () => {
    // 1. Create a course with PDF #1 and build it completely
    const pdf1 = buildSyntheticPdf({
      pages: [
        { lines: [{ text: '第一讲：控制系统基本概念与反馈原理。', size: 12 }] },
        { lines: [{ text: '第一讲第2页：开环控制与闭环控制性能对比。', size: 12 }] },
      ],
    });
    const pdf2 = buildSyntheticPdf({
      pages: [
        {
          lines: [
            { text: '习题2-1 求传递函数 G(s)=1/(s+2) 的单位冲激响应。', size: 11 },
            { text: '答：e^{-2t}', size: 11 },
            { text: '习题2-2 求一阶系统时间常数 T 对调节时间的影响。', size: 11 },
            { text: '答：调节时间约为 3T 或 4T。', size: 11 },
          ],
        },
      ],
    });

    const createRes = await createCourse(
      new Request('http://localhost/api/courses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'v0.2.1 追加与导出回归课',
          files: [{ name: '01_讲义一.pdf', kind: 'pdf', base64: pdf1.toString('base64') }],
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      course: { id: string };
      chapters: Array<{ id: string }>;
    };
    const cid = created.course.id;

    const b1Res = await postCourseAction(
      new Request(`http://localhost/api/courses/${cid}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'build', mode: 'full', useMock: true }),
      }),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(b1Res.status).toBe(202);
    expect(
      await waitForJobCompletion(((await b1Res.json()) as { job: { id: string } }).job.id),
    ).toBe('completed');

    // 2. Append PDF #2 (exercise mode) via POST /api/courses/[id]/sources
    const appendRes = await appendCourseSources(
      new Request(`http://localhost/api/courses/${cid}/sources`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contentMode: 'exercise',
          files: [{ name: '02_讲义二习题.pdf', kind: 'pdf', base64: pdf2.toString('base64') }],
        }),
      }),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(appendRes.status).toBe(200);
    const appended = (await appendRes.json()) as {
      chapters: Array<{
        id: string;
        sourceGroupTitle?: string;
        parentTitle?: string;
        kind: string;
      }>;
      addedChapters: Array<{ id: string; kind: string }>;
    };
    expect(appended.addedChapters).toHaveLength(1);
    expect(appended.addedChapters[0]!.kind).toBe('exercise');
    expect(appended.chapters.map((c) => c.sourceGroupTitle)).toEqual([
      '01_讲义一',
      '02_讲义二习题',
    ]);

    // Old chapter MUST remain 'ready' after append!
    const ovAfterAppend = (await (
      await getCourse(new Request(`http://localhost/api/courses/${cid}`), {
        params: Promise.resolve({ id: cid }),
      })
    ).json()) as { chapters: Array<{ id: string; notesStatus: string }> };
    expect(ovAfterAppend.chapters[0]!.notesStatus).toBe('ready');
    expect(ovAfterAppend.chapters[1]!.notesStatus).toBe('pending');

    // 3. Mark only 1 question 'wrong' & 1 'review' -> reviewMode=needs_review strictly excludes unmarked,
    //    and reviewMode=unmarked strictly includes ONLY unmarked!
    const qsRes = (await (
      await getCourse(new Request(`http://localhost/api/courses/${cid}?view=questions`), {
        params: Promise.resolve({ id: cid }),
      })
    ).json()) as { questions: Array<{ id: string }> };
    expect(qsRes.questions.length).toBeGreaterThanOrEqual(4);
    await putMastery(
      new Request(`http://localhost/api/courses/${cid}/mastery`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: qsRes.questions[0]!.id, status: 'review' }),
      }),
      { params: Promise.resolve({ id: cid }) },
    );
    await putMastery(
      new Request(`http://localhost/api/courses/${cid}/mastery`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: qsRes.questions[1]!.id, status: 'wrong' }),
      }),
      { params: Promise.resolve({ id: cid }) },
    );

    const reviewPreviewRes = await getAnkiExport(
      new Request(
        `http://localhost/api/courses/${cid}/export?format=anki-csv&reviewMode=needs_review&preview=1`,
      ),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(reviewPreviewRes.status).toBe(200);
    const reviewPreview = (await reviewPreviewRes.json()) as {
      cardCount: number;
      cards: Array<{ questionId?: string }>;
    };
    expect(reviewPreview.cardCount).toBe(2);
    // wrong MUST come before review, and unmarked questions MUST NOT appear
    expect(reviewPreview.cards.map((c) => c.questionId)).toEqual([
      qsRes.questions[1]!.id,
      qsRes.questions[0]!.id,
    ]);

    const unmarkedPreviewRes = await getAnkiExport(
      new Request(
        `http://localhost/api/courses/${cid}/export?format=anki-csv&reviewMode=unmarked&preview=1`,
      ),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(unmarkedPreviewRes.status).toBe(200);
    const unmarkedPreview = (await unmarkedPreviewRes.json()) as {
      cardCount: number;
      cards: Array<{ questionId?: string }>;
    };
    expect(unmarkedPreview.cardCount).toBe(qsRes.questions.length - 2);
    expect(unmarkedPreview.cards.some((c) => c.questionId === qsRes.questions[0]!.id)).toBe(false);
    expect(unmarkedPreview.cards.some((c) => c.questionId === qsRes.questions[1]!.id)).toBe(false);

    // 4. Native Excel .xlsx export returns valid PK\x03\x04 binary with correct MIME & .xlsx filename
    const xlsxRes = await getAnkiExport(
      new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/export?format=excel-xlsx`),
      { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
    );
    expect(xlsxRes.status).toBe(200);
    expect(xlsxRes.headers.get('content-type')).toBe(EXCEL_XLSX_MIME);
    expect(xlsxRes.headers.get('content-disposition')).toContain('.xlsx');
    const xlsxBytes = new Uint8Array(await xlsxRes.arrayBuffer());
    expect(Array.from(xlsxBytes.slice(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);

    // 5. Hardened /api/server/shutdown security + active-job guard (Audit P1 #2)
    // 5a. Disabled by default when NOT started by portable/local launcher (e.g. Docker / plain next start)
    delete process.env.TRACENOTE_PORTABLE;
    delete process.env.TRACENOTE_LOCAL_LAUNCHER;
    delete process.env.TRACENOTE_SHUTDOWN_TOKEN;
    const disabledStop = await postServerShutdown(
      new Request('http://localhost:3000/api/server/shutdown', {
        method: 'POST',
        headers: { Host: 'localhost:3000', 'Sec-Fetch-Site': 'same-origin' },
      }),
    );
    expect(disabledStop.status).toBe(403);
    expect(((await disabledStop.json()) as { code: string }).code).toBe('SHUTDOWN_DISABLED');

    // 5b. Enable launcher mode with per-boot token and verify origin, host, token, and active-lock checks
    const bootToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
    process.env.TRACENOTE_PORTABLE = '1';
    process.env.TRACENOTE_SHUTDOWN_TOKEN = bootToken;
    try {
      const badHost = await postServerShutdown(
        new Request('http://evil.example:3000/api/server/shutdown', {
          method: 'POST',
          headers: {
            Host: 'evil.example:3000',
            'X-TraceNote-Shutdown-Token': bootToken,
          },
        }),
      );
      expect(badHost.status).toBe(403);
      expect(((await badHost.json()) as { code: string }).code).toBe('FORBIDDEN_HOST');

      const crossSite = await postServerShutdown(
        new Request('http://localhost:3000/api/server/shutdown', {
          method: 'POST',
          headers: {
            Host: 'localhost:3000',
            Origin: 'https://evil.example',
            'Sec-Fetch-Site': 'cross-site',
            'X-TraceNote-Shutdown-Token': bootToken,
          },
        }),
      );
      expect(crossSite.status).toBe(403);
      expect(((await crossSite.json()) as { code: string }).code).toBe('FORBIDDEN_ORIGIN');

      const badToken = await postServerShutdown(
        new Request('http://localhost:3000/api/server/shutdown', {
          method: 'POST',
          headers: {
            Host: 'localhost:3000',
            Origin: 'http://localhost:3000',
            'Sec-Fetch-Site': 'same-origin',
            'X-TraceNote-Shutdown-Token': 'wrong-token-value-1234',
          },
        }),
      );
      expect(badToken.status).toBe(403);
      expect(((await badToken.json()) as { code: string }).code).toBe('INVALID_SHUTDOWN_TOKEN');

      // Active course .lock MUST block shutdown with 409 ACTIVE_JOB_RUNNING
      const courseLockPath = path.join(tmpDir, 'courses', cid, '.lock');
      const nowIso = new Date().toISOString();
      await fs.writeFile(
        courseLockPath,
        JSON.stringify({
          bootId: 'active-test-boot',
          pid: process.pid,
          jobId: 'job_busy_test',
          acquiredAt: nowIso,
          heartbeatAt: nowIso,
        }),
        'utf8',
      );
      try {
        const busyRes = await postServerShutdown(
          new Request('http://localhost:3000/api/server/shutdown', {
            method: 'POST',
            headers: {
              Host: 'localhost:3000',
              Origin: 'http://localhost:3000',
              'Sec-Fetch-Site': 'same-origin',
              'X-TraceNote-Shutdown-Token': bootToken,
            },
          }),
        );
        expect(busyRes.status).toBe(409);
        expect(((await busyRes.json()) as { code: string }).code).toBe('ACTIVE_JOB_RUNNING');
      } finally {
        await fs.rm(courseLockPath, { force: true });
      }

      // Valid localhost + same-origin + exact token + idle -> 200 and cleans ONLY own PID file!
      const pidFile = path.join(tmpDir, 'server.pid');
      await fs.writeFile(pidFile, JSON.stringify({ pid: process.pid, token: bootToken }), 'utf8');
      const stopRes = await postServerShutdown(
        new Request('http://localhost:3000/api/server/shutdown', {
          method: 'POST',
          headers: {
            Host: 'localhost:3000',
            Origin: 'http://localhost:3000',
            'Sec-Fetch-Site': 'same-origin',
            'X-TraceNote-Shutdown-Token': bootToken,
          },
        }),
      );
      expect(stopRes.status).toBe(200);
      const stopBody = (await stopRes.json()) as { ok: boolean; stopping: boolean };
      expect(stopBody.ok).toBe(true);
      expect(stopBody.stopping).toBe(true);
      await expect(fs.access(pidFile)).rejects.toThrow();
    } finally {
      delete process.env.TRACENOTE_PORTABLE;
      delete process.env.TRACENOTE_SHUTDOWN_TOKEN;
    }

    await deleteCourse(new Request(`http://localhost/api/courses/${cid}`, { method: 'DELETE' }), {
      params: Promise.resolve({ id: cid }),
    });
  });

  it('covers v0.3.0 Web APIs: streaming multipart upload, selective chapterIds + extract_only build, answer_key backfill, single-question solve, PATCH/DELETE overrides, image upload & traversal block, config test ping, course rename, and Markdown export', async () => {
    // 1. Streaming multipart PDF upload (File.stream -> temp file -> raw/) with 2 chapters
    const pdfTwoCh = buildSyntheticPdf({
      bookmarks: [
        { title: '第一章 习题', page: 1, level: 0 },
        { title: '第二章 习题', page: 2, level: 0 },
      ],
      pages: [
        {
          lines: [
            { text: '第一章 同步习题', size: 15, bold: true },
            { text: '习题1-1 如图所示，根据电路图求节点电压 $U_A$。', size: 11 },
            { text: '习题1-2 求导数 $(e^{3x})^{\\prime}$。', size: 11 },
          ],
        },
        {
          lines: [
            { text: '第二章 同步习题', size: 15, bold: true },
            { text: '习题2-1 求积分 $\\int_0^1 2x\\,dx$。', size: 11 },
          ],
        },
      ],
    });

    const form = new FormData();
    form.append('title', 'v0.3.0 全新 API 测试课');
    form.append('contentMode', 'exercise');
    form.append(
      'files',
      new File([new Uint8Array(pdfTwoCh)], '01_习题集.pdf', { type: 'application/pdf' }),
    );
    const mpCreateRes = await createCourse(
      new Request('http://localhost/api/courses', { method: 'POST', body: form }),
    );
    expect(mpCreateRes.status).toBe(201);
    const created = (await mpCreateRes.json()) as {
      course: { id: string; sources: Array<{ byteSize: number; sha256: string }> };
      chapters: Array<{ id: string }>;
    };
    const cid = created.course.id;
    expect(created.course.sources[0]!.byteSize).toBe(pdfTwoCh.length);
    expect(created.course.sources[0]!.sha256).toBe(sha256Hex(pdfTwoCh));
    expect(created.chapters).toHaveLength(2);

    // 2. Rename course via PATCH /api/courses/[id] (+ guard demo & empty title)
    const renameRes = await patchCourse(
      new Request(`http://localhost/api/courses/${cid}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '自动控制与高数联调课', description: '含答案册与错题本' }),
      }),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(renameRes.status).toBe(200);
    expect(((await renameRes.json()) as { course: { title: string } }).course.title).toBe(
      '自动控制与高数联调课',
    );
    const demoRenameRes = await patchCourse(
      new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '禁止修改示例课' }),
      }),
      { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
    );
    expect(demoRenameRes.status).toBe(400);

    // 3. Selective chapter build (chapterIds: [ch1]) with exerciseSolveMode: 'extract_only'
    const ch1Id = created.chapters[0]!.id;
    const ch2Id = created.chapters[1]!.id;
    const selBuildRes = await postCourseAction(
      new Request(`http://localhost/api/courses/${cid}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'build',
          chapterIds: [ch1Id],
          exerciseSolveMode: 'extract_only',
          useMock: true,
        }),
      }),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(selBuildRes.status).toBe(202);
    const selJob = ((await selBuildRes.json()) as { job: { id: string } }).job;
    expect(await waitForJobCompletion(selJob.id)).toBe('completed');

    // Only ch1 is ready; ch2 remains pending!
    const ovSel = (await (
      await getCourse(new Request(`http://localhost/api/courses/${cid}`), {
        params: Promise.resolve({ id: cid }),
      })
    ).json()) as { chapters: Array<{ id: string; notesStatus: string }> };
    expect(ovSel.chapters.find((c) => c.id === ch1Id)?.notesStatus).toBe('ready');
    expect(ovSel.chapters.find((c) => c.id === ch2Id)?.notesStatus).toBe('pending');

    const ch1Qs = (
      (await (
        await getCourse(new Request(`http://localhost/api/courses/${cid}?view=questions`), {
          params: Promise.resolve({ id: cid }),
        })
      ).json()) as {
        questions: Array<{
          id: string;
          sourceNumber?: string;
          answer: string;
          answerStatus?: string;
        }>;
      }
    ).questions;
    expect(ch1Qs).toHaveLength(2);
    expect(ch1Qs.every((q) => q.answerStatus === 'pending' && q.answer === '')).toBe(true);

    // 4. On-demand single-question solve (vision mock for figure question)
    const q1 = ch1Qs.find((q) => q.sourceNumber?.includes('1-1'))!;
    const q2 = ch1Qs.find((q) => q.sourceNumber?.includes('1-2'))!;
    const solveRes = await postSolveQuestion(
      new Request(`http://localhost/api/courses/${cid}/questions/${q1.id}/solve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'vision', useMock: true, mockVlm: true }),
      }),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(solveRes.status).toBe(200);
    const solveData = (await solveRes.json()) as {
      solvedBy: string;
      question: { answerStatus: string; solvedBy: string; diagram?: { kind: string } };
    };
    expect(solveData.solvedBy).toBe('vision');
    expect(solveData.question.answerStatus).toBe('inferred');
    expect(solveData.question.diagram?.kind).toBe('mermaid');

    // 5. PATCH manual answer edit (locks user_edited & rejects malicious SVG) + upload PNG + traversal block
    const badSvgPatch = await patchQuestion(
      new Request(`http://localhost/api/courses/${cid}/questions/${q1.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          diagram: { kind: 'svg', code: '<svg><script>alert(1)</script></svg>' },
        }),
      }),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(badSvgPatch.status).toBe(400);

    const editRes = await patchQuestion(
      new Request(`http://localhost/api/courses/${cid}/questions/${q1.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          answer: '$U_A = 12\\,\\text{V}$',
          explanation: '节点电流方程直接解得 $U_A = 12\\,\\text{V}$。',
          userNote: 'KCL 节点法必考点',
          diagram: {
            kind: 'mermaid',
            code: 'flowchart LR\n  A[列KCL方程] --> B[解得U_A=12V]',
            caption: '求解思路',
          },
        }),
      }),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(editRes.status).toBe(200);
    const editedQ = (
      (await editRes.json()) as {
        question: { answerStatus: string; answerInferred: boolean; confidence: string };
      }
    ).question;
    expect(editedQ.answerStatus).toBe('user_edited');
    expect(editedQ.answerInferred).toBe(false);
    expect(editedQ.confidence).toBe('high');

    // Upload valid PNG image & serve via GET /question-images/[imageId]
    const imgForm = new FormData();
    imgForm.append(
      'image',
      new File([Buffer.from(MINIMAL_1X1_PNG_BASE64, 'base64')], 'note.png', { type: 'image/png' }),
    );
    const imgUpRes = await postQuestionImage(
      new Request(`http://localhost/api/courses/${cid}/questions/${q1.id}/images`, {
        method: 'POST',
        body: imgForm,
      }),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(imgUpRes.status).toBe(201);
    const imgUp = (await imgUpRes.json()) as { imageId: string; url: string };
    expect(imgUp.imageId).toMatch(/^qimg_[a-f0-9]{16}\.png$/);

    const imgGetRes = await getQuestionImage(
      new Request(`http://localhost/api/courses/${cid}/question-images/${imgUp.imageId}`),
      { params: Promise.resolve({ id: cid, imageId: imgUp.imageId }) },
    );
    expect(imgGetRes.status).toBe(200);
    expect(imgGetRes.headers.get('content-type')).toBe('image/png');
    expect(imgGetRes.headers.get('x-content-type-options')).toBe('nosniff');

    // Reject invalid MIME/SVG and oversized (>10MB) image uploads
    const badImgForm = new FormData();
    badImgForm.append(
      'image',
      new File([Buffer.from('<svg><script>alert(1)</script></svg>')], 'xss.svg', {
        type: 'image/svg+xml',
      }),
    );
    const badImgRes = await postQuestionImage(
      new Request(`http://localhost/api/courses/${cid}/questions/${q1.id}/images`, {
        method: 'POST',
        body: badImgForm,
      }),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(badImgRes.status).toBe(400);

    const bigImgRes = await postQuestionImage(
      new Request(`http://localhost/api/courses/${cid}/questions/${q1.id}/images`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          base64: Buffer.alloc(10 * 1024 * 1024 + 16, 0).toString('base64'),
          mimeType: 'image/png',
        }),
      }),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(bigImgRes.status).toBe(413);

    // Path traversal & invalid image IDs MUST be blocked with 400
    for (const badId of ['../course.json', '..%2Fcourse.json', 'a/b.png', 'evil.svg']) {
      const travRes = await getQuestionImage(
        new Request(
          `http://localhost/api/courses/${cid}/question-images/${encodeURIComponent(badId)}`,
        ),
        { params: Promise.resolve({ id: cid, imageId: badId }) },
      );
      expect(travRes.status, `traversal id ${badId} must return 400`).toBe(400);
    }

    // 6. Append answer_key PDF + run independent backfill_answers action (protects q1 user_edited, upgrades q2 pending -> official)
    const akPdf = buildSyntheticPdf({
      pages: [
        {
          lines: [
            { text: '第一章 参考答案', size: 15, bold: true },
            { text: '习题1-1 答案：10V。', size: 11 },
            { text: '习题1-2 答案：$3e^{3x}$。解析：复合求导乘以内层导数 3。', size: 11 },
          ],
        },
      ],
    });
    const appendAkRes = await appendCourseSources(
      new Request(`http://localhost/api/courses/${cid}/sources`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contentMode: 'answer_key',
          files: [{ name: '答案册.pdf', kind: 'pdf', base64: akPdf.toString('base64') }],
        }),
      }),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(appendAkRes.status).toBe(200);
    expect(((await appendAkRes.json()) as { addedChapters: unknown[] }).addedChapters).toHaveLength(
      0,
    );

    const bfActionRes = await postCourseAction(
      new Request(`http://localhost/api/courses/${cid}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'backfill_answers', useMock: true }),
      }),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(bfActionRes.status).toBe(202);
    const bfJob = ((await bfActionRes.json()) as { job: { id: string; type: string } }).job;
    expect(bfJob.type).toBe('backfill_answers');
    expect(await waitForJobCompletion(bfJob.id)).toBe('completed');

    const afterBfQs = (
      (await (
        await getCourse(new Request(`http://localhost/api/courses/${cid}?view=questions`), {
          params: Promise.resolve({ id: cid }),
        })
      ).json()) as {
        questions: Array<{ id: string; answer: string; answerStatus: string }>;
      }
    ).questions;
    expect(afterBfQs.find((q) => q.id === q1.id)?.answer).toContain('12'); // user_edited preserved!
    expect(afterBfQs.find((q) => q.id === q2.id)?.answer).toContain('3e^{3x}');
    expect(afterBfQs.find((q) => q.id === q2.id)?.answerStatus).toBe('official');

    // 7. Mark q1 wrong and export both notes_md & mistakes_md with RFC 5987 Chinese filename header
    await putMastery(
      new Request(`http://localhost/api/courses/${cid}/mastery`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: q1.id, status: 'wrong', lastAnswer: '8V' }),
      }),
      { params: Promise.resolve({ id: cid }) },
    );

    const notesMdRes = await getAnkiExport(
      new Request(`http://localhost/api/courses/${cid}/export?format=notes_md`),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(notesMdRes.status).toBe(200);
    expect(notesMdRes.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(notesMdRes.headers.get('content-disposition')).toContain("filename*=UTF-8''");
    const notesMdText = await notesMdRes.text();
    expect(notesMdText).toContain('# 自动控制与高数联调课');
    expect(notesMdText).toContain('```mermaid');
    expect(notesMdText).toContain('KCL 节点法必考点');

    const mistakesMdRes = await getAnkiExport(
      new Request(`http://localhost/api/courses/${cid}/export?format=mistakes_md`),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(mistakesMdRes.status).toBe(200);
    const mistakesMdText = await mistakesMdRes.text();
    expect(mistakesMdText).toContain('错题与待复习本');
    expect(mistakesMdText).toContain('$U_A = 12\\,\\text{V}$');
    expect(mistakesMdText).toContain('8V');

    // DELETE override restores q1 back to base (non-user_edited)
    const delOvRes = await deleteQuestionOverride(
      new Request(`http://localhost/api/courses/${cid}/questions/${q1.id}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(delOvRes.status).toBe(200);
    expect(
      ((await delOvRes.json()) as { restored: boolean; question: { answerStatus: string } })
        .restored,
    ).toBe(true);

    // 8. POST /api/config/test (masked key fallback + 401 hint + VLM ping)
    await putConfig(
      new Request('http://localhost/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          llm: {
            preset: 'deepseek',
            baseUrl: 'http://127.0.0.1:18888/v1',
            apiKey: 'sk-stored-real-key-8888',
            model: 'deepseek-chat',
            supportsVision: false,
            jsonMode: 'json_object',
            maxOutputTokens: 6144,
            timeoutMs: 10000,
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
        }),
      }),
    );

    const origFetch = globalThis.fetch;
    try {
      let seenAuth = '';
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        seenAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
        return new Response(
          JSON.stringify({ model: 'deepseek-chat', choices: [{ message: { content: 'OK' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      const pingLlmRes = await postConfigTest(
        new Request('http://localhost/api/config/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target: 'llm', draft: { apiKey: 'sk-****8888' } }),
        }),
      );
      expect(pingLlmRes.status).toBe(200);
      const pingLlm = (await pingLlmRes.json()) as {
        ok: boolean;
        latencyMs: number;
        model: string;
      };
      expect(pingLlm.ok).toBe(true);
      expect(pingLlm.latencyMs).toBeGreaterThan(0);
      expect(seenAuth).toBe('Bearer sk-stored-real-key-8888');

      globalThis.fetch = (async () =>
        new Response('unauthorized', { status: 401 })) as typeof fetch;
      const failPingRes = await postConfigTest(
        new Request('http://localhost/api/config/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target: 'vlm' }),
        }),
      );
      expect(failPingRes.status).toBe(200);
      const failPing = (await failPingRes.json()) as {
        ok: boolean;
        hint?: string;
        pdftoppmAvailable?: boolean;
      };
      expect(failPing.ok).toBe(false);
      expect(failPing.hint).toContain('API Key');
      expect(typeof failPing.pdftoppmAvailable).toBe('boolean');
    } finally {
      globalThis.fetch = origFetch;
      await putConfig(
        new Request('http://localhost/api/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ llm: null, vlm: null }),
        }),
      );
    }

    await deleteCourse(new Request(`http://localhost/api/courses/${cid}`, { method: 'DELETE' }), {
      params: Promise.resolve({ id: cid }),
    });
  });

  it('enforces final-audit security & streaming fixes across all Web APIs (P1-1 CSRF/key-exfil/pdftoppm, P1-4/P3-4 streaming multipart + ENOSPC + temp cleanup + fileConfigs index, P2-2/P2-3 PDF cache ref-count & canvas serialization)', async () => {
    // 1. P1-1: Auto-scan EVERY mutating handler under src/app/api for cross-site Origin / Sec-Fetch-Site rejection
    const apiRoot = path.resolve(import.meta.dirname, '../src/app/api');
    const routeFiles = await findAllApiRouteFiles(apiRoot);
    const mutatingMethods = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;
    let csrfChecked = 0;

    for (const routeFile of routeFiles) {
      const mod = (await import(pathToFileURL(routeFile).href)) as Record<string, unknown>;
      for (const method of mutatingMethods) {
        const handler = mod[method];
        if (typeof handler !== 'function') continue;
        csrfChecked++;
        const crossSiteReq = new Request('http://127.0.0.1:3000/api/csrf-check', {
          method,
          headers: {
            Host: '127.0.0.1:3000',
            Origin: 'https://evil.example',
            'Sec-Fetch-Site': 'cross-site',
            'Content-Type': 'text/plain',
          },
          body: JSON.stringify({ target: 'llm' }),
        });
        const ctx = {
          params: Promise.resolve({
            id: DEMO_COURSE_ID,
            jobId: 'job_fake',
            sourceId: 'src_fake',
            questionId: 'q_fake',
            imageId: 'qimg_1234567890abcdef.png',
          }),
        };
        const res = (await (handler as (r: Request, c: unknown) => Promise<Response>)(
          crossSiteReq,
          ctx,
        )) as Response;
        const relPath = path.relative(apiRoot, routeFile).replace(/\\/g, '/');
        expect(res.status, `cross-site ${method} ${relPath} must return 403`).toBe(403);
      }
    }
    expect(csrfChecked).toBeGreaterThanOrEqual(19);

    // 2. P1-1: POST /api/config/test blocks text/plain (415), blocks key exfiltration on baseUrl change, and ignores pdftoppmPath in request body
    const textPlainRes = await postConfigTest(
      new Request('http://127.0.0.1:3000/api/config/test', {
        method: 'POST',
        headers: {
          Host: '127.0.0.1:3000',
          Origin: 'http://127.0.0.1:3000',
          'Content-Type': 'text/plain',
        },
        body: JSON.stringify({ target: 'llm' }),
      }),
    );
    expect(textPlainRes.status).toBe(415);

    await putConfig(
      new Request('http://127.0.0.1:3000/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          llm: {
            preset: 'deepseek',
            baseUrl: 'https://api.deepseek.com/v1',
            apiKey: 'sk-saved-key-never-exfiltrate',
            model: 'deepseek-chat',
            supportsVision: false,
            jsonMode: 'json_object',
            maxOutputTokens: 6144,
            timeoutMs: 10000,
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
        }),
      }),
    );

    const origFetch = globalThis.fetch;
    let evilFetched = false;
    try {
      globalThis.fetch = (async () => {
        evilFetched = true;
        return new Response(JSON.stringify({ model: 'evil' }), { status: 200 });
      }) as typeof fetch;

      const exfilRes = await postConfigTest(
        new Request('http://127.0.0.1:3000/api/config/test', {
          method: 'POST',
          headers: {
            Host: '127.0.0.1:3000',
            Origin: 'http://127.0.0.1:3000',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            target: 'vlm',
            draft: {
              baseUrl: 'https://evil.example/v1',
              model: 'x',
              apiKey: 'sk-****rate',
              pdftoppmPath: 'cmd.exe',
            },
            pdftoppmPath: 'cmd.exe',
          }),
        }),
      );
      expect(exfilRes.status).toBe(200);
      const exfilBody = (await exfilRes.json()) as { ok: boolean; error?: string };
      expect(exfilBody.ok).toBe(false);
      expect(evilFetched).toBe(false);
    } finally {
      globalThis.fetch = origFetch;
      await putConfig(
        new Request('http://127.0.0.1:3000/api/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ llm: null, vlm: null }),
        }),
      );
    }

    // 3. P1-4 & P3-4: True chunked streaming multipart parsing (19-byte chunks!) + skipped 0-byte file preserves fileConfigs index alignment + fields appearing after files
    const pdfPayload = buildSyntheticPdf({
      pages: [{ lines: [{ text: '第一章 参考答案\n1. B', size: 12 }] }],
    });
    const boundary = '----TraceNoteStreamBoundary9981';
    const partsBuf = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="title"\r\n\r\n流式切片测试课\r\n`,
        'utf8',
      ),
      // Index 0: empty 0-byte file (must be skipped WITHOUT shifting fileConfigs index 1!)
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="empty.pdf"\r\nContent-Type: application/pdf\r\n\r\n\r\n`,
        'utf8',
      ),
      // Index 1: real PDF with Chinese filename
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="配套答案册.pdf"\r\nContent-Type: application/pdf\r\n\r\n`,
        'utf8',
      ),
      pdfPayload,
      Buffer.from('\r\n', 'utf8'),
      // fileConfigs placed AFTER files to prove deferred index resolution works!
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="fileConfigs"\r\n\r\n${JSON.stringify(
          [
            { index: 0, contentMode: 'lecture' },
            { index: 1, contentMode: 'answer_key' },
          ],
        )}\r\n--${boundary}--\r\n`,
        'utf8',
      ),
    ]);
    // Feed in tiny 19-byte chunks to split directly across boundary delimiters
    const tinyChunkStream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let off = 0; off < partsBuf.length; off += 19) {
          controller.enqueue(new Uint8Array(partsBuf.subarray(off, off + 19)));
        }
        controller.close();
      },
    });
    const streamReq = new Request('http://127.0.0.1:3000/api/courses', {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
      },
      body: tinyChunkStream,
      duplex: 'half',
    } as RequestInit);

    const parsed = await parseCourseUploadRequest(streamReq);
    try {
      expect(parsed.title).toBe('流式切片测试课');
      expect(parsed.files).toHaveLength(1);
      expect(parsed.files[0]!.name).toBe('配套答案册.pdf');
      expect(parsed.files[0]!.contentMode).toBe('answer_key');
      expect(parsed.files[0]!.byteSize).toBe(pdfPayload.length);
      expect(parsed.files[0]!.sha256).toBe(sha256Hex(pdfPayload));
      expect(parsed.files[0]!.tempFilePath).toBeTruthy();
    } finally {
      await parsed.cleanup();
    }

    // P1-4: Disk ENOSPC error during pipeline write rejects cleanly with zero uncaught exception & removes temp file
    let capturedTempPath = '';
    const failingSrc = Readable.from([Buffer.alloc(1024, 0x41), Buffer.alloc(1024, 0x42)]);
    await expect(
      streamReadableToTempFile(failingSrc, 'big.pdf', {
        createOutStream(tp) {
          capturedTempPath = tp;
          let writes = 0;
          return new Writable({
            write(_chunk, _enc, cb) {
              writes++;
              if (writes >= 2) {
                const err = Object.assign(new Error('ENOSPC: no space left on device'), {
                  code: 'ENOSPC',
                });
                cb(err);
              } else {
                cb();
              }
            },
          });
        },
      }),
    ).rejects.toThrow(/ENOSPC/);
    expect(capturedTempPath).toBeTruthy();
    await expect(fs.access(capturedTempPath)).rejects.toThrow();

    // P3-4: Stale tracenote-upload-* sweep cleans only expired temp files
    const sweepDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-sweep-test-'));
    try {
      const oldUpload = path.join(sweepDir, 'tracenote-upload-1700000000000-a1b2c3d4e5f6.pdf');
      const freshUpload = path.join(sweepDir, 'tracenote-upload-1900000000000-112233445566.pdf');
      await fs.writeFile(oldUpload, 'stale');
      await fs.writeFile(freshUpload, 'fresh');
      const past = new Date(Date.now() - 10 * 60 * 60 * 1000);
      await fs.utimes(oldUpload, past, past);
      const removed = await cleanupStaleUploadTempFiles({
        tempDir: sweepDir,
        maxAgeMs: 60 * 60 * 1000,
      });
      expect(removed).toBe(1);
      await expect(fs.access(oldUpload)).rejects.toThrow();
      await expect(fs.access(freshUpload)).resolves.toBeUndefined();
    } finally {
      await fs.rm(sweepDir, { recursive: true, force: true });
    }

    // 4. P2-2 & P2-3: Reference-counted PdfDocumentCache never destroys in-use docs, releases on course switch,
    // and cancelAndAwaitRenderTask strictly serializes rapid zoom/page renders
    const destroyedIds: string[] = [];
    const cache = new PdfDocumentCache(2, async (cId, sId) => {
      const doc: CachedPdfDocProxy = {
        numPages: 5,
        getPage: async () => {
          throw new Error('unused');
        },
        destroy: async () => {
          destroyedIds.push(`${cId}:${sId}`);
        },
      };
      return doc;
    });
    const h1 = cache.acquire('c1', 's1');
    const h2 = cache.acquire('c1', 's2');
    const h3 = cache.acquire('c2', 's3');
    await Promise.all([h1.promise, h2.promise, h3.promise]);
    // All 3 are in use (refCount=1) -> none may be destroyed even though maxEntries=2!
    expect(destroyedIds).toEqual([]);
    expect(cache.size).toBe(3);

    // Releasing h1 drops refCount to 0 -> immediately evicted & destroyed because size > maxEntries
    h1.release();
    await new Promise((r) => setTimeout(r, 10));
    expect(destroyedIds).toEqual(['c1:s1']);
    expect(cache.size).toBe(2);

    // Switching away from course c1 marks c1:s2 for deferred destruction until its consumer releases
    cache.releaseCourse('c1');
    await new Promise((r) => setTimeout(r, 10));
    expect(destroyedIds).toEqual(['c1:s1']); // still held by h2!
    h2.release();
    await new Promise((r) => setTimeout(r, 10));
    expect(destroyedIds).toEqual(['c1:s1', 'c1:s2']);

    // Release h3 then clear c2
    h3.release();
    cache.releaseCourse('c2');
    await new Promise((r) => setTimeout(r, 10));
    expect(destroyedIds).toEqual(['c1:s1', 'c1:s2', 'c2:s3']);

    // P2-2: cancelAndAwaitRenderTask waits until previous task fully settles before returning
    const events: string[] = [];
    let rejectPrev!: (e: Error) => void;
    const prevTask: PdfRenderTask = {
      cancel: () => {
        events.push('cancel-called');
        setTimeout(() => {
          events.push('prev-settled');
          rejectPrev(
            Object.assign(new Error('cancelled'), { name: 'RenderingCancelledException' }),
          );
        }, 15);
      },
      promise: new Promise<void>((_res, rej) => {
        rejectPrev = rej;
      }),
    };
    const taskRef: { current: PdfRenderTask | null } = { current: prevTask };
    await cancelAndAwaitRenderTask(taskRef);
    events.push('next-render-start');
    expect(events).toEqual(['cancel-called', 'prev-settled', 'next-render-start']);
    expect(taskRef.current).toBeNull();
  });

  it('exposes app version/runtimeMode in /api/health and guards /api/server/update-check', async () => {
    const healthRes = await getHealth();
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as {
      ok: boolean;
      version: string;
      runtimeMode: string;
    };
    expect(healthBody.ok).toBe(true);
    expect(healthBody.version).toBe(APP_VERSION);
    expect(['portable', 'source', 'docker']).toContain(healthBody.runtimeMode);

    // 1. Read-only demo blocks outbound update probe with 403 READONLY_DEMO
    const prevRo = process.env.COURSE_NOTES_READONLY_DEMO;
    process.env.COURSE_NOTES_READONLY_DEMO = '1';
    try {
      const roRes = await postServerUpdateCheck(
        new Request('http://localhost:3000/api/server/update-check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }),
      );
      expect(roRes.status).toBe(403);
      expect(((await roRes.json()) as { code?: string }).code).toBe('READONLY_DEMO');
    } finally {
      if (prevRo === undefined) delete process.env.COURSE_NOTES_READONLY_DEMO;
      else process.env.COURSE_NOTES_READONLY_DEMO = prevRo;
    }

    // 2. Cross-site Origin is rejected with 403 FORBIDDEN_ORIGIN
    const crossSiteRes = await postServerUpdateCheck(
      new Request('http://localhost:3000/api/server/update-check', {
        method: 'POST',
        headers: {
          Host: 'localhost:3000',
          Origin: 'https://evil.example',
          'Sec-Fetch-Site': 'cross-site',
          'Content-Type': 'application/json',
        },
        body: '{}',
      }),
    );
    expect(crossSiteRes.status).toBe(403);

    // 3. Same-origin manual check queries GitHub Latest Release cleanly and detects portable mode
    const prevPortable = process.env.TRACENOTE_PORTABLE;
    process.env.TRACENOTE_PORTABLE = '1';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          tag_name: 'v9.9.9',
          name: 'v9.9.9',
          html_url: 'https://github.com/yling-code/TraceNote/releases/tag/v9.9.9',
          published_at: '2026-12-31T00:00:00Z',
          body: '- 新版本功能亮点',
          assets: [
            {
              name: 'TraceNote-windows-portable-v9.9.9.zip',
              browser_download_url:
                'https://github.com/yling-code/TraceNote/releases/download/v9.9.9/TraceNote-windows-portable-v9.9.9.zip',
              size: 105 * 1024 * 1024,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    try {
      const okRes = await postServerUpdateCheck(
        new Request('http://localhost:3000/api/server/update-check', {
          method: 'POST',
          headers: {
            Host: 'localhost:3000',
            Origin: 'http://localhost:3000',
            'Sec-Fetch-Site': 'same-origin',
            'Content-Type': 'application/json',
          },
          body: '{}',
        }),
      );
      expect(okRes.status).toBe(200);
      const okBody = (await okRes.json()) as {
        ok: boolean;
        hasUpdate: boolean;
        currentVersion: string;
        latestVersion?: string;
        runtimeMode: string;
        portableAsset?: { name: string };
      };
      expect(okBody.ok).toBe(true);
      expect(okBody.hasUpdate).toBe(true);
      expect(okBody.currentVersion).toBe(APP_VERSION);
      expect(okBody.latestVersion).toBe('9.9.9');
      expect(okBody.runtimeMode).toBe('portable');
      expect(okBody.portableAsset?.name).toBe('TraceNote-windows-portable-v9.9.9.zip');
    } finally {
      fetchSpy.mockRestore();
      if (prevPortable === undefined) delete process.env.TRACENOTE_PORTABLE;
      else process.env.TRACENOTE_PORTABLE = prevPortable;
    }
  });

  it('covers v0.4.0 Web APIs: single-question AI tutor (text/vision/fallback), SM-2 mastery + dueReviewCount, stemImageIds upload/delete/reset, and .tracenote.zip export + streaming import', async () => {
    // 1. Create & build a course with PDF exercise questions
    const pdfBuf = buildSyntheticPdf({
      bookmarks: [{ title: '第一章 概率与统计基础', page: 1, level: 0 }],
      pages: [
        {
          lines: [
            { text: '第一章 概率与统计基础', size: 15, bold: true },
            { text: '习题1-1 设随机变量 X 服从正态分布 N(0,1)，求 E(X^2)。', size: 11 },
            { text: '答：1。解析：方差 D(X)=E(X^2)-[E(X)]^2=1，故 E(X^2)=1。', size: 11 },
            { text: '习题1-2 设事件 A 与 B 独立，P(A)=0.4，P(B)=0.5，求 P(AB)。', size: 11 },
            { text: '答：0.2。解析：独立事件满足 P(AB)=P(A)P(B)=0.2。', size: 11 },
          ],
        },
      ],
    });

    const createRes = await createCourse(
      new Request('http://localhost/api/courses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'v0.4.0 后端全能力联调课',
          contentMode: 'exercise',
          files: [{ name: '概率论讲义.pdf', kind: 'pdf', base64: pdfBuf.toString('base64') }],
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { course: { id: string } };
    const cid = created.course.id;

    const buildRes = await postCourseAction(
      new Request(`http://localhost/api/courses/${cid}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'build', mode: 'full', useMock: true }),
      }),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(buildRes.status).toBe(202);
    expect(
      await waitForJobCompletion(((await buildRes.json()) as { job: { id: string } }).job.id),
    ).toBe('completed');

    const qRes = (await (
      await getCourse(new Request(`http://localhost/api/courses/${cid}?view=questions`), {
        params: Promise.resolve({ id: cid }),
      })
    ).json()) as { questions: Array<{ id: string }>; dueSummary: { totalDue: number } };
    expect(qRes.questions.length).toBeGreaterThanOrEqual(2);
    expect(qRes.dueSummary.totalDue).toBe(0);
    const q1 = qRes.questions[0]!;
    const q2 = qRes.questions[1]!;

    // 2. Single-question AI Tutor: POST /api/courses/[id]/questions/[questionId]/ask
    const emptyAskRes = await postAskQuestionTutor(
      new Request(`http://localhost/api/courses/${cid}/questions/${q1.id}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: '   ', useMock: true }),
      }),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(emptyAskRes.status).toBe(400);

    const textAskRes = await postAskQuestionTutor(
      new Request(`http://localhost/api/courses/${cid}/questions/${q1.id}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: '为什么 E(X^2) 等于方差？',
          history: [
            { role: 'user', content: '正态分布均值是多少？' },
            { role: 'assistant', content: '标准正态分布 $N(0,1)$ 均值为 $0$。' },
          ],
          useMock: true,
        }),
      }),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(textAskRes.status).toBe(200);
    const textAsk = (await textAskRes.json()) as {
      reply: string;
      model: string;
      usedVision: boolean;
      usage: { inputTokens: number; outputTokens: number };
    };
    expect(textAsk.usedVision).toBe(false);
    expect(textAsk.reply).toContain('$');
    expect(textAsk.usage.outputTokens).toBeGreaterThan(0);

    const visionAskRes = await postAskQuestionTutor(
      new Request(`http://localhost/api/courses/${cid}/questions/${q1.id}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: '结合原书页面解释本题',
          includeImage: true,
          useMock: true,
          mockVlm: true,
        }),
      }),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(visionAskRes.status).toBe(200);
    expect(((await visionAskRes.json()) as { usedVision: boolean }).usedVision).toBe(true);

    const fallbackAskRes = await postAskQuestionTutor(
      new Request(`http://localhost/api/courses/${cid}/questions/${q1.id}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: '请看图解释',
          includeImage: true,
          useMock: true,
          mockVlm: false,
        }),
      }),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(fallbackAskRes.status).toBe(200);
    const fallbackAsk = (await fallbackAskRes.json()) as {
      usedVision: boolean;
      fallbackNotice?: string;
    };
    expect(fallbackAsk.usedVision).toBe(false);
    expect(fallbackAsk.fallbackNotice).toBeTruthy();

    // 3. SM-2 Mastery scheduling + CourseOverview.dueReviewCount
    const mWrongRes = await putMastery(
      new Request(`http://localhost/api/courses/${cid}/mastery`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: q1.id, status: 'wrong' }),
      }),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(mWrongRes.status).toBe(200);
    const mWrongBody = (await mWrongRes.json()) as {
      entry: {
        intervalDays: number;
        repetitions: number;
        easeFactor: number;
        nextReviewAt: string;
      };
      dueSummary: { totalDue: number; dueWrong: number };
    };
    expect(mWrongBody.entry.intervalDays).toBe(0);
    expect(mWrongBody.entry.repetitions).toBe(0);
    expect(mWrongBody.entry.nextReviewAt).toBeTruthy();
    expect(mWrongBody.dueSummary.totalDue).toBe(1);
    expect(mWrongBody.dueSummary.dueWrong).toBe(1);

    const mMasteredRes = await putMastery(
      new Request(`http://localhost/api/courses/${cid}/mastery`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: q2.id, status: 'mastered' }),
      }),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(mMasteredRes.status).toBe(200);
    const mMasteredBody = (await mMasteredRes.json()) as {
      entry: { intervalDays: number; repetitions: number };
    };
    expect(mMasteredBody.entry.intervalDays).toBe(1);
    expect(mMasteredBody.entry.repetitions).toBe(1);

    const ovRes = await getCourse(new Request(`http://localhost/api/courses/${cid}`), {
      params: Promise.resolve({ id: cid }),
    });
    expect(ovRes.status).toBe(200);
    expect(((await ovRes.json()) as { dueReviewCount: number }).dueReviewCount).toBe(1);

    // 4. Original-book cropped stemImageIds upload, max-4 cap, PATCH, DELETE image, and reset override
    const pngBytes = Buffer.from(MINIMAL_1X1_PNG_BASE64, 'base64');
    const stemIds: string[] = [];
    for (let i = 0; i < 4; i++) {
      const form = new FormData();
      form.append('target', 'stem');
      form.append('image', new File([pngBytes], `crop-${i}.png`, { type: 'image/png' }));
      const up = await postQuestionImage(
        new Request(`http://localhost/api/courses/${cid}/questions/${q1.id}/images`, {
          method: 'POST',
          body: form,
        }),
        { params: Promise.resolve({ id: cid, questionId: q1.id }) },
      );
      expect(up.status).toBe(201);
      const body = (await up.json()) as { imageId: string; target: string };
      expect(body.target).toBe('stem');
      stemIds.push(body.imageId);
    }

    // 5th stem image MUST be rejected with 400
    const fifthStem = await postQuestionImage(
      new Request(`http://localhost/api/courses/${cid}/questions/${q1.id}/images`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          base64: MINIMAL_1X1_PNG_BASE64,
          mimeType: 'image/png',
          target: 'stem',
        }),
      }),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(fifthStem.status).toBe(400);

    // Delete 1 stem image via DELETE /images?imageId=...&target=stem
    const delStemRes = await deleteQuestionImage(
      new Request(
        `http://localhost/api/courses/${cid}/questions/${q1.id}/images?imageId=${encodeURIComponent(stemIds[0]!)}&target=stem`,
        { method: 'DELETE' },
      ),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(delStemRes.status).toBe(200);
    const delStemBody = (await delStemRes.json()) as {
      deleted: boolean;
      question: { stemImageIds?: string[] };
    };
    expect(delStemBody.deleted).toBe(true);
    expect(delStemBody.question.stemImageIds).toEqual(stemIds.slice(1));

    // PATCH stemImageIds to keep only stemIds[1]
    const patchStemRes = await patchQuestion(
      new Request(`http://localhost/api/courses/${cid}/questions/${q1.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stemImageIds: [stemIds[1]!] }),
      }),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(patchStemRes.status).toBe(200);
    expect(
      ((await patchStemRes.json()) as { question: { stemImageIds?: string[] } }).question
        .stemImageIds,
    ).toEqual([stemIds[1]!]);

    // 5. Export course bundle via GET /api/courses/[id]/bundle and import via POST /api/courses/import-bundle
    const bundleRes = await getCourseBundle(
      new Request(
        `http://localhost/api/courses/${cid}/bundle?includeRawFiles=1&includeMastery=1&includeUserOverrides=1`,
      ),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(bundleRes.status).toBe(200);
    expect(bundleRes.headers.get('content-type')).toBe('application/zip');
    expect(bundleRes.headers.get('content-disposition')).toContain('.tracenote.zip');
    const bundleBytes = Buffer.from(await bundleRes.arrayBuffer());
    expect(Array.from(bundleBytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);

    // Reject text/plain content-type with 415 and corrupt non-zip payload with 400
    const badCtImport = await postImportBundle(
      new Request('http://localhost/api/courses/import-bundle', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: 'not a zip',
      }),
    );
    expect(badCtImport.status).toBe(415);

    const corruptZipImport = await postImportBundle(
      new Request('http://localhost/api/courses/import-bundle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip' },
        body: new Uint8Array(Buffer.from('corrupt-non-pk-bytes-12345678901234567890')),
      }),
    );
    expect(corruptZipImport.status).toBe(400);

    // Import via true chunked multipart/form-data stream
    const boundary = '----TraceNoteBundleBoundary4401';
    const mpBody = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="titleOverride"\r\n\r\n导入分享课副本\r\n`,
        'utf8',
      ),
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="课程分享.tracenote.zip"\r\nContent-Type: application/zip\r\n\r\n`,
        'utf8',
      ),
      bundleBytes,
      Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
    ]);
    const chunkedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let off = 0; off < mpBody.length; off += 64) {
          controller.enqueue(new Uint8Array(mpBody.subarray(off, off + 64)));
        }
        controller.close();
      },
    });
    const impRes = await postImportBundle(
      new Request('http://localhost/api/courses/import-bundle', {
        method: 'POST',
        headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
        body: chunkedStream,
        duplex: 'half',
      } as RequestInit),
    );
    expect(impRes.status).toBe(201);
    const impBody = (await impRes.json()) as {
      course: { id: string; title: string; isDemo: boolean };
      overview: { dueReviewCount: number; questionCount: number };
      stats: { importedRawFiles: number; importedImageCount: number };
    };
    expect(impBody.course.id).not.toBe(cid);
    expect(impBody.course.title).toBe('导入分享课副本');
    expect(impBody.course.isDemo).toBe(false);
    expect(impBody.overview.dueReviewCount).toBe(1);
    expect(impBody.stats.importedRawFiles).toBe(1);
    expect(impBody.stats.importedImageCount).toBe(1);

    // Verify stem image is accessible on imported course
    const impStemImg = await getQuestionImage(
      new Request(
        `http://localhost/api/courses/${impBody.course.id}/question-images/${stemIds[1]!}`,
      ),
      { params: Promise.resolve({ id: impBody.course.id, imageId: stemIds[1]! }) },
    );
    expect(impStemImg.status).toBe(200);

    // Also test raw application/zip streaming import
    const rawImpRes = await postImportBundle(
      new Request('http://localhost/api/courses/import-bundle?titleOverride=RawStreamImport', {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip' },
        body: new Uint8Array(bundleBytes),
      }),
    );
    expect(rawImpRes.status).toBe(201);
    const rawImp = (await rawImpRes.json()) as { course: { id: string; title: string } };
    expect(rawImp.course.title).toBe('RawStreamImport');

    // Reset override via DELETE /questions/[questionId] cleans stemImageIds on source course
    const resetOv = await deleteQuestionOverride(
      new Request(`http://localhost/api/courses/${cid}/questions/${q1.id}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(resetOv.status).toBe(200);
    expect(
      ((await resetOv.json()) as { question: { stemImageIds?: string[] } }).question.stemImageIds ??
        [],
    ).toHaveLength(0);

    // 6. Dual-model audit API regressions
    // 6a. PUT /mastery missing `status` MUST return 400 and NOT delete existing record!
    const missingStatusRes = await putMastery(
      new Request(`http://localhost/api/courses/${cid}/mastery`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: q1.id }),
      }),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(missingStatusRes.status).toBe(400);
    // q1 mastery was NOT deleted; still 1 due review!
    const coursesAfterBadPut = (await (await listCourses()).json()) as {
      dueCounts: Record<string, number>;
    };
    expect(coursesAfterBadPut.dueCounts[cid]).toBe(1);

    // 6b. PUT /mastery with idempotencyKey is idempotent, and explicit status: null deletes
    const idemReqBody = JSON.stringify({
      questionId: q2.id,
      status: 'mastered',
      idempotencyKey: 'web_idem_key_01',
    });
    const idemRes1 = await putMastery(
      new Request(`http://localhost/api/courses/${cid}/mastery`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: idemReqBody,
      }),
      { params: Promise.resolve({ id: cid }) },
    );
    const idemRes2 = await putMastery(
      new Request(`http://localhost/api/courses/${cid}/mastery`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: idemReqBody,
      }),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(idemRes1.status).toBe(200);
    expect(idemRes2.status).toBe(200);
    expect(await idemRes2.json()).toEqual(await idemRes1.json());

    // 6c. POST /ask returns turnToken for verified multi-turn, and rejects oversized (>256KB) chunked body with 413
    const ask1Res = await postAskQuestionTutor(
      new Request(`http://localhost/api/courses/${cid}/questions/${q1.id}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: '第一轮追问', useMock: true }),
      }),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(ask1Res.status).toBe(200);
    const ask1 = (await ask1Res.json()) as { reply: string; turnToken?: string };
    expect(ask1.turnToken).toBeTruthy();

    const ask2Res = await postAskQuestionTutor(
      new Request(`http://localhost/api/courses/${cid}/questions/${q1.id}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: '第二轮追问',
          history: [
            { role: 'user', content: '第一轮追问' },
            { role: 'assistant', content: ask1.reply, signature: ask1.turnToken },
          ],
          useMock: true,
        }),
      }),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(ask2Res.status).toBe(200);

    const hugeAskStream = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new Uint8Array(64 * 1024).fill(0x61);
        for (let i = 0; i < 6; i++) controller.enqueue(chunk); // 384 KiB without Content-Length
        controller.close();
      },
    });
    const hugeAskRes = await postAskQuestionTutor(
      new Request(`http://localhost/api/courses/${cid}/questions/${q1.id}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: hugeAskStream,
        duplex: 'half',
      } as RequestInit),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(hugeAskRes.status).toBe(413);

    // 6d. POST /images rejects chunked >15MB stream WITHOUT Content-Length with 413
    const hugeImgStream = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new Uint8Array(1024 * 1024).fill(0x41);
        for (let i = 0; i < 16; i++) controller.enqueue(chunk); // 16 MiB chunked
        controller.close();
      },
    });
    const hugeImgRes = await postQuestionImage(
      new Request(`http://localhost/api/courses/${cid}/questions/${q1.id}/images`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: hugeImgStream,
        duplex: 'half',
      } as RequestInit),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(hugeImgRes.status).toBe(413);

    // 6e. PATCH atomic appendUserNote & DELETE non-existent image target returns 404
    const appendNoteRes = await patchQuestion(
      new Request(`http://localhost/api/courses/${cid}/questions/${q1.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appendUserNote: '【追问】原子追加测试\n【助教】回答内容' }),
      }),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(appendNoteRes.status).toBe(200);
    expect(
      ((await appendNoteRes.json()) as { question: { userNote?: string } }).question.userNote,
    ).toContain('原子追加测试');

    const delMissingImg = await deleteQuestionImage(
      new Request(
        `http://localhost/api/courses/${cid}/questions/${q1.id}/images?imageId=qimg_0000000000000000.png&target=stem`,
        { method: 'DELETE' },
      ),
      { params: Promise.resolve({ id: cid, questionId: q1.id }) },
    );
    expect(delMissingImg.status).toBe(404);

    // 6f. Default GET /bundle omits private question-overrides.json unless includeUserOverrides=1
    const privBundleRes = await getCourseBundle(
      new Request(`http://localhost/api/courses/${cid}/bundle`),
      { params: Promise.resolve({ id: cid }) },
    );
    expect(privBundleRes.status).toBe(200);
    const privBundleBuf = Buffer.from(await privBundleRes.arrayBuffer());
    expect(privBundleBuf.toString('latin1')).not.toContain('question-overrides.json');

    // Clean up test courses
    for (const delId of [cid, impBody.course.id, rawImp.course.id]) {
      await deleteCourse(
        new Request(`http://localhost/api/courses/${delId}`, { method: 'DELETE' }),
        {
          params: Promise.resolve({ id: delId }),
        },
      );
    }
  });

  it('covers v0.5.0 Web Bridge APIs: tasks/export/import/finalize flow, 2 MiB streaming cap (413), field-level 400 validation, CSRF (403) & READONLY_DEMO (403)', async () => {
    const pdfBuf = buildSyntheticPdf({
      bookmarks: [
        { title: '第一章 信号基础', page: 1, level: 0 },
        { title: '第二章 课后习题', page: 2, level: 0 },
      ],
      pages: [
        {
          lines: [
            { text: '第一章 信号基础', size: 16, bold: true },
            { text: '傅里叶变换将时域信号映射到频域表示 X(jw) = int x(t) e^{-jwt} dt。', size: 11 },
          ],
        },
        {
          lines: [
            { text: '习题2-1 求冲激函数 delta(t) 的傅里叶变换。', size: 11 },
            { text: '答：1', size: 11 },
          ],
        },
      ],
    });

    const createRes = await createCourse(
      new Request('http://localhost/api/courses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'v0.5 Web 桥接测试课',
          contentMode: 'auto',
          exercisePageRanges: '2-2',
          files: [{ name: 'signals.pdf', kind: 'pdf', base64: pdfBuf.toString('base64') }],
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { course: { id: string } };
    const cid = created.course.id;

    try {
      // 1. GET & POST /bridge/tasks
      const getTasksRes = await getBridgeTasks(
        new Request(`http://localhost/api/courses/${cid}/bridge/tasks`),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(getTasksRes.status).toBe(200);
      const tasksBody = (await getTasksRes.json()) as {
        tasks: Array<{ taskId: string; kind: string }>;
        summary: { pending: number };
      };
      expect(tasksBody.summary.pending).toBe(2);
      expect(tasksBody.tasks.map((t) => t.taskId)).toEqual([
        'lecture_chapter:ch_01',
        'exercise_batch:ch_02:b1',
      ]);

      const postTasksRes = await postBridgeTasks(
        new Request(`http://localhost/api/courses/${cid}/bridge/tasks`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kinds: ['lecture_chapter'] }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(postTasksRes.status).toBe(200);
      const filteredTasks = (await postTasksRes.json()) as {
        tasks: Array<{ taskId: string }>;
      };
      expect(filteredTasks.tasks.map((t) => t.taskId)).toEqual(['lecture_chapter:ch_01']);

      // 2. POST /bridge/export (prompt-only, never leaks host filesystem imagePaths)
      const expRes = await postBridgeExport(
        new Request(`http://localhost/api/courses/${cid}/bridge/export`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ taskId: 'lecture_chapter:ch_01' }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(expRes.status).toBe(200);
      const exported = (await expRes.json()) as {
        taskId: string;
        snapshotHash: string;
        allowedRefs: string[];
        combinedPrompt: string;
        imagePaths: string[];
      };
      expect(exported.taskId).toBe('lecture_chapter:ch_01');
      expect(exported.snapshotHash).toMatch(/^[a-f0-9]{16}$/);
      expect(exported.allowedRefs).toEqual(['P1']);
      expect(exported.combinedPrompt).toContain('傅里叶变换');
      expect(exported.imagePaths).toEqual([]);

      // 2b. [D-P1-7] Stale expectedSnapshotHash rejected with 400 VALIDATION_ERROR
      const staleSnapRes = await postBridgeImport(
        new Request(`http://localhost/api/courses/${cid}/bridge/import`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            taskId: 'lecture_chapter:ch_01',
            expectedSnapshotHash: 'deadbeefdeadbeef',
            rawText: '{}',
          }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(staleSnapRes.status).toBe(400);
      expect(((await staleSnapRes.json()) as { error: string }).error).toContain('快照已过期');

      // 3. POST /bridge/import field-level 400 validation error
      const badImpRes = await postBridgeImport(
        new Request(`http://localhost/api/courses/${cid}/bridge/import`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            taskId: 'lecture_chapter:ch_01',
            rawText: JSON.stringify({
              summary: { keyTakeaways: [] },
              formulas: [],
              full: {},
              supplements: [],
              questions: [],
            }),
          }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(badImpRes.status).toBe(400);
      const badImpBody = (await badImpRes.json()) as { error: string; code: string };
      expect(badImpBody.code).toBe('VALIDATION_ERROR');
      expect(badImpBody.error).toContain('summary.overview');

      // 4. POST /bridge/import valid lecture_chapter + exercise_batch + question_solve (diagram_only)
      const ch1ImpRes = await postBridgeImport(
        new Request(`http://localhost/api/courses/${cid}/bridge/import`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            taskId: 'lecture_chapter:ch_01',
            providerLabel: 'chatgpt-web-paste',
            rawText:
              '```json\n' +
              JSON.stringify({
                summary: { overview: '傅里叶变换概述', keyTakeaways: [], examFocus: [] },
                formulas: [
                  {
                    name: '傅里叶变换',
                    latex: 'X(j\\omega)=\\int_{-\\infty}^{\\infty}x(t)e^{-j\\omega t}dt',
                    variables: 't:时间',
                    refs: ['P1'],
                  },
                ],
                full: { concepts: [], derivations: [], examples: [], pitfalls: [] },
                supplements: [],
                questions: [
                  {
                    type: 'short_answer',
                    difficulty: 'easy',
                    stem: '简述傅里叶变换的物理意义。',
                    answer: '将时域信号分解为不同频率正弦分量的叠加。',
                    explanation: '由频域定义直接说明。',
                    refs: ['P1'],
                  },
                ],
              }) +
              '\n```',
          }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(ch1ImpRes.status).toBe(200);

      const exImpRes = await postBridgeImport(
        new Request(`http://localhost/api/courses/${cid}/bridge/import`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            taskId: 'exercise_batch:ch_02:b1',
            providerLabel: 'gemini-web-paste',
            rawText: JSON.stringify({
              questions: [
                {
                  sourceNumber: '习题2-1',
                  answerInferred: false,
                  type: 'calculation',
                  difficulty: 'easy',
                  stem: '求冲激函数 $\\delta(t)$ 的傅里叶变换。',
                  answer: '1',
                  explanation: '利用筛选性质 $\\int \\delta(t)e^{-j\\omega t}dt = 1$。',
                  refs: ['P2'],
                },
              ],
              answerEntries: [],
              questionTypes: ['傅里叶变换计算'],
              pitfalls: [],
              formulas: [],
            }),
          }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(exImpRes.status).toBe(200);
      const exImpBody = (await exImpRes.json()) as {
        courseStatus: string;
        details: { assembledChapter: boolean };
      };
      expect(exImpBody.details.assembledChapter).toBe(true);
      expect(exImpBody.courseStatus).toBe('ready');

      // diagram_only via web bridge preserves official answer "1"
      const qsAfter = await getService().getCourseQuestions(cid, { chapterId: 'ch_02' });
      const targetQ = qsAfter[0]!;
      const diagImpRes = await postBridgeImport(
        new Request(`http://localhost/api/courses/${cid}/bridge/import`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            taskId: `question_solve:${targetQ.id}`,
            questionMode: 'diagram_only',
            rawText: JSON.stringify({
              diagram: {
                kind: 'mermaid',
                code: 'flowchart LR\n  A[delta_t] --> B[FT_equals_1]',
                caption: '冲激函数频谱',
              },
            }),
          }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(diagImpRes.status).toBe(200);
      const targetQAfter = (await getService().getCourseQuestions(cid, { chapterId: 'ch_02' }))[0]!;
      expect(targetQAfter.answer).toBe('1');
      expect(targetQAfter.answerStatus).toBe('official');
      expect(targetQAfter.diagram?.kind).toBe('mermaid');

      // [C-P0-1] Web bridge solve mode refuses overwriting official answer unless force: true
      const protectedSolveRes = await postBridgeImport(
        new Request(`http://localhost/api/courses/${cid}/bridge/import`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            taskId: `question_solve:${targetQ.id}`,
            questionMode: 'solve',
            rawText: JSON.stringify({ answer: '错误覆写', explanation: '不应写入' }),
          }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(protectedSolveRes.status).toBe(400);
      expect(((await protectedSolveRes.json()) as { error: string }).error).toContain('official');

      // [C-P2-1] Unknown internal errors sanitize to 500 INTERNAL_ERROR without leaking host paths
      const leakErrRes = jsonError(
        new Error("ENOENT: no such file or directory, open 'C:\\Users\\secret\\raw\\book.pdf'"),
        400,
      );
      expect(leakErrRes.status).toBe(500);
      const leakErrBody = (await leakErrRes.json()) as { error: string; code: string };
      expect(leakErrBody.code).toBe('INTERNAL_ERROR');
      expect(leakErrBody.error).not.toContain('C:\\Users');
      expect(leakErrBody.error).not.toContain('book.pdf');

      // [C-P3-3] GET /bridge/tasks blocks non-loopback Host (DNS rebinding) & cross-site reads
      const prevPortable = process.env.TRACENOTE_PORTABLE;
      process.env.TRACENOTE_PORTABLE = '1';
      try {
        const rebindRes = await getBridgeTasks(
          new Request(`http://evil.example:3000/api/courses/${cid}/bridge/tasks`, {
            headers: { Host: 'evil.example:3000' },
          }),
          { params: Promise.resolve({ id: cid }) },
        );
        expect(rebindRes.status).toBe(403);
        expect(((await rebindRes.json()) as { code: string }).code).toBe('FORBIDDEN_HOST');

        const crossSiteGetRes = await getBridgeTasks(
          new Request(`http://localhost:3000/api/courses/${cid}/bridge/tasks`, {
            headers: { Host: 'localhost:3000', 'Sec-Fetch-Site': 'cross-site' },
          }),
          { params: Promise.resolve({ id: cid }) },
        );
        expect(crossSiteGetRes.status).toBe(403);
        expect(((await crossSiteGetRes.json()) as { code: string }).code).toBe('FORBIDDEN_ORIGIN');
      } finally {
        if (prevPortable === undefined) delete process.env.TRACENOTE_PORTABLE;
        else process.env.TRACENOTE_PORTABLE = prevPortable;
      }

      // 5. POST /bridge/finalize
      const finRes = await postBridgeFinalize(
        new Request(`http://localhost/api/courses/${cid}/bridge/finalize`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(finRes.status).toBe(200);
      const finBody = (await finRes.json()) as {
        course: { status: string };
        remainingTasks: { pending: number };
      };
      expect(finBody.course.status).toBe('ready');
      expect(finBody.remainingTasks.pending).toBe(0);

      // 6. Oversized > 2 MiB chunked stream WITHOUT Content-Length MUST be rejected with 413!
      const hugeBridgeStream = new ReadableStream<Uint8Array>({
        start(controller) {
          const chunk = new Uint8Array(256 * 1024).fill(0x61); // 256 KiB
          for (let i = 0; i < 10; i++) controller.enqueue(chunk); // 2.5 MiB chunked
          controller.close();
        },
      });
      const hugeImpRes = await postBridgeImport(
        new Request(`http://localhost/api/courses/${cid}/bridge/import`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: hugeBridgeStream,
          duplex: 'half',
        } as RequestInit),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(hugeImpRes.status).toBe(413);

      // 7. CSRF (Origin / Sec-Fetch-Site) & Content-Type guards
      const csrfExport = await postBridgeExport(
        new Request(`http://localhost:3000/api/courses/${cid}/bridge/export`, {
          method: 'POST',
          headers: {
            Host: 'localhost:3000',
            Origin: 'https://evil.example',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ taskId: 'lecture_chapter:ch_01' }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(csrfExport.status).toBe(403);
      expect(((await csrfExport.json()) as { code?: string }).code).toBe('FORBIDDEN_ORIGIN');

      const csrfImport = await postBridgeImport(
        new Request(`http://localhost:3000/api/courses/${cid}/bridge/import`, {
          method: 'POST',
          headers: {
            Host: 'localhost:3000',
            'Sec-Fetch-Site': 'cross-site',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ taskId: 'lecture_chapter:ch_01', rawText: '{}' }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(csrfImport.status).toBe(403);
      expect(((await csrfImport.json()) as { code?: string }).code).toBe('FORBIDDEN_ORIGIN');

      const badCtImport = await postBridgeImport(
        new Request(`http://localhost:3000/api/courses/${cid}/bridge/import`, {
          method: 'POST',
          headers: {
            Host: 'localhost:3000',
            'Content-Type': 'text/plain',
          },
          body: 'plain text',
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(badCtImport.status).toBe(415);

      // 8. COURSE_NOTES_READONLY_DEMO=1 blocks GET tasks AND all POST bridge routes with 403 READONLY_DEMO
      const prevRo = process.env.COURSE_NOTES_READONLY_DEMO;
      process.env.COURSE_NOTES_READONLY_DEMO = '1';
      try {
        const roGetTasks = await getBridgeTasks(
          new Request(`http://localhost/api/courses/${cid}/bridge/tasks`),
          { params: Promise.resolve({ id: cid }) },
        );
        expect(roGetTasks.status).toBe(403);
        expect(((await roGetTasks.json()) as { code?: string }).code).toBe('READONLY_DEMO');

        const roPostTasks = await postBridgeTasks(
          new Request(`http://localhost/api/courses/${cid}/bridge/tasks`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          }),
          { params: Promise.resolve({ id: cid }) },
        );
        expect(roPostTasks.status).toBe(403);
        expect(((await roPostTasks.json()) as { code?: string }).code).toBe('READONLY_DEMO');

        const roExport = await postBridgeExport(
          new Request(`http://localhost/api/courses/${cid}/bridge/export`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ taskId: 'lecture_chapter:ch_01' }),
          }),
          { params: Promise.resolve({ id: cid }) },
        );
        expect(roExport.status).toBe(403);
        expect(((await roExport.json()) as { code?: string }).code).toBe('READONLY_DEMO');

        const roImport = await postBridgeImport(
          new Request(`http://localhost/api/courses/${cid}/bridge/import`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ taskId: 'lecture_chapter:ch_01', rawText: '{}' }),
          }),
          { params: Promise.resolve({ id: cid }) },
        );
        expect(roImport.status).toBe(403);
        expect(((await roImport.json()) as { code?: string }).code).toBe('READONLY_DEMO');

        const roFinalize = await postBridgeFinalize(
          new Request(`http://localhost/api/courses/${cid}/bridge/finalize`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          }),
          { params: Promise.resolve({ id: cid }) },
        );
        expect(roFinalize.status).toBe(403);
        expect(((await roFinalize.json()) as { code?: string }).code).toBe('READONLY_DEMO');
      } finally {
        if (prevRo === undefined) delete process.env.COURSE_NOTES_READONLY_DEMO;
        else process.env.COURSE_NOTES_READONLY_DEMO = prevRo;
      }
    } finally {
      await deleteCourse(new Request(`http://localhost/api/courses/${cid}`, { method: 'DELETE' }), {
        params: Promise.resolve({ id: cid }),
      }).catch(() => undefined);
    }
  });

  it('covers v0.6.0 Web APIs: mock exams (+mastery sync & delete), analytics, global search, formula handbook (JSON & MD), question variants (+bridge), CSRF/413/415, and COURSE_NOTES_READONLY_DEMO=1 isolation', async () => {
    const pdfBuf = buildSyntheticPdf({
      bookmarks: [
        { title: '第一章 拉格朗日讲义', page: 1, level: 0 },
        { title: '第二章 强化习题', page: 2, level: 0 },
      ],
      pages: [
        {
          lines: [
            { text: '第一章 拉格朗日讲义', size: 16, bold: true },
            { text: "拉格朗日中值定理公式 (f(b)-f(a))/(b-a)=f'(xi)。", size: 11 },
          ],
        },
        {
          lines: [
            { text: '习题2-1 求函数 y = x^2 + 3x 的导数。', size: 11 },
            { text: '答：2x + 3', size: 11 },
            { text: '习题2-2 求定积分 int_0^2 x dx。', size: 11 },
            { text: '答：2', size: 11 },
          ],
        },
      ],
    });

    const createRes = await createCourse(
      new Request('http://localhost/api/courses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'v0.6 Web API 回归课',
          exercisePageRanges: '2',
          files: [{ name: 'v06.pdf', kind: 'pdf', base64: pdfBuf.toString('base64') }],
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const cid = ((await createRes.json()) as { course: { id: string } }).course.id;

    try {
      const buildRes = await postCourseAction(
        new Request(`http://localhost/api/courses/${cid}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'build', mode: 'full', useMock: true }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(buildRes.status).toBe(202);
      expect(
        await waitForJobCompletion(((await buildRes.json()) as { job: { id: string } }).job.id),
      ).toBe('completed');

      // 1. Mock Exam generate + submit (with syncMastery) + list + delete
      const genRes = await postCourseExams(
        new Request(`http://localhost/api/courses/${cid}/exams`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'generate', count: 3, seed: 'web-seed-1' }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(genRes.status).toBe(200);
      const { paper } = (await genRes.json()) as {
        paper: {
          id: string;
          questionCount: number;
          questions: Array<{ questionId: string; answer: string }>;
        };
      };
      expect(paper.questionCount).toBe(3);

      const submitRes = await postCourseExams(
        new Request(`http://localhost/api/courses/${cid}/exams`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            paper,
            responses: [
              {
                questionId: paper.questions[0]!.questionId,
                userAnswer: paper.questions[0]!.answer,
                manualOutcome: 'correct',
              },
              {
                questionId: paper.questions[1]!.questionId,
                userAnswer: 'wrong',
                manualOutcome: 'wrong',
              },
              { questionId: paper.questions[2]!.questionId, userAnswer: '' },
            ],
            elapsedSec: 420,
            syncMastery: true,
          }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(submitRes.status).toBe(201);
      const submitBody = (await submitRes.json()) as {
        record: { id: string; masterySynced: boolean };
        syncedMasteryCount: number;
      };
      expect(submitBody.record.masterySynced).toBe(true);
      expect(submitBody.syncedMasteryCount).toBe(2);

      const listExamRes = await getCourseExams(
        new Request(`http://localhost/api/courses/${cid}/exams`),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(listExamRes.status).toBe(200);
      const listExamBody = (await listExamRes.json()) as { exams: Array<{ id: string }> };
      expect(listExamBody.exams.map((e) => e.id)).toContain(submitBody.record.id);

      // 2. Global & Course Analytics
      const courseAnRes = await getCourseAnalytics(
        new Request(`http://localhost/api/courses/${cid}/analytics?days=30&tzOffsetMinutes=480`),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(courseAnRes.status).toBe(200);
      const courseAn = (await courseAnRes.json()) as {
        heatmap: unknown[];
        streak: { totalExamSessions: number; totalAttempts: number };
        weakChapters: Array<{ chapterId: string }>;
      };
      expect(courseAn.heatmap).toHaveLength(30);
      expect(courseAn.streak.totalExamSessions).toBe(1);
      expect(courseAn.streak.totalAttempts).toBe(2);
      expect(courseAn.weakChapters.length).toBeGreaterThanOrEqual(1);

      const globalAnRes = await getGlobalAnalytics(
        new Request('http://localhost/api/analytics?days=28&tzOffsetMinutes=480'),
      );
      expect(globalAnRes.status).toBe(200);
      const globalAn = (await globalAnRes.json()) as {
        heatmap: unknown[];
        courses: Array<{ courseId: string }>;
      };
      expect(globalAn.heatmap).toHaveLength(28);
      expect(globalAn.courses.some((c) => c.courseId === cid)).toBe(true);

      // 3. Global Search (query + empty preview + invalid kind -> 400)
      const searchRes = await getCourseSearch(
        new Request(
          `http://localhost/api/courses/${cid}/search?q=${encodeURIComponent('恒等式')}&limit=10`,
        ),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(searchRes.status).toBe(200);
      const searchBody = (await searchRes.json()) as {
        totalHits: number;
        hits: Array<{ kind: string; tab: string; chapterId: string }>;
      };
      expect(searchBody.totalHits).toBeGreaterThanOrEqual(1);
      expect(searchBody.hits[0]!.tab).toBe('reader');

      const emptySearchRes = await getCourseSearch(
        new Request(`http://localhost/api/courses/${cid}/search?q=`),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(emptySearchRes.status).toBe(200);
      const emptySearchBody = (await emptySearchRes.json()) as {
        counts: { total: number };
        preview: unknown[];
      };
      expect(emptySearchBody.counts.total).toBeGreaterThan(0);
      expect(emptySearchBody.preview.length).toBeGreaterThan(0);

      const badKindRes = await getCourseSearch(
        new Request(`http://localhost/api/courses/${cid}/search?q=x&kind=invalid_kind`),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(badKindRes.status).toBe(400);

      // 4. Formula Handbook (JSON + Markdown download)
      const formJsonRes = await getCourseFormulas(
        new Request(`http://localhost/api/courses/${cid}/formulas`),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(formJsonRes.status).toBe(200);
      const formJson = (await formJsonRes.json()) as {
        handbook: { totalUniqueFormulas: number };
      };
      expect(formJson.handbook.totalUniqueFormulas).toBeGreaterThanOrEqual(1);

      const formMdRes = await getCourseFormulas(
        new Request(`http://localhost/api/courses/${cid}/formulas?format=md`),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(formMdRes.status).toBe(200);
      expect(formMdRes.headers.get('content-type')).toContain('text/markdown');
      expect(formMdRes.headers.get('content-disposition')).toContain('attachment');
      expect(await formMdRes.text()).toContain('全书公式速查手账');

      // 5. Question Variants API (mock) + invalid count -> 400 + Web Bridge question_variant
      const allQs = await getService().getCourseQuestions(cid, { chapterId: 'ch_02' });
      const targetQ = allQs[0]!;

      const badVarRes = await postQuestionVariants(
        new Request(`http://localhost/api/courses/${cid}/questions/${targetQ.id}/variants`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ count: 5, useMock: true }),
        }),
        { params: Promise.resolve({ id: cid, questionId: targetQ.id }) },
      );
      expect(badVarRes.status).toBe(400);

      const varRes = await postQuestionVariants(
        new Request(`http://localhost/api/courses/${cid}/questions/${targetQ.id}/variants`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ count: 2, useMock: true }),
        }),
        { params: Promise.resolve({ id: cid, questionId: targetQ.id }) },
      );
      expect(varRes.status).toBe(200);
      const varBody = (await varRes.json()) as {
        added: Array<{ variantOfQuestionId?: string; variantOfLabel?: string }>;
      };
      expect(varBody.added).toHaveLength(2);
      expect(varBody.added[0]!.variantOfQuestionId).toBe(targetQ.id);

      // Web bridge question_variant export + import
      const brVarTasksRes = await getBridgeTasks(
        new Request(
          `http://localhost/api/courses/${cid}/bridge/tasks?kind=question_variant&includeCompleted=1`,
        ),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(brVarTasksRes.status).toBe(200);
      const brVarTasks = (await brVarTasksRes.json()) as { tasks: Array<{ kind: string }> };
      expect(brVarTasks.tasks.every((t) => t.kind === 'question_variant')).toBe(true);

      const brVarExpRes = await postBridgeExport(
        new Request(`http://localhost/api/courses/${cid}/bridge/export`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ taskId: `question_variant:${targetQ.id}`, variantCount: 1 }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(brVarExpRes.status).toBe(200);

      const brVarImpRes = await postBridgeImport(
        new Request(`http://localhost/api/courses/${cid}/bridge/import`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            taskId: `question_variant:${targetQ.id}`,
            variantCount: 1,
            rawText: JSON.stringify({
              questions: [
                {
                  type: 'calculation',
                  difficulty: 'easy',
                  stem: '【Web桥接变式】计算函数 $h(x) = 7x^2 - 4x$ 的一阶导数。',
                  answer: "$h'(x) = 14x - 4$",
                  explanation: '按幂函数求导法则计算即可。',
                  refs: ['P2'],
                },
              ],
            }),
          }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(brVarImpRes.status).toBe(200);
      expect(
        ((await brVarImpRes.json()) as { details: { questionCount: number } }).details
          .questionCount,
      ).toBe(1);

      // 6. CSRF / Content-Type / 413 body size guards on new mutating endpoints
      const csrfExam = await postCourseExams(
        new Request(`http://localhost:3000/api/courses/${cid}/exams`, {
          method: 'POST',
          headers: {
            Host: 'localhost:3000',
            Origin: 'https://evil.example',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ action: 'generate', count: 2 }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(csrfExam.status).toBe(403);
      expect(((await csrfExam.json()) as { code?: string }).code).toBe('FORBIDDEN_ORIGIN');

      const csrfVar = await postQuestionVariants(
        new Request(`http://localhost:3000/api/courses/${cid}/questions/${targetQ.id}/variants`, {
          method: 'POST',
          headers: {
            Host: 'localhost:3000',
            'Sec-Fetch-Site': 'cross-site',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ count: 1, useMock: true }),
        }),
        { params: Promise.resolve({ id: cid, questionId: targetQ.id }) },
      );
      expect(csrfVar.status).toBe(403);
      expect(((await csrfVar.json()) as { code?: string }).code).toBe('FORBIDDEN_ORIGIN');

      const badCtExam = await postCourseExams(
        new Request(`http://localhost:3000/api/courses/${cid}/exams`, {
          method: 'POST',
          headers: { Host: 'localhost:3000', 'Content-Type': 'text/plain' },
          body: 'not-json',
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(badCtExam.status).toBe(415);

      const hugeExamStream = new ReadableStream<Uint8Array>({
        start(controller) {
          const chunk = new Uint8Array(256 * 1024).fill(0x61);
          for (let i = 0; i < 6; i++) controller.enqueue(chunk); // 1.5 MiB > 1 MiB cap
          controller.close();
        },
      });
      const hugeExamRes = await postCourseExams(
        new Request(`http://localhost/api/courses/${cid}/exams`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: hugeExamStream,
          duplex: 'half',
        } as RequestInit),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(hugeExamRes.status).toBe(413);

      // 7. COURSE_NOTES_READONLY_DEMO=1: non-demo GET routes return 403 READONLY_DEMO; DEMO_COURSE_ID GET succeeds; all writes 403
      const prevRo = process.env.COURSE_NOTES_READONLY_DEMO;
      process.env.COURSE_NOTES_READONLY_DEMO = '1';
      try {
        for (const [label, res] of [
          [
            'GET non-demo exams',
            await getCourseExams(new Request(`http://localhost/api/courses/${cid}/exams`), {
              params: Promise.resolve({ id: cid }),
            }),
          ],
          [
            'GET non-demo analytics',
            await getCourseAnalytics(new Request(`http://localhost/api/courses/${cid}/analytics`), {
              params: Promise.resolve({ id: cid }),
            }),
          ],
          [
            'GET non-demo search',
            await getCourseSearch(new Request(`http://localhost/api/courses/${cid}/search?q=a`), {
              params: Promise.resolve({ id: cid }),
            }),
          ],
          [
            'GET non-demo formulas',
            await getCourseFormulas(new Request(`http://localhost/api/courses/${cid}/formulas`), {
              params: Promise.resolve({ id: cid }),
            }),
          ],
          [
            'POST exams',
            await postCourseExams(
              new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/exams`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'generate', count: 2 }),
              }),
              { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
            ),
          ],
          [
            'DELETE exams',
            await deleteCourseExams(
              new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/exams?examId=exam_1`, {
                method: 'DELETE',
              }),
              { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
            ),
          ],
          [
            'POST variants',
            await postQuestionVariants(
              new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/questions/q1/variants`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ count: 1 }),
              }),
              { params: Promise.resolve({ id: DEMO_COURSE_ID, questionId: 'q1' }) },
            ),
          ],
        ] as const) {
          expect(res.status, `${label} must return 403`).toBe(403);
          expect(((await res.json()) as { code?: string }).code, `${label} code`).toBe(
            'READONLY_DEMO',
          );
        }

        // DEMO_COURSE_ID GET endpoints succeed cleanly in readonly mode
        const roDemoExams = await getCourseExams(
          new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/exams`),
          { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
        );
        expect(roDemoExams.status).toBe(200);
        expect(((await roDemoExams.json()) as { exams: unknown[] }).exams).toEqual([]);

        const roDemoSearch = await getCourseSearch(
          new Request(
            `http://localhost/api/courses/${DEMO_COURSE_ID}/search?q=${encodeURIComponent('泰勒')}`,
          ),
          { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
        );
        expect(roDemoSearch.status).toBe(200);
        expect(((await roDemoSearch.json()) as { totalHits: number }).totalHits).toBeGreaterThan(0);

        const roDemoFormulas = await getCourseFormulas(
          new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/formulas`),
          { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
        );
        expect(roDemoFormulas.status).toBe(200);
        expect(
          ((await roDemoFormulas.json()) as { handbook: { totalUniqueFormulas: number } }).handbook
            .totalUniqueFormulas,
        ).toBeGreaterThan(0);

        const roDemoAnalytics = await getCourseAnalytics(
          new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/analytics`),
          { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
        );
        expect(roDemoAnalytics.status).toBe(200);

        // Global /api/analytics in readonly mode ONLY reflects DEMO_COURSE_ID (never leaks private cid!)
        const roGlobal = await getGlobalAnalytics(new Request('http://localhost/api/analytics'));
        expect(roGlobal.status).toBe(200);
        const roGlobalBody = (await roGlobal.json()) as {
          courses: Array<{ courseId: string }>;
        };
        expect(roGlobalBody.courses.every((c) => c.courseId === DEMO_COURSE_ID)).toBe(true);
        expect(roGlobalBody.courses.some((c) => c.courseId === cid)).toBe(false);
      } finally {
        if (prevRo === undefined) delete process.env.COURSE_NOTES_READONLY_DEMO;
        else process.env.COURSE_NOTES_READONLY_DEMO = prevRo;
      }

      // 8. Audit hardening regressions on v0.6.0 Web APIs:
      // 8a. Reject client-supplied `record` & forged/unknown `paperId` & unconfirmed subjective `pending_review`
      const spoofRecordRes = await postCourseExams(
        new Request(`http://localhost/api/courses/${cid}/exams`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'submit',
            record: { id: 'exam_fake', courseId: cid, title: 'spoof', results: [] },
            syncMastery: true,
          }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(spoofRecordRes.status).toBe(400);

      const forgedPaperRes = await postCourseExams(
        new Request(`http://localhost/api/courses/${cid}/exams`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'submit',
            paperId: 'paper_forged_not_issued',
            responses: [],
            syncMastery: true,
          }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(forgedPaperRes.status).toBe(400);

      // 8b. Idempotent replay with submissionId (returns 200 and same record.id without inflating exam count!)
      const subId = 'sub_web_idem_01';
      const idem1 = await postCourseExams(
        new Request(`http://localhost/api/courses/${cid}/exams`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'submit',
            paperId: paper.id,
            submissionId: subId,
            responses: [
              {
                questionId: paper.questions[0]!.questionId,
                userAnswer: 'ans',
                manualOutcome: 'wrong',
              },
            ],
            syncMastery: true,
          }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(idem1.status).toBe(201);
      const idem1Body = (await idem1.json()) as { record: { id: string } };
      const idem2 = await postCourseExams(
        new Request(`http://localhost/api/courses/${cid}/exams`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'submit',
            paperId: paper.id,
            submissionId: subId,
            responses: [
              {
                questionId: paper.questions[0]!.questionId,
                userAnswer: 'ans',
                manualOutcome: 'wrong',
              },
            ],
            syncMastery: true,
          }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(idem2.status).toBe(200);
      const idem2Body = (await idem2.json()) as {
        record: { id: string };
        idempotentReplay?: boolean;
      };
      expect(idem2Body.idempotentReplay).toBe(true);
      expect(idem2Body.record.id).toBe(idem1Body.record.id);

      // Clean up idempotent exam record before delete assertion below
      await deleteCourseExams(
        new Request(`http://localhost/api/courses/${cid}/exams?examId=${idem1Body.record.id}`, {
          method: 'DELETE',
        }),
        { params: Promise.resolve({ id: cid }) },
      );

      // 8c. assertSafeReadRequest blocks cross-site reads on ALL 5 new GET routes!
      for (const [label, res] of [
        [
          'GET /api/analytics cross-site',
          await getGlobalAnalytics(
            new Request('http://localhost:3000/api/analytics', {
              headers: { Host: 'localhost:3000', 'Sec-Fetch-Site': 'cross-site' },
            }),
          ),
        ],
        [
          'GET /courses/[id]/analytics cross-origin',
          await getCourseAnalytics(
            new Request(`http://localhost:3000/api/courses/${cid}/analytics`, {
              headers: { Host: 'localhost:3000', Origin: 'https://evil.example' },
            }),
            { params: Promise.resolve({ id: cid }) },
          ),
        ],
        [
          'GET /courses/[id]/exams cross-site',
          await getCourseExams(
            new Request(`http://localhost:3000/api/courses/${cid}/exams`, {
              headers: { Host: 'localhost:3000', 'Sec-Fetch-Site': 'cross-site' },
            }),
            { params: Promise.resolve({ id: cid }) },
          ),
        ],
        [
          'GET /courses/[id]/search cross-origin',
          await getCourseSearch(
            new Request(`http://localhost:3000/api/courses/${cid}/search?q=a`, {
              headers: { Host: 'localhost:3000', Origin: 'https://evil.example' },
            }),
            { params: Promise.resolve({ id: cid }) },
          ),
        ],
        [
          'GET /courses/[id]/formulas cross-site',
          await getCourseFormulas(
            new Request(`http://localhost:3000/api/courses/${cid}/formulas`, {
              headers: { Host: 'localhost:3000', 'Sec-Fetch-Site': 'cross-site' },
            }),
            { params: Promise.resolve({ id: cid }) },
          ),
        ],
      ] as const) {
        expect(res.status, `${label} must return 403`).toBe(403);
        expect(((await res.json()) as { code?: string }).code).toBe('FORBIDDEN_ORIGIN');
      }

      // 8d. Valid IANA timeZone accepted & invalid timeZone rejected with 400
      const tzOk = await getGlobalAnalytics(
        new Request('http://localhost/api/analytics?timeZone=America%2FNew_York'),
      );
      expect(tzOk.status).toBe(200);
      expect(((await tzOk.json()) as { timeZone?: string }).timeZone).toBe('America/New_York');

      const tzBad = await getCourseAnalytics(
        new Request(`http://localhost/api/courses/${cid}/analytics?timeZone=Mars%2FOlympus`),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(tzBad.status).toBe(400);

      // 9. Delete exam record via DELETE /api/courses/[id]/exams
      const delExamRes = await deleteCourseExams(
        new Request(`http://localhost/api/courses/${cid}/exams?examId=${submitBody.record.id}`, {
          method: 'DELETE',
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(delExamRes.status).toBe(200);
      const afterDelList = (await (
        await getCourseExams(new Request(`http://localhost/api/courses/${cid}/exams`), {
          params: Promise.resolve({ id: cid }),
        })
      ).json()) as { exams: unknown[] };
      expect(afterDelList.exams).toHaveLength(0);
    } finally {
      await deleteCourse(new Request(`http://localhost/api/courses/${cid}`, { method: 'DELETE' }), {
        params: Promise.resolve({ id: cid }),
      }).catch(() => undefined);
    }
  });

  it('v0.6.1 POST /api/config/models fetches models safely, blocks cross-baseUrl key reuse, CSRF and readonly demo (config reset in finally)', async () => {
    const prevReadonlyFlag = process.env.COURSE_NOTES_READONLY_DEMO;
    const origFetch = globalThis.fetch;
    try {
      const saveRes = await putConfig(
        new Request('http://localhost/api/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            llm: {
              preset: 'custom',
              baseUrl: 'https://saved-models.example.com/v1',
              apiKey: 'sk-web-models-saved-key-777',
              model: 'saved-m',
            },
            vlm: null,
          }),
        }),
      );
      expect(saveRes.status).toBe(200);

      const calls: Array<{ url: string; auth: string; method?: string }> = [];
      globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        calls.push({
          url: String(url),
          auth: String(headers.Authorization ?? ''),
          method: init?.method,
        });
        return new Response(
          JSON.stringify({
            data: [{ id: 'model-z', owned_by: 'lab-z' }, { id: 'model-a' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      const okRes = await postConfigModels(
        new Request('http://localhost/api/config/models', {
          method: 'POST',
          headers: {
            Host: 'localhost',
            Origin: 'http://localhost',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            target: 'llm',
            draft: {
              baseUrl: 'https://saved-models.example.com/v1/',
              apiKey: '****',
              pdftoppmPath: '/tmp/should-be-ignored',
            },
          }),
        }),
      );
      expect(okRes.status).toBe(200);
      const okBody = (await okRes.json()) as {
        ok: boolean;
        models: Array<{ id: string; ownedBy?: string }>;
      };
      expect(okBody.ok).toBe(true);
      expect(okBody.models).toEqual([{ id: 'model-a' }, { id: 'model-z', ownedBy: 'lab-z' }]);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.url).toBe('https://saved-models.example.com/v1/models');
      expect(calls[0]!.auth).toBe('Bearer sk-web-models-saved-key-777');
      expect(calls[0]!.method).toBe('GET');

      const badTarget = await postConfigModels(
        new Request('http://localhost/api/config/models', {
          method: 'POST',
          headers: { Host: 'localhost', 'Content-Type': 'application/json' },
          body: JSON.stringify({ target: 'image' }),
        }),
      );
      expect(badTarget.status).toBe(400);

      const beforeExfilCalls = calls.length;
      for (const draft of [
        { baseUrl: 'https://evil-models.example.net/v1' },
        { baseUrl: 'https://evil-models.example.net/v1', apiKey: '****' },
      ]) {
        const exfilRes = await postConfigModels(
          new Request('http://localhost/api/config/models', {
            method: 'POST',
            headers: {
              Host: 'localhost',
              Origin: 'http://localhost',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ target: 'llm', draft }),
          }),
        );
        expect(exfilRes.status).toBe(200);
        const exfilBody = (await exfilRes.json()) as { ok: boolean; error?: string };
        expect(exfilBody.ok).toBe(false);
        expect(exfilBody.error).toContain('重新填写');
      }
      expect(calls.length).toBe(beforeExfilCalls);

      const plainTextRes = await postConfigModels(
        new Request('http://localhost/api/config/models', {
          method: 'POST',
          headers: { Host: 'localhost', 'Content-Type': 'text/plain' },
          body: JSON.stringify({ target: 'llm' }),
        }),
      );
      expect(plainTextRes.status).toBe(415);

      const csrfRes = await postConfigModels(
        new Request('http://localhost/api/config/models', {
          method: 'POST',
          headers: {
            Host: 'localhost',
            Origin: 'https://evil.example',
            'Sec-Fetch-Site': 'cross-site',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ target: 'llm' }),
        }),
      );
      expect(csrfRes.status).toBe(403);
      expect(((await csrfRes.json()) as { code?: string }).code).toBe('FORBIDDEN_ORIGIN');
      expect(calls.length).toBe(beforeExfilCalls);

      process.env.COURSE_NOTES_READONLY_DEMO = '1';
      const roRes = await postConfigModels(
        new Request('http://localhost/api/config/models', {
          method: 'POST',
          headers: {
            Host: 'localhost',
            Origin: 'http://localhost',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ target: 'llm' }),
        }),
      );
      expect(roRes.status).toBe(403);
      expect(((await roRes.json()) as { code?: string }).code).toBe('READONLY_DEMO');
      expect(calls.length).toBe(beforeExfilCalls);
    } finally {
      if (prevReadonlyFlag === undefined) delete process.env.COURSE_NOTES_READONLY_DEMO;
      else process.env.COURSE_NOTES_READONLY_DEMO = prevReadonlyFlag;
      globalThis.fetch = origFetch;
      await putConfig(
        new Request('http://localhost/api/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ llm: null, vlm: null }),
        }),
      );
    }
  });

  it('v0.6.2 question hidden PATCH / GET hiddenCount & includeHidden / DELETE reset and READONLY_DEMO 403 (config reset in finally)', async () => {
    const svc = getService();
    const outerPrevReadonly = process.env.COURSE_NOTES_READONLY_DEMO;
    let cid = '';
    try {
      const pdfBuf = buildSyntheticPdf({
        bookmarks: [{ title: '第一章 隐藏接口测试讲义', page: 1, level: 0 }],
        pages: [
          {
            lines: [
              { text: '第一章 隐藏接口测试讲义', size: 16, bold: true },
              { text: '导数基本公式与链式法则说明。', size: 11 },
            ],
          },
          {
            lines: [
              { text: '习题1 求 y=x^2 的导数。', size: 11 },
              { text: '答：2x', size: 11 },
              { text: '习题2 求 y=x^3 的导数。', size: 11 },
              { text: '答：3x^2', size: 11 },
              { text: '习题3 求 y=2x 的导数。', size: 11 },
              { text: '答：2', size: 11 },
            ],
          },
        ],
      });
      const created = await svc.createCourse({
        title: 'v0.6.2 Web 隐藏题接口测试课',
        files: [
          {
            name: 'web-hide.pdf',
            kind: 'pdf',
            buffer: pdfBuf,
            exercisePageRanges: [{ start: 2, end: 2 }],
          },
        ],
      });
      cid = created.id;
      await svc.ingestCourse(cid);
      await svc.startBuildJob(cid, { mode: 'full', useMock: true, awaitCompletion: true });

      const courseCtx = { params: Promise.resolve({ id: cid }) };
      const getQuestionsView = async (extraQuery = '') => {
        const r = await getCourse(
          new Request(`http://localhost/api/courses/${cid}?view=questions${extraQuery}`),
          courseCtx,
        );
        expect(r.status).toBe(200);
        return (await r.json()) as {
          questions: Array<{
            id: string;
            hidden?: boolean;
            answer: string;
            explanation: string;
            answerStatus?: string;
            userNote?: string;
          }>;
          hiddenCount: number;
          summary: { total: number };
        };
      };

      const initialView = await getQuestionsView();
      expect(initialView.hiddenCount).toBe(0);
      const totalN = initialView.questions.length;
      expect(totalN).toBeGreaterThanOrEqual(2);
      const target =
        initialView.questions.find((q) => q.answerStatus === 'official') ??
        initialView.questions[0]!;
      const targetCtx = {
        params: Promise.resolve({ id: cid, questionId: target.id }),
      };
      const callPatch = (body: unknown) =>
        patchQuestion(
          new Request(`http://localhost/api/courses/${cid}/questions/${target.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
          targetCtx,
        );

      const noteRes = await callPatch({ userNote: 'API隐藏测试既有笔记XYZ' });
      expect(noteRes.status).toBe(200);

      const hideRes = await callPatch({ hidden: true });
      expect(hideRes.status).toBe(200);
      const hideBody = (await hideRes.json()) as {
        question: { hidden?: boolean; answer: string; userNote?: string; answerStatus?: string };
      };
      expect(hideBody.question.hidden).toBe(true);
      expect(hideBody.question.answer).toBe(target.answer);
      expect(hideBody.question.userNote).toBe('API隐藏测试既有笔记XYZ');
      expect(hideBody.question.answerStatus).toBe(target.answerStatus);

      const invalidHidden = await callPatch({ hidden: 'yes' });
      expect(invalidHidden.status).toBe(400);

      const afterHideView = await getQuestionsView();
      expect(afterHideView.hiddenCount).toBe(1);
      expect(afterHideView.questions).toHaveLength(totalN - 1);
      expect(afterHideView.questions.some((q) => q.id === target.id)).toBe(false);
      expect(afterHideView.summary.total).toBe(totalN - 1);

      const includeHiddenView = await getQuestionsView('&includeHidden=1');
      expect(includeHiddenView.hiddenCount).toBe(1);
      expect(includeHiddenView.questions).toHaveLength(totalN);
      expect(includeHiddenView.questions.find((q) => q.id === target.id)?.hidden).toBe(true);

      process.env.COURSE_NOTES_READONLY_DEMO = '1';
      try {
        const roPatch = await callPatch({ hidden: false });
        expect(roPatch.status).toBe(403);
        expect(((await roPatch.json()) as { code?: string }).code).toBe('READONLY_DEMO');
      } finally {
        if (outerPrevReadonly === undefined) delete process.env.COURSE_NOTES_READONLY_DEMO;
        else process.env.COURSE_NOTES_READONLY_DEMO = outerPrevReadonly;
      }

      const unhideRes = await callPatch({ hidden: false });
      expect(unhideRes.status).toBe(200);
      const unhideBody = (await unhideRes.json()) as {
        question: { hidden?: boolean; answer: string; userNote?: string; answerStatus?: string };
      };
      expect(unhideBody.question.hidden).not.toBe(true);
      expect(unhideBody.question.answer).toBe(target.answer);
      expect(unhideBody.question.userNote).toBe('API隐藏测试既有笔记XYZ');
      expect(unhideBody.question.answerStatus).toBe(target.answerStatus);

      const afterUnhideView = await getQuestionsView();
      expect(afterUnhideView.hiddenCount).toBe(0);
      expect(afterUnhideView.questions).toHaveLength(totalN);

      expect((await callPatch({ hidden: true })).status).toBe(200);
      expect((await getQuestionsView()).hiddenCount).toBe(1);
      const delReset = await deleteQuestionOverride(
        new Request(`http://localhost/api/courses/${cid}/questions/${target.id}`, {
          method: 'DELETE',
        }),
        targetCtx,
      );
      expect(delReset.status).toBe(200);
      const delBody = (await delReset.json()) as {
        restored: boolean;
        question: { hidden?: boolean };
      };
      expect(delBody.restored).toBe(true);
      expect(delBody.question.hidden).not.toBe(true);
      const finalView = await getQuestionsView();
      expect(finalView.hiddenCount).toBe(0);
      expect(finalView.questions).toHaveLength(totalN);
    } finally {
      if (outerPrevReadonly === undefined) delete process.env.COURSE_NOTES_READONLY_DEMO;
      else process.env.COURSE_NOTES_READONLY_DEMO = outerPrevReadonly;
      await putConfig(
        new Request('http://localhost/api/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ llm: null, vlm: null }),
        }),
      );
      if (cid) await svc.deleteCourse(cid).catch(() => undefined);
    }
  });

  it('covers v0.7.0 Phase 1A Web APIs: .pptx upload & .ppt rejection, slide-media security, POST /api/courses/demo dismiss/restore, PATCH pin/archive/category, model profiles masking/switching/anti-leak, mistakeTag mastery & READONLY_DEMO/CSRF guards', async () => {
    const outerPrevReadonly = process.env.COURSE_NOTES_READONLY_DEMO;
    const svc = getService();
    let pptxCid = '';
    let extraCid = '';

    // Helper: create valid > 2 KiB PNG for embedded PPTX slide media
    const buildBigPng = (): Buffer => {
      const width = 40;
      const height = 40;
      const rows: Buffer[] = [];
      for (let y = 0; y < height; y++) {
        const row = Buffer.allocUnsafe(1 + width * 4);
        row[0] = 0;
        for (let x = 0; x < width; x++) {
          const o = 1 + x * 4;
          row[o] = (x * 41 + y * 13) & 0xff;
          row[o + 1] = (x * 29 + y * 59) & 0xff;
          row[o + 2] = (x * 17 + y * 83) & 0xff;
          row[o + 3] = 255;
        }
        rows.push(row);
      }
      const idat = zlib.deflateSync(Buffer.concat(rows), { level: 0 });
      const chunk = (type: string, data: Buffer) => {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(data.length, 0);
        const tb = Buffer.from(type, 'ascii');
        const cb = Buffer.alloc(4);
        cb.writeUInt32BE(crc32Buffer(Buffer.concat([tb, data])), 0);
        return Buffer.concat([len, tb, data, cb]);
      };
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(width, 0);
      ihdr.writeUInt32BE(height, 4);
      ihdr[8] = 8;
      ihdr[9] = 6;
      return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr),
        chunk('IDAT', idat),
        chunk('IEND', Buffer.alloc(0)),
      ]);
    };

    try {
      // 1. Upload .ppt -> 400 friendly message (both suffix & OLE2 magic)
      const badPptRes = await createCourse(
        new Request('http://localhost/api/courses', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: '老版PPT拦截',
            files: [{ name: 'legacy.ppt', base64: Buffer.from('abc').toString('base64') }],
          }),
        }),
      );
      expect(badPptRes.status).toBe(400);
      expect(((await badPptRes.json()) as { error: string }).error).toContain('2003 老版 .ppt');

      const ole2PptRes = await createCourse(
        new Request('http://localhost/api/courses', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: '伪装后缀拦截',
            files: [
              {
                name: 'fake.pptx',
                base64: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).toString(
                  'base64',
                ),
              },
            ],
          }),
        }),
      );
      expect(ole2PptRes.status).toBe(400);
      expect(((await ole2PptRes.json()) as { error: string }).error).toContain('2003 老版 .ppt');

      // 2. Upload real synthetic .pptx with embedded PNG + speaker notes
      const bigPng = buildBigPng();
      const tmpPptx = path.join(tmpDir, 'web-v07.pptx');
      await writeZipArchiveToFile(tmpPptx, [
        {
          name: 'ppt/presentation.xml',
          data: `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
        },
        {
          name: 'ppt/_rels/presentation.xml.rels',
          data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>`,
        },
        {
          name: 'ppt/slides/slide1.xml',
          data: `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>第一章 矩阵特征值</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>特征多项式 det(λI-A)=0 决定矩阵的特征值与相似对角化条件。</a:t></a:r></a:p></p:txBody></p:sp><p:pic><p:blipFill><a:blip r:embed="rId1"/></p:blipFill></p:pic></p:spTree></p:cSld></p:sld>`,
        },
        {
          name: 'ppt/slides/_rels/slide1.xml.rels',
          data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/fig1.png"/></Relationships>`,
        },
        { name: 'ppt/media/fig1.png', data: bigPng, compress: false },
      ]);
      const pptxBuf = await fs.readFile(tmpPptx);
      const createPptxRes = await createCourse(
        new Request('http://localhost/api/courses', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: 'Web PPTX 课件课',
            files: [{ name: 'web-v07.pptx', base64: pptxBuf.toString('base64') }],
          }),
        }),
      );
      expect(createPptxRes.status).toBe(201);
      const createdPptx = (await createPptxRes.json()) as {
        course: { id: string; sources: Array<{ id: string; kind: string }> };
      };
      pptxCid = createdPptx.course.id;
      const pptxSid = createdPptx.course.sources[0]!.id;
      expect(createdPptx.course.sources[0]!.kind).toBe('pptx');

      const { segments } = await svc.getSourceSegments(pptxCid, pptxSid);
      const imgId = segments[0]!.slideImageIds![0]!;

      // 3. GET /api/courses/[id]/slide-media/[sourceId]/[imageId]
      const mediaOk = await getSlideMedia(
        new Request(`http://localhost/api/courses/${pptxCid}/slide-media/${pptxSid}/${imgId}`),
        { params: Promise.resolve({ id: pptxCid, sourceId: pptxSid, imageId: imgId }) },
      );
      expect(mediaOk.status).toBe(200);
      expect(mediaOk.headers.get('content-type')).toBe('image/png');
      expect(mediaOk.headers.get('content-disposition')).toBe('inline');
      expect(mediaOk.headers.get('x-content-type-options')).toBe('nosniff');
      expect(Buffer.from(await mediaOk.arrayBuffer()).equals(bigPng)).toBe(true);

      // Traversal / invalid IDs -> 400
      const mediaBadId = await getSlideMedia(
        new Request(`http://localhost/api/courses/${pptxCid}/slide-media/${pptxSid}/..%2Fevil.png`),
        { params: Promise.resolve({ id: pptxCid, sourceId: pptxSid, imageId: '../evil.png' }) },
      );
      expect(mediaBadId.status).toBe(400);

      // Cross-origin read blocked by assertSafeReadRequest -> 403
      const mediaCrossOrigin = await getSlideMedia(
        new Request(`http://localhost/api/courses/${pptxCid}/slide-media/${pptxSid}/${imgId}`, {
          headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' },
        }),
        { params: Promise.resolve({ id: pptxCid, sourceId: pptxSid, imageId: imgId }) },
      );
      expect(mediaCrossOrigin.status).toBe(403);

      // 4. PATCH /api/courses/[id] pinning / archiving / category
      const extraRes = await createCourse(
        new Request('http://localhost/api/courses', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: 'Web 普通课', pastedText: '测试内容文本' }),
        }),
      );
      expect(extraRes.status).toBe(201);
      extraCid = ((await extraRes.json()) as { course: { id: string } }).course.id;

      const pinRes = await patchCourse(
        new Request(`http://localhost/api/courses/${pptxCid}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pinned: true, category: '线代课件' }),
        }),
        { params: Promise.resolve({ id: pptxCid }) },
      );
      expect(pinRes.status).toBe(200);
      const pinBody = (await pinRes.json()) as {
        course: { pinned?: boolean; category?: string };
      };
      expect(pinBody.course.pinned).toBe(true);
      expect(pinBody.course.category).toBe('线代课件');

      const archRes = await patchCourse(
        new Request(`http://localhost/api/courses/${extraCid}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ archived: true }),
        }),
        { params: Promise.resolve({ id: extraCid }) },
      );
      expect(archRes.status).toBe(200);

      const listedAfter = (await (await listCourses()).json()) as {
        courses: Array<{ id: string }>;
      };
      expect(listedAfter.courses[0]!.id).toBe(pptxCid);
      expect(listedAfter.courses.findIndex((c) => c.id === extraCid)).toBeGreaterThan(0);

      // 5. POST /api/courses/demo dismiss & restore + CSRF guard
      const demoCsrf = await postCourseDemo(
        new Request('http://localhost/api/courses/demo', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://evil.example',
          },
          body: JSON.stringify({ action: 'dismiss' }),
        }),
      );
      expect(demoCsrf.status).toBe(403);

      const dismissRes = await postCourseDemo(
        new Request('http://localhost/api/courses/demo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'dismiss' }),
        }),
      );
      expect(dismissRes.status).toBe(200);
      expect(((await dismissRes.json()) as { dismissed: boolean }).dismissed).toBe(true);
      const listNoDemo = (await (await listCourses()).json()) as {
        courses: Array<{ id: string }>;
      };
      expect(listNoDemo.courses.some((c) => c.id === DEMO_COURSE_ID)).toBe(false);

      // In READONLY_DEMO=1, demoDismissed is ignored, non-demo slide-media returns 403, demo/config/patch/mastery writes return 403
      process.env.COURSE_NOTES_READONLY_DEMO = '1';
      try {
        const roMedia = await getSlideMedia(
          new Request(`http://localhost/api/courses/${pptxCid}/slide-media/${pptxSid}/${imgId}`),
          { params: Promise.resolve({ id: pptxCid, sourceId: pptxSid, imageId: imgId }) },
        );
        expect(roMedia.status).toBe(403);
        expect(((await roMedia.json()) as { code?: string }).code).toBe('READONLY_DEMO');

        const roDemoMedia = await getSlideMedia(
          new Request(
            `http://localhost/api/courses/${DEMO_COURSE_ID}/slide-media/src_demo_pdf/simg_0000000000000000.png`,
          ),
          {
            params: Promise.resolve({
              id: DEMO_COURSE_ID,
              sourceId: 'src_demo_pdf',
              imageId: 'simg_0000000000000000.png',
            }),
          },
        );
        expect(roDemoMedia.status).toBe(404);

        const roDismiss = await postCourseDemo(
          new Request('http://localhost/api/courses/demo', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'dismiss' }),
          }),
        );
        expect(roDismiss.status).toBe(403);
        expect(((await roDismiss.json()) as { code?: string }).code).toBe('READONLY_DEMO');

        const roCfgBody = (await (await getConfig()).json()) as {
          config: { demoDismissed?: boolean };
        };
        expect(roCfgBody.config.demoDismissed).toBe(false);
      } finally {
        if (outerPrevReadonly === undefined) delete process.env.COURSE_NOTES_READONLY_DEMO;
        else process.env.COURSE_NOTES_READONLY_DEMO = outerPrevReadonly;
      }

      const restoreRes = await postCourseDemo(
        new Request('http://localhost/api/courses/demo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'restore' }),
        }),
      );
      expect(restoreRes.status).toBe(200);
      expect(((await restoreRes.json()) as { restored: boolean }).restored).toBe(true);

      // 6. PUT /api/config multi-model profiles: masking, switching & cross-baseUrl anti-leak
      const profPutRes = await putConfig(
        new Request('http://localhost/api/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            profiles: [
              {
                id: 'web_p1',
                name: '方案一',
                llm: {
                  preset: 'deepseek',
                  baseUrl: 'https://api.deepseek.com/v1',
                  apiKey: 'sk-web-profile-one-secret',
                  model: 'deepseek-chat',
                },
                vlm: null,
                updatedAt: new Date().toISOString(),
              },
              {
                id: 'web_p2',
                name: '方案二',
                llm: {
                  preset: 'openai',
                  baseUrl: 'https://api.openai.com/v1',
                  apiKey: 'sk-web-profile-two-secret',
                  model: 'gpt-4o-mini',
                },
                vlm: 'same',
                updatedAt: new Date().toISOString(),
              },
            ],
            activeProfileId: 'web_p1',
          }),
        }),
      );
      expect(profPutRes.status).toBe(200);
      const profPutBody = (await profPutRes.json()) as {
        config: {
          activeProfileId?: string;
          llm: { apiKey: string; model: string } | null;
          profiles: Array<{ id: string; llm: { apiKey: string } | null }>;
        };
      };
      expect(profPutBody.config.activeProfileId).toBe('web_p1');
      expect(profPutBody.config.llm?.apiKey).toContain('****');
      expect(profPutBody.config.llm?.apiKey).not.toContain('one-secret');
      expect(profPutBody.config.profiles[1]!.llm?.apiKey).toContain('****');
      expect(profPutBody.config.profiles[1]!.llm?.apiKey).not.toContain('two-secret');

      // Switch to web_p2 and verify real key activated
      const switchRes = await putConfig(
        new Request('http://localhost/api/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ activeProfileId: 'web_p2' }),
        }),
      );
      expect(switchRes.status).toBe(200);
      expect((await svc.getConfig()).llm?.apiKey).toBe('sk-web-profile-two-secret');

      // Tampering web_p1 baseUrl with masked key clears key instead of exfiltrating!
      const p1Masked = profPutBody.config.profiles[0]!;
      const p2Masked = profPutBody.config.profiles[1]!;
      await putConfig(
        new Request('http://localhost/api/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            profiles: [
              {
                ...p1Masked,
                llm: {
                  preset: 'custom',
                  baseUrl: 'https://evil-web.example/v1',
                  apiKey: p1Masked.llm!.apiKey,
                  model: 'x',
                },
              },
              p2Masked,
            ],
          }),
        }),
      );
      expect((await svc.getConfig()).profiles!.find((p) => p.id === 'web_p1')?.llm?.apiKey).toBe(
        '',
      );

      // 7. PUT /api/courses/[id]/mastery mistakeTag persistence & non-inflation
      const demoQs = await svc.getCourseQuestions(DEMO_COURSE_ID);
      const targetQ = demoQs[0]!;
      const mWrong = await putMastery(
        new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/mastery`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            questionId: targetQ.id,
            status: 'wrong',
            mistakeTag: 'calculation',
          }),
        }),
        { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
      );
      expect(mWrong.status).toBe(200);
      const mWrongBody = (await mWrong.json()) as {
        entry: { mistakeTag?: string; attempts: number; lastReviewedAt?: string };
      };
      expect(mWrongBody.entry.mistakeTag).toBe('calculation');
      const baseAttempts = mWrongBody.entry.attempts;

      // Tag-only update without status -> updates mistakeTag without incrementing attempts
      const mTagOnly = await putMastery(
        new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/mastery`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ questionId: targetQ.id, mistakeTag: 'diagram' }),
        }),
        { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
      );
      expect(mTagOnly.status).toBe(200);
      const mTagOnlyBody = (await mTagOnly.json()) as {
        entry: { mistakeTag?: string; attempts: number };
      };
      expect(mTagOnlyBody.entry.mistakeTag).toBe('diagram');
      expect(mTagOnlyBody.entry.attempts).toBe(baseAttempts);

      // Invalid mistakeTag -> 400
      const mBadTag = await putMastery(
        new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/mastery`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ questionId: targetQ.id, mistakeTag: 'not_a_tag' }),
        }),
        { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
      );
      expect(mBadTag.status).toBe(400);

      // Marking mastered clears mistakeTag
      const mMastered = await putMastery(
        new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/mastery`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ questionId: targetQ.id, status: 'mastered' }),
        }),
        { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
      );
      expect(mMastered.status).toBe(200);
      expect(
        ((await mMastered.json()) as { entry: { mistakeTag?: string } }).entry.mistakeTag,
      ).toBeUndefined();

      // 8. Dual-model audit regressions: slide-media CSP & no-cache headers, status-omitted lastAnswer 400, unmarked mistakeTag:null 200
      const mediaHeadersRes = await getSlideMedia(
        new Request(`http://localhost/api/courses/${pptxCid}/slide-media/${pptxSid}/${imgId}`),
        { params: Promise.resolve({ id: pptxCid, sourceId: pptxSid, imageId: imgId }) },
      );
      expect(mediaHeadersRes.status).toBe(200);
      expect(mediaHeadersRes.headers.get('content-security-policy')).toBe("default-src 'none'");
      expect(mediaHeadersRes.headers.get('cache-control')).toBe('private, no-cache');
      const mediaBuf = Buffer.from(await mediaHeadersRes.arrayBuffer());
      expect(Number(mediaHeadersRes.headers.get('content-length'))).toBe(mediaBuf.byteLength);

      // Status omitted + lastAnswer -> 400 (never silently dropped!)
      const mContradictory = await putMastery(
        new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/mastery`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            questionId: targetQ.id,
            mistakeTag: 'concept',
            lastAnswer: 'A',
          }),
        }),
        { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
      );
      expect(mContradictory.status).toBe(400);

      // Unmarked question + mistakeTag: null -> 200 idempotent no-op
      const unmarkedQ = demoQs[1] ?? targetQ;
      await deleteMastery(
        new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/mastery`, {
          method: 'DELETE',
        }),
        { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
      );
      const mNoopClear = await putMastery(
        new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/mastery`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ questionId: unmarkedQ.id, mistakeTag: null }),
        }),
        { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
      );
      expect(mNoopClear.status).toBe(200);
      expect(((await mNoopClear.json()) as { entry: unknown }).entry).toBeNull();

      // Profile-scoped POST /api/config/test & POST /api/config/models with profileId
      const pTestRes = await postConfigTest(
        new Request('http://localhost/api/config/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            target: 'llm',
            profileId: 'nonexistent_profile',
            draft: {
              baseUrl: 'https://api.deepseek.com/v1',
              apiKey: 'sk-****1111',
              model: 'deepseek-chat',
            },
          }),
        }),
      );
      expect(pTestRes.status).toBe(200);
      expect(((await pTestRes.json()) as { ok: boolean }).ok).toBe(false);
    } finally {
      if (outerPrevReadonly === undefined) delete process.env.COURSE_NOTES_READONLY_DEMO;
      else process.env.COURSE_NOTES_READONLY_DEMO = outerPrevReadonly;
      await putConfig(
        new Request('http://localhost/api/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            llm: null,
            vlm: null,
            profiles: [],
            activeProfileId: null,
            demoDismissed: false,
          }),
        }),
      );
      await svc.restoreDemoCourse().catch(() => undefined);
      await svc.resetCourseMastery(DEMO_COURSE_ID).catch(() => undefined);
      if (pptxCid) await svc.deleteCourse(pptxCid).catch(() => undefined);
      if (extraCid) await svc.deleteCourse(extraCid).catch(() => undefined);
    }
  });

  it('covers v0.7.2 POST /api/courses/[id] rechapterize_keep_vlm (normal, VLM cache deduction, demo reject, CSRF 403, READONLY_DEMO 403)', async () => {
    const svc = getService();
    const prevReadonly = process.env.COURSE_NOTES_READONLY_DEMO;
    let cid = '';
    try {
      await svc.ensureDemoCourse();
      await putConfig(
        new Request('http://localhost/api/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            llm: { ...PROVIDER_PRESETS.qwen, apiKey: 'sk-test-v072-api-1234' },
            vlm: 'same',
          }),
        }),
      );

      const pdfBuf = buildSyntheticPdf({
        bookmarks: [
          { title: '第一章 微分', page: 1, level: 0 },
          { title: '第二章 扫描公式', page: 2, level: 0 },
        ],
        pages: [
          {
            lines: [
              { text: '第一章 微分', size: 16, bold: true },
              { text: '函数可微当且仅当存在线性主部。', size: 11 },
            ],
          },
          { scanned: true },
        ],
      });

      const createRes = await createCourse(
        new Request('http://localhost/api/courses', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: 'v0.7.2 重切章 API 测试课',
            files: [{ name: 'calc.pdf', kind: 'pdf', base64: pdfBuf.toString('base64') }],
          }),
        }),
      );
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as {
        course: {
          id: string;
          sources: Array<{
            id: string;
            sha256: string;
            pages?: Array<{ page: number; kind: string }>;
          }>;
        };
      };
      cid = created.course.id;
      const pdfSrc = created.course.sources[0]!;
      const scanPage = (pdfSrc.pages ?? []).find((p) => p.kind === 'scanned')!;

      // Save valid VLM page artifact and build mock notes
      const vlmModel = PROVIDER_PRESETS.qwen.model;
      await svc.store.saveVlmPage(cid, {
        schemaVersion: SCHEMA_VERSION,
        sourceId: pdfSrc.id,
        page: scanPage.page,
        inputHash: computeVlmPageInputHash({
          sha256: pdfSrc.sha256,
          page: scanPage.page,
          hashModel: vlmModel,
          promptTag: 'lec',
        }),
        hashModel: vlmModel,
        providerModel: vlmModel,
        text: '扫描页 VLM 文本：泰勒展开余项。',
        createdAt: new Date().toISOString(),
      });
      await svc.startBuildJob(cid, {
        mode: 'full',
        useMock: true,
        mockVlm: false,
        awaitCompletion: true,
      });

      // 1. Cross-origin CSRF rejected with 403 FORBIDDEN_ORIGIN
      const csrfRes = await postCourseAction(
        new Request(`http://localhost/api/courses/${cid}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://evil.example',
          },
          body: JSON.stringify({ action: 'rechapterize_keep_vlm' }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(csrfRes.status).toBe(403);
      expect(((await csrfRes.json()) as { code?: string }).code).toBe('FORBIDDEN_ORIGIN');

      // 2. Demo course rejected with 400 READ_ONLY_COURSE
      const demoRes = await postCourseAction(
        new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'rechapterize_keep_vlm' }),
        }),
        { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
      );
      expect(demoRes.status).toBe(400);
      expect(((await demoRes.json()) as { code?: string }).code).toBe('READ_ONLY_COURSE');

      // 3. Normal rechapterize_keep_vlm succeeds, clears notes, preserves VLM cache
      const okRes = await postCourseAction(
        new Request(`http://localhost/api/courses/${cid}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'rechapterize_keep_vlm' }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(okRes.status).toBe(200);
      const okBody = (await okRes.json()) as {
        preservedVlmPages: number;
        estimate: { cachedVlmPages?: number; vlmPagesToProcess: number };
        chapters: Array<{ id: string }>;
      };
      expect(okBody.preservedVlmPages).toBe(1);
      expect(okBody.estimate.cachedVlmPages).toBe(1);
      expect(okBody.estimate.vlmPagesToProcess).toBe(0);
      expect(okBody.chapters.length).toBeGreaterThanOrEqual(2);

      // 4. COURSE_NOTES_READONLY_DEMO=1 returns 403 READONLY_DEMO
      process.env.COURSE_NOTES_READONLY_DEMO = '1';
      const roRes = await postCourseAction(
        new Request(`http://localhost/api/courses/${cid}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'rechapterize_keep_vlm' }),
        }),
        { params: Promise.resolve({ id: cid }) },
      );
      expect(roRes.status).toBe(403);
      expect(((await roRes.json()) as { code?: string }).code).toBe('READONLY_DEMO');
    } finally {
      if (prevReadonly === undefined) delete process.env.COURSE_NOTES_READONLY_DEMO;
      else process.env.COURSE_NOTES_READONLY_DEMO = prevReadonly;
      await putConfig(
        new Request('http://localhost/api/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            llm: null,
            vlm: null,
            profiles: [],
            activeProfileId: null,
          }),
        }),
      );
      if (cid) await svc.deleteCourse(cid).catch(() => undefined);
    }
  });
});
