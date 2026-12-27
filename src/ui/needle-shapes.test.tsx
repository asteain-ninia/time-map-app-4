// 針のような面（幅が座標の目盛り 1 つほど）が、ほかの面の角や辺にほぼ接するときの合体・所属変更・分割・穴あけ（技術方針 §6.18）。
// 断られた計算だけを組み直し、組み直した形が隣の地物との境を動かさないときだけ確定する。
//
//   npx vitest run src/ui/needle-shapes.test.tsx
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { parentExisting, parentNone } from '../domain/affiliation/decision';
import { msgAffiliationUnionRejected } from '../domain/affiliation/messages';
import { buildAffiliationProposal } from '../domain/affiliation/proposal';
import { PROCESS_STATUS } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { checkDrillable, DRILL_CHECK_STATUS, DRILL_REJECT } from '../domain/drill/drill-geometry';
import { createIdGeneratorState } from '../domain/id-generator';
import { asRingId, asVertexId } from '../domain/ids';
import { checkSplittable, createClosedKnifeLine, SPLIT_CHECK_STATUS } from '../domain/knife/index';
import { piecesKeepOutline } from '../domain/knife/split-geometry';
import { createMergeVertexReuseCheck } from '../domain/vertex-reuse';
import { createNeighbourBorders } from '../domain/merge/neighbour-borders';
import { propertyInherit, propertyNew } from '../domain/merge/decision';
import { makeIdPorts } from '../domain/merge/fixtures';
import { buildMergeProposal, toMergeEditProposal } from '../domain/merge/proposal';
import { getCalendar } from '../domain/time';
import { createVertexStore } from '../domain/vertex';
import { worldAreaOfPlanar } from '../domain/world-ring/world-land';

import { createLiveMergeBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { F, Y, aggOf, hist, issues, leafOf, project, verts } from './fixtures-vanish-shape';
import type { LonLat } from './fixtures-world-circling';
import { featuresAt, verticesAt } from './live-lookup';
import { split } from './knife/fixtures-split';
import { useMergeTool } from './merge/useMergeTool';
import { createMergeBootstrap, createSharedIdMint } from './tool-bootstraps';

const FACE: readonly LonLat[] = [[-47.1291474, 36.5405169], [-42.2896748, 36.8573346], [-42.5229148, 43.7062084], [-47.6425401, 43.5181772]];
const NEEDLE: readonly LonLat[] = [[-42.5229149, 43.7062083], [-48.5997446, 43.5902342], [-48.5997445, 43.5902342]];

const idsOf = (points: readonly LonLat[], prefix: string) => points.map((_, i) => `${prefix}${String(i)}`);
const vertsOf = (points: readonly LonLat[], ids: readonly string[]) => verts(points.map(([lon, lat], i) => [ids[i]!, lon, lat]));
const land = (id: string, points: readonly LonLat[], ids: readonly string[]) =>
  hist(id, [{ year: 1000, features: [leafOf(id, ids)], vertices: vertsOf(points, ids) }]);

describe('針のような面との合体', () => {
  const lands = (...others: ReturnType<typeof land>[]) =>
    project([land('T', FACE, idsOf(FACE, 'p')), land('N', NEEDLE, idsOf(NEEDLE, 'n')), ...others]);
  function merge(root: DomainRoot) {
    const targetIds = [F('T'), F('N')];
    const model = leafOf('m', ['a', 'b', 'c']);
    const made = buildMergeProposal({
      features: featuresAt(root, Y(1000)),
      vertices: verticesAt(root, Y(1000)),
      targetIds,
      parentDecision: parentNone,
      propertyDecision: propertyNew({ attributes: model.attributes, color: model.color }),
      ids: makeIdPorts('k'),
      reusable: createMergeVertexReuseCheck(root.histories, Y(1000), getCalendar('gregorian')),
      neighbours: createNeighbourBorders(root.histories, targetIds),
    });
    if (made.status !== 'proposal') return { before: root, status: made.status };
    let n = 0;
    const result = createLiveMergeBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`z${String((n += 1))}`),
      nextRingId: () => asRingId(`zr${String((n += 1))}`),
    }).startProcess(toMergeEditProposal(made.proposal, Y(1000)));
    return { before: root, status: result.status, ...(result.status === PROCESS_STATUS.Committed ? { after: result.state } : {}) };
  }

  it('隣が居なければ確定し、整合性の検査は何も言わない', () => {
    const { status, after } = merge(lands());
    expect(status).toBe(PROCESS_STATUS.Committed);
    expect(issues(after!)).toEqual([]);
  });

  it('針から離れた辺で接する隣が居ても確定する', () => {
    const south = land('S', [FACE[0]!, FACE[1]!, [-44, 33]], ['p0', 'p1', 's']);
    const { before, status, after } = merge(lands(south));
    expect(status).toBe(PROCESS_STATUS.Committed);
    expect(issues(after!)).toEqual(issues(before));
  });

  it('針が重なる辺で接する隣が居ると、境が動くので断る', () => {
    const north = land('U', [FACE[3]!, FACE[2]!, [-44, 47]], ['p3', 'p2', 'u']);
    expect(merge(lands(north)).status).toBe('rejected');
  });

  it('日付変更線をまたぐ辺で接する隣の境が動くときも断る', () => {
    const face: readonly LonLat[] = [[172.3691917, 1.8123224], [-179.2792323, -1.9457905], [-178.2414585, 8.5075887]];
    const needle: readonly LonLat[] = [[-178.5743584, 5.1543266], [-179.8253899, -3.9505283], [-179.8253899, -3.9505282]];
    const pair = [land('T', face, idsOf(face, 'p')), land('N', needle, idsOf(needle, 'n'))];
    const south = land('S', [face[0]!, face[1]!, [175.1427063, -3.0922657]], ['p0', 'p1', 's']);
    expect(merge(project(pair)).status).toBe(PROCESS_STATUS.Committed);
    expect(merge(project([...pair, south])).status).toBe('rejected');
  });

  it('隣の角が辺の途中の 1 点だけで接するときも、その点が境から外れるなら断る', () => {
    const face: readonly LonLat[] = [[5.77, 19.12], [10.92, 18.84], [9.84, 25.64]];
    const needle: readonly LonLat[] = [[9.8399999, 25.6400001], [7.938237, 16.5773485], [7.938237, 16.5773486]];
    const pair = [land('T', face, idsOf(face, 'p')), land('N', needle, idsOf(needle, 'n'))];
    const touching = (corner: LonLat) => {
      const points: readonly LonLat[] = [corner, [8.5178225, 17.679298], [11.0928225, 17.539298]];
      return merge(project([...pair, land('S', points, idsOf(points, 's'))])).status;
    };
    expect(touching([9.8753225, 18.896798])).toBe('rejected');
    // 辺に触れない隣なら、同じ合体が確定する。
    expect(touching([9.8753225, 18.8])).toBe(PROCESS_STATUS.Committed);
  });

  it('画面の合体の道具で確定できる', () => {
    let root = lands();
    const bootstrap = createMergeBootstrap(() => root, () => Y(1000), createSharedIdMint(() => root), () => ({}));
    const { startProcess, ids, reusableVertex, neighbourBorders, resolveFeatures, resolveRecordedFeatures, resolveStore } = bootstrap;
    const { result } = renderHook(() => useMergeTool<DomainRoot>({
      ids, reusableVertex, neighbourBorders, resolveFeatures, resolveRecordedFeatures, resolveStore,
      anchorTime: () => Y(1000),
      startProcess: (proposal) => {
        const made = startProcess(proposal);
        if (made.status === PROCESS_STATUS.Committed) root = made.state;
        return made;
      },
    }));
    act(() => result.current.start());
    for (const id of ['T', 'N']) act(() => result.current.toggleTarget(F(id)));
    act(() => result.current.confirm());
    act(() => result.current.confirmWith(parentNone, propertyInherit(F('T'))));
    expect(result.current.message).toBeNull();
    expect(featuresAt(root, Y(1000))).toHaveLength(1);
  });
});

describe('針のような面の所属変更', () => {
  /** 和を作れない 2 つの面。 */
  const NO_UNION: Readonly<Record<'face' | 'needle', readonly LonLat[]>> = {
    face: [[155.5847888, 7.5155693], [144.7284313, 3.4478047], [152.2495457, -6.609824]],
    needle: [[155.5847889, 7.5155692], [150.0107145, 6.7736453], [150.0107146, 6.7736454]],
  };
  const affiliate = (face: readonly LonLat[], needle: readonly LonLat[]) => {
    const [p, n] = [idsOf(face, 'p'), idsOf(needle, 'n')];
    return buildAffiliationProposal(
      [aggOf('K'), leafOf('T', p, { parent: 'K', directDomain: false }), leafOf('N', n)],
      F('N'),
      parentExisting(F('K')),
      { idState: createIdGeneratorState(0, 0), now: () => 0, vertexStore: createVertexStore([...vertsOf(face, p), ...vertsOf(needle, n)]) },
    );
  };

  it('ほかの下位領域とほぼ接していても、確定できる', () => {
    expect(affiliate([[96.0515424, 38.7587843], [96.274978, 44.2280015], [92.6035835, 43.6905675]],
      [[95.4403521, 44.1058254], [91.6876607, 43.8270759], [91.6876608, 43.8270759]]).status).toBe('proposal');
  });

  it('下位領域の和が作れなければ、どの上位領域の下位領域かを言う', () => {
    expect(affiliate(NO_UNION.face, NO_UNION.needle))
      .toMatchObject({ status: 'rejected', message: msgAffiliationUnionRejected('Kの名') });
  });

  it.each([['上位が先', ['G', 'P']], ['下位が先', ['P', 'G']]] as const)('入れ子では、和を作れない上位領域の名前を言う（%s）', (_name, order) => {
    const [face, needle] = [idsOf(NO_UNION.face, 'p'), idsOf(NO_UNION.needle, 'n')];
    const aggregates = { G: aggOf('G'), P: aggOf('P', 'G') };
    const result = buildAffiliationProposal(
      [...order.map((id) => aggregates[id]), leafOf('T', face, { parent: 'P' }), leafOf('N', needle)],
      F('N'),
      parentExisting(F('P')),
      { idState: createIdGeneratorState(0, 0), now: () => 0,
        vertexStore: createVertexStore([...vertsOf(NO_UNION.face, face), ...vertsOf(NO_UNION.needle, needle)]) },
    );
    expect(result).toMatchObject({ status: 'rejected', message: msgAffiliationUnionRejected('Pの名') });
  });
});

const checkInputs = (face: readonly LonLat[]) => {
  const ids = idsOf(face, 'p');
  return [leafOf('T', ids), createVertexStore(vertsOf(face, ids))] as const;
};
const pointsOf = (points: readonly LonLat[]) => points.map(([lon, lat]) => createCoordinate(lon, lat));

describe('針のような線での分割', () => {
  it('角にほぼ接する閉じた線で分割でき、整合性の検査は何も言わない', () => {
    const face: readonly LonLat[] = [[94.014029, 9.2452155], [89.5334844, -2.2325571], [101.5816482, -0.6926869]];
    const line: readonly LonLat[] = [[94.0140289, 9.2452154], [92.8624224, 3.316463], [92.8624225, 3.3164629]];
    const east = land('E', [face[2]!, face[0]!, [104, 8]], ['p2', 'p0', 'e']);
    const before = project([land('T', face, idsOf(face, 'p')), east]);
    expect(issues(split(before, 'T', line, { closed: true }))).toEqual(issues(before));
  });

  it('組み直した片の境が元の輪郭からずれる形は、これまでどおり断る', () => {
    const [target, store] = checkInputs([[152.2672227, 2.0641578], [149.8823743, 6.1566952], [148.1129525, 1.9466007], [150.060535, -0.1392169]]);
    const line = createClosedKnifeLine(pointsOf([[149.8823744, 6.1566953], [148.6027531, 3.0459687], [148.6027531, 3.0459707]]));
    expect(checkSplittable(target, store, line).status).toBe(SPLIT_CHECK_STATUS.NotSplittable);
  });

  it('切り口が、元の辺の上の点を丸めた幅より外れていれば断る', () => {
    const cutAt = (north: number, west: number, top: LonLat): boolean => {
      const [target, store] = checkInputs([[0, 0], [10, 0], [10, north], [0, 10]]);
      const halves: readonly (readonly LonLat[])[] = [[[0, 0], [west, 0], top, [0, 10]], [[west, 0], [10, 0], [10, north], top]];
      return piecesKeepOutline(target, store, halves.map((points) => worldAreaOfPlanar([[pointsOf(points)]])));
    };
    // 緯線に平行な辺の上の点は、丸めても辺から外れない。
    expect([10, 9.9999999, 10.0000001, 9.9999998].map((lat) => cutAt(10, 5, [5, lat]))).toEqual([true, false, false, false]);
    // 斜めの辺は (5, 10.50000055) を通る。丸めた点は半目盛り外れる。
    expect([10.5000004, 10.5000005, 10.5000006, 10.5000007].map((lat) => cutAt(11.0000011, 5, [5, lat]))).toEqual([false, true, true, false]);
  });
});

describe('針のような範囲での穴あけ', () => {
  it('角にほぼ接する範囲をくり抜ける', () => {
    const [target, store] = checkInputs([[146.5141466, 77.3955397], [150.3907903, 76.7057644], [152.6510641, 78.8618511],
      [153.5393461, 82.6444266], [149.4557955, 84.587474], [147.5183885, 81.0654004]]);
    const region = pointsOf([[150.3907904, 76.7057644], [154.330624, 84.5488246], [154.330624, 84.5488266]]);
    expect(checkDrillable(target, store, region).status).toBe(DRILL_CHECK_STATUS.DrillableCircling);
  });

  it('範囲が土地に重ならなければ、そのように断る', () => {
    const [target, store] = checkInputs([[152.4362875, -60.4290222], [150.4261091, -57.5802563], [145.1251984, -59.1415628], [149.5812786, -62.3777892]]);
    const region = pointsOf([[149.1142806, -62.038632], [152.152906, -66.3374321], [152.1529062, -66.3374321]]);
    expect(checkDrillable(target, store, region)).toMatchObject({ reason: DRILL_REJECT.NoLand });
  });
});
