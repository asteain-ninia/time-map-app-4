// U23 — the add-tool INTEGRATION component (FR-76 / FR-77 / FR-78, 教訓 5.2 / 5.7
// / 5.11 / 5.15).
//
// This is the layer-crossing wiring the spec's 実装方針「完了トリガーの明示配線」
// demands: the pure {@link useAddTool} hook + the pure {@link buildAddPrimitives}
// render-batch builder are USELESS until the UI actually calls them. This
// component is that call site. It binds to the single-truth session store (U16),
// and:
//   - starts / discards a session from the toolbar tool + mode (教訓 5.2 全経路):
//     a change of the active add-tool kind, leaving 追加モード, or clearing the
//     tool all funnel through the hook's `start` / `resetForSwitch`;
//   - turns map-input pointer events into `placeAt` (click) / `preview` (move),
//     converting screen→world through the injected transform port (U17);
//   - wires the line/face COMPLETE trigger (a button) and the property-form SAVE
//     trigger to the hook (教訓 5.7 完了トリガー);
//   - wires Escape→cancel and Ctrl+Z→undo (FR-78);
//   - feeds `buildAddPrimitives(session)` to the injected render sink on every
//     session change so the provisional shape is drawn (FR-78 仮表示).
//
// The component holds NO domain truth and writes the store ONLY through the
// host-supplied `onCommitted` (教訓 5.22 確定までの非破壊 / 単一の真実源).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ToolInputBridge, useToolCameraPassthrough } from '../shell/ToolInputBridge';
import { useControlKeyWatch } from '../shell/useControlKeyWatch';
import type { ScreenToWorld } from '../shell/tool-ports';
import {
  useReportDrawing,
  useReportModal,
  useReportToolPointUndo,
} from '../shell/useToolReports';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import {
  ADD_TOOL_KIND,
  canCircleWorld,
  draftLookupCoordinates,
  joinedFaceShape,
  minVerticesFor,
  chosenParentOf,
  PARENT_TOP_LEVEL,
  parentSelectableFor,
  parentSelection,
  placedVertices,
  readCircling,
  readPoleSpan,
  type AddProposal,
  type AddIdPorts,
  type AddToolKind,
  type ParentCandidate,
} from '../../domain/add/index';
import { SAME_WIDTH } from '../../domain/world-ring/pole-span';
import type { WorldCoordinate } from '../../domain/coordinate';
import { timePointKey } from '../../domain/anchor-id';
import { PROCESS_STATUS, type ProcessResult } from '../../domain/consistency/index';
import { MIN_LINE_VERTICES, type NewFeatureProperties } from '../../domain/feature';
import type { FeatureId, RingId, VertexId } from '../../domain/ids';
import type { SessionStore } from '../state/store';
import { EDIT_MODE, type SnapSettings, type ToolId } from '../state/session';

import { coerceGridSpacing } from '../../domain/basemap/grid';
import { buildAddPrimitives, type AddStyle } from '../../render/add-batch';
import type { DrawPrimitive } from '../../render/map-renderer';
import { type MapCameraInput, NOOP_MAP_CAMERA_INPUT } from '../map/index';

import { useToolKeydown } from '../shell/useToolKeydown';
import { DRAFTING_TOOL, undoesToolPoint, type ToolPointUndoChange } from '../shell/tool-keys';
import type { OptionBarStore } from '../shell/option-bar';
import { useOptionBarEpoch } from '../shell/useToolBarChrome';
import {
  DISCARD_REASON,
  DraftDiscardConfirm,
  escapeAsksBeforeDiscard,
  type DiscardReason,
} from '../shell/DraftDiscardConfirm';
import { DRAFT_DISCARD_STRINGS } from '../shell/strings';
import { formatTimePoint } from '../timeline/time-display';
import { useAddDrawingSelectionBaseline, useProjectDrawing } from '../shell/project-drawing';
import { selectionDisplacesDrawing, shouldAnnounceUnconfirmedDrawingExit } from '../shell/draft-selection';
import { useDraftGate } from '../shell/useDraftGate';
import { DRAFT_LOSS_CAUSE, useDraftTimeGate, type DraftLostHandler } from '../shell/useDraftTimeGate';

import { AddDraftStore, initialFieldsOf } from './add-draft-store';
import { CirclingButton } from './CirclingButton';
import { poleReachDeg, snapReachDeg } from './snap-reach';
import { SnapOptions } from './SnapOptions';
import { ADD_STRINGS, snapPreviewText, type SaveNavigationKind } from './strings';
import { addToolKindFor } from './tool-kind';
import type { FacesContaining } from './snap-ports';
import { ADD_PHASE, useAddTool, type AddCommittedInfo, type StartAddProcess, type StartAddProcessWithProgress } from './useAddTool';
import { useDeferredCommit, type CommitScheduler } from '../shell/useDeferredCommit';
import { processProgressText } from '../shell/process-progress';

/**
 * 打ちかけを捨ててよいかを聞いている最中の状態（増分 3 の手直し / D1）。
 * `reason` は**何が起きて聞いているか**（文言と、捨てたあとの一手が変わる）。
 * `keep` は「このままにする」を選んだときに**元へ戻す**動き（年を戻す・選択を戻す）。
 *
 * `proceed` は **「捨てる」と答えられて初めて**走る切替（道具の持ち替え・鍵を閉じる）。
 * 板が出ているあいだ切替先を構えないための片割れである（増分 5 の手直し 2 回目 ――
 * 旧版は先に切り替えてから聞いていたので、切替先の入力ブリッジが板を覆い、
 * ［続ける］がマウスで押せなかった）。年と一覧の選択は `keep` 側で戻す
 * （画面の外で起きた変化を差し止める手立てが無いため）。
 */
interface PendingDiscard {
  readonly reason: DiscardReason;
  readonly keep?: () => void;
  readonly proceed?: (discardedDraft?: string, approvedDiscard?: () => void) => void;
  readonly approvalOnly?: boolean | undefined;
}

/**
 * 板が預かっている操作の種類（預かっていなければ null）。預かるのは `proceed` を持つ板だけで、
 * 利用者自身の Escape で出た板と、選択を戻すだけの板は何も預かっていない。保存が先に終わって
 * 板が要らなくなったとき、預かっていた操作は行わず、行わなかったことを言う（B446・B489）。
 */
function heldRequestKind(pending: PendingDiscard | null): SaveNavigationKind | null {
  if (pending === null || pending.proceed === undefined) return null;
  switch (pending.reason) {
    case DISCARD_REASON.Tool:
      return 'tool';
    case DISCARD_REASON.Time:
      return 'time';
    case DISCARD_REASON.Lock:
      return 'lock';
    default:
      return 'other';
  }
}

// --- Injected ports (the layer-crossing contracts; 教訓 5.33) ----------------

/**
 * The render sink the provisional add primitives are pushed into. Backed by the
 * U17 `MapRenderer` (a thin closure over `drawBatch`) in the app, and by a spy
 * in tests. Kept minimal so the controller depends on a draw capability, not the
 * whole Canvas backend (受け入れ基準: render 接続 without coupling).
 */
export interface AddDrawSink {
  /** Draw (replace) the provisional add layer with these primitives (FR-78). */
  drawAdd(primitives: readonly DrawPrimitive[]): void;
}

export interface AddToolControllerProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  /** The U13 process-start adapter (host-bound; spec §依存 U13). */
  readonly startProcess: StartAddProcess<S>;
  readonly startProcessWithProgress?: StartAddProcessWithProgress<S>;
  /** Injected id minting (NFR 5.8). */
  readonly ids: AddIdPorts;
  /** Mint a fresh ring id (face only). */
  readonly nextRingId: () => RingId;
  /** Pointer client-coords → world (U17). */
  readonly screenToWorld: ScreenToWorld;
  /** The provisional-add render sink (U17). */
  readonly drawSink: AddDrawSink;
  /**
   * Forward the camera-only raw events (wheel + non-left pointer) from the add
   * input bridge to the live map dispatcher (bughunt: 追加描画中の中ボタンパン/
   * ホイールズーム). The bridge covers the whole map while drawing (教訓 5.14), so
   * without this the wheel / middle-button events it captures never reach the
   * dispatcher and 地図のパン/ズームが死ぬ. Optional: defaults to a no-op so a test
   * that mounts the controller without a renderer is unaffected.
   */
  readonly mapCameraInput?: MapCameraInput | undefined;
  /**
   * Host commit handler (教訓 5.11): swap the new domain state in and re-resolve
   * selection from the new feature id. REQUIRED (Codex SPECULATIVE 根治): the old
   * optional default wrote `applyCommandResult` straight into the store, silently
   * BYPASSING the host's single commit funnel (recordCommit → undo 履歴 + FR-100
   * 自動配色合成 + dirty 追跡). The live composite always supplied its own handler
   * so the default was dead code in production — but a future mount omitting the
   * prop would have skipped history recording without any signal. Making the prop
   * required moves that mistake to compile time.
   */
  readonly onCommitted: (
    result: ProcessResult<S>,
    newFeatureId: FeatureId,
    committed?: AddCommittedInfo,
  ) => void;
  /**
   * Host conflict handler (FR-62): open the conflict-resolution flow. `unperformed` は、保存の
   * 進み具合の間に頼まれて行わなかった操作（B489）。重なりの画面が閉じたら宿主が言う。
   */
  readonly onConflicts?:
    | ((
        result: ProcessResult<S>,
        proposal: AddProposal,
        unperformed?: SaveNavigationKind,
        /** 重なりの解決をやめたときに呼ぶ。点を打つ局面へ戻る（B491）。 */
        resumeDrawing?: () => void,
      ) => void)
    | undefined;
  /**
   * Report whether an add session is in progress (bughunt3). The host raises the
   * global-shortcut suspension while this is true so the controller's OWN Ctrl+Z
   * (vertex-undo, FR-78) is the only handler — the global EditUndo no longer also
   * fires (H2 二重undo). Fires `true` whenever the session is past Idle (Drawing /
   * PropertyForm / transient), `false` when it returns to Idle. The window keydown
   * listener for Ctrl+Z is registered only in Drawing, but suspending across the
   * whole non-Idle session also keeps a stray global Delete from hitting the active
   * feature while the add chrome owns the interaction (single-source boundary).
   */
  readonly onDrawingChange?: ((drawing: boolean) => void) | undefined;
  /**
   * **捨てる前の確認板が開いた／閉じた**ことを報せる口（増分 5 の手直し A4 / バグ狩り #18）。
   *
   * `add-draft-discard-confirm` は `role="alertdialog"` の本物のモーダルである。旧版は
   * どこにも報せていなかったので、**「捨てますか」を出しているあいだに Ctrl+S / Ctrl+N /
   * Ctrl+O が背後で走った**（下書きを持っている＝保存は通す、の規則がそのまま効いていた）。
   * 確認の背後で世界が動かないようにする。
   */
  readonly onModalChange?: ((open: boolean) => void) | undefined;
  /**
   * **打ちかけの下書きを捨てたことを伝える口**（増分 3 の手直し D1。バグ狩り #6 /
   * 反証 #7 / GPT #8・#10）。
   *
   * 道具を切り替える・別のファイルを開く・新規にする・読むだけにする、のどれでも
   * 打ちかけの頂点は**黙って消えていた**。これらの経路は「セッションの外側で既に
   * 遷移が済んでから」道具に届くので、遷移そのものを差し止めることはできない
   * （差し止めは書き込みの手前に関門を置く仕事＝増分 5）。**せめて黙って消さない**
   * ため、捨てた頂点の数をここから報せて状態行に出す。`count` は捨てた頂点の数。
   */
  readonly onDraftDiscarded?: ((count: number) => void) | undefined;
  /** 年の移動・設定の補正・読み込みで捨てたものを報せる口（B112）。 */
  readonly onDraftLost?: DraftLostHandler | undefined;
  /** B446・B489: 保存で確認板が不要になり、待っていた操作（持ち替え・年の移動・鍵など）が実行されなかった。 */
  readonly onPendingNavigationLost?: ((kind: SaveNavigationKind) => void) | undefined;
  /** いま Ctrl+Z で戻す相手の実行関数を宿主へ報せる口（B405。編集メニューの行き先）。 */
  readonly onToolPointUndoChange?: ToolPointUndoChange | undefined;
  /**
   * 一覧から地物を選んだあと、**下書きを片付けてから**視点をその地物へ合わせるコールバック（増分 3
   * の手直し 2 回目 / D1。設計書 §D.2）。作図中は視点を移動させない（バグ狩り #7）が、**下書きを
   * 捨てたなら合わせてよい**。捨てたあとに視点だけ動かないと、「行を押したのに何も起きない」ように
   * 見えるため。
   */
  readonly onFocusSelection?: (() => void) | undefined;
  /** Face parent candidates at the current time (FR-77); host-resolved (U10/U08). */
  readonly parentCandidates?: readonly ParentCandidate[] | undefined;
  /**
   * FR-77 / GPT #4: **いま描いた形を丸ごと含む面**の id を、**内側から外側の順**で返す口。
   * 先頭（いちばん内側）を上位領域の**既定**にする（増分 3 の手直し B2）。
   * **候補の一覧は絞らない** ―― 含んでいることは上位領域である条件ではないため。
   * 渡されなければ既定を決めない（利用者が選ぶ）。
   */
  readonly facesContaining?: FacesContaining | undefined;
  /** Nearest existing-vertex proximity resolver (FR-31; U10/U24). */
  readonly resolveProximity?: AddToolControllerOptionalPorts['resolveProximity'];
  /** FR-29: その座標が内側か境界の上にある末端地物の全部（U10。可否も文言もこの 1 本から作る）。 */
  readonly terminalsAt?: AddToolControllerOptionalPorts['terminalsAt'];
  /** 既存の頂点の、いまの記録での座標（無ければ null）。保存のときに吸着先を確かめる。 */
  readonly vertexBodyOf?: ((vertexId: VertexId) => WorldCoordinate | null) | undefined;
  /**
   * 地物の表示名を引く（増分 3）。吸着の予告「『アルラーク国』の頂点に合わせます」に使う。
   * 引けなければ内部 id は**出さない**（U-1）。
   */
  readonly featureNameOf?: ((featureId: FeatureId) => string | null) | undefined;
  /**
   * 保存を遅延させるための差し込み口（進行表示のため。B39 の修正）。テストでは同期実行する実装を
   * 差し込む（`useDeferredCommit` の注記）。省略時は 1 フレーム描画してから実行する。
   */
  readonly commitScheduler?: CommitScheduler | undefined;
  /**
   * オプションバー（設計書 §C.4）。道具名・対象・次の一手・設定・確定をここへ押し込む。
   * **確定ボタンは地図の中に置かない**（K-2 の事故が構造的に起こり得ない ―― U-10 の
   * 「全ツールで同じ場所」は帯の確定欄 176px が引き受ける）。
   */
  readonly optionBar?: OptionBarStore | undefined;
  /**
   * 「吸着 ▾」の開閉を通知するコールバック（増分 5 の手直し A4 / GPT #4）。**開いているあいだは
   * キーボード入力の受け手が `popover` になる**ため、ポップオーバーの背後で Ctrl+Z・Delete・道具の
   * 単キー・保存が実行されない。渡さないと従来どおり通知されない（操作が背後へ抜ける）ため、合成
   * ルートは必ず渡すこと。
   */
  readonly onSnapPopoverOpenChange?: ((open: boolean) => void) | undefined;
  /**
   * 形を確定したあとの素性入力を **右パネルの素性欄**へ渡すための仕組み（N-15 / 設計書 §C.2 の
   * 27）。地図の中央に浮かぶフォームを廃止するための最小限の連携。
   */
  readonly addDraft?: AddDraftStore | undefined;
  /** Provisional draw style override (e.g. project theme). */
  readonly style?: AddStyle | undefined;
}

interface AddToolControllerOptionalPorts {
  readonly resolveProximity?:
    | ((raw: WorldCoordinate, tool: AddToolKind) => import('./useAddTool').AddProximityCandidate | null)
    | undefined;
  readonly terminalsAt?:
    | ((coordinate: WorldCoordinate) => readonly import('./useAddTool').AddTerminalHit[])
    | undefined;
}

/**
 * The add-tool controller. Mount it once inside the shell overlay; it renders the
 * provisional-add chrome (complete button / property form) and drives the whole
 * add interaction. It returns the map-input handlers the host wires onto the map
 * input layer (教訓 5.14 — the input layer owns pointer events).
 */
export function AddToolController<S>(props: AddToolControllerProps<S>): JSX.Element | null {
  const {
    store,
    startProcess,
    ids,
    nextRingId,
    screenToWorld,
    drawSink,
    parentCandidates,
    facesContaining,
    resolveProximity,
    terminalsAt,
    featureNameOf,
    optionBar,
    addDraft,
    style,
  } = props;
  const onDraftDiscarded = props.onDraftDiscarded;
  const onDraftLost = props.onDraftLost;
  const onFocusSelection = props.onFocusSelection;
  const mapCameraInput = props.mapCameraInput ?? NOOP_MAP_CAMERA_INPUT;

  const mode = useStore(store, (s) => s.mode);
  const activeTool = useStore(store, (s) => s.activeTool);
  const currentTime = useStore(store, (s) => s.currentTime);
  const gridSpacingRaw = useStore(store, (s) => s.projectSettings.gridSpacingDeg);
  const gridSpacing = coerceGridSpacing(gridSpacingRaw);

  // The host commit handler is REQUIRED (Codex SPECULATIVE 根治): the controller
  // never writes the store itself — every commit goes through the host's single
  // funnel (App: recordCommit → undo 履歴 + FR-100 自動配色 + dirty)。
  const hostOnCommitted = props.onCommitted;
  const activeFeature = useStore(store, (s) => s.activeFeature);
  const prevActiveRef = useRef<FeatureId | null>(activeFeature);
  const [pendingDiscard, setPendingDiscardState] = useState<PendingDiscard | null>(null);
  const pendingRef = useRef<PendingDiscard | null>(null);
  const setPendingDiscard = useCallback((next: PendingDiscard | null) => {
    // 保存の終わりと利用者の答えが同じ描画の間に来ても、最新の意思を読む。
    pendingRef.current = next;
    setPendingDiscardState(next);
  }, []);
  const onPendingNavigationLost = props.onPendingNavigationLost;
  // **保存が選択を新しい面へ移すのは、利用者が別の地物を選んだのではない**（B116）。先に基準を進めて、
  // 下の見張りに自分の確定を「別の地物を選んだ」と読ませない。
  //
  // 順序に頼れないのは、React の中で更新の順番が割れるから。保存は 1 コマ遅れて（イベントの外で）走るので、
  // ストアの選択の更新は同期の順番で先に描かれ、`discard()` の「待機へ戻す」はそのあとになる。その 1 回の描画だけ
  // 「選択は新しい面、下書きはまだある」に見えて「描きかけを捨てますか」の板が開き、次の描画で畳まれていた。
  // 板は保存のたびに 40〜50ms 画面に出て（実測）、そのあいだ鍵盤の持ち主が `modal` になり、直後の Ctrl+S が断られた。
  const onCommitted = useCallback<typeof hostOnCommitted>(
    (result, featureId, committed) => {
      const unperformed = heldRequestKind(pendingRef.current);
      prevActiveRef.current = featureId;
      hostOnCommitted(result, featureId, committed);
      // 保存が先に完了すると、待っていた「捨てる」確認は後処理で消える。古い移動を自動実行して
      // 保存直後の選択を変えてしまうことはせず、実行しなかったことを通知する。持ち替えと年の
      // 移動だけでなく、鍵や測量など、板が保持していた操作ならどれでも通知する（B489）。
      if (result.status === PROCESS_STATUS.Committed && unperformed !== null) {
        onPendingNavigationLost?.(unperformed);
      }
    },
    [hostOnCommitted, onPendingNavigationLost],
  );
  // 保存が重なりで止まっても同じ（B489）。ダイアログが保持していた操作は行わない。メッセージを
  // 表示するのは重なり解消画面が閉じた後なので（その前に表示すると、解消・取りやめの文に
  // 上書きされる）、呼び出し元へ一緒に渡す。重なりの解決をやめたら、道具を初期化する（描いた
  // 点をすべて破棄する）代わりに、点の入力状態へ戻る関数も一緒に渡す（B491）。フックより先に
  // 作成する ref なので、戻る関数は ref 経由で参照する。
  const resumeDrawingRef = useRef<() => void>(() => undefined);
  const hostOnConflicts = props.onConflicts;
  const onConflicts = useCallback<NonNullable<typeof hostOnConflicts>>(
    (result, proposal) => {
      hostOnConflicts?.(result, proposal, heldRequestKind(pendingRef.current) ?? undefined, () =>
        resumeDrawingRef.current(),
      );
    },
    [hostOnConflicts],
  );

  const snapSettings = useStore(store, (s) => s.snapSettings);

  const captureSaveGuard = useCallback(() => {
    const captured = store.getState();
    // 年を動かさない書き込みは下書きの関門を通るので、保存の照合も同じ値で行う。
    const capturedTimeKey = timePointKey(captured.currentTime);
    const fields = addDraft?.readReplacementFields();
    return (): boolean => {
      const live = store.getState();
      return live.domain === captured.domain && timePointKey(live.currentTime) === capturedTimeKey &&
        live.projectLoadNonce === captured.projectLoadNonce && live.mode === captured.mode &&
        live.activeTool === captured.activeTool && live.activeFeature === captured.activeFeature &&
        addDraft?.readReplacementFields() === fields;
    };
  }, [store, addDraft]);

  const add = useAddTool<S>({
    currentTime,
    gridSpacing,
    ids,
    nextRingId,
    startProcess,
    ...(props.startProcessWithProgress === undefined ? {} : { startProcessWithProgress: props.startProcessWithProgress, captureSaveGuard }),
    onCommitted,
    onConflicts,
    ...(resolveProximity ? { resolveProximity } : {}),
    ...(terminalsAt ? { terminalsAt } : {}),
    ...(props.vertexBodyOf ? { vertexBodyOf: props.vertexBodyOf } : {}),
  });

  resumeDrawingRef.current = add.resumeDrawing;

  // --- 教訓 5.2 全経路で破棄: the active add-tool kind is derived from the toolbar
  // tool + the mode. When it CHANGES (tool switch / mode switch / clear), funnel
  // through start / resetForSwitch so no transient state leaks across the
  // transition. A single effect keyed on the resolved kind is the one place this
  // decision lives.
  const activeKind: AddToolKind | null =
    mode === EDIT_MODE.Add ? addToolKindFor(activeTool) : null;
  const prevKindRef = useRef<AddToolKind | null>(null);

  // 入力途中の量（頂点の数）を控えとして保持する。捨てる瞬間に「何を捨てたか」を表示するために
  // 必要で、捨てたあとでは数えられない（教訓 5.18: 0 も真の値なので長さで見る）。
  const draftSizeRef = useRef(0);
  // **重なりで止まっている間（ConflictPaused）は 0 と数える**（増分 8E / V13 ⑦）。この頂点は
  // もう「描きかけ」ではない ―― 保存を押して確定の手続きに渡したものである。重なり解決で
  // 適用されれば記録に入り、やめれば板の側が「やめた」ことを言って点を打つ局面へ戻す（B491。戻った後は
  // また描きかけとして数える）。適用したときは宿主が道具を構え直す（`useConflictHandlers` の
  // `reArmActiveTool`）ので、ここで数えていると **適用した直後に
  // 「描きかけの頂点 4 個を捨てました」と嘘をつき**、状態行の「重なりを解消しました」を
  // 上書きしていた（実機の E2E で確認）。
  const drawnCount = add.session === null ? 0 : placedVertices(add.session).length;
  draftSizeRef.current =
    add.phase === ADD_PHASE.ConflictPaused
      ? 0
      : add.phase === ADD_PHASE.PropertyForm
        ? (add.draft?.vertices.length ?? 0)
        : drawnCount;

  // 道具を持ち替える前の道具（「このままにする」で戻す先）。`activeKind` は面／線／点の
  // 3 値しか持たないので、戻すには `ToolId` そのものが要る。
  const prevToolRef = useRef<ToolId | null>(activeTool);
  // 形を確定した後か（属性を入力している段階と、その保存が拒否された段階）。破棄すると、描いた形と入力した
  // 内容を失う。
  const shapeConfirmed = add.phase === ADD_PHASE.PropertyForm || add.phase === ADD_PHASE.Rejected;
  // 素性欄の入力途中の内容（年の移動・読み込みで捨てたものを表示するときに参照する）。この状態から
  // 離れたらリセットする。
  const propertiesDirtyRef = useRef(false);
  const onPropertiesDirtyChange = useCallback((dirty: boolean) => {
    propertiesDirtyRef.current = dirty;
  }, []);
  useEffect(() => {
    if (!shapeConfirmed) propertiesDirtyRef.current = false;
  }, [shapeConfirmed]);
  /** 形を確定した後に捨てると失うもの（破棄の確認の本文。B774）。 */
  const heldText = (): string =>
    DRAFT_DISCARD_STRINGS.held(
      add.session?.tool === ADD_TOOL_KIND.Point
        ? DRAFT_DISCARD_STRINGS.heldPoint
        : DRAFT_DISCARD_STRINGS.heldShape(drawnCount),
      propertiesDirtyRef.current,
      addDraft?.typedName() ?? '',
    );
  /** いま捨てると失うものの文。確定したあとの形は頂点の数で言わない。 */
  const describeDraft = (): string => {
    if (shapeConfirmed) {
      return propertiesDirtyRef.current
        ? DRAFT_DISCARD_STRINGS.discardedShapeAndTyped
        : DRAFT_DISCARD_STRINGS.discardedShape;
    }
    return draftSizeRef.current > 0 ? DRAFT_DISCARD_STRINGS.discarded(draftSizeRef.current) : '';
  };
  // 道具の持ち替えの effect は局面の変化では張り替わらないので、捨てる瞬間の文は写しで読む。
  const describeDraftRef = useRef(describeDraft);
  describeDraftRef.current = describeDraft;
  const shapeConfirmedRef = useRef(shapeConfirmed);
  shapeConfirmedRef.current = shapeConfirmed;
  const projectLoadNonce = useStore(store, (s) => s.projectLoadNonce);
  const loadNonceRef = useRef(projectLoadNonce);
  useEffect(() => {
    // **ファイルを開いた・新規にした**（B112）。読み込みは道具と鍵を同じコミットで畳むので、この下の
    // 枝には鍵を閉じたのと同じに見える。世代の印で先に見分け、聞かずに捨てて言う（教訓 5.96）。
    if (loadNonceRef.current !== projectLoadNonce) {
      loadNonceRef.current = projectLoadNonce;
      const what = describeDraft();
      setPendingDiscard(null);
      prevKindRef.current = activeKind;
      prevToolRef.current = activeTool;
      prevActiveRef.current = store.getState().activeFeature;
      if (activeKind === null) add.resetForSwitch();
      else add.start(activeKind);
      if (what !== '') {
        onDraftLost?.(what, DRAFT_LOSS_CAUSE.ProjectSwitched, store.getState().currentTime);
      }
      return;
    }
    const prev = prevKindRef.current;
    if (activeKind === prev) return;
    // **道具の持ち替え・鍵の開け閉めでも、確定できる打ちかけは黙って捨てない**
    // （増分 5 の手直し A3 / 設計書 §D.7。Fable・反証 Opus・GPT の 3 者が一致した指摘）。
    //
    // 年や一覧の選択と同じ扱いにする ―― どれも **作図の外側で起きた遷移**で、打ちかけは
    // その道具・その鍵のもとで打たれている。「このままにする」を選べば道具（鍵）を元へ
    // 戻す。ここでは `prevKindRef` を進めないので、戻した瞬間に素通りする。
    //
    // **素性を入力している局面でも聞く**（B406 所有者裁定 2026-12-22）。形を確定して
    // 名前を打っている途中の持ち替え・鍵で、形と打った内容が聞かずに消えていた。
    // 重なり競合で止まっている局面（`ConflictPaused`）では聞かない ―― そこで道具が
    // 入れ替わるのは利用者の操作ではなくアプリ自身の再武装で、確認を出すと再武装が
    // 確認待ちで止まる（実データの探索で踏んだ）。局面が競合側へ移っているので、
    // 下の述語はその間だけ偽になる。
    if (prev !== null && asksBeforeLosing) {
      // **板が出ている間は基準（`prevKindRef` / `prevToolRef`）を進めない**（年・選択の
      // 見張りと同じ理由。3 回目の手直し）。進めてしまうと、戻した動き自体が新しい変化に
      // 見えて板が閉じない。
      //
      // **「聞かない」と決めた枝では、板が出ていても後始末は必ず走らせる**（上の `if` に
      // 入らなかった場合）。手前で一律に降りると、重なり競合で止まったセッションが
      // 片付かないまま残り、入力層がどこにも無い状態で固まる（実データの探索で踏んだ）。
      const restore = prevToolRef.current;
      const before = store.getState();
      const locked = before.mode === EDIT_MODE.View;
      // **切替先はまだ構えない**（増分 5 の手直し 2 回目）。板が出ているあいだ切替先が
      // 構えられていると、その道具の入力ブリッジ（`z-index: 1`）が板の上に乗って
      // ［続ける］がマウスで押せず、板の外の地図クリックが切替先へ届いて対象を掴んだ。
      // ここで元の道具（と鍵）へ戻し、切替先は「捨てる」と答えられて初めて構える。
      const intended = before.activeTool;
      // 鍵を閉じたのなら、まず開ける（`setMode` は道具を外すので順序が要る）。
      if (locked) store.getState().setMode(EDIT_MODE.Edit);
      store.getState().setActiveTool(restore);
      // **既に別の理由で板が出ているなら、理由は書き換えない**（年や一覧の選択で出て
      // いる板の途中で道具が動いた場合）。戻すところまでは同じようにやる ―― ここで
      // 素通りさせて後片付けへ落とすと、答える前に下書きが黙って消える。
      if (pendingRef.current !== null) return;
      setPendingDiscard({
        reason: locked ? DISCARD_REASON.Lock : DISCARD_REASON.Tool,
        // 「続ける」は文字どおり何もしない（もう戻してある）。
        proceed: () => {
          const st = store.getState();
          if (locked) {
            st.setMode(EDIT_MODE.View);
            return;
          }
          st.setActiveTool(intended);
        },
      });
      return;
    }
    const previousTool = prevToolRef.current;
    prevKindRef.current = activeKind;
    prevToolRef.current = activeTool;
    // 追加のツールを終了するのと同時に選択が変わったとき（右クリックの［分割］など。B386）、下の監視処理に
    // 「描きかけのまま一覧で別の地物を選んだ」と誤認させない（誤認すると、操作していないのに視点がその地物へ
    // 移動してしまう）。
    if (activeKind === null) prevActiveRef.current = activeFeature;
    const lost = draftSizeRef.current;
    if (shapeConfirmedRef.current) {
      // 素性を入力している間は確認せずに捨てる方針のまま、頂点の数ではなく描いた形と入力した内容で
      // 表示する（B406）。アプリ自身の構え直しでは表示しない。
      const what = describeDraftRef.current();
      if (what !== '' && shouldAnnounceUnconfirmedDrawingExit(previousTool, store.getState(), 1)) {
        onDraftLost?.(what, DRAFT_LOSS_CAUSE.ToolSwitched, store.getState().currentTime);
      }
    } else if (shouldAnnounceUnconfirmedDrawingExit(previousTool, store.getState(), lost)) {
      onDraftDiscarded?.(lost);
    }
    if (activeKind === null) {
      // Left 追加モード or cleared the tool: discard the session (教訓 5.2 (d)/(e)).
      add.resetForSwitch();
    } else {
      // Entered / switched to an add tool: start a fresh session (start replaces
      // any 残存 — 教訓 5.2 (a) / (d)).
      add.start(activeKind);
    }
    // We key on the resolved kind only so the start/reset fires exactly on a kind
    // transition, never on every render (`add`'s callbacks are stable enough here).
  }, [activeKind, projectLoadNonce]);

  // --- 保存のあとは **待機（構えているが描いていない）** に戻す（増分 3 の手直し D3 / GPT #9）。
  //
  // 以前はここで空のセッションを即座に張り直していた。ところが「作図中」であるあいだ
  // 追加の道具が **大域の取り消しを占有する**（`onDrawingChange(true)` がホストの
  // ショートカットを止める）ので、**保存した直後に Ctrl+Z を押しても追加が取り消せなかった**
  // ―― 空の下書きに対する Ctrl+Z はセッションを畳んで構え直すだけで終わる。設計書 §E.1 の
  // V1/V2 が数えている「確定後 Ctrl+Z 1 手」に反する。
  //
  // いまは **道具を構えているが待機している**状態を持ち、最初の地図クリックで作図を始める
  // （`onMapPointerDown`）。待機中は大域の取り消しが生きているので、Ctrl+Z は「いま保存した
  // 追加」に効く。受け入れ基準 6「保存（確定）→ 再度追加開始」は、道具を構えたままで
  // 次の 1 点を打てば作図が始まる、という形で満たされる。
  const armed = activeKind !== null && add.phase === ADD_PHASE.Idle && add.session === null;

  // --- D1: 年が動いた / 一覧で別の地物を選んだ（設計書 §D.2）--------------------
  //
  // どちらも **作図の外側で起きる遷移**で、打ちかけの下書きはその年・その選択のもとで
  // 打たれている。年が変われば吸着した相手が居ないかもしれないし（GPT #8）、一覧で
  // 選び直したなら利用者の関心はもう別の地物にある。**黙って残さない・黙って消さない。**
  // **年は月・日まで見る**（B43）。同じ年の中で 3 月 → 9 月と動いても、下書きと吸着した頂点 id は
  // 持ち越さない。年の関門は輪郭・穴あけ・分けると共有の `useDraftTimeGate`（B112）。
  // 選択そのものと基準（`prevActiveRef`）は、保存の口を包むために上で読んでいる。

  const cancelAction = add.cancel;
  const canCompleteNow = add.canComplete;
  // **重なりで止まっている間は「打ちかけ」と数えない**（増分 8E。上の draftSizeRef と同じ理由）。
  // 重なり解決で適用すると、宿主は追加した面へ選択を移す（教訓 5.11）。そのときここが
  // 打ちかけありと読むと、**適用した直後に「描きかけを捨てますか」の板が出て**、地図も道具も
  // 押せなくなっていた（実機の E2E で確認）。止まっている頂点の行き先を決めるのは重なり解決の
  // 板であって、この見張りではない。
  // 保存が断られた局面は数える。点と打った内容はまだ道具が持っていて、［戻って編集］で続けられる。
  const hasDraftNow =
    add.phase !== ADD_PHASE.ConflictPaused &&
    ((add.session?.vertices.length ?? 0) > 0 || shapeConfirmed);
  /**
   * 捨てる前に聞く描きかけか。確定できる点数まで来ていれば、点を打つ局面・素性を入れる局面（B406）・断られた
   * 局面のどれでも聞く。道具の持ち替え・鍵・年・選択・窓を閉じる・書類の入れ替えは、全部これを読む。
   */
  const asksBeforeLosing = hasDraftNow && (canCompleteNow || shapeConfirmed);
  useProjectDrawing(store, () =>
    asksBeforeLosing ? add.draft ?? add.session?.vertices ?? null : null,
  );
  // B424 の残り: 終了側が「選択が基準へ戻るだけか」を判定できるよう、基準を生で公開する。
  useAddDrawingSelectionBaseline(store, () => prevActiveRef.current);

  // 捨てる前の確認（D1。増分 2 の N-04（素性欄の下書き）と同じ器の形）。
  //
  // **閾値は「確定できる点数」**（設計書 §D.2）。それ以上なら聞く（作り直すのに手間が
  // かかる形なので）、以下なら黙って捨てずに **報せて**片付ける。
  //
  // `keep` は「このままにする」を選んだときに元へ戻す動き（選択を戻す等）。無ければ
  // 何も戻さない（Escape のように、そもそも何も変わっていない経路）。
  useDraftGate(store, (proceed, _retainTool, reason, approvalOnly) => {
    if (reason === DISCARD_REASON.Lock && pendingRef.current !== null) return activeKind !== null;
    if (activeKind === null || !asksBeforeLosing) return false;
    setPendingDiscard({ reason: reason ?? DISCARD_REASON.Tool, proceed, approvalOnly });
    return true;
  });

  useDraftTimeGate({
    store,
    isBoardOpen: () => pendingRef.current !== null,
    hasDraft: hasDraftNow,
    asks: asksBeforeLosing,
    // 「このままにする」は何もしない（年はまだ動いていない）。下書きは打った年のものなので、
    // 年だけ進めて残すと「別の年の頂点で作った形」を保存することになる（GPT #8）。
    onAsk: (moveTime) => {
      setPendingDiscard({
        reason: DISCARD_REASON.Time,
        proceed: () => {
          moveTime();
          if (activeKind !== null) add.start(activeKind);
        },
      });
    },
    onDiscardSilently: () => {
      const what = describeDraft();
      cancelAction();
      return what;
    },
    onMovedAfterDiscard: (what) => {
      if (what !== '') onDraftLost?.(what, DRAFT_LOSS_CAUSE.TimeMoved, store.getState().currentTime);
    },
    onRangeClamped: (time) => {
      const what = describeDraft();
      setPendingDiscard(null);
      cancelAction();
      if (activeKind !== null) add.start(activeKind);
      if (what !== '') onDraftLost?.(what, DRAFT_LOSS_CAUSE.RangeClamped, time);
    },
  });

  useEffect(() => {
    const prev = prevActiveRef.current;
    if (prev === activeFeature) return;
    // 年の監視と**同じ理由**で、板が出ている間は基準を進めない（3 回目の修正）。進めると「続ける」
    // で選択を戻したときに板が開き直り、選択が往復する。
    if (pendingRef.current !== null) return;
    // 描きかけがある間に選択を外しただけでは基準を更新しない（B424）。更新すると、同じ地物を選び
    // 直したときに「別の地物を選んだ」と判定して確認・破棄してしまう。追加のツールには保持中の
    // 地物が無いため、分割などの `held` の代わりに、最後に選んでいた地物を基準として残す。
    // 描きかけが無いときは空に更新する（未選択で描き始めたのに、以前に選んでいた地物だけ
    // 特別扱いにならないようにするため）。
    if (activeFeature === null) {
      if (!hasDraftNow) prevActiveRef.current = null;
      return;
    }
    const displaced = selectionDisplacesDrawing(prev, activeFeature);
    if (displaced && asksBeforeLosing) {
      // 「このままにする」＝選択を戻す（視点も動かさない）。
      setPendingDiscard({
        reason: DISCARD_REASON.Select,
        keep: () => {
          store.getState().setActiveFeature(prev);
        },
      });
      return; // ここでは `prevActiveRef` を進めない。
    }
    prevActiveRef.current = activeFeature;
    if (!displaced) return; // 選択を外しただけ。
    if (!hasDraftNow) return;
    const lost = draftSizeRef.current;
    cancelAction();
    if (lost > 0) onDraftDiscarded?.(lost);
    onFocusSelection?.();
    // **板が閉じたら見直す**（`pendingDiscard`）。板が開いたまま別の経路で閉じると基準が古いまま残り、
    // 次の 1 点目が「別の地物を選んだ」と読まれて捨てられる。
  }, [
    activeFeature,
    hasDraftNow,
    asksBeforeLosing,
    pendingDiscard,
    cancelAction,
    onDraftDiscarded,
    onFocusSelection,
    store,
  ]);

  // --- 教訓 5.5: re-validate the chosen face parent when the candidate set changes
  // (a time change can drop a covering parent). Runs only while a session exists.
  useEffect(() => {
    if (add.session === null) return;
    if (parentCandidates === undefined) return;
    add.revalidateParentSelection(parentCandidates);
    // Keyed on the candidate set only: re-validation must run when the candidates
    // change (a time change), not on unrelated re-renders.
  }, [parentCandidates, add.session, add.revalidateParentSelection]);

  // --- Feed the provisional add primitives to the render sink on every session
  // change (FR-78 仮表示; the render layer subscribes to the session, not React's
  // re-render path, but the controller is the bridge that pushes the batch).
  useEffect(() => {
    drawSink.drawAdd(buildAddPrimitives(add.session, style));
  }, [add.session, drawSink, style]);

  // --- Keyboard: Escape→cancel, Ctrl+Z→undo (FR-78).
  //
  // **増分 5 の手直し A2: 素性を入力している局面でも Escape を受ける。** 旧版は
  // `phase !== Drawing` で降りていたので、形を確定して名前を打つ局面には **このリスナーが
  // 居なかった**。大域の側も焦点が入力欄にあると `focus-guard` が落とすので、**Escape を
  // 誰も受けない**（押しても何も起きない）状態ができていた ―― §D.4 の「連打すれば必ず
  // 素の状態に戻る」が、いちばん抜けにくい局面で破れていた（バグ狩り #3）。
  useToolKeydown({
    active: add.phase === ADD_PHASE.Drawing || add.phase === ADD_PHASE.PropertyForm ||
      add.phase === ADD_PHASE.Rejected,
    confirmOpen: () => pendingRef.current !== null,
    escapeInEditable: true,
    onEscape: (e, { inEditable, target }) => {
      // **確認の板が開いていたら、まずそれに答える**（設計書 §D.4「Esc の階段」）。
      //
      // 答え方は **なぜ聞いているか**で変わる。年や選択が動いたから聞いている板は、
      // Escape ＝「このままにする」（元へ戻す動きも走る）―― 外で起きたことを取り消す
      // のが Escape の意味だからである。逆に **利用者自身が Escape で「やめる」と
      // 言ったために出ている板**（`reason === 'escape'`）は、Escape ＝「はい、捨てる」
      // にする。ここを「このままにする」にすると、Escape を押すたびに板が開いては
      // 閉じるだけで **いつまでも素の状態に戻れない**（§D.4 の保証が破れる）。
      const pending = pendingRef.current;
      if (pending !== null) {
        e.preventDefault();
        if (pending.reason === DISCARD_REASON.Escape) {
          setPendingDiscard(null);
          const lost = draftSizeRef.current;
          const what = describeDraftRef.current();
          const inPropertyForm = add.phase === ADD_PHASE.PropertyForm;
          add.cancel();
          if (inPropertyForm && what !== '') {
            onDraftLost?.(what, DRAFT_LOSS_CAUSE.ToolSwitched, store.getState().currentTime);
          } else if (lost > 0) onDraftDiscarded?.(lost);
          return;
        }
        pending.keep?.();
        setPendingDiscard(null);
        return;
      }
      // **点を打っている局面では、文字の欄の中の Escape を受けない**（B401）。右の欄や
      // 一覧の絞り込みの欄で押した Escape は、その欄から抜ける打鍵であって描きかけを
      // 捨てる打鍵ではない（分ける・穴あけは前からそうで、追加だけが受けていた）。
      // 名前を打つ局面だけは道具の欄が右の欄にあるので、欄の中でも受ける（A2）。
      if (inEditable && add.phase !== ADD_PHASE.PropertyForm) return;
      e.preventDefault();
      // 断られた画面の Escape は［戻って編集］と同じ。重なりの解決をやめたときと揃える（B491）。
      if (add.phase === ADD_PHASE.Rejected) {
        add.resumeDrawing();
        return;
      }
      // **素性に打ちかけがあれば欄の外でも 1 度聞く**（B401、設計書 §D.4.1）。空の種別欄や
      // 地図に焦点を移しても、先に打った名前は残っている。
      if (escapeAsksBeforeDiscard(
        add.phase === ADD_PHASE.PropertyForm && propertiesDirtyRef.current,
        inEditable,
        target?.pristine === true,
      )) {
        setPendingDiscard({ reason: DISCARD_REASON.Escape });
        return;
      }
      // **素性を入力している局面**（形は確定済み・欄は空）は、Escape ＝「やめる」。
      // ここで形の確認をもう一度出すと、欄を空にしただけの利用者が抜けられなくなる。
      if (add.phase === ADD_PHASE.PropertyForm) {
        const what = describeDraftRef.current();
        add.cancel();
        if (what !== '') {
          onDraftLost?.(what, DRAFT_LOSS_CAUSE.ToolSwitched, store.getState().currentTime);
        }
        return;
      }
      // **確定できる点数以上の打ちかけは確認してから捨てる**（設計書 §D.2 / D1）。
      // Escape はいちばん押しやすい打鍵なので、確定できる形（＝作り直すのに手間がかかる
      // 形）まで来ていたら 1 度聞く。それ未満は聞かない（押し直せば済む）。
      if (add.canComplete) {
        setPendingDiscard({ reason: DISCARD_REASON.Escape });
        return;
      }
      add.cancel();
      return;
    },
    onOtherKey: (e) => {
      // ここから下は **作図中だけ**の打鍵である（素性入力の局面では Enter は素性欄の
      // 保存、Ctrl+Z は大域の取り消しであって、道具のものではない）。
      if (add.phase !== ADD_PHASE.Drawing) return;
      // **Enter で確定**（設計書 §I.2 の「作図中」の表 / 「次の一手」欄の案内文）。
      // 案内している打鍵が実際に効かないのは、現状分析 C1 と同じ「文言だけがあって実体が
      // 無い」型の欠陥である（教訓 5.7）。確定できない状態では押しても何も起きない
      // （`completeShape` が形の関門で断り、理由を出す）。
      if (e.key === 'Enter') {
        e.preventDefault();
        add.completeShape();
        return;
      }
      if (undoesToolPoint(DRAFTING_TOOL.Add, e)) {
        e.preventDefault();
        add.undo();
      }
    },
    deps: [add.phase, add.cancel, add.undo, add.completeShape, add.canComplete, add.resumeDrawing, onDraftDiscarded, onDraftLost, store],
  });

  // --- bughunt3 (H2): report the in-progress add to the host so it suspends the
  // GLOBAL shortcut dispatcher while this controller owns Ctrl+Z. The global
  // useShortcuts listener registers BEFORE this controller's (mount vs. phase-change),
  // so it would fire EditUndo FIRST and a tool-side stopImmediatePropagation could not
  // unwind it — suspending the global path entirely is the only robust fix (教訓 5.29
  // 単一真実源: the host derives shortcutsSuspended = modalOpen || toolDrawing). The
  // session phase here is that single truth; we only mirror it up (no duplicate state).
  const onDrawingChange = props.onDrawingChange;
  // 待機中（構えているが 1 点も打っていない）は **大域の取り消しを止めない**（D3 / GPT #9）。
  // 止めると保存直後の Ctrl+Z が「いま保存した追加」に届かない。
  //
  // **増分 5 の探索で穴が見つかった**（2026-09-06）。旧版は `phase !== Idle` だけを見て
  // いたが、**重なり競合の板を閉じたあとの再武装は `Drawing` で 0 点**なので、
  // 「構えているだけ」なのに鍵盤を取っていた ―― 実データで面を置いて競合が出て、
  // 板を閉じた直後の Ctrl+Z が効かない、という形で出る。手順のある 5 道具に入れたのと
  // 同じ規則（**下書きを持っているときだけ**）をここにも通す。
  const ownsDrawingKeys =
    add.phase !== ADD_PHASE.Idle &&
    (add.phase !== ADD_PHASE.Drawing || (add.session?.vertices.length ?? 0) > 0);
  // 1 点目の描画が見えた直後の Ctrl+Z も、大域に届く前に道具へ渡す。
  useReportDrawing('layout', onDrawingChange, ownsDrawingKeys);

  // B405: 編集メニューの「元に戻す」の実行先。点を打っている最中で確認ダイアログが出ていない
  // 間だけ、Ctrl+Z と同じ直前の点を取り消す処理を登録する（属性入力の段階では登録しない）。
  const onToolPointUndoChange = props.onToolPointUndoChange;
  const addPointUndo =
    add.phase === ADD_PHASE.Drawing &&
    (add.session?.vertices.length ?? 0) > 0 &&
    pendingDiscard === null
      ? add.undo
      : null;
  useReportToolPointUndo(onToolPointUndoChange, DRAFTING_TOOL.Add, addPointUndo);

  // --- Map-input handlers the host wires onto the input layer (教訓 5.14). A click
  // places a vertex (placeAt); pointer move updates the cursor-follow preview.
  const pendingMoveRef = useRef<{
    clientX: number;
    clientY: number;
    ctrlKey: boolean;
  } | null>(null);
  const moveFrameRef = useRef<number | null>(null);
  // 未処理の移動とは別に、地図上の最後のカーソル位置を記憶する。Ctrl キーの状態だけが変わった
  // 場合でも、この位置で予告を再計算する。
  const lastPointerRef = useRef<typeof pendingMoveRef.current>(null);

  const reachDegAt = useCallback(
    (x: number, y: number): number => snapReachDeg(screenToWorld, snapSettings.tolerancePx, x, y),
    [screenToWorld, snapSettings.tolerancePx],
  );
  const poleReachDegAt = useCallback(
    (e: Parameters<typeof poleReachDeg>[2]): number => poleReachDeg(screenToWorld, snapSettings, e),
    [screenToWorld, snapSettings],
  );

  const onMapPointerDown = useCallback(
    (e: { clientX: number; clientY: number; button?: number; ctrlKey?: boolean }) => {
      if (add.phase !== ADD_PHASE.Drawing && !armed) return;
      // Left button only (button 0 / unspecified in synthetic events).
      if (e.button !== undefined && e.button !== 0) return;
      // **予約されているカーソル移動を捨てる**（D9 の間引きと置く動作の順序）。押した瞬間に
      // 未処理の移動が残っていると、置いたあとでそれが走り、**置いたときに出した断りの理由を
      // 「カーソルが動いた」とみなして消してしまう**（実アプリの E2E がこれで落ちた）。
      // 置く動作は、それより前のカーソル移動をすべて置き換える。
      if (moveFrameRef.current !== null) {
        cancelAnimationFrame(moveFrameRef.current);
        moveFrameRef.current = null;
      }
      pendingMoveRef.current = null;
      lastPointerRef.current = { clientX: e.clientX, clientY: e.clientY, ctrlKey: e.ctrlKey === true };
      // **待機からの 1 点目で作図を始める**（D3）。`start` は写しも同じ入力の中で
      // 更新するので、続けて `placeAt` を呼んでよい。
      if (armed && activeKind !== null) add.start(activeKind);
      // `Ctrl` を押している間は吸着を切る（設計書 §I.2 / C6）。押した瞬間の状態をキー入力の
      // 購読ではなくイベント自身から読むので、フォーカスがどこにあっても食い違わない。
      add.placeAt(screenToWorld(e.clientX, e.clientY), e.ctrlKey === true, reachDegAt(e.clientX, e.clientY), poleReachDegAt(e));
    },
    [add.phase, add.placeAt, add.start, armed, activeKind, screenToWorld, reachDegAt, poleReachDegAt],
  );

  // **カーソル移動は 1 フレームに 1 回へまとめる**（増分 3 の手直し D9 / GPT #11 / B34）。
  // 移動のたびに吸着の当たり判定と React の状態更新が走る。実データ（頂点 70,268 個）で
  // 許容 50px のときは 1 移動あたり 0.57ms（既定 12px では 0.08ms）を実測しており、
  // 高頻度のマウスでは取りこぼしのない範囲で無駄が積み上がる。**最後の 1 件だけ**を
  // 次の描画フレームで処理すれば、見え方は変わらないまま呼び出し回数が画面の更新回数に揃う。
  const previewAtRef = useRef(add.preview);
  previewAtRef.current = add.preview;
  const screenToWorldRef = useRef(screenToWorld);
  screenToWorldRef.current = screenToWorld;
  const reachDegAtRef = useRef(reachDegAt);
  reachDegAtRef.current = reachDegAt;
  const poleReachDegAtRef = useRef(poleReachDegAt);
  poleReachDegAtRef.current = poleReachDegAt;

  const dropPendingPreview = useCallback(() => {
    if (moveFrameRef.current !== null) cancelAnimationFrame(moveFrameRef.current);
    moveFrameRef.current = null;
    pendingMoveRef.current = null;
    lastPointerRef.current = null;
  }, []);
  useEffect(() => dropPendingPreview, [dropPendingPreview]);
  useEffect(() => {
    if (add.phase !== ADD_PHASE.Drawing) dropPendingPreview();
  }, [add.phase, dropPendingPreview]);

  const schedulePreview = useCallback((last: NonNullable<typeof pendingMoveRef.current>) => {
    lastPointerRef.current = last;
    pendingMoveRef.current = last;
    if (moveFrameRef.current !== null) return;
    moveFrameRef.current = requestAnimationFrame(() => {
      moveFrameRef.current = null;
      const pending = pendingMoveRef.current;
      pendingMoveRef.current = null;
      if (pending === null) return;
      previewAtRef.current(
        screenToWorldRef.current(pending.clientX, pending.clientY),
        pending.ctrlKey,
        reachDegAtRef.current(pending.clientX, pending.clientY),
        poleReachDegAtRef.current(pending),
      );
    });
  }, []);
  // 点を戻したあと、前の点列の吸着予告・断りがそのまま残らないようにする。
  // 通常の配置後は従来どおり次の移動を待つ。地図外では再計算しない。
  const countForPreview = add.session?.vertices.length ?? 0;
  const previousCountForPreview = useRef(countForPreview);
  useEffect(() => {
    const decreased = countForPreview < previousCountForPreview.current;
    previousCountForPreview.current = countForPreview;
    const last = lastPointerRef.current;
    if (decreased && add.phase === ADD_PHASE.Drawing &&
      last !== null && pendingRef.current === null) schedulePreview(last);
  }, [countForPreview, add.phase, schedulePreview]);

  const onMapPointerMove = useCallback(
    (e: { clientX: number; clientY: number; ctrlKey?: boolean }) => {
      if (add.phase !== ADD_PHASE.Drawing) return;
      schedulePreview({ clientX: e.clientX, clientY: e.clientY, ctrlKey: e.ctrlKey === true });
    },
    [add.phase, schedulePreview],
  );

  // ポインタが地図を出たら予約も最後の位置も捨てる（B338）。Ctrlで下見を戻さない。
  const clearPreviewOnLeave = add.clearPreview;
  const onMapPointerLeave = useCallback(() => {
    dropPendingPreview();
    clearPreviewOnLeave();
  }, [dropPendingPreview, clearPreviewOnLeave]);

  useControlKeyWatch(
    add.phase === ADD_PHASE.Drawing,
    (ctrlKey) => {
      const last = lastPointerRef.current;
      if (last === null || last.ctrlKey === ctrlKey || pendingRef.current !== null) return;
      // 同じフレームに先に発生した pointermove があっても、キーの現在値が最終値になる。キー自体は
      // 横取りしない。配置は引き続きクリック自身の ctrlKey で判断する。
      schedulePreview({ ...last, ctrlKey });
    },
    onMapPointerLeave,
  );

  // カメラの素通し（車輪と左以外のポインタ。左ボタンは道具の入力）。
  const {
    onMapWheel,
    onMapCameraPointerDown,
    onMapCameraPointerMove,
    onMapCameraPointerUp,
    onMapCameraPointerCancel,
  } = useToolCameraPassthrough(mapCameraInput);

  // --- オプションバー（設計書 §C.4）へ押し込む（増分 3）------------------------
  //
  // **帯は 1 つの道具だけが持つ**（`OptionBarStore.claim`）。道具を構えた瞬間に持ち、
  // 降りた瞬間に手放す。手放しは自分が持っているときだけ効くので、別の道具が先に
  // 持っていたら空振りする（増分 1 の申し送り「reset を誰がいつ呼ぶか」への答え）。
  useEffect(() => {
    // 捨てる対象の描きかけが無くなったら確認を閉じる（教訓 5.2: 一時状態は全経路で破棄する）。
    // 待機へ戻ったときだけを見ていると、保存が重なりで止まった場面（描きかけに数えない。上の
    // `hasDraftNow`）で確認表示が重なりの画面の裏に残る。その後のやり直しでは待機を 1 度も描かずに
    // 作図へ進むことがあり、記録が済んだ後まで確認表示が残った（B493）。
    if (!hasDraftNow) setPendingDiscard(null);
  }, [hasDraftNow]);

  // **確認板は本物のモーダルとして報せる**（増分 5 の手直し A4 / バグ狩り #18）。
  useReportModal('effect', props.onModalChange, pendingDiscard !== null);

  // 器が持ち直されたら押し直すために、代を React の値として読む（手直し 3 回目）。
  // 下の 4 つの押し込みの依存に入っている ―― `claim()` / `reset()` は中身を空へ戻すので、
  // 押し込んだ側が黙っていると帯が空のまま固まる。
  const optionBarEpoch = useOptionBarEpoch(optionBar);
  const optionOwnerRef = useRef<object | null>(null);
  useEffect(() => {
    if (optionBar === undefined) return;
    if (activeKind === null) return;
    const owner = {};
    optionOwnerRef.current = owner;
    const release = optionBar.claim(owner);
    return () => {
      optionOwnerRef.current = null;
      release();
    };
  }, [optionBar, activeKind]);

  const clearPreviewSnap = add.clearPreviewSnap;
  const setSnapSettings = useCallback(
    (patch: Partial<SnapSettings>): void => {
      store.getState().setSnapSettings(patch);
      // 設定を変えた瞬間に予告をクリアする（教訓 5.5: 依存する状態は変化時に再検証する）。
      // 切ったのに琥珀の輪が残ると「切ったのに効いている」ように見える。そのときカーソルは
      // ポップオーバーの上にあるため、次の移動まで自然には消えない。
      clearPreviewSnap();
      // キーボードで設定を変え、カーソルが地図に残っているなら次の移動を待たない。
      const last = lastPointerRef.current;
      if (last !== null && pendingRef.current === null) schedulePreview(last);
    },
    [store, clearPreviewSnap, schedulePreview],
  );
  const changeGridSnap = add.toggleGridSnap;
  const toggleGridSnap = useCallback((on: boolean) => {
    changeGridSnap(on);
    const last = lastPointerRef.current;
    if (last !== null && pendingRef.current === null) schedulePreview(last);
  }, [changeGridSnap, schedulePreview]);
  const gridSnap = add.session?.gridSnap;

  // 設定欄（吸着 ▾）。差し込みは登録ごとの識別子で所有権を確認するため、ツールが入れ替わっても
  // 有効な登録を巻き添えで消さない。
  const onSnapPopoverOpenChange = props.onSnapPopoverOpenChange;
  useEffect(() => {
    if (optionBar === undefined || activeKind === null) return;
    return optionBar.registerOptionSlot(
      'snap',
      <SnapOptions
        settings={snapSettings}
        onChange={setSnapSettings}
        gridSnap={gridSnap}
        onGridSnapChange={toggleGridSnap}
        // 道具を持ち替えたら板は閉じる（K-5。`OptionPopover` の作法 4）。
        closeKey={activeKind}
        {...(onSnapPopoverOpenChange ? { onOpenChange: onSnapPopoverOpenChange } : {})}
      />,
    );
  }, [
    optionBar,
    optionBarEpoch,
    activeKind,
    snapSettings,
    setSnapSettings,
    gridSnap,
    toggleGridSnap,
    onSnapPopoverOpenChange,
  ]);

  // 道具名 / 対象 / 次の一手 / 確定。**押し込む側が持ち主である**のが規約なので、
  // 持っていないときは押し込まない。
  const vertexCount = drawnCount;
  const previewSharedId = add.session?.previewSnap?.sharedCandidateId ?? null;
  const message = add.message;
  const messageIsRefusal = add.messageIsRefusal;
  const canComplete = add.canComplete;
  const completeShape = add.completeShape;
  const cancel = add.cancel;
  const undo = add.undo;
  const drawing = add.phase === ADD_PHASE.Drawing;
  const inPropertyForm = add.phase === ADD_PHASE.PropertyForm;
  const draftVertexCount = add.draft?.vertices.length ?? 0;
  const session = add.session;
  // 土地の側を選べる輪郭（一周の輪郭と、北極から南極まで届く面）なら、土地になっている側を示す
  // 文言。
  const landSide = useMemo(() => {
    if (session === null) return null;
    const side = readCircling(session)?.ring.poleSide;
    if (side !== undefined) return ADD_STRINGS.circlingState(side);
    const span = readPoleSpan(session);
    return span === null || span === SAME_WIDTH ? null : ADD_STRINGS.poleSpanState(span.narrow);
  }, [session]);
  useEffect(() => {
    if (optionBar === undefined || activeKind === null) return;
    optionBar.setToolName(toolNameFor(activeKind));
    // **対象欄と次の一手は局面で変わる**（増分 3 の手直し C2。設計 S3-4 / 反証 #6 /
    // バグ狩り #5）。素性を入力している間も「頂点 N 個（未確定）」「もう 1 点打つか…」と
    // 出ていたので、**画面が実際の局面と食い違っていた**（もう打てないし、確定は済んでいる）。
    optionBar.setTarget(
      null,
      landSide !== null
        ? ADD_STRINGS.targetLandSide(inPropertyForm ? draftVertexCount : vertexCount, landSide)
        : inPropertyForm
          ? ADD_STRINGS.targetVerticesConfirmed(draftVertexCount)
          : ADD_STRINGS.targetVertices(vertexCount),
    );
    optionBar.setNextStep(
      inPropertyForm
        ? (message ?? ADD_STRINGS.nextStepPropertyForm)
        : nextStepFor(activeKind, vertexCount, landSide !== null, message, previewSharedId, featureNameOf),
      [],
      null,
      messageIsRefusal,
    );
    // **描いている最中だけ確定・やめるを出す**（地図の上に浮いていた頃は
    // `phase === Drawing` の中に置いてあった関門。帯へ移すときに落とさない）。
    // 素性入力中に［1 つ戻す］を押せると、確定済みの下書き（`draft`）は据え置きのまま
    // セッションの頂点だけが減り、**取り消したはずの頂点を含む形が保存される**。
    // 競合停止中に［キャンセル］を押せると、道具は畳まれるのにホストの競合ダイアログが
    // 開いたまま残る（状態が割れる）。
    // **素性入力中も確定欄を空にしない**（C2 / S3-4）。空にすると「やめる」経路が
    // 画面から消え、名前を打っている途中で下書きを捨てる手が Escape だけになる
    // （その Escape も素性欄に焦点があると届かない）。保存は素性欄の［保存］が持つので、
    // 帯には［キャンセル］だけを出す ―― 同じ働きのボタンを 2 か所に置くと、押した側で
    // 結果が変わる余地が生まれる。
    optionBar.setCommit(
      drawing
        ? [
            {
              id: 'complete',
              // T-1: 役割は「作図を確定する」のまま。地図の上から帯へ移動しただけなので testid を
              // 引き継ぐ（実装計画 §3 の中身 8 が明示した付け替え 2 件のうちの 1 件）。
              testId: 'add-complete',
              label: completeLabelFor(activeKind),
              disabled: !canComplete,
              onClick: completeShape,
            },
            { id: 'cancel', testId: 'add-cancel', label: ADD_STRINGS.cancel, onClick: cancel },
          ]
        : inPropertyForm
          ? [{ id: 'cancel', testId: 'add-cancel', label: ADD_STRINGS.cancel, onClick: cancel }]
          : [],
    );
  }, [
    optionBar,
    optionBarEpoch,
    activeKind,
    drawing,
    inPropertyForm,
    draftVertexCount,
    vertexCount,
    message,
    messageIsRefusal,
    previewSharedId,
    featureNameOf,
    canComplete,
    completeShape,
    cancel,
    landSide,
  ]);

  // 設定欄に「記録する年」を出す（増分 3 の手直し C3 / W-2）。**何年の姿として記録されるかは
  // 押す前に見えていなければならない**（G-8 で 0 年固定をやめたが、見せるのは素性欄の中だけ
  // だった ―― 形を描いている間は分からない）。
  useEffect(() => {
    if (optionBar === undefined || activeKind === null) return;
    return optionBar.registerOptionSlot(
      'add-year',
      <span className="option-bar__muted" data-testid="add-record-year">
        {ADD_STRINGS.recordYear(formatTimePoint(currentTime))}
      </span>,
    );
  }, [optionBar, optionBarEpoch, activeKind, currentTime]);

  // ［1 つ戻す］は設定欄へ置く（設計書 §C.4 の確定欄は［確定］［キャンセル］の 2 つで 176px に
  // 収まる設計のため、3 つ目を入れると文字が切れる）。Ctrl+Z のキー入力と同じ動作。
  useEffect(() => {
    if (optionBar === undefined || activeKind === null || !drawing) return;
    return optionBar.registerOptionSlot(
      'add-undo',
      <button
        type="button"
        className="option-bar__commit-button"
        data-testid="add-undo"
        disabled={vertexCount === 0}
        onClick={undo}
      >
        {ADD_STRINGS.undoVertex}
      </button>,
    );
  }, [optionBar, optionBarEpoch, activeKind, drawing, vertexCount, undo]);

  // ［一周の輪郭にする］（点が 1〜2 個のとき）と［反対側にする］（土地の側を選べるとき）。確定欄は［閉じて確定］
  // ［キャンセル］で埋まっているので、［1 つ戻す］の隣に置く。
  const canCircle = session !== null && canCircleWorld(session);
  const circleWorldAction = add.circleWorld;
  const flipSide = add.flipLandSide;
  useEffect(() => {
    if (optionBar === undefined || activeKind === null || !drawing) return;
    if (landSide === null && !canCircle) return;
    return optionBar.registerOptionSlot(
      'add-circling',
      <CirclingButton circling={landSide !== null} idPrefix="add" onCircle={circleWorldAction} onFlip={flipSide} />,
    );
  }, [optionBar, optionBarEpoch, activeKind, drawing, landSide, canCircle, circleWorldAction, flipSide]);

  // --- 形の確定後の素性入力を右パネルへ渡す（N-15 / 設計書 §C.2 の 27）-----------
  //
  // 地図の真ん中に浮くフォームをやめる。**いま描いた形を覆わない**のが要点である。
  const chooseParent = add.chooseParent;
  const save = add.save;
  /**
   * **保存に進行表示を掛ける**（2026-10-04、B39 の手直しで入れ、後始末を戻したあとも残した）。
   * 確定は整合の検査を通すので、実データでは押してから画面が止まって見えることがある（初回の
   * 実測で 3 秒台）。分割の［保存］と同じ器（`useDeferredCommit`）を通し、押した直後に 1 コマ
   * 描いて［保存］を「保存しています…」に変え、2 回目は走らせない。
   */
  const saveDeferred = useDeferredCommit(
    props.commitScheduler === undefined ? undefined : { schedule: props.commitScheduler },
  );
  const runSaveDeferred = saveDeferred.run;
  const runSave = useCallback(
    (properties: NewFeatureProperties) => {
      // 読み込み中は素性の欄に留まる（確定の手続きで拒否すると、中止するしかない拒否画面へ移る。
      // B120）。
      if (store.getState().refuseEditDuringLoad()) return;
      if (props.startProcessWithProgress === undefined) runSaveDeferred(() => save(properties));
      else save(properties);
    },
    [runSaveDeferred, save, store, props.startProcessWithProgress],
  );
  const saveBusy = saveDeferred.busy || add.saving;
  const saveBusyLabel = add.progress !== null ? processProgressText(add.progress)
    : saveDeferred.busy ? ADD_STRINGS.saving : null;
  const phase = add.phase;
  const sessionTool = add.session?.tool;
  const draft = add.draft;

  // **いま描いた形を丸ごと含む面のうち、いちばん内側のものを上位領域の既定にする**
  //（増分 3 の手直し B2。GPT #4）。**入れ子として通した形が既定では「上位領域なし」で
  // 保存され、最上位の面として重なり競合になっていた**のが直したかった害である。
  //
  // **候補の一覧そのものは絞らない。** 一度は「丸ごと含む面だけ」に絞ったが、それでは
  // **離れた場所にある子を持つ上位領域**（集約地物の実領域は子の和なので、親自身の形の
  // 外に子が居てよい ―― V8「新しい上位領域を作る」はまさにこの形）が選べなくなる。
  // 実際、既存の探索・回帰の 5 本がその手順を踏んでいて落ちた。**含んでいることは
  // 上位領域である条件ではない**ので、絞るのは誤りだった（GPT #3 の「保存直前に包含を
  // 再検証する」も同じ理由で入れていない）。
  //
  // **「一意なら」ではなく「いちばん内側」**（2 回目の手直し）。含む面はふつう 1 つでは
  // ない ―― 2 人目の子は「1 人目の子＋親」、修復で集約化したあとは「親 直轄領＋親」の
  // ように必ず 2 つ以上になる。一意を求めると **最初の子のときしか既定が入らず**、
  // 2 人目以降は黙って「上位領域なし」で保存されていた（実測）。
  //
  // **道具で門を閉じる**（2026-09-06、2 回目の手直し。調査 8）。ここは道具を見ずに
  // 走っていたので、**点を陸地の上に 1 つ打つだけで「その点が落ちた面」が黙って親に
  // なって**いた（点は座標が 1 つなので、含む面は必ず「いちばん内側の末端の面」になる）。
  // 保存して開き直すと、その面が「末端なのに子を持つ」で修復ダイアログを出す。素性欄は
  // 面のときしか上位領域の欄を出さないので、**利用者は選んでも見てもいない親を付けられて
  // いた**。判定は `parentSelectableFor` 1 本に寄せる（同じ規則が 2 か所にあって片方だけ
  // 落ちていたのが、この事故そのもの）。
  const defaultParentId = useMemo<FeatureId | null>(() => {
    if (sessionTool === undefined || !parentSelectableFor(sessionTool)) return null;
    if (facesContaining === undefined || draft === null) return null;
    // 一周の輪郭は、点がすべてある面の中にあっても、土地はその外へ広がりうる（1 点の円など）。そのため
    // 既定値は決めない。左右の端がつながる面は、描いた範囲がそのまま土地なので、ほかの面と同じように決める
    // （B665）。
    if (draft.kind === ADD_TOOL_KIND.Face && draft.circlingSide !== undefined && draft.joinedHoles === undefined) return null;
    const known = new Set<FeatureId>((parentCandidates ?? []).map((c) => c.featureId));
    // `facesContaining` は内側から外側の順。候補一覧にある（＝その年に選べる）いちばん内側のものを
    // 採用する。吸着した点は保存されている座標で参照する（地図を 1 周送って描いても、親の角が親の
    // 線の上に乗る）。
    return facesContaining(draftLookupCoordinates(draft), joinedFaceShape(draft)).find((id) => known.has(id)) ?? null;
  }, [parentCandidates, facesContaining, draft, sessionTool]);

  // **点を打つ局面へ戻る前に利用者が選んでいた上位領域**（B491）。もう一度確定して欄が開いたら、
  // 既定より先にこれを入れ直す。`undefined` は持ち越しが無い（選んでいなかった・もう候補に居ない）で、
  // そのときは上の既定に任せる。`null` は「最上位」を選んでいた。
  const carriedFields = add.carriedFields;
  const carriedParentId = useMemo<FeatureId | null | undefined>(() => {
    const carried = carriedFields === null ? undefined : chosenParentOf(carriedFields.parent);
    if (carried === undefined || carried === null) return carried;
    return (parentCandidates ?? []).some((c) => c.featureId === carried) ? carried : undefined;
  }, [carriedFields, parentCandidates]);
  const formParentId = carriedParentId !== undefined ? carriedParentId : defaultParentId;

  useEffect(() => {
    if (phase !== ADD_PHASE.PropertyForm) return;
    if (carriedParentId !== undefined) {
      chooseParent(carriedParentId === null ? PARENT_TOP_LEVEL : parentSelection(carriedParentId), true);
      return;
    }
    if (defaultParentId === null) return;
    chooseParent(parentSelection(defaultParentId));
  }, [phase, defaultParentId, carriedParentId, chooseParent]);

  useEffect(() => {
    if (addDraft === undefined) return;
    // **自分の局面でなければ何もしない**（増分 5 の手直し / 決定 (5)）。
    //
    // 「新規の姿」の口は **分ける・穴あけと共有**するようになった。ここで無条件に
    // `set(null)` を書くと、**ほかの道具が入れた入力待ちを踏み消す** ―― 同時に載って
    // いる兄弟が「自分の担当でないもの」を空へ戻すと、あとに置かれたものほど強くなる
    // という教訓 5.68 と同じ形である。**自分が入れたぶんだけ、後片付けで戻す。**
    if (phase !== ADD_PHASE.PropertyForm || sessionTool === undefined) return;
    addDraft.set({
      tool: sessionTool,
      parentCandidates: parentCandidates ?? [],
      defaultParentId: formParentId,
      currentTime,
      ...initialFieldsOf(carriedFields),
      onChooseParent: (featureId: FeatureId | null) =>
        chooseParent(featureId === null ? PARENT_TOP_LEVEL : parentSelection(featureId), true),
      onSave: runSave,
      onCancel: cancel,
      onDirtyChange: onPropertiesDirtyChange,
      busy: saveBusy,
      busyLabel: saveBusyLabel,
    });
    // 道具が外れる・下書きが消える全経路で必ず閉じる（教訓 5.2）。
    return () => addDraft.set(null);
  }, [
    addDraft,
    phase,
    sessionTool,
    parentCandidates,
    defaultParentId,
    currentTime,
    chooseParent,
    runSave,
    saveBusy,
    saveBusyLabel,
    cancel,
    onPropertiesDirtyChange,
  ]);

  // Render the provisional-add chrome plus the transient map-input layer, which sits
  // in the shell overlay ABOVE the map and captures pointer events while an add is in
  // progress (教訓 5.14): the input layer forwards press→placeAt and move→preview, and
  // is removed the moment the session ends, so it never steals input outside an add.
  //
  // **確定・やめる・1 つ戻す・吸着はもう地図の上に無い**（増分 3）。全部オプションバーへ
  // 移したので、地図に重なる DOM 部品は入力ブリッジ 1 枚だけになった（K-2）。
  return (
    <AddToolChrome
      add={add}
      armed={armed}
      inputActive={mode !== EDIT_MODE.View}
      pendingDiscard={pendingDiscard}
      held={shapeConfirmed ? heldText() : undefined}
      onKeepDraft={() => {
        pendingDiscard?.keep?.();
        setPendingDiscard(null);
      }}
      onDiscardDraft={() => {
        const lost = draftSizeRef.current;
        const what = describeDraft();
        const reason = pendingDiscard?.reason;
        const proceed = pendingDiscard?.proceed;
        setPendingDiscard(null);
        if (pendingDiscard?.approvalOnly && proceed !== undefined) {
          let consumed = false;
          proceed(undefined, () => {
            if (consumed) return;
            consumed = true;
            add.cancel();
            if (activeKind !== null) add.start(activeKind);
            if (shapeConfirmed && what !== '') {
              onDraftLost?.(what, DRAFT_LOSS_CAUSE.SelectionMoved, store.getState().currentTime);
            } else if (lost > 0) onDraftDiscarded?.(lost);
            prevKindRef.current = activeKind;
            prevToolRef.current = activeTool;
            prevActiveRef.current = activeFeature;
          });
          return;
        }
        add.cancel();
        const timeMoved = reason === DISCARD_REASON.Time;
        if (shapeConfirmed && !timeMoved && what !== '') {
          // 素性を入れている局面は頂点の数で言えない。失うものの文で言う（B406）。
          onDraftLost?.(
            what,
            reason === DISCARD_REASON.Select
              ? DRAFT_LOSS_CAUSE.SelectionMoved
              : DRAFT_LOSS_CAUSE.ToolSwitched,
            store.getState().currentTime,
          );
        } else if (lost > 0 && !timeMoved) onDraftDiscarded?.(lost);
        // **見張りの基準を、捨てたあとの今へ合わせ直す**（増分 5 の手直し A3）。
        //
        // 板を開いているあいだ、見張りは基準（`prevKindRef` ほか）を **わざと進めて
        // いない** ―― 「このままにする」で戻したときに素通りさせるためである。捨てた
        // のならもう戻らないので、ここで進める。進め忘れると、道具を持ち替えた場合に
        // **新しい道具のセッションが始まらない**（`activeKind` が変わっていないと
        // 見張りは二度と走らないため）。
        prevKindRef.current = activeKind;
        prevToolRef.current = activeTool;
        prevActiveRef.current = activeFeature;
        // **切替先はここで初めて構える**（増分 5 の手直し 2 回目）。板が出ているあいだは
        // 元の道具のままだったので、捨てると答えられた今、頼まれていた持ち替え（鍵）を
        // 実行する。見張りは上で基準を今へ合わせてあるので、この遷移は素通りする。
        if (proceed !== undefined) {
          if (reason === DISCARD_REASON.Select && activeKind !== null) add.start(activeKind);
          proceed(reason === DISCARD_REASON.Tool || reason === DISCARD_REASON.Action ? what : undefined);
          // 年を動かしたときは動いたあとで言う（移動の知らせの後ろに続く。B112）。
          if (timeMoved && what !== '') {
            onDraftLost?.(what, DRAFT_LOSS_CAUSE.TimeMoved, store.getState().currentTime);
          }
          return;
        }
        if (activeKind !== null) add.start(activeKind);
        // 一覧で選んだのなら、片付けたあとで視点を合わせる（設計書 §D.2）。
        if (reason === DISCARD_REASON.Select) onFocusSelection?.();
      }}
      onMapPointerDown={onMapPointerDown}
      onMapPointerMove={onMapPointerMove}
      onMapPointerLeave={onMapPointerLeave}
      onMapWheel={onMapWheel}
      onMapCameraPointerDown={onMapCameraPointerDown}
      onMapCameraPointerMove={onMapCameraPointerMove}
      onMapCameraPointerUp={onMapCameraPointerUp}
      onMapCameraPointerCancel={onMapCameraPointerCancel}
    />
  );
}

// --- The provisional-add chrome (complete trigger + property form) -----------

interface AddToolChromeProps {
  readonly add: ReturnType<typeof useAddTool>;
  /**
   * 道具を選択しているが、まだ 1 点も打っていない（増分 3 の手直し D3）。最初のクリックで作図が
   * 始まるため、この間も地図の入力を受け付ける必要がある。
   */
  readonly armed: boolean;
  /** 捨ててよいかを聞いている最中の理由（聞いていなければ null。D1）。 */
  readonly pendingDiscard: PendingDiscard | null;
  /** 形を確定した後に失うものの文。点を打っている間は無い。 */
  readonly held: string | undefined;
  /**
   * **鍵が開いているか**（増分 5 の手直し A3）。捨てる前の確認が出ているあいだ、下書きは
   * まだ生きているので入力層も出したままでよいが、**鍵を閉じた**ときだけは外す ――
   * 出したままだと「読むだけ」なのに地図クリックで頂点が置ける（K-6 の抜け道）。
   *
   * **「道具を構えているか」で判断してはいけない。** 道具を持ち替えたときの確認が
   * 出ているあいだ `activeKind` は一時的に null になるが、そこで入力層を外すと
   * **確認に答えるまで地図が死ぬ**（実データの探索で、面の道具が押されているのに
   * 入力層がどこにも無い状態を踏んだ）。
   */
  readonly inputActive: boolean;
  readonly onKeepDraft: () => void;
  readonly onDiscardDraft: () => void;
  readonly onMapPointerDown: (e: {
    clientX: number;
    clientY: number;
    button?: number;
    ctrlKey?: boolean;
  }) => void;
  readonly onMapPointerMove: (e: {
    clientX: number;
    clientY: number;
    ctrlKey?: boolean;
  }) => void;
  /** ポインタが地図を出た（B338。カーソルを追う仮の頂点と辺を消す）。 */
  readonly onMapPointerLeave: () => void;
  /** Forward a wheel notch over the bridge to the camera (bughunt: 描画中のズーム). */
  readonly onMapWheel: (e: {
    clientX: number;
    clientY: number;
    deltaY: number;
    deltaMode: number;
  }) => void;
  /** Forward a non-left press over the bridge to the camera (描画中の中ボタンパン). */
  readonly onMapCameraPointerDown: (e: PointerEvent) => void;
  readonly onMapCameraPointerMove: (e: PointerEvent) => void;
  readonly onMapCameraPointerUp: (e: PointerEvent) => void;
  readonly onMapCameraPointerCancel: (e: PointerEvent) => void;
}


function AddToolChrome(props: AddToolChromeProps): JSX.Element | null {
  const { add, armed, pendingDiscard } = props;

  if (!armed && (add.phase === ADD_PHASE.Idle || add.session === null)) {
    return null;
  }

  const isLine = add.session?.tool === ADD_TOOL_KIND.Line;

  return (
    <div className="add-tool" data-testid="add-tool" data-phase={add.phase}>
      {/* The map input bridge: a transparent layer that forwards pointer events
          to the hook. It sits in the overlay above the map (教訓 5.14) ONLY while
          an add is in progress, so it never steals input otherwise. It ALSO forwards
          the camera-only events (wheel + non-left pointer) to the live map dispatcher
          so 中ボタンパン / ホイールズーム keep working while drawing (bughunt).

          **確定・やめる・1 つ戻す・グリッド・拒否の文はすべてオプションバー（シェルの行）
          へ移した**ので、追加の道具そのものが地図に重ねる部品はこの 1 枚だけである。
          ただし「地図に重なる DOM 部品はこれだけ」ではない（増分 3 の手直し C5 / W-4）:
          この下の**競合停止の板**と**拒否の板**、それにナイフ・穴あけの新地物フォーム
          （`ui/knife` / `ui/drill`、まだ地図の上に浮いている）と吸着 ▾ のポップオーバーが
          ある。台帳は設計書 §B.5 に置いてあるので、部品を足したらそちらも直すこと。 */}
      {(add.phase === ADD_PHASE.Drawing || armed) && props.inputActive && (
        <ToolInputBridge
          className="add-tool__input"
          testId="add-input-layer"
          onMapPointerDown={props.onMapPointerDown}
          onMapPointerMove={props.onMapPointerMove}
          onMapPointerLeave={props.onMapPointerLeave}
          onMapWheel={props.onMapWheel}
          onMapCameraPointerDown={props.onMapCameraPointerDown}
          onMapCameraPointerMove={props.onMapCameraPointerMove}
          onMapCameraPointerUp={props.onMapCameraPointerUp}
          onMapCameraPointerCancel={props.onMapCameraPointerCancel}
        />
      )}

      {/* 拒否・案内の文は **オプションバーの「次の一手」**が出す（設計書 §H.5 / G-23 の
          共通の出口）。ここは観測用の隠しマーカーとして残す（T-2: 隠し観測は足す一方）。 */}
      {add.message !== null && (
        <span data-testid="add-message" hidden>
          {add.message}
        </span>
      )}

      {/* D1: 打ちかけを捨てる前の確認。**器は 5 道具と共有の本物のモーダル**
          （`shell/DraftDiscardConfirm`。増分 5 の手直し 2 回目）―― 旧版はここに層を
          持たない板を直接書いていたので、同じ覆いに居る道具の入力ブリッジに覆われて
          ボタンが押せなかった。`data-testid` は 3 つとも据え置き（T-1）。 */}
      {pendingDiscard !== null && (
        <DraftDiscardConfirm
          idPrefix="add-draft-discard"
          reason={pendingDiscard.reason}
          vertexCount={add.session === null ? 0 : placedVertices(add.session).length}
          held={props.held}
          onKeep={props.onKeepDraft}
          onDiscard={props.onDiscardDraft}
        />
      )}

      {add.phase === ADD_PHASE.ConflictPaused && (
        <p data-testid="add-conflict-paused" role="status">
          {ADD_STRINGS.conflictPaused}
        </p>
      )}

      {add.phase === ADD_PHASE.Rejected && add.message !== null && (
        <div data-testid="add-rejected">
          <p role="alert">{add.message}</p>
          {/* 断られても描いた点と打った内容は失わない（B491）。点を打つ局面へ戻って直せる。 */}
          <button type="button" data-testid="add-rejected-back" onClick={() => add.resumeDrawing()}>
            {ADD_STRINGS.backToDrawing}
          </button>
          <button type="button" data-testid="add-rejected-dismiss" onClick={() => add.cancel()}>
            {ADD_STRINGS.cancel}
          </button>
        </div>
      )}

      {/* Hidden marker used by integration tests to read the live vertex count. */}
      <span data-testid="add-vertex-count" hidden>
        {add.session === null ? 0 : placedVertices(add.session).length}
      </span>
      {isLine && <span data-testid="add-is-line" hidden />}
    </div>
  );
}

// --- オプションバーへ出す文言（設計書 §C.4 の表）------------------------------

/** 面が閉じられるようになる頂点数（ドメインの規則をそのまま引く）。 */
const MIN_FACE_VERTICES = minVerticesFor(ADD_TOOL_KIND.Face);

function toolNameFor(kind: AddToolKind): string {
  switch (kind) {
    case ADD_TOOL_KIND.Face:
      return ADD_STRINGS.toolNameFace;
    case ADD_TOOL_KIND.Line:
      return ADD_STRINGS.toolNameLine;
    case ADD_TOOL_KIND.Point:
      return ADD_STRINGS.toolNamePoint;
  }
}

function completeLabelFor(kind: AddToolKind): string {
  switch (kind) {
    case ADD_TOOL_KIND.Face:
      return ADD_STRINGS.completeFace;
    case ADD_TOOL_KIND.Line:
      return ADD_STRINGS.completeLine;
    case ADD_TOOL_KIND.Point:
      return ADD_STRINGS.completePoint;
  }
}

/**
 * 「次の一手」欄の文（設計書 §C.4 / §H.5）。優先順位は 1 つに決めてある:
 *
 *   1. **断った理由**があればそれ（G-23 の 87 件の出口。無反応をなくすのが目的なので、
 *      案内より強い）。
 *   2. **吸着の予告**（「『アルラーク国』の頂点に合わせます」。V2 の合格条件 ①の文字側）。
 *   3. ふつうの案内。
 */
function nextStepFor(
  kind: AddToolKind,
  vertexCount: number,
  choosesSide: boolean,
  message: string | null,
  previewSharedId: FeatureId | null,
  featureNameOf: ((featureId: FeatureId) => string | null) | undefined,
): string {
  if (message !== null) return message;
  if (previewSharedId !== null) return snapPreviewText(featureNameOf?.(previewSharedId) ?? null);
  switch (kind) {
    case ADD_TOOL_KIND.Face:
      if (choosesSide) return ADD_STRINGS.nextStepLandSide;
      if (vertexCount === 0) return ADD_STRINGS.nextStepFaceEmpty;
      // 3 点そろうまでは閉じられないので、Enter を案内しない（押しても断られる）。
      if (vertexCount < MIN_FACE_VERTICES) {
        return ADD_STRINGS.nextStepFaceMore(MIN_FACE_VERTICES - vertexCount);
      }
      return ADD_STRINGS.nextStepFace;
    case ADD_TOOL_KIND.Line:
      if (vertexCount === 0) return ADD_STRINGS.nextStepLineEmpty;
      if (vertexCount < MIN_LINE_VERTICES) {
        return ADD_STRINGS.nextStepLineMore(MIN_LINE_VERTICES - vertexCount);
      }
      return ADD_STRINGS.nextStepLine;
    case ADD_TOOL_KIND.Point:
      return vertexCount === 0 ? ADD_STRINGS.nextStepPointEmpty : ADD_STRINGS.nextStepPoint;
  }
}
