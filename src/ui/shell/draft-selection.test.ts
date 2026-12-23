import { describe, expect, it } from 'vitest';
import { asFeatureId } from '../../domain/ids';
import { EDIT_MODE } from '../state/session';
import { TOOL_ID } from './tools';
import { activeHeldDrawingTarget, deleteTargetsHeldDrawing, drawingDiscardedWhileWaiting, drawingReplacedWhileWaiting, planDrawingApproval, selectionDisplacesDrawing, shouldAnnounceUnconfirmedDrawingExit } from './draft-selection';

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
  it('無くなっただけと、別の描きかけに替わった形を分ける', () => {
    const before = {};
    const other = {};
    expect(drawingDiscardedWhileWaiting(before, null)).toBe(true);
    expect(drawingReplacedWhileWaiting(before, null)).toBe(false);
    expect(drawingDiscardedWhileWaiting(before, before)).toBe(false);
    expect(drawingReplacedWhileWaiting(before, before)).toBe(false);
    expect(drawingDiscardedWhileWaiting(before, other)).toBe(false);
    expect(drawingReplacedWhileWaiting(before, other)).toBe(true);
    // もとから無かった描きかけが現れた形は、替わった側に数える。
    expect(drawingDiscardedWhileWaiting(null, null)).toBe(false);
    expect(drawingReplacedWhileWaiting(null, other)).toBe(true);
    expect(drawingReplacedWhileWaiting(null, null)).toBe(false);
  });
});

describe('B430・B433: 削除と終了で共通の描きかけの承認の判定', () => {
  const drawing = {};
  const make = (over: Partial<Parameters<typeof planDrawingApproval>[0]> = {}) => {
    const state = { current: drawing as object | null, lose: true, changed: 0 };
    const plan = planDrawingApproval({
      targetHeldAtStart: true,
      drawingAtStart: drawing,
      wouldLoseAtStart: true,
      readDrawing: () => state.current,
      wouldLoseNow: () => state.lose,
      onChanged: () => { state.changed += 1; },
      ...over,
    });
    return { plan, state };
  };

  it('聞くか・残すか・届け方は、掴み方と失うかと描きかけの有無で決まる', () => {
    // 対象そのものを掴んでいて失う: 先に聞き、承認後も残し、手の中で見直す（削除・終了）。
    expect(make().plan).toMatchObject({
      askToolFirst: true, keepDrawingAfterApproval: true, placement: 'in-hand',
    });
    // 別地物・面/線の追加で失う: 先に聞くが答えた時点で捨て、答えの照合で見直す（終了）。
    expect(make({ targetHeldAtStart: false }).plan).toMatchObject({
      askToolFirst: true, keepDrawingAfterApproval: false, placement: 'before-discard',
    });
    // 失わない、または描きかけが無い: 聞かない。届け方は掴み方だけで決まる。
    expect(make({ wouldLoseAtStart: false }).plan).toMatchObject({
      askToolFirst: false, keepDrawingAfterApproval: false, placement: 'in-hand',
    });
    expect(make({ targetHeldAtStart: false, drawingAtStart: null }).plan).toMatchObject({
      askToolFirst: false, keepDrawingAfterApproval: false, placement: 'before-discard',
    });
  });

  it('承認した描きかけそのものは通し、描き直しは知らせて断る。失わない形は通す', () => {
    const { plan, state } = make();
    plan.noteApproved();
    expect(plan.validate()).toBe(true);
    state.current = {};
    expect(plan.validate()).toBe(false);
    expect(state.changed).toBe(1);
    state.lose = false;
    expect(plan.validate()).toBe(true);
    state.current = null;
    state.lose = true;
    expect(plan.validate()).toBe(true);
  });

  it('対象を掴んでいない形では、捨てた後の描き直しを断る', () => {
    const { plan, state } = make({ targetHeldAtStart: false });
    state.current = null;
    plan.noteApproved();
    expect(plan.validate()).toBe(true);
    state.current = {};
    expect(plan.validate()).toBe(false);
    expect(state.changed).toBe(1);
  });

  it('確認を待つ間に描きかけが替わっても、替わった先を承認したことにしない', () => {
    const { plan, state } = make();
    state.current = {};
    plan.noteApproved();
    expect(plan.validate()).toBe(false);
    expect(state.changed).toBe(1);
    const notHeld = make({ targetHeldAtStart: false });
    notHeld.state.current = {};
    notHeld.plan.noteApproved();
    expect(notHeld.plan.validate()).toBe(false);
  });

  it('聞かなかった形でも、確認の間に生まれた承認のない描きかけを断る', () => {
    const { plan, state } = make({ wouldLoseAtStart: false, drawingAtStart: null });
    expect(plan.validate()).toBe(false);
    expect(state.changed).toBe(1);
  });

  it('同一性照合は聞いた形でのみ先に通し、落ちたら重ねて知らせない', () => {
    let strictCalls = 0;
    const asked = make({ strictValidate: () => { strictCalls += 1; return false; } });
    asked.plan.noteApproved();
    expect(asked.plan.validate()).toBe(false);
    expect(strictCalls).toBe(1);
    expect(asked.state.changed).toBe(0);
    const notAsked = make({
      wouldLoseAtStart: false,
      strictValidate: () => { strictCalls += 1; return false; },
    });
    notAsked.state.lose = false;
    expect(notAsked.plan.validate()).toBe(true);
    expect(strictCalls).toBe(1);
  });
});
