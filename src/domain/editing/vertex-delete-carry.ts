// 形が残る頂点の削除を、同じ地物のより新しい年の歴史の錨へ引き継ぐ（B654。所有者の決定 2026-12-25。技術方針 §6.22）。
//
// 歴史の錨はその年の全体の写しなので、T より新しい年の錨は、T で削除したはずの頂点の写しを持っている。削除が T の錨しか
// 書き換えないと、次の錨の年から頂点が戻る（1300 年に改名した後、1100 年で角を削除すると、1300 年から角が戻る）。
// 頂点の移動（`vertex-carry-forward.ts`）と辺への頂点の追加（`shared-edge-insert.ts`）はより新しい年の錨へ届くので、
// 削除だけが操作の順で地図を変えていた。
//
// 決まり（頂点の移動と同じで、止まる所は頂点ごとに決まる）:
//   - 見るのは、削除した地物の自分の歴史の、T より新しい年の錨だけ。ほかの地物の記録は変えない（隣が同じ頂点を
//     引いていても、T の削除と同じに、選んだ地物からだけ外す。境の途中の一直線上の共有頂点だけは
//     `shared-vertex-delete.ts` が隣からも外す）。
//   - その錨の地物が頂点を引いていなければ、飛ばして次の錨へ進む（動いたわけではない）。
//   - 次の錨では、その頂点を外さず、そこから先の錨も見ない（その頂点はその錨から先に残る）。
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
//       2. 元の土地の中に収まり、引き継いでいない角が全部、元の輪の辺の途中に乗るか、ほかの面情報も引く頂点である。元の輪の
//          形は、T の直前と、T より新しい年に同じ id の輪が描き直された形のどれか 1 つで見る。
//          重なりの解決・分割・穴あけは土地を削るだけなので、アプリが作る角は、削る線と元の輪の交点か、削る線の角になる。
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
import { withEntrySnapshot, type AnchorEntry } from '../anchor-series';
import type { WorldCoordinate } from '../coordinate';
import { FEATURE_KIND, referencedVertexIds, type Feature } from '../feature';
import { samePointAcrossSeam } from '../geo/seam';
import type { FeatureId, RingId, VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { RING_KIND, type Ring } from '../ring';
import type { Calendar } from '../time/calendar';
import { landsShareLand, landWithin, type Land } from '../promotion/land';
import { midEdgeIndexOnRing } from '../promotion/mid-edge-contact';
import { insideOfRing } from '../promotion/ring-identity';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertexStore, getVertex, type VertexStore } from '../vertex';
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
  /** T の直前に、その輪が引いていた頂点。 */
  readonly members: readonly VertexId[];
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
  members: ring.vertexIds,
  ...originalOutline(ring, beforeStore),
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

/** 元の土地の輪の、ある年の形。 */
type OriginalOutline = Pick<RemovedFromRing, 'inside' | 'onEdge'>;

const originalOutline = (ring: Ring, store: VertexStore): OriginalOutline => ({
  inside: () => insideOfRing(ring, store.byId),
  onEdge: (p) => midEdgeIndexOnRing(p, ring, store) >= 0,
});

/** 錨の輪が、元の土地が分かれた片か、利用者が描いた飛び地かを見分ける材料。 */
interface RingOrigin {
  /** 元の土地から引き継いだと数える頂点（このモジュールの頭の決まり）。`ringId` は、T で頂点を外した輪。 */
  readonly inherited: (ringId: RingId) => ReadonlySet<VertexId>;
  /** T より新しく、この錨より古い年の、同じ id の輪の形。元の土地を広げた後に分かれた片を見分ける。 */
  readonly reshaped: (ringId: RingId) => readonly OriginalOutline[];
  /** ほかの面情報が、どれかの年に引く頂点か。 */
  readonly citedByOthers: (id: VertexId) => boolean;
}

/** 地物 `histories[h]` の `e` 番目の錨の {@link RingOrigin}。 */
function ringOriginAt(histories: readonly FeatureHistory[], h: number, e: number, baseTime: TimePoint, calendar: Calendar): RingOrigin {
  const { featureId, series } = histories[h]!;
  const older = series.entries.slice(0, e).map(({ start, anchor: { snapshot } }) => {
    const own = snapshot.features.find((f) => f.id === featureId);
    return { rings: own === undefined ? [] : ringsOf(own), store: snapshot.vertices, afterBase: compare(start, baseTime, calendar) > 0 };
  });
  return {
    inherited: (ringId) =>
      new Set(older.flatMap(({ rings, afterBase }) => rings.filter((r) => !afterBase || r.id === ringId).flatMap((r) => r.vertexIds))),
    reshaped: (ringId) =>
      older.flatMap(({ rings, store, afterBase }) => (afterBase ? rings.filter((r) => r.id === ringId).map((r) => originalOutline(r, store)) : [])),
    citedByOthers: (id) =>
      histories.some((history, i) => i !== h && history.series.entries.some(({ anchor }) =>
        anchor.snapshot.features.some((f) => f.id === history.featureId && f.kind === FEATURE_KIND.Leaf && ringsCiting(f, [id]).length > 0))),
  };
}

/**
 * T の輪 `from` とは id の違う、同じ土地を囲むと読む輪 `ring` が、利用者が新しく描いた飛び地か（このモジュールの頭の決まり）。
 * `ring` は、頂点を外す前の錨の輪を渡す（まとめて削除した頂点も、引き継いだ頂点に数える）。
 */
function drawnByUser(ring: Ring, from: RemovedFromRing, store: VertexStore, origin: RingOrigin): boolean {
  if (ring.kind !== RING_KIND.Territory) return false;
  const inherited = origin.inherited(from.id);
  const own = ring.vertexIds.filter((id) => !inherited.has(id) && !from.members.includes(id));
  if (ring.vertexIds.length - own.length >= 2) return false;
  const now = insideOfRing(ring, store.byId);
  if (now === undefined) return true;
  const corners = own.filter((id) => !origin.citedByOthers(id)).map((id) => getVertex(store, id)?.coordinate);
  return ![from, ...origin.reshaped(from.id)].some(({ inside, onEdge }) => {
    const was = inside();
    return was !== undefined && landWithin(now, was) && corners.every((at) => at !== undefined && onEdge(at));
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

/**
 * 錨 `entry` の地物 `featureId` から、材料 `carries` の頂点・輪を順に外した錨と、外した材料を返す。1 つも外さなければ
 * undefined。止める決まりの 1・2 に当たった材料は `carrying` から除く（このモジュールの頭の注記）。
 *
 * 書き換えるのは、写しの中のその地物の形と、誰も引かなくなった頂点の体だけである（体を残すと、隣がその頂点を後で
 * 動かしたときに古い座標の体が残る。B204）。錨の開始・終わり・id は変えない。
 */
function removeFromEntry(
  entry: AnchorEntry,
  featureId: FeatureId,
  carries: readonly DeletedCarry[],
  carrying: Set<DeletedCarry>,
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
      const copy = ringsOf(current).find((r) => r.kind === vanished.kind && isCopyOf(r, before.get(vanished.id)!));
      const result = deleteWholeRing(current, copy?.id ?? vanished.id);
      if (result === undefined) {
        // その輪がこの錨に無い。この錨は変えずに、次の錨へ進む。同じ土地を囲む別の id の輪があれば、描き直した形なので止まる。
        if (ringsOnSameLand(ringsOf(current), vanished, snapshot.vertices).length > 0) carrying.delete(carry);
        continue;
      }
      const removedIds = new Set(result.selection.removedRingIds);
      const copies = ringsOf(current).filter((r) => removedIds.has(r.id) && [...before.values()].some((was) => isCopyOf(r, was)));
      if (result.kind !== 'feature' || copies.length < removedIds.size) {
        // その輪しか残っていない・T には無かった輪も消える・利用者がこの年に描き直した輪が消える。輪を元のまま残し、
        // この記録から先には反映しない。
        carrying.delete(carry);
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
      carrying.delete(carry);
      continue;
    }
    // 利用者がこの年に描いた飛び地には、頂点を残す。ここから先の錨にも、この頂点の削除を反映しない。
    const from = carry.ring;
    const candidates = ringIdsToRemoveFrom(current, carry, snapshot.vertices);
    const ringIds = candidates.filter((id) => {
      const ring = from === undefined || id === from.id ? undefined : ringsOf(feature).find((r) => r.id === id);
      return ring === undefined || !drawnByUser(ring, from!, snapshot.vertices, origin);
    });
    if (ringIds.length < candidates.length) carrying.delete(carry);
    const next = removeVertex(current, carry.id, ringIds);
    // 頂点を外す輪がこの錨に無い。この錨は変えずに、次の錨へ進む。
    if (next === current) continue;
    if (next === undefined) {
      // 地物が成り立たなくなる・T では消えなかった輪が消える。この記録から先には反映しない。
      carrying.delete(carry);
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
 * T で削除した頂点・なくなった輪（材料 `carries`。{@link deletedVertexCarries}）を、地物 `featureId` の自分の歴史の、T より新しい年の
 * 錨からも外した履歴を返す（このモジュールの頭の決まり）。`histories` は、T の錨を書き換えた後の履歴でよい
 * （T より新しい年の錨だけを見る）。書き換えが 1 本も無ければ **入力をそのまま返す**。
 */
export function carryVertexDeleteIntoLaterAnchors(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  baseTime: TimePoint,
  carries: readonly DeletedCarry[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  const h = histories.findIndex((history) => history.featureId === featureId);
  if (h < 0 || carries.length === 0) return histories;
  // 新しい T 字は面情報の境にしかできない（継ぎ目の検出は面情報だけを見る）。
  const createsTJunction = (before: readonly FeatureHistory[], after: readonly FeatureHistory[]): boolean =>
    newTJunctionWithin(before, after, rewriteScopeOf(before, after, calendar), calendar);
  const carrying = new Set<DeletedCarry>(carries);
  const count = histories[h]!.series.entries.length;
  let current = histories;
  for (let e = 0; e < count && carrying.size > 0; e += 1) {
    const entry = current[h]!.series.entries[e]!;
    // 「T より新しい年」だけ。T ちょうどの錨は削除そのものが書いている。
    if (compare(entry.start, baseTime, calendar) <= 0) continue;
    const origin = ringOriginAt(histories, h, e, baseTime, calendar);
    const all = removeFromEntry(entry, featureId, [...carrying], carrying, origin);
    if (all === undefined) continue;
    const isArea = entry.anchor.snapshot.features.some((f) => f.id === featureId && f.kind === FEATURE_KIND.Leaf);
    const next = withEntry(current, h, e, all.entry);
    if (!isArea || !createsTJunction(current, next)) {
      current = next;
      continue;
    }
    // まとめて外すと新しい T 字ができる。材料ごとに外し直し、T 字を作る頂点だけを、この錨で止める（輪を丸ごと外しても、
    // 頂点の無い辺は残らないので T 字はできない）。
    for (const carry of all.removed) {
      const one = removeFromEntry(current[h]!.series.entries[e]!, featureId, [carry], carrying, origin);
      if (one === undefined) continue;
      const candidate = withEntry(current, h, e, one.entry);
      if (createsTJunction(current, candidate)) carrying.delete(carry);
      else current = candidate;
    }
  }
  return current;
}
