// U44 — apply an edit proposal to the live domain project (snapshot → anchor →
// FeatureHistory insert/replace). Pure domain logic, the keystone the live U13
// binding's `applyProposal` port consumes (spec §依存 U13; docs/現状.md U44).
//
// WHY THIS UNIT EXISTS (integration-lens honesty, 教訓 5.33):
// U13's `ConsistencyPorts.applyProposal` must turn one indivisible edit snapshot
// into a TRIAL `DomainProject` WITHOUT recording history. The low-level anchor
// primitives already exist (U09 anchor-series: createAnchorEntry / applyPastEdit
// / normalizeSeries) — what was missing is the pure "proposal → project history
// insert/replace" operation over {@link DomainProject}. This module is that op.
//
// このファイルが持つのは、通常編集（`FeatureSnapshot`。頂点・地物の移動、属性の保存、辺への頂点の追加、頂点の削除、
// 地物の削除、集約地物を動かす）の確定 `applyEditProposal` と、その予告 `reportVertexCarryForward`。ほかの確定は
// 操作ごとのファイルにある: 追加 `apply-add-proposal.ts`、分割・穴あけ `apply-carve-proposal.ts`、合体（結合）
// `apply-merge-proposal.ts`、所属変更 `apply-affiliation-proposal.ts`。確定が共有する部品は `anchor-write.ts`（土台）・
// `vertex-track-follow.ts`・`vertex-remap-snap.ts`・`shared-edge-insert.ts`・`parent-settle.ts`、色だけの書き換えは
// `recolor-at-time.ts`。
//
// Purity (技術方針 R9 / 教訓 5.22): every function returns a NEW project, never
// mutates `root`. No I/O, no clock — the anchor start is the proposal's
// anchorTime (the UI current time, 教訓 5.15 / 5.16). The AnchorId is DERIVED
// deterministically from the feature id + anchor time so the op is repeatable
// (same input → same output): no hidden id minting inside applyProposal.

import { pruneSelectionRenames } from '../selection/selection-renames';
import type { Anchor } from '../anchor';
import { applyPastEdit, resolveAt } from '../anchor-series';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import { applyCarryForward, carriedAttributesOf } from './carry-forward';
import {
  applyVertexCarryForward,
  limitCarriesAcrossHistories,
  movedVertexCarries,
  vertexCarryForwardTargets,
  type MovedVertexCarry,
} from './vertex-carry-forward';
import type { FeatureId, VertexId } from '../ids';
import { FEATURE_KIND, referencedVertexIds, type Feature } from '../feature';
import { colorInfoEqual } from '../attributes';
import { createVertex, createVertexStore, getVertex, type Vertex, type VertexStore } from '../vertex';
import { samePointAcrossSeam } from '../geo/seam';
import { repointThroughRemap } from './vertex-repoint';
import type { EditProposal } from '../consistency/types';
import { scrubReferencesToVanished } from '../affiliation/vanished-references';
import type { WorldCoordinate } from '../coordinate';
import type { FeatureSnapshot } from './edit-flow';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { seriesCarriesOwner, withoutOwnerlessHistory } from './ownerless-history';
import { dropSharedCollinearVertices, findJunctionVertexDelete, planCollinearDelete } from './shared-vertex-delete';
import { JunctionVertexDeleteError } from './junction-delete-refusal';
import {
  directDomainParentsIn,
  markDirectDomainEdits,
  syncDirectDomainLooks,
} from '../promotion/direct-domain-follow';
import {
  anchorFor,
  snapshotOrEmpty,
  findHistoryContaining,
  withHistories,
  computeEditedFeatures,
} from './anchor-write';
import { applyEdgeInsertToHistories } from './shared-edge-insert';
import type { VertexTrack } from './vertex-track-follow';
import {
  everyFeature,
  snapTargetTracks,
  repointAsSnap,
  finishSnap,
  resolveShareLanding,
  applySharePair,
} from './vertex-remap-snap';
import { settleParentsAfterVanish } from './parent-settle';
import { appendSnapMarks, type SnapMark } from '../snap-mark';
import { compare as compareTime } from '../time/normalized';

// --- edit slice (U24 FeatureSnapshot → in-place anchor rewrite / deletion) ---

/**
 * Apply a vertex/feature-move (or programmatic) edit proposal: rewrite the touched
 * feature's anchor snapshot AT the proposal's anchor time so ONLY that feature's
 * geometry changes, while carrying the edit's moved vertex bodies into the merged
 * vertex store (FR-59 一体編集 / FR-55 過去編集). This is the keystone the live U13
 * binding's `applyProposal` port consumes for the U24 edit-session completion
 * trigger (`confirmRelease` → U13), parallel to {@link applyAddProposal} /
 * {@link applySplitProposal}.
 *
 * Like the split write-back it uses {@link applyPastEdit}, so editing at year 200
 * UPDATES an anchor that already starts exactly at 200, or INSERTS a new anchor at
 * 200 inheriting the effective state otherwise — earlier slots are untouched
 * (temporal-correctness: a year-100 anchor still effective at 200 is never
 * overwritten). The feature may live INSIDE a multi-feature snapshot (an aggregate's
 * child leaf), so it is resolved by snapshot containment, not only history.featureId,
 * and rewritten in place while preserving siblings (shares the U44 containment
 * lookup so apply-proposal and the U06 resolution write-back agree).
 *
 * A deletion snapshot ({@link FeatureSnapshot.deletedFeatureId}, no surviving
 * feature) removes the feature from its containing anchor snapshot at the anchor
 * time; if it was the sole feature of its OWN history the history is dropped
 * entirely (片落とし禁止 — the one indivisible proposal includes the deletion).
 *
 * Purity (技術方針 R9 / 教訓 5.22): returns a NEW project, never mutates `root`. The
 * AnchorId is derived deterministically so a redo replays the same identity.
 *
 * **頂点の削除と、辺に頂点を足す確定**は、頂点がまっすぐな所（両隣と一直線）にあっても角と同じに扱い、`anchorTime` の
 * 錨から効かせる（所有者の答え 2026-12-13。前の年の記録には入れない・残す）。境を共有する面情報には、まっすぐな所の削除と
 * 追加のどちらも、全部に同じ年から効かせる（問 22）。
 */
export function applyEditProposal(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
): DomainProject {
  const { snapshot, featureId, anchorTime } = proposal;

  if (isAggregateMove(snapshot)) {
    // 集約地物の移動も付け替えを通す。使える対応だけに絞り、使えない対応の体は
    // 旧番号に戻して従来どおり確定する（{@link effectiveMovedRenames}。単一地物の
    // 移動と同じ守り）。
    const { renames, movedVertices } = effectiveMovedRenames(
      root,
      snapshot,
      snapshot.vertices,
      anchorTime,
      calendar,
    );
    return applyAggregateMove(root, movedVertices, renames, anchorTime, calendar);
  }

  const found = findHistoryContaining(root, featureId, anchorTime, calendar);
  if (found === undefined) {
    // No history carries the feature at this time (stale/repaired data). The
    // orchestrator's checkTime gate normally rejects this; return root unchanged
    // so the op never throws on a degenerate root (教訓 5.18).
    return root;
  }
  const { index, history } = found;

  // B368 / 仮決定28: 画面の削除計画が案内するのと同じ判定を、確定時点の記録にも掛ける。
  // 計画を通らない命令や準備後に記録が替わった形でも、後の年の共有境を壊さない。
  // 面情報ごと消える削除は境を残さないので対象外。
  if (snapshot.vertexDelete !== undefined && snapshot.deletedFeatureId === undefined) {
    const junction = findJunctionVertexDelete(root.histories, featureId, snapshot.vertexDelete.vertexIds, anchorTime, calendar);
    if (junction !== undefined) throw new JunctionVertexDeleteError(junction.vertexId, junction.at);
  }

  // 吸着で共有に変わるなら、掴んだ頂点の行き先は **吸着先の確定済みの座標** である（B100）。
  // 単一の頂点のドラッグでは提案の座標は離した場所のままなので、そのまま配ると
  // 隣は離した場所へ、掴んだ面は吸着先へ行き、1 つの点が 2 つに割れる（教訓 5.103）。
  const landing = resolveShareLanding(root, snapshot, anchorTime, calendar);
  // 動いた頂点の付け替え（頂点不変化）。使える対応だけに絞り、使えない対応の体は
  // 旧番号に戻す（{@link effectiveMovedRenames}）。吸着が成立した主頂点は対応に
  // 入っていない（提案作りが外す）ので、吸着の付け替えが優先する。
  const { renames: movedRenames, movedVertices } = effectiveMovedRenames(
    root,
    snapshot,
    landing?.movedVertices ?? snapshot.vertices,
    anchorTime,
    calendar,
  );

  // 引き継ぎ（A1 / 反証 F1）の材料は **編集前の**系列から採る。T の直前で効いていた
  // 姿が「旧値」で、提案の地物が「新値」である。
  const effectiveBefore = resolveAt(history.series, anchorTime, calendar);
  const featureBefore =
    effectiveBefore.kind === 'present'
      ? (effectiveBefore.entry.anchor.snapshot.features.find((f) => f.id === featureId) ?? null)
      : null;
  // 頂点の引き継ぎ（増分 3 の手直し A1）の材料も **編集前の**写しから採る。旧座標は
  // 「T の直前で効いていた体」であり、共有頂点なら同じ id の体はどの履歴でも同じなので、
  // ここで 1 度引けば全履歴に使える（食い違っていたら、それは既に壊れたデータである）。
  const beforeStore =
    effectiveBefore.kind === 'present' ? effectiveBefore.entry.anchor.snapshot.vertices : null;
  const vertexCarries = limitCarriesAcrossHistories(
    root.histories.map((h) => h.series),
    anchorTime,
    proposalVertexCarries(
      movedVertices,
      beforeBodiesOf(beforeStore, movedVertices, movedRenames),
      movedRenames,
      landing,
    ),
    calendar,
  );

  const updatedSeries = applyPastEdit(
    history.series,
    anchorTime,
    (effective): Anchor => {
      const base = snapshotOrEmpty(effective);
      // Swap (or drop) the touched feature in the effective snapshot; siblings
      // (an aggregate's other children) are preserved as one unit (FR-59).
      const editedFeatures = computeEditedFeatures(base.features, featureId, snapshot.feature);
      // Merge the moved vertex bodies over the inherited store (a moved id replaces
      // its old body; untouched vertices ride along). createVertexStore keeps the
      // LAST body for a duplicate key, so the moved bodies (appended after) win.
      // この編集で地物が引かなくなり、同じ写しのどの地物も引かない頂点の体は落とす（頂点の削除・輪郭の
      // 描き直し・地物の削除）。残すと、隣がその頂点を引き続けて後で動かしたとき、動かす確定は引いている
      // 記録にしか体を配らないので、ここに古い座標の体が残り、読み込みが同じ頂点の座標の食い違いと言い、
      // 画面ではその年の頂点表を 1 つにまとめるときに古い体が勝って、動かした頂点が元の位置に見えていた
      // （B204。横断レビューのお手紙 2026-11-21 の疑い 9）。板の解決・分ける・結合の書き込みと同じ剪定。
      const dropped = citationsDropped(base.features, editedFeatures, featureId);
      const baseVertices = createVertexStore(
        [...base.vertices.byId.values(), ...movedVertices].filter((v) => !dropped.has(v.id)),
      );
      // FR-31 / 受け入れ基準12: a snap that survived to release carries a decided
      // share pair; collapse the dragged vertex onto the target id so the two
      // coincident vertices become ONE shared vertex AS PART OF this indivisible
      // edit (otherwise they stay distinct ids and a later move tears the boundary).
      const shared =
        landing !== undefined
          ? applySharePair(editedFeatures, baseVertices, landing.pair, landing.targetBody)
          : { features: editedFeatures, vertices: baseVertices };
      // 動いた頂点の付け替え（頂点不変化）: この写しで旧番号を引く地物を全部
      // 新しい番号へ付け替え、引く地物が残らなければ旧番号の体を落とす。
      // ほかの履歴の写しは下の applyMovedVerticesToHistories、後の錨は
      // 付け替え方式の引き継ぎ（vertexCarries の repointTo）が同じことをする。
      const renamed = repointMovedInSnapshot(shared.features, shared.vertices, movedRenames);
      return anchorFor(renamed.features, renamed.vertices, featureId, anchorTime);
    },
    calendar,
  );

  // 削除の写しで、自分の歴史に持ち主の載る錨が 1 本も残らなければ、中身の無い錨を残さず歴史ごと落とす
  // （`ownerless-history.ts`。存続期間の編集と同じ判定）。
  if (
    snapshot.deletedFeatureId !== undefined &&
    history.featureId === featureId &&
    !seriesCarriesOwner(updatedSeries, featureId)
  ) {
    const histories = withoutOwnerlessHistory(
      root.histories.map((h, i) => (i === index ? { featureId, series: updatedSeries } : h)),
      featureId,
    );
    // 下位領域を全て失ってどの年からも消えた上位領域を、ほかの年の記録が指して残らないようにする（B191-3a）。
    return pruneSelectionRenames(withHistories(
      root,
      scrubReferencesToVanished(
        root.histories,
        settleParentsAfterVanish(root.histories, histories, featureId, featureBefore?.parentId, anchorTime, calendar),
      ),
    ));
  }

  // **保存した属性を前へ引き継ぐ**（A1 / 反証 F1）。錨は「その時点の全体の写し」なので、
  // T より後ろの錨は直したはずの値の古い写しを持ったままであり、集約地物の下で兄弟を
  // 直した年に錨が立っていると、**そこから旧名が復活する**。引き継ぎは「その属性が
  // 本当に変わる錨」で止まるので、記録された歴史は 1 つも壊さない（carry-forward.ts）。
  // 形の編集（頂点だけを動かす保存）は属性が同じなので、この呼び出しは何もしない。
  const carriedSeries =
    featureBefore === null || snapshot.feature === undefined
      ? updatedSeries
      : applyCarryForward(
          updatedSeries,
          anchorTime,
          featureId,
          carriedAttributesOf(featureBefore),
          carriedAttributesOf(snapshot.feature),
          calendar,
        );

  // **動かした頂点の座標を前へ引き継ぐ**（増分 3 の手直し A1 / 反証 #1 / GPT #1）。属性と
  // 同じ理屈で、T より後ろの錨は動かす前の座標の古い写しを持っている。共有頂点を動かした
  // とき、片方の国が後年に錨を持っていると、そこから **移動前の境界が復活する**。
  // 引き継ぎは「その頂点が本当に動く錨」で止まるので、記録された歴史は 1 つも壊さない。
  const carriedWithVertices = applyVertexCarryForward(
    carriedSeries,
    anchorTime,
    vertexCarries,
    calendar,
  );

  // 直轄領の名前・色を右の欄で変えたなら、変わった記録に「利用者が名前を付けた」「色を直した」印を立てる（上位領域の値に
  // 戻したなら外す）。印の無い直轄領の名前・色は上位領域に付いて行く（B303。`promotion/direct-domain-follow.ts`）。
  const newHistory: FeatureHistory = {
    featureId: history.featureId,
    series: markDirectDomainEdits(history.series, carriedWithVertices, featureId, root.histories, anchorTime, calendar),
  };
  let histories: readonly FeatureHistory[] = root.histories.map((h, i) => (i === index ? newHistory : h));

  // 共有頂点移動の全履歴反映 (FR-59 一体編集 / 教訓5.20, Codex bug-hunt true-positive):
  // a moved VertexId may be SHARED — a neighbour feature living in ITS OWN history can
  // cite the same VertexId at this time (a shared boundary vertex). The write-back above
  // only refreshed the TARGET history's snapshot store; every OTHER effective history that
  // cites a moved id still holds the OLD coordinate. That stale body would (a) make the
  // boundary visibly tear (the neighbour stays at the old spot) and (b) win the load-time
  // consistency concat (last-write-wins over same-id bodies), partially reverting the move.
  // Propagate the moved bodies into EVERY effective history's snapshot that cites them — as
  // part of THIS one indivisible proposal — so same-id coordinates never diverge. The target
  // history (index `index`) already carries the new bodies and is skipped.
  histories = applyMovedVerticesToHistories(
    histories,
    movedVertices,
    index,
    anchorTime,
    calendar,
    movedRenames,
  );
  // …そして **T より後ろ**へも同じ引き継ぎを配る（増分 3 の手直し A1）。上の 1 本は
  // 「T の時点で効いている錨」しか触らないので、隣の国が 1500 年から現れる場合や、
  // 1500 年に自分の錨を持っている場合に、そこで移動前の座標が復活していた。対象は
  // **T より後ろに錨を持つ全履歴**である（T の時点に居なくても、後ろに居れば裂ける）。
  histories = histories.map((h, i) =>
    i === index
      ? h // 対象の履歴は上で引き継ぎ済み。
      : carryVertexForwardIn(h, anchorTime, vertexCarries, calendar),
  );
  // **吸着の付け替えを、同じ頂点を引く隣の面にも掛ける**（B100 / FR-30 / 教訓 5.103）。上の 2 本だけでは
  // 確定年の隣の面の id の付け替えが終わらない。付け替えが掴んだ面の中で終わると、隣は古い id を
  // 引き続け、共有が黙って切れる。T の時点は分割と同じ 1 本で、T より後ろは同じ歩き方で。
  // 吸着先そのものが後の年に動く・別の頂点へ吸着し直されるなら、吸着した頂点も **その年から先は吸着先と
  // 一緒に動く・付け替え先を引く**（所有者の裁定 2026-11-08。G1・B154）。付け替えと辺に足した頂点の共有は
  // 年で区切らずに後ろの錨へ持ち込み、最後に `followVertexTracksAcross` が、動く年から先の体を吸着先の
  // 動いた座標（付け替え先の id）に揃える（またぐ錨はその年で割る）。「先に吸着してから後の年に吸着先を
  // 動かした（付け替えた）」ときに FR-30 の連動・付け替えの確定が作る記録と同じ形。
  // 動きの列は **確定前の** 記録から採る（付け替えた錨は吸着した時の座標を持つので、確定後から採ると汚れる）。
  const tracks =
    landing === undefined ? new Map<VertexId, VertexTrack>() : snapTargetTracks(root, landing, anchorTime, calendar);
  if (landing !== undefined) histories = repointAsSnap(histories, landing, anchorTime, calendar, everyFeature);
  // **辺に足した頂点を、その辺を共有するすべての地物にも入れる**（増分 8A の手直し・反証 重 2）。
  // 上の 2 本は「既に引かれている頂点の体」を配るだけなので、まだ誰も引いていない新しい
  // 頂点は届かない。対象の履歴も含めて全履歴を見る ―― 集約地物の下位領域どうしのように、隣が
  // 同じ錨の写しの中に居ることがあるため。判定は輪ごとで、押した地物の別の輪（隣り合う
  // 穴どうし）にも入る。**T より後ろの錨へも、a と b がまだ続けて並ぶ輪には同じ頂点を
  // 入れる**（再検証 重 2-1。押した地物の後ろの錨にも、隣の後ろの錨にも。錨の切れ目が
  // 隣どうしで違うと、入れないままでは後ろの年に T 字が残る）。
  if (snapshot.edgeInsert !== undefined) {
    histories = applyEdgeInsertToHistories(
      histories,
      snapshot.edgeInsert,
      snapshot.sharePair,
      movedVertices,
      anchorTime,
      calendar,
      { extendAlongMovedEdges: true, marks: root.snapMarks },
    );
  }
  // 境の途中で一直線に並ぶ頂点は、現在と後の年にその頂点を引く隣の面情報からも消す（問 22）。
  if (snapshot.vertexDelete !== undefined) {
    const collinear = planCollinearDelete(
      root.histories,
      featureId,
      snapshot.vertexDelete.vertexIds,
      anchorTime,
      calendar,
    );
    histories = dropSharedCollinearVertices(root.histories, histories, collinear, anchorTime, calendar, (snap, owner) =>
      anchorFor(snap.features, snap.vertices, owner, anchorTime),
    );
  }
  if (snapshot.deletedFeatureId !== undefined) {
    histories = settleParentsAfterVanish(
      root.histories,
      histories,
      featureId,
      featureBefore?.parentId,
      anchorTime,
      calendar,
    );
    // 下位領域を全て失ってどの年からも消えた上位領域を、ほかの年の記録が指して残らないようにする（B191-3a）。
    histories = scrubReferencesToVanished(root.histories, histories);
  }
  // 上位領域の名前・色を変えたなら、その直轄領の名前・色を付いて行かせる（B303。所有者の答え 2026-12-11。利用者が名前を
  // 付けた・色を直した直轄領の記録は守る）。直轄領を保存したなら、その上位領域にも揃え直す（印を外した記録が、上位領域の
  // 後の年の名前・色に付いて行く。直轄領の枝の審査の低い指摘 1）。
  if (
    featureBefore !== null &&
    snapshot.feature !== undefined &&
    (featureBefore.attributes.name !== snapshot.feature.attributes.name ||
      !colorInfoEqual(featureBefore.color, snapshot.feature.color))
  ) {
    histories = syncDirectDomainLooks(
      histories,
      [featureId, ...directDomainParentsIn(history.series, featureId)],
      root.histories,
      calendar,
    );
  }
  const rootWithMarks = withMovedRenameMarks(root, vertexCarries, anchorTime, calendar, histories);
  if (landing === undefined) return withHistories(rootWithMarks, histories);
  // 辺に足したばかりの頂点は、ほかの記録が引いていないので書き置きを残さない。
  return pruneSelectionRenames(finishSnap(rootWithMarks, histories, landing, tracks, anchorTime, calendar, landing.draggedExisted));
}

/**
 * 集約地物を［動かす］で引いた確定か（提案の地物が集約地物で、頂点の体を運んでいる）。集約地物は
 * 自分の頂点を持たない（FR-35）ので、この形はほかの確定からは来ない。
 */
function isAggregateMove(snapshot: FeatureSnapshot): boolean {
  return snapshot.feature?.kind === FEATURE_KIND.Aggregate && snapshot.vertices.length > 0;
}

/** 対応表で新しい番号の体を旧番号の体に戻す（付け替えを使わない確定のため）。 */
function bodiesUnderOldIds(
  vertices: readonly Vertex[],
  renames: ReadonlyMap<VertexId, VertexId> | undefined,
): readonly Vertex[] {
  if (renames === undefined || renames.size === 0) return vertices;
  const oldIdOf = new Map<VertexId, VertexId>();
  for (const [from, to] of renames) oldIdOf.set(to, from);
  return vertices.map((v) => {
    const oldId = oldIdOf.get(v.id);
    return oldId === undefined ? v : createVertex(oldId, v.coordinate);
  });
}

/**
 * 提案の付け替え対応のうち、確定で使えるものだけを残す。使えない対応の体は
 * 旧番号に戻し、従来どおり同じ番号で動かす（新しい番号の体だけが残って
 * 地物が引けない形や、既にある別の頂点の体を上書きする形にしない）。
 *
 * 使えない対応: 辺への追加・頂点の削除・地物の削除と一緒の提案（移動の
 * 提案ではない）、自分自身への対応、新しい番号の体が提案に無い、旧番号の
 * 体も提案にある、対応が連なる・新しい番号が重なる、吸着の組の番号と
 * 重なる、新しい番号の体が編集年に既に別の点である。新しい番号は採番が
 * まだ使われていないことを保証する前提で、編集年より古い・新しい年の
 * 既存の体は、引き継ぎ側の守り（`applyVertexCarryForward`）が見る。
 */
function effectiveMovedRenames(
  root: DomainProject,
  snapshot: FeatureSnapshot,
  movedVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
): { renames: ReadonlyMap<VertexId, VertexId>; movedVertices: readonly Vertex[] } {
  const proposed = snapshot.movedVertexRenames;
  if (proposed === undefined || proposed.size === 0) {
    return { renames: new Map(), movedVertices };
  }
  if (
    snapshot.edgeInsert !== undefined ||
    snapshot.vertexDelete !== undefined ||
    snapshot.deletedFeatureId !== undefined
  ) {
    return { renames: new Map(), movedVertices: bodiesUnderOldIds(movedVertices, proposed) };
  }
  const bodyById = new Map<VertexId, Vertex>(movedVertices.map((v) => [v.id, v]));
  const newIds = new Set<VertexId>(proposed.values());
  const shareIds = new Set<VertexId>(
    snapshot.sharePair === undefined ? [] : [snapshot.sharePair.dragged, snapshot.sharePair.target],
  );
  const renames = new Map<VertexId, VertexId>();
  const usedNewIds = new Set<VertexId>();
  for (const [from, to] of proposed) {
    if (from === to || usedNewIds.has(to)) continue;
    if (proposed.has(to) || newIds.has(from)) continue;
    if (shareIds.has(from) || shareIds.has(to)) continue;
    if (!bodyById.has(to) || bodyById.has(from)) continue;
    renames.set(from, to);
    usedNewIds.add(to);
  }
  // 編集年に新しい番号の体が既に別の点である対応は使わない。
  if (renames.size > 0) {
    const bodyOfNewId = new Map<VertexId, Vertex>();
    for (const to of renames.values()) bodyOfNewId.set(to, bodyById.get(to)!);
    for (const history of root.histories) {
      const resolution = resolveAt(history.series, anchorTime, calendar);
      if (resolution.kind !== 'present') continue;
      const store = resolution.entry.anchor.snapshot.vertices;
      const check = (held: Vertex): void => {
        const body = bodyOfNewId.get(held.id);
        if (body !== undefined && !samePointAcrossSeam(held.coordinate, body.coordinate)) {
          for (const [from, to] of renames) if (to === held.id) renames.delete(from);
        }
      };
      if (store.byId.size < renames.size) {
        for (const held of store.byId.values()) check(held);
      } else {
        for (const to of renames.values()) {
          const held = getVertex(store, to);
          if (held !== undefined) check(held);
        }
      }
      if (renames.size === 0) break;
    }
  }
  if (renames.size === proposed.size) return { renames, movedVertices };
  const dropped = new Map<VertexId, VertexId>();
  for (const [from, to] of proposed) if (!renames.has(from)) dropped.set(from, to);
  return { renames, movedVertices: bodiesUnderOldIds(movedVertices, dropped) };
}

/**
 * 1 つの写しの中で、旧番号を引く地物を全部新しい番号へ付け替え、引く地物が
 * 残らなければ旧番号の体を落とす。新しい番号の体は呼び出し側が頂点表へ
 * 入れてある前提（対象の履歴は提案の体、ほかの履歴は配る体）。
 */
function repointMovedInSnapshot(
  features: readonly Feature[],
  vertices: VertexStore,
  renames: ReadonlyMap<VertexId, VertexId>,
): { features: readonly Feature[]; vertices: VertexStore } {
  if (renames.size === 0) return { features, vertices };
  const repointed = features.map((f) => repointThroughRemap(f, renames));
  const cited = new Set<VertexId>();
  for (const f of repointed) for (const id of referencedVertexIds(f)) cited.add(id);
  // 落とす旧番号が何千件あっても、頂点表の写しは 1 回だけ作る（1 件ごとに
  // 写すと、大きな面を丸ごと動かす確定が頂点数の二乗で遅くなる）。
  let byId: Map<VertexId, Vertex> | undefined;
  for (const from of renames.keys()) {
    if (!cited.has(from) && vertices.byId.has(from)) {
      byId ??= new Map(vertices.byId);
      byId.delete(from);
    }
  }
  return { features: repointed, vertices: byId === undefined ? vertices : { byId } };
}

/** {@link applyMovedVerticesToHistories} の、飛ばす系列が無いときの添字。 */
const NO_HISTORY_INDEX = -1;

/**
 * 集約地物を動かす確定（所有者の裁定 2026-11-01）。`movedVertices` は下位の末端地物の頂点である。
 *
 * **記録の置き場**（技術方針 §6.15）: 記録は、頂点を引いている地物の自分の系列に入る（`T` の時点で引いている
 * 系列だけを書き換える {@link applyMovedVerticesToHistories} の 1 本を、飛ばす系列なしで通す。形を持たない
 * 集約地物の系列は書き換わらない）。
 *
 * 後の年の座標の引き継ぎも面の移動と同じ {@link carryVertexForwardIn}。旧値は下位領域ごとに別の系列に
 * あるので、`T` に居る全部の系列から引く（{@link beforeBodiesAcrossHistories}）。
 *
 * **動いた頂点の付け替え**（頂点不変化）も面の移動と同じ部品を通す: 編集年の錨で
 * 旧番号を引く地物は全部（下位領域どうしの共有相手も、別の系列に居る相手も）
 * {@link applyMovedVerticesToHistories} が新しい番号へ付け替え、後の錨へは
 * 付け替え方式の引き継ぎ（`vertexCarries` の `repointTo`）が当たる。外の面と
 * 共有して動かない頂点は計画の動く頂点に入らないので、対応にも入らず番号を保つ。
 * `renames` は {@link effectiveMovedRenames} で使えるものだけに絞って渡す。
 */
function applyAggregateMove(
  root: DomainProject,
  movedVertices: readonly Vertex[],
  renames: ReadonlyMap<VertexId, VertexId>,
  anchorTime: TimePoint,
  calendar: Calendar,
): DomainProject {
  const carries = limitCarriesAcrossHistories(
    root.histories.map((h) => h.series),
    anchorTime,
    movedVertexCarries(
      movedVertices,
      beforeBodiesAcrossHistories(root.histories, movedVertices, anchorTime, calendar, renames),
      renames,
    ),
    calendar,
  );
  const histories = applyMovedVerticesToHistories(
    root.histories,
    movedVertices,
    NO_HISTORY_INDEX,
    anchorTime,
    calendar,
    renames,
  ).map((h) => carryVertexForwardIn(h, anchorTime, carries, calendar));
  return withHistories(withMovedRenameMarks(root, carries, anchorTime, calendar, histories), histories);
}

/**
 * 動かした頂点を新しい番号へ付け替えた確定の書き置きを残した根を返す（`domain/snap-mark.ts`）。
 * 付け替えごとに、確定の年に旧番号から新しい番号へ（同じ角の呼び名の変更なので `trackedBefore: null`）。
 * 引き継ぎが本当に動く記録で止まる年（`until`）には新しい番号から旧番号へ、再開する年（`resumeAt`）には
 * 旧番号から新しい番号へも残す。その年から先は記録の呼び名がそう戻る・進むので、前の年でこの角へ
 * 吸着・追加・結合した面の後追い（`vertexTracksAfter`）が同じ呼び名と座標を読む。
 * 残さないと、後の年に動かした角へ前の年でつないだ面が取り残され、操作の順で記録が変わる。
 * 付け替えが何千件もある集約地物の移動でも遅くならないよう、まとめて足す口（`appendSnapMarks`）を使う。
 * 付け替えの無い確定では根をそのまま返す。純粋。
 */
function withMovedRenameMarks(
  root: DomainProject,
  carries: readonly MovedVertexCarry[],
  anchorTime: TimePoint,
  calendar: Calendar,
  historiesAfter: readonly FeatureHistory[],
): DomainProject {
  const marks: SnapMark[] = [];
  // 確定の年より新しい書き置きが旧番号を指しているなら、新しい番号へ揃える
  // （先読み審査・止める指摘1）。新しい年を先に動かしてから古い年を動かすと、
  // 書き置きが [1000 旧→新1] [3000 旧→新2] になって鎖が切れ、間の年で新1へ
  // つないだ面が 3000 年の動きに付いて行かない。揃えると [3000 新1→新2] になる。
  // 引き継ぎが止まる年（until）から再開する年（resumeAt）までの区間は呼び名が
  // 旧番号へ戻っているので、その区間の書き置きは揃えない。再開が無ければ
  // 止まる年から先は全部その区間として扱う。
  // 揃えは、旧番号→付け替えの表を先に作って書き置きの列を 1 回だけ回す。付け替え
  // 1 件ごとに列を全部回すと、大きな面を 2 回目以降に動かす確定が付け替え件数×
  // 書き置き件数で遅くなる。旧番号が重なる・付け替え先が別の旧番号と重なる形
  // （新しい番号の採番では起きない）では、1 件ずつ順に当てる従来の回し方に落とす
  // （先の付け替えで生まれた番号へ次の付け替えが当たる順序を保つため）。
  interface Rename {
    readonly to: VertexId;
    readonly until: TimePoint | undefined;
    readonly resumeAt: TimePoint | undefined;
  }
  const renameByOldId = new Map<VertexId, Rename>();
  let sequential = false;
  for (const carry of carries) {
    if (carry.repointTo === undefined) continue;
    const rename = carry.repointTo.id;
    if (renameByOldId.has(carry.id)) sequential = true;
    renameByOldId.set(carry.id, { to: rename, until: carry.until, resumeAt: carry.resumeAt });
    marks.push({ at: anchorTime, from: carry.id, to: rename, trackedBefore: null });
    if (carry.until !== undefined) {
      marks.push({ at: carry.until, from: rename, to: carry.id, trackedBefore: null });
    }
    if (carry.resumeAt !== undefined) {
      marks.push({ at: carry.resumeAt, from: carry.id, to: rename, trackedBefore: null });
    }
  }
  if (marks.length === 0) return root;
  if (!sequential) {
    for (const rename of renameByOldId.values()) {
      if (renameByOldId.has(rename.to)) {
        sequential = true;
        break;
      }
    }
  }
  // 止まる年から再開する年までの区間（呼び名が旧番号へ戻っている区間）では揃えない。
  const inRevertedSpan = (rename: Rename, at: TimePoint): boolean =>
    rename.until !== undefined &&
    compareTime(at, rename.until, calendar) >= 0 &&
    (rename.resumeAt === undefined || compareTime(at, rename.resumeAt, calendar) < 0);
  let existing: readonly SnapMark[] = root.snapMarks ?? [];
  if (existing.length > 0 && sequential) {
    for (const carry of carries) {
      if (carry.repointTo === undefined) continue;
      const rename: Rename = { to: carry.repointTo.id, until: carry.until, resumeAt: carry.resumeAt };
      existing = existing.map((mark) => {
        if (compareTime(mark.at, anchorTime, calendar) <= 0) return mark;
        if (mark.from !== carry.id && mark.to !== carry.id) return mark;
        if (inRevertedSpan(rename, mark.at)) return mark;
        return {
          ...mark,
          from: mark.from === carry.id ? rename.to : mark.from,
          to: mark.to === carry.id ? rename.to : mark.to,
        };
      });
    }
  } else if (existing.length > 0) {
    const alignedId = (id: VertexId, at: TimePoint): VertexId => {
      const rename = renameByOldId.get(id);
      return rename === undefined || inRevertedSpan(rename, at) ? id : rename.to;
    };
    existing = existing.map((mark) => {
      if (compareTime(mark.at, anchorTime, calendar) <= 0) return mark;
      const from = alignedId(mark.from, mark.at);
      const to = alignedId(mark.to, mark.at);
      return from === mark.from && to === mark.to ? mark : { ...mark, from, to };
    });
  }
  return { ...root, snapMarks: foldSameYearRenameChains(appendSnapMarks(existing, marks, calendar), historiesAfter, calendar) };
}

/**
 * 同じ年の呼び名の変更 a→b→c で、b をどの錨の地物も引いていなければ a→c に畳む
 * （先読み審査・止める指摘5）。畳まないと、同じ年に何度も動かすたびに書き置きが
 * 頂点数ぶん増え続け、保存ファイルが膨らむ。b を指すほかの書き置き（止まる年・
 * 再開する年の分を含む）は、その年から先の分を a へ揃える。a と c が同じなら
 * 両方とも落とす。畳める鎖が無くなれば渡された列をそのまま返す。純粋。
 */
function foldSameYearRenameChains(
  marks: readonly SnapMark[],
  historiesAfter: readonly FeatureHistory[],
  calendar: Calendar,
): readonly SnapMark[] {
  // 同じ確定の何千件もが同じ年を参照する。年の文字列を頂点ごと・辿るたびに
  // 作らず、年ごとの索引に番号だけを入れる。年の同一性は従来のJSON表現のまま。
  type YearMarks = { readonly from: Map<VertexId, SnapMark>; readonly to: Map<VertexId, SnapMark> };
  const byYear = new Map<string, YearMarks>();
  const byPoint = new Map<TimePoint, YearMarks>();
  const yearOf = (at: TimePoint): YearMarks => {
    const held = byPoint.get(at);
    if (held !== undefined) return held;
    const key = JSON.stringify(at);
    let group = byYear.get(key);
    if (group === undefined) {
      group = { from: new Map(), to: new Map() };
      byYear.set(key, group);
    }
    byPoint.set(at, group);
    return group;
  };
  for (const mark of marks) {
    if (mark.trackedBefore !== null) continue;
    const group = yearOf(mark.at);
    group.from.set(mark.from, mark);
    group.to.set(mark.to, mark);
  }
  const candidates = new Set<VertexId>();
  for (const mark of marks) {
    if (mark.trackedBefore === null && yearOf(mark.at).from.has(mark.to)) candidates.add(mark.to);
  }
  if (candidates.size === 0) return marks;
  const cited = new Set<VertexId>();
  for (const history of historiesAfter) {
    for (const entry of history.series.entries) {
      for (const feature of entry.anchor.snapshot.features) {
        for (const id of referencedVertexIds(feature)) {
          if (candidates.has(id)) cited.add(id);
        }
      }
    }
  }
  // 畳める中間の番号 → 鎖の始まりの番号と、鎖の年。
  const middles = new Map<VertexId, { readonly origin: VertexId; readonly at: TimePoint }>();
  for (const mark of marks) {
    if (mark.trackedBefore !== null || cited.has(mark.to)) continue;
    const group = yearOf(mark.at);
    if (!group.from.has(mark.to)) continue;
    let origin = mark.from;
    let cursor: SnapMark = mark;
    for (;;) {
      const prev = group.to.get(cursor.from);
      if (prev === undefined || cited.has(cursor.from)) break;
      origin = prev.from;
      cursor = prev;
    }
    middles.set(mark.to, { origin, at: mark.at });
  }
  if (middles.size === 0) return marks;
  const out: SnapMark[] = [];
  for (const mark of marks) {
    if (mark.trackedBefore === null && middles.has(mark.to)) continue;
    const fromMiddle = middles.get(mark.from);
    const toMiddle = middles.get(mark.to);
    const from =
      fromMiddle !== undefined && (mark.at === fromMiddle.at || compareTime(mark.at, fromMiddle.at, calendar) >= 0) ? fromMiddle.origin : mark.from;
    const to = toMiddle !== undefined && (mark.at === toMiddle.at || compareTime(mark.at, toMiddle.at, calendar) >= 0) ? toMiddle.origin : mark.to;
    if (mark.trackedBefore === null && from === to) continue;
    out.push(from === mark.from && to === mark.to ? mark : { ...mark, from, to });
  }
  return out;
}

/**
 * `T` に効いている全部の系列から、動かす前の体を引く（同じ id の体はどの系列でも同じ）。
 * 付け替え方式では新しい番号の体を旧番号で引き、旧番号を鍵にする
 * （{@link beforeBodiesOf}）。
 */
function beforeBodiesAcrossHistories(
  histories: readonly FeatureHistory[],
  movedVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
  renames?: ReadonlyMap<VertexId, VertexId>,
): ReadonlyMap<VertexId, WorldCoordinate> {
  const out = new Map<VertexId, WorldCoordinate>();
  for (const history of histories) {
    const resolution = resolveAt(history.series, anchorTime, calendar);
    if (resolution.kind !== 'present') continue;
    for (const [id, coordinate] of beforeBodiesOf(
      resolution.entry.anchor.snapshot.vertices,
      movedVertices,
      renames,
    )) {
      out.set(id, coordinate);
    }
  }
  return out;
}

/** 1 つの履歴に頂点の引き継ぎを掛ける（変化が無ければ同じ値を返す）。 */
function carryVertexForwardIn(
  history: FeatureHistory,
  anchorTime: TimePoint,
  carries: readonly MovedVertexCarry[],
  calendar: Calendar,
): FeatureHistory {
  const series = applyVertexCarryForward(history.series, anchorTime, carries, calendar);
  return series === history.series ? history : { featureId: history.featureId, series };
}

/**
 * 移動前の体を、いま効いている頂点表から引く（引けない id は入れない）。
 * 付け替え方式では新しい番号の体を旧番号で引き、旧番号を鍵にする。
 */
function beforeBodiesOf(
  store: VertexStore | null,
  movedVertices: readonly Vertex[],
  renames?: ReadonlyMap<VertexId, VertexId>,
): ReadonlyMap<VertexId, WorldCoordinate> {
  const oldIdOf = new Map<VertexId, VertexId>();
  if (renames !== undefined) for (const [from, to] of renames) oldIdOf.set(to, from);
  const out = new Map<VertexId, WorldCoordinate>();
  if (store === null) return out;
  for (const v of movedVertices) {
    const id = oldIdOf.get(v.id) ?? v.id;
    const held = getVertex(store, id);
    if (held !== undefined) out.set(id, held.coordinate);
  }
  return out;
}

/**
 * 吸着では座標だけを後年へ配らない。番号の付け替えと同時に行う（B459）。
 * 座標が変わらない吸着でも引用が変わるので、予告と確定が同じ材料を使う。
 */
function proposalVertexCarries(
  movedVertices: readonly Vertex[],
  beforeBodies: ReadonlyMap<VertexId, WorldCoordinate>,
  renames: ReadonlyMap<VertexId, VertexId>,
  landing: ReturnType<typeof resolveShareLanding>,
): readonly MovedVertexCarry[] {
  const carries = movedVertexCarries(movedVertices, beforeBodies, renames);
  if (landing === undefined) return carries;
  const id = landing.pair.dragged;
  const before = beforeBodies.get(id);
  if (before === undefined) return carries;
  return [
    ...carries.filter((c) => c.id !== id),
    { id, before, after: landing.targetBody.coordinate, snapTo: landing.targetBody },
  ];
}

/**
 * その編集が **いま見ている年より後ろの記録を何本書き換えるか**（増分 3 の手直し A1）。
 * 状態行の「直前の結果」に「0 年の頂点の移動を 1500 年以降の記録にも反映しました」と
 * 添えるための材料で、**判定は {@link applyEditProposal} と同じ 1 本**（`vertexCarryForwardTargets`）
 * を通す ―― 画面が言うことと実際に書き換わる範囲が食い違いようがない（教訓 5.29）。
 *
 * 渡す `root` は **編集前**のプロジェクトである（旧座標がまだ入っている状態）。
 */
export function reportVertexCarryForward(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
): VertexCarryForwardReport {
  const { snapshot, featureId, anchorTime } = proposal;
  const found = findHistoryContaining(root, featureId, anchorTime, calendar);
  if (found === undefined) return NO_VERTEX_CARRY_FORWARD;
  const effectiveBefore = resolveAt(found.history.series, anchorTime, calendar);
  // 判定は確定と同じ 1 本: 使える付け替え対応だけを材料にする（集約地物の
  // 移動も同じ。旧値は下位領域ごとに別の系列にあるので全部の系列から引く）。
  const aggregate = isAggregateMove(snapshot);
  const landing = aggregate ? undefined : resolveShareLanding(root, snapshot, anchorTime, calendar);
  const { renames, movedVertices } = effectiveMovedRenames(
    root,
    snapshot,
    landing?.movedVertices ?? snapshot.vertices,
    anchorTime,
    calendar,
  );
  const carries = limitCarriesAcrossHistories(
    root.histories.map((h) => h.series),
    anchorTime,
    proposalVertexCarries(
      movedVertices,
      aggregate
        ? beforeBodiesAcrossHistories(root.histories, movedVertices, anchorTime, calendar, renames)
        : beforeBodiesOf(
            effectiveBefore.kind === 'present' ? effectiveBefore.entry.anchor.snapshot.vertices : null,
            movedVertices,
            renames,
          ),
      renames,
      landing,
    ),
    calendar,
  );
  if (carries.length === 0) return NO_VERTEX_CARRY_FORWARD;
  let anchorCount = 0;
  let firstYear: number | null = null;
  for (const history of root.histories) {
    for (const entry of vertexCarryForwardTargets(
      history.series.entries,
      anchorTime,
      carries,
      calendar,
    )) {
      anchorCount += 1;
      if (firstYear === null || entry.start.year < firstYear) firstYear = entry.start.year;
    }
  }
  return { anchorCount, firstYear };
}

/** {@link reportVertexCarryForward} の結果。 */
export interface VertexCarryForwardReport {
  /** 書き換わる錨の数（全履歴の合計）。0 なら「この年より後ろには触らない」。 */
  readonly anchorCount: number;
  /** 書き換わる錨のうち、いちばん早い開始年。無ければ null。 */
  readonly firstYear: number | null;
}

const NO_VERTEX_CARRY_FORWARD: VertexCarryForwardReport = { anchorCount: 0, firstYear: null };

/**
 * 共有頂点移動の継続 (FR-59 / 教訓5.20): refresh the moved vertex bodies into EVERY history
 * (other than the already-updated target at `skipIndex`) whose anchor snapshot effective at
 * `anchorTime` CITES at least one moved VertexId. A neighbour feature that shares a moved
 * boundary vertex lives in its own history with its own copy of that vertex body; without
 * this the neighbour keeps the stale coordinate, the boundary tears, and the load-time
 * consistency concat can let the stale body override the moved one (last-write-wins).
 *
 * For each such history a past-edit at `anchorTime` overlays the moved bodies onto the
 * effective snapshot's vertex store (id → new coordinate) while leaving its features and
 * every untouched vertex unchanged. 配るのはその写しが引いているか既に持っている頂点だけで、頂点を
 * 1 つ共有しているだけの隣へ、引いていない体を置いていかない（置くと、あとでその頂点を動かしても
 * 古い体が残り、読み込みが同じ頂点の座標の食い違いと言う。`pruneVertexStore` の注記）。
 * Histories that cite no moved id are returned untouched
 * (referential identity preserved), so a plain non-shared move costs nothing. Pure.
 *
 * **これは「T の時点」だけの話である**（増分 3 の手直し A1）。T より後ろの錨が持つ古い座標は
 * `applyVertexCarryForward` が別に配る ―― こちらは「T の時点で効いている履歴」しか見ないので、
 * 隣の国が後年から現れる場合を構造的に取りこぼす。2 本に分けてあるのは効かせる時点が違う
 * ためで、判定の重複ではない。
 */
function applyMovedVerticesToHistories(
  histories: readonly FeatureHistory[],
  movedVertices: readonly Vertex[],
  skipIndex: number,
  anchorTime: TimePoint,
  calendar: Calendar,
  renames: ReadonlyMap<VertexId, VertexId> = new Map(),
): FeatureHistory[] {
  if (movedVertices.length === 0) return [...histories];
  // 付け替え方式では地物は旧番号を引いているので、引いているかの判定は
  // 旧番号でも見る。新しい番号の体は、旧番号を引く写しにだけ配る。
  const oldIdOf = new Map<VertexId, VertexId>();
  for (const [from, to] of renames) oldIdOf.set(to, from);
  const movedIds = new Set<VertexId>(movedVertices.map((v) => v.id));
  for (const from of renames.keys()) movedIds.add(from);
  return histories.map((history, i) => {
    if (i === skipIndex) return history;
    const resolution = resolveAt(history.series, anchorTime, calendar);
    if (resolution.kind !== 'present') return history;
    const base = resolution.entry.anchor.snapshot;
    // A5 perf (same equivalence as applyVertexRemapToHistories.citesRemapped): the
    // decision is refs(f) ∩ movedIds ≠ ∅. Walk each feature's own vertex ids ONCE and
    // test each against the movedIds Set in O(1), instead of spreading [...movedIds] per
    // feature and scanning the feature's vertices per id (O(V)). A single-vertex
    // drag is unaffected (movedIds=1); a multi-vertex drag no longer pays O(moved × V) per
    // feature × every history. Behaviour-identical.
    const cited = new Set<VertexId>();
    let citesMoved = false;
    for (const f of base.features) {
      for (const id of referencedVertexIds(f)) {
        cited.add(id);
        if (movedIds.has(id)) citesMoved = true;
      }
    }
    if (!citesMoved) return history;
    const applicable = movedVertices.filter((v) => {
      const oldId = oldIdOf.get(v.id);
      // 新しい番号の体は、旧番号を引く写しにだけ配る（持っているだけの写しへ
      // 配ると、引いていない体が残る）。従来方式の体は今までどおり。
      if (oldId !== undefined) return cited.has(oldId);
      return cited.has(v.id) || getVertex(base.vertices, v.id) !== undefined;
    });

    const updatedSeries = applyPastEdit(
      history.series,
      anchorTime,
      (effective): Anchor => {
        const effBase = snapshotOrEmpty(effective);
        // Overlay the moved bodies last so they win the merge for shared ids; every
        // other vertex body rides along unchanged.
        const store = createVertexStore([...effBase.vertices.byId.values(), ...applicable]);
        const renamed = repointMovedInSnapshot(effBase.features, store, renames);
        return anchorFor(renamed.features, renamed.vertices, history.featureId, anchorTime);
      },
      calendar,
    );
    return { featureId: history.featureId, series: updatedSeries };
  });
}

/**
 * 編集の前の写しで `featureId` が引いていて、編集の後の写しのどの地物も引かない頂点の id（{@link applyEditProposal}
 * が頂点表から体を落とす頂点）。前からどの地物も引いていない体は数えない（この編集が作ったものではない）。
 */
function citationsDropped(
  before: readonly Feature[],
  after: readonly Feature[],
  featureId: FeatureId,
): ReadonlySet<VertexId> {
  const edited = before.find((f) => f.id === featureId);
  if (edited === undefined) return new Set();
  const dropped = new Set(referencedVertexIds(edited));
  if (dropped.size === 0) return dropped;
  for (const f of after) for (const id of referencedVertexIds(f)) dropped.delete(id);
  return dropped;
}

