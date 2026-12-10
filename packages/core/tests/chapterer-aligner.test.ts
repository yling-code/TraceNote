import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  alignChaptersWithTranscripts,
  buildChapterRefContext,
  buildSyntheticPdf,
  chapterizeCourse,
  parsePdfFile,
  parseTextContent,
  validateSupplements,
  type Segment,
  type Source,
} from '../src/index.js';
import {
  createOffTopicTranscriptSrt,
  createSynthetic20PagePdf,
  createSynthetic30MinTranscriptSrt,
} from './fixtures/synthetic-course.js';

const tmpDirs: string[] = [];
const mkTmp = async () => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-ch-'));
  tmpDirs.push(d);
  return d;
};
afterEach(async () => {
  while (tmpDirs.length)
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
});

const mkPdfSrc = (id: string, p: Awaited<ReturnType<typeof parsePdfFile>>): Source => ({
  id,
  courseId: 'c',
  order: 0,
  kind: 'pdf',
  name: `${id}.pdf`,
  relativePath: `raw/${id}.pdf`,
  byteSize: 100,
  sha256: id,
  pageCount: p.pageCount,
  pages: p.pages,
  outline: p.outline,
  charCount: p.charCount,
  createdAt: new Date().toISOString(),
});
const mkTrSrc = (id: string, p: ReturnType<typeof parseTextContent>): Source => ({
  id,
  courseId: 'c',
  order: 1,
  kind: 'srt',
  name: `${id}.srt`,
  relativePath: `raw/${id}.srt`,
  byteSize: 100,
  sha256: id,
  hasTimestamps: true,
  durationSec: p.durationSec,
  paragraphCount: p.paragraphCount,
  charCount: p.charCount,
  createdAt: new Date().toISOString(),
});

describe('Chapterer (outline priority, oversized splitting, transcript TextTiling)', () => {
  it('uses PDF outline bookmarks first and enforces maxChapterChars by splitting via sub-bookmarks', async () => {
    const dir = await mkTmp();
    const bodyLines = Array.from({ length: 16 }, (_, i) => ({
      text: `第${i + 1}条：特征值与特征向量在线性变换对角化过程中起到核心决定作用。`,
      size: 10,
    }));
    const p = path.join(dir, 'oversized.pdf');
    await fs.writeFile(
      p,
      buildSyntheticPdf({
        bookmarks: [
          { title: '第一章 矩阵与对角化', page: 1, level: 0 },
          { title: '1.1 特征值定义', page: 1, level: 1 },
          { title: '1.2 相似对角化', page: 3, level: 1 },
        ],
        pages: [
          { lines: [{ text: '1.1 特征值定义', size: 15 }, ...bodyLines] },
          { lines: bodyLines },
          { lines: [{ text: '1.2 相似对角化', size: 15 }, ...bodyLines] },
          { lines: bodyLines },
        ],
      }),
    );
    const parsed = await parsePdfFile(p, 'src_1', 'oversized.pdf', false);
    const chapters = chapterizeCourse({
      courseId: 'c',
      sources: [mkPdfSrc('src_1', parsed)],
      segmentsBySource: new Map([['src_1', parsed.segments]]),
      scanWarnings: [],
      maxChapterChars: 1200,
    });
    expect(chapters).toHaveLength(2);
    expect(chapters[0]!.parentTitle).toBe('第一章 矩阵与对角化');
    expect(chapters[0]!.title).toBe('1.1 特征值定义');
    expect(chapters[0]!.level).toBe(1);
    expect(chapters[1]!.title).toBe('1.2 相似对角化');
  });

  it('chunks transcript-only courses deterministically into multiple chapters', () => {
    const parsed = parseTextContent(createSynthetic30MinTranscriptSrt(), 'srt', 'src_tr');
    const chapters = chapterizeCourse({
      courseId: 'c',
      sources: [mkTrSrc('src_tr', parsed)],
      segmentsBySource: new Map([['src_tr', parsed.segments]]),
      scanWarnings: [],
    });
    expect(chapters.length).toBeGreaterThanOrEqual(4);
    expect(chapters.every((c) => c.alignment === null && c.transcriptSegmentIds.length > 0)).toBe(
      true,
    );
  });
});

describe('Falsifiable cross-modal alignment & oral supplement novelty check', () => {
  it('aligns matching 30-min transcript to 6 PDF chapters with evidence, drops off-topic transcript, and filters duplicate/ungrounded supplements', async () => {
    const dir = await mkTmp();
    const pdfPath = path.join(dir, '20p.pdf');
    await fs.writeFile(pdfPath, createSynthetic20PagePdf());
    const parsedPdf = await parsePdfFile(pdfPath, 'src_pdf', '20p.pdf', false);
    const parsedGood = parseTextContent(createSynthetic30MinTranscriptSrt(), 'srt', 'src_srt');
    const parsedBad = parseTextContent(createOffTopicTranscriptSrt(), 'srt', 'src_bad');
    const pdfSrc = mkPdfSrc('src_pdf', parsedPdf);

    const base = chapterizeCourse({
      courseId: 'c',
      sources: [pdfSrc],
      segmentsBySource: new Map([['src_pdf', parsedPdf.segments]]),
      scanWarnings: parsedPdf.warnings,
    });
    expect(base).toHaveLength(6);

    const alignedGood = alignChaptersWithTranscripts({
      chapters: base,
      sources: [pdfSrc, mkTrSrc('src_srt', parsedGood)],
      segmentsBySource: new Map<string, Segment[]>([
        ['src_pdf', parsedPdf.segments],
        ['src_srt', parsedGood.segments],
      ]),
    });
    expect(alignedGood.filter((c) => c.alignment !== null).length).toBeGreaterThanOrEqual(5);
    for (const ch of alignedGood) {
      if (ch.alignment) {
        expect(ch.alignment.matchedKeywords.length).toBeGreaterThanOrEqual(1);
        expect(ch.alignment.score).toBeGreaterThanOrEqual(0.22);
        expect(ch.alignment.timeRange).toBeDefined();
      }
    }

    // Off-topic transcript -> strictly dropped (alignment: null)
    const alignedBad = alignChaptersWithTranscripts({
      chapters: base,
      sources: [pdfSrc, mkTrSrc('src_bad', parsedBad)],
      segmentsBySource: new Map<string, Segment[]>([
        ['src_pdf', parsedPdf.segments],
        ['src_bad', parsedBad.segments],
      ]),
    });
    expect(
      alignedBad.every((c) => c.alignment === null && c.transcriptSegmentIds.length === 0),
    ).toBe(true);

    // Oral supplement filter: drops PDF-only refs AND slide-paraphrasing duplicates
    const ch1 = alignedGood[0]!;
    const segMap = new Map([...parsedPdf.segments, ...parsedGood.segments].map((s) => [s.id, s]));
    const ctx = buildChapterRefContext({
      chapter: ch1,
      modality: 'mixed',
      pureTextMode: true,
      sources: [pdfSrc, mkTrSrc('src_srt', parsedGood)],
      segmentMap: segMap,
    });
    const filtered = validateSupplements(
      [
        {
          title: '考场实战判断法',
          content: '老师口头传授：遇到连加求和先看夹逼，遇到递推公式优先单调有界。',
          refs: [ctx.transcriptRefs[0]!],
        },
        { title: '伪造口头补充', content: '没有逐字稿来源的臆造补充内容。', refs: ['P1'] },
        {
          title: '复述讲义原文',
          content:
            '第一类间断点含可去间断点与跳跃间断点；第二类含无穷间断点与震荡间断点。零点定理与介值定理保证闭区间连续函数取遍端点间一切中间值。',
          refs: [ctx.transcriptRefs[0]!],
        },
      ],
      ctx,
    );
    expect(filtered).toHaveLength(1);
    expect(filtered[0]!.title).toBe('考场实战判断法');
    expect(filtered[0]!.evidence.matchedKeywords.length).toBeGreaterThan(0);
  });
});
