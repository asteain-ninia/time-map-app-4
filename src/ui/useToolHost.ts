// 作図ツール（分割・結ぶ・所属変更・輪郭・穴あけ）の準備と、確定時の処理（追加を含む）を持つ hook と、
// ツールが対象にできる地物かどうかの判定。App.tsx の 1 か所から呼び出す。

import { useCallback, useMemo } from 'react';
import { createSessionStore, type SessionStore } from './state/store';
import { alwaysDrawnIds } from './map/always-drawn';
import { resolveDisplayFor } from './map/display-resolution-cache';
import { isFeatureVisibleUnderFilter } from './map/filtered-display';
import { featureByIdAt, leafTargetShapeAt } from './live-lookup';
import type { HeldDrawingTarget } from './shell/draft-selection';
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

/** 表示条件に隠れても、選択から親までの道筋にあれば作図道具が掴める（B118）。 */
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
  const targetMissing = held.tool === TOOL_ID.EditKnife
    ? leafTargetShapeAt(state.domain, state.currentTime, held.id) == null
    : featureByIdAt(state.domain, state.currentTime, held.id) === undefined;
  return targetMissing || !toolTargetDrawnAt(state, held.id);
}

/** {@link useToolHost} が組み立て（App.tsx）から受け取るもの。 */
export interface ToolHostDeps {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
  readonly sharedMint: SharedIdMint;
  readonly recordCommit: RecordCommit;
  readonly calendar: Calendar;
  readonly announceResult: (text: string) => void;
  readonly announceAfterResult: (text: string) => void;
  /**
   * いま描いているカメラと画面の大きさ（地図がまだ表示されていなければ null）。結合と所属変更のクリックが、
   * 描かれている地物を取得するのに使う。
   */
  readonly readCamera: () => { readonly camera: Camera; readonly viewport: Viewport } | null;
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
}: ToolHostDeps): ToolHost {
  // 表示条件（種別・深さ・個別の非表示。FR-113）で隠れていない地物かどうかを判定する。深さ 0 で上位領域にまとめて
  // 描画している末端地物は、隠れていないと判定する。選んだ地物へ地図を移動する側（`useFocusCamera`）が、隠れている
  // 場合を区別するために参照する。Reads the live root / time / displayControl / filter (never a stale capture).
  const isToolTargetVisible = useCallback(
    (featureId: FeatureId): boolean => {
      const s = store.getState();
      const resolution = resolveDisplayFor(s.domain, s.currentTime, s.displayControl);
      return isFeatureVisibleUnderFilter(resolution, s.filter, featureId);
    },
    [store],
  );

  /**
   * **分ける・穴あけ・輪郭の取得の関門**（B118）。表示条件を通っているか、隠れていても描いている
   * （§D.6 規則 1 の「選んでいるものと親までの道筋」）なら掴める。［動かす］はもともと描いているものを
   * 掴むので、見えているのに道具だけ断る形が残っていた。見えていない面は今までどおり掴めない。
   *
   * {@link isToolTargetVisible} を変えないのは、視点の側が「隠れている」ことを読んで言い分けるため。
   */
  const isToolTargetDrawn = useCallback(
    (featureId: FeatureId): boolean => toolTargetDrawnAt(store.getState(), featureId),
    [store],
  );

  /** 結合と所属変更の対象探しが読む、いまの地図の描き方（要件定義書の原則 11）。 */
  const getDrawnView = useCallback((): DrawnView => {
    const { displayControl, filter, selection } = store.getState();
    return { displayControl, filter, activeFeature: selection.activeFeature, wrap: readCamera() ?? undefined };
  }, [store, readCamera]);

  // U26 INTEGRATION (教訓 5.7 / 5.2): the knife-tool controller is mounted in the
  // SAME shell overlay, bound to the SAME store, so selecting 編集モード→ナイフ starts
  // a session, map-input clicks drive対象面選択 / 分断線入力 / 閉線確定, the继承先 modal +
  // U23 form re-use drive継承先選択 / 非継承側プロパティ入力, and 確定 hands a split
  // EditProposal to the U13 seam. Like the add seam, U13 is a deterministic stub;
  // the live binding (`CreateLiveKnifeBinding` in ./consistency-binding.ts) is the
  // SAME non-trivial `ConsistencyPorts<DomainRoot, SplitEditProposal>` adapter cost, and
  // its `applyProposal` is the SAME unassigned new-domain blocker (NOT U42; 開発ガイド
  // §1.8, docs/現状.md). The domain-lookup ports (resolveFeature / resolveStore /
  // featureAtPoint) are honest stubs over the empty scaffold root until a load +
  // selection unit supplies the live domain — the WIRING is real and observable; the
  // geometry path activates when those ports do.
  const knifeBootstrap = useMemo(
    () =>
      createKnifeBootstrap(
        () => store.getState().domain,
        () => store.getState().currentTime,
        sharedMint,
        // W3-A: 対象取得は生リーフ (`leafAtPoint`) + FR-113 可視ゲート —
        // ring-edit / drill と同じ単一の取得規約 (HB3-16). 対象面強調も同じ live-lookup
        // (`leafTargetShapeAt`) 由来なので、取得と強調が食い違わない。
        isToolTargetDrawn,
      ),
    [store, sharedMint, isToolTargetDrawn],
  );

  // U30 INTEGRATION (教訓 5.7 / 5.2): the merge-tool bootstrap mirrors the knife one —
  // shared id minting + live-lookup ports + the LIVE U13 binding (createLiveMergeBinding).
  // Selecting 編集モード→結合 starts a session, map-input clicks toggle target faces, and
  // 結合を確定 builds a MergeProposal (buildMergeProposal) and hands a merge EditProposal
  // to U13. This is the missing消費する ui コンシューマ for src/domain/merge (bughunt3:
  // 結合 was a dead button — domain logic existed but no UI drove it).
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

  // U28 INTEGRATION (教訓 5.7 / 5.2): the reparent-tool bootstrap mirrors the merge one —
  // live-lookup features + the LIVE U13 binding (createLiveAffiliationBinding). Selecting
  // 編集モード→所属変更 starts a session, the first map click picks the target, the second
  // picks the new上位領域, and 所属変更を確定 builds an AffiliationProposal
  // (buildAffiliationProposal) and hands an affiliation EditProposal to U13. This is the
  // missing消費する ui コンシューマ for src/domain/affiliation (bughunt3: 所属変更 was a
  // dead button — domain logic existed but no UI drove it).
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

  // U25 INTEGRATION (教訓 5.7 / 5.2): the ring-edit (穴 / 飛び地) bootstrap mirrors the
  // knife / merge ones — shared id minting + live-lookup ports + the LIVE U13 binding.
  // Unlike add / knife, ring-edit rides the SAME live `createLiveEditBinding` the
  // edit-session drag confirm uses (confirmRingEdit → confirmRelease → applyEditProposal),
  // so FR-22/24 actually reach Committed without the add/knife U13 stub (risks §U13 回避).
  const ringEditBootstrap = useMemo(
    () =>
      createRingEditBootstrap(
        () => store.getState().domain,
        () => store.getState().currentTime,
        sharedMint,
        isToolTargetDrawn,
      ),
    [store, sharedMint, isToolTargetDrawn],
  );

  // U27 INTEGRATION (教訓 5.7 / 5.2): the drill (穴あけによる新地物生成) bootstrap mirrors
  // the knife / ring-edit ones — shared id minting + live-lookup ports + the LIVE U13
  // binding (createLiveDrillBinding, applyProposal = applyDrillProposal). Selecting
  // 編集モード→穴あけ arms a session; the first map click picks the target末端, then clicks
  // place the region vertices; 穴あけを確定 → 新地物プロパティ入力 → save runs drillRegion
  // and hands a drill EditProposal<DrillEditProposal> to U13 (原末端への穴形成 + 新地物 = ONE
  // undo unit). Was unreachable — domain/drill existed but no UI consumed it (FR-45).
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

  // ADD COMMIT (教訓 5.11 / U12): record the committed add as one history unit and
  // promote the new feature so selection re-resolves to it.
  // fr100 note (add / knife / merge / reparent / ring-edit / drill): each controller
  // builds its proposal with `anchorTime: () => store.getState().currentTime`,
  // evaluated at CONFIRM, and its onCommitted callback runs SYNCHRONOUSLY inside that
  // same confirm call — so currentTime read here equals the proposal's anchorTime
  // (全コミット経路の確認). The property / interval / edit-drag paths, whose commit
  // time CAN differ from the view time, thread their own explicit times instead.
  /**
   * **B39: 面の中に下位領域を描いたら、上位領域はその場で整う**（所有者の裁定 2026-11-03「直轄領を 1 つに
   * 保つ。2 つ目以降は既存の直轄領から削って作る」）。整えるのは追加の試し当て（`createLiveAddBinding` の
   * `applyProposal` → `settleParentAfterAdd`）で、直接の確定も重なりの板を通った確定も、整えた後の 1 つの
   * 状態を 1 つの取り消し単位で記録する。
   *
   * 過去の 2 回の直し（2026-09-07・2026-10-04）を戻した理由と、それをどこで塞いだかは
   * `domain/editing/settle-after-add.ts` の冒頭と `docs/実装済み.md` の B39。
   *
   * 上位領域の形が解けない・面積が保てない年をこの確定が新しく作るときは、確定を断る（`refuseUnsettledParent`）。
   * 確定の前から上位領域が「形を持ったまま子を持つ」末端だったファイル（読み込みの修復で「そのまま残す」を選んだもの）では
   * 確定し、上位領域はそのまま残る（次に開くと修復を聞かれる）。そのときは状態行でそう言う（黙らない）。
   * 戻り値の `parentNote` がその 1 文（整ったなら null）。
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
      // 上位領域がどこかの年で末端のまま残っていれば言う（判定は `add-settle-note.ts`。単体で固定）。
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
      // 重なりの無い追加では上位領域は無くならない（下位領域が増えるだけ）ので、`gone` は使わない。
      const { parentNote: notSettled, depthNote } = recordAddCommit(
        result,
        newFeatureId,
        { featureId: newFeatureId },
        store.getState().currentTime,
      );
      // 上位領域を整えられなかったことを先に表示する（B39。無言で終わらせない）。どの文の後にも、
      // 描いた輪郭を書き直した旨を続けて表示する（B665）。
      const sayNotes = (): void => {
        if (result.status === PROCESS_STATUS.Committed && committed?.endsJoined === true) announceAfterResult(APP_STRINGS.addedEndsJoined);
        if (result.status === PROCESS_STATUS.Committed && committed?.cropped === true) announceAfterResult(APP_STRINGS.addedCropped);
        if (depthNote !== null) announceAfterResult(depthNote);
      };
      if (notSettled !== null) {
        announceResult(notSettled);
        sayNotes();
        return;
      }
      // 増分 3: **吸着して境界を共有したことを、状態行の「直前の結果」に日本語で出す**
      // （設計書 §H.5。成功を一度も知らせない＝ C6 への手当ての 1 件）。`recordCommit` が
      // 出す「地物の追加を行いました」を、共有したときだけ上書きする。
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

  // KNIFE COMMIT (C3 — 教訓 5.11 / U12): record as one history unit and promote the
  // inheritor (SplitEditProposal.touchedFeatureIds[0]) so selection re-resolves to it
  // rather than blanket-clearing (FR-94 / split-after selection retention).
  const onKnifeCommitted = useCallback(
    (result: ProcessResult<DomainRoot>, snapshot: SplitEditProposal) => {
      if (result.status !== PROCESS_STATUS.Committed) return;
      const inheritorId = snapshot.touchedFeatureIds[0] ?? snapshot.inheritorFeatureId;
      recordCommit(result, { featureId: inheritorId }, store.getState().currentTime);
      // **確定しても道具は降りない**（増分 5 の手直し B2 / GPT #10。設計書 §D.2）。
      //
      // 旧版はここで `setActiveTool(null)` を呼んでいた ―― HB3-17（分割が済んだのに
      // ツールバーのボタンが押されたまま残る）への手当てだったが、**5 道具のうち
      // ナイフだけが降りる**という不統一になっていた。続けて分けたい人は毎回ナイフを
      // 選び直すことになる。いまは道具の側（`useKnifeTool` の確定）が「対象選択へ戻す」
      // 再武装をするので、ボタンの押された状態とセッションの状態は食い違わない
      // （HB3-17 が言っていたデシンクは起きない）。
    },
    [recordCommit],
  );

  // MERGE COMMIT (教訓 5.11 / U12): record as one history unit and promote the result
  // feature (MergeProposal.resultFeatureId) so selection re-resolves to the merged
  // 地物 rather than blanket-clearing (FR-94 / merge-after selection retention).
  const onMergeCommitted = useCallback(
    (result: ProcessResult<DomainRoot>, snapshot: MergeProposal) => {
      if (result.status !== PROCESS_STATUS.Committed) return;
      recordCommit(result, { featureId: snapshot.resultFeatureId }, store.getState().currentTime, {
        mergedAwayIds: snapshot.deletedIds,
      });
      // 確定したら印を捨てる（設計書 §D.5「捨てる契機: 確定」。所属変更と揃える）。
      store.getState().clearFeatureMarks();
    },
    [recordCommit, store],
  );

  // REPARENT COMMIT (教訓 5.11 / U12): record as one history unit and keep selection on
  // the reparented target (AffiliationSnapshot.targetIds[0]) so the property panel /
  // sidebar re-resolve to it rather than blanket-clearing (FR-94 / reparent-after
  // selection retention; the finding's reparent-lost-selection guard).
  const onReparentCommitted = useCallback(
    (result: ProcessResult<DomainRoot>, snapshot: AffiliationSnapshot, source: ReparentTargetSource) => {
      if (result.status !== PROCESS_STATUS.Committed) return;
      const targetId = snapshot.targetIds[0];
      recordCommit(
        result,
        targetId !== undefined ? { featureId: targetId } : undefined,
        store.getState().currentTime,
      );
      // 移した先の上位領域の行を、地物一覧で開く（B589。重なりの解決を通った確定も同じ処理を呼ぶ）。
      openMovedDestinationsInLedger(store, snapshot.targetIds);
      // **確定したら印を捨てる**（Fable #5 / 設計書 §D.5「捨てる契機: 確定」）。
      // 残しておくと、道具を構え直した瞬間に同じ 3 件がまた対象になり、
      // 「もう 1 度動かすつもりは無かったのに動かせてしまう」状態になる。
      // 結合・種別ラベルを一括設定 も確定で捨てる（操作によって印の寿命を変えない）。
      // ただし印を対象にした確定だけが印を消費する（B385）: 右の欄から 1 件だけを
      // 移したときは、一覧の印は終わった後も残る。
      if (source === REPARENT_TARGET_SOURCE.Marked) store.getState().clearFeatureMarks();
    },
    [recordCommit, store],
  );

  // RING-EDIT COMMIT (教訓 5.11 / U12): record as one history unit. For an add / a
  // surviving delete, promote the edited leaf so selection re-resolves to it (FR-22/24
  // selection retention); for a FeatureDeleted last-territory delete the snapshot has
  // NO feature and the deleted id must NOT be re-selected (it fell out of the domain),
  // so no preference is passed and the deleted feature drops from selection.
  const onRingEditCommitted = useCallback(
    (result: ProcessResult<DomainRoot>, snapshot: RingFeatureSnapshot, endsJoined: boolean) => {
      if (result.status !== PROCESS_STATUS.Committed) return;
      const fid = snapshot.feature?.id;
      const { domain: before, currentTime } = store.getState();
      recordCommit(result, fid !== undefined ? { featureId: fid } : undefined, currentTime);
      // 配置した頂点が既存の頂点へ吸着して共有頂点になったら、そのことを「直前の結果」に出す（B671。地物の追加と同じ。
      // `recordCommit` の「穴・飛び地の追加を実行しました」を、共有したときだけ上書きする）。
      const shared = snapshot.reusedVertices?.length ?? 0;
      if (shared > 0) announceResult(APP_STRINGS.ringAddedWithSharedVertices(shared));
      if (endsJoined) announceAfterResult(APP_STRINGS.addedEndsJoined); // B665
      // より新しい年の歴史の錨へは反映しないことを、結果の後ろに続ける（B669）。
      const newer = fid === undefined ? '' : ringEditNotInNewerText(before, store.getState().domain, fid, currentTime);
      if (newer !== '') announceAfterResult(newer);
    },
    [recordCommit, store, announceResult, announceAfterResult],
  );

  // DRILL COMMIT (教訓 5.11 / U12): record as one history unit and promote the NEW
  // feature (DrillEditProposal.newFeature.id) so selection re-resolves to it — the主役 of
  // 穴あけによる新地物生成 is the born feature (FR-45). The新地物 is not in
  // touchedFeatureIds, but makeCommand's baseline↔final history-id delta promotes it to
  // `created` (finding5), so undo/redo selection re-resolution stays correct.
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
