// 結合のツール。地図のクリックで地物を選び、［結合を確定］でダイアログを開いて、確定の手続きに
// 渡す。
//
// 押した所の地物は、描画と同じ形で決める。ホイールと左以外のボタンは地図へ渡すので、選んでいる間も
// 地図を動かせる。記録への書き込みは、呼び手の `onCommitted` だけが行う。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ToolInputBridge, useToolCameraPassthrough } from '../shell/ToolInputBridge';
import {
  type ScreenToWorld,
  type FeatureAtPoint,
  type ResolveAnchorTime,
  type ResolveRecordedFeatures,
  type ResolveFeatures,
  type ResolveShapes,
  type ResolveVertexStore,
} from '../shell/tool-ports';
import { useReportDrawing, useReportModal } from '../shell/useToolReports';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { EditProposal, ProcessResult } from '../../domain/consistency/index';
import { displayedFeatures } from '../../domain/hierarchy/sole-direct-domain';
import { CARRY_ACROSS_ABSENCE, type CarryAcrossAbsence } from '../../domain/affiliation/parent-carry';
import type { DirectDomainPreview } from '../../domain/affiliation/preview';
import { FEATURE_KIND, featureDisplayName, type Feature } from '../../domain/feature';
import { stringTupleKey, type FeatureId, type ShapeToolIdPorts } from '../../domain/ids';
import type { MergeProposal, NeighbourBorders } from '../../domain/merge/index';
import type { TimePoint } from '../../domain/time/time-point';
import type { VertexReuseCheck } from '../../domain/vertex-reuse';

import { buildMergeHighlight } from '../../render/reaffiliation-batch';
import type { DrawPrimitive } from '../../render/map-renderer';
import { type MapCameraInput, NOOP_MAP_CAMERA_INPUT } from '../map/index';
import type { SessionStore } from '../state/store';
import { EDIT_MODE } from '../state/session';
import type { OptionBarStore } from '../shell/option-bar';
import type { StatusMessageStore } from '../shell/status-message';
import { useToolBarChrome, useToolBarTarget } from '../shell/useToolBarChrome';
import { EDIT_TOOL_STRINGS } from '../shell/strings';
import { describeOptionBarTarget } from '../shell/ToolOptionBar';
import { useAbsentTargetText, type DescribeAbsent } from '../shell/useAbsentTargetText';
import { useLiveRevision } from '../shell/useLiveRevision';
import { initialTargetOf } from '../shell/tool-initial-target';
import { TOOL_ID } from '../shell/tools';
import { useToolKeydown } from '../shell/useToolKeydown';

import { END_CHILDREN_CHOICE, type EndChildrenChoice } from '../property/promoted-children-impact';

import { MergeOptionsDialog } from './MergeOptionsDialog';
import { NO_MERGE_LATER_NOTICE, type MergeLaterNotice } from './merge-later-anchors-notice';
import { MERGE_STRINGS } from './strings';
import {
  MERGE_FLOW,
  useMergeTool,
  type StartMergeProcess,
  type UseMergeTool,
} from './useMergeTool';

/** 選んだ地物の強調を描く所。ほかのツールと同じ 1 つを共有する。 */
export interface MergeDrawSink {
  drawHighlight(primitives: readonly DrawPrimitive[]): void;
}

export const NO_MERGE_DRAW_SINK: MergeDrawSink = {
  drawHighlight() {
  },
};

/**
 * 結合のダイアログの予告を作る関数。どれも、確定と同じ計算を呼び手が渡す。
 * `carryAcrossAbsence` は、存在しない期間の後の扱いの選択。選択を出していなければ渡さない。
 */
export interface MergeDialogNotices {
  /**
   * 選んだ上位領域が、より新しい年に存在しなくなるときの予告。無ければ null。結果地物が存在する
   * 期間だけで調べる。
   */
  readonly parentAbsenceNotice?:
    | ((parentId: FeatureId, targetIds: readonly FeatureId[], carryAcrossAbsence?: CarryAcrossAbsence) => string | null)
    | undefined;
  /**
   * 下位領域を全て失って消える上位領域と、再び現れる年の予告。`gainingParentId` は、結果地物を
   * 下位領域として得る既存の地物。
   */
  readonly emptiedNotice?:
    | ((
        targetIds: readonly FeatureId[],
        gainingParentId: FeatureId | undefined,
        carryAcrossAbsence?: CarryAcrossAbsence,
      ) => readonly string[])
    | undefined;
  /** `gainingParentId` が末端地物なら、確定が作り替える直轄領の見込み。作り替えないなら null。 */
  readonly directDomainPreview?:
    | ((targetIds: readonly FeatureId[], gainingParentId: FeatureId) => DirectDomainPreview | null)
    | undefined;
  /**
   * 合体した年より新しい年についての行（引き継ぐ変化と、消える歴史の錨）と、その年の形を
   * 作れないときの断り書き。
   */
  readonly laterNotice?:
    | ((targetIds: readonly FeatureId[], carryAcrossAbsence?: CarryAcrossAbsence) => MergeLaterNotice)
    | undefined;
  /** 途中で存在しなくなり、再び存在する地物の通知。空でなければ、その年からの扱いの選択を出す。 */
  readonly absenceCrossingNotice?: ((targetIds: readonly FeatureId[]) => readonly string[]) | undefined;
  /** 下位領域ごと終わる予定の結合対象の知らせ。空でなければ、下位領域の扱いの選択を出す。 */
  readonly endWithChildrenNotice?:
    | ((targetIds: readonly FeatureId[], carryAcrossAbsence?: CarryAcrossAbsence) => readonly string[])
    | undefined;
}

export interface MergeToolControllerProps<S> extends MergeDialogNotices {
  readonly store: StoreApi<SessionStore<S>>;
  /** 選んだまま、その年に存在しない地物の名前を引く。 */
  readonly describeAbsent?: DescribeAbsent<S> | undefined;
  /** 確定の手続きを始める（createLiveMergeBinding）。 */
  readonly startProcess: StartMergeProcess<S>;
  readonly ids: ShapeToolIdPorts;
  /** 元の頂点を結んだ国が使い回してよいかの判定（確定の時点で作る。省略時は常に使い回す）。 */
  readonly reusableVertex?: () => VertexReuseCheck;
  readonly neighbourBorders: (targetIds: readonly FeatureId[]) => NeighbourBorders;
  /** 見ている年に存在する地物。 */
  readonly resolveFeatures: ResolveFeatures;
  /**
   * 見ている年の、記録上の地物。渡すと、その年に存在しない集約地物も上位領域の候補になる。
   * 省略すると、存在する地物だけになる。
   */
  readonly resolveRecordedFeatures?: ResolveRecordedFeatures | undefined;
  /** 見ている年の頂点の表。 */
  readonly resolveStore: ResolveVertexStore;
  /** 合体する時点（見ている年）。 */
  readonly anchorTime: ResolveAnchorTime;
  /** ポインターの位置を、地図の座標に直す。 */
  readonly screenToWorld: ScreenToWorld;
  /** 押した所にいま描かれている面情報。 */
  readonly featureAtPoint: FeatureAtPoint;
  /** 選んだ地物の強調に使う形。 */
  readonly resolveShapes?: ResolveShapes | undefined;
  /** 強調を描く所。省略すると描かない。 */
  readonly drawSink?: MergeDrawSink | undefined;
  /** ホイールと左以外のボタンを地図へ渡す。 */
  readonly mapCameraInput?: MapCameraInput | undefined;
  /**
   * オプションバー。渡すと、選んでいる地物を対象の欄に出す（「◯◯ ほか 2 件」）。省略しても、
   * ツールは動く。
   */
  readonly optionBar?: OptionBarStore | undefined;
  /** ステータスバー。渡すと、地図で押した地物が対象から外れたことを知らせる。 */
  readonly statusMessages?: StatusMessageStore | undefined;
  /** 確定した後の処理（記録の入れ替えと、結果地物の選択）。 */
  readonly onCommitted: (result: ProcessResult<S>, snapshot: MergeProposal) => void;
  /** 記録する前に確認が要るなら、確認を出して真を返す（{@link useMergeTool}）。 */
  readonly askBeforeCommit?: ((result: ProcessResult<S>, commit: () => void) => boolean) | undefined;
  /** 重なりがあるときに、重なりの解決を開く。 */
  readonly onConflicts?:
    | ((result: ProcessResult<S>, proposal: EditProposal<MergeProposal>, resume: () => void) => void)
    | undefined;
  /**
   * 結合の途中か。真の間、呼び出し元はアプリ全体のショートカットを止める。止めないと、ダイアログの
   * 表示中に Ctrl+Z や Delete が背後で動く。選んでいる間も真。
   */
  readonly onDrawingChange?: ((drawing: boolean) => void) | undefined;
  /**
   * ダイアログが開いているか。`onDrawingChange` とは分けて知らせる。選んでいるだけなら Ctrl+S
   * などを通してよいが、ダイアログが開いている間は通してはいけない。
   */
  readonly onModalChange?: ((open: boolean) => void) | undefined;
  /**
   * 一覧で印を付けた地物。2 件以上あれば、それを結合の対象にする。省略すると、
   * 地図のクリックだけで選ぶ。
   */
  readonly markedFeatureIds?: readonly FeatureId[] | undefined;
}

export function MergeToolController<S>(props: MergeToolControllerProps<S>): JSX.Element | null {
  const {
    store,
    startProcess,
    ids,
    reusableVertex,
    neighbourBorders,
    resolveFeatures,
    resolveStore,
    anchorTime,
    screenToWorld,
    featureAtPoint,
    onConflicts,
  } = props;
  const mapCameraInput = props.mapCameraInput ?? NOOP_MAP_CAMERA_INPUT;
  const onCommitted = props.onCommitted;
  const resolveShapes = props.resolveShapes;
  const drawSink = props.drawSink ?? NO_MERGE_DRAW_SINK;

  const mode = useStore(store, (s) => s.mode);
  const activeTool = useStore(store, (s) => s.activeTool);
  // 見ている年か記録が変わると変わる値。確定できるかと、その理由を求め直すのに使う。
  // 引く関数の参照は変わらないので、値そのものを渡す。
  const liveRevision = useLiveRevision(store);

  // ［キャンセル］でツールを外す。外さないと、ツールバーでは選ばれたままに見え、同じボタンを
  // 押しても選択が外れるだけになる。Escape はここを通らず、1 回に 1 段だけ戻る
  // （`shell/escape-ladder.ts`）。
  //
  // 地物の選択には触らない。このツールは自分の `targetIds` だけを使い、選択を変えていない。
  const releaseToolOnCancel = useCallback(() => {
    store.getState().setActiveTool(null);
  }, [store]);

  const merge = useMergeTool<S>({
    refuseCommit: () => store.getState().refuseEditDuringLoad(),
    resolveFeatures,
    resolveRecordedFeatures: props.resolveRecordedFeatures,
    resolveStore,
    anchorTime,
    liveRevision,
    ids,
    ...(reusableVertex === undefined ? {} : { reusableVertex }),
    neighbourBorders,
    startProcess,
    onCommitted,
    onCancelled: releaseToolOnCancel,
    ...(props.askBeforeCommit ? { askBeforeCommit: props.askBeforeCommit } : {}),
    ...(onConflicts ? { onConflicts } : {}),
  });

  // ツールが選ばれるか外れたら、始めるか捨てる。
  const isMergeActive = mode === EDIT_MODE.Edit && activeTool === TOOL_ID.EditMerge;

  // 一覧の印を、結合の対象に引き継ぐ。印は一覧のものなので、読むだけで変えない。
  const markedIds = props.markedFeatureIds;
  const markedKey = markedIds === undefined ? '' : stringTupleKey(markedIds);
  const prevActiveRef = useRef<boolean>(false);
  /** 印から対象に入れた地物。印を外したときに対象から外すのは、これだけ。地図で押した地物は除く。 */
  const targetsFromMarksRef = useRef<ReadonlySet<FeatureId>>(new Set());
  useEffect(() => {
    const prev = prevActiveRef.current;
    if (isMergeActive === prev) return;
    prevActiveRef.current = isMergeActive;
    if (isMergeActive) {
      merge.start();
      targetsFromMarksRef.current = new Set();
      // 選んでいる面情報を、最初の対象にする。印が 2 件以上あれば、下で印の地物に入れ替える。
      const target = initialTargetOf(store.getState(), (id) => displayedFeatures(resolveFeatures()).find((f) => f.id === id));
      if (target !== null && (target.kind === FEATURE_KIND.Leaf || target.kind === FEATURE_KIND.Aggregate)) {
        merge.startWith(target.id);
      }
    } else {
      merge.resetForSwitch();
    }
    // 始めるのと捨てるのは、切り替わったときだけなので、依存はこれだけにする。
  }, [isMergeActive]);

  // 1 件では結合できないので、印が 2 件以上のときだけ引き継ぐ。2 件より減ったら、印から入れた
  // 対象のうち、印の無くなったものだけを外す。地図のクリックや選択から入った対象は残す。
  const mergeSetTargets = merge.setTargets;
  useEffect(() => {
    if (!isMergeActive) return;
    if (markedIds === undefined) return;
    if (markedIds.length >= 2) {
      targetsFromMarksRef.current = new Set(markedIds);
      mergeSetTargets(markedIds);
      return;
    }
    const fromMarks = targetsFromMarksRef.current;
    targetsFromMarksRef.current = new Set(markedIds.filter((id) => fromMarks.has(id)));
    const kept = merge.targetIds.filter((id) => !fromMarks.has(id) || markedIds.includes(id));
    if (kept.length < merge.targetIds.length) mergeSetTargets(kept);
    // markedKey は配列の同一性ではなく中身で見る（一覧は毎回新しい配列を作る）。
  }, [isMergeActive, markedKey]);

  // 結合の途中であることを知らせ、アプリ全体のショートカットを止める。
  useReportDrawing(
    props.onDrawingChange,
    merge.flow !== MERGE_FLOW.Idle && merge.targetIds.length > 0,
  );

  // ダイアログは別に知らせる。
  useReportModal(props.onModalChange, merge.flow === MERGE_FLOW.Choosing);

  // Escape とキーの処理。ダイアログか重なりの解決が開いている間は、そちらが Escape を受ける。
  // どちらも、選んだ地物を残して選択へ戻る。
  useToolKeydown({
    active:
      merge.flow !== MERGE_FLOW.Idle &&
      merge.flow !== MERGE_FLOW.Choosing &&
      merge.flow !== MERGE_FLOW.ConflictPaused,
    confirmOpen: null,
    escapeInEditable: false,
    onEscape: (e) => {
      // Escape キーを押すと、対象を 1 件以上選んでいればすべて外す。無ければ何もせず、アプリ全体の
      // 処理（`shell/escape-ladder.ts`）に任せる。このツールでは対象の集まりが作業の
      // 中身そのものなので、段階は 1 つだけになる。
      if (merge.targetIds.length > 0) {
        e.preventDefault();
        merge.clearTargets();
      }
      return;
    },
    deps: [merge.flow, merge.targetIds, merge.clearTargets],
  });

  // 選んだ地物の強調を描く。形は地物の id から作るので、深さや表示条件が変わって描かれなくなった
  // 地物でも、選んでいることが地図で分かる。対象が無い間は、年が変わっても描き直さない。
  // 描画先をほかのツールと共有しているので、描き直すと空で上書きしてしまう。
  const highlightRevision = merge.targetIds.length === 0 ? null : liveRevision;
  useEffect(() => {
    const targetShapes = resolveShapes === undefined ? [] : merge.targetIds.flatMap((id) => resolveShapes(id));
    drawSink.drawHighlight(buildMergeHighlight({ targetShapes }));
  }, [merge.targetIds, resolveShapes, drawSink, highlightRevision]);

  // オプションバーの対象の欄に、選んだ地物と件数を出す。このツールは選択（`activeFeature`）を
  // 使わないので、`ToolOptionBar` からは対象が分からない。「手順 n/2」も一緒に出す。
  //
  // - `claim` はしない。オプションバーが空に戻り、ツール名まで消える。
  // - 空へ戻すのは、effect の後片付けだけで行う。全部のツールが同時にマウントされているので、
  //   本体で空にすると、選ばれていないツールが、選ばれているツールの表示を消す。React は全部の
  //   後片付けを先に済ませるので、後片付けなら順序によらない。
  const optionBar = props.optionBar;
  const mergeArmed = merge.flow !== MERGE_FLOW.Idle;
  // `flow` はツールが外れてから 1 回遅れて変わるので、`activeTool` とも合わせて決める。
  // 合わせないと、外れたツールが次のツールの表示を上書きする。
  const mergeArmedHoldsBar = mergeArmed && isMergeActive;
  const mergeStage =
    merge.flow === MERGE_FLOW.Choosing ? MERGE_STRINGS.stage(2) : MERGE_STRINGS.stage(1);
  // 1 件目がその年に存在しないときは「（この年には存在しません）」と言う。
  const mergeAbsentText = useAbsentTargetText(store, props.describeAbsent, merge.targetIds[0] ?? null);
  const mergeTargetName = useMemo(
    () => describeMergeTargets(displayedFeatures(resolveFeatures()), merge.targetIds, mergeAbsentText),
    [resolveFeatures, merge.targetIds, mergeAbsentText, liveRevision],
  );
  useToolBarTarget({
    optionBar,
    active: mergeArmedHoldsBar,
    stage: mergeStage,
    targetName: mergeTargetName,
  });

  // 地図の左クリックで、その地物を対象に入れるか外す。
  //
  // 確定の欄は 176px でボタンは 2 つまでなので、［確定］と［キャンセル］だけを置き、ほかは設定の
  // 欄に出す。
  const mergeCommit = useMemo(
    () => [
      {
        id: 'confirm',
        testId: 'merge-confirm',
        label: MERGE_STRINGS.confirm,
        disabled: !merge.canConfirm,
        onClick: () => merge.confirm(),
      },
      {
        id: 'cancel',
        testId: 'merge-cancel',
        label: MERGE_STRINGS.cancel,
        onClick: () => merge.cancel(),
      },
    ],
    // 依存に `merge` を丸ごと入れると、描くたびに新しい関数になり、オプションバーを毎回書き換える。
    [merge.canConfirm, merge.confirm, merge.cancel],
  );
  const mergeExtras = useMemo(
    () => (
      <button
        type="button"
        data-testid="merge-clear"
        disabled={merge.targetIds.length === 0}
        onClick={() => merge.clearTargets()}
      >
        {MERGE_STRINGS.clear}
      </button>
    ),
    [merge.targetIds, merge.clearTargets],
  );
  useToolBarChrome({
    optionBar,
    active: mergeArmedHoldsBar,
    slotId: 'merge',
    nextStep: merge.message ?? merge.guide,
    nextStepIsRefusal: merge.message !== null,
    commit: mergeCommit,
    extras: mergeExtras,
  });

  const statusMessages = props.statusMessages;
  const onMapPointerDown = useCallback(
    (e: { clientX: number; clientY: number; button?: number }) => {
      if (e.button !== undefined && e.button !== 0) return;
      const world = screenToWorld(e.clientX, e.clientY);
      const fid = featureAtPoint(world);
      if (fid === null) return;
      // 選んだ国の別の所を押しても外れる。気づけるように、外れたことを知らせる。
      const feature = resolveFeatures().find((f) => f.id === fid);
      const name = feature === undefined ? String(fid) : featureDisplayName(feature);
      // ツールを選ぶ前から選んでいた地物は、もう 1 度クリックする人がいるので外さない。
      if (fid === merge.initialTargetId) {
        statusMessages?.notice(MERGE_STRINGS.targetKept(name));
        return;
      }
      if (merge.targetIds.includes(fid)) {
        statusMessages?.notice(MERGE_STRINGS.targetRemoved(name));
      } else if (statusMessages?.get()?.text === MERGE_STRINGS.targetRemoved(name)) {
        statusMessages.notice(MERGE_STRINGS.targetAdded(name));
      }
      targetsFromMarksRef.current = new Set([...targetsFromMarksRef.current].filter((id) => id !== fid));
      merge.toggleTarget(fid);
    },
    [merge, screenToWorld, featureAtPoint, resolveFeatures, statusMessages],
  );

  // ホイールと左以外のボタンは地図へ渡す。左ボタンは、ツールの入力。
  const {
    onMapWheel,
    onMapCameraPointerDown,
    onMapCameraPointerMove,
    onMapCameraPointerUp,
    onMapCameraPointerCancel,
  } = useToolCameraPassthrough(mapCameraInput);

  if (merge.flow === MERGE_FLOW.Idle) return null;

  return (
    <div className="merge-tool" data-testid="merge-tool" data-flow={merge.flow}>
      {/* 地図の入力を受ける透明な層。ダイアログが開いている間は外し、ダイアログの背景だけが入力を
         受ける。 */}
      {merge.flow !== MERGE_FLOW.Choosing && (
        <ToolInputBridge
          className="merge-tool__input"
          testId="merge-input-layer"
          onMapPointerDown={onMapPointerDown}
          onMapWheel={onMapWheel}
          onMapCameraPointerDown={onMapCameraPointerDown}
          onMapCameraPointerMove={onMapCameraPointerMove}
          onMapCameraPointerUp={onMapCameraPointerUp}
          onMapCameraPointerCancel={onMapCameraPointerCancel}
        />
      )}

      {/* 上位領域とプロパティを選ぶダイアログ。［結合を実行］で確定する。 */}
      {merge.flow === MERGE_FLOW.Choosing && (
        <ChoosingDialog merge={merge} at={anchorTime()} notices={props} historyStore={store} />
      )}

      {/* 案内と断りはオプションバーに出す。ここは E2E が読むための写しで、画面には出ない。 */}
      <span data-testid="merge-guide" hidden>
        {merge.guide}
      </span>
      {merge.message !== null && (
        <span data-testid="merge-message" hidden>
          {merge.message}
        </span>
      )}

      {/* 選んだ件数。E2E が読むためのもので、画面には出ない。 */}
      <span data-testid="merge-target-count" hidden>
        {merge.targetIds.length}
      </span>
    </div>
  );
}

/**
 * 結合のダイアログ。存在しない期間の後の扱いと、下位領域を終わらせるかの選択を持ち、選んだ扱いで
 * 確定したときの予告を渡す。開くたびに作り直すため、選択の初期値は既定値（再び存在する年からは元の
 * 地物、下位領域は残す）か、持ち越した選択になる。
 */
function ChoosingDialog({
  merge,
  at,
  notices,
  historyStore,
}: {
  readonly merge: UseMergeTool;
  readonly at: TimePoint;
  readonly notices: MergeDialogNotices;
  readonly historyStore: object;
}): JSX.Element {
  const { targetIds, confirmWith } = merge;
  const { absenceCrossingNotice, endWithChildrenNotice, laterNotice, emptiedNotice, directDomainPreview, parentAbsenceNotice } = notices;
  const [chosen, setChosen] = useState<CarryAcrossAbsence>(
    merge.carriedChoice?.carryAcrossAbsence ?? CARRY_ACROSS_ABSENCE.Stop,
  );
  const crossingLines = useMemo(() => absenceCrossingNotice?.(targetIds) ?? [], [absenceCrossingNotice, targetIds]);
  const carry = crossingLines.length > 0 ? chosen : undefined;
  const [endChildren, setEndChildren] = useState<EndChildrenChoice>(
    merge.carriedChoice?.endWithChildren === true ? END_CHILDREN_CHOICE.Together : END_CHILDREN_CHOICE.Keep,
  );
  const endChildrenLines = useMemo(
    () => endWithChildrenNotice?.(targetIds, carry) ?? [],
    [endWithChildrenNotice, targetIds, carry],
  );
  const { refusal, inheritedLines, laterAnchorLines } = useMemo<MergeLaterNotice>(
    () => laterNotice?.(targetIds, carry) ?? NO_MERGE_LATER_NOTICE,
    [laterNotice, targetIds, carry],
  );
  const emptiedLinesOf = useMemo(
    () =>
      emptiedNotice === undefined
        ? undefined
        : (gainingParentId: FeatureId | undefined) => emptiedNotice(targetIds, gainingParentId, carry),
    [emptiedNotice, targetIds, carry],
  );
  const directDomainPreviewOf = useMemo(
    () =>
      directDomainPreview === undefined
        ? undefined
        : (gainingParentId: FeatureId) => directDomainPreview(targetIds, gainingParentId),
    [directDomainPreview, targetIds],
  );
  return (
    <MergeOptionsDialog
      historyStore={historyStore}
      historyTargets={targetIds}
      at={at}
      parentCandidates={merge.parentCandidates}
      parentTree={merge.parentTree}
      propertyCandidates={merge.propertyCandidates}
      buildNewProperties={merge.buildNewProperties}
      {...(parentAbsenceNotice === undefined
        ? {}
        : { parentAbsenceNotice: (parentId: FeatureId) => parentAbsenceNotice(parentId, targetIds, carry) })}
      {...(emptiedLinesOf === undefined ? {} : { emptiedNotice: emptiedLinesOf })}
      {...(directDomainPreviewOf === undefined ? {} : { directDomainPreview: directDomainPreviewOf })}
      absenceChoice={{ lines: crossingLines, value: chosen, onChange: setChosen }}
      endChildrenChoice={{ lines: endChildrenLines, value: endChildren, onChange: setEndChildren }}
      refusal={refusal}
      inheritedLines={inheritedLines}
      laterAnchorLines={laterAnchorLines}
      carried={merge.carriedChoice}
      onConfirm={(parentDecision, propertyDecision, options) =>
        confirmWith(parentDecision, propertyDecision, {
          ...options,
          ...(carry === undefined ? {} : { carryAcrossAbsence: carry }),
          ...(endChildrenLines.length === 0 ? {} : { endWithChildren: endChildren === END_CHILDREN_CHOICE.Together }),
        })
      }
      onCancel={merge.cancelChoose}
    />
  );
}

/**
 * オプションバーの対象の欄に出す文（「アアウェン州（末端地物・州） ほか 2 件」）。
 * 1 件なら名前だけ。書き方は {@link describeOptionBarTarget} と同じ。0 件か、1 件目がその年に
 * 存在しなければ null。内部の id は出さない。
 */
function describeMergeTargets(
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  absentFirst: string | null,
): string | null {
  const first = targetIds[0];
  // まだ何も掴んでいなくても、選んだままの地物がその年に存在しないなら、そう言う。
  if (first === undefined) return absentFirst;
  const feature = features.find((f) => f.id === first);
  if (feature === undefined && absentFirst === null) return null;
  const firstName = feature === undefined ? (absentFirst ?? '') : describeOptionBarTarget(feature);
  const rest = targetIds.length - 1;
  return rest === 0 ? firstName : EDIT_TOOL_STRINGS.targetWithMore(firstName, rest);
}

