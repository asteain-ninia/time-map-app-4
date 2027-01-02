// 頂点を動かしたときに、ほかの面の境で止め、辺に沿って滑らせる（教訓 §5.38）。ドラッグの
// 1 コマごとに動くので、重い集合演算は使わない。辺と面の候補は、呼び出し側が空間索引で絞って渡す。
//
// - 当たりは、動く先の点でなく、始点から動く先までの線分と辺の交差で見る。点だけでは、
//   速く動かしたときに細い面や尖った角を飛び越す。
// - 当たったら、残りの動きのうち、辺に沿う成分だけを残す。
// - 始点がもう辺に載っているなら、当たりとして止め直さず、入り込む成分だけを落とす。
// - 角を回り込めるよう、決まった回数まで繰り返す。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { QUANTIZE_SCALE, quantizeCoordinate, quantizeScalar } from '../geometry/quantize';
import { LONGITUDE_PERIOD } from '../geo/seam';
import { rigidMoveDelta } from './rigid-delta';
import {
  orientationSign,
  pointInCells,
  POINT_LOCATION,
  segmentRelation,
  segmentsIntersect,
  SEGMENT_RELATION,
  type PointLocation,
} from '../geometry/predicates';
import type { GeoPolygon } from '../geometry/types';
import { ringBBox, type BBox } from '../spatial/bbox';

/** ほかの末端地物の境の辺 1 本。 */
export interface BoundaryEdge {
  /** 辺の持ち主の番号。 */
  readonly featureId: string;
  /** 辺のキー（`${ringId}:${i}` など）。強調に使う。 */
  readonly edgeKey: string;
  readonly a: WorldCoordinate;
  readonly b: WorldCoordinate;
}

/** 近くの末端地物の形（外周と穴）。点が中にあるかを見るのに使う。 */
export interface CandidateTerminal {
  readonly featureId: string;
  readonly polygon: GeoPolygon;
}

/**
 * 動かす頂点が出てはいけない、親の領域。{@link CandidateTerminal} とは逆に、中に居続けることを
 * 求める。
 *
 * - 穴の頂点は、穴のあいている領土の中に居ること。
 * - 飛び地の頂点は、囲んでいる穴の中に居ること。
 *
 * 境の上は中とみなす。親の輪は、読み込みや確定の検査（`validateRingHierarchy`）と同じ
 * 組み立てのものを渡す。
 */
export interface ParentContainment {
  /** 持ち主の地物（動かしている地物自身）。強調に使う。 */
  readonly featureId: string;
  /**
   * 親の輪。0 番目は外周で、頂点はその内側にあること。1 番目以降は中の穴で、頂点はその
   * 外側にあること。
   */
  readonly polygon: GeoPolygon;
  /** {@link polygon} の境の辺。滑ったときの強調にも使う。 */
  readonly edges: readonly BoundaryEdge[];
  /**
   * 動く頂点を `offset` だけずらしたときの、親の形。一緒に動く頂点の制限にだけ付ける。
   *
   * {@link polygon} は全部動かした後の形なので、途中の位置をそれと比べると、縮んだ親の外にあると
   * 読み違える。ずらした量と同じだけ動かした親と比べれば、始点では必ず中にあり、途中も正しく
   * 決まる。
   *
   * {@link edges} は組み直さない。両端が動かない辺だけが渡されるので、ずらしても変わらない。
   */
  readonly regionAtScaledDelta?: (offset: { readonly lon: number; readonly lat: number }) => GeoPolygon;
  /** 同じ頂点を参照するほかの穴・飛び地の親輪。同じ移動が全ての親領域に収まる必要がある。 */
  readonly additional?: readonly ParentContainment[];
  /**
   * つかんだ頂点が `p` にあるときの親の形。親の輪にも動く頂点があるときだけ渡す。{@link polygon} は
   * 移動先での形なので、壁の手前で止めた頂点をそれと比べると、親の外側と判定されて始点まで
   * 戻ってしまう。
   */
  readonly regionWithVertexAt?: (p: WorldCoordinate) => GeoPolygon;
}

/** 頂点の動きを止めた境界の辺。地図で強調表示するため、両端の座標も持つ（FR-28）。 */
export type SlideBoundary = BoundaryEdge;

/**
 * 制限した結果。当たらなければ `position` は移動先のままで、`boundaries` は空。当たれば滑らせた先の
 * 位置と、触れたすべての辺が入る。
 */
export interface SlideResult {
  readonly position: WorldCoordinate;
  readonly boundaries: readonly SlideBoundary[];
  /** 1 度でも当たったか。 */
  readonly collided: boolean;
}

const EPS = 1e-9;
/**
 * 長さの 2 乗と比べるときの許容誤差。{@link EPS} は長さの許容誤差なので、2 乗の値と直接比べると、約
 * 3.5 m より短い辺まで長さ 0 として扱ってしまう。
 */
const EPS2 = EPS * EPS;
/**
 * 頂点とのふれあいを、線分の端とみなす距離の上限（目盛りの半分）。
 *
 * 端とみなすのは、線分の長さとの比が {@link EPS} 以下のふれあい（{@link crossingParameter}）。
 * 比だけだと、半周ほどの長い動きで、目盛り 1 つ離れた隣の頂点まで端とみなす。逆に、距離をいつも
 * 目盛りの半分にすると、短い動きで入口を見落とし、辺のすぐ内側を進む。
 */
const ENDPOINT_TOUCH_TOL = 0.5 / QUANTIZE_SCALE;

/** 区間を囲む四角に足す余白（度）。丸めの幅より十分広い。 */
const BOX_PAD = 1e-6;
/** 角を回り込むための繰り返しの上限。 */
const MAX_SLIDE_PASSES = 4;

function sub(a: WorldCoordinate, b: WorldCoordinate): { lon: number; lat: number } {
  return { lon: a.lon - b.lon, lat: a.lat - b.lat };
}
function add(a: WorldCoordinate, d: { lon: number; lat: number }): WorldCoordinate {
  return { lon: a.lon + d.lon, lat: a.lat + d.lat };
}
function dot(u: { lon: number; lat: number }, v: { lon: number; lat: number }): number {
  return u.lon * v.lon + u.lat * v.lat;
}
function len(u: { lon: number; lat: number }): number {
  return Math.hypot(u.lon, u.lat);
}

/**
 * 目盛りの半分を 1 とした座標。目盛りの点と、その 2 点の中点は整数になる。それ以外は端数のまま
 * 返す。
 */
function halfCells(p: WorldCoordinate): WorldCoordinate {
  const scaled = (degrees: number): number => {
    const value = degrees * 2 * QUANTIZE_SCALE, whole = Math.round(value);
    return Math.abs(value - whole) < 1e-3 ? whole : value;
  };
  return { lon: scaled(p.lon), lat: scaled(p.lat) };
}

/** {@link halfCells} の逆。 */
function fromHalfCells(p: WorldCoordinate): WorldCoordinate {
  return { lon: p.lon / (2 * QUANTIZE_SCALE), lat: p.lat / (2 * QUANTIZE_SCALE) };
}

/**
 * 面を半目盛りの座標に直したキャッシュ。面の配列をキーにするので、渡した後で中身を
 * 書き換えないこと。形が変わるときは新しい配列を渡す。
 */
const polygonCells = new WeakMap<GeoPolygon, GeoPolygon>();

/**
 * `p` が面の内側・境界・外側のいずれかを、目盛りの整数値で判定する。度の値で判定すると、斜めの
 * 辺にちょうど載る頂点の多くが、内側か外側と誤判定される。確定時の検査でも、目盛りの整数値で
 * 比較する。
 */
function locate(p: WorldCoordinate, polygon: GeoPolygon): PointLocation {
  let cells = polygonCells.get(polygon);
  if (cells === undefined) {
    cells = polygon.map((ring) => ring.map(halfCells));
    polygonCells.set(polygon, cells);
  }
  return pointInCells(halfCells(p), cells);
}

/** 点 `p` が、直線 a→b のどちら側か（{@link orientationSign} の符号）。目盛りの整数で決める。 */
function sideOf(a: WorldCoordinate, b: WorldCoordinate, p: WorldCoordinate): number {
  return orientationSign(halfCells(a), halfCells(b), halfCells(p));
}

/**
 * 目盛りの整数値で交わると分かっている 2 本の交点。度の値では交わらないと判定されるとき（頂点のすぐ
 * 脇など）は、比で求める。
 */
function crossingPoint(p1: WorldCoordinate, p2: WorldCoordinate, a: WorldCoordinate, b: WorldCoordinate): WorldCoordinate {
  const { point } = segmentsIntersect(p1, p2, a, b);
  if (point !== undefined) return point;
  const edge = sub(b, a);
  const side = (p: WorldCoordinate): number => Math.abs(edge.lon * (p.lat - a.lat) - edge.lat * (p.lon - a.lon));
  const t = side(p1) / Math.max(side(p1) + side(p2), Number.MIN_VALUE);
  return add(p1, { lon: (p2.lon - p1.lon) * t, lat: (p2.lat - p1.lat) * t });
}

/**
 * 線分 [start, target] が辺 [a, b] と最初に交わる所（0〜1）。交わらなければ undefined。
 *
 * 線分の途中で頂点に触れるだけでも、交差に数える。尖った角の先をちょうど通ると、
 * 両側の辺のどちらとも頂点で触れるだけになり、数えないと面の中を通り抜ける。線分の始点と
 * 終点でのふれあいと、辺に重なる動きは数えない。呼び出し側が別に扱う。
 */
function crossingParameter(
  start: WorldCoordinate,
  target: WorldCoordinate,
  a: WorldCoordinate,
  b: WorldCoordinate,
): number | undefined {
  // 目盛りの整数値で判定する。度の値で判定すると、辺にちょうど載っている始点が、端数によって
  // 反対側と判定され、そこから動けなくなる。
  const [s, e, p, q] = [halfCells(start), halfCells(target), halfCells(a), halfCells(b)];
  const { relation, point: touch } = segmentRelation(s, e, p, q);
  const isInteriorEndpoint = relation === SEGMENT_RELATION.Endpoint;
  if (relation !== SEGMENT_RELATION.Proper && !isInteriorEndpoint) return undefined;
  const point = touch === undefined ? crossingPoint(start, target, a, b) : fromHalfCells(touch);
  const motion = sub(target, start);
  const motionLen2 = dot(motion, motion);
  if (motionLen2 < EPS2) return undefined;
  // 点を動きの向きへ投影した比。
  const toPoint = sub(point, start);
  const t = dot(toPoint, motion) / motionLen2;
  if (t < -EPS || t > 1 + EPS) return undefined;
  // 線分の途中で触れたときだけ数える。端とみなす比は、距離が目盛りの半分を超えないようにする
  // （{@link ENDPOINT_TOUCH_TOL}）。
  const endTol = Math.min(EPS, ENDPOINT_TOUCH_TOL / Math.sqrt(motionLen2));
  if (isInteriorEndpoint && (t <= endTol || t >= 1 - endTol)) return undefined;
  return Math.max(0, Math.min(1, t));
}

/** `v` のうち、辺 [a, b] に沿う成分。 */
function tangentialComponent(
  v: { lon: number; lat: number },
  a: WorldCoordinate,
  b: WorldCoordinate,
): { lon: number; lat: number } {
  const edge = sub(b, a);
  const edgeLen2 = dot(edge, edge);
  if (edgeLen2 < EPS2) return { lon: 0, lat: 0 };
  const k = dot(v, edge) / edgeLen2;
  return { lon: edge.lon * k, lat: edge.lat * k };
}

interface Contact {
  readonly t: number;
  readonly edge: BoundaryEdge;
}

/**
 * 線分 [start, target] が最初に触れる辺（{@link crossingParameter}）。
 *
 * 頂点をちょうど通って面に入り、辺の途中から出る線分では、出口の交差で見つかる。
 */
function firstContact(
  start: WorldCoordinate,
  target: WorldCoordinate,
  edges: readonly BoundaryEdge[],
): Contact | undefined {
  let best: Contact | undefined;
  // 範囲の外の辺は計算せずに飛ばす。長いドラッグでは、離れた面の辺が何万本も渡される。
  const west = Math.min(start.lon, target.lon) - BOX_PAD, east = Math.max(start.lon, target.lon) + BOX_PAD;
  const south = Math.min(start.lat, target.lat) - BOX_PAD, north = Math.max(start.lat, target.lat) + BOX_PAD;
  for (const edge of edges) {
    const { a, b } = edge;
    if ((a.lon < west && b.lon < west) || (a.lon > east && b.lon > east) ||
      (a.lat < south && b.lat < south) || (a.lat > north && b.lat > north)) continue;
    const t = crossingParameter(start, target, edge.a, edge.b);
    if (t === undefined) continue;
    if (best === undefined || t < best.t) best = { t, edge };
  }
  return best;
}

const outerBoxes = new WeakMap<GeoPolygon, BBox>();

/** `p` が面の内側（境界を除く）にあるか。外周を囲む四角の外なら、辺を見ずに判定する。 */
function strictlyInside(p: WorldCoordinate, polygon: GeoPolygon): boolean {
  let box = outerBoxes.get(polygon);
  if (box === undefined) {
    box = ringBBox(polygon[0] ?? []);
    if (box === undefined) return false;
    outerBoxes.set(polygon, box);
  }
  return p.lon > box.minX && p.lon < box.maxX && p.lat > box.minY && p.lat < box.maxY &&
    locate(p, polygon) === POINT_LOCATION.Inside;
}

/** `p` が、候補のどれかの内側（境の上を除く）にあれば、その候補。 */
function isInsideAnyCandidate(
  p: WorldCoordinate,
  candidates: readonly CandidateTerminal[],
): CandidateTerminal | undefined {
  for (const c of candidates) {
    if (strictlyInside(p, c.polygon)) return c;
  }
  return undefined;
}

/**
 * 動ける範囲。`legal` はその点に置けるか、`edges` はまたいではいけない辺、`candidates` は中を
 * 通ってはいけない面、`containment` は外を通ってはいけない親。
 */
interface Passage {
  readonly legal: (p: WorldCoordinate) => boolean;
  readonly edges: readonly BoundaryEdge[];
  readonly candidates: readonly CandidateTerminal[];
  readonly containment?: ParentContainment;
}

/** `p` のまわりの目盛りの 9 点を、`p` に近い順に返す。 */
function gridAround(p: WorldCoordinate): WorldCoordinate[] {
  const cell = 1 / QUANTIZE_SCALE;
  const around: WorldCoordinate[] = [];
  for (const i of [-1, 0, 1]) {
    for (const j of [-1, 0, 1]) {
      const lat = p.lat + j * cell;
      if (Math.abs(lat) <= 90) around.push(quantizeCoordinate(createCoordinate(p.lon + i * cell, lat)));
    }
  }
  return around.sort((a, b) => len(sub(a, p)) - len(sub(b, p)));
}

/**
 * `from` から着ける、`p` に一番近い目盛りの点。途中で辺をまたがず、面の中も通らない点だけを
 * 採る。近くに無ければ undefined。
 *
 * 斜めの辺の上の点は、投影しても目盛りに丸めても、およそ半分が辺の反対側に読まれる。
 * それを入り込みとみなすと、斜めの辺ではほとんど滑れない。逆に、着いた先だけで選ぶと、
 * 細い面を突き抜ける。
 */
function reachNear(from: WorldCoordinate, p: WorldCoordinate, passage: Passage): WorldCoordinate | undefined {
  return gridAround(p).find((q) => passage.legal(q) &&
    firstContact(from, q, passage.edges) === undefined && !legLeavesPassage(from, q, passage));
}

/**
 * 辺 `edge` に沿って滑る先 `p` に最も近い目盛りの点。辺の `side` と同じ側か、辺の上の点だけを
 * 採用する。`side` が 0 なら側は見ない。途中で辺をまたぐかは、呼び出し側で確認する。
 */
function besideEdge(
  p: WorldCoordinate,
  edge: BoundaryEdge,
  side: number,
  legal: (q: WorldCoordinate) => boolean,
): WorldCoordinate | undefined {
  return gridAround(p).find((q) => sideOf(edge.a, edge.b, q) * side >= 0 && legal(q));
}

/**
 * 滑る目標の点。配置できる点（{@link besideEdge}）が無ければ、配置できない点でも返す。次の壁の中に
 * 入る場合は、呼び出し側が途中の最初の壁で止める。ここで打ち切ると、壁まで滑れるのに手前で
 * 止まってしまう。
 */
function slideGoal(
  p: WorldCoordinate,
  edge: BoundaryEdge,
  side: number,
  legal: (q: WorldCoordinate) => boolean,
): WorldCoordinate | undefined {
  return besideEdge(p, edge, side, legal) ?? besideEdge(p, edge, side, () => true);
}

/**
 * 丸め誤差で辺のわずかに反対側と判定される点 `p` を、最も近い配置できる目盛りの点へ戻す。どちら
 * 側から来たか判別できるのは、丸めの幅の中にある辺が 1 本だけのときなので、角や細い面では
 * undefined。
 */
function returnAcross(
  p: WorldCoordinate,
  rings: GeoPolygon,
  legal: (q: WorldCoordinate) => boolean,
): WorldCoordinate | undefined {
  const near = edgesWithinRounding(p, rings);
  if (near.length !== 1) return undefined;
  const [a, b] = near[0]!;
  const crosses = (q: WorldCoordinate): boolean => rings.some((ring) => ring.some((c, i) => {
    const d = ring[(i + 1) % ring.length]!;
    return !sameSegment(c, d, a, b) && crossingParameter(p, q, c, d) !== undefined;
  }));
  return gridAround(p).find((q) => legal(q) && !crosses(q));
}

/** `rings` の辺のうち、`p` から丸めの幅の中にあるもの。 */
function edgesWithinRounding(p: WorldCoordinate, rings: GeoPolygon): [WorldCoordinate, WorldCoordinate][] {
  const near: [WorldCoordinate, WorldCoordinate][] = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      if (distanceToSegment(p, a, b) <= ROUNDED_START_TOL) near.push([a, b]);
    }
  }
  return near;
}

/**
 * `p` に一番近い境の辺（滑る向きを決める）。`ownerFeatureId` があれば、その地物の辺だけを見る。
 * 始点がもう境に載っているときに使う。
 */
function nearestEdge(
  p: WorldCoordinate,
  edges: readonly BoundaryEdge[],
  ownerFeatureId?: string,
): BoundaryEdge | undefined {
  let best: BoundaryEdge | undefined;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const edge of edges) {
    if (ownerFeatureId !== undefined && edge.featureId !== ownerFeatureId) continue;
    const d = distanceToSegment(p, edge.a, edge.b);
    if (d < bestDist) {
      bestDist = d;
      best = edge;
    }
  }
  return best;
}

/**
 * 線分 from→to の途中が、候補のどれかの内側を通るなら、その候補。
 *
 * 交差の検出は、始点でのふれあいを数えない。だから、境の上の始点からそのまま中へ入る線分の
 * 入口は、こちらで見つける。
 *
 * 途中に辺との交差が無い線分だけを渡すこと。途中の点は全部同じ側にあるので、中点 1 つで決まる。
 * `skip` は、始点が丸めでわずかに中と読まれている持ち主で、見ない。
 */
function legEntersCandidate(
  from: WorldCoordinate,
  to: WorldCoordinate,
  candidates: readonly CandidateTerminal[],
  skip?: CandidateTerminal,
): CandidateTerminal | undefined {
  const motion = sub(to, from);
  if (dot(motion, motion) < EPS2) return undefined;
  const mid = add(from, { lon: motion.lon / 2, lat: motion.lat / 2 });
  for (const c of candidates) {
    if (c === skip) continue;
    if (strictlyInside(mid, c.polygon)) return c;
  }
  return undefined;
}

/**
 * 途中に交差の無い線分 from→to が、面の中か親の外を通るか。`skip` は
 * {@link legEntersCandidate} と同じ。
 */
function legLeavesPassage(from: WorldCoordinate, to: WorldCoordinate, passage: Passage, skip?: CandidateTerminal): boolean {
  if (legEntersCandidate(from, to, passage.candidates, skip) !== undefined) return true;
  const mid = { lon: (from.lon + to.lon) / 2, lat: (from.lat + to.lat) / 2 };
  return passage.containment !== undefined && len(sub(to, from)) >= EPS && isOutsideContainment(mid, passage.containment);
}

/**
 * 滑りの線分 from→to を、候補の中を通らない所で切る。終点だけを見ると、途中の別の候補を横切る。
 *
 * - 途中で辺を横切るなら、最初の交点まで。交点は、丸めで中へ落ちないよう、辺の線へ投影する。
 * - 横切らなくても中点が候補の中なら、from に留める。
 *
 * `skip` の候補は、中点の判定からだけ外す。辺まで外すと、同じ地物の別の片や、凹みの張り出しを
 * 横切る。
 */
function clipSlideLeg(
  from: WorldCoordinate,
  to: WorldCoordinate,
  passage: Passage,
  skip?: CandidateTerminal,
): WorldCoordinate {
  const contact = firstContact(from, to, passage.edges);
  let end = to;
  if (contact !== undefined) {
    const motion = sub(to, from);
    end = projectOntoEdge(add(from, { lon: motion.lon * contact.t, lat: motion.lat * contact.t }), contact.edge);
  }
  return legLeavesPassage(from, end, passage, skip) ? from : end;
}

/**
 * 始点 `pos` から、`motion` のうち辺 `edge` に沿う成分だけ滑らせた先。凹みで滑った先が候補の
 * 中になるか、ほとんど動かなければ undefined。
 *
 * `owner` は、始点が丸めでわずかに中と読まれている候補。来た側が分かれば外へ戻してから滑り、
 * 分からなければ（角や細い面）、その候補の中だけは調べずに滑る。
 */
function slideAlongEdge(
  pos: WorldCoordinate,
  motion: WorldCoordinate,
  edge: BoundaryEdge,
  passage: Passage,
  owner?: CandidateTerminal,
): WorldCoordinate | undefined {
  const { legal } = passage;
  const raw = add(pos, tangentialComponent(motion, edge.a, edge.b));
  const from = owner === undefined ? pos : returnAcross(pos, owner.polygon, legal);
  if (from === undefined) {
    if (!legal(raw)) return undefined;
    const slid = clipSlideLeg(pos, raw, passage, owner);
    return len(sub(slid, pos)) < EPS ? undefined : slid;
  }
  // 始点が辺の直線の上なら、動きが向かう側の反対が、来た側。
  const side = sideOf(edge.a, edge.b, from) || -sideOf(edge.a, edge.b, add(from, motion));
  const end = slideGoal(raw, edge, side, legal);
  if (end === undefined) return undefined;
  const slid = reachNear(from, clipSlideLeg(from, end, passage), passage);
  return slid === undefined || len(sub(slid, pos)) < EPS ? undefined : slid;
}

/**
 * 始点が載っている辺に沿って滑らせた先と、その辺。角なら、載っている辺を全部試し、
 * 一番長く滑れるものを選ぶ。1 本だけ試すと、もう 1 本に沿って動けるときも角に留まる。
 * `edge` は一番近い辺。
 */
function slideFromContact(
  pos: WorldCoordinate,
  motion: WorldCoordinate,
  edge: BoundaryEdge,
  passage: Passage,
  owner?: CandidateTerminal,
): { readonly position: WorldCoordinate; readonly edge: BoundaryEdge } | undefined {
  const touching = passage.edges.filter((e) => e !== edge && distanceToSegment(pos, e.a, e.b) <= ROUNDED_START_TOL);
  let best: { position: WorldCoordinate; edge: BoundaryEdge } | undefined;
  for (const e of [edge, ...touching]) {
    const position = slideAlongEdge(pos, motion, e, passage, owner);
    if (position === undefined) continue;
    if (best === undefined || len(sub(position, pos)) > len(sub(best.position, pos)) + EPS) best = { position, edge: e };
  }
  return best;
}

export interface SlideInput {
  /** 1 つ前のコマの位置。 */
  readonly start: WorldCoordinate;
  /**
   * ドラッグ前に頂点があった位置（`start` と同じ周の経度）。指定があれば、これを始点にする。`start`
   * は押した点で、頂点から数 px ずれる。押した点から測ると、隣の境に載った頂点では、始点が隣の
   * 内側と判定されて動けなくなる。
   */
  readonly origin?: WorldCoordinate;
  /** カーソルの位置。まだ制限していない、動く先。 */
  readonly target: WorldCoordinate;
  /** 近くの境の辺。 */
  readonly edges: readonly BoundaryEdge[];
  /** 近くの末端地物の形。 */
  readonly candidates: readonly CandidateTerminal[];
  /** 穴・飛び地の頂点が、中に居続ける親の領域。親の輪が無い頂点では省く。 */
  readonly containment?: ParentContainment;
}

/** `p` が親の外（外周の外か、親の穴の中）にあるか。境の上は中とみなす。 */
function isOutsideContainment(p: WorldCoordinate, containment: ParentContainment): boolean {
  return containmentRegions(containment).some((parent) => locate(p, regionWithVertex(parent, p)) === POINT_LOCATION.Outside);
}

/** 親の輪と同じ周に置いた吸着候補が、親の内側または境界にあるか。 */
export function parentContainsSnapCandidate(p: WorldCoordinate, containment: ParentContainment): boolean {
  return !isOutsideContainment(p, containment);
}

function regionWithVertex(parent: ParentContainment, p: WorldCoordinate): GeoPolygon {
  return parent.regionWithVertexAt?.(p) ?? parent.polygon;
}

function containmentRegions(containment: ParentContainment | undefined): readonly ParentContainment[] {
  if (containment === undefined) return [];
  return containment.additional === undefined ? [containment] : [containment, ...containment.additional];
}

/**
 * 単一頂点も集合移動と同じく、記録された始点で満たしている親の拘束を別々に使う（B173）。
 * 既に外にある親のために正しい親での動きまで止めない。ただし丸め幅内の外側判定は、
 * 従来の始点補正の対象なので棄権しない。確定時の輪の検査は変えない。
 */
export function singleParentContainmentAt(
  containment: ParentContainment | undefined,
  from: WorldCoordinate,
): ParentContainment | undefined {
  if (containment === undefined) return undefined;
  const recorded = quantizeCoordinate(from);
  const parents = containmentRegions(containment);
  const active = parents.filter(parent => {
    const region = regionWithVertex(parent, recorded);
    return locate(recorded, region) !== POINT_LOCATION.Outside || edgesWithinRounding(recorded, region).length > 0;
  });
  if (active.length === parents.length) return containment;
  const [first, ...additional] = active;
  return first === undefined ? undefined : { ...first, additional };
}

function containmentEdges(containment: ParentContainment): readonly BoundaryEdge[] {
  return containment.additional === undefined ? containment.edges : containmentRegions(containment).flatMap((parent) => parent.edges);
}

/**
 * 穴・飛び地の頂点を、親の中に留める。親の境に当たったら、残りの動きを辺に沿って滑らせる。
 * 滑れなければ、当たった所で止める。{@link MAX_SLIDE_PASSES} まで繰り返す。
 */
function constrainWithinParent(
  start: WorldCoordinate,
  rawTarget: WorldCoordinate,
  containment: ParentContainment,
  candidates: readonly CandidateTerminal[],
  otherEdges: readonly BoundaryEdge[],
): { position: WorldCoordinate; boundaries: SlideBoundary[]; collided: boolean } {
  const boundaries: SlideBoundary[] = [];
  let pos = start;
  let target = rawTarget;
  let collided = false;
  const edges = containmentEdges(containment);

  // 親の外でなく、ほかの面の中でもないこと。親の境に沿って滑った先が、別の面の中へ入るのも防ぐ。
  const isSafe = (p: WorldCoordinate): boolean =>
    !isOutsideContainment(p, containment) && isInsideAnyCandidate(p, candidates) === undefined;
  const passage: Passage = { legal: isSafe, edges: [...edges, ...otherEdges], candidates, containment };

  for (let pass = 0; pass < MAX_SLIDE_PASSES; pass += 1) {
    const motion = sub(target, pos);
    if (len(motion) < EPS) break;

    // 終点が親の中でも、途中で凹みを横切っていることがある。始点が親の中にあるときだけ、
    // 途中も調べる。
    const checkPath = isSafe(pos);
    const crossing = checkPath ? firstContact(pos, target, edges) : undefined;
    // 交差が無くても、親の境から境へ、親の外（穴の中を含む）だけを通ることがある。中点で見る。
    const throughOutside = checkPath && crossing === undefined &&
      isOutsideContainment(add(pos, { lon: motion.lon / 2, lat: motion.lat / 2 }), containment);
    // 親の中に居て、ほかの面にも入らない。そのまま動かす。
    if (!isOutsideContainment(target, containment) && crossing === undefined && !throughOutside) {
      if (isInsideAnyCandidate(target, candidates) === undefined) {
        pos = target;
      }
      // 親の中でも、別の面の中に入る。今の位置は安全なので、進まない。
      break;
    }

    // 最初に当たった親の境で止め、残りを滑らせる。
    const contact = crossing ?? firstContact(pos, target, edges);
    // 境の上にちょうどある始点から外へ向かう場合。始点での接触は交差に数えないので、最初の交差は
    // 穴の反対側の辺になる。そこへは進めないので、接している辺に沿う成分だけを残す。
    const riding = nearestEdge(pos, edges);
    if (riding !== undefined && isSafe(pos) && distanceToSegment(pos, riding.a, riding.b) <= ROUNDED_START_TOL &&
      isOutsideContainment(add(pos, { lon: (motion.lon * (contact?.t ?? 1)) / 2, lat: (motion.lat * (contact?.t ?? 1)) / 2 }), containment)) {
      const slid = slideFromContact(pos, motion, riding, passage);
      if (slid !== undefined) {
        collided = true;
        boundaries.push(slid.edge);
        pos = slid.position;
      }
      break;
    }
    if (contact === undefined) {
      // 交差が無いのに外側と判定されるとき（境の線に触れるだけなど）。一番近い辺へ滑らせると、親を
      // 横切って別の面へ飛ぶことがある。安全な所まで進むか、留まる。
      const safePrefix = largestSafePrefix(pos, target, isSafe);
      if (safePrefix !== undefined && len(sub(safePrefix, pos)) > EPS) {
        collided = true;
        const edge = nearestEdge(safePrefix, edges);
        if (edge !== undefined) {
          boundaries.push(edge);
        }
        pos = reachNear(pos, safePrefix, passage) ?? pos;
      }
      break;
    }

    const motionToContact = { lon: motion.lon * contact.t, lat: motion.lat * contact.t };
    // 交差の計算の端数で、当たった点が境のわずかに外へ出ることがある。辺の線へ投影して戻す。
    const contactPoint = projectOntoEdge(add(pos, motionToContact), contact.edge);
    const remaining = sub(target, contactPoint);
    const tangent = tangentialComponent(remaining, contact.edge.a, contact.edge.b);
    collided = true;
    boundaries.push(contact.edge);

    // 当たった点に行けなければ、今の位置に留まる。
    const safeContact = reachNear(pos, contactPoint, passage) ?? pos;

    // 滑った先も、辺の線へ投影する。
    const side = sideOf(contact.edge.a, contact.edge.b, pos);
    const newTarget = slideGoal(projectOntoEdge(add(contactPoint, tangent), contact.edge), contact.edge, side, isSafe);
    if (newTarget === undefined) {
      // 同じ側に目盛りの点が無ければ、滑らずに当たった所で止まる。
      pos = safeContact;
      break;
    }
    pos = safeContact;
    target = newTarget;
  }

  return { position: pos, boundaries, collided };
}

/** start→target の上で、居てよい一番遠い点。二分探索で求める。`start` は居てよい点であること。 */
function largestSafePrefix(
  start: WorldCoordinate,
  target: WorldCoordinate,
  isSafe: (p: WorldCoordinate) => boolean,
): WorldCoordinate | undefined {
  const motion = sub(target, start);
  if (len(motion) < EPS) return undefined;
  if (isSafe(target)) return target;
  const pointAt = (t: number): WorldCoordinate => add(start, { lon: motion.lon * t, lat: motion.lat * t });
  return pointAt(largestLegalBelow((t) => isSafe(pointAt(t)), 1));
}

/** `p` を、辺 [a, b] を延ばした線へ投影した点。交差の計算の端数を取り除く。 */
function projectOntoEdge(p: WorldCoordinate, edge: BoundaryEdge): WorldCoordinate {
  const ab = sub(edge.b, edge.a);
  const ab2 = dot(ab, ab);
  if (ab2 < EPS2) return p;
  const k = dot(sub(p, edge.a), ab) / ab2;
  return add(edge.a, { lon: ab.lon * k, lat: ab.lat * k });
}

/** 始点が候補の境界の上とみなせる距離（量子化の目盛り 1e-7 度の丸め 1 個ぶん強）。 */
const ROUNDED_START_TOL = 1.5e-7;

function distanceToSegment(p: WorldCoordinate, a: WorldCoordinate, b: WorldCoordinate): number {
  const ab = sub(b, a);
  const ab2 = dot(ab, ab);
  const k = ab2 < EPS2 ? 0 : Math.max(0, Math.min(1, dot(sub(p, a), ab) / ab2));
  return len(sub(p, add(a, { lon: ab.lon * k, lat: ab.lat * k })));
}

function sameSegment(a: WorldCoordinate, b: WorldCoordinate, c: WorldCoordinate, d: WorldCoordinate): boolean {
  const eq = (u: WorldCoordinate, v: WorldCoordinate): boolean => len(sub(u, v)) < EPS;
  return (eq(a, c) && eq(b, d)) || (eq(a, d) && eq(b, c));
}

/**
 * 始点が候補の中と読まれたのは、境の上の点が丸められただけか。そうなら、外へ離れる動きを
 * 止めない。次の全部を満たすときだけ真。
 *
 * - 始点が、候補の境のちょうど 1 本の辺から、丸めの幅の中にある（角と細い面は 2 本以上になる）。
 * - 動く先が、どの候補の中でもない。境の上は、始点と同じ辺の上だけよい。
 * - 途中で、その 1 本のほかの辺と交わらない。
 */
function leavesFromRoundedStart(
  start: WorldCoordinate,
  target: WorldCoordinate,
  owner: CandidateTerminal,
  candidates: readonly CandidateTerminal[],
  edges: readonly BoundaryEdge[],
): boolean {
  const boundaryTargetOwners: CandidateTerminal[] = [];
  for (const c of candidates) {
    const loc = locate(target, c.polygon);
    if (loc === POINT_LOCATION.Inside) return false;
    if (loc === POINT_LOCATION.Boundary) boundaryTargetOwners.push(c);
  }
  const near = edgesWithinRounding(start, owner.polygon);
  if (near.length !== 1) return false;
  const [na, nb] = near[0]!;
  // 境の上に着くなら、始点と同じ辺の上だけを通す。
  if (
    boundaryTargetOwners.some((c) => c !== owner) ||
    (boundaryTargetOwners.length > 0 && distanceToSegment(target, na, nb) > EPS)
  ) {
    return false;
  }
  const crosses = (a: WorldCoordinate, b: WorldCoordinate): boolean =>
    !sameSegment(a, b, na, nb) && crossingParameter(start, target, a, b) !== undefined;
  for (const c of candidates) {
    for (const ring of c.polygon) {
      for (let i = 0; i < ring.length; i += 1) {
        if (crosses(ring[i]!, ring[(i + 1) % ring.length]!)) return false;
      }
    }
  }
  return !edges.some((e) => crosses(e.a, e.b));
}

/**
 * 記録にある頂点の位置を、ドラッグの始点にする。丸めで隣のわずかに内側か、親のわずかに外側と
 * 判定されるなら、来た側の点へ戻す。戻せなければ undefined。
 */
function recordedStart(
  origin: WorldCoordinate,
  candidates: readonly CandidateTerminal[],
  containment: ParentContainment | undefined,
  legal: (p: WorldCoordinate) => boolean,
): WorldCoordinate | undefined {
  if (legal(origin)) return origin;
  const rings = isInsideAnyCandidate(origin, candidates)?.polygon ??
    containmentRegions(containment).map((c) => regionWithVertex(c, origin)).find((region) => locate(origin, region) === POINT_LOCATION.Outside);
  return rings === undefined ? undefined : returnAcross(origin, rings, legal);
}

/**
 * 頂点がほかの面の中へ入らないように、動く先を制限する。最初に当たった境で止め、残りの動きを辺に
 * 沿って滑らせる。{@link MAX_SLIDE_PASSES} まで繰り返す。当たらなければ、動く先をそのまま返す。
 */
export function constrainSlide(input: SlideInput): SlideResult {
  const { edges, candidates } = input;
  const boundaries: SlideBoundary[] = [];
  // 始点と動く先を、先に目盛りへそろえる。-5e-324 のような極端に小さい値が残ると、交差が無いのに
  // 外側と判定され、離れた所へ飛ぶことがある。
  const pressed = quantizeCoordinate(input.start);
  const containment = singleParentContainmentAt(input.containment, input.origin ?? pressed);
  const startLegal = (p: WorldCoordinate): boolean => isInsideAnyCandidate(p, candidates) === undefined &&
    (containment === undefined || !isOutsideContainment(p, containment));
  const origin = input.origin === undefined
    ? undefined : recordedStart(quantizeCoordinate(input.origin), candidates, containment, startLegal);
  const start = origin ?? pressed;
  const outside = (p: WorldCoordinate): boolean => isInsideAnyCandidate(p, candidates) === undefined;
  const passage: Passage = { legal: outside, edges, candidates };
  let pos = start;
  let target = quantizeCoordinate(input.target);
  let collided = false;

  for (let pass = 0; pass < MAX_SLIDE_PASSES; pass += 1) {
    const motion = sub(target, pos);
    if (len(motion) < EPS) break;

    // 始点がもう候補の中か境の上にある。入り込む成分を落とし、辺に沿う成分だけを残す。
    const startInside = isInsideAnyCandidate(pos, candidates);
    if (startInside !== undefined) {
      const edge = nearestEdge(pos, edges, startInside.featureId);
      // 丸めで境のわずかに中と読まれた始点から、外へ離れる動きは止めない。
      if (leavesFromRoundedStart(pos, target, startInside, candidates, edges)) {
        pos = target;
        break;
      }
      if (edge === undefined) break; // 滑る辺が無い。
      // 持ち主は、始点がわずかに中にあるので、横切るかを調べない。当たったとするのは、
      // 滑ったときだけ。
      const slid = slideFromContact(pos, motion, edge, passage, startInside);
      if (slid === undefined) break;
      collided = true;
      boundaries.push(slid.edge);
      pos = slid.position;
      break;
    }

    const contact = firstContact(pos, target, edges);
    // 最初の交差まで（無ければ動く先まで）の線分。境の上の始点からそのまま中へ向かう動きは、
    // 交差では見つからないので、この線分の中点で見る。
    const legEnd =
      contact === undefined
        ? target
        : projectOntoEdge(add(pos, { lon: motion.lon * contact.t, lat: motion.lat * contact.t }), contact.edge);
    const entered = legEntersCandidate(pos, legEnd, candidates);
    // 境の上から中へ向かうか、交差が無いまま中に着く（頂点のすぐ手前から入る）なら、始点に近い辺に
    // 沿う成分だけを残す。
    const penetrated = entered ?? (contact === undefined ? isInsideAnyCandidate(target, candidates) : undefined);
    if (penetrated !== undefined) {
      const edge = nearestEdge(pos, edges, penetrated.featureId);
      if (edge === undefined) {
        // 滑る辺が無いので、今の位置で止まる。
        return { position: pos, boundaries, collided: collided || boundaries.length > 0 };
      }
      // 入り込む動きは、滑れずに留まっても当たったと言う。
      collided = true;
      const slid = slideFromContact(pos, motion, edge, passage);
      boundaries.push(slid?.edge ?? edge);
      pos = slid?.position ?? pos;
      break;
    }
    if (contact === undefined) {
      pos = target;
      break;
    }

    // 当たった所まで進み、残りを滑らせる。当たった点は辺の線へ投影してある（`legEnd`）。
    // 投影しないと、斜めの辺では計算の端数で内側と判定される。
    const contactPoint = legEnd;
    const remaining = sub(target, contactPoint);
    const tangent = tangentialComponent(remaining, contact.edge.a, contact.edge.b);
    collided = true;
    boundaries.push(contact.edge);

    // 滑った先も、辺の線へ投影する。
    const side = sideOf(contact.edge.a, contact.edge.b, pos);
    const newTarget = slideGoal(projectOntoEdge(add(contactPoint, tangent), contact.edge), contact.edge, side, outside);
    const reached = reachNear(pos, contactPoint, passage);
    if (reached === undefined) break; // 来た側に目盛りの点が無い（狭いすき間）。確かめた位置に留まる。
    pos = reached;
    // 同じ側に目盛りの点が無ければ、滑らずに当たった所で止まる。
    if (newTarget === undefined) break;
    // 次の繰り返しで、滑る目標へ向かう。途中に壁があれば、そこで止まる。
    target = newTarget;
  }

  // 確かめる前に、目盛りへそろえる。返すのは丸めた値なので、丸めた値で確かめないと、
  // 丸めで中へ入った点を見落とす。
  pos = quantizeCoordinate(pos);

  // 最後にもう一度、どの面の中でもないことを確かめる。中なら始点へ戻す。
  if (!outside(pos)) pos = start;

  // 穴・飛び地の頂点は、親の中にも留める。ほかの面との制限を通した後に行う。
  if (containment !== undefined) {
    // 親の制限で動いた先が別の面の中になったときに、戻る位置。
    const preContainmentPos = pos;
    const within = constrainWithinParent(start, pos, containment, candidates, edges);
    // ここも、目盛りへそろえた値で確かめる。
    const satisfiesBoth = (p: WorldCoordinate): boolean =>
      !isOutsideContainment(p, containment) && isInsideAnyCandidate(p, candidates) === undefined;
    pos = quantizeCoordinate(within.position);
    for (const b of within.boundaries) boundaries.push(b);
    collided = collided || within.collided;
    // 親の制限の後にも、親の中にあることと、別の面の中でないことの両方を確かめる。だめなら、親の
    // 制限の前の位置、それもだめなら始点へ戻す。制限の前の位置は親の外にあることがあるので、これも
    // 両方を確かめる。
    if (!satisfiesBoth(pos)) {
      const directWithin = !satisfiesBoth(start) ||
        firstContact(start, preContainmentPos, containmentEdges(containment)) === undefined;
      pos = directWithin && satisfiesBoth(preContainmentPos) ? preContainmentPos : start;
    }
  }

  // もう目盛りにそろっているが、必ずそろえて返す。
  const committed = quantizeCoordinate(pos);

  // 始点へ戻したなら、当たったとは報告しない。頂点が動いていないのに、触れていない辺が強調される。
  if (len(sub(committed, start)) < EPS) {
    // 動けなかったら押した点を返す。押した点のままなら、離しても何も確定しない。
    return { position: pressed, boundaries: [], collided: false };
  }

  return {
    position: committed,
    boundaries,
    collided: collided || boundaries.length > 0,
  };
}

// まとめて動かすときの制限。
//
// - 向きは、つかんだ頂点が決める。つかんだ頂点は 1 つだけのときと同じに滑り、吸着する。
// - 残りの頂点は、動く量だけを縮める（0〜1 倍）。向きは変えないので、形は崩れない。
//
// どの頂点も始点では居てよい所にあり、境をまたがない間はずっと居てよい所にある。だから、
// 動ける量は頂点ごとに 0 から始まる 1 つの範囲になり、全部の頂点の一番小さい上限が答えになる。
// 上限は {@link firstContact} で求まる。
//
// - 当たる面の辺は、一部でなく全部を渡すこと。
// - つかんだ頂点の動きも縮めるだけにすると、辺に沿って滑れず、壁で止まってしまう。だから、
//   滑らせてから縮める。

/**
 * 一緒に動く頂点 1 つ。障害物は、その頂点の通り道の近くで絞ったものを渡す。つかんだ頂点は
 * {@link SetSlideInput} が持つ。
 *
 * 動く頂点につながる辺は、どの頂点の壁にもしない。動く頂点を引く面も、候補に入れない。
 */
export interface MovingVertexConstraint {
  /** 頂点の番号。 */
  readonly vertexId: string;
  /** 記録にある位置。動く量は、ここから測る。 */
  readonly from: WorldCoordinate;
  readonly edges: readonly BoundaryEdge[];
  readonly candidates: readonly CandidateTerminal[];
  readonly containment?: ParentContainment;
}

/**
 * {@link constrainSlide} の入力と、一緒に動く頂点。
 *
 * `start` と `target` は、同じ連続した経度で渡す（日付変更線を越えても畳まない）。その差が、
 * 引いた向きと量になる。`target` だけを畳むと、反対回りにほぼ 1 周引いたと読まれる。
 * `primaryFrom` と、一緒に動く頂点の `from` は記録の座標で、周が違ってもよい。
 */
export interface SetSlideInput extends SlideInput {
  /**
   * つかんだ頂点の、記録にある位置。動く量は、ここから測る。
   * 押した点（{@link SlideInput.start}）とは数 px ずれる。
   */
  readonly primaryFrom: WorldCoordinate;
  /** 一緒に動く頂点。空なら、1 つだけ動かすときと同じ。 */
  readonly companions: readonly MovingVertexConstraint[];
}

export interface SetSlideResult extends SlideResult {
  /**
   * 全部の頂点が、記録にある位置から動く量。`moveDraggedVertexSet` が
   * {@link SlideResult.position} から求める値と同じ。
   */
  readonly delta: { readonly dLon: number; readonly dLat: number };
  /** 一緒に動く頂点などのために、動きを縮めたか。 */
  readonly retracted: boolean;
}

interface ScaleLimit {
  readonly scale: number;
  /** {@link scale} を決めた境。強調に使う。 */
  readonly edge?: BoundaryEdge;
}

/**
 * 動く頂点を `offset` だけずらしたときの、親の形。{@link ParentContainment.regionAtScaledDelta}
 * が無ければ、{@link ParentContainment.polygon} を使う。
 */
function containmentRegionAt(
  containment: ParentContainment,
  offset: { lon: number; lat: number },
): GeoPolygon {
  return containment.regionAtScaledDelta === undefined
    ? containment.polygon
    : containment.regionAtScaledDelta(offset);
}

/** `p` が、`offset` だけずらした親の外にあるか。 */
function isOutsideContainmentAt(
  p: WorldCoordinate,
  containment: ParentContainment,
  offset: { lon: number; lat: number },
): boolean {
  return locate(p, containmentRegionAt(containment, offset)) === POINT_LOCATION.Outside;
}

const ZERO_OFFSET = { lon: 0, lat: 0 } as const;

/**
 * 短いほうへ畳んだ移動量 `delta` を、引いた経度の量 `pulledLon` の周へ戻す。壁・面・親と
 * 比べるときは、いつもこれで測る。畳んだままだと、東へ 250 度引いた先が、西へ 110 度の位置と
 * 判定される。
 */
const onPulledTurn = (delta: { readonly dLon: number; readonly dLat: number }, pulledLon: number): { lon: number; lat: number } =>
  ({ lon: delta.dLon + Math.round((pulledLon - delta.dLon) / LONGITUDE_PERIOD) * LONGITUDE_PERIOD, lat: delta.dLat });

/**
 * 頂点ごとに、どちらの制限を使うかを、記録にある位置で決める。すでに面の中にあるなら面の制限を、
 * すでに親の外にあるなら親の制限を使わない。使うと、その頂点のせいで全体が動けなくなる。片方が
 * 使えなくても、もう片方は使う。
 */
function premisesOf(
  from: WorldCoordinate,
  candidates: readonly CandidateTerminal[],
  containment: ParentContainment | undefined,
): { readonly enforceCandidates: boolean; readonly parents: readonly ParentContainment[] } {
  return {
    enforceCandidates: isInsideAnyCandidate(from, candidates) === undefined,
    // 壊れた親が1つあっても、残る正しい親の拘束は棄権しない。
    parents: containmentRegions(containment).filter((parent) => !isOutsideContainmentAt(from, parent, ZERO_OFFSET)),
  };
}

/**
 * 動かした後の点 `moved` が、使う制限を全部満たすか。親は `offset` だけずらした形で見る。
 * つかんだ頂点と一緒に動く頂点で同じ判定を使うため、動かした後の点を渡す。
 */
function movedPointLegal(
  moved: WorldCoordinate,
  candidates: readonly CandidateTerminal[],
  offset: { lon: number; lat: number },
  premises: ReturnType<typeof premisesOf>,
): boolean {
  if (premises.enforceCandidates && isInsideAnyCandidate(moved, candidates) !== undefined) {
    return false;
  }
  return !premises.parents.some((parent) => isOutsideContainmentAt(moved, parent, offset));
}

/**
 * 線分 from→to の途中が、面の中も親の外も通らないか。境から境へ、面の中だけを通る線分は、
 * 辺との交差でも着いた先でも見つからない。途中に交差が無い線分を渡すので、中点で見る。
 * 親も動くときは、半分だけ動いた形と比べる。
 */
function movedLegLegal(
  from: WorldCoordinate,
  to: WorldCoordinate,
  candidates: readonly CandidateTerminal[],
  premises: ReturnType<typeof premisesOf>,
): boolean {
  const half = { lon: (to.lon - from.lon) / 2, lat: (to.lat - from.lat) / 2 };
  return movedPointLegal(add(from, half), candidates, half, premises);
}

/**
 * 一緒に動く頂点が、`from` から `to` まで、動かない辺をまたがず、面の中や親の外も通らずに
 * 行けるか。
 */
function movedPathClear(
  from: WorldCoordinate,
  target: WorldCoordinate,
  obstacles: Pick<MovingVertexConstraint, 'edges' | 'candidates'>,
  premises: ReturnType<typeof premisesOf>,
): boolean {
  const to = quantizeCoordinate(target);
  return (!premises.enforceCandidates || firstContact(from, to, obstacles.edges) === undefined) &&
    premises.parents.every((parent) => firstContact(from, to, parent.edges) === undefined) &&
    movedLegLegal(from, to, obstacles.candidates, premises);
}

/**
 * `legal(s)` が真になる、0 以上 `hi` 未満の一番大きい s。二分探索で求める。`legal(0)` は真、
 * `legal(hi)` は偽であること。交差が無いのに着いた先がだめなときに使う。親の形も
 * s で変わるので、点でなく s で探す。40 回で、目盛りより十分に細かくなる。
 */
function largestLegalBelow(legal: (s: number) => boolean, hi: number): number {
  let lo = 0;
  let high = hi;
  for (let i = 0; i < 40; i += 1) {
    const mid = (lo + high) / 2;
    if (legal(mid)) lo = mid;
    else high = mid;
  }
  return lo;
}

/**
 * この頂点が `d` の向きに動ける量（0〜`hi`）と、止めた境。
 *
 * まず辺との交差で求める。境に触れるだけのときは交差が出ないので、着いた先も確かめ、
 * だめなら二分探索をする。
 *
 * 親の形は動く量で変わるが、渡される親の辺は両端が動かないものだけなので、交差の計算はそのまま
 * 使える。
 *
 * 始点がもう制限に反しているなら、その制限だけを使わない（{@link premisesOf}）。両方をやめると
 * 壁を通り抜け、0 を返すとドラッグが固まる。
 */
function admissibleScale(
  from: WorldCoordinate,
  d: { lon: number; lat: number },
  hi: number,
  edges: readonly BoundaryEdge[],
  candidates: readonly CandidateTerminal[],
  containment: ParentContainment | undefined,
): ScaleLimit {
  if (hi <= 0) return { scale: 0 };
  const at = (s: number): WorldCoordinate => ({
    lon: from.lon + d.lon * s,
    lat: from.lat + d.lat * s,
  });
  const insideCandidate = (p: WorldCoordinate): boolean =>
    isInsideAnyCandidate(p, candidates) !== undefined;
  // 親は、動いた量と同じだけ動かした形で見る。制限は、始点で満たしているものだけを使う
  // （{@link premisesOf}）。
  const premises = premisesOf(from, candidates, containment);
  const { enforceCandidates, parents } = premises;
  const outsideParentAt = (s: number, p: WorldCoordinate): boolean =>
    parents.some((parent) => isOutsideContainmentAt(p, parent, { lon: d.lon * s, lat: d.lat * s }));

  const target = at(hi);
  let scale = hi;
  let edge: BoundaryEdge | undefined;

  if (enforceCandidates) {
    const otherContact = firstContact(from, target, edges);
    if (otherContact !== undefined) {
      scale = otherContact.t * hi;
      edge = otherContact.edge;
    }
  }
  for (const parent of parents) {
    // 親の辺は両端が動かないものだけなので、動く量によらない。
    const parentContact = firstContact(from, target, parent.edges);
    if (parentContact !== undefined && parentContact.t * hi < scale) {
      scale = parentContact.t * hi;
      edge = parentContact.edge;
    }
  }

  // 交差では見つからないふれあいを、着いた先で確かめる。
  const legalAtScale = (s: number): boolean => {
    const p = at(s);
    if (enforceCandidates && insideCandidate(p)) return false;
    if (outsideParentAt(s, p)) return false;
    return true;
  };
  // 着いた先が合法でも、そこまでの区間が面の中や親の外を通るなら、入る手前まで戻す。
  const illegalAt = !movedLegLegal(from, at(scale), candidates, premises) ? scale / 2 : !legalAtScale(scale) ? scale : undefined;
  if (illegalAt !== undefined) {
    const safe = largestLegalBelow(legalAtScale, illegalAt);
    if (safe < scale) {
      scale = safe;
      if (edge === undefined) {
        const all = containment === undefined ? edges : [...edges, ...containmentEdges(containment)];
        edge = nearestEdge(at(scale), all);
      }
    }
  }
  return edge === undefined ? { scale } : { scale, edge };
}

/**
 * 目盛りに丸めた移動量が制限に反したとき、量を半分にして試す回数。丸めのずれは目盛りの
 * 半分までなので、1〜2 回で足りる。最後は 0（動かさない）になる。
 */
const QUANTIZED_RETRY_RUNGS = 4;

/**
 * 丸めると斜めの辺のわずかに中へ入るとき、手前へ戻す量（目盛りの数）。小さい順に試す。
 * 先に量を半分にすると、辺まで動けるのに途中で止まって見える。
 */
const GRID_RETREAT_CELLS = [1, 4, 16, 64] as const;

/**
 * まとめて動かすときに、全部の頂点が、ほかの面に入らず親からも出ないように制限する。全部の頂点を
 * 同じ量だけ動かす。
 *
 * 1. つかんだ頂点を {@link constrainSlide} で滑らせる。
 * 2. 動く量を、一緒に動く頂点の全部が動ける量まで縮める。
 * 3. 縮めたら、つかんだ頂点もまっすぐ動くので、もう一度確かめる。滑った道は曲がっていて、
 *    まっすぐ縮めると角を横切ることがある。
 *
 * 一緒に動く頂点が無ければ、1 の結果をそのまま返す。
 *
 * 縮めたときは、頂点ごとの位置でなく、動く量を目盛りへそろえる。位置ごとに丸めると形が崩れる。
 * 縮めなければ丸めない。滑り・吸着の位置に、ずれずに着く。
 *
 * 経度の向きは、引いた向きで測る。{@link rigidMoveDelta} の差は短いほうへ畳んであり、
 * 半周を超える動きでは反対向きになる（東へ 200 度は、西へ 160 度）。そのまま縮めると、
 * 反対側の壁で止まる。そこで、引いた量との違いの周（360 度の整数倍）を足して使う。
 * 縮めなかったときに返す `delta` は、`moveDraggedVertexSet` と同じ、畳んだ差。
 *
 * 障害物と返す位置は、押した点（`input.start`）の周にある。つかんだ頂点の記録の座標は [-180,
 * 180) に畳んであるので、押した点の周へ寄せてから使う。
 */
export function constrainSetSlide(input: SetSlideInput): SetSlideResult {
  const base = constrainSlide(input);
  const { companions, primaryFrom } = input;
  const measured = rigidMoveDelta(primaryFrom, base.position);
  const asDelta = { dLon: measured.dLon, dLat: measured.dLat };
  const pressShift = Math.round((input.start.lon - primaryFrom.lon) / LONGITUDE_PERIOD) * LONGITUDE_PERIOD;
  const onPress = (c: WorldCoordinate): WorldCoordinate =>
    pressShift === 0 ? c : quantizeCoordinate(createCoordinate(c.lon + pressShift, c.lat));
  const primaryOnPress = onPress(primaryFrom);

  // 一緒に動く頂点が無いか、動いていなければ、1 つだけのときの結果をそのまま返す。
  if (companions.length === 0) {
    return { ...base, delta: asDelta, retracted: false };
  }
  const gestureTurns = Math.round(
    (base.position.lon - pressShift - primaryFrom.lon - measured.dLon) / LONGITUDE_PERIOD,
  );
  const d = { lon: measured.dLon + gestureTurns * LONGITUDE_PERIOD, lat: measured.dLat };
  if (len(d) < EPS) {
    return { ...base, delta: asDelta, retracted: false };
  }

  // 手順 2。
  let scale = 1;
  let blocker: BoundaryEdge | undefined;
  for (const companion of companions) {
    const limit = admissibleScale(
      companion.from,
      d,
      scale,
      companion.edges,
      companion.candidates,
      companion.containment,
    );
    if (limit.scale < scale) {
      scale = limit.scale;
      // 境に触れるだけで決まった上限には辺が無い。先に見つけた辺を消さずに残し、強調に使う。
      blocker = limit.edge ?? blocker;
    }
    if (scale <= 0) {
      scale = 0;
      break;
    }
  }

  // 手順 3。
  if (scale < 1) {
    const primaryLimit = admissibleScale(
      primaryOnPress,
      d,
      scale,
      input.edges,
      input.candidates,
      input.containment,
    );
    if (primaryLimit.scale < scale) {
      scale = primaryLimit.scale;
      blocker = primaryLimit.edge ?? blocker;
    }
  }

  // 実際に確定する値で、もう一度確かめる。丸めで目盛りの半分までずれるので、だめなら量を半分にして
  // 試す。最後は 0 になる。
  //
  // 確定では、つかんだ頂点の位置だけが渡り、残りの頂点の量は、その位置から引き算で求め直す。
  // 末尾の桁がずれるだけで、境の上の頂点が中と読まれることがあるので、ここでも同じ順で、
  // 位置を作ってから量を求める。
  const trialAt = (
    s: number,
  ): { position: WorldCoordinate; delta: { dLon: number; dLat: number } } => {
    // 量でなく、つかんだ頂点の位置を目盛りへそろえる。移動量は、記録の周で求める。360 度を足した
    // 位置との差で求めると、端数が混じって、壁にちょうど接する頂点が内側と判定される。
    const position = quantizeCoordinate(
      createCoordinate(
        primaryFrom.lon + quantizeScalar(d.lon * s),
        primaryFrom.lat + quantizeScalar(d.lat * s),
      ),
    );
    const applied = rigidMoveDelta(primaryFrom, position);
    return { position: onPress(position), delta: { dLon: applied.dLon, dLat: applied.dLat } };
  };
  // どの制限を使うかは、記録にある位置で 1 度だけ決め、最後の確かめでも同じものを使う。
  const primaryPremises = premisesOf(primaryOnPress, input.candidates, input.containment);
  const companionPremises = companions.map((c) => premisesOf(c.from, c.candidates, c.containment));
  // すべての頂点が許可された範囲内にあるか。細い面では、丸めた後の点が反対側へ出ることがあるので、
  // 着いた先だけでなく、途中も調べる。`offset` は、引いた向きの周の移動量（{@link onPulledTurn}）。
  const movingSetLegal = (position: WorldCoordinate, offset: { lon: number; lat: number }): boolean => {
    if (!movedPointLegal(position, input.candidates, offset, primaryPremises)) {
      return false;
    }
    for (let i = 0; i < companions.length; i += 1) {
      const c = companions[i]!;
      const moved = add(c.from, offset);
      if (!movedPointLegal(moved, c.candidates, offset, companionPremises[i]!) ||
        !movedPathClear(c.from, moved, c, companionPremises[i]!)) {
        return false;
      }
    }
    return true;
  };
  const legalTrial = (s: number): ReturnType<typeof trialAt> | undefined => {
    const trial = trialAt(s);
    const offset = onPulledTurn(trial.delta, d.lon * s);
    return movedPathClear(primaryOnPress, add(primaryOnPress, offset), input, primaryPremises) &&
      movingSetLegal(trial.position, offset) ? trial : undefined;
  };

  // 縮めなかったときも、確かめを省かない。交差では見つからない当たりがある。通れば手順
  // 1 の結果をそのまま返し、だめなら縮める。
  if (scale >= 1) {
    if (movingSetLegal(base.position, onPulledTurn(asDelta, d.lon))) {
      return { ...base, delta: asDelta, retracted: false };
    }
    scale = 1;
  }

  let committed: ReturnType<typeof trialAt> | undefined;
  const cell = 1 / (QUANTIZE_SCALE * Math.max(len(d), EPS));
  const retreats = [0, ...GRID_RETREAT_CELLS].map((cells) => scale - cells * cell).filter((s) => s > 0);
  const halvings = Array.from({ length: QUANTIZED_RETRY_RUNGS - 1 }, (_, i) => scale / 2 ** (i + 1));
  for (const s of [...retreats, ...halvings]) {
    committed = legalTrial(s);
    if (committed !== undefined) break;
  }
  const finalDelta = committed?.delta ?? { dLon: 0, dLat: 0 };
  const position = committed?.position ?? primaryOnPress;

  // 動く量が 0 なら、当たったとは報告しない。
  if (finalDelta.dLon === 0 && finalDelta.dLat === 0) {
    return { position, boundaries: [], collided: false, delta: finalDelta, retracted: true };
  }

  const boundaries: SlideBoundary[] = [...base.boundaries];
  if (blocker !== undefined) {
    boundaries.push(blocker);
  }
  return { position, boundaries, collided: true, delta: finalDelta, retracted: true };
}

/**
 * つかんだ頂点を `snapPosition` へ吸着させたとき、一緒に動く頂点の全部が、途中も着いた先も
 * 居てよい所にあるか。
 *
 * 吸着すると、全部の頂点が、吸着先までの差だけ動く。だめな頂点があれば、呼び出し側は
 * 吸着をやめる。つかんだ頂点だけを吸着させると、形が崩れる。`pulledLon` は、引いた経度の
 * 量（半周を超えたときの向きに使う）。
 */
export function setDeltaAdmitsSnap(
  primaryFrom: WorldCoordinate,
  snapPosition: WorldCoordinate,
  companions: readonly MovingVertexConstraint[],
  pulledLon: number,
): boolean {
  const offset = onPulledTurn(rigidMoveDelta(primaryFrom, snapPosition), pulledLon);
  for (const companion of companions) {
    const moved = add(companion.from, offset);
    const premises = premisesOf(companion.from, companion.candidates, companion.containment);
    if (!movedPointLegal(moved, companion.candidates, offset, premises) ||
      !movedPathClear(companion.from, moved, companion, premises)) {
      return false;
    }
  }
  return true;
}
