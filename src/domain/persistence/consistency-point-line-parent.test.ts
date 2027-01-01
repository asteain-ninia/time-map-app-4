// 読み込みの検査: 点情報・線情報を上位領域にしている記録を拾う。
//
// 上位領域になれるのは面情報だけ（FR-34）。下位領域を持つ地物の検査（`detectShapePreservation`）は形を持つ
// 末端しか見ていなかったので、点情報・線情報を上位領域として指す記録は、検査が何も言わずに読み込まれていた
// （手で書いたファイルや壊れたファイルの形）。
//
//   npx vitest run src/domain/persistence/consistency-point-line-parent.test.ts

import { describe, expect, it } from 'vitest';

import {
  HIERARCHY_DETAIL_POINT_LINE_PARENT,
  INCONSISTENCY,
  REPAIR_OPTION,
  checkConsistency,
  repairOptionsFor,
  type DomainProject,
} from './index';
import { repairAndRecheck } from './fixtures-repair';
import { checkHierarchyOverTime, NEVER_EXISTS_DETAIL } from './consistency';
import {
  CAL,
  DEFAULT_BASEMAP,
  DEFAULT_SETTINGS,
  DEFAULT_UI_SETTINGS,
  lineFeature,
  pointFeature,
  singleAnchorHistory,
  squareLeaf,
} from './fixtures';
import { resolveAt } from '../anchor-series';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createAggregateFeature, withParentId, type Feature } from '../feature';
import { asAnchorId, asFeatureId } from '../ids';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');
import { timePointYear } from '../time/time-point';
import { createVertexStore } from '../vertex';

/** 州（面情報）が、点情報の「都」か線情報の「街道」を上位領域として指している。 */
function project(parent: 'point' | 'line' | 'none'): DomainProject {
  const city = pointFeature('city', '都', 50, 50);
  const road = lineFeature('road', '街道');
  const province = squareLeaf('prov', '州', 0, 0);
  const parentId = parent === 'point' ? city.feature.id : parent === 'line' ? road.feature.id : undefined;
  return {
    histories: [
      singleAnchorHistory('city', [city.feature], createVertexStore([city.vertex])),
      singleAnchorHistory('road', [road.feature], createVertexStore(road.vertices)),
      singleAnchorHistory('prov', [withParentId(province.feature, parentId)], createVertexStore(province.vertices)),
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function featureAt(root: DomainProject, id: string, year: number): Feature | undefined {
  for (const h of root.histories) {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    if (r.kind !== 'present') continue;
    const f = r.entry.anchor.snapshot.features.find((x) => x.id === asFeatureId(id));
    if (f !== undefined) return f;
  }
  return undefined;
}

describe('読み込みの検査: 点情報・線情報を上位領域にしている記録', () => {
  it('対照: 上位領域を指していなければ何も言わない', () => {
    expect(checkConsistency(project('none'), CAL).inconsistencies).toEqual([]);
  });

  it.each(['point', 'line'] as const)('%s を上位領域として指す面情報を、階層の不整合として拾う', (kind) => {
    const report = checkConsistency(project(kind), CAL);
    expect(report.inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}:${i.featureIds.map(String).join(',')}`)).toEqual([
      `${INCONSISTENCY.TreeTopology}:${HIERARCHY_DETAIL_POINT_LINE_PARENT}:prov`,
    ]);
    expect(report.inconsistencies[0]!.featureNames).toEqual(['州']);
    // 保存の前の確認（階層だけの検査）も同じ判定で拾う。
    expect(checkHierarchyOverTime(project(kind).histories, CAL).map((i) => i.detail)).toEqual([
      HIERARCHY_DETAIL_POINT_LINE_PARENT,
    ]);
  });

  it('直し方は「最上位にする」が既定で、選ぶと指していた地物は最上位になり、点情報も面情報も消えない', () => {
    const root = project('point');
    const inc = checkConsistency(root, CAL).inconsistencies[0]!;
    const options = repairOptionsFor(inc);
    expect(options.map((o) => o.id)).toEqual([REPAIR_OPTION.DetachToTopLevel, REPAIR_OPTION.DropTopologyFeature]);
    const repaired = repairAndRecheck(root, inc, REPAIR_OPTION.DetachToTopLevel, CAL);
    expect(repaired.resolved).toBe(true);
    expect(checkConsistency(repaired.project, CAL).inconsistencies).toEqual([]);
    expect(featureAt(repaired.project, 'prov', 0)).toBeDefined();
    expect(featureAt(repaired.project, 'prov', 0)?.parentId).toBeUndefined();
    expect(featureAt(repaired.project, 'city', 0)?.kind).toBe('point');
  });

  // 今の動きの固定。既存の「最上位にする」は全部の年で外す（指している年だけを外す直し方は無い）。
  it('「最上位にする」は全部の年で外すので、ほかの年の正しい所属も外れる（修復としては未解決と数える）', () => {
    const city = pointFeature('city', '都', 50, 50);
    const province = squareLeaf('prov', '州', 0, 0);
    const nation = createAggregateFeature(asFeatureId('nation'), createBasicAttributes('国', 0, 100), COLOR);
    const provinceAt = (year: number, parentId: string) =>
      createAnchorEntry(
        createAnchor(
          asAnchorId(`prov-anc-${String(year)}`),
          createAnchorSnapshot([withParentId(province.feature, asFeatureId(parentId))], createVertexStore(province.vertices)),
        ),
        timePointYear(year),
        null,
      );
    const nationEntry = createAnchorEntry(
      createAnchor(asAnchorId('nation-anc-0'), createAnchorSnapshot([nation], createVertexStore([]))),
      timePointYear(0),
      timePointYear(100),
    );
    // 0 年は国の下（正しい）。100 年から点情報の「都」を指す（国は 100 年で終わる）。
    const root: DomainProject = {
      histories: [
        singleAnchorHistory('city', [city.feature], createVertexStore([city.vertex])),
        { featureId: asFeatureId('nation'), series: { entries: [nationEntry] } },
        { featureId: asFeatureId('prov'), series: { entries: [provinceAt(0, 'nation'), provinceAt(100, 'city')] } },
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const before = checkConsistency(root, CAL).inconsistencies;
    expect(before.map((i) => `${i.detail ?? ''}:${String(i.atTime?.year)}`)).toEqual([
      `${HIERARCHY_DETAIL_POINT_LINE_PARENT}:100`,
    ]);
    const repaired = repairAndRecheck(root, before[0]!, REPAIR_OPTION.DetachToTopLevel, CAL);
    expect(featureAt(repaired.project, 'prov', 100)).toBeDefined();
    expect(featureAt(repaired.project, 'prov', 100)?.parentId).toBeUndefined();
    expect(featureAt(repaired.project, 'prov', 0)).toBeDefined();
    expect(featureAt(repaired.project, 'prov', 0)?.parentId).toBeUndefined(); // 正しかった 0 年の所属も外れる
    expect(repaired.resolved).toBe(false);
    expect(repaired.remaining.inconsistencies.map((i) => i.detail)).toEqual([NEVER_EXISTS_DETAIL.Aggregate]);
  });
});
