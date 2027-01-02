// 時間軸の観測データの置き場。時間軸はここに値を置き、`window.__E2E__` へ登録するのは
// `ui/map/mount/observation.ts` が行う。

/** 歴史の帯の大きさと、計算の回数。 */
export interface AnchorLaneStats {
  /** レーンが描いている地物の id（選択が無ければ空文字）。 */
  readonly featureId: string;
  /** レーンの母数（選んでいる地物の歴史の錨の本数）。 */
  readonly anchorCount: number;
  /** いま表示範囲に入っている錨の本数。 */
  readonly inView: number;
  /** 軸の画素数（＝ 1 パス集計の配列の長さ）。 */
  readonly width: number;
  /** 件数 1 の列の数（菱形の印）。 */
  readonly markCount: number;
  /** 件数 2 以上の列の数（密度帯）。 */
  readonly denseCount: number;
  /** 描いた図形の数。幅の画素数を超えないこと。 */
  readonly shapeCount: number;
  /** いちばん混んでいる列の件数。 */
  readonly maxCount: number;
  /** 直近の再集計にかかった時間（ms）。受け入れ条件は 16ms 以内。 */
  readonly lastAggregateMs: number;
  /** 数え直した回数。再生中に増えないこと。 */
  readonly aggregateCount: number;
  /** 素材（系列を引いて正規化する側）を組み直した回数。選択が変わったときだけ増える。 */
  readonly sourceCount: number;
  /** 直近の素材づくりにかかった時間（ms）。 */
  readonly lastSourceMs: number;
  /** 直近の当たり判定にかかった時間（ms）。受け入れ条件は 1ms 以内。 */
  readonly lastHitTestMs: number;
  /** レーンの高さ（px）。窓が低いと 20px に縮む。 */
  readonly laneHeightPx: number;
}

/** レールの表示範囲（ズーム・スクロールの結果）。 */
export interface RailViewSnapshot {
  /** 表示範囲の左端の年。 */
  readonly minYear: number;
  /** 表示範囲の右端の年。 */
  readonly maxYear: number;
  /** 表示範囲の幅（日）。 */
  readonly spanDays: number;
  /** 軸の画素数。 */
  readonly pixelLength: number;
  /** いまの畳みの段（`rail-fold.ts` の識別子）。 */
  readonly fold: string;
  /** 現在時刻の年。 */
  readonly currentYear: number;
  /** 編集時刻バッジの文（「1200年 ｜ 錨を新しく作ります」）。 */
  readonly editTime: string;
}

/** 歴史の帯に描いた名前。canvas の中身は読めないので、ここから読む。 */
export interface AnchorLaneLabelSnapshot {
  /** 札の左端（レーンの左端からの px）。 */
  readonly x: number;
  /** 札の幅（測った文字の幅、px）。 */
  readonly width: number;
  /** 書いた名前。 */
  readonly text: string;
}

/** レールが提供する観測。 */
export interface RailObservation {
  readonly getAnchorLaneStats: () => AnchorLaneStats;
  readonly getAnchorMarkPositions: () => readonly number[];
  readonly getRailView: () => RailViewSnapshot;
  readonly getAnchorLaneLabels: () => readonly AnchorLaneLabelSnapshot[];
}

let published: RailObservation | null = null;

/** レールが自分の観測を登録する（アンマウントで null を渡して外す）。 */
export function publishRailObservation(observation: RailObservation | null): void {
  published = observation;
}

/** 観測フックが読む。まだレールが載っていなければ null。 */
export function readRailObservation(): RailObservation | null {
  return published;
}

/** レールが載っていないときに返す既定値（口そのものは常に生やす）。 */
export const ABSENT_LANE_STATS: AnchorLaneStats = {
  featureId: '',
  anchorCount: 0,
  inView: 0,
  width: 0,
  markCount: 0,
  denseCount: 0,
  shapeCount: 0,
  maxCount: 0,
  lastAggregateMs: 0,
  aggregateCount: 0,
  sourceCount: 0,
  lastSourceMs: 0,
  lastHitTestMs: 0,
  laneHeightPx: 0,
};

/** 同じく、レールが載っていないときの表示範囲。 */
export const ABSENT_RAIL_VIEW: RailViewSnapshot = {
  minYear: 0,
  maxYear: 0,
  spanDays: 0,
  pixelLength: 0,
  fold: '',
  currentYear: 0,
  editTime: '',
};
