import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CourseLockedError,
  CourseNotesService,
  DEMO_COURSE_ID,
  MAX_XML_ATTRS_PER_ELEMENT,
  MAX_XML_NODES,
  ReadOnlyCourseError,
  ReadOnlyDemoError,
  ValidationError,
  buildSyntheticPdf,
  chapterizeCourse,
  classifySourceExercisePages,
  computeStudyAnalytics,
  crc32Buffer,
  extractAnswerKeyEntriesFromPages,
  filterQuestionsByMistakeTag,
  formatCitationLabel,
  isImageDimensionWithinLimits,
  isMaskedApiKey,
  openZipArchive,
  parseCitationLabel,
  parsePptxFile,
  parseXmlTree,
  readImageDimensions,
  summarizeMistakeTags,
  writeZipArchiveToFile,
  type ModelProfile,
  type ProviderConfig,
  type Segment,
  type Source,
  type ZipWriteEntry,
} from '../src/index.js';

const tmpDirs: string[] = [];

async function makeTmpDir(prefix = 'cn-v07-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tmpDirs.length > 0) {
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

/** Build a valid PNG buffer of configurable dimensions (64x64 non-uniform yields > 2 KiB; 1x1 yields ~68 B). */
function makeValidPng(width: number, height: number, noisy = true): Buffer {
  const rawRows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.allocUnsafe(1 + width * 4);
    row[0] = 0; // filter None
    for (let x = 0; x < width; x++) {
      const off = 1 + x * 4;
      if (noisy) {
        row[off] = (x * 37 + y * 17) & 0xff;
        row[off + 1] = (x * 73 + y * 41) & 0xff;
        row[off + 2] = (x * 19 + y * 97 + ((x ^ y) << 2)) & 0xff;
        row[off + 3] = 255;
      } else {
        row[off] = 255;
        row[off + 1] = 255;
        row[off + 2] = 255;
        row[off + 3] = 255;
      }
    }
    rawRows.push(row);
  }
  const idatData = zlib.deflateSync(Buffer.concat(rawRows), { level: noisy ? 0 : 9 });
  const makeChunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32Buffer(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idatData),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

interface SyntheticSlideSpec {
  /** Underlying XML filename index (e.g. 1..10) to verify <p:sldIdLst> playback order vs string sort. */
  fileNum: number;
  title?: string;
  paragraphs?: Array<{ text: string; lvl?: number; bullet?: boolean; cdata?: boolean }>;
  ommlXml?: string;
  table?: string[][];
  notes?: string;
  images?: Array<{
    mediaName: string;
    bytes: Buffer;
    external?: boolean;
  }>;
  extraRelTarget?: { id: string; type: string; target: string; targetMode?: string };
}

async function writeSyntheticPptx(outPath: string, slides: SyntheticSlideSpec[]): Promise<void> {
  const entries: ZipWriteEntry[] = [
    {
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>`,
    },
  ];
  const sldIdsXml: string[] = [];
  const presRelsXml: string[] = [];
  const writtenMedia = new Set<string>();

  slides.forEach((s, idx) => {
    const rId = `rId${idx + 1}`;
    const sldId = 256 + idx;
    const slideRelTarget = `slides/slide${s.fileNum}.xml`;
    sldIdsXml.push(`<p:sldId id="${sldId}" r:id="${rId}"/>`);
    presRelsXml.push(
      `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="${slideRelTarget}"/>`,
    );

    const shapesXml: string[] = [];
    if (s.title) {
      shapesXml.push(
        `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${s.title}</a:t></a:r></a:p></p:txBody></p:sp>`,
      );
    }

    // Add a footer/slide-number placeholder to ensure parser skips it
    shapesXml.push(
      `<p:sp><p:nvSpPr><p:cNvPr id="99" name="Slide Number"/><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${idx + 1}</a:t></a:r></a:p></p:txBody></p:sp>`,
    );

    if (s.paragraphs?.length || s.ommlXml) {
      const pItems: string[] = [];
      for (const para of s.paragraphs ?? []) {
        const lvlAttr = para.lvl !== undefined ? ` lvl="${para.lvl}"` : '';
        const buXml = para.bullet ? '<a:buChar char="•"/>' : '';
        const pPr = lvlAttr || buXml ? `<a:pPr${lvlAttr}>${buXml}</a:pPr>` : '';
        const textNode = para.cdata ? `<![CDATA[${para.text}]]>` : para.text;
        pItems.push(`<a:p>${pPr}<a:r><a:t>${textNode}</a:t></a:r></a:p>`);
      }
      if (s.ommlXml) {
        pItems.push(`<a:p><a14:m>${s.ommlXml}</a14:m></a:p>`);
      }
      shapesXml.push(
        `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody>${pItems.join('')}</p:txBody></p:sp>`,
      );
    }

    if (s.table?.length) {
      const rowsXml = s.table
        .map(
          (row) =>
            `<a:tr>${row.map((cell) => `<a:tc><a:txBody><a:p><a:r><a:t>${cell}</a:t></a:r></a:p></a:txBody></a:tc>`).join('')}</a:tr>`,
        )
        .join('');
      shapesXml.push(
        `<p:graphicFrame><a:graphic><a:graphicData><a:tbl>${rowsXml}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`,
      );
    }

    const slideRels: string[] = [];
    let relSeq = 1;

    if (s.notes) {
      const notesRelId = `rId${relSeq++}`;
      const notesFile = `notesSlide${s.fileNum}.xml`;
      slideRels.push(
        `<Relationship Id="${notesRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/${notesFile}"/>`,
      );
      entries.push({
        name: `ppt/notesSlides/${notesFile}`,
        data: `<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${idx + 1}</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${s.notes}</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:notes>`,
      });
    }

    for (const img of s.images ?? []) {
      const imgRelId = `rId${relSeq++}`;
      if (img.external) {
        slideRels.push(
          `<Relationship Id="${imgRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${img.mediaName}" TargetMode="External"/>`,
        );
        shapesXml.push(`<p:pic><p:blipFill><a:blip r:link="${imgRelId}"/></p:blipFill></p:pic>`);
      } else {
        const mediaPath = `ppt/media/${img.mediaName}`;
        if (!writtenMedia.has(mediaPath)) {
          writtenMedia.add(mediaPath);
          entries.push({ name: mediaPath, data: img.bytes, compress: false });
        }
        slideRels.push(
          `<Relationship Id="${imgRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${img.mediaName}"/>`,
        );
        shapesXml.push(`<p:pic><p:blipFill><a:blip r:embed="${imgRelId}"/></p:blipFill></p:pic>`);
      }
    }

    if (s.extraRelTarget) {
      const modeAttr = s.extraRelTarget.targetMode
        ? ` TargetMode="${s.extraRelTarget.targetMode}"`
        : '';
      slideRels.push(
        `<Relationship Id="${s.extraRelTarget.id}" Type="${s.extraRelTarget.type}" Target="${s.extraRelTarget.target}"${modeAttr}/>`,
      );
    }

    entries.push({
      name: `ppt/${slideRelTarget}`,
      data: `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main">
  <p:cSld><p:spTree>${shapesXml.join('')}</p:spTree></p:cSld>
</p:sld>`,
    });

    if (slideRels.length > 0) {
      entries.push({
        name: `ppt/slides/_rels/slide${s.fileNum}.xml.rels`,
        data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${slideRels.join('')}</Relationships>`,
      });
    }
  });

  entries.push({
    name: 'ppt/presentation.xml',
    data: `<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>${sldIdsXml.join('')}</p:sldIdLst>
</p:presentation>`,
  });
  entries.push({
    name: 'ppt/_rels/presentation.xml.rels',
    data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRelsXml.join('')}</Relationships>`,
  });

  await writeZipArchiveToFile(outPath, entries);
}

function makeProvider(
  overrides: Partial<ProviderConfig> & { baseUrl: string; apiKey: string; model: string },
): ProviderConfig {
  return {
    preset: 'custom',
    supportsVision: false,
    jsonMode: 'json_object',
    maxOutputTokens: 6144,
    timeoutMs: 15_000,
    concurrency: 2,
    pricing: {
      inputPerMTok: 2,
      outputPerMTok: 8,
      imagePerPage: 0.015,
      currency: 'CNY',
      charsPerToken: 1.6,
    },
    ...overrides,
  };
}

describe('v0.7.0 Phase 1A: native PPTX engine, demo dismiss/pin/archive, model profiles & mistake tags', () => {
  it('parses 10-slide synthetic .pptx in exact sldIdLst order with tables, OMML math, entities/CDATA, speaker notes, media filtering, scanned VLM without pdftoppm, bridge & bundle roundtrip', async () => {
    const dir = await makeTmpDir('cn-v07-pptx-');
    const dataDir = path.join(dir, 'data');
    const svc = new CourseNotesService({ dataDir });

    const bigPng = makeValidPng(48, 48, true);
    expect(bigPng.length).toBeGreaterThan(2048);
    const tinyIconPng = makeValidPng(1, 1, false);
    expect(tinyIconPng.length).toBeLessThan(1024);
    const fakeSvg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      'utf8',
    );

    const pptxPath = path.join(dir, 'signals-deck.pptx');
    const slides: SyntheticSlideSpec[] = [
      // Slide 1: Cover / TOC front-matter (should be skipped by chapterer!)
      {
        fileNum: 1,
        title: '目录',
        paragraphs: [{ text: '课程大纲与授课教师简介' }, { text: '第一章 傅里叶变换基础' }],
      },
      // Slide 2: Chapter 1 with entities, CDATA, list hierarchy, OMML math & speaker notes
      {
        fileNum: 2,
        title: '第一章 傅里叶变换与频谱分析',
        paragraphs: [
          {
            text: '周期信号满足 Dirichlet 条件：&lt;a &amp; b&gt; 且符号 &#x2211; 存在。',
            lvl: 0,
            bullet: true,
          },
          { text: '原样 CDATA 片段: x < y & z', lvl: 1, bullet: true, cdata: true },
        ],
        ommlXml: `<m:oMathPara><m:oMath><m:r><m:t>F(</m:t></m:r><m:r><m:t>ω</m:t></m:r><m:r><m:t>)=</m:t></m:r><m:nary><m:naryPr><m:chr m:val="∫"/></m:naryPr><m:sub><m:r><m:t>-∞</m:t></m:r></m:sub><m:sup><m:r><m:t>∞</m:t></m:r></m:sup><m:e><m:f><m:num><m:r><m:t>f(t)</m:t></m:r></m:num><m:den><m:r><m:t>2π</m:t></m:r></m:den></m:f></m:e></m:nary></m:oMath></m:oMathPara>`,
        notes: '老师口头提示：考试必考频移性质与卷积定理，务必区分正反变换系数。',
        images: [
          { mediaName: 'diagram-valid.png', bytes: bigPng },
          { mediaName: 'tiny-bullet.png', bytes: tinyIconPng },
          { mediaName: 'evil.svg', bytes: fakeSvg },
          { mediaName: 'https://evil.example/tracker.svg', bytes: Buffer.alloc(0), external: true },
        ],
      },
      // Slide 3: Table slide
      {
        fileNum: 3,
        title: '常见变换对汇总表',
        table: [
          ['时域信号', '频域变换', '备注'],
          ['δ(t)', '1', '冲激信号全频谱'],
          ['u(t)', 'πδ(ω)+1/(jω)', '含直流分量'],
        ],
      },
      // Slide 4..8: Chapter 1 & Chapter 2 content
      {
        fileNum: 4,
        title: '卷积定理推导',
        paragraphs: [{ text: '时域卷积对应频域乘积，频域卷积对应时域乘积除以 2π。' }],
      },
      {
        fileNum: 5,
        title: '采样定理与混叠现象',
        paragraphs: [{ text: '当采样频率大于最高频率两倍时可无失真恢复原连续信号。' }],
      },
      {
        fileNum: 6,
        title: '第二章 拉普拉斯变换与系统函数',
        paragraphs: [{ text: '拉普拉斯变换收敛域 ROC 决定系统因果性与稳定性。' }],
      },
      {
        fileNum: 7,
        title: '零极点分布与稳定性判据',
        paragraphs: [{ text: '因果系统稳定的充要条件是全部极点位于 s 左半平面。' }],
      },
      // Slide 8: Pure-image screenshot slide (<25 body chars + valid embedded PNG >= 1 KiB -> scanned!)
      {
        fileNum: 8,
        paragraphs: [{ text: '图8' }],
        images: [{ mediaName: 'blackboard-scan.png', bytes: bigPng }],
      },
      // Slide 9: Normal slide
      {
        fileNum: 9,
        title: '终值定理与初值定理',
        paragraphs: [{ text: '使用终值定理前必须先检验 sF(s) 极点均位于左半开平面。' }],
      },
      // Slide 10 (fileNum=10): MUST stay at page 10, NOT sorted before slide2.xml!
      {
        fileNum: 10,
        title: '第十页 综合总结与考前清单',
        paragraphs: [
          { text: '第十页正文标记 SLIDE_TEN_FINAL_MARKER，用于验证严格按 sldIdLst 顺序解析。' },
        ],
      },
    ];
    await writeSyntheticPptx(pptxPath, slides);

    try {
      // Configure nonexistent pdftoppmPath so ANY accidental pdftoppm call would fail immediately!
      await svc.saveConfig({
        pdftoppmPath: path.join(dir, 'definitely-missing-pdftoppm-bin'),
        llm: null,
        vlm: null,
      });

      const created = await svc.createCourse({
        title: '信号与系统 PPTX 课件',
        files: [{ name: 'signals-deck.pptx', filePath: pptxPath }],
      });
      expect(created.sources).toHaveLength(1);
      expect(created.sources[0]!.kind).toBe('pptx');

      const ing = await svc.ingestCourse(created.id);
      const src = ing.course.sources[0]!;
      expect(src.pageCount).toBe(10);
      expect(ing.estimate.totalPdfPages).toBe(10);
      expect(ing.estimate.detectedScanPages).toBe(1);

      const { segments } = await svc.getSourceSegments(created.id, src.id);
      expect(segments).toHaveLength(10);
      // Slide 1..10 true order (slide10 is page 10, slide2 is page 2)
      expect(segments[1]!.page).toBe(2);
      expect(segments[1]!.slideTitle).toBe('第一章 傅里叶变换与频谱分析');
      expect(segments[9]!.page).toBe(10);
      expect(segments[9]!.text).toContain('SLIDE_TEN_FINAL_MARKER');

      // Entities, CDATA, list indent, OMML math, speaker notes
      expect(segments[1]!.text).toContain('<a & b>');
      expect(segments[1]!.text).toContain('∑');
      expect(segments[1]!.text).toContain('x < y & z');
      expect(segments[1]!.text).toContain('  - 原样 CDATA 片段');
      expect(segments[1]!.text).toContain('\\int');
      expect(segments[1]!.text).toContain('\\frac{f(t)}{2π}');
      expect(segments[1]!.speakerNotes).toContain('考试必考频移性质与卷积定理');
      expect(segments[1]!.text).toContain('[演讲者备注]');

      // Media filtering: bigPng kept, tinyIconPng (<1 KiB) + SVG + external rejected
      expect(segments[1]!.slideImageIds).toHaveLength(1);
      const imgId = segments[1]!.slideImageIds![0]!;
      const mediaFound = await svc.getSlideMediaPath(created.id, src.id, imgId);
      expect(mediaFound?.mimeType).toBe('image/png');
      expect(mediaFound?.byteSize).toBe(bigPng.length);

      // Table rendered as Markdown
      expect(segments[2]!.text).toContain('| 时域信号 | 频域变换 | 备注 |');
      expect(segments[2]!.text).toContain('| --- | --- | --- |');
      expect(segments[2]!.text).toContain('| δ(t) | 1 | 冲激信号全频谱 |');

      // Pure-image screenshot slide detected as scanned
      expect(segments[7]!.page).toBe(8);
      expect(segments[7]!.pageKind).toBe('scanned');
      expect(segments[7]!.slideImageIds).toHaveLength(1);

      // Front-matter cover slide 1 ("目录") skipped by chapterer!
      expect(ing.chapters.length).toBeGreaterThanOrEqual(2);
      expect(ing.chapters[0]!.pageStart).toBe(2);
      expect(ing.chapters.some((c) => c.title.includes('目录'))).toBe(false);

      // Agent Bridge exposes slide-media path directly for scanned PPTX slide WITHOUT pdftoppm!
      const bridgeTasks = await svc.listBridgeTasks(created.id);
      const vlmTask = bridgeTasks.tasks.find((t) => t.kind === 'vlm_page' && t.page === 8);
      expect(vlmTask).toBeDefined();
      const exportedVlm = await svc.exportBridgeTask(created.id, vlmTask!.taskId, {
        renderPng: true,
      });
      expect(exportedVlm.imagePaths).toHaveLength(1);
      expect(exportedVlm.imagePaths[0]).toContain('slide-media');
      expect(exportedVlm.warnings.some((w) => w.includes('poppler-utils'))).toBe(false);

      // Stage 1 VLM build on PPTX scanned slide WITHOUT pdftoppm (mockVlm: true)!
      const ledgerPath = path.join(dir, 'vlm-ledger.jsonl');
      const job = await svc.startBuildJob(created.id, {
        mode: 'full',
        useMock: true,
        mockVlm: true,
        mockOptions: { ledgerPath },
        awaitCompletion: true,
      });
      expect(job.status).toBe('completed');
      const vlmStage = job.stages.find((s) => s.stage === 'vlm_ocr');
      expect(vlmStage?.status).toBe('completed');
      expect(vlmStage?.completedUnits).toBe(1);

      // Verify VLM artifact persisted & citations use `ppt:p*` label with kind='pptx'
      const vlmCached = await svc.store.loadVlmPage(created.id, src.id, 8);
      expect(vlmCached?.text).toContain('[VLM 识图 p8]');
      const chDetail = await svc.getChapterDetail(created.id, ing.chapters[0]!.id);
      const allCites = chDetail!.notes!.summary.keyTakeaways.flatMap((k) => k.citations);
      expect(allCites.some((c) => c.kind === 'pptx' && /^ppt:p\d+$/.test(c.label))).toBe(true);
      expect(formatCitationLabel({ kind: 'pptx', page: 3 })).toBe('ppt:p3');
      expect(formatCitationLabel({ kind: 'pptx', page: 3 }, '高等数学.pptx')).toBe(
        'ppt:高等数学·p3',
      );
      expect(parseCitationLabel('ppt:p3')).toEqual({ kind: 'pptx', page: 3 });
      expect(parseCitationLabel('ppt:高等数学·p3')).toEqual({
        kind: 'pptx',
        page: 3,
        sourcePrefix: '高等数学',
      });

      // Search & formula handbook work seamlessly on PPTX course
      const searchRes = await svc.searchCourse(created.id, '拉普拉斯');
      expect(searchRes.totalHits).toBeGreaterThan(0);

      // Append a second PDF + transcript into the SAME PPTX course (mixed courseware + multi-deck label)
      const extraPdfBuf = buildSyntheticPdf({
        pages: [{ lines: [{ text: '第三章 离散时间系统与 Z 变换性质。', size: 12 }] }],
      });
      const appended = await svc.appendSourcesToCourse(created.id, {
        files: [
          { name: 'z-transform.pdf', buffer: extraPdfBuf },
          {
            name: 'lecture.srt',
            content:
              '1\n00:00:10,000 --> 00:00:25,000\n今天重点讲离散时间系统与 Z 变换收敛域性质。\n',
          },
        ],
      });
      expect(appended.course.modality).toBe('mixed');
      expect(appended.addedSources).toHaveLength(2);
      expect(appended.addedChapters.length).toBeGreaterThanOrEqual(1);

      // Course bundle (.tracenote.zip) packages & re-imports artifacts/slide-media/ safely
      const exportedBundle = await svc.exportCourseBundle(created.id);
      try {
        const imported = await svc.importCourseBundle(exportedBundle.tempZipPath);
        const importedSlideSrc = imported.course.sources.find((s) => s.kind === 'pptx')!;
        const importedMedia = await svc.getSlideMediaPath(
          imported.course.id,
          importedSlideSrc.id,
          imgId,
        );
        expect(importedMedia?.mimeType).toBe('image/png');
        expect(importedMedia?.byteSize).toBe(bigPng.length);
      } finally {
        await exportedBundle.cleanup();
      }
    } finally {
      await svc.saveConfig({
        llm: null,
        vlm: null,
        pdftoppmPath: '',
        profiles: [],
        activeProfileId: undefined,
        demoDismissed: false,
      });
    }
  });

  it('blocks Zip Slip (entry & rels traversal) and rejects legacy .ppt by suffix or OLE2 magic D0 CF 11 E0', async () => {
    const dir = await makeTmpDir('cn-v07-sec-');
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });

    // 1. Legacy .ppt by extension
    await expect(
      svc.createCourse({
        title: '老版PPT',
        files: [{ name: 'old-deck.ppt', buffer: Buffer.from('dummy') }],
      }),
    ).rejects.toSatisfy(
      (e: unknown) => e instanceof ValidationError && e.message.includes('2003 老版 .ppt'),
    );

    // 2. Legacy OLE2 binary magic D0 CF 11 E0 even when renamed to .pptx
    const ole2Buf = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00]);
    await expect(
      svc.createCourse({
        title: '伪装后缀老版PPT',
        files: [{ name: 'renamed-old.pptx', buffer: ole2Buf }],
      }),
    ).rejects.toSatisfy(
      (e: unknown) => e instanceof ValidationError && e.message.includes('2003 老版 .ppt'),
    );

    // Direct parser call on OLE2 file also rejects cleanly
    const ole2Path = path.join(dir, 'ole2.pptx');
    await fs.writeFile(ole2Path, ole2Buf);
    await expect(parsePptxFile(ole2Path, 'src_x', 'ole2.pptx', false)).rejects.toSatisfy(
      (e: unknown) => e instanceof ValidationError && e.message.includes('2003 老版 .ppt'),
    );

    // 3a. Zip Slip inside presentation.xml.rels (`../../../../etc/passwd`) -> throws ValidationError!
    const presSlipPath = path.join(dir, 'pres-rels-slip.pptx');
    await writeZipArchiveToFile(presSlipPath, [
      {
        name: '[Content_Types].xml',
        data: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>`,
      },
      {
        name: 'ppt/presentation.xml',
        data: `<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
      },
      {
        name: 'ppt/_rels/presentation.xml.rels',
        data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../../../../../../etc/passwd"/></Relationships>`,
      },
    ]);
    await expect(
      parsePptxFile(presSlipPath, 'src_slip', 'pres-rels-slip.pptx', false),
    ).rejects.toThrow(ValidationError);

    // 3b. Single slide bad image rel (`../../../../etc/passwd`) -> safely skipped with warning, preserving healthy slide text (Model A P3-11)
    const slideBadImgRelPath = path.join(dir, 'slide-bad-img-rel.pptx');
    await writeZipArchiveToFile(slideBadImgRelPath, [
      {
        name: '[Content_Types].xml',
        data: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>`,
      },
      {
        name: 'ppt/presentation.xml',
        data: `<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
      },
      {
        name: 'ppt/_rels/presentation.xml.rels',
        data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>`,
      },
      {
        name: 'ppt/slides/slide1.xml',
        data: `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>健康正文标题足够长度以确保正文不被误判为扫描页</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>本页包含完整且健康的教学正文内容，单张坏图片关系不应导致整份课件拒导。</a:t></a:r></a:p></p:txBody></p:sp><p:pic><p:blipFill><a:blip r:embed="rId9"/></p:blipFill></p:pic></p:spTree></p:cSld></p:sld>`,
      },
      {
        name: 'ppt/slides/_rels/slide1.xml.rels',
        data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../../../../../../etc/passwd"/></Relationships>`,
      },
    ]);
    const resilientRes = await parsePptxFile(
      slideBadImgRelPath,
      'src_resilient',
      'slide-bad-img-rel.pptx',
      false,
    );
    expect(resilientRes.pageCount).toBe(1);
    expect(resilientRes.mediaCount).toBe(0);
    expect(resilientRes.segments[0]!.text).toContain('健康正文标题');
    expect(resilientRes.segments[0]!.warning).toContain('非法图片关系路径');

    // 4. Zip Slip inside ZIP central directory (raw crafted PKZIP entry with `../evil.txt`)
    const baseZipPath = path.join(dir, 'base.pptx');
    await writeSyntheticPptx(baseZipPath, [{ fileNum: 1, title: 'Normal' }]);
    const rawZip = await fs.readFile(baseZipPath);
    const marker = Buffer.from('[Content_Types].xml', 'utf8');
    const evilName = Buffer.from('../evil_slip_xx.xml', 'utf8');
    expect(evilName.length).toBe(marker.length);
    const tampered = Buffer.from(rawZip);
    let idx = tampered.indexOf(marker);
    while (idx >= 0) {
      evilName.copy(tampered, idx);
      idx = tampered.indexOf(marker, idx + marker.length);
    }
    const zipSlipPath = path.join(dir, 'zip-slip.pptx');
    await fs.writeFile(zipSlipPath, tampered);
    await expect(parsePptxFile(zipSlipPath, 'src_zs', 'zip-slip.pptx', false)).rejects.toThrow(
      ValidationError,
    );
  });

  it('supports dismissDemoCourse (persists across restarts), restoreDemoCourse, readOnlyDemo ignoring demoDismissed, deleteCourse(DEMO) preserving ReadOnlyCourseError, and course pin/archive/category sorting', async () => {
    const dir = await makeTmpDir('cn-v07-demo-');
    const dataDir = path.join(dir, 'data');
    const svc = new CourseNotesService({ dataDir });

    try {
      const seeded = await svc.ensureDemoCourse();
      expect(seeded?.id).toBe(DEMO_COURSE_ID);

      // v0.7.0 explicit contract: direct deleteCourse(DEMO_COURSE_ID) throws ReadOnlyCourseError so demo dismissal always persists `demoDismissed: true` via `dismissDemoCourse()`
      await expect(svc.deleteCourse(DEMO_COURSE_ID)).rejects.toBeInstanceOf(ReadOnlyCourseError);

      // Dismiss demo course -> config.demoDismissed=true, folder removed
      const dismissRes = await svc.dismissDemoCourse();
      expect(dismissRes).toEqual({ dismissed: true, deleted: true });
      expect((await svc.getConfig()).demoDismissed).toBe(true);
      expect(await svc.getCourse(DEMO_COURSE_ID)).toBeNull();

      // Restarting a fresh service instance MUST NOT resurrect demo!
      const restartedSvc = new CourseNotesService({ dataDir });
      expect(await restartedSvc.ensureDemoCourse()).toBeNull();
      expect((await restartedSvc.listCourses()).some((c) => c.id === DEMO_COURSE_ID)).toBe(false);

      // ReadOnlyDemo mode MUST ignore demoDismissed and block dismiss/restore with 403 READONLY_DEMO
      const roSvc = new CourseNotesService({ dataDir, readOnly: true });
      await expect(roSvc.dismissDemoCourse()).rejects.toSatisfy(
        (e: unknown) => e instanceof ReadOnlyDemoError && e.statusCode === 403,
      );
      await expect(roSvc.restoreDemoCourse()).rejects.toSatisfy(
        (e: unknown) => e instanceof ReadOnlyDemoError && e.statusCode === 403,
      );
      const roDemo = await roSvc.ensureDemoCourse();
      expect(roDemo?.id).toBe(DEMO_COURSE_ID);

      // Dismiss again & verify restoreDemoCourse re-seeds and flips demoDismissed back to false
      await svc.dismissDemoCourse();
      expect(await svc.getCourse(DEMO_COURSE_ID)).toBeNull();
      const restored = await svc.restoreDemoCourse();
      expect(restored.id).toBe(DEMO_COURSE_ID);
      expect((await svc.getConfig()).demoDismissed).toBe(false);

      // Pinning / archiving / category & deterministic sorting
      const c1 = await svc.createCourse({ title: '普通课程 A', pastedText: '内容 A' });
      await new Promise((r) => setTimeout(r, 15));
      const c2 = await svc.createCourse({ title: '普通课程 B', pastedText: '内容 B' });
      await new Promise((r) => setTimeout(r, 15));
      const c3 = await svc.createCourse({ title: '普通课程 C', pastedText: '内容 C' });

      // Pin oldest c1 + archive newest c3 + set category
      const updatedC1 = await svc.updateCourseMeta(c1.id, { pinned: true, category: '数学基础' });
      expect(updatedC1.pinned).toBe(true);
      expect(updatedC1.category).toBe('数学基础');

      const updatedC3 = await svc.updateCourseMeta(c3.id, { archived: true });
      expect(updatedC3.archived).toBe(true);

      // Category > 24 chars rejected
      await expect(
        svc.updateCourseMeta(c1.id, { category: '超长分类标签'.repeat(6) }),
      ).rejects.toThrow(ValidationError);

      // Demo title rename still throws ReadOnlyCourseError
      await expect(
        svc.updateCourseMeta(DEMO_COURSE_ID, { title: '企图改名示例课' }),
      ).rejects.toBeInstanceOf(ReadOnlyCourseError);

      const list = await svc.listCourses();
      const ids = list.map((c) => c.id);
      // Pinned c1 MUST be at index 0; archived c3 MUST be after active c2
      expect(ids[0]).toBe(c1.id);
      expect(ids.indexOf(c2.id)).toBeLessThan(ids.indexOf(c3.id));
    } finally {
      await svc.saveConfig({
        llm: null,
        vlm: null,
        profiles: [],
        activeProfileId: undefined,
        demoDismissed: false,
      });
    }
  });

  it('manages multi-model profiles with recursive masking, profile switching activation, and anti-exfiltration across baseUrl or profile.id', async () => {
    const dir = await makeTmpDir('cn-v07-profiles-');
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });

    const profA: ModelProfile = {
      id: 'prof_deepseek',
      name: '主力 DeepSeek',
      llm: makeProvider({
        preset: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-deepseek-real-secret-1111',
        model: 'deepseek-chat',
      }),
      vlm: makeProvider({
        preset: 'qwen',
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiKey: 'sk-qwen-vlm-real-secret-2222',
        model: 'qwen-vl-max',
        supportsVision: true,
      }),
      updatedAt: new Date().toISOString(),
    };
    const profB: ModelProfile = {
      id: 'prof_openai',
      name: '备用 OpenAI',
      llm: makeProvider({
        preset: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-openai-real-secret-3333',
        model: 'gpt-4o-mini',
        supportsVision: true,
      }),
      vlm: 'same',
      updatedAt: new Date().toISOString(),
    };

    try {
      const maskedSaved = await svc.saveConfig({
        profiles: [profA, profB],
        activeProfileId: profA.id,
      });

      // 1. Recursive masking: NO plaintext key in masked config!
      expect(maskedSaved.llm?.apiKey).toContain('****');
      expect(maskedSaved.llm?.apiKey).not.toContain('real-secret');
      expect(maskedSaved.vlm && maskedSaved.vlm !== 'same' ? maskedSaved.vlm.apiKey : '').toContain(
        '****',
      );
      for (const p of maskedSaved.profiles ?? []) {
        expect(p.llm?.apiKey).toContain('****');
        expect(p.llm?.apiKey).not.toContain('real-secret');
        if (p.vlm && p.vlm !== 'same') {
          expect(p.vlm.apiKey).toContain('****');
          expect(p.vlm.apiKey).not.toContain('real-secret');
        }
      }

      // Active real config matches profA
      const rawA = await svc.getConfig();
      expect(rawA.activeProfileId).toBe(profA.id);
      expect(rawA.llm?.apiKey).toBe('sk-deepseek-real-secret-1111');
      expect(rawA.vlm && rawA.vlm !== 'same' ? rawA.vlm.apiKey : '').toBe(
        'sk-qwen-vlm-real-secret-2222',
      );

      // 2. Switch activeProfileId -> profB activates profB's real key & works with testConnection/listProviderModels!
      await svc.saveConfig({ activeProfileId: profB.id });
      const rawB = await svc.getConfig();
      expect(rawB.activeProfileId).toBe(profB.id);
      expect(rawB.llm?.apiKey).toBe('sk-openai-real-secret-3333');
      expect(rawB.llm?.model).toBe('gpt-4o-mini');
      expect(rawB.vlm).toBe('same');

      const origFetch = globalThis.fetch;
      let capturedAuth = '';
      let capturedUrl = '';
      try {
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          capturedUrl = String(input);
          capturedAuth = String(
            (init?.headers as Record<string, string> | undefined)?.Authorization ?? '',
          );
          return new Response(
            JSON.stringify({ data: [{ id: 'gpt-4o-mini', owned_by: 'openai' }] }),
            { status: 200 },
          );
        }) as typeof fetch;
        const modelsRes = await svc.listProviderModels({ target: 'llm' });
        expect(modelsRes.ok).toBe(true);
        expect(capturedUrl).toBe('https://api.openai.com/v1/models');
        expect(capturedAuth).toBe('Bearer sk-openai-real-secret-3333');
      } finally {
        globalThis.fetch = origFetch;
      }

      // 3. Updating profA with masked key + equivalent normalized baseUrl (trailing slash & uppercase host) preserves real key!
      const maskedA = (await svc.getMaskedConfig()).profiles!.find((p) => p.id === profA.id)!;
      await svc.saveConfig({
        profiles: [
          {
            ...maskedA,
            name: '主力 DeepSeek (已改名)',
            llm: { ...maskedA.llm!, baseUrl: 'https://API.DEEPSEEK.COM/v1/' },
          },
          (await svc.getMaskedConfig()).profiles!.find((p) => p.id === profB.id)!,
        ],
      });
      const afterSameBase = await svc.getConfig();
      expect(afterSameBase.profiles!.find((p) => p.id === profA.id)!.llm?.apiKey).toBe(
        'sk-deepseek-real-secret-1111',
      );

      // 4. SECURITY RED LINE: Tampering profA baseUrl with masked key MUST NOT backfill profA's stored key!
      //    AND forging a new profile ID with profA's baseUrl + masked key MUST NOT steal profA's key!
      const maskedLatest = await svc.getMaskedConfig();
      const mA = maskedLatest.profiles!.find((p) => p.id === profA.id)!;
      const mB = maskedLatest.profiles!.find((p) => p.id === profB.id)!;
      await svc.saveConfig({
        profiles: [
          {
            ...mA,
            llm: { ...mA.llm!, baseUrl: 'https://evil-collector.example/v1' },
            vlm:
              mA.vlm && mA.vlm !== 'same'
                ? { ...mA.vlm, baseUrl: 'https://evil-vlm.example/v1' }
                : mA.vlm,
          },
          mB,
          {
            id: 'prof_forged_stealer',
            name: '伪造盗钥方案',
            llm: {
              ...mB.llm!,
              baseUrl: 'https://api.openai.com/v1',
              apiKey: mB.llm!.apiKey, // masked ****
            },
            vlm: null,
            updatedAt: new Date().toISOString(),
          },
        ],
      });
      const afterTamper = await svc.getConfig();
      const tamperedA = afterTamper.profiles!.find((p) => p.id === profA.id)!;
      const forged = afterTamper.profiles!.find((p) => p.id === 'prof_forged_stealer')!;
      expect(tamperedA.llm?.apiKey).toBe('');
      expect(tamperedA.vlm && tamperedA.vlm !== 'same' ? tamperedA.vlm.apiKey : '').toBe('');
      expect(forged.llm?.apiKey).toBe('');

      // 5. Limits: > 20 profiles rejected; name > 40 chars rejected; unknown activeProfileId rejected
      const tooMany: ModelProfile[] = Array.from({ length: 21 }, (_, i) => ({
        id: `p_${i + 1}`,
        name: `方案 ${i + 1}`,
        llm: null,
        vlm: null,
        updatedAt: new Date().toISOString(),
      }));
      await expect(svc.saveConfig({ profiles: tooMany })).rejects.toThrow(ValidationError);
      await expect(
        svc.saveConfig({
          profiles: [
            {
              id: 'p_long',
              name: '名'.repeat(41),
              llm: null,
              vlm: null,
              updatedAt: new Date().toISOString(),
            },
          ],
        }),
      ).rejects.toThrow(ValidationError);
      await expect(svc.saveConfig({ activeProfileId: 'prof_missing' })).rejects.toThrow(
        ValidationError,
      );
    } finally {
      await svc.saveConfig({
        llm: null,
        vlm: null,
        profiles: [],
        activeProfileId: undefined,
        demoDismissed: false,
      });
    }
  });

  it('persists/clears mistakeTag without advancing SM-2, attempts, or study-activity heatmap, and filters/summarizes accurately', async () => {
    const dir = await makeTmpDir('cn-v07-tags-');
    const svc = new CourseNotesService({ dataDir: path.join(dir, 'data') });
    await svc.ensureDemoCourse();
    const qs = await svc.getCourseQuestions(DEMO_COURSE_ID);
    const q1 = qs[0]!;
    const q2 = qs[1]!;
    const q3 = qs[2]!;

    const t0 = '2026-05-10T08:00:00.000Z';
    const t1 = '2026-05-12T08:00:00.000Z'; // 2 days later (q1 is overdue because wrong has 0d interval!)
    const t2 = '2026-05-12T09:00:00.000Z';
    const t3 = '2026-05-13T08:00:00.000Z';

    // 1. Mark q1 wrong at t0 -> attempts=1, 1 practice event
    const r0 = await svc.setQuestionMastery(DEMO_COURSE_ID, {
      questionId: q1.id,
      status: 'wrong',
      nowIso: t0,
    });
    expect(r0.entry?.attempts).toBe(1);
    const beforeTagEntry = { ...r0.entry! };
    const actsBefore = await svc.store.loadStudyActivityEvents(DEMO_COURSE_ID);
    expect(actsBefore).toHaveLength(1);

    // 2. Tag-only update (status omitted) at t1 (overdue!) -> MUST NOT advance SM-2, attempts, or study-activity!
    const rTag1 = await svc.setQuestionMastery(DEMO_COURSE_ID, {
      questionId: q1.id,
      mistakeTag: 'formula',
      nowIso: t1,
    });
    expect(rTag1.entry?.mistakeTag).toBe('formula');
    expect(rTag1.entry?.attempts).toBe(beforeTagEntry.attempts);
    expect(rTag1.entry?.easeFactor).toBe(beforeTagEntry.easeFactor);
    expect(rTag1.entry?.intervalDays).toBe(beforeTagEntry.intervalDays);
    expect(rTag1.entry?.repetitions).toBe(beforeTagEntry.repetitions);
    expect(rTag1.entry?.nextReviewAt).toBe(beforeTagEntry.nextReviewAt);
    expect(rTag1.entry?.lastReviewedAt).toBe(beforeTagEntry.lastReviewedAt);
    expect(await svc.store.loadStudyActivityEvents(DEMO_COURSE_ID)).toHaveLength(1);

    // 3. Tag-only update (same status 'wrong' + new tag 'approach') at t2 -> STILL MUST NOT advance SM-2 or heatmap!
    const rTag2 = await svc.setQuestionMastery(DEMO_COURSE_ID, {
      questionId: q1.id,
      status: 'wrong',
      mistakeTag: 'approach',
      nowIso: t2,
    });
    expect(rTag2.entry?.mistakeTag).toBe('approach');
    expect(rTag2.entry?.attempts).toBe(1);
    expect(rTag2.entry?.easeFactor).toBe(beforeTagEntry.easeFactor);
    expect(rTag2.entry?.lastReviewedAt).toBe(beforeTagEntry.lastReviewedAt);
    expect(await svc.store.loadStudyActivityEvents(DEMO_COURSE_ID)).toHaveLength(1);

    // Verify raw mastery.jsonl fallback analytics ALSO ignores metaOnly tag edits!
    const rawLogs = await svc.store.loadMasteryLogRecords(DEMO_COURSE_ID);
    const chapters = await svc.store.loadChapters(DEMO_COURSE_ID);
    const fallbackAnalytics = computeStudyAnalytics({
      chapters,
      questions: qs,
      masteryRecords: rawLogs,
      nowMs: Date.parse(t2),
      tzOffsetMinutes: 0,
    });
    expect(fallbackAnalytics.streak.totalAttempts).toBe(1);

    // 4. Transition q1 wrong -> review WITHOUT mistakeTag -> preserves 'approach'
    const rReview = await svc.setQuestionMastery(DEMO_COURSE_ID, {
      questionId: q1.id,
      status: 'review',
      nowIso: t3,
    });
    expect(rReview.entry?.status).toBe('review');
    expect(rReview.entry?.mistakeTag).toBe('approach');
    expect(rReview.entry?.attempts).toBe(2);

    // 5. Mark q2 wrong with mistakeTag='concept', q3 review (untagged)
    await svc.setQuestionMastery(DEMO_COURSE_ID, {
      questionId: q2.id,
      status: 'wrong',
      mistakeTag: 'concept',
      nowIso: t3,
    });
    await svc.setQuestionMastery(DEMO_COURSE_ID, {
      questionId: q3.id,
      status: 'review',
      nowIso: t3,
    });

    const masteryMap = (await svc.getCourseMastery(DEMO_COURSE_ID)).items;
    const tagSummary = summarizeMistakeTags(qs, masteryMap);
    expect(tagSummary.totalTagged).toBe(2);
    expect(tagSummary.untagged).toBe(1);
    expect(tagSummary.byTag).toEqual({
      concept: 1,
      formula: 0,
      calculation: 0,
      diagram: 0,
      approach: 1,
    });
    expect(filterQuestionsByMistakeTag(qs, masteryMap, 'concept').map((q) => q.id)).toEqual([
      q2.id,
    ]);
    expect(filterQuestionsByMistakeTag(qs, masteryMap, 'approach').map((q) => q.id)).toEqual([
      q1.id,
    ]);
    expect(filterQuestionsByMistakeTag(qs, masteryMap, 'untagged').map((q) => q.id)).toEqual([
      q3.id,
    ]);

    // 6. Clear q2 tag via mistakeTag: null -> preserved SM-2/attempts, tag cleared
    const q2BeforeClear = masteryMap[q2.id]!;
    const rClear = await svc.setQuestionMastery(DEMO_COURSE_ID, {
      questionId: q2.id,
      mistakeTag: null,
      nowIso: t3,
    });
    expect(rClear.entry?.mistakeTag).toBeUndefined();
    expect(rClear.entry?.attempts).toBe(q2BeforeClear.attempts);

    // 7. Marking q1 as mastered -> automatically clears mistakeTag!
    const rMastered = await svc.setQuestionMastery(DEMO_COURSE_ID, {
      questionId: q1.id,
      status: 'mastered',
      nowIso: '2026-05-15T08:00:00.000Z',
    });
    expect(rMastered.entry?.status).toBe('mastered');
    expect(rMastered.entry?.mistakeTag).toBeUndefined();
  });
});

describe('v0.7.0 Dual-Model Audit Regressions (P0 / P1 / P2 / P3)', () => {
  it('1. [P0-1 / P1-1 / P1-2 / P1-8 / P2-5 / P2-7 / P2-8 / P2-5A / P3-12] enforces sldIdLst invariants, namespace rels, percent-decode, fault-isolated backslash/corrupt notes, visual classification, OMML escaping/constructs, table/list fidelity, XML/pixel caps & orphan image exclusion', async () => {
    const dir = await makeTmpDir('cn-v07-audit1-');

    // A. XML node & attribute caps (Model A P2-5)
    const manyAttrs = Array.from(
      { length: MAX_XML_ATTRS_PER_ELEMENT + 2 },
      (_, i) => `a${i}="1"`,
    ).join(' ');
    expect(() => parseXmlTree(`<root ${manyAttrs}/>`)).toThrow(ValidationError);
    const manyNodes = `<r>${'<a/>'.repeat(MAX_XML_NODES + 5)}</r>`;
    expect(() => parseXmlTree(manyNodes)).toThrow(ValidationError);

    // B. Pixel dimension bomb rejection (Model A P3-12): fake 12000x12000 PNG IHDR
    const validPng = makeValidPng(48, 48, true);
    const bombPng = Buffer.from(validPng);
    bombPng.writeUInt32BE(12_000, 16);
    bombPng.writeUInt32BE(12_000, 20);
    expect(readImageDimensions(bombPng, 'png')).toEqual({ width: 12_000, height: 12_000 });
    expect(isImageDimensionWithinLimits(readImageDimensions(bombPng, 'png'))).toBe(false);

    // C. Craft PPTX exercising P0-1 (non-r prefix `xmlns:rel`, `%20` target, missing slot 2, sectionLst),
    // P1-1 (backslash notes rel + corrupt notes CRC), P1-2 (pure SVG slide -> scanned + warning),
    // P1-8 (OMML escaping, adjacent oMath spacing, noBar binom, sepChr, bar bot, eqArr, func sin),
    // P2-5 (notes obj + extra textbox + table + slidenum/formatted page num filter),
    // P2-7 (orphan image rel excluded), P2-8 (empty table row, firstRow="0", gridSpan, buNone with lvl>0, buAutoNum)
    const validPng2 = makeValidPng(40, 40, true);
    const orphanPng = makeValidPng(36, 36, true);
    const svgBytes = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
      'utf8',
    );

    const auditPptx = path.join(dir, 'audit-edge.pptx');
    await writeZipArchiveToFile(auditPptx, [
      {
        name: '[Content_Types].xml',
        data: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>`,
      },
      {
        name: 'ppt/presentation.xml',
        data: `<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:rel="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">
  <p:sldIdLst>
    <p:sldId id="301" rel:id="rId1"/>
    <p:sldId id="302" rel:id="rIdMissing"/>
    <p:sldId id="303" rel:id="rId3"/>
    <p:sldId id="304" rel:id="rId4"/>
  </p:sldIdLst>
  <p:extLst><p:ext><p14:sectionLst>
    <p14:section name="核心章节"><p14:sldIdLst><p14:sldId id="303"/></p14:sldIdLst></p14:section>
  </p14:sectionLst></p:ext></p:extLst>
</p:presentation>`,
      },
      {
        name: 'ppt/_rels/presentation.xml.rels',
        data: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide%201.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide4.xml"/>
</Relationships>`,
      },
      // Slide 1 (`slide 1.xml` via `%20`): OMML + lists (`buNone` with lvl=1, `buAutoNum`) + table (`firstRow="0"`, empty row, `gridSpan`) + bomb PNG + orphan PNG + backslash notes
      {
        name: 'ppt/slides/slide 1.xml',
        data: `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:rel="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>第一页 OMML 与表格列表测试</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody>
      <a:p><a:pPr lvl="1"><a:buNone/></a:pPr><a:r><a:t>缩进但无项目符号段</a:t></a:r></a:p>
      <a:p><a:pPr><a:buAutoNum type="arabicPeriod" startAt="1"/></a:pPr><a:r><a:t>编号第一条</a:t></a:r></a:p>
      <a:p><a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr><a:r><a:t>编号第二条</a:t></a:r></a:p>
      <a:p>
        <m:oMath><m:r><m:t>50% &amp; a_b #x</m:t></m:r></m:oMath>
        <m:oMath><m:d><m:dPr><m:begChr m:val="("/><m:endChr m:val=")"/></m:dPr><m:e><m:f><m:fPr><m:type m:val="noBar"/></m:fPr><m:num><m:r><m:t>n</m:t></m:r></m:num><m:den><m:r><m:t>k</m:t></m:r></m:den></m:f></m:e></m:d></m:oMath>
        <m:oMath><m:d><m:dPr><m:begChr m:val="("/><m:endChr m:val=")"/><m:sepChr m:val=";"/></m:dPr><m:e><m:r><m:t>a</m:t></m:r></m:e><m:e><m:r><m:t>b</m:t></m:r></m:e></m:d></m:oMath>
        <m:oMath><m:bar><m:barPr><m:pos m:val="bot"/></m:barPr><m:e><m:r><m:t>z</m:t></m:r></m:e></m:bar></m:oMath>
        <m:oMath><m:func><m:fName><m:r><m:t>sin</m:t></m:r></m:fName><m:e><m:r><m:t>x</m:t></m:r></m:e></m:func></m:oMath>
        <m:oMath><m:eqArr><m:e><m:r><m:t>x=1</m:t></m:r></m:e><m:e><m:r><m:t>y=2</m:t></m:r></m:e></m:eqArr></m:oMath>
      </a:p>
    </p:txBody></p:sp>
    <p:graphicFrame><a:graphic><a:graphicData><a:tbl>
      <a:tblPr firstRow="0"/>
      <a:tblGrid><a:gridCol w="100"/><a:gridCol w="100"/></a:tblGrid>
      <a:tr><a:tc gridSpan="2"><a:txBody><a:p><a:r><a:t>合并标题行</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
      <a:tr><a:tc><a:txBody><a:p/></a:txBody></a:tc><a:tc><a:txBody><a:p/></a:txBody></a:tc></a:tr>
      <a:tr><a:tc><a:txBody><a:p><a:r><a:t>R3C1</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>R3C2</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
    </a:tbl></a:graphicData></a:graphic></p:graphicFrame>
    <p:pic><p:blipFill><a:blip rel:embed="rIdImgOk"/></p:blipFill></p:pic>
    <p:pic><p:blipFill><a:blip rel:embed="rIdImgBomb"/></p:blipFill></p:pic>
  </p:spTree></p:cSld>
</p:sld>`,
      },
      {
        name: 'ppt/slides/_rels/slide 1.xml.rels',
        data: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdNotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="..\\notesSlides\\notesSlide1.xml"/>
  <Relationship Id="rIdImgOk" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/ok.png"/>
  <Relationship Id="rIdImgBomb" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/bomb.png"/>
  <Relationship Id="rIdImgOrphan" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/orphan.png"/>
</Relationships>`,
      },
      {
        name: 'ppt/notesSlides/notesSlide1.xml',
        data: `<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>备注正文主体</a:t></a:r><a:fld type="slidenum"><a:t>99</a:t></a:fld></a:p></p:txBody></p:sp>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="obj"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>对象占位备注</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:nvSpPr><p:nvPr/></p:nvSpPr><p:txBody><a:p><a:r><a:t>自由文本框备注</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:nvSpPr><p:nvPr/></p:nvSpPr><p:txBody><a:p><a:r><a:t>第 1 页</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:nvSpPr><p:nvPr/></p:nvSpPr><p:txBody><a:p><a:r><a:t>- 1 -</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:notes>`,
      },
      { name: 'ppt/media/ok.png', data: validPng2, compress: false },
      { name: 'ppt/media/bomb.png', data: bombPng, compress: false },
      { name: 'ppt/media/orphan.png', data: orphanPng, compress: false },
      // Slide 3 (slot 3): Healthy slide whose slot stays 3 despite missing slot 2!
      {
        name: 'ppt/slides/slide3.xml',
        data: `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>第三页 核心章节正文</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>这是第三页，页码绝对不能因为第二页缺失而被压缩成第二页。</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:sld>`,
      },
      // Slide 4 (slot 4): Pure SVG visual slide -> MUST be `scanned` + warning, NEVER silent `text`!
      {
        name: 'ppt/slides/slide4.xml',
        data: `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld><p:spTree>
    <p:pic><p:blipFill><a:blip r:embed="rIdSvg"/></p:blipFill></p:pic>
  </p:spTree></p:cSld>
</p:sld>`,
      },
      {
        name: 'ppt/slides/_rels/slide4.xml.rels',
        data: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdSvg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/vector.svg"/>
</Relationships>`,
      },
      { name: 'ppt/media/vector.svg', data: svgBytes },
    ]);

    const mediaDir = path.join(dir, 'slide-media');
    const parsed = await parsePptxFile(auditPptx, 'src_audit1', 'audit-edge.pptx', false, {
      mediaOutputDir: mediaDir,
    });

    // P0-1 invariants: pageCount===pages.length===segments.length===4, continuous 1..4, outline page === 3!
    expect(parsed.pageCount).toBe(4);
    expect(parsed.pages.map((p) => p.page)).toEqual([1, 2, 3, 4]);
    expect(parsed.segments.map((s) => s.page)).toEqual([1, 2, 3, 4]);
    expect(parsed.segments.map((s) => s.index)).toEqual([0, 1, 2, 3]);
    expect(parsed.outline).toEqual([{ title: '核心章节', page: 3, level: 0 }]);
    expect(parsed.segments[1]!.warning).toContain('缺失');
    expect(parsed.segments[2]!.slideTitle).toBe('第三页 核心章节正文');

    // P1-8 OMML escaping & constructs, NO adjacent `$$` corruption
    const s1Body = parsed.segments[0]!.slideBodyText!;
    expect(s1Body).not.toContain('$$');
    expect(s1Body).toContain('50\\% \\& a\\_b \\#x');
    expect(s1Body).toContain('\\binom{n}{k}');
    expect(s1Body).toContain('(a; b)');
    expect(s1Body).toContain('\\underline{z}');
    expect(s1Body).toContain('\\sin x');
    expect(s1Body).toContain('\\begin{aligned}x=1 \\\\ y=2\\end{aligned}');

    // P2-8 lists (`buNone` with lvl=1 is NOT bullet; `buAutoNum` numbered) & tables (`firstRow="0"`, empty row kept, `gridSpan` padded)
    expect(s1Body).toContain('\n缩进但无项目符号段\n');
    expect(s1Body).not.toContain('- 缩进但无项目符号段');
    expect(s1Body).toContain('1. 编号第一条');
    expect(s1Body).toContain('2. 编号第二条');
    const tableLines = s1Body.split('\n').filter((l) => l.startsWith('|'));
    expect(tableLines).toHaveLength(5); // empty header + sep + 3 data rows (including empty middle row!)
    expect(tableLines[0]).toBe('|  |  |');
    expect(tableLines[2]).toBe('| 合并标题行 |  |');
    expect(tableLines[3]).toBe('|  |  |');
    expect(tableLines[4]).toBe('| R3C1 | R3C2 |');

    // P2-5 speaker notes (backslash target worked, obj + extra textbox kept, slidenum & formatted page nums stripped)
    const s1Notes = parsed.segments[0]!.speakerNotes!;
    expect(s1Notes).toContain('备注正文主体');
    expect(s1Notes).toContain('对象占位备注');
    expect(s1Notes).toContain('自由文本框备注');
    expect(s1Notes).not.toContain('99');
    expect(s1Notes).not.toContain('第 1 页');
    expect(s1Notes).not.toContain('- 1 -');

    // P2-7 & P3-12: only ok.png extracted (bomb.png & unreferenced orphan.png excluded!)
    expect(parsed.segments[0]!.slideImageIds).toHaveLength(1);
    expect(parsed.mediaCount).toBe(1);

    // P1-2: pure SVG slide 4 classified as `scanned` with warning (NOT silent `text`)
    expect(parsed.pages[3]!.kind).toBe('scanned');
    expect(parsed.pages[3]!.ocrStatus).toBe('skipped_no_vlm');
    expect(parsed.pages[3]!.warning).toBeTruthy();
    expect(parsed.warnings.some((w) => w.page === 4 && w.kind === 'scanned')).toBe(true);
  });

  it('2. [P1-7 / P2-6 / P2-3 / P1-4 / P1-3] protects chaptering/exercise detection from speaker notes & broad cover words, separates PDF/PPTX labels, preserves PPTX answer_key kind, and runs PPTX vision solve & vision tutor without pdftoppm', async () => {
    const dir = await makeTmpDir('cn-v07-audit2-');
    const dataDir = path.join(dir, 'data');
    const svc = new CourseNotesService({ dataDir });

    // A. Chaptering & exercise-detector immunity to speaker notes and broad cover words (P1-7 & P2-6)
    const mockSource: Source = {
      id: 'src_ch_test',
      courseId: 'crs_ch',
      order: 0,
      kind: 'pptx',
      name: 'physics.pptx',
      relativePath: 'raw/01_physics.pptx',
      byteSize: 1000,
      sha256: 'a'.repeat(64),
      pageCount: 5,
      pages: [1, 2, 3, 4, 5].map((p) => ({
        page: p,
        kind: 'text',
        charCount: 80,
        imageOpCount: 0,
        mathSymbolCount: 0,
        garbledCount: 0,
        ocrStatus: 'not_needed',
      })),
      charCount: 400,
      createdAt: new Date().toISOString(),
    };
    const mockSegs: Segment[] = [
      // Slide 1: Regular short teaching slide mentioning "大学物理" & "outlined" + oral note containing "目录" -> MUST NOT be skipped!
      {
        id: 'seg_1',
        sourceId: 'src_ch_test',
        kind: 'pdf_page',
        index: 0,
        page: 1,
        pageKind: 'text',
        slideTitle: '大学物理导论',
        slideBodyText: '大学物理导论\n\n本页讨论 outlined 核心概念与牛顿定律基础。',
        speakerNotes:
          '目录 提纲\n1. 题目一？\n2. 题目二？\n3. 题目三？\n4. 题目四？\n5. 题目五？\n提示：略',
        text: '大学物理导论\n\n本页讨论 outlined 核心概念与牛顿定律基础。\n\n[演讲者备注]\n目录 提纲\n1. 题目一？\n2. 题目二？\n3. 题目三？\n4. 题目四？\n5. 题目五？\n提示：略',
      },
      // Slide 2: Section transition divider with verbose 200-char speaker notes -> MUST still trigger section split!
      {
        id: 'seg_2',
        sourceId: 'src_ch_test',
        kind: 'pdf_page',
        index: 1,
        page: 2,
        pageKind: 'text',
        slideTitle: '第一章 质点运动学',
        slideBodyText: '第一章 质点运动学',
        speakerNotes: '老师口头详细铺垫运动学历史背景与考试重点，'.repeat(12),
        text: `第一章 质点运动学\n\n[演讲者备注]\n${'老师口头详细铺垫运动学历史背景与考试重点，'.repeat(12)}`,
      },
      {
        id: 'seg_3',
        sourceId: 'src_ch_test',
        kind: 'pdf_page',
        index: 2,
        page: 3,
        pageKind: 'text',
        slideTitle: '位移与速度矢量',
        slideBodyText: '位移与速度矢量\n\n瞬时速度定义为位置矢量对时间的一阶导数。',
        text: '位移与速度矢量\n\n瞬时速度定义为位置矢量对时间的一阶导数。',
      },
      {
        id: 'seg_4',
        sourceId: 'src_ch_test',
        kind: 'pdf_page',
        index: 3,
        page: 4,
        pageKind: 'text',
        slideTitle: '第二章 动力学基础',
        slideBodyText: '第二章 动力学基础',
        text: '第二章 动力学基础',
      },
      {
        id: 'seg_5',
        sourceId: 'src_ch_test',
        kind: 'pdf_page',
        index: 4,
        page: 5,
        pageKind: 'text',
        slideTitle: '牛顿第二定律',
        slideBodyText: '牛顿第二定律\n\n物体加速度与合外力成正比。',
        text: '牛顿第二定律\n\n物体加速度与合外力成正比。',
      },
    ];

    const exRes = classifySourceExercisePages(mockSource, mockSegs);
    expect(exRes.pages[0]!.isExercisePage).toBe(false);

    const chs = chapterizeCourse({
      courseId: 'crs_ch',
      sources: [mockSource],
      segmentsBySource: new Map([['src_ch_test', mockSegs]]),
      scanWarnings: [],
      allowExerciseSplit: true,
    });
    // Slide 1 MUST be covered (never dropped by broad cover word or <400 front-matter gap!)
    const allCoveredPages = new Set(
      chs.flatMap((c) =>
        Array.from(
          { length: (c.pageEnd ?? 0) - (c.pageStart ?? 1) + 1 },
          (_, k) => c.pageStart! + k,
        ),
      ),
    );
    expect([...allCoveredPages].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
    expect(chs.some((c) => c.title.includes('第二章'))).toBe(true);

    // B. Multi-source same-stem PDF + PPTX citation uniqueness & roundtrip (P2-3)
    expect(formatCitationLabel({ kind: 'pdf', page: 3 }, 'lecture.pdf')).toBe('lecture·p3');
    expect(formatCitationLabel({ kind: 'pptx', page: 3 }, 'lecture.pptx')).toBe('ppt:lecture·p3');
    expect(parseCitationLabel('ppt:lecture·p3')).toEqual({
      kind: 'pptx',
      page: 3,
      sourcePrefix: 'lecture',
    });
    expect(parseCitationLabel('ppt:p0')).toBeNull();

    // C. PPTX answer_key citation kind preservation (P1-4)
    const akEntries = await extractAnswerKeyEntriesFromPages({
      pages: [
        {
          sourceId: 'src_ak_ppt',
          sourceName: 'solutions.pptx',
          sourceKind: 'pptx',
          page: 2,
          segmentId: 'seg_ak_p2',
          text: '习题1-1 答案：42\n解析：代入公式直接可得 42。',
        },
      ],
      singleAnswerKeySource: true,
    });
    expect(akEntries).toHaveLength(1);
    expect(akEntries[0]!.citations[0]!.kind).toBe('pptx');
    expect(akEntries[0]!.citations[0]!.label).toBe('ppt:答案册·p2');

    // D. PPTX single-question vision solve & vision tutor WITHOUT pdftoppm (P1-3)
    const pptxPath = path.join(dir, 'fig-quiz.pptx');
    await writeSyntheticPptx(pptxPath, [
      {
        fileNum: 1,
        title: '带图习题页',
        paragraphs: [{ text: '如图所示，求信号流图传递函数，并说明极点分布规律。' }],
        images: [{ mediaName: 'fig1.png', bytes: makeValidPng(48, 48, true) }],
      },
    ]);

    try {
      await svc.saveConfig({
        pdftoppmPath: path.join(dir, 'nonexistent-pdftoppm'),
        llm: null,
        vlm: null,
      });
      const created = await svc.createCourse({
        title: 'PPTX 看图解题与追问测试',
        files: [{ name: 'fig-quiz.pptx', filePath: pptxPath }],
      });
      await svc.ingestCourse(created.id);
      const buildJob = await svc.startBuildJob(created.id, {
        mode: 'full',
        useMock: true,
        mockVlm: true,
        awaitCompletion: true,
      });
      expect(buildJob.status).toBe('completed');
      const qs = await svc.getCourseQuestions(created.id);
      const qTarget = qs[0]!;
      expect(qTarget.citations.some((c) => c.kind === 'pptx')).toBe(true);

      const solved = await svc.solveQuestion(created.id, qTarget.id, {
        mode: 'vision',
        useMock: true,
        mockVlm: true,
      });
      expect(solved.solvedBy).toBe('vision');

      const tutorRes = await svc.askQuestionTutor(created.id, qTarget.id, {
        message: '请结合幻灯片中的插图解释关键步骤',
        includeImage: true,
        useMock: true,
        mockVlm: true,
      });
      expect(tutorRes.usedVision).toBe(true);
      expect(tutorRes.fallbackNotice).toBeUndefined();
    } finally {
      await svc.saveConfig({
        llm: null,
        vlm: null,
        pdftoppmPath: '',
        profiles: [],
        activeProfileId: undefined,
        demoDismissed: false,
      });
    }
  });

  it('3. [P1-5 / P1-6 / P2-1 / P2-2 / P2-9] hydrates VLM in getSourceSegments, rejects partial slide-media VLM cache, accepts pptx: refs in Bridge, obeys renderPng:false on PPTX vlm_page, orders mixed question_solve images & guards solvedBy:vision', async () => {
    const dir = await makeTmpDir('cn-v07-audit3-');
    const dataDir = path.join(dir, 'data');
    const svc = new CourseNotesService({ dataDir });

    const imgA = makeValidPng(44, 44, true);
    const imgB = makeValidPng(52, 40, true);
    const pptxPath = path.join(dir, 'bridge-audit.pptx');
    await writeSyntheticPptx(pptxPath, [
      {
        fileNum: 1,
        title: '第一章 理论基础',
        paragraphs: [{ text: '傅里叶级数与正交基展开的基本定义和收敛条件。' }],
        notes: '本页备注仅作讲解参考。',
      },
      {
        fileNum: 2,
        paragraphs: [{ text: '图2' }],
        images: [
          { mediaName: 'a.png', bytes: imgA },
          { mediaName: 'b.png', bytes: imgB },
        ],
      },
    ]);

    const created = await svc.createCourse({
      title: 'Bridge PPTX 终审回归',
      files: [{ name: 'bridge-audit.pptx', filePath: pptxPath }],
    });
    const ing = await svc.ingestCourse(created.id);
    const src = ing.course.sources[0]!;
    const chId = ing.chapters[0]!.id;

    // A. Bridge vlm_page export obeys renderPng: false (zero host paths leaked!) & lists ALL images when renderPng: true (P2-2)
    const webVlmExp = await svc.exportBridgeTask(created.id, `vlm_page:${src.id}:2`, {
      renderPng: false,
    });
    expect(webVlmExp.imagePaths).toEqual([]);
    expect(webVlmExp.combinedPrompt).not.toContain('slide-media');
    expect(webVlmExp.userPrompt).not.toContain('原 PDF');
    expect(webVlmExp.userPrompt).toContain('2 张幻灯片嵌入原图');

    const cliVlmExp = await svc.exportBridgeTask(created.id, `vlm_page:${src.id}:2`, {
      renderPng: true,
    });
    expect(cliVlmExp.imagePaths).toHaveLength(2);
    expect(cliVlmExp.userPrompt).toContain(cliVlmExp.imagePaths[0]!);
    expect(cliVlmExp.userPrompt).toContain(cliVlmExp.imagePaths[1]!);

    // Import vlm_page result & verify getSourceSegments hydrates `vlmOcrText` cleanly (P2-9)
    await svc.importBridgeResult(created.id, `vlm_page:${src.id}:2`, {
      rawText: JSON.stringify({ text: '黑板手写公式：$E=mc^2$' }),
      expectedSnapshotHash: cliVlmExp.snapshotHash,
    });
    const segsRes = await svc.getSourceSegments(created.id, src.id);
    expect(segsRes.segments[1]!.vlmOcrText).toContain('E=mc^2');
    expect(segsRes.segments[1]!.slideBodyText).toBe('图2');

    // B. Bridge strict import accepts `pptx:P1` ref prefix (P2-1)
    const lecExp = await svc.exportBridgeTask(created.id, `lecture_chapter:${chId}`);
    const lecPayload = JSON.stringify({
      summary: {
        overview: '本章介绍傅里叶级数与正交基展开。',
        keyTakeaways: [{ text: '正交基展开核心结论。', refs: ['pptx:P1'] }],
        examFocus: [{ text: '收敛条件与手写公式。', refs: ['ppt:P2'] }],
      },
      formulas: [
        {
          name: '质能公式',
          latex: 'E = mc^2',
          variables: 'E: 能量',
          conditions: '静止质量 m',
          refs: ['pptx:P2'],
        },
      ],
      full: {
        concepts: [{ title: '正交基', explanation: '函数空间内积为零。', refs: ['pptx:P1'] }],
        derivations: [],
        examples: [],
        pitfalls: [],
      },
      supplements: [],
      questions: [
        {
          type: 'short_answer',
          difficulty: 'medium',
          stem: '如图所示，请根据黑板公式计算能量 $E$。',
          answer: '$E = mc^2$',
          explanation: '依据黑板手写公式初步整理。',
          refs: ['pptx:P2'],
        },
      ],
    });
    await svc.importBridgeResult(created.id, `lecture_chapter:${chId}`, {
      rawText: lecPayload,
      expectedSnapshotHash: lecExp.snapshotHash,
    });

    // C. Bridge question_solve: without usedVision:true -> solvedBy='text' (NOT 'vision'!); with usedVision:true -> 'vision' (P1-6)
    const qs = await svc.getCourseQuestions(created.id);
    const qFig = qs[0]!;
    const solveExp = await svc.exportBridgeTask(created.id, `question_solve:${qFig.id}`, {
      renderPng: true,
    });
    expect(solveExp.imagePaths).toHaveLength(2);
    expect(solveExp.userPrompt).toContain('第 1/2 张');
    expect(solveExp.userPrompt).toContain('第 2/2 张');

    await svc.importBridgeResult(created.id, `question_solve:${qFig.id}`, {
      rawText: JSON.stringify({ answer: '$mc^2$', explanation: '由质能公式可得。' }),
      force: true,
    });
    const afterBlind = (await svc.getCourseQuestions(created.id)).find((q) => q.id === qFig.id)!;
    expect(afterBlind.solvedBy).toBe('text');

    await svc.importBridgeResult(created.id, `question_solve:${qFig.id}`, {
      rawText: JSON.stringify({ answer: '$mc^2$', explanation: '结合原图读取可得。' }),
      force: true,
      usedVision: true,
    });
    const afterVision = (await svc.getCourseQuestions(created.id)).find((q) => q.id === qFig.id)!;
    expect(afterVision.solvedBy).toBe('vision');

    // D. Delete 1 of 2 slide-media images -> Bridge vlm_page import MUST fail (NOT cache partial OCR!) & JobEngine fails that page (P1-5)
    await fs.rm(cliVlmExp.imagePaths[1]!, { force: true });
    await expect(
      svc.importBridgeResult(created.id, `vlm_page:${src.id}:2`, {
        rawText: JSON.stringify({ text: '残缺识别' }),
      }),
    ).rejects.toThrow(ValidationError);

    // Clear existing VLM cache and trigger JobEngine -> MUST mark vlm_failed instead of caching 1/2 partial OCR!
    await fs
      .rm(path.join(svc.store.courseDir(created.id), 'artifacts', 'vlm'), {
        recursive: true,
        force: true,
      })
      .catch(() => undefined);
    const failJob = await svc.startBuildJob(created.id, {
      mode: 'full',
      useMock: true,
      mockVlm: true,
      awaitCompletion: true,
    });
    const vlmStage = failJob.stages.find((s) => s.stage === 'vlm_ocr');
    expect(vlmStage?.status).toBe('failed');
    expect(await svc.store.loadVlmPage(created.id, src.id, 2)).toBeNull();
  });

  it('4. [P1-1A / P1-2A / P2-6A / P2-7A / P2-8A / P2-9A / P1-9B / P2-10B / P2-12B / P2-13B] verifies locked demo concurrency, profile-scoped testConnection/listModels, precise mask check, bundle slide-media pruning & isDemo reset, mastery clear/validation, future mistakeTag tolerance & exam rollback protection', async () => {
    const dir = await makeTmpDir('cn-v07-audit4-');
    const dataDir = path.join(dir, 'data');
    const svc = new CourseNotesService({ dataDir });

    try {
      // A. Dismiss fails without flipping `demoDismissed` when DEMO_COURSE_ID is locked (Model A P1-2)
      await svc.ensureDemoCourse();
      await svc.store.withCourseLock(DEMO_COURSE_ID, 'hold-lock', async () => {
        await expect(svc.dismissDemoCourse()).rejects.toBeInstanceOf(CourseLockedError);
      });
      expect((await svc.getConfig()).demoDismissed).toBe(false);
      expect(await svc.getCourse(DEMO_COURSE_ID)).not.toBeNull();

      // Concurrent dismiss + restore + saveConfig stay 100% consistent under `withConfigLock`
      await Promise.all([
        svc.dismissDemoCourse(),
        svc.saveConfig({ pdftoppmPath: '' }),
        svc.restoreDemoCourse(),
      ]);
      const finalCfg = await svc.getConfig();
      const finalDemo = await svc.getCourse(DEMO_COURSE_ID);
      expect(finalCfg.demoDismissed).toBe(finalDemo === null);
      if (!finalDemo) await svc.restoreDemoCourse();

      // B. Precise `isMaskedApiKey` (Model A P2-9) + Profile-scoped `testConnection` & `listProviderModels` (Model A P2-8)
      const literalStarsKey = 'sk-real-key-with-****-literal-9999';
      expect(isMaskedApiKey(literalStarsKey)).toBe(false);
      expect(isMaskedApiKey('****')).toBe(true);
      expect(isMaskedApiKey('sk-****9999')).toBe(true);

      const p1: ModelProfile = {
        id: 'prof_main',
        name: '主力方案',
        llm: makeProvider({
          baseUrl: 'https://main.example.com/v1',
          apiKey: literalStarsKey,
          model: 'main-chat',
        }),
        vlm: null,
        updatedAt: new Date().toISOString(),
      };
      const p2: ModelProfile = {
        id: 'prof_backup',
        name: '备用方案',
        llm: makeProvider({
          baseUrl: 'https://backup.example.com/v1',
          apiKey: 'sk-backup-secret-key-2222',
          model: 'backup-chat',
        }),
        vlm: null,
        updatedAt: new Date().toISOString(),
      };
      await svc.saveConfig({ profiles: [p1, p2], activeProfileId: 'prof_main' });
      // Literal `****` key preserved verbatim!
      expect((await svc.getConfig()).llm?.apiKey).toBe(literalStarsKey);

      const seenAuths: string[] = [];
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        const auth = new Headers(init?.headers).get('authorization') ?? '';
        seenAuths.push(`${String(url)}::${auth}`);
        if (String(url).endsWith('/models')) {
          return new Response(JSON.stringify({ data: [{ id: 'backup-chat' }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ model: 'backup-chat', choices: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });
      try {
        // Test NON-active profile `prof_backup` using masked key -> MUST authenticate with `prof_backup`'s key, NOT `prof_main`'s!
        const testRes = await svc.testConnection({
          target: 'llm',
          profileId: 'prof_backup',
          draft: {
            baseUrl: 'https://backup.example.com/v1',
            apiKey: 'sk-****2222',
            model: 'backup-chat',
          },
        });
        expect(testRes.ok).toBe(true);
        const modelsRes = await svc.listProviderModels({
          target: 'llm',
          profileId: 'prof_backup',
          draft: {
            baseUrl: 'https://backup.example.com/v1',
            apiKey: 'sk-****2222',
          },
        });
        expect(modelsRes.ok).toBe(true);
        expect(seenAuths).toEqual([
          'https://backup.example.com/v1/chat/completions::Bearer sk-backup-secret-key-2222',
          'https://backup.example.com/v1/models::Bearer sk-backup-secret-key-2222',
        ]);

        // Forged unknown profileId MUST NEVER inherit top-level saved key!
        const forgedRes = await svc.testConnection({
          target: 'llm',
          profileId: 'prof_nonexistent',
          draft: {
            baseUrl: 'https://main.example.com/v1',
            apiKey: 'sk-****9999',
            model: 'main-chat',
          },
        });
        expect(forgedRes.ok).toBe(false);
      } finally {
        fetchSpy.mockRestore();
      }

      // C. Bundle slide-media orphan exclusion, stale ref pruning, `isDemo: false` enforcement & future mistakeTag tolerance (P2-6A / P2-7A / P1-1A / P2-12B)
      const pptxPath = path.join(dir, 'bundle-clean.pptx');
      await writeSyntheticPptx(pptxPath, [
        {
          fileNum: 1,
          title: '课件页',
          paragraphs: [{ text: '正文内容测试。' }],
          images: [{ mediaName: 'pic.png', bytes: makeValidPng(48, 48, true) }],
        },
      ]);
      const pptCourse = await svc.createCourse({
        title: 'Bundle 审计课',
        files: [{ name: 'bundle-clean.pptx', filePath: pptxPath }],
      });
      const pptIng = await svc.ingestCourse(pptCourse.id);
      const pptSrc = pptIng.course.sources[0]!;
      // Plant an unreferenced orphan slide-media image on disk
      const orphanFile = path.join(
        svc.store.slideMediaDir(pptCourse.id, pptSrc.id),
        'simg_0123456789abcdef.png',
      );
      await fs.writeFile(orphanFile, makeValidPng(40, 40, true));

      const exported = await svc.exportCourseBundle(pptCourse.id);
      try {
        const z = await openZipArchive(exported.tempZipPath);
        const exportedMediaEntries = z.entries.filter((e) =>
          e.name.startsWith('artifacts/slide-media/'),
        );
        await z.close();
        // Orphan image MUST NOT be exported!
        expect(exportedMediaEntries.some((e) => e.name.includes('simg_0123456789abcdef.png'))).toBe(
          false,
        );
        expect(exportedMediaEntries).toHaveLength(1);

        // Craft bundle variant with `isDemo: true`, missing slide-media file, and future unknown `mistakeTag` in mastery.jsonl
        const baseZip = await openZipArchive(exported.tempZipPath);
        const reEntries: ZipWriteEntry[] = [];
        for (const e of baseZip.entries) {
          if (e.isDirectory || e.name.startsWith('artifacts/slide-media/')) continue;
          const buf = await baseZip.readEntryBuffer(e.name);
          if (e.name === 'course.json') {
            const obj = JSON.parse(buf.toString('utf8')) as Record<string, unknown>;
            obj.isDemo = true;
            reEntries.push({ name: e.name, data: JSON.stringify(obj) });
          } else {
            reEntries.push({ name: e.name, data: buf });
          }
        }
        reEntries.push({
          name: 'mastery.jsonl',
          data: `${JSON.stringify({
            op: 'set',
            questionId: 'q_future_1',
            chapterId: 'ch_01',
            at: '2026-06-01T10:00:00.000Z',
            entry: {
              questionId: 'q_future_1',
              chapterId: 'ch_01',
              status: 'wrong',
              mistakeTag: 'future_v2_tag',
              attempts: 2,
              updatedAt: '2026-06-01T10:00:00.000Z',
            },
          })}\n`,
        });
        await baseZip.close();
        const craftedZipPath = path.join(dir, 'crafted-import.tracenote.zip');
        await writeZipArchiveToFile(craftedZipPath, reEntries);

        const imp = await svc.importCourseBundle(craftedZipPath);
        // isDemo forced false -> deletable!
        expect(imp.course.isDemo).toBe(false);
        // Missing slideImageIds pruned from imported segment -> zero permanent 404s!
        const impSegs = await svc.store.loadParsedSegments(imp.course.id, pptSrc.id);
        expect(impSegs[0]!.slideImageIds).toBeUndefined();
        expect(imp.warnings?.some((w) => w.includes('缺失的课件图片引用'))).toBe(true);
        // Unknown future mistakeTag degraded to undefined while keeping status & attempts intact!
        const impMastery = await svc.store.loadCourseMasteryMap(imp.course.id);
        expect(impMastery.items['q_future_1']?.status).toBe('wrong');
        expect(impMastery.items['q_future_1']?.attempts).toBe(2);
        expect(impMastery.items['q_future_1']?.mistakeTag).toBeUndefined();
        expect(await svc.deleteCourse(imp.course.id)).toBe(true);
      } finally {
        await exported.cleanup();
      }

      // D. Mastery tag-only validation (P2-10B) & clear asymmetry (P2-13B)
      await svc.resetCourseMastery(DEMO_COURSE_ID);
      const demoQs = await svc.getCourseQuestions(DEMO_COURSE_ID);
      const dq1 = demoQs[0]!;
      const dq2 = demoQs[1]!;

      // Clear mistakeTag on unmarked question -> idempotent no-op (no 400!)
      const noopClear = await svc.setQuestionMastery(DEMO_COURSE_ID, {
        questionId: dq1.id,
        mistakeTag: null,
      });
      expect(noopClear.entry).toBeNull();

      // Status omitted + lastAnswer / incrementAttempt:true -> rejected with ValidationError!
      await svc.setQuestionMastery(DEMO_COURSE_ID, { questionId: dq1.id, status: 'wrong' });
      await expect(
        svc.setQuestionMastery(DEMO_COURSE_ID, {
          questionId: dq1.id,
          mistakeTag: 'concept',
          lastAnswer: 'B',
        }),
      ).rejects.toThrow(ValidationError);
      await expect(
        svc.setQuestionMastery(DEMO_COURSE_ID, {
          questionId: dq1.id,
          mistakeTag: 'concept',
          incrementAttempt: true,
        }),
      ).rejects.toThrow(ValidationError);

      // Dirty mastered entry with stale mistakeTag -> clearing persists clean entry!
      await fs.appendFile(
        svc.store.masteryPath(DEMO_COURSE_ID),
        `${JSON.stringify({
          op: 'set',
          questionId: dq2.id,
          chapterId: dq2.chapterId,
          at: '2026-06-01T12:00:00.000Z',
          entry: {
            questionId: dq2.id,
            chapterId: dq2.chapterId,
            dedupeHash: dq2.dedupeHash,
            status: 'mastered',
            mistakeTag: 'formula',
            attempts: 1,
            updatedAt: '2026-06-01T12:00:00.000Z',
          },
        })}\n`,
        'utf8',
      );
      const cleanedMastered = await svc.setQuestionMastery(DEMO_COURSE_ID, {
        questionId: dq2.id,
        mistakeTag: null,
      });
      expect(cleanedMastered.entry?.status).toBe('mastered');
      expect(cleanedMastered.entry?.mistakeTag).toBeUndefined();
      expect(
        (await svc.getCourseMastery(DEMO_COURSE_ID)).items[dq2.id]?.mistakeTag,
      ).toBeUndefined();

      // E. Exam rollback `stillOurs` protects concurrent tag-only mistakeTag edits (Model B P1-9)
      await svc.resetCourseMastery(DEMO_COURSE_ID);
      const paper = await svc.generateMockExam(DEMO_COURSE_ID, { count: 1, durationMinutes: 15 });
      const examQId = paper.questions[0]!.questionId;
      const origAppendExam = svc.store.appendExamRecord.bind(svc.store);
      let injected = false;
      const appendSpy = vi
        .spyOn(svc.store, 'appendExamRecord')
        .mockImplementation(async (cid, rec) => {
          if (!injected) {
            injected = true;
            // Concurrent tag-only edit lands right between mastery sync and exam persistence failure!
            await svc.setQuestionMastery(cid, {
              questionId: examQId,
              mistakeTag: 'approach',
            });
            throw new Error('Simulated disk failure on exams.jsonl');
          }
          return origAppendExam(cid, rec);
        });
      try {
        await expect(
          svc.submitExamSession(DEMO_COURSE_ID, {
            paperId: paper.id,
            responses: [{ questionId: examQId, userAnswer: '错误作答', manualOutcome: 'wrong' }],
            startedAt: new Date(Date.now() - 60_000).toISOString(),
            submittedAt: new Date().toISOString(),
            syncMastery: true,
          }),
        ).rejects.toThrow('Simulated disk failure');
      } finally {
        appendSpy.mockRestore();
      }
      // Concurrent tag-only edit MUST survive rollback intact!
      const afterRollback = (await svc.getCourseMastery(DEMO_COURSE_ID)).items[examQId];
      expect(afterRollback?.status).toBe('wrong');
      expect(afterRollback?.mistakeTag).toBe('approach');
    } finally {
      await svc.resetCourseMastery(DEMO_COURSE_ID).catch(() => undefined);
      await svc.saveConfig({
        llm: null,
        vlm: null,
        pdftoppmPath: '',
        profiles: [],
        activeProfileId: undefined,
        demoDismissed: false,
      });
    }
  });
});
