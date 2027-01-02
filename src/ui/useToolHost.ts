// 作図ツールの準備と、確定したときの処理（追加を含む）を持つ hook。ツールの対象にできる地物かの
// 判定も持つ。

import { useCallback, useMemo } from 'react';
import { createSessionStore, type SessionStore } from './state/store';
import { alwaysDrawnIds } from './map/always-drawn';
import { resolveDisplayFor } from './map/display-resolution-cache';
import { isFeatureVisibleUnderFilter } from './map/filtered-display';
import { featureByIdAt } from './live-lookup';
import type { HeldDrawingTarget } from './shell/draft-selection';
import { createDrawnToolTargetReaders } from './shell/drawn-tool-target';
import { TOOL_ID } from './shell/tools';
import type { Camera, Viewport } from '../render';
import { FEATURE_KIND } from '../domain/feature';
import type { FeatureId } from '../domain/ids';
import type { DomainRoot } from './consistency-context';
import type { RecordAddCommit, RecordCommit } from './commit-ports';
import type { Calendar } from '../domain/time/calendar';
import type { TimePoint } from '../domain/time/time-point';
import type { NextTargetPreference } from '../domain/selection';
import { PROCESS_STATUS, type ProcessResult } from '../domain/consistency/index';
import type { AddCommittedInfo } from './add/useAddTool';
import { addParentNotSettledNote } from './add-settle-note';
import { addDepthNote } from './add-depth-note';
import { openMovedDestinationsInLedger } from './discovery/open-moved-destinations';
import { ringEditNotInNewerText } from './ring-edit/newer-anchors';
import { APP_STRINGS } from './shell/strings';
import type { SplitEditProposal } from '../domain/knife/index';
import type { MergeProposal } from '../domain/merge/index';
import type { AffiliationSnapshot } from '../domain/editing/apply-affiliation-proposal';
import type { StartEditProcess } from './EditProcessHost';
import { REPARENT_TARGET_SOURCE, type ReparentTargetSource } from './reparent/useReparentTool';
import type { FeatureSnapshot as RingFeatureSnapshot } from '../domain/editing/index';
import type { DrillEditProposal } from '../domain/drill/index';
import {
  createKnifeBootstrap,
  createMergeBootstrap,
  createReparentBootstrap,
  createRingEditBootstrap,
  createDrillBootstrap,
  type DrillBootstrap,
  type KnifeBootstrap,
  type DrawnView,
  type MergeBootstrap,
  type ReparentBootstrap,
  type RingEditBootstrap,
  type SharedIdMint,
} from './tool-bootstraps';

/** 表示条件で隠れても、選択から親までの経路にあれば作図ツールで対象にできる。 */
export function toolTargetDrawnAt(
  state: Pick<SessionStore<DomainRoot>, 'domain' | 'currentTime' | 'displayControl' | 'filter' | 'activeFeature'>,
  id: FeatureId,
): boolean {
  const resolution = resolveDisplayFor(state.domain, state.currentTime, state.displayControl);
  return isFeatureVisibleUnderFilter(resolution, state.filter, id) ||
    alwaysDrawnIds(resolution.forest, state.activeFeature).has(id);
}

/** 確定後の時点に、道具が同じ対象を掴み続けられないか。 */
export function projectedHeldDrawingLoss(
  state: Parameters<typeof toolTargetDrawnAt>[0],
  held: HeldDrawingTarget,
): boolean {
  const { resolveFeature, resolveLeafShape } = createDrawnToolTargetReaders(
    () => state.domain, () => state.currentTime, (id) => toolTargetDrawnAt(state, id),
  );
  return (held.tool === TOOL_ID.EditKnife ? resolveLeafShape(held.id) : resolveFeature(held.id)) === undefined;
}

export interface ToolHostDeps {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
  readonly sharedMint: SharedIdMint;
  readonly recordCommit: RecordCommit;
  readonly calendar: Calendar;
  readonly announceResult: (text: string) => void;
  readonly announceAfterResult: (text: string) => void;
  /** いま描いているカメラと画面の大きさ。地図が無ければ null。 */
  readonly readCamera: () => { readonly camera: Camera; readonly viewport: Viewport } | null;
  /** 長い確定の計算を、画面に譲りながら進める口。 */
  readonly startEditProcess: StartEditProcess;
}

export interface ToolHost {
  readonly isToolTargetVisible: (featureId: FeatureId) => boolean;
  readonly knifeBootstrap: KnifeBootstrap<DomainRoot>;
  readonly mergeBootstrap: MergeBootstrap<DomainRoot>;
  readonly reparentBootstrap: ReparentBootstrap<DomainRoot>;
  readonly ringEditBootstrap: RingEditBootstrap<DomainRoot>;
  readonly drillBootstrap: DrillBootstrap<DomainRoot>;
  readonly recordAddCommit: RecordAddCommit;
  readonly onAddCommitted: (
    result: ProcessResult<DomainRoot>,
    newFeatureId: FeatureId,
    committed?: AddCommittedInfo,
  ) => void;
  readonly onKnifeCommitted: (result: ProcessResult<DomainRoot>, snapshot: SplitEditProposal) => void;
  readonly onMergeCommitted: (result: ProcessResult<DomainRoot>, snapshot: MergeProposal) => void;
  readonly onReparentCommitted: (
    result: ProcessResult<DomainRoot>,
    snapshot: AffiliationSnapshot,
    source: ReparentTargetSource,
  ) => void;
  readonly onRingEditCommitted: (result: ProcessResult<DomainRoot>, snapshot: RingFeatureSnapshot, endsJoined: boolean) => void;
  readonly onDrillCommitted: (result: ProcessResult<DomainRoot>, snapshot: DrillEditProposal) => void;
}

export function useToolHost({
  store,
  sharedMint,
  recordCommit,
  calendar,
  announceResult,
  announceAfterResult,
  readCamera,
  startEditProcess,
}: ToolHostDeps): ToolHost {
  // 表示の条件で隠れていない地物か。深さ 0 で上位領域にまとめて描いている末端地物は、
  // 隠れていないとする。カメラを合わせる側（`useFocusCamera`）も使う。
  const isToolTargetVisible = useCallback(
    (featureId: FeatureId): boolean => {
      const s = store.getState();
      const resolution = resolveDisplayFor(s.domain, s.currentTime, s.displayControl);
      return isFeatureVisibleUnderFilter(resolution, s.filter, featureId);
    },
    [store],
  );

  /**
   * 分割・穴あけ・輪郭のツールが対象にできるか。表示の条件で隠れていても、選択中などで
   * 描いていれば対象にできる。{@link isToolTargetVisible} は、カメラの側が「隠れている」ことを
   * 見分けるのに使うので、そちらは変えない。
   */
  const isToolTargetDrawn = useCallback(
    (featureId: FeatureId): boolean => toolTargetDrawnAt(store.getState(), featureId),
    [store],
  );

  /** 結合と所属変更の対象を探すときに参照する、いまの地図の描き方（要件定義書の原則 9）。 */
  const getDrawnView = useCallback((): DrawnView => {
    const { displayControl, filter, selection } = store.getState();
    return { displayControl, filter, activeFeature: selection.activeFeature, wrap: readCamera() ?? undefined };
  }, [store, readCamera]);

  const knifeBootstrap = useMemo(
    () =>
      createKnifeBootstrap(
        () => store.getState().domain,
        () => store.getState().currentTime,
        sharedMint,
        isToolTargetDrawn,
      ),
    [store, sharedMint, isToolTargetDrawn],
  );

  const mergeBootstrap = useMemo(
    () =>
      createMergeBootstrap(
        () => store.getState().domain,
        () => store.getState().currentTime,
        sharedMint,
        getDrawnView,
      ),
    [store, sharedMint, getDrawnView],
  );

  const reparentBootstrap = useMemo(
    () =>
      createReparentBootstrap(
        () => store.getState().domain,
        () => store.getState().currentTime,
        sharedMint,
        getDrawnView,
      ),
    [store, sharedMint, getDrawnView],
  );

  const ringEditBootstrap = useMemo(
    () =>
      createRingEditBootstrap(
        () => store.getState().domain,
        () => store.getState().currentTime,
        sharedMint,
        isToolTargetDrawn,
        startEditProcess,
      ),
    [store, sharedMint, isToolTargetDrawn, startEditProcess],
  );

  const drillBootstrap = useMemo(
    () =>
      createDrillBootstrap(
        () => store.getState().domain,
        () => store.getState().currentTime,
        sharedMint,
        isToolTargetDrawn,
      ),
    [store, sharedMint, isToolTargetDrawn],
  );

  // 追加の確定を記録し、新しい地物を選択する。
  //
  // 確定の年は、いまの年（`currentTime`）と同じ。ツールの提案は確定するときに年を読み、
  // 記録までを続けて行うため。ほかのツールの確定も同じ。
  /**
   * 面の中に下位領域を描くと、上位領域も同じ確定の中で整う（`settleParentAfterAdd`）。
   * 採らなかった方法と理由は `domain/editing/settle-after-add.ts` にある。
   *
   * 整えられない年を新しく作る確定は断る（`refuseUnsettledParent`）。確定の前からその形だった
   * ファイルでは確定し、状態行でそのことを言う。`parentNote` がその文（整ったなら null）。
   */
  const recordAddCommit = useCallback(
    (
      result: ProcessResult<DomainRoot>,
      newFeatureId: FeatureId,
      preference: NextTargetPreference | undefined,
      at: TimePoint,
    ): ReturnType<RecordAddCommit> => {
      const gone = recordCommit(result, preference, at);
      if (result.status !== PROCESS_STATUS.Committed) return { parentNote: null, depthNote: null, gone };
      const live = store.getState();
      return {
        parentNote: addParentNotSettledNote(result.state, newFeatureId, at, calendar),
        depthNote: addDepthNote(live.domain, newFeatureId, at, live.displayControl, live.filter),
        gone,
      };
    },
    [recordCommit, calendar, store],
  );

  const onAddCommitted = useCallback(
    (
      result: ProcessResult<DomainRoot>,
      newFeatureId: FeatureId,
      committed?: AddCommittedInfo,
    ) => {
      // 重なりの無い追加では、上位領域は無くならないので、`gone` は使わない。
      const { parentNote: notSettled, depthNote } = recordAddCommit(
        result,
        newFeatureId,
        { featureId: newFeatureId },
        store.getState().currentTime,
      );
      // 上位領域を整えられなかったことを先に表示し、輪郭を書き直したことを後ろに続ける。
      const sayNotes = (): void => {
        if (result.status === PROCESS_STATUS.Committed && committed?.endsJoined === true) {
          announceAfterResult(committed.poleSpanJoined ? APP_STRINGS.addedPoleSpanJoined : APP_STRINGS.addedEndsJoined);
        }
        if (result.status === PROCESS_STATUS.Committed && committed?.cropped === true) announceAfterResult(APP_STRINGS.addedCropped);
        if (depthNote !== null) announceAfterResult(depthNote);
      };
      if (notSettled !== null) {
        announceResult(notSettled);
        sayNotes();
        return;
      }
      // 吸着して頂点を共有したときは、`recordCommit` が出した文を、共有したことを伝える文で
      // 上書きする。
      const shared = committed?.sharedVertexCount ?? 0;
      if (result.status === PROCESS_STATUS.Committed && shared > 0) {
        const { domain, currentTime } = store.getState();
        const isLine = featureByIdAt(domain, currentTime, newFeatureId)?.kind === FEATURE_KIND.Line;
        announceResult(
          isLine ? APP_STRINGS.lineAddedWithSharedVertices(shared) : APP_STRINGS.addedWithSharedVertices(shared),
        );
      }
      sayNotes();
    },
    [recordAddCommit, store, announceResult, announceAfterResult],
  );

  // 分割の確定を記録し、元の地物を引き継ぐ片を選択する。
  const onKnifeCommitted = useCallback(
    (result: ProcessResult<DomainRoot>, snapshot: SplitEditProposal) => {
      if (result.status !== PROCESS_STATUS.Committed) return;
      const inheritorId = snapshot.touchedFeatureIds[0] ?? snapshot.inheritorFeatureId;
      recordCommit(result, { featureId: inheritorId }, store.getState().currentTime);
      // 確定してもツールは外さず、対象の選択へ戻す（`useKnifeTool`）。続けて分割できる。
    },
    [recordCommit],
  );

  // 結合の確定を記録し、結合でできた地物を選択する。
  const onMergeCommitted = useCallback(
    (result: ProcessResult<DomainRoot>, snapshot: MergeProposal) => {
      if (result.status !== PROCESS_STATUS.Committed) return;
      recordCommit(result, { featureId: snapshot.resultFeatureId }, store.getState().currentTime, {
        mergedAwayIds: snapshot.deletedIds,
      });
      // 確定したらチェックを外す。
      store.getState().clearFeatureMarks();
    },
    [recordCommit, store],
  );

  // 所属変更の確定を記録し、対象の選択を保つ。
  const onReparentCommitted = useCallback(
    (result: ProcessResult<DomainRoot>, snapshot: AffiliationSnapshot, source: ReparentTargetSource) => {
      if (result.status !== PROCESS_STATUS.Committed) return;
      const targetId = snapshot.targetIds[0];
      recordCommit(
        result,
        targetId !== undefined ? { featureId: targetId } : undefined,
        store.getState().currentTime,
      );
      // 移した先の上位領域の行を、地物一覧で開く。
      openMovedDestinationsInLedger(store, snapshot.targetIds);
      // チェックを対象にした確定では、チェックを外す。残すと、ツールを選び直したときに同じ
      // 地物がまた対象になる。右サイドバーから 1 件だけ変えたときは、一覧のチェックを残す。
      if (source === REPARENT_TARGET_SOURCE.Marked) store.getState().clearFeatureMarks();
    },
    [recordCommit, store],
  );

  // 輪郭の確定を記録し、編集した面を選択する。面ごと消えたときは、選択するものが無い。
  const onRingEditCommitted = useCallback(
    (result: ProcessResult<DomainRoot>, snapshot: RingFeatureSnapshot, endsJoined: boolean) => {
      if (result.status !== PROCESS_STATUS.Committed) return;
      const fid = snapshot.feature?.id;
      const { domain: before, currentTime } = store.getState();
      recordCommit(result, fid !== undefined ? { featureId: fid } : undefined, currentTime);
      // 頂点が吸着して共有になったら、そのことを言う文で上書きする。
      const shared = snapshot.reusedVertices?.length ?? 0;
      if (shared > 0) announceResult(APP_STRINGS.ringAddedWithSharedVertices(shared));
      if (endsJoined) announceAfterResult(APP_STRINGS.addedEndsJoined);
      // より新しい年の歴史の錨へは反映しないことを、結果の後ろに続ける。
      const newer = fid === undefined ? '' : ringEditNotInNewerText(before, store.getState().domain, fid, currentTime);
      if (newer !== '') announceAfterResult(newer);
    },
    [recordCommit, store, announceResult, announceAfterResult],
  );

  // 穴あけの確定を記録し、新しくできた地物を選択する。
  const onDrillCommitted = useCallback(
    (result: ProcessResult<DomainRoot>, snapshot: DrillEditProposal) => {
      if (result.status !== PROCESS_STATUS.Committed) return;
      recordCommit(result, { featureId: snapshot.newFeature.id }, store.getState().currentTime);
    },
    [recordCommit, store],
  );
  return {
    isToolTargetVisible,
    knifeBootstrap,
    mergeBootstrap,
    reparentBootstrap,
    ringEditBootstrap,
    drillBootstrap,
    recordAddCommit,
    onAddCommitted,
    onKnifeCommitted,
    onMergeCommitted,
    onReparentCommitted,
    onRingEditCommitted,
    onDrillCommitted,
  };
}
