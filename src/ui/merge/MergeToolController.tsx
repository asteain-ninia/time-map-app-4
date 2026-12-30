// U30 — the merge-tool (合体 / 結合) INTEGRATION component (FR-50 / FR-52 / FR-94,
// 教訓 5.2 / 5.7 / 5.11 / 5.14).
//
// This is the layer-crossing wiring the spec's 実装方針 demands and the integration
// lens flagged as MISSING for merge: the pure {@link useMergeTool} hook + the whole
// src/domain/merge core (buildMergeProposal / MergeProposal / precondition / decision /
// command) were unit-tested but UNREACHABLE — the 結合 toolbar tool armed (aria-pressed
// toggled) yet performed NO action because no UI consumed the domain logic (bughunt3:
// merge-no-reduction — clicking two adjacent split-siblings left the feature count
// unchanged). This component is that call site. It binds to the single-truth session
// store (U16), and:
//   - arms / discards a merge session from the toolbar tool + mode (教訓 5.2 全経路):
//     selecting `edit.merge` in 編集モード starts; leaving the tool / mode funnels through
//     `resetForSwitch` so no transient target set leaks;
//   - turns map-input LEFT clicks into target toggles (featureAtPoint → toggleTarget),
//     reusing the SAME drawn-area hit-test the renderer / main hit-test / 所属変更 use
//     (単一真実源, 教訓 5.29);
//   - wires the confirm trigger to the hook (教訓 5.7); 確定 assembles the proposal
//     (buildMergeProposal) and runs U13 (FR-94);
//   - wires Escape→cancel (FR-78);
//   - forwards the camera-only raw events (wheel + non-left pointer) to the live map
//     dispatcher so pan / zoom keep working while selecting (mirrors the knife bridge).
//
// The component holds NO domain truth and writes the store ONLY through the
// host-supplied `onCommitted` (教訓 5.22 確定までの非破壊 / 単一の真実源).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ToolInputBridge, useToolCameraPassthrough } from '../shell/ToolInputBridge';
import {
  NOOP_COMMITTED,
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

// --- Injected ports (the layer-crossing contracts; 教訓 5.33) ----------------

/**
 * The render sink the merge target-highlight primitives are pushed into (U17). Mirrors the
 * knife `KnifeDrawSink` — the host shares the single tool-overlay slot (merge / knife /
 * reparent are mutually exclusive, so only one feeds it at a time).
 */
export interface MergeDrawSink {
  drawHighlight(primitives: readonly DrawPrimitive[]): void;
}

/** A no-op draw sink (for hosts / tests that have not mounted a renderer yet). */
export const NO_MERGE_DRAW_SINK: MergeDrawSink = {
  drawHighlight() {
    /* nothing to draw into yet */
  },
};

/**
 * 結合のダイアログの予告を作る口（どれも、数え方は確定と同じ。ホストが渡す）。`carryAcrossAbsence` は存在しない期間の後の扱いの
 * 選択で、選択を出していなければ渡さない。
 */
export interface MergeDialogNotices {
  /**
   * 選んだ上位領域が後の年に居なくなるときの予告の文（B146）。居なくならなければ null。`targetIds` は結ぶ対象で、
   * 結んでできる地物が居る区間だけで数える。年の計算は確定と同じ（ホストが渡す）。
   */
  readonly parentAbsenceNotice?:
    | ((parentId: FeatureId, targetIds: readonly FeatureId[], carryAcrossAbsence?: CarryAcrossAbsence) => string | null)
    | undefined;
  /**
   * 結ぶ対象を失って自動で消える上位領域と、それが再び現れる年の予告の文（所属変更の板と同じ 2 文）。
   * `gainingParentId` は結果の地物を下位領域に得る既にある地物。年の計算は確定と同じ（ホストが渡す）。
   */
  readonly emptiedNotice?:
    | ((
        targetIds: readonly FeatureId[],
        gainingParentId: FeatureId | undefined,
        carryAcrossAbsence?: CarryAcrossAbsence,
      ) => readonly string[])
    | undefined;
  /**
   * 結果地物を下位領域に得る既にある地物 `gainingParentId` が形を持つ末端地物なら、確定がそれを集約地物と直轄領に
   * 作り替える見込み（B249。所属変更の板と同じ判定。`merge-direct-domain-notice.ts`）。作り替えないなら null。
   * 数え方は確定と同じ（ホストが渡す）。板はこれで予告の文と直轄領の名前の欄を出す。
   */
  readonly directDomainPreview?:
    | ((targetIds: readonly FeatureId[], gainingParentId: FeatureId) => DirectDomainPreview | null)
    | undefined;
  /**
   * 結合した年より新しい年についての行（結果地物が引き継ぐ変化と、結合で消える地物の後の年の錨。B218）と、その年に合わせた
   * 形を作れないときの断り。数え方は確定と同じ（ホストが渡す）。
   */
  readonly laterNotice?:
    | ((targetIds: readonly FeatureId[], carryAcrossAbsence?: CarryAcrossAbsence) => MergeLaterNotice)
    | undefined;
  /**
   * 途中で存在しなくなって再び存在する結合対象の知らせ（B389・B558）。空でなければ、再び存在する年からの扱いの選択を出す。
   */
  readonly absenceCrossingNotice?: ((targetIds: readonly FeatureId[]) => readonly string[]) | undefined;
  /** 下位領域ごと終わる予定の結合対象の知らせ（B730）。空でなければ、下位領域の扱いの選択を出す。 */
  readonly endWithChildrenNotice?:
    | ((targetIds: readonly FeatureId[], carryAcrossAbsence?: CarryAcrossAbsence) => readonly string[])
    | undefined;
}

export interface MergeToolControllerProps<S> extends MergeDialogNotices {
  readonly store: StoreApi<SessionStore<S>>;
  /** 選んだまま存在しない年の地物の名前を引く口（B158。上の帯の `describeAbsent` と同じもの）。 */
  readonly describeAbsent?: DescribeAbsent<S> | undefined;
  /** U13 process-start adapter (host-bound; createLiveMergeBinding). */
  readonly startProcess: StartMergeProcess<S>;
  /** Injected id minting (NFR 5.8; shared minter so ids never collide). */
  readonly ids: ShapeToolIdPorts;
  /** 元の頂点を結んだ国が使い回してよいかの判定（確定の時点で作る。省略時は常に使い回す）。 */
  readonly reusableVertex?: () => VertexReuseCheck;
  /** `useMergeTool` の同じ名前の口。 */
  readonly neighbourBorders: (targetIds: readonly FeatureId[]) => NeighbourBorders;
  /** The features effective at the merge anchor time (live-lookup). */
  readonly resolveFeatures: ResolveFeatures;
  /**
   * その年の時点での記録上の地物（live-lookup の `recordedFeaturesAt`）。渡すと、その年に存在しない集約地物が、
   * 結果地物の置き場の候補に注記付きで表示され、選んで確定できる（問 2 の段 Q2-11a）。渡さないホスト（単体テスト
   * 環境）では、候補は存在する地物だけになる。
   */
  readonly resolveRecordedFeatures?: ResolveRecordedFeatures | undefined;
  /** The vertex store effective at the merge anchor time (live-lookup). */
  readonly resolveStore: ResolveVertexStore;
  /** The anchor time the merge confirms at (UI 文脈優先). */
  readonly anchorTime: ResolveAnchorTime;
  /** Pointer client-coords → world (U17). */
  readonly screenToWorld: ScreenToWorld;
  /** 押した所にいま描かれている面情報（要件定義書の原則 11。ホストの `drawnAreaAt`）。 */
  readonly featureAtPoint: FeatureAtPoint;
  /** 対象の地図の強調に使う形（HB3-15(c)）。 */
  readonly resolveShapes?: ResolveShapes | undefined;
  /** The merge target-highlight render sink (U17, HB3-15(c)). Defaults to a no-op. */
  readonly drawSink?: MergeDrawSink | undefined;
  /** Forward camera-only events (wheel + non-left pointer) to the live dispatcher. */
  readonly mapCameraInput?: MapCameraInput | undefined;
  /**
   * オプションバー（設計書 §C.4）。渡すと、いま選んでいる結合対象を **対象欄へ押し込む**
   * （1 件なら名前だけ、2 件以上なら「◯◯ ほか 2 件」）。渡さなくても道具は動く
   * （帯が出ないだけ）ので任意 ―― 帯を持たない単体テストや、まだ帯を結線していない
   * 合成ルートのため。
   *
   * 帯を **持つ** のは `ToolOptionBar`（道具名・設定・確定はあちら）で、ここは対象欄
   * だけを押し込む。詳しくは下の押し込み effect の注記。
   */
  readonly optionBar?: OptionBarStore | undefined;
  /** ステータスバー。渡すと、地図で押した地物が対象から外れたことを知らせる（B638）。 */
  readonly statusMessages?: StatusMessageStore | undefined;
  /** Host commit handler (教訓 5.11): swap state + re-resolve selection to the result. */
  readonly onCommitted?: ((result: ProcessResult<S>, snapshot: MergeProposal) => void) | undefined;
  /** 記録する前に確認が要るなら、確認を出して真を返す（{@link useMergeTool}）。 */
  readonly askBeforeCommit?: ((result: ProcessResult<S>, commit: () => void) => boolean) | undefined;
  /** Host conflict handler (FR-62): open the conflict-resolution flow. */
  readonly onConflicts?:
    | ((result: ProcessResult<S>, proposal: EditProposal<MergeProposal>, resume: () => void) => void)
    | undefined;
  /**
   * Report whether a merge session is in progress (bughunt-review). The host raises
   * the global-shortcut suspension while this is true so a stray global Ctrl+Z /
   * Delete cannot leak THROUGH the FR-52 MergeOptionsDialog (Choosing) to a domain op:
   * that dialog handles only Esc via React onKeyDown, which a native window listener
   * ignores — the exact modal-passthrough the e63c8b9 fix blocks for Add / Knife but
   * MISSED here. Suspending across the WHOLE non-Idle merge flow (mirrors Add / Knife)
   * also covers the SELECTING phase. Fires `true` whenever the flow is past Idle,
   * `false` on return to Idle (cancel / commit / mode-switch).
   */
  readonly onDrawingChange?: ((drawing: boolean) => void) | undefined;
  /**
   * **本物のモーダルが開いた／閉じた**ことを報せる口（増分 5 の手直し A4 / GPT #5）。
   *
   * `onDrawingChange`（＝下書きを持っている）と **分けて**報せる。両者は鍵盤の持ち主として
   * 意味が違う ―― 下書きを持っているだけなら保存（Ctrl+S）は通してよいが、**モーダルが
   * 開いているあいだは通してはいけない**（確認の背後で保存が走ると、何に対して答えたのか
   * 分からなくなる）。旧版は「対象を持っている」という理由だけで下書き扱いにしていたので、
   * 継承先の選択や素性の入力の途中で Ctrl+S / Ctrl+Shift+S / Ctrl+N / Ctrl+O が
   * **背後で走った**。
   */
  readonly onModalChange?: ((open: boolean) => void) | undefined;
  /**
   * 一覧で印を付けた地物（`markedFeatures`。増分 7 の手直し F）。**2 件以上あるときはそれが
   * 対象になる** ―― 所属変更と同じ入口を使う結合ツールにも利用できる。渡さないホストでは
   * 従来どおり地図のクリックだけで対象を選択する。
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
  const onCommitted = props.onCommitted ?? NOOP_COMMITTED;
  const resolveShapes = props.resolveShapes;
  const drawSink = props.drawSink ?? NO_MERGE_DRAW_SINK;

  const mode = useStore(store, (s) => s.mode);
  const activeTool = useStore(store, (s) => s.activeTool);
  // **時刻と記録の代**（B135）。対象を選んだあとで時間を動かしたり、確定で記録が変わったり
  // したときに、確定の可否とその理由を取り直す。資源の口（`resolveFeatures` など）は関数で、
  // 同一性では変化が伝わらないので、変わる値そのものを道具へ渡す。
  const liveRevision = useLiveRevision(store);

  // W3-AB — CANCEL = leave the tool (Escape / キャンセル). Merge was one of the two tools
  // W3-B's「cancel → 同一ボタン再アーム」対称化 never reached: its cancel only reset the
  // session, leaving `activeTool` = EditMerge (toolbar `aria-pressed=true`) with no session,
  // so pressing the SAME button again ran the store's press-toggle (tool → null) and nothing
  // happened — a dead button until the user detoured through another tool. Releasing
  // `activeTool` here keeps the toolbar's pressed state and the session's armed state ONE
  // truth (教訓 5.2 全経路で破棄 + 単一の真実源). Same規約 as knife / drill / ring-edit.
  //
  // **これは［キャンセル］を押されたときの経路だけである**（増分 5 の手直し B1）――
  // ボタンとして「やめる」を押したのは「この作業をやめる」という意思表示だから道具ごと
  // 降りてよい。**Escape はここを通らない**: Escape は 1 回で 1 段だけ戻る階段で、道具を
  // 降りるのは大域の `shell/escape-ladder.ts` の持ち場である（設計書 §D.4）。
  //
  // **`clearSelection()` はもう呼ばない**（GPT #8）。結ぶ道具は自前の `targetIds` だけを
  // 持ち、セッションの `activeFeature` は **1 度も書いていない** ―― それなのに取りやめの
  // たびに選択を空にしていたので、**道具が掴んだのではない元からの選択まで巻き添えで
  // 消えて**いた。道具が触っていないものは道具が片付けない。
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

  // --- 教訓 5.2 全経路で破棄: the merge tool is "active" iff edit.merge is the tool in
  // 編集モード. When that CHANGES, funnel through start / resetForSwitch so no transient
  // target set leaks across the transition. One effect keyed on the boolean.
  const isMergeActive = mode === EDIT_MODE.Edit && activeTool === TOOL_ID.EditMerge;

  // --- 一覧の印を対象として引き継ぐ（増分 7 の手直し F）------------------------
  //
  // 所属変更・まとめて種別と同じで、**印は「まとめて片付ける相手」の 1 つの集合**である。
  // 結ぶ道具だけが読んでいなかったので、一覧で 2 件に印を付けてから結ぶ道具を構えても、
  // もう 1 度地図で 2 件を拾い直す必要があった。印は道具のものではないので、道具は
  // 読むだけで触らない（消すのは一覧の側と、確定したとき）。
  const markedIds = props.markedFeatureIds;
  const markedKey = markedIds === undefined ? '' : stringTupleKey(markedIds);
  const prevActiveRef = useRef<boolean>(false);
  /** 一覧の印から対象に入れた地物。印を外したときに対象から外すのは、これだけ。地図で押した地物は抜く。 */
  const targetsFromMarksRef = useRef<ReadonlySet<FeatureId>>(new Set());
  useEffect(() => {
    const prev = prevActiveRef.current;
    if (isMergeActive === prev) return;
    prevActiveRef.current = isMergeActive;
    if (isMergeActive) {
      merge.start();
      targetsFromMarksRef.current = new Set();
      // 選択している面情報を 1 つ目の対象にする（B590）。印が 2 件以上あれば、下で印の地物に入れ替わる。
      const target = initialTargetOf(store.getState(), (id) => displayedFeatures(resolveFeatures()).find((f) => f.id === id));
      if (target !== null && (target.kind === FEATURE_KIND.Leaf || target.kind === FEATURE_KIND.Aggregate)) {
        merge.startWith(target.id);
      }
    } else {
      merge.resetForSwitch();
    }
    // Key on the active boolean only (start/reset fire exactly on a transition).
  }, [isMergeActive]);

  // 印が 2 件以上あるときだけ引き継ぐ（1 件では結べないので、地図で拾う従来の手順を
  // 邪魔しない）。印が 1 件か 0 件に減ったら、印から入れた対象のうち、印の無くなった地物だけを外す
  // （B972）。地図のクリックや選択から入った対象は残す。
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

  // --- bughunt-review: report the in-progress merge to the host so it suspends the
  // GLOBAL shortcut dispatcher while this session owns the keyboard. The FR-52
  // MergeOptionsDialog (Choosing) handles only Esc via React onKeyDown, so a native
  // window-level Ctrl+Z / Delete would otherwise fire EditUndo / EditDelete straight
  // THROUGH the open dialog (the e63c8b9 modal-passthrough fix missed merge). The host
  // derives shortcutsSuspended = modalOpen || toolDrawing (単一真実源 教訓 5.29); the
  // merge flow is that single truth and we only mirror it up. Suspending across the
  // WHOLE non-Idle flow matches Add / Knife and also covers SELECTING.
  useReportDrawing(
    props.onDrawingChange,
    merge.flow !== MERGE_FLOW.Idle && merge.targetIds.length > 0,
  );

  // **モーダルは別に報せる**（増分 5 の手直し A4）。FR-52 の選択板（`MergeOptionsDialog`）は
  // Escape / Tab しか自分では受けない本物のモーダルである。
  useReportModal(props.onModalChange, merge.flow === MERGE_FLOW.Choosing);

  // --- Keyboard: Escape→cancel (FR-78). Active while a session runs, EXCEPT while a modal
  // owns Esc: the FR-52 options dialog (Choosing) and the conflict dialog (ConflictPaused).
  // Both step back to selecting with the targets kept, not abandoning the whole session.
  useToolKeydown({
    active:
      merge.flow !== MERGE_FLOW.Idle &&
      merge.flow !== MERGE_FLOW.Choosing &&
      merge.flow !== MERGE_FLOW.ConflictPaused,
    confirmOpen: null,
    escapeInEditable: false,
    onEscape: (e) => {
      // --- Esc の階段（設計書 §D.4 / 増分 5 の手直し B1）--------------------
      //
      // **結ぶ道具の段は 1 つだけである。** ほかの 4 つは「下書き」と「対象」が別物
      // （分断線と切る面、輪郭と面…）だが、結ぶ道具は **対象の集合そのものが下書き**
      // でもある ―― 押していった地物の並びが、そのまま確定する中身になる。だから
      // 「点列を捨てる」と「対象を離す」を分けようがなく、1 段で全部外す。
      //
      //   1. 対象を 1 件以上掴んでいる → **全部外す**（道具は持ったまま選び直しへ）
      //   2. 1 件も無い → **何もせず大域の階段へ譲る**（preventDefault もしない）
      //
      // 2 で止めないのが肝である ―― 大域の `shell/escape-ladder.ts` が「頂点を外す →
      // 地物の選択を外す → 道具を『選ぶ』へ戻す」を順にやる。2 の局面では
      // `onDrawingChange` も false を報せているので、名乗りと段が食い違わない。
      if (merge.targetIds.length > 0) {
        e.preventDefault();
        merge.clearTargets();
      }
      return;
    },
    deps: [merge.flow, merge.targetIds, merge.clearTargets],
  });

  // --- HB3-15(c): feed the target highlight to the render sink on every selection change.
  // 形は選んだ地物の id から作る（ホストの `featureShapesAt`。集約地物なら、その下の末端地物の全部）ので、選んだ後に
  // 深さや表示条件が変わって描かれなくなった地物でも、何を選んでいるかが地図で分かる。An idle / empty selection
  // builds `[]` so the highlight vanishes on every reset path (教訓 5.2 / 5.18) with no
  // clearing code. targetIds + the live revision are the reactive drivers; anchorTime/domain
  // are read at call time inside resolveShapes (教訓 5.6). 対象を持っていない間は年が動いても
  // 描き直さない（描く先はほかの道具と 1 つを共有しているので、空で上書きしてしまう）。
  const highlightRevision = merge.targetIds.length === 0 ? null : liveRevision;
  useEffect(() => {
    const targetShapes = resolveShapes === undefined ? [] : merge.targetIds.flatMap((id) => resolveShapes(id));
    drawSink.drawHighlight(buildMergeHighlight({ targetShapes }));
  }, [merge.targetIds, resolveShapes, drawSink, highlightRevision]);

  // --- オプションバーの対象欄（設計書 §C.4）------------------------------------
  //
  // **なぜこの道具が自分で押し込むのか**: 結合は `targetIds` という自前の選択（複数）を
  // 持ち、セッションストアの `activeFeature` を書かない。だから帯を持っている
  // `ToolOptionBar` からは「いま何を相手にしているか」が見えず、実機では「結ぶ」を
  // 構えているあいだ対象欄が「（未選択）」のままだった。`ToolOptionBar` は
  // この道具（と「所属」）については対象を押し込まない約束なので、ここが唯一の押し込み手。
  //
  // **`claim` はしない**。帯の持ち主は `ToolOptionBar` のままで、道具名「∪ 結ぶ」も
  // あちらが押し込んでいる。押し込みの API は持ち主を見ない規約なので、持たずに押し込める
  // （`option-bar.ts` の `claim` 注記 3）。ここで `claim` すると帯が空へ戻り、道具名まで
  // 消えてしまう。
  //
  // **何件選んだかを出す**のがこの道具の肝である（1 件なら名前だけ、2 件以上なら
  // 「◯◯ ほか 2 件」）。件数が読めないと、結合してから「1 つ入れ忘れていた」に気づく。
  //
  // **消す経路**（選択を外す・道具を降りる・モードを離れる・確定して選び直しへ戻る）は
  // **後片付け関数 1 本**に寄せる（増分 5 の手直し B3。`useToolBarChrome` が同じ理由で
  // そうしている＝教訓 5.68）。5 つの道具のコントローラは全部が同時にマウントされている
  // ので、effect の本体に「構えていないなら空へ」と書くと **構えていない道具が構えている
  // 道具の押し込みを踏み消す**（木の順に走るので、あとに置かれた道具ほど強い、という
  // 不条理な依存が生まれる）。React は 1 つのコミットの中で「全部の後片付け → 全部の
  // 再実行」の順に走らせるので、後片付けへ置けば木の位置に関わらず「前の道具が空へ戻す →
  // 次の道具が押し込む」になる。旧版の「自分が押し込んだ印」方式は、いま帯を持っている
  // のが誰かを知らないので踏み消しの半分しか塞げていなかった。
  //
  // **段階表示**（「手順 n/2」）も一緒に押し込む（設計書 §C.4 / バグ狩り #9）。
  const optionBar = props.optionBar;
  const mergeArmed = merge.flow !== MERGE_FLOW.Idle;
  // **帯へ押し込む条件は「店の真実（いま構えている道具）」と AND する**（手直し 3 回目）。
  // 道具の `flow` は自分の state なので、`activeTool` が外れてから畳まれるまで **1 コミット
  // 遅れる**。その 1 コミットのあいだに押し直すと、**降りたばかりの道具が次の持ち主の
  // 中身を自分のもので上書きする**（実測: 分ける → 選ぶ で対象欄が「手順 1/4（選んで
  // いません）」になり、そのあと空で固まった）。押し込みは店が「いまこの道具」と
  // 言っているあいだだけにする。
  const mergeArmedHoldsBar = mergeArmed && isMergeActive;
  const mergeStage =
    merge.flow === MERGE_FLOW.Choosing ? MERGE_STRINGS.stage(2) : MERGE_STRINGS.stage(1);
  // 1 件目がその年に存在しないときは、上の帯と同じく「（この年には存在しません）」と言う（B158）。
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

  // --- Map-input handler: a LEFT click resolves the feature under it and toggles it
  // into / out of the target set. The overlay never steals other input — the input
  // layer sits above the map and forwards here only while a merge session runs.
  // --- 案内・断り・確定の列をオプションバーへ（増分 5d / 設計書 §C.4 / E-2 / N-27）---
  //
  // 確定欄は 176px ＝ U-8 の下限（幅 60px）で 2 つが限度なので、［確定］［キャンセル］だけを
  // 置き、残りは設定欄へ差し込む（増分 3 の `add-undo` と同じ形）。**testid は 1 つも
  // 変えていない**（T-1: 役割で維持する。置き場が移っただけ）。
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
    // **同一性を安定させる**（増分 5 の手直し B3 の注記 7）。依存に道具の戻り値を
    // 丸ごと入れると **毎レンダー新しい配列と新しい関数**になり、帯への押し込みが
    // 毎回走る（`setCommit` は `onClick` を同一性で見るので常に「違う」になる）。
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
      // 選んだ国の別の所を押しても外れる（B638）。気づけるように、外れたことを知らせる。
      const feature = resolveFeatures().find((f) => f.id === fid);
      const name = feature === undefined ? String(fid) : featureDisplayName(feature);
      // ツールを選ぶ前から選択していた地物は、もう 1 度クリックする人がいるので外さない（B590）。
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

  // カメラの素通し（車輪と左以外のポインタ。左ボタンは道具の入力）。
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
      {/* The transparent map-input bridge mounted while SELECTING (教訓 5.14): forwards
          LEFT clicks to the hook (target toggle) AND camera-only events to the live
          dispatcher (pan / zoom keep working). It is dropped while the FR-52 options
          dialog is open (Choosing) so the dialog's backdrop is the only input layer. */}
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

      {/* FR-52 options dialog: choose the result's 上位領域 + プロパティ source before the
          merge proposal is built. 確定 (merge-confirm) opens it; its 結合を実行 applies the
          chosen ParentDecision / PropertyDecision via confirmWith (教訓 5.7 完了トリガー). */}
      {merge.flow === MERGE_FLOW.Choosing && (
        <ChoosingDialog merge={merge} at={anchorTime()} notices={props} />
      )}

      {/* 案内と断りは **オプションバーの「次の一手」** が本文を出す（増分 5d /
          設計書 §C.4）。ここに残すのは観測のミラーで、地図の上には描かない。 */}
      <span data-testid="merge-guide" hidden>
        {merge.guide}
      </span>
      {merge.message !== null && (
        <span data-testid="merge-message" hidden>
          {merge.message}
        </span>
      )}

      {/* **確定の列はここには無い**（増分 5d）。オプションバーの確定欄 176px へ移した
          （設計書 §C.4 / E-2 / N-27）。地図に重ならないので K-2 の事故が構造的に
          起こり得ない。残っているのは観測だけである。 */}
      <span data-testid="merge-target-count" hidden>
        {merge.targetIds.length}
      </span>
    </div>
  );
}

/**
 * 開いている間の結合のダイアログ。存在しない期間の後の扱いの選択（B389・B558）と下位領域の終了の選択（B730）を持ち、選んだ扱いで確定したときの予告を渡す。
 * 開くたびに作り直すので、選択は初めの値（再び存在する年からは元の地物、下位領域は残す）か、持ち越した選択（B491）から始まる。
 */
function ChoosingDialog({
  merge,
  at,
  notices,
}: {
  readonly merge: UseMergeTool;
  readonly at: TimePoint;
  readonly notices: MergeDialogNotices;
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
      at={at}
      parentCandidates={merge.parentCandidates}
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
 * 帯の対象欄に出す説明。**複数を相手にする道具**なので、1 件目の説明のうしろに残りの
 * 件数を添える（「アアウェン州（末端地物・州） ほか 2 件」）。1 件のときは名前だけ
 * （「ほか 0 件」は読み手を戸惑わせる）。
 *
 * 1 件目の書式は `ToolOptionBar` が公開している {@link describeOptionBarTarget}
 * （「名前（種類・種別ラベル）」）をそのまま使う ―― 対象欄の書き方と種類の日本語は
 * 1 か所に置き、道具ごとに写像表を作り直さない（教訓 5.29）。
 *
 * 0 件、または 1 件目がその年に居なくて引けないときは null（内部 id は画面に出さない、
 * U-1。器が「（未選択）」を出す）。
 */
function describeMergeTargets(
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  absentFirst: string | null,
): string | null {
  const first = targetIds[0];
  // まだ何も掴んでいなくても、選んだままの地物がその年に存在しないなら、そう言う（B158）。
  if (first === undefined) return absentFirst;
  const feature = features.find((f) => f.id === first);
  if (feature === undefined && absentFirst === null) return null;
  const firstName = feature === undefined ? (absentFirst ?? '') : describeOptionBarTarget(feature);
  const rest = targetIds.length - 1;
  return rest === 0 ? firstName : EDIT_TOOL_STRINGS.targetWithMore(firstName, rest);
}

