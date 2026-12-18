import { NextResponse } from 'next/server';
import type { QuestionTutorHistoryItem } from '@course-notes/core/shared';
import { getService, guardMutationRequest, jsonError } from '@/lib/core-bridge';
import { readRequestBufferWithLimit } from '@/lib/course-upload';

export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string; questionId: string }> };

const MAX_ASK_BODY_BYTES = 256 * 1024; // 256 KiB hard streaming cap (protects against chunked giant payloads)
const MAX_RAW_HISTORY_TAIL = 24;

export async function POST(req: Request, ctx: Ctx): Promise<NextResponse> {
  const blocked = guardMutationRequest(req, { contentType: 'json' });
  if (blocked) return blocked;
  try {
    const { id, questionId } = await ctx.params;
    const rawBuf = await readRequestBufferWithLimit(req, MAX_ASK_BODY_BYTES, '单题追问请求体');
    let b: {
      message?: unknown;
      history?: unknown;
      includeImage?: unknown;
      useMock?: unknown;
      mockVlm?: unknown;
    };
    try {
      b = JSON.parse(rawBuf.toString('utf8')) as typeof b;
    } catch {
      return NextResponse.json({ error: '无效的 JSON 请求体' }, { status: 400 });
    }

    if (typeof b.message !== 'string' || !b.message.trim()) {
      return NextResponse.json({ error: '缺少追问内容 message' }, { status: 400 });
    }
    if (b.history !== undefined && !Array.isArray(b.history)) {
      return NextResponse.json({ error: 'history 必须为对话消息数组' }, { status: 400 });
    }

    // Slice tail BEFORE filtering/mapping so oversized arrays cannot cause O(n) work
    const history: QuestionTutorHistoryItem[] | undefined = Array.isArray(b.history)
      ? b.history
          .slice(-MAX_RAW_HISTORY_TAIL)
          .filter(
            (item): item is { role: 'user' | 'assistant'; content: string; signature?: unknown } =>
              Boolean(item) &&
              typeof item === 'object' &&
              ((item as { role?: unknown }).role === 'user' ||
                (item as { role?: unknown }).role === 'assistant') &&
              typeof (item as { content?: unknown }).content === 'string',
          )
          .map((item) => ({
            role: item.role,
            content: item.content,
            ...(typeof item.signature === 'string' ? { signature: item.signature } : {}),
          }))
      : undefined;

    const svc = getService();
    let allowUseMock = false;
    if (b.useMock === true) {
      if (process.env.NODE_ENV !== 'production' || process.env.COURSE_NOTES_ALLOW_MOCK === '1') {
        allowUseMock = true;
      } else {
        // In production builds, only allow mock mode when no real LLM key is configured (keyless demo mode)
        const caps = await svc.checkCapabilities();
        allowUseMock = caps.mode === 'unconfigured';
      }
    }

    const result = await svc.askQuestionTutor(id, questionId, {
      message: b.message,
      history,
      includeImage: b.includeImage === true,
      useMock: allowUseMock,
      mockVlm: allowUseMock && typeof b.mockVlm === 'boolean' ? b.mockVlm : undefined,
      signal: req.signal,
    });
    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err, 400);
  }
}
