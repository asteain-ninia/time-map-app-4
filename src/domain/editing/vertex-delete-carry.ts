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
//          より新しい年から地物や輪を無くすことは、この引き継ぎではしない。
//       3. 外すと、その錨の効く年のどこかで新しい T 字（ほかの面情報の頂点が、頂点の無い辺の途中に乗る形）ができる錨。
//          その年から隣がその点を角に持つ・その点に別の頂点を持つ、など。境は共有頂点でつながったままにする。
//   - 外し方は T と同じ 1 本（`edit-ops.ts` の `deleteVertex`）で、T で外した輪と同じ輪からだけ外す。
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
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertexStore, getVertex, type VertexStore } from '../vertex';
import { citationsDropped } from './anchor-write';
import { deleteVertex, deleteVertices } from './edit-ops';
import { newTJunctionWithin } from './rewrite-breaks';
import { rewriteScopeOf } from './shape-neutral-vertex';

/** 引き継ぎの材料 1 件: T で削除した頂点と、T の直前に効いていた座標、T での外し方。 */
export interface DeletedVertexCarry {
  readonly id: VertexId;
  /** T の直前に効いていた座標。これと同じ点を持つ錨からだけ外す。 */
  readonly before: WorldCoordinate;
  /** 面情報で、T で頂点を外した輪。より新しい年の錨でも、この輪からだけ外す。 */
  readonly ringId?: RingId;
  /** T のこの削除で消えた輪。より新しい年の錨で、これ以外の輪が消えるなら反映しない。 */
  readonly removedRingIds: readonly RingId[];
}

/**
 * T の直前の地物 `featureBefore` から頂点 `vertexIds`（削除した順）を削除したときの、引き継ぎの材料。
 * 削除は画面の計画と同じ 1 本（`deleteVertices`）でやり直す。座標が引けない頂点は材料にしない（比べる相手が無い）。
 * 形が無くなる削除（その年から地物が存在しなくなる）は引き継がないので、空を返す。
 */
export function deletedVertexCarries(
  featureBefore: Feature,
  vertexIds: readonly VertexId[],
  beforeStore: VertexStore,
): readonly DeletedVertexCarry[] {
  const chain = deleteVertices(featureBefore, vertexIds);
  if (chain.kind !== 'feature') return [];
  return chain.steps.flatMap((step) => {
    const body = getVertex(beforeStore, step.vertexId);
    if (body === undefined) return [];
    return [
      {
        id: step.vertexId,
        before: body.coordinate,
        ...(step.ringId === undefined ? {} : { ringId: step.ringId }),
        removedRingIds: step.removedRingIds,
      },
    ];
  });
}

/**
 * 錨 `entry` の地物 `featureId` から、材料 `carries` の頂点を順に外した錨と、外した材料を返す。1 つも外さなければ
 * undefined。止める決まりの 1・2 に当たった頂点は `carrying` から除く（このモジュールの頭の注記）。
 *
 * 書き換えるのは、写しの中のその地物の形と、誰も引かなくなった頂点の体だけである（体を残すと、隣がその頂点を後で
 * 動かしたときに古い座標の体が残る。B204）。錨の開始・終わり・id は変えない。
 */
function removeFromEntry(
  entry: AnchorEntry,
  featureId: FeatureId,
  carries: readonly DeletedVertexCarry[],
  carrying: Map<VertexId, DeletedVertexCarry>,
): { readonly entry: AnchorEntry; readonly removed: readonly DeletedVertexCarry[] } | undefined {
  const snapshot = entry.anchor.snapshot;
  const feature = snapshot.features.find((f) => f.id === featureId);
  if (feature === undefined) return undefined;
  let current = feature;
  const removed: DeletedVertexCarry[] = [];
  for (const carry of carries) {
    // この錨が引いていない頂点は見ない。動いたわけではないので、次の錨へ進む。
    if (!referencedVertexIds(current).includes(carry.id)) continue;
    const held = getVertex(snapshot.vertices, carry.id);
    if (held === undefined) continue;
    if (!samePointAcrossSeam(held.coordinate, carry.before)) {
      // 利用者がこの年に動かした記録。ここから先の錨には、この頂点の削除を反映しない。
      carrying.delete(carry.id);
      continue;
    }
    const result = deleteVertex(
      carry.ringId === undefined
        ? { feature: current, vertexId: carry.id }
        : { feature: current, vertexId: carry.id, ringId: carry.ringId },
    );
    // T で外した輪がこの錨に無い・その輪は頂点を引いていない。この錨は変えずに、次の錨へ進む。
    if (result === undefined) continue;
    if (
      result.kind !== 'feature' ||
      result.selection.removedRingIds.some((id) => !carry.removedRingIds.includes(id))
    ) {
      // 地物が成り立たなくなる・T では消えなかった輪が消える。この記録から先には反映しない。
      carrying.delete(carry.id);
      continue;
    }
    current = result.feature;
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
 * T で削除した頂点（材料 `carries`。{@link deletedVertexCarries}）を、地物 `featureId` の自分の歴史の、T より新しい年の
 * 錨からも外した履歴を返す（このモジュールの頭の決まり）。`histories` は、T の錨を書き換えた後の履歴でよい
 * （T より新しい年の錨だけを見る）。書き換えが 1 本も無ければ **入力をそのまま返す**。
 */
export function carryVertexDeleteIntoLaterAnchors(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  baseTime: TimePoint,
  carries: readonly DeletedVertexCarry[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  const h = histories.findIndex((history) => history.featureId === featureId);
  if (h < 0 || carries.length === 0) return histories;
  // 新しい T 字は面情報の境にしかできない（継ぎ目の検出は面情報だけを見る）。
  const createsTJunction = (before: readonly FeatureHistory[], after: readonly FeatureHistory[]): boolean =>
    newTJunctionWithin(before, after, rewriteScopeOf(before, after, calendar), calendar);
  const carrying = new Map<VertexId, DeletedVertexCarry>(carries.map((c) => [c.id, c]));
  const count = histories[h]!.series.entries.length;
  let current = histories;
  for (let e = 0; e < count && carrying.size > 0; e += 1) {
    const entry = current[h]!.series.entries[e]!;
    // 「T より新しい年」だけ。T ちょうどの錨は削除そのものが書いている。
    if (compare(entry.start, baseTime, calendar) <= 0) continue;
    const all = removeFromEntry(entry, featureId, [...carrying.values()], carrying);
    if (all === undefined) continue;
    const isArea = entry.anchor.snapshot.features.some((f) => f.id === featureId && f.kind === FEATURE_KIND.Leaf);
    const next = withEntry(current, h, e, all.entry);
    if (!isArea || !createsTJunction(current, next)) {
      current = next;
      continue;
    }
    // まとめて外すと新しい T 字ができる。頂点ごとに外し直し、T 字を作る頂点だけを、この錨で止める。
    for (const carry of all.removed) {
      const one = removeFromEntry(current[h]!.series.entries[e]!, featureId, [carry], carrying);
      if (one === undefined) continue;
      const candidate = withEntry(current, h, e, one.entry);
      if (createsTJunction(current, candidate)) carrying.delete(carry.id);
      else current = candidate;
    }
  }
  return current;
}
