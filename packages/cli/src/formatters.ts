import type {
  BridgeExportedTask,
  BridgeFinalizeResult,
  BridgeImportResult,
  BridgeTaskListResult,
  Chapter,
  ChapterSummary,
  CostEstimate,
  Course,
  Job,
  JobLogEntry,
  MasterySummary,
  MissingScanPageInfo,
} from '@course-notes/core';

export function formatEstimate(course: Course, est: CostEstimate): string {
  const exDesc = est.exerciseChapters
    ? `（含 ${est.exerciseChapters} 个习题拆解章，预计 ${est.estimatedExerciseBatches ?? est.exerciseChapters} 批）`
    : '';
  const lines = [
    `=== 免费预分析与费用预估：${course.title} (${course.id}) ===`,
    `模态：${course.modality} | 运行模式：${est.mode === 'multimodal' ? '多模态 (LLM+VLM)' : '纯文本模式 (无VLM)'}`,
    `PDF 页数：共 ${est.totalPdfPages} 页（文本页 ${est.textPdfPages} / 扫描页 ${est.detectedScanPages} / 公式密集页 ${est.detectedFormulaPages} / 待 VLM 页 ${est.vlmPagesToProcess}）`,
    `总字符量：${est.totalChars.toLocaleString()} 字 | 切分章节：${est.estimatedChapters} 章${exDesc}`,
    `全课预估：输入 ~${est.estimatedInputTokens.toLocaleString()} tok，输出 ~${est.estimatedOutputTokens.toLocaleString()} tok，约 ${est.estimatedCost} ${est.currency}`,
    `试跑预估：第 1 章（${est.trialScope.chapters} 章 / ${est.trialScope.pages} 页 / ${est.trialScope.vlmPages} VLM 页），约 ${est.trialScope.estimatedCost} ${est.currency}`,
    `计价假设：${est.pricingAssumption}`,
  ];
  if (est.warnings.length > 0) {
    lines.push('提示/警告：');
    for (const w of est.warnings) lines.push(`  ! ${w}`);
  }
  return lines.join('\n');
}

export function formatCourseList(courses: Course[]): string {
  if (courses.length === 0) {
    return '当前尚无课程。可运行 `course-notes status --seed-demo` 初始化内置示例课，或运行 `course-notes build` 导入课程。';
  }
  const lines = ['ID                     | 状态      | 模态            | 章/题/卡      | 标题'];
  lines.push(
    '-----------------------+-----------+-----------------+---------------+---------------------',
  );
  for (const c of courses) {
    const counts = `${c.stats.completedChapterCount}/${c.stats.chapterCount}章 ${c.stats.questionCount}题 ${c.stats.ankiCardCount}卡`;
    lines.push(
      `${c.id.padEnd(22)} | ${c.status.padEnd(9)} | ${c.modality.padEnd(15)} | ${counts.padEnd(13)} | ${c.title}${c.isDemo ? ' [示例]' : ''}`,
    );
  }
  return lines.join('\n');
}

export function formatCourseDetail(
  course: Course,
  extras?: {
    chapters?: ChapterSummary[];
    mastery?: MasterySummary;
    missingScanPages?: MissingScanPageInfo[];
  },
): string {
  const lines = [
    `课程：${course.title} (${course.id})${course.isDemo ? ' [内置示例课]' : ''}`,
    `状态：${course.status} | 模态：${course.modality} | 最近任务：${course.latestJobId ?? '无'}`,
    `统计：${course.stats.completedChapterCount}/${course.stats.chapterCount} 章已生成 | 题库 ${course.stats.questionCount} 题 | 闪卡 ${course.stats.ankiCardCount} 卡`,
  ];
  if (extras?.mastery && extras.mastery.total > 0) {
    const m = extras.mastery;
    lines.push(
      `刷题掌握：已掌握 ${m.mastered} | 再看一遍 ${m.review} | 不会(错题) ${m.wrong} | 未标记 ${m.unmarked}（错题与未掌握共 ${m.unmastered}）`,
    );
  }
  lines.push(`来源文件（${course.sources.length}）：`);
  for (const s of course.sources) {
    const isSlide = s.kind === 'pdf' || s.kind === 'pptx';
    const modeTag =
      isSlide && s.contentMode && s.contentMode !== 'auto' ? `, 模式=${s.contentMode}` : '';
    const extra =
      s.kind === 'pptx'
        ? `${s.pageCount ?? 0} 页幻灯片${modeTag}`
        : s.kind === 'pdf'
          ? `${s.pageCount ?? 0} 页${modeTag}`
          : s.hasTimestamps
            ? `${s.paragraphCount ?? 0} 句字幕`
            : `${s.paragraphCount ?? 0} 段落`;
    lines.push(`  - [${s.kind}] ${s.name} (${extra}, ${s.charCount} 字)`);
  }
  if (extras?.chapters?.length) {
    const exChs = extras.chapters.filter((c) => c.kind === 'exercise');
    if (exChs.length) {
      lines.push(
        `习题拆解章（${exChs.length}）：${exChs.map((c) => `${c.id} ${c.title}${c.pageStart ? `(p.${c.pageStart}-${c.pageEnd})` : ''}`).join('；')}`,
      );
    }
  }
  if (extras?.missingScanPages?.length) {
    lines.push(
      `待补录扫描页（${extras.missingScanPages.length}）：${extras.missingScanPages.map((p) => `${p.sourceName}:p${p.page}`).join(', ')}`,
    );
  }
  if (course.scanWarnings.length > 0) {
    lines.push(`扫描/公式页提示（${course.scanWarnings.length}）：`);
    for (const w of course.scanWarnings) {
      lines.push(`  ! ${w.sourceName} ${w.message}`);
    }
  }
  return lines.join('\n');
}

export function formatJobDetail(job: Job, logs: JobLogEntry[]): string {
  const lines = [
    `任务：${job.id} | 课程：${job.courseId} | 模式：${job.mode}${job.useMock ? ' (mock)' : ''}`,
    `状态：${job.status} | 进度：${job.progressPercent}% | 当前阶段：${job.currentStage}`,
    '阶段明细：',
  ];
  for (const st of job.stages) {
    lines.push(
      `  - ${st.stage.padEnd(18)} [${st.status.padEnd(9)}] ${st.completedUnits}/${st.totalUnits}`,
    );
  }
  if (job.failedUnits.length > 0) {
    lines.push(`失败单元（${job.failedUnits.length}）：`);
    for (const f of job.failedUnits) {
      lines.push(`  x [${f.stage}] ${f.unitKey}: ${f.error}`);
    }
  }
  if (logs.length > 0) {
    lines.push('最近日志：');
    for (const l of logs.slice(-10)) {
      lines.push(`  [${l.level.toUpperCase()}] ${l.message}`);
    }
  }
  return lines.join('\n');
}

export function formatIngestBridgeSummary(params: {
  course: Course;
  chapters: Chapter[];
  bridgeTasks: BridgeTaskListResult;
}): string {
  const { course, chapters, bridgeTasks } = params;
  const s = bridgeTasks.summary;
  const lines = [
    `=== 免费离线入库完成：${course.title} (${course.id}) ===`,
    `状态：${course.status} | 模态：${course.modality} | 章节数：${chapters.length} | 默认拆题模式：${bridgeTasks.solveMode}`,
    '章节清单：',
  ];
  for (const ch of chapters) {
    const pageSpan = ch.pageStart && ch.pageEnd ? ` (p.${ch.pageStart}-${ch.pageEnd})` : '';
    lines.push(
      `  - ${ch.id} [${ch.kind ?? 'lecture'}] ${ch.title}${pageSpan} · ${ch.charCount} 字`,
    );
  }
  lines.push(
    `待处理桥接任务汇总：待办 ${s.pending} / 总计 ${s.total}（已完成 ${s.completed}，需看图待办 ${s.requiresVisionPending}）`,
    `  - vlm_page: 待办 ${s.byKind.vlm_page.pending}/${s.byKind.vlm_page.total} | lecture_chapter: 待办 ${s.byKind.lecture_chapter.pending}/${s.byKind.lecture_chapter.total} | exercise_batch: 待办 ${s.byKind.exercise_batch.pending}/${s.byKind.exercise_batch.total} | question_solve: 待办 ${s.byKind.question_solve.pending}/${s.byKind.question_solve.total}`,
    `下一步：运行 \`course-notes bridge list --course ${course.id} --json\` 查看完整任务队列。`,
  );
  return lines.join('\n');
}

export function formatBridgeTaskList(result: BridgeTaskListResult): string {
  const s = result.summary;
  const lines = [
    `=== 桥接任务队列：${result.courseTitle} (${result.courseId}) ===`,
    `课程状态：${result.courseStatus} | 拆题模式：${result.solveMode} | 待办 ${s.pending} / 总计 ${s.total}（已完成 ${s.completed}，需看图待办 ${s.requiresVisionPending}）`,
  ];
  if (result.tasks.length === 0) {
    lines.push('当前筛选范围内无待处理任务。');
    return lines.join('\n');
  }
  for (const t of result.tasks) {
    const visionTag = t.requiresVision ? ' [需看图]' : '';
    const depTag = t.dependsOn.length ? ` (依赖: ${t.dependsOn.join(', ')})` : '';
    lines.push(
      `  - [${t.status.padEnd(9)}] ${t.taskId} | ~${t.estimatedChars} 字${visionTag} | ${t.title}${depTag}`,
    );
  }
  return lines.join('\n');
}

export function formatBridgeExportResult(
  exported: BridgeExportedTask,
  outputPath?: string,
): string {
  const lines = [
    `=== 导出桥接任务：${exported.taskId} ===`,
    `课程：${exported.courseId} | 状态：${exported.status} | 标题：${exported.title}`,
    `快照指纹：${exported.snapshotHash} | 估算字符：${exported.estimatedChars} | 需看图：${exported.requiresVision ? '是' : '否'}${exported.allowedRefs.length ? ` | 允许引用：${exported.allowedRefs.join(', ')}` : ''}`,
  ];
  if (outputPath) {
    lines.push(`已写入文件：${outputPath}`);
  }
  if (exported.budget?.splitPlan && exported.budget.splitPlan.length > 0) {
    lines.push('推荐分片计划（避免超长截断）：');
    for (const sp of exported.budget.splitPlan) {
      lines.push(`  - ${sp.taskId} (${sp.label}, ~${sp.estimatedChars} 字)`);
    }
  }
  if (exported.imagePaths.length > 0) {
    lines.push('渲染页面 PNG：');
    for (const img of exported.imagePaths) {
      lines.push(`  - ${img}`);
    }
  }
  if (exported.warnings.length > 0) {
    lines.push('提示/警告：');
    for (const w of exported.warnings) {
      lines.push(`  ! ${w}`);
    }
  }
  if (!outputPath) {
    lines.push('', '--- 组合提示词（可直接复制或由 Agent 读取） ---', exported.combinedPrompt);
  }
  return lines.join('\n');
}

export function formatBridgeImportResult(result: BridgeImportResult): string {
  const lines = [
    `已导入任务 ${result.taskId}（提供方标识：${result.providerModel}）`,
    `课程状态：${result.courseStatus} | 进度：${result.stats.completedChapterCount}/${result.stats.chapterCount} 章 | 题库 ${result.stats.questionCount} 题 | 闪卡 ${result.stats.ankiCardCount} 卡`,
  ];
  if (result.kind === 'exercise_batch' && result.details.totalBatches !== undefined) {
    lines.push(
      `习题章 ${result.details.chapterId} 批次进度：${result.details.completedBatches}/${result.details.totalBatches}${result.details.assembledChapter ? '（全部批次已集齐，已自动汇总生成本章笔记与题库！）' : ''}`,
    );
  }
  for (const w of result.warnings) {
    lines.push(`  ! ${w}`);
  }
  return lines.join('\n');
}

export function formatBridgeFinalizeResult(result: BridgeFinalizeResult): string {
  const lines = [
    `=== 桥接收尾完成：${result.course.title} (${result.course.id}) ===`,
    `课程状态：${result.course.status} | 进度：${result.stats.completedChapterCount}/${result.stats.chapterCount} 章 | 题库 ${result.stats.questionCount} 题 | 闪卡 ${result.stats.ankiCardCount} 卡`,
    `扫描页二次探测：新增习题页 ${result.reclassification.newlyDetectedExercisePages}，升级习题章 ${result.reclassification.promotedExerciseChapterIds.length}${result.reclassification.protectedChapterIds.length ? `，保护已有笔记章 ${result.reclassification.protectedChapterIds.length}` : ''}`,
  ];
  if (result.backfill.ran) {
    lines.push(
      `答案册离线回填：解析 ${result.backfill.extractedCount} 条，精准回填 ${result.backfill.matchedCount} 题，保留手改 ${result.backfill.preservedUserEditedCount} 题，仍待解答 ${result.backfill.remainingPendingCount} 题`,
    );
  }
  lines.push(`剩余待办任务：${result.remainingTasks.pending} / ${result.remainingTasks.total}`);
  return lines.join('\n');
}
