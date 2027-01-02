// 穴あけの検証と計算。範囲を末端地物からくり抜き、「穴のあいた元の地物」と「新しい地物の土地」の
// 2 つを求める。
//
// 新しい地物の土地は、範囲そのものではなく、範囲と元の土地の共通部分である。範囲は海岸線や穴の
// 縁をまたいでもよく、穴と新しい地物の形は必ず一致する。穴だけをあける編集（`ring-edit`）と違い、
// 必ず地物が 1 つ増える。

import { type WorldCoordinate } from '../coordinate';
import { alignMultiPolygon, referenceLonForMultiPolygon, unwrapRing, unwrapRingAnchored } from '../geo/index';
import { closingEdgeCirclesWorld, countLongEdgesInMultiPolygon, hasLongEdge, restoreDroppedPoints, restoreDroppedPointsAcross } from '../geo/long-edge';
import {
  BOOLEAN_OP_STATUS,
  difference,
  intersection,
  isMultiPolygonEmpty,
  isOk,
  locatePointInMultiPolygon,
  quantizeCoordinate,
  quantizeMultiPolygon,
  POINT_LOCATION,
  ringIsCollinear,
  ringSelfIntersects,
  type BooleanOpResult,
  type GeoMultiPolygon,
  type PointLocation,
} from '../geometry/index';
import { FEATURE_KIND, type Feature, type LeafFeature } from '../feature';
import { isOnQuantizeGrid, QUANTIZE_SCALE, quantizeRing } from '../geometry/quantize';
import { ringCoordinates, ringFlaws, ringOverlapsOwnWorldTurn } from '../geometry/ring-flaws';
import { resolveLeafShape } from '../hierarchy/resolve-shape';
import {
  alignFaceToDrawing,
  checkDirectSplit,
  computeCirclingEdgeCuts,
  computeEdgeCuts,
  divideOnOneTurn,
  everyOuterRingHasMinVertices,
  SPLIT_CHECK_STATUS,
  SPLIT_REJECT,
  type EdgeCutPoint,
  type SplitRejectKind,
} from '../knife/split-geometry';
import { createClosedKnifeLine } from '../knife/knife-line';
import { divideByLoop, WORLD_SPLIT_FAILURE } from '../knife/split-world';
import { isRoundingSliver } from '../promotion/subtract-across-seam';
import { shapeCirclesWorld } from '../ring';
import { type VertexStore } from '../vertex';
import { circlingRingFlaws, resolveWorldArea } from '../world-ring/recorded-shape';
import { isCalculable, joinedWorldArea, worldAreaOfPlanar, worldLandWithinRoundingOf } from '../world-ring/world-land';
import { ordinaryRing, type WorldArea } from '../world-ring/world-ring';

export const DRILL_REJECT = {
  /** 末端地物でない。 */
  NotTerminal: 'not-terminal',
  /** 範囲の点が 3 つに満たない。 */
  DegenerateRegion: 'degenerate-region',
  /**
   * 範囲の点が一直線に並び、面積がない。自己交差や「土地に重なっていない」と案内しないよう、
   * 先に判定する。判定は {@link flatRegionReject}。
   */
  NoArea: 'no-area',
  /**
   * 範囲の辺が、描いた線の上を折り返している。画面で斜めの線の上を戻ると、丸めで幅が
   * 1 目盛りほどの折り返しになる。集合演算は、くり抜いた形ではこれを取り除き、
   * 穴の形では残すので、そのまま通すと目に見えない細い飛び地ができる。
   */
  EdgeFoldsBack: 'edge-folds-back',
  /** 範囲が自己交差している。 */
  SelfIntersecting: 'self-intersecting',
  /** 範囲が、対象の土地のどこにも重ならない（海の中・穴の中・海岸線に外から接するだけ）。 */
  NoLand: 'no-land',
  /** 範囲が対象の土地の全部を覆い、残る面が無い。 */
  WholeLand: 'whole-land',
  /** 集合演算の結果が、無効か空の形になった。 */
  InvalidShape: 'invalid-shape',
  /**
   * 幅が目盛り数個分しかない部分があり、丸めで形が壊れるか、穴の縁を 2 つの地物が同じ頂点で
   * 結べない（`proposal.ts` の `holeEdgeIsShared`）。
   */
  TooThin: 'too-thin',
  /** 対象の面の輪郭がもともと自己交差している。`TooThin` の原因がこれのとき。 */
  TargetSelfIntersecting: 'target-self-intersecting',
  /** 頂点が見つからず、対象の形を求められない。 */
  Unresolvable: 'unresolvable',
  /** 世界を一周する輪を持つ面から、この範囲をくり抜く計算ができない（技術方針 §6.27）。 */
  WorldCircling: 'world-circling',
  /**
   * 世界を一周する輪を持つ面で、指定した範囲が一方向へ世界を一周する（閉じる辺が
   * 180 度を超える）。
   */
  RegionCirclesWorld: 'region-circles-world',
  Internal: 'internal-error',
  /**
   * 穴あけ後の形に、経度で 180 度以上を渡る辺がある（技術方針 §6.8）。保存形式は隣り合う頂点が
   * 短いほうでつながるとみなすので、保存して読み直すと別の形になる。
   *
   * 範囲に長い辺が無くても起こる。集合演算が一直線上の途中の頂点を落とし、穴と関係のない外周が
   * 1 本の長い辺になることがある。
   */
  LongEdge: 'long-edge',
  /**
   * 指定した範囲に、保存できない長さの辺がある。点は短いほうへ置かれる（`placedShortWay`）ので、
   * 該当するのはちょうど 180 度の辺と、世界を一周する範囲の閉じる辺である。
   */
  DrawnLongEdge: 'drawn-long-edge',
} as const;

export type DrillRejectKind = (typeof DRILL_REJECT)[keyof typeof DRILL_REJECT];

export const MIN_REGION_VERTICES = 3;

export const DRILL_CHECK_STATUS = {
  Drillable: 'drillable',
  /**
   * 穴をあけられ、土地を {@link CirclingDrillGeometry} で持つ。世界を一周する輪を持つ面と、
   * 組み直して計算した普通の面。
   */
  DrillableCircling: 'drillable-circling',
  NotDrillable: 'not-drillable',
} as const;

/**
 * 穴あけの計算の結果。離れた断片も穴も、すべて含む。
 *
 * - `holedOriginal`: 範囲を除いた元の地物の土地
 * - `newRegion`: くり抜いた、新しい地物の土地
 * - `edgeCuts`: 範囲が元の外周・穴に内側から接して、元の辺の途中にできた
 *   頂点（{@link computeEdgeCuts}）。その辺を共有する隣の面情報にも同じ頂点を
 *   入れる。範囲が元の地物の中に収まっていれば空
 */
export interface DrillGeometry {
  readonly holedOriginal: GeoMultiPolygon;
  readonly newRegion: GeoMultiPolygon;
  readonly edgeCuts: readonly EdgeCutPoint[];
}

/**
 * 土地を `world` に持つ {@link DrillGeometry}。世界を一周する輪を持つ面は、平らな多角形では
 * 表せない。
 */
export interface CirclingDrillGeometry {
  readonly world: { readonly holedOriginal: WorldArea; readonly newRegion: WorldArea };
  readonly edgeCuts: readonly EdgeCutPoint[];
}

export type DrillCheckResult =
  | ({ readonly status: typeof DRILL_CHECK_STATUS.Drillable } & DrillGeometry)
  | ({ readonly status: typeof DRILL_CHECK_STATUS.DrillableCircling } & CirclingDrillGeometry)
  | {
      readonly status: typeof DRILL_CHECK_STATUS.NotDrillable;
      readonly reason: DrillRejectKind;
    };

function rejection(reason: DrillRejectKind): DrillCheckResult {
  return { status: DRILL_CHECK_STATUS.NotDrillable, reason };
}

/**
 * 範囲の頂点がすべて対象の土地の内部か境界上にあり、土地の内部にも入るか。辺だけが海へ出る形は
 * 見分けられないので、{@link carveWithin} が差でも確かめる。
 */
function regionContainedInTarget(
  region: readonly WorldCoordinate[],
  targetMp: GeoMultiPolygon,
): boolean {
  const locate = (p: WorldCoordinate): PointLocation => locatePointInMultiPolygon(p, targetMp);
  return region.every((p) => locate(p) !== POINT_LOCATION.Outside) && reachesInterior(region, locate);
}

/** 範囲の頂点か、辺の中点が、1 つでも土地の中（境の上でない所）にあるか。 */
function reachesInterior(
  region: readonly WorldCoordinate[],
  locate: (p: WorldCoordinate) => PointLocation,
): boolean {
  return region.some((a, i) => {
    const b = region[(i + 1) % region.length]!;
    const mid = { lon: (a.lon + b.lon) / 2, lat: (a.lat + b.lat) / 2 };
    return locate(a) === POINT_LOCATION.Inside || locate(mid) === POINT_LOCATION.Inside;
  });
}

/**
 * 集合演算が拒否したときの理由。不変条件の違反は、細い部分の頂点が目盛りの上で重なるか
 * 交わったために起こる。違反の無い拒否は計算ライブラリの例外で、原因は特定できない。
 */
function failureOfOperation(...results: readonly BooleanOpResult[]): DrillRejectKind {
  const thin = results.every((r) => r.status === BOOLEAN_OP_STATUS.Ok || r.violations.length > 0);
  return thin ? DRILL_REJECT.TooThin : DRILL_REJECT.InvalidShape;
}

/** 面の輪郭が、もともと自分と交わっているか。 */
export const outlineCrossesItself = ({ shape }: LeafFeature, store: VertexStore): boolean =>
  shape.rings.some((ring) => {
    const points = ringCoordinates(ring.vertexIds, store);
    return points !== undefined && (circlingRingFlaws(ring, points) ?? ringFlaws(points)).crossings > 0;
  });

/** {@link carveWithin} の結果。`failure` は、続きの計算でも形が作れなかったときに言う理由。 */
type WithinResult =
  | (Pick<DrillGeometry, 'holedOriginal' | 'newRegion'> & { readonly ok: true })
  | { readonly ok: false; readonly failure: DrillRejectKind };

const notWithin = (failure: DrillRejectKind = DRILL_REJECT.InvalidShape): WithinResult => ({ ok: false, failure });

/**
 * 土地の中に収まる範囲（境界に内側から接してもよい）で、穴のあいた面と、くり抜いた土地を求める。
 * 範囲が土地からはみ出すか、この計算で形が作れなければ、{@link carveAcrossBoundary} に任せる。
 */
function carveWithin(
  rawTargetMp: GeoMultiPolygon,
  targetMp: GeoMultiPolygon,
  region: readonly WorldCoordinate[],
  regionPts: readonly WorldCoordinate[],
): WithinResult {
  // 斜めの辺に目盛りの上でちょうど重なる区間でも、倍精度の外積は 0 にならず、集合演算が接した穴を
  // 返すことがある。両方の輪の辺に同じ点を先に入れて、重なる区間の端をそろえる。範囲は動かさない。
  // 目盛りの外の座標は対象にしないので、周をそろえる前の座標で確かめる。
  const contained = regionContainedInTarget(regionPts, targetMp);
  const targetPoints = targetMp.flat(2);
  if (!contained && !(rawTargetMp.flat(2).every(isOnQuantizeGrid) && region.every(isOnQuantizeGrid))) {
    return notWithin();
  }
  const alignedTarget = restoreDroppedPoints(targetMp, regionPts);
  // 目盛りの上で見れば、斜めの辺の上の点を境界と確定できる場合がある。はみ出しは下の差でも必ず
  // 調べる。
  if (!contained && !regionContainedInTarget(regionPts.map(quantizeCoordinate), quantizeMultiPolygon(alignedTarget))) {
    return notWithin();
  }
  const clip = restoreDroppedPoints([[regionPts]], targetPoints);

  // 頂点だけでは、辺が土地の外へ出る形（凹みをまたぐ・もとの穴を囲む）を見分けられない。
  // 範囲から土地を引いて何か残れば、収まっていない。内側から接するだけなら何も残らない。
  const escaped = difference(clip, alignedTarget);
  if (!isOk(escaped)) return notWithin(failureOfOperation(escaped));
  if (!isMultiPolygonEmpty(escaped.result)) {
    return notWithin();
  }

  const holed = difference(alignedTarget, clip);
  const carved = intersection(alignedTarget, clip);
  if (!isOk(holed) || !isOk(carved)) return notWithin(failureOfOperation(holed, carved));

  // 集合演算が落とした一直線上の途中の頂点を、元の面と範囲の点から両方の面へ戻す。外周に触れない
  // 穴あけでも、外周の共有頂点が消えると隣との共有が切れ、南極点の行では長い辺になる。
  // 穴の縁を共有するため、両方へ戻す。範囲の点は、結果に合わせて目盛りへ丸めて渡す。
  const [holedOriginal, newRegion] = restoreDroppedPointsAcross(
    [holed.result, carved.result],
    [...targetMp.flat(2), ...regionPts.map(quantizeCoordinate)],
  ) as [GeoMultiPolygon, GeoMultiPolygon];

  // くり抜いた側が空なら、範囲は土地に重なっていない。残る側が空なら、範囲が土地の全部を
  // 覆っている。
  if (newRegion.length === 0 || holedOriginal.length === 0) {
    return notWithin();
  }
  return { ok: true, holedOriginal, newRegion };
}

/** 閉じた線の分割の拒否理由を、穴あけの拒否理由に変換する。ほかは、できる形が不正である。 */
const REASON_OF_SPLIT: Partial<Record<SplitRejectKind, DrillRejectKind>> = {
  [SPLIT_REJECT.DegenerateLine]: DRILL_REJECT.DegenerateRegion,
  [SPLIT_REJECT.DrawnLongEdge]: DRILL_REJECT.DrawnLongEdge,
  [SPLIT_REJECT.LongEdge]: DRILL_REJECT.LongEdge,
};

/**
 * 範囲が土地を 2 つに分けないときの理由。範囲は、土地の全部を覆うか、
 * どこにも重ならないかのどちらかである。
 */
const undividedReason = (land: WorldArea, drawn: WorldArea): DrillRejectKind =>
  worldLandWithinRoundingOf(land, drawn) ? DRILL_REJECT.WholeLand : DRILL_REJECT.NoLand;

const drawnArea = (points: readonly WorldCoordinate[]): WorldArea => [{ outer: ordinaryRing(points), holes: [] }];

/**
 * 海岸線や穴の縁をまたぐ範囲で、土地の所だけをくり抜く。範囲を閉じた分断線とみなした分割と同じ
 * 計算（{@link checkDirectSplit}）で、線の内側の土地を新しい地物、外側を残る面にする。
 * 離れた所に何か所できても、1 つの新しい地物である。どちらかの側が座標の丸めだけの細い片なら、
 * 分かれていないとみなす。
 *
 * 範囲の辺が海岸線に丸めの幅で接していると、分割の計算は形を作れない。そのときは
 * {@link carveByLoop}、それも作れなければ {@link divideOnOneTurn} で計算する。どれも作れなければ
 * `failure` で断る。
 */
function carveAcrossBoundary(
  leaf: LeafFeature,
  store: VertexStore,
  rawTargetMp: GeoMultiPolygon,
  regionPts: readonly WorldCoordinate[],
  refLon: number,
  failure: DrillRejectKind,
): DrillCheckResult {
  const land = worldAreaOfPlanar(rawTargetMp);
  const undivided = (): DrillCheckResult => rejection(undividedReason(land, drawnArea(regionPts)));
  const split = checkDirectSplit(leaf, store, createClosedKnifeLine(regionPts));
  if (split.status !== SPLIT_CHECK_STATUS.Splittable) {
    if (split.reason === SPLIT_REJECT.DoesNotPierce || split.reason === SPLIT_REJECT.TooThin) return undivided();
    const reason = REASON_OF_SPLIT[split.reason];
    return reason === undefined
      ? carveRebuilt(leaf, store, land, regionPts.map(quantizeCoordinate), failure)
      : rejection(reason);
  }
  const [newRegion, holedOriginal] = [split.pieces[0]!.area, split.pieces[1]!.area];
  if (newRegion.every(isRoundingSliver) || holedOriginal.every(isRoundingSliver)) return undivided();
  return {
    status: DRILL_CHECK_STATUS.Drillable,
    holedOriginal,
    newRegion,
    edgeCuts: computeEdgeCuts(leaf, store, [holedOriginal, newRegion], refLon),
  };
}

/** 断られたくり抜きを組み直す。`area` は普通の輪だけの土地。 */
function carveRebuilt(
  leaf: LeafFeature,
  store: VertexStore,
  area: WorldArea,
  points: readonly WorldCoordinate[],
  failure: DrillRejectKind,
): DrillCheckResult {
  const carved = carveByLoop(leaf, store, area, points, failure);
  if (carved.status !== DRILL_CHECK_STATUS.NotDrillable || carved.reason !== failure) return carved;
  const divided = [area, drawnArea(points)].every(isCalculable) ? divideOnOneTurn(leaf, store, points) : undefined;
  if (divided === undefined) return carved;
  return divided.some((side) => side.length === 0)
    ? rejection(undividedReason(area, drawnArea(points)))
    : carvedResult(leaf, store, area, points, divided);
}

/**
 * 土地 `area` から範囲をくり抜く計算を、閉じた分断線での分割と同じ {@link divideByLoop} で行う。
 * 計算できなければ `failure`。
 */
function carveByLoop(
  leaf: LeafFeature,
  store: VertexStore,
  area: WorldArea,
  points: readonly WorldCoordinate[],
  failure: DrillRejectKind,
): DrillCheckResult {
  const drawn = drawnArea(points);
  if (!isCalculable(area) || !isCalculable(drawn)) return rejection(failure);
  const divided = divideByLoop(area, points);
  if (!divided.ok) {
    return rejection(divided.reason === WORLD_SPLIT_FAILURE.NotDivided ? undividedReason(area, drawn) : failure);
  }
  return carvedResult(leaf, store, area, points, divided.pieces as readonly [WorldArea, WorldArea]);
}

/** くり抜いた所と残りから結果を作る。 */
function carvedResult(
  leaf: LeafFeature,
  store: VertexStore,
  area: WorldArea,
  points: readonly WorldCoordinate[],
  [newRegion, holedOriginal]: readonly [WorldArea, WorldArea],
): DrillCheckResult {
  // 残りか、くり抜いた所が、座標の丸めだけの細い片なら、分かれていない。
  if (worldLandWithinRoundingOf(area, drawnArea(points))) return rejection(DRILL_REJECT.WholeLand);
  if (worldLandWithinRoundingOf(newRegion, [])) return rejection(DRILL_REJECT.NoLand);
  return {
    status: DRILL_CHECK_STATUS.DrillableCircling,
    world: { holedOriginal, newRegion },
    edgeCuts: computeCirclingEdgeCuts(leaf, store, [holedOriginal, newRegion]),
  };
}

/**
 * 目盛りの外の点を線の上にあるとみなす、線からの距離の上限（目盛り）。丸めで動く幅より小さい
 * 差は、形として残せない。
 */
const ON_LINE_CELLS = 0.5;

/** `p` から直線 `a`→`b` までの距離（目盛り）。`a` と `b` が同じ点なら、その点までの距離。 */
function cellsFromLine(p: WorldCoordinate, a: WorldCoordinate, b: WorldCoordinate): number {
  const [dx, dy, px, py] = [b.lon - a.lon, b.lat - a.lat, p.lon - a.lon, p.lat - a.lat];
  const length = Math.hypot(dx, dy);
  return QUANTIZE_SCALE * (length === 0 ? Math.hypot(px, py) : Math.abs(dx * py - dy * px) / length);
}

/**
 * 範囲そのものに面積が無いときの理由。`continuous` は `region` を連続した経度に直した点。
 *
 * 地図で押した点は、斜めの線の上に並べても倍精度の丸めだけ線から外れる。範囲の点は目盛りへ丸めて
 * 保存するので、丸めた幅で一直線を見る。全部の点が目盛りの上にある範囲は、1 目盛りの幅も本物の
 * 幅なので、ちょうど一直線のときだけ断る。
 */
function flatRegionReject(
  region: readonly WorldCoordinate[],
  continuous: readonly WorldCoordinate[],
): DrillRejectKind | undefined {
  const rounded = quantizeRing(continuous);
  if (ringIsCollinear(rounded)) return DRILL_REJECT.NoArea;
  const onGrid = region.every(isOnQuantizeGrid);
  const points = onGrid ? rounded : continuous;
  const onLine = (p: WorldCoordinate, a: WorldCoordinate, b: WorldCoordinate): boolean =>
    onGrid ? ringIsCollinear([p, a, b]) : cellsFromLine(p, a, b) <= ON_LINE_CELLS;
  const distance = (a: WorldCoordinate, b: WorldCoordinate): number => Math.hypot(b.lon - a.lon, b.lat - a.lat);
  const first = points[0]!;
  const farthest = points.reduce((far, p) => (distance(first, p) > distance(first, far) ? p : far), first);
  if (points.every((p) => onLine(p, first, farthest))) return DRILL_REJECT.NoArea;
  const foldsBack = points.some((tip, i) => {
    const a = points.at(i - 1)!;
    const b = points[(i + 1) % points.length]!;
    const sameWay = (a.lon - tip.lon) * (b.lon - tip.lon) + (a.lat - tip.lat) * (b.lat - tip.lat) > 0;
    const [near, far] = distance(tip, a) < distance(tip, b) ? [a, b] : [b, a];
    return sameWay && onLine(near, tip, far);
  });
  return foldsBack ? DRILL_REJECT.EdgeFoldsBack : undefined;
}

/**
 * `target` から `region` をくり抜けるかを確かめ、くり抜いた形を求める。末端地物でなければ、
 * 計算の前に断る。
 *
 * 確かめる順は、範囲の点の数・形の解決・長い辺・面積と折り返し・自己交差・くり抜きの計算・結果の
 * 形。範囲は土地からはみ出してもよく、土地の所だけをくり抜く。
 */
export function checkDrillable(
  target: Feature,
  store: VertexStore,
  region: readonly WorldCoordinate[],
): DrillCheckResult {
  if (target.kind !== FEATURE_KIND.Leaf) {
    return rejection(DRILL_REJECT.NotTerminal);
  }
  if (region.length < MIN_REGION_VERTICES) {
    return rejection(DRILL_REJECT.DegenerateRegion);
  }

  const leaf: LeafFeature = target;
  if (shapeCirclesWorld(leaf.shape)) return checkCirclingDrill(leaf, store, region);
  const rawTargetMp = resolveLeafShape(leaf.shape, store);
  if (rawTargetMp === undefined) {
    return rejection(DRILL_REJECT.Unresolvable);
  }

  const joined = joinedWorldArea(rawTargetMp);
  if (joined !== undefined) return checkCirclingDrill(leaf, store, region, joined);

  // 対象の輪と範囲を、対象の外周を基準にした同じ周へそろえる。日付変更線の両側に分かれていると約
  // 360 度離れ、集合演算で重なりを検出できない。
  const refLon = referenceLonForMultiPolygon(rawTargetMp);
  const regionPts = unwrapRingAnchored([...region], refLon);
  if (hasLongEdge(regionPts, true)) {
    return rejection(DRILL_REJECT.DrawnLongEdge);
  }
  const targetMp = alignFaceToDrawing(rawTargetMp, alignMultiPolygon(rawTargetMp, refLon), regionPts, true);
  // 一直線と折り返しを先に判定する。自己交差や「土地に重なっていない」と表示すると、何を
  // 直せばよいか分からないため。
  const flat = flatRegionReject(region, regionPts);
  if (flat !== undefined) return rejection(flat);
  if (ringSelfIntersects(regionPts, region)) {
    return rejection(DRILL_REJECT.SelfIntersecting);
  }

  const within = carveWithin(rawTargetMp, targetMp, region, regionPts);
  if (!within.ok) return carveAcrossBoundary(leaf, store, rawTargetMp, regionPts, refLon, within.failure);
  const { holedOriginal, newRegion } = within;

  if (!everyOuterRingHasMinVertices(holedOriginal) || !everyOuterRingHasMinVertices(newRegion)) {
    return rejection(DRILL_REJECT.InvalidShape);
  }

  // 頂点を戻しても残る長い辺を断る（技術方針 §6.8）。連続した経度で判定する。[-180, 180) に収めた
  // 値で見ると、日付変更線をまたぐ短い辺（179° → −179°）が 358 度になる。片方の形だけに
  // 残ることがあるので、両方を見る。
  if (
    countLongEdgesInMultiPolygon(holedOriginal) > 0 ||
    countLongEdgesInMultiPolygon(newRegion) > 0
  ) {
    return rejection(DRILL_REJECT.LongEdge);
  }

  // 範囲が元の外周・穴に接してできた、元の辺の途中の頂点。2 つの面に実際にできた頂点から採る。
  const edgeCuts = computeEdgeCuts(leaf, store, [holedOriginal, newRegion], refLon);

  return { status: DRILL_CHECK_STATUS.Drillable, holedOriginal, newRegion, edgeCuts };
}

/**
 * 世界を一周する輪を持つ面向けの {@link checkDrillable}。範囲を断る条件と順序は同じで、
 * はみ出した部分はくり抜かない。
 */
function checkCirclingDrill(
  leaf: LeafFeature,
  store: VertexStore,
  region: readonly WorldCoordinate[],
  area = resolveWorldArea(leaf.shape, store),
): DrillCheckResult {
  if (area === undefined) return rejection(DRILL_REJECT.Unresolvable);
  const continuous = unwrapRing([...region]);
  const points = continuous.map(quantizeCoordinate);
  // 途中にちょうど 180 度の辺がある範囲は、どちら回りか決まらない。頂点を足せば直るので、
  // 一周とは判定しない。
  if (!hasLongEdge(points, false) && closingEdgeCirclesWorld(points)) return rejection(DRILL_REJECT.RegionCirclesWorld);
  if (hasLongEdge(points, true)) return rejection(DRILL_REJECT.DrawnLongEdge);
  const flat = flatRegionReject(region, continuous);
  if (flat !== undefined) return rejection(flat);
  if (ringSelfIntersects(points) || ringOverlapsOwnWorldTurn(points)) return rejection(DRILL_REJECT.SelfIntersecting);
  return carveByLoop(leaf, store, area, points, DRILL_REJECT.WorldCircling);
}
