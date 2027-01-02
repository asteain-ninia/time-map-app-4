// 開いているダイアログ・パネルと作図中のツールの状態を管理し（useKeyboardHolders）、そこから
// キーボード入力の受け取り先と、ショートカットを無効にするかどうかを決める
// （useKeyboardOwnership）。

import { COMMAND_ID, type CommandId } from './commands';
import {
  useState,
  useRef,
  useCallback,
  useLayoutEffect,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import type { FeatureId } from '../../domain/ids';
import { useNamedOverlayRegistry } from '../a11y/index';
import { TOOL_ID } from './tools';
import { useTextFocused } from './useTextFocused';
import {
  deriveFocusOwner,
  suspendsShortcuts,
  FOCUS_OWNER,
  shortcutRefusalOf,
  SHORTCUT_REFUSAL,
  suspendsContextMenu,
  type FocusOwner,
} from './focus-owner';
import { type ToolKeyStroke, DRAFTING_TOOL, type DraftingTool } from './tool-keys';
import { MENU_ITEM_LABELS, APP_STRINGS } from './strings';
import type { ToolId } from '../state/session';
import type { StatusMessageStore } from './status-message';
import type { ConflictPending } from '../useConflictHandlers';

/**
 * ツールがキーボード入力を扱っている間でも通すコマンド。Ctrl+Z と Escape はツール側で処理するため
 * 含めない。含めると 1 回の操作で 2 つの処理が動く。
 */
const SAVE_WHILE_TOOL_OWNS_KEYBOARD: ReadonlySet<CommandId> = new Set<CommandId>([
  COMMAND_ID.FileSave,
  COMMAND_ID.FileSaveAs,
  // ファイルを開く・新規も通す。未保存の確認はファイルの側が行う。
  COMMAND_ID.FileNew,
  COMMAND_ID.FileOpen,
  // 「バックアップから開く」も「開く」と同じ外側の操作（未保存の確認はファイル側）。
  COMMAND_ID.FileOpenBackup,
  // メニューバーは作図中もマウスで押せるので、F10 でも移れる。
  COMMAND_ID.ViewFocusMenuBar,
]);

/**
 * ツールに戻す点が無い間に通すコマンド。取り消しとやり直しを含める。削除は、対象を消してしまうので
 * 通さない。
 */
const HISTORY_AND_SAVE_WHILE_NO_UNDO_POINT: ReadonlySet<CommandId> = new Set<CommandId>([
  ...SAVE_WHILE_TOOL_OWNS_KEYBOARD,
  COMMAND_ID.EditUndo,
  COMMAND_ID.EditRedo,
]);

/** ツールが対象を保持している間、入力途中の内容がない欄でも実行させないコマンド。 */
const BLOCKED_WHILE_TOOL_OWNS_KEYBOARD: ReadonlySet<CommandId> = new Set<CommandId>([
  COMMAND_ID.EditCreateAnchorHere,
]);

/** ツールが戻せる点を持っている間、入力途中の内容がない欄でも実行させないコマンド。 */
const BLOCKED_WHILE_TOOL_HOLDS_UNDO_POINT: ReadonlySet<CommandId> = new Set<CommandId>([
  ...BLOCKED_WHILE_TOOL_OWNS_KEYBOARD,
  COMMAND_ID.EditUndo,
  COMMAND_ID.EditRedo,
]);

/**
 * キーボード入力を受け取る可能性があるダイアログ・浮いた UI 要素・描画途中のツールの状態と、
 * それぞれを通知するコールバック。
 */
export interface KeyboardHolders {
  readonly popoverOpenChange: (id: string) => (open: boolean) => void;
  readonly helpModalOpen: boolean;
  readonly fileModalOpen: boolean;
  readonly openToolModals: ReadonlySet<string>;
  readonly contextMenuOpen: boolean;
  readonly addDrawing: boolean;
  readonly knifeDrawing: boolean;
  readonly mergeDrawing: boolean;
  readonly reparentDrawing: boolean;
  readonly ringEditDrawing: boolean;
  readonly drillDrawing: boolean;
  readonly surveyDrafting: boolean;
  readonly openPopovers: ReadonlySet<string>;
  readonly knifeHasUndoPoint: boolean;
  readonly ringHasUndoPoint: boolean;
  readonly drillHasUndoPoint: boolean;
  readonly toolHoldsDraftRef: MutableRefObject<boolean>;
  readonly toolModalChange: (id: string) => (open: boolean) => void;
  readonly setAddDrawing: Dispatch<SetStateAction<boolean>>;
  readonly onKnifeDrawingChange: (drawing: boolean, target?: FeatureId) => void;
  readonly setKnifeHasUndoPoint: Dispatch<SetStateAction<boolean>>;
  readonly onToolDraftHeldChange: (held: boolean) => void;
  readonly setMergeDrawing: Dispatch<SetStateAction<boolean>>;
  readonly setReparentDrawing: Dispatch<SetStateAction<boolean>>;
  readonly onRingDrawingChange: (drawing: boolean, target?: FeatureId) => void;
  readonly setRingHasUndoPoint: Dispatch<SetStateAction<boolean>>;
  readonly onDrillDrawingChange: (drawing: boolean, target?: FeatureId) => void;
  readonly setDrillHasUndoPoint: Dispatch<SetStateAction<boolean>>;
  readonly setContextMenuOpen: Dispatch<SetStateAction<boolean>>;
  readonly setFileModalOpen: Dispatch<SetStateAction<boolean>>;
  readonly setHelpModalOpen: Dispatch<SetStateAction<boolean>>;
  readonly setSurveyDrafting: Dispatch<SetStateAction<boolean>>;
}

export function useKeyboardHolders(
  endHereDrawingTarget: MutableRefObject<{ readonly tool: ToolId; readonly id: FeatureId } | null>,
): KeyboardHolders {
  // ダイアログが開いているか。各部品が自分の状態を伝える。
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  const [fileModalOpen, setFileModalOpen] = useState(false);
  const [addDrawing, setAddDrawing] = useState(false);
  // 分割・穴あけ・輪郭の各ツールが、選択を変更するときに確認を出す下書きを持っているか。持っている
  // 間は視点を動かさない。
  const toolHoldsDraftRef = useRef(false);
  const onToolDraftHeldChange = useCallback((held: boolean): void => {
    toolHoldsDraftRef.current = held;
  }, []);
  const [knifeDrawing, setKnifeDrawing] = useState(false);
  const [mergeDrawing, setMergeDrawing] = useState(false);
  const [reparentDrawing, setReparentDrawing] = useState(false);
  const [ringEditDrawing, setRingEditDrawing] = useState(false);
  const [drillDrawing, setDrillDrawing] = useState(false);
  const onKnifeDrawingChange = useCallback((drawing: boolean, target?: FeatureId): void => {
    setKnifeDrawing(drawing);
    if (target !== undefined) endHereDrawingTarget.current = { tool: TOOL_ID.EditKnife, id: target };
    else if (endHereDrawingTarget.current?.tool === TOOL_ID.EditKnife) endHereDrawingTarget.current = null;
  }, []);
  const onRingDrawingChange = useCallback((drawing: boolean, target?: FeatureId): void => {
    setRingEditDrawing(drawing);
    if (target !== undefined) endHereDrawingTarget.current = { tool: TOOL_ID.EditRing, id: target };
    else if (endHereDrawingTarget.current?.tool === TOOL_ID.EditRing) endHereDrawingTarget.current = null;
  }, []);
  const onDrillDrawingChange = useCallback((drawing: boolean, target?: FeatureId): void => {
    setDrillDrawing(drawing);
    if (target !== undefined) endHereDrawingTarget.current = { tool: TOOL_ID.EditDrill, id: target };
    else if (endHereDrawingTarget.current?.tool === TOOL_ID.EditDrill) endHereDrawingTarget.current = null;
  }, []);
  // ツールが Ctrl+Z で戻す点を持っているか。分からない間は、持っているとみなす。
  const [knifeHasUndoPoint, setKnifeHasUndoPoint] = useState(true);
  const [ringHasUndoPoint, setRingHasUndoPoint] = useState(true);
  const [drillHasUndoPoint, setDrillHasUndoPoint] = useState(true);
  // 測量の途中も、ツールが Escape を受ける。
  const [surveyDrafting, setSurveyDrafting] = useState(false);
  // 右クリックメニューが開いているか。止めないと、開いたまま Ctrl+Z で地物が消え、メニューの項目が
  // 存在しない地物を指す。
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  /**
   * 開いているパネルの名前。真偽値や個数でなく名前で管理するのは、閉じる通知と開く通知の順序が
   * 決まっていないため。
   */
  const popovers = useNamedOverlayRegistry();
  /** ツールの出したダイアログの名前。同じ理由で名前で持つ。 */
  const toolModals = useNamedOverlayRegistry();
  return {
    popoverOpenChange: popovers.channel,
    helpModalOpen,
    fileModalOpen,
    openToolModals: toolModals.openNames,
    contextMenuOpen,
    addDrawing,
    knifeDrawing,
    mergeDrawing,
    reparentDrawing,
    ringEditDrawing,
    drillDrawing,
    surveyDrafting,
    openPopovers: popovers.openNames,
    knifeHasUndoPoint,
    ringHasUndoPoint,
    drillHasUndoPoint,
    toolHoldsDraftRef,
    toolModalChange: toolModals.channel,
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
  };
}

/** {@link useKeyboardOwnership} が App.tsx から受け取るもの。 */
export interface KeyboardOwnershipDeps extends Pick<
  KeyboardHolders,
  | 'helpModalOpen'
  | 'fileModalOpen'
  | 'openToolModals'
  | 'contextMenuOpen'
  | 'addDrawing'
  | 'knifeDrawing'
  | 'mergeDrawing'
  | 'reparentDrawing'
  | 'ringEditDrawing'
  | 'drillDrawing'
  | 'surveyDrafting'
  | 'openPopovers'
  | 'knifeHasUndoPoint'
  | 'ringHasUndoPoint'
  | 'drillHasUndoPoint'
> {
  readonly conflictState: ConflictPending | null;
  readonly jumpOpen: boolean;
  /** ツールの点を戻す処理が登録されているか（メニューの「元に戻す」が点を戻す間だけ真）。 */
  readonly toolPointUndoAvailable: boolean;
  readonly mapReady: boolean;
  readonly focusOwnerRef: MutableRefObject<FocusOwner>;
  readonly draftingToolsRef: MutableRefObject<readonly DraftingTool[]>;
  readonly statusMessageStore: StatusMessageStore;
  readonly toolDraftRef: MutableRefObject<boolean>;
  readonly boardOpenedRef: MutableRefObject<(() => void) | null>;
}

export interface KeyboardOwnership {
  readonly blockingDialogOpen: boolean;
  readonly modalOwnsKeyboard: boolean;
  readonly focusOwner: FocusOwner;
  readonly shortcutsSuspended: boolean;
  readonly toolHoldsUndoPoint: boolean;
  readonly alwaysAllowedShortcuts: ReadonlySet<CommandId> | undefined;
  /** 未確定の入力が無い欄でも通さないコマンド。 */
  readonly editablePassthroughBlocked: ReadonlySet<CommandId> | undefined;
  readonly onSuspendedShortcut: (id: CommandId, stroke: ToolKeyStroke) => void;
  /** つまみに焦点があって止めた打鍵の理由を出す。 */
  readonly onSliderShortcut: (id: CommandId) => void;
  readonly setMenuBarOpen: Dispatch<SetStateAction<boolean>>;
  readonly setRailMenuOpen: Dispatch<SetStateAction<boolean>>;
  readonly boardHoldsInput: boolean;
}

export function useKeyboardOwnership({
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
}: KeyboardOwnershipDeps): KeyboardOwnership {
  /** メニューバーが開いているか。止めないと、開いたまま Delete で地物が消える。 */
  const [menuBarOpen, setMenuBarOpen] = useState(false);
  const [railMenuOpen, setRailMenuOpen] = useState(false);
  // ダイアログとツールは分けて扱う。止めている間に通してよい操作が違う。
  const blockingDialogOpen =
    conflictState !== null ||
    helpModalOpen ||
    fileModalOpen ||
    // ツールの出したダイアログ。
    openToolModals.size > 0;
  const modalOwnsKeyboard = blockingDialogOpen || contextMenuOpen || menuBarOpen || railMenuOpen ||
    // 「検索して移動」が開いている間は、その入力欄がキーを受ける。
    jumpOpen;
    // ダイアログごとの真偽値をここへ足さない。`useModalRegistration` で登録すると
    // `openToolModals`に入る。登録漏れは `modal-registration.test.tsx` が止める。
  const toolOwnsKeyboard =
    addDrawing ||
    knifeDrawing ||
    mergeDrawing ||
    reparentDrawing ||
    ringEditDrawing ||
    drillDrawing ||
    surveyDrafting;
  /** いちばん前にあるものを 1 つ決め、可否はそこから決める（`focus-owner.ts`）。 */
  const textFocused = useTextFocused();
  const focusOwner = deriveFocusOwner({
    modalOpen: modalOwnsKeyboard,
    popoverOpen: openPopovers.size > 0,
    textFocused,
    toolDrawing: toolOwnsKeyboard,
    // 地図が出る前は `none` にする。
    mapReady,
  });
  const shortcutsSuspended = suspendsShortcuts(focusOwner);
  /** ツールが戻す点を持っているか。 */
  // 戻す点が無い間は、取り消しとやり直しをアプリ全体の処理に渡す。ここで止めると、押しても何も
  // 起きない。結合と所属変更には戻す点が無く、分割・輪郭・穴あけは自分で通知する
  // （`onUndoPointChange`）。
  const toolHoldsUndoPoint =
    addDrawing ||
    surveyDrafting ||
    (knifeDrawing && knifeHasUndoPoint) ||
    (ringEditDrawing && ringHasUndoPoint) ||
    (drillDrawing && drillHasUndoPoint);
  // 分割・穴あけの名前を入力する段階では、入力欄の外でも Ctrl+Z をアプリ全体の処理に渡す。この
  // 段階には戻す点が無いが、`toolHoldsUndoPoint` は点があると判定している。
  const knifeOrDrillNameStage =
    (knifeDrawing || drillDrawing) &&
    !toolPointUndoAvailable &&
    !addDrawing &&
    !surveyDrafting &&
    !(ringEditDrawing && ringHasUndoPoint);
  const alwaysAllowedShortcuts =
    focusOwner === FOCUS_OWNER.ToolDrawing
      ? toolHoldsUndoPoint && !knifeOrDrillNameStage
        ? SAVE_WHILE_TOOL_OWNS_KEYBOARD
        : HISTORY_AND_SAVE_WHILE_NO_UNDO_POINT
      : undefined;
  // 文字の欄にフォーカスがあると `text` になるので、ツールの状態は別に見る。ツールの点を戻せる間は、
  // 未確定の入力が無い欄でも Ctrl+Z と Ctrl+K を通さない。`toolHoldsUndoPoint` で決めると、名前の
  // 入力の段階で Ctrl+Z だけ何も起きなくなる。
  const editablePassthroughBlocked = toolPointUndoAvailable
    ? BLOCKED_WHILE_TOOL_HOLDS_UNDO_POINT
    : toolOwnsKeyboard
      ? BLOCKED_WHILE_TOOL_OWNS_KEYBOARD
      : undefined;
  /** 操作を止めている間に押されたショートカットの理由を表示する。表示するかどうかは `shortcutRefusalOf` が決める。 */
  const onSuspendedShortcut = useCallback(
    (id: CommandId, stroke: ToolKeyStroke): void => {
      // 操作を止めているものによって、表示する文を変える（確認は「答える」、パネルは「閉じる」、
      // ツールは「確定するかやめる」）。
      const refusal = shortcutRefusalOf(focusOwnerRef.current, id, stroke, draftingToolsRef.current);
      if (refusal === null) return;
      const label = MENU_ITEM_LABELS[id];
      // 止めたキーは何も変えていないので、直前の結果のボタンは残す。
      statusMessageStore.refusalKeepingAction(
        refusal === SHORTCUT_REFUSAL.Popover
          ? APP_STRINGS.shortcutBusyPopover(label)
          : refusal === SHORTCUT_REFUSAL.Tool
            ? APP_STRINGS.shortcutBusyTool(label)
            : APP_STRINGS.shortcutBusy(label),
      );
    },
    [statusMessageStore],
  );
  /** スライダーが止めたショートカットの理由を出す。ダイアログやツールが止めている間は呼ばれない。 */
  const onSliderShortcut = useCallback(
    (id: CommandId): void => {
      statusMessageStore.refusalKeepingAction(
        APP_STRINGS.shortcutBusySlider(MENU_ITEM_LABELS[id]),
      );
    },
    [statusMessageStore],
  );
  // 右クリックの処理が、いつも今の値を読めるように ref へ写す。
  focusOwnerRef.current = focusOwner;
  // 作業中のツール。
  draftingToolsRef.current = [
    ...(addDrawing ? [DRAFTING_TOOL.Add] : []),
    ...(knifeDrawing ? [DRAFTING_TOOL.Knife] : []),
    ...(mergeDrawing ? [DRAFTING_TOOL.Merge] : []),
    ...(reparentDrawing ? [DRAFTING_TOOL.Reparent] : []),
    ...(ringEditDrawing ? [DRAFTING_TOOL.RingEdit] : []),
    ...(drillDrawing ? [DRAFTING_TOOL.Drill] : []),
    ...(surveyDrafting ? [DRAFTING_TOOL.Survey] : []),
  ];
  toolDraftRef.current = toolOwnsKeyboard;
  // ダイアログが開いたら、地図の押下中の操作を取り消す。次のポインタのイベントより先に届くように、
  // 描画の確定と同時に行う。
  const boardHoldsInput = suspendsContextMenu(focusOwner);
  useLayoutEffect(() => {
    if (boardHoldsInput) boardOpenedRef.current?.();
  }, [boardHoldsInput]);
  return {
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
  };
}
