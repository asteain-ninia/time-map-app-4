// 分断線をどの周の座標で打っても、面のどの端にかかっても、地図の上で見えているとおりに分割されること（B551・
// B552）。期待値は、線の両脇の点が別の断片に入るかどうかを、地図を横方向にずらしたすべてのコピーで調べて決める
// （分割の計算は使わない）。
import { fcSeed } from '../../test-setup';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { storedCoordinate } from '../geo/seam';
import type { GeoMultiPolygon } from '../geometry/index';
import { coord, drawn, hole, leaf, store, territory } from '../ring-edit/fixtures';
import { box, type Point } from './fixtures';
import { createClosedKnifeLine, createOpenKnifeLine } from './knife-line';
import { checkSplittable, prepareSplit, SPLIT_CHECK_STATUS, SPLIT_REJECT } from './split-geometry';

type Kind = 'open' | 'closed';
interface Ring {
  readonly points: readonly Point[];
  /** 穴なら、その外周の番号。 */
  readonly holeOf?: number;
}

/** 経度 70 度以下ごとに頂点を持つ帯。 */
const band = (west: number, width: number, south: number, north: number): readonly Point[] => {
  const n = Math.max(1, Math.ceil(width / 70));
  const lons = Array.from({ length: n + 1 }, (_, i) => Math.round(west + (width * i) / n));
  return [...lons.map((x): Point => [x, south]), ...[...lons].reverse().map((x): Point => [x, north])];
};

function country(rings: readonly Ring[]) {
  const vertices = store(
    ...rings.flatMap(({ points }, i) =>
      points.map(([lon, lat], j): [string, number, number] => {
        const at = storedCoordinate(coord(lon, lat));
        return [`${i}-${j}`, at.lon, at.lat];
      }),
    ),
  );
  const feature = leaf('F', rings.map(({ points, holeOf }, i) => {
    const ids = points.map((_, j) => `${i}-${j}`);
    return holeOf === undefined ? territory(`r${i}`, ids) : hole(`r${i}`, ids, `r${holeOf}`);
  }));
  return { feature, vertices };
}

const knife = (kind: Kind, line: readonly Point[], shift = 0) => {
  const points = drawn(line.map(([lon, lat]): Point => [lon + shift, lat]));
  return kind === 'open' ? createOpenKnifeLine(points) : createClosedKnifeLine(points);
};
/** 下見が描く片（`checkSplittable`）と確定が使う片（`prepareSplit(...).result`）。切れなければ断りの理由。 */
function split(rings: readonly Ring[], kind: Kind, line: readonly Point[], shift = 0) {
  const { feature, vertices } = country(rings);
  const check = checkSplittable(feature, vertices, knife(kind, line, shift));
  const result = prepareSplit(feature, vertices, knife(kind, line, shift)).result;
  if (check.status !== SPLIT_CHECK_STATUS.Splittable) {
    expect(result).toBeUndefined();
    return { reason: check.reason, pieces: undefined, cuts: [] };
  }
  expect(result?.pieces).toEqual(check.pieces);
  return {
    reason: undefined,
    pieces: check.pieces!.map((p) => p.area),
    cuts: result!.edgeCuts.map((c) => { const { lon, lat } = storedCoordinate(c.coordinate); return `${lon},${lat}`; }).sort(),
  };
}

const inRing = ([x, y]: Point, ring: readonly Point[]): boolean => {
  let inside = false;
  ring.forEach(([ax, ay], i) => {
    const [bx, by] = ring[(i + 1) % ring.length]!;
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  });
  return inside;
};
/**
 * 点を、輪の経度の範囲の中央へ 360 度単位で寄せたコピー。この検査の輪は幅が 360 度未満（国は最大
 * 340 度、片はその一部）なので、地図の上の点が輪の中にあるかどうかはこの 1 コピーで決まる。片や国が
 * 何周先の座標に置かれていても正しく判定できる。
 */
const nearRing = ([x, y]: Point, ring: readonly Point[]): Point => {
  const lons = ring.map(([lon]) => lon);
  const center = (Math.min(...lons) + Math.max(...lons)) / 2;
  return [x + 360 * Math.round((center - x) / 360), y];
};
/** 地図の上のその点を含む片の番号（全部の周で見る）。 */
const piecesAt = (pieces: readonly GeoMultiPolygon[], point: Point): readonly number[] =>
  pieces.flatMap((piece, i) =>
    piece.some((poly) => {
      const rings = poly.map((ring) => ring.map((c): Point => [c.lon, c.lat]));
      if (rings[0] === undefined) return false;
      // 穴は外周と同じ周に置かれているので、寄せ方は外周で決めて全部の輪に使う。
      const at = nearRing(point, rings[0]);
      const hits = rings.map((ring) => inRing(at, ring));
      return hits[0] === true && !hits.slice(1).includes(true);
    })
      ? [i]
      : [],
  );
const inCountry = (rings: readonly Ring[], point: Point): boolean => {
  const inside = rings.map(({ points }) => inRing(nearRing(point, points), points));
  return rings.some((r, i) => r.holeOf === undefined && inside[i] === true && !rings.some((h, j) => h.holeOf === i && inside[j] === true));
};
const crosses = ([p, q]: readonly [Point, Point], [a, b]: readonly [Point, Point]): boolean => {
  const side = (o: Point, d: Point, r: Point): boolean => (d[0] - o[0]) * (r[1] - o[1]) > (d[1] - o[1]) * (r[0] - o[0]);
  return side(p, q, a) !== side(p, q, b) && side(a, b, p) !== side(a, b, q);
};
/** 線の両脇（0.02 度）がどちらも国の中にあって、間を線が 1 回だけ（全部の周で数える）通る所の、両脇の点の組。 */
function sidesOfLine(rings: readonly Ring[], kind: Kind, line: readonly Point[]): (readonly [Point, Point])[] {
  const ends = kind === 'closed' ? [...line.slice(1), line[0]!] : line.slice(1);
  // この検査の線は 1 区間の経度幅が 360 度未満なので、両脇の組の近くへ 360 度単位で
  // 寄せた 1 コピーだけが組と交わり得る。何周先の座標で打たれた線でも数え漏らさない。
  const passes = (pair: readonly [Point, Point]): number => {
    const pairMidX = (pair[0][0] + pair[1][0]) / 2;
    return ends.filter(([bx, by], i) => {
      const [ax, ay] = line[i]!;
      const dx = 360 * Math.round((pairMidX - (ax + bx) / 2) / 360);
      return crosses(pair, [[ax + dx, ay], [bx + dx, by]]);
    }).length;
  };
  return ends.flatMap(([bx, by], i) => {
    const [ax, ay] = line[i]!;
    const length = Math.hypot(bx - ax, by - ay);
    if (length < 1e-6) return [];
    const nx = (-(by - ay) / length) * 0.02;
    const ny = ((bx - ax) / length) * 0.02;
    return Array.from({ length: 40 }, (_, k): readonly [Point, Point] => {
      const x = ax + ((bx - ax) * (k + 0.5)) / 40;
      const y = ay + ((by - ay) * (k + 0.5)) / 40;
      return [[x + nx, y + ny], [x - nx, y - ny]];
    }).filter(([p, q]) => inCountry(rings, p) && inCountry(rings, q) && passes([p, q]) === 1);
  });
}
/** 線の両脇の組を調べ、調べた組の数を返す。組が 1 つも無ければ何も確かめていないので、呼び出し側で数を確認する。 */
function expectCutAsSeen(rings: readonly Ring[], kind: Kind, line: readonly Point[], pieces: readonly GeoMultiPolygon[]): number {
  const pairs = sidesOfLine(rings, kind, line);
  for (const [p, q] of pairs) {
    const [a, b] = [piecesAt(pieces, p), piecesAt(pieces, q)];
    expect([a.length, b.length], `${p} / ${q}`).toEqual([1, 1]);
    expect(a, `${p} / ${q}`).not.toEqual(b);
  }
  return pairs.length;
}

const NARROW: readonly Ring[] = [{ points: box(170, 190, -10, 10) }];
const WIDE: readonly Ring[] = [{ points: band(-140, 280, 0, 20) }];

describe('国の中央から 180 度を超えて離れた所から打ち始めた線（B551）', () => {
  const FAR: readonly Point[] = [[-20, 0], [90, 5], [165, 0], [195, 0]];

  it('国の近くから打ち始めた線と同じに切れる', () => {
    const result = split(NARROW, 'open', FAR);
    expect(result.cuts).toEqual(['-170,0', '170,0']);
    expect(result.pieces).toEqual(split(NARROW, 'open', [[165, 0], [195, 0]]).pieces);
  });

  it('逆の端から打っても、同じ切り口で切れる', () => {
    expect(split(NARROW, 'open', [...FAR].reverse()).cuts).toEqual(['-170,0', '170,0']);
  });

  it('外周が自分に接する片 1 つの国でも切れる', () => {
    // (180,10)-(180,5) を行って戻る、くびれで囲んだ入り江。
    const pinched: readonly Ring[] = [{
      points: [[170, -10], [190, -10], [190, 10], [180, 10], [180, 5], [184, 5], [184, -5], [176, -5], [176, 5], [180, 5], [180, 10], [170, 10]],
    }];
    const near = split(pinched, 'open', [[165, 8], [195, 8]]);
    expect(near.pieces).toHaveLength(2);
    expect(split(pinched, 'open', [[-20, 0], [90, 8], [165, 8], [195, 8]]).cuts).toEqual(near.cuts);
  });

  it('遠い所から打ち始めて国に届かない線は、今までどおり断る', () => {
    expect(split(NARROW, 'open', [[-20, 0], [90, 5], [165, 0]]).reason).toBe(SPLIT_REJECT.DoesNotPierce);
    expect(split(NARROW, 'open', [[-20, 0], [90, 5], [165, 0], [180, 0]]).reason).toBe(SPLIT_REJECT.DoesNotPierce);
  });
});

describe('幅の広い国の両端にかかる線（B552）', () => {
  it('閉じた線は両端を切る', () => {
    const loop = box(130, 225, 5, 15);
    const result = split(WIDE, 'closed', loop);
    expect(result.cuts).toEqual(['-140,15', '-140,5', '140,15', '140,5']);
    expect(result.pieces?.[0]).toHaveLength(2);
    expectCutAsSeen(WIDE, 'closed', loop, result.pieces!);
  });

  it('開いた線が両端の角を 1 つずつ切り落とすと、3 つに分かれる', () => {
    const line: readonly Point[] = [[130, -5], [130, 10], [230, 10], [230, -5]];
    const result = split(WIDE, 'open', line);
    expect(result.pieces).toHaveLength(3);
    expect(result.cuts).toEqual(['-130,0', '-140,10', '130,0', '140,10']);
    expectCutAsSeen(WIDE, 'open', line, result.pieces!);
  });

  it('離れた島のある国でも、開いた線が両端の角を切り落とす', () => {
    const rings: readonly Ring[] = [...WIDE, { points: box(0, 10, 40, 50) }];
    for (const line of [[[130, -5], [130, 10], [230, 10], [230, -5]], [[230, -5], [230, 10], [130, 10], [130, -5]]] as const) {
      const result = split(rings, 'open', line);
      expect(result.cuts).toEqual(expect.arrayContaining(['-130,0', '-140,10', '130,0', '140,10']));
      expectCutAsSeen(rings, 'open', line, result.pieces!);
      // 2 つの角は線の同じ側なので、同じ片になる。
      expect(piecesAt(result.pieces!, [135, 5])).toEqual(piecesAt(result.pieces!, [-135, 5]));
    }
  });

  it('両端の角と、その間で切られた島の、線の同じ側どうしが同じ片になる', () => {
    const rings: readonly Ring[] = [...WIDE, { points: box(175, 185, 5, 15) }];
    for (const line of [[[130, -5], [130, 10], [230, 10], [230, -5]], [[230, -5], [230, 10], [130, 10], [130, -5]]] as const) {
      const { pieces } = split(rings, 'open', line);
      const south = piecesAt(pieces!, [180, 7]);
      expect([piecesAt(pieces!, [135, 5]), piecesAt(pieces!, [-135, 5])]).toEqual([south, south]);
      expect(piecesAt(pieces!, [180, 13])).toEqual(piecesAt(pieces!, [0, 10]));
      expect(piecesAt(pieces!, [0, 10])).not.toEqual(south);
    }
  });

  it('1 つの線が、別の周にある 2 つの片を続けて切る', () => {
    const rings: readonly Ring[] = [{ points: band(-140, 280, 0, 20) }, { points: box(-120, -100, 30, 50) }];
    const line: readonly Point[] = [[130, -5], [130, 10], [150, 10], [235, 40], [265, 40]];
    const result = split(rings, 'open', line);
    expect(result.cuts).toEqual(expect.arrayContaining(['-100,40', '-120,40', '130,0', '140,10']));
    expectCutAsSeen(rings, 'open', line, result.pieces!);
  });

  it.each<[string, readonly Ring[]]>([
    ['片 1 つの国', WIDE],
    ['離れた島のある国', [...WIDE, { points: box(0, 10, 40, 50) }]],
  ])('片方の端が国の中に残る線は、どちら向きに打っても断る（FR-90）: %s', (_name, rings) => {
    // 東の端の中から始まり、西の端の角を横切る。
    const line: readonly Point[] = [[135, 10], [230, 10], [230, -5]];
    expect(split(rings, 'open', line).reason).toBe(SPLIT_REJECT.DoesNotPierce);
    expect(split(rings, 'open', [...line].reverse()).reason).toBe(SPLIT_REJECT.DoesNotPierce);
  });

  it('地図を 1 周する線は、2 周目も切る。国の中で自分と交わるなら断る', () => {
    const around: readonly Point[] = [[100, -5], [120, 25], [200, 40], [300, 40], [400, 40]];
    const twice: readonly Point[] = [...around, [420, 25], [440, -5]];
    const result = split(WIDE, 'open', twice);
    expect(result.pieces).toHaveLength(3);
    expectCutAsSeen(WIDE, 'open', twice, result.pieces!);
    expect(split(WIDE, 'open', [...around, [462, 25], [480, -5]]).reason).toBe(SPLIT_REJECT.SelfIntersectingCut);
  });
});

describe('乱数の国と線', () => {
  const int = (min: number, max: number) => fc.integer({ min, max });
  const rings = fc
    .record({
      west: int(-180, 180),
      width: fc.oneof(int(12, 150), int(190, 340)),
      withHole: fc.boolean(),
      hole: int(2, 90),
      island: fc.option(fc.record({ west: int(-180, 180), width: fc.oneof(int(5, 60), int(190, 300)) }), { nil: undefined }),
      islandFirst: fc.boolean(),
    })
    .map(({ west, width, withHole, hole: at, island, islandFirst }): readonly Ring[] => {
      const main: Ring = { points: band(west, width, 0, 20) };
      const islands: Ring[] = island === undefined ? [] : [{ points: band(island.west, island.width, 30, 45) }];
      const x = west + 2 + Math.floor(((width - 9) * at) / 100);
      const holes: Ring[] = withHole ? [{ points: box(x, x + 4, 7, 11), holeOf: islandFirst ? islands.length : 0 }] : [];
      return islandFirst ? [...islands, main, ...holes] : [main, ...islands, ...holes];
    });
  const loop = fc
    .record({ west: int(-200, 200), width: int(3, 170), south: int(-30, 40), height: int(3, 40), tilt: int(-2, 2), off: int(0, 999999) })
    .map(({ west, width, south, height, tilt, off }): readonly Point[] => {
      const e = off / 1e6;
      return [[west + e, south + e], [west + width + e, south + tilt + e], [west + width + tilt + e, south + height + e], [west + e, south + height + e]];
    });
  /** 両端が、どの面よりも南か北にある線（端が国の中に残らないので、国の中を通る所は全部切れる）。 */
  const line = fc
    .record({
      west: int(-300, 300), dir: fc.constantFrom(1, -1), from: fc.constantFrom(-12, 60), to: fc.constantFrom(-12, 60),
      steps: fc.array(fc.tuple(int(1, 150), int(-10, 55)), { minLength: 0, maxLength: 5 }), last: int(1, 100), off: int(0, 999999),
    })
    .map(({ west, dir, from, to, steps, last, off }): readonly Point[] => {
      let x = west + off / 1e6;
      const points: Point[] = [[x, from]];
      for (const [dx, y] of steps) points.push([(x += dir * dx), y + off / 1e7]);
      return [...points, [x + dir * last, to]];
    });

  const check = (kind: Kind, points: fc.Arbitrary<readonly Point[]>) => {
    const seen = { cut: 0, rejected: 0, pairs: 0 };
    fc.assert(
      fc.property(rings, points, (face, drawing) => {
        const result = split(face, kind, drawing);
        for (const shift of [-720, -360, 360]) expect(split(face, kind, drawing, shift)).toEqual(result);
        if (result.pieces === undefined) {
          seen.rejected += 1;
          if (result.reason === SPLIT_REJECT.DoesNotPierce) expect(sidesOfLine(face, kind, drawing)).toEqual([]);
          return;
        }
        seen.cut += 1;
        seen.pairs += expectCutAsSeen(face, kind, drawing, result.pieces);
      }),
      { numRuns: 400, seed: fcSeed(20261225) },
    );
    expect(seen.cut).toBeGreaterThan(100);
    // 両脇の組を 1 つも調べていないまま通ることがないようにする。
    expect(seen.pairs).toBeGreaterThan(0);
  };

  it('閉じた線は、線の中と外を必ず別の片に分ける。360 度ずらして打っても同じ', () => check('closed', loop));
  it('両端が国の外にある開いた線は、通った所を全部切る。360 度ずらして打っても同じ', () => check('open', line));
});
