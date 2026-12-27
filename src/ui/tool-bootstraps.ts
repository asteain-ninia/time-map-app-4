// 作図の道具（追加・分割・輪郭・穴あけ・結合・所属変更）を組み立てる準備と、プロジェクト全体で 1 つの id の採番器。
// React の状態を持たない工場の関数だけを置く。組み立て（App.tsx）が呼び、根と年は呼ぶたびに読む関数で受け取る。

import { resolveGoverningSeries } from './time/governing-series';
import { featureSnapshotNear } from './property/existence-status';
import { getCalendar, type Calendar } from '../domain/time/calendar';
import type { DomainProject } from '../domain/persistence/index';
import {
  featureByIdAt,
  featuresAt,
  recordedFeaturesAt,
  verticesAt,
  leafAtPoint,
  leafTargetShapeAt,
} from './live-lookup';
import { drawnAreaAt, liveHitTestAt, type DrawnAreaAtPointInput } from './map/live-hit-test';
import { UI_COMMAND_LABEL } from './shell/command-result';
import type {
  FeatureAtPoint,
  ResolveFeature,
  ResolveFeatures,
  ResolveLeafShape,
  ResolveRecordedFeatures,
  ResolveShapes,
  ResolveVertexStore,
} from './shell/tool-ports';
import { featureShapesAt } from './discovery/marked-shapes';
import { FEATURE_KIND, featureDisplayName } from '../domain/feature';
import { ORIGIN_KIND, originEventsOf, type OriginEvent } from '../domain/feature-origin';
import {
  createIdGeneratorState,
  nextRawId,
  type IdGeneratorState,
  type IdReservation,
} from '../domain/id-generator';
import { asFeatureId, asRingId, asVertexId, type ShapeToolIdPorts } from '../domain/ids';
import type { WorldCoordinate } from '../domain/coordinate';
import { HIT_KIND } from '../domain/selection/index';
import { worldToScreen } from '../render/vtransform';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import { PROCESS_STATUS, REJECTION_KIND, type EditProposal } from '../domain/consistency/index';
import type { AddSnapshot } from '../domain/add/index';
import { compare } from '../domain/time/normalized';
import { isWholeWorldOutline, type Ring } from '../domain/ring';
import type { TimePoint } from '../domain/time/time-point';
import {
  createLiveAddBinding,
  createLiveShapeEditBinding,
  createLiveKnifeBinding,
  createLiveMergeBinding,
  createLiveAffiliationBinding,
} from './consistency-binding';
import type { AddIdPorts } from '../domain/add/index';
import type { StartAddProcess, StartAddProcessWithProgress } from './add/useAddTool';
import type { ApplyResolutionsWithProgress } from './conflict/useConflictResolution';
import type { VertexStore } from '../domain/vertex';
import type { Feature, LeafFeature } from '../domain/feature';
import type { FeatureId } from '../domain/ids';
import type {
  StartSplitProcess,
} from './knife/index';
import {
  assembleSplitProposal,
  createInheritanceChoiceAt,
  cutsBreakNeighbour,
  toEditProposal as toSplitEditProposal,
  type SplitEditProposal,
  type SplitResult,
} from '../domain/knife/index';
import { createMergeVertexReuseCheck, createVertexReuseCheck, type VertexReuseCheck } from '../domain/vertex-reuse';
import type {
  ResolveCurrent as RingResolveCurrent,
  StartRingEditProcess,
} from './ring-edit/index';
import { confirmRingEdit, type RingIdPorts } from '../domain/ring-edit/index';
import type { FeatureSnapshot as RingFeatureSnapshot } from '../domain/editing/index';
import type {
  StartDrillProcess,
} from './drill/index';
import { createLiveDrillBinding } from './consistency-binding';
import type { DrillEditProposal } from '../domain/drill/index';
import type {
  StartMergeProcess,
} from './merge/index';
import { createNeighbourBorders, type MergeProposal, type NeighbourBorders } from '../domain/merge/index';
import type {
  ResolveReservedIds as ReparentResolveReservedIds,
  StartAffiliationProcess,
} from './reparent/index';
import type { AffiliationSnapshot } from '../domain/editing/apply-affiliation-proposal';
import type { DomainRoot } from './consistency-context';

// --- shared id minter (finding 3: single generator + reservation set) --------
//
// Add and Knife must NOT mint ids from independent generators seeded at the same
// (time:0, counter:0): two empty generators produce identical first ids (v-0-0,
// f-0-0, …) and collide, and neither generator knew about ids already in the
// LOADED project. A collision silently last-wins in the VertexStore Map (座標/地物
// が無通知で失われる). So the composition root owns ONE minter, shared by both
// tools, that on every mint passes the CURRENT full set of project ids PLUS the
// ids it has already issued this session as the `existing` set nextRawId skips.

/** A shared `mint(prefix)` over one generator state + a live-project reservation. */
export type SharedIdMint = (prefix: string) => string;

/**
 * Build the single shared minter the composition root hands to BOTH tool
 * bootstraps. State (counter / time) is private and monotonic; on each mint the
 * `existing` set is the union of (a) every id currently in the live project and
 * (b) every id this minter has already issued this session — so a freshly minted
 * id can collide with neither stored data nor another tool's earlier output
 * (教訓 5.37 重複チェック). The time source is a monotonic tick so same-tick mints
 * still differ by counter.
 */
export function createSharedIdMint(getRoot: () => DomainProject): SharedIdMint {
  let state: IdGeneratorState = createIdGeneratorState();
  let tick = 0;
  const issued = new Set<string>();
  // PERF (bughunt2): collectRawIds walks the WHOLE project
  // (histories × entries × features × vertices/rings). The previous code re-ran
  // it on EVERY mint, so assembling one add proposal with V vertices did V+ full
  // traversals → O(V × project_size) per add/knife, quadratic on large projects.
  // The domain root is IMMUTABLE — every commit yields a brand-new root object
  // (store reducers never mutate in place) — so the scan result is stable until
  // the root reference changes. Memoize the scan keyed by root IDENTITY and only
  // union the session-issued ids per call (教訓 5.37 重複チェック still satisfied:
  // `existing` always = current project ids ∪ this session's issued ids).
  let scannedRoot: DomainProject | null = null;
  let scannedIds = new Set<string>();
  return (prefix: string): string => {
    const root = getRoot();
    if (root !== scannedRoot) {
      scannedRoot = root;
      scannedIds = collectRawIds(root);
    }
    // Issued ids are unioned into the cached project scan WITHOUT mutating it,
    // because nextRawId only READS `existing` (IdReservation = membership test);
    // we feed a composite view that defers to both sets (no per-mint copy).
    const existing: IdReservation = {
      has: (id: string): boolean => scannedIds.has(id) || issued.has(id),
    };
    const g = nextRawId(prefix, state, () => (tick += 1), existing);
    state = g.state;
    issued.add(g.value);
    return g.value;
  };
}

// --- The add bootstrap (id ports + the U13 seam) ----------------------------

export interface AddBootstrap<S> {
  readonly ids: AddIdPorts;
  readonly nextRingId: () => ReturnType<typeof asRingId>;
  readonly startProcess: StartAddProcess<S>;
  readonly startProcessWithProgress: StartAddProcessWithProgress<S>;
  /** 重なりで止まった 1 つの提案の［適用］を、区切って進める口。進んでいる間も［キャンセル］と Esc で取りやめられる（B490）。 */
  readonly applyResolutionsWithProgressFor: (proposal: EditProposal<AddSnapshot>) => ApplyResolutionsWithProgress<S>;
}

export function createAddBootstrap<S>(getRoot: () => S, mint: SharedIdMint): AddBootstrap<S> {
  // Ids are minted through the SHARED minter (finding 3): one generator + a live
  // reservation set over the whole project, shared with the knife bootstrap, so
  // Add/Knife/loaded ids can never collide (教訓 5.37 重複チェック).
  const ids: AddIdPorts = {
    nextFeatureId: () => asFeatureId(mint('f')),
    nextVertexId: () => asVertexId(mint('v')),
  };
  const nextRingId = (): ReturnType<typeof asRingId> => asRingId(mint('r'));

  // U44 — the LIVE U13 binding. `createLiveAddBinding` builds the full
  // ConsistencyPorts<DomainRoot, AddSnapshot> adapter (applyProposal = U44's
  // applyAddProposal; U09 time / U10 spatial / U06 difference / U12 single-undo)
  // over the live root read at process-start (getRoot, never a stale capture —
  // 教訓 5.6). The controller consumes StartAddProcess<S> as a contract (教訓 5.33);
  // the swap is contract-clean. The bootstrap's id ports back the U06 resolution
  // write-back ring/vertex minting. The binding is generic over the domain root S
  // (here always DomainProject), matching the controller's StartAddProcess<S>.
  const live = createLiveAddBinding({
    getRoot: getRoot as unknown as () => DomainRoot,
    nextVertexId: ids.nextVertexId,
    nextRingId,
  });
  const startProcess = live.startProcess as unknown as StartAddProcess<S>;

  return {
    ids, nextRingId, startProcess,
    startProcessWithProgress: live.startProcessWithProgress as unknown as StartAddProcessWithProgress<S>,
    applyResolutionsWithProgressFor: (proposal) =>
      live.applyResolutionsWithProgressFor(proposal) as unknown as ApplyResolutionsWithProgress<S>,
  };
}

// --- 選んだまま存在しない年（B26） --------------------------------------------

/**
 * 地物が `at` の年に存在しない理由になる結合。できた時点より古い年なら、その地物ができた結合、新しい年なら、その地物を元に
 * した結合のうち `at` に一番近いもの（結合でできた地物が、後の年にまた結合の元になることがある）。
 */
function mergeExplaining(events: readonly OriginEvent[], at: TimePoint, calendar: Calendar): OriginEvent | undefined {
  const merges = events.filter((e) => e.kind === ORIGIN_KIND.Merge);
  return (
    merges.find((e) => e.side === 'result' && compare(at, e.at, calendar) < 0) ??
    merges.filter((e) => e.side === 'source' && compare(e.at, at, calendar) <= 0).at(-1)
  );
}

/** 選んでいる地物が、結合でできた（`result`）か、結合の元になった（`source`）か。`at` は結合した時点。 */
export type AbsentMerged = Pick<OriginEvent, 'side' | 'at'> & { readonly name: string };

/**
 * 選んでいる地物が `at` の年に存在しなければ、その名前（無ければ null）を返す。存在するなら null。
 * 名前は素性欄の見出しと同じ 1 本（`featureSnapshotNear`）で、その年より前の最後の姿から引く。
 * `merged` は、`at` の年に同じ名前の別の地物が存在するときの見分け（B778）。結合でできた地物と元の地物は、
 * 名前が同じになりやすい。結合の記録が無ければ付けない。
 */
export function absentSelectionAt(
  root: DomainRoot,
  featureId: FeatureId | null,
  at: TimePoint,
  calendar: Calendar,
): { readonly name: string | null; readonly merged?: AbsentMerged } | null {
  if (featureId === null) return null;
  if (featureByIdAt(root, at, featureId) !== undefined) return null;
  const governing = resolveGoverningSeries(root, featureId, at, calendar);
  const near = featureSnapshotNear(governing?.series ?? null, featureId, at, calendar);
  const shown = near === undefined ? null : featureDisplayName(near);
  if (shown === null || shown === String(featureId)) return { name: null };
  const merge = featuresAt(root, at).some((f) => featureDisplayName(f) === shown)
    ? mergeExplaining(originEventsOf(root, featureId, calendar), at, calendar)
    : undefined;
  return merge === undefined ? { name: shown } : { name: shown, merged: { name: shown, side: merge.side, at: merge.at } };
}

// --- The knife bootstrap (id ports + domain-lookup stubs + the U13 seam) -----

export interface KnifeBootstrap<S> {
  readonly ids: ShapeToolIdPorts;
  /** 元の頂点を新しい片が使い回してよいかの判定（確定の時点の履歴と年で作る。B136 / GPT の指摘）。 */
  readonly reusableVertex: () => VertexReuseCheck;
  readonly resolveFeature: ResolveFeature;
  readonly resolveStore: ResolveVertexStore;
  readonly featureAtPoint: FeatureAtPoint;
  /** Resolve a target id → its leaf shape at the current time (W3-A 対象面強調). */
  readonly resolveLeafShape: ResolveLeafShape;
  /**
   * 切り口が隣の輪郭を壊し、確定の検査が断る分割の、断りの文（ほかは null）。隣が壊れると分かったときだけ、仮の番号と
   * 名前で確定の手続きを 1 度通して決める。重なりの解決へ進めるなら断らない。
   */
  readonly cutRefusal: (target: LeafFeature, result: SplitResult, inheritIndex: number) => string | null;
  readonly startProcess: StartSplitProcess<S>;
  /** 重なりで止まった 1 つの提案の［適用］を、区切って進める口。進んでいる間も［キャンセル］と Esc で取りやめられる（B490）。 */
  readonly applyResolutionsWithProgressFor: (
    proposal: EditProposal<SplitEditProposal>,
  ) => ApplyResolutionsWithProgress<S>;
}

export function createKnifeBootstrap(
  getRoot: () => DomainRoot,
  getTime: () => TimePoint,
  mint: SharedIdMint,
  isVisibleTarget: (featureId: FeatureId) => boolean,
): KnifeBootstrap<DomainRoot> {
  // Ids are minted through the SAME shared minter the add bootstrap uses (finding
  // 3): a single generator + a project-wide reservation set, so a knife-minted id
  // can collide with neither an add-minted id nor a loaded id (教訓 5.37).
  const ids: ShapeToolIdPorts = {
    nextFeatureId: () => asFeatureId(mint('f')),
    nextVertexId: () => asVertexId(mint('v')),
    nextRingId: () => asRingId(mint('r')),
  };

  // LIVE domain-lookup ports (P0-B): resolve against the CURRENT committed root at
  // the CURRENT time, read at call time so a load / time move / edit is reflected
  // without a stale capture (教訓 5.6). They share the single live-lookup rule
  // (live-lookup.ts) the consistency binding uses, so対象面選択 and U13 spatial
  // detection can never disagree about which feature is where (二重真実源を作らない,
  // 教訓 5.29). resolveStore returns the vertices effective at the same time so the
  // hook's geometry (checkSplittable / executeSplit) resolves against real coords.
  // FR-113 (W3-AB fix-forward): the visibility gate is NOT just an acquisition-time
  // filter. `resolveFeature` backs the confirm / save geometry path, so leaving it
  // ungated let a target acquired while visible stay splittable after the user hid it
  // (個別非表示 / 種別オフ) — the very 不変条件「非表示地物はツール取得からも消える
  // (描画==ヒット==分割対象)」W3-A declared. Gating it here makes the invariant hold for
  // the WHOLE session, not just the click (多重防御: the controller also drops such a
  // target, but the geometry path must never depend on that).
  const resolveFeature: ResolveFeature = (featureId): Feature | undefined =>
    isVisibleTarget(featureId)
      ? featureByIdAt(getRoot(), getTime(), featureId)
      : undefined;
  const resolveStore: ResolveVertexStore = (): VertexStore => verticesAt(getRoot(), getTime());
  // 後ろの錨に出てくる頂点は新しい片に使い回さない（B136 の直しへの GPT の指摘）。確定の時点の
  // 履歴と年で作る（教訓 5.6）。書き置きも渡す（止める指摘2。結合には渡さない）。
  const reusableVertex = (): VertexReuseCheck => {
    const root = getRoot();
    return createVertexReuseCheck(root.histories, getTime(), getCalendar(root.settings.calendarId), root.snapMarks);
  };
  // W3-A: 対象面探索は INDIVIDUAL LEAF を拾う `leafAtPoint` — ring-edit
  // / drill と同じ規約 (HB3-16 と同型). ナイフだけが表示解決の `drawnAreaAt` に残っていて、
  // 「取得した対象(描かれている集約体 id)」と「強調表示(生リーフ形状 leafShapeAt)」が別解決
  // = 二重真実源だった。既定の集約表示 (N=0) で症状が出る:
  //   - FR-35 の真の集約体(shapeless)を返すと leafShapeAt が undefined → 強調ゼロ、かつ
  //     hook の LEAF ゲートに必ず弾かれて分割そのものが到達不能 (深度を上げるまで切れない);
  //   - FR-37 の直轄領構成(子を持つ末端)では丸め先の親 id が返り、強調されるのは親の生形状
  //     = クリックした場所と別の場所が光る (hb4-1-b2-child-click.png)。
  // FR-44「集約地物は直接分割できない」は「集約体を対象にして拒否する」ではなく「クリック
  // 位置の末端リーフへ解決する」で満たす (HB3-16 前例: 集約表示中でも集約体の下の個別リーフ
  // を直接ターゲットにできなければならない)。描かれていないリーフを選ぶ違和感は、下の
  // `resolveLeafShape` によるツール側の対象面強調で「選んだ形が地図上に見える」ことで解消
  // する(両方セットで意味を持つ)。hook の LEAF ゲートは多重防御として残す。
  // FR-113 (Codex F1): 個別非表示 / 種別オフ / 深度フィルタで隠れたリーフは対象から外す
  // (描画==ヒット==分割対象)。Read at call time (教訓 5.6 / 5.29)。
  const featureAtPoint: FeatureAtPoint = (point): FeatureId | null => {
    const leafId = leafAtPoint(getRoot(), getTime(), point);
    return leafId !== null && isVisibleTarget(leafId) ? leafId : null;
  };
  // 単一真実源: 対象取得 (`leafAtPoint`) と対象面強調 (`leafTargetShapeAt`) は同じ live-lookup
  // 由来なので、強調される形 == クリックで取得した対象 == 実際に切られる形。
  // W3-AB fix-forward: the SAME FR-113 gate `featureAtPoint` applies, so「取得できない形は
  // 強調もされない」— the emphasis and the acquisition share ONE visibility verdict, and a
  // target hidden AFTER acquisition resolves to `undefined` (which the controller reads as
  // 「対象が消えた」and returns to 対象選択).
  const resolveLeafShape: ResolveLeafShape = (featureId) =>
    isVisibleTarget(featureId)
      ? leafTargetShapeAt(getRoot(), getTime(), featureId)
      : undefined;

  // U44 — the LIVE U13 binding for split. The proposal is ALREADY a U13
  // EditProposal<SplitEditProposal> (toEditProposal ran in the hook), so the swap is
  // contract-clean.
  const live = createLiveKnifeBinding({
    getRoot,
    nextVertexId: ids.nextVertexId,
    nextRingId: ids.nextRingId,
  });
  const startProcess = live.startProcess;
  const cutRefusal = (target: LeafFeature, result: SplitResult, inheritIndex: number): string | null => {
    const store = resolveStore();
    if (!cutsBreakNeighbour(featuresAt(getRoot(), getTime()), store, target.id, result.edgeCuts)) return null;
    const { attributes, color } = target;
    const trial = startProcess(toSplitEditProposal(assembleSplitProposal({
      target, store: store.byId, result, choice: createInheritanceChoiceAt(inheritIndex), nonInherited: { attributes, color }, ids, reusable: reusableVertex(),
    }), getTime()));
    return trial.status === PROCESS_STATUS.Rejected && trial.kind === REJECTION_KIND.ConstraintViolation ? trial.message : null;
  };
  const applyResolutionsWithProgressFor = (
    proposal: EditProposal<SplitEditProposal>,
  ): ApplyResolutionsWithProgress<DomainRoot> => live.applyResolutionsWithProgressFor(proposal);

  return {
    ids,
    reusableVertex,
    resolveFeature,
    resolveStore,
    featureAtPoint,
    resolveLeafShape,
    cutRefusal,
    startProcess,
    applyResolutionsWithProgressFor,
  };
}

// --- The ring-edit bootstrap (id ports + live-lookup + the U24/U13 seam) -------

export interface RingEditBootstrap<S> {
  readonly ids: RingIdPorts;
  readonly resolveFeature: ResolveFeature;
  readonly resolveStore: ResolveVertexStore;
  readonly current: RingResolveCurrent<S>;
  readonly featureAtPoint: FeatureAtPoint;
  readonly startProcess: StartRingEditProcess<S>;
  /** 重なりで止まった 1 つの提案の［適用］を、区切って進める口。進んでいる間も［キャンセル］と Esc で取りやめられる（B490）。 */
  readonly applyResolutionsWithProgressFor: (
    proposal: EditProposal<RingFeatureSnapshot>,
  ) => ApplyResolutionsWithProgress<S>;
}

export function createRingEditBootstrap(
  getRoot: () => DomainRoot,
  getTime: () => TimePoint,
  mint: SharedIdMint,
  isVisibleTarget: (featureId: FeatureId) => boolean,
): RingEditBootstrap<DomainRoot> {
  // Ids minted through the SAME shared minter add / knife / merge use (finding 3): one
  // generator + a project-wide reservation set, so a ring-edit-minted id (the new hole
  // / enclave ring + its vertices) can collide with neither another tool's output nor
  // loaded data (教訓 5.37).
  const ids: RingIdPorts = {
    nextRingId: () => asRingId(mint('r')),
    nextVertexId: () => asVertexId(mint('v')),
  };

  // LIVE domain-lookup ports (P0-B): resolve against the CURRENT committed root at the
  // CURRENT time, read at call time so a load / time move / edit is reflected without a
  // stale capture (教訓 5.6). They share the SAME live-lookup rule the consistency
  // binding uses (二重真実源を作らない, 教訓 5.29). featureAtPoint picks an INDIVIDUAL
  // leaf (like knife) — ring-edit targets one末端 face's ring set, so a child inside an
  // aggregate must be directly pickable (HB3-16 と同型).
  // 取得のときだけでなく持っているあいだも同じ関門を通す（分けると同じ。描いていない面を掴んだまま
  // 残さない。B134）。
  const resolveFeature: ResolveFeature = (featureId): Feature | undefined =>
    isVisibleTarget(featureId)
      ? featureByIdAt(getRoot(), getTime(), featureId)
      : undefined;
  const resolveStore: ResolveVertexStore = (): VertexStore => verticesAt(getRoot(), getTime());
  // FR-113 (Codex F1): reject an FR-113-hidden leaf so a 個別非表示 / 種別オフ / 深度 leaf
  // is never a ring-edit target (raw-leaf picking preserved; only visibility layered on).
  const featureAtPoint: FeatureAtPoint = (point): FeatureId | null => {
    const leafId = leafAtPoint(getRoot(), getTime(), point);
    return leafId !== null && isVisibleTarget(leafId) ? leafId : null;
  };

  // U44 — the LIVE U13 binding for ring-edit (FR-22/24 は U13 スタブを回避できる大きな
  // 利点): confirmRingEdit → confirmRelease → ConsistencyPorts<DomainRoot,
  // FeatureSnapshot> = the SAME live `createLiveEditBinding` the edit-session drag
  // confirm uses (applyProposal = applyEditProposal). So an add-hole / delete-ring
  // actually reaches Committed, exactly like an edit-mode vertex drag.
  const access = {
    getRoot: () => getRoot(),
    // U4 study fix — the ring-edit confirm CAN surface a spatial conflict (a new
    // enclave/hole ring against a neighbour); the U06 resolution write-back needs the
    // SAME shared minters the bootstrap's RingIdPorts use (one series, 教訓 5.37).
    nextVertexId: ids.nextVertexId,
    nextRingId: ids.nextRingId,
  };
  // **確定の報せを「穴・飛び地の追加／削除」にする**（増分 5 の手直し E2 / バグ狩り #8）。
  //
  // 旧版は label を渡さずに 1 本だけ作っていたので、`createLiveEditBinding` の既定
  // （`UI_COMMAND_LABEL.Edit`）へ落ち、**輪郭を確定しても状態行に「素性の変更を行いました」
  // としか出なかった** ―― 何が起きたのか読み取れない（教訓 5.12）。
  //
  // 追加か削除かは **確定した形そのもの**から決める（環の数が増えたか減ったか）。
  // 道具の局面（`subMode`）を確定の入口まで運ぶ道を新設するより、結果から見るほうが
  // 経路が 1 本で済む（教訓 5.6: 経路ではなく結果状態で判定する）。
  // 断りは、追加ツール・分割と同じ「この形を確定しませんでした（「○○」の△年の形）…」にする（B671）。
  const liveAdd = createLiveShapeEditBinding(access, UI_COMMAND_LABEL.RingAdd, true);
  const liveDelete = createLiveShapeEditBinding(access, UI_COMMAND_LABEL.RingDelete, true);
  /** その地物がいま持っている環（引けなければ空）。 */
  const ringsNow = (root: DomainRoot, featureId: FeatureId): readonly Ring[] => {
    const f = featureByIdAt(root, getTime(), featureId);
    return f !== undefined && f.kind === FEATURE_KIND.Leaf ? f.shape.rings : [];
  };
  const bindingFor = (
    snapshot: RingFeatureSnapshot,
  ): ReturnType<typeof createLiveShapeEditBinding> => {
    // 最後の外周を消して面ごと消える写しには地物が無い。環の数では決まらないので、消した
    // 印で削除へ送る（B99。以前は追加へ落ちて「穴・飛び地の追加を行いました」と言っていた）。
    if (snapshot.deletedFeatureId !== undefined) return liveDelete;
    const after = snapshot.feature;
    if (after === undefined || after.kind !== FEATURE_KIND.Leaf) return liveAdd;
    const before = ringsNow(getRoot(), after.id);
    // 一周する海を削除すると、海岸線の輪が世界の全部の外周に替わるので、輪の数は減らないことがある。
    if (after.shape.rings.some(isWholeWorldOutline) && !before.some(isWholeWorldOutline)) return liveDelete;
    return after.shape.rings.length >= before.length ? liveAdd : liveDelete;
  };
  // The hook's StartRingEditProcess is the confirm entry: assemble the ONE complete-
  // state proposal (snapshot) and drive U24→U13. add / delete are always a real change
  // (changed: true), so the no-op guard never suppresses them (教訓 5.24).
  // 束ねの `.ports` は検出が空なので渡さない。`startProcess` が提案に結び直す（B97 / 教訓 5.101）。
  const startProcess: StartRingEditProcess<DomainRoot> = (snapshot, anchorTime, current) =>
    confirmRingEdit<DomainRoot>({
      snapshot,
      anchorTime,
      current,
      runProcess: (proposal) => bindingFor(snapshot).startProcess(proposal),
      changed: true,
    });
  const applyResolutionsWithProgressFor = (
    proposal: EditProposal<RingFeatureSnapshot>,
  ): ApplyResolutionsWithProgress<DomainRoot> => bindingFor(proposal.snapshot).applyResolutionsWithProgressFor(proposal);

  return {
    ids,
    resolveFeature,
    resolveStore,
    current: () => getRoot(),
    featureAtPoint,
    startProcess,
    applyResolutionsWithProgressFor,
  };
}

// --- The drill bootstrap (id ports + live-lookup + the U13 seam) ---------------

export interface DrillBootstrap<S> {
  readonly ids: ShapeToolIdPorts;
  readonly resolveFeature: ResolveFeature;
  readonly resolveStore: ResolveVertexStore;
  readonly reusableVertex: () => VertexReuseCheck;
  readonly featureAtPoint: FeatureAtPoint;
  readonly startProcess: StartDrillProcess<S>;
  /** 重なりで止まった 1 つの提案の［適用］を、区切って進める口。進んでいる間も［キャンセル］と Esc で取りやめられる（B490）。 */
  readonly applyResolutionsWithProgressFor: (
    proposal: EditProposal<DrillEditProposal>,
  ) => ApplyResolutionsWithProgress<S>;
}

export function createDrillBootstrap(
  getRoot: () => DomainRoot,
  getTime: () => TimePoint,
  mint: SharedIdMint,
  isVisibleTarget: (featureId: FeatureId) => boolean,
): DrillBootstrap<DomainRoot> {
  // Ids minted through the SAME shared minter add / knife / merge / ring-edit use
  // (finding 3): one generator + a project-wide reservation set, so a drill-minted id
  // (the new feature + its ring + its vertices) can collide with neither another tool's
  // output nor loaded data (教訓 5.37).
  const ids: ShapeToolIdPorts = {
    nextFeatureId: () => asFeatureId(mint('f')),
    nextVertexId: () => asVertexId(mint('v')),
    nextRingId: () => asRingId(mint('r')),
  };

  // LIVE domain-lookup ports (P0-B): resolve against the CURRENT committed root at the
  // CURRENT time, read at call time so a load / time move / edit is reflected without a
  // stale capture (教訓 5.6). They share the SAME live-lookup rule the consistency
  // binding uses (二重真実源を作らない, 教訓 5.29). featureAtPoint picks an INDIVIDUAL
  // leaf (like knife / ring-edit) — drill targets one末端 face, so a child inside an
  // aggregate must be directly pickable (HB3-16 と同型); the hook's LEAF gate +
  // checkDrillable's NotTerminal reject a body-click that resolves to an aggregate.
  // 取得のときだけでなく持っているあいだも同じ関門を通す（分けると同じ。描いていない面を掴んだまま
  // 残さない。B134）。
  const resolveFeature: ResolveFeature = (featureId): Feature | undefined =>
    isVisibleTarget(featureId)
      ? featureByIdAt(getRoot(), getTime(), featureId)
      : undefined;
  const resolveStore: ResolveVertexStore = (): VertexStore => verticesAt(getRoot(), getTime());
  // 後ろの錨に出てくる頂点は、新しくできた地物に使い回さない（分割と同じ判定。範囲が元の外周の角に重なるとき）。
  // 確定の時点の履歴と年で作る（教訓 5.6）。書き置きも渡す（止める指摘2。結合には渡さない）。
  const reusableVertex = (): VertexReuseCheck => {
    const root = getRoot();
    return createVertexReuseCheck(root.histories, getTime(), getCalendar(root.settings.calendarId), root.snapMarks);
  };
  // FR-113 (Codex F1): reject an FR-113-hidden leaf as a drill target (raw-leaf preserved).
  const featureAtPoint: FeatureAtPoint = (point): FeatureId | null => {
    const leafId = leafAtPoint(getRoot(), getTime(), point);
    return leafId !== null && isVisibleTarget(leafId) ? leafId : null;
  };

  // U44 — the LIVE U13 binding for drill. The proposal handed to startProcess is ALREADY
  // a U13 EditProposal<DrillEditProposal> (toDrillEditProposal ran in the hook), so the swap
  // is contract-clean; applyProposal = applyDrillProposal (原末端への穴形成 + 新地物生成).
  const live = createLiveDrillBinding({
    getRoot,
    nextVertexId: ids.nextVertexId,
    nextRingId: ids.nextRingId,
  });
  const startProcess = live.startProcess;
  const applyResolutionsWithProgressFor = (
    proposal: EditProposal<DrillEditProposal>,
  ): ApplyResolutionsWithProgress<DomainRoot> => live.applyResolutionsWithProgressFor(proposal);

  return {
    ids,
    resolveFeature,
    resolveStore,
    reusableVertex,
    featureAtPoint,
    startProcess,
    applyResolutionsWithProgressFor,
  };
}

/** いまの地図の描き方（深さ・表示条件・選択中の地物・カメラ）。押すたびに読む。 */
export type DrawnView = Omit<DrawnAreaAtPointInput, 'root' | 'time'>;

// --- The merge bootstrap (id ports + live-lookup + the U13 seam) --------------

export interface MergeBootstrap<S> {
  readonly ids: ShapeToolIdPorts;
  /** 元の頂点を結んだ国が使い回してよいかの判定（確定の時点の履歴と年で作る。B136 / GPT の指摘）。 */
  readonly reusableVertex: () => VertexReuseCheck;
  /** 断られた和を組み直してよいかを決める、主体の隣の地物との境（確定の時点の記録から読む）。 */
  readonly neighbourBorders: (targetIds: readonly FeatureId[]) => NeighbourBorders;
  readonly resolveFeatures: ResolveFeatures;
  /** その年の記録の断面の地物（その年に存在しない集約地物を、結果地物の置き場の候補に添え書き付きで出すのに使う）。 */
  readonly resolveRecordedFeatures: ResolveRecordedFeatures;
  readonly resolveStore: ResolveVertexStore;
  readonly featureAtPoint: FeatureAtPoint;
  /** 対象の、いまの年の面の形（集約地物なら、その下の末端地物それぞれの形。HB3-15(c)）。 */
  readonly resolveShapes: ResolveShapes;
  readonly startProcess: StartMergeProcess<S>;
  /** 重なりで止まった 1 つの提案の［適用］を、区切って進める口。進んでいる間も［キャンセル］と Esc で取りやめられる（B490）。 */
  readonly applyResolutionsWithProgressFor: (
    proposal: EditProposal<MergeProposal>,
  ) => ApplyResolutionsWithProgress<S>;
}

export function createMergeBootstrap(
  getRoot: () => DomainRoot,
  getTime: () => TimePoint,
  mint: SharedIdMint,
  getDrawnView: () => DrawnView,
): MergeBootstrap<DomainRoot> {
  // Ids minted through the SAME shared minter the add / knife bootstraps use (finding
  // 3): one generator + a project-wide reservation set, so a merge-minted id (the new
  // result feature / 上位領域 / re-minted union vertices) can collide with neither an
  // add / knife-minted id nor a loaded id (教訓 5.37).
  const ids: ShapeToolIdPorts = {
    nextFeatureId: () => asFeatureId(mint('f')),
    nextVertexId: () => asVertexId(mint('v')),
    nextRingId: () => asRingId(mint('r')),
  };

  // LIVE live-lookup ports (P0-B): the features / vertices effective at the CURRENT
  // time, read at call time so a load / time move / edit is reflected without a stale
  // capture (教訓 5.6). They share the SAME live-lookup rule (live-lookup.ts) the knife
  // bootstrap and the consistency binding use, so merge target selection / precondition
  // 検証 and U13 spatial detection can never disagree (二重真実源を作らない, 教訓 5.29).
  const resolveFeatures: ResolveFeatures = () => featuresAt(getRoot(), getTime());
  // 記録の断面。上の断面に出ない「記録はあるが下位領域が居なくて、その年に存在しない集約地物」を、置き場の候補に出す
  // のに使う（問 2）。
  const resolveRecordedFeatures: ResolveRecordedFeatures = () => recordedFeaturesAt(getRoot(), getTime());
  const resolveStore: ResolveVertexStore = () => verticesAt(getRoot(), getTime());
  // 結んだ国は主体の角の id を使い回す（後ろの錨に出てくる角も。判定と例外は `createMergeVertexReuseCheck`）。
  const reusableVertex = (): VertexReuseCheck => {
    const root = getRoot();
    return createMergeVertexReuseCheck(root.histories, getTime(), getCalendar(root.settings.calendarId));
  };
  const neighbourBorders = (targetIds: readonly FeatureId[]): NeighbourBorders => createNeighbourBorders(getRoot().histories, targetIds);
  // 対象は、いま描かれている面情報を選ぶ（要件定義書の原則 11。所属変更と同じ `drawnAreaAt`）。深さ 0 なら国、深さを
  // 開けば州や直轄領になる。深さ 0 で同じ国の 2 か所を続けて押すと、同じ地物を 2 回押したことになり、対象から外れる
  // （`useMergeTool` の `toggleTarget`）。点情報と線情報は結合の対象にならないので、その下に描かれている面情報が答えになる。
  // 地図の強調（resolveShapes）は選んだ地物の id から形を作るので、選んだ後に深さや年を変えても同じ地物を指す。
  const featureAtPoint: FeatureAtPoint = (point): FeatureId | null =>
    drawnAreaAt({ root: getRoot(), time: getTime(), ...getDrawnView() }, point);
  const resolveShapes: ResolveShapes = (featureId) => featureShapesAt(getRoot(), getTime(), featureId);

  // U44 — the LIVE U13 binding for merge. The proposal is ALREADY a U13
  // EditProposal<MergeProposal> (toMergeEditProposal ran in the hook), so the swap is
  // contract-clean. The binding's applyProposal = U44's applyMergeProposal.
  const live = createLiveMergeBinding({
    getRoot,
    nextVertexId: ids.nextVertexId,
    nextRingId: ids.nextRingId,
  });
  const startProcess = live.startProcess;
  const applyResolutionsWithProgressFor = (
    proposal: EditProposal<MergeProposal>,
  ): ApplyResolutionsWithProgress<DomainRoot> => live.applyResolutionsWithProgressFor(proposal);

  return {
    ids,
    reusableVertex,
    neighbourBorders,
    resolveFeatures,
    resolveRecordedFeatures,
    resolveStore,
    featureAtPoint,
    resolveShapes,
    startProcess,
    applyResolutionsWithProgressFor,
  };
}

// --- The reparent bootstrap (live-lookup + the U13 seam) ----------------------

export interface ReparentBootstrap<S> {
  readonly resolveFeatures: ResolveFeatures;
  /** その年の記録の断面の地物（その年に存在しない集約地物を、行き先の候補に添え書き付きで出すのに使う）。 */
  readonly resolveRecordedFeatures: ResolveRecordedFeatures;
  /** Live vertices at the anchor time → enables the post-reparent 形状=和 check (基準 5). */
  readonly resolveStore: ResolveVertexStore;
  /** プロジェクトの全部の年の id → 新しく作る上位領域・直轄領の採番で避ける（B209）。 */
  readonly resolveReservedIds: ReparentResolveReservedIds;
  /** 行き先: 押した所に描かれている面情報。 */
  readonly featureAtPoint: FeatureAtPoint;
  /** 移す地物: 押した所に描かれている、いちばん手前の地物（点情報・線情報を含む）。 */
  readonly targetAtPoint: FeatureAtPoint;
  /** 対象・行き先の、いまの年の面の形（集約地物なら、その下の末端地物それぞれの形。HB3-15(c)）。 */
  readonly resolveShapes: ResolveShapes;
  readonly startProcess: StartAffiliationProcess<S>;
  /** 重なりで止まった 1 つの提案の［適用］を、区切って進める口。進んでいる間も［キャンセル］と Esc で取りやめられる（B490）。 */
  readonly applyResolutionsWithProgressFor: (
    proposal: EditProposal<AffiliationSnapshot>,
  ) => ApplyResolutionsWithProgress<S>;
}

export function createReparentBootstrap(
  getRoot: () => DomainRoot,
  getTime: () => TimePoint,
  mint: SharedIdMint,
  getDrawnView: () => DrawnView,
): ReparentBootstrap<DomainRoot> {
  // LIVE live-lookup ports (P0-B): the features effective at the CURRENT time, read at
  // call time so a load / time move / edit is reflected without a stale capture (教訓
  // 5.6). They share the SAME live-lookup rule (live-lookup.ts) the knife / merge
  // bootstraps and the consistency binding use, so reparent target / parent selection
  // and U28 legality 検証 can never disagree with what is drawn (二重真実源を作らない,
  // 教訓 5.29). 所属変更そのものは頂点を作らない。採番は、重なりの解決で削った形の頂点とリングにだけ使う。
  const resolveFeatures: ResolveFeatures = () => featuresAt(getRoot(), getTime());
  // 記録の断面。上の断面に出ない「記録はあるが下位領域が居なくて、その年に存在しない集約地物」を、行き先の候補に出す
  // のに使う（問 2）。
  const resolveRecordedFeatures: ResolveRecordedFeatures = () => recordedFeaturesAt(getRoot(), getTime());
  // The vertices effective at the SAME anchor time (the SAME live-lookup the knife / merge
  // bootstraps use, 単一真実源 教訓 5.29). Threaded into buildAffiliationProposal so the
  // post-reparent 形状=和 check (checkAggregateShapes via validateHierarchy) runs
  // (基準 5 / FR-35) — previously omitted, so the shape check was silently skipped on
  // every reparent (bughunt). Read at call time so a load / time move / edit is reflected
  // without a stale capture (教訓 5.6).
  const resolveStore: ResolveVertexStore = () => verticesAt(getRoot(), getTime());
  // 上の 2 つは確定の年の切り口。新しく作る上位領域・直轄領の id は、別の年にだけ居る地物とも
  // ぶつかってはいけないので、プロジェクトの全部の年の id を別に渡す（B209）。
  const resolveReservedIds: ReparentResolveReservedIds = () => collectRawIds(getRoot());
  // 対象も行き先も、いま描かれている面情報を選ぶ（要件定義書の原則 11）。選択の道具と同じ `drawnAreaAt` の 1 本で、
  // 深さ 0 なら国、深さを開けば州や直轄領になる。同じ国の州 2 つを対象と行き先に分けるのは、深さを開いて押したとき。
  // 深さ 0 で同じ国を 2 回押しても対象は外れず、同じ地物だと知らせる（`useReparentTool` の `pick`）。点情報と線情報は
  // 上位領域になれないので、行き先は、その下に描かれている面情報が答えになる。
  // 地図の強調（resolveShapes）は選んだ地物の id から形を作るので、選んだ後に深さや年を変えても同じ地物を指す。
  const featureAtPoint: FeatureAtPoint = (point): FeatureId | null =>
    drawnAreaAt({ root: getRoot(), time: getTime(), ...getDrawnView() }, point);
  // 移す地物は点情報・線情報でもよい。面情報より手前に描かれているので、選択ツールと同じ当たり判定で先に見る。
  const targetAtPoint: FeatureAtPoint = (point): FeatureId | null => {
    const { wrap, displayControl, filter } = getDrawnView();
    if (wrap !== undefined) {
      const toScreen = (world: WorldCoordinate) => worldToScreen(world, wrap.camera, wrap.viewport);
      const hit = liveHitTestAt(
        {
          root: getRoot(),
          time: getTime(),
          ...(displayControl === undefined ? {} : { displayControl }),
          ...(filter === undefined ? {} : { filter }),
          toScreen,
          wrap,
          point: toScreen(point),
          handlesDrawn: false,
        },
        point,
      );
      if (hit.kind === HIT_KIND.FeatureBody) {
        const kind = featureByIdAt(getRoot(), getTime(), hit.featureId)?.kind;
        if (kind === FEATURE_KIND.Point || kind === FEATURE_KIND.Line) return hit.featureId;
      }
    }
    return featureAtPoint(point);
  };
  const resolveShapes: ResolveShapes = (featureId) => featureShapesAt(getRoot(), getTime(), featureId);

  // U44 — the LIVE U13 binding for reparent. The proposal is ALREADY a U13
  // EditProposal<AffiliationSnapshot> (toAffiliationEditProposal ran in the hook), so the
  // swap is contract-clean. The binding's applyProposal = U44's applyAffiliationProposal.
  const live = createLiveAffiliationBinding({
    getRoot,
    nextVertexId: () => asVertexId(mint('v')),
    nextRingId: () => asRingId(mint('r')),
  });
  const startProcess = live.startProcess;
  const applyResolutionsWithProgressFor = (
    proposal: EditProposal<AffiliationSnapshot>,
  ): ApplyResolutionsWithProgress<DomainRoot> => live.applyResolutionsWithProgressFor(proposal);

  return {
    resolveFeatures,
    resolveRecordedFeatures,
    resolveStore,
    resolveReservedIds,
    featureAtPoint,
    targetAtPoint,
    resolveShapes,
    startProcess,
    applyResolutionsWithProgressFor,
  };
}
