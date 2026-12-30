// プロジェクトに入っている背景画像を、デコードする前に確かめる。
//
// `.gimoza` は外から来るファイルなので、数 KB でも巨大な寸法を宣言した画像が入りうる。
// デコードするとメモリを使い切る。次の順で確かめる。
// 1. バイト数の上限（{@link MAX_BASE_MAP_IMAGE_BYTES}）
// 2. 形式は PNG と JPEG だけ。スクリプトを含みうる SVG は通さない
// 3. ヘッダーの寸法
// 4. 1 辺の上限（`validateImageDescriptor`）と、総ピクセル数の上限（`MAX_BASE_MAP_IMAGE_PIXELS`）
//
// 通らなかった画像は、同梱の出界図に替わる（`resolveDisplayedBasemap`）。

import { validateImageDescriptor, MAX_BASE_MAP_IMAGE_BYTES, fitsBaseMapPixelLimit } from '../../domain/basemap/index';

/** 検査がバイト列を拒否した理由（テスト可能な判定結果。UI 上には表示しない）。 */
export const BASE_MAP_IMAGE_REJECTION = {
  TooManyBytes: 'tooManyBytes',
  /** PNG でも JPEG でもない（空のデータ・SVG・GIF も）。 */
  UnknownFormat: 'unknownFormat',
  /** 許可リストのシグネチャだが、寸法ヘッダーが欠けているか破損している。 */
  MalformedHeader: 'malformedHeader',
  /** 宣言された寸法が範囲外である（ドメインの軸ごとの上限または総ピクセル数の上限を超過）。 */
  BadDimensions: 'badDimensions',
  /**
   * ヘッダーは正しいがデコードできない（途中で切れた画像など）。
   * {@link checkBaseMapImageBytes} は返さず、差し替えのときのデコードの確認が返す
   * （`file-ops/basemap-replace`）。
   */
  Undecodable: 'undecodable',
  /** ファイルを読めなかった。{@link checkBaseMapImageBytes} は返さない。 */
  Unreadable: 'unreadable',
} as const;

export type BaseMapImageRejection =
  (typeof BASE_MAP_IMAGE_REJECTION)[keyof typeof BASE_MAP_IMAGE_REJECTION];

/** 受け付ける MIME タイプ。デコード用の Blob にもこの値を付ける。 */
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

/** ビッグエンディアンで読む。`DataView` と違い、部分配列でも位置がずれない。 */
const readU32 = (b: Uint8Array, i: number): number =>
  ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0;
const readU16 = (b: Uint8Array, i: number): number => (b[i]! << 8) | b[i + 1]!;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function hasPngSignature(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_SIGNATURE.length) return false;
  return PNG_SIGNATURE.every((v, i) => bytes[i] === v);
}

/** PNG の寸法を IHDR から読む。読めなければ null。 */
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

/** 寸法を持つ SOFn マーカーか（C0〜CF のうち C4・C8・CC を除く）。 */
function isSofMarker(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

/**
 * JPEG の寸法を最初の SOF から読む。それ以外の区間は、書かれた長さだけ飛ばす。読めなければ
 * null。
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

function checkedDimensions(
  dims: { widthPx: number; heightPx: number },
  mimeType: BaseMapImageMime,
): BaseMapImageCheck {
  // 1 辺の上限は、差し替えのときと同じ関数で確かめる。
  const validated = validateImageDescriptor({
    widthPx: dims.widthPx,
    heightPx: dims.heightPx,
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
 * デコードする前に確かめる（段階はファイルの先頭）。同期で走るので、呼び出し側は画像ごとに 1
 * 回だけ呼ぶ。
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
