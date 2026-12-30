// 作図ツール（追加・分割・輪郭・穴あけ・結合・所属変更）の準備と、プロジェクトで 1 つの ID の採番。
// ルート状態と年は、呼び出しのたびに関数で読む。

import { resolveGoverningSeries } from './time/governing-series';
import { featureSnapshotNear } from './property/existence-status';
import type { Calendar } from '../domain/time/calendar';
import type { DomainProject } from '../domain/persistence/index';
import {
  featureByIdAt,
  existingFeaturesAt,
  featuresAt,
  recordedFeaturesAt,
  verticesAt,
  leafAtPoint,
  leafTargetShapeAt,
} from './live-lookup';
import { drawnAreaAt, type DrawnAreaAtPointInput } from './map/live-hit-test';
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
import { mergeReuseAt, pieceReuseAt, type VertexReuseCheck } from '../domain/vertex-reuse';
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

/** 採番の関数。どのツールも同じ 1 つを使う。 */
export type SharedIdMint = (prefix: string) => string;

/**
 * 採番の関数を作る。いまのプロジェクトの全部の ID と、このセッションで作った ID を避ける。
 * ツールごとに採番すると同じ ID ができ、頂点が気づかないうちに上書きされる。
 */
export function createSharedIdMint(getRoot: () => DomainProject): SharedIdMint {
  let state: IdGeneratorState = createIdGeneratorState();
  let tick = 0;
  const issued = new Set<string>();
  // ID を集めるにはプロジェクト全体を読むので、ルートが替わるまで結果を使い回す。ルートは書き
  // 換えられず、確定のたびに別のオブジェクトになる。
  let scannedRoot: DomainProject | null = null;
  let scannedIds = new Set<string>();
  return (prefix: string): string => {
    const root = getRoot();
    if (root !== scannedRoot) {
      scannedRoot = root;
      scannedIds = collectRawIds(root);
    }
    // 集めた結果は書き換えず、2 つの集まりを順に見る。
    const existing: IdReservation = {
      has: (id: string): boolean => scannedIds.has(id) || issued.has(id),
    };
    const g = nextRawId(prefix, state, () => (tick += 1), existing);
    state = g.state;
    issued.add(g.value);
    return g.value;
  };
}

export interface AddBootstrap<S> {
  readonly ids: AddIdPorts;
  readonly nextRingId: () => ReturnType<typeof asRingId>;
  readonly startProcess: StartAddProcess<S>;
  readonly startProcessWithProgress: StartAddProcessWithProgress<S>;
  /**
   * 重なりで止まった提案の［適用］を、区切って進める関数。処理中でも［キャンセル］と
   * Esc で取りやめられる。
   */
  readonly applyResolutionsWithProgressFor: (proposal: EditProposal<AddSnapshot>) => ApplyResolutionsWithProgress<S>;
}

export function createAddBootstrap<S>(getRoot: () => S, mint: SharedIdMint): AddBootstrap<S> {
  const ids: AddIdPorts = {
    nextFeatureId: () => asFeatureId(mint('f')),
    nextVertexId: () => asVertexId(mint('v')),
  };
  const nextRingId = (): ReturnType<typeof asRingId> => asRingId(mint('r'));

  // 確定処理のバインディング。根は処理を始めるときに読む。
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

/**
 * 地物が `at` の年に存在しない理由になる結合。結合でできた年より古い年なら、その結合を返す。より
 * 新しい年なら、その地物を元にした結合のうち `at` に最も近いものを返す。
 */
function mergeExplaining(events: readonly OriginEvent[], at: TimePoint, calendar: Calendar): OriginEvent | undefined {
  const merges = events.filter((e) => e.kind === ORIGIN_KIND.Merge);
  return (
    merges.find((e) => e.side === 'result' && compare(at, e.at, calendar) < 0) ??
    merges.filter((e) => e.side === 'source' && compare(e.at, at, calendar) <= 0).at(-1)
  );
}

/**
 * 選んでいる地物が、結合でできた（`result`）か、結合の元になった（`source`）か。`at` は結合した
 * 時点。
 */
export type AbsentMerged = Pick<OriginEvent, 'side' | 'at'> & { readonly name: string };

/**
 * 選択中の地物が `at` の年に存在しなければ、その名前を返す（存在すれば null）。
 * 名前は右サイドバーの見出しと同じ `featureSnapshotNear` で引く。`merged` は、結合でできた地物と
 * 元の地物が同じ名前になりやすいので、区別するために付ける。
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

export interface KnifeBootstrap<S> {
  readonly ids: ShapeToolIdPorts;
  /** 元の頂点を新しい片が使い回してよいかの判定。確定の時点の履歴と年で作る。 */
  readonly reusableVertex: () => VertexReuseCheck;
  readonly resolveFeature: ResolveFeature;
  readonly resolveStore: ResolveVertexStore;
  readonly featureAtPoint: FeatureAtPoint;
  /** 対象の、いまの年の面の形。 */
  readonly resolveLeafShape: ResolveLeafShape;
  /**
   * 隣の面の輪郭を壊して確定時に拒否される分割なら、その理由の文を返す（それ以外は null）。隣の面の
   * 輪郭が壊れると分かったときだけ、仮の番号と名前で確定処理を試して判定する。重なりの解決へ
   * 進めるなら拒否しない。
   */
  readonly cutRefusal: (target: LeafFeature, result: SplitResult, inheritIndex: number) => string | null;
  readonly startProcess: StartSplitProcess<S>;
  /** 重なりで止まった提案の［適用］を、区切って進める関数。 */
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
  const ids: ShapeToolIdPorts = {
    nextFeatureId: () => asFeatureId(mint('f')),
    nextVertexId: () => asVertexId(mint('v')),
    nextRingId: () => asRingId(mint('r')),
  };

  // 地物をいまのルート状態と年から取得する。選んだ後に非表示になった地物も返さないので、見えない
  // 地物は分割されない。
  const resolveFeature: ResolveFeature = (featureId): Feature | undefined =>
    isVisibleTarget(featureId)
      ? featureByIdAt(getRoot(), getTime(), featureId)
      : undefined;
  const resolveStore: ResolveVertexStore = (): VertexStore => verticesAt(getRoot(), getTime());
  // より新しい錨に出てくる頂点は、新しい片に使い回さない。
  const reusableVertex = (): VertexReuseCheck => pieceReuseAt(getRoot(), getTime());
  // クリックした位置の末端地物を対象にする。描かれている集約地物（`drawnAreaAt`）を返すと、
  // 集約地物は分割できないので、深さを上げるまで分割できなくなる。非表示の地物は対象にしない。
  const featureAtPoint: FeatureAtPoint = (point): FeatureId | null => {
    const leafId = leafAtPoint(getRoot(), getTime(), point);
    return leafId !== null && isVisibleTarget(leafId) ? leafId : null;
  };
  // 対象の強調に使う形。クリックでの取得と同じ条件で取得するため、強調される形と分割される形が
  // 一致する。選んだ後に非表示になれば `undefined` を返し、ツールは対象の選択へ戻る。
  const resolveLeafShape: ResolveLeafShape = (featureId) =>
    isVisibleTarget(featureId)
      ? leafTargetShapeAt(getRoot(), getTime(), featureId)
      : undefined;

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

export interface RingEditBootstrap<S> {
  readonly ids: RingIdPorts;
  readonly resolveFeature: ResolveFeature;
  readonly resolveStore: ResolveVertexStore;
  readonly current: RingResolveCurrent<S>;
  readonly featureAtPoint: FeatureAtPoint;
  readonly startProcess: StartRingEditProcess<S>;
  /** 重なりで止まった提案の［適用］を、区切って進める関数。 */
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
  const ids: RingIdPorts = {
    nextRingId: () => asRingId(mint('r')),
    nextVertexId: () => asVertexId(mint('v')),
  };

  // 地物をいまの根と年から引く。選んだ後に非表示になった地物も返さない。
  const resolveFeature: ResolveFeature = (featureId): Feature | undefined =>
    isVisibleTarget(featureId)
      ? featureByIdAt(getRoot(), getTime(), featureId)
      : undefined;
  const resolveStore: ResolveVertexStore = (): VertexStore => verticesAt(getRoot(), getTime());
  // クリックした位置の末端地物を対象にする。非表示の地物は対象にしない。
  const featureAtPoint: FeatureAtPoint = (point): FeatureId | null => {
    const leafId = leafAtPoint(getRoot(), getTime(), point);
    return leafId !== null && isVisibleTarget(leafId) ? leafId : null;
  };

  // 確定処理は、地物の編集と同じバインディングを使う。
  const access = {
    getRoot: () => getRoot(),
    // 新しい穴や飛び地が隣と重なることがあり、その解決で新しい ID が要る。
    nextVertexId: ids.nextVertexId,
    nextRingId: ids.nextRingId,
  };
  // 確定の知らせを「穴・飛び地の追加」か「削除」にする。どちらかは、確定する形の輪の数から決める。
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
    // 最後の外周を消して面ごと消えるときは、地物が入っていない。輪の数では決められないので、
    // 削除とする。
    if (snapshot.deletedFeatureId !== undefined) return liveDelete;
    const after = snapshot.feature;
    if (after === undefined || after.kind !== FEATURE_KIND.Leaf) return liveAdd;
    const before = ringsNow(getRoot(), after.id);
    // 一周する海を消すと、海岸線の輪が世界全体の外周に替わるので、輪の数は減らないことがある。
    if (after.shape.rings.some(isWholeWorldOutline) && !before.some(isWholeWorldOutline)) return liveDelete;
    return after.shape.rings.length >= before.length ? liveAdd : liveDelete;
  };
  // 追加も削除も必ず変更になるので、変更ありとして渡す。バインディングの `ports` は重なりの検出が空なので
  // 渡さない。`startProcess` が提案に結び直す。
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

export interface DrillBootstrap<S> {
  readonly ids: ShapeToolIdPorts;
  readonly resolveFeature: ResolveFeature;
  readonly resolveStore: ResolveVertexStore;
  readonly reusableVertex: () => VertexReuseCheck;
  readonly featureAtPoint: FeatureAtPoint;
  readonly startProcess: StartDrillProcess<S>;
  /** 重なりで止まった提案の［適用］を、区切って進める関数。 */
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
  const ids: ShapeToolIdPorts = {
    nextFeatureId: () => asFeatureId(mint('f')),
    nextVertexId: () => asVertexId(mint('v')),
    nextRingId: () => asRingId(mint('r')),
  };

  // 地物をいまの根と年から引く。選んだ後に非表示になった地物も返さない。
  const resolveFeature: ResolveFeature = (featureId): Feature | undefined =>
    isVisibleTarget(featureId)
      ? featureByIdAt(getRoot(), getTime(), featureId)
      : undefined;
  const resolveStore: ResolveVertexStore = (): VertexStore => verticesAt(getRoot(), getTime());
  // より新しい錨に出てくる頂点は、新しくできた地物に使い回さない。
  const reusableVertex = (): VertexReuseCheck => pieceReuseAt(getRoot(), getTime());
  // クリックした位置の末端地物を対象にする。非表示の地物は対象にしない。
  const featureAtPoint: FeatureAtPoint = (point): FeatureId | null => {
    const leafId = leafAtPoint(getRoot(), getTime(), point);
    return leafId !== null && isVisibleTarget(leafId) ? leafId : null;
  };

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

export interface MergeBootstrap<S> {
  readonly ids: ShapeToolIdPorts;
  /** 元の頂点を、結合でできる地物が使い回してよいかの判定。確定の時点の履歴と年で作る。 */
  readonly reusableVertex: () => VertexReuseCheck;
  /**
   * 対象の隣の地物との境界（確定の時点の記録から取得する）。断られた合体の形を組み直してよいかを
   * 決めるのに使う。
   */
  readonly neighbourBorders: (targetIds: readonly FeatureId[]) => NeighbourBorders;
  readonly resolveFeatures: ResolveFeatures;
  /**
   * その年の記録にある地物。その年に存在しない集約地物も、結果地物の置き場の候補に出すために
   * 使う。
   */
  readonly resolveRecordedFeatures: ResolveRecordedFeatures;
  readonly resolveStore: ResolveVertexStore;
  readonly featureAtPoint: FeatureAtPoint;
  /** 対象の、いまの年の面の形（集約地物なら、下の末端地物それぞれの形）。 */
  readonly resolveShapes: ResolveShapes;
  readonly startProcess: StartMergeProcess<S>;
  /** 重なりで止まった提案の［適用］を、区切って進める関数。 */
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
  const ids: ShapeToolIdPorts = {
    nextFeatureId: () => asFeatureId(mint('f')),
    nextVertexId: () => asVertexId(mint('v')),
    nextRingId: () => asRingId(mint('r')),
  };

  // いまの年に存在する地物。直轄領だけになった国も、集約地物と直轄領として渡す。
  const resolveFeatures: ResolveFeatures = () => existingFeaturesAt(getRoot(), getTime());
  // 記録はあるが、下位領域が無くてその年に存在しない集約地物を、置き場の候補に出すために使う。
  const resolveRecordedFeatures: ResolveRecordedFeatures = () => recordedFeaturesAt(getRoot(), getTime());
  const resolveStore: ResolveVertexStore = () => verticesAt(getRoot(), getTime());
  // 判定と例外は `createMergeVertexReuseCheck`。
  const reusableVertex = (): VertexReuseCheck => mergeReuseAt(getRoot(), getTime());
  const neighbourBorders = (targetIds: readonly FeatureId[]): NeighbourBorders => createNeighbourBorders(getRoot().histories, targetIds);
  // いま描かれている面を対象にする。深さ 0 なら国、深さを開けば州や直轄領になる。
  // 点と線は結合できないので、その下の面を返す。強調は選んだ地物の ID から形を作るので、
  // 後で深さや年を変えても同じ地物を指す。
  const featureAtPoint: FeatureAtPoint = (point): FeatureId | null =>
    drawnAreaAt({ root: getRoot(), time: getTime(), ...getDrawnView() }, point);
  const resolveShapes: ResolveShapes = (featureId) => featureShapesAt(getRoot(), getTime(), featureId);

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

export interface ReparentBootstrap<S> {
  readonly resolveFeatures: ResolveFeatures;
  /** その年の記録にある地物。その年に存在しない集約地物も、行き先の候補に出すために使う。 */
  readonly resolveRecordedFeatures: ResolveRecordedFeatures;
  /** いまの年の頂点。所属変更の後に、上位領域の形が下位領域の和になるかを確かめるのに使う。 */
  readonly resolveStore: ResolveVertexStore;
  /** プロジェクトの全部の年の id → 新しく作る上位領域・直轄領の採番で避ける。 */
  readonly resolveReservedIds: ReparentResolveReservedIds;
  /** 移す地物と行き先: 押した所に描かれている面情報。 */
  readonly featureAtPoint: FeatureAtPoint;
  /** 対象と行き先の、いまの年の面の形（集約地物なら、下の末端地物それぞれの形）。 */
  readonly resolveShapes: ResolveShapes;
  readonly startProcess: StartAffiliationProcess<S>;
  /** 重なりで止まった提案の［適用］を、区切って進める関数。 */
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
  // いまの年に存在する地物。直轄領だけになった国も、集約地物と直轄領として渡す。
  const resolveFeatures: ResolveFeatures = () => existingFeaturesAt(getRoot(), getTime());
  // 記録はあるが、下位領域が無くてその年に存在しない集約地物を、行き先の候補に出すために使う。
  const resolveRecordedFeatures: ResolveRecordedFeatures = () => recordedFeaturesAt(getRoot(), getTime());
  // 渡さないと、上位領域の形が下位領域の和になるかの検査が、無言で飛ばされる。
  const resolveStore: ResolveVertexStore = () => verticesAt(getRoot(), getTime());
  // 新しく作る上位領域と直轄領の ID が、ほかの年にだけ存在する地物とも重ならないよう、全部の年の
  // ID を渡す。
  const resolveReservedIds: ReparentResolveReservedIds = () => collectRawIds(getRoot());
  // 対象も行き先も、いま描かれている面にする。深さ 0 なら国、深さを開けば州や直轄領になる。同じ国を
  // 2 回押しても対象は外れず、同じ地物だと知らせる（`useReparentTool` の `pick`）。点と線は所属を
  // 持たないので、その下の面を返す。
  const featureAtPoint: FeatureAtPoint = (point): FeatureId | null =>
    drawnAreaAt({ root: getRoot(), time: getTime(), ...getDrawnView() }, point);
  const resolveShapes: ResolveShapes = (featureId) => featureShapesAt(getRoot(), getTime(), featureId);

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
    resolveShapes,
    startProcess,
    applyResolutionsWithProgressFor,
  };
}
