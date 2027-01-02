// 分割と穴あけの確定。どちらも {@link applyCarve} を通り、違うのは提案の詰め替えと、形を差し替える
// 関数だけ。

import { createAnchorSnapshot, type Anchor, type AnchorSnapshot } from '../anchor';
import { applyPastEdit, resolveAt } from '../anchor-series';
import { compare as compareTime } from '../time/normalized';
import { landOfShape, sameLand } from '../promotion/land';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import { asVertexId, idToString, stringTupleKey, type FeatureId, type RingId, type VertexId } from '../ids';
import {
  FEATURE_KIND,
  pruneVertexStore,
  referencedVertexIds,
  withLeafShape,
  type Feature,
  type LeafFeature,
} from '../feature';
import { createVertex, createVertexStore, getVertex, type Vertex, type VertexStore } from '../vertex';
import type { EditProposal } from '../consistency/types';
import { MSG_SPLIT_OPERATION_NAME } from '../knife/messages';
import type { SplitSharedEdgeCut, SplitEditProposal } from '../knife/proposal';
import { liesMidEdge } from '../knife/split-geometry';
import { MSG_DRILL_OPERATION_NAME } from '../drill/messages';
import type { DrillEditProposal } from '../drill/proposal';
import type { Ring } from '../ring';
import type { VertexRemap } from '../shared-vertex';
import { ORIGIN_KIND, withOrigins, type OriginKind } from '../feature-origin';
import { ringEdgeWay, wayOfShortRingEdge, type EdgeWay } from './edge-way';
import { insertVertexIntoAreaEdge, shareAlongBorders, shareSplitVertices, unmovingVerticesAt, type StoredFace } from './shared-edge-insert';
import type { WorldCoordinate } from '../coordinate';
import { longEdgeSplitPoints } from '../geo/long-edge';
import { anchorLonToRef, samePointAcrossSeam, samePointKey, storedCoordinate } from '../geo/seam';
import {
  NOT_APPLIED,
  hasUncutEdge,
  insertCollinearVertex,
  insertSeamsIntoFeature,
  liesMidWay,
  placedAlongLongWay,
  renameVertexAtSamePoint,
  storeHoldsAny,
  vertexIdLists,
  edgeOverTime,
  wayFrom,
  type CollinearEdge,
  type EdgeOverTime,
  type EdgeHolderOptions,
  type SeamInsertion,
  type VertexRename,
} from './shape-neutral-vertex';
import { repointThroughRemap } from './vertex-repoint';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { snapshotBreaksRingHierarchy } from './edge-insert-guards';
import { renameInSnapMarks, type SnapMark } from '../snap-mark';
import { collectRawIds, lazyMint } from '../project-ids';
import { findHistoryIn } from './containing-history';
import { featurePresence, insideAny, mergeIntervals } from '../affiliation/series-intervals';
import {
  anchorFor,
  snapshotOrEmpty,
  singleAnchorSeries,
  withHistories,
  reshapeInOwnHistory,
  carryIntoLaterAnchors,
} from './anchor-write';
import { dissolvedStayAt, editDissolvedAt, releaseDissolvedAt, type DissolvedStay } from '../affiliation/dissolved-direct-domain';
import { existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
import { laterShapesOf, soleDirectDomainAt } from '../hierarchy/sole-direct-domain';
import { followPieceVertices } from './vertex-track-follow';
import {
  remappedOldIds,
  repointSnapshotWhereUnmoved,
  applyVertexRemapToHistories,
  everyFeature,
} from './vertex-remap-snap';
import {
  revertsToLeafFrom,
  materializeDestinationDirectDomain,
} from './parent-settle';

/**
 * 分割を確定する。元の地物を引き継ぐ側は、その年の形だけが変わる。残りの部分は、同じ年に始まる
 * 新しい地物になる。その年に元の地物が存在しなければ `root` をそのまま返す。
 */
export function applySplitProposal(
  root: DomainProject,
  proposal: EditProposal<SplitEditProposal>,
  calendar: Calendar,
): DomainProject {
  const { snapshot, anchorTime } = proposal;
  return applyCarve(
    root,
    {
      inheritorFeatureId: snapshot.inheritorFeatureId,
      reshape: (feature) => applyInheritorShape(feature, snapshot),
      newFeatures: snapshot.newFeatures,
      vertices: snapshot.vertices,
      vertexRemap: snapshot.vertexRemap,
      sharedEdgeCuts: snapshot.sharedEdgeCuts,
      operation: MSG_SPLIT_OPERATION_NAME,
      originKind: ORIGIN_KIND.Split,
    },
    anchorTime,
    calendar,
  );
}

/** 元の地物が、いまと同じ形に戻る（か、存在しなくなる）時点。無ければ null。 */
function identicalLaterEnd(
  root: DomainProject,
  featureId: FeatureId,
  anchorTime: TimePoint,
  calendar: Calendar,
): TimePoint | null {
  const found = findHistoryIn(root.histories, featureId);
  if (found === undefined) return null;
  const at = resolveAt(found.history.series, anchorTime, calendar);
  if (at.kind !== 'present') return null;
  const base = at.entry.anchor.snapshot.features.find((f) => f.id === featureId);
  if (base?.kind !== FEATURE_KIND.Leaf) return null;
  const baseShape = landOfShape(base.shape, at.entry.anchor.snapshot.vertices);
  if (baseShape === undefined) return null;
  const entries = found.history.series.entries;
  let identicalStart: TimePoint | null = null;
  for (const entry of entries) {
    if (compareTime(entry.start, anchorTime, calendar) <= 0) continue;
    const later = entry.anchor.snapshot.features.find((f) => f.id === featureId);
    if (later?.kind !== FEATURE_KIND.Leaf) continue;
    const shape = landOfShape(later.shape, entry.anchor.snapshot.vertices);
    if (shape !== undefined && sameLand(baseShape, shape)) {
      identicalStart = entry.start;
      break;
    }
  }
  if (identicalStart === null) return null;
  // 同じ形の錨より前に元の地物が存在しなくなるなら、そこで終わる。見るのは自分の履歴だけ。
  const until = presentUntil(found.history, anchorTime, calendar);
  return until !== null && compareTime(until, identicalStart, calendar) < 0 ? until : identicalStart;
}

/** `at` から続けて存在する期間の終わり。終わりが無いか、その時点に存在しなければ null。 */
function presentUntil(history: FeatureHistory, at: TimePoint, calendar: Calendar): TimePoint | null {
  return featurePresence([history], history.featureId, calendar).find((iv) => insideAny(at, [iv], calendar))?.end ?? null;
}

/** 分割・穴あけでできる地物が、途中の年で終わるときの予告。 */
export interface CarveEnd {
  readonly end: TimePoint;
  /**
   * 終わる時点より古い年に、元の地物の別の記録か、存在しない期間がある。重なりの解決によっては、
   * もっと古い年に終わる。
   */
  readonly mayEndEarlier: boolean;
}

/**
 * 分割・穴あけでできる地物が終わる時点。終わらなければ null。解散した国の直轄領は、直轄領に戻る
 * 年で区切る（{@link editDissolvedAt}）。直轄領だけの国は、国と直轄領の両方の記録で調べる
 * （{@link carveTarget}）。
 */
export function carveEndOf(
  root: DomainProject,
  featureId: FeatureId,
  anchorTime: TimePoint,
  calendar: Calendar,
): CarveEnd | null {
  const { owner, stay } = carveTarget(root, featureId, anchorTime, calendar);
  const read = stay === undefined
    ? root
    : { ...root, histories: releaseDissolvedAt(root.histories, [owner], anchorTime, calendar) };
  const later = identicalLaterEnd(read, owner, anchorTime, calendar);
  const stopsAt = stay?.stopsAt ?? null;
  const end = stopsAt !== null && (later === null || compareTime(stopsAt, later, calendar) <= 0) ? stopsAt : later;
  if (end === null) return null;
  const own = findHistoryIn(read.histories, owner)?.history;
  const changes = [
    ...(own === undefined ? [] : [...own.series.entries.map((e) => e.start), presentUntil(own, anchorTime, calendar)]),
    ...laterShapesOf(read.histories, featureId, anchorTime, calendar).map((s) => s.start),
  ];
  const mayEndEarlier = changes.some(
    (time) => time !== null && compareTime(time, anchorTime, calendar) > 0 && compareTime(time, end, calendar) < 0,
  );
  return { end, mayEndEarlier };
}

/**
 * 分割と穴あけを確定するための入力データ（{@link applyCarve}）。2 つの形は 1 つの頂点の表から
 * 作られていて、境の頂点は同じ番号を参照する。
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
  /** 元の番号から新しい番号への対応（隣の面の参照を付け替える）。 */
  readonly vertexRemap: VertexRemap;
  /** 元の辺の途中にできた頂点（その辺を共有する隣の面情報の辺にも入れる。FR-95）。 */
  readonly sharedEdgeCuts: readonly SplitSharedEdgeCut[];
  /** 断りの文に入れる操作の名前（分割・穴あけ）。 */
  readonly operation: string;
  /** 新しくできる地物の元の記録に書く操作（`feature-origin.ts`）。 */
  readonly originKind: OriginKind;
}

/**
 * 分割と穴あけの確定。元の地物は自分の錨のその年の形だけを変え（{@link reshapeInOwnHistory}）、
 * 新しい地物は同じ年に始まる自分の歴史を持つ。
 *
 * 切り口は、その辺を引く全部の年の錨へ、錨を増やさずに入れる。番号を作り直すのは、新しい地物が
 * 引く角のうち使い回せないものだけ（{@link keepOriginalVertexIds}）。元の地物がその年に
 * 存在しなければ `root` をそのまま返す。
 */
function applyCarve(
  root: DomainProject,
  proposed: CarveSnapshot,
  anchorTime: TimePoint,
  calendar: Calendar,
): DomainProject {
  const { inheritorFeatureId, newFeatures, originKind } = proposed;
  // 形を書き込む系列だけを替える。新しい面の所属と、元の地物として記す番号は国のもの。
  const { owner, stay } = carveTarget(root, inheritorFeatureId, anchorTime, calendar);
  const target = owner === inheritorFeatureId ? proposed : { ...proposed, inheritorFeatureId: owner };
  const carved = editDissolvedAt(root, owner, anchorTime, calendar, (r) => writeCarve(r, target, anchorTime, calendar), stay);
  if (carved === root) return root;
  return withOrigins(
    root,
    carved,
    { kind: originKind, featureIds: newFeatures.map((f) => f.id), sourceIds: [inheritorFeatureId] },
    anchorTime,
    calendar,
  );
}

/**
 * 形を書き込む地物と、結果が止まる年。直轄領だけの国では、国か直轄領の新しい錨の年に、国の土地が
 * 現在と同じなら、その年で新しい部分が終わる。それより古い年に国が存在しなくなるなら、そこで
 * 終わる。違う土地との重なりは、重なりの解決に任せる。
 */
export function carveTarget(
  root: DomainProject,
  id: FeatureId,
  time: TimePoint,
  calendar: Calendar,
): { owner: FeatureId; stay: DissolvedStay | undefined } {
  const single = soleDirectDomainAt(root.histories, id, time, calendar);
  if (single === undefined) return { owner: id, stay: dissolvedStayAt(root.histories, id, time, calendar) };
  const { domain: { id: owner, shape }, vertices } = single;
  const now = landOfShape(shape, vertices);
  const same = now === undefined ? undefined : laterShapesOf(root.histories, id, time, calendar).find((s) => {
    const land = s.anchored ? landOfShape(s.leaf.shape, s.vertices) : undefined;
    return land !== undefined && sameLand(now, land);
  });
  if (same === undefined) return { owner, stay: undefined };
  // 国が解散して直轄領だけが残る年は、土地が続いている。
  const index = existenceIndexOf(root.histories, calendar);
  const until = mergeIntervals([id, owner].flatMap((f) => existenceIntervals(index, f)), calendar)
    .find((iv) => insideAny(time, [iv], calendar))?.end ?? null;
  return { owner, stay: { stopsAt: until !== null && compareTime(until, same.start, calendar) < 0 ? until : same.start } };
}

function writeCarve(
  root: DomainProject,
  proposed: CarveSnapshot,
  anchorTime: TimePoint,
  calendar: Calendar,
): DomainProject {
  const { snapshot, originals } = keepOriginalVertexIds(root, proposed, anchorTime, calendar);
  const vertices: readonly Vertex[] = snapshot.vertices;
  const vertexStore = createVertexStore(vertices);

  // 0. 切り口を、その辺を引く全部の錨へ、錨を増やさずに入れる。元の地物のほかの錨にも入れる
  //    （隣にだけ入れると、元の地物の辺の途中に隣の頂点が乗る）。より古い年に入れると、
  //    新しい重なりか、辺の途中に乗る頂点ができる辺（`atAnchorOnly`）は、手順 4・5 で、この年に錨を
  //    立てて入れる。
  const mint = lazyMint(root, new Set(vertices.map((v) => idToString(v.id))));
  const { histories: seamed, atAnchorOnly, drawn } = insertSharedEdgeCutsOverTime(
    root.histories,
    snapshot,
    vertices,
    anchorTime,
    calendar,
    root.snapMarks,
    mint,
  );

  // 0b. 新しい地物も参照する角の付け替えを、同じ座標でその角を参照する全部の錨へ、錨を増やさずに
  // 適用する。より古い年へ入れられない組と、この年だけを付け替えてもほかの地物の錨が増えない組
  // （`remapAtAnchorOnly`）は、手順 3・5 で書く。
  const {
    histories: cornered,
    snapMarks,
    atAnchorOnly: remapAtAnchorOnly,
  } = renameCornersOverTime(seamed, root.snapMarks, snapshot, vertices, anchorTime, calendar);

  // 1. 元の地物の、その年の形を変える。存在しなければ何も書かない。
  const reshaped = reshapeInOwnHistory(
    cornered,
    snapshot.inheritorFeatureId,
    anchorTime,
    snapshot.reshape,
    vertices,
    calendar,
    'userEdit',
  );
  if (reshaped === undefined) return root;
  let histories: FeatureHistory[] = reshaped;

  // 2. 新しい地物に、片ごとの歴史を作る。錨はこの年の 1 本だけで、終わりは無い。元の地物の終わりは
  //    写さない。例外: 元の地物が、より新しい年に分割の前と同じ形の錨を持つなら、その年で終わる
  //    （名前・色・所属だけが違う錨も同じ形とみなす）。それより前に元の地物が存在しなくなるなら、
  //    その年で終わる。形の違う錨は、重なりの解決で決める。
  const later = identicalLaterEnd(root, snapshot.inheritorFeatureId, anchorTime, calendar);
  for (const nf of snapshot.newFeatures) {
    // 新しい地物が参照する頂点だけを残す。余分な写しが残ると、後で元の地物を動かしたときに座標が
    // 食い違う。
    const newAnchor = anchorFor([nf], pruneVertexStore(vertexStore, [nf]), nf.id, anchorTime);
    const newHistory: FeatureHistory = {
      featureId: nf.id,
      series: followPieceVertices(
        singleAnchorSeries(newAnchor, anchorTime, later ?? null),
        nf.id,
        root,
        snapshot.inheritorFeatureId,
        originals,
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

  // 3. 手順 0b で付け替えなかった組を、T に効いている全部の記録で付け替える。しないと、
  //    元の番号を引く隣との共有が切れる。
  histories = applyVertexRemapToHistories(histories, remapAtAnchorOnly, vertices, anchorTime, calendar, 'carveSeamAdded');

  // 4. 手順 0 で入れなかった切り口（`atAnchorOnly`）を、T に効いている隣の錨へ入れる。
  histories = insertSeamsAtAnchor(histories, atAnchorOnly, snapshot, anchorTime, calendar, root.snapMarks);

  // 5. 手順 3・4 を、T より後の錨へも引き継ぐ。しないと、隣がより新しい錨を持つ所で共有が切れる。
  histories = carrySplitIntoLaterAnchors(
    histories,
    snapshot,
    remapAtAnchorOnly,
    atAnchorOnly,
    vertices,
    anchorTime,
    calendar,
    root.snapMarks,
  );

  // 5b. 1〜2 点で世界を一周する輪の辺を割った点は、できた片のほかの辺にも乗ることがある。
  if (drawn !== undefined) {
    histories = shareSplitVertices(root.histories, histories, drawn, anchorTime, calendar, root.snapMarks, () => asVertexId(mint('v')));
  }

  // 6. 手順 0b で揃えた、吸着したことの記録を載せる。
  const renamed: DomainProject =
    snapMarks === root.snapMarks || snapMarks === undefined
      ? withHistories(root, histories)
      : { ...withHistories(root, histories), snapMarks };

  // 7. 上位領域が、より新しい年に形を持つ末端へ戻る記録を持つなら、集約地物と直轄領に作り替える。
  //    新しい地物がその年にも下位領域として存在するので、しないと、形と下位領域の両方を持つ記録が
  //    残る。作れなければ確定を断る。
  const parentIds = new Set<FeatureId>();
  for (const nf of snapshot.newFeatures) if (nf.parentId !== undefined) parentIds.add(nf.parentId);
  let settled: readonly FeatureHistory[] = renamed.histories;
  let avoidIds: ReadonlySet<string> | undefined;
  const newIds = new Set<FeatureId>(snapshot.newFeatures.map((f) => f.id));
  for (const parentId of parentIds) {
    if (!revertsToLeafFrom(settled, parentId, anchorTime, calendar)) continue;
    // 採番は、編集の前の id も、この確定で作った id も避ける。
    avoidIds ??= new Set<string>([...collectRawIds(root), ...collectRawIds(renamed)]);
    settled = materializeDestinationDirectDomain(root, settled, parentId, newIds, anchorTime, calendar, {
      promoted: false,
      avoidIds,
      operation: snapshot.operation,
      newFeatureStays: true,
    });
  }
  return settled === renamed.histories ? renamed : withHistories(renamed, settled);
}

/**
 * 新しい地物が引かない角は、元の番号を使い続ける。作り直した番号のままにすると、隣と、
 * より新しい年の錨と、吸着の記録を全部付け替えることになり、隣の錨が増える。
 *
 * 戻すのは、新しい番号へ寄る元の番号が 1 つだけのもの。同じ座標の頂点を 1 つにまとめる付け
 * 替えと、使い回した元の頂点へ寄せる付け替えは戻さない。新しい地物が引く角は、
 * 動きをたどれるよう、作り直す前の頂点を返す。
 */
function keepOriginalVertexIds(
  root: DomainProject,
  snapshot: CarveSnapshot,
  anchorTime: TimePoint,
  calendar: Calendar,
): { snapshot: CarveSnapshot; originals: ReadonlyMap<VertexId, Vertex> } {
  const originals = new Map<VertexId, Vertex>();
  const owner = findHistoryIn(root.histories, snapshot.inheritorFeatureId);
  const at = owner === undefined ? undefined : resolveAt(owner.history.series, anchorTime, calendar);
  if (at?.kind !== 'present') return { snapshot, originals };
  const store = at.entry.anchor.snapshot.vertices;
  const heldByNew = new Set<VertexId>(snapshot.newFeatures.flatMap((f) => referencedVertexIds(f)));
  const sources = new Map<VertexId, number>();
  for (const [from, to] of snapshot.vertexRemap) if (from !== to) sources.set(to, (sources.get(to) ?? 0) + 1);
  const back = new Map<VertexId, VertexId>();
  const bodies = new Map<VertexId, Vertex>();
  for (const [from, to] of snapshot.vertexRemap) {
    const body = getVertex(store, from);
    if (from === to || body === undefined || sources.get(to) !== 1) continue;
    if (getVertex(store, to) !== undefined) continue;
    if (heldByNew.has(to)) {
      originals.set(to, body);
      continue;
    }
    back.set(to, from);
    bodies.set(to, body);
  }
  if (back.size === 0) return { snapshot, originals };
  const restored: CarveSnapshot = {
    ...snapshot,
    reshape: (feature) => repointThroughRemap(snapshot.reshape(feature), back),
    vertices: snapshot.vertices.map((v) => bodies.get(v.id) ?? v),
    vertexRemap: new Map([...snapshot.vertexRemap].filter(([, to]) => !back.has(to))),
  };
  return { snapshot: restored, originals };
}

/**
 * 角の付け替えを、同じ座標でその角を参照する全部の錨に適用する（{@link renameVertexAtSamePoint}。
 * 手順0b）。より新しい年に角が動いていれば、その年の錨は元の番号のまま残る。吸着の記録も年ごとの
 * 番号にそろえるので、より古い年にその角へ吸着した地物は、動く年から元の地物の角に付いて行く。
 * 書けなかった組は `atAnchorOnly` に返す。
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
  // 付け替え先が、使い回した元の頂点か、作り直した番号か。
  const owner = findHistoryIn(histories, snapshot.inheritorFeatureId);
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
 * 全部の年へ入れられなかった付け替え（`remap`）と切り口（`atAnchorOnly`）を、T より後の錨へ
 * 引き継ぐ。錨ごとに次を行う。
 *
 * - (a) 付け替え: 座標が、分割した結果と同じ番号だけを付け替える
 *   （{@link repointSnapshotWhereUnmoved}）。動いた錨で付け替えると、新しい地物と座標が
 *   食い違う。
 * - (b) 切り口: その錨の辺に乗る隣の輪へ入れる。元の地物には入れない。
 * - (c) 動いた角の新しい頂点: 角が動いていて付け替えられず、新しい頂点が、元の番号を端とする辺の
 *   途中に乗るなら入れる。元の地物にも入れるが、新しい地物には入れない。輪を壊す錨では入れない。
 *   元の地物の分だけが壊すなら、隣の分は残す。
 *
 * 関係する番号が頂点の表に無い錨は飛ばす。
 */
function carrySplitIntoLaterAnchors(
  histories: readonly FeatureHistory[],
  snapshot: CarveSnapshot,
  remap: VertexRemap,
  atAnchorOnly: readonly SharedEdgeCutGroup[],
  splitVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
  marks: readonly SnapMark[] | undefined,
): FeatureHistory[] {
  const newBodies = new Map<VertexId, Vertex>(splitVertices.map((v) => [v.id, v]));
  const inheritorId = snapshot.inheritorFeatureId;
  // (c) の対象: 新しくできた地物が引く角の組（元の id → 新しい頂点）。
  const heldByNew = new Set<VertexId>(snapshot.newFeatures.flatMap((f) => referencedVertexIds(f)));
  const movedCorners: { readonly from: VertexId; readonly vertex: Vertex }[] = [];
  for (const [from, to] of snapshot.vertexRemap) {
    const vertex = newBodies.get(to);
    if (from !== to && heldByNew.has(to) && vertex !== undefined) movedCorners.push({ from, vertex });
  }
  if (remap.size === 0 && atAnchorOnly.length === 0 && movedCorners.length === 0) return [...histories];
  const excludedIds = new Set<FeatureId>([inheritorId, ...snapshot.newFeatures.map((f) => f.id)]);
  const seamEdges = atAnchorOnly.map((group) => ({
    group,
    edgeFrom: cutEdgeOf(group, snapshot.vertexRemap, marks, anchorTime, calendar),
    seamIds: new Set(group.seams.map((s) => s.vertex.id)) as ReadonlySet<VertexId>,
  }));
  // 頂点の表にこのどれも無い錨では、何も起きない。
  const relevant = new Set<VertexId>(remappedOldIds(remap));
  for (const { from } of movedCorners) relevant.add(from);
  const mayHoldCutEdge = (store: VertexStore, start: TimePoint): boolean =>
    seamEdges.some(({ edgeFrom }) => {
      const edge = edgeFrom(start);
      return storeHoldsAny(store, edge.a) && storeHoldsAny(store, edge.b);
    });

  const rewrite = (snap: AnchorSnapshot, entry: { readonly start: TimePoint }): AnchorSnapshot | null => {
    if (!storeHoldsAny(snap.vertices, relevant) && !mayHoldCutEdge(snap.vertices, entry.start)) return null;
    // (a) 付け替え。
    const repointed = repointSnapshotWhereUnmoved(snap, remap, newBodies, splitVertices, NO_FEATURES);
    let features: readonly Feature[] = repointed.features;
    let store: VertexStore = repointed.store;
    let touched = repointed.touched;
    // 切り口を入れる前の記録。輪が新たに壊れるなら、(b) だけを取り消してこの状態に戻す。
    const beforeSeams = createAnchorSnapshot(features, store);
    // (b) 切り口。元の地物には入れない。
    for (const { group, edgeFrom, seamIds } of seamEdges) {
      const edge = edgeFrom(entry.start);
      const takes = features.some(
        (f) => f.id !== inheritorId && hasUncutEdge(f, edge, seamIds, SPLIT_SEAM_HOLDERS, store),
      );
      if (!takes) continue;
      const before = store;
      // その歴史の錨の辺に乗る切り口だけを選ぶ。より新しい歴史の錨では端が動いていることがある。
      const pick = (a: VertexId, b: VertexId): readonly SeamInsertion[] =>
        seamsOnEdge(group.seams, before, a, b, edge);
      let inserted = false;
      const next = features.map((f) => {
        if (f.id === inheritorId) return f;
        const out = insertSeamsIntoFeature(f, edge, seamIds, group.seams, before, { ...SPLIT_SEAM_HOLDERS, pick });
        if (out !== f) inserted = true;
        return out;
      });
      // 切り口が 1 つも乗らない錨には入れない。
      if (!inserted) continue;
      // 使われた切り口だけを頂点の表に足す。
      const cited = new Set<VertexId>(next.flatMap((f) => referencedVertexIds(f)));
      features = next;
      store = createVertexStore([
        ...store.byId.values(),
        ...group.seams.filter((s) => cited.has(s.vertex.id) && !store.byId.has(s.vertex.id)).map((s) => s.vertex),
      ]);
      touched = true;
    }
    // (b) が壊す錨では (a) だけを残し、そこへ (c) を試す。
    let base = createAnchorSnapshot(features, store);
    let baseTouched = touched;
    if (touched && snapshotBreaksRingHierarchy(beforeSeams, base)) {
      base = beforeSeams;
      baseTouched = repointed.touched;
    }
    // (c) 動いた角の新しい頂点。元の地物の分は後に分け、壊すならそれだけをやめる。
    let result = base;
    let resultTouched = baseTouched;
    const withCorners = insertMovedCorners(base, movedCorners, excludedIds);
    if (withCorners !== null && !snapshotBreaksRingHierarchy(base, withCorners)) {
      result = withCorners;
      resultTouched = true;
    }
    const withInheritor = insertMovedCorners(
      result,
      movedCorners,
      new Set<FeatureId>(snapshot.newFeatures.map((f) => f.id)),
      inheritorId,
    );
    if (withInheritor !== null && !snapshotBreaksRingHierarchy(result, withInheritor)) {
      result = withInheritor;
      resultTouched = true;
    }
    return resultTouched ? result : null;
  };

  return histories.map((history) => {
    const series = carryIntoLaterAnchors(history.series, anchorTime, null, calendar, rewrite);
    return series === history.series ? history : { featureId: history.featureId, series };
  });
}

/**
 * 動いた角の新しい頂点を、元の番号を端とする辺の途中に入れる
 * （{@link carrySplitIntoLaterAnchors} の (c)）。端で絞るので、近くを通るだけの辺は変わらない。
 * 対象は `excludedIds` に無い面（`onlyId` があればその地物だけ）。その錨が新しい番号を別の座標で
 * 持つ組は入れない。同じ辺の頂点は、まとめて 1 回で入れる。1 つも入らなければ null。
 */
function insertMovedCorners(
  snap: AnchorSnapshot,
  movedCorners: readonly { readonly from: VertexId; readonly vertex: Vertex }[],
  excludedIds: ReadonlySet<FeatureId>,
  onlyId?: FeatureId,
): AnchorSnapshot | null {
  if (movedCorners.length === 0) return null;
  const byFrom = new Map<VertexId, Vertex[]>();
  for (const { from, vertex } of movedCorners) {
    const list = byFrom.get(from);
    if (list === undefined) byFrom.set(from, [vertex]);
    else list.push(vertex);
  }
  interface EdgeGroup {
    readonly a: VertexId;
    readonly b: VertexId;
    readonly seams: Map<VertexId, SeamInsertion>;
  }
  const groups = new Map<string, EdgeGroup>();
  for (const feature of snap.features) {
    if (excludedIds.has(feature.id) || (onlyId !== undefined && feature.id !== onlyId) || feature.kind !== FEATURE_KIND.Leaf) continue;
    for (const { ids } of vertexIdLists(feature)) {
      if (ids.length < 2) continue;
      for (let i = 0; i < ids.length; i += 1) {
        const a = ids[i]!;
        const b = ids[(i + 1) % ids.length]!;
        const bodyA = getVertex(snap.vertices, a);
        const bodyB = getVertex(snap.vertices, b);
        if (bodyA === undefined || bodyB === undefined) continue;
        for (const from of [a, b]) {
          for (const vertex of byFrom.get(from) ?? []) {
            if (ids.includes(vertex.id)) continue;
            const existing = getVertex(snap.vertices, vertex.id);
            if (existing !== undefined && !samePointAcrossSeam(existing.coordinate, vertex.coordinate)) {
              continue;
            }
            if (!liesMidEdge(vertex.coordinate, bodyA.coordinate, bodyB.coordinate)) continue;
            const key = stringTupleKey([String(a), String(b)].sort());
            let group = groups.get(key);
            if (group === undefined) {
              group = { a, b, seams: new Map() };
              groups.set(key, group);
            }
            group.seams.set(vertex.id, { vertex, coordinate: vertex.coordinate });
          }
        }
      }
    }
  }
  if (groups.size === 0) return null;
  let features: readonly Feature[] = snap.features;
  let inserted = false;
  for (const group of groups.values()) {
    const seams = [...group.seams.values()];
    const seamIds = new Set<VertexId>(seams.map((s) => s.vertex.id));
    const edge: CollinearEdge = { a: new Set([group.a]), b: new Set([group.b]) };
    const pick = (x: VertexId, y: VertexId): readonly SeamInsertion[] =>
      seamsOnEdge(seams, snap.vertices, x, y);
    features = features.map((f) => {
      if (excludedIds.has(f.id) || (onlyId !== undefined && f.id !== onlyId)) return f;
      const out = insertSeamsIntoFeature(f, edge, seamIds, seams, snap.vertices, {
        ...SPLIT_SEAM_HOLDERS,
        pick,
      });
      if (out !== f) inserted = true;
      return out;
    });
  }
  if (!inserted) return null;
  const cited = new Set<VertexId>(features.flatMap((f) => referencedVertexIds(f)));
  const missing = [...groups.values()]
    .flatMap((g) => [...g.seams.values()].map((s) => s.vertex))
    .filter((vertex) => cited.has(vertex.id) && getVertex(snap.vertices, vertex.id) === undefined);
  const store =
    missing.length === 0
      ? snap.vertices
      : createVertexStore([...snap.vertices.byId.values(), ...missing]);
  return createAnchorSnapshot(features, store);
}

const NO_FEATURES: ReadonlySet<FeatureId> = new Set<FeatureId>();

/**
 * 辺 a–b の途中に乗る切り口だけを返す。より新しい錨で辺が縮むと、外側の切り口だけが外れるので、
 * 1 つずつ調べる。端の頂点が無ければ空。
 */
function seamsOnEdge(
  seams: readonly SeamInsertion[],
  store: VertexStore,
  a: VertexId,
  b: VertexId,
  edge?: CollinearEdge,
): readonly SeamInsertion[] {
  const start = getVertex(store, a);
  const end = getVertex(store, b);
  if (start === undefined || end === undefined) return [];
  const way = edge && wayFrom(edge, a);
  return seams.filter((s) => liesMidWay(s.coordinate, start.coordinate, end.coordinate, way));
}

/** できた側の形。 */
function carvedFaces(snapshot: CarveSnapshot, target: LeafFeature): readonly StoredFace[] {
  const store = createVertexStore(snapshot.vertices);
  return [snapshot.reshape(target), ...snapshot.newFeatures].flatMap((feature) =>
    feature.kind === FEATURE_KIND.Leaf ? [{ feature, store }] : []);
}

/**
 * 新しくできた側の頂点のうち、世界を一周する輪の辺を割った点でないもの。割った点は 1 つの側だけが
 * 参照する。
 */
function drawnVertices(snapshot: CarveSnapshot, target: LeafFeature): ReadonlySet<VertexId> {
  const once = new Set<VertexId>();
  const out = new Set<VertexId>([...referencedVertexIds(target), ...snapshot.vertexRemap.values()]);
  for (const { feature } of carvedFaces(snapshot, target)) {
    for (const id of new Set(referencedVertexIds(feature))) (once.has(id) ? out : once).add(id);
  }
  return out;
}

/**
 * 切り口を、その辺を引く全部の年の錨へ、錨を増やさずに入れる（{@link insertCollinearVertex}）。
 * 切り口は辺の途中に一直線に乗るので、どの年の形も変わらない。
 *
 * - 切り口は、辺ごとにまとめて 1 回で入れる（{@link groupSharedEdgeCuts}）。
 * - 辺の両端は、元の番号と付け替えた後の番号の組で渡す（{@link endpointVariants}）。
 * - 元の地物のほかにその辺を引く面が無ければ、何もしない。
 * - 切り口の番号が、同じ年に別の座標で記録にある錨には入れない。
 * - より古い年に入れると新しい重なりなどができる辺は、入れずに `atAnchorOnly` に返す。
 *   斜めの辺では、丸めた切り口がわずかに外へ出て、境を共有しない隣と重なることがある。
 *
 * 分割の前の記録に当てる（{@link applyCarve} の手順 0）。
 */
function insertSharedEdgeCutsOverTime(
  histories: readonly FeatureHistory[],
  snapshot: CarveSnapshot,
  splitVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
  marks: readonly SnapMark[] | undefined,
  mint: (prefix: string) => string,
): {
  readonly histories: readonly FeatureHistory[];
  readonly atAnchorOnly: readonly SharedEdgeCutGroup[];
  /** 切り口の乗る辺を 1〜2 点で世界を一周する輪が持つときの、{@link drawnVertices}。 */
  readonly drawn: ReadonlySet<VertexId> | undefined;
} {
  if (snapshot.sharedEdgeCuts.length === 0) return { histories, atAnchorOnly: [], drawn: undefined };
  const mintVertex = (): VertexId => asVertexId(mint('v'));
  const atAnchorOnly: SharedEdgeCutGroup[] = [];
  const target = cutTargetAt(histories, snapshot.inheritorFeatureId, anchorTime, calendar);
  const groups = groupSharedEdgeCuts(snapshot.sharedEdgeCuts, splitVertices, (cut) => {
    const ring = target?.ringOf(cut.ringId);
    return ring === undefined ? undefined : wayOfShortRingEdge(ring, cut.edgeStartIndex, target!.store);
  });
  const edgeOf = (group: SharedEdgeCutGroup) => cutEdgeOf(group, snapshot.vertexRemap, marks, anchorTime, calendar);
  let drawn = target !== undefined && groups.some(({ way }) => way !== undefined) ? drawnVertices(snapshot, target.feature) : undefined;
  const cutEdges = groups.map((group) => edgeOf(group)(anchorTime));
  const isCutEdge = (p: VertexId, q: VertexId): boolean => cutEdges.some(({ a, b }) => (a.has(p) && b.has(q)) || (a.has(q) && b.has(p)));
  // 割った点は、両端が違う辺を持つ面とも共有する（両端が同じ辺には、後でまとめて入れる）。隣へ先に
  // 入れる。元の地物のより古い年へ先に入れると、隣の辺の途中に乗る頂点が新しくできて拒否される。
  let result: readonly FeatureHistory[] = target === undefined || drawn === undefined
    ? histories
    : shareAlongBorders(histories, carvedFaces(snapshot, target.feature), drawn, anchorTime, calendar, marks, mintVertex, (p, q) => !isCutEdge(p, q));
  const splitsShared = result !== histories;
  const held = groups.filter((group) =>
    edgeHeldByAnother(histories, group.featureId, edgeOf(group), new Set(group.seams.map((s) => s.vertex.id))) ||
    (splitsShared && group.way?.long === true));
  // 2 点の一周の輪では、短いほうの辺に切り口が入ると、長いほうの辺を割る点も必要になる。先に
  // 入れて、輪を妥当な形に保つ。
  const long = groups.filter((group) => group.way?.long === true && held.some(({ ringId }) => ringId === group.ringId));
  for (const cut of long.length === 0 ? held : [...long, ...held.filter((g) => !long.includes(g))]) {
    const group = long.includes(cut) ? withLongGapsSplit(cut, target!, result, anchorTime, calendar, mintVertex) : cut;
    if (group.way?.long !== true && heldByShortRing(result, group)) {
      const ring = target?.ringOf(group.ringId);
      const way = ring && ringEdgeWay(ring, group.edgeStartVertexId, group.edgeEndVertexId, target!.store);
      if (way !== undefined) {
        drawn ??= drawnVertices(snapshot, target!.feature);
        result = insertIntoShortRings(result, { ...group, way }, snapshot.vertexRemap, marks, target!.store, anchorTime, calendar, mintVertex);
        continue;
      }
    }
    const edgeFrom = edgeOf(group);
    const inserted = insertCollinearVertex(
      result,
      edgeFrom,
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
  return { histories: result, atAnchorOnly, drawn };
}

/**
 * 1〜2 点で世界を一周する輪の長い辺で、切り口どうしの間に半周以上の辺が残るなら、割る点を足す。
 * 同じ辺を持つ隣は 3 点以上の輪になるので要る。できた片が 2 点の輪なら要らない。
 */
function withLongGapsSplit(
  group: SharedEdgeCutGroup,
  { ringOf, store }: NonNullable<ReturnType<typeof cutTargetAt>>,
  histories: readonly FeatureHistory[],
  at: TimePoint,
  calendar: Calendar,
  mint: () => VertexId,
): SharedEdgeCutGroup {
  if (ringOf(group.ringId)!.vertexIds.length + group.seams.length < 3) return group;
  const start = getVertex(store, group.edgeStartVertexId)!.coordinate;
  const last = getVertex(store, group.edgeEndVertexId)!.coordinate;
  const along = group.seams.map(({ coordinate }) => placedAlongLongWay(coordinate, start, last, group.way!));
  const { end } = placedAlongLongWay(start, start, last, group.way!);
  const course = [start, ...along.map(({ point }) => point).sort((p, q) => Math.abs(p.lon - start.lon) - Math.abs(q.lon - start.lon)), end];
  const gaps = course.slice(1).flatMap((to, i) => longEdgeSplitPoints(course[i]!, to));
  if (gaps.length === 0) return group;
  const known = unmovingVerticesAt(histories, at, calendar);
  const splits = gaps.map((point): SeamInsertion => {
    const coordinate = storedCoordinate(point);
    return { vertex: createVertex(known.get(samePointKey(coordinate)) ?? mint(), coordinate), coordinate };
  });
  return { ...group, seams: [...group.seams, ...splits] };
}

/** 分ける前の、`at` の年の対象地物の輪と頂点。 */
function cutTargetAt(
  histories: readonly FeatureHistory[],
  id: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): { readonly feature: LeafFeature; readonly ringOf: (ringId: RingId) => Ring | undefined; readonly store: VertexStore } | undefined {
  const owner = findHistoryIn(histories, id);
  const resolution = owner === undefined ? undefined : resolveAt(owner.history.series, at, calendar);
  if (resolution?.kind !== 'present') return undefined;
  const { features, vertices } = resolution.entry.anchor.snapshot;
  const feature = features.find((f) => f.id === id);
  if (feature?.kind !== FEATURE_KIND.Leaf) return undefined;
  return { feature, ringOf: (ringId) => feature.shape.rings.find((ring) => ring.id === ringId), store: vertices };
}

/** 切り口の辺の両端を、いずれかの歴史の錨で、1〜2 点で世界を一周する輪が参照しているか。 */
function heldByShortRing(histories: readonly FeatureHistory[], group: SharedEdgeCutGroup): boolean {
  return histories.some(({ series }) =>
    series.entries.some(({ anchor }) =>
      anchor.snapshot.features.some((f) =>
        f.kind === FEATURE_KIND.Leaf &&
        f.shape.rings.some(({ circlingSide, vertexIds }) =>
          circlingSide !== undefined && vertexIds.length <= 2 &&
          vertexIds.includes(group.edgeStartVertexId) && vertexIds.includes(group.edgeEndVertexId)))));
}

/**
 * 2 点の一周の輪も参照する辺へ、切り口を 1 つずつ入れる。1 つ目で輪が 3 点になり、もう 1 本の長い
 * 辺も割る（{@link insertVertexIntoAreaEdge}）。
 */
function insertIntoShortRings(
  histories: readonly FeatureHistory[],
  group: SharedEdgeCutGroup & { readonly way: EdgeWay },
  remap: VertexRemap,
  marks: readonly SnapMark[] | undefined,
  store: VertexStore,
  at: TimePoint,
  calendar: Calendar,
  nextVertexId: () => VertexId,
): readonly FeatureHistory[] {
  const start = getVertex(store, group.edgeStartVertexId)!.coordinate;
  const distance = ({ lon, lat }: WorldCoordinate): number => Math.hypot(anchorLonToRef(lon, start.lon) - start.lon, lat - start.lat);
  const seams = [...group.seams].sort((p, q) => distance(p.coordinate) - distance(q.coordinate));
  let result = histories;
  let last = group.edgeStartVertexId;
  let passed = endpointVariants(last, remap);
  for (const { vertex } of seams) {
    result = insertVertexIntoAreaEdge(result, {
      startVertexId: last, endVertexId: group.edgeEndVertexId, way: group.way,
      otherStarts: passed, otherEnds: endpointVariants(group.edgeEndVertexId, remap),
    }, vertex, at, calendar, marks, nextVertexId);
    last = vertex.id;
    passed = new Set([last, ...passed]);
  }
  return result;
}

/** 地物 `owner` のほかの面が、どれかの錨で辺 a–b を引いているか。 */
function edgeHeldByAnother(
  histories: readonly FeatureHistory[],
  owner: FeatureId,
  edgeFrom: EdgeOverTime,
  seamIds: ReadonlySet<VertexId>,
): boolean {
  return histories.some((history) =>
    history.series.entries.some((entry) => {
      const snap = entry.anchor.snapshot;
      const edge = edgeFrom(entry.start);
      if (!storeHoldsAny(snap.vertices, edge.a) || !storeHoldsAny(snap.vertices, edge.b)) return false;
      return snap.features.some((f) => f.id !== owner && hasUncutEdge(f, edge, seamIds, SPLIT_SEAM_HOLDERS, snap.vertices));
    }),
  );
}

/**
 * 手順 0 で入れなかった切り口を、T に効いている隣の錨へ入れる
 * （{@link insertSeamsIntoNeighbour}）。
 */
function insertSeamsAtAnchor(
  histories: readonly FeatureHistory[],
  groups: readonly SharedEdgeCutGroup[],
  snapshot: CarveSnapshot,
  anchorTime: TimePoint,
  calendar: Calendar,
  marks: readonly SnapMark[] | undefined,
): FeatureHistory[] {
  let result: readonly FeatureHistory[] = histories;
  for (const group of groups) {
    const edge = cutEdgeOf(group, snapshot.vertexRemap, marks, anchorTime, calendar)(anchorTime);
    result = result.map((history) => {
      const candidate = insertSeamsIntoNeighbour(
        history,
        group.featureId,
        edge,
        group.seams,
        anchorTime,
        calendar,
      );
      // 入れれば境がそろって重なりが消えるので、ここでは輪の検査をしない。穴のはみ出しは、確定時の
      // 検査で拒否する。
      return candidate;
    });
  }
  return [...result];
}

/**
 * 1 本の辺の切り口をすべて、隣の同じ辺へ 1 回で入れる。1 つずつでは、1 つ目で両端が続かなくなる。
 * その年に同じ辺がなければ、そのまま返す。
 */
function insertSeamsIntoNeighbour(
  history: FeatureHistory,
  cutTargetId: FeatureId,
  edge: CollinearEdge,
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
    (f) => f.id !== cutTargetId && hasUncutEdge(f, edge, seamIds, SPLIT_SEAM_HOLDERS, base.vertices),
  );
  if (!hasNeighbourEdge) return history;

  const seamVertices = seams.map((s) => s.vertex);
  const updatedSeries = applyPastEdit(
    history.series,
    anchorTime,
    (effective): Anchor => {
      const effBase = snapshotOrEmpty(effective);
      const store = createVertexStore([...effBase.vertices.byId.values(), ...seamVertices]);
      const features = effBase.features.map((f) =>
        f.id === cutTargetId ? f : insertSeamsIntoFeature(f, edge, seamIds, seams, store, SPLIT_SEAM_HOLDERS),
      );
      return anchorFor(features, store, history.featureId, anchorTime);
    },
    calendar,
    'carveSeamAdded',
  );
  return { featureId: history.featureId, series: updatedSeries };
}

/** 1 つの地物の 1 本の辺に乗る、全部の切り口。 */
interface SharedEdgeCutGroup {
  readonly featureId: FeatureId;
  readonly ringId: RingId;
  readonly edgeStartVertexId: VertexId;
  readonly edgeEndVertexId: VertexId;
  /** 1〜2 点で世界を一周する輪の辺の進み方。両端だけで決まる辺では undefined。 */
  readonly way: EdgeWay | undefined;
  readonly seams: readonly SeamInsertion[];
}

/** 切り口を、元の辺（地物と両端の頂点。向きは問わない）ごとにまとめる。 */
function groupSharedEdgeCuts(
  cuts: readonly SplitSharedEdgeCut[],
  splitVertices: readonly Vertex[],
  wayOf: (cut: SplitSharedEdgeCut) => EdgeWay | undefined,
): SharedEdgeCutGroup[] {
  const byKey = new Map<string, SharedEdgeCutGroup & { seams: SeamInsertion[] }>();
  const order: string[] = [];
  for (const cut of cuts) {
    const seam = findVertexAtCoordinate(splitVertices, cut.cutCoordinate);
    // 切り口は片の頂点から作るので、必ず見つかる。見つからないまま進むと、隣の辺に点が
    // 入らないので、例外を投げて確定を止める。
    if (seam === undefined) {
      throw new Error(
        `U44: split shared-edge cut at (${String(cut.cutCoordinate.lon)}, ${String(cut.cutCoordinate.lat)}) has no piece vertex (FR-95; the neighbour edge would keep a T-junction)`,
      );
    }
    // 向きによらない辺のキー。
    const lo = idToString(cut.edgeStartVertexId) <= idToString(cut.edgeEndVertexId)
      ? cut.edgeStartVertexId
      : cut.edgeEndVertexId;
    const hi = lo === cut.edgeStartVertexId ? cut.edgeEndVertexId : cut.edgeStartVertexId;
    // 2 点で一周する輪は、同じ両端の辺を 2 本持つ。半周以上の辺は、始点から東へ進むかどうかで
    // 区別する。
    const way = wayOf(cut);
    const long = way?.long === true ? [String(way.eastward === (lo === cut.edgeStartVertexId))] : [];
    const key = stringTupleKey([idToString(cut.featureId), idToString(lo), idToString(hi), ...long]);
    let group = byKey.get(key);
    if (group === undefined) {
      group = {
        featureId: cut.featureId,
        ringId: cut.ringId,
        edgeStartVertexId: cut.edgeStartVertexId,
        edgeEndVertexId: cut.edgeEndVertexId,
        way,
        seams: [],
      };
      byKey.set(key, group);
      order.push(key);
    }
    // 同じ辺に同じ座標が 2 度あれば飛ばす。
    if (group.seams.some((s) => samePointAcrossSeam(s.coordinate, cut.cutCoordinate))) continue;
    group.seams.push({ vertex: seam, coordinate: cut.cutCoordinate });
  }
  return order
    .map((key) => byKey.get(key))
    .filter((g): g is SharedEdgeCutGroup & { seams: SeamInsertion[] } => g !== undefined);
}

/** 元の番号と、付け替えた後の番号の組。 */
function endpointVariants(id: VertexId, remap: VertexRemap): ReadonlySet<VertexId> {
  const mapped = remap.get(id);
  return new Set(mapped === undefined ? [id] : [id, mapped]);
}

/**
 * 切り口の組が乗る辺。両端は、元の番号と付け替えた後の番号の組で渡す。ほかの年の錨は、
 * その年の番号で探す（{@link edgeOverTime}）。
 */
function cutEdgeOf(
  group: SharedEdgeCutGroup,
  remap: VertexRemap,
  marks: readonly SnapMark[] | undefined,
  anchorTime: TimePoint,
  calendar: Calendar,
): EdgeOverTime {
  const edge: CollinearEdge = {
    a: endpointVariants(group.edgeStartVertexId, remap),
    b: endpointVariants(group.edgeEndVertexId, remap),
    way: group.way,
  };
  return edgeOverTime(marks, edge, anchorTime, calendar);
}

/** 切り口は面だけに入れる。面は線と頂点を共有しない。 */
const SPLIT_SEAM_HOLDERS: EdgeHolderOptions = { areasOnly: true };

/** 片の頂点のうち、座標が切り口と同じもの。 */
function findVertexAtCoordinate(
  vertices: readonly Vertex[],
  coordinate: WorldCoordinate,
): Vertex | undefined {
  return vertices.find((v) => samePointAcrossSeam(v.coordinate, coordinate));
}

/** 元の地物の形を差し替える。面でなければ例外。 */
function applyInheritorShape(feature: Feature, snapshot: SplitEditProposal): LeafFeature {
  if (feature.kind !== 'leaf') {
    throw new Error('U44: split inheritor must be a leaf feature (FR-44)');
  }
  return withLeafShape(feature, snapshot.inheritorShape);
}

/**
 * 穴あけを確定する。元の地物は、その年の形だけが穴のあいた形に変わる。くり抜いた範囲は、
 * 同じ年に始まる新しい地物になる。穴の縁の頂点は両方が同じ番号で引く。
 *
 * 元の外周の角や辺に内側から接するときは、分割と同じく隣へも頂点を入れる。その年に元の地物が
 * 存在しなければ `root` をそのまま返す。
 */
export function applyDrillProposal(
  root: DomainProject,
  proposal: EditProposal<DrillEditProposal>,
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
      originKind: ORIGIN_KIND.Drill,
    },
    anchorTime,
    calendar,
  );
}

/** 元の地物の形を、穴のあいた形に差し替える。面でなければ例外。 */
function applyDrilledShape(feature: Feature, snapshot: DrillEditProposal): LeafFeature {
  if (feature.kind !== 'leaf') {
    throw new Error('U44: drill target must be a leaf feature (FR-45)');
  }
  return withLeafShape(feature, snapshot.holedShape);
}
