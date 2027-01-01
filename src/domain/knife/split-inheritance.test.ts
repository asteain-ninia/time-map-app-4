import { describe, expect, it } from 'vitest';
import { createCoordinate as c } from '../coordinate';
import { checkMultiPolygonInvariants, intersection, isOk } from '../geometry/index';
import { ALRUK_RING_3000 } from './fixtures-alruk';
import { country, planarArea, squareLeaf, type Point } from './fixtures';
import { wrapLonDeg } from '../geo/longitude';
import { createOpenKnifeLine } from './knife-line';
import { inheritedSplit } from './split-inheritance';
import { prepareSplit, type SplitSide } from './split-geometry';

describe('B1336: 残った片をまとめるとき、切り口以外は変えない', () => {
  it('アルラーク国の水平・垂直の線について、元の各片のどれを選んでも土地が保たれる', () => {
    const { feature, store } = squareLeaf('alruk', ALRUK_RING_3000);
    const [west, east] = [Math.min(...ALRUK_RING_3000.map(p=>p.lon)), Math.max(...ALRUK_RING_3000.map(p=>p.lon))];
    const [south, north] = [Math.min(...ALRUK_RING_3000.map(p=>p.lat)), Math.max(...ALRUK_RING_3000.map(p=>p.lat))];
    const lines = Array.from({ length: 24 }, (_, i) => {
      const f = (i + 1) / 25;
      return [
        [c(west - 0.5, south + (north-south)*f), c(east + 0.5, south + (north-south)*f)],
        [c(west+(east-west)*f,north+0.5), c(west+(east-west)*f,south-0.5)],
      ];
    }).flat();
    let many = 0, choices = 0;
    const refused: string[] = [];
    for (const [i, line] of lines.entries()) {
      const raw = prepareSplit(feature, store, createOpenKnifeLine(line)).result;
      expect(raw, String(i)).toBeDefined();
      if (!raw || raw.pieces.length < 3) continue;
      many += 1;
      raw.pieces.forEach((side, index) => {
        choices += 1;
        const split = inheritedSplit(raw, index);
        if (!split) { refused.push(`${i}/${index}/${raw.pieces.length}`); return; }
        expect(split.inherited).toBe(side);
        const remainder = raw.pieces.filter((_, j) => index !== j);
        expect(planarArea(split.created.area)).toBeCloseTo(remainder.reduce((sum, s) => sum + planarArea(s.area),0),7);
        expect(checkMultiPolygonInvariants(split.created.area)).toEqual([]);
        // 共通部分の面積で、残りの各片がすべて入っているかを別の演算から確かめる。
        for (const piece of remainder) {
          const cut = intersection(split.created.area, piece.area);
          expect(isOk(cut), `${i}/${index}`).toBe(true);
          if (isOk(cut)) expect(planarArea(cut.result)).toBeCloseTo(planarArea(piece.area),6);
        }
        const overlap = intersection(split.created.area, split.inherited.area);
        expect(isOk(overlap), `${i}/${index}`).toBe(true);
        if (isOk(overlap)) expect(planarArea(overlap.result)).toBe(0);
      });
    }
    console.info({ lines: lines.length, many, choices, refused });
    expect(many).toBeGreaterThan(20);
    expect(choices).toBeGreaterThan(60);
    expect(refused).toEqual([]);
  }, 60_000);

  it.each([0,175,-180])('穴のある谷国を全選択で分け、経度 %i の周でも穴と土地を保つ', shift => {
    const move = (x: number, y: number): Point => [wrapLonDeg(x+shift), y];
    const outer = [[0,0],[10,0],[10,10],[7,10],[7,3],[3,3],[3,10],[0,10]] as const;
    const hole = [[4,1],[6,1],[6,2],[4,2]] as const;
    const { feature, vertices } = country({ points: outer.map(([x,y]) => move(x,y)) },
      { points: hole.map(([x,y]) => move(x,y)), holeOf: 0 });
    const result = prepareSplit(feature, vertices, createOpenKnifeLine([c(...move(-1,5)),c(...move(11,5))])).result!;
    expect(result.pieces).toHaveLength(3);
    result.pieces.forEach((side, i) => {
      const grouped = inheritedSplit(result, i)!;
      expect(grouped).toBeDefined();
      expect(planarArea(grouped.created.area)+planarArea(side.area)).toBeCloseTo(70,6);
      expect(grouped.created.area.flatMap(poly => poly.slice(1)).length + side.area.flatMap(poly => poly.slice(1)).length).toBe(1);
      expect(checkMultiPolygonInvariants(grouped.created.area)).toEqual([]);
    });
  });

  it('離れた細い土地も捨てず、最大の土地を先頭にする', () => {
    const rect = (x: number, width: number): SplitSide => ({ area: [[[c(x,0),c(x+width,0),c(x+width,10),c(x,10)]]] });
    const parts = [rect(30,1),rect(0,0.0000001),rect(10,5)];
    const grouped = inheritedSplit({ pieces: parts, edgeCuts: [] },0)!.created;
    expect(grouped.area).toEqual([parts[2]!.area[0],parts[1]!.area[0]]);
    expect(planarArea(grouped.area)).toBeCloseTo(50.000001,7);
  });

  it('一部が重複する不正な3片は、残りをまとめるときに誤って通さない', () => {
    const square = (x: number): SplitSide => ({ area: [[[c(x,0),c(x+10,0),c(x+10,10),c(x,10)]]] });
    expect(inheritedSplit({ pieces: [square(30),square(0),square(5)], edgeCuts: [] },0)).toBeUndefined();
  });

  it('片の間にある点を含めた途中の頂点は、合併後の外周にも残る', () => {
    const first: SplitSide = { area: [[[c(0,0),c(10,0),c(10,10),c(0,10),c(0,3)]]] };
    const second: SplitSide = { area: [[[c(10,0),c(20,0),c(20,10),c(10,10),c(10,4)]]] };
    const third: SplitSide = { area: [[[c(20,0),c(30,0),c(30,10),c(20,10)]]] };
    const grouped = inheritedSplit({ pieces: [first,second,third], edgeCuts: [] },2)!.created;
    expect(grouped.area).toHaveLength(1);
    const points = grouped.area[0]![0]!;
    expect(points).toContainEqual(c(0,3));
    expect(points).not.toContainEqual(c(10,4));
    expect(planarArea(grouped.area)).toBe(200);
  });
});
