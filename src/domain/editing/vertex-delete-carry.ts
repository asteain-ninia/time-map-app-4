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
import { FEATURE_KIND, isDirectDomainLeaf, referencedVertexIds, type Feature } from '../feature';
import { samePointAcrossSeam } from '../geo/seam';
import type { FeatureId, RingId, VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Ring } from '../ring';
import type { Calendar } from '../time/calendar';
import { landsShareLand, type Land } from '../promotion/land';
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
  /** T の直前に、その輪が囲んでいた所。読めなければ undefined。 */
  readonly inside: () => Land | undefined;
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
  inside: () => insideOfRing(ring, beforeStore.byId),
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

/**
 * より新しい年の錨の地物 `feature` から、材料 `carry` の頂点を外した地物。外す輪が無ければ `feature` をそのまま返し、
 * 外すと地物が成り立たなくなるか、輪が消えるなら undefined。
 */
function removeVertex(feature: Feature, carry: DeletedVertexCarry, store: VertexStore): Feature | undefined {
  const from = carry.ring;
  const ringIds =
    from === undefined || ringsCiting(feature, [carry.id]).some((r) => r.id === from.id)
      ? [from?.id]
      : ringsOnSameLand(ringsCiting(feature, [carry.id]), from, store);
  const targets = ringIds.map((ringId) => ({ vertexId: carry.id, ...(ringId === undefined ? {} : { ringId }) }));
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
    const next = removeVertex(current, carry, snapshot.vertices);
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
  const carrying = new Set<DeletedCarry>(carries);
  let current = histories;
  for (const { h, e } of laterEntriesOf(histories, featureId, baseTime, calendar)) {
    if (carrying.size === 0) break;
    const entry = current[h]!.series.entries[e]!;
    const owner = current[h]!.featureId;
    const all = removeFromEntry(entry, owner, [...carrying], carrying);
    if (all === undefined) continue;
    const isArea = entry.anchor.snapshot.features.some((f) => f.id === owner && f.kind === FEATURE_KIND.Leaf);
    const next = withEntry(current, h, e, all.entry);
    if (!isArea || !createsTJunction(current, next)) {
      current = next;
      continue;
    }
    // まとめて外すと新しい T 字ができる。材料ごとに外し直し、T 字を作る頂点だけを、この錨で止める（輪を丸ごと外しても、
    // 頂点の無い辺は残らないので T 字はできない）。
    for (const carry of all.removed) {
      const one = removeFromEntry(current[h]!.series.entries[e]!, owner, [carry], carrying);
      if (one === undefined) continue;
      const candidate = withEntry(current, h, e, one.entry);
      if (createsTJunction(current, candidate)) carrying.delete(carry);
      else current = candidate;
    }
  }
  return current;
}
