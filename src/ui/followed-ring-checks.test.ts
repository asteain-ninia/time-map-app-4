// 追従で輪が壊れた年の判定。

import { expect, it } from 'vitest';
import { calendar } from './consistency-context';
import { F, Y, hist, leafOf, project, verts } from './fixtures-vanish-shape';
import { FollowedRingChecks } from './followed-ring-checks';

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

it('幅が一周を超えても東西の端の緯度が離れていれば追従を保つ（B991）', () => {
  const feature = leafOf('A', ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  const band = (year: number, east: number, y: number) => ({
    year, features: [feature], vertices: verts([
      ['a', -160, 0], ['b', -50, 0], ['c', 90, 0], ['d', east, y],
      ['e', east, y + 10], ['f', 90, 10], ['g', -50, 10], ['h', -160, 10],
    ]),
  });
  const start = band(1000, 150, 0);
  const before = project([hist('A', [start])]);
  const after = project([hist('A', [start, band(2000, -150, 40), band(3000, -150, 0)])]);
  const checks = new FollowedRingChecks(calendar);
  checks.record(before, after, feature, Y(1000));
  expect(checks.yearsOf(F('A'))).toEqual([Y(3000)]);
});

it('その年に自分で輪の向きを変えてあり、追従では動いていなければ、裏返ったと数えない', () => {
  const at = (year: number, order: string[], lon: number) => ({
    year, features: [leafOf('X', order)], vertices: shapeTo(lon),
  });
  const reversed = [...IDS].reverse();
  const before = project([hist('X', [first, at(2000, reversed, 70)])]);
  const checks = new FollowedRingChecks(calendar);
  checks.record(before, project([hist('X', [first, at(2000, reversed, 71)])]), X, Y(1000));
  expect(checks.yearsOf(F('X'))).toEqual([]);
  // その年の形が追従で裏返れば数える。
  checks.record(before, project([hist('X', [first, at(2000, reversed, -85)])]), X, Y(1000));
  expect(checks.yearsOf(F('X'))).toEqual([Y(2000)]);
});

it('追従した辺が 180 度以上の年だけを覚え、その辺が残る形を断る', () => {
  const edges = new FollowedRingChecks(calendar);
  edges.record(written, followedTo(99), X, Y(1000));
  expect(edges.yearsOf(F('X'))).toEqual([]);
  edges.record(written, followed, X, Y(1000));
  expect(edges.yearsOf(F('X'))).toEqual([Y(2000)]);
  expect(edges.yearsOf(F('N'))).toEqual([]);
  expect(edges.violations(followed)).toHaveLength(1);
  // その年が、長い辺の無い形に替わっていれば通す。
  expect(edges.violations(followedTo(60))).toEqual([]);
});

it('その年の形を書き替えたら、その年の覚えだけを捨てる', () => {
  const edges = new FollowedRingChecks(calendar);
  edges.record(written, followed, X, Y(1000));
  edges.forget(F('X'), Y(1500));
  expect(edges.violations(followed)).toHaveLength(1);
  edges.forget(F('X'), Y(2000));
  expect(edges.violations(followed)).toEqual([]);
});
