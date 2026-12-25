// UI layer (U20 / shell): the SINGLE editing-permission gate (教訓 5.13).
//
// 教訓 5.13「表示専用モードでは編集経路を一括無効化する」(引用):「表示専用モード
// では、編集 UI・編集メニュー項目・編集ショートカットを同じ権限判定で一括無効化
// する。部品ごとに個別判定を書くと、見た目だけ非表示でショートカットや右クリック
// 操作が残る。モード境界は共通ヘルパーまたは状態機械で表現する。」
//
// 適用: this module defines ONE predicate — `canEdit(mode)` — that every edit
// surface (toolbar edit buttons, edit menu items, edit shortcuts, context-menu
// edit items) consults to decide enabled/disabled. No widget writes its own
// view-only check. The permission axis is SEPARATE from the mode axis: View is
// the not-editable state; Add/Edit are editable (FR-42: 表示モードは編集/追加
// モードと干渉しない別軸).

import { EDIT_MODE, type EditMode } from '../state/session';
import { COMMAND_ID, type CommandId } from './commands';
import { TOOL_KEY_COMMANDS } from './tools';

/**
 * The one editing-permission predicate. True iff the current mode permits any
 * editing action. View mode (= display-only) returns false; Add/Edit return
 * true. Every edit-gated surface derives enabled/disabled from THIS function so
 * there is no second, drifting view-only check anywhere (教訓 5.13).
 */
export function canEdit(mode: EditMode): boolean {
  return mode !== EDIT_MODE.View;
}

/**
 * Commands that mutate the document and therefore must be disabled in
 * display-only mode (教訓 5.13). View-only commands (open, zoom, view-mode
 * toggle, help, settings) are NOT in this set and stay available while viewing.
 * Membership is declared once here so menu items and shortcuts share it
 * (§4 単一の真実源).
 *
 * K-6 の但し書き: 「設定を開く」(ToolsSettings) は**この集合に入れない**。読むだけでも
 * 設定は読めるべきだからで、代わりに開いた先のダイアログが同じ {@link canEdit} を受け取り、
 * プロジェクト設定（＝保存ファイルの中身, FR-109）の部品と確定処理を塞ぐ。つまり
 * 「コマンド 1 個丸ごと殺す」で足りる経路だけがここに載り、「入口は開けたまま中身の一部
 * だけ塞ぐ」経路は同じ `canEdit` を引数で受け取る形で塞ぐ。**判定は 2 つに分かれていない**
 * — どちらも下の {@link canEdit} 1 本を読む。
 *
 * **上部バーのグリッド表示トグル (`ui/map/GridToggleControl.tsx`) は、この形の仲間では
 * ない**（2026-09-06、増分 5 の手直し E4 でコメントを実物に合わせた。旧版は「これも同じ
 * `canEdit` を引いて無効化している」と書いていたが、現物はそうなっていない）。あのボタンは
 * 2026-09-04 の再修正で **セッション限りの上書き** (`SessionState.gridVisibleOverride`) だけを
 * 書くようになった ―― 保存ファイルには入らないので、「読むだけ」でも押せてよく、実際に
 * `canEdit` を一度も読まない。保存される既定値を変えられるのは設定ダイアログのグリッド項目
 * だけで、そちらが `canEdit` を受け取る側である。
 */
const EDITING_COMMANDS: ReadonlySet<CommandId> = new Set<CommandId>([
  COMMAND_ID.EditUndo,
  COMMAND_ID.EditRedo,
  COMMAND_ID.EditDelete,
  // **HB5-4 は覆した**（裁定 N-4(A)、2026-09-03。増分 5b で実装）。旧版は「選択解除は
  // 編集の文脈の操作だから、表示専用では Escape ごと止める」としてこの集合に入れて
  // いた。所有者の裁定は「**読むだけでも選べる・読める・直せない**」なので、選んだ
  // ものを **外す手** も要る ―― 入れる手だけあって出す手が無いのは行き止まりである。
  // 覆す範囲は「選択解除だけ」で、それ以外の編集は止まったままである
  // （`COMMAND_ID.EditDeselect` はここに **入れない**）。
  // 「この年に歴史の錨を作成」は保存形式を書き換えるので、読むだけでは押せない
  // （増分 1 の関門を、増分 2 で増えた編集経路にも必ず通す）。
  COMMAND_ID.EditCreateAnchorHere,
  COMMAND_ID.EditAnchorItems,
  // 道具を構えるのは編集経路そのもの（構えた先で地物が増えたり形が変わったりする）。
  // 読むだけでは押せない（K-6。増分 1 で塞いだ 10 経路と同じ関門を、鍵盤の経路にも
  // 必ず通す）。「選択」も道具のレールのボタンと同じく読むだけでは構えられない。
  // 対応表（`tools.ts`）から全部入れるので、道具の打鍵を足したときに漏れない。
  ...TOOL_KEY_COMMANDS.map((c) => c.commandId),
  // 「一覧で名前を直す」（F2）は名前を書き換える編集経路（2026-09-06、2 回目の手直し）。
  // ここに無かったので **読むだけでもメニューにも Ctrl+P の候補にも出て**、押して
  // 初めて一覧の側（`FeatureLedger` の `editable` 判定）が断っていた ―― 「出るなら
  // 起きる」の違反である。ここへ入れると メニュー・F2・Ctrl+P の 3 経路が同時に閉じる。
  // **送り（Alt+↑ / Alt+↓）は入れない** ―― 読むだけでも順に見ていく操作だからである。
  COMMAND_ID.ListRename,
]);

/** True if the command is an editing command gated by the permission axis. */
export function isEditingCommand(id: CommandId): boolean {
  return EDITING_COMMANDS.has(id);
}

/**
 * The single enabled-resolution for a command id, shared by menu items, toolbar
 * buttons and shortcuts (受け入れ基準 7 / 9; 教訓 5.13). A command is enabled
 * iff: (1) it is registered AND runnable (its dynamic gate, e.g. undo
 * availability FR-74, passes), AND (2) if it is an editing command, the
 * permission axis allows editing. Editing shortcuts and editing menu items thus
 * disable together — there is no path where the menu looks disabled but the
 * shortcut still fires.
 */
export interface EnabledInput {
  /** Whether the command is registered AND its dynamic canRun gate passes. */
  readonly runnable: boolean;
  /** The current mode (drives the permission axis). */
  readonly mode: EditMode;
}

export function resolveCommandEnabled(id: CommandId, input: EnabledInput): boolean {
  if (!input.runnable) return false;
  if (isEditingCommand(id) && !canEdit(input.mode)) return false;
  return true;
}

/**
 * **断った理由が「読むだけだから」か**（増分 5 の手直し E3 / バグ狩り #14）。
 *
 * 押せない理由は 2 つ重なりうる ―― 「読むだけだから」と「いまの状況では意味が無いから」
 * である。旧版は後者を先に答えていたので、**鍵を閉じたままの Ctrl+K が「0 年にはすでに
 * 錨があります」と答えた**。本当の理由は「読むだけだから」で、鍵を開ければ話が変わる。
 *
 * **利用者が次に打てる手が変わるほうの理由を先に言う**（設計書 §H.5）。「読むだけ」は
 * 鍵 1 つで解ける ―― そちらを先に見せないと、鍵に気づかないまま年を動かして回ることになる。
 */
export function isViewOnlyRefusal(id: CommandId, mode: EditMode): boolean {
  return isEditingCommand(id) && !canEdit(mode);
}
