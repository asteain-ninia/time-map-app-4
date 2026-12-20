import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { insertBoundaryVertices } from './insert-boundary-vertices';

const c = createCoordinate;
const square = [c(0, 0), c(10, 0), c(10, 10), c(0, 10)];
/** 辺 a→b の上の、始点から `t`（0〜1）の点を、始点からの近さつきで返す。 */
const along = (a: WorldCoordinate, b: WorldCoordinate, t: number) => ({
  coordinate: c(a.lon + (b.lon - a.lon) * t, a.lat + (b.lat - a.lat) * t),
  parameter: t,
});

describe('insertBoundaryVertices（輪の辺へ頂点を挿す）', () => {
  it('どの辺にも候補が無ければ、元の輪そのものを返す', () => {
    expect(insertBoundaryVertices(square, () => [])).toBe(square);
    const empty: WorldCoordinate[] = [];
    expect(insertBoundaryVertices(empty, () => [])).toBe(empty);
  });

  it('辺ごとに、始点・終点（最後の辺は先頭へ戻る）・辺の番号を渡す', () => {
    const seen: [WorldCoordinate, WorldCoordinate, number][] = [];
    insertBoundaryVertices(square, (a, b, i) => {
      seen.push([a, b, i]);
      return [];
    });
    expect(seen).toEqual([
      [square[0], square[1], 0],
      [square[1], square[2], 1],
      [square[2], square[3], 2],
      [square[3], square[0], 3],
    ]);
  });

  it('候補は辺の始点の後ろへ、始点からの近さの順に入る（渡した順によらない）', () => {
    const out = insertBoundaryVertices(square, (a, b, i) =>
      i === 1 ? [along(a, b, 0.75), along(a, b, 0.25), along(a, b, 0.5)] : [],
    );
    expect(out).toEqual([c(0, 0), c(10, 0), c(10, 2.5), c(10, 5), c(10, 7.5), c(10, 10), c(0, 10)]);
    expect(square).toHaveLength(4);
  });

  it('先頭の辺・輪を閉じる辺・候補が 1 点の辺にも入り、ほかの頂点は動かない', () => {
    const out = insertBoundaryVertices(square, (a, b, i) => {
      if (i === 0) return [along(a, b, 0.5)];
      if (i === 3) return [along(a, b, 0.6), along(a, b, 0.2)];
      return [];
    });
    expect(out).toEqual([c(0, 0), c(5, 0), c(10, 0), c(10, 10), c(0, 10), c(0, 8), c(0, 4)]);
  });

  it('渡した候補の配列を並べ替えない', () => {
    const hits = [along(square[0]!, square[1]!, 0.9), along(square[0]!, square[1]!, 0.1)];
    insertBoundaryVertices(square, (_a, _b, i) => (i === 0 ? hits : []));
    expect(hits.map((h) => h.parameter)).toEqual([0.9, 0.1]);
  });
});
