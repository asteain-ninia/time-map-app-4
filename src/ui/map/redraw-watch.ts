// 地図を描き直すきっかけになる状態の一覧。
//
// 地図は React を通さず、描くたびにストアから読む（技術方針 2.3）。描画が読む値は、
// 全部ここに入れる。入れ忘れると、変えても画面に出ない（教訓 5.35）。
//
// 比べるのは参照（`===`）。ストアは値を丸ごと差し替えるので、参照が同じなら中身も同じ。

/** 監視に使う選択の値。 */
export interface RedrawWatchSelection {
  readonly activeFeature: unknown;
  readonly vertexIds: unknown;
  readonly vertexOwner: unknown;
  readonly transient: unknown;
}

/** 監視する値。中身は見ずに比べるだけなので `unknown` にしてある。 */
export interface RedrawWatchInput {
  readonly domain: unknown;
  readonly currentTime: unknown;
  /** 選択の全体。頂点の選択は `activeFeature` を変えないので、丸ごと見る。 */
  readonly selection: RedrawWatchSelection;
  readonly activeFeature: unknown;
  readonly mode: unknown;
  /** ツールによって編集ハンドルを描くかが変わる。 */
  readonly activeTool: unknown;
  readonly displayControl: unknown;
  /** FR-13 / K-6: グリッド表示のセッション限り上書き。上部バーのトグルが書き込む。 */
  readonly gridVisibleOverride: unknown;
  /** 赤道・0 度・180 度の強調表示。`gridStyle` が読む。 */
  readonly gridEmphasisVisible: unknown;
  /** 表示条件（FR-113）。 */
  readonly filter: unknown;
  readonly projectSettings: {
    readonly areaLabelOccupancyThreshold: unknown;
    readonly gridSpacingDeg: unknown;
    readonly gridColor: unknown;
    readonly gridOpacity: unknown;
    readonly gridEmphasisColor: unknown;
    readonly gridEmphasisOpacity: unknown;
    readonly gridVisible: unknown;
  };
  readonly appSettings: {
    /** 頂点の印の上限（FR-110）。 */
    readonly vertexMarkerCap: unknown;
    /** 面情報の名前を土地の形に合わせて大きく描くか（FR-86 / FR-110）。 */
    readonly fitNamesToArea: unknown;
  };
}

/** 監視対象の値を決まった順の配列で返す。描画処理が参照する値を追加したら、ここにも追加する。 */
export function redrawWatch(s: RedrawWatchInput): readonly unknown[] {
  return [
    s.domain,
    s.currentTime,
    s.selection,
    s.activeFeature,
    s.mode,
    s.activeTool,
    s.displayControl,
    s.gridVisibleOverride,
    s.gridEmphasisVisible,
    s.filter,
    s.projectSettings.areaLabelOccupancyThreshold,
    s.projectSettings.gridSpacingDeg,
    s.projectSettings.gridColor,
    s.projectSettings.gridOpacity,
    s.projectSettings.gridEmphasisColor,
    s.projectSettings.gridEmphasisOpacity,
    s.projectSettings.gridVisible,
    s.appSettings.vertexMarkerCap,
    s.appSettings.fitNamesToArea,
  ];
}

/** どれかの値が変わったか。長さが違うときも、変わったと見なす。 */
export function redrawWatchChanged(
  prev: readonly unknown[],
  next: readonly unknown[],
): boolean {
  if (prev.length !== next.length) return true;
  for (let i = 0; i < next.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}
