// 背景地図の差し替えの流れ。画像を選び、確かめて、`applyReplacement` へ渡す。
//
// 差し替えるのは画像だけで、投影と範囲は今のものを使う。画像は、
// 描画と同じ検査（{@link checkBaseMapImageBytes}）を通し、だめなら渡す前に断る。
//
// `applyReplacement` は、画像を一時的に置くだけ（`basemap-staging.ts`）。確定は、設定の［保存］で
// 行う。

import {
  checkBaseMapImageBytes,
  BASE_MAP_IMAGE_REJECTION,
  type BaseMapImageCheck,
  type BaseMapImageRejection,
} from '../map/base-map-image-guard';
import {
  PRESET_BASEMAP_ID,
  type EquirectangularMeta,
} from '../../domain/basemap/index';
import type { BaseMapReference } from '../../domain/persistence/index';
import type { OpenImageResponse } from '../../shell/ipc/contract';

import {
  BASEMAP_ASPECT_CHOICE,
  basemapAspectQuestion,
  type BasemapAspectChoice,
  type BasemapAspectQuestion,
} from './basemap-aspect';
import { BASEMAP_REPLACE_TEXT, BASEMAP_ASPECT_STRINGS } from './strings';

/**
 * 同梱の地図のプロジェクトが、利用者の画像を使い始めるときの参照名。同梱でも空でもない文字列なら、
 * 描画時に利用者の画像が使われる。ZIP 内の保存先と同じ名前にしてある。すでに利用者の画像を
 * 使っているプロジェクトでは、現在の参照を変えない。
 */
export const REPLACED_BASEMAP_SOURCE = 'assets/basemap.img';

/** 差し替えの結果。 */
export const BASEMAP_REPLACE_OUTCOME = {
  /** 画像を受け付けた。 */
  Applied: 'applied',
  /** 選ばずに閉じた。何も変わらない。 */
  Cancelled: 'cancelled',
  /** 大きすぎる・読めない・画像でない。受け付ける前に断った。 */
  Rejected: 'rejected',
  /** 選んでいる間に設定の画面が閉じたので、選んだ画像を使わなかった。 */
  Discarded: 'discarded',
} as const;

/**
 * 縦横比をどう扱ったか。
 *
 * - `adequate`: 元から 2:1 だった
 * - `corrected`: 余白を足して 2:1 にした
 * - `kept`: 利用者が、そのまま使うと選んだ
 * - `unchecked`: 聞く口が渡されていない（単体テストなど）
 */
export type BasemapAspectHandling = 'adequate' | 'corrected' | 'kept' | 'unchecked';

export type BasemapReplaceOutcome =
  | {
      readonly status: typeof BASEMAP_REPLACE_OUTCOME.Applied;
      readonly source: string;
      readonly meta: EquirectangularMeta;
      /** 縦横比の扱い。 */
      readonly aspect: BasemapAspectHandling;
      /** 2:1 でなかったときの比の書き方（「3:2」）。2:1 なら null。 */
      readonly ratioLabel: string | null;
    }
  | {
      readonly status: typeof BASEMAP_REPLACE_OUTCOME.Cancelled;
      /** 縦横比の画面で［キャンセル］を選んだ。画像の選択を閉じただけなら付かない。 */
      readonly atAspect?: true;
    }
  | {
      readonly status: typeof BASEMAP_REPLACE_OUTCOME.Rejected;
      readonly reason: BaseMapImageRejection;
    }
  | { readonly status: typeof BASEMAP_REPLACE_OUTCOME.Discarded };

/** {@link runBasemapReplace} に渡すもの。 */
export interface BasemapReplacePorts {
  /** 画像を選ぶ画面を出す。例外は投げない。 */
  readonly pickImage: () => Promise<OpenImageResponse>;
  /** 今の背景地図の参照。 */
  readonly getBaseMap: () => BaseMapReference;
  /** 画像を渡す。選んでいる間に設定の画面が閉じていたら、受け付けずに false を返す。 */
  readonly applyReplacement: (next: {
    readonly source: string;
    readonly meta: EquirectangularMeta;
    readonly bytes: Uint8Array;
  }) => boolean;
  /** 断ったときの知らせ。 */
  readonly notify?: (message: string) => void;
  /** 画像の検査。省けば、描画と同じ {@link checkBaseMapImageBytes}。 */
  readonly checkBytes?: (bytes: Uint8Array) => BaseMapImageCheck;
  /**
   * 画像として読めるかを試す。{@link checkBytes} は先頭しか見ないので、途中で切れた画像を
   * 見落とす。省けば {@link probeImageDecodable}。
   */
  readonly decodeProbe?: (bytes: Uint8Array, mimeType: string) => Promise<boolean>;
  /** 2:1 でない画像のときに、利用者に聞く。無ければ聞かずにそのまま使う。 */
  readonly confirmAspect?: (question: BasemapAspectQuestion) => Promise<BasemapAspectChoice>;
  /** 余白を足して 2:1 にする。null なら、差し替えをやめる。 */
  readonly correctImage?: (
    bytes: Uint8Array,
    mimeType: string,
    target: { readonly widthPx: number; readonly heightPx: number },
  ) => Promise<Uint8Array | null>;
  /** 補正できなかったときの知らせの文。 */
  readonly correctFailedNotice?: string;
}

/**
 * {@link BasemapReplacePorts.decodeProbe} の既定。`createImageBitmap` で読んでみる。
 * その機能が無い環境（単体テスト）では true を返す。例外は投げない。
 */
export async function probeImageDecodable(
  bytes: Uint8Array,
  mimeType: string,
): Promise<boolean> {
  if (typeof createImageBitmap !== 'function') return true;
  try {
    // 大きなバッファーの一部かもしれないので、写してから渡す。
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    const bitmap = await createImageBitmap(new Blob([copy], { type: mimeType }));
    (bitmap as { close?: () => void }).close?.();
    return true;
  } catch {
    return false;
  }
}

/** 利用者の画像をまだ使っていないか。 */
function isPresetOrEmpty(source: string): boolean {
  return source === '' || source === PRESET_BASEMAP_ID;
}

/**
 * 背景地図を差し替える。画像を選び、先頭の検査・読めるかの検査・縦横比の確認を通ったら、
 * `applyReplacement` へ渡す。投影と範囲は今のものを使い、参照は、利用者の画像がまだ無いときだけ
 * {@link REPLACED_BASEMAP_SOURCE} にする。
 */
export async function runBasemapReplace(
  ports: BasemapReplacePorts,
): Promise<BasemapReplaceOutcome> {
  const picked = await ports.pickImage();
  if (!picked.ok) {
    if (picked.reason === 'cancelled') return { status: BASEMAP_REPLACE_OUTCOME.Cancelled };
    const tooLarge = picked.reason === 'too-large';
    ports.notify?.(tooLarge ? BASEMAP_REPLACE_TEXT.tooLarge : BASEMAP_REPLACE_TEXT.readFailed);
    return {
      status: BASEMAP_REPLACE_OUTCOME.Rejected,
      reason: tooLarge ? BASE_MAP_IMAGE_REJECTION.TooManyBytes : BASE_MAP_IMAGE_REJECTION.Unreadable,
    };
  }
  const { bytes } = picked;

  const check = (ports.checkBytes ?? checkBaseMapImageBytes)(bytes);
  if (!check.ok) {
    // 画像でないものは、渡す前に断る。
    ports.notify?.(BASEMAP_REPLACE_TEXT.rejectNotice);
    return { status: BASEMAP_REPLACE_OUTCOME.Rejected, reason: check.reason };
  }

  // 先頭の検査だけでは、途中で切れた画像を見落とす。実際に読めることを確かめてから渡す。
  const decodable = await (ports.decodeProbe ?? probeImageDecodable)(bytes, check.mimeType);
  if (!decodable) {
    ports.notify?.(BASEMAP_REPLACE_TEXT.rejectNotice);
    return {
      status: BASEMAP_REPLACE_OUTCOME.Rejected,
      reason: BASE_MAP_IMAGE_REJECTION.Undecodable,
    };
  }

  // 2:1 でない画像は、そのまま使うと歪むので、利用者に聞く。
  let adopted = bytes;
  let aspect: BasemapAspectHandling = 'unchecked';
  const question = basemapAspectQuestion(check);
  if (ports.confirmAspect !== undefined) {
    aspect = 'adequate';
    if (question !== null) {
      const choice = await ports.confirmAspect(question);
      if (choice === BASEMAP_ASPECT_CHOICE.Cancel) {
        return { status: BASEMAP_REPLACE_OUTCOME.Cancelled, atAspect: true };
      }
      aspect = 'kept';
      if (choice === BASEMAP_ASPECT_CHOICE.Correct && question.corrected !== null) {
        const fixed = await ports.correctImage?.(bytes, check.mimeType, question.corrected);
        // 補正した結果も同じ検査に通す（寸法・容量の上限を超えていないか）。
        const fixedCheck =
          fixed === undefined || fixed === null
            ? null
            : (ports.checkBytes ?? checkBaseMapImageBytes)(fixed);
        if (fixed === undefined || fixed === null || fixedCheck === null || !fixedCheck.ok) {
          ports.notify?.(ports.correctFailedNotice ?? BASEMAP_REPLACE_TEXT.rejectNotice);
          return {
            status: BASEMAP_REPLACE_OUTCOME.Rejected,
            reason: fixedCheck !== null && !fixedCheck.ok
              ? fixedCheck.reason
              : BASE_MAP_IMAGE_REJECTION.Undecodable,
          };
        }
        adopted = fixed;
        aspect = 'corrected';
      }
    }
  }

  const current = ports.getBaseMap();
  // 投影と範囲は変えない。
  const meta: EquirectangularMeta = current.meta;
  // もう利用者の画像を使っているなら、参照を変えない。
  const source = isPresetOrEmpty(current.source) ? REPLACED_BASEMAP_SOURCE : current.source;

  if (!ports.applyReplacement({ source, meta, bytes: adopted })) {
    return { status: BASEMAP_REPLACE_OUTCOME.Discarded };
  }
  return {
    status: BASEMAP_REPLACE_OUTCOME.Applied,
    source,
    meta,
    aspect,
    ratioLabel: question?.ratioLabel ?? null,
  };
}

/**
 * 差し替えの結果を状態行に出す文。選ばずに閉じたときと、読めなかったとき（別に知らせる）は
 * null。
 */
export function basemapReplaceResultText(
  outcome: BasemapReplaceOutcome,
): { readonly tone: 'success' | 'notice'; readonly text: string } | null {
  switch (outcome.status) {
    case BASEMAP_REPLACE_OUTCOME.Applied:
      if (outcome.aspect === 'corrected') {
        return { tone: 'success', text: BASEMAP_ASPECT_STRINGS.appliedCorrected };
      }
      if (outcome.aspect === 'kept' && outcome.ratioLabel !== null) {
        return { tone: 'success', text: BASEMAP_ASPECT_STRINGS.appliedKept(outcome.ratioLabel) };
      }
      return { tone: 'success', text: BASEMAP_ASPECT_STRINGS.applied };
    case BASEMAP_REPLACE_OUTCOME.Cancelled:
      return outcome.atAspect === true
        ? { tone: 'notice', text: BASEMAP_ASPECT_STRINGS.cancelled }
        : null;
    case BASEMAP_REPLACE_OUTCOME.Discarded:
      return { tone: 'notice', text: BASEMAP_ASPECT_STRINGS.settingsClosed };
    case BASEMAP_REPLACE_OUTCOME.Rejected:
      return null;
  }
}
