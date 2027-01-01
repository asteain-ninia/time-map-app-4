// 読み込みの検査（schema.ts・settings-constraints.ts・boundary.ts）の境目を直接固定する。
// 変異検査で、既存の検査では判定の境目が守られていなかった所だけを足した。
//
//   npx vitest run src/domain/persistence/schema.mutation-gaps.test.ts

import { describe, expect, it } from 'vitest';

import { richValidProject } from './fixtures';
import { manifestSchema, serialize } from './index';
import { isValidRenderFps } from './settings-constraints';

/** 妥当なマニフェストに、任意の節を足したもの。 */
function manifestWith(extra: Record<string, unknown>): Record<string, unknown> {
  return { ...(serialize(richValidProject()) as Record<string, unknown>), ...extra };
}

/** 範囲の中にある `ui` 節。境目の値だけを差し替えて使う。 */
function uiProject(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    project: {
      projectName: 'p',
      projectDescription: 'd',
      equatorLengthKm: 40000,
      flattening: 0.0034,
      timelineMinYear: -500,
      timelineMaxYear: 2000,
      gridVisible: true,
      gridSpacingDeg: 10,
      gridColor: '#abcdef',
      gridOpacity: 0.5,
      gridEmphasisColor: '#13579b',
      gridEmphasisOpacity: 0.25,
      baseMapId: '@preset/equirectangular-world',
      areaLabelOccupancyThreshold: 0.3,
      newAreaAutoColorDefault: false,
      customPalette: ['#112233'],
      zoomMin: 1,
      zoomMax: 50,
      ...overrides,
    },
  };
}

describe('読み込みの検査の境目（変異検査で見つけた抜け）', () => {
  it('吸着の書き置きは、同じ頂点から同じ頂点へのものだけを断る', () => {
    const at = { granularity: 'year', year: 1000 };
    const self = manifestWith({ snapMarks: [{ at, from: 'v1', to: 'v1' }] });
    expect(manifestSchema.safeParse(self).success).toBe(false);

    const other = manifestWith({ snapMarks: [{ at, from: 'v1', to: 'v2' }] });
    expect(manifestSchema.safeParse(other).success).toBe(true);
  });

  it('共有解除の選択の番号対応は、同じ頂点から同じ頂点へのものだけを断る', () => {
    const at = { granularity: 'year', year: 1000 };
    const self = manifestWith({
      selectionRenames: [{ ownerFeatureId: 'f1', at, from: 'v1', to: 'v1' }],
    });
    expect(manifestSchema.safeParse(self).success).toBe(false);

    const other = manifestWith({
      selectionRenames: [{ ownerFeatureId: 'f1', at, from: 'v1', to: 'v2' }],
    });
    expect(manifestSchema.safeParse(other).success).toBe(true);
  });

  it('格子の不透明度と面積ラベルの占有率は、0 ちょうどと 1 ちょうどを受け入れる', () => {
    for (const v of [0, 1]) {
      const opacity = manifestWith({ ui: uiProject({ gridOpacity: v }) });
      expect([v, manifestSchema.safeParse(opacity).success]).toEqual([v, true]);

      const occupancy = manifestWith({ ui: uiProject({ areaLabelOccupancyThreshold: v }) });
      expect([v, manifestSchema.safeParse(occupancy).success]).toEqual([v, true]);
    }
  });

  it('ズームの下限・上限は、境界ちょうど（0.1 と 10000）を受け入れる', () => {
    const m = manifestWith({ ui: uiProject({ zoomMin: 0.1, zoomMax: 10000 }) });
    expect(manifestSchema.safeParse(m).success).toBe(true);
  });

  it('ズームの下限と上限が同じ値でも受け入れる', () => {
    const m = manifestWith({ ui: uiProject({ zoomMin: 10, zoomMax: 10 }) });
    expect(manifestSchema.safeParse(m).success).toBe(true);
  });

  // 描画の頻度はアプリ全体設定の側（app-prefs）で使う述語。既定の 60 ちょうどが
  // 受け入れられることは、既定へ戻す読み方では見分けが付かないので直接固定する。
  it('描画の頻度は 60 ちょうどを受け入れる', () => {
    expect(isValidRenderFps(60)).toBe(true);
    expect(isValidRenderFps(61)).toBe(false);
  });
});
