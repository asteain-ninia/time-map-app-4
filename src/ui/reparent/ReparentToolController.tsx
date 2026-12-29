// U28 — the 所属変更 (reparent / affiliation-change) INTEGRATION component (FR-46〜FR-49 /
// FR-94, 教訓 5.2 / 5.7 / 5.11 / 5.14).
//
// This is the layer-crossing wiring the spec's 実装方針 demands and the integration lens
// flagged as MISSING for 所属変更: the pure {@link useReparentTool} hook + the whole
// src/domain/affiliation core (buildAffiliationProposal / allowedParentCandidates /
// decision / command) were unit-tested but UNREACHABLE — the 所属変更 toolbar tool armed
// (aria-pressed toggled) yet performed NO action because no UI consumed the domain logic
// (bughunt3: reparent-dead-button — selecting a nested face then clicking a different
// ancestor did nothing; feature count stayed stable, no reparent occurred). This
// component is that call site. It binds to the single-truth session store (U16), and:
//   - arms / discards a reparent session from the toolbar tool + mode (教訓 5.2 全経路):
//     selecting `edit.reparent` in 編集モード starts; leaving the tool / mode funnels
//     through `resetForSwitch` so no transient selection leaks;
//   - turns map-input LEFT clicks into picks (featureAtPoint → pick): the first click
//     chooses the target, the second the new上位領域, reusing the SAME drawn-area
//     hit-test the renderer / main hit-test / knife / merge use (単一真実源, 教訓 5.29);
//   - wires the confirm trigger to the hook (教訓 5.7); 確定 assembles the proposal
//     (buildAffiliationProposal) and runs U13 (FR-94);
//   - wires Escape→cancel (FR-78);
//   - forwards the camera-only raw events (wheel + non-left pointer) to the live map
//     dispatcher so pan / zoom keep working while selecting (mirrors the merge bridge).
//
// The component holds NO domain truth and writes the store ONLY through the host-supplied
// `onCommitted` (教訓 5.22 確定までの非破壊 / 単一の真実源).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ToolInputBridge, useToolCameraPassthrough } from '../shell/ToolInputBridge';
import { NOOP_COMMITTED, type ScreenToWorld, type FeatureAtPoint, type ResolveRecordedFeatures, type ResolveAnchorTime, type ResolveFeatures, type ResolveShapes, type ResolveVertexStore } from '../shell/tool-ports';
import {
  useReportDrawing,
} from '../shell/useToolReports';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { EditProposal, ProcessResult } from '../../domain/consistency/index';
import { FEATURE_KIND, type Feature } from '../../domain/feature';
import { stringTupleKey, type FeatureId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';
import type { AffiliationSnapshot } from '../../domain/editing/apply-affiliation-proposal';

import { absentAggregates } from '../../domain/hierarchy/existence';
import { buildForest } from '../../domain/hierarchy/forest';
import { displayedFeatures } from '../../domain/hierarchy/sole-direct-domain';
import {
  affiliationRejectMessage,
  destinationCandidateFeatures,
  isLegalNewParent,
  type ParentDecision,
} from '../../domain/affiliation/index';
import type { CarryAcrossAbsence, CarryDestination } from '../../domain/affiliation/parent-carry';

import { buildReparentHighlight } from '../../render/reaffiliation-batch';
import type { DrawPrimitive } from '../../render/map-renderer';
import { type MapCameraInput, NOOP_MAP_CAMERA_INPUT } from '../map/index';
import type { SessionStore } from '../state/store';
import { EDIT_MODE } from '../state/session';
import type { OptionBarStore } from '../shell/option-bar';
import { useToolBarChrome, useToolBarTarget } from '../shell/useToolBarChrome';
import { describeOptionBarTarget } from '../shell/ToolOptionBar';
import { useAbsentTargetText, type DescribeAbsent } from '../shell/useAbsentTargetText';
import { useLiveRevision } from '../shell/useLiveRevision';
import { initialTargetOf } from '../shell/tool-initial-target';
import { TOOL_ID } from '../shell/tools';
import { useToolKeydown } from '../shell/useToolKeydown';
import { useDeferredCommit, type CommitScheduler } from '../shell/useDeferredCommit';

import {
  REPARENT_CHOICE,
  ReparentOptionsDialog,
  type ReparentChoice,
  type ReparentOptionsDialogProps,
} from './ReparentOptionsDialog';

import { REPARENT_STRINGS } from './strings';
import { presentPreviewTrial, type RecordPreviewPresentation, type ReparentCommitOptions } from './preview-decision';
import {
  REPARENT_FLOW,
  REPARENT_TARGET_SOURCE,
  useReparentTool,
  type ResolveReservedIds,
  type ReparentTargetSource,
  type ReparentPreviewTrial,
  type StartAffiliationProcess,
} from './useReparentTool';

// --- Injected ports (the layer-crossing contracts; 教訓 5.33) ----------------

/**
 * The render sink the reparent target-highlight primitives are pushed into (U17). Mirrors
 * the knife `KnifeDrawSink` — the host shares the single tool-overlay slot (reparent /
 * knife / merge are mutually exclusive, so only one feeds it at a time).
 */
export interface ReparentDrawSink {
  drawHighlight(primitives: readonly DrawPrimitive[]): void;
}

/** A no-op draw sink (for hosts / tests that have not mounted a renderer yet). */
export const NO_REPARENT_DRAW_SINK: ReparentDrawSink = {
  drawHighlight() {
    /* nothing to draw into yet */
  },
};

export interface ReparentToolControllerProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  /** 選んだまま存在しない年の地物の名前を引く口（B158。上の帯の `describeAbsent` と同じもの）。 */
  readonly describeAbsent?: DescribeAbsent<S> | undefined;
  /** U13 process-start adapter (host-bound; createLiveAffiliationBinding). */
  readonly startProcess: StartAffiliationProcess<S>;
  /** The features effective at the reparent anchor time (live-lookup). */
  readonly resolveFeatures: ResolveFeatures;
  /**
   * その時点の記録に含まれる地物（live-lookup の `recordedFeaturesAt`）。これを渡すと、その年に存在しない集約地物が、
   * 移動先候補のツリーに注釈付きで表示され、選択して確定できる（問 2 の段 Q2-11a）。渡さないホスト（単体テスト用の
   * 環境）では、候補はその年に存在する地物だけになる。
   */
  readonly resolveRecordedFeatures?: ResolveRecordedFeatures | undefined;
  /** The anchor time the reparent confirms at (UI 文脈優先). */
  readonly anchorTime: ResolveAnchorTime;
  /**
   * Live-lookup of the vertices at the anchor time. Threaded into the hook so
   * buildAffiliationProposal's post-reparent 形状=和 check runs (基準 5 / FR-35).
   */
  readonly resolveStore: ResolveVertexStore;
  /** プロジェクトの全部の年の id（新しく作る上位領域・直轄領の採番で避ける。B209）。 */
  readonly resolveReservedIds: ResolveReservedIds;
  /** Pointer client-coords → world (U17). */
  readonly screenToWorld: ScreenToWorld;
  /** 行き先を選ぶとき: 押した所にいま描かれている面情報（要件定義書の原則 11。ホストの `drawnAreaAt`）。 */
  readonly featureAtPoint: FeatureAtPoint;
  /** 移す地物を選ぶとき: 押した所にいま描かれている地物（点情報・線情報を含む。原則 11）。 */
  readonly targetAtPoint: FeatureAtPoint;
  /** 対象・行き先の地図の強調に使う形（HB3-15(c)）。 */
  readonly resolveShapes?: ResolveShapes | undefined;
  /** The reparent target-highlight render sink (U17, HB3-15(c)). Defaults to a no-op. */
  readonly drawSink?: ReparentDrawSink | undefined;
  /** Forward camera-only events (wheel + non-left pointer) to the live dispatcher. */
  readonly mapCameraInput?: MapCameraInput | undefined;
  /**
   * オプションバー（設計書 §C.4）。渡すと、いま相手にしている地物の名前を **対象欄へ
   * 押し込む**。渡さなくても道具は動く（帯が出ないだけ）ので任意 ―― 帯を持たない
   * 単体テストや、まだ帯を結線していない合成ルートのため。
   *
   * 帯を **持つ** のは `ToolOptionBar`（道具名・設定・確定はあちら）で、ここは
   * 対象欄だけを押し込む。詳しくは下の押し込み effect の注記。
   */
  readonly optionBar?: OptionBarStore | undefined;
  /** 記録する前に確認が要るなら、確認を出して真を返す（{@link useReparentTool}）。 */
  readonly askBeforeCommit?: ((result: ProcessResult<S>, commit: () => void) => boolean) | undefined;
  /** Host commit handler (教訓 5.11): swap state + re-resolve selection to the target. */
  readonly onCommitted?:
    | ((
        result: ProcessResult<S>,
        snapshot: AffiliationSnapshot,
        source: ReparentTargetSource,
      ) => void)
    | undefined;
  /** Host conflict handler (FR-62): open the conflict-resolution flow. */
  readonly onConflicts?:
    | ((
        result: ProcessResult<S>,
        proposal: EditProposal<AffiliationSnapshot>,
        source: ReparentTargetSource,
        resume: () => void,
      ) => void)
    | undefined;
  /**
   * Report whether a reparent session is in progress (bughunt-review). The host raises
   * the global-shortcut suspension while this is true so a stray global Ctrl+Z / Delete
   * cannot leak THROUGH a reparent flow to a domain op — the same modal-passthrough the
   * e63c8b9 fix blocks for Add / Knife but MISSED here. Suspending across the WHOLE
   * non-Idle flow mirrors Add / Knife / Merge. Fires `true` whenever the flow is past
   * Idle, `false` on return to Idle (cancel / commit / mode-switch).
   */
  readonly onDrawingChange?: ((drawing: boolean) => void) | undefined;
  /**
   * **本物のモーダルが開いた／閉じた**ことを報せる口（増分 5 の手直し A4 / B4）。
   *
   * `onDrawingChange`（＝下書きを持っている）と **分けて**報せる。両者は鍵盤の持ち主として
   * 意味が違う ―― 下書きを持っているだけなら保存（Ctrl+S）は通してよいが、**モーダルが
   * 開いているあいだは通してはいけない**（確認の背後で保存が走ると、何に対して答えたのか
   * 分からなくなる）。この道具では **最上位化の確認の板**（B4）が本物のモーダルである。
   *
   * ほかの 3 道具（分ける・結ぶ・穴あけ）と同じ形（`KnifeToolController` が手本）。
   */
  readonly onModalChange?: ((open: boolean) => void) | undefined;
  /**
   * 一覧で印を付けた地物（`markedFeatures`。増分 7 の中身 2b）。**2 件以上あるときはそれが
   * 対象になる**。これは V8「3 件をまとめて連邦にする」の入口である。渡さないホスト（単体の
   * 検証環境）では、従来どおり地図のクリックだけで対象を選ぶ。
   */
  readonly markedFeatureIds?: readonly FeatureId[] | undefined;
  /**
   * 確定を遅らせる口（進行表示のため）。検査は同期の実装を差し込む
   * （`useDeferredCommit` の注記）。
   */
  readonly commitScheduler?: CommitScheduler | undefined;
  /**
   * **外から 3 択の板を開かせる要求**（素性欄の親欄の 3 ボタン。増分 7 の中身 3b）。
   *
   * `nonce` が変わるたびに、その地物1件を対象にする。choice が null なら右クリックの単体操作で
   * 道具だけを構え、それ以外は右の欄から指定された枝で板を開く。要求自体が null なら何もしない。
   */
  readonly openOptionsRequest?:
    | { readonly nonce: number; readonly choice: ReparentChoice | null; readonly featureId: FeatureId }
    | null
    | undefined;
  /**
   * 選んだ上位領域が、より新しい年に存在しなくなるときの予告文（B146）。存在しなくならなければ
   * null。年の計算は確定処理と同じなので、ホストがルートから作って渡す（ダイアログはルートを
   * 持たない）。
   */
  readonly parentAbsenceNotice?:
    | ((parentId: FeatureId, targetIds: readonly FeatureId[], carryAcrossAbsence?: CarryAcrossAbsence) => string | null)
    | undefined;
  /**
   * 移動する地物の、より新しい年の記録への引き継ぎを予告する文（B160）。年の計算は確定処理と
   * 同じなので、ホストがルートから作って渡す（ダイアログはルートを持たない）。`features` は
   * 確定処理と同じ、その年の地物（ダイアログが渡す）。
   */
  readonly carryNotice?:
    | ((
        destination: CarryDestination,
        targetIds: readonly FeatureId[],
        features: readonly Feature[],
        carryAcrossAbsence?: CarryAcrossAbsence,
        removedRecords?: ReadonlyMap<FeatureId, readonly TimePoint[]>,
      ) => readonly string[])
    | undefined;
  /** 下位領域を全て失って、どの年にも存在しなくなる集約地物の予告（B576。板へ素通し）。 */
  readonly emptiedNotice?: ReparentOptionsDialogProps['emptiedNotice'] | undefined;
  /** B466: 確定の試しを通った前後の根の記録を比較する口。 */
  readonly recordPreview?: ((before: S, trial: ReparentPreviewTrial<S>) => RecordPreviewPresentation | null) | undefined;
  /** 形だけ無い期間を越える所の知らせ（B389。ホストが根から作って渡す）。 */
  readonly absenceCrossingNotice?:
    | ((
        destination: CarryDestination,
        targetIds: readonly FeatureId[],
        features: readonly Feature[],
      ) => readonly string[])
    | undefined;
  /**
   * より新しい年に行き先が移す地物の下へ入るので確定できないときの、断りの文（確定できるなら null）。年の計算は確定と
   * 同じ。
   */
  readonly cycleNotice?:
    | ((
        destination: CarryDestination,
        targetIds: readonly FeatureId[],
        features: readonly Feature[],
        carryAcrossAbsence?: CarryAcrossAbsence,
      ) => string | null)
    | undefined;
  /**
   * 行き先がほかの年に持っていて、確定処理で再利用する直轄領の名前（B219）。選び方は確定処理と同じなので、
   * ホストがルートから作って渡す（ダイアログはルートを持たない）。
   */
  readonly reusedDirectDomainName?:
    | ((ownerId: FeatureId, targetIds: readonly FeatureId[]) => string | undefined)
    | undefined;
  readonly reusedDirectDomainNames?: ((ownerId: FeatureId, targetIds: readonly FeatureId[]) => ReadonlySet<string>) | undefined;
  /** その年の候補に居ない地物の名前を記録から引く（B432。ホストが根から作って渡す）。 */
  readonly recordedNameOf?: ((featureId: FeatureId) => string | undefined) | undefined;
  /** 対象にしていた地物が表示中の年に存在しなくなり、対象から外したことを知らせる口（B651）。 */
  readonly onTargetGone?: ((targetId: FeatureId) => void) | undefined;
}

function isExplicitSingleSource(source: ReparentTargetSource): boolean {
  return source === REPARENT_TARGET_SOURCE.Property || source === REPARENT_TARGET_SOURCE.ContextMenu;
}

export function ReparentToolController<S>(
  props: ReparentToolControllerProps<S>,
): JSX.Element | null {
  const { store, startProcess, resolveFeatures, anchorTime, screenToWorld, featureAtPoint, targetAtPoint, onConflicts } =
    props;
  const resolveStore = props.resolveStore;
  const resolveRecordedFeatures = props.resolveRecordedFeatures;
  const resolveReservedIds = props.resolveReservedIds;
  const mapCameraInput = props.mapCameraInput ?? NOOP_MAP_CAMERA_INPUT;
  // 右の欄・右クリックから単体操作をしているあいだに見た印の組み合わせ。対象を外した（Escape・［選択を解除］）あと、
  // 出所が単体操作でなくなったことをきっかけに同じ印を対象へ引き継ぎ直すと、対象が印の地物へ自動的に
  // 替わる。印の組み合わせが変わるか、ツールを選び直すまでは引き継がない。
  const markedKeySeenFromSingleRef = useRef<string | null>(null);
  const hostOnCommitted = props.onCommitted;
  const onCommitted = useCallback(
    (result: ProcessResult<S>, snapshot: AffiliationSnapshot, source: ReparentTargetSource) => {
      // 単体操作の確定が完了したら、見た印の組み合わせを破棄する。確定で選び直しへ戻るので、
      // 残っている印がそのまま次の対象になる（Escape で対象を外したときとは違い、ここは作業の
      // 節目である）。
      if (isExplicitSingleSource(source)) {
        markedKeySeenFromSingleRef.current = null;
      }
      (hostOnCommitted ?? NOOP_COMMITTED)(result, snapshot, source);
    },
    [hostOnCommitted],
  );
  const resolveShapes = props.resolveShapes;
  const drawSink = props.drawSink ?? NO_REPARENT_DRAW_SINK;

  const mode = useStore(store, (s) => s.mode);
  const activeTool = useStore(store, (s) => s.activeTool);
  // 掴んだ対象・行き先の名前・地図の強調・洗い直しを、年と記録が動くたびに取り直す。
  const liveRevision = useLiveRevision(store);
  const documentLoadActive = useStore(store,s=>s.documentLoadActive);
  const previewRevision=useMemo(()=>({liveRevision,documentLoadActive}),[liveRevision,documentLoadActive]);

  // W3-AB — CANCEL = leave the tool (Escape / キャンセル). Reparent was one of the two tools
  // W3-B's「cancel → 同一ボタン再アーム」対称化 never reached: its cancel only reset the
  // session, leaving `activeTool` = EditReparent (toolbar `aria-pressed=true`) with no
  // session, so pressing the SAME button again ran the store's press-toggle (tool → null)
  // and nothing happened — a dead button until the user detoured through another tool.
  // Releasing `activeTool` here keeps the toolbar's pressed state and the session's armed
  // state ONE truth (教訓 5.2 全経路で破棄 + 単一の真実源). Same規約 as knife / drill /
  // ring-edit / merge.
  //
  // **これは［キャンセル］を押されたときの経路だけである**（増分 5 の手直し B1）――
  // ボタンとして「やめる」を押したのは「この作業をやめる」という意思表示だから道具ごと
  // 降りてよい。**Escape はここを通らない**: Escape は 1 回で 1 段だけ戻る階段で、道具を
  // 降りるのは大域の `shell/escape-ladder.ts` の持ち場である（設計書 §D.4）。
  //
  // **`clearSelection()` はもう呼ばない**（GPT #8）。所属変更は自前の `targetId` /
  // `newParentId` だけを持ち、セッションの `activeFeature` は **1 度も書いていない** ――
  // それなのに取りやめのたびに選択を空にしていたので、**道具が掴んだのではない元からの
  // 選択まで巻き添えで消えて**いた。道具が触っていないものは道具が片付けない。
  const releaseToolOnCancel = useCallback(() => {
    store.getState().setActiveTool(null);
  }, [store]);

  const readPreviewRoot = useCallback(() => store.getState().domain,[store]);
  const reparent = useReparentTool<S>({
    refuseCommit: () => store.getState().refuseEditDuringLoad(),
    ...(props.recordPreview ? {readPreviewRoot} : {}),
    resolveFeatures,
    resolveRecordedFeatures,
    resolveReservedIds,
    anchorTime,
    liveRevision,
    startProcess,
    onCommitted,
    onCancelled: releaseToolOnCancel,
    ...(props.askBeforeCommit ? { askBeforeCommit: props.askBeforeCommit } : {}),
    resolveStore,
    ...(onConflicts ? { onConflicts } : {}),
  });

  // --- 教訓 5.2 全経路で破棄: the reparent tool is "active" iff edit.reparent is the
  // tool in 編集モード. When that CHANGES, funnel through start / resetForSwitch so no
  // transient selection leaks across the transition. One effect keyed on the boolean.
  const isReparentActive =
    mode === EDIT_MODE.Edit && activeTool === TOOL_ID.EditReparent;
  const prevActiveRef = useRef<boolean>(false);
  useEffect(() => {
    const prev = prevActiveRef.current;
    if (isReparentActive === prev) return;
    prevActiveRef.current = isReparentActive;
    if (isReparentActive) {
      reparent.start();
      // 選択している地物を、所属を変更する対象にする（B590）。一覧の印があれば印の地物に、右サイドバーの［上位領域］の
      // ボタンから来たときはその地物に、下で入れ替わる。
      const target = initialTargetOf(store.getState(), (id) => displayedFeatures(resolveFeatures()).find((f) => f.id === id));
      if (target !== null) reparent.setTargets([target.id]);
    } else {
      reparent.resetForSwitch();
    }
    // Key on the active boolean only (start/reset fire exactly on a transition).
  }, [isReparentActive]);

  // --- bughunt-review: report the in-progress reparent to the host so it suspends the
  // GLOBAL shortcut dispatcher while this session owns the keyboard, so a native
  // window-level Ctrl+Z / Delete cannot fire EditUndo / EditDelete THROUGH the reparent
  // flow to a domain op (the e63c8b9 modal-passthrough fix missed reparent). The host
  // derives shortcutsSuspended = modalOpen || toolDrawing (単一真実源 教訓 5.29); the
  // reparent flow is that single truth and we only mirror it up. Suspending across the
  // WHOLE non-Idle flow matches Add / Knife / Merge.
  // 下書きを持っているときだけ名乗る（増分 5c。理由は useToolReports）。
  //
  // **印から来た対象だけを持っているあいだは名乗らない**（増分 7 の手直し 2 回目 / 設計適合
  // 指摘 1）。印は一覧のもので道具の下書きではない（司令塔の決定 (6): 道具の Escape で印を
  // 消さない）。それなのに名乗っていたので、大域の Escape の階段は止められ、道具も Escape を
  // 受けず（印から来た対象は離さない）、**2 回目からの Escape が誰にも受けられず黙って
  // いた**（§D.4「連打すれば必ず素の状態へ戻る」に反する）。名乗らなければ大域の階段が
  // 「選択を外す → 道具を降りる」を進める。新しい上位領域を地図で選びかけたら、それは
  // 道具の下書きなので名乗る（Escape はその選びかけを外す）。
  const holdsOwnDraft =
    reparent.targetSource !== REPARENT_TARGET_SOURCE.Marked || reparent.newParentId !== null;
  useReportDrawing(
    props.onDrawingChange,
    reparent.flow !== REPARENT_FLOW.Idle && reparent.targetId !== null && holdsOwnDraft,
  );

  // --- 最上位化の確認（増分 5 の手直し B4 / バグ狩り B-1 / E4）------------------
  //
  // ［最上位へ（所属を外す）］は **押した瞬間に確定していた**。削除と同じで結果が大きい
  // （その地物はどこにも所属しなくなる）のに、何が起きるかを見せる場が無かった。
  //
  // **確定欄の［確定］には畳まず、この操作専用の確認を出す形にした**（司令塔に任された
  // 判断。理由: ［確定］は「選んだ上位領域へ移す」、最上位化は「上位領域を無くす」で
  // **結果が別物**である。1 つのボタンの意味が隠れた状態で切り替わるほうが危ない ――
  // 押した部品と、出る確認と、起きることが 1 本の線でつながっているほうが読める）。
  // ボタンの置き場と `data-testid` は変えていない（T-1）。
  //
  // **増分 7 で 3 択の板に育てた**（中身 1）。器は 1 つ（`ReparentOptionsDialog`）で、
  // どのボタンから入ったかを「最初に開く枝」として渡す ―― ［所属を変更］は
  // 既存から選ぶ枝、［新規作成］は作る枝、［最上位へ］は独立の枝。**押した部品と、
  // 出る板の枝と、起きることが 1 本の線でつながる**（増分 5 の手直し B4 の理由をそのまま
  // 3 択へ広げた）。`data-testid="reparent-detach-confirm"` は独立の枝の警告文として
  // 役割ごと残してある（T-1: 役割で維持する）。
  const [optionsChoice, setOptionsChoice] = useState<ReparentChoice | null>(null);
  const optionsOpen = optionsChoice !== null;
  /** ダイアログでいま選んでいる行き先の呼び名（オプションバーの対象欄に出す）。 */
  const [optionsDestination, setOptionsDestination] = useState<string>(REPARENT_STRINGS.parentUnset);

  // 対象が消えたらダイアログも閉じる（教訓 5.2: 一時的な UI は全経路で捨てる）。対象を外す Escape・
  // ［選択を解除］・ツールを終了する・確定はいずれも対象が空になる。
  const reparentTargetCount = reparent.targetIds.length;
  useEffect(() => {
    if (reparentTargetCount === 0) setOptionsChoice(null);
  }, [reparentTargetCount]);

  // --- 一覧の印を対象として引き継ぐ（増分 7 の中身 2b）------------------------
  //
  // **印は道具のものではない**ので、道具は「いま印が付いているもの」を読むだけで、
  // 印そのものは触らない（消すのは一覧の側）。印が 0 件になったら地図で掴む従来の
  // 手順へ戻る。
  const markedIds = props.markedFeatureIds;
  const markedKey = markedIds === undefined ? '' : stringTupleKey(markedIds);
  const setTargets = reparent.setTargets;
  const targetSourceNow = reparent.targetSource;
  useEffect(() => {
    if (!isReparentActive) {
      markedKeySeenFromSingleRef.current = null;
      return;
    }
    // 右の欄・右クリックから 1 件だけを対象にしている間は、印を対象へ引き継がない（B385・B1119）。
    // 印は印として残り、一覧で付け替えても対象は単体操作の 1 件のまま。
    if (isExplicitSingleSource(targetSourceNow)) {
      markedKeySeenFromSingleRef.current = markedKey;
      return;
    }
    if (markedIds === undefined) return;
    if (markedKeySeenFromSingleRef.current === markedKey) return;
    // 印の組み合わせが変わったら、単体操作で見た組み合わせは不要になる。保持したままだと、印がその
    // 組み合わせへ戻ったときに引き継ぎを止めてしまい、外した地物が対象に残る。
    markedKeySeenFromSingleRef.current = null;
    if (markedIds.length === 0) {
      // **印を全部外したら道具も対象を離す**（司令塔の決定 (6)）。逆ではない ――
      // 道具側の Escape では印を消さない（印は一覧のものだから）。
      if (targetSourceNow === REPARENT_TARGET_SOURCE.Marked) setTargets([]);
      return;
    }
    setTargets(markedIds, REPARENT_TARGET_SOURCE.Marked);
    // markedKey は配列の同一性ではなく中身で見る（一覧は毎回新しい配列を作る）。
  }, [isReparentActive, markedKey, targetSourceNow]);

  // 右の欄または右クリックから「この地物1件を対象にする」要求（B385・B1119）。一覧の印は触らない。
  const openOptionsRequest = props.openOptionsRequest ?? null;
  const lastOpenNonceRef = useRef<number>(-1);
  useEffect(() => {
    if (openOptionsRequest === null) return;
    if (openOptionsRequest.nonce === lastOpenNonceRef.current) return;
    lastOpenNonceRef.current = openOptionsRequest.nonce;
    if (!isReparentActive) return;
    setTargets([openOptionsRequest.featureId], openOptionsRequest.choice === null
      ? REPARENT_TARGET_SOURCE.ContextMenu : REPARENT_TARGET_SOURCE.Property);
    setOptionsChoice(openOptionsRequest.choice);
  }, [openOptionsRequest, isReparentActive, setTargets]);

  // --- 表示中の年に存在しなくなった対象を外す（B651）---------------------------
  //
  // 残しておくと、存在しない地物を対象にしたまま確認の画面が開き、対象 0 件で確定できず理由も出ない。
  // 分割・穴あけ・穴と飛び地のツールと同じく、外して知らせる。外した対象は、取り消しや年の移動で
  // 再び存在するようになっても対象に戻さない。重なりの解決のあいだは、解決の画面が戻り先の対象を
  // 使うので待つ。
  //
  // **チェックから来た対象はここでは外さない**。存在しなくなった地物のチェックは一覧の側が解除し
  // （`App` の見張り）、上の引き継ぎが対象を合わせる。年の移動なら一覧が解除した件数を知らせるので、
  // ここでは知らせない。同じ年のまま存在しなくなったとき（終了・取り消しなど）は一覧が何も
  // 知らせないので、ここで知らせる。
  const onTargetGone = props.onTargetGone;
  const heldTargetIds = reparent.targetIds;
  const absentTargetIds = useMemo(() => {
    if (heldTargetIds.length === 0) return heldTargetIds;
    const here = new Set(displayedFeatures(resolveFeatures()).map((f) => f.id));
    return heldTargetIds.filter((id) => !here.has(id));
  }, [heldTargetIds, resolveFeatures, liveRevision]);
  const watchesTargets =
    isReparentActive &&
    reparent.flow !== REPARENT_FLOW.Idle &&
    reparent.flow !== REPARENT_FLOW.ConflictPaused;
  const clearReparentSelection = reparent.clearSelection;
  const shownTime = useStore(store, (s) => s.currentTime);
  const watchedTimeRef = useRef(shownTime);
  useEffect(() => {
    const timeMoved = watchedTimeRef.current !== shownTime;
    watchedTimeRef.current = shownTime;
    const gone = absentTargetIds[0];
    if (!watchesTargets || gone === undefined) return;
    if (targetSourceNow === REPARENT_TARGET_SOURCE.Marked) {
      if (!timeMoved) onTargetGone?.(gone);
      return;
    }
    // 地図と右サイドバーから来る対象は 1 件だが、残りがあれば持ち続ける。
    const kept = heldTargetIds.filter((id) => !absentTargetIds.includes(id));
    if (kept.length === 0) clearReparentSelection();
    else setTargets(kept, targetSourceNow);
    onTargetGone?.(gone);
  }, [
    shownTime,
    watchesTargets,
    absentTargetIds,
    heldTargetIds,
    targetSourceNow,
    clearReparentSelection,
    setTargets,
    onTargetGone,
  ]);

  // --- 確定の進行表示と二重クリックの関門（増分 7 の中身 9）--------------------
  const deferred = useDeferredCommit(
    props.commitScheduler === undefined ? undefined : { schedule: props.commitScheduler },
  );

  /**
   * 候補として選べるか（ダイアログのツリーが使う）。**確定と同じ述語**（`isLegalNewParent`）を洗い
   * 直した対象それぞれに適用する（教訓 5.26）。null なら選べる。
   */
  //
  // **森は 1 度だけ組む**（`useMemo`）。板は候補の行ごとにこれを呼ぶので、行ごとに
  // 組み直すと 775 地物 × 8 行ぶんの走査になる（実データでは体感できる遅さになる）。
  // 板が開いているあいだ地物は変わらない（背面の覆いで触れない）ので、開いた時点の
  // 森で足りる。
  //
  // 森は **行き先の候補の母集団**（存在する地物と、その年に存在しない集約地物）から組む。確定は、選んだ行き先と
  // その上の存在しない集約地物だけを足した地物で同じ述語を回し、答えは一致する（`affiliation/candidates.ts` の注記）。
  const candidateForest = useCallback(() => {
    const features = resolveFeatures();
    const recorded = resolveRecordedFeatures?.();
    return buildForest(
      recorded === undefined ? features : destinationCandidateFeatures(features, absentAggregates(recorded)),
    );
  }, [resolveFeatures, resolveRecordedFeatures]);
  const optionsForest = useMemo(
    () => (optionsChoice === null ? null : candidateForest()),
    [optionsChoice, candidateForest],
  );
  const eligibility = useCallback(
    (candidateId: FeatureId): string | null => {
      const forest = optionsForest ?? candidateForest();
      for (const movedId of reparent.plan.movedIds) {
        const verdict = isLegalNewParent(forest, movedId, candidateId);
        if (!verdict.ok) return affiliationRejectMessage(verdict.reason);
      }
      return null;
    },
    [optionsForest, candidateForest, reparent.plan],
  );

  const discardPreview = reparent.discardPreview;
  useEffect(() => {
    if (optionsChoice === null || documentLoadActive) discardPreview();
  }, [optionsChoice, documentLoadActive, discardPreview]);
  const recordPreview = props.recordPreview;
  const trialForPreview = reparent.previewTrialWith;
  const previewRecordChanges = useCallback((
    decision: ParentDecision,
    options: ReparentCommitOptions,
  ): RecordPreviewPresentation | null => {
    if (recordPreview === undefined || store.getState().documentLoadActive) {
      discardPreview();
      return null;
    }
    const before=store.getState().domain;
    const trial=trialForPreview(decision,options);
    try {
      return presentPreviewTrial(trial,(committed)=>recordPreview(before,committed));
    } catch {
      discardPreview();
      return null;
    }
  }, [recordPreview, store, trialForPreview, discardPreview]);

  const confirmFromDialog = useCallback(
    (decision: ParentDecision, options: ReparentCommitOptions): void => {
      deferred.run(() => {
        // **断られたら板を閉じない**（反証 2-12）。閉じると、入力した名前も選んだ
        // 行き先も一緒に消えて、理由を読んだあと最初からやり直しになる。
        if (reparent.confirmWith(decision, options)) setOptionsChoice(null);
      });
    },
    [deferred, reparent],
  );

  // ダイアログが開いているあいだはキーボード入力の受け手が `modal` になる（背後で Ctrl+S / Delete
  // が実行されない）。ほかの 3 つのツールと同じ構成である（`KnifeToolController` を参考にした＝増分
  // 5 の手直し A4）。表示中であることを通知するのは **ダイアログ側の責務**である（司令塔の決定
  // (13)）。ここで `optionsOpen` を見て通知すると、ダイアログを追加するたびにこの effect を修正する
  // 必要があり、増分 7 で実際に 5 つぶん漏れた。現在は `ReparentOptionsDialog` へコールバックを
  // 渡すだけである。
  const onModalChange = props.onModalChange;

  // --- Keyboard: Escape (FR-78 / 設計書 §D.4). Active while a session runs.
  //
  // **ConflictPaused では降りる**（増分 5 の手直し B1 で分ける・結ぶ・穴あけへ揃えた）。
  // そこでは競合解決の板が Escape の持ち主で、道具側が対象を離すと、板を閉じたあとに
  // 戻る先（選んだままの対象）が無くなる（B491）。
  useToolKeydown({
    active: reparent.flow !== REPARENT_FLOW.Idle &&
      reparent.flow !== REPARENT_FLOW.ConflictPaused,
    confirmOpen: null,
    escapeInEditable: false,
    onEscape: (e) => {
      // --- Esc の階段（設計書 §D.4 / 増分 5 の手直し B1）--------------------
      //
      // **1 回の Escape で 1 段だけ**戻る。旧版は 1 回で「手順の対象」「元からの選択」
      // 「道具」の三段をまとめて捨てていた（GPT #8）―― この道具は選択を昇格させて
      // いないので、消えていたのは **利用者が道具の外で選んだもの**である。
      //
      //   0. 最上位化の確認が出ている → 板を閉じる（選んだものはそのまま残す）
      //   1. 新しい上位領域を選びかけ → **その選びかけだけ外す**（対象も道具も保つ）
      //   2. 対象を掴んでいる → 対象だけ離す（道具は持ったまま）
      //   3. どちらも無い → **何もせず大域の階段へ譲る**（preventDefault もしない）
      //
      // 3 で止めないのが肝である ―― 大域の `shell/escape-ladder.ts` が「頂点を外す →
      // 地物の選択を外す → 道具を『選ぶ』へ戻す」を順にやる。3 の局面では
      // `onDrawingChange` も false を報せている（対象が null なら名乗らない）ので、
      // 名乗りと段が食い違わない。
      if (optionsOpen) {
        e.preventDefault();
        // **確定が始まっていれば閉じない**（司令塔の決定 (9) / 反証 2-11）。閉じても
        // 確定は走り切るので、板だけ消えると「押していないのに変わった」に見える。
        if (!deferred.busy) setOptionsChoice(null);
        return;
      }
      if (reparent.newParentId !== null) {
        e.preventDefault();
        reparent.clearNewParent();
        return;
      }
      if (reparent.targetId !== null) {
        // **印から来た対象は道具側で離さない**（バグ狩り #9 / 司令塔の決定 (6)）。
        // 離すと帯は「選んでいません」になるのに一覧は「対象 3 件」のままで、
        // どちらが本当かが読めなくなる。印がある限り対象は印から引く 1 つの源に
        // する ―― 外すのは一覧の［対象のチェックをすべて解除］である。この局面では道具は鍵盤を
        // 名乗っていないので（上の `onDrawingChange`）、Escape は大域の階段が受ける。
        if (reparent.targetSource === REPARENT_TARGET_SOURCE.Marked) return;
        e.preventDefault();
        reparent.clearSelection();
        return;
      }
      return;
    },
    deps: [
      reparent.flow,
      reparent.targetId,
      reparent.newParentId,
      reparent.clearNewParent,
      reparent.clearSelection,
      reparent.targetSource,
      optionsOpen,
      deferred.busy,
    ],
  });

  // --- HB3-15(c): feed the target + new-parent highlight to the render sink on every
  // selection change. 形は選んだ地物の id から作る（ホストの `featureShapesAt`。集約地物なら、その下の
  // 末端地物の全部）ので、選んだ後に深さや表示条件が変わって描かれなくなった地物でも、何を選んでいるかが
  // 地図で分かる。The target and new parent draw in DISTINCT tool-specific colours so the two
  // roles read apart. An idle / empty selection builds `[]` so the highlight vanishes on
  // every reset path (教訓 5.2 / 5.18). targetIds/newParentId + liveRevision are the reactive
  // drivers; anchorTime/domain are read at call time inside resolveShapes (教訓 5.6).
  // 対象を持っていない間は年が動いても描き直さない（描く先はほかの道具と 1 つを共有しているので、空で上書きしてしまう）。
  const highlightRevision = reparent.targetIds.length === 0 ? null : liveRevision;
  useEffect(() => {
    // **対象は全件を塗る**（反証 2-2）。旧版は先頭 1 件だけだったので、3 件をまとめて
    // 動かしているのに地図では 1 件しか色が付かなかった。
    const targetShapes =
      resolveShapes === undefined ? [] : reparent.targetIds.flatMap((id) => resolveShapes(id));
    const newParentShapes =
      resolveShapes === undefined || reparent.newParentId === null ? [] : resolveShapes(reparent.newParentId);
    drawSink.drawHighlight(buildReparentHighlight({ targetShapes, newParentShapes }));
  }, [reparent.targetIds, reparent.newParentId, resolveShapes, drawSink, highlightRevision]);

  // --- オプションバーの対象欄（設計書 §C.4）------------------------------------
  //
  // **なぜこの道具が自分で押し込むのか**: 所属変更は `targetId` という自前の選択を持ち、
  // セッションストアの `activeFeature` を書かない。だから帯を持っている `ToolOptionBar`
  // からは「いま何を相手にしているか」が見えず、実機では「所属」を構えているあいだ対象欄が
  // 「（未選択）」のままだった。`ToolOptionBar` はこの道具（と「結ぶ」）については
  // 対象を押し込まない約束なので、ここが唯一の押し込み手である。
  //
  // **`claim` はしない**。帯の持ち主は `ToolOptionBar` のままで、道具名「⇄ 所属」も
  // あちらが押し込んでいる。押し込みの 4 本の API は持ち主を見ない規約なので、持たずに
  // 押し込める（`option-bar.ts` の `claim` 注記 3）。ここで `claim` すると帯が空へ戻り、
  // 道具名まで消えてしまう。
  //
  // **消す経路**（対象を外す・道具を降りる・モードを離れる・確定して選び直しへ戻る）は
  // **後片付け関数 1 本**に寄せる（増分 5 の手直し B3。`useToolBarChrome` が同じ理由で
  // そうしている＝教訓 5.68）。5 つの道具のコントローラは全部が同時にマウントされている
  // ので、effect の本体に「構えていないなら空へ」と書くと **構えていない道具が構えている
  // 道具の押し込みを踏み消す**。React は 1 つのコミットの中で「全部の後片付け → 全部の
  // 再実行」の順に走らせるので、後片付けへ置けば木の位置に関わらず「前の道具が空へ戻す →
  // 次の道具が押し込む」になる。旧版の「自分が押し込んだ印」方式は、いま帯を持っている
  // のが誰かを知らないので踏み消しの半分しか塞げていなかった。
  //
  // **段階表示**（「手順 n/3」）と **移し先**も一緒に出す（設計書 §C.4 の
  // 「**手順 2/3** 対象: 南ケナ州 → 親: ?」/ バグ狩り #9）。旧版は対象の名前しか出して
  // いなかったので、**どこへ移そうとしているのかが画面のどこにも出ていなかった**。
  const optionBar = props.optionBar;
  const reparentArmed = reparent.flow !== REPARENT_FLOW.Idle;
  // **帯へ押し込む条件は「店の真実（いま構えている道具）」と AND する**（手直し 3 回目）。
  // 道具の `flow` は自分の state なので、`activeTool` が外れてから畳まれるまで **1 コミット
  // 遅れる**。その 1 コミットのあいだに押し直すと、**降りたばかりの道具が次の持ち主の
  // 中身を自分のもので上書きする**（実測: 分ける → 選ぶ で対象欄が「手順 1/4（選んで
  // いません）」になり、そのあと空で固まった）。押し込みは店が「いまこの道具」と
  // 言っているあいだだけにする。
  const reparentArmedHoldsBar = reparentArmed && isReparentActive;
  const reparentStage = optionsOpen
    ? REPARENT_STRINGS.stage(3)
    : reparent.targetId === null
      ? REPARENT_STRINGS.stage(1)
      : reparent.newParentId === null
        ? REPARENT_STRINGS.stage(2)
        : REPARENT_STRINGS.stage(3);
  // 掴んだ地物が 1 件も引けない（その年に存在しない）ときは、上の帯と同じ言い方で言う（B158）。
  const reparentAbsentText = useAbsentTargetText(
    store,
    props.describeAbsent,
    reparent.targetIds[0] ?? reparent.targetId,
  );
  const reparentTargetName = useMemo(() => {
    if (reparent.targetId === null) return reparentAbsentText;
    const features = displayedFeatures(resolveFeatures());
    // **全件を名乗る**（反証 2-2）。旧版は先頭 1 件しか出していなかったので、3 件を
    // まとめて動かしているのに帯には 1 件ぶんの名前しか出ず、何件を相手にしているのかが
    // 画面のどこにも出ていなかった。
    const names = reparent.targetIds
      .map((id) => describeFeatureById(features, id))
      .filter((n): n is string => n !== null);
    const head = names[0];
    if (head === undefined) return reparentAbsentText;
    const target =
      names.length === 1 ? head : REPARENT_STRINGS.targetWithRest(head, names.length - 1);
    if (optionsOpen) {
      return REPARENT_STRINGS.targetWithParent(target, optionsDestination);
    }
    const parent =
      reparent.newParentId === null
        ? REPARENT_STRINGS.parentUnset
        : (describeFeatureById(features, reparent.newParentId) ?? REPARENT_STRINGS.parentUnset);
    return REPARENT_STRINGS.targetWithParent(target, parent);
  }, [
    reparent.targetId,
    reparent.targetIds,
    reparent.newParentId,
    optionsOpen,
    optionsDestination,
    resolveFeatures,
    reparentAbsentText,
    liveRevision,
  ]);
  useToolBarTarget({
    optionBar,
    active: reparentArmedHoldsBar,
    stage: reparentStage,
    targetName: reparentTargetName,
  });

  // --- Map-input handler: a LEFT click resolves the feature under it and feeds it to
  // the hook (first = target, second = new parent). The overlay never steals other
  // input — the input layer sits above the map and forwards here only while a session
  // runs.
  // --- 案内・断り・確定の列をオプションバーへ（増分 5d / 設計書 §C.4 / E-2 / N-27）---
  //
  // 確定欄は 176px ＝ U-8 の下限（幅 60px）で 2 つが限度なので、［確定］［キャンセル］だけを
  // 置き、残りは設定欄へ差し込む（増分 3 の `add-undo` と同じ形）。**testid は 1 つも
  // 変えていない**（T-1: 役割で維持する。置き場が移っただけ）。
  // 重なりの解決をやめて戻った後は、前に選んでいた枝で開く（B491）。地図で行き先を選び直していたら既存から選ぶ枝。
  const resumedChoice =
    reparent.newParentId === null && reparent.carriedChoice !== null
      ? reparent.carriedChoice.decision.kind
      : REPARENT_CHOICE.Existing;
  const reparentCommit = useMemo(
    () => [
      {
        id: 'confirm',
        testId: 'reparent-confirm',
        label: REPARENT_STRINGS.confirm,
        // **対象さえ掴んでいれば押せる**（増分 7 の中身 1）。旧版は「新しい上位領域を
        // 地図でクリック済み」までを条件にしていたので、**地図に描かれていない集約を
        // 親にしたい人はここへ辿り着けなかった** ―― いまは押すと 3 択の板が開き、親は
        // 台帳と同じツリーから選べる。
        disabled: reparent.targetIds.length === 0,
        onClick: () => setOptionsChoice(resumedChoice),
      },
      {
        id: 'cancel',
        testId: 'reparent-cancel',
        label: REPARENT_STRINGS.cancel,
        onClick: () => reparent.cancel(),
      },
    ],
    // **同一性を安定させる**（増分 5 の手直し B3 の注記 7）。依存に道具の戻り値を
    // 丸ごと入れると **毎レンダー新しい配列と新しい関数**になり、帯への押し込みが
    // 毎回走る（`setCommit` は `onClick` を同一性で見るので常に「違う」になる）。
    [reparent.targetIds.length, reparent.cancel, resumedChoice],
  );
  const reparentExtras = useMemo(
    () => (
      <>
        {/* 最上位化（parentNone）: 対象を掴んだ時点で押せる（FR-46 独立 / 解体の
            構成要素）。確定欄は 2 つで満杯なので設定欄に置く。
            **押した瞬間には確定しない**（増分 5 の手直し B4）―― 何が起きるかを見せる
            確認を 1 度挟む。 */}
        <button
          type="button"
          data-testid="reparent-confirm-none"
          disabled={!reparent.canConfirmNone}
          onClick={() => setOptionsChoice(REPARENT_CHOICE.None)}
        >
          {REPARENT_STRINGS.confirmNone}
        </button>
        {/* **新しい上位領域を作る**（`parentCreate` / `parentCreateWithTerminal` の
            入口。G-3 / FR-46 must / FR-47）。増分 6 までは呼び出し側が 1 つも無く、
            連邦化・自治化が画面から到達不能だった。 */}
        <button
          type="button"
          data-testid="reparent-create-parent"
          disabled={!reparent.canConfirmNone}
          onClick={() => setOptionsChoice(REPARENT_CHOICE.Create)}
        >
          {REPARENT_STRINGS.parentCreate}
        </button>
        <button
          type="button"
          data-testid="reparent-clear"
          disabled={reparent.targetIds.length === 0}
          onClick={() => reparent.clearSelection()}
        >
          {REPARENT_STRINGS.clear}
        </button>
      </>
    ),
    [reparent.canConfirmNone, reparent.targetIds.length, reparent.clearSelection],
  );
  useToolBarChrome({
    optionBar,
    active: reparentArmedHoldsBar,
    slotId: 'reparent',
    nextStep: reparent.message ?? reparent.guide,
    nextStepIsRefusal: reparent.message !== null,
    commit: reparentCommit,
    extras: reparentExtras,
  });

  const onMapPointerDown = useCallback(
    (e: { clientX: number; clientY: number; button?: number }) => {
      if (e.button !== undefined && e.button !== 0) return;
      const world = screenToWorld(e.clientX, e.clientY);
      const drawn = targetAtPoint(world);
      // 選んだ点情報・線情報をもう一度押したときは、下の面情報を行き先にせず、同じ地物だと知らせる。
      const picksTarget = reparent.picksTargetNext || (drawn !== null && reparent.targetIds.includes(drawn));
      // 行き先は面情報だけなので、点情報・線情報の真上を押したときだけ、その下の面情報を探し直す。
      const kind = drawn === null ? undefined : resolveFeatures().find((f) => f.id === drawn)?.kind;
      const coversArea = kind === FEATURE_KIND.Point || kind === FEATURE_KIND.Line;
      const fid = coversArea && !picksTarget ? featureAtPoint(world) : drawn;
      if (fid !== null) reparent.pick(fid);
    },
    [reparent, screenToWorld, resolveFeatures, featureAtPoint, targetAtPoint],
  );

  // カメラの素通し（車輪と左以外のポインタ。左ボタンは道具の入力）。
  const {
    onMapWheel,
    onMapCameraPointerDown,
    onMapCameraPointerMove,
    onMapCameraPointerUp,
    onMapCameraPointerCancel,
  } = useToolCameraPassthrough(mapCameraInput);

  if (reparent.flow === REPARENT_FLOW.Idle) return null;

  return (
    <div className="reparent-tool" data-testid="reparent-tool" data-flow={reparent.flow}>
      {/* The transparent map-input bridge mounted while selecting (教訓 5.14): forwards
          LEFT clicks to the hook (pick) AND camera-only events to the live dispatcher
          (pan / zoom keep working). **確認の板が出ているあいだは降ろす**（増分 5 の
          手直し B4）―― 板の背面で地物を選び替えられると、「何に対して答えたのか」が
          分からなくなる。 */}
      {!optionsOpen && (
        <ToolInputBridge
          className="reparent-tool__input"
          testId="reparent-input-layer"
          onMapPointerDown={onMapPointerDown}
          onMapWheel={onMapWheel}
          onMapCameraPointerDown={onMapCameraPointerDown}
          onMapCameraPointerMove={onMapCameraPointerMove}
          onMapCameraPointerUp={onMapCameraPointerUp}
          onMapCameraPointerCancel={onMapCameraPointerCancel}
        />
      )}

      {/* 案内と断りは **オプションバーの「次の一手」** が本文を出す（増分 5 の手直し B3 /
          設計書 §C.4・§B.5 の台帳 #2〜#3）。**ここに残すのは観測のミラーだけ**で、地図の
          上には描かない ―― 旧版はこの 2 つだけが `hidden` になっておらず、地図の上端に
          黒帯として出たまま、同じ文言が帯の「次の一手」にも出る **二重表示**だった
          （増分 5 の審査で指摘された残り 1 件）。ほかの 4 道具と同じ形に揃える。 */}
      <span className="reparent-tool__guide" data-testid="reparent-guide" hidden>
        {reparent.guide}
      </span>

      {reparent.message !== null && (
        <span className="reparent-tool__message" data-testid="reparent-message" hidden>
          {reparent.message}
        </span>
      )}

      {/* **3 択の作業ダイアログ**（増分 7 の中身 1・2・4・9・11）。押した部品が
          「最初に開く枝」を決める ―― ［所属を変更］は既存から選ぶ枝、［新規作成］は
          作る枝、［最上位へ］は独立の枝。器は 1 つで、確認・予告・分け残しの名前・
          進行表示もここが持つ（設計書 §B.5「作業ダイアログは器 1 種類」）。 */}
      {optionsChoice !== null && (
        <ReparentOptionsDialog
          at={anchorTime()}
          {...(onModalChange ? { onModalChange } : {})}
          {...(props.parentAbsenceNotice ? { parentAbsenceNotice: props.parentAbsenceNotice } : {})}
          {...(props.carryNotice ? { carryNotice: props.carryNotice } : {})}
          {...(props.emptiedNotice ? { emptiedNotice: props.emptiedNotice } : {})}
          {...(recordPreview ? { recordPreview: previewRecordChanges, recordPreviewRevision: previewRevision } : {})}
          {...(props.absenceCrossingNotice ? { absenceCrossingNotice: props.absenceCrossingNotice } : {})}
          {...(props.cycleNotice ? { cycleNotice: props.cycleNotice } : {})}
          {...(props.reusedDirectDomainName ? { reusedDirectDomainName: props.reusedDirectDomainName } : {})}
          {...(props.reusedDirectDomainNames ? { reusedDirectDomainNames: props.reusedDirectDomainNames } : {})}
          {...(props.recordedNameOf ? { recordedNameOf: props.recordedNameOf } : {})}
          features={resolveFeatures()}
          recordedFeatures={resolveRecordedFeatures?.()}
          plan={reparent.plan}
          initialChoice={optionsChoice}
          initialParentId={reparent.newParentId}
          carried={reparent.carriedChoice}
          eligibility={eligibility}
          message={reparent.message}
          committing={deferred.busy}
          onConfirm={confirmFromDialog}
          onCancel={() => setOptionsChoice(null)}
          onDestinationChange={setOptionsDestination}
        />
      )}

      {/* **確定の列はここには無い**（増分 5d）。オプションバーの確定欄 176px へ移した
          （設計書 §C.4 / E-2 / N-27）。地図に重ならないので K-2 の事故が構造的に
          起こり得ない。残っているのは観測だけである。 */}
      <span data-testid="reparent-target" hidden>
        {reparent.targetId === null ? '' : String(reparent.targetId)}
      </span>
      <span data-testid="reparent-parent" hidden>
        {reparent.newParentId === null ? '' : String(reparent.newParentId)}
      </span>
    </div>
  );
}

/**
 * 帯の対象欄に出す説明を、いまの年に効いている地物の一覧から引く。書式は
 * `ToolOptionBar` が公開している {@link describeOptionBarTarget}（「アアウェン州
 * （末端地物・州）」）をそのまま使う ―― 対象欄の書き方と種類の日本語は 1 か所に
 * 置き、道具ごとに写像表を作り直さない（教訓 5.29）。
 *
 * 引けなかった（その年には居ない）ときは null を返す ―― 内部 id は画面に出さない（U-1）。
 */
function describeFeatureById(
  features: readonly Feature[],
  featureId: FeatureId,
): string | null {
  const feature = features.find((f) => f.id === featureId);
  return feature === undefined ? null : describeOptionBarTarget(feature);
}

