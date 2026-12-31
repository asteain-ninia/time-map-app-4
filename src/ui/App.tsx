// 画面全体の組み立て。各ツール・ダイアログ・地図を、1 つのストアにつなぐ。
//
// モード・ツール・選択・年の正本はストアだけに置き、地図の描画の状態は React の state に入れない。
// レンダラーは地図のマウント時に命令的に作る。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { EditProcessHost, type StartEditProcess } from './EditProcessHost';
import { readAddDrawingSelectionBaseline, readProjectDrawing, usePausedChange, useProjectDrawing } from './shell/project-drawing';
import { ImpactConfirmDialog } from './shell/ImpactConfirmDialog';
import { activeHeldDrawingTarget, deleteTargetsHeldDrawing, drawingReplacedWhileWaiting, selectionDisplacesDrawing, type HeldDrawingTarget } from './shell/draft-selection';

import { createSessionStore, TIME_CHANGE_SOURCE, type MoveTime, type SessionStore } from './state/store';
import { EDIT_MODE, type ToolId } from './state/session';
import { TOOL_ID, TOOL_KEY_COMMANDS, isAddTool } from './shell/tools';
import {
  APP_STRINGS,
  DRAFT_DISCARD_STRINGS,
  SENTENCE_END,
  STATUS_STRINGS,
} from './shell/strings';
import { resolveGoverningSeries } from './time/governing-series';
import { DRAFT_LOSS_CAUSE, type DraftLossCause } from './shell/useDraftTimeGate';
import { DRAG_CANCEL_CAUSE, type DragYearHost } from './map/drag-year';
import {
  AGGREGATE_MOVE_BLOCK,
  aggregateMoveAt,
  aggregateMoveTrial,
  committedVertexRenames,
  directAggregateMoveResult,
  editCommitNote,
  resolvedVertexCarryForward,
  resolvedAggregateMoveResult,
  type AggregateMoveBlock,
  type CarriedEdit,
} from './map/aggregate-move';
import { AppShell, SIDEBAR_SECTION, isEditingCommand } from './shell';
import { buildSidebarContent } from './shell/SidebarContent';
import { DetailPanels } from './property';
import { closePanel } from './property/detail-panels';
import { propertyValuesEqual, valuesFromFeature } from './property/edit-intent';
import { Timeline } from './timeline/Timeline';
// 年の整形は `formatTimePoint` を使う。TimePoint はオブジェクトなので、`String()` では「[object
// Object]」になる。
import { formatTimePoint } from './timeline/time-display';
import { CommandRegistry } from './shell/commands';
import { deferredIntentStillCurrent } from './shell/deferred-intent';
import { navigationDraftGuard } from './property/navigation-draft-guard';
import './shell/shell.css';
import './property/property.css';
import './file-ops/file-ops.css';
// 背景地図の縦横比を聞く板。
import './file-ops/basemap-aspect.css';
import './help-tools/help-tools.css';

import { getCalendar } from '../domain/time/calendar';
import { ErrorBoundary } from './discovery/index';
import { useDiagnosticLogger } from './discovery/useDiagnosticLogger';
import { DisplayOptionsSlot } from './discovery/DisplayOptions';
import { JumpPalette } from './discovery/JumpPalette';
import { LEDGER_COMMAND, LedgerCommandStore } from './discovery/ledger-commands';
import { LedgerFilterFocusStore } from './discovery/ledger-focus';
import { LEDGER_STRINGS } from './discovery/strings';
import type { DomainProject } from '../domain/persistence/index';
import { projectsEqual } from '../domain/persistence/index';
import {
  FileOpsController,
  buildEmptyProject,
  type SupplyZoomRange,
  type DropTargetHook,
  type FileDropHandlers,
} from './file-ops/index';
import { useBasemapReplace } from './file-ops/useBasemapReplace';
import { useWindowCloseGuard } from './file-ops/useWindowCloseGuard';
import type { ZoomRange } from '../render/camera';

import type { ScreenToWorld } from './shell/tool-ports';
import type { AddHostPorts } from './add/host-ports';
import { AddDraftStore } from './add/add-draft-store';
import { ADD_STRINGS, type SaveNavigationKind } from './add/strings';
import { ToolOptionBar } from './shell/ToolOptionBar';
import type { Camera as RenderCameraInput, Viewport } from '../render';
import {
  KnifeToolController,
} from './knife/index';
import { MergeToolController } from './merge/index';
import './merge/merge.css';
import { RingEditToolController } from './ring-edit/index';
import './ring-edit/ring-edit.css';
import { DrillToolController } from './drill/index';
import './drill/drill.css';
import {
  REPARENT_CHOICE,
  ReparentToolController,
  type ReparentChoice,
} from './reparent/index';
import { affiliationRecordPresentation } from './reparent/record-preview';
import type { ReparentTrial } from './reparent/useReparentTool';
import './reparent/reparent.css';
import {
  SurveyToolController,
  SurveyMapBridge,
  SurveyMeasurementPanel,
  SurveyOptionBar,
} from './survey/index';
import { useSurveyLineCommands } from './survey/useSurveyLineCommands';
import './survey/survey.css';
import { HelpToolsController } from './help-tools/HelpToolsController';
import { buildMarkedHighlight } from '../render/reaffiliation-batch';
import { ConflictResolutionModal } from './conflict/ConflictResolutionModal';
import './conflict/conflict.css';
import { participantFillColor } from './conflict/participant-color';
// 穴・飛び地の形を壊す編集を断ったときの文。
import { editRejectionMessage } from './ring-hierarchy-gate';
import type { RejectedResult } from '../domain/consistency/index';
// ズームの上下限を理由つきで断る。
import { ZoomLimitNoteStore, zoomLimitRefusal } from './map/zoom-limit-notice';
import { ZoomLimitNoteView } from './map/ZoomLimitNote';
import { createWheelZoomNotice } from './map/wheel-zoom-notice';
import './map/zoom-limit-note.css';
import './knife/knife.css';
import type {
  ConflictsPendingResult,
} from '../domain/consistency/index';
import {
  createHistory,
  canUndo as historyCanUndo,
  canRedo as historyCanRedo,
  withLimit as historyWithLimit,
} from '../domain/command/history';
import type { Command } from '../domain/command/index';
import {
  COMMAND_ID,
  COMMAND_REFUSAL,
  type CommandRefusal,
} from './shell/commands';
import {
  featureByIdAt,
  featuresAt,
} from './live-lookup';
import {
  buildVertexDeletePlan,
  reappearsAfterSliceDelete,
  sliceDeleteEmptiedNotice,
  runEditDelete,
  isVertexDeleteSelection,
  type EditDeleteSelection,
} from './vertex-delete';
import { createLiveExistenceResolver } from './live-existence';
import { createLiveGrabbabilityResolver } from './live-grabbability';
import type { ZoomDirection } from './map/keyboard-zoom';
import { CursorPositionStore } from './shell/cursor-position';
import { AppIdentity } from './shell/AppIdentity';
import { StatusBarContent } from './shell/StatusBarContent';
import {
  StatusMessageStore,
  moveTrailerKey,
  stageDraftDiscardMoveTrailer,
  type StatusMessage,
} from './shell/status-message';
import { RESULT_STRINGS } from './shell/command-result';
import { markedDrawInputs } from './discovery/marked-shapes';
import { buildWindowTitle, fileNameOf } from './shell/status-format';
import type { SaveStatus } from './file-ops/save-context';
import { OptionBar } from './shell/OptionBar';
import { ClippedNotice } from './shell/ClippedNotice';
import { OptionBarStore, type OptionBarAction } from './shell/option-bar';
import { PersistentOptionSlot } from './shell/PersistentOptionSlot';
import {
  FOCUS_OWNER,
  explainsRefusal,
  promotesOnContextMenu,
  suspendsContextMenu,
  type FocusOwner,
} from './shell/focus-owner';
import type { DraftingTool } from './shell/tool-keys';
import { useToolPointUndo } from './shell/useToolPointUndo';
import { useDeselectCommand } from './useDeselectCommand';
import { SidebarFocusStore } from './shell/sidebar-focus';
import {
  GridToggleControl,
  type MapCameraInput,
} from './map/index';
import { FirstRunGuide } from './shell/FirstRunGuide';
import { startAppSettingsSync, type AppSettingsPrefsPort, type AppSettingsSync } from './settings/app-settings-sync';
import { DepthOptions } from './map/DepthOptions';
import { MapViewControls } from './map/MapViewControls';
import { VertexCandidateList } from './map/VertexCandidateList';
import { VertexCandidateStore } from './map/vertex-candidates';
import { HandleCapNotice } from './map/HandleCapNotice';
import './map/grid-toggle.css';
import { buildForest, leafDescendantIds } from '../domain/hierarchy/forest';
import { forecastDeleteForRoot } from './delete-forecast';
import {
  PROPERTY_STRINGS,
  buildDeleteImpactView,
  type DeleteImpactView,
} from './property/index';
import { PropertyDraftStatusStore } from './property/draft-status';
import { LedgerDraftStatusStore } from './discovery/ledger-draft-status';
import { SettingsDraftStatusStore } from './settings/settings-draft-status';
import {
  MapContextMenu,
  type ContextMenuOpener,
} from './map/MapContextMenu';
import {
  type ContextMenuModel,
  type MenuItemKind,
} from '../domain/context-menu/index';
import { launchMenuItem } from './context-menu-launch';
import { CONTEXT_MENU_ITEM_MESSAGES } from '../domain/context-menu/item-messages';
import { maybeComposeAutoRecolor } from './coloring/recolor-binding';
import { createDetailValuesReader } from './property/derived-values';
import { projectSettingsOfRoot } from './file-ops/ui-settings-bridge';
import {
  HIT_KIND,
  type NextTargetPreference,
} from '../domain/selection';
import { EDIT_REFUSAL, type AggregateMovePlan, type EditRefusalKind } from '../domain/editing/index';
import { createMountHitTest } from './map/mount/hit-test';
import { createMountInput } from './map/mount/input';
import { createMountObservation } from './map/mount/observation';
import { createMountRender } from './map/mount/render';
import type { MountTransients } from './map/mount/shared';
import {
  createSharedIdMint,
  createAddBootstrap,
  absentSelectionAt,
} from './tool-bootstraps';
import { asRingId, asVertexId, idToString } from '../domain/ids';
import { featureDisplayName } from '../domain/feature';
import {
  PROCESS_STATUS,
  type ProcessResult,
  type EditProposal,
} from '../domain/consistency/index';
import type { TimePoint } from '../domain/time/time-point';
import {
  createVertexDeleteBinding,
  setConsistencyProcessGate,
  type LiveConsistencyBinding,
} from './consistency-binding';
import { tryCreateDeleteFeatureCommandForRoot, type DeleteFeatureCommand } from './delete-feature-command';
import { useBulkKindLabelCommands } from './useBulkKindLabelCommands';
import type { FeatureId, RingId, VertexId } from '../domain/ids';
import type { FeatureSnapshot as RingFeatureSnapshot } from '../domain/editing/index';
import { AddToolControllerWithParents } from './add/AddToolControllerWithParents';
import { useAddSnapPorts } from './add/useAddSnapPorts';
import { LongitudeShiftPanel } from './map/LongitudeShiftPanel';
import { GlobalDepthPanel } from './map/GlobalDepthPanel';
import { useAppE2eHarness } from './e2e/useAppE2eHarness';
import { useToolDrawSinks } from './map/useToolDrawSinks';
import { useDetailPanels } from './property/useDetailPanels';
import { useToolPreviewNotices } from './useToolPreviewNotices';
import { captureCurrentFor, type ConflictPending, editConflictPending, useConflictHandlers } from './useConflictHandlers';
import { projectedHeldDrawingLoss, useToolHost } from './useToolHost';
import {
  useAnchorIntervalDispatch,
  usePropertyEditDispatch,
  type HostAnchorIntervalDispatch,
} from './property/usePropertyEditing';
import { EDIT_PLAN_STRINGS } from './property/edit-plan-strings';
import type { AnchorEntry } from '../domain/anchor-series';
import { useAnchorEdit } from './property/useAnchorEdit';
import { useOutlineEdit } from './property/useOutlineEdit';
import { useEndHere } from './property/useEndHere';
import { useContextMenuActions } from './useContextMenuActions';
import { useEditHistory, useUndoRedoCommands } from './state/useEditHistory';
import { createDraftVanishGuard } from './property/draft-vanish-guard';
import { useViewCommands } from './shell/useViewCommands';
import { setShellLocked } from './shell/useShell';
import { useFocusCamera } from './map/useFocusCamera';
import { useMapDisplayCommands } from './map/useMapDisplayCommands';
import {
  AppConfirmDialogs,
  type PendingFeatureDelete,
  type PendingVertexDelete,
} from './shell/AppConfirmDialogs';
import { useKeyboardHolders, useKeyboardOwnership } from './shell/useKeyboardOwnership';
import { ActiveFeatureMarker, SessionModeMarker } from './e2e/AppStateMarkers';

// 文書のルート。保存と読み込みの対象と同じ {@link DomainProject}。追加・分割などのツールは型引数で
// 受け取り、中身には触れない。
type DomainRoot = DomainProject;

function deleteWouldLoseHeldDrawing(
  before: SessionStore<DomainRoot>,
  featureId: FeatureId,
  command: Command<DomainRoot>,
  held: HeldDrawingTarget | null,
  drawing: ReturnType<typeof readProjectDrawing>,
): boolean {
  return held !== null && deleteTargetsHeldDrawing(featureId, held, before.activeTool, drawing) &&
    projectedHeldDrawingLoss({ ...before, domain: command.execute(before.domain).state }, held);
}

export function App(): JSX.Element {
  // ストアが選択の見直しなどで参照する、現在のルートへの参照。ストアを作成する時点ではストア自身を
  // 参照できないため、ref を介して作成直後に設定する。
  const liveRootRef = useRef<(() => DomainRoot) | null>(null);
  const store = useMemo(
    () =>
      createSessionStore<DomainRoot>({
        initialDomain: buildEmptyProject(),
        // 起動直後の空のプロジェクトも［新規］と同じく保存済みの基準にする。
        initialDomainIsSaved: true,
        // 取り消し・やり直しで戻したルートは、値が同じでも参照が異なる。保存済みの状態へ
        // 戻ったことを見分けられるよう、値で比較する。
        domainEquals: projectsEqual,
        existenceForDomain: (domain) => createLiveExistenceResolver(() => domain),
        existence: createLiveExistenceResolver(() => {
          // ストアを作り終えるまでは、空のプロジェクトを返す。
          const getRoot = liveRootRef.current;
          return getRoot !== null ? getRoot() : buildEmptyProject();
        }),
        // 表示の条件・年・確定で描く地物が変わったとき、頂点の選択を、描画と同じ解決結果（持ち主の
        // 対応表）で見直す。見直さないと、持ち主が描かれなくなった頂点が選ばれたまま残る。
        // ほかの描かれている持ち主がいる共有頂点は、持ち主を替えて選択を保つ。
        grabbability: createLiveGrabbabilityResolver(() => {
          const getRoot = liveRootRef.current;
          return getRoot !== null ? getRoot() : buildEmptyProject();
        }),
        // 確定のあとに、存在しなくなった地物の非表示と強調の指定を落とすための、地物 ID の全部。
        liveFeatureIds: () => {
          const getRoot = liveRootRef.current;
          const root = getRoot !== null ? getRoot() : buildEmptyProject();
          // どれかの年に存在する地物を全部数える。自分の系列を持つ地物だけを数えると、
          // 集約地物の下位領域が入らず、付けたチェックや表示の指定が次の確定で消える。
          const ids = new Set<FeatureId>();
          for (const history of root.histories) {
            ids.add(history.featureId);
            for (const entry of history.series.entries) {
              for (const f of entry.anchor.snapshot.features) ids.add(f.id);
            }
          }
          return ids;
        },
        // プロジェクト設定を根から読む。App がストアのために `uiSettings` を読むのはここだけ。
        readDomainProjectSettings: projectSettingsOfRoot,
      }),
    [],
  );
  liveRootRef.current = () => store.getState().domain;

  // コマンドの登録簿。メニュー・ショートカットと、コマンドを登録する側が、同じ 1 つを使う。
  const registry = useMemo(() => new CommandRegistry(), []);

  const calendar = useMemo(() => getCalendar('gregorian'), []);

  // 診断ログ。React の外のエラーの捕捉と、下の ErrorBoundary が同じ 1 つを使う。
  const logger = useDiagnosticLogger(store);

  const appSettingsSyncRef = useRef<AppSettingsSync | null>(null);
  const registerWindowClose = useWindowCloseGuard(store, appSettingsSyncRef);

  const { basemapStaging, registerBasemapReplace, handleRequestBasemapReplace } = useBasemapReplace();

  // ファイルのドロップは、地図の親でもあるアプリのルートで受け取る。ファイル操作コンポーネントの
  // コンテナは `pointer-events: none` のため、ドロップを受け取れない。
  const [dropHandlers, setDropHandlers] = useState<FileDropHandlers | null>(null);
  const registerDropTarget: DropTargetHook = useCallback((handlers) => {
    setDropHandlers(handlers);
    return () => setDropHandlers(null);
  }, []);

  // 地図のマウント時に作るレンダラー。描き直しに React を通さないよう ref で持つ。マウント前は、
  // ここを読む側が何もしない。
  const rendererRef = useRef<AddHostPorts | null>(null);

  // 作図中は入力を受け取る層が地図を覆うため、中ボタンによる移動とホイールによる拡大・縮小が地図へ
  // 届かない。その層から、地図と同じ入力処理へカメラ操作だけを転送するための参照。
  const cameraInputRef = useRef<MapCameraInput | null>(null);

  // 右クリックメニューを開く関数。メニューのマウント時に入る。
  const contextMenuOpenerRef = useRef<ContextMenuOpener | null>(null);

  // キーボードの持ち主。地図の右クリックは 1 度だけ組み立てるので、描画のたびにここへ写して、
  // 押した時点の値を読ませる。
  //
  // 真偽値にしない。ダイアログが持っているときは右クリックを捨て、ツールが下書きを持っているときは
  // メニューを開くが選択は変えない、と扱いが分かれる。
  const focusOwnerRef = useRef<FocusOwner>(FOCUS_OWNER.None);
  const draftingToolsRef = useRef<readonly DraftingTool[]>([]);
  /** 確認の板が開いた瞬間に呼ぶ、地図の入力の口（地図が載っているあいだだけ入っている）。 */
  const boardOpenedRef = useRef<(() => void) | null>(null);
  // ドラッグ中の年（`map/drag-year.ts`）。地図の入力の側が呼び、ここで再生と状態行につなぐ。
  const dragYearHostRef = useRef<DragYearHost | null>(null);
  const stopPlaybackRef = useRef<(() => boolean) | null>(null);
  // レールの外から年を移る口。実体は時刻レールが入れ、移ったことを状態行へ言う。
  const moveTimeRef = useRef<MoveTime | null>(null);
  const moveTime = useCallback<MoveTime>(
    (time, source, andThen, options) =>
      (moveTimeRef.current ?? store.getState().setCurrentTime)(time, source, andThen, options),
    [store],
  );
  // 読み込みを始めた瞬間に呼ぶ、地図の入力の口（地図が載っているあいだだけ入っている）。
  const loadStartedRef = useRef<(() => void) | null>(null);
  /**
   * ツールが下書きを持っているか。`focusOwner` の値は文字入力中に `text` になり、下書きがあることが
   * 分からなくなるため、別に保持する。
   */
  const toolDraftRef = useRef(false);
  const endHereDrawingTarget = useRef<{ readonly tool: ToolId; readonly id: FeatureId } | null>(null);


  // 地物の範囲へカメラを合わせる関数。地図のマウント時に入る。地図のクリックによる選択では
  // 呼ばない。
  const fitCameraToFeatureRef = useRef<((featureId: FeatureId) => boolean) | null>(null);

  // 全体表示の関数。地図のマウント時に入る。
  const fitCameraToAllRef = useRef<(() => void) | null>(null);

  // 拡大・縮小の関数。地図のマウント時に入る。Electron の既定のメニューは同じキーでページを拡大し、
  // 画面と地図の座標の対応を崩すので、既定のメニューは外してある（`shell/main/app-menu.ts`）。
  const zoomMapRef = useRef<((direction: ZoomDirection) => void) | null>(null);
  // 拡大・縮小の上下限で変化が起きない操作を、理由を添えて拒否する仕組みと、ボタンの脇に表示する
  // 文言の保持先。
  const zoomCommandNoticeRef = useRef<
    ((direction: ZoomDirection, zoomBefore: number, range: ZoomRange) => void) | null
  >(null);
  const zoomLimitNoteStoreRef = useRef<ZoomLimitNoteStore | null>(null);
  zoomLimitNoteStoreRef.current ??= new ZoomLimitNoteStore();
  const zoomLimitNoteStore = zoomLimitNoteStoreRef.current;
  // ホイールの 1 ノッチごとの知らせ口（上下限で理由を出す）。
  const wheelZoomNoticeRef = useRef<
    ((direction: ZoomDirection, zoomBefore: number, range: ZoomRange) => void) | null
  >(null);

  // カーソルの座標の置き場。ポインターの移動のたびに App を描き直さないよう React の外に置き、
  // 状態行の座標の部品だけが購読する。
  //
  // useMemo ではなく ref で持つ。useMemo は React が捨てることがあり、作り直されると、書き込む側と
  // 購読する側が別のものを見る。以下のストアも同じ。
  const cursorPositionStoreRef = useRef<CursorPositionStore | null>(null);
  cursorPositionStoreRef.current ??= new CursorPositionStore();
  const cursorPositionStore = cursorPositionStoreRef.current;

  // 頂点の候補一覧。押した位置の掴める距離に、頂点が 2 つ以上あるときだけ出す。
  const vertexCandidateStoreRef = useRef<VertexCandidateStore | null>(null);
  vertexCandidateStoreRef.current ??= new VertexCandidateStore();
  const vertexCandidateStore = vertexCandidateStoreRef.current;
  /** 候補一覧から選んだ頂点を選択にする（マウント後に結線される late-bound）。 */
  const selectVertexRef = useRef<((featureId: FeatureId, vertexId: VertexId) => void) | null>(
    null,
  );

  // オプションバーの中身の置き場。
  const optionBarStoreRef = useRef<OptionBarStore | null>(null);
  optionBarStoreRef.current ??= new OptionBarStore();
  const optionBarStore = optionBarStoreRef.current;

  // 右サイドバーのどの欄へ移動するかを通知するための参照。右クリックの［プロパティを編集］と追加の
  // 確定から、描画の外で呼ばれる。
  const sidebarFocusStoreRef = useRef<SidebarFocusStore | null>(null);
  sidebarFocusStoreRef.current ??= new SidebarFocusStore();
  const sidebarFocusStore = sidebarFocusStoreRef.current;

  // 一覧の絞り込み欄へ焦点を入れる口（Ctrl+F ＝「地物を検索」の行き先。E-6）。
  const ledgerFilterFocusStoreRef = useRef<LedgerFilterFocusStore | null>(null);
  ledgerFilterFocusStoreRef.current ??= new LedgerFilterFocusStore();
  const ledgerFilterFocusStore = ledgerFilterFocusStoreRef.current;

  // 地物一覧への指示（改名など）を、メニューとショートカットから届ける口。
  const ledgerCommandStoreRef = useRef<LedgerCommandStore | null>(null);
  ledgerCommandStoreRef.current ??= new LedgerCommandStore();
  const ledgerCommandStore = ledgerCommandStoreRef.current;

  const [jumpOpen, setJumpOpen] = useState(false);

  /**
   * 現在のルートと年を取得する関数。参照を固定する。描画のたびに作り直すと、これに依存する
   * コンポーネントが作り直され、開いているポップオーバーが閉じてしまう。
   */
  const getDomainRoot = useCallback((): DomainProject => store.getState().domain, [store]);
  const getCurrentTime = useCallback((): TimePoint => store.getState().currentTime, [store]);

  // 追加を確定した後の名前などの入力を、右サイドバーの欄へ渡す口。
  const addDraftStoreRef = useRef<AddDraftStore | null>(null);
  addDraftStoreRef.current ??= new AddDraftStore();
  const addDraftStore = addDraftStoreRef.current;

  // 状態行の「直前の結果」。時間では消えない。
  const statusMessageStoreRef = useRef<StatusMessageStore | null>(null);
  statusMessageStoreRef.current ??= new StatusMessageStore();
  const statusMessageStore = statusMessageStoreRef.current;
  // E2E 専用の合成データの投入口。状態行を消してから反映するので、状態行の置き場も渡す。
  useAppE2eHarness(store, statusMessageStore);
  // 読み取り専用で断った編集のキー操作の文。元に戻す・この年に錨を作成は専用の文を持ち、
  // 文を持たない Delete・F2・Shift+F がこの共通の文を使う。断った操作は何も変えていないので、
  // 直前の結果のボタンは残す。ロックを解除したら、読み取り専用の文は当てはまらなくなるので消す。
  // 測量の線の文は監視の側が差し替えるので触らない。
  useEffect(
    () =>
      store.subscribe((state, prev) => {
        if (prev.mode !== EDIT_MODE.View || state.mode === EDIT_MODE.View) return;
        // B1304: 一覧の「編集ロックを解除」も、解除後は当てはまらない。
        // 別の理由や結果を上書きしていた場合はそれを残す。
        const ledgerLockRefusal = (text: string | null): boolean =>
          text === LEDGER_STRINGS.editRefusedViewOnly || text === LEDGER_STRINGS.markReadOnly;
        if (ledgerLockRefusal(optionBarStore.get().nextStep)) optionBarStore.setNextStep(null);
        const message = statusMessageStore.get();
        if (message === null) return;
        if (
          message.text === STATUS_STRINGS.viewOnlyRefusal ||
          message.text === STATUS_STRINGS.historyViewOnly ||
          message.text === EDIT_PLAN_STRINGS.createAnchorHereViewOnly ||
          ledgerLockRefusal(message.text)
        ) {
          statusMessageStore.clear();
        }
      }),
    [store, statusMessageStore, optionBarStore],
  );
  const reportViewOnlyRefusal = useCallback(
    (reason: CommandRefusal): void => {
      if (reason !== COMMAND_REFUSAL.ViewOnly) return;
      statusMessageStore.refusalKeepingAction(STATUS_STRINGS.viewOnlyRefusal);
    },
    [statusMessageStore],
  );
  // アプリ全体の設定を、起動時に読み込み、変わったら書き出す。書き出しに失敗したら状態行に出す。
  // 読み書きの API が無いとき（jsdom の単体テスト）は既定値のまま。
  useEffect(() => {
    const api = (globalThis as { timeMapApi?: AppSettingsPrefsPort }).timeMapApi;
    if (api === undefined) return undefined;
    const sync = startAppSettingsSync(store, api, (message) => {
      statusMessageStoreRef.current?.failure(message);
    });
    appSettingsSyncRef.current = sync;
    return () => {
      appSettingsSyncRef.current = null;
      sync();
    };
  }, [store]);
  // 引いている最中にファイルを開いた・新規にした（描画のあとで言う）。
  const dragCancelledByLoadRef = useRef(false);
  const loadStartNonceRef = useRef(0);
  const onLoadActivity = useCallback(
    (active: boolean): void => {
      const nonce = store.getState().projectLoadNonce;
      if (active) {
        loadStartNonceRef.current = nonce;
        loadStartedRef.current?.();
        return;
      }
      // 中止か失敗なら反映は無いので、反映の後に出す文は要らない。
      if (nonce !== loadStartNonceRef.current) return;
      dragCancelledByLoadRef.current = false;
      // もう断っていないので、断りの文を残さない。
      if (statusMessageStore.get()?.text === APP_STRINGS.editRefusedDuringLoad) statusMessageStore.clear();
    },
    [store, statusMessageStore],
  );
  // 読み込み中に断った操作を状態行に出す。確定の経路には、記録の後で成功の文を出すものがあるので、
  // 同じ処理が終わってから上書きする。
  useEffect(
    () =>
      store.getState().addLoadRefusalListener(() => {
        queueMicrotask(() => {
          if (store.getState().documentLoadActive) {
            statusMessageStore.notice(APP_STRINGS.editRefusedDuringLoad);
          }
        });
      }),
    [store, statusMessageStore],
  );
  useEffect(
    () =>
      registry.setDispatchGate((id) => isEditingCommand(id) && store.getState().refuseEditDuringLoad()),
    [registry, store],
  );
  useEffect(
    () =>
      setConsistencyProcessGate(() =>
        store.getState().refuseEditDuringLoad() ? APP_STRINGS.editRefusedDuringLoad : null,
      ),
    [store],
  );
  const dragLoadNonce = useStore(store, (s) => s.projectLoadNonce);
  useEffect(() => {
    if (!dragCancelledByLoadRef.current) return;
    dragCancelledByLoadRef.current = false;
    // 読み込みは状態行を消してから結果を出すので、いま出ている文は同じ読み込みのもの。
    // 上書きせず後ろへ続ける。
    statusMessageStore.noticeAfter(APP_STRINGS.dragCancelledByProject);
  }, [dragLoadNonce, statusMessageStore]);
  // 下書きを捨てたときの文。続けて選択を解除したときは、同じ文の後ろへ続ける。
  const selectionDiscardNoticeRef = useRef<string | null>(null);
  // 終了や歴史の錨の作成で選択が変わると、次の描画で下書きの破棄の知らせが届く。それを確定の結果の
  // 後ろへ続けるために控える。
  const operationResultRef = useRef<StatusMessage | null>(null);
  // すべての年からの削除でツールが同じ面を手放す描画では、削除を知らせた文を残す。
  const deleteResultRef = useRef<DeleteToolResult | null>(null);
  const onToolDraftDiscarded = useCallback(
    (count: number) => {
      const text = ADD_STRINGS.draftDiscarded(count);
      const operationResult = operationResultRef.current;
      if (operationResult !== null && statusMessageStore.get() === operationResult) {
        statusMessageStore.noticeAfter(text);
        operationResultRef.current = statusMessageStore.get();
      } else {
        statusMessageStore.notice(text);
      }
      selectionDiscardNoticeRef.current = statusMessageStore.get()?.text ?? null;
    },
    [statusMessageStore],
  );
  // 設定の補正で出した文とその年（同じ補正で起きたことを、同じ文の後ろへ続けるために覚える）。
  const rangeClampNoticeRef = useRef<{ readonly text: string; readonly timeKey: string } | null>(null);
  /**
   * 年の補正と同時に起きたこと（チェックが外れた、対象を手放した）を、同じ年にいる間なら補正の
   * 文の後ろへ続ける。別々に出すと、補正の文が上書きされて読めない。
   */
  const noticeAfterRangeClamp = useCallback(
    (text: string, time: TimePoint): void => {
      const clamp = rangeClampNoticeRef.current;
      const timeKey = moveTrailerKey(time);
      if (clamp === null || clamp.timeKey !== timeKey || statusMessageStore.get()?.text !== clamp.text) {
        statusMessageStore.notice(text);
        return;
      }
      const joined = `${clamp.text}${text}`;
      rangeClampNoticeRef.current = { text: joined, timeKey };
      statusMessageStore.notice(joined);
    },
    [statusMessageStore],
  );
  /**
   * 確定（設定の［保存］・取り消し・やり直し）を実行し、途中で年の補正の文が出ていたら、
   * 結果の文の後で出し直す。補正の文は処理の途中で出るので、そのままでは結果の文に上書きされる。
   */
  const keepRangeClampNotice = useCallback(
    (commit: () => void): void => {
      const before = rangeClampNoticeRef.current;
      commit();
      const clamp = rangeClampNoticeRef.current;
      if (clamp !== null && clamp !== before) statusMessageStore.notice(clamp.text);
    },
    [statusMessageStore],
  );
  // 年の移動・設定の補正・読み込みで捨てた下書きを知らせる。年の移動では、移動の知らせに
  // 上書きされないよう、後ろへ続ける文としても控える。
  const onToolDraftLost = useCallback(
    (what: string, cause: DraftLossCause, time: TimePoint) => {
      switch (cause) {
        case DRAFT_LOSS_CAUSE.TimeMoved:
          statusMessageStore.notice(what);
          stageDraftDiscardMoveTrailer(statusMessageStore, time, what);
          return;
        case DRAFT_LOSS_CAUSE.RangeClamped: {
          const text = DRAFT_DISCARD_STRINGS.rangeClampedDiscarded(formatTimePoint(time), what);
          rangeClampNoticeRef.current = { text, timeKey: moveTrailerKey(time) };
          statusMessageStore.notice(text);
          return;
        }
        case DRAFT_LOSS_CAUSE.ProjectSwitched:
          // いま出ている文は同じ読み込みのものなので、上書きせず後ろへ続ける。複数の下書きを同時に
          // 捨てても、全部読める。
          statusMessageStore.noticeAfter(DRAFT_DISCARD_STRINGS.projectSwitchedDiscarded(what));
          return;
        case DRAFT_LOSS_CAUSE.SelectionMoved:
        case DRAFT_LOSS_CAUSE.ToolSwitched:
          selectionDiscardNoticeRef.current = what;
          statusMessageStore.notice(what);
          return;
      }
    },
    [statusMessageStore],
  );
  const onAddPendingNavigationLost = useCallback((kind: SaveNavigationKind) => {
    // 地物の追加の結果の後ろへ続け、保存自体は成功したという文も残す。
    statusMessageStore.noticeAfter(ADD_STRINGS.saveNavigationNotApplied(kind));
  }, [statusMessageStore]);
  // ツールの対象がこの年に存在しなくなり、手放したことを知らせる。移動の知らせに
  // 上書きされないよう、後ろへ続ける文としても控える。
  const announceToolTargetGone = useCallback(
    (targetId: FeatureId, goneText: string) => {
      const s = store.getState();
      const time = s.currentTime;
      // 面がこの年に存在するなら、消えたのではなく非表示で描かれなくなっただけなので、文を分ける。
      const hidden = featureByIdAt(s.domain, time, targetId) !== undefined;
      const result = statusMessageStore.get();
      const deletion = deleteResultRef.current;
      if (!hidden && deletion !== null && deletion.targetId === targetId &&
          deletion.domain === s.domain && deletion.time === time && deletion.message === result) {
        deleteResultRef.current = null;
        return;
      }
      const text = hidden ? APP_STRINGS.toolTargetReleasedHidden : goneText;
      const shown = result?.text;
      if (operationResultRef.current !== null && result === operationResultRef.current) {
        statusMessageStore.noticeAfter(text);
        operationResultRef.current = statusMessageStore.get();
      } else if (hidden && shown !== undefined && shown === selectionDiscardNoticeRef.current) {
        // 一覧で選んで下書きを捨てた直後なら、捨てたことが読めるように同じ文の後ろへ続ける。
        statusMessageStore.notice(`${shown}${text}`);
      } else {
        noticeAfterRangeClamp(text, time);
      }
      statusMessageStore.stageMoveTrailer(moveTrailerKey(time), text);
    },
    [noticeAfterRangeClamp, statusMessageStore, store],
  );
  const onToolTargetGone = useCallback(
    (targetId: FeatureId) => announceToolTargetGone(targetId, APP_STRINGS.toolTargetGoneByTime),
    [announceToolTargetGone],
  );
  // 所属変更の対象は国（集約地物）のことが多いので、面でなく地物と書く。
  const onReparentTargetGone = useCallback(
    (targetId: FeatureId) => announceToolTargetGone(targetId, APP_STRINGS.toolFeatureTargetGoneByTime),
    [announceToolTargetGone],
  );

  // 測量の線の右クリックメニューの項目と、線の削除・直前に消した線を戻す操作。
  const { restoreRemovedSurveyLine, surveyRestoreActionRef, surveyMenuItemsFor, removeSurveyLine } =
    useSurveyLineCommands(store, statusMessageStore);

  const { toolPointUndoAvailable, onToolPointUndoChange, undoToolPoint, hasToolPointUndo } = useToolPointUndo();

  // 編集の結果を状態行へ渡す唯一の口。
  const announceResult = useCallback(
    (text: string): void => {
      statusMessageStore.success(text);
    },
    [statusMessageStore],
  );
  /** 直前に出した結果の後ろへ文を続ける（{@link announceResult} の直後に使う）。 */
  const announceAfterResult = useCallback(
    (text: string): void => {
      statusMessageStore.noticeAfter(text);
    },
    [statusMessageStore],
  );

  /**
   * 断りの理由を、状態行の「直前の結果」と、長い文も読めるオプションバーの両方に出す。
   * ツールを選んでいなくても出る。
   */
  const announceRefusal = useCallback(
    (text: string | null, actions: readonly OptionBarAction[] = []): void => {
      // `null` は前の断りを取り下げる。やり直して通ったのに理由が残ると、直っていないように読める。
      // 状態行の「直前の結果」は消さない。
      if (text === null) {
        optionBarStore.setNextStep(null);
        return;
      }
      statusMessageStore.failure(text);
      optionBarStore.setNextStep(text, actions, null, true);
    },
    [statusMessageStore, optionBarStore],
  );

  // いまの保存先と最後に保存できた時刻。ウィンドウのタイトルと状態行が読む。
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({
    savePath: null,
    savedAtMs: null,
    autoSaveArmed: false,
    destinationRetracted: false,
    restoredFrom: null,
    autoSaveFailure: null,
  });

  const projectDirty = useStore(store, (s) => s.projectDirty);
  const worldName = useStore(store, (s) => s.projectSettings.projectName);
  /**
   * チェックを付けた地物。選択とは別で、2 件以上になりうる。地図の強調・所属変更・右クリックの
   * 「まとめて…」が読む。
   */
  const markedFeatures = useStore(store, (s) => s.ledger.marked);
  /** 存続期間の操作の口。使う所より下で組み立てるので、ref に入れる。 */
  const anchorIntervalDispatchRef = useRef<HostAnchorIntervalDispatch | null>(null);
  /** チェックが変わったときだけ、新しい配列にする。 */
  const markedFeatureIdList = useMemo(() => [...markedFeatures], [markedFeatures]);
  /** 対象色を引き直す契機（形は時刻とドメインで変わる）。細いセレクタで購読する。 */
  const openFileName = fileNameOf(saveStatus.savePath);

  // ウィンドウのタイトル（世界名・ファイル名・未保存の印）。
  useEffect(() => {
    document.title = buildWindowTitle({
      worldName,
      fileName: openFileName,
      dirty: projectDirty,
      destinationRetracted: saveStatus.destinationRetracted,
      restoredFrom: saveStatus.restoredFrom,
    });
  }, [
    worldName,
    openFileName,
    projectDirty,
    saveStatus.destinationRetracted,
    saveStatus.restoredFrom,
  ]);

  // 編集の確定処理。地図のマウント時に 1 度だけ組み立てる編集処理が、地図を作り直さずに最新のものを
  // 呼べるよう ref に保持する。以下の `announce…Ref` と `open…Ref` も同じ。
  const recordCommitRef = useRef<
    | ((
        result: ProcessResult<DomainRoot>,
        preference: NextTargetPreference | undefined,
        anchorTime: TimePoint,
      ) => void)
    | null
  >(null);

  // 編集を断った理由を状態行に出す。
  const announceEditRefusalRef = useRef<((reason: EditRefusalKind) => void) | null>(null);
  // 辺の中点を引いたのに頂点が足されなかったとき、理由を状態行へ出す口。
  const announceEdgeAddUnmovedRef = useRef<((ownerIsLine: boolean) => void) | null>(null);
  // 集約地物を［動かす］で引いたとき、動かない理由を状態行に出す。
  const announceAggregateMoveBlockedRef = useRef<((block: AggregateMoveBlock) => void) | null>(null);
  const announceAggregateMovedRef = useRef<
    | ((
        plan: AggregateMovePlan,
        carried: CarriedEdit | null,
      ) => void)
    | null
  >(null);
  // 確定が編集を受け付けなかった理由（穴や飛び地の形が壊れるなど）を状態行に出す。
  const announceEditRejectionRef = useRef<((rejected: RejectedResult) => void) | null>(null);
  // ドラッグの確定が重なりで止まったとき、重なりを解決するパネルを開く。
  const openEditConflictRef = useRef<OpenEditConflict | null>(null);
  // 面と頂点の移動・頂点の削除・存続期間の編集・穴と飛び地の、最初の確定の計算を始める口（`EditProcessHost` が
  // 入れる）。
  const startEditProcessRef = useRef<StartEditProcess | null>(null);
  const startEditProcess = useCallback<StartEditProcess>((binding, proposal, onFinished) => {
    if (startEditProcessRef.current === null) onFinished(undefined);
    else startEditProcessRef.current(binding, proposal, onFinished);
  }, []);

  // 頂点の編集を、より新しい年の記録にも反映したことを知らせる。
  const announceCarryForwardRef = useRef<((carried: CarriedEdit) => void) | null>(null);

  // 新しい頂点 ID を作る関数。追加や分割と同じ採番（`sharedMint`）を使い、ID の重複を防ぐ。
  const nextVertexIdRef = useRef<(() => VertexId) | null>(null);
  // 新しい輪の ID を作る関数。頂点の ID と両方がそろわないと、編集の重なりの解決を適用できない。
  const nextRingIdRef = useRef<(() => RingId) | null>(null);

  // 拡大・縮小の範囲。地図のマウント前に決まった分も、レンダラーができたときに使えるよう控える。
  const zoomRangeRef = useRef<ZoomRange | null>(null);

  // 読み込んだファイルの背景地図の画像。空なら同梱の背景地図を出す。正本はファイル操作の側にあり、
  // 読み込みと新規のたびに同じ参照を受け取る。
  const baseMapImageRef = useRef<Uint8Array>(new Uint8Array());

  /**
   * 地図がマウントされたか。キーボードの持ち主が「まだ無い」のか「地図」なのかを分けるために
   * 使う。
   */
  const [mapReady, setMapReady] = useState(false);
  /**
   * 地図の何回目のマウントかの番号。DOM の属性 `data-mount-id` に書き、
   * 地図が作り直されていないことを E2E が確かめる。カメラの値はストアから復元されるので、
   * カメラでは作り直しを見分けられない。
   */
  const mapMountCountRef = useRef(0);

  const onMapMount = useCallback((el: HTMLDivElement): (() => void) => {
    // 地図の部品同士が、後から差し替えて使う参照をまとめたオブジェクト。ドラッグ中の仮の形・描き
    // 直しの予約・当たり判定の前に描き直しを済ませる処理を持つ。正本は持たない。
    const transients: MountTransients = {
      liveEditSession: null,
      scheduleEditPreviewRedraw: (): void => {},
      flushRedraw: (): void => {},
    };

    // 観測を最初に作る。`createAddHostPorts` は最初の描画で同期に `onCameraChange` を呼ぶので、
    // `hookTarget` がレンダラーより先に要る。
    const observation = createMountObservation({ el, store, rendererRef });
    // 描画: レンダラーの組み立て、カメラの操作、描き直しの予約。
    const render = createMountRender({
      el,
      store,
      transients,
      rendererRef,
      zoomRangeRef,
      baseMapImageRef,
      basemapStaging,
      fitCameraToFeatureRef,
      fitCameraToAllRef,
      zoomMapRef,
      zoomCommandNoticeRef,
      publishCameraHooks: observation.publishCameraHooks,
      publishVisibleCountHook: observation.publishVisibleCountHook,
      publishFrameHook: observation.publishFrameHook,
    });
    // 当たり判定: 選択・編集のドラッグ・右クリックメニュー。
    const hitTest = createMountHitTest({
      store,
      ports: render.ports,
      hookTarget: observation.hookTarget,
      transients,
      nextVertexIdRef,
      nextRingIdRef,
      recordCommitRef,
      announceEditRefusalRef,
      announceEdgeAddUnmovedRef,
      announceAggregateMoveBlockedRef,
      announceAggregateMovedRef,
      announceCarryForwardRef,
      announceEditRejectionRef,
      openEditConflictRef,
      startEditProcess,
      contextMenuOpenerRef,
      focusOwnerRef,
      toolDraftRef,
      hasPropertyDraft: () => propertyDraftStatusRef.current?.get() != null,
    });
    // 入力: DOM のイベントと、ツールの層へ渡すカメラの入口。
    const input = createMountInput({
      store,
      ports: render.ports,
      hookTarget: observation.hookTarget,
      mapCell: observation.mapCell,
      transients,
      cursorPositionStore,
      cameraInputRef,
      wheelZoomNoticeRef,
      boardOpenedRef,
      loadStartedRef,
      dragYearHostRef,
      hitTester: hitTest.hitTester,
      selectionPort: hitTest.selectionPort,
      editSession: hitTest.editSession,
      contextMenu: hitTest.contextMenu,
      // 候補は当たり判定と同じ計算から出す。
      vertexCandidates: {
        store: vertexCandidateStore,
        probe: hitTest.probeVertexCandidates,
        nameOf: (id) => {
          const feature = featureByIdAt(store.getState().domain, store.getState().currentTime, id);
          return feature !== undefined ? featureDisplayName(feature) : idToString(id);
        },
      },
    });
    selectVertexRef.current = hitTest.selectVertex;
    // ストアの購読による描き直しは最後に始める。入力側のモード中断の購読より後に登録するため。
    render.startRedrawScheduling();

    // 地図がマウントされた（キーボードの持ち主が `none` から `map` へ移る）。
    setMapReady(true);
    // 何回目のマウントかを要素へ書く（F2 の観測。数えるのは 1 か所だけ）。
    mapMountCountRef.current += 1;
    el.dataset['mountId'] = String(mapMountCountRef.current);

    // 後始末は「入力 → 描画 → 観測」の順。カーソルの読み取り（入力側）を止めてから、
    // `ports.dispose()`（描画側）を呼ぶ。
    return () => {
      setMapReady(false);
      // 残すと、地図が無いのに、前のマウントの選択の書き込みが効いてしまう。
      selectVertexRef.current = null;
      vertexCandidateStore.clear();
      input.dispose();
      render.dispose();
      observation.dispose();
    };
  }, [store, cursorPositionStore, vertexCandidateStore]);

  const bindContextMenuOpener = useCallback(
    (opener: ContextMenuOpener | null): void => {
      contextMenuOpenerRef.current = opener;
    },
    [],
  );

  // 右サイドバーの未確定の入力。終了の操作と一覧の右クリックが参照する。
  const propertyDraftStatusRef = useRef<PropertyDraftStatusStore | null>(null);
  propertyDraftStatusRef.current ??= new PropertyDraftStatusStore();
  const propertyDraftStatus = propertyDraftStatusRef.current;
  useEffect(() => store.getState().setNavigationDraftGate(navigationDraftGuard(
    store, propertyDraftStatus, calendar,
    () => statusMessageStore.failure(PROPERTY_STRINGS.draftDiscardChangedContext),
  )), [store, propertyDraftStatus, calendar, statusMessageStore]);
  // 地物一覧で編集中の下書き。文書を入れ替える前の確認の対象に入れるため、一覧とファイル操作で
  // 共有する。
  const ledgerDraftStatusRef = useRef<LedgerDraftStatusStore | null>(null);
  ledgerDraftStatusRef.current ??= new LedgerDraftStatusStore();
  const ledgerDraftStatus = ledgerDraftStatusRef.current;
  // 名前などの入力欄が出ている間と、一覧で名前を編集している間は、［保存］などを隠さないよう最初の
  // 案内を出さない。選択中の地物の欄とは、選択中に案内を出さないことで重ならない。
  const guideYieldsTo = useMemo(
    () => [addDraftStore, ledgerDraftStatus],
    [addDraftStore, ledgerDraftStatus],
  );
  const closeGuideRef = useRef<(() => void) | null>(null);
  // 設定の画面で変えて［保存］していない値も、終了の確認に入れる。
  const settingsDraftStatusRef = useRef<SettingsDraftStatusStore | null>(null);
  settingsDraftStatusRef.current ??= new SettingsDraftStatusStore();
  const settingsDraftStatus = settingsDraftStatusRef.current;

  /**
   * 一覧の行の右クリック。その行の地物を選択し、地図の右クリックと同じ組み立てと実行を通す。
   *
   * ツールが描きかけを持っている間は選択を変えない。変えると、描きかけを捨てる確認がメニューと
   * 一緒に出て、メニューの［キャンセル］でツールを降りたときに確認だけが残り、操作できなくなる。
   * ダイアログが出ている間は開かない。
   */
  const openLedgerRowMenu = useCallback(
    (featureId: FeatureId, clientX: number, clientY: number): void => {
      if (suspendsContextMenu(focusOwnerRef.current)) return;
      // 右クリックはメニューを開くだけにする。別の地物に下書きがあれば選択を変えず、
      // 確認を重ねない。
      const dirtyFeature = propertyDraftStatus.get();
      if (
        (dirtyFeature === null || dirtyFeature === featureId) &&
        promotesOnContextMenu({ toolDrawing: toolDraftRef.current })
      ) {
        store.getState().setActiveFeature(featureId);
      }
      contextMenuOpenerRef.current?.open({
        clientX,
        clientY,
        hit: { kind: HIT_KIND.FeatureBody, featureId },
        returnFocusToOpener: true,
      });
    },
    [store, propertyDraftStatus],
  );

  // 拡大・縮小の範囲を控え、地図があればすぐ反映する。
  const supplyZoomRange: SupplyZoomRange = useCallback((range) => {
    zoomRangeRef.current = range;
    rendererRef.current?.setZoomRange(range);
  }, []);

  // 背景地図の画像を保持し、再描画を要求する。ルートが変わらず画像だけが届いても、表示を
  // 更新するため。
  const handleBaseMapImageChange = useCallback((image: Uint8Array) => {
    baseMapImageRef.current = image;
    rendererRef.current?.redraw();
  }, []);

  // いまのレンダラーを ref から読む関数。参照は固定する。
  const screenToWorld: ScreenToWorld = useCallback(
    (clientX, clientY) =>
      rendererRef.current?.screenToWorld(clientX, clientY) ?? { lon: clientX, lat: clientY },
    [],
  );
  /** いま描いているカメラと画面の大きさ。地図が無ければ null で、吸着は働かない。 */
  const readCamera = useCallback(
    (): { readonly camera: RenderCameraInput; readonly viewport: Viewport } | null =>
      rendererRef.current?.readCamera() ?? null,
    [],
  );
  // 穴・飛び地の追加で使う吸着の口。
  const snapPorts = useAddSnapPorts(store, readCamera);
  const {
    drawSink,
    knifeDrawSink,
    mergeDrawSink,
    reparentDrawSink,
    ringEditDrawSink,
    drillDrawSink,
    surveyDrawSink,
  } = useToolDrawSinks(rendererRef);

  /**
   * チェックを付けた地物を地図で強調する。ツールを降りても消えないよう、ツールの層とは別の
   * 枠（`drawMarked`）に描く。形は確定済みの描画と同じ `leafShapeAt` で求める。
   */
  // 根と年を App で購読すると、年を動かすたびに App 全体が描き直しになる。だから
  // `store.subscribe` で変化を拾う。
  useEffect(() => {
    const paint = (): void => {
      const s = store.getState();
      rendererRef.current?.drawMarked(
        buildMarkedHighlight(markedDrawInputs(s.domain, s.currentTime, s.ledger.marked)),
      );
    };
    paint();
    let lastDomain = store.getState().domain;
    let lastTime = store.getState().currentTime;
    return store.subscribe((s) => {
      if (s.domain === lastDomain && s.currentTime === lastTime) return;
      const timeMoved = s.currentTime !== lastTime;
      lastDomain = s.domain;
      lastTime = s.currentTime;
      // その年に存在しない地物のチェックを外す。存在しない地物を数えると、表示の件数と、
      // まとめて直せる件数が食い違う。外した件数は、移動の知らせに上書きされないよう後ろへ続ける
      // 文として控え、移動の知らせを通らない再生などのために、ここでも出す。
      if (timeMoved) statusMessageStore.clearMoveTrailers();
      // 年が同じでも、終了や取り消しで地物が存在しなくなればチェックを外す。状態行には操作の結果が
      // 出るので、件数では上書きしない。チェックはストアから読む。描画のときの値では、
      // 別のファイルを開いた直後に前のファイルのチェックを書き戻す。
      const marked = s.ledger.marked;
      if (marked.size > 0) {
        const alive = new Set(featuresAt(s.domain, s.currentTime).map((f) => f.id));
        const kept = [...marked].filter((id) => alive.has(id));
        const dropped = marked.size - kept.length;
        if (dropped > 0) s.setFeatureMarks(kept);
        if (dropped > 0 && timeMoved) {
          const text = APP_STRINGS.markDroppedByTime(dropped);
          noticeAfterRangeClamp(text, s.currentTime);
          statusMessageStore.stageMoveTrailer(moveTrailerKey(s.currentTime), text);
        }
      }
      // 選択中の地物がこの年に存在しなければ、移動の通知に続けて通知する。再生の 1 コマごとには
      // 通知しない。
      if (timeMoved && s.lastTimeChangeSource !== TIME_CHANGE_SOURCE.Playback) {
        const absent = absentSelectionAt(s.domain, s.selection.activeFeature, s.currentTime, calendar);
        if (absent !== null) {
          statusMessageStore.stageMoveTrailer(
            moveTrailerKey(s.currentTime),
            absent.merged === undefined
              ? APP_STRINGS.selectionAbsentAtYear(absent.name, formatTimePoint(s.currentTime))
              : APP_STRINGS.selectionAbsentMerged(
                  absent.merged.name,
                  absent.merged.side,
                  formatTimePoint(s.currentTime),
                  formatTimePoint(absent.merged.at),
                ),
            // 続けて別の地物を選び直したら、もう当てはまらない。
            () => store.getState().activeFeature === s.activeFeature,
          );
        }
      }
      paint();
    });
    // チェックが変わったときは React から、根か年が変わったときは購読から描き直す。
  }, [store, markedFeatures, statusMessageStore, noticeAfterRangeClamp, calendar]);

  // ツールの層へ渡すカメラ操作のインターフェース。ref を通して参照するため参照は固定で、地図の
  // マウント前は何もしない。
  const mapCameraInput: MapCameraInput = useMemo(
    () => ({
      wheel: (clientX, clientY, deltaY, deltaMode) =>
        cameraInputRef.current?.wheel(clientX, clientY, deltaY, deltaMode),
      pointerDown: (e, clientX, clientY) =>
        cameraInputRef.current?.pointerDown(e, clientX, clientY),
      pointerMove: (e, clientX, clientY) =>
        cameraInputRef.current?.pointerMove(e, clientX, clientY),
      pointerUp: (e, clientX, clientY) =>
        cameraInputRef.current?.pointerUp(e, clientX, clientY),
      pointerCancel: (pointerId) => cameraInputRef.current?.pointerCancel(pointerId),
      beginPan: (e, pressClientX, pressClientY) =>
        cameraInputRef.current?.beginPan?.(e, pressClientX, pressClientY),
    }),
    [],
  );

  // ID の採番。追加・分割・編集が同じ 1 つを使い、読み込んだデータの ID とも、互いの
  // ID とも重ならないようにする。
  const sharedMint = useMemo(
    () => createSharedIdMint(() => store.getState().domain),
    [store],
  );
  nextVertexIdRef.current = () => asVertexId(sharedMint('v'));
  nextRingIdRef.current = () => asRingId(sharedMint('r'));

  const hostBootstrap = useMemo(
    () => createAddBootstrap<DomainRoot>(() => store.getState().domain, sharedMint),
    [store, sharedMint],
  );

  const {
    historyRef,
    lastCommittedDomainRef,
    redoPreferenceRef,
    undoFrameLabelsRef,
    refreshUndoRedoEnabled,
    recordCommand,
    recordCommit,
    prepareProjectSettingsChange,
  } = useEditHistory({
    store,
    announceResult,
    announceAfterResult,
    basemapStaging,
    keepRangeClampNotice,
    propertyDraftStatus,
  });

  recordCommitRef.current = recordCommit;

  // 断った理由も、成功と同じ「直前の結果」に出す。
  announceCarryForwardRef.current = ({ from, to, anchorCount, added }): void => {
    const text = added === true ? APP_STRINGS.vertexAddCarriedForward : APP_STRINGS.vertexCarriedForward;
    announceResult(text(formatTimePoint(from), formatTimePoint(to), anchorCount));
  };

  zoomCommandNoticeRef.current = (
    direction: ZoomDirection,
    zoomBefore: number,
    range: ZoomRange,
  ): void => {
    const refusal = zoomLimitRefusal(direction, zoomBefore, range, store.getState().projectSettings);
    if (refusal === null) {
      zoomLimitNoteStore.clear();
      return;
    }
    zoomLimitNoteStore.show(refusal.side, zoomBefore);
    statusMessageStore.failure(refusal.status);
  };

  // ホイールの上下限の知らせ。操作の続きを数える状態を持つので、1 度だけ作る。
  wheelZoomNoticeRef.current ??= createWheelZoomNotice({
    settings: () => store.getState().projectSettings,
    noteStore: zoomLimitNoteStore,
    announce: (status) => statusMessageStoreRef.current?.failure(status),
  });

  announceEditRejectionRef.current = (rejected: RejectedResult): void => {
    statusMessageStore.failure(editRejectionMessage(rejected));
  };

  dragYearHostRef.current = {
    pressBegan: () => {
      if (stopPlaybackRef.current?.() === true) {
        statusMessageStore.notice(APP_STRINGS.dragStoppedPlayback);
      }
    },
    timeMoveRefused: (source) => {
      // 引いている最中に再生を始めた（Space・ボタン）。最初の 1 コマで止める。
      if (source === TIME_CHANGE_SOURCE.Playback && stopPlaybackRef.current?.() === true) {
        statusMessageStore.notice(APP_STRINGS.dragStoppedPlayback);
        return;
      }
      statusMessageStore.refusalKeepingAction(APP_STRINGS.dragHoldsTime);
    },
    cancelled: (cause, time) => {
      // ストアへの書き込みの途中で呼ばれ、結果の文（「元に戻しました」など）はこの後に出る。
      // 上書きされないよう、いまの処理が終わってから後ろへ続ける。
      const sayAfterResult = (text: string): void => {
        const before = statusMessageStore.get();
        queueMicrotask(() => {
          const now = statusMessageStore.get();
          if (now === null || now === before) {
            statusMessageStore.notice(text);
            return;
          }
          const lead = now.text.endsWith(SENTENCE_END) ? now.text : `${now.text}${SENTENCE_END}`;
          statusMessageStore.notice(`${lead}${text}`);
        });
      };
      switch (cause) {
        case DRAG_CANCEL_CAUSE.Time:
          sayAfterResult(APP_STRINGS.dragCancelledByRange(formatTimePoint(time)));
          return;
        case DRAG_CANCEL_CAUSE.Project:
          // 読み込みは反映の直後に状態行を消すので、描画の後で言う。
          dragCancelledByLoadRef.current = true;
          return;
        case DRAG_CANCEL_CAUSE.LoadStarted:
          // いま言い、反映まで進むと状態行が消えるので、もう一度言う。
          statusMessageStore.notice(APP_STRINGS.dragCancelledByLoadStart);
          dragCancelledByLoadRef.current = true;
          return;
        case DRAG_CANCEL_CAUSE.Document:
          sayAfterResult(APP_STRINGS.dragCancelledByDocument);
          return;
        case DRAG_CANCEL_CAUSE.Board:
          statusMessageStore.notice(APP_STRINGS.dragCancelledByBoard);
          return;
        case DRAG_CANCEL_CAUSE.WindowLeft:
          statusMessageStore.notice(APP_STRINGS.dragCancelledByWindowLeft);
          return;
        case DRAG_CANCEL_CAUSE.LostRelease:
          statusMessageStore.notice(APP_STRINGS.dragCancelledByLostRelease);
          return;
      }
    },
  };
  announceEdgeAddUnmovedRef.current = (ownerIsLine: boolean): void => {
    // 線の辺には「隣の地物の中へは引けない」の話が無い。
    statusMessageStore.failure(ownerIsLine ? APP_STRINGS.edgeAddNotPlacedLine : APP_STRINGS.edgeAddNotPlaced);
  };
  announceAggregateMoveBlockedRef.current = (block: AggregateMoveBlock): void => {
    statusMessageStore.failure(
      block === AGGREGATE_MOVE_BLOCK.NoLeaves
        ? APP_STRINGS.moveAggregateNoLeaves
        : APP_STRINGS.moveAggregateAllFixed,
    );
  };
  announceAggregateMovedRef.current = (plan, carried): void => {
    announceResult(editCommitNote(directAggregateMoveResult(plan), carried));
  };
  announceEditRefusalRef.current = (reason: EditRefusalKind): void => {
    statusMessageStore.failure(
      reason === EDIT_REFUSAL.LongDrag
        ? APP_STRINGS.editRefusedLongDrag
        : APP_STRINGS.editRefusedOutsideWorld,
    );
  };

  // ドラッグの確定が重なりで止まったら、ほかのツールと同じ画面を出す。適用する関数は、
  // 止まった提案に結び付いている。確定したら、動かした地物を選び直す。
  openEditConflictRef.current = (pending, binding, proposal): void => {
    const fid = proposal.snapshot.feature?.id;
    // 確定前の根。このパネルが出ている間は変わらない。
    const before = store.getState().domain;
    const aggregateMove =
      fid === undefined ? undefined : aggregateMoveAt(before, proposal.anchorTime, fid);
    setConflictState(editConflictPending({
      pending,
      applyResolutionsWithProgress: binding.applyResolutionsWithProgressFor(proposal),
      // 無いと、断られた選び方を覚えて出す案内が、移動の場面で出ない。
      captureCurrent: captureCurrentFor(store),
      anchorTime: proposal.anchorTime,
      featureId: fid,
      // 動いた頂点は新しい ID になるので、選択中の頂点も付け替える。
      vertexRenamesIn: (after) => committedVertexRenames(after, proposal),
      movedVertexRenames: proposal.snapshot.movedVertexRenames,
      resolvedNote: (after, done) =>
        editCommitNote(
          aggregateMove === undefined
            ? null
            : resolvedAggregateMoveResult(
                aggregateMoveTrial(before, proposal),
                after,
                proposal.anchorTime,
                aggregateMove.plan,
              ),
          resolvedVertexCarryForward(before, after, proposal),
        ) || done,
    }));
  };

  const askBeforeDraftOwnerVanishes = useMemo(
    () => createDraftVanishGuard({ store, propertyDraftStatus, statusMessageStore, calendar }),
    [store, propertyDraftStatus, statusMessageStore, calendar],
  );
  /** 重なりの無い確定を、入力している地物が居なくなるなら記録の前に止める。 */
  const askBeforeToolCommit = useCallback(
    (result: ProcessResult<DomainRoot>, commit: () => void): boolean =>
      result.status === PROCESS_STATUS.Committed && askBeforeDraftOwnerVanishes(result.state, () => {
        const before = store.getState().domain;
        commit();
        return store.getState().domain !== before;
      }),
    [store, askBeforeDraftOwnerVanishes],
  );
  useUndoRedoCommands({
    askBeforeDraftOwnerVanishes,
    historyRef,
    lastCommittedDomainRef,
    store,
    refreshUndoRedoEnabled,
    restoreRemovedSurveyLine,
    undoToolPoint,
    hasToolPointUndo,
    undoFrameLabelsRef,
    keepRangeClampNotice,
    statusMessageStore,
    redoPreferenceRef,
    surveyRestoreActionRef,
    registry,
  });

  const requestShellLock = useCallback((locked: boolean): void => {
    const owner = propertyDraftStatus.get();
    const onChanged = () => statusMessageStore.failure(PROPERTY_STRINGS.draftDiscardChangedContext);
    setShellLocked(store, locked, {
      onChanged,
      askBeforeClose: (proceed, validate) => {
        if (owner === null) { proceed(); return; }
        // 打ちかけがあると報告されたのに確認できない場合も、黙って閉じない。
        if (!propertyDraftStatus.askBeforeChange(owner, proceed, {
          keepDraftIfRefused: true, validateBeforeDiscard: validate,
        })) onChanged();
      },
    });
  }, [store, propertyDraftStatus, statusMessageStore]);
  useViewCommands({
    registry,
    store,
    onSetLocked: requestShellLock,
    fitCameraToAllRef,
    zoomMapRef,
  });

  // 頂点の削除を確定する処理。頂点を削除すると凹みが埋まって形状が広がることがあるため、ほかの
  // 形状編集と同じく、影響範囲にあるより新しい年の重なりまで調べる。
  const vertexDeleteBinding = useMemo(
    () =>
      createVertexDeleteBinding({
        getRoot: () => store.getState().domain,
        // 無いと、頂点の削除で出た重なりを解決できない。
        nextVertexId: () => asVertexId(sharedMint('v')),
        nextRingId: () => asRingId(sharedMint('r')),
      }),
    [store, sharedMint],
  );

  // 確認を待っている地物の削除。Delete キー・右クリック・右サイドバーのどの経路も、同じ
  // `DeleteConfirmDialog` を通す。
  const [pendingDelete, setPendingDelete] = useState<PendingFeatureDelete | null>(null);
  /** 影響の集計は下で定義するので、ref で参照する。 */
  const resolveDeleteImpactRef = useRef<((featureId: FeatureId) => DeleteImpactView) | null>(
    null,
  );

  /** いまの年の地物の名前。存在しなければ null、名前が無ければ ID。 */
  const featureNameOf = useCallback(
    (featureId: FeatureId): string | null => {
      const s = store.getState();
      const feature = featureByIdAt(s.domain, s.currentTime, featureId);
      return feature !== undefined ? featureDisplayName(feature) : null;
    },
    [store],
  );

  /** この 2 つの入口だけ、確定で右サイドバーの入力を失うかを先に見る。 */
  const commitWithPropertyDraftCheck = useCallback((
    command: Command<DomainRoot> & Partial<Pick<DeleteFeatureCommand, 'allYearsDeleteTarget'>>,
    at: TimePoint,
    onCommitted: () => void,
    closeBeforeAsking?: () => void,
  ): void => {
    const before = store.getState();
    if (before.refuseEditDuringLoad()) return;
    const owner = propertyDraftStatus.get();
    let prepared: Command<DomainRoot> | undefined;
    let ran = false;
    const onChanged = () => statusMessageStore.failure(PROPERTY_STRINGS.draftDiscardChangedContext);
    const commit = (): boolean => {
      if (ran) return false;
      ran = true;
      // コマンドは確認を開いた時点の記録に対するもの。その間に記録が変わっていたら適用しない。
      if (!deferredIntentStillCurrent(before, store.getState(), onChanged, calendar)) return false;
      if (!recordCommand(command, undefined, at, at, prepared)) return false;
      onCommitted();
      if (command.allYearsDeleteTarget !== undefined) {
        const completed = store.getState();
        const message = statusMessageStore.get();
        if (message !== null) {
          deleteResultRef.current = {
            targetId: command.allYearsDeleteTarget, domain: completed.domain, time: completed.currentTime, message,
          };
        }
      }
      return true;
    };
    if (owner !== null) {
      const existing = featureByIdAt(before.domain, before.currentTime, owner);
      const intervalAnchor = propertyDraftStatus.intervalAnchor();
      // 不在年にも存続期間の入力先となる錨があり、全期間削除で失われることがある。
      if (existing !== undefined || intervalAnchor !== null) {
        prepared = maybeComposeAutoRecolor(command, before.domain, at);
        const after = prepared.execute(before.domain).state;
        const next = featureByIdAt(after, before.currentTime, owner);
        const beforeSeries = resolveGoverningSeries(before.domain, owner, before.currentTime, calendar);
        const afterSeries = resolveGoverningSeries(after, owner, before.currentTime, calendar);
        const losesInterval = intervalAnchor !== null &&
          !afterSeries?.series.entries.some((entry) => entry.anchor.id === intervalAnchor);
        const losesVisibleValues = existing !== undefined && (next === undefined ||
          !propertyValuesEqual(valuesFromFeature(existing), valuesFromFeature(next)) ||
          (beforeSeries?.recordedAnchorId ?? null) !== (afterSeries?.recordedAnchorId ?? null));
        const losesAbsentTarget = existing === undefined && intervalAnchor !== null &&
          (propertyDraftStatus.readSettingsDraftProbe()?.wouldLose(next ?? null, afterSeries?.series ?? null, before.currentTime) ?? false);
        if (losesInterval || losesVisibleValues || losesAbsentTarget) {
          // 断られた確定のために入力を捨てさせない。
          if (propertyDraftStatus.askBeforeChange(owner, commit, { keepDraftIfRefused: true })) {
            closeBeforeAsking?.();
            return;
          }
        }
      }
    }
    commit();
  }, [store, propertyDraftStatus, calendar, statusMessageStore, recordCommand]);

  /** 確認が済んだ削除を、1 回の取り消しの単位として記録する。対象がもう無ければ何もしない。 */
  const commitFeatureDelete = useCallback(
    (featureId: FeatureId): void => {
      const before = store.getState();
      if (before.refuseEditDuringLoad()) return;
      const name = featureNameOf(featureId);
      // 壊れた記録では構築が投げることがある。形を無くす確定と同じ断りを状態行に出す。
      const built = tryCreateDeleteFeatureCommandForRoot(before.domain, featureId);
      if (built.kind === 'absent') return;
      if (built.kind === 'refused') {
        statusMessageStore.failure(built.message);
        return;
      }
      const command = built.command;
      const proceed = (): void => {
        commitWithPropertyDraftCheck(command, before.currentTime, () => {
          statusMessageStore.success(RESULT_STRINGS.deleted(name));
        });
      };
      // 削除する地物を対象にしているツールだけに聞く。承認後も下書きは確定まで残す。
      if (deleteWouldLoseHeldDrawing(before, featureId, command, endHereDrawingTarget.current, readProjectDrawing(store))) {
        before.runAfterDraftSettled(() => {
          // コマンドは頼まれた時点の記録に対するもの。ツールの確認を待つ間に記録が変わっていたら
          // 適用しない。
          if (deferredIntentStillCurrent(before, store.getState(),
            () => statusMessageStore.failure(PROPERTY_STRINGS.draftDiscardChangedContext), calendar)) proceed();
        }, true, 'action', true);
      } else proceed();
    },
    [store, calendar, commitWithPropertyDraftCheck, featureNameOf, statusMessageStore],
  );

  /**
   * 確認を待っている頂点の削除。残りの頂点では形が成り立たなくなると、地物ごと消えるので確認を
   * 出す。
   */
  const [pendingVertexDelete, setPendingVertexDelete] = useState<PendingVertexDelete | null>(null);

  const runDeleteFunnel = useCallback(
    (selection: EditDeleteSelection): void => {
      runEditDelete<DomainRoot>(selection, {
        getRoot: () => store.getState().domain,
        getTime: () => store.getState().currentTime,
        startProcess: (proposal, onFinished) => startEditProcess(vertexDeleteBinding, proposal, onFinished),
        recordCommit: (result, preference) => {
          const commit = () => { recordCommit(result, preference, store.getState().currentTime); };
          // 形として成り立たず地物が居なくなる削除は、その地物に入力があれば記録の前に聞く。
          if (!askBeforeToolCommit(result, commit)) commit();
        },
        openConflict: (result, proposal, preference, clearVertexOwner, carriedIn) => {
          if (result.status !== PROCESS_STATUS.ConflictsPending) return;
          setConflictState({
            pending: result,
            applyResolutionsWithProgress: vertexDeleteBinding.applyResolutionsWithProgressFor(proposal),
            captureCurrent: captureCurrentFor(store),
            pausedTool: false,
            drawnShape: false,
            // 止まった時点の年を控える。確定するときの年ではなく、提案と同じ年で配色し直すため。
            anchorTime: store.getState().currentTime,
            ...(preference !== undefined ? { preference } : {}),
            // 頂点だけが消えて地物が残るときは、確定で選択を外す持ち主を控える。
            ...(clearVertexOwner !== undefined ? { clearVertexOwner } : {}),
            // より新しい年の記録にも効く削除は、確定の文の前に、どの年まで効いたかを添える。
            resolvedNote: (after, done) => {
              const carried = carriedIn?.(after);
              return carried === undefined
                ? done
                : APP_STRINGS.vertexDeleteCarriedForwardSentence(
                    formatTimePoint(carried.from),
                    formatTimePoint(carried.to),
                    carried.anchorCount,
                  );
            },
          });
        },
        clearVertexSelection: (featureId) =>
          store.getState().replaceVertexSelection(featureId, []),
        deleteFeatureAllAnchors: (featureId) => {
          // 確認を出す前に、対象があるかを確かめる。無ければ確認も出さない。
          const built = tryCreateDeleteFeatureCommandForRoot(store.getState().domain, featureId);
          if (built.kind === 'absent') return;
          if (built.kind === 'refused') {
            statusMessageStore.failure(built.message);
            return;
          }
          const command = built.command;
          const view = resolveDeleteImpactRef.current?.(featureId);
          if (view === undefined) return;
          const before = store.getState();
          const drawing = readProjectDrawing(store);
          const draft = propertyDraftStatus.readReplacementDraft();
          const onChanged = () => statusMessageStore.failure(PROPERTY_STRINGS.draftDiscardChangedContext);
          const held = endHereDrawingTarget.current;
          const heldDrawing = deleteWouldLoseHeldDrawing(before, featureId, command, held, drawing);
          setPendingDelete({ featureId, name: featureNameOf(featureId), view, approve: () => {
            if (!heldDrawing) {
              commitFeatureDelete(featureId);
              return;
            }
            if (!deferredIntentStillCurrent(before, store.getState(), onChanged, calendar)) return;
            if (drawingReplacedWhileWaiting(drawing, readProjectDrawing(store)) ||
                propertyDraftStatus.readReplacementDraft() !== draft) {
              onChanged();
              return;
            }
            commitFeatureDelete(featureId);
          } });
        },
        // 頂点の削除が穴・飛び地の検査で断られたら、理由を状態行へ出す。
        onRejected: (rejected) => announceEditRejectionRef.current?.(rejected),
        // より新しい年の錨にも効いた削除は、どの年まで効いたかを知らせる。
        onCarriedForward: (carried) =>
          announceResult(
            APP_STRINGS.vertexDeleteCarriedForward(
              formatTimePoint(carried.from),
              formatTimePoint(carried.to),
              carried.anchorCount,
            ),
          ),
      });
    },
    [store, recordCommit, askBeforeToolCommit, startEditProcess, vertexDeleteBinding, featureNameOf, commitFeatureDelete, propertyDraftStatus, calendar, statusMessageStore, announceResult],
  );

  /**
   * 削除の入口（Delete キー・編集メニュー・右クリック）。頂点を選んでいるときは確認を挟む。
   * 地物だけのときは、`deleteFeatureAllAnchors` が影響の一覧を出すので、そのまま渡す。
   */
  const requestDelete = useCallback(
    (selection: EditDeleteSelection): void => {
      // 確認の板を出してから読み込みが終わると、新しい書類へ効く。板を出す前に断る。
      if (store.getState().refuseEditDuringLoad()) return;
      // 年を動かしても選択は保つので、この年に存在しない地物を選んでいることがある。
      // そのときは理由を言って止める。頂点の選択は年を動かすと外れるので、頂点の削除は通す。
      if (!isVertexDeleteSelection(selection)) {
        const s = store.getState();
        const absent = absentSelectionAt(s.domain, selection.activeFeature, s.currentTime, calendar);
        if (absent !== null) {
          statusMessageStore.failure(
            APP_STRINGS.deleteRefusedAbsent(absent.name, formatTimePoint(s.currentTime)),
          );
          return;
        }
      }
      if (isVertexDeleteSelection(selection)) {
        const plan = buildVertexDeletePlan(
          { getRoot: () => store.getState().domain, getTime: () => store.getState().currentTime },
          { ownerFeatureId: selection.vertexOwner, vertexIds: selection.vertexIds },
        );
        if (plan === null) return;
        if (plan.kind === 'refused') {
          // 3 つ以上の面情報が集まる点は消さない（仮決定 28）。確認の板を出す前に理由を言う。
          statusMessageStore.failure(plan.message);
          return;
        }
        const s = store.getState();
        setPendingVertexDelete({
          selection,
          at: s.currentTime,
          wholeFeature: plan.kind === 'delete-feature',
          shapeKept: plan.kind === 'survive' && plan.shapeKept,
          reappearsAt:
            plan.kind === 'delete-feature'
              ? reappearsAfterSliceDelete(s.domain, plan.featureId, s.currentTime, calendar)
              : null,
          emptiedNotice:
            plan.kind === 'delete-feature'
              ? sliceDeleteEmptiedNotice(s.domain, plan.featureId, s.currentTime, calendar)
              : [],
        });
        return;
      }
      runDeleteFunnel(selection);
    },
    [runDeleteFunnel, store, statusMessageStore, calendar],
  );

  useEffect(() => {
    const deleteSelected = (): void => {
      requestDelete(store.getState().selection);
    };
    registry.register(COMMAND_ID.EditDelete, {
      run: deleteSelected,
      guideHint: () => isVertexDeleteSelection(store.getState().selection)
        ? CONTEXT_MENU_ITEM_MESSAGES.deleteVertex
        : undefined,
      onRefused: reportViewOnlyRefusal,
      canRun: () => {
        const sel = store.getState().selection;
        return isVertexDeleteSelection(sel) || sel.activeFeature !== null;
      },
    });
    return () => {
      registry.unregister(COMMAND_ID.EditDelete);
    };
  }, [registry, store, requestDelete, reportViewOnlyRefusal]);

  const {
    runUnshareIntent,
    armEditTool,
    armEditToolOn,
    focusPropertyTab,
    anchorExistsAt,
    composeContextMenuFor,
  } = useContextMenuActions({
    store,
    vertexDeleteBinding,
    recordCommand,
    sidebarFocusStore,
    calendar,
  });

  // 集約地物の全部の下位領域にチェックを付ける。
  const markSubtreeOf = useCallback(
    (featureId: FeatureId): void => {
      const s = store.getState();
      // 孫まで広げる。1 段だけでは、下位領域の集約地物にチェックが付くだけになる。
      const leaves = leafDescendantIds(buildForest(featuresAt(s.domain, s.currentTime)), featureId);
      if (leaves.length === 0) {
        statusMessageStore.failure(APP_STRINGS.markSubtreeEmpty);
        return;
      }
      s.setFeatureMarks(leaves);
      statusMessageStore.success(APP_STRINGS.markSubtreeDone(leaves.length));
    },
    [store, statusMessageStore],
  );

  const reparentRecordPreviewOf = useCallback(
    (before: DomainRoot, trial: ReparentTrial<DomainRoot>) => affiliationRecordPresentation(before,trial,calendar),
    [calendar],
  );
  const reparentAnchorTime=useCallback(()=>store.getState().currentTime,[store]);
  const {
    parentAbsenceNoticeOf,
    mergeParentAbsenceNoticeOf,
    mergeDirectDomainPreviewOf,
    mergeEmptiedNoticeOf,
    carveEndNoticeOf,
    mergeLaterNoticeOf,
    mergeAbsenceCrossingNoticeOf,
    mergeEndWithChildrenNoticeOf,
    reparentCarryNoticeOf,
    reparentEmptiedNoticeOf,
    reparentAbsenceCrossingNoticeOf,
    reparentCycleNoticeOf,
    reusedDirectDomainNameOf,
    reusedDirectDomainNamesOf,
    recordedNameOf,
  } = useToolPreviewNotices(store, calendar);

  /**
   * チェックを付けた地物の所属をまとめて変える。所属変更のツールを選ぶだけで、対象はツールが
   * チェックから引き継ぐ。
   */
  const reparentMarked = useCallback(
    (featureIds: ReadonlySet<FeatureId>): void => {
      store.getState().setFeatureMarks(featureIds);
      armEditTool(TOOL_ID.EditReparent);
    },
    [store, armEditTool],
  );

  const { bulkKindTargets, setBulkKindTargets, openBulkKindLabel, commitBulkKindLabel } =
    useBulkKindLabelCommands(store, commitWithPropertyDraftCheck, statusMessageStore);

  const {
    anchorStartEditStore,
    requestRailAnchorStartEdit,
    pendingRailAnchorDelete,
    setPendingRailAnchorDelete,
    requestRailAnchorDelete,
    pendingEndHere,
    setPendingEndHere,
    endFeatureHere,
    requestRailEndAtAnchor,
    railEndAtAnchorRefusal,
  } = useEndHere({
    store,
    calendar,
    statusMessageStore,
    anchorIntervalDispatchRef,
    operationResultRef,
    focusPropertyTab,
    propertyDraftStatus,
    endHereDrawingTarget,
  });

  /**
   * 右サイドバーの親の欄と、単体の右クリックから、所属変更のツールへ入る要求。どの地物を対象に、
   * どの選び方で開くかだけを渡し、手順はツールと同じものを使う。
   */
  const [reparentOpenRequest, setReparentOpenRequest] = useState<{
    readonly nonce: number;
    readonly choice: ReparentChoice | null;
    readonly featureId: FeatureId;
  } | null>(null);
  const reparentOpenNonceRef = useRef(0);

  /**
   * 「すべての年から削除」の前に見せる影響の一覧。確定と同じコマンドの結果から数える。
   * 全部の錨を調べるので、押したときに 1 度だけ呼ぶ。
   */
  const resolveDeleteImpactFor = useCallback(
    (featureId: FeatureId): DeleteImpactView => {
      const s = store.getState();
      return buildDeleteImpactView({
        ...forecastDeleteForRoot(s.domain, featureId),
        targetName: featureNameOf(featureId) ?? idToString(featureId),
        nameOf: (id) => {
          const feature = featureByIdAt(s.domain, s.currentTime, id);
          return feature !== undefined ? featureDisplayName(feature) : recordedNameOf(id) ?? null;
        },
      });
    },
    [store, featureNameOf, recordedNameOf],
  );
  // 上の漏斗から呼べるようにする（宣言の順を入れ替えずに済ませる）。
  resolveDeleteImpactRef.current = resolveDeleteImpactFor;

  /** メニューや右サイドバーから選択やツールを変える前に、両方の確認を済ませる。 */
  const selectMenuFeature = useCallback((featureId: FeatureId, tool?: ToolId, reparentChoice: ReparentChoice | null = null): void => {
    const before = store.getState();
    if (before.refuseEditDuringLoad()) return;
    const dirtyFeature = propertyDraftStatus.get();
    const select = (discardApproved = false): void => {
      if (tool !== undefined) {
        armEditToolOn(tool, featureId, discardApproved, tool === TOOL_ID.EditReparent ? () => {
          // 単体の右クリックは、一覧のチェックとは別に、その地物だけを対象にする。確認を通って
          // 実際にツールを選んだ所から、要求を渡す。
          reparentOpenNonceRef.current += 1;
          setReparentOpenRequest({ nonce: reparentOpenNonceRef.current, choice: reparentChoice, featureId });
        } : undefined);
      } else {
        store.getState().setActiveFeature(featureId);
        focusPropertyTab();
      }
    };
    if (dirtyFeature === null || dirtyFeature === featureId) {
      select();
      return;
    }
    const drawing = readProjectDrawing(store);
    const onChanged = () => statusMessageStore.failure(PROPERTY_STRINGS.draftDiscardChangedContext);
    const held = activeHeldDrawingTarget(endHereDrawingTarget.current, before.activeTool)?.id;
    const baseline = isAddTool(before.activeTool) ? readAddDrawingSelectionBaseline(store) : undefined;
    const losesDrawing = drawing !== null && (tool !== undefined ||
      selectionDisplacesDrawing(baseline ?? before.activeFeature, featureId, held));
    const validate = (): boolean =>
      deferredIntentStillCurrent(before, store.getState(), onChanged, calendar);
    // 確認が出ずに同期で続いたなら、破棄の確認は要らなかった。承認が無いことを理由に止めない。
    let synchronous = false;
    const askProperty = (_description?: string, discardApproved?: () => void): void => {
      if (!validate()) return;
      const held = !synchronous;
      const commit = (): boolean => {
        if (!validate()) return false;
        if (losesDrawing && held && discardApproved === undefined) { onChanged(); return false; }
        discardApproved?.();
        select(losesDrawing);
        return true;
      };
      if (!propertyDraftStatus.askBeforeChange(dirtyFeature, commit, { keepDraftIfRefused: true })) commit();
    };
    if (losesDrawing) {
      synchronous = true;
      // 確認の理由は、押した項目で起きることに合わせる（ツールが替わるか、選択する地物だけが
      // 替わるか）。
      before.runAfterDraftSettled(askProperty, true, tool === undefined ? 'select' : 'tool', true);
      synchronous = false;
    } else askProperty();
  }, [store, propertyDraftStatus, calendar, statusMessageStore, focusPropertyTab, armEditToolOn]);

  const enterReparentFor = useCallback(
    (featureId: FeatureId, choice: ReparentChoice): void => {
      // 右クリックと同じく、実際にツールを選んだ後で要求を渡す。一覧のチェックは外さない。
      selectMenuFeature(featureId, TOOL_ID.EditReparent, choice);
    },
    [selectMenuFeature],
  );

  const onSelectMenuItem = useCallback(
    (itemKind: MenuItemKind, model: ContextMenuModel): void => {
      launchMenuItem(itemKind, model, {
        getRoot: () => store.getState().domain,
        getTime: () => store.getState().currentTime,
        deleteFeature: (featureId) =>
          requestDelete({ activeFeature: featureId, vertexOwner: null, vertexIds: new Set<VertexId>() }),
        deleteVertices: (ownerFeatureId, vertexIds) =>
          requestDelete({ activeFeature: null, vertexOwner: ownerFeatureId, vertexIds }),
        openProperties: (featureId) => selectMenuFeature(featureId),
        createAnchorHere: requestCreateAnchorHere,
        armEditTool: (tool, featureId) => selectMenuFeature(featureId, tool),
        unshare: (vertexIds, ownerFeatureId) => runUnshareIntent(vertexIds, ownerFeatureId),
        // 保存されない表示の指定なので、閲覧だけのときも使える。
        hideFeature: (featureId) => store.getState().setFeatureHidden(featureId, true),
        // 上と同じく、保存されない表示の指定。
        setFeatureEmphasized: (featureId, emphasized) =>
          store.getState().setFeatureEmphasized(featureId, emphasized),
        setFeatureMarked: (featureId) => store.getState().toggleFeatureMark(featureId),
        markSubtree: markSubtreeOf,
        reparentMarked,
        bulkKindLabel: openBulkKindLabel,
        endHere: endFeatureHere,
      });
    },
    [
      store,
      requestDelete,
      selectMenuFeature,
      runUnshareIntent,
      markSubtreeOf,
      reparentMarked,
      openBulkKindLabel,
      endFeatureHere,
    ],
  );

  // Escape と編集メニューの［選択解除］。選んだものを 1 段ずつ外し、最初の案内も閉じる。
  useDeselectCommand({ registry, store, statusMessageStore, propertyDraftStatus, toolDraftRef, closeGuideRef });

  // コマンドを経由せずにルートが入れ替わった場合（読み込み・新規・ドロップ）、取り消しの履歴を作り
  // 直す。以前の文書の履歴は新しい文書には当てはまらない。
  useEffect(() => {
    return store.subscribe((s) => {
      if (s.domain === lastCommittedDomainRef.current) return;
      lastCommittedDomainRef.current = s.domain;
      // 上限は、読み込みで変わった設定の値を読む。
      historyRef.current = createHistory(s.domain, s.appSettings.undoStackSize);
      refreshUndoRedoEnabled();
      // 止まっている重なりの解決も閉じる。前の文書の提案に結び付いているので、残すと新しい文書へ
      // 適用できてしまう。
      setConflictState(null);
      // 確認ダイアログも閉じる。前の文書の ID を持っているので、残すと、新しい文書の同じ
      // ID の地物を消せてしまう。ドロップはダイアログが出ていても効く。
      setPendingDelete(null);
      setPendingVertexDelete(null);
      setPendingRailAnchorDelete(null);
      setPendingEndHere(null);
      setBulkKindTargets(null);
    });
  }, [store, refreshUndoRedoEnabled]);

  // 取り消しの上限の設定が変わったら、いまの履歴にもすぐ当てる。履歴が空になりうるので、
  // メニューの可否も更新する。
  useEffect(() => {
    let prevUndoStackSize = store.getState().appSettings.undoStackSize;
    return store.subscribe((s) => {
      const next = s.appSettings.undoStackSize;
      if (next === prevUndoStackSize) return;
      prevUndoStackSize = next;
      historyRef.current = historyWithLimit(historyRef.current, next);
      refreshUndoRedoEnabled();
    });
  }, [store, refreshUndoRedoEnabled]);

  const {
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
  } = useToolHost({
    store,
    sharedMint,
    recordCommit,
    calendar,
    announceResult,
    announceAfterResult,
    readCamera,
    startEditProcess,
  });
  /** 最後の外周を削除して地物が居なくなるときも、その地物に入力があれば記録の前に聞く。 */
  const commitRingEdit = useCallback<typeof onRingEditCommitted>((result, snapshot, endsJoined) => {
    const commit = () => { onRingEditCommitted(result, snapshot, endsJoined); };
    if (!askBeforeToolCommit(result, commit)) commit();
  }, [askBeforeToolCommit, onRingEditCommitted]);

  // 止まっている重なりの解決。確定すると 1 回の取り消しの単位として記録し、止まったツールを使える
  // 状態へ戻す。取り消すと、ツールは点や対象を保ったまま確定の前へ戻る。
  const [conflictState, setConflictState] = useState<ConflictPending | null>(null);
  // 重なりの画面で止まっている確定も、終了や文書の入れ替えの確認の対象に入れる。ツールの側の
  // `asksOnToolSwitch` などへ足すと、適用の直後の選択の移動で、捨てる確認や「捨てました」がまた
  // 出る。描いた形の無い変更は、描きかけとして扱わない。
  useProjectDrawing(store, () => conflictState?.drawnShape === true ? conflictState.pending : null);
  usePausedChange(store, () => conflictState?.drawnShape === false ? conflictState.pending : null);

  const {
    popoverOpenChange,
    helpModalOpen,
    fileModalOpen,
    openToolModals,
    contextMenuOpen,
    addDrawing,
    knifeDrawing,
    mergeDrawing,
    reparentDrawing,
    ringEditDrawing,
    drillDrawing,
    surveyDrafting,
    openPopovers,
    knifeHasUndoPoint,
    ringHasUndoPoint,
    drillHasUndoPoint,
    toolHoldsDraftRef,
    toolModalChange,
    setAddDrawing,
    onKnifeDrawingChange,
    setKnifeHasUndoPoint,
    onToolDraftHeldChange,
    setMergeDrawing,
    setReparentDrawing,
    onRingDrawingChange,
    setRingHasUndoPoint,
    onDrillDrawingChange,
    setDrillHasUndoPoint,
    setContextMenuOpen,
    setFileModalOpen,
    setHelpModalOpen,
    setSurveyDrafting,
  } = useKeyboardHolders(endHereDrawingTarget);
  /**
   * 常設の欄の中身は、同じ要素を保つ。`PersistentOptionSlot` は要素が変わると登録し直すので、
   * 描画のたびに作るとオプションバーが毎回組み直しになる。
   */
  const depthSlotNode = useMemo(
    () => (
      <DepthOptions<DomainRoot> store={store} onOpenChange={popoverOpenChange('depth')}>
        <GlobalDepthPanel store={store} />
      </DepthOptions>
    ),
    [store, popoverOpenChange],
  );
  const gridSlotNode = useMemo(() => <GridToggleControl store={store} />, [store]);
  const surveySlotNode = useMemo(
    () => (
      <SurveyMeasurementPanel
        store={store}
        onCoordsOpenChange={popoverOpenChange('survey-coords')}
      />
    ),
    [store, popoverOpenChange],
  );

  const {
    blockingDialogOpen,
    modalOwnsKeyboard,
    focusOwner,
    shortcutsSuspended,
    toolHoldsUndoPoint,
    alwaysAllowedShortcuts,
    editablePassthroughBlocked,
    onSuspendedShortcut,
    onSliderShortcut,
    setMenuBarOpen,
    setRailMenuOpen,
    boardHoldsInput,
  } = useKeyboardOwnership({
    conflictState,
    toolPointUndoAvailable,
    helpModalOpen,
    fileModalOpen,
    openToolModals,
    contextMenuOpen,
    jumpOpen,
    addDrawing,
    knifeDrawing,
    mergeDrawing,
    reparentDrawing,
    ringEditDrawing,
    drillDrawing,
    surveyDrafting,
    openPopovers,
    mapReady,
    knifeHasUndoPoint,
    ringHasUndoPoint,
    drillHasUndoPoint,
    focusOwnerRef,
    draftingToolsRef,
    statusMessageStore,
    toolDraftRef,
    boardOpenedRef,
  });

  const {
    onAddConflicts,
    onKnifeConflicts,
    onMergeConflicts,
    onReparentConflicts,
    onRingEditConflicts,
    onDrillConflicts,
    shapesFor,
    onConflictCommitted,
    goneByResolution,
    onConflictCancel,
  } = useConflictHandlers({
    store,
    setConflictState,
    conflictState,
    hostBootstrap,
    knifeBootstrap,
    mergeBootstrap,
    reparentBootstrap,
    ringEditBootstrap,
    drillBootstrap,
    historyRef,
    recordAddCommit,
    recordCommit,
    undoFrameLabelsRef,
    statusMessageStoreRef,
    askBeforeDraftOwnerVanishes,
  });

  const { detailPanels, setDetailPanels, onOpenDetail, detailFeatureLookup } = useDetailPanels(store);
  const detailValuesOf = useMemo(() => createDetailValuesReader(store.getState, calendar), [store, calendar]);

  const {
    describeAbsentTarget,
    requestCreateAnchorHere,
    propertyEditDispatch,
    createdAnchorSelection,
    createAnchorRefusalFor,
  } = usePropertyEditDispatch({
    store,
    sharedMint,
    calendar,
    recordCommit,
    anchorExistsAt,
    statusMessageStore,
    propertyDraftStatus,
    recordCommand,
    registry,
    heldDrawingTarget: endHereDrawingTarget,
    operationResultRef,
  });

  // 「地物を検索」（Ctrl+F）は、地物一覧へ移り、絞り込みの欄にフォーカスを入れる。
  useEffect(() => {
    registry.register(COMMAND_ID.ToolsSearch, {
      run: () => {
        sidebarFocusStore.focus(SIDEBAR_SECTION.List);
        ledgerFilterFocusStore.focus();
      },
    });
    registry.register(COMMAND_ID.ToolsJump, { run: () => setJumpOpen(true) });
    // 一覧の改名を、キーボードとメニューから始める。一覧のその場の編集と同じ経路を通す。
    registry.register(COMMAND_ID.ListRename, {
      run: () => {
        ledgerCommandStore.send(LEDGER_COMMAND.Rename);
      },
      onRefused: reportViewOnlyRefusal,
      canRun: () => store.getState().activeFeature !== null,
    });
    return () => {
      registry.unregister(COMMAND_ID.ToolsSearch);
      registry.unregister(COMMAND_ID.ToolsJump);
      registry.unregister(COMMAND_ID.ListRename);
    };
  }, [registry, store, sidebarFocusStore, ledgerFilterFocusStore, ledgerCommandStore, reportViewOnlyRefusal]);

  const propertyDeleteFeature = commitFeatureDelete;

  const anchorIntervalDispatch = useAnchorIntervalDispatch({
    store,
    sharedMint,
    calendar,
    statusMessageStore,
    propertyDraftStatus,
    setConflictState,
    recordCommand,
    startEditProcess,
    anchorIntervalDispatchRef,
  });

  const anchorEdit = useAnchorEdit({
    store,
    calendar,
    sharedMint,
    registry,
    statusMessageStore,
    propertyDraftStatus,
    recordCommit,
    startEditProcess,
    setConflictState,
  });
  const { requestAnchorEdit } = anchorEdit;
  const editOutline = useOutlineEdit({
    store,
    calendar,
    sharedMint,
    statusMessageStore,
    propertyDraftStatus,
    recordCommit,
    startEditProcess,
    setConflictState,
  });
  const requestRailAnchorItemsEdit = useCallback(
    (featureId: FeatureId, entry: AnchorEntry): void => {
      requestAnchorEdit(featureId, entry.anchor.id);
    },
    [requestAnchorEdit],
  );

  const {
    focusCameraOnSelection,
    focusCameraOnFeature,
  } = useFocusCamera({
    store,
    isToolTargetVisible,
    fitCameraToFeatureRef,
    announceResult,
    addDrawing,
    toolHoldsDraftRef,
  });
  useMapDisplayCommands({
    registry,
    store,
    statusMessages: statusMessageStore,
    fitCameraToFeatureRef,
    focusCameraOnSelection,
    toolDraftRef,
  });

  const sidebarListHeight = useStore(store, (s) => s.appSettings.sidebarListHeight);
  const onSidebarListHeightChange = useCallback(
    (height: number | null): void => {
      const s = store.getState();
      if (s.appSettings.sidebarListHeight !== height) s.updateAppSetting('sidebarListHeight', height);
    },
    [store],
  );
  const sidebar = useMemo(
    () =>
      buildSidebarContent<DomainRoot>({
        store,
        getRoot: () => store.getState().domain,
        getTime: () => store.getState().currentTime,
        calendar,
        onOpenDetail,
        editDispatch: propertyEditDispatch,
        anchorIntervalDispatch,
        onDeleteFeature: propertyDeleteFeature,
        onCreateAnchorHere: requestCreateAnchorHere,
        createdAnchorSelection,
        onEditAnchorItems: requestAnchorEdit,
        onEditOutline: editOutline,
        // 右サイドバーの中の確認（錨の削除）も、キーボードの持ち主になる。
        onPropertyModalChange: toolModalChange('anchor-delete-impact'),
        // 項目 6: 時刻レールの右クリック「この錨の開始年を変える」の受け口。
        anchorStartEdit: anchorStartEditStore,
        draftStatus: propertyDraftStatus,
        ledgerDraftStatus,
        onFocusFeatureCamera: focusCameraOnFeature,
        onMoveTime: moveTime,
        addDraft: addDraftStore,
        // 右クリックと追加の確定が「選んだ地物」の区画へ寄せる口。
        focusStore: sidebarFocusStore,
        // 一覧のその場編集が断られたときの理由の出口。
        onRefusal: announceRefusal,
        // やり直して通ったことを状態行へ出す口（古い断りの上書き）。
        onResult: announceResult,
        statusMessages: statusMessageStore,
        // Ctrl+F（「地物を検索」）の行き先。
        filterFocus: ledgerFilterFocusStore,
        // F2 の行き先。
        ledgerCommands: ledgerCommandStore,
        onRowContextMenu: openLedgerRowMenu,
        // 押した時点で所属変更の手順へ入る。親は、この欄の［保存］では変わらない。
        onParentPick: (featureId) => enterReparentFor(featureId, REPARENT_CHOICE.Existing),
        onParentCreate: (featureId) => enterReparentFor(featureId, REPARENT_CHOICE.Create),
        onParentClear: (featureId) => enterReparentFor(featureId, REPARENT_CHOICE.None),
        onEndHere: endFeatureHere,
        resolveDeleteImpact: resolveDeleteImpactFor,
      }),
    [
      store,
      requestCreateAnchorHere,
      createdAnchorSelection,
      requestAnchorEdit,
      editOutline,
      calendar,
      onOpenDetail,
      propertyEditDispatch,
      anchorIntervalDispatch,
      propertyDeleteFeature,
      focusCameraOnFeature,
      moveTime,
      addDraftStore,
      sidebarFocusStore,
      announceRefusal,
      announceResult,
      ledgerFilterFocusStore,
      ledgerCommandStore,
      openLedgerRowMenu,
      enterReparentFor,
      endFeatureHere,
      resolveDeleteImpactFor,
      anchorStartEditStore,
      propertyDraftStatus,
      ledgerDraftStatus,
      statusMessageStore,
    ],
  );

  const sidebarWithHeight = useMemo(
    () => ({ ...sidebar, listHeight: sidebarListHeight, onListHeightChange: onSidebarListHeightChange }),
    [sidebar, sidebarListHeight, onSidebarListHeightChange],
  );

  // 追加の確定で名前などの入力が始まったら、プロパティのタブへ切り替える。一覧のタブを見ていると
  // 気づけない。
  useEffect(() => {
    let wasOpen = addDraftStore.get() !== null;
    return addDraftStore.subscribe((prompt) => {
      const open = prompt !== null;
      if (open && !wasOpen) focusPropertyTab();
      wasOpen = open;
    });
  }, [addDraftStore, focusPropertyTab]);

  // ツールをキーボードで選ぶ（対応は `tools.ts` の `TOOL_KEY_COMMANDS`）。閲覧だけのときは
  // `EDITING_COMMANDS` の判定で止め、理由を出す。同じツールをもう一度選んでも何もしない。
  // 解除すると、描きかけの最中に同じキーを押して下書きを捨ててしまう。
  useEffect(() => {
    for (const c of TOOL_KEY_COMMANDS) {
      registry.register(c.commandId, {
        run: () => {
          const s = store.getState();
          if (s.activeTool === c.tool) return;
          // モードはツールから決まる。先に `setMode` を呼ぶと、ツールが外れる。
          s.setActiveTool(c.tool);
        },
        onRefused: reportViewOnlyRefusal,
      });
    }
    return () => {
      for (const c of TOOL_KEY_COMMANDS) registry.unregister(c.commandId);
    };
  }, [registry, store, reportViewOnlyRefusal]);

  // `U` で測量を始める・終える。閲覧だけのときも使える。地図にフォーカスがあるときだけ効き、
  // 押し続けても繰り返さない。
  useEffect(() => {
    registry.register(COMMAND_ID.ToolsSurvey, {
      run: () => {
        const s = store.getState();
        if (s.survey.active) s.surveyDisable();
        // 測量を始めるとツールが外れる。描きかけや入力があれば先に聞く。
        else s.runAfterDraftSettled(() => store.getState().surveyEnable(), false, 'action');
      },
    });
    return () => registry.unregister(COMMAND_ID.ToolsSurvey);
  }, [registry, store]);

  return (
    // 描画中の例外を捕らえ、ログに残して代わりの画面を出す。React の外の例外は、上のグローバルな
    // 処理が受ける。
    <ErrorBoundary
      logger={logger}
      contextTimeLabel={() => formatTimePoint(store.getState().currentTime)}
    >
    <div
      id="app-shell"
      onDragOver={dropHandlers?.onDragOver}
      onDrop={(event) => {
        // ダイアログが出ている間のドロップは捨てる。ブラウザーがファイルを開く既定の動作も、
        // ここで止める。
        event.preventDefault();
        dropHandlers?.onDrop(event, blockingDialogOpen);
      }}
    >
      <AppShell
        store={store}
        registry={registry}
        sidebar={sidebarWithHeight}
        suspended={shortcutsSuspended}
        alwaysAllowedShortcuts={alwaysAllowedShortcuts}
        editablePassthroughBlocked={editablePassthroughBlocked}
        onSuspendedShortcut={explainsRefusal(focusOwner) ? onSuspendedShortcut : undefined}
        onSliderShortcut={onSliderShortcut}
        // メニューを開いている間の Ctrl+Z や Delete を、地図へ渡さない。
        onMenuOpenChange={setMenuBarOpen}
        onSetLocked={requestShellLock}
        onMapMount={onMapMount}
        optionBar={
          <OptionBar
            store={optionBarStore}
            // 「≫」を開いている間も、キーボードはそちらが持つ。
            onOverflowOpenChange={popoverOpenChange('overflow')}
          />
        }
        /* 断りの文は状態行に出す。レールは高さが固定なので、レールの中には出さない。 */
        timeline={
          <Timeline
            store={store}
            registry={registry}
            statusMessages={statusMessageStore}
            onPopoverOpenChange={popoverOpenChange('rail')}
            getRoot={getDomainRoot}
            /* ダイアログが開いたら再生を止める。後ろで年が進むと、どの年についての確認かが
               変わる。閉じても自動では再開しない。 */
            modalOpen={modalOwnsKeyboard}
            stopPlaybackRef={stopPlaybackRef}
            moveTimeRef={moveTimeRef}
            // レールの右クリックメニュー。開閉はキーボードの制御へ伝え、中身は既存の経路へ渡す。
            onMenuOpenChange={setRailMenuOpen}
            onRequestCreateAnchor={requestCreateAnchorHere}
            createAnchorRefusalFor={createAnchorRefusalFor}
            onRequestAnchorDelete={requestRailAnchorDelete}
            onRequestAnchorStartEdit={requestRailAnchorStartEdit}
            onRequestAnchorItemsEdit={requestRailAnchorItemsEdit}
            onRequestEndAtAnchor={requestRailEndAtAnchor}
            endAtAnchorRefusal={railEndAtAnchorRefusal}
          />
        }
/* 座標と縮尺は、それぞれの部品だけが購読する。地図を動かしても、ここは描き直しにならない。 */
        appIdentity={
          <AppIdentity
            worldName={worldName}
            fileName={openFileName}
            dirty={projectDirty}
            destinationRetracted={saveStatus.destinationRetracted}
            restoredFrom={saveStatus.restoredFrom}
          />
        }
        status={
          <StatusBarContent
            store={store}
            cursorStore={cursorPositionStore}
            messageStore={statusMessageStore}
            undo={{
              // 測量の線を消した直後は Ctrl+Z がその線を戻すので「可」。
              canUndo:
                historyCanUndo(historyRef.current) ||
                store.getState().survey.removed !== null ||
                toolPointUndoAvailable,
              // 取り消すと何が戻るのかを出す。ツールが戻す点を持っている間は、Ctrl+Z が戻すのはその
              // 点なので、履歴の名前は出さない。
              lastLabel: undoFrameLabelsRef.current.frameLabel(
                historyRef.current,
                store.getState().survey.removed !== null || toolHoldsUndoPoint,
              ),
            }}
            lastSavedAtMs={saveStatus.savedAtMs}
            /* 自動保存は、上書き先を確かめるまで本体のファイルに書かない。書いていないことを
               最終保存の欄に出す。 */
            autoSaveArmed={saveStatus.autoSaveArmed}
            /* 自動保存が書けなかったことも同じ枠に出す（「直前の結果」は書き替えない）。 */
            autoSaveFailure={saveStatus.autoSaveFailure}
          />
        }
        mapOverlay={
          /* 地図を覆う入力の層は、全部ここ（`.map-area__overlay`）に置く。地図のセルと同じ
             矩形になるので、上部バーやレールを覆わず、クリックの座標も地図と一致する。 */
          <>
            {/* 層は `pointer-events: none` で、ボタンだけがクリックを受ける。 */}
            <MapViewControls<DomainRoot> store={store} registry={registry} />
            <ZoomLimitNoteView<DomainRoot> store={store} noteStore={zoomLimitNoteStore} />
            {/* 帯の枠に入り切らない断りの全文。押せない。 */}
            <ClippedNotice optionBar={optionBarStore} status={statusMessageStore} />
            {/* 同 #12。押した位置の掴める距離に頂点が 2 つ以上あるときだけ出る一時部品。 */}
            <VertexCandidateList
              store={vertexCandidateStore}
              onPick={(featureId, vertexId) => selectVertexRef.current?.(featureId, vertexId)}
              onOpenChange={popoverOpenChange('vertex-candidates')}
            />
            {/* 頂点のハンドルが上限のせいで出ていないとき、理由と［拡大］をオプションバーに出す。 */}
            <HandleCapNotice store={store} optionBar={optionBarStore} cameraRef={rendererRef} />
            <SurveyMapBridge
              store={store}
              screenToWorld={screenToWorld}
              mapCameraInput={mapCameraInput}
              boardOpen={boardHoldsInput}
            />
            {/* ツールより先に置く。計算中の年の移動を、描いた形を捨てるかの確認より先に断るため（登録した順に聞く）。 */}
            <EditProcessHost store={store} statusMessageStore={statusMessageStore} startRef={startEditProcessRef} />
            {/* 編集モードのツール名と対象を、オプションバーへ渡すだけで、DOM は作らない。
               追加モードのときは何も渡さず、`AddToolController` に任せる。 */}
            <ToolOptionBar<DomainRoot>
              store={store}
              optionBar={optionBarStore}
              resolveFeature={featureByIdAt}
              describeAbsent={describeAbsentTarget}
            />
            {/* ツールに属さない常設の欄。ツールの欄が替わっても残る。
               
               並びは登録した順で、狭い窓では後ろから「≫」へ送られる。だから、
               隠したくないものほど先に登録する。 */}
            <PersistentOptionSlot optionBar={optionBarStore} id="survey">
              {surveySlotNode}
            </PersistentOptionSlot>
            <DisplayOptionsSlot<DomainRoot>
              store={store}
              optionBar={optionBarStore}
              getRoot={getDomainRoot}
              getTime={getCurrentTime}
              onOpenChange={popoverOpenChange('display')}
            />
            <PersistentOptionSlot optionBar={optionBarStore} id="depth">
              {depthSlotNode}
            </PersistentOptionSlot>
            {/* 1 クリックで効くボタンなので、ポップオーバーには入れない。 */}
            <PersistentOptionSlot optionBar={optionBarStore} id="grid">
              {gridSlotNode}
            </PersistentOptionSlot>
            {/* 測量の名前と操作を、オプションバーへ渡す。DOM は作らない。 */}
            <SurveyOptionBar<DomainRoot> store={store} optionBar={optionBarStore} />
            <AddToolControllerWithParents
              store={store}
              startProcessWithProgress={hostBootstrap.startProcessWithProgress}
              ids={hostBootstrap.ids}
              nextRingId={hostBootstrap.nextRingId}
              screenToWorld={screenToWorld}
              readCamera={readCamera}
              drawSink={drawSink}
              mapCameraInput={mapCameraInput}
              optionBar={optionBarStore}
              addDraft={addDraftStore}
              onCommitted={onAddCommitted}
              onPendingNavigationLost={onAddPendingNavigationLost}
              onConflicts={onAddConflicts}
              onDrawingChange={setAddDrawing}
              onToolPointUndoChange={onToolPointUndoChange}
              onModalChange={toolModalChange('add-discard-confirm')}
              onSnapPopoverOpenChange={popoverOpenChange('snap')}
              onDraftDiscarded={onToolDraftDiscarded}
              onDraftLost={onToolDraftLost}
              onFocusSelection={focusCameraOnSelection}
            />
            <KnifeToolController<DomainRoot>
              store={store}
              optionBar={optionBarStore}
              statusMessages={statusMessageStore}
              startProcess={knifeBootstrap.startProcess}
              carveEndNotice={carveEndNoticeOf}
              ids={knifeBootstrap.ids}
              reusableVertex={knifeBootstrap.reusableVertex}
              cutRefusal={knifeBootstrap.cutRefusal}
              resolveFeature={knifeBootstrap.resolveFeature}
              describeAbsent={describeAbsentTarget}
              resolveStore={knifeBootstrap.resolveStore}
              anchorTime={() => store.getState().currentTime}
              screenToWorld={screenToWorld}
              featureAtPoint={knifeBootstrap.featureAtPoint}
              resolveLeafShape={knifeBootstrap.resolveLeafShape}
              drawSink={knifeDrawSink}
              mapCameraInput={mapCameraInput}
              addDraft={addDraftStore}
              onCommitted={onKnifeCommitted}
              onConflicts={onKnifeConflicts}
              onDrawingChange={onKnifeDrawingChange}
              onUndoPointChange={setKnifeHasUndoPoint}
              onToolPointUndoChange={onToolPointUndoChange}
              onModalChange={toolModalChange('knife')}
              onTargetGone={onToolTargetGone}
              onDraftDiscarded={onToolDraftDiscarded}
              onFocusSelection={focusCameraOnSelection}
              onDraftHeldChange={onToolDraftHeldChange}
              onDraftLost={onToolDraftLost}
            />
            <MergeToolController<DomainRoot>
              store={store}
              startProcess={mergeBootstrap.startProcess}
              ids={mergeBootstrap.ids}
              reusableVertex={mergeBootstrap.reusableVertex}
              neighbourBorders={mergeBootstrap.neighbourBorders}
              resolveFeatures={mergeBootstrap.resolveFeatures}
              resolveRecordedFeatures={mergeBootstrap.resolveRecordedFeatures}
              describeAbsent={describeAbsentTarget}
              resolveStore={mergeBootstrap.resolveStore}
              anchorTime={() => store.getState().currentTime}
              screenToWorld={screenToWorld}
              featureAtPoint={mergeBootstrap.featureAtPoint}
              resolveShapes={mergeBootstrap.resolveShapes}
              drawSink={mergeDrawSink}
              mapCameraInput={mapCameraInput}
              optionBar={optionBarStore}
              statusMessages={statusMessageStore}
              onCommitted={onMergeCommitted}
              askBeforeCommit={askBeforeToolCommit}
              onConflicts={onMergeConflicts}
              onDrawingChange={setMergeDrawing}
              onModalChange={toolModalChange('merge')}
              markedFeatureIds={markedFeatureIdList}
              parentAbsenceNotice={mergeParentAbsenceNoticeOf}
              emptiedNotice={mergeEmptiedNoticeOf}
              laterNotice={mergeLaterNoticeOf}
              absenceCrossingNotice={mergeAbsenceCrossingNoticeOf}
              endWithChildrenNotice={mergeEndWithChildrenNoticeOf}
              directDomainPreview={mergeDirectDomainPreviewOf}
            />
            <ReparentToolController<DomainRoot>
              store={store}
              startProcess={reparentBootstrap.startProcess}
              resolveFeatures={reparentBootstrap.resolveFeatures}
              resolveRecordedFeatures={reparentBootstrap.resolveRecordedFeatures}
              describeAbsent={describeAbsentTarget}
              resolveStore={reparentBootstrap.resolveStore}
              resolveReservedIds={reparentBootstrap.resolveReservedIds}
              anchorTime={reparentAnchorTime}
              screenToWorld={screenToWorld}
              featureAtPoint={reparentBootstrap.featureAtPoint}
              resolveShapes={reparentBootstrap.resolveShapes}
              drawSink={reparentDrawSink}
              mapCameraInput={mapCameraInput}
              optionBar={optionBarStore}
              onCommitted={onReparentCommitted}
              askBeforeCommit={askBeforeToolCommit}
              onConflicts={onReparentConflicts}
              onDrawingChange={setReparentDrawing}
              onModalChange={toolModalChange('reparent')}
              markedFeatureIds={markedFeatureIdList}
              openOptionsRequest={reparentOpenRequest}
              parentAbsenceNotice={parentAbsenceNoticeOf}
              carryNotice={reparentCarryNoticeOf}
              emptiedNotice={reparentEmptiedNoticeOf}
              recordPreview={reparentRecordPreviewOf}
              absenceCrossingNotice={reparentAbsenceCrossingNoticeOf}
              cycleNotice={reparentCycleNoticeOf}
              reusedDirectDomainName={reusedDirectDomainNameOf}
              reusedDirectDomainNames={reusedDirectDomainNamesOf}
              recordedNameOf={recordedNameOf}
              onTargetGone={onReparentTargetGone}
            />
            <RingEditToolController<DomainRoot>
              store={store}
              optionBar={optionBarStore}
              startProcess={ringEditBootstrap.startProcess}
              ids={ringEditBootstrap.ids}
              resolveFeature={ringEditBootstrap.resolveFeature}
              describeAbsent={describeAbsentTarget}
              resolveStore={ringEditBootstrap.resolveStore}
              anchorTime={() => store.getState().currentTime}
              describeReappearsAfterDelete={(featureId) => {
                const s = store.getState();
                const at = reappearsAfterSliceDelete(s.domain, featureId, s.currentTime, calendar);
                return at === null ? null : formatTimePoint(at);
              }}
              describeEmptiedAfterDelete={(featureId) => {
                const s = store.getState();
                return sliceDeleteEmptiedNotice(s.domain, featureId, s.currentTime, calendar);
              }}
              screenToWorld={screenToWorld}
              featureAtPoint={ringEditBootstrap.featureAtPoint}
              resolveProximity={snapPorts.resolveProximity}
              featureNameOf={snapPorts.featureNameOf}
              onSnapPopoverOpenChange={popoverOpenChange('snap')}
              drawSink={ringEditDrawSink}
              mapCameraInput={mapCameraInput}
              onCommitted={commitRingEdit}
              onConflicts={onRingEditConflicts}
              onDrawingChange={onRingDrawingChange}
              onUndoPointChange={setRingHasUndoPoint}
              onToolPointUndoChange={onToolPointUndoChange}
              onModalChange={toolModalChange('ring-edit')}
              onTargetGone={onToolTargetGone}
              onImpactModalChange={toolModalChange('ring-delete-impact')}
              onDraftDiscarded={onToolDraftDiscarded}
              onFocusSelection={focusCameraOnSelection}
              onDraftHeldChange={onToolDraftHeldChange}
              onDraftLost={onToolDraftLost}
            />
            <DrillToolController<DomainRoot>
              store={store}
              optionBar={optionBarStore}
              startProcess={drillBootstrap.startProcess}
              carveEndNotice={carveEndNoticeOf}
              ids={drillBootstrap.ids}
              reusableVertex={drillBootstrap.reusableVertex}
              resolveFeature={drillBootstrap.resolveFeature}
              describeAbsent={describeAbsentTarget}
              resolveStore={drillBootstrap.resolveStore}
              anchorTime={() => store.getState().currentTime}
              screenToWorld={screenToWorld}
              featureAtPoint={drillBootstrap.featureAtPoint}
              resolveProximity={snapPorts.resolveProximity}
              featureNameOf={snapPorts.featureNameOf}
              onSnapPopoverOpenChange={popoverOpenChange('snap')}
              drawSink={drillDrawSink}
              mapCameraInput={mapCameraInput}
              addDraft={addDraftStore}
              onCommitted={onDrillCommitted}
              onConflicts={onDrillConflicts}
              onDrawingChange={onDrillDrawingChange}
              onUndoPointChange={setDrillHasUndoPoint}
              onToolPointUndoChange={onToolPointUndoChange}
              onModalChange={toolModalChange('drill')}
              onTargetGone={onToolTargetGone}
              onDraftDiscarded={onToolDraftDiscarded}
              onFocusSelection={focusCameraOnSelection}
              onDraftHeldChange={onToolDraftHeldChange}
              onDraftLost={onToolDraftLost}
            />
          </>
        }
        topBar={
          <>
            <LongitudeShiftPanel store={store} rendererRef={rendererRef} />
          </>
        }
        overlay={
          <>
            <FirstRunGuide<DomainRoot> store={store} pendingInputs={guideYieldsTo} closeRef={closeGuideRef} />
            {/* 選択中の地物を E2E が読むための、見えない印。 */}
            <ActiveFeatureMarker store={store} />
            {/* 検索して移動（Ctrl+P）。候補は一覧と同じ材料から作り、数字だけなら年の候補だけを
               出す。 */}
            <JumpPalette<DomainRoot>
              store={store}
              registry={registry}
              getRoot={getDomainRoot}
              getTime={getCurrentTime}
              open={jumpOpen}
              onClose={() => setJumpOpen(false)}
              onFocusFeatureCamera={focusCameraOnFeature}
              onMoveTime={moveTime}
              // 「ほかに n 件」＝ 打った語で一覧を絞り込み、一覧へ寄せる。
              onShowInList={(q) => {
                store.getState().setLedgerQuery(q);
                sidebarFocusStore.focus(SIDEBAR_SECTION.List);
                ledgerFilterFocusStore.focus();
              }}
            />
            {/* 地物の詳細のパネル。閲覧だけで、開いても選択は変わらない。 */}
            <DetailPanels
              state={detailPanels}
              featureLookup={detailFeatureLookup}
              // 年を動かして地物が存在しなくなったら、その場で閉じる。
              liveStore={store}
              // 作業メモは、呼ばれるたびにいまの年で読む。
              detailDocumentOf={(fid) =>
                featuresAt(store.getState().domain, store.getState().currentTime).find(
                  (f) => f.id === fid,
                )?.detailDocument ?? ''
              }
              // 存続期間・上位領域・面積などは、右サイドバーと同じ計算から出す。
              valuesOf={detailValuesOf}
              onClose={(id) => setDetailPanels((s) => closePanel(s, id))}
            />
            {/* 取り消し・やり直しができるかを E2E が読むための、見えない印。 */}
            <span data-testid="app-can-undo" hidden>
              {historyCanUndo(historyRef.current) ? '1' : '0'}
            </span>
            <span data-testid="app-can-redo" hidden>
              {historyCanRedo(historyRef.current) ? '1' : '0'}
            </span>
            {/* モードとツールを E2E が読むための、見えない印。 */}
            <SessionModeMarker store={store} />
            {/* キーボードの持ち主を E2E が読むための、見えない印。 */}
            <span data-testid="app-focus-owner" hidden>
              {focusOwner}
            </span>
            <MapContextMenu<DomainRoot>
              store={store}
              registry={registry}
              bindOpener={bindContextMenuOpener}
              composeFor={composeContextMenuFor}
              onSelectItem={onSelectMenuItem}
              // メニューを開いている間はショートカットを無効にする。Ctrl+Z などでルートが変わると、
              // 表示中の項目と食い違うため。
              onOpenChange={setContextMenuOpen}
              // ツールが下書きを持っているときの項目（確定・やめる）。中身はオプションバーのものと
              // 同じ。
              optionBar={optionBarStore}
              // 測量の線の上での右クリックに出す「この線を消す」。線は保存されない表示なので、
              // 取り消しの記録も未保存の印も変えない。
              surveyItemsFor={surveyMenuItemsFor}
              onRemoveSurveyLine={removeSurveyLine}
            />
            {anchorIntervalDispatch.intervalConfirmation != null &&
              <ImpactConfirmDialog
                {...anchorIntervalDispatch.intervalConfirmation}
                onModalChange={toolModalChange(anchorIntervalDispatch.intervalConfirmation.testIdPrefix)}
              />}
            <HelpToolsController
              store={store}
              registry={registry}
              logger={logger}
              onRequestBasemapReplace={handleRequestBasemapReplace}
              onPrepareProjectSettingsChange={prepareProjectSettingsChange}
              basemapStaging={basemapStaging}
              onDraftLost={onToolDraftLost}
              settingsDraftStatus={settingsDraftStatus}
              onModalOpenChange={setHelpModalOpen}
              onSettingsConfirmModalChange={toolModalChange('settings-confirm')}
            />
            {/* 右サイドバーの入力を捨てる前などの確認は、設定より後に置く。重なりの順が同じ
               値なので、後に置いたほうが上に出る。 */}
            <AppConfirmDialogs
              pendingDelete={pendingDelete}
              setPendingDelete={setPendingDelete}
              toolModalChange={toolModalChange}
              pendingVertexDelete={pendingVertexDelete}
              setPendingVertexDelete={setPendingVertexDelete}
              runDeleteFunnel={runDeleteFunnel}
              pendingRailAnchorDelete={pendingRailAnchorDelete}
              setPendingRailAnchorDelete={setPendingRailAnchorDelete}
              anchorIntervalDispatchRef={anchorIntervalDispatchRef}
              statusMessageStore={statusMessageStore}
              anchorEdit={anchorEdit}
              pendingEndHere={pendingEndHere}
              setPendingEndHere={setPendingEndHere}
              bulkKindTargets={bulkKindTargets}
              commitBulkKindLabel={commitBulkKindLabel}
              propertyDraftStatus={propertyDraftStatus}
              setBulkKindTargets={setBulkKindTargets}
            />
            <FileOpsController
              store={store}
              propertyDraftStatus={propertyDraftStatus}
              ledgerDraftStatus={ledgerDraftStatus}
              settingsDraftStatus={settingsDraftStatus}
              addDraftStore={addDraftStore}
              onLoadActivity={onLoadActivity}
              registry={registry}
              calendar={calendar}
              supplyZoomRange={supplyZoomRange}
              registerWindowClose={registerWindowClose}
              registerDropTarget={registerDropTarget}
              onBaseMapImageChange={handleBaseMapImageChange}
              registerBasemapReplace={registerBasemapReplace}
              basemapStaging={basemapStaging}
              onModalOpenChange={setFileModalOpen}
              onBackupListModalChange={toolModalChange('backup-list')}
              // 背景地図の縦横比を聞くダイアログも、キーボードの持ち主になる。
              onBasemapAspectModalChange={toolModalChange('basemap-aspect')}
              // 保存の前の確認も、キーボードの持ち主になる。
              onPreSaveModalChange={toolModalChange('pre-save')}
              onSaveStatusChange={setSaveStatus}
              statusMessages={statusMessageStore}
              logger={logger}
            />
            {/* 測量は、使っていない間もマウントしておく。確定した線は、［クリア］するまで描き
               続ける。 */}
            <SurveyToolController
              store={store}
              drawSink={surveyDrawSink}
              onDrawingChange={setSurveyDrafting}
            />
            {/* ツールが破棄や対象の解除を知らせた後に、控えを消す。 */}
            <ToolResultCleanup store={store} operationRef={operationResultRef} deleteRef={deleteResultRef} />
            {/* 重なりを解決するパネル。確定が止まっている間だけ出し、ツールの入力の層より上に
               置く。 */}
            {conflictState !== null && (
              <ConflictResolutionModal<DomainRoot>
                pending={conflictState.pending}
                applyResolutionsWithProgress={conflictState.applyResolutionsWithProgress}
                captureCurrent={conflictState.captureCurrent}
                shapesFor={shapesFor}
                colorFor={participantFillColor}
                mapSettings={store.getState().projectSettings}
                drawnFeatureId={conflictState.addedFeatureId}
                showGuide={store.getState().appSettings.showConflictGuide}
                onSuppressGuide={() =>
                  store.getState().updateAppSetting('showConflictGuide', false)
                }
                noticeBeforeCommit={goneByResolution}
                onNoticeModalChange={toolModalChange('conflict-vanish')}
                onCommitted={onConflictCommitted}
                onCancel={onConflictCancel}
              />
            )}
          </>
        }
      />
    </div>
    </ErrorBoundary>
  );
}

interface DeleteToolResult {
  readonly targetId: FeatureId;
  readonly domain: DomainRoot;
  readonly time: TimePoint;
  readonly message: StatusMessage;
}

// 購読はここに閉じ、選択や記録が変わるたびに App 全体を描き直さない。
function ToolResultCleanup({ store, operationRef, deleteRef }: {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
  readonly operationRef: React.MutableRefObject<StatusMessage | null>;
  readonly deleteRef: React.MutableRefObject<DeleteToolResult | null>;
}): null {
  const activeFeature = useStore(store, (s) => s.activeFeature);
  const domain = useStore(store, (s) => s.domain);
  useEffect(() => {
    operationRef.current = null;
  }, [activeFeature, domain, operationRef]);
  useEffect(() => {
    deleteRef.current = null;
  }, [domain, deleteRef]);
  return null;
}

/**
 * ドラッグの確定が重なりで止まったときに、地図の側が呼ぶ関数。止まった結果と、
 * 適用に使うバインディングと提案を受け取る。
 */
type OpenEditConflict = (
  pending: ConflictsPendingResult<DomainRoot>,
  binding: LiveConsistencyBinding<RingFeatureSnapshot>,
  proposal: EditProposal<RingFeatureSnapshot>,
) => void;

