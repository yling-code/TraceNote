import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { NextResponse } from 'next/server';
import { ensureBootstrapped, isReadOnlyDemoMode, jsonError } from '@/lib/core-bridge';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string; sourceId: string }> };

export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  try {
    const { id, sourceId } = await ctx.params;
    const svc = await ensureBootstrapped();
    if (isReadOnlyDemoMode()) {
      const course = await svc.getCourse(id);
      if (!course || !course.isDemo) {
        return NextResponse.json({ error: `原文文件不存在：${sourceId}` }, { status: 404 });
      }
    }
    const found = await svc.getSourceFilePath(id, sourceId);
    if (!found) return NextResponse.json({ error: `原文文件不存在：${sourceId}` }, { status: 404 });
    const total = (await fs.stat(found.filePath)).size;
    const ct =
      found.source.kind === 'pdf'
        ? 'application/pdf'
        : found.source.kind === 'pptx'
          ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
          : 'text/plain; charset=utf-8';
    const range = req.headers.get('range');
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!m || (!m[1] && !m[2])) {
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${total}` },
        });
      }
      let start: number;
      let end: number;
      if (!m[1]) {
        const suffixLen = Number(m[2]);
        if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
          return new Response(null, {
            status: 416,
            headers: { 'Content-Range': `bytes */${total}` },
          });
        }
        start = Math.max(0, total - suffixLen);
        end = total - 1;
      } else {
        start = Number(m[1]);
        end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
      }
      if (start > end || start >= total) {
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${total}` },
        });
      }
      return new Response(
        Readable.toWeb(createReadStream(found.filePath, { start, end })) as ReadableStream,
        {
          status: 206,
          headers: {
            'Content-Type': ct,
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Content-Length': String(end - start + 1),
          },
        },
      );
    }
    return new Response(Readable.toWeb(createReadStream(found.filePath)) as ReadableStream, {
      status: 200,
      headers: {
        'Content-Type': ct,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(total),
        'Cache-Control': 'private, max-age=300',
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}
