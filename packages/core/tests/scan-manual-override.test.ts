import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CourseNotesService,
  DEMO_COURSE_ID,
  MANUAL_OVERRIDE_MAX_CHARS,
  ReadOnlyCourseError,
  SCHEMA_VERSION,
  ValidationError,
  buildSyntheticPdf,
  hydrateSegmentText,
} from '../src/index.js';

const tmpDirs: string[] = [];
const mkTmp = async () => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-scan-override-'));
  tmpDirs.push(d);
  return d;
};
afterEach(async () => {
  while (tmpDirs.length) {
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('Scanned Page Manual Text Override, Hash Invalidation, Precedence & Single-Chapter Regeneration', () => {
  it('lists missing scan pages, saves manual text, flips skipped-unreadable-scan chapter to pending, regenerates only that chapter with high confidence, and preserves override on re-ingest', async () => {
    const dir = await mkTmp();
    const ledgerPath = path.join(dir, 'ledger.jsonl');
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });

    const pdfBuf = buildSyntheticPdf({
      bookmarks: [
        { title: '第一章 正常文字章', page: 1, level: 0 },
        { title: '第二章 纯扫描手写章', page: 2, level: 0 },
      ],
      pages: [
        {
          lines: [
            { text: '第一章 正常文字章', size: 16, bold: true },
            { text: '连续函数在闭区间上有界且必取得最大值和最小值。', size: 11 },
          ],
        },
        { scanned: true },
      ],
    });

    const course = await svc.createCourse({
      title: '扫描页手动补录验收课',
      files: [{ name: 'with-scan.pdf', buffer: pdfBuf, contentMode: 'lecture' }],
    });
    const ing = await svc.ingestCourse(course.id);
    const pdfSrc = ing.course.sources[0]!;
    expect(ing.chapters).toHaveLength(2);

    // Pure-text build: Ch1 runs LLM, Ch2 skips LLM (skipped-unreadable-scan)
    const j1 = await svc.startBuildJob(course.id, {
      mode: 'full',
      useMock: true,
      mockOptions: { ledgerPath },
      awaitCompletion: true,
    });
    expect(j1.status).toBe('completed');
    const ch2Before = (await svc.getChapterDetail(course.id, 'ch_02'))!;
    expect(ch2Before.notes?.providerModel).toBe('skipped-unreadable-scan');
    expect(ch2Before.missingScanPages).toHaveLength(1);
    expect(ch2Before.missingScanPages[0]!.page).toBe(2);

    const ovBefore = (await svc.getCourseOverview(course.id))!;
    expect(ovBefore.chapters[0]!.notesStatus).toBe('ready');
    expect(ovBefore.chapters[1]!.notesStatus).toBe('ready');

    // Guardrails: reject Demo course, out-of-range page, and >20,000 char text
    await svc.ensureDemoCourse();
    await expect(
      svc.saveManualPageText(DEMO_COURSE_ID, { sourceId: 'src_demo_pdf', page: 6, text: 'test' }),
    ).rejects.toBeInstanceOf(ReadOnlyCourseError);
    await expect(
      svc.saveManualPageText(course.id, { sourceId: pdfSrc.id, page: 99, text: 'test' }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      svc.saveManualPageText(course.id, {
        sourceId: pdfSrc.id,
        page: 2,
        text: 'a'.repeat(MANUAL_OVERRIDE_MAX_CHARS + 1),
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    // Save manual override with CRLF & control char sanitization
    const saved = await svc.saveManualPageText(course.id, {
      sourceId: pdfSrc.id,
      page: 2,
      text: '第二章 格林公式\u0000\r\n闭曲线积分与二重积分的转化关系：\\oint Pdx + Qdy = \\iint (\\partial Q/\\partial x - \\partial P/\\partial y) dxdy。',
    });
    expect(saved.affectedChapterIds).toEqual(['ch_02']);
    expect(saved.remainingMissingPages).toHaveLength(0);
    expect(saved.course.sources[0]!.pages![1]!.ocrStatus).toBe('manual_override');
    expect(saved.course.scanWarnings).toHaveLength(0);

    // P0-2: Ch2 immediately flips from 'ready' (skipped-unreadable-scan) to 'pending', while Ch1 stays 'ready'!
    const ovAfterOverride = (await svc.getCourseOverview(course.id))!;
    expect(ovAfterOverride.chapters[0]!.notesStatus).toBe('ready');
    expect(ovAfterOverride.chapters[1]!.notesStatus).toBe('pending');

    // One-click single-chapter regeneration runs ONLY Ch2 (Ch1 NOT called!)
    const regenJob = await svc.regenerateChapter(course.id, 'ch_02', {
      useMock: true,
      mockOptions: { ledgerPath },
      awaitCompletion: true,
    });
    expect(regenJob.status).toBe('completed');
    expect(regenJob.targetChapterIds).toEqual(['ch_02']);

    const ch2After = (await svc.getChapterDetail(course.id, 'ch_02'))!;
    expect(ch2After.notes?.providerModel).not.toBe('skipped-unreadable-scan');
    expect(ch2After.notes?.summary.keyTakeaways[0]?.confidence).toBe('high');
    expect(ch2After.notes?.summary.keyTakeaways[0]?.citations[0]?.page).toBe(2);
    expect(ch2After.manualOverrides).toHaveLength(1);
    expect(ch2After.manualOverrides[0]!.text).not.toContain('\u0000');

    // P0-3: Even if a stale VLM cache exists on disk, manual override takes precedence & chapter stays 'ready'
    await svc.store.saveVlmPage(course.id, {
      schemaVersion: SCHEMA_VERSION,
      inputHash: 'stale_vlm',
      sourceId: pdfSrc.id,
      page: 2,
      providerModel: 'mock-vlm',
      text: 'OLD STALE VLM TEXT',
      createdAt: new Date().toISOString(),
    });
    const hyd = hydrateSegmentText({
      segment: ch2After.pdfSegments[0]!,
      pageMeta: saved.course.sources[0]!.pages![1],
      vlmArtifact: await svc.store.loadVlmPage(course.id, pdfSrc.id, 2),
      manualOverride: ch2After.manualOverrides[0],
      allowVlm: true,
    });
    expect(hyd.source).toBe('manual');
    expect(hyd.segment.text).not.toContain('OLD STALE VLM TEXT');

    const ovFinal = (await svc.getCourseOverview(course.id))!;
    expect(ovFinal.chapters[1]!.notesStatus).toBe('ready');

    // P0-1: Re-running ingestCourse preserves manual override text & keeps chapter IDs unchanged
    const reIng = await svc.ingestCourse(course.id);
    expect(reIng.chapters.map((c) => c.id)).toEqual(['ch_01', 'ch_02']);
    expect(reIng.course.sources[0]!.pages![1]!.ocrStatus).toBe('manual_override');
    expect(await svc.getMissingScanPages(course.id)).toHaveLength(0);

    // Clearing manual override restores scan state and warning
    const cleared = await svc.saveManualPageText(course.id, {
      sourceId: pdfSrc.id,
      page: 2,
      text: '',
    });
    expect(cleared.remainingMissingPages).toHaveLength(1);
    expect(cleared.course.sources[0]!.pages![1]!.ocrStatus).toBe('skipped_no_vlm');
  });
});
