// UI layer (shell): **道具の作業中に、道具が自分で受ける打鍵**の唯一の置き場（B141 の手直し）。
//
// 道具が下書き（打った点・分断線・掴んだ対象）を持っているあいだ、大域の打鍵の割り振りは止まる
// （`focus-owner.ts` の `suspendsShortcuts`）。止めた打鍵には理由を言うが、**道具が自分で受けて
// 実際に効いている打鍵**に「使えません」と言うと嘘になる。どの打鍵を受けるかは道具ごとに違い、
// 同じコマンドでも組み合わせで違う ―― 分けるは Ctrl+Shift+Z を `z` として受けて点を戻すが、
// 同じ「やり直し」の Ctrl+Y は受けない。だから **コマンドではなく打鍵の組み合わせで**決める。
//
// 道具の打鍵の受け口（`AddToolController` などの `onKey`）も、点を戻す打鍵の判定をここから引く。
// 受け口と断りの判定が別々に書かれていると、片方だけ直したときに食い違う（教訓 5.44）。
//
// 純粋（DOM に触らない）。

/** 判定に使う打鍵の形（`KeyboardEvent` の一部）。 */
export interface ToolKeyStroke {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
}

/** 下書きを持つ道具（`App.tsx` の「道具が鍵盤を持っている」の入力と 1 対 1）。 */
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
 * その道具で **点を 1 つ戻す打鍵**か。Ctrl+Z（Mac は ⌘+Z）。Shift は見ないので Ctrl+Shift+Z も
 * 戻す（Shift を押すと `key` は大文字の `Z` になる）。点を戻す局面かどうか（点があるか）は道具が
 * 自分で見る。
 */
export function undoesToolPoint(tool: DraftingTool, e: ToolKeyStroke): boolean {
  return UNDOES_POINT.has(tool) && (e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z');
}

/**
 * その道具が作業中に **自分で受ける打鍵**か。Escape はどの道具も受ける（下書きを捨てる・対象を
 * 離す段）。Enter も受けるが、大域の割り当てが無いのでここでは数えない。
 */
export function toolReceivesKey(tool: DraftingTool, e: ToolKeyStroke): boolean {
  if (e.key === 'Escape') return true;
  return undoesToolPoint(tool, e);
}
