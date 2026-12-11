import { NextResponse } from 'next/server';
import { getService, guardMutationRequest, jsonError } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string; questionId: string }> };

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_REQUEST_BYTES = 15 * 1024 * 1024;

export async function POST(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'json-or-multipart' });
  if (blocked) return blocked;
  const contentLengthHeader = req.headers.get('content-length')?.trim();
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_REQUEST_BYTES) {
      return NextResponse.json(
        { error: '图片上传请求超过大小上限', code: 'FILE_TOO_LARGE' },
        { status: 413 },
      );
    }
  }
  try {
    const { id, questionId } = await ctx.params;
    let bytes: Buffer | null = null;
    let mimeType: string | undefined;
    let filename: string | undefined;

    if ((req.headers.get('content-type') ?? '').includes('multipart/form-data')) {
      const form = await req.formData();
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
    } else {
      const b = (await req.json()) as {
        base64?: string;
        mimeType?: string;
        filename?: string;
      };
      if (!b.base64?.trim()) {
        return NextResponse.json({ error: '缺少图片内容（base64）' }, { status: 400 });
      }
      const cleaned = b.base64.replace(/^data:[^;]+;base64,/i, '').trim();
      bytes = Buffer.from(cleaned, 'base64');
      mimeType = b.mimeType;
      filename = b.filename;
    }

    const saved = await getService().saveQuestionImage(id, questionId, {
      bytes,
      mimeType,
      filename,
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
