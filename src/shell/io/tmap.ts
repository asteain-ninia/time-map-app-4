// 命名について: このファイル名およびこの層の識別子にある「Tmap」は、アプリの正式名称である
// 「gimoza」と同じものを指す。`tmap` は開発初期のコードネームであり、保存ファイルの拡張子は
// `.gimoza` に統一済みである。`readTmap`、`buildTmap`、`TmapContents` やこのファイル名などの内部
// 識別子はそのまま残している。`Tmap` と `gimoza` に意味の違いはない。
//
// U15: `.gimoza` ZIP コンテナを読み書きするアダプターである（技術方針 2.12 / FR-103）。
//
// 純粋関数で構成され、Electron に依存しない（受け入れ基準7）。
// `buildTmap` はマニフェストの値とベースマップ画像から ZIP バイト配列を組み立てる。
// `readTmap` は ZIP バイト列を同じ要素に分解する。どちらも単一のエントリパス規約
// （entry-paths.ts）を使う。書き込みは Node の zlib で圧縮して ZIP の形に並べ、読み込みは fflate の
// 同期関数 `unzipSync` を使う（技術方針 2.12）。
//
// マニフェストは UTF-8 の JSON テキストとして格納し、ベースマップ画像はそのまま格納する。
// 添付ファイルの領域は持たない。FR-98 の改定（2026-11-03）により、地物の資料は本アプリの外が
// 正本になった。ほかのエントリが含まれていても読み込み時に無視し、
// 次の保存時には書き戻さない。ただし、後述のサイズ上限には算入する。
// `readTmap` は判別可能な結果型を返す。マニフェストは JSON を解析しただけの生の `unknown` のまま
// 返し、ここではあえて検証しない。Zod による検証は、読み込みアダプターが `parseManifest` を通じて
// 行う（R8 / 受け入れ基準5）。このアダプターはバイト列とエントリの相互変換だけを扱い、
// 構造の正当性はここでは保証しない。

import { promisify } from 'node:util';
import { crc32, deflateRaw, deflateRawSync } from 'node:zlib';

import { strToU8, unzipSync } from 'fflate';

import { BASEMAP_ENTRY, MANIFEST_ENTRY } from './entry-paths';
import { SHELL_IO_STRINGS } from './strings';

/** {@link buildTmap} の入力。マニフェストの値とベースマップ画像を持つ。 */
export interface TmapContents {
  /** JSON に変換するマニフェストの値。U14 で直列化済みのものを渡す。 */
  readonly manifest: unknown;
  /** ベースマップ画像のバイト列。 */
  readonly baseMapImage: Uint8Array;
}

/**
 * マニフェストを JSON の文字列に変換し終えた、書き込む直前の内容（B24）。
 * 変換した文字列で大きさを検査し、同じ文字列をそのまま書く（`validateSaveRequest`）。
 */
export interface SerializedTmap {
  readonly manifestJson: string;
  readonly baseMapImage: Uint8Array;
}

/** {@link readTmap} が `.gimoza` のバイト列から取り出す内容。 */
export interface ExtractedTmap {
  /** 検証前の生のマニフェスト。JSON を解析しただけの値である。 */
  readonly manifest: unknown;
  readonly baseMapImage: Uint8Array;
}

/**
 * サイズの上限値である（Codex 全体レビュー MED「zip・サイズ上限なし — 巨大ファイルで main
 * 停止」）。コンテナの上限は、IPC 層がディスクから読み込む量を制限する。
 * 数 GB のファイルが選ばれても、stat で事前に拒否し、`unzipSync` によってメインプロセスのイベント
 * ループが停止しないようにする。エントリごとの上限は、`unzipSync` が展開する量を制限する。
 * 小さなコンテナが巨大な `originalSize` を申告する ZIP ボム対策として、展開前に fflate のフィルタで
 * 拒否する。どちらの値も通常のプロジェクト（実測 derle 実データは数十 MB 級）より十分に大きいため、
 * 正当なファイルが拒否されることはない。異常なファイルによってメインプロセスが停止するのを
 * 防ぐために設けている。
 */
export const MAX_TMAP_BYTES = 1024 * 1024 * 1024; // 1 GiB。コンテナと stat の上限。
export const MAX_TMAP_ENTRY_BYTES = 512 * 1024 * 1024; // 512 MiB。1 エントリあたりの展開後の上限。
/**
 * 全エントリの展開後サイズの合計に対する上限。個々の上限を満たす多数のエントリの合計でメモリ不足が
 * 起きるのを防ぐ（GPT-5.6 Sol review #2）。
 */
export const MAX_TMAP_TOTAL_BYTES = 1024 * 1024 * 1024; // 1 GiB。展開後の合計の上限。

/** {@link readTmap} の上限を上書きする任意指定のオプション。テストで小さな値を渡すために使う。 */
export interface ReadTmapCaps {
  readonly maxContainerBytes?: number;
  readonly maxEntryBytes?: number;
  readonly maxTotalBytes?: number;
}

/**
 * `.gimoza` の読み込み結果。失敗時は ZIP の破損、必須エントリの欠落、不正な JSON といった理由を
 * 表す。
 */
export type ReadTmapResult =
  | { readonly ok: true; readonly contents: ExtractedTmap }
  | { readonly ok: false; readonly reason: 'corrupt'; readonly message: string }
  /** 上限を超えた。壊れているとは限らない（B596）。 */
  | { readonly ok: false; readonly reason: 'too-large'; readonly message: string }
  | {
      readonly ok: false;
      readonly reason: 'missing-entry';
      readonly entry: string;
      readonly message: string;
    };

/** ZIP に入れる 1 エントリ。名前は ASCII だけである（entry-paths.ts）。 */
interface TmapEntry {
  readonly name: string;
  readonly data: Uint8Array;
}

/**
 * 圧縮は最も軽いレベルにする。既定のレベルでは処理時間が 2〜3 倍になり、ファイルサイズは 1 割ほどしか
 * 小さくならない（B24）。
 */
const DEFLATE_OPTIONS = { level: 1 } as const;

/** マニフェストを先頭に並べる。`version` が先頭に来る順序は直列化処理によって保たれる。 */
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
/** エントリの日付は使わないので、ZIP で表せる最初の日（1980-01-01）に固定する。 */
const DOS_DATE = (1 << 5) | 1;

/**
 * 圧縮済みのエントリを ZIP 形式で並べる。CRC とサイズは、各エントリの前のヘッダーと末尾の一覧の
 * 両方に書き込む。読み込み側は展開前に一覧のサイズで上限を確認する（{@link readTmap}）。展開後の
 * 合計は保存前に 1 GiB 以下と確認しているため（`validateSaveRequest`）、4 GiB を超えるファイル
 * 向けの形式（ZIP64）は使わない。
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
 * マニフェストとベースマップ画像から `.gimoza` の ZIP バイト配列を組み立てる（FR-103）。
 * 純粋関数であり、同じ入力からは同じバイト列を返す。
 * 圧縮が終わるまで呼び出し側を止めるので、アプリの保存では {@link buildTmapAsync} を使う。
 */
export function buildTmap(contents: TmapContents): Uint8Array {
  const { manifest, baseMapImage } = contents;
  const entries = tmapEntries({ manifestJson: JSON.stringify(manifest), baseMapImage });
  return packZip(entries, entries.map(({ data }) => deflateRawSync(data, DEFLATE_OPTIONS)));
}

/** 1 エントリを圧縮する処理。テストで完了の時点を決めるために注入する。 */
export type Deflate = (data: Uint8Array) => Promise<Uint8Array>;

const deflateRawAsync = promisify<Uint8Array, typeof DEFLATE_OPTIONS, Uint8Array>(deflateRaw);

/** zlib の別スレッドで圧縮する。圧縮している間も、呼び出し側のイベントループは止まらない。 */
export const deflateInThreadPool: Deflate = (data) => deflateRawAsync(data, DEFLATE_OPTIONS);

/**
 * {@link buildTmap} と同じバイト列を、変換済みの内容から、圧縮の間イベントループを止めずに組み立てる。
 */
export async function buildTmapAsync(
  contents: SerializedTmap,
  deflate: Deflate,
): Promise<Uint8Array> {
  const entries = tmapEntries(contents);
  return packZip(entries, await Promise.all(entries.map(({ data }) => deflate(data))));
}

/** 一覧と、項目の前（またはデータの直後）にある CRC・圧縮後の長さ・展開後の長さを照合する。 */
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

/** unzipSync が照合しない項目のヘッダーと展開した内容を、使う項目だけ末尾の一覧と照合する。 */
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
 * `.gimoza` のバイト列からマニフェストとベースマップ画像を取り出す（FR-103）。想定される失敗では
 * 例外を投げない。ZIP の破損、必須エントリの欠落、不正なマニフェスト JSON はいずれも `ok: false` を
 * 持つ判別可能な結果として返す。これにより、呼び出し側が拒否理由へ対応付けられる（受け入れ基準5）。
 * マニフェストは生の `unknown` のまま返し、検証は解析の境界で行う。
 */
export function readTmap(bytes: Uint8Array, caps: ReadTmapCaps = {}): ReadTmapResult {
  const maxContainer = caps.maxContainerBytes ?? MAX_TMAP_BYTES;
  const maxEntry = caps.maxEntryBytes ?? MAX_TMAP_ENTRY_BYTES;
  // バイト層でのコンテナサイズ上限検査である。IPC ハンドラはこれより前に stat で拒否するが、
  // この純粋関数のアダプターを呼び出す側すべてに同じ上限を適用する。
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
  // ZIP ボム対策の第 1 段階である。fflate のフィルタは展開前に各エントリが申告する展開後サイズ
  // `originalSize` を確認する。そのため、巨大なエントリや合計サイズが巨大になるエントリの組（Sol
  // review #2）は、正しく申告されていれば展開せずに拒否できる。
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
    // 部品の英語の例外文は画面へ出さない（B495）。
    return { ok: false, reason: 'corrupt', message: SHELL_IO_STRINGS.notReadableContainer };
  }
  if (oversizedEntry !== undefined) return entryTooLarge(oversizedEntry);
  if (declaredTotalExceeded) return totalTooLarge;
  // 第 2 段階である。申告サイズは攻撃者が操作でき、改ざんしたセントラルディレクトリで実際より小さく
  // 申告できる。そのため、実際の展開後の長さを再検証する。
  //
  // 残る制約の許容（Sol 3周目 #1、ここで対策を止める理由）: fflate の `unzipSync` は申告された
  // `originalSize` の大きさのバッファへ各エントリを展開する。
  // そのため、実際より小さく偽装された場合はその小さいサイズで切り詰められ、
  // メモリ使用量は上限内に収まる。後続の実長再検査にも切り詰め後の長さが渡るため、
  // 偽装された ZIP ボムは検出できない。残るのは CPU 負荷だけである。
  // deflate ストリームは最後まで展開されるが、入力は前述の 1 GiB のコンテナ上限に抑えられる。
  // したがって、細工されたファイルを開いた場合でもメインスレッドの停止は 1 回限りかつ有界である。
  // ストリーミングでバイト単位の厳密な CPU 制限を行うには、fflate 内部のチャンクごとの出力サイズ
  // 保証が必要になる。利用者が選んだファイルをローカルで開く単一利用者向けのオフラインツールには、
  // その複雑さは見合わない。2 周目に行ったストリーミングへの書き直しでは、途中までしかない
  // アーカイブの完全性（#2）と先頭に余分なデータを持つ ZIP の許容（#4）が退行した。
  // `unzipSync` はどちらも正しく扱えるため、書き直しは取り消した。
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
    // 部品の英語の例外文は画面へ出さない（B495）。
    return { ok: false, reason: 'corrupt', message: SHELL_IO_STRINGS.unreadableContents };
  }

  return { ok: true, contents: { manifest, baseMapImage } };
}

/**
 * 保存ファイル内の地物数を返す（増分 8D。世代の一覧の「地物数」列で使う）。
 *
 * 世代の一覧は 10 個前後のファイルを一度に読むため、ベースマップ画像などは展開しない。
 * マニフェストの 1 エントリだけを取り出して数える。数える対象は、すべての歴史に含まれる歴史の錨の
 * 写しに現れる地物 ID の種類の数である。同じ地物が 100 個の歴史の錨に現れても 1 件と数える。
 *
 * ファイルが壊れている場合、構造が異なる場合、サイズ上限を超えた場合は `null` を返す。
 * 画面には「—」を表示する。壊れた世代が 1 つ混ざっていてもほかの世代から復元できるよう、
 * その 1 行だけを読めない扱いにして一覧自体は表示する。一覧の目安として数えるだけなので Zod での
 * 検証は行わない。ファイルを開くときには `loadTmapBytes` が通常どおり検証する。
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
 * 検証前の生のマニフェスト JSON から、地物 ID の種類の数を数える。
 * 構造が異なる場合は `null` を返す。schema.ts の構造に従い、
 * `histories[].entries[].anchor.snapshot.features[].id` を辿る。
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
