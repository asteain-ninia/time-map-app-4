// 国が 1 枚の面に戻る年に無くなる、利用者が直轄領に付けた入力の数え方（B380）。
//
//   npx vitest run src/domain/affiliation/direct-domain-inputs.test.ts

import { describe, expect, it } from 'vitest';

import { aggregate, fid, history, leafTile } from '../deletion/fixtures';
import { createLeafFeature, FEATURE_KIND, type Feature } from '../feature';
import { CAL } from '../persistence/fixtures';
import type { FeatureHistory } from '../persistence/serialize';

import { lostDirectDomainInputs } from './direct-domain-inputs';

type Marks = Partial<Pick<Feature, 'directDomainNamedByUser' | 'directDomainColorByUser' | 'kindLabel' | 'detailDocument' | 'referenceName'>>;
const face = leafTile('P', 0, 0, 20, 10);
const state = leafTile('s', 0, 0, 10, 10, 'P');
const rest = leafTile('d', 10, 0, 10, 10, undefined, [state]);

function domain(marks: Marks): Feature {
  if (rest.feature.kind !== FEATURE_KIND.Leaf) throw new Error('末端地物でない');
  const { id, attributes, color, shape } = rest.feature;
  return createLeafFeature(id, attributes, color, shape, { parentId: fid('P'), directDomain: true, ...marks });
}
/** 900 年に 1 枚の面の国 P。`from` 年から州 s と直轄領 d（`records` は、年と付けた入力）を持つ。 */
function world(from: number, records: readonly (readonly [number, Marks])[]): readonly FeatureHistory[] {
  return [
    history('P', [
      { year: 900, features: [face.feature], vertices: face.vertices },
      { year: from, features: [aggregate('P')], vertices: [] },
    ]),
    history('s', [{ year: from, features: [state.feature], vertices: state.vertices }]),
    history('d', records.map(([year, marks]) => ({ year, features: [domain(marks)], vertices: rest.vertices }))),
  ];
}
const lost = (before: readonly FeatureHistory[], after: readonly FeatureHistory[]) =>
  lostDirectDomainInputs(before, after, CAL).map(({ directDomain, ownerId, intervals, inputs }) => ({
    id: String(directDomain.id), parent: String(ownerId), years: intervals === null ? null : intervals.map((iv) => [iv.start.year, iv.end?.year ?? null]), inputs,
  }));

describe('lostDirectDomainInputs', () => {
  it('利用者の付けた入力だけを、無くなる年と一緒に数える', () => {
    const all: Marks = { directDomainNamedByUser: true, directDomainColorByUser: true, kindLabel: '州', detailDocument: 'メモ', referenceName: '資料' };
    expect(lost(world(1000, [[1000, all]]), world(1200, [[1200, all]]))).toEqual([
      { id: 'd', parent: 'P', years: [[1000, 1200]], inputs: ['name', 'color', 'kindLabel', 'detailDocument', 'referenceName'] },
    ]);
  });

  it('自動の名前と色のままなら、何も数えない', () => {
    expect(lost(world(1000, [[1000, {}]]), world(1200, [[1200, {}]]))).toEqual([]);
  });

  it('途中の年から付けた入力は、その年からだけ数え、同じ入力の続く記録は 1 件にまとめる', () => {
    const named: Marks = { directDomainNamedByUser: true };
    expect(lost(world(1000, [[1000, {}], [1050, named], [1100, named]]), world(1200, [[1200, named]]))).toEqual([
      { id: 'd', parent: 'P', years: [[1050, 1200]], inputs: ['name'] },
    ]);
  });

  it('直轄領が系列ごと無くなり、国が 1 枚の面になるのでない年も失うなら、全部の年の入力を 1 件で言う', () => {
    const before = world(1000, [[1000, { directDomainNamedByUser: true }], [1100, { directDomainNamedByUser: true, kindLabel: '州' }]]);
    const ended = [history('P', [{ year: 900, end: 950, features: [face.feature], vertices: face.vertices }]), before[1]!];
    expect(lost(before, ended)).toEqual([{ id: 'd', parent: 'P', years: null, inputs: ['name', 'kindLabel'] }]);
  });

  it('B912: 系列ごと無くなる直轄領は、名前ごとにその区間を返す。入力の無い年の名前も含める', () => {
    const base = world(1000, [[1000, {}], [1100, { kindLabel: '州' }], [1200, {}]]);
    const names = ['御料地', '王領', '御料地'];
    const d = base[2]!;
    const renamed = history('d', d.series.entries.map((e, i) => ({
      year: e.start.year,
      features: e.anchor.snapshot.features.map((f) => ({ ...f, attributes: { ...f.attributes, name: names[i]! } })),
      vertices: rest.vertices,
    })));
    const before = [base[0]!, base[1]!, renamed];
    const ended = [history('P', [{ year: 900, end: 950, features: [face.feature], vertices: face.vertices }]), base[1]!];
    const found = lostDirectDomainInputs(before, ended, CAL);
    expect(found).toHaveLength(1);
    expect(found[0]!.names!.map((n) => [n.feature.attributes.name, n.intervals.map((iv) => [iv.start.year, iv.end?.year ?? null])])).toEqual([
      ['御料地', [[1000, 1100], [1200, null]]],
      ['王領', [[1100, 1200]]],
    ]);
  });

  it('国が集約地物のまま続く年は数えない', () => {
    const named: Marks = { directDomainNamedByUser: true };
    const before = world(1000, [[1000, named]]);
    const reshaped = before.map((h) => (h.featureId === fid('d') ? history('d', [{ year: 1100, features: [domain(named)], vertices: rest.vertices }]) : h));
    expect(lost(before, reshaped)).toEqual([]);
    expect(lost(before, before)).toEqual([]);
  });
});
