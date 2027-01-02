// 地図上の操作の文言の表。ほかのモジュールは読み込まない。

export const MAP_VIEW_CONTROL_STRINGS = {
  zoomIn: '地図を拡大',
  zoomOut: '地図を縮小',
  fitAll: '全体表示',
} as const;

export const GRID_TOGGLE_STRINGS = {
  /** ボタンのラベル。上部バーの占有幅を一定に保つため、短く固定幅の文言にする。 */
  label: 'グリッド',
  ariaLabel: 'グリッド表示切替',
  /**
   * 上部バーでの切り替えはこのセッションだけに効く。保存される既定値は設定ダイアログの項目が
   * 持つ。
   */
  tooltip: 'グリッドの表示を切り替えます（保存される設定は変更されません）',
} as const;

/** 画面に表示する文言。 */
export const VERTEX_CANDIDATE_STRINGS = {
  heading: 'この位置の頂点',
  hint: '選択できる範囲に複数あります。1 つ選択してください。',
  close: '閉じる',
  more: (count: number): string => `ほか ${String(count)} 件。拡大すると絞り込めます。`,
  /** 残りの候補を表示するボタン。 */
  showMore: 'もっと見る',
} as const;

export const HANDLE_CAP_STRINGS = {
  reason: (counted: string, cap: string): string =>
    `頂点が ${counted} あり、上限（${cap}）を超えているため頂点の印を表示していません。拡大すると表示されます。`,
  /** 上限が 0（ハンドルを表示しない設定）のときは、拡大しても表示されないので［拡大］を出さない。 */
  reasonCapZero: (counted: string): string =>
    `頂点が ${counted} あり、上限が 0 のため頂点の印を表示していません。`,
  /**
   * 拡大の上限に達しているときの文。「拡大すると表示されます」と案内すると、押しても何も起きない
   * ［拡大］を勧めることになる。
   */
  reasonAtMaxZoom: (counted: string, cap: string): string =>
    `頂点が ${counted} あり、上限（${cap}）を超えているため頂点の印を表示していません。これ以上拡大できません。`,
  zoom: '拡大',
} as const;

export const VERTEX_CANDIDATE_ROW_STRINGS = {
  vertex: (number: string): string => `頂点 #${number}`,
  sharedWith: (names: string): string => `${names}と共有`,
  othersSuffix: (count: number): string => `ほか ${String(count)} 件`,
  unknownFeature: '（名前なし）',
} as const;

export const MAP_VIEW_CONTROL_TEXT = {
  zoomInButton: '＋',
  zoomOutButton: '−',
  fitAllButton: '全体',
} as const;

export const LONGITUDE_SHIFT_TEXT = {
  /** 数値の前に置く見出し。末尾の空白も値に含む。 */
  readoutPrefix: '中心経度: ',
  presetPrimeMeridian: '0度中心',
  presetPacific: '180度中心',
  presetPrimeMeridianTitle: '中心経度を0°にする',
  presetPacificTitle: '中心経度を180°にする',
  shiftHint:
    'スライダーは今の位置からの移動量です（離すと中央に戻ります）。現在の中心経度は上の数値を確認してください。',
  absoluteHint:
    '中心経度を度で直接指定できます（東経が正・±180°の範囲外は折り返します）。Enter キーまたは［移動］で反映します。',
  sliderAriaLabel: '経度シフト',
  shiftLeftAriaLabel: '左へシフト',
  shiftRightAriaLabel: '右へシフト',
  absoluteAriaLabel: '中心経度を指定',
  absolutePlaceholder: '経度',
  absoluteCommitAriaLabel: '指定経度へ移動',
  absoluteCommitButton: '移動',
} as const;

export const GLOBAL_DEPTH_TEXT = {
  depthDownButton: '−',
  depthUpButton: '＋',
  focusSwitchTo: (label: string): string => `${label} に切り替え`,
  focusDrill: (label: string): string => `${label} の上位領域と下位領域だけを表示`,
} as const;

export const VERTEX_CANDIDATE_ROW_TEXT = {
  /** 名前や座標を並べるときに使う区切り文字。 */
  separator: '・',
  label: (vertex: string, parts: string): string => `${vertex}（${parts}）`,
} as const;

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

/** 倍率の書式は呼び出し側で整える。 */
export const ZOOM_LIMIT_NOTICE_TEXT = {
  sideMax: (max: string): string => `拡大の上限（${max}倍）です`,
  sideMin: (min: string): string => `縮小の下限（${min}倍）です`,
  statusMax: (max: string): string =>
    `拡大の上限（${max}倍）に達しているため、これ以上拡大できません。上限は設定の「最大ズーム倍率」で変更できます。`,
  statusMin: (min: string): string =>
    `縮小の下限（${min}倍）に達しているため、これ以上縮小できません。下限は設定の「最小ズーム倍率」で変更できます。`,
} as const;
