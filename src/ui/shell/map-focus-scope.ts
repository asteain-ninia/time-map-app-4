// UI layer (shell): **地図に焦点があるときだけ効く打鍵**（増分 8C の手直し / GPT #2。設計書 §I.2）。
//
// 設計書 §I.2 は道具の打鍵（`U` で測る）を「地図にフォーカスがあるときのみ」としている。
// ところが地図そのものは焦点を持たない（`map-input-layer` は tabIndex を持たず、地図を押すと
// 焦点は本文 `body` へ移る）ので、「地図に焦点がある」を直接は判定できない。そこで次のように
// 近づける（実装者の判断。配下 README の B-3）:
//
//   効く:   焦点がどこにも無い（`body` / `html`）＝地図を押した直後・起動直後
//           焦点が地図の区画（`.map-area`。地図の上の浮いた操作を含む）の中にある
//           焦点が道具のレール（`.toolbar`）の中にある ―― 「📏 測る」を押した直後に `U` で
//           終えられるように（レールは道具そのものの置き場で、文字や行を扱う区画ではない）
//   効かない: 一覧・素性欄・時刻レール・オプションバー・メニューなど、それ以外の区画に焦点がある
//
// 入力欄（文字を打つ欄・つまみ）はこれより前に、打鍵の割り振りの入口が止めている。
// 打鍵の割り振り（`useShortcuts`）だけがこの関門を見る ―― メニューの項目から選んだときは
// 焦点の場所に依らず効く（メニューは押した場所が意図そのものだから）。

import { COMMAND_ID, type CommandId } from './commands';
import { TOOL_KEY_COMMANDS } from './tools';

/** 地図に焦点があるとき（上の「効く」）だけ打鍵で効くコマンド。 */
export const MAP_FOCUS_ONLY_COMMANDS: ReadonlySet<CommandId> = new Set<CommandId>([
  COMMAND_ID.ToolsSurvey,
  // 道具の単一キー（B65 / 設計書 §I.2）。`Shift+F`（面）は大域のままなので入らない。
  ...TOOL_KEY_COMMANDS.filter((c) => c.mapFocusOnly).map((c) => c.commandId),
]);

/**
 * **押しっぱなし（キーリピート）で繰り返さない** 打鍵（増分 8C の手直し / 反証 #5）。
 * 「持つ／終える」の切り替えは、押しっぱなしだと回数の偶奇で最後の状態が毎回変わる。
 */
export const NO_REPEAT_COMMANDS: ReadonlySet<CommandId> = new Set<CommandId>([
  // Escape は 1 回の打鍵で 1 段だけ戻る（B491）。ダイアログを閉じた Escape の繰り返し入力が届いて選択を
  // 外し、道具まで解除されると、戻ったばかりの対象が消えてしまう。道具側の段階は `useToolKeydown.ts` が同じ
  // 規則で止める。
  COMMAND_ID.EditDeselect,
  COMMAND_ID.ToolsSurvey,
  // 閲覧のみと編集可能の切り替え（Ctrl+L）。
  COMMAND_ID.ViewToggleViewMode,
  // グリッドの表示の切り替え（G）。
  COMMAND_ID.ViewToggleGrid,
  // 再生と一時停止の切り替え（Space）。
  COMMAND_ID.TimeTogglePlay,
  // 歴史の錨の作成（Ctrl+K）。繰り返しは「すでに歴史の錨があります」と断られ、作成した結果の文を上書きする。
  COMMAND_ID.EditCreateAnchorHere,
  // 保存と名前を付けて保存（Ctrl+S・Ctrl+Shift+S）。保存の繰り返しは「変更はありません」と断られ、保存した結果の文を上書きする。
  COMMAND_ID.FileSave,
  COMMAND_ID.FileSaveAs,
  // F10 で元の場所へ戻った直後の繰り返しが、もう一度メニューバーへ移す。
  COMMAND_ID.ViewFocusMenuBar,
  // 道具の単一キーも押しっぱなしで繰り返さない（B65）。道具を選択するだけなので繰り返しても状態は
  // 変わらないが、描きかけを捨てる確認ダイアログが出たあとに繰り返し入力が届かないようにする。
  ...TOOL_KEY_COMMANDS.filter((c) => c.mapFocusOnly).map((c) => c.commandId),
]);

/**
 * **道具が鍵盤を持っているあいだ**（止めている間に通す集合だけが効くとき）に限って、押しっぱなしで
 * 繰り返さない打鍵（B64）。道具の点を戻し切った打鍵の続きが、そのまま確定済みの編集を取り消してしまう。
 * 通常の経路の Ctrl+Z の押しっぱなしは今までどおり繰り返す ―― 止める理由が違うので集合は分け
 * （§5.30）、判定は {@link refusesKeyRepeat} の 1 本に寄せる。
 */
const NO_REPEAT_WHILE_SUSPENDED_COMMANDS: ReadonlySet<CommandId> = new Set<CommandId>([
  COMMAND_ID.EditUndo,
  COMMAND_ID.EditRedo,
]);

/**
 * 押しっぱなし（`KeyboardEvent.repeat`）の打鍵を無視するか。「押しっぱなしで繰り返さない」の
 * 規則はここ 1 か所（上の 2 つの集合）にまとめている。`suspended` は道具がキーボード入力を受け
 * 持っているあいだ（`useShortcuts` の `suspended`）。
 */
export function refusesKeyRepeat(id: CommandId, suspended: boolean): boolean {
  return NO_REPEAT_COMMANDS.has(id) || (suspended && NO_REPEAT_WHILE_SUSPENDED_COMMANDS.has(id));
}

/** 地図の区画と、道具のレール（上の説明）。 */
const MAP_FOCUS_SCOPE_SELECTOR = '.map-area, .toolbar';

/**
 * 打鍵を受けた要素（`KeyboardEvent.target` ＝焦点のある要素）が「地図に焦点がある」に
 * 当たるか。焦点がどこにも無い（本文・文書そのもの・null）も当たるとする。
 */
export function focusIsOnMap(target: EventTarget | null): boolean {
  if (target === null) return true;
  if (typeof Element === 'undefined' || !(target instanceof Element)) return true;
  const doc = target.ownerDocument;
  if (target === doc.body || target === doc.documentElement) return true;
  return target.closest(MAP_FOCUS_SCOPE_SELECTOR) !== null;
}
