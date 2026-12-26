// 世界を一周する穴・飛び地（FR-07）の、下書きから形ができるまで。

import { describe, expect, it } from 'vitest';

import { createHoleRing, createTerritoryRing, POLE_SIDE, type PoleSide, type Ring } from '../ring';
import type { VertexStore } from '../vertex';
import { RING_ADD_MODE } from './auto-mode';
import { addRing, deleteHoleRing, RING_COMMAND_STATUS, RING_DELETE_OUTCOME, RING_REJECT, ringPlacementAt } from './commands';
import {
  canConfirm,
  canFlipRingSide,
  circleRing,
  flipRingSide,
  placeFirstVertex,
  placeVertex,
  readRingCircling,
  startDraft,
  undoVertex,
  UNDO_RESULT,
  type RingAddDraft,
  type RingVertexShare,
} from './draft';
import { coord, fid, idPorts, leaf, rid, store, vid } from './fixtures';

type Point = readonly [number, number];
const { North, South } = POLE_SIDE;

const land = (id: string, vertexId: string, side: PoleSide, parent?: string): Ring =>
  createTerritoryRing(rid(id), [vid(vertexId)], parent === undefined ? undefined : rid(parent), side);
const holeOf = (id: string, vertexId: string, side: PoleSide, parent: string): Ring =>
  createHoleRing(rid(id), [vid(vertexId)], rid(parent), side);

interface Face {
  readonly rings: readonly Ring[];
  readonly vertices: VertexStore;
}
/** 北緯 40 度から北極までの国。 */
const cap = (): Face => ({ rings: [land('T', 't', North)], vertices: store(['t', 0, 40]) });
/** 北緯 40〜70 度を一周する国（北極の側に一周の穴）。 */
const band = (): Face => ({
  rings: [land('T', 't', North), holeOf('H', 'h', North, 'T')],
  vertices: store(['t', 0, 40], ['h', 0, 70]),
});

function draw({ rings, vertices }: Face, points: readonly Point[], shares: readonly (RingVertexShare | null)[] = []): RingAddDraft {
  return points.reduce<RingAddDraft>((draft, [lon, lat], i) => {
    const at = coord(lon, lat);
    const share = shares[i] ?? null;
    return i === 0
      ? placeFirstVertex(draft, at, ringPlacementAt(leaf('L', rings).shape, vertices, at), share)
      : placeVertex(draft, at, share);
  }, startDraft(fid('L')));
}

function confirm({ rings, vertices }: Face, draft: RingAddDraft) {
  const circling = readRingCircling(draft);
  const { vertices: points, shares } = circling ?? draft;
  return addRing(leaf('L', rings), draft.mode!, points, vertices, idPorts('n'), shares, circling?.ring.poleSide);
}

/** 世界の全部の国。`seas` は普通の穴の頂点。 */
const whole = (...seas: readonly (readonly Point[])[]): Face => ({
  rings: [
    createTerritoryRing(rid('W'), [], undefined, North),
    ...seas.map((points, i) => createHoleRing(rid(`S${String(i)}`), points.map((_, k) => vid(`s${String(i)}-${String(k)}`)), rid('W'))),
  ],
  vertices: store(...seas.flatMap((points, i) => points.map(([lon, lat], k) => [`s${String(i)}-${String(k)}`, lon, lat] as const))),
});

const COAST: readonly Point[] = [[-150, 62], [-90, 55], [-30, 66], [30, 50], [90, 64], [150, 58]];
const reasonOf = (result: ReturnType<typeof confirm>): string => ('reason' in result ? result.reason : result.status);

describe('一周の穴', () => {
  it('一周する線を国の中に描くと、国と同じ極の側の穴になる', () => {
    const draft = draw(cap(), COAST);
    expect(draft).toMatchObject({ mode: RING_ADD_MODE.Hole, containerSide: North });
    const result = confirm(cap(), draft);
    expect(result).toMatchObject({ status: RING_COMMAND_STATUS.Ok });
    if (result.status !== RING_COMMAND_STATUS.Ok) return;
    expect(result.feature.shape.rings[1]).toMatchObject({ kind: 'hole', parentRingId: 'T', circlingSide: North });
    expect(result.vertices).toHaveLength(COAST.length);
    // 穴を削除すると元の形に戻る。
    const removed = deleteHoleRing(result.feature, result.feature.shape.rings[1]!.id, store(['t', 0, 40]));
    expect(removed.kind === RING_DELETE_OUTCOME.FeatureSurvives && removed.feature.shape.rings).toEqual(cap().rings);
  });

  it('点 1 個の穴は、利用者が一周と決めたときだけ確定できる', () => {
    const draft = draw(cap(), [[20, 70]]);
    expect(canConfirm(draft)).toBe(false);
    expect(reasonOf(confirm(cap(), draft))).toBe(RING_REJECT.TooFewVertices);
    const circled = circleRing(draft);
    expect(canConfirm(circled)).toBe(true);
    expect(confirm(cap(), circled)).toMatchObject({ status: RING_COMMAND_STATUS.Ok });
  });

  it('穴の側は国の側で決まる。近い極の側が国の側と違っても、国の側の穴になる', () => {
    // 南緯 60 度から北極までの国に、赤道より南を通る穴を描く。近い極は南。
    const wide: Face = { rings: [land('T', 't', North)], vertices: store(['t', 0, -60]) };
    const draft = circleRing(draw(wide, [[0, -20]]));
    expect(canFlipRingSide(draft)).toBe(false);
    expect(flipRingSide(draft)).toBe(draft);
    expect(confirm(wide, draft)).toMatchObject({ status: RING_COMMAND_STATUS.Ok });
    // 反対の側の穴は、国の外へ広がるので確定できない。
    const opposite = addRing(leaf('L', wide.rings), RING_ADD_MODE.Hole, [coord(0, -20)], wide.vertices, idPorts('n'), [], South);
    expect(reasonOf(opposite)).toBe(RING_REJECT.HierarchyInvalid);
  });

  it('外周に収まらない穴・ほかの穴と重なる穴は、普通の穴と同じ理由で断る', () => {
    const out = draw(cap(), [[0, 50], [90, 50], [180, 30], [-90, 50]]);
    expect(reasonOf(confirm(cap(), out))).toBe(RING_REJECT.HierarchyInvalid);
    expect(reasonOf(confirm(band(), circleRing(draw(band(), [[0, 50]]))))).toBe(RING_REJECT.HierarchyInvalid);
  });

  it('極に点がある輪・経度の同じ 2 点・自分と交わる輪は断る', () => {
    expect(reasonOf(confirm(cap(), circleRing(draw(cap(), [[0, 60], [0, 90]]))))).toBe(RING_REJECT.PolePoint);
    expect(reasonOf(confirm(cap(), circleRing(draw(cap(), [[0, 60], [0, 70]]))))).toBe(RING_REJECT.SameLongitude);
    const crossed: readonly Point[] = [[-150, 60], [-90, 60], [-30, 70], [-60, 70], [-60, 50], [30, 60], [90, 60], [150, 60]];
    expect(reasonOf(confirm(cap(), draw(cap(), crossed)))).toBe(RING_REJECT.SelfIntersecting);
  });

  it('半周以上の辺に足した点を挟んでも、吸着した点は自分の位置で既存の頂点を引く', () => {
    const at = coord(170, 60);
    const vertices = store(['t', 0, 40], ['s', 170, 60]);
    const share: RingVertexShare = { vertexId: vid('s'), bodyCoordinate: at };
    // 0 → 180 度の辺はちょうど半周なので、間に点が足される。
    const points: readonly Point[] = [[-10, 60], [170, 60], [-100, 60]];
    const face: Face = { rings: cap().rings, vertices };
    const result = confirm(face, draw(face, points, [null, share, null]));
    expect(result).toMatchObject({ status: RING_COMMAND_STATUS.Ok });
    if (result.status !== RING_COMMAND_STATUS.Ok) return;
    const ids = result.feature.shape.rings[1]!.vertexIds;
    expect(ids).toHaveLength(4);
    expect(ids.indexOf(vid('s'))).toBe(2);
    expect(result.reusedVertices.map((v) => v.id)).toEqual(['s']);
  });

  it('普通の穴を一周の国に足せる', () => {
    const result = confirm(cap(), draw(cap(), [[0, 50], [20, 50], [10, 60]]));
    expect(result).toMatchObject({ status: RING_COMMAND_STATUS.Ok });
    expect(result.status === RING_COMMAND_STATUS.Ok && result.feature.shape.rings[1]).not.toHaveProperty('circlingSide');
  });
});

describe('世界の全部の国に追加する一周の穴（B660）', () => {
  const SEA: readonly Point[] = [[100, 0], [140, 0], [140, 30], [100, 30]];
  const ringsOf = (result: ReturnType<typeof confirm>) =>
    result.status === RING_COMMAND_STATUS.Ok
      ? result.feature.shape.rings.map((r) => [r.kind, r.vertexIds.length, r.circlingSide, r.parentRingId])
      : result.reason;

  it.each([
    ['北緯', 60, North, South],
    ['南緯', -60, South, North],
  ] as const)('%s 60 度の線は、近い極の側が穴になり、線が国の外周になる', (_, lat, hole, land) => {
    const draft = circleRing(draw(whole(), [[10, lat]]));
    expect(readRingCircling(draft)?.ring.poleSide).toBe(hole);
    expect(ringsOf(confirm(whole(), draft))).toEqual([['territory', 1, land, undefined]]);
  });

  it('穴にする極の側を選べる', () => {
    const draft = circleRing(draw(whole(), [[10, 60]]));
    expect(canFlipRingSide(draft)).toBe(true);
    expect(ringsOf(confirm(whole(), flipRingSide(draft)))).toEqual([['territory', 1, North, undefined]]);
  });

  it('普通の穴の海は、新しい外周の穴になる。海をまたぐ線と、海を中に含む側の穴は確定できない', () => {
    const land = whole(SEA);
    const result = confirm(land, circleRing(draw(land, [[10, 60]])));
    expect(ringsOf(result)).toEqual([
      ['hole', 4, undefined, expect.anything()],
      ['territory', 1, South, undefined],
    ]);
    if (result.status === RING_COMMAND_STATUS.Ok) {
      const [sea, outer] = result.feature.shape.rings;
      expect(sea!.parentRingId).toBe(outer!.id);
    }
    expect(reasonOf(confirm(land, circleRing(draw(land, [[10, 20]]))))).toBe(RING_REJECT.HierarchyInvalid);
    expect(reasonOf(confirm(land, flipRingSide(circleRing(draw(land, [[10, 60]])))))).toBe(RING_REJECT.HierarchyInvalid);
  });

  it('普通の国の中の穴では、側を選べない', () => {
    const plain: Face = {
      rings: [createTerritoryRing(rid('P'), ['p0', 'p1', 'p2'].map(vid))],
      vertices: store(['p0', 0, 0], ['p1', 40, 0], ['p2', 20, 40]),
    };
    expect(canFlipRingSide(circleRing(draw(plain, [[20, 10]])))).toBe(false);
  });
});

describe('一周の飛び地', () => {
  it('一周の穴の中の飛び地は、穴と同じ側になる', () => {
    const draft = circleRing(draw(band(), [[0, 80]]));
    expect(draft).toMatchObject({ mode: RING_ADD_MODE.Enclave, containerSide: North });
    expect(canFlipRingSide(draft)).toBe(false);
    const result = confirm(band(), draft);
    expect(result).toMatchObject({ status: RING_COMMAND_STATUS.Ok });
    expect(result.status === RING_COMMAND_STATUS.Ok && result.feature.shape.rings[2])
      .toMatchObject({ kind: 'territory', parentRingId: 'H', circlingSide: North });
  });

  it('どの輪の中にも無い飛び地は、近い極の側になり、反対の側にもできる', () => {
    const island: Face = {
      rings: [createTerritoryRing(rid('T'), ['a', 'b', 'c'].map(vid))],
      vertices: store(['a', 0, 0], ['b', 20, 0], ['c', 10, 20]),
    };
    const draft = circleRing(draw(island, [[0, -60]]));
    expect(readRingCircling(draft)?.ring.poleSide).toBe(South);
    expect(confirm(island, draft)).toMatchObject({ status: RING_COMMAND_STATUS.Ok });
    const flipped = flipRingSide(draft);
    expect(readRingCircling(flipped)?.ring.poleSide).toBe(North);
    // 反対の側は、もとからある領土を含むので確定できない。
    expect(reasonOf(confirm(island, flipped))).toBe(RING_REJECT.HierarchyInvalid);
  });

  it('普通の飛び地を一周の国に足せる', () => {
    expect(confirm(cap(), draw(cap(), [[0, 0], [20, 0], [10, 20]]))).toMatchObject({ status: RING_COMMAND_STATUS.Ok });
  });
});

it('頂点を全部戻すと、一周と決めたことと側も戻る', () => {
  const back = undoVertex(circleRing(draw(cap(), [[0, 60]])));
  expect(back.kind === UNDO_RESULT.Removed && back.draft).toMatchObject({
    circledByUser: false, circlingSide: null, containerSide: null, mode: null,
  });
});
