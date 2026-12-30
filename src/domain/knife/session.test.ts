import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import { asFeatureId } from '../ids';
import { KNIFE_LINE_KIND } from './knife-line';
import { knifeGuideText, KNIFE_GUIDE } from './messages';
import type { SplitResult } from './split-geometry';
import {
  KNIFE_PHASE,
  cancelKnife,
  clickInsideCircle,
  confirmCut,
  confirmInheritor,
  idle,
  isFixedCircleVisible,
  isOverlayVisible,
  placeCutPoint,
  selectInheritor,
  selectTarget,
  startKnife,
  type KnifeState,
  undoLastCutPoint,
} from './session';

const c = (lon: number, lat: number) => createCoordinate(lon, lat);
const tid = asFeatureId('leaf-1');

// A 3-PIECE n-way result (HB3-5/19): a comb cut on [0,10]² producing three columns of
// areas 50 / 20 / 30. The smallest piece is index 1 (area 20).
const fakeResult: SplitResult = {
  pieces: [
    { area: [[[c(0, 0), c(5, 0), c(5, 10), c(0, 10)]]] },
    { area: [[[c(5, 0), c(7, 0), c(7, 10), c(5, 10)]]] },
    { area: [[[c(7, 0), c(10, 0), c(10, 10), c(7, 10)]]] },
  ],
  edgeCuts: [],
};

/** 作図中の分断線。作図中でなければ失敗させる。 */
function lineOf(s: KnifeState) {
  if (s.phase !== KNIFE_PHASE.DrawingCut) throw new Error(`作図中でない: ${s.phase}`);
  return s.line;
}

describe('knife state machine — happy path (FR-90 / FR-92 / FR-93)', () => {
  it('inactive → select target → draw → confirm → choose → enter properties', () => {
    let s = idle();
    expect(s.phase).toBe(KNIFE_PHASE.Inactive);

    s = startKnife();
    expect(s.phase).toBe(KNIFE_PHASE.SelectingTarget);
    expect(isOverlayVisible(s)).toBe(true);

    s = selectTarget(s, tid);
    expect(s.phase).toBe(KNIFE_PHASE.DrawingCut);

    s = placeCutPoint(s, c(5, -5));
    s = placeCutPoint(s, c(5, 15));
    expect(lineOf(s).points).toHaveLength(2);
    expect(isFixedCircleVisible(s)).toBe(true);

    // Seed the inheritor to the SMALLEST piece (index 1, area 20). HB3-5/19 n-way.
    s = confirmCut(s, fakeResult, 1);
    expect(s.phase).toBe(KNIFE_PHASE.ChoosingInheritor);
    if (s.phase === KNIFE_PHASE.ChoosingInheritor) {
      expect(s.selectedIndex).toBe(1);
    }

    // The user can change the inheritor to any of the k+1 pieces (here piece 2).
    s = selectInheritor(s, 2);
    if (s.phase === KNIFE_PHASE.ChoosingInheritor) expect(s.selectedIndex).toBe(2);

    s = confirmInheritor(s);
    expect(s.phase).toBe(KNIFE_PHASE.EnteringProperties);
    if (s.phase === KNIFE_PHASE.EnteringProperties) expect(s.inheritIndex).toBe(2);
  });
});

describe('closed-line via fixed circle (FR-92 / 受け入れ基準3)', () => {
  it('3+ points + inside-circle click closes the line', () => {
    let s = selectTarget(startKnife(), tid);
    s = placeCutPoint(s, c(0, 0));
    s = placeCutPoint(s, c(5, 0));
    s = placeCutPoint(s, c(5, 5));
    s = clickInsideCircle(s, c(0, 0), true);
    expect(lineOf(s).kind).toBe(KNIFE_LINE_KIND.Closed);
  });

  it('2 points + inside-circle click does NOT close (treated as a vertex add)', () => {
    let s = selectTarget(startKnife(), tid);
    s = placeCutPoint(s, c(0, 0));
    s = placeCutPoint(s, c(5, 0));
    s = clickInsideCircle(s, c(2, 2), true);
    expect(lineOf(s).kind).toBe(KNIFE_LINE_KIND.Open);
    expect(lineOf(s).points).toHaveLength(3);
  });

  it('outside-circle click is a normal vertex add even with 3+ points', () => {
    let s = selectTarget(startKnife(), tid);
    s = placeCutPoint(s, c(0, 0));
    s = placeCutPoint(s, c(5, 0));
    s = placeCutPoint(s, c(5, 5));
    s = clickInsideCircle(s, c(9, 9), false);
    expect(lineOf(s).kind).toBe(KNIFE_LINE_KIND.Open);
    expect(lineOf(s).points).toHaveLength(4);
  });
});

describe('a CLOSED line is terminal — no inconsistent KnifeLine (技術方針2.1; Codex M-state)', () => {
  function closedLine() {
    let s = selectTarget(startKnife(), tid);
    s = placeCutPoint(s, c(0, 0));
    s = placeCutPoint(s, c(5, 0));
    s = placeCutPoint(s, c(5, 5));
    return clickInsideCircle(s, c(1, 1), true); // closes (≥3 points + inside)
  }

  it('placeCutPoint on a closed line is a no-op (no tail vertex appended)', () => {
    const closed = closedLine();
    expect(lineOf(closed).kind).toBe(KNIFE_LINE_KIND.Closed);
    const after = placeCutPoint(closed, c(9, 9));
    expect(after).toEqual(closed);
  });

  it('clickInsideCircle on a closed line is a no-op (neither re-close nor append)', () => {
    const closed = closedLine();
    expect(clickInsideCircle(closed, c(9, 9), false)).toEqual(closed);
    expect(clickInsideCircle(closed, c(1, 1), true)).toEqual(closed);
  });

  it('undo dropping a closed line below 3 points reverts it to OPEN', () => {
    const closed = closedLine();
    const undone = undoLastCutPoint(closed); // 3 → 2 points
    expect(lineOf(undone).points).toHaveLength(2);
    // A 'closed' polygon with <3 vertices is unrepresentable → reverted to open.
    expect(lineOf(undone).kind).toBe(KNIFE_LINE_KIND.Open);
  });
});

describe('一時状態の全経路破棄 (教訓5.2 / 受け入れ基準8)', () => {
  it('cancel returns to inactive and the overlay is hidden', () => {
    expect(cancelKnife().phase).toBe(KNIFE_PHASE.Inactive);
    expect(isOverlayVisible(cancelKnife())).toBe(false);
  });
});

describe('transitions are no-ops out of phase (不正状態を表現不能に)', () => {
  it('placeCutPoint while selecting target does nothing', () => {
    const s = startKnife();
    expect(placeCutPoint(s, c(0, 0))).toEqual(s);
  });
  it('selectTarget while drawing does nothing', () => {
    const s = selectTarget(startKnife(), tid);
    expect(selectTarget(s, asFeatureId('other'))).toEqual(s);
  });
  it('undoLastCutPoint while inactive does nothing', () => {
    expect(undoLastCutPoint(idle())).toEqual(idle());
  });
});

describe('guide text (FR-92 / FR-115)', () => {
  it('switches by phase and surfaces the close hint at ≥3 points', () => {
    expect(knifeGuideText(idle())).toBe('');
    expect(knifeGuideText(startKnife())).toBe(KNIFE_GUIDE.SelectTarget);

    let s = selectTarget(startKnife(), tid);
    expect(knifeGuideText(s)).toBe(KNIFE_GUIDE.DrawCutEmpty);
    s = placeCutPoint(s, c(0, 0));
    expect(knifeGuideText(s)).toBe(KNIFE_GUIDE.DrawCutEmpty);
    s = placeCutPoint(s, c(1, 0));
    expect(knifeGuideText(s)).toBe(KNIFE_GUIDE.DrawCutReady);
    s = placeCutPoint(s, c(1, 1));
    expect(knifeGuideText(s)).toBe(KNIFE_GUIDE.DrawCutClosable);
    // 閉じた線には点を追加できないので、確定だけを案内する。
    expect(knifeGuideText(clickInsideCircle(s, c(0, 0), true))).toBe(KNIFE_GUIDE.DrawCutClosed);

    const choosing = confirmCut(s, fakeResult, 0);
    expect(knifeGuideText(choosing)).toBe(KNIFE_GUIDE.ChooseInheritor);
  });
});
