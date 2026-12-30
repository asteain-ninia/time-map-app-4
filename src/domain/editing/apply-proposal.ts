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
// 地物の削除、集約地物を動かす）の確定 `applyEditProposal` と、より新しい年の記録を何件書き換えるかの数え
// `reportVertexCarryForward`（頂点・地物の移動）・`reportVertexDeleteCarry`（頂点の削除）。ほかの確定は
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
import { finishProcessSteps } from '../finish-steps';
import type { Calendar } from '../time/calendar';
import { compare as compareTime, normalize } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { applyCarryForward, carriedAttributesOf } from './carry-forward';
import {
  applyVertexCarryForward,
  limitCarriesAcrossHistories,
  movedVertexCarries,
  vertexCarryForwardTargets,
  type MovedVertexCarry,
} from './vertex-carry-forward';
import { asVertexId, type FeatureId, type RingId, type VertexId } from '../ids';
import { FEATURE_KIND, referencedVertexIds, toShapelessAggregate, withLeafShape, type Feature, type LeafFeature } from '../feature';
import { shapeOwnerAt, soleDirectDomainAt } from '../hierarchy/sole-direct-domain';
import { colorInfoEqual } from '../attributes';
import { createVertex, createVertexStore, getVertex, type Vertex, type VertexStore } from '../vertex';
import { samePointAcrossSeam } from '../geo/seam';
import { repointThroughRemap } from './vertex-repoint';
import { createEditProposal, type EditProposal } from '../consistency/types';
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
  withHistories,
  computeEditedFeatures,
  citationsDropped,
} from './anchor-write';
import { findHistoryIn } from './containing-history';
import { lazyMint } from '../promotion/materialize-over-time';
import { applyEdgeInsertToHistories } from './shared-edge-insert';
import { followCitedVerticesAt, type VertexTrack } from './vertex-track-follow';
import { withNeighbourVerticesOnSnappedEdges } from './apply-add-proposal';
import {
  everyFeature,
  snapTargetTracks,
  repointAsSnap,
  finishSnap,
  resolveShareLanding,
  applySharePair,
} from './vertex-remap-snap';
import { aggregateMoveStayAt, cornerStayAt, dissolvedStayAt, editDissolvedAt, keptFrom, type CornerStay } from '../affiliation/dissolved-direct-domain';
import { buildForest, descendantIds } from '../hierarchy/forest';
import { settleParentsAfterVanish } from './parent-settle';
import { withVertexRenameMarks, type VertexRename } from './rename-marks';
import { carryVertexDeleteIntoLaterAnchors, deletedVertexCarries } from './vertex-delete-carry';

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
 *
 * **形が残る頂点の削除は、同じ地物のより新しい年の歴史の錨にも効かせる**（B654。所有者の決定 2026-12-25。頂点の移動・
 * 辺への頂点の追加と同じ）。止める所は頂点の移動と同じで、その頂点を別の位置に持つ記録から先には反映しない
 * （`vertex-delete-carry.ts`）。見ている年に穴・飛び地がなくなる削除は、写しのままの輪だけをより新しい年からもなくす（B670）。
 * 形が無くなる削除（その年から地物が存在しなくなる）は、見ている年の錨だけを書き換える。
 *
 * **穴・飛び地の追加で、足した輪が既存の頂点を引くとき**（配置のときに吸着した頂点。`FeatureSnapshot.reusedVertices`。B671）は、
 * 地物の追加で吸着したときと同じに扱う（`apply-add-proposal.ts`）: 吸着先の体は対象の地物の記録にだけ入れ、吸着先を引く
 * ほかの地物の記録は書き換えない。吸着した 2 つの頂点の間の辺に乗る隣の頂点は、足した輪へ同じ頂点のまま入れる。吸着先が
 * より新しい年に動く・別の頂点へ付け替えられるなら、足した輪もその年から一緒に動く（{@link followCitedVerticesAt}）。
 */
export function applyEditProposal(
  root: DomainProject,
  input: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
): DomainProject {
  const { proposal, stay } = recordedEdit(root, input, calendar);
  if (stay?.stopsByVertex !== undefined) {
    return applyByMovePeriod(root, proposal, stay, calendar, (state, part) => writeEditProposal(state, part, calendar));
  }
  return editDissolvedAt(root, proposal.featureId, proposal.anchorTime, calendar, (r) => {
    const written = writeEditProposal(r, proposal, calendar);
    if (written === r || (proposal.snapshot.reusedVertices ?? []).length === 0) return written;
    return followCitedVerticesAt(r, written, proposal.featureId, proposal.anchorTime, calendar);
  }, stay);
}

/** 輪の追加・削除、一周の輪郭への変換、土地の側の反転か。 */
function replacesRings(before: LeafFeature, after: LeafFeature, { landFlipped }: FeatureSnapshot): boolean {
  const [was, now] = [before.shape.rings, after.shape.rings];
  return landFlipped === true || was.length !== now.length ||
    now.some((ring, i) => ring.id !== was[i]!.id || ring.circlingSide !== was[i]!.circlingSide);
}

/**
 * 直轄領だけの国では形の記録と属性の記録が別の系列にある。輪の追加・削除や、形を無くす編集は、国と直轄領のどちらかの次の
 * 歴史の錨の手前で止める。直轄領の記録がその年をまたいでいても、画面では次の歴史の錨の形なので変えない。
 */
function recordedEdit(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
): { proposal: EditProposal<FeatureSnapshot>; stay: CornerStay | undefined } {
  const { featureId, anchorTime, snapshot } = proposal;
  const { feature } = snapshot;
  if (feature === undefined || feature.kind === FEATURE_KIND.Leaf) {
    const single = soleDirectDomainAt(root.histories, featureId, anchorTime, calendar);
    if (single !== undefined) {
      const { domain, stopsAt } = single;
      if (feature !== undefined && snapshot.vertices.length === 0 && feature.shape === domain.shape) {
        return {
          proposal: createEditProposal(featureId, anchorTime, { ...snapshot, feature: toShapelessAggregate(feature) }),
          stay: undefined,
        };
      }
      const shapeEdit = feature === undefined
        ? { ...snapshot, deletedFeatureId: domain.id }
        : { ...snapshot, feature: withLeafShape(domain, feature.shape) };
      const recorded = createEditProposal(domain.id, anchorTime, shapeEdit);
      // 角の移動・追加・削除は、ほかの地物と同じく、より新しい年の歴史の錨にも引き継ぐ。
      const carries = snapshot.vertexDelete !== undefined || (feature !== undefined && !replacesRings(domain, feature, snapshot));
      return { proposal: recorded, stay: carries ? recordedStayOf(root, recorded, calendar) : { stopsAt } };
    }
  }
  return { proposal, stay: recordedStayOf(root, proposal, calendar) };
}

/**
 * 形の編集で、直した中身が止まる年。直した地物が解散の年の直轄領なら {@link dissolvedStayAt}、ほかの地物なら、
 * 動かした・削除した角と、頂点を追加した辺の両端で {@link cornerStayAt} を呼び出す。集約地物の移動では、動いた角を
 * 参照する下位の末端地物で判定する。確定処理、重なりの解決による削除、より新しい年への反映通知がこの関数を使う。
 * `root` は確定前の状態。
 */
export function editStayOf(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
): CornerStay | undefined {
  return recordedEdit(root, proposal, calendar).stay;
}

function recordedStayOf(
  root: DomainProject,
  { featureId, anchorTime, snapshot }: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
): CornerStay | undefined {
  const stay = dissolvedStayAt(root.histories, featureId, anchorTime, calendar);
  const now = findHistoryIn(root.histories, featureId)?.history.series;
  const at = now === undefined ? undefined : resolveAt(now, anchorTime, calendar);
  if (stay !== undefined || at?.kind !== 'present') return stay;
  const before = at.entry.anchor.snapshot.features.find((f) => f.id === featureId);
  if (before === undefined || snapshot.feature === undefined) return undefined;
  const kept = new Set(referencedVertexIds(snapshot.feature));
  const placed = new Map(snapshot.vertices.map((v) => [v.id, v.coordinate] as const));
  const { sharePair, edgeInsert, movedVertexRenames } = snapshot;
  /** `f` の角のうち、この編集が動かすもの。画面の移動は、動いた先を新しい番号で運ぶ（`movedVertexRenames`）。 */
  const movedOf = (f: Feature, vertices: VertexStore): readonly VertexId[] => referencedVertexIds(f).filter((v) => {
    const from = getVertex(vertices, v)?.coordinate;
    const to = placed.get(v);
    return movedVertexRenames?.has(v) === true || v === sharePair?.dragged ||
      (from !== undefined && to !== undefined && !samePointAcrossSeam(from, to));
  });
  if (before.kind !== FEATURE_KIND.Aggregate) {
    const corners = [
      ...movedOf(before, at.entry.anchor.snapshot.vertices),
      ...referencedVertexIds(before).filter((v) => !kept.has(v)),
      ...(edgeInsert === undefined ? [] : [edgeInsert.startVertexId, edgeInsert.endVertexId]),
    ];
    return cornerStayAt(root, new Map([[featureId, corners]]), anchorTime, calendar);
  }
  if (!isAggregateMove(snapshot)) return undefined;
  const present = root.histories.flatMap(({ series }) => {
    const r = resolveAt(series, anchorTime, calendar);
    return r.kind === 'present' ? r.entry.anchor.snapshot.features.map((f) => [f, r.entry.anchor.snapshot.vertices] as const) : [];
  });
  const under = new Set(descendantIds(buildForest(present.map(([f]) => f)), featureId));
  const moved = present.filter(([f]) => under.has(f.id)).map(([f, vertices]) => [f.id, movedOf(f, vertices)] as const)
    .filter(([, corners]) => corners.length > 0);
  return aggregateMoveStayAt(root, new Map(moved), anchorTime, calendar);
}

/**
 * 止まる年が違う集約地物の移動を、同じ年で止まる頂点ごとに書く。各組の変更だけをその年に戻すので、
 * 1 本の歴史の錨に両方の角があっても、続く角の移動と番号の付け替えは残る。境をそろえる処理も同じ組で行う。
 */
export function applyByMovePeriod(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  stay: CornerStay | undefined,
  calendar: Calendar,
  apply: (state: DomainProject, part: EditProposal<FeatureSnapshot>, until: TimePoint | null) => DomainProject,
): DomainProject {
  // eslint-disable-next-line require-yield -- 区切らない `apply` を、区切る形に合わせる。
  return finishProcessSteps(applyByMovePeriodSteps(root, proposal, stay, calendar, function* (...args) {
    return apply(...args);
  }));
}

/** {@link applyByMovePeriod} を、`apply` の区切りごとに区切って進める版。 */
export function* applyByMovePeriodSteps(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  stay: CornerStay | undefined,
  calendar: Calendar,
  apply: (state: DomainProject, part: EditProposal<FeatureSnapshot>, until: TimePoint | null) => Generator<void, DomainProject, void>,
): Generator<void, DomainProject, void> {
  const stops = stay?.stopsByVertex;
  if (stops === undefined) return yield* apply(root, proposal, stay?.stopsAt ?? null);
  const { snapshot } = proposal;
  const oldIds = new Map<VertexId, VertexId>();
  for (const [from, to] of snapshot.movedVertexRenames ?? []) oldIds.set(to, from);
  const groups = new Map<number | null, { stop: TimePoint | null; vertices: Vertex[] }>();
  for (const v of snapshot.vertices) {
    const stop = stops.get(oldIds.get(v.id) ?? v.id) ?? null;
    const key = stop === null ? null : normalize(stop, calendar);
    const group = groups.get(key) ?? { stop, vertices: [] as Vertex[] };
    group.vertices.push(v);
    groups.set(key, group);
  }
  let state = root;
  for (const { stop, vertices } of groups.values()) {
    const movedVertexRenames = new Map<VertexId, VertexId>();
    for (const v of vertices) {
      const old = oldIds.get(v.id);
      if (old !== undefined) movedVertexRenames.set(old, v.id);
    }
    const part = createEditProposal(proposal.featureId, proposal.anchorTime, { ...snapshot, vertices, movedVertexRenames });
    const edited = yield* apply(state, part, stop);
    state = stop === null || edited === state ? edited : keptFrom(state, edited, stop, calendar);
  }
  return state;
}

/**
 * 足した輪が既存の頂点を引く提案（`FeatureSnapshot.reusedVertices`）の、確定する地物と、対象の地物の記録にだけ入れる体。
 *
 * 足した輪は、編集の前の地物に無い輪。吸着した 2 つの頂点の間の辺に乗る面情報の頂点を、足した輪にだけ入れる
 * （地物の追加と同じ 1 本。{@link withNeighbourVerticesOnSnappedEdges}）。入れた頂点も既存の頂点なので、体は吸着先と同じに扱う。
 * `histories` は編集の前の全部の記録。隣の面情報の輪に加えて、同じ面情報のもとからの輪（穴の辺の両端へ吸着した飛び地から
 * 見た穴など）の、辺の途中の頂点も入れる。
 * 当てはまらない提案では、提案の地物をそのまま、体は無しで返す。
 */
function reusedRingVertices(
  snapshot: FeatureSnapshot,
  featureBefore: Feature | null,
  histories: readonly FeatureHistory[],
  anchorTime: TimePoint,
  calendar: Calendar,
): { readonly feature: Feature | undefined; readonly bodies: readonly Vertex[] } {
  const { feature, reusedVertices } = snapshot;
  if (reusedVertices === undefined || reusedVertices.length === 0 || feature?.kind !== FEATURE_KIND.Leaf) {
    return { feature, bodies: [] };
  }
  const ringsBefore = new Set<RingId>(
    featureBefore?.kind === FEATURE_KIND.Leaf ? featureBefore.shape.rings.map((ring) => ring.id) : [],
  );
  const added = feature.shape.rings.filter((ring) => !ringsBefore.has(ring.id));
  const addedVertexIds = new Set<VertexId>(added.flatMap((ring) => ring.vertexIds));
  const minted = new Set<VertexId>(snapshot.vertices.map((v) => v.id));
  const drawn = withNeighbourVerticesOnSnappedEdges(
    feature,
    [...snapshot.vertices, ...reusedVertices].filter((v) => addedVertexIds.has(v.id)),
    histories,
    anchorTime,
    calendar,
    new Set(added.map((ring) => ring.id)),
  );
  return { feature: drawn.feature, bodies: [...reusedVertices, ...drawn.vertices].filter((v) => !minted.has(v.id)) };
}

function writeEditProposal(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
): DomainProject {
  const { snapshot, featureId, anchorTime } = proposal;

  if (isAggregateMove(snapshot)) {
    // 集約地物の移動も付け替えを通す。使える対応だけに絞り、使えない対応の体は旧番号に戻して
    // 従来どおり確定する（{@link effectiveMovedRenames}。単一地物の移動と同じ安全策）。
    const { renames, movedVertices } = effectiveMovedRenames(
      root,
      snapshot,
      snapshot.vertices,
      anchorTime,
      calendar,
    );
    return applyAggregateMove(root, movedVertices, renames, anchorTime, calendar);
  }

  const found = findHistoryIn(root.histories, featureId);
  if (found === undefined) {
    // No history carries the feature at this time (stale/repaired data). The
    // orchestrator's checkTime gate normally rejects this; return root unchanged
    // so the op never throws on a degenerate root (教訓 5.18).
    return root;
  }
  const { index, history } = found;

  // B368 / 仮決定28: 画面の削除計画が表示するのと同じ判定を、確定時点の記録にも適用する。計画を
  // 通らない命令や準備後に記録が変わった場合でも、より新しい年の共有境界を壊さない。面情報ごと
  // 消える削除は境界を残さないため対象外。
  if (snapshot.vertexDelete !== undefined && snapshot.deletedFeatureId === undefined) {
    const junction = findJunctionVertexDelete(root.histories, featureId, snapshot.vertexDelete.vertexIds, anchorTime, calendar);
    if (junction !== undefined) throw new JunctionVertexDeleteError(junction.vertexId, junction.at);
  }

  // 吸着で共有頂点に変わる場合、掴んだ頂点の移動先は **吸着先の確定済みの座標** である（B100）。
  // 単一頂点のドラッグでは提案の座標が離した位置のままなので、そのまま反映すると隣接する面は離した
  // 位置へ、掴んだ面は吸着先へ移動し、1 つの頂点が 2 つに分かれる（教訓 5.103）。
  const landing = resolveShareLanding(root, snapshot, anchorTime, calendar);
  // 動いた頂点の付け替え（頂点不変化）。使える対応だけに絞り、使えない対応の体は旧番号に戻す
  // （{@link effectiveMovedRenames}）。吸着が成立した主頂点は対応に入っていない（提案の作成時に
  // 除外される）ため、吸着の付け替えが優先される。
  const { renames: movedRenames, movedVertices } = effectiveMovedRenames(
    root,
    snapshot,
    landing?.movedVertices ?? snapshot.vertices,
    anchorTime,
    calendar,
  );

  // 引き継ぎ（A1 / 反証 F1）の元データは **編集前の** 系列から取得する。T の直前で有効だった状態が
  // 「旧値」で、提案の地物が「新値」である。
  const effectiveBefore = resolveAt(history.series, anchorTime, calendar);
  const featureBefore =
    effectiveBefore.kind === 'present'
      ? (effectiveBefore.entry.anchor.snapshot.features.find((f) => f.id === featureId) ?? null)
      : null;
  // 頂点の引き継ぎ（増分 3 の手直し A1）の材料も **編集前の**スナップショットから取得する。旧座標は
  // 「T の直前で効いていた体」であり、共有頂点なら同じ id の頂点データはどの履歴でも同じなので、
  // ここで 1 度取得すれば全履歴に使える（食い違っていたら、それはすでに壊れたデータである）。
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

  // 足した輪が参照する既存の頂点（穴・飛び地の追加で吸着した頂点）。体は、この地物の記録にだけ
  // 入れる。
  const reused = reusedRingVertices(snapshot, featureBefore, root.histories, anchorTime, calendar);

  const updatedSeries = applyPastEdit(
    history.series,
    anchorTime,
    (effective): Anchor => {
      const base = snapshotOrEmpty(effective);
      // Swap (or drop) the touched feature in the effective snapshot; siblings
      // (an aggregate's other children) are preserved as one unit (FR-59).
      const editedFeatures = computeEditedFeatures(base.features, featureId, reused.feature);
      // Merge the moved vertex bodies over the inherited store (a moved id replaces its old body;
      // untouched vertices ride along). createVertexStore keeps the LAST body for a duplicate key, so
      // the moved bodies (appended after) win. この編集で地物が参照しなくなり、同じ
      // スナップショットのどの地物も参照しない頂点データは削除する（頂点の削除・輪郭の描き直し・地物の
      // 削除）。残すと、隣がその頂点を参照し続けて後で動かしたとき、移動を確定する処理は参照している
      // 記録にしか頂点データを配らないため、ここに古い座標の頂点データが残る。その結果、読み込み時に同じ
      // 頂点の座標の食い違いとして検出され、画面ではその年の頂点表を 1 つにまとめるときに古い頂点
      // データが優先されて、動かした頂点が元の位置に見えていた（B204。横断レビューのお手紙 2026-11-21 の
      // 疑い 9）。板の解決・分割・結合の書き込みと同じ不要データの削除処理。
      const dropped = citationsDropped(base.features, editedFeatures, featureId);
      const baseVertices = createVertexStore(
        [...base.vertices.byId.values(), ...reused.bodies, ...movedVertices].filter((v) => !dropped.has(v.id)),
      );
      // FR-31 / 受け入れ基準12: a snap that survived to release carries a decided
      // share pair; collapse the dragged vertex onto the target id so the two
      // coincident vertices become ONE shared vertex AS PART OF this indivisible
      // edit (otherwise they stay distinct ids and a later move tears the boundary).
      const shared =
        landing !== undefined
          ? applySharePair(editedFeatures, baseVertices, landing.pair, landing.targetBody)
          : { features: editedFeatures, vertices: baseVertices };
      // 動いた頂点の付け替え（頂点不変化）: この写しで旧番号を参照する地物をすべて新しい番号へ付け
      // 替え、参照する地物が残らなければ旧番号の体を削除する。ほかの履歴の写しは下の
      // applyMovedVerticesToHistories、後続の歴史の錨は付け替え方式の引き継ぎ（vertexCarries の
      // repointTo）が同じ処理を行う。
      const renamed = repointMovedInSnapshot(shared.features, shared.vertices, movedRenames);
      return anchorFor(renamed.features, renamed.vertices, featureId, anchorTime);
    },
    calendar,
  );

  // 削除の写しで、自分の歴史に持ち主の載る歴史の錨が 1 本も残らなければ、内容の無い歴史の錨を残さず
  // 歴史ごと削除する（`ownerless-history.ts`。存続期間の編集と同じ判定）。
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
        settleParentsAfterVanish(root.histories, histories, featureBefore?.parentId, calendar),
        calendar,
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

  // 直轄領の名前・色を右の欄で変更した場合、変更された記録に「利用者が名前を付けた」「色を直した」印を付ける
  // （上位領域の値に戻した場合は外す）。印の無い直轄領の名前・色は上位領域に追従する（B303。
  // `promotion/direct-domain-follow.ts`）。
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
    const mint = lazyMint(root, new Set(snapshot.vertices.map((v) => String(v.id))));
    histories = applyEdgeInsertToHistories(
      histories,
      snapshot.edgeInsert,
      snapshot.sharePair,
      movedVertices,
      anchorTime,
      calendar,
      {
        extendAlongMovedEdges: true,
        marks: root.snapMarks,
        nextVertexId: () => asVertexId(mint('v')),
      },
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
    // **削除した頂点を、この地物のより新しい年の歴史の錨からも外す**（B654）。T より新しい年の錨は削除したはずの頂点の
    // 写しを持っているので、そのままでは次の錨の年から頂点が戻る。止まる所は頂点ごとで、その頂点を別の位置に持つ記録・
    // 外すと新しい T 字ができる記録から先には反映しない。隣の記録は変えない（`vertex-delete-carry.ts`）。境の途中の
    // 一直線上の共有頂点を隣から外した後の記録に当てる（隣にまだ頂点が残っていると、外した辺に T 字ができると読む）。
    // 形が無くなる削除（その年から地物が存在しなくなる）は、見ている年の錨だけを書き換える。
    if (snapshot.deletedFeatureId === undefined && featureBefore !== null && beforeStore !== null) {
      const { parentId } = featureBefore;
      histories = carryVertexDeleteIntoLaterAnchors(
        histories,
        featureId,
        anchorTime,
        deletedVertexCarries(featureBefore, snapshot.vertexDelete.vertexIds, beforeStore),
        calendar,
        // 直轄領だけの国の形は、国が 1 枚の面へ戻る年からは国の錨にある。
        parentId !== undefined && shapeOwnerAt(root.histories, parentId, anchorTime, calendar) === featureId ? parentId : undefined,
      );
    }
  }
  if (snapshot.deletedFeatureId !== undefined) {
    histories = settleParentsAfterVanish(root.histories, histories, featureBefore?.parentId, calendar);
    // 下位領域を全て失ってどの年からも消えた上位領域を、ほかの年の記録が指して残らないようにする（B191-3a）。
    histories = scrubReferencesToVanished(root.histories, histories, calendar);
  }
  // 上位領域の名前・色を変更した場合、その直轄領の名前・色を追従させる（B303。所有者の答え 2026-12-11。利用者が名前を
  // 付けた・色を直した直轄領の記録は保護する）。直轄領を保存した場合は、その上位領域にも揃え直す（印を外した記録が、
  // 上位領域のより新しい年の名前・色に追従する。直轄領の枝の審査の低い指摘 1）。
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
 * 集約地物を［動かす］で操作した確定か（提案の地物が集約地物で、頂点の体を含んでいる）。集約地物は
 * 自分の頂点を持たない（FR-35）ので、この形はほかの確定からは発生しない。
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
 * 1 つのスナップショットの中で、旧番号を参照する地物をすべて新しい番号へ付け替え、参照する地物が
 * 残らなければ旧番号の頂点データを削除する。新しい番号の頂点データは呼び出し側が頂点表へ入れてある
 * 前提（対象の履歴は提案の頂点データ、ほかの履歴は配布する頂点データ）。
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
  // 削除する旧番号が何千件あっても、頂点表のコピーは 1 回だけ作成する（1 件ごとにコピーすると、
  // 大きな面情報を丸ごと動かす確定処理が頂点数の二乗に比例して遅くなる）。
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
 * 動かした頂点を新しい番号へ付け替えた確定のマークを残したルートを返す（`rename-marks.ts` の
 * {@link withVertexRenameMarks}）。付け替えのない確定ではルートをそのまま返す。純粋関数。
 */
function withMovedRenameMarks(
  root: DomainProject,
  carries: readonly MovedVertexCarry[],
  anchorTime: TimePoint,
  calendar: Calendar,
  historiesAfter: readonly FeatureHistory[],
): DomainProject {
  const renames: VertexRename[] = [];
  for (const { id, repointTo, until, resumeAt } of carries) {
    if (repointTo !== undefined) renames.push({ from: id, to: repointTo.id, until, resumeAt });
  }
  return withVertexRenameMarks(root, renames, anchorTime, calendar, historiesAfter);
}

/**
 * `T` に有効なすべての系列から、動かす前の頂点の実体を取得する（同じ id の実体はどの系列でも
 * 同じ）。付け替え方式では、新しい番号の実体を旧番号で引き、旧番号をキーにする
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
 * 移動前の座標データを、現在有効な頂点表から取得する（取得できない id は含めない）。付け替え
 * 方式では新しい番号の座標データを旧番号で引き、旧番号をキーにする。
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
 * 吸着では座標だけをより新しい年へ反映しない。番号の付け替えと同時に行う（B459）。座標が変わらない
 * 吸着でも参照が変わるため、予告と確定が同じ入力を使う。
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
 * 渡す `root` は **編集前**のプロジェクトである（旧座標がまだ入っている状態）。解散の年の直轄領を動かすなら、直した中身が
 * 止まる年から先の記録は書き換わらないので数えない（`affiliation/dissolved-direct-domain.ts`）。
 * 重なりの解決後は、この移動が残っている錨を `stillChanged` で選ぶ。
 */
export function reportVertexCarryForward(
  root: DomainProject,
  input: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
  stillChanged: (featureId: FeatureId, start: TimePoint) => boolean = () => true,
): VertexCarryForwardReport {
  const { proposal, stay } = recordedEdit(root, input, calendar);
  const { snapshot, featureId, anchorTime } = proposal;
  const found = findHistoryIn(root.histories, featureId);
  if (found === undefined) return NO_VERTEX_CARRY_FORWARD;
  const effectiveBefore = resolveAt(found.history.series, anchorTime, calendar);
  // 判定は確定と同じ関数を使う。有効な付け替え対応だけを入力にする（集約地物の移動も同じ。旧値は
  // 下位領域ごとに別の系列にあるため、全系列から取得する）。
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
  let firstStart: TimePoint | null = null;
  for (const history of root.histories) {
    for (const entry of vertexCarryForwardTargets(
      history.series.entries,
      anchorTime,
      carries,
      calendar,
      (id, start) => {
        const until = stay?.stopsByVertex?.get(id) ?? stay?.stopsAt;
        return until == null || compareTime(start, until, calendar) < 0;
      },
    )) {
      // 重なりの解決後は、移動が残った記録だけを数える（B689、頂点の削除のB580と同じ）。
      if (!stillChanged(history.featureId, entry.start)) continue;
      anchorCount += 1;
      if (firstStart === null || compareTime(entry.start, firstStart, calendar) < 0) firstStart = entry.start;
    }
  }
  return { anchorCount, firstStart };
}

/**
 * 形が残る頂点の削除が、**いま見ている年より新しい年の記録を何件書き換えるか**（B654）。状態行の「1100年の頂点の削除を、
 * 1300年以降の記録 1 件にも反映しました」の材料。数えるのは、確定（{@link applyEditProposal}）そのものを編集の前の
 * `root` に当てた結果で、写しが変わった、T より新しい年の歴史の錨である（全部の地物の合計）。選んだ地物の記録
 * （`vertex-delete-carry.ts`）に加えて、境の途中の一直線上の共有頂点を外した隣の記録（`shared-vertex-delete.ts`）も入る。
 * 確定と同じ 1 本を通すので、画面が言う数と実際に書き換わる範囲は食い違わない（教訓 5.29）。
 *
 * 形が無くなる削除（その年から地物が存在しなくなる）と、頂点の削除でない提案は 0 件。渡す `root` は編集の前のもの。
 * 重なりの解決を通った確定では、解決した結果でも変わっている記録だけを `stillChanged` で選ぶ（B580）。
 */
export function reportVertexDeleteCarry(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
  stillChanged: (featureId: FeatureId, start: TimePoint) => boolean = () => true,
): VertexCarryForwardReport {
  const { snapshot } = proposal;
  if (snapshot.vertexDelete === undefined || snapshot.deletedFeatureId !== undefined) return NO_VERTEX_CARRY_FORWARD;
  return reportNewerRecordsWritten(root, proposal, calendar, stillChanged);
}

/**
 * 辺への頂点の追加が、**いま見ている年より新しい年の記録を何件書き換えるか**（B741）。状態行の「1100年の頂点の
 * 追加を、1300年以降の記録 1 件にも反映しました」の表示に使う。辺の両端が連続して並ぶ、より新しい年の記録には同じ
 * 頂点が入る（`shared-edge-insert.ts`）。追加した頂点の番号は編集前の記録に無いため、{@link reportVertexCarryForward}
 * では数えられない。数え方は {@link reportVertexDeleteCarry} と同じ。
 */
export function reportVertexAddCarry(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
  stillChanged: (featureId: FeatureId, start: TimePoint) => boolean = () => true,
): VertexCarryForwardReport {
  if (proposal.snapshot.edgeInsert === undefined) return NO_VERTEX_CARRY_FORWARD;
  return reportNewerRecordsWritten(root, proposal, calendar, stillChanged);
}

/** 確定（{@link applyEditProposal}）を編集の前の `root` に当てて、写しが変わる、`anchorTime` より新しい年の歴史の錨を数える。 */
function reportNewerRecordsWritten(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
  stillChanged: (featureId: FeatureId, start: TimePoint) => boolean,
): VertexCarryForwardReport {
  const { anchorTime } = proposal;
  const after = applyEditProposal(root, proposal, calendar);
  const priorById = new Map(root.histories.map((h) => [h.featureId, h]));
  let anchorCount = 0;
  let firstStart: TimePoint | null = null;
  for (const history of after.histories) {
    const prior = priorById.get(history.featureId);
    if (prior === history) continue;
    const priorSnapshots = new Set(prior?.series.entries.map((e) => e.anchor.snapshot));
    for (const entry of history.series.entries) {
      if (compareTime(entry.start, anchorTime, calendar) <= 0) continue;
      if (priorSnapshots.has(entry.anchor.snapshot) || !stillChanged(history.featureId, entry.start)) continue;
      anchorCount += 1;
      if (firstStart === null || compareTime(entry.start, firstStart, calendar) < 0) firstStart = entry.start;
    }
  }
  return { anchorCount, firstStart };
}

/** {@link reportVertexCarryForward}・{@link reportVertexDeleteCarry}・{@link reportVertexAddCarry} の結果。 */
export interface VertexCarryForwardReport {
  /** 書き換わる錨の数（全履歴の合計）。0 なら「この年より後ろには触らない」。 */
  readonly anchorCount: number;
  /** 書き換わる錨の始まりのうち、いちばん古い時点。無ければ null。 */
  readonly firstStart: TimePoint | null;
}

const NO_VERTEX_CARRY_FORWARD: VertexCarryForwardReport = { anchorCount: 0, firstStart: null };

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
  // 付け替え方式では地物は旧番号を参照しているので、参照しているかの判定は旧番号でも確認する。
  // 新しい番号の体は、旧番号を参照する写しにだけ反映する。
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
      // 新しい番号の実体は、旧番号を参照している写しにだけ含める（保持しているだけの写しへ
      // 含めると、参照されていない実体が残る）。従来方式の実体はこれまでどおり。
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
