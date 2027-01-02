// 読み込んだプロジェクトの誤り（`consistency.ts`）の直し方。誤りごとに選べる直し方と、それを
// 適用する処理を持つ。渡されたプロジェクトは変えない。直った後の再検査は、呼び出し側
// （`ui/file-ops`）が行う。

import { createAnchor, type AnchorSnapshot } from '../anchor';
import {
  normalizeSeries,
  resolveAt,
  withUniqueAnchorId,
  copyAnchorEntry,
  splitOffEntry,
  withEntrySnapshot,
  type AnchorEntry,
} from '../anchor-series';
import { deriveAnchorId } from '../anchor-id';
import { alignPoleCorners } from '../editing/align-pole-corners';
import type { Feature } from '../feature';
import {
  pruneVertexStore,
  referencedVertexIds,
  withVanishedParentDetached,
} from '../feature';
import {
  isOrphanHistory,
  liftRecordsToOwnSeries,
  moveRecordsOutOf,
} from '../affiliation/own-series';
import {
  featureIdsInAnyAnchor,
  recordsWithVanishedParent,
  scrubReferences,
} from '../affiliation/vanished-references';
import { materializeDirectDomainOverTime } from '../promotion';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { type FeatureId, type VertexId } from '../ids';
import { samePointAcrossSeam } from '../geo/seam';
import { quantizedEqual } from '../geometry/index';
import { createVertex, getVertex, type Vertex } from '../vertex';
import { coordinatesEqual, type WorldCoordinate } from '../coordinate';
import {
  detectRecordsOutsideOwnSeries,
  distinctAnchorTimes,
  INCONSISTENCY,
  NEVER_EXISTS_DETAIL,
  SHAPE_DETAIL_LEAF_WITH_CHILDREN,
  type Inconsistency,
} from './consistency';
import type { DomainProject, FeatureHistory } from './serialize';
import { PERSISTENCE_MESSAGES } from './messages';

export const REPAIR_OPTION = {
  /** 存在しない頂点参照 → 当該地物を除外する。 */
  DropFeatureWithMissingVertex: 'drop-feature-missing-vertex',
  /** ツリー位相不整合 → 親参照を切って最上位化する（全部の年で）。 */
  DetachToTopLevel: 'detach-to-top-level',
  /** ツリー位相不整合 → 当該地物を除外する。 */
  DropTopologyFeature: 'drop-topology-feature',
  /** 形状保持規則違反 → 当該地物を除外する。 */
  DropShapeRoleFeature: 'drop-shape-role-feature',
  /** 直轄領を作り、末端地物を集約地物にする。土地も地物も失わない。 */
  MaterializeDirectDomain: 'materialize-direct-domain',
  /**
   * 下位領域を持つ末端地物を、そのまま残す。直轄領を作れない形でも、地物を消さずに
   * 開けるようにする。
   */
  KeepLeafWithChildren: 'keep-leaf-with-children',
  /** 重なりを、そのまま残す。既定にして、何も選ばずに進んでも、描いた地物が消えないようにする。 */
  KeepOverlap: 'keep-overlap',
  /** どの年にも下位領域の無い集約地物を、そのまま残す。 */
  KeepEmptyAggregate: 'keep-empty-aggregate',
  /** どの年にも存在しない直轄領を、そのまま残す（既定）。 */
  KeepDirectDomainWithoutParent: 'keep-direct-domain-without-parent',
  /** リング階層不整合（穴の親不在・包含/交差違反など）→ 当該地物を除外する。 */
  DropRingHierarchyFeature: 'drop-ring-hierarchy-feature',
  /** 末端排他違反 / 錨間オーバーラップ → 当該地物の一方を除外する。 */
  DropOverlappingFeature: 'drop-overlapping-feature',
  /** 歴史の錨を時刻の順に並べ、重複を無くす。 */
  NormalizeSeries: 'normalize-series',
  /** 孤立した歴史（所有地物が全スナップショットに不在）→ 当該歴史を除外する。 */
  DropOrphanHistory: 'drop-orphan-history',
  /**
   * 持ち主のいない歴史から、載っている地物ごとの歴史を作る。中身を捨てると、多くの地物が
   * 消えることがあるので、こちらを既定にする。
   */
  MaterializeOrphanHistory: 'materialize-orphan-history',
  /** 同一地物を所有する重複した歴史 → 先頭のみ残し、重複分を除外する。 */
  DropDuplicateOwnerHistories: 'drop-duplicate-owner-histories',
  /** 共有頂点の座標が同じ年の記録どうしで食い違う → その年の間だけ、正とする版へ揃える。 */
  ReconcileVertexCoordinate: 'reconcile-vertex-coordinate',
  /**
   * 持ち主ではない地物の記録を、その地物の歴史へ移す（`liftRecordsToOwnSeries`）。
   * 同じ年の記録がその地物の歴史にもあって中身が違えば、そちらを残し、移すほうを捨てる。
   */
  MoveRecordsToOwnSeries: 'move-records-to-own-series',
} as const;

export type RepairOptionId = (typeof REPAIR_OPTION)[keyof typeof REPAIR_OPTION];

export interface RepairOption {
  readonly id: RepairOptionId;
  /** 画面に出す文。 */
  readonly label: string;
}

const LABELS: Readonly<Record<RepairOptionId, string>> = {
  [REPAIR_OPTION.DropFeatureWithMissingVertex]:
    PERSISTENCE_MESSAGES.repairDropFeatureWithMissingVertex,
  [REPAIR_OPTION.DetachToTopLevel]: PERSISTENCE_MESSAGES.repairDetachToTopLevel,
  [REPAIR_OPTION.DropTopologyFeature]: PERSISTENCE_MESSAGES.repairDropTopologyFeature,
  [REPAIR_OPTION.DropShapeRoleFeature]: PERSISTENCE_MESSAGES.repairDropShapeRoleFeature,
  [REPAIR_OPTION.MaterializeDirectDomain]:
    PERSISTENCE_MESSAGES.repairMaterializeDirectDomain,
  [REPAIR_OPTION.KeepLeafWithChildren]: PERSISTENCE_MESSAGES.repairKeepLeafWithChildren,
  [REPAIR_OPTION.KeepOverlap]: PERSISTENCE_MESSAGES.repairKeepOverlap,
  [REPAIR_OPTION.KeepEmptyAggregate]: PERSISTENCE_MESSAGES.repairKeepEmptyAggregate,
  [REPAIR_OPTION.KeepDirectDomainWithoutParent]: PERSISTENCE_MESSAGES.repairKeepDirectDomainWithoutParent,
  [REPAIR_OPTION.DropRingHierarchyFeature]:
    PERSISTENCE_MESSAGES.repairDropRingHierarchyFeature,
  [REPAIR_OPTION.DropOverlappingFeature]: PERSISTENCE_MESSAGES.repairDropOverlappingFeature,
  [REPAIR_OPTION.NormalizeSeries]: PERSISTENCE_MESSAGES.repairNormalizeSeries,
  [REPAIR_OPTION.DropOrphanHistory]:
    PERSISTENCE_MESSAGES.repairDropOrphanHistory,
  [REPAIR_OPTION.MaterializeOrphanHistory]:
    PERSISTENCE_MESSAGES.repairMaterializeOrphanHistory,
  [REPAIR_OPTION.DropDuplicateOwnerHistories]:
    PERSISTENCE_MESSAGES.repairDropDuplicateOwnerHistories,
  [REPAIR_OPTION.ReconcileVertexCoordinate]:
    PERSISTENCE_MESSAGES.repairReconcileVertexCoordinate,
  [REPAIR_OPTION.MoveRecordsToOwnSeries]: PERSISTENCE_MESSAGES.repairMoveRecordsToOwnSeries,
};

/** 選べる直し方。先頭が既定。知らせるだけの誤りでは空。 */
export function repairOptionsFor(inc: Inconsistency): RepairOption[] {
  const opt = (id: RepairOptionId): RepairOption => ({
    id,
    label: LABELS[id],
  });
  switch (inc.kind) {
    case INCONSISTENCY.MissingVertexReference:
      return [opt(REPAIR_OPTION.DropFeatureWithMissingVertex)];
    case INCONSISTENCY.TreeTopology:
      // どの年にも存在しない直轄領に、「最上位にする」は出さない。直轄領は上位領域の土地の
      // 残りなので、最上位にはならない。
      if (inc.detail === NEVER_EXISTS_DETAIL.DirectDomain) {
        return [opt(REPAIR_OPTION.KeepDirectDomainWithoutParent), opt(REPAIR_OPTION.DropTopologyFeature)];
      }
      return [opt(REPAIR_OPTION.DetachToTopLevel), opt(REPAIR_OPTION.DropTopologyFeature)];
    case INCONSISTENCY.ShapePreservation:
      // 直轄領を作れば、土地も地物も失わない。解けないときのために「そのまま残す」を次に置き、
      // 除外は最後に置く。形の無い末端地物には直轄領を作れない。
      if (inc.detail === SHAPE_DETAIL_LEAF_WITH_CHILDREN) {
        return [
          opt(REPAIR_OPTION.MaterializeDirectDomain),
          opt(REPAIR_OPTION.KeepLeafWithChildren),
          opt(REPAIR_OPTION.DropShapeRoleFeature),
        ];
      }
      // どの年にも下位領域の無い集約地物は、「そのまま残す」だけ。
      if (inc.detail === NEVER_EXISTS_DETAIL.Aggregate) {
        return [opt(REPAIR_OPTION.KeepEmptyAggregate)];
      }
      return [opt(REPAIR_OPTION.DropShapeRoleFeature)];
    case INCONSISTENCY.RingHierarchyInvalid:
      return [opt(REPAIR_OPTION.DropRingHierarchyFeature)];
    case INCONSISTENCY.TerminalExclusion:
    case INCONSISTENCY.AnchorSpatialOverlap:
      // 既定は「そのまま残す」。
      return [opt(REPAIR_OPTION.KeepOverlap), opt(REPAIR_OPTION.DropOverlappingFeature)];
    case INCONSISTENCY.TimeConflict:
      return [opt(REPAIR_OPTION.NormalizeSeries)];
    case INCONSISTENCY.OrphanHistory:
      // 既定は、地物ごとの歴史を作って残すこと。作った歴史は、元の歴史の位置に置く
      // （`affiliation/materialize.ts`）。末尾に足すと、同じ id の頂点の座標がどちらに決まるかが
      // 変わり、後から別の誤りが出る。
      return [
        opt(REPAIR_OPTION.MaterializeOrphanHistory),
        opt(REPAIR_OPTION.DropOrphanHistory),
      ];
    case INCONSISTENCY.DuplicateOwnerHistory:
      return [opt(REPAIR_OPTION.DropDuplicateOwnerHistories)];
    case INCONSISTENCY.VertexCoordinateDivergence:
      return [opt(REPAIR_OPTION.ReconcileVertexCoordinate)];
    case INCONSISTENCY.ForbiddenSharedVertex:
      // 頂点を共有できない組は直せない。選べる修復が無い行があると、そのファイルは開けない。
      return [];
    case INCONSISTENCY.RecordOutsideOwnSeries:
      return [opt(REPAIR_OPTION.MoveRecordsToOwnSeries)];
    case INCONSISTENCY.BrokenTerritoryRing:
      return []; // 修復の行に含めない。
    case INCONSISTENCY.WorldCirclingRing:
      return []; // 知らせるだけで、修復の行に含めない。
    case INCONSISTENCY.LineZeroLengthEdge:
      return []; // 知らせるだけで、修復の行に含めない。
    case INCONSISTENCY.UnsharedSeam:
      return []; // 共有頂点でつながっていない境は、知らせるだけにする。アプリの確定でも残ることがある。
  }
}

/** すべての歴史の錨の地物を、`transform` で書き換える。 */
function mapSnapshotFeatures(
  project: DomainProject,
  transform: (features: readonly Feature[]) => Feature[],
): DomainProject {
  let changed = false;
  const histories = project.histories.map((h) => {
    let historyChanged = false;
    const entries = h.series.entries.map((entry) => {
      const before = entry.anchor.snapshot.features;
      const features = transform(before);
      if (features.length === before.length && features.every((f, i) => f === before[i])) return entry;
      historyChanged = true;
      return { ...entry, anchor: { ...entry.anchor, snapshot: { ...entry.anchor.snapshot, features } } };
    });
    if (!historyChanged) return h;
    changed = true;
    return { ...h, series: { ...h.series, entries } };
  });
  // 変更がなければ履歴の参照を保つ。修復の流れは、履歴が変わった場合にだけ重複を再検査する。
  return changed ? { ...project, histories } : project;
}

/**
 * 地物 `ids` を、全部の年から、その歴史ごと除く。歴史を残すと、持ち主の居ない歴史になる。
 * 除いた地物を上位領域にしていた地物は、最上位にする。
 *
 * 除く地物の歴史の錨に、ほかの地物が載っていないことを前提にする。載っていると、
 * その記録も消える。修復の画面は、記録をそれぞれの歴史へ移す行を先に当てるので、ここではもう
 * 載っていない。
 */
function dropFeatures(project: DomainProject, ids: readonly FeatureId[]): DomainProject {
  const drop = new Set<FeatureId>(ids);
  const histories = project.histories
    .filter((h) => !drop.has(h.featureId))
    .map((h) => ({
      featureId: h.featureId,
      series: {
        entries: h.series.entries.map((e) => {
          const before = e.anchor.snapshot;
          // 除いた地物を指す `parentId` を外す。
          const kept = before.features.filter((f) => !drop.has(f.id));
          // 除いた地物だけが使っていた頂点も落とす。
          const vertices =
            kept.length === before.features.length
              ? before.vertices
              : pruneVertexStore(before.vertices, kept);
          return withEntrySnapshot(e, { features: scrubReferences(kept, drop), vertices });
        }),
      },
    }));
  return { ...project, histories };
}

/** 地物 `ids` を、全部の年で最上位にする。 */
function detachToTopLevel(project: DomainProject, ids: readonly FeatureId[]): DomainProject {
  const detach = new Set<FeatureId>(ids);
  return mapSnapshotFeatures(project, (features) =>
    // 直轄領の印も外す。
    features.map((f) => (detach.has(f.id) ? withVanishedParentDetached(f) : f)),
  );
}

/** 歴史の錨を時刻の順に並べ直す。 */
function normalizeHistories(
  project: DomainProject,
  featureIds: readonly FeatureId[],
  calendar: Calendar,
): DomainProject {
  const target = new Set<FeatureId>(featureIds);
  const histories: FeatureHistory[] = project.histories.map((h) =>
    target.has(h.featureId)
      ? { featureId: h.featureId, series: normalizeSeries(h.series.entries, calendar) }
      : h,
  );
  return { ...project, histories };
}

/** 持ち主の居ない歴史を除く。 */
function dropHistories(project: DomainProject, ids: readonly FeatureId[]): DomainProject {
  const drop = new Set<FeatureId>(ids);
  // 同じ id で持ち主の居る歴史もありうるので、id だけで除かない。
  return {
    ...project,
    histories: project.histories.filter((h) => !(drop.has(h.featureId) && isOrphanHistory(h))),
  };
}

/** 同じ地物の歴史が 2 本以上あれば、先の 1 本だけを残す。 */
function dropDuplicateOwnerHistories(
  project: DomainProject,
  ids: readonly FeatureId[],
): DomainProject {
  const targets = new Set<FeatureId>(ids);
  const seen = new Set<FeatureId>();
  const histories = project.histories.filter((h) => {
    if (!targets.has(h.featureId)) return true;
    if (seen.has(h.featureId)) return false;
    seen.add(h.featureId);
    return true;
  });
  return { ...project, histories };
}

/** 食い違いの候補 1 件（その年に効いている錨の、その頂点の版）。 */
interface VertexVersion {
  readonly body: Vertex;
  readonly history: FeatureHistory;
  readonly entry: AnchorEntry;
  /** その歴史の錨の地物がこの頂点を参照している（参照していない版は別の歴史の錨から紛れ込んだ写し）。 */
  readonly cited: boolean;
}

/**
 * ある座標が、その歴史でいつから続いているか。`moved` は、1 つ古い歴史の錨では頂点が別の
 * 点にあったか（その年に動かした記録か）。経度の +180 度と −180 度は同じ点とみなす
 * （`samePointAcrossSeam`）。違う点とみなすと、動かしていないのに動かしたことになり、
 * 本当に動かした座標が元に戻る。
 *
 * 古い歴史の錨でも、地物がこの頂点を使っているかを確かめる。使っていない頂点の座標は、
 * そこに頂点があった記録ではない。使っていない歴史の錨に着いたら、そこで止まる。いまの座標をどの
 * 地物も使っていないときは、頂点の表だけで比べる。
 */
function versionRecord(
  version: VertexVersion,
  calendar: Calendar,
  citedIn: (entry: AnchorEntry) => ReadonlySet<VertexId>,
): { readonly since: TimePoint; readonly moved: boolean } {
  const earlier = version.history.series.entries
    .filter((e) => compare(e.start, version.entry.start, calendar) < 0)
    .sort((a, b) => compare(b.start, a.start, calendar));
  let since = version.entry.start;
  for (const e of earlier) {
    const body = getVertex(e.anchor.snapshot.vertices, version.body.id);
    if (body === undefined) return { since, moved: false };
    if (version.cited && !citedIn(e).has(version.body.id)) return { since, moved: false };
    if (!samePointAcrossSeam(body.coordinate, version.body.coordinate)) return { since, moved: true };
    since = e.start;
  }
  return { since, moved: false };
}

/**
 * 同じ年に効いている座標のうち、正しいとみなす 1 つを選ぶ。
 *
 * 1. 地物が使っている座標があれば、使われていないものは選ばない
 * 2. 動かした記録があれば、いちばん新しく動かしたもの
 * 3. 無ければ、いちばん古くから続くもの。後から現れた地物は、動かす前の座標を
 *    写していることがある
 * 4. それでも決まらなければ、並びの先のもの
 */
function canonicalVersion(
  versions: readonly VertexVersion[],
  calendar: Calendar,
  citedIn: (entry: AnchorEntry) => ReadonlySet<VertexId>,
): VertexVersion {
  const pool = versions.some((v) => v.cited) ? versions.filter((v) => v.cited) : versions;
  let best = pool[0]!;
  let bestRecord = versionRecord(best, calendar, citedIn);
  for (const candidate of pool.slice(1)) {
    const record = versionRecord(candidate, calendar, citedIn);
    const order = compare(record.since, bestRecord.since, calendar);
    const better =
      record.moved !== bestRecord.moved
        ? record.moved
        : record.moved
          ? order > 0
          : order < 0;
    if (better) {
      best = candidate;
      bestRecord = record;
    }
  }
  return best;
}

/** 2 つの書き換え表が同じか（同じなら錨を割らない）。 */
function sameRewrites(
  a: ReadonlyMap<VertexId, WorldCoordinate>,
  b: ReadonlyMap<VertexId, WorldCoordinate>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [id, coordinate] of a) {
    const other = b.get(id);
    if (other === undefined || !coordinatesEqual(coordinate, other)) return false;
  }
  return true;
}

/**
 * 共有頂点の座標の食い違いを直す。
 *
 * 同じ頂点が年によって別の場所にあるのは、正しい形である（`editing/vertex-carry-forward.ts`）。
 * 直すのは、同じ年に効いている歴史の錨どうしで座標が違うものだけである。食い違っていない頂点と
 * 年の座標は変えない。
 *
 * 1 つの歴史の錨が、直す年と直さない年にまたがるなら、境目で分ける。
 *
 * 全部の頂点と年を 1 度に直す。1 つずつ直すと、途中の形に新しい重なりができて、
 * 修復が進まなくなる。
 */
function reconcileVertexCoordinates(project: DomainProject, calendar: Calendar): DomainProject {
  const slicesByEntry = new Map<
    AnchorEntry,
    { readonly time: TimePoint; readonly rewrites: Map<VertexId, WorldCoordinate> }[]
  >();
  const citedByEntry = new Map<AnchorEntry, ReadonlySet<VertexId>>();
  const citedIn = (entry: AnchorEntry): ReadonlySet<VertexId> => {
    let cited = citedByEntry.get(entry);
    if (cited === undefined) {
      cited = new Set(entry.anchor.snapshot.features.flatMap((f) => [...referencedVertexIds(f)]));
      citedByEntry.set(entry, cited);
    }
    return cited;
  };

  for (const time of distinctAnchorTimes(project.histories, calendar)) {
    const versionsById = new Map<VertexId, VertexVersion[]>();
    const rewritesAt = new Map<AnchorEntry, Map<VertexId, WorldCoordinate>>();
    for (const history of project.histories) {
      const res = resolveAt(history.series, time, calendar);
      if (res.kind !== 'present') continue;
      const entry = res.entry;
      const rewrites = new Map<VertexId, WorldCoordinate>();
      rewritesAt.set(entry, rewrites);
      const slices = slicesByEntry.get(entry) ?? [];
      slices.push({ time, rewrites });
      slicesByEntry.set(entry, slices);
      const cited = citedIn(entry);
      for (const body of entry.anchor.snapshot.vertices.byId.values()) {
        const versions = versionsById.get(body.id);
        const version = { body, history, entry, cited: cited.has(body.id) };
        if (versions === undefined) versionsById.set(body.id, [version]);
        else versions.push(version);
      }
    }
    for (const versions of versionsById.values()) {
      const first = versions[0]!.body.coordinate;
      if (versions.every((v) => quantizedEqual(first, v.body.coordinate))) continue; // 検出と同じ判定。
      const canonical = canonicalVersion(versions, calendar, citedIn).body;
      for (const v of versions) {
        if (coordinatesEqual(v.body.coordinate, canonical.coordinate)) continue;
        rewritesAt.get(v.entry)!.set(v.body.id, canonical.coordinate);
      }
    }
  }

  const withRewrites = (
    entry: AnchorEntry,
    rewrites: ReadonlyMap<VertexId, WorldCoordinate>,
  ): AnchorSnapshot => {
    const snapshot = entry.anchor.snapshot;
    if (rewrites.size === 0) return snapshot;
    const byId = new Map(snapshot.vertices.byId);
    for (const [id, coordinate] of rewrites) byId.set(id, createVertex(id, coordinate));
    return { features: snapshot.features, vertices: { byId } };
  };

  let changed = false;
  const histories = project.histories.map((history) => {
    const out: AnchorEntry[] = [];
    let touched = false;
    for (const entry of history.series.entries) {
      const slices = slicesByEntry.get(entry);
      if (slices === undefined || slices.every((s) => s.rewrites.size === 0)) {
        out.push(entry);
        continue;
      }
      touched = true;
      // 書き換えの同じ断面をつなぎ、変わる年で割る。
      const pieces: { time: TimePoint; rewrites: ReadonlyMap<VertexId, WorldCoordinate> }[] = [];
      for (const slice of slices) {
        const last = pieces[pieces.length - 1];
        if (last === undefined || !sameRewrites(last.rewrites, slice.rewrites)) pieces.push(slice);
      }
      pieces.forEach((piece, i) => {
        const snapshot = withRewrites(entry, piece.rewrites);
        const next = pieces[i + 1];
        const anchor =
          i === 0
            ? createAnchor(entry.anchor.id, snapshot)
            : withUniqueAnchorId(
                [...history.series.entries, ...out],
                createAnchor(deriveAnchorId(history.featureId, piece.time), snapshot),
              );
        const end = next === undefined ? entry.end : next.time;
        // 元の年の部分は元の印のままにする。分割してできた部分の印は、理由の表で決める。
        out.push(i === 0
          ? copyAnchorEntry(entry, anchor, entry.start, end)
          : splitOffEntry('coordinateRepaired', entry, anchor, piece.time, end));
      });
    }
    if (!touched) return history;
    changed = true;
    return { featureId: history.featureId, series: { entries: out } };
  });
  if (!changed) return project;
  // 極の隣の頂点の経度が変わると、極までの国境も変わる。食い違っていた座標に戻さないよう、
  // 元の記録は渡さずにそろえる。
  return alignPoleCorners({ ...project, histories: [] }, { ...project, histories }, calendar);
}

/** 重なりの行で除く地物。画面の説明と実際の修復で同じ対象を引く。 */
export function overlapDropTarget(ids: readonly FeatureId[]): FeatureId | undefined {
  return ids[0];
}

/** 重なっている 2 つのうち、先のほうを除く。 */
function dropOneOfPair(project: DomainProject, ids: readonly FeatureId[]): DomainProject {
  const first = overlapDropTarget(ids);
  return first === undefined ? project : dropFeatures(project, [first]);
}

/**
 * 下位領域を持つ末端地物を、そうなっている全部の歴史の錨で、集約地物と直轄領に作り替える
 * （`promotion/materialize-over-time.ts`）。ほかの直轄領は使い回さず、新しく作る。形を
 * 求められないか、土地の面積が変わるなら、入力をそのまま返す。画面に「直せなかった」と表示する。
 */
function materializeDirectDomain(
  input: DomainProject,
  inc: Inconsistency,
  calendar: Calendar,
): DomainProject {
  const targetId = inc.featureIds[0];
  if (targetId === undefined) return input;
  return materializeDirectDomainOverTime(input, targetId, calendar);
}

/**
 * 持ち主のいない歴史に載っている地物を、地物ごとの歴史へ移す（`moveRecordsOutOf`）。歴史の無い
 * 地物には新しく作成し、既にある地物には、その歴史に無い年の記録を追加する。移した
 * 歴史の錨はまとめない。空になった歴史は取り除き、いなくなった持ち主を指す所属は外す。
 */
function materializeOrphanHistories(
  project: DomainProject,
  ownerIds: readonly FeatureId[],
  calendar: Calendar,
): DomainProject {
  return materializeOrphanHistoriesWithReport(project, ownerIds, calendar).project;
}

function materializeOrphanHistoriesWithReport(
  project: DomainProject,
  ownerIds: readonly FeatureId[],
  calendar: Calendar,
): { readonly project: DomainProject; readonly discarded: number } {
  // 同じ id で持ち主の居る歴史からは移さない。
  const owners = new Set<FeatureId>(ownerIds);
  const isTarget = (h: FeatureHistory): boolean => owners.has(h.featureId) && isOrphanHistory(h);
  const lifted = moveRecordsOutOf(project.histories, isTarget, calendar);
  // 移した後も持ち主のいない歴史には、もう必要な記録が残っていないので除外する。
  const remaining = lifted.histories.filter((h) => !isTarget(h));
  const moved: DomainProject = { ...project, histories: remaining };

  // 除いた持ち主を指す所属を外す。残すと、別の誤りになる。
  const dangling = recordsWithVanishedParent(moved.histories, featureIdsInAnyAnchor(moved.histories)).map(
    (r) => r.featureId,
  );
  return {
    project: dangling.length === 0 ? moved : detachToTopLevel(moved, dangling),
    discarded: lifted.discarded,
  };
}

/** 記録を変えずに残す直し方。読み込みは、その誤りを残したまま開く。 */
export const KEEP_REPAIR_OPTIONS: ReadonlySet<RepairOptionId> = new Set<RepairOptionId>([
  REPAIR_OPTION.KeepLeafWithChildren,
  REPAIR_OPTION.KeepOverlap,
  REPAIR_OPTION.KeepEmptyAggregate,
  REPAIR_OPTION.KeepDirectDomainWithoutParent,
]);

/**
 * 読み込みのときに、修復の画面を出さずに適用してよい修復方法。どの年の見え方も変わらず、記録も
 * 捨てないときだけ適用する（{@link autoRepairOnLoad}）。修復の画面から同じ修復方法を選ぶと、同じ
 * 年に内容の違う記録があれば、片方を捨てることがある。
 */
export const AUTO_APPLY_REPAIR_OPTIONS: ReadonlySet<RepairOptionId> = new Set<RepairOptionId>([
  REPAIR_OPTION.MoveRecordsToOwnSeries,
]);

/**
 * 持ち主ではない地物の記録を、その地物の歴史へ移す。どの行に当てても、全部の歴史を 1 度に直す。
 * 行ごとに直すと、先に当てた行で捨てる記録が、後の行に隠れて増えることがある。
 */
function moveRecordsToOwnSeries(
  project: DomainProject,
  calendar: Calendar,
): { readonly project: DomainProject; readonly discarded: number } {
  const lifted = liftRecordsToOwnSeries(project.histories, calendar);
  if (lifted.histories === project.histories) return { project, discarded: 0 };
  return { project: { ...project, histories: lifted.histories }, discarded: lifted.discarded };
}

/** {@link autoRepairOnLoad} の結果。 */
export interface AutoRepairOnLoad {
  /** 揃えた後のプロジェクト（当てなかったときは入力そのもの）。 */
  readonly project: DomainProject;
  /** 新しく自分の歴史の錨を持った地物の数。 */
  readonly createdCount: number;
  /** もとから自分の歴史があり、ほかの歴史にあった記録をそこへ移した地物の数。 */
  readonly mergedCount: number;
}

/**
 * 読み込みのときに、修復の画面を出さずに直せる分を直す。どの年の見え方も変わらないときだけ直し、
 * そうでなければ入力をそのまま返して、修復の画面に任せる。
 *
 * 次のときは直さない。
 *
 * - 同じ年に中身の違う記録が 2 か所にあり、片方を捨てることになる
 * - 持ち主の居ない歴史が変わる。どうするかは、利用者が修復の画面で選ぶ
 */
export function autoRepairOnLoad(project: DomainProject, calendar: Calendar): AutoRepairOnLoad {
  const rows = detectRecordsOutsideOwnSeries(project.histories).filter((inc) =>
    repairOptionsFor(inc).some((o) => AUTO_APPLY_REPAIR_OPTIONS.has(o.id)),
  );
  const unchanged: AutoRepairOnLoad = { project, createdCount: 0, mergedCount: 0 };
  if (rows.length === 0) return unchanged;
  const lifted = liftRecordsToOwnSeries(project.histories, calendar);
  if (lifted.discarded > 0) return unchanged;
  const after = new Set<FeatureHistory>(lifted.histories);
  if (project.histories.some((h) => isOrphanHistory(h) && !after.has(h))) return unchanged;
  return {
    project: { ...project, histories: lifted.histories },
    createdCount: lifted.createdIds.length,
    mergedCount: lifted.mergedIds.length,
  };
}

/** 選べる直し方と、並びを変えた理由の文。 */
export interface RepairOptionsInContext {
  readonly options: readonly RepairOption[];
  readonly note?: string;
}

/** 子を持つ末端地物の行で、既定を「そのまま残す」にしたときの 1 行の理由（文は表から取得する）。 */
export const KEEP_LEAF_WITH_CHILDREN_NOTE = PERSISTENCE_MESSAGES.repairKeepLeafWithChildrenNote;

/** 「下位領域を持つ末端」の行の既定。 */
export const LEAF_DEFAULT = {
  /** 直轄領を作る。 */
  Materialize: 'materialize',
  /** そのまま残す: 直轄領を作っても解けない（理由の 1 行を付ける）。 */
  KeepUnsolvable: 'keep-unsolvable',
  /** そのまま残す: ほかの行の修復だけで解消できる（直轄領を作ると、不要な地物が増える）。 */
  KeepSolvedByOthers: 'keep-solved-by-others',
} as const;

export type LeafDefault = (typeof LEAF_DEFAULT)[keyof typeof LEAF_DEFAULT];

/**
 * プロジェクトに合わせて並べた、選べる直し方。
 *
 * 1. 下位領域を持つ末端地物では、`leafDefault` を先頭にする。どちらが既定になるかは、
 *    ほかの行も直した結果で決まるので、`ui/file-ops/repair-flow.ts` の `buildRepairRows` が
 *    渡す。
 * 2. 前に選んで直らなかった方法（`tried`）は、先頭から外す。
 *
 * 記録を除く方法は、既定にしない。残りがそれだけなら、前に選んだ方法を先頭に残し、
 * 理由の文を付ける。
 */
export function repairOptionsInContext(
  inc: Inconsistency,
  leafDefault: LeafDefault,
  tried: readonly RepairOptionId[] = [],
): RepairOptionsInContext {
  const settled = optionsSettledForLeafWithChildren(inc, leafDefault);
  return tried.length === 0 ? settled : withTriedOptionsMoved(settled, tried);
}

/** 「下位領域を持つ末端」の行か。 */
export function isLeafWithChildren(inc: Inconsistency): boolean {
  return (
    inc.kind === INCONSISTENCY.ShapePreservation &&
    inc.detail === SHAPE_DETAIL_LEAF_WITH_CHILDREN &&
    inc.featureIds[0] !== undefined
  );
}

/** {@link repairOptionsInContext} の 1。 */
function optionsSettledForLeafWithChildren(
  inc: Inconsistency,
  leafDefault: LeafDefault,
): RepairOptionsInContext {
  const options = repairOptionsFor(inc);
  if (leafDefault !== LEAF_DEFAULT.Materialize && isLeafWithChildren(inc)) {
    const keep = options.find((o) => o.id === REPAIR_OPTION.KeepLeafWithChildren);
    if (keep === undefined) return { options };
    return {
      options: [keep, ...options.filter((o) => o.id !== REPAIR_OPTION.KeepLeafWithChildren)],
      ...(leafDefault === LEAF_DEFAULT.KeepUnsolvable ? { note: KEEP_LEAF_WITH_CHILDREN_NOTE } : {}),
    };
  }
  return { options };
}

/** 記録を除く方法か。 */
function isDropOption(optionId: RepairOptionId): boolean {
  return optionId.startsWith('drop-');
}

/**
 * {@link repairOptionsInContext} の 2。まだ選んでいない方法、選んだ方法、記録を除く方法の順に
 * 並べる。
 */
function withTriedOptionsMoved(
  settled: RepairOptionsInContext,
  tried: readonly RepairOptionId[],
): RepairOptionsInContext {
  const wasTried = (o: RepairOption): boolean => tried.includes(o.id);
  if (!settled.options.some(wasTried)) return settled;
  const fresh = settled.options.filter((o) => !wasTried(o) && !isDropOption(o.id));
  const retried = settled.options.filter((o) => wasTried(o) && !isDropOption(o.id));
  const drops = settled.options.filter((o) => isDropOption(o.id));
  return {
    options: [...fresh, ...retried, ...drops],
    // 記録を除く方法の無い誤りもある。
    note:
      fresh.length > 0 || drops.length === 0
        ? PERSISTENCE_MESSAGES.repairTriedMovedNote
        : PERSISTENCE_MESSAGES.repairTriedOnlyDropNote,
  };
}

/**
 * 下位領域を持つ末端地物に、直轄領を作れないか。実際に適用してみて、変わらなければ
 * 作れないとみなす。保存の前の確認で使う。修復の画面の既定値は、ほかの行も直した結果で決める
 * （`ui/file-ops/repair-flow.ts` の `buildRepairRows`）。
 */
export function leafWithChildrenCannotSettle(
  project: DomainProject,
  inc: Inconsistency,
  calendar: Calendar,
): boolean {
  return materializeDirectDomain(project, inc, calendar) === project;
}

/** {@link applyRepair} と同じ直し方を当て、捨てた記録の件数も返す。 */
export function applyRepairWithReport(
  project: DomainProject,
  inc: Inconsistency,
  optionId: RepairOptionId,
  calendar: Calendar,
): { readonly project: DomainProject; readonly discardedRecords: number } {
  if (
    optionId === REPAIR_OPTION.MaterializeOrphanHistory &&
    repairOptionsFor(inc).some((o) => o.id === optionId)
  ) {
    const done = materializeOrphanHistoriesWithReport(project, inc.featureIds, calendar);
    return { project: done.project, discardedRecords: done.discarded };
  }
  if (
    optionId === REPAIR_OPTION.MoveRecordsToOwnSeries &&
    repairOptionsFor(inc).some((o) => o.id === optionId)
  ) {
    const done = moveRecordsToOwnSeries(project, calendar);
    return { project: done.project, discardedRecords: done.discarded };
  }
  return { project: applyRepair(project, inc, optionId, calendar), discardedRecords: 0 };
}

/** 選んだ直し方を当てたプロジェクトを返す。 */
export function applyRepair(
  project: DomainProject,
  inc: Inconsistency,
  optionId: RepairOptionId,
  calendar: Calendar,
): DomainProject {
  // その誤りに出していない直し方なら、何もしない。`optionId` だけで分岐すると、関係の無い地物を
  // 消すことがある。
  if (!repairOptionsFor(inc).some((o) => o.id === optionId)) return project;
  switch (optionId) {
    case REPAIR_OPTION.DropFeatureWithMissingVertex:
    case REPAIR_OPTION.DropTopologyFeature:
    case REPAIR_OPTION.DropShapeRoleFeature:
    case REPAIR_OPTION.DropRingHierarchyFeature:
      return dropFeatures(project, inc.featureIds);
    case REPAIR_OPTION.MaterializeDirectDomain:
      return materializeDirectDomain(project, inc, calendar);
    case REPAIR_OPTION.KeepLeafWithChildren:
    case REPAIR_OPTION.KeepOverlap:
    case REPAIR_OPTION.KeepEmptyAggregate:
    case REPAIR_OPTION.KeepDirectDomainWithoutParent:
      return project; // 記録を変えない（読み込みの流れが、この行を残したまま開く）。
    case REPAIR_OPTION.DetachToTopLevel:
      return detachToTopLevel(project, inc.featureIds);
    case REPAIR_OPTION.DropOverlappingFeature:
      return dropOneOfPair(project, inc.featureIds);
    case REPAIR_OPTION.NormalizeSeries:
      return normalizeHistories(project, inc.featureIds, calendar);
    case REPAIR_OPTION.MaterializeOrphanHistory:
      return materializeOrphanHistories(project, inc.featureIds, calendar);
    case REPAIR_OPTION.DropOrphanHistory:
      return dropHistories(project, inc.featureIds);
    case REPAIR_OPTION.DropDuplicateOwnerHistories:
      return dropDuplicateOwnerHistories(project, inc.featureIds);
    case REPAIR_OPTION.ReconcileVertexCoordinate:
      return reconcileVertexCoordinates(project, calendar);
    case REPAIR_OPTION.MoveRecordsToOwnSeries:
      return moveRecordsToOwnSeries(project, calendar).project;
  }
}
