// 集約地物の歴史の錨に終了年を書いて途切れを作ると、その歴史の錨の続き（下位領域の一覧を揃えるためにアプリが割った、
// その地物が一度も存在しない年の歴史の錨）も一緒に終わる。残すと、下位領域の終了年を消したときに、利用者が終わらせた
// 集約地物がその年からまた存在する。
//
//   npx vitest run src/domain/affiliation/interval-edit.written-end.test.ts

import { describe, expect, it } from 'vitest';

import { setEnd, type AnchorSeries } from '../anchor-series';
import { withName } from '../attributes';
import { aggregate, fid, history, leafTile, type EntrySpec } from '../deletion/fixtures';
import { FEATURE_KIND, type Feature } from '../feature';
import { existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import { editFeatureInterval } from './interval-edit';
import { endRunAt } from './series-intervals';

const calendar = getCalendar('gregorian');
const y = timePointYear;

type Spec = Omit<EntrySpec, 'year' | 'end'>;
const agg = (id: string, kids: readonly string[], parent?: string): Spec => ({ features: [aggregate(id, kids, parent)], vertices: [] });
const leaf = (id: string, x: number, parent: string): Spec => {
  const t = leafTile(id, x, 0, 8, 8, parent);
  return { features: [t.feature], vertices: t.vertices };
};
const renamed = (feature: Feature, name: string): Feature => ({ ...feature, attributes: withName(feature.attributes, name) });

function anchorAt(histories: readonly FeatureHistory[], id: string, year: number) {
  const entry = histories.find((h) => h.featureId === fid(id))?.series.entries.find((e) => e.start.year === year);
  if (entry === undefined) throw new Error(`${id} に ${String(year)} 年の歴史の錨が無い`);
  return entry.anchor.id;
}

function edit(histories: readonly FeatureHistory[], id: string, op: (series: AnchorSeries) => ReturnType<typeof setEnd>): readonly FeatureHistory[] {
  const result = editFeatureInterval(histories, fid(id), op, calendar);
  if (!result.ok) throw new Error(`断られた: ${JSON.stringify(result.reason)}`);
  return result.histories;
}
/** 地物 `id` の、`anchorYear` 年に始まる歴史の錨に終了年 `end` を書く（null は消す）。 */
const writeEnd = (histories: readonly FeatureHistory[], id: string, anchorYear: number, end: number | null): readonly FeatureHistory[] =>
  edit(histories, id, (s) => setEnd(s, anchorAt(histories, id, anchorYear), end === null ? null : y(end), calendar));
/** 地物 `id` を `at` 年で終わらせる（［○年で終了する］）。 */
const endHere = (histories: readonly FeatureHistory[], id: string, anchorYear: number, at: number): readonly FeatureHistory[] =>
  edit(histories, id, (s) => endRunAt(s, fid(id), anchorAt(histories, id, anchorYear), y(at), calendar));

/** 地物 `id` の記録: 歴史の錨ごとの「始まりの年→終わりの年 種類{下位領域}」。 */
function recordsOf(histories: readonly FeatureHistory[], id: string): string[] {
  return (histories.find((h) => h.featureId === fid(id))?.series.entries ?? []).map((e) => {
    const self = e.anchor.snapshot.features.find((f) => f.id === fid(id));
    const body = self === undefined ? '空' : self.kind === FEATURE_KIND.Aggregate ? `{${[...self.childIds].sort().join(',')}}` : String(self.kind);
    return `${String(e.start.year)}→${e.end === null ? '' : String(e.end.year)} ${body}`;
  });
}

/** 地物 `id` が存在する区間（「始まりの年-終わりの年」）。 */
function existsIn(histories: readonly FeatureHistory[], id: string): string[] {
  return existenceIntervals(existenceIndexOf(histories, calendar), fid(id)).map(
    (iv) => `${String(iv.start.year)}-${iv.end === null ? '' : String(iv.end.year)}`,
  );
}

/** 連合 U ＞ 国 P ＞ 州 c。どれも 1000 年から。 */
const nested = (): readonly FeatureHistory[] => [
  history('c', [{ year: 1000, ...leaf('c', 0, 'P') }]),
  history('P', [{ year: 1000, ...agg('P', ['c'], 'U') }]),
  history('U', [{ year: 1000, ...agg('U', ['P']) }]),
];

describe('集約地物の歴史の錨に終了年を書いて途切れを作る', () => {
  it('州を終わらせた後に国の最初の歴史の錨へ終了年を書くと、州の終了年を消しても国と連合は戻らない', () => {
    const cEnded = endHere(nested(), 'c', 1000, 1200);
    // 州が終わった年に、国に下位領域の一覧だけが違う歴史の錨ができている。
    expect(recordsOf(cEnded, 'P')).toEqual(['1000→ {c}', '1200→ {}']);
    const pEnded = writeEnd(cEnded, 'P', 1000, 1100);
    expect(recordsOf(pEnded, 'P')).toEqual(['1000→1100 {c}']);
    expect(existsIn(pEnded, 'P')).toEqual(['1000-1100']);
    expect(existsIn(pEnded, 'U')).toEqual(['1000-1100']);
    const cBack = writeEnd(pEnded, 'c', 1000, null);
    expect(existsIn(cBack, 'c')).toEqual(['1000-']);
    expect(existsIn(cBack, 'P')).toEqual(['1000-1100']);
    expect(existsIn(cBack, 'U')).toEqual(['1000-1100']);
  });

  it('続きの歴史の錨が何本あっても、その地物が存在しない年のものは全部一緒に終わる', () => {
    const start: readonly FeatureHistory[] = [
      history('c', [{ year: 1000, end: 1200, ...leaf('c', 0, 'P') }]),
      history('P', [{ year: 1000, ...agg('P', ['c']) }, { year: 1200, ...agg('P', []) }, { year: 1300, ...agg('P', []) }]),
    ];
    const after = writeEnd(start, 'P', 1000, 1100);
    expect(recordsOf(after, 'P')).toEqual(['1000→1100 {c}']);
  });

  it('続きの中に利用者が中身を変えた歴史の錨があれば、そこからは残す', () => {
    const empty = aggregate('P', []);
    const start: readonly FeatureHistory[] = [
      history('c', [{ year: 1000, end: 1200, ...leaf('c', 0, 'P') }]),
      history('P', [
        { year: 1000, ...agg('P', ['c']) },
        { year: 1200, features: [empty], vertices: [] },
        { year: 1300, features: [renamed(empty, '改名した国')], vertices: [] },
      ]),
    ];
    const after = writeEnd(start, 'P', 1000, 1100);
    expect(recordsOf(after, 'P')).toEqual(['1000→1100 {c}', '1300→ {}']);
  });

  it('続きの歴史の錨の年にその地物が存在するなら残す（途切れの後にまた存在する）', () => {
    const start: readonly FeatureHistory[] = [
      history('c', [{ year: 1000, end: 1200, ...leaf('c', 0, 'P') }]),
      history('c2', [{ year: 1000, ...leaf('c2', 40, 'P') }]),
      history('P', [{ year: 1000, ...agg('P', ['c', 'c2']) }, { year: 1200, ...agg('P', ['c2']) }]),
    ];
    const after = writeEnd(start, 'P', 1000, 1100);
    expect(recordsOf(after, 'P')).toEqual(['1000→1100 {c,c2}', '1200→ {c2}']);
    expect(existsIn(after, 'P')).toEqual(['1000-1100', '1200-']);
  });

  it('次の歴史の錨の始まりと同じ年を書いても途切れはできないので、何も終わらせない', () => {
    const cEnded = endHere(nested(), 'c', 1000, 1200);
    const after = writeEnd(cEnded, 'P', 1000, 1200);
    expect(recordsOf(after, 'P').map((r) => r.replace('→1200 ', '→ '))).toEqual(['1000→ {c}', '1200→ {}']);
    const cBack = writeEnd(after, 'c', 1000, null);
    expect(existsIn(cBack, 'P')).toEqual(['1000-']);
  });

  it('続きの歴史の錨に終了年を書いて、その後ろの続きとのあいだに途切れを作るときも同じ', () => {
    const start: readonly FeatureHistory[] = [
      history('c', [{ year: 1000, end: 1200, ...leaf('c', 0, 'P') }]),
      history('P', [{ year: 1000, ...agg('P', ['c']) }, { year: 1200, ...agg('P', []) }, { year: 1300, ...agg('P', []) }]),
    ];
    // 1200 年の歴史の錨に終了年 1250 を書く。1200〜1250 年は 1 枚の面として続く（B74）。1300 年の続きは一緒に終わる。
    const after = writeEnd(start, 'P', 1200, 1250);
    expect(recordsOf(after, 'P')).toEqual(['1000→ {c}', '1200→1250 leaf']);
  });
});
