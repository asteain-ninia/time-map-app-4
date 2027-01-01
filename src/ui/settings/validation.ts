// 設定の値の検査。画面と確定の両方が使う。既定値や種類の分け方は `../state/settings` にある。

import { isRgbHexColor } from '../../domain/persistence/color-constraints';
import { isGridSpacing, GRID_SPACINGS_DEG } from '../../domain/basemap/grid';
import {
  OCCUPANCY_MAX as DOMAIN_OCCUPANCY_MAX,
  OCCUPANCY_MIN as DOMAIN_OCCUPANCY_MIN,
  OPACITY_MAX as DOMAIN_OPACITY_MAX,
  OPACITY_MIN as DOMAIN_OPACITY_MIN,
  SNAP_DISTANCE_MIN as DOMAIN_SNAP_DISTANCE_MIN,
  UNDO_STACK_SIZE_MIN as DOMAIN_UNDO_STACK_SIZE_MIN,
  VERTEX_MARKER_CAP_MIN as DOMAIN_VERTEX_MARKER_CAP_MIN,
  isValidFlattening,
} from '../../domain/persistence/settings-constraints';
import {
  type AppSettings,
  type ProjectSettings,
  MAX_RENDER_FPS,
  MIN_RENDER_FPS,
} from '../state/settings';
// 拡大率の検査は、ファイルの側と同じものを使う。
import { validateZoomLimits } from '../file-ops/zoom-limit';
// 年の範囲は、読み込みと同じ検査を使う。ずれると、保存したファイルが開けなくなる。
import { MAX_YEAR, isPersistedYear } from '../../domain/time/validate';
import { APP_FIELD_STRINGS, PROJECT_FIELD_STRINGS, SETTINGS_DIALOG_TEXT, SETTINGS_REJECTION_TEXT } from './strings';

/** 断りの理由。 */
export interface SettingsValidationError {
  /** どの欄か。 */
  readonly field: string;
  /** 画面に出す文。 */
  readonly message: string;
}

/** 検査の結果。 */
export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly SettingsValidationError[] };

function ok<T>(value: T): ValidationResult<T> {
  return { ok: true, value };
}

function err<T>(errors: readonly SettingsValidationError[]): ValidationResult<T> {
  return { ok: false, errors };
}

// 読み込みの検査と同じ値を使う。
export const OPACITY_MIN = DOMAIN_OPACITY_MIN;
export const OPACITY_MAX = DOMAIN_OPACITY_MAX;
export const OCCUPANCY_MIN = DOMAIN_OCCUPANCY_MIN;
export const OCCUPANCY_MAX = DOMAIN_OCCUPANCY_MAX;
/** 吸着の距離は 0 以上。0 なら吸着しない。 */
export const SNAP_DISTANCE_MIN = DOMAIN_SNAP_DISTANCE_MIN;
/** 頂点の印の上限は 0 以上の整数。0 なら出さない。 */
export const VERTEX_MARKER_CAP_MIN = DOMAIN_VERTEX_MARKER_CAP_MIN;
/** 「元に戻す」の回数は 1 以上の整数。 */
export const UNDO_STACK_SIZE_MIN = DOMAIN_UNDO_STACK_SIZE_MIN;

function isFiniteNumber(n: number): boolean {
  return typeof n === 'number' && Number.isFinite(n);
}

/** 断る理由の文。 */
export const REJECTION = {
  timelineOrder: SETTINGS_REJECTION_TEXT.timelineOrder,
  timelineYearBound: SETTINGS_REJECTION_TEXT.timelineYearBound(String(MAX_YEAR)),
  equatorNonPositive: SETTINGS_REJECTION_TEXT.equatorNonPositive,
  flatteningRange: SETTINGS_REJECTION_TEXT.flatteningRange,
  // 選べる間隔の一覧から作る。
  gridSpacing: SETTINGS_REJECTION_TEXT.gridSpacing(GRID_SPACINGS_DEG.join(SETTINGS_REJECTION_TEXT.gridSpacingSeparator)),
  gridVisibleType: SETTINGS_REJECTION_TEXT.gridVisibleType,
  gridOpacityRange: SETTINGS_REJECTION_TEXT.opacityRange(PROJECT_FIELD_STRINGS.gridOpacity),
  gridEmphasisOpacityRange: SETTINGS_REJECTION_TEXT.opacityRange(PROJECT_FIELD_STRINGS.gridEmphasisOpacity),
  occupancyRange: SETTINGS_REJECTION_TEXT.occupancyRange,
  fpsRange: SETTINGS_REJECTION_TEXT.fpsRange(String(MIN_RENDER_FPS), String(MAX_RENDER_FPS)),
  snapDistanceRange: SETTINGS_REJECTION_TEXT.snapDistanceRange,
  vertexMarkerCapRange: SETTINGS_REJECTION_TEXT.vertexMarkerCapRange,
  undoStackSizeRange: SETTINGS_REJECTION_TEXT.undoStackSizeRange,
  notANumber: SETTINGS_REJECTION_TEXT.notANumber,
  /** 数の欄が空（1-12）。欄の鍵から画面の欄名を引いて言う。 */
  empty: (field: NumericSettingKey): string => SETTINGS_REJECTION_TEXT.empty(NUMERIC_FIELD_LABELS[field]),
} as const;

// 空の数の欄には、`numberFromInput` が NaN を入れる。先に見つけて「空です」とだけ言い、
// その欄のほかの検査は飛ばす。

/** 数を打つ欄の鍵（空の欄の名前を引くため）。 */
const PROJECT_NUMERIC_KEYS = [
  'equatorLengthKm',
  'flattening',
  'timelineMinYear',
  'timelineMaxYear',
  'zoomMin',
  'zoomMax',
  'gridOpacity',
  'gridEmphasisOpacity',
  'areaLabelOccupancyThreshold',
] as const satisfies readonly (keyof ProjectSettings)[];
const APP_NUMERIC_KEYS = [
  'snapDistancePx',
  'renderFps',
  'vertexMarkerCap',
  'undoStackSize',
] as const satisfies readonly (keyof AppSettings)[];

type NumericSettingKey = (typeof PROJECT_NUMERIC_KEYS)[number] | (typeof APP_NUMERIC_KEYS)[number];

const NUMERIC_FIELD_LABELS: Readonly<Record<NumericSettingKey, string>> = {
  equatorLengthKm: PROJECT_FIELD_STRINGS.equatorLengthKm,
  flattening: PROJECT_FIELD_STRINGS.flattening,
  timelineMinYear: PROJECT_FIELD_STRINGS.timelineMinYear,
  timelineMaxYear: PROJECT_FIELD_STRINGS.timelineMaxYear,
  zoomMin: PROJECT_FIELD_STRINGS.zoomMin,
  zoomMax: PROJECT_FIELD_STRINGS.zoomMax,
  gridOpacity: PROJECT_FIELD_STRINGS.gridOpacity,
  gridEmphasisOpacity: PROJECT_FIELD_STRINGS.gridEmphasisOpacity,
  areaLabelOccupancyThreshold: PROJECT_FIELD_STRINGS.areaLabelOccupancyThreshold,
  snapDistancePx: APP_FIELD_STRINGS.snapDistancePx,
  renderFps: APP_FIELD_STRINGS.renderFps,
  vertexMarkerCap: APP_FIELD_STRINGS.vertexMarkerCap,
  undoStackSize: APP_FIELD_STRINGS.undoStackSize,
};

/** 空の欄を探し、その欄の番号と「空です」の文を返す。 */
function emptyNumericFields<T extends object>(
  draft: T,
  keys: readonly (keyof T & NumericSettingKey)[],
): { readonly empty: ReadonlySet<string>; readonly errors: readonly SettingsValidationError[] } {
  const empty = new Set<string>();
  const errors: SettingsValidationError[] = [];
  for (const key of keys) {
    if (Number.isNaN(draft[key])) {
      empty.add(key);
      errors.push({ field: key, message: REJECTION.empty(key) });
    }
  }
  return { empty, errors };
}

/** プロジェクト設定を検査する。 */
export function validateProjectSettings(
  draft: ProjectSettings,
): ValidationResult<ProjectSettings> {
  const blank = emptyNumericFields(draft, PROJECT_NUMERIC_KEYS);
  const errors: SettingsValidationError[] = [...blank.errors];
  const filled = (key: (typeof PROJECT_NUMERIC_KEYS)[number]): boolean => !blank.empty.has(key);

  if (!filled('equatorLengthKm')) {
    // 空（上で言った）。
  } else if (!isFiniteNumber(draft.equatorLengthKm)) {
    errors.push({ field: 'equatorLengthKm', message: REJECTION.notANumber });
  } else if (draft.equatorLengthKm <= 0) {
    errors.push({ field: 'equatorLengthKm', message: REJECTION.equatorNonPositive });
  }

  if (!filled('flattening')) {
    // 空（上で言った）。
  } else if (!isFiniteNumber(draft.flattening)) {
    errors.push({ field: 'flattening', message: REJECTION.notANumber });
  } else if (!isValidFlattening(draft.flattening)) {
    errors.push({ field: 'flattening', message: REJECTION.flatteningRange });
  }

  if (!filled('timelineMinYear') || !filled('timelineMaxYear')) {
    // 空（上で言った）。順の検査は両方が入ってから。
  } else if (!isFiniteNumber(draft.timelineMinYear) || !isFiniteNumber(draft.timelineMaxYear)) {
    errors.push({ field: 'timelineMinYear', message: REJECTION.notANumber });
  } else {
    // 読み込みで断られる年は、ここでも断る。
    const minOk = isPersistedYear(draft.timelineMinYear);
    const maxOk = isPersistedYear(draft.timelineMaxYear);
    if (!minOk) errors.push({ field: 'timelineMinYear', message: REJECTION.timelineYearBound });
    if (!maxOk) errors.push({ field: 'timelineMaxYear', message: REJECTION.timelineYearBound });
    // 大小の順は、両方が正しい年のときだけ見る。
    if (minOk && maxOk && draft.timelineMinYear >= draft.timelineMaxYear) {
      errors.push({ field: 'timelineMinYear', message: REJECTION.timelineOrder });
    }
  }

  if (!isGridSpacing(draft.gridSpacingDeg)) {
    errors.push({ field: 'gridSpacingDeg', message: REJECTION.gridSpacing });
  }

  // 読み込みと同じく、真偽でない値を断る。
  if (typeof draft.gridVisible !== 'boolean') {
    errors.push({ field: 'gridVisible', message: REJECTION.gridVisibleType });
  }

  for (const field of ['gridColor', 'gridEmphasisColor'] as const) {
    if (!isRgbHexColor(draft[field])) {
      errors.push({ field, message: SETTINGS_REJECTION_TEXT.colorFormat(PROJECT_FIELD_STRINGS[field]) });
    }
  }
  const invalidPaletteIndex = draft.customPalette.findIndex((color) => !isRgbHexColor(color));
  if (invalidPaletteIndex !== -1) {
    const label = SETTINGS_DIALOG_TEXT.customPaletteColorLabel(String(invalidPaletteIndex + 1));
    errors.push({ field: 'customPalette', message: SETTINGS_REJECTION_TEXT.colorFormat(label) });
  }

  if (!filled('gridOpacity')) {
    // 空（上で言った）。
  } else if (!isFiniteNumber(draft.gridOpacity)) {
    errors.push({ field: 'gridOpacity', message: REJECTION.notANumber });
  } else if (draft.gridOpacity < OPACITY_MIN || draft.gridOpacity > OPACITY_MAX) {
    errors.push({ field: 'gridOpacity', message: REJECTION.gridOpacityRange });
  }

  if (!filled('gridEmphasisOpacity')) {
    // 空（上で言った）。
  } else if (!isFiniteNumber(draft.gridEmphasisOpacity)) {
    errors.push({ field: 'gridEmphasisOpacity', message: REJECTION.notANumber });
  } else if (draft.gridEmphasisOpacity < OPACITY_MIN || draft.gridEmphasisOpacity > OPACITY_MAX) {
    errors.push({ field: 'gridEmphasisOpacity', message: REJECTION.gridEmphasisOpacityRange });
  }

  if (!filled('areaLabelOccupancyThreshold')) {
    // 空（上で言った）。
  } else if (!isFiniteNumber(draft.areaLabelOccupancyThreshold)) {
    errors.push({ field: 'areaLabelOccupancyThreshold', message: REJECTION.notANumber });
  } else if (
    draft.areaLabelOccupancyThreshold < OCCUPANCY_MIN ||
    draft.areaLabelOccupancyThreshold > OCCUPANCY_MAX
  ) {
    errors.push({ field: 'areaLabelOccupancyThreshold', message: REJECTION.occupancyRange });
  }

  // 拡大率。欄のそばに出せるよう、設定の断りの形に直す。
  const zoom = validateZoomLimits(draft.zoomMin, draft.zoomMax);
  if (!zoom.ok) {
    for (const e of zoom.errors) {
      // 空の欄は上で「空です」と言った（数でない、を重ねない）。
      if (blank.empty.has(e.field)) continue;
      errors.push({ field: e.field, message: e.message });
    }
  }

  return errors.length === 0 ? ok(draft) : err(errors);
}

/** アプリ全体設定を検査する。 */
export function validateAppSettings(draft: AppSettings): ValidationResult<AppSettings> {
  const blank = emptyNumericFields(draft, APP_NUMERIC_KEYS);
  const errors: SettingsValidationError[] = [...blank.errors];
  const filled = (key: (typeof APP_NUMERIC_KEYS)[number]): boolean => !blank.empty.has(key);

  if (!filled('renderFps')) {
    // 空（上で言った）。
  } else if (!isFiniteNumber(draft.renderFps)) {
    errors.push({ field: 'renderFps', message: REJECTION.notANumber });
  } else if (draft.renderFps < MIN_RENDER_FPS || draft.renderFps > MAX_RENDER_FPS) {
    errors.push({ field: 'renderFps', message: REJECTION.fpsRange });
  }

  if (!filled('snapDistancePx')) {
    // 空（上で言った）。
  } else if (!isFiniteNumber(draft.snapDistancePx)) {
    errors.push({ field: 'snapDistancePx', message: REJECTION.notANumber });
  } else if (draft.snapDistancePx < SNAP_DISTANCE_MIN) {
    errors.push({ field: 'snapDistancePx', message: REJECTION.snapDistanceRange });
  }

  if (!filled('vertexMarkerCap')) {
    // 空（上で言った）。
  } else if (!isFiniteNumber(draft.vertexMarkerCap)) {
    errors.push({ field: 'vertexMarkerCap', message: REJECTION.notANumber });
  } else if (
    draft.vertexMarkerCap < VERTEX_MARKER_CAP_MIN ||
    !Number.isInteger(draft.vertexMarkerCap)
  ) {
    errors.push({ field: 'vertexMarkerCap', message: REJECTION.vertexMarkerCapRange });
  }

  if (!filled('undoStackSize')) {
    // 空（上で言った）。
  } else if (!isFiniteNumber(draft.undoStackSize)) {
    errors.push({ field: 'undoStackSize', message: REJECTION.notANumber });
  } else if (
    draft.undoStackSize < UNDO_STACK_SIZE_MIN ||
    !Number.isInteger(draft.undoStackSize)
  ) {
    errors.push({ field: 'undoStackSize', message: REJECTION.undoStackSizeRange });
  }

  return errors.length === 0 ? ok(draft) : err(errors);
}
