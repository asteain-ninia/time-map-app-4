// いまキーボードを受け取っているもの。上にあるものが優先する（Escape の順と同じ）。
//
//   - modal: ダイアログ・右クリックメニュー・メニューバー
//   - popover: 「◯◯ ▾」のパネル・時刻の吹き出し・頂点の候補一覧
//   - text: 文字の入力欄
//   - tool-drawing: ツールが下書きを持っている
//   - map: それ以外
//   - none: 地図が出る前。`map` はすべてのキーを通すので分けている
//
// ダイアログやパネルを足すときは、{@link deriveFocusOwner} の入力に加える。

import { COMMAND_ID, type CommandId } from './commands';
import { toolReceivesKey, type DraftingTool, type ToolKeyStroke } from './tool-keys';

export const FOCUS_OWNER = {
  Modal: 'modal',
  Popover: 'popover',
  /** 文字入力欄・一覧のその場編集。 */
  Text: 'text',
  /** 道具が下書き（打った点・分断線・掴んだ対象）を持っている。 */
  ToolDrawing: 'tool-drawing',
  /** 既定。地図・一覧・時刻レールが鍵盤を持っている。 */
  Map: 'map',
  /** まだ誰も持っていない（地図が載る前）。 */
  None: 'none',
} as const;

export type FocusOwner = (typeof FOCUS_OWNER)[keyof typeof FOCUS_OWNER];

/** 何が開いているか。優先の順は {@link deriveFocusOwner} が決める。 */
export interface FocusOwnerInput {
  /** 確認・作業ダイアログ・右クリックメニュー・メニューバーのどれかが開いている。 */
  readonly modalOpen: boolean;
  /** 「◯◯ ▾」の板・時刻レールの吹き出し・頂点の候補一覧のどれかが開いている。 */
  readonly popoverOpen: boolean;
  /** 文字入力欄・その場編集に焦点がある。 */
  readonly textFocused: boolean;
  /** 道具が下書きを持っている（打った点がある・対象を掴んでいる）。 */
  readonly toolDrawing: boolean;
  /** 地図が載っている（載る前は `none`）。既定は true。 */
  readonly mapReady?: boolean;
}

export function deriveFocusOwner(input: FocusOwnerInput): FocusOwner {
  if (input.modalOpen) return FOCUS_OWNER.Modal;
  if (input.popoverOpen) return FOCUS_OWNER.Popover;
  if (input.textFocused) return FOCUS_OWNER.Text;
  if (input.toolDrawing) return FOCUS_OWNER.ToolDrawing;
  if (input.mapReady === false) return FOCUS_OWNER.None;
  return FOCUS_OWNER.Map;
}

/**
 * アプリ全体のショートカットを止めるか。
 *
 * `text` はここでは止めない（`focus-guard` が、未確定の入力の有無を見て決める）。`tool-drawing`
 * は、ツール自身の Ctrl+Z と二重に動くので止める。
 */
export function suspendsShortcuts(owner: FocusOwner): boolean {
  switch (owner) {
    case FOCUS_OWNER.Modal:
    case FOCUS_OWNER.Popover:
    case FOCUS_OWNER.ToolDrawing:
      return true;
    case FOCUS_OWNER.Text:
    case FOCUS_OWNER.Map:
    case FOCUS_OWNER.None:
      return false;
  }
}

/** 右クリックを止めるか。ツールを使っている間も開ける。 */
export function suspendsContextMenu(owner: FocusOwner): boolean {
  return owner === FOCUS_OWNER.Modal;
}

/**
 * 右クリックした地物を選んでよいか。ツールが下書きを持っている間は選ばない（選ぶと下書きが捨て
 * られる）。
 *
 * `FocusOwner` でなく下書きの有無を見る。形を確定して名前を打っている間は `text` になるので、
 * `owner !== 'tool-drawing'` では見落とす。
 */
export function promotesOnContextMenu(input: Pick<FocusOwnerInput, 'toolDrawing'>): boolean {
  return !input.toolDrawing;
}

/** 止めた理由を利用者に出すか。文はキーごとに {@link shortcutRefusalOf} が決める。 */
export function explainsRefusal(owner: FocusOwner): boolean {
  return (
    owner === FOCUS_OWNER.Modal ||
    owner === FOCUS_OWNER.Popover ||
    owner === FOCUS_OWNER.ToolDrawing
  );
}

/** 止めた打鍵に添える断りの種類。次の一手が違うので、文も違う。 */
export const SHORTCUT_REFUSAL = {
  /** 確認・ダイアログに答える。 */
  Modal: 'modal',
  /** 開いている板を閉じる（Esc）。 */
  Popover: 'popover',
  /** 道具の作業を確定するか、Esc でやめる。 */
  Tool: 'tool',
} as const;

export type ShortcutRefusal = (typeof SHORTCUT_REFUSAL)[keyof typeof SHORTCUT_REFUSAL];

/**
 * 止めたキーに出す文。出さないなら null。
 *
 * Escape と、ツールが自分で受けるキー（`toolReceivesKey`）には出さない。コマンドの単位では
 * 決められない。ツールが受けるのは Ctrl+Z だけで、Ctrl+Y や Shift・Alt の付いたものは
 * 受けないため。
 */
export function shortcutRefusalOf(
  owner: FocusOwner,
  id: CommandId,
  stroke?: ToolKeyStroke,
  draftingTools: readonly DraftingTool[] = [],
): ShortcutRefusal | null {
  if (id === COMMAND_ID.EditDeselect) return null;
  switch (owner) {
    case FOCUS_OWNER.Modal:
      return SHORTCUT_REFUSAL.Modal;
    case FOCUS_OWNER.Popover:
      return SHORTCUT_REFUSAL.Popover;
    case FOCUS_OWNER.ToolDrawing:
      return stroke !== undefined && draftingTools.some((tool) => toolReceivesKey(tool, stroke))
        ? null
        : SHORTCUT_REFUSAL.Tool;
    case FOCUS_OWNER.Text:
    case FOCUS_OWNER.Map:
    case FOCUS_OWNER.None:
      return null;
  }
}
