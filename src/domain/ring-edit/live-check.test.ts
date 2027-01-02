// 描いている途中の穴・飛び地の検証（FR-25、B894）。確定との食い違いが無いことを、小さな格子の上の乱数で確かめる。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { LeafFeature } from '../feature';
import { createHoleRing, createTerritoryRing, POLE_SIDE } from '../ring';
import { RING_VIOLATION, validateRingHierarchy } from '../ring-hierarchy';
import { setVertices, type VertexStore } from '../vertex';
import { RING_COMMAND_STATUS, RING_REJECT, ringPlacementAt } from './commands';
import { canConfirm, circleRing, placeFirstVertex, placeVertex, readRingCircling, startDraft, type RingAddDraft } from './draft';
import { coord, fid, hole, idPorts, leaf, rid, store, territory, vid } from './fixtures';
import { addDraftedRing, ringDraftBreak } from './live-check';

type Point = readonly [number, number];
interface Face {
  readonly feature: LeafFeature;
  readonly vertices: VertexStore;
}

function draw({ feature, vertices }: Face, points: readonly Point[]): RingAddDraft {
  return points.reduce<RingAddDraft>((draft, [lon, lat], i) => {
    const at = coord(lon, lat);
    return i === 0
      ? placeFirstVertex(draft, at, ringPlacementAt(feature.shape, vertices, at))
      : placeVertex(draft, at);
  }, startDraft(fid('F')));
}
const breakOf = (face: Face, points: readonly Point[]) => ringDraftBreak(face.feature, draw(face, points), face.vertices);

const square = (id: string, x: number, y: number, size: number) =>
  [[`${id}0`, x, y], [`${id}1`, x + size, y], [`${id}2`, x + size, y + size], [`${id}3`, x, y + size]] as const;
const idsOf = (id: string): string[] => [0, 1, 2, 3].map((k) => `${id}${String(k)}`);

/**
 * 凹んだ外周（幅 `x0`〜`x0 + 12`、上から切れ込み）・穴・穴の中の飛び地・外の飛び地を持つ国。`x0` を 175 にすると
 * 日付変更線をまたぐ。
 */
function nested(x0: number): Face {
  const outer = [[0, 0], [12, 0], [12, 12], [8, 12], [6, 8], [4, 12], [0, 12]] as const;
  return {
    feature: leaf('F', [
      territory('T', outer.map((_, i) => `t${String(i)}`)),
      hole('H', idsOf('h'), 'T'),
      territory('N', idsOf('n'), 'H'),
      territory('E', idsOf('e')),
    ]),
    vertices: store(
      ...outer.map(([x, y], i) => [`t${String(i)}`, x0 + x, y] as const),
      ...square('h', x0 + 1, 1, 6),
      ...square('n', x0 + 2, 2, 2),
      ...square('e', x0 + 13, 3, 3),
    ),
  };
}
/** 北緯 40 度から北極まで（70 度から北は一周の穴）の国に、普通の穴を 1 つ。 */
const band: Face = {
  feature: leaf('F', [
    createTerritoryRing(rid('T'), [vid('t')], undefined, POLE_SIDE.North),
    createHoleRing(rid('H'), [vid('h')], rid('T'), POLE_SIDE.North),
    hole('K', idsOf('k'), 'T'),
  ]),
  vertices: store(['t', 0, 40], ['h', 0, 70], ...square('k', -20, 50, 10)),
};

describe('ringDraftBreak', () => {
  it('閉じられない 1〜2 点でも、置いた線が親の外を通れば知らせる。通らなければ何も言わない', () => {
    const face = nested(0);
    expect(breakOf(face, [[9, 1]])).toBeNull();
    expect(breakOf(face, [[9, 1], [11, 11]])).toBeNull();
    // 両端は外周の中でも、間が切れ込みを通る。
    expect(breakOf(face, [[4, 11], [8, 11]])).toMatchObject({
      kind: RING_VIOLATION.HoleCrossesParent, closingOnly: false, edges: [[{ lon: 4, lat: 11 }, { lon: 8, lat: 11 }]],
    });
  });

  it('面の頂点と輪の id が試し用の id と同じ名前でも、収まる穴に知らせを出さない', () => {
    const taken = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `ring-live-check-${String(n)}`);
    for (const from of [0, 1, 2, 3, 4]) {
      const ids = taken.slice(from, from + 4);
      const face: Face = {
        feature: leaf('F', [territory(ids[0]!, ids)]),
        vertices: store([ids[0]!, 0, 0], [ids[1]!, 20, 0], [ids[2]!, 20, 20], [ids[3]!, 0, 20]),
      };
      const points = [[2, 2], [8, 2], [8, 8], [2, 8]] as const;
      for (const n of [1, 2, 3, 4]) expect(breakOf(face, points.slice(0, n))).toBeNull();
    }
  });

  it('線がどれも反していなくても、ほかの穴を囲む形は知らせる', () => {
    const face: Face = {
      feature: leaf('F', [territory('T', idsOf('t')), hole('H', idsOf('h'), 'T')]),
      vertices: store(...square('t', 0, 0, 20), ...square('h', 8, 8, 2)),
    };
    expect(breakOf(face, [[1, 1], [19, 1], [19, 19], [1, 19]])).toEqual({
      kind: RING_VIOLATION.SiblingsOverlap, closingOnly: true, edges: [],
    });
  });

  describe('B1155: 新しくできた違反だけを断る', () => {
    const cases: readonly { name: string; face: Face; good: readonly Point[]; bad: readonly Point[]; badKind: string }[] = [
      {
        name: '親からはみ出す穴',
        face: {
          feature: leaf('F', [territory('T', idsOf('t')), hole('H', idsOf('h'), 'T')]),
          vertices: store(...square('t', 0, 0, 20), ...square('h', 18, 8, 5)),
        },
        good: [[1, 1], [3, 1], [1, 3]],
        bad: [[17, 9], [19, 9], [17, 14]],
        badKind: RING_VIOLATION.SiblingsOverlap,
      },
      {
        name: '日付変更線をまたぐ親からはみ出す穴',
        face: {
          feature: leaf('F', [territory('T', idsOf('t')), hole('H', idsOf('h'), 'T')]),
          vertices: store(...square('t', 175, 0, 20), ...square('h', 193, 8, 5)),
        },
        good: [[176, 1], [178, 1], [176, 3]],
        bad: [[192, 9], [194, 9], [192, 14]],
        badKind: RING_VIOLATION.SiblingsOverlap,
      },
      {
        name: '一周する親からはみ出す穴',
        face: {
          feature: leaf('F', [
            createTerritoryRing(rid('T'), [vid('t')], undefined, POLE_SIDE.North),
            hole('H', idsOf('h'), 'T'),
          ]),
          vertices: store(['t', 0, 40], ...square('h', 10, 38, 5)),
        },
        good: [[-20, 50], [-18, 50], [-20, 53]],
        bad: [[9, 41], [12, 41], [9, 44]],
        badKind: RING_VIOLATION.SiblingsOverlap,
      },
      {
        name: '互いに重なる穴',
        face: {
          feature: leaf('F', [territory('T', idsOf('t')), hole('H', idsOf('h'), 'T'), hole('K', idsOf('k'), 'T')]),
          vertices: store(...square('t', 0, 0, 20), ...square('h', 2, 2, 5), ...square('k', 5, 5, 5)),
        },
        good: [[13, 1], [15, 1], [13, 3]],
        bad: [[11, 5], [9, 6], [11, 8]],
        badKind: RING_VIOLATION.SiblingsOverlap,
      },
      {
        name: '親の穴からはみ出す飛び地',
        face: {
          feature: leaf('F', [territory('T', idsOf('t')), hole('H', idsOf('h'), 'T'), territory('E', idsOf('e'), 'H')]),
          vertices: store(...square('t', 0, 0, 20), ...square('h', 3, 3, 14), ...square('e', 15, 8, 4)),
        },
        good: [[5, 5], [7, 5], [5, 7]],
        bad: [[14, 9], [16, 9], [14, 12]],
        badKind: RING_VIOLATION.SiblingsOverlap,
      },
      {
        name: '互いに重なる外周',
        face: {
          feature: leaf('F', [territory('T', idsOf('t')), territory('E', idsOf('e'))]),
          vertices: store(...square('t', 0, 0, 20), ...square('e', 18, 8, 5)),
        },
        good: [[30, 1], [33, 1], [30, 3]],
        bad: [[24, 9], [21, 9], [24, 14]],
        badKind: RING_VIOLATION.EnclavesOverlap,
      },
    ];
    it.each(cases)('$name が既にあっても、関係のない正しい輪を足せる', ({ face, good }) => {
      const before = validateRingHierarchy(face.feature.shape, face.vertices);
      expect(before.valid).toBe(false);
      for (let n = 1; n <= good.length; n++) expect.soft(breakOf(face, good.slice(0, n))).toBeNull();
      const committed = addDraftedRing(face.feature, draw(face, good), face.vertices, idPorts('new'));
      expect(committed.status).toBe(RING_COMMAND_STATUS.Ok);
      if (committed.status !== RING_COMMAND_STATUS.Ok) throw new Error(committed.reason);
      expect(committed.feature.shape.rings).toHaveLength(face.feature.shape.rings.length + 1);
      expect(committed.feature.shape.rings.slice(0, face.feature.shape.rings.length)).toEqual(face.feature.shape.rings);
      expect(validateRingHierarchy(committed.feature.shape, setVertices(face.vertices, committed.vertices))).toEqual(before);
    });
    it.each(cases)('$name と重なる新しい輪は、描いている途中も確定も断る', ({ face, bad, badKind }) => {
      expect(breakOf(face, bad)).toMatchObject({ kind: badKind });
      const committed = addDraftedRing(face.feature, draw(face, bad), face.vertices, idPorts('new'));
      expect(committed).toMatchObject({ status: RING_COMMAND_STATUS.Rejected, reason: RING_REJECT.HierarchyInvalid });
      if (committed.status !== RING_COMMAND_STATUS.Rejected) throw new Error('確定した');
      expect(committed.validation?.violations.some((v) => v.kind === badKind && (String(v.ringId).includes('new') || String(v.relatedRingId).includes('new')))).toBe(true);
    });
  });

  it('一周の輪郭は、描いた線がそのまま閉じた形なので、閉じる前とは言わない', () => {
    const circled = circleRing(draw(band, [[0, 30]]));
    expect(ringDraftBreak(band.feature, circled, band.vertices)).toMatchObject({
      kind: RING_VIOLATION.EnclavesOverlap, closingOnly: false,
    });
  });
});

describe('一周の国の外周が北へ張り出す所（e2e の world-circling-guidance と同じ形）', () => {
  const country: Face = {
    feature: leaf('F', [createTerritoryRing(rid('T'), ['a', 'b', 'c'].map(vid), undefined, POLE_SIDE.North)]),
    vertices: store(['a', -120, 20], ['b', 0, 30], ['c', 120, 20]),
  };
  it('南へ出る線は 2 点で知らせ、東西の端をつなぐ閉じる線だけが出る形は区別する', () => {
    expect(breakOf(country, [[20, 60]])).toBeNull();
    expect(breakOf(country, [[20, 60], [20, -20]])).toMatchObject({ kind: RING_VIOLATION.HoleCrossesParent, closingOnly: false });
    expect(breakOf(country, [[-60, 27], [0, 60]])).toBeNull();
    expect(breakOf(country, [[-60, 27], [0, 60], [60, 27]])).toMatchObject({
      kind: RING_VIOLATION.HoleCrossesParent, closingOnly: true, edges: [[{ lon: 60, lat: 27 }, { lon: -60, lat: 27 }]],
    });
  });
});

describe('描いている途中の知らせと確定（乱数）', () => {
  const faces: readonly { readonly name: string; readonly face: Face; readonly point: fc.Arbitrary<Point> }[] = [
    ...[0, 175].map((x0) => ({
      name: x0 === 0 ? '入れ子の国' : '日付変更線をまたぐ入れ子の国',
      face: nested(x0),
      point: fc.tuple(fc.integer({ min: x0 - 2, max: x0 + 18 }), fc.integer({ min: -2, max: 14 })),
    })),
    {
      name: '一周の国',
      face: band,
      point: fc.tuple(fc.integer({ min: -9, max: 9 }).map((k) => k * 20), fc.integer({ min: 6, max: 18 }).map((k) => k * 5)),
    },
  ];

  /** 1 点目の近くだけに点を置いた、小さな形。 */
  const near = (point: fc.Arbitrary<Point>): fc.Arbitrary<Point[]> => {
    const step = fc.integer({ min: -4, max: 4 });
    return point.chain(([x, y]) =>
      fc.array(fc.tuple(step, step), { minLength: 2, maxLength: 4 }).map((moves): Point[] => [[x, y], ...moves.map(([dx, dy]): Point => [x + dx, y + dy])]));
  };

  it.each(faces)('$name: 確定できる点数の形では、確定が制約を理由に断る形にだけ知らせる', ({ face, point }) => {
    const seen = new Map<string, number>();
    const count = (key: string): void => void seen.set(key, (seen.get(key) ?? 0) + 1);
    fc.assert(
      fc.property(fc.oneof(fc.array(point, { minLength: 3, maxLength: 7 }), near(point)), (points) => {
        const draft = draw(face, points);
        const result = addDraftedRing(face.feature, draft, face.vertices, idPorts('n'));
        const found = ringDraftBreak(face.feature, draft, face.vertices);
        if (result.status === RING_COMMAND_STATUS.Ok) {
          count('ok');
          expect(found).toBeNull();
        } else if (result.reason === RING_REJECT.HierarchyInvalid) {
          expect(found?.kind).toBeTruthy();
          count(found!.kind!);
          count(found!.closingOnly ? 'closing' : 'settled');
        } else count('other');
      }),
      { numRuns: 3000 },
    );
    // closing（閉じる辺だけが違反する形）は 3000 試行で平均約 28 件しか出ない。そのため ok・settled
    // と同じ下限にせず、乱数の種を変えても下回りにくい値にする。
    for (const key of ['ok', 'settled']) expect(seen.get(key), key).toBeGreaterThan(20);
    expect(seen.get('closing'), 'closing').toBeGreaterThan(10);
    const kinds = Object.values(RING_VIOLATION).filter((kind) => seen.has(kind));
    expect(kinds.length).toBeGreaterThanOrEqual(4);
  });

  it.each(faces)('$name: 置いた線が反していると知らせたら、この後どう点を置いても確定できない', ({ face, point }) => {
    let settled = 0;
    fc.assert(
      fc.property(fc.array(point, { minLength: 2, maxLength: 4 }), fc.array(point, { minLength: 1, maxLength: 4 }), (points, more) => {
        // 一周の輪郭は閉じた形として通知されるので、点を追加すると解消することがある。
        const found = readRingCircling(draw(face, points)) === null ? breakOf(face, points) : null;
        if (found === null || found.closingOnly) return;
        settled += 1;
        // 2 点なら、［一周の輪郭にする］を押しても確定できない。
        if (points.length === 2) {
          const circled = addDraftedRing(face.feature, circleRing(draw(face, points)), face.vertices, idPorts('n'));
          expect(circled.status).toBe(RING_COMMAND_STATUS.Rejected);
        }
        for (let n = 1; n <= more.length; n += 1) {
          const draft = draw(face, [...points, ...more.slice(0, n)]);
          if (!canConfirm(draft)) continue;
          expect(addDraftedRing(face.feature, draft, face.vertices, idPorts('n')).status).toBe(RING_COMMAND_STATUS.Rejected);
        }
      }),
      { numRuns: 3000 },
    );
    expect(settled).toBeGreaterThan(500);
  });
});
