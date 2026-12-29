// S7: 信頼できないプロジェクトのベースマップ画像バイト列に対するデコード前検査（Codex review #3）。
//
// `.gimoza` の ZIP は外部入力であるため、そのベースマップ項目は解凍爆弾・デコード爆弾になり得る。
// 数 KB の圧縮データでありながら巨大なピクセル領域を宣言し、`createImageBitmap` が展開した瞬間に
// レンダラーのメモリや CPU を枯渇させる可能性がある。シェルの IO 層はあえて変更しない（レンダラー
// 境界の防御で十分であり、検査を二重化せず 1 か所にまとめるため）。
// このモジュールがその防御を担い、レンダラーのホストがデコードの前に次の 4 段階を実行する。
// 1. バイトサイズの上限検査（{@link MAX_BASE_MAP_IMAGE_BYTES}）。
// 2. ヘッダーシグネチャによる許可リスト方式の形式検査。対象は PNG と JPEG のみ（ユーザーが保存する
//    ベースマップ形式）とする。それ以外（SVG を含む）はプリセットに戻すため、
//    スクリプトを含み得る形式がデコーダーに届くことはない。
// 3. 宣言された寸法の軽量ヘッダー解析（PNG の IHDR / JPEG の SOF。フルデコードは行わない）。
// 4. 寸法の上限検査。軸ごとの上限はドメイン自身の境界検証関数（`validateImageDescriptor`、
//    MAX/MIN_IMAGE_DIMENSION_PX。単一真実源）で検査する。
//    これに加えて総ピクセル数の上限（{@link MAX_BASE_MAP_IMAGE_PIXELS}）を設けることで、
//    軸ごとの上限は満たしていても面積が巨大な画像（例: 32768×8192）を拒否する。
//
// 検査で拒否された画像は利用者向けのエラー扱いにはしない。
// ホストは「読み込み不可」として扱い、ドメインの `resolveDisplayedBasemap` が利用者に通知せず
// プリセットを代わりの値として使う（既存規約 読込失敗→プリセット）。
// フレームワーク非依存の純粋なバイト解析であり、DOM を使わずに node 上で単体テストできる。

import { validateImageDescriptor, MAX_BASE_MAP_IMAGE_BYTES, fitsBaseMapPixelLimit } from '../../domain/basemap/index';

/**
 * 許容されるベースマップ画像ファイルサイズの上限（バイト数、64 MB）。この検査とメインプロセス側の
 * 読み込み前上限（ipc-handlers.handleOpenImage）が同じ上限を共有できるよう、ドメイン層から再
 * エクスポートしている（単一の情報源、教訓 5.29）。シェル層がレンダラーや UI 層に依存せずに
 * 参照できるよう、値はドメイン層に置いている。
 */
export { MAX_BASE_MAP_IMAGE_BYTES };

/**
 * 許容されるデコード後の総ピクセル数（幅 × 高さ）の上限。受け入れる最大の全世界 2:1 正距円筒図法
 * マップである 16384×8192 は RGBA で約 512 MB になり、これがレンダラーが無理なく保持できる
 * 上限である。ドメイン層の軸ごとの上限 MAX_IMAGE_DIMENSION_PX（32768）だけでは 32768×16384（RGBA
 * で約 2 GB）を通してしまうため、総ピクセル数の上限によって、軸ごとの上限では防げないデコード爆弾を
 * 防ぐ。
 */
export { MAX_BASE_MAP_IMAGE_PIXELS } from '../../domain/basemap/index';

/** 検査がバイト列を拒否した理由（テスト可能な判定結果。UI 上には表示しない）。 */
export const BASE_MAP_IMAGE_REJECTION = {
  /** ファイルサイズが {@link MAX_BASE_MAP_IMAGE_BYTES} を超えている。 */
  TooManyBytes: 'tooManyBytes',
  /**
   * PNG / JPEG のシグネチャではない。許可リスト方式のため、空データ・SVG・GIF などもこれに
   * 含まれる。
   */
  UnknownFormat: 'unknownFormat',
  /** 許可リストのシグネチャだが、寸法ヘッダーが欠けているか破損している。 */
  MalformedHeader: 'malformedHeader',
  /** 宣言された寸法が範囲外である（ドメインの軸ごとの上限または総ピクセル数の上限を超過）。 */
  BadDimensions: 'badDimensions',
  /**
   * ヘッダーは正常だが、実際には画像としてデコードできない（FR-04 差し替え）。
   * シグネチャと寸法ヘッダーはこの同期検査を通過するものの、実際の `createImageBitmap` による
   * デコードに失敗する、途中切断や破損のある PNG / JPEG が該当する。
   * {@link checkBaseMapImageBytes} 自体はデコードしないためこの値を返さない。
   * FR-04 差し替えフローの非同期デコード確認が返す判定結果であり、破損した画像が中途半端な
   * アセットとして採用・保存される前に拒否するために使う（`file-ops/basemap-replace` を参照）。
   */
  Undecodable: 'undecodable',
  /**
   * メインプロセスがファイルを読めなかった（FR-04 差し替え）。バイト列が無いので、
   * {@link checkBaseMapImageBytes} はこの値を返さない。
   */
  Unreadable: 'unreadable',
} as const;

export type BaseMapImageRejection =
  (typeof BASE_MAP_IMAGE_REJECTION)[keyof typeof BASE_MAP_IMAGE_REJECTION];

/** 許可リストに含まれる MIME タイプ。デコード用の Blob にもこの値を明示的に設定する。 */
export type BaseMapImageMime = 'image/png' | 'image/jpeg';

/** 検査の判定結果。ok の場合は検出した MIME タイプとヘッダーの寸法を持つ。 */
export type BaseMapImageCheck =
  | {
      readonly ok: true;
      readonly mimeType: BaseMapImageMime;
      readonly widthPx: number;
      readonly heightPx: number;
    }
  | { readonly ok: false; readonly reason: BaseMapImageRejection };

/**
 * ビットシフトによるビッグエンディアンの u32 / u16 読み取り。
 * `DataView` を `.buffer` に使う場合と異なり、サブ配列ビューでも安全に動作する。
 */
const readU32 = (b: Uint8Array, i: number): number =>
  ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0;
const readU16 = (b: Uint8Array, i: number): number => (b[i]! << 8) | b[i + 1]!;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function hasPngSignature(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_SIGNATURE.length) return false;
  return PNG_SIGNATURE.every((v, i) => bytes[i] === v);
}

/**
 * PNG の寸法を IHDR チャンク（仕様上常に先頭チャンク）から取得する。取得できなければ null を返す。
 */
function sniffPngDimensions(
  bytes: Uint8Array,
): { widthPx: number; heightPx: number } | null {
  // シグネチャ(8) + チャンク長(4) + 'IHDR'(4) + 幅(4) + 高さ(4) = 24 バイト。
  if (bytes.length < 24) return null;
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
    return null;
  }
  return { widthPx: readU32(bytes, 16), heightPx: readU32(bytes, 20) };
}

/** JPEG の SOI シグネチャ（FF D8 FF ...）。 */
function hasJpegSignature(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

/** フレーム寸法を持つ SOFn マーカー（C0〜CF のうち C4/C8/CC を除くもの）であれば真を返す。 */
function isSofMarker(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

/**
 * 最初の SOF フレームヘッダーから JPEG の寸法を取得する。
 * 各セグメント（単独マーカー以外）が自身の長さを持つため、セグメント列を走査して APPn や量子化
 * テーブルなどをデコードせずに O(#segments) でスキップする。
 * 不正な形式、EOI より前に SOF が無い場合、およびバイト列の終端に達した場合は null を返す。
 */
function sniffJpegDimensions(
  bytes: Uint8Array,
): { widthPx: number; heightPx: number } | null {
  let pos = 2; // SOI の直後。
  while (pos + 1 < bytes.length) {
    if (bytes[pos] !== 0xff) return null;
    let marker = bytes[pos + 1]!;
    // フィラーバイト（マーカーバイトの前に連続する FF）をスキップする。
    while (marker === 0xff && pos + 2 < bytes.length) {
      pos += 1;
      marker = bytes[pos + 1]!;
    }
    pos += 2; // FF とマーカーの直後。
    if (marker === 0xd9) return null; // SOF より前に EOI が現れた。
    // 長さフィールドを持たない単独マーカー（TEM / RSTn / 不正な SOI）。
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (pos + 1 >= bytes.length) return null;
    const segLen = readU16(bytes, pos);
    if (segLen < 2) return null;
    if (isSofMarker(marker)) {
      // SOF セグメントのデータ構成: 長さ(2)、精度(1)、高さ(2)、幅(2) ...
      if (pos + 6 >= bytes.length) return null;
      return { widthPx: readU16(bytes, pos + 5), heightPx: readU16(bytes, pos + 3) };
    }
    pos += segLen;
  }
  return null;
}

/**
 * ヘッダーから解析した寸法に対して、上限検査（ドメインの軸ごとの上限と総ピクセル数の上限）を
 * 適用する。
 */
function checkedDimensions(
  dims: { widthPx: number; heightPx: number },
  mimeType: BaseMapImageMime,
): BaseMapImageCheck {
  // 軸ごとの上限はドメイン自身の境界検証関数（MAX/MIN_IMAGE_DIMENSION_PX。ベースマップ差し替え
  // フローでも使う単一の情報源、教訓 §4）で検査する。ヘッダーから解析した値は常に有限の
  // 整数であるため、失敗し得るのは範囲検査のみである。
  const validated = validateImageDescriptor({
    widthPx: dims.widthPx,
    heightPx: dims.heightPx,
    source: '',
  });
  if (!validated.ok) {
    return { ok: false, reason: BASE_MAP_IMAGE_REJECTION.BadDimensions };
  }
  if (!fitsBaseMapPixelLimit(dims.widthPx, dims.heightPx)) {
    return { ok: false, reason: BASE_MAP_IMAGE_REJECTION.BadDimensions };
  }
  return { ok: true, mimeType, widthPx: dims.widthPx, heightPx: dims.heightPx };
}

/**
 * 検査の入り口。信頼できないベースマップ画像のバイト列をデコード前に検査する（4 段階の詳細は
 * モジュール先頭の注釈を参照）。純粋かつ同期的な関数である。
 * ホストはバイト配列の参照ごとに判定結果をキャッシュし、O(bytes) のヘッダー走査が毎フレームではなく
 * 読み込みごとに 1 回だけ走るようにする。拒否と判定された場合、ホストは通知を出さずにプリセットを
 * 代わりに表示する。
 */
export function checkBaseMapImageBytes(bytes: Uint8Array): BaseMapImageCheck {
  if (bytes.length > MAX_BASE_MAP_IMAGE_BYTES) {
    return { ok: false, reason: BASE_MAP_IMAGE_REJECTION.TooManyBytes };
  }
  if (hasPngSignature(bytes)) {
    const dims = sniffPngDimensions(bytes);
    if (dims === null) return { ok: false, reason: BASE_MAP_IMAGE_REJECTION.MalformedHeader };
    return checkedDimensions(dims, 'image/png');
  }
  if (hasJpegSignature(bytes)) {
    const dims = sniffJpegDimensions(bytes);
    if (dims === null) return { ok: false, reason: BASE_MAP_IMAGE_REJECTION.MalformedHeader };
    return checkedDimensions(dims, 'image/jpeg');
  }
  return { ok: false, reason: BASE_MAP_IMAGE_REJECTION.UnknownFormat };
}
