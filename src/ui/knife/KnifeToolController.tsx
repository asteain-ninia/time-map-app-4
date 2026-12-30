// U26 — the knife-tool INTEGRATION component (FR-90 / FR-92 / FR-93 / FR-94,
// 教訓 5.2 / 5.7 / 5.8 / 5.11 / 5.14).
//
// This is the layer-crossing wiring the spec's 実装方針 demands: the pure
// {@link useKnifeTool} hook + the pure {@link buildKnifePrimitives} render-batch
// builder are USELESS until the UI calls them. This component is that call site —
// the消費する ui コンシューマ the integration lens flagged as missing. It binds to the
// single-truth session store (U16), and:
//   - starts / discards a knife session from the toolbar tool + mode (教訓 5.2 全
//     経路): selecting `edit.knife` in 編集モード starts; leaving the tool / mode
//     funnels through `resetForSwitch` so no一時状態 leaks (受け入れ基準 8);
//   - turns map-input pointer events into target selection (SelectingTarget) or cut
//     points (DrawingCut), with the固定円ヒット優先 designed alongside the visual
//     overlay (教訓 5.14): a click while drawing first asks "inside the固定円?" and
//     routes to閉線確定 vs頂点追加 accordingly;
//   - wires every COMPLETE trigger (confirmCut / confirmInheritor / save) to the
//     hook (教訓 5.7); 確定 assembles the proposal and runs U13 (FR-94);
//   - wires Escape→cancel and Ctrl+Z→undo (FR-78);
//   - feeds `buildKnifePrimitives(state)` to the injected render sink on every state
//     change so the overlay / target emphasis / cut preview / 固定円 are drawn (FR-90
//     / FR-92), and hands 非継承側プロパティ入力 to the RIGHT PANEL's「新規の姿」through
//     the shared {@link AddDraftStore} (FR-93 / 司令塔の決定 (5)): the same U23 form the
//     add tool uses, at the same place, so the map is never covered by the form. The
//     対象面強調 geometry is resolved from THIS session's own `targetId` through the
//     injected `resolveLeafShape` — the same live-lookup the host's `featureAtPoint`
//     picks from — so 強調 == クリックで取得した対象 (W3-A 単一真実源, 教訓 5.29).
//
// The component holds NO domain truth and writes the store ONLY through the
// host-supplied `onCommitted` (教訓 5.22 確定までの非破壊 / 単一の真実源).

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ToolInputBridge, useToolCameraPassthrough } from '../shell/ToolInputBridge';
import {
  NOOP_COMMITTED,
  type ScreenToWorld,
  type FeatureAtPoint,
  type ResolveLeafShape,
  type ResolveAnchorTime,
  type ResolveFeature,
  type ResolveVertexStore,
} from '../shell/tool-ports';
import { useTargetPromotion } from '../shell/useTargetPromotion';
import {
  useReportDrawing,
  useReportModal,
  useReportToolPointUndo,
  useReportUndoPoint,
} from '../shell/useToolReports';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { EditProposal, ProcessResult } from '../../domain/consistency/index';
import type { FeatureId, ShapeToolIdPorts } from '../../domain/ids';
import { timePointKey } from '../../domain/anchor-id';
import { FEATURE_KIND, featureDisplayName, type LeafFeature } from '../../domain/feature';
import { createGeoParams } from '../../domain/geo/geo-params';
import { placedShortWay } from '../../domain/geo/long-edge';
import { leafShapePieces, resolveLeafShape as recordedLeafShape } from '../../domain/hierarchy/resolve-shape';
import { shapeCirclesWorld } from '../../domain/ring';
import { pressedPole } from '../../domain/world-ring/pole-press';
import {
  KNIFE_LINE_KIND,
  KNIFE_PHASE,
  MIN_POINTS_TO_CUT,
  confirmedArea,
  pieceAreasKm2,
  INITIAL_PLACES,
  placeOf,
  placesFor,
  sideAreaKm2,
  smallestPieceIndex,
  shouldCloseOnCircleClick,
  splitsIntoManyPieces,
  summarizePieces,
  type SplitEditProposal,
  type SplitResult,
} from '../../domain/knife/index';
import { canCircleCut, circlingCut } from '../../domain/knife/circling-cut';
import { CirclingButton } from '../add/CirclingButton';
import { formatAreaKm2 } from '../property/messages';

import { buildKnifePrimitives, DEFAULT_KNIFE_STYLE, type KnifeStyle } from '../../render/knife-batch';
import type { DrawPrimitive } from '../../render/map-renderer';
import type { TargetShape } from '../../render/reaffiliation-batch';
import { type MapCameraInput, NOOP_MAP_CAMERA_INPUT } from '../map/index';

import type { SessionStore } from '../state/store';
import { initialTargetOf } from '../shell/tool-initial-target';
import { TOOL_ID } from '../shell/tools';
import { EDIT_MODE } from '../state/session';
import { useToolKeydown } from '../shell/useToolKeydown';
import { DRAFTING_TOOL, undoesToolPoint, type ToolPointUndoChange } from '../shell/tool-keys';
import type { OptionBarStore } from '../shell/option-bar';
import { useToolBarChrome, useToolBarTarget } from '../shell/useToolBarChrome';
import { describeOptionBarTarget } from '../shell/ToolOptionBar';
import { useAbsentTargetText, type DescribeAbsent } from '../shell/useAbsentTargetText';
import { useLiveRevision } from '../shell/useLiveRevision';
import {
  DISCARD_REASON,
  DraftGuardConfirm,
  escapeAsksBeforeDiscard,
} from '../shell/DraftDiscardConfirm';
import { DRAFT_DISCARD_STRINGS } from '../shell/strings';
import { useDraftSwitchGuard, type DraftSwitchGuard } from '../shell/useDraftSwitchGuard';
import type { DraftLostHandler } from '../shell/useDraftTimeGate';
import { useDeferredCommit, type CommitScheduler } from '../shell/useDeferredCommit';

import { initialFieldsOf, type AddDraftPrompt, type AddDraftStore } from '../add/add-draft-store';
import { poleReachDeg } from '../add/snap-reach';
import { ADD_STRINGS } from '../add/strings';
import { ADD_TOOL_KIND, type ParentCandidate } from '../../domain/add/index';

import { InheritorModal } from './InheritorModal';
import type { IslandChoicesProps } from './IslandChoices';
import { KNIFE_DIRECTION_LABEL, KNIFE_STRINGS } from './strings';
import {
  KNIFE_FLOW,
  useKnifeTool,
  type StartSplitProcess,
} from './useKnifeTool';
import type { VertexReuseCheck } from '../../domain/vertex-reuse';

// --- Injected ports (the layer-crossing contracts; 教訓 5.33) ----------------

/** The render sink the provisional knife primitives are pushed into (U17). */
export interface KnifeDrawSink {
  drawKnife(primitives: readonly DrawPrimitive[]): void;
}

export interface KnifeToolControllerProps<S> {
  readonly carveEndNotice?: (targetId: FeatureId) => string | null;
  readonly store: StoreApi<SessionStore<S>>;
  /** 選んだまま存在しない年の地物の名前を引く口（B158。上の帯の `describeAbsent` と同じもの）。 */
  readonly describeAbsent?: DescribeAbsent<S> | undefined;
  /**
   * オプションバー（設計書 §C.4）。**確定の列はここに表示する**（増分 5d / E-2）。地図の下端中央に
   * 配置していた列をここへ移すことで、地図のクリックを奪う事故（K-2）が構造的に起こらなくなる。
   * 渡さなければ従来どおり何も追加しない。
   */
  readonly optionBar?: OptionBarStore | undefined;
  /** U13 process-start adapter (host-bound; spec §依存 U13). */
  readonly startProcess: StartSplitProcess<S>;
  /** Injected id minting (NFR 5.8). */
  readonly ids: ShapeToolIdPorts;
  /** 元の頂点を新しい片が使い回してよいかの判定（確定の時点で作る。省略時は常に使い回す）。 */
  readonly reusableVertex?: () => VertexReuseCheck;
  /** `useKnifeTool` の同じ名前の口。 */
  readonly cutRefusal: ((target: LeafFeature, result: SplitResult, inheritIndex: number) => string | null) | undefined;
  /** Resolve a clicked feature id → domain Feature (LEAF gate is in the hook). */
  readonly resolveFeature: ResolveFeature;
  /** Resolve the live vertex store for geometry. */
  readonly resolveStore: ResolveVertexStore;
  /** The anchor time the split confirms at (UI 文脈優先). */
  readonly anchorTime: ResolveAnchorTime;
  /** Pointer client-coords → world (U17). */
  readonly screenToWorld: ScreenToWorld;
  /** Feature id under a world point (host hit-test). */
  readonly featureAtPoint: FeatureAtPoint;
  /**
   * Resolve the TOOL'S OWN target leaf id → its shape for the対象面強調 (W3-A).
   * Omitted ⇒ no emphasis is drawn (a host without a live domain).
   */
  readonly resolveLeafShape?: ResolveLeafShape | undefined;
  /** The provisional-knife render sink (U17). */
  readonly drawSink: KnifeDrawSink;
  /**
   * Forward the camera-only raw events (wheel + non-left pointer) from the knife
   * input bridge to the live map dispatcher (bughunt: ナイフ描画中の中ボタンパン/
   * ホイールズーム). The bridge covers the whole map while selecting / drawing
   * (教訓 5.14), so without this the wheel / middle-button events it captures never
   * reach the dispatcher and 地図のパン/ズームが死ぬ. Optional: defaults to a no-op.
   */
  readonly mapCameraInput?: MapCameraInput | undefined;
  /** Host commit handler (教訓 5.11): swap state + re-resolve selection. */
  readonly onCommitted?: ((result: ProcessResult<S>, snapshot: SplitEditProposal) => void) | undefined;
  /** Host conflict handler (FR-62): open the conflict-resolution flow. */
  readonly onConflicts?:
    | ((result: ProcessResult<S>, proposal: EditProposal<SplitEditProposal>, resume: () => void) => void)
    | undefined;
  /**
   * Report whether a knife session is in progress (bughunt3). The host raises the
   * global-shortcut suspension while this is true so the controller's OWN Ctrl+Z
   * (undoCutPoint during DrawingCut, FR-78) is the only handler — the global EditUndo
   * no longer also fires (H2 二重undo) — AND so a stray global Delete cannot hit the
   * active feature while the InheritorModal / property form (H1 modal-pass-through) is
   * up. Fires `true` whenever the flow is past Idle, `false` on return to Idle.
   */
  readonly onDrawingChange?: ((drawing: boolean, target?: FeatureId) => void) | undefined;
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
   * 確定を遅らせる口（進行表示のため）。検査は同期の実装を差し込む
   * （`useDeferredCommit` の注記）。
   */
  readonly commitScheduler?: CommitScheduler | undefined;
  /**
   * **打ちかけの分断線を捨てたことを伝える口**（増分 5 の手直し 2 回目。追加の道具の
   * `onDraftDiscarded` と同じ役割）。捨てた頂点の数を状態行へ出すために要る ――
   * 黙って消さないのがこの増分の規律である（設計書 §D.4.1）。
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
  /**
   * 非継承側の素性入力を **右パネルの「新規の姿」**へ渡す口（司令塔の決定 (5) /
   * 設計書 §B.5 の台帳 #9 / §C.2 の 27）。追加の道具（`AddToolController`）と同じ橋で、
   * 地図の真ん中に板を出さないために要る。
   *
   * **省略できるのは型の上だけ**である。渡さないと「素性を入れる局面なのに入力の口が
   * どこにも無い」＝手順が進まない状態になるので、合成ルートは必ず渡すこと（単体テストも
   * `AddDraftForm` を一緒に載せる形にしてある）。
   */
  readonly addDraft?: AddDraftStore | undefined;
  /** Provisional draw style override. */
  readonly style?: KnifeStyle | undefined;
}

/**
 * 上位領域の候補は **常に空**である（`showParent: false` なので欄そのものは表示されない）。毎
 * レンダー新しい配列を作らないよう固定する（`AddDraftStore` は参照の同一性で変更を判定するため、
 * 作り直すと設定のたびに購読者へ通知される）。
 */
const NO_PARENT_CANDIDATES: readonly ParentCandidate[] = [];

/**
 * 上位領域は **ドメインが元の面から引き継ぐ**（FR-44）ので、選択させず、呼ばれても何もしない。
 * `showParent: false` と対で置く（選択欄が出ないので呼ばれることは無いが、念のため空処理を
 * 渡しておく）。
 */
const NOOP_CHOOSE_PARENT = (): void => {
  /* 非継承側の上位領域は assembleSplitProposal が元の面から継ぐ (FR-44) */
};

export function KnifeToolController<S>(props: KnifeToolControllerProps<S>): JSX.Element | null {
  const {
    store,
    startProcess,
    ids,
    reusableVertex,
    cutRefusal,
    resolveFeature,
    resolveStore,
    anchorTime,
    screenToWorld,
    featureAtPoint,
    resolveLeafShape,
    drawSink,
    onConflicts,
    style,
  } = props;
  const optionBar = props.optionBar;
  const mapCameraInput = props.mapCameraInput ?? NOOP_MAP_CAMERA_INPUT;

  // ROOT FIX (bughunt2: per-wheel-notch App re-render re-rendered ALL overlay
  // controllers). The固定円 world radius (circleRadiusPx / zoom) and the閉線スナップ
  // 判定 must track the LIVE camera zoom, but the zoom scalar used to be LIFTED into
  // App (useStore at the App level) and threaded down as a `zoom` prop. Because the
  // render-camera mirror writes a new store.camera.zoom on EVERY wheel notch, that
  // App-level subscription re-rendered the WHOLE overlay subtree once per notch
  // (技術方針 2.3 の部分後退). Subscribing to the zoom HERE — the ONLY consumer —
  // keeps the固定円 reactive while leaving the zoom scalar OFF the App render path,
  // so a wheel notch re-renders只 this controller, not its siblings (二重真実源を
  // 作らない: the store camera stays the single zoom truth, 教訓 5.29).
  const zoom = useStore(store, (s) => s.camera.zoom);
  const snapSettings = useStore(store, (s) => s.snapSettings);

  const onCommitted = props.onCommitted ?? NOOP_COMMITTED;

  const { promoteTargetSelection, unpromoteOwnTarget, forgetOwnPromotion } = useTargetPromotion(store);

  // W3-B — CANCEL = leave the tool. **これは「やめる」と言われたときの経路だけである**
  // （［キャンセル］ボタン・拒否の dismiss・継承先の板や素性入力の板の取消）。ボタンとして
  // ［キャンセル］を押したのは「この作業をやめる」という意思表示だから、道具ごと降りてよい。
  //
  // **Escape はここを通らない**（増分 5 の手直し B1 / 設計書 §D.4）。Escape は 1 回で
  // 1 段だけ戻る階段で、道具を降りるのは階段のいちばん下 ―― そこは大域の
  // `shell/escape-ladder.ts` の持ち場なので、道具側からは `setActiveTool(null)` を
  // 呼ばない。下の keydown の注記を参照。
  //
  // Un-promoting the target alone left the toolbar button `aria-pressed=true` while the
  // session was disarmed, so pressing the SAME button again ran the store's press-toggle
  // (tool → null) instead of re-arming — the knife could only be revived by detouring
  // through another tool. Releasing `activeTool` here keeps the toolbar's pressed state
  // and the session's armed state ONE truth (教訓 5.2 全経路で破棄 + 単一の真実源), so the
  // next press always re-arms. Same規約 as ring-edit (8950639).
  const releaseToolOnCancel = useCallback(() => {
    unpromoteOwnTarget();
    store.getState().setActiveTool(null);
  }, [unpromoteOwnTarget, store]);

  // 片の大小（既定の継承先・小さい方の枠）は、板に出す面積と同じプロジェクトの惑星で測る（B325）。
  const resolveGeoParams = useCallback(() => {
    const settings = store.getState().projectSettings;
    return createGeoParams(settings.equatorLengthKm, settings.flattening);
  }, [store]);

  const knife = useKnifeTool<S>({
    resolveFeature,
    resolveStore,
    resolveGeoParams,
    anchorTime,
    ids,
    ...(reusableVertex === undefined ? {} : { reusableVertex }),
    cutRefusal,
    startProcess,
    onCommitted,
    onTargetSelected: promoteTargetSelection,
    onCancelled: releaseToolOnCancel,
    ...(onConflicts ? { onConflicts } : {}),
  });

  // --- W3-A: the対象面強調 geometry. THE TOOL'S OWN target (`knife.state.targetId`) is
  // the single source — NOT the store's `activeFeature`. The old App-level hook keyed the
  // emphasis on the selection, which (a) drew an amber "target" over a leftover selection
  // while the knife was still ASKING for a target, and (b) drifted from the click's own
  // resolution: 対象取得 went through the display-resolved `drawnAreaAt` (the drawn
  // AGGREGATE id) while the emphasis went through the raw-leaf `leafShapeAt`, so at the
  // default 集約表示 the highlight either vanished (FR-35 shapeless aggregate) or lit up
  // the parent's OWN footprint somewhere else entirely (FR-37 直轄領構成). Resolving the
  // tool's own target through the SAME live-lookup the host's `featureAtPoint` picks from
  // makes 強調 == クリックで取得した対象 == 実際に切られる形 (単一真実源, 教訓 5.29).
  //
  // Memoized on the session state so a camera-only re-render (this controller subscribes
  // to `zoom` for the固定円) never re-resolves the geometry — camera stays off the
  // shape-resolution path (技術方針 2.3).
  //
  // W3-AB fix-forward (レビュー HIGH「取得済み target が時刻/FR-113 に追随しない」): the
  // memo ALSO keys on the live inputs the injected `resolveLeafShape` reads at call time —
  // 時刻 / domain / FR-113 filter / display-control. The removed `useKnifeTargetShape` hook
  // subscribed to the store and so re-resolved on those; keying only on the session state
  // FROZE the emphasis at acquisition, so a timeline move left the user looking at the OLD
  // instant's shape while 確定 cut at `anchorTime()` = the CURRENT time (強調 ≠ 実際に切られ
  // る形 — the exact defect W3-A claimed to close), and a 個別非表示 left a hidden feature
  // emphasised and splittable. `camera` is deliberately NOT among the keys: the gate stays a
  // SKIP for camera and a PASS-THROUGH for everything the resolution actually depends on
  // (the invariant the deleted knife-target-shape.test.tsx pinned as「skip, not freeze」).
  const liveTime = useStore(store, (s) => s.currentTime);
  const liveDomain = useStore(store, (s) => s.domain);
  const liveFilter = useStore(store, (s) => s.filter);
  const liveDisplayControl = useStore(store, (s) => s.displayControl);
  // 隠した面は選んでいるあいだだけ描くので、引く関数は選択も読む（B134）。
  const liveActiveFeature = useStore(store, (s) => s.activeFeature);
  const knifeState = knife.state;
  const targetShape = useMemo((): TargetShape | undefined => {
    if (
      knifeState.phase === KNIFE_PHASE.Inactive ||
      knifeState.phase === KNIFE_PHASE.SelectingTarget
    ) {
      return undefined;
    }
    return resolveLeafShape?.(knifeState.targetId);
  }, [
    knifeState,
    resolveLeafShape,
    // Live resolution inputs (read INSIDE the port; listed so the memo tracks them).
    liveTime,
    liveDomain,
    liveFilter,
    liveDisplayControl,
    liveActiveFeature,
  ]);

  // --- V10 ④（現状分析 §11-14）: 飛び地のある面（と外周が自分に接する面）は、分断線が
  // 何度横切っても 2 つにまとまる。**確定の前に**言う ―― 分断線を引いている間の「次の一手」と
  // 継承先の板の両方に出す。判定はドメインの分割と同じ 1 本（`splitsIntoManyPieces`）を見る
  // （教訓 5.29。分割がどの経路を通るかと、画面が言うことを食い違わせない）。
  //
  // **穴のある面はもう 2 つにまとまらない**（増分 8B の手直し / B69）。外周を切片で分けて
  // 穴を差し引くので、穴だけを持つ面には注記を出さない。`splitsIntoManyPieces` は保存された
  // ままの経度を受けても経度をつないでから判定する（反証 2-4）。
  const targetIdForNotice = knifeState.phase === KNIFE_PHASE.Inactive || knifeState.phase === KNIFE_PHASE.SelectingTarget
    ? undefined : knifeState.targetId;
  const twoPiecesReason = useMemo((): string | null => {
    if (targetShape === undefined || targetIdForNotice === undefined) return null;
    const target = resolveFeature(targetIdForNotice);
    if (target?.kind !== FEATURE_KIND.Leaf) return null;
    // B328: 強調する形は日付変更線でつながっていても、分割は記録の片を切る。
    // この注記だけは leafShapeAt と同じ記録の輪を使う（splitsIntoManyPieces 内で経度をつなぐ）。
    if (shapeCirclesWorld(target.shape)) {
      return (leafShapePieces(target.shape)?.length ?? 0) > 1 ? KNIFE_STRINGS.twoPiecesReasonExclave : null;
    }
    const recorded = recordedLeafShape(target.shape, resolveStore());
    if (recorded === undefined || recorded.length === 0 || splitsIntoManyPieces(recorded)) return null;
    // 1 多角形で 2 つにまとまるのは、外周が自分に接している（くびれで囲んだ入り江）面だけ。
    // これを「穴」と呼ぶのは今までどおり（言い換えは 8E の文言の総点検で）。
    return recorded.length > 1
      ? KNIFE_STRINGS.twoPiecesReasonExclave
      : KNIFE_STRINGS.twoPiecesReasonHole;
  }, [targetShape, targetIdForNotice, resolveFeature, resolveStore, liveDomain, liveTime]);
  const twoPiecesNote =
    twoPiecesReason === null
      ? null
      : KNIFE_STRINGS.twoPiecesNote(twoPiecesReason);

  // --- V10 / N-09: 片を「番号・方角・面積」で呼ぶ。面積は **素性欄と同じ測り方**
  // （プロジェクトの測地設定＋`formatAreaKm2`）にする ―― 板と素性欄で同じ片の面積が
  // 違う数で出ると、どちらを信じればよいか分からなくなる。
  const equatorLengthKm = useStore(
    store,
    (s) => s.projectSettings.equatorLengthKm,
  );
  const flattening = useStore(store, (s) => s.projectSettings.flattening);
  const geoParams = useMemo(
    () => createGeoParams(equatorLengthKm, flattening),
    [equatorLengthKm, flattening],
  );
  // 板の面積と、小さい方の枠の片は、同じ `pieceAreasKm2` の数から出す（教訓 5.44）。
  const pieceAreas = useMemo((): readonly string[] | undefined => {
    if (knifeState.phase !== KNIFE_PHASE.ChoosingInheritor) return undefined;
    return pieceAreasKm2(knifeState.result, geoParams).map(formatAreaKm2);
  }, [knifeState, geoParams]);
  const smallestIndex = useMemo((): number | undefined => {
    if (knifeState.phase !== KNIFE_PHASE.ChoosingInheritor) return undefined;
    return smallestPieceIndex(knifeState.result, geoParams);
  }, [knifeState, geoParams]);
  // 飛び地の形・呼び名は行き先を変えても同じなので、切ったときの外周ごとの土地から 1 度だけ作る。
  const outlines =
    knifeState.phase === KNIFE_PHASE.ChoosingInheritor ? knifeState.result.outlines : undefined;
  const islandRows = useMemo(() => {
    if (outlines === undefined || outlines.islands.length === 0) return undefined;
    const areas = outlines.islands.map(({ whole }) => confirmedArea(whole));
    const all = [...areas, ...outlines.fixed.map(({ whole }) => confirmedArea(whole))].flat();
    return summarizePieces(areas, all).map(({ number, direction }, i) => ({
      area: areas[i]!,
      label: KNIFE_STRINGS.islandLabel(
        number,
        KNIFE_DIRECTION_LABEL[direction],
        formatAreaKm2(sideAreaKm2(outlines.islands[i]!.whole, geoParams)),
      ),
      options: placesFor(outlines.islands[i]!),
    }));
  }, [outlines, geoParams]);
  const { placeIsland, showIsland } = knife;
  const islands = useMemo((): IslandChoicesProps | undefined => {
    if (islandRows === undefined || outlines === undefined || knifeState.phase !== KNIFE_PHASE.ChoosingInheritor) {
      return undefined;
    }
    return {
      islands: islandRows.map((row, i) => ({ ...row, place: placeOf(outlines.islands[i]!, i, knifeState.result.islandPlaces ?? INITIAL_PLACES, knifeState.selectedIndex) })),
      geometric: outlines.geometric === true,
      shownIsland: knifeState.shownIsland,
      onPlace: placeIsland,
      onShow: showIsland,
    };
  }, [islandRows, outlines, knifeState, placeIsland, showIsland]);
  // 板を開いたまま扁平率を変えたら、選び直していない既定の継承先を新しい大小に合わせて更新する
  // （B330）。面積と小さい方の枠は上の memo で今の設定をもとに計算し直すため、既定だけ古い
  // 大小のままだと、板の面積でいちばん大きい片と既定の継承先が食い違う。
  const followGeoParams = knife.followGeoParams;
  // 描く前に追随させる（面積だけ新しい設定で、選択が古い大小のままの 1 コマを作らない）。
  useLayoutEffect(() => {
    followGeoParams(geoParams);
  }, [followGeoParams, geoParams]);

  // W3-AB fix-forward: when the target stops resolving (FR-113 hidden / no longer effective
  // at the current time), the session must not keep a ghost target — drop back to 対象選択
  // with the tool still ARMED, mirroring the store's own heal (setCurrentTime revalidates the
  // active feature in the SAME transition). Without this the
  // knife would sit in DrawingCut over an invisible feature. Skipped when the host bound no
  // `resolveLeafShape` (a host without a live domain resolves nothing by design) and while
  // ConflictPaused (the host's conflict flow owns the session until it commits / cancels).
  const dropTarget = knife.dropTarget;
  const knifeFlow = knife.flow;
  const onTargetGone = props.onTargetGone;
  // 素性欄の打ちかけ（年の移動で捨てたものを言うときにも読むので、見張りより前に置く）。
  const propertiesDirtyRef = useRef(false);
  // 道具を降りるコミットでは見ない（読み込みで対象が消えても、手放したとは言わない）。
  const knifeArmedNow = useStore(
    store,
    (s) => s.mode === EDIT_MODE.Edit && s.activeTool === TOOL_ID.EditKnife,
  );
  // --- 教訓 5.2 全経路で破棄 ＋ 設計書 §D.4.1 の 3「確定できる点数まで来ている下書きは
  // 捨てる前に確認」。道具・鍵の出入りは共有の見張り（`shell/useDraftSwitchGuard`）が
  // 1 本で受ける ―― **確定できる分断線（2 点以上）を持っているあいだは、切替先を構えずに
  // 聞く**。旧版はここで無条件に `resetForSwitch()` を呼んでいたので、輪郭・穴あけと同じく
  // **分断線 2 点が確認なしに消えていた**（増分 5 の手直し 2 回目）。
  const cutPoints =
    knife.state.phase === KNIFE_PHASE.DrawingCut ? knife.state.line.points.length : 0;
  const cutClosed =
    knife.state.phase === KNIFE_PHASE.DrawingCut &&
    knife.state.line.kind === KNIFE_LINE_KIND.Closed;
  // 切った後の素性を持っている局面（入れている途中と、その保存が断られた後）。
  const cutHoldsProperties =
    knife.flow === KNIFE_FLOW.EnteringProperties || knife.flow === KNIFE_FLOW.Rejected;
  const releaseTarget = knife.releaseTarget;
  const letTargetGo = useCallback((): void => {
    releaseTarget();
    unpromoteOwnTarget();
  }, [releaseTarget, unpromoteOwnTarget]);
  // ［選択を解除］で分断線を破棄するかの確認を表示している間は true。［破棄する］を選ぶと、対象の選択も解除する。
  // 確認を閉じたら下で元に戻す。
  const releasesOnDiscardRef = useRef(false);
  const knifeGuard: DraftSwitchGuard = useDraftSwitchGuard({
    store,
    toolId: TOOL_ID.EditKnife,
    // 分断線は **2 点で確定できる**（1 本の線分になる）。それ未満は確認せずに破棄する。継承先の
    // 選択中や素性の入力中も、分割した形と入力内容を失うため確認する（B406）。1 点で一周した線も
    // 確定できる。
    asksOnToolSwitch:
      cutPoints >= 2 ||
      cutClosed ||
      knife.flow === KNIFE_FLOW.ChoosingInheritor ||
      cutHoldsProperties,
    drawingIdentity: knife.state.phase === KNIFE_PHASE.DrawingCut ? knife.state.line.points : knife.state,
    heldTargetId: knife.targetId,
    // 年を動かすときも同じ条件で確認する（継承先の選択中や素性の入力中にある分割した形も、入力した
    // 時点の年のもの。見張りの既定がこの条件を使う）。
    vertexCount: cutPoints,
    onArm: () => {
      // 前に使ったときの控えが残っていると、対象を離したときに古い選択へ戻る。
      forgetOwnPromotion();
      knife.start();
      // 選択している末端地物を、そのまま分割の対象にする（B590）。分割できない集約地物や、形の無い地物では、
      // 今までどおり選択してもらう。
      const target = initialTargetOf(store.getState(), resolveFeature);
      if (target === null || target.kind !== FEATURE_KIND.Leaf) return;
      if (resolveLeafShape !== undefined && resolveLeafShape(target.id) === undefined) return;
      knife.selectTarget(target.id);
    },
    onDisarm: knife.resetForSwitch,
    // 利用者自身の Escape で「捨てる」が選ばれたときの **1 段階ぶん**の処理（設計書 §D.4.1 の
    // 表）。点を打っている最中なら点列だけを破棄し、素性を入力している最中なら対象の選択を解除する
    // 段階まで戻す。
    onDiscardPoints: () => {
      if (
        !releasesOnDiscardRef.current &&
        knife.state.phase === KNIFE_PHASE.DrawingCut &&
        knife.state.line.points.length > 0
      ) {
        knife.discardCutLine();
        return;
      }
      letTargetGo();
    },
    // 年の移動の［破棄する］は下書きだけ。対象を掴んだまま（居ない年なら下の見張りが手放す）。
    onDiscardForTimeMove: knife.discardForTimeMove,
    describeDraft: () => {
      if (cutHoldsProperties) {
        return propertiesDirtyRef.current
          ? DRAFT_DISCARD_STRINGS.discardedCutAndTyped
          : DRAFT_DISCARD_STRINGS.discardedCut;
      }
      if (knife.flow === KNIFE_FLOW.ChoosingInheritor) return DRAFT_DISCARD_STRINGS.discardedCut;
      return cutPoints > 0 ? DRAFT_DISCARD_STRINGS.discarded(cutPoints) : '';
    },
    onDraftDiscarded: props.onDraftDiscarded,
    onDraftLost: props.onDraftLost,
    onFocusSelection: props.onFocusSelection,
    onDraftHeldChange: props.onDraftHeldChange,
  });

  const askBeforeRelease = cutPoints >= 2 || cutClosed;
  const askOnEscape = knifeGuard.askOnEscape;
  /** ［選択を解除］。確定できる分断線があるときは、Esc と同じく捨てる前に聞く。 */
  const onClearTarget = useCallback((): void => {
    if (askBeforeRelease) {
      releasesOnDiscardRef.current = true;
      askOnEscape();
      return;
    }
    letTargetGo();
  }, [askBeforeRelease, askOnEscape, letTargetGo]);

  // 板のあいだは待つ（［続ける］で選択が戻り、また描かれる）。見張りの後ろに置くので、捨てた知らせが先に出る。
  const knifeIsBoardOpen = knifeGuard.isBoardOpen;
  const knifeBoard = knifeGuard.pending;
  useEffect(() => {
    if (knifeBoard === null) releasesOnDiscardRef.current = false;
  }, [knifeBoard]);
  useEffect(() => {
    if (resolveLeafShape === undefined) return;
    if (!knifeArmedNow) return;
    if (knifeFlow === KNIFE_FLOW.Idle || knifeFlow === KNIFE_FLOW.ConflictPaused) return;
    if (
      knifeState.phase === KNIFE_PHASE.Inactive ||
      knifeState.phase === KNIFE_PHASE.SelectingTarget
    ) {
      return;
    }
    if (targetShape !== undefined) return;
    if (knifeIsBoardOpen()) return;
    dropTarget();
    // 手放した理由を言う（B112・B134）。居ないのか隠れたのかは宿主が見分ける。
    if (resolveFeature(knifeState.targetId) === undefined) onTargetGone?.(knifeState.targetId);
  }, [
    knifeArmedNow,
    knifeState,
    knifeFlow,
    targetShape,
    resolveLeafShape,
    dropTarget,
    resolveFeature,
    onTargetGone,
    knifeIsBoardOpen,
    knifeBoard,
  ]);

  // 切った後に記録が変わったら（編集メニューの取り消し・時間軸の右クリックなど）、切った形が今の面のものかを見直す。
  const recheckCut = knife.recheckCut;
  const knifePaused = knifeFlow === KNIFE_FLOW.ConflictPaused;
  useEffect(() => {
    if (!knifePaused) recheckCut();
  }, [liveDomain, knifePaused, recheckCut]);

  // --- Feed the provisional knife primitives to the render sink on every state
  // change (FR-90 / FR-92). An idle state yields [] so the overlay / circle vanish
  // on reset (教訓 5.2) with no clearing code.
  useEffect(() => {
    drawSink.drawKnife(
      buildKnifePrimitives({ state: knife.state, targetShape, zoom }, style),
    );
  }, [knife.state, targetShape, zoom, drawSink, style]);

  // --- 分断線の確定。確定欄のボタンと Enter キーが、同じ条件と同じ処理を使う -------------
  const drawingCut = knife.state.phase === KNIFE_PHASE.DrawingCut;
  /**
   * **分割の確定にも進行表示と二重クリックの関門を掛ける**（増分 7 の中身 9 の
   * 未結線の解消）。分割の確定は実データで 2.5〜3.1 秒かかるのに、押しても画面が
   * 動かないので「効かなかった」と読まれてもう 1 度押される。所属変更・まとめて種別と
   * **同じ器**（`useDeferredCommit`）を通す ―― 押している間だけ確定ボタンの文言が
   * 「分割しています…」に変わり、2 回目は走らない。
   */
  const knifeDeferred = useDeferredCommit(
    props.commitScheduler === undefined ? undefined : { schedule: props.commitScheduler },
  );
  const confirmCut = knife.confirmCut;
  const runConfirmCut = useCallback(() => {
    knifeDeferred.run(() => confirmCut());
  }, [knifeDeferred, confirmCut]);
  // **分断線の点が足りないあいだは確定を押させない**（N-10「0 点でも押せる」）。開いた線は
  // 2 点から。閉じた線は、閉じられた時点で常に足りている。
  // 理由は「次の一手」に出す（確定欄のすぐ左＝ボタンの脇）。
  const cutTooShort = drawingCut && !cutClosed && cutPoints < MIN_POINTS_TO_CUT;
  const canConfirmCut = drawingCut && !cutTooShort && !knifeDeferred.busy;

  // --- Keyboard: Escape→cancel, Ctrl+Z→undo (FR-78). Active while a session runs, EXCEPT
  // while the U35 conflict modal owns the screen (ConflictPaused): there the MODAL owns Esc
  // (its own `useModalKeydown` → onConflictCancel → the tool steps back to the cut line, B491).
  // Leaving this listener live let an Escape that missed the dialog's React handler run
  // `knife.cancel()` → `setActiveTool(null)` while the modal stayed open, so the tool did NOT
  // come back after the conflict was resolved (W3-AB レビュー LOW). Same規約 as merge.
  useToolKeydown({
    active: knife.flow !== KNIFE_FLOW.Idle && knife.flow !== KNIFE_FLOW.ConflictPaused,
    confirmOpen: () => knifeGuard.pending !== null,
    escapeInEditable: true,
    onEscape: (e, { inEditable, target }) => {
      // --- Esc の階段（設計書 §D.4 / 増分 5 の手直し B1）--------------------
      //
      // **1 回の Escape で 1 段だけ**戻る。旧版は 1 回で「手順の対象」「元からの選択」
      // 「道具」の三段をまとめて捨てていた（GPT #8）。
      //
      //   0. 「捨てますか」の板が出ている → まずそれに答える（下の注記）
      //   1. 継承先を選ぶ板が出ている → 板だけを閉じて分断線へ戻る（点も対象も道具も保つ）。
      //      板が開いている間の打鍵はここへ来ない（`toolKeyIgnored`）ので、板の側が
      //      `knife.backToCut` を呼ぶ
      //   2. 素性を入力している → **対象を離す**段まで戻す（道具は持ったまま。
      //      欄に打ちかけがあれば 1 度聞く＝増分 5 の手直し 2 回目）
      //   3. 分断線の点列がある → **点列だけをまとめて捨てる**（対象も道具も保つ。
      //      確定できる点数なら 1 度聞く）
      //   4. 対象を掴んでいる   → 対象だけ離す（道具は持ったまま。**元からの選択は保つ**）
      //   5. どれも無い         → **何もせず大域の階段へ譲る**
      //
      // 5 で `preventDefault` も `stopPropagation` もしないのが肝である ―― 大域の
      // `shell/escape-ladder.ts` が「頂点を外す → 地物の選択を外す → 道具を『選ぶ』へ
      // 戻す」を順にやる。ここで止めると、道具を構えているあいだ **素の状態へ戻る道が
      // 無くなる**（§D.4 の「連打すれば必ず戻る」が破れる）。
      //
      // 5 の局面では `onDrawingChange` も false を報せている（対象が null なら名乗らない）
      // ので、大域の割り振りは生きている ―― 名乗りと階段の段が食い違わない。
      //
      // **0 は増分 5 の手直し 2 回目で足した段である。** 答え方は **なぜ聞いているか**で変わる
      // （設計書 §D.4.1 の 4）―― 道具・鍵で出ている板は「続ける」、利用者自身の
      // Escape で出ている板は「捨てる」。後者を「続ける」にすると、押すたびに板が
      // 開いては閉じるだけで素の状態へ戻れない（教訓 5.70）。
      if (knifeGuard.pending !== null) {
        e.preventDefault();
        if (knifeGuard.pending === DISCARD_REASON.Escape) knifeGuard.discard();
        else knifeGuard.keep();
        return;
      }
      // **素性を入力している局面**（決定 (5) で右パネルへ移った）。追加の道具と同じ
      // 規則にする ―― 欄が「打ちかけ無し」を名乗っていれば 1 回でやめ、打ちかけが
      // あれば 1 度聞く。**やめた先は「対象を離す」段**（§D.4.1 の階段）で、道具は
      // 持ったままである（旧版の `knife.cancel()` は道具ごと降りていた）。
      //
      // **打ちかけは中身で見る**（増分 8B の手直し / 反証 2-2）。旧版は焦点のある欄の
      // `pristine` だけを見ていたので、名前を打ってから地図（幕）を押して焦点が欄から外れると、
      // 次の Escape で **打ちかけの名前・引いた分断線・選んだ継承先が確認なしに** まとめて
      // 消えた。幕は「右のパネルで…」と案内する作りなので、案内を消すつもりで Escape を押す
      // のは自然である。いまは「名前か種別に何か打った」「継承先か飛び地の行き先を既定から変えた」の
      // どちらかがあれば、焦点がどこにあっても 1 度聞く。
      if (knife.flow === KNIFE_FLOW.EnteringProperties) {
        e.preventDefault();
        // 今の設定の大小と比べ直さない（B330）―― 素性入力の間に扁平率を変えただけで「選び直した」
        // 扱いになったり、選び直した履歴が消えたりしないよう、選択時点のフラグを参照する。
        const inheritChosen = knife.inheritChosenByUser;
        if (escapeAsksBeforeDiscard(
          propertiesDirtyRef.current || inheritChosen,
          inEditable,
          target?.pristine === true,
        )) {
          knifeGuard.askOnEscape();
          return;
        }
        letTargetGo();
        return;
      }
      if (inEditable) return; // ここから下は文字の欄の中では動かさない。
      // 断られた後の Escape は、重なりの解決をやめたときと同じく分断線の引き直しへ戻る（B491）。
      if (knife.flow === KNIFE_FLOW.Rejected) {
        e.preventDefault();
        knife.resumeFromRejected();
        return;
      }
      if (
        knife.state.phase === KNIFE_PHASE.DrawingCut &&
        knife.state.line.points.length > 0
      ) {
        e.preventDefault();
        // **確定できる点数（2 点以上）まで来ていたら 1 度聞く**（§D.4.1 の 3）。
        if (askBeforeRelease) {
          knifeGuard.askOnEscape();
          return;
        }
        knife.discardCutLine();
        return;
      }
      if (knife.targetId !== null) {
        e.preventDefault();
        letTargetGo();
        return;
      }
      return;
    },
    onOtherKey: (e) => {
      // ここから下は作図中の打鍵だけ。文字の欄の中は上の関門で既に降りている。
      if (!drawingCut) return;
      // Enter は面・線の追加と同じく、作図中は常に無効にする（点が足りない間に、フォーカスが残った
      // ツールのボタンが押されて分断線が消えないように）。
      if (e.key === 'Enter') {
        e.preventDefault();
        if (canConfirmCut) runConfirmCut();
        return;
      }
      if (undoesToolPoint(DRAFTING_TOOL.Knife, e)) {
        e.preventDefault();
        knife.undoCutPoint();
      }
    },
    // `knife.state` を丸ごと依存に入れる（旧版は `state.phase` だけ）―― 階段の 1 段目は
    // **点列が何点あるか**を見るので、点を打つたびに閉包を張り替えないと「1 点打ったのに
    // まだ 0 点だと思っているリスナー」が残る。
    deps: [
      knife.flow,
      knife.state,
      knife.targetId,
      knife.discardCutLine,
      letTargetGo,
      askBeforeRelease,
      knife.resumeFromRejected,
      knife.undoCutPoint,
      knifeGuard,
      knife.inheritChosenByUser,
      canConfirmCut,
      runConfirmCut,
    ],
  });

  // --- bughunt3 (H2 / H1): report the in-progress knife to the host so it suspends
  // the GLOBAL shortcut dispatcher. The global useShortcuts listener registers BEFORE
  // this controller's (mount vs. flow-change), so it would fire EditUndo FIRST on
  // Ctrl+Z during DrawingCut and a tool-side stopImmediatePropagation could not unwind
  // it — suspending the global path entirely is the robust fix (host derives
  // shortcutsSuspended = modalOpen || toolDrawing, 単一真実源 教訓 5.29). The knife flow
  // is that single truth; we only mirror it up. Suspending across the WHOLE non-Idle
  // flow also covers the InheritorModal / 非継承側 property form (H1).
  // 捨てて道具を離れた直後は、地図が取り消しを受ける（B394）。
  useReportDrawing(
    props.onDrawingChange,
    knife.flow !== KNIFE_FLOW.Idle && knife.targetId !== null,
    knife.targetId,
  );

  // B64: 分断線に点が無いあいだだけ、取り消す対象が無い。素性の入力や継承先の選択へ進んだあとは、
  // 引いた分断線が下書きとして残っているため対象ありとみなす（大域へ通すと分割結果と履歴が食い
  // 違う）。
  const onUndoPointChange = props.onUndoPointChange;
  const knifeHasUndoPoint = !(
    knife.state.phase === KNIFE_PHASE.DrawingCut && knife.state.line.points.length === 0
  );
  // 点を描いた直後の Ctrl+Z が、大域にも届く前に持ち主を確定する。
  useReportUndoPoint(onUndoPointChange, knifeHasUndoPoint);

  // B405: 編集メニューの「元に戻す」の行き先。分断線の点を打っている最中で
  // 確認板が出ていない間だけ、Ctrl+Z と同じ点戻しを登録する。
  const onToolPointUndoChange = props.onToolPointUndoChange;
  const knifePointUndo =
    cutPoints > 0 &&
    knife.flow !== KNIFE_FLOW.ConflictPaused &&
    knifeGuard.pending === null
      ? knife.undoCutPoint
      : null;
  useReportToolPointUndo(onToolPointUndoChange, DRAFTING_TOOL.Knife, knifePointUndo);

  // --- 非継承側の素性入力は **右パネルの「新規の姿」**で受ける（司令塔の決定 (5) /
  // 設計書 §B.5 の台帳 #9 / §C.2 の 27）------------------------------------------------
  //
  // **なぜ移すのか**: 同じ「新しい地物の素性を入れる」作業なのに置き場が 2 通りあると、
  // 名前欄の焦点も保存ボタンの名前も 2 通りになる。加えて地図の中央の板は **いま切った
  // 形の真上に出る**ので、切り口を見ながら名前を入れられなかった（追加の道具が N-15 で
  // 直したのと同じ害）。右パネルなら覆わない。
  //
  // **上位領域は聞かない**（`showParent: false`）。非継承側の上位領域は
  // `assembleSplitProposal` が元の面から引き継ぐ（FR-44）ので、ここで選ばせると
  // 「選んだのに反映されない欄」になる。
  //
  // **自分の局面でないときは何もしない**（`!enteringProperties` で早々に抜ける）。
  // 追加・分ける・穴あけの 3 つが同じ 1 本の口を共有していて、3 つとも同時にマウント
  // されている ―― 「自分の番でなければ `null` を押し込む」と書くと、**別の道具が開いて
  // いる入力待ちを踏み消す**（教訓 5.68 と同じ形の事故）。後片付けも「自分が押し込んだ
  // ものがまだ載っているときだけ」戻す。
  const addDraft = props.addDraft;
  // **素性入力の局面**（＝非継承側の素性を右パネルで受けている最中）。下の帯の押し込みも
  // 同じ 1 本を見る（同じ判定を 2 か所に書かない＝教訓 5.29）。
  const enteringProperties = knife.flow === KNIFE_FLOW.EnteringProperties;
  // N-13: 属性を入力している間に地図が押されたか（押されたら「次の一手」で理由を表示する）。この
  // 局面を離れたらリセットする（次の分割へ持ち越さない）。
  const [mapLockedHint, setMapLockedHint] = useState(false);
  useEffect(() => {
    if (!enteringProperties) setMapLockedHint(false);
  }, [enteringProperties]);
  const enteringTime = anchorTime();
  // effect の依存は値で比べる（同じ時点を別のオブジェクトで受けても、入力待ち状態を設定し
  // 直さない）。
  const enteringTimeKey = timePointKey(enteringTime);
  const knifeSave = knife.save;
  const knifeCancel = knife.cancel;
  const knifeCarriedFields = knife.carriedFields;
  /**
   * **分割の本当の確定（＝右パネルの［保存］）に進行表示を掛ける**（実装計画 8B の中身 3 /
   * 増分 7 の §3 の 1 の宿題）。分割は 4 段の手順で、時間がかかるのは最後の［保存］
   * ―― 編集案を組み立てて整合の検査を通す段である（増分 8B の実測は進捗に書いた）。
   * 所属変更と同じ器（`useDeferredCommit`）を通すので、押した直後に 1 コマ描かれて
   * ［保存］が「分割しています…」になり、2 回目は走らない。
   */
  const knifeSaveDeferred = useDeferredCommit(
    props.commitScheduler === undefined
      ? undefined
      : { schedule: props.commitScheduler },
  );
  const runKnifeSave = useCallback(
    (properties: Parameters<typeof knifeSave>[0]) => {
      // 読み込み中は素性の欄に留まる（確定処理で拒否すると、中止するしかないエラー画面へ移り、分断線と
      // 名前を失うことになる。追加ツールの `runSave` と同じ）。
      if (store.getState().refuseEditDuringLoad()) return;
      knifeSaveDeferred.run(() => knifeSave(properties));
    },
    [knifeSaveDeferred, knifeSave, store],
  );
  const saveBusy = knifeSaveDeferred.busy;
  // **素性欄の打ちかけ**（増分 8B の手直し / 反証 2-2）。欄が変わったときだけ知らせて
  // もらい、Escape で「聞かずにやめてよいか」を焦点ではなく中身で決める。局面を離れたら
  // 忘れる（次の分割へ持ち越さない）。
  const onPropertiesDirtyChange = useCallback((dirty: boolean) => {
    propertiesDirtyRef.current = dirty;
  }, []);
  useEffect(() => {
    if (!cutHoldsProperties) propertiesDirtyRef.current = false;
  }, [cutHoldsProperties]);
  // **名前を入れる段の前置き**（増分 8B の手直し）: 延ばした先でも切れていればそのこと
  // （B69 の残り）、新しい片が 2 つ以上なら「この名前と種別は n 片すべてに付きます」
  // （設計適合 2-1）。**次の一手の先頭**に置く ―― 素性欄に段を足すと、窓が低いとき
  // ［保存］が時刻レールの下へ押し出されて押せなくなった（E2E の knife-nway で実測）。
  // 帯は 1 行で末尾が切れるので、大事な順に前から並べる（行き先の案内は最後）。
  const enteringResult =
    knife.state.phase === KNIFE_PHASE.EnteringProperties ? knife.state.result : undefined;
  const enteringPrefix = useMemo((): string => {
    if (enteringResult === undefined) return '';
    const newPieces =
      enteringResult.pieces.length - 1;
    const beyond =
      enteringResult.cutsBeyondLine === true ? KNIFE_STRINGS.beyondLineShort : '';
    const shared = newPieces >= 2 ? KNIFE_STRINGS.sharedNameNote(newPieces) : '';
    return `${beyond}${shared}`;
  }, [enteringResult]);
  // 名前を入れる欄にも、どの面に付ける名前かを地図の札と同じ番号で出す（B593）。
  const inheritIndex =
    knife.state.phase === KNIFE_PHASE.EnteringProperties ? knife.state.inheritIndex : undefined;
  const namedPiecesNote = useMemo((): string | null => {
    if (enteringResult === undefined) return null;
    const pieces = enteringResult.pieces;
    const named = summarizePieces(pieces.map(confirmedArea)).filter((_, i) => i !== inheritIndex);
    const only = named.length === 1 ? named[0] : undefined;
    return KNIFE_STRINGS.namedPiecesNote(
      only === undefined
        ? named.map((s) => String(s.number))
        : [KNIFE_STRINGS.pieceLabel(only.number, KNIFE_DIRECTION_LABEL[only.direction], null)],
    );
  }, [enteringResult, inheritIndex]);
  const liveRevision = useLiveRevision(store);
  const endNotice = useMemo(
    () => enteringProperties && knife.targetId !== null ? props.carveEndNotice?.(knife.targetId) ?? null : null,
    [enteringProperties, knife.targetId, props.carveEndNotice, liveRevision],
  );
  useEffect(() => {
    if (addDraft === undefined || !enteringProperties) return;
    const mine: AddDraftPrompt = {
      // 切り分けた非継承側は面である（`showParent` を明示しているので、この値から
      // 上位領域の欄の有無は決まらない）。
      tool: ADD_TOOL_KIND.Face,
      parentCandidates: NO_PARENT_CANDIDATES,
      defaultParentId: null,
      currentTime: enteringTime,
      showParent: false,
      ...initialFieldsOf(knifeCarriedFields),
      onChooseParent: NOOP_CHOOSE_PARENT,
      // **戻り値は丸ごと渡す**（種別ラベルを黙って落とさない ―― 過去に同じ取りこぼしが
      // あった）。`NewFeatureProperties` は `knife.save` が受ける形と同じ 3 つ組である。
      onSave: runKnifeSave,
      onCancel: knifeCancel,
      busyLabel: saveBusy ? KNIFE_STRINGS.committing : null,
      note: endNotice === null ? namedPiecesNote : `${namedPiecesNote ?? ''}${endNotice}`,
      onDirtyChange: onPropertiesDirtyChange,
    };
    addDraft.set(mine);
    // 局面を離れる・道具を降りる・アンマウントの全経路で必ず閉じる（教訓 5.2）。
    return () => {
      if (addDraft.get() === mine) addDraft.set(null);
    };
  }, [
    addDraft,
    enteringProperties,
    enteringTimeKey,
    endNotice,
    knifeCarriedFields,
    runKnifeSave,
    knifeCancel,
    saveBusy,
    namedPiecesNote,
    onPropertiesDirtyChange,
  ]);

  // **モーダルは別に報せる**（増分 5 の手直し A4）。継承先の選択板（`InheritorModal`）と
  // 非継承側の素性入力は、Escape / Tab しか自分では受けない本物のモーダルである。
  // 板が閉じた直後の打鍵を、閉じる前の持ち主で処理しない（B394）。
  // **素性入力はもうモーダルではない**（決定 (5)）。右パネルの「新規の姿」で受けるので、
  // 鍵盤の持ち主は入力欄（`text`）である ―― ここで `modal` と名乗ると、名前を打って
  // いる最中に Ctrl+S が止まる（追加の道具では止まらないのに、分けるでだけ止まる）。
  // 残るモーダルは **継承先を選ぶ板**（画面全体に重なる作業ダイアログ）だけ。
  // **「捨てますか」の板もモーダルである**（増分 5 の手直し 2 回目）。背面を覆う板を
  // 置いた本物のモーダルなので、答えるまで背後で Ctrl+S などが走ってはいけない。
  useReportModal(
    props.onModalChange,
    knife.flow === KNIFE_FLOW.ChoosingInheritor || knifeGuard.pending !== null,
  );

  // --- Map-input handler with the固定円ヒット優先 (教訓 5.14). A click while:
  //   - SelectingTarget → resolve the feature under it and select (LEAF gate in hook);
  //   - DrawingCut → if ≥1 point placed AND the click is INSIDE the固定円 (within the
  //     screen-fixed radius of the FIRST point) route to clickInsideCircle (閉線確定 at
  //     ≥3 pts), else add a vertex. The overlay never steals this — the input layer
  //     sits above the map and forwards here while a knife session runs.
  // 一周する分断線で分けられるのは、世界を一周する輪郭を持つ面である。
  const targetCirclesWorld = targetShape !== undefined && 'world' in targetShape;
  const circleWorldRadius = useMemo(
    () => (zoom > 0 ? DEFAULT_KNIFE_STYLE.circleRadiusPx / zoom : Infinity),
    [zoom],
  );

  const onMapPointerDown = useCallback(
    (e: { clientX: number; clientY: number; button?: number; ctrlKey?: boolean }) => {
      if (e.button !== undefined && e.button !== 0) return;
      const s = knife.state;
      // N-13: 素性を入力している最終段階では、幕（入力の橋）が地図のクリックを受け止めるだけで
      // 何もしない。背後の地物を選択したり移動させたりしない。黙って無視すると「効かない」と
      // 誤解されるため、理由を次の一手に表示する。
      if (s.phase === KNIFE_PHASE.EnteringProperties) {
        setMapLockedHint(true);
        return;
      }
      const world = screenToWorld(e.clientX, e.clientY);
      if (s.phase === KNIFE_PHASE.SelectingTarget) {
        const fid = featureAtPoint(world);
        if (fid !== null) knife.selectTarget(fid);
        return;
      }
      if (s.phase === KNIFE_PHASE.DrawingCut) {
        const first = s.line.points[0];
        // Euclidean degree distance: the固定円 is a screen-space radius mapped to
        // world degrees via the equirectangular transform (same zoom for lon/lat).
        // 円は周ごとの写しにも描かれるので、押した所と、点を置く所（直前の点から短いほう）の両方で測る。
        const placed = placedShortWay(s.line.points.at(-1), world);
        // 一周する線で分けられる面では、世界を回って戻った、最初の点の 1 周先でも閉じる。
        const around = targetCirclesWorld ? [placedShortWay(first, world)] : [];
        const within =
          first !== undefined &&
          [world, placed, ...around].some((p) => Math.hypot(first.lon - p.lon, first.lat - p.lat) <= circleWorldRadius);
        const insideCircle =
          within && shouldCloseOnCircleClick(s.line.points.length, true);
        if (first !== undefined && insideCircle) {
          knife.clickInsideCircle(world, true);
        } else {
          // 地図の端と外は極の点になる（面の輪郭と同じ）。
          knife.placeCutPoint(pressedPole(world, poleReachDeg(screenToWorld, snapSettings, e)) ?? world);
        }
      }
    },
    [knife, screenToWorld, featureAtPoint, circleWorldRadius, targetCirclesWorld, snapSettings],
  );

  // カメラの素通し（車輪と左以外のポインタ。左ボタンは道具の入力）。
  const {
    onMapWheel,
    onMapCameraPointerDown,
    onMapCameraPointerMove,
    onMapCameraPointerUp,
    onMapCameraPointerCancel,
  } = useToolCameraPassthrough(mapCameraInput);

  // --- 案内・断り・確定の列をオプションバーへ（増分 5d / 設計書 §C.4）------------
  //
  // **確定欄は 2 つで満杯**（176px ÷ U-8 の下限 60px）なので、［1 つ戻す］は設定欄へ
  // 差し込む（増分 3 の `add-undo` と同じ形）。testid は 1 つも変えていない（T-1）――
  // 役割は「分断線を確定する」「1 点戻す」「やめる」のままで、置き場だけが移った。
  // **断られた局面でも［キャンセル］を確定欄に出す**（増分 5 の手直し B3 / GPT #11）。
  // 旧版は断り文と［キャンセル］を **地図の中央の板**に出していて、その板が
  // `pointer-events: auto` で地図のクリックを奪っていた（K-2 の当事者）。板は消し、
  // 断り文は「次の一手」へ、［キャンセル］はここへ移す。
  const rejected = knife.flow === KNIFE_FLOW.Rejected;
  const knifeCommit = useMemo(
    () =>
      drawingCut
        ? [
            {
              id: 'confirm',
              testId: 'knife-confirm-cut',
              label: knifeDeferred.busy ? KNIFE_STRINGS.committing : KNIFE_STRINGS.confirmCut,
              disabled: !canConfirmCut,
              busy: knifeDeferred.busy,
              onClick: runConfirmCut,
            },
            {
              id: 'cancel',
              testId: 'knife-cancel',
              label: KNIFE_STRINGS.cancel,
              onClick: () => knife.cancel(),
            },
          ]
        : // **素性入力中も確定欄を空にしない**（追加の道具と同じ形＝`ADD_STRINGS` の側の
          // 注記）。空にすると「やめる」経路が画面から消え、名前を打っている途中で
          // 取りやめる手が Escape だけになる ―― その Escape も右パネルの名前欄に焦点が
          // あるあいだは焦点の守り（`isEditableTarget`）に阻まれて道具へ届かない。
          // **保存は右パネルの［保存］が持つ**ので、帯には［キャンセル］だけを出す。
          // 断られた局面では、その左に［戻って編集］を出す。押すと Esc と同じく、点と名前を残して引き直しへ戻る。
          rejected || enteringProperties
          ? [
              ...(rejected
                ? [
                    {
                      id: 'back',
                      testId: 'knife-rejected-back',
                      label: ADD_STRINGS.backToDrawing,
                      onClick: () => knife.resumeFromRejected(),
                    },
                  ]
                : []),
              {
                id: 'cancel',
                testId: 'knife-cancel',
                label: KNIFE_STRINGS.cancel,
                onClick: () => knife.cancel(),
                // 保存（＝分割の確定）が実行されている間は中止させない（完了するとツールが次の
                // 対象待ちへ戻るため、操作対象が無くなる）。
                disabled: saveBusy,
              },
            ]
          : [],
    // **同一性を安定させる**（増分 5 の手直し B3 の注記 7）。依存に道具の戻り値を
    // 丸ごと入れると **毎レンダー新しい配列と新しい関数**になり、帯への押し込みが
    // 毎回走る（`setCommit` は `onClick` を同一性で見るので常に「違う」になる）。
    [
      drawingCut,
      rejected,
      enteringProperties,
      runConfirmCut,
      knifeDeferred.busy,
      canConfirmCut,
      saveBusy,
      knife.cancel,
      knife.resumeFromRejected,
    ],
  );
  const cutLine = knife.state.phase === KNIFE_PHASE.DrawingCut ? knife.state.line : null;
  const cutCirclesWorld = useMemo(
    () => targetCirclesWorld && cutLine !== null && circlingCut(cutLine) !== null,
    [targetCirclesWorld, cutLine],
  );
  const offersCircling = targetCirclesWorld && cutLine !== null && canCircleCut(cutLine);
  const knifeUndoButton = useMemo(
    () =>
      drawingCut ? (
        <button
          type="button"
          data-testid="knife-undo"
          disabled={
            knife.state.phase !== KNIFE_PHASE.DrawingCut ||
            knife.state.line.points.length === 0
          }
          onClick={() => knife.undoCutPoint()}
        >
          {KNIFE_STRINGS.undoVertex}
        </button>
      ) : null,
    [drawingCut, knife.state, knife.undoCutPoint],
  );
  const knifeExtras = useMemo(
    () => (
      <>
        {knifeUndoButton}
        {offersCircling && <CirclingButton circling={false} idPrefix="knife" onCircle={knife.circleCutLine} />}
        {/* 対象を選ぶ段階では外す対象が無いので押せない。消さずに出すのは、対象を選んだときにボタンの並びを動かさないため。 */}
        {(drawingCut || knife.flow === KNIFE_FLOW.SelectingTarget) && (
          <button type="button" data-testid="knife-clear" disabled={!drawingCut} onClick={onClearTarget}>
            {KNIFE_STRINGS.clear}
          </button>
        )}
      </>
    ),
    [knifeUndoButton, offersCircling, knife.circleCutLine, drawingCut, knife.flow, onClearTarget],
  );
  // **帯へ押し込む条件は「店の真実（いま構えている道具）」と AND する**（手直し 3 回目）。
  // 道具の `flow` は自分の state なので、`activeTool` が外れてから畳まれるまで **1 コミット
  // 遅れる**。その 1 コミットのあいだに押し直すと、**降りたばかりの道具が次の持ち主の
  // 中身を自分のもので上書きする**（実測: 分ける → 選ぶ で対象欄が「手順 1/4（選んで
  // いません）」になり、そのあと空で固まった）。押し込みは店が「いまこの道具」と
  // 言っているあいだだけにする。
  const knifeArmedHoldsBar = (knife.flow !== KNIFE_FLOW.Idle) && knifeGuard.armed;
  // **次の一手**（設計書 §C.4）。断り（`message`）があればそれが最優先なのは今までどおり。
  //   - 確定が走っている間 → 「分割しています…」（中身 3 の進行表示。帯にも出す）
  //   - 素性入力 → 行き先（右のパネル）。地図を押されたら「触れません」と言う（N-13）
  //   - 分断線を閉じた → 閉じたこと（N-10「閉じても何も変わらない」）
  //   - 点が足りない → 確定を押せない理由（N-10「0 点でも押せる」）
  //   - 穴・飛び地のある面 → 2 つにまとまること（V10 ③④。開いた線のときだけ ――
  //     閉じた線はどの面でも「囲みの内と外」の 2 つなので言う必要が無い）
  const knifeNextStep = useMemo((): string => {
    if (knife.message !== null) return knife.message;
    if (saveBusy || knifeDeferred.busy) return KNIFE_STRINGS.committing;
    if (enteringProperties) {
      return `${enteringPrefix}${
        mapLockedHint
          ? KNIFE_STRINGS.mapLockedWhileNaming
          : KNIFE_STRINGS.nextStepEnterProperties
      }`;
    }
    if (drawingCut) {
      if (cutClosed) return cutCirclesWorld ? KNIFE_STRINGS.nextStepCircled : KNIFE_STRINGS.nextStepClosed;
      // 帯の欄は 1 行で末尾が切れるため、**重要な順**に前から並べる: 押せない理由 → 2 つにしか
      // 分かれないこと → 通常の案内。
      const reason = cutTooShort
        ? KNIFE_STRINGS.cutNeedsPoints(cutPoints)
        : '';
      const note =
        twoPiecesReason === null
          ? ''
          : KNIFE_STRINGS.twoPiecesShort(twoPiecesReason);
      // 1 点目の後は、理由だけで次にすることが分かる。描き方の案内を足すと、1280px の窓で切れる。
      return `${reason}${note}${cutPoints === 1 ? '' : knife.guide}`;
    }
    return knife.guide;
  }, [
    knife.message,
    knife.guide,
    saveBusy,
    knifeDeferred.busy,
    enteringProperties,
    enteringPrefix,
    mapLockedHint,
    drawingCut,
    cutClosed,
    cutCirclesWorld,
    cutTooShort,
    cutPoints,
    twoPiecesReason,
  ]);
  useToolBarChrome({
    optionBar,
    active: knifeArmedHoldsBar,
    slotId: 'knife',
    // **素性入力の局面では行き先まで言う**（司令塔の決定 (5)）。ドメインの案内文は
    // 「新規地物のプロパティを入力してください。」までしか言わない ―― 板が目の前に
    // 出ていたころはそれで足りたが、いま欄は右パネルにある。断り（`message`）が
    // 出ているときは今までどおりそちらが最優先である。
    nextStep: knifeNextStep,
    nextStepIsRefusal:
      knife.message !== null || (mapLockedHint && enteringProperties && !saveBusy && !knifeDeferred.busy),
    commit: knifeCommit,
    extras: knifeExtras,
  });

  // --- 対象欄（240px）は **この道具が自分で押し込む**（増分 5 の手直し B3 / バグ狩り #6）--
  //
  // `shell/ToolOptionBar` の `TOOLS_WITH_OWN_TARGET` にナイフが入ったので、あちらは
  // `activeFeature` から対象欄を作らない。それまでは **1 度も対象を押していないのに
  // 一覧で選んだ地物の名前が出て**、次の一手の「切る面を押してください」と矛盾していた。
  //
  // 名前の作り方は `describeOptionBarTarget` をそのまま使う（写像表を増やさない＝教訓 5.29）。
  // 掴んでいなければ null を押し込む ―― 器が「（未選択）」を出す。
  //
  // 段階表示は「手順 n/4」（設計書 §C.4 / バグ狩り #9）。「4 件中 2 件」と誤読されないよう
  // 「手順」の 2 文字を含む形は `KNIFE_STRINGS.stage` が持つ。
  const knifeStage = useMemo(() => {
    switch (knife.state.phase) {
      case KNIFE_PHASE.Inactive:
        return null;
      case KNIFE_PHASE.SelectingTarget:
        return KNIFE_STRINGS.stage(1);
      case KNIFE_PHASE.DrawingCut:
        return KNIFE_STRINGS.stage(2);
      case KNIFE_PHASE.ChoosingInheritor:
        return KNIFE_STRINGS.stage(3);
      case KNIFE_PHASE.EnteringProperties:
        return KNIFE_STRINGS.stage(4);
    }
  }, [knife.state.phase]);
  // 掴んだ対象が引けない・掴んでいなくて選んだ地物がその年に存在しないときは、上の帯と同じく
  // 「（この年には存在しません）」と言う（B158）。
  const knifeAbsentText = useAbsentTargetText(store, props.describeAbsent, knife.targetId);
  const knifeTargetName = useMemo(() => {
    if (knife.targetId === null) return knifeAbsentText;
    const feature = resolveFeature(knife.targetId);
    return feature === undefined ? knifeAbsentText : describeOptionBarTarget(feature);
  }, [knife.targetId, resolveFeature, knifeAbsentText, liveRevision]);
  // 継承先の板の「○○として残る」の名前（種別を添えない素の表示名）。
  const knifeTargetDisplayName = useMemo(() => {
    if (knife.targetId === null) return undefined;
    const feature = resolveFeature(knife.targetId);
    return feature === undefined ? undefined : featureDisplayName(feature);
  }, [knife.targetId, resolveFeature, liveRevision]);
  useToolBarTarget({
    optionBar,
    active: knifeArmedHoldsBar,
    stage: knifeStage,
    targetName: knifeTargetName,
  });

  // 線を確定した後（引き継ぐ面を選ぶ段から）に捨てると失うもの（破棄の確認の本文。B774）。
  const held =
    knife.state.phase === KNIFE_PHASE.ChoosingInheritor || knife.state.phase === KNIFE_PHASE.EnteringProperties
      ? DRAFT_DISCARD_STRINGS.held(
          DRAFT_DISCARD_STRINGS.heldCut(knife.state.line.points.length),
          propertiesDirtyRef.current,
          addDraft?.typedName() ?? '',
        )
      : undefined;

  return (
    <KnifeToolChrome
      knife={knife}
      guard={knifeGuard}
      held={held}
      pieceAreas={pieceAreas}
      smallestIndex={smallestIndex}
      islands={islands}
      targetName={knifeTargetDisplayName}
      twoPiecesNote={twoPiecesNote}
      onMapPointerDown={onMapPointerDown}
      onMapWheel={onMapWheel}
      onMapCameraPointerDown={onMapCameraPointerDown}
      onMapCameraPointerMove={onMapCameraPointerMove}
      onMapCameraPointerUp={onMapCameraPointerUp}
      onMapCameraPointerCancel={onMapCameraPointerCancel}
    />
  );
}

// --- The provisional-knife chrome (guide + triggers + modal + property form) --

interface KnifeToolChromeProps<S> {
  readonly knife: ReturnType<typeof useKnifeTool<S>>;
  /** 「捨てますか」の板（`shell/useDraftSwitchGuard`）。 */
  readonly guard: DraftSwitchGuard;
  /** 線を確定した後に失うものの文。線を描いている間は無い。 */
  readonly held: string | undefined;
  /** 継承先の板に出す片ごとの面積（V10 / N-09）。 */
  readonly pieceAreas: readonly string[] | undefined;
  /** 小さい方の枠を付ける片（FR-93）。板の面積と同じ数で決める。 */
  readonly smallestIndex: number | undefined;
  /** 行き先を変えられる飛び地の一覧（B69）。 */
  readonly islands: IslandChoicesProps | undefined;
  /** 切る前の地物の名前（「○○として残る」の 1 文）。 */
  readonly targetName: string | undefined;
  /** 穴・飛び地で 2 つにまとまる注記（V10 ③④）。 */
  readonly twoPiecesNote: string | null;
  readonly onMapPointerDown: (e: { clientX: number; clientY: number; button?: number }) => void;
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


function KnifeToolChrome<S>(props: KnifeToolChromeProps<S>): JSX.Element | null {
  const { knife, guard, held } = props;

  if (knife.flow === KNIFE_FLOW.Idle) return null;

  const choosing = knife.state.phase === KNIFE_PHASE.ChoosingInheritor;
  const entering = knife.state.phase === KNIFE_PHASE.EnteringProperties;

  return (
    <div className="knife-tool" data-testid="knife-tool" data-flow={knife.flow}>
      <span data-testid="knife-point-count" hidden>
        {knife.state.phase === KNIFE_PHASE.DrawingCut ? knife.state.line.points.length : 0}
      </span>
      {/* The map input bridge: a transparent layer ABOVE the map (教訓 5.14) ONLY
          while selecting / drawing, so it never steals input otherwise. The
          overlay drawn underneath does NOT capture clicks — this layer does, and
          forwards them to the hook with the固定円ヒット優先. It ALSO forwards the
          camera-only events (wheel + non-left pointer) to the live map dispatcher so
          中ボタンパン / ホイールズーム keep working while selecting / drawing (bughunt). */}
      {(knife.flow === KNIFE_FLOW.SelectingTarget ||
        knife.flow === KNIFE_FLOW.DrawingCut ||
        // N-13「最終段階だけ幕が無い」: 素性を入れている間も同じ橋を **幕** として残す。
        // 左クリックは受け止めて何もしない（背後の地物を選ばせない・動かさせない）。
        // ホイールと中ボタンの移動は通すので、切った形を見回すことはできる。
        knife.flow === KNIFE_FLOW.EnteringProperties) && (
        <ToolInputBridge
          className="knife-tool__input"
          testId="knife-input-layer"
          locked={knife.flow === KNIFE_FLOW.EnteringProperties}
          onMapPointerDown={props.onMapPointerDown}
          onMapWheel={props.onMapWheel}
          onMapCameraPointerDown={props.onMapCameraPointerDown}
          onMapCameraPointerMove={props.onMapCameraPointerMove}
          onMapCameraPointerUp={props.onMapCameraPointerUp}
          onMapCameraPointerCancel={props.onMapCameraPointerCancel}
        />
      )}

      {/* 案内と断りは **オプションバーの「次の一手」** が本文を出す（増分 5d /
          設計書 §C.4「拒否理由が出たときはその文がそのまま置き換わる」）。ここに残す
          のは観測のためのミラーで、**地図の上には描かない**（`hidden`）。読み上げの
          role は残す ―― 画面に出ている文言は帯のほうである。 */}
      <span className="knife-tool__guide" data-testid="knife-guide" hidden>
        {knife.guide}
      </span>
      {knife.message !== null && (
        <span className="knife-tool__message" data-testid="knife-message" hidden>
          {knife.message}
        </span>
      )}

      {/* **確定の列はここには無い**（増分 5d）。オプションバーの確定欄 176px へ移した
          （設計書 §C.4 / E-2）。地図の下端中央に浮いていたころは、押せる部品が地図に
          重なっていて K-2 の事故の当事者だった。残っているのは観測だけである。 */}
      <span data-testid="knife-cut-count" hidden>
        {knife.state.phase === KNIFE_PHASE.DrawingCut
          ? knife.state.line.points.length
          : 0}
      </span>

      {/* 継承先選択モーダル (FR-93 / HB3-5/19 n-way: one button per piece). */}
      {choosing && knife.state.phase === KNIFE_PHASE.ChoosingInheritor && (
        <InheritorModal
          pieces={knife.state.result.pieces.map(confirmedArea)}
          smallestIndex={props.smallestIndex ?? 0}
          selectedIndex={knife.state.selectedIndex}
          areas={props.pieceAreas}
          islands={props.islands}
          targetName={props.targetName}
          // 「2 つにしか分かれません」は **開いた線のときだけ**（閉じた線はどの面でも囲みの
          // 内と外の 2 つなので的外れ。設計適合 1-1。次の一手の側と同じ条件）。
          note={
            knife.state.line.kind === KNIFE_LINE_KIND.Open ? props.twoPiecesNote : null
          }
          beyondNote={
            knife.state.result.cutsBeyondLine === true ? KNIFE_STRINGS.beyondLineNote : null
          }
          refusal={knife.message}
          onSelect={(index) => knife.selectInheritor(index)}
          onConfirm={() => knife.confirmInheritor()}
          onCancel={() => knife.cancel()}
          onBack={knife.backToCut}
        />
      )}

      {/* **非継承側の素性入力の板は地図から消した**（司令塔の決定 (5) / 設計書 §B.5 の
          台帳 #9 / §C.2 の 27）。素性は **右パネルの「新規の姿」**（`add-property-form`）で
          受ける ―― 板は切ったばかりの形の真上に出るので、切り口を見ながら名前を入れられ
          なかった。押し込みは上の `addDraft` の effect が行う。

          `knife-props` は **「素性入力の局面に居る」ことの観測ミラー**として `hidden` で
          残す（T-1 役割はそのまま／T-2 隠し観測は足す一方）。既に `knife-guide` /
          `knife-message` / `knife-rejected` が同じ形で残っており、探索の spec
          （`e2e/__bughunt__/explore-r4.spec.ts` / `e2e/__visual__/driver-a.spec.ts`）が
          「いまどの段に居るか」をこの名前で見ている。 */}
      {entering && <span data-testid="knife-props" hidden />}

      {/* 確定できる分断線を捨てる前の確認（設計書 §D.4.1 の 3）。**器は追加の道具と
          共有の本物のモーダル**なので、この板が出ているあいだ地図の入力ブリッジは
          背面の覆いに遮られる（K-2 / 教訓 5.14）。 */}
      <DraftGuardConfirm idPrefix="knife-draft-discard" guard={guard} held={held} />

      {knife.flow === KNIFE_FLOW.ConflictPaused && (
        <p data-testid="knife-conflict-paused" role="status">
          {KNIFE_STRINGS.conflictPaused}
        </p>
      )}

      {/* **断りの板は地図から消した**（増分 5 の手直し B3 / GPT #11 / バグ狩り #4）。
          旧版はここに `pointer-events: auto` の板を出しており、**断りが出ているあいだ
          地図のクリックが奪われて**いた（設計書 §B.5 の K-2 と正面から衝突する）。
          断り文は帯の「次の一手」が、［戻って編集］［キャンセル］は帯の確定欄が出す。ここに残るのは
          観測のミラーだけである（testid は役割のまま＝T-1）。 */}
      {knife.flow === KNIFE_FLOW.Rejected && knife.message !== null && (
        <span data-testid="knife-rejected" hidden>
          {knife.message}
        </span>
      )}
    </div>
  );
}
