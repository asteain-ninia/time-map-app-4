// ツールの一覧と、ツールからモードを決める規則。

import { EDIT_MODE, asToolId, type EditMode, type ToolId } from '../state/session';
import { COMMAND_ID, type CommandId } from './commands';
import type { Shortcut } from './shortcuts';
import { EDIT_TOOL_STRINGS, SHELL_TEXT } from './strings';

export const TOOL_ID = {
  AddPoint: asToolId('add.point'),
  AddLine: asToolId('add.line'),
  AddArea: asToolId('add.area'),
  EditSelect: asToolId('edit.select'),
  EditVertex: asToolId('edit.vertex'),
  EditMove: asToolId('edit.move'),
  EditKnife: asToolId('edit.knife'),
  EditReparent: asToolId('edit.reparent'),
  EditMerge: asToolId('edit.merge'),
  // 穴・飛び地（FR-22 / FR-24）。
  EditRing: asToolId('edit.ring'),
  // 穴あけで新しい地物を作る（FR-45）。
  EditDrill: asToolId('edit.drill'),
} as const;

/** モードが `add` になるツール。 */
const ADD_MODE_TOOLS: readonly ToolId[] = [
  TOOL_ID.AddPoint,
  TOOL_ID.AddLine,
  TOOL_ID.AddArea,
];

// ツールバーのまとまり。

/** 道具の群（画面では 8px のすき間で区切る）。 */
export interface ToolGroup {
  readonly id: string;
  /** 読み上げ用の名前。 */
  readonly label: string;
  readonly tools: readonly ToolId[];
}

/** ツールバーに並ぶ全ツールと、その順。 */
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

export interface ToolKeyCommand {
  readonly commandId: CommandId;
  readonly tool: ToolId;
  readonly shortcut: Shortcut;
  /** 地図にフォーカスがあるときだけ効くか。`Shift+F`（面）だけは、入力欄以外ならどこでも効く。 */
  readonly mapFocusOnly: boolean;
}

/**
 * ツールのショートカットの表。メニュー・キー割り当て・閲覧モードの制限・ツールチップは、
 * すべてここを参照する。「移動」には割り当てていない。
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

/** 選ぶとモードが `add` になるツールか。 */
export function isAddTool(tool: ToolId | null): boolean {
  return tool !== null && ADD_MODE_TOOLS.includes(tool);
}

/**
 * 編集ロックとツールから、モードを決める。ロック中は必ず `view` にする。`canEdit` はこれだけで
 * 編集を止めている。
 */
export function modeForTool(locked: boolean, tool: ToolId | null): EditMode {
  if (locked) return EDIT_MODE.View;
  return isAddTool(tool) ? EDIT_MODE.Add : EDIT_MODE.Edit;
}

/** 「選択」か。ツールを外した状態（`null`）も「選択」とみなす。Escape で `null` に戻るため。 */
export function isSelectTool(tool: ToolId | null): boolean {
  return tool === null || tool === TOOL_ID.EditSelect;
}

/**
 * 頂点を表示し、つかめるツールか。
 *
 * 「選択」に出すと、全体図では小さな国の内側がすべて頂点の近くになり、国を選べない。「移動」に
 * 出すと、地物でなく頂点が動く。
 */
export function toolShowsVertexHandles(tool: ToolId | null): boolean {
  return tool === TOOL_ID.EditVertex;
}

/** 何も無い所からの左ドラッグで地図が動くツールか。「頂点」では頂点を囲む操作になる。 */
export function toolPansFromEmptyPress(tool: ToolId | null): boolean {
  return isSelectTool(tool) || tool === TOOL_ID.EditMove;
}

/** 地物の上からの左ドラッグで地図が動くツールか。「移動」では地物が動く。 */
export function toolPansFromFeaturePress(tool: ToolId | null): boolean {
  return isSelectTool(tool);
}

// 編集のツールの名前。

/**
 * `ToolId` はすべて同じ型なので、`Record<ToolId, string>` では抜けを検出できない。`TOOL_ID` の
 * キーを使う。
 */
type EditToolKey = Extract<keyof typeof TOOL_ID, `Edit${string}`>;

/** 抜けるとコンパイルエラーになる。 */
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

/** 編集のツールの名前。追加のツール（点・線・面）は `null` で、名前は `ui/add/strings.ts` が持つ。 */
export function editToolName(tool: ToolId): string | null {
  return EDIT_TOOL_NAME_BY_ID.get(tool) ?? null;
}
