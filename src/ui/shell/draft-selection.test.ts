import { describe, expect, it } from 'vitest';
import { asFeatureId } from '../../domain/ids';
import { EDIT_MODE } from '../state/session';
import { TOOL_ID } from './tools';
import { activeHeldDrawingTarget, deleteTargetsHeldDrawing, drawingReplacedWhileWaiting, selectionDisplacesDrawing, shouldAnnounceUnconfirmedDrawingExit } from './draft-selection';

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


describe('B418: 確認なしで道具を降りた点の知らせ', () => {
  it('明示の解除・別の道具・鍵・測るを知らせ、内部の解除や 0 点は知らせない', () => {
    const previous = TOOL_ID.EditRing;
    const base = { activeTool: null, mode: EDIT_MODE.Edit, survey: { active: false }, toolbarOffTool: null };
    expect(shouldAnnounceUnconfirmedDrawingExit(previous, base, 1)).toBe(false);
    expect(shouldAnnounceUnconfirmedDrawingExit(previous, { ...base, activeTool: previous }, 1)).toBe(false);
    expect(shouldAnnounceUnconfirmedDrawingExit(previous, { ...base, toolbarOffTool: TOOL_ID.EditKnife }, 1)).toBe(false);
    for (const next of [
      { ...base, toolbarOffTool: previous },
      { ...base, activeTool: TOOL_ID.EditKnife },
      { ...base, mode: EDIT_MODE.View },
      { ...base, survey: { active: true } },
    ]) {
      expect(shouldAnnounceUnconfirmedDrawingExit(previous, next, 1)).toBe(true);
      expect(shouldAnnounceUnconfirmedDrawingExit(previous, next, 0)).toBe(false);
      expect(shouldAnnounceUnconfirmedDrawingExit(null, next, 1)).toBe(false);
    }
  });
});

describe('B424: 選択が描きかけを押しのけるか', () => {
  const held = asFeatureId('held');
  const other = asFeatureId('other');

  it('掴んでいる地物を選び直しても押しのけない。別の地物は押しのける', () => {
    expect(selectionDisplacesDrawing(null, held, held)).toBe(false);
    expect(selectionDisplacesDrawing(other, held, held)).toBe(false);
    expect(selectionDisplacesDrawing(null, other, held)).toBe(true);
    expect(selectionDisplacesDrawing(held, other, held)).toBe(true);
    expect(selectionDisplacesDrawing(held, null, held)).toBe(false);
    // 掴んでいる地物が無い道具（面の追加など）は従来どおり。
    expect(selectionDisplacesDrawing(null, held)).toBe(true);
    expect(selectionDisplacesDrawing(null, held, null)).toBe(true);
  });
});

describe('B423: 確認を待つ間の描きかけの変化', () => {
  it('無くなっただけなら替わったと読まず、別の描きかけに替わった形だけを数える', () => {
    const before = {};
    const other = {};
    expect(drawingReplacedWhileWaiting(before, null)).toBe(false);
    expect(drawingReplacedWhileWaiting(before, before)).toBe(false);
    expect(drawingReplacedWhileWaiting(before, other)).toBe(true);
    // もとから無かった描きかけが現れた形は、替わった側に数える。
    expect(drawingReplacedWhileWaiting(null, other)).toBe(true);
    expect(drawingReplacedWhileWaiting(null, null)).toBe(false);
  });
});
