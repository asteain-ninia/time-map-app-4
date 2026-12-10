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
// Two slices:
//   - applyAddProposal: a NEW feature → a NEW {@link FeatureHistory} anchored at
//     proposal.anchorTime, appended immutably to root.histories (U23 AddSnapshot).
//   - applySplitProposal: the inheritor feature's history gets its shape updated
//     at anchorTime (past-edit), AND a NEW history is created for the
//     non-inherited feature (U26 SplitSnapshot, 2 地物 同時確定 — FR-94).
//
// Purity (技術方針 R9 / 教訓 5.22): every function returns a NEW project, never
// mutates `root`. No I/O, no clock — the anchor start is the proposal's
// anchorTime (the UI current time, 教訓 5.15 / 5.16). The AnchorId is DERIVED
// deterministically from the feature id + anchor time so the op is repeatable
// (same input → same output): no hidden id minting inside applyProposal.

import {
  createAnchor,
  createAnchorSnapshot,
  type Anchor,
  type AnchorSnapshot,
} from '../anchor';
import {
  RING_KIND,
  createShape,
  withHoleRingVertexIds,
  withTerritoryRingVertexIds,
  type Ring,
} from '../ring';
import {
  createAnchorEntry,
  applyPastEdit,
  resolveAt,
  withEntrySnapshot,
  type AnchorEntry,
  type AnchorSeries,
} from '../anchor-series';
import { compare as compareTime } from '../time/normalized';
import { getCalendar, type Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import { applyCarryForward, carriedAttributesOf } from './carry-forward';
import {
  applyVertexCarryForward,
  limitCarriesAcrossHistories,
  movedVertexCarries,
  vertexCarryForwardTargets,
  type MovedVertexCarry,
} from './vertex-carry-forward';
import { idToString, type FeatureId, type VertexId } from '../ids';
import {
  FEATURE_KIND,
  featureDisplayName,
  isDirectDomainLeaf,
  pruneVertexStore,
  referencedVertexIds,
  withColor,
  withLeafShape,
  withLineVertexIds,
  withPointVertexId,
  type Feature,
  type LeafFeature,
  type LineFeature,
  type PointFeature,
} from '../feature';
import type { ColorInfo } from '../attributes';
import {
  createVertex,
  createVertexStore,
  getVertex,
  type Vertex,
  type VertexStore,
} from '../vertex';
import { createEditProposal, type EditProposal } from '../consistency/types';
import type { AddSnapshot } from '../add/proposal';
import { MSG_MERGE_COMMAND_LABEL } from '../merge/messages';
import { MergeParentCycleError } from '../merge/parent-cycle-refusal';
import type { MergeSnapshot } from '../merge/proposal';
import { planMergeLater, type MergeTargetFate } from '../merge/later-anchors';
import type { AffiliationProposal } from '../affiliation/proposal';
import { materializeOwnSeries, residentFeatureIds } from '../affiliation/materialize';
import { liftGuestsOf } from '../affiliation/own-series';
import {
  childrenToResyncAfterCut,
  parentsToResyncAfterCut,
  parentsWithin,
  planEmptiedParents,
  planMergeEmptiedParents,
  planVanishEmptiedParents,
  recordWindowAt,
  type EmptiedParentPlan,
} from '../affiliation/emptied-parents';
import {
  cutDirectDomainWithin,
  cutSeries,
  endEmptiedTails,
  featurePresence,
  intersectIntervals,
  mergeIntervals,
  repointParentWithin,
  syncAggregateChildIds as syncAggregateChildIdsInHistories,
  type TimeInterval,
} from '../affiliation/interval-edit';
import { AffiliationDirectDomainError } from '../affiliation/direct-domain-refusal';
import { scrubReferencesToVanished } from '../affiliation/vanished-references';
import { MSG_AFFILIATION_COMMAND_LABEL } from '../affiliation/messages';
import {
  CARRY_DESTINATION,
  applyParentCarry,
  firstTimeUnder,
  planParentCarry,
  type CarryDestination,
} from '../affiliation/parent-carry';
import type { SplitSharedEdgeCut, SplitSnapshot } from '../knife/proposal';
import { liesMidEdge } from '../knife/split-geometry';
import type { DrillSnapshot } from '../drill/proposal';
import type { VertexRemap } from '../shared-vertex';
import type { WorldCoordinate } from '../coordinate';
import { wrapLonDeg } from '../geo/longitude';
import { samePointAcrossSeam } from '../geo/seam';
import { quantizedEqual } from '../geometry/index';
import type { FeatureSnapshot } from './edit-flow';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { appendSnapMark, sameSnapMark, type SnapMark } from '../snap-mark';
import { vertexCoordKey } from '../vertex-weld';
import {
  collectRawIds,
  directDomainToReuse,
  tryMaterializeDirectDomainOverTime,
} from '../promotion/materialize-over-time';

// --- deterministic anchor id (repeatable purity) ----------------------------

import { deriveAnchorId } from '../anchor-id';
import { findHistoryContainingIn, findHistoryIn, snapshotAtTimeContains } from './containing-history';
import { seriesCarriesOwner, withoutOwnerlessHistory } from './ownerless-history';

export { deriveAnchorId };

// --- snapshot → anchor helpers ----------------------------------------------

function anchorFor(
  features: readonly Feature[],
  vertices: VertexStore,
  featureId: FeatureId,
  anchorTime: TimePoint,
): Anchor {
  return createAnchor(
    deriveAnchorId(featureId, anchorTime),
    createAnchorSnapshot(features, vertices),
  );
}

/** `anchor` を `anchorTime` から `end` まで（null は終わり無し）効かせる 1 本の錨の系列。 */
function singleAnchorSeries(anchor: Anchor, anchorTime: TimePoint, end: TimePoint | null = null): AnchorSeries {
  return { entries: [createAnchorEntry(anchor, anchorTime, end)] };
}

/**
 * **地物 `featureId` が `at` から途切れずに居続ける区間の終わり**（null は終わり無し。`at` に居なければ null）。
 * 自分の歴史に書かれた記録も、上位領域の歴史の錨の中に書かれた記録も数える（{@link featurePresence}）。
 *
 * 分割・穴あけで新しくできる地物の終わりに使う（B77。所有者の答え 2026-12-10「元と一緒に終わる」）。`at` に
 * 効いている錨の書かれた終わりだけを見ると、次の 2 つの形で元の地物より先まで残る。
 * - 元の地物が `at` より後に錨を持つ（形を変えた年など）。「この年に終わったことにする」は終わりを最後の錨に
 *   しか書かないので、`at` の錨の書かれた終わりは null のまま。
 * - 元の地物が上位領域の歴史の錨の中に書かれていて、上位領域の次の錨に載らないことで終わる。
 * 一度終わって後の年にまた現れる地物は、`at` を含む区間の終わりで止め、後の年の記録には付いて行かない。純粋。
 */
function presenceEndAt(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): TimePoint | null {
  for (const interval of featurePresence(histories, featureId, calendar)) {
    if (compareTime(interval.start, at, calendar) > 0) break;
    if (interval.end === null || compareTime(at, interval.end, calendar) < 0) return interval.end;
  }
  return null;
}

/**
 * `ids` のうち **最も遅い** {@link presenceEndAt}（どれか 1 つでも終わりが無ければ null）。合体（結合）の結果地物の
 * 終わりに使う（B77。所有者の答え 2026-12-10「対象のうち最も遅い終わりを写す」）。純粋。
 */
function latestPresenceEndAt(
  histories: readonly FeatureHistory[],
  ids: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
): TimePoint | null {
  let latest: TimePoint | null = null;
  for (const id of ids) {
    const end = presenceEndAt(histories, id, at, calendar);
    if (end === null) return null;
    if (latest === null || compareTime(end, latest, calendar) > 0) latest = end;
  }
  return latest;
}

/**
 * Locate the history whose snapshot effective at `anchorTime` CONTAINS `featureId`,
 * even when that is not the history's own `featureId`. A single anchor snapshot can
 * carry multiple features (an aggregate's children live inside the aggregate's
 * history snapshot — see persistence fixtures `[...children, agg]`), so keying only
 * on `history.featureId` misses a child leaf that is a valid split / adjust target.
 * Resolving by containment lets the op rewrite that child IN PLACE within its owning
 * snapshot, preserving siblings (Codex U44 true-positive: otherwise a duplicate
 * same-id history is appended).
 *
 * TIME-CORRECTNESS (Codex U44 true-positive, duplicate-owner histories): the lookup
 * MUST return the history that actually carries the feature AT `anchorTime`, not merely
 * the first history keyed by the id. If a project (corrupt / hand-edited / legacy file)
 * holds two histories for the same featureId over DISJOINT periods, an edit at the later
 * period must land in the later history — never blindly in the first (earlier) one. So:
 *   1. Prefer an own-keyed history that is EFFECTIVE-CONTAINING at the time (common case:
 *      a single owner history that spans the edit time → returned immediately).
 *   2. Otherwise scan ALL histories for one whose effective snapshot contains the feature
 *      at the time (catches the child-inside-aggregate case AND the right duplicate owner).
 *   3. Only if none is effective-containing fall back to the first own-keyed history (so
 *      an edit at a time the feature is absent everywhere still has a defined target — the
 *      orchestrator's checkTime gate normally rejects this, and applyPastEdit then inserts
 *      a fresh anchor in that owner's series rather than throwing).
 * Returns the first match within each tier (ids are unique across one effective slice, so
 * tier 1/2 yield at most one). Pure.
 */
export function findHistoryContaining(
  root: DomainProject,
  featureId: FeatureId,
  anchorTime: TimePoint,
  calendar: Calendar,
): { readonly index: number; readonly history: FeatureHistory } | undefined {
  return findHistoryContainingIn(root.histories, featureId, anchorTime, calendar);
}

/** `featureId` の、`at` に効いている記録（居なければ undefined）。 */
function featureRecordAt(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): Feature | undefined {
  const found = findHistoryContainingIn(histories, featureId, at, calendar);
  if (found === undefined) return undefined;
  const effective = resolveAt(found.history.series, at, calendar);
  if (effective.kind !== 'present') return undefined;
  return effective.entry.anchor.snapshot.features.find((f) => f.id === featureId);
}

/** `featureId` の、`at` に効いている記録の種類（居なければ undefined）。 */
function featureKindAt(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): Feature['kind'] | undefined {
  return featureRecordAt(histories, featureId, at, calendar)?.kind;
}

/** `at` の年に下位領域（`parentId` がそれを指す地物）を持つ `ids` の地物（系列の順で最初に見つかったもの）。無ければ undefined。 */
function targetWithChildAt(
  histories: readonly FeatureHistory[],
  ids: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
): FeatureId | undefined {
  const idSet = new Set<FeatureId>(ids);
  for (const h of histories) {
    const effective = resolveAt(h.series, at, calendar);
    if (effective.kind !== 'present') continue;
    const child = effective.entry.anchor.snapshot.features.find(
      (f) => f.parentId !== undefined && idSet.has(f.parentId),
    );
    if (child?.parentId !== undefined) return child.parentId;
  }
  return undefined;
}

function withHistories(
  root: DomainProject,
  histories: readonly FeatureHistory[],
): DomainProject {
  // Spread to preserve ALL of root's fields — including the optional
  // DomainProject.uiSettings (FR-109/110). Rebuilding as an explicit
  // { histories, settings, baseMap } literal silently DROPS uiSettings, so any
  // committed edit/add/split on a loaded project that carries persisted UI
  // settings would lose them on the next save. Mirrors repair.ts's deliberate
  // spread; only `histories` is replaced.
  return { ...root, histories };
}

// --- add slice (U23 AddSnapshot → new FeatureHistory) -----------------------

/**
 * Apply an add proposal to the project: build the new feature's FIRST anchor as
 * one complete-state snapshot (feature + its vertices) keyed at the proposal's
 * anchorTime, wrap it in a fresh single-entry {@link AnchorSeries}, and append a
 * new {@link FeatureHistory} immutably (spec §追加編集案 / FR-59 一体性).
 *
 * `sharedCandidateIds` is preserved by carrying the snapshot's vertices intact;
 * the actual shared-vertex wiring is a U11 concern the host layers on, but this
 * op never discards the snapshot data (教訓 5.20 依存データ保存).
 *
 * Idempotent on identity: re-applying the SAME proposal to a project that
 * already has a history for that feature REPLACES that history (it does not
 * duplicate it), so a re-detection / re-application pass through the same port is
 * stable (U13 passes adjusted proposals back through applyProposal). Pure.
 *
 * **吸着先が後の年に動くなら、新しい地物もその年から一緒に動く**（B154。所有者の裁定 2026-11-08。「頂点」で
 * 引いて吸着した G1 と同じ決まり）。吸着した頂点は吸着先の id をそのまま持つので、1 本の錨のままだと、
 * 吸着先が動く年から先で同じ id の体が食い違う（開き直すと修復を聞かれ、画面ではその年の吸着先が元の
 * 位置に戻って見える）。{@link followReusedVertices} を見よ。`calendar` を省くとプロジェクトの暦を使う。
 *
 * **吸着した 2 つの角の間の辺に乗る隣の頂点も引く**（B324 の C-3）。隣の面の辺 p–v–q の両端へ吸着して描くと、
 * 足した面の辺 p–q は v を通るので、v を同じ id のまま輪へ入れる（{@link withNeighbourVerticesOnSnappedEdges}）。
 * 入れた v も既存の id なので、後の年の動きには吸着した角と同じ後追いが付く。
 */
export function applyAddProposal(
  root: DomainProject,
  proposal: EditProposal<AddSnapshot>,
  calendar?: Calendar,
): DomainProject {
  const { snapshot, featureId, anchorTime } = proposal;
  const cal = calendar ?? getCalendar(root.settings.calendarId);
  const existing = findHistoryIn(root.histories, featureId);
  const others = existing === undefined ? root.histories : root.histories.filter((_, i) => i !== existing.index);
  const drawn = withNeighbourVerticesOnSnappedEdges(snapshot.feature, snapshot.vertices, others, anchorTime, cal);
  const anchor = anchorFor([drawn.feature], createVertexStore(drawn.vertices), featureId, anchorTime);
  const series = followReusedVertices(
    singleAnchorSeries(anchor, anchorTime),
    featureId,
    citedBodiesOf(anchor),
    others,
    root.snapMarks ?? [],
    anchorTime,
    cal,
  );
  const history: FeatureHistory = { featureId, series };

  if (existing === undefined) {
    return withHistories(root, [...root.histories, history]);
  }
  // Replace in place (stable re-application; never duplicate the feature).
  const histories = root.histories.map((h, i) => (i === existing.index ? history : h));
  return withHistories(root, histories);
}

/**
 * 新しい地物の錨（`[T, 終わりなし)` の 1 本）が **既存の頂点の id をそのまま持つ** とき、その頂点が T より後ろの
 * どれかの履歴の錨で本当に動くなら、新しい地物の錨もその年で割り、先の片はその頂点を動いた先の座標で持つ
 * （吸着先と一緒に動く。所有者の裁定 2026-11-08。判定と割り方は「頂点」の吸着と同じ {@link vertexTracksAfter}・
 * {@link followVertexTracksIn}）。ほかの履歴は触らない。
 *
 * 割らないと、動く年から先で同じ id の体が食い違う（開き直すと修復を聞かれ、画面ではその年の相手の頂点が
 * 元の位置に戻って見える。B154）。使うのは、追加の道具で吸着した頂点と、分けるの新しい片が使い回した元の頂点
 * （B136）。以前（2026-11-08 の裁定の前）は動く年から先を自分の頂点の id で吸着した時の座標のまま持っていた。
 *
 * `candidates` は新しい地物が引く頂点のうち、既存の id かもしれないもの（id → T の座標）。ほかの履歴に無い id は
 * 動く年が出ないので、そのまま残る。動く年が頂点ごとに違う・何度も動くときは、早い年から順に割る。純粋。
 */
function followReusedVertices(
  series: AnchorSeries,
  featureId: FeatureId,
  candidates: ReadonlyMap<VertexId, WorldCoordinate>,
  others: readonly FeatureHistory[],
  marks: readonly SnapMark[],
  anchorTime: TimePoint,
  calendar: Calendar,
): AnchorSeries {
  if (candidates.size === 0) return series;
  const tracks = vertexTracksAfter(others, marks, candidates, anchorTime, calendar);
  return followVertexTracksIn(series, featureId, tracks, anchorTime, calendar);
}

/**
 * 足す面情報の輪の辺 a–b ごとに、**a・b の両方を引く隣の面情報の輪で、a から b へ一直線に続く道の途中の頂点**を、
 * 同じ id・同じ体のまま辺の途中へ入れる（B324 の C-3。分割の切り口を隣の辺へ入れる {@link insertSeamsIntoFeature}
 * の逆向き）。入れないと、その頂点が足した面の辺の途中に乗り（T 字の継ぎ目）、後の年に隣がその頂点を動かすと
 * 足した面は付いて来ない（所有者の裁定 2026-11-08「吸着先が後で動けば一緒に動く」に反する）。
 *
 * - 「吸着した」は、足した面の頂点がほかの記録の頂点の id をそのまま持つこと（`add/proposal.ts` の
 *   `buildGeometry`）。提案の `sharedCandidateIds` は使わない（誰も読まず、空のまま来る道もある）。
 * - 隣の輪で a から b へ行く道は 2 本ある。入れるのは、途中の頂点が **全部** 辺 a–b の上に乗る道だけ。乗るかは
 *   隣の錨に保存された a・b・途中の頂点の体で、継ぎ目の検査と同じ {@link liesMidEdge} で見る（計算で作った点は
 *   使わない。§5.44・§5.45）。途中で別の向きへ折れる道（隣が辺 a–b から離れる）は入れない。
 * - 隣は、`others` の記録のうち T に効いている錨の面情報（直轄領を含む）。線情報は面情報と頂点を共有しない（FR-30）
 *   ので見ない。体は隣の錨の頂点表からそのまま写す（同じ id の体は同じ年に食い違わない）。
 * - 既に引いている頂点は入れない（同じ提案を当て直しても同じ輪になる）。輪が既に持つ座標（溶接と同じ格子の鍵
 *   `vertexCoordKey`）の頂点も入れず、隣どうしで同じ座標の別の頂点がぶつかれば、見つけた順の先の 1 つだけを
 *   入れる（長さ 0 の辺を作らない）。並びは辺の始まりからの近さ
 *   （{@link spliceSeamsAfter}）。
 *
 * 面情報でなければ、また入れる頂点が無ければ、受け取ったものをそのまま返す。純粋。
 */
function withNeighbourVerticesOnSnappedEdges(
  feature: Feature,
  vertices: readonly Vertex[],
  others: readonly FeatureHistory[],
  at: TimePoint,
  calendar: Calendar,
): { readonly feature: Feature; readonly vertices: readonly Vertex[] } {
  const unchanged = { feature, vertices };
  if (feature.kind !== FEATURE_KIND.Leaf) return unchanged;
  const cited = new Set(referencedVertexIds(feature));
  // T に効いている隣の面情報の輪のうち、足した面の頂点の id を 2 つ以上引くもの（辺の両端を引けるもの）。
  // 輪の中の位置は 1 度だけ引く（頂点の多い隣でも、辺ごとに輪を歩かない）。
  const neighbours: {
    readonly ids: readonly VertexId[];
    readonly position: ReadonlyMap<VertexId, number>;
    readonly store: VertexStore;
  }[] = [];
  for (const history of others) {
    const r = resolveAt(history.series, at, calendar);
    if (r.kind !== 'present') continue;
    const snap = r.entry.anchor.snapshot;
    if ([...cited].filter((id) => snap.vertices.byId.has(id)).length < 2) continue;
    for (const f of snap.features) {
      if (f.kind !== FEATURE_KIND.Leaf) continue;
      for (const ring of f.shape.rings) {
        if (ring.vertexIds.filter((id) => cited.has(id)).length < 2) continue;
        const position = new Map(ring.vertexIds.map((id, i) => [id, i] as const));
        neighbours.push({ ids: ring.vertexIds, position, store: snap.vertices });
      }
    }
  }
  if (neighbours.length === 0) return unchanged;

  const own = createVertexStore(vertices);
  const inserted = new Map<VertexId, Vertex>();
  // 輪が既に持つ座標（溶接と同じ格子の鍵）。同じ座標の頂点を 2 つ入れると長さ 0 の辺ができ、確定の関門が断る
  // （両側の隣が同じ座標に別の id の頂点を持つ形。B281・B291 などで実際にできる。審査の指摘）。
  const takenKeys = new Set(vertices.map((v) => vertexCoordKey(v.coordinate)));
  /** 辺 a–b の途中に入れる隣の頂点（まだ引いていない座標のもの。同じ座標がぶつかれば見つけた順の先）。 */
  const midVertices = (a: VertexId, b: VertexId): SeamInsertion[] => {
    const found = new Map<VertexId, Vertex>();
    for (const { ids, position, store } of neighbours) {
      const ia = position.get(a);
      const ib = position.get(b);
      const va = getVertex(store, a);
      const vb = getVertex(store, b);
      if (ia === undefined || ib === undefined || va === undefined || vb === undefined) continue;
      const n = ids.length;
      for (const step of [1, n - 1]) {
        const path: Vertex[] = [];
        let straight = true;
        for (let i = (ia + step) % n; i !== ib; i = (i + step) % n) {
          const body = getVertex(store, ids[i]!);
          if (body === undefined || !liesMidEdge(body.coordinate, va.coordinate, vb.coordinate)) {
            straight = false;
            break;
          }
          path.push(body);
        }
        if (!straight) continue;
        for (const body of path) {
          if (cited.has(body.id) || inserted.has(body.id) || found.has(body.id)) continue;
          const key = vertexCoordKey(body.coordinate);
          if (takenKeys.has(key)) continue;
          takenKeys.add(key);
          found.set(body.id, body);
        }
      }
    }
    return [...found.values()].map((vertex) => ({ vertex, coordinate: vertex.coordinate }));
  };

  let changed = false;
  const rings: Ring[] = feature.shape.rings.map((ring) => {
    const src = ring.vertexIds;
    const next: VertexId[] = [];
    src.forEach((a, i) => {
      const b = src[(i + 1) % src.length]!;
      const mids = a === b ? [] : midVertices(a, b);
      if (mids.length === 0) {
        next.push(a);
        return;
      }
      for (const m of mids) inserted.set(m.vertex.id, m.vertex);
      // 並べ方は分割の切り口と同じ 1 本（辺の始まりからの近さ）。[a, b] の間へ差して b を外す。
      next.push(...spliceSeamsAfter([a, b], 0, mids, own).slice(0, -1));
    });
    if (next.length === src.length) return ring;
    changed = true;
    return ring.kind === RING_KIND.Territory
      ? withTerritoryRingVertexIds(ring, next)
      : withHoleRingVertexIds(ring, next);
  });
  if (!changed) return unchanged;
  return {
    feature: withLeafShape(feature, createShape(rings)) as Feature,
    vertices: [...vertices, ...inserted.values()],
  };
}

/** 新しい地物の錨の頂点表から、{@link followReusedVertices} の `candidates`（id → 座標）を作る。 */
function citedBodiesOf(anchor: Anchor): ReadonlyMap<VertexId, WorldCoordinate> {
  return new Map([...anchor.snapshot.vertices.byId.values()].map((v) => [v.id, v.coordinate]));
}

/**
 * **T に書き換えた地物が引く頂点を、ほかの記録の後の年の動きに追わせる**（所有者の裁定 2026-11-08 午後。
 * 重なりの板で削った面を相手の頂点へ揃えるとき）。板の解決は削った面の輪を相手の頂点の id で組み直して T の
 * 錨に書く（溶接）。相手の頂点が T より後ろの年に動く・別の頂点へ吸着し直されるなら、削った面もその年から
 * 一緒に動く ―― 利用者が自分で吸着したのと同じ扱い（{@link followReusedVertices} と同じ 1 本。§5.44）。
 * 以前は、後の年に動く相手の頂点は溶接せず、別の id で同じ場所に置いていたので、後の年に隙間か重なりが
 * できた。
 *
 * `after` の、`featureId` を T に含む履歴の系列に掛ける。追う頂点は、その年の錨でその地物が **この書き換えで
 * 新しく引くようになった** 頂点（`before` の T でその地物が引いていなかった id。溶接で入った相手の頂点）。
 * 元から引いていた頂点は、それを動かす・付け替える確定がその時にこの地物の記録にも配っているので、追わない。
 * 動きの列は **書き換える前の** `before` の全部の記録から採る（{@link vertexTracksAfter} の約束。書き換える前の
 * その地物自身の記録も入れる）。T に居なければ何もしない。一緒に動いた結果の重なり・自己交差は、呼ぶ側の確定の
 * 検査（重なりの板のやり直し・形の関門）が見る。純粋。
 */
export function followCitedVerticesAt(
  before: DomainProject,
  after: DomainProject,
  featureId: FeatureId,
  anchorTime: TimePoint,
  calendar: Calendar,
): DomainProject {
  const found = findHistoryContaining(after, featureId, anchorTime, calendar);
  if (found === undefined) return after;
  const { index, history } = found;
  const feature = featureAt(history, featureId, anchorTime, calendar);
  if (feature === undefined) return after;
  const prior = findHistoryContaining(before, featureId, anchorTime, calendar);
  const priorFeature = prior === undefined ? undefined : featureAt(prior.history, featureId, anchorTime, calendar);
  const citedBefore = new Set(priorFeature === undefined ? [] : referencedVertexIds(priorFeature.feature));
  const candidates = new Map<VertexId, WorldCoordinate>();
  for (const id of referencedVertexIds(feature.feature)) {
    if (citedBefore.has(id)) continue;
    const held = getVertex(feature.vertices, id);
    if (held !== undefined) candidates.set(id, held.coordinate);
  }
  const series = followReusedVertices(
    history.series,
    history.featureId,
    candidates,
    before.histories,
    before.snapMarks ?? [],
    anchorTime,
    calendar,
  );
  if (series === history.series) return after;
  return withHistories(
    after,
    after.histories.map((h, i) => (i === index ? { featureId: h.featureId, series } : h)),
  );
}

/** 履歴の `at` の錨にある地物 `featureId` と、その錨の頂点表。居なければ undefined。 */
function featureAt(
  history: FeatureHistory,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): { readonly feature: Feature; readonly vertices: VertexStore } | undefined {
  const effective = resolveAt(history.series, at, calendar);
  if (effective.kind !== 'present') return undefined;
  const snap = effective.entry.anchor.snapshot;
  const feature = snap.features.find((f) => f.id === featureId);
  return feature === undefined ? undefined : { feature, vertices: snap.vertices };
}

// --- split slice (U26 SplitSnapshot → inheritor update + new history) -------

/**
 * Apply a split proposal: the inheritor feature keeps its identity and history,
 * with ONLY its shape changed at the anchor time (a past-edit on its series,
 * FR-44 / FR-55), and the non-inherited side becomes a NEW {@link FeatureHistory}
 * anchored at the same time (FR-94 — both地物 confirmed in ONE op). Every minted
 * vertex from BOTH sides rides into both anchors' snapshots (教訓 5.20).
 *
 * Touched features = SplitSnapshot.touchedFeatureIds (inheritor + new), so the
 * host re-resolves selection over both, not just the proposal's featureId
 * (Codex true-positive — selection must see both). Pure.
 *
 * If the inheritor has no existing history (defensive — should not happen for a
 * loaded feature) it is created as a single-entry series, so the op never throws.
 */
export function applySplitProposal(
  root: DomainProject,
  proposal: EditProposal<SplitSnapshot>,
  calendar: Calendar,
): DomainProject {
  const { snapshot, anchorTime } = proposal;
  const vertices: readonly Vertex[] = snapshot.vertices;
  const vertexStore = createVertexStore(vertices);

  // 1. Inheritor: update its shape at the anchor time (identity continues). The
  // inheritor leaf may live INSIDE a multi-feature snapshot (e.g. an aggregate's
  // child), so resolve by snapshot containment, not only by history.featureId, and
  // rewrite that one feature while preserving siblings + the existing vertex store.
  const inheritorId = snapshot.inheritorFeatureId;
  const existing = findHistoryContaining(root, inheritorId, anchorTime, calendar);

  let histories: FeatureHistory[];
  if (existing === undefined) {
    // Defensive: synthesise a leaf feature carrying the new shape and anchor it.
    const inheritorFeature = synthesiseInheritorLeaf(inheritorId, snapshot);
    const anchor = anchorFor([inheritorFeature], vertexStore, inheritorId, anchorTime);
    histories = [...root.histories, { featureId: inheritorId, series: singleAnchorSeries(anchor, anchorTime) }];
  } else {
    const updatedSeries = applyPastEdit(
      existing.history.series,
      anchorTime,
      (effective) => {
        // Build the new anchor snapshot from the state effective at the base time:
        // swap ONLY the inheritor leaf's shape, keep every sibling feature, and
        // carry the split's vertices alongside the inherited store. The whole
        // snapshot is replaced as one unit (FR-59); siblings are never dropped.
        const base =
          effective.kind === 'present'
            ? effective.entry.anchor.snapshot
            : createAnchorSnapshot([], createVertexStore([]));
        const baseFeature = base.features.find((f) => f.id === inheritorId);
        if (baseFeature === undefined) {
          // Defensive: the containing history no longer holds the inheritor at this
          // time (stale/repaired data). Fall back to a synthesised leaf carrier so
          // the op never throws — the orchestrator's checkTime gate already rejects
          // editing a feature that is not effective at the anchor time.
          const synthesised = synthesiseInheritorLeaf(inheritorId, snapshot);
          return anchorFor([synthesised], vertexStore, inheritorId, anchorTime);
        }
        const updatedFeature = applyInheritorShape(baseFeature, snapshot);
        const features = base.features.map((f) =>
          f.id === inheritorId ? updatedFeature : f,
        );
        // Prune the merged store to exactly what THIS snapshot's features (the
        // inheritor + every sibling) cite. `vertices` = the whole split pool
        // (`snapshot.vertices`), which also bundles the NEW piece(s)' PRIVATE vertices
        // that the inheritor side never references. Baking the full pool here would
        // seed the inheritor's history with orphan COPIES of those; a later move of one
        // of them (updating the NEW feature's own history) then diverges from this stale
        // copy, raising a spurious VertexCoordinateDivergence at load (第11波 データ整合
        // HIGH #1 — the reverse-direction twin of the step-2 newFeature path below, both
        // pruneVertexStore). The SHARED cut-boundary vertices ARE cited by the inheritor's
        // new shape, so pruning keeps them (both the inheritor and the new feature retain
        // the same body → they agree, boundary stays sewn); only unrelated private
        // vertices drop, and every id the inheritor cites is present in the pool so no
        // dangling refs result (step-2 と対称・単一真実源 剪定).
        const mergedVertices = pruneVertexStore(
          createVertexStore([...base.vertices.byId.values(), ...vertices]),
          features,
        );
        return anchorFor(features, mergedVertices, inheritorId, anchorTime);
      },
      calendar,
    );
    histories = root.histories.map((h, i) =>
      i === existing.index ? { featureId: existing.history.featureId, series: updatedSeries } : h,
    );
  }

  // 2. Non-inherited side(s): a brand-new feature history PER piece, all at the same
  // anchor time. HB3-5/19 n-way: a k+1-piece split commits k new features as ONE
  // indivisible undo unit alongside the inheritor update (FR-94 generalized). For a
  // plain 2-piece split `newFeatures` has length 1 (identical to the old single-feature
  // path). Each is appended, or defensively replaced if its id already exists.
  // 新しくできた地物は元の地物と一緒に終わる（B77。{@link presenceEndAt}。確定の前の記録から引く）。
  const sourceEnd = presenceEndAt(root.histories, inheritorId, anchorTime, calendar);
  for (const nf of snapshot.newFeatures ?? [snapshot.newFeature]) {
    // Each new feature gets a FRESH single-feature history, so its snapshot store must
    // carry ONLY the vertices this one feature cites — never the whole split pool
    // (`vertexStore` = createVertexStore(pool.vertices)), which also bundles the
    // inheritor's UNCHANGED non-shared boundary vertices AND (n-way) the OTHER new
    // pieces' private vertices. Baking the full pool here seeds this new feature's
    // history with orphan COPIES of vertices it does not reference; a later move of one
    // of those (updating the inheritor's — or a sibling piece's — own history) then
    // diverges from this stale copy, raising a spurious VertexCoordinateDivergence at
    // load (第11波 データ整合 HIGH — same class as the merge createdIds / drill newFeature
    // paths, applyMergeProposal step 3 / applyDrillProposal step 2, both pruneVertexStore).
    // The SHARED cut-boundary vertices ARE cited by `nf`, so pruning keeps them (both the
    // inheritor's kept history and this new feature retain the same body → they agree,
    // boundary stays sewn); only unrelated private vertices are dropped, and every id `nf`
    // cites is present in the pool so no dangling refs result (単一真実源 剪定).
    const newAnchor = anchorFor([nf], pruneVertexStore(vertexStore, [nf]), nf.id, anchorTime);
    // 片が使い回した元の頂点（B136）が後の年に動く・吸着し直されるなら、片もその年から一緒に動く（B154。追加の
    // 吸着と同じ）。動きの列は **分ける前の** 記録から採る（{@link vertexTracksAfter} の約束）。終わりの後の年の
    // 動きでは割らない（その年には片が居ない）。
    const newHistory: FeatureHistory = {
      featureId: nf.id,
      series: followReusedVertices(
        singleAnchorSeries(newAnchor, anchorTime, sourceEnd),
        nf.id,
        citedBodiesOf(newAnchor),
        root.histories.filter((h) => h.featureId !== nf.id),
        root.snapMarks ?? [],
        anchorTime,
        calendar,
      ),
    };
    const newExists = histories.findIndex((h) => h.featureId === nf.id);
    histories =
      newExists >= 0
        ? histories.map((h, i) => (i === newExists ? newHistory : h))
        : [...histories, newHistory];
  }

  // 3. 共有頂点継続 (FR-95 / U11 transferSharing): the split re-minted the target's
  // boundary vertices into NEW ids (the inheritor's new shape + the new feature both
  // cite those new ids). Any NEIGHBOUR feature that shared the OLD ids must have its
  // references repointed onto the new ids AS PART OF this one indivisible split,
  // otherwise the neighbour keeps dangling old ids and the boundary tears apart at a
  // later move (the bug: vertexRemap was discarded by the apply path). This is the
  // project-level analogue of U11 transferSharing, applied to every history's anchor
  // snapshot effective at the anchor time. Pure (returns new histories).
  histories = applyVertexRemapToHistories(
    histories,
    snapshot.vertexRemap,
    vertices,
    anchorTime,
    calendar,
  );

  // 4. 共有辺途中切断 (FR-95 / U11 insertSharedEdgeCut): where the分断線 crossed a
  // neighbour's SHARED edge mid-way, the target's new shape gained a node at the seam
  // but the neighbour's matching edge did not — leaving the seam un-cut on the partner
  // side (the second half of the discarded continuation). Insert the same seam vertex
  // id into the neighbour's corresponding edge so both sides carry the shared node.
  histories = applySharedEdgeCutsToHistories(
    histories,
    snapshot,
    vertices,
    anchorTime,
    calendar,
  );

  // 5. **T より後ろの錨へも引き継ぐ**（統合 8A〜8D の継ぎ目の検証 2-3）。上の 3・4 は T の時点で
  // 効いている錨しか触らないので、隣が分けた年より後ろに錨を持つと、そこで隣は切り口を持たず
  // （片の切り口の点が隣の辺の途中に乗る T 字）、共有頂点も古い id のまま引く（id での共有が
  // 切れ、あとで片の頂点を動かすと隣が付いてこない）。辺に足した頂点（増分 8A）と同じ歩き方
  // （{@link carryIntoLaterAnchors}）で、後ろの錨へ同じ付け替えと切り口を入れる。
  //
  // **区切りを置かず、隣と継承先の後ろの錨の全部へ持ち込む**（B278 とその審査）。1 つの角が、ある年までは
  // 新しい id、その先は古い id、と年で呼び名を変えると、その間に吸着した面は新しい id を追い、古い id へ戻った年
  // から角と別れる（吸着した面は、同じ id の後の年の動きしか追わない）。だから、
  // - 継承先の後ろの錨も付け替える。継承先の後ろの錨は記録どおり分ける前の形に戻る（FR-55。形は変えない）が、
  //   引く id は隣と同じ規則で新しい id へ揃える。継承先の次の錨で隣を古い id に戻すと、続く新しくできた地物と
  //   隣の共有が切れる（重なりの競合解決で継承先が削られた後も、隣は古い id のまま残る）。
  // - 新しくできた地物の終わり（元の地物の終わり。B77）でも戻さない。戻すと、残る隣の角が終わりの年から古い
  //   id になり、その前に吸着した面と別れる。終わりの後の隣に、誰とも共有しない切り口の点が残ることはある
  //   （形は変わらない）。
  histories = carrySplitIntoLaterAnchors(histories, snapshot, vertices, anchorTime, calendar);

  // 6. **分けた年から先の吸着したことの記録も、同じ名前の替え方で替える**（お手紙 file-zukan 2026-12-10 の指摘 4）。
  // 手順 5 は、新しくできた地物が引かない 1 対 1 の付け替え（`rename`）を、分けた年から先の全部の錨で座標によらず
  // 行う。その年より後の記録（分ける前に確定した吸着）が古い名前のままだと、後追い（`vertexTracksAfter`）は
  // 吸着先をその年に引く記録を見つけられず、前の年に吸着した地物を後から足したときに付いて行かせない。
  // 座標が同じ錨だけの付け替え（`unmovedOnly`）は錨ごとに違うので、記録 1 行では表せず、替えない（`docs/現状.md`
  // の B213 の残りの (オ) の採らなかった案と同じ理由）。
  const { rename } = partitionSplitRemap(snapshot.vertexRemap, snapshot.newFeatures ?? [snapshot.newFeature]);
  const renamed = withSnapMarksRenamedFrom(withHistories(root, histories), rename, anchorTime, calendar);

  // 7. 新しい片の上位領域の子の並びを揃える（F7）。
  return syncParentsOfNewFeatures(renamed, snapshot.newFeatures ?? [snapshot.newFeature], calendar);
}

/**
 * 吸着したことの記録のうち `from` の年から先のものの頂点を、`rename` で名前だけ替えたプロジェクト（分割の手順 6）。
 * - 吸着先（`to`）は、その場で新しい名前に替える。古い名前は、分けた年から先のどの錨にも出てこない。
 * - 掴んだ頂点（`from`）が替わるなら、元の記録を残し、新しい名前の記録をすぐ後ろに足す。分ける前の年に古い名前の
 *   頂点へ吸着した地物は、分けた年に新しい名前へ付いて行かず（`docs/現状.md` の B213 の残りの (オ)）、古い名前を
 *   追い続ける。元の記録を替えてしまうと、その地物が吸着に当たらなくなる。
 * 足す記録は `appendSnapMark` を通さない（あれは同じ年の記録の末尾へ足すので、同じ年の d→e・e→f の並びの途中に
 * 入れられない）。同じ記録を 2 つ置かない判定（`sameSnapMark`）だけを同じにする。
 * 替える記録が無ければ `root` をそのまま返す。純関数。
 */
function withSnapMarksRenamedFrom(
  root: DomainProject,
  rename: VertexRemap,
  from: TimePoint,
  calendar: Calendar,
): DomainProject {
  const marks = root.snapMarks;
  if (marks === undefined || rename.size === 0) return root;
  let changed = false;
  const next: SnapMark[] = [];
  const put = (mark: SnapMark): void => {
    if (!next.some((m) => sameSnapMark(m, mark, calendar))) next.push(mark);
  };
  for (const mark of marks) {
    if (compareTime(mark.at, from, calendar) < 0) {
      put(mark);
      continue;
    }
    const markTo = rename.get(mark.to) ?? mark.to;
    const renamedFrom = rename.get(mark.from);
    if (markTo === mark.to && renamedFrom === undefined) {
      put(mark);
      continue;
    }
    changed = true;
    put(markTo === mark.to ? mark : { at: mark.at, from: mark.from, to: markTo });
    if (renamedFrom !== undefined) put({ at: mark.at, from: renamedFrom, to: markTo });
  }
  return changed ? { ...root, snapMarks: next } : root;
}

/**
 * **分割・穴あけで生まれた地物の上位領域の子の並び（`childIds`）を揃える**（F7）。新しい地物は元の地物の
 * 上位領域を写す（FR-44）が、確定は上位領域の側の並びを書き換えないので、揃えないと読み込みの検査が
 * 「子の並びの食い違い」と言い、開き直すと修復を聞かれる。揃え方は追加の後始末と同じ 1 本
 * （{@link syncAggregateChildrenAfterAdd}。居候の上位領域は先に自分の系列へ起こし、自分の系列の全部の錨を
 * 年ごとの実際の所属から作り直す）なので、後の年の錨の並びにも、その年に上位領域を指す新しい地物が載る。
 *
 * **揃える前に、上位領域とその錨の中に書かれた地物を全部、自分の系列へ起こす**（{@link materializeOwnSeries}。
 * 居候している子を先に起こしてから集約地物の錨を書き換える、終わらせる確定と同じ型）。揃えると上位領域の錨は
 * 新しい地物の年で割れる。錨の中に別の下位領域が書かれたままだと、その形が割った錨にも写り、後でその下位領域の
 * 形を前の年で変えたとき、変えた形が割った年で止まって元の形に戻る（GPT の審査 1 回目）。
 *
 * 新しい地物は元の地物の生の所属を写す（計画の D8）。上位領域が存在しない年の新しい地物は、その年は読む側で
 * 最上位と読み（B191）、上位領域が戻る年からその下位領域と読む（戻る年の記録の子の並びにも、この揃えで載る）。
 * 所属を外す歴史の錨は書かない。形は何も変えない。純粋。
 */
function syncParentsOfNewFeatures(
  root: DomainProject,
  newFeatures: readonly Feature[],
  calendar: Calendar,
): DomainProject {
  const parentIds = new Set<FeatureId>();
  for (const f of newFeatures) if (f.parentId !== undefined) parentIds.add(f.parentId);
  if (parentIds.size === 0) return root;
  let histories = materializeOwnSeries(root.histories, parentIds, calendar).histories;
  histories = materializeOwnSeries(
    histories,
    [...parentIds].flatMap((id) => residentFeatureIds(histories, id)),
    calendar,
  ).histories;
  let current = histories === root.histories ? root : withHistories(root, histories);
  for (const parentId of parentIds) current = syncAggregateChildrenAfterAdd(current, parentId, calendar);
  return current;
}

/**
 * 分割の「共有頂点の付け替え」（手順 3）と「共有辺の切り口」（手順 4）を、**T より後ろの錨**へ
 * 引き継ぐ（統合 8A〜8D の継ぎ目の検証 2-3。歩き方は 8A の辺への挿入と同じ
 * {@link carryIntoLaterAnchors}）。
 *
 * **決めるのは錨ごと**（B144・B145 と、その審査の指摘 2・3）。各履歴の後ろの錨を古い順に見て、
 * - **付け替え（新しくできた地物が引かない id）**: 新しくできた地物が引かず、ほかの古い id と畳まれない
 *   （1 対 1 の）付け替えは、**座標によらず全部の錨で id だけを替える**（{@link renameSnapshotIds}。体の座標は
 *   その錨の記録のまま）。その頂点を引くのは継承先と隣だけで、どの履歴も同じ年に同じ座標を持つので、
 *   名前を替えても食い違わない。座標が違う錨だけ古い id に残すと、1 つの角が年で呼び名を変え、間に吸着した面が
 *   後の年の動きを追わなくなる（B278 の審査の指摘 1）。
 * - **付け替え（新しくできた地物が引く id）**: 写しが引く古い id のうち、その錨での体の座標が分けた結果の
 *   新しい体と同じものだけを新しい id へ付け替える（{@link repointSnapshotWhereUnmoved}）。座標が違う錨
 *   （記録された歴史でその頂点が動いている）では付け替えない。新しくできた地物は 1 本の錨で分けた年の座標の
 *   まま持つので、付け替えると同じ年に同じ id の体が食い違う。その先の錨で元の座標に戻っていれば、そこでまた
 *   付け替える。畳まれる付け替え（同じ座標の別 id が 1 つの新しい id へ寄る）も、座標が同じ錨だけ。
 * - **切り口**: 切られた辺の両端（古い id か新しい id）が続けて並ぶ輪へ、切り口の点を入れる
 *   （T の時点と同じ {@link insertSeamsIntoFeature}）。ただし **切り口がその錨の辺の途中に乗るときだけ**
 *   （{@link liesMidEdge}。B145）。端がその錨で辺の延長上でない所へ動いている、または延長上でも切り口が
 *   辺の外に出ているなら、入れると辺から外れた点ができて隣の形が変わる。切り口の点は片と同じ id で
 *   片の座標を持つので、別の座標へ寄せて入れることもできない（同じ id の体が年の中で食い違う）。
 *   その錨ではこの辺の共有をやめ、先の錨はまた錨ごとに見る（端が元に戻れば入る）。
 *   切り口は作り方からして分けた年に必ず辺の上にあるので、「辺の上に乗るか」で判定してよい
 *   （辺に足した頂点は辺の外にあることがあるので、別の判定を使う。{@link applyEdgeInsertToHistories}）。
 * - **その頂点・その辺を引かない錨は触らずに先へ進む**（B144。隣が途中の錨で共有頂点を引かない、
 *   集約地物の途中の錨にその子が居ない、空白の期間を挟む）。以前は何も起きなかった錨で履歴ごと
 *   打ち切っていたので、後の錨で再び引くと同じ座標の別 id になって共有が切れた。頂点表に関係する
 *   id が 1 つも無い錨は、地物を歩かずに飛ばす（審査の指摘 4。後ろの錨の数に比例して遅くなっていた）。
 * - 区切りは置かない（呼び出し側の注記）。
 *
 * **継承先の後ろの錨は、付け替え (a) だけを受ける**（B278）。継承先の後ろの錨は記録どおり分ける前の形なので、
 * 引く古い id を、隣と同じ規則で新しい id へ揃える。切り口 (b) は入れない（継承先の
 * 記録の輪に頂点を足さない。分ける前の形は新しくできた地物と重なるので、確定の前の重なりの競合解決で削られ、
 * 削った形が切り口の頂点を引く）。
 * 純関数。変化の無い履歴は同じ値を返す。
 */
function carrySplitIntoLaterAnchors(
  histories: readonly FeatureHistory[],
  snapshot: SplitSnapshot,
  splitVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
): FeatureHistory[] {
  const remap = snapshot.vertexRemap;
  const groups =
    snapshot.sharedEdgeCuts.length === 0
      ? []
      : groupSharedEdgeCuts(snapshot.sharedEdgeCuts, splitVertices);
  if (remap.size === 0 && groups.length === 0) return [...histories];
  const newBodies = new Map<VertexId, Vertex>(splitVertices.map((v) => [v.id, v]));
  const inheritorId = snapshot.inheritorFeatureId;
  const { rename, unmovedOnly } = partitionSplitRemap(remap, snapshot.newFeatures ?? [snapshot.newFeature]);
  const seamEdges = groups.map((group) => ({
    group,
    startIds: endpointVariants(group.edgeStartVertexId, remap),
    endIds: endpointVariants(group.edgeEndVertexId, remap),
    seamIds: new Set(group.seams.map((s) => s.vertex.id)) as ReadonlySet<VertexId>,
  }));
  // 頂点表にこのどれかが無い錨は、付け替えも切り口も起きない（写しの頂点表は引く id を全部持つ。§5.31）。
  const relevant = new Set<VertexId>(remappedOldIds(remap));
  for (const { startIds, endIds } of seamEdges) {
    for (const id of startIds) relevant.add(id);
    for (const id of endIds) relevant.add(id);
  }

  const rewrite = (snap: AnchorSnapshot): AnchorSnapshot | null => {
    if (!storeHoldsAny(snap.vertices, relevant)) return null;
    // (a) 付け替え。継承先も含める（B278）。新しくできた地物が引かない id は座標によらず名前だけ替え、
    // 引く id は座標が同じ錨だけ（A5 の作法: 地物ごとに自分の id を 1 度だけ歩く）。
    const renamed = renameSnapshotIds(snap, rename);
    const repointed = repointSnapshotWhereUnmoved(renamed.snapshot, unmovedOnly, newBodies, splitVertices, NO_FEATURES);
    let features: readonly Feature[] = repointed.features;
    let store: VertexStore = repointed.store;
    let touched = renamed.touched || repointed.touched;
    // (b) 切り口: 両端が続けて並び、切り口がその錨の辺の上に乗る輪へ（T の時点と同じ並べ方）。
    for (const { group, startIds, endIds, seamIds } of seamEdges) {
      const takes = features.some(
        (f) => f.id !== inheritorId && featureHasSharedEdge(f, startIds, endIds, seamIds),
      );
      if (!takes) continue; // この錨はこの辺を引かない（B144: 飛ばして先へ）。
      const before = store;
      const pick = (a: VertexId, b: VertexId): readonly SeamInsertion[] =>
        seamsOnEdge(group.seams, before, a, b);
      let inserted = false;
      const next = features.map((f) => {
        if (f.id === inheritorId) return f;
        const out = insertSeamsIntoFeature(f, startIds, endIds, group.seams, before, pick);
        if (out !== f) inserted = true;
        return out;
      });
      // 辺は引いているが切り口が 1 つも乗らない錨（端が動いた。B145）は、この錨だけ入れない。
      if (!inserted) continue;
      // 頂点表へは、実際に入った切り口の体だけを足す（入らなかった切り口の体を孤児として残さない）。
      const cited = new Set<VertexId>(next.flatMap((f) => referencedVertexIds(f)));
      features = next;
      store = createVertexStore([
        ...store.byId.values(),
        ...group.seams.filter((s) => cited.has(s.vertex.id) && !store.byId.has(s.vertex.id)).map((s) => s.vertex),
      ]);
      touched = true;
    }
    return touched ? createAnchorSnapshot(features, store) : null;
  };

  return histories.map((history) => {
    const series = carryIntoLaterAnchors(history.series, anchorTime, null, calendar, rewrite);
    return series === history.series ? history : { featureId: history.featureId, series };
  });
}

/** {@link repointSnapshotWhereUnmoved} で、どの地物も飛ばさないときに渡す空の組。 */
const NO_FEATURES: ReadonlySet<FeatureId> = new Set<FeatureId>();

/**
 * 分割の旧→新の対応表を、後ろの錨での付け替え方で 2 つに分ける（{@link carrySplitIntoLaterAnchors}）。
 * - `rename`: 新しい id を新しくできた地物が引かず、その新しい id へ寄る古い id が 1 つだけのもの。後ろの錨では
 *   座標によらず名前だけ替える。
 * - `unmovedOnly`: それ以外（新しくできた地物が引く id と、同じ座標の別 id が 1 つへ畳まれるもの）。後ろの錨では
 *   座標が同じ錨だけ付け替える。
 * 自分自身への対応は捨てる。純関数。
 */
function partitionSplitRemap(
  remap: VertexRemap,
  newFeatures: readonly Feature[],
): { readonly rename: VertexRemap; readonly unmovedOnly: VertexRemap } {
  const heldByNew = new Set<VertexId>(newFeatures.flatMap((f) => referencedVertexIds(f)));
  const sources = new Map<VertexId, number>();
  for (const [from, to] of remap) if (from !== to) sources.set(to, (sources.get(to) ?? 0) + 1);
  const rename = new Map<VertexId, VertexId>();
  const unmovedOnly = new Map<VertexId, VertexId>();
  for (const [from, to] of remap) {
    if (from === to) continue;
    if (!heldByNew.has(to) && sources.get(to) === 1) rename.set(from, to);
    else unmovedOnly.set(from, to);
  }
  return { rename, unmovedOnly };
}

/**
 * 1 つの錨の中で、`rename` の古い id を新しい id へ **名前だけ** 替える（体の座標はその錨の記録のまま）。
 * 頂点表に古い id が 1 つも無ければ `touched` は偽で、入力の写しをそのまま返す。純関数。
 */
function renameSnapshotIds(
  snap: AnchorSnapshot,
  rename: VertexRemap,
): { readonly snapshot: AnchorSnapshot; readonly touched: boolean } {
  const local = new Map<VertexId, VertexId>();
  const bodies: Vertex[] = [];
  for (const [from, to] of rename) {
    const body = getVertex(snap.vertices, from);
    if (body === undefined) continue;
    local.set(from, to);
    bodies.push(createVertex(to, body.coordinate));
  }
  if (local.size === 0) return { snapshot: snap, touched: false };
  const features = snap.features.map((f) => repointThroughRemap(f, local));
  const store = pruneVertexStore(createVertexStore([...snap.vertices.byId.values(), ...bodies]), features);
  return { snapshot: createAnchorSnapshot(features, store), touched: true };
}

/** 対応表のうち、別の id へ付け替える旧 id（自分自身への対応は除く）。 */
function remappedOldIds(remap: VertexRemap): VertexId[] {
  const out: VertexId[] = [];
  for (const [from, to] of remap) if (from !== to) out.push(from);
  return out;
}

/**
 * 頂点表 `store` が `ids` のどれかを持つか。小さいほうを歩く（後ろの錨を全部見るので、関係の無い錨を
 * 地物を歩かずに飛ばすための前の篩。審査の指摘 4）。
 */
function storeHoldsAny(store: VertexStore, ids: ReadonlySet<VertexId>): boolean {
  if (ids.size <= store.byId.size) {
    for (const id of ids) if (store.byId.has(id)) return true;
    return false;
  }
  for (const id of store.byId.keys()) if (ids.has(id)) return true;
  return false;
}

/**
 * 切り口のうち、頂点表 `store` での辺 a–b の途中に乗るものだけ（B145。同じ辺の切り口は 1 つずつ選ぶ。
 * 後ろの錨で辺が縮むと、外側の切り口だけが辺から外れる。GPT の審査 1）。端の体が無ければ空
 * （確かめられないので入れない）。
 */
function seamsOnEdge(
  seams: readonly SeamInsertion[],
  store: VertexStore,
  a: VertexId,
  b: VertexId,
): readonly SeamInsertion[] {
  const start = getVertex(store, a);
  const end = getVertex(store, b);
  if (start === undefined || end === undefined) return [];
  return seams.filter((s) => liesMidEdge(s.coordinate, start.coordinate, end.coordinate));
}

/**
 * 1 つの錨の中で、旧→新の対応表にある id のうち **その錨での体の座標が新しい体と同じもの** だけを
 * 新しい id へ付け替える（座標が違えば、記録された歴史でその頂点が動いている ―― 付け替えると同じ
 * id の体が年ごとに食い違う）。`skip` の地物は触らない。分割の後ろの錨への引き継ぎ (a) と、結合の
 * 後ろの錨への引き継ぎが同じ 1 本を使う（§5.44）。決めるのは錨ごとで、前の錨で座標が違っていても
 * この錨で同じなら付け替える（新しい id の体は確定の年の 1 つの座標なので、食い違いは生まれない。
 * B144 の審査の指摘 3）。何も付け替えなければ `touched` は偽で、入力の地物と頂点表をそのまま返す。
 * 純関数。
 */
function repointSnapshotWhereUnmoved(
  snap: AnchorSnapshot,
  remap: VertexRemap,
  newBodies: ReadonlyMap<VertexId, Vertex>,
  newVertices: readonly Vertex[],
  skip: ReadonlySet<FeatureId>,
): { features: readonly Feature[]; store: VertexStore; touched: boolean } {
  const local = new Map<VertexId, VertexId>();
  for (const f of snap.features) {
    if (skip.has(f.id)) continue;
    for (const id of referencedVertexIds(f)) {
      const to = remap.get(id);
      if (to === undefined || to === id || local.has(id)) continue;
      const oldBody = getVertex(snap.vertices, id);
      const newBody = newBodies.get(to);
      if (oldBody === undefined || newBody === undefined) continue;
      // 同じ点かは継ぎ目をまたいで見る（180 と -180 は同じ点。B344。後の年に面を動かして戻すと、後ろの錨の
      // 体は同じ点の別の表記になる）。
      if (samePointAcrossSeam(oldBody.coordinate, newBody.coordinate)) local.set(id, to);
    }
  }
  if (local.size === 0) return { features: snap.features, store: snap.vertices, touched: false };
  const features = snap.features.map((f) => (skip.has(f.id) ? f : repointThroughRemap(f, local)));
  return { features, store: remapVertexStore(snap.vertices, newVertices, features), touched: true };
}

/**
 * 結合の「共有頂点の付け替え」を、**T より後ろの錨**へ引き継ぐ（GPT の再審査 2）。T の時点の付け替え
 * （{@link applyVertexRemapToHistories}）だけだと、隣が T より後ろに錨（名前だけ変えた錨など）を
 * 持つとき、そこから隣は旧 id に戻って結んだ国との共有が切れる（結んだ国の頂点を動かしても隣が
 * 付いてこない）。分割の手順 5 の (a) と同じく、錨ごとに座標が同じ id だけを付け替える。その頂点を
 * 引かない錨・座標が違う錨は触らずに先へ進む（B144 とその審査の指摘 3。以前は何も付け替えなかった錨で
 * 履歴ごと打ち切っていた）。結んだ元の国（`deletedIds`。T より後ろに錨があればそこから記録どおり
 * 再び現れる）と結んだ国そのものは触らない。結んだ国は終わりの無い錨なので区切りは無い。
 */
function carryMergeRemapIntoLaterAnchors(
  histories: readonly FeatureHistory[],
  snapshot: MergeSnapshot,
  mergeVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const remap = snapshot.vertexRemap;
  if (remap.size === 0) return histories;
  const newBodies = new Map<VertexId, Vertex>(mergeVertices.map((v) => [v.id, v]));
  const skip = new Set<FeatureId>([...snapshot.deletedIds, ...snapshot.createdIds]);
  const relevant = new Set<VertexId>(remappedOldIds(remap));
  const rewrite = (snap: AnchorSnapshot): AnchorSnapshot | null => {
    if (!storeHoldsAny(snap.vertices, relevant)) return null;
    const repointed = repointSnapshotWhereUnmoved(snap, remap, newBodies, mergeVertices, skip);
    return repointed.touched ? createAnchorSnapshot(repointed.features, repointed.store) : null;
  };
  return histories.map((history) => {
    const series = carryIntoLaterAnchors(history.series, anchorTime, null, calendar, rewrite);
    return series === history.series ? history : { featureId: history.featureId, series };
  });
}

/**
 * 共有頂点継続 transfer (FR-95): repoint EVERY history's anchor snapshot effective at
 * `anchorTime` through `remap` (old vertex id -> new vertex id), so neighbour features
 * that shared the split target's old boundary vertices follow the re-minted ids and
 * stay shared (U11 transferSharing semantics, applied across the project's histories
 * rather than a single SharedVertexState). For each history that actually cites a
 * remapped old id at that time, a past-edit inserts/updates the anchor at `anchorTime`
 * with the repointed features and the split's vertex bodies merged in (so every new
 * id resolves to a body — no dangling references, 教訓5.31); orphaned old bodies that
 * nothing in that snapshot cites any more are pruned.
 *
 * Histories that cite no remapped id are returned untouched (referential identity
 * preserved), so applying an empty remap is a no-op and the common no-shared-boundary
 * split costs nothing. Pure.
 *
 * `repoints` は付け替える地物を選ぶ（既定は全部）。重なりの競合解決の付け替えは面情報だけを付け替える
 * （{@link applyWeldSnap}）。付け替えない地物が古い id を引き続けるなら、その体は写しに残る（剪定は写しの
 * 地物が引く id で決まる）。
 */
function applyVertexRemapToHistories(
  histories: readonly FeatureHistory[],
  remap: VertexRemap,
  splitVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
  repoints: (feature: Feature) => boolean = everyFeature,
): FeatureHistory[] {
  if (remap.size === 0) return [...histories];
  return histories.map((history) => {
    const resolution = resolveAt(history.series, anchorTime, calendar);
    if (resolution.kind !== 'present') return history;
    const base = resolution.entry.anchor.snapshot;
    // A5 perf: "does any feature in this snapshot cite a remapped OLD id" is the set
    // intersection refs(f) ∩ keys(remap) ≠ ∅. Walk each feature's OWN vertex ids ONCE
    // (referencedVertexIds — the single source of the「地物が参照する頂点 id」規則,
    // 教訓 5.30) and test each against the remap Map in O(1). The prior form spread
    // [...remap.keys()] into a fresh array PER FEATURE and scanned it with a per-oldId
    // featureReferences (O(V)) walk — O(features × remap × V), which at the derle scale
    // (remap≈10k re-minted union vertices × 722 histories) cost ~5.3 s per merge commit
    // (実測: applyMergeProposal 5346ms→14.8ms without this step). Same equivalence the
    // shared-vertex.ts transferSharing prune already uses (バグハント3). Behaviour-identical.
    const citesRemapped = base.features.some(
      (f) => repoints(f) && referencedVertexIds(f).some((vid) => remap.has(vid)),
    );
    if (!citesRemapped) return history;

    const updatedSeries = applyPastEdit(
      history.series,
      anchorTime,
      (effective): Anchor => {
        const effBase =
          effective.kind === 'present'
            ? effective.entry.anchor.snapshot
            : createAnchorSnapshot([], createVertexStore([]));
        const features = effBase.features.map((f) => (repoints(f) ? repointThroughRemap(f, remap) : f));
        const store = remapVertexStore(effBase.vertices, splitVertices, features);
        return anchorFor(features, store, history.featureId, anchorTime);
      },
      calendar,
    );
    return { featureId: history.featureId, series: updatedSeries };
  });
}

/**
 * Repoint every vertex citation in a feature through `remap` (old -> new). Pure.
 *
 * A5 perf: map each of the feature's OWN vertex ids through the remap in ONE pass
 * (`remap.get(id) ?? id`), rebuilding the feature once, instead of iterating ALL remap
 * entries and re-scanning the feature per entry (the prior form was O(remap × V) per
 * feature — at the derle scale remap≈10k re-minted union vertices made each repointed
 * neighbour cost ~10k×V). This is the SAME single-pass repoint the shared-vertex.ts
 * transferSharing already uses (`entry.vertexIds.map((id) => remap.get(id) ?? id)`,
 * 教訓 5.30 単一の真実源). Behaviour-identical: merge / split remaps map old ids to
 * FRESHLY minted new ids (values are disjoint from keys — no chained A→B→C), so a
 * single lookup yields exactly what the sequential per-entry rewrite produced, and an
 * untouched feature keeps its object identity (unchanged ⇒ same object).
 */
function repointThroughRemap(feature: Feature, remap: VertexRemap): Feature {
  const mapId = (id: VertexId): VertexId => {
    const to = remap.get(id);
    return to !== undefined && to !== id ? to : id;
  };
  switch (feature.kind) {
    case FEATURE_KIND.Point: {
      const to = mapId(feature.vertexId);
      return to === feature.vertexId
        ? feature
        : (withPointVertexId(feature as PointFeature, to) as Feature);
    }
    case FEATURE_KIND.Line: {
      let changed = false;
      const ids = feature.vertexIds.map((id) => {
        const to = mapId(id);
        if (to !== id) changed = true;
        return to;
      });
      return changed ? (withLineVertexIds(feature as LineFeature, ids) as Feature) : feature;
    }
    case FEATURE_KIND.Leaf: {
      const rings = (feature as LeafFeature).shape.rings;
      let changed = false;
      const nextRings: Ring[] = rings.map((ring) => {
        let ringChanged = false;
        const ids = ring.vertexIds.map((id) => {
          const to = mapId(id);
          if (to !== id) ringChanged = true;
          return to;
        });
        if (!ringChanged) return ring;
        changed = true;
        return ring.kind === RING_KIND.Territory
          ? withTerritoryRingVertexIds(ring, ids)
          : withHoleRingVertexIds(ring, ids);
      });
      return changed
        ? (withLeafShape(feature as LeafFeature, createShape(nextRings)) as Feature)
        : feature;
    }
    case FEATURE_KIND.Aggregate:
      return feature; // aggregates cite no vertices (FR-35).
    default:
      return feature;
  }
}

/**
 * Build the remapped snapshot's vertex store: overlay the re-minted vertex bodies onto the
 * base store so every new id a repointed feature now cites resolves to a body, then PRUNE
 * to exactly what the repointed `features` reference (referencedVertexIds — the single
 * source of truth 波7/10/11 established, 教訓 5.30). The new bodies are the canonical
 * coordinate source for the re-minted shared vertices.
 *
 * WHY the prune (実機報告「結合後 .gimoza が 3.5× 肥大」の剪定欠落根治): pruning to referenced
 * both drops the old bodies that were repointed away (削除は参照掃除まで, 教訓 5.21) AND drops
 * the UNRELATED bodies `splitVertices` carries. For a MERGE the caller passes the WHOLE
 * re-minted after-state store as `splitVertices` (~95k vertices at the derle scale), so
 * without this prune every matching NEIGHBOUR snapshot baked in the full ~95k store — a
 * leaf referencing 3 vertices stored 95,517 (実測), ballooning the saved file 25× AND
 * seeding the very orphan bodies that raise a spurious VertexCoordinateDivergence (第7波).
 * Mirrors the sibling create / split-inheritor / drill paths that already pruneVertexStore
 * their snapshots (single真実源へ合流). `base` is already lean (loaded snapshots reference
 * exactly what they store — 実測 maxGap=0), so the prune can only drop these orphans.
 */
function remapVertexStore(
  base: VertexStore,
  splitVertices: readonly Vertex[],
  features: readonly Feature[],
): VertexStore {
  // 元の錨に無い id の体だけを足す（新しい id が体を持つように）。元の錨にある id の体はその錨の
  // 記録のまま: `splitVertices` には座標の変わらない元の頂点の体も混じる（B136 で使い回すようになった）
  // ので、上書きすると、後ろの錨でその頂点が別の座標へ動いている記録を分けた年の座標へ巻き戻して
  // しまう（GPT の再審査 1。隣が共有する 2 点のうち片方だけ付け替える錨で、もう片方が戻った）。
  const byId = new Map(base.byId);
  for (const v of splitVertices) if (!byId.has(v.id)) byId.set(v.id, v);
  return pruneVertexStore({ byId }, features);
}

/**
 * 共有辺途中切断 transfer (FR-95): for each seam where the分断線 crossed a NEIGHBOUR's
 * shared edge mid-way, insert the seam's vertex id into the neighbour's matching edge
 * so the partner side carries the same shared node (U11 insertSharedEdgeCut semantics,
 * over the project's histories). The seam vertex id + coordinate are taken from the
 * split's minted vertices (the same id the target's new shape cites at the seam), so
 * the inserted node is a genuine SHARE — single source of truth (R6).
 *
 * The neighbour edge is the consecutive pair (in either direction) citing the cut's
 * two endpoint ids — matched against BOTH the original and the remapped endpoint ids,
 * because step 3 may have already repointed the neighbour's endpoints onto the new
 * shared ids. The seam id is inserted between them only when it is not already present
 * (idempotent re-application). Cuts with no neighbour partner are left untouched (the
 * edge was not actually shared). Pure.
 */
function applySharedEdgeCutsToHistories(
  histories: readonly FeatureHistory[],
  snapshot: SplitSnapshot,
  splitVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
): FeatureHistory[] {
  if (snapshot.sharedEdgeCuts.length === 0) return [...histories];
  // GROUP cuts by their ORIGINAL edge (same target feature + same endpoint pair) so
  // an edge crossed at MULTIPLE points is transferred to the neighbour in ONE pass.
  // WHY (bug-hunt): inserting seams one-cut-at-a-time mutated the neighbour edge after
  // the first seam, so the two endpoint ids were no longer consecutive — the 2nd+ cuts
  // on that edge then matched nothing and the neighbour was left missing those nodes
  // (the boundary tore on a later move). One ordered splice fixes all crossings at once.
  const groups = groupSharedEdgeCuts(snapshot.sharedEdgeCuts, splitVertices);
  let result: readonly FeatureHistory[] = histories;
  for (const group of groups) {
    // The endpoint ids the neighbour's shared edge may cite: the original pair AND the
    // remapped pair (step 3 may have already repointed them onto the re-minted ids).
    const startIds = endpointVariants(group.edgeStartVertexId, snapshot.vertexRemap);
    const endIds = endpointVariants(group.edgeEndVertexId, snapshot.vertexRemap);
    result = result.map((history) =>
      insertSeamsIntoNeighbour(
        history,
        group.featureId,
        startIds,
        endIds,
        group.seams,
        anchorTime,
        calendar,
      ),
    );
  }
  return [...result];
}

/** A seam node to splice into a neighbour edge: its minted vertex + cut coordinate. */
interface SeamInsertion {
  readonly vertex: Vertex;
  readonly coordinate: WorldCoordinate;
}

/** All seam nodes that land on ONE original shared edge of ONE target feature. */
interface SharedEdgeCutGroup {
  readonly featureId: FeatureId;
  readonly edgeStartVertexId: VertexId;
  readonly edgeEndVertexId: VertexId;
  readonly seams: readonly SeamInsertion[];
}

/**
 * Group every共有辺途中切断点 by the ORIGINAL edge it crosses — keyed by the target
 * feature id plus the edge's two endpoint vertex ids (order-independent), so two cuts
 * on the SAME shared edge end up in one group. Each cut's minted seam vertex (matched
 * by quantized coordinate) is collected; a cut with no minted seam THROWS (増分 8B の
 * 再手直し — it used to be dropped silently, leaving a T-junction on the neighbour). Groups
 * and their seams preserve the geometry layer's emission order; the splice orders them
 * along the edge afterwards (so the absolute key order here does not matter). Pure.
 */
function groupSharedEdgeCuts(
  cuts: readonly SplitSharedEdgeCut[],
  splitVertices: readonly Vertex[],
): SharedEdgeCutGroup[] {
  const byKey = new Map<string, SharedEdgeCutGroup & { seams: SeamInsertion[] }>();
  const order: string[] = [];
  for (const cut of cuts) {
    const seam = findVertexAtCoordinate(splitVertices, cut.cutCoordinate);
    // **黙って捨てない**（増分 8B の再手直し / 再検証 3-1）。切り口は分割の片の頂点から
    // 作るので、ここで片の頂点が見つからないのは作り方の不具合である。捨てると隣の辺に
    // 点が入らず、境目に T 字のつなぎ目が黙って残る（あとで隣の頂点を動かすと裂ける）。
    // 投げれば、検査では落ち、本番では U13 の守り（`runGuarded`）が「内部エラー」の
    // 断り（＋開発者へ報告の案内）に変えて、確定させない。
    if (seam === undefined) {
      throw new Error(
        `U44: split shared-edge cut at (${String(cut.cutCoordinate.lon)}, ${String(cut.cutCoordinate.lat)}) has no piece vertex (FR-95; the neighbour edge would keep a T-junction)`,
      );
    }
    // Order-independent edge key: the same physical edge yields the same key whether the
    // geometry recorded it as (start,end) or (end,start).
    const lo = idToString(cut.edgeStartVertexId) <= idToString(cut.edgeEndVertexId)
      ? cut.edgeStartVertexId
      : cut.edgeEndVertexId;
    const hi = lo === cut.edgeStartVertexId ? cut.edgeEndVertexId : cut.edgeStartVertexId;
    const key = `${idToString(cut.featureId)}|${idToString(lo)}|${idToString(hi)}`;
    let group = byKey.get(key);
    if (group === undefined) {
      group = {
        featureId: cut.featureId,
        edgeStartVertexId: cut.edgeStartVertexId,
        edgeEndVertexId: cut.edgeEndVertexId,
        seams: [],
      };
      byKey.set(key, group);
      order.push(key);
    }
    // Skip a duplicate seam node (same coordinate recorded twice for one edge).
    if (group.seams.some((s) => samePointAcrossSeam(s.coordinate, cut.cutCoordinate))) continue;
    group.seams.push({ vertex: seam, coordinate: cut.cutCoordinate });
  }
  return order
    .map((key) => byKey.get(key))
    .filter((g): g is SharedEdgeCutGroup & { seams: SeamInsertion[] } => g !== undefined);
}

/** The original id plus its remap image (so a matcher catches both pre/post repoint). */
function endpointVariants(id: VertexId, remap: VertexRemap): ReadonlySet<VertexId> {
  const set = new Set<VertexId>([id]);
  const mapped = remap.get(id);
  if (mapped !== undefined) set.add(mapped);
  return set;
}

/** The split's minted vertex whose coordinate matches the seam (quantize-aligned). */
function findVertexAtCoordinate(
  vertices: readonly Vertex[],
  coordinate: WorldCoordinate,
): Vertex | undefined {
  return vertices.find((v) => samePointAcrossSeam(v.coordinate, coordinate));
}

/**
 * Insert EVERY seam node for one shared edge into a neighbour history's matching edge
 * at the anchor time, in a SINGLE pass. The neighbour is any feature OTHER than the
 * original cut target whose container cites the two endpoint ids consecutively; all of
 * the edge's seam ids are spliced between them, ordered along the edge (so multiple
 * mid-edge crossings of one shared edge all land — bug-hunt: one-at-a-time insertion
 * broke after the first seam de-adjacentised the endpoints). Past-edits the history at
 * the anchor time (carrying the seam bodies in). Returns the history unchanged when no
 * matching neighbour edge exists at that time. Pure.
 */
function insertSeamsIntoNeighbour(
  history: FeatureHistory,
  cutTargetId: FeatureId,
  startIds: ReadonlySet<VertexId>,
  endIds: ReadonlySet<VertexId>,
  seams: readonly SeamInsertion[],
  anchorTime: TimePoint,
  calendar: Calendar,
): FeatureHistory {
  if (seams.length === 0) return history;
  const seamIds = new Set(seams.map((s) => s.vertex.id));
  const resolution = resolveAt(history.series, anchorTime, calendar);
  if (resolution.kind !== 'present') return history;
  const base = resolution.entry.anchor.snapshot;
  const hasNeighbourEdge = base.features.some(
    (f) => f.id !== cutTargetId && featureHasSharedEdge(f, startIds, endIds, seamIds),
  );
  if (!hasNeighbourEdge) return history;

  const seamVertices = seams.map((s) => s.vertex);
  const updatedSeries = applyPastEdit(
    history.series,
    anchorTime,
    (effective): Anchor => {
      const effBase =
        effective.kind === 'present'
          ? effective.entry.anchor.snapshot
          : createAnchorSnapshot([], createVertexStore([]));
      const store = createVertexStore([...effBase.vertices.byId.values(), ...seamVertices]);
      const features = effBase.features.map((f) =>
        f.id === cutTargetId ? f : insertSeamsIntoFeature(f, startIds, endIds, seams, store),
      );
      return anchorFor(features, store, history.featureId, anchorTime);
    },
    calendar,
  );
  return { featureId: history.featureId, series: updatedSeries };
}

/**
 * True iff a LEAF feature has a ring whose consecutive pair cites the endpoint ids and
 * whose edge is not already fully cut (at least one of the edge's seam ids is missing).
 * Only areas take a split's seams: the split target is always an area, and an area's
 * vertices are shared with areas only (FR-30), so a line never holds its edge.
 */
function featureHasSharedEdge(
  feature: Feature,
  startIds: ReadonlySet<VertexId>,
  endIds: ReadonlySet<VertexId>,
  seamIds: ReadonlySet<VertexId>,
): boolean {
  if (feature.kind !== FEATURE_KIND.Leaf) return false;
  return feature.shape.rings.some(
    (ring) => edgeIndexFor(ring.vertexIds, startIds, endIds, seamIds, true) >= 0,
  );
}

/**
 * Insert all of an edge's seam ids into the matching edge of every ring of a LEAF
 * feature, ordered along the edge by each seam's distance from the edge start. The
 * vertex store resolves the matched endpoint + already-present node coordinates so the
 * seams are spliced in the geometrically correct sequence (FR-95). Any other feature is
 * returned unchanged (see {@link featureHasSharedEdge}). Pure.
 */
function insertSeamsIntoFeature(
  feature: Feature,
  startIds: ReadonlySet<VertexId>,
  endIds: ReadonlySet<VertexId>,
  seams: readonly SeamInsertion[],
  store: VertexStore,
  pick?: (edgeStart: VertexId, edgeEnd: VertexId) => readonly SeamInsertion[],
): Feature {
  if (feature.kind !== FEATURE_KIND.Leaf) return feature;
  const seamIds = new Set(seams.map((s) => s.vertex.id));
  // `pick` があれば、見つけた辺の両端（その輪が引く id）で、その辺の上に乗る切り口だけを選ぶ
  // （後ろの錨では端が動いていることがある。B145。同じ辺の切り口は 1 つずつ選ぶ。GPT の審査 1）。
  // 1 つも乗らない輪には入れない。
  const edgeAt = (ids: readonly VertexId[]): { idx: number; seams: readonly SeamInsertion[] } => {
    const idx = edgeIndexFor(ids, startIds, endIds, seamIds, true);
    if (idx < 0 || pick === undefined) return { idx, seams };
    const picked = pick(ids[idx]!, ids[(idx + 1) % ids.length]!);
    return picked.length === 0 ? { idx: -1, seams } : { idx, seams: picked };
  };
  let changed = false;
  const nextRings: Ring[] = feature.shape.rings.map((ring) => {
    const at = edgeAt(ring.vertexIds);
    if (at.idx < 0) return ring;
    changed = true;
    const ids = spliceSeamsAfter(ring.vertexIds, at.idx, at.seams, store);
    return ring.kind === RING_KIND.Territory
      ? withTerritoryRingVertexIds(ring, ids)
      : withHoleRingVertexIds(ring, ids);
  });
  return changed ? (withLeafShape(feature, createShape(nextRings)) as Feature) : feature;
}

/** A container's ordered vertexId list plus whether its last->first edge is real. */
interface EdgeBearingList {
  readonly ids: readonly VertexId[];
  /** Rings wrap (closed); lines are open polylines with no closing edge. */
  readonly closed: boolean;
}

/** The ordered vertexId lists of every edge-bearing container of a feature. */
function vertexIdLists(feature: Feature): readonly EdgeBearingList[] {
  switch (feature.kind) {
    case FEATURE_KIND.Line:
      return [{ ids: feature.vertexIds, closed: false }];
    case FEATURE_KIND.Leaf:
      return (feature as LeafFeature).shape.rings.map((r) => ({
        ids: r.vertexIds,
        closed: true,
      }));
    default:
      return [];
  }
}

/**
 * The index i of the edge (i -> i+1, closing edge for rings) whose endpoints match the
 * (start,end) id sets in EITHER direction and whose seam is not already inserted there.
 * Rings wrap (the n-1 -> 0 closing edge is real, `closed = true`); an OPEN line has no
 * such closing edge (`closed = false`), so only its n-1 interior edges are scanned —
 * matching the phantom last->first edge would splice a seam onto an edge the line does
 * not have. A list shorter than 2 has no edge. Returns -1 when none matches. Pure.
 */
function edgeIndexFor(
  ids: readonly VertexId[],
  startIds: ReadonlySet<VertexId>,
  endIds: ReadonlySet<VertexId>,
  seamIds: ReadonlySet<VertexId>,
  closed: boolean,
): number {
  const n = ids.length;
  if (n < 2) return -1;
  const edgeCount = closed ? n : n - 1;
  for (let i = 0; i < edgeCount; i += 1) {
    const a = ids[i];
    const b = ids[(i + 1) % n];
    if (a === undefined || b === undefined) continue;
    if (seamIds.has(a) || seamIds.has(b)) continue; // already cut here (idempotent).
    const forward = startIds.has(a) && endIds.has(b);
    const backward = endIds.has(a) && startIds.has(b);
    if (forward || backward) return i;
  }
  return -1;
}

/**
 * Splice every seam id into the id list immediately after `index` (the edge start),
 * ordered along the edge by each seam's distance from the edge start vertex. The edge's
 * start/end coordinates are resolved from `store`; seams already present are skipped
 * (idempotent re-application). One pass so an edge crossed at MULTIPLE points carries
 * ALL its nodes in the correct sequence. Pure.
 */
function spliceSeamsAfter(
  ids: readonly VertexId[],
  index: number,
  seams: readonly SeamInsertion[],
  store: VertexStore,
): VertexId[] {
  const next = [...ids];
  const present = new Set(ids);
  const toInsert = seams.filter((s) => !present.has(s.vertex.id));
  if (toInsert.length === 0) return next;
  const startId = ids[index];
  const startV = startId === undefined ? undefined : getVertex(store, startId);
  const ordered =
    startV === undefined
      ? toInsert // no anchor coordinate → fall back to emission order.
      : [...toInsert].sort(
          (p, q) =>
            squaredDistance(startV.coordinate, p.coordinate) -
            squaredDistance(startV.coordinate, q.coordinate),
        );
  next.splice(index + 1, 0, ...ordered.map((s) => s.vertex.id));
  return next;
}

/**
 * Squared planar distance between two coordinates (monotone ⇒ fine for ordering).
 *
 * 経度の差は最短の向きで測る（B113）。頂点の体は [-180, 180) に畳んであるので、継ぎ目をまたぐ辺の
 * 向こう側の切り口を素の差で測ると、遠いほうが近いと読まれ、隣の輪へ逆の順に差し込まれる。
 */
export function squaredDistance(a: WorldCoordinate, b: WorldCoordinate): number {
  const dLon = wrapLonDeg(a.lon - b.lon);
  const dLat = a.lat - b.lat;
  return dLon * dLon + dLat * dLat;
}

/** Swap the inheritor's shape; throws if the inheritor is not a leaf (FR-44). */
function applyInheritorShape(feature: Feature, snapshot: SplitSnapshot): LeafFeature {
  if (feature.kind !== 'leaf') {
    throw new Error('U44: split inheritor must be a leaf feature (FR-44)');
  }
  return withLeafShape(feature, snapshot.inheritorShape);
}

// --- drill slice (U27 DrillSnapshot → holed original + new feature) ----------

/**
 * Apply a drill (穴あけによる新地物生成) proposal: the ORIGINAL feature keeps its
 * identity and history, with ONLY its shape changed at the anchor time to the holed
 * shape (a past-edit on its series, FR-45 同一性保持), AND the carved region becomes a
 * NEW {@link FeatureHistory} anchored at the same time (FR-94 — both地物 confirmed in
 * ONE op). Every minted vertex from BOTH sides rides into both anchors' snapshots
 * (教訓 5.20 依存データ保存).
 *
 * This is the structural analogue of {@link applySplitProposal} (inheritor update +
 * new feature) — the original末端 plays the split's inheritor role — but WITHOUT the
 * split's step 3/4 (共有頂点remap / 共有辺途中切断): the drilled region is clipped
 * ENTIRELY inside the target's interior (drill-geometry's intersection), so it shares
 * no boundary vertices / no edges with any NEIGHBOUR — nothing to repoint or cut on a
 * partner side (drill.ts §core concept / 受け入れ基準5). The new feature is minted with
 * fresh ids inside the interior, so no other feature cites them.
 *
 * The original may live INSIDE a multi-feature snapshot (an aggregate's child leaf),
 * so it is resolved by snapshot containment, not only by history.featureId, and its
 * shape is rewritten in place while preserving siblings + the existing vertex store.
 * If it has no existing history (defensive) it is created as a single-entry series so
 * the op never throws. Pure (returns a NEW project, never mutates `root`).
 */
export function applyDrillProposal(
  root: DomainProject,
  proposal: EditProposal<DrillSnapshot>,
  calendar: Calendar,
): DomainProject {
  const { snapshot, anchorTime } = proposal;
  const vertices: readonly Vertex[] = snapshot.vertices;
  const vertexStore = createVertexStore(vertices);

  // 1. Original末端: update its shape at the anchor time to the holed shape (identity
  // continues, FR-45). Resolve by snapshot containment so a child leaf inside an
  // aggregate snapshot is rewritten in place while siblings survive.
  const originalId = snapshot.originalFeatureId;
  const existing = findHistoryContaining(root, originalId, anchorTime, calendar);

  let histories: FeatureHistory[];
  if (existing === undefined) {
    // Defensive: synthesise a leaf feature carrying the holed shape and anchor it
    // (the orchestrator's checkTime gate normally rejects editing an absent feature).
    const originalFeature = synthesiseDrilledLeaf(originalId, snapshot);
    const anchor = anchorFor([originalFeature], vertexStore, originalId, anchorTime);
    histories = [
      ...root.histories,
      { featureId: originalId, series: singleAnchorSeries(anchor, anchorTime) },
    ];
  } else {
    const updatedSeries = applyPastEdit(
      existing.history.series,
      anchorTime,
      (effective) => {
        // Swap ONLY the original leaf's shape to the holed shape, keep every sibling
        // feature, and carry the drill's vertices alongside the inherited store. The
        // whole snapshot is replaced as one unit (FR-59); siblings are never dropped.
        const base =
          effective.kind === 'present'
            ? effective.entry.anchor.snapshot
            : createAnchorSnapshot([], createVertexStore([]));
        const baseFeature = base.features.find((f) => f.id === originalId);
        if (baseFeature === undefined) {
          // Defensive: the containing history no longer holds the original at this
          // time (stale/repaired data). Fall back to a synthesised leaf carrier so
          // the op never throws — checkTime already gates the effective-at-time case.
          const synthesised = synthesiseDrilledLeaf(originalId, snapshot);
          return anchorFor([synthesised], vertexStore, originalId, anchorTime);
        }
        const updatedFeature = applyDrilledShape(baseFeature, snapshot);
        const features = base.features.map((f) =>
          f.id === originalId ? updatedFeature : f,
        );
        // Prune the merged store to exactly what THIS snapshot's features (the holed
        // original + every sibling) cite. `vertices` = the whole drill pool
        // (`snapshot.vertices` = builtHoled.vertices ++ builtNew.vertices), which also
        // bundles the NEW feature's PRIVATE interior-ring vertices the holed original
        // never references (the hole is clipped ENTIRELY inside the interior, so the two
        // share no boundary). Baking the full pool here would seed the holed original's
        // history with orphan COPIES of those; a later move of one (updating the NEW
        // feature's own history) then diverges from this stale copy, raising a spurious
        // VertexCoordinateDivergence at load — and the repair silently reverts the move by
        // canonicalising the earlier orig-history orphan in scan order (第11波 データ整合
        // HIGH #2 — the reverse-direction twin of the step-2 newFeature path below, both
        // pruneVertexStore). Every id the holed original cites is present in the pool, so
        // pruning drops only unrelated private vertices with no dangling refs (step-2 と
        // 対称・単一真実源 剪定).
        // Prune the merged store to exactly what THIS snapshot's features (the holed
        // original + every sibling) cite. `vertices` = the whole drill pool
        // (`snapshot.vertices` = builtHoled.vertices ++ builtNew.vertices), which also
        // bundles the NEW feature's PRIVATE interior-ring vertices the holed original
        // never references (the hole is clipped ENTIRELY inside the interior, so the two
        // share no boundary). Baking the full pool here would seed the holed original's
        // history with orphan COPIES of those; a later move of one (updating the NEW
        // feature's own history) then diverges from this stale copy, raising a spurious
        // VertexCoordinateDivergence at load — and the repair silently reverts the move by
        // canonicalising the earlier orig-history orphan in scan order (第11波 データ整合
        // HIGH #2 — the reverse-direction twin of the step-2 newFeature path below, both
        // pruneVertexStore). Every id the holed original cites is present in the pool, so
        // pruning drops only unrelated private vertices with no dangling refs (step-2 と
        // 対称・単一真実源 剪定).
        const mergedVertices = pruneVertexStore(
          createVertexStore([...base.vertices.byId.values(), ...vertices]),
          features,
        );
        return anchorFor(features, mergedVertices, originalId, anchorTime);
      },
      calendar,
    );
    histories = root.histories.map((h, i) =>
      i === existing.index ? { featureId: existing.history.featureId, series: updatedSeries } : h,
    );
  }

  // 2. New feature: a brand-new feature history anchored at the same time (FR-94 —
  // the新独立末端地物 born alongside the hole). Appended, or defensively replaced if
  // its id already exists (stable re-application; never duplicate).
  //
  // The new feature gets a FRESH single-feature history, so its snapshot store must
  // carry ONLY the vertices this one feature cites — never the whole drill store
  // (`vertexStore`), which also bundles the holed original's UNCHANGED outer-boundary
  // vertices (reused ids/bodies from the seed) AND the hole-ring vertices.焼き込む the
  // full store here seeds the new feature's history with orphan COPIES of the original's
  // perimeter/hole vertices that this feature does not reference; a later move of one of
  // those vertices (updating the ORIGINAL's own history) then diverges from this stale
  // copy, raising a spurious VertexCoordinateDivergence at load (第10波 データ整合 HIGH).
  // Prune to the new feature's own refs — symmetric to the merge slice's `createdIds`
  // path (applyMergeProposal step 3, pruneVertexStore) — keeping only its interior ring
  // vertices (all present in `builtNew.vertices` → the store), so the anchor is
  // self-complete with no dangling refs (単一真実源 剪定).
  // 新しくできた地物は穴をあけた地物と一緒に終わる（B77。分割と同じ {@link presenceEndAt}）。
  const nf = snapshot.newFeature;
  const newAnchor = anchorFor([nf], pruneVertexStore(vertexStore, [nf]), nf.id, anchorTime);
  const newHistory: FeatureHistory = {
    featureId: nf.id,
    series: singleAnchorSeries(newAnchor, anchorTime, presenceEndAt(root.histories, originalId, anchorTime, calendar)),
  };
  const newExists = histories.findIndex((h) => h.featureId === nf.id);
  histories =
    newExists >= 0
      ? histories.map((h, i) => (i === newExists ? newHistory : h))
      : [...histories, newHistory];

  // 3. 新しい地物の上位領域の子の並びを揃える（F7。分割と同じ 1 本）。
  return syncParentsOfNewFeatures(withHistories(root, histories), [nf], calendar);
}

/** Swap the original's shape to the holed shape; throws if it is not a leaf (FR-45). */
function applyDrilledShape(feature: Feature, snapshot: DrillSnapshot): LeafFeature {
  if (feature.kind !== 'leaf') {
    throw new Error('U44: drill target must be a leaf feature (FR-45)');
  }
  return withLeafShape(feature, snapshot.holedShape);
}

/**
 * Defensive carrier for the holed original when its history is missing at the anchor
 * time (stale/repaired data): a leaf carrying the holed shape but no attributes /
 * parent (the checkTime gate normally rejects this case before we get here). Mirrors
 * {@link synthesiseInheritorLeaf}.
 */
function synthesiseDrilledLeaf(featureId: FeatureId, snapshot: DrillSnapshot): LeafFeature {
  // Reuse the new feature's attributes/color as a placeholder carrier; the only
  // load-bearing field is the holed shape + the original id. This path is unreachable
  // for a real loaded feature; it exists so the op never throws on a degenerate root
  // (mirrors synthesiseInheritorLeaf).
  return withLeafShape(
    { ...snapshot.newFeature, id: featureId },
    snapshot.holedShape,
  );
}

// --- merge slice (U30 MergeSnapshot → fold targets into one result) ---------

/**
 * **自動で消える上位領域** を {@link cutEmptiedParents} で切る前に、切る地物の全部の年の記録を自分の系列へ起こし
 * （`alsoMaterialize` も一緒に起こす）、切る地物と `alsoLiftGuestsOf` の歴史の錨の居候を自分の系列へ移す
 * （`liftGuestsOf`。自分の系列を持つ居候＝B238 の形も）。移さずに切ると、居候の記録ごと切れる。所属変更と
 * 結ぶの確定が通る 1 本。純粋。
 */
function materializeBeforeCut(
  histories: readonly FeatureHistory[],
  plans: readonly EmptiedParentPlan[],
  alsoMaterialize: readonly FeatureId[],
  calendar: Calendar,
  alsoLiftGuestsOf: readonly FeatureId[] = [],
): readonly FeatureHistory[] {
  const cutIds = plans.map((p) => p.featureId);
  if (alsoMaterialize.length + cutIds.length + alsoLiftGuestsOf.length === 0) return histories;
  const raised = materializeOwnSeries(histories, [...alsoMaterialize, ...cutIds], calendar).histories;
  return liftGuestsOf(raised, [...cutIds, ...alsoLiftGuestsOf], calendar);
}

/**
 * **自動で消える上位領域** を、計画（`affiliation/emptied-parents.ts`）どおり、居なくなる区間だけ自分の系列から
 * 切る（所属変更と結ぶの確定が通る 1 本。B229）。先に {@link materializeBeforeCut} で自分の系列へ起こしてある
 * こと。区間の外の記録は、編集の前の姿のまま残る。確定の年に消すはずの上位領域が、切った後もその年に居れば、
 * 提案と記録が食い違っているので投げる。切った後に持ち主の載る錨が残らなければ（中身の無い錨だけが残る形も。
 * `ownerless-history.ts`、B270）系列ごと落とす。純粋。
 */
function cutEmptiedParents(
  histories: readonly FeatureHistory[],
  plans: readonly EmptiedParentPlan[],
  anchorTime: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  let out = histories;
  for (const { featureId: cutId, emptiedAtStart, lost } of plans) {
    const index = out.findIndex((h) => h.featureId === cutId);
    const own = index >= 0 ? out[index] : undefined;
    if (own === undefined) continue;
    const series = cutSeries(own.series, cutId, lost, calendar);
    if (emptiedAtStart && resolveAt(series, anchorTime, calendar).kind === 'present') {
      // 提案は確定の年に消すと言っているのに、記録からはその年に下位領域が居ると読める。食い違っている。
      throw new Error(`U44: auto-removed a feature that still has children: ${idToString(cutId)}`);
    }
    out =
      !seriesCarriesOwner(series, cutId)
        ? out.filter((_, i) => i !== index)
        : out.map((h, i) => (i === index ? { featureId: cutId, series } : h));
  }
  return out;
}

/**
 * Apply a merge (合体 / 結合) proposal to the project at the anchor time (FR-50 /
 * FR-94, 教訓 5.11 / 5.20 / 5.23). U30's {@link MergeSnapshot} carries the COMPLETE
 * after-state effective set (`nextFeatures` / `nextVertices`) plus the lifecycle ID
 * partitions the domain already computed:
 *   - `createdIds`: the new result feature (+ any new上位領域) — born here, get a
 *     fresh single-entry {@link FeatureHistory} anchored at `anchorTime`;
 *   - `deletedIds`: the targets whose identity ended (folded into the result) — removed
 *     from their containing anchor snapshot at `anchorTime` (their own history dropped
 *     when emptied, 片落とし禁止);
 *   - `survivedTouchedIds`: features that continue but had references repointed (a
 *     reparented child / an existing parent's childIds) — rewritten in place at
 *     `anchorTime` with their after-state.
 *
 * Each created / survived feature's after-state is taken from `snapshot.nextFeatures`
 * (the single source of truth the proposal assembled, 教訓 5.29); the merge's new
 * vertices (`nextVertices`, non-empty for末端のみ結合 which re-mints the union boundary)
 * ride into every rewritten / created anchor so no reference dangles (教訓 5.31).
 *
 * Mirrors {@link applySplitProposal}'s temporal discipline: a past-edit UPDATES the
 * anchor that already starts at `anchorTime`, else INSERTS one inheriting the effective
 * state — earlier slots are untouched (FR-55). Pure: returns a NEW project.
 */
export function applyMergeProposal(
  root: DomainProject,
  proposal: EditProposal<MergeSnapshot>,
  calendar: Calendar,
): DomainProject {
  const { snapshot, anchorTime } = proposal;
  const afterById = new Map<FeatureId, Feature>();
  for (const f of snapshot.nextFeatures) afterById.set(f.id, f);
  const mergeVertices = [...snapshot.nextVertices.byId.values()];

  let histories: readonly FeatureHistory[] = root.histories;

  // 0. **結合で消える地物の後の年の錨**（B218。所有者の答え 2026-11-23・2026-12-10。`merge/later-anchors.ts`）。
  // 結合で消える地物（`deletedIds`）は、ダイアログで選んだ扱いどおりの区間（`fates` の `gone`）だけ居なくなる。
  // 居なくなる区間は、ダイアログの一覧と同じ計画を確定の前の記録に当てて取る（教訓 5.26）。直す前は結合した年の
  // 錨からだけ外していたので、後の年の錨の年から、消えた地物が下位領域と一緒にまた現れていた。
  // **結ぶ対象を失って下位領域を全て失う上位領域**（`snapshot.emptiedIds`）と、消える地物の元の上位領域（B243）は、
  // 所属変更と同じく、下位領域が居ない間だけ居なくする（`affiliation/emptied-parents.ts`）。居ない区間は押す前の
  // 板の予告と同じ計画から取る。結果の地物は確定の年からずっと行き先の下に居る。
  const createdSet = new Set<FeatureId>(snapshot.createdIds);
  let gainingId = afterById.get(snapshot.resultFeatureId)?.parentId;
  // 結果地物と、新しく作る上位領域のうち、いちばん上のもの（既にある上位領域 `gainingId` のすぐ下。手順 8）。
  let topCreatedId = snapshot.resultFeatureId;
  const walked = new Set<FeatureId>();
  while (gainingId !== undefined && createdSet.has(gainingId) && !walked.has(gainingId)) {
    walked.add(gainingId);
    topCreatedId = gainingId;
    gainingId = afterById.get(gainingId)?.parentId;
  }
  // 0b. **結果地物の下へ移る地物の後の年の錨も、上位領域を結果地物に変える**（所属変更の引き継ぎと同じ規則。
  // `affiliation/parent-carry.ts`）。移るのは、確定の年に消える地物の下位領域だったものと、結合の後も続く結ぶ対象
  // （混在の結合の末端）。後の年の錨の所属が移る前のままなら結果地物へ書き換え、所属が本当に変わっている錨・
  // 時間的飛び地の後の錨・消える地物がこの確定の後も居る年（時間的飛び地を挟んで戻る錨）に始まる錨で止める。
  // 引き継ぎは記録の始まりの年で相手を引き当てるので、区間を切る前に書く（所属変更の手順 0b と同じ順）。
  const later = planMergeLater(
    root.histories,
    snapshot.targetIds,
    snapshot.deletedIds,
    gainingId,
    anchorTime,
    snapshot.laterAnchors,
    calendar,
  );
  const emptiedParents = planMergeEmptiedParents(
    root.histories,
    snapshot.emptiedIds,
    snapshot.targetIds,
    gainingId,
    anchorTime,
    calendar,
    later.leaving,
  );
  const movedIds = later.carryPlans.map((plan) => plan.targetId);
  // 消える地物と、その錨に居候している地物（「国 N の錨の中にだけ書かれている州」と、自分の系列も持つ地物＝B238 の形）は、
  // 区間を切る前に自分の系列へ移す（移さずに切ると、居候の記録ごと切れる）。
  histories = materializeBeforeCut(
    histories,
    emptiedParents,
    [...movedIds, ...snapshot.deletedIds],
    calendar,
    snapshot.deletedIds,
  );
  histories = applyParentCarry(histories, later.carryPlans, (id) => afterById.get(id)?.parentId, calendar);

  // 1. 結合で消える地物を、居なくなる区間だけ自分の系列から切る（結果地物がそれを吸収する）。区間の外の錨
  // （時間的飛び地を挟んで後に戻る錨）は残る。
  histories = cutMergeEndingTargets(histories, later.fates, calendar);
  histories = cutEmptiedParents(histories, emptiedParents, anchorTime, calendar);

  // 2. Survived-but-touched features: rewrite each in place with its after-state
  // (parentId / childIds repointed by the proposal), carrying the merge's vertices.
  for (const survivedId of snapshot.survivedTouchedIds) {
    const after = afterById.get(survivedId);
    if (after === undefined) continue; // defensive: lifecycle set out of sync.
    histories = rewriteFeatureSnapshotAtTime(
      histories,
      survivedId,
      after,
      mergeVertices,
      anchorTime,
      calendar,
    );
  }

  // 2b. **「後の年の錨の年から再び現れる」を選んだとき、下位領域もその年から元の上位領域の下に戻す**（B218 の (イ)）。
  // 消える地物の錨が下位領域を子の並びに載せている年に、下位領域の記録（手順 0b の引き継ぎと手順 2 の書き込みで
  // 結果地物を指すもの）を消える地物へ付け替える。下位領域が自分の錨を持たず、結合した年の記録がその年をまたいで
  // 続く形（国 N だけに後の年の錨がある形）のため。引き継ぎがその年に始まる錨で止まっていれば、付け替える記録は無い。
  for (const { childId, parentId, during } of later.returningChildren) {
    const resultParentId = afterById.get(childId)?.parentId;
    if (resultParentId === undefined) continue;
    histories = repointParentWithin(histories, [childId], resultParentId, parentId, during, calendar);
  }

  // 2c. **結合で消える地物の直轄領は、その地物が居なくなる区間では一緒に無くす**（B345。「この年に終わったことにする」と
  // 同じ決まり・同じ 1 本 `cutDirectDomainWithin`。`affiliation/interval-edit.ts` の `coreEdit`）。消える地物が結合した年より
  // 後の年に集約地物になって直轄領を持つと、その直轄領は結合した年の下位領域ではないので結果地物へ移らず、上位領域の
  // 居ない直轄領として残っていた（読み込みの検査が言い、結果地物とも重なる）。結合した年に消える地物の直轄領だったものは、
  // 手順 0b の引き継ぎと手順 2 の書き込みで結果地物を指すので切られない（確定の年の記録が書き換わった後に切る）。
  // 居なくなる区間の外（時間的飛び地を挟んで戻る年・再び現れる年）の直轄領は残る。
  histories = cutDirectDomainsOfMergeEndingTargets(histories, later.fates, calendar);

  // 3. Created features (result feature + any new上位領域): a fresh single-entry
  // history each, anchored at the anchor time (replacing defensively if the id exists).
  // **結果地物は、結合の主体のうち最も遅い終わりで終わる**（B77。{@link latestPresenceEndAt}。確定の前の記録で、確定の
  // 年から途切れずに居続ける期間の終わりを数える）。新しく作る上位領域には終わりを書かない（結果地物が終わって下位領域を
  // 全て失えば、手順 7b でその年から自動で消える）。
  const resultEnd = latestPresenceEndAt(root.histories, snapshot.targetIds, anchorTime, calendar);
  for (const createdId of snapshot.createdIds) {
    const created = afterById.get(createdId);
    if (created === undefined) continue;
    // The created feature gets a FRESH single-feature history, so its snapshot store
    // must carry ONLY the vertices this one feature cites — never the whole merge
    // store (`mergeVertices`), which also holds unrelated features' private vertices.
    // Dumping the full store here would seed the result history with an orphan COPY of
    // an unrelated feature N's vertex; a later move of N (updating N's own history) then
    // diverges from this stale copy, raising a spurious VertexCoordinateDivergence
    // (第7波 データ整合 HIGH). Pruning to the created feature's own refs keeps the
    // union-boundary / aggregate-child vertices it genuinely cites (単一真実源 剪定).
    const vertexStore = pruneVertexStore(createVertexStore(mergeVertices), [created]);
    const anchor = anchorFor([created], vertexStore, createdId, anchorTime);
    const newHistory: FeatureHistory = {
      featureId: createdId,
      series: singleAnchorSeries(anchor, anchorTime, createdId === snapshot.resultFeatureId ? resultEnd : null),
    };
    const existing = histories.findIndex((h) => h.featureId === createdId);
    histories =
      existing >= 0
        ? histories.map((h, i) => (i === existing ? newHistory : h))
        : [...histories, newHistory];
  }

  // 4. 共有頂点継続 (FR-95 / U11 transferSharing): 末端のみ結合は union 境界を NEW な
  // VertexId へ作り直す (buildShapeFromMultiPolygon)。結合対象でも結果地物でもない NEIGHBOUR
  // が旧境界頂点 id を共有していた場合、その引用を新 id へ張り替えねば旧頂点が孤立し
  // NEIGHBOUR のリングがぶら下がり参照を抱える (次の移動/解決でシームが裂ける)。split 経路
  // (applySplitProposal の本ステップ, applyVertexRemapToHistories) と同型に、結合の
  // vertexRemap + 作り直した頂点 body を全 history の対象時刻アンカーへ適用する。集約系
  // (vertexRemap 空) では恒等 = 無操作、共有 NEIGHBOUR が無い末端結合でも no-op
  // (citesRemapped で素通り; 既存 merge テストが回帰しない)。純粋。
  histories = applyVertexRemapToHistories(
    histories,
    snapshot.vertexRemap,
    mergeVertices,
    anchorTime,
    calendar,
  );

  // 5. **T より後ろの錨へも付け替えを引き継ぐ**（GPT の再審査 2）。4 は T の時点で効いている錨しか
  // 触らないので、隣が T より後ろに錨を持つと、そこで旧 id に戻って共有が切れていた。
  histories = carryMergeRemapIntoLaterAnchors(
    histories,
    snapshot,
    mergeVertices,
    anchorTime,
    calendar,
  );

  // 6. 結果の地物・新しい上位領域・後の年の錨の年から再び現れる結合の主体・消える地物を指して残る記録は、指す上位領域が
  // その年に存在しなくても所属を外さない。その年は読む側で最上位と読み、上位領域が戻る年からまたその下位領域と読む
  // （B191。所有者の答え 2026-12-10「上位領域が存在しない年は、読む側で最上位と読む。錨は増やさない」）。
  // ただし、消える地物が**どの年にも残らない**（確定の年に始まった地物を結んだ）なら、それを指す記録は壊れた参照に
  // なる（読み込みの検査の dangling-parent。保存も止まる）。それは最後の掃除（`scrubReferencesToVanished`）が、
  // 確定の年の前後を問わず外す。

  // 7. **子の並びを、年ごとの実際の所属に揃える**（B160・B244 と同じ形）。
  // - 結果地物と新しく作る上位領域、結果地物の上位領域は、全部の年で揃える。結果地物は主体のうち最も遅い終わりまで
  //   続く新しい系列なので、下位領域がそれより前に終わる・所属が変わる年からその下位領域を外す（B244）。上位領域が居候なら先に自分の系列へ
  //   起こす。
  // - 手順 0 で居ない区間を切った上位領域の、切った区間にその上位領域だったものは、**切った下位領域の出入りだけ**
  //   を揃える（居ない年の分を外し、戻る年の分を載せる）。切った上位領域自身の子の並びも、切った下位領域の分だけ。
  // - 結ぶ対象の元の上位領域（確定の年の所属）は、結ぶ対象の出入りだけを揃える。範囲は、結ぶ対象が元の上位領域の
  //   下に居なくなる区間（手順 0。結合で消える地物なら居なくなる区間。B243）と、確定の前に確定の年に効いていた元の
  //   上位領域の記録の範囲（手順 2 が書き換えた範囲。区間を切る前の記録から取る）を合わせたもの。範囲の中で後の記録
  //   から戻る年には載せ直す。
  // ほかの子は書かれたまま残す（全部の子を揃えると、確定と関係の無い前からの食い違いまで書き換える）。
  const targetSet = new Set<FeatureId>(snapshot.targetIds);
  const resynced = new Set<FeatureId>();
  const createdAggregates = new Set<FeatureId>();
  for (const createdId of snapshot.createdIds) {
    const created = afterById.get(createdId);
    if (created?.kind === FEATURE_KIND.Aggregate) {
      resynced.add(createdId);
      createdAggregates.add(createdId);
    }
    if (created?.parentId !== undefined) resynced.add(created.parentId);
  }
  const partial = new Map<FeatureId, Map<FeatureId, readonly TimeInterval[] | null>>();
  // 結合で消える地物は、結合の後も居る年（時間的飛び地を挟んで戻る錨・再び現れる錨。計画の `returning`）だけ、ほかの
  // 上位領域と同じに揃える（居なくなる年の記録は手順 1 で切ってある）。結合の後も続く結ぶ対象（混在の結合の末端）は
  // 下位領域を持たないので揃えない。
  const remainingOf = new Map<FeatureId, readonly TimeInterval[]>(
    later.fates.map((fate) => [fate.featureId, later.returning.get(fate.featureId) ?? []]),
  );
  const syncChild = (parentId: FeatureId, childId: FeatureId, within: readonly TimeInterval[] | null): void => {
    if (resynced.has(parentId)) return;
    let range = within;
    if (targetSet.has(parentId)) {
      const remaining = remainingOf.get(parentId) ?? [];
      range = within === null ? remaining : intersectIntervals(within, remaining, calendar);
      if (range.length === 0) return;
    }
    const children = partial.get(parentId) ?? new Map<FeatureId, readonly TimeInterval[] | null>();
    children.set(childId, range);
    partial.set(parentId, children);
  };
  for (const [parentId, children] of childrenToResyncAfterCut(root.histories, emptiedParents, calendar)) {
    for (const childId of children) syncChild(parentId, childId, null);
  }
  for (const targetId of snapshot.targetIds) {
    const oldParentId = parentAtIn(root.histories, targetId, anchorTime, calendar);
    if (oldParentId === undefined) continue;
    // 手順 2 が書き換えた元の上位領域の記録の範囲（確定の前に確定の年に効いていた記録）と、結ぶ対象が居なくなる
    // 区間を合わせる（後の年の錨の年から再び現れる結ぶ対象は、その範囲の中で戻る年に載せ直す）。
    const window = recordWindowAt(root.histories, oldParentId, anchorTime, calendar);
    const within = mergeIntervals(
      [...(later.leaving.get(targetId) ?? []), ...(window === undefined ? [] : [window])],
      calendar,
    );
    if (within.length > 0) syncChild(oldParentId, targetId, within);
  }
  // 結ぶ対象が、居なくなる区間の中の後の年の錨で指していた上位領域（3400 年に上位領域 Q の下へ入る郡 X）も、その区間の
  // 分だけ結ぶ対象の出入りを揃える（計画の起点と同じ `parentsWithin`）。
  for (const targetId of snapshot.targetIds) {
    const planned = later.leaving.get(targetId);
    if (planned === undefined) continue;
    for (const laterParentId of parentsWithin(root.histories, targetId, planned, calendar)) {
      if (!partial.get(laterParentId)?.has(targetId)) syncChild(laterParentId, targetId, planned);
    }
  }
  // 一部の子だけを揃える上位領域は、揃えて子の並びが変わるときだけ自分の系列へ起こす（{@link syncChildIdsPartly}）。
  histories = syncChildIdsPartly(histories, resynced, partial, calendar);
  // 7b. **下位領域が 1 つも居なくなった年から、結果地物（と新しく作った上位領域）は自動で消える**（B244。所属変更で
  // 新しく作った上位領域と同じ `endEmptiedTails`。結果地物の上位領域も、それで空になればその年から消える）。結果地物の
  // 下位領域は、後の年に戻ってこない（引き継ぎは時間的飛び地の後で止まる）ので、空になるのは後ろ側だけ。
  if (createdAggregates.size > 0) {
    histories = endEmptiedTails(histories, createdAggregates, calendar, root.histories, createdSet).histories;
  }

  // 7c. **結果地物の置き場が形を持つ末端なら、所属変更と同じく集約地物 ＋ 直轄領に作り替える**（所属変更の確定と同じ 1 本
  // `materializeDestinationDirectDomain`。直轄領は、置き場が編集の前から持っていたものがあれば使い回す。B219。作れない年が
  // あれば、その年と名前を入れた文で断る）。直す前は、置き場が下位領域を持つ末端地物になり、開き直すと修復を聞かれた。
  // - 置き場が確定の年に末端なら（B249。所有者の答え 2026-12-10「所属変更フローと同じにする」）、結果地物（と新しく作る
  //   上位領域）を下位領域に持つ全部の錨を作り替える（所属変更の手順 3c と同じ）。
  // - 確定の年に集約地物でも、後の年に末端へ戻るなら（B250。進め役の決定 2026-12-10）、確定の年から後に始まる錨のうち
  //   下位領域を持つ末端の錨を作り替える（所属変更の「後の年に末端へ戻る行き先」と同じ）。結果地物は結合の主体のうち
  //   最も遅い終わりまで続く（手順 3。B77）ので、それより前に置き場が末端へ戻る年からも下位領域を持つ。
  // どちらも、結果地物の終わりが全部決まった **後** に行う。終わりは手順 3（結合の主体の終わり）と手順 7b（集約地物の結果地物
  // の下位領域が後の年に全部終わる年）で決まる。先に作り替えると、結果地物が終わった年から先の置き場が直轄領だけを下位領域
  // に持つ集約地物のまま残る（所属変更では、移す地物の終わりが作り替えの前から記録にあるので、置き場はその年から末端に戻る）。
  // 手順 7 は置き場を全部の年で揃えるが、末端のままの錨には触らない。
  // ダイアログの欄で付けた直轄領の名前は、置き場が確定の年に末端のときだけ渡す（欄はそのときだけ出る。所属変更の手順 3c と
  // 同じく、この作り替えが新しく書く直轄領の区間のうち確定の年から後のものに付く。B219）。
  // 置き場が確定の年に末端なら、新しく作る直轄領の名前・色などは確定の年の置き場から作る（所属変更は提案が確定の年の
  // 行き先から作った直轄領を型に渡すので、置き場が後の年に改名しても直轄領は確定の年の名前のまま続く。それと同じにする。
  // 所有者の裁定 2026-12-10「所属変更のダイアログと同じ既定の名前・同じ扱い」。GPT の審査）。
  if (gainingId !== undefined) {
    const atAnchor = featureRecordAt(root.histories, gainingId, anchorTime, calendar);
    const promotedLeaf = atAnchor?.kind === FEATURE_KIND.Leaf ? atAnchor : undefined;
    const promoted = promotedLeaf !== undefined;
    histories = materializeDestinationDirectDomain(
      root,
      histories,
      gainingId,
      new Set<FeatureId>(snapshot.targetIds),
      anchorTime,
      calendar,
      {
        promoted,
        avoidIds: collectRawIds(root),
        operation: MSG_MERGE_COMMAND_LABEL,
        ...(promotedLeaf === undefined ? {} : { directDomainLookSource: promotedLeaf }),
        ...(promoted && snapshot.directDomainNameOverride !== undefined
          ? { directDomainName: { name: snapshot.directDomainNameOverride, from: anchorTime } }
          : {}),
      },
    );
  }

  // 8. **置き場の上位領域が、確定の年かその後の年に結果地物の下へ入るなら確定しない**（B217。所有者の答え:
  // 輪になる置き場への確定を断る）。結果地物は確定の年から続く新しい系列なので、置き場がその後の年に結果地物の
  // 下位領域（またはその下）になる記録を持つと、その年に互いを上位領域にする輪ができる。確かめるのは確定した
  // 後の記録そのもの（結果地物へ移った下位領域の後の記録も、置き場が居なくなって所属を外した年も入っている）。
  // 新しく作る上位領域を挟むときは、そのいちばん上を見る（輪はかならずそこと置き場を通る）。判定は所属変更の
  // 引き継ぎを止める記録と同じ 1 本（`firstTimeUnder`。教訓 §5.44）。確定の年の輪は結合のダイアログの候補に
  // もともと出ないが、ダイアログを通らない呼び出しもここで止める。
  if (gainingId !== undefined) {
    const cycleAt = firstTimeUnder(histories, gainingId, topCreatedId, anchorTime, null, calendar);
    if (cycleAt !== null) {
      const parent = afterById.get(gainingId);
      throw new MergeParentCycleError(
        gainingId,
        parent === undefined ? idToString(gainingId) : featureDisplayName(parent),
        cycleAt,
      );
    }
  }

  // 空になってどの年からも消えた上位領域・結んで消えた地物を、ほかの年の記録が指して残らないようにする（B191-3a）。
  return withHistories(root, scrubReferencesToVanished(root.histories, histories));
}

/** `at` の年の `featureId` の上位領域（結ぶ・消すと同じ探し方 `findHistoryContainingIn` で引く。居ない・最上位なら undefined）。 */
function parentAtIn(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): FeatureId | undefined {
  const found = findHistoryContainingIn(histories, featureId, at, calendar);
  return found === undefined ? undefined : featureAt(found.history, featureId, at, calendar)?.feature.parentId;
}

/**
 * 結合で消える地物を、行く末（`merge/later-anchors.ts`）の居なくなる区間だけ自分の系列から切る（区間の外の錨は残る）。
 * 地物は自分の系列を持っていること（手順 0 で起こしてある）。持ち主の載る錨が残らなければ（中身の無い錨だけが
 * 残る形も。`ownerless-history.ts`、B270）系列ごと落とす。純粋。
 */
function cutMergeEndingTargets(
  histories: readonly FeatureHistory[],
  fates: readonly MergeTargetFate[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  let out = histories;
  for (const { featureId, gone } of fates) {
    const index = out.findIndex((h) => h.featureId === featureId);
    const own = index >= 0 ? out[index] : undefined;
    if (own === undefined) continue;
    const series = cutSeries(own.series, featureId, [gone], calendar);
    out =
      !seriesCarriesOwner(series, featureId)
        ? out.filter((_, i) => i !== index)
        : out.map((h, i) => (i === index ? { featureId, series } : h));
  }
  return out;
}

/**
 * 結合で消える地物の直轄領（自分の系列を持ち、消える地物を上位領域に指す印のある末端地物）を、消える地物の居なくなる
 * 区間（行き先 `fates` の `gone`）だけ無くす（手順 2c。B345）。区間の絞りと歴史を落とすかは `cutDirectDomainWithin`。純粋。
 */
function cutDirectDomainsOfMergeEndingTargets(
  histories: readonly FeatureHistory[],
  fates: readonly MergeTargetFate[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  let out = histories;
  for (const { featureId, gone } of fates) {
    const directDomains = out.flatMap((h) =>
      h.series.entries.some((e) =>
        e.anchor.snapshot.features.some(
          (f) => f.id === h.featureId && isDirectDomainLeaf(f) && f.parentId === featureId,
        ),
      )
        ? [h.featureId]
        : [],
    );
    for (const id of directDomains) out = cutDirectDomainWithin(out, id, featureId, [gone], calendar);
  }
  return out;
}

/**
 * Rewrite `featureId`'s after-state into the history snapshot effective at
 * `anchorTime`, carrying `extraVertices` (the merge's new bodies) so every reference
 * resolves. Past-edits in place, preserving siblings; appends the feature when the
 * effective snapshot did not already hold it. Pure.
 */
function rewriteFeatureSnapshotAtTime(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  after: Feature,
  extraVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const found = findHistoryContainingIn(histories, featureId, anchorTime, calendar);
  if (found === undefined) return histories;
  const { index, history } = found;
  const updatedSeries = applyPastEdit(
    history.series,
    anchorTime,
    (effective): Anchor => {
      const base =
        effective.kind === 'present'
          ? effective.entry.anchor.snapshot
          : createAnchorSnapshot([], createVertexStore([]));
      const features = computeEditedFeatures(base.features, featureId, after);
      // Prune to exactly what the rewritten features reference (referencedVertexIds —
      // single source of truth 波7/10/11, 教訓 5.30). `extraVertices` is the merge's whole
      // re-minted store (~95k at the derle scale); without this prune a SURVIVED (reparented)
      // feature's snapshot baked in the full store = the .gimoza 肥大 + divergence hazard, the
      // same 剪定欠落 the sibling create path already guards (applyMergeProposal step 3).
      // Prune to exactly what the rewritten features reference (referencedVertexIds —
      // single source of truth 波7/10/11, 教訓 5.30). `extraVertices` is the merge's whole
      // re-minted store (~95k at the derle scale); without this prune a SURVIVED (reparented)
      // feature's snapshot baked in the full store = the .gimoza 肥大 + divergence hazard, the
      // same 剪定欠落 the sibling create path already guards (applyMergeProposal step 3).
      const store = pruneVertexStore(
        createVertexStore([...base.vertices.byId.values(), ...extraVertices]),
        features,
      );
      return anchorFor(features, store, history.featureId, anchorTime);
    },
    calendar,
  );
  return histories.map((h, i) =>
    i === index ? { featureId: history.featureId, series: updatedSeries } : h,
  );
}

/**
 * Recolour `featureId` FROM `anchorTime` — the narrow, safe entry point the U33
 * auto-recolor binding uses (FR-100 / FR-101). Unlike the general snapshot rewrite
 * it takes only a `ColorInfo`, never a whole `Feature`, so a caller cannot inject a
 * foreign feature id (`after.id !== featureId`) or dangling vertex references: it
 * looks up the EXISTING feature effective at `anchorTime` inside its own history
 * snapshot and rewrites ONLY its colour, carrying no new vertices. A past-edit, so
 * anchors before `anchorTime` keep their colour (an in-place effective-entry swap
 * would retro-pollute earlier slots — FR-55). When the feature is not effective at
 * the time the histories are returned unchanged (a lossless no-op). Pure.
 */
export function rewriteFeatureColorAtTime(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  color: ColorInfo,
  anchorTime: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  return rewriteFeatureColorsAtTime(histories, [{ featureId, color }], anchorTime, calendar);
}

/** {@link rewriteFeatureColorsAtTime} に渡す 1 件の色の書き込み。 */
export interface FeatureColorWrite {
  readonly featureId: FeatureId;
  readonly color: ColorInfo;
}

/**
 * 色の書き込みを **並びの順に 1 件ずつ** {@link rewriteFeatureColorAtTime} した結果と同じものを、
 * 全系列を 1 度だけ見て組む（純粋）。自動の配色の塗り直しは数千件を一度に書くことがあり
 * （4 回目のバグ狩りの 1-2: 5,000 件で 1 件消すと 4,999 件を塗り直す）、1 件ずつ書くと
 * 書くたびに全系列から持ち主の系列を探し直し、全系列の配列を写し直していた（件数 × 系列数）。
 *
 * **結果が 1 件ずつと同じである理由**: 色だけの書き込みは、`anchorTime` に効いている錨が
 * 載せている地物の id の集まりを変えない（既にある錨は中身の色だけを替え、無ければ効いている
 * 錨の地物を写した錨を差し込む。効いている錨が無ければ地物の無い錨を差し込む）。だから
 * 「どの系列に書くか」（{@link findHistoryContainingIn} の 3 段の探し方）は、先の書き込みの
 * 前でも後でも同じ系列になる。探すのは元の系列の並びで 1 度だけ行い、同じ系列への書き込みは
 * 並びの順に重ねる（後の書き込みは先の書き込みが作った錨を書き替える ―― 1 件ずつと同じ）。
 */
export function rewriteFeatureColorsAtTime(
  histories: readonly FeatureHistory[],
  writes: readonly FeatureColorWrite[],
  anchorTime: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  if (writes.length === 0) return histories;
  const locate = createHistoryLocator(histories, anchorTime, calendar);
  let next: FeatureHistory[] | null = null;
  for (const { featureId, color } of writes) {
    const index = locate(featureId);
    if (index === undefined) continue;
    next ??= [...histories];
    const history = next[index];
    if (history === undefined) continue;
    next[index] = {
      featureId: history.featureId,
      series: recolorSeriesAt(history, featureId, color, anchorTime, calendar),
    };
  }
  return next ?? histories;
}

/**
 * {@link findHistoryContainingIn} と同じ 3 段の探し方を、系列の並びを 1 度だけ見て引けるようにする
 * （純粋）。段 1 は「id と同じ持ち主の最初の系列」が `anchorTime` にその地物を載せていればそれ、
 * 段 2 は「`anchorTime` にその地物を載せている最初の系列」、段 3 は段 1 の系列（どこにも居ない
 * ときの受け皿）。段 2 の表は要るときに 1 度だけ組む。
 */
function createHistoryLocator(
  histories: readonly FeatureHistory[],
  anchorTime: TimePoint,
  calendar: Calendar,
): (featureId: FeatureId) => number | undefined {
  const ownIndex = new Map<FeatureId, number>();
  histories.forEach((h, i) => {
    if (!ownIndex.has(h.featureId)) ownIndex.set(h.featureId, i);
  });
  let containingIndex: Map<FeatureId, number> | null = null;
  const containing = (): Map<FeatureId, number> => {
    if (containingIndex !== null) return containingIndex;
    const map = new Map<FeatureId, number>();
    histories.forEach((h, i) => {
      const resolution = resolveAt(h.series, anchorTime, calendar);
      if (resolution.kind !== 'present') return;
      for (const f of resolution.entry.anchor.snapshot.features) {
        if (!map.has(f.id)) map.set(f.id, i);
      }
    });
    containingIndex = map;
    return map;
  };
  return (featureId) => {
    const own = ownIndex.get(featureId);
    const ownHistory = own === undefined ? undefined : histories[own];
    if (
      own !== undefined &&
      ownHistory !== undefined &&
      snapshotAtTimeContains(ownHistory, featureId, anchorTime, calendar)
    ) {
      return own;
    }
    return containing().get(featureId) ?? own;
  };
}

/** 1 つの系列の中で、`featureId` の色を `anchorTime` から書き替えた系列（純粋）。 */
function recolorSeriesAt(
  history: FeatureHistory,
  featureId: FeatureId,
  color: ColorInfo,
  anchorTime: TimePoint,
  calendar: Calendar,
): AnchorSeries {
  return applyPastEdit(
    history.series,
    anchorTime,
    (effective): Anchor => {
      const base =
        effective.kind === 'present'
          ? effective.entry.anchor.snapshot
          : createAnchorSnapshot([], createVertexStore([]));
      const target = base.features.find((f) => f.id === featureId);
      // Recolour the EXISTING feature in place only; never append a foreign one
      // (what makes the narrow signature safe — no id / geometry escape hatch).
      const features =
        target === undefined
          ? base.features
          : base.features.map((f) => (f.id === featureId ? withColor(f, color) : f));
      // Colour-only edit: the referenced vertices are unchanged, so reuse the base
      // store pruned to exactly what the features cite (identical set; no orphan).
      const store = pruneVertexStore(base.vertices, features);
      return anchorFor(features, store, history.featureId, anchorTime);
    },
    calendar,
  );
}

// --- affiliation slice (U28 所属変更 → reparent + auto-prune over histories) --

/**
 * The opaque snapshot U13's {@link EditProposal} carries for an 所属変更 (reparent /
 * affiliation-change, U28). It mirrors the merge snapshot's lifecycle-partition shape
 * so the SAME apply discipline (drop deleted / rewrite survived / create new, all by
 * time-correct containment past-edits) folds it into the live project. U28's domain
 * core ({@link buildAffiliationProposal}) already assembled the complete after-state
 * (`nextFeatures`) plus the lifecycle id partitions. Aggregates are shapeless (FR-35), so the
 * snapshot carries no vertices: the FR-37 直轄領 (a 形状持ち末端 gaining children) in
 * `nextFeatures` is only the TEMPLATE (id / name / colour) — apply rebuilds its shape year by
 * year from the parent's own records (手順 3c, B199), so the proposal's minted vertices are
 * not carried.
 */
export interface AffiliationSnapshot {
  /** The expanded leaf targets whose parent was repointed (FR-48). */
  readonly targetIds: readonly FeatureId[];
  /** The complete after-state effective feature set (new aggregates / 直轄領 appended). */
  readonly nextFeatures: readonly Feature[];
  /** New上位領域 (aggregate) + FR-37 直轄領 ids born here — each gets a fresh history. */
  readonly createdIds: readonly FeatureId[];
  /**
   * Aggregates auto-pruned (emptied by the reparent) — absent from the anchor time for as long as
   * they have no 下位領域, and back in the year a 下位領域 returns (B229, `affiliation/emptied-parents.ts`).
   */
  readonly deletedIds: readonly FeatureId[];
  /** Continuing features whose parentId / childIds were repointed — rewritten in place. */
  readonly survivedTouchedIds: readonly FeatureId[];
  /**
   * 利用者が所属変更のダイアログで付けた直轄領の名前（空欄なら無い。{@link AffiliationProposal.directDomainNameOverride}）。
   * 手順 3c の作り替えが新しく書く直轄領の区間のうち、確定の年から後のものの名前にする（B219）。
   */
  readonly directDomainNameOverride?: string;
}

/** Pack an {@link AffiliationProposal} into the U13 snapshot value. Pure. */
export function toAffiliationSnapshot(proposal: AffiliationProposal): AffiliationSnapshot {
  return {
    targetIds: proposal.targetIds,
    nextFeatures: proposal.nextFeatures,
    createdIds: proposal.createdIds,
    deletedIds: proposal.deletedIds,
    survivedTouchedIds: proposal.survivedTouchedIds,
    ...(proposal.directDomainNameOverride === undefined
      ? {}
      : { directDomainNameOverride: proposal.directDomainNameOverride }),
  };
}

/**
 * Map an {@link AffiliationProposal} to a U13 {@link EditProposal} (FR-94). The anchor
 * feature is the FIRST expanded leaf target (a continuing feature effective at the
 * time), so the time gate ({@link checkTimeOverExisting} in the live binding) finds it.
 * `anchorTime` is the confirm time the caller supplies. Pure.
 */
export function toAffiliationEditProposal(
  proposal: AffiliationProposal,
  anchorTime: TimePoint,
): EditProposal<AffiliationSnapshot> {
  const first = proposal.targetIds[0];
  if (first === undefined) {
    // buildAffiliationProposal rejects an empty target set, so this is unreachable;
    // guarded for the type (mirrors the merge / U28 adapter discipline).
    throw new Error('U44: affiliation proposal has no target');
  }
  return createEditProposal(first, anchorTime, toAffiliationSnapshot(proposal));
}

/** {@link materializeDestinationDirectDomain} の渡し方。 */
interface DestinationDirectDomainOptions {
  /**
   * 行き先が **確定の年に** 形を持つ末端で、この確定で初めて下位領域を得るか。真なら、子を持つ末端の全部の錨を
   * 作り替え（確定の年の錨は確定の年より前に始まっていることが多いので、年で区切らない）、確定の年に集約地物に
   * ならなければ提案と食い違っているので投げる。偽なら（確定の年は集約地物）、確定の年から後に始まる錨だけを見て、
   * 末端へ戻る錨が無ければ何もしない。
   */
  readonly promoted: boolean;
  /** 採番で避ける id（編集の前の全部の id。`MaterializeOverTimeOptions.avoidIds`）。 */
  readonly avoidIds: ReadonlySet<string>;
  /** 作り替えられなかったときの断りの文が言う操作の名前（コマンドの名前。所属変更か結合）。 */
  readonly operation: string;
  /** 新しく作る直轄領の型（`MaterializeOverTimeOptions.directDomainTemplate`）。 */
  readonly directDomainTemplate?: LeafFeature;
  /** 新しく作る直轄領の名前・色などの出どころ（`MaterializeOverTimeOptions.directDomainLookSource`）。 */
  readonly directDomainLookSource?: LeafFeature;
  /** 新しく書く直轄領の区間の名前（`MaterializeOverTimeOptions.directDomainName`）。 */
  readonly directDomainName?: { readonly name: string; readonly from: TimePoint };
}

/**
 * **行き先の形を持つ末端を、下位領域を持つ錨で集約地物 ＋ 直轄領に作り替える**（FR-37）。読み込みの修復・追加の
 * 後始末と同じ `tryMaterializeDirectDomainOverTime` を通す。所属変更の確定（手順 3c と、後の年に末端へ戻る行き先）と、
 * 合体（結合）の確定（結果地物の置き場。B249・B250。所有者の答え 2026-12-10「所属変更フローと同じにする」）が通る
 * 1 本（教訓 §5.44）。
 * - 直轄領は、行き先が **編集の前から** 持っていたものがあれば使い回す（B219。所有者の裁定 2026-11-03「直轄領を 1 つに
 *   保つ」。`directDomainToReuse` を編集の前の記録 `root.histories` に当てる）。`moving` は、いま移す地物。それが別の
 *   上位領域の直轄領だった（印を持つ）とき、使い回す相手に選ぶと、移す地物の形を行き先の残りの形で書き換えてしまう。
 *   結合では結合の主体を渡す（結合で消える直轄領を使い回さない）。
 * - 作り替えられなければ（後の年の形が解けない・面積が保てない）、確定させない（形を持ったまま子を持つ末端を黙って
 *   確定しない）。どの年のどの地物の形かを持たせて投げ、画面の守りがその年と名前を入れた文の断りに変える
 *   （`affiliation/direct-domain-refusal.ts`）。
 * 作り替えた記録を返す（作り替える錨が無ければ `histories` のまま）。純粋。
 */
function materializeDestinationDirectDomain(
  root: DomainProject,
  histories: readonly FeatureHistory[],
  destinationId: FeatureId,
  moving: ReadonlySet<FeatureId>,
  anchorTime: TimePoint,
  calendar: Calendar,
  options: DestinationDirectDomainOptions,
): readonly FeatureHistory[] {
  if (!options.promoted) {
    const revertsToLeaf = histories.some((h) =>
      h.series.entries.some(
        (e) =>
          compareTime(e.start, anchorTime, calendar) >= 0 &&
          e.anchor.snapshot.features.some((f) => f.id === destinationId && f.kind === FEATURE_KIND.Leaf),
      ),
    );
    if (!revertsToLeaf) return histories;
  }
  const reused = directDomainToReuse(root.histories, destinationId, moving, calendar)?.featureId;
  const result = tryMaterializeDirectDomainOverTime(withHistories(root, histories), destinationId, calendar, {
    ...(options.promoted ? {} : { notBefore: anchorTime }),
    avoidIds: options.avoidIds,
    historiesBefore: root.histories,
    ...(reused === undefined ? {} : { reuseDirectDomainId: reused }),
    ...(options.directDomainTemplate === undefined ? {} : { directDomainTemplate: options.directDomainTemplate }),
    ...(options.directDomainLookSource === undefined ? {} : { directDomainLookSource: options.directDomainLookSource }),
    ...(options.directDomainName === undefined ? {} : { directDomainName: options.directDomainName }),
  });
  if (result.kind === 'failed') {
    const { at, leaf, stage, contact } = result.failure;
    // 作れなかった区間が確定の年に始まるなら、いま画面に出ている年の形の話（確定の年に下位領域を得るので、行き先の
    // 錨は確定の年で割られ、その片の始まりが確定の年になる）。断りの文が年を言い分けられるように持たせる（B198 の (2)）。
    const atCommitYear = compareTime(at, anchorTime, calendar) === 0;
    throw new AffiliationDirectDomainError(
      destinationId,
      featureDisplayName(leaf),
      at,
      stage,
      contact,
      options.operation,
      atCommitYear,
    );
  }
  if (!options.promoted) return result.kind === 'materialized' ? result.project.histories : histories;
  if (
    result.kind !== 'materialized' ||
    featureKindAt(result.project.histories, destinationId, anchorTime, calendar) !== FEATURE_KIND.Aggregate
  ) {
    // 確定の年に子を持つ末端のはずなのに、作り替える錨が無かった。提案と食い違っている。
    throw new Error(`U44: could not materialize the direct domain of ${idToString(destinationId)} over time`);
  }
  return result.project.histories;
}

/**
 * Apply an 所属変更 (reparent / affiliation-change) proposal to the project at the
 * anchor time (FR-46〜FR-49 / FR-94, 教訓 5.11 / 5.20 / 5.23). It mirrors
 * {@link applyMergeProposal}'s lifecycle discipline against the SAME time-correct
 * containment helpers (past-edit only the anchor at the time, preserve siblings):
 *   - `deletedIds`: aggregates auto-pruned by the reparent (emptied of all下位領域) —
 *     cut out of their own series from the anchor time for as long as they have no
 *     下位領域 (own history dropped when nothing is left, 連鎖剪定); a later year in which a
 *     下位領域 returns keeps its pre-edit record, so the上位領域 chain above it comes back too
 *     (B229, `affiliation/emptied-parents.ts`);
 *   - `survivedTouchedIds`: targets + existing parents whose parentId / childIds were
 *     repointed — rewritten in place with their after-state;
 *   - `createdIds`: new上位領域 born by a `create` decision (帰属 / 連邦化 / 自治化) —
 *     each gets a fresh single-entry history anchored at the anchor time.
 *
 * Each touched feature's after-state is taken from `snapshot.nextFeatures` (the single
 * source of truth the proposal assembled, 教訓 5.29). Aggregates are shapeless (FR-35) so
 * they carry no vertices. A 形状持ち末端 that gains children (FR-37) is NOT rewritten from
 * its after-state: 手順 3c turns it into 集約地物 ＋ 直轄領 in every record that has children,
 * through the same `materializeDirectDomainOverTime` the load repair and the add settle use
 * (the proposal's 直轄領 is the template for its id / name / colour). Pure: returns a NEW
 * project (throws on an internal inconsistency, which U13 turns into a refusal; a 後の年 whose
 * shape yields no 直轄領 throws {@link AffiliationDirectDomainError}, which the live guard turns
 * into a refusal naming the year and the feature).
 */
export function applyAffiliationProposal(
  root: DomainProject,
  proposal: EditProposal<AffiliationSnapshot>,
  calendar: Calendar,
): DomainProject {
  const { snapshot, anchorTime } = proposal;
  const afterById = new Map<FeatureId, Feature>();
  for (const f of snapshot.nextFeatures) afterById.set(f.id, f);

  // **直接移すのは、確定の年に下位領域を持たない地物だけ**（FR-48「直接の所属変更は末端地物に限り、集約地物は
  // 全下位領域を対象に行う」）。画面は対象を末端まで畳んでから渡す（`planAffiliationTargets`）が、
  // `buildAffiliationProposalForTargets` は集約地物を直接の下位領域にしか展開しないので、連合を渡すと下位領域を
  // 持つ国が対象になる。後ろの記録への引き継ぎ（`planParentCarry`）は確定の年の **次の** 記録から、行き先が
  // 移す地物の下に居る年を見て止めるので、確定の年の記録が効いている間に行き先がその下へ入る年があると輪が
  // できる。下位領域を持たない地物なら、整合した記録では、その記録が効いている間に下へ入れる地物は無い（最初の
  // 下位領域が入る年には、種類（末端→集約地物）か子の並びが変わるので記録が切れる）。内部の約束違反として投げ、
  // 画面の守り（`runGuarded`）が「内部エラー」の断りに変える。
  const movedWithChildren = targetWithChildAt(root.histories, snapshot.targetIds, anchorTime, calendar);
  if (movedWithChildren !== undefined) {
    throw new Error(`U44: affiliation target has children at the anchor time (FR-48): ${idToString(movedWithChildren)}`);
  }

  let histories: readonly FeatureHistory[] = root.histories;

  // **下位領域を得て集約地物 ＋ 直轄領になる、形を持つ末端**（FR-37）。確定の年の 1 本の錨だけで作り替えると、
  // 直轄領は確定の年からの錨 1 本になり、移した地物の後の年の錨が境の頂点を動かしても（直轄領は同じ id を引く。
  // B192）付いてこず、同じ id の座標が年によって食い違った（B199）。末端の後の年の錨（後の記録へ引き継いだ子を
  // 持つ）も末端のまま残った（B154 の残り）。手順 2・3 ではこの末端と直轄領を書かず、手順 3c で、読み込みの
  // 修復・追加の後始末と同じ 1 本（`materializeDirectDomainOverTime`）に、子の形が変わる年ごとに作り替えさせる。
  // 見分けは種類の変化（確定の前は末端、提案の後は集約地物）。子が覆い尽くして直轄領の要らない形も同じ道を通る。
  const promotedLeafIds = new Set<FeatureId>();
  for (const id of snapshot.survivedTouchedIds) {
    if (afterById.get(id)?.kind !== FEATURE_KIND.Aggregate) continue;
    if (featureKindAt(root.histories, id, anchorTime, calendar) === FEATURE_KIND.Leaf) promotedLeafIds.add(id);
  }
  const directDomainTemplateOf = new Map<FeatureId, LeafFeature>();
  for (const id of snapshot.createdIds) {
    const created = afterById.get(id);
    if (created?.kind !== FEATURE_KIND.Leaf || created.directDomain !== true) continue;
    if (created.parentId !== undefined && promotedLeafIds.has(created.parentId)) {
      directDomainTemplateOf.set(created.parentId, created);
    }
  }
  const deferredCreatedIds = new Set<FeatureId>([...directDomainTemplateOf.values()].map((f) => f.id));

  // 後ろの記録への引き継ぎ（手順 3b）は、押す前の板と同じく **確定の前の記録** から数える
  // （教訓 5.26: 予告と確定で数え方を分けない）。
  const createdSet = new Set<FeatureId>(snapshot.createdIds);
  const firstTarget = snapshot.targetIds[0];
  const newParentOfFirst = firstTarget === undefined ? undefined : afterById.get(firstTarget)?.parentId;
  // 新しく作る上位領域の置き場は、新しく作ったものを上へたどって最初に当たる既にある上位領域（無ければ最上位）。
  let createdUnder = newParentOfFirst;
  const walked = new Set<FeatureId>();
  while (createdUnder !== undefined && createdSet.has(createdUnder) && !walked.has(createdUnder)) {
    walked.add(createdUnder);
    createdUnder = afterById.get(createdUnder)?.parentId;
  }
  const destination: CarryDestination =
    newParentOfFirst === undefined
      ? { kind: CARRY_DESTINATION.Top }
      : !createdSet.has(newParentOfFirst)
        ? { kind: CARRY_DESTINATION.Existing, parentId: newParentOfFirst }
        : createdUnder === undefined
          ? { kind: CARRY_DESTINATION.Created }
          : { kind: CARRY_DESTINATION.Created, underId: createdUnder };
  const carryPlans = planParentCarry(root.histories, snapshot.targetIds, destination, anchorTime, calendar);

  // 0. 記録の置き場（司令塔の決定 (1)）: 移す地物が「自分の系列を持たない集約地物の下位領域」
  // なら、その記録は今まさに離れようとしている親の錨の中にある。parentId だけを
  // 書き替えると、記録は元の親の錨に残ったままになり、親を消す／終わらせると子の
  // 記録ごと消える（実データで 60 州が丸ごと失われた）。だから所属を動かす前に、
  // 全部の年の記録を選り分けて自分の系列を起こし、親の錨からは外す。
  // 自動で空になって消える集約地物の中に居候が残っていた場合も同じ（防御的）。居なくなる区間のある
  // 集約地物（自動で消えるものと、後の年にだけ下位領域が居なくなるその上位領域）は、手順 1 で自分の系列を
  // 切るので、ここで起こす。
  const emptiedParents = planEmptiedParents(
    root.histories,
    snapshot.deletedIds,
    carryPlans,
    destination,
    anchorTime,
    calendar,
  );
  histories = materializeBeforeCut(histories, emptiedParents, snapshot.targetIds, calendar);

  // 0b. 移す地物の後ろの記録へ新しい所属を引き継ぐ（規則と理由は下の手順 3b の注記）。**手順 1 が区間を切る
  // 前に** 書く。引き継ぎは記録の始まりの年で相手を引き当てるので、移す地物が後の年に集約地物になり、手順 1 で
  // その記録の前側が切られて始まりの年がずれると当たらず、戻った年から黙って元の所属へ戻っていた（B229 の審査）。
  histories = applyParentCarry(histories, carryPlans, (id) => afterById.get(id)?.parentId, calendar);

  // 1. 自動で消える上位領域（下位領域を全て失う集約地物）: **下位領域が居ない間だけ** 居なくする（B229。
  // 所有者の答え 2026-11-22「下位領域が戻る年に、消えた上位領域も戻す」。`affiliation/emptied-parents.ts`）。
  // 確定の年に効いていた記録を次の記録の手前まで消す作りだと、その下に居た地物が後の年に再び現れたとき、
  // 上位領域が戻るかどうかが上位領域の側の後の記録の有無で変わり、戻らなければ居ない上位領域を指す記録が
  // 残った。居ない区間は押す前の板の予告と同じ計画から取り、編集の前の記録からその区間だけを切る（区間の
  // 外の記録は、編集の前の姿のまま残る）。消える上位領域のそのまた上位領域が、後の年にだけ下位領域を全て
  // 失う区間も、同じ計画が返すので同じように切る。
  histories = cutEmptiedParents(histories, emptiedParents, anchorTime, calendar);

  // 2. Survived-but-touched (reparented targets + re-synced parents): rewrite in place with
  // their after-state (parentId / childIds repointed by the proposal). A 形状持ち末端 that
  // gained children becomes a shapeless aggregate here — it cites no vertices (its 元形状
  // survives as the separate FR-37 直轄領 created in step 3), so its stale shape vertices
  // are pruned; no new vertices ride into a survived feature.
  for (const survivedId of snapshot.survivedTouchedIds) {
    if (promotedLeafIds.has(survivedId)) continue; // 手順 3c で年ごとに作り替える。
    const after = afterById.get(survivedId);
    if (after === undefined) continue; // defensive: lifecycle set out of sync.
    histories = rewriteFeatureSnapshotAtTime(
      histories,
      survivedId,
      after,
      [],
      anchorTime,
      calendar,
    );
  }

  // 3. Created features (new上位領域 / 中間階層 aggregates): a fresh single-entry history
  // each, with an empty vertex store (aggregates are shapeless). The FR-37 直轄領 is not
  // written here — 手順 3c builds it year by year. 新しく作る集約地物の終わりは子と同じとは
  // 限らないので付けない（B77 の残り）。
  // 新しく作る id は、プロジェクトのどの年にも無いこと。提案は確定の年の切り口から組むので、全部の年の id を
  // 渡されずに採番すると、別の年にだけ居る地物と同じ id になりうる。そのまま書くとその地物の系列を置き換えて
  // 記録が消えるので、確定させない（B209。U13 の守りが内部エラーの断りに変える）。
  // 直轄領を作る採番（手順 3c と、その後の「後の年に末端へ戻る行き先」）も、編集の前の全部の id を避ける。どちらも
  // 自動で消える上位領域を消した後の記録から作るので、渡した記録だけを避けると、同じ確定で消えた地物の id を
  // 新しい直轄領に振りうる。
  let idsBefore: ReadonlySet<string> | undefined;
  const idsBeforeEdit = (): ReadonlySet<string> => (idsBefore ??= collectRawIds(root));
  for (const createdId of snapshot.createdIds) {
    if (deferredCreatedIds.has(createdId)) continue; // 手順 3c で年ごとに作る。
    const created = afterById.get(createdId);
    if (created === undefined) continue;
    if (created.kind !== FEATURE_KIND.Aggregate) {
      // 形を持つ地物を作るのは直轄領だけで、直轄領は必ず手順 3c に回る。ここへ来たら提案と食い違っている。
      throw new Error(`U44: affiliation created a shaped feature outside FR-37: ${idToString(createdId)}`);
    }
    if (idsBeforeEdit().has(idToString(createdId))) {
      throw new Error(`U44: affiliation created an id already in the project: ${idToString(createdId)}`);
    }
    const anchor = anchorFor([created], createVertexStore([]), createdId, anchorTime);
    histories = [
      ...histories,
      { featureId: createdId, series: { entries: [createAnchorEntry(anchor, anchorTime, null)] } },
    ];
  }

  // 3b. **移す地物の後ろの記録へ新しい所属を引き継ぐ**（B160。`affiliation/parent-carry.ts` の規則）。
  // 手順 2 の書き込みは移す地物の次の記録の手前までしか効かないので、引き継がないと次の記録の年から
  // 黙って元の所属へ戻り、しかも行き先の子の並びには残って食い違っていた。所属が本当に変わる記録で
  // 止める。そのうえで、触った上位領域（元・行き先・新しく作ったもの・自動で消えるもの）の子の並びを
  // 全部の年で実際の所属に揃え（親が居候なら先に自分の系列へ起こす。手順 4 と同じ 1 手）、下位領域を
  // 全部失った後ろ側はその年から終わらせる（存続期間の編集と同じ `endEmptiedTails`。新しく作った
  // 上位領域は、編集の前には居ないので前の状態を見ない）。引き継ぎの書き込みそのものは手順 0b で済ませてある。

  // 3c. 手順 3b で子の後の記録が行き先を指すようになってから、行き先の形を持つ末端を、子を持つ全部の錨で
  // 集約地物 ＋ 直轄領に作り替える（上の `promotedLeafIds` の注記）。行き先がほかの年に直轄領を持っていれば、
  // それを使い回す（B219。所有者の裁定 2026-11-03「直轄領を 1 つに保つ」。追加の後始末と同じ決まりで選ぶ
  // `directDomainToReuse`。新しい区間の名前・色はその直轄領の区間の直前の記録から取る）。持ったことが無ければ、
  // 提案が作ったもの（id・名前・色）を型に新しく作る。所属変更のダイアログで名前を付けていれば、この確定が新しく書く
  // 直轄領の区間のうち確定の年から後のもの全部をその名前にする（所有者の答え 2026-11-22「その年からの改名」）。編集の前から
  // ある錨の名前・色は書き換えない（B219 の審査 3 回目の 1・2）。
  // 作り替えられなければ（後の年の形が解けない・面積が保てない）、確定させない（形を持ったまま子を持つ末端を黙って
  // 確定しない）。どの年のどの地物の形かを持たせて投げ、画面の守りがその年と名前を入れた
  // 文の断りに変える（`affiliation/direct-domain-refusal.ts`）。
  const movedIds = new Set<FeatureId>(snapshot.targetIds);
  for (const leafId of promotedLeafIds) {
    const template = directDomainTemplateOf.get(leafId);
    histories = materializeDestinationDirectDomain(root, histories, leafId, movedIds, anchorTime, calendar, {
      promoted: true,
      avoidIds: idsBeforeEdit(),
      operation: MSG_AFFILIATION_COMMAND_LABEL,
      ...(template === undefined ? {} : { directDomainTemplate: template }),
      ...(snapshot.directDomainNameOverride === undefined
        ? {}
        : { directDomainName: { name: snapshot.directDomainNameOverride, from: anchorTime } }),
    });
  }
  const touchedParents = new Set<FeatureId>();
  for (const plan of carryPlans) {
    if (plan.oldParentId !== undefined) touchedParents.add(plan.oldParentId);
  }
  for (const id of snapshot.targetIds) {
    const parentId = afterById.get(id)?.parentId;
    if (parentId !== undefined) touchedParents.add(parentId);
  }
  // 手順 1 で居ない区間を切った上位領域と、切った区間にその上位領域だったもの（消えない上位領域の後の記録の
  // 子の並びから、居ない年の分を外す）。
  for (const id of parentsToResyncAfterCut(root.histories, emptiedParents, calendar)) touchedParents.add(id);
  const freshAggregates = new Set<FeatureId>();
  for (const id of snapshot.createdIds) {
    const created = afterById.get(id);
    if (created?.kind === FEATURE_KIND.Aggregate) {
      touchedParents.add(id);
      freshAggregates.add(id);
    }
    // 新しく作った上位領域の置き場（既存の上位領域）も、後の記録の子の並びを揃える（B160 の審査）。
    if (created?.parentId !== undefined && !createdSet.has(created.parentId)) touchedParents.add(created.parentId);
  }
  if (touchedParents.size > 0) {
    histories = materializeOwnSeries(histories, [...touchedParents], calendar).histories;
    histories = syncAggregateChildIdsInHistories(histories, touchedParents, calendar);
    histories = endEmptiedTails(histories, touchedParents, calendar, root.histories, freshAggregates).histories;
  }

  // 行き先が確定の年には **集約地物** でも、後の年に形を持つ末端へ戻る記録を持つことがある（末端へ地物を移した
  // 後、その地物が去った年から行き先は末端へ戻る。アプリ自身が作る形）。手順 3b で移した地物がその年にも行き先の
  // 下に居るなら、その記録も同じ 1 本で集約地物 ＋ 直轄領に作り替える（作り替えないと「子を持つ末端」が残る）。
  // 直轄領は、行き先が前から持っているものがあれば使い回す（所有者の裁定 2026-11-03「直轄領を 1 つに保つ」）。
  // 末端へ戻る記録が無ければ何もしない。形が解けなければ、手順 3c と同じ断りで確定させない。
  // - 子の並びを揃え、空になった後ろ側を終わらせた **後** に行う。先に行うと、新しく作った上位領域が置き場の
  //   末端へ戻る年より前に終わる（下位領域が先に居なくなる）ときも、その空の上位領域を子に数えて作り替える。
  // - 見る行き先は、移した地物の行き先と、新しく作った上位領域の置き場（どちらも既にある上位領域）。
  // - 触るのは確定の年から後に始まる記録だけ（前の年に「子を持つ末端」の記録が残っていても、今回は直さない）。
  // - 使い回す直轄領は **編集の前から** その行き先の直轄領だったもの。いま移した地物が別の上位領域の直轄領
  //   だった（印を持つ）とき、それを使い回す相手に選ぶと、移した地物の形を行き先の残りの形で書き換えてしまう。
  const laterLeafParents = new Set<FeatureId>();
  for (const id of [...snapshot.targetIds, ...snapshot.createdIds]) {
    const parentId = afterById.get(id)?.parentId;
    if (parentId !== undefined && !createdSet.has(parentId) && !promotedLeafIds.has(parentId)) {
      laterLeafParents.add(parentId);
    }
  }
  for (const parentId of laterLeafParents) {
    histories = materializeDestinationDirectDomain(root, histories, parentId, movedIds, anchorTime, calendar, {
      promoted: false,
      avoidIds: idsBeforeEdit(),
      operation: MSG_AFFILIATION_COMMAND_LABEL,
    });
  }

  // 移す地物と新しく作った上位領域の所属は、行き先がその年に存在しなくても外さない（3600 年で終わる親の下へ無期限の
  // 地物を 3500 年に移すと、3600 年からは読む側で最上位と読み、親が戻る年からまたその下位領域と読む。B191。所有者の
  // 答え 2026-12-10「上位領域が存在しない年は、読む側で最上位と読む。錨は増やさない」）。戻る年の記録の子の並びは、
  // 上の揃え（全部の年を実際の所属から作り直す）で載る。
  // 空になってどの年からも消えた上位領域を、ほかの年の記録が指して残らないようにする（B191-3a）。
  return withHistories(root, scrubReferencesToVanished(root.histories, histories));
}

/**
 * **集約地物の下に面を足したあと、子の並び（`childIds`）を揃える**（B39 の 1 回目の直しで入れ、
 * 後始末を戻したあとも残したもの）。追加は新しい系列を足すだけで親の子の並びを書き換えないので、
 * 揃えないと次に開いたときに「子の並びの食い違い」で修復を聞かれる。揃える向きは常に
 * `parentId` から（U08）。地物の形・所属は何も変えない（分け残しも削らない）。
 *
 * 集約地物が自分の系列を持たず別の集約地物の錨に居候している（実データの州の形）なら、
 * 揃える前に自分の系列へ起こす（司令塔の決定 (1) の「記録の置き場」。所属変更の手順 0 と
 * 同じ 1 本）。子の並びを年ごとに揃える `syncAggregateChildIds` は自分の系列を持つ
 * 集約地物しか見ないので、起こさないと居候の親の子の並びが古いまま残る。既に自分の系列を
 * 持っていれば何もしない。
 *
 * 純粋。何も変わらなければ `root` をそのまま返す。
 */
export function syncAggregateChildrenAfterAdd(
  root: DomainProject,
  parentId: FeatureId,
  calendar: Calendar,
): DomainProject {
  let histories = materializeOwnSeries(root.histories, [parentId], calendar).histories;
  histories = syncAggregateChildIdsInHistories(histories, [parentId], calendar);
  return histories === root.histories ? root : withHistories(root, histories);
}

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
 */
export function applyEditProposal(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
): DomainProject {
  const { snapshot, featureId, anchorTime } = proposal;

  if (isAggregateMove(snapshot)) {
    return applyAggregateMove(root, snapshot.vertices, anchorTime, calendar);
  }

  const found = findHistoryContaining(root, featureId, anchorTime, calendar);
  if (found === undefined) {
    // No history carries the feature at this time (stale/repaired data). The
    // orchestrator's checkTime gate normally rejects this; return root unchanged
    // so the op never throws on a degenerate root (教訓 5.18).
    return root;
  }
  const { index, history } = found;

  // 吸着で共有に変わるなら、掴んだ頂点の行き先は **吸着先の確定済みの座標** である（B100）。
  // 単一の頂点のドラッグでは提案の座標は離した場所のままなので、そのまま配ると
  // 隣は離した場所へ、掴んだ面は吸着先へ行き、1 つの点が 2 つに割れる（教訓 5.103）。
  const landing = resolveShareLanding(root, snapshot, anchorTime, calendar);
  const movedVertices: readonly Vertex[] = landing?.movedVertices ?? snapshot.vertices;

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
    movedVertexCarries(movedVertices, beforeBodiesOf(beforeStore, movedVertices)),
    calendar,
  );

  const updatedSeries = applyPastEdit(
    history.series,
    anchorTime,
    (effective): Anchor => {
      const base =
        effective.kind === 'present'
          ? effective.entry.anchor.snapshot
          : createAnchorSnapshot([], createVertexStore([]));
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
      return anchorFor(shared.features, shared.vertices, featureId, anchorTime);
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
      calendar,
    );
    // 下位領域を全て失ってどの年からも消えた上位領域を、ほかの年の記録が指して残らないようにする（B191-3a）。
    return withHistories(
      root,
      scrubReferencesToVanished(
        root.histories,
        settleParentsAfterVanish(root.histories, histories, featureId, featureBefore?.parentId, anchorTime, calendar),
      ),
    );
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

  const newHistory: FeatureHistory = { featureId: history.featureId, series: carriedWithVertices };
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
  // **吸着の付け替えを、同じ頂点を引く隣の面にも掛ける**（B100 / FR-30 / 教訓 5.103）。上の 2 本は
  // 頂点の体を配るだけで id は変えない。付け替えが掴んだ面の中で終わると、隣は古い id を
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
  if (landing === undefined) return withHistories(root, histories);
  // 辺に足したばかりの頂点は、ほかの記録が引いていないので書き置きを残さない。
  return finishSnap(root, histories, landing, tracks, anchorTime, calendar, landing.draggedExisted);
}

/**
 * **形を無くして `at` の年から居なくなった地物 `vanishedId` の、上位領域の後始末**（バグ狩り 6 回目の H2）。削除の写しの
 * 確定は `at` に効いていた記録から地物を外すだけなので、上位領域の下位領域の一覧に残り、最後の下位領域なら下位領域の
 * 無い上位領域が残っていた。
 *
 * 1. 下位領域を全て失う上位領域は、下位領域が居ない間だけ居なくする（FR-35。計画は押す前の板と同じ
 *    `planVanishEmptiedParents` を確定の前の記録 `before` に当てる。切り方は所属変更・結ぶと同じ
 *    {@link materializeBeforeCut}・{@link cutEmptiedParents}）。
 * 2. 元の上位領域 `parentId` の下位領域の一覧から、居なくなった区間（`at` に効いていた記録の間）だけ外す。後の記録で
 *    再び現れれば、そこからは一覧に残る（B176）。1 で切った上位領域を載せていた上位領域（連合）も、切った区間だけ
 *    揃える。ほかの子・ほかの年の一覧は書かれたまま残す（前からの食い違いを黙って書き換えない）。揃えて一覧が
 *    変わる上位領域だけを自分の系列へ起こす（結ぶの確定の手順 7 と同じ）。
 *
 * `histories` は削除を当てた後の記録。純粋。
 *
 * 全部の年から削除の掃除（`deletion/bundle.ts` の `deleteFeatureFromHistories`）で、下位領域を全て失って一部の年の
 * 記録からだけ外れた集約地物も、外れた記録ごとにこの 1 本を通す（バグ狩り hunt7a の F4。B285。教訓 §5.44）。
 */
export function settleParentsAfterVanish(
  before: readonly FeatureHistory[],
  histories: readonly FeatureHistory[],
  vanishedId: FeatureId,
  parentId: FeatureId | undefined,
  at: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const window = recordWindowAt(before, vanishedId, at, calendar);
  if (parentId === undefined || window === undefined) return histories;
  const plans = planVanishEmptiedParents(before, vanishedId, at, calendar);
  let out = materializeBeforeCut(histories, plans, [], calendar);
  out = cutEmptiedParents(out, plans, at, calendar);

  const only = new Map<FeatureId, Map<FeatureId, readonly TimeInterval[] | null>>();
  const syncChild = (aggId: FeatureId, childId: FeatureId, within: readonly TimeInterval[] | null): void => {
    const children = only.get(aggId) ?? new Map<FeatureId, readonly TimeInterval[] | null>();
    children.set(childId, within);
    only.set(aggId, children);
  };
  for (const [aggId, children] of childrenToResyncAfterCut(before, plans, calendar)) {
    for (const childId of children) syncChild(aggId, childId, null);
  }
  syncChild(parentId, vanishedId, [window]);
  return syncChildIdsPartly(out, [], only, calendar);
}

/**
 * 上位領域の下位領域の一覧を揃える（結ぶの確定の手順 7 と、形を無くした地物の後始末 {@link settleParentsAfterVanish} が
 * 通す 1 本）。`whole` は全部の子・全部の年で揃える上位領域、`partial` は載せた子の出入りだけを（区間を添えれば、その
 * 区間の中でだけ）揃える上位領域（`syncAggregateChildIds` の `onlyChildren`）。`partial` の上位領域は、**揃えて一覧が
 * 変わるときだけ** 自分の系列へ起こす。別の地物の記録に同居している上位領域（連合 F の記録の国 P）を、変わらないのに
 * 起こすと、全部の年の記録が F から抜けて新しい錨に移り、F の記録に同居したままの子（郡 C・E）を「この年に終わった
 * ことにする」が子として数えず、P を終わらせた年から C・E が消えた P を指していた（GPT の 4 回目の審査の指摘 1）。
 * 変わるかは、ここに来た時点の記録で 1 件ずつ起こして揃えてみて決め、変わるものと `whole` を **まとめて起こしてから**
 * 揃える。1 件ずつ起こして揃えた結果を積み重ねると、先に揃えた同居先（F）が子の出入りで作った錨まで、後から起こす P が
 * 写して持ち、次の結ぶで P の揃える範囲がその錨の手前で終わっていた（GPT の 5 回目の審査の指摘 1）。変わるときは
 * ほかの確定と同じく起こすので、その形では「終わったことにする」が同居したままの子を数えない穴が残る（起こした
 * 集約地物を終わらせる側の、前からの穴。現状.md の B245）。純粋。
 */
function syncChildIdsPartly(
  histories: readonly FeatureHistory[],
  whole: Iterable<FeatureId>,
  partial: ReadonlyMap<FeatureId, ReadonlyMap<FeatureId, readonly TimeInterval[] | null>>,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const changing = [...partial.keys()].filter((aggId) => {
    const raised = materializeOwnSeries(histories, [aggId], calendar).histories;
    return syncAggregateChildIdsInHistories(raised, [aggId], calendar, partial) !== raised;
  });
  const touched = [...whole, ...changing];
  if (touched.length === 0) return histories;
  const raised = materializeOwnSeries(histories, touched, calendar).histories;
  return syncAggregateChildIdsInHistories(raised, touched, calendar, partial);
}

/** 吸着の付け替えの組と、吸着先の確定済みの体（{@link ShareLanding} のうち付け替えに使う所）。 */
type SnapRepoint = Pick<ShareLanding, 'pair' | 'targetBody'>;

/** 付け替える地物を選ぶ述語。「頂点」の道具の吸着は全部を付け替える。 */
function everyFeature(): boolean {
  return true;
}

/** 面情報か（重なりの競合解決の付け替えは面情報だけを付け替える。{@link applyWeldSnap}）。 */
function isAreaFeature(feature: Feature): boolean {
  return feature.kind === FEATURE_KIND.Leaf;
}

/**
 * 吸着先が T より後ろで動く・吸着し直される列（{@link vertexTracksAfter}）。`before` は **確定の前の** 根（付け替えた
 * 錨は吸着した時の座標を持つので、確定の後から採ると汚れる）。
 */
function snapTargetTracks(
  before: DomainProject,
  snap: SnapRepoint,
  anchorTime: TimePoint,
  calendar: Calendar,
): Map<VertexId, VertexTrack> {
  return vertexTracksAfter(
    before.histories,
    before.snapMarks ?? [],
    new Map([[snap.pair.target, snap.targetBody.coordinate]]),
    anchorTime,
    calendar,
  );
}

/**
 * 吸着の付け替えの前半: T に効いている記録のうち `repoints` が選ぶ地物の掴んだ頂点を吸着先へ付け替え
 * （{@link applyVertexRemapToHistories}）、T より後ろの錨へも持ち込む（{@link carryShareIntoLaterAnchors}）。
 * 「頂点」の道具の吸着（{@link applyEditProposal}）と重なりの競合解決の付け替え（{@link applyWeldSnap}）が同じ
 * この 1 本を通る（開発ガイド §5.44）。
 */
function repointAsSnap(
  histories: readonly FeatureHistory[],
  snap: SnapRepoint,
  anchorTime: TimePoint,
  calendar: Calendar,
  repoints: (feature: Feature) => boolean,
): FeatureHistory[] {
  const remapped = applyVertexRemapToHistories(
    histories,
    new Map([[snap.pair.dragged, snap.pair.target]]),
    [snap.targetBody],
    anchorTime,
    calendar,
    repoints,
  );
  return carryShareIntoLaterAnchors(remapped, snap, anchorTime, calendar, repoints);
}

/**
 * 吸着の付け替えの後半: 付け替えた記録を吸着先の T より後ろの動きに追わせ（{@link followVertexTracksAcross}。
 * 対象は `root` から変わった履歴）、`leaveMark` なら吸着の書き置きを残す（B213。所有者の答え 2026-11-22、案 A。
 * 前の年に掴んだ頂点へ吸着した地物を後から足したときも、後追い {@link vertexTracksAfter} がこの書き置きを読んで
 * 同じ記録にする）。{@link repointAsSnap} と組で使う。
 */
function finishSnap(
  root: DomainProject,
  histories: readonly FeatureHistory[],
  snap: SnapRepoint,
  tracks: ReadonlyMap<VertexId, VertexTrack>,
  anchorTime: TimePoint,
  calendar: Calendar,
  leaveMark: boolean,
): DomainProject {
  const followed = withHistories(root, followVertexTracksAcross(root.histories, histories, tracks, anchorTime, calendar));
  if (!leaveMark) return followed;
  return {
    ...followed,
    snapMarks: appendSnapMark(
      followed.snapMarks,
      { at: anchorTime, from: snap.pair.dragged, to: snap.pair.target },
      calendar,
    ),
  };
}

/**
 * **重なりの競合解決で削った面情報の頂点 `pair.dragged`（d）が、同じ座標にある相手の頂点 `pair.target`（e）に
 * 置き換わったとき**、利用者が d を e へ吸着したのと同じ確定にする（所有者の答え 2026-12-10: 吸着と同じく、d を
 * 使っている全部の面情報を e に付け替える）。削った面の輪は書き換え済みの `after` を受け取り、その年に d を引く
 * ほかの面情報（隣の面、上位領域の直轄領）を e へ付け替え、T より後ろの錨へも「頂点」の道具の吸着と同じ決まり
 * （{@link carryShareIntoLaterAnchors}: d を持たない錨は飛ばし、d の座標が e と違う錨・付け替えると輪が潰れる錨で
 * 止める）で持ち込み、e の後の年の動きに追わせ、書き置きを残す。線情報・点情報は付け替えない（所有者の裁定
 * 2026-11-23: 線情報と面情報の共有頂点は仕組みごと消す）。
 *
 * `before` は削る前の根（e の後の年の動きの列を採る）。その年に e の体が無い、または同じ面情報の輪が d と e を
 * 両方引いている（付け替えると同じ頂点が 2 度並ぶ。FR-32）なら、付け替えず書き置きも残さず `after` を返す。
 * 「頂点」の道具の吸着はこの形を候補の側で外してから投げて断るが、ここには候補の絞りが無く、同じ輪が同じ座標の
 * 2 つの頂点を引く形は元から長さ 0 の辺か輪の自己接触なので、解決ごとは断らない。純粋。
 */
export function applyWeldSnap(
  before: DomainProject,
  after: DomainProject,
  pair: { readonly dragged: VertexId; readonly target: VertexId },
  anchorTime: TimePoint,
  calendar: Calendar,
): DomainProject {
  let targetBody: Vertex | undefined;
  for (const history of after.histories) {
    const resolution = resolveAt(history.series, anchorTime, calendar);
    if (resolution.kind !== 'present') continue;
    const { features, vertices } = resolution.entry.anchor.snapshot;
    if (features.some((f) => isAreaFeature(f) && collapsesOnRepoint(f, pair.dragged, pair.target))) return after;
    targetBody ??= getVertex(vertices, pair.target);
  }
  if (targetBody === undefined) return after;
  const snap: SnapRepoint = { pair, targetBody };
  const tracks = snapTargetTracks(before, snap, anchorTime, calendar);
  const histories = repointAsSnap(after.histories, snap, anchorTime, calendar, isAreaFeature);
  return finishSnap(after, histories, snap, tracks, anchorTime, calendar, true);
}

/** 地物の同じ輪・線が `from` と `to` を両方引いているか（付け替えると同じ頂点が 2 度並ぶ。FR-32）。 */
function collapsesOnRepoint(feature: Feature, from: VertexId, to: VertexId): boolean {
  return vertexIdLists(feature).some(({ ids }) => ids.includes(from) && ids.includes(to));
}

/**
 * 集約地物を［動かす］で引いた確定か（提案の地物が集約地物で、頂点の体を運んでいる）。集約地物は
 * 自分の頂点を持たない（FR-35）ので、この形はほかの確定からは来ない。
 */
function isAggregateMove(snapshot: FeatureSnapshot): boolean {
  return snapshot.feature?.kind === FEATURE_KIND.Aggregate && snapshot.vertices.length > 0;
}

/** {@link applyMovedVerticesToHistories} の、飛ばす系列が無いときの添字。 */
const NO_HISTORY_INDEX = -1;

/**
 * 集約地物を動かす確定（所有者の裁定 2026-11-01）。`movedVertices` は下位の末端地物の頂点である。
 *
 * **記録の置き場**（`ui-redesign/README.md` の原則）: 記録は、頂点を引いている地物が居る系列に入る。
 * 自分の系列を持たない下位領域なら親の錨に、自分の系列を持つ下位領域なら自分の錨に入る。集約地物の
 * 系列は、その中に動いた下位領域が居るときだけ増える（`T` の時点で引いている系列だけを書き換える
 * {@link applyMovedVerticesToHistories} の 1 本を、飛ばす系列なしで通す）。
 *
 * 後の年の座標の引き継ぎも面の移動と同じ {@link carryVertexForwardIn}。旧値は下位領域ごとに別の系列に
 * あるので、`T` に居る全部の系列から引く（{@link beforeBodiesAcrossHistories}）。
 */
function applyAggregateMove(
  root: DomainProject,
  movedVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
): DomainProject {
  const carries = limitCarriesAcrossHistories(
    root.histories.map((h) => h.series),
    anchorTime,
    movedVertexCarries(
      movedVertices,
      beforeBodiesAcrossHistories(root.histories, movedVertices, anchorTime, calendar),
    ),
    calendar,
  );
  const histories = applyMovedVerticesToHistories(
    root.histories,
    movedVertices,
    NO_HISTORY_INDEX,
    anchorTime,
    calendar,
  ).map((h) => carryVertexForwardIn(h, anchorTime, carries, calendar));
  return withHistories(root, histories);
}

/** `T` に効いている全部の系列から、動かす前の体を引く（同じ id の体はどの系列でも同じ）。 */
function beforeBodiesAcrossHistories(
  histories: readonly FeatureHistory[],
  movedVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
): ReadonlyMap<VertexId, WorldCoordinate> {
  const out = new Map<VertexId, WorldCoordinate>();
  for (const history of histories) {
    const resolution = resolveAt(history.series, anchorTime, calendar);
    if (resolution.kind !== 'present') continue;
    for (const [id, coordinate] of beforeBodiesOf(
      resolution.entry.anchor.snapshot.vertices,
      movedVertices,
    )) {
      out.set(id, coordinate);
    }
  }
  return out;
}

/**
 * 辺に足した頂点を、**同じ辺（両端の id が続けて並ぶ辺。向きは問わない）を引いている
 * ほかの地物**の輪・線にも入れる（増分 8A の手直し・反証 重 2）。並べ方の規則は分割の
 * 「共有辺の途中を切る」（FR-95。{@link insertSeamsIntoFeature}）と同じ 1 本を使う。
 *
 * - 入れる id は、確定で吸着が共有に変わったなら **共有先の id**（`applySharePair` が押した
 *   地物の中で付け替えるのと同じ id）、そうでなければ足した頂点の id。
 * - 判定は **輪（線）ごと**。その id を既に引いている輪には入れない（同じ頂点を 2 度
 *   引かせない）。押した地物も対象で、同じ辺を引く別の輪（隣り合う穴どうし）にも入る。
 * - T の時点で効いている錨に入れ、さらに **T より後ろの錨へも引き継ぐ**。決めるのは錨ごとで、a と b が
 *   続けて並ぶ輪が無い錨と、a・b の座標が T の時点と違う錨には入れずに先へ進む（B150 とその審査の
 *   指摘 1・2）。
 * - 頂点の体は、その写しに同じ id の体が無いときだけ足す（共有先の体は正しい座標を持つ）。
 * - `takes` が偽を返す地物には入れない（省けば全部の地物。重なりのダイアログの削りは面情報だけに入れる。
 *   {@link insertVertexIntoAreaEdge}）。
 *
 * 純関数。変化の無い履歴は同じ値を返す。
 */
function applyEdgeInsertToHistories(
  histories: readonly FeatureHistory[],
  insert: { readonly startVertexId: VertexId; readonly endVertexId: VertexId; readonly vertexId: VertexId },
  sharePair: { readonly dragged: VertexId; readonly target: VertexId } | undefined,
  movedVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
  takes: (feature: Feature) => boolean = () => true,
): FeatureHistory[] {
  const added = movedVertices.find((v) => v.id === insert.vertexId);
  if (added === undefined) return [...histories];
  const shared = sharePair !== undefined && sharePair.dragged === insert.vertexId;
  const insertedId = shared && sharePair !== undefined ? sharePair.target : insert.vertexId;
  const body = insertedId === added.id ? added : createVertex(insertedId, added.coordinate);
  // 吸着で共有に変わった頂点は、後ろの錨でも **共有先の id** で入れる。共有先が後の年に動くときは、
  // 確定の最後の `followVertexTracksAcross` がその年から先の体を動いた座標に揃える（所有者の裁定
  // 2026-11-08: その年から先も一緒に動く。以前はその年から先を自分の id で持ち、またぐ錨を割っていた）。
  const seam: SeamInsertion = { vertex: body, coordinate: body.coordinate };
  const startIds: ReadonlySet<VertexId> = new Set([insert.startVertexId]);
  const endIds: ReadonlySet<VertexId> = new Set([insert.endVertexId]);
  // 既に入っている印はどちらの id でも「切ってある」と読む（二重に入れない・辺はまだ続いている）。
  const seamIds: ReadonlySet<VertexId> = new Set([insertedId, insert.vertexId]);
  // 辺の両端の、T の時点の座標（確定後の T の写しから引く。どの写しでも同じ id の体は同じ座標）。
  const endsAtT = edgeEndsAt(histories, insert.startVertexId, insert.endVertexId, movedVertices, anchorTime, calendar);
  // 頂点表に a・b の両方が無い錨には a–b の辺が無い（写しの頂点表は引く id を全部持つ。§5.31）。
  const mayHoldEdge = (store: VertexStore): boolean =>
    store.byId.has(insert.startVertexId) && store.byId.has(insert.endVertexId);
  // 判定は **輪（線）ごと**（再検証 重 2-2）。押した地物も対象に含める ―― 押した地物が
  // 同じ辺を 2 つの輪で引いている（隣り合う穴どうし）と、もう片方の輪にも入れる必要がある。
  // 押した輪は既に a・新・b と並んでいて a–b の辺を持たないので、二重には入らない。
  const withBody = (store: VertexStore, seam: SeamInsertion): VertexStore =>
    getVertex(store, seam.vertex.id) === undefined
      ? createVertexStore([...store.byId.values(), seam.vertex])
      : store;
  const insertInto = (
    features: readonly Feature[],
    store: VertexStore,
    seam: SeamInsertion,
  ): readonly Feature[] | null => {
    let changed = false;
    const next = features.map((f) => {
      if (!takes(f)) return f;
      const out = insertEdgeVertexIntoContainers(f, startIds, endIds, seamIds, seam, store);
      if (out !== f) changed = true;
      return out;
    });
    return changed ? next : null;
  };

  return histories.map((history) => {
    let series = history.series;
    // (1) T の時点で効いている錨（無ければ T に錨を立てる）。
    const resolution = resolveAt(series, anchorTime, calendar);
    if (
      resolution.kind === 'present' &&
      resolution.entry.anchor.snapshot.features.some(
        (f) => takes(f) && containersTakingEdgeVertex(f, startIds, endIds, seamIds),
      )
    ) {
      series = applyPastEdit(
        series,
        anchorTime,
        (effective): Anchor => {
          const effBase =
            effective.kind === 'present'
              ? effective.entry.anchor.snapshot
              : createAnchorSnapshot([], createVertexStore([]));
          const store = withBody(effBase.vertices, seam);
          const features = insertInto(effBase.features, store, seam) ?? effBase.features;
          return anchorFor(features, store, history.featureId, anchorTime);
        },
        calendar,
      );
    }
    // (2) **T より後ろの錨へも引き継ぐ**（再検証 重 2-1。共有頂点の移動を後ろの錨へ引き継ぐ
    // 増分 3 の決定 (2) と同じ考え方）。入れないと、隣どうしで錨の切れ目が違うとき、後ろの
    // 年で片方にだけ頂点がある T 字が残り、足した頂点を動かすとそこで境界が裂ける。
    // 古い順に歩き、**a と b がまだ続けて並ぶ輪**へ同じ頂点を入れる。決めるのは錨ごと（分けるの切り口の
    // 引き継ぎ `carrySplitIntoLaterAnchors` の (b) と同じ。B150 とその審査の指摘 1・2）:
    // - a と b が続く輪が 1 つも無い錨（隣がその辺を引かない・遠くへ移った・間に頂点を足した）は
    //   触らずに先へ進む。以前はここで打ち切っていたので、後の錨で元の辺に戻ると、終わりの無い
    //   押した地物とのあいだに T 字が残った。
    // - **a・b の座標が T の時点と違う錨には入れず、先へ進む**（端がその錨で動いている。元の座標に
    //   戻った錨にはまた入れる）。判定は分けるの切り口（「切り口がその錨の辺の上に乗るか」）と違う:
    //   辺に足した頂点は、ドラッグや吸着で辺の外に置かれることが普通にあるので、辺の上に乗るかで見ると、
    //   端が動いていない錨でも入らなくなる（審査の指摘 1。押した地物だけが隣の側へ膨らんだ）。端が
    //   T と同じ座標なら、T の時点と同じ並べ方で入れてよい（押した地物の後ろの錨も同じ判定で入るので、
    //   両側の境界は揃う）。端が動いた錨は、辺の延長上を動いただけでも入れない（押した地物も隣も同じ
    //   座標を持つので、両側とも入らず揃う）。
    // 入れる錨の形は、T の時点で足した（置いた）頂点がそのまま入った形になる（直す前と同じ）。
    series = carryIntoLaterAnchors(series, anchorTime, null, calendar, (snap) => {
      if (!mayHoldEdge(snap.vertices)) return null;
      if (!snap.features.some((f) => takes(f) && containersHaveEdge(f, startIds, endIds, seamIds))) {
        return null;
      }
      if (!edgeEndsUnmoved(snap.vertices, insert.startVertexId, insert.endVertexId, endsAtT)) return null;
      const store = withBody(snap.vertices, seam);
      const features = insertInto(snap.features, store, seam);
      return features === null ? null : createAnchorSnapshot(features, store);
    });
    return series === history.series ? history : { featureId: history.featureId, series };
  });
}

/**
 * 重なりのダイアログの削りで、削った面の頂点 `vertex` が優先した面の辺 a–b の途中に乗ったとき、その辺にも同じ
 * 頂点を入れて共有頂点にする（B198。所有者の答え 2026-11-23「根本の直しに進める」）。入れ方は辺に頂点を足す
 * 確定と同じ 1 本（{@link applyEdgeInsertToHistories}。T の時点の錨に入れ、端が動いていない後ろの錨へも引き継ぐ。
 * 同じ辺を引くほかの面情報 ―― 上位領域の直轄領など ―― にも入る）。**面情報だけに入れる**（線情報と面情報が頂点を
 * 共有する仕組みは外すと決まった。所有者の決定 2026-11-23）。
 *
 * 純関数。変化の無い履歴は同じ値を返す。
 */
export function insertVertexIntoAreaEdge(
  histories: readonly FeatureHistory[],
  edge: { readonly startVertexId: VertexId; readonly endVertexId: VertexId },
  vertex: Vertex,
  anchorTime: TimePoint,
  calendar: Calendar,
): FeatureHistory[] {
  return applyEdgeInsertToHistories(
    histories,
    { startVertexId: edge.startVertexId, endVertexId: edge.endVertexId, vertexId: vertex.id },
    undefined,
    [vertex],
    anchorTime,
    calendar,
    (f) => f.kind === FEATURE_KIND.Leaf,
  );
}

/** 辺の両端 a・b の、T の時点の座標（確定後の T の写しから引く。無ければ提案の頂点から。どちらにも無ければ undefined）。 */
function edgeEndsAt(
  histories: readonly FeatureHistory[],
  a: VertexId,
  b: VertexId,
  movedVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
): { readonly a: WorldCoordinate; readonly b: WorldCoordinate } | undefined {
  for (const history of histories) {
    const r = resolveAt(history.series, anchorTime, calendar);
    if (r.kind !== 'present') continue;
    const va = getVertex(r.entry.anchor.snapshot.vertices, a);
    const vb = getVertex(r.entry.anchor.snapshot.vertices, b);
    if (va !== undefined && vb !== undefined) return { a: va.coordinate, b: vb.coordinate };
  }
  const va = movedVertices.find((v) => v.id === a);
  const vb = movedVertices.find((v) => v.id === b);
  return va === undefined || vb === undefined ? undefined : { a: va.coordinate, b: vb.coordinate };
}

/** 頂点表 `store` での a・b の座標が、T の時点の座標と同じか（体が無い・T の座標が分からなければ偽）。 */
function edgeEndsUnmoved(
  store: VertexStore,
  a: VertexId,
  b: VertexId,
  endsAtT: { readonly a: WorldCoordinate; readonly b: WorldCoordinate } | undefined,
): boolean {
  if (endsAtT === undefined) return false;
  const va = getVertex(store, a);
  const vb = getVertex(store, b);
  return (
    va !== undefined &&
    vb !== undefined &&
    samePointAcrossSeam(va.coordinate, endsAtT.a) &&
    samePointAcrossSeam(vb.coordinate, endsAtT.b)
  );
}

/** {@link carryIntoLaterAnchors} の 1 錨ぶんの書き換えが「ここで打ち切る」と言うための印。 */
const STOP_CARRYING = Symbol('stop-carrying');

/**
 * **T より後ろの錨へ、同じ書き換えを古い順に引き継ぐ**歩き方（増分 8A の手直しで辺に足した
 * 頂点のために作り、統合の手直しで分割の切り口・頂点の付け替えにも使う。継ぎ目の検証 2-3）。
 *
 * - 開始が T より後ろ（`until` があればそれより前）の錨だけを、古い順に `rewrite` へ渡す。
 * - `rewrite` は新しい写し（書き換える）・`null`（この錨は変えずに次へ）・{@link STOP_CARRYING}
 *   （この錨から先へは持ち込まない ―― 記録された歴史でその辺・頂点が変わった）を返す。
 * - 錨の開始・終わり・id は変えない（写しだけ差し替える）。変化が無ければ同じ系列を返す。
 *
 * 純関数。
 */
function carryIntoLaterAnchors(
  series: AnchorSeries,
  anchorTime: TimePoint,
  until: TimePoint | null,
  calendar: Calendar,
  rewrite: (snapshot: AnchorSnapshot, entry: AnchorEntry) => AnchorSnapshot | null | typeof STOP_CARRYING,
): AnchorSeries {
  let carrying = true;
  const entries = series.entries.map((entry) => {
    if (!carrying) return entry;
    if (compareTime(entry.start, anchorTime, calendar) <= 0) return entry;
    if (until !== null && compareTime(entry.start, until, calendar) >= 0) {
      carrying = false;
      return entry;
    }
    const next = rewrite(entry.anchor.snapshot, entry);
    if (next === STOP_CARRYING) {
      carrying = false;
      return entry;
    }
    return next === null ? entry : withEntrySnapshot(entry, next);
  });
  return entries.some((e, i) => e !== series.entries[i]) ? { entries } : series;
}

/** 地物の輪・線のうち、a–b の辺（向きは問わない）をまだ持っているものがあるか。 */
function containersHaveEdge(
  feature: Feature,
  startIds: ReadonlySet<VertexId>,
  endIds: ReadonlySet<VertexId>,
  seamIds: ReadonlySet<VertexId>,
): boolean {
  return vertexIdLists(feature).some(
    ({ ids, closed }) => edgeIndexFor(ids, startIds, endIds, seamIds, closed) >= 0,
  );
}

/** a–b の辺を持ち、足す頂点をまだ引いていない輪・線があるか（＝入れる先がある）。 */
function containersTakingEdgeVertex(
  feature: Feature,
  startIds: ReadonlySet<VertexId>,
  endIds: ReadonlySet<VertexId>,
  seamIds: ReadonlySet<VertexId>,
): boolean {
  return vertexIdLists(feature).some(
    ({ ids, closed }) =>
      edgeIndexFor(ids, startIds, endIds, seamIds, closed) >= 0 &&
      !ids.some((id) => seamIds.has(id)),
  );
}

/**
 * 地物の輪・線のうち、a–b の辺を持ち、足す頂点をまだ引いていないものへ頂点を入れる
 * （輪ごとの判定。並べ方は {@link spliceSeamsAfter}）。何も入らなければ同じ値を返す。
 */
function insertEdgeVertexIntoContainers(
  feature: Feature,
  startIds: ReadonlySet<VertexId>,
  endIds: ReadonlySet<VertexId>,
  seamIds: ReadonlySet<VertexId>,
  seam: SeamInsertion,
  store: VertexStore,
): Feature {
  const spliced = (ids: readonly VertexId[], closed: boolean): VertexId[] | null => {
    if (ids.some((id) => seamIds.has(id))) return null; // 同じ輪に 2 度引かせない。
    const idx = edgeIndexFor(ids, startIds, endIds, seamIds, closed);
    return idx < 0 ? null : spliceSeamsAfter(ids, idx, [seam], store);
  };
  switch (feature.kind) {
    case FEATURE_KIND.Line: {
      const ids = spliced(feature.vertexIds, false);
      return ids === null ? feature : (withLineVertexIds(feature as LineFeature, ids) as Feature);
    }
    case FEATURE_KIND.Leaf: {
      const rings = (feature as LeafFeature).shape.rings;
      let changed = false;
      const nextRings: Ring[] = rings.map((ring) => {
        const ids = spliced(ring.vertexIds, true);
        if (ids === null) return ring;
        changed = true;
        return ring.kind === RING_KIND.Territory
          ? withTerritoryRingVertexIds(ring, ids)
          : withHoleRingVertexIds(ring, ids);
      });
      return changed
        ? (withLeafShape(feature as LeafFeature, createShape(nextRings)) as Feature)
        : feature;
    }
    default:
      return feature;
  }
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

/** 吸着で共有に変わる確定の、付け替えの組と行き先の体。 */
interface ShareLanding {
  readonly pair: { readonly dragged: VertexId; readonly target: VertexId };
  /** 吸着先の確定済みの体。全履歴でこの 1 つの座標に揃える（教訓 5.94）。 */
  readonly targetBody: Vertex;
  /** 掴んだ頂点を吸着先の座標へ置き直した、提案の頂点の一覧。 */
  readonly movedVertices: readonly Vertex[];
  /**
   * 掴んだ頂点が、確定の前からその年の記録にある頂点か（辺に足したばかりの頂点は、ほかの記録が引いていないので
   * 偽）。真なら吸着の書き置きを残す（B213）。
   */
  readonly draggedExisted: boolean;
}

/**
 * 共有の組から、付け替えの行き先を決める。吸着先の体はその時刻の確定済みの写しから引く
 * （写しに無ければ提案の座標で作る）。組が無い・自分自身なら undefined。
 *
 * **同じ輪・線が掴んだ頂点と吸着先を両方引いているなら投げる**（FR-32）。付け替えると同じ頂点が
 * 2 度並び、長さ 0 の辺ができる。候補の側（`slide-snap-neighbours.ts`）で外してあるので
 * ふつうは来ない。投げれば束ねが確定を断る（教訓 5.94。壊れた輪を記録しない）。
 */
function resolveShareLanding(
  root: DomainProject,
  snapshot: FeatureSnapshot,
  anchorTime: TimePoint,
  calendar: Calendar,
): ShareLanding | undefined {
  const pair = snapshot.sharePair;
  if (pair === undefined || pair.dragged === pair.target) return undefined;
  const { dragged, target } = pair;
  let held: Vertex | undefined;
  let draggedExisted = false;
  const assertKeepsContainers = (feature: Feature): void => {
    for (const { ids } of vertexIdLists(feature)) {
      if (ids.includes(dragged) && ids.includes(target)) {
        throw new Error(`share pair collapses a ring: ${dragged} -> ${target} in ${feature.id}`);
      }
    }
  };
  if (snapshot.feature !== undefined) assertKeepsContainers(snapshot.feature);
  for (const history of root.histories) {
    const resolution = resolveAt(history.series, anchorTime, calendar);
    if (resolution.kind !== 'present') continue;
    const { features, vertices } = resolution.entry.anchor.snapshot;
    for (const feature of features) assertKeepsContainers(feature);
    held ??= getVertex(vertices, target);
    draggedExisted ||= getVertex(vertices, dragged) !== undefined;
  }
  const draggedBody = snapshot.vertices.find((v) => v.id === dragged);
  const targetBody =
    held ?? (draggedBody === undefined ? undefined : createVertex(target, draggedBody.coordinate));
  if (targetBody === undefined) return undefined;
  return {
    pair,
    targetBody,
    movedVertices: snapshot.vertices.map((v) =>
      v.id === dragged ? createVertex(dragged, targetBody.coordinate) : v,
    ),
    draggedExisted,
  };
}

/**
 * 吸着の付け替えを **T より後ろの錨** へ引き継ぐ（B100。歩き方は分割と同じ
 * {@link carryIntoLaterAnchors}）。座標はすでに `applyVertexCarryForward` が配ってあるので、
 * ここでは id だけを付け替える。残すと、見かけは重なったまま後の年で共有が切れている。
 *
 * 歩き方は座標の引き継ぎ（`vertex-carry-forward.ts`）と揃える: 掴んだ頂点を持たない錨は「動いた」では
 * ないので触らず先へ進む。ここで打ち切ると、後の錨で引き直した面だけ同じ座標の別 id になり、見えないまま
 * 共有が切れる。打ち切る錨（記録された歴史を壊さない）: 座標が吸着先と違う（その年に本当に動いた。同じ点かは
 * 溶接と同じ量子化の鍵 `vertexCoordKey` で見る。日付変更線の手前で量子化すると 180 になる経度と -180 は同じ点）／
 * 同じ輪が吸着先も引いている（FR-32）。吸着先そのものが後の年に動くときは、ここでは止めない: 付け替えた
 * 先の体は吸着した時の座標のままにしておき、確定の最後の {@link followVertexTracksAcross} がその年から
 * 先を吸着先の動いた座標に揃える（所有者の裁定 2026-11-08: その年から先も一緒に動く）。
 *
 * 付け替えるのは `repoints` が選ぶ地物だけで、潰れ（FR-32）もその地物だけで見る。打ち切る条件を通ったうえで、
 * 選ぶ地物が掴んだ頂点を引いていない錨は、書き換えずに先へ進む。
 *
 * 純関数。変化の無い履歴は同じ値を返す。
 */
function carryShareIntoLaterAnchors(
  histories: readonly FeatureHistory[],
  snap: SnapRepoint,
  anchorTime: TimePoint,
  calendar: Calendar,
  repoints: (feature: Feature) => boolean,
): FeatureHistory[] {
  const { pair, targetBody } = snap;
  const { dragged, target } = pair;
  const remap = new Map([[dragged, target]]);
  const rewrite = (snapshot: AnchorSnapshot): AnchorSnapshot | null | typeof STOP_CARRYING => {
    const body = getVertex(snapshot.vertices, dragged);
    if (body === undefined) return null;
    if (vertexCoordKey(body.coordinate) !== vertexCoordKey(targetBody.coordinate)) return STOP_CARRYING;
    if (snapshot.features.some((f) => repoints(f) && collapsesOnRepoint(f, dragged, target))) return STOP_CARRYING;
    if (!snapshot.features.some((f) => repoints(f) && featureReferences(f, dragged))) return null;
    const features = snapshot.features.map((f) => (repoints(f) ? repointThroughRemap(f, remap) : f));
    return createAnchorSnapshot(features, remapVertexStore(snapshot.vertices, [targetBody], features));
  };
  return histories.map((history) => {
    const series = carryIntoLaterAnchors(history.series, anchorTime, null, calendar, rewrite);
    return series === history.series ? history : { featureId: history.featureId, series };
  });
}

/**
 * 頂点 1 つの、T より後ろの変化点 1 つ（`start` の年から、この id をこの座標で持つ）。座標が動いただけなら `id`
 * は前と同じ。別の頂点へ付け替えられた（吸着し直された）なら `id` が変わる。
 */
interface VertexMove {
  readonly start: TimePoint;
  readonly id: VertexId;
  readonly coordinate: WorldCoordinate;
}

/** 頂点 1 つの、T の時点の座標（`base`。id は表の鍵）と T より後ろの変化点（年の昇順。空ではない）。 */
interface VertexTrack {
  readonly base: WorldCoordinate;
  readonly moves: readonly VertexMove[];
}

/** 追っている頂点の、ある年の姿（その年に引くべき id と座標）。 */
interface VertexState {
  readonly id: VertexId;
  readonly coordinate: WorldCoordinate;
}

/**
 * `targets`（頂点 id → T の時点の座標）のそれぞれが **T より後ろのどれかの錨で本当に動く**（同じ id を
 * 別の座標で持つ）年と動いた先の座標、**別の頂点へ吸着し直される**年と吸着先の id・座標を、年の昇順に集める
 * （吸着先の「後の年の動き」の列。所有者の裁定 2026-11-08: 吸着した頂点は吸着先が後の年に動けばその年から先も
 * 一緒に動く。同日午後の答え: 吸着先が後の年に別の頂点へ吸着し直されてもついて行く）。吸着し直しの後は吸着先の
 * id を追う（その id がさらに動く・吸着し直されるのにも追う）。同じ座標のまま続く錨は変化点にならず、動かない
 * 頂点は結果に入らない。「頂点」で引いた吸着（G1）、追加の道具と分けるの新しい片（B154）、辺に足した頂点の吸着、
 * 重なりの板の溶接が、同じこの 1 本を使う（§5.44）。純粋。
 *
 * **吸着し直しは書き置き（`marks`。`domain/snap-mark.ts`）だけで読む**（B213。所有者の答え 2026-11-22、案 A）。
 * 書き置き「`at` の年に `from` を `to` へ吸着した」は、追っている頂点のその年の手前の id が `from` なら、その年から
 * `to` を、その年に `to` を引く記録の座標で持つ、と読む。同じ年の書き置きは確定の順にたどる（d→e のあとの e→f
 * なら f。隣り合う 2 頂点のそれぞれの吸着し直しは 1 つずつ）。行き着いた頂点をその年に引く記録が無い（吸着先が
 * 後で消えた）なら読まない（座標が決まらない）。以前は記録の形（前の錨に居た頂点が消え、同じ隣に別の頂点が入った）から推し量って
 * いたが、同じ形が描き直し・頂点の削除・板の削りからも生まれ、面地物を描いた順番で結果が変わった。
 *
 * 錨ごとに、頂点表と追っている id の小さいほうを歩く（分けた片のように頂点の多い地物でも、全部の錨の頂点表を
 * 1 度ずつ見るだけで済む）。整った記録では、同じ年に同じ id を持つ履歴はどれも同じ座標を持つ（読み込みの検査が
 * 食い違いを断る）ので、年ごとに 1 つの座標に決まる。渡すのは **確定の前の** 履歴（確定で付け替えた錨は吸着した
 * 時の座標を持つので、変化点を汚す）。
 */
function vertexTracksAfter(
  histories: readonly FeatureHistory[],
  marks: readonly SnapMark[],
  targets: ReadonlyMap<VertexId, WorldCoordinate>,
  anchorTime: TimePoint,
  calendar: Calendar,
): Map<VertexId, VertexTrack> {
  const out = new Map<VertexId, VertexTrack>();
  if (targets.size === 0) return out;
  // T より後ろの錨と書き置きを集め、年の昇順に並べる（同じ年は、錨は履歴の順、書き置きは確定の順。書き置きは
  // 年の昇順で持っているが、読み込んだファイルの並びは確かめていないので、ここでも安定に並べ直す）。
  const later: AnchorEntry[] = [];
  for (const history of histories) {
    for (const entry of history.series.entries) {
      if (compareTime(entry.start, anchorTime, calendar) > 0) later.push(entry);
    }
  }
  const laterMarks = marks
    .filter((m) => compareTime(m.at, anchorTime, calendar) > 0)
    .sort((a, b) => compareTime(a.at, b.at, calendar));
  if (later.length === 0 && laterMarks.length === 0) return out;
  later.sort((a, b) => compareTime(a.start, b.start, calendar));

  // 追っている頂点の今の姿（T の id → 今の id と座標）と、その逆引き（今の id → T の id の列。吸着し直しで 2 つの
  // 追っている頂点が同じ id に合流することがある）。
  const current = new Map<VertexId, VertexState>();
  const byCurrent = new Map<VertexId, VertexId[]>();
  const link = (id: VertexId, origin: VertexId): void => {
    const list = byCurrent.get(id);
    if (list === undefined) byCurrent.set(id, [origin]);
    else list.push(origin);
  };
  for (const [id, coordinate] of targets) {
    current.set(id, { id, coordinate });
    link(id, id);
  }
  const moves = new Map<VertexId, VertexMove[]>();
  const note = (origin: VertexId, move: VertexMove): void => {
    let list = moves.get(origin);
    if (list === undefined) {
      list = [];
      moves.set(origin, list);
    }
    list.push(move);
    const was = current.get(origin)!.id;
    current.set(origin, { id: move.id, coordinate: move.coordinate });
    if (was === move.id) return;
    const rest = (byCurrent.get(was) ?? []).filter((o) => o !== origin);
    if (rest.length === 0) byCurrent.delete(was);
    else byCurrent.set(was, rest);
    link(move.id, origin);
  };
  /** 頂点表が持つ、追っている頂点（T の id → 表にある今の id）。今の逆引きで見る。 */
  const heldIn = (store: VertexStore): Map<VertexId, VertexId> => {
    const held = new Map<VertexId, VertexId>();
    if (store.byId.size < byCurrent.size) {
      for (const v of store.byId.values()) {
        const origins = byCurrent.get(v.id);
        if (origins !== undefined) for (const origin of origins) held.set(origin, v.id);
      }
    } else {
      for (const [id, origins] of byCurrent) {
        if (getVertex(store, id) !== undefined) for (const origin of origins) held.set(origin, id);
      }
    }
    return held;
  };
  /**
   * `at` の年に `id` を引く記録の、その頂点の座標（その年に効いている錨の、地物が引いている体）。無ければ
   * undefined。書き置きが追っている頂点に当たったときだけ呼ぶ。
   */
  const citedBodyAt = (at: TimePoint, id: VertexId): WorldCoordinate | undefined => {
    for (const h of histories) {
      const r = resolveAt(h.series, at, calendar);
      if (r.kind !== 'present') continue;
      const { features, vertices } = r.entry.anchor.snapshot;
      const body = getVertex(vertices, id);
      if (body !== undefined && features.some((f) => referencedVertexIds(f).includes(id))) return body.coordinate;
    }
    return undefined;
  };

  let i = 0;
  let k = 0;
  while (i < later.length || k < laterMarks.length) {
    const nextEntry = later[i]?.start;
    const nextMark = laterMarks[k]?.at;
    const year =
      nextEntry === undefined
        ? nextMark!
        : nextMark === undefined || compareTime(nextEntry, nextMark, calendar) <= 0
          ? nextEntry
          : nextMark;
    // 1. 同じ id の座標の変化。
    while (i < later.length && compareTime(later[i]!.start, year, calendar) === 0) {
      const store = later[i]!.anchor.snapshot.vertices;
      i += 1;
      for (const [origin, id] of heldIn(store)) {
        const now = current.get(origin)!;
        const body = getVertex(store, id)!;
        // 表記の違い（180 と -180）も変化として書き留める。後を追う地物へ同じ表記の体を写し、同じ id の体の記録を
        // 年の中で揃える（`samePointAcrossSeam` で同じ点と読むと、追う側だけ古い表記に残る。B344）。
        if (now.id === id && !quantizedEqual(body.coordinate, now.coordinate)) {
          note(origin, { start: year, id, coordinate: body.coordinate });
        }
      }
    }
    // 2. 吸着し直し: この年の書き置きを確定の順にたどり（d→e のあとの e→f は f まで）、行き着いた id を、その年に
    //    その id を引く記録の座標で持つ。途中の id（e）はその年にはもう誰も引いていない。
    const reached = new Map<VertexId, VertexId>();
    while (k < laterMarks.length && compareTime(laterMarks[k]!.at, year, calendar) === 0) {
      const mark = laterMarks[k]!;
      k += 1;
      for (const origin of byCurrent.get(mark.from) ?? []) if (!reached.has(origin)) reached.set(origin, mark.to);
      for (const [origin, id] of reached) if (id === mark.from) reached.set(origin, mark.to);
    }
    for (const [origin, id] of reached) {
      if (id === current.get(origin)!.id) continue;
      const coordinate = citedBodyAt(year, id);
      if (coordinate !== undefined) note(origin, { start: year, id, coordinate });
    }
  }
  for (const [origin, list] of moves) {
    const base = targets.get(origin);
    if (base !== undefined && list.length > 0) out.set(origin, { base, moves: list });
  }
  return out;
}

/** 地物が引く頂点の並び（輪ごと・線・点）。{@link vertexIdLists} に点を足したもの。 */
function citationLists(feature: Feature): readonly EdgeBearingList[] {
  if (feature.kind === FEATURE_KIND.Point) return [{ ids: [(feature as PointFeature).vertexId], closed: false }];
  return vertexIdLists(feature);
}

/** その頂点が `at` の年に持つべき id と座標（`at` 以前の最後の変化点。無ければ T の id と座標）。 */
function trackStateAt(origin: VertexId, track: VertexTrack, at: TimePoint, calendar: Calendar): VertexState {
  let out: VertexState = { id: origin, coordinate: track.base };
  for (const move of track.moves) {
    if (compareTime(move.start, at, calendar) > 0) break;
    out = { id: move.id, coordinate: move.coordinate };
  }
  return out;
}

/**
 * その頂点が T から `at` の年までに持った id の列（T の id → 付け替え先の順。重複なし）。`at` より後に初めて
 * 現れる id は入れない（その id を別の吸着で先に引いている錨を、古い id へ巻き戻さないため。GPT の審査 4）。
 */
function trackIdsUntil(origin: VertexId, track: VertexTrack, at: TimePoint, calendar: Calendar): readonly VertexId[] {
  const ids: VertexId[] = [origin];
  for (const move of track.moves) {
    if (compareTime(move.start, at, calendar) > 0) break;
    if (!ids.includes(move.id)) ids.push(move.id);
  }
  return ids;
}

/**
 * 錨の写しを、`at` の年の後追いの姿に揃える（{@link followVertexTracksIn} の手順 1・2 の中身）。追っている頂点
 * ごとに、(a) その年の id と違う（付け替え前の）id を引いていれば、その id をその年の id に付け替えて体を
 * その年の座標で入れる（付け替えの確定 {@link applyVertexRemapToHistories}・{@link carryShareIntoLaterAnchors} が
 * 作る形と同じ。ただし同じ輪がその年の id も引いているなら潰れるので触らない＝FR-32、`carryShareIntoLaterAnchors`
 * の `collapses` と同じ）、(b) その年の id を違う座標で持っていれば体をその年の座標にする。
 * `citedOnly` なら、地物が引いていない（体だけ残っている）頂点は触らない。変えるものが無ければ null。
 */
function alignSnapshotToTracks(
  snap: AnchorSnapshot,
  tracks: ReadonlyMap<VertexId, VertexTrack>,
  at: TimePoint,
  calendar: Calendar,
  citedOnly: boolean,
): AnchorSnapshot | null {
  const remap = new Map<VertexId, VertexId>();
  const bodies = new Map<VertexId, Vertex>();
  let cited: Set<VertexId> | undefined;
  const isCited = (id: VertexId): boolean => {
    if (cited === undefined) {
      cited = new Set<VertexId>();
      for (const f of snap.features) for (const v of referencedVertexIds(f)) cited.add(v);
    }
    return cited.has(id);
  };
  const mapped = (id: VertexId): VertexId => remap.get(id) ?? id;
  for (const [origin, track] of tracks) {
    const want = trackStateAt(origin, track, at, calendar);
    const stale = trackIdsUntil(origin, track, at, calendar).find(
      (id) => id !== want.id && getVertex(snap.vertices, id) !== undefined,
    );
    if (stale !== undefined && isCited(stale)) {
      // 同じ並びがその年の id も引いている（ここまでの付け替えで引くようになったものも含む）なら、付け替えると
      // 潰れるので触らない（GPT の審査 1）。その場合でも、下でその年の id の体は揃える（GPT の審査 2）。
      const collapses = snap.features.some((f) =>
        citationLists(f).some(({ ids }) => ids.includes(stale) && ids.some((id) => mapped(id) === want.id)),
      );
      if (!collapses) {
        remap.set(stale, want.id);
        bodies.set(want.id, createVertex(want.id, want.coordinate));
        continue;
      }
    }
    const held = getVertex(snap.vertices, want.id);
    // 体の記録を揃える所なので、表記の違い（180 と -180）も違いとして写す（B344）。
    if (held === undefined || quantizedEqual(held.coordinate, want.coordinate)) continue;
    if (citedOnly && !isCited(want.id)) continue;
    bodies.set(want.id, createVertex(want.id, want.coordinate));
  }
  if (remap.size === 0 && bodies.size === 0) return null;
  const overlaid = overlayBodies(snap.vertices, [...bodies.values()]);
  if (remap.size === 0) return createAnchorSnapshot(snap.features, overlaid);
  const features = snap.features.map((f) => repointThroughRemap(f, remap));
  // 付け替えで引かれなくなった古い id の体は剪定する（付け替えの確定と同じ `remapVertexStore`）。
  return createAnchorSnapshot(features, remapVertexStore(overlaid, [], features));
}

/** 頂点表に `bodies` を重ねる（同じ id は `bodies` が勝つ）。 */
function overlayBodies(store: VertexStore, bodies: readonly Vertex[]): VertexStore {
  return createVertexStore([...store.byId.values(), ...bodies]);
}

/**
 * **吸着先と一緒に動く**（所有者の裁定 2026-11-08。G1・B154）: 1 本の系列が引いている頂点が、`tracks` の
 * とおりに T より後ろで動くなら、系列もその年からその座標で持つ。「先に吸着してから後の年に吸着先を
 * 動かした」ときに共有頂点の移動（FR-30 の連動）が作る記録と同じ形にする:
 *
 * 1. T より後ろに始まる錨がその頂点を持っていれば、体をその年の座標に揃える（錨の id・開始・終わりは
 *    変えない）。吸着先の移動の確定が後ろの錨へ座標を引き継ぐ（`applyVertexCarryForward`）のと同じ。
 *    吸着先がその年までに別の頂点へ付け替えられていれば、id も付け替え先に替える（付け替えの確定が後ろの
 *    錨へ付け替えを持ち込む `carryShareIntoLaterAnchors` と同じ）。
 * 2. 変化点の年ごとに、その年に効いている錨がその頂点を引いていて姿（id か体）が違えば、その年で錨を割り
 *    （その年に錨が始まっていれば書き換え）、先の片はその年の id と座標で持つ。吸着先の移動の確定がその年に
 *    その id を引く全履歴へ錨を挿す（`applyMovedVerticesToHistories`）・付け替えの確定がその年に挿す
 *    （`applyVertexRemapToHistories`）のと同じ。錨の id は同じ `deriveAnchorId`。
 *
 * その頂点を引かない錨（吸着した地物自身が後の錨でその頂点を自分で別の位置に置いた＝付け替えが
 * {@link carryShareIntoLaterAnchors} で止まった先）は触らない。吸着先が後の年に終わる・消えるのは変化点に
 * ならず、最後の座標のまま続く（先に吸着していた場合と同じ）。一緒に動いた結果の重なり・自己交差は、
 * 確定の検査（重なりの板・形の関門）が見る。純粋。変化が無ければ同じ系列を返す。中身は
 * {@link alignSnapshotToTracks}。
 */
function followVertexTracksIn(
  series: AnchorSeries,
  featureId: FeatureId,
  tracks: ReadonlyMap<VertexId, VertexTrack>,
  anchorTime: TimePoint,
  calendar: Calendar,
): AnchorSeries {
  if (tracks.size === 0) return series;
  let out = series;
  // 1. 既にある後ろの錨を、その年の姿（id と座標）に揃える。
  const entries = series.entries.map((entry) => {
    if (compareTime(entry.start, anchorTime, calendar) <= 0) return entry;
    const aligned = alignSnapshotToTracks(entry.anchor.snapshot, tracks, entry.start, calendar, false);
    return aligned === null ? entry : withEntrySnapshot(entry, aligned);
  });
  if (entries.some((e, i) => e !== series.entries[i])) out = { entries };
  // 2. 変化点の年で割る（年の昇順。早い年の片を後の年が引き継ぐ）。
  const years: TimePoint[] = [];
  for (const track of tracks.values()) for (const move of track.moves) years.push(move.start);
  years.sort((a, b) => compareTime(a, b, calendar));
  let previous: TimePoint | undefined;
  for (const year of years) {
    if (previous !== undefined && compareTime(previous, year, calendar) === 0) continue;
    previous = year;
    const at = resolveAt(out, year, calendar);
    if (at.kind !== 'present') continue;
    if (alignSnapshotToTracks(at.entry.anchor.snapshot, tracks, year, calendar, true) === null) continue;
    out = applyPastEdit(
      out,
      year,
      (effective): Anchor => {
        const base =
          effective.kind === 'present'
            ? effective.entry.anchor.snapshot
            : createAnchorSnapshot([], createVertexStore([]));
        const aligned = alignSnapshotToTracks(base, tracks, year, calendar, true) ?? base;
        return anchorFor(aligned.features, aligned.vertices, featureId, year);
      },
      calendar,
    );
  }
  return out;
}

/**
 * {@link followVertexTracksIn} を、**この確定で変わった履歴** に掛ける（`original` は確定前の根の履歴。
 * 同一性で判別するので、吸着先の面や無関係の履歴には触らない）。吸着した地物と、掴んだ頂点を共有していて
 * 付け替えられた隣が対象になる。
 */
function followVertexTracksAcross(
  original: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  tracks: ReadonlyMap<VertexId, VertexTrack>,
  anchorTime: TimePoint,
  calendar: Calendar,
): FeatureHistory[] {
  if (tracks.size === 0) return [...after];
  const before = new Map(original.map((h) => [h.featureId, h]));
  return after.map((history) => {
    if (before.get(history.featureId) === history) return history;
    const series = followVertexTracksIn(history.series, history.featureId, tracks, anchorTime, calendar);
    return series === history.series ? history : { featureId: history.featureId, series };
  });
}

/** 移動前の体を、いま効いている頂点表から引く（引けない id は入れない）。 */
function beforeBodiesOf(
  store: VertexStore | null,
  movedVertices: readonly Vertex[],
): ReadonlyMap<VertexId, WorldCoordinate> {
  const out = new Map<VertexId, WorldCoordinate>();
  if (store === null) return out;
  for (const v of movedVertices) {
    const held = getVertex(store, v.id);
    if (held !== undefined) out.set(v.id, held.coordinate);
  }
  return out;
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
  const carries = limitCarriesAcrossHistories(
    root.histories.map((h) => h.series),
    anchorTime,
    movedVertexCarries(
      snapshot.vertices,
      isAggregateMove(snapshot)
        ? beforeBodiesAcrossHistories(root.histories, snapshot.vertices, anchorTime, calendar)
        : beforeBodiesOf(
            effectiveBefore.kind === 'present' ? effectiveBefore.entry.anchor.snapshot.vertices : null,
            snapshot.vertices,
          ),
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
): FeatureHistory[] {
  if (movedVertices.length === 0) return [...histories];
  const movedIds = new Set<VertexId>(movedVertices.map((v) => v.id));
  return histories.map((history, i) => {
    if (i === skipIndex) return history;
    const resolution = resolveAt(history.series, anchorTime, calendar);
    if (resolution.kind !== 'present') return history;
    const base = resolution.entry.anchor.snapshot;
    // A5 perf (same equivalence as applyVertexRemapToHistories.citesRemapped): the
    // decision is refs(f) ∩ movedIds ≠ ∅. Walk each feature's own vertex ids ONCE and
    // test each against the movedIds Set in O(1), instead of spreading [...movedIds] per
    // feature and scanning it with a per-id featureReferences (O(V)) walk. A single-vertex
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
    const applicable = movedVertices.filter(
      (v) => cited.has(v.id) || getVertex(base.vertices, v.id) !== undefined,
    );

    const updatedSeries = applyPastEdit(
      history.series,
      anchorTime,
      (effective): Anchor => {
        const effBase =
          effective.kind === 'present'
            ? effective.entry.anchor.snapshot
            : createAnchorSnapshot([], createVertexStore([]));
        // Overlay the moved bodies last so they win the merge for shared ids; every
        // other vertex body rides along unchanged.
        const store = createVertexStore([...effBase.vertices.byId.values(), ...applicable]);
        return anchorFor(effBase.features, store, history.featureId, anchorTime);
      },
      calendar,
    );
    return { featureId: history.featureId, series: updatedSeries };
  });
}

// --- snap → share write-back (FR-31 / FR-32, U24 sharePair → U11) -----------

/**
 * Apply a decided share pair (受け入れ基準12 / FR-31) to the just-edited anchor
 * snapshot: every shape reference to the dragged vertex id is repointed to the
 * target id across ALL features in the snapshot, so the two coincident vertices
 * collapse to ONE shared id (single-source-of-truth, R6 / shared-vertex.ts §4.2).
 *
 * WHY HERE (not only as a separate U11 host call): `applyEditProposal` is the
 * keystone that turns the indivisible proposal into project state, and U24's
 * `confirmRelease` already forwards the decided pair in the proposal. Without
 * repointing here the dragged vertex stays a DISTINCT id at the same coordinate
 * (the bug): a later move of the partner tears the boundary apart. Doing the
 * repoint at apply makes the share part of the SAME indivisible edit (FR-59 /
 * 教訓5.20) so it undoes/redoes as one unit.
 *
 * The target's coordinate is canonical (the candidate's body is discarded — exactly
 * shared-vertex.ts shareVertices semantics). {@link resolveShareLanding} found that body;
 * this function stores it under the TARGET id when it is absent from this anchor's store
 * (the target lives in a sibling history), so the snapshot never holds a dangling
 * reference (no-dangling-refs, 教訓5.31), and prunes the now-orphaned dragged body.
 * This covers the edited anchor only; neighbours citing the dragged id are repointed by
 * the caller (B100).
 *
 * Pure — returns the new feature list + vertex store; never mutates the inputs.
 */
function applySharePair(
  features: readonly Feature[],
  vertices: VertexStore,
  sharePair: { readonly dragged: VertexId; readonly target: VertexId },
  targetBody: Vertex,
): { readonly features: readonly Feature[]; readonly vertices: VertexStore } {
  const { dragged, target } = sharePair;

  const repointed = features.map((f) => repointFeatureVertex(f, dragged, target));
  const stillReferencesDragged = repointed.some((f) => featureReferences(f, dragged));

  // The target's confirmed body, when THIS anchor store does not hold it yet (single
  // source of truth, R6): never the release position, which would fork the id's body.
  let store = vertices;
  if (getVertex(store, target) === undefined) {
    const byId = new Map(store.byId);
    byId.set(target, targetBody);
    store = { byId };
  }
  // Prune the orphaned dragged body (it is no longer referenced after repointing).
  if (!stillReferencesDragged && getVertex(store, dragged) !== undefined) {
    const byId = new Map(store.byId);
    byId.delete(dragged);
    store = { byId };
  }
  return { features: repointed, vertices: store };
}

/** Repoint every citation of `fromId` to `toId` in a single feature. Pure. */
function repointFeatureVertex(feature: Feature, fromId: VertexId, toId: VertexId): Feature {
  switch (feature.kind) {
    case FEATURE_KIND.Point:
      return feature.vertexId === fromId
        ? (withPointVertexId(feature as PointFeature, toId) as Feature)
        : feature;
    case FEATURE_KIND.Line: {
      if (!feature.vertexIds.includes(fromId)) return feature;
      const ids = feature.vertexIds.map((id) => (id === fromId ? toId : id));
      return withLineVertexIds(feature as LineFeature, ids) as Feature;
    }
    case FEATURE_KIND.Leaf: {
      const rings = (feature as LeafFeature).shape.rings;
      if (!rings.some((r) => r.vertexIds.includes(fromId))) return feature;
      const nextRings = rings.map((ring) => repointRingVertex(ring, fromId, toId));
      return withLeafShape(feature as LeafFeature, createShape(nextRings)) as Feature;
    }
    case FEATURE_KIND.Aggregate:
      return feature; // aggregates cite no vertices (FR-35).
    default:
      return feature;
  }
}

/** Repoint a single ring's vertex id list (preserving kind + parent). Pure. */
function repointRingVertex(ring: Ring, fromId: VertexId, toId: VertexId): Ring {
  if (!ring.vertexIds.includes(fromId)) return ring;
  const ids = ring.vertexIds.map((id) => (id === fromId ? toId : id));
  return ring.kind === RING_KIND.Territory
    ? withTerritoryRingVertexIds(ring, ids)
    : withHoleRingVertexIds(ring, ids);
}

/** True iff a feature cites `vertexId` anywhere (point / line / ring). Pure. */
function featureReferences(feature: Feature, vertexId: VertexId): boolean {
  switch (feature.kind) {
    case FEATURE_KIND.Point:
      return feature.vertexId === vertexId;
    case FEATURE_KIND.Line:
      return feature.vertexIds.includes(vertexId);
    case FEATURE_KIND.Leaf:
      return feature.shape.rings.some((r) => r.vertexIds.includes(vertexId));
    case FEATURE_KIND.Aggregate:
      return false;
    default:
      return false;
  }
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

/**
 * Build the effective snapshot's feature list after an edit: replace the touched
 * feature with its after-state when present; remove it when the snapshot is a
 * deletion (no surviving feature); append it when (defensively) the base snapshot
 * did not already contain it. Pure — returns a new array.
 */
function computeEditedFeatures(
  baseFeatures: readonly Feature[],
  featureId: FeatureId,
  after: Feature | undefined,
): readonly Feature[] {
  if (after === undefined) {
    // Deletion: drop the touched feature, keep every sibling.
    return baseFeatures.filter((f) => f.id !== featureId);
  }
  return baseFeatures.some((f) => f.id === featureId)
    ? baseFeatures.map((f) => (f.id === featureId ? after : f))
    : [...baseFeatures, after];
}

/** Defensive leaf synthesis when no inheritor history exists (should not occur). */
function synthesiseInheritorLeaf(
  inheritorId: FeatureId,
  snapshot: SplitSnapshot,
): LeafFeature {
  // Reuse the new feature's attributes/color as a placeholder carrier; the only
  // load-bearing field is the inheritor shape + id. This path is unreachable for
  // a real loaded feature; it exists so the op never throws on a degenerate root.
  return withLeafShape(
    { ...snapshot.newFeature, id: inheritorId },
    snapshot.inheritorShape,
  );
}
