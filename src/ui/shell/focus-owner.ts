// UI 層（U20 / shell）: いまキーボードを受け取っているもの（`focusOwner`。設計書 §D.1 / §D.4）。
//
// 1 つの値にまとめ、その値から「何を通すか」を決める。新しいダイアログや板を足すときは、{@link deriveFocusOwner} の
// 入力に加えるだけでよい。
//
// 順序に意味がある（設計書 §D.4 の Esc の順と同じ）。上にあるものが受け取る。
//
//     modal（確認・作業ダイアログ・右クリックメニュー・メニューバー）
//     popover（「◯◯ ▾」の板と吹き出し。深さ／表示／吸着／座標／≫／時刻レールの吹き出し／頂点の候補一覧 の 7 つ）
//     text（文字入力欄・一覧のその場編集）
//     tool-drawing（道具が下書きを持っている）
//     map（既定）
//
// `none` は、地図が載る前で、まだ誰も受け取っていないとき。`map` は打鍵を全部通すので、分けておかないと、行き先の無い
// 打鍵を通してしまう。

import { COMMAND_ID, type CommandId } from './commands';
import { toolReceivesKey, type DraftingTool, type ToolKeyStroke } from './tool-keys';

/** 鍵盤の持ち主の語彙（設計書 §D.1 の 6 値）。 */
export const FOCUS_OWNER = {
  /** 確認・作業ダイアログ、右クリックメニュー、メニューバー。 */
  Modal: 'modal',
  /** 「◯◯ ▾」の板（深さ・表示・吸着・座標・設定欄の畳み「≫」）・時刻レールの吹き出し・頂点の候補一覧。 */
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

/** 導出の入力。呼び出し側は、何が開いているかを並べるだけでよい。順序は {@link deriveFocusOwner} が決める。 */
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

/** 設計書 §D.1 の導出式そのもの。 */
export function deriveFocusOwner(input: FocusOwnerInput): FocusOwner {
  if (input.modalOpen) return FOCUS_OWNER.Modal;
  if (input.popoverOpen) return FOCUS_OWNER.Popover;
  if (input.textFocused) return FOCUS_OWNER.Text;
  if (input.toolDrawing) return FOCUS_OWNER.ToolDrawing;
  if (input.mapReady === false) return FOCUS_OWNER.None;
  return FOCUS_OWNER.Map;
}

/**
 * アプリ全体のショートカットを止めるか（設計書 §D.4 の表の「Ctrl+Z / Delete」の列）。
 *
 * - `map`: 通す。
 * - `text`: ここでは止めない。止めるのは `focus-guard` で、打ちかけの無い欄では通す。
 * - `tool-drawing`: 止める。道具自身の Ctrl+Z（打った点を 1 つ戻す）と二重に効かせない。
 * - `popover`: 止める。開いている板の中の操作で、背後の地物を書き換えない。
 * - `modal`: 止める。確認の間は、背後の状態を変えない。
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

/**
 * 右クリックを止めるか（設計書 §D.4 の表の「右クリック」の列）。止めるのはダイアログのときだけ。道具を持っている間も
 * 開ける（設計書 §I.3 の原則①）。
 */
export function suspendsContextMenu(owner: FocusOwner): boolean {
  return owner === FOCUS_OWNER.Modal;
}

/**
 * 右クリックで、押した地物を選んでよいか。
 *
 * ふつうは選んでからメニューを開き、［削除］などが右クリックした地物に効くようにする（教訓 5.11）。道具が下書きを
 * 持っている間は、メニューは開くが、選択は変えない（設計書 §I.3 の原則①）。変えると、追加の道具が下書きを捨てる。
 *
 * `FocusOwner` ではなく、下書きを持っているかをそのまま見る。形を確定して名前を打っている間は、受け取るものが `text` に
 * なるので、`owner !== 'tool-drawing'` では下書きを見落とす。
 */
export function promotesOnContextMenu(input: Pick<FocusOwnerInput, 'toolDrawing'>): boolean {
  return !input.toolDrawing;
}

/**
 * 操作を止めた理由を利用者に表示するかどうか。ダイアログ・板・道具の下書きが入力を受け取っているときに表示する。
 * 何を表示するか（表示しないか）は、{@link shortcutRefusalOf} がキー入力ごとに決める。道具が自分で処理するキー
 * 入力には表示しない（B141）。
 */
export function explainsRefusal(owner: FocusOwner): boolean {
  return (
    owner === FOCUS_OWNER.Modal ||
    owner === FOCUS_OWNER.Popover ||
    owner === FOCUS_OWNER.ToolDrawing
  );
}

/** 止めた打鍵に添える断りの種類（B141）。次の一手が違うので、文も違う。 */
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
 * 止めた打鍵に出す文（B141）。出さないなら null。
 *
 * Escape は、板を閉じるか下書きを捨てる打鍵なので、いつも出さない。道具が受け取っているときは、その打鍵の組み合わせを
 * 道具が自分で受けるなら出さない（`tool-keys.ts` の `toolReceivesKey`）。「取り消し」のようなコマンドの単位では決め
 * られない。道具が受けるのは Ctrl+Z／⌘Z だけで、Ctrl+Y や、Shift・Alt の付いたものは受けない。
 *
 * 戻す点が無いときの取り消しとやり直しは、アプリ全体へ通す（`useKeyboardOwnership.ts` の
 * `HISTORY_AND_SAVE_WHILE_NO_UNDO_POINT`）ので、ここには来ない。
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
