// プロジェクト同士の比べ（projectsEqual）が、設定・背景地図・画面設定・
// 吸着の書き置き・選択対応のどの欄の違いも見落とさないことを固定する。
// 条件を反転・等号を外す変更を1つずつ試す検査（変異検査）で、既存の検査が
// 落とせなかった所だけを足したもの。本体の動きは変えていない。
// ここが欄を見落とすと、保存と読み込みの往復でその欄が落ちても
// 「同じ」と判定してしまい、往復の検査が素通りする。

import { describe, expect, it } from 'vitest';

import { createLeafFeature } from '../feature';
import { asFeatureId, asVertexId } from '../ids';
import { timePointYear, timePointYearMonth } from '../time/time-point';
import { richValidProject } from './fixtures';
import {
  deserialize,
  projectsEqual,
  serialize,
  type DomainProject,
  type UiSettings,
} from './serialize';

const UI_PROJECT: UiSettings['project'] = {
  projectName: 'g',
  projectDescription: 'd',
  equatorLengthKm: 40000,
  flattening: 0.0034,
  timelineMinYear: 0,
  timelineMaxYear: 100,
  gridVisible: true,
  gridSpacingDeg: 10,
  gridColor: '#abcdef',
  gridOpacity: 0.5,
  baseMapId: '@preset/equirectangular-world',
  areaLabelOccupancyThreshold: 0.3,
  newAreaAutoColorDefault: false,
  defaultPaletteTheme: 'default',
  customPalette: [],
  zoomMin: 1,
  zoomMax: 50,
};

function baseProject(): DomainProject {
  return {
    ...richValidProject(),
    uiSettings: { project: { ...UI_PROJECT } },
    snapMarks: [{ at: timePointYear(10), from: asVertexId('v-from'), to: asVertexId('v-to') }],
    selectionRenames: [
      {
        ownerFeatureId: asFeatureId('leaf-a'),
        at: timePointYearMonth(10, 6),
        from: asVertexId('v-from'),
        to: asVertexId('v-to'),
      },
    ],
    origins: [{ featureId: asFeatureId('leaf-a'), kind: 'merge', sources: [{ id: asFeatureId('s-1'), name: 'い' }] }],
  };
}

describe('projectsEqual は欄ごとの違いを見る', () => {
  it('同じ中身なら等しい（比べが常に「違う」になっていない）', () => {
    expect(projectsEqual(baseProject(), baseProject())).toBe(true);
  });

  it('できた地物の元の記録の各欄の違い', () => {
    const base = baseProject();
    const origin = base.origins![0]!;
    const source = origin.sources[0]!;
    for (const origins of [
      [],
      [{ ...origin, featureId: asFeatureId('leaf-b') }],
      [{ ...origin, kind: 'split' as const }],
      [{ ...origin, sources: [source, source] }],
      [{ ...origin, sources: [{ ...source, id: asFeatureId('s-2') }] }],
      [{ ...origin, sources: [{ ...source, name: 'ろ' }] }],
    ]) {
      expect(projectsEqual(base, { ...base, origins })).toBe(false);
    }
  });

  it('プロジェクト設定の各欄の違い', () => {
    const base = baseProject();
    for (const settings of [
      { ...base.settings, gridSpacingDeg: 11 },
      { ...base.settings, snapDistancePx: 51 },
      { ...base.settings, autoColorDefault: false },
    ]) {
      expect(projectsEqual(base, { ...base, settings })).toBe(false);
    }
  });

  it('背景地図の参照と範囲の各欄の違い', () => {
    const base = baseProject();
    for (const baseMap of [
      { ...base.baseMap, source: '@preset/other' },
      { ...base.baseMap, meta: { ...base.baseMap.meta, lonWest: -179 } },
      { ...base.baseMap, meta: { ...base.baseMap.meta, lonEast: 179 } },
      { ...base.baseMap, meta: { ...base.baseMap.meta, latNorth: 89 } },
      { ...base.baseMap, meta: { ...base.baseMap.meta, latSouth: -89 } },
    ]) {
      expect(projectsEqual(base, { ...base, baseMap })).toBe(false);
    }
  });

  it('画面設定の各欄の違いと、節そのものの有無', () => {
    const base = baseProject();
    const changes: readonly Partial<UiSettings['project']>[] = [
      { projectName: 'h' },
      { projectDescription: 'e' },
      { equatorLengthKm: 40001 },
      { flattening: 0.0035 },
      { timelineMinYear: -1 },
      { timelineMaxYear: 101 },
      { gridVisible: false },
      { gridSpacingDeg: 11 },
      { gridColor: '#abcdee' },
      { gridOpacity: 0.6 },
      { baseMapId: '@preset/other' },
      { areaLabelOccupancyThreshold: 0.4 },
      { newAreaAutoColorDefault: true },
      { defaultPaletteTheme: 'other' },
      { customPalette: ['#000000'] },
      { zoomMin: 2 },
      { zoomMax: 51 },
    ];
    for (const change of changes) {
      const uiSettings: UiSettings = { project: { ...UI_PROJECT, ...change } };
      expect(projectsEqual(base, { ...base, uiSettings }), JSON.stringify(change)).toBe(false);
    }
    const withoutUi: DomainProject = {
      histories: base.histories,
      settings: base.settings,
      baseMap: base.baseMap,
      snapMarks: [{ at: timePointYear(10), from: asVertexId('v-from'), to: asVertexId('v-to') }],
      selectionRenames: [
        {
          ownerFeatureId: asFeatureId('leaf-a'),
          at: timePointYearMonth(10, 6),
          from: asVertexId('v-from'),
          to: asVertexId('v-to'),
        },
      ],
    };
    expect(projectsEqual(base, withoutUi)).toBe(false);
    expect(projectsEqual(withoutUi, base)).toBe(false);
  });

  it('吸着の書き置きの各欄の違い', () => {
    const base = baseProject();
    const mark = base.snapMarks![0]!;
    for (const snapMarks of [
      [{ ...mark, at: timePointYear(11) }],
      [{ ...mark, from: asVertexId('v-other') }],
      [{ ...mark, to: asVertexId('v-other') }],
    ]) {
      expect(projectsEqual(base, { ...base, snapMarks })).toBe(false);
    }
  });

  it('選択対応の各欄の違い（年月までの時刻も含む）', () => {
    const base = baseProject();
    const rename = base.selectionRenames![0]!;
    for (const selectionRenames of [
      [{ ...rename, ownerFeatureId: asFeatureId('leaf-b') }],
      [{ ...rename, at: timePointYearMonth(10, 7) }],
      [{ ...rename, from: asVertexId('v-other') }],
      [{ ...rename, to: asVertexId('v-other') }],
    ]) {
      expect(projectsEqual(base, { ...base, selectionRenames })).toBe(false);
    }
  });

  it('錨の終わりが「終わりなし」と年とで違えば違う', () => {
    const base = baseProject();
    const history = base.histories[0]!;
    const entry = history.series.entries[0]!;
    const changed: DomainProject = {
      ...base,
      histories: [
        {
          ...history,
          series: {
            entries: [{ ...entry, end: null }, ...history.series.entries.slice(1)],
          },
        },
        ...base.histories.slice(1),
      ],
    };
    expect(entry.end).not.toBeNull();
    expect(projectsEqual(base, changed)).toBe(false);
    expect(projectsEqual(changed, base)).toBe(false);
  });
});

describe('選択対応と直轄領の印の往復', () => {
  it('選択対応は保存と読み込みを往復する（節ごと落ちない）', () => {
    const base = baseProject();
    const restored = deserialize(serialize(base));
    expect(restored.selectionRenames).toEqual(base.selectionRenames);
    expect(projectsEqual(base, restored)).toBe(true);
  });

  it('利用者が直轄領に付けた名前と色の印は往復する', () => {
    const base = richValidProject();
    const history = base.histories.find((h) => h.featureId === asFeatureId('leaf-a'))!;
    const entry = history.series.entries[0]!;
    const feature = entry.anchor.snapshot.features[0]!;
    if (feature.kind !== 'leaf' || feature.parentId === undefined) {
      throw new Error('leaf-a は親を持つ末端地物のはず（試験の組み方の誤り）');
    }
    const marked = createLeafFeature(feature.id, feature.attributes, feature.color, feature.shape, {
      parentId: feature.parentId,
      directDomain: true,
      directDomainNamedByUser: true,
      directDomainColorByUser: true,
    });
    const project: DomainProject = {
      ...base,
      histories: base.histories.map((h) =>
        h === history
          ? {
              ...h,
              series: {
                entries: h.series.entries.map((e) =>
                  e === entry
                    ? {
                        ...e,
                        anchor: {
                          ...e.anchor,
                          snapshot: { ...e.anchor.snapshot, features: [marked] },
                        },
                      }
                    : e,
                ),
              },
            }
          : h,
      ),
    };
    const restored = deserialize(serialize(project));
    const restoredFeature = restored.histories
      .find((h) => h.featureId === asFeatureId('leaf-a'))!
      .series.entries[0]!.anchor.snapshot.features[0]!;
    expect(restoredFeature.directDomain).toBe(true);
    expect(restoredFeature.directDomainNamedByUser).toBe(true);
    expect(restoredFeature.directDomainColorByUser).toBe(true);
  });
});
