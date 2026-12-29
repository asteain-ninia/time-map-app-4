// ベースマップの形式の適切さ、自動補正の試行、および代わりの処理の判定を扱う（U18 / FR-03 /
// FR-04）。ドメイン層であり、純粋関数で構成される。フレームワークに依存せず、
// Canvas・React・fs も使わない。
//
// 範囲（spec §やること FR-04、§実装方針 ベースマップ差し替え）: ベースマップ差し替え処理の順序は
// 固定である。
// 1. 形式の適切さを判定する（正距円筒図法は縦横比 2:1）。
// 2. 不適切な場合は自動補正を試みる。
// 3. 補正できる場合は採用し、プロジェクト内コピーとして登録する。
// 4. 補正できない場合は日本語でエラーを通知し、代わりの値としてプリセットを使う。
//
// このモジュールは検証済みの画像記述子に対する純粋関数として、手順 1 と 2、
// および手順 3 と 4 の判定を受け持つ。戻り値は構造化されており、利用者向けの日本語通知とテストの
// 検証の両方に使える（教訓 5.26: 拒否理由は通知と戻り値の両方で扱う）。
//
// このモジュールがしないこと（spec §やらないこと）:
// - ファイルの読み込み、画像のデコード、ZIP の書き込みは行わない。
//   バイト列のデコードは境界のアダプターが行う。このモジュールは検証済みの記述子（ピクセル単位の
//   幅と高さ）を受け取り、形式と補正を判定するだけである。
//   検証済みの記述子の型は境界の契約になっている（FR-116 / NFR 5.5 / R8）。
//   未検証の外部入力をドメインへ流さないため、検証は境界モジュールで行い、このドメインロジックは
//   検証済みの形だけを扱う。
// - 現在表示中のベースマップは変更しない（教訓 5.22: 確定まで共有表示状態を破壊的に更新しない）。
//   このモジュールは判定を返すだけである。ストアが確定時にそれを反映し、失敗したときは呼び出し側が
//   代わりの値としてプリセットを使う。

/**
 * 正距円筒図法の縦横比である。経度 360° の幅は緯度 180° の高さの 2 倍になる（spec §プリセット出界
 * 図: 縦横比 = 2:1）。ベースマップ画像の幅 / 高さが許容誤差の範囲内でこの値と一致すれば、
 * 形式は適切とみなす。
 */
export const EQUIRECTANGULAR_ASPECT = 2;

/**
 * 縦横比の相対許容誤差である。`EQUIRECTANGULAR_ASPECT ± EQUIRECTANGULAR_ASPECT * ASPECT_TOLERANCE`
 * の範囲内であれば、補正不要で適切とみなす。0.5% にすることで、3601×1800 のように書き出し時に
 * 丸められた画像を許容しつつ、明らかに 2:1 ではない地図は除外する。
 */
export const ASPECT_TOLERANCE = 0.005;

/**
 * 自動補正を試みる、2:1 からの縦横比の最大ずれである（spec §自動補正を試みる）。これを超えると
 * 正距円筒図法の世界地図とは解釈できないため、補正不可として代わりにプリセットを使う。実際の
 * 縦横比と目標値の比、またはその逆数で許容範囲を表すため、横長と縦長の両方を対称に制限する。
 */
export const MAX_CORRECTABLE_ASPECT_FACTOR = 4;

/**
 * 縦または横に許容する最大のピクセル数である（NFR 5.1 視野外クリッピング / spec §想定外の巨大
 * 寸法でないか）。境界の検証処理でもこの値を使う。ドメインの判定と境界の検査で同じ上限を
 * 共有するため、このモジュールに単一の真実源として置く（教訓 §4 単一真実源）。
 */
export const MAX_IMAGE_DIMENSION_PX = 32768;

/** 許容する最小のピクセル数である。幅や高さが 0 px や 1 px のつぶれた画像は地図とみなさない。 */
export const MIN_IMAGE_DIMENSION_PX = 2;

/**
 * ベースマップ画像のファイルサイズの上限（バイト数、64 MB）である。実際のプロジェクトデータである
 * 4096×2048 の PNG は、この値より約 2 桁小さい。これを超えるものは妥当なベースマップとみなさない。
 * ベースマップ画像が通る 2 つの境界で同じ上限を適用するための唯一の定義元である（教訓 §4 / 5.29
 * 単一真実源）。1 つ目はメインプロセスであり、選択されたファイルのサイズを調べて IPC を通す前に
 * 上限超過の読み込みを拒否する（FR-04 / ipc-handlers.handleOpenImage）。2 つ目はレンダラーでの
 * 未検証バイト列の検査（base-map-image-guard.checkBaseMapImageBytes。この定数を再エクスポートする）
 * であり、`.gimoza` 内のベースマップ要素をデコード前に制限する。シェルのメインプロセスが
 * レンダラーや UI 層に依存せずにインポートできるよう、ドメイン層に置いている。
 */
export const MAX_BASE_MAP_IMAGE_BYTES = 64 * 1024 * 1024;

/** デコード後の最大総画素数。補正前の関門と補正後の寸法判定で共有する。 */
export const MAX_BASE_MAP_IMAGE_PIXELS = 16384 * 8192;

export function fitsBaseMapPixelLimit(widthPx: number, heightPx: number): boolean {
  return widthPx * heightPx <= MAX_BASE_MAP_IMAGE_PIXELS;
}

/**
 * 境界検証を通過したベースマップ画像の記述子である（FR-116 / NFR 5.5）。
 * 幅と高さは有限かつ正で、許容範囲内の整数ピクセル値である。
 * ドメインの形式ロジックはこの検証済みの形だけを受け取り、未検証の外部入力は直接扱わない（R8）。
 * `source` は永続化の処理が使うプロジェクト相対参照であり、このモジュールはそのまま受け渡す。
 */
export interface ValidatedImageDescriptor {
  /** 画像の幅（ピクセル）。検証済みで、[MIN, MAX] の範囲内の整数である。 */
  readonly widthPx: number;
  /** 画像の高さ（ピクセル）。検証済みで、[MIN, MAX] の範囲内の整数である。 */
  readonly heightPx: number;
  /** プロジェクト相対の参照先（パスまたは ID）。そのまま受け渡す。 */
  readonly source: string;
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

/**
 * 境界の検証関数である（FR-116 / NFR 5.5 / R8）。外部の画像ファイルから読み取った未検証の幅と
 * 高さを、ドメインの形式ロジックを動かす前にここで検証する。
 * これにより NaN や小数、極端なサイズの入力がレンダラーやドメインに流入するのを防ぐ。
 *
 * 入出力を持たない純粋な判定である。ファイルからピクセル寸法への変換はアダプターが行い、
 * この関数はその生の数値を分類する。外部入力の検証境界として明示的に名前を付け、
 * ルールが守られていることを確認しやすくしている（R8: 静的解析やレビューで外部入力が
 * `validateImageDescriptor` を通ることを見えるようにする）。
 *
 * 判別可能な結果型を返す。`ok` が真のときはドメインが使える型付きの `ValidatedImageDescriptor` を
 * 持ち、偽のときは日本語通知に使える構造化されたエラーを持つ。
 */
export type ImageValidation =
  | { readonly ok: true; readonly descriptor: ValidatedImageDescriptor }
  | { readonly ok: false; readonly error: ImageValidationError };

export function validateImageDescriptor(
  raw: { readonly widthPx: number; readonly heightPx: number; readonly source: string },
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
    descriptor: { widthPx, heightPx, source: raw.source },
  };
}

/**
 * 検証済み記述子の縦横比（幅 / 高さ）を返す純粋関数である。
 * 高さは検証によって正であることが保証されているため、ゼロ除算は起きない。
 */
export function aspectRatio(descriptor: ValidatedImageDescriptor): number {
  return descriptor.widthPx / descriptor.heightPx;
}

/** 記述子の縦横比が許容誤差の範囲内で 2:1 であり、補正が不要な場合に真を返す。 */
export function isFormatAdequate(descriptor: ValidatedImageDescriptor): boolean {
  const ratio = aspectRatio(descriptor);
  const tol = EQUIRECTANGULAR_ASPECT * ASPECT_TOLERANCE;
  return Math.abs(ratio - EQUIRECTANGULAR_ASPECT) <= tol;
}

/**
 * 形式が不適切な記述子について、余白付加または切り抜きで 2:1 に収める自動補正を試みる価値があるほど
 * 2:1 に近い場合に真を返す。目標値からのずれが `MAX_CORRECTABLE_ASPECT_FACTOR` を超える画像は正距
 * 円筒図法の世界地図とは解釈できないため、補正不可とする。
 *
 * 補正後の総画素数・軸の寸法もデコード可能な範囲に収まる必要がある。
 * ずれは `factor = max(ratio/target, target/ratio)` で対称に測る。
 * そのため 8:1 の横長画像も 1:4 の縦長画像も同じ基準で判定される。
 */
export function isCorrectable(descriptor: ValidatedImageDescriptor): boolean {
  return correctionProblem(descriptor) === null;
}

function correctionProblem(descriptor: ValidatedImageDescriptor):
  typeof BASEMAP_FALLBACK_REASON.Uncorrectable | typeof BASEMAP_FALLBACK_REASON.CorrectionTooLarge | null {
  const ratio = aspectRatio(descriptor);
  const factor = Math.max(ratio / EQUIRECTANGULAR_ASPECT, EQUIRECTANGULAR_ASPECT / ratio);
  if (factor > MAX_CORRECTABLE_ASPECT_FACTOR) return BASEMAP_FALLBACK_REASON.Uncorrectable;
  const dimensions = correctedDimensions(descriptor);
  return validateImageDescriptor({ ...descriptor, ...dimensions }).ok &&
    fitsBaseMapPixelLimit(dimensions.widthPx, dimensions.heightPx)
    ? null : BASEMAP_FALLBACK_REASON.CorrectionTooLarge;
}

/**
 * 不適切だが補正可能な画像を 2:1 の枠に補正した後の目標ピクセル寸法を求める（spec §自動補正: 縦横
 * 比のリサンプル／余白付加・切り抜き）。元の画像の細部が縮小で失われないように、
 * 幅と高さの大きい方を維持し、もう一方を 2:1 の制約から算出する。
 * 縦長すぎる場合は切り抜かずに余白を足し、横長すぎる場合は幅を維持する。
 * - 横長（ratio > 2）: 幅を維持し、高さ = 幅 / 2 として上下に余白を足す。
 * - 縦長（ratio < 2）: 高さを維持し、幅 = 高さ * 2 として左右に余白を足す。
 *
 * 寸法は整数に丸める。純粋関数であり、補正可能な記述子に対してのみ有効である。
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
    // 横長なので、幅を維持し、縦横比を半分にするために高さを伸ばす。
    return {
      widthPx: descriptor.widthPx,
      heightPx: Math.round(descriptor.widthPx / EQUIRECTANGULAR_ASPECT),
    };
  }
  // 縦長（またはすでに適切で寸法が変わらない場合）なので、高さを維持する。
  return {
    widthPx: Math.round(descriptor.heightPx * EQUIRECTANGULAR_ASPECT),
    heightPx: descriptor.heightPx,
  };
}

// --- 差し替えの判定（固定順序の処理、構造化された結果） ---------------------

/**
 * ベースマップ差し替えの結果の種類である（spec §差し替えの結果）。
 * 呼び出し側が 1 箇所で分岐し、テストがそのまま検証できるように安定した判別子にしている（教訓 5.26
 * / 5.29: 単一の判定で全経路を駆動する）。
 * - Adopted: 形式が適切であり、そのまま採用する。
 * - CorrectedAndAdopted: 形式は不適切だが補正可能であり、補正して採用する。
 * - FallbackToPreset: 補正不可または入力が不正なため、代わりの値としてプリセットを使う。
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

/**
 * {@link decideBasemapReplacement} が返す構造化された判定結果である。判別子と各項目によるテストでの
 * 検証と、利用者向けの日本語通知の両方に使う（教訓 5.26）。採用する場合の結果は、プロジェクト内
 * コピーを登録する指定を持つ（`registerCopy = true`、spec FR-04 §プロジェクト内コピー保存）。差し
 * 替え判定側はこのアセットを保存対象として印を付け、ZIP への書き込みは永続化の処理が行う。代わりに
 * プリセットを使う場合、`registerCopy` は偽になる。何も保存せず、現在の表示はプリセットのままにする
 * （教訓 5.22）。
 */
export type BasemapDecision =
  | {
      readonly outcome: typeof BASEMAP_OUTCOME.Adopted;
      readonly source: string;
      /** 使用する寸法。採用した画像の寸法から変更しない。 */
      readonly dimensions: CorrectedDimensions;
      /** FR-04: 採用した地図をプロジェクト内コピーの保存対象として登録する。 */
      readonly registerCopy: true;
    }
  | {
      readonly outcome: typeof BASEMAP_OUTCOME.CorrectedAndAdopted;
      readonly source: string;
      /** 2:1 に補正した後の寸法（spec §自動補正）。 */
      readonly dimensions: CorrectedDimensions;
      readonly registerCopy: true;
    }
  | {
      readonly outcome: typeof BASEMAP_OUTCOME.FallbackToPreset;
      readonly reason: BasemapFallbackReason;
      /** 何も採用せず、何も保存しない。プリセットを表示したままにする。 */
      readonly registerCopy: false;
    };

/**
 * ベースマップ差し替えを固定の順序で判定する（spec §実装方針）。
 * 適切さの判定を行い、不適切なら補正を試し、採用・補正して採用・プリセットへの切り替えのいずれかを
 * 返す。純粋関数である。境界の `ImageValidation` を受け取るため、不正な入力の経路は例外ではなく 1
 * つの分岐として扱い、構造化された {@link BasemapDecision} を返す。
 * 表示状態には触れない（教訓 5.22）。成功時は呼び出し側が判定を反映し、失敗時はプリセットを
 * 維持する。
 */
export function decideBasemapReplacement(
  validation: ImageValidation,
): BasemapDecision {
  if (!validation.ok) {
    return {
      outcome: BASEMAP_OUTCOME.FallbackToPreset,
      reason: BASEMAP_FALLBACK_REASON.InvalidImage,
      registerCopy: false,
    };
  }
  const descriptor = validation.descriptor;
  if (isFormatAdequate(descriptor)) {
    return {
      outcome: BASEMAP_OUTCOME.Adopted,
      source: descriptor.source,
      dimensions: { widthPx: descriptor.widthPx, heightPx: descriptor.heightPx },
      registerCopy: true,
    };
  }
  const problem = correctionProblem(descriptor);
  if (problem === null) {
    return {
      outcome: BASEMAP_OUTCOME.CorrectedAndAdopted,
      source: descriptor.source,
      dimensions: correctedDimensions(descriptor),
      registerCopy: true,
    };
  }
  return {
    outcome: BASEMAP_OUTCOME.FallbackToPreset,
    reason: problem,
    registerCopy: false,
  };
}
