// 背景地図を差し替えるときの、縦横比の確認と補正。
//
// 地図は横が縦の 2 倍で描くので、2:1 でない画像をそのまま使うと歪む。判定は
// {@link decideBasemapReplacement} が行う。ここは、利用者に聞く文と、余白を足す補正だけを持つ。

import {
  BASEMAP_FALLBACK_REASON,
  BASEMAP_OUTCOME,
  decideBasemapReplacement,
  validateImageDescriptor,
  type CorrectedDimensions,
} from '../../domain/basemap/index';
import { BASEMAP_ASPECT_STRINGS } from './strings';

/** 利用者の答え。 */
export const BASEMAP_ASPECT_CHOICE = {
  /** 余白を足して 2:1 にしてから使う。 */
  Correct: 'correct',
  /** そのまま使う（地図は引き伸ばされる）。 */
  Keep: 'keep',
  /** 差し替えをやめる（地図は変わらない）。 */
  Cancel: 'cancel',
} as const;

export type BasemapAspectChoice = (typeof BASEMAP_ASPECT_CHOICE)[keyof typeof BASEMAP_ASPECT_CHOICE];

/** 画面に出す問い。 */
export interface BasemapAspectQuestion {
  readonly widthPx: number;
  readonly heightPx: number;
  /** 「3:2」のような比の書き方。 */
  readonly ratioLabel: string;
  /** 補正後の寸法と比率が許容範囲に収まるか。 */
  readonly correctable: boolean;
  /** 2:1 に直した寸法が上限を超えるため、補正できない。 */
  readonly correctionTooLarge?: true;
  /** 補正したあとの寸法（補正できるときだけ）。 */
  readonly corrected: CorrectedDimensions | null;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) [x, y] = [y, x % y];
  return x;
}

/** 約分した比の項がこれより大きいと読めないので、小数の比（1.78:1）で書く。 */
const MAX_RATIO_TERM = 32;

/** 縦横比の表記。約分して小さな整数になれば「3:2」、ならなければ「1.78:1」。 */
export function aspectRatioLabel(widthPx: number, heightPx: number): string {
  const d = gcd(widthPx, heightPx);
  const w = widthPx / d;
  const h = heightPx / d;
  if (w <= MAX_RATIO_TERM && h <= MAX_RATIO_TERM) return `${String(w)}:${String(h)}`;
  return `${(widthPx / heightPx).toFixed(2)}:1`;
}

/** 画像について利用者に聞くこと。2:1（許容の範囲）なら null。 */
export function basemapAspectQuestion(dims: {
  readonly widthPx: number;
  readonly heightPx: number;
}): BasemapAspectQuestion | null {
  const decision = decideBasemapReplacement(
    validateImageDescriptor({ widthPx: dims.widthPx, heightPx: dims.heightPx }),
  );
  const ratioLabel = aspectRatioLabel(dims.widthPx, dims.heightPx);
  switch (decision.outcome) {
    case BASEMAP_OUTCOME.Adopted:
      return null;
    case BASEMAP_OUTCOME.CorrectedAndAdopted:
      return { ...dims, ratioLabel, correctable: true, corrected: decision.dimensions };
    case BASEMAP_OUTCOME.FallbackToPreset:
      // 読めない画像は、ここへ来る前に断っている。寸法が正しくなければ、聞かない。
      if (decision.reason === BASEMAP_FALLBACK_REASON.CorrectionTooLarge) {
        return { ...dims, ratioLabel, correctable: false, correctionTooLarge: true, corrected: null };
      }
      if (decision.reason !== BASEMAP_FALLBACK_REASON.Uncorrectable) return null;
      return { ...dims, ratioLabel, correctable: false, corrected: null };
  }
}

/** 余白が増える向きに画像が縮んで見える。 */
export function correctShiftAxis(question: BasemapAspectQuestion): string {
  const corrected = question.corrected;
  if (corrected === null) return BASEMAP_ASPECT_STRINGS.axisHorizontal;
  if (corrected.widthPx > question.widthPx && corrected.heightPx > question.heightPx) {
    return BASEMAP_ASPECT_STRINGS.axisBoth;
  }
  return corrected.widthPx > question.widthPx
    ? BASEMAP_ASPECT_STRINGS.axisHorizontal
    : BASEMAP_ASPECT_STRINGS.axisVertical;
}

/**
 * 画像の周りに透明な余白を足して `target` の寸法にし、PNG で返す。画像は中央に置き、縮めない。
 * 描けない環境か、読めない画像なら null。
 */
export async function padImageToTarget(
  bytes: Uint8Array,
  mimeType: string,
  target: CorrectedDimensions,
): Promise<Uint8Array | null> {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') {
    return null;
  }
  try {
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    const bitmap = await createImageBitmap(new Blob([copy], { type: mimeType }));
    let canvas: OffscreenCanvas;
    try {
      canvas = new OffscreenCanvas(target.widthPx, target.heightPx);
      const ctx = canvas.getContext('2d');
      if (ctx === null) return null;
      const dx = Math.round((target.widthPx - bitmap.width) / 2);
      const dy = Math.round((target.heightPx - bitmap.height) / 2);
      ctx.drawImage(bitmap, dx, dy);
    } finally {
      bitmap.close();
    }
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    return new Uint8Array(await blob.arrayBuffer());
  } catch {
    return null;
  }
}

/**
 * 縦横比の確認の、質問と答えを受け渡す。差し替えの処理（`ask` で待つ）が React の外で動くので、
 * React の外に置く。
 */
export class BasemapAspectPromptStore {
  private pending: {
    readonly question: BasemapAspectQuestion;
    readonly resolve: (choice: BasemapAspectChoice) => void;
  } | null = null;
  private closeRefused = false;
  private readonly listeners = new Set<() => void>();

  /** いま出している問い（無ければ null）。 */
  get = (): BasemapAspectQuestion | null => this.pending?.question ?? null;

  /** 答える前に、ウィンドウを閉じる操作を断ったか。画面に理由を出す。 */
  wasCloseRefused = (): boolean => this.closeRefused;

  /** ウィンドウを閉じる操作を断ったことを、縦横比の画面に伝える。確認が出ていなければ何もせず偽を返す。 */
  refuseClose = (): boolean => {
    if (this.pending === null) return false;
    this.closeRefused = true;
    this.emit();
    return true;
  };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** 問いを置いて答えを待つ。前の問いが残っていれば、それは「やめる」で閉じる。 */
  ask = (question: BasemapAspectQuestion): Promise<BasemapAspectChoice> => {
    this.pending?.resolve(BASEMAP_ASPECT_CHOICE.Cancel);
    return new Promise<BasemapAspectChoice>((resolve) => {
      this.pending = { question, resolve };
      this.closeRefused = false;
      this.emit();
    });
  };

  /** 答える（問いが無ければ何もしない）。 */
  answer = (choice: BasemapAspectChoice): void => {
    const pending = this.pending;
    if (pending === null) return;
    this.pending = null;
    pending.resolve(choice);
    this.emit();
  };

  private emit(): void {
    for (const l of this.listeners) l();
  }
}
