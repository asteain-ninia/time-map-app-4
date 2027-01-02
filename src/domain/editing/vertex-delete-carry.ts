// 形が残る頂点の削除を、同じ地物のより新しい錨へ引き継ぐ（技術方針 §6.22）。
//
// 歴史の錨はその年の全部を持つので、T で削除しても、より新しい錨には頂点が残っている。
// 引き継がないと、次の錨の年から頂点が戻る（1300 年に改名した後、1100 年で角を削除すると、
// 1300 年から角が戻る）。
//
// 対象は、削除した地物の歴史と、その直轄領の歴史の、T より新しい錨だけ。年の順に 1 本の記録として
// 見る。直轄領は国の土地の残りを写した記録なので、国と同じ頂点を持つ。ほかの地物の記録は変えない
// （一直線上の共有頂点は、`shared-vertex-delete.ts` が隣からも消す）。T に直轄領だけの国を
// 直したときは、国が 1 枚の面へ戻る年からの国の錨も見る。頂点を引いていない錨は飛ばす。
//
// 直轄領から外さないのは、次のどれかのとき。外すと、国の中に、誰の土地でもない所か重なる
// 所ができる。下位領域は、その錨が効く年の、同じ国の下の全部の階層を見る。
//   a. 下位領域が、外す頂点（輪ごとなら、その輪のどれかの頂点）と同じ点に頂点を持つ。
// 番号は違ってもよい。
//   b. 外して増減する土地に、下位領域が重なるか、外した後の辺の途中に、下位領域の頂点が乗る。
//   c. 頂点の隣が、下位領域が国の辺の途中に触れる点（{@link isTouchPointOn}）。
// 国の角を外したときと、増減する土地が違う。
//   d. 直轄領の輪が新しく自分と交わるか、輪の入れ子が崩れる。
//
// 次の錨では外さず、そこから先も見ない。直轄領が 2・3 と a〜d で止まるときは、直轄領だけが止まり、
// 国自身の錨へは引き継ぐ。国が 1 枚の面に戻った後の直轄領は、その面から作った記録なので、
// また引き継ぐ。
//   1. 頂点を、T の直前と別の点に持つ錨（利用者がその年に動かした）。ほかの頂点だけが動いた錨には
//      当てる。
//   2. 外すと地物が成り立たない錨と、T では消えなかった輪が消える錨。
//   3. 外すと、その錨の効く年に、新しく辺の途中に乗る頂点（T 字）ができる錨。
//
// 外すのは、T で外した輪と同じ番号の輪から。その輪が頂点を引いていなければ、頂点を引く、
// 種類が同じで囲む所が重なる輪から外す。1 つの輪が分かれると、元の番号は片方だけが持つ
// （`promotion/ring-identity.ts`）ので、同じ土地でも番号が違うことがある。
//
// 番号の違う領土の輪が、利用者がその年に新しく描いた飛び地なら、外さずに止まる。次のどれかなら、
// 元の土地が分かれた片とみなして外し、どれでもなければ描いた飛び地とみなす。
//   1. 元の土地から引き継いだ頂点が 2 つ以上ある。数えるのは、T までにこの地物が引いた頂点と、
//      T より新しい年に T の輪と同じ番号の輪が引いた頂点。
//   2. 元の土地の中に収まり、引き継いでいない角が全部、元の輪の辺の途中に乗るか、ほかの面も引く
//      頂点である。重なりの解決・分割・穴あけは土地を削るだけなので、アプリが作る
//      角はこのどちらかになる。
//   3. 1 つ古い年の土地から、ほかの面に渡した所だけを除いた残りで、頂点を外した輪から切り離された
//      片である（{@link leftByCession}）。形が同じだけでは決めない。より古い年に描いた飛び地の
//      写しも当たるため。
//   4. より古い錨で、3 に当たる片としてこの頂点を外した輪と、同じ番号である。1・2 だけに当たった
//      輪は、読み違えのことがあるので、番号が同じでも続けない。
//
// - 国と直轄領の記録は、合わせて 1 つの地物の記録として読む。直轄領に描いた飛び地で止まるときは、
//   国自身の錨にも引き継がない。
// - 3・4 で外した頂点は、その錨から先では、外すと輪が壊れるか、ほかの面と新しく重なる錨で止める
//   （{@link breaksRings}・{@link growsOverOthers}）。確定の検査に断らせると、角を残せば通る削除が
//   通らなくなる。
// - 元の頂点を 2 つ使って描いた飛び地は、1 と見分けられないので外す。輪を誰が作ったかの記録は無い。
//
// T で穴・飛び地がなくなったときは、頂点ごとでなく、同じ輪を丸ごと外すか、そのまま残す。
// 頂点の番号と座標（一周する輪は内側の極も）が T の直前と全部同じなら外し、違えば（利用者が
// 描き直した形なので）残して止まる。頂点ごとに外すと、誰も描いていない形ができる。一緒に消える中の
// 飛び地も同じに比べる。
// - 輪の無い錨は飛ばし、2 に当たる錨では残して止まる。
// - 番号が違っても、写しのままの輪があれば外す。写しも同じ番号の輪も無く、同じ土地を囲む
//   輪があれば、描き直した形とみなして止まる。
//
// 形の変わった錨に新しい重なり・自己交差・穴のはみ出しができるかは、確定の検査が見る。
// 変わらない錨・系列は同じ参照のまま返す。

import { createAnchorSnapshot } from '../anchor';
import { intersectIntervals, overlapsAny, type TimeInterval } from '../affiliation/series-intervals';
import { effectiveEnd, resolveAt, withEntrySnapshot, type AnchorEntry } from '../anchor-series';
import type { WorldCoordinate } from '../coordinate';
import { FEATURE_KIND, isDirectDomainLeaf, referencedVertexIds, type Feature } from '../feature';
import { alignMultiPolygon, samePointAcrossSeam, samePointKey } from '../geo/seam';
import { grownFlaw, NO_FLAWS, ringCoordinates, ringFlaws, type RingFlaws } from '../geometry/ring-flaws';
import { locatePointInMultiPolygon, POINT_LOCATION, ringIsCollinear } from '../geometry/predicates';
import { existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
import type { FeatureId, RingId, VertexId } from '../ids';
import { liesMidEdge } from '../knife/split-geometry';
import type { FeatureHistory } from '../persistence/serialize';
import { createTerritoryRing, RING_KIND, type Ring } from '../ring';
import { validateRingHierarchy } from '../ring-hierarchy';
import type { Calendar } from '../time/calendar';
import { landOfShape, landPieces, landsShareLand, landWithin, sameLand, subtractLand, type Land } from '../promotion/land';
import { midEdgeIndexOnRing } from '../promotion/mid-edge-contact';
import { insideOfRing } from '../promotion/ring-identity';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertexStore, getVertex, type VertexStore } from '../vertex';
import { circlingRingFlaws } from '../world-ring/recorded-shape';
import { citationsDropped } from './anchor-write';
import { deleteVertex, deleteVertices, deleteWholeRing } from './edit-ops';
import { BoxBuilder, newTJunctionWithin, snapshotNearRegion, type Box } from './rewrite-breaks';
import { rewriteScopeOf } from './shape-neutral-vertex';

/**
 * 引き継ぐ頂点 1 つ分の情報。T の直前の座標と、T での外し方を持つ。同じ頂点を 2 つの輪が参照する面
 * （外周と穴が 1 点で接する）では、輪ごとに 1 件ずつ作成する。
 */
export interface DeletedVertexCarry {
  readonly id: VertexId;
  /** T の直前に効いていた座標。これと同じ点を持つ錨からだけ外す。 */
  readonly before: WorldCoordinate;
  /** 面情報で、T で頂点を外した輪。点情報・線情報には無い。 */
  readonly ring?: RemovedFromRing;
}

/** T で頂点を外した輪。より新しい年の錨で、頂点を外す輪を探す手がかり。 */
export interface RemovedFromRing {
  readonly id: RingId;
  readonly kind: Ring['kind'];
  /** T で外した頂点。 */
  readonly vertexIds: readonly VertexId[];
  /** T の直前の、その輪の形。 */
  readonly outline: RingOutline;
  /** T の直前に、その輪が囲んでいた所。読めなければ undefined。 */
  readonly inside: () => Land | undefined;
  /** T の直前の、この地物の全部の輪と頂点。 */
  readonly was: ShapeAt;
  /** 点が、T の直前のその輪の辺の途中に乗るか。 */
  readonly onEdge: (p: WorldCoordinate) => boolean;
  /** T の削除の後も、外した頂点を引いている輪。 */
  readonly stillCiting: ReadonlySet<RingId>;
  /** T の削除の後の地物の、全部の輪。 */
  readonly left: ReadonlySet<RingId>;
}

/** ある年の地物 1 つの形。 */
interface ShapeAt {
  readonly feature: Feature;
  readonly vertices: VertexStore;
}

/** 輪 1 つの形。頂点の番号と座標（分からなければ undefined）の並びと、一周する輪なら内側の極。 */
interface RingOutline {
  readonly points: readonly { readonly id: VertexId; readonly coordinate: WorldCoordinate | undefined }[];
  readonly circlingSide: Ring['circlingSide'];
}

/** T の削除でなくなった穴・飛び地 1 つ。より新しい錨からも、写しのままなら丸ごと外す。 */
export interface VanishedRingCarry {
  readonly vanished: RemovedFromRing;
  /**
   * T の削除で消えたすべての輪（穴の中の飛び地も含む）の、T の直前の形。より新しい歴史の錨で、これ
   * 以外の輪や形の違う輪が消える場合は適用しない。
   */
  readonly before: ReadonlyMap<RingId, RingOutline>;
}

export type DeletedCarry = DeletedVertexCarry | VanishedRingCarry;

/** 頂点 `ids` の座標。引けない頂点は飛ばす。 */
const coordinatesOf = (ids: readonly VertexId[], store: VertexStore): readonly WorldCoordinate[] =>
  ids.flatMap((id) => getVertex(store, id)?.coordinate ?? []);

const outlineOf = (ring: Ring, store: VertexStore): RingOutline => ({
  points: ring.vertexIds.map((id) => ({ id, coordinate: getVertex(store, id)?.coordinate })),
  circlingSide: ring.circlingSide,
});

/**
 * 2 つの輪で、頂点の番号・座標・内側の極がすべて一致するかを判定する。座標が不明な頂点があれば、
 * 異なるとみなす。
 */
const sameOutline = (a: RingOutline, b: RingOutline): boolean =>
  a.circlingSide === b.circlingSide &&
  a.points.length === b.points.length &&
  a.points.every((p, i) => {
    const q = b.points[i]!;
    return (
      p.id === q.id &&
      p.coordinate !== undefined &&
      q.coordinate !== undefined &&
      samePointAcrossSeam(p.coordinate, q.coordinate)
    );
  });

const ringsOf = (feature: Feature): readonly Ring[] => (feature.kind === FEATURE_KIND.Leaf ? feature.shape.rings : []);

/** 地物の輪のうち、頂点 `ids` のどれかを引いている輪。 */
const ringsCiting = (feature: Feature, ids: readonly VertexId[]): readonly Ring[] =>
  ringsOf(feature).filter((r) => ids.some((id) => r.vertexIds.includes(id)));

/** T で輪 `ring` から頂点 `vertexIds` を外したことの控え。`after` は削除の後の地物。 */
const removedFrom = (ring: Ring, vertexIds: readonly VertexId[], was: ShapeAt, after: Feature): RemovedFromRing => ({
  id: ring.id,
  kind: ring.kind,
  vertexIds,
  outline: outlineOf(ring, was.vertices),
  inside: () => insideOfRing(ring, was.vertices.byId),
  was,
  onEdge: (p) => midEdgeIndexOnRing(p, ring, was.vertices) >= 0,
  stillCiting: new Set(ringsCiting(after, vertexIds).map((r) => r.id)),
  left: new Set(ringsOf(after).map((r) => r.id)),
});

/**
 * 輪 `rings` のうち、T の輪 `from` と番号が違っても、同じ土地を囲むとみなす輪（ファイル先頭の
 * ルールを参照）。分かれた片どうしが頂点で接していると、2 つ以上になる。T で外した頂点を
 * 参照していない輪は、削除後に存在しない番号の輪だけを対象にする。
 */
const ringsOnSameLand = (rings: readonly Ring[], from: RemovedFromRing, store: VertexStore): readonly RingId[] =>
  rings
    .filter((r) => {
      if (r.kind !== from.kind || from.stillCiting.has(r.id)) return false;
      if (from.left.has(r.id) && !from.vertexIds.some((id) => r.vertexIds.includes(id))) return false;
      const [was, now] = [from.inside(), insideOfRing(r, store.byId)];
      return was !== undefined && now !== undefined && landsShareLand(was, now);
    })
    .map((r) => r.id);

/** 錨の輪が、元の土地が分割された一部か、利用者が描いた飛び地かを見分けるための情報。 */
interface RingOrigin {
  /** 元の土地から引き継いだと数える頂点。`ringId` は、T で頂点を外した輪。 */
  readonly inherited: (ringId: RingId) => ReadonlySet<VertexId>;
  /** ほかの面情報が、どれかの年に引く頂点か。 */
  readonly citedByOthers: (id: VertexId) => boolean;
  /**
   * 1 つ古い年に頂点 `id` を参照していた、T の輪 `from` または `pieces` のいずれかから、ほかの面に
   * 渡した部分を除いた残りの片かを判定する（{@link leftByCession}）。
   */
  readonly leftByCession: (ringId: RingId, id: VertexId, from: RemovedFromRing, pieces: ReadonlySet<RingId>) => boolean;
}

/** 元の土地が分かれた片として頂点を外した輪の記録。より新しい年の歴史の錨へ順に進む間に追記していく。 */
interface PieceTrail {
  /** 頂点を外した片のうち、切り離されたと確かめた（{@link leftByCession}）ものの番号。 */
  readonly rings: Map<DeletedCarry, Set<RingId>>;
  /** このモジュールの冒頭にある 3・4 で除外したもの。輪が壊れるか、新しい重なりが生じる錨で処理を止める。 */
  readonly guarded: Set<DeletedCarry>;
}

/**
 * `featureId` と同じ土地の記録を持つ地物。自身と、直轄領と国の間であれば相手も含む。国の頂点を
 * 直轄領が参照していても、「ほかの面」とはみなさない。
 */
const recordsOfSameLand = (histories: readonly FeatureHistory[], featureId: FeatureId): ReadonlySet<FeatureId> =>
  new Set([featureId, ...histories.flatMap(({ featureId: owner, series }) => series.entries.flatMap(({ anchor }) =>
    anchor.snapshot.features.flatMap((f) => {
      if (f.id !== owner || f.parentId === undefined || !isDirectDomainLeaf(f)) return [];
      return f.parentId === featureId ? [f.id] : f.id === featureId ? [f.parentId] : [];
    })))]);

/** 地物の土地。面情報でないか、形が読めなければ undefined。 */
const landOf = ({ feature, vertices }: ShapeAt): Land | undefined =>
  feature.kind === FEATURE_KIND.Leaf ? landOfShape(feature.shape, vertices) : undefined;

/** 錨 `entry` の、地物 `id` の土地（{@link landOf}）。 */
function landIn({ anchor: { snapshot } }: AnchorEntry, id: FeatureId): Land | undefined {
  const own = snapshot.features.find((f) => f.id === id);
  return own && landOf({ feature: own, vertices: snapshot.vertices });
}

/** 土地 `land` を囲む矩形。一周する輪があれば undefined（絞らない）。 */
function regionOf(land: Land): Box | undefined {
  if (land.kind === 'world') return undefined;
  const region = new BoxBuilder();
  for (const point of land.shape.flat(2)) region.add(point);
  return region.box();
}

/**
 * 地物 `owner` の錨 `entry` の輪が、1 つ古い年の土地から、ほかの面に渡した所だけを除いた残りの
 * 片で、頂点を外した輪から切り離されたものか、を答える関数。
 *
 * 1 つ古い年の土地は、同じ土地の記録（`own`）のうち、T より新しい、この錨の 1 つ前のもの。
 * 無ければ T の直前の土地。残りを 1 か所でも手放している錨では、土地を狭めてから描いた飛び地と
 * 見分けられないので、片と答えない。広げてあるのはかまわない。
 */
function leftByCession(
  histories: readonly FeatureHistory[],
  own: ReadonlySet<FeatureId>,
  owner: FeatureId,
  entry: AnchorEntry,
  baseTime: TimePoint,
  calendar: Calendar,
): RingOrigin['leftByCession'] {
  interface Piece { readonly land: Land; readonly cutFrom: Ring | undefined }
  let pieces: readonly Piece[] | undefined;
  const findPieces = (atBase: ShapeAt): readonly Piece[] => {
    const earlier = histories.filter((h) => own.has(h.featureId)).flatMap(({ featureId, series }) => series.entries
      .filter((e) => compare(e.start, baseTime, calendar) > 0 && compare(e.start, entry.start, calendar) < 0 &&
        e.anchor.snapshot.features.some((f) => f.id === featureId && f.kind === FEATURE_KIND.Leaf))
      .map(({ start, anchor: { snapshot } }) => ({
        start, shape: { feature: snapshot.features.find((f) => f.id === featureId)!, vertices: snapshot.vertices },
      }))).sort((a, b) => compare(b.start, a.start, calendar))[0]?.shape ?? atBase;
    const now = landIn(entry, owner);
    let rest = landOf(earlier);
    if (rest === undefined || now === undefined) return [];
    const region = regionOf(rest);
    for (const { featureId, series } of histories) {
      if (own.has(featureId)) continue;
      const at = resolveAt(series, entry.start, calendar);
      if (at.kind !== 'present' || !snapshotNearRegion(at.entry.anchor.snapshot, region)) continue;
      const other = landIn(at.entry, featureId);
      if (other === undefined || !landsShareLand(rest, other)) continue;
      const cut = subtractLand(rest, other, []);
      if (cut.kind !== 'ok') return [];
      rest = cut.land;
    }
    if (!landWithin(rest, now)) return [];
    const rings = ringsOf(earlier.feature).filter((r) => r.kind === RING_KIND.Territory)
      .map((ring) => ({ ring, inside: insideOfRing(ring, earlier.vertices.byId) }));
    return landPieces(rest).map((land) => {
      // 穴の中の飛び地は、外側の領土の輪にも囲まれる。囲む輪のうち、一番内側のものから切り
      // 離されたとみなす。
      const around = rings.filter(({ inside }) => inside !== undefined && landWithin(land, inside));
      return { land, cutFrom: around.find((a) => around.every((b) => landWithin(a.inside!, b.inside!)))?.ring };
    });
  };
  return (ringId, id, from, known) => {
    const { features, vertices } = entry.anchor.snapshot;
    const ring = features.filter((f) => f.id === owner).flatMap(ringsOf).find((r) => r.id === ringId);
    const inside = ring === undefined ? undefined : insideOfRing(ring, vertices.byId);
    if (inside === undefined) return false;
    pieces ??= findPieces(from.was);
    return pieces.some(({ land, cutFrom }) =>
      cutFrom !== undefined && (cutFrom.id === from.id || known.has(cutFrom.id)) && cutFrom.vertexIds.includes(id) && sameLand(land, inside));
  };
}

/**
 * 地物 `owner` の錨 `entry` の {@link RingOrigin}。`own`（{@link recordsOfSameLand}）は、
 * 合わせて 1 つの地物の記録として読む。`histories` と `entry` は、引き継ぐ前の記録。
 */
function ringOriginAt(
  histories: readonly FeatureHistory[],
  own: ReadonlySet<FeatureId>,
  owner: FeatureId,
  entry: AnchorEntry,
  baseTime: TimePoint,
  calendar: Calendar,
): RingOrigin {
  const { start } = entry;
  const recordsOf = (isOwn: boolean) => histories.filter(({ featureId }) => own.has(featureId) === isOwn).flatMap(({ featureId, series }) =>
    series.entries.flatMap((e) => e.anchor.snapshot.features.filter((f) => f.id === featureId).map((f) => ({ start: e.start, rings: ringsOf(f) }))));
  return {
    inherited: (ringId) =>
      new Set(recordsOf(true).filter((r) => compare(r.start, start, calendar) < 0).flatMap((r) =>
        (compare(r.start, baseTime, calendar) <= 0 ? r.rings : r.rings.filter((ring) => ring.id === ringId)).flatMap((ring) => ring.vertexIds))),
    citedByOthers: (id) => recordsOf(false).some((r) => r.rings.some((ring) => ring.vertexIds.includes(id))),
    leftByCession: leftByCession(histories, own, owner, entry, baseTime, calendar),
  };
}

/**
 * T の輪 `from` と番号が異なり、同じ土地を囲むとみなす輪 `ring` が、利用者が新しく描いた飛び
 * 地とみなせるかを判定する（ファイル先頭の 1・2）。`ring` は、頂点を外す前の歴史の錨の輪。
 */
function drawnByUser(ring: Ring, from: RemovedFromRing, store: VertexStore, origin: RingOrigin): boolean {
  if (ring.kind !== RING_KIND.Territory) return false;
  const inherited = origin.inherited(from.id);
  const own = ring.vertexIds.filter((id) => !inherited.has(id) && !from.outline.points.some((p) => p.id === id));
  if (ring.vertexIds.length - own.length >= 2) return false;
  const [was, now] = [from.inside(), insideOfRing(ring, store.byId)];
  if (was === undefined || now === undefined || !landWithin(now, was)) return true;
  return !own.every((id) => {
    const at = getVertex(store, id)?.coordinate;
    return origin.citedByOthers(id) || (at !== undefined && from.onEdge(at));
  });
}

/**
 * T の直前の地物から頂点 `vertexIds`（削除した順）を削除したときの、引き継ぐ対象の一覧を作成する。
 * 削除は画面の計画と同じ `deleteVertices` で再実行する。なくなった輪の頂点は輪 1 つにまとめ、一緒に
 * 消えた内側の輪は外側の輪に含める。座標が不明な頂点は除外する。形がなくなる削除は引き
 * 継がないため、空を返す。
 */
export function deletedVertexCarries(
  featureBefore: Feature,
  vertexIds: readonly VertexId[],
  beforeStore: VertexStore,
): readonly DeletedCarry[] {
  const chain = deleteVertices(featureBefore, vertexIds);
  if (chain.kind !== 'feature') return [];
  const was: ShapeAt = { feature: featureBefore, vertices: beforeStore };
  const removedRingIds = new Set(chain.steps.flatMap((step) => step.removedRingIds));
  const vanished: VanishedRingCarry[] = [];
  if (featureBefore.kind === FEATURE_KIND.Leaf) {
    const before = new Map(
      featureBefore.shape.rings.filter((r) => removedRingIds.has(r.id)).map((r) => [r.id, outlineOf(r, beforeStore)]),
    );
    for (const ring of featureBefore.shape.rings) {
      if (!removedRingIds.has(ring.id)) continue;
      if (ring.parentRingId !== undefined && removedRingIds.has(ring.parentRingId)) continue;
      vanished.push({ vanished: removedFrom(ring, ring.vertexIds, was, chain.feature), before });
    }
  }
  const vertices = chain.steps.flatMap((step): DeletedVertexCarry[] => {
    if (step.ringId !== undefined && removedRingIds.has(step.ringId)) return [];
    const body = getVertex(beforeStore, step.vertexId);
    if (body === undefined) return [];
    const ring = ringsOf(featureBefore).find((r) => r.id === step.ringId);
    return [
      {
        id: step.vertexId,
        before: body.coordinate,
        ...(ring === undefined ? {} : { ring: removedFrom(ring, [step.vertexId], was, chain.feature) }),
      },
    ];
  });
  return [...vertices, ...vanished];
}

/** `feature` で、`carry` の頂点を外す輪の候補。点と線は undefined 1 つ。 */
function ringIdsToRemoveFrom(feature: Feature, { id, ring: from }: DeletedVertexCarry, store: VertexStore): readonly (RingId | undefined)[] {
  const citing = ringsCiting(feature, [id]);
  return from === undefined || citing.some((r) => r.id === from.id) ? [from?.id] : ringsOnSameLand(citing, from, store);
}

/**
 * `feature` の輪 `ringIds` から頂点 `id` を外した地物。外す輪が無ければそのまま返し、
 * 地物が成り立たなくなるか輪が消えるなら undefined。
 */
function removeVertex(
  feature: Feature,
  id: VertexId,
  ringIds: readonly (RingId | undefined)[],
): Feature | undefined {
  const targets = ringIds.map((ringId) => ({ vertexId: id, ...(ringId === undefined ? {} : { ringId }) }));
  let current = feature;
  for (const target of targets) {
    const result = deleteVertex({ feature: current, ...target });
    if (result === undefined) continue;
    if (result.kind !== 'feature' || result.removedRingIds.length > 0) return undefined;
    current = result.feature;
  }
  return current;
}

/** 直轄領の錨で、下位領域との間を確かめるもの。 */
interface SubdomainGuard {
  /** `domain` から `carry` を外すと、ファイルの頭の a〜c のどれかに当たるか。 */
  readonly keeps: (domain: Feature, carry: DeletedCarry, store: VertexStore) => boolean;
  /**
   * T の直前に `was` だった輪が、現在の `rings` になった理由が、下位領域を
   * 描いたためだけではないかを判定する。
   */
  readonly redrawn: (rings: readonly RingOutline[], was: RingOutline) => boolean;
}

/** 国自身の錨。下位領域とは比べず、T の直前と違う輪は利用者が描き直したものとみなす。 */
const NO_GUARD: SubdomainGuard = { keeps: () => false, redrawn: () => true };

/**
 * この歴史の錨で引き継ぎを止める。`redrawn` は、利用者がその年に頂点を動かしたか、輪を描き
 * 直したとみなせるかを表す。
 */
type StopCarry = (carry: DeletedCarry, redrawn: boolean) => void;

/**
 * 錨 `entry` の地物 `featureId` から、`carries` の頂点・輪を順に外した錨と、外したものを返す。
 * 1 つも外さなければ undefined。決まりの 1・2 と、`guard` の `keeps` に当たったものは
 * `stop` へ渡す。
 *
 * 書き換えるのは、その地物の形と、どこからも引かれなくなった頂点だけ。頂点を残すと、
 * 隣が後で動かしたときに古い座標が残る。錨の期間と番号は変えない。
 */
function removeFromEntry(
  entry: AnchorEntry,
  featureId: FeatureId,
  carries: readonly DeletedCarry[],
  stop: StopCarry,
  guard: SubdomainGuard,
  origin: RingOrigin,
  trail: PieceTrail,
): { readonly entry: AnchorEntry; readonly removed: readonly DeletedCarry[] } | undefined {
  const snapshot = entry.anchor.snapshot;
  const feature = snapshot.features.find((f) => f.id === featureId);
  if (feature === undefined) return undefined;
  let current = feature;
  const removed: DeletedCarry[] = [];
  for (const carry of carries) {
    if ('vanished' in carry) {
      const { vanished, before } = carry;
      const isCopyOf = (ring: Ring, was: RingOutline): boolean => sameOutline(outlineOf(ring, snapshot.vertices), was);
      const was = before.get(vanished.id)!;
      // T の輪と同じ id の輪と、同じ土地を囲む輪が、描き直した形か。
      const onSameLand = ringsOnSameLand(ringsOf(current), vanished, snapshot.vertices);
      const isRedrawn = (): boolean => guard.redrawn(
        ringsOf(current).filter((r) => r.id === vanished.id || onSameLand.includes(r.id)).map((r) => outlineOf(r, snapshot.vertices)), was,
      );
      const copy = ringsOf(current).find((r) => r.kind === vanished.kind && isCopyOf(r, was));
      const result = deleteWholeRing(current, copy?.id ?? vanished.id);
      if (result === undefined) {
        // その輪がこの歴史の錨に存在しなければ、変更せずに次の歴史の錨へ進む。同じ土地を囲む別の
        // 番号の輪があれば、形が変わっているため止める。
        if (onSameLand.length > 0) stop(carry, isRedrawn());
        continue;
      }
      const removedIds = new Set(result.removedRingIds);
      const copies = ringsOf(current).filter((r) => removedIds.has(r.id) && [...before.values()].some((outline) => isCopyOf(r, outline)));
      if (result.kind !== 'feature' || copies.length < removedIds.size) {
        // その輪しか残っていないか、T に無かった輪も消えるか、利用者がこの年に描き直した輪。
        // 元のまま残して止まる。
        stop(carry, copy === undefined && isRedrawn());
        continue;
      }
      if (guard.keeps(current, carry, snapshot.vertices)) {
        stop(carry, false);
        continue;
      }
      current = result.feature;
      removed.push(carry);
      continue;
    }
    // この錨が参照していない頂点は対象外とする。移動したわけではないので、次の錨へ進む。
    if (!referencedVertexIds(current).includes(carry.id)) continue;
    const held = getVertex(snapshot.vertices, carry.id);
    if (held === undefined) continue;
    if (!samePointAcrossSeam(held.coordinate, carry.before)) {
      // 利用者がこの年に動かした記録。ここから先の錨には、この頂点の削除を反映しない。
      stop(carry, true);
      continue;
    }
    // 利用者がこの年に描いた飛び地。頂点を残して、ここから先も止める。
    const from = carry.ring;
    const candidates = ringIdsToRemoveFrom(current, carry, snapshot.vertices);
    const ringIds = candidates.filter((id) => {
      const ring = from === undefined || id === from.id ? undefined : ringsOf(feature).find((r) => r.id === id);
      if (ring === undefined) return true;
      const known = trail.rings.get(carry) ?? new Set<RingId>();
      const isPiece = known.has(ring.id) || origin.leftByCession(ring.id, carry.id, from!, known);
      if (isPiece) trail.rings.set(carry, known.add(ring.id));
      if (!drawnByUser(ring, from!, snapshot.vertices, origin)) return true;
      if (isPiece) trail.guarded.add(carry);
      return isPiece;
    });
    if (ringIds.length < candidates.length) stop(carry, true);
    const next = removeVertex(current, carry.id, ringIds);
    // 頂点を外す輪がこの錨に無い。この錨は変えずに、次の錨へ進む。
    if (next === current) continue;
    if (next === undefined || guard.keeps(current, carry, snapshot.vertices)) {
      // 地物が成り立たなくなるか、下位領域との間が崩れるか、T では消えなかった輪が消える。
      // ここから先も止める。
      stop(carry, false);
      continue;
    }
    current = next;
    removed.push(carry);
  }
  if (removed.length === 0) return undefined;
  const features = snapshot.features.map((f) => (f.id === featureId ? current : f));
  const dropped = citationsDropped(snapshot.features, features, featureId);
  const store =
    dropped.size === 0
      ? snapshot.vertices
      : createVertexStore([...snapshot.vertices.byId.values()].filter((v) => !dropped.has(v.id)));
  return { entry: withEntrySnapshot(entry, createAnchorSnapshot(features, store)), removed };
}

/** `histories[h]` の `e` 番目の錨を差し替えた履歴（ほかは同じ参照）。 */
function withEntry(
  histories: readonly FeatureHistory[],
  h: number,
  e: number,
  entry: AnchorEntry,
): readonly FeatureHistory[] {
  return histories.map((history, i) =>
    i === h
      ? { featureId: history.featureId, series: { entries: history.series.entries.map((x, j) => (j === e ? entry : x)) } }
      : history,
  );
}

/**
 * 引き継ぐ錨の場所を、年の順に並べる。`featureId` の T より新しい錨と、その直轄領の、
 * 存在し始める年からの錨。国が集約地物の年には、国の輪郭が無く、直轄領が残りの土地を持つ。
 * `featureId` が、T に国 `countryId` のただ 1 つの下位領域である直轄領なら、国が 1 枚の面の錨も
 * 並べる。
 */
function laterEntriesOf(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  baseTime: TimePoint,
  calendar: Calendar,
  countryId: FeatureId | undefined,
): readonly { readonly h: number; readonly e: number; readonly start: TimePoint }[] {
  return histories
    .flatMap(({ featureId: owner, series }, h) => {
      // T ちょうどの錨は削除そのものが書いている。
      const later = series.entries.flatMap(({ start }, e) => (compare(start, baseTime, calendar) > 0 ? [{ h, e, start }] : []));
      if (owner === featureId) return later;
      if (owner === countryId) {
        return later.filter(({ e }) => series.entries[e]!.anchor.snapshot.features.some((f) => f.id === owner && f.kind === FEATURE_KIND.Leaf));
      }
      const first = later.findIndex(({ e }) => series.entries[e]!.anchor.snapshot.features.some(
        (f) => f.id === owner && isDirectDomainLeaf(f) && f.parentId === featureId));
      return first < 0 ? [] : later.slice(first);
    })
    .sort((a, b) => compare(a.start, b.start, calendar));
}

/**
 * 直轄領の錨が効く年にある下位領域の、頂点の点（{@link samePointKey}）と土地。
 * 土地が分からなければ undefined。
 */
interface SubdomainLand {
  readonly points: ReadonlyMap<string, WorldCoordinate>;
  readonly lands: readonly (Land | undefined)[];
}

/**
 * 直轄領 `ownerId` の錨 `entries[e]` が効くどこかの年にある、国 `parentId` の下の全部の階層の
 * 面。
 */
function subdomainsDuring(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  ownerId: FeatureId,
  entries: readonly AnchorEntry[],
  e: number,
  calendar: Calendar,
): SubdomainLand {
  const [start, end] = [entries[e]!.start, effectiveEnd(entries, e, calendar)];
  const inForce = histories.flatMap(({ series }) => series.entries.filter((entry, i) => {
    const until = effectiveEnd(series.entries, i, calendar);
    return (end === null || compare(entry.start, end, calendar) < 0) && (until === null || compare(until, start, calendar) > 0);
  }).map((entry) => entry.anchor.snapshot));
  // 下位領域が集約地物なら、その土地はさらに下の面が持つ。
  const uppers = new Set<FeatureId>([parentId]);
  const isBelow = (f: Feature): boolean => f.parentId !== undefined && uppers.has(f.parentId);
  for (let size = 0; size < uppers.size; ) {
    size = uppers.size;
    for (const f of inForce.flatMap((snapshot) => snapshot.features)) if (isBelow(f)) uppers.add(f.id);
  }
  const points = new Map<string, WorldCoordinate>();
  const lands: (Land | undefined)[] = [];
  for (const { features, vertices } of inForce) {
    for (const f of features) {
      if (f.kind !== FEATURE_KIND.Leaf || f.id === ownerId || !isBelow(f)) continue;
      for (const point of coordinatesOf(referencedVertexIds(f), vertices)) points.set(samePointKey(point), point);
      lands.push(landOfShape(f.shape, vertices));
    }
  }
  return { points, lands };
}

/**
 * 点 `p` が、国の角でないか。直轄領の頂点のうち国の角でない点は、下位領域が国の辺の途中に
 * 触れてできた点である。
 *
 * 国が 1 枚の面の錨を、`until` の年から古いほうへ見て、`p` が境に乗る最初の錨で決める。
 * T の直前の輪 `removed` は、T の錨より先に見る。もう無い角を直轄領が残していることがある。
 * 古い年にだけ角だった点が、T の国の辺の途中にあれば、角とは数えない。
 */
function isTouchPointOn(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  removed: readonly RingOutline[],
  baseTime: TimePoint,
  until: TimePoint,
  calendar: Calendar,
): (p: WorldCoordinate) => boolean {
  const pointsOf = (outlines: readonly RingOutline[]) => outlines.map(({ points }) => points.flatMap((p) => p.coordinate ?? []));
  const entries = histories.find((h) => h.featureId === featureId)?.series.entries ?? [];
  const states = entries
    .filter(({ start }) => compare(start, until, calendar) <= 0)
    .map(({ start, anchor: { snapshot } }) => ({
      afterBase: compare(start, baseTime, calendar) > 0,
      rings: pointsOf(snapshot.features.filter((f) => f.id === featureId).flatMap((f) => ringsOf(f).map((r) => outlineOf(r, snapshot.vertices)))),
    }))
    .reverse();
  const newestFirst = [
    ...states.filter((s) => s.afterBase).map((s) => s.rings),
    pointsOf(removed),
    ...states.filter((s) => !s.afterBase).map((s) => s.rings),
  ];
  return (p) => {
    for (const rings of newestFirst) {
      if (rings.some((ring) => ring.some((q) => samePointAcrossSeam(p, q)))) return false;
      if (rings.some((ring) => ring.some((a, i) => liesMidEdge(p, a, ring[(i + 1) % ring.length]!)))) return true;
    }
    return true;
  };
}

/**
 * 直轄領 `domain` から `carry` を外すと、下位領域との間に、誰の土地でもない部分か重なる
 * 部分ができるかを判定する（ファイル先頭の a〜c）。`isTouchPoint` は {@link isTouchPointOn}。
 */
function breaksSubdomains(
  domain: Feature,
  carry: DeletedCarry,
  store: VertexStore,
  subdomains: SubdomainLand,
  isTouchPoint: (p: WorldCoordinate) => boolean,
): boolean {
  const { points, lands } = subdomains;
  const overlaps = (changed: Land | undefined): boolean =>
    lands.some((land) => changed === undefined || land === undefined || landsShareLand(changed, land));
  if ('vanished' in carry) {
    const corners = [...carry.before.values()].flatMap((outline) => outline.points.flatMap((p) => p.coordinate ?? []));
    return corners.some((p) => points.has(samePointKey(p))) || overlaps(carry.vanished.inside());
  }
  if (points.has(samePointKey(carry.before))) return true;
  return ringsCiting(domain, [carry.id]).some((ring) => {
    const ids = ring.vertexIds;
    const at = ids.indexOf(carry.id);
    const corner = [ids.at(at - 1)!, carry.id, ids[(at + 1) % ids.length]!];
    const [before, point, after] = coordinatesOf(corner, store);
    if (before === undefined || point === undefined || after === undefined) return true;
    // まっすぐな辺の途中の頂点を外しても、土地は変わらない。
    if (ringIsCollinear([before, point, after])) return false;
    if ([before, after].some((p) => points.has(samePointKey(p)) && isTouchPoint(p))) return true;
    if ([...points.values()].some((p) => liesMidEdge(p, before, after))) return true;
    return overlaps(insideOfRing(createTerritoryRing(ring.id, corner), store.byId));
  });
}

/**
 * 錨 `before` を `after` に変更すると、`featureId` の輪に新たな自己交差や入れ子の崩れが
 * 生じるかどうか（ファイルの冒頭の d）。
 */
function breaksRings(before: AnchorEntry, after: AnchorEntry, featureId: FeatureId): boolean {
  const areaOf = ({ anchor: { snapshot } }: AnchorEntry) => {
    const feature = snapshot.features.find((f) => f.id === featureId);
    return feature?.kind === FEATURE_KIND.Leaf ? { shape: feature.shape, store: snapshot.vertices } : undefined;
  };
  const [was, now] = [areaOf(before), areaOf(after)];
  if (was === undefined || now === undefined) return false;
  const flawsOf = (ring: Ring | undefined, store: VertexStore): RingFlaws => {
    const points = ring === undefined ? undefined : ringCoordinates(ring.vertexIds, store);
    return points === undefined ? NO_FLAWS : (circlingRingFlaws(ring!, points) ?? ringFlaws(points));
  };
  const oldRings = new Map(was.shape.rings.map((r) => [r.id, r]));
  if (now.shape.rings.some((r) => oldRings.get(r.id) !== r &&
    grownFlaw(flawsOf(r, now.store), flawsOf(oldRings.get(r.id), was.store)) !== undefined)) return true;
  const { violations } = validateRingHierarchy(now.shape, now.store);
  if (violations.length === 0) return false;
  const had = new Set(validateRingHierarchy(was.shape, was.store).violations.map((v) => JSON.stringify(v)));
  return violations.some((v) => !had.has(JSON.stringify(v)));
}

/**
 * `histories[h]` の `e` 番目の錨を `after` にすると広がる所が、その錨の効くどこかの年に、
 * ほかの面に掛かるか。
 *
 * 広がる所だけを比べる。全体で比べると、前からの重なりや、片の穴の中の土地を取り違える。
 * 広がるのは、外した頂点とその両隣を囲む `region` の中だけなので、その近くの面だけを見る。
 */
function growsOverOthers(histories: readonly FeatureHistory[], h: number, e: number, after: AnchorEntry, region: Box | undefined, calendar: Calendar): boolean {
  const { featureId: owner, series } = histories[h]!;
  const before = series.entries[e]!;
  const [was, now] = [landIn(before, owner), landIn(after, owner)];
  if (was === undefined || now === undefined) return true;
  const grown = subtractLand(now, was, []);
  if (grown.kind === 'empty') return false;
  // 直轄領の歴史の錨は、国が 1 枚の面の年やまだ始まっていない年にも、記録だけ残ることがある。
  // 歴史の錨の期間と、存在する期間の重なりだけを見る。普通の末端地物では、歴史の錨の期間がそのまま
  // 存在する期間になる。
  const activeDuring = (id: FeatureId, entry: AnchorEntry, end: TimePoint | null): readonly TimeInterval[] => {
    const intervals = [{ start: entry.start, end }];
    const own = entry.anchor.snapshot.features.find((f) => f.id === id);
    return own !== undefined && isDirectDomainLeaf(own)
      ? intersectIntervals(intervals, existenceIntervals(existenceIndexOf(histories, calendar), id), calendar)
      : intervals;
  };
  const active = activeDuring(owner, before, effectiveEnd(series.entries, e, calendar));
  if (active.length === 0) return false;
  return histories.some((other) => other.featureId !== owner && other.series.entries.some((entry, i) => {
    if (!snapshotNearRegion(entry.anchor.snapshot, region)) return false;
    const until = effectiveEnd(other.series.entries, i, calendar);
    if (!overlapsAny(entry.start, until, active, calendar)) return false;
    const otherActive = activeDuring(other.featureId, entry, until);
    if (!otherActive.some(({ start, end }) => overlapsAny(start, end, active, calendar))) return false;
    const land = landIn(entry, other.featureId);
    return land !== undefined && (grown.kind === 'rejected' || landsShareLand(grown.land, land));
  }));
}

const cornerKey = (id: VertexId, p: WorldCoordinate): string => JSON.stringify([id, samePointKey(p)]);

/** 国 `featureId` が 1 枚の面の、`until` の年までの錨の頂点（{@link cornerKey}）。 */
function countryCornersUntil(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  until: TimePoint,
  calendar: Calendar,
): ReadonlySet<string> {
  const entries = histories.find((h) => h.featureId === featureId)?.series.entries ?? [];
  return new Set(entries.filter(({ start }) => compare(start, until, calendar) <= 0).flatMap(({ anchor: { snapshot } }) =>
    snapshot.features.filter((f) => f.id === featureId && f.kind === FEATURE_KIND.Leaf).flatMap((f) => referencedVertexIds(f).flatMap((id) => {
      const body = getVertex(snapshot.vertices, id);
      return body === undefined ? [] : [cornerKey(id, body.coordinate)];
    }))));
}

/**
 * T の直前に `was` だった輪が、いまの `rings` になったのは、下位領域 `subdomains` を
 * 描いたためだけでは説明できないか。下位領域を描くと、下位領域と同じ座標の頂点が増え、
 * 覆われた所の頂点が無くなる。先の削除で直轄領に残した国の角（`oldCorners`）も、利用者が足した
 * 頂点ではない。ほかの違いは、利用者が描き直したとみなす。
 */
function redrawnBesides(
  rings: readonly RingOutline[],
  was: RingOutline,
  subdomains: SubdomainLand,
  oldCorners: ReadonlySet<string>,
): boolean {
  const now = rings.flatMap(({ points }) => points);
  if (rings.some((r) => r.circlingSide !== was.circlingSide) || now.some((p) => p.coordinate === undefined)) return true;
  const keyOf = (p: RingOutline['points'][number]): string | undefined => (p.coordinate === undefined ? undefined : samePointKey(p.coordinate));
  const [before, after] = [new Map(was.points.map((p) => [p.id, keyOf(p)])), new Set(now.map(keyOf))];
  const had = new Set(before.values());
  if (now.some((p) => before.has(p.id) && before.get(p.id) !== keyOf(p))) return true;
  if (now.some((p) => !had.has(keyOf(p)) && !subdomains.points.has(keyOf(p)!) && !oldCorners.has(cornerKey(p.id, p.coordinate!)))) return true;
  // 180 度の線をまたぐ下位領域は、点のある側で輪を連続した経度にそろえてから判定する。
  const covered = ({ lon, lat }: WorldCoordinate): boolean => subdomains.lands.some((land) => {
    if (land?.kind !== 'planar') return false;
    const shape = alignMultiPolygon(land.shape, lon);
    return [-360, 0, 360].some((turn) => locatePointInMultiPolygon({ lon: lon + turn, lat }, shape) !== POINT_LOCATION.Outside);
  });
  return was.points.some((p) => !after.has(keyOf(p)) && (p.coordinate === undefined || !covered(p.coordinate)));
}

/**
 * T で削除した頂点となくなった輪（`carries`）を、地物 `featureId` とその直轄領の、より新しい
 * 錨からも外した履歴を返す（ファイル冒頭の決まり）。`histories` は、T の錨を書き換えた後でもよい。
 * 書き換えが無ければ、入力をそのまま返す。
 */
export function carryVertexDeleteIntoLaterAnchors(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  baseTime: TimePoint,
  carries: readonly DeletedCarry[],
  calendar: Calendar,
  countryId?: FeatureId,
): readonly FeatureHistory[] {
  if (carries.length === 0) return histories;
  // 新しい T 字は面情報の境界にしかできない（継ぎ目の検出は面情報だけを対象とする）。
  const createsTJunction = (before: readonly FeatureHistory[], after: readonly FeatureHistory[]): boolean =>
    newTJunctionWithin(before, after, rewriteScopeOf(before, after, calendar), calendar);
  // なくなった輪を先に外す。穴と外周の角を一度に削除したとき、まだ残っている穴が外周の外へ出ると
  // 読まれないようにする。
  const carrying = new Set<DeletedCarry>([...carries].sort((a, b) => Number('vanished' in b) - Number('vanished' in a)));
  // 直轄領だけが止まった材料。国が 1 枚の面に戻る錨で空にする。
  const keptByDirectDomain = new Set<DeletedCarry>();
  const removedFromRings = carries.flatMap((carry) => ('vanished' in carry ? [] : (carry.ring?.outline ?? [])));
  const oldCorners = countryCornersUntil(histories, featureId, baseTime, calendar);
  const own = recordsOfSameLand(histories, featureId);
  const trail: PieceTrail = { rings: new Map(), guarded: new Set() };
  let current = histories;
  for (const { h, e } of laterEntriesOf(histories, featureId, baseTime, calendar, countryId)) {
    if (carrying.size === 0) break;
    const { featureId: owner, series } = current[h]!;
    const entry = series.entries[e]!;
    const isArea = entry.anchor.snapshot.features.some((f) => f.id === owner && f.kind === FEATURE_KIND.Leaf);
    const isDirectDomain = owner !== featureId && owner !== countryId;
    const stop: StopCarry = (carry, redrawn) => {
      if (isDirectDomain && !redrawn) keptByDirectDomain.add(carry);
      else carrying.delete(carry);
    };
    if (!isDirectDomain && isArea) keptByDirectDomain.clear();
    const open = [...carrying].filter((carry) => !keptByDirectDomain.has(carry));
    if (open.length === 0) continue;
    let guard = NO_GUARD;
    if (isDirectDomain) {
      const subdomains = subdomainsDuring(current, featureId, owner, series.entries, e, calendar);
      const isTouchPoint = isTouchPointOn(histories, featureId, removedFromRings, baseTime, entry.start, calendar);
      guard = {
        keeps: (domain, carry, store) => breaksSubdomains(domain, carry, store, subdomains, isTouchPoint),
        redrawn: (rings, was) => redrawnBesides(rings, was, subdomains, oldCorners),
      };
    }
    const origin = ringOriginAt(histories, own, owner, histories[h]!.series.entries[e]!, baseTime, calendar);
    const all = removeFromEntry(entry, owner, open, stop, guard, origin, trail);
    if (all === undefined) continue;
    const next = withEntry(current, h, e, all.entry);
    // 国自身の錨で輪が壊れるか新しい重なりができるときは、確定時の検査で止める。T の後に広げた
    // 片から外したもの（`trail.guarded`）だけは、ここで止める。
    const isBroken = (after: readonly FeatureHistory[], removed: readonly DeletedCarry[]): boolean => {
      const [was, now] = [current[h]!.series.entries[e]!, after[h]!.series.entries[e]!];
      const guarded = removed.some((carry) => trail.guarded.has(carry));
      return createsTJunction(current, after) || ((isDirectDomain || guarded) && breaksRings(was, now, owner)) ||
        (guarded && growsOverOthers(current, h, e, now, rewriteScopeOf(current, after, calendar).region, calendar));
    };
    if (!isArea || !isBroken(next, all.removed)) {
      current = next;
      continue;
    }
    // まとめて外すと、新しい T 字ができるか直轄領の輪が壊れる。1 つずつ外し直し、問題が起きる
    // 頂点だけをこの錨で止める。輪を丸ごと外しても、T 字はできない。
    for (const carry of all.removed) {
      const one = removeFromEntry(current[h]!.series.entries[e]!, owner, [carry], stop, guard, origin, trail);
      if (one === undefined) continue;
      const candidate = withEntry(current, h, e, one.entry);
      if (isBroken(candidate, [carry])) stop(carry, false);
      else current = candidate;
    }
  }
  return current;
}
