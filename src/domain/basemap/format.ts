// 背景地図の画像が使えるかの判定。正距円筒図法（横と縦が 2:1）に合うか、合わなければ余白を足して
// 直せるかを決める。画像の読み込みと、利用者への確認は、呼び出し側が行う。

/** 正距円筒図法の、高さに対する幅の比。 */
export const EQUIRECTANGULAR_ASPECT = 2;

/** 縦横比の許容誤差（割合）。書き出しで丸められた 3601×1800 のような画像を通す。 */
export const ASPECT_TOLERANCE = 0.005;

/** 余白を足して直す、2:1 からのずれの上限（倍率）。これを超える画像は、世界地図とはみなさない。 */
export const MAX_CORRECTABLE_ASPECT_FACTOR = 4;

/** 幅と高さの上限（ピクセル）。 */
export const MAX_IMAGE_DIMENSION_PX = 32768;

/** 幅と高さの下限（ピクセル）。 */
export const MIN_IMAGE_DIMENSION_PX = 2;

/**
 * 背景地図の画像ファイルの上限（バイト）。メインプロセスが選ばれたファイルを読む前と、
 * `.gimoza` の中の画像を開く前の両方で使う。メインプロセスからも読めるよう、ここに置く。
 */
export const MAX_BASE_MAP_IMAGE_BYTES = 64 * 1024 * 1024;

/**
 * 開いた後の総画素数の上限。16384×8192 は約 512 MB になり、画面のプロセスが無理なく持てる
 * 限界である。{@link MAX_IMAGE_DIMENSION_PX} だけでは 32768×16384（約 2 GB）が通る。
 */
export const MAX_BASE_MAP_IMAGE_PIXELS = 16384 * 8192;

export function fitsBaseMapPixelLimit(widthPx: number, heightPx: number): boolean {
  return widthPx * heightPx <= MAX_BASE_MAP_IMAGE_PIXELS;
}

/** 確かめた後の画像の寸法。幅と高さは、上限と下限の間の整数である。 */
export interface ValidatedImageDescriptor {
  /** 画像の幅（ピクセル）。検証済みで、[MIN, MAX] の範囲内の整数である。 */
  readonly widthPx: number;
  /** 画像の高さ（ピクセル）。検証済みで、[MIN, MAX] の範囲内の整数である。 */
  readonly heightPx: number;
}

/** 記述子が境界検証に失敗した理由である。境界の検証処理が使用する。 */
export const IMAGE_VALIDATION_ERROR = {
  NotFinite: 'notFinite',
  NotInteger: 'notInteger',
  TooSmall: 'tooSmall',
  TooLarge: 'tooLarge',
} as const;

export type ImageValidationError =
  (typeof IMAGE_VALIDATION_ERROR)[keyof typeof IMAGE_VALIDATION_ERROR];

/** 画像から読んだ寸法を確かめる。通れば寸法を、通らなければ理由を返す。 */
export type ImageValidation =
  | { readonly ok: true; readonly descriptor: ValidatedImageDescriptor }
  | { readonly ok: false; readonly error: ImageValidationError };

export function validateImageDescriptor(
  raw: { readonly widthPx: number; readonly heightPx: number },
): ImageValidation {
  const { widthPx, heightPx } = raw;
  if (!Number.isFinite(widthPx) || !Number.isFinite(heightPx)) {
    return { ok: false, error: IMAGE_VALIDATION_ERROR.NotFinite };
  }
  if (!Number.isInteger(widthPx) || !Number.isInteger(heightPx)) {
    return { ok: false, error: IMAGE_VALIDATION_ERROR.NotInteger };
  }
  if (widthPx < MIN_IMAGE_DIMENSION_PX || heightPx < MIN_IMAGE_DIMENSION_PX) {
    return { ok: false, error: IMAGE_VALIDATION_ERROR.TooSmall };
  }
  if (widthPx > MAX_IMAGE_DIMENSION_PX || heightPx > MAX_IMAGE_DIMENSION_PX) {
    return { ok: false, error: IMAGE_VALIDATION_ERROR.TooLarge };
  }
  return {
    ok: true,
    descriptor: { widthPx, heightPx },
  };
}

/** 高さに対する幅の比。 */
export function aspectRatio(descriptor: ValidatedImageDescriptor): number {
  return descriptor.widthPx / descriptor.heightPx;
}

/** 記述子の縦横比が許容誤差の範囲内で 2:1 であり、補正が不要な場合に真を返す。 */
export function isFormatAdequate(descriptor: ValidatedImageDescriptor): boolean {
  const ratio = aspectRatio(descriptor);
  const tol = EQUIRECTANGULAR_ASPECT * ASPECT_TOLERANCE;
  return Math.abs(ratio - EQUIRECTANGULAR_ASPECT) <= tol;
}

/** 2:1 から外れた画像を直せない理由。直せるなら null。余白を足した後の寸法も、上限と比べる。 */
function correctionProblem(descriptor: ValidatedImageDescriptor):
  typeof BASEMAP_FALLBACK_REASON.Uncorrectable | typeof BASEMAP_FALLBACK_REASON.CorrectionTooLarge | null {
  const ratio = aspectRatio(descriptor);
  const factor = Math.max(ratio / EQUIRECTANGULAR_ASPECT, EQUIRECTANGULAR_ASPECT / ratio);
  if (factor > MAX_CORRECTABLE_ASPECT_FACTOR) return BASEMAP_FALLBACK_REASON.Uncorrectable;
  const dimensions = correctedDimensions(descriptor);
  return validateImageDescriptor(dimensions).ok &&
    fitsBaseMapPixelLimit(dimensions.widthPx, dimensions.heightPx)
    ? null : BASEMAP_FALLBACK_REASON.CorrectionTooLarge;
}

/**
 * 余白を足して 2:1 にした後の寸法。切り抜きも縮小もしない。横長なら上下に、縦長なら左右に余白を
 * 足す。
 */
export interface CorrectedDimensions {
  readonly widthPx: number;
  readonly heightPx: number;
}

export function correctedDimensions(
  descriptor: ValidatedImageDescriptor,
): CorrectedDimensions {
  const ratio = aspectRatio(descriptor);
  if (ratio > EQUIRECTANGULAR_ASPECT) {
    const heightPx = Math.ceil(descriptor.widthPx / EQUIRECTANGULAR_ASPECT);
    const padded = { widthPx: descriptor.widthPx, heightPx };
    // 奇数幅で高さの丸めが許容範囲を超えるときだけ、横にも 1 画素足す。
    return isFormatAdequate(padded) ? padded : { widthPx: heightPx * EQUIRECTANGULAR_ASPECT, heightPx };
  }
  // 縦長（またはすでに適切で寸法が変わらない場合）なので、高さを維持する。
  return {
    widthPx: Math.round(descriptor.heightPx * EQUIRECTANGULAR_ASPECT),
    heightPx: descriptor.heightPx,
  };
}

/**
 * 判定の結果の種類。
 *
 * - Adopted: そのまま使える
 * - CorrectedAndAdopted: 余白を足せば使える
 * - FallbackToPreset: 使えない
 */
export const BASEMAP_OUTCOME = {
  Adopted: 'adopted',
  CorrectedAndAdopted: 'correctedAndAdopted',
  FallbackToPreset: 'fallbackToPreset',
} as const;

/** 差し替えがプリセットへの切り替えになった理由である。日本語の通知に使う。 */
export const BASEMAP_FALLBACK_REASON = {
  /** 境界検証に失敗した（破損、極端な寸法、または画像ではない）。 */
  InvalidImage: 'invalidImage',
  /** 縦横比が 2:1 から離れすぎており、正距円筒図法として解釈できない。 */
  Uncorrectable: 'uncorrectable',
  /** 余白を足した後の寸法がデコードの上限を超える。 */
  CorrectionTooLarge: 'correctionTooLarge',
} as const;

export type BasemapFallbackReason =
  (typeof BASEMAP_FALLBACK_REASON)[keyof typeof BASEMAP_FALLBACK_REASON];

/** {@link decideBasemapReplacement} の結果。 */
export type BasemapDecision =
  | {
      readonly outcome: typeof BASEMAP_OUTCOME.Adopted;
      /** 使用する寸法。採用した画像の寸法から変更しない。 */
      readonly dimensions: CorrectedDimensions;
    }
  | {
      readonly outcome: typeof BASEMAP_OUTCOME.CorrectedAndAdopted;
      readonly dimensions: CorrectedDimensions;
    }
  | {
      readonly outcome: typeof BASEMAP_OUTCOME.FallbackToPreset;
      readonly reason: BasemapFallbackReason;
    };

/**
 * 画像をそのまま使えるか、余白を足せば使えるか、使えないかを判定する。どれにするかの確認は、
 * 呼び出し側が利用者に行う。
 */
export function decideBasemapReplacement(
  validation: ImageValidation,
): BasemapDecision {
  if (!validation.ok) {
    return {
      outcome: BASEMAP_OUTCOME.FallbackToPreset,
      reason: BASEMAP_FALLBACK_REASON.InvalidImage,
    };
  }
  const descriptor = validation.descriptor;
  if (isFormatAdequate(descriptor)) {
    return {
      outcome: BASEMAP_OUTCOME.Adopted,
      dimensions: { widthPx: descriptor.widthPx, heightPx: descriptor.heightPx },
    };
  }
  const problem = correctionProblem(descriptor);
  if (problem === null) {
    return {
      outcome: BASEMAP_OUTCOME.CorrectedAndAdopted,
      dimensions: correctedDimensions(descriptor),
    };
  }
  return {
    outcome: BASEMAP_OUTCOME.FallbackToPreset,
    reason: problem,
  };
}
