import { describe, expect, it } from 'vitest';

import { aggregate, fid, leafTile } from '../deletion/fixtures';
import { withParentId, type Feature } from '../feature';
import { buildCountryAdjacency, countryColorNodes, createCountryAdjacencyMemo } from './country-adjacency';
import { buildAdjacencyFromLeaves } from './adjacency-from-features';

const child = (id: string, west: number, parent: string | undefined, directDomain = false): Feature => ({
  ...leafTile(id, west, 0, 10, 10, parent).feature,
  ...(directDomain ? { directDomain: true as const } : {}),
});
function sharedWorld() {
  const l = leafTile('L', 0, 0, 10, 10, 'Inner');
  const r = leafTile('R', 10, 0, 10, 10, 'Q', [l]);
  const d = leafTile('D', 0, 10, 10, 10, 'Inner', [l]);
  const marked = leafTile('M', 10, 10, 10, 10, 'Inner', [l, d, r]);
  return [aggregate('P'), aggregate('Q'), aggregate('S'), withParentId(aggregate('Inner'), fid('P')), l.feature, r.feature,
    { ...d.feature, directDomain: true as const }, { ...marked.feature, directDomain: true as const, directDomainColorByUser: true as const }];
}
const edgesOf = (features: readonly Feature[], id: string) => buildCountryAdjacency(features).neighbors.get(fid(id)) ?? [];

describe('B587: 土地の引用を国と同じ上位領域の色に結び付ける', () => {
  it('孫の境界を国の辺にし、同じ上位領域の地物の辺と重複しない。直轄領の手動印は別節点', () => {
    const world = sharedWorld();
    expect(edgesOf(world, 'P')).toEqual([fid('Q')]);
    expect(edgesOf(world, 'Q')).toEqual([fid('P')]);
    expect(edgesOf(world, 'L')).toEqual([fid('Inner'), fid('M')]);
    expect(edgesOf(world, 'Inner')).toEqual([fid('L'), fid('M')]);
    expect(edgesOf(world, 'M')).toEqual([fid('Inner'), fid('L')]);
    expect(countryColorNodes(world).has(fid('D'))).toBe(false);
    expect(countryColorNodes(world).has(fid('M'))).toBe(true);
    expect(buildCountryAdjacency(world).signature).toBe(buildCountryAdjacency([...world].reverse()).signature);
  });

  it('形を動かさず祖先の所属だけを動かすと国の辺が移る。非構造の変更は覚えを使う', () => {
    const before = sharedWorld();
    const after = before.map((f) => f.id === fid('Inner') ? withParentId(f, fid('S')) : f);
    const memo = createCountryAdjacencyMemo();
    const first = memo(before, before).current;
    const changed = memo(before, after);
    expect(changed.previous).toBe(first);
    expect(changed.current.neighbors.get(fid('S'))).toEqual([fid('Q')]);
    expect(changed.current.neighbors.get(fid('P'))).toEqual([]);
    const same = after.map((f) => ({ ...f, attributes: { ...f.attributes, name: 'changed' } }));
    expect(memo(after, same).current).toBe(changed.current);
    expect(memo(same, before).current.signature).toBe(first.signature);
  });

  it('直轄領の手動色の印だけ変わっても、実際の色の節点と辺を組み直す', () => {
    const before = sharedWorld();
    const after = before.map((f) => f.id === fid('D') ? { ...f, directDomainColorByUser: true as const } : f);
    const memo = createCountryAdjacencyMemo();
    const first = memo(before, before).current;
    const changed = memo(before, after);
    expect(changed.previous).toBe(first);
    expect(changed.current.nodes).toContain(fid('D'));
    expect(changed.current.neighbors.get(fid('Inner'))).toEqual([]);
    expect(changed.current.neighbors.get(fid('D'))).toEqual([fid('L'), fid('M')]);
    expect(changed.current.neighbors.get(fid('P'))).toEqual([fid('Q')]);
  });

  it('上位領域が存在しない末端と普通の面は最上位。輪のある所属は国の辺を作らない', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'missing');
    const b = leafTile('B', 10, 0, 10, 10, undefined, [a]);
    expect(edgesOf([a.feature, b.feature], 'A')).toEqual([fid('B')]);
    const cyclic = [
      withParentId(aggregate('P'), fid('Q')), withParentId(aggregate('Q'), fid('P')),
      { ...a.feature, parentId: fid('Q') }, b.feature,
    ];
    expect(edgesOf(cyclic, 'B')).toEqual([]);
  });

  it('普通の面情報だけなら従来のグラフと同じ', () => {
    const a = leafTile('A', 0, 0, 10, 10);
    const b = leafTile('B', 10, 0, 10, 10, undefined, [a]);
    const world = [a.feature, b.feature, child('C', 50, undefined)];
    expect(buildCountryAdjacency(world).signature).toBe(buildAdjacencyFromLeaves(world).signature);
  });
});

describe('B1285: 同じ上位領域の中で隣り合う集約地物も辺にする', () => {
  // W > U > N1・N2、W > V > M。州 a（N1）と b（N2）、b と s（U の州）、a と x（M）が接する。
  function nested() {
    const a = leafTile('a', 0, 0, 10, 10, 'N1');
    const b = leafTile('b', 10, 0, 10, 10, 'N2', [a]);
    const s = leafTile('s', 20, 0, 10, 10, 'U', [b]);
    const x = leafTile('x', -10, 0, 10, 10, 'M', [a]);
    return [
      aggregate('W'), aggregate('U', 'W'), aggregate('V', 'W'), aggregate('N1', 'U'), aggregate('N2', 'U'), aggregate('M', 'V'),
      a.feature, b.feature, s.feature, x.feature,
    ];
  }

  it('どの深さでも、同じ上位領域の中の集約地物・末端地物どうしが隣になる。上位領域が違えば比べない', () => {
    const world = nested();
    expect(edgesOf(world, 'N1')).toEqual([fid('N2')]);
    expect(edgesOf(world, 'N2')).toEqual([fid('N1'), fid('s')]);
    expect(edgesOf(world, 's')).toEqual([fid('N2')]);
    // N1 と M は上位領域が違う。その上の U と V が、W の中で隣になる。
    expect(edgesOf(world, 'M')).toEqual([]);
    expect(edgesOf(world, 'U')).toEqual([fid('V')]);
    expect(edgesOf(world, 'W')).toEqual([]);
    expect([...countryColorNodes(world)].sort()).toEqual(['M', 'N1', 'N2', 'U', 'V', 'W', 'a', 'b', 's', 'x']);
    expect(buildCountryAdjacency(world).signature).toBe(buildCountryAdjacency([...world].reverse()).signature);
  });

  it('上位領域がその年に存在しない集約地物は最上位として比べる', () => {
    const world = nested().filter((f) => f.id !== fid('U'));
    expect(edgesOf(world, 'N1')).toEqual([fid('N2'), fid('W')]);
    expect(edgesOf(world, 'N2')).toEqual([fid('N1'), fid('s')]);
  });

  it('上位領域が輪になっていれば、土地自身の色だけを数える', () => {
    const world = nested().map((f) => f.id === fid('W') ? withParentId(f, fid('U')) : f);
    for (const id of ['N1', 'N2', 'U', 'V', 'W', 'M']) expect(edgesOf(world, id)).toEqual([]);
    // s は U の中の色、接する b は N2 の中の色としてだけ数えるので、隣にならない。
    expect(edgesOf(world, 's')).toEqual([]);
  });
});
