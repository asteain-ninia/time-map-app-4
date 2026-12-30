import { describe, expect, it } from 'vitest';

import { FEATURE_KIND, type Feature, type LeafFeature } from '../../src/domain/feature';
import { existenceIndexOf, existenceIntervals, recordedChildrenAt } from '../../src/domain/hierarchy/existence';
import { asFeatureId, asVertexId } from '../../src/domain/ids';
import { serialize, type DomainProject } from '../../src/domain/persistence/index';
import { POLE_SIDE } from '../../src/domain/ring';
import { getCalendar } from '../../src/domain/time/calendar';
import { timePointYear } from '../../src/domain/time/time-point';
import { createVertex, createVertexStore } from '../../src/domain/vertex';
import { buildTmap } from '../../src/shell/io/tmap';

import { buildSampleProject, EARTH_EQUATOR_LENGTH_KM, EARTH_FLATTENING, SampleBuildError } from './build';
import { parseSampleDefinition } from './definition';
import type { GeoJsonCollection, GeoJsonFeature } from './geojson';
import { checkSampleTopology, TOPOLOGY_PROBLEM } from './topology';
import { verifySampleBytes } from './verify';

/** 見出しだけの 2:1 の PNG（アプリの下絵の読み込み時の検査は見出しの寸法だけを確認する）。 */
function tinyPng(): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  b.set([0, 0, 0, 4, 0, 0, 0, 2, 8, 2, 0, 0, 0], 16);
  return b;
}

type Ring = [number, number][];
function polygonFeature(name: string, ...polys: Ring[][]): GeoJsonFeature {
  const close = (r: Ring): Ring => [...r, r[0]!];
  return {
    type: 'Feature',
    properties: { NAME: name },
    geometry: { type: 'MultiPolygon', coordinates: polys.map((p) => p.map(close)) },
  };
}
const square = (x0: number, y0: number, x1: number, y1: number): Ring => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];
function collection(...features: GeoJsonFeature[]): GeoJsonCollection {
  return { type: 'FeatureCollection', features };
}

function def(features: unknown[]) {
  return parseSampleDefinition({
    id: 't',
    title: 't',
    projectName: 't',
    timeline: { min: 1900, max: 2000 },
    sources: { s: 'ne_10m_admin_0_countries' },
    features,
  });
}
const area = (id: string, names: string[], extra: Record<string, unknown> = {}) => ({
  kind: 'area',
  id,
  name: id,
  from: 1950,
  parts: names.map((n) => ({ source: 's', where: { NAME: n } })),
  ...extra,
});

function bytesOf(project: DomainProject): Uint8Array {
  return buildTmap({ manifest: serialize(project), baseMapImage: tinyPng() });
}

function leaf(project: DomainProject, id: string): { feature: LeafFeature; history: DomainProject['histories'][number] } {
  const history = project.histories.find((h) => h.featureId === id)!;
  const feature = history.series.entries[0]!.anchor.snapshot.features.find((f) => f.id === id) as Feature;
  if (feature.kind !== FEATURE_KIND.Leaf) throw new Error('not leaf');
  return { feature, history };
}

const TWO = collection(polygonFeature('A', [square(0, 0, 10, 10)]), polygonFeature('B', [square(10, 0, 20, 10)]));

describe('見本の生成器', () => {
  it('隣り合う面の境は同じ頂点 id を引き、各地物が自分の歴史の錨を持ち、読み直しても食い違い 0・揃え直し 0', () => {
    const d = def([
      { kind: 'aggregate', id: 'u', name: '連邦', from: 1950 },
      area('a', ['A'], { parent: 'u' }),
      area('b', ['B'], { parent: 'u' }),
    ]);
    const { project } = buildSampleProject(d, { s: TWO });
    const a = leaf(project, 'a').feature.shape.rings[0]!.vertexIds;
    const b = leaf(project, 'b').feature.shape.rings[0]!.vertexIds;
    expect(a.filter((v) => b.includes(v))).toHaveLength(2);
    // 地物ごとに 1 本の歴史で、錨には持ち主だけが載る（B58 の揃った形）。
    expect(project.histories.map((h) => h.featureId)).toEqual(['u', 'a', 'b']);
    for (const h of project.histories) {
      expect(h.series.entries[0]!.anchor.snapshot.features.map((f) => f.id)).toEqual([h.featureId]);
    }
    expect(project.baseMap.source).toBe('assets/basemap.img');
    // 隣り合う面はパレットの違う色。
    expect(leaf(project, 'a').feature.color.fillColor).not.toBe(leaf(project, 'b').feature.color.fillColor);
    const report = verifySampleBytes(bytesOf(project), project);
    expect(report).toMatchObject({ ok: true, recordsOutsideOwnSeries: 0, autoRealigned: 0, roundTripEqual: true, basemap: 'ok' });
    expect(report.inconsistencies).toEqual([]);
    expect(report.topology).toEqual([]);
  });

  it('測地の値は地球の値を画面の設定と同じ 1 か所（ui.project）にだけ書く', () => {
    const { project } = buildSampleProject(def([area('a', ['A'])]), { s: TWO });
    expect(project.uiSettings.project).toMatchObject({ equatorLengthKm: 40075, flattening: 0 });
    expect([EARTH_EQUATOR_LENGTH_KM, EARTH_FLATTENING]).toEqual([40075, 0]);
    // 保存ファイルのほかの場所に、赤道長や扁平率の写しを書かない（現状.md の B326）。
    const { ui, ...rest } = JSON.parse(JSON.stringify(serialize(project))) as { ui: { project: Record<string, unknown> } };
    expect(ui.project).toMatchObject({ equatorLengthKm: 40075, flattening: 0 });
    expect(JSON.stringify(rest)).not.toMatch(/"(geo|equatorKm|equatorLengthKm|flattening)"/);
  });

  it('複数の元の和を 1 つの面にし、集合演算が消した一直線上の点を挿し直して隣と共有する', () => {
    // A∪B の上の辺 (0,10)-(20,10) の途中の (10,10) は和で消えるが、上の面 C が引いている。
    const c = collection(
      polygonFeature('A', [square(0, 0, 10, 10)]),
      polygonFeature('B', [square(10, 0, 20, 10)]),
      polygonFeature('C', [[[0, 10], [10, 10], [20, 10], [20, 20], [0, 20]]]),
    );
    const { project, log } = buildSampleProject(def([area('ab', ['A', 'B']), area('c', ['C'])]), { s: c });
    expect(log.unioned).toEqual(['ab']);
    const ab = leaf(project, 'ab').feature.shape.rings;
    expect(ab).toHaveLength(1);
    const cv = leaf(project, 'c').feature.shape.rings[0]!.vertexIds;
    expect(ab[0]!.vertexIds.filter((v) => cv.includes(v))).toHaveLength(3);
    expect(verifySampleBytes(bytesOf(project), project).ok).toBe(true);
  });

  it('±180 度で切れた面を継ぎ直し、全周する輪は +180 の頂点をずらして長い辺を刻む', () => {
    const c = collection(
      polygonFeature('R', [square(170, 60, 180, 70)], [square(-180, 60, -170, 70)]),
      polygonFeature('ANT', [[[-180, -70], [-90, -72], [0, -70], [90, -72], [180, -70], [180, -90], [-180, -90]]]),
    );
    const { project, log } = buildSampleProject(def([area('r', ['R']), area('ant', ['ANT'])]), { s: c });
    expect(log.stitched).toEqual(['r']);
    expect(log.nudged).toEqual(['ant']);
    expect(leaf(project, 'r').feature.shape.rings).toHaveLength(1);
    // 全周する輪は、画面の［一周の輪郭に変換］と同じ、海岸線だけの一周の輪郭になる（地図の端の辺が無い）。
    const ant = leaf(project, 'ant');
    expect(ant.feature.shape.rings.map((r) => r.circlingSide)).toEqual([POLE_SIDE.South]);
    const antLats = [...ant.history.series.entries[0]!.anchor.snapshot.vertices.byId.values()].map((v) => v.coordinate.lat);
    expect(Math.min(...antLats)).toBeGreaterThanOrEqual(-72);
    const report = verifySampleBytes(bytesOf(project), project);
    expect(report.inconsistencies).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('全周する輪の、極のすぐ手前の頂点を極に置く（Natural Earth の 50m は南極点を南緯 89.998926 度と書く）', () => {
    const c = collection(polygonFeature('ANT', [[[-180, -70], [-90, -72], [0, -70], [90, -72], [180, -70], [180, -89.998926], [0, -89.998926], [-180, -89.998926]]]));
    const { project } = buildSampleProject(def([area('ant', ['ANT'])]), { s: c });
    expect(leaf(project, 'ant').feature.shape.rings.map((r) => r.circlingSide)).toEqual([POLE_SIDE.South]);
    expect(verifySampleBytes(bytesOf(project), project).ok).toBe(true);
  });

  it('outline で、経線と緯線の区画を極まで書け、隣の区画と頂点を共有し、経度 180 度をまたげる', () => {
    const zone = (id: string, west: number, east: number) => ({
      kind: 'area', id, name: id, from: 1950, parent: 'all', outline: [[west, -90], [east, -90], [east, -60], [west, -60]],
    });
    const { project } = buildSampleProject(
      def([{ kind: 'aggregate', id: 'all', name: '全体', from: 1950 }, zone('a', 45, 160), zone('b', 160, 210), zone('c', -150, -20), zone('d', -20, 45)]),
      {},
    );
    const ids = (id: string) => leaf(project, id).feature.shape.rings[0]!.vertexIds;
    for (const [x, y] of [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'a']] as const) {
      expect(ids(x).filter((v) => ids(y).includes(v)), `${x} と ${y} の境の頂点`).toHaveLength(2);
    }
    const report = verifySampleBytes(bytesOf(project), project);
    expect(report.inconsistencies).toEqual([]);
    expect(report.topology).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('集約地物の 3 段・点情報・刻んだ線情報を書ける', () => {
    const c = collection(
      ...TWO.features,
      { type: 'Feature', properties: { NAME: 'P' }, geometry: { type: 'Point', coordinates: [5, 5] } },
    );
    const d = def([
      { kind: 'aggregate', id: 'top', name: '共同体', from: 1950 },
      { kind: 'aggregate', id: 'mid', name: '連邦', from: 1950, parent: 'top' },
      area('a', ['A'], { parent: 'mid' }),
      area('b', ['B'], { parent: 'mid' }),
      { kind: 'point', id: 'p', name: '都', from: 1950, at: { source: 's', where: { NAME: 'P' } } },
      { kind: 'line', id: 'l', name: '南緯 60 度', from: 1950, path: [[-180, -60], [179, -60]], stepDeg: 5 },
    ]);
    const { project } = buildSampleProject(d, { s: c });
    const line = project.histories.find((h) => h.featureId === 'l')!.series.entries[0]!.anchor.snapshot.features[0]!;
    expect(line.kind === FEATURE_KIND.Line && line.vertexIds.length).toBeGreaterThan(70);
    expect(verifySampleBytes(bytesOf(project), project).ok).toBe(true);
  });

  it('zoomMax を設定の「最大ズーム倍率」に書き、書かなければ新規作成の既定のまま', () => {
    const raw = { id: 't', title: 't', projectName: 't', timeline: { min: 1900, max: 2000 }, sources: { s: 'ne_10m_admin_0_countries' } };
    const features = [area('a', ['A'])];
    const plain = buildSampleProject(parseSampleDefinition({ ...raw, features }), { s: TWO }).project;
    const raised = buildSampleProject(parseSampleDefinition({ ...raw, features, zoomMax: 1000 }), { s: TWO }).project;
    expect(raised.uiSettings.project.zoomMax).toBe(1000);
    expect(plain.uiSettings.project.zoomMax).not.toBe(1000);
    expect(verifySampleBytes(bytesOf(raised), raised).ok).toBe(true);
  });

  it('1 つの元が選んだ地物が 2 つ以上なら地物ごとに和を取り、穴に入った地物で穴を埋める', () => {
    const c = collection(polygonFeature('A', [square(0, 0, 10, 10), square(4, 4, 6, 6)]), polygonFeature('H', [square(4, 4, 6, 6)]), polygonFeature('B', [square(10, 0, 20, 10)]));
    const d = def([{ kind: 'area', id: 'u', name: '和', from: 1950, parts: [{ source: 's', where: { NAME: ['A', 'H', 'B'] } }] }]);
    const { project, log } = buildSampleProject(d, { s: c });
    const { feature } = leaf(project, 'u');
    expect(feature.shape.rings.length).toBe(1);
    expect(log.unioned).toEqual(['u']);
    expect(verifySampleBytes(bytesOf(project), project).ok).toBe(true);
  });

  it('終わりの年（to）を歴史の錨の終わりにし、読み直しても食い違い 0', () => {
    const d = def([
      { kind: 'aggregate', id: 'u', name: '連邦', from: 1950, to: 1960 },
      area('a', ['A'], { parent: 'u', to: 1960 }),
      area('b', ['B'], { parent: 'u', to: 1960 }),
    ]);
    const { project } = buildSampleProject(d, { s: TWO });
    for (const h of project.histories) expect(h.series.entries[0]!.end).toEqual({ granularity: 'year', year: 1960 });
    expect(leaf(project, 'a').feature.attributes.endYear).toBe(1960);
    expect(verifySampleBytes(bytesOf(project), project).ok).toBe(true);
  });

  it('下位領域の始まりの年が違っても、集約地物の歴史の錨は 1 本で、読み直しても食い違い 0', () => {
    const d = def([
      { kind: 'aggregate', id: 'u', name: '連邦', from: 1950 },
      area('a', ['A'], { parent: 'u' }),
      area('b', ['B'], { parent: 'u', from: 1970, to: 1990 }),
    ]);
    const { project } = buildSampleProject(d, { s: TWO });
    const u = project.histories.find((h) => h.featureId === 'u')!.series.entries;
    const y = (year: number) => ({ granularity: 'year', year });
    expect(u.map((e) => [e.start, e.end])).toEqual([[y(1950), null]]);
    const index = existenceIndexOf(project.histories, getCalendar('gregorian'));
    expect([1950, 1970, 1990].map((year) => recordedChildrenAt(index, asFeatureId('u'), timePointYear(year)).map(String))).toEqual([['a'], ['a', 'b'], ['a']]);
    const report = verifySampleBytes(bytesOf(project), project);
    expect(report.inconsistencies).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('下位領域の居ない区間がある集約地物も、歴史の錨 1 本で書く。その区間だけ存在せず、読み直しても食い違い 0', () => {
    const d = def([
      { kind: 'aggregate', id: 'u', name: '連邦', from: 1950 },
      area('a', ['A'], { parent: 'u', to: 1960 }),
      area('b', ['B'], { parent: 'u', from: 1970, to: 1990 }),
    ]);
    const { project } = buildSampleProject(d, { s: TWO });
    expect(project.histories.find((h) => h.featureId === 'u')!.series.entries).toHaveLength(1);
    const index = existenceIndexOf(project.histories, getCalendar('gregorian'));
    expect(existenceIntervals(index, asFeatureId('u'))).toEqual([
      { start: timePointYear(1950), end: timePointYear(1960) },
      { start: timePointYear(1970), end: timePointYear(1990) },
    ]);
    const report = verifySampleBytes(bytesOf(project), project);
    expect(report).toMatchObject({ ok: true, inconsistencies: [], autoRealigned: 0, roundTripEqual: true });
  });

  it('月日つきの始まりと終わりをそのまま歴史の錨に書き、同じ年の歴史の錨も別々に検査する', () => {
    const d = def([
      { kind: 'aggregate', id: 'u', name: '連邦', from: '1950-03-01' },
      area('a', ['A'], { parent: 'u', from: '1950-03-01', to: '1950-11-02' }),
      area('b', ['B'], { parent: 'u', from: '1950-11' }),
    ]);
    const { project } = buildSampleProject(d, { s: TWO });
    const spans = Object.fromEntries(project.histories.map((h) => [h.featureId, h.series.entries.map((e) => [e.start, e.end])]));
    const march = { granularity: 'yearMonthDay', year: 1950, month: 3, day: 1 };
    expect(spans).toEqual({
      u: [[march, null]],
      a: [[march, { granularity: 'yearMonthDay', year: 1950, month: 11, day: 2 }]],
      b: [[{ granularity: 'yearMonth', year: 1950, month: 11 }, null]],
    });
    expect(verifySampleBytes(bytesOf(project), project).ok).toBe(true);
  });

  it.each(['1950-02-30', '1950-13', '1950/3/1', '1950'])('暦に無い日付と書き方の違う日付（%s）を断る', (from) => {
    expect(() => def([area('a', ['A'], { from })])).toThrow(/歴上点「/);
  });

  it('同じ年の中でも、終わりが始まりより新しくない地物を断る', () => {
    expect(() => def([area('a', ['A'], { from: '1950-11-02', to: '1950-03-01' })])).toThrow(/新しく/);
  });

  it('時間軸の上限の年の途中から始まる地物を断り、上限の年の初めから始まる地物は通す', () => {
    // def の timeline は max 2000。上限は 2000 年の初めなので、2000-11-02 から始まる地物は表示できない。
    expect(() => def([area('a', ['A'], { from: '2000-11-02' })])).toThrow(/時間軸の上限/);
    expect(() => def([area('a', ['A'], { from: 2001 })])).toThrow(/時間軸の上限/);
    expect(() => def([area('a', ['A'], { from: '2000-01-01' })])).not.toThrow();
  });

  it('いちばん早い下位領域より前に始まる集約地物を断る', () => {
    const d = def([{ kind: 'aggregate', id: 'u', name: '連邦', from: 1940 }, area('a', ['A'], { parent: 'u' })]);
    expect(() => buildSampleProject(d, { s: TWO })).toThrow(/1940年に下位領域が無い/);
  });

  it('自分と交わる輪を断る（アプリの読み込みの検査は見ない。B323）', () => {
    const c = collection(polygonFeature('X', [[[0, 0], [10, 10], [10, 0], [0, 10]]]));
    expect(() => buildSampleProject(def([area('x', ['X'])]), { s: c })).toThrow(SampleBuildError);
  });

  it('omit の点を含む多角形（当時は別の単位だった島など）を除き、どれにも入らない点は断る', () => {
    const c = collection(polygonFeature('M', [square(0, 0, 10, 10)], [square(20, 0, 22, 2)], [square(30, 0, 32, 2)]));
    const withOmit = (omit: [number, number][]) =>
      def([{ kind: 'area', id: 'm', name: 'm', from: 1950, parts: [{ source: 's', where: { NAME: 'M' }, omit }] }]);
    const { project } = buildSampleProject(withOmit([[21, 1]]), { s: c });
    const rings = leaf(project, 'm').feature.shape.rings;
    expect(rings).toHaveLength(2);
    const store = project.histories[0]!.series.entries[0]!.anchor.snapshot.vertices;
    const xs = [...store.byId.values()].map((v) => v.coordinate.lon);
    expect(xs.some((x) => x >= 20 && x <= 22)).toBe(false);
    expect(xs.some((x) => x >= 30)).toBe(true);
    expect(() => buildSampleProject(withOmit([[50, 50]]), { s: c })).toThrow(/omit の点/);
  });

  it('定義の誤りを読み込みで断る', () => {
    expect(() => def([area('a', ['A'], { parent: 'nope' })])).toThrow(/上位領域/);
    expect(() => def([area('a', ['A'], { outline: square(0, 0, 1, 1) })])).toThrow(/outline と parts/);
    expect(() => def([area('a', [], { parts: undefined })])).toThrow(/outline と parts/);
    expect(() =>
      parseSampleDefinition({ id: 't', title: 't', projectName: 't', timeline: { min: 0, max: 1 }, sources: { s: 'nope' }, features: [] }),
    ).toThrow(/元データの鍵/);
  });
});

describe('生成器の形の検査（わざと壊した入力）', () => {
  it('座標が同じで id が違う頂点を拾い、確かめが通らない', () => {
    const { project } = buildSampleProject(def([area('a', ['A']), area('b', ['B'])]), { s: TWO });
    const { feature, history } = leaf(project, 'b');
    const shared = feature.shape.rings[0]!.vertexIds.find((v) => leaf(project, 'a').feature.shape.rings[0]!.vertexIds.includes(v))!;
    const entry = history.series.entries[0]!;
    const body = entry.anchor.snapshot.vertices.byId.get(shared)!;
    const fresh = createVertex(asVertexId('v-fresh'), body.coordinate);
    const ring = feature.shape.rings[0]!;
    const broken: Feature = {
      ...feature,
      shape: { rings: [{ ...ring, vertexIds: ring.vertexIds.map((v) => (v === shared ? fresh.id : v)) }] },
    };
    const store = createVertexStore([...[...entry.anchor.snapshot.vertices.byId.values()].filter((v) => v.id !== shared), fresh]);
    const brokenProject: DomainProject = {
      ...project,
      histories: project.histories.map((h) =>
        h !== history
          ? h
          : { ...h, series: { entries: [{ ...entry, anchor: { ...entry.anchor, snapshot: { features: [broken], vertices: store } } }] } },
      ),
    };
    expect(checkSampleTopology(brokenProject).map((p) => p.kind)).toContain(TOPOLOGY_PROBLEM.SameCoordinateDifferentId);
    expect(verifySampleBytes(bytesOf(brokenProject), brokenProject).ok).toBe(false);
  });

  it('境の片側にしか無い頂点（T 字の継ぎ目）を拾い、確かめが通らない', () => {
    const c = collection(
      polygonFeature('A', [[[0, 0], [10, 0], [10, 5], [10, 10], [0, 10]]]),
      polygonFeature('B', [square(10, 0, 20, 10)]),
    );
    const { project } = buildSampleProject(def([area('a', ['A']), area('b', ['B'])]), { s: c });
    const problems = checkSampleTopology(project);
    expect(problems.map((p) => p.kind)).toEqual([TOPOLOGY_PROBLEM.TJunction]);
    expect(problems[0]!.featureIds).toEqual(['a', 'b']);
    expect(verifySampleBytes(bytesOf(project), project).ok).toBe(false);
  });

  it('同じ年の中で月日の時点でだけ並ぶ面の T 字の継ぎ目を拾う', () => {
    // a は 1950 年の初めから、b は 1950 年 6 月 1 日から。1950 年の初めの時点には b が
    // 存在しないので、年単位でだけ見ると継ぎ目は見つからない。6 月 1 日の時点で見つかることを
    // 確かめる。
    const c = collection(
      polygonFeature('A', [[[0, 0], [10, 0], [10, 5], [10, 10], [0, 10]]]),
      polygonFeature('B', [square(10, 0, 20, 10)]),
    );
    const { project } = buildSampleProject(
      def([area('a', ['A']), area('b', ['B'], { from: '1950-06-01' })]),
      { s: c },
    );
    const problems = checkSampleTopology(project);
    expect(problems.map((p) => p.kind)).toEqual([TOPOLOGY_PROBLEM.TJunction]);
    expect(problems[0]!.at).toEqual({ granularity: 'yearMonthDay', year: 1950, month: 6, day: 1 });
    expect(problems[0]!.featureIds).toEqual(['a', 'b']);
    expect(verifySampleBytes(bytesOf(project), project).ok).toBe(false);
  });
});
