// 各ツールの確定を、確定の手続き（重なりの検出・解決・記録のコマンド）に結び付ける。
//
// いまの記録は、確定を始めるときに `getRoot` で読む。ここからストアには書かない。結果を返すだけで、
// 書き込みは呼び手が行う。

import {
  startProcess as orchestratorStart,
  startProcessSteps,
  applyResolutionSteps,
  type ProcessSteps,
  PROCESS_STATUS,
  REJECTION_KIND,
  conflictIdFor,
  type ConsistencyPorts,
  type EditProposal,
  type ProcessResult,
  type Resolution,
  type TimeCheckResult,
} from '../domain/consistency/index';
import { withEntryEnd } from '../domain/anchor-series';
import { finishProcessSteps } from '../domain/finish-steps';
import { asVertexId, type FeatureId, type VertexId } from '../domain/ids';
import { lazyMint, type GeneratedDirectDomainNamePeriod } from '../domain/promotion/materialize-over-time';
import type { VertexRemap } from '../domain/shared-vertex';
import { dissolvedStayAt, keptFrom, type CornerStay, type DissolvedStay } from '../domain/affiliation/dissolved-direct-domain';
import { absorbAddedAnchors } from '../domain/affiliation/absorb-repeated-anchors';
import { keepEndedRecords } from '../domain/affiliation/ended-records';
import { settleReturnedLeafParents } from '../domain/affiliation/leaf-parent-settle';
import { settleVacatedAggregates } from '../domain/affiliation/vacated-aggregates';
import type { AddSnapshot } from '../domain/add/index';
import type { SplitEditProposal } from '../domain/knife/index';
import type { DrillEditProposal } from '../domain/drill/index';
import type { MergeProposal } from '../domain/merge/index';
import type { FeatureSnapshot } from '../domain/editing/index';
import { referencedVertexIds } from '../domain/feature';
import { applyByMovePeriod, applyByMovePeriodSteps, applyEditProposal, editStayOf } from '../domain/editing/apply-proposal';
import { withoutLostCorners } from '../domain/add/crop';
import { applyAddProposal } from '../domain/editing/apply-add-proposal';
import { alignPoleCorners } from '../domain/editing/align-pole-corners';
import { shapeOwnerAt } from '../domain/hierarchy/sole-direct-domain';
import { anchorEditTable } from '../domain/editing/anchor-edit';
import { applyAnchorEdit, type AnchorEditSnapshot } from '../domain/editing/apply-anchor-edit';
import { citedAnywhere, followHoldersByYear, newlyCited, shareResolvedCorners, vertexIdsAtSpots } from '../domain/editing/connect-new-borders';
import { followRenumbered } from '../domain/editing/follow-renumbered';
import { joinPlacedCorners } from '../domain/editing/join-placed-corners';
import { existsDuring, newlyPlacedVertices, shareOnBorders } from '../domain/editing/share-on-borders';
import { applyDrillProposal, applySplitProposal, carveTarget } from '../domain/editing/apply-carve-proposal';
import { applyMergeProposal } from '../domain/editing/apply-merge-proposal';
import {
  applyAffiliationProposal,
  type AffiliationSnapshot,
} from '../domain/editing/apply-affiliation-proposal';
import { fillReleasedLand } from '../domain/promotion/fill-released-land';
import { refuseUnsettledParent, settleParentAfterAdd, settleParentAfterResolution } from '../domain/editing/settle-after-add';
import { compare as compareTime } from '../domain/time/normalized';
import type { TimePoint } from '../domain/time/time-point';
import { validate as validateTimePoint } from '../domain/time/validate';
import { FEATURE_KIND } from '../domain/feature';
import { existingFeaturesAt, featureByIdAt, featureExistsAt } from './live-lookup';
import { UI_COMMAND_LABEL, type UiCommandLabel } from './shell/command-result';
import { createTerminalShapeCache, type TerminalShapeCache } from '../domain/spatial/index';
import {
  EDIT_OPERATION,
  editRejectionMessage,
  FEATURE_ABSENT_AT_TIME,
  gateViolation,
  RING_BREAK,
  resolutionRejectionMessage,
  bornRingLongEdgeViolations,
  ringHierarchyViolationsIntroduced,
  editedShapeViolationsIntroduced,
  longEdgeViolationsIntroduced,
  ringShapeViolationsIntroduced,
  tagRejectionOperation,
  unalignedPoleViolations,
  vertexRevisitViolationsIntroduced,
  type EditOperation,
  type LongEdgeHints,
} from './ring-hierarchy-gate';
import { type DomainRoot, type DomainRootAccess, calendar } from './consistency-context';
import { labelledMakeCommand } from './consistency-command';
import { type SpatialDetectorFor, introducedOverlapsDetector } from './consistency-overlap-detector';
import { applyResolutionAt, type StopOf } from './consistency-resolution';
import { FollowedRingChecks } from './followed-ring-checks';
import { vertexDivergencesIntroduced } from './vertex-divergence-gate';
import { rejectionOfThrow } from './rejection-of-throw';
import { sameShapes } from './same-records';
import { worldCirclingViolationSteps } from './world-circling-gate';
import { runProcessSteps, type ProgressRequest } from './shell/process-progress';

/** ツールごとの、確定の口。 */
export interface LiveConsistencyBinding<Snapshot> {
  readonly ports: ConsistencyPorts<DomainRoot, Snapshot>;
  readonly startProcess: (proposal: EditProposal<Snapshot>) => ProcessResult<DomainRoot>;
  readonly startProcessWithProgress: (proposal: EditProposal<Snapshot>, request: ProgressRequest<DomainRoot>) => void;
  /**
   * 重なりで止まった案の［適用］を作る。`startProcess` と同じポートを使うので、重なりの調べ方は
   * 変わらない。結果は `request.onFinished` に渡る。
   */
  readonly applyResolutionsWithProgressFor: (
    proposal: EditProposal<Snapshot>,
  ) => (resolutions: readonly Resolution[], request: ProgressRequest<DomainRoot>) => void;
}

export type CreateLiveAddBinding = (
  access: DomainRootAccess,
) => LiveConsistencyBinding<AddSnapshot>;

export type CreateLiveKnifeBinding = (
  access: DomainRootAccess,
) => LiveConsistencyBinding<SplitEditProposal>;

export type CreateLiveDrillBinding = (
  access: DomainRootAccess,
) => LiveConsistencyBinding<DrillEditProposal>;

export type CreateLiveEditBinding = (
  access: DomainRootAccess,
  /**
   * ステータスバーに表示する操作名の内部値（{@link UI_COMMAND_LABEL}）。省略すると、名前などの編集（`Edit`）として
   * 表示する。右サイドバーの保存は、上書きか新設かで意味が変わるため、呼び出し側が指定する。
   */
  label?: string,
) => LiveConsistencyBinding<FeatureSnapshot>;

/**
 * 形を変える編集の確定処理（{@link createLiveShapeEditBinding}）。操作名は省略できない。
 * 省略すると、頂点の移動や削除まで、名前などの編集として表示されてしまう。
 */
export type CreateLiveShapeEditBinding = (
  access: DomainRootAccess,
  label: UiCommandLabel,
  /**
   * 輪郭を作り替える確定か（穴・飛び地の追加と削除、一周の輪郭の変換と反転）。真なら、拒否
   * メッセージで、どの年のどの地物の形かを示す。吸着した頂点は、より新しい年に吸着先と同じ
   * 位置になるので、見ている年には正しい輪が、より新しい年で壊れることがある。
   */
  createRefusal?: boolean,
  /**
   * 置いた頂点を、隣の境界にも追加するか（既定は真）。輪郭の変換と土地の側の入れ替えでは、アプリ
   * 側で頂点を追加するため偽にする。
   */
  sharesOnBorders?: boolean,
) => LiveConsistencyBinding<FeatureSnapshot>;

export type CreateLiveMergeBinding = (
  access: DomainRootAccess,
) => LiveConsistencyBinding<MergeProposal>;

export type CreateLiveAffiliationBinding = (
  access: DomainRootAccess,
) => LiveConsistencyBinding<AffiliationSnapshot>;

/**
 * 確定処理を実行し、予期しない例外を内部エラーによる拒否に変換する。例外がそのまま外へ出ると、拒否
 * メッセージが表示されず、描画途中の形も片付かない。元のエラーは `detail` に残す。
 */
export function runGuarded<S, Snapshot>(
  root: S,
  proposal: EditProposal<Snapshot>,
  ports: ConsistencyPorts<S, Snapshot>,
): ProcessResult<S> {
  const refusal = processGate?.() ?? null;
  if (refusal !== null) {
    return { status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.ConstraintViolation, message: refusal };
  }
  try {
    return orchestratorStart(root, proposal, ports);
  } catch (error) {
    return rejectionOfThrow(error);
  }
}

/**
 * すべての確定が、始まる前に通る検査。断るなら、理由の文を返す。読み込み中の編集を断るのに使う。
 *
 * 手続きが断った形で返すので、ツールは描いている形を残したまま文を出す。確定した後で断ると、
 * ツールは成功したとみなして、描いた形を捨てる。渡し漏れが無いよう、ここに 1 つだけ置く。
 * 戻り値は、解除する関数。
 */
let processGate: (() => string | null) | null = null;
export function setConsistencyProcessGate(gate: () => string | null): () => void {
  processGate = gate;
  return () => {
    if (processGate === gate) processGate = null;
  };
}

/** 案の時点が、暦の上で正しいか。 */
export function checkTimeOver<Snapshot>(
  _current: DomainRoot,
  proposal: EditProposal<Snapshot>,
): TimeCheckResult {
  const v = validateTimePoint(proposal.anchorTime, calendar);
  return v.ok ? { ok: true } : { ok: false, reason: v.error };
}

/**
 * {@link checkTimeOver} に加えて、編集する地物がその時点に存在するかも調べる。調べないと、
 * 後の処理が地物を見つけられず、内部エラーになる。
 */
function checkTimeOverExisting<Snapshot>(
  current: DomainRoot,
  proposal: EditProposal<Snapshot>,
): TimeCheckResult {
  const base = checkTimeOver(current, proposal);
  if (!base.ok) return base;
  if (featureExistsAt(current, proposal.anchorTime, proposal.featureId)) return { ok: true };
  return {
    ok: false,
    reason: { code: FEATURE_ABSENT_AT_TIME, featureId: String(proposal.featureId), at: proposal.anchorTime },
  };
}

/** 追加と分割では、案を組み立てるときに形を調べてあるので、ここでは何も調べない。 */
function checkConstraints(resultState: DomainRoot): readonly unknown[] {
  void resultState;
  return [];
}

/** 削り直しで共有を見送った頂点は、同じ確定の中でだけ、面ごとに覚えておく。 */
type WithheldByFace = ReadonlyMap<FeatureId, ReadonlySet<VertexId>>;
type ProposalPorts<Snapshot> = ConsistencyPorts<DomainRoot, Snapshot> & {
  readonly connectBorders?: (before: DomainRoot, after: DomainRoot, withheld: WithheldByFace) => Generator<void, DomainRoot, void>;
  readonly checkConstraints: (state: DomainRoot, joinedRingAt?: LongEdgeHints['joinedRingAt']) => readonly unknown[];
};

/**
 * ポートを 1 つの案に結び付ける。案の時点は手続きから渡されないので、ここで持たせる。
 * 確定も重なりの解決も、同じポートを使う。
 *
 * 確定の直前の後始末も、ここで足す。
 *
 * - どの年にも存在しなくなった上位領域を、記録ごと消す。比べる相手は、確定の前の記録。
 * - 極に触れる頂点を、案を当てた直後と、重なりの解決で 1 つ削るたびにそろえる
 *   （`alignPoleCorners`）。検査も重なりの検出も、そろえた後の形を見る。そろえても読めない輪が
 *   残るか、編集の前と同じ形になるなら、断る。
 * - 重なりの解決で削った面が、残した面の頂点のより新しい年の移動に追従して壊れるなら、
 *   断る（{@link FollowedRingChecks}）。
 */
export function bindPortsToProposal<Snapshot>(
  access: DomainRootAccess,
  base: ProposalPorts<Snapshot>,
  proposal: EditProposal<Snapshot>,
  spatialCache: TerminalShapeCache | undefined,
  detector: SpatialDetectorFor,
  stopOf?: StopOf,
  /** この年から後の記録を、後始末の後にも、確定の前のとおりに戻す（{@link keptFrom}）。 */
  keepsFrom?: TimePoint | null,
): ConsistencyPorts<DomainRoot, Snapshot> {
  const detectSpatial = detector(access, proposal, spatialCache);
  const followedRings = new FollowedRingChecks(calendar);
  const withheld = new Map<FeatureId, Set<VertexId>>();
  const trim = applyResolutionAt(access, proposal.anchorTime, stopOf, followedRings, withheld);
  const aligned = (state: DomainRoot): DomainRoot => alignPoleCorners(access.getRoot(), state, calendar);
  /** 終わったままの年は `reference` で見る。案で初めて一緒に終わる地物は、案を当てる前の記録では分からない。 */
  const withoutEnded = (before: DomainRoot, state: DomainRoot, reference = before): DomainRoot => {
    const histories = settleReturnedLeafParents(
      before.histories, keepEndedRecords(reference.histories, state.histories, calendar), calendar,
    );
    return histories === state.histories ? state : { ...state, histories };
  };
  // 削りを止める年に足した歴史の錨も、その年に終わったままの地物なら取り除く。
  const trimmed = (state: DomainRoot | undefined): DomainRoot | undefined =>
    (state === undefined ? undefined : aligned(withoutEnded(access.getRoot(), state, trial)));
  let cornersAligned = false;
  let trial: DomainRoot | undefined;
  return {
    ...base,
    applyProposal: (current, p) => {
      withheld.clear();
      const applied = withoutEnded(current, base.applyProposal(current, p));
      const state = aligned(applied);
      cornersAligned = state !== applied;
      trial = state;
      return state;
    },
    checkConstraints: (state) => {
      const violations = base.checkConstraints(state, trim.joinedRingAt);
      return violations.length > 0 ? violations : unalignedPoleViolations(access.getRoot(), state);
    },
    checkBeforeCommit: function* (finalState, trialState) {
      const root = access.getRoot();
      const check = base.checkBeforeCommit?.(finalState, trialState) ?? [];
      const violations = 'next' in check ? yield* check : check;
      if (violations.length > 0) return violations;
      const followed = followedRings.violations(finalState);
      if (followed.length > 0) return followed;
      const unaligned = unalignedPoleViolations(root, finalState);
      if (unaligned.length > 0 || !cornersAligned || !sameShapes(root, finalState)) return unaligned;
      const edited = featureByIdAt(root, proposal.anchorTime, proposal.featureId);
      return edited === undefined
        ? []
        : [gateViolation(edited, proposal.anchorTime, [], RING_BREAK.PoleUnchanged, root.histories, calendar)];
    },
    detectSpatial,
    ...(detectSpatial.steps === undefined ? {} : { detectSpatialSteps: detectSpatial.steps }),
    applyResolution: (...args) => trimmed(trim(...args)),
    applyResolutionSteps: function* (...args) {
      return trimmed(yield* trim.steps(...args));
    },
    settleBeforeCommit: function* (baseline, finalState) {
      const settled = base.settleBeforeCommit === undefined ? finalState : yield* base.settleBeforeCommit(baseline, finalState);
      const filled = trial === undefined || trial === finalState ? settled : yield* fillReleased(baseline, trial, settled);
      const joined = base.connectBorders === undefined ? filled : yield* base.connectBorders(baseline, filled, withheld);
      const connected = trial === undefined || trial === finalState
        ? joined
        : yield* connectAfterResolution(baseline, trial, joined, proposal.anchorTime, withheld);
      // 隣とつなぐ操作では、試し当てで隣の頂点に替えたときに分けた歴史の錨も見る。
      const since = base.connectBorders === undefined ? finalState : baseline;
      const entries = absorbAddedAnchors(since.histories, connected.histories, proposal.anchorTime, calendar);
      const tidied = entries === connected.histories ? connected : { ...connected, histories: entries };
      const kept = keepsFrom === undefined || keepsFrom === null || tidied === trial
        ? tidied
        : keptFrom(baseline, tidied, keepsFrom, calendar);
      const histories = settleVacatedAggregates(
        baseline.histories, keepEndedRecords(baseline.histories, kept.histories, calendar), calendar,
      );
      return histories === kept.histories ? kept : { ...kept, histories };
    },
  };
}

/**
 * 重なりの解決で空いた国の土地を、直轄領に入れる（{@link fillReleasedLand}）。境をつなぐ前に
 * 行う。
 */
function* fillReleased(before: DomainRoot, trial: DomainRoot, after: DomainRoot): Generator<void, DomainRoot, void> {
  const histories = yield* fillReleasedLand({ before: before.histories, trial: trial.histories, after: after.histories }, after, calendar);
  return histories === after.histories ? after : { ...after, histories };
}

/**
 * 重なりの解決でできた新しい境界を、両側の面情報が同じ頂点で共有するようにする。面に付いた頂点は、
 * 隣の境界にも追加する。削った面の新しい境界には、隣が前から持つ頂点を、隣が存在する年だけ
 * 追加する。
 */
function* connectAfterResolution(
  before: DomainRoot, trial: DomainRoot, after: DomainRoot, at: TimePoint, withheld: WithheldByFace,
): Generator<void, DomainRoot, void> {
  const mint = lazyMint(after);
  const exists = existsDuring(after.histories, calendar);
  let histories = yield* shareResolvedCorners(
    after.histories, newlyCited(trial.histories, after.histories), at, calendar, () => asVertexId(mint('v')), exists, after.snapMarks,
  );
  const tried = new Map(trial.histories.map((h) => [h.featureId, h] as const));
  const shared = histories;
  for (const { featureId } of after.histories.filter((h) => tried.get(h.featureId) !== h)) {
    histories = yield* followHoldersByYear(before.histories, histories, featureId, at, calendar, exists, { marks: after.snapMarks, withheld: withheld.get(featureId) });
  }
  histories = followRenumbered(before.histories, histories, new Set(newlyCited(shared, histories).keys()), at, calendar, exists, after.snapMarks);
  return histories === after.histories ? after : { ...after, histories };
}

/**
 * 描いた面情報の境を、接している隣と同じ頂点で持つようにする。描いた頂点は、描いた年から隣にも
 * 入れる。隣が前から持つ頂点は、隣が持つ年だけ、描いた面に入れる。
 *
 * 重なっていたので解決の前にはつながなかった頂点（{@link settleJoined}）も、隣の頂点がそこに
 * 残っていればつなぐ。
 */
function* connectDrawnFace(
  before: DomainRoot, resolved: DomainRoot, { featureId, anchorTime, snapshot }: EditProposal<AddSnapshot>, withheld: WithheldByFace,
): Generator<void, DomainRoot, void> {
  if (snapshot.feature.kind !== 'leaf') return resolved;
  const cited = new Set(referencedVertexIds(snapshot.feature));
  const after = joinPlacedCorners(before, resolved, cited, anchorTime, calendar);
  const drawn = vertexIdsAtSpots(after.histories, featureId, snapshot.vertices.filter((v) => cited.has(v.id)));
  const placed = newlyPlacedVertices(before.histories, after.histories, drawn, anchorTime, calendar, featureId);
  const shared = yield* shareVerticesOnBorders(after, placed, anchorTime);
  const known = citedAnywhere(before.histories);
  const borrowed = new Set(shared.histories.filter((h) => h.featureId === featureId)
    .flatMap((h) => [...citedAnywhere([h])].filter((id) => known.has(id) && !drawn.has(id))));
  const exists = existsDuring(after.histories, calendar);
  const followed = yield* followHoldersByYear(before.histories, shared.histories, featureId, anchorTime, calendar, exists, {
    droppable: borrowed, marks: after.snapMarks, withheld: withheld.get(featureId),
  });
  const entered = new Set([...drawn, ...borrowed, ...newlyCited(shared.histories, followed).keys()]);
  const histories = followRenumbered(before.histories, followed, entered, anchorTime, calendar, exists, after.snapMarks);
  return histories === shared.histories ? shared : { ...shared, histories };
}

/**
 * 確定処理を、区切りごとに画面へ処理を返しながら進める（{@link runProcessSteps}）。途中で記録が入れ
 * 替わるか、読み込みが始まった場合は、結果を渡さずに中断する。予期しない例外は、{@link runGuarded}
 * と同じく内部エラーによる拒否として扱う。
 */
export function runStepped(
  access: DomainRootAccess,
  steps: (root: DomainRoot) => ProcessSteps<ProcessResult<DomainRoot>>,
  request: ProgressRequest<DomainRoot>,
  format: (result: ProcessResult<DomainRoot>) => ProcessResult<DomainRoot>,
): void {
  const refusal = processGate?.() ?? null;
  if (refusal !== null) {
    request.onFinished({ status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.ConstraintViolation, message: refusal });
    return;
  }
  const root = access.getRoot();
  const isCurrent = (): boolean =>
    request.isCurrent() && access.getRoot() === root && (processGate?.() ?? null) === null;
  let sequence: ProcessSteps<ProcessResult<DomainRoot>>;
  try {
    sequence = steps(root);
  } catch (error) {
    request.onFinished(isCurrent() ? format(rejectionOfThrow(error)) : undefined);
    return;
  }
  runProcessSteps(sequence, {
    isCurrent,
    onProgress: request.onProgress,
    onFinished: (result) => request.onFinished(result === undefined ? undefined : format(result)),
    onError: (error) => request.onFinished(format(rejectionOfThrow(error))),
  });
}

/**
 * 重なりの解決の［適用］。区切りごとに画面へ譲りながら進む。`format` は、断りの文の仕上げ。
 *
 * 選んだ解決の方針は、重なりごとに覚え、次の［適用］でも全部を渡す。手続きは毎回、
 * 確定の前の記録から始まる。覚えておかないと、1 つ目を解いて 2 つ目の重なりが出たとき、
 * 2 つ目だけを渡して 1 つ目がまた出る。同じ重なりを選び直したら、新しいほうを使う。
 * 途中で止まった回の方針は覚えない。
 *
 * 作った時点の記録を覚えておき、［適用］のときに違っていれば、結果を渡さない。別の記録に同じ案を
 * 当てると、無い頂点を引く記録ができても、手続きは気付かない。
 */
export function createAccumulatingApplyWithProgress<Snapshot>(
  access: DomainRootAccess,
  ports: ProposalPorts<Snapshot>,
  proposal: EditProposal<Snapshot>,
  spatialCache: TerminalShapeCache | undefined,
  detector: SpatialDetectorFor,
  stopOf: StopOf | undefined,
  format: (result: ProcessResult<DomainRoot>) => ProcessResult<DomainRoot>,
  keepsFrom?: TimePoint | null,
): (resolutions: readonly Resolution[], request: ProgressRequest<DomainRoot>) => void {
  const accumulated = new Map<string, Resolution>();
  const examined = access.getRoot();
  return (resolutions, request) => {
    if (access.getRoot() !== examined) {
      request.onFinished(undefined);
      return;
    }
    const proposed = new Map(accumulated);
    for (const r of resolutions) proposed.set(r.conflictId, r);
    runStepped(access, (root) => applyResolutionSteps(
      root, proposal, [...proposed.values()],
      bindPortsToProposal(access, ports, proposal, spatialCache, detector, stopOf, keepsFrom),
    ), {
      ...request,
      onFinished: (result) => {
        if (result !== undefined) {
          accumulated.clear();
          for (const r of proposed.values()) accumulated.set(r.conflictId, r);
        }
        request.onFinished(result);
      },
    // 重なりの解決の画面で断られたときも、どの面のどの年の形かを言う。
    }, (result) => format(result.status === PROCESS_STATUS.Rejected
      ? { ...result, message: editRejectionMessage(result) }
      : result));
  };
}

/** {@link assembleLiveBinding} に渡す、ツールごとの違い。 */
interface LiveBindingOptions<Snapshot> {
  /**
   * 案ごとのポート。分割と穴あけでは、できた面だけを調べる検査を、案から作る。省略すると、
   * 共通のポートを使う。
   */
  readonly portsFor?: (proposal: EditProposal<Snapshot>, stay: CornerStay | undefined) => ProposalPorts<Snapshot>;
  /**
   * 確定を拒否したときのメッセージを「この形を確定しませんでした…」にするか
   * （{@link withRefusalMessage}）。重なりの解決の画面では、どのツールも
   * {@link resolutionRejectionMessage} のメッセージを使う。
   */
  readonly createRefusal?: boolean;
  /** 確定の断りを「所属を変更しませんでした…」にする（所属変更）。 */
  readonly affiliationRefusal?: boolean;
  /**
   * 編集した地物が、より新しい年に元の形へ戻る確定か（編集・形を変える編集・分割・穴あけと、
   * 上位領域が終わった年の直轄領を直す確定）。
   *
   * 真なら、重なりの解決で隣を削るのも、戻る年で止める。止めないと、削った隣だけがそのまま残り、
   * 間の土地が空く。追加と結合は、できた面が先の年へ続くので渡さない。所属変更は形を変えないので
   * 渡さない。
   */
  readonly stopsWhereEditedStays?: (root: DomainRoot, proposal: EditProposal<Snapshot>) => CornerStay | undefined;
}

/** 編集が `stopsAt` の年で止まるなら、隣を削るのも同じ年で止める。止まらなければ undefined。 */
function stopWhereEditedStays(stopsAt: TimePoint | null): StopOf | undefined {
  if (stopsAt === null) return undefined;
  return (_historyId, time) => (compareTime(time, stopsAt, calendar) < 0 ? stopsAt : null);
}

/**
 * ツールごとの確定の口を組み立てる。確定も重なりの解決も、案に結び付けた同じポートを使う。
 *
 * 形の覚えは、口ごとに作る。確定の前の形と、案を当てた形とで分ける。1 つを使い回すと、
 * 毎回入れ替わって効かない（{@link introducedOverlapsDetector}）。
 */
function assembleLiveBinding<Snapshot>(
  access: DomainRootAccess,
  ports: ConsistencyPorts<DomainRoot, Snapshot>,
  options: LiveBindingOptions<Snapshot> = {},
): LiveConsistencyBinding<Snapshot> {
  const basePortsFor = options.portsFor ?? (() => ports);
  // 共有頂点の座標が食い違う記録を新しく作る確定は拒否する。より新しい年に吸着した後、古い年で
  // 吸着すると、同じ頂点を別の座標で持つ記録ができることがある。調べるのは、重なりの解決後の形。
  // 形の検査で先に拒否された場合は、その理由を表示する。
  const portsFor = (proposal: EditProposal<Snapshot>, stay: CornerStay | undefined): ProposalPorts<Snapshot> => {
    const bound = basePortsFor(proposal, stay);
    return {
      ...bound,
      checkBeforeCommit: function* (finalState, trialState) {
        const check = bound.checkBeforeCommit?.(finalState, trialState) ?? [];
        const shape = 'next' in check ? yield* check : check;
        if (shape.length > 0) return shape;
        const circling = yield* worldCirclingViolationSteps(access.getRoot(), finalState);
        if (circling.length > 0) return circling;
        return vertexDivergencesIntroduced(access.getRoot(), finalState, proposal.anchorTime, proposal.featureId);
      },
    };
  };
  const spatialCache = createTerminalShapeCache();
  const detector = introducedOverlapsDetector(createTerminalShapeCache());
  // 拒否メッセージは、どの確定処理でも `message` に入れて返す。画面の多くは `message` をそのまま
  // 表示するので、入れないと、どの地物のどの年のことか伝わらない。
  const refusal =
    options.createRefusal === true ? EDIT_OPERATION.Create
    : options.affiliationRefusal === true ? EDIT_OPERATION.Affiliation
    : undefined;
  const finish = (result: ProcessResult<DomainRoot>): ProcessResult<DomainRoot> => withRefusalMessage(result, refusal);
  // 年によって違う削りは、重なりごとの期間で止める。全体の期限で止めると、先へ続く地物の削りまで
  // 戻ってしまう。
  const staysOf = (proposal: EditProposal<Snapshot>): CornerStay | undefined =>
    options.stopsWhereEditedStays?.(access.getRoot(), proposal);
  const boundTo = (proposal: EditProposal<Snapshot>): ConsistencyPorts<DomainRoot, Snapshot> => {
    const stay = staysOf(proposal);
    const stopsAt = stay?.stopsAt ?? null;
    return bindPortsToProposal(access, portsFor(proposal, stay), proposal, spatialCache, detector, stopWhereEditedStays(stopsAt), stopsAt);
  };
  return {
    ports,
    startProcessWithProgress: (proposal, request) =>
      runStepped(access, (root) => startProcessSteps(root, proposal, boundTo(proposal)), request, finish),
    applyResolutionsWithProgressFor: (proposal) => {
      const stay = staysOf(proposal);
      const stopsAt = stay?.stopsAt ?? null;
      return createAccumulatingApplyWithProgress(
        access, portsFor(proposal, stay), proposal, spatialCache, detector, stopWhereEditedStays(stopsAt), forResolutionScreen, stopsAt,
      );
    },
    startProcess: (proposal) => finish(runGuarded(access.getRoot(), proposal, boundTo(proposal))),
  };
}

/** 追加の確定の口。 */
export const createLiveAddBinding: CreateLiveAddBinding = (access) => {
  /** 国の土地で切り取った頂点を隣へ入れた直後の記録。案ごとに持つ（{@link withoutLostCorners}）。 */
  const cropShared = new WeakMap<EditProposal<AddSnapshot>, DomainRoot['histories']>();
  const ports: ConsistencyPorts<DomainRoot, AddSnapshot> = {
    // 面の中に下位領域を描いたら、ここで上位領域を整える。重なりの検出も、確定も、取り消しも、
    // 整えた後の記録を見る。
    //
    // 新しい地物の歴史の錨は、吸着先がより新しい年に動く所で分かれる。直轄領は、分かれた歴史の
    // 錨ごとに作る。
    applyProposal: (current, proposal) => {
      const { featureId, anchorTime, snapshot } = proposal;
      const drawn = new Set(referencedVertexIds(snapshot.feature));
      let added = applyAddProposal(current, proposal, calendar);
      // 国の土地で切り取った面の頂点は、国の境との交点を丸めた位置にある。直轄領を作る前に、
      // その境を持つすべての面へ入れる。入れないと、丸めのずれが隣国との重なりになる。
      if (snapshot.cropped === true) {
        const placed = newlyPlacedVertices(current.histories, added.histories, drawn, anchorTime, calendar, featureId);
        added = finishProcessSteps(shareVerticesOnBorders(added, placed, anchorTime));
        cropShared.set(proposal, added.histories);
      }
      const settled = settleJoined(
        access,
        current,
        added,
        proposal,
        drawn,
        // 直轄領を、記録する形（極に触れる角をそろえた形）から作る。
        (joined) => settleParentAfterAdd(alignPoleCorners(current, joined, calendar), featureId, anchorTime, calendar),
      );
      // 利用者が描いたのは最初の歴史の錨だけ。付いて動く頂点のために分かれた分が、上位領域と一緒に
      // 終わったままの年に始まるなら除く。残すと、描いた地物がその年から再び存在する。
      const asDrawn = added.histories.flatMap((h) =>
        (h.featureId === featureId ? [{ featureId, series: { entries: [withEntryEnd(h.series.entries[0]!, null)] } }] : []));
      const histories = keepEndedRecords([...current.histories, ...asDrawn], settled.histories, calendar);
      return histories === settled.histories ? settled : { ...settled, histories };
    },
    checkTime: checkTimeOver,
    // 吸着した頂点は、より新しい年に吸着先と一緒に動く。吸着先が遠いと、描いた年には正しい輪の辺が
    // 経度の差 180 度以上になり、世界を一周する輪と読まれる。重なりの検出も実際には無い重なりを
    // 見つけてしまうので、その前に断る。
    checkConstraints: (resultState, joinedRingAt?: LongEdgeHints['joinedRingAt']) =>
      longEdgeViolationsIntroduced(access.getRoot(), resultState, { joinedRingAt }),
    detectSpatial: (resultState) => {
      void resultState;
      return [];
    },
    // 吸着した頂点が、より新しい年に吸着先と一緒に動くと、輪が自分と交わったり、長さ
    // 0 の辺ができたりする。新しくできたものだけを断る。
    //
    // - 線も、吸着した 2 つの頂点が同じ点になれば断る。
    // - 国の土地で切り取った面は飛び地を持てるので、飛び地どうしが重なる形も断る。
    // - 重なりの解決で削られて重ならなくなる形は通す。
    checkBeforeCommit: (finalState) => {
      const shape = editedShapeViolationsIntroduced(access.getRoot(), finalState);
      return shape.length > 0 ? shape : ringHierarchyViolationsIntroduced(access.getRoot(), finalState);
    },
    applyResolution: () => undefined,
    makeCommand: labelledMakeCommand(UI_COMMAND_LABEL.Add),
  };
  // 足した面の重なりを、その面が効く後の年まで見る。形を変える編集と同じ検出。
  return assembleLiveBinding(access, ports, {
    createRefusal: true,
    portsFor: (proposal) => ({
      ...ports,
      // 仮適用で上位領域を整合させられなくても、整合しない年から新しい面が重なりの解決でなくなれば、残った年では
      // 整合する。整合していない形が残る場合だけ、解決後の記録でもう一度整合させる。それでも整合していない
      // 年をこの確定が新しく作る場合は拒否する。
      // eslint-disable-next-line require-yield -- 親の付け替えは短いので区切らない。
      settleBeforeCommit: function* (current, finalState) {
        const settled = settleParentAfterResolution(finalState, proposal.featureId, proposal.anchorTime, calendar);
        refuseUnsettledParent(current, settled, proposal.featureId, proposal.anchorTime, calendar, proposal.snapshot.vertices);
        const histories = withoutLostCorners(
          current.histories, cropShared.get(proposal) ?? [], settled.histories, proposal.featureId, proposal.anchorTime, calendar,
        );
        return histories === settled.histories ? settled : { ...settled, histories };
      },
      connectBorders: (before, after, withheld) => connectDrawnFace(before, after, proposal, withheld),
    }),
  });
};

/**
 * 重なりの解決画面へ返す結果。拒否時のメッセージを、残す地物を選び直すか、キャンセルして形を
 * 直すよう案内する内容にする（{@link resolutionRejectionMessage}）。
 */
function forResolutionScreen(result: ProcessResult<DomainRoot>): ProcessResult<DomainRoot> {
  return result.status === PROCESS_STATUS.Rejected ? { ...result, message: resolutionRejectionMessage(result) } : result;
}

/**
 * 拒否時の `message` を、理由・地物・年を示す文面にする（{@link editRejectionMessage}）。
 * `operation` を渡すと、その操作に応じた表現になる。渡さなければ、頂点・地物の移動の表現になる。
 */
function withRefusalMessage(result: ProcessResult<DomainRoot>, operation?: EditOperation): ProcessResult<DomainRoot> {
  if (result.status !== PROCESS_STATUS.Rejected) return result;
  const tagged = operation === undefined ? result : tagRejectionOperation(result, operation);
  return { ...tagged, message: editRejectionMessage(tagged) };
}

/**
 * 編集の確定のポート。編集する地物は、その時点に存在しなければならない
 * （{@link checkTimeOverExisting}）。
 */
function editPorts(
  access: DomainRootAccess,
  label: string | undefined,
  longEdgeHints?: LongEdgeHints,
  /** 穴・飛び地を足した地物。足した輪が、既存の頂点に吸着しているときに渡す。 */
  ringAddedTo?: FeatureId,
): ConsistencyPorts<DomainRoot, FeatureSnapshot> {
  return {
    applyProposal: (current, proposal) => applyEditProposal(current, proposal, calendar),
    checkTime: checkTimeOverExisting,
    // 穴・飛び地の形を新しく壊した編集は、断る。
    checkConstraints: (resultState, joinedRingAt?: LongEdgeHints['joinedRingAt']) => {
      // 経度の差が 180 度以上の辺を新しく作る確定は、ほかの検査より先に断る。その辺は反対回りと
      // 読まれるので、後の検査が、実際には無い交差や重なりを見つけてしまう。操作していない隣の
      // 地物と、より新しい年の歴史の錨も調べる。
      const long = longEdgeViolationsIntroduced(access.getRoot(), resultState, { ...longEdgeHints, joinedRingAt });
      if (long.length > 0) return long;
      // 追加した輪が既存の頂点に吸着していると、より新しい年に吸着先が遠くにあるとき、輪の辺が 180
      // 度以上になる。上の検査は編集前に無かった輪を調べないため、ここで調べる。
      if (ringAddedTo !== undefined) {
        const born = bornRingLongEdgeViolations(access.getRoot(), resultState, ringAddedTo);
        if (born.length > 0) return born;
      }
      const broken = ringHierarchyViolationsIntroduced(access.getRoot(), resultState);
      if (broken.length === 0) return [];
      // 同じ面の輪が自己交差しているなら、そちらを先に報告する。穴がはみ出すのはその結果で、
      // 直すのは輪のほうである。
      const faces = new Set(broken.map((v) => v.featureId));
      return [
        ...ringShapeViolationsIntroduced(access.getRoot(), resultState).filter((v) => faces.has(v.featureId)),
        ...broken,
      ];
    },
    // 輪の自己交差と、長さ 0 の辺。新しくできたものだけを断る。
    //
    // 調べるのは、確定する形だけ。共有頂点に引かれた隣の輪郭が交わっても、重なりの解決で直ることが
    // 多い。解決の画面の前に断ると、利用者は解決を選べない。
    checkBeforeCommit: (finalState) => editedShapeViolationsIntroduced(access.getRoot(), finalState),
    detectSpatial: () => [],
    applyResolution: () => undefined,
    // 操作名は、呼び手が渡す。右サイドバーの保存は、上書きか新設かで、何が起きたかが違う。
    makeCommand: labelledMakeCommand(label ?? UI_COMMAND_LABEL.Edit),
  };
}

/**
 * 長い辺の検査に渡す手がかり。頂点の id の付け替え（新しい id → 前の id）、利用者が動かした
 * 経度の量、吸着して吸着先の id になった頂点。
 *
 * 吸着した頂点は、付け替えに入れず、離した座標と一緒に渡す。吸着先がその座標にある歴史の
 * 錨でだけ、前の位置から動いたものとして測る。吸着先がほかの位置にあるより新しい年では、
 * 動かした量と関係のない所へ移る。そこでは隣の頂点から短いほうでつなぎ、世界を一周する形だけを
 * 断る（`geo/long-edge.ts` の `IntroducedLongEdgeHints.snapped`）。
 *
 * `owner` は、形の記録を持つ地物。直轄領だけの国を編集するときは、国ではなく直轄領。
 */
function longEdgeHintsOf(snapshot: FeatureSnapshot, owner: FeatureId): LongEdgeHints {
  const previousIdOf = new Map<VertexId, VertexId>();
  for (const [from, to] of snapshot.movedVertexRenames ?? []) previousIdOf.set(to, from);
  const pair = snapshot.sharePair;
  const landing = pair === undefined ? undefined : snapshot.vertices.find((v) => v.id === pair.dragged)?.coordinate;
  return {
    previousIdOf,
    ...(snapshot.movedLonDeg === undefined ? {} : { movedLonDeg: snapshot.movedLonDeg }),
    ...(snapshot.landFlipped === true ? { flipped: owner } : {}),
    ...(pair === undefined || landing === undefined
      ? {}
      : { snapped: { id: pair.target, previousId: pair.dragged, landing } }),
  };
}

/**
 * この確定で置いた頂点がほかの面情報の辺の途中にあれば、編集した年からその面にも入れる。重なりの
 * 解決で消えた頂点を隣に残さないよう、解決後の記録に対して行う。
 */
function* shareVerticesOnBorders(
  after: DomainRoot,
  placed: ReadonlyMap<VertexId, ReadonlySet<FeatureId>>,
  anchorTime: TimePoint,
  until?: TimePoint | null,
): Generator<void, DomainRoot, void> {
  if (placed.size === 0) return after;
  const mint = lazyMint(after);
  const histories = yield* shareOnBorders(after.histories, placed, anchorTime, calendar, () => asVertexId(mint('v')), undefined, until, after.snapMarks);
  return histories === after.histories ? after : { ...after, histories };
}

/**
 * 案を当てた記録 `applied` を整え（`settle`）、利用者が置いた頂点が隣の頂点とちょうど同じ
 * 位置にあれば、1 つにまとめる。
 *
 * 案の年に重なる面どうしの頂点は、重なりの解決に任せる（{@link joinPlacedCorners}）。
 * より新しい年だけで重なるときは、解決が付け替えるとは限らないので、ここでまとめる。
 * まとめる頂点が無ければ、重なりは調べない。
 */
function settleJoined<Snapshot>(
  access: DomainRootAccess,
  current: DomainRoot,
  applied: DomainRoot,
  proposal: EditProposal<Snapshot>,
  placed: ReadonlySet<VertexId>,
  settle: (state: DomainRoot) => DomainRoot = (state) => state,
): DomainRoot {
  const { anchorTime } = proposal;
  const trial = settle(applied);
  if (joinPlacedCorners(current, applied, placed, anchorTime, calendar) === applied) return trial;
  const pairs = new Set(
    introducedOverlapsDetector(createTerminalShapeCache())(access, proposal)(trial)
      .filter(({ time }) => compareTime(time.kind === 'point' ? time.at : time.from, anchorTime, calendar) === 0)
      .flatMap(({ a, b }) => [conflictIdFor(a.featureId, b.featureId), conflictIdFor(b.featureId, a.featureId)]),
  );
  const joined = joinPlacedCorners(
    current, applied, placed, anchorTime, calendar, (a, b) => pairs.has(conflictIdFor(a, b)),
  );
  return joined === applied ? trial : settle(joined);
}

/**
 * 利用者が置いた頂点の id。動かした頂点は付け替える前の id も、吸着した頂点は吸着先の
 * id も入れる。
 */
const placedVertexIdsOf = ({ vertices, movedVertexRenames, reusedVertices, sharePair }: FeatureSnapshot): readonly VertexId[] => [
  ...vertices.map((v) => v.id),
  ...(movedVertexRenames?.keys() ?? []),
  ...(reusedVertices ?? []).map((v) => v.id),
  ...(sharePair === undefined ? [] : [sharePair.target]),
];

/**
 * 利用者が置いた頂点でできた境を、両側の面情報が同じ頂点で持つようにする。置いた頂点は、
 * 編集した年から隣にも入れる。隣が前から持つ頂点は、隣が持つ年だけ、置いた面の新しい境に入れる
 * （{@link connectDrawnFace} と同じ）。
 *
 * 頂点の削除は、頂点を置かずに新しい境を作るので、形の変わった面を全部見る。
 */
function* connectMovedFaces(
  before: DomainRoot, resolved: DomainRoot, { anchorTime, snapshot }: EditProposal<FeatureSnapshot>, until: TimePoint | null,
  withheld: WithheldByFace,
): Generator<void, DomainRoot, void> {
  const after = joinPlacedCorners(before, resolved, new Set(placedVertexIdsOf(snapshot)), anchorTime, calendar);
  // 隣の角とちょうど同じ位置に置いた頂点は、隣の頂点に替わっている（`joinPlacedCorners`）ので、位置でも探す。
  const was = new Map(before.histories.map((h) => [h.featureId, h] as const));
  const changed = after.histories.filter((h) => was.get(h.featureId) !== h);
  const spots = [...snapshot.vertices, ...(snapshot.reusedVertices ?? [])];
  const atSpots = changed.flatMap((h) => [...vertexIdsAtSpots([h], h.featureId, spots)]);
  const candidates = new Set([...placedVertexIdsOf(snapshot), ...atSpots]);
  const placed = newlyPlacedVertices(before.histories, after.histories, candidates, anchorTime, calendar);
  const deleted = snapshot.vertexDelete !== undefined;
  if (placed.size === 0 && !deleted) return after;
  const shared = yield* shareVerticesOnBorders(after, placed, anchorTime, until);
  const exists = existsDuring(after.histories, calendar);
  let histories = shared.histories;
  for (const h of shared.histories) {
    if (was.get(h.featureId) === h || (!deleted && ![...citedAnywhere([h])].some((id) => placed.has(id)))) continue;
    histories = yield* followHoldersByYear(before.histories, histories, h.featureId, anchorTime, calendar, exists, {
      marks: after.snapMarks, withheld: withheld.get(h.featureId),
    });
  }
  // 隣の角が離れた後は元の番号に戻る。描いた角と同じく、その位置に置いたすべての番号を追う。
  const entered = new Set([...placed.keys(), ...atSpots, ...newlyCited(shared.histories, histories).keys()]);
  histories = followRenumbered(before.histories, histories, entered, anchorTime, calendar, exists, after.snapMarks);
  return histories === shared.histories ? shared : { ...shared, histories };
}

/**
 * 編集の案ごとのポート。`sharesOnBorders` なら、置いた頂点を隣の境にも入れる
 * （{@link shareVerticesOnBorders}）。
 */
const editPortsFor =
  (access: DomainRootAccess, label: string | undefined, sharesOnBorders = true) =>
  (proposal: EditProposal<FeatureSnapshot>, stay: CornerStay | undefined): ProposalPorts<FeatureSnapshot> => {
    const owner = shapeOwnerAt(access.getRoot().histories, proposal.featureId, proposal.anchorTime, calendar);
    return {
      ...editPorts(
        access,
        label,
        longEdgeHintsOf(proposal.snapshot, owner),
        (proposal.snapshot.reusedVertices ?? []).length > 0 ? owner : undefined,
      ),
      ...(sharesOnBorders
        ? {
            applyProposal: (current: DomainRoot, p: EditProposal<FeatureSnapshot>): DomainRoot =>
              applyByMovePeriod(applyEditProposal(current, p, calendar), p, stay, calendar, (state, part) =>
                settleJoined(access, current, state, p, new Set(placedVertexIdsOf(part.snapshot)))),
            connectBorders: (before: DomainRoot, finalState: DomainRoot, withheld: WithheldByFace) =>
              applyByMovePeriodSteps(finalState, proposal, stay, calendar, (state, part, until) => connectMovedFaces(before, state, part, until, withheld)),
          }
        : {}),
    };
  };

/** 直した中身が止まる年。確定が使う 1 本と同じものを、確定の前の根に当てて引く。 */
const editStay = (root: DomainRoot, proposal: EditProposal<FeatureSnapshot>): CornerStay | undefined => editStayOf(root, proposal, calendar);
const ownStay = (root: DomainRoot, proposal: Pick<EditProposal<unknown>, 'featureId' | 'anchorTime'>): DissolvedStay | undefined =>
  dissolvedStayAt(root.histories, proposal.featureId, proposal.anchorTime, calendar);
const carveStay: typeof ownStay = (root, proposal) => carveTarget(root, proposal.featureId, proposal.anchorTime, calendar).stay;

export const createLiveEditBinding: CreateLiveEditBinding = (access, label) =>
  assembleLiveBinding(access, editPorts(access, label), {
    portsFor: editPortsFor(access, label), stopsWhereEditedStays: editStay,
  });

/** 形を変える編集の確定の口（輪郭のツール、頂点のドラッグ、面の移動、辺への頂点の追加）。 */
export const createLiveShapeEditBinding: CreateLiveShapeEditBinding = (access, label, createRefusal = false, sharesOnBorders = true) =>
  assembleLiveBinding(access, editPorts(access, label), {
    portsFor: editPortsFor(access, label, sharesOnBorders), stopsWhereEditedStays: editStay, ...(createRefusal ? { createRefusal } : {}),
  });

/**
 * 錨編集の確定処理。検査は形を変える編集と同じ。書き込みは `applyAnchorEdit` で、選んだ歴史の錨の
 * 期間だけを書き換える。上位領域を写すと直轄領ができることがあるので、所属変更の検査も通す。
 */
export const createLiveAnchorEditBinding = (access: DomainRootAccess): LiveConsistencyBinding<AnchorEditSnapshot> => {
  const shape = editPorts(access, UI_COMMAND_LABEL.AnchorEdit);
  const ports: ConsistencyPorts<DomainRoot, AnchorEditSnapshot> = {
    ...shape,
    applyProposal: (current, proposal) => applyAnchorEdit(current, proposal, calendar),
    checkTime: (current, proposal) => {
      // 州のある年に選んだ直轄領の錨は、国と一枚で表示する年にも編集できる。
      const checked = checkTimeOver(current, proposal);
      if (!checked.ok || existingFeaturesAt(current, proposal.anchorTime)
        .some(f => f.id === proposal.featureId)) return checked;
      // 存在しない年の地物は、存在する地物の一覧からは引けないので、選んだ歴史の錨の記録から引く。
      const entry = current.histories.find((h) => h.featureId === proposal.featureId)?.series.entries
        .find((e) => e.anchor.id === proposal.snapshot.anchorId);
      const recorded = entry?.anchor.snapshot.features.find((f) => f.id === proposal.featureId);
      const anchorEdit = { aggregate: recorded?.kind === FEATURE_KIND.Aggregate };
      return { ok: false, reason: { code: FEATURE_ABSENT_AT_TIME, at: proposal.anchorTime, anchorEdit } };
    },
    checkBeforeCommit: (finalState) => [
      ...editedShapeViolationsIntroduced(access.getRoot(), finalState),
      ...vertexRevisitViolationsIntroduced(access.getRoot(), finalState),
    ],
  };
  return assembleLiveBinding(access, ports, {
    stopsWhereEditedStays: ownStay,
    createRefusal: true,
    portsFor: (proposal) => ({
      ...ports,
      // 形を写した位置だけを隣の境に入れる。国の形の持ち主は年ごとに異なる。
      settleBeforeCommit: function* (before, finalState) {
        const { featureId, anchorTime, snapshot } = proposal;
        const series = before.histories.find(h => h.featureId === featureId)?.series;
        if (!series || !snapshot.choices.shape) return finalState;
        const table = anchorEditTable(series, featureId, snapshot.anchorId, { histories: before.histories, calendar });
        const source = table?.sources[snapshot.choices.shape];
        if (!source) return finalState;
        const owner = shapeOwnerAt(before.histories, featureId, anchorTime, calendar);
        const spots = [...source.entry.anchor.snapshot.vertices.byId.values()];
        const candidates = vertexIdsAtSpots(finalState.histories, owner, spots);
        const placed = newlyPlacedVertices(before.histories, finalState.histories, candidates, anchorTime, calendar, owner);
        return yield* shareVerticesOnBorders(finalState, placed, anchorTime);
      },
    }),
  });
};

/**
 * 頂点の削除における確定処理のポートを作る。App も単体テストもこの関数を使う。頂点を消すと凹みが
 * 埋まって形が広がることがあるため、形を変える編集と同じ検査を通す。
 */
export const createVertexDeleteBinding = (
  access: DomainRootAccess,
): LiveConsistencyBinding<FeatureSnapshot> =>
  // 操作名は「頂点の削除」にする。
  createLiveShapeEditBinding(access, UI_COMMAND_LABEL.VertexDelete);


/**
 * 分割・穴あけ・結合の、案ごとのポート。確定する形について、次の 3 つを調べる。
 *
 * - 輪が新しく壊れていないか。使い回した頂点がより新しい年に隣と一緒に動くか、切り口の丸めで隣の
 *   輪が折り返すと、壊れることがある。
 * - 穴・飛び地がはみ出していないか。切り口の丸めで隣の外周もずれるので、できた面に限らず、
 *   変わった歴史の錨を全部調べる。新しくできた違反だけを断る。
 * - 経度の差が 180 度以上の辺が、新しくできていないか（`remapOf` を渡す分割と穴あけだけ）。
 *   隣の輪は頂点の id が付け替わるので、id の対応も渡す（{@link carveLongEdgeHints}）。
 *   結合の形は、組み立てるときに調べてある（`domain/merge/leaf-union.ts`）。
 */
function carvePortsFor<Snapshot>(
  access: DomainRootAccess,
  ports: ConsistencyPorts<DomainRoot, Snapshot>,
  pieceIdsOf: (proposal: EditProposal<Snapshot>) => Iterable<FeatureId>,
  remapOf?: (proposal: EditProposal<Snapshot>) => VertexRemap,
): (proposal: EditProposal<Snapshot>) => ConsistencyPorts<DomainRoot, Snapshot> {
  return (proposal) => {
    const pieces = new Set<FeatureId>(pieceIdsOf(proposal));
    return {
      ...ports,
      ...(remapOf === undefined
        ? {}
        : {
            checkConstraints: (resultState: DomainRoot, joinedRingAt?: LongEdgeHints['joinedRingAt']) =>
              longEdgeViolationsIntroduced(access.getRoot(), resultState, {
                ...carveLongEdgeHints(remapOf(proposal)),
                // 直轄領だけの国を切ると、形が変わるのは直轄領の記録。
                carved: carveTarget(access.getRoot(), proposal.featureId, proposal.anchorTime, calendar).owner,
                joinedRingAt,
              }),
          }),
      checkBeforeCommit: (finalState) => {
        const before = access.getRoot();
        const brokenShapes = ringShapeViolationsIntroduced(before, finalState, undefined, pieces);
        if (brokenShapes.length > 0) return brokenShapes;
        return ringHierarchyViolationsIntroduced(before, finalState, pieces);
      },
    };
  };
}

/**
 * 長い辺の検査に渡す、頂点の id の付け替え（新しい id → 前の id）。対応が無いと、id だけが変わった
 * 頂点を新しい頂点とみなしてしまい、もとからある 180 度の辺を新しくできた辺として数えてしまう。
 */
function carveLongEdgeHints(remap: VertexRemap): LongEdgeHints {
  const previousIdOf = new Map<VertexId, VertexId>();
  for (const [from, to] of remap) if (from !== to) previousIdOf.set(to, from);
  return { previousIdOf };
}

/** 分割の確定の口。 */
export const createLiveKnifeBinding: CreateLiveKnifeBinding = (access) => {
  const ports: ConsistencyPorts<DomainRoot, SplitEditProposal> = {
    applyProposal: (current, proposal) => applySplitProposal(current, proposal, calendar),
    checkTime: checkTimeOverExisting,
    checkConstraints,
    detectSpatial: () => [],
    applyResolution: () => undefined,
    makeCommand: labelledMakeCommand(UI_COMMAND_LABEL.Split),
  };
  const portsFor = carvePortsFor(
    access,
    ports,
    (proposal) => [proposal.snapshot.inheritorFeatureId, ...proposal.snapshot.newFeatures.map((f) => f.id)],
    (proposal) => proposal.snapshot.vertexRemap,
  );
  return assembleLiveBinding(access, ports, { portsFor, createRefusal: true, stopsWhereEditedStays: carveStay });
};

/** 穴あけの確定の口。案の代表は元の末端地物なので、その時点に存在しなければ断る。 */
export const createLiveDrillBinding: CreateLiveDrillBinding = (access) => {
  const ports: ConsistencyPorts<DomainRoot, DrillEditProposal> = {
    applyProposal: (current, proposal) => applyDrillProposal(current, proposal, calendar),
    checkTime: checkTimeOverExisting,
    checkConstraints,
    detectSpatial: () => [],
    applyResolution: () => undefined,
    makeCommand: labelledMakeCommand(UI_COMMAND_LABEL.Drill),
  };
  const portsFor = carvePortsFor(
    access,
    ports,
    (proposal) => [proposal.snapshot.originalFeatureId, proposal.snapshot.newFeature.id],
    (proposal) => proposal.snapshot.vertexRemap,
  );
  return assembleLiveBinding(access, ports, { portsFor, createRefusal: true, stopsWhereEditedStays: carveStay });
};

/**
 * 結合の確定の口。対象の数や存在の条件は、案を組み立てるとき（`buildMergeProposal`）に
 * 調べてある。
 */
export const createLiveMergeBinding: CreateLiveMergeBinding = (access) => {
  const ports: ConsistencyPorts<DomainRoot, MergeProposal> = {
    applyProposal: (current, proposal) => applyMergeProposal(current, proposal, calendar),
    // 案の代表は、これから作る地物でまだ存在しない。そのため、時点が暦の上で正しいかだけを調べる。
    checkTime: checkTimeOver,
    checkConstraints,
    detectSpatial: () => [],
    applyResolution: () => undefined,
    makeCommand: labelledMakeCommand(UI_COMMAND_LABEL.Merge),
  };
  // 結合にも、分割・穴あけと同じ検査を行う。重なりの解決で削ったり隣の頂点を付け替えたりした際に、
  // 面が壊れることがある。調べる対象は結合してできた地物。元の地物にあった違反も、残っていれば
  // 拒否する。
  const portsFor = carvePortsFor(access, ports, (proposal) => [proposal.snapshot.resultFeatureId]);
  return assembleLiveBinding(access, ports, { portsFor, createRefusal: true });
};

/**
 * 所属変更の確定処理。所属の条件は、案を組み立てるとき（`buildAffiliationProposal`）に調べてある。
 * まだ存在しない上位領域を作ることもあるので、時点は暦の上で正しいかだけを調べる。
 */
export const createLiveAffiliationBinding: CreateLiveAffiliationBinding = (access) => {
  // 同期で試した案だけに、本体から名前を付ける区間を受け取る。状態や履歴コマンドには入れない。
  const reports = new WeakMap<EditProposal<AffiliationSnapshot>, GeneratedDirectDomainNamePeriod[]>();
  const ports: ConsistencyPorts<DomainRoot, AffiliationSnapshot> = {
    applyProposal: (current, proposal) => {
      const report = reports.get(proposal);
      return applyAffiliationProposal(current, proposal, calendar,
        report === undefined ? undefined : (periods) => { for (const period of periods) report.push(period); });
    },
    checkTime: checkTimeOver,
    checkConstraints,
    // 同じ頂点の重複だけを調べ、元の面の自己交差を新しい直轄領の傷に数えない。
    checkBeforeCommit: (finalState) => vertexRevisitViolationsIntroduced(access.getRoot(), finalState),
    detectSpatial: () => [],
    applyResolution: () => undefined,
    makeCommand: labelledMakeCommand(UI_COMMAND_LABEL.Affiliation),
  };
  const binding = assembleLiveBinding(access, ports, { affiliationRefusal: true });
  return {
    ...binding,
    startProcess: (proposal) => {
      const periods: GeneratedDirectDomainNamePeriod[] = [];
      reports.set(proposal, periods);
      try {
        const result = binding.startProcess(proposal);
        return result.status === PROCESS_STATUS.Committed ? { ...result, generatedDirectDomainNamePeriods: periods } : result;
      } finally {
        reports.delete(proposal);
      }
    },
  };
};
