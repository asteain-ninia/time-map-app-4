// B344: 経度 180 ちょうどの頂点を共有する面を、後の年に錨がある状態で前の年に分割すると、同じ頂点が
// 歴史の錨ごとに経度 180 と -180 の 2 通りで記録され、データ整合性チェックが共有頂点の座標の食い違いを言った。
// 新しくできた地物の側がその頂点を引く分け方では、食い違いは言われないまま、後の年に隣だけが元の id に残り、
// 頂点の共有が切れた。結合（合体）にも同じ形があった（§5.44）。
//
// 根: 後ろの錨に出てくる頂点は使い回さず新しい id にする（B136・`createVertexReuseCheck`）。そのとき
// 新しい体を `storedCoordinate`（[-180, 180) へ畳む）で作っていたので、保存された経度 180 が -180 に
// 書き換わった。確定の年の錨は新しい体（-180）を受け、後ろの錨への引き継ぎは元の記録（180）と比べるので、
// - 名前だけを替える道（今は無い。新しくできた地物が引かない角は元の id のまま。B368 の S6）では、後ろの錨の体が 180 の
//   まま残って、同じ id の体が食い違い、
// - 座標が同じ錨だけ付け替える道（`repointSnapshotWhereUnmoved`）では、180 と -180 を「動いた」と読んで
//   付け替えず、隣が元の id に残った。
// 直し: 元の頂点と同じ点に作る新しい id の体は、元の頂点の経度の表記（360 の整数倍の選び方）を保つ
// （`vertex-reuse.ts` の `freshBodyCoordinate`）。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries, resolveAt } from '../anchor-series';
import { parentNone } from '../affiliation/decision';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { FEATURE_KIND, createLeafFeature, referencedVertexIds, type Feature, type LeafFeature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { freshIdPorts } from '../knife/fixtures';
import { createOpenKnifeLine } from '../knife/knife-line';
import { assembleSplitProposal, createInheritanceChoiceAt, toEditProposal } from '../knife/proposal';
import { executeSplit } from '../knife/split-geometry';
import { propertyInherit } from '../merge/decision';
import { MERGE_STATUS, buildMergeProposal, toMergeEditProposal } from '../merge/proposal';
import { checkConsistency } from '../persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../persistence/index';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../vertex';
import { createVertexReuseCheck } from '../vertex-reuse';
import { applySplitProposal } from './apply-carve-proposal';
import { applyMergeProposal } from './apply-merge-proposal';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), createCoordinate(lon, lat));

const leaf = (id: string, vs: readonly Vertex[]): LeafFeature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(`${id}国`, 0, 3000),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), vs.map((x) => x.id))]),
  );

/** `[開始の年, 頂点]` を古い順に並べた、1 つの末端の履歴（終わりは次の錨の開始）。 */
function history(id: string, anchors: readonly (readonly [number, readonly Vertex[]])[]): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: normalizeSeries(
      anchors.map(([year, vertices], i) =>
        createAnchorEntry(
          createAnchor(
            asAnchorId(`${id}-${String(year)}`),
            createAnchorSnapshot([leaf(id, vertices)], createVertexStore(vertices)),
          ),
          timePointYear(year),
          i + 1 < anchors.length ? timePointYear(anchors[i + 1]![0]) : null,
        ),
      ),
      CAL,
    ),
  };
}

/**
 * W（経度 170〜180、緯度 0〜10）と E（-180〜-170）が経度 180 の頂点 a・b を共有し、N（170〜180、10〜20）が
 * W の北に接して b を W・E と共有する。1200 年に W・E が共有する角 a を動かした錨がある（「頂点」の道具で
 * 動かしたのと同じ形。N は a を引かないので 1200 年の錨を持たない）。
 * - `seamLon`: 境の頂点の保存された経度。
 * - `later`: 偽なら 1200 年の錨を置かない（年の順に操作したのと同じ形）。
 * - `northEast`: 真なら、E の北に接する NE（-180〜-170、10〜20）を置く。N と b・n2 を、E と e2 を共有する。
 */
function project(seamLon: 180 | -180, later = true, northEast = false): DomainProject {
  const a = v('a', seamLon, 0);
  const aMoved = v('a', 179.5, 1);
  const b = v('b', seamLon, 10);
  const c = v('c', 170, 10);
  const n2 = v('n2', seamLon, 20);
  const w0 = v('w0', 170, 0);
  const e1 = v('e1', -170, 0);
  const e2 = v('e2', -170, 10);
  return {
    histories: [
      history('W', [[0, [w0, a, b, c]], ...(later ? ([[1200, [w0, aMoved, b, c]]] as const) : [])]),
      history('E', [[0, [a, e1, e2, b]], ...(later ? ([[1200, [aMoved, e1, e2, b]]] as const) : [])]),
      history('N', [[0, [c, b, n2, v('n3', 170, 20)]]]),
      ...(northEast ? [history('NE', [[0, [b, e2, v('ne2', -170, 20), n2]]])] : []),
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function featuresAt(root: DomainProject, year: number): Feature[] {
  return root.histories.flatMap((h) => {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    return r.kind === 'present' ? [...r.entry.anchor.snapshot.features] : [];
  });
}

function verticesAt(root: DomainProject, year: number): Vertex[] {
  return root.histories.flatMap((h) => {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    return r.kind === 'present' ? [...r.entry.anchor.snapshot.vertices.byId.values()] : [];
  });
}

/**
 * 画面と同じく、後ろの錨に出てくる頂点を片に使い回さずに、N を `year` 年に経度 `lon` の線で分ける。
 * `inheritIndex` の片が N を継ぐ（どちらの片が経度 180 の頂点を引くかで、後ろの錨への引き継ぎの道が変わる）。
 */
function splitN(root: DomainProject, year: number, lon: number, inheritIndex = 0): DomainProject {
  const t = timePointYear(year);
  const r = resolveAt(root.histories.find((h) => h.featureId === asFeatureId('N'))!.series, t, CAL);
  if (r.kind !== 'present') throw new Error('N が居ない');
  const feature = r.entry.anchor.snapshot.features[0]!;
  if (feature.kind !== FEATURE_KIND.Leaf) throw new Error('N が末端でない');
  const store = r.entry.anchor.snapshot.vertices;
  const result = executeSplit(
    feature,
    store,
    createOpenKnifeLine([createCoordinate(lon, -80), createCoordinate(lon, 80)]),
  );
  if (result === undefined) throw new Error('分けられない線');
  const proposal = assembleSplitProposal({
    target: feature,
    store: store.byId,
    result,
    choice: createInheritanceChoiceAt(inheritIndex),
    nonInherited: { attributes: createBasicAttributes('新しい片', year, 3000), color: COLOR },
    ids: freshIdPorts(),
    reusable: createVertexReuseCheck(root.histories, t, CAL),
  });
  return applySplitProposal(root, toEditProposal(proposal, t), CAL);
}

/** 画面と同じく、後ろの錨に出てくる頂点を使い回さずに、N と NE を `year` 年に合体（結合）する。 */
function mergeNorth(root: DomainProject, year: number): DomainProject {
  const t = timePointYear(year);
  const r = buildMergeProposal({
    features: featuresAt(root, year),
    vertices: createVertexStore(verticesAt(root, year)),
    targetIds: [asFeatureId('N'), asFeatureId('NE')],
    parentDecision: parentNone,
    propertyDecision: propertyInherit(asFeatureId('N')),
    ids: freshIdPorts(),
    reusable: createVertexReuseCheck(root.histories, t, CAL),
  });
  if (r.status !== MERGE_STATUS.Proposal) throw new Error(`結合できない: ${r.status}`);
  return applyMergeProposal(root, toMergeEditProposal(r.proposal, t), CAL);
}

/** `year` 年に、緯度 `lat` で経度 ±180 にある頂点を、地物ごとに「地物:id=経度」で挙げる。 */
function seamBodies(root: DomainProject, year: number, lat: number): string[] {
  const out: string[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    if (r.kind !== 'present') continue;
    for (const f of r.entry.anchor.snapshot.features) {
      for (const id of referencedVertexIds(f)) {
        const body = getVertex(r.entry.anchor.snapshot.vertices, id);
        if (body === undefined || body.coordinate.lat !== lat || Math.abs(body.coordinate.lon) !== 180) continue;
        out.push(`${String(f.id)}:${String(id)}=${String(body.coordinate.lon)}`);
      }
    }
  }
  return [...new Set(out)].sort();
}

/** 「地物:id=経度」の並びから、地物の数と、id の組と経度の組。 */
function summary(bodies: readonly string[]): { owners: number; ids: Set<string>; lons: Set<string> } {
  return {
    owners: new Set(bodies.map((x) => x.slice(0, x.indexOf(':')))).size,
    ids: new Set(bodies.map((x) => x.slice(x.indexOf(':') + 1, x.indexOf('=')))),
    lons: new Set(bodies.map((x) => x.slice(x.indexOf('=') + 1))),
  };
}

/** 分けた・結んだ年から先の年ごとに、境の頂点 (±180, 10) を `owners` の地物が 1 つの id と経度 `lon` で引く。 */
function expectOneSeamVertex(root: DomainProject, years: readonly number[], owners: number, lon: string): void {
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
  for (const year of years) {
    const bodies = seamBodies(root, year, 10);
    expect(summary(bodies), `${String(year)} 年 ${bodies.join(' ')}`).toEqual({
      owners,
      ids: new Set([summary(bodies).ids.values().next().value]),
      lons: new Set([lon]),
    });
  }
}

describe('B344: 経度 180 ちょうどの頂点を共有する面を、前の年に分割する', () => {
  // 片の並びの 0・1 のどちらが N を継いでも（新しくできた地物が経度 180 の頂点を引くか引かないか）同じ。
  // W・E と、N の片のうち経度 180 の側の 3 つが引く。
  it.each([0, 1])('後の年に錨があっても、共有頂点を 1 つの id と 1 通りの座標で引き続ける（継ぐ片 %i）', (inheritIndex) => {
    expectOneSeamVertex(splitN(project(180), 1000, 175.37, inheritIndex), [1000, 1200, 2000], 3, '180');
  });

  it.each([0, 1])('-180 で記録した形は -180 のまま（継ぐ片 %i）', (inheritIndex) => {
    expectOneSeamVertex(splitN(project(-180), 1000, 175.37, inheritIndex), [1000, 1200, 2000], 3, '-180');
  });

  it('後の年に錨が無ければ（年の順の操作と同じ形）、元の頂点をそのまま使い回す', () => {
    const after = splitN(project(180, false), 1000, 175.37);
    expectOneSeamVertex(after, [1000, 2000], 3, '180');
    expect(summary(seamBodies(after, 1000, 10)).ids).toEqual(new Set(['b']));
  });
});

describe('B344 の写し（§5.44）: 経度 180 ちょうどの頂点を共有する面を、前の年に合体（結合）する', () => {
  // W・E と、結んだ国の 3 つが引く。
  it('後の年に錨があっても、共有頂点を 1 つの id と 1 通りの座標で引き続ける', () => {
    expectOneSeamVertex(mergeNorth(project(180, true, true), 1000), [1000, 1200, 2000], 3, '180');
  });

  it('-180 で記録した形は -180 のまま', () => {
    expectOneSeamVertex(mergeNorth(project(-180, true, true), 1000), [1000, 1200, 2000], 3, '-180');
  });
});
