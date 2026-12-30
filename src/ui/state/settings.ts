// 設定を、プロジェクトの設定とアプリ全体の設定に分け、既定の値を決める。どちらに保存するかは、
// ここの分類だけで決まる。React にもストアにも依存しない。

import {
  MAX_RENDER_FPS as DOMAIN_MAX_RENDER_FPS,
  MIN_RENDER_FPS as DOMAIN_MIN_RENDER_FPS,
  ZOOM_LIMIT_CEIL as DOMAIN_ZOOM_LIMIT_CEIL,
  ZOOM_LIMIT_FLOOR as DOMAIN_ZOOM_LIMIT_FLOOR,
} from '../../domain/persistence/settings-constraints';
import { DEFAULT_APP_PREFS } from '../../shell/ipc/contract';
import { type TimePoint, timePointYear } from '../../domain/time/time-point';

/**
 * 設定の保存先。プロジェクトの設定は `.gimoza` に入り、変えると未保存になる。アプリ全体の設定は
 * userData の `app-prefs.json` に入り（`shell/io/app-prefs.ts`）、変えても未保存にならず、
 * 新規作成や読み込みでも変わらない。
 */
export const SETTINGS_SCOPE = {
  Project: 'project',
  App: 'app',
} as const;

export type SettingsScope = (typeof SETTINGS_SCOPE)[keyof typeof SETTINGS_SCOPE];

/** 色（16 進の文字列）。正しいかは、読み込むときに調べる。 */
export type ColorHex = string;

/** プロジェクトの設定。 */
export interface ProjectSettings {
  readonly projectName: string;
  readonly projectDescription: string;
  /** 赤道の長さ（km）。 */
  readonly equatorLengthKm: number;
  /** 扁平率。0 は完全な球。 */
  readonly flattening: number;
  /** 時間軸の範囲の始まり（年。この年を含む。負もある）。 */
  readonly timelineMinYear: number;
  /** 時間軸の範囲の終わり（年。この年を含む）。 */
  readonly timelineMaxYear: number;
  /** グリッドを出すか。 */
  readonly gridVisible: boolean;
  /** グリッドの間隔（度）。 */
  readonly gridSpacingDeg: number;
  readonly gridColor: ColorHex;
  /** グリッドの不透明度（0〜1）。 */
  readonly gridOpacity: number;
  /** 背景地図の id。 */
  readonly baseMapId: string;
  /** 面の名前を出す、画面に占める割合の下限（0〜1）。 */
  readonly areaLabelOccupancyThreshold: number;
  /** 新しい面の自動配色を、既定で許すか。 */
  readonly newAreaAutoColorDefault: boolean;
  readonly customPalette: readonly ColorHex[];
  /**
   * 拡大率の下限。設定できる範囲は {@link ZOOM_LIMIT_FLOOR}〜{@link ZOOM_LIMIT_CEIL}で、いつも
   * zoomMin ≤ zoomMax。
   */
  readonly zoomMin: number;
  /** 拡大率の上限。 */
  readonly zoomMax: number;
}

/** アプリ全体の設定。 */
export interface AppSettings {
  /** 頂点に吸着する許容範囲（px）。 */
  readonly snapDistancePx: number;
  /** 描画の更新回数（毎秒 1〜60 回）。 */
  readonly renderFps: number;
  /** 一度に描く頂点の印の上限。 */
  readonly vertexMarkerCap: number;
  /** 取り消しの履歴の上限。超えたら、古いものから捨てる。1 より小さい値は 1 とみなす。 */
  readonly undoStackSize: number;
  /** 重なりの解決の画面で、初回の案内を出すか。 */
  readonly showConflictGuide: boolean;
  /** 初回起動の案内を出すか。 */
  readonly showFirstRunGuide: boolean;
  /** 面の名前を、土地の形に合わせて大きく描くか。閲覧のみの間も切り替えられる。 */
  readonly fitNamesToArea: boolean;
  /**
   * 境界を動かして決めた、地物一覧の高さ（px）。動かしていなければ null。設定の画面には
   * 出さない。
   */
  readonly sidebarListHeight: number | null;
}

export type ProjectSettingKey = keyof ProjectSettings;
export type AppSettingKey = keyof AppSettings;
export type SettingKey = ProjectSettingKey | AppSettingKey;

/** 配色に使う色の設定か。変更を取り消しの履歴に積む。 */
export function isPaletteSettingKey(key: ProjectSettingKey): boolean {
  return key === 'customPalette';
}

/** プロジェクトの設定のキー。 */
export const PROJECT_SETTING_KEYS = [
  'projectName',
  'projectDescription',
  'equatorLengthKm',
  'flattening',
  'timelineMinYear',
  'timelineMaxYear',
  'gridVisible',
  'gridSpacingDeg',
  'gridColor',
  'gridOpacity',
  'baseMapId',
  'areaLabelOccupancyThreshold',
  'newAreaAutoColorDefault',
  'customPalette',
  'zoomMin',
  'zoomMax',
] as const satisfies readonly ProjectSettingKey[];

export const APP_SETTING_KEYS = [
  'snapDistancePx',
  'renderFps',
  'vertexMarkerCap',
  'showConflictGuide',
  'showFirstRunGuide',
  'undoStackSize',
  'fitNamesToArea',
  'sidebarListHeight',
] as const satisfies readonly AppSettingKey[];

const PROJECT_KEY_SET: ReadonlySet<string> = new Set(PROJECT_SETTING_KEYS);
const APP_KEY_SET: ReadonlySet<string> = new Set(APP_SETTING_KEYS);

/** 設定のキーが、どちらの設定かを返す。 */
export function classifySettingKey(key: SettingKey): SettingsScope {
  if (PROJECT_KEY_SET.has(key)) return SETTINGS_SCOPE.Project;
  if (APP_KEY_SET.has(key)) return SETTINGS_SCOPE.App;
  throw new Error(`unknown setting key: ${String(key)}`);
}

/** アプリ全体の設定の既定。値は、設定ファイルの既定（`DEFAULT_APP_PREFS`）を使う。 */
export const DEFAULT_APP_SETTINGS: AppSettings = {
  snapDistancePx: DEFAULT_APP_PREFS.snapDistancePx,
  renderFps: DEFAULT_APP_PREFS.renderFps,
  vertexMarkerCap: DEFAULT_APP_PREFS.vertexMarkerCap,
  showConflictGuide: DEFAULT_APP_PREFS.showConflictGuide,
  showFirstRunGuide: DEFAULT_APP_PREFS.showFirstRunGuide,
  undoStackSize: DEFAULT_APP_PREFS.undoStackSize,
  fitNamesToArea: DEFAULT_APP_PREFS.fitNamesToArea,
  sidebarListHeight: DEFAULT_APP_PREFS.sidebarListHeight,
};

// 描画の更新回数の範囲。読み込みの検査と同じ値を使う。
export const MIN_RENDER_FPS = DOMAIN_MIN_RENDER_FPS;
export const MAX_RENDER_FPS = DOMAIN_MAX_RENDER_FPS;

// 拡大率の既定の範囲（1〜50 倍）と、設定できる範囲（0.1〜10000 倍）。描画の
// `DEFAULT_ZOOM_RANGE` も、この既定と同じ値にすること。

/** 拡大率の下限の既定（1 倍）。 */
export const DEFAULT_ZOOM_MIN = 1;
/** 拡大率の上限の既定（50 倍）。 */
export const DEFAULT_ZOOM_MAX = 50;
// 設定できる拡大率の範囲。読み込みの検査と同じ値を使う。
export const ZOOM_LIMIT_FLOOR = DOMAIN_ZOOM_LIMIT_FLOOR;
export const ZOOM_LIMIT_CEIL = DOMAIN_ZOOM_LIMIT_CEIL;

/** 時間軸の範囲の既定（0 年〜10000 年。FR-66）。 */
export const DEFAULT_TIMELINE_MIN: TimePoint = timePointYear(0);
export const DEFAULT_TIMELINE_MAX: TimePoint = timePointYear(10000);

/** プロジェクトの設定の既定。赤道の長さは地球とほぼ同じ、扁平率は 0。 */
export const DEFAULT_PROJECT_SETTINGS: ProjectSettings = {
  projectName: '',
  projectDescription: '',
  equatorLengthKm: 40075,
  flattening: 0,
  timelineMinYear: 0,
  timelineMaxYear: 10000,
  gridVisible: true,
  gridSpacingDeg: 10,
  gridColor: '#888888',
  gridOpacity: 0.5,
  baseMapId: '',
  areaLabelOccupancyThreshold: 0.02,
  newAreaAutoColorDefault: true,
  customPalette: [],
  // FR-10 既定のズーム制限: 最小 1 倍〜最大 50 倍 (単一の真実源)。
  zoomMin: DEFAULT_ZOOM_MIN,
  zoomMax: DEFAULT_ZOOM_MAX,
};

/** 描画の更新回数を、範囲の中に収める。 */
export function clampRenderFps(fps: number): number {
  if (fps < MIN_RENDER_FPS) return MIN_RENDER_FPS;
  if (fps > MAX_RENDER_FPS) return MAX_RENDER_FPS;
  return fps;
}
