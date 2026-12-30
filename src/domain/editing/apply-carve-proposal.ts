// 分割（`applySplitProposal`）と穴あけ（`applyDrillProposal`）の確定。どちらも `applyCarve` 1 本を通る（教訓 §5.44。
// 違いは写しの詰め替えと、形を差し替える関数だけ）。継承する側の形の書き換え・新しい片の歴史・共有辺の切り口と角の
// 付け替え・後の年に末端へ戻る上位領域の直轄領を扱う。
//
// 確定のファイルのうち、読み込むのは土台（`anchor-write.ts`）・頂点の後追い（`vertex-track-follow.ts`）・頂点の付け替え
// （`vertex-remap-snap.ts`）・上位領域の後始末（`parent-settle.ts`）。純粋。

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
import { collectRawIds, lazyMint } from '../promotion/materialize-over-time';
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

// --- split slice (U26 SplitEditProposal → inheritor update + new history) -------

/**
 * 分割を確定する（FR-44 / FR-55 / FR-94）。継承先は同じ地物のまま、その年の形だけを変え、残りの片は、同じ年に始まる
 * 自分の歴史を持つ新しい地物になる。選び直しには、両方が入った `SplitEditProposal.touchedFeatureIds` を使う。
 *
 * 手順は穴あけと同じ {@link applyCarve}。その年に継承先が居なければ `root` をそのまま返す。純粋。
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

/** 元の地物が、いまと同じ形に戻る（か、存在しなくなる）時点。同じ形に戻る歴史の錨が無ければ null。 */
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
  // 形同一の錨より前に元の地物が存在しなくなる年があれば、そこで終わる。終わりを付けた形も空の歴史の錨も同様に
  // 扱う。対象は自身の履歴だけにする。ほかの履歴に残る古いコピーによって、不在期間が
  // 埋まらないようにするためである。
  const until = presentUntil(found.history, anchorTime, calendar);
  return until !== null && compareTime(until, identicalStart, calendar) < 0 ? until : identicalStart;
}

/** 時点 `at` から続けて存在する期間の終わり。終わりが無いか、その時点に存在しなければ null。 */
function presentUntil(history: FeatureHistory, at: TimePoint, calendar: Calendar): TimePoint | null {
  return featurePresence([history], history.featureId, calendar).find((iv) => insideAny(at, [iv], calendar))?.end ?? null;
}

/** 分割・穴あけでできる地物が、途中の年で終わるときの予告。 */
export interface CarveEnd {
  readonly end: TimePoint;
  /**
   * 終わる時点より古い年に、元の地物の別の記録があるか、元の地物が存在しない期間がある。その年からの重なりの
   * 解決しだいで、もっと早く終わる。
   */
  readonly mayEndEarlier: boolean;
}

/**
 * 分割・穴あけでできる地物が終わる時点。終わりを持たなければ null。解散した国の直轄領は、確定と同じく
 * ふつうの地物に戻した記録で調べ、直轄領に戻る年で区切る（{@link editDissolvedAt}）。直轄領だけの国は、国と直轄領の
 * 両方の記録で調べる（{@link carveTarget}）。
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
 * 分割・穴あけを確定するための入力データ（{@link applyCarve}）。1 つの面情報の形を変更し（分割の継承先・穴をあけた
 * 元の地物）、同じ年に新しい地物を作る。2 つの形は 1 つの頂点表から組まれており（`piece-vertices.ts`）、境界線の
 * 頂点は両方が同じ id を参照する。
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
  /** 新しくできる地物の元の記録に書く操作（`feature-origin.ts`）。 */
  readonly originKind: OriginKind;
}

/**
 * 分割・穴あけの確定（どちらも通る 1 本。教訓 §5.44）。続く側の地物は、自分の歴史の錨のその年の形だけを変え
 * （{@link reshapeInOwnHistory}）、新しくできる地物は同じ年に始まる自分の歴史を持つ。
 *
 * 切り口（隣と共有する辺の途中の頂点）は、その辺を引き、切り口が辺の上に乗る全部の年の歴史の錨へ、錨を挿さずに入れる
 * （B368）。id を作り直すのは、新しくできた地物が引く角のうち使い回せないものだけ（{@link keepOriginalVertexIds}）で、
 * その付け替えも同じように全部の年へ入れる。その年に続く側の地物が居なければ `root` をそのまま返す。純粋。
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
 * 分割・穴あけの形を書き込む地物と、結果が止まる年。直轄領だけの国では、国か直轄領の新しい歴史の錨の年に、国の土地が
 * いまと同じなら、その年で新しい片が終わる（FR-44・45）。国が末端地物に戻る年は、国自身の形で比べる。それより古い年に
 * 国が存在しなくなるなら、そこで終わる。終了年だけなら片は続き、異なる土地との重なりは通常の競合解決に任せる。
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

  // 0. 切り口を、その辺を引き、切り口が辺の上に乗る全部の歴史の錨へ、錨を挿さずに入れる（FR-95・B368。所有者の答え
  // 「歴史の錨を増やさない」）。隣だけでなく、継承先の前後の錨にも入れる。隣の前の錨にだけ入れると、元の地物の辺の途中に
  // 隣の頂点が乗る。分ける前の記録に当てるので、どの錨も元の id で辺を引いている。
  // 前の年へ入れると、その年に新しい重なりや T 字ができる辺（`atAnchorOnly`。部品の `NOT_APPLIED.EarlierOverlap`・
  // `NOT_APPLIED.EarlierTJunction`）は、手順 4・5 で、押した年（T）に錨を立てて入れる。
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

  // 0b. **新しくできた地物も参照する角の付け替えを、同じ座標でその角を参照するすべての年の歴史の錨へ、新しい
  // 歴史の錨を挿入せずに反映する**（B368 のS6）。吸着の記録も、年ごとの呼び名に揃える。より古い年へ入れられない組と、
  // T だけを付け替えてもほかの地物の歴史の錨が増えない組（どちらも `remapAtAnchorOnly`）は、ここでは付け替えず、手順
  // 3・5 の従来の方式で書き込む。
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

  // 2. 新しくできる地物に、片ごとに自分の歴史を作る。k+1 個に分けると k 個できる（1 つの取り消し単位。HB3-5/19）。
  // 新しくできた地物は、分けた年の錨を 1 本だけ持ち、終わりを持たない（B77。所有者の答え）。元の地物の終わりは写さない。
  // 例外: 元の地物が、分ける前と幾何同一の形の錨を後の年に持つなら、その年には統一されていた記録なので、新しくできた
  // 地物はその年で終わる（名前・色・所属だけが違う錨も形同一とみなす）。後の年の錨は書き換えず、競合の質問も出さない。
  // その錨より前に元の地物が居なくなる年があれば、終わりはその年に合わせる。形の違う後の錨は、競合の質問で決める。
  const later = identicalLaterEnd(root, snapshot.inheritorFeatureId, anchorTime, calendar);
  for (const nf of snapshot.newFeatures) {
    // 新しい地物の頂点表には、その地物が参照する頂点だけを残す。すべてを入れると、参照していない頂点のコピーが残り、
    // 後で元の地物や別の片の頂点を動かしたときに座標が食い違って、開いた際に `VertexCoordinateDivergence` になる。
    // 境界線の頂点はこの地物も参照するため残る。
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

  // 3. 共有頂点継続 (FR-95): 手順 0b で付け替えなかった組を、T に効いている全部の記録で付け替える
  // （今までの書き方。T より前から続く記録には T の錨が立つ）。付け替えないと、新しい id を引く 2 つの地物と、元の id を
  // 引く隣の共有が切れ、後で動かしたときに境が裂ける。
  histories = applyVertexRemapToHistories(histories, remapAtAnchorOnly, vertices, anchorTime, calendar);

  // 4. 手順 0 で入れなかった辺（`atAnchorOnly`）の切り口を、T の時点で効いている隣の錨へ入れる（今までの書き方。
  // 隣の T を覆う錨が T より前から効いていれば、T に錨が立つ）。
  histories = insertSeamsAtAnchor(histories, atAnchorOnly, snapshot, anchorTime, calendar, root.snapMarks);

  // 5. 手順 3 の付け替えと手順 4 の切り口を、T より後ろの錨へも引き継ぐ。3・4 は T に効いている錨しか触らないので、隣が
  // 後ろに錨を持つと、そこで共有が切れる。新しくできた地物は終わりを持たない（B77）ので、元の地物の終わりでも区切らず、
  // 隣と継承先の後ろの錨の全部へ持ち込む（B278）。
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

  // 5b. 1〜2 点で世界を一周する輪の辺を割った点は、できた片のほかの辺にも乗ることがある（飛び地が同じ輪と隣り合う面）。
  if (drawn !== undefined) {
    histories = shareSplitVertices(root.histories, histories, drawn, anchorTime, calendar, root.snapMarks, () => asVertexId(mint('v')));
  }

  // 6. 手順 0b で揃えた、吸着したことの記録を載せる。
  const renamed: DomainProject =
    snapMarks === root.snapMarks || snapMarks === undefined
      ? withHistories(root, histories)
      : { ...withHistories(root, histories), snapMarks };

  // 7. 上位領域が後の年に形を持つ末端へ戻る記録を持つなら、その記録を集約地物と直轄領に作り替える（FR-37）。新しくできた
  // 地物は終わりを持たない（B77）ので、その年にも下位領域として居る。作り替えないと、形と下位領域の両方を持つ末端が残り、
  // 開き直すと修復を聞かれる（B74）。所属変更・合体と同じ {@link materializeDestinationDirectDomain} を使う。直轄領は、
  // 末端の形から新しくできた地物の分を引いた残りで、作れなければ確定を断る。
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
 * 新しくできた地物が引かない角は、元の頂点の id を使い続ける（B368）。確定の材料は、T より後ろの錨に出てくる元の頂点を
 * 新しい id に作り直す（`vertex-reuse.ts`）。これは、新しくできた地物が元の id を引き、後の年に同じ id が 2 つの座標を
 * 持つのを防ぐためで、続く側の地物だけが引く角では起きない。作り直したままにすると、隣と後の年の歴史の錨と吸着の記録を
 * 全部付け替えることになり、隣に歴史の錨が増える。
 *
 * 戻すのは、新しい id を新しくできた地物が引かず、その id へ寄る元の id が 1 つだけのもの。同じ座標の別の id を 1 つに
 * まとめる付け替えと、使い回した元の頂点へ寄せる付け替えは戻さない。新しい地物が引く角は、動きを辿れるように、作り直す前の頂点を返す。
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
 * 分割・穴あけの角の付け替え（{@link applyCarve} の手順 0b）。組（元の id → 新しい id）ごとに、その角を同じ座標で引く
 * 全部の歴史の錨で付け替える（{@link renameVertexAtSamePoint}。錨は増えない）。後の年に角が動いていれば、その年の錨は
 * 元の id のまま残る。吸着の記録も年ごとの呼び名に揃える（`renameInSnapMarks`）ので、前の年にその角へ吸着した地物は、
 * 動く年から元の地物の側の角に付いて行く。
 *
 * 部品が書かなかった組は `atAnchorOnly` に返し、T と後の年だけを付け替える。純関数。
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
 * 全部の年へ入れられなかった付け替え（`remap`）と切り口（`atAnchorOnly`）を、T より後ろの錨へ引き継ぐ（歩き方は
 * {@link carryIntoLaterAnchors}）。各履歴の後ろの錨を古い順に見て、錨ごとに決める（B144・B145）。
 *
 * - (a) 付け替え: 体の座標が、分けた結果の新しい体と同じ id だけを付け替える（{@link repointSnapshotWhereUnmoved}）。
 *   動いている錨で付け替えると、分けた年の座標のまま続く新しい地物と、同じ年に同じ id の体が食い違う。先の錨で元の座標に
 *   戻っていれば、また付け替える。
 * - (b) 切り口: その錨の辺の上に乗る隣の輪へ入れる。継承先には入れない。
 * - (c) 動いた角の新しい頂点: 後の年に角が動いていて付け替えられず、その新しい頂点が、元の id を端とする辺の途中に乗るなら、
 *   その辺へ入れる（B278）。手順 0b で付け替えた組でも、動いた錨だけは元の id のまま残るので、対象は `snapshot.vertexRemap`
 *   の全体から拾う。継承先にも入れるが、新しくできた地物には入れない。領土リングを新しく壊す錨では (c) だけを入れず
 *   （B383）、継承先の分だけが壊すなら、隣の分は残す。
 * - その頂点を引かない錨は、触らずに先へ進む（B144）。頂点表に関係する id が無い錨は、地物を歩かずに飛ばす。
 *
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
  // 頂点表にこのどれかが無い歴史の錨では、付け替えも切り口の追加も起きない（写しの頂点表は参照する id
  // をすべて含む。§5.31）。
  const relevant = new Set<VertexId>(remappedOldIds(remap));
  for (const { from } of movedCorners) relevant.add(from);
  const mayHoldCutEdge = (store: VertexStore, start: TimePoint): boolean =>
    seamEdges.some(({ edgeFrom }) => {
      const edge = edgeFrom(start);
      return storeHoldsAny(store, edge.a) && storeHoldsAny(store, edge.b);
    });

  const rewrite = (snap: AnchorSnapshot, entry: { readonly start: TimePoint }): AnchorSnapshot | null => {
    if (!storeHoldsAny(snap.vertices, relevant) && !mayHoldCutEdge(snap.vertices, entry.start)) return null;
    // (a) 付け替え。座標が同じ錨だけ（A5 の作法: 地物ごとに自分の id を 1 度だけ歩く）。
    const repointed = repointSnapshotWhereUnmoved(snap, remap, newBodies, splitVertices, NO_FEATURES);
    let features: readonly Feature[] = repointed.features;
    let store: VertexStore = repointed.store;
    let touched = repointed.touched;
    // B383: 切り口を入れる前のスナップショット。入れた結果が領土リングを新しく壊すなら、付け替え
    // (a) は残して切り口 (b) だけをこの歴史の錨へ入れない。
    const beforeSeams = createAnchorSnapshot(features, store);
    // (b) 手順 0 で入れなかった辺の切り口（従来の方式）: 両端が連続して並び、切り口がその歴史の錨の辺の上に乗る隣の
    // 輪へ入れる。継承先には入れない（従来と同じ。B278）。
    for (const { group, edgeFrom, seamIds } of seamEdges) {
      const edge = edgeFrom(entry.start);
      const takes = features.some(
        (f) => f.id !== inheritorId && hasUncutEdge(f, edge, seamIds, SPLIT_SEAM_HOLDERS, store),
      );
      if (!takes) continue; // この錨はこの辺を引かない（B144: 飛ばして先へ）。
      const before = store;
      // 見つけた辺の両端で、その歴史の錨の辺の上に乗る切り口だけを選ぶ（後ろの歴史の錨では端が動いていることがある。
      // B145）。1 つも乗らない輪には入れない。
      const pick = (a: VertexId, b: VertexId): readonly SeamInsertion[] =>
        seamsOnEdge(group.seams, before, a, b, edge);
      let inserted = false;
      const next = features.map((f) => {
        if (f.id === inheritorId) return f;
        const out = insertSeamsIntoFeature(f, edge, seamIds, group.seams, before, { ...SPLIT_SEAM_HOLDERS, pick });
        if (out !== f) inserted = true;
        return out;
      });
      // 辺は引いているが切り口が 1 つも乗らない錨（端が動いた。B145）は、この錨だけ入れない。
      if (!inserted) continue;
      // 頂点表へは、実際に使われた切り口の頂点データだけを追加する（使われなかった切り口の頂点
      // データを参照されないまま残さない）。
      const cited = new Set<VertexId>(next.flatMap((f) => referencedVertexIds(f)));
      features = next;
      store = createVertexStore([
        ...store.byId.values(),
        ...group.seams.filter((s) => cited.has(s.vertex.id) && !store.byId.has(s.vertex.id)).map((s) => s.vertex),
      ]);
      touched = true;
    }
    // B383 の守りは段階ごとに当てる。(b) が壊す錨では (a) だけを残し、その写しへ (c) を試す。
    let base = createAnchorSnapshot(features, store);
    let baseTouched = touched;
    if (touched && snapshotBreaksRingHierarchy(beforeSeams, base)) {
      base = beforeSeams;
      baseTouched = repointed.touched;
    }
    // (c) 動いた角の新しい頂点を、隣の辺の途中へ入れる（B278 の残り）。継承先の分は段階を分ける。
    // 制約に抵触したら継承先の分だけを見送り、隣の分は残す。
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
 * 動いた角の新しい頂点を、隣の辺の途中に挿入する（B278。{@link carrySplitIntoLaterAnchors} の (c)）。対象は
 * `excludedIds` に無い面情報（`onlyId` があればその地物だけ）のうち、元の id を端点とする辺で、新しい頂点が途中に乗る
 * （{@link liesMidEdge}）ものである。元の id を端点とする辺に絞るため、近くを通るだけの無関係な辺は変わらない。その
 * 歴史の錨の頂点表が新しい id を別の座標で持つ組は挿入しない。同じ辺に乗る頂点は、まとめて 1 回で挿入する（1
 * つずつでは辺の両端が連続しなくなる）。1 つも挿入されなければ null を返す。純関数。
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

/** {@link repointSnapshotWhereUnmoved} で、どの地物も飛ばさないときに渡す空の組。 */
const NO_FEATURES: ReadonlySet<FeatureId> = new Set<FeatureId>();

/**
 * 切り口のうち、頂点表 `store` での辺 a–b の途中に乗るものだけを返す（B145。より新しい年の歴史の錨で辺が縮むと、
 * 外側の切り口だけが外れるので、1 つずつ確かめる）。端の頂点の実体がなければ、確かめられないので空を返す。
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
 * できた側の頂点のうち、世界を一周する輪の辺を割った点でないもの。元の地物の角と、2 つ以上の側が参照する分断線の上の
 * 点および切り口である。割った点は 1 つの側だけが参照する。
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
 * 分割・穴あけの切り口を、全部の年の歴史の錨へ、錨を挿さずに入れる（FR-95・B368。{@link insertCollinearVertex}）。隣の
 * 前後の錨、継承先の前後の錨、T に居ない地物の記録も対象にする。切り口は辺の途中に一直線に乗るので、どの年の形も
 * 変わらない。
 *
 * - 辺ごとに、切り口をまとめて 1 回で入れる（{@link groupSharedEdgeCuts}。1 つずつでは、辺の両端が続かなくなる）。
 * - 辺の両端は、元の id と付け替えた後の id の組で渡す（{@link endpointVariants}。隣が付け替えた後の id で辺を引いている
 *   ことがある）。
 * - 元の地物のほかに、その辺を引く面情報がどの錨にも無ければ、何もしない。
 * - 面情報だけに入れる（面情報は面情報とだけ頂点を共有する。FR-30）。
 * - 切り口の id が同じ年に別の座標で記録にある錨には、入れられない。境がつながらないまま残り、データ整合性チェックが
 *   知らせる。
 * - 前の年へ入れると、その年に新しい重なりか T 字ができる辺は入れず、`atAnchorOnly` に返す。斜めの辺で目盛りに丸めた
 *   切り口がわずかに外へ出て、境を同じ頂点で共有しない隣と重なる形などである。呼び手は、押した年に錨を立てて入れる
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
  marks: readonly SnapMark[] | undefined,
  mint: (prefix: string) => string,
): {
  readonly histories: readonly FeatureHistory[];
  readonly atAnchorOnly: readonly SharedEdgeCutGroup[];
  /** 切り口の乗る辺を 1〜2 点で世界を一周する輪が持つときの、{@link drawnVertices}。持たなければ undefined。 */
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
  // 分割した点は、切り口の乗る辺とは両端が異なる辺を持つ面とも共有する（両端が同じ辺には、後続の処理で切り
  // 口をまとめて入れる）。相手側へ先に入れる（元の地物のより古い年へ先に入れると、相手の辺の途中に乗る頂点が
  // 新しくできてしまい、処理が拒否する）。
  let result: readonly FeatureHistory[] = target === undefined || drawn === undefined
    ? histories
    : shareAlongBorders(histories, carvedFaces(snapshot, target.feature), drawn, anchorTime, calendar, marks, mintVertex, (p, q) => !isCutEdge(p, q));
  const splitsShared = result !== histories;
  const held = groups.filter((group) =>
    edgeHeldByAnother(histories, group.featureId, edgeOf(group), new Set(group.seams.map((s) => s.vertex.id))) ||
    (splitsShared && group.way?.long === true));
  // 2 点の一周の輪では、短いほうの辺に切り口が入ると、長いほうの辺を割る点も必要になる。先に入れて、輪を正しく読み
  // 取れる形に保つ。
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
 * 1〜2 点で世界を一周する輪の長い辺の切り口に、切り口どうしの間（両端の角との間も含む）に残る半周以上の辺を分割する
 * 点を足す。できた片が 2 点の輪なら半周以上の辺のまま表現できるため、片には分割点が不要。同じ辺を持つ隣接面は 3
 * 点以上の輪になるため必要。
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

/** 切り口の辺の両端を、1〜2 点で世界を一周する輪がどれかの歴史の錨で引くか。 */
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
 * 2 点で世界を一周する輪も参照する辺へ、切り口を 1 つずつ入れる。1 つ目で輪が 3 点になり、もう 1 本の長い辺を
 * 割る（{@link insertVertexIntoAreaEdge}）。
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

/**
 * 地物 `owner` のほかの面情報が、どれかの履歴のどれかの歴史の錨で辺 a–b（まだ切り口の入っていない辺）を
 * 参照するかどうか。
 */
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
 * 手順 0 で入れなかった辺の切り口を、T に効いている隣の歴史の錨へ入れる（{@link insertSeamsIntoNeighbour}）。手順 3
 * で隣の端が付け替わっていることがあるため、両端は元の id と付け替えた後の id の組で探す。純粋関数。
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
      // ここは操作年に有効な歴史の錨への挿入であるため、B383 の制約は適用しない。挿入すれば境界が
      // 揃って重なりは消え、穴のはみ出しは確定時の検証（B85）が拒否する。制約を適用すると重なりが
      // 残り、競合解決の画面が先に表示されてしまう。
      return candidate;
    });
  }
  return [...result];
}

/**
 * 共有辺 1 本の切り口をすべて、隣の履歴の同じ辺へ 1 回で入れる。ここでいう隣とは、切られた地物のほかに、両端の id を
 * 連続して参照する地物である。1 つずつ入れると、1 つ目で両端が連続しなくなり、2 つ目以降が入らない。その年に同じ辺が
 * 無ければ、履歴をそのまま返す。純粋関数。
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
  );
  return { featureId: history.featureId, series: updatedSeries };
}

/** All seam nodes that land on ONE original shared edge of ONE target feature. */
interface SharedEdgeCutGroup {
  readonly featureId: FeatureId;
  readonly ringId: RingId;
  readonly edgeStartVertexId: VertexId;
  readonly edgeEndVertexId: VertexId;
  /** 1〜2 点で世界を一周する輪の辺の、始まりから終わりへの進み方。両端だけで決まる辺では undefined。 */
  readonly way: EdgeWay | undefined;
  readonly seams: readonly SeamInsertion[];
}

/**
 * 共有辺の途中の切り口を、元の辺（対象の地物と、両端の頂点 id。向きは問わない）ごとにまとめる。同じ辺を 2 度切っても
 * 1 組になる。切り口の頂点は、丸めた座標をキーにして引く。辺に沿って並べるのは挿入時なので、ここでの順序は問わない。
 * 純粋関数。
 */
function groupSharedEdgeCuts(
  cuts: readonly SplitSharedEdgeCut[],
  splitVertices: readonly Vertex[],
  wayOf: (cut: SplitSharedEdgeCut) => EdgeWay | undefined,
): SharedEdgeCutGroup[] {
  const byKey = new Map<string, SharedEdgeCutGroup & { seams: SeamInsertion[] }>();
  const order: string[] = [];
  for (const cut of cuts) {
    const seam = findVertexAtCoordinate(splitVertices, cut.cutCoordinate);
    // 切り口は分割の片の頂点から作るので、見つからなければ作り方の不具合である。そのまま無視すると、隣の辺に点が
    // 入らず T 字のつなぎ目が残るため、例外を投げて止める。本番では `runGuarded` が「内部エラー」のメッセージに変え、
    // 確定させない。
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
    // 2 点の一周の輪は同じ両端の辺を 2 本持つ。半周以上の辺は、始まりから東へ進むかで分ける。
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
  const mapped = remap.get(id);
  return new Set(mapped === undefined ? [id] : [id, mapped]);
}

/**
 * 切り口の組が乗る辺。両端は、元の id と付け替えた後の id の組で渡す（同じ座標の別 id を 1 つにまとめる付け替えでは、
 * 隣が付け替えた後の id で辺を参照している）。ほかの年の歴史の錨は、その年の呼び名で探す（{@link edgeOverTime}）。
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

/**
 * 分割・穴あけの切り口を入れる対象。面情報だけ（分ける対象は面情報で、面情報は面情報とだけ頂点を共有する。FR-30。
 * 線情報がその辺を参照することは無い）。
 */
const SPLIT_SEAM_HOLDERS: EdgeHolderOptions = { areasOnly: true };

/** The split's minted vertex whose coordinate matches the seam (quantize-aligned). */
function findVertexAtCoordinate(
  vertices: readonly Vertex[],
  coordinate: WorldCoordinate,
): Vertex | undefined {
  return vertices.find((v) => samePointAcrossSeam(v.coordinate, coordinate));
}

/** Swap the inheritor's shape; throws if the inheritor is not a leaf (FR-44). */
function applyInheritorShape(feature: Feature, snapshot: SplitEditProposal): LeafFeature {
  if (feature.kind !== 'leaf') {
    throw new Error('U44: split inheritor must be a leaf feature (FR-44)');
  }
  return withLeafShape(feature, snapshot.inheritorShape);
}

// --- drill slice (U27 DrillEditProposal → holed original + new feature) ----------

/**
 * 穴あけによる新地物生成を確定する（FR-45 / FR-94）。元の地物は、その年の形だけが穴のあいた形に変わり、くり抜いた範囲は、
 * 同じ年に始まる新しい地物になる。手順は分割と同じ {@link applyCarve} で、元の地物が分割の継承先に当たる。穴の縁の頂点は、
 * 元の地物の穴リングと新しい地物の領土リングが同じ id で引く（B281）。
 *
 * 範囲が元の地物の中に収まっていれば、隣の面情報の記録は触らない。元の外周の角や辺に内側から接するときは、分割と同じに
 * 隣へも頂点を入れる（B317・B318・B368）。両方の錨の頂点表には、それぞれの地物が引く頂点だけを残す。
 *
 * その年に元の地物が居なければ `root` をそのまま返す。純粋。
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

/** Swap the original's shape to the holed shape; throws if it is not a leaf (FR-45). */
function applyDrilledShape(feature: Feature, snapshot: DrillEditProposal): LeafFeature {
  if (feature.kind !== 'leaf') {
    throw new Error('U44: drill target must be a leaf feature (FR-45)');
  }
  return withLeafShape(feature, snapshot.holedShape);
}
