import { fcSeed } from '../test-setup';
import { expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { createAnchor, createAnchorSnapshot } from './anchor';
import { createAnchorEntry, createSeriesResolver, resolveAt, type AnchorEntry, type AnchorSeries, type Resolution } from './anchor-series';
import { asAnchorId } from './ids';
import { richValidProject } from './persistence/fixtures';
import { manifestToProject, parseManifest, PARSE_OUTCOME, serialize } from './persistence';
import { getCalendar, type Calendar } from './time/calendar';
import { compareNormalized, normalize, type Normalized } from './time/normalized';
import { timePointYear, timePointYearMonth, timePointYearMonthDay, type TimePoint } from './time/time-point';
import { createVertexStore } from './vertex';

const calls = vi.hoisted(() => ({ enabled: false, normalizations: 0, comparisons: 0 }));
vi.mock('./time/normalized', async (importActual) => {
  const actual = await importActual<typeof import('./time/normalized')>();
  const norm: typeof actual.normalize = (...args) => {
    if (calls.enabled) calls.normalizations++;
    return actual.normalize(...args);
  };
  const compare: typeof actual.compareNormalized = (...args) => {
    if (calls.enabled) calls.comparisons++;
    return actual.compareNormalized(...args);
  };
  return { ...actual, normalize: norm, compareNormalized: compare };
});

const cal = getCalendar('gregorian');
const y = timePointYear;
const snap = createAnchorSnapshot([], createVertexStore([]));
function entry(id: number, start: TimePoint, end: TimePoint | null = null): AnchorEntry {
  return createAnchorEntry(createAnchor(asAnchorId(`a-${id}`), snap), start, end);
}

// Deliberately independent copy of the pre-B59 rule, including malformed values,
// last equal start, and no fallback when the winning entry has expired.
function linear(s: AnchorSeries, t: Normalized, calendar: Calendar): AnchorEntry | undefined {
  let best: Normalized | null = null;
  let winner: AnchorEntry | undefined;
  for (const e of s.entries) {
    const start = normalize(e.start, calendar);
    if (compareNormalized(start, t) > 0) continue;
    if (best === null || compareNormalized(start, best) >= 0) { best = start; winner = e; }
  }
  if (winner === undefined ||
    (winner.end !== null && compareNormalized(t, normalize(winner.end, calendar)) >= 0)) return undefined;
  return winner;
}
function same(r: Resolution, expected: AnchorEntry | undefined): void {
  if (expected === undefined) expect(r.kind).toBe('absent');
  else {
    expect(r.kind).toBe('present');
    if (r.kind === 'present') expect(r.entry).toBe(expected);
  }
}
function verify(s: AnchorSeries, qs: readonly TimePoint[], calendar = cal): void {
  const precomputed = createSeriesResolver(s, calendar);
  // Run in both orders to cover the first read and repeated reads on the exact array.
  for (const query of [...qs, ...[...qs].reverse()]) {
    const t = normalize(query, calendar);
    const expected = linear(s, t, calendar);
    same(resolveAt(s, query, calendar), expected);
    same(precomputed(t), expected);
  }
}

it('B59: cold and repeated large lookups preserve greatest start / last equal / exclusive end', () => {
  const entries = [
    ...Array.from({ length: 130 }, (_, i) => entry(i, y(i - 130))),
    entry(130, y(0)), entry(131, timePointYearMonth(0, 1)),
    entry(132, timePointYearMonthDay(0, 1, 1), y(1)),
    entry(133, y(5)),
    ...Array.from({ length: 130 }, (_, i) => entry(134 + i, y(i + 10))),
  ];
  const s = { entries };
  verify(s, [y(-131), y(-130), y(-1), y(0), timePointYearMonthDay(0, 2, 29), y(1), y(3), y(5), y(140)]);
  expect(resolveAt(s, y(0), cal)).toEqual({ kind: 'present', entry: entries[132] });
  expect(resolveAt(s, y(1), cal)).toEqual({ kind: 'absent' });
});

it('B59: unsorted input and new immutable array do not inherit a proof', () => {
  const prefix = Array.from({ length: 130 }, (_, i) => entry(i, y(i - 130)));
  const suffix = Array.from({ length: 130 }, (_, i) => entry(133 + i, y(300 + i)));
  const a = entry(130, y(0)), b = entry(131, y(100)), c = entry(132, y(200));
  const sorted = { entries: [...prefix, a, b, c, ...suffix] };
  const raw = { entries: [...prefix, b, a, c, ...suffix] };
  const qs = [y(-150), y(0), y(150), y(201), y(900)];
  verify(sorted, qs);
  verify(raw, qs);
  same(resolveAt(raw, y(150), cal), b);
  verify({ entries: sorted.entries }, qs);
  verify({ entries: [...raw.entries].reverse() }, qs);
});

it('B59: parse and reconstruct the raw out-of-order history as stored', () => {
  const project = richValidProject();
  const source = project.histories.find(h => h.featureId === 'pt-1')!;
  const original = source.series.entries[0]!.anchor.snapshot;
  const starts = [...Array.from({ length: 130 }, (_, i) => i - 130), 100, 0, 200,
    ...Array.from({ length: 130 }, (_, i) => i + 300)];
  const raw = { ...source, series: { entries: starts.map((year, i) =>
    createAnchorEntry(createAnchor(asAnchorId(`persisted-${i}`), original), y(year))) } };
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize({ ...project, histories: [raw] }))));
  expect(parsed.outcome).toBe(PARSE_OUTCOME.Ok);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error('fixture must pass the structural parser');
  const loaded = manifestToProject(parsed.manifest).histories[0]!.series;
  expect(loaded.entries.map(e => e.start.year)).toEqual(starts);
  verify(loaded, [y(-999), y(100), y(150), y(200), y(500)]);
  same(resolveAt(loaded, y(150), cal), loaded.entries[130]);
});

it('B59: order proof is for one exact calendar and also handles nonfinite values as before', () => {
  const january = entry(130, timePointYearMonthDay(0, 1, 31));
  const february = entry(131, timePointYearMonth(0, 2));
  const s = { entries: [
    ...Array.from({ length: 130 }, (_, i) => entry(i, y(i - 130))),
    january, february,
    ...Array.from({ length: 130 }, (_, i) => entry(132 + i, y(i + 1))),
  ] };
  const shorter = { ...cal, commonMonthDays: [20, ...cal.commonMonthDays.slice(1)] };
  const qs = [y(-1), y(0), timePointYearMonthDay(0, 2, 5), y(1), y(Number.NaN)];
  verify(s, qs);
  verify(s, qs, shorter);
  verify(s, qs);
  const raw = { entries: [...s.entries.slice(0, 130), entry(500, y(Number.NaN)), ...s.entries.slice(130)] };
  verify(raw, qs);
});

it('B59: differential property on large ordered/duplicate/unsorted raw series and bounded ends', () => {
  fc.assert(fc.property(
    fc.array(fc.record({ start: fc.integer({ min: -500, max: 500 }), end: fc.option(fc.integer({ min: -500, max: 500 }), { nil: null }) }), { minLength: 128, maxLength: 240 }),
    fc.array(fc.integer({ min: -550, max: 550 }), { minLength: 5, maxLength: 15 }),
    (values, queries) => {
      const entries = values.map((v, i) => entry(i, y(v.start), v.end === null ? null : y(v.end)));
      verify({ entries }, queries.map(y));
      verify({ entries: [...entries].sort((a, b) => a.start.year - b.start.year) }, queries.map(y));
    },
  ), { seed: fcSeed(590029), numRuns: 90 });
});

it('B59: 50000 starts are proven once, then one lookup reads logarithmically many starts', () => {
  const entries = Array.from({ length: 50_000 }, (_, i) => entry(i, y(i)));
  const s = { entries };
  same(resolveAt(s, y(25000), cal), entries[25000]);
  Object.assign(calls, { enabled: true, normalizations: 0, comparisons: 0 });
  try { same(resolveAt({ entries }, y(40000), cal), entries[40000]); }
  finally { calls.enabled = false; }
  expect(calls.normalizations).toBeLessThanOrEqual(20);
  expect(calls.comparisons).toBeLessThanOrEqual(20);
  const precomputed = createSeriesResolver(s, cal);
  const query = normalize(y(49999), cal);
  Object.assign(calls, { enabled: true, normalizations: 0, comparisons: 0 });
  try { same(precomputed(query), entries[49999]); }
  finally { calls.enabled = false; }
  expect(calls.normalizations).toBeLessThanOrEqual(1);
  expect(calls.comparisons).toBeLessThanOrEqual(20);
});

it('B59: 覚えた並びの列は凍り、その場で書き換えると古い答えでなくその場で止まる', () => {
  const entries = Array.from({ length: 130 }, (_, i) => entry(i, y(i)));
  const s = { entries };
  same(resolveAt(s, y(100), cal), entries[100]);
  expect(Object.isFrozen(entries)).toBe(true);
  // 型では readonly だが、型を外して同じ配列を書き換える書き方があっても、キャッシュした並びが
  // 古くなって誤った歴史の錨を返す前に止まる。
  const mutable = entries as AnchorEntry[];
  expect(() => mutable.push(entry(999, y(999)))).toThrow(TypeError);
  expect(() => {
    mutable[0] = entry(998, y(998));
  }).toThrow(TypeError);
  same(resolveAt(s, y(100), cal), entries[100]);
});
