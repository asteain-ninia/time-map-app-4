// B324 の C-1 — 下位領域が上位領域からはみ出すと、上位領域の辺と下位領域の辺の交点で、直轄領に新しい頂点ができる。
// その頂点は下位領域の辺にも入れて共有頂点にする。入れないと、交点が下位領域の頂点と頂点の間に乗る形（T 字）が残り、
// はみ出した下位領域の外の角を後の年に動かしたとき、上位領域の中に、どの地物の土地でもない隙間ができた。
//
// 追加の確定（`createLiveAddBinding`）と頂点の移動（`createLiveEditBinding`）を、画面と同じ束ねで通す。1 人目の
// 下位領域は直轄領を作る道（`materializeDirectDomainOverTime`）、2 人目は既にある直轄領から削る道
// （`settle-after-add.ts` の `carveDirectDomains`）を通る。
//
//   npx vitest run src/ui/consistency-binding.direct-domain-crossing.test.tsx

import { describe, expect, it } from 'vitest';
import { aggregate } from '../domain/deletion/fixtures';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { manifestToProject, serialize } from '../domain/persistence/serialize';

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { parentExisting } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import {
  PROCESS_STATUS,
  createEditProposal,
  type ConflictsPendingResult,
  type ProcessResult,
} from '../domain/consistency/index';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import { createIdGeneratorState } from '../domain/id-generator';
import { createLeafFeature, isDirectDomainLeaf, withLeafShape, type Feature, type LeafFeature } from '../domain/feature';
import { alignMultiPolygon } from '../domain/geo/index';
import { buildForest } from '../domain/hierarchy/forest';
import { resolveFeatureArea } from '../domain/hierarchy/resolve-shape';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import {
  checkConsistency,
  detectUnsharedSeamInconsistencies,
  type FeatureHistory,
} from '../domain/persistence/index';
import { netLonLatArea } from '../domain/promotion/subtract-across-seam';
import { createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../domain/vertex';

import { createLiveAddBinding, createLiveAffiliationBinding, createLiveEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { featuresAt, verticesAt } from './live-lookup';
import { applyToEnd } from '../test-support/apply-to-end';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const Y = (y: number) => timePointYear(y);
const P = asFeatureId('P');
const C = asFeatureId('C');

type Corner = readonly [lon: number, lat: number];
const box = (west: number, east: number, south: number, north: number): readonly Corner[] => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
];

interface Face {
  readonly feature: LeafFeature;
  readonly vertices: readonly Vertex[];
}

/** 画面で描いた面と同じ形（存在期間は［描いた年, 描いた年］）。頂点の id は地物の id の小文字 ＋ 番号。 */
function face(id: string, corners: readonly Corner[], year: number, parent?: FeatureId): Face {
  const p = id.toLowerCase();
  const vertices = corners.map(([lon, lat], i) => createVertex(asVertexId(`${p}${String(i)}`), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, year, year),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    parent === undefined ? {} : { parentId: parent },
  );
  return { feature, vertices };
}

/** 頂点の id を指定した面。 */
function faceWithIds(
  id: string,
  corners: ReadonlyArray<readonly [string, number, number]>,
  year: number,
  parent?: FeatureId,
): Face {
  const vertices = corners.map(([v, lon, lat]) => createVertex(asVertexId(v), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, year, year),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    parent === undefined ? {} : { parentId: parent },
  );
  return { feature, vertices };
}

function history(owner: string, year: number, piece: Face): FeatureHistory {
  return {
    featureId: asFeatureId(owner),
    series: {
      entries: [
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${owner}-${String(year)}`), {
            features: [piece.feature],
            vertices: createVertexStore(piece.vertices),
          }),
          Y(year),
        ),
      ],
    },
  };
}

function project(histories: readonly FeatureHistory[]): DomainRoot {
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

function access(root: DomainRoot) {
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
  };
}

/** 板を出さずに追加を確定する（出たら失敗）。 */
function add(root: DomainRoot, added: Face, year: number): DomainRoot {
  const result = createLiveAddBinding(access(root)).startProcess(
    createEditProposal(added.feature.id, Y(year), {
      feature: added.feature,
      vertices: added.vertices,
      sharedCandidateIds: new Map<never, never>(),
    }),
  );
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
  return result.state;
}

/** 吸着した頂点（id → 吸着先の地物）を添えて、板を出さずに追加を確定する。 */
function addSnapped(root: DomainRoot, added: Face, year: number, shared: ReadonlyArray<readonly [string, string]>): DomainRoot {
  const result = createLiveAddBinding(access(root)).startProcess(
    createEditProposal(added.feature.id, Y(year), {
      feature: added.feature,
      vertices: added.vertices,
      sharedCandidateIds: new Map(shared.map(([v, f]) => [asVertexId(v), asFeatureId(f)] as const)),
    }),
  );
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
  return result.state;
}

/** 板（重なりのダイアログ）で `priority` を優先して追加を確定する。削られるのは相手の側。 */
function addResolving(
  root: DomainRoot,
  added: Face,
  year: number,
  priority: FeatureId,
  other: FeatureId,
  shared: ReadonlyArray<readonly [string, string]> = [],
): DomainRoot {
  const proposal = createEditProposal(added.feature.id, Y(year), {
    feature: added.feature,
    vertices: added.vertices,
    sharedCandidateIds: new Map(shared.map(([v, f]) => [asVertexId(v), asFeatureId(f)] as const)),
  });
  const binding = createLiveAddBinding(access(root));
  const first = paused(binding.startProcess(proposal));
  const adjust = priority === added.feature.id ? other : added.feature.id;
  const result = applyToEnd(binding, proposal)(
    first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: priority, adjustFeatureId: adjust })),
  );
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
  return result.state;
}

function paused(result: ProcessResult<DomainRoot>): ConflictsPendingResult<DomainRoot> {
  if (result.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${result.status}`);
  return result;
}

/**
 * 画面と同じ経路（所属変更の提案 → 実際のまとめ処理）で、`year` に `ids` を `parent` の下へ移す。重なりの
 * ダイアログが出たら、`priority` を優先して 1 回で解決する（`priority` を渡していない場合は、ダイアログが出たら
 * 失敗とする）。
 */
function reparentUnder(
  root: DomainRoot,
  ids: readonly FeatureId[],
  parent: FeatureId,
  year: number,
  priority?: FeatureId,
): DomainRoot {
  const r = buildAffiliationProposalForTargets(at(root, year), ids, parentExisting(parent), {
    idState: createIdGeneratorState(0, 0),
    now: () => 1,
    vertexStore: verticesAt(root, Y(year)),
  });
  if (r.status !== 'proposal') throw new Error(`所属変更の提案が断られた: ${r.status}`);
  const binding = createLiveAffiliationBinding(access(root));
  const proposal = toAffiliationEditProposal(r.proposal, Y(year));
  let result = binding.startProcess(proposal);
  if (result.status === PROCESS_STATUS.ConflictsPending && priority !== undefined) {
    result = applyToEnd(binding, proposal)(
      result.conflicts.map((c) => ({
        conflictId: c.id,
        priorityFeatureId: priority,
        adjustFeatureId: c.a.featureId === priority ? c.b.featureId : c.a.featureId,
      })),
    );
  }
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
  return result.state;
}

/** 「頂点」の道具で、`year` に効いている `id` の形のまま、頂点 `vertexId` を `to` へ動かす。 */
function moveVertex(root: DomainRoot, id: FeatureId, year: number, vertexId: string, to: Corner): DomainRoot {
  const feature = at(root, year).find((f) => f.id === id);
  if (feature === undefined) throw new Error(`居ない: ${String(id)}`);
  const result = createLiveEditBinding(access(root), UI_COMMAND_LABEL.VertexMove).startProcess(
    createEditProposal(id, Y(year), {
      feature,
      vertices: [createVertex(asVertexId(vertexId), { lon: to[0], lat: to[1] })],
    }),
  );
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
  return result.state;
}

const at = (root: DomainRoot, year: number): readonly Feature[] => featuresAt(root, Y(year));

function directDomainId(root: DomainRoot): FeatureId {
  for (const h of root.histories) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) if (isDirectDomainLeaf(f)) return f.id;
    }
  }
  throw new Error('直轄領が無い');
}

function areaAt(root: DomainRoot, id: FeatureId, year: number): number {
  const r = resolveFeatureArea(buildForest(at(root, year)), verticesAt(root, Y(year)), id);
  if (r.status !== 'ok') throw new Error(`形が解けない: ${String(id)}`);
  return netLonLatArea(alignMultiPolygon(r.area));
}

/** `id` がその年に引く頂点の、id@経度,緯度 の並び。 */
function cited(root: DomainRoot, id: FeatureId, year: number): readonly string[] {
  const f = at(root, year).find((x) => x.id === id);
  if (f === undefined || f.kind !== 'leaf') return [];
  const store = verticesAt(root, Y(year));
  return f.shape.rings.flatMap((r) =>
    r.vertexIds.map((v) => {
      const c = getVertex(store, v)?.coordinate;
      return `${String(v)}@${String(c?.lon)},${String(c?.lat)}`;
    }),
  );
}

const loadIssues = (root: DomainRoot): readonly string[] =>
  checkConsistency(root, calendar).inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`);

/** 共有頂点でつながっていない境界（B324 の検出。データ整合性チェックにはまだ組み込んでいないので、直接呼び出す）。 */
const seams = (root: DomainRoot): readonly string[] =>
  detectUnsharedSeamInconsistencies(root.histories, calendar).map(
    (i) => `${i.detail ?? ''}:${i.featureNames.join('|')}@${String(i.atTime?.year)}`,
  );

const PARENT_BOX = box(0, 40, 0, 40); // 1600
/** 親の東の辺（経度 40）をまたぐ 10×10。親の中が 50、外が 50。 */
const STRADDLE_BOX = box(35, 45, 10, 20);

describe('B324 の C-1 — 直轄領の交点を、はみ出した下位領域の辺にも入れる', () => {
  it('1 人目の下位領域が親からはみ出す: 直轄領の交点 (40,10)・(40,20) を、下位領域も同じ頂点で引く', () => {
    const root0 = project([history('P', 1000, face('P', PARENT_BOX, 1000))]);
    const one = add(root0, face('C', STRADDLE_BOX, 1000, P), 1000);
    const dd = directDomainId(one);
    const crossings = cited(one, dd, 1000).filter((v) => v.endsWith('@40,10') || v.endsWith('@40,20'));
    expect(crossings).toHaveLength(2);
    for (const v of crossings) expect(cited(one, C, 1000)).toContain(v);
    // 下位領域の記録は描いた年の 1 本のまま。
    expect(one.histories.find((h) => h.featureId === C)?.series.entries).toHaveLength(1);
    expect(seams(one)).toEqual([]);
    expect(loadIssues(one)).toEqual([]);
  });

  it('交点を入れた後に、もう 1 人の下位領域を親の中に足す: 直轄領は交点を採番し直さず、同じ頂点を引き続ける', () => {
    const root0 = project([history('P', 1000, face('P', PARENT_BOX, 1000))]);
    const one = add(root0, face('C', STRADDLE_BOX, 1000, P), 1000);
    const dd = directDomainId(one);
    const crossingsOf = (root: DomainRoot) =>
      cited(root, dd, 1000).filter((v) => v.endsWith('@40,10') || v.endsWith('@40,20'));
    const two = add(one, face('C2', box(5, 15, 5, 15), 1000, P), 1000);
    expect(crossingsOf(two)).toEqual(crossingsOf(one));
    expect(seams(two)).toEqual([]);
  });

  it('はみ出した下位領域の外の角を 1100 年に (45,10) → (45,14) へ動かす: 上位領域の中に隙間ができない（上位領域の面積は直轄領と下位領域の和）', () => {
    const root0 = project([history('P', 1000, face('P', PARENT_BOX, 1000))]);
    const one = add(root0, face('C', STRADDLE_BOX, 1000, P), 1000);
    const dd = directDomainId(one);
    const moved = moveVertex(one, C, 1100, 'c1', [45, 14]);
    // 直轄領は変わらない（1600 − 50）。下位領域の辺は交点 (40,10) で折れるので、減るのは親の外の三角形 (40,10)・
    // (45,10)・(45,14) の 10 だけ。直す前は辺がまっすぐになり、親の中の三角形 (35,10)・(40,10)・(40,12) の 5 がどの
    // 地物の土地でもない隙間になった（上位領域は 1635 で、直轄領と下位領域の和より 5 小さい）。
    expect(areaAt(moved, dd, 1100)).toBeCloseTo(1550, 6);
    expect(areaAt(moved, C, 1100)).toBeCloseTo(90, 6);
    expect(areaAt(moved, P, 1100)).toBeCloseTo(areaAt(moved, dd, 1100) + areaAt(moved, C, 1100), 6);
    expect(areaAt(moved, P, 1100)).toBeCloseTo(1640, 6);
    expect(seams(moved)).toEqual([]);
    expect(loadIssues(moved)).toEqual([]);
  });

  it('2 人目の下位領域が親からはみ出す: 直轄領から削って新しく振った交点を、2 人目も同じ頂点で引く', () => {
    const root0 = project([history('P', 1000, face('P', PARENT_BOX, 1000))]);
    const one = add(root0, face('C1', box(5, 15, 5, 15), 1000, P), 1000);
    const dd = directDomainId(one);
    const two = add(one, face('C', STRADDLE_BOX, 1000, P), 1000);
    const crossings = cited(two, dd, 1000).filter((v) => v.endsWith('@40,10') || v.endsWith('@40,20'));
    expect(crossings).toHaveLength(2);
    for (const v of crossings) expect(cited(two, C, 1000)).toContain(v);
    expect(seams(two)).toEqual([]);
    expect(loadIssues(two)).toEqual([]);
  });

  it('2 人目のはみ出した外の角を 1100 年に動かす: 上位領域の中に隙間ができない', () => {
    const root0 = project([history('P', 1000, face('P', PARENT_BOX, 1000))]);
    const one = add(root0, face('C1', box(5, 15, 5, 15), 1000, P), 1000);
    const dd = directDomainId(one);
    const two = add(one, face('C', STRADDLE_BOX, 1000, P), 1000);
    const moved = moveVertex(two, C, 1100, 'c1', [45, 14]);
    // 直轄領は 1600 − 100 − 50。
    expect(areaAt(moved, dd, 1100)).toBeCloseTo(1450, 6);
    expect(areaAt(moved, P, 1100)).toBeCloseTo(1450 + 100 + 90, 6);
    expect(seams(moved)).toEqual([]);
    expect(loadIssues(moved)).toEqual([]);
  });

  describe('はみ出した下位領域が、上位領域と東の辺を共有する外の隣 N に重なる（後始末は重なりのダイアログより先に走る）', () => {
    const N = asFeatureId('N');
    const base = () =>
      project([
        history('P', 1000, faceWithIds('P', [['p0', 0, 0], ['p1', 40, 0], ['p2', 40, 40], ['p3', 0, 40]], 1000)),
        history('N', 1000, faceWithIds('N', [['p1', 40, 0], ['n1', 60, 0], ['n2', 60, 40], ['p2', 40, 40]], 1000)),
      ]);
    // 交点 (40,10)・(40,20) は N の西の辺 p1–p2 の途中にも乗る。どちらを優先しても、直轄領・下位領域・N の 3 つが
    // 同じ頂点を参照する。交点を下位領域にだけ入れていた版では、N を優先すると不具合があった。削る前から下位領域が
    // 参照していた交点を、削った角を N の辺へ入れる処理が新しい角とみなさず、N の辺の途中に交点が残った。
    const crossingsShared = (s: DomainRoot): void => {
      const dd = directDomainId(s);
      const crossings = cited(s, dd, 1000).filter((v) => v.endsWith('@40,10') || v.endsWith('@40,20'));
      expect(crossings).toHaveLength(2);
      for (const v of crossings) {
        expect(cited(s, C, 1000)).toContain(v);
        expect(cited(s, N, 1000)).toContain(v);
      }
      expect(seams(s)).toEqual([]);
      expect(loadIssues(s)).toEqual([]);
    };

    it('1 人目・N を優先（下位領域を削る）', () => {
      crossingsShared(addResolving(base(), face('C', STRADDLE_BOX, 1000, P), 1000, N, N));
    });

    it('1 人目・下位領域を優先（N を削る）', () => {
      crossingsShared(addResolving(base(), face('C', STRADDLE_BOX, 1000, P), 1000, C, N));
    });

    it('2 人目・N を優先', () => {
      const one = add(base(), face('C1', box(5, 15, 5, 15), 1000, P), 1000);
      crossingsShared(addResolving(one, face('C', STRADDLE_BOX, 1000, P), 1000, N, N));
    });

    it('2 人目・下位領域を優先', () => {
      const one = add(base(), face('C1', box(5, 15, 5, 15), 1000, P), 1000);
      crossingsShared(addResolving(one, face('C', STRADDLE_BOX, 1000, P), 1000, C, N));
    });
  });

  it('所属変更で、上位領域の東の辺をまたぐ最上位の面を、その上位領域の下へ移す: 直轄領の交点を、移した面も同じ頂点で引く', () => {
    const root0 = project([
      history('P', 1000, face('P', PARENT_BOX, 1000)),
      history('C', 1000, face('C', STRADDLE_BOX, 1000)),
    ]);
    const s = reparentUnder(root0, [C], P, 1000);
    const dd = directDomainId(s);
    const crossings = cited(s, dd, 1000).filter((v) => v.endsWith('@40,10') || v.endsWith('@40,20'));
    expect(crossings).toHaveLength(2);
    for (const v of crossings) expect(cited(s, C, 1000)).toContain(v);
    expect(seams(s)).toEqual([]);
    expect(loadIssues(s)).toEqual([]);
  });

  describe('交点 (40,20) を持つ下位領域 C の北に、同じくはみ出す D を C の北の角へ吸着して足す（2 人目の削りで (40,20) が直轄領の角でなくなる。審査の探針 7a・8）', () => {
    const D = asFeatureId('D');
    /** D: (35..45)×(20..30)。南の 2 角は C の北の 2 角（c3・c2）そのもの。 */
    const faceD = (parent?: FeatureId): Face =>
      faceWithIds('D', [['c3', 35, 20], ['c2', 45, 20], ['d2', 45, 30], ['d3', 35, 30]], 1000, parent);
    const crossingAt2020 = (s: DomainRoot): readonly string[] =>
      cited(s, C, 1000).filter((v) => v.endsWith('@40,20'));

    const viaAdd = (): DomainRoot => {
      const root0 = project([history('P', 1000, face('P', PARENT_BOX, 1000))]);
      const one = add(root0, face('C', STRADDLE_BOX, 1000, P), 1000);
      return addSnapped(one, faceD(P), 1000, [['c3', 'C'], ['c2', 'C']]);
    };

    it('追加: C が持ち続ける (40,20) を、D も同じ頂点で引く', () => {
      const s = viaAdd();
      const [x] = crossingAt2020(s);
      expect(x).toBeDefined();
      expect(cited(s, D, 1000)).toContain(x);
      expect(seams(s)).toEqual([]);
      expect(loadIssues(s)).toEqual([]);
    });

    it('追加の後、1100 年に C と D の共有の角 (45,20) を (45,24) へ動かす: 上位領域の中に隙間ができない', () => {
      for (const who of [C, D]) {
        const moved = moveVertex(viaAdd(), who, 1100, 'c2', [45, 24]);
        const dd = directDomainId(moved);
        // C は (40,20) で折れて 110、D も同じ頂点で折れて 90。直す前は D の辺がまっすぐで 80 になり、(40,20)・
        // (45,20)・(45,24) の三角形 10 のうち親の外でない部分も含めて、どの地物の土地でもない隙間ができた。
        expect(areaAt(moved, C, 1100)).toBeCloseTo(110, 6);
        expect(areaAt(moved, D, 1100)).toBeCloseTo(90, 6);
        expect(areaAt(moved, P, 1100)).toBeCloseTo(
          areaAt(moved, dd, 1100) + areaAt(moved, C, 1100) + areaAt(moved, D, 1100),
          6,
        );
        expect(seams(moved)).toEqual([]);
        expect(loadIssues(moved)).toEqual([]);
      }
    });

    it('所属変更: C（最上位）を P の下へ移し（D と直轄領の重なりは D を優先）、続けて D を P の下へ移す: C が持ち続ける (40,20) を、D も同じ頂点で引く', () => {
      // 所属変更で 2 つ目を集約地物の下へ移す処理は、直轄領を作り直さない（直轄領が必要なのは、形を持つ末端地物が
      // 下位領域を得るときだけ）。D と直轄領の重なりは、1 回目の所属変更で出る重なりのダイアログで、直轄領を削って
      // 解消する。
      const root0 = project([
        history('P', 1000, face('P', PARENT_BOX, 1000)),
        history('C', 1000, face('C', STRADDLE_BOX, 1000)),
        history('D', 1000, faceD()),
      ]);
      const one = reparentUnder(root0, [C], P, 1000, D);
      const s = reparentUnder(one, [D], P, 1000, D);
      const [x] = crossingAt2020(s);
      expect(x).toBeDefined();
      expect(cited(s, D, 1000)).toContain(x);
      expect(seams(s)).toEqual([]);
      expect(loadIssues(s)).toEqual([]);
    });
  });

  it('外の隣 N が上位領域の角 (40,0) だけを共有する所へ、2 人目 D（(35..45)×(0..10)）を足す: 国の外の N が引く角 (40,0) を D も引き、N がその角を動かすと D の境も一緒に動く（原則 9）', () => {
    // N: (40..50)×(-10..0)。北西の角が P の角 p1 (40,0)。D の南の辺 (35,0)–(45,0) は、p1 から東で N の北の辺に接する。
    const root0 = project([
      history('P', 1000, faceWithIds('P', [['p0', 0, 0], ['p1', 40, 0], ['p2', 40, 40], ['p3', 0, 40]], 1000)),
      history('N', 1000, faceWithIds('N', [['n0', 40, -10], ['n1', 50, -10], ['n2', 50, 0], ['p1', 40, 0]], 1000)),
    ]);
    const one = add(root0, face('C1', box(5, 10, 5, 10), 1000, P), 1000);
    const D = asFeatureId('D');
    const two = add(one, face('D', box(35, 45, 0, 10), 1000, P), 1000);
    expect(cited(two, D, 1000).filter((v) => v.startsWith('p1@'))).toHaveLength(1);
    expect(seams(two)).toEqual([]);
    const moved = moveVertex(two, asFeatureId('N'), 1500, 'p1', [40, -3]);
    // D の南の境が (40,-3) で折れ、底辺 10・高さ 3 の三角 15 だけ広がる。
    expect(areaAt(moved, D, 1500)).toBeCloseTo(100 + 15, 6);
    expect(areaAt(moved, D, 1400)).toBeCloseTo(100, 6);
    expect(seams(moved)).toEqual([]);
    expect(loadIssues(moved)).toEqual([]);
  });
});

describe('直轄領と下位領域の境の途中に、前からある角が乗る（B729）', () => {
  it.each([1, 2, 3])('所属変更で、別の領土が %i 頂点で一周しても三角形の辺に国の角を入れる', (count) => {
    const child = face('C', [[8, -2], [14, -4], [12, 2]], 1600);
    const cap = [-120, 0, 120].slice(0, count).map((lon, i) => createVertex(asVertexId(`n${String(i)}`), { lon, lat: 60 }));
    const ring = createTerritoryRing(asRingId('cap'), cap.map((v) => v.id), undefined, 'north');
    const root = project([
      history('P', 1600, face('P', box(0, 10, 0, 10), 1600)),
      history('C', 1600, {
        feature: withLeafShape(child.feature, createShape([...child.feature.shape.rings, ring])),
        vertices: [...child.vertices, ...cap],
      }),
    ]);
    const saved = manifestToProject(serialize(reparentUnder(root, [C], P, 1700)));
    expect(cited(saved, C, 1700)).toEqual(['c0@8,-2', 'c1@14,-4', 'c2@12,2', 'p1@10,0', ...cited(root, C, 1600).slice(-count)]);
    const moved = at(saved, 1700).find((f) => f.id === C);
    expect(moved?.kind === 'leaf' && moved.shape.rings[1]).toEqual(ring);
    expect(seams(saved)).toEqual([]);
    expect(loadIssues(saved)).toEqual([]);
  });

  it('国の角から 1 目盛り離れた下位領域は、追加を確定して開き直しても辺が曲がらない', () => {
    const root = project([history('P', 1600, face('P', box(0, 10, 0, 10), 1600))]);
    const child = face('C', [[8, -2.0000001], [14, -4], [12, 1.9999999]], 1700, P);
    const result = createLiveAddBinding(access(root)).startProcess(
      createEditProposal(C, Y(1700), { ...child, sharedCandidateIds: new Map<never, never>() }),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    expect(result.command.undo(result.state).state).toStrictEqual(root);
    for (const state of [result.state, manifestToProject(serialize(result.state))]) {
      expect(areaAt(state, C, 1700)).toBeCloseTo(15.9999998, 10);
      expect(cited(state, C, 1700)).toEqual(['c0@8,-2.0000001', 'c1@14,-4', 'c2@12,1.9999999']);
      expect(areaAt(state, directDomainId(state), 1700)).toBe(100);
    }
  });

  it('隣の角も同時に調べるときは、辺に乗る隣の角だけを入れ、辺から外れる国の角は入れない', () => {
    const root = project([
      history('P', 1600, face('P', box(0, 10, 0, 10), 1600)),
      history('N', 1600, face('N', [[11, -3.0000001], [10, -5], [12, -5]], 1600)),
    ]);
    const child = face('C', [[8, -2.0000001], [14, -4.0000001], [12, 1.9999999]], 1700, P);
    const saved = manifestToProject(serialize(add(root, child, 1700)));
    expect(cited(saved, C, 1700)).toContain('n0@11,-3.0000001');
    expect(cited(saved, C, 1700)).not.toContain('p1@10,0');
    expect(areaAt(saved, C, 1700)).toBeCloseTo(16, 10);
  });

  it('隣の角が入って辺が折れ、国の角がちょうど辺に乗ったら、国の角も入れる', () => {
    const root = project([
      history('P', 1600, face('P', box(0, 10, 0, 10), 1600)),
      history('N', 1600, face('N', [[12, 2], [13, 5], [11, 4]], 1600)),
    ]);
    const saved = manifestToProject(serialize(add(root, face('C', [[8, -2], [14, -4], [14, 3.9999999]], 1700, P), 1700)));
    expect(cited(saved, C, 1700)).toEqual(expect.arrayContaining(['n0@12,2', 'p1@10,0']));
    expect(areaAt(saved, C, 1700)).toBeCloseTo(23.9999999, 10);
    expect(seams(saved)).toEqual([]);
    expect(loadIssues(saved)).toEqual([]);
  });

  it.each([0, 1, 2])('隣がより古い年に一周する輪を持っていても、国の角はどの年にも入る（輪の始まり %i）', (turn) => {
    const cap = [['w0', 60, 0], ['w1', 180, 0], ['w2', -60, 0]] as const;
    const ringed = faceWithIds('N', [...cap.slice(turn), ...cap.slice(0, turn)], 900);
    const N900 = { ...ringed, feature: withLeafShape(ringed.feature, createShape([
      createTerritoryRing(asRingId('r-N'), ringed.vertices.map((v) => v.id), undefined, 'north')])) };
    const merge = (owner: string, pieces: readonly (readonly [number, number | undefined, Face])[]): FeatureHistory => ({
      featureId: asFeatureId(owner),
      series: { entries: pieces.map(([year, end, piece]) => createAnchorEntry(
        createAnchor(asAnchorId(`a-${owner}-${String(year)}`), { features: [piece.feature], vertices: createVertexStore(piece.vertices) }),
        Y(year), end === undefined ? undefined : Y(end))) },
    });
    const root = project([
      history('P', 1500, face('P', [[0, 0], [10, 10], [-10, 10]], 1500)),
      merge('N', [[900, 1000, N900], [1000, 1500, faceWithIds('N', [['w2', -10, 0], ['c1', 4, 0], ['n3', 4, 5], ['n4', -10, 5]], 1000)]]),
      merge('C', [
        [1000, 1500, faceWithIds('C', [['c3', -10, -5], ['c4', 10, -5], ['w0', 10, 0], ['c1', 4, 0], ['w2', -10, 0]], 1000)],
        [1500, undefined, faceWithIds('C', [['c3', -10, -5], ['c4', 10, -5], ['w0', 10, 0], ['w2', -10, 0]], 1500)],
      ]),
    ]);
    const saved = manifestToProject(serialize(reparentUnder(root, [C], P, 1700)));
    expect(cited(saved, C, 1700)).toContain('p0@0,0');
    for (const id of [C, asFeatureId('N')]) expect(cited(saved, id, 1000)).toContain('p0@0,0');
    expect(cited(saved, asFeatureId('N'), 900)).toContain('p0@0,0');
    expect(seams(saved)).toEqual([]);
    expect(loadIssues(saved)).toEqual([]);
  });

  it('国の角に接する下位領域を追加しても面積は変わらず、開き直しても角を共有する', () => {
    const root = project([history('P', 1600, face('P', box(0, 10, 0, 10), 1600))]);
    const child = face('C', [[8, -2], [14, -4], [12, 2]], 1700, P);
    const result = createLiveAddBinding(access(root)).startProcess(
      createEditProposal(C, Y(1700), { ...child, sharedCandidateIds: new Map<never, never>() }),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    expect(result.command.undo(result.state).state).toStrictEqual(root);
    const reopened = manifestToProject(serialize(result.state));
    expect(areaAt(reopened, P, 1650)).toBe(100);
    expect(areaAt(reopened, directDomainId(reopened), 1700)).toBe(100);
    expect(areaAt(reopened, C, 1700)).toBe(16);
    expect(cited(reopened, C, 1700)).toContain('p1@10,0');
    expect(seams(reopened)).toEqual([]);
    expect(loadIssues(reopened)).toEqual([]);
  });

  // 国の南の境は (6,0) で折れ、C の西の辺（経度 6）がその角を通って国の中へ入る。
  const parent = face('P', [[0, 0], [6, 0], [10, 4], [10, 10], [0, 10]], 1000);

  it('境の上の国の角を動かすと、直轄領と下位領域の境が一緒に動き、隙間も重なりもできない', () => {
    const s = add(project([history('P', 1000, parent)]), face('C', [[6, -3], [12, -3], [12, 5], [6, 5]], 1000, P), 1000);
    expect(seams(s)).toEqual([]);
    const moved = moveVertex(s, directDomainId(s), 1100, 'p1', [7, 0]);
    // C の西の辺が (7,0) で折れるので、C は底辺 8・高さ 1 の三角 4 だけ減る。
    expect(areaAt(moved, C, 1100)).toBeCloseTo(48 - 4, 6);
    expect(areaAt(moved, P, 1100)).toBeCloseTo(areaAt(moved, directDomainId(moved), 1100) + areaAt(moved, C, 1100), 6);
    expect(seams(moved)).toEqual([]);
    expect(loadIssues(moved)).toEqual([]);
  });

  // D も国の角 p1 を引き、C と重なる。先に D を追加し、C を残して D を削る。
  it.each([
    ['国の角の所で重なる', [['p1', 6, 0], ['d1', 9, 0], ['d2', 9, 3], ['d3', 6, 3]] as const],
    ['国の角から離れた所で重なる', [['p1', 6, 0], ['d1', 5, 2], ['d2', 7, 4.5], ['d3', 7, 5], ['d4', 4, 5], ['d5', 4, 2]] as const],
  ])('重なる兄弟を削った後も、残した下位領域と直轄領が国の角を共有する: %s', (_, corners) => {
    const D = asFeatureId('D');
    const one = addSnapped(project([history('P', 1000, parent)]), faceWithIds('D', corners, 1000, P), 1000, [['p1', 'P']]);
    const s = addResolving(one, face('C', [[6, -3], [12, -3], [12, 5], [6, 5]], 1000, P), 1000, C, D);
    const kept = at(s, 1000).find((f) => f.id === C) as LeafFeature;
    expect(kept.shape.rings.flatMap((r) => r.vertexIds.map(String))).toContain('p1');
    expect(seams(s)).toEqual([]);
    expect(loadIssues(s)).toEqual([]);
  });

  it('国の境が後の年に動いていても、2 人目の追加で直轄領との重なりのダイアログが出ない', () => {
    // 1800 年に国の角 p3 が動く。1700 年の境界と D の辺の交点を目盛りへ丸めた分だけ、1800 年の直轄領と D が
    // 重なっていた。
    const shape = (corner: Corner): readonly Corner[] => [[3.5, 6.9], [-1.3, 9.1], [-6.7, -1.1], corner, [5.6, -7.4]];
    const early = history('P', 1600, face('P', shape([-2.7, -4.8]), 1600)).series.entries[0]!;
    const late = history('P', 1800, face('P', shape([-2, -7.8]), 1800)).series.entries[0]!;
    const root = project([{ featureId: P, series: { entries: [createAnchorEntry(early.anchor, Y(1600), Y(1800)), late] } }]);
    const one = add(root, face('C', [[0.4, 1.1], [-1.9, -0.6], [0.5, -3.4]], 1700, P), 1700);
    const two = add(one, face('D', [[7.1, -5.1], [2.5, -2.9], [2.1, -2.3], [2.2, -8.9]], 1700, P), 1700);
    expect(seams(two)).toEqual([]);
    expect(loadIssues(two)).toEqual([]);
  });
});

it('B388 review: 覆い尽くした直轄領の空の歴史を残さない', () => {
  const p = asFeatureId('P');
  const a = face('A', [[10,0],[20,0],[20,10],[10,10]], 1000, p);
  const d = face('D', [[0,0],[10,0],[10,10],[0,10]], 1000, p);
  const direct = createLeafFeature(d.feature.id, d.feature.attributes, d.feature.color, d.feature.shape,
    {parentId:p, directDomain:true});
  const rows = history('D',1000,{feature:direct,vertices:d.vertices}).series.entries;
  const mark = (id:string, year:number, features:readonly Feature[]) =>
    createAnchorEntry(createAnchor(asAnchorId(id),{features,vertices:createVertexStore([])}),Y(year));
  const base = project([
    {featureId:p,series:{entries:[mark('p-1000',1000,[aggregate('P')]),mark('p-1500',1500,[aggregate('P')])]}},
    history('A',1000,a),
    {featureId:d.feature.id,series:{entries:[rows[0]!,mark('d-1500',1500,[])]}},
  ]);
  expect(checkBeforeSave(base,calendar)).toEqual([]);
  const x=face('X', [[0,0],[10,0],[10,10],[0,10]], 1000, p);
  const result=add(base,x,1000);
  expect(checkBeforeSave(result,calendar)).toEqual([]);
  expect(result.histories.some((h)=>h.featureId===d.feature.id)).toBe(false);
});

it('B514: 上位領域の辺をまたぐ下位領域を前の年に追加しても、交点は後の年でも同じ頂点になる', () => {
  const parent = face('P', box(0, 16, 0, 16), 1000);
  const one = add(project([history('P', 1000, parent)]), face('B', [[2, -4], [12, 1], [7, 0]], 1200, P), 1200);
  // C は国の下の辺の 2 つの角に吸着し、東の辺を (16, 3.0222222) で横切る。
  const c = faceWithIds('C', [['p0', 0, 0], ['p1', 16, 0], ['c2', 18, 3.4]], 1000, P);
  const s = addResolving(one, c, 1000, asFeatureId('B'), C, [['p0', 'P'], ['p1', 'P']]);
  const crossing = (id: FeatureId, year: number) => cited(s, id, year).filter((v) => v.includes('@16,3.02'));
  const dd = directDomainId(s);
  expect(crossing(dd, 1000)).toHaveLength(1);
  for (const [id, year] of [[C, 1000], [C, 1200], [dd, 1200]] as const) {
    expect(crossing(id, year)).toEqual(crossing(dd, 1000));
  }
  expect(loadIssues(s)).toEqual([]);
});
