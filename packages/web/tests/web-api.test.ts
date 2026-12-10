import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_COURSE_ID, parseAnkiCsv } from '@course-notes/core/shared';
import { GET as getHealth } from '@/app/api/health/route';
import { GET as getConfig, PUT as putConfig } from '@/app/api/config/route';
import { GET as listCourses, POST as createCourse } from '@/app/api/courses/route';
import {
  GET as getCourse,
  POST as postCourseAction,
  DELETE as deleteCourse,
} from '@/app/api/courses/[id]/route';
import { GET as getCourseFile } from '@/app/api/courses/[id]/files/[sourceId]/route';
import { GET as getAnkiExport } from '@/app/api/courses/[id]/export/route';
import { GET as getJob, POST as postJob } from '@/app/api/jobs/[jobId]/route';

describe('packages/web thin API routes (delegating strictly to @course-notes/core)', () => {
  let tmpDir = '';
  const prevDir = process.env.COURSE_NOTES_DATA_DIR;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cn-web-test-'));
    process.env.COURSE_NOTES_DATA_DIR = tmpDir;
  });

  afterAll(async () => {
    if (prevDir === undefined) delete process.env.COURSE_NOTES_DATA_DIR;
    else process.env.COURSE_NOTES_DATA_DIR = prevDir;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('bootstraps zero-key demo course via /api/health, serves PDF Range requests, and exports valid Anki CSV', async () => {
    const hRes = await getHealth();
    expect(hRes.status).toBe(200);
    const h = (await hRes.json()) as { ok: boolean; demoCourseId: string };
    expect(h.ok).toBe(true);
    expect(h.demoCourseId).toBe(DEMO_COURSE_ID);

    const list = (await (await listCourses()).json()) as {
      courses: Array<{ id: string; isDemo: boolean }>;
    };
    expect(list.courses.some((c) => c.id === DEMO_COURSE_ID && c.isDemo)).toBe(true);

    const ovRes = await getCourse(new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}`), {
      params: Promise.resolve({ id: DEMO_COURSE_ID }),
    });
    const ov = (await ovRes.json()) as {
      course: { sources: Array<{ id: string; kind: string }> };
      chapters: Array<{ id: string }>;
    };
    expect(ov.chapters.length).toBeGreaterThanOrEqual(3);

    const pdfSrc = ov.course.sources.find((s) => s.kind === 'pdf')!;
    const rangeRes = await getCourseFile(
      new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/files/${pdfSrc.id}`, {
        headers: { range: 'bytes=0-15' },
      }),
      { params: Promise.resolve({ id: DEMO_COURSE_ID, sourceId: pdfSrc.id }) },
    );
    expect(rangeRes.status).toBe(206);
    expect(Buffer.from(await rangeRes.arrayBuffer()).toString('ascii')).toContain('%PDF-');

    // L1: suffix byte range bytes=-16 must return 206, not 416
    const suffixRes = await getCourseFile(
      new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/files/${pdfSrc.id}`, {
        headers: { range: 'bytes=-16' },
      }),
      { params: Promise.resolve({ id: DEMO_COURSE_ID, sourceId: pdfSrc.id }) },
    );
    expect(suffixRes.status).toBe(206);
    expect((await suffixRes.arrayBuffer()).byteLength).toBe(16);

    const expRes = await getAnkiExport(
      new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/export`),
      { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
    );
    expect(expRes.status).toBe(200);
    const parsed = parseAnkiCsv(await expRes.text());
    expect(parsed.rows.length).toBeGreaterThanOrEqual(30);
  });

  it('handles import + estimate + mock trial build + config key masking + delete via API routes', async () => {
    const cRes = await createCourse(
      new Request('http://localhost/api/courses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Web API 集成测试课程',
          pastedText:
            '00:00:10 线性代数特征值满足 Ax = lambda x。\n\n00:02:00 相似对角化要求存在 n 个线性无关特征向量。',
        }),
      }),
    );
    expect(cRes.status).toBe(201);
    const created = (await cRes.json()) as {
      course: { id: string };
      estimate: { estimatedChapters: number };
    };
    expect(created.estimate.estimatedChapters).toBeGreaterThanOrEqual(1);

    const bRes = await postCourseAction(
      new Request(`http://localhost/api/courses/${created.course.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'build', mode: 'trial', maxChapters: 1, useMock: true }),
      }),
      { params: Promise.resolve({ id: created.course.id }) },
    );
    expect(bRes.status).toBe(202);
    const { job } = (await bRes.json()) as { job: { id: string } };

    let status = 'queued';
    for (let i = 0; i < 30 && (status === 'queued' || status === 'running'); i++) {
      await new Promise((r) => setTimeout(r, 100));
      const j = (await (
        await getJob(new Request(`http://localhost/api/jobs/${job.id}`), {
          params: Promise.resolve({ jobId: job.id }),
        })
      ).json()) as { job: { status: string } };
      status = j.job.status;
    }
    expect(status).toBe('completed');

    const putRes = await putConfig(
      new Request('http://localhost/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          llm: {
            preset: 'deepseek',
            baseUrl: 'https://api.deepseek.com/v1',
            apiKey: 'sk-1234567890abcdef',
            model: 'deepseek-chat',
            supportsVision: false,
            jsonMode: 'json_object',
            maxOutputTokens: 6144,
            timeoutMs: 90000,
            concurrency: 2,
            pricing: {
              inputPerMTok: 2,
              outputPerMTok: 8,
              imagePerPage: 0,
              currency: 'CNY',
              charsPerToken: 1.6,
            },
          },
          vlm: null,
        }),
      }),
    );
    expect(putRes.status).toBe(200);
    const cfg = (await (await getConfig()).json()) as { config: { llm: { apiKey: string } } };
    expect(cfg.config.llm.apiKey).toContain('****');

    const delRes = await deleteCourse(
      new Request(`http://localhost/api/courses/${created.course.id}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: created.course.id }) },
    );
    expect(delRes.status).toBe(200);
  });

  it('enforces COURSE_NOTES_READONLY_DEMO=1 (allows demo reads, blocks all write endpoints with 403)', async () => {
    const prevFlag = process.env.COURSE_NOTES_READONLY_DEMO;
    process.env.COURSE_NOTES_READONLY_DEMO = '1';
    try {
      const hRes = await getHealth();
      expect(hRes.status).toBe(200);
      const h = (await hRes.json()) as { ok: boolean; readOnlyDemo: boolean };
      expect(h.ok).toBe(true);
      expect(h.readOnlyDemo).toBe(true);

      const listRes = await listCourses();
      expect(listRes.status).toBe(200);
      const list = (await listRes.json()) as { courses: Array<{ id: string; isDemo: boolean }> };
      expect(list.courses.length).toBeGreaterThanOrEqual(1);
      expect(list.courses.every((c) => c.isDemo)).toBe(true);

      const expRes = await getAnkiExport(
        new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}/export`),
        { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
      );
      expect(expRes.status).toBe(200);

      const blockedCreate = await createCourse(
        new Request('http://localhost/api/courses', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: 'Blocked', pastedText: 'test' }),
        }),
      );
      expect(blockedCreate.status).toBe(403);
      expect(((await blockedCreate.json()) as { code?: string }).code).toBe('READONLY_DEMO');

      const blockedBuild = await postCourseAction(
        new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'build', useMock: true }),
        }),
        { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
      );
      expect(blockedBuild.status).toBe(403);

      const blockedDelete = await deleteCourse(
        new Request(`http://localhost/api/courses/${DEMO_COURSE_ID}`, { method: 'DELETE' }),
        { params: Promise.resolve({ id: DEMO_COURSE_ID }) },
      );
      expect(blockedDelete.status).toBe(403);

      const blockedPut = await putConfig(
        new Request('http://localhost/api/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ vlm: null }),
        }),
      );
      expect(blockedPut.status).toBe(403);

      const blockedJob = await postJob(
        new Request('http://localhost/api/jobs/job_fake', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'cancel' }),
        }),
        { params: Promise.resolve({ jobId: 'job_fake' }) },
      );
      expect(blockedJob.status).toBe(403);
    } finally {
      if (prevFlag === undefined) delete process.env.COURSE_NOTES_READONLY_DEMO;
      else process.env.COURSE_NOTES_READONLY_DEMO = prevFlag;
    }
  });
});
