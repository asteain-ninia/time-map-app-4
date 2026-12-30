// `.gimoza`（ZIP）を組み立て、分解する。`tmap` は開発の初めの頃の名前で、`gimoza` と同じもの。
//
// 書くときは Node の zlib で圧縮し、読むときは fflate の `unzipSync` を使う。中のファイルの名前は
// `entry-paths.ts` にある。`readTmap` は中身の JSON を検査せずに返す。検査は `load.ts` が行う。

import { promisify } from 'node:util';
import { crc32, deflateRaw, deflateRawSync } from 'node:zlib';

import { strToU8, unzipSync } from 'fflate';

import { BASEMAP_ENTRY, MANIFEST_ENTRY } from './entry-paths';
import { SHELL_IO_STRINGS } from './strings';

/** {@link buildTmap} の入力。マニフェストの値とベースマップ画像を持つ。 */
export interface TmapContents {
  /** JSON にする中身。もう直列化してあるもの。 */
  readonly manifest: unknown;
  /** ベースマップ画像のバイト列。 */
  readonly baseMapImage: Uint8Array;
}

/** JSON の文字列にし終えた中身。大きさを確かめた文字列（`validateSaveRequest`）を、そのまま書く。 */
export interface SerializedTmap {
  readonly manifestJson: string;
  readonly baseMapImage: Uint8Array;
}

/** {@link readTmap} が取り出したもの。 */
export interface ExtractedTmap {
  /** 検証前の生のマニフェスト。JSON を解析しただけの値である。 */
  readonly manifest: unknown;
  readonly baseMapImage: Uint8Array;
}

/**
 * 大きさの上限。巨大なファイルや、小さく見せて中身が巨大な ZIP を開いたときに、
 * アプリが止まらないようにする。ふつうのプロジェクト（実データで数十 MB）には当たらない。
 */
export const MAX_TMAP_BYTES = 1024 * 1024 * 1024; // 1 GiB。コンテナと stat の上限。
export const MAX_TMAP_ENTRY_BYTES = 512 * 1024 * 1024; // 512 MiB。1 エントリあたりの展開後の上限。
/**
 * 全部のファイルの、展開した後の合計の上限。1 つずつは上限の中でも、合計でメモリが
 * 足りなくなることがある。
 */
export const MAX_TMAP_TOTAL_BYTES = 1024 * 1024 * 1024; // 1 GiB。展開後の合計の上限。

/** 上限を変える（単体テスト用）。 */
export interface ReadTmapCaps {
  readonly maxContainerBytes?: number;
  readonly maxEntryBytes?: number;
  readonly maxTotalBytes?: number;
}

/** {@link readTmap} の結果。 */
export type ReadTmapResult =
  | { readonly ok: true; readonly contents: ExtractedTmap }
  | { readonly ok: false; readonly reason: 'corrupt'; readonly message: string }
  /** 上限を超えた。壊れているとは限らない。 */
  | { readonly ok: false; readonly reason: 'too-large'; readonly message: string }
  | {
      readonly ok: false;
      readonly reason: 'missing-entry';
      readonly entry: string;
      readonly message: string;
    };

/** ZIP に入れるファイル 1 つ。名前は ASCII だけ。 */
interface TmapEntry {
  readonly name: string;
  readonly data: Uint8Array;
}

/** 圧縮はいちばん軽くする。既定では 2〜3 倍の時間がかかり、大きさは 1 割ほどしか減らない。 */
const DEFLATE_OPTIONS = { level: 1 } as const;

/** `manifest.json` を先頭にする。 */
function tmapEntries(contents: SerializedTmap): readonly TmapEntry[] {
  return [
    { name: MANIFEST_ENTRY, data: strToU8(contents.manifestJson) },
    { name: BASEMAP_ENTRY, data: contents.baseMapImage },
  ];
}

const LOCAL_HEADER_BYTES = 30;
const CENTRAL_HEADER_BYTES = 46;
const END_RECORD_BYTES = 22;
/** 展開に必要な ZIP の版（2.0）。deflate を使うファイルの値である。 */
const ZIP_VERSION = 20;
const METHOD_DEFLATE = 8;
/** エントリの日付は使わないので、ZIP で表せる最初の日に固定する。 */
const DOS_DATE = (1 << 5) | 1;

/**
 * 圧縮したファイルを ZIP の形に並べる。CRC と大きさは、各ファイルの前と、末尾の一覧の両方に
 * 書く。読む側は、展開する前に一覧の大きさで上限を確かめる。合計は 1 GiB 以下と確かめてあるので
 * （`validateSaveRequest`）、ZIP64 は使わない。
 */
function packZip(entries: readonly TmapEntry[], deflated: readonly Uint8Array[]): Uint8Array {
  const parts = entries.map(({ name, data }, i) => ({
    name: strToU8(name),
    crc: crc32(data),
    size: data.length,
    body: deflated[i]!,
  }));
  const total = parts.reduce(
    (sum, { name, body }) =>
      sum + LOCAL_HEADER_BYTES + CENTRAL_HEADER_BYTES + name.length * 2 + body.length,
    END_RECORD_BYTES,
  );
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  /** 前のヘッダーと末尾の一覧に共通する 26 バイト（必要な版から付加情報の長さまで）。 */
  const writeCommon = (at: number, part: (typeof parts)[number]): void => {
    view.setUint16(at, ZIP_VERSION, true);
    view.setUint16(at + 4, METHOD_DEFLATE, true);
    view.setUint16(at + 8, DOS_DATE, true);
    view.setUint32(at + 10, part.crc, true);
    view.setUint32(at + 14, part.body.length, true);
    view.setUint32(at + 18, part.size, true);
    view.setUint16(at + 22, part.name.length, true);
  };

  let at = 0;
  const offsets = parts.map((part) => {
    const offset = at;
    view.setUint32(at, 0x04034b50, true);
    writeCommon(at + 4, part);
    out.set(part.name, at + LOCAL_HEADER_BYTES);
    out.set(part.body, at + LOCAL_HEADER_BYTES + part.name.length);
    at += LOCAL_HEADER_BYTES + part.name.length + part.body.length;
    return offset;
  });
  const centralStart = at;
  parts.forEach((part, i) => {
    view.setUint32(at, 0x02014b50, true);
    view.setUint16(at + 4, ZIP_VERSION, true);
    writeCommon(at + 6, part);
    view.setUint32(at + 42, offsets[i]!, true);
    out.set(part.name, at + CENTRAL_HEADER_BYTES);
    at += CENTRAL_HEADER_BYTES + part.name.length;
  });
  view.setUint32(at, 0x06054b50, true);
  view.setUint16(at + 8, parts.length, true);
  view.setUint16(at + 10, parts.length, true);
  view.setUint32(at + 12, at - centralStart, true);
  view.setUint32(at + 16, centralStart, true);
  return out;
}

/**
 * `.gimoza` のバイト列を作る。同じ入力なら同じ結果になる。圧縮が終わるまで止まるので、
 * アプリの保存では {@link buildTmapAsync} を使う。
 */
export function buildTmap(contents: TmapContents): Uint8Array {
  const { manifest, baseMapImage } = contents;
  const entries = tmapEntries({ manifestJson: JSON.stringify(manifest), baseMapImage });
  return packZip(entries, entries.map(({ data }) => deflateRawSync(data, DEFLATE_OPTIONS)));
}

/** 1 エントリを圧縮する処理。テストで完了の時点を決めるために注入する。 */
export type Deflate = (data: Uint8Array) => Promise<Uint8Array>;

const deflateRawAsync = promisify<Uint8Array, typeof DEFLATE_OPTIONS, Uint8Array>(deflateRaw);

/** zlib の別のスレッドで圧縮する。 */
export const deflateInThreadPool: Deflate = (data) => deflateRawAsync(data, DEFLATE_OPTIONS);

/** {@link buildTmap} と同じバイト列を、アプリを止めずに作る。 */
export async function buildTmapAsync(
  contents: SerializedTmap,
  deflate: Deflate,
): Promise<Uint8Array> {
  const entries = tmapEntries(contents);
  return packZip(entries, await Promise.all(entries.map(({ data }) => deflate(data))));
}

/** 末尾の一覧と、ファイルの前（かデータの直後）にある CRC と大きさが合うか。 */
function matchesZipEntry(view: DataView, at: number, directory: number, data: Uint8Array): boolean {
  const local = view.getUint32(at + 42, true);
  const nameStart = local + LOCAL_HEADER_BYTES;
  if (nameStart > directory || view.getUint32(local, true) !== 0x04034b50) return false;
  const flags = view.getUint16(at + 8, true);
  if (view.getUint16(local + 6, true) !== flags ||
      view.getUint16(local + 8, true) !== view.getUint16(at + 10, true)) return false;
  const nameLength = view.getUint16(at + 28, true);
  const bodyStart = nameStart + nameLength + view.getUint16(local + 28, true);
  const compressed = view.getUint32(at + 20, true);
  const bodyEnd = bodyStart + compressed;
  if (bodyEnd > directory || view.getUint16(local + 26, true) !== nameLength) return false;
  for (let i = 0; i < nameLength; i++) {
    if (view.getUint8(nameStart + i) !== view.getUint8(at + CENTRAL_HEADER_BYTES + i)) return false;
  }

  const crc = view.getUint32(at + 16, true);
  if (view.getUint32(at + 24, true) !== data.length || crc32(data) !== crc) return false;
  const matches = (offset: number): boolean =>
    offset + 12 <= directory &&
    view.getUint32(offset, true) === crc &&
    view.getUint32(offset + 4, true) === compressed &&
    view.getUint32(offset + 8, true) === data.length;
  if ((flags & 8) === 0) return matches(local + 14);
  // データの後に書く形式では、3 つの値の前に署名が付くことがある。
  return matches(bodyEnd) || (bodyEnd + 16 <= directory &&
    view.getUint32(bodyEnd, true) === 0x08074b50 && matches(bodyEnd + 4));
}

/** 使うファイルだけ、展開した中身と CRC を末尾の一覧と比べる。`unzipSync` は比べない。 */
function matchesZipDirectory(bytes: Uint8Array, manifest: Uint8Array, image?: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // 末尾のレコードには最大 65535 バイトのコメントが続く。
  const last = bytes.length - END_RECORD_BYTES;
  let end = last;
  while (end >= 0 && last - end <= 0xffff) {
    if (view.getUint32(end, true) === 0x06054b50 && view.getUint16(end + 20, true) === last - end) break;
    end--;
  }
  if (end < 0 || last - end > 0xffff) return false;

  const count = view.getUint16(end + 10, true);
  const directory = view.getUint32(end + 16, true);
  if (directory + view.getUint32(end + 12, true) !== end || view.getUint16(end + 8, true) !== count) return false;
  let at = directory;
  let manifestAt: number | undefined;
  let imageAt: number | undefined;
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  for (let i = 0; i < count; i++) {
    if (at + CENTRAL_HEADER_BYTES > end || view.getUint32(at, true) !== 0x02014b50) return false;
    const nameStart = at + CENTRAL_HEADER_BYTES;
    const nameEnd = nameStart + view.getUint16(at + 28, true);
    const next = nameEnd + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (next > end) return false;
    const name = decoder.decode(bytes.subarray(nameStart, nameEnd));
    if (name === MANIFEST_ENTRY) manifestAt = at;
    if (name === BASEMAP_ENTRY) imageAt = at;
    at = next;
  }
  return manifestAt !== undefined && matchesZipEntry(view, manifestAt, directory, manifest) &&
    (image === undefined || (imageAt !== undefined && matchesZipEntry(view, imageAt, directory, image)));
}

/** 不正な UTF-8 を置換文字に変えると、名前や地物の番号が変わったまま読み込まれる。 */
function decodeManifest(bytes: Uint8Array): unknown {
  const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  return JSON.parse(json);
}

/**
 * `.gimoza` から中身と背景地図の画像を取り出す。壊れた ZIP・足りないファイル・読めない JSON は、
 * 例外にせず `ok: false` で返す。中身の JSON は検査していない。
 */
export function readTmap(bytes: Uint8Array, caps: ReadTmapCaps = {}): ReadTmapResult {
  const maxContainer = caps.maxContainerBytes ?? MAX_TMAP_BYTES;
  const maxEntry = caps.maxEntryBytes ?? MAX_TMAP_ENTRY_BYTES;
  // 読む前にも大きさで断っているが、ここを直接呼ぶときにも同じ上限を当てる。
  if (bytes.length > maxContainer) {
    return {
      ok: false,
      reason: 'too-large',
      message: SHELL_IO_STRINGS.fileTooLarge(Math.floor(maxContainer / (1024 * 1024))),
    };
  }
  const maxTotal = caps.maxTotalBytes ?? MAX_TMAP_TOTAL_BYTES;
  const entryTooLarge = (name: string): ReadTmapResult => ({
    ok: false,
    reason: 'too-large',
    message: SHELL_IO_STRINGS.entryTooLarge(name, Math.floor(maxEntry / (1024 * 1024))),
  });
  const totalTooLarge: ReadTmapResult = {
    ok: false,
    reason: 'too-large',
    message: SHELL_IO_STRINGS.totalTooLarge(Math.floor(maxTotal / (1024 * 1024))),
  };
  let entries: Record<string, Uint8Array>;
  // 1 回目の検査。展開する前に、ZIP に書いてある大きさ（`originalSize`）で断る。
  let oversizedEntry: string | undefined;
  let declaredTotal = 0;
  let declaredTotalExceeded = false;
  try {
    entries = unzipSync(bytes, {
      filter: (file) => {
        if (file.originalSize > maxEntry) {
          oversizedEntry = file.name;
          return false;
        }
        declaredTotal += file.originalSize;
        if (declaredTotal > maxTotal) {
          declaredTotalExceeded = true;
          return false;
        }
        return true;
      },
    });
  } catch {
    // 部品の英語の例外文は画面へ出さない。
    return { ok: false, reason: 'corrupt', message: SHELL_IO_STRINGS.notReadableContainer };
  }
  if (oversizedEntry !== undefined) return entryTooLarge(oversizedEntry);
  if (declaredTotalExceeded) return totalTooLarge;
  // 2 回目の検査。書いてある大きさは偽れるので、展開した長さでも確かめる。
  //
  // `unzipSync` は書いてある大きさまでしか展開しないので、小さく偽った ZIP は途中で切れ、
  // メモリは上限を超えない。切れた中身は、後の {@link matchesZipDirectory} が CRC の違いで断る。
  //
  // 少しずつ展開する作りには変えない。一度試したが、途中で切れた ZIP を通し、先頭に余分な
  // データのある ZIP を断るようになった。
  let actualTotal = 0;
  for (const [entryName, entryBytes] of Object.entries(entries)) {
    if (entryBytes.length > maxEntry) return entryTooLarge(entryName);
    actualTotal += entryBytes.length;
    if (actualTotal > maxTotal) return totalTooLarge;
  }

  const manifestBytes = entries[MANIFEST_ENTRY];
  if (manifestBytes === undefined) {
    return {
      ok: false,
      reason: 'missing-entry',
      entry: MANIFEST_ENTRY,
      message: SHELL_IO_STRINGS.missingEntry(MANIFEST_ENTRY),
    };
  }

  const baseMapImage = entries[BASEMAP_ENTRY];
  if (baseMapImage === undefined) {
    return {
      ok: false,
      reason: 'missing-entry',
      entry: BASEMAP_ENTRY,
      message: SHELL_IO_STRINGS.missingEntry(BASEMAP_ENTRY),
    };
  }

  if (!matchesZipDirectory(bytes, manifestBytes, baseMapImage)) {
    return { ok: false, reason: 'corrupt', message: SHELL_IO_STRINGS.notReadableContainer };
  }

  let manifest: unknown;
  try {
    manifest = decodeManifest(manifestBytes);
  } catch {
    // 部品の英語の例外文は画面へ出さない。
    return { ok: false, reason: 'corrupt', message: SHELL_IO_STRINGS.unreadableContents };
  }

  return { ok: true, contents: { manifest, baseMapImage } };
}

/**
 * 保存ファイルの中の、地物の数を返す。同じ地物がいくつの錨にあっても 1 件と数える。
 *
 * 世代の一覧で何個も続けて読むので、`manifest.json` だけを展開し、検査はしない。壊れているか、
 * 大きすぎれば `null`。その行だけ「—」と出し、一覧は出す。
 */
export function countFeaturesInTmap(bytes: Uint8Array, caps: ReadTmapCaps = {}): number | null {
  const maxContainer = caps.maxContainerBytes ?? MAX_TMAP_BYTES;
  const maxEntry = caps.maxEntryBytes ?? MAX_TMAP_ENTRY_BYTES;
  if (bytes.length > maxContainer) return null;
  let manifestBytes: Uint8Array | undefined;
  try {
    const entries = unzipSync(bytes, {
      filter: (file) => file.name === MANIFEST_ENTRY && file.originalSize <= maxEntry,
    });
    manifestBytes = entries[MANIFEST_ENTRY];
  } catch {
    return null;
  }
  if (manifestBytes === undefined || manifestBytes.length > maxEntry) return null;
  if (!matchesZipDirectory(bytes, manifestBytes)) return null;
  let manifest: unknown;
  try {
    manifest = decodeManifest(manifestBytes);
  } catch {
    return null;
  }
  return countManifestFeatures(manifest);
}

/**
 * 検査していない JSON から、地物の id の種類を数える。形が違えば `null`。
 * `histories[].entries[].anchor.snapshot.features[].id` をたどる。
 */
export function countManifestFeatures(manifest: unknown): number | null {
  if (typeof manifest !== 'object' || manifest === null) return null;
  const histories = (manifest as { histories?: unknown }).histories;
  if (!Array.isArray(histories)) return null;
  const ids = new Set<string>();
  for (const history of histories) {
    const entries = (history as { entries?: unknown } | null)?.entries;
    if (!Array.isArray(entries)) return null;
    for (const entry of entries) {
      const features = (
        entry as { anchor?: { snapshot?: { features?: unknown } } } | null
      )?.anchor?.snapshot?.features;
      if (!Array.isArray(features)) return null;
      for (const feature of features) {
        const id = (feature as { id?: unknown } | null)?.id;
        if (typeof id === 'string') ids.add(id);
      }
    }
  }
  return ids.size;
}
