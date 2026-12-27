// 形が残る頂点の削除を、同じ地物のより新しい年の歴史の錨へ引き継ぐ（B654。所有者の決定 2026-12-25。技術方針 §6.22）。
//
// 歴史の錨はその年の全体の写しなので、T より新しい年の錨は、T で削除したはずの頂点の写しを持っている。削除が T の錨しか
// 書き換えないと、次の錨の年から頂点が戻る（1300 年に改名した後、1100 年で角を削除すると、1300 年から角が戻る）。
// 頂点の移動（`vertex-carry-forward.ts`）と辺への頂点の追加（`shared-edge-insert.ts`）はより新しい年の錨へ届くので、
// 削除だけが操作の順で地図を変えていた。
//
// 決まり（頂点の移動と同じで、止まる所は頂点ごとに決まる）:
//   - 見るのは、削除した地物の自分の歴史と、その地物の直轄領の歴史の、T より新しい年の錨だけ。直轄領は、下位領域を描いた年に
//     国の土地の残りを写した記録で、国の同じ頂点を持つ（B683）。年の順に 1 本の記録として見る。ほかの地物の記録は変えない（隣が同じ頂点を
//     引いていても、T の削除と同じに、選んだ地物からだけ外す。境の途中の一直線上の共有頂点だけは
//     `shared-vertex-delete.ts` が隣からも外す）。
//   - その錨の地物が頂点を引いていなければ、飛ばして次の錨へ進む（動いたわけではない）。
//   - 下位領域は書き換えないので、直轄領からは、外しても国の中に誰の土地でもない所や重なる所ができないときだけ外す。次の
//     どれかなら外さない（見るのは、その錨の効く年の全部の、同じ国の下にあるすべての階層の面情報）。
//       a. 下位領域が、外す頂点（なくなった輪なら、その輪の頂点のどれか）と同じ点に頂点を持つ。番号は違ってもよい。
//       b. 外して増減する土地（頂点とその両隣の三角形か、なくなった輪の中）に、下位領域の土地が重なる。頂点を外した後の辺の途中に、
//          下位領域の頂点が乗るときも同じ。
//       c. 頂点の隣が、下位領域が国の辺の途中に触れる点である（国の角を外したときと、増減する土地が違う）。
//          見分け方は {@link isTouchPointOn}。
//       d. 直轄領の輪が新しく自分と交わる。または、残っている穴が外周の外へ出る・飛び地どうしが重なるなど、輪の入れ子が新しく崩れる。
//   - 次の錨では、その頂点を外さず、そこから先の錨も見ない（その頂点はその錨から先に残る）。直轄領が 2・3 と、上の
//     a〜d で止まるときは、直轄領だけが止まり、国自身の錨へは引き継ぐ。国が 1 枚の面に戻った年より先の直轄領は、その面の形から
//     作った記録なので、また引き継ぐ。
//       1. 頂点を T の直前の座標と別の点に持つ錨（利用者がその年に動かした記録。原則 4）。ほかの頂点だけが動いた錨・
//          名前だけが違う錨には反映する。
//       2. 外すと地物が成り立たなくなる錨（線が 2 点未満・外周が 3 点未満）と、T では消えなかった輪が消える錨。
//          T に無かった地物や輪の消滅を、より新しい年に起こすことは、この引き継ぎではしない。
//       3. 外すと、その錨の効く年のどこかで新しい T 字（ほかの面情報の頂点が、頂点の無い辺の途中に乗る形）ができる錨。
//          その年から隣がその点を角に持つ・その点に別の頂点を持つ、など。境は共有頂点でつながったままにする。
//   - 外し方は T と同じ 1 本（`edit-ops.ts` の `deleteVertex`）で、T で外した輪と同じ id の輪から外す。
//   - その id の輪がその頂点を引いていない錨では、その頂点を引く、種類（領土・穴）が同じで、T で外した輪と囲む所が重なる
//     輪から外す（B684）。1 つの輪が 2 つに分かれると、元の id は片方の輪だけが持つので（`promotion/ring-identity.ts`）、
//     分かれた年と分かれていない年の間では、同じ土地の輪でも id が違うことがある。角を共有するだけで別の土地を囲む輪と、
//     T の削除の後もその頂点を引いている輪（同じ id）からは外さない。
//   - id の違う領土の輪が、利用者がその年に新しく描いた飛び地なら、頂点を外さず、そこから先の錨も見ない（原則 4。
//     {@link drawnByUser}）。次のどちらかなら、元の土地が分かれた片と読んで外す。どちらでもなければ、描いた飛び地と読む。
//       1. 元の土地から引き継いだ頂点が 2 つ以上ある。数えるのは、T までにこの地物が引いた頂点と、T より新しい年に T の輪と
//          同じ id の輪が引いた頂点。
//       2. 元の土地の中に収まり、引き継いでいない角が全部、元の輪の辺の途中に乗るか、ほかの面情報も引く頂点である。
//          重なりの解決・分割・穴あけは土地を削るだけなので、アプリが作る角は、削る線と元の輪の交点か、削る線の角になる。
//     国の記録と直轄領の記録は、合わせて 1 つの地物の記録と読む（引き継いだ頂点は両方から集め、「ほかの面情報」にはどちらも
//     数えない）。直轄領に描いた飛び地で止まるときは、頂点を動かした錨と同じに、国自身の錨にも引き継がない。
//     記録には、輪をだれが作ったかの欄が無い。元の頂点を 2 つ使って描いた飛び地は、1 と見分けられないので外す。
//   - **T で穴・飛び地がなくなったら、頂点ごとではなく、同じ輪（輪の id）を丸ごと外すか、1 点も変えずに残す**（B670。
//     所有者の決定 2026-12-26）。頂点の番号と座標（世界を一周する輪は内側の極も）が T の直前の輪と全部同じ（写しのまま）なら外す。違う（利用者がその年に
//     頂点を追加・削除・移動して描き直した形）なら、その形のまま残して止まる。頂点ごとに外すと、残りの頂点で、利用者が
//     描いていない形ができる。一緒に消える中の飛び地も同じに比べる。輪の無い錨は飛ばし、2 に当たる錨（その輪しか残って
//     いない・T に無かった飛び地が中にある）でも、輪を元のまま残して止まる。輪の id が違っても、写しのままの輪があれば
//     それを外す（2 つに分かれた輪を年ごとに組み直すと、片の id は年ごとに違う）。写しのままの輪も同じ id の輪も無く、上の
//     決まりで同じ土地を囲むと読む輪があれば、描き直した形として止まる。
//
// 形の変わった錨に新しい重なり・自己交差・穴のはみ出しができるかは、ここでは見ない。確定の手続きが、参照の変わった錨を
// 編集の前と比べて見る（頂点の移動を引き継いだ錨と同じ扱い: 重なりは重なりの解決で止まり、輪の傷は確定しない）。
//
// 純粋。変わらない錨・系列は同じ参照のまま返す。

import { createAnchorSnapshot } from '../anchor';
import { effectiveEnd, withEntrySnapshot, type AnchorEntry } from '../anchor-series';
import type { WorldCoordinate } from '../coordinate';
import { FEATURE_KIND, isDirectDomainLeaf, referencedVertexIds, type Feature } from '../feature';
import { alignMultiPolygon, samePointAcrossSeam, samePointKey } from '../geo/seam';
import { grownFlaw, NO_FLAWS, ringCoordinates, ringFlaws, type RingFlaws } from '../geometry/ring-flaws';
import { locatePointInMultiPolygon, POINT_LOCATION, ringIsCollinear } from '../geometry/predicates';
import type { FeatureId, RingId, VertexId } from '../ids';
import { liesMidEdge } from '../knife/split-geometry';
import type { FeatureHistory } from '../persistence/serialize';
import { createTerritoryRing, RING_KIND, type Ring } from '../ring';
import { validateRingHierarchy } from '../ring-hierarchy';
import type { Calendar } from '../time/calendar';
import { landOfShape, landsShareLand, landWithin, type Land } from '../promotion/land';
import { midEdgeIndexOnRing } from '../promotion/mid-edge-contact';
import { insideOfRing } from '../promotion/ring-identity';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertexStore, getVertex, type VertexStore } from '../vertex';
import { circlingRingFlaws } from '../world-ring/recorded-shape';
import { citationsDropped } from './anchor-write';
import { deleteVertex, deleteVertices, deleteWholeRing } from './edit-ops';
import { newTJunctionWithin } from './rewrite-breaks';
import { rewriteScopeOf } from './shape-neutral-vertex';

/**
 * 引き継ぎの材料 1 件: T で削除した頂点と、T の直前に効いていた座標、T での外し方。同じ頂点を 2 つの輪が引く面情報
 * （外周と穴が 1 点で触れる形）では、輪ごとに 1 件ずつできる。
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
  /** 点が、T の直前のその輪の辺の途中に乗るか。 */
  readonly onEdge: (p: WorldCoordinate) => boolean;
  /** T の削除の後も、外した頂点を引いている輪。 */
  readonly stillCiting: ReadonlySet<RingId>;
  /** T の削除の後の地物の、全部の輪。 */
  readonly left: ReadonlySet<RingId>;
}

/** 輪 1 つの形: 頂点の番号と座標（体が引けない頂点は undefined）の並びと、世界を一周する輪なら内側の極。 */
interface RingOutline {
  readonly points: readonly { readonly id: VertexId; readonly coordinate: WorldCoordinate | undefined }[];
  readonly circlingSide: Ring['circlingSide'];
}

/** 引き継ぎの材料 1 件: T の削除でなくなった穴・飛び地。より新しい年の錨からも、写しのままなら丸ごと外す（B670）。 */
export interface VanishedRingCarry {
  readonly vanished: RemovedFromRing;
  /**
   * T の削除で消えた輪の全部（穴の中の飛び地も）の、T の直前の形。より新しい年の錨で、これ以外の輪か、これと違う形の輪が
   * 消えるなら反映しない。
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

/** 2 つの輪の形が、頂点の番号も座標も内側の極も同じか。体の引けない頂点があれば、比べられないので違うとする。 */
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

/** T で輪 `ring` から頂点 `vertexIds` を外したことの手がかり。`after` は、T の削除の後の地物。 */
const removedFrom = (ring: Ring, vertexIds: readonly VertexId[], beforeStore: VertexStore, after: Feature): RemovedFromRing => ({
  id: ring.id,
  kind: ring.kind,
  vertexIds,
  outline: outlineOf(ring, beforeStore),
  inside: () => insideOfRing(ring, beforeStore.byId),
  onEdge: (p) => midEdgeIndexOnRing(p, ring, beforeStore) >= 0,
  stillCiting: new Set(ringsCiting(after, vertexIds).map((r) => r.id)),
  left: new Set(ringsOf(after).map((r) => r.id)),
});

/**
 * より新しい年の錨の輪 `rings` のうち、T の輪 `from` とは id が違っても、同じ土地を囲むと読む輪（このモジュールの頭の
 * 決まり）。1 つの輪が分かれた片どうしが頂点で触れていると、2 つ以上になる。T で外した頂点を引いていない輪は、T の削除の
 * 後には無い id の輪だけを見る（なくなった飛び地を囲む外周は、同じ土地の輪ではない）。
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

/** 錨の輪が、元の土地が分かれた片か、利用者が描いた飛び地かを見分ける材料。 */
interface RingOrigin {
  /** 元の土地から引き継いだと数える頂点（このモジュールの頭の決まり）。`ringId` は、T で頂点を外した輪。 */
  readonly inherited: (ringId: RingId) => ReadonlySet<VertexId>;
  /** ほかの面情報が、どれかの年に引く頂点か。 */
  readonly citedByOthers: (id: VertexId) => boolean;
}

/**
 * 地物 `featureId` と同じ土地の記録を持つ地物の番号: 自分と、直轄領と国の間なら相手も。直轄領は国の土地の残りを写した記録
 * なので、国の頂点を引いていても「ほかの面情報」ではない。
 */
const recordsOfSameLand = (histories: readonly FeatureHistory[], featureId: FeatureId): ReadonlySet<FeatureId> =>
  new Set([featureId, ...histories.flatMap(({ featureId: owner, series }) => series.entries.flatMap(({ anchor }) =>
    anchor.snapshot.features.flatMap((f) => {
      if (f.id !== owner || f.parentId === undefined || !isDirectDomainLeaf(f)) return [];
      return f.parentId === featureId ? [f.id] : f.id === featureId ? [f.parentId] : [];
    })))]);

/** `start` 年の錨の {@link RingOrigin}。`sameLand`（{@link recordsOfSameLand}）の記録は、合わせて 1 つの地物の記録と読む。 */
function ringOriginAt(
  histories: readonly FeatureHistory[],
  sameLand: ReadonlySet<FeatureId>,
  start: TimePoint,
  baseTime: TimePoint,
  calendar: Calendar,
): RingOrigin {
  const recordsOf = (own: boolean) => histories.filter(({ featureId }) => sameLand.has(featureId) === own).flatMap(({ featureId, series }) =>
    series.entries.flatMap((entry) => entry.anchor.snapshot.features.filter((f) => f.id === featureId).map((f) => ({ start: entry.start, rings: ringsOf(f) }))));
  return {
    inherited: (ringId) =>
      new Set(recordsOf(true).filter((r) => compare(r.start, start, calendar) < 0).flatMap((r) =>
        (compare(r.start, baseTime, calendar) <= 0 ? r.rings : r.rings.filter((ring) => ring.id === ringId)).flatMap((ring) => ring.vertexIds))),
    citedByOthers: (id) => recordsOf(false).some((r) => r.rings.some((ring) => ring.vertexIds.includes(id))),
  };
}

/**
 * T の輪 `from` とは id の違う、同じ土地を囲むと読む輪 `ring` が、利用者が新しく描いた飛び地か（このモジュールの頭の決まり）。
 * `ring` は、頂点を外す前の錨の輪を渡す（まとめて削除した頂点も、引き継いだ頂点に数える）。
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
 * T の直前の地物 `featureBefore` から頂点 `vertexIds`（削除した順）を削除したときの、引き継ぎの材料。
 * 削除は画面の計画と同じ 1 本（`deleteVertices`）でやり直す。なくなった輪から外した頂点は、輪 1 つの材料にまとめる
 * （一緒に消えた中の輪は、外側の輪の材料が運ぶ）。座標が引けない頂点は材料にしない（比べる相手が無い）。
 * 形が無くなる削除（その年から地物が存在しなくなる）は引き継がないので、空を返す。
 */
export function deletedVertexCarries(
  featureBefore: Feature,
  vertexIds: readonly VertexId[],
  beforeStore: VertexStore,
): readonly DeletedCarry[] {
  const chain = deleteVertices(featureBefore, vertexIds);
  if (chain.kind !== 'feature') return [];
  const removedRingIds = new Set(chain.steps.flatMap((step) => step.removedRingIds));
  const vanished: VanishedRingCarry[] = [];
  if (featureBefore.kind === FEATURE_KIND.Leaf) {
    const before = new Map(
      featureBefore.shape.rings.filter((r) => removedRingIds.has(r.id)).map((r) => [r.id, outlineOf(r, beforeStore)]),
    );
    for (const ring of featureBefore.shape.rings) {
      if (!removedRingIds.has(ring.id)) continue;
      if (ring.parentRingId !== undefined && removedRingIds.has(ring.parentRingId)) continue;
      vanished.push({ vanished: removedFrom(ring, ring.vertexIds, beforeStore, chain.feature), before });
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
        ...(ring === undefined ? {} : { ring: removedFrom(ring, [step.vertexId], beforeStore, chain.feature) }),
      },
    ];
  });
  return [...vertices, ...vanished];
}

/** より新しい年の錨の地物 `feature` で、材料 `carry` の頂点を外す輪の候補。点情報・線情報は undefined 1 つ。 */
function ringIdsToRemoveFrom(feature: Feature, { id, ring: from }: DeletedVertexCarry, store: VertexStore): readonly (RingId | undefined)[] {
  const citing = ringsCiting(feature, [id]);
  return from === undefined || citing.some((r) => r.id === from.id) ? [from?.id] : ringsOnSameLand(citing, from, store);
}

/**
 * より新しい年の錨の地物 `feature` の輪 `ringIds` から、頂点 `id` を外した地物。外す輪が無ければ `feature` をそのまま
 * 返し、外すと地物が成り立たなくなるか、輪が消えるなら undefined。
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
    if (result.kind !== 'feature' || result.selection.removedRingIds.length > 0) return undefined;
    current = result.feature;
  }
  return current;
}

/** 直轄領の錨で、下位領域との間を確かめるもの。 */
interface SubdomainGuard {
  /** `domain` から材料 `carry` を外すと、このモジュールの頭の a〜c のどれかに当たるか。 */
  readonly keeps: (domain: Feature, carry: DeletedCarry, store: VertexStore) => boolean;
  /** T の直前に `was` だった輪が、いまの `rings` になったのは、下位領域を描いたためだけではないか。 */
  readonly redrawn: (rings: readonly RingOutline[], was: RingOutline) => boolean;
}

/** 国自身の錨。下位領域とは比べず、T の直前と違う輪は、利用者が描き直したものと数える。 */
const NO_GUARD: SubdomainGuard = { keeps: () => false, redrawn: () => true };

/** 材料の引き継ぎを、この錨で止める。`redrawn` は、利用者がその年に頂点を動かした・輪を描き直した記録に当たったか。 */
type StopCarry = (carry: DeletedCarry, redrawn: boolean) => void;

/**
 * 錨 `entry` の地物 `featureId` から、材料 `carries` の頂点・輪を順に外した錨と、外した材料を返す。1 つも外さなければ
 * undefined。止める決まりの 1・2 と、`guard` の `keeps` に当たった材料は `stop` へ渡す（このモジュールの頭の注記）。
 *
 * 書き換えるのは、写しの中のその地物の形と、誰も引かなくなった頂点の体だけである（体を残すと、隣がその頂点を後で
 * 動かしたときに古い座標の体が残る。B204）。錨の開始・終わり・id は変えない。
 */
function removeFromEntry(
  entry: AnchorEntry,
  featureId: FeatureId,
  carries: readonly DeletedCarry[],
  stop: StopCarry,
  guard: SubdomainGuard,
  origin: RingOrigin,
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
        // その輪がこの錨に無い。この錨は変えずに、次の錨へ進む。同じ土地を囲む別の id の輪があれば、形が変わっているので止まる。
        if (onSameLand.length > 0) stop(carry, isRedrawn());
        continue;
      }
      const removedIds = new Set(result.selection.removedRingIds);
      const copies = ringsOf(current).filter((r) => removedIds.has(r.id) && [...before.values()].some((outline) => isCopyOf(r, outline)));
      if (result.kind !== 'feature' || copies.length < removedIds.size) {
        // その輪しか残っていない・T には無かった輪も消える・利用者がこの年に描き直した輪が消える。輪を元のまま残し、
        // この記録から先には反映しない。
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
    // この錨が引いていない頂点は見ない。動いたわけではないので、次の錨へ進む。
    if (!referencedVertexIds(current).includes(carry.id)) continue;
    const held = getVertex(snapshot.vertices, carry.id);
    if (held === undefined) continue;
    if (!samePointAcrossSeam(held.coordinate, carry.before)) {
      // 利用者がこの年に動かした記録。ここから先の錨には、この頂点の削除を反映しない。
      stop(carry, true);
      continue;
    }
    // 利用者がこの年に描いた飛び地には、頂点を残す。ここから先の錨にも、この頂点の削除を反映しない。
    const from = carry.ring;
    const candidates = ringIdsToRemoveFrom(current, carry, snapshot.vertices);
    const ringIds = candidates.filter((id) => {
      const ring = from === undefined || id === from.id ? undefined : ringsOf(feature).find((r) => r.id === id);
      return ring === undefined || !drawnByUser(ring, from!, snapshot.vertices, origin);
    });
    if (ringIds.length < candidates.length) stop(carry, true);
    const next = removeVertex(current, carry.id, ringIds);
    // 頂点を外す輪がこの錨に無い。この錨は変えずに、次の錨へ進む。
    if (next === current) continue;
    if (next === undefined || guard.keeps(current, carry, snapshot.vertices)) {
      // 地物が成り立たなくなる・下位領域との間が崩れる・T では消えなかった輪が消える。この記録から先には反映しない。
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

/** `histories[h]` の `e` 番目の錨を差し替えた履歴の並び（ほかは同じ参照）。 */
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
 * T の削除を引き継ぐ錨の場所を、年の順に並べる: 地物 `featureId` の、T より新しい年の錨と、`featureId` の直轄領の、直轄領として
 * 存在し始める年から先の錨。国が集約地物の年には国の輪郭が無く、土地の残りを直轄領が持つ（B683）。
 */
function laterEntriesOf(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  baseTime: TimePoint,
  calendar: Calendar,
): readonly { readonly h: number; readonly e: number; readonly start: TimePoint }[] {
  return histories
    .flatMap(({ featureId: owner, series }, h) => {
      // T ちょうどの錨は削除そのものが書いている。
      const later = series.entries.flatMap(({ start }, e) => (compare(start, baseTime, calendar) > 0 ? [{ h, e, start }] : []));
      if (owner === featureId) return later;
      const first = later.findIndex(({ e }) => series.entries[e]!.anchor.snapshot.features.some(
        (f) => f.id === owner && isDirectDomainLeaf(f) && f.parentId === featureId));
      return first < 0 ? [] : later.slice(first);
    })
    .sort((a, b) => compare(a.start, b.start, calendar));
}

/** 直轄領の錨の効く年にある下位領域の、頂点の点（{@link samePointKey}）と土地。土地が読めない下位領域は undefined。 */
interface SubdomainLand {
  readonly points: ReadonlyMap<string, WorldCoordinate>;
  readonly lands: readonly (Land | undefined)[];
}

/** 直轄領 `ownerId` の錨 `entries[e]` の効くどこかの年にある、国 `parentId` の下のすべての階層の面情報。 */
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
 * 点 `p` が、国の角ではないか。直轄領の頂点のうち国の角ではない点は、下位領域が国の辺の途中に触れてできた点である。
 *
 * 国 `featureId` が 1 枚の面の錨を、`until` 年から古いほうへ見て、`p` が境に乗る最初の錨で決める。T の直前の輪 `removed` は、
 * T の錨より先に見る。もう無い角を直轄領が残していることがあるので、T の錨だけでは決められない。古い年にだけ国の角だった点が
 * T の国の辺の途中にあれば、角とは数えない。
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
 * 直轄領 `domain` から材料 `carry` を外すと、下位領域 `subdomains` との間に、誰の土地でもない所か重なる所ができるか
 * （このモジュールの頭の a〜c）。`isTouchPoint` は {@link isTouchPointOn}。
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

/** 錨 `before` を `after` にすると、地物 `featureId` の輪が新しく自分と交わるか、輪の入れ子が新しく崩れるか（このモジュールの頭の d）。 */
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

const cornerKey = (id: VertexId, p: WorldCoordinate): string => JSON.stringify([id, samePointKey(p)]);

const cornersIn = ({ anchor: { snapshot } }: AnchorEntry, feature: Feature): readonly string[] =>
  referencedVertexIds(feature).flatMap((id) => {
    const body = getVertex(snapshot.vertices, id);
    return body === undefined ? [] : [cornerKey(id, body.coordinate)];
  });

/** 国 `featureId` が 1 枚の面の、`until` 年までの錨の頂点（{@link cornerKey}）。 */
function countryCornersUntil(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  until: TimePoint,
  calendar: Calendar,
): ReadonlySet<string> {
  const entries = histories.find((h) => h.featureId === featureId)?.series.entries ?? [];
  return new Set(entries.filter(({ start }) => compare(start, until, calendar) <= 0).flatMap((entry) =>
    entry.anchor.snapshot.features.filter((f) => f.id === featureId && f.kind === FEATURE_KIND.Leaf).flatMap((f) => cornersIn(entry, f))));
}

/** 直轄領 `ownerId` の、国 `parentId` の直轄領としての最初の錨の頂点（{@link cornerKey}）。 */
function firstDomainCorners(entries: readonly AnchorEntry[], ownerId: FeatureId, parentId: FeatureId): ReadonlySet<string> {
  for (const entry of entries) {
    const domain = entry.anchor.snapshot.features.find((f) => f.id === ownerId && isDirectDomainLeaf(f) && f.parentId === parentId);
    if (domain !== undefined) return new Set(cornersIn(entry, domain));
  }
  return new Set();
}

/**
 * T の直前に `was` だった輪が、いまの `rings`（分かれていれば 2 つ以上）になったのは、下位領域 `subdomains` を描いたため
 * だけではないか。下位領域を描くと、輪には下位領域の頂点と同じ点の頂点が増え、下位領域が覆った所の頂点が無くなる。
 * 先の削除で、下位領域のために直轄領に残した国の角（`isKeptCorner`）も、利用者が足した頂点ではない。
 * ほかの違い（座標の動いた頂点など）は、利用者が描き直したものと数える。
 */
function redrawnBesides(
  rings: readonly RingOutline[],
  was: RingOutline,
  subdomains: SubdomainLand,
  isKeptCorner: (id: VertexId, p: WorldCoordinate) => boolean,
): boolean {
  const now = rings.flatMap(({ points }) => points);
  if (rings.some((r) => r.circlingSide !== was.circlingSide) || now.some((p) => p.coordinate === undefined)) return true;
  const keyOf = (p: RingOutline['points'][number]): string | undefined => (p.coordinate === undefined ? undefined : samePointKey(p.coordinate));
  const [before, after] = [new Map(was.points.map((p) => [p.id, keyOf(p)])), new Set(now.map(keyOf))];
  const had = new Set(before.values());
  if (now.some((p) => before.has(p.id) && before.get(p.id) !== keyOf(p))) return true;
  if (now.some((p) => !had.has(keyOf(p)) && !subdomains.points.has(keyOf(p)!) && !isKeptCorner(p.id, p.coordinate!))) return true;
  // 180 度の線をまたぐ下位領域は、点のある側で輪を連続の経度にそろえてから見る。
  const covered = ({ lon, lat }: WorldCoordinate): boolean => subdomains.lands.some((land) => {
    if (land?.kind !== 'planar') return false;
    const shape = alignMultiPolygon(land.shape, lon);
    return [-360, 0, 360].some((turn) => locatePointInMultiPolygon({ lon: lon + turn, lat }, shape) !== POINT_LOCATION.Outside);
  });
  return was.points.some((p) => !after.has(keyOf(p)) && (p.coordinate === undefined || !covered(p.coordinate)));
}

/**
 * T で削除した頂点・なくなった輪（材料 `carries`。{@link deletedVertexCarries}）を、地物 `featureId` とその直轄領の、T より新しい年の
 * 錨（{@link laterEntriesOf}）からも外した履歴を返す（このモジュールの頭の決まり）。`histories` は、T の錨を書き換えた後の履歴でよい
 * （T より新しい年の錨だけを見る）。書き換えが 1 本も無ければ **入力をそのまま返す**。
 */
export function carryVertexDeleteIntoLaterAnchors(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  baseTime: TimePoint,
  carries: readonly DeletedCarry[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  if (carries.length === 0) return histories;
  // 新しい T 字は面情報の境にしかできない（継ぎ目の検出は面情報だけを見る）。
  const createsTJunction = (before: readonly FeatureHistory[], after: readonly FeatureHistory[]): boolean =>
    newTJunctionWithin(before, after, rewriteScopeOf(before, after, calendar), calendar);
  // なくなった輪を先に外す。穴と外周の角を一度に削除したとき、まだ残っている穴が外周の外へ出ると読まないようにする。
  const carrying = new Set<DeletedCarry>([...carries].sort((a, b) => Number('vanished' in b) - Number('vanished' in a)));
  // 直轄領だけが止まった材料。国が 1 枚の面に戻る錨で空にする。
  const keptByDirectDomain = new Set<DeletedCarry>();
  const removedFromRings = carries.flatMap((carry) => ('vanished' in carry ? [] : (carry.ring?.outline ?? [])));
  const oldCorners = countryCornersUntil(histories, featureId, baseTime, calendar);
  const sameLand = recordsOfSameLand(histories, featureId);
  let current = histories;
  for (const { h, e } of laterEntriesOf(histories, featureId, baseTime, calendar)) {
    if (carrying.size === 0) break;
    const { featureId: owner, series } = current[h]!;
    const entry = series.entries[e]!;
    const isArea = entry.anchor.snapshot.features.some((f) => f.id === owner && f.kind === FEATURE_KIND.Leaf);
    const isDirectDomain = owner !== featureId;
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
      const keeps: SubdomainGuard['keeps'] = (domain, carry, store) => breaksSubdomains(domain, carry, store, subdomains, isTouchPoint);
      const { features, vertices } = entry.anchor.snapshot;
      const domain = features.find((f) => f.id === owner);
      const firstCorners = firstDomainCorners(series.entries, owner, featureId);
      // 国のどの記録からも先に消えた角は、直轄領の最初の記録からあり、今も下位領域のために外せない頂点で見分ける。
      const isKeptCorner = (id: VertexId, p: WorldCoordinate): boolean =>
        oldCorners.has(cornerKey(id, p)) ||
        (firstCorners.has(cornerKey(id, p)) && domain !== undefined && keeps(domain, { id, before: p }, vertices));
      guard = { keeps, redrawn: (rings, was) => redrawnBesides(rings, was, subdomains, isKeptCorner) };
    }
    const origin = ringOriginAt(histories, sameLand, entry.start, baseTime, calendar);
    const all = removeFromEntry(entry, owner, open, stop, guard, origin);
    if (all === undefined) continue;
    const next = withEntry(current, h, e, all.entry);
    // 国自身の錨で輪が壊れるときは、確定の手続きが断る。
    const isBroken = (after: readonly FeatureHistory[]): boolean =>
      createsTJunction(current, after) ||
      (isDirectDomain && breaksRings(current[h]!.series.entries[e]!, after[h]!.series.entries[e]!, owner));
    if (!isArea || !isBroken(next)) {
      current = next;
      continue;
    }
    // まとめて外すと、新しい T 字ができるか、直轄領の輪が壊れる。材料ごとに外し直し、そうなる頂点だけを、この錨で止める
    // （輪を丸ごと外しても、頂点の無い辺は残らないので T 字はできない）。
    for (const carry of all.removed) {
      const one = removeFromEntry(current[h]!.series.entries[e]!, owner, [carry], stop, guard, origin);
      if (one === undefined) continue;
      const candidate = withEntry(current, h, e, one.entry);
      if (isBroken(candidate)) stop(carry, false);
      else current = candidate;
    }
  }
  return current;
}
