// UI layer (U20 / shell): tool identifiers and the mode -> tools mapping (FR-75).
//
// Each editing mode exposes a fixed set of tools in the toolbar. The mapping
// from mode to tool set is derived from a SINGLE definition here (教訓 5.30:
// 同じ判定は同じ実装を共有), and tool branching uses these constants, never
// bare literals (教訓 5.19). This unit provides only the tool BUTTONS and their
// selected state; each tool's behaviour is implemented by a later unit
// (spec スコープ「やらないこと」).

import { EDIT_MODE, asToolId, type EditMode, type ToolId } from '../state/session';
import { COMMAND_ID, type CommandId } from './commands';
import type { Shortcut } from './shortcuts';
import { EDIT_TOOL_STRINGS, SHELL_TEXT } from './strings';

/** The canonical tool-id vocabulary. */
export const TOOL_ID = {
  // add mode (点 / 線 / 面, FR-75)
  AddPoint: asToolId('add.point'),
  AddLine: asToolId('add.line'),
  AddArea: asToolId('add.area'),
  // edit mode (選択 / 頂点編集 / 地物移動 / ナイフ / 所属変更 / 結合, FR-75)
  EditSelect: asToolId('edit.select'),
  EditVertex: asToolId('edit.vertex'),
  EditMove: asToolId('edit.move'),
  EditKnife: asToolId('edit.knife'),
  EditReparent: asToolId('edit.reparent'),
  EditMerge: asToolId('edit.merge'),
  // FR-22 / FR-24 穴・飛び地の追加 / リング削除 (U25 ring-edit)
  EditRing: asToolId('edit.ring'),
  // FR-45 穴あけによる新地物生成 (U27 drill)
  EditDrill: asToolId('edit.drill'),
} as const;

/** The tools shown in 追加モード, in toolbar order. */
const ADD_MODE_TOOLS: readonly ToolId[] = [
  TOOL_ID.AddPoint,
  TOOL_ID.AddLine,
  TOOL_ID.AddArea,
];

// --- 道具は 1 段（増分 5b / 設計書 §C.3）------------------------------------------
//
// **裁定 1（2026-09-03）**: モードの 3 ボタンを廃し、鍵 1 個＋道具の 1 段にする。
// モードは道具から **導出** する（下の {@link modeForTool}）ので、「追加モードに入って
// から面を選ぶ」という 2 手が「面を押す」の 1 手になる。
//
// 群は設計書 §C.3 の「近接で 4 群」に **1 つ足して 5 群**にしてある。足したのは
// 「動かす」で、設計書の旧版は「「選択」の道具に吸収して廃止」としていた。所有者の裁定
// （2026-10-31 / 2026-11-01）で「選択」は地物を動かさず、面の内側からのドラッグは地図の移動に
// なったので吸収はしない。「動かす」は地物だけを動かす道具として残る。

/** 道具の群（画面では 8px のすき間で区切る）。 */
export interface ToolGroup {
  readonly id: string;
  /** 群の読み上げ名（`role="group"` の `aria-label`）。 */
  readonly label: string;
  readonly tools: readonly ToolId[];
}

/**
 * 1 段に並ぶ全ツールと、そのグループ分け（設計書 §C.3）。**並び順の正本**であり、ツールバーも「全
 * ツールを走査する」検査もここを参照する。
 */
export const TOOL_GROUPS: readonly ToolGroup[] = [
  {
    id: 'select',
    label: SHELL_TEXT.toolGroupSelect,
    tools: [TOOL_ID.EditSelect, TOOL_ID.EditVertex, TOOL_ID.EditMove],
  },
  {
    id: 'draw',
    label: SHELL_TEXT.toolGroupDraw,
    tools: [TOOL_ID.AddArea, TOOL_ID.AddLine, TOOL_ID.AddPoint],
  },
  {
    id: 'shape',
    label: SHELL_TEXT.toolGroupShape,
    tools: [TOOL_ID.EditRing, TOOL_ID.EditKnife, TOOL_ID.EditDrill],
  },
  {
    id: 'relate',
    label: SHELL_TEXT.toolGroupRelate,
    tools: [TOOL_ID.EditReparent, TOOL_ID.EditMerge],
  },
];

/** 1 段に並ぶ道具の全部（群を平らにしたもの）。 */
export const ALL_TOOLS: readonly ToolId[] = TOOL_GROUPS.flatMap((g) => g.tools);

/** 道具を鍵盤から構える打鍵 1 件（B65 / 設計書 §I.2）。 */
export interface ToolKeyCommand {
  readonly commandId: CommandId;
  readonly tool: ToolId;
  readonly shortcut: Shortcut;
  /**
   * キー入力が地図にフォーカスがあるときだけ有効か。単一キーは `U`（測る）と同じく、地図の
   * 区画・ツールレール・フォーカスなしのときだけ有効になる（設計書 §I.2）。`Shift+F`（面）だけは
   * 従来どおり、入力欄以外ならどこでも効くグローバルなショートカット。
   */
  readonly mapFocusOnly: boolean;
}

/**
 * ツールとショートカットキーの対応表（B65 / 設計書 §I.2）。メニュー項目・キーの割り当て・読み取り
 * 専用時の制御・コマンド登録・ツールボタンのツールチップは、すべてこの表を参照する。「動かす」には
 * 単一キーを割り当てない（設計書 §I.2。割り当てるかは未定）。並び順はツールレールのグループ順
 * （選ぶ・描く・形を変える・関係を変える）。
 */
export const TOOL_KEY_COMMANDS: readonly ToolKeyCommand[] = [
  { commandId: COMMAND_ID.ToolsSelect, tool: TOOL_ID.EditSelect, shortcut: { key: 'v' }, mapFocusOnly: true },
  { commandId: COMMAND_ID.ToolsVertex, tool: TOOL_ID.EditVertex, shortcut: { key: 'n' }, mapFocusOnly: true },
  { commandId: COMMAND_ID.ToolsAddFace, tool: TOOL_ID.AddArea, shortcut: { key: 'f', shift: true }, mapFocusOnly: false },
  { commandId: COMMAND_ID.ToolsAddLine, tool: TOOL_ID.AddLine, shortcut: { key: 'l' }, mapFocusOnly: true },
  { commandId: COMMAND_ID.ToolsAddPoint, tool: TOOL_ID.AddPoint, shortcut: { key: 'p' }, mapFocusOnly: true },
  { commandId: COMMAND_ID.ToolsRing, tool: TOOL_ID.EditRing, shortcut: { key: 'r' }, mapFocusOnly: true },
  { commandId: COMMAND_ID.ToolsKnife, tool: TOOL_ID.EditKnife, shortcut: { key: 'k' }, mapFocusOnly: true },
  { commandId: COMMAND_ID.ToolsDrill, tool: TOOL_ID.EditDrill, shortcut: { key: 'd' }, mapFocusOnly: true },
  { commandId: COMMAND_ID.ToolsReparent, tool: TOOL_ID.EditReparent, shortcut: { key: 'h' }, mapFocusOnly: true },
  { commandId: COMMAND_ID.ToolsMerge, tool: TOOL_ID.EditMerge, shortcut: { key: 'j' }, mapFocusOnly: true },
];

/**
 * **内部の `mode` が `add` になる道具**（面・線・点）。FR-75 の排他はここで保たれる ――
 * 画面からモードの段は消えるが、`mode` という値そのものは残り、`canEdit` も
 * `resolveCommandEnabled` も従来どおり 1 か所で効く。
 */
export function isAddTool(tool: ToolId | null): boolean {
  return tool !== null && ADD_MODE_TOOLS.includes(tool);
}

/**
 * 内部の `mode` の導出式（設計書 §D.1）:
 *
 * ```
 * mode = 鍵が閉じている ? 'view' : （面／線／点の道具）? 'add' : 'edit'
 * ```
 *
 * **`view` を式から落としてはいけない。** `canEdit(mode)` は `mode !== View` の 1 行
 * なので、`view` が出なくなると **読むだけの関門（K-6）が丸ごと消える**（設計書 §A.1 /
 * §D.1 が 2 か所に同じ形で書いている理由がこれである）。
 */
export function modeForTool(locked: boolean, tool: ToolId | null): EditMode {
  if (locked) return EDIT_MODE.View;
  return isAddTool(tool) ? EDIT_MODE.Add : EDIT_MODE.Edit;
}

/**
 * 「選択」ツールを選んでいるか。**ツールを選択していない状態（`null`）も「選択」とみなす** ――
 * ツールのコントローラは取り消し（Escape）で `activeTool` を `null` に戻すため、「何も
 * 選んでいない」と「『選択』を選んでいる」は利用者から見て同じ状態である（設計書 §D.4 の段階の最後
 * 「道具が『選択』以外 → 『選択』の道具に戻る」）。
 */
export function isSelectTool(tool: ToolId | null): boolean {
  return tool === null || tool === TOOL_ID.EditSelect;
}

/**
 * 頂点ハンドルを出す道具か（設計書 §C.3。旧実装は「編集モードのときだけ」だったが、
 * モードの段が消えたので **道具で決める**）。頂点・辺を掴めるのは「頂点」の道具だけである。
 *
 * **「選択」（道具なしの `null` も）は入らない**（所有者の裁定 2026-10-31 / B114）。
 * 「選択」は地物だけを選ぶ。増分 5b から 2026-10-31 までは入っていて、全体図では小さな国の
 * 内側が全部 8px 以内の頂点に当たり、国を選べなかった。
 *
 * **「動かす」も入らない**（所有者の裁定 2026-11-01）。「動かす」は地物だけを動かす。それまでは
 * 頂点の近くで頂点を 1 つ動かし、辺の中点で頂点を足していて、説明文と食い違っていた。
 *
 * 描く条件・掴める条件・頂点の選択を残す条件は、この 1 本を読む（`mount/render.ts`、
 * `mount/hit-test.ts`、`HandleCapNotice.tsx`、`store.ts` の `keepVertexRule`）。
 */
export function toolShowsVertexHandles(tool: ToolId | null): boolean {
  return tool === TOOL_ID.EditVertex;
}

/**
 * 何もないところからの左ドラッグで地図を移動するツールか（B114 / 裁定 2026-11-01）。「選択」と
 * 「動かす」では読み取り専用時と同様に地図が移動する。「頂点」では頂点を矩形で囲む。
 */
export function toolPansFromEmptyPress(tool: ToolId | null): boolean {
  return isSelectTool(tool) || tool === TOOL_ID.EditMove;
}

/**
 * 地物の上からの左ドラッグで地図を移動するツールか（裁定 2026-11-01）。「選択」では、読み取り
 * 専用時と同様にどこから左ドラッグしても地図の移動になり、動かさずに離せば選択になる。「動かす」
 * では地物の移動のままなので該当しない。
 */
export function toolPansFromFeaturePress(tool: ToolId | null): boolean {
  return isSelectTool(tool);
}

// --- 編集道具の日本語名（オプションバーの 112px の区画。設計書 §C.4）-------------
//
// **なぜ対応表がここ（tools.ts）にあるか**: `TOOL_ID` は道具の語彙の単一の場所で、
// 道具を足すときに必ず触る場所でもある。名前の表を同じ場所へ置くと「道具を足したのに
// 名前を付け忘れた」が下の `Record` の網羅性でコンパイルエラーになる（教訓 5.19 /
// 5.29）。**文言そのもの**は `strings.ts` に集約したまま（技術方針 5.5）で、ここが持つ
// のは「どの ToolId がどの文言か」の対応だけである。

/**
 * `TOOL_ID` のキーのうち **編集モードの道具**（`Edit…`）だけ。`Record` のキーにすると道具の
 * 増減がそのまま名前表の網羅性検査になる。`ToolId` は全部が同じ型なので `Record<ToolId, string>`
 * では網羅性が効かない（`asToolId` を通した時点で個別の文字列リテラル型ではなくなるため）。
 */
type EditToolKey = Extract<keyof typeof TOOL_ID, `Edit${string}`>;

/** 編集道具の名前（キーは {@link TOOL_ID} の名前）。抜けはコンパイルエラーになる。 */
const EDIT_TOOL_NAMES: Readonly<Record<EditToolKey, string>> = {
  EditSelect: EDIT_TOOL_STRINGS.select,
  EditVertex: EDIT_TOOL_STRINGS.vertex,
  EditMove: EDIT_TOOL_STRINGS.move,
  EditKnife: EDIT_TOOL_STRINGS.knife,
  EditReparent: EDIT_TOOL_STRINGS.reparent,
  EditMerge: EDIT_TOOL_STRINGS.merge,
  EditRing: EDIT_TOOL_STRINGS.ring,
  EditDrill: EDIT_TOOL_STRINGS.drill,
};

/** 引く側の索引（ToolId → 名前）。上の表を 1 度だけ舐めて作るので二重に書かない。 */
const EDIT_TOOL_NAME_BY_ID: ReadonlyMap<ToolId, string> = new Map(
  Object.entries(EDIT_TOOL_NAMES).map(([key, name]) => [TOOL_ID[key as EditToolKey], name]),
);

/**
 * 道具の日本語名。**編集モードの 8 つの道具だけ**が名前を持ち、追加モードの 3 つ（点・線・面）は
 * `null` を返す。追加の名前は追加の道具（`ui/add/strings.ts` の `toolNameFace` など）が自分で
 * 設定するので、ここに書くと同じ文言が 2 か所に分散する。`null` は「この道具の帯はここでは
 * 扱わない」の意味でもある。
 */
export function editToolName(tool: ToolId): string | null {
  return EDIT_TOOL_NAME_BY_ID.get(tool) ?? null;
}
