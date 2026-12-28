// 読み込みの検査: 共有頂点でつながっていない境（座標が同じで id が違う頂点・T 字の継ぎ目）を拾う。
//
// 見た目は境を共有していても、同じ頂点 id を引いていなければ、片方の境を動かすと裂ける。外から作った
// ファイルや手で直したファイルで起こる。拾うのは面情報どうし・線情報どうし（頂点を共有できる組）だけで、
// T 字は面情報だけを見る。報告は地物の組と形ごとに 1 件、年は最初に見つかった年。直し方は
// 「そのまま残す」だけ。検出（`detectUnsharedSeamInconsistencies`）はまだ `checkConsistency` に入れていない。
//
//   npx vitest run src/domain/persistence/consistency-unshared-seam.test.ts

import { describe, expect, it } from 'vitest';

import {
  INCONSISTENCY,
  KEEP_REPAIR_OPTIONS,
  REPAIR_OPTION,
  UNSHARED_SEAM_DETAIL,
  applyRepair,
  detectUnsharedSeamInconsistencies,
  repairOptionsFor,
  type DomainProject,
  type FeatureHistory,
} from './index';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS, singleAnchorHistory } from './fixtures';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createLeafFeature, createLineFeature, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');

type Corner = readonly [id: string, lon: number, lat: number];
const bodies = (corners: readonly Corner[]): Vertex[] =>
  corners.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat }));

const area = (id: string, name: string, ...rings: (readonly Corner[])[]): Feature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    createShape(rings.map((r, i) => createTerritoryRing(asRingId(`${id}-r${String(i)}`), r.map(([v]) => asVertexId(v))))),
  );

const line = (id: string, name: string, corners: readonly Corner[]): Feature =>
  createLineFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    corners.map(([v]) => asVertexId(v)),
  );

const project = (histories: FeatureHistory[]): DomainProject => ({
  histories,
  settings: DEFAULT_SETTINGS,
  baseMap: DEFAULT_BASEMAP,
  uiSettings: DEFAULT_UI_SETTINGS,
});

const standing = (id: string, feature: Feature, corners: readonly Corner[], year = 0): FeatureHistory =>
  singleAnchorHistory(id, [feature], createVertexStore(bodies(corners)), year);

/** 錨を年ごとに並べた歴史（[開始年, 地物, 頂点] の並び。最後の錨は終わらない）。 */
const series = (id: string, anchors: readonly (readonly [number, Feature, readonly Corner[]])[], lastEnd: number | null = null): FeatureHistory => ({
  featureId: asFeatureId(id),
  series: normalizeSeries(
    anchors.map(([year, feature, corners], i) =>
      createAnchorEntry(
        createAnchor(asAnchorId(`${id}-${String(year)}`), createAnchorSnapshot([feature], createVertexStore(bodies(corners)))),
        timePointYear(year),
        i + 1 < anchors.length ? timePointYear(anchors[i + 1]![0]) : lastEnd === null ? null : timePointYear(lastEnd),
      ),
    ),
    CAL,
  ),
});

const seams = (root: DomainProject): string[] =>
  detectUnsharedSeamInconsistencies(root.histories, CAL).map((i) => `${i.detail ?? ''}:${i.featureIds.map(String).join(',')}:${i.featureNames.join(',')}:${i.atTime === undefined ? '-' : JSON.stringify(i.atTime)}`);

const Y = (year: number): string => JSON.stringify(timePointYear(year));
const D = UNSHARED_SEAM_DETAIL;

// 甲（A）は (0,0)〜(10,10)、乙（B）は (10,0)〜(20,10)。境は経度 10 度の線。
const A: readonly Corner[] = [['a0', 0, 0], ['a1', 10, 0], ['a2', 10, 10], ['a3', 0, 10]];
const B_SHARED: readonly Corner[] = [['a1', 10, 0], ['b1', 20, 0], ['b2', 20, 10], ['a2', 10, 10]];
const B_OWN_IDS: readonly Corner[] = [['b0', 10, 0], ['b1', 20, 0], ['b2', 20, 10], ['b3', 10, 10]];

describe('読み込みの検査: 座標が同じで id が違う頂点', () => {
  it('境を同じ id で共有していれば何も言わない', () => {
    const root = project([standing('A', area('A', '甲国', A), A), standing('B', area('B', '乙国', B_SHARED), B_SHARED)]);
    expect(seams(root)).toEqual([]);
  });

  it('同じ位置に別々の頂点を持つ面情報の組を、頂点が何個あっても 1 件拾う（名前と年を添える）', () => {
    const root = project([standing('A', area('A', '甲国', A), A), standing('B', area('B', '乙国', B_OWN_IDS), B_OWN_IDS)]);
    expect(detectUnsharedSeamInconsistencies(root.histories, CAL).map((i) => i.kind)).toEqual([INCONSISTENCY.UnsharedSeam]);
    expect(seams(root)).toEqual([`${D.SameCoordinate}:A,B:甲国,乙国:${Y(0)}`]);
  });

  it('名前が空白・見えない文字・内部 id だけなら、報告の名前は空にする', () => {
    const root = project([
      standing('A', area('A', ' \u200b ', A), A),
      standing('B', area('B', 'B', B_OWN_IDS), B_OWN_IDS),
    ]);
    expect(detectUnsharedSeamInconsistencies(root.histories, CAL)[0]?.featureNames).toEqual(['', '']);
  });

  it('その位置で同じ id を 1 つでも引いていれば、別の id の頂点が重なっていても言わない', () => {
    // 乙は a1 を引きつつ、同じ位置に自分の b9 も持つ（2 本目の輪の角）。甲とは a1 でつながっている。
    const extra: readonly Corner[] = [['b9', 10, 0], ['c1', 15, -5], ['c2', 5, -5]];
    const root = project([
      standing('A', area('A', '甲国', A), A),
      standing('B', area('B', '乙国', B_SHARED, extra), [...B_SHARED, ...extra.slice(1), ['b9', 10, 0]]),
    ]);
    expect(seams(root)).toEqual([]);
  });

  it('線情報どうしも拾う。線情報と面情報の組は、座標が同じでも言わない', () => {
    const road: readonly Corner[] = [['r0', 10, 10], ['r1', 30, 30]];
    const river: readonly Corner[] = [['s0', 30, 30], ['s1', 40, 50]];
    const root = project([
      standing('A', area('A', '甲国', A), A),
      standing('R', line('R', '街道', road), road),
      standing('S', line('S', '大河', river), river),
    ]);
    expect(seams(root)).toEqual([`${D.SameCoordinate}:R,S:街道,大河:${Y(0)}`]);
  });

  it('同じ地物の別の輪どうしは言わない（飛び地が 1 点で触れる形）', () => {
    const east: readonly Corner[] = [['e0', 10, 10], ['e1', 20, 10], ['e2', 20, 20]];
    const root = project([standing('A', area('A', '甲国', A, east), [...A, ...east])]);
    expect(seams(root)).toEqual([]);
  });

  it('経度 ±180 で折り返した同じ位置も同じと見る', () => {
    const west: readonly Corner[] = [['w0', 170, 0], ['w1', 180, 0], ['w2', 180, 10], ['w3', 170, 10]];
    const east: readonly Corner[] = [['x0', -180, 0], ['x1', -170, 0], ['x2', -170, 10], ['x3', -180, 10]];
    const root = project([standing('W', area('W', '西国', west), west), standing('E', area('E', '東国', east), east)]);
    expect(seams(root)).toEqual([`${D.SameCoordinate}:E,W:東国,西国:${Y(0)}`]);
  });
});

describe('読み込みの検査: T 字の継ぎ目', () => {
  it('甲の頂点が乙の頂点と頂点の間に乗り、乙にはその頂点が無ければ 1 件拾う', () => {
    const a: readonly Corner[] = [['a0', 0, 0], ['a1', 10, 0], ['am', 10, 5], ['a2', 10, 10], ['a3', 0, 10]];
    const root = project([standing('A', area('A', '甲国', a), a), standing('B', area('B', '乙国', B_SHARED), B_SHARED)]);
    expect(seams(root)).toEqual([`${D.TJunction}:A,B:甲国,乙国:${Y(0)}`]);
  });

  it('乙もその頂点を引いていれば言わない', () => {
    const a: readonly Corner[] = [['a0', 0, 0], ['a1', 10, 0], ['am', 10, 5], ['a2', 10, 10], ['a3', 0, 10]];
    const b: readonly Corner[] = [['a1', 10, 0], ['b1', 20, 0], ['b2', 20, 10], ['a2', 10, 10], ['am', 10, 5]];
    const root = project([standing('A', area('A', '甲国', a), a), standing('B', area('B', '乙国', b), b)]);
    expect(seams(root)).toEqual([]);
  });

  it('辺から格子 1 つ分ずれていても乗っていると見る（分けるの切り口・所属変更の断りと同じ 2 つ分の幅）。3 つ分は見ない', () => {
    const near: readonly Corner[] = [['a0', 0, 0], ['a1', 10, 0], ['am', 9.9999999, 5], ['a2', 10, 10], ['a3', 0, 10]];
    const far: readonly Corner[] = [['a0', 0, 0], ['a1', 10, 0], ['am', 9.9999997, 5], ['a2', 10, 10], ['a3', 0, 10]];
    const withB = (a: readonly Corner[]) =>
      project([standing('A', area('A', '甲国', a), a), standing('B', area('B', '乙国', B_SHARED), B_SHARED)]);
    expect(seams(withB(near))).toEqual([`${D.TJunction}:A,B:甲国,乙国:${Y(0)}`]);
    expect(seams(withB(far))).toEqual([]);
  });

  it('線情報の頂点が面情報や線情報の頂点と頂点の間に乗っても言わない（線は交わってよい）', () => {
    const road: readonly Corner[] = [['r0', 10, 5], ['r1', 30, 5]];
    const cross: readonly Corner[] = [['q0', 20, 0], ['q1', 20, 10]];
    const root = project([
      standing('A', area('A', '甲国', A), A),
      standing('R', line('R', '街道', road), road),
      standing('Q', line('Q', '水路', cross), cross),
    ]);
    expect(seams(root)).toEqual([]);
  });

  it('経度 ±180 をまたぐ辺の途中に乗る頂点も拾う', () => {
    // 北の国の南の辺は (175,10)→(-175,10)（短い側で ±180 をまたぐ）。南の国の角 (180,10) がその途中に乗る。
    const north: readonly Corner[] = [['n0', 175, 10], ['n1', -175, 10], ['n2', -175, 20], ['n3', 175, 20]];
    const south: readonly Corner[] = [['s0', 178, 0], ['s1', 180, 0], ['s2', 180, 10], ['s3', 178, 10]];
    const root = project([standing('N', area('N', '北国', north), north), standing('S', area('S', '南国', south), south)]);
    expect(seams(root)).toEqual([`${D.TJunction}:N,S:北国,南国:${Y(0)}`]);
  });
});

describe('読み込みの検査: 継ぎ目を見る年', () => {
  it('同じ年に居ない組は言わない', () => {
    const root = project([
      series('A', [[0, area('A', '甲国', A), A]], 100),
      standing('B', area('B', '乙国', B_OWN_IDS), B_OWN_IDS, 500),
    ]);
    expect(seams(root)).toEqual([]);
  });

  it('後の年の歴史の錨だけで境が離れていれば、その年を添えて 1 件（年が何本あっても 1 件）', () => {
    const root = project([
      standing('A', area('A', '甲国', A), A),
      series('B', [
        [0, area('B', '乙国', B_SHARED), B_SHARED],
        [300, area('B', '乙国', B_OWN_IDS), B_OWN_IDS],
        [400, area('B', '乙国', B_OWN_IDS), B_OWN_IDS],
      ]),
    ]);
    expect(seams(root)).toEqual([`${D.SameCoordinate}:A,B:甲国,乙国:${Y(300)}`]);
  });
});

describe('読み込みの検査: 極の線（B752）', () => {
  // 甲（経度 -120〜`split`）と乙（`split`〜120）は、北緯 60 度から北極まで届く。丙は残りの全部で、輪が甲と乙の北も囲む。
  // 丙の輪は、極の線を 180 度未満の間隔でつなぐために、経度 0 度に極の点を持つ。
  const polar = (split: number, own: 'p' | 'x' = 'p'): DomainProject => {
    const a: readonly Corner[] = [['w', -120, 60], ['s', split, 60], ['ps', split, 90], ['pw', -120, 90]];
    const b: readonly Corner[] = [['s', split, 60], ['e', 120, 60], ['pe', 120, 90], ['ps', split, 90]];
    const c: readonly Corner[] = [['w', -120, 60], ['s', split, 60], ['e', 120, 60], [`${own}e`, 120, 90], ['fill', 0, 90], ['pw', -120, 90]];
    return project([standing('A', area('A', '甲国', a), a), standing('B', area('B', '乙国', b), b), standing('C', area('C', '丙国', c), c)]);
  };

  it('極の線の途中の点は、隣の国境の端の極の点と同じ場所にあっても、国境の頂点と数えない', () => {
    expect(seams(polar(0))).toEqual([]);
  });

  it('隣の国境の端の極の点が、極の線の途中に乗っていても言わない', () => {
    expect(seams(polar(10))).toEqual([]);
  });

  it('国境の端の極の点が同じ場所で別の頂点なら、今までどおり拾う', () => {
    expect(seams(polar(0, 'x'))).toEqual([`${D.SameCoordinate}:B,C:乙国,丙国:${Y(0)}`]);
  });
});

describe('読み込みの修復: 継ぎ目の行は知らせるだけ', () => {
  it('選択肢は「そのまま残す」1 つで、当てても記録を変えない', () => {
    const root = project([standing('A', area('A', '甲国', A), A), standing('B', area('B', '乙国', B_OWN_IDS), B_OWN_IDS)]);
    const inc = detectUnsharedSeamInconsistencies(root.histories, CAL)[0]!;
    expect(repairOptionsFor(inc).map((o) => o.id)).toEqual([REPAIR_OPTION.KeepUnsharedSeam]);
    expect(KEEP_REPAIR_OPTIONS.has(REPAIR_OPTION.KeepUnsharedSeam)).toBe(true);
    expect(applyRepair(root, inc, REPAIR_OPTION.KeepUnsharedSeam, CAL)).toBe(root);
  });
});

describe('読み込みの検査: id に区切りの文字が入る組（B308 と同型）', () => {
  it('「x」と「y\\u0000z」の組と、「x\\u0000y」と「z」の組を両方拾う', () => {
    const eastA: readonly Corner[] = [['c0', 50, 0], ['c1', 60, 0], ['c2', 60, 10], ['c3', 50, 10]];
    const eastB: readonly Corner[] = [['d0', 60, 0], ['d1', 70, 0], ['d2', 70, 10], ['d3', 60, 10]];
    const root = project([
      standing('x', area('x', '甲国', A), A),
      standing('y\u0000z', area('y\u0000z', '乙国', B_OWN_IDS), B_OWN_IDS),
      standing('x\u0000y', area('x\u0000y', '丙国', eastA), eastA),
      standing('z', area('z', '丁国', eastB), eastB),
    ]);
    expect(seams(root)).toHaveLength(2);
  });
});
