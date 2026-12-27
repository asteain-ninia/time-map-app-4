// 読み込みの検査: 頂点を共有できない組（線情報と面情報、点情報とほかの地物、点情報どうし）が同じ頂点を
// 使っている記録を拾う。
//
// 共有頂点を作れるのは面情報どうしと線情報どうしだけ（2026-12-10 の所有者の決定）。点情報はどの地物とも
// 共有しない。編集の道具はこの組を作らないので、見つかるのは手で書いたファイルや壊れたファイルだけである。
// 検査は報せるだけで、直し方は持たない。
//
//   npx vitest run src/domain/persistence/consistency-forbidden-shared-vertex.test.ts

import { describe, expect, it } from 'vitest';

import {
  FORBIDDEN_SHARED_VERTEX_DETAIL,
  INCONSISTENCY,
  checkConsistency,
  repairOptionsFor,
  type DomainProject,
  type FeatureHistory,
} from './index';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS, singleAnchorHistory } from './fixtures';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createLeafFeature, createLineFeature, createPointFeature, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');

type Corner = readonly [id: string, lon: number, lat: number];
const bodies = (corners: readonly Corner[]): Vertex[] =>
  corners.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat }));

const area = (id: string, name: string, corners: readonly Corner[]): Feature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), corners.map(([v]) => asVertexId(v)))]),
  );

const line = (id: string, name: string, corners: readonly Corner[]): Feature =>
  createLineFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    corners.map(([v]) => asVertexId(v)),
  );

const point = (id: string, name: string, corner: Corner): Feature =>
  createPointFeature(asFeatureId(id), createBasicAttributes(name, 0, 9999), COLOR, asVertexId(corner[0]));

const SQUARE: readonly Corner[] = [
  ['a0', 0, 0],
  ['a1', 10, 0],
  ['a2', 10, 10],
  ['a3', 0, 10],
];

const project = (histories: FeatureHistory[]): DomainProject => ({
  histories,
  settings: DEFAULT_SETTINGS,
  baseMap: DEFAULT_BASEMAP,
  uiSettings: DEFAULT_UI_SETTINGS,
});

const standing = (id: string, feature: Feature, corners: readonly Corner[], year = 0): FeatureHistory =>
  singleAnchorHistory(id, [feature], createVertexStore(bodies(corners)), year);

const summary = (root: DomainProject): string[] =>
  checkConsistency(root, CAL).inconsistencies.map(
    (i) => `${i.kind}:${i.detail ?? ''}:${i.featureIds.map(String).join(',')}:${i.featureNames.join(',')}`,
  );

const KIND = INCONSISTENCY.ForbiddenSharedVertex;
const D = FORBIDDEN_SHARED_VERTEX_DETAIL;

describe('読み込みの検査: 線情報と面情報が頂点を共有している記録', () => {
  it('線情報が面情報の角を引いていれば、線と面の組を 1 件拾う（名前を添える。年は持たない）', () => {
    const road: readonly Corner[] = [['a2', 10, 10], ['r1', 20, 20]];
    const root = project([
      standing('A', area('A', '甲国', SQUARE), SQUARE),
      standing('R', line('R', '街道', road), road),
    ]);
    expect(summary(root)).toEqual([`${KIND}:${D.LineArea}:R,A:街道,甲国`]);
    expect(checkConsistency(root, CAL).inconsistencies[0]!.atTime).toBeUndefined();
  });

  it('同じ組が頂点を何個共有していても、錨が何本あっても 1 件', () => {
    const road: readonly Corner[] = [['a1', 10, 0], ['a2', 10, 10], ['a3', 0, 10]];
    const roadHistory: FeatureHistory = {
      featureId: asFeatureId('R'),
      series: normalizeSeries(
        [0, 100, 200].map((year) =>
          createAnchorEntry(
            createAnchor(asAnchorId(`R-${String(year)}`), createAnchorSnapshot([line('R', '街道', road)], createVertexStore(bodies(road)))),
            timePointYear(year),
            year === 200 ? null : timePointYear(year + 100),
          ),
        ),
        CAL,
      ),
    };
    const root = project([standing('A', area('A', '甲国', SQUARE), SQUARE), roadHistory]);
    expect(summary(root)).toEqual([`${KIND}:${D.LineArea}:R,A:街道,甲国`]);
  });

  it('同じ年に居なくても拾う（頂点 id は年をまたいで同じ頂点を指す）', () => {
    // 面は 0〜100 年、線は 500 年から。同じ id の a2 を引く（座標は同じ）。
    const road: readonly Corner[] = [['a2', 10, 10], ['r1', 20, 20]];
    const areaHistory: FeatureHistory = {
      featureId: asFeatureId('A'),
      series: normalizeSeries(
        [
          createAnchorEntry(
            createAnchor(asAnchorId('A-0'), createAnchorSnapshot([area('A', '甲国', SQUARE)], createVertexStore(bodies(SQUARE)))),
            timePointYear(0),
            timePointYear(100),
          ),
        ],
        CAL,
      ),
    };
    const root = project([areaHistory, standing('R', line('R', '街道', road), road, 500)]);
    expect(summary(root)).toEqual([`${KIND}:${D.LineArea}:R,A:街道,甲国`]);
  });

  it('線情報どうし・面情報どうしの共有は拾わない', () => {
    const right: readonly Corner[] = [['a1', 10, 0], ['b1', 20, 0], ['b2', 20, 10], ['a2', 10, 10]];
    const road: readonly Corner[] = [['r0', 30, 30], ['r1', 40, 40]];
    const river: readonly Corner[] = [['r1', 40, 40], ['w1', 50, 40]];
    const root = project([
      standing('A', area('A', '甲国', SQUARE), SQUARE),
      standing('B', area('B', '乙国', right), right),
      standing('R', line('R', '街道', road), road),
      standing('W', line('W', '川', river), river),
    ]);
    expect(summary(root)).toEqual([]);
  });

  it('1 本の線が 2 つの面と共有していれば、組ごとに 2 件', () => {
    const right: readonly Corner[] = [['a1', 10, 0], ['b1', 20, 0], ['b2', 20, 10], ['a2', 10, 10]];
    const road: readonly Corner[] = [['a0', 0, 0], ['r1', 15, -5], ['b1', 20, 0]];
    const root = project([
      standing('A', area('A', '甲国', SQUARE), SQUARE),
      standing('B', area('B', '乙国', right), right),
      standing('R', line('R', '街道', road), road),
    ]);
    expect(summary(root).sort()).toEqual([`${KIND}:${D.LineArea}:R,A:街道,甲国`, `${KIND}:${D.LineArea}:R,B:街道,乙国`].sort());
  });

  it('直し方は持たない（修復の選択肢は空）', () => {
    const road: readonly Corner[] = [['a2', 10, 10], ['r1', 20, 20]];
    const root = project([
      standing('A', area('A', '甲国', SQUARE), SQUARE),
      standing('R', line('R', '街道', road), road),
    ]);
    const inc = checkConsistency(root, CAL).inconsistencies[0]!;
    expect(repairOptionsFor(inc)).toEqual([]);
  });
});

describe('読み込みの検査: 点情報がほかの地物と頂点を共有している記録', () => {
  const CITY: Corner = ['a2', 10, 10];

  it('点情報が面情報の角を引いていれば、点と面の組を 1 件拾う', () => {
    const root = project([
      standing('A', area('A', '甲国', SQUARE), SQUARE),
      standing('P', point('P', '都', CITY), [CITY]),
    ]);
    expect(summary(root)).toEqual([`${KIND}:${D.PointArea}:P,A:都,甲国`]);
  });

  it('点情報が線情報の頂点を引いていれば、点と線の組を 1 件拾う', () => {
    const road: readonly Corner[] = [['r0', 30, 30], ['r1', 40, 40]];
    const port: Corner = ['r1', 40, 40];
    const root = project([
      standing('R', line('R', '街道', road), road),
      standing('P', point('P', '港', port), [port]),
    ]);
    expect(summary(root)).toEqual([`${KIND}:${D.PointLine}:P,R:港,街道`]);
  });

  it('点情報どうしが同じ頂点を引いていれば 1 件（id の順）', () => {
    const root = project([
      standing('Q', point('Q', '砦', CITY), [CITY]),
      standing('P', point('P', '都', CITY), [CITY]),
    ]);
    expect(summary(root)).toEqual([`${KIND}:${D.PointPoint}:P,Q:都,砦`]);
  });

  it('面情報どうしが共有する角を点情報も引いていれば、点と面の組ごとに 2 件。面どうしは拾わない', () => {
    const right: readonly Corner[] = [['a1', 10, 0], ['b1', 20, 0], ['b2', 20, 10], ['a2', 10, 10]];
    const root = project([
      standing('A', area('A', '甲国', SQUARE), SQUARE),
      standing('B', area('B', '乙国', right), right),
      standing('P', point('P', '都', CITY), [CITY]),
    ]);
    expect(summary(root).sort()).toEqual([`${KIND}:${D.PointArea}:P,A:都,甲国`, `${KIND}:${D.PointArea}:P,B:都,乙国`].sort());
  });

  it('頂点を共有しない点情報は拾わない', () => {
    const own: Corner = ['p0', 5, 5];
    const root = project([
      standing('A', area('A', '甲国', SQUARE), SQUARE),
      standing('P', point('P', '都', own), [own]),
    ]);
    expect(summary(root)).toEqual([]);
  });
});

describe('読み込みの検査: 共有頂点の行の名前は記録から引く決まりの 1 本', () => {
  it('改名があれば改名後の名前、名前のある記録が無ければ id', () => {
    const road: readonly Corner[] = [['a2', 10, 10], ['r1', 20, 20]];
    const areaHistory: FeatureHistory = {
      featureId: asFeatureId('A'),
      series: normalizeSeries(
        [
          createAnchorEntry(
            createAnchor(asAnchorId('A-0'), createAnchorSnapshot([area('A', '旧名', SQUARE)], createVertexStore(bodies(SQUARE)))),
            timePointYear(0),
            timePointYear(100),
          ),
          createAnchorEntry(
            createAnchor(asAnchorId('A-100'), createAnchorSnapshot([area('A', '新名', SQUARE)], createVertexStore(bodies(SQUARE)))),
            timePointYear(100),
            null,
          ),
        ],
        CAL,
      ),
    };
    const root = project([areaHistory, standing('R', line('R', '', road), road)]);
    expect(summary(root)).toEqual([`${KIND}:${D.LineArea}:R,A:R,新名`]);
  });
});

describe('読み込みの検査: id に区切りの文字が入る組（B308 と同型）', () => {
  it('線「x」と面「y\\u0000z」の組と、線「x\\u0000y」と面「z」の組を両方拾う', () => {
    const east: readonly Corner[] = [
      ['b0', 50, 0],
      ['b1', 60, 0],
      ['b2', 60, 10],
      ['b3', 50, 10],
    ];
    const roadA: readonly Corner[] = [['a2', 10, 10], ['r1', 20, 20]];
    const roadB: readonly Corner[] = [['b2', 60, 10], ['r2', 70, 20]];
    const root = project([
      standing('y\u0000z', area('y\u0000z', '乙国', SQUARE), SQUARE),
      standing('x', line('x', '街道', roadA), roadA),
      standing('z', area('z', '丙国', east), east),
      standing('x\u0000y', line('x\u0000y', '街道二', roadB), roadB),
    ]);
    const found = summary(root).filter((s) => s.startsWith(`${KIND}:`));
    expect(found).toHaveLength(2);
  });
});
