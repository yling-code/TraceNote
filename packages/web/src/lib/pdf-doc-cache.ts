export type PdfViewport = { width: number; height: number };

export type PdfRenderTask = {
  cancel: () => void;
  promise: Promise<void>;
};

export type PdfPageProxy = {
  getViewport: (p: { scale: number }) => PdfViewport;
  render: (p: { canvasContext: CanvasRenderingContext2D; viewport: PdfViewport }) => PdfRenderTask;
  cleanup?: () => void;
};

export type CachedPdfDocProxy = {
  numPages: number;
  getPage: (n: number) => Promise<PdfPageProxy>;
  destroy: () => Promise<void>;
};

export interface AcquiredPdfDocument {
  promise: Promise<CachedPdfDocProxy>;
  /** Idempotent release handle; decrements refCount and evicts/destroys once idle. */
  release: () => void;
}

interface PdfDocCacheEntry {
  key: string;
  courseId: string;
  promise: Promise<CachedPdfDocProxy>;
  refCount: number;
  evicted: boolean;
  destroyed: boolean;
}

export class PdfDocumentCache {
  private readonly entries = new Map<string, PdfDocCacheEntry>();

  constructor(
    private readonly maxEntries = 8,
    private readonly defaultLoader: (
      courseId: string,
      sourceId: string,
    ) => Promise<CachedPdfDocProxy> = loadBrowserPdfDocument,
  ) {}

  private destroyEntry(entry: PdfDocCacheEntry): void {
    if (entry.destroyed) return;
    entry.destroyed = true;
    void entry.promise.then((doc) => doc.destroy()).catch(() => undefined);
  }

  private evictIdleIfOverLimit(): void {
    if (this.entries.size <= this.maxEntries) return;
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= this.maxEntries) break;
      if (entry.refCount > 0) continue;
      this.entries.delete(key);
      entry.evicted = true;
      this.destroyEntry(entry);
    }
  }

  acquire(
    courseId: string,
    sourceId: string,
    loader?: (courseId: string, sourceId: string) => Promise<CachedPdfDocProxy>,
  ): AcquiredPdfDocument {
    const key = `${courseId}:${sourceId}`;
    let entry = this.entries.get(key);
    if (entry && !entry.evicted && !entry.destroyed) {
      // Refresh LRU order
      this.entries.delete(key);
      this.entries.set(key, entry);
      entry.refCount++;
    } else {
      const loadFn = loader ?? this.defaultLoader;
      const promise = loadFn(courseId, sourceId);
      entry = {
        key,
        courseId,
        promise,
        refCount: 1,
        evicted: false,
        destroyed: false,
      };
      const createdEntry = entry;
      promise.catch(() => {
        if (this.entries.get(key) === createdEntry) {
          this.entries.delete(key);
        }
      });
      this.entries.set(key, createdEntry);
      this.evictIdleIfOverLimit();
    }

    const activeEntry = entry;
    let released = false;
    return {
      promise: activeEntry.promise,
      release: () => {
        if (released) return;
        released = true;
        activeEntry.refCount = Math.max(0, activeEntry.refCount - 1);
        if (activeEntry.refCount === 0) {
          if (activeEntry.evicted) {
            if (this.entries.get(activeEntry.key) === activeEntry) {
              this.entries.delete(activeEntry.key);
            }
            this.destroyEntry(activeEntry);
          } else {
            this.evictIdleIfOverLimit();
          }
        }
      },
    };
  }

  /**
   * Release all cached PDF documents belonging to a course (e.g., on course switch / unmount).
   * Idle entries (`refCount === 0`) are destroyed immediately; active entries are detached from
   * cache and destroyed automatically as soon as their last consumer releases them.
   */
  releaseCourse(courseId: string): void {
    for (const [key, entry] of [...this.entries.entries()]) {
      if (entry.courseId !== courseId) continue;
      this.entries.delete(key);
      entry.evicted = true;
      if (entry.refCount === 0) {
        this.destroyEntry(entry);
      }
    }
  }

  /** Clear all idle entries and mark any active entries for deferred destruction on release. */
  clearAll(): void {
    for (const [key, entry] of [...this.entries.entries()]) {
      this.entries.delete(key);
      entry.evicted = true;
      if (entry.refCount === 0) {
        this.destroyEntry(entry);
      }
    }
  }

  get size(): number {
    return this.entries.size;
  }

  getRefCount(courseId: string, sourceId: string): number {
    return this.entries.get(`${courseId}:${sourceId}`)?.refCount ?? 0;
  }
}

async function loadBrowserPdfDocument(
  courseId: string,
  sourceId: string,
): Promise<CachedPdfDocProxy> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';
  return (await pdfjs.getDocument({
    url: `/api/courses/${encodeURIComponent(courseId)}/files/${encodeURIComponent(sourceId)}`,
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    disableAutoFetch: true,
    disableStream: false,
    rangeChunkSize: 262144,
  }).promise) as unknown as CachedPdfDocProxy;
}

const sharedPdfDocumentCache = new PdfDocumentCache(8, loadBrowserPdfDocument);

export function acquirePdfDocument(courseId: string, sourceId: string): AcquiredPdfDocument {
  return sharedPdfDocumentCache.acquire(courseId, sourceId);
}

export function releaseCoursePdfDocuments(courseId: string): void {
  sharedPdfDocumentCache.releaseCourse(courseId);
}

/** Backward-compatible read-only lookup wrapper (acquires & immediately releases on settle). */
export function getCachedPdfDocument(
  courseId: string,
  sourceId: string,
): Promise<CachedPdfDocProxy> {
  const handle = sharedPdfDocumentCache.acquire(courseId, sourceId);
  void handle.promise.finally(() => handle.release());
  return handle.promise;
}

/**
 * Serializes pdf.js `page.render()` calls on a shared canvas so rapid zoom / page changes
 * always await cancellation of the previous renderTask before starting a new render on the
 * same canvas (prevents pdf.js 4.x "Cannot use the same canvas during multiple render() operations").
 */
export async function cancelAndAwaitRenderTask(taskRef: {
  current: PdfRenderTask | null;
}): Promise<void> {
  const prev = taskRef.current;
  if (!prev) return;
  try {
    prev.cancel();
  } catch {
    /* ignore cancel errors on already-finished tasks */
  }
  await prev.promise.catch(() => undefined);
  if (taskRef.current === prev) {
    taskRef.current = null;
  }
}
