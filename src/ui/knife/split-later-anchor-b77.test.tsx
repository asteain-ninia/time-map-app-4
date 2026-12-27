// B77（所有者の裁定 2026-12-22）: 元の地物が後の年に分ける前の形の錨を持つ分割と、
// 競合解決で優先されなかった側が全域を失う年。
// - 形同一の後の錨: 質問を出さず、新しくできた地物はその年で終わり、後の錨は書き換えない。
//   ただし、その前に元の地物が一度終わる年があれば、新しくできた地物は再出現の年ではなく
//   その終了年で終わる（同日追記裁定）。
// - 形の違う後の錨: 質問で決め、優先されなかった側は全域を失う年から居なくなる（断らない）。
// - 部分的に残る年は今までどおり削られて続く。
import { describe, expect, it } from 'vitest';
import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry, normalizeSeries } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { createCoordinate } from '../../domain/coordinate';
import { createAggregateFeature, createLeafFeature, FEATURE_KIND, referencedVertexIds, type Feature, type LeafFeature } from '../../domain/feature';
import { checkConsistency } from '../../domain/persistence/consistency';
import { checkBeforeSave } from '../../domain/persistence/pre-save';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import { createOpenKnifeLine } from '../../domain/knife/knife-line';
import { assembleSplitProposal, createInheritanceChoiceAt, toEditProposal } from '../../domain/knife/proposal';
import { executeSplit } from '../../domain/knife/split-geometry';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import type { FeatureHistory } from '../../domain/persistence/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../../domain/vertex';
import { createVertexReuseCheck } from '../../domain/vertex-reuse';
import { createLiveKnifeBinding } from '../consistency-binding';
import { applyResolutionAt } from '../consistency-resolution';
import type { DomainRoot } from '../consistency-context';
import { featuresAt, verticesAt } from '../live-lookup';
import { applyToEnd } from '../../test-support/apply-to-end';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
const vertex = (id: string, lon: number, lat: number): Vertex =>
  createVertex(asVertexId(id), createCoordinate(lon, lat));
const leaf = (id: string, name: string, ids: readonly string[], parentId?: string): LeafFeature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), ids.map((x) => asVertexId(x)))]),
    parentId === undefined ? {} : { parentId: asFeatureId(parentId) },
  );
const aggregate = (id: string): Feature =>
  createAggregateFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 9999),
    COLOR,
  );

function history(
  id: string,
  anchors: readonly (readonly [number, Feature | null, readonly Vertex[], (number | null | undefined)?])[],
): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: normalizeSeries(
      anchors.map(([year, feature, vertices, end], i) =>
        createAnchorEntry(
          createAnchor(
            asAnchorId(`${id}-${String(year)}`),
            createAnchorSnapshot(feature === null ? [] : [feature], createVertexStore(vertices)),
          ),
          timePointYear(year),
          end === undefined
            ? i + 1 < anchors.length
              ? timePointYear(anchors[i + 1]![0])
              : null
            : end === null
              ? null
              : timePointYear(end),
        ),
      ),
      CAL,
    ),
  };
}

const P_VERTICES = [vertex('p0', 0, 0), vertex('p1', 20, 0), vertex('p2', 20, 20), vertex('p3', 0, 20)];
const RING = ['p0', 'p1', 'p2', 'p3'];

// 2000 年の錨の形: 同一（名前だけ違う）／広がった（新しい片を全域覆う）／縮んだ（部分的に重なる）。
const LATER: Record<string, readonly [LeafFeature, readonly Vertex[]]> = {
  identical: [leaf('P', '新P', RING), P_VERTICES],
  expanded: [
    leaf('P', 'P', RING),
    [vertex('p0', -2, 0), vertex('p1', 20, 0), vertex('p2', 20, 20), vertex('p3', -2, 20)],
  ],
  shrunk: [
    leaf('P', 'P', RING),
    [vertex('p0', 0, 0), vertex('p1', 20, 0), vertex('p2', 20, 15), vertex('p3', 0, 15)],
  ],
};

function splitAt1500(kind: string, priority: 'P' | 'Q', firstEnd?: number, splitYear = 1500, emptyAt?: number) {
  const [later, laterVertices] = LATER[kind]!;
  const root: DomainRoot = {
    histories: [
      history('P', [
        [1000, leaf('P', 'P', RING), P_VERTICES, firstEnd],
        ...(emptyAt === undefined ? [] : [[emptyAt, null, []] as const]),
        [2000, later, laterVertices],
      ]),
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
  const at = timePointYear(splitYear);
  const target = featuresAt(root, at).find((f) => f.id === asFeatureId('P'));
  if (target?.kind !== FEATURE_KIND.Leaf) throw new Error('P が居ない');
  const store = verticesAt(root, at);
  const result = executeSplit(
    target,
    store,
    createOpenKnifeLine([createCoordinate(-5, 10), createCoordinate(21, 10)]),
  );
  if (result === undefined) throw new Error('分割できない');
  let n = 0;
  const ids = {
    nextFeatureId: () => asFeatureId(`piece-${String((n += 1))}`),
    nextVertexId: () => asVertexId(`cut-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`cut-r-${String((n += 1))}`),
  };
  const proposal = assembleSplitProposal({
    target,
    store: store.byId,
    result,
    choice: createInheritanceChoiceAt(
      (result.pieces ?? []).findIndex((piece) => piece.area.flat(2).every((q) => q.lat <= 10)),
    ),
    nonInherited: { attributes: createBasicAttributes('Q', 0, 9999), color: COLOR },
    ids,
    reusable: createVertexReuseCheck(root.histories, at, CAL),
  });
  const edit = toEditProposal(proposal, at);
  const binding = createLiveKnifeBinding({
    getRoot: () => root,
    nextVertexId: ids.nextVertexId,
    nextRingId: ids.nextRingId,
  });
  const first = binding.startProcess(edit);
  let final = first;
  if (first.status === PROCESS_STATUS.ConflictsPending) {
    const priorityId: FeatureId = priority === 'P' ? asFeatureId('P') : proposal.newFeature.id;
    final = applyToEnd(binding, edit)(
      first.conflicts.map((conflict) => ({
        conflictId: conflict.id,
        priorityFeatureId: priorityId,
        adjustFeatureId:
          conflict.a.featureId === priorityId ? conflict.b.featureId : conflict.a.featureId,
      })),
    );
  }
  const present = (year: number): string[] =>
    final.status === PROCESS_STATUS.Committed
      ? featuresAt(final.state, timePointYear(year)).map((f) => String(f.id)).sort()
      : [];
  return { first, final, pieceId: String(proposal.newFeature.id), present };
}

describe('B77: 後の年の錨がある分割（所有者の裁定 2026-12-22）', () => {
  it('形同一の後の錨では質問を出さず、新しい片はその年で終わり、後の錨は書き換えない', () => {
    const { first, final, pieceId, present } = splitAt1500('identical', 'P');
    expect(first.status).toBe(PROCESS_STATUS.Committed);
    expect(final.status).toBe(PROCESS_STATUS.Committed);
    expect(present(1500)).toEqual(['P', pieceId].sort());
    expect(present(1900)).toEqual(['P', pieceId].sort());
    expect(present(2000)).toEqual(['P']);
    expect(present(2100)).toEqual(['P']);
    if (final.status !== PROCESS_STATUS.Committed) throw new Error('確定していない');
    const laterName = featuresAt(final.state, timePointYear(2000)).find(
      (f) => f.id === asFeatureId('P'),
    )?.attributes.name;
    expect(laterName).toBe('新P');
  });

  it('一度終わって同じ形でまた現れる面では、新しい片は再出現の年ではなく終了年で終わる（追記裁定）', () => {
    // 1000 年全域・1500 年終了・2000 年同じ形で再出現を 1200 年に分ける（所有者の例）。
    const { first, final, pieceId, present } = splitAt1500('identical', 'P', 1500, 1200);
    expect(first.status).toBe(PROCESS_STATUS.Committed);
    expect(final.status).toBe(PROCESS_STATUS.Committed);
    expect(present(1200)).toEqual(['P', pieceId].sort());
    expect(present(1499)).toEqual(['P', pieceId].sort());
    expect(present(1500)).toEqual([]);
    expect(present(1900)).toEqual([]);
    expect(present(2000)).toEqual(['P']);
  });

  it('空の錨で居なくなって同じ形でまた現れる面でも、新しい片は空の錨の年で終わる（追記裁定）', () => {
    // 1000 年全域・1500 年の空の錨で居なくなり・2000 年同じ形で再出現を 1200 年に分ける。
    // 終わりを付けて居なくなる形と同じ記録の意味なので、新しい片も 1500 年で終わる。
    const { first, final, pieceId, present } = splitAt1500('identical', 'P', undefined, 1200, 1500);
    expect(first.status).toBe(PROCESS_STATUS.Committed);
    expect(final.status).toBe(PROCESS_STATUS.Committed);
    expect(present(1200)).toEqual(['P', pieceId].sort());
    expect(present(1499)).toEqual(['P', pieceId].sort());
    expect(present(1500)).toEqual([]);
    expect(present(1900)).toEqual([]);
    expect(present(2000)).toEqual(['P']);
  });

  it('形の違う後の錨で元を優先すると、新しい片はその年で終わって確定する（断らない）', () => {
    const { first, final, pieceId, present } = splitAt1500('expanded', 'P');
    expect(first.status).toBe(PROCESS_STATUS.ConflictsPending);
    expect(final.status).toBe(PROCESS_STATUS.Committed);
    expect(present(1900)).toEqual(['P', pieceId].sort());
    expect(present(2000)).toEqual(['P']);
  });

  it('形の違う後の錨で新しい片を優先すると、元の地物の後の錨が削られて確定する', () => {
    const { final, pieceId, present } = splitAt1500('expanded', 'Q');
    expect(final.status).toBe(PROCESS_STATUS.Committed);
    expect(present(2000)).toEqual(['P', pieceId].sort());
  });

  it('部分的に残る年は削られて続く', () => {
    const { final, pieceId, present } = splitAt1500('shrunk', 'P');
    expect(final.status).toBe(PROCESS_STATUS.Committed);
    expect(present(2000)).toEqual(['P', pieceId].sort());
    expect(present(2100)).toEqual(['P', pieceId].sort());
  });

  /**
   * P は 1000 年 [0..20]x[0..20] で、後の年に左右の辺が動く。1500 年に x=10 で分割し、東の片を P が継ぎ、西の片
   * （経度 0〜10）を新しい地物にして、重なりの解決では元の P を優先する。
   */
  function splitAt1500KeepingP(laterShapes: readonly (readonly [year: number, west: number, east: number])[]) {
    const later = (west: number, east: number) =>
      [vertex('p0', west, 0), vertex('p1', east, 0), vertex('p2', east, 20), vertex('p3', west, 20)];
    const root: DomainRoot = {
      histories: [
        history('P', [
          [1000, leaf('P', 'P', RING), P_VERTICES],
          ...laterShapes.map(([year, west, east]) => [year, leaf('P', 'P', RING), later(west, east)] as const),
        ]),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const at = timePointYear(1500);
    const target = featuresAt(root, at).find((f) => f.id === asFeatureId('P'));
    if (target?.kind !== FEATURE_KIND.Leaf) throw new Error('P が居ない');
    const store = verticesAt(root, at);
    const result = executeSplit(
      target,
      store,
      createOpenKnifeLine([createCoordinate(10, -5), createCoordinate(10, 21)]),
    );
    if (result === undefined) throw new Error('分割できない');
    let n = 0;
    const ids = {
      nextFeatureId: () => asFeatureId(`piece-${String((n += 1))}`),
      nextVertexId: () => asVertexId(`cut-v-${String((n += 1))}`),
      nextRingId: () => asRingId(`cut-r-${String((n += 1))}`),
    };
    const proposal = assembleSplitProposal({
      target,
      store: store.byId,
      result,
      choice: createInheritanceChoiceAt(
        (result.pieces ?? []).findIndex((piece) => piece.area.flat(2).every((q) => q.lon >= 10)),
      ),
      nonInherited: { attributes: createBasicAttributes('Q', 0, 9999), color: COLOR },
      ids,
      reusable: createVertexReuseCheck(root.histories, at, CAL),
    });
    const edit = toEditProposal(proposal, at);
    const binding = createLiveKnifeBinding({
      getRoot: () => root,
      nextVertexId: ids.nextVertexId,
      nextRingId: ids.nextRingId,
    });
    const first = binding.startProcess(edit);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`重なりで止まらない: ${first.status}`);
    const final = applyToEnd(binding, edit)(
      first.conflicts.map((conflict) => ({
        conflictId: conflict.id,
        priorityFeatureId: asFeatureId('P'),
        adjustFeatureId: proposal.newFeature.id,
      })),
    );
    if (final.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${final.status}`);
    const state = final.state;
    const pieceId = String(proposal.newFeature.id);
    const present = (year: number): string[] => featuresAt(state, timePointYear(year)).map((f) => String(f.id)).sort();
    const pieceLons = (year: number): number[] => {
      const piece = featuresAt(state, timePointYear(year)).find((f) => String(f.id) === pieceId);
      if (piece === undefined) return [];
      const bodies = verticesAt(state, timePointYear(year));
      return [...new Set(referencedVertexIds(piece).map((v) => bodies.byId.get(v)?.coordinate.lon ?? Number.NaN))].sort((a, b) => a - b);
    };
    return { state, pieceId, present, pieceLons };
  }

  it('形の違う後の錨が2本ある分割で元を優先しても断らない（範囲3・軽い指摘1）', () => {
    // P は 2000 年と 2500 年に左右へ広がる。新しい片は 2000 年から全域を失い、2500 年でもまだ全部覆われている。
    const { state, pieceId, present } = splitAt1500KeepingP([[2000, -10, 20], [2500, -10, 30]]);
    expect(present(1500)).toEqual(['P', pieceId].sort());
    expect(present(2000)).toEqual(['P']);
    expect(present(2500)).toEqual(['P']);
    expect(checkConsistency(state, CAL).inconsistencies).toEqual([]);
  });

  it('分割でできた片が全域を失った後、元の地物が縮む年から、覆われていない所で戻る（B661）', () => {
    // P は 2000 年に西へ広がって新しい片（経度 0〜10）を全部覆い、2500 年に西の辺が経度 5 へ縮む。
    const { state, pieceId, present, pieceLons } = splitAt1500KeepingP([[2000, -10, 20], [2500, 5, 20]]);
    expect(present(1500)).toEqual(['P', pieceId].sort());
    expect(pieceLons(1500)).toEqual([0, 10]);
    expect(present(2000)).toEqual(['P']);
    expect(present(2499)).toEqual(['P']);
    expect(present(2500)).toEqual(['P', pieceId].sort());
    expect(pieceLons(2500)).toEqual([0, 5]);
    expect(checkConsistency(state, CAL).inconsistencies).toEqual([]);
  });
});

describe('B77: 優先されなかった側が全域を失う年（分割・穴あけ以外でも同じ）', () => {
  const A_VERTICES = [vertex('a0', 0, 0), vertex('a1', 20, 0), vertex('a2', 20, 20), vertex('a3', 0, 20)];
  const B_VERTICES = [vertex('b0', 5, 5), vertex('b1', 15, 5), vertex('b2', 15, 15), vertex('b3', 5, 15)];

  function resolve(root: DomainRoot, until: number | null) {
    let n = 0;
    const access = {
      getRoot: () => root,
      nextVertexId: () => asVertexId(`x-${String((n += 1))}`),
      nextRingId: () => asRingId(`r-${String((n += 1))}`),
    };
    const conflict = {
      id: 'c',
      kind: 'terminal-overlap' as const,
      time: {
        kind: 'range' as const,
        from: timePointYear(1500),
        spans: [{ from: timePointYear(1500), until: until === null ? null : timePointYear(until) }],
      },
      slices: [timePointYear(1500)],
      a: { featureId: asFeatureId('A'), displayName: 'A' },
      b: { featureId: asFeatureId('B'), displayName: 'B' },
      overlap: [],
    };
    return applyResolutionAt(access, timePointYear(1500))(root, conflict, {
      conflictId: 'c',
      priorityFeatureId: asFeatureId('A'),
      adjustFeatureId: asFeatureId('B'),
    });
  }

  const idsAt = (root: DomainRoot, year: number): string[] =>
    featuresAt(root, timePointYear(year)).map((f) => String(f.id)).sort();

  it('重なりの期間が終わる年からは、元の形で戻る', () => {
    const root: DomainRoot = {
      histories: [
        history('A', [[1000, leaf('A', 'A', ['a0', 'a1', 'a2', 'a3']), A_VERTICES]]),
        history('B', [
          [1000, leaf('B', 'B', ['b0', 'b1', 'b2', 'b3']), B_VERTICES],
          [2500, leaf('B', 'B', ['b0', 'b1', 'b2', 'b3']), B_VERTICES],
        ]),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const result = resolve(root, 2000);
    expect(result).toBeDefined();
    if (result === undefined) return;
    expect(idsAt(result, 1400)).toEqual(['A', 'B']);
    expect(idsAt(result, 1500)).toEqual(['A']);
    expect(idsAt(result, 1900)).toEqual(['A']);
    expect(idsAt(result, 2000)).toEqual(['A', 'B']);
    expect(idsAt(result, 2600)).toEqual(['A', 'B']);
  });

  it('その年に生まれた面が全域を失うと、持ち主の居ない歴史を残さない', () => {
    const root: DomainRoot = {
      histories: [
        history('A', [[1000, leaf('A', 'A', ['a0', 'a1', 'a2', 'a3']), A_VERTICES]]),
        history('B', [[1500, leaf('B', 'B', ['b0', 'b1', 'b2', 'b3']), B_VERTICES]]),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const result = resolve(root, null);
    expect(result).toBeDefined();
    if (result === undefined) return;
    expect(idsAt(result, 1500)).toEqual(['A']);
    expect(result.histories.map((h) => String(h.featureId))).toEqual(['A']);
  });

  function resolveAt(root: DomainRoot, year: number, priority: string, adjust: string, laterSlices: readonly number[] = []) {
    let n = 0;
    const access = {
      getRoot: () => root,
      nextVertexId: () => asVertexId(`y-${String((n += 1))}`),
      nextRingId: () => asRingId(`s-${String((n += 1))}`),
    };
    const conflict = {
      id: 'c2',
      kind: 'terminal-overlap' as const,
      time: {
        kind: 'range' as const,
        from: timePointYear(year),
        spans: [{ from: timePointYear(year), until: null }],
      },
      slices: [year, ...laterSlices].map((y) => timePointYear(y)),
      a: { featureId: asFeatureId(priority), displayName: priority },
      b: { featureId: asFeatureId(adjust), displayName: adjust },
      overlap: [],
    };
    return applyResolutionAt(access, timePointYear(year))(root, conflict, {
      conflictId: 'c2',
      priorityFeatureId: asFeatureId(priority),
      adjustFeatureId: asFeatureId(adjust),
    });
  }

  it('唯一の州が全域を失うと、どの年にも存在しない国を残さない（範囲3・止める指摘1）', () => {
    const aVertices = [vertex('a0', 0, 0), vertex('a1', 10, 0), vertex('a2', 10, 20), vertex('a3', 0, 20)];
    const nVertices = [vertex('n0', -1, -1), vertex('n1', 11, -1), vertex('n2', 11, 21), vertex('n3', -1, 21)];
    const root: DomainRoot = {
      histories: [
        history('P', [[1000, aggregate('P'), []]]),
        history('A', [[1000, leaf('A', 'A', ['a0', 'a1', 'a2', 'a3'], 'P'), aVertices]]),
        history('N', [[1000, leaf('N', 'N', ['n0', 'n1', 'n2', 'n3']), nVertices]]),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const result = resolveAt(root, 1000, 'N', 'A');
    expect(result).toBeDefined();
    if (result === undefined) return;
    expect(idsAt(result, 1000)).toEqual(['N']);
    expect(result.histories.map((h) => String(h.featureId))).toEqual(['N']);
    expect(checkConsistency(result, CAL).inconsistencies).toEqual([]);
    expect(checkBeforeSave(result, CAL)).toEqual([]);
  });

  it('国が前の年から居る形でも、下位領域の無い錨を残さない（範囲3・止める指摘1）', () => {
    const aVertices = [vertex('a0', 0, 0), vertex('a1', 10, 0), vertex('a2', 10, 20), vertex('a3', 0, 20)];
    const nVertices = [vertex('n0', -1, -1), vertex('n1', 11, -1), vertex('n2', 11, 21), vertex('n3', -1, 21)];
    const root: DomainRoot = {
      histories: [
        history('P', [[1000, aggregate('P'), []]]),
        history('A', [[1000, leaf('A', 'A', ['a0', 'a1', 'a2', 'a3'], 'P'), aVertices]]),
        history('N', [[1500, leaf('N', 'N', ['n0', 'n1', 'n2', 'n3']), nVertices]]),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const result = resolveAt(root, 1500, 'N', 'A');
    expect(result).toBeDefined();
    if (result === undefined) return;
    expect(idsAt(result, 1400)).toEqual(['A', 'P']);
    expect(idsAt(result, 1500)).toEqual(['N']);
    expect(idsAt(result, 2000)).toEqual(['N']);
    expect(checkConsistency(result, CAL).inconsistencies).toEqual([]);
    expect(checkBeforeSave(result, CAL)).toEqual([]);
  });

  // B661: 全部覆われて存在しなくなった面は、残した側の形が変わる次の切れ目で、覆われていない所だけで戻る。
  const box = (p: string, west: number, south: number, east: number, north: number): Vertex[] =>
    [vertex(`${p}0`, west, south), vertex(`${p}1`, east, south), vertex(`${p}2`, east, north), vertex(`${p}3`, west, north)];
  const ringOf = (p: string): string[] => [0, 1, 2, 3].map((i) => `${p}${String(i)}`);
  const lonsAt = (root: DomainRoot, id: string, year: number): number[] => {
    const feature = featuresAt(root, timePointYear(year)).find((f) => String(f.id) === id);
    if (feature === undefined) return [];
    const store = verticesAt(root, timePointYear(year));
    return [...new Set(referencedVertexIds(feature).map((v) => store.byId.get(v)?.coordinate.lon ?? Number.NaN))].sort((a, b) => a - b);
  };
  const startsOf = (root: DomainRoot, id: string): number[] =>
    root.histories.find((h) => String(h.featureId) === id)?.series.entries.map((e) => e.start.year) ?? [];

  it('全部覆われた面は、残した側が縮む切れ目から、覆われていない所だけで戻る（B661）', () => {
    const root: DomainRoot = {
      histories: [
        history('A', [[1000, leaf('A', 'A', ringOf('a')), box('a', 0, 0, 20, 20)], [2000, leaf('A', 'A', ringOf('a')), box('a', 0, 0, 10, 20)]]),
        history('B', [[1500, leaf('B', 'B', ringOf('b')), box('b', 5, 5, 15, 15)]]),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const result = resolveAt(root, 1500, 'A', 'B', [2000]);
    expect(result).toBeDefined();
    if (result === undefined) return;
    expect(idsAt(result, 1500)).toEqual(['A']);
    expect(idsAt(result, 1999)).toEqual(['A']);
    expect(idsAt(result, 2000)).toEqual(['A', 'B']);
    expect(lonsAt(result, 'B', 2000)).toEqual([10, 15]);
    expect(startsOf(result, 'B')).toEqual([2000]);
    expect(checkConsistency(result, CAL).inconsistencies).toEqual([]);
    expect(checkBeforeSave(result, CAL)).toEqual([]);
  });

  it('次の切れ目でもまだ全部覆われていれば、その次の切れ目まで存在しない（B661）', () => {
    const root: DomainRoot = {
      histories: [
        history('A', [
          [1000, leaf('A', 'A', ringOf('a')), box('a', 0, 0, 20, 20)],
          [2000, leaf('A', 'A', ringOf('a')), box('a', 0, 0, 18, 20)],
          [2500, leaf('A', 'A', ringOf('a')), box('a', 0, 0, 10, 20)],
        ]),
        history('B', [[1500, leaf('B', 'B', ringOf('b')), box('b', 5, 5, 15, 15)]]),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const result = resolveAt(root, 1500, 'A', 'B', [2000, 2500]);
    expect(result).toBeDefined();
    if (result === undefined) return;
    expect(idsAt(result, 1500)).toEqual(['A']);
    expect(idsAt(result, 2000)).toEqual(['A']);
    expect(idsAt(result, 2499)).toEqual(['A']);
    expect(idsAt(result, 2500)).toEqual(['A', 'B']);
    expect(lonsAt(result, 'B', 2500)).toEqual([10, 15]);
    expect(startsOf(result, 'B')).toEqual([2500]);
    expect(checkConsistency(result, CAL).inconsistencies).toEqual([]);
    expect(checkBeforeSave(result, CAL)).toEqual([]);
  });

  it('前の年から居る面は、覆われる期間だけ存在しない（B661）', () => {
    const root: DomainRoot = {
      histories: [
        history('A', [[1500, leaf('A', 'A', ringOf('a')), box('a', 0, 0, 20, 20)], [2000, leaf('A', 'A', ringOf('a')), box('a', 0, 0, 10, 20)]]),
        history('B', [[1000, leaf('B', 'B', ringOf('b')), box('b', 5, 5, 15, 15)]]),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const result = resolveAt(root, 1500, 'A', 'B', [2000]);
    expect(result).toBeDefined();
    if (result === undefined) return;
    expect(idsAt(result, 1400)).toEqual(['B']);
    expect(lonsAt(result, 'B', 1400)).toEqual([5, 15]);
    expect(idsAt(result, 1500)).toEqual(['A']);
    expect(idsAt(result, 2000)).toEqual(['A', 'B']);
    expect(lonsAt(result, 'B', 2000)).toEqual([10, 15]);
    expect(checkConsistency(result, CAL).inconsistencies).toEqual([]);
    expect(checkBeforeSave(result, CAL)).toEqual([]);
  });

  it('日付変更線をまたぐ面でも、残した側が縮む切れ目から戻る（B661）', () => {
    const root: DomainRoot = {
      histories: [
        history('A', [[1000, leaf('A', 'A', ringOf('a')), box('a', 170, 0, -170, 20)], [2000, leaf('A', 'A', ringOf('a')), box('a', 170, 0, -178, 20)]]),
        history('B', [[1500, leaf('B', 'B', ringOf('b')), box('b', 175, 5, -175, 15)]]),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const result = resolveAt(root, 1500, 'A', 'B', [2000]);
    expect(result).toBeDefined();
    if (result === undefined) return;
    expect(idsAt(result, 1500)).toEqual(['A']);
    expect(idsAt(result, 1999)).toEqual(['A']);
    expect(idsAt(result, 2000)).toEqual(['A', 'B']);
    expect(lonsAt(result, 'B', 2000)).toEqual([-178, -175]);
    expect(checkConsistency(result, CAL).inconsistencies).toEqual([]);
    expect(checkBeforeSave(result, CAL)).toEqual([]);
  });

  it('ただ 1 つの下位領域が覆われる期間だけ上位領域も存在せず、下位領域と一緒に戻る（B661）', () => {
    const root: DomainRoot = {
      histories: [
        history('P', [[1000, aggregate('P'), []]]),
        history('C', [[1000, leaf('C', 'C', ringOf('c'), 'P'), box('c', 0, 0, 10, 20)]]),
        history('N', [
          [1500, leaf('N', 'N', ringOf('n')), box('n', -1, -1, 11, 21)],
          [1800, leaf('N', 'N', ringOf('n')), box('n', -1, -1, 12, 21)],
          [2000, leaf('N', 'N', ringOf('n')), box('n', -1, -1, 5, 21)],
        ]),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const result = resolveAt(root, 1500, 'N', 'C', [1800, 2000]);
    expect(result).toBeDefined();
    if (result === undefined) return;
    expect(idsAt(result, 1400)).toEqual(['C', 'P']);
    expect(idsAt(result, 1500)).toEqual(['N']);
    expect(idsAt(result, 1800)).toEqual(['N']);
    expect(idsAt(result, 1999)).toEqual(['N']);
    expect(idsAt(result, 2000)).toEqual(['C', 'N', 'P']);
    expect(idsAt(result, 2600)).toEqual(['C', 'N', 'P']);
    expect(lonsAt(result, 'C', 2000)).toEqual([5, 10]);
    expect(checkConsistency(result, CAL).inconsistencies).toEqual([]);
    expect(checkBeforeSave(result, CAL)).toEqual([]);
  });
});

// 先読み審査・止める指摘3: 吸着の書き置き（trackedBefore 省略）の元の番号まで
// 「使い回さない」にすると、新しい年に吸着した角を持つ面を古い年で分割したとき
// 新しい片が吸着に付いて行かず、新しい年の土地が変わって共有も切れる。
describe('新しい年に吸着した角を持つ面を古い年で分割する（止める指摘3）', () => {
  it('2000年に角を隣へ吸着してから1000年に分割すると、新しい片は2000年も隣の角を共有する', () => {
    const aVertices = [vertex('a0', 0, 0), vertex('a1', 10, 0), vertex('a2', 10, 10), vertex('a3', 0, 10)];
    const bVertices = [vertex('b0', -10, 4), vertex('b1', -6, 6), vertex('b2', -10, 12)];
    const root: DomainRoot = {
      histories: [
        history('A', [
          [1000, leaf('A', 'A', ['a0', 'a1', 'a2', 'a3']), aVertices],
          // 2000 年に A の角 a3 (0,10) を B の角 b1 (-6,6) へ吸着した記録。
          [2000, leaf('A', 'A', ['a0', 'a1', 'a2', 'b1']), [...aVertices.slice(0, 3), bVertices[1]!]],
        ]),
        history('B', [[1000, leaf('B', 'B', ['b0', 'b1', 'b2']), bVertices]]),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      snapMarks: [{ at: timePointYear(2000), from: asVertexId('a3'), to: asVertexId('b1') }],
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const at = timePointYear(1000);
    const target = featuresAt(root, at).find((f) => f.id === asFeatureId('A'));
    if (target?.kind !== FEATURE_KIND.Leaf) throw new Error('A が居ない');
    const store = verticesAt(root, at);
    const result = executeSplit(
      target,
      store,
      createOpenKnifeLine([createCoordinate(5, -1), createCoordinate(5, 11)]),
    );
    if (result === undefined) throw new Error('分割できない');
    let n = 0;
    const ids = {
      nextFeatureId: () => asFeatureId(`piece-${String((n += 1))}`),
      nextVertexId: () => asVertexId(`cut-v-${String((n += 1))}`),
      nextRingId: () => asRingId(`cut-r-${String((n += 1))}`),
    };
    const proposal = assembleSplitProposal({
      target,
      store: store.byId,
      result,
      choice: createInheritanceChoiceAt(
        (result.pieces ?? []).findIndex((piece) => piece.area.flat(2).every((q) => q.lon >= 5)),
      ),
      nonInherited: { attributes: createBasicAttributes('Q', 0, 9999), color: COLOR },
      ids,
      reusable: createVertexReuseCheck(root.histories, at, CAL, root.snapMarks),
    });
    const edit = toEditProposal(proposal, at);
    const binding = createLiveKnifeBinding({
      getRoot: () => root,
      nextVertexId: ids.nextVertexId,
      nextRingId: ids.nextRingId,
    });
    const first = binding.startProcess(edit);
    let final = first;
    if (first.status === PROCESS_STATUS.ConflictsPending) {
      final = applyToEnd(binding, edit)(
        first.conflicts.map((conflict) => ({
          conflictId: conflict.id,
          priorityFeatureId: asFeatureId('A'),
          adjustFeatureId:
            conflict.a.featureId === asFeatureId('A') ? conflict.b.featureId : conflict.a.featureId,
        })),
      );
    }
    expect(final.status).toBe(PROCESS_STATUS.Committed);
    if (final.status !== PROCESS_STATUS.Committed) throw new Error('確定していない');
    const cited = (id: string, year: number): string[] => {
      const feature = featuresAt(final.state, timePointYear(year)).find((f) => String(f.id) === id);
      if (feature === undefined) throw new Error(`${id} が ${String(year)} 年に居ない`);
      const vertices = verticesAt(final.state, timePointYear(year));
      return referencedVertexIds(feature).map((vid) => {
        const coord = vertices.byId.get(vid)?.coordinate;
        const round = (x: number | undefined): string => String(Math.round((x ?? Number.NaN) * 100) / 100);
        return `${String(vid)}@${round(coord?.lon)},${round(coord?.lat)}`;
      });
    };
    const pieceId = String(proposal.newFeature.id);
    // 元 A を優先して削られた新しい片は、2000 年に B の角 b1 を共有する三角形。
    const piece2000 = cited(pieceId, 2000);
    expect(piece2000).toHaveLength(3);
    expect(piece2000).toContain('b1@-6,6');
    expect(piece2000.map((x) => x.split('@')[1]).sort()).toEqual(['-6,6', '5,10', '5,8.75']);
    expect(cited('B', 2000)).toContain('b1@-6,6');
  });
});
