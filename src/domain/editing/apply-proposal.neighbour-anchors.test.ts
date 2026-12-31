// B136: 分ける・結ぶで、形（座標の並び）の変わらない隣の地物に錨を増やさない。
//
// 以前は分割・結合が元の地物の頂点を全部新しい id に作り直し、その頂点を共有する隣の地物を
// 新しい id へ付け替えるために隣の履歴へ錨を立てていた（座標は同じで id だけ違う錨）。隣を子に
// 持つ集約地物の履歴にも同じ錨が立った。座標の変わらない頂点は元の id と体をそのまま使う
// （穴あけと同じ作法）ので、付け替えが無く、隣の履歴は同じ値のまま。切り口が隣の共有辺の途中に
// できる場合だけは、隣の辺へ切り口の点を入れる（FR-95）ので、その隣には錨が立つ。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries, resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { eachInOwnSeries } from '../deletion/fixtures';
import {
  createAggregateFeature,
  createLeafFeature,
  createLineFeature,
  type Feature,
  type LeafFeature,
} from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { freshIdPorts } from '../knife/fixtures';
import { createOpenKnifeLine } from '../knife/knife-line';
import {
  createInheritanceChoiceAt,
  toEditProposal,
} from '../knife/proposal';
import { executeSplit, largestPieceIndex } from '../knife/split-geometry';
import { parentNone, propertyNew } from '../merge/decision';
import { makeIdPorts } from '../merge/fixtures';
// 角の id を必ず作り直す条件を渡すので、画面と同じ判定を渡す `mergeOnScreen` は使わない（下の `mergeAt`）。
// eslint-disable-next-line no-restricted-imports
import { MERGE_STATUS, buildMergeProposal, toMergeEditProposal } from '../merge/proposal';
import { INCONSISTENCY, checkConsistency } from '../persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../persistence/index';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../vertex';
import { createVertexReuseCheck } from '../vertex-reuse';
import { applySplitProposal } from './apply-carve-proposal';
import { applyMergeProposal } from './apply-merge-proposal';
import { createGeoParams } from '../geo/geo-params';
import { splitOnScreen } from '../../test-support/screen-proposals';

/** 片の大小と面積を測る惑星（地球の大きさの球。B325）。 */
const KNIFE_TEST_GEO = createGeoParams(40075, 0);

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 1, 1);
const c = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);
const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), c(lon, lat));

const leaf = (id: string, ids: readonly string[], parentId?: FeatureId): LeafFeature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(`${id}国`, 0, 3000),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), ids.map((x) => asVertexId(x)))]),
    parentId === undefined ? {} : { parentId },
  );

/** 0 年に 1 本の錨を持つ履歴（錨の中身は複数の地物でもよい）。 */
function history(id: string, features: readonly Feature[], vertices: readonly Vertex[]): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: normalizeSeries(
      [
        createAnchorEntry(
          createAnchor(asAnchorId(`${id}-0`), createAnchorSnapshot(features, createVertexStore(vertices))),
          timePointYear(0),
          null,
        ),
      ],
      CAL,
    ),
  };
}

/** `histories` は上位領域の錨へ下位領域を並べて書いてよい。下位領域ごとの歴史へ分けて組む。 */
const project = (histories: FeatureHistory[]): DomainProject => ({
  histories: eachInOwnSeries(histories, CAL),
  settings: DEFAULT_SETTINGS,
  baseMap: DEFAULT_BASEMAP,
  uiSettings: DEFAULT_UI_SETTINGS,
});

function historyOf(root: DomainProject, id: string): FeatureHistory {
  const h = root.histories.find((x) => x.featureId === asFeatureId(id));
  if (h === undefined) throw new Error(`${id} の履歴が無い`);
  return h;
}

/** その年に効いている地物と頂点表（確定の口が読むのと同じ断面）。 */
function at(root: DomainProject, year: number): { features: Feature[]; vertices: Vertex[] } {
  const features: Feature[] = [];
  const vertices: Vertex[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    if (r.kind !== 'present') continue;
    features.push(...r.entry.anchor.snapshot.features);
    vertices.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  return { features, vertices };
}

/** 地物 `id` が `year` 年に引く頂点 id（領土の輪の順）。 */
function ringIdsAt(root: DomainProject, id: string, year: number): string[] {
  const f = at(root, year).features.find((x) => x.id === asFeatureId(id));
  if (f?.kind !== 'leaf') throw new Error(`${id} は ${String(year)} 年に末端として居ない`);
  return f.shape.rings[0]!.vertexIds.map((x) => String(x));
}

function splitAt(root: DomainProject, targetId: string, year: number, line: readonly WorldCoordinate[]) {
  const world = at(root, year);
  const feature = world.features.find((f) => f.id === asFeatureId(targetId));
  if (feature?.kind !== 'leaf') throw new Error(`${targetId} が居ない`);
  const store = createVertexStore(world.vertices);
  const result = executeSplit(feature, store, createOpenKnifeLine([...line]));
  if (result === undefined) throw new Error('分けられない線');
  const proposal = splitOnScreen(root, timePointYear(year), {
    target: feature,
    store: store.byId,
    result,
    choice: createInheritanceChoiceAt(largestPieceIndex(result, KNIFE_TEST_GEO)),
    nonInherited: { attributes: createBasicAttributes('新しい片', year, 3000), color: COLOR },
    ids: freshIdPorts(),
  });
  return { proposal, after: applySplitProposal(root, toEditProposal(proposal, timePointYear(year)), CAL) };
}

/**
 * 結合の判定には、頂点の id を作り直す側（分割と同じ判定）を渡す。画面の結合は、体の動かない頂点の id を使い回すが
 * （`createMergeVertexReuseCheck`）、体が目盛りの外にある頂点・同じ点に別の id が重なる頂点は今も作り直すので、付け
 * 替えの引き継ぎはここで固定する。
 */
function mergeAt(root: DomainProject, targetIds: readonly string[], year: number) {
  const world = at(root, year);
  const built = buildMergeProposal({
    features: world.features,
    vertices: createVertexStore(world.vertices),
    targetIds: targetIds.map((x) => asFeatureId(x)),
    parentDecision: parentNone,
    propertyDecision: propertyNew({ attributes: createBasicAttributes('結んだ国', 0, 3000), color: COLOR }),
    ids: makeIdPorts(),
    reusable: createVertexReuseCheck(root.histories, timePointYear(year), CAL),
  });
  if (built.status !== MERGE_STATUS.Proposal) throw new Error(JSON.stringify(built).slice(0, 200));
  return {
    proposal: built.proposal,
    after: applyMergeProposal(root, toMergeEditProposal(built.proposal, timePointYear(year)), CAL),
  };
}

// A=(0,0)-(10,10)。右の辺 s1(10,0)–s2(10,10) を B と、上の辺 a3(0,10)–s2(10,10) を C と共有する。
const A_V = [v('a0', 0, 0), v('s1', 10, 0), v('s2', 10, 10), v('a3', 0, 10)];
const B_V = [v('s1', 10, 0), v('b1', 20, 0), v('b2', 20, 10), v('s2', 10, 10)];
const C_V = [v('a3', 0, 10), v('s2', 10, 10), v('c2', 10, 20), v('c3', 0, 20)];
const A = leaf('A', ['a0', 's1', 's2', 'a3']);
const B = leaf('B', ['s1', 'b1', 'b2', 's2']);
const C = leaf('C', ['a3', 's2', 'c2', 'c3']);

describe('分ける — 形の変わらない隣には錨を増やさない（B136）', () => {
  // 左下の角を落とす斜めの線 y = 2 − x。左の辺と下の辺（どちらも共有していない）だけを切る。
  const CORNER_CUT = [c(-1, 3), c(3, -1)] as const;

  it('共有辺に触れない線で分けると、隣の履歴は同じ値のままで、共有頂点の id も変わらない', () => {
    const root = project([history('A', [A], A_V), history('B', [B], B_V), history('C', [C], C_V)]);
    const { proposal, after } = splitAt(root, 'A', 1500, CORNER_CUT);
    // 付け替えが無い（座標の変わらない頂点は元の id のまま）。
    expect(proposal.vertexRemap.size).toBe(0);
    // 隣の履歴は触られない（錨が増えない。同じ値）。
    expect(historyOf(after, 'B')).toBe(historyOf(root, 'B'));
    expect(historyOf(after, 'C')).toBe(historyOf(root, 'C'));
    // 分けた片は元の共有頂点を元の id で引く（隣との共有が続く）。
    const pieceIds = at(after, 1500)
      .features.filter((f) => f.kind === 'leaf' && f.id !== asFeatureId('B') && f.id !== asFeatureId('C'))
      .flatMap((f) => (f.kind === 'leaf' ? f.shape.rings[0]!.vertexIds.map((x) => String(x)) : []));
    for (const id of ['a0', 's1', 's2', 'a3']) expect(pieceIds).toContain(id);
    expect(ringIdsAt(after, 'B', 1500)).toEqual(['s1', 'b1', 'b2', 's2']);
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
  });

  it('共有辺の途中を切る線では、切られた辺を持つ隣にも錨を立てずに切り口が入り、ほかの隣は同じ値のまま（B368）', () => {
    const root = project([history('A', [A], A_V), history('B', [B], B_V), history('C', [C], C_V)]);
    const { proposal, after } = splitAt(root, 'A', 1500, [c(-1, 5), c(11, 5)]);
    expect(proposal.vertexRemap.size).toBe(0);
    // B の右の辺 s1–s2 は (10,5) で切られるので、B には切り口の点が入る。歴史の錨は増えず、0 年の歴史の錨に入る
    // （より古い年も A と同じ頂点を参照する。形は変わらない）。
    const bEntries = historyOf(after, 'B').series.entries;
    expect(bEntries.map((e) => e.start.year)).toEqual([0]);
    expect(ringIdsAt(after, 'B', 1500).length).toBe(5);
    expect(ringIdsAt(after, 'B', 0)).toEqual(ringIdsAt(after, 'B', 1500));
    expect(ringIdsAt(after, 'A', 0)).toContain(ringIdsAt(after, 'B', 0)[4]!);
    // C の上の辺は切られないので同じ値のまま。
    expect(historyOf(after, 'C')).toBe(historyOf(root, 'C'));
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
  });

  it('隣が集約地物の子でも、隣と集約地物の履歴は同じ値のまま', () => {
    const gId = asFeatureId('G');
    const bChild = leaf('B', ['s1', 'b1', 'b2', 's2'], gId);
    const g = createAggregateFeature(gId, createBasicAttributes('G国', 0, 3000), COLOR);
    const root = project([history('A', [A], A_V), history('G', [g, bChild], B_V)]);
    const { after } = splitAt(root, 'A', 1500, CORNER_CUT);
    expect(historyOf(after, 'G')).toBe(historyOf(root, 'G'));
    expect(historyOf(after, 'B')).toBe(historyOf(root, 'B'));
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
  });
});

describe('結ぶ — 形の変わらない隣には錨を増やさない（B136）', () => {
  // B' は A の右の辺の下半分だけに接する (10,0)-(20,5)。結んだ形の角 s2(10,10)・a3(0,10) は残るので、C との
  // 共有頂点は座標が変わらない。B' の角 b3 (10,5) は A の右の辺の途中に乗るので、A もその頂点を参照する（吸着で
  // 描いた形。参照しないと T 字の継ぎ目になる）。
  const B2_V = [v('s1', 10, 0), v('b1', 20, 0), v('b2', 20, 5), v('b3', 10, 5)];
  const B2 = leaf('B', ['s1', 'b1', 'b2', 'b3']);
  const A2_V = [...A_V, v('b3', 10, 5)];
  const A2 = leaf('A', ['a0', 's1', 'b3', 's2', 'a3']);

  it('結んだ形の境目に残る共有頂点は元の id のままで、隣の履歴は同じ値のまま', () => {
    const root = project([history('A', [A2], A2_V), history('B', [B2], B2_V), history('C', [C], C_V)]);
    const { proposal, after } = mergeAt(root, ['A', 'B'], 1500);
    expect(proposal.vertexRemap.size).toBe(0);
    expect(historyOf(after, 'C')).toBe(historyOf(root, 'C'));
    const resultIds = ringIdsAt(after, String(proposal.resultFeatureId), 1500);
    expect(resultIds).toContain('s2');
    expect(resultIds).toContain('a3');
    expect(ringIdsAt(after, 'C', 1500)).toEqual(['a3', 's2', 'c2', 'c3']);
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
  });

  it('隣が集約地物の子でも、隣と集約地物の履歴は同じ値のまま', () => {
    const gId = asFeatureId('G');
    const cChild = leaf('C', ['a3', 's2', 'c2', 'c3'], gId);
    const g = createAggregateFeature(gId, createBasicAttributes('G国', 0, 3000), COLOR);
    const root = project([history('A', [A2], A2_V), history('B', [B2], B2_V), history('G', [g, cChild], C_V)]);
    const { after } = mergeAt(root, ['A', 'B'], 1500);
    expect(historyOf(after, 'G')).toBe(historyOf(root, 'G'));
    expect(historyOf(after, 'C')).toBe(historyOf(root, 'C'));
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
  });
});

// --- 後の錨で頂点が動くとき（GPT の審査の指摘）-------------------------------------------
//
// 座標の変わらない頂点の id を新しい持ち主（新しい片・結合の結果）が使い回すと、その持ち主は終わりの
// 無い錨なので、後の錨で同じ id が別の座標へ動く履歴があると、同じ年に同じ id の体が 2 つ並ぶ
// （頂点表の合成は後勝ちで形が化け、読み込みの検査が座標のばらつきを言う）。そのような頂点だけは
// 新しい id にし、隣は対応表で付け替える。

/**
 * `[開始の年, 地物, 頂点]` を古い順に並べた履歴（終わりは次の錨の開始。`end` を渡せば最後の錨の終わり、`firstEnd` を
 * 渡せば最初の錨の終わり＝次の錨まで時間的飛び地）。
 */
function historyOver(
  id: string,
  anchors: readonly (readonly [number, readonly Feature[], readonly Vertex[]])[],
  end: number | null = null,
  firstEnd: number | null = null,
): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: normalizeSeries(
      anchors.map(([year, features, vertices], i) =>
        createAnchorEntry(
          createAnchor(
            asAnchorId(`${id}-${String(year)}`),
            createAnchorSnapshot(features, createVertexStore(vertices)),
          ),
          timePointYear(year),
          i === 0 && firstEnd !== null
            ? timePointYear(firstEnd)
            : i + 1 < anchors.length
              ? timePointYear(anchors[i + 1]![0])
              : end === null
                ? null
                : timePointYear(end),
        ),
      ),
      CAL,
    ),
  };
}

/** 同じ年に、同じ id の頂点が履歴の間で別の座標を持っている所。 */
function divergences(root: DomainProject, year: number): string[] {
  return checkConsistency(root, CAL)
    .inconsistencies.filter(
      (x) => x.kind === INCONSISTENCY.VertexCoordinateDivergence && x.atTime?.year === year,
    )
    .map((x) => x.detail ?? '');
}

/** 地物 `id` が `year` 年に引く座標の並び（その履歴の頂点表で解決）。 */
function coordsAt(root: DomainProject, id: string, year: number): [number, number][] {
  for (const h of root.histories) {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    if (r.kind !== 'present') continue;
    const f = r.entry.anchor.snapshot.features.find((x) => x.id === asFeatureId(id));
    if (f?.kind !== 'leaf') continue;
    return f.shape.rings[0]!.vertexIds.map((vid) => {
      const body = getVertex(r.entry.anchor.snapshot.vertices, vid)!;
      return [body.coordinate.lon, body.coordinate.lat];
    });
  }
  throw new Error(`${id} は ${String(year)} 年に居ない`);
}

const A_MOVED_V = [v('a0', 20, 0), v('s1', 30, 0), v('s2', 30, 10), v('a3', 20, 10)];
// A の右の辺の下半分だけに接する (10,0)-(20,5)。
const BH_V = [v('s1', 10, 0), v('b1', 20, 0), v('b2', 20, 5), v('b3', 10, 5)];
const BH = leaf('B', ['s1', 'b1', 'b2', 'b3']);

describe('分ける — 後の錨で動く頂点は新しい片に使い回さない（GPT の審査の指摘）', () => {
  it('継承先が後の錨で同じ id のまま動いていても、新しい片と食い違わない', () => {
    const root = project([
      historyOver('A', [
        [0, [A], A_V],
        [1000, [A], A_MOVED_V],
      ]),
    ]);
    const { proposal, after } = splitAt(root, 'A', 500, [c(6, -1), c(6, 11)]);
    expect(divergences(after, 1000)).toEqual([]);
    expect(divergences(after, 500)).toEqual([]);
    // 1000 年の A は記録どおり (20,0)-(30,10)。
    expect(coordsAt(after, 'A', 1000)).toEqual([
      [20, 0],
      [30, 0],
      [30, 10],
      [20, 10],
    ]);
    // 新しい片は (6,0)-(10,10) のまま。右の 2 角は新しい id（後の錨で動く s1・s2 を使い回さない）。
    const piece = String(proposal.newFeatures[0]!.id);
    expect(coordsAt(after, piece, 1000).map(([lon]) => lon).sort((x, y) => x - y)).toEqual([6, 6, 10, 10]);
    const pieceIds = ringIdsAt(after, piece, 500);
    expect(pieceIds).not.toContain('s1');
    expect(pieceIds).not.toContain('s2');
    // 継承先だけが参照する左の 2 角は、元の id のまま（B368 の S6。作り直すのは新しい片が参照する角だけ）。右の 2
    // 角は切り口の向こうなので、継承先は参照しない。
    const inheritor = ringIdsAt(after, 'A', 500);
    for (const id of ['a0', 'a3']) expect(inheritor).toContain(id);
    for (const id of ['s1', 's2']) expect(inheritor).not.toContain(id);
  });

  it('隣が後の錨で共有頂点を動かしていても、新しい片と食い違わず、後ろの錨に出てこない頂点だけ使い回す', () => {
    // B は A の右の辺を共有し、1000 年に s1・s2 を右へ動かす（A も同じ年に同じだけ動く）。C は左の辺 a0–a3 を共有し
    // 動かない（縦の線 x=6 はこの辺を切らない）。a0・a3 は新しい片が参照しないので、A の 1000 年の錨に出てきても元の
    // id のままで、C の履歴は同じ値のまま（B368 の S6）。
    const bMoved = [v('s1', 30, 0), v('b1', 40, 0), v('b2', 40, 10), v('s2', 30, 10)];
    const aMoved = [v('a0', 0, 0), v('s1', 30, 0), v('s2', 30, 10), v('a3', 0, 10)];
    const lV = [v('l0', -10, 0), v('a0', 0, 0), v('a3', 0, 10), v('l3', -10, 10)];
    const root = project([
      historyOver('A', [
        [0, [A], A_V],
        [1000, [A], aMoved],
      ]),
      historyOver('B', [
        [0, [B], B_V],
        [1000, [B], bMoved],
      ]),
      history('C', [leaf('C', ['l0', 'a0', 'a3', 'l3'])], lV),
    ]);
    const { after } = splitAt(root, 'A', 500, [c(6, -1), c(6, 11)]);
    expect(divergences(after, 500)).toEqual([]);
    expect(divergences(after, 1000)).toEqual([]);
    // B の歴史の錨は増えない。s1・s2 は、0 年の錨では新しい片と同じ新しい id になり（分けた年に同じ座標にある）、
    // 動いた 1000 年の錨は元の id のまま（B368 の S6）。1000 年の記録の座標はそのまま。
    expect(historyOf(after, 'B').series.entries.map((e) => e.start.year)).toEqual([0, 1000]);
    expect(ringIdsAt(after, 'B', 0)).not.toContain('s1');
    expect(ringIdsAt(after, 'A', 0)).toEqual(expect.arrayContaining(ringIdsAt(after, 'B', 0).filter((id) => !id.startsWith('b'))));
    expect(ringIdsAt(after, 'B', 1000)).toContain('s1');
    expect(coordsAt(after, 'B', 1000)).toEqual([
      [30, 0],
      [40, 0],
      [40, 10],
      [30, 10],
    ]);
    // C は何も変わらない。継承先 A の次の錨（1000 年）の後も、A と C は a0・a3 を同じ id で引く（B278）。
    expect(historyOf(after, 'C')).toBe(historyOf(root, 'C'));
    const cIds = ringIdsAt(after, 'C', 1000);
    expect(cIds).toEqual(ringIdsAt(after, 'C', 500));
    expect(cIds).toContain('a0');
    for (const id of [cIds[1]!, cIds[2]!]) expect(ringIdsAt(after, 'A', 1000)).toContain(id);
    expect(coordsAt(after, 'C', 500)).toEqual([
      [-10, 0],
      [0, 0],
      [0, 10],
      [-10, 10],
    ]);
  });
});

describe('結ぶ — 後の錨で動く頂点は結んだ国に使い回さない（GPT の審査の指摘）', () => {
  it('結んだ元の国が後の錨で同じ id のまま動いていても、結んだ国と食い違わない', () => {
    const root = project([
      historyOver('A', [
        [0, [A], A_V],
        [1000, [A], A_MOVED_V],
      ]),
      history('B', [BH], BH_V),
    ]);
    const { proposal, after } = mergeAt(root, ['A', 'B'], 500);
    expect(divergences(after, 500)).toEqual([]);
    expect(divergences(after, 1000)).toEqual([]);
    const resultIds = ringIdsAt(after, String(proposal.resultFeatureId), 500);
    // 後で動く A の角は新しい id、動かない B の角は元の id。
    expect(resultIds).not.toContain('a0');
    expect(resultIds).not.toContain('a3');
    expect(resultIds).toContain('b1');
    expect(resultIds).toContain('b2');
    // 消える地物は結合した年で終わる（B218）ので、A の 1000 年の錨は無くなる。
    expect(() => coordsAt(after, 'A', 1000)).toThrow('A は 1000 年に居ない');
  });

  it('時間的飛び地の後に戻るなら、A は 1000 年に動いた形で戻り、結んだ国と食い違わない', () => {
    const root = project([
      historyOver('A', [
        [0, [A], A_V],
        [1000, [A], A_MOVED_V],
      ], null, 800),
      history('B', [BH], BH_V),
    ]);
    const { after } = mergeAt(root, ['A', 'B'], 500);
    expect(divergences(after, 500)).toEqual([]);
    expect(divergences(after, 1000)).toEqual([]);
    expect(coordsAt(after, 'A', 1000)).toEqual([
      [20, 0],
      [30, 0],
      [30, 10],
      [20, 10],
    ]);
  });

  it('共有頂点を持つ隣が後の錨で動き、そのとき結んだ元が終わっていても、結んだ国と食い違わない', () => {
    // C は A と上の辺 a3–s2 を共有し、1000 年にその 2 点を上へ動かす。A・B は 800 年で終わる。
    const cMoved = [v('a3', 0, 15), v('s2', 10, 15), v('c2', 10, 20), v('c3', 0, 20)];
    const root = project([
      historyOver('A', [[0, [A], A_V]], 800),
      historyOver('B', [[0, [BH], BH_V]], 800),
      historyOver('C', [
        [0, [C], C_V],
        [1000, [C], cMoved],
      ]),
    ]);
    const { proposal, after } = mergeAt(root, ['A', 'B'], 500);
    expect(divergences(after, 500)).toEqual([]);
    expect(divergences(after, 1000)).toEqual([]);
    const resultIds = ringIdsAt(after, String(proposal.resultFeatureId), 500);
    expect(resultIds).not.toContain('a3');
    expect(resultIds).not.toContain('s2');
    // C は 500 年に付け替えの錨を持ち、1000 年の記録はそのまま。
    expect(historyOf(after, 'C').series.entries.map((e) => e.start.year)).toEqual([0, 500, 1000]);
    expect(coordsAt(after, 'C', 1000)).toEqual([
      [0, 15],
      [10, 15],
      [10, 20],
      [0, 20],
    ]);
  });
});

// --- GPT の再審査の指摘 2 件 -------------------------------------------------------------------

describe('分ける — 後ろの錨へ付け替えを引き継ぐとき、その錨が持つ座標を巻き戻さない（GPT の再審査 1）', () => {
  it('隣の面が共有する 2 点のうち、片方だけ付け替える錨で、もう片方の記録された座標はそのまま', () => {
    // 隣の面 L は A の下の辺の a0(0,0)・s1(10,0) を共有し、700 年に a0 を (-1,0) へ、1000 年に s1 を (11,0) へ
    // 動かす（A も同じ年に同じだけ動く）。A は 1200 年で終わる（新しくできた地物は終わらない。B77）。500 年に
    // x=6 で分け、左が A を継ぐ。s1 は後で動くので新しい片は新しい id を使う。
    const lVertices = (a0: [number, number], s1: [number, number]) => [
      v('l0', -5, -5),
      v('a0', ...a0),
      v('s1', ...s1),
      v('l3', 15, -5),
    ];
    const aVertices = (a0: [number, number], s1: [number, number]) => [
      v('a0', ...a0),
      v('s1', ...s1),
      v('s2', 10, 10),
      v('a3', 0, 10),
    ];
    const lLeaf = leaf('L', ['l0', 'a0', 's1', 'l3']);
    const root = project([
      historyOver(
        'A',
        [
          [0, [A], aVertices([0, 0], [10, 0])],
          [700, [A], aVertices([-1, 0], [10, 0])],
          [1000, [A], aVertices([-1, 0], [11, 0])],
        ],
        1200,
      ),
      historyOver('L', [
        [0, [lLeaf], lVertices([0, 0], [10, 0])],
        [700, [lLeaf], lVertices([-1, 0], [10, 0])],
        [1000, [lLeaf], lVertices([-1, 0], [11, 0])],
      ]),
    ]);
    const { after } = splitAt(root, 'A', 500, [c(6, -1), c(6, 11)]);
    // 700 年の L の a0 は記録どおり (-1,0)（付け替えの合成で (0,0) に戻されない）。辺 a0–s1 は線
    // x=6 で切られるので、切り口 (6,0) も L の輪郭に入る（FR-95）。
    expect(coordsAt(after, 'L', 700)).toEqual([
      [-5, -5],
      [-1, 0],
      [6, 0],
      [10, 0],
      [15, -5],
    ]);
    // 1000 年は s1 が (11,0) へ動くので旧 id のままだが、新しい片の (10,0) が辺 (6,0)–(11,0) の途中に
    // 乗るため、その頂点も L の輪郭に入る（B278 の残り）。
    expect(coordsAt(after, 'L', 1000)).toEqual([
      [-5, -5],
      [-1, 0],
      [6, 0],
      [10, 0],
      [11, 0],
      [15, -5],
    ]);
    // 500・700 年の L は新しい片と同じ id で (10,0) を参照する。1000 年には旧 id が (11,0) へ
    // 動くが、新しい片の角 (10,0) も L の辺の途中に乗るので、同じ新しい id を参照する（B278 の
    // 残り）。
    const piece = after.histories.find((h) => !['A', 'L'].includes(String(h.featureId)))!;
    const pieceIds = ringIdsAt(after, String(piece.featureId), 500);
    const cornerIndex = coordsAt(after, String(piece.featureId), 500).findIndex(([lon, lat]) => lon === 10 && lat === 0);
    const newS1 = pieceIds[cornerIndex];
    expect(newS1).toBeDefined();
    expect(newS1).not.toBe('s1');
    expect(ringIdsAt(after, 'L', 500)).toContain(newS1);
    expect(ringIdsAt(after, 'L', 700)[3]).toBe(newS1);
    expect(ringIdsAt(after, 'L', 1000).slice(3, 5)).toEqual([newS1, 's1']);
    // 継承先の後ろの錨も同じ id を引く（B278。L との共有も切れない）。
    // 700 年の L の (10,0) は新しい片と同じ id。
    const s1At700 = ringIdsAt(after, 'L', 700)[3]!;
    expect(pieceIds).toContain(s1At700);
    expect(ringIdsAt(after, 'A', 700)).toContain(s1At700);
    expect(ringIdsAt(after, 'A', 1000)).toContain('s1');
    expect(ringIdsAt(after, 'A', 1000)).toContain(newS1);
    expect(historyOf(after, 'L').series.entries.map((e) => e.start.year)).toEqual([0, 700, 1000]);
    // a0 は継承先だけが参照する頂点なので、どの年も元の id のまま（1 つの角の id が年によって変わらない。B278 の
    // 審査の指摘 1）。
    expect(ringIdsAt(after, 'L', 700)[1]).toBe(ringIdsAt(after, 'L', 500)[1]);
    expect(ringIdsAt(after, 'L', 1000)[1]).toBe(ringIdsAt(after, 'L', 500)[1]);
    expect(ringIdsAt(after, 'A', 1000)).toContain(ringIdsAt(after, 'L', 500)[1]);
    // 元の地物 A の終了（1200 年）以降も、新しくできた地物は続く（B77）。L はその角の共有を保ち、
    // 動いた旧頂点の座標も記録どおり（B278 の審査の指摘 2）。
    expect(ringIdsAt(after, String(piece.featureId), 1300)).toContain(newS1);
    expect(ringIdsAt(after, 'L', 1300)).toEqual(ringIdsAt(after, 'L', 1000));
    expect(coordsAt(after, 'L', 1300)).toEqual([
      [-5, -5],
      [-1, 0],
      [6, 0],
      [10, 0],
      [11, 0],
      [15, -5],
    ]);
    for (const year of [500, 700, 1000, 1300]) expect(divergences(after, year)).toEqual([]);
  });
});

describe('結ぶ — 付け替えを、座標の変わらない後ろの錨にも引き継ぐ（GPT の再審査 2）', () => {
  it('隣の属性だけ変える中間の錨でも結んだ国と同じ id を引き、動く錨では動いていない角だけ同じ id を引く', () => {
    // A・B は 800 年で終わる。C は A と上の辺 a3–s2 を共有し、700 年は名前だけ変え、1000 年に s2 を動かす。
    const cRenamed = createLeafFeature(
      asFeatureId('C'),
      createBasicAttributes('C国（改名）', 0, 3000),
      COLOR,
      C.shape,
    );
    const cMoved = [v('a3', 0, 10), v('s2', 12, 12), v('c2', 10, 20), v('c3', 0, 20)];
    const root = project([
      historyOver('A', [[0, [A], A_V]], 800),
      historyOver('B', [[0, [BH], BH_V]], 800),
      historyOver('C', [
        [0, [C], C_V],
        [700, [cRenamed], C_V],
        [1000, [C], cMoved],
      ]),
    ]);
    const { proposal, after } = mergeAt(root, ['A', 'B'], 500);
    const resultIds = ringIdsAt(after, String(proposal.resultFeatureId), 500);
    const OLD = ['a0', 's1', 's2', 'a3', 'b1', 'b2', 'b3'];
    // C が 500 年に結んだ国と共有する新しい id は、700 年（名前だけ変えた錨）でも引く。
    const sharedNew = ringIdsAt(after, 'C', 500).filter((id) => !OLD.includes(id) && resultIds.includes(id));
    expect(sharedNew.length).toBeGreaterThan(0);
    for (const id of sharedNew) expect(ringIdsAt(after, 'C', 700)).toContain(id);
    expect(ringIdsAt(after, 'C', 700)).not.toContain('s2');
    // 1000 年は、動いていない a3 は新しい id、別の座標へ動いた s2 は記録の id のまま（付け替えは実体が同じ点にある
    // 頂点にだけ適用する。1 つの id が年によって別の座標を持たない。技術方針 §6.13）。
    expect(ringIdsAt(after, 'C', 1000)).toEqual([ringIdsAt(after, 'C', 500)[0], 's2', 'c2', 'c3']);
    // s2・a3 は C の後ろの錨に出てくるので結んだ国は新しい id を使う。B の角は後ろの錨に無いので元の id。
    expect(resultIds).not.toContain('s2');
    expect(resultIds).not.toContain('a3');
    expect(resultIds).toContain('b1');
    expect(resultIds).toContain('b2');
    // 座標はどの錨も記録どおり。
    expect(coordsAt(after, 'C', 700)).toEqual([
      [0, 10],
      [10, 10],
      [10, 20],
      [0, 20],
    ]);
    expect(coordsAt(after, 'C', 1000)).toEqual([
      [0, 10],
      [12, 12],
      [10, 20],
      [0, 20],
    ]);
    for (const year of [500, 700, 1000]) expect(divergences(after, year)).toEqual([]);
  });
});

describe('結ぶ — 戻ってくる結合の主体も、隣と同じ付け替えを受ける（B290・B291）', () => {
  const renamed = (id: string, shape: LeafFeature['shape']): LeafFeature =>
    createLeafFeature(asFeatureId(id), createBasicAttributes(`${id}国（改名）`, 0, 3000), COLOR, shape);

  it('結果地物が続いている間に時間的飛び地から戻る主体は、隣と同じ頂点を同じ id で引く', () => {
    // A は 800 年に一度終わり、900 年に名前を変えて戻る。B は終わらない。C は A と上の辺を共有し 700 年に改名する。
    // 500 年に A・B を結合する（結合後の地物は終わらない）。付け替えは隣 C のより新しい年の歴史の錨だけでなく、再び
    // 現れる A の歴史の錨にも適用されないと、900 年から A（旧 id）と C（新 id）の共有が切れる。
    const root = project([
      historyOver('A', [
        [0, [A], A_V],
        [900, [renamed('A', A.shape)], A_V],
      ], null, 800),
      historyOver('B', [[0, [BH], BH_V]]),
      historyOver('C', [
        [0, [C], C_V],
        [700, [renamed('C', C.shape)], C_V],
      ]),
    ]);
    const { proposal, after } = mergeAt(root, ['A', 'B'], 500);
    // 900 年の A の上の辺（a3・s2 の位置）は、C の下の辺と同じ id を引く。旧 id は残らない。
    expect(ringIdsAt(after, 'A', 900)[3]).toBe(ringIdsAt(after, 'C', 900)[0]);
    expect(ringIdsAt(after, 'A', 900)[2]).toBe(ringIdsAt(after, 'C', 900)[1]);
    expect(ringIdsAt(after, 'A', 900)).not.toContain('s2');
    expect(ringIdsAt(after, 'A', 900)).not.toContain('a3');
    // 結合した年に結果地物が引く新しい id そのもので、結合より前の錨は旧 id のまま。
    const resultIds = ringIdsAt(after, String(proposal.resultFeatureId), 500);
    expect(resultIds).toContain(ringIdsAt(after, 'A', 900)[2]);
    expect(resultIds).toContain(ringIdsAt(after, 'A', 900)[3]);
    expect(ringIdsAt(after, 'A', 0)).toEqual(['a0', 's1', 's2', 'a3']);
    // 座標は記録どおりで、食い違いも無い。
    expect(coordsAt(after, 'A', 900)).toEqual([
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    for (const year of [500, 700, 900]) expect(divergences(after, year)).toEqual([]);
  });

  it('結果地物が終わった後に時間的飛び地から戻る主体も、隣と同じ id を引く', () => {
    // A・B は 800 年で終わるので結合後の地物も 800 年で終わる（B77）。A は 1900 年に時間的飛び地から戻り、C は
    // 1900 年に改名する。隣 C の 1900 年の歴史の錨だけ付け替えて A が再び現れる歴史の錨を飛ばすと、1900 年から
    // 共有が切れる。
    const aReturning: FeatureHistory = {
      featureId: asFeatureId('A'),
      series: normalizeSeries(
        [
          createAnchorEntry(
            createAnchor(asAnchorId('A-0'), createAnchorSnapshot([A], createVertexStore(A_V))),
            timePointYear(0),
            timePointYear(800),
          ),
          createAnchorEntry(
            createAnchor(
              asAnchorId('A-1900'),
              createAnchorSnapshot([renamed('A', A.shape)], createVertexStore(A_V)),
            ),
            timePointYear(1900),
            null,
          ),
        ],
        CAL,
      ),
    };
    const root = project([
      aReturning,
      historyOver('B', [[0, [BH], BH_V]], 800),
      historyOver('C', [
        [0, [C], C_V],
        [1900, [renamed('C', C.shape)], C_V],
      ]),
    ]);
    const { proposal, after } = mergeAt(root, ['A', 'B'], 500);
    // 結果地物は 800 年で終わっている。
    expect(at(after, 900).features.some((f) => f.id === proposal.resultFeatureId)).toBe(false);
    expect(ringIdsAt(after, 'A', 1900)[3]).toBe(ringIdsAt(after, 'C', 1900)[0]);
    expect(ringIdsAt(after, 'A', 1900)[2]).toBe(ringIdsAt(after, 'C', 1900)[1]);
    expect(ringIdsAt(after, 'A', 1900)).not.toContain('s2');
    expect(ringIdsAt(after, 'A', 1900)).not.toContain('a3');
    expect(ringIdsAt(after, 'A', 0)).toEqual(['a0', 's1', 's2', 'a3']);
    expect(coordsAt(after, 'A', 1900)).toEqual([
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    for (const year of [500, 1900]) expect(divergences(after, year)).toEqual([]);
  });

  it('戻る錨で動いている頂点は付け替えず、座標の同じ頂点だけ付け替える', () => {
    // A が 900 年に時間的飛び地から戻る歴史の錨で s2 だけ (12,12) へ動かしている。動いた s2 は旧 id
    // のまま（付け替えると同じ id の実体が年ごとに食い違う）、動いていない a3 は隣の C と同じ新しい
    // id になる。
    const aMoved = [v('a0', 0, 0), v('s1', 10, 0), v('s2', 12, 12), v('a3', 0, 10)];
    const root = project([
      historyOver('A', [
        [0, [A], A_V],
        [900, [renamed('A', A.shape)], aMoved],
      ], null, 800),
      historyOver('B', [[0, [BH], BH_V]]),
      historyOver('C', [
        [0, [C], C_V],
        [700, [renamed('C', C.shape)], C_V],
      ]),
    ]);
    const { after } = mergeAt(root, ['A', 'B'], 500);
    expect(ringIdsAt(after, 'A', 900)[2]).toBe('s2');
    expect(ringIdsAt(after, 'A', 900)[3]).toBe(ringIdsAt(after, 'C', 900)[0]);
    expect(coordsAt(after, 'A', 900)[2]).toEqual([12, 12]);
    for (const year of [500, 900]) expect(divergences(after, year)).toEqual([]);
  });
});

// --- GPT の 3 回目の審査 -------------------------------------------------------------------------

describe('分ける — 同じ座標に別の id を持つ接点は、どちらかが後ろの錨に出てくれば畳まない（GPT の 3 回目の審査 1）', () => {
  it('二つの領土の接点 p・q を引く隣の面の、後ろの錨の q の座標が、動いた p の座標につながらない', () => {
    // A は [-10,0]×[-10,0] と [0,10]×[0,10] の二領土。接点 (0,0) を別の id p（右の領土）・q（左の領土）で
    // 参照する。A は 600 年で終わる。隣の面 L は [p, u, q]（u=(-5,5)）を参照し、700 年の歴史の錨で p だけ
    // (-1,-1) へ動く。500 年に x=6 で分割し、最も大きい片（左の領土）が A を継ぐ。
    const aTwo = createLeafFeature(
      asFeatureId('A'),
      createBasicAttributes('A国', 0, 3000),
      COLOR,
      createShape([
        createTerritoryRing(asRingId('A-r1'), ['p', 's1', 's2', 'a3'].map((x) => asVertexId(x))),
        createTerritoryRing(asRingId('A-r2'), ['m0', 'm1', 'q', 'm3'].map((x) => asVertexId(x))),
      ]),
    );
    const aV = [
      v('p', 0, 0),
      v('s1', 10, 0),
      v('s2', 10, 10),
      v('a3', 0, 10),
      v('m0', -10, -10),
      v('m1', 0, -10),
      v('q', 0, 0),
      v('m3', -10, 0),
    ];
    const lLeaf = leaf('L', ['p', 'u', 'q']);
    const root = project([
      historyOver('A', [[0, [aTwo], aV]], 600),
      historyOver('L', [
        [0, [lLeaf], [v('p', 0, 0), v('u', -5, 5), v('q', 0, 0)]],
        [700, [lLeaf], [v('p', -1, -1), v('u', -5, 5), v('q', 0, 0)]],
      ]),
    ]);
    const { after } = splitAt(root, 'A', 500, [c(6, -1), c(6, 11)]);
    // 700 年の L は記録どおり。q が動いた p の座標 (-1,-1) につながらない。
    expect(coordsAt(after, 'L', 700)).toEqual([
      [-1, -1],
      [-5, 5],
      [0, 0],
    ]);
    expect(coordsAt(after, 'L', 500)).toEqual([
      [0, 0],
      [-5, 5],
      [0, 0],
    ]);
    for (const year of [500, 700]) expect(divergences(after, year)).toEqual([]);
  });

  it('元の地物が続き、後ろの錨で同じく p だけ動くときも、継承先と隣の後ろの錨で p・q はつながらず、q は共有を保つ（B278 の審査の低）', () => {
    // 上と同じ形で、A は終わらず、700 年の歴史の錨で L と同じく p だけ (-1,-1) へ動く。継承先のより新しい年の
    // 歴史の錨も付け替えの対象なので（B278）、統合される p・q の付け替えが、継承先と隣の両方のより新しい年の
    // 歴史の錨で記録の座標を壊さないかを確認する。
    const aTwo = createLeafFeature(
      asFeatureId('A'),
      createBasicAttributes('A国', 0, 3000),
      COLOR,
      createShape([
        createTerritoryRing(asRingId('A-r1'), ['p', 's1', 's2', 'a3'].map((x) => asVertexId(x))),
        createTerritoryRing(asRingId('A-r2'), ['m0', 'm1', 'q', 'm3'].map((x) => asVertexId(x))),
      ]),
    );
    const aV = (p: [number, number]) => [
      v('p', ...p),
      v('s1', 10, 0),
      v('s2', 10, 10),
      v('a3', 0, 10),
      v('m0', -10, -10),
      v('m1', 0, -10),
      v('q', 0, 0),
      v('m3', -10, 0),
    ];
    const lLeaf = leaf('L', ['p', 'u', 'q']);
    const root = project([
      historyOver('A', [
        [0, [aTwo], aV([0, 0])],
        [700, [aTwo], aV([-1, -1])],
      ]),
      historyOver('L', [
        [0, [lLeaf], [v('p', 0, 0), v('u', -5, 5), v('q', 0, 0)]],
        [700, [lLeaf], [v('p', -1, -1), v('u', -5, 5), v('q', 0, 0)]],
      ]),
    ]);
    const { after } = splitAt(root, 'A', 500, [c(6, -1), c(6, 11)]);
    expect(coordsAt(after, 'L', 700)).toEqual([
      [-1, -1],
      [-5, 5],
      [0, 0],
    ]);
    // 700 年の A の左の領土の接点 q は (0,0) のまま、右の領土の p は (-1,-1) のまま。
    const aAt700 = at(after, 700).features.find((f) => f.id === asFeatureId('A'));
    if (aAt700?.kind !== 'leaf') throw new Error('A が居ない');
    const store700 = createVertexStore(at(after, 700).vertices);
    const ringCoordsOf = (i: number) =>
      aAt700.shape.rings[i]!.vertexIds.map((id) => {
        const body = getVertex(store700, id)!;
        return [body.coordinate.lon, body.coordinate.lat];
      });
    expect(ringCoordsOf(0)[0]).toEqual([-1, -1]);
    expect(ringCoordsOf(1)[2]).toEqual([0, 0]);
    // L と A は 700 年も q の位置 (0,0) を同じ id で引く。
    expect(aAt700.shape.rings[1]!.vertexIds[2]).toBe(asVertexId(ringIdsAt(after, 'L', 700)[2]!));
    for (const year of [500, 700]) expect(divergences(after, year)).toEqual([]);
  });
});

describe('分ける — 継承先が同じ座標の別の頂点を 1 つへ畳むとき、どちらを共有する隣も継承先と同じ頂点を引く（B368 の S6）', () => {
  // A の二つの領土の接点 (0,0) を、左の領土は q、右の領土は p で参照する。分割すると継承先は 1 つの頂点で参照する。M
  // は p、N は q を共有する。新しい片は接点を参照しない（x=6 の右側）。
  it.each([
    ['後の年の錨が無い（元の頂点の片方へ寄せる）', false],
    ['後の年に名前だけ変えた錨がある（新しい頂点へ寄せる）', true],
  ])('%s: M・N・A は接点を同じ id で引き、M・N の歴史の錨は増えない', (_label, later) => {
    const two = createLeafFeature(
      asFeatureId('A'),
      createBasicAttributes('A国', 0, 3000),
      COLOR,
      createShape([
        createTerritoryRing(asRingId('A-r1'), ['p', 's1', 's2', 'a3'].map((x) => asVertexId(x))),
        createTerritoryRing(asRingId('A-r2'), ['m0', 'm1', 'q', 'm3'].map((x) => asVertexId(x))),
      ]),
    );
    const twoV = [
      v('p', 0, 0), v('s1', 10, 0), v('s2', 10, 10), v('a3', 0, 10),
      v('m0', -10, -10), v('m1', 0, -10), v('q', 0, 0), v('m3', -10, 0),
    ];
    const mV = [v('p', 0, 0), v('mm', 10, -10), v('mn', 10, -5)];
    const nV = [v('q', 0, 0), v('nm', -5, 10), v('nn', -10, 10)];
    const years = later ? [0, 1000] : [0];
    const root = project([
      historyOver('A', years.map((y) => [y, [two], twoV])),
      historyOver('M', years.map((y) => [y, [leaf('M', ['p', 'mm', 'mn'])], mV])),
      historyOver('N', years.map((y) => [y, [leaf('N', ['q', 'nm', 'nn'])], nV])),
    ]);
    const { after } = splitAt(root, 'A', 500, [c(6, -1), c(6, 11)]);
    for (const year of later ? [500, 1000] : [500]) {
      const corner = ringIdsAt(after, 'M', year)[0];
      expect(ringIdsAt(after, 'N', year)[0], `${String(year)} 年`).toBe(corner);
      const a = at(after, year).features.find((f) => f.id === asFeatureId('A'));
      if (a?.kind !== 'leaf') throw new Error('A が居ない');
      expect(a.shape.rings.filter((r) => r.vertexIds.map(String).includes(corner!)), `${String(year)} 年の A`).toHaveLength(2);
    }
    for (const id of ['M', 'N']) expect(historyOf(after, id).series.entries.map((e) => e.start.year)).toEqual(years);
  });
});

describe('結ぶ — 参照の無い中間の錨を挟んでも付け替えを引き継ぐ（B144。GPT の 3 回目の審査 2）', () => {
  it('隣の面が中間の錨で共有頂点を引かず、その後の錨で同じ座標のまま再び引くと、再び引く錨でも結んだ国と同じ id を引く', () => {
    // A・B は 600 年で終わる。隣の面 L は A の角 a3(0,10) を参照する。700 年の歴史の錨では参照せず（800
    // 年で終わる）、900 年に再び a3 を参照し、1000 年に a3 を動かす。500 年に A と B を結合する。
    const lWith = leaf('L', ['x0', 'a3', 'x2']);
    const lWithout = leaf('L', ['x0', 'x1', 'x2']);
    const lV = (a3: [number, number]) => [v('x0', -5, 10), v('a3', ...a3), v('x2', 0, 15)];
    const entry = (year: number, end: number | null, features: Feature[], vertices: Vertex[]) =>
      createAnchorEntry(
        createAnchor(asAnchorId(`L-${String(year)}`), createAnchorSnapshot(features, createVertexStore(vertices))),
        timePointYear(year),
        end === null ? null : timePointYear(end),
      );
    const lHistory: FeatureHistory = {
      featureId: asFeatureId('L'),
      series: normalizeSeries(
        [
          entry(0, 700, [lWith], lV([0, 10])),
          entry(700, 800, [lWithout], [v('x0', -5, 10), v('x1', -5, 15), v('x2', 0, 15)]),
          entry(900, 1000, [lWith], lV([0, 10])),
          entry(1000, null, [lWith], lV([1, 10])),
        ],
        CAL,
      ),
    };
    const root = project([
      historyOver('A', [[0, [A], A_V]], 600),
      historyOver('B', [[0, [BH], BH_V]], 600),
      lHistory,
    ]);
    const { proposal, after } = mergeAt(root, ['A', 'B'], 500);
    const resultIds = ringIdsAt(after, String(proposal.resultFeatureId), 500);
    const newA3 = resultIds.find(
      (id) => !['a0', 's1', 's2', 'a3', 'b1', 'b2', 'b3'].includes(id) && ringIdsAt(after, 'L', 500).includes(id),
    );
    expect(newA3).toBeDefined();
    // 900 年の L も結合した国と同じ id で (0,10) を参照する（直す前は 700 年の歴史の錨で付け替えるものが無く引き
    // 継ぎが止まった）。
    expect(ringIdsAt(after, 'L', 900)).toContain(newA3!);
    // 別の座標へ動いた 1000 年は記録の id のまま（付け替えは実体が同じ点にある頂点にだけ適用する。技術方針 §
    // 6.13）。
    expect(ringIdsAt(after, 'L', 1000)).toEqual(['x0', 'a3', 'x2']);
    for (const year of [500, 700, 900, 1000]) expect(divergences(after, year)).toEqual([]);
  });

  it('動いた頂点は記録の id のまま、同じ隣の面の動いていない別の頂点は先の錨で付け替える', () => {
    // A・B は 600 年で終わる。隣の面 L は A の角 a3(0,10)・s2(10,10) を参照する。700 年の歴史の錨は a3 だけを
    // 参照し、a3 を (1,10) へ動かしている。900 年の歴史の錨は s2 だけを（動かさずに）参照する。500 年に A と B
    // を結合する。
    const lOf = (ids: readonly string[]) => leaf('L', ids);
    const lHistory: FeatureHistory = {
      featureId: asFeatureId('L'),
      series: normalizeSeries(
        [
          createAnchorEntry(
            createAnchor(asAnchorId('L-0'), createAnchorSnapshot([lOf(['x0', 'a3', 's2'])], createVertexStore([v('x0', -5, 15), v('a3', 0, 10), v('s2', 10, 10)]))),
            timePointYear(0),
            timePointYear(700),
          ),
          createAnchorEntry(
            createAnchor(asAnchorId('L-700'), createAnchorSnapshot([lOf(['x0', 'x1', 'a3'])], createVertexStore([v('x0', -5, 15), v('x1', -5, 20), v('a3', 1, 10)]))),
            timePointYear(700),
            timePointYear(900),
          ),
          createAnchorEntry(
            createAnchor(asAnchorId('L-900'), createAnchorSnapshot([lOf(['x0', 'x1', 's2'])], createVertexStore([v('x0', -5, 15), v('x1', -5, 20), v('s2', 10, 10)]))),
            timePointYear(900),
            null,
          ),
        ],
        CAL,
      ),
    };
    const root = project([
      historyOver('A', [[0, [A], A_V]], 600),
      historyOver('B', [[0, [BH], BH_V]], 600),
      lHistory,
    ]);
    const { proposal, after } = mergeAt(root, ['A', 'B'], 500);
    const resultIds = ringIdsAt(after, String(proposal.resultFeatureId), 500);
    const [, newA3, newS2] = ringIdsAt(after, 'L', 500);
    expect(resultIds).toContain(newA3);
    expect(resultIds).toContain(newS2);
    // 700 年は a3 が別の座標へ動いているので記録の id のまま、900 年の s2 は結んだ国と同じ id。
    expect(ringIdsAt(after, 'L', 700)).toEqual(['x0', 'x1', 'a3']);
    expect(ringIdsAt(after, 'L', 900)).toEqual(['x0', 'x1', newS2]);
    for (const year of [500, 700, 900]) expect(divergences(after, year)).toEqual([]);
  });
});

// --- B144: 参照の無い中間の錨を挟んでも、付け替え・切り口の引き継ぎを止めない ----------------------

/** `[開始, 終わり, 地物, 頂点]` から作る履歴（空白の期間も作れる）。 */
function historyOfEntries(
  id: string,
  entries: readonly (readonly [number, number | null, readonly Feature[], readonly Vertex[]])[],
): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: normalizeSeries(
      entries.map(([start, end, features, vertices]) =>
        createAnchorEntry(
          createAnchor(
            asAnchorId(`${id}-${String(start)}`),
            createAnchorSnapshot(features, createVertexStore(vertices)),
          ),
          timePointYear(start),
          end === null ? null : timePointYear(end),
        ),
      ),
      CAL,
    ),
  };
}

describe('分ける — 参照の無い中間の錨を挟んでも付け替えを引き継ぐ（B144）', () => {
  it('隣の面が中間の錨で共有頂点を引かず、その後の錨で再び引くと、再び引く錨でも新しい片と同じ id を引く', () => {
    // 隣の面 L は A の右上の角 s2(10,10) を参照する。700 年の歴史の錨では参照せず（800 年で終わる）、900 年に再び
    // s2 を参照し、1000 年に s2 を動かす（A も同じ年に同じだけ動く）。500 年に x=6 で分割し、左が A を継ぐ（右が
    // 新しい片）。
    const lV = (s2: [number, number]) => [v('x0', 15, 15), v('s2', ...s2), v('x2', 15, 5)];
    const bare = [v('x0', 15, 15), v('x1', 20, 10), v('x2', 15, 5)];
    const root = project([
      historyOver('A', [
        [0, [A], A_V],
        [1000, [A], [v('a0', 0, 0), v('s1', 10, 0), v('s2', 12, 12), v('a3', 0, 10)]],
      ]),
      historyOfEntries('L', [
        [0, 700, [leaf('L', ['x0', 's2', 'x2'])], lV([10, 10])],
        [700, 800, [leaf('L', ['x0', 'x1', 'x2'])], bare],
        [900, 1000, [leaf('L', ['x0', 's2', 'x2'])], lV([10, 10])],
        [1000, null, [leaf('L', ['x0', 's2', 'x2'])], lV([12, 12])],
      ]),
    ]);
    const { proposal, after } = splitAt(root, 'A', 500, [c(6, -1), c(6, 11)]);
    const pieceIds = ringIdsAt(after, String(proposal.newFeatures[0]!.id), 500);
    const newS2 = ringIdsAt(after, 'L', 500).find((id) => id !== 's2' && pieceIds.includes(id));
    expect(newS2).toBeDefined();
    expect(ringIdsAt(after, 'L', 900)).toContain(newS2!);
    expect(ringIdsAt(after, 'L', 900)).not.toContain('s2');
    // 動く 1000 年は旧 id のまま、記録どおりの座標（同じく動いた継承先と s2 を共有し続ける）。
    expect(ringIdsAt(after, 'L', 1000)).toContain('s2');
    expect(ringIdsAt(after, 'A', 1000)).toContain('s2');
    expect(coordsAt(after, 'L', 1000)).toEqual([
      [15, 15],
      [12, 12],
      [15, 5],
    ]);
    for (const year of [500, 700, 900, 1000]) expect(divergences(after, year)).toEqual([]);
  });

  it('隣の面が中間の錨で切られた辺を引かず、その後の錨で再び引くと、再び引く錨にも切り口の点が入る', () => {
    // 隣の面 L は A の下の辺 a0(0,0)–s1(10,0) を参照する。700 年の歴史の錨では参照せず、900 年に再び
    // 参照する。500 年に x=6 で分割すると、下の辺は (6,0) で切られる（FR-95）。
    const lV = [v('l0', -5, -5), v('a0', 0, 0), v('s1', 10, 0), v('l3', 15, -5)];
    const root = project([
      historyOver('A', [[0, [A], A_V]]),
      historyOfEntries('L', [
        [0, 700, [leaf('L', ['l0', 'a0', 's1', 'l3'])], lV],
        [700, 800, [leaf('L', ['l0', 'l1', 'l3'])], [v('l0', -5, -5), v('l1', 5, -10), v('l3', 15, -5)]],
        [900, null, [leaf('L', ['l0', 'a0', 's1', 'l3'])], lV],
      ]),
    ]);
    const { after } = splitAt(root, 'A', 500, [c(6, -1), c(6, 11)]);
    const withSeam = [
      [-5, -5],
      [0, 0],
      [6, 0],
      [10, 0],
      [15, -5],
    ];
    expect(coordsAt(after, 'L', 500)).toEqual(withSeam);
    expect(coordsAt(after, 'L', 900)).toEqual(withSeam);
    // 切り口の点は片と同じ id。
    const seamId = ringIdsAt(after, 'L', 500)[2]!;
    expect(ringIdsAt(after, 'L', 900)[2]).toBe(seamId);
    for (const year of [500, 700, 900]) expect(divergences(after, year)).toEqual([]);
  });
});

describe('結ぶ — 集約地物の中間の錨にその頂点を引く子が居なくても付け替えを引き継ぐ（B144）', () => {
  it('子が中間の錨で居らず、その後の錨で戻ると、戻った錨でも結んだ国と同じ id を引く', () => {
    // A・B は 600 年で終わる。集約地物 G の子 C は A と上の辺 a3–s2 を共有する。G の 700 年の
    // 歴史の錨は子 D（離れた所の面）だけを持ち、900 年に C が戻り、1000 年に s2 を動かす。500 年に A
    // と B を結合する。
    const gId = asFeatureId('G');
    const cChild = leaf('C', ['a3', 's2', 'c2', 'c3'], gId);
    const dChild = leaf('D', ['d0', 'd1', 'd2', 'd3'], gId);
    const D_V = [v('d0', 50, 50), v('d1', 60, 50), v('d2', 60, 60), v('d3', 50, 60)];
    const gWith = () =>
      createAggregateFeature(gId, createBasicAttributes('G国', 0, 3000), COLOR);
    const cMoved = [v('a3', 0, 10), v('s2', 12, 12), v('c2', 10, 20), v('c3', 0, 20)];
    const root = project([
      historyOver('A', [[0, [A], A_V]], 600),
      historyOver('B', [[0, [BH], BH_V]], 600),
      historyOfEntries('G', [
        [0, 700, [gWith(), cChild], C_V],
        [700, 900, [gWith(), dChild], D_V],
        [900, 1000, [gWith(), cChild], C_V],
        [1000, null, [gWith(), cChild], cMoved],
      ]),
    ]);
    const { proposal, after } = mergeAt(root, ['A', 'B'], 500);
    const resultIds = ringIdsAt(after, String(proposal.resultFeatureId), 500);
    const OLD = ['a0', 's1', 's2', 'a3', 'b1', 'b2', 'b3'];
    const sharedNew = ringIdsAt(after, 'C', 500).filter((id) => !OLD.includes(id) && resultIds.includes(id));
    expect(sharedNew.length).toBe(2); // a3 と s2 の新しい id
    for (const id of sharedNew) expect(ringIdsAt(after, 'C', 900)).toContain(id);
    // 1000 年は、動いていない a3 は新しい id、別の座標へ動いた s2 は記録の id のまま（同上）。
    expect(ringIdsAt(after, 'C', 1000)).toEqual([ringIdsAt(after, 'C', 500)[0], 's2', 'c2', 'c3']);
    expect(coordsAt(after, 'C', 1000)).toEqual([
      [0, 10],
      [12, 12],
      [10, 20],
      [0, 20],
    ]);
    for (const year of [500, 700, 900, 1000]) expect(divergences(after, year)).toEqual([]);
  });
});

// --- B145: 切られた辺の端が後ろの錨で動いて切り口が辺から外れるなら、その錨には切り口を入れない ---------

describe('分ける — 切り口が後ろの錨の辺から外れるなら、その錨には切り口を入れない（B145）', () => {
  // 隣の面 L は A の下の辺 a0(0,0)–s1(10,0) を参照する。500 年に x=6 で分割すると下の辺は (6,0) で
  // 切られる。L の 700 年の歴史の錨では辺の端が動いている（A も同じ年に同じだけ動く）。
  const lLeaf = leaf('L', ['l0', 'a0', 's1', 'l3']);
  const lAt = (a0: [number, number], s1: [number, number]) => [
    v('l0', -5, -5),
    v('a0', ...a0),
    v('s1', ...s1),
    v('l3', 15, -5),
  ];
  const aAt = (a0: [number, number], s1: [number, number]) => [
    v('a0', ...a0),
    v('s1', ...s1),
    v('s2', 10, 10),
    v('a3', 0, 10),
  ];
  const run = (a0: [number, number], s1: [number, number]) => {
    const root = project([
      historyOver('A', [
        [0, [A], A_V],
        [700, [A], aAt(a0, s1)],
      ]),
      historyOver('L', [
        [0, [lLeaf], lAt([0, 0], [10, 0])],
        [700, [lLeaf], lAt(a0, s1)],
      ]),
    ]);
    return splitAt(root, 'A', 500, [c(6, -1), c(6, 11)]).after;
  };

  it('端が辺の延長上でない所へ動いた錨には入れず、その錨の隣の面は記録どおり', () => {
    const after = run([0, 0], [10, 3]);
    // 500 年の L には切り口が入る（分けた年）。
    expect(coordsAt(after, 'L', 500)).toEqual([
      [-5, -5],
      [0, 0],
      [6, 0],
      [10, 0],
      [15, -5],
    ]);
    // 700 年は (6,0) が動いた辺 (0,0)–(10,3) の上に無いので入れない。
    expect(coordsAt(after, 'L', 700)).toEqual([
      [-5, -5],
      [0, 0],
      [10, 3],
      [15, -5],
    ]);
    for (const year of [500, 700]) expect(divergences(after, year)).toEqual([]);
  });

  it('端が辺の延長上を動いても、切り口が辺の外に出た錨には入れない', () => {
    // a0 が (8,0) へ動くと、辺は (8,0)–(10,0) になり (6,0) はその外。
    const after = run([8, 0], [10, 0]);
    expect(coordsAt(after, 'L', 700)).toEqual([
      [-5, -5],
      [8, 0],
      [10, 0],
      [15, -5],
    ]);
    for (const year of [500, 700]) expect(divergences(after, year)).toEqual([]);
  });
});

describe('結ぶ — 動いてから元の座標に戻った頂点は、戻った錨でも付け替える（審査の指摘 3）', () => {
  it('隣の面が後ろの錨で共有頂点を動かし、その先で元の座標に戻すと、戻った錨は結んだ国と同じ id を引き、動いた錨は記録の id のまま', () => {
    // A・B は 600 年で終わる。隣の面 L は A の角 a3(0,10) を引き、700 年に (1,10) へ動かし、900 年に戻す。
    const lV = (a3: [number, number]) => [v('x0', -5, 10), v('a3', ...a3), v('x2', 0, 15)];
    const lLeaf = leaf('L', ['x0', 'a3', 'x2']);
    const root = project([
      historyOver('A', [[0, [A], A_V]], 600),
      historyOver('B', [[0, [BH], BH_V]], 600),
      historyOfEntries('L', [
        [0, 700, [lLeaf], lV([0, 10])],
        [700, 900, [lLeaf], lV([1, 10])],
        [900, null, [lLeaf], lV([0, 10])],
      ]),
    ]);
    const { proposal, after } = mergeAt(root, ['A', 'B'], 500);
    const resultIds = ringIdsAt(after, String(proposal.resultFeatureId), 500);
    const newA3 = ringIdsAt(after, 'L', 500)[1]!;
    expect(newA3).not.toBe('a3');
    expect(resultIds).toContain(newA3);
    expect(ringIdsAt(after, 'L', 700)[1]).toBe('a3');
    expect(coordsAt(after, 'L', 700)[1]).toEqual([1, 10]);
    expect(ringIdsAt(after, 'L', 900)[1]).toBe(newA3);
    for (const year of [500, 700, 900]) expect(divergences(after, year)).toEqual([]);
  });
});

describe('分ける — 同じ辺の切り口が 2 つあり、後ろの錨の辺に片方だけ乗るなら、乗るほうだけ入れる（GPT の審査 1）', () => {
  it('隣の面が後ろの錨で辺を縮めると、縮めた辺の途中にある切り口だけが入る', () => {
    // 隣の面 L は A の下の辺 a0(0,0)–s1(10,0) を参照し、700 年の歴史の錨で s1 を (5,0) へ動かす（A も同じ年に
    // 同じだけ動く）。500 年に分断線を (3,-1)→(3,5)→(7,5)→(7,-1) と通すと、下の辺に切り口 (3,0)・(7,0)
    // ができる。
    const lLeaf = leaf('L', ['l0', 'a0', 's1', 'l3']);
    const lAt = (s1: [number, number]) => [v('l0', -5, -5), v('a0', 0, 0), v('s1', ...s1), v('l3', 15, -5)];
    const root = project([
      historyOver('A', [
        [0, [A], A_V],
        [700, [A], [v('a0', 0, 0), v('s1', 5, 0), v('s2', 10, 10), v('a3', 0, 10)]],
      ]),
      historyOver('L', [
        [0, [lLeaf], lAt([10, 0])],
        [700, [lLeaf], lAt([5, 0])],
      ]),
    ]);
    const { after } = splitAt(root, 'A', 500, [c(3, -1), c(3, 5), c(7, 5), c(7, -1)]);
    expect(coordsAt(after, 'L', 500)).toEqual([
      [-5, -5],
      [0, 0],
      [3, 0],
      [7, 0],
      [10, 0],
      [15, -5],
    ]);
    expect(coordsAt(after, 'L', 700)).toEqual([
      [-5, -5],
      [0, 0],
      [3, 0],
      [5, 0],
      [15, -5],
    ]);
    // 入った (3,0) は 500 年と同じ id（片と共有する）。
    expect(ringIdsAt(after, 'L', 700)[2]).toBe(ringIdsAt(after, 'L', 500)[2]);
    for (const year of [500, 700]) expect(divergences(after, year)).toEqual([]);
  });
});

describe('分ける — 継承先の次の錨の後も、隣と継承先は角を同じ id で引き続ける（B278）', () => {
  it('隣の面が中間の錨で引かず、継承先の次の錨をまたぐ錨で再び引いても、隣の履歴は同じ値のまま、継承先と同じ id を引く', () => {
    // A は 900 年に歴史の錨を持つ（分割前の形のまま。角 a3 を旧 id で参照する）。隣の面 L は a3(0,10) を参照し、
    // 700 年の歴史の錨では参照せず（800 年まで）、800 年から終わりの無い歴史の錨で再び参照する。500 年に x=6 で
    // 分割し、左が A を継ぐ。
    const lLeaf = leaf('L', ['x0', 'a3', 'x2']);
    const lV = [v('x0', -5, 10), v('a3', 0, 10), v('x2', 0, 15)];
    const root = project([
      historyOver('A', [
        [0, [A], A_V],
        [900, [A], A_V],
      ]),
      historyOfEntries('L', [
        [0, 700, [lLeaf], lV],
        [700, 800, [leaf('L', ['x0', 'x1', 'x2'])], [v('x0', -5, 10), v('x1', -10, 15), v('x2', 0, 15)]],
        [800, null, [lLeaf], lV],
      ]),
    ]);
    const { after } = splitAt(root, 'A', 500, [c(6, -1), c(6, 11)]);
    // a3 は継承先だけが引く（新しい片は引かない）ので、どの年も元の id のまま（B368 の S6）。L は何も変わらない。
    expect(historyOf(after, 'L')).toBe(historyOf(root, 'L'));
    for (const year of [500, 850, 900, 950]) {
      expect(ringIdsAt(after, 'L', year)[1], `${String(year)} 年`).toBe('a3');
      expect(ringIdsAt(after, 'A', year), `${String(year)} 年`).toContain('a3');
    }
    expect(coordsAt(after, 'A', 950)).toEqual([
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    expect(coordsAt(after, 'L', 950)).toEqual([
      [-5, 10],
      [0, 10],
      [0, 15],
    ]);
    for (const year of [500, 850, 950]) expect(divergences(after, year)).toEqual([]);
  });
});

// --- 押した年に錨を立てる書き方（切り口を全部の年へは入れられない辺）でも、後ろの錨の扱いは同じ ---------------

describe('分ける — 前の年へ入れると T 字ができる辺の切り口は押した年の錨から入れ、後ろの錨へは辺に乗るものだけ入れる（B145・B150）', () => {
  // 隣の面 L は 450 年から A の下の辺 a0(0,0)–s1(10,0) を参照する。その前（0〜400 年）は W が同じ境を別の id の頂点
  // w0・w1 で持つ。500 年に A を分割すると、切り口をより古い年の A の錨へ入れた形は W の辺の途中に乗る（前の版に無い
  // T 字）。そのため、この辺の切り口はすべての年へは入れず、L の 500 年に錨を作成して入れ、より新しい年の錨へ引き
  // 継ぐ。
  const lLeaf = leaf('L', ['l0', 'a0', 's1', 'l3']);
  const lAt = (a0: [number, number], s1: [number, number]) => [
    v('l0', -5, -5),
    v('a0', ...a0),
    v('s1', ...s1),
    v('l3', 15, -5),
  ];
  const aAt = (a0: [number, number], s1: [number, number]) => [
    v('a0', ...a0),
    v('s1', ...s1),
    v('s2', 10, 10),
    v('a3', 0, 10),
  ];
  const W = historyOver(
    'W',
    [[0, [leaf('W', ['w3', 'w0', 'w1', 'w2'])], [v('w3', -5, -5), v('w0', 0, 0), v('w1', 10, 0), v('w2', 15, -5)]]],
    400,
  );
  const starts = (root: DomainProject, id: string): number[] =>
    historyOf(root, id).series.entries.map((e) => e.start.year);
  const moved = (a0: [number, number], s1: [number, number], line: readonly WorldCoordinate[]) => {
    const root = project([
      historyOver('A', [
        [0, [A], A_V],
        [700, [A], aAt(a0, s1)],
      ]),
      historyOver('L', [
        [450, [lLeaf], lAt([0, 0], [10, 0])],
        [700, [lLeaf], lAt(a0, s1)],
      ]),
      W,
    ]);
    return splitAt(root, 'A', 500, line).after;
  };
  const STRAIGHT = [c(6, -1), c(6, 11)];

  it('押した年より前の錨には切り口が入らず、L の押した年に錨が立つ（この書き方を通っている）', () => {
    const after = moved([0, 0], [10, 0], STRAIGHT);
    expect(starts(after, 'L')).toEqual([450, 500, 700]);
    expect(coordsAt(after, 'L', 450)).toEqual([[-5, -5], [0, 0], [10, 0], [15, -5]]);
    expect(coordsAt(after, 'A', 0)).toEqual([[0, 0], [10, 0], [10, 10], [0, 10]]);
  });

  it('後ろの錨で辺が同じ座標のままなら、その錨にも同じ id の切り口が入る', () => {
    const after = moved([0, 0], [10, 0], STRAIGHT);
    const withSeam = [[-5, -5], [0, 0], [6, 0], [10, 0], [15, -5]];
    expect(coordsAt(after, 'L', 500)).toEqual(withSeam);
    expect(coordsAt(after, 'L', 700)).toEqual(withSeam);
    expect(ringIdsAt(after, 'L', 700)[2]).toBe(ringIdsAt(after, 'L', 500)[2]);
    for (const year of [500, 700]) expect(divergences(after, year)).toEqual([]);
  });

  it('端が辺の延長上でない所へ動いた後ろの錨には入れない（その錨は同じ値のまま）', () => {
    const before = project([
      historyOver('A', [
        [0, [A], A_V],
        [700, [A], aAt([0, 0], [10, 3])],
      ]),
      historyOver('L', [
        [450, [lLeaf], lAt([0, 0], [10, 0])],
        [700, [lLeaf], lAt([0, 0], [10, 3])],
      ]),
      W,
    ]);
    const { after } = splitAt(before, 'A', 500, STRAIGHT);
    expect(coordsAt(after, 'L', 500)).toEqual([[-5, -5], [0, 0], [6, 0], [10, 0], [15, -5]]);
    expect(coordsAt(after, 'L', 700)).toEqual([[-5, -5], [0, 0], [10, 3], [15, -5]]);
    expect(historyOf(after, 'L').series.entries[2]).toBe(historyOf(before, 'L').series.entries[1]);
    for (const year of [500, 700]) expect(divergences(after, year)).toEqual([]);
  });

  it('同じ辺の切り口が 2 つあり、後ろの錨の縮んだ辺に片方だけ乗るなら、乗るほうだけ入れる', () => {
    const after = moved([0, 0], [5, 0], [c(3, -1), c(3, 5), c(7, 5), c(7, -1)]);
    expect(coordsAt(after, 'L', 500)).toEqual([[-5, -5], [0, 0], [3, 0], [7, 0], [10, 0], [15, -5]]);
    expect(coordsAt(after, 'L', 700)).toEqual([[-5, -5], [0, 0], [3, 0], [5, 0], [15, -5]]);
    expect(ringIdsAt(after, 'L', 700)[2]).toBe(ringIdsAt(after, 'L', 500)[2]);
    for (const year of [500, 700]) expect(divergences(after, year)).toEqual([]);
  });

  it('L が中間の錨で切られた辺を引かず、その後の錨で再び引くと、再び引く錨にも切り口が入る', () => {
    const lV = lAt([0, 0], [10, 0]);
    const before = project([
      historyOver('A', [[0, [A], A_V]]),
      historyOfEntries('L', [
        [450, 700, [lLeaf], lV],
        [700, 800, [leaf('L', ['l0', 'l1', 'l3'])], [v('l0', -5, -5), v('l1', 5, -10), v('l3', 15, -5)]],
        [900, null, [lLeaf], lV],
      ]),
      W,
    ]);
    const { after } = splitAt(before, 'A', 500, STRAIGHT);
    const withSeam = [[-5, -5], [0, 0], [6, 0], [10, 0], [15, -5]];
    expect(starts(after, 'L')).toEqual([450, 500, 700, 900]);
    expect(coordsAt(after, 'L', 500)).toEqual(withSeam);
    expect(coordsAt(after, 'L', 750)).toEqual([[-5, -5], [5, -10], [15, -5]]);
    expect(coordsAt(after, 'L', 900)).toEqual(withSeam);
    expect(ringIdsAt(after, 'L', 900)[2]).toBe(ringIdsAt(after, 'L', 500)[2]);
    for (const year of [500, 750, 900]) expect(divergences(after, year)).toEqual([]);
  });

  it('切り口は面情報にだけ入れる: 同じ辺を同じ頂点で引く線情報には、押した年にも後ろの錨にも入れない（FR-30）', () => {
    // 線情報と面情報は頂点を共有しない決まりなので、この形は壊れた記録でしか起きない。切り口の持ち込みは面情報だけを
    // 対象にする。
    const line = (id: string) =>
      createLineFeature(asFeatureId(id), createBasicAttributes(id, 0, 3000), pointLineColorOf(COLOR), [asVertexId('a0'), asVertexId('s1')]);
    const lineV = [v('a0', 0, 0), v('s1', 10, 0)];
    const before = project([
      historyOver('A', [[0, [A], A_V]]),
      historyOver('L', [[450, [lLeaf], lAt([0, 0], [10, 0])]]),
      W,
      historyOver('R', [[450, [line('R')], lineV]]),
      historyOver('Q', [
        [450, [line('Q')], lineV],
        [700, [line('Q')], lineV],
      ]),
    ]);
    const { after } = splitAt(before, 'A', 500, STRAIGHT);
    expect(coordsAt(after, 'L', 500)).toEqual([[-5, -5], [0, 0], [6, 0], [10, 0], [15, -5]]);
    // 線には錨が増えず（角の id は付け替わる）、どの錨でも頂点は 2 つのまま。
    expect(starts(after, 'R')).toEqual([450]);
    expect(starts(after, 'Q')).toEqual([450, 700]);
    for (const id of ['R', 'Q']) {
      for (const { anchor } of historyOf(after, id).series.entries) {
        const line = anchor.snapshot.features[0]!;
        expect(line.kind === 'line' ? line.vertexIds.length : -1).toBe(2);
      }
    }
  });
});
