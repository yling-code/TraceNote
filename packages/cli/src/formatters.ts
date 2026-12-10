import type {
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
    const modeTag =
      s.kind === 'pdf' && s.contentMode && s.contentMode !== 'auto'
        ? `, 模式=${s.contentMode}`
        : '';
    const extra =
      s.kind === 'pdf'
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
