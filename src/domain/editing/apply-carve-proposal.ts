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
import { findHistoryContainingIn } from './containing-history';
import { featurePresence, insideAny } from '../affiliation/series-intervals';
import {
  anchorFor,
  snapshotOrEmpty,
  singleAnchorSeries,
  withHistories,
  reshapeInOwnHistory,
  carryIntoLaterAnchors,
} from './anchor-write';
import { editDissolvedAt } from '../affiliation/dissolved-direct-domain';
import { followReusedVertices, citedBodiesOf } from './vertex-track-follow';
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
 * Apply a split proposal: the inheritor feature keeps its identity and history,
 * with ONLY its shape changed at the anchor time (a past-edit on its series,
 * FR-44 / FR-55), and the non-inherited side becomes a NEW {@link FeatureHistory}
 * anchored at the same time (FR-94 — both地物 confirmed in ONE op). Every minted
 * vertex from BOTH sides rides into both anchors' snapshots (教訓 5.20).
 *
 * Touched features = SplitEditProposal.touchedFeatureIds (inheritor + new), so the
 * host re-resolves selection over both, not just the proposal's featureId
 * (Codex true-positive — selection must see both). Pure.
 *
 * 手順は穴あけと同じ 1 本（{@link applyCarve}）。その年に継ぐ地物が居なければ `root` をそのまま返す。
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
  /** 新しくできる地物の元の記録に書く操作（`feature-origin.ts`）。 */
  readonly originKind: OriginKind;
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
  const { inheritorFeatureId, newFeatures, originKind } = proposed;
  const carved = editDissolvedAt(root, inheritorFeatureId, anchorTime, calendar, (r) => writeCarve(r, proposed, anchorTime, calendar));
  if (carved === root) return root;
  return withOrigins(
    root,
    carved,
    { kind: originKind, featureIds: newFeatures.map((f) => f.id), sourceIds: [inheritorFeatureId] },
    anchorTime,
    calendar,
  );
}

function writeCarve(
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
  // 例外（所有者の裁定 2026-12-22 B77）: 元の地物が、分ける前の形と幾何同一の錨を後の年に持つなら、
  // その年には統一が確定している記録なので、新しくできた地物はその年で終わる。後の年の錨は書き換えず、
  // 競合の質問も出さない（名前・色・所属だけが違う錨も形同一とみなす）。形の違う後の錨は今までどおり
  // 競合の質問で決め、優先されなかった側がその年で削られる。
  // ただし、形同一の錨より前に元の地物が一度終わって居なくなる年があるなら（同日追記裁定:
  // 1000 年全域・1500 年終了・2000 年同じ形で再出現を 1200 年に分けた形）、新しくできた地物の
  // 終わりは再出現の年ではなく、居なくなる年（1500 年）に合わせる。1500 年の錨があることが根拠で、空の錨で居なくなる形も同じで、
  // 新しくできた地物が元の地物の居ない年をまたいで続く形にはしない。形同一の錨が無ければ、
  // 終了年があっても新しくできた地物は終わらない（上の B77 の決まりのまま）。
  const identicalLaterEnd = ((): TimePoint | null => {
    const found = findHistoryContainingIn(root.histories, snapshot.inheritorFeatureId, anchorTime, calendar);
    if (found === undefined) return null;
    const at = resolveAt(found.history.series, anchorTime, calendar);
    if (at.kind !== 'present') return null;
    const base = at.entry.anchor.snapshot.features.find((f) => f.id === snapshot.inheritorFeatureId);
    if (base?.kind !== FEATURE_KIND.Leaf) return null;
    const baseShape = landOfShape(base.shape, at.entry.anchor.snapshot.vertices);
    if (baseShape === undefined) return null;
    const entries = found.history.series.entries;
    let identicalStart: TimePoint | null = null;
    for (const entry of entries) {
      if (compareTime(entry.start, anchorTime, calendar) <= 0) continue;
      const later = entry.anchor.snapshot.features.find((f) => f.id === snapshot.inheritorFeatureId);
      if (later?.kind !== FEATURE_KIND.Leaf) continue;
      const shape = landOfShape(later.shape, entry.anchor.snapshot.vertices);
      if (shape !== undefined && sameLand(baseShape, shape)) {
        identicalStart = entry.start;
        break;
      }
    }
    if (identicalStart === null) return null;
    // 形同一の錨より前に元の地物が居なくなる年があれば、新しくできた地物はその年で終わる
    // （追記裁定）。居なくなる形は、終わりを付ける形でも空の錨でも同じに数える（結合側の
    // result-period と同じ featurePresence）。数えるのは自分の歴史だけ（ほかの歴史に残る
    // 古い写しで不在が埋まらないように）。
    const presentUntil =
      featurePresence([found.history], snapshot.inheritorFeatureId, calendar).find((iv) =>
        insideAny(anchorTime, [iv], calendar),
      )?.end ?? null;
    return presentUntil !== null && compareTime(presentUntil, identicalStart, calendar) < 0
      ? presentUntil
      : identicalStart;
  })();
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
        singleAnchorSeries(newAnchor, anchorTime, identicalLaterEnd),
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

  // 3. 共有頂点継続 (FR-95): 手順 0b で付け替えなかった組を、T に効いている全部の記録で付け替える
  // （今までの書き方。T より前から続く記録には T の錨が立つ）。付け替えないと、新しい id を引く 2 つの地物と、元の id を
  // 引く隣の共有が切れ、後で動かしたときに境が裂ける。
  histories = applyVertexRemapToHistories(histories, remapAtAnchorOnly, vertices, anchorTime, calendar);

  // 4. 手順 0 で入れなかった辺（`atAnchorOnly`）の切り口を、T の時点で効いている隣の錨へ入れる（今までの書き方。
  // 隣の T を覆う錨が T より前から効いていれば、T に錨が立つ）。
  histories = insertSeamsAtAnchor(histories, atAnchorOnly, snapshot, anchorTime, calendar, root.snapMarks);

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

  // 7. **上位領域が後の年に形を持つ末端へ戻る記録を持つなら、その記録を集約地物 ＋ 直轄領に作り替える**（FR-37）。
  // 新しくできた地物は終わりを持たない（B77）ので、元の地物が終わった後の年にも上位領域の下位領域として居る。
  // 上位領域がその年に末端として続く形（下位領域が全部終わった年より後へ終了年を延ばした国など。B74）では、
  // 作り替えないと「形を持ったまま下位領域を持つ末端」が残り、開き直すと修復を聞かれる。作り替えは、所属変更と
  // 合体（結合）の「後の年に末端へ戻る行き先」と同じ 1 本（{@link materializeDestinationDirectDomain}）。直轄領は、
  // 末端の形から新しくできた地物のぶんを引いた残り。形から直轄領を作れなければ、同じ断りで確定させない。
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
 * - **動いた角の新しい頂点 (c)**: 新しくできた地物が引く角が後の年の錨で動いていて付け替えられず、
 *   その角の新しい頂点が、隣の面情報の「元の id を一方の端とする辺」の途中に乗るなら、その辺へ入れて
 *   共有頂点にする（B278 の残り）。対象の組は `remap`（全部の年へ入れられなかった組）ではなく
 *   `snapshot.vertexRemap` 全体から拾う。手順 0b で付け替えられた組でも、動いた錨だけが元の id のまま
 *   残るためである。新しくできた地物自身には入れない。継承先の記録どおりの辺にも同じく入れる
 *   （形は変わらず、競合解決で削られない形でも頂点が辺の途中に乗る形を残さない）。B383 の守りは
 *   (b) と段階を分け、(c) が領土リングを新しく壊す錨では (c) だけを入れない。継承先の分は更に
 *   段階を分け、守りに触れたら継承先の分だけを落として隣の分を残す。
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
  // 頂点表にこのどれかが無い錨は、付け替えも切り口も起きない（写しの頂点表は引く id を全部持つ。§5.31）。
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
    // B383: 切り口を入れる前の写し。入れた結果が領土リングを新しく壊すなら、
    // 付け替え (a) は残して切り口 (b) だけをこの錨へ入れない。
    const beforeSeams = createAnchorSnapshot(features, store);
    // (b) 手順 0 で入れなかった辺の切り口（今までの書き方）: 両端が続けて並び、切り口がその錨の辺の上に乗る隣の輪へ。
    // 継承先には入れない（今までと同じ。B278）。
    for (const { group, edgeFrom, seamIds } of seamEdges) {
      const edge = edgeFrom(entry.start);
      const takes = features.some(
        (f) => f.id !== inheritorId && hasUncutEdge(f, edge, seamIds, SPLIT_SEAM_HOLDERS, store),
      );
      if (!takes) continue; // この錨はこの辺を引かない（B144: 飛ばして先へ）。
      const before = store;
      // 見つけた辺の両端（その輪が引く id）で、その錨の辺の上に乗る切り口だけを選ぶ（後ろの錨では端が動いていることが
      // ある。B145。同じ辺の切り口は 1 つずつ選ぶ。GPT の審査 1）。1 つも乗らない輪には入れない。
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
      // 頂点表へは、実際に入った切り口の体だけを足す（入らなかった切り口の体を孤児として残さない）。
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
    // (c) 動いた角の新しい頂点を、隣の辺の途中へ入れる（B278 の残り）。
    // 継承先の分は段階を分ける。守りに触れたら継承先の分だけを落とし、隣の分は残す。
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
 * **動いた角の新しい頂点を、隣の辺の途中へ入れる**（B278 の残り。{@link carrySplitIntoLaterAnchors} の (c)）。
 * 写しの中で、`excludedIds` に無い面情報（`onlyId` があればその地物だけ）の輪が、元の id を一方の端とする辺を持ち、
 * その角の新しい頂点がその辺の途中に乗る（{@link liesMidEdge}）なら、その辺へ入れる。辺を元の id を
 * 端とするものに絞るので、たまたま近くを通る無関係な辺を共有頂点に変えることはない。その錨の頂点表が
 * 新しい id を別の座標で持つ組は入れない（同じ年に同じ id の体が 2 つの座標を持つ形を作らない）。
 * 同じ辺に乗る頂点はまとめて 1 回で入れる（1 つずつ入れると辺の両端が続かなくなる）。入れた頂点の体は、
 * 頂点表に同じ id の体が無いときだけ足す。1 つも入らなければ null。純関数。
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
 * 切り口のうち、頂点表 `store` での辺 a–b の途中に乗るものだけ（B145。同じ辺の切り口は 1 つずつ選ぶ。
 * 後ろの錨で辺が縮むと、外側の切り口だけが辺から外れる。GPT の審査 1）。端の体が無ければ空
 * （確かめられないので入れない）。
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
 * できた側の頂点のうち、世界を一周する輪の辺を割った点でないもの。元の地物の角と、2 つ以上の側が引く分断線の上の点と
 * 切り口である。割った点は 1 つの側だけが引く。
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
  // 割った点は、切り口の乗る辺と両端の違う辺を持つ面とも共有する（両端の同じ辺には、下で切り口をまとめて入れる）。相手へ先に入れる（元の地物の前の年へ先に入れると、相手の辺の
  // 途中に乗る頂点が新しくできるので、部品が断る）。
  let result: readonly FeatureHistory[] = target === undefined || drawn === undefined
    ? histories
    : shareAlongBorders(histories, carvedFaces(snapshot, target.feature), drawn, anchorTime, calendar, marks, mintVertex, (p, q) => !isCutEdge(p, q));
  const splitsShared = result !== histories;
  const held = groups.filter((group) =>
    edgeHeldByAnother(histories, group.featureId, edgeOf(group), new Set(group.seams.map((s) => s.vertex.id))) ||
    (splitsShared && group.way?.long === true));
  // 2 点の一周の輪では、短いほうの辺に切り口が入ると、長いほうの辺を割る点も要る。先に入れて、輪が読める形を保つ。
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
 * 1〜2 点で世界を一周する輪の長い辺の切り口に、切り口どうしの間（両端の角との間も）に残る半周以上の辺を割る点を足す。
 * できた片が 2 点の輪なら半周以上の辺のまま書けるので、片には割る点が無い。同じ辺を持つ隣は 3 点以上の輪になるので要る。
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
  const owner = findHistoryContainingIn(histories, id, at, calendar);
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
 * 2 点で世界を一周する輪も引く辺へ、切り口を 1 つずつ入れる。1 つ目で輪が 3 点になり、もう 1 本の長い辺を割る
 * （{@link insertVertexIntoAreaEdge}）。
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

/** 地物 `owner` のほかの面情報が、どれかの履歴のどれかの錨で辺 a–b（まだ切り口の入っていない辺）を引くか。 */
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
      // ここは操作年に効く錨への挿入なので、B383 の守りは掛けない。入れれば境が
      // 揃って重なりは消え、穴のはみ出しは確定の関門（B85）が断る。守りを掛けると
      // 重なりが残って競合解決の板が先に出てしまう。
      return candidate;
    });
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
  wayOf: (cut: SplitSharedEdgeCut) => EdgeWay | undefined,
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
 * 切り口の組が乗る辺。両端は、元の id と付け替えた後の id の組で渡す（同じ座標の別 id を 1 つへ畳む付け替えでは、隣が
 * 付け替えた後の id で辺を引いている）。ほかの年の錨は、その年の呼び名で探す（{@link edgeOverTime}）。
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
 * 分割・穴あけの切り口を入れる相手。面情報だけ（分ける対象は面情報で、面情報は面情報とだけ頂点を共有する。FR-30。
 * 線情報がその辺を引くことは無い）。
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
