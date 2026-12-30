// ツールの id と、追加する地物の種類の対応。

import { ADD_TOOL_KIND, type AddToolKind } from '../../domain/add/index';
import { type ToolId } from '../state/session';
import { TOOL_ID } from '../shell/tools';

const ADD_TOOL_FOR: ReadonlyMap<ToolId, AddToolKind> = new Map<ToolId, AddToolKind>([
  [TOOL_ID.AddPoint, ADD_TOOL_KIND.Point],
  [TOOL_ID.AddLine, ADD_TOOL_KIND.Line],
  [TOOL_ID.AddArea, ADD_TOOL_KIND.Face],
]);

/** ツールの id に対応する、追加する地物の種類。追加ツールでなければ `null`。 */
export function addToolKindFor(tool: ToolId | null): AddToolKind | null {
  if (tool === null) return null;
  return ADD_TOOL_FOR.get(tool) ?? null;
}
