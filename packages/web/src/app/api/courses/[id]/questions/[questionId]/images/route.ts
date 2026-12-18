import { NextResponse } from 'next/server';
import type { QuestionImageTarget } from '@course-notes/core';
import { getService, guardMutationRequest, jsonError } from '@/lib/core-bridge';
import { readRequestBufferWithLimit } from '@/lib/course-upload';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string; questionId: string }> };

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_REQUEST_BYTES = 15 * 1024 * 1024;

function parseTarget(raw: unknown): QuestionImageTarget | null {
  if (raw === undefined || raw === null || raw === '') return 'user';
  if (raw === 'user' || raw === 'stem') return raw;
  return null;
}

export async function POST(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'json-or-multipart' });
  if (blocked) return blocked;
  try {
    const { id, questionId } = await ctx.params;
    const queryTarget = new URL(req.url).searchParams.get('target')?.trim();
    const rawContentType = req.headers.get('content-type') ?? '';
    let bytes: Buffer | null = null;
    let mimeType: string | undefined;
    let filename: string | undefined;
    let rawTarget: unknown = queryTarget || undefined;

    // Stream-read the request body with a strict 15 MiB cap so chunked multi-GB bodies are rejected immediately
    const boundedBody = await readRequestBufferWithLimit(
      req,
      MAX_IMAGE_REQUEST_BYTES,
      '图片上传请求',
    );

    if (rawContentType.toLowerCase().includes('multipart/form-data')) {
      const boundedReq = new Request(req.url, {
        method: 'POST',
        headers: { 'content-type': rawContentType },
        body: new Uint8Array(boundedBody),
      });
      const form = await boundedReq.formData();
      const entry = form.get('image') ?? form.get('file');
      if (!(entry instanceof File) || entry.size <= 0) {
        return NextResponse.json(
          { error: '缺少上传图片文件（字段名 image 或 file）' },
          { status: 400 },
        );
      }
      if (entry.size > MAX_IMAGE_BYTES) {
        return NextResponse.json(
          { error: '图片大小超过 10 MB 上限', code: 'FILE_TOO_LARGE' },
          { status: 413 },
        );
      }
      bytes = Buffer.from(await entry.arrayBuffer());
      mimeType = entry.type || undefined;
      filename = entry.name || undefined;
      const formTarget = form.get('target');
      if (typeof formTarget === 'string' && formTarget.trim()) {
        rawTarget = formTarget.trim();
      }
    } else {
      let b: {
        base64?: string;
        mimeType?: string;
        filename?: string;
        target?: string;
      };
      try {
        b = JSON.parse(boundedBody.toString('utf8')) as typeof b;
      } catch {
        return NextResponse.json({ error: '无效的 JSON 请求体' }, { status: 400 });
      }
      if (!b.base64?.trim()) {
        return NextResponse.json({ error: '缺少图片内容（base64）' }, { status: 400 });
      }
      const cleaned = b.base64.replace(/^data:[^;]+;base64,/i, '').trim();
      bytes = Buffer.from(cleaned, 'base64');
      if (bytes.length > MAX_IMAGE_BYTES) {
        return NextResponse.json(
          { error: '图片大小超过 10 MB 上限', code: 'FILE_TOO_LARGE' },
          { status: 413 },
        );
      }
      mimeType = b.mimeType;
      filename = b.filename;
      if (b.target !== undefined) rawTarget = b.target;
    }

    const target = parseTarget(rawTarget);
    if (!target) {
      return NextResponse.json(
        { error: `无效图片目标类型：${String(rawTarget)}（允许值：user | stem）` },
        { status: 400 },
      );
    }

    const saved = await getService().saveQuestionImage(id, questionId, {
      bytes,
      mimeType,
      filename,
      target,
    });
    return NextResponse.json(
      {
        ...saved,
        url: `/api/courses/${encodeURIComponent(id)}/question-images/${encodeURIComponent(saved.imageId)}`,
      },
      { status: 201 },
    );
  } catch (err) {
    return jsonError(err, 400);
  }
}

export async function DELETE(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'optional-json' });
  if (blocked) return blocked;
  try {
    const { id, questionId } = await ctx.params;
    const sp = new URL(req.url).searchParams;
    let imageId = sp.get('imageId')?.trim() || '';
    let rawTarget: unknown = sp.get('target')?.trim() || undefined;

    if (!imageId || rawTarget === undefined) {
      try {
        const body = (await req.json()) as { imageId?: string; target?: string };
        if (!imageId && typeof body.imageId === 'string') imageId = body.imageId.trim();
        if (rawTarget === undefined && body.target !== undefined) rawTarget = body.target;
      } catch {
        /* optional JSON body */
      }
    }

    if (!imageId) {
      return NextResponse.json({ error: '缺少要删除的图片 imageId' }, { status: 400 });
    }
    const target = parseTarget(rawTarget);
    if (!target) {
      return NextResponse.json(
        { error: `无效图片目标类型：${String(rawTarget)}（允许值：user | stem）` },
        { status: 400 },
      );
    }

    const question = await getService().deleteQuestionImage(id, questionId, imageId, { target });
    return NextResponse.json({ deleted: true, imageId, target, question });
  } catch (err) {
    return jsonError(err, 400);
  }
}
