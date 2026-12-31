// ツールの作業中に、ツールが自分で受けるキー。
//
// 止めたショートカットには理由を出すが、ツールが受けて効いているキーに「使えません」と
// 出してはいけない。同じ「取り消し」でも Shift や Alt が付くとツールは受けないので、コマンドでなく
// キーの組み合わせで決める。

import { isToolUndoKey } from './tool-undo-key';

export type ToolKeyStroke = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;

/** 下書きを持つツール。 */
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

/** 打った点を 1 つ戻せるツール。結合と所属変更には点が無く、測量の下書きは Escape で捨てる。 */
const UNDOES_POINT: ReadonlySet<DraftingTool> = new Set<DraftingTool>([
  DRAFTING_TOOL.Add,
  DRAFTING_TOOL.Knife,
  DRAFTING_TOOL.RingEdit,
  DRAFTING_TOOL.Drill,
]);

/** 点を 1 つ戻すキーか。戻せる点があるかは、ツールの側で確かめる。 */
export function undoesToolPoint(tool: DraftingTool, e: ToolKeyStroke): boolean {
  return UNDOES_POINT.has(tool) && isToolUndoKey(e);
}

/**
 * Ctrl+Z で戻す処理を、ツールがホストへ登録する口。編集メニューの「元に戻す」も同じ処理を使う。
 *
 * 登録するのは、Ctrl+Z が点に届く間（点を打っていて、確認が出ていない間）だけで、それ以外は
 * `null`。
 */
export type ToolPointUndoChange = (tool: DraftingTool, undo: (() => void) | null) => void;

/**
 * ツールが作業中に受け付けるキーか。Escape はどのツールも受け付ける。Enter も受け付けるが、
 * ショートカットの割り当てが無いため含めない。
 */
export function toolReceivesKey(tool: DraftingTool, e: ToolKeyStroke): boolean {
  if (e.key === 'Escape') return true;
  return undoesToolPoint(tool, e);
}
