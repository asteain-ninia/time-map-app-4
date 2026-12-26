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
// （entry-paths.ts）を使う。ZIP の入出力には fflate の同期関数 `zipSync` と `unzipSync` を使う
// （技術方針: ZIP入出力は fflate）。
//
// マニフェストは UTF-8 の JSON テキストとして格納し、ベースマップ画像はそのまま格納する。
// 添付ファイルの領域は持たない。FR-98 の改定（2026-11-03）により、地物の資料は本アプリの外が
// 正本になった。古いファイルにほかのエントリが含まれていても読み込み時に無視し、
// 次の保存時には書き戻さない。ただし、後述のサイズ上限には算入する。
// `readTmap` は判別可能な結果型を返す。マニフェストは JSON を解析しただけの生の `unknown` のまま
// 返し、ここではあえて検証しない。Zod による検証は、読み込みアダプターが `parseManifest` を通じて
// 行う（R8 / 受け入れ基準5）。このアダプターはバイト列とエントリの相互変換だけを扱い、
// 構造の正当性はここでは保証しない。

import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

import { BASEMAP_ENTRY, MANIFEST_ENTRY } from './entry-paths';
import { SHELL_IO_STRINGS } from './strings';

/** {@link buildTmap} の入力。マニフェストの値とベースマップ画像を持つ。 */
export interface TmapContents {
  /** JSON に変換するマニフェストの値。U14 で直列化済みのものを渡す。 */
  readonly manifest: unknown;
  /** ベースマップ画像のバイト列。 */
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

/**
 * マニフェストとベースマップ画像から `.gimoza` の ZIP バイト配列を組み立てる（FR-103）。
 * マニフェストの JSON エントリを先頭に書き込む。`version` が先頭に来る順序は直列化処理によって
 * 保たれる。純粋関数であり、同じ入力からは同じバイト列を返す。
 * 圧縮はいちばん軽い段にする。保存の時間のほとんどが圧縮で、実データでは既定の段の約 3 分の 1 の時間で済み、
 * ファイルは 5〜7% しか大きくならない（B24）。
 */
export function buildTmap(contents: TmapContents): Uint8Array {
  return zipSync({
    [MANIFEST_ENTRY]: strToU8(JSON.stringify(contents.manifest)),
    [BASEMAP_ENTRY]: contents.baseMapImage,
  }, { level: 1 });
}

/**
 * `.gimoza` のバイト列からマニフェストとベースマップ画像を取り出す（FR-103）。
 * 想定される失敗では例外を投げない。ZIP の破損、必須エントリの欠落、不正なマニフェスト JSON
 * はいずれも `ok: false` を持つ判別可能な結果として返す。
 * これにより、呼び出し側が拒否理由へ対応付けられる（受け入れ基準5）。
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

  let manifest: unknown;
  try {
    manifest = JSON.parse(strFromU8(manifestBytes));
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
  let manifest: unknown;
  try {
    manifest = JSON.parse(strFromU8(manifestBytes));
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
