'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  MISTAKE_TAG_VALUES,
  MS_PER_DAY,
  buildMasteryHashIndex,
  computeDueReviewSummary,
  computeNextReviewState,
  detectFigureQuestion,
  exportMistakeBookToMarkdown,
  filterQuestionsByMastery,
  filterQuestionsByMistakeTag,
  formatChapterBreadcrumb,
  getChapterGroupTitle,
  getChapterParentLabels,
  gradeChoiceAnswer,
  groupChaptersByParent,
  isCoursewareSourceKind,
  isQuestionDueForReview,
  parseStrictIsoTimestampMs,
  resolveChapterIdsForScope,
  resolveEntryNextReviewAtMs,
  resolveQuestionAnswerStatus,
  resolveQuestionMastery,
  resolveQuestionOrigin,
  summarizeMastery,
  summarizeMistakeTags,
  type Capabilities,
  type Chapter,
  type Citation,
  type Course,
  type MasteryStatus,
  type MistakeTag,
  type MistakeTagFilter,
  type Question,
  type QuestionAnswerStatus,
  type QuestionMasteryEntry,
  type QuestionOriginKind,
  type QuestionTutorHistoryItem,
  type Source,
} from '@course-notes/core/shared';
import {
  clearLocalMasteryScopeWithStatus,
  getLocalMasteryStorageKey,
  loadLocalMasteryMap,
  updateLocalQuestionMasteryWithStatus,
  updateLocalQuestionMistakeTag,
} from '@/lib/local-mastery';
import {
  IconChat,
  IconDownload,
  IconEdit,
  IconPage,
  IconPrint,
  IconSearch,
  IconSpark,
} from './BrandIcons';
import { QuestionBridgeModal, type QuestionBridgeModalMode } from './BridgeModals';
import { CitationBadgeList } from './CitationBadge';
import { DiagramBlock } from './DiagramBlock';
import { MathText } from './MathText';
import { MediaLightbox, PdfPageInlinePreview } from './PdfPageInlinePreview';
import { isKeyboardShortcutBlocked } from './ReaderNavControls';
import { SlidePageInlinePreview } from './SlidePane';

const TYPE_LABEL: Record<Question['type'], string> = {
  choice: '选择题',
  fill_blank: '填空题',
  short_answer: '简答题',
  calculation: '计算与证明',
};

const DIFF_LABEL: Record<Question['difficulty'], string> = {
  easy: '基础',
  medium: '进阶',
  hard: '综合',
};

const MASTERY_BADGE: Record<MasteryStatus, { label: string; cls: string }> = {
  mastered: { label: '已掌握', cls: 'tag tag-green' },
  review: { label: '再看一遍', cls: 'tag tag-amber' },
  wrong: { label: '错题', cls: 'tag tag-danger' },
};

const ANSWER_STATUS_BADGE: Record<QuestionAnswerStatus, { label: string; cls: string }> = {
  pending: { label: '待补答案', cls: 'tag tag-amber' },
  official: { label: '官方答案', cls: 'tag' },
  inferred: { label: '模型解答', cls: 'tag tag-amber' },
  user_edited: { label: '已手改', cls: 'tag tag-green' },
};

export type QuizSourceFilter =
  'all' | 'pending' | 'official' | 'inferred' | 'user_edited' | 'figure';

export interface ResolvedPdfTarget {
  sourceId: string;
  sourceKind: 'pdf' | 'pptx';
  sourceName?: string;
  page: number;
  citation: Citation;
  isAnswerKey: boolean;
}

const ANSWER_FIGURE_HINT_RE =
  /(?:如图|下图|上图|图中|图示|所示|见图|附图|图\s*\d|作图|画图|插图|示意图|结构图|流程图|状态图|方框图|电路图|信号流图|波形图|曲线图|函数图像|受力图|根轨迹|伯德图|奈奎斯特图|相平面|树(?!立|木|林)|有向图|无向图|坐标系|数轴|\[插图|Figure\s*\d|Fig\.\s*\d)/i;

export function answerMentionsFigure(q: Pick<Question, 'answer' | 'explanation'>): boolean {
  return ANSWER_FIGURE_HINT_RE.test(`${q.answer ?? ''}\n${q.explanation ?? ''}`);
}

export function resolveQuestionPdfTargets(
  q: Pick<Question, 'chapterId' | 'citations'>,
  chapters: Chapter[],
  sources?: Source[],
): {
  questionPdf: ResolvedPdfTarget | null;
  answerKeyPdfs: ResolvedPdfTarget[];
} {
  const coursewareSources = (sources ?? []).filter((s) => isCoursewareSourceKind(s.kind));
  const sourceById = new Map(coursewareSources.map((s) => [s.id, s]));
  const answerKeyIds = new Set(
    coursewareSources.filter((s) => s.contentMode === 'answer_key').map((s) => s.id),
  );
  const defaultBodySource =
    coursewareSources.find((s) => s.contentMode !== 'answer_key') ?? coursewareSources[0];
  const chapter = chapters.find((c) => c.id === q.chapterId);

  let questionPdf: ResolvedPdfTarget | null = null;
  const answerKeyPdfs: ResolvedPdfTarget[] = [];
  const seenAnsKeys = new Set<string>();

  for (const cite of q.citations) {
    if (
      (cite.kind !== 'pdf' && cite.kind !== 'pptx') ||
      typeof cite.page !== 'number' ||
      cite.page < 1
    ) {
      continue;
    }
    const isAnswerKeyByLabel = /答案册/.test(cite.label);
    const isAnswerKeyBySource = Boolean(cite.sourceId && answerKeyIds.has(cite.sourceId));
    const isAnswerKey = isAnswerKeyByLabel || isAnswerKeyBySource;

    const fallbackSourceId = isAnswerKey
      ? coursewareSources.find((s) => s.contentMode === 'answer_key')?.id
      : (chapter?.pdfSourceId ?? defaultBodySource?.id);
    const resolvedSourceId = cite.sourceId ?? fallbackSourceId;
    if (!resolvedSourceId) continue;

    const srcMeta = sourceById.get(resolvedSourceId);
    const sourceKind: 'pdf' | 'pptx' =
      srcMeta?.kind === 'pptx' || (!srcMeta && cite.kind === 'pptx') ? 'pptx' : 'pdf';
    const target: ResolvedPdfTarget = {
      sourceId: resolvedSourceId,
      sourceKind,
      sourceName: srcMeta?.name,
      page: cite.page,
      citation: cite.sourceId ? cite : { ...cite, sourceId: resolvedSourceId },
      isAnswerKey,
    };

    if (isAnswerKey) {
      const dedupeKey = `${target.sourceId}:${target.page}`;
      if (!seenAnsKeys.has(dedupeKey)) {
        seenAnsKeys.add(dedupeKey);
        answerKeyPdfs.push(target);
      }
    } else if (!questionPdf) {
      questionPdf = target;
    }
  }

  return { questionPdf, answerKeyPdfs };
}

function normalizeSearchProblemToken(text: string): string {
  return text
    .toLowerCase()
    .replace(/[–—－.．]/g, '-')
    .replace(/\s+/g, '');
}

export type QuizOriginFilter = 'all' | QuestionOriginKind;
export type QuizMasteryFilter = 'all' | 'due_today' | 'needs_review' | 'unmarked' | 'mastered';
export type QuizViewMode = 'list' | 'focus';

export const QUIZ_MISTAKE_TAG_LABELS: Record<MistakeTag, string> = {
  concept: '概念不清',
  formula: '公式记错',
  calculation: '计算粗心',
  diagram: '不会画图',
  approach: '思路卡壳',
};

const MAX_STEM_IMAGES_PER_CARD = 4;

export function parseInitialMasteryFilter(raw?: string | null): QuizMasteryFilter {
  if (raw === 'due_today' || raw === 'needs_review' || raw === 'unmarked' || raw === 'mastered') {
    return raw;
  }
  return 'all';
}

export function formatQuestionReviewHint(
  entry:
    | Pick<QuestionMasteryEntry, 'status' | 'nextReviewAt' | 'lastReviewedAt' | 'updatedAt'>
    | undefined
    | null,
  nowMs: number = Date.now(),
): { label: string; isDue: boolean } | null {
  if (!entry) return null;
  if (isQuestionDueForReview(entry, nowMs)) {
    return { label: '已到期', isDue: true };
  }
  const dueMs = resolveEntryNextReviewAtMs(entry);
  if (dueMs === null) return null;
  const diffMs = dueMs - nowMs;
  if (diffMs <= 60 * 60 * 1000) {
    return { label: '1 小时内复习', isDue: false };
  }
  if (diffMs < 20 * 60 * 60 * 1000) {
    return {
      label: `${Math.max(1, Math.round(diffMs / (60 * 60 * 1000)))} 小时后复习`,
      isDue: false,
    };
  }
  return { label: `${Math.max(1, Math.round(diffMs / MS_PER_DAY))} 天后复习`, isDue: false };
}

export function formatTutorReplyNoteBlock(
  userQuestion: string | undefined,
  assistantReply: string,
): string {
  const cleanQ = (userQuestion ?? '').trim();
  const cleanA = assistantReply.trim();
  if (!cleanA) return '';
  return cleanQ ? `【追问】${cleanQ}\n【助教】${cleanA}` : `【助教答疑】${cleanA}`;
}

export function formatTutorReplyForUserNote(
  existingNote: string | undefined,
  userQuestion: string | undefined,
  assistantReply: string,
): string {
  const base = (existingNote ?? '').trim();
  const block = formatTutorReplyNoteBlock(userQuestion, assistantReply);
  if (!block) return base;
  if (!base) return block;
  if (base.includes(block)) return base;
  return `${base}\n\n${block}`;
}

/** Collect at most the latest 6 complete `(user, assistant)` pairs (with server turnToken signatures). */
export function buildTutorHistoryPayload(
  turns: Array<{ role: 'user' | 'assistant'; content: string; turnToken?: string }>,
): QuestionTutorHistoryItem[] {
  const pairsReversed: Array<[QuestionTutorHistoryItem, QuestionTutorHistoryItem]> = [];
  for (let i = turns.length - 1; i >= 1 && pairsReversed.length < 6;) {
    const cur = turns[i]!;
    const prev = turns[i - 1]!;
    if (cur.role === 'assistant' && prev.role === 'user') {
      pairsReversed.push([
        { role: 'user', content: prev.content },
        {
          role: 'assistant',
          content: cur.content,
          ...(cur.turnToken ? { signature: cur.turnToken } : {}),
        },
      ]);
      i -= 2;
    } else {
      i -= 1;
    }
  }
  pairsReversed.reverse();
  const out: QuestionTutorHistoryItem[] = [];
  for (const [u, a] of pairsReversed) out.push(u, a);
  return out;
}

export function filterQuestionsForQuizView(params: {
  questions: Question[];
  masteryMap: Record<string, QuestionMasteryEntry>;
  masteryFilter: QuizMasteryFilter;
  mistakeTagFilter?: MistakeTagFilter;
  sourceFilter: QuizSourceFilter;
  searchQuery: string;
  chapterTitleById?: Map<string, string>;
  originFilter?: QuizOriginFilter;
  chapterKindById?: Map<string, 'lecture' | 'exercise'>;
  nowMs?: number;
}): Question[] {
  const afterOrigin =
    !params.originFilter || params.originFilter === 'all'
      ? params.questions
      : params.questions.filter(
          (q) =>
            resolveQuestionOrigin(q, params.chapterKindById?.get(q.chapterId)) ===
            params.originFilter,
        );

  const afterMastery = filterQuestionsByMastery(
    afterOrigin,
    params.masteryMap,
    params.masteryFilter,
    params.nowMs,
  );

  const afterMistakeTag =
    !params.mistakeTagFilter || params.mistakeTagFilter === 'all'
      ? afterMastery
      : filterQuestionsByMistakeTag(afterMastery, params.masteryMap, params.mistakeTagFilter);

  const afterSource =
    params.sourceFilter === 'all'
      ? afterMistakeTag
      : afterMistakeTag.filter((q) => {
          if (params.sourceFilter === 'figure') {
            const chKind = params.chapterKindById?.get(q.chapterId);
            if (chKind && chKind !== 'exercise') return false;
            return detectFigureQuestion(q).hasFigure;
          }
          if (params.sourceFilter === 'official') {
            const chKind = params.chapterKindById?.get(q.chapterId);
            if (chKind && resolveQuestionOrigin(q, chKind) === 'ai_generated') {
              return false;
            }
          }
          return resolveQuestionAnswerStatus(q) === params.sourceFilter;
        });

  const rawQuery = params.searchQuery.trim().toLowerCase();
  if (!rawQuery) return afterSource;

  const normQuery = normalizeSearchProblemToken(rawQuery);
  return afterSource.filter((q, idx) => {
    const chTitle = params.chapterTitleById?.get(q.chapterId) ?? '';
    const idxLabel = `#${String(idx + 1).padStart(2, '0')}`;
    const haystack = [
      idxLabel,
      q.sourceNumber ?? '',
      q.stem,
      ...(q.options ?? []),
      q.answer,
      q.explanation,
      q.userNote ?? '',
      chTitle,
    ]
      .join('\n')
      .toLowerCase();

    if (haystack.includes(rawQuery)) return true;
    if (q.sourceNumber && normalizeSearchProblemToken(q.sourceNumber).includes(normQuery)) {
      return true;
    }
    return false;
  });
}

export { detectFigureQuestion };

function parseScopeValue(scope: string): { chapterId?: string; parentTitle?: string } {
  if (scope.startsWith('ch:')) return { chapterId: scope.slice(3) };
  if (scope.startsWith('parent:')) return { parentTitle: scope.slice(7) };
  return {};
}

interface QuestionEditorDraft {
  answer: string;
  explanation: string;
  userNote: string;
  userImageIds: string[];
}

interface TutorChatTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  pairedQuestion?: string;
  turnToken?: string;
  usedVision?: boolean;
  fallbackNotice?: string;
  model?: string;
  savedToNote?: boolean;
}

export interface QuizExternalFocusRequest {
  chapterId?: string | null;
  masteryFilter?: QuizMasteryFilter | null;
  questionId?: string | null;
  nonce: number;
}

export function QuizPanel({
  courseId,
  courseTitle,
  chapters,
  sources,
  isDemo = false,
  readOnlyDemo = false,
  useMock = false,
  hasVlm = false,
  capabilitiesMode = 'unconfigured',
  initialChapterId = null,
  initialMasteryFilter = null,
  externalFocusRequest = null,
  onJump,
  onTotalCountChange,
  onCourseStatsUpdated,
}: {
  courseId: string;
  courseTitle?: string;
  chapters: Chapter[];
  sources?: Source[];
  isDemo?: boolean;
  readOnlyDemo?: boolean;
  useMock?: boolean;
  hasVlm?: boolean;
  capabilitiesMode?: Capabilities['mode'];
  initialChapterId?: string | null;
  initialMasteryFilter?: string | null;
  externalFocusRequest?: QuizExternalFocusRequest | null;
  onJump: (c: Citation) => void;
  onTotalCountChange?: (total: number) => void;
  onCourseStatsUpdated?: () => Promise<void> | void;
}) {
  const [scope, setScope] = useState<string>(() =>
    initialChapterId ? `ch:${initialChapterId}` : 'all',
  );
  const [masteryFilter, setMasteryFilter] = useState<QuizMasteryFilter>(() =>
    parseInitialMasteryFilter(initialMasteryFilter),
  );
  const [mistakeTagFilter, setMistakeTagFilter] = useState<MistakeTagFilter>('all');
  const [originFilter, setOriginFilter] = useState<QuizOriginFilter>('all');
  const [sourceFilter, setSourceFilter] = useState<QuizSourceFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<QuizViewMode>('list');
  const [focusIndex, setFocusIndex] = useState(0);

  const [questions, setQuestions] = useState<Question[]>([]);
  const [masteryMap, setMasteryMap] = useState<Record<string, QuestionMasteryEntry>>({});
  const [loading, setLoading] = useState(true);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [savingById, setSavingById] = useState<Record<string, boolean>>({});
  const masteryReqSeqRef = useRef<Record<string, number>>({});
  const lastMasteryShortcutAtRef = useRef<number>(0);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [localFallbackActive, setLocalFallbackActive] = useState(readOnlyDemo);
  const [masteryNotice, setMasteryNotice] = useState<string | null>(null);

  // Hidden question management (soft-hide via override layer; never mutates base questions/official answers)
  const [hiddenCount, setHiddenCount] = useState(0);
  const [showHiddenQuestions, setShowHiddenQuestions] = useState(false);
  const [hiddenQuestions, setHiddenQuestions] = useState<Question[]>([]);
  const [hiddenListLoading, setHiddenListLoading] = useState(false);
  const [hidingMap, setHidingMap] = useState<Record<string, boolean>>({});
  const [hiddenUndo, setHiddenUndo] = useState<{ question: Question } | null>(null);
  const [hideActionError, setHideActionError] = useState<string | null>(null);

  // Per-question inline PDF figure expand/collapse overrides
  const [stemPdfExpanded, setStemPdfExpanded] = useState<Record<string, boolean>>({});
  const [answerPdfExpanded, setAnswerPdfExpanded] = useState<Record<string, boolean>>({});

  // Single-question on-demand AI solving states
  const [solvingMap, setSolvingMap] = useState<Record<string, 'text' | 'vision' | 'diagram_only'>>(
    {},
  );
  const [solveErrors, setSolveErrors] = useState<
    Record<string, { message: string; offerTextFallback: boolean }>
  >({});

  // Inline answer & note editor + Ctrl+V image upload states
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<QuestionEditorDraft>({
    answer: '',
    explanation: '',
    userNote: '',
    userImageIds: [],
  });
  const [savingEditId, setSavingEditId] = useState<string | null>(null);
  const [uploadingImgId, setUploadingImgId] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [zoomedUserImage, setZoomedUserImage] = useState<{ url: string; title: string } | null>(
    null,
  );
  const [deletingStemImgKey, setDeletingStemImgKey] = useState<string | null>(null);
  const [stemImageErrors, setStemImageErrors] = useState<Record<string, string>>({});

  // Single-question AI Tutor follow-up drawer states
  const [tutorOpenMap, setTutorOpenMap] = useState<Record<string, boolean>>({});
  const [tutorThreads, setTutorThreads] = useState<Record<string, TutorChatTurn[]>>({});
  const [tutorInputs, setTutorInputs] = useState<Record<string, string>>({});
  const [tutorIncludeImageMap, setTutorIncludeImageMap] = useState<Record<string, boolean>>({});
  const [tutorAskingMap, setTutorAskingMap] = useState<Record<string, boolean>>({});
  const [tutorErrors, setTutorErrors] = useState<Record<string, string>>({});
  const [savingTutorNoteTurnId, setSavingTutorNoteTurnId] = useState<string | null>(null);

  // Zero-API manual single-question bridge states
  const isApiConfigured = capabilitiesMode !== 'unconfigured';
  const [moreMenuOpenMap, setMoreMenuOpenMap] = useState<Record<string, boolean>>({});
  const [bridgeModalTarget, setBridgeModalTarget] = useState<{
    question: Question;
    label: string;
    initialMode: QuestionBridgeModalMode;
  } | null>(null);

  // Same-concept variant generation & highlight states
  const [generatingVariantsMap, setGeneratingVariantsMap] = useState<Record<string, boolean>>({});
  const [variantResultsMap, setVariantResultsMap] = useState<
    Record<string, { addedIds: string[]; message: string; isError?: boolean }>
  >({});
  const [highlightedQuestionId, setHighlightedQuestionId] = useState<string | null>(null);
  const pendingScrollQuestionIdRef = useRef<string | null>(null);

  // Print mode expands visible answers cleanly during window.print()
  const [isPrinting, setIsPrinting] = useState(false);

  const [showMorePicker, setShowMorePicker] = useState(false);
  const [moreTargetChapterId, setMoreTargetChapterId] = useState(chapters[0]?.id ?? '');
  const [generatingMore, setGeneratingMore] = useState(false);
  const [moreNotice, setMoreNotice] = useState<string | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);

  useEffect(() => {
    if (initialChapterId) {
      setScope(`ch:${initialChapterId}`);
    }
  }, [initialChapterId]);

  useEffect(() => {
    if (!externalFocusRequest) return;
    if (externalFocusRequest.chapterId !== undefined) {
      setScope(externalFocusRequest.chapterId ? `ch:${externalFocusRequest.chapterId}` : 'all');
    }
    if (
      externalFocusRequest.masteryFilter !== undefined &&
      externalFocusRequest.masteryFilter !== null
    ) {
      setMasteryFilter(externalFocusRequest.masteryFilter);
    }
    if (externalFocusRequest.questionId) {
      setMasteryFilter('all');
      setMistakeTagFilter('all');
      setOriginFilter('all');
      setSourceFilter('all');
      setSearchQuery('');
      setHighlightedQuestionId(externalFocusRequest.questionId);
      pendingScrollQuestionIdRef.current = externalFocusRequest.questionId;
    }
  }, [externalFocusRequest]);

  useEffect(() => {
    if (initialMasteryFilter) {
      setMasteryFilter(parseInitialMasteryFilter(initialMasteryFilter));
      return;
    }
    if (typeof window !== 'undefined') {
      const urlFilter = new URLSearchParams(window.location.search).get('filter');
      if (urlFilter) {
        setMasteryFilter(parseInitialMasteryFilter(urlFilter));
      }
    }
  }, [initialMasteryFilter]);

  useEffect(() => {
    const onBefore = () => setIsPrinting(true);
    const onAfter = () => setIsPrinting(false);
    window.addEventListener('beforeprint', onBefore);
    window.addEventListener('afterprint', onAfter);
    return () => {
      window.removeEventListener('beforeprint', onBefore);
      window.removeEventListener('afterprint', onAfter);
    };
  }, []);

  const chapterGroups = useMemo(
    () => groupChaptersByParent(chapters, sources),
    [chapters, sources],
  );
  const chapterBreadcrumbById = useMemo(
    () => new Map(chapters.map((c) => [c.id, formatChapterBreadcrumb(c)])),
    [chapters],
  );
  const parsedScope = useMemo(() => parseScopeValue(scope), [scope]);
  const unitLabel = useMemo(() => {
    const pdfCount = (sources ?? []).filter(
      (s) => s.kind === 'pdf' && s.contentMode !== 'answer_key',
    ).length;
    if (
      pdfCount >= 2 ||
      chapters.some((c) => c.origin === 'semantic_chunk' || Boolean(getChapterGroupTitle(c)))
    ) {
      return '节';
    }
    return '章';
  }, [sources, chapters]);

  const loadQuestions = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({ view: 'questions' });
    if (parsedScope.chapterId) params.set('chapterId', parsedScope.chapterId);
    if (parsedScope.parentTitle) params.set('parentTitle', parsedScope.parentTitle);
    try {
      const r = await fetch(`/api/courses/${encodeURIComponent(courseId)}?${params.toString()}`);
      const d = (await r.json()) as {
        questions?: Question[];
        hiddenCount?: number;
        mastery?: Record<string, QuestionMasteryEntry>;
      };
      const list = d.questions ?? [];
      setQuestions(list);
      setHiddenCount(
        !readOnlyDemo && !localFallbackActive && typeof d.hiddenCount === 'number'
          ? d.hiddenCount
          : 0,
      );
      if (readOnlyDemo || localFallbackActive) {
        setMasteryMap(loadLocalMasteryMap(courseId));
      } else {
        setMasteryMap(d.mastery ?? {});
      }
      if (scope === 'all') onTotalCountChange?.(list.length);
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }, [
    courseId,
    parsedScope.chapterId,
    parsedScope.parentTitle,
    readOnlyDemo,
    localFallbackActive,
    scope,
    onTotalCountChange,
  ]);

  useEffect(() => {
    void loadQuestions();
  }, [loadQuestions]);

  const reloadQuestionsSilently = useCallback(async () => {
    const params = new URLSearchParams({ view: 'questions' });
    if (parsedScope.chapterId) params.set('chapterId', parsedScope.chapterId);
    if (parsedScope.parentTitle) params.set('parentTitle', parsedScope.parentTitle);
    try {
      const r = await fetch(`/api/courses/${encodeURIComponent(courseId)}?${params.toString()}`);
      if (!r.ok) return;
      const d = (await r.json()) as {
        questions?: Question[];
        hiddenCount?: number;
        mastery?: Record<string, QuestionMasteryEntry>;
      };
      const list = d.questions ?? [];
      setQuestions(list);
      setHiddenCount(
        !readOnlyDemo && !localFallbackActive && typeof d.hiddenCount === 'number'
          ? d.hiddenCount
          : 0,
      );
      if (!readOnlyDemo && !localFallbackActive && d.mastery) {
        setMasteryMap(d.mastery);
      }
      if (scope === 'all') onTotalCountChange?.(list.length);
      return list;
    } catch {
      return null;
    }
  }, [
    courseId,
    parsedScope.chapterId,
    parsedScope.parentTitle,
    readOnlyDemo,
    localFallbackActive,
    scope,
    onTotalCountChange,
  ]);

  // Keep default target chapter for "再来一组" aligned with current scope
  useEffect(() => {
    if (parsedScope.chapterId) {
      setMoreTargetChapterId(parsedScope.chapterId);
      setShowMorePicker(false);
    } else if (parsedScope.parentTitle) {
      const firstInParent = chapters.find((c) =>
        getChapterParentLabels(c).has(parsedScope.parentTitle!),
      );
      if (firstInParent) setMoreTargetChapterId(firstInParent.id);
    } else if (chapters[0] && !chapters.some((c) => c.id === moreTargetChapterId)) {
      setMoreTargetChapterId(chapters[0].id);
    }
  }, [parsedScope.chapterId, parsedScope.parentTitle, chapters, moreTargetChapterId]);

  const chapterKindById = useMemo(
    () => new Map(chapters.map((c) => [c.id, c.kind ?? ('lecture' as const)])),
    [chapters],
  );

  const originCounts = useMemo(() => {
    let book = 0;
    let ai_generated = 0;
    for (const q of questions) {
      if (resolveQuestionOrigin(q, chapterKindById.get(q.chapterId)) === 'book') book++;
      else ai_generated++;
    }
    return { all: questions.length, book, ai_generated };
  }, [questions, chapterKindById]);

  const effectiveOriginFilter: QuizOriginFilter =
    originFilter === 'book' && originCounts.book === 0
      ? 'all'
      : originFilter === 'ai_generated' && originCounts.ai_generated === 0
        ? 'all'
        : originFilter;

  const originFilteredQuestions = useMemo(
    () =>
      effectiveOriginFilter === 'all'
        ? questions
        : questions.filter(
            (q) =>
              resolveQuestionOrigin(q, chapterKindById.get(q.chapterId)) === effectiveOriginFilter,
          ),
    [questions, chapterKindById, effectiveOriginFilter],
  );

  const hashIndex = useMemo(() => buildMasteryHashIndex(masteryMap), [masteryMap]);
  const summary = useMemo(
    () => summarizeMastery(originFilteredQuestions, masteryMap),
    [originFilteredQuestions, masteryMap],
  );
  const mistakeTagSummary = useMemo(
    () => summarizeMistakeTags(originFilteredQuestions, masteryMap),
    [originFilteredQuestions, masteryMap],
  );
  const dueSummary = useMemo(
    () => computeDueReviewSummary(originFilteredQuestions, masteryMap, nowMs),
    [originFilteredQuestions, masteryMap, nowMs],
  );

  // Live SM-2 due clock: refreshes at nearest upcoming due timestamp (or 60s boundary) and on tab refocus
  useEffect(() => {
    const bumpNow = () => setNowMs(Date.now());
    const onVisOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      bumpNow();
    };
    window.addEventListener('focus', onVisOrFocus);
    document.addEventListener('visibilitychange', onVisOrFocus);

    const upcomingMs = dueSummary.nextUpcomingAt
      ? parseStrictIsoTimestampMs(dueSummary.nextUpcomingAt)
      : null;
    const delayMs =
      upcomingMs !== null
        ? Math.min(60_000, Math.max(1_000, upcomingMs - Date.now() + 250))
        : 60_000;
    const timer = window.setTimeout(bumpNow, delayMs);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', onVisOrFocus);
      document.removeEventListener('visibilitychange', onVisOrFocus);
    };
  }, [dueSummary.nextUpcomingAt, nowMs]);

  // Cross-tab localStorage sync for readonly demo / local fallback mastery
  useEffect(() => {
    if (!readOnlyDemo && !localFallbackActive) return;
    const storageKey = getLocalMasteryStorageKey(courseId);
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === storageKey) {
        setMasteryMap(loadLocalMasteryMap(courseId));
        setNowMs(Date.now());
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [courseId, readOnlyDemo, localFallbackActive]);

  const masteryFilteredQuestions = useMemo(
    () => filterQuestionsByMastery(originFilteredQuestions, masteryMap, masteryFilter, nowMs),
    [originFilteredQuestions, masteryMap, masteryFilter, nowMs],
  );

  const sourceCounts = useMemo(() => {
    const counts = {
      all: masteryFilteredQuestions.length,
      pending: 0,
      official: 0,
      inferred: 0,
      user_edited: 0,
      figure: 0,
    };
    for (const q of masteryFilteredQuestions) {
      const chKind = chapterKindById.get(q.chapterId);
      const origin = resolveQuestionOrigin(q, chKind);
      const st = resolveQuestionAnswerStatus(q);
      if (st === 'official') {
        if (origin === 'book') counts.official++;
      } else {
        counts[st]++;
      }
      if (chKind === 'exercise' && detectFigureQuestion(q).hasFigure) counts.figure++;
    }
    return counts;
  }, [masteryFilteredQuestions, chapterKindById]);

  const visibleQuestions = useMemo(
    () =>
      filterQuestionsForQuizView({
        questions,
        masteryMap,
        masteryFilter,
        mistakeTagFilter,
        sourceFilter,
        searchQuery,
        chapterTitleById: chapterBreadcrumbById,
        originFilter: effectiveOriginFilter,
        chapterKindById,
        nowMs,
      }),
    [
      questions,
      masteryMap,
      masteryFilter,
      mistakeTagFilter,
      sourceFilter,
      searchQuery,
      chapterBreadcrumbById,
      effectiveOriginFilter,
      chapterKindById,
      nowMs,
    ],
  );

  // Reset single-question focus index when filter scope changes
  useEffect(() => {
    setFocusIndex(0);
  }, [scope, masteryFilter, mistakeTagFilter, originFilter, sourceFilter, searchQuery]);

  const safeFocusIndex =
    visibleQuestions.length > 0
      ? Math.min(Math.max(0, focusIndex), visibleQuestions.length - 1)
      : 0;

  const isRight = (q: Question, picked?: string) => gradeChoiceAnswer(q, picked);

  const applyLocalMasteryUpdate = (
    q: Question,
    nextStatus: MasteryStatus | null,
    lastAnswer?: string,
    reasonNotice?: string,
  ) => {
    const { items, persisted } = updateLocalQuestionMasteryWithStatus(
      courseId,
      q,
      nextStatus,
      lastAnswer,
      masteryMap,
    );
    setMasteryMap(items);
    if (!persisted) {
      setMasteryNotice(
        '当前浏览器限制本地存储（如无痕模式），刷题标记仅在本次页面有效，刷新后将丢失。',
      );
    } else if (reasonNotice) {
      setMasteryNotice(reasonNotice);
    }
  };

  const handleSetMastery = async (q: Question, nextStatus: MasteryStatus | null) => {
    const lastAnswer = answers[q.id];
    const nowIso = new Date().toISOString();
    setNowMs(Date.parse(nowIso));

    if (readOnlyDemo || localFallbackActive) {
      applyLocalMasteryUpdate(q, nextStatus, lastAnswer);
      return;
    }

    const reqToken = (masteryReqSeqRef.current[q.id] ?? 0) + 1;
    masteryReqSeqRef.current[q.id] = reqToken;
    const idempotencyKey = `m_${q.id}_${reqToken}_${Date.now()}`;
    const prevSnapshot = masteryMap;

    setMasteryMap((prev) => {
      const copy = { ...prev };
      const existing = resolveQuestionMastery(q, prev);
      if (nextStatus === null) {
        delete copy[q.id];
        if (existing && existing.questionId !== q.id) {
          delete copy[existing.questionId];
        }
      } else {
        const sm2 = computeNextReviewState(existing, nextStatus, nowIso);
        const sameStatusNotDue =
          Boolean(existing) &&
          existing!.status === nextStatus &&
          existing!.nextReviewAt !== undefined &&
          !isQuestionDueForReview(existing, Date.parse(nowIso));
        if (existing && existing.questionId !== q.id) {
          delete copy[existing.questionId];
        }
        copy[q.id] = {
          questionId: q.id,
          chapterId: q.chapterId,
          dedupeHash: q.dedupeHash,
          status: nextStatus,
          ...(nextStatus !== 'mastered' && existing?.mistakeTag
            ? { mistakeTag: existing.mistakeTag }
            : {}),
          attempts: sameStatusNotDue ? (existing?.attempts ?? 1) : (existing?.attempts ?? 0) + 1,
          lastAnswer,
          updatedAt: sm2.lastReviewedAt,
          ...sm2,
        };
      }
      return copy;
    });

    setSavingById((prev) => ({ ...prev, [q.id]: true }));
    try {
      const res = await fetch(`/api/courses/${encodeURIComponent(courseId)}/mastery`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questionId: q.id,
          status: nextStatus,
          lastAnswer,
          idempotencyKey,
        }),
      });
      // Drop stale responses if a newer rating request for this same question was dispatched
      if (masteryReqSeqRef.current[q.id] !== reqToken) return;

      if (res.status === 403) {
        const errBody = (await res.json().catch(() => ({}))) as { code?: string };
        if (masteryReqSeqRef.current[q.id] !== reqToken) return;
        if (errBody.code === 'READONLY_DEMO') {
          setLocalFallbackActive(true);
          const { items, persisted } = updateLocalQuestionMasteryWithStatus(
            courseId,
            q,
            nextStatus,
            lastAnswer,
            prevSnapshot,
          );
          setMasteryMap(items);
          setMasteryNotice(
            persisted
              ? '当前为只读演示环境，刷题标记已自动降级保存至本机浏览器。'
              : '当前为只读演示环境且浏览器禁用本地存储，标记仅在本次页面有效。',
          );
          return;
        }
      }
      if (!res.ok) {
        await loadQuestions();
        return;
      }
      const savedData = (await res.json().catch(() => null)) as {
        entry?: QuestionMasteryEntry | null;
      } | null;
      if (masteryReqSeqRef.current[q.id] !== reqToken) return;
      if (savedData && 'entry' in savedData) {
        setMasteryMap((prev) => {
          const copy = { ...prev };
          if (!savedData.entry) {
            delete copy[q.id];
          } else {
            copy[q.id] = savedData.entry;
          }
          return copy;
        });
      }
    } catch {
      if (masteryReqSeqRef.current[q.id] === reqToken) {
        await loadQuestions();
      }
    } finally {
      if (masteryReqSeqRef.current[q.id] === reqToken) {
        setSavingById((prev) => {
          const copy = { ...prev };
          delete copy[q.id];
          return copy;
        });
      }
    }
  };

  const handleSetMistakeTag = async (q: Question, nextTag: MistakeTag | null) => {
    const existing = resolveQuestionMastery(q, masteryMap, hashIndex);
    if (!existing || (existing.status !== 'wrong' && existing.status !== 'review')) return;

    if (readOnlyDemo || localFallbackActive) {
      const { items, persisted } = updateLocalQuestionMistakeTag(courseId, q, nextTag);
      setMasteryMap(items);
      if (!persisted) {
        setMasteryNotice('当前浏览器限制本地存储（如无痕模式），错因标签仅在本次页面有效。');
      }
      return;
    }

    const reqToken = (masteryReqSeqRef.current[q.id] ?? 0) + 1;
    masteryReqSeqRef.current[q.id] = reqToken;

    setMasteryMap((prev) => {
      const cur = resolveQuestionMastery(q, prev);
      if (!cur || cur.status === 'mastered') return prev;
      const copy = { ...prev };
      const updatedEntry: QuestionMasteryEntry = {
        ...cur,
        questionId: q.id,
        chapterId: q.chapterId,
        dedupeHash: q.dedupeHash,
      };
      if (nextTag) {
        updatedEntry.mistakeTag = nextTag;
      } else {
        delete updatedEntry.mistakeTag;
      }
      if (cur.questionId !== q.id) {
        delete copy[cur.questionId];
      }
      copy[q.id] = updatedEntry;
      return copy;
    });

    setSavingById((prev) => ({ ...prev, [q.id]: true }));
    try {
      const res = await fetch(`/api/courses/${encodeURIComponent(courseId)}/mastery`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questionId: q.id,
          mistakeTag: nextTag,
        }),
      });
      if (masteryReqSeqRef.current[q.id] !== reqToken) return;

      if (res.status === 403) {
        const errBody = (await res.json().catch(() => ({}))) as { code?: string };
        if (masteryReqSeqRef.current[q.id] !== reqToken) return;
        if (errBody.code === 'READONLY_DEMO') {
          setLocalFallbackActive(true);
          const { items } = updateLocalQuestionMistakeTag(courseId, q, nextTag);
          setMasteryMap(items);
          return;
        }
      }
      if (!res.ok) {
        await loadQuestions();
        return;
      }
      const savedData = (await res.json().catch(() => null)) as {
        entry?: QuestionMasteryEntry | null;
      } | null;
      if (masteryReqSeqRef.current[q.id] !== reqToken) return;
      if (savedData && 'entry' in savedData && savedData.entry) {
        setMasteryMap((prev) => ({ ...prev, [q.id]: savedData.entry! }));
      }
    } catch {
      if (masteryReqSeqRef.current[q.id] === reqToken) {
        await loadQuestions();
      }
    } finally {
      if (masteryReqSeqRef.current[q.id] === reqToken) {
        setSavingById((prev) => {
          const copy = { ...prev };
          delete copy[q.id];
          return copy;
        });
      }
    }
  };

  // Global keyboard shortcuts exclusively active in Focus Single-Question Mode with strict input/modal/drawer guards
  useEffect(() => {
    if (viewMode !== 'focus' || loading || visibleQuestions.length === 0) return;
    const currentQ = visibleQuestions[safeFocusIndex];
    if (!currentQ) return;

    const hasOpenTutor = Object.values(tutorOpenMap).some(Boolean);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.repeat) {
        return;
      }
      const isSpaceKey = e.key === ' ' || e.code === 'Space';
      if (
        isKeyboardShortcutBlocked(e.target, {
          hasLocalModalOpen:
            Boolean(bridgeModalTarget) ||
            Boolean(zoomedUserImage) ||
            editingId !== null ||
            hasOpenTutor,
          isComposing: e.isComposing,
          repeat: e.repeat,
          isSpaceKey,
        })
      ) {
        return;
      }

      if (isSpaceKey && !e.shiftKey) {
        e.preventDefault();
        setRevealed((prev) => {
          const curOpen =
            prev[currentQ.id] !== undefined
              ? Boolean(prev[currentQ.id])
              : currentQ.type === 'choice' && Boolean(answers[currentQ.id]);
          return { ...prev, [currentQ.id]: !curOpen };
        });
        return;
      }
      if (!e.shiftKey && (e.key === '1' || e.key === '2' || e.key === '3')) {
        const now = Date.now();
        if (now - lastMasteryShortcutAtRef.current < 220) {
          e.preventDefault();
          return;
        }
        lastMasteryShortcutAtRef.current = now;
        e.preventDefault();
        setRevealed((prev) => ({ ...prev, [currentQ.id]: true }));
        const status: MasteryStatus =
          e.key === '1' ? 'mastered' : e.key === '2' ? 'review' : 'wrong';
        void handleSetMastery(currentQ, status);
        return;
      }
      if (!e.shiftKey && e.key === 'ArrowLeft') {
        if (safeFocusIndex > 0) {
          e.preventDefault();
          setFocusIndex(safeFocusIndex - 1);
        }
        return;
      }
      if (!e.shiftKey && e.key === 'ArrowRight') {
        if (safeFocusIndex < visibleQuestions.length - 1) {
          e.preventDefault();
          setFocusIndex(safeFocusIndex + 1);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const handleResetSessionAndMastery = async () => {
    setAnswers({});
    setRevealed({});
    const hasMarks = summary.mastered > 0 || summary.review > 0 || summary.wrong > 0;
    if (!hasMarks) return;

    if (readOnlyDemo || localFallbackActive) {
      const allowed = resolveChapterIdsForScope(chapters, parsedScope, sources);
      const { items, persisted } = clearLocalMasteryScopeWithStatus(courseId, allowed);
      setMasteryMap(items);
      if (!persisted) {
        setMasteryNotice('当前浏览器限制本地存储，已重置当前页面状态。');
      }
      return;
    }

    const params = new URLSearchParams();
    if (parsedScope.chapterId) params.set('chapterId', parsedScope.chapterId);
    if (parsedScope.parentTitle) params.set('parentTitle', parsedScope.parentTitle);
    const qs = params.toString() ? `?${params.toString()}` : '';
    const res = await fetch(`/api/courses/${encodeURIComponent(courseId)}/mastery${qs}`, {
      method: 'DELETE',
    });
    if (res.status === 403) {
      const errBody = (await res.json().catch(() => ({}))) as { code?: string };
      if (errBody.code === 'READONLY_DEMO') {
        setLocalFallbackActive(true);
        const allowed = resolveChapterIdsForScope(chapters, parsedScope, sources);
        const { items, persisted } = clearLocalMasteryScopeWithStatus(courseId, allowed);
        setMasteryMap(items);
        setMasteryNotice(
          persisted
            ? '当前为只读演示环境，已清空本机浏览器中当前范围的标记。'
            : '当前为只读演示环境且浏览器禁用本地存储，已清空本次页面状态。',
        );
        return;
      }
    }
    if (res.ok) {
      const d = (await res.json()) as { items?: Record<string, QuestionMasteryEntry> };
      setMasteryMap(d.items ?? {});
    }
  };

  const canMutateQuestions = !readOnlyDemo && !isDemo;

  const loadHiddenQuestions = useCallback(async () => {
    if (!canMutateQuestions) {
      setHiddenQuestions([]);
      return;
    }
    setHiddenListLoading(true);
    const params = new URLSearchParams({ view: 'questions', includeHidden: '1' });
    if (parsedScope.chapterId) params.set('chapterId', parsedScope.chapterId);
    if (parsedScope.parentTitle) params.set('parentTitle', parsedScope.parentTitle);
    try {
      const r = await fetch(`/api/courses/${encodeURIComponent(courseId)}?${params.toString()}`);
      if (!r.ok) return;
      const d = (await r.json()) as { questions?: Question[]; hiddenCount?: number };
      setHiddenQuestions((d.questions ?? []).filter((q) => q.hidden === true));
      if (typeof d.hiddenCount === 'number') setHiddenCount(d.hiddenCount);
    } catch {
      /* ignore */
    } finally {
      setHiddenListLoading(false);
    }
  }, [canMutateQuestions, courseId, parsedScope.chapterId, parsedScope.parentTitle]);

  useEffect(() => {
    if (showHiddenQuestions && canMutateQuestions) void loadHiddenQuestions();
    else if (!showHiddenQuestions) setHiddenQuestions([]);
  }, [showHiddenQuestions, canMutateQuestions, loadHiddenQuestions]);

  useEffect(() => {
    setHiddenUndo(null);
    setHideActionError(null);
  }, [courseId, scope]);

  const patchQuestionHidden = async (questionId: string, hidden: boolean) => {
    const res = await fetch(
      `/api/courses/${encodeURIComponent(courseId)}/questions/${encodeURIComponent(questionId)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hidden }),
      },
    );
    const d = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new Error(d.error || (hidden ? '隐藏题目失败' : '恢复题目失败'));
  };

  const handleHideQuestion = async (q: Question) => {
    if (!canMutateQuestions || hidingMap[q.id]) return;
    setHideActionError(null);
    setHidingMap((prev) => ({ ...prev, [q.id]: true }));
    const snapshotQuestions = questions;
    const snapshotHiddenCount = hiddenCount;
    setQuestions((prev) => prev.filter((item) => item.id !== q.id));
    setHiddenCount((prev) => prev + 1);
    try {
      await patchQuestionHidden(q.id, true);
      setHiddenUndo({ question: q });
      await reloadQuestionsSilently();
      if (showHiddenQuestions) await loadHiddenQuestions();
      await onCourseStatsUpdated?.();
    } catch (err) {
      setQuestions(snapshotQuestions);
      setHiddenCount(snapshotHiddenCount);
      setHideActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setHidingMap((prev) => {
        const next = { ...prev };
        delete next[q.id];
        return next;
      });
    }
  };

  const handleUnhideQuestion = async (q: Question, fromUndo = false) => {
    if (!canMutateQuestions || hidingMap[q.id]) return;
    setHideActionError(null);
    setHidingMap((prev) => ({ ...prev, [q.id]: true }));
    try {
      await patchQuestionHidden(q.id, false);
      if (fromUndo) setHiddenUndo(null);
      setHiddenQuestions((prev) => prev.filter((item) => item.id !== q.id));
      setHiddenCount((prev) => Math.max(0, prev - 1));
      await reloadQuestionsSilently();
      if (showHiddenQuestions) await loadHiddenQuestions();
      await onCourseStatsUpdated?.();
    } catch (err) {
      setHideActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setHidingMap((prev) => {
        const next = { ...prev };
        delete next[q.id];
        return next;
      });
    }
  };

  const openQuestionBridgeModal = (
    q: Question,
    idx: number,
    initialMode: QuestionBridgeModalMode,
  ) => {
    if (!canMutateQuestions) return;
    const baseNum = `#${String(idx + 1).padStart(2, '0')}`;
    const label = q.sourceNumber ? `${baseNum} · ${q.sourceNumber}` : baseNum;
    setBridgeModalTarget({ question: q, label, initialMode });
  };

  const locateQuestionCard = useCallback(
    (targetQuestionId: string) => {
      setMasteryFilter('all');
      setMistakeTagFilter('all');
      setOriginFilter('all');
      setSourceFilter('all');
      setSearchQuery('');
      setHighlightedQuestionId(targetQuestionId);
      const targetIdx = questions.findIndex((item) => item.id === targetQuestionId);
      if (targetIdx >= 0) {
        setFocusIndex(targetIdx);
      }
      pendingScrollQuestionIdRef.current = targetQuestionId;
      window.requestAnimationFrame(() => {
        const el = document.getElementById(`quiz-card-${targetQuestionId}`);
        if (el) {
          pendingScrollQuestionIdRef.current = null;
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });
    },
    [questions],
  );

  useEffect(() => {
    const targetId = pendingScrollQuestionIdRef.current;
    if (!targetId || loading) return;
    const el = document.getElementById(`quiz-card-${targetId}`);
    if (el) {
      pendingScrollQuestionIdRef.current = null;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [questions, loading, masteryFilter, originFilter, sourceFilter, searchQuery]);

  const handleGenerateVariants = async (q: Question, idx: number) => {
    if (!canMutateQuestions || generatingVariantsMap[q.id]) return;
    if (!isApiConfigured && !useMock) {
      openQuestionBridgeModal(q, idx, 'variant');
      return;
    }
    setGeneratingVariantsMap((prev) => ({ ...prev, [q.id]: true }));
    setVariantResultsMap((prev) => {
      const copy = { ...prev };
      delete copy[q.id];
      return copy;
    });
    try {
      const res = await fetch(
        `/api/courses/${encodeURIComponent(courseId)}/questions/${encodeURIComponent(q.id)}/variants`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ count: 2, useMock }),
        },
      );
      const data = (await res.json().catch(() => ({}))) as {
        added?: Question[];
        droppedDuplicates?: number;
        error?: string;
      };
      if (!res.ok) {
        if (!isApiConfigured || /未配置|API Key|模型/i.test(data.error ?? '')) {
          openQuestionBridgeModal(q, idx, 'variant');
          return;
        }
        setVariantResultsMap((prev) => ({
          ...prev,
          [q.id]: {
            addedIds: [],
            message: data.error || '生成同考点变式题失败',
            isError: true,
          },
        }));
        return;
      }
      const added = data.added ?? [];
      await reloadQuestionsSilently();
      await onCourseStatsUpdated?.();
      setVariantResultsMap((prev) => ({
        ...prev,
        [q.id]: {
          addedIds: added.map((item) => item.id),
          message:
            added.length > 0
              ? `已基于本题考点新生成 ${added.length} 道变式强化题（带「原题变式」标签）。`
              : '本次生成的候选变式与已有题库重复，已自动去重。',
        },
      }));
    } catch (err) {
      setVariantResultsMap((prev) => ({
        ...prev,
        [q.id]: {
          addedIds: [],
          message: err instanceof Error ? err.message : String(err),
          isError: true,
        },
      }));
    } finally {
      setGeneratingVariantsMap((prev) => {
        const copy = { ...prev };
        delete copy[q.id];
        return copy;
      });
    }
  };

  const toggleMoreActionsMenu = (qId: string) => {
    setMoreMenuOpenMap((prev) => ({ ...prev, [qId]: !prev[qId] }));
  };

  const handleSolveQuestion = async (q: Question, mode: 'text' | 'vision' | 'diagram_only') => {
    if (!canMutateQuestions || solvingMap[q.id]) return;
    setSolvingMap((prev) => ({ ...prev, [q.id]: mode }));
    setSolveErrors((prev) => {
      const copy = { ...prev };
      delete copy[q.id];
      return copy;
    });
    try {
      const res = await fetch(
        `/api/courses/${encodeURIComponent(courseId)}/questions/${encodeURIComponent(q.id)}/solve`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode,
            includeDiagram: true,
            useMock,
            ...(useMock && mode === 'vision' ? { mockVlm: true } : {}),
          }),
        },
      );
      const data = (await res.json()) as {
        question?: Question;
        error?: string;
      };
      if (!res.ok || !data.question) {
        const msg = data.error || '单题求解失败';
        const offerTextFallback =
          mode === 'vision' && /视觉模型|VLM|pdftoppm|poppler|页码出处/i.test(msg);
        setSolveErrors((prev) => ({
          ...prev,
          [q.id]: { message: msg, offerTextFallback },
        }));
        return;
      }
      setQuestions((prev) => prev.map((item) => (item.id === q.id ? data.question! : item)));
      setRevealed((prev) => ({ ...prev, [q.id]: true }));
      if (editingId === q.id) {
        setEditingId(null);
      }
      await onCourseStatsUpdated?.();
    } catch (err) {
      setSolveErrors((prev) => ({
        ...prev,
        [q.id]: {
          message: err instanceof Error ? err.message : String(err),
          offerTextFallback: mode === 'vision',
        },
      }));
    } finally {
      setSolvingMap((prev) => {
        const copy = { ...prev };
        delete copy[q.id];
        return copy;
      });
    }
  };

  const openInlineEditor = (q: Question) => {
    if (!canMutateQuestions) return;
    setEditingId(q.id);
    setEditError(null);
    setEditDraft({
      answer: q.answer ?? '',
      explanation: q.explanation ?? '',
      userNote: q.userNote ?? '',
      userImageIds: [...(q.userImageIds ?? [])],
    });
    setRevealed((prev) => ({ ...prev, [q.id]: true }));
  };

  const uploadImagesForQuestion = async (q: Question, filesToUpload: File[]) => {
    if (!canMutateQuestions || !filesToUpload.length) return;
    setUploadingImgId(q.id);
    setEditError(null);
    try {
      const addedIds: string[] = [];
      let latestQuestion: Question | null = null;
      for (const file of filesToUpload) {
        const form = new FormData();
        form.append('image', file);
        const res = await fetch(
          `/api/courses/${encodeURIComponent(courseId)}/questions/${encodeURIComponent(q.id)}/images`,
          {
            method: 'POST',
            body: form,
          },
        );
        const data = (await res.json()) as {
          imageId?: string;
          question?: Question;
          error?: string;
        };
        if (!res.ok || !data.imageId) {
          throw new Error(data.error || '图片上传失败');
        }
        addedIds.push(data.imageId);
        if (data.question) latestQuestion = data.question;
      }
      setEditDraft((prev) => ({
        ...prev,
        userImageIds: [...new Set([...prev.userImageIds, ...addedIds])],
      }));
      if (latestQuestion) {
        setQuestions((prev) => prev.map((item) => (item.id === q.id ? latestQuestion! : item)));
      }
    } catch (err) {
      setEditError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingImgId(null);
    }
  };

  const handleEditorPaste = (q: Question, e: React.ClipboardEvent) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imageFiles: File[] = [];
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) imageFiles.push(f);
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      void uploadImagesForQuestion(q, imageFiles);
    }
  };

  const handleSaveQuestionEdit = async (q: Question) => {
    if (!canMutateQuestions || savingEditId) return;
    setSavingEditId(q.id);
    setEditError(null);
    try {
      const res = await fetch(
        `/api/courses/${encodeURIComponent(courseId)}/questions/${encodeURIComponent(q.id)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            answer: editDraft.answer,
            explanation: editDraft.explanation,
            userNote: editDraft.userNote,
            userImageIds: editDraft.userImageIds,
          }),
        },
      );
      const data = (await res.json()) as { question?: Question; error?: string };
      if (!res.ok || !data.question) {
        throw new Error(data.error || '保存答案修改失败');
      }
      setQuestions((prev) => prev.map((item) => (item.id === q.id ? data.question! : item)));
      setEditingId(null);
      setRevealed((prev) => ({ ...prev, [q.id]: true }));
      await onCourseStatsUpdated?.();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingEditId(null);
    }
  };

  const handleRestoreOriginalQuestion = async (q: Question) => {
    if (!canMutateQuestions || savingEditId) return;
    setSavingEditId(q.id);
    setEditError(null);
    try {
      const res = await fetch(
        `/api/courses/${encodeURIComponent(courseId)}/questions/${encodeURIComponent(q.id)}`,
        {
          method: 'DELETE',
        },
      );
      const data = (await res.json()) as { question?: Question; error?: string };
      if (!res.ok || !data.question) {
        throw new Error(data.error || '恢复原版失败');
      }
      setQuestions((prev) => prev.map((item) => (item.id === q.id ? data.question! : item)));
      setEditingId(null);
      await onCourseStatsUpdated?.();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingEditId(null);
    }
  };

  const handleCropStemImage = async (q: Question, page: number, blob: Blob) => {
    if (!canMutateQuestions) return;
    const form = new FormData();
    form.append('target', 'stem');
    form.append('image', new File([blob], `stem-p${page}.png`, { type: 'image/png' }));
    const res = await fetch(
      `/api/courses/${encodeURIComponent(courseId)}/questions/${encodeURIComponent(q.id)}/images`,
      {
        method: 'POST',
        body: form,
      },
    );
    const data = (await res.json()) as {
      imageId?: string;
      question?: Question;
      error?: string;
    };
    if (!res.ok || !data.question) {
      throw new Error(data.error || '保存裁剪题图失败');
    }
    setQuestions((prev) => prev.map((item) => (item.id === q.id ? data.question! : item)));
  };

  const handleDeleteStemImage = async (q: Question, imageId: string) => {
    if (!canMutateQuestions) return;
    const key = `${q.id}:${imageId}`;
    setDeletingStemImgKey(key);
    setStemImageErrors((prev) => {
      if (!prev[q.id]) return prev;
      const copy = { ...prev };
      delete copy[q.id];
      return copy;
    });
    try {
      const res = await fetch(
        `/api/courses/${encodeURIComponent(courseId)}/questions/${encodeURIComponent(q.id)}/images?imageId=${encodeURIComponent(imageId)}&target=stem`,
        { method: 'DELETE' },
      );
      const data = (await res.json().catch(() => ({}))) as { question?: Question; error?: string };
      if (!res.ok || !data.question) {
        throw new Error(data.error || '删除原书裁剪题图失败');
      }
      setQuestions((prev) => prev.map((item) => (item.id === q.id ? data.question! : item)));
    } catch (err) {
      setStemImageErrors((prev) => ({
        ...prev,
        [q.id]: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      setDeletingStemImgKey(null);
    }
  };

  const toggleTutorDrawer = (q: Question, defaultIncludeImg: boolean) => {
    if (readOnlyDemo) return;
    setTutorOpenMap((prev) => {
      const nextOpen = !prev[q.id];
      if (nextOpen && tutorIncludeImageMap[q.id] === undefined) {
        setTutorIncludeImageMap((m) => ({ ...m, [q.id]: defaultIncludeImg }));
      }
      return { ...prev, [q.id]: nextOpen };
    });
  };

  const handleSendTutorAsk = async (q: Question, canAttachImage: boolean) => {
    if (readOnlyDemo || tutorAskingMap[q.id]) return;
    const rawMsg = (tutorInputs[q.id] ?? '').trim();
    if (!rawMsg) return;

    const priorTurns = tutorThreads[q.id] ?? [];
    const history = buildTutorHistoryPayload(priorTurns);
    const userTurnId = `u_${Date.now()}_${priorTurns.length}`;
    const wantImage = canAttachImage && Boolean(tutorIncludeImageMap[q.id]);

    setTutorInputs((prev) => ({ ...prev, [q.id]: '' }));
    setTutorErrors((prev) => {
      const copy = { ...prev };
      delete copy[q.id];
      return copy;
    });
    setTutorThreads((prev) => ({
      ...prev,
      [q.id]: [...(prev[q.id] ?? []), { id: userTurnId, role: 'user', content: rawMsg }],
    }));
    setTutorAskingMap((prev) => ({ ...prev, [q.id]: true }));

    try {
      const res = await fetch(
        `/api/courses/${encodeURIComponent(courseId)}/questions/${encodeURIComponent(q.id)}/ask`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: rawMsg,
            history,
            includeImage: wantImage,
            useMock,
            ...(useMock && wantImage ? { mockVlm: true } : {}),
          }),
        },
      );
      const data = (await res.json()) as {
        reply?: string;
        model?: string;
        usedVision?: boolean;
        fallbackNotice?: string;
        turnToken?: string;
        error?: string;
      };
      if (!res.ok || !data.reply) {
        throw new Error(data.error || 'AI 助教追问失败');
      }
      const aiTurn: TutorChatTurn = {
        id: `a_${Date.now()}_${priorTurns.length + 1}`,
        role: 'assistant',
        content: data.reply,
        pairedQuestion: rawMsg,
        turnToken: data.turnToken,
        usedVision: data.usedVision,
        fallbackNotice: data.fallbackNotice,
        model: data.model,
      };
      setTutorThreads((prev) => ({
        ...prev,
        [q.id]: [...(prev[q.id] ?? []), aiTurn],
      }));
    } catch (err) {
      // Roll back unpaired optimistic user turn on error so failed requests never leave orphan history entries
      setTutorThreads((prev) => ({
        ...prev,
        [q.id]: (prev[q.id] ?? []).filter((t) => t.id !== userTurnId),
      }));
      setTutorInputs((prev) => ((prev[q.id] ?? '').trim() ? prev : { ...prev, [q.id]: rawMsg }));
      setTutorErrors((prev) => ({
        ...prev,
        [q.id]: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      setTutorAskingMap((prev) => {
        const copy = { ...prev };
        delete copy[q.id];
        return copy;
      });
    }
  };

  const handleSaveTutorTurnToNote = async (q: Question, turn: TutorChatTurn) => {
    if (!canMutateQuestions || turn.role !== 'assistant' || turn.savedToNote) return;
    setSavingTutorNoteTurnId(turn.id);
    setTutorErrors((prev) => {
      const copy = { ...prev };
      delete copy[q.id];
      return copy;
    });
    try {
      const appendBlock = formatTutorReplyNoteBlock(turn.pairedQuestion, turn.content);
      const res = await fetch(
        `/api/courses/${encodeURIComponent(courseId)}/questions/${encodeURIComponent(q.id)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ appendUserNote: appendBlock }),
        },
      );
      const data = (await res.json()) as { question?: Question; error?: string };
      if (!res.ok || !data.question) {
        throw new Error(data.error || '存入本题笔记失败');
      }
      setQuestions((prev) => prev.map((item) => (item.id === q.id ? data.question! : item)));
      if (editingId === q.id) {
        setEditDraft((prev) => ({ ...prev, userNote: data.question!.userNote ?? prev.userNote }));
      }
      setTutorThreads((prev) => ({
        ...prev,
        [q.id]: (prev[q.id] ?? []).map((t) => (t.id === turn.id ? { ...t, savedToNote: true } : t)),
      }));
    } catch (err) {
      setTutorErrors((prev) => ({
        ...prev,
        [q.id]: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      setSavingTutorNoteTurnId(null);
    }
  };

  const runGenerateMore = async (targetChId: string) => {
    if (!targetChId || !canMutateQuestions) return;
    setGeneratingMore(true);
    setMoreError(null);
    setMoreNotice(null);
    try {
      const res = await fetch(`/api/courses/${encodeURIComponent(courseId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'generate_more_questions',
          chapterId: targetChId,
          count: 5,
          useMock,
        }),
      });
      const data = (await res.json()) as {
        added?: Question[];
        totalInChapter?: number;
        droppedDuplicates?: number;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || '补充生成新题失败');
      const chTitle = chapters.find((c) => c.id === targetChId)?.title ?? targetChId;
      const addedCount = data.added?.length ?? 0;
      setMoreNotice(
        addedCount > 0
          ? `已为「${chTitle}」补充 ${addedCount} 道不重复新题（本章共 ${data.totalInChapter ?? 0} 题）。`
          : `本次生成题目与「${chTitle}」已有题库重复，已自动过滤。`,
      );
      setShowMorePicker(false);
      await loadQuestions();
      await onCourseStatsUpdated?.();
    } catch (err) {
      setMoreError(err instanceof Error ? err.message : String(err));
    } finally {
      setGeneratingMore(false);
    }
  };

  const handleClickMoreButton = () => {
    if (parsedScope.chapterId) {
      void runGenerateMore(parsedScope.chapterId);
    } else if (chapters.length === 1 && chapters[0]) {
      void runGenerateMore(chapters[0].id);
    } else {
      setShowMorePicker((v) => !v);
    }
  };

  const mistakesMdHref = useMemo(() => {
    const sp = new URLSearchParams({ format: 'mistakes_md' });
    if (parsedScope.chapterId) sp.set('chapterId', parsedScope.chapterId);
    if (parsedScope.parentTitle) sp.set('parentTitle', parsedScope.parentTitle);
    return `/api/courses/${encodeURIComponent(courseId)}/export?${sp.toString()}`;
  }, [courseId, parsedScope.chapterId, parsedScope.parentTitle]);

  const handleClientMistakesMdExport = (e: React.MouseEvent) => {
    if (!readOnlyDemo && !localFallbackActive && effectiveOriginFilter === 'all') return; // let native server attachment download proceed
    e.preventDefault();
    const fakeCourse: Pick<Course, 'title' | 'description'> = {
      title:
        effectiveOriginFilter === 'book'
          ? `${courseTitle || '溯记课程'}（原书习题）`
          : effectiveOriginFilter === 'ai_generated'
            ? `${courseTitle || '溯记课程'}（AI 巩固题）`
            : courseTitle || '溯记课程',
    };
    const allowed = resolveChapterIdsForScope(chapters, parsedScope, sources);
    const scopedChapters = allowed ? chapters.filter((c) => allowed.has(c.id)) : chapters;
    const md = exportMistakeBookToMarkdown({
      course: fakeCourse,
      chapters: scopedChapters,
      questions: originFilteredQuestions,
      masteryMap,
    });
    const safeName =
      (courseTitle || courseId).replace(/[^\w\u4e00-\u9fff-]+/g, '_').slice(0, 40) || courseId;
    const suffix =
      effectiveOriginFilter === 'book'
        ? '_原书错题本.md'
        : effectiveOriginFilter === 'ai_generated'
          ? '_AI巩固错题本.md'
          : '_错题本.md';
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName}${suffix}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handlePrint = () => {
    flushSync(() => setIsPrinting(true));
    window.print();
  };

  const canGenerateMore = canMutateQuestions && chapters.length > 0;
  const hasSessionOrMarks =
    Object.keys(answers).length > 0 ||
    summary.mastered > 0 ||
    summary.review > 0 ||
    summary.wrong > 0;

  return (
    <div className="page-wrap stack quiz-print-root" style={{ maxWidth: 1040, gap: 14 }}>
      <div className="print-only print-doc-head">
        <h1>
          {courseTitle ? `${courseTitle} · ` : ''}
          {masteryFilter === 'due_today'
            ? '当前到期复习题单'
            : masteryFilter === 'needs_review'
              ? '错题与待复习讲义'
              : '章节题库与解析'}
        </h1>
        <p>
          共 {visibleQuestions.length} 题
          {summary.wrong > 0 || summary.review > 0
            ? `（错题 ${summary.wrong} · 再看一遍 ${summary.review}）`
            : ''}
        </p>
      </div>

      <div className="anki-toolbar no-print" style={{ paddingBottom: 12 }}>
        <div className="row" style={{ gap: 10 }}>
          <strong style={{ fontSize: 16 }}>章节题库</strong>
          <select
            className="select"
            style={{ width: 'auto', maxWidth: 220, height: 32, padding: '4px 10px' }}
            value={scope}
            onChange={(e) => setScope(e.target.value)}
            aria-label="筛选章节或父章"
            data-testid="quiz-scope-select"
          >
            <option value="all">
              全部范围（共 {chapters.length} {unitLabel}）
            </option>
            {chapterGroups.map((node) =>
              node.isGroup ? (
                <optgroup key={node.key} label={node.title}>
                  <option value={`parent:${node.title}`}>
                    {node.title}（全部 {node.chapters.length} 节）
                  </option>
                  {node.chapters.map((c) => (
                    <option key={c.id} value={`ch:${c.id}`}>
                      {c.title}
                    </option>
                  ))}
                </optgroup>
              ) : (
                <option key={node.chapters[0]!.id} value={`ch:${node.chapters[0]!.id}`}>
                  {node.chapters[0]!.title}
                </option>
              ),
            )}
          </select>

          {originCounts.book > 0 && originCounts.ai_generated > 0 && (
            <div
              className="segmented"
              role="tablist"
              aria-label="题目来源分类"
              data-testid="quiz-origin-filter"
            >
              <button
                type="button"
                role="tab"
                aria-selected={effectiveOriginFilter === 'all'}
                className={`seg-btn${effectiveOriginFilter === 'all' ? ' active' : ''}`}
                onClick={() => setOriginFilter('all')}
                data-testid="quiz-origin-all"
              >
                <span>全部题目</span>
                <span className="seg-count">{originCounts.all}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={effectiveOriginFilter === 'book'}
                className={`seg-btn${effectiveOriginFilter === 'book' ? ' active' : ''}`}
                onClick={() => setOriginFilter('book')}
                title="仅显示从原书习题册/习题页无损提取的题目"
                data-testid="quiz-origin-book"
              >
                <span>原书习题</span>
                <span className="seg-count">{originCounts.book}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={effectiveOriginFilter === 'ai_generated'}
                className={`seg-btn${effectiveOriginFilter === 'ai_generated' ? ' active' : ''}`}
                onClick={() => setOriginFilter('ai_generated')}
                title="仅显示根据讲义章节由 AI 生成的巩固练习题"
                data-testid="quiz-origin-ai"
              >
                <span>AI 巩固题</span>
                <span className="seg-count">{originCounts.ai_generated}</span>
              </button>
            </div>
          )}

          <div
            className="segmented"
            role="tablist"
            aria-label="掌握状态筛选"
            data-testid="quiz-mastery-filter"
          >
            <button
              type="button"
              role="tab"
              aria-selected={masteryFilter === 'all'}
              className={`seg-btn${masteryFilter === 'all' ? ' active' : ''}`}
              onClick={() => setMasteryFilter('all')}
              data-testid="quiz-filter-all"
            >
              <span>全部</span>
              <span className="seg-count">{summary.total}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={masteryFilter === 'due_today'}
              className={`seg-btn${masteryFilter === 'due_today' ? ' active' : ''}`}
              onClick={() => setMasteryFilter('due_today')}
              title="按艾宾浩斯遗忘曲线筛选当前时刻已到期的待复习与间隔巩固题目（按 24 小时滚动间隔与紧急度排序）"
              data-testid="quiz-filter-due-today"
            >
              <span>当前已到期</span>
              <span className="seg-count">{dueSummary.totalDue}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={masteryFilter === 'needs_review'}
              className={`seg-btn${masteryFilter === 'needs_review' ? ' active' : ''}`}
              onClick={() => setMasteryFilter('needs_review')}
              title="严格仅含标记为「不会（错题）」与「再看一遍」的题目，绝不混入未做新题"
              data-testid="quiz-filter-needs-review"
            >
              <span>错题与待复习</span>
              <span className="seg-count">{summary.needsReview}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={masteryFilter === 'unmarked'}
              className={`seg-btn${masteryFilter === 'unmarked' ? ' active' : ''}`}
              onClick={() => setMasteryFilter('unmarked')}
              title="仅显示尚未标记状态的未做新题"
              data-testid="quiz-filter-unmarked"
            >
              <span>未做</span>
              <span className="seg-count">{summary.unmarked}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={masteryFilter === 'mastered'}
              className={`seg-btn${masteryFilter === 'mastered' ? ' active' : ''}`}
              onClick={() => setMasteryFilter('mastered')}
              data-testid="quiz-filter-mastered"
            >
              <span>已掌握</span>
              <span className="seg-count">{summary.mastered}</span>
            </button>
          </div>
        </div>

        <div className="row" style={{ gap: 6 }}>
          <div
            className="segmented"
            role="tablist"
            aria-label="刷题视图模式切换"
            data-testid="quiz-view-mode-switcher"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'list'}
              className={`seg-btn${viewMode === 'list' ? ' active' : ''}`}
              onClick={() => setViewMode('list')}
              data-testid="quiz-view-mode-list"
            >
              列表
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'focus'}
              className={`seg-btn${viewMode === 'focus' ? ' active' : ''}`}
              onClick={(e) => {
                setViewMode('focus');
                e.currentTarget.blur();
              }}
              data-testid="quiz-view-mode-focus"
            >
              专注单题
            </button>
          </div>
          <a
            href={mistakesMdHref}
            onClick={handleClientMistakesMdExport}
            className="btn btn-sm"
            style={{ height: 30, padding: '0 10px' }}
            title="导出当前范围错题与待复习本 Markdown（保留 LaTeX 公式、页码与示意图）"
            data-testid="quiz-export-markdown-btn"
          >
            <IconDownload />
            <span>导出 Markdown</span>
          </a>
          <button
            type="button"
            className="btn btn-sm"
            style={{ height: 30, padding: '0 10px' }}
            onClick={handlePrint}
            title="考前打印或另存为干净白底 PDF（自动展开当前可见题目的答案、公式与示意图）"
            data-testid="quiz-print-btn"
          >
            <IconPrint />
            <span>打印 / PDF</span>
          </button>
          {canGenerateMore && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              style={{ height: 30 }}
              disabled={generatingMore}
              onClick={handleClickMoreButton}
              data-testid="generate-more-questions-btn"
            >
              {generatingMore ? '出题中…' : '再来一组'}
            </button>
          )}
          {hasSessionOrMarks && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={handleResetSessionAndMastery}
              title={
                readOnlyDemo
                  ? '清空当前浏览器本地记录的作答与掌握标记'
                  : '重置当前范围作答与掌握记录'
              }
            >
              重置
            </button>
          )}
        </div>
      </div>

      {/* Instant search + answer provenance & figure filter strip */}
      <div className="quiz-subtoolbar no-print">
        <div className="search-box" style={{ minWidth: 230, flex: '1 1 240px', maxWidth: 340 }}>
          <IconSearch />
          <input
            type="search"
            className="search-box-input"
            placeholder="搜题号（如 2-26）、关键词、解析或章节…"
            aria-label="按题号、题干、答案、解析、章节即时搜索"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            data-testid="quiz-search-input"
          />
          {searchQuery && (
            <button
              type="button"
              className="search-box-clear"
              onClick={() => setSearchQuery('')}
              aria-label="清空搜索"
            >
              ×
            </button>
          )}
        </div>

        <div
          className="anki-filter-bar"
          role="group"
          aria-label="答案状态与题型筛选"
          data-testid="quiz-source-filter"
        >
          {(
            [
              ['all', '全部来源', sourceCounts.all],
              ['pending', '待补答案', sourceCounts.pending],
              ['official', '官方答案', sourceCounts.official],
              ['inferred', '模型解答', sourceCounts.inferred],
              ['user_edited', '已手改', sourceCounts.user_edited],
              ['figure', '含图题', sourceCounts.figure],
            ] as const
          ).map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              className={`filter-chip${sourceFilter === key ? ' active' : ''}`}
              style={{ height: 27, padding: '0 9px', fontSize: 12.5 }}
              onClick={() => setSourceFilter(key)}
              data-testid={`quiz-source-filter-${key}`}
            >
              <span>{label}</span>
              <span className="mono num muted" style={{ fontSize: 11.5 }}>
                {count}
              </span>
            </button>
          ))}
        </div>
        {canMutateQuestions && hiddenCount > 0 && (
          <button
            type="button"
            className={`filter-chip${showHiddenQuestions ? ' active' : ''}`}
            style={{
              height: 27,
              padding: '0 10px',
              fontSize: 12,
              borderRadius: 999,
              marginLeft: 'auto',
            }}
            onClick={() => setShowHiddenQuestions((v) => !v)}
            aria-expanded={showHiddenQuestions}
            title="查看或恢复已隐藏的废题（隐藏题不参与刷题、模考、闪卡、搜索与统计）"
            data-testid="toggle-hidden-questions-btn"
          >
            已隐藏 <span className="mono num">{hiddenCount}</span> 题
          </button>
        )}
      </div>

      {(summary.needsReview > 0 || mistakeTagFilter !== 'all') && (
        <div
          className="anki-filter-bar quiz-mistake-filter-strip no-print"
          role="group"
          aria-label="错因归类快速筛选"
          data-testid="quiz-mistake-filter-bar"
        >
          <span className="muted" style={{ fontSize: 12.5, marginRight: 2 }}>
            错因筛选：
          </span>
          <button
            type="button"
            className={`filter-chip${mistakeTagFilter === 'all' ? ' active' : ''}`}
            style={{ height: 26, padding: '0 9px', fontSize: 12 }}
            onClick={() => setMistakeTagFilter('all')}
            data-testid="quiz-mistake-filter-all"
          >
            <span>全部错因</span>
          </button>
          {MISTAKE_TAG_VALUES.map((tag) => (
            <button
              key={tag}
              type="button"
              className={`filter-chip${mistakeTagFilter === tag ? ' active' : ''}`}
              style={{ height: 26, padding: '0 9px', fontSize: 12 }}
              onClick={() => setMistakeTagFilter(mistakeTagFilter === tag ? 'all' : tag)}
              data-testid={`quiz-mistake-filter-${tag}`}
            >
              <span>{QUIZ_MISTAKE_TAG_LABELS[tag]}</span>
              <span className="mono num muted" style={{ fontSize: 11 }}>
                {mistakeTagSummary.byTag[tag]}
              </span>
            </button>
          ))}
          <button
            type="button"
            className={`filter-chip${mistakeTagFilter === 'untagged' ? ' active' : ''}`}
            style={{ height: 26, padding: '0 9px', fontSize: 12 }}
            onClick={() =>
              setMistakeTagFilter(mistakeTagFilter === 'untagged' ? 'all' : 'untagged')
            }
            data-testid="quiz-mistake-filter-untagged"
          >
            <span>未标错因</span>
            <span className="mono num muted" style={{ fontSize: 11 }}>
              {mistakeTagSummary.untagged}
            </span>
          </button>
        </div>
      )}

      {masteryNotice && (
        <div className="notice-strip notice-amber no-print" data-testid="mastery-storage-notice">
          <span>{masteryNotice}</span>
        </div>
      )}

      {hideActionError && (
        <div className="notice-strip notice-danger no-print" data-testid="hide-question-error">
          <span>{hideActionError}</span>
        </div>
      )}

      {hiddenUndo && (
        <div className="notice-strip notice-brand no-print" data-testid="hide-question-notice">
          <span>已隐藏 1 道题（模考、闪卡、搜索与统计已同步剔除）。</span>
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn btn-sm"
              style={{ height: 26, padding: '0 10px', fontSize: 12 }}
              disabled={Boolean(hidingMap[hiddenUndo.question.id])}
              onClick={() => void handleUnhideQuestion(hiddenUndo.question, true)}
              data-testid="undo-hide-question-btn"
            >
              撤销
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ height: 26, padding: '0 6px', fontSize: 13 }}
              aria-label="关闭隐藏提示"
              onClick={() => setHiddenUndo(null)}
            >
              ×
            </button>
          </div>
        </div>
      )}

      {canMutateQuestions && showHiddenQuestions && hiddenCount > 0 && (
        <div
          className="surface-sheet stack no-print"
          style={{ gap: 10, padding: 14 }}
          data-testid="hidden-questions-panel"
        >
          <div className="row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 14 }}>已隐藏题目（{hiddenCount}）</strong>
            <span className="muted" style={{ fontSize: 12 }}>
              隐藏题不参与刷题、模考、闪卡、搜索与统计；点击「恢复显示」即可随时还原。
            </span>
          </div>
          {hiddenListLoading && hiddenQuestions.length === 0 ? (
            <div className="field-hint">正在加载已隐藏题目…</div>
          ) : hiddenQuestions.length === 0 ? (
            <div className="field-hint">当前章节范围内暂无已隐藏题目。</div>
          ) : (
            hiddenQuestions.map((q) => (
              <div
                key={q.id}
                className="stack"
                style={{
                  gap: 8,
                  padding: 12,
                  border: '1px solid var(--line)',
                  borderRadius: 8,
                  background: 'var(--bg)',
                }}
                data-testid="hidden-question-item"
              >
                <div className="row-between" style={{ gap: 8 }}>
                  <div className="row" style={{ gap: 6 }}>
                    <span className="tag">{TYPE_LABEL[q.type]}</span>
                    {q.sourceNumber && <span className="tag mono">{q.sourceNumber}</span>}
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ height: 26, padding: '0 10px', fontSize: 12 }}
                    disabled={Boolean(hidingMap[q.id])}
                    onClick={() => void handleUnhideQuestion(q)}
                    data-testid="unhide-question-btn"
                  >
                    {hidingMap[q.id] ? '恢复中…' : '恢复显示'}
                  </button>
                </div>
                <div style={{ fontSize: 14, lineHeight: 1.65 }}>
                  <MathText text={q.stem} />
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {canGenerateMore && showMorePicker && !parsedScope.chapterId && (
        <div className="notice-strip no-print" data-testid="more-questions-chapter-picker">
          <div className="row" style={{ gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 550, color: 'var(--ink)' }}>
              按章补充新题：
            </span>
            <select
              className="select"
              style={{
                width: 'auto',
                maxWidth: 320,
                height: 29,
                padding: '2px 8px',
                fontSize: 12.5,
              }}
              value={moreTargetChapterId}
              onChange={(e) => setMoreTargetChapterId(e.target.value)}
              aria-label="选择补充新题的章节"
            >
              {chapters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
            <span className="muted" style={{ fontSize: 12 }}>
              自动去重并独立保存，重建章节不丢失
            </span>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={generatingMore}
              onClick={() => setShowMorePicker(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={generatingMore || !moreTargetChapterId}
              onClick={() => runGenerateMore(moreTargetChapterId)}
            >
              {generatingMore ? '生成中…' : '生成一组'}
            </button>
          </div>
        </div>
      )}

      {moreNotice && <div className="notice-strip notice-brand no-print">{moreNotice}</div>}
      {moreError && <div className="notice-strip notice-danger no-print">{moreError}</div>}

      {loading ? (
        <div className="surface-sheet muted">正在加载题库…</div>
      ) : !questions.length ? (
        <div className="surface-sheet muted">当前范围暂无习题，请先完成章节构建。</div>
      ) : !visibleQuestions.length ? (
        <div className="surface-sheet row-between">
          <span className="muted">
            {searchQuery.trim()
              ? `未找到与「${searchQuery.trim()}」匹配的题目。`
              : mistakeTagFilter !== 'all'
                ? '当前错因标签筛选下暂无匹配错题。'
                : sourceFilter !== 'all'
                  ? '当前答案状态 / 题型筛选下暂无匹配题目。'
                  : masteryFilter === 'due_today'
                    ? '当前范围内已到期复习题目已全部完成，暂无待复习项。'
                    : masteryFilter === 'needs_review'
                      ? '当前范围内暂无标记为「不会（错题）」或「再看一遍」的题目。'
                      : masteryFilter === 'unmarked'
                        ? '当前范围内全部题目均已标记状态，没有剩余未做新题。'
                        : '当前范围内暂无标记为「已掌握」的题目。'}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setMasteryFilter('all');
              setMistakeTagFilter('all');
              setSourceFilter('all');
              setSearchQuery('');
            }}
          >
            重置筛选
          </button>
        </div>
      ) : (
        <>
          {viewMode === 'focus' && !isPrinting && (
            <div className="quiz-focus-header no-print" data-testid="quiz-focus-nav">
              <div className="row-between" style={{ gap: 12 }}>
                <div className="row" style={{ gap: 10 }}>
                  <strong
                    className="mono num"
                    style={{ fontSize: 14 }}
                    data-testid="quiz-focus-progress"
                  >
                    第 {safeFocusIndex + 1} / {visibleQuestions.length} 题
                  </strong>
                  <span className="muted" style={{ fontSize: 12.5 }}>
                    专注单题模式
                  </span>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={safeFocusIndex <= 0}
                    onClick={(e) => {
                      setFocusIndex((i) => Math.max(0, i - 1));
                      e.currentTarget.blur();
                    }}
                    data-testid="quiz-focus-prev-btn"
                  >
                    ‹ 上一题
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={safeFocusIndex >= visibleQuestions.length - 1}
                    onClick={(e) => {
                      setFocusIndex((i) => Math.min(visibleQuestions.length - 1, i + 1));
                      e.currentTarget.blur();
                    }}
                    data-testid="quiz-focus-next-btn"
                  >
                    下一题 ›
                  </button>
                </div>
              </div>
              <div className="course-progress-bar" style={{ marginTop: 8 }} aria-hidden="true">
                <div
                  className="course-progress-fill"
                  style={{
                    width: `${Math.round(((safeFocusIndex + 1) / visibleQuestions.length) * 100)}%`,
                  }}
                />
              </div>
            </div>
          )}

          {(viewMode === 'focus' && !isPrinting
            ? [{ q: visibleQuestions[safeFocusIndex]!, idx: safeFocusIndex }]
            : visibleQuestions.map((q, idx) => ({ q, idx }))
          ).map(({ q, idx }) => {
            const picked = answers[q.id];
            const ansStatus = resolveQuestionAnswerStatus(q);
            const hasAnswerText = ansStatus !== 'pending' && q.answer.trim().length > 0;
            const isEditing = editingId === q.id;
            const open =
              isPrinting ||
              isEditing ||
              (revealed[q.id] !== undefined
                ? Boolean(revealed[q.id])
                : q.type === 'choice' && Boolean(picked));
            const chObj = chapters.find((c) => c.id === q.chapterId);
            const chTitle = chObj?.title;
            const isExerciseChapter = chObj?.kind === 'exercise';
            const masteryEntry = resolveQuestionMastery(q, masteryMap, hashIndex);
            const currentStatus = masteryEntry?.status;
            const currentMistakeTag =
              currentStatus && currentStatus !== 'mastered' ? masteryEntry?.mistakeTag : undefined;
            const reviewHint = formatQuestionReviewHint(masteryEntry, nowMs);
            const isSavingThisMastery = Boolean(savingById[q.id]);
            const stemImgError = stemImageErrors[q.id];
            const choiceAnsweredWrong =
              hasAnswerText && q.type === 'choice' && Boolean(picked) && !isRight(q, picked);

            const rawFigInfo = detectFigureQuestion(q);
            const figInfo = isExerciseChapter
              ? rawFigInfo
              : { hasFigure: false, pdfCitation: rawFigInfo.pdfCitation };
            const { questionPdf, answerKeyPdfs } = resolveQuestionPdfTargets(q, chapters, sources);

            // Always keep original textbook & answer-key PDF previews collapsed by default
            // so the quiz list stays uncluttered and never spoils lecture pages before answering.
            const isStemPdfOpen = Boolean(stemPdfExpanded[q.id]);
            const isAnsPdfOpen = Boolean(answerPdfExpanded[q.id]);

            const solvingMode = solvingMap[q.id];
            const solveErr = solveErrors[q.id];
            const canVisionSolve = Boolean(questionPdf);
            const stemImages = q.stemImageIds ?? [];
            const hasUserOverride =
              ansStatus === 'user_edited' ||
              Boolean(q.solvedBy) ||
              Boolean(q.userNote?.trim()) ||
              Boolean(q.userImageIds?.length) ||
              stemImages.length > 0;
            const isTutorOpen = Boolean(tutorOpenMap[q.id]);
            const tutorTurns = tutorThreads[q.id] ?? [];
            const isAskingTutor = Boolean(tutorAskingMap[q.id]);
            const tutorError = tutorErrors[q.id];
            const canAttachTutorImage = Boolean(questionPdf) && Boolean(hasVlm);

            return (
              <article
                key={q.id}
                id={`quiz-card-${q.id}`}
                className={`quiz-item stack${q.confidence === 'low' ? ' low-conf-mark' : ''}${
                  highlightedQuestionId === q.id ? ' is-highlighted' : ''
                }`}
                style={{ gap: 12 }}
                data-testid="quiz-question-card"
              >
                <div className="row-between">
                  <div className="row" style={{ gap: 7 }}>
                    <span className="mono muted num" style={{ fontSize: 12.5, fontWeight: 600 }}>
                      #{String(idx + 1).padStart(2, '0')}
                    </span>
                    {q.sourceNumber && <span className="tag mono">{q.sourceNumber}</span>}
                    {(q.variantOfQuestionId || q.variantOfLabel) && (
                      <span
                        className="tag tag-brand"
                        title={
                          q.variantOfLabel
                            ? `基于 ${q.variantOfLabel} 生成的同考点变式强化题`
                            : '同考点变式强化题'
                        }
                        data-testid="quiz-variant-badge"
                      >
                        原题变式{q.variantOfLabel ? ` · ${q.variantOfLabel}` : ''}
                      </span>
                    )}
                    <span className="tag tag-brand">{TYPE_LABEL[q.type]}</span>
                    <span className="tag">{DIFF_LABEL[q.difficulty]}</span>
                    {resolveQuestionOrigin(q, chObj?.kind) === 'ai_generated' &&
                    ansStatus === 'official' ? (
                      <span className="tag" title="根据讲义章节由 AI 生成的巩固练习题">
                        AI 巩固题
                      </span>
                    ) : (
                      <span className={ANSWER_STATUS_BADGE[ansStatus].cls}>
                        {ANSWER_STATUS_BADGE[ansStatus].label}
                        {ansStatus === 'inferred' && q.solvedBy === 'vision' ? ' · 看图' : ''}
                      </span>
                    )}
                    {figInfo.hasFigure && (
                      <span className="tag tag-amber">
                        带图题
                        {questionPdf ? ` · 原书 p.${questionPdf.page}` : ''}
                      </span>
                    )}
                    {currentStatus && (
                      <span className={MASTERY_BADGE[currentStatus].cls}>
                        {MASTERY_BADGE[currentStatus].label}
                      </span>
                    )}
                    {currentMistakeTag && (
                      <span
                        className="tag"
                        title={`错因标签：${QUIZ_MISTAKE_TAG_LABELS[currentMistakeTag]}`}
                        data-testid="quiz-card-mistake-badge"
                      >
                        {QUIZ_MISTAKE_TAG_LABELS[currentMistakeTag]}
                      </span>
                    )}
                    {reviewHint && (
                      <span
                        className={reviewHint.isDue ? 'tag tag-amber mono num' : 'muted mono num'}
                        style={{ fontSize: 11.5 }}
                        data-testid="quiz-review-schedule-hint"
                      >
                        {reviewHint.label}
                      </span>
                    )}
                    {chTitle && (
                      <span className="muted" style={{ fontSize: 12.5 }}>
                        {chTitle}
                      </span>
                    )}
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    {canMutateQuestions && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        style={{ height: 24, padding: '0 8px', fontSize: 12 }}
                        disabled={Boolean(hidingMap[q.id])}
                        onClick={() => void handleHideQuestion(q)}
                        title="隐藏此题（不参与刷题、模考、闪卡、搜索与统计，可随时恢复显示）"
                        data-testid="hide-question-btn"
                      >
                        {hidingMap[q.id] ? '处理中…' : '隐藏'}
                      </button>
                    )}
                    <CitationBadgeList
                      citations={q.citations}
                      inferred={q.inferred}
                      confidence={q.confidence}
                      onJump={onJump}
                      inline={false}
                    />
                  </div>
                </div>

                <div style={{ fontSize: 15.5, fontWeight: 550, lineHeight: 1.72 }}>
                  <MathText text={q.stem} />
                </div>

                {/* Clean Cropped Original-Book Stem Figures (Visible BEFORE Revealing Answer, Zero Spoiler) */}
                {stemImages.length > 0 && (
                  <div className="quiz-stem-figures" data-testid="quiz-stem-images-display">
                    {stemImages.map((imgId, imgIdx) => {
                      const url = `/api/courses/${encodeURIComponent(courseId)}/question-images/${encodeURIComponent(imgId)}`;
                      const deletingThis = deletingStemImgKey === `${q.id}:${imgId}`;
                      return (
                        <div key={imgId} className="quiz-stem-figure-item">
                          <button
                            type="button"
                            className="quiz-stem-figure-btn"
                            title="点击全屏放大查看题图"
                            onClick={() =>
                              setZoomedUserImage({
                                url,
                                title: `${q.sourceNumber || `第 ${idx + 1} 题`} · 题图 ${imgIdx + 1}`,
                              })
                            }
                            data-testid="quiz-stem-image-zoom-btn"
                          >
                            <img
                              src={url}
                              alt={`本题裁剪题图 ${imgIdx + 1}`}
                              className="quiz-stem-figure-img"
                              loading="lazy"
                            />
                          </button>
                          {canMutateQuestions && (
                            <button
                              type="button"
                              className="quiz-stem-figure-remove no-print"
                              disabled={deletingThis}
                              aria-label={`删除题图 ${imgIdx + 1}`}
                              title="删除此裁剪题图"
                              onClick={() => void handleDeleteStemImage(q, imgId)}
                              data-testid="quiz-stem-image-delete-btn"
                            >
                              ×
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {stemImgError && (
                  <div
                    className="notice-strip notice-danger no-print"
                    style={{ padding: '5px 10px', fontSize: 12 }}
                    data-testid="quiz-stem-image-error"
                  >
                    <span>{stemImgError}</span>
                  </div>
                )}

                {/* Inline Original Book / PPTX Slide Preview (collapsed by default; exercise chapters & on-demand only) */}
                {questionPdf &&
                  (isStemPdfOpen ? (
                    questionPdf.sourceKind === 'pptx' ? (
                      <SlidePageInlinePreview
                        courseId={courseId}
                        sourceId={questionPdf.sourceId}
                        page={questionPdf.page}
                        title={
                          figInfo.hasFigure
                            ? `课件插图预览 · 第 ${questionPdf.page} 页`
                            : `课件幻灯片参考 · 第 ${questionPdf.page} 页`
                        }
                        badgeText={questionPdf.sourceName}
                        onJumpToReader={() => onJump(questionPdf.citation)}
                        onCollapse={() =>
                          setStemPdfExpanded((prev) => ({ ...prev, [q.id]: false }))
                        }
                        testId="quiz-stem-pdf-preview"
                      />
                    ) : (
                      <PdfPageInlinePreview
                        courseId={courseId}
                        sourceId={questionPdf.sourceId}
                        page={questionPdf.page}
                        title={
                          figInfo.hasFigure
                            ? `原书题图预览 · 第 ${questionPdf.page} 页`
                            : isExerciseChapter
                              ? `原书习题页 · 第 ${questionPdf.page} 页`
                              : `原书讲义参考 · 第 ${questionPdf.page} 页`
                        }
                        badgeText={questionPdf.sourceName}
                        onJumpToReader={() => onJump(questionPdf.citation)}
                        onCollapse={() =>
                          setStemPdfExpanded((prev) => ({ ...prev, [q.id]: false }))
                        }
                        onCropToStemImage={
                          canMutateQuestions
                            ? (blob) => handleCropStemImage(q, questionPdf.page, blob)
                            : undefined
                        }
                        cropDisabledReason={
                          stemImages.length >= MAX_STEM_IMAGES_PER_CARD
                            ? `单题最多支持 ${MAX_STEM_IMAGES_PER_CARD} 张题图，请先悬停已有题图删除后再裁剪`
                            : undefined
                        }
                        testId="quiz-stem-pdf-preview"
                      />
                    )
                  ) : isExerciseChapter || revealed ? (
                    <div className="row no-print" style={{ gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        style={{ height: 26, padding: '0 9px', fontSize: 12 }}
                        onClick={() => setStemPdfExpanded((prev) => ({ ...prev, [q.id]: true }))}
                        data-testid="quiz-expand-source-pdf-btn"
                      >
                        <IconPage />
                        <span>
                          {questionPdf.sourceKind === 'pptx'
                            ? figInfo.hasFigure
                              ? `展开课件原页（p.${questionPdf.page}）`
                              : `查看课件幻灯片 p.${questionPdf.page}`
                            : stemImages.length > 0
                              ? `展开原书 p.${questionPdf.page}${canMutateQuestions ? '（补裁题图）' : ''}`
                              : figInfo.hasFigure
                                ? `展开原书题图（p.${questionPdf.page}）`
                                : isExerciseChapter
                                  ? `展开原书 p.${questionPdf.page}`
                                  : `查看原书讲义 p.${questionPdf.page}`}
                        </span>
                      </button>
                      {figInfo.hasFigure && (
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                          onClick={() => onJump(questionPdf.citation)}
                          data-testid="quiz-view-figure-btn"
                        >
                          跳至阅读器
                        </button>
                      )}
                    </div>
                  ) : null)}

                {q.type === 'choice' && q.options?.length ? (
                  <div className="stack" style={{ gap: 7 }}>
                    {q.options.map((opt, oi) => {
                      const cls = [
                        'quiz-opt',
                        open && hasAnswerText && isRight(q, opt) ? 'correct' : '',
                        open && hasAnswerText && picked === opt && !isRight(q, opt) ? 'wrong' : '',
                        (!open || !hasAnswerText) && picked === opt ? 'selected' : '',
                      ]
                        .filter(Boolean)
                        .join(' ');
                      return (
                        <button
                          key={oi}
                          type="button"
                          className={cls}
                          onClick={() => {
                            setAnswers((a) => ({ ...a, [q.id]: opt }));
                            setRevealed((r) => ({ ...r, [q.id]: true }));
                          }}
                        >
                          <MathText text={opt} />
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="stack no-print" style={{ gap: 8 }}>
                    <textarea
                      className="textarea"
                      style={{ minHeight: 68 }}
                      placeholder="在此记录推导思路，完成后核对解析…"
                      value={answers[q.id] ?? ''}
                      onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))}
                    />
                    <div className="row" style={{ gap: 8 }}>
                      <button
                        type="button"
                        className={`btn btn-sm${ansStatus === 'pending' && canMutateQuestions ? '' : ' btn-primary'}`}
                        onClick={() => setRevealed((r) => ({ ...r, [q.id]: !r[q.id] }))}
                      >
                        {open ? '收起解析' : ansStatus === 'pending' ? '展开状态' : '核对答案'}
                      </button>

                      {ansStatus === 'pending' && canMutateQuestions && (
                        <>
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            disabled={Boolean(solvingMode)}
                            onClick={() =>
                              handleSolveQuestion(
                                q,
                                figInfo.hasFigure && canVisionSolve ? 'vision' : 'text',
                              )
                            }
                            data-testid="quiz-ai-solve-btn"
                          >
                            {solvingMode
                              ? 'AI 求解中…'
                              : figInfo.hasFigure && canVisionSolve
                                ? '看原图 AI 求解'
                                : 'AI 求解'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => openInlineEditor(q)}
                            data-testid="quiz-edit-answer-btn"
                          >
                            <IconEdit />
                            <span>编辑答案</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}

                {/* For pending choice questions, also expose prominent AI solve & Edit bar right below options */}
                {q.type === 'choice' && ansStatus === 'pending' && canMutateQuestions && !open && (
                  <div className="row no-print" style={{ gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={Boolean(solvingMode)}
                      onClick={() =>
                        handleSolveQuestion(
                          q,
                          figInfo.hasFigure && canVisionSolve ? 'vision' : 'text',
                        )
                      }
                      data-testid="quiz-ai-solve-btn"
                    >
                      {solvingMode
                        ? 'AI 求解中…'
                        : figInfo.hasFigure && canVisionSolve
                          ? '看原图 AI 求解'
                          : 'AI 求解'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => openInlineEditor(q)}
                      data-testid="quiz-edit-answer-btn"
                    >
                      <IconEdit />
                      <span>编辑答案</span>
                    </button>
                  </div>
                )}

                {solveErr && (
                  <div
                    className="notice-strip notice-danger no-print"
                    data-testid="quiz-solve-error"
                  >
                    <span>{solveErr.message}</span>
                    {solveErr.offerTextFallback && canMutateQuestions && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={Boolean(solvingMode)}
                        onClick={() => handleSolveQuestion(q, 'text')}
                        data-testid="quiz-solve-text-fallback-btn"
                      >
                        降级纯文本求解
                      </button>
                    )}
                  </div>
                )}

                {open && (
                  <div className="quiz-answer-sheet stack" style={{ gap: 10 }}>
                    {ansStatus === 'inferred' && (
                      <div
                        className="notice-strip notice-amber"
                        style={{ padding: '6px 10px', fontSize: 12.5 }}
                        data-testid="quiz-inferred-answer-warning"
                      >
                        <span>
                          原书未附标准答案，以下为模型
                          {q.solvedBy === 'vision' ? '结合原页插图推导的' : '推导'}
                          解答，仅供参考，请结合原书与课堂笔记核对。
                        </span>
                      </div>
                    )}

                    {!isEditing && (
                      <>
                        {ansStatus === 'pending' && !q.answer.trim() ? (
                          <div className="row-between" style={{ gap: 10 }}>
                            <span className="muted">
                              本题当前仅拆出原题（尚无参考答案），可按需发起单题 AI
                              求解、录入个人答案，或在构建页导入配套答案册一键回填。
                            </span>
                            {!readOnlyDemo && (
                              <div className="row no-print" style={{ gap: 6 }}>
                                <button
                                  type="button"
                                  className={`btn btn-sm ${isTutorOpen ? 'btn-primary' : 'btn-ghost'}`}
                                  style={{ height: 26, padding: '0 9px', fontSize: 12 }}
                                  onClick={() =>
                                    toggleTutorDrawer(q, canAttachTutorImage && figInfo.hasFigure)
                                  }
                                  data-testid="quiz-tutor-toggle-btn"
                                >
                                  <IconChat />
                                  <span>
                                    {isTutorOpen
                                      ? '收起追问'
                                      : tutorTurns.length > 0
                                        ? `追问 AI (${Math.ceil(tutorTurns.length / 2)})`
                                        : '追问 AI'}
                                  </span>
                                </button>
                                {canMutateQuestions && (
                                  <>
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-primary"
                                      disabled={Boolean(solvingMode)}
                                      onClick={() =>
                                        handleSolveQuestion(
                                          q,
                                          figInfo.hasFigure && canVisionSolve ? 'vision' : 'text',
                                        )
                                      }
                                      data-testid="quiz-sheet-ai-solve-btn"
                                    >
                                      {solvingMode
                                        ? 'AI 求解中…'
                                        : figInfo.hasFigure && canVisionSolve
                                          ? '看原图 AI 求解'
                                          : 'AI 求解'}
                                    </button>
                                    {figInfo.hasFigure && canVisionSolve && (
                                      <button
                                        type="button"
                                        className="btn btn-sm"
                                        disabled={Boolean(solvingMode)}
                                        onClick={() => handleSolveQuestion(q, 'text')}
                                      >
                                        纯文本求解
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      className="btn btn-sm"
                                      onClick={() => openInlineEditor(q)}
                                    >
                                      <IconEdit />
                                      <span>编辑答案</span>
                                    </button>
                                    {!q.variantOfQuestionId && (
                                      <button
                                        type="button"
                                        className="btn btn-sm btn-ghost"
                                        style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                                        disabled={Boolean(generatingVariantsMap[q.id])}
                                        onClick={() => void handleGenerateVariants(q, idx)}
                                        data-testid="quiz-generate-variants-btn"
                                      >
                                        <IconSpark />
                                        <span>
                                          {generatingVariantsMap[q.id]
                                            ? '生成变式中…'
                                            : '生成变式题'}
                                        </span>
                                      </button>
                                    )}
                                    {!isApiConfigured ? (
                                      <>
                                        <button
                                          type="button"
                                          className="btn btn-sm btn-ghost"
                                          style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                                          onClick={() => openQuestionBridgeModal(q, idx, 'solve')}
                                          data-testid="quiz-manual-bridge-btn"
                                        >
                                          无 API？手动复制/粘贴
                                        </button>
                                        {!q.variantOfQuestionId && (
                                          <button
                                            type="button"
                                            className="btn btn-sm btn-ghost"
                                            style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                                            onClick={() =>
                                              openQuestionBridgeModal(q, idx, 'variant')
                                            }
                                            data-testid="quiz-manual-variant-bridge-btn"
                                          >
                                            桥接变式
                                          </button>
                                        )}
                                      </>
                                    ) : (
                                      <>
                                        <button
                                          type="button"
                                          className="btn btn-sm btn-ghost"
                                          style={{ height: 26, padding: '0 7px', fontSize: 12 }}
                                          aria-expanded={Boolean(moreMenuOpenMap[q.id])}
                                          title="展开无 API 手动桥接选项"
                                          onClick={() => toggleMoreActionsMenu(q.id)}
                                          data-testid="quiz-more-actions-toggle"
                                        >
                                          ···
                                        </button>
                                        {moreMenuOpenMap[q.id] && (
                                          <button
                                            type="button"
                                            className="btn btn-sm btn-ghost"
                                            style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                                            onClick={() => openQuestionBridgeModal(q, idx, 'solve')}
                                            data-testid="quiz-manual-bridge-btn"
                                          >
                                            无 API？手动复制/粘贴
                                          </button>
                                        )}
                                      </>
                                    )}
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        ) : (
                          <>
                            <div
                              className="row-between"
                              style={{ gap: 8, alignItems: 'flex-start' }}
                            >
                              <div className="row" style={{ gap: 8, alignItems: 'baseline' }}>
                                <div>
                                  <strong style={{ color: 'var(--ink)' }}>答案：</strong>
                                  <MathText text={q.answer} />
                                </div>
                                {ansStatus === 'inferred' && (
                                  <span
                                    className="tag tag-amber"
                                    title="原书未附答案，由模型推导求解"
                                  >
                                    模型解答{q.solvedBy === 'vision' ? ' · 看原图' : ''} · 仅供参考
                                  </span>
                                )}
                                {ansStatus === 'user_edited' && (
                                  <span className="tag tag-green">已手改</span>
                                )}
                              </div>

                              {!readOnlyDemo && (
                                <div className="row no-print" style={{ gap: 6 }}>
                                  <button
                                    type="button"
                                    className={`btn btn-sm ${isTutorOpen ? 'btn-primary' : 'btn-ghost'}`}
                                    style={{ height: 26, padding: '0 9px', fontSize: 12 }}
                                    onClick={() =>
                                      toggleTutorDrawer(q, canAttachTutorImage && figInfo.hasFigure)
                                    }
                                    data-testid="quiz-tutor-toggle-btn"
                                  >
                                    <IconChat />
                                    <span>
                                      {isTutorOpen
                                        ? '收起追问'
                                        : tutorTurns.length > 0
                                          ? `追问 AI (${Math.ceil(tutorTurns.length / 2)})`
                                          : '追问 AI'}
                                    </span>
                                  </button>
                                  {canMutateQuestions && (
                                    <>
                                      <button
                                        type="button"
                                        className="btn btn-sm btn-ghost"
                                        style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                                        disabled={Boolean(solvingMode)}
                                        onClick={() => handleSolveQuestion(q, 'diagram_only')}
                                        data-testid="quiz-diagram-only-btn"
                                        title="保留当前答案与解析不变，仅针对本题绘制专属数图结合示意图"
                                      >
                                        {solvingMode === 'diagram_only'
                                          ? '绘图中…'
                                          : q.diagram
                                            ? '重画解析图'
                                            : '补画解析图'}
                                      </button>
                                      {canVisionSolve && (
                                        <button
                                          type="button"
                                          className="btn btn-sm btn-ghost"
                                          style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                                          disabled={Boolean(solvingMode)}
                                          onClick={() => handleSolveQuestion(q, 'vision')}
                                          data-testid="quiz-vision-resolve-btn"
                                        >
                                          {solvingMode === 'vision' ? '看图重解中…' : '看原图重解'}
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        className="btn btn-sm btn-ghost"
                                        style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                                        disabled={Boolean(solvingMode)}
                                        onClick={() => handleSolveQuestion(q, 'text')}
                                        data-testid="quiz-text-resolve-btn"
                                      >
                                        {solvingMode === 'text' ? '求解中…' : '重新求解'}
                                      </button>
                                      <button
                                        type="button"
                                        className="btn btn-sm btn-ghost"
                                        style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                                        onClick={() => openInlineEditor(q)}
                                        data-testid="quiz-edit-answer-btn"
                                      >
                                        <IconEdit />
                                        <span>编辑答案</span>
                                      </button>
                                      {!q.variantOfQuestionId && (
                                        <button
                                          type="button"
                                          className="btn btn-sm btn-ghost"
                                          style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                                          disabled={Boolean(generatingVariantsMap[q.id])}
                                          onClick={() => void handleGenerateVariants(q, idx)}
                                          title="基于本题核心考点与个人错题笔记，生成 2 道同考点变式强化题"
                                          data-testid="quiz-generate-variants-btn"
                                        >
                                          <IconSpark />
                                          <span>
                                            {generatingVariantsMap[q.id]
                                              ? '生成变式中…'
                                              : '生成变式题'}
                                          </span>
                                        </button>
                                      )}
                                      {!isApiConfigured ? (
                                        <>
                                          <button
                                            type="button"
                                            className="btn btn-sm btn-ghost"
                                            style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                                            onClick={() =>
                                              openQuestionBridgeModal(
                                                q,
                                                idx,
                                                ansStatus === 'official' ? 'diagram_only' : 'solve',
                                              )
                                            }
                                            data-testid="quiz-manual-bridge-btn"
                                          >
                                            无 API？手动复制/粘贴
                                          </button>
                                          {!q.variantOfQuestionId && (
                                            <button
                                              type="button"
                                              className="btn btn-sm btn-ghost"
                                              style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                                              onClick={() =>
                                                openQuestionBridgeModal(q, idx, 'variant')
                                              }
                                              data-testid="quiz-manual-variant-bridge-btn"
                                            >
                                              桥接变式
                                            </button>
                                          )}
                                        </>
                                      ) : (
                                        <>
                                          <button
                                            type="button"
                                            className="btn btn-sm btn-ghost"
                                            style={{ height: 26, padding: '0 7px', fontSize: 12 }}
                                            aria-expanded={Boolean(moreMenuOpenMap[q.id])}
                                            title="展开无 API 手动桥接选项"
                                            onClick={() => toggleMoreActionsMenu(q.id)}
                                            data-testid="quiz-more-actions-toggle"
                                          >
                                            ···
                                          </button>
                                          {moreMenuOpenMap[q.id] && (
                                            <button
                                              type="button"
                                              className="btn btn-sm btn-ghost"
                                              style={{ height: 26, padding: '0 8px', fontSize: 12 }}
                                              onClick={() =>
                                                openQuestionBridgeModal(
                                                  q,
                                                  idx,
                                                  ansStatus === 'official'
                                                    ? 'diagram_only'
                                                    : 'solve',
                                                )
                                              }
                                              data-testid="quiz-manual-bridge-btn"
                                            >
                                              无 API？手动复制/粘贴
                                            </button>
                                          )}
                                        </>
                                      )}
                                    </>
                                  )}
                                </div>
                              )}
                            </div>

                            {q.explanation.trim() && (
                              <div style={{ color: 'var(--ink-2)' }}>
                                <strong style={{ color: 'var(--ink)' }}>解析：</strong>
                                <MathText text={q.explanation} />
                              </div>
                            )}
                          </>
                        )}

                        {/* Universal DiagramBlock (Mermaid / Sanitized SVG) */}
                        {q.diagram && <DiagramBlock diagram={q.diagram} />}

                        {variantResultsMap[q.id] && (
                          <div
                            className={`notice-strip ${
                              variantResultsMap[q.id]!.isError ? 'notice-danger' : 'notice-brand'
                            } no-print`}
                            style={{ padding: '6px 10px', fontSize: 12.5 }}
                            data-testid="quiz-variant-result-notice"
                          >
                            <span>{variantResultsMap[q.id]!.message}</span>
                            {variantResultsMap[q.id]!.addedIds.length > 0 && (
                              <button
                                type="button"
                                className="btn btn-sm btn-primary"
                                style={{
                                  height: 25,
                                  padding: '0 9px',
                                  fontSize: 12,
                                  flexShrink: 0,
                                }}
                                onClick={() =>
                                  locateQuestionCard(variantResultsMap[q.id]!.addedIds[0]!)
                                }
                                data-testid="quiz-locate-variant-btn"
                              >
                                定位查看新变式题 →
                              </button>
                            )}
                          </div>
                        )}

                        {/* User Personal Note & Attached Images */}
                        {q.userNote?.trim() && (
                          <div className="quiz-user-note" data-testid="quiz-user-note-display">
                            <strong style={{ color: 'var(--brand-ink)', fontSize: 12.5 }}>
                              个人笔记：
                            </strong>
                            <div style={{ marginTop: 2 }}>
                              <MathText text={q.userNote} />
                            </div>
                          </div>
                        )}

                        {q.userImageIds && q.userImageIds.length > 0 && (
                          <div className="quiz-image-strip" data-testid="quiz-user-images-display">
                            {q.userImageIds.map((imgId, imgIdx) => {
                              const url = `/api/courses/${encodeURIComponent(courseId)}/question-images/${encodeURIComponent(imgId)}`;
                              return (
                                <button
                                  key={imgId}
                                  type="button"
                                  className="quiz-image-thumb-btn"
                                  title="点击放大查看配图"
                                  onClick={() =>
                                    setZoomedUserImage({
                                      url,
                                      title: `${q.sourceNumber || `第 ${idx + 1} 题`} · 解析配图 ${imgIdx + 1}`,
                                    })
                                  }
                                >
                                  <img
                                    src={url}
                                    alt={`解析配图 ${imgIdx + 1}`}
                                    className="quiz-image-thumb"
                                    loading="lazy"
                                  />
                                </button>
                              );
                            })}
                          </div>
                        )}

                        {/* Companion Answer-Key PDF / PPTX Inline Preview */}
                        {answerKeyPdfs.length > 0 &&
                          (isAnsPdfOpen ? (
                            <div className="stack" style={{ gap: 8 }}>
                              {answerKeyPdfs.map((ak) =>
                                ak.sourceKind === 'pptx' ? (
                                  <SlidePageInlinePreview
                                    key={`${ak.sourceId}:${ak.page}`}
                                    courseId={courseId}
                                    sourceId={ak.sourceId}
                                    page={ak.page}
                                    title={`配套答案册课件 · 第 ${ak.page} 页`}
                                    badgeText={ak.sourceName}
                                    onJumpToReader={() => onJump(ak.citation)}
                                    onCollapse={() =>
                                      setAnswerPdfExpanded((prev) => ({ ...prev, [q.id]: false }))
                                    }
                                    testId="quiz-answer-key-pdf-preview"
                                  />
                                ) : (
                                  <PdfPageInlinePreview
                                    key={`${ak.sourceId}:${ak.page}`}
                                    courseId={courseId}
                                    sourceId={ak.sourceId}
                                    page={ak.page}
                                    title={`配套答案册原页 · 第 ${ak.page} 页`}
                                    badgeText={ak.sourceName}
                                    onJumpToReader={() => onJump(ak.citation)}
                                    onCollapse={() =>
                                      setAnswerPdfExpanded((prev) => ({ ...prev, [q.id]: false }))
                                    }
                                    testId="quiz-answer-key-pdf-preview"
                                  />
                                ),
                              )}
                            </div>
                          ) : (
                            <div className="row no-print" style={{ gap: 8 }}>
                              <button
                                type="button"
                                className="btn btn-sm btn-ghost"
                                style={{ height: 26, padding: '0 9px', fontSize: 12 }}
                                onClick={() =>
                                  setAnswerPdfExpanded((prev) => ({ ...prev, [q.id]: true }))
                                }
                                data-testid="quiz-expand-answer-key-pdf-btn"
                              >
                                <IconPage />
                                <span>
                                  展开答案册原页（
                                  {answerKeyPdfs.map((a) => `p.${a.page}`).join(', ')}）
                                </span>
                              </button>
                            </div>
                          ))}
                      </>
                    )}

                    {/* Inline Answer / Explanation / Personal Note Editor with Ctrl+V Image Paste */}
                    {isEditing && canMutateQuestions && (
                      <div
                        className="quiz-inline-editor stack no-print"
                        onPaste={(e) => handleEditorPaste(q, e)}
                        data-testid="quiz-inline-editor"
                      >
                        <div className="row-between">
                          <strong style={{ fontSize: 13.5, color: 'var(--ink)' }}>
                            编辑参考答案与个人笔记
                          </strong>
                          <span className="muted" style={{ fontSize: 12 }}>
                            支持 $...$ 公式 · 直接按 Ctrl+V 即可粘贴剪贴板截图
                          </span>
                        </div>

                        <div className="field">
                          <label htmlFor={`edit-ans-${q.id}`}>参考答案</label>
                          <input
                            id={`edit-ans-${q.id}`}
                            className="input"
                            placeholder="如：B 或 $\frac{1}{s+2}$"
                            value={editDraft.answer}
                            onChange={(e) =>
                              setEditDraft((prev) => ({ ...prev, answer: e.target.value }))
                            }
                            data-testid="quiz-edit-answer-input"
                          />
                        </div>

                        <div className="field">
                          <label htmlFor={`edit-exp-${q.id}`}>解析步骤</label>
                          <textarea
                            id={`edit-exp-${q.id}`}
                            className="textarea"
                            style={{ minHeight: 88 }}
                            placeholder="输入分步推导或订正要点（支持 $...$ / $$...$$ 公式）…"
                            value={editDraft.explanation}
                            onChange={(e) =>
                              setEditDraft((prev) => ({ ...prev, explanation: e.target.value }))
                            }
                            data-testid="quiz-edit-explanation-input"
                          />
                        </div>

                        <div className="field">
                          <label htmlFor={`edit-note-${q.id}`}>个人笔记（可选）</label>
                          <textarea
                            id={`edit-note-${q.id}`}
                            className="textarea"
                            style={{ minHeight: 60 }}
                            placeholder="记录自己的易错点、二级结论或考前提醒…"
                            value={editDraft.userNote}
                            onChange={(e) =>
                              setEditDraft((prev) => ({ ...prev, userNote: e.target.value }))
                            }
                            data-testid="quiz-edit-note-input"
                          />
                        </div>

                        <div className="field">
                          <div className="row-between">
                            <label>
                              解析配图（在编辑区内按 <span className="mono">Ctrl+V</span>{' '}
                              粘贴截图，或选择图片）
                            </label>
                            <label
                              className="btn btn-sm"
                              style={{ height: 26, fontSize: 12, cursor: 'pointer' }}
                            >
                              <span>{uploadingImgId === q.id ? '上传中…' : '+ 上传配图'}</span>
                              <input
                                type="file"
                                accept="image/png,image/jpeg,image/webp,image/gif"
                                multiple
                                style={{ display: 'none' }}
                                disabled={uploadingImgId === q.id}
                                onChange={(e) => {
                                  const pickedFiles = Array.from(e.target.files ?? []);
                                  e.currentTarget.value = '';
                                  if (pickedFiles.length) {
                                    void uploadImagesForQuestion(q, pickedFiles);
                                  }
                                }}
                                data-testid="quiz-upload-image-input"
                              />
                            </label>
                          </div>

                          {editDraft.userImageIds.length > 0 && (
                            <div className="quiz-image-strip" style={{ marginTop: 4 }}>
                              {editDraft.userImageIds.map((imgId, imgIdx) => {
                                const url = `/api/courses/${encodeURIComponent(courseId)}/question-images/${encodeURIComponent(imgId)}`;
                                return (
                                  <div key={imgId} className="quiz-image-edit-item">
                                    <button
                                      type="button"
                                      className="quiz-image-thumb-btn"
                                      onClick={() =>
                                        setZoomedUserImage({
                                          url,
                                          title: `配图预览 ${imgIdx + 1}`,
                                        })
                                      }
                                    >
                                      <img
                                        src={url}
                                        alt={`已上传配图 ${imgIdx + 1}`}
                                        className="quiz-image-thumb"
                                      />
                                    </button>
                                    <button
                                      type="button"
                                      className="quiz-image-remove-btn"
                                      aria-label={`移除配图 ${imgIdx + 1}`}
                                      title="移除此配图"
                                      onClick={() =>
                                        setEditDraft((prev) => ({
                                          ...prev,
                                          userImageIds: prev.userImageIds.filter(
                                            (x) => x !== imgId,
                                          ),
                                        }))
                                      }
                                    >
                                      ×
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>

                        {editError && (
                          <div className="field-hint" style={{ color: 'var(--danger)' }}>
                            {editError}
                          </div>
                        )}

                        <div className="row-between" style={{ paddingTop: 4 }}>
                          <div>
                            {hasUserOverride && (
                              <button
                                type="button"
                                className="btn btn-sm btn-danger-ghost"
                                disabled={savingEditId === q.id}
                                onClick={() => handleRestoreOriginalQuestion(q)}
                                data-testid="quiz-restore-original-btn"
                              >
                                恢复原版
                              </button>
                            )}
                          </div>
                          <div className="row" style={{ gap: 6 }}>
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              disabled={savingEditId === q.id}
                              onClick={() => {
                                setEditingId(null);
                                setEditError(null);
                              }}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              disabled={savingEditId === q.id || uploadingImgId === q.id}
                              onClick={() => handleSaveQuestionEdit(q)}
                              data-testid="quiz-save-edit-btn"
                            >
                              {savingEditId === q.id ? '保存中…' : '保存'}
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="mastery-bar no-print" data-testid="quiz-mastery-actions">
                      <div className="row" style={{ gap: 7 }}>
                        <button
                          type="button"
                          className={`mastery-btn${currentStatus === 'mastered' ? ' is-mastered' : ''}`}
                          disabled={isSavingThisMastery}
                          onClick={() => handleSetMastery(q, 'mastered')}
                          data-testid="quiz-mastery-btn-mastered"
                        >
                          {currentStatus === 'mastered' && reviewHint?.isDue
                            ? '巩固已掌握'
                            : '已掌握'}
                        </button>
                        <button
                          type="button"
                          className={`mastery-btn${currentStatus === 'review' ? ' is-review' : ''}`}
                          disabled={isSavingThisMastery}
                          onClick={() => handleSetMastery(q, 'review')}
                          data-testid="quiz-mastery-btn-review"
                        >
                          再看一遍
                        </button>
                        <button
                          type="button"
                          className={`mastery-btn${
                            currentStatus === 'wrong'
                              ? ' is-wrong'
                              : choiceAnsweredWrong && !currentStatus
                                ? ' is-recommended'
                                : ''
                          }`}
                          disabled={isSavingThisMastery}
                          onClick={() => handleSetMastery(q, 'wrong')}
                          data-testid="quiz-mastery-btn-wrong"
                        >
                          不会（入错题）
                        </button>
                        {currentStatus && (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            style={{ height: 28, padding: '0 8px', fontSize: 12 }}
                            disabled={isSavingThisMastery}
                            onClick={() => handleSetMastery(q, null)}
                            data-testid="quiz-clear-mastery-btn"
                          >
                            取消标记
                          </button>
                        )}
                      </div>
                      <span className="muted" style={{ fontSize: 12 }}>
                        {choiceAnsweredWrong && !currentStatus
                          ? '答错建议标记「不会（入错题）」'
                          : readOnlyDemo
                            ? '进度暂存于当前浏览器'
                            : currentStatus && reviewHint?.isDue
                              ? '本题已到期，点击对应掌握状态即可推进下一轮艾宾浩斯间隔'
                              : currentStatus
                                ? '可随时切换状态或点击「取消标记」清除记录'
                                : '标记后自动同步至错题筛选与闪卡'}
                      </span>
                    </div>

                    {(currentStatus === 'wrong' || currentStatus === 'review') && (
                      <div
                        className="quiz-mistake-tags-row no-print"
                        role="group"
                        aria-label="本题错因标签"
                        data-testid="quiz-mistake-tags"
                      >
                        <span className="muted" style={{ fontSize: 12 }}>
                          错因标签：
                        </span>
                        <div className="row" style={{ gap: 6 }}>
                          {MISTAKE_TAG_VALUES.map((tag) => {
                            const isSelected = currentMistakeTag === tag;
                            return (
                              <button
                                key={tag}
                                type="button"
                                className={`mistake-tag-chip${isSelected ? ' active' : ''}`}
                                disabled={isSavingThisMastery}
                                aria-pressed={isSelected}
                                onClick={() => void handleSetMistakeTag(q, isSelected ? null : tag)}
                                data-testid={`quiz-mistake-tag-${tag}`}
                              >
                                {QUIZ_MISTAKE_TAG_LABELS[tag]}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {open && isTutorOpen && !readOnlyDemo && (
                  <div
                    className="quiz-tutor-drawer no-print"
                    role="complementary"
                    aria-label="追问 AI 助教"
                    data-shortcut-block="true"
                    data-testid="quiz-tutor-drawer"
                  >
                    <div className="row-between">
                      <div className="row" style={{ gap: 8 }}>
                        <strong style={{ fontSize: 13 }}>追问 AI 助教</strong>
                        <span className="muted" style={{ fontSize: 12 }}>
                          紧扣本题题干与当前解析分步答疑（支持多轮对话与公式渲染）
                        </span>
                      </div>
                      <div className="row" style={{ gap: 6 }}>
                        {tutorTurns.length > 0 && (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            style={{ height: 24, padding: '0 7px', fontSize: 12 }}
                            disabled={isAskingTutor}
                            onClick={() => setTutorThreads((prev) => ({ ...prev, [q.id]: [] }))}
                          >
                            清空记录
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          style={{ height: 24, padding: '0 7px', fontSize: 12 }}
                          onClick={() => setTutorOpenMap((prev) => ({ ...prev, [q.id]: false }))}
                        >
                          收起
                        </button>
                      </div>
                    </div>

                    {tutorTurns.length > 0 && (
                      <div className="quiz-tutor-thread" data-testid="quiz-tutor-thread">
                        {tutorTurns.map((turn) =>
                          turn.role === 'user' ? (
                            <div
                              key={turn.id}
                              className="quiz-tutor-user"
                              data-testid="quiz-tutor-msg-user"
                            >
                              <MathText text={turn.content} />
                            </div>
                          ) : (
                            <div
                              key={turn.id}
                              className="quiz-tutor-ai"
                              data-testid="quiz-tutor-msg-ai"
                            >
                              {turn.fallbackNotice && (
                                <div
                                  className="notice-strip notice-amber"
                                  style={{ padding: '4px 9px', fontSize: 12 }}
                                >
                                  <span>{turn.fallbackNotice}</span>
                                </div>
                              )}
                              <div>
                                <MathText text={turn.content} />
                              </div>
                              <div className="quiz-tutor-ai-foot">
                                <span className="muted mono" style={{ fontSize: 11.5 }}>
                                  AI 助教{turn.usedVision ? ' · 已附原书页图' : ''}
                                </span>
                                {canMutateQuestions ? (
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    style={{
                                      height: 25,
                                      padding: '0 9px',
                                      fontSize: 12,
                                      ...(turn.savedToNote
                                        ? {
                                            color: 'var(--green)',
                                            borderColor: 'var(--green-border)',
                                            background: 'var(--green-soft)',
                                          }
                                        : {}),
                                    }}
                                    disabled={
                                      Boolean(turn.savedToNote) || savingTutorNoteTurnId === turn.id
                                    }
                                    onClick={() => void handleSaveTutorTurnToNote(q, turn)}
                                    data-testid="quiz-tutor-save-note-btn"
                                  >
                                    {turn.savedToNote
                                      ? '✓ 已存入本题笔记'
                                      : savingTutorNoteTurnId === turn.id
                                        ? '存入中…'
                                        : '存入本题笔记'}
                                  </button>
                                ) : (
                                  <span className="muted" style={{ fontSize: 11.5 }}>
                                    示例课只读，自建课程可一键存入笔记
                                  </span>
                                )}
                              </div>
                            </div>
                          ),
                        )}
                        {isAskingTutor && (
                          <div className="muted" style={{ fontSize: 12.5, padding: '2px 4px' }}>
                            AI 助教正在结合本题推导答疑…
                          </div>
                        )}
                      </div>
                    )}

                    {tutorTurns.length === 0 && isAskingTutor && (
                      <div className="muted" style={{ fontSize: 12.5, padding: '2px 4px' }}>
                        AI 助教正在结合本题推导答疑…
                      </div>
                    )}

                    {tutorError && (
                      <div
                        className="notice-strip notice-danger"
                        style={{ padding: '6px 10px', fontSize: 12.5 }}
                        data-testid="quiz-tutor-error"
                      >
                        <span>{tutorError}</span>
                      </div>
                    )}

                    <div className="quiz-tutor-compose">
                      <textarea
                        className="textarea"
                        rows={2}
                        style={{ minHeight: 56, fontSize: 13.5 }}
                        placeholder="输入卡壳的步骤或疑问（如：为什么这一步可以直接代入泰勒展开？Enter 发送，Shift+Enter 换行）…"
                        value={tutorInputs[q.id] ?? ''}
                        disabled={isAskingTutor}
                        onChange={(e) =>
                          setTutorInputs((prev) => ({ ...prev, [q.id]: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            void handleSendTutorAsk(q, canAttachTutorImage);
                          }
                        }}
                        data-testid="quiz-tutor-input"
                      />
                      <div className="row-between">
                        <label
                          className="row"
                          style={{
                            gap: 6,
                            fontSize: 12.5,
                            color: canAttachTutorImage ? 'var(--ink-2)' : 'var(--muted)',
                            cursor: canAttachTutorImage ? 'pointer' : 'not-allowed',
                          }}
                          title={
                            !questionPdf
                              ? '本题暂无原书 PDF 页码出处'
                              : !hasVlm
                                ? '需先在模型设置页配置支持视觉的 VLM 后方可选用'
                                : `将原书第 ${questionPdf.page} 页高清截图一并发送给视觉助教`
                          }
                        >
                          <input
                            type="checkbox"
                            style={{ accentColor: 'var(--brand)' }}
                            checked={canAttachTutorImage && Boolean(tutorIncludeImageMap[q.id])}
                            disabled={!canAttachTutorImage || isAskingTutor}
                            onChange={(e) =>
                              setTutorIncludeImageMap((prev) => ({
                                ...prev,
                                [q.id]: e.target.checked,
                              }))
                            }
                            data-testid="quiz-tutor-include-image-checkbox"
                          />
                          <span>
                            附带原书页图{questionPdf ? ` (p.${questionPdf.page})` : ''}
                            {!questionPdf ? '（无 PDF 来源）' : !hasVlm ? '（需配置 VLM）' : ''}
                          </span>
                        </label>

                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={isAskingTutor || !(tutorInputs[q.id] ?? '').trim()}
                          onClick={() => void handleSendTutorAsk(q, canAttachTutorImage)}
                          data-testid="quiz-tutor-send-btn"
                        >
                          {isAskingTutor ? '答疑中…' : '发送追问'}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {viewMode === 'focus' && !isPrinting && (
                  <div
                    className="quiz-focus-shortcut-hint no-print"
                    data-testid="quiz-focus-shortcut-hint"
                  >
                    <span>
                      <span className="kbd-chip">Space</span> 核对/收起答案
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      <span className="kbd-chip">1</span> 已掌握
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      <span className="kbd-chip">2</span> 再看一遍
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      <span className="kbd-chip">3</span> 不会
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      <span className="kbd-chip">←</span> / <span className="kbd-chip">→</span>{' '}
                      切换上下题
                    </span>
                  </div>
                )}
              </article>
            );
          })}
        </>
      )}

      {bridgeModalTarget && canMutateQuestions && (
        <QuestionBridgeModal
          courseId={courseId}
          question={bridgeModalTarget.question}
          questionLabel={bridgeModalTarget.label}
          initialMode={bridgeModalTarget.initialMode}
          onClose={() => setBridgeModalTarget(null)}
          onImported={async (questionId, importedMode) => {
            const beforeIds = new Set(questions.map((item) => item.id));
            const updatedList = await reloadQuestionsSilently();
            setRevealed((prev) => ({ ...prev, [questionId]: true }));
            if (editingId === questionId) {
              setEditingId(null);
            }
            if (importedMode === 'variant' && updatedList) {
              const newlyAdded = updatedList.filter(
                (item) => !beforeIds.has(item.id) && item.variantOfQuestionId === questionId,
              );
              if (newlyAdded.length > 0) {
                setVariantResultsMap((prev) => ({
                  ...prev,
                  [questionId]: {
                    addedIds: newlyAdded.map((item) => item.id),
                    message: `已通过手动桥接导入 ${newlyAdded.length} 道同考点变式强化题。`,
                  },
                }));
              }
            }
            await onCourseStatsUpdated?.();
          }}
        />
      )}

      {zoomedUserImage && (
        <MediaLightbox title={zoomedUserImage.title} onClose={() => setZoomedUserImage(null)}>
          <img
            src={zoomedUserImage.url}
            alt={zoomedUserImage.title}
            className="lightbox-user-img"
          />
        </MediaLightbox>
      )}
    </div>
  );
}
