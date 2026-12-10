#!/usr/bin/env node
/**
 * 真实 API 端到端验证脚本（需用户填写自己的 API Key，例如 DeepSeek 纯文本模式或 Gemini/Qwen-VL 多模态模式）。
 *
 * 用法示例（Windows PowerShell）：
 *   $env:COURSE_NOTES_LLM_API_KEY="sk-xxx"
 *   $env:COURSE_NOTES_LLM_BASE_URL="https://api.deepseek.com/v1"
 *   $env:COURSE_NOTES_LLM_MODEL="deepseek-chat"
 *   node scripts/e2e-real-api.mjs --pdf ./my-slides.pdf --transcript ./my-lecture.srt --trial
 */
import path from 'node:path';
import { parseArgs } from 'node:util';
import { CourseNotesService, parseAnkiCsv } from '../packages/core/dist/index.js';

const { values } = parseArgs({
  options: {
    pdf: { type: 'string', multiple: true },
    transcript: { type: 'string', multiple: true },
    title: { type: 'string', default: '真实 API 验证课程' },
    trial: { type: 'boolean', default: true },
    full: { type: 'boolean', default: false },
    'data-dir': { type: 'string', default: './data-real-e2e' },
  },
});

if (!process.env.COURSE_NOTES_LLM_API_KEY) {
  console.error('请先设置环境变量 COURSE_NOTES_LLM_API_KEY（可参考 .env.example）。');
  process.exit(2);
}

const pdfs = values.pdf ?? [];
const transcripts = values.transcript ?? [];
if (pdfs.length === 0 && transcripts.length === 0) {
  console.error('请至少通过 --pdf 或 --transcript 传入一份真实课程资料。');
  process.exit(2);
}

const service = new CourseNotesService({ dataDir: path.resolve(values['data-dir']) });
const caps = await service.checkCapabilities();
console.log('运行能力检测：', caps);

const course = await service.createCourse({
  title: values.title,
  files: [
    ...pdfs.map((p) => ({ name: path.basename(p), filePath: path.resolve(p) })),
    ...transcripts.map((p) => ({ name: path.basename(p), filePath: path.resolve(p) })),
  ],
});

const ingested = await service.ingestCourse(course.id);
console.log('免费预分析完成：', {
  chapters: ingested.chapters.length,
  estimate: ingested.estimate,
});

const mode = values.full ? 'full' : 'trial';
console.log(`开始真实 API 构建（mode=${mode}）...`);
const job = await service.startBuildJob(course.id, { mode, awaitCompletion: true });
console.log('任务完成状态：', job.status, '进度：', job.progressPercent + '%');

const overview = await service.getCourseOverview(course.id);
console.log('产物统计：', overview?.course.stats);

const exported = await service.exportAnkiCsv(course.id);
const parsedCsv = parseAnkiCsv(exported.csv);
console.log(`Anki CSV 校验通过：共 ${parsedCsv.rows.length} 张卡片 -> ${exported.outputPath}`);
