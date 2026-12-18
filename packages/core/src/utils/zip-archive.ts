/**
 * Pure-JS + Node `node:zlib` streaming ZIP writer and hardened reader (zero native/third-party deps).
 * - Always sets UTF-8 filename flag (0x0800) so CJK filenames never garble across Windows/macOS/Linux.
 * - Supports STORE (method 0) and DEFLATE (method 8) with full IEEE 802.3 CRC32 verification.
 * - Streams large binary files (200 MB+ PDFs) in O(1) RAM both on write (single-FD single-pass) and extraction.
 * - Supports reading ZIP64 archives (7-Zip / Windows built-in ZIP) and Info-ZIP Unicode Path (0x7075).
 * - Hardened against Zip Slip, symlinks/special files, entry floods, LFH/CD mismatches, and Zip Bombs
 *   (immediately aborts as soon as decompressed bytes exceed `min(maxEntryBytes, declaredSize)`).
 */
import crypto from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { ValidationError } from '../storage/fs-store.js';

const deflateRawAsync = promisify(zlib.deflateRaw);

const SIG_LOCAL_FILE_HEADER = 0x04034b50;
const SIG_CENTRAL_DIRECTORY = 0x02014b50;
const SIG_END_OF_CENTRAL_DIR = 0x06054b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_ZIP64_EOCD_LOCATOR = 0x07064b50;

const FLAG_ENCRYPTED = 0x0001;
const FLAG_DATA_DESCRIPTOR = 0x0008;
const FLAG_UTF8 = 0x0800;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

const EXTRA_ZIP64_ID = 0x0001;
const EXTRA_INFOZIP_UNICODE_PATH_ID = 0x7075;

/** Strict ZIP32 writer ceilings — strictly below ZIP64 sentinels (0xFFFF / 0xFFFFFFFF). */
export const MAX_ZIP32_ENTRIES = 0xfffe; // 65,534
export const MAX_ZIP32_SIZE_OR_OFFSET = 0xfffffffe; // 4,294,967,294 bytes

const STREAM_COMPRESS_THRESHOLD_BYTES = 8 * 1024 * 1024; // 8 MiB
const ALREADY_COMPRESSED_EXTS = new Set([
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.zip',
  '.gz',
  '.br',
  '.xz',
  '.mp4',
  '.mp3',
]);

/** Unified default bundle/ZIP limits shared across export, upload, and import. */
export const DEFAULT_ZIP_MAX_ENTRIES = 20_000;
export const DEFAULT_ZIP_MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
export const DEFAULT_ZIP_MAX_ENTRY_BYTES = 1024 * 1024 * 1024; // 1 GiB
const MAX_CENTRAL_DIR_BYTES = 64 * 1024 * 1024; // 64 MiB

const utf8DecoderStrict = new TextDecoder('utf-8', { fatal: true });

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32Update(crc: number, bytes: Uint8Array): number {
  let c = crc >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return c >>> 0;
}

export function crc32Buffer(bytes: Uint8Array): number {
  return (crc32Update(0xffffffff, bytes) ^ 0xffffffff) >>> 0;
}

/**
 * Encode a Date into PKZIP MS-DOS local wall-clock time/date fields (matching Windows Explorer & 7-Zip).
 */
export function toDosDateTime(date: Date = new Date()): { dosTime: number; dosDate: number } {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

/**
 * Validate and normalize a ZIP entry path against Zip Slip & control-char injection.
 * Rejects `..`, `.`, leading `/` or `\`, drive letters (`C:`), backslashes, NUL bytes, and control chars.
 */
export function validateZipEntryPath(rawName: string): {
  normalized: string;
  isDirectory: boolean;
} {
  if (typeof rawName !== 'string' || rawName.length === 0) {
    throw new ValidationError('ZIP 包含空路径条目，已拦截。');
  }
  if (rawName.length > 512) {
    throw new ValidationError('ZIP 条目路径过长，已拦截。');
  }
  if (/[\x00-\x1f\x7f]/.test(rawName)) {
    throw new ValidationError('ZIP 条目路径包含非法控制字符或空字节，已拦截。');
  }
  if (rawName.includes('\\')) {
    throw new ValidationError(`ZIP 条目路径包含非法反斜杠（疑似路径穿越）：${rawName}`);
  }
  if (rawName.startsWith('/') || /^[a-zA-Z]:/.test(rawName)) {
    throw new ValidationError(`ZIP 条目禁止绝对路径或盘符：${rawName}`);
  }

  const isDirectory = rawName.endsWith('/');
  const trimmed = isDirectory ? rawName.slice(0, -1) : rawName;
  if (!trimmed) {
    throw new ValidationError(`ZIP 条目路径非法：${rawName}`);
  }

  const segments = trimmed.split('/');
  if (segments.length > 24) {
    throw new ValidationError(`ZIP 条目目录层级过深：${rawName}`);
  }
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new ValidationError(`ZIP 条目路径包含非法穿越段（Zip Slip）：${rawName}`);
    }
  }
  return { normalized: segments.join('/'), isDirectory };
}

function assertNotSymlinkOrSpecialFile(
  entryName: string,
  versionMadeBy: number,
  externalAttrs: number,
): void {
  const hostOs = (versionMadeBy >>> 8) & 0xff;
  const unixMode = (externalAttrs >>> 16) & 0xffff;
  const unixType = unixMode & 0o170000;

  // Reject UNIX/macOS symbolic links unconditionally if S_IFLNK bit pattern is present
  if (unixType === 0o120000) {
    throw new ValidationError(`ZIP 包含符号链接条目，已拒绝解压：${entryName}`);
  }
  // On UNIX (3) or macOS/OSX (19), reject special file types (FIFO, char/block device, socket)
  if ((hostOs === 3 || hostOs === 19) && unixType !== 0) {
    if (unixType !== 0o100000 && unixType !== 0o040000) {
      throw new ValidationError(`ZIP 包含非普通文件特殊条目，已拒绝解压：${entryName}`);
    }
  }
  // On DOS (0) / NTFS (10) / VFAT (11), reject NTFS reparse point attribute (0x0400)
  if ((hostOs === 0 || hostOs === 10 || hostOs === 11) && (externalAttrs & 0x0400) !== 0) {
    throw new ValidationError(`ZIP 包含 Windows 重解析点/符号链接条目，已拒绝解压：${entryName}`);
  }
}

function readBigUInt64AsSafeNumber(buf: Buffer, offset: number, label: string): number {
  const v = buf.readBigUInt64LE(offset);
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ValidationError(`ZIP64 数值超出安全范围（${label}）。`);
  }
  return Number(v);
}

function findExtraField(extraBuf: Buffer, targetHeaderId: number): Buffer | null {
  let pos = 0;
  while (pos + 4 <= extraBuf.length) {
    const headerId = extraBuf.readUInt16LE(pos);
    const dataSize = extraBuf.readUInt16LE(pos + 2);
    const dataStart = pos + 4;
    const dataEnd = dataStart + dataSize;
    if (dataEnd > extraBuf.length) break;
    if (headerId === targetHeaderId) {
      return extraBuf.subarray(dataStart, dataEnd);
    }
    pos = dataEnd;
  }
  return null;
}

/**
 * Decode a ZIP entry filename strictly without ever producing U+FFFD replacement characters:
 * - Bit 11 set -> strict UTF-8
 * - Bit 11 unset -> prefer Info-ZIP Unicode Path Extra Field (0x7075, version 1 + matching CRC32),
 *   else pure ASCII, else strict UTF-8; reject undecodable legacy non-ASCII encodings cleanly.
 */
function decodeZipEntryName(
  nameBytes: Buffer,
  extraBuf: Buffer,
  flags: number,
  contextLabel: string,
): string {
  if ((flags & FLAG_UTF8) !== 0) {
    try {
      return utf8DecoderStrict.decode(nameBytes);
    } catch {
      throw new ValidationError(`ZIP 条目文件名 UTF-8 编码损坏（${contextLabel}）。`);
    }
  }

  // Prefer Info-ZIP Unicode Path Extra Field (0x7075) when bit 11 is unset
  const unicodeExtra = findExtraField(extraBuf, EXTRA_INFOZIP_UNICODE_PATH_ID);
  if (unicodeExtra && unicodeExtra.length >= 5) {
    const version = unicodeExtra[0];
    const nameCrc = unicodeExtra.readUInt32LE(1);
    if (version === 1 && nameCrc === crc32Buffer(nameBytes)) {
      try {
        return utf8DecoderStrict.decode(unicodeExtra.subarray(5));
      } catch {
        throw new ValidationError(
          `ZIP Unicode 扩展路径（0x7075）UTF-8 编码损坏（${contextLabel}）。`,
        );
      }
    }
  }

  let isPureAscii = true;
  for (let i = 0; i < nameBytes.length; i++) {
    if (nameBytes[i]! >= 0x80) {
      isPureAscii = false;
      break;
    }
  }
  if (isPureAscii) {
    return nameBytes.toString('ascii');
  }

  // Some legacy packers emit valid UTF-8 bytes without setting bit 11; allow if strictly valid UTF-8,
  // otherwise reject so legacy GBK/CP437 bytes are never silently garbled into U+FFFD or mojibake.
  try {
    return utf8DecoderStrict.decode(nameBytes);
  } catch {
    throw new ValidationError(
      `ZIP 条目文件名未启用 UTF-8 编码且缺少 Unicode 扩展头（0x7075），请使用 UTF-8 重新打包（${contextLabel}）。`,
    );
  }
}

export type ZipWriteEntry =
  | { name: string; data: Buffer | Uint8Array | string; compress?: boolean }
  | { name: string; filePath: string; compress?: boolean };

interface CentralRecordSpec {
  nameBytes: Buffer;
  method: number;
  dosTime: number;
  dosDate: number;
  crc: number;
  compSize: number;
  rawSize: number;
  localOffset: number;
}

async function writeBufferAt(
  fh: fs.FileHandle,
  buf: Uint8Array,
  position: number,
): Promise<number> {
  let offset = 0;
  while (offset < buf.length) {
    const { bytesWritten } = await fh.write(buf, offset, buf.length - offset, position + offset);
    if (bytesWritten <= 0) {
      throw new Error('ZIP 文件写入中断（bytesWritten=0）');
    }
    offset += bytesWritten;
  }
  return position + offset;
}

function buildLocalHeader(spec: Omit<CentralRecordSpec, 'localOffset'>): Buffer {
  const header = Buffer.allocUnsafe(30 + spec.nameBytes.length);
  header.writeUInt32LE(SIG_LOCAL_FILE_HEADER, 0);
  header.writeUInt16LE(20, 4); // Version needed to extract (2.0)
  header.writeUInt16LE(FLAG_UTF8, 6);
  header.writeUInt16LE(spec.method, 8);
  header.writeUInt16LE(spec.dosTime, 10);
  header.writeUInt16LE(spec.dosDate, 12);
  header.writeUInt32LE(spec.crc >>> 0, 14);
  header.writeUInt32LE(spec.compSize >>> 0, 18);
  header.writeUInt32LE(spec.rawSize >>> 0, 22);
  header.writeUInt16LE(spec.nameBytes.length, 26);
  header.writeUInt16LE(0, 28); // Extra length
  spec.nameBytes.copy(header, 30);
  return header;
}

function buildCentralHeader(spec: CentralRecordSpec): Buffer {
  const header = Buffer.allocUnsafe(46 + spec.nameBytes.length);
  header.writeUInt32LE(SIG_CENTRAL_DIRECTORY, 0);
  header.writeUInt16LE((3 << 8) | 20, 4); // Version made by: Unix (3) + ZIP 2.0
  header.writeUInt16LE(20, 6); // Version needed
  header.writeUInt16LE(FLAG_UTF8, 8);
  header.writeUInt16LE(spec.method, 10);
  header.writeUInt16LE(spec.dosTime, 12);
  header.writeUInt16LE(spec.dosDate, 14);
  header.writeUInt32LE(spec.crc >>> 0, 16);
  header.writeUInt32LE(spec.compSize >>> 0, 20);
  header.writeUInt32LE(spec.rawSize >>> 0, 24);
  header.writeUInt16LE(spec.nameBytes.length, 28);
  header.writeUInt16LE(0, 30); // Extra length
  header.writeUInt16LE(0, 32); // Comment length
  header.writeUInt16LE(0, 34); // Disk number start
  header.writeUInt16LE(0, 36); // Internal file attributes
  header.writeUInt32LE((0o100644 << 16) >>> 0, 38); // Regular file permissions rw-r--r--
  header.writeUInt32LE(spec.localOffset >>> 0, 42);
  spec.nameBytes.copy(header, 46);
  return header;
}

function buildEocdRecord(entryCount: number, centralSize: number, centralOffset: number): Buffer {
  const eocd = Buffer.allocUnsafe(22);
  eocd.writeUInt32LE(SIG_END_OF_CENTRAL_DIR, 0);
  eocd.writeUInt16LE(0, 4); // Disk number
  eocd.writeUInt16LE(0, 6); // Disk with central directory
  eocd.writeUInt16LE(entryCount, 8);
  eocd.writeUInt16LE(entryCount, 10);
  eocd.writeUInt32LE(centralSize >>> 0, 12);
  eocd.writeUInt32LE(centralOffset >>> 0, 16);
  eocd.writeUInt16LE(0, 20); // Comment length
  return eocd;
}

/**
 * Stream-write a PKZIP (ZIP32) archive directly to disk (`outputPath`) in low memory.
 * Large or already-compressed files (`.pdf`, `.png`, etc. or > 8 MiB) are written with STORE via a
 * single-FD single-pass stream that backfills the Local File Header with exact CRC32 & size (zero TOCTOU).
 */
export async function writeZipArchiveToFile(
  outputPath: string,
  entries: ZipWriteEntry[],
  opts?: { now?: Date },
): Promise<{ byteSize: number; entryCount: number }> {
  if (entries.length > MAX_ZIP32_ENTRIES) {
    throw new ValidationError(
      `ZIP 条目数超过 ZIP32 上限（${entries.length} / ${MAX_ZIP32_ENTRIES}，写入端不支持 ZIP64）。`,
    );
  }

  const { dosTime, dosDate } = toDosDateTime(opts?.now);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const fh = await fs.open(outputPath, 'w');
  const centralRecords: CentralRecordSpec[] = [];
  const seenNames = new Set<string>();
  let offset = 0;

  const assertZip32Range = (n: number, label: string) => {
    if (!Number.isSafeInteger(n) || n < 0 || n > MAX_ZIP32_SIZE_OR_OFFSET) {
      throw new ValidationError(`ZIP 体积或偏移超出 ZIP32 上限（${label}，写入端不支持 ZIP64）。`);
    }
  };

  try {
    for (const entry of entries) {
      const { normalized, isDirectory } = validateZipEntryPath(entry.name);
      if (isDirectory) {
        throw new ValidationError(`ZIP 写入不支持纯目录条目：${entry.name}`);
      }
      if (seenNames.has(normalized)) {
        throw new ValidationError(`ZIP 存在重复条目路径：${normalized}`);
      }
      seenNames.add(normalized);

      const nameBytes = Buffer.from(normalized, 'utf8');
      if (nameBytes.length > 0xffff) {
        throw new ValidationError(`ZIP 条目文件名过长：${normalized}`);
      }

      if ('filePath' in entry) {
        const srcFh = await fs.open(entry.filePath, 'r');
        try {
          const st = await srcFh.stat();
          if (!st.isFile()) {
            throw new ValidationError(`ZIP 源文件不是普通文件：${entry.filePath}`);
          }
          assertZip32Range(st.size, normalized);
          const ext = path.extname(normalized).toLowerCase();
          const shouldTryDeflate =
            entry.compress !== false &&
            st.size > 0 &&
            st.size <= STREAM_COMPRESS_THRESHOLD_BYTES &&
            !ALREADY_COMPRESSED_EXTS.has(ext);

          if (shouldTryDeflate) {
            const raw = await srcFh.readFile();
            if (raw.length !== st.size) {
              throw new ValidationError(
                `ZIP 源文件在导出期间被并发修改，已中止归档：${normalized}`,
              );
            }
            const crc = crc32Buffer(raw);
            const deflated = await deflateRawAsync(raw);
            const useDeflate = deflated.length < raw.length;
            const method = useDeflate ? METHOD_DEFLATE : METHOD_STORE;
            const payload = useDeflate ? deflated : raw;

            assertZip32Range(offset, normalized);
            const localOffset = offset;
            const localHeader = buildLocalHeader({
              nameBytes,
              method,
              dosTime,
              dosDate,
              crc,
              compSize: payload.length,
              rawSize: raw.length,
            });
            offset = await writeBufferAt(fh, localHeader, offset);
            if (payload.length > 0) offset = await writeBufferAt(fh, payload, offset);
            centralRecords.push({
              nameBytes,
              method,
              dosTime,
              dosDate,
              crc,
              compSize: payload.length,
              rawSize: raw.length,
              localOffset,
            });
          } else {
            // Single-FD, single-pass O(1) RAM streaming STORE copy + header backfill (eliminates TOCTOU)
            assertZip32Range(offset, normalized);
            const localOffset = offset;
            const placeholderHeader = buildLocalHeader({
              nameBytes,
              method: METHOD_STORE,
              dosTime,
              dosDate,
              crc: 0,
              compSize: 0,
              rawSize: 0,
            });
            offset = await writeBufferAt(fh, placeholderHeader, offset);

            let crcAcc = 0xffffffff;
            let actualSize = 0;
            const chunkBuf = Buffer.allocUnsafe(64 * 1024);
            let readPos = 0;
            while (true) {
              const { bytesRead } = await srcFh.read(chunkBuf, 0, chunkBuf.length, readPos);
              if (bytesRead <= 0) break;
              readPos += bytesRead;
              actualSize += bytesRead;
              assertZip32Range(actualSize, normalized);
              const slice = chunkBuf.subarray(0, bytesRead);
              crcAcc = crc32Update(crcAcc, slice);
              offset = await writeBufferAt(fh, slice, offset);
            }

            if (actualSize !== st.size) {
              throw new ValidationError(
                `ZIP 源文件在导出期间被并发修改（期望 ${st.size} 字节，实际读取 ${actualSize} 字节）：${normalized}`,
              );
            }
            const crc = (crcAcc ^ 0xffffffff) >>> 0;
            const finalHeader = buildLocalHeader({
              nameBytes,
              method: METHOD_STORE,
              dosTime,
              dosDate,
              crc,
              compSize: actualSize,
              rawSize: actualSize,
            });
            await writeBufferAt(fh, finalHeader, localOffset);

            centralRecords.push({
              nameBytes,
              method: METHOD_STORE,
              dosTime,
              dosDate,
              crc,
              compSize: actualSize,
              rawSize: actualSize,
              localOffset,
            });
          }
        } finally {
          await srcFh.close().catch(() => undefined);
        }
      } else {
        const raw =
          typeof entry.data === 'string'
            ? Buffer.from(entry.data, 'utf8')
            : Buffer.isBuffer(entry.data)
              ? entry.data
              : Buffer.from(entry.data.buffer, entry.data.byteOffset, entry.data.byteLength);
        assertZip32Range(raw.length, normalized);
        const crc = crc32Buffer(raw);

        let method = METHOD_STORE;
        let payload = raw;
        const ext = path.extname(normalized).toLowerCase();
        const tryDeflate =
          entry.compress !== false && raw.length > 0 && !ALREADY_COMPRESSED_EXTS.has(ext);
        if (tryDeflate) {
          const deflated = await deflateRawAsync(raw);
          if (deflated.length < raw.length) {
            method = METHOD_DEFLATE;
            payload = deflated;
          }
        }

        assertZip32Range(offset, normalized);
        const localOffset = offset;
        const localHeader = buildLocalHeader({
          nameBytes,
          method,
          dosTime,
          dosDate,
          crc,
          compSize: payload.length,
          rawSize: raw.length,
        });
        offset = await writeBufferAt(fh, localHeader, offset);
        if (payload.length > 0) offset = await writeBufferAt(fh, payload, offset);
        centralRecords.push({
          nameBytes,
          method,
          dosTime,
          dosDate,
          crc,
          compSize: payload.length,
          rawSize: raw.length,
          localOffset,
        });
      }
    }

    assertZip32Range(offset, 'centralDirectoryOffset');
    const centralStart = offset;
    let centralSize = 0;
    for (const rec of centralRecords) {
      const ch = buildCentralHeader(rec);
      offset = await writeBufferAt(fh, ch, offset);
      centralSize += ch.length;
    }
    assertZip32Range(centralSize, 'centralDirectorySize');
    const eocd = buildEocdRecord(centralRecords.length, centralSize, centralStart);
    offset = await writeBufferAt(fh, eocd, offset);
    return { byteSize: offset, entryCount: centralRecords.length };
  } catch (err) {
    await fh.close().catch(() => undefined);
    await fs.rm(outputPath, { force: true }).catch(() => undefined);
    throw err;
  } finally {
    await fh.close().catch(() => undefined);
  }
}

export interface ZipReadLimits {
  maxEntries?: number;
  maxTotalUncompressedBytes?: number;
  maxEntryUncompressedBytes?: number;
}

export interface ZipEntryMeta {
  name: string;
  isDirectory: boolean;
  method: number;
  flags: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  versionMadeBy: number;
  externalAttrs: number;
}

export interface ZipArchiveReader {
  readonly filePath: string;
  readonly fileSize: number;
  readonly entries: ReadonlyArray<ZipEntryMeta>;
  getEntry(name: string): ZipEntryMeta | undefined;
  readEntryBuffer(name: string, maxBytes?: number): Promise<Buffer>;
  extractEntryToFile(
    name: string,
    destPath: string,
  ): Promise<{ bytesWritten: number; sha256: string }>;
  close(): Promise<void>;
}

async function readExactRange(fh: fs.FileHandle, offset: number, length: number): Promise<Buffer> {
  if (length === 0) return Buffer.alloc(0);
  const buf = Buffer.allocUnsafe(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await fh.read(buf, filled, length - filled, offset + filled);
    if (bytesRead <= 0) {
      throw new ValidationError('ZIP 文件已截断或损坏（意外 EOF）。');
    }
    filled += bytesRead;
  }
  return buf;
}

function createVerifiedChunkTransform(params: {
  entryName: string;
  expectedCrc: number;
  expectedSize: number;
  maxEntryBytes: number;
  getRemainingTotalBudget: () => number;
  consumeTotalBudget: (n: number) => void;
  hash?: crypto.Hash;
}): Transform {
  let crc = 0xffffffff;
  let totalForEntry = 0;
  // Enforce BOTH declared expectedSize and maxEntryBytes in real time so a header-size lie
  // is rejected on the very first overflowing chunk (never inflating up to 512 MiB!).
  const effectiveMaxEntryBytes = Math.min(params.maxEntryBytes, params.expectedSize);

  return new Transform({
    transform(chunk, _enc, cb) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      if (totalForEntry + buf.length > effectiveMaxEntryBytes) {
        cb(
          new ValidationError(
            totalForEntry + buf.length > params.expectedSize &&
              params.expectedSize <= params.maxEntryBytes
              ? `ZIP 条目实际解压长度超出声明长度（声明 ${params.expectedSize} 字节，疑似 Zip Bomb）：${params.entryName}`
              : `ZIP 条目解压大小超过单文件上限（疑似 Zip Bomb）：${params.entryName}`,
          ),
        );
        return;
      }
      if (buf.length > params.getRemainingTotalBudget()) {
        cb(
          new ValidationError(
            `ZIP 累计解压总大小超过安全上限（疑似 Zip Bomb）：${params.entryName}`,
          ),
        );
        return;
      }
      totalForEntry += buf.length;
      params.consumeTotalBudget(buf.length);
      crc = crc32Update(crc, buf);
      params.hash?.update(buf);
      cb(null, buf);
    },
    flush(cb) {
      const finalCrc = (crc ^ 0xffffffff) >>> 0;
      if (totalForEntry !== params.expectedSize) {
        cb(
          new ValidationError(
            `ZIP 条目解压长度与声明不一致（期望 ${params.expectedSize}，实际 ${totalForEntry}）：${params.entryName}`,
          ),
        );
        return;
      }
      if (finalCrc !== params.expectedCrc >>> 0) {
        cb(
          new ValidationError(
            `ZIP 条目 CRC32 校验失败（文件可能损坏或被篡改）：${params.entryName}`,
          ),
        );
        return;
      }
      cb();
    },
  });
}

/**
 * Open a `.zip` / `.tracenote.zip` file with strict security validation and O(1) RAM inspection.
 * Supports both ZIP32 and ZIP64 archives, Info-ZIP Unicode Path (0x7075), strict Zip Slip & symlink
 * blocking, LFH/CD cross-checking, and real-time Zip Bomb bounds.
 */
export async function openZipArchive(
  zipPath: string,
  limits?: ZipReadLimits,
): Promise<ZipArchiveReader> {
  const maxEntries = limits?.maxEntries ?? DEFAULT_ZIP_MAX_ENTRIES;
  const maxTotalBytes = limits?.maxTotalUncompressedBytes ?? DEFAULT_ZIP_MAX_TOTAL_BYTES;
  const maxEntryBytes = Math.min(
    limits?.maxEntryUncompressedBytes ?? DEFAULT_ZIP_MAX_ENTRY_BYTES,
    maxTotalBytes,
  );

  const st = await fs.stat(zipPath).catch(() => null);
  if (!st || !st.isFile()) {
    throw new ValidationError(`ZIP 文件不存在或不可读：${zipPath}`);
  }
  const fileSize = st.size;
  if (fileSize < 22) {
    throw new ValidationError('无效的 ZIP 归档：文件过小，缺少 PK 头与 EOCD 记录。');
  }

  const fh = await fs.open(zipPath, 'r');
  try {
    const magic = await readExactRange(fh, 0, 4);
    const sig0 = magic.readUInt32LE(0);
    if (sig0 !== SIG_LOCAL_FILE_HEADER && sig0 !== SIG_END_OF_CENTRAL_DIR) {
      throw new ValidationError('无效的 ZIP 归档：文件头魔数校验失败（缺少 PK 签名）。');
    }

    const tailLen = Math.min(fileSize, 65557);
    const tailOffset = fileSize - tailLen;
    const tail = await readExactRange(fh, tailOffset, tailLen);

    let eocdPosInTail = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === SIG_END_OF_CENTRAL_DIR) {
        const commentLen = tail.readUInt16LE(i + 20);
        if (i + 22 + commentLen === tail.length) {
          eocdPosInTail = i;
          break;
        }
      }
    }
    if (eocdPosInTail < 0) {
      throw new ValidationError('无效的 ZIP 归档：缺少中央目录结束记录（EOCD）。');
    }

    const eocdOffset = tailOffset + eocdPosInTail;
    let diskNum = tail.readUInt16LE(eocdPosInTail + 4);
    let cdDiskNum = tail.readUInt16LE(eocdPosInTail + 6);
    let entriesOnDisk = tail.readUInt16LE(eocdPosInTail + 8);
    let totalEntries = tail.readUInt16LE(eocdPosInTail + 10);
    let cdSize = tail.readUInt32LE(eocdPosInTail + 12);
    let cdOffset = tail.readUInt32LE(eocdPosInTail + 16);

    const needsZip64Eocd =
      diskNum === 0xffff ||
      cdDiskNum === 0xffff ||
      entriesOnDisk === 0xffff ||
      totalEntries === 0xffff ||
      cdSize === 0xffffffff ||
      cdOffset === 0xffffffff;

    let cdEndBoundary = eocdOffset;
    if (needsZip64Eocd) {
      if (eocdOffset < 20) {
        throw new ValidationError('无效的 ZIP64 归档：缺少 ZIP64 EOCD Locator。');
      }
      const locator = await readExactRange(fh, eocdOffset - 20, 20);
      if (locator.readUInt32LE(0) !== SIG_ZIP64_EOCD_LOCATOR) {
        throw new ValidationError('无效的 ZIP64 归档：ZIP64 EOCD Locator 签名无效。');
      }
      const z64Disk = locator.readUInt32LE(4);
      const z64EocdOffset = readBigUInt64AsSafeNumber(locator, 8, 'zip64EocdOffset');
      const totalDisks = locator.readUInt32LE(16);
      if (z64Disk !== 0 || totalDisks > 1) {
        throw new ValidationError('不支持分卷 ZIP64 归档。');
      }
      if (z64EocdOffset + 56 > eocdOffset - 20) {
        throw new ValidationError('无效的 ZIP64 归档：ZIP64 EOCD 偏移越界。');
      }
      const z64Eocd = await readExactRange(fh, z64EocdOffset, 56);
      if (z64Eocd.readUInt32LE(0) !== SIG_ZIP64_EOCD) {
        throw new ValidationError('无效的 ZIP64 归档：ZIP64 EOCD 签名无效。');
      }
      diskNum = z64Eocd.readUInt32LE(16);
      cdDiskNum = z64Eocd.readUInt32LE(20);
      entriesOnDisk = readBigUInt64AsSafeNumber(z64Eocd, 24, 'zip64EntriesOnDisk');
      totalEntries = readBigUInt64AsSafeNumber(z64Eocd, 32, 'zip64TotalEntries');
      cdSize = readBigUInt64AsSafeNumber(z64Eocd, 40, 'zip64CentralDirectorySize');
      cdOffset = readBigUInt64AsSafeNumber(z64Eocd, 48, 'zip64CentralDirectoryOffset');
      cdEndBoundary = z64EocdOffset;
    }

    if (diskNum !== 0 || cdDiskNum !== 0 || entriesOnDisk !== totalEntries) {
      throw new ValidationError('不支持分卷 ZIP 归档。');
    }
    if (totalEntries > maxEntries) {
      throw new ValidationError(`ZIP 条目数（${totalEntries}）超过安全上限（${maxEntries}）。`);
    }
    if (cdSize > MAX_CENTRAL_DIR_BYTES) {
      throw new ValidationError('ZIP 中央目录体积超出安全上限。');
    }
    if (cdOffset + cdSize > cdEndBoundary) {
      throw new ValidationError('ZIP 中央目录偏移越界，归档结构已损坏。');
    }

    const cdBuf = await readExactRange(fh, cdOffset, cdSize);
    const entries: ZipEntryMeta[] = [];
    const byName = new Map<string, ZipEntryMeta>();
    let cursor = 0;
    let declaredTotalUncompressed = 0;

    for (let i = 0; i < totalEntries; i++) {
      if (cursor + 46 > cdBuf.length) {
        throw new ValidationError(`ZIP 中央目录在第 ${i} 项处被截断。`);
      }
      if (cdBuf.readUInt32LE(cursor) !== SIG_CENTRAL_DIRECTORY) {
        throw new ValidationError(`ZIP 中央目录签名无效（索引 ${i}）。`);
      }

      const versionMadeBy = cdBuf.readUInt16LE(cursor + 4);
      const flags = cdBuf.readUInt16LE(cursor + 8);
      const method = cdBuf.readUInt16LE(cursor + 10);
      const crc = cdBuf.readUInt32LE(cursor + 16);
      let compressedSize = cdBuf.readUInt32LE(cursor + 20);
      let uncompressedSize = cdBuf.readUInt32LE(cursor + 24);
      const nameLen = cdBuf.readUInt16LE(cursor + 28);
      const extraLen = cdBuf.readUInt16LE(cursor + 30);
      const commentLen = cdBuf.readUInt16LE(cursor + 32);
      const externalAttrs = cdBuf.readUInt32LE(cursor + 38);
      let localHeaderOffset = cdBuf.readUInt32LE(cursor + 42);

      const nextCursor = cursor + 46 + nameLen + extraLen + commentLen;
      if (nextCursor > cdBuf.length) {
        throw new ValidationError(`ZIP 中央目录条目元数据越界（索引 ${i}）。`);
      }

      const nameBytes = cdBuf.subarray(cursor + 46, cursor + 46 + nameLen);
      const extraBuf = cdBuf.subarray(cursor + 46 + nameLen, cursor + 46 + nameLen + extraLen);

      // Parse ZIP64 Extended Information Extra Field (0x0001) if any sentinel is present
      if (
        uncompressedSize === 0xffffffff ||
        compressedSize === 0xffffffff ||
        localHeaderOffset === 0xffffffff
      ) {
        const z64Extra = findExtraField(extraBuf, EXTRA_ZIP64_ID);
        if (!z64Extra) {
          throw new ValidationError(`ZIP64 条目缺少 0x0001 扩展字段（索引 ${i}）。`);
        }
        let zPos = 0;
        if (uncompressedSize === 0xffffffff) {
          if (zPos + 8 > z64Extra.length) {
            throw new ValidationError(`ZIP64 条目 0x0001 未压缩大小字段被截断（索引 ${i}）。`);
          }
          uncompressedSize = readBigUInt64AsSafeNumber(z64Extra, zPos, 'entry.uncompressedSize');
          zPos += 8;
        }
        if (compressedSize === 0xffffffff) {
          if (zPos + 8 > z64Extra.length) {
            throw new ValidationError(`ZIP64 条目 0x0001 压缩大小字段被截断（索引 ${i}）。`);
          }
          compressedSize = readBigUInt64AsSafeNumber(z64Extra, zPos, 'entry.compressedSize');
          zPos += 8;
        }
        if (localHeaderOffset === 0xffffffff) {
          if (zPos + 8 > z64Extra.length) {
            throw new ValidationError(`ZIP64 条目 0x0001 本地头偏移字段被截断（索引 ${i}）。`);
          }
          localHeaderOffset = readBigUInt64AsSafeNumber(z64Extra, zPos, 'entry.localHeaderOffset');
        }
      }

      const rawName = decodeZipEntryName(nameBytes, extraBuf, flags, `索引 ${i}`);
      const { normalized, isDirectory } = validateZipEntryPath(rawName);
      assertNotSymlinkOrSpecialFile(normalized, versionMadeBy, externalAttrs);

      if ((flags & FLAG_ENCRYPTED) !== 0) {
        throw new ValidationError(`不支持加密的 ZIP 条目：${normalized}`);
      }
      if (method !== METHOD_STORE && method !== METHOD_DEFLATE) {
        throw new ValidationError(`不支持的 ZIP 压缩算法（method=${method}）：${normalized}`);
      }
      if (method === METHOD_DEFLATE && compressedSize === 0) {
        throw new ValidationError(`ZIP DEFLATE 条目压缩数据为空（已损坏）：${normalized}`);
      }
      if (method === METHOD_STORE && compressedSize !== uncompressedSize) {
        throw new ValidationError(`ZIP STORE 条目压缩/解压长度不一致（已损坏）：${normalized}`);
      }
      if (localHeaderOffset >= cdOffset && totalEntries > 0) {
        throw new ValidationError(`ZIP 本地头偏移越界：${normalized}`);
      }
      if (uncompressedSize > maxEntryBytes) {
        throw new ValidationError(`ZIP 条目声明解压体积超限（疑似 Zip Bomb）：${normalized}`);
      }
      declaredTotalUncompressed += uncompressedSize;
      if (declaredTotalUncompressed > maxTotalBytes) {
        throw new ValidationError(
          `ZIP 声明总解压体积超过安全上限（疑似 Zip Bomb，上限 ${Math.round(maxTotalBytes / (1024 * 1024))} MB）。`,
        );
      }
      if (byName.has(normalized)) {
        throw new ValidationError(`ZIP 存在重复条目：${normalized}`);
      }

      const meta: ZipEntryMeta = {
        name: normalized,
        isDirectory,
        method,
        flags,
        crc,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
        versionMadeBy,
        externalAttrs,
      };
      entries.push(meta);
      byName.set(normalized, meta);
      cursor = nextCursor;
    }

    let consumedTotalUncompressed = 0;

    const locateEntryData = async (meta: ZipEntryMeta): Promise<{ dataStart: number }> => {
      if (meta.localHeaderOffset + 30 > cdOffset) {
        throw new ValidationError(`ZIP 本地头越界：${meta.name}`);
      }
      const lfh = await readExactRange(fh, meta.localHeaderOffset, 30);
      if (lfh.readUInt32LE(0) !== SIG_LOCAL_FILE_HEADER) {
        throw new ValidationError(`ZIP 本地文件头签名无效：${meta.name}`);
      }
      const lfhFlags = lfh.readUInt16LE(6);
      const lfhMethod = lfh.readUInt16LE(8);
      const lfhCrc = lfh.readUInt32LE(14);
      const lfhCompSize = lfh.readUInt32LE(18);
      const lfhRawSize = lfh.readUInt32LE(22);
      const lfhNameLen = lfh.readUInt16LE(26);
      const lfhExtraLen = lfh.readUInt16LE(28);

      if ((lfhFlags & FLAG_ENCRYPTED) !== 0) {
        throw new ValidationError(`不支持加密的 ZIP 条目：${meta.name}`);
      }
      if (lfhMethod !== meta.method) {
        throw new ValidationError(`ZIP 本地文件头压缩方式与中央目录不一致：${meta.name}`);
      }

      const dataStart = meta.localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
      if (dataStart + meta.compressedSize > cdOffset) {
        throw new ValidationError(`ZIP 条目数据区越界：${meta.name}`);
      }

      // Defense-in-depth: cross-check LFH filename & non-descriptor sizes/CRC against Central Directory
      const lfhVar = await readExactRange(
        fh,
        meta.localHeaderOffset + 30,
        lfhNameLen + lfhExtraLen,
      );
      const lfhNameBytes = lfhVar.subarray(0, lfhNameLen);
      const lfhExtraBuf = lfhVar.subarray(lfhNameLen);
      const lfhRawName = decodeZipEntryName(
        lfhNameBytes,
        lfhExtraBuf,
        lfhFlags,
        `LFH ${meta.name}`,
      );
      const lfhValidated = validateZipEntryPath(lfhRawName);
      if (lfhValidated.normalized !== meta.name || lfhValidated.isDirectory !== meta.isDirectory) {
        throw new ValidationError(`ZIP 本地文件头路径与中央目录不一致：${meta.name}`);
      }
      if ((lfhFlags & FLAG_DATA_DESCRIPTOR) === 0) {
        if (lfhCrc !== meta.crc) {
          throw new ValidationError(`ZIP 本地文件头 CRC32 与中央目录不一致：${meta.name}`);
        }
        if (lfhCompSize !== 0xffffffff && lfhCompSize !== meta.compressedSize) {
          throw new ValidationError(`ZIP 本地文件头压缩大小与中央目录不一致：${meta.name}`);
        }
        if (lfhRawSize !== 0xffffffff && lfhRawSize !== meta.uncompressedSize) {
          throw new ValidationError(`ZIP 本地文件头解压大小与中央目录不一致：${meta.name}`);
        }
      }

      return { dataStart };
    };

    const readEntryBuffer = async (name: string, maxBytes?: number): Promise<Buffer> => {
      const meta = byName.get(name);
      if (!meta) throw new ValidationError(`ZIP 中缺少条目：${name}`);
      if (meta.isDirectory) {
        throw new ValidationError(`不能将目录条目作为文件读取：${meta.name}`);
      }
      const cap = maxBytes !== undefined ? Math.min(maxBytes, maxEntryBytes) : maxEntryBytes;
      if (meta.uncompressedSize > cap) {
        throw new ValidationError(`ZIP 条目 ${name} 超出读取大小上限（${cap} 字节）。`);
      }
      const { dataStart } = await locateEntryData(meta);
      const chunks: Buffer[] = [];
      let received = 0;
      const effectiveCap = Math.min(cap, meta.uncompressedSize);
      const collector = new Writable({
        write(chunk, _enc, cb) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
          received += buf.length;
          if (received > effectiveCap) {
            cb(new ValidationError(`ZIP 条目 ${name} 实际解压大小超出上限。`));
            return;
          }
          chunks.push(buf);
          cb();
        },
      });
      const verifier = createVerifiedChunkTransform({
        entryName: meta.name,
        expectedCrc: meta.crc,
        expectedSize: meta.uncompressedSize,
        maxEntryBytes: cap,
        getRemainingTotalBudget: () => Math.max(0, maxTotalBytes - consumedTotalUncompressed),
        consumeTotalBudget: (n) => {
          consumedTotalUncompressed += n;
        },
      });

      try {
        if (meta.compressedSize === 0) {
          if (meta.method === METHOD_DEFLATE) {
            throw new ValidationError(`ZIP DEFLATE 条目压缩数据为空（已损坏）：${meta.name}`);
          }
          await pipeline(Readable.from([]), verifier, collector);
        } else {
          const rawStream = createReadStream(zipPath, {
            start: dataStart,
            end: dataStart + meta.compressedSize - 1,
            highWaterMark: 64 * 1024,
          });
          if (meta.method === METHOD_DEFLATE) {
            const inflater = zlib.createInflateRaw({ maxOutputLength: effectiveCap + 1 });
            await pipeline(rawStream, inflater, verifier, collector);
          } else {
            await pipeline(rawStream, verifier, collector);
          }
        }
        return Buffer.concat(chunks);
      } catch (err) {
        if (err instanceof ValidationError) throw err;
        throw new ValidationError(
          `ZIP 条目读取失败（${meta.name}）：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    };

    const extractEntryToFile = async (
      name: string,
      destPath: string,
    ): Promise<{ bytesWritten: number; sha256: string }> => {
      const meta = byName.get(name);
      if (!meta) throw new ValidationError(`ZIP 中缺少条目：${name}`);
      if (meta.isDirectory) {
        throw new ValidationError(`不能将目录条目解压为文件：${meta.name}`);
      }
      if (meta.compressedSize === 0 && meta.method === METHOD_DEFLATE) {
        throw new ValidationError(`ZIP DEFLATE 条目压缩数据为空（已损坏）：${meta.name}`);
      }

      // Validate LFH & create parent directory BEFORE opening the destination file stream
      const { dataStart } = await locateEntryData(meta);
      await fs.mkdir(path.dirname(destPath), { recursive: true });

      const effectiveCap = Math.min(maxEntryBytes, meta.uncompressedSize);
      const hash = crypto.createHash('sha256');
      let bytesWritten = 0;
      const verifier = createVerifiedChunkTransform({
        entryName: meta.name,
        expectedCrc: meta.crc,
        expectedSize: meta.uncompressedSize,
        maxEntryBytes,
        getRemainingTotalBudget: () => Math.max(0, maxTotalBytes - consumedTotalUncompressed),
        consumeTotalBudget: (n) => {
          consumedTotalUncompressed += n;
          bytesWritten += n;
        },
        hash,
      });

      const outStream = createWriteStream(destPath);
      try {
        if (meta.compressedSize === 0) {
          await pipeline(Readable.from([]), verifier, outStream);
        } else {
          const rawStream = createReadStream(zipPath, {
            start: dataStart,
            end: dataStart + meta.compressedSize - 1,
            highWaterMark: 64 * 1024,
          });
          if (meta.method === METHOD_DEFLATE) {
            const inflater = zlib.createInflateRaw({ maxOutputLength: effectiveCap + 1 });
            await pipeline(rawStream, inflater, verifier, outStream);
          } else {
            await pipeline(rawStream, verifier, outStream);
          }
        }
        return { bytesWritten, sha256: hash.digest('hex') };
      } catch (err) {
        if (!outStream.destroyed) outStream.destroy();
        await fs
          .rm(destPath, { force: true, maxRetries: 5, retryDelay: 25 })
          .catch(() => undefined);
        if (err instanceof ValidationError) throw err;
        // Convert zlib maxOutputLength / invalid deflate errors into ValidationError (400)
        throw new ValidationError(
          `ZIP 条目解压失败（${meta.name}）：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    };

    return {
      filePath: zipPath,
      fileSize,
      entries,
      getEntry: (name: string) => byName.get(name),
      readEntryBuffer,
      extractEntryToFile,
      close: () => fh.close().catch(() => undefined),
    };
  } catch (err) {
    await fh.close().catch(() => undefined);
    throw err;
  }
}
