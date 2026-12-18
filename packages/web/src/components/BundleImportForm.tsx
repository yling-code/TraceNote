'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { IconArchive } from './BrandIcons';

function formatByteSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function BundleImportForm({
  onCancel,
  compact = false,
}: {
  onCancel?: () => void;
  compact?: boolean;
}) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [bundleFile, setBundleFile] = useState<File | null>(null);
  const [titleOverride, setTitleOverride] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pickFile = (file: File | undefined | null) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.zip')) {
      setError(
        '请选择 .tracenote.zip 或 .zip 格式的课程分享包文件（普通 PDF 请使用「新建课程」导入）。',
      );
      return;
    }
    setError(null);
    setBundleFile(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bundleFile || uploading) return;
    setError(null);
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', bundleFile);
      if (titleOverride.trim()) {
        form.append('titleOverride', titleOverride.trim());
      }
      const res = await fetch('/api/courses/import-bundle', {
        method: 'POST',
        body: form,
      });
      const data = (await res.json()) as {
        course?: { id: string; title: string };
        error?: string;
      };
      if (!res.ok || !data.course?.id) {
        throw new Error(data.error || '导入课程分享包失败');
      }
      router.push(`/courses/${encodeURIComponent(data.course.id)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setUploading(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className={compact ? 'stack' : 'surface-sheet stack'}
      style={{ gap: 15 }}
      data-testid="bundle-import-form"
    >
      <div className="field">
        <label htmlFor="bundle-zip-input">课程分享包文件（.tracenote.zip）*</label>
        <div
          role="button"
          tabIndex={0}
          aria-label="拖入或点击选择 .tracenote.zip 课程分享包"
          className={`bundle-dropzone${dragOver ? ' is-dragover' : ''}`}
          onClick={() => {
            if (!uploading) fileInputRef.current?.click();
          }}
          onKeyDown={(e) => {
            if ((e.key === 'Enter' || e.key === ' ') && !uploading) {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          onDragEnter={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!uploading) setDragOver(true);
          }}
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!uploading) setDragOver(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDragOver(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDragOver(false);
            if (uploading) return;
            const dropped = e.dataTransfer?.files?.[0];
            pickFile(dropped);
          }}
          data-testid="bundle-dropzone"
        >
          <IconArchive />
          {bundleFile ? (
            <>
              <span className="tag tag-brand mono num" data-testid="bundle-selected-file">
                {bundleFile.name} · {formatByteSize(bundleFile.size)}
              </span>
              <span className="muted" style={{ fontSize: 12 }}>
                点击或拖入新文件可更换
              </span>
            </>
          ) : (
            <>
              <strong style={{ fontSize: 13.5, color: 'var(--ink)' }}>
                将 .tracenote.zip 拖入此处，或点击选择文件
              </strong>
              <span className="muted" style={{ fontSize: 12 }}>
                免 API Key 秒级还原三层精读笔记、LaTeX 公式、裁剪题图与闪卡
              </span>
            </>
          )}
        </div>
        <input
          ref={fileInputRef}
          id="bundle-zip-input"
          type="file"
          accept=".zip,application/zip,application/x-zip-compressed"
          style={{ display: 'none' }}
          disabled={uploading}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.currentTarget.value = '';
            pickFile(f);
          }}
          data-testid="bundle-file-input"
        />
      </div>

      <div className="field">
        <label htmlFor="bundle-title-override">自定义导入后课程名（可选）</label>
        <input
          id="bundle-title-override"
          className="input"
          placeholder="留空则沿用分享包内的原课程名称"
          value={titleOverride}
          disabled={uploading}
          onChange={(e) => setTitleOverride(e.target.value)}
          data-testid="bundle-title-override-input"
        />
        <span className="field-hint">每次导入自动分配独立课程 ID，不会覆盖本机已有课程。</span>
      </div>

      {error && (
        <div className="notice-strip notice-danger" data-testid="bundle-import-error">
          <span>{error}</span>
        </div>
      )}

      <div className="row-between" style={{ paddingTop: 4 }}>
        <span className="muted">本地安全解压与结构校验，不消耗 API 额度</span>
        <div className="row" style={{ gap: 8 }}>
          {onCancel && (
            <button type="button" className="btn btn-ghost" disabled={uploading} onClick={onCancel}>
              取消
            </button>
          )}
          <button
            type="submit"
            className="btn btn-primary"
            disabled={!bundleFile || uploading}
            data-testid="bundle-import-submit-btn"
          >
            {uploading ? '导入中…' : '导入并打开课程'}
          </button>
        </div>
      </div>
    </form>
  );
}

export function BundleImportModal({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="lightbox-backdrop no-print"
      role="dialog"
      aria-modal="true"
      aria-label="导入整课分享包"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      data-testid="bundle-import-modal"
    >
      <div className="modal-shell" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong style={{ fontSize: 15 }}>导入课程分享包 (.tracenote.zip)</strong>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={onClose}
            aria-label="关闭弹窗"
          >
            关闭
          </button>
        </div>
        <div className="modal-body">
          <BundleImportForm compact onCancel={onClose} />
        </div>
      </div>
    </div>
  );
}
