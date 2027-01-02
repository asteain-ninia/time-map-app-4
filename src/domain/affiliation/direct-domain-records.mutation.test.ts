// direct-domain-records.ts の変異検査で残ったケースを固定するテスト。直轄領の区間の読み取り・
// 印外し・切り取り・存在しなかった年の掃除・丸ごと削除する処理を、公開関数から直接確認する。

import { expect, it } from 'vitest';

import { resolveAt } from '../anchor-series';
import { aggregate, fid, history, leafTile } from '../deletion/fixtures';
import type { Feature } from '../feature';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import {
  cutDirectDomainWithin,
  cutDormantDirectDomainRecords,
  cutDormantRecordsOfMoved,
  directDomainIntervalsOf,
  dropDirectDomainRecordsOf,
  releaseDirectDomainWithin,
} from './direct-domain-records';

const calendar = getCalendar('gregorian');
const parent = fid('p');

function marked(id: string, parentId = 'p'): { feature: Feature; vertices: ReturnType<typeof leafTile>['vertices'] } {
  const { feature, vertices } = leafTile(id, 0, 0, 1, 1, parentId);
  return { feature: { ...feature, directDomain: true as const }, vertices };
}

function plain(id: string, parentId?: string) {
  return leafTile(id, 2, 0, 1, 1, parentId);
}

function years(intervals: readonly { start: { year: number }; end: { year: number } | null }[]) {
  return intervals.map((i) => [i.start.year, i.end?.year ?? null]);
}

function featureAt(histories: readonly FeatureHistory[], id: string, year: number): Feature | undefined {
  const own = histories.find((h) => h.featureId === fid(id));
  if (own === undefined) return undefined;
  const r = resolveAt(own.series, timePointYear(year), calendar);
  return r.kind === 'present' ? r.entry.anchor.snapshot.features.find((f) => f.id === fid(id)) : undefined;
}

it('直轄領の区間は、ほかの地物と並ぶ錨でも読み、隣り合う区間はつなぎ、空の区間は数えない', () => {
  const d = marked('d');
  const x = plain('x', 'p');
  const histories = [
    history('d', [
      { year: 0, end: 10, features: [d.feature, x.feature], vertices: [...d.vertices, ...x.vertices] },
      { year: 10, end: 20, features: [d.feature], vertices: d.vertices },
    ]),
  ];
  expect(years(directDomainIntervalsOf(histories, fid('d'), parent, calendar))).toEqual([[0, 20]]);
  expect(directDomainIntervalsOf(histories, fid('unknown'), parent, calendar)).toEqual([]);

  const empty = [history('d', [{ year: 5, end: 5, features: [d.feature], vertices: d.vertices }])];
  expect(directDomainIntervalsOf(empty, fid('d'), parent, calendar)).toEqual([]);
});

it('印外しは区間の中の対象だけを最上位にし、区間の外とほかの地物は触らない', () => {
  const d = marked('d');
  const x = plain('x', 'p');
  const histories = [
    history('d', [
      { year: 0, end: 20, features: [d.feature, x.feature], vertices: [...d.vertices, ...x.vertices] },
    ]),
    history('x', [{ year: 0, features: [x.feature], vertices: x.vertices }]),
  ];
  const result = releaseDirectDomainWithin(histories, fid('d'), [{ start: timePointYear(0), end: timePointYear(10) }], calendar);
  const released = featureAt(result, 'd', 5);
  expect(released).toBeDefined();
  expect(released?.parentId).toBeUndefined();
  expect(released?.directDomain).toBeUndefined();
  expect(featureAt(result, 'd', 15)?.directDomain).toBe(true);
  expect(featureAt(result, 'd', 15)?.parentId).toBe(parent);
  // 同じ錨に並ぶほかの地物の所属は外れない。
  const own = result[0];
  const first = own?.series.entries[0];
  expect(first?.anchor.snapshot.features.find((f) => f.id === fid('x'))?.parentId).toBe(parent);
  expect(result[1]).toBe(histories[1]);
});

it('印外しは、対象が居ない・区間が空・対象に印が無いときは記録をそのまま返す', () => {
  const d = plain('d', 'p');
  const other = marked('x');
  const histories = [
    history('d', [{ year: 0, features: [d.feature, other.feature], vertices: [...d.vertices, ...other.vertices] }]),
  ];
  const within = [{ start: timePointYear(0), end: timePointYear(10) }];
  expect(releaseDirectDomainWithin(histories, fid('unknown'), within, calendar)).toBe(histories);
  expect(releaseDirectDomainWithin(histories, fid('d'), [], calendar)).toBe(histories);
  // ほかの地物に印があっても、印の無い対象の所属は外れない。
  expect(releaseDirectDomainWithin(histories, fid('d'), within, calendar)).toBe(histories);
});

it('直轄領の切り取りは、指定区間だけを切り、ほかの記録は触らない', () => {
  const d = marked('d');
  const x = plain('x');
  const histories = [
    history('d', [{ year: 0, end: 20, features: [d.feature], vertices: d.vertices }]),
    history('x', [{ year: 0, features: [x.feature], vertices: x.vertices }]),
  ];
  const result = cutDirectDomainWithin(histories, fid('d'), parent, [{ start: timePointYear(5), end: timePointYear(10) }], calendar);
  expect(years(directDomainIntervalsOf(result, fid('d'), parent, calendar))).toEqual([[0, 5], [10, 20]]);
  expect(result[1]).toBe(histories[1]);
  // 切る所が無ければ記録をそのまま返す。
  expect(cutDirectDomainWithin(histories, fid('d'), parent, [{ start: timePointYear(30), end: timePointYear(40) }], calendar)).toBe(histories);
});

it('存在しなかった年の記録は、ほかの年に居る証拠があれば切り、only の指定外は触らない', () => {
  const p = history('p', [{ year: 10, features: [aggregate('p')], vertices: [] }]);
  const make = (id: string) => {
    const m = marked(id);
    const o = plain(id, 'p');
    return history(id, [
      { year: 0, end: 5, features: [m.feature], vertices: m.vertices },
      { year: 20, end: 30, features: [o.feature], vertices: o.vertices },
    ]);
  };
  const histories = [p, make('d'), make('e')];
  const result = cutDormantDirectDomainRecords([p], histories, parent, calendar, fid('d'));
  expect(directDomainIntervalsOf(result, fid('d'), parent, calendar)).toEqual([]);
  expect(featureAt(result, 'd', 25)).toBeDefined();
  expect(years(directDomainIntervalsOf(result, fid('e'), parent, calendar))).toEqual([[0, 5]]);
});

it('存在しなかった年の記録は、確定の前の記録に居た証拠だけでも切る', () => {
  const p = history('p', [{ year: 10, features: [aggregate('p')], vertices: [] }]);
  const m = marked('d');
  const o = plain('d', 'p');
  const before = [p, history('d', [{ year: 20, end: 30, features: [o.feature], vertices: o.vertices }])];
  const after = [p, history('d', [{ year: 0, end: 5, features: [m.feature], vertices: m.vertices }])];
  const result = cutDormantDirectDomainRecords(before, after, parent, calendar);
  expect(result.map((h) => h.featureId)).toEqual([parent]);
});

it('移る直轄領の存在しなかった年の記録を切り、居ない地物と居ない年はそのまま返す', () => {
  const p = history('p', [{ year: 10, features: [aggregate('p')], vertices: [] }]);
  const d = marked('d');
  const x = plain('x', 'p');
  const histories = [
    p,
    history('d', [{ year: 0, end: 20, features: [x.feature, d.feature], vertices: [...x.vertices, ...d.vertices] }]),
  ];
  const result = cutDormantRecordsOfMoved(histories, [fid('unknown'), fid('d')], timePointYear(12), calendar);
  expect(years(directDomainIntervalsOf(result, fid('d'), parent, calendar))).toEqual([[10, 20]]);
  expect(cutDormantRecordsOfMoved(histories, [fid('d')], timePointYear(-5), calendar)).toBe(histories);
});

it('移さない直轄領の、存在しなかった年の記録は切らない', () => {
  const p = history('p', [{ year: 10, features: [aggregate('p')], vertices: [] }]);
  const domain = (id: string) => history(id, [{ year: 0, features: [marked(id).feature], vertices: marked(id).vertices }]);
  const histories = [p, domain('d'), domain('e')];
  const result = cutDormantRecordsOfMoved(histories, [fid('d')], timePointYear(12), calendar);
  expect(years(directDomainIntervalsOf(result, fid('d'), parent, calendar))).toEqual([[10, null]]);
  expect(result[2]).toBe(histories[2]);
});

it('その年に直轄領でない地物は、前の年の直轄領の記録を切らない', () => {
  const p = history('p', [{ year: 10, features: [aggregate('p')], vertices: [] }]);
  const m = marked('d');
  const o = plain('d', 'p');
  const histories = [
    p,
    history('d', [
      { year: 0, end: 5, features: [m.feature], vertices: m.vertices },
      { year: 10, end: 20, features: [o.feature], vertices: o.vertices },
    ]),
  ];
  expect(cutDormantRecordsOfMoved(histories, [fid('d')], timePointYear(12), calendar)).toBe(histories);
});

it('上位領域が丸ごと無くなるとき、直轄領の記録だけを落とし、残る記録と無関係な記録は残す', () => {
  const m = marked('d');
  const o = plain('d');
  const x = plain('x');
  const histories = [
    history('d', [
      { year: 0, end: 10, features: [m.feature], vertices: m.vertices },
      { year: 10, end: 20, features: [o.feature], vertices: o.vertices },
    ]),
    // 持ち主が記載されていない系列（ほかの地物だけが書かれた壊れた記録）も、切るものがなければ
    // 残す。
    history('g', [{ year: 0, features: [x.feature], vertices: x.vertices }]),
  ];
  const result = dropDirectDomainRecordsOf([], histories, parent, calendar);
  expect(result.map((h) => h.featureId)).toEqual([fid('d'), fid('g')]);
  expect(directDomainIntervalsOf(result, fid('d'), parent, calendar)).toEqual([]);
  expect(featureAt(result, 'd', 15)).toBeDefined();
  expect(result[1]).toBe(histories[1]);

  const onlyMarked = [history('d', [{ year: 0, end: 10, features: [m.feature], vertices: m.vertices }])];
  expect(dropDirectDomainRecordsOf([], onlyMarked, parent, calendar)).toEqual([]);
});
