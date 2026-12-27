// U25 — the ring-edit (穴 / 飛び地 の追加・削除) INTEGRATION component (FR-22 / FR-24 /
// FR-94, 教訓 5.2 / 5.7 / 5.11 / 5.14).
//
// This is the layer-crossing wiring the integration lens flags: the pure U25 domain
// (auto-mode / draft / commands / confirm) + the pure {@link useRingEditTool} hook +
// the {@link buildRingEditPrimitives} render batch are UNREACHABLE until the UI calls
// them. This component is that call site — the消費する ui コンシューマ. It binds to the
// single-truth session store (U16), and:
//   - arms / discards a ring-edit session from the toolbar tool + mode (教訓 5.2 全経路):
//     selecting `edit.ring` in 編集モード starts; leaving the tool / mode funnels through
//     `resetForSwitch` so no一時状態 leaks;
//   - turns map-input LEFT clicks into target-face selection / vertex placement (add) or
//     ring hit-test deletion (delete), with the controller owning `featureAtPoint`
//     (教訓 5.14) exactly as the knife/merge controllers do;
//   - wires every COMPLETE trigger (confirm add / click-delete) to the hook (教訓 5.7);
//     確定 assembles the snapshot and runs U24 → U13 through the injected startProcess;
//   - wires Escape→cancel and Ctrl+Z→undo vertex (FR-78);
//   - feeds `buildRingEditPrimitives(draft)` to the injected render sink on every draft
//     change so the overlay / markers / preview / closing line are drawn (FR-22); an
//     idle draft yields [] so the overlay self-clears (教訓 5.2).
//
// The component holds NO domain truth and writes the store ONLY through the
// host-supplied `onCommitted` (教訓 5.22 確定までの非破壊 / 単一の真実源).

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { ToolInputBridge, useToolCameraPassthrough } from '../shell/ToolInputBridge';
import { useControlKeyWatch } from '../shell/useControlKeyWatch';
import { NOOP_COMMITTED, type ScreenToWorld, type FeatureAtPoint, type ResolveAnchorTime, type ResolveFeature, type ResolveVertexStore } from '../shell/tool-ports';
import { formatThisTime } from '../timeline/time-display';
import {
  useReportDrawing,
  useReportModal,
  useReportToolPointUndo,
  useReportUndoPoint,
} from '../shell/useToolReports';
import { useTargetPromotion } from '../shell/useTargetPromotion';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { AddToolKind } from '../../domain/add/index';
import type { EditProposal, ProcessResult } from '../../domain/consistency/index';
import type { WorldCoordinate } from '../../domain/coordinate';
import type { FeatureId, VertexId } from '../../domain/ids';
import type { FeatureSnapshot } from '../../domain/editing/index';
import { canFlipRingSide, readRingCircling, vertexReuse, type RingIdPorts } from '../../domain/ring-edit/index';
import { canCircleDraft } from '../../domain/world-ring/circling-draft';
import { coerceGridSpacing } from '../../domain/basemap/grid';

import { buildRingEditPrimitives, type RingEditStyle } from '../../render/ring-edit-batch';
import type { DrawPrimitive } from '../../render/map-renderer';
import { type MapCameraInput, NOOP_MAP_CAMERA_INPUT } from '../map/index';

import type { SessionStore } from '../state/store';
import { TOOL_ID } from '../shell/tools';
import { useToolKeydown } from '../shell/useToolKeydown';
import { DRAFTING_TOOL, undoesToolPoint, type ToolPointUndoChange } from '../shell/tool-keys';
import {
  DISCARD_REASON,
  DraftGuardConfirm,
} from '../shell/DraftDiscardConfirm';
import { useDraftSwitchGuard, type DraftSwitchGuard } from '../shell/useDraftSwitchGuard';
import type { DraftLostHandler } from '../shell/useDraftTimeGate';
import { useTargetStillThere } from '../shell/useTargetStillThere';
import type { OptionBarStore } from '../shell/option-bar';
import { useToolBarChrome, useToolBarTarget } from '../shell/useToolBarChrome';
import { describeOptionBarTarget } from '../shell/ToolOptionBar';
import { useAbsentTargetText, type DescribeAbsent } from '../shell/useAbsentTargetText';
import { useLiveRevision } from '../shell/useLiveRevision';
import { ImpactConfirmDialog } from '../shell/ImpactConfirmDialog';
import { PROPERTY_STRINGS } from '../property/messages';
import { RING_KIND, type RingKind } from '../../domain/ring';
import { CirclingButton } from '../add/CirclingButton';
import { poleReachDeg, snapReachDeg } from '../add/snap-reach';
import { SnapOptions } from '../add/SnapOptions';
import { ADD_STRINGS, snapPreviewText } from '../add/strings';
import type { AddProximityCandidate } from '../add/useAddTool';
import type { SnapSettings } from '../state/session';

import { RING_EDIT_STRINGS } from './strings';
import {
  RING_EDIT_FLOW,
  RING_EDIT_SUBMODE,
  useRingEditTool,
  type ResolveCurrent,
  type StartRingEditProcess,
} from './useRingEditTool';

// --- Injected ports (the layer-crossing contracts; 教訓 5.33) ----------------

/** The render sink the provisional ring-edit primitives are pushed into (U17). It
 * shares the renderer's single tool-overlay slot (like the knife/merge sinks). */
export interface RingEditDrawSink {
  drawRingEdit(primitives: readonly DrawPrimitive[]): void;
}

/** A no-op draw sink (for hosts / tests that have not mounted a renderer yet). */
export const NO_RING_EDIT_DRAW_SINK: RingEditDrawSink = {
  drawRingEdit() {
    /* nothing to draw into yet */
  },
};

export interface RingEditToolControllerProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  /** 選んだまま存在しない年の地物の名前を引く口（B158。上の帯の `describeAbsent` と同じもの）。 */
  readonly describeAbsent?: DescribeAbsent<S> | undefined;
  /** オプションバー（設計書 §C.4）。確定の列はここへ出す（増分 5d / E-2）。 */
  readonly optionBar?: OptionBarStore | undefined;
  /** U24→U13 confirm adapter (host-bound; createLiveEditBinding + confirmRingEdit). */
  readonly startProcess: StartRingEditProcess<S>;
  /** Injected id minting (NFR 5.8; shared minter so ids never collide). */
  readonly ids: RingIdPorts;
  /** Resolve a clicked feature id → domain Feature (LEAF gate is in the hook). */
  readonly resolveFeature: ResolveFeature;
  /** Resolve the live vertex store for geometry. */
  readonly resolveStore: ResolveVertexStore;
  /** The anchor time the ring edit confirms at (UI 文脈優先). */
  readonly anchorTime: ResolveAnchorTime;
  /** The current domain state the U13 pipeline validates against (live-lookup). */
  readonly current: ResolveCurrent<S>;
  /** Pointer client-coords → world (U17). */
  readonly screenToWorld: ScreenToWorld;
  /** Feature id under a world point (host hit-test, individual leaf). */
  readonly featureAtPoint: FeatureAtPoint;
  /**
   * FR-31: 配置する頂点の近くにある既存の頂点（無ければ null）。供給元は［面を追加］と同じ（`ui/add/snap-ports.ts`）。
   * 渡さなければ吸着しない。
   */
  readonly resolveProximity?:
    | ((raw: WorldCoordinate, tool: AddToolKind, exclude?: ReadonlySet<VertexId>) => AddProximityCandidate | null)
    | undefined;
  /** 地物の表示名（吸着の予告「「◯◯」の頂点に合わせます」に使う）。 */
  readonly featureNameOf?: ((featureId: FeatureId) => string | null) | undefined;
  /** 「吸着」の設定のパネルの開閉を伝える口（［面を追加］と同じ）。 */
  readonly onSnapPopoverOpenChange?: ((open: boolean) => void) | undefined;
  /**
   * 最後の外周を消して地物がその年から消えるとき、後の年の記録で再び現れる年の表示（無ければ null）。
   * 消すのはその年から次の錨の前までなので、後に錨があると「消えます」だけでは嘘になる（バグ狩り
   * 2026-11-08 の 4 回目 1-8 と同じ形。ホストが根から引く）。
   */
  readonly describeReappearsAfterDelete?: ((featureId: FeatureId) => string | null) | undefined;
  /**
   * 最後の外周を消して地物がその年から消えるとき、下位領域を全て失って自動で消える上位領域の予告の文（無ければ空。
   * バグ狩り 6 回目の H2。頂点の削除の確認と同じ `sliceDeleteEmptiedNotice` をホストが根から引く）。
   */
  readonly describeEmptiedAfterDelete?: ((featureId: FeatureId) => readonly string[]) | undefined;
  /** The provisional ring-edit render sink (U17). Defaults to a no-op. */
  readonly drawSink?: RingEditDrawSink | undefined;
  /** Forward camera-only events (wheel + non-left pointer) to the live dispatcher. */
  readonly mapCameraInput?: MapCameraInput | undefined;
  /** Host commit handler (教訓 5.11): swap state + re-resolve selection. `endsJoined` は `useRingEditTool` の注記。 */
  readonly onCommitted?:
    | ((result: ProcessResult<S>, snapshot: FeatureSnapshot, endsJoined: boolean) => void)
    | undefined;
  /** Host conflict handler (FR-62): open the conflict-resolution flow. `resume` は `useRingEditTool` の注記。 */
  readonly onConflicts?:
    | ((
        result: ProcessResult<S>,
        proposal: EditProposal<FeatureSnapshot>,
        drawnShape: boolean,
        resume: () => void,
        endsJoined: boolean,
      ) => void)
    | undefined;
  /**
   * Report whether a ring-edit session is in progress (教訓 c1e5534). The host raises
   * the global-shortcut suspension while this is true so the controller's OWN Ctrl+Z
   * (undo vertex, FR-78) is the only handler (no double undo) AND a stray global Delete
   * cannot hit the target face while a ring-delete is in progress (H1). Fires `true`
   * whenever the flow is past Idle, `false` on return to Idle.
   */
  readonly onDrawingChange?: ((drawing: boolean, target?: FeatureId) => void) | undefined;
  /**
   * **本物のモーダルが開いた／閉じた**ことを報せる口（増分 5 の手直し 2 回目）。
   * この道具の本物のモーダルは「描きかけを捨てますか」の板だけである ―― 背面を覆う
   * 板を置いてあるので、答えるまで背後で Ctrl+S などが走ってはいけない。
   * `onDrawingChange`（＝下書きを持っている）とは意味が違うので別の口にする。
   */
  readonly onModalChange?: ((open: boolean) => void) | undefined;
  /**
   * 輪郭を消す前の確認（`ring-delete-impact`）が出ていると名乗る口。**別の口にしてある**
   * のは、上の `onModalChange` が「作図をやめますか」の確認のためのもので、2 つの板が
   * 同じ口を取り合うと片方が閉じた瞬間にもう片方の名乗りまで消えるからである（決定 (13)）。
   */
  readonly onImpactModalChange?: ((open: boolean) => void) | undefined;
  /**
   * **打ちかけの輪郭を捨てたことを伝える口**（増分 5 の手直し 2 回目。追加の道具の
   * `onDraftDiscarded` と同じ役割）。捨てた頂点の数を状態行へ出すために要る。
   */
  readonly onDraftDiscarded?: ((count: number) => void) | undefined;
  /** 年の移動・設定の補正・読み込みで捨てたものを報せる口（B112）。 */
  readonly onDraftLost?: DraftLostHandler | undefined;
  /** 一覧で別の地物を選んで下書きを片付けたあとに視点を合わせる口（B118）。 */
  readonly onFocusSelection?: (() => void) | undefined;
  /** 選択を動かすと聞く下書きを持っているかの変化を伝える口（B118。板のあいだ視点を止める）。 */
  readonly onDraftHeldChange?: ((held: boolean) => void) | undefined;
  /**
   * いま Ctrl+Z で戻す相手（打った点）を道具が持っているか（B64）。対象を掴んだだけで点が無い
   * あいだは偽を報せ、ホストが取り消し・やり直しを大域へ通す。
   */
  readonly onUndoPointChange?: ((hasPoint: boolean) => void) | undefined;
  /** いま Ctrl+Z で戻す相手の実行関数を宿主へ報せる口（B405。編集メニューの行き先）。 */
  readonly onToolPointUndoChange?: ToolPointUndoChange | undefined;
  /** 掴んでいた面がいまの年に居なくなり、手放したことを伝える口（B112）。 */
  readonly onTargetGone?: ((targetId: FeatureId) => void) | undefined;
  /** Provisional draw style override. */
  readonly style?: RingEditStyle | undefined;
}

/** 最後の外周を消すときの文。後の年の記録で再び現れるなら、その年も言う（1-8 と同じ形）。 */
function lastTerritoryLine(at: string, reappearsLabel: string | null): string {
  return reappearsLabel === null
    ? PROPERTY_STRINGS.ringDeleteLineLastTerritory(at)
    : PROPERTY_STRINGS.ringDeleteLineLastTerritoryReappears(at, reappearsLabel);
}

/** リングの種類を画面の言葉にする（設計書 §H.1 の「外周／穴／飛び地」）。 */
function ringKindLabel(kind: RingKind): string {
  return kind === RING_KIND.Hole
    ? RING_EDIT_STRINGS.ringKindHole
    : RING_EDIT_STRINGS.ringKindTerritory;
}

export function RingEditToolController<S>(
  props: RingEditToolControllerProps<S>,
): JSX.Element | null {
  const {
    store,
    startProcess,
    ids,
    resolveFeature,
    resolveStore,
    anchorTime,
    current,
    screenToWorld,
    featureAtPoint,
    onConflicts,
    style,
  } = props;
  const mapCameraInput = props.mapCameraInput ?? NOOP_MAP_CAMERA_INPUT;
  const onCommitted = props.onCommitted ?? NOOP_COMMITTED;
  const drawSink = props.drawSink ?? NO_RING_EDIT_DRAW_SINK;

  // FR-78 グリッドスナップ: the project grid spacing, read + coerced from the SAME
  // project setting the add tool reads (単一の真実源), so an add-hole vertex snaps to
  // the identical graticule an add-tool vertex would (mirrors AddToolController).
  const gridSpacingRaw = useStore(store, (s) => s.projectSettings.gridSpacingDeg);
  const gridSpacing = coerceGridSpacing(gridSpacingRaw);

  const { promoteTargetSelection, unpromoteOwnTarget, forgetOwnPromotion } =
    useTargetPromotion(store);

  // CANCEL = leave the tool. **これは［キャンセル］を押されたときの経路だけである** ――
  // ボタンとして「やめる」を押したのは「この作業をやめる」という意思表示だから、道具ごと
  // 降りてよい。**Escape はここを通らない**（増分 5 の手直し B1 / 設計書 §D.4）: Escape は
  // 1 回で 1 段だけ戻る階段で、道具を降りるのは大域の `shell/escape-ladder.ts` の持ち場。
  //
  // Un-promoting the target alone left the toolbar button `aria-pressed=true` while the
  // session was disarmed, so pressing the SAME button again ran the store's press-toggle
  // (tool → null) instead of re-arming — the tool could only be revived by detouring
  // through another tool. Releasing `activeTool` here keeps the toolbar's pressed state
  // and the session's armed state ONE truth (教訓 5.2 全経路で破棄 + 単一の真実源).
  const releaseToolOnCancel = useCallback(() => {
    unpromoteOwnTarget();
    store.getState().setActiveTool(null);
  }, [unpromoteOwnTarget, store]);

  const ring = useRingEditTool<S>({
    resolveFeature,
    resolveStore,
    anchorTime,
    current,
    ids,
    gridSpacing,
    resolveProximity: props.resolveProximity,
    startProcess,
    onCommitted,
    onTargetSelected: promoteTargetSelection,
    onCancelled: releaseToolOnCancel,
    ...(onConflicts ? { onConflicts } : {}),
  });

  // --- 教訓 5.2 全経路で破棄 ＋ 設計書 §D.4.1 の 3「確定できる点数まで来ている下書きは
  // 捨てる前に確認」。道具・鍵の出入りは共有の見張り（`shell/useDraftSwitchGuard`）が
  // 1 本で受ける ―― **確定できる輪郭（3 点以上）を持っているあいだは、切替先を構えずに
  // 聞く**。旧版はここで無条件に `resetForSwitch()` を呼んでいたので、**輪郭 4 点が
  // 確認なしに消えていた**（増分 5 の手直し 2 回目）。
  // **重なりで止まっている間は 0 と数える**（教訓 5.95。`AddToolController` の draftSizeRef と
  // 同じ理由）。この頂点はもう確定の手続きに渡してあり、行き先は重なり解決の板が決める。
  // 数えていると、板を閉じたあとの構え直しで「描きかけの頂点 4 個を捨てました」と嘘をつく。
  const ringVertexCount =
    ring.flow === RING_EDIT_FLOW.ConflictPaused ? 0 : (ring.draft?.vertices.length ?? 0);
  const ringGuard: DraftSwitchGuard = useDraftSwitchGuard({
    store,
    toolId: TOOL_ID.EditRing,
    // 輪郭は **3 点で確定できる**（`useRingEditTool` の `canConfirm` と同じ一線）。
    asksOnToolSwitch: ring.canConfirm,
    drawingIdentity: ring.draft?.vertices,
    heldTargetId: ring.targetId,
    vertexCount: ringVertexCount,
    onArm: ring.start,
    onDisarm: ring.resetForSwitch,
    // 利用者自身の Escape で「捨てる」と答えられた **1 段ぶん**（設計書 §D.4.1 の表）。
    onDiscardPoints: () => {
      if (ring.draft !== null && ring.draft.vertices.length > 0) {
        ring.discardDraftVertices();
        return;
      }
      ring.releaseTarget();
      unpromoteOwnTarget();
    },
    // 年の移動の［破棄する］は頂点列だけ。対象を掴んだまま（居ない年なら下の見張りが手放す）。
    onDiscardForTimeMove: ring.discardDraftVertices,
    onDraftDiscarded: props.onDraftDiscarded,
    onDraftLost: props.onDraftLost,
    onFocusSelection: props.onFocusSelection,
    onDraftHeldChange: props.onDraftHeldChange,
  });

  // **掴んでいる面がいまの年に居なくなった・隠れて描かれなくなったら手放す**（B112・B134）。残しておくと、
  // 見えない面に点を打ち、確定を押しても何も記録されず、状態行にも何も出ない（実機で確認）。
  // 板のあいだは待つ（［続ける］で選択が戻り、また描かれる）。見張りの後ろに置くので、捨てた知らせが先に出る。
  const onTargetGone = props.onTargetGone;
  const ringTargetPresent = useTargetStillThere(store, ring.targetId, resolveFeature);
  const releaseRingTarget = ring.releaseTarget;
  // 道具を降りるコミットでは見ない（読み込みで対象が消えても、手放したとは言わない）。
  const ringWatchesTarget =
    ringGuard.armed &&
    ring.flow !== RING_EDIT_FLOW.Idle &&
    ring.flow !== RING_EDIT_FLOW.ConflictPaused;
  const ringTargetId = ring.targetId;
  const ringIsBoardOpen = ringGuard.isBoardOpen;
  const ringBoard = ringGuard.pending;
  useEffect(() => {
    if (!ringWatchesTarget || ringTargetPresent || ringTargetId === null || ringIsBoardOpen()) return;
    releaseRingTarget();
    // **選択は外さない**（B26。2026-11-03 の所有者の裁定）。年を動かして面がその年に存在しなく
    // なっても、道具が掴んで選択へ上げた面は選んだままにし、存在しないことは素性欄が言う。
    // 昇格の控えだけを捨てる（構える前の選択へは戻さない）。分けるの見張りも選択を触らない。
    forgetOwnPromotion();
    onTargetGone?.(ringTargetId);
  }, [
    ringWatchesTarget,
    ringTargetPresent,
    ringTargetId,
    ringIsBoardOpen,
    ringBoard,
    releaseRingTarget,
    forgetOwnPromotion,
    onTargetGone,
  ]);

  // --- Feed the provisional ring-edit primitives to the render sink on every draft
  // change (FR-22). An idle draft yields [] so the overlay vanishes on reset (教訓 5.2).
  useEffect(() => {
    drawSink.drawRingEdit(buildRingEditPrimitives(ring.draft, style, ring.draftBreak?.edges));
  }, [ring.draft, ring.draftBreak, drawSink, style]);

  // B64: Ctrl+Z の相手を道具が持っているか。**面を掴んでいるあいだはいつも持っている**
  // （2026-11-03 の所有者の裁定）: 頂点があれば 1 つ戻し、無ければ掴んだ面を離して選び直しへ
  // 戻る。だから大域の取り消しへは通さない。穴を消す側で面を掴んでいるとき（下書きが無い）は
  // 道具が受けないので、大域へ通す。
  const ringHasUndoPoint = ring.draft !== null;
  const onUndoPointChange = props.onUndoPointChange;
  // 面を掴んだ直後の Ctrl+Z も大域へ漏らさない（B391）。
  useReportUndoPoint(onUndoPointChange, ringHasUndoPoint);

  // B405: 編集メニューの「元に戻す」の行き先。頂点がある間だけ、Ctrl+Z と同じ
  // 点戻しを登録する。頂点が無いときの Ctrl+Z（掴んだ面を離す。2026-11-03 の
  // 裁定）は「戻す点」が無いのでメニューには載せない ―― その間のメニューは
  // 地図全体を取り消す。確認板が出ている間と、競合で止まっている間も登録しない。
  const onToolPointUndoChange = props.onToolPointUndoChange;
  const ringPointUndoOrNull =
    ring.draft !== null &&
    ring.draft.vertices.length > 0 &&
    ring.flow !== RING_EDIT_FLOW.Idle &&
    ring.flow !== RING_EDIT_FLOW.ConflictPaused &&
    ringGuard.pending === null
      ? ring.undoLastVertex
      : null;
  useReportToolPointUndo(onToolPointUndoChange, DRAFTING_TOOL.RingEdit, ringPointUndoOrNull);

  // --- Keyboard: Escape→cancel, Ctrl+Z→undo vertex (FR-78). Active while a session runs.
  const onDrawingChange = props.onDrawingChange;
  // **重なりで止まっている間は打鍵を受けない**（鍵盤は板のもの。教訓 5.95。穴あけ・分けると
  // 同じ形）。受けると Escape が板の下で下書きを捨て、Ctrl+Z が止まっている頂点を減らす。
  useToolKeydown({
    active: ring.flow !== RING_EDIT_FLOW.Idle && ring.flow !== RING_EDIT_FLOW.ConflictPaused,
    confirmOpen: () => ringGuard.pending !== null,
    escapeInEditable: false,
    onEscape: (e) => {
      // --- Esc の階段（設計書 §D.4 / 増分 5 の手直し B1）--------------------
      //
      // **1 回の Escape で 1 段だけ**戻る。旧版は 1 回で「手順の対象」「元からの選択」
      // 「道具」の三段をまとめて捨てていた（GPT #8）。
      //
      //   1. 打った頂点列がある → **頂点列だけをまとめて捨てる**（面も道具も保つ）
      //   2. 対象の面を掴んでいる → 面だけ離す（道具は持ったまま）
      //   3. どちらも無い → **何もせず大域の階段へ譲る**（preventDefault もしない）
      //
      // 3 で止めないのが肝である ―― 大域の `shell/escape-ladder.ts` が「頂点を外す →
      // 地物の選択を外す → 道具を『選ぶ』へ戻す」を順にやる。ここで止めると、道具を
      // 構えているあいだ素の状態へ戻る道が無くなる。3 の局面では `onDrawingChange` も
      // false を報せている（対象が null なら名乗らない）ので、名乗りと段が食い違わない。
      //
      // **0 段目がもう 1 つある**（増分 5 の手直し 2 回目）: 「捨てますか」の板が
      // 出ていたら、まずそれに答える。答え方は **なぜ聞いているか**で変わる
      // （設計書 §D.4.1 の 4 / 教訓 5.70）。
      if (ringGuard.pending !== null) {
        e.preventDefault();
        if (ringGuard.pending === DISCARD_REASON.Escape) ringGuard.discard();
        else ringGuard.keep();
        return;
      }
      if (ring.draft !== null && ring.draft.vertices.length > 0) {
        e.preventDefault();
        // **確定できる点数（3 点以上）まで来ていたら 1 度聞く**（§D.4.1 の 3）。
        if (ring.canConfirm) {
          ringGuard.askOnEscape();
          return;
        }
        ring.discardDraftVertices();
        return;
      }
      if (ring.targetId !== null) {
        e.preventDefault();
        ring.releaseTarget();
        unpromoteOwnTarget();
        return;
      }
      return;
    },
    onOtherKey: (e) => {
      // **頂点が無いときの Ctrl+Z は、掴んだ面を離して面の選び直しへ戻る**（2026-11-03 の
      // 所有者の裁定。2026-11-01 の B64 の取り込みで「受けずに大域の取り消しへ通す」に変えた
      // のを戻した）。離し方は上の Escape の 2 段目と同じで、道具は持ったまま、道具が昇格させた
      // 選択だけを元へ戻す。分ける・穴あけは今も、点が無ければ大域へ通す（裁定は輪郭だけ）。
      // Ctrl+Shift+Z はやり直しの別名なので受けない（`undoesToolPoint`）。
      if (ringHasUndoPoint && undoesToolPoint(DRAFTING_TOOL.RingEdit, e)) {
        e.preventDefault();
        if (ring.draft !== null && ring.draft.vertices.length > 0) {
          ring.undoLastVertex();
          return;
        }
        ring.releaseTarget();
        unpromoteOwnTarget();
      }
    },
    deps: [
      ring.flow,
      ring.draft,
      ring.targetId,
      ring.discardDraftVertices,
      ring.releaseTarget,
      ring.undoLastVertex,
      ring.canConfirm,
      ringHasUndoPoint,
      unpromoteOwnTarget,
      ringGuard,
    ],
  });

  // --- Report the in-progress ring-edit to the host so it suspends the GLOBAL shortcut
  // dispatcher (教訓 c1e5534): the controller's OWN Ctrl+Z (undo vertex) is the only
  // handler (no double undo, H2) AND a stray global Delete cannot fire during a
  // ring-delete (H1). The flow is the single truth; we only mirror it up.
  useReportDrawing(
    'layout',
    onDrawingChange,
    ring.flow !== RING_EDIT_FLOW.Idle && ring.targetId !== null,
    ring.targetId,
  );

  // **モーダルは別に報せる**（増分 5 の手直し A4 と同じ規律）。この道具の本物のモーダルは
  // 「描きかけを捨てますか」の板だけである ―― 下書きを持っているだけなら Ctrl+S は
  // 通してよいが、確認の背後で保存が走ると何に答えたのか分からなくなる。
  useReportModal('effect', props.onModalChange, ringGuard.pending !== null);

  // --- Map-input handler: a LEFT click resolves the feature under it and routes to the
  // hook (target select / vertex place / ring delete). The controller owns the hit-test
  // (教訓 5.14); the hook drives the state machine.
  // --- 案内・断り・確定の列をオプションバーへ（増分 5d / 設計書 §C.4 / E-2 / N-27）---
  //
  // 確定欄は 176px ＝ U-8 の下限（幅 60px）で 2 つが限度なので、［確定］［キャンセル］だけを
  // 置き、残りは設定欄へ差し込む。**testid は 1 つも変えていない**（T-1）。
  const optionBar = props.optionBar;
  const ringAdding = ring.subMode === RING_EDIT_SUBMODE.Add;
  const toggleSubMode = ring.toggleSubMode;
  const onDraftDiscarded = props.onDraftDiscarded;
  const onToggleSubMode = useCallback(() => {
    if (ringIsBoardOpen()) return;
    if (ringAdding && ring.canConfirm) {
      // B402: 持ち替えと同じ確認を使う。道具は降りず、承認してから削除側へ切り替える。
      store.getState().runAfterDraftSettled(toggleSubMode, true, DISCARD_REASON.Action);
      return;
    }
    toggleSubMode();
    if (ringAdding && ringVertexCount > 0) onDraftDiscarded?.(ringVertexCount);
  }, [ringIsBoardOpen, ringAdding, ring.canConfirm, store, toggleSubMode, ringVertexCount, onDraftDiscarded]);
  // 「吸着」の設定（［面を追加］と同じ店の設定・同じパネル）。設定を変えたら、その場で予告を捨てる
  // （切ったのに琥珀の輪が残ると「切ったのに効いている」と読める。教訓 5.5）。
  const snapSettings = useStore(store, (s) => s.snapSettings);
  const clearPreviewSnap = ring.clearPreviewSnap;
  const setSnapSettings = useCallback(
    (patch: Partial<SnapSettings>): void => {
      store.getState().setSnapSettings(patch);
      clearPreviewSnap();
    },
    [store, clearPreviewSnap],
  );
  const onSnapPopoverOpenChange = props.onSnapPopoverOpenChange;
  const ringCommit = useMemo(
    () => [
      ...(ringAdding
        ? [
            {
              id: 'confirm',
              testId: 'ring-edit-confirm',
              label: RING_EDIT_STRINGS.confirmRing,
              disabled: !ring.canConfirm,
              onClick: () => ring.confirm(),
            },
          ]
        : []),
      {
        id: 'cancel',
        testId: 'ring-edit-cancel',
        label: RING_EDIT_STRINGS.cancel,
        onClick: () => ring.cancel(),
      },
    ],
    // **同一性を安定させる**（増分 5 の手直し B3 の注記 7）。依存に道具の戻り値を
    // 丸ごと入れると **毎レンダー新しい配列と新しい関数**になり、帯への押し込みが
    // 毎回走る（`setCommit` は `onClick` を同一性で見るので常に「違う」になる）。
    [ringAdding, ring.canConfirm, ring.confirm, ring.cancel],
  );
  // ［一周の輪郭にする］（頂点が 1〜2 個の間）か［反対側にする］（側を選べる一周の輪郭）。どちらも無い局面では出さない。
  const ringDraft = ring.draft;
  const circlingAction = useMemo(() => {
    if (ringDraft === null) return null;
    if (canFlipRingSide(ringDraft)) return 'flip';
    return canCircleDraft(ringDraft) && readRingCircling(ringDraft) === null ? 'circle' : null;
  }, [ringDraft]);
  const ringExtras = useMemo(
    () => (
      <>
        <button
          type="button"
          data-testid="ring-edit-submode"
          onClick={onToggleSubMode}
        >
          {ring.subMode === RING_EDIT_SUBMODE.Add
            ? RING_EDIT_STRINGS.switchToDelete
            : RING_EDIT_STRINGS.switchToAdd}
        </button>
        {ringAdding && (
          <>
            <button
              type="button"
              data-testid="ring-edit-undo"
              disabled={ring.draft === null || ring.draft.vertices.length === 0}
              onClick={() => ring.undoLastVertex()}
            >
              {RING_EDIT_STRINGS.undoVertex}
            </button>
            {circlingAction !== null && (
              <CirclingButton
                circling={circlingAction === 'flip'}
                idPrefix="ring-edit"
                onCircle={ring.circleWorld}
                onFlip={ring.flipCirclingSide}
              />
            )}
            <label className="ring-edit-tool__grid">
              <input
                type="checkbox"
                data-testid="ring-edit-gridsnap"
                checked={ring.gridSnap}
                onChange={(e) => ring.setGridSnap(e.target.checked)}
              />
              {RING_EDIT_STRINGS.gridSnap}
            </label>
            {/* グリッドの行は上の欄が持つので、パネルには出さない。 */}
            <SnapOptions
              settings={snapSettings}
              onChange={setSnapSettings}
              gridSnap={undefined}
              onGridSnapChange={ring.setGridSnap}
              closeKey={TOOL_ID.EditRing}
              {...(onSnapPopoverOpenChange ? { onOpenChange: onSnapPopoverOpenChange } : {})}
            />
          </>
        )}
      </>
    ),
    [
      ringAdding,
      ring.subMode,
      ring.draft,
      ring.gridSnap,
      onToggleSubMode,
      ring.undoLastVertex,
      circlingAction,
      ring.circleWorld,
      ring.flipCirclingSide,
      ring.setGridSnap,
      snapSettings,
      setSnapSettings,
      onSnapPopoverOpenChange,
    ],
  );
  // 吸着の予告（「次の一手」欄）。断りの文があればそちらを出す（［面を追加］と同じ優先順）。吸着先がこの輪でもう
  // 使った頂点なら、クリックすると断られることを先に言う。
  const featureNameOf = props.featureNameOf;
  const previewSnap = ring.draft?.previewSnap ?? null;
  const previewSnapUsed =
    ring.draft !== null && previewSnap !== null &&
    vertexReuse(ring.draft, previewSnap.vertexId, previewSnap.coordinate) === 'same-turn';
  const snapHint =
    previewSnap === null
      ? null
      : previewSnapUsed
        ? ADD_STRINGS.snapAlreadyUsed
        : snapPreviewText(featureNameOf?.(previewSnap.featureId) ?? null);
  // **帯へ押し込む条件は「店の真実（いま構えている道具）」と AND する**（手直し 3 回目）。
  // 道具の `flow` は自分の state なので、`activeTool` が外れてから畳まれるまで **1 コミット
  // 遅れる**。その 1 コミットのあいだに押し直すと、**降りたばかりの道具が次の持ち主の
  // 中身を自分のもので上書きする**（実測: 分ける → 選ぶ で対象欄が「手順 1/4（選んで
  // いません）」になり、そのあと空で固まった）。押し込みは店が「いまこの道具」と
  // 言っているあいだだけにする。
  const ringArmedHoldsBar = (ring.flow !== RING_EDIT_FLOW.Idle) && ringGuard.armed;
  // 描いている輪が制約に反しているあいだは、その知らせを断りとして出す（FR-25）。
  const refusal = ring.message ?? ring.draftBreak?.text ?? null;
  useToolBarChrome({
    optionBar,
    active: ringArmedHoldsBar,
    slotId: 'ring-edit',
    nextStep: refusal ?? snapHint ?? ring.guide,
    nextStepIsRefusal: refusal !== null,
    commit: ringCommit,
    extras: ringExtras,
  });

  // --- 対象欄（240px）は **この道具が自分で押し込む**（増分 5 の手直し B3 / バグ狩り #6）--
  //
  // `shell/ToolOptionBar` の `TOOLS_WITH_OWN_TARGET` に輪郭が入ったので、あちらは
  // `activeFeature` から対象欄を作らない。それまでは **1 度も面を押していないのに一覧で
  // 選んだ地物の名前が出て**、次の一手の「編集する面を選んでください」と矛盾していた。
  // 名前の作り方は `describeOptionBarTarget` をそのまま使う（写像表を増やさない＝教訓 5.29）。
  //
  // **空へ戻すのは後片付けでやる**（`useToolBarChrome` と同じ理由＝教訓 5.68）。5 つの
  // コントローラは全部が同時にマウントされているので、effect の本体で「降りているなら
  // 空へ」と書くと、構えていない道具が構えている道具の押し込みを踏み消す。
  const ringStage =
    ring.targetId === null ? RING_EDIT_STRINGS.stage(1) : RING_EDIT_STRINGS.stage(2);
  // 掴んだ対象が引けない・掴んでいなくて選んだ地物がその年に存在しないときは、上の帯と同じく
  // 「（この年には存在しません）」と言う（B158）。
  const ringAbsentText = useAbsentTargetText(store, props.describeAbsent, ring.targetId);
  const liveRevision = useLiveRevision(store);
  const ringTargetName = useMemo(() => {
    if (ring.targetId === null) return ringAbsentText;
    const feature = resolveFeature(ring.targetId);
    return feature === undefined ? ringAbsentText : describeOptionBarTarget(feature);
  }, [ring.targetId, resolveFeature, ringAbsentText, liveRevision]);
  useToolBarTarget({
    optionBar,
    active: ringArmedHoldsBar,
    stage: ringStage,
    targetName: ringTargetName,
  });

  const reachDegAt = useCallback(
    (x: number, y: number): number => snapReachDeg(screenToWorld, snapSettings.tolerancePx, x, y),
    [screenToWorld, snapSettings.tolerancePx],
  );
  const poleReachDegAt = useCallback(
    (e: Parameters<typeof poleReachDeg>[2]): number => poleReachDeg(screenToWorld, snapSettings, e),
    [screenToWorld, snapSettings],
  );

  // 地図の上にいる最後のカーソル。`Ctrl` だけを押し離ししたときに、同じ位置の予告を出し直す。
  const lastPointerRef = useRef<{ clientX: number; clientY: number; ctrlKey: boolean } | null>(null);

  const onMapPointerDown = useCallback(
    (e: { clientX: number; clientY: number; button?: number; ctrlKey?: boolean }) => {
      if (e.button !== undefined && e.button !== 0) return;
      const world = screenToWorld(e.clientX, e.clientY);
      // `Ctrl` を押している間は既存の頂点への吸着を切る（［面を追加］と同じ。クリックのイベント自身から読む）。
      ring.handleClick(world, featureAtPoint(world), e.ctrlKey === true, reachDegAt(e.clientX, e.clientY), poleReachDegAt(e));
    },
    [ring, screenToWorld, featureAtPoint, reachDegAt, poleReachDegAt],
  );

  const onMapPointerMove = useCallback(
    (e: { clientX: number; clientY: number; ctrlKey?: boolean }) => {
      const ctrlKey = e.ctrlKey === true;
      lastPointerRef.current = { clientX: e.clientX, clientY: e.clientY, ctrlKey };
      // Only meaningful while drafting; the hook ignores a preview with no draft.
      ring.updatePreview(screenToWorld(e.clientX, e.clientY), ctrlKey, reachDegAt(e.clientX, e.clientY), poleReachDegAt(e));
    },
    [ring, screenToWorld, reachDegAt, poleReachDegAt],
  );

  // **ポインタが地図を出たら、カーソルを追う仮の頂点と辺を消す**（B338。所有者の答え 2026-12-11 の問 23）。
  // 地図へ戻れば次の移動がまた出す。置いた頂点は残る。
  const onMapPointerLeave = useCallback(() => {
    lastPointerRef.current = null;
    ring.clearPreview();
  }, [ring]);

  // カーソルを動かさずに `Ctrl` を押し離ししたら、同じ位置の予告を出し直す。確認の画面が出ている間は待つ。
  useControlKeyWatch(
    ring.flow === RING_EDIT_FLOW.Drafting,
    (ctrlKey) => {
      const last = lastPointerRef.current;
      if (last === null || last.ctrlKey === ctrlKey || ringGuard.pending !== null) return;
      lastPointerRef.current = { ...last, ctrlKey };
      ring.updatePreview(
        screenToWorld(last.clientX, last.clientY),
        ctrlKey,
        reachDegAt(last.clientX, last.clientY),
        poleReachDegAt({ ...last, ctrlKey }),
      );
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

  if (ring.flow === RING_EDIT_FLOW.Idle) return null;

  return (
    <div className="ring-edit-tool" data-testid="ring-edit-tool" data-flow={ring.flow}>
      {/* The transparent map-input bridge mounted while a session runs (教訓 5.14):
          forwards LEFT presses to the hook (target / vertex / ring input) AND
          camera-only events (wheel + non-left pointer) to the live dispatcher so
          中ボタンパン / ホイールズーム keep working. */}
      <ToolInputBridge
          className="ring-edit-tool__input"
          testId="ring-edit-input-layer"
        onMapPointerDown={onMapPointerDown}
        onMapPointerMove={onMapPointerMove}
        onMapPointerLeave={onMapPointerLeave}
        onMapWheel={onMapWheel}
        onMapCameraPointerDown={onMapCameraPointerDown}
        onMapCameraPointerMove={onMapCameraPointerMove}
        onMapCameraPointerUp={onMapCameraPointerUp}
        onMapCameraPointerCancel={onMapCameraPointerCancel}
      />

      {/* 案内・断り・確定の列は **オプションバーへ移した**（増分 5d / 設計書 §C.4 /
          E-2 / N-27）。地図の上に押せる部品を置かないので K-2 の事故が構造的に
          起こり得ない。ここに残すのは観測のミラーだけである。 */}
      <span className="ring-edit-tool__guide" data-testid="ring-edit-guide" hidden>
        {ring.guide}
      </span>
      {ring.message !== null && (
        <span className="ring-edit-tool__message" data-testid="ring-edit-message" hidden>
          {ring.message}
        </span>
      )}
      {ring.draftBreak !== null && (
        <span data-testid="ring-edit-break" hidden>
          {ring.draftBreak.text}
        </span>
      )}
      <span data-testid="ring-edit-vertex-count" hidden>
        {ring.draft?.vertices.length ?? 0}
      </span>

      {/* **輪郭を消す前の確認**（N-05 / 設計書 §A.3。増分 7 の中身 7）。器は削除・錨と
          同じ 1 つで、**「最後の外周を消すと面ごと消える」を事前に文で**出す。 */}
      {ring.pendingDelete !== null && (
        <ImpactConfirmDialog
          {...(props.onImpactModalChange ? { onModalChange: props.onImpactModalChange } : {})}
          testIdPrefix="ring-delete-impact"
          title={ring.pendingDelete.coastlines > 0
            ? PROPERTY_STRINGS.seaDeleteTitle
            : PROPERTY_STRINGS.ringDeleteTitle(ringKindLabel(ring.pendingDelete.ringKind))}
          groups={[
            {
              testId: 'gone',
              heading: PROPERTY_STRINGS.impactHeadingGone,
              lines: ring.pendingDelete.lastTerritory
                ? [
                    PROPERTY_STRINGS.ringDeleteLineShape(
                      ringKindLabel(ring.pendingDelete.ringKind),
                    ),
                    lastTerritoryLine(
                      formatThisTime(anchorTime()),
                      ring.pendingDelete.snapshot.deletedFeatureId === undefined
                        ? null
                        : (props.describeReappearsAfterDelete?.(
                            ring.pendingDelete.snapshot.deletedFeatureId,
                          ) ?? null),
                    ),
                  ]
                : [
                    ring.pendingDelete.coastlines > 0
                      ? PROPERTY_STRINGS.seaDeleteLineShape(ring.pendingDelete.coastlines)
                      : PROPERTY_STRINGS.ringDeleteLineShape(ringKindLabel(ring.pendingDelete.ringKind)),
                  ],
            },
            // 下位領域を全て失って自動で消える上位領域（H2）。行が無ければ器は群を出さない。
            {
              testId: 'auto',
              heading: PROPERTY_STRINGS.impactHeadingAuto,
              lines:
                ring.pendingDelete.lastTerritory && ring.pendingDelete.snapshot.deletedFeatureId !== undefined
                  ? (props.describeEmptiedAfterDelete?.(ring.pendingDelete.snapshot.deletedFeatureId) ?? [])
                  : [],
            },
          ]}
          confirmLabel={ring.pendingDelete.coastlines > 0 ? PROPERTY_STRINGS.seaDeleteConfirm : PROPERTY_STRINGS.ringDeleteConfirm}
          cancelLabel={PROPERTY_STRINGS.impactCancel}
          note={PROPERTY_STRINGS.impactUndoNote}
          onConfirm={() => ring.confirmPendingDelete()}
          onCancel={() => ring.cancelPendingDelete()}
        />
      )}

      {ring.flow === RING_EDIT_FLOW.ConflictPaused && (
        <p data-testid="ring-edit-conflict-paused" role="status">
          {RING_EDIT_STRINGS.conflictPaused}
        </p>
      )}

      {/* 確定できる輪郭を捨てる前の確認（設計書 §D.4.1 の 3）。**器は追加の道具・
          分ける・穴あけと共有の本物のモーダル**なので、この板が出ているあいだ地図の
          入力ブリッジは背面の覆いに遮られる（K-2 / 教訓 5.14）。 */}
      <DraftGuardConfirm idPrefix="ring-edit-draft-discard" guard={ringGuard} />
    </div>
  );
}

