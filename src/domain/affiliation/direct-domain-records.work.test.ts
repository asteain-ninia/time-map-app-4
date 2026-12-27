import { expect, it } from 'vitest';

import { aggregate, fid, history, leafTile } from '../deletion/fixtures';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import { cutDirectDomainsOf, cutDirectDomainWithin, cutDormantDirectDomainRecords } from './direct-domain-records';

const calendar = getCalendar('gregorian');
const parent = fid('p');
const cuts = [{ start: timePointYear(20), end: timePointYear(30) }];

function records() {
  const p = history('p', [{ year: 10, features: [aggregate('p')], vertices: [] }]);
  const children = Array.from({ length: 200 }, (_, i) => {
    const id = String(i);
    const { feature, vertices } = leafTile(id, 0, 0, 1, 1, 'p');
    const face = i === 99 ? { ...feature, directDomain: true as const } : feature;
    return history(id, [{ year: 0, features: [face], vertices }]);
  });
  return [p, ...children];
}

for (const mode of ['削除', '結合']) {
  it(`${mode}で直轄領を切るとき、地物ごとに系列の頭へ戻らない`, () => {
    const input = records();
    let reads = 0;
    const measured = input.map((h) => ({
      get featureId() { reads += 1; return h.featureId; },
      series: h.series,
    }));
    const result = mode === '削除'
      ? cutDormantDirectDomainRecords(input, measured, parent, calendar)
      : cutDirectDomainsOf(measured, parent, cuts, calendar);
    const work = reads;
    // 系列ごとに指定して切った結果と、記録の順を含めて照合する。
    let expected: readonly (typeof input)[number][] = input;
    for (const { featureId } of input) {
      if (featureId === parent) continue;
      expected = mode === '削除'
        ? cutDormantDirectDomainRecords(input, expected, parent, calendar, featureId)
        : cutDirectDomainWithin(expected, featureId, parent, cuts, calendar);
    }
    expect(expected).not.toBe(input);
    expect(result).toEqual(expected);
    expect(work).toBeLessThan(10 * input.length);
  });
}

it('同じ持ち主の系列が 2 本ある壊れた記録では、2 本目の番でも先の系列を見て決める', () => {
  // どちらも上位領域が始まる前にだけ存在する。先の系列だけを見れば、ほかの年には存在しないので
  // 切らない。
  const p = history('p', [{ year: 10, features: [aggregate('p')], vertices: [] }]);
  const { feature, vertices } = leafTile('d', 0, 0, 1, 1, 'p');
  const written = { features: [{ ...feature, directDomain: true as const }], vertices, end: 5 };
  const input = [p, history('d', [{ ...written, year: 0 }]), history('d', [{ ...written, year: 3 }])];
  expect(cutDormantDirectDomainRecords(input, input, parent, calendar)).toBe(input);
});
