// UI layer (shell): **道具の作業中に、道具が自分で受ける打鍵**の唯一の置き場（B141 の手直し）。
//
// 道具が下書き（打った点・分断線・掴んだ対象）を持っているあいだ、大域の打鍵の割り振りは止まる
// （`focus-owner.ts` の `suspendsShortcuts`）。止めた打鍵には理由を言うが、**道具が自分で受けて
// 実際に効いている打鍵**に「使えません」と言うと嘘になる。どの打鍵を受けるかは道具ごとに違い、
// 同じコマンドでも組み合わせで違う ―― 点を戻す道具は Ctrl+Z を受けるが、同じ「取り消し」の
// 割り当てでも Shift・Alt つきは受けない。だから **コマンドではなく打鍵の組み合わせで**決める。
//
// 「1 つ戻す」の打鍵の規則そのものは `tool-undo-key.ts` の `isToolUndoKey` 1 本で、道具の打鍵の
// 受け口（`AddToolController` などの `onKey`）は `undoesToolPoint`（この表）を引く（直に`isToolUndoKey`を呼ぶと
// 検査 test-lesson-rules の §5.44 で赤）。ここはそれに「どの道具が受けるか」を
// 足すだけで、規則の写しは作らない（教訓 5.44）。
//
// 純粋（DOM に触らない）。

import { isToolUndoKey } from './tool-undo-key';

/** 判定に使う打鍵の形（`KeyboardEvent` の一部）。 */
export type ToolKeyStroke = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;

/** 下書きを持つ道具（`useKeyboardOwnership.ts` の「道具が鍵盤を持っている」の入力と 1 対 1）。 */
export const DRAFTING_TOOL = {
  Add: 'add',
  Knife: 'knife',
  Merge: 'merge',
  Reparent: 'reparent',
  RingEdit: 'ring-edit',
  Drill: 'drill',
  Survey: 'survey',
} as const;

export type DraftingTool = (typeof DRAFTING_TOOL)[keyof typeof DRAFTING_TOOL];

/**
 * **打った点を 1 つ戻す**道具。追加・分ける・輪郭・穴あけ。結ぶ・所属変更には戻す点が無く、
 * 測るの下書きは Escape でしか捨てない。
 */
const UNDOES_POINT: ReadonlySet<DraftingTool> = new Set<DraftingTool>([
  DRAFTING_TOOL.Add,
  DRAFTING_TOOL.Knife,
  DRAFTING_TOOL.RingEdit,
  DRAFTING_TOOL.Drill,
]);

/**
 * そのツールで **点を 1 つ戻すキー操作**か。Ctrl+Z（Mac は ⌘Z）のみで、Ctrl+Shift+Z と Ctrl+Y
 * はやり直しのため受け付けない（`isToolUndoKey`）。点を戻せる状態かどうか（点があるか）はツール側で
 * 判定する。
 */
export function undoesToolPoint(tool: DraftingTool, e: ToolKeyStroke): boolean {
  return UNDOES_POINT.has(tool) && isToolUndoKey(e);
}

/**
 * ツールが「いま Ctrl+Z で戻す相手」をホストへ通知するための型（B405）。編集メニューの「元に戻す」
 * は、その場面で Ctrl+Z が実行する操作と同じ対象にする（所有者裁定 2026-12-22 の (イ)）。ツールは、
 * Ctrl+Z の操作が実際に頂点へ届く場面（頂点を打っている最中で、確認ダイアログが出ていない間）だけ
 * 実行関数を登録し、それ以外は `null` を通知する。素性を入力している間は登録しない。その間の
 * メニューは地図全体を取り消す（既存の決まり）。
 */
export type ToolPointUndoChange = (tool: DraftingTool, undo: (() => void) | null) => void;

/**
 * そのツールが作業中に **独自に受け付けるキー入力**か。Escape はどのツールも受け付ける（下書きの
 * 破棄・対象の解除の段階）。Enter も受け付けるが、グローバルなショートカット割り
 * 当てがないためここでは数えない。
 */
export function toolReceivesKey(tool: DraftingTool, e: ToolKeyStroke): boolean {
  if (e.key === 'Escape') return true;
  return undoesToolPoint(tool, e);
}
