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
    expect(resolveDisplayedBasemap('')).toBe(DISPLAYED_BASEMAP.Preset);
  });

  it('新規 (explicit preset id) → preset', () => {
    expect(resolveDisplayedBasemap(PRESET_BASEMAP_ID)).toBe(DISPLAYED_BASEMAP.Preset);
  });

  it('読込失敗 (user ref not loadable) → preset (FR-03)', () => {
    expect(resolveDisplayedBasemap('maps/user.png', false)).toBe(DISPLAYED_BASEMAP.Preset);
  });

  it('loadable user ref → user map', () => {
    expect(resolveDisplayedBasemap('maps/user.png', true)).toBe(DISPLAYED_BASEMAP.User);
  });

  it('全世界のメタデータは 2:1 (受け入れ基準 2)', () => {
    expect(FULL_WORLD_META.lonEast - FULL_WORLD_META.lonWest).toBe(360);
    expect(FULL_WORLD_META.latNorth - FULL_WORLD_META.latSouth).toBe(180);
  });
});
