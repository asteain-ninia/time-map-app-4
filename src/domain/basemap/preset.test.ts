// U18 preset / displayed-base-map resolution tests (FR-03, 受け入れ基準 1 / 2).
// The three preset-display triggers funnel through one decision.

import { describe, expect, it } from 'vitest';

import {
  DISPLAYED_BASEMAP,
  FULL_WORLD_META,
  PRESET_BASEMAP_ID,
  resolveDisplayedBasemap,
} from './preset';

describe('resolveDisplayedBasemap (受け入れ基準 1)', () => {
  it('初回起動 (empty ref) → preset', () => {
    const r = resolveDisplayedBasemap('');
    expect(r.kind).toBe(DISPLAYED_BASEMAP.Preset);
    expect(r.source).toBe(PRESET_BASEMAP_ID);
  });

  it('新規 (explicit preset id) → preset', () => {
    expect(resolveDisplayedBasemap(PRESET_BASEMAP_ID).kind).toBe(DISPLAYED_BASEMAP.Preset);
  });

  it('読込失敗 (user ref not loadable) → preset (FR-03)', () => {
    const r = resolveDisplayedBasemap('maps/user.png', false);
    expect(r.kind).toBe(DISPLAYED_BASEMAP.Preset);
    expect(r.source).toBe(PRESET_BASEMAP_ID);
  });

  it('loadable user ref → user map at full-world meta', () => {
    const r = resolveDisplayedBasemap('maps/user.png', true);
    expect(r.kind).toBe(DISPLAYED_BASEMAP.User);
    expect(r.source).toBe('maps/user.png');
    expect(r.meta).toEqual(FULL_WORLD_META);
  });

  it('preset spans the full 2:1 world (受け入れ基準 2)', () => {
    const m = resolveDisplayedBasemap('').meta;
    expect(m.lonEast - m.lonWest).toBe(360);
    expect(m.latNorth - m.latSouth).toBe(180);
  });
});

