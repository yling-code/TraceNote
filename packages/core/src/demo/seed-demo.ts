import { parsePdfFile } from '../parsers/pdf-parser.js';
import { parseTextContent } from '../parsers/text-parser.js';
import { alignChaptersWithTranscripts } from '../pipeline/aligner.js';
import { buildAnkiCards, exportCardsToAnkiCsv } from '../pipeline/anki-builder.js';
import { materializeChapterOutput } from '../pipeline/chapter-generator.js';
import { chapterizeCourse } from '../pipeline/chapterer.js';
import { buildChapterRefContext } from '../pipeline/citation-validator.js';
import { estimateCourseCost } from '../pipeline/estimator.js';
import { deduplicateQuestions } from '../pipeline/question-deduper.js';
import { FSStore, sha256Hex } from '../storage/fs-store.js';
import {
  CURRENT_CHAPTERIZER_VERSION,
  DEMO_COURSE_ID,
  DEMO_SEED_VERSION,
  SCHEMA_VERSION,
} from '../types/constants.js';
import {
  AppConfigSchema,
  type ChapterNotesJSON,
  type Course,
  type Question,
  type Segment,
  type Source,
} from '../types/schemas.js';
import {
  DEMO_CHAPTER_OUTPUTS,
  DEMO_COURSE_DESC,
  DEMO_COURSE_TITLE,
  DEMO_PDF_SPEC,
  DEMO_TRANSCRIPT_SRT,
} from './demo-data.js';
import { buildSyntheticPdf } from './pdf-builder.js';

export async function seedDemoCourseIfNeeded(store: FSStore): Promise<Course> {
  const existing = await store.loadCourse(DEMO_COURSE_ID);
  if (
    existing &&
    existing.status === 'ready' &&
    (existing.demoSeedVersion ?? 1) >= DEMO_SEED_VERSION
  ) {
    return existing;
  }

  await store.ensureBaseDirs();
  const now = new Date().toISOString();
  const pdfBuf = buildSyntheticPdf(DEMO_PDF_SPEC);
  const srtBuf = Buffer.from(DEMO_TRANSCRIPT_SRT, 'utf8');
  const pdfRel = await store.writeRawFile(DEMO_COURSE_ID, 'calculus-handout.pdf', pdfBuf, {
    allowOverwrite: true,
  });
  const srtRel = await store.writeRawFile(DEMO_COURSE_ID, 'calculus-lecture.srt', srtBuf, {
    allowOverwrite: true,
  });

  const pdfSid = 'src_demo_pdf',
    srtSid = 'src_demo_srt';
  const parsedPdf = await parsePdfFile(
    store.resolveCourseSubpath(DEMO_COURSE_ID, pdfRel),
    pdfSid,
    'calculus-handout.pdf',
    false,
  );
  const parsedSrt = parseTextContent(DEMO_TRANSCRIPT_SRT, 'srt', srtSid);

  const sources: Source[] = [
    {
      id: pdfSid,
      courseId: DEMO_COURSE_ID,
      order: 0,
      kind: 'pdf',
      name: 'calculus-handout.pdf',
      relativePath: pdfRel,
      byteSize: pdfBuf.length,
      sha256: sha256Hex(pdfBuf),
      contentMode: 'lecture',
      pageCount: parsedPdf.pageCount,
      pages: parsedPdf.pages,
      outline: parsedPdf.outline,
      charCount: parsedPdf.charCount,
      createdAt: now,
    },
    {
      id: srtSid,
      courseId: DEMO_COURSE_ID,
      order: 1,
      kind: 'srt',
      name: 'calculus-lecture.srt',
      relativePath: srtRel,
      byteSize: srtBuf.length,
      sha256: sha256Hex(srtBuf),
      hasTimestamps: parsedSrt.hasTimestamps,
      durationSec: parsedSrt.durationSec,
      paragraphCount: parsedSrt.paragraphCount,
      charCount: parsedSrt.charCount,
      createdAt: now,
    },
  ];
  await Promise.all([
    store.saveParsedSegments(DEMO_COURSE_ID, pdfSid, parsedPdf.segments),
    store.saveParsedSegments(DEMO_COURSE_ID, srtSid, parsedSrt.segments),
  ]);

  const segsBySource = new Map<string, Segment[]>([
    [pdfSid, parsedPdf.segments],
    [srtSid, parsedSrt.segments],
  ]);
  const segMap = new Map([...parsedPdf.segments, ...parsedSrt.segments].map((s) => [s.id, s]));
  const chapters = alignChaptersWithTranscripts({
    chapters: chapterizeCourse({
      courseId: DEMO_COURSE_ID,
      sources,
      segmentsBySource: segsBySource,
      scanWarnings: parsedPdf.warnings,
    }),
    sources,
    segmentsBySource: segsBySource,
  });
  await store.saveChapters(DEMO_COURSE_ID, chapters);

  const notesList: ChapterNotesJSON[] = [],
    rawQs: Question[] = [];
  for (const ch of chapters) {
    const rawOut = DEMO_CHAPTER_OUTPUTS[ch.id];
    if (!rawOut) continue;
    const ctx = buildChapterRefContext({
      chapter: ch,
      modality: 'mixed',
      pureTextMode: true,
      sources,
      segmentMap: segMap,
    });
    for (const seg of parsedSrt.segments) {
      if (ch.transcriptSegmentIds.includes(seg.id)) {
        const code = `T${String(seg.index + 1).padStart(3, '0')}`;
        ctx.refMap.set(code, {
          refCode: code,
          segment: seg,
          source: sources[1]!,
          multiSameModality: false,
        });
      }
    }
    const mat = materializeChapterOutput({
      courseId: DEMO_COURSE_ID,
      chapter: ch,
      parsed: rawOut,
      ctx,
      inputHash: sha256Hex(`demo:${ch.id}:${SCHEMA_VERSION}`, 16),
      providerModel: 'pre-generated-demo',
      generatedAt: now,
      usage: { inputTokens: 0, outputTokens: 0, estimatedCost: 0, currency: 'CNY' },
    });
    await Promise.all([
      store.saveChapterNotes(DEMO_COURSE_ID, mat.notes),
      store.saveChapterQuestions(DEMO_COURSE_ID, mat.questionsArtifact),
    ]);
    notesList.push(mat.notes);
    rawQs.push(...mat.questionsArtifact.questions);
  }

  const dedupedQs = deduplicateQuestions(rawQs);
  const ankiCards = buildAnkiCards({ courseId: DEMO_COURSE_ID, notesList, questions: dedupedQs });
  await store.saveAnkiCards(DEMO_COURSE_ID, ankiCards);
  await store.saveAnkiCsv(DEMO_COURSE_ID, exportCardsToAnkiCsv(ankiCards, DEMO_COURSE_TITLE));

  const draft: Course = {
    id: DEMO_COURSE_ID,
    title: DEMO_COURSE_TITLE,
    description: DEMO_COURSE_DESC,
    isDemo: true,
    chapterizerVersion: CURRENT_CHAPTERIZER_VERSION,
    demoSeedVersion: DEMO_SEED_VERSION,
    modality: 'mixed',
    status: 'ready',
    sources,
    scanWarnings: parsedPdf.warnings,
    stats: {
      chapterCount: chapters.length,
      completedChapterCount: notesList.length,
      questionCount: dedupedQs.length,
      ankiCardCount: ankiCards.length,
    },
    createdAt: now,
    updatedAt: now,
  };
  const finalCourse: Course = {
    ...draft,
    estimate: estimateCourseCost(draft, chapters, AppConfigSchema.parse({})),
  };
  await store.saveCourse(finalCourse);
  return finalCourse;
}
