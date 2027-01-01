import { fcSeed } from '../../test-setup';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, type AnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { createAggregateFeature, createPointFeature, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asVertexId } from '../ids';
import { POINT_ICON, POINT_SIZE, pointAppearanceFields } from '../point-appearance';
import { getCalendar, type Calendar } from '../time/calendar';
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';
import { carriedAttributesOf, nextDivergingEntry, type CarriedAttributes } from './carry-forward';

const cal = getCalendar('gregorian');
const fid = asFeatureId('f');
const otherId = asFeatureId('other');
const vid = asVertexId('v');
const vertices = createVertexStore([createVertex(vid, { lon: 0, lat: 0 })]);
const base = carriedAttributesOf(createPointFeature(fid, createBasicAttributes('A', 0, 0),
  pointLineColorOf(createColorInfo(false, '#111111', '#222222', '#333333')), vid));

function point(id: typeof fid, a: CarriedAttributes, i = 0): Feature {
  return createPointFeature(id, createBasicAttributes(a.name, i, i), pointLineColorOf(a), vid,
    { kindLabel: a.kindLabel, referenceName: a.referenceName, detailDocument: a.detailDocument, ...pointAppearanceFields(a) });
}
function entry(i: number, features: readonly Feature[], start: TimePoint = timePointYear(i), end: TimePoint | null = null): AnchorEntry {
  return createAnchorEntry(createAnchor(asAnchorId('a'+String(i)), createAnchorSnapshot(features, vertices)), start, end);
}
function counted(entries: AnchorEntry[]) {
  let reads = 0;
  const proxy = new Proxy(entries, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  return { entries: proxy, reset: () => { reads = 0; }, reads: () => reads };
}
const clean = (entries: readonly AnchorEntry[], t: TimePoint, a = base, feature = fid, calendar = cal) =>
  nextDivergingEntry(entries, t, feature, a, a, calendar, true);
const scan = (entries: readonly AnchorEntry[], t: TimePoint, a = base, feature = fid, calendar = cal) =>
  nextDivergingEntry(entries, t, feature, a, a, calendar);

describe('B59 attribute change boundaries', () => {
  it('reads logarithmically many historical entries per warm lookup even with 50,000 anchors', () => {
    const a = point(fid, base);
    const b = point(fid, { ...base, name: 'B' });
    const source = Array.from({ length: 50_000 }, (_, i) => entry(i, [i === 49_999 ? b : a]));
    const observed = counted(source);
    expect(clean(observed.entries, timePointYear(0))).toBe(source[49_999]);
    expect(observed.reads()).toBeGreaterThanOrEqual(50_000);
    expect(observed.reads()).toBeLessThanOrEqual(50_020);
    for (const i of [1, 2, 999, 49_998, 0, -1, 50_000]) {
      observed.reset();
      expect(clean(observed.entries, timePointYear(i))).toBe(i < 49_999 ? source[49_999] : null);
      expect(observed.reads()).toBeLessThanOrEqual(20);
    }
    // A new array is the history replaced by a commit or Undo/Redo.
    const next = counted(source.map((e, i) => i === 123 ? entry(i, [b]) : e));
    expect(clean(next.entries, timePointYear(0))).toBe(next.entries[123]);
    next.reset();
    expect(clean(next.entries, timePointYear(1))).toBe(next.entries[123]);
    expect(next.reads()).toBeLessThanOrEqual(20);
    expect(clean(observed.entries, timePointYear(1))).toBe(source[49_999]);
  });

  it('does not use the index for changed values, dirty intervals or an unordered/tied history', () => {
    const a = point(fid, base);
    const b = point(fid, { ...base, name: 'B' });
    const count = 200;
    const observed = counted(Array.from({ length: count }, (_, i) => entry(i, [i === count-1 ? b : a])));
    clean(observed.entries, timePointYear(0));
    observed.reset();
    expect(nextDivergingEntry(observed.entries, timePointYear(0), fid, base, base, cal, false)).toBe(observed.entries[count-1]);
    expect(observed.reads()).toBeGreaterThanOrEqual(count);
    observed.reset();
    const after = { ...base, referenceName: 'edited' };
    expect(nextDivergingEntry(observed.entries, timePointYear(0), fid, base, after, cal, true)).toBe(observed.entries[count-1]);
    expect(observed.reads()).toBeGreaterThanOrEqual(count);
    for (const tied of [false, true]) {
      const entries = Array.from({ length: count }, (_, i) => entry(i, [i === 150 || i === 180 ? b : a]));
      if (tied) entries[100] = entry(100, [a], timePointYearMonthDay(99, 1, 1));
      else [entries[150], entries[180]] = [entries[180]!, entries[150]!];
      const dirty = counted(entries);
      const oracle = scan(entries, timePointYear(0));
      clean(dirty.entries, timePointYear(0));
      dirty.reset();
      expect(clean(dirty.entries, timePointYear(0))).toBe(oracle);
      expect(dirty.reads()).toBeGreaterThanOrEqual(100);
    }
  });

  it('keeps separate feature and calendar keys, preserves absence, gaps, and arbitrary query baselines', () => {
    const a = point(fid, base);
    const b = point(fid, { ...base, name: 'B' });
    const x = point(otherId, base);
    const y = point(otherId, { ...base, referenceName: 'changed' });
    const entries = Array.from({ length: 200 }, (_, i) => entry(i,
      [...(i === 155 ? [] : [i < 180 ? a : b]), i < 170 ? x : y],
      timePointYear(i), i === 120 ? timePointYearMonthDay(i, 6, 1) : null));
    expect(clean(entries, timePointYear(0))).toBe(entries[155]);
    expect(clean(entries, timePointYear(0), base, otherId)).toBe(entries[170]);
    expect(clean(entries, timePointYear(155))).toBe(entries[180]);
    expect(clean(entries, timePointYear(155), { ...base, name: 'B' })).toBe(entries[156]);
    expect(clean(entries, timePointYear(179), { ...base, name: 'B' })).toBeNull();
    expect(clean(entries, timePointYear(180), { ...base, name: 'B' })).toBeNull();
    expect(clean(entries, timePointYear(121))).toBe(scan(entries, timePointYear(121)));
    // Same calendar ID but a different month table; year-only starts don't
    // coincide with all month/day queries across the two versions.
    const variant: Calendar = { ...cal, commonMonthDays: [1, ...cal.commonMonthDays.slice(1)] };
    const mixed = Array.from({ length: 200 }, (_, i) => entry(i, [i === 150 ? b : a],
      timePointYearMonthDay(i, 2, 1)));
    const crossing = timePointYearMonthDay(150, 1, 31);
    expect(scan(mixed, crossing, base, fid, cal)).toBe(mixed[150]);
    expect(scan(mixed, crossing, base, fid, variant)).toBeNull();
    for (const calendar of [cal, variant, cal]) {
      for (const t of [timePointYearMonthDay(150, 1, 31), timePointYearMonthDay(150, 2, 1), timePointYear(150)]) {
        expect(clean(mixed, t, base, fid, calendar)).toBe(scan(mixed, t, base, fid, calendar));
      }
    }
  });

  it('finds each individual carried attribute and ignores only non-carried geometry/date changes', () => {
    const alternatives: CarriedAttributes = {
      name: 'B', kindLabel: '州', referenceName: '参照', detailDocument: 'memo',
      pointIcon: POINT_ICON.Star, pointSize: POINT_SIZE.Large,
      autoColorEnabled: !base.autoColorEnabled, fillColor: '#abcdef', fillOpacity: 0.5,
      selectedColor: '#fedcba', selectedOpacity: 0.5,
    };
    for (const key of Object.keys(base) as (keyof CarriedAttributes)[]) {
      const changed = { ...base, [key]: alternatives[key] };
      const entries = Array.from({ length: 160 }, (_, i) => entry(i, [point(fid, i < 140 ? base : changed, i)]));
      const expected = scan(entries, timePointYear(0));
      expect(expected).toBe(entries[140]);
      expect(clean(entries, timePointYear(0))).toBe(expected);
    }
    const entries = Array.from({ length: 160 }, (_, i) => entry(i, [point(fid, base, i)]));
    expect(clean(entries, timePointYear(0))).toBeNull();
  });

  it('面情報だけが持つ境界色の変化も見つける', () => {
    const area = (borderColor: string, i: number): Feature => createAggregateFeature(fid, createBasicAttributes('A', i, i),
      createColorInfo(false, '#111111', '#222222', borderColor));
    const a = carriedAttributesOf(area('#333333', 0));
    const entries = Array.from({ length: 160 }, (_, i) => entry(i, [area(i < 140 ? '#333333' : '#123456', i)]));
    expect(clean(entries, timePointYear(0), a)).toBe(entries[140]);
    expect(scan(entries, timePointYear(0), a)).toBe(entries[140]);
  });

  it('keeps the original early return if a later malformed time cannot be normalized', () => {
    const a = point(fid, base);
    const b = point(fid, { ...base, name: 'B' });
    const entries = Array.from({ length: 160 }, (_, i) => entry(i, [i === 20 ? b : a],
      i === 159 ? timePointYearMonthDay(i, 99, 1) : timePointYear(i)));
    expect(scan(entries, timePointYear(0))).toBe(entries[20]);
    expect(clean(entries, timePointYear(0))).toBe(entries[20]);
    const nonFinite = Array.from({ length: 160 }, (_, i) => entry(i, [i === 140 ? b : a],
      i === 125 ? timePointYear(Number.NaN) : timePointYear(i)));
    expect(clean(nonFinite, timePointYear(0))).toBe(scan(nonFinite, timePointYear(0)));
    expect(clean(nonFinite, timePointYear(Number.NaN))).toBe(scan(nonFinite, timePointYear(Number.NaN)));
  });

  it('matches the original walk for randomized runs, mixed precision, dirty drafts, absences and two features', () => {
    const text = fc.constantFrom('', 'A', 'B', '参照');
    const color = fc.constantFrom('#111111', '#abcdef', '#222222');
    const attrs = fc.record({
      name: text, kindLabel: text, referenceName: text, detailDocument: text,
      autoColorEnabled: fc.boolean(), fillColor: color, fillOpacity: fc.constantFrom(0, .5, 1),
      selectedColor: color, selectedOpacity: fc.constantFrom(0, .5, 1),
      pointIcon: fc.constantFrom(...Object.values(POINT_ICON)), pointSize: fc.constantFrom(...Object.values(POINT_SIZE)),
    });
    const run = fc.record({ count: fc.integer({ min: 20, max: 80 }),
      a: fc.option(attrs, { nil: null }), b: fc.option(attrs, { nil: null }) });
    fc.assert(fc.property(fc.array(run, { minLength: 7, maxLength: 12 }),
      fc.array(fc.integer({ min: -20, max: 800 }), { minLength: 12, maxLength: 12 }),
      attrs, (runs, queries, draft) => {
        const entries: AnchorEntry[] = [];
        for (const r of runs) {
          for (let j = 0; j < r.count; j++) {
            const i = entries.length;
            const year = i - 100;
            const when = i % 3 === 0 ? timePointYear(year) : timePointYearMonthDay(year, 6, 15);
            const features = [r.a === null ? null : point(fid, r.a, i), r.b === null ? null : point(otherId, r.b, i)]
              .filter((f): f is Feature => f !== null);
            entries.push(entry(i, features, when, i % 5 === 0 ? timePointYearMonthDay(year, 10, 1) : null));
          }
        }
        for (const i of queries) {
          const t = timePointYearMonthDay(i-100, 7, 1);
          for (const id of [fid, otherId]) {
            const f = entries[Math.max(0, Math.min(entries.length-1, i))]?.anchor.snapshot.features.find(f => f.id === id);
            const a = f === undefined ? draft : carriedAttributesOf(f);
            expect(clean(entries, t, a, id)).toBe(scan(entries, t, a, id));
            expect(nextDivergingEntry(entries, t, id, a, draft, cal, true))
              .toBe(nextDivergingEntry(entries, t, id, a, draft, cal));
          }
        }
      }), { seed: fcSeed(592060), numRuns: 160 });
  });
});
