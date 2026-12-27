// U32: open-detail-panels model tests (FR-99後段).

import { describe, expect, it } from 'vitest';

import { asFeatureId } from '../../domain/ids';

import {
  DETAIL_PANEL_CASCADE_PX,
  EMPTY_DETAIL_PANELS,
  closePanel,
  keepPanelsPresent,
  openPanel,
  panelIdFor,
} from './detail-panels';

const fA = asFeatureId('A');
const fB = asFeatureId('B');
const at0 = { x: 100, y: 100 };

describe('detail-panels model (FR-99: 複数同時・個別開閉)', () => {
  it('opens a panel for a feature', () => {
    const s = openPanel(EMPTY_DETAIL_PANELS, fA, at0);
    expect(s.panels).toHaveLength(1);
    expect(s.panels.map((p) => p.featureId)).toContain(fA);
  });

  it('opens panels for DIFFERENT features simultaneously, cascaded', () => {
    let s = openPanel(EMPTY_DETAIL_PANELS, fA, at0);
    s = openPanel(s, fB, at0);
    expect(s.panels).toHaveLength(2);
    expect(s.panels.map((p) => p.featureId)).toContain(fA);
    expect(s.panels.map((p) => p.featureId)).toContain(fB);
    // The second panel is offset so it does not perfectly cover the first.
    expect(s.panels[1]!.position.x).toBe(at0.x + DETAIL_PANEL_CASCADE_PX);
  });

  it('opening the same feature twice is idempotent', () => {
    let s = openPanel(EMPTY_DETAIL_PANELS, fA, at0);
    s = openPanel(s, fA, at0);
    expect(s.panels).toHaveLength(1);
  });

  it('closes one panel and leaves the rest', () => {
    let s = openPanel(EMPTY_DETAIL_PANELS, fA, at0);
    s = openPanel(s, fB, at0);
    s = closePanel(s, panelIdFor(fA));
    expect(s.panels.map((p) => p.featureId)).not.toContain(fA);
    expect(s.panels.map((p) => p.featureId)).toContain(fB);
  });

  it('closing an absent panel is a no-op', () => {
    const s = openPanel(EMPTY_DETAIL_PANELS, fA, at0);
    expect(closePanel(s, 'detail-nope')).toBe(s);
  });
});

// 増分 8E の手直し: その年に居ない地物のパネルは閉じる（隠さない）。
describe('keepPanelsPresent', () => {
  it('いまの年に居ない地物のパネルを閉じ、居る地物のパネルは残す', () => {
    const s = openPanel(openPanel(EMPTY_DETAIL_PANELS, fA, at0), fB, at0);
    const kept = keepPanelsPresent(s, new Set([fB]));
    expect(kept.panels.map((p) => p.featureId)).toEqual([fB]);
  });

  it('閉じるものが無ければ同じ参照を返す（描き直しを増やさない）', () => {
    const s = openPanel(EMPTY_DETAIL_PANELS, fA, at0);
    expect(keepPanelsPresent(s, new Set([fA, fB]))).toBe(s);
    expect(keepPanelsPresent(EMPTY_DETAIL_PANELS, new Set())).toBe(EMPTY_DETAIL_PANELS);
  });
});
