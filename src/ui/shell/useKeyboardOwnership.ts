// 鍵盤の持ち主を決める hook 2 つ。開いている板・浮いた部品・描きかけの道具の状態を持つ（useKeyboardHolders）と、
// それらといま文字を打っている欄から、鍵盤の持ち主・大域のショートカットを止めるか・止めている間に通すコマンドを
// 導く（useKeyboardOwnership）。組み立て（App.tsx）が呼ぶ。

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
 * 道具が鍵盤を持っている間でも通すコマンド（増分 3）。**保存だけ**である。
 * 作図中の下書きはプロジェクトの一部ではないので、保存しても失われるものは無い。
 * 取り消し（Ctrl+Z）と Escape はここに入れない ―― 作図中はその 2 つを **道具自身が
 * 自分のリスナーで受けている**（頂点 1 つ戻す / 下書きを捨てる）ので、大域の側でも
 * 走らせると 1 回の打鍵で 2 つ起きる（bughunt3 H2 の二重 undo）。
 */
const SAVE_WHILE_TOOL_OWNS_KEYBOARD: ReadonlySet<CommandId> = new Set<CommandId>([
  COMMAND_ID.FileSave,
  COMMAND_ID.FileSaveAs,
  // **ファイルを開く・新規も通す**（増分 3 の手直し 2 回目）。メニューの「新規」は
  // 作図中でも動くのに **Ctrl+N だけが無反応**で、同じ操作が入口によって効いたり効かな
  // かったりしていた（実測）。どちらも打ちかけの下書きより外側の操作で、未保存の確認は
  // ファイル側が別に持っている。
  COMMAND_ID.FileNew,
  COMMAND_ID.FileOpen,
  // 増分 8D: 「以前の保存から開く」も「開く」と同じ外側の操作（未保存の確認はファイル側）。
  COMMAND_ID.FileOpenBackup,
]);

/**
 * 道具が対象だけを掴んでいて戻す点が無いあいだに通すコマンド（B64）。保存の一式に **取り消し・
 * やり直し**を足したもの。ここで止めると打鍵が誰にも受けられず黙る（`App` の
 * `toolHoldsUndoPoint` の注記）。Delete は通さない（掴んだ対象を消してしまう）。
 */
const HISTORY_AND_SAVE_WHILE_NO_UNDO_POINT: ReadonlySet<CommandId> = new Set<CommandId>([
  ...SAVE_WHILE_TOOL_OWNS_KEYBOARD,
  COMMAND_ID.EditUndo,
  COMMAND_ID.EditRedo,
]);

/** 道具が対象を掴んでいる間、打ちかけの無い欄でも通さないコマンド（B405）。 */
const BLOCKED_WHILE_TOOL_OWNS_KEYBOARD: ReadonlySet<CommandId> = new Set<CommandId>([
  COMMAND_ID.EditCreateAnchorHere,
]);

/** 道具が戻す点を持っている間、打ちかけの無い欄でも通さないコマンド（B405）。 */
const BLOCKED_WHILE_TOOL_HOLDS_UNDO_POINT: ReadonlySet<CommandId> = new Set<CommandId>([
  ...BLOCKED_WHILE_TOOL_OWNS_KEYBOARD,
  COMMAND_ID.EditUndo,
  COMMAND_ID.EditRedo,
]);

/** 鍵盤を持ちうる板・浮いた部品・描きかけの道具の状態と、それぞれを報せる口。 */
export interface KeyboardHolders {
  readonly popoverOpenChange: (id: string) => (open: boolean) => void;
  readonly helpModalOpen: boolean;
  readonly fileModalOpen: boolean;
  readonly openToolModals: ReadonlySet<string>;
  readonly draftConfirmOpen: boolean;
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
  readonly setDraftConfirmOpen: Dispatch<SetStateAction<boolean>>;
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
  // bughunt3 — GLOBAL SHORTCUT SUSPENSION (H1 + H2). The single `suspended` signal the
  // shell threads into useShortcuts (AppShell): the global window-keydown dispatcher
  // (Ctrl+Z=EditUndo / Delete=EditDelete / Ctrl+Y=EditRedo) must STAND DOWN whenever
  // something else owns the keyboard, so it neither (H1) fires THROUGH an open modal —
  // those modals handle only Esc/Tab via React onKeyDown, which a native window listener
  // ignores — nor (H2) double-fires alongside an Add/Knife tool's OWN Ctrl+Z while
  // drawing (the global listener registers FIRST, so it would win the race and a tool-
  // side stopImmediatePropagation could not unwind the already-fired undo).
  //
  // It is derived as modalOpen || toolDrawing from the components that OWN each piece of
  // truth (教訓 5.29 単一真実源 — no duplicate phase/visibility state):
  //   - conflictState        : the U35 conflict modal (already top-level here);
  //   - helpModalOpen         : 設定/検索/バージョン/ショートカット/診断 (HelpToolsController);
  //   - fileModalOpen         : FR-107 未保存警告 / FR-106 修復 (FileOpsController);
  //   - addDrawing / knifeDrawing : an Add session past Idle / a Knife flow past Idle.
  //   - mergeDrawing / reparentDrawing : a Merge / Reparent flow past Idle (bughunt-review).
  //     These cover the FR-52 MergeOptionsDialog (a real keyboard-owning modal that
  //     handles only Esc via React onKeyDown) and the reparent flow — both were MISSED by
  //     the e63c8b9 wiring, so Ctrl+Z / Delete leaked through them to a domain op.
  // Each child reflects its own state up through a callback; this root only ORs them.
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  const [fileModalOpen, setFileModalOpen] = useState(false);
  const [addDrawing, setAddDrawing] = useState(false);
  // 分ける・穴あけ・輪郭が、選択を動かすと聞く下書きを持っている（視点を止める。B118）。
  const toolHoldsDraftRef = useRef(false);
  const onToolDraftHeldChange = useCallback((held: boolean): void => {
    toolHoldsDraftRef.current = held;
  }, []);
  const [knifeDrawing, setKnifeDrawing] = useState(false);
  const [mergeDrawing, setMergeDrawing] = useState(false);
  const [reparentDrawing, setReparentDrawing] = useState(false);
  // U25: a ring-edit session past Idle owns the keyboard (its OWN Ctrl+Z undoes a
  // vertex; a stray global Delete during a ring-delete must not fire) — 教訓 c1e5534.
  const [ringEditDrawing, setRingEditDrawing] = useState(false);
  // U27: a drill session past Idle owns the keyboard (its OWN Ctrl+Z undoes a region
  // vertex; a stray global Delete during a drill must not fire) — 教訓 c1e5534.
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
  // B64: 道具が Ctrl+Z で戻す点を持っているか。知らないあいだは「持っている」側に倒す（大域を
  // 止めるのが今までの形で、二重の取り消しを起こさない）。
  const [knifeHasUndoPoint, setKnifeHasUndoPoint] = useState(true);
  const [ringHasUndoPoint, setRingHasUndoPoint] = useState(true);
  const [drillHasUndoPoint, setDrillHasUndoPoint] = useState(true);
  // U37: an in-progress survey DRAFT owns the keyboard (its OWN Escape cancels the
  // draft; a stray global Delete during a measurement must not hit the selection).
  const [surveyDrafting, setSurveyDrafting] = useState(false);
  // Codex F1a: an OPEN right-click menu owns the keyboard too. Without this, Ctrl+Z
  // fired THROUGH the open menu and could delete the very feature the FROZEN menu
  // model still offers — a following EditProperties click then promoted a nonexistent
  // id (stale-menu 再現経路). Reported up by MapContextMenu via onOpenChange (the
  // onDrawingChange 同型); the menu's own Escape is a capture-phase listener and thus
  // suspension-independent (メニューを閉じるだけ — 選択は消さない). Side-effect by
  // design: while a menu is open the right-click PORT is suspended as well, so a
  // second right-click only closes the menu (outside-pointerdown) without opening a
  // new one — modal-consistent input ownership (段階7).
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  // A4 (c): 素性欄の「打ちかけを捨てますか」（N-04）が出ているあいだも鍵盤は確認のもの
  // である。Ctrl+K で背後に錨が増えたり、Delete で対象そのものが消えたりしないようにする
  // （教訓 5.14: 重なる UI は入力を受ける層も同時に設計する）。
  const [draftConfirmOpen, setDraftConfirmOpen] = useState(false);
  /**
   * **いま開いている「◯◯ ▾」の名前**（増分 5c / 設計書 §D.1 の `popover`）。
   *
   * 真偽値 1 個ではなく **名前の集合**にしてある。板が 2 枚以上あるとき（1 枚を開いた
   * まま別の 1 枚を開くと、閉じる報せと開く報せの順序は保証されない）、数える形だと
   * 「閉じたのに開いていることになる」「開いているのに閉じたことになる」がどちらも
   * 起きる。名前で持てば順序に依らない（教訓 5.6: 結果状態で判定する）。
   */
  const [openPopovers, setOpenPopovers] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  /**
   * **報せ口は id ごとに 1 個だけ作って使い回す**（増分 5 の手直し C4 / Opus 反証 ⑮）。
   *
   * 素直に「毎回新しい関数を返す」形にすると、それを props に持つ部品（深さ ▾・座標 ▾・
   * 表示 ▾）の要素の同一性が毎レンダー変わり、**設定欄の常設スロットが毎レンダー
   * 登録し直される** ―― 帯が毎回組み直され、地図の入力とは関係のない再レンダーが
   * オプションバー全体へ広がる（技術方針 2.3 の部分後退）。
   */
  const popoverChangeCache = useRef(new Map<string, (open: boolean) => void>());
  const popoverOpenChange = useCallback((id: string): ((open: boolean) => void) => {
    const cache = popoverChangeCache.current;
    const cached = cache.get(id);
    if (cached !== undefined) return cached;
    const fn = (open: boolean): void => {
      setOpenPopovers((prev) => {
        if (prev.has(id) === open) return prev;
        const next = new Set(prev);
        if (open) next.add(id);
        else next.delete(id);
        return next;
      });
    };
    cache.set(id, fn);
    return fn;
  }, []);
  /**
   * **いま開いている「本物のモーダル」の名前**（増分 5 の手直し A4 / GPT #5）。
   *
   * ポップオーバーと同じく **名前の集合**で持つ。真偽値を道具の数だけ並べると、足すたびに
   * `modalOwnsKeyboard` の OR 鎖へ 1 項目ずつ書き足す作業が要り、実際に
   * `MergeOptionsDialog` と `InheritorModal` が **抜けたまま**だった ―― どちらも本物の
   * モーダルなのに「対象を持っている」という理由だけで下書き扱いになっていたので、
   * 素性の入力や継承先の選択の途中で Ctrl+S / Ctrl+N / Ctrl+O が背後で走った。
   *
   * 名前で持てば、道具が増えても直すのは「その道具が `onModalChange` を配線する」の
   * 1 か所だけになる（教訓 5.6: 順序に依らない結果状態で持つ）。
   */
  const [openToolModals, setOpenToolModals] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  // 報せ口は id ごとに 1 個だけ作って使い回す（`popoverOpenChange` と同じ理由）。
  const toolModalChangeCache = useRef(new Map<string, (open: boolean) => void>());
  const toolModalChange = useCallback((id: string): ((open: boolean) => void) => {
    const cache = toolModalChangeCache.current;
    const cached = cache.get(id);
    if (cached !== undefined) return cached;
    const fn = (open: boolean): void => {
      setOpenToolModals((prev) => {
        if (prev.has(id) === open) return prev;
        const next = new Set(prev);
        if (open) next.add(id);
        else next.delete(id);
        return next;
      });
    };
    cache.set(id, fn);
    return fn;
  }, []);
  return {
    popoverOpenChange,
    helpModalOpen,
    fileModalOpen,
    openToolModals,
    draftConfirmOpen,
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
    setDraftConfirmOpen,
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
  };
}

/** {@link useKeyboardOwnership} が組み立て（App.tsx）から受け取るもの。 */
export interface KeyboardOwnershipDeps extends Pick<
  KeyboardHolders,
  | 'helpModalOpen'
  | 'fileModalOpen'
  | 'openToolModals'
  | 'draftConfirmOpen'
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
  /** 道具の点戻しが登録されているか（メニューの「元に戻す」が点を戻す間だけ真）。 */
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
  /** 打ちかけの無い欄でも大域へ通さないコマンド（B405。`useShortcuts` の同名の口へ渡す）。 */
  readonly editablePassthroughBlocked: ReadonlySet<CommandId> | undefined;
  readonly onSuspendedShortcut: (id: CommandId, stroke: ToolKeyStroke) => boolean;
  /** つまみに焦点があって止めた打鍵の理由を出す（B404 の残り）。 */
  readonly onSliderShortcut: (id: CommandId) => boolean;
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
  draftConfirmOpen,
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
  /**
   * **メニューバーが開いているか**（増分 5 の手直し A4 / GPT #3）。標準メニューは
   * `openKey` を自分の中に閉じていて、開いていることを誰にも報せていなかった。
   * だから **メニューを開いたまま Ctrl+Z / Delete を押すと背後の地図が編集され**、
   * Escape は大域の側が先に動いて「選択解除とメニュー閉鎖」が同時に起きた。
   */
  const [menuBarOpen, setMenuBarOpen] = useState(false);
  const [railMenuOpen, setRailMenuOpen] = useState(false);
  // 鍵盤を持っているのが「ダイアログ」なのか「道具」なのかを分けて数える（増分 3）。
  // 止める理由が違えば、止めている間に通してよいものも違う。
  const blockingDialogOpen =
    conflictState !== null ||
    helpModalOpen ||
    fileModalOpen ||
    // 道具が出した本物のモーダル（結合の選択板・継承先の板・新地物の素性入力・
    // 追加の「捨てますか」）。増分 5 の手直し A4。
    openToolModals.size > 0 ||
    draftConfirmOpen;
  const modalOwnsKeyboard = blockingDialogOpen || contextMenuOpen || menuBarOpen || railMenuOpen ||
    // 増分 4: 「どこへでも移動」（Ctrl+P）が開いている間は、打鍵はその入力欄のもの。
    // 開いたまま Ctrl+Z が背後へ抜けると、打っている最中に世界が巻き戻る（教訓 5.14）。
    jumpOpen;
    // NOTE（司令塔の決定 (13)）: 板ごとの真偽値をここへ書き足すのはやめた。増分 7 で
    // 足した板 5 枚（素性欄の削除・錨の削除・複数頂点の削除・輪郭の削除・まとめて種別）
    // が **まるごと書き漏れて**いて、板の上で Delete を押すと板が 2 枚重なり、Ctrl+Z が
    // 背後で走った。いまはどの板も `useModalRegistration` で自分から名乗り、
    // `openToolModals` に載る。板を足す人が直すのは「その板へ `onModalChange` を配線する」
    // 1 か所だけになる（`modal-registration.test.tsx` が名乗り漏れを総当たりで見る）。
  const toolOwnsKeyboard =
    addDrawing ||
    knifeDrawing ||
    mergeDrawing ||
    reparentDrawing ||
    ringEditDrawing ||
    drillDrawing ||
    surveyDrafting;
  /**
   * **鍵盤の持ち主**（設計書 §D.1 / §D.4、結合点 #5。増分 5c）。
   *
   * 旧版はここが **11 項目を手で OR した 1 つの真偽値**で、足すたびに「止める条件・
   * 通す集合・断りを出す条件」の 3 か所を同時に直す必要があった。実際に穴が空いて
   * いて、**所属変更の確定直後の Ctrl+Z が無反応**（報告 04 §3.5）だったのはこれが
   * 原因である ―― 道具を構えているだけで全部止まっていた。
   *
   * いまは「いちばん前に居るのは誰か」を 1 つの値に畳み、そこから可否を表で決める
   * （`shell/focus-owner.ts`）。**新しい板を足すときに直すのはこの入力 1 か所だけ。**
   */
  const textFocused = useTextFocused();
  const focusOwner = deriveFocusOwner({
    modalOpen: modalOwnsKeyboard,
    popoverOpen: openPopovers.size > 0,
    textFocused,
    toolDrawing: toolOwnsKeyboard,
    // `none`（まだ誰も持っていない）は **地図が載る前**のためにある値である。
    // 渡さないと `none` が永久に出ず、6 値のうち 1 つが死んだ語彙になる
    // （増分 5 の手直し A4 / GPT の「`none` は mapReady を渡すか消す」）。
    mapReady,
  });
  const shortcutsSuspended = suspendsShortcuts(focusOwner);
  /**
   * **道具が鍵盤を持っている間でも保存だけは通す**（増分 3。増分 1 の申し送り
   * 「追加モードで入力層が出ているあいだは Ctrl+S が届かない」）。
   *
   * 作図中の下書きはプロジェクトの一部ではないので、保存しても失われるものは無い。
   * 逆に**ダイアログが持っているときは通さない** ―― 確認の背後で保存が走ると、
   * 「何に対して答えたのか」が分からなくなる。
   */
  //
  // **B64 / Fable #8: 戻す点を持たない局面では、取り消しは大域へ譲る**。手順のある道具は
  // 「対象を掴んでいる」ことが下書きにあたるので鍵盤の持ち主は `tool-drawing` になるが、点を
  // 打つ前は **1 つ戻す相手が無い**。大域を止めると Ctrl+Z / Ctrl+Y は **誰にも受けられず、
  // 画面にも何も出なかった**。止める理由（道具の Ctrl+Z と二重に走らせない＝bughunt3 H2）が
  // この局面には無いので、通す。所属変更と結ぶには戻す点がそもそも無い。分ける・輪郭・穴あけは
  // 点があるかを自分で報せる（`onUndoPointChange`）。追加と測量は今までどおり止める。
  // 板が出れば持ち主は `modal` になってここは閉じる。取り消しで掴んだ面が消えると、分ける・
  // 輪郭・穴あけは年を動かしたときと同じ見張りで手放す。所属変更と結ぶは確定の直前に対象を
  // 洗い直す（`planMovedTargets` / `validateMergePreconditions`）。
  const toolHoldsUndoPoint =
    addDrawing ||
    surveyDrafting ||
    (knifeDrawing && knifeHasUndoPoint) ||
    (ringEditDrawing && ringHasUndoPoint) ||
    (drillDrawing && drillHasUndoPoint);
  // 分割・穴あけの名前入力段は、欄の中（下の `editablePassthroughBlocked`）と
  // メニューでは大域の履歴を取り消す。欄の外でも同じにする: この段では点戻しの
  // 登録が無く（`toolPointUndoAvailable` が偽）、名前入力段まで「戻す点あり」と
  // 数える `toolHoldsUndoPoint` で止めると Ctrl+Z だけ何も起きなかった（B393、
  // 所有者の答え 2026-12-23「イ」）。点を打っている間は登録があるので二重に
  // 戻らない。追加・測量・輪郭が戻す点を持つ間は今までどおり止める。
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
  // **文字の欄に焦点があると、持ち主は `text` になって道具が隠れる**（B405）。
  // その間も道具の点は残っているので、「打ちかけの無い欄では Ctrl+Z・Ctrl+K を
  // 大域へ通す」緩和だけは、道具の状態で止める。止めるのは、道具の点戻しが
  // 登録されている間（＝メニューの「元に戻す」が点を戻す間）だけにする。
  // 分割・穴あけの後の名前入力段では登録が無く、メニューは大域の履歴を取り消すので、
  // まだ文字を打っていない欄の Ctrl+Z も同じく大域へ通す（所有者の答え
  // 2026-12-23「イ」、B393）。名前入力段まで「戻す点あり」と数える
  // `toolHoldsUndoPoint` で止めると、Ctrl+Z だけ何も起きず理由も出なかった。
  // 錨を作る（Ctrl+K）は、道具が対象を掴んでいる間は地図に焦点があっても
  // 止まるので、欄の中でも同じにする。
  const editablePassthroughBlocked = toolPointUndoAvailable
    ? BLOCKED_WHILE_TOOL_HOLDS_UNDO_POINT
    : toolOwnsKeyboard
      ? BLOCKED_WHILE_TOOL_OWNS_KEYBOARD
      : undefined;
  /**
   * **止めている間に押された打鍵の理由を出す**（増分 3。現状.md B28 の第 2 の理由 /
   * 「打ちかけの確認中に Ctrl+K を押したとき、止まるだけでなく理由を出す」）。
   *
   * ダイアログ・板・道具の下書きが鍵盤を持っているときに渡す（`explainsRefusal`）。何を言うか、
   * 黙るかは `shortcutRefusalOf` が決める: Escape はどの持ち主でも閉じる・捨てる打鍵なので黙り、
   * 道具が持っているときは道具が自分で受ける Ctrl+Z なども黙る（断ると、実際に効いているのに
   * 「使えません」と言う嘘になる）。道具が受けない `U` や Delete は、以前は黙って止まっていた（B141）。
   */
  const onSuspendedShortcut = useCallback(
    (id: CommandId, stroke: ToolKeyStroke): boolean => {
      // **止めている理由が違えば、次の一手も違う**（増分 5 の手直し A4）。確認は
      // 「答える」、板は「閉じる（Esc）」、道具は「確定するかやめる」である。同じ文を使い回すと、
      // 板を開いている利用者に「答えるべき確認」を探させることになる。
      // 道具が受ける打鍵かは、作業中の道具とその打鍵の組み合わせで決める（B141 の手直し）。
      const refusal = shortcutRefusalOf(focusOwnerRef.current, id, stroke, draftingToolsRef.current);
      if (refusal === null) return false;
      const label = MENU_ITEM_LABELS[id];
      // 止めた打鍵は何も変えていないので、直前の結果のボタン（「測量の線を消しました［戻す］」の
      // ［戻す］）は残す（統合 8A〜8D の継ぎ目の検証 1-1）。
      statusMessageStore.refusalKeepingAction(
        refusal === SHORTCUT_REFUSAL.Popover
          ? APP_STRINGS.shortcutBusyPopover(label)
          : refusal === SHORTCUT_REFUSAL.Tool
            ? APP_STRINGS.shortcutBusyTool(label)
            : APP_STRINGS.shortcutBusy(label),
      );
      return true;
    },
    [statusMessageStore],
  );
  /**
   * **つまみに焦点があって止めた打鍵の理由を出す**（B404 の残り）。
   *
   * 止めるのは決まりどおり（触っているつもりで背後の地物が消える事故を防ぐ）で、
   * 理由が出ないことだけが残っていた。出口は Escape で焦点を外すこと。
   * 板・ダイアログ・道具が止めている間は呼ばれない（そちらの理由が優先される）。
   */
  const onSliderShortcut = useCallback(
    (id: CommandId): boolean => {
      statusMessageStore.refusalKeepingAction(
        APP_STRINGS.shortcutBusySlider(MENU_ITEM_LABELS[id]),
      );
      return true;
    },
    [statusMessageStore],
  );
  // fr96: 右クリックの口が読む ref へ、鍵盤の持ち主を毎レンダー写す（命令的に作られた
  // 口が常に現在値を見るようにするため。教訓 5.6: 古い写しを掴まない）。
  //
  // **増分 5c: 右クリックは「ダイアログが持っているとき」だけ止める**（設計書 §D.4 の
  // 表 / §I.3 の原則①「いつでも開ける ―― 道具を持っている間も」）。旧版は打鍵の門と
  // 同じ 1 本の真偽値を使い回していたので、**道具を構えているあいだ右クリックが
  // 死んでいた**。止める理由が違うものを同じ値で決めない（教訓 5.30）。
  //
  // **増分 5 の手直し A1: 判定を口の側へ移した。** 「捨てる」と「昇格させない」は別の
  // ふるまいなので、ここで真偽値へ潰さず、持ち主そのものを渡す。
  focusOwnerRef.current = focusOwner;
  // 作業中の道具（止めた打鍵を道具が自分で受けるかを、断る前に見る。B141 の手直し）。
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
  // 確認の板が開いた瞬間を地図の入力へ知らせる（B114 の検証。押している最中の押下を畳む）。判定は
  // 右クリックを止めるのと同じ 1 本。描画の確定と同時に走らせ、次のポインタの合図より必ず先に畳む。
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
