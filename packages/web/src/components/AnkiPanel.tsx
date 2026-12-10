'use client';

import { useEffect, useState } from 'react';
import type { AnkiCard, Chapter, Citation } from '@course-notes/core/shared';
import { CitationBadgeList } from './CitationBadge';
import { MathText } from './MathText';

const KIND_LABEL: Record<AnkiCard['kind'], string> = {
  formula: '公式',
  concept: '概念',
  pitfall: '易错点',
  question: '习题',
  supplement: '口头补充',
};

export function AnkiPanel({
  courseId,
  chapters,
  onJump,
}: {
  courseId: string;
  chapters: Chapter[];
  onJump: (c: Citation) => void;
}) {
  const [chapterId, setChapterId] = useState('all');
  const [data, setData] = useState<{
    filename: string;
    cardCount: number;
    csv: string;
    cards: AnkiCard[];
  } | null>(null);
  const [flipped, setFlipped] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let dead = false;
    setLoading(true);
    setError(null);
    const qs =
      chapterId === 'all' ? '?preview=1' : `?preview=1&chapterId=${encodeURIComponent(chapterId)}`;
    fetch(`/api/courses/${encodeURIComponent(courseId)}/export${qs}`)
      .then(async (r) => {
        const j = (await r.json()) as {
          filename?: string;
          cardCount?: number;
          csv?: string;
          cards?: AnkiCard[];
          error?: string;
        };
        if (!r.ok) throw new Error(j.error || '无法加载 Anki 预览');
        if (!dead) {
          setData({
            filename: j.filename!,
            cardCount: j.cardCount!,
            csv: j.csv!,
            cards: j.cards ?? [],
          });
          setLoading(false);
        }
      })
      .catch((e) => {
        if (!dead) {
          setError(e instanceof Error ? e.message : String(e));
          setLoading(false);
        }
      });
    return () => {
      dead = true;
    };
  }, [courseId, chapterId]);

  const downloadHref = `/api/courses/${encodeURIComponent(courseId)}/export${chapterId === 'all' ? '' : `?chapterId=${encodeURIComponent(chapterId)}`}`;
  const kindCounts = (data?.cards ?? []).reduce<Record<string, number>>((a, c) => {
    a[c.kind] = (a[c.kind] ?? 0) + 1;
    return a;
  }, {});

  return (
    <div className="stack">
      <div className="panel row-between">
        <div className="row">
          <strong>Anki 2.1.55+ 卡片导出</strong>
          <select
            className="select"
            style={{ width: 'auto' }}
            value={chapterId}
            onChange={(e) => setChapterId(e.target.value)}
          >
            <option value="all">全部章节</option>
            {chapters.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
          {data && <span className="pill pill-green">共 {data.cardCount} 张卡片</span>}
          {Object.entries(kindCounts).map(([k, v]) => (
            <span key={k} className="pill">
              {KIND_LABEL[k as AnkiCard['kind']] ?? k} {v}
            </span>
          ))}
        </div>
        <a
          href={downloadHref}
          download={data?.filename || 'anki.csv'}
          className="btn btn-primary"
          data-testid="anki-download-btn"
        >
          下载 Anki CSV
        </a>
      </div>
      {loading && <div className="panel muted">正在生成 Anki CSV 预览…</div>}
      {error && <div className="banner banner-amber">{error}</div>}
      {data && (
        <>
          <div className="panel stack" style={{ gap: 10 }}>
            <div className="row-between">
              <h3 style={{ fontSize: 16 }}>Anki CSV 原始导出内容预览（{data.filename}）</h3>
              <span className="muted mono" style={{ fontSize: 12 }}>
                RFC 4180 · UTF-8 无 BOM · Basic 3 列
              </span>
            </div>
            <pre className="csv-preview mono" data-testid="anki-csv-preview">
              {data.csv.split('\n').slice(0, 18).join('\n')}
              {data.csv.split('\n').length > 18
                ? `\n…（共 ${data.cardCount} 张卡片，点击右上角「下载 Anki CSV」获取完整文件）`
                : ''}
            </pre>
          </div>
          <div className="grid-2">
            {data.cards.slice(0, 14).map((card) => {
              const back = Boolean(flipped[card.id]);
              return (
                <div key={card.id} className="panel stack" style={{ gap: 9 }}>
                  <div className="row-between">
                    <span className="pill pill-blue">{KIND_LABEL[card.kind]}</span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setFlipped((f) => ({ ...f, [card.id]: !f[card.id] }))}
                    >
                      {back ? '看正面 (Front)' : '翻看背面 (Back)'}
                    </button>
                  </div>
                  <div style={{ minHeight: 52 }}>
                    <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>
                      {back ? '背面答案 (Back)' : '正面提问 (Front)'}
                    </div>
                    <MathText text={back ? card.back : card.front} />
                  </div>
                  <div className="row-between">
                    <div className="row" style={{ gap: 4 }}>
                      {card.tags.slice(0, 4).map((t) => (
                        <span key={t} className="mono muted" style={{ fontSize: 11.5 }}>
                          #{t}
                        </span>
                      ))}
                    </div>
                    <CitationBadgeList citations={card.citations} onJump={onJump} />
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
