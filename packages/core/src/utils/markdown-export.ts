import type {
  Chapter,
  ChapterNotesJSON,
  Citation,
  Course,
  Diagram,
  Question,
  QuestionMasteryEntry,
} from '../types/schemas.js';
import { formatChapterBreadcrumb } from './chapter-groups.js';
import { resolveQuestionAnswerStatus, sanitizeDiagramSvg } from './diagram-utils.js';
import {
  buildMasteryHashIndex,
  filterQuestionsByMastery,
  resolveQuestionMastery,
  stripMathDelimiters,
  type MasteryFilterMode,
} from './quiz-utils.js';

const TYPE_LABELS: Record<Question['type'], string> = {
  choice: '选择题',
  fill_blank: '填空题',
  short_answer: '简答题',
  calculation: '计算/证明题',
};

const DIFF_LABELS: Record<Question['difficulty'], string> = {
  easy: '基础',
  medium: '进阶',
  hard: '综合',
};

const STATUS_LABELS: Record<NonNullable<Question['answerStatus']>, string> = {
  official: '官方答案',
  inferred: 'AI 解答',
  user_edited: '自订答案',
  pending: '待解答',
};

function formatCitationsInline(citations: Citation[]): string {
  const labels = citations.map((c) => c.label.trim()).filter(Boolean);
  if (!labels.length) return '';
  return labels.map((l) => `\`[${l}]\``).join(' ');
}

function computeSafeBacktickFence(code: string): string {
  let maxRun = 2;
  const matches = code.match(/`+/g);
  if (matches) {
    for (const m of matches) {
      if (m.length > maxRun) maxRun = m.length;
    }
  }
  return '`'.repeat(maxRun + 1);
}

function renderDiagramMarkdown(diagram?: Diagram): string[] {
  if (!diagram) return [];
  const lines: string[] = [];
  if (diagram.kind === 'mermaid') {
    const code = diagram.code.trim();
    if (!code) return [];
    if (diagram.caption?.trim()) {
      lines.push(`*图示：${diagram.caption.trim()}*`, '');
    }
    const fence = computeSafeBacktickFence(code);
    lines.push(`${fence}mermaid`, code, fence, '');
    return lines;
  }

  // P2-1: Always re-sanitize raw SVG before emitting into Markdown (Typora/Obsidian render raw HTML/SVG)
  const safeSvg = sanitizeDiagramSvg(diagram.code);
  if (!safeSvg) return [];
  if (diagram.caption?.trim()) {
    lines.push(`*图示：${diagram.caption.trim()}*`, '');
  }
  lines.push(safeSvg, '');
  return lines;
}

function renderQuestionMarkdown(
  q: Question,
  index: number,
  extra?: { masteryLabel?: string; lastAnswer?: string },
): string[] {
  const ansStatus = resolveQuestionAnswerStatus(q);
  const titleParts = [
    `#### ${index}.`,
    q.sourceNumber ? `**${q.sourceNumber}**` : '',
    `[${TYPE_LABELS[q.type]} · ${DIFF_LABELS[q.difficulty]}]`,
    extra?.masteryLabel ? `\`${extra.masteryLabel}\`` : '',
    formatCitationsInline(q.citations),
  ].filter(Boolean);

  const lines: string[] = [titleParts.join(' '), '', q.stem.trim(), ''];

  if (q.stemImageIds?.length) {
    lines.push(`*原书题图*：${q.stemImageIds.map((id) => `\`${id}\``).join('、')}`, '');
  }

  if (q.type === 'choice' && q.options?.length) {
    for (const opt of q.options) {
      lines.push(`- ${opt.trim()}`);
    }
    lines.push('');
  }

  if (extra?.lastAnswer?.trim()) {
    lines.push(`- **上次作答**：${extra.lastAnswer.trim()}`);
  }

  if (ansStatus === 'pending' || !q.answer.trim()) {
    lines.push(`- **答案**：*（待解答）*`);
  } else {
    lines.push(`- **答案（${STATUS_LABELS[ansStatus]}）**：${q.answer.trim()}`);
  }
  if (q.explanation.trim()) {
    lines.push(`- **解析**：${q.explanation.trim()}`);
  }
  lines.push('');

  if (q.diagram) {
    lines.push(...renderDiagramMarkdown(q.diagram));
  }
  if (q.userNote?.trim()) {
    lines.push(`> **个人笔记**：${q.userNote.trim().replace(/\r?\n/g, '\n> ')}`, '');
  }
  if (q.userImageIds?.length) {
    lines.push(`*附注图片*：${q.userImageIds.map((id) => `\`${id}\``).join('、')}`, '');
  }

  return lines;
}

export interface ExportCourseNotesMarkdownParams {
  course: Pick<Course, 'title' | 'description'>;
  chapters: Chapter[];
  notesByChapterId: Map<string, ChapterNotesJSON> | Record<string, ChapterNotesJSON>;
  questionsByChapterId?: Map<string, Question[]> | Record<string, Question[]>;
  exportedAt?: string;
}

function getFromMapOrRecord<V>(
  src: Map<string, V> | Record<string, V> | undefined,
  key: string,
): V | undefined {
  if (!src) return undefined;
  return src instanceof Map ? src.get(key) : src[key];
}

/**
 * Pure Markdown exporter for full course notes (Obsidian / Typora / GitHub friendly):
 * preserves `$...$` / `$$...$$` LaTeX, page citations, user notes, and fenced `mermaid` blocks.
 */
export function exportCourseNotesToMarkdown(params: ExportCourseNotesMarkdownParams): string {
  const { course, chapters, notesByChapterId, questionsByChapterId } = params;
  const exportedAt = params.exportedAt ?? new Date().toISOString().slice(0, 10);
  const lines: string[] = [`# ${course.title}`, ''];
  if (course.description?.trim()) {
    lines.push(`> ${course.description.trim()}`, '');
  }
  lines.push(`- 导出日期：${exportedAt}`, `- 章节数：${chapters.length}`, '', '---', '');

  for (const ch of chapters) {
    const breadcrumb = formatChapterBreadcrumb(ch);
    const pageTag =
      ch.pageStart && ch.pageEnd
        ? `（p.${ch.pageStart}${ch.pageEnd !== ch.pageStart ? `–p.${ch.pageEnd}` : ''}）`
        : '';
    lines.push(`## ${breadcrumb}${pageTag}`, '');

    const notes = getFromMapOrRecord(notesByChapterId, ch.id);
    if (notes) {
      if (notes.summary.overview.trim()) {
        lines.push('### 核心概览', '', notes.summary.overview.trim(), '');
      }
      if (notes.summary.keyTakeaways.length) {
        lines.push('### 核心要点', '');
        for (const p of notes.summary.keyTakeaways) {
          const cites = formatCitationsInline(p.citations);
          lines.push(`- ${p.text.trim()}${cites ? ` ${cites}` : ''}`);
        }
        lines.push('');
      }
      if (notes.summary.examFocus.length) {
        lines.push('### 考前聚焦', '');
        for (const p of notes.summary.examFocus) {
          const cites = formatCitationsInline(p.citations);
          lines.push(`- ${p.text.trim()}${cites ? ` ${cites}` : ''}`);
        }
        lines.push('');
      }
      if (notes.formulas.length) {
        lines.push('### 必背公式', '');
        for (const f of notes.formulas) {
          const cites = formatCitationsInline(f.citations);
          const cleanTex = stripMathDelimiters(f.latex);
          lines.push(`#### ${f.name.trim()}${cites ? ` ${cites}` : ''}`, '');
          lines.push('$$', cleanTex, '$$', '');
          if (f.variables.trim()) lines.push(`- 符号说明：${f.variables.trim()}`);
          if (f.conditions?.trim()) lines.push(`- 适用条件：${f.conditions.trim()}`);
          lines.push('');
        }
      }
      if (notes.full.concepts.length) {
        lines.push('### 核心概念', '');
        for (const c of notes.full.concepts) {
          const cites = formatCitationsInline(c.citations);
          lines.push(`#### ${c.title.trim()}${cites ? ` ${cites}` : ''}`, '');
          lines.push(c.explanation.trim(), '');
          lines.push(...renderDiagramMarkdown(c.diagram));
        }
      }
      if (notes.full.derivations.length) {
        lines.push('### 关键推导', '');
        for (const d of notes.full.derivations) {
          const cites = formatCitationsInline(d.citations);
          lines.push(`#### ${d.title.trim()}${cites ? ` ${cites}` : ''}`, '');
          d.steps.forEach((st, si) => lines.push(`${si + 1}. ${st.trim()}`));
          lines.push('');
          lines.push(...renderDiagramMarkdown(d.diagram));
        }
      }
      if (notes.full.examples.length) {
        lines.push('### 经典例题', '');
        for (const ex of notes.full.examples) {
          const cites = formatCitationsInline(ex.citations);
          lines.push(`#### ${ex.title.trim()}${cites ? ` ${cites}` : ''}`, '');
          lines.push(`- **题目**：${ex.problem.trim()}`);
          lines.push(`- **解答**：${ex.solution.trim()}`, '');
        }
      }
      if (notes.full.pitfalls.length) {
        lines.push('### 易错陷阱', '');
        for (const pf of notes.full.pitfalls) {
          const cites = formatCitationsInline(pf.citations);
          lines.push(`- ${pf.text.trim()}${cites ? ` ${cites}` : ''}`);
        }
        lines.push('');
      }
      if (notes.supplements.length) {
        lines.push('### 课堂口头补充', '');
        for (const sup of notes.supplements) {
          const cites = formatCitationsInline(sup.citations);
          lines.push(`#### ${sup.title.trim()}${cites ? ` ${cites}` : ''}`, '');
          lines.push(sup.content.trim(), '');
        }
      }
    } else {
      lines.push('*（本章尚未生成笔记）*', '');
    }

    const chQs = getFromMapOrRecord(questionsByChapterId, ch.id) ?? [];
    if (chQs.length) {
      lines.push('### 章节习题', '');
      chQs.forEach((q, idx) => {
        lines.push(...renderQuestionMarkdown(q, idx + 1));
      });
    }

    lines.push('---', '');
  }

  return `${lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()}\n`;
}

export interface ExportMistakeBookMarkdownParams {
  course: Pick<Course, 'title'>;
  chapters: Chapter[];
  questions: Question[];
  masteryMap: Record<string, QuestionMasteryEntry>;
  filterMode?: Extract<MasteryFilterMode, 'needs_review' | 'wrong' | 'review' | 'all'>;
  exportedAt?: string;
}

/**
 * Pure Markdown exporter for Mistake & Review Notebook:
 * preserves `$...$` LaTeX, page citations, user notes, and fenced `mermaid` blocks.
 */
export function exportMistakeBookToMarkdown(params: ExportMistakeBookMarkdownParams): string {
  const { course, chapters, questions, masteryMap } = params;
  const filterMode = params.filterMode ?? 'needs_review';
  const exportedAt = params.exportedAt ?? new Date().toISOString().slice(0, 10);
  const hashIndex = buildMasteryHashIndex(masteryMap);
  const selected = filterQuestionsByMastery(questions, masteryMap, filterMode);

  let wrongCount = 0;
  let reviewCount = 0;
  for (const q of selected) {
    const st = resolveQuestionMastery(q, masteryMap, hashIndex)?.status;
    if (st === 'wrong') wrongCount++;
    else if (st === 'review') reviewCount++;
  }

  const lines: string[] = [
    `# ${course.title} · 错题与待复习本`,
    '',
    `- 导出日期：${exportedAt}`,
    `- 收录题数：${selected.length} 题（错题 ${wrongCount} 题 · 再看一遍 ${reviewCount} 题）`,
    '',
    '---',
    '',
  ];

  if (!selected.length) {
    lines.push('当前范围内暂无标记为错题或待复习的题目。', '');
    return `${lines.join('\n').trimEnd()}\n`;
  }

  const chapterMap = new Map(chapters.map((c) => [c.id, c]));
  const byChapter = new Map<string, Question[]>();
  for (const q of selected) {
    const list = byChapter.get(q.chapterId) ?? [];
    list.push(q);
    byChapter.set(q.chapterId, list);
  }

  const orderedChapterIds = [
    ...chapters.map((c) => c.id).filter((id) => byChapter.has(id)),
    ...[...byChapter.keys()].filter((id) => !chapterMap.has(id)),
  ];

  for (const chId of orderedChapterIds) {
    const ch = chapterMap.get(chId);
    const chTitle = ch ? formatChapterBreadcrumb(ch) : chId;
    lines.push(`## ${chTitle}`, '');
    const qs = byChapter.get(chId) ?? [];
    qs.forEach((q, idx) => {
      const m = resolveQuestionMastery(q, masteryMap, hashIndex);
      const masteryLabel =
        m?.status === 'wrong' ? '错题' : m?.status === 'review' ? '再看一遍' : undefined;
      lines.push(
        ...renderQuestionMarkdown(q, idx + 1, {
          masteryLabel,
          lastAnswer: m?.lastAnswer,
        }),
      );
    });
    lines.push('---', '');
  }

  return `${lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()}\n`;
}
