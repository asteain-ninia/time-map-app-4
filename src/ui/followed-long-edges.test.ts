// 追従で長い辺ができた輪の覚え（B626）。試しの削りの覚えは、採ったときだけ残る。

import { expect, it } from 'vitest';
import { calendar } from './consistency-context';
import { F, Y, hist, leafOf, project, verts } from './fixtures-vanish-shape';
import { FollowedLongEdges } from './followed-long-edges';

const IDS = ['x0', 'k0', 'k3', 'x3'];
const shapeTo = (lon: number) => verts([['x0', -80, 0], ['k0', lon, 0], ['k3', lon, 10], ['x3', -80, 10]]);
const X = leafOf('X', IDS);
const first = { year: 1000, features: [X], vertices: shapeTo(70) };
const written = project([hist('X', [first])]);
/** 2000 年に、k0・k3 が `lon` 度へ移った形を足した根。1000 年の錨は `written` と同じ物。 */
const followedTo = (lon: number) => {
  const entries = hist('X', [{ year: 2000, features: [X], vertices: shapeTo(lon) }]).series.entries;
  return project([{ featureId: F('X'), series: { entries: [...written.histories[0]!.series.entries, ...entries] } }]);
};
const followed = followedTo(140);

it('追従した辺が 180 度以上の年だけを覚え、その辺が残る形を断る', () => {
  const edges = new FollowedLongEdges(calendar);
  edges.record(written, followedTo(99), X, Y(1000));
  expect(edges.violations(followedTo(99))).toEqual([]);
  edges.record(written, followed, X, Y(1000));
  expect(edges.remainsAt(followed, F('X'), Y(2000))).toBe(true);
  expect(edges.violations(followed)).toHaveLength(1);
  // その年が、長い辺の無い形に替わっていれば通す。
  expect(edges.violations(followedTo(60))).toEqual([]);
});

it('試しの覚えは、採ったときだけ残る', () => {
  const edges = new FollowedLongEdges(calendar);
  const tried = edges.fork();
  tried.record(written, followed, X, Y(1000));
  expect(edges.violations(followed)).toEqual([]);
  edges.adopt(tried);
  expect(edges.violations(followed)).toHaveLength(1);
});

it('その年の形を書き替えたら、その年の覚えだけを捨てる', () => {
  const edges = new FollowedLongEdges(calendar);
  edges.record(written, followed, X, Y(1000));
  edges.forget(F('X'), Y(1500));
  expect(edges.violations(followed)).toHaveLength(1);
  edges.forget(F('X'), Y(2000));
  expect(edges.violations(followed)).toEqual([]);
});
