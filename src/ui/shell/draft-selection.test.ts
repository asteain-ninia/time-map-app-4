import { describe, expect, it } from 'vitest';
import { asFeatureId } from '../../domain/ids';
import { TOOL_ID } from './tools';
import { activeHeldDrawingTarget, deleteTargetsHeldDrawing } from './draft-selection';

describe('掴んでいる道具の対象', () => {
  const id = asFeatureId('g');
  const child = asFeatureId('c');

  it('道具と対象と下書きの組み合わせで元の判定と同じ答えになる', () => {
    const held = [null, { tool: TOOL_ID.EditRing, id }, { tool: TOOL_ID.EditKnife, id }] as const;
    const active = [null, TOOL_ID.EditRing, TOOL_ID.EditKnife, TOOL_ID.EditDrill, TOOL_ID.AddArea] as const;
    const drawing = [null, {}] as const;
    for (const target of held) {
      for (const tool of active) {
        expect(activeHeldDrawingTarget(target, tool)).toBe(target?.tool === tool ? target : null);
        for (const draft of drawing) {
          for (const deleted of [id, child]) {
            expect(deleteTargetsHeldDrawing(deleted, target, tool, draft))
              .toBe(target?.id === deleted && target.tool === tool && draft !== null);
          }
        }
      }
    }
  });
});
