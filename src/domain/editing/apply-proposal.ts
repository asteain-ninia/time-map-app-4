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
import { colorInfoEqual, type ColorInfo } from '../attributes';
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
import { mergeResultEndAt } from '../merge/result-period';
import type { AffiliationProposal } from '../affiliation/proposal';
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
  cutDirectDomainsOf,
  cutSeries,
  editFeatureInterval,
  emptyAggregateIntervals,
  endEmptiedTails,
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
import { MSG_SPLIT_OPERATION_NAME } from '../knife/messages';
import type { SplitSharedEdgeCut, SplitSnapshot } from '../knife/proposal';
import { liesMidEdge } from '../knife/split-geometry';
import { MSG_DRILL_OPERATION_NAME } from '../drill/messages';
import type { DrillSnapshot } from '../drill/proposal';
import type { VertexRemap } from '../shared-vertex';
import type { WorldCoordinate } from '../coordinate';
import { samePointAcrossSeam } from '../geo/seam';
import { quantizedEqual } from '../geometry/index';
import type { FeatureSnapshot } from './edit-flow';
import { vertexMovesFrom } from './edge-insert-guards';
import {
  LEFTOVER,
  NOT_APPLIED,
  edgeIndexFor,
  insertCollinearVertex,
  renameVertexAtSamePoint,
  repointThroughRemap,
  spliceSeamsAfter,
  vertexIdLists,
  type CollinearEdge,
  type EdgeBearingList,
  type SeamInsertion,
  type VertexRename,
} from './shape-neutral-vertex';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import {
  appendSnapMark,
  followsOverwrittenSnap,
  nameAfterMark,
  renameInSnapMarks,
  snapMarkApplies,
  type SnapMark,
  type TrackedName,
} from '../snap-mark';
import { vertexCoordKey } from '../vertex-weld';
import {
  collectRawIds,
  directDomainToReuse,
  entryEffectiveEnd,
  tryMaterializeDirectDomainOverTime,
} from '../promotion/materialize-over-time';

// --- deterministic anchor id (repeatable purity) ----------------------------

import { deriveAnchorId } from '../anchor-id';
import { findHistoryContainingIn, findHistoryIn, snapshotAtTimeContains } from './containing-history';
import { seriesCarriesOwner, withoutOwnerlessHistory } from './ownerless-history';
import {
  dropSharedCollinearVertices,
  planSharedCollinearDelete,
  releaseCollinearVertices,
} from './shared-vertex-delete';
import {
  directDomainParentsIn,
  markDirectDomainEdits,
  releaseMovedDirectDomains,
  syncDirectDomainLooks,
} from '../promotion/direct-domain-follow';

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
 * `featureId` の歴史のうち、`anchorTime` に効いている錨がその地物を載せているものを引く（確定が書く先）。記録の置き場は
 * 自分の歴史の錨の 1 通り（B58。開くときに揃い、どの確定もほかの地物の歴史の錨へ書かない）なので、見るのは
 * `featureId` を持ち主とする歴史だけ。
 *
 * TIME-CORRECTNESS (Codex U44 true-positive, duplicate-owner histories): the lookup
 * MUST return the history that actually carries the feature AT `anchorTime`, not merely
 * the first history keyed by the id. If a project (corrupt / hand-edited / legacy file)
 * holds two histories for the same featureId over DISJOINT periods, an edit at the later
 * period must land in the later history — never blindly in the first (earlier) one. So:
 *   1. Prefer an own-keyed history that is EFFECTIVE-CONTAINING at the time (common case:
 *      a single owner history that spans the edit time → returned immediately).
 *   2. Otherwise scan the other own-keyed histories (duplicate owners) for one whose
 *      effective snapshot contains the feature at the time.
 *   3. Only if none is effective-containing fall back to the first own-keyed history (so
 *      an edit at a time the feature is absent everywhere still has a defined target — the
 *      orchestrator's checkTime gate normally rejects this, and applyPastEdit then inserts
 *      a fresh anchor in that owner's series rather than throwing).
 * Returns the first match within each tier. Pure.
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
 * 同じ id・同じ体のまま辺の途中へ入れる（B324 の C-3。分割の切り口を隣の辺へ入れる {@link insertSharedEdgeCutsOverTime}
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
  // （両側の隣が同じ座標に別の id の頂点を持つ形。B291 や、穴の縁を共有頂点にする前（B281）に穴あけした記録で
  // 実際にできる。審査の指摘）。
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

// --- split / drill: 形を変える地物の自分の歴史 ---------------------------------

/**
 * 分割・穴あけで形を変える地物 `featureId` の **自分の歴史** の、`at` の錨だけを `reshape` で書き換えた歴史の並び
 * （B58-4b。記録の置き場は自分の歴史の錨の 1 通り。技術方針 §6.15）。`pool` は確定の頂点の体の全部で、書いた錨には
 * その錨の地物が引くものだけを残す。純粋。
 *
 * - `at` に `featureId` が居なければ undefined（何も書かない）。確定の口（`applyProposal`）は時刻の関門
 *   （`ui/consistency-binding.ts` の `checkTimeOverExisting`）より前に試しの確定を作るので、その年に居ない地物を
 *   分ける提案もここへ来る。ここで投げると、関門の「その年には居ない」の断りが「内部エラー」の断りに変わる。
 *   居ない地物の形を作って足す枝は持たない（試しの確定は関門が捨て、確定まで進まない）。
 * - 書く先は {@link findHistoryContainingIn} が引く `featureId` 自身の歴史だけ。ファイルを開くときに記録は自分の歴史の
 *   錨へ揃い、どの確定もほかの地物の歴史の錨へ書かない（`ui/own-series-after-commits.property.test.tsx`）。
 */
function reshapeInOwnHistory(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  reshape: (feature: Feature) => Feature,
  pool: readonly Vertex[],
  calendar: Calendar,
): FeatureHistory[] | undefined {
  const found = findHistoryContainingIn(histories, featureId, at, calendar);
  if (found === undefined || !snapshotAtTimeContains(found.history, featureId, at, calendar)) return undefined;
  const series = applyPastEdit(
    found.history.series,
    at,
    (effective) => {
      // その年に効いている錨の写しから、形を変える地物だけを差し替える。写しは 1 つの単位で置き換える（FR-59）。
      const base = effective.kind === 'present' ? effective.entry.anchor.snapshot : undefined;
      const before = base?.features.find((f) => f.id === featureId);
      if (base === undefined || before === undefined) {
        // 上で、この歴史が `at` にこの地物を載せていることを確かめてある。
        throw new Error(`U44: ${idToString(featureId)} vanished from its own history at the edit time`);
      }
      const after = reshape(before);
      const features = base.features.map((f) => (f.id === featureId ? after : f));
      // 書いた写しの地物が引く頂点だけを残す。`pool` は確定の頂点の全部で、新しくできた地物だけが引く頂点も入って
      // いる。全部を焼き込むと、その頂点の写しが残り、後で新しくできた地物の側だけを動かしたときに食い違い、開くと
      // 同じ頂点の座標の食い違いと言われる（第11波 データ整合 HIGH #1・#2。新しくできた地物の側と対称の剪定）。
      // 切り口・外周の共有の頂点は書き換えた形も引くので残り、両側が同じ体を持つ。
      const vertices = pruneVertexStore(createVertexStore([...base.vertices.byId.values(), ...pool]), features);
      return anchorFor(features, vertices, featureId, at);
    },
    calendar,
  );
  return histories.map((h, i) => (i === found.index ? { featureId, series } : h));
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
 * 手順は穴あけと同じ 1 本（{@link applyCarve}）。その年に継ぐ地物が居なければ `root` をそのまま返す。
 */
export function applySplitProposal(
  root: DomainProject,
  proposal: EditProposal<SplitSnapshot>,
  calendar: Calendar,
): DomainProject {
  const { snapshot, anchorTime } = proposal;
  return applyCarve(
    root,
    {
      inheritorFeatureId: snapshot.inheritorFeatureId,
      reshape: (feature) => applyInheritorShape(feature, snapshot),
      newFeatures: snapshot.newFeatures ?? [snapshot.newFeature],
      vertices: snapshot.vertices,
      vertexRemap: snapshot.vertexRemap,
      sharedEdgeCuts: snapshot.sharedEdgeCuts,
      operation: MSG_SPLIT_OPERATION_NAME,
    },
    anchorTime,
    calendar,
  );
}

/**
 * **分割・穴あけの確定の材料**（{@link applyCarve}）。どちらも、1 つの面情報の形を変え（同じ地物のまま続く側。
 * 分割の継承先・穴をあけた元の地物）、同じ年に新しい地物を作る。2 つの形は 1 つの頂点の表から組んであり
 * （`piece-vertices.ts`）、境の線（分割の切り口・穴あけの穴の縁）の頂点は両方が同じ id で引く。
 */
interface CarveSnapshot {
  /** 同じ地物のまま続く側（分割の継承先・穴をあけた元の地物）。 */
  readonly inheritorFeatureId: FeatureId;
  /** 続く側の地物の、その年の形を作り替える。面情報でなければ投げる。 */
  readonly reshape: (feature: Feature) => Feature;
  /** 新しくできる地物（分割は片の数だけ、穴あけは 1 つ）。 */
  readonly newFeatures: readonly LeafFeature[];
  /** 2 つの側の形が引く頂点の体の全部。 */
  readonly vertices: readonly Vertex[];
  /** 旧→新の頂点の対応表（隣の面情報の参照を付け替える。FR-95）。 */
  readonly vertexRemap: VertexRemap;
  /** 元の辺の途中にできた頂点（その辺を共有する隣の面情報の辺にも入れる。FR-95）。 */
  readonly sharedEdgeCuts: readonly SplitSharedEdgeCut[];
  /** 断りの文に入れる操作の名前（分割・穴あけ）。 */
  readonly operation: string;
}

/**
 * **分割・穴あけの確定**（どちらも通る 1 本。教訓 §5.44）。続く側の地物は同じ地物のまま、その年の形だけを変え
 * （自分の歴史の錨にだけ書く。{@link reshapeInOwnHistory}）、新しくできる地物は同じ年に始まる自分の歴史を持つ。
 * 隣の面情報との共有のうち、辺の途中の頂点（切り口）は、その辺を引き切り口が辺の上に乗る全部の年の歴史の錨へ、錨を挿さずに
 * 入れる（B368）。頂点の id を作り直すのは、新しくできた地物が引く角のうち使い回せないものだけで（
 * {@link keepOriginalVertexIds}）、その付け替えも、同じ座標で角を引く全部の年の歴史の錨へ、錨を挿さずに入れる。純粋。
 *
 * その年に続く側の地物が居なければ `root` をそのまま返す（確定は時刻の関門が断る）。
 */
function applyCarve(
  root: DomainProject,
  proposed: CarveSnapshot,
  anchorTime: TimePoint,
  calendar: Calendar,
): DomainProject {
  const snapshot = keepOriginalVertexIds(root, proposed, anchorTime, calendar);
  const vertices: readonly Vertex[] = snapshot.vertices;
  const vertexStore = createVertexStore(vertices);

  // 0. **切り口（元の辺の途中にできた頂点）を、その辺を引き切り口が辺の上に乗る全部の歴史の錨へ、錨を挿さずに入れる**
  // （FR-95・B368。所有者の答え 2026-12-11「歴史の錨を増やさない」）。隣だけでなく、元の地物（継承先）の前の錨と
  // 後ろの錨にも入れる。隣の前の錨にだけ入れると、元の地物の辺の途中に隣の頂点が乗る（計画 §2.1）。分ける前の
  // 記録に当てるので、どの錨も元の id で辺を引き、T の時点の辺は元の地物が必ず持つ。手順 1 は、入った後の写しから
  // 継承先の T の錨を作る。
  // 前の年へ入れるとその年に新しい重なりができる辺（`atAnchorOnly`）は、ここでは入れず、手順 4・5 で押した年（T）に
  // 錨を立てる今までの書き方にする（進め役の仮決定 2026-12-11。部品の `NOT_APPLIED.EarlierOverlap`）。前の年に前の版に
  // 無い T 字ができる辺も同じ（`NOT_APPLIED.EarlierTJunction`）。
  const { histories: seamed, atAnchorOnly } = insertSharedEdgeCutsOverTime(
    root.histories,
    snapshot,
    vertices,
    anchorTime,
    calendar,
  );

  // 0b. **新しくできた地物も引く角の付け替えを、同じ座標でその角を引く全部の年の歴史の錨へ、錨を挿さずに入れる**（B368 の
  // S6）。吸着したことの記録も、年ごとの呼び名に揃える。前の年へ入れられない組と、T だけを付け替えてもほかの地物の歴史の
  // 錨が増えない組（どちらも `remapAtAnchorOnly`）は、ここでは付け替えず、手順 3・5 の今までの書き方にする。
  const {
    histories: cornered,
    snapMarks,
    atAnchorOnly: remapAtAnchorOnly,
  } = renameCornersOverTime(seamed, root.snapMarks, snapshot, vertices, anchorTime, calendar);

  // 1. Inheritor: update its shape at the anchor time (identity continues), in the
  // inheritor's OWN history only ({@link reshapeInOwnHistory}). 継ぐ地物がその年に居なければ何も書かずに返す
  // （確定は時刻の関門が断る）。
  const reshaped = reshapeInOwnHistory(
    cornered,
    snapshot.inheritorFeatureId,
    anchorTime,
    snapshot.reshape,
    vertices,
    calendar,
  );
  if (reshaped === undefined) return root;
  let histories: FeatureHistory[] = reshaped;

  // 2. Non-inherited side(s): a brand-new feature history PER piece, all at the same
  // anchor time. HB3-5/19 n-way: a k+1-piece split commits k new features as ONE
  // indivisible undo unit alongside the inheritor update (FR-94 generalized). For a
  // plain 2-piece split `newFeatures` has length 1 (identical to the old single-feature
  // path). Each is appended, or defensively replaced if its id already exists.
  // **新しくできた地物は、分けた年の 1 本の錨だけを持ち、終わりを持たない**（B77。所有者の答え 2026-12-11）。元の
  // 地物に終わりがあっても写さない。終わりを持つのは、元の形を受け継ぐ側（元と同じ地物）だけ。
  for (const nf of snapshot.newFeatures) {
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
    // 吸着と同じ）。動きの列は **分ける前の** 記録から採る（{@link vertexTracksAfter} の約束）。穴あけで新しく
    // できた地物が、範囲に重なった元の外周の角を使い回したときも同じ。
    const newHistory: FeatureHistory = {
      featureId: nf.id,
      series: followReusedVertices(
        singleAnchorSeries(newAnchor, anchorTime),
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

  // 3. 共有頂点継続 (FR-95 / U11 transferSharing): 手順 0b で付け替えなかった組を、T に効いている全部の記録で付け替える
  // （今までの書き方。T より前から続く記録には T の錨が立つ）。付け替えないと、新しい id を引く 2 つの地物と、元の id を
  // 引く隣の共有が切れ、後で動かしたときに境が裂ける。
  histories = applyVertexRemapToHistories(histories, remapAtAnchorOnly, vertices, anchorTime, calendar);

  // 4. 手順 0 で入れなかった辺（`atAnchorOnly`）の切り口を、T の時点で効いている隣の錨へ入れる（今までの書き方。
  // 隣の T を覆う錨が T より前から効いていれば、T に錨が立つ）。
  histories = insertSeamsAtAnchor(histories, atAnchorOnly, snapshot, anchorTime, calendar);

  // 5. **手順 3 の付け替えと手順 4 の切り口を、T より後ろの錨へも引き継ぐ**（統合 8A〜8D の継ぎ目の検証 2-3）。上の 3・4 は
  // T の時点で効いている錨しか触らないので、隣が分けた年より後ろに錨を持つと、そこで共有が切れる。区切りを置かず、隣と
  // 継承先の後ろの錨の全部へ持ち込む（B278 とその審査。元の地物の終わりでも戻さない。新しくできた地物は終わりを持たず
  // （B77）、その先も新しい id と切り口を引き続ける）。
  histories = carrySplitIntoLaterAnchors(
    histories,
    snapshot,
    remapAtAnchorOnly,
    atAnchorOnly,
    vertices,
    anchorTime,
    calendar,
  );

  // 6. 手順 0b で揃えた、吸着したことの記録を載せる。
  const renamed: DomainProject =
    snapMarks === root.snapMarks || snapMarks === undefined
      ? withHistories(root, histories)
      : { ...withHistories(root, histories), snapMarks };

  // 7. 新しい片の上位領域の子の並びを揃える（F7）。
  const synced = syncParentsOfNewFeatures(renamed, snapshot.newFeatures, calendar);

  // 8. **上位領域が後の年に形を持つ末端へ戻る記録を持つなら、その記録を集約地物 ＋ 直轄領に作り替える**（FR-37）。
  // 新しくできた地物は終わりを持たない（B77）ので、元の地物が終わった後の年にも上位領域の下位領域として居る。
  // 上位領域がその年に末端として続く形（下位領域が全部終わった年より後へ終了年を延ばした国など。B74）では、
  // 作り替えないと「形を持ったまま下位領域を持つ末端」が残り、開き直すと修復を聞かれる。作り替えは、所属変更と
  // 合体（結合）の「後の年に末端へ戻る行き先」と同じ 1 本（{@link materializeDestinationDirectDomain}）。直轄領は、
  // 末端の形から新しくできた地物のぶんを引いた残り。形から直轄領を作れなければ、同じ断りで確定させない。
  const parentIds = new Set<FeatureId>();
  for (const nf of snapshot.newFeatures) if (nf.parentId !== undefined) parentIds.add(nf.parentId);
  let settled: readonly FeatureHistory[] = synced.histories;
  let avoidIds: ReadonlySet<string> | undefined;
  const newIds = new Set<FeatureId>(snapshot.newFeatures.map((f) => f.id));
  for (const parentId of parentIds) {
    if (!revertsToLeafFrom(settled, parentId, anchorTime, calendar)) continue;
    // 採番は、編集の前の id も、この確定で作った id も避ける。
    avoidIds ??= new Set<string>([...collectRawIds(root), ...collectRawIds(synced)]);
    settled = materializeDestinationDirectDomain(root, settled, parentId, newIds, anchorTime, calendar, {
      promoted: false,
      avoidIds,
      operation: snapshot.operation,
      newFeatureStays: true,
    });
  }
  return settled === synced.histories ? synced : withHistories(synced, settled);
}

/**
 * **新しくできた地物が引かない角は、元の頂点の id を使い続ける**（B368 の S6）。確定の材料は、T より後ろの錨に出てくる
 * 元の頂点を新しい id に作り直す（`vertex-reuse.ts` の安全側の決まり）。この決まりが守るのは、新しくできた地物が元の
 * 頂点の id を引いて、後の年に同じ id の体が 2 つの座標で並ぶ形である。続く側の地物だけが引く角では起きない（続く側の
 * 地物は前からその頂点を引いていて、後の年の記録も自分のもの）。作り直すと、隣の面情報と後の年の歴史の錨と吸着した
 * ことの記録の全部を新しい id へ付け替えることになり、隣に歴史の錨が増える。だから元の id に戻す。隣も、後の年の錨も、
 * 前の年に吸着した地物も、何も書き換えない。
 *
 * 戻すのは、新しい id を新しくできた地物が引かず、その新しい id へ寄る元の id が 1 つだけのもの。同じ座標の別の id を
 * 1 つへ畳む付け替えと、使い回した元の頂点へ寄せる付け替え（付け替えた後の id が分ける前の記録にある）は戻さない。
 * 体も元の記録のまま使う。純関数。
 */
function keepOriginalVertexIds(
  root: DomainProject,
  snapshot: CarveSnapshot,
  anchorTime: TimePoint,
  calendar: Calendar,
): CarveSnapshot {
  const owner = findHistoryContainingIn(root.histories, snapshot.inheritorFeatureId, anchorTime, calendar);
  const at = owner === undefined ? undefined : resolveAt(owner.history.series, anchorTime, calendar);
  if (at?.kind !== 'present') return snapshot;
  const store = at.entry.anchor.snapshot.vertices;
  const heldByNew = new Set<VertexId>(snapshot.newFeatures.flatMap((f) => referencedVertexIds(f)));
  const sources = new Map<VertexId, number>();
  for (const [from, to] of snapshot.vertexRemap) if (from !== to) sources.set(to, (sources.get(to) ?? 0) + 1);
  const back = new Map<VertexId, VertexId>();
  const bodies = new Map<VertexId, Vertex>();
  for (const [from, to] of snapshot.vertexRemap) {
    const body = getVertex(store, from);
    if (from === to || body === undefined || heldByNew.has(to) || sources.get(to) !== 1) continue;
    if (getVertex(store, to) !== undefined) continue;
    back.set(to, from);
    bodies.set(to, body);
  }
  if (back.size === 0) return snapshot;
  return {
    ...snapshot,
    reshape: (feature) => repointThroughRemap(snapshot.reshape(feature), back),
    vertices: snapshot.vertices.map((v) => bodies.get(v.id) ?? v),
    vertexRemap: new Map([...snapshot.vertexRemap].filter(([, to]) => !back.has(to))),
  };
}

/**
 * 分割・穴あけの角の付け替え（{@link applyCarve} の手順 0b）。組（元の id → 新しい id）ごとに、その角を同じ座標で引く
 * 全部の履歴の全部の歴史の錨で付け替える（{@link renameVertexAtSamePoint}。歴史の錨は増えない）。後の年に角が動く記録が
 * あれば、その年の錨は元の id のまま残る（新しくできた地物は分けた年の座標のまま続くので、動いた角とは別の頂点になる）。
 *
 * 付け替えた組は、吸着したことの記録も年ごとの呼び名に揃える（`renameInSnapMarks`）。前の年にその角へ吸着した地物を後から
 * 足すと、分ける前に足したのと同じく、動く年からは元の地物の側の角に付いて行く。
 *
 * 部品が書かなかった組（T だけを付け替えてもほかの地物の歴史の錨が増えない組と、前の年へ付け替えられない組）は
 * `atAnchorOnly` に返す（T と後の年だけを付け替える今までの書き方にする）。純関数。
 */
function renameCornersOverTime(
  histories: readonly FeatureHistory[],
  marks: readonly SnapMark[] | undefined,
  snapshot: CarveSnapshot,
  splitVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
): {
  readonly histories: readonly FeatureHistory[];
  readonly snapMarks: readonly SnapMark[] | undefined;
  readonly atAnchorOnly: VertexRemap;
} {
  const bodies = new Map<VertexId, Vertex>(splitVertices.map((v) => [v.id, v]));
  const renames: VertexRename[] = [];
  for (const [from, to] of snapshot.vertexRemap) {
    const body = bodies.get(to);
    if (from === to || body === undefined) continue;
    renames.push({ from, to: body });
  }
  const renamed = renameVertexAtSamePoint(
    histories,
    renames,
    anchorTime,
    calendar,
    everyFeature,
    snapshot.inheritorFeatureId,
  );
  // 付け替え先が、使い回した元の頂点（分ける前の元の地物が引いていた頂点）か、作り直した id か。
  const owner = findHistoryContainingIn(histories, snapshot.inheritorFeatureId, anchorTime, calendar);
  const at = owner === undefined ? undefined : resolveAt(owner.history.series, anchorTime, calendar);
  const reused = at?.kind === 'present' ? at.entry.anchor.snapshot.vertices.byId : undefined;
  let snapMarks = marks;
  for (const [from, spans] of renamed.spans) {
    const to = snapshot.vertexRemap.get(from)!;
    const before = snapMarks ?? [];
    const next = renameInSnapMarks(before, { from, to }, spans, anchorTime, reused?.has(to) !== true, calendar);
    if (next !== before) snapMarks = next;
  }
  return {
    histories: renamed.histories,
    snapMarks,
    atAnchorOnly: new Map([...snapshot.vertexRemap].filter(([from, to]) => from !== to && !renamed.spans.has(from))),
  };
}

/**
 * **分割・穴あけで生まれた地物の上位領域の子の並び（`childIds`）を揃える**（F7）。新しい地物は元の地物の
 * 上位領域を写す（FR-44）が、確定は上位領域の側の並びを書き換えないので、揃えないと読み込みの検査が
 * 「子の並びの食い違い」と言い、開き直すと修復を聞かれる。揃え方は追加の後始末と同じ 1 本
 * （{@link syncAggregateChildrenAfterAdd}。上位領域の自分の系列の全部の錨を年ごとの実際の所属から作り直す）
 * なので、後の年の錨の並びにも、その年に上位領域を指す新しい地物が載る。揃えると上位領域の錨は新しい地物の年で
 * 割れるが、錨には上位領域だけが載る（記録の置き場は 1 通り。B58）ので、ほかの下位領域の形は写らない。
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
  let current = root;
  for (const parentId of parentIds) current = syncAggregateChildrenAfterAdd(current, parentId, calendar);
  return current;
}

/**
 * 分割の「共有頂点の付け替え」（手順 3。全部の年へ入れられなかった組 `remap` だけ）を、**T より後ろの錨**へ引き継ぐ
 * （統合 8A〜8D の継ぎ目の検証 2-3。歩き方は 8A の辺への挿入と同じ {@link carryIntoLaterAnchors}）。切り口はふつう手順 0 が
 * 全部の年の錨へ入れるので、ここでは手順 0 で入れなかった辺（`atAnchorOnly`。前の年へ入れると新しい重なりができる辺）の
 * 切り口 (b) だけを、手順 4 の続きとして後ろの錨へ持ち込む（切り口がその錨の辺の上に乗る隣の輪へ。B145。継承先には
 * 入れない）。
 *
 * **決めるのは錨ごと**（B144・B145 と、その審査の指摘 2・3）。各履歴の後ろの錨を古い順に見て、
 * - **付け替え**: 写しが引く古い id のうち、その錨での体の座標が分けた結果の新しい体と同じものだけを新しい id へ付け替える
 *   （{@link repointSnapshotWhereUnmoved}）。座標が違う錨（記録された歴史でその頂点が動いている）では付け替えない。
 *   新しくできた地物は 1 本の錨で分けた年の座標のまま持つので、付け替えると同じ年に同じ id の体が食い違う。その先の錨で
 *   元の座標に戻っていれば、そこでまた付け替える。
 * - **その頂点を引かない錨は触らずに先へ進む**（B144。隣が途中の錨で共有頂点を引かない、集約地物の途中の錨に
 *   その子が居ない、空白の期間を挟む）。頂点表に関係する id が 1 つも無い錨は、地物を歩かずに飛ばす（審査の
 *   指摘 4。後ろの錨の数に比例して遅くなっていた）。
 * - 区切りは置かない（呼び出し側の注記）。継承先の後ろの錨も付け替える（B278）。
 * 純関数。変化の無い履歴は同じ値を返す。
 */
function carrySplitIntoLaterAnchors(
  histories: readonly FeatureHistory[],
  snapshot: CarveSnapshot,
  remap: VertexRemap,
  atAnchorOnly: readonly SharedEdgeCutGroup[],
  splitVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
): FeatureHistory[] {
  if (remap.size === 0 && atAnchorOnly.length === 0) return [...histories];
  const newBodies = new Map<VertexId, Vertex>(splitVertices.map((v) => [v.id, v]));
  const inheritorId = snapshot.inheritorFeatureId;
  const seamEdges = atAnchorOnly.map((group) => ({
    group,
    startIds: endpointVariants(group.edgeStartVertexId, snapshot.vertexRemap),
    endIds: endpointVariants(group.edgeEndVertexId, snapshot.vertexRemap),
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
    // (a) 付け替え。座標が同じ錨だけ（A5 の作法: 地物ごとに自分の id を 1 度だけ歩く）。
    const repointed = repointSnapshotWhereUnmoved(snap, remap, newBodies, splitVertices, NO_FEATURES);
    let features: readonly Feature[] = repointed.features;
    let store: VertexStore = repointed.store;
    let touched = repointed.touched;
    // (b) 手順 0 で入れなかった辺の切り口（今までの書き方）: 両端が続けて並び、切り口がその錨の辺の上に乗る隣の輪へ。
    // 継承先には入れない（今までと同じ。B278）。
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
 * **分割・穴あけの切り口を、全部の年の歴史の錨へ入れる**（FR-95・B368。所有者の答え 2026-12-11「境を 1 本に保つ
 * ために隣の面情報の境へ頂点を入れるとき、歴史の錨を増やさない」）。分割の線が元の地物の辺の途中を切った点（切り口）
 * を、その辺を引き、切り口がその錨の辺の途中に乗る全部の履歴の全部の歴史の錨へ、錨を挿さずに入れる
 * （{@link insertCollinearVertex}。後ろの錨で辺の端が辺の線に沿って動いても、切り口が辺の上に乗れば入る）。
 * 隣の前の錨・後ろの錨、元の地物（継承先）の前の錨・後ろの錨、T に居ない地物の記録も対象にする。切り口は辺の途中に
 * 一直線に乗るので、どの年の形も変わらない（原則 3: 最初からその頂点があったのと同じ記録）。
 *
 * - 辺ごとに、その辺の切り口をまとめて 1 回で入れる（{@link groupSharedEdgeCuts}。1 つずつ入れると、1 つ目で辺の
 *   両端が続かなくなり、2 つ目以降が入らない）。
 * - 辺の両端は、元の id と付け替えた後の id の組で渡す（{@link endpointVariants}。同じ座標の別 id を 1 つへ畳む
 *   付け替えでは、隣が付け替えた後の id で辺を引いている）。
 * - **元の地物のほかに、その辺をどの錨でも引く面情報が無ければ何もしない**（共有していない辺。元の地物の記録に
 *   頂点を足す理由が無い。今までと同じ）。
 * - 面情報だけに入れる（分割の対象は面情報で、面情報は面情報とだけ頂点を共有する。FR-30）。
 * - 部品が入れられない錨（切り口の id が同じ年に別の座標で記録にある）は、境が共有頂点で
 *   つながらない形のまま残す（計画 §6 の問い 2 の仮決定 (ア)。データ整合性チェックの継ぎ目の検出が知らせる）。
 * - **前の年へ入れると、その年に新しい重なりができる辺は入れず、`atAnchorOnly` に返す**（部品の
 *   `NOT_APPLIED.EarlierOverlap`。斜めの辺で目盛りに丸めた切り口が辺の線からわずかに外へ出て、前の年に境を同じ頂点で
 *   共有しない隣と重なる形）。前の年に前の版に無い T 字ができる辺（`NOT_APPLIED.EarlierTJunction`。前の年に同じ境を
 *   別の id の頂点で持つ隣が居る形）も同じ。呼び手は、その辺だけ押した年に錨を立てる今までの書き方をする
 *   （{@link insertSeamsAtAnchor}・{@link carrySplitIntoLaterAnchors}）。
 *
 * 分ける前の記録（`root.histories`）へ当てる（{@link applyCarve} の手順 0）。純粋。
 */
function insertSharedEdgeCutsOverTime(
  histories: readonly FeatureHistory[],
  snapshot: CarveSnapshot,
  splitVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
): { readonly histories: readonly FeatureHistory[]; readonly atAnchorOnly: readonly SharedEdgeCutGroup[] } {
  if (snapshot.sharedEdgeCuts.length === 0) return { histories, atAnchorOnly: [] };
  let result = histories;
  const atAnchorOnly: SharedEdgeCutGroup[] = [];
  for (const group of groupSharedEdgeCuts(snapshot.sharedEdgeCuts, splitVertices)) {
    const edge: CollinearEdge = {
      a: endpointVariants(group.edgeStartVertexId, snapshot.vertexRemap),
      b: endpointVariants(group.edgeEndVertexId, snapshot.vertexRemap),
    };
    const seamIds = new Set(group.seams.map((s) => s.vertex.id));
    if (!edgeHeldByAnother(result, group.featureId, edge, seamIds)) continue;
    const inserted = insertCollinearVertex(
      result,
      edge,
      group.seams.map((s) => s.vertex),
      anchorTime,
      calendar,
      (f) => f.kind === FEATURE_KIND.Leaf,
    );
    if (inserted.notApplied === NOT_APPLIED.EarlierOverlap || inserted.notApplied === NOT_APPLIED.EarlierTJunction) {
      atAnchorOnly.push(group);
    }
    result = inserted.histories;
  }
  return { histories: result, atAnchorOnly };
}

/** 地物 `owner` のほかの面情報が、どれかの履歴のどれかの錨で辺 a–b（まだ切り口の入っていない辺）を引くか。 */
function edgeHeldByAnother(
  histories: readonly FeatureHistory[],
  owner: FeatureId,
  edge: CollinearEdge,
  seamIds: ReadonlySet<VertexId>,
): boolean {
  return histories.some((history) =>
    history.series.entries.some((entry) => {
      const snap = entry.anchor.snapshot;
      if (!storeHoldsAny(snap.vertices, edge.a) || !storeHoldsAny(snap.vertices, edge.b)) return false;
      return snap.features.some((f) => f.id !== owner && featureHasSharedEdge(f, edge.a, edge.b, seamIds));
    }),
  );
}

/**
 * 手順 0 で入れなかった辺（前の年へ入れると新しい重なりができる辺）の切り口を、T の時点で効いている隣の錨へ入れる
 * （今までの書き方。{@link insertSeamsIntoNeighbour}）。辺の両端は元の id と付け替えた後の id の組で探す（手順 3 で
 * 隣の端が付け替わっていることがある）。純粋。
 */
function insertSeamsAtAnchor(
  histories: readonly FeatureHistory[],
  groups: readonly SharedEdgeCutGroup[],
  snapshot: CarveSnapshot,
  anchorTime: TimePoint,
  calendar: Calendar,
): FeatureHistory[] {
  let result: readonly FeatureHistory[] = histories;
  for (const group of groups) {
    const startIds = endpointVariants(group.edgeStartVertexId, snapshot.vertexRemap);
    const endIds = endpointVariants(group.edgeEndVertexId, snapshot.vertexRemap);
    result = result.map((history) =>
      insertSeamsIntoNeighbour(history, group.featureId, startIds, endIds, group.seams, anchorTime, calendar),
    );
  }
  return [...result];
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
 * ONE op).
 *
 * 手順は分割と同じ 1 本（{@link applyCarve}。穴をあけた元の地物が、分割の継承先に当たる）。穴の縁の頂点は、元の
 * 地物の穴リングと新しくできた地物の領土リングが同じ id で引く（B281）。範囲が元の地物の中に収まっていれば、
 * 対応表も切り口も空で、隣の面情報の記録は触らない。範囲が元の外周の角・辺に内側から接するときは、分割の
 * 切り口が隣の辺に乗るときと同じに、辺の途中の頂点はその辺の上に乗る全部の年の歴史の錨へ（錨を挿さずに。
 * B368）、頂点の付け替えはその年と後の年の隣の歴史の錨へ入れる（B317・B318）。
 *
 * 新しくできた地物の錨の頂点表には、その地物が引く頂点だけを残す（元の地物の外周の頂点の写しを焼き込むと、後で
 * 元の地物の頂点を動かしたときに食い違い、開くと同じ頂点の座標の食い違いと言われる。第10波 データ整合 HIGH）。
 * 元の地物の錨の側も、自分が引く頂点だけを残す（{@link reshapeInOwnHistory}）。穴の縁の頂点は両方が引くので、
 * 両方の錨に同じ体で残る。
 *
 * その年に元の地物が居なければ `root` をそのまま返す。Pure (returns a NEW project, never mutates `root`).
 */
export function applyDrillProposal(
  root: DomainProject,
  proposal: EditProposal<DrillSnapshot>,
  calendar: Calendar,
): DomainProject {
  const { snapshot, anchorTime } = proposal;
  return applyCarve(
    root,
    {
      inheritorFeatureId: snapshot.originalFeatureId,
      reshape: (feature) => applyDrilledShape(feature, snapshot),
      newFeatures: [snapshot.newFeature],
      vertices: snapshot.vertices,
      vertexRemap: snapshot.vertexRemap,
      sharedEdgeCuts: snapshot.sharedEdgeCuts,
      operation: MSG_DRILL_OPERATION_NAME,
    },
    anchorTime,
    calendar,
  );
}

/** Swap the original's shape to the holed shape; throws if it is not a leaf (FR-45). */
function applyDrilledShape(feature: Feature, snapshot: DrillSnapshot): LeafFeature {
  if (feature.kind !== 'leaf') {
    throw new Error('U44: drill target must be a leaf feature (FR-45)');
  }
  return withLeafShape(feature, snapshot.holedShape);
}

// --- merge slice (U30 MergeSnapshot → fold targets into one result) ---------

/**
 * **自動で消える上位領域** を、計画（`affiliation/emptied-parents.ts`）どおり、居なくなる区間だけ自分の系列から
 * 切る（所属変更と結ぶの確定が通る 1 本。B229）。上位領域の錨には上位領域だけが載る（記録の置き場は 1 通り。
 * B58）ので、ほかの地物の記録は一緒に切れない。区間の外の記録は、編集の前の姿のまま残る。確定の年に消すはずの上位領域が、切った後もその年に居れば、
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
  // 0b. **結合の後も続く結ぶ対象（混在の結合の末端）の後の年の錨も、上位領域を結果地物に変える**（所属変更の引き継ぎと
  // 同じ規則。`affiliation/parent-carry.ts`）。後の年の錨の所属が移る前のままなら結果地物へ書き換え、所属が本当に変わって
  // いる錨・時間的飛び地の後の錨で止める。引き継ぎは記録の始まりの年で相手を引き当てるので、区間を切る前に書く（所属変更の
  // 手順 0b と同じ順）。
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
  histories = applyParentCarry(histories, later.carryPlans, (id) => afterById.get(id)?.parentId, calendar);
  // 0c. **消える地物を上位領域に指す記録を、その地物が居なくなる区間の中だけ結果地物へ付け替える**（所有者の答え
  // 2026-12-11。B262・B77 の州 P。決まりは `merge/later-anchors.ts` の先頭）。区間の境で下位領域の錨を割り、区間の外は
  // 書かれたまま残す: 消える地物が先に終わっていた年は結合の前の記録のまま（上位領域が存在しない年は読む側で最上位と
  // 読む。B191）、消える地物が戻る年（時間的飛び地の後・再び現れる年）は元の上位領域の下。結合した年より後に加わる
  // 下位領域も、その年から結果地物の下に入る。結合した年の下位領域の、確定の年の記録（ここで結合した年に割った錨）は、
  // 手順 2 が提案の姿で書き直す。
  for (const { fromId, during, childIds } of later.adoptions) {
    histories = repointParentWithin(histories, childIds, fromId, snapshot.resultFeatureId, [during], calendar);
  }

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

  // 2c. **結合で消える地物の直轄領は、その地物が居なくなる区間では一緒に無くす**（B345。「この年に終わったことにする」と
  // 同じ決まり・同じ 1 本 `cutDirectDomainsOf`。`affiliation/interval-edit.ts` の `coreEdit`）。消える地物が結合した年より
  // 後の年に集約地物になって直轄領を持つと、その直轄領は結合した年の下位領域ではないので結果地物へ移さず（手順 0c）、
  // ここで切る。切らないと、上位領域の居ない直轄領として残る（読み込みの検査が言い、結果地物とも重なる）。結合した年に
  // 消える地物の直轄領だったものは、手順 0c の付け替えで居なくなる区間の間は結果地物を指すので切られない。
  // 居なくなる区間の外（時間的飛び地を挟んで戻る年・再び現れる年）の直轄領は残る。
  histories = cutDirectDomainsOfMergeEndingTargets(histories, later.fates, calendar);

  // 3. Created features (result feature + any new上位領域): a fresh single-entry
  // history each, anchored at the anchor time (replacing defensively if the id exists).
  // **結果地物は、結合の主体のうち最も遅い終わりで終わる**（B77。`merge/result-period.ts`。確定の前の記録で、確定の
  // 年から途切れずに居続ける期間の終わりを数える）。新しく作る上位領域には終わりを書かない（結果地物が終わって下位領域を
  // 全て失えば、手順 7b でその年から自動で消える）。
  const resultEnd = mergeResultEndAt(root.histories, snapshot.targetIds, anchorTime, calendar);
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
  //   続く新しい系列なので、下位領域がそれより前に終わる・所属が変わる年からその下位領域を外す（B244）。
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
  histories = syncChildIdsPartly(histories, resynced, partial, calendar);
  // 7b. **下位領域が 1 つも居なくなった年から、結果地物（と新しく作った上位領域）は自動で消える**（B244。所属変更で
  // 新しく作った上位領域と同じ `endEmptiedTails`。結果地物の上位領域も、それで空になればその年から消える）。
  // 後の年に消える地物の下へ加わる下位領域も結果地物の下へ移る（手順 0c）ので、途中の年だけ下位領域が 1 つも居ない
  // こともある（消える地物が途中の年だけ末端地物に戻り、後の年にまた下位領域を得る形）。その間は、存続期間の編集と
  // 同じ 1 本（`editFeatureInterval`。下位領域が居ない間だけ居なくなる上位領域も一緒に切る）で居なくし、下位領域が
  // 加わる年に戻す（所有者の答え 2026-11-22「下位領域が戻る年に、消えた上位領域も戻す」と同じ向き）。
  if (createdAggregates.size > 0) {
    histories = endEmptiedTails(histories, createdAggregates, calendar, root.histories, createdSet).histories;
    for (const createdId of createdAggregates) {
      const gaps = emptyAggregateIntervals(histories, createdId, calendar);
      if (gaps.length === 0) continue;
      const cut = editFeatureInterval(
        histories,
        createdId,
        (series) => ({ ok: true, series: cutSeries(series, createdId, gaps, calendar) }),
        calendar,
      );
      if (!cut.ok) {
        throw new Error(`U44: could not cut the childless years of the merge result: ${idToString(createdId)}`);
      }
      histories = cut.histories;
    }
  }

  // 7b'. **末端地物どうしの結合で、結果地物が後の年に下位領域を得るなら、その年から集約地物 ＋ 直轄領に作り替える**
  // （B262。手順 0c が、結合した年より後に消える地物の下へ加わる下位領域を結果地物の下へ移す）。置き場の作り替え
  // （手順 7c）と同じ 1 本 `materializeDestinationDirectDomain` を通す。結果地物は確定の年には末端地物なので、確定の年から
  // 後に始まる錨のうち下位領域を持つ末端の錨を作り替える。消える地物の直轄領は手順 2c で無くしてあるので、直轄領は結果地物の
  // 形から新しく作る（名前・色は結果地物から）。作り替えられなければ、置き場と同じく、その年と名前を入れた文で断る。
  // 置き場の作り替え（手順 7c）は置き場の下位領域の形を読むので、それより前に行う。
  const resultAfter = afterById.get(snapshot.resultFeatureId);
  if (resultAfter?.kind === FEATURE_KIND.Leaf && later.adoptions.some((a) => a.childIds.length > 0)) {
    histories = materializeDestinationDirectDomain(
      root,
      histories,
      snapshot.resultFeatureId,
      new Set<FeatureId>(snapshot.targetIds),
      anchorTime,
      calendar,
      { promoted: false, avoidIds: collectRawIds(root), operation: MSG_MERGE_COMMAND_LABEL },
    );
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
  // 新しく作る直轄領の名前・色は、所属変更と同じく区間ごとのその年の置き場から作り、名前は置き場の後の年の改名に
  // 付いて行く（B303。所有者の答え 2026-12-11。`promotion/direct-domain-follow.ts`）。ダイアログで付けた名前は守る。
  if (gainingId !== undefined) {
    const atAnchor = featureRecordAt(root.histories, gainingId, anchorTime, calendar);
    const promoted = atAnchor?.kind === FEATURE_KIND.Leaf;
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
 * 地物の記録は自分の系列にある（記録の置き場は 1 通り。B58）。持ち主の載る錨が残らなければ（中身の無い錨だけが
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
 * 区間（行き先 `fates` の `gone`）だけ無くす（手順 2c。B345）。探し方・区間の絞り・歴史を落とすかは、存続期間の編集と同じ
 * `cutDirectDomainsOf`。純粋。
 */
function cutDirectDomainsOfMergeEndingTargets(
  histories: readonly FeatureHistory[],
  fates: readonly MergeTargetFate[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  let out = histories;
  for (const { featureId, gone } of fates) out = cutDirectDomainsOf(out, featureId, [gone], calendar).histories;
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
  /** 作り替えられなかったときの断りの文が言う操作の名前（コマンドの名前。所属変更・結合・分割・穴あけ）。 */
  readonly operation: string;
  /** 分割・穴あけで新しくできた地物が後の年にも下位領域として残るための作り替えか（断りの文を分ける）。 */
  readonly newFeatureStays?: boolean;
  /** 新しく作る直轄領の型（`MaterializeOverTimeOptions.directDomainTemplate`）。 */
  readonly directDomainTemplate?: LeafFeature;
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
/** 地物 `featureId` が、`from` の年から後に始まる錨で、形を持つ末端として載っているか。 */
function revertsToLeafFrom(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  from: TimePoint,
  calendar: Calendar,
): boolean {
  return histories.some((h) =>
    h.series.entries.some(
      (e) =>
        compareTime(e.start, from, calendar) >= 0 &&
        e.anchor.snapshot.features.some((f) => f.id === featureId && f.kind === FEATURE_KIND.Leaf),
    ),
  );
}

function materializeDestinationDirectDomain(
  root: DomainProject,
  histories: readonly FeatureHistory[],
  destinationId: FeatureId,
  moving: ReadonlySet<FeatureId>,
  anchorTime: TimePoint,
  calendar: Calendar,
  options: DestinationDirectDomainOptions,
): readonly FeatureHistory[] {
  if (!options.promoted && !revertsToLeafFrom(histories, destinationId, anchorTime, calendar)) return histories;
  const reused = directDomainToReuse(root.histories, destinationId, moving)?.featureId;
  const result = tryMaterializeDirectDomainOverTime(withHistories(root, histories), destinationId, calendar, {
    ...(options.promoted ? {} : { notBefore: anchorTime }),
    avoidIds: options.avoidIds,
    historiesBefore: root.histories,
    ...(reused === undefined ? {} : { reuseDirectDomainId: reused }),
    ...(options.directDomainTemplate === undefined ? {} : { directDomainTemplate: options.directDomainTemplate }),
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
      options.newFeatureStays === true,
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

  // 0. 居なくなる区間のある集約地物（自動で消えるものと、後の年にだけ下位領域が居なくなるその上位領域）の計画。
  // 手順 1 で自分の系列を切る。移す地物の記録は自分の系列にある（記録の置き場は 1 通り。B58）ので、親の錨を
  // 切っても一緒には消えない（直す前は親の錨の中の州が丸ごと失われた。実データで 60 州）。
  const emptiedParents = planEmptiedParents(
    root.histories,
    snapshot.deletedIds,
    carryPlans,
    destination,
    anchorTime,
    calendar,
  );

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
  // 全部の年で実際の所属に揃え、下位領域を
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
  // 元の上位領域から離れた直轄領（直轄領だけを移した・直轄領を持つ集約地物を末端へ広げて移した）は、ふつうの末端地物にする
  // （B-2 の仮決定 30。印を持ったまま行き先の下に入ると、行き先の名前・色に揃えられて元の名前が黙って変わった）。
  // 手順 3c の作り替え（行き先の直轄領の名前・色を揃える）より先に外す。
  histories = releaseMovedDirectDomains(root.histories, histories, movedIds, anchorTime, calendar);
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
 * `parentId` から（U08）。地物の形・所属は何も変えない（分け残しも削らない）。集約地物の記録は
 * 自分の系列にある（記録の置き場は 1 通り。B58）。
 *
 * 純粋。何も変わらなければ `root` をそのまま返す。
 */
export function syncAggregateChildrenAfterAdd(
  root: DomainProject,
  parentId: FeatureId,
  calendar: Calendar,
): DomainProject {
  const histories = syncAggregateChildIdsInHistories(root.histories, [parentId], calendar);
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
 *
 * **頂点の削除**は、隣の面情報と共有する境の途中の一直線上の頂点を、先に歴史の錨を増やさずに全部の年の記録から消す
 * （B368 の段 S5。{@link releaseCollinearVertices}）。隣と共有していない、辺の途中の一直線上の頂点も同じ（段 S7）。選んだ頂点が全部それなら、どの面情報の形も変わらないので、
 * 選んだ面情報にも `anchorTime` の錨を書かない。角などの残りがあるときだけ、残りを `anchorTime` の錨に書く。
 *
 * **辺に頂点を足す**確定も、足した頂点が辺の上から動かなければ、どの面情報にも `anchorTime` の錨を書かない
 * （段 S7。{@link insertOnEdgeInEveryYear}）。
 */
export function applyEditProposal(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
): DomainProject {
  const { snapshot, featureId, anchorTime } = proposal;
  const inserted = insertOnEdgeInEveryYear(root, proposal, calendar);
  if (inserted !== undefined) return inserted;
  if (snapshot.vertexDelete === undefined) return writeEditAtAnchor(root, proposal, calendar);
  const { histories, released, rest } = releaseCollinearVertices(
    root.histories,
    featureId,
    snapshot.vertexDelete.vertexIds,
    anchorTime,
    calendar,
  );
  if (released.length === 0) return writeEditAtAnchor(root, proposal, calendar);
  const base = withHistories(root, histories);
  if (rest.length === 0) return base;
  return writeEditAtAnchor(base, { ...proposal, snapshot: { ...snapshot, vertexDelete: { vertexIds: rest } } }, calendar);
}

/**
 * 面情報の辺に足した頂点が辺の上から動いていないとき、どの面情報の形も変わらないので、その辺を持つ全部の面情報の、頂点が
 * 辺の上に乗る全部の年の歴史の錨へ、錨を増やさずに入れる（B368 の段 S7。形を変えない頂点の部品
 * {@link insertCollinearVertex}）。押した面情報自身にも `anchorTime` の錨を書かない。既にある頂点へ吸着して、その頂点が
 * 辺の上にあるときも同じ（吸着先が後の年に動く・吸着し直されるなら、後追いの要る今までの書き方にする）。
 *
 * 次のどれかなら undefined（呼び手は {@link writeEditAtAnchor} で `anchorTime` の錨に書く）: 辺に足す編集でない・線情報・
 * 頂点が辺の外へ引かれた・前の年へ入れると新しい重なりや T 字ができる・`anchorTime` に入れられない面情報が残る。純粋。
 */
function insertOnEdgeInEveryYear(
  root: DomainProject,
  { snapshot, featureId, anchorTime }: EditProposal<FeatureSnapshot>,
  calendar: Calendar,
): DomainProject | undefined {
  const insert = snapshot.edgeInsert;
  if (insert === undefined || snapshot.feature?.kind !== FEATURE_KIND.Leaf) return undefined;
  const landing = resolveShareLanding(root, snapshot, anchorTime, calendar);
  if (landing !== undefined && snapTargetTracks(root, landing, anchorTime, calendar).size > 0) return undefined;
  const vertex = landing?.targetBody ?? snapshot.vertices.find((v) => v.id === insert.vertexId);
  if (vertex === undefined) return undefined;
  const { histories, applied, leftover } = insertCollinearVertex(
    root.histories,
    { a: new Set([insert.startVertexId]), b: new Set([insert.endVertexId]) },
    [vertex],
    anchorTime,
    calendar,
    isAreaFeature,
  );
  if (!applied || leftover !== LEFTOVER.None) return undefined;
  // 押した面情報に入っていなければ（辺が無い・確定の前の記録が古い）、確かめられないので今までの書き方にする。
  const own = findHistoryContainingIn(histories, featureId, anchorTime, calendar);
  const at = own === undefined ? undefined : resolveAt(own.history.series, anchorTime, calendar);
  const pressed = at?.kind === 'present' ? at.entry.anchor.snapshot.features.find((f) => f.id === featureId) : undefined;
  if (pressed === undefined || !referencedVertexIds(pressed).includes(vertex.id)) return undefined;
  return withHistories(root, histories);
}

/** {@link applyEditProposal} のうち、提案の年の錨へ地物の編集を書き、隣・後の年の記録へ配る部分。純粋。 */
function writeEditAtAnchor(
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
  // **頂点の削除で、隣の面情報と共有する境の途中の一直線上の頂点を、共有している全部の面情報から消す**（問 22。所有者の
  // 答え 2026-12-11）。片方からだけ消すと、もう片方の頂点が削除した側の辺の途中に乗る（T 字）。ここに残っているのは、
  // 歴史の錨を増やさずには消せなかった頂点だけ（`applyEditProposal`）で、T の時点の錨（無ければ立てる）と後ろの錨から
  // 消す（`shared-vertex-delete.ts`）。どれを消すかは確定の前の記録の T の断面で決める。
  if (snapshot.vertexDelete !== undefined) {
    const shared = planSharedCollinearDelete(
      root.histories,
      featureId,
      snapshot.vertexDelete.vertexIds,
      anchorTime,
      calendar,
    );
    histories = dropSharedCollinearVertices(root.histories, histories, shared, anchorTime, calendar, (snap, owner) =>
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
      calendar,
    );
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
 *    {@link cutEmptiedParents}）。
 * 2. 元の上位領域 `parentId` の下位領域の一覧から、居なくなった区間（`at` に効いていた記録の間）だけ外す。後の記録で
 *    再び現れれば、そこからは一覧に残る（B176）。1 で切った上位領域を載せていた上位領域（連合）も、切った区間だけ
 *    揃える。ほかの子・ほかの年の一覧は書かれたまま残す（前からの食い違いを黙って書き換えない）。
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
  const out = cutEmptiedParents(histories, plans, at, calendar);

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
 * 区間の中でだけ）揃える上位領域（`syncAggregateChildIds` の `onlyChildren`）。揃えて一覧が変わらない上位領域は
 * 書き換えない（同じ参照のまま）。上位領域の錨には上位領域だけが載る（記録の置き場は 1 通り。B58）ので、揃えて
 * 錨を割っても、ほかの地物の記録は写らない。純粋。
 */
function syncChildIdsPartly(
  histories: readonly FeatureHistory[],
  whole: Iterable<FeatureId>,
  partial: ReadonlyMap<FeatureId, ReadonlyMap<FeatureId, readonly TimeInterval[] | null>>,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const touched = [...whole, ...partial.keys()];
  if (touched.length === 0) return histories;
  return syncAggregateChildIdsInHistories(histories, touched, calendar, partial);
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
 * 「頂点」の道具の吸着（{@link applyEditProposal}。掴んだ頂点は本当に動くので、T の錨が要る）が通る。重なりの競合解決の
 * 付け替え（{@link applyWeldSnap}）も、全部の年の錨へ付け替えられないときは同じこの 1 本を通る（開発ガイド §5.44）。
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
 * 使っている全部の面情報を e に付け替える）。削った面の輪は書き換え済みの `after` を受け取り、d を引くほかの面情報
 * （隣の面、上位領域の直轄領）を e へ付け替え、e の後の年の動きに追わせ、書き置きを残す。線情報・点情報は付け替えない
 * （所有者の裁定 2026-11-23: 線情報と面情報の共有頂点は仕組みごと消す）。
 *
 * **付け替えは、d が e と同じ点にある全部の年の歴史の錨へ入れ、歴史の錨は増やさない**（B368 の S6。
 * {@link renameVertexAtSamePoint}。d の座標が違う年の錨は飛ばす）。前の年の d と e も 1 つの共有頂点になる。書き置きの
 * 頂点の名前も年ごとに揃える（`renameInSnapMarks`）。ただし、e が分割・穴あけの作り直した角で、後の年に元の地物の側の角
 * だけが動く（書き置きの `trackedBefore` に年がある）なら、分けた年から後の付け替えは前の年へ入れない。前の年の d も e にすると、
 * 前の年に d へ吸着した地物が、動かない側（d と一緒に残る）と動く側のどちらの角へ吸着したのか読めなくなる。このときと、部品が書かなかったとき（T だけの付け替えで歴史の錨が増えない・
 * 前の年へ付け替えられない）は、「頂点」の道具の吸着と同じ書き方にする（{@link repointAsSnap}。T に錨を立て、T より後ろの
 * 錨へは、d を持たない錨は飛ばし、d の座標が e と違う錨・付け替えると輪が潰れる錨で止めて持ち込む）。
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
  // T だけを付け替えるとほかの面情報の歴史の錨が増えるなら、d を同じ座標で引く全部の年の歴史の錨で付け替える（B368）。
  const sidesPart = (after.snapMarks ?? []).some(
    (m) =>
      m.from === pair.target &&
      m.trackedBefore !== undefined &&
      m.trackedBefore !== null &&
      compareTime(m.at, anchorTime, calendar) > 0 &&
      compareTime(anchorTime, m.trackedBefore, calendar) >= 0,
  );
  const renamed = renameVertexAtSamePoint(
    after.histories,
    sidesPart ? [] : [{ from: pair.dragged, to: targetBody }],
    anchorTime,
    calendar,
    isAreaFeature,
  );
  const spans = renamed.spans.get(pair.dragged);
  if (spans === undefined) {
    const histories = repointAsSnap(after.histories, snap, anchorTime, calendar, isAreaFeature);
    return finishSnap(after, histories, snap, tracks, anchorTime, calendar, true);
  }
  const snapMarks = renameInSnapMarks(
    after.snapMarks ?? [],
    { from: pair.dragged, to: pair.target },
    spans,
    anchorTime,
    false,
    calendar,
  );
  return finishSnap({ ...after, snapMarks }, renamed.histories, snap, tracks, anchorTime, calendar, true);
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
 * **記録の置き場**（技術方針 §6.15）: 記録は、頂点を引いている地物の自分の系列に入る（`T` の時点で引いている
 * 系列だけを書き換える {@link applyMovedVerticesToHistories} の 1 本を、飛ばす系列なしで通す。形を持たない
 * 集約地物の系列は書き換わらない）。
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
 * 「共有辺の途中を切る」（FR-95。{@link spliceSeamsAfter}）と同じ 1 本を使う。
 *
 * 通るのは、足した頂点を辺の外へ引いたとき（形が変わる）と、形を変えない頂点の部品に断られたときだけ（辺の上に足した
 * 頂点は {@link insertOnEdgeInEveryYear} が錨を立てずに入れる。B368）。
 *
 * - 入れる id は、確定で吸着が共有に変わったなら **共有先の id**（`applySharePair` が押した
 *   地物の中で付け替えるのと同じ id）、そうでなければ足した頂点の id。
 * - 判定は **輪（線）ごと**。その id を既に引いている輪には入れない（同じ頂点を 2 度
 *   引かせない）。押した地物も対象で、同じ辺を引く別の輪（隣り合う穴どうし）にも入る。
 * - T の時点で効いている錨に入れ、さらに **T より後ろの錨へも引き継ぐ**。決めるのは錨ごとで、a と b が
 *   続けて並ぶ輪が無い錨と、a・b の座標が T の時点と違う錨には入れずに先へ進む（B150 とその審査の
 *   指摘 1・2）。
 * - 頂点の体は、その写しに同じ id の体が無いときだけ足す（共有先の体は正しい座標を持つ）。
 * - `takes` が偽を返す地物には入れない（省けば全部の地物。重なりのダイアログの削りと直轄領の交点が部品に断られた
 *   ときは面情報だけに入れる。{@link insertVertexIntoAreaEdge}）。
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
    // 古い順に歩き、**a と b がまだ続けて並ぶ輪**へ同じ頂点を入れる。決めるのは錨ごと（B150 とその審査の
    // 指摘 1・2）:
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
 * 一直線に乗る頂点 `vertex` を、ほかの面情報の辺 a–b にも入れて共有頂点にする。通るのは 2 か所。
 * - 重なりのダイアログの削りで、削った面の角が優先した面の辺の途中に乗ったとき（B198。`ui/consistency-binding.ts` の
 *   `shareTrimmedCorners`）。
 * - 直轄領を組み立てて採番した交点が、下位領域などの辺の途中に乗ったとき（B324 の C-1。`promotion/direct-domain-crossings.ts`）。
 *
 * 入れ方は形を変えない頂点の部品（{@link insertCollinearVertex}。B368、所有者の答え 2026-12-11「歴史の錨を増やさない」）。
 * 辺 a–b を同じ座標で持つ全部の面情報の全部の歴史の錨（T より前の錨も、後ろの錨も）に入れ、歴史の錨は挿さない。
 * **面情報だけに入れる**（線情報と面情報が頂点を共有する仕組みは外すと決まった。所有者の決定 2026-11-23）。
 *
 * 頂点の id をある錨の効く年に別の座標で持つ錨（削る前から削った面が持っていて、後の年の錨で動く角など）があると、その錨と、
 * 年の重なりで連なる同じ辺の錨には入れない（T 字のまま残し、データ整合性チェックの継ぎ目の検出が言う。B198 の (ア)、計画
 * §6 の問い 2 の仮決定 (ア)）。頂点が T の時点の辺の途中に乗らなければ何も書かない（呼び手は同じ `liesMidEdge` で辺を
 * 探すので、普通は起きない。形の変わる書き方へは戻らない）。
 *
 * **部品が「前の年へ入れると、その年に新しい重なりか前の版に無い T 字ができる」と言ったとき**（`NOT_APPLIED.EarlierOverlap`・
 * `EarlierTJunction`。斜めの辺で目盛りに丸めた角が辺の線からわずかに外へ出て、前の年に境を同じ頂点で共有しない隣と重なる
 * 形。S3 の審査の止める指摘）は、押した年（T）に錨を立てる今までの書き方にする（{@link applyEdgeInsertToHistories}。
 * 進め役の仮決定 2026-12-11。分割・穴あけの切り口と同じ）。今までの書き方は、入れた錨の座標を後ろの錨へそのまま引き継ぐ
 * ので、その年より後に別の座標を持つ頂点（`vertexMovesFrom`）は今までどおり入れない（T 字のまま残す）。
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
  const isArea = (f: Feature): boolean => f.kind === FEATURE_KIND.Leaf;
  const inserted = insertCollinearVertex(
    histories,
    { a: new Set([edge.startVertexId]), b: new Set([edge.endVertexId]) },
    [vertex],
    anchorTime,
    calendar,
    isArea,
  );
  if (inserted.notApplied !== NOT_APPLIED.EarlierOverlap && inserted.notApplied !== NOT_APPLIED.EarlierTJunction) {
    return [...inserted.histories];
  }
  if (vertexMovesFrom(histories, vertex, anchorTime, calendar)) return [...histories];
  return applyEdgeInsertToHistories(
    histories,
    { startVertexId: edge.startVertexId, endVertexId: edge.endVertexId, vertexId: vertex.id },
    undefined,
    [vertex],
    anchorTime,
    calendar,
    isArea,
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
 * 後で消えた）なら読まない（座標が決まらない）。後の年の吸着を先に確定し、後から前の年で別の角へ
 * 吸着し直した形では、離れた角への後の年の書き置きも当てる（`followsOverwrittenSnap`）。以前は記録の形（前の錨に居た頂点が消え、同じ隣に別の頂点が入った）から推し量って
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
  // 追っている頂点の呼び名の来歴（T の id → 今の頂点になった年と、前の id）。印の付いた書き置きを当てるかを決める。
  const names = new Map<VertexId, TrackedName>();
  for (const [id, coordinate] of targets) {
    current.set(id, { id, coordinate });
    names.set(id, { since: anchorTime, former: new Set(), passed: new Set() });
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
  /** `year` の直前まで効いている錨の地物が `id` を引いているか。 */
  const citedJustBefore = (year: TimePoint, id: VertexId): boolean =>
    histories.some((h) =>
      h.series.entries.some((entry, e) => {
        if (compareTime(entry.start, year, calendar) >= 0) return false;
        const end = entryEffectiveEnd(h.series.entries, e, calendar);
        if (end !== null && compareTime(end, year, calendar) < 0) return false;
        const { features, vertices } = entry.anchor.snapshot;
        return getVertex(vertices, id) !== undefined && features.some((f) => referencedVertexIds(f).includes(id));
      }),
    );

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
    const reached = new Map<VertexId, { readonly id: VertexId; readonly name: TrackedName }>();
    while (k < laterMarks.length && compareTime(laterMarks[k]!.at, year, calendar) === 0) {
      const mark = laterMarks[k]!;
      k += 1;
      for (const origin of byCurrent.get(mark.from) ?? []) {
        if (!reached.has(origin)) reached.set(origin, { id: mark.from, name: names.get(origin)! });
      }
      // この年に当てる書き置きの無い頂点も、前の年に離れた角の、先に確定してあった吸着なら当てる。
      for (const [origin, name] of names) {
        if (reached.has(origin) || !followsOverwrittenSnap(mark, name, () => citedJustBefore(year, mark.from))) continue;
        reached.set(origin, { id: mark.to, name: nameAfterMark(mark, name) });
      }
      for (const [origin, { id, name }] of reached) {
        if (id !== mark.from || !snapMarkApplies(mark, name, calendar)) continue;
        reached.set(origin, { id: mark.to, name: nameAfterMark(mark, name) });
      }
    }
    for (const [origin, { id, name }] of reached) {
      // 行き着いた先が今と同じ id なら、同じ角を持ち続けているので年は変えず、途中の呼び名だけを足す（どちらの側の角かを読む）。
      if (id === current.get(origin)!.id) {
        const held = names.get(origin)!;
        names.set(origin, { ...name, since: held.since, former: new Set([...held.former, ...name.former]) });
        continue;
      }
      const coordinate = citedBodyAt(year, id);
      if (coordinate === undefined) continue;
      note(origin, { start: year, id, coordinate });
      names.set(origin, name);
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

