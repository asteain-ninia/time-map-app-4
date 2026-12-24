// 分断線の辺が経度 180 度以上を渡るとき、短い向きへつなぎ直して、描いていない側を切らないこと（B542）。
// 日付変更線をまたぐ狭い面を［0度中心］の地図の左右の端に分けて打った分断線は、今までどおり切れる。
import { describe, expect, it } from 'vitest';

import type { LeafFeature } from '../feature';
import { coord, leaf, store, territory } from '../ring-edit/fixtures';
import type { VertexStore } from '../vertex';
import { createClosedKnifeLine, createOpenKnifeLine } from './knife-line';
import { checkSplittable, SPLIT_CHECK_STATUS, SPLIT_REJECT, type SplitCheckResult } from './split-geometry';

type Point = readonly [number, number];
interface Target {
  readonly feature: LeafFeature;
  readonly vertices: VertexStore;
}
const at = (points: readonly Point[]) => points.map(([lon, lat]) => coord(lon, lat));
const open = (t: Target, line: readonly Point[]): SplitCheckResult =>
  checkSplittable(t.feature, t.vertices, createOpenKnifeLine(at(line)));
const closed = (t: Target, line: readonly Point[]): SplitCheckResult =>
  checkSplittable(t.feature, t.vertices, createClosedKnifeLine(at(line)));
const splitAtMapEdges = (points: readonly Point[]): readonly Point[] =>
  points.map(([lon, lat]) => [lon > 180 ? lon - 360 : lon, lat]);

/** 経度 162〜466 度に広がる面。 */
const wideLeaf = (): Target => ({
  vertices: store(
    ['a', 162, -20], ['b', -98, -20], ['c', 2, -20], ['d', 106, -20],
    ['e', 106, 20], ['f', 2, 20], ['g', -98, 20], ['h', 162, 20],
  ),
  feature: leaf('F', [territory('T', ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])]),
});
/** 世界をほぼ一周する面（-179〜179 度）。 */
const beltLeaf = (): Target => ({
  vertices: store(
    ['a', -179, -20], ['b', -60, -20], ['c', 60, -20], ['d', 179, -20],
    ['e', 179, 20], ['f', 60, 20], ['g', -60, 20], ['h', -179, 20],
  ),
  feature: leaf('F', [territory('T', ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])]),
});
const boxLeaf = (west: number, east: number): Target => ({
  vertices: store(['a', west, -20], ['b', east, -20], ['c', east, 20], ['d', west, 20]),
  feature: leaf('F', [territory('T', ['a', 'b', 'c', 'd'])]),
});

const LONG_EDGE = { status: SPLIT_CHECK_STATUS.NotSplittable, reason: SPLIT_REJECT.LongEdge };

describe('分断線の辺が世界を半周以上する分割', () => {
  it.each<[string, () => SplitCheckResult]>([
    ['広い面・閉じた線', () => closed(wideLeaf(), [[291, 3], [79, 3], [79, 15], [291, 15]])],
    ['広い面・開いた線（東へ引いた辺を西へ読むと、描いていない 162〜290 度が切れる）', () => open(wideLeaf(), [[290, 30], [290, 0], [475, 0]])],
    ['狭い面・面を横に貫いて世界を半周する開いた線', () => open(boxLeaf(0, 20), [[-100, 0], [100, 0]])],
    ['世界をほぼ一周する面・面の中に収まる閉じた線', () => closed(beltLeaf(), [[-100, -5], [100, -5], [100, 5], [-100, 5]])],
  ])('描いていない側を切らずに断る: %s', (_name, check) => {
    expect(check()).toMatchObject(LONG_EDGE);
  });

  it.each<[string, (line: readonly Point[]) => SplitCheckResult, readonly Point[]]>([
    ['開いた線で横に切る', (l) => open(boxLeaf(170, -170), l), [[165, 0], [195, 0]]],
    ['開いた線で斜めに切る', (l) => open(boxLeaf(170, -170), l), [[165, -3], [178, 4], [195, 2]]],
    ['面の中を閉じた線で切り抜く', (l) => closed(boxLeaf(170, -170), l), [[176, -5], [184, -5], [184, 5], [176, 5]]],
    ['縁に接する閉じた線で切り抜く', (l) => closed(boxLeaf(170, -170), l), [[170, -5], [184, -5], [184, 5], [170, 5]]],
  ])('日付変更線をまたぐ狭い面は、左右の端に分けて打っても続けて打ったときと同じに切れる: %s', (_name, check, line) => {
    const split = check(splitAtMapEdges(line));
    expect(split.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    expect(split).toEqual(check(line));
  });

  it('広い面でも、途中に点を打てば描いたとおりに切れる', () => {
    const result = open(wideLeaf(), [[290, 30], [290, 0], [380, 0], [475, 0]]);
    expect(result.status).toBe(SPLIT_CHECK_STATUS.Splittable);
  });

  describe('離れた島を持つ、日付変更線をまたぐ狭い国', () => {
    const MAINLAND: readonly Point[] = [[170, -20], [-170, -20], [-170, 20], [170, 20]];
    const box = (west: number, east: number, south: number, north: number): readonly Point[] =>
      [[west, south], [east, south], [east, north], [west, north]];
    const NORTH_ISLAND = box(-10, -2, 40, 50);
    const country = (...pieces: readonly (readonly Point[])[]): Target => ({
      vertices: store(...pieces.flatMap((p, i) => p.map(([lon, lat], j): [string, number, number] => [`${i}-${j}`, lon, lat]))),
      feature: leaf('F', pieces.map((p, i) => territory(`T${i}`, p.map((_, j) => `${i}-${j}`)))),
    });

    describe.each<[string, Target]>([
      ['本土が先', country(MAINLAND, NORTH_ISLAND)],
      ['島が先', country(box(2, 10, 40, 50), MAINLAND)],
    ])('%s', (_order, target) => {
      it.each<[string, (line: readonly Point[]) => SplitCheckResult, readonly Point[]]>([
        ['本土の中に閉じた線', (l) => closed(target, l), [[176, -5], [184, -5], [184, 5], [176, 5]]],
        ['本土の縁をまたぐ閉じた線', (l) => closed(target, l), [[176, -5], [184, -5], [184, 30], [176, 30]]],
        ['中に 2 点打って横に貫く線', (l) => open(target, l), [[165, 0], [175, 3], [185, 3], [195, 0]]],
      ])('左右の端に分けて打っても続けて打ったときと同じに切れる: %s', (_name, check, line) => {
        const split = check(splitAtMapEdges(line));
        expect(split.status).toBe(SPLIT_CHECK_STATUS.Splittable);
        expect(split).toEqual(check(line));
      });
    });

    const LINE = splitAtMapEdges([[176, -5], [184, -5], [184, 5], [176, 5]]);
    it.each<[string, () => SplitCheckResult]>([
      ['描いたとおりの辺が島を通る', () => closed(country(MAINLAND, box(-10, -2, -8, 0)), LINE)],
      ['世界を一周して閉じる線', () => closed(country(MAINLAND, NORTH_ISLAND), [[176, -5], [184, -5], [260, -8], [360, -8], [460, -8], [535, 5]])],
      ['描いたとおりの範囲が島を丸ごと囲む', () => closed(country(MAINLAND, box(-10, -2, -3, 3)), LINE)],
      ['本土の中から、180 度以上離れた別の片の中へ引いた線', () => open(country(box(0, 20, -20, 20), box(195, 205, -20, 20)), [[10, 30], [10, 0], [200, 0], [200, 30]])],
      ['本土の中から、面の外の遠くへ引いた線', () => open(country(box(0, 20, -20, 20), box(100, 110, 40, 50), box(200, 210, 40, 50)), [[10, 30], [10, 0], [200, 0]])],
    ])('描いていない側を切らずに断る: %s', (_name, check) => {
      expect(check()).toMatchObject(LONG_EDGE);
    });
  });
});
