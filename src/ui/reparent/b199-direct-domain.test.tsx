// B199: 所属変更で地物を形を持つ末端の下へ移すと、末端は集約地物 ＋ 直轄領になる（FR-37）。直轄領は下位領域の
// 境の頂点を同じ id で引く（B192）ので、移した地物が後の年の錨でその頂点を動かすなら、直轄領もその年で割れて
// 動いた先を持たないと、同じ id の座標が年によって食い違う（読み込みの検査の vertex-coordinate-divergence）。
//
// 確定は画面と同じ道（所属変更の提案 `buildAffiliationProposalForTargets` → 本物の束ね
// `createLiveAffiliationBinding`）を通す。
//
//   npx vitest run src/ui/reparent/b199-direct-domain.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../../domain/anchor';
import { createAnchorEntry, resolveAt } from '../../domain/anchor-series';
import { parentExisting } from '../../domain/affiliation/decision';
import { isLegalNewParent } from '../../domain/affiliation/candidates';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { FEATURE_KIND, createLeafFeature, isDirectDomainLeaf, referencedVertexIds, type Feature, type LeafFeature } from '../../domain/feature';
import { alignMultiPolygon } from '../../domain/geo/index';
import { buildForest } from '../../domain/hierarchy/forest';
import { resolveFeatureArea } from '../../domain/hierarchy/resolve-shape';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import { checkConsistency, type DomainProject, type FeatureHistory } from '../../domain/persistence/index';
import { netLonLatArea } from '../../domain/promotion/subtract-across-seam';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../../domain/vertex';
import { createLiveAffiliationBinding } from '../consistency-binding';

import { toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const Y = (y: number) => timePointYear(y);
const P = asFeatureId('P');
const C1 = asFeatureId('C1');

type Corner = readonly [id: string, lon: number, lat: number];

interface Face {
  readonly feature: LeafFeature;
  readonly vertices: readonly Vertex[];
}

function face(id: string, corners: readonly Corner[], parent?: FeatureId): Face {
  const vertices = corners.map(([vid, lon, lat]) => createVertex(asVertexId(vid), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 0),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    parent === undefined ? {} : { parentId: parent },
  );
  return { feature, vertices };
}

function history(owner: string, entries: ReadonlyArray<{ readonly year: number; readonly face: Face }>): FeatureHistory {
  return {
    featureId: asFeatureId(owner),
    series: {
      entries: entries.map((e) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${owner}-${String(e.year)}`), {
            features: [e.face.feature],
            vertices: createVertexStore(e.face.vertices),
          }),
          Y(e.year),
        ),
      ),
    },
  };
}

function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function featuresAt(root: DomainProject, year: number): Feature[] {
  const out: Feature[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, Y(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.features);
  }
  return out;
}

function verticesAt(root: DomainProject, year: number): Vertex[] {
  const out: Vertex[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, Y(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  return out;
}

const issues = (root: DomainProject): string[] =>
  checkConsistency(root, calendar).inconsistencies.map(
    (i) => `${i.kind}:${i.detail ?? ''}:${i.featureIds.map(String).join(',')}`,
  );

function areaAt(root: DomainProject, id: FeatureId, year: number): number {
  const r = resolveFeatureArea(buildForest(featuresAt(root, year)), createVertexStore(verticesAt(root, year)), id);
  if (r.status !== 'ok') throw new Error(`形が解けない: ${String(id)}`);
  return netLonLatArea(alignMultiPolygon(r.area));
}

const directDomainOf = (root: DomainProject, year: number): Feature | undefined =>
  featuresAt(root, year).find((f) => isDirectDomainLeaf(f) && f.parentId === P);

const startsOf = (root: DomainProject, id: FeatureId): readonly number[] =>
  root.histories.find((h) => h.featureId === id)!.series.entries.map((e) => e.start.year);

/** その年に直轄領が引く頂点の、その年の体の座標。 */
function directDomainBodies(root: DomainProject, year: number): Record<string, readonly [number, number]> {
  const dd = directDomainOf(root, year);
  if (dd === undefined) return {};
  const store = createVertexStore(verticesAt(root, year));
  const out: Record<string, readonly [number, number]> = {};
  for (const vid of referencedVertexIds(dd)) {
    const body = getVertex(store, vid)!;
    out[String(vid)] = [body.coordinate.lon, body.coordinate.lat];
  }
  return out;
}

/** 画面と同じ道で、`year` に `ids` を `parent` の下へ移す確定。 */
function reparentUnder(root: DomainProject, ids: readonly FeatureId[], parent: FeatureId, year: number): DomainProject {
  const r = buildAffiliationProposalForTargets(featuresAt(root, year), ids, parentExisting(parent), {
    idState: createIdGeneratorState(0, 0),
    now: () => 1,
    vertexStore: createVertexStore(verticesAt(root, year)),
  });
  if (r.status !== 'proposal') throw new Error(`所属変更の提案が断られた: ${JSON.stringify(r)}`);
  let n = 0;
  const result = createLiveAffiliationBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`nv-${String((n += 1))}`),
    nextRingId: () => asRingId(`nr-${String((n += 1))}`),
  }).startProcess(toAffiliationEditProposal(r.proposal, Y(year)));
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
  return result.state;
}

// P: 0 年から (0,0)-(100,100)。C1: P の東隣の (100,10)-(120,20)。角 c0 (100,10)・c3 (100,20) は P の東の辺の上に
// あるが、P はそこに頂点を持たない（T 字。板で削った形と同じ）。
const parentP = () => face('P', [['p0', 0, 0], ['p1', 100, 0], ['p2', 100, 100], ['p3', 0, 100]]);
const c1 = (c0: readonly [number, number]) =>
  face('C1', [['c0', c0[0], c0[1]], ['c1', 120, 10], ['c2', 120, 20], ['c3', 100, 20]]);

describe('B199 — 所属変更で地物を末端の下へ移すと、直轄領はその地物の後の年の動きも持つ', () => {
  it('C1 が 500 年に c0 を (105,10) へ動かす記録を持ち、0 年に C1 を P の下へ移す: 直轄領も 500 年で割れ、読み込みの検査は何も言わない', () => {
    const root = project([
      history('P', [{ year: 0, face: parentP() }]),
      history('C1', [
        { year: 0, face: c1([100, 10]) },
        { year: 500, face: c1([105, 10]) },
      ]),
    ]);
    expect(issues(root)).toEqual([]);
    // 画面の板の候補と確定が使う述語でも、P は C1 の上位領域に選べる（画面の関門は先に断らない）。
    expect(isLegalNewParent(buildForest(featuresAt(root, 0)), C1, P).ok).toBe(true);
    const s = reparentUnder(root, [C1], P, 0);
    expect(issues(s)).toEqual([]);
    // 直轄領は 0 年から C1 の T 字の角 c0・c3 を引く（B192）。
    expect(directDomainBodies(s, 0)).toMatchObject({ c0: [100, 10], c3: [100, 20] });
    // 500 年: c0 は (105,10) へ動き P の辺から離れるので、直轄領は c0 を引かない（引くなら動いた先の座標で）。
    const at500 = directDomainBodies(s, 500);
    expect(at500['c0'] === undefined || (at500['c0'][0] === 105 && at500['c0'][1] === 10)).toBe(true);
    expect(issues(s)).toEqual([]);
    for (const year of [0, 500, 600]) {
      expect(featuresAt(s, year).find((f) => f.id === P)?.kind).toBe(FEATURE_KIND.Aggregate);
      expect(areaAt(s, directDomainOf(s, year)!.id, year)).toBeCloseTo(10000, 6);
    }
    expect(startsOf(s, P)).toEqual([0]);
  });

  it('対照: c0 が動かない C1 なら、直轄領は 0 年の 1 本のまま。検査は何も言わない', () => {
    const root = project([
      history('P', [{ year: 0, face: parentP() }]),
      history('C1', [
        { year: 0, face: c1([100, 10]) },
        { year: 500, face: c1([100, 10]) },
      ]),
    ]);
    const s = reparentUnder(root, [C1], P, 0);
    expect(issues(s)).toEqual([]);
    expect(startsOf(s, directDomainOf(s, 0)!.id)).toEqual([0]);
  });

  it('B154 の残り: 末端 P が 1000・1500 年に錨を持ち、右下の角 p1 を隣 N と共有して 1500 年に (45,0) へ動かす。外の面 L を 1000 年に P の下へ移すと、P は 1500 年の錨でも集約地物 ＋ 直轄領になり、直轄領は p1 を動いた先で持つ', () => {
    const p = (p1: readonly [number, number]) => face('P', [['p0', 0, 0], ['p1', p1[0], p1[1]], ['p2', 40, 40], ['p3', 0, 40]]);
    const n = (p1: readonly [number, number]) => face('N', [['p1', p1[0], p1[1]], ['n1', 80, 0], ['n2', 80, 40], ['p2', 40, 40]]);
    const L = asFeatureId('L');
    const root = project([
      history('P', [
        { year: 1000, face: p([40, 0]) },
        { year: 1500, face: p([45, 0]) },
      ]),
      history('N', [
        { year: 1000, face: n([40, 0]) },
        { year: 1500, face: n([45, 0]) },
      ]),
      history('L', [{ year: 1000, face: face('L', [['l0', -20, 10], ['l1', -10, 10], ['l2', -10, 20], ['l3', -20, 20]]) }]),
    ]);
    expect(issues(root)).toEqual([]);
    const s = reparentUnder(root, [L], P, 1000);
    // 直す前は、読み込みの検査で (1) p1 の座標の食い違い（直轄領が 1000 年の座標のまま 1500 年も持つこと）
    // と、(2) 1500 年の P が「子を持つ末端」になっていることの 2 点が報告された。
    expect(issues(s)).toEqual([]);
    for (const year of [1000, 1500, 1600]) {
      expect(featuresAt(s, year).find((f) => f.id === P)?.kind).toBe(FEATURE_KIND.Aggregate);
      expect(featuresAt(s, year).find((f) => f.id === L)?.parentId).toBe(P);
    }
    expect(directDomainBodies(s, 1000)).toMatchObject({ p1: [40, 0] });
    expect(directDomainBodies(s, 1500)).toMatchObject({ p1: [45, 0] });
    expect(areaAt(s, directDomainOf(s, 1000)!.id, 1000)).toBeCloseTo(1600, 6);
    expect(areaAt(s, directDomainOf(s, 1500)!.id, 1500)).toBeCloseTo(1700, 6);
    // 直轄領は 1 つの id（提案で作成されたもの）で、形の変わる年ごとに歴史の錨を持つ。P の 1500 年の歴史の錨は、
    // 形が直轄領へ移って 1000 年と同じ内容の集約地物になったため消える（仮決定 64・B370）。
    expect(new Set([1000, 1500].map((y) => directDomainOf(s, y)!.id)).size).toBe(1);
    expect(startsOf(s, directDomainOf(s, 1000)!.id)).toEqual([1000, 1500]);
    expect(startsOf(s, P)).toEqual([1000]);
  });

  it('板で上書きした直轄領の名前は、年ごとに作り直しても全部の年で残る', () => {
    const root = project([
      history('P', [{ year: 0, face: parentP() }]),
      history('C1', [
        { year: 0, face: c1([100, 10]) },
        { year: 500, face: c1([105, 10]) },
      ]),
    ]);
    const r = buildAffiliationProposalForTargets(featuresAt(root, 0), [C1], parentExisting(P), {
      idState: createIdGeneratorState(0, 0),
      now: () => 1,
      vertexStore: createVertexStore(verticesAt(root, 0)),
      directDomainNameOverride: 'P の本領',
    });
    if (r.status !== 'proposal') throw new Error('提案が断られた');
    const result = createLiveAffiliationBinding({ getRoot: () => root }).startProcess(toAffiliationEditProposal(r.proposal, Y(0)));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const ddId = r.proposal.createdIds.find((id) => r.proposal.nextFeatures.find((f) => f.id === id && isDirectDomainLeaf(f)))!;
    for (const year of [0, 500]) {
      const dd = directDomainOf(result.state, year)!;
      expect(dd.id).toBe(ddId);
      expect(dd.attributes.name).toBe('P の本領');
    }
  });

  it('提案が採番した直轄領の id が、確定の年には居ない別の地物の id と同じでも、その地物の記録を残して別の id で作る（GPT の審査）', () => {
    // 提案は確定の年の地物だけを避けて採番する（この入力では f-1-1）。-500〜-100 年にだけ居る地物 f-1-1 を置く。
    const ghost = face('f-1-1', [['g0', -50, 0], ['g1', -40, 0], ['g2', -40, 10], ['g3', -50, 10]]);
    const ghostHistory: FeatureHistory = {
      featureId: asFeatureId('f-1-1'),
      series: {
        entries: [
          createAnchorEntry(
            createAnchor(asAnchorId('a-ghost'), { features: [ghost.feature], vertices: createVertexStore(ghost.vertices) }),
            Y(-500),
            Y(-100),
          ),
        ],
      },
    };
    const root = project([
      history('P', [{ year: 0, face: parentP() }]),
      history('C1', [
        { year: 0, face: c1([100, 10]) },
        { year: 500, face: c1([105, 10]) },
      ]),
      ghostHistory,
    ]);
    expect(issues(root)).toEqual([]);
    const s = reparentUnder(root, [C1], P, 0);
    expect(issues(s)).toEqual([]);
    expect(s.histories.filter((h) => h.featureId === asFeatureId('f-1-1'))).toEqual([ghostHistory]);
    const dd = directDomainOf(s, 0)!;
    expect(String(dd.id)).not.toBe('f-1-1');
    expect(directDomainOf(s, 500)!.id).toBe(dd.id);
  });
});

