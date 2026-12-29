'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  resolveQuestionAnswerStatus,
  type BridgeQuestionSolveMode,
  type Capabilities,
  type Chapter,
  type ExerciseSolveMode,
  type Question,
} from '@course-notes/core/shared';
import type {
  WebBridgeExportedTask,
  WebBridgeImportResult,
  WebBridgeTaskItem,
} from '@/lib/view-types';
import { IconCopy } from './BrandIcons';

export type BridgeableChapterItem = Chapter & { notesStatus?: 'ready' | 'pending' };

export function buildAgentBridgeCommand(courseId: string): string {
  return `请按仓库 docs/AGENT_SKILL.md 指引，使用我当前的订阅额度，通过 pnpm cli bridge 全自动完成课程 ${courseId} 的全部待构建章节解析并执行 finalize。`;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to legacy textarea copy */
  }
  if (typeof document === 'undefined') return false;
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', 'true');
    el.style.position = 'fixed';
    el.style.top = '-9999px';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    el.remove();
    return ok;
  } catch {
    return false;
  }
}

export function ZeroApiSubscriptionPanel({
  courseId,
  chapters,
  capabilitiesMode,
  unitLabel = '章',
  readOnlyDemo = false,
  isDemo = false,
  onOpenChapterBridge,
}: {
  courseId: string;
  chapters: BridgeableChapterItem[];
  capabilitiesMode: Capabilities['mode'];
  unitLabel?: string;
  readOnlyDemo?: boolean;
  isDemo?: boolean;
  onOpenChapterBridge: (chapterId: string) => void;
}) {
  const isUnconfigured = capabilitiesMode === 'unconfigured';
  const [expanded, setExpanded] = useState(isUnconfigured);
  const [copiedAgent, setCopiedAgent] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const firstPendingId = useMemo(
    () => chapters.find((c) => c.notesStatus !== 'ready')?.id ?? chapters[0]?.id ?? '',
    [chapters],
  );
  const [selectedChapterId, setSelectedChapterId] = useState<string>(firstPendingId);

  useEffect(() => {
    if (!chapters.length) {
      setSelectedChapterId('');
      return;
    }
    const current = chapters.find((c) => c.id === selectedChapterId);
    if (!current) {
      setSelectedChapterId(firstPendingId);
    }
  }, [chapters, selectedChapterId, firstPendingId]);

  if (readOnlyDemo || isDemo) return null;

  const pendingCount = chapters.filter((c) => c.notesStatus !== 'ready').length;
  const agentCommand = buildAgentBridgeCommand(courseId);

  const handleCopyAgent = async () => {
    await copyTextToClipboard(agentCommand);
    setCopiedAgent(true);
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null;
      setCopiedAgent(false);
    }, 2000);
  };

  return (
    <section
      className="surface-sheet stack no-print"
      style={{
        gap: expanded ? 14 : 0,
        padding: expanded ? '16px 20px' : '12px 18px',
        ...(isUnconfigured ? { borderColor: 'var(--brand-border)' } : {}),
      }}
      aria-label="零 API 订阅桥接模式"
      data-testid="zero-api-subscription-panel"
    >
      <button
        type="button"
        className="bridge-panel-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        data-testid="zero-api-panel-toggle"
      >
        <div className="row" style={{ gap: 8 }}>
          <span className={`toc-chevron${expanded ? ' open' : ''}`}>▸</span>
          <span className="bridge-panel-title">没有 API Key？用你的 AI 订阅免费解析</span>
          <span className={isUnconfigured ? 'tag tag-brand' : 'tag'}>零 API 订阅模式</span>
        </div>
        <span className="muted num" style={{ fontSize: 12 }}>
          {pendingCount > 0
            ? `待构建 ${pendingCount} / ${chapters.length} ${unitLabel}`
            : `全部 ${chapters.length} ${unitLabel}已就绪`}
          {!expanded ? ' · 点击展开' : ''}
        </span>
      </button>

      {expanded && (
        <div className="grid-2" style={{ alignItems: 'stretch' }} data-testid="zero-api-panel-body">
          {/* Path 1: Local Subscription Coding Agent Full-Book Automation */}
          <div className="bridge-path-card is-recommended">
            <div className="stack" style={{ gap: 7 }}>
              <div className="row-between" style={{ gap: 8 }}>
                <strong style={{ fontSize: 13.5, color: 'var(--ink)' }}>
                  本地订阅 Agent 全自动批量跑整本书
                </strong>
                <span className="tag tag-brand">推荐</span>
              </div>
              <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.55 }}>
                将下方口令发给 Antigravity / Claude Code / Codex / Cursor 等本地
                Agent，一句话自动完成全部待办章节解析与收尾，支持断点续跑。
              </div>
              <div className="bridge-cmd-well" data-testid="zero-api-agent-command">
                {agentCommand}
              </div>
            </div>

            <div className="row-between" style={{ paddingTop: 2 }}>
              <span className="muted mono" style={{ fontSize: 11.5 }}>
                指引文档：docs/AGENT_SKILL.md
              </span>
              <button
                type="button"
                className={`btn btn-sm ${isUnconfigured ? 'btn-primary' : ''}`}
                onClick={() => void handleCopyAgent()}
                data-testid="zero-api-copy-agent-btn"
              >
                <IconCopy />
                <span>{copiedAgent ? '✓ 已复制给 Agent' : '复制给 Agent'}</span>
              </button>
            </div>
          </div>

          {/* Path 2: Single-Chapter Copy Prompt -> Paste Web AI Reply */}
          <div className="bridge-path-card">
            <div className="stack" style={{ gap: 7 }}>
              <div className="row-between" style={{ gap: 8 }}>
                <strong style={{ fontSize: 13.5, color: 'var(--ink)' }}>
                  单章复制提示词 → 粘贴 AI 回复导入
                </strong>
                <span className="tag">轻量救急</span>
              </div>
              <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.55 }}>
                适用于 ChatGPT / Claude / Gemini / DeepSeek 等网页对话：导出单章提示词，粘贴返回的
                JSON 即刻完成结构校验并刷新阅读器与题库。
              </div>
            </div>

            {chapters.length > 0 ? (
              <div className="stack" style={{ gap: 8 }}>
                <select
                  className="select"
                  style={{ height: 32, fontSize: 12.5, padding: '4px 10px' }}
                  aria-label="选择要手动桥接的章节"
                  value={selectedChapterId}
                  onChange={(e) => setSelectedChapterId(e.target.value)}
                  data-testid="zero-api-chapter-select"
                >
                  {chapters.map((ch, idx) => (
                    <option key={ch.id} value={ch.id}>
                      {String(idx + 1).padStart(2, '0')}. {ch.title}
                      {ch.kind === 'exercise' ? '（习题）' : ''} ·{' '}
                      {ch.notesStatus === 'ready' ? '已完成' : '待构建'}
                    </option>
                  ))}
                </select>
                <div className="row-between">
                  <span className="muted" style={{ fontSize: 11.5 }}>
                    也可在下方章节清单行点击「手动桥接」
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!selectedChapterId}
                    onClick={() => {
                      if (selectedChapterId) onOpenChapterBridge(selectedChapterId);
                    }}
                    data-testid="zero-api-open-chapter-bridge-btn"
                  >
                    手动桥接
                  </button>
                </div>
              </div>
            ) : (
              <div className="muted" style={{ fontSize: 12.5 }}>
                当前课程暂无可桥接章节。
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

export function ChapterBridgeModal({
  courseId,
  chapter,
  solveMode,
  exerciseBatchSize,
  onClose,
  onImported,
  onOpenReader,
}: {
  courseId: string;
  chapter: BridgeableChapterItem;
  solveMode?: ExerciseSolveMode;
  exerciseBatchSize?: number;
  onClose: () => void;
  onImported: (chapterId: string) => Promise<void> | void;
  onOpenReader: (chapterId: string) => void;
}) {
  const isExercise = (chapter.kind ?? 'lecture') === 'exercise';

  const [batches, setBatches] = useState<WebBridgeTaskItem[]>([]);
  const [batchesLoading, setBatchesLoading] = useState(isExercise);
  const [activeTaskKey, setActiveTaskKey] = useState<string>(
    isExercise ? `exercise_batch:${chapter.id}:b1` : `lecture_chapter:${chapter.id}`,
  );

  const [exported, setExported] = useState<WebBridgeExportedTask | null>(null);
  const [exportLoading, setExportLoading] = useState(true);
  const [exportError, setExportError] = useState<string | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  // D-P1-10: Key pasted drafts by activeTaskId so switching batches NEVER leaks old text into another batch
  const [draftsByTask, setDraftsByTask] = useState<Record<string, string>>({});
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);
  const [chapterReadyToRead, setChapterReadyToRead] = useState(false);

  const mountedRef = useRef(true);
  const copiedTimerRef = useRef<number | null>(null);
  const importAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      importAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !importing) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [importing, onClose]);

  // Load exercise batch/shard list when chapter is an exercise chapter (or sharded lecture)
  useEffect(() => {
    const ctrl = new AbortController();
    setBatchesLoading(true);
    setExportError(null);
    const sp = new URLSearchParams({
      chapterId: chapter.id,
      kind: isExercise ? 'exercise_batch' : 'lecture_chapter',
      includeCompleted: '1',
    });
    if (isExercise && solveMode) sp.set('solveMode', solveMode);
    if (isExercise && exerciseBatchSize) sp.set('exerciseBatchSize', String(exerciseBatchSize));

    fetch(`/api/courses/${encodeURIComponent(courseId)}/bridge/tasks?${sp.toString()}`, {
      signal: ctrl.signal,
    })
      .then(async (r) => {
        const d = (await r.json().catch(() => ({}))) as {
          tasks?: WebBridgeTaskItem[];
          error?: string;
        };
        if (!r.ok) throw new Error(d.error || '加载任务列表失败');
        return (d.tasks ?? []).sort((a, b) => {
          const bd = (a.batchIndex ?? 1) - (b.batchIndex ?? 1);
          if (bd !== 0) return bd;
          return (a.partIndex ?? 1) - (b.partIndex ?? 1);
        });
      })
      .then((list) => {
        if (ctrl.signal.aborted || !mountedRef.current) return;
        setBatches(list);
        const firstPending = list.find((t) => t.status === 'pending')?.taskId ?? list[0]?.taskId;
        setActiveTaskKey(
          firstPending ??
            (isExercise ? `exercise_batch:${chapter.id}:b1` : `lecture_chapter:${chapter.id}`),
        );
      })
      .catch((err) => {
        if (ctrl.signal.aborted || !mountedRef.current) return;
        setExportError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!ctrl.signal.aborted && mountedRef.current) setBatchesLoading(false);
      });

    return () => {
      ctrl.abort();
    };
  }, [courseId, chapter.id, isExercise, solveMode, exerciseBatchSize]);

  const activeTaskId = activeTaskKey;
  const activeBatchItem = batches.find((b) => b.taskId === activeTaskId);
  const rawText = draftsByTask[activeTaskId] ?? '';

  const setActiveRawText = (next: string) => {
    setDraftsByTask((prev) => ({ ...prev, [activeTaskId]: next }));
  };

  // Automatically call POST /api/courses/[id]/bridge/export whenever active task changes
  useEffect(() => {
    if (batchesLoading || !activeTaskId) return;
    const ctrl = new AbortController();
    setExportLoading(true);
    setExported(null);
    setExportError(null);
    setImportError(null);
    setCopiedPrompt(false);

    fetch(`/api/courses/${encodeURIComponent(courseId)}/bridge/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ctrl.signal,
      body: JSON.stringify({
        taskId: activeTaskId,
        ...(isExercise && solveMode ? { solveMode } : {}),
        ...(isExercise && exerciseBatchSize ? { exerciseBatchSize } : {}),
      }),
    })
      .then(async (r) => {
        const d = (await r.json().catch(() => ({}))) as WebBridgeExportedTask & { error?: string };
        if (!r.ok || !d.combinedPrompt) {
          throw new Error(d.error || '导出本章提示词失败');
        }
        return d;
      })
      .then((task) => {
        if (!ctrl.signal.aborted && mountedRef.current) setExported(task);
      })
      .catch((err) => {
        if (!ctrl.signal.aborted && mountedRef.current) {
          setExported(null);
          setExportError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!ctrl.signal.aborted && mountedRef.current) setExportLoading(false);
      });

    return () => {
      ctrl.abort();
    };
  }, [courseId, activeTaskId, isExercise, batchesLoading, solveMode, exerciseBatchSize]);

  const handleCopyPrompt = async () => {
    if (!exported?.combinedPrompt) return;
    await copyTextToClipboard(exported.combinedPrompt);
    setCopiedPrompt(true);
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null;
      if (mountedRef.current) setCopiedPrompt(false);
    }, 2000);
  };

  const handleSelectTask = (nextTaskId: string) => {
    if (importing || exportLoading || nextTaskId === activeTaskId) return;
    setActiveTaskKey(nextTaskId);
    setExported(null);
    setImportError(null);
    setSuccessNotice(null);
  };

  const handleImport = async () => {
    if (!rawText.trim() || importing || !exported || exported.taskId !== activeTaskId) return;
    const ctrl = new AbortController();
    importAbortRef.current?.abort();
    importAbortRef.current = ctrl;
    setImporting(true);
    setImportError(null);
    setSuccessNotice(null);

    try {
      const res = await fetch(`/api/courses/${encodeURIComponent(courseId)}/bridge/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          taskId: activeTaskId,
          rawText,
          providerLabel: 'web-ai-paste',
          expectedSnapshotHash: exported.snapshotHash,
          ...(isExercise && solveMode ? { solveMode } : {}),
          ...(isExercise && exerciseBatchSize ? { exerciseBatchSize } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as WebBridgeImportResult & {
        error?: string;
      };
      if (ctrl.signal.aborted || !mountedRef.current) return;
      if (!res.ok) {
        setImportError(data.error || '校验与导入失败，请检查 JSON 格式');
        return;
      }

      setDraftsByTask((prev) => {
        const next = { ...prev };
        delete next[activeTaskId];
        return next;
      });

      const updatedTasks = batches.map((b) =>
        b.taskId === activeTaskId ? { ...b, status: 'completed' as const } : b,
      );
      setBatches(updatedTasks);
      await onImported(chapter.id);
      if (ctrl.signal.aborted || !mountedRef.current) return;

      if (isExercise) {
        const totalItems = Math.max(1, updatedTasks.length);
        const completedItems = updatedTasks.filter((b) => b.status === 'completed').length;
        if (data.details.assembledChapter || completedItems >= totalItems) {
          setChapterReadyToRead(true);
          setSuccessNotice(
            `全部 ${totalItems} 批习题已汇总入库！本章笔记、题库与闪卡已同步刷新，现在可直接阅读或刷题。`,
          );
        } else {
          const nextPending = updatedTasks.find((b) => b.status === 'pending')?.taskId;
          if (nextPending) setActiveTaskKey(nextPending);
          setSuccessNotice(
            `当前分批已校验入库（已完成 ${completedItems}/${totalItems}）${
              nextPending ? '，已自动切换至下一待处理分批提示词' : ''
            }。`,
          );
        }
      } else if (updatedTasks.length > 1) {
        const completedParts = updatedTasks.filter((b) => b.status === 'completed').length;
        if (completedParts >= updatedTasks.length) {
          setChapterReadyToRead(true);
          setSuccessNotice(
            `全部 ${updatedTasks.length} 个分片已自动合并入库！课程进度、笔记、题库与闪卡已同步刷新，现在可直接阅读。`,
          );
        } else {
          const nextPending = updatedTasks.find((b) => b.status === 'pending')?.taskId;
          if (nextPending) setActiveTaskKey(nextPending);
          setSuccessNotice(
            `当前分片已校验暂存（已完成 ${completedParts}/${updatedTasks.length}），已切换至下一分片。`,
          );
        }
      } else {
        setChapterReadyToRead(true);
        const qCount = data.details.questionCount ?? 0;
        const fCount = data.details.formulaCount ?? 0;
        setSuccessNotice(
          `本章已校验入库（含 ${fCount} 条公式、${qCount} 道练习题）！课程进度、笔记、题库与闪卡已同步刷新，现在可直接阅读。`,
        );
      }
    } catch (err) {
      if (!ctrl.signal.aborted && mountedRef.current) {
        setImportError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (importAbortRef.current === ctrl) {
        importAbortRef.current = null;
      }
      if (!ctrl.signal.aborted && mountedRef.current) {
        setImporting(false);
      }
    }
  };

  const totalUnits = batches.length || exported?.meta.totalBatches || 1;
  const activeUnitLabel =
    activeBatchItem?.partIndex && activeBatchItem?.totalParts
      ? `第 ${activeBatchItem.batchIndex ?? 1} 批·分片 ${activeBatchItem.partIndex}/${activeBatchItem.totalParts}`
      : isExercise && totalUnits > 1
        ? `第 ${activeBatchItem?.batchIndex ?? 1}/${totalUnits} 批`
        : '本章';
  const canImport =
    !importing &&
    !exportLoading &&
    !batchesLoading &&
    Boolean(exported) &&
    exported?.taskId === activeTaskId &&
    rawText.trim().length > 0;

  return (
    <div
      className="lightbox-backdrop no-print"
      role="dialog"
      aria-modal="true"
      aria-label={`单章手动桥接：${chapter.title}`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !importing) onClose();
      }}
      data-testid="chapter-bridge-modal"
    >
      <div className="modal-shell bridge-modal-shell" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ minWidth: 0 }}>
            <div className="row" style={{ gap: 7 }}>
              <strong style={{ fontSize: 15 }}>单章手动桥接</strong>
              <span className={isExercise ? 'tag tag-brand' : 'tag'}>
                {isExercise ? '习题拆解章' : '讲义精读章'}
              </span>
            </div>
            <div
              className="muted num"
              style={{
                fontSize: 12,
                marginTop: 2,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={chapter.title}
            >
              {chapter.title}
              {chapter.pageStart ? ` · p.${chapter.pageStart}–${chapter.pageEnd}` : ''}
            </div>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={importing}
            onClick={onClose}
            aria-label="关闭手动桥接弹窗"
          >
            关闭
          </button>
        </div>

        <div className="modal-body stack" style={{ gap: 12 }}>
          {batches.length > 1 && (
            <div className="row-between" style={{ gap: 8 }} data-testid="chapter-bridge-batches">
              <span style={{ fontSize: 12.5, fontWeight: 550, color: 'var(--ink-2)' }}>
                {isExercise ? '习题分批' : '超长讲义分片'}（需集齐全部 {batches.length}{' '}
                份后自动汇总）：
              </span>
              <div className="segmented" role="tablist" aria-label="切换分批任务">
                {batches.map((b, listIdx) => {
                  const idx = b.batchIndex ?? listIdx + 1;
                  const active = b.taskId === activeTaskId;
                  return (
                    <button
                      key={b.taskId}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      disabled={importing || exportLoading}
                      className={`seg-btn${active ? ' active' : ''}`}
                      style={{ height: 26, padding: '0 9px', fontSize: 12 }}
                      onClick={() => handleSelectTask(b.taskId)}
                      data-testid={`chapter-bridge-batch-btn-${listIdx + 1}`}
                    >
                      <span>
                        {b.partIndex && b.totalParts
                          ? isExercise
                            ? `b${idx}·${b.partIndex}/${b.totalParts}`
                            : `分片 ${b.partIndex}/${b.totalParts}`
                          : `第 ${idx}/${batches.length} 批`}
                        {b.pageStart ? ` (p.${b.pageStart}–${b.pageEnd})` : ''}
                        {b.status === 'completed' ? ' ✓' : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Step 1: Export & Copy Prompt */}
          <div className="bridge-step-box">
            <div className="row-between" style={{ gap: 10 }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>
                  1. 复制{activeUnitLabel}提示词发给任意网页 AI
                </div>
                <div
                  className="muted mono num"
                  style={{ fontSize: 12, marginTop: 2 }}
                  data-testid="chapter-bridge-prompt-stats"
                >
                  {exportLoading || batchesLoading
                    ? '正在生成提示词…'
                    : exported
                      ? `提示词 ${exported.combinedPrompt.length.toLocaleString('en-US')} 字 · 原文 ${exported.estimatedChars.toLocaleString('en-US')} 字${
                          exported.allowedRefs.length > 0
                            ? ` · 引用白名单 ${exported.allowedRefs.slice(0, 5).join(', ')}${
                                exported.allowedRefs.length > 5 ? '…' : ''
                              }`
                            : ''
                        }`
                      : '提示词加载失败'}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={exportLoading || batchesLoading || !exported?.combinedPrompt}
                onClick={() => void handleCopyPrompt()}
                data-testid="chapter-bridge-copy-prompt-btn"
              >
                <IconCopy />
                <span>{copiedPrompt ? '✓ 已复制提示词' : `复制${activeUnitLabel}提示词`}</span>
              </button>
            </div>

            {exported?.combinedPrompt && (
              <details className="details-clean" style={{ paddingTop: 8 }}>
                <summary style={{ fontSize: 12 }}>查看提示词全文（可手动全选复制）</summary>
                <textarea
                  className="textarea mono"
                  readOnly
                  rows={4}
                  style={{ marginTop: 6, minHeight: 84, fontSize: 11.5 }}
                  value={exported.combinedPrompt}
                  aria-label="本章导出提示词全文"
                  data-testid="chapter-bridge-prompt-preview"
                />
              </details>
            )}
          </div>

          {exportError && (
            <div className="notice-strip notice-danger" data-testid="chapter-bridge-export-error">
              <span>{exportError}</span>
            </div>
          )}

          {exported?.warnings && exported.warnings.length > 0 && (
            <div className="stack" style={{ gap: 6 }}>
              {exported.warnings.map((w, i) => (
                <div key={i} className="notice-strip notice-amber" style={{ fontSize: 12 }}>
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {/* Step 2: Paste AI JSON Reply & Validate/Import */}
          <div className="field">
            <label htmlFor={`bridge-paste-${chapter.id}`}>
              2. 粘贴 AI 返回的 JSON 回复（支持直接粘贴带 ```json 代码块的完整回复）
            </label>
            <textarea
              id={`bridge-paste-${chapter.id}`}
              className="textarea mono"
              rows={7}
              style={{ minHeight: 140, fontSize: 12.5 }}
              placeholder={
                isExercise
                  ? '粘贴 AI 输出的习题批次 JSON，例如 {"questions": [...], "answerEntries": [], ...}'
                  : '粘贴 AI 输出的章节 JSON，例如 {"summary": {...}, "formulas": [...], "full": {...}, "supplements": [], "questions": [...]}'
              }
              value={rawText}
              disabled={importing}
              onChange={(e) => {
                setActiveRawText(e.target.value);
                if (importError) setImportError(null);
              }}
              data-testid="chapter-bridge-paste-input"
            />
          </div>

          {importError && (
            <div
              className="notice-strip notice-danger"
              style={{ alignItems: 'flex-start' }}
              data-testid="chapter-bridge-error"
            >
              <pre className="bridge-error-pre">{importError}</pre>
            </div>
          )}

          {successNotice && (
            <div
              className="notice-strip notice-brand"
              style={{ gap: 10 }}
              data-testid="chapter-bridge-success"
            >
              <span>{successNotice}</span>
              {chapterReadyToRead && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  style={{ flexShrink: 0 }}
                  onClick={() => onOpenReader(chapter.id)}
                  data-testid="chapter-bridge-open-reader-btn"
                >
                  直接阅读本章
                </button>
              )}
            </div>
          )}
        </div>

        <div className="modal-foot">
          <span className="muted" style={{ fontSize: 12 }}>
            自动剥离思考过程与代码块、修复 LaTeX 转义并校验 Schema 与引用短号
          </span>
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={importing}
              onClick={onClose}
            >
              关闭
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={!canImport}
              onClick={() => void handleImport()}
              data-testid="chapter-bridge-import-btn"
            >
              {importing ? '校验导入中…' : `校验并导入${activeUnitLabel}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export type QuestionBridgeModalMode = BridgeQuestionSolveMode | 'variant';

export function QuestionBridgeModal({
  courseId,
  question,
  questionLabel,
  initialMode = 'solve',
  onClose,
  onImported,
}: {
  courseId: string;
  question: Question;
  questionLabel: string;
  initialMode?: QuestionBridgeModalMode;
  onClose: () => void;
  onImported: (questionId: string, mode: QuestionBridgeModalMode) => Promise<void> | void;
}) {
  const [mode, setMode] = useState<QuestionBridgeModalMode>(initialMode);
  const [variantCount, setVariantCount] = useState<1 | 2 | 3>(2);
  const [exported, setExported] = useState<WebBridgeExportedTask | null>(null);
  const [exportLoading, setExportLoading] = useState(true);
  const [exportError, setExportError] = useState<string | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  // D-P1-10: Key pasted drafts by `${taskId}:${mode}` so switching modes NEVER carries stale JSON across modes
  const [draftsByMode, setDraftsByMode] = useState<Record<string, string>>({});
  const [forceOverride, setForceOverride] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const copiedTimerRef = useRef<number | null>(null);
  const importAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      importAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !importing) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [importing, onClose]);

  const baseTaskId =
    mode === 'variant' ? `question_variant:${question.id}` : `question_solve:${question.id}`;
  const draftKey = `${baseTaskId}:${mode}`;
  const rawText = draftsByMode[draftKey] ?? '';
  const effectiveStatus = resolveQuestionAnswerStatus(question);
  const isProtectedAnswer =
    mode === 'solve' && (effectiveStatus === 'official' || effectiveStatus === 'user_edited');

  const setActiveRawText = (next: string) => {
    setDraftsByMode((prev) => ({ ...prev, [draftKey]: next }));
  };

  useEffect(() => {
    const ctrl = new AbortController();
    setExportLoading(true);
    setExported(null);
    setExportError(null);
    setImportError(null);
    setCopiedPrompt(false);

    fetch(`/api/courses/${encodeURIComponent(courseId)}/bridge/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ctrl.signal,
      body: JSON.stringify(
        mode === 'variant'
          ? {
              taskId: baseTaskId,
              variantCount,
            }
          : {
              taskId: baseTaskId,
              questionMode: mode,
            },
      ),
    })
      .then(async (r) => {
        const d = (await r.json().catch(() => ({}))) as WebBridgeExportedTask & { error?: string };
        if (!r.ok || !d.combinedPrompt) {
          throw new Error(d.error || '导出本题提示词失败');
        }
        return d;
      })
      .then((task) => {
        if (!ctrl.signal.aborted && mountedRef.current) setExported(task);
      })
      .catch((err) => {
        if (!ctrl.signal.aborted && mountedRef.current) {
          setExported(null);
          setExportError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!ctrl.signal.aborted && mountedRef.current) setExportLoading(false);
      });

    return () => {
      ctrl.abort();
    };
  }, [courseId, baseTaskId, mode, variantCount]);

  const handleSwitchMode = (nextMode: QuestionBridgeModalMode) => {
    if (importing || exportLoading || nextMode === mode) return;
    setMode(nextMode);
    setExported(null);
    setImportError(null);
    setForceOverride(false);
  };

  const handleCopyPrompt = async () => {
    if (!exported?.combinedPrompt) return;
    await copyTextToClipboard(exported.combinedPrompt);
    setCopiedPrompt(true);
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null;
      if (mountedRef.current) setCopiedPrompt(false);
    }, 2000);
  };

  const isExportSynced =
    mode === 'variant'
      ? exported?.kind === 'question_variant'
      : exported?.meta.questionMode === mode;

  const handleImport = async () => {
    if (
      !rawText.trim() ||
      importing ||
      !exported ||
      !isExportSynced ||
      (isProtectedAnswer && !forceOverride)
    ) {
      return;
    }
    const ctrl = new AbortController();
    importAbortRef.current?.abort();
    importAbortRef.current = ctrl;
    setImporting(true);
    setImportError(null);
    try {
      const res = await fetch(`/api/courses/${encodeURIComponent(courseId)}/bridge/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(
          mode === 'variant'
            ? {
                taskId: baseTaskId,
                variantCount,
                rawText,
                providerLabel: 'web-ai-paste',
                expectedSnapshotHash: exported.snapshotHash,
              }
            : {
                taskId: baseTaskId,
                questionMode: mode,
                rawText,
                providerLabel: 'web-ai-paste',
                expectedSnapshotHash: exported.snapshotHash,
                ...(forceOverride ? { force: true } : {}),
              },
        ),
      });
      const data = (await res.json().catch(() => ({}))) as WebBridgeImportResult & {
        error?: string;
      };
      if (ctrl.signal.aborted || !mountedRef.current) return;
      if (!res.ok) {
        setImportError(data.error || '校验与写入失败，请检查 JSON 字段');
        return;
      }
      await onImported(question.id, mode);
      if (mountedRef.current) {
        onClose();
      }
    } catch (err) {
      if (!ctrl.signal.aborted && mountedRef.current) {
        setImportError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (importAbortRef.current === ctrl) {
        importAbortRef.current = null;
      }
      if (!ctrl.signal.aborted && mountedRef.current) {
        setImporting(false);
      }
    }
  };

  const canImport =
    !importing &&
    !exportLoading &&
    Boolean(exported) &&
    isExportSynced &&
    rawText.trim().length > 0 &&
    (!isProtectedAnswer || forceOverride);

  return (
    <div
      className="lightbox-backdrop no-print"
      role="dialog"
      aria-modal="true"
      aria-label={`单题手动桥接：${questionLabel}`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !importing) onClose();
      }}
      data-testid="quiz-bridge-modal"
    >
      <div className="modal-shell bridge-modal-shell" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ minWidth: 0 }}>
            <div className="row" style={{ gap: 7 }}>
              <strong style={{ fontSize: 15 }}>
                {mode === 'variant' ? '无 API 手动生成同考点变式题' : '无 API 手动补解 / 补图'}
              </strong>
              <span className="tag mono">{questionLabel}</span>
            </div>
            <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
              {mode === 'variant'
                ? '基于原题核心考点与错题笔记生成不重复变式强化题，自动去重并打上「原题变式」标签'
                : mode === 'diagram_only'
                  ? '仅追加或更新本题示意图（SVG / Mermaid），绝不改动既有答案与解析文字'
                  : '写入本题覆盖层（参考答案、分步解析与可选示意图），即时渲染公式与图形'}
            </div>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={importing}
            onClick={onClose}
            aria-label="关闭单题桥接弹窗"
          >
            关闭
          </button>
        </div>

        <div className="modal-body stack" style={{ gap: 12 }}>
          <div className="row-between" style={{ gap: 8 }}>
            <span style={{ fontSize: 12.5, fontWeight: 550, color: 'var(--ink-2)' }}>
              桥接目标模式：
            </span>
            <div
              className="segmented"
              role="radiogroup"
              aria-label="单题桥接模式切换"
              data-testid="quiz-bridge-mode-switch"
            >
              <button
                type="button"
                role="radio"
                aria-checked={mode === 'solve'}
                disabled={importing || exportLoading}
                className={`seg-btn${mode === 'solve' ? ' active' : ''}`}
                style={{ height: 27, padding: '0 11px', fontSize: 12.5 }}
                onClick={() => handleSwitchMode('solve')}
                data-testid="quiz-bridge-mode-solve"
              >
                单题解答
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={mode === 'diagram_only'}
                disabled={importing || exportLoading}
                className={`seg-btn${mode === 'diagram_only' ? ' active' : ''}`}
                style={{ height: 27, padding: '0 11px', fontSize: 12.5 }}
                onClick={() => handleSwitchMode('diagram_only')}
                data-testid="quiz-bridge-mode-diagram"
              >
                仅补画解析图
              </button>
              {!question.variantOfQuestionId && (
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === 'variant'}
                  disabled={importing || exportLoading}
                  className={`seg-btn${mode === 'variant' ? ' active' : ''}`}
                  style={{ height: 27, padding: '0 11px', fontSize: 12.5 }}
                  onClick={() => handleSwitchMode('variant')}
                  data-testid="quiz-bridge-mode-variant"
                >
                  同考点变式题
                </button>
              )}
            </div>
          </div>

          {mode === 'variant' && (
            <div className="row-between" style={{ gap: 8 }}>
              <span style={{ fontSize: 12.5, color: 'var(--ink-2)' }}>目标变式题数量：</span>
              <div className="segmented" role="radiogroup" aria-label="变式题数量">
                {([1, 2, 3] as const).map((cnt) => (
                  <button
                    key={cnt}
                    type="button"
                    role="radio"
                    aria-checked={variantCount === cnt}
                    disabled={importing || exportLoading}
                    className={`seg-btn${variantCount === cnt ? ' active' : ''}`}
                    style={{ height: 25, padding: '0 10px', fontSize: 12 }}
                    onClick={() => setVariantCount(cnt)}
                    data-testid={`quiz-bridge-variant-count-${cnt}`}
                  >
                    {cnt} 道
                  </button>
                ))}
              </div>
            </div>
          )}

          {isProtectedAnswer && (
            <div
              className="notice-strip notice-amber stack"
              style={{ gap: 6, alignItems: 'flex-start', fontSize: 12.5 }}
              data-testid="quiz-bridge-protected-notice"
            >
              <span>
                本题已有{effectiveStatus === 'user_edited' ? '用户手改' : '官方'}
                答案，默认受保护不被 AI 推断覆盖。如只需补充示意图，请切换上方「仅补画解析图」。
              </span>
              <label className="row" style={{ gap: 6, cursor: 'pointer', fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={forceOverride}
                  disabled={importing}
                  onChange={(e) => setForceOverride(e.target.checked)}
                  data-testid="quiz-bridge-force-checkbox"
                />
                <span>
                  我确认强制覆盖本题已有{effectiveStatus === 'user_edited' ? '手改' : '官方'}答案
                </span>
              </label>
            </div>
          )}

          <div className="bridge-step-box">
            <div className="row-between" style={{ gap: 10 }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>
                  1. 复制本题
                  {mode === 'variant' ? '变式强化' : mode === 'diagram_only' ? '补图' : '解答'}
                  提示词发给任意网页 AI
                </div>
                <div
                  className="muted mono num"
                  style={{ fontSize: 12, marginTop: 2 }}
                  data-testid="quiz-bridge-prompt-stats"
                >
                  {exportLoading
                    ? '正在生成本题提示词…'
                    : exported
                      ? `提示词 ${exported.combinedPrompt.length.toLocaleString('en-US')} 字`
                      : '提示词加载失败'}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={exportLoading || !exported?.combinedPrompt}
                onClick={() => void handleCopyPrompt()}
                data-testid="quiz-bridge-copy-prompt-btn"
              >
                <IconCopy />
                <span>{copiedPrompt ? '✓ 已复制提示词' : '复制本题提示词'}</span>
              </button>
            </div>

            {exported?.combinedPrompt && (
              <details className="details-clean" style={{ paddingTop: 8 }}>
                <summary style={{ fontSize: 12 }}>查看提示词全文（可手动全选复制）</summary>
                <textarea
                  className="textarea mono"
                  readOnly
                  rows={4}
                  style={{ marginTop: 6, minHeight: 80, fontSize: 11.5 }}
                  value={exported.combinedPrompt}
                  aria-label="本题导出提示词全文"
                  data-testid="quiz-bridge-prompt-preview"
                />
              </details>
            )}
          </div>

          {exportError && (
            <div className="notice-strip notice-danger" data-testid="quiz-bridge-export-error">
              <span>{exportError}</span>
            </div>
          )}

          <div className="field">
            <label htmlFor={`quiz-bridge-paste-${question.id}`}>
              2. 粘贴网页 AI 返回的 JSON（支持带 ```json 代码块）
            </label>
            <textarea
              id={`quiz-bridge-paste-${question.id}`}
              className="textarea mono"
              rows={6}
              style={{ minHeight: 124, fontSize: 12.5 }}
              placeholder={
                mode === 'variant'
                  ? '粘贴变式题数组 JSON，例如 {"questions": [{"type": "calculation", "difficulty": "medium", "stem": "...", "answer": "...", "explanation": "...", "refs": []}]}'
                  : mode === 'diagram_only'
                    ? '粘贴仅含示意图的 JSON，例如 {"diagram": {"kind": "mermaid", "code": "flowchart LR\\n  A --> B", "caption": "..."}}'
                    : '粘贴单题解答 JSON，例如 {"answer": "...", "explanation": "...", "diagram": {...}}'
              }
              value={rawText}
              disabled={importing}
              onChange={(e) => {
                setActiveRawText(e.target.value);
                if (importError) setImportError(null);
              }}
              data-testid="quiz-bridge-paste-input"
            />
          </div>

          {importError && (
            <div
              className="notice-strip notice-danger"
              style={{ alignItems: 'flex-start' }}
              data-testid="quiz-bridge-error"
            >
              <pre className="bridge-error-pre">{importError}</pre>
            </div>
          )}
        </div>

        <div className="modal-foot">
          <span className="muted" style={{ fontSize: 12 }}>
            {mode === 'variant'
              ? '自动去重并追加至本章巩固题库（带「原题变式」标记）'
              : mode === 'diagram_only'
                ? '严格保留原答案与解析不变，仅更新示意图'
                : '自动校验 JSON 与安全 SVG / Mermaid 语法'}
          </span>
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={importing}
              onClick={onClose}
            >
              取消
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={!canImport}
              onClick={() => void handleImport()}
              data-testid="quiz-bridge-import-btn"
            >
              {importing
                ? '校验写入中…'
                : mode === 'variant'
                  ? '校验并导入变式题'
                  : '校验并写入本题'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
