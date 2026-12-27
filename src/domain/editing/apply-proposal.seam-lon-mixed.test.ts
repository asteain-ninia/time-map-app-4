// B344 の続き: 同じ点の経度が、記録の中で 180 と -180 の 2 通りの表記で並ぶ形の分割・合体（審査の探針 p5）。
// 期待はどれも「分けた・結んだ年から先、境の点 (±180, 10) を引く全部の地物が 1 つの id と 1 通りの経度で引く」。
// - T1・T2: 同じ id の頂点が、分ける・結ぶ年は 180、後の錨は同じ点の -180（後の年に面を動かして戻した形。
//   画面の操作の列で作ったものが `ui/map/edit-session.seam-move-back.test.ts`）。
// - T1r: その逆（分ける年は -180、後の錨は 180）。直す前の B344 で壊れた記録を続けて編集すると、この形になる。
// - T3: 同じ点に 180 の id と -180 の別の id が並ぶ。
// - T4・T4b・T5・T6: 角 (±180, 10) に接する穴をあけた後、結ぶ・分ける。穴あけは、新しくできた地物の角を元の
//   地物と同じ頂点で引く（B281。以前は同じ点に 180 の id と -180 の別の id ができ、その形を結ぶ・分けると崩れた）。
// 根はどれも、後の錨で「動いていないか」を問う比べが 180 と -180 を別の点と読んでいたこと
// （`geo/seam.ts` の `samePointAcrossSeam` で継ぎ目をまたいで同じ点と読む）。
import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries, resolveAt } from '../anchor-series';
import { parentNone } from '../affiliation/decision';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { DRILL_STATUS, drillRegion } from '../drill/drill';
import { toEditProposal as drillToEdit } from '../drill/proposal';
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
import { createMergeVertexReuseCheck, createVertexReuseCheck } from '../vertex-reuse';
import { applyDrillProposal, applySplitProposal } from './apply-carve-proposal';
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
function history(id: string, anchors: readonly (readonly [number, readonly Vertex[]])[]): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: normalizeSeries(
      anchors.map(([year, vertices], i) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`${id}-${String(year)}`), createAnchorSnapshot([leaf(id, vertices)], createVertexStore(vertices))),
          timePointYear(year),
          i + 1 < anchors.length ? timePointYear(anchors[i + 1]![0]) : null,
        ),
      ),
      CAL,
    ),
  };
}
const proj = (histories: FeatureHistory[]): DomainProject => ({ histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS });

function featuresAt(root: DomainProject, year: number): Feature[] {
  return root.histories.flatMap((h) => {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    return r.kind === 'present' ? [...r.entry.anchor.snapshot.features] : [];
  });
}
function verticesAt(root: DomainProject, year: number): Vertex[] {
  const seen = new Map<string, Vertex>();
  for (const h of root.histories) {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    if (r.kind !== 'present') continue;
    for (const x of r.entry.anchor.snapshot.vertices.byId.values()) if (!seen.has(String(x.id))) seen.set(String(x.id), x);
  }
  return [...seen.values()];
}

function split(root: DomainProject, target: string, year: number, line: readonly [number, number][], inheritIndex = 0): DomainProject {
  const t = timePointYear(year);
  const r = resolveAt(root.histories.find((h) => h.featureId === asFeatureId(target))!.series, t, CAL);
  if (r.kind !== 'present') throw new Error('居ない');
  const feature = r.entry.anchor.snapshot.features.find((f) => f.id === asFeatureId(target))!;
  if (feature.kind !== FEATURE_KIND.Leaf) throw new Error('末端でない');
  const store = r.entry.anchor.snapshot.vertices;
  const result = executeSplit(feature, store, createOpenKnifeLine(line.map(([lon, lat]) => createCoordinate(lon, lat))));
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

function merge(root: DomainProject, targets: readonly string[], year: number): DomainProject {
  const t = timePointYear(year);
  const r = buildMergeProposal({
    features: featuresAt(root, year),
    vertices: createVertexStore(verticesAt(root, year)),
    targetIds: targets.map((x) => asFeatureId(x)),
    parentDecision: parentNone,
    propertyDecision: propertyInherit(asFeatureId(targets[0]!)),
    ids: freshIdPorts(),
    reusable: createMergeVertexReuseCheck(root.histories, t, CAL),
  });
  if (r.status !== MERGE_STATUS.Proposal) throw new Error(`結合できない: ${JSON.stringify(r).slice(0, 300)}`);
  return applyMergeProposal(root, toMergeEditProposal(r.proposal, t), CAL);
}

/** `year` 年に点 (±180, lat) を引く地物を「地物:id=経度」で。 */
function at(root: DomainProject, year: number, lat: number): string[] {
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
function expectOne(root: DomainProject, years: readonly number[], lat = 10): void {
  for (const year of years) {
    const bodies = at(root, year, lat);
    const ids = new Set(bodies.map((x) => x.slice(x.indexOf(':') + 1, x.indexOf('='))));
    const lons = new Set(bodies.map((x) => x.slice(x.indexOf('=') + 1)));
    expect({ ids: ids.size, lons: lons.size }, `${String(year)} 年: ${bodies.join(' ')}`).toEqual({ ids: 1, lons: 1 });
  }
}

/** 同じ id の b が、0 年の錨は s0、1200 年の錨は同じ点の bLater（b を引く全部の地物が 1200 年の錨を持つ）。 */
function sameIdMixed(s0: 180 | -180, bLater: 180 | -180, northEast: boolean): DomainProject {
  const a = v('a', s0, 0);
  const b = v('b', s0, 10);
  const bL = v('b', bLater, 10);
  const c = v('c', 170, 10);
  const n2 = v('n2', s0, 20);
  const n3 = v('n3', 170, 20);
  const w0 = v('w0', 170, 0);
  const e1 = v('e1', -170, 0);
  const e2 = v('e2', -170, 10);
  const ne2 = v('ne2', -170, 20);
  return proj([
    history('W', [[0, [w0, a, b, c]], [1200, [w0, a, bL, c]]]),
    history('E', [[0, [a, e1, e2, b]], [1200, [a, e1, e2, bL]]]),
    history('N', [[0, [c, b, n2, n3]], [1200, [c, bL, n2, n3]]]),
    ...(northEast ? [history('NE', [[0, [b, e2, ne2, n2]], [1200, [bL, e2, ne2, n2]]])] : []),
  ]);
}

/** 班のテストと同じ形（W・E は 1200 年に a を動かした錨を持つ。`later` が偽なら持たない）。 */
function teamProject(later = true): DomainProject {
  const a = v('a', 180, 0);
  const aMoved = v('a', 179.5, 1);
  const b = v('b', 180, 10);
  const c = v('c', 170, 10);
  const n2 = v('n2', 180, 20);
  const w0 = v('w0', 170, 0);
  const e1 = v('e1', -170, 0);
  const e2 = v('e2', -170, 10);
  return proj([
    history('W', [[0, [w0, a, b, c]], ...(later ? ([[1200, [w0, aMoved, b, c]]] as const) : [])]),
    history('E', [[0, [a, e1, e2, b]], ...(later ? ([[1200, [aMoved, e1, e2, b]]] as const) : [])]),
    history('N', [[0, [c, b, n2, v('n3', 170, 20)]]]),
    history('NE', [[0, [b, e2, v('ne2', -170, 20), n2]]]),
  ]);
}

/** 1000 年に N の南東の角 b (180,10) に接する三角形（(176,10)-(180,10)-(176,14)）を穴あけする。新しい地物の id を返す。 */
function drillAtCorner(root: DomainProject): { root: DomainProject; hole: string } {
  const t = timePointYear(1000);
  const target = featuresAt(root, 1000).find((f) => f.id === asFeatureId('N'))!;
  const d = drillRegion({
    target,
    store: createVertexStore(verticesAt(root, 1000)),
    region: [createCoordinate(176, 10), createCoordinate(180, 10), createCoordinate(176, 14)],
    editBaseTime: t,
    newProperties: { attributes: createBasicAttributes('穴', 1000, 3000), color: COLOR },
    ids: freshIdPorts(),
    reusable: createVertexReuseCheck(root.histories, t, CAL),
  });
  if (d.status !== DRILL_STATUS.Drilled) throw new Error(JSON.stringify(d).slice(0, 300));
  const after = applyDrillProposal(root, drillToEdit(d.proposal, t), CAL);
  const hole = featuresAt(after, 1000).find((f) => /^f-\d+$/.test(String(f.id)))!;
  return { root: after, hole: String(hole.id) };
}

describe('B344: 同じ点の経度が 180 と -180 の 2 通りで記録された形の分割・合体', () => {
  it('T1 分割: 同じ id の頂点が、分ける年は 180、後の錨は同じ点の -180（新しくできた地物がその頂点を引く分け方）', () => {
    expect(checkConsistency(sameIdMixed(180, -180, false), CAL).inconsistencies).toEqual([]);
    expectOne(split(sameIdMixed(180, -180, false), 'N', 1000, [[175.37, -80], [175.37, 80]], 1), [1000, 1200, 2000]);
  });

  it('T2 合体: 同じ id の頂点が、結ぶ年は 180、後の錨は同じ点の -180', () => {
    expect(checkConsistency(sameIdMixed(180, -180, true), CAL).inconsistencies).toEqual([]);
    expectOne(merge(sameIdMixed(180, -180, true), ['N', 'NE'], 1000), [1000, 1200, 2000]);
  });

  it('T1r 分割（直し残し）: 分ける年は -180、後の錨は同じ点の 180', () => {
    expectOne(split(sameIdMixed(-180, 180, false), 'N', 1000, [[175.37, -80], [175.37, 80]], 1), [1000, 1200, 2000]);
  });

  it('T3 合体: N は b(180)、NE は同じ点を別の id b2(-180) で引き、W・E は b2 を引く（N を先に選ぶ）', () => {
    const a = v('a', -180, 0);
    const aMoved = v('a', 179.5, 1);
    const b = v('b', 180, 10);
    const b2 = v('b2', -180, 10);
    const c = v('c', 170, 10);
    const n2 = v('n2', 180, 20);
    const e2 = v('e2', -170, 10);
    const root = proj([
      history('W', [[0, [v('w0', 170, 0), a, b2, c]], [1200, [v('w0', 170, 0), aMoved, b2, c]]]),
      history('E', [[0, [a, v('e1', -170, 0), e2, b2]], [1200, [aMoved, v('e1', -170, 0), e2, b2]]]),
      history('N', [[0, [c, b, n2, v('n3', 170, 20)]]]),
      history('NE', [[0, [b2, e2, v('ne2', -170, 20), n2]]]),
    ]);
    // 入力そのものは読み込みの検査を通る。
    expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
    expectOne(merge(root, ['N', 'NE'], 1000), [1000, 1200, 2000]);
  });

  it('T4 穴あけ → 結び直し（直し残し）: N の角 b(180,10) に接する穴をあけ、穴の地物を先に選んで N と結ぶ', () => {
    const drilled = drillAtCorner(teamProject());
    // 穴あけの結果: 点 (±180,10) を、N・穴の地物・隣が 1 つの id と 1 通りの経度で引く（B281）。
    expectOne(drilled.root, [1000, 1200, 2000]);
    expect(at(drilled.root, 1000, 10).some((x) => x.startsWith(`${drilled.hole}:`))).toBe(true);
    expect(checkConsistency(drilled.root, CAL).inconsistencies).toEqual([]);
    expectOne(merge(drilled.root, [drilled.hole, 'N'], 1000), [1000, 1200, 2000]);
  });

  it('T4b 穴あけ → 結び直し: N を先に選ぶ', () => {
    const drilled = drillAtCorner(teamProject());
    expectOne(merge(drilled.root, ['N', drilled.hole], 1000), [1000, 1200, 2000]);
  });

  it.each([
    { later: true, label: 'T5 W・E が 1200 年の錨を持つ' },
    { later: false, label: 'T6 W・E は 0 年の錨だけ（読み込んだまま）' },
  ])(
    '穴あけ → 穴の地物を角 b を通る線で分ける → 1200 年に片の名前を変える → 1000 年に N と残りの片を結ぶ（N を先に選ぶ）: $label',
    ({ later }) => {
      const drilled = drillAtCorner(teamProject(later));
      // 穴の地物（(176,10)-(180,10)-(176,14)）を、角 (180,10) に折れ点を置いた線で 2 つに分ける（頂点への吸着と同じ形）。
      const cut = split(drilled.root, drilled.hole, 1000, [[-179, 9], [180, 10], [174, 13]], 0);
      const piece = featuresAt(cut, 1000).find((f) => /^f-\d+$/.test(String(f.id)) && String(f.id) !== drilled.hole)!;
      // 2 つの片も、隣と同じ 1 つの id・1 通りの経度で角を引く。
      expectOne(cut, [1000]);
      const held = at(cut, 1000, 10);
      expect(held.filter((x) => x.startsWith(`${drilled.hole}:`) || x.startsWith(`${String(piece.id)}:`)), held.join(' ')).toHaveLength(2);
      // 1200 年に、新しい片の名前だけを変えた錨を足す（属性の編集と同じ形: 形と頂点の体はそのまま）。
      const hs = cut.histories.map((h) => {
        if (h.featureId !== piece.id) return h;
        const entry = h.series.entries[h.series.entries.length - 1]!;
        const snap = entry.anchor.snapshot;
        const renamed = snap.features.map((f) =>
          f.kind === FEATURE_KIND.Leaf && f.id === piece.id
            ? createLeafFeature(f.id, createBasicAttributes('名前を変えた片', 1000, 3000), f.color, f.shape)
            : f,
        );
        return {
          featureId: h.featureId,
          series: normalizeSeries(
            [
              createAnchorEntry(entry.anchor, entry.start, timePointYear(1200)),
              createAnchorEntry(
                createAnchor(asAnchorId(`${String(piece.id)}-1200`), createAnchorSnapshot(renamed, snap.vertices)),
                timePointYear(1200),
                null,
              ),
            ],
            CAL,
          ),
        };
      });
      const edited = proj(hs);
      // 結ぶ前の入力は、読み込みの検査を通る。
      expect(checkConsistency(edited, CAL).inconsistencies).toEqual([]);
      const merged = merge(edited, ['N', drilled.hole], 1000);
      expectOne(merged, [1000, 1200, 2000]);
    },
  );
});
