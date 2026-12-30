// U19 の地物描画レイヤー（FR-17、FR-21、FR-71、FR-86、NFR 5.1、NFR 5.2）。
//
// 描画レイヤーの純粋関数群であり、選択した時間で評価済みの地物状態とカメラおよび表示領域から、
// `MapRenderer` 向けの宣言的な `DrawPrimitive` を生成する（技術方針 2.4、2.5）。
// ここには Canvas API を置かない。実際の描画は `canvas2d-renderer` にあり、
// このモジュールは「何を描くか」と「どのスタイルで描くか」だけを決める。
// これにより、判断ロジック全体を Canvas なしで Vitest から検証できる（教訓 5.41、NFR 5.8）。
// import の向きは render から domain への一方向のみであり、lint で強制している。
//
// 責務（仕様の「やること」）: 評価済みの状態、解決済みの派生形状（U08）、および絞り込み済みの視野外
// クリッピング候補集合（U10）を受け取って描画する。このモジュールは歴史の錨の評価（U16）、
// 集約地物の和集合形状の計算（U08）、空間インデックスの構築・保守（U10）、カメラの保持（U17）、
// 経度の折り返し（U05）、色の決定（FR-100/101）を行わない。
// それらの出力を利用するだけである（仕様の「やらないこと」「依存」）。
//
// このモジュールが守る不変条件:
// - 単一のサイズ源（教訓 §4、5.30）: 点の半径、線の幅、ラベルのフォントはいずれも画面座標の
//   定数として 1 つの `ScreenSizes` 値にまとめる。これにより、点・線・ラベルがそれぞれ別個にズーム
//   依存のサイズを持つことを防ぐ（FR-17）。面情報の塗りは地図と一緒に拡大縮小し、
//   外周線の幅だけを画面座標で固定する（開発ガイド §5.25。土地の形に合わせた面情報の名前も、
//   地図と一緒に拡大縮小する。
//   FR-17 の対象を明示されたもの以外に広げない）。
// - 穴の透過と飛び地の独立（FR-21）: 面情報は領土・穴・飛び地のすべてを含む 1 つの
//   `PolygonShapePrimitive` として出力する。レンダラーの even-odd 塗りで、穴を透過にし、
//   飛び地を単一の塗り色で人工的な接続線なしに独立させて描く。
//   選択状態が変えるのは塗りと線の色（`selectedColor`）だけで、リング構造は変えない（教訓 5.25）。
//   通常表示もハイライト表示も同じ形状解決の結果を使う（教訓 5.29）。
// - 単一の形状源（教訓 5.29）: 渡された `GeoMultiPolygon`（末端地物自身の形状であっても、
//   U08 が導出した集約地物の和集合であっても同じ）を、塗り・外周線・ラベルの配置基準および占有
//   率のすべてに使う。これにより、描画・当たり判定・ラベル位置がずれない。
// - 純粋性（受け入れ基準 6）: 地物と入力の値を変更しない。
//   面名の移動履歴（B907）を明示的に渡す場合にだけ、直前の画面の配置を参照して次の配置を記録する。

import { pointIconOf, pointSizeOf, DEFAULT_POINT_ICON, DEFAULT_POINT_SIZE, type PointAppearance } from '../domain/point-appearance';
import { LONGITUDE_PERIOD } from '../domain/geo/seam';
import { isDrawableLineVertexCount } from '../domain/feature';
import type { GeoMultiPolygon, GeoRing } from '../domain/geometry/types';
import {
  circlingLabelPoint,
  WORLD_RING_KIND,
  worldPieceOutline,
  type WorldArea,
} from '../domain/world-ring/world-ring';

import type { Camera, Viewport } from './camera';
import {
  centeredLabelsOverlap,
  labelWidthBoundPx,
  measureFixedLabel,
  wrappedHeightBoundPx,
  type MeasureLabel,
  type MeasuredLabel,
} from './label-extent';
import type {
  DrawPrimitive,
  LabelPrimitive,
  LinePrimitive,
  PlacedNamePrimitive,
  PointPrimitive,
  PolygonShapePrimitive,
  StrokeHalo,
  WorldShapeOutline,
} from './map-renderer';
import { DEFAULT_POINT_RADIUS_PX, pointMarkerRadiusPx } from './point-marker';
import { nameColors } from './name-color';
import { cappedName, namePlacementBounds, nameRelocationLand, placedNamesOverlap, type PlacedName } from './name-placement';
import { glyphSeatFitsAt, mayHaveVisibleNameLand, nameFitsView, visibleGlyphSeat, visibleNameSeat, type NameBox } from './visible-area-name';
import { glyphWidth, isBlankName } from './name-lines';
import { fixedNameHalfVisible, placedNameHalfVisible } from './name-visibility';
import { panNameSeat, type NameRelocationSession, type NameSeat } from './name-pan-seat';
import { visibleLengthPx, visibleRingAreaPx, type WorldRect } from './visible-extent';
import type { WorldPoint } from './vtransform';
import { MAX_WRAP_REPLICAS, screenToWorld, toWorldPoint } from './vtransform';

// --- 単一の画面サイズ源（FR-17 / 教訓 5.30） --------------------------------

/**
 * 画面座標で固定するすべてのサイズを保持する 1 か所（FR-17）。レンダラーはこれらをズーム
 * 倍率によらず一定に保つ。点の半径、折れ線および外周線の幅、すべてのラベルのフォントはいずれも CSS
 * px で表し、`camera.zoom` は掛けない。1 つの値を共有することで、種別ごとのずれを防ぐ（教訓 5.30
 * 過少共有の戒め）。
 */
export interface ScreenSizes {
  /** 点マーカーの半径（CSS px、FR-17 / FR-18）。 */
  readonly pointRadiusPx: number;
  /** 折れ線および面情報の外周線の幅（CSS px、FR-17 / FR-19）。 */
  readonly strokeWidthPx: number;
  /** ラベルのフォントサイズ（CSS px、FR-17 / FR-86）。 */
  readonly labelFontPx: number;
}

export const DEFAULT_SCREEN_SIZES: ScreenSizes = {
  pointRadiusPx: DEFAULT_POINT_RADIUS_PX,
  strokeWidthPx: 1.5,
  labelFontPx: 12,
};

// --- 種別ごとのラベル表示しきい値（FR-86） ----------------------------------
//
// ラベルの表示条件は、意図的に 1 つの共通述語へまとめていない。
// 点（最小ズーム倍率）、線（可視長）、面（リング占有率）の 3 種別で条件が本質的に異なるため
// （FR-86）、述語を 3 つに分けている（教訓 5.30 過剰共有の戒め）。
// 共有するのは上のサイズだけであり、表示条件は共有しない。

/**
 * ラベル描画を判定するしきい値。すべてプロジェクト設定に由来する（FR-86 / FR-109）。
 * 各値は境界を含む下限であり、しきい値以上ならラベルを表示し、未満なら隠す（受け入れ基準 4、
 * 境界を含む）。
 */
export interface LabelThresholds {
  /**
   * `camera.zoom >= pointMinZoom` のときに点情報のラベルを表示する（FR-86 点＝最小ズーム倍率）。
   */
  readonly pointMinZoom: number;
  /** 画面に入っている部分の長さがこの px 以上のときに線情報のラベルを表示する（FR-86 線＝可視長）。 */
  readonly lineMinVisibleLengthPx: number;
  /**
   * リングの画面占有率（画面に入っている部分の面積 ÷ 表示領域の面積）がこの値以上のときに面情報の
   * リングのラベルを表示する（FR-86 / FR-109 面占有率閾値）。
   */
  readonly areaMinOccupancy: number;
}

export const DEFAULT_LABEL_THRESHOLDS: LabelThresholds = {
  pointMinZoom: 2,
  lineMinVisibleLengthPx: 40,
  areaMinOccupancy: 0.01,
};

// --- 評価済み入力（レンダラー非依存の契約、教訓 5.33） ----------------------
//
// 描画レイヤーは U16 の地物の内部構造へ立ち入らない。代わりに、存在する各地物について評価済みかつ
// スタイル解決済みの描画項目を受け取る。時間評価（どの歴史の錨が有効か、存在するか）は呼び出し側の
// 上流（U16）で完了している。選択した時間に存在しない地物は、この一覧にそもそも含まれない
// （受け入れ基準 1: 非存在は描画コマンドに現れない）。集約地物の派生形状も上流の U08 の単一の解決
// 処理で算出済みであり（教訓 5.29）、単純な `GeoMultiPolygon` として届く。
// このモジュールは和集合を一切計算しない。

/** 1 つの地物に対して解決済みの表示スタイル（色は FR-100/101 で決定済み）。 */
export interface FeatureStyle {
  /** 通常の塗り、点、および外周線の基本色。 */
  readonly fill: string;
  /** 面情報の外周線（境界）の色、および線情報の線の色と点情報の外周の線色。 */
  readonly stroke: string;
  /** 選択時に代わりに使用する色（FR-82）。構造は変更しない。 */
  readonly selectedColor: string;
}

/** 選択した時間における評価済みの点情報（FR-18）。 */
export interface EvaluatedPoint extends PointAppearance {
  readonly kind: 'point';
  readonly id: string;
  readonly at: WorldPoint;
  readonly style: FeatureStyle;
  /** ラベル文字列。空文字列のときは、しきい値を満たしてもラベルを描画しない。 */
  readonly label: string;
  readonly selected: boolean;
}

/** 選択した時間における評価済みの線情報（FR-19）。 */
export interface EvaluatedLine {
  readonly kind: 'line';
  readonly id: string;
  /** 世界座標の頂点列（U05 による経度を連続した値に直す処理は上流で適用済み）。 */
  readonly points: readonly WorldPoint[];
  readonly style: FeatureStyle;
  readonly label: string;
  readonly selected: boolean;
}

/** 地物の名前。 */
type NamePrimitive = LabelPrimitive | PlacedNamePrimitive;

/** 選んだ地物から見た役割。選んだ面の輪郭に白い線を敷くときと、重なる名前のどれを残すかを決めるときに使う。 */
export const SELECTION_ROLE = {
  Selected: 'selected',
  Ancestor: 'ancestor',
  Descendant: 'descendant',
} as const;

export type SelectionRole = (typeof SELECTION_ROLE)[keyof typeof SELECTION_ROLE];

/**
 * 選択した時間における評価済みの面情報（末端地物または集約地物、FR-20 / FR-35）。`shape` は
 * 解決済みの 1 つの形状である（教訓 5.29）。末端地物では自身のリングであり、集約地物では U08 で
 * 求めた和集合である（互いに離れた複数の領域からなる場合がある。教訓 5.1。1 つも落とさずここに
 * 含める）。各要素は `[領土リング, ...穴リング]` の形をとり、飛び地は独立した要素（別の領土リング）
 * になる。
 */
export interface EvaluatedArea {
  readonly kind: 'area';
  readonly id: string;
  readonly shape: GeoMultiPolygon;
  /**
   * 世界を一周する輪を持つ面だけにある、本当の土地。塗り・輪郭線・名前の位置はこちらで決め、`shape`（1 周分だけ
   * 展開した輪。片の並びは同じ）は範囲と画面占有率に使う。
   */
  readonly world?: WorldArea;
  readonly style: FeatureStyle;
  readonly label: string;
  /** 選択の色で描くか。強調された地物でも真になるので、選んだ地物かどうかは {@link selectionRole} で見る。 */
  readonly selected: boolean;
  /** 選んだ地物と、その上位領域・下位領域にだけある。 */
  readonly selectionRole?: SelectionRole;
}

export type EvaluatedFeature = EvaluatedPoint | EvaluatedLine | EvaluatedArea;

// --- 表示領域と世界座標矩形の変換（視野外クリッピング、NFR 5.1） ------------

/**
 * 共通の座標変換を使って求めた、表示領域がいま覆っている世界座標の矩形。
 * クリッピング対象と画面表示を完全に一致させるための処理である（教訓 5.29）。
 * 画面の四隅を世界座標へ戻し、その最小値と最大値を取る。
 * 表示領域やカメラがつぶれているか不正な場合は、まだ計測が終わっていないフレームでも描画できるよう
 * 世界全体を返す。
 *
 * 注意: これは連続した経度上の単一の複製に対する矩形である。
 * 日付変更線をまたぐ ±360° の複製は、レンダラーの描画ループと、上流の U10 に対する問い合わせ範囲の
 * 拡張で扱う（仕様の「視野外クリッピング」: ラップ複製も問い合わせ対象）。
 * このモジュールは実際に覆われている範囲そのものとクリッピングし、残りの周回分はレンダラーが並べて
 * 描画する。
 */
export function viewportWorldRect(camera: Camera, viewport: Viewport): WorldRect {
  if (
    !Number.isFinite(viewport.widthCss) ||
    !Number.isFinite(viewport.heightCss) ||
    viewport.widthCss <= 0 ||
    viewport.heightCss <= 0 ||
    !Number.isFinite(camera.zoom) ||
    camera.zoom <= 0
  ) {
    return { minLon: -180, minLat: -90, maxLon: 180, maxLat: 90 };
  }
  const tl = screenToWorld({ x: 0, y: 0 }, camera, viewport);
  const br = screenToWorld({ x: viewport.widthCss, y: viewport.heightCss }, camera, viewport);
  return {
    minLon: Math.min(tl.lon, br.lon),
    maxLon: Math.max(tl.lon, br.lon),
    minLat: Math.min(tl.lat, br.lat),
    maxLat: Math.max(tl.lat, br.lat),
  };
}

/** `a` と `b` が重なるか境界で接するとき（境界を含む）に true を返す。 */
export function worldRectsIntersect(a: WorldRect, b: WorldRect): boolean {
  return a.minLon <= b.maxLon && a.maxLon >= b.minLon && a.minLat <= b.maxLat && a.maxLat >= b.minLat;
}

/**
 * 周回を考慮した矩形の交差判定（FR-07 端ラップ表示）。緯度はそのまま判定し、
 * 経度は `view` の範囲に入り得る `a` のすべての ±360° 複製に対して判定する。
 * これはレンダラー（`canvas2d-renderer`）の `wrapTurnsForLonSpan` の周回ループに対応する。
 * レンダラーは地物の +360°·k の複製が画面に入る位置に描画するため、世界 1 周分を超えて平行移動した
 * 表示領域（たとえば経度範囲 `[180, 540]`）では、元の外接矩形（経度 0）が外にあっても複製が
 * 見えている地物をクリッピングで残す必要がある。これが無いと、世界 1 周を超えて移動したときに画面
 * 内の地物が消えていた（Codex high #1）。
 *
 * 浮動小数点の誤差累積を避けるため、周回ごとのループを使わず閉形式で計算する
 * （`wrapTurnsForLonSpan` と同じ方針）。複製 `[a.minLon + k·360, a.maxLon + k·360]` がある整数 `k`
 * で `[view.minLon, view.maxLon]` と重なるのは、表示領域に届く最小の `k` でずらした区間が
 * 重なるときだけである。そのため、`a.maxLon` を `view.minLon` 以上まで押し上げる最小の `k` を求め、
 * ずらした `a.minLon` が `view.maxLon` を超えていないかを検査する。純粋関数。
 *
 * つぶれた境界での「クリッピング ⊇ 描画」の保証（M1 root fix）: 上の閉形式は任意の整数 `k` で交差を
 * 報告するが、レンダラーが実際に描くのは `wrapTurnsForLonSpan` が列挙する周回だけである。
 * そして `wrapTurnsForLonSpan` は、周回の範囲の両端の差が `MAX_WRAP_REPLICAS` 以上になるか、
 * 境界が安全整数の精度を超えた時点で、元の位置 `[0]` だけに縮退する（そのまま `t += 1` のループを
 * 回すと停止しなくなるかメモリを過剰に確保するため）。その異常な境界では、レンダラーが決して
 * 描画しない `k ≠ 0` の複製だけが交差する地物を、閉形式のクリッピングが残してしまい、
 * 「クリッピングでは残したが描画されない」という不整合が起きる。
 * これは `wrapTurnsForLonSpan` が守っている不変条件（教訓 5.29 単一真実源）に反する。
 * そのためここでも同じ縮退判定を行い、描画側が `[0]` に縮退する条件ではクリッピング側も元の位置の
 * 複製（`a` 自身と `view`）だけを判定し、両者を一致させる。
 */
export function worldRectIntersectsViewWrapped(a: WorldRect, view: WorldRect): boolean {
  // 緯度は周回させないため、最初に範囲外を除外してよくあるケースを高速に処理する。
  if (a.minLat > view.maxLat || a.maxLat < view.minLat) return false;
  // この内容範囲と表示領域に対して、レンダラーが列挙するはずの境界を含む周回範囲
  // （`wrapTurnsForLonSpan` と同じ計算式）。つぶれた境界での縮退判定にだけ使い、
  // 実際の交差判定には下の O(1) の式を使う。
  const minTurn = Math.ceil((view.minLon - a.maxLon) / LONGITUDE_PERIOD);
  const maxTurn = Math.floor((view.maxLon - a.minLon) / LONGITUDE_PERIOD);
  if (
    !Number.isSafeInteger(minTurn) ||
    !Number.isSafeInteger(maxTurn) ||
    maxTurn - minTurn >= MAX_WRAP_REPLICAS
  ) {
    // 描画が周回 `[0]` に縮退するため、元の位置の複製が見えている場合だけ残す。
    return worldRectsIntersect(a, view);
  }
  // `(a.maxLon + k·360) >= view.minLon` を満たす最小の整数 `k`。
  // 右端が表示領域の左端に届く最初の複製を表す。
  const k = Math.ceil((view.minLon - a.maxLon) / LONGITUDE_PERIOD);
  const shiftedMinLon = a.minLon + k * LONGITUDE_PERIOD;
  // その複製の左端が表示領域の右端を超えていなければ重なっている。
  return shiftedMinLon <= view.maxLon;
}

/** 点の外接矩形。幅と高さは 0 だが、共通のクリッピング処理に通すために使う。 */
export function pointRect(at: WorldPoint): WorldRect {
  return { minLon: at.lon, maxLon: at.lon, minLat: at.lat, maxLat: at.lat };
}

// --- 外接矩形のキャッシュ（bughunt3 #low: 毎フレームの再計算） --------------
//
// `featureIntersectsViewport` は `selectVisibleFeatures` から毎フレーム、すべての地物に対して
// 呼ばれる。面情報ではすべての要素・すべてのリング・すべての頂点（三重ループ）を、
// 線情報ではすべての頂点を走査するが、次のドメイン変更で地物が作り直されるまで形状は不変である。
// 外接矩形は形状に対する純粋関数なので、形状オブジェクトの参照をキーにして `WeakMap` に
// キャッシュする。複数フレームで同じ `shape` / `points` 配列が残っている間は O(1) で
// キャッシュに当たり、ドメイン変更で地物が作り直されると新しい配列参照になってキャッシュを外れ、
// 1 回だけ再計算される。純粋性は保たれ（同じ入力から同じ出力）、読み取り専用の `EvaluatedArea` /
// `EvaluatedLine` 型も変更しない。`WeakMap` を使うため、生存集合から外れた地物はキャッシュされた
// 矩形ごとガベージコレクションされる（無制限に増えない、教訓 5.18 absence-not-leak）。
// `undefined`（空の形状）も有効なキャッシュ結果であるため、`undefined` のまま保存し、
// `.has` で「キャッシュに未登録」と区別する。
const shapeRectCache = new WeakMap<GeoMultiPolygon, WorldRect | undefined>();
const pointsRectCache = new WeakMap<readonly WorldPoint[], WorldRect | undefined>();

/** 頂点列の外接矩形。空のときは `undefined` を返す（教訓 5.18）。 */
export function pointsRect(points: readonly WorldPoint[]): WorldRect | undefined {
  if (pointsRectCache.has(points)) return pointsRectCache.get(points);
  const r = computePointsRect(points);
  pointsRectCache.set(points, r);
  return r;
}

function computePointsRect(points: readonly WorldPoint[]): WorldRect | undefined {
  let r: WorldRect | undefined;
  for (const p of points) {
    r =
      r === undefined
        ? { minLon: p.lon, maxLon: p.lon, minLat: p.lat, maxLat: p.lat }
        : {
            minLon: Math.min(r.minLon, p.lon),
            maxLon: Math.max(r.maxLon, p.lon),
            minLat: Math.min(r.minLat, p.lat),
            maxLat: Math.max(r.maxLat, p.lat),
          };
  }
  return r;
}

/** マルチポリゴン（すべてのリング）の外接矩形。空のときは `undefined` を返す。 */
export function shapeRect(shape: GeoMultiPolygon): WorldRect | undefined {
  if (shapeRectCache.has(shape)) return shapeRectCache.get(shape);
  const r = computeShapeRect(shape);
  shapeRectCache.set(shape, r);
  return r;
}

function computeShapeRect(shape: GeoMultiPolygon): WorldRect | undefined {
  let r: WorldRect | undefined;
  for (const piece of shape) {
    for (const ring of piece) {
      for (const c of ring) {
        r =
          r === undefined
            ? { minLon: c.lon, maxLon: c.lon, minLat: c.lat, maxLat: c.lat }
            : {
                minLon: Math.min(r.minLon, c.lon),
                maxLon: Math.max(r.maxLon, c.lon),
                minLat: Math.min(r.minLat, c.lat),
                maxLat: Math.max(r.maxLat, c.lat),
              };
      }
    }
  }
  return r;
}

/**
 * 評価済み地物の形状が表示領域の矩形と交差するかどうかを返す（視野外クリッピング、受け入れ基準 5 /
 * 教訓 5.3 操作対象は表示状態に限定）。形状を持たない地物（空の線情報・空の面情報）は
 * 表示対象にしない（教訓 5.18: クラッシュさせず、無いものとして扱う）。集約地物の派生形状は、U08
 * での解決後の外接矩形でクリッピングする（仕様の「視野外クリッピング」: 集約は U08 解決後の
 * bbox）。
 */
export function featureIntersectsViewport(feature: EvaluatedFeature, view: WorldRect): boolean {
  switch (feature.kind) {
    case 'point':
      return worldRectIntersectsViewWrapped(pointRect(feature.at), view);
    case 'line': {
      const r = pointsRect(feature.points);
      return r !== undefined && worldRectIntersectsViewWrapped(r, view);
    }
    case 'area': {
      const r = shapeRect(feature.shape);
      return r !== undefined && worldRectIntersectsViewWrapped(r, view);
    }
    default:
      return assertNeverFeature(feature);
  }
}

/**
 * クリッピング用の `WorldRect` を、現在のズーム倍率で世界座標の度数に換算した画面座標の余白分だけ
 * 広げる（Codex medium #4）。元の表示領域の矩形はピクセル中心の範囲そのものであるため、
 * `pointRadiusPx` の点、`strokeWidthPx` の線、または数 px はみ出して描画されるラベルは一部が
 * 見えていてもクリッピングされて突然消える可能性がある。画面固定で描画される要素の最大の半幅（点の
 * 半径、線幅の半分、およびラベル用の小さな余裕）をズーム倍率で割った分だけ矩形を広げ、境界をまたぐ
 * 地物が完全に画面外へ出るまで描画されるようにする。純粋関数であり、`zoom <= 0` のときは
 * 矩形をそのまま返す（不正なフレームは上流で扱う）。
 */
export function inflateViewRect(
  view: WorldRect,
  sizes: ScreenSizes,
  zoom: number,
): WorldRect {
  if (!Number.isFinite(zoom) || zoom <= 0) return view;
  // いずれかの地物が基準点からはみ出して描画される可能性がある、画面固定の最大の半幅。点の半径、
  // 線幅の半分、および画面端のすぐ外側に基準点があるラベルを落とさないための大まかなラベル幅の
  // 余裕を含める（FR-86 ラベル境界）。
  const LABEL_BOUND_PX = 64;
  const marginPx = Math.max(
    sizes.pointRadiusPx,
    sizes.strokeWidthPx / 2,
    LABEL_BOUND_PX,
  );
  const marginDeg = marginPx / zoom;
  return {
    minLon: view.minLon - marginDeg,
    maxLon: view.maxLon + marginDeg,
    minLat: view.minLat - marginDeg,
    maxLat: view.maxLat + marginDeg,
  };
}

// --- LOD（詳細度制御、NFR 5.1 / R1） ----------------------------------------

/**
 * ズーム倍率に対する LOD レベル。値が大きいほど詳細になる。
 * レベルが変えるのは簡略化の許容値だけであり、位相構造は変えない。
 * 穴は穴のまま、飛び地は独立した要素のまま保ち、集約地物の要素同士を統合することもない（仕様の
 * 「LOD」: 正しさを壊さない）。
 */
export const LOD_LEVEL = {
  Coarse: 0,
  Medium: 1,
  Full: 2,
} as const;

export type LodLevel = (typeof LOD_LEVEL)[keyof typeof LOD_LEVEL];

/**
 * ズーム倍率（度あたりの CSS px）から LOD レベルを決める。
 * 縮小表示（ズーム値が小さい）ほど粗くなる。しきい値は意図的に単純な定数にしており、
 * 計測用ハーネスがレベル間のコスト差を測る（受け入れ基準 5）。純粋関数。
 */
export function lodLevelForZoom(zoom: number): LodLevel {
  if (!Number.isFinite(zoom) || zoom <= 2) return LOD_LEVEL.Coarse;
  if (zoom <= 16) return LOD_LEVEL.Medium;
  return LOD_LEVEL.Full;
}

/**
 * LOD レベルに対応する頂点簡略化の許容値（単位は度）。縮小表示ではこの値より近い頂点
 * 同士がまとめられる（頂点列簡略化）。`Full` の `0` は簡略化しないことを意味する。純粋関数。
 */
export function lodToleranceDeg(level: LodLevel): number {
  switch (level) {
    case LOD_LEVEL.Coarse:
      return 2;
    case LOD_LEVEL.Medium:
      return 0.25;
    case LOD_LEVEL.Full:
      return 0;
    default:
      return 0;
  }
}

/**
 * `toleranceDeg` より近い連続頂点を間引いてリングを簡略化する。
 * Douglas-Peucker ではなく線形時間で済む簡易な放射距離の間引きである。
 *
 * 契約（Codex medium #3 で修正）: 先頭頂点（`ring[0]`）と末尾頂点（`ring[ring.length - 1]`）は必ず
 * 強制的に残し、距離判定の当たり方にかかわらずリングの始点とクロージング線を保持する。
 * 末尾頂点を明示的に残さないと、直前の保持頂点との距離判定を通ったときだけ末尾が残り、
 * クロージング線がずれることがあった。入力が元々 3 点未満でない限り、リングが 3 点未満に
 * 縮むことはない。
 *
 * 範囲と制約（Codex medium #3）: これはリングごとの放射距離による間引きであり、
 * 位相を保持する簡略化ではない。`Coarse` の許容値で凹型や穴付きのポリゴンを大きく簡略化したときに、
 * 自己交差が発生しないことは保証されない。外周と穴は独立して簡略化される。
 * この割り切りは意図的なものである。`Coarse` レベルは大きく縮小した表示でのみ使われるためそのような
 * 崩れは 1 ピクセル未満に収まり、影響も {@link lodToleranceDeg} の小さな許容値で抑えられる。
 * 完全な位相保持の簡略化は範囲外とする（LOD の設計そのものを変えることになるため）。
 *
 * 許容値が `0` のときは入力リングをそのまま返す（Full LOD）。
 * 純粋関数であり、新しい配列を返して入力を変更しない（受け入れ基準 6）。
 */
export function simplifyRing(ring: GeoRing, toleranceDeg: number): GeoRing {
  if (toleranceDeg <= 0 || ring.length <= 3) return ring;
  const tol2 = toleranceDeg * toleranceDeg;
  const first = ring[0]!;
  const lastIndex = ring.length - 1;
  const last = ring[lastIndex]!;
  const kept: GeoRing[number][] = [first];
  let anchor = first;
  // 内側の頂点だけを走査する。閉じる線を必ず保つため、末尾頂点はループの後で強制的に追加する（上の
  // 仕様を参照）。
  for (let i = 1; i < lastIndex; i += 1) {
    const c = ring[i]!;
    const dlon = c.lon - anchor.lon;
    const dlat = c.lat - anchor.lat;
    if (dlon * dlon + dlat * dlat >= tol2) {
      kept.push(c);
      anchor = c;
    }
  }
  kept.push(last);
  // 元のリングが三角形以上であれば、元のリングを返して少なくとも三角形を維持する。
  if (kept.length < 3 && ring.length >= 3) {
    return ring;
  }
  return kept;
}

// --- ラベル表示の判定（種別ごと、FR-86） ------------------------------------

/** 点情報のラベルは、ズーム率が設定された最小値以上のときに限り表示する（FR-86、境界を含む）。 */
export function pointLabelVisible(zoom: number, thresholds: LabelThresholds): boolean {
  return zoom >= thresholds.pointMinZoom;
}

/** 線情報のラベルは、画面に入っている部分の長さがしきい値以上のときに限り表示する（FR-86、境界を含む）。 */
export function lineLabelVisible(
  points: readonly WorldPoint[],
  camera: Camera,
  viewport: Viewport,
  thresholds: LabelThresholds,
): boolean {
  const bounds = pointsRect(points);
  return bounds !== undefined && visibleLengthPx(points, bounds, camera, viewport) >= thresholds.lineMinVisibleLengthPx;
}

/**
 * リングの画面占有率を返す純粋関数（FR-86 / FR-109）。画面に入っている部分の面積を表示領域の面積で割って求める。
 * 表示領域の面積が 0 以下のときは 0 を返す。
 */
export function ringOccupancy(
  ring: readonly WorldPoint[],
  camera: Camera,
  viewport: Viewport,
): number {
  const vpArea = viewport.widthCss * viewport.heightCss;
  const bounds = pointsRect(ring);
  if (!Number.isFinite(vpArea) || vpArea <= 0 || bounds === undefined) return 0;
  return visibleRingAreaPx(ring, bounds, camera, viewport) / vpArea;
}

/** 面情報のリングのラベルは、画面占有率がしきい値以上のときに限り表示する（FR-86、境界を含む）。 */
export function areaRingLabelVisible(
  ring: readonly WorldPoint[],
  camera: Camera,
  viewport: Viewport,
  thresholds: LabelThresholds,
): boolean {
  // 縮小した地図では、名前を出さない小さなリングが大半である。外接矩形の全体でもしきい値に届かなければ、頂点を
  // 走査しない。
  const bounds = pointsRect(ring);
  if (bounds === undefined) return thresholds.areaMinOccupancy <= 0;
  const boundsPx = (bounds.maxLon - bounds.minLon) * (bounds.maxLat - bounds.minLat) * camera.zoom ** 2;
  if (boundsPx < thresholds.areaMinOccupancy * viewport.widthCss * viewport.heightCss) return false;
  return ringOccupancy(ring, camera, viewport) >= thresholds.areaMinOccupancy;
}

// --- ラベルの基準位置（重心） -----------------------------------------------

/**
 * リングの世界座標での重心（頂点の平均。空のリングでも有限の値）を返す。
 * ラベルの基準位置として使う。
 */
export function ringCentroid(ring: GeoRing): WorldPoint {
  if (ring.length === 0) return { lon: 0, lat: 0 };
  let lon = 0;
  let lat = 0;
  for (const c of ring) {
    lon += c.lon;
    lat += c.lat;
  }
  return { lon: lon / ring.length, lat: lat / ring.length };
}

// --- 描画バッチの構築（唯一の入り口） ---------------------------------------

/** {@link buildFeaturePrimitives} に渡す、フレームごとの共通入力をまとめたオプション。 */
export interface BuildOptions {
  /** 一定の大きさで書く名前を、描くときと同じフォントで測る。省くと字幅から見積もる。 */
  readonly measureLabel?: MeasureLabel | undefined;
  readonly camera: Camera;
  readonly viewport: Viewport;
  readonly sizes: ScreenSizes;
  readonly thresholds: LabelThresholds;
  /**
   * true のとき、形状が表示領域と交差する地物だけを描画する（ビュークリッピング有効）。
   * false のときは渡されたすべての地物を描画する（ビュークリッピング無効）。
   * テストハーネスで処理コストの差を計測するための指定である（受け入れ基準 5）。既定値は true。
   */
  readonly clip?: boolean;
  /**
   * true のとき、ズーム率に応じて LOD による頂点の簡略化を適用する。
   * false のときは簡略化せずに描画する（LOD 無効）。テストハーネスでの比較計測用である
   * （受け入れ基準 5）。既定値は true。
   */
  readonly lod?: boolean;
  /**
   * 面情報の名前を、土地の形に合わせて大きく描くときの置き方を返す関数。無ければ、領土リングのまん中に同じ大きさで
   * 描く。字が `minFontDeg`（度）に届かないときと、まだ決まっていないときは null を返す。
   */
  readonly placeAreaName?: (area: EvaluatedArea, minFontDeg: number) => PlacedName | null;
  /** 地図ホストごとの直前の面名の移動履歴。省けば各画面を独立に組み立てる。 */
  readonly nameRelocations?: NameRelocationSession;
}

/** 土地の形に合わせた名前の、字の大きさの下限と上限（CSS px）。下限より小さい名前は描かない。 */
const PLACED_NAME_MIN_FONT_PX = 11;
const PLACED_NAME_MAX_FONT_PX = 110;

/**
 * 地物の現在の描画色を返す（FR-82）。選択中なら `selectedColor`、そうでなければ `fill` を返す。
 *
 * 「実際に塗られる色」の単一の真実源として公開している（教訓 5.29）。
 * E2E の描画フックが `style.fill` をそのまま返す作りでは、描画色が `selectedColor` に変わる不具合を
 * 検知できないため、観測側も同じ規則を読む必要がある。
 */
export function activeColor(style: FeatureStyle, selected: boolean): string {
  return selected ? style.selectedColor : style.fill;
}

/**
 * 選択中の面の輪郭。塗りの色替えだけでは、下絵や隣の面と近い色のときに見分けにくいので、線を太くし、下に
 * 白い線を敷く。色はデータなので変えない。幅は CSS px。
 */
const SELECTED_STROKE_EXTRA_PX = 1;
const SELECTED_STROKE_HALO: StrokeHalo = { color: 'rgba(255, 255, 255, 0.9)', widthPx: 5.5 };

/**
 * 地物の名前の文字色と縁取り色。面情報・線情報・点情報で共通にする。
 * 地物と同じ色にすると、面の上（HB3-26）でも海や同色の面の上（B595）でも読めないため、
 * 濃い文字に明るい縁取りを付ける。縁取りは描画側が文字の下に描く。
 */
const LABEL_FILL = '#1a1a1a';
const LABEL_HALO = 'rgba(255, 255, 255, 0.9)';

/**
 * 点の印の縁から名前までの間隔（CSS px）。選択した頂点を囲むリング（`edit-handles-layer.ts`）の
 * 外側に配置する。
 */
const POINT_LABEL_GAP_PX = 6;

/** 点の位置から名前の左端までの距離（CSS px）。 */
function pointLabelOffsetPx(sizes: ScreenSizes, point?: PointAppearance): number {
  return pointMarkerRadiusPx(point?.pointSize, sizes.pointRadiusPx) + POINT_LABEL_GAP_PX;
}

function fixedName(
  text: string,
  opts: BuildOptions,
  measured: MeasuredLabel = (opts.measureLabel ?? measureFixedLabel)(text, opts.sizes.labelFontPx),
): Omit<LabelPrimitive, 'kind' | 'at'> {
  const fontPx = opts.sizes.labelFontPx;
  const { wrapped } = measured;
  return { text, fontPx, fill: LABEL_FILL, halo: LABEL_HALO, ...(wrapped && { wrapped }) };
}

/**
 * 1 つの点情報の描画要素を作成する。印と条件付きのラベルを、ラベルが上になるよう印、
 * ラベルの順に並べる。ラベルは文字列が空でなく、かつ点情報のラベル表示のしきい値を満たす場合だけ
 * 追加する（FR-86、受け入れ基準 4）。
 */
function buildPointPrimitives(
  f: EvaluatedPoint,
  opts: BuildOptions,
): DrawPrimitive[] {
  const fill = activeColor(f.style, f.selected);
  const icon = pointIconOf(f);
  const marker: PointPrimitive = {
    kind: 'point',
    at: f.at,
    radiusPx: pointMarkerRadiusPx(f.pointSize, opts.sizes.pointRadiusPx),
    ...(icon === DEFAULT_POINT_ICON && pointSizeOf(f) === DEFAULT_POINT_SIZE ? {} : { icon }),
    fill,
  };
  const out: DrawPrimitive[] = [marker];
  if (f.label !== '' && pointLabelVisible(opts.camera.zoom, opts.thresholds)) {
    out.push({
      kind: 'label',
      at: f.at,
      ...fixedName(f.label, opts),
      offsetPx: { x: pointLabelOffsetPx(opts.sizes, f), y: 0 },
      baseline: 'middle',
    } satisfies LabelPrimitive);
  }
  return out;
}

/** 1 つの線情報の描画要素（折れ線と条件付きのラベル）を作成する。 */
function buildLinePrimitives(f: EvaluatedLine, opts: BuildOptions): DrawPrimitive[] {
  // 線分を作るには 2 頂点以上が必要である（FR-19）。1 頂点のみのつぶれた線情報は描画しない。
  // 「2頂点未満は描かない」という規則はドメイン層の `isDrawableLineVertexCount` で一元定義している
  // （教訓 5.30）。描画ブリッジ（`committed-features`）および当たり判定と共有し、
  // 描画と判定の食い違いを防ぐ。
  if (!isDrawableLineVertexCount(f.points.length)) return [];
  const stroke = activeColor(f.style, f.selected);
  const line: LinePrimitive = {
    kind: 'line',
    points: f.points,
    widthPx: opts.sizes.strokeWidthPx,
    stroke,
  };
  const out: DrawPrimitive[] = [line];
  if (
    f.label !== '' &&
    lineLabelVisible(f.points, opts.camera, opts.viewport, opts.thresholds)
  ) {
    // 線情報のラベルは中央の頂点に配置する。
    const mid = f.points[Math.floor(f.points.length / 2)]!;
    out.push({
      kind: 'label',
      at: mid,
      ...fixedName(f.label, opts),
    } satisfies LabelPrimitive);
  }
  return out;
}

/**
 * ドメイン層の `GeoRing`（`WorldCoordinate[]`）をレンダラーの `WorldPoint[]` に変換する。
 * フィールド名は同じだが、レンダラーがドメイン層の座標型をインポートしないよう明示的に変換する
 * （教訓 5.33、偶然の構造一致に頼らない）。
 */
function ringToWorldPoints(ring: GeoRing): WorldPoint[] {
  return ring.map(toWorldPoint);
}

// --- リングから WorldPoint[] への変換キャッシュ（bughunt4 #4: lonSpanCache の無効化対策） 
//
// `buildAreaPrimitives` はこれまで毎フレーム、表示対象の面情報にある全リングで
// `ringToWorldPoints(simplifyRing(ring, tol))` を呼び、毎回新しい `WorldPoint[]` を確保していた。
// この配列がそのまま描画要素の `pieces` に入り、`canvas2d-renderer.ts` の `lonSpanCache` はその配列
// 参照をキーにしている。そのため毎フレームキャッシュが外れ、形状も LOD の許容誤差も変わっていない
// 単純なカメラ移動でも、`drawBatch` のたびに全リングの全頂点を走査する O(n) の無駄が生じていた。
//
// 対策として、変換後の `WorldPoint[]` を `(rawRing, toleranceDeg)` でキャッシュする。
// 外側の `WeakMap` のキーは不変な元の `GeoRing`（`types.ts` の
// `readonly WorldCoordinate[]`）である。ドメインが編集されない限り、表示パイプラインの
// `DisplayShapeCache` が同じ参照の解決済み形状をそのまま渡すため（`display-bridge.ts` /
// `resolve-display-shapes.ts`）、変更のないリングでは同じ `WorldPoint[]` 参照が再利用され
// `lonSpanCache` が当たる。ドメインが編集されると、不変な値オブジェクトと構造共有により新しいリング
// 配列が作られる。そのため `WeakMap` の項目は自然に置き換わり、手動の無効化も古いデータの残存も
// 起きない。不要になったリングはキャッシュ項目ごとガベージコレクションされる（教訓 5.18、
// 手動削除ではなく参照消失で回収する）。
//
// 簡略化の結果はズーム区分（`lodLevelForZoom` → `lodToleranceDeg`）で決まる許容誤差に依存する。
// リングだけをキーにすると、最大まで拡大したときに、粗いズーム用の詳細度の合わない配列が返される
// 誤りが起きる。そこで内側の `Map<number, WorldPoint[]>` のキーに許容誤差を使う。
// ズームが別の LOD 区分に移れば別の許容誤差になり、正しいキャッシュ配列が使われる。
// 同じ区分内の移動ではキャッシュが再利用される。許容誤差は少ない固定段階（0 / 0.25 /
// 2）のみなので、内側の `Map` が無限に増えることはない。
// キャッシュされる値は `ringToWorldPoints(simplifyRing(ring, tol))` と同一である。
const ringWorldPointsCache = new WeakMap<GeoRing, Map<number, WorldPoint[]>>();

/**
 * 元の `GeoRing` を LOD 許容誤差 `toleranceDeg` で変換した `WorldPoint[]` を返す。
 * `(ring, tolerance)` でキャッシュし、同じズーム区分で変更のないリングについては、
 * フレームをまたいで同じ配列参照を再利用できるようにする。これによりレンダラーの `lonSpanCache` が
 * ヒットする。返り値は `ringToWorldPoints(simplifyRing(ring, toleranceDeg))` と完全に同一である。
 */
function simplifiedRingWorldPoints(ring: GeoRing, toleranceDeg: number): WorldPoint[] {
  let byTol = ringWorldPointsCache.get(ring);
  if (byTol === undefined) {
    byTol = new Map();
    ringWorldPointsCache.set(ring, byTol);
  }
  const cached = byTol.get(toleranceDeg);
  if (cached !== undefined) return cached;
  const points = ringToWorldPoints(simplifyRing(ring, toleranceDeg));
  byTol.set(toleranceDeg, points);
  return points;
}

/**
 * {@link drawablePieces} のキャッシュ。キーは {@link ringWorldPointsCache} と同じく、
 * 形状の参照と許容誤差の組を使う。
 */
const drawablePiecesCache = new WeakMap<GeoMultiPolygon, Map<number, WorldPoint[][][]>>();

/**
 * 描画対象の片（許容誤差 `toleranceDeg` で簡略化したリングの組）を返す。
 * 描画可能なリングが 1 つもない片だけを取り除く。
 *
 * 変更のない形状には毎フレーム同じ配列参照を返す。描画側（`shape-layer`）はこの参照を見て「前の
 * フレームと同じ形」と判定し、描画結果を再利用する。形状が変われば参照も変わるため、
 * 古い形状は残らない。
 */
function drawablePieces(shape: GeoMultiPolygon, toleranceDeg: number): WorldPoint[][][] {
  let byTol = drawablePiecesCache.get(shape);
  if (byTol === undefined) {
    byTol = new Map();
    drawablePiecesCache.set(shape, byTol);
  }
  let pieces = byTol.get(toleranceDeg);
  if (pieces === undefined) {
    pieces = shape
      .map((piece) => piece.map((ring) => simplifiedRingWorldPoints(ring, toleranceDeg)))
      .filter((piece) => piece.some((ring) => ring.length >= 3));
    byTol.set(toleranceDeg, pieces);
  }
  return pieces;
}

/** 世界を一周する輪を持つ面の、描く形と名前の位置（片の順）。 */
interface WorldParts {
  readonly outline: WorldShapeOutline;
  readonly labelAt: readonly WorldPoint[];
}

/** {@link worldParts} のキャッシュ。変わらない面には毎フレーム同じ参照を返す（{@link drawablePieces} と同じ理由）。 */
const worldPartsCache = new WeakMap<WorldArea, Map<number, WorldParts>>();

/**
 * 世界を一周する輪を持つ面を、許容誤差 `toleranceDeg` で簡略化して描画用の形に変換する。塗りと枠線は同じ
 * 点を使う。海岸線は両端を残すので、周の境目は途切れない。極の線で切れた枠線は両端を残す必要があるため、
 * 簡略化しない。
 */
function worldParts(area: WorldArea, toleranceDeg: number): WorldParts {
  let byTol = worldPartsCache.get(area);
  if (byTol === undefined) {
    byTol = new Map();
    worldPartsCache.set(area, byTol);
  }
  const cached = byTol.get(toleranceDeg);
  if (cached !== undefined) return cached;
  const simple = (ring: GeoRing): WorldPoint[] => simplifiedRingWorldPoints(ring, toleranceDeg);
  const outlines = area.map(worldPieceOutline);
  const rings = outlines.flatMap((piece) =>
    piece.rings.map(({ points, lines }) => {
      const closed = lines.length === 1 && lines[0]!.closed;
      const drawn = closed ? simple(points) : ringToWorldPoints(points);
      return { drawn, lines: closed ? [{ points: drawn, closed }] : lines };
    }),
  );
  const parts: WorldParts = {
    outline: {
      bands: outlines.flatMap(({ bands }) =>
        bands.map((band) => ({ ...band, coast: simple(band.coast), to: typeof band.to === 'number' ? band.to : simple(band.to) })),
      ),
      rings: rings.map(({ drawn }) => drawn),
      lines: rings.flatMap(({ lines }) => lines),
    },
    labelAt: area.map((piece, i) =>
      piece.outer.kind === WORLD_RING_KIND.Circling
        ? circlingLabelPoint(piece)
        : ringCentroid(simple(outlines[i]!.rings[0]!.points)),
    ),
  };
  byTol.set(toleranceDeg, parts);
  return parts;
}

/**
 * 世界を一周する輪を持つ面を、簡略化せずに描画用の形に変換する。ツールの対象を強調表示するときに、面の塗りと
 * 同じ変換を使う。
 */
export function worldShapeOutline(area: WorldArea): WorldShapeOutline {
  return worldParts(area, 0).outline;
}

/**
 * 1 つの面情報の描画要素を作成する（FR-20 / FR-21 / FR-86）。
 * すべての領土・穴・飛び地を含む形状全体を、単一の塗り色と線色を持つ 1 つの `PolygonShapePrimitive`
 * にまとめる。これによりレンダラーの even-odd 塗りが穴の透過と飛び地の独立を扱い、
 * リングごとの色分けや接続線は不要になる。通常時と選択時で構造は同じで、色と輪郭の太さだけが異なる
 * （教訓 5.25 / 5.29）。
 *
 * 続いて領土リングごと（外周と各飛び地）に、画面占有率がしきい値以上のときに限りラベルを追加する
 * （FR-86 リング単位）。穴リングは除外領域なのでラベルを付けない。土地の形に合わせて描くときは、地物ごとに
 * 1 つの名前にし、字の大きさだけで出すかどうかを決める。
 * `lod` が有効な場合は、位相を保ったまま先に頂点を簡略化する。
 */
function buildAreaPrimitives(f: EvaluatedArea, opts: BuildOptions, visible: readonly EvaluatedFeature[]): DrawPrimitive[] {
  const useLod = opts.lod ?? true;
  const tol = useLod ? lodToleranceDeg(lodLevelForZoom(opts.camera.zoom)) : 0;
  // 一周する輪を持つ面の `pieces` は範囲だけに使う。簡略化で縮むと、画面の端の周を描き落とす。
  const pieces = drawablePieces(f.shape, f.world === undefined ? tol : 0);
  if (pieces.length === 0) return [];
  const world = f.world === undefined ? undefined : worldParts(f.world, tol);

  const color = activeColor(f.style, f.selected);
  // 強調された面にも付けると、どれを選んでいるのかが見分けられない。
  const picked = f.selectionRole === SELECTION_ROLE.Selected;
  const shapePrim: PolygonShapePrimitive = {
    kind: 'shape',
    pieces,
    ...(world === undefined ? {} : { world: world.outline }),
    fill: color,
    stroke: f.style.stroke,
    strokeWidthPx: opts.sizes.strokeWidthPx + (picked ? SELECTED_STROKE_EXTRA_PX : 0),
    ...(picked ? { strokeHalo: SELECTED_STROKE_HALO } : {}),
  };
  const out: DrawPrimitive[] = [shapePrim];

  if (f.label !== '' && opts.placeAreaName !== undefined) {
    const { zoom } = opts.camera;
    const name = opts.placeAreaName(f, PLACED_NAME_MIN_FONT_PX / zoom);
    if (name !== null && name.fontDeg * zoom >= PLACED_NAME_MIN_FONT_PX) {
      const fontPx = Math.min(PLACED_NAME_MAX_FONT_PX, name.fontDeg * zoom);
      const capped = cappedName(name, (name.fontDeg * zoom) / fontPx);
      const view = viewportWorldRect(opts.camera, opts.viewport);
      const boxAt = (px: number): NameBox => {
        const halo = Math.max(2, px / 14);
        return {
          left: capped.extent.left * px - halo, right: capped.extent.right * px + halo,
          top: capped.extent.top * px - halo, bottom: capped.extent.bottom * px + halo,
        };
      };
      let drawFont = fontPx;
      let at: WorldPoint | undefined;
      const key = `fitted:${f.id}`;
      const previous = opts.nameRelocations?.last(key, name, f.shape, f.world);
      const fraction = previous === undefined ? 0.5 : 0.6;
      if (!nameFitsView(capped.at, boxAt(fontPx), view, zoom) &&
        mayHaveVisibleNameLand(f.shape, view) && !placedNameHalfVisible(capped, fontPx, view, zoom, fraction)) {
        const occupiedMemo = new WeakMap<GeoRing, boolean>();
        const occupied = (ring: GeoRing): boolean => {
          const known = occupiedMemo.get(ring);
          if (known !== undefined) return known;
          const region = pointsRect(ring);
          // 表示対象の地物の外接矩形が交われば、別の土地が入っていないとは断定しない。
          const result = region === undefined || visible.some(other => other.id !== f.id && featureIntersectsViewport(other, region));
          occupiedMemo.set(ring, result);
          return result;
        };
        const landAt = (px: number) => nameRelocationLand(name, f.shape, f.world, zoom, px, occupied);
        const glyphsAt = (px: number) => {
          const halo = Math.max(2, px / 14);
          return capped.glyphs.filter(g => !isBlankName(g.text)).map(g => {
            const c = Math.abs(Math.cos(g.angle)), q = Math.abs(Math.sin(g.angle));
            const w = (c * glyphWidth(g.text) + q) * px / 2 + halo;
            const h = (q * glyphWidth(g.text) + c) * px / 2 + halo;
            return { x: g.x * px, y: g.y * px, box: { left: -w, right: w, top: -h, bottom: h } };
          });
        };

        let chosen: NameSeat | undefined;
        // 直前の大きさが入る間は保つ。同じ場所で一割を超えて大きくできるときだけ育てる。
        // 入らなくなった場所へ字を縮めて残さず、通常の探索へ任せる。
        if (previous !== undefined) {
          const fitsAtPrior = (px: number): boolean => {
            if (!nameFitsView(previous.at, boxAt(px), view, zoom)) return false;
            const land = landAt(px);
            const same = previous.zoom === zoom && previous.fontPx === px && previous.drawnName === capped &&
              previous.landShape === land.shape && previous.landWorld === land.world;
            return same || glyphSeatFitsAt(previous.at, boxAt(px), glyphsAt(px), view, zoom, land.shape, land.world);
          };
          const oldSize = previous.fontPx;
          if (oldSize <= fontPx && fitsAtPrior(oldSize)) {
            chosen = { at: previous.at, fontPx: oldSize };
            if (fontPx > oldSize * 1.1) {
              let best = oldSize;
              if (fitsAtPrior(fontPx)) best = fontPx;
              else {
                let high = fontPx;
                for (let i = 0; i < 5; i += 1) {
                  const px = (best + high) / 2;
                  if (fitsAtPrior(px)) best = px;
                  else high = px;
                }
              }
              if (best > oldSize * 1.1) chosen = { at: previous.at, fontPx: best };
            }
          }
        }
        if (chosen === undefined || chosen.fontPx < fontPx) {
          const land = landAt(fontPx);
          const ordinary = panNameSeat(capped, land.shape, land.world, zoom, view, fontPx, searchView => {
            let size = fontPx;
            let seat = visibleNameSeat(capped.at, boxAt(fontPx), searchView, zoom, land.shape, land.world);
            if (seat === undefined) {
              seat = visibleGlyphSeat(capped.at, boxAt(fontPx), glyphsAt(fontPx), searchView, zoom, land.shape, land.world);
            }
            // 小さい文字のための探索も、各サイズで太く見える穴を戻してから行う。
            if (seat === undefined && fontPx > PLACED_NAME_MIN_FONT_PX) {
              const min = PLACED_NAME_MIN_FONT_PX;
              const minLand = landAt(min);
              seat = visibleNameSeat(capped.at, boxAt(min), searchView, zoom, minLand.shape, minLand.world);
              if (seat !== undefined) {
                size = min;
                let high = fontPx;
                for (let i = 0; i < 5; i += 1) {
                  const px = (size + high) / 2;
                  const trialLand = landAt(px);
                  const candidate = visibleNameSeat(capped.at, boxAt(px), searchView, zoom, trialLand.shape, trialLand.world);
                  if (candidate === undefined) high = px;
                  else { seat = candidate; size = px; }
                }
              }
            }
            return seat === undefined ? undefined : { at: seat, fontPx: size };
          });
          // 名前が大きくなり始めたら、同じ座の履歴で小ささを固定しない。
          if (ordinary !== undefined && (chosen === undefined || ordinary.fontPx > chosen.fontPx * 1.25)) chosen = ordinary;
        }
        at = chosen?.at;
        drawFont = chosen?.fontPx ?? fontPx;
        if (chosen !== undefined && opts.nameRelocations !== undefined) {
          const land = landAt(chosen.fontPx);
          opts.nameRelocations.keep(key, { ...chosen, name, shape: f.shape, ...(f.world === undefined ? {} : { world: f.world }),
            zoom, drawnName: capped, landShape: land.shape, ...(land.world === undefined ? {} : { landWorld: land.world }) });
        }
      }
      out.push({
        kind: 'placedName',
        name: capped,
        ...(at === undefined ? {} : { at }),
        uncapped: name,
        fontPx: drawFont,
        ...nameColors(color, f.style.stroke),
      } satisfies PlacedNamePrimitive);
    }
  } else if (f.label !== '') {
    // 各片の先頭要素（インデックス 0）の領土リングごとに処理する。
    // 飛び地は独立した片であるため、外周と各飛び地に個別にラベルが付く（FR-86 リング単位、
    // 受け入れ基準 4）。
    for (const [i, piece] of pieces.entries()) {
      const territory = piece[0];
      if (territory === undefined || territory.length < 3) continue;
      if (areaRingLabelVisible(territory, opts.camera, opts.viewport, opts.thresholds)) {
        const preferred = world?.labelAt[i] ?? ringCentroid(territory);
        const measured = (opts.measureLabel ?? measureFixedLabel)(f.label, opts.sizes.labelFontPx);
        const name = fixedName(f.label, opts, measured);
        const { zoom } = opts.camera;
        const view = viewportWorldRect(opts.camera, opts.viewport);
        const width = measured.widthPx / 2;
        const height = (name.wrapped?.heightPx ?? name.fontPx) / 2;
        const halo = Math.max(2, name.fontPx / 5);
        const box: NameBox = { left: -width - halo, right: width + halo, top: -height - halo, bottom: height + halo };
        const worldPiece = f.world?.[i];
        const key = `fixed:${f.id}:${i}`;
        const previous = opts.nameRelocations?.last(key, f.label, f.shape, f.world);
        const land = [piece];
        const landWorld = worldPiece === undefined ? undefined : [worldPiece];
        let at = preferred;
        if (!nameFitsView(preferred, box, view, zoom) && !fixedNameHalfVisible(preferred, measured, name.fontPx, view, zoom, previous === undefined ? 0.5 : 0.6)) {
          const prior = previous !== undefined && glyphSeatFitsAt(previous.at, box, [{ x:0,y:0,box }], view, zoom, land, landWorld)
            ? previous.at : undefined;
          const chosen = prior ?? visibleNameSeat(preferred, box, view, zoom, land, landWorld);
          at = chosen ?? preferred;
          if (chosen !== undefined) opts.nameRelocations?.keep(key, { at:chosen, fontPx:name.fontPx, name:f.label, shape:f.shape,
            ...(f.world === undefined ? {} : { world:f.world }), zoom, landShape:land, ...(landWorld === undefined ? {} : { landWorld }) });
        }
        out.push({
          kind: 'label',
          at,
          ...name,
          align: 'center',
          baseline: 'middle',
        } satisfies LabelPrimitive);
      }
    }
  }
  return out;
}

/**
 * フレームごとの地物の絞り込みに実際に使うクリッピング矩形を返す純粋関数。
 * 表示領域の世界座標範囲を、地物の基準位置からはみ出して描画されうる画面座標の固定の半幅だけ外側へ
 * 拡張した矩形である（Codex medium #4）。「どの世界座標範囲がクリッピングに残るか」の単一の真実
 * 源として公開する。これにより、下の表示対象選択関数、レンダラーの描画、および HB-14 の回帰テストが
 * 同じ矩形で一致する（教訓 5.29）。
 */
export function clipViewRect(camera: Camera, viewport: Viewport, sizes: ScreenSizes): WorldRect {
  return inflateViewRect(viewportWorldRect(camera, viewport), sizes, camera.zoom);
}

/**
 * 評価済みの地物リストを、現在のカメラの周期を考慮したビュークリッピングに残るものだけに絞り込む
 * （HB-14「拡大すると地物が消える」再発防止の単一真実源）。
 * `buildFeaturePrimitives` はこの結果だけから描画要素を作る。
 * またコンポジションルートは `selectVisibleFeatures(...).length` を観測フック
 * `data-visible-feature-count` に出力する。そのため E2E テストで、拡大中に確定済みの地物が画面
 * 内にある間はこの件数が 0 にならないことを検証できる（既存の `app-active-feature` 方式）。
 *
 * 返される集合は、画面上に実際に表示されるすべての地物の上位集合である（HB-14 の性質テストが
 * 確かめる不変条件）。クリッピングは画面のわずかに外にある地物（拡張余白の分）を残してよいが、
 * ±360° の周回後に表示領域内に入る形状を持つ地物を落としてはならない。
 * `clip` が false のときは入力をそのまま返す。純粋関数であり、入力を変更しない。
 */
export function selectVisibleFeatures(
  features: readonly EvaluatedFeature[],
  camera: Camera,
  viewport: Viewport,
  sizes: ScreenSizes,
  clip = true,
  fitNames = false,
): readonly EvaluatedFeature[] {
  if (!clip) return features;
  const view = clipViewRect(camera, viewport, sizes);
  return features.filter(
    (f) => featureIntersectsViewport(f, view) || nameReachesViewport(f, view, sizes, camera.zoom, fitNames),
  );
}

/**
 * 本体が画面外でも、名前が画面内に届くかどうかを判定する。
 * 点情報の名前は右へ伸び、面情報の名前は面の中（リングの重心）を中心に左右へ伸びる。線情報の名前は、線が画面に
 * 入っていなければ出さない（{@link lineLabelVisible}）。面情報も、画面占有率のしきい値が 0 のときだけ残る。
 */
function nameReachesViewport(
  f: EvaluatedFeature,
  view: WorldRect,
  sizes: ScreenSizes,
  zoom: number,
  fitNames: boolean,
): boolean {
  if (f.kind === 'line' || f.label === '' || !Number.isFinite(zoom) || zoom <= 0) return false;
  const body = f.kind === 'point' ? pointRect(f.at) : shapeRect(f.shape);
  if (body === undefined) return false;
  // 画面の外の名前は数が多いので測らず、上限の寸法で比べる。
  const width = labelWidthBoundPx(f.label, sizes.labelFontPx);
  const halfHeight = wrappedHeightBoundPx(f.label, sizes.labelFontPx) / (2 * zoom);
  const left = f.kind === 'area' ? width / 2 : 0;
  const right = f.kind === 'area' ? width / 2 : width + pointLabelOffsetPx(sizes, f);
  if (worldRectIntersectsViewWrapped(
    {
      minLon: body.minLon - left / zoom,
      maxLon: body.maxLon + right / zoom,
      minLat: body.minLat - halfHeight,
      maxLat: body.maxLat + halfHeight,
    },
    view,
  )) return true;
  // 土地に合わせた名前は日付変更線をまたぐ島を同じ周に寄せて置く。本体の矩形からは
  // 落ちる島の間も、名前の候補の範囲として残す。置き方自体はここでは計算しない。
  if (!fitNames || f.kind !== 'area' || f.shape.length < 2) return false;
  const bounds = namePlacementBounds(f.shape);
  if (bounds === undefined) return false;
  const margin = 2 * PLACED_NAME_MAX_FONT_PX / zoom;
  return worldRectIntersectsViewWrapped({
    minLon: bounds.minX - margin, maxLon: bounds.maxX + margin,
    minLat: -bounds.maxY - margin, maxLat: -bounds.minY + margin,
  }, view);
}

/**
 * `MapRenderer.drawBatch` に渡す平坦な描画要素配列を作成する入り口（spec §1 / 受け入れ基準 1）。
 * 表示した地物の数も要る場合は {@link buildFeaturePrimitivesWithVisible} を使う。
 * 選択した歴上点で評価済みの地物リストを入力とする。
 *
 * 描画順はレイヤー契約（spec §層をまたぐ契約 重なり順）に従い、面情報、線情報、点情報、
 * 最後にすべてのラベルを上に重ねる。これにより、ラベルが後続の塗りに隠れず、
 * 点情報が面情報の上に描画される（教訓 5.14 を描画順へ適用）。
 * `clip` が有効な場合は描画要素を作る前に表示領域外の地物を除外する（教訓 5.3、
 * 操作対象は表示状態に限定）。テストハーネスは `clip` と `lod` を切り替えて処理コストを計測する
 * （受け入れ基準 5）。入力配列と各地物は変更しない（受け入れ基準 6）。面名の履歴は明示的なセッションのみ。
 */
export function buildFeaturePrimitives(
  features: readonly EvaluatedFeature[],
  opts: BuildOptions,
): DrawPrimitive[] {
  return buildFeaturePrimitivesWithVisible(features, opts).primitives;
}

/**
 * {@link buildFeaturePrimitivesWithVisible} の返り値。平坦な描画要素の配列と、同じパスで行った
 * 周期性を考慮したビュークリッピングに残った地物数を保持する。
 */
export interface FeaturePrimitivesResult {
  /**
   * `MapRenderer.drawBatch` に渡す平坦な描画要素配列。{@link buildFeaturePrimitives} の返り値と
   * 同じ。
   */
  readonly primitives: DrawPrimitive[];
  /**
   * この呼び出しで、周期を考慮したビュークリッピングに残った確定済み地物の数
   * （`selectVisibleFeatures(...).length`）。この件数を必要とする呼び出し側（HB-14 の
   * `data-visible-feature-count` 観測フック）が、フレームごとに O(n) の選択処理を 2 回実行せずに、
   * 描画要素の作成と同じクリッピング結果から件数を得られるように公開している（bughunt round-2、
   * 重複処理の排除）。{@link primitives} に含まれる地物集合と完全に一致するため、フックと描画の
   * 結果が食い違わない（教訓 5.29、単一の情報源）。
   */
  readonly visibleCount: number;
}

/**
 * {@link buildFeaturePrimitives} の結果に、同じクリッピング処理で得た表示対象の地物数を加えて返す
 * 純粋関数（教訓 5.29）。{@link buildFeaturePrimitives} はこの関数に処理を委譲しており、
 * クリッピング、LOD、描画帯ごとの並び順を 1 か所にまとめている。HB-14 の表示地物数も必要な呼び出し
 * 側は、`selectVisibleFeatures` を二重に実行する代わりにこの関数を直接呼び、
 * {@link FeaturePrimitivesResult.visibleCount} を参照する（bughunt round-2）。
 */
export function buildFeaturePrimitivesWithVisible(
  features: readonly EvaluatedFeature[],
  opts: BuildOptions,
): FeaturePrimitivesResult {
  const clip = opts.clip ?? true;
  // 観測フックおよび HB-14 の性質テストと共通の選択関数を使い、周期を考慮して拡張したビュークリッ
  // ピング範囲に絞り込む（教訓 5.29、クリッピングに残る地物の単一の真実源）。
  // 交差判定自体は周期に対応し（Codex high #1）、画面座標の固定の半幅だけ拡張して、
  // 境界をまたぐ地物が急に現れたり消えたりするのを防ぐ（#4）。
  const visible = selectVisibleFeatures(
    features,
    opts.camera,
    opts.viewport,
    opts.sizes,
    clip,
    opts.placeAreaName !== undefined,
  );

  // レイヤー契約の帯順（面情報 → 線情報 → 点情報、最後にすべてのラベル）で 1 つの出力配列に直接
  // 追加する。種別で絞り込んだ 3 回の走査で本体を順に追加するため、最終的な並び順は以前の帯ごとの
  // 中間配列方式と同一である。4 つの中間配列や、毎フレーム 5 つ目の配列を確保するスプレッド
  // 結合をなくした（bughunt3、出力配列は 1 つで `push()` のみ使用）。
  // ラベルは種別を問わず 1 つの待機配列にためて最後に追加し、後続の本体塗りで先行のラベルが
  // 隠れないようにする。
  const primitives: DrawPrimitive[] = [];
  const labels: NamePrimitive[] = [];
  const rolesOfNames = new Map<NamePrimitive, SelectionRole>();

  // 地物の本体描画要素を共有の出力配列へ直接追加し、ラベルは種別を問わず `labels` 配列へ回す。
  // ラベルは最後に出力するため、後続の塗りに隠れない。3 回の種別走査で振り分けを `emit` にまとめ、
  // 種別間で本体とラベルの分離が食い違わないようにする。
  const emit = (prims: readonly DrawPrimitive[], role?: SelectionRole): void => {
    for (const p of prims) {
      if (p.kind !== 'label' && p.kind !== 'placedName') {
        primitives.push(p);
        continue;
      }
      labels.push(p);
      if (role !== undefined) rolesOfNames.set(p, role);
    }
  };

  for (const f of visible) {
    if (f.kind === 'area') emit(buildAreaPrimitives(f, opts, visible), f.selectionRole);
  }
  for (const f of visible) {
    if (f.kind === 'line') emit(buildLinePrimitives(f, opts));
  }
  for (const f of visible) {
    switch (f.kind) {
      case 'point':
        emit(buildPointPrimitives(f, opts));
        break;
      case 'area':
      case 'line':
        break; // 上の該当帯の走査で出力済み。
      default:
        // `EvaluatedFeature` 共用体のコンパイル時網羅性チェック。
        // 新しい種別が追加されるとここで `f` が `never` にならずビルドが失敗するため、
        // 描画漏れを防げる（教訓: 網羅性は型で保証）。
        assertNeverFeature(f);
    }
  }
  for (const p of withoutCoveredNames(labels, rolesOfNames, opts.camera.zoom, opts.measureLabel ?? measureFixedLabel)) primitives.push(p);

  return {
    primitives,
    visibleCount: visible.length,
  };
}

/**
 * 重なる名前を取り除く。領土リングごとに見るので、重ならない飛び地の名前は残る。
 *
 * 下位領域の名前は、選んだ地物の名前と重なるときに取り除く。上位領域の名前は、選んだ地物に限らず、ほかの面の名前と
 * 重なるときに取り除く（FR-86）。取り除いた下位領域の名前との重なりは数えない。点と線の名前とは比べない（一定の
 * 大きさの名前では、位置を中心に書くのは面の名前だけ）。
 */
function withoutCoveredNames(
  labels: readonly NamePrimitive[],
  roles: ReadonlyMap<NamePrimitive, SelectionRole>,
  zoom: number,
  measure: MeasureLabel,
): readonly NamePrimitive[] {
  const selected = labels.filter((l) => roles.get(l) === SELECTION_ROLE.Selected);
  const overlaps = (a: NamePrimitive, b: NamePrimitive): boolean =>
    a.kind === 'placedName'
      ? b.kind === 'placedName' && placedNamesOverlap(a, b, zoom)
      : b.kind === 'label' && a.align === 'center' && b.align === 'center' && centeredLabelsOverlap(a, b, zoom, measure);
  const kept = labels.filter(
    (l) => roles.get(l) !== SELECTION_ROLE.Descendant || !selected.some((s) => overlaps(s, l)),
  );
  const others = kept.filter((l) => roles.get(l) !== SELECTION_ROLE.Ancestor);
  return kept.filter(
    (l) => roles.get(l) !== SELECTION_ROLE.Ancestor || !others.some((o) => overlaps(o, l)),
  );
}

/** `EvaluatedFeature` 共用体のコンパイル時網羅性検査。 */
function assertNeverFeature(value: never): never {
  throw new Error(`feature-layer: unhandled feature ${JSON.stringify(value)}`);
}
