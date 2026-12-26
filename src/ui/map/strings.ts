// 地図上の操作（拡大・縮小・グリッド・中心経度・階層深度・頂点候補）で利用者向けに使う
// 文言をまとめる。
//
// 文言定義の表である（開発ガイド §5.99）。`○○_STRINGS` は各コンポーネントのファイルに置いていた表を
// 一字一句そのまま移したもので、元のファイルから同じ名前で再公開しているため、参照側は変更しない。
// `○○_TEXT` は 2026-10 にコンポーネント内の直書きを集めたものである。
// このファイルは他のモジュールを読み込まない。

/** 画面に表示する文言（教訓 5.64: 検査に直書きしない）。 */
export const MAP_VIEW_CONTROL_STRINGS = {
  zoomIn: '地図を拡大',
  zoomOut: '地図を縮小',
  fitAll: '全体表示',
} as const;

/** グリッド表示切替で利用者に見える文言をすべて定義する（教訓 5.19: 表示文言は定数を経由する）。 */
export const GRID_TOGGLE_STRINGS = {
  /** ボタンのラベル。上部バーの占有幅を一定に保つため、短く固定幅の文言にする。 */
  label: 'グリッド',
  /** アクセシビリティ用の名前およびツールチップ（FR-13: グリッドである経緯線の表示の ON/OFF）。 */
  ariaLabel: 'グリッド表示切替',
  /**
   * ツールチップ（BH1-18）。上部バーでの切替はこのセッション限りであり、保存される既定値は設定
   * ダイアログの項目が保持する（`GridToggleControl.tsx` の K-6 の記録）。
   */
  tooltip: 'グリッドの表示を切り替えます（保存される設定は変更されません）',
} as const;

/** 画面に表示する文言（教訓 5.64）。 */
export const VERTEX_CANDIDATE_STRINGS = {
  heading: 'この位置の頂点',
  hint: '選択できる範囲に複数あります。1 つ選択してください。',
  close: '閉じる',
  more: (count: number): string => `ほか ${String(count)} 件。拡大すると絞り込めます。`,
  /** 残りの候補を表示するボタン（増分 8A の手直し・GPT #1。21 件目以降も選択できるようにする）。 */
  showMore: 'もっと見る',
} as const;

/** 画面に表示する文言（教訓 5.64）。文面は設計書 §E.1 V9 のとおりである。 */
export const HANDLE_CAP_STRINGS = {
  reason: (counted: string, cap: string): string =>
    `頂点が ${counted} あり、上限 ${cap} のため頂点の印を表示していません。拡大すると表示されます。`,
  /**
   * 上限が 0 のときは拡大してもハンドルが表示されないため、［拡大］ボタンを表示しない。
   * 上限 0 はハンドルを表示しない設定を表す。
   */
  reasonCapZero: (counted: string): string =>
    `頂点が ${counted} あり、上限が 0 のため頂点の印を表示していません。`,
  /**
   * ズームの上限に達しており、これ以上は拡大できないときに使う文言（増分 8A の手直し・設計適合 2
   * -4）。ここで「拡大すると表示されます」と案内すると、押しても何も起きない［拡大］ボタンを
   * 勧めることになり、失敗が利用者に伝わらない。
   */
  reasonAtMaxZoom: (counted: string, cap: string): string =>
    `頂点が ${counted} あり、上限 ${cap} のため頂点の印を表示していません。これ以上は拡大できません。`,
  zoom: '拡大',
} as const;

/** 画面に表示する文言（教訓 5.64: 検査に直書きしない）。 */
export const VERTEX_CANDIDATE_ROW_STRINGS = {
  vertex: (number: string): string => `頂点 #${number}`,
  sharedWith: (names: string): string => `${names}と共有`,
  othersSuffix: (count: number): string => `ほか ${String(count)} 件`,
  unknownFeature: '（名前なし）',
} as const;

/** 地図右下の拡大・縮小・全体表示ボタンの文言（`MapViewControls.tsx`）。 */
export const MAP_VIEW_CONTROL_TEXT = {
  zoomInButton: '＋',
  zoomOutButton: '−',
  fitAllButton: '全体',
} as const;

/** 中心経度の操作に使う文言（`LongitudeShiftControl.tsx`）。 */
export const LONGITUDE_SHIFT_TEXT = {
  /** 数値の前に置く見出し。末尾の空白も値に含む。 */
  readoutPrefix: '中心経度: ',
  presetPrimeMeridian: '0度中心',
  presetPacific: '180度中心',
  presetPrimeMeridianTitle: '中心経度を0°にする',
  presetPacificTitle: '中心経度を180°にする',
  shiftHint:
    'スライダーは相対シフトです（離すと中央に戻ります）。現在の中心経度は上の数値を参照してください。',
  absoluteHint:
    '中心経度を度数で直接指定できます（東経が正・±180°の範囲外は折り返します）。Enter キーまたは［移動］で反映します。',
  sliderAriaLabel: '経度シフト',
  shiftLeftAriaLabel: '左へシフト',
  shiftRightAriaLabel: '右へシフト',
  absoluteAriaLabel: '中心経度を指定',
  absolutePlaceholder: '経度',
  absoluteCommitAriaLabel: '指定経度へ移動',
  absoluteCommitButton: '移動',
} as const;

/** 階層深度の操作に使う文言（`GlobalDepthControl.tsx`）。 */
export const GLOBAL_DEPTH_TEXT = {
  depthDownButton: '−',
  depthUpButton: '＋',
  focusSwitchTo: (label: string): string => `${label} に切り替え`,
  focusDrill: (label: string): string => `${label} の上位領域と下位領域だけを表示`,
} as const;

/** 頂点候補の 1 行に使う文言（`vertex-candidates.ts` の `buildCandidateRow`）。 */
export const VERTEX_CANDIDATE_ROW_TEXT = {
  /** 名前や座標を並べるときに使う区切り文字。 */
  separator: '・',
  label: (vertex: string, parts: string): string => `${vertex}（${parts}）`,
} as const;

/** 選択中の地物を中央に表示する操作と、深さを上げ下げする操作の結果（`useMapDisplayCommands.ts`）。 */
export const VIEW_COMMAND_TEXT = {
  fitNoSelection:
    '地物を選択していないため、中央に表示できません。地図か地物一覧で地物を選択してください。',
  fitAbsent:
    '選択中の地物は表示中の年に存在しないため、中央に表示できません。存在する年へ移動してください。',
  depthChanged: (depth: number): string => `深さを ${String(depth)} に変更しました。`,
  depthAtMin:
    '深さが下限の 0 のため、これ以上は下げられません。上げるには Shift+] を押してください。',
  depthAtMax: (depth: number): string =>
    `深さが表示中の年の上限（${String(depth)}）に達しているため、これ以上は上げられません。下げるには Shift+[ を押してください。`,
} as const;

/**
 * 拡大・縮小の上限・下限に達したときの通知文言（`zoom-limit-notice.ts`）。
 * 倍率の書式は呼び出し側で整える。
 */
export const ZOOM_LIMIT_NOTICE_TEXT = {
  sideMax: (max: string): string => `拡大の上限（${max}倍）です`,
  sideMin: (min: string): string => `縮小の下限（${min}倍）です`,
  statusMax: (max: string): string =>
    `これ以上は拡大できません。拡大の上限（${max}倍）に達しています。上限は設定の「最大ズーム倍率」で変更できます。`,
  statusMin: (min: string): string =>
    `これ以上は縮小できません。縮小の下限（${min}倍）に達しています。下限は設定の「最小ズーム倍率」で変更できます。`,
} as const;
