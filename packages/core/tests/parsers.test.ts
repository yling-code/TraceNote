import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FORMULA_DENSE_WARNING_TEXT,
  PdftoppmMissingError,
  SCAN_PAGE_WARNING_TEXT,
  checkPdftoppmAvailable,
  parsePdfFile,
  parseTextContent,
  renderPdfPageToPng,
} from '../src/index.js';
import {
  SAMPLE_FEISHU_PASTED_TRANSCRIPT,
  createSynthetic20PagePdf,
  createSynthetic30MinTranscriptSrt,
} from './fixtures/synthetic-course.js';

const tmpDirs: string[] = [];

async function makeTmpDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-parse-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tmpDirs.length > 0) {
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('PDF parser, scan/formula detection, and pure-text fallback', () => {
  it('extracts bookmarks, CJK text, detects scanned & formula-dense pages, and attaches pure-text warnings', async () => {
    const dir = await makeTmpDir();
    const pdfPath = path.join(dir, 'synthetic-20p.pdf');
    await fs.writeFile(pdfPath, createSynthetic20PagePdf());

    const parsed = await parsePdfFile(pdfPath, 'src_pdf_1', 'synthetic-20p.pdf', false);
    expect(parsed.pageCount).toBe(20);
    expect(parsed.outline).toHaveLength(6);
    expect(parsed.outline[0]).toEqual({ title: '第一章 数列极限与函数连续性', page: 1, level: 0 });
    expect(parsed.outline[5]).toEqual({ title: '第六章 常微分方程与无穷级数', page: 18, level: 0 });

    // Page 1 is normal text containing Chinese & English
    expect(parsed.pages[0]!.kind).toBe('text');
    expect(parsed.segments[0]!.text).toContain('数列极限');

    // Page 12 is formula_dense (embedded formula images + formula expressions)
    expect(parsed.pages[11]!.kind).toBe('formula_dense');
    expect(parsed.pages[11]!.warning).toBe(FORMULA_DENSE_WARNING_TEXT);

    // Page 16 & Page 20 are scanned (0 chars + raster Image XObject)
    expect(parsed.pages[15]!.kind).toBe('scanned');
    expect(parsed.pages[15]!.ocrStatus).toBe('skipped_no_vlm');
    expect(parsed.pages[15]!.warning).toBe(SCAN_PAGE_WARNING_TEXT);
    expect(parsed.pages[19]!.kind).toBe('scanned');

    const scanWarns = parsed.warnings.filter((w) => w.kind === 'scanned');
    expect(scanWarns.map((w) => w.page)).toEqual([16, 20]);
    expect(scanWarns[0]!.message).toContain(SCAN_PAGE_WARNING_TEXT);
  });

  it('throws clear Chinese install instructions when pdftoppm is missing', async () => {
    const dir = await makeTmpDir();
    const pdfPath = path.join(dir, 'synthetic-20p.pdf');
    await fs.writeFile(pdfPath, createSynthetic20PagePdf());

    const available = await checkPdftoppmAvailable('nonexistent-pdftoppm-binary-xyz');
    expect(available).toBe(false);

    await expect(
      renderPdfPageToPng(pdfPath, 16, { binaryPath: 'nonexistent-pdftoppm-binary-xyz' }),
    ).rejects.toThrow(PdftoppmMissingError);

    try {
      await renderPdfPageToPng(pdfPath, 16, { binaryPath: 'nonexistent-pdftoppm-binary-xyz' });
    } catch (err) {
      expect(String(err)).toContain('poppler-utils');
      expect(String(err)).toContain('纯文本模式');
    }
  });
});

describe('Subtitle & text parsers (SRT/VTT/MD/pasted Feishu)', () => {
  it('parses SRT, VTT, Markdown paragraphs (§N), and pasted Feishu timestamped text', () => {
    const srt = parseTextContent(createSynthetic30MinTranscriptSrt(), 'srt', 'src_srt');
    expect(srt.hasTimestamps).toBe(true);
    expect(srt.segments.length).toBeGreaterThanOrEqual(18);
    expect(srt.durationSec).toBeGreaterThanOrEqual(1800);

    const vtt = parseTextContent(
      'WEBVTT\n\n00:00:02.000 --> 00:00:10.500\n<b>微积分</b>基本定理简介\n\n00:00:11.000 --> 00:00:20.000\n牛顿莱布尼茨公式',
      'vtt',
      'src_vtt',
    );
    expect(vtt.hasTimestamps).toBe(true);
    expect(vtt.segments).toHaveLength(2);
    expect(vtt.segments[0]!.text).toBe('微积分基本定理简介');

    const feishu = parseTextContent(SAMPLE_FEISHU_PASTED_TRANSCRIPT, 'pasted_text', 'src_paste');
    expect(feishu.hasTimestamps).toBe(true);
    expect(feishu.segments).toHaveLength(3);
    expect(feishu.segments[0]!.startSec).toBe(8);
    expect(feishu.segments[1]!.startSec).toBe(85);
    expect(feishu.segments[2]!.startSec).toBe(190);

    const md = parseTextContent(
      '# 第一章 概论\n\n这是第一段正文内容。\n\n## 1.1 背景\n\n这是第二段正文内容。',
      'md',
      'src_md',
    );
    expect(md.hasTimestamps).toBe(false);
    expect(md.segments[0]!.kind).toBe('text_paragraph');
    expect(md.segments[0]!.paragraphIndex).toBe(1);
    expect(md.segments[0]!.headingCandidates).toEqual(['第一章 概论']);
  });
});
