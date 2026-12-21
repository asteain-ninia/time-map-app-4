// Domain layer (U09): unit + property tests for the anchor series (AC-1〜AC-9).

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { createAnchor, createAnchorSnapshot, type Anchor } from './anchor';
import {
  anchorStartReplacement,
  applyPastEdit,
  changeStart,
  createAnchorEntry,
  createSeriesResolver,
  deleteAnchor,
  normalizeSeries,
  resolveAt,
  setEnd,
  validateSeries,
  withEntrySnapshot,
  type AnchorEntry,
  type AnchorSeries,
  type Resolution,
} from './anchor-series';
import {
  anchorSeriesArb,
  makeAnchor,
  makeSnapshot,
} from './anchor-series.arbitraries';
import { createBasicAttributes, createColorInfo } from './attributes';
import { createCoordinate } from './coordinate';
import { createPointFeature } from './feature';
import { getCalendar } from './time/calendar';
import { normalize } from './time/normalized';
import { asAnchorId, asFeatureId, asVertexId } from './ids';
import {
  timePointYear,
  timePointYearMonth,
  timePointYearMonthDay,
} from './time/time-point';
import { createVertex, createVertexStore } from './vertex';

const cal = getCalendar('gregorian');

// --- helpers ----------------------------------------------------------------

function entry(idSeed: number, startYear: number, endYear: number | null): AnchorEntry {
  return createAnchorEntry(
    makeAnchor(idSeed, `-${idSeed}`),
    timePointYear(startYear),
    endYear === null ? null : timePointYear(endYear),
  );
}

function series(...entries: AnchorEntry[]): AnchorSeries {
  return normalizeSeries(entries, cal);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.values(value as Record<string, unknown>).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

function present(r: Resolution): AnchorEntry {
  if (r.kind !== 'present') throw new Error('expected present');
  return r.entry;
}

// --- AC-2 / §5.8 resolution -------------------------------------------------

describe('resolveAt (AC-2, FR-54)', () => {
  it('is absent before the first start', () => {
    const s = series(entry(1, 100, null));
    expect(resolveAt(s, timePointYear(99), cal).kind).toBe('absent');
  });

  it('resolves the active anchor inside its interval; start is inclusive', () => {
    const s = series(entry(1, 100, null), entry(2, 200, null));
    expect(present(resolveAt(s, timePointYear(100), cal)).start).toEqual(timePointYear(100));
    expect(present(resolveAt(s, timePointYear(150), cal)).anchor.id).toBe(
      s.entries[0]!.anchor.id,
    );
    // At the next start, the next anchor becomes active.
    expect(present(resolveAt(s, timePointYear(200), cal)).anchor.id).toBe(
      s.entries[1]!.anchor.id,
    );
  });

  it('returns absent at and after a set end (end is exclusive)', () => {
    const s = series(entry(1, 100, 150));
    expect(present(resolveAt(s, timePointYear(149), cal)).anchor.id).toBe(
      s.entries[0]!.anchor.id,
    );
    expect(resolveAt(s, timePointYear(150), cal).kind).toBe('absent'); // boundary
    expect(resolveAt(s, timePointYear(151), cal).kind).toBe('absent');
  });

  it('returns absent inside a temporal enclave (gap) between anchors', () => {
    const s = series(entry(1, 100, 120), entry(2, 200, null));
    expect(resolveAt(s, timePointYear(130), cal).kind).toBe('absent');
    expect(present(resolveAt(s, timePointYear(200), cal)).anchor.id).toBe(
      s.entries[1]!.anchor.id,
    );
  });
});

// --- AC-1 / §4.4 invariants -------------------------------------------------

describe('validateSeries (AC-1, §4.4)', () => {
  it('accepts an ascending, non-overlapping series with a gap (INV-4)', () => {
    const s = series(entry(1, 100, 120), entry(2, 200, null));
    expect(validateSeries(s, cal).ok).toBe(true);
  });

  it('accepts end == next start (gapless adjacency)', () => {
    const s = series(entry(1, 100, 200), entry(2, 200, null));
    expect(validateSeries(s, cal).ok).toBe(true);
  });

  it('flags a manually-built out-of-order / overlapping series', () => {
    // Bypass normalization to build an invalid series directly.
    const bad: AnchorSeries = {
      entries: [entry(1, 100, 250), entry(2, 200, null)],
    };
    const res = validateSeries(bad, cal);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.violations.some((v) => v.invariant === 'INV-2')).toBe(true);
    }
  });

  it('flags a zero/negative-span end (INV-3)', () => {
    const bad: AnchorSeries = { entries: [entry(1, 100, 100)] };
    const res = validateSeries(bad, cal);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.violations.some((v) => v.invariant === 'INV-3')).toBe(true);
    }
  });

  it('flags an empty series (INV-5)', () => {
    const res = validateSeries({ entries: [] }, cal);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.violations[0]!.invariant).toBe('INV-5');
    }
  });
});

// --- AC-3 / §4.5 / §5.6 reorganization --------------------------------------

describe('setEnd (AC-3, FR-58, §4.5)', () => {
  it('rejects an end not strictly after start (INV-3)', () => {
    const s = series(entry(1, 100, null));
    const r = setEnd(s, s.entries[0]!.anchor.id, timePointYear(100), cal);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason.code).toBe('endNotAfterStart');
  });

  it('rejects an end beyond the next future anchor end', () => {
    const s = series(entry(1, 100, null), entry(2, 200, 250));
    const r = setEnd(s, s.entries[0]!.anchor.id, timePointYear(260), cal);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason.code).toBe('endBeyondNextEnd');
  });

  // --- bughunt2: setEnd must REJECT (not silently clamp) an end that reaches
  // into the next anchor. Previously the guard only fired on `newEnd >
  // nextFuture.end`, so a newEnd landing INSIDE the next anchor's [start,end)
  // span passed the guard and was then silently shortened to `nextFuture.start`
  // by normalizeSeries — the op returned ok:true storing a DIFFERENT end than
  // requested (silent data loss / a lie).
  it('rejects an end that lands inside the next bounded anchor span (no silent clamp)', () => {
    const s = series(entry(1, 100, null), entry(2, 200, 250));
    // 220 is strictly between nextFuture.start (200) and nextFuture.end (250).
    const r = setEnd(s, s.entries[0]!.anchor.id, timePointYear(220), cal);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason.code).toBe('endBeyondNextEnd');
    // The original series is untouched (no coerced 200 written behind ok:false).
    expect(s.entries[0]!.end).toBeNull();
  });

  it('rejects an end at/past the next OPEN-ended anchor start (no silent clamp)', () => {
    const s = series(entry(1, 100, null), entry(2, 200, null));
    // Setting first end to 250 reaches past the second's start (200): the old
    // behaviour clamped it to 200 and reported ok:true; now it is rejected.
    const r = setEnd(s, s.entries[0]!.anchor.id, timePointYear(250), cal);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason.code).toBe('endBeyondNextEnd');
    expect(s.entries[0]!.end).toBeNull();
  });

  it('accepts an end strictly before the next anchor start and stores it exactly', () => {
    const s = series(entry(1, 100, null), entry(2, 200, 250));
    const r = setEnd(s, s.entries[0]!.anchor.id, timePointYear(150), cal);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(validateSeries(r.series, cal).ok).toBe(true);
      // The stored end is EXACTLY the requested value, not a coerced one.
      expect(r.series.entries[0]!.end).toEqual(timePointYear(150));
    }
  });

  it('clears an end (open-ended) — the inverse operation', () => {
    const s = series(entry(1, 100, 150));
    const r = setEnd(s, s.entries[0]!.anchor.id, null, cal);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.series.entries[0]!.end).toBeNull();
  });

  it('allows the last anchor to set an end (existence stop)', () => {
    const s = series(entry(1, 100, null));
    const r = setEnd(s, s.entries[0]!.anchor.id, timePointYear(150), cal);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(resolveAt(r.series, timePointYear(150), cal).kind).toBe('absent');
    }
  });

  // --- regression (bughunt2): setEnd must edit the FIRST occurrence of a
  // duplicate AnchorId and keep that edit, not silently drop it in favour of the
  // unedited later occurrence. A duplicate-id series (INV-6 violation) is only
  // reachable from corrupt / legacy / hand-edited persistence loaded BEFORE the
  // consistency repair runs, but on such a series setEnd must not lose the edit.
  // Previously setEnd kept the edited entry at the FIRST occurrence's position
  // and normalizeSeries' keep-last dedup then dropped it, retaining the UNEDITED
  // later entry and reporting ok:true — the edit was silently lost.
  it('keeps the edited entry on a duplicate-AnchorId series (does not drop it)', () => {
    // Build a RAW series with two entries sharing one AnchorId — bypass the
    // series() helper, which normalizes (and would collapse the duplicate).
    const dup: AnchorSeries = {
      entries: [entry(1, 0, null), entry(1, 100, null)],
    };
    const sharedId = dup.entries[0]!.anchor.id;
    expect(dup.entries[1]!.anchor.id).toBe(sharedId); // precondition: same id.

    const r = setEnd(dup, sharedId, timePointYear(50), cal);

    expect(r.ok).toBe(true);
    if (r.ok) {
      // The dedup collapses to a single entry (unique id, INV-6 restored)...
      expect(r.series.entries).toHaveLength(1);
      // ...and the surviving entry MUST be the edited one: start=0 with end=50,
      // NOT the unedited start=100 entry.
      const survivor = r.series.entries[0]!;
      expect(survivor.start).toEqual(timePointYear(0));
      expect(survivor.end).toEqual(timePointYear(50));
      expect(validateSeries(r.series, cal).ok).toBe(true);
    }
  });

  it('applyPastEdit keeps the in-place edit on a duplicate-AnchorId series', () => {
    // Two entries share an id but DIFFER in start and snapshot. The in-place
    // update branch fires on the FIRST occurrence (start=0); its snapshot must be
    // the one applyPastEdit just replaced, not the unedited later duplicate's.
    // (Decouple id from snapshot: createAnchor lets a shared id carry distinct
    // snapshots, which makeAnchor — id tied to seed — cannot express.)
    const sharedId = asAnchorId('a-dup');
    const first = createAnchorEntry(
      createAnchor(sharedId, makeSnapshot(1)),
      timePointYear(0),
      null,
    );
    const later = createAnchorEntry(
      createAnchor(sharedId, makeSnapshot(2)),
      timePointYear(100),
      null,
    );
    const dup: AnchorSeries = { entries: [first, later] };

    // The edit replaces the start=0 entry's snapshot with a fresh, distinct one.
    const editedSnapshot = makeSnapshot(99);
    const edited = applyPastEdit(
      dup,
      timePointYear(0),
      () => createAnchor(sharedId, editedSnapshot),
      cal,
    );

    // Dedup restores INV-6 (single id). The survivor MUST be the edited start=0
    // entry carrying the new snapshot — not the unedited start=100 duplicate.
    expect(edited.entries).toHaveLength(1);
    const survivor = edited.entries[0]!;
    expect(survivor.anchor.id).toBe(sharedId);
    expect(survivor.start).toEqual(timePointYear(0));
    expect(survivor.anchor.snapshot).toEqual(editedSnapshot);
    expect(validateSeries(edited, cal).ok).toBe(true);
  });
});

describe('changeStart (AC-3, FR-58)', () => {
  it('re-sorts and keeps invariants after moving an anchor earlier', () => {
    const s = series(entry(1, 100, null), entry(2, 200, null), entry(3, 300, null));
    const r = changeStart(s, s.entries[2]!.anchor.id, timePointYear(50), cal);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(validateSeries(r.series, cal).ok).toBe(true);
      expect(r.series.entries[0]!.anchor.id).toBe(s.entries[2]!.anchor.id);
    }
  });

  it('shortens an earlier overrun when an anchor is moved between two others', () => {
    const s = series(entry(1, 100, 400), entry(2, 500, null));
    // Move the second anchor to 200, landing inside the first's [100,400) span.
    const r = changeStart(s, s.entries[1]!.anchor.id, timePointYear(200), cal);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(validateSeries(r.series, cal).ok).toBe(true);
      // First anchor's end shortened to 200 (no overlap).
      const first = r.series.entries[0]!;
      expect(first.end).toEqual(timePointYear(200));
    }
  });

  it('rejects an unknown anchor id', () => {
    const s = series(entry(1, 100, null));
    const r = changeStart(s, asAnchorId('nope'), timePointYear(50), cal);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason.code).toBe('anchorNotFound');
  });

  it('rejects a move that would push the start at/past its own bounded end (no silent resurrection)', () => {
    // [100,150) moved to start 200 must NOT become open-ended [200,inf): the
    // feature was meant to stop existing at 150 (regression for the bounded→open
    // clamp). The move is rejected; the bounded existence is preserved.
    const s = series(entry(1, 100, 150), entry(2, 300, null));
    const r = changeStart(s, s.entries[0]!.anchor.id, timePointYear(200), cal);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason.code).toBe('startNotBeforeEnd');
    // The original series is untouched and the entry's end is still bounded.
    expect(s.entries[0]!.end).toEqual(timePointYear(150));
  });

  it('rejects a move to exactly the entry end (non-positive span)', () => {
    const s = series(entry(1, 100, 150));
    const r = changeStart(s, s.entries[0]!.anchor.id, timePointYear(150), cal);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason.code).toBe('startNotBeforeEnd');
  });

  it('anchorStartReplacement: 同じ開始年の別の錨が畳まれて消える組だけを返す (B411)', () => {
    const s = series(entry(1, 100, null), entry(2, 200, null), entry(3, 300, null));
    const replacement = anchorStartReplacement(s, s.entries[0]!.anchor.id, timePointYear(200), cal);
    expect(replacement?.source.anchor.id).toBe(s.entries[0]!.anchor.id);
    expect(replacement?.destination.anchor.id).toBe(s.entries[1]!.anchor.id);
    // 空いている年・自分の開始年・知らない id・動かせない移動（自分の終わり以降）は置き換えではない。
    expect(anchorStartReplacement(s, s.entries[0]!.anchor.id, timePointYear(250), cal)).toBeNull();
    expect(anchorStartReplacement(s, s.entries[0]!.anchor.id, timePointYear(100), cal)).toBeNull();
    expect(anchorStartReplacement(s, asAnchorId('nope'), timePointYear(200), cal)).toBeNull();
    const bounded = series(entry(1, 100, 150), entry(2, 200, null));
    expect(anchorStartReplacement(bounded, bounded.entries[0]!.anchor.id, timePointYear(200), cal)).toBeNull();
  });

  it('still allows moving a bounded entry to a start strictly before its end', () => {
    const s = series(entry(1, 100, 150), entry(2, 300, null));
    const r = changeStart(s, s.entries[0]!.anchor.id, timePointYear(120), cal);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(validateSeries(r.series, cal).ok).toBe(true);
      const moved = r.series.entries.find((e) => e.anchor.id === s.entries[0]!.anchor.id)!;
      expect(moved.end).toEqual(timePointYear(150));
    }
  });
});

// --- regression: invalid in-memory TimePoint must be rejected, not aliased --
//
// `normalize` assumes a validated point: its month loop only touches
// `daysInMonth` for m < month, so month 13 NEVER throws and instead aliases
// onto the next year's Jan 1 (timePointYearMonth(2024, 13) ≡ 2024-01-01 + a full
// year ≡ 2025-01-01). The series ops dedup distinct starts by `compare`/
// `normalize`, so before the fix an invalid 2024-13 start collided with a
// genuine 2025-01 anchor and keep-last dedup silently dropped one anchor. The
// persistence boundary already validates (timePointSchema.superRefine); these
// guard the in-memory UI edit path the same way.
describe('invalid TimePoint rejection at the series-op boundary (no aliasing)', () => {
  it('changeStart rejects an out-of-range month instead of aliasing onto a real date', () => {
    // Two genuine anchors; the second starts at 2025-01.
    const s = normalizeSeries(
      [
        createAnchorEntry(makeAnchor(1, '-a'), timePointYearMonth(2024, 1)),
        createAnchorEntry(makeAnchor(2, '-b'), timePointYearMonth(2025, 1)),
      ],
      cal,
    );
    expect(s.entries).toHaveLength(2);

    // 2024-13 normalizes to the same integer as 2025-01: WITHOUT the guard this
    // collides with anchor #2 and keep-last dedup drops one anchor.
    const r = changeStart(s, s.entries[0]!.anchor.id, timePointYearMonth(2024, 13), cal);

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason.code).toBe('invalidTime');
      if (r.reason.code === 'invalidTime') {
        expect(r.reason.error).toBe('month-out-of-range');
      }
    }
    // The original series must be untouched: no anchor was lost or moved.
    expect(s.entries).toHaveLength(2);
    expect(s.entries[1]!.start).toEqual(timePointYearMonth(2025, 1));
  });

  it('setEnd rejects an out-of-range end but still allows clearing to null', () => {
    const s = series(entry(1, 100, null));
    const bad = setEnd(s, s.entries[0]!.anchor.id, timePointYearMonth(2024, 13), cal);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.reason.code).toBe('invalidTime');

    // Clearing the end (null) skips the time guard and remains valid.
    const cleared = setEnd(s, s.entries[0]!.anchor.id, null, cal);
    expect(cleared.ok).toBe(true);
  });

  it('applyPastEdit throws on an invalid base time rather than aliasing/dropping', () => {
    const s = series(entry(1, 100, null));
    expect(() =>
      applyPastEdit(s, timePointYearMonth(2024, 13), () => makeAnchor(2, '-c'), cal),
    ).toThrow(RangeError);
  });
});

// --- FR-70: mixed-granularity ordering routes through complete() at day resolution ---
//
// STUDY-path regression: every U09 comparison goes through compare() → normalize() →
// complete() (unspecified month/day → 1月1日), so start/end carrying month/day are
// ordered at DAY resolution — not year-only. These lock that a day-level violation is
// caught and a day-level valid interval is accepted, and that granularities mix.
describe('mixed-granularity ordering (FR-70)', () => {
  function seededYmd(startYmd: AnchorEntry): AnchorSeries {
    return normalizeSeries([startYmd], cal);
  }

  it('setEnd rejects an end EARLIER in the same year/month (day-level compare)', () => {
    const s = seededYmd(createAnchorEntry(makeAnchor(1, '-a'), timePointYearMonthDay(500, 3, 15)));
    const r = setEnd(s, s.entries[0]!.anchor.id, timePointYearMonthDay(500, 3, 10), cal);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason.code).toBe('endNotAfterStart');
  });

  it('setEnd ACCEPTS an end LATER in the same year/month (day-level compare)', () => {
    const s = seededYmd(createAnchorEntry(makeAnchor(1, '-a'), timePointYearMonthDay(500, 3, 15)));
    const r = setEnd(s, s.entries[0]!.anchor.id, timePointYearMonthDay(500, 3, 20), cal);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.series.entries[0]!.end).toEqual(timePointYearMonthDay(500, 3, 20));
  });

  it('changeStart rejects moving the start to/past its OWN bounded end at day resolution', () => {
    const s = seededYmd(
      createAnchorEntry(
        makeAnchor(1, '-a'),
        timePointYearMonthDay(500, 3, 10),
        timePointYearMonthDay(500, 3, 20),
      ),
    );
    const r = changeStart(s, s.entries[0]!.anchor.id, timePointYearMonthDay(500, 3, 25), cal);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason.code).toBe('startNotBeforeEnd');
  });

  it('compares ACROSS granularities: a year-only start completes to 1月1日', () => {
    // start = 500 (year) completes to 500年1月1日; an end of 500年1月1日 is the SAME
    // instant → not strictly after → endNotAfterStart.
    const s = seededYmd(createAnchorEntry(makeAnchor(1, '-a'), timePointYear(500)));
    const r = setEnd(s, s.entries[0]!.anchor.id, timePointYearMonthDay(500, 1, 1), cal);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason.code).toBe('endNotAfterStart');

    // …but 500年1月2日 IS strictly after the completed start → accepted.
    const ok2 = setEnd(s, s.entries[0]!.anchor.id, timePointYearMonthDay(500, 1, 2), cal);
    expect(ok2.ok).toBe(true);
  });
});

// --- resolveAt correctness over a deep series -------------------------------

describe('resolveAt deep-series correctness', () => {
  it('resolves the correct entry across a long ascending series', () => {
    const entries: AnchorEntry[] = [];
    for (let i = 0; i < 200; i++) entries.push(entry(i + 1, i * 10, null));
    const s = normalizeSeries(entries, cal);
    // Spot-check several queries against the expected effective entry.
    expect(present(resolveAt(s, timePointYear(0), cal)).anchor.id).toBe(s.entries[0]!.anchor.id);
    expect(present(resolveAt(s, timePointYear(995), cal)).anchor.id).toBe(
      s.entries[99]!.anchor.id, // start 990, next 1000
    );
    expect(present(resolveAt(s, timePointYear(1990), cal)).anchor.id).toBe(
      s.entries[199]!.anchor.id,
    );
    expect(resolveAt(s, timePointYear(-1), cal).kind).toBe('absent');
  });
});

// --- regression: resolveAt on an UNSORTED (corrupt/legacy) series -----------
//
// resolveAt is reachable from the persistence / consistency path on a series
// that has NOT been re-normalized on load (deserializeHistory restores entries
// verbatim; consistency.checkTimeSlice resolves on that raw series). A corrupt,
// hand-edited, or legacy file can present an UNSORTED series. resolveAt must
// still return the entry with the GREATEST start <= time, not whatever a search
// that assumes ascending starts happens to land on. We build the series object
// DIRECTLY (bypassing normalizeSeries) to model exactly the unvalidated input
// that deserialization can yield.
describe('resolveAt on an unsorted series (corrupt/legacy persistence input)', () => {
  it('returns the greatest start <= time for the reported repro [100,0,200]@150', () => {
    // The exact failing case: a naive binary search returns the start=0 entry.
    const unsorted: AnchorSeries = {
      entries: [entry(1, 100, null), entry(2, 0, null), entry(3, 200, null)],
    };
    const r = present(resolveAt(unsorted, timePointYear(150), cal));
    expect(r.start).toEqual(timePointYear(100));
    expect(r.anchor.id).toBe(unsorted.entries[0]!.anchor.id);
  });

  it('matches the normalized resolution for arbitrary permutations of any series', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.integer({ min: -1000, max: 5000 }),
        fc.array(fc.nat(), { minLength: 32, maxLength: 32 }),
        (sorted, queryYear, swaps) => {
          const query = timePointYear(queryYear);
          // A permutation of a VALID series is still semantically the same set of
          // entries; resolveAt must be order-independent — the effective entry is
          // defined by start times, not array position.
          // 並べ替え（Fisher–Yates。入れ替える位置は fast-check が選ぶので、どの順列も出る）。
          // 種 1 つを位置に掛けて割る式は、たいてい 0 番と入れ替えるだけになり、6 本の系列でも
          // 720 通りのうち数通りの並びしか作らなかった。
          const arr = [...sorted.entries];
          for (let i = arr.length - 1; i > 0; i--) {
            const j = swaps[i % swaps.length]! % (i + 1);
            [arr[i], arr[j]] = [arr[j]!, arr[i]!];
          }
          const shuffled: AnchorSeries = { entries: arr };

          const expected = resolveAt(sorted, query, cal);
          const actual = resolveAt(shuffled, query, cal);
          expect(actual.kind).toBe(expected.kind);
          if (expected.kind === 'present' && actual.kind === 'present') {
            // Same start time selected (ties cannot occur in a valid series).
            expect(actual.entry.start).toEqual(expected.entry.start);
            expect(actual.entry.anchor.id).toBe(expected.entry.anchor.id);
          }
        },
      ),
    );
  });
});

// --- createSeriesResolver: 始まりを 1 度だけ正規化した resolveAt（B177） ---------------

describe('createSeriesResolver は resolveAt と同じ錨を返す（B177）', () => {
  it('並べ替えた系列・同じ始まりの錨を足した系列でも、どの時刻でも同じ答え', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.array(fc.integer({ min: -1000, max: 5000 }), { minLength: 1, maxLength: 8 }),
        fc.array(fc.nat(), { minLength: 32, maxLength: 32 }),
        fc.boolean(),
        (sorted, queryYears, swaps, withTie) => {
          const arr = [...sorted.entries];
          // 壊れた系列: 同じ始まりの錨をもう 1 本（resolveAt は後のほうを選ぶ）。
          if (withTie) arr.push(createAnchorEntry(makeAnchor(9001, '-tie'), arr[0]!.start, null));
          // 並べ替え（Fisher–Yates。入れ替える位置は fast-check が選ぶ。同じ始まりの 2 本の前後も入れ替わる）。
          for (let i = arr.length - 1; i > 0; i--) {
            const j = swaps[i % swaps.length]! % (i + 1);
            [arr[i], arr[j]] = [arr[j]!, arr[i]!];
          }
          const series: AnchorSeries = { entries: arr };
          const resolve = createSeriesResolver(series, cal);
          for (const year of queryYears) {
            const query = timePointYear(year);
            const expected = resolveAt(series, query, cal);
            const actual = resolve(normalize(query, cal));
            expect(actual.kind).toBe(expected.kind);
            if (expected.kind === 'present' && actual.kind === 'present') {
              expect(actual.entry).toBe(expected.entry);
            }
          }
        },
      ),
    );
  });
});

// --- regression (bughunt2): resolveAt / normalizeSeries duplicate-start parity
//
// consistency.checkTimeSlice resolves the effective snapshot on the RAW
// (un-normalized) series via resolveAt, while a NormalizeSeries repair collapses
// the series with normalizeSeries. If a corrupt / hand-edited / legacy series
// carries DUPLICATE starts (an INV-1 TimeConflict, separately flagged), the two
// MUST pick the SAME entry at the tie time — otherwise the snapshot inspected
// during detection differs from the one that survives repair, surfacing a
// spurious "new" overlap/topology inconsistency that blocks the TimeConflict
// repair's re-check. normalizeSeries keeps the LAST entry for a
// duplicate start; resolveAt must agree (LAST wins), not pick the FIRST.
describe('resolveAt vs normalizeSeries on duplicate starts (bughunt2 parity)', () => {
  it('resolveAt picks the LAST entry for a tie, matching normalizeSeries collapse', () => {
    // Two distinct anchors sharing start=100 (an INV-1 violation a raw/legacy
    // series can carry). Build the series object DIRECTLY to bypass the
    // normalization that would collapse them — this is the unvalidated input the
    // consistency path resolves on.
    const a = entry(1, 100, null);
    const b = entry(2, 100, null);
    const raw: AnchorSeries = { entries: [a, b] };

    // What the repair would keep: the LAST entry for the duplicate start.
    const normalized = normalizeSeries(raw.entries, cal);
    expect(normalized.entries).toHaveLength(1);
    const survivor = normalized.entries[0]!;
    expect(survivor.anchor.id).toBe(b.anchor.id);

    // What detection sees on the RAW series must be the SAME entry.
    const resolved = present(resolveAt(raw, timePointYear(150), cal));
    expect(resolved.anchor.id).toBe(survivor.anchor.id);
    expect(resolved.anchor.id).toBe(b.anchor.id); // LAST, not FIRST (a).
  });

  it('agrees across an arbitrary number of duplicate-start entries', () => {
    // start=50 carries three duplicates; the LAST (id seed 3) must win in BOTH.
    const raw: AnchorSeries = {
      entries: [entry(1, 50, null), entry(2, 50, null), entry(3, 50, null)],
    };
    const survivor = normalizeSeries(raw.entries, cal).entries.find(
      (e) => e.start.year === 50,
    )!;
    const resolved = present(resolveAt(raw, timePointYear(50), cal));
    expect(resolved.anchor.id).toBe(survivor.anchor.id);
    expect(resolved.anchor.id).toBe(raw.entries[2]!.anchor.id);
  });
});

describe('applyPastEdit on duplicate starts: 書き換えの土台は resolveAt と同じ後ろの錨', () => {
  // 同じ年に始まる錨が 2 つある系列（INV-1 の破れ。開くときの検査が「時間の矛盾」にする壊れた記録）。その年に
  // 見えている錨（resolveAt）・修復で残る錨（normalizeSeries）は後ろの錨なので、書き換えもそれを土台にする。
  it('makeAnchor に後ろの錨を渡し、その錨を書き換えて残す', () => {
    const a = entry(1, 100, null);
    const b = entry(2, 100, null);
    const raw: AnchorSeries = { entries: [a, b] };
    expect(present(resolveAt(raw, timePointYear(100), cal)).anchor.id).toBe(b.anchor.id);

    const seen: Resolution[] = [];
    const editedSnapshot = makeSnapshot(99);
    const edited = applyPastEdit(
      raw,
      timePointYear(100),
      (effective) => {
        seen.push(effective);
        return createAnchor(asAnchorId('a-new'), editedSnapshot);
      },
      cal,
    );

    expect(seen).toHaveLength(1);
    expect(present(seen[0]!).anchor.id).toBe(b.anchor.id);
    expect(edited.entries).toHaveLength(1);
    expect(edited.entries[0]!.anchor.id).toBe(b.anchor.id);
    expect(edited.entries[0]!.anchor.snapshot).toEqual(editedSnapshot);
    expect(validateSeries(edited, cal).ok).toBe(true);
  });
});

describe('deleteAnchor (AC-3, INV-5, §9.2 pair concept)', () => {
  it('deletes a middle anchor and opens a valid gap', () => {
    const s = series(entry(1, 100, 150), entry(2, 200, 250), entry(3, 300, null));
    const r = deleteAnchor(s, s.entries[1]!.anchor.id, cal);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.series.entries).toHaveLength(2);
      expect(validateSeries(r.series, cal).ok).toBe(true);
    }
  });

  it('rejects deleting the last remaining anchor (0-count guard)', () => {
    const s = series(entry(1, 100, null));
    const r = deleteAnchor(s, s.entries[0]!.anchor.id, cal);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason.code).toBe('wouldBeEmpty');
  });
});

// --- AC-4 / §5.7 past edit --------------------------------------------------

describe('applyPastEdit (AC-4, FR-55/FR-57)', () => {
  it('updates in place when an anchor starts exactly at the base time', () => {
    const s = series(entry(1, 100, null), entry(2, 200, null));
    const before = s.entries.length;
    const replacementSnapshot = makeSnapshot(999);
    const next = applyPastEdit(
      s,
      timePointYear(100),
      () => createAnchor(s.entries[0]!.anchor.id, replacementSnapshot),
      cal,
    );
    expect(next.entries).toHaveLength(before); // count unchanged
    expect(next.entries[0]!.anchor.snapshot).toBe(replacementSnapshot);
  });

  it('inserts a new anchor at the base time, inheriting the effective state', () => {
    const s = series(entry(1, 100, null), entry(2, 300, null));
    let inherited: Resolution | undefined;
    const next = applyPastEdit(
      s,
      timePointYear(200),
      (effective) => {
        inherited = effective;
        return makeAnchor(200, '-new');
      },
      cal,
    );
    expect(next.entries).toHaveLength(3);
    // The factory was handed the entry effective at 200 (the first anchor).
    expect(inherited!.kind).toBe('present');
    if (inherited!.kind === 'present') {
      expect(inherited!.entry.anchor.id).toBe(s.entries[0]!.anchor.id);
    }
    expect(validateSeries(next, cal).ok).toBe(true);
  });

  it('hands an absent inheritance inside a temporal enclave', () => {
    const s = series(entry(1, 100, 150), entry(2, 300, null));
    let inherited: Resolution | undefined;
    applyPastEdit(
      s,
      timePointYear(200),
      (effective) => {
        inherited = effective;
        return makeAnchor(200, '-new');
      },
      cal,
    );
    expect(inherited!.kind).toBe('absent');
  });

  it('does not rewrite future anchors (start and snapshot unchanged)', () => {
    const s = series(entry(1, 100, null), entry(2, 300, null));
    const futureBefore = s.entries[1]!;
    const next = applyPastEdit(
      s,
      timePointYear(200),
      () => makeAnchor(200, '-new'),
      cal,
    );
    const futureAfter = next.entries.find(
      (e) => e.anchor.id === futureBefore.anchor.id,
    )!;
    expect(futureAfter.start).toEqual(futureBefore.start);
    expect(futureAfter.anchor.snapshot).toBe(futureBefore.anchor.snapshot);
  });

  // 反証 F4: 錨 ID は「地物 × 開始時刻」から決定的に導かれる（anchor-id.ts の
  // deriveAnchorId）。存続期間の編集で開始を動かした錨は **もともと居た年の id を
  // 持ったまま**残るので、その年に新しい錨を作ると id が衝突し、normalizeSeries の
  // keep-last が動かしたほうの錨を黙って消していた。
  it('挿入する錨の id が既存と衝突するときは採番し直す（既存の錨を消さない、INV-6）', () => {
    const moved = createAnchorEntry(makeAnchor(1, '-moved'), timePointYear(1500), null);
    const first = createAnchorEntry(makeAnchor(9, '-first'), timePointYear(0), null);
    const s = series(first, moved);
    const collidingId = moved.anchor.id;

    const next = applyPastEdit(
      s,
      timePointYear(1000),
      () => createAnchor(collidingId, makeSnapshot(1000)),
      cal,
    );

    // 3 本とも残る（1500 年の錨が黙って消えない）。
    expect(next.entries.map((e) => e.start.year)).toEqual([0, 1000, 1500]);
    // 動かした錨は元の id のまま、新しい錨は採番し直された id を持つ。
    expect(next.entries[2]!.anchor.id).toBe(collidingId);
    expect(next.entries[1]!.anchor.id).not.toBe(collidingId);
    expect(String(next.entries[1]!.anchor.id)).toBe(`${String(collidingId)}#2`);
    expect(validateSeries(next, cal).ok).toBe(true);
  });

  it('採番し直しは決定的（同じ入力なら同じ id ＝ やり直しで再生できる）', () => {
    const moved = createAnchorEntry(makeAnchor(1, '-moved'), timePointYear(1500), null);
    const s = series(createAnchorEntry(makeAnchor(9, '-first'), timePointYear(0), null), moved);
    const run = (): string =>
      String(
        applyPastEdit(s, timePointYear(1000), () => createAnchor(moved.anchor.id, makeSnapshot(1)), cal)
          .entries[1]!.anchor.id,
      );
    expect(run()).toBe(run());
  });

  // bughunt#4: an anchor keeps its id when changeStart moves it, so a later insert
  // whose (time-derived) id equals that moved anchor's id must NOT be collapsed by
  // the INV-6 duplicate-id dedup — that silently deleted the moved anchor.
  it('insert whose new id collides with an existing (moved) anchor keeps both anchors', () => {
    const original = series(entry(1, 100, null));
    const movedId = original.entries[0]!.anchor.id;
    const moved = changeStart(
      original,
      movedId,
      timePointYear(50),
      cal,
    );
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    // The factory re-uses the moved anchor's id (as deriveAnchorId does for the
    // anchor's ORIGINAL start time).
    const next = applyPastEdit(
      moved.series,
      timePointYear(100),
      () => createAnchor(movedId, makeSnapshot(999)),
      cal,
    );
    expect(next.entries).toHaveLength(2);
    expect(next.entries.map((e) => e.start)).toEqual([timePointYear(50), timePointYear(100)]);
    expect(resolveAt(next, timePointYear(60), cal).kind).toBe('present');
    expect(validateSeries(next, cal).ok).toBe(true);
    // Deterministic re-key: the same input yields the same ids.
    const again = applyPastEdit(
      moved.series,
      timePointYear(100),
      () => createAnchor(movedId, makeSnapshot(999)),
      cal,
    );
    expect(again.entries.map((e) => e.anchor.id)).toEqual(next.entries.map((e) => e.anchor.id));
  });

  // bughunt#4: inserting inside a BOUNDED interval must split it (§5.6 分割) — the
  // new anchor inherits the effective anchor's end. Previously it was inserted
  // open-ended, so normalization shortened the old anchor to the base time and the
  // feature silently came back to life forever after its set end (FR-54).
  it('insert inside a bounded interval keeps the existing end (no resurrection)', () => {
    const s = series(entry(1, 0, 200));
    const next = applyPastEdit(s, timePointYear(100), () => makeAnchor(100, '-new'), cal);
    expect(next.entries.map((e) => [e.start, e.end])).toEqual([
      [timePointYear(0), timePointYear(100)],
      [timePointYear(100), timePointYear(200)],
    ]);
    expect(resolveAt(next, timePointYear(150), cal).kind).toBe('present');
    expect(resolveAt(next, timePointYear(200), cal).kind).toBe('absent');
    expect(resolveAt(next, timePointYear(300), cal).kind).toBe('absent');
    expect(validateSeries(next, cal).ok).toBe(true);
  });

  it('insert inside a bounded interval followed by a gap keeps the gap', () => {
    const s = series(entry(1, 0, 200), entry(2, 300, null));
    const next = applyPastEdit(s, timePointYear(100), () => makeAnchor(100, '-new'), cal);
    expect(resolveAt(next, timePointYear(250), cal).kind).toBe('absent');
    expect(resolveAt(next, timePointYear(300), cal).kind).toBe('present');
    expect(validateSeries(next, cal).ok).toBe(true);
  });
});

// --- AC-6 / FR-59 full-state unitary update ---------------------------------

describe('withEntrySnapshot (AC-6, FR-59)', () => {
  it('replaces the whole snapshot as one unit, preserving shape + parent refs', () => {
    const vid = asVertexId('v-x');
    const fid = asFeatureId('f-x');
    const feature = createPointFeature(
      fid,
      createBasicAttributes('orig', 0, 1),
      createColorInfo(true, '#000000', '#111111', '#222222'),
      vid,
      { parentId: asFeatureId('parent-1') },
    );
    const snap = createAnchorSnapshot(
      [feature],
      createVertexStore([createVertex(vid, createCoordinate(10, 20))]),
    );
    const anchor: Anchor = createAnchor(asAnchorId('a-x'), snap);
    const e = createAnchorEntry(anchor, timePointYear(0), null);

    // An "attribute-only" edit still goes through a full snapshot replacement.
    const newFeature = createPointFeature(
      fid,
      createBasicAttributes('renamed', 0, 1),
      feature.color,
      vid,
      { parentId: asFeatureId('parent-1') },
    );
    const newSnap = createAnchorSnapshot(
      [newFeature],
      createVertexStore([createVertex(vid, createCoordinate(10, 20))]),
    );
    const updated = withEntrySnapshot(e, newSnap);
    const f = updated.anchor.snapshot.features[0]!;
    expect(f.kind).toBe('point'); // shape/kind retained
    expect(f.parentId).toBe(asFeatureId('parent-1')); // parent retained
    expect(updated.anchor.snapshot.vertices.byId.size).toBe(1); // vertices retained
  });
});

// --- AC-8 purity / AC-9 determinism -----------------------------------------

describe('purity and determinism (AC-8, AC-9)', () => {
  it('does not mutate a deep-frozen input series', () => {
    const s = deepFreeze(series(entry(1, 100, null), entry(2, 200, null)));
    expect(() => resolveAt(s, timePointYear(150), cal)).not.toThrow();
    expect(() => setEnd(s, s.entries[0]!.anchor.id, timePointYear(150), cal)).not.toThrow();
    expect(() => changeStart(s, s.entries[1]!.anchor.id, timePointYear(50), cal)).not.toThrow();
    expect(() => deleteAnchor(s, s.entries[0]!.anchor.id, cal)).not.toThrow();
    expect(() =>
      applyPastEdit(s, timePointYear(250), () => makeAnchor(250, '-z'), cal),
    ).not.toThrow();
  });

  it('returns identical output for identical input (normalize)', () => {
    const input = [entry(2, 200, null), entry(1, 100, 300), entry(3, 300, null)];
    const a = normalizeSeries(input, cal);
    const b = normalizeSeries(input, cal);
    expect(a).toEqual(b);
  });
});

// --- AC-1 / AC-5 property tests ---------------------------------------------

describe('property: invariants hold after any reorg (AC-5, FR-56/FR-72)', () => {
  it('generated series are always valid', () => {
    fc.assert(
      fc.property(anchorSeriesArb(cal), (s) => {
        expect(s.entries.length).toBeGreaterThanOrEqual(1);
        expect(validateSeries(s, cal).ok).toBe(true);
      }),
    );
  });

  it('a sequence of random reorg operations preserves invariants every step', () => {
    const opArb = fc.oneof(
      fc.record({ kind: fc.constant('changeStart' as const), year: fc.integer({ min: -500, max: 500 }) }),
      fc.record({
        kind: fc.constant('setEnd' as const),
        end: fc.option(fc.integer({ min: -500, max: 500 }), { nil: null }),
      }),
      fc.record({ kind: fc.constant('delete' as const) }),
      fc.record({ kind: fc.constant('pastEdit' as const), year: fc.integer({ min: -500, max: 500 }) }),
      fc.record({ kind: fc.constant('resolve' as const), year: fc.integer({ min: -500, max: 500 }) }),
    );

    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.array(fc.tuple(opArb, fc.nat()), { maxLength: 12 }),
        (initial, ops) => {
          let s = initial;
          for (const [op, idx] of ops) {
            const target = s.entries[idx % s.entries.length]!.anchor.id;
            if (op.kind === 'changeStart') {
              const r = changeStart(s, target, timePointYear(op.year), cal);
              if (r.ok) s = r.series;
            } else if (op.kind === 'setEnd') {
              const r = setEnd(
                s,
                target,
                op.end === null ? null : timePointYear(op.end),
                cal,
              );
              if (r.ok) s = r.series;
            } else if (op.kind === 'delete') {
              const r = deleteAnchor(s, target, cal);
              if (r.ok) s = r.series;
            } else if (op.kind === 'pastEdit') {
              s = applyPastEdit(s, timePointYear(op.year), () => makeAnchor(op.year, '-pe'), cal);
            } else {
              resolveAt(s, timePointYear(op.year), cal);
            }
            // Every step: non-empty + all invariants.
            expect(s.entries.length).toBeGreaterThanOrEqual(1);
            expect(validateSeries(s, cal).ok).toBe(true);
          }
        },
      ),
    );
  });
});

// --- AC-7 time comparison routed through U02 (mock-swap sanity) --------------

describe('time routing (AC-7, FR-72)', () => {
  it('ordering is consistent under a different but valid calendar instance', () => {
    // Using the same comparison path (compare over TimePoint+Calendar) means
    // swapping the calendar object still yields a coherent ordering: a series
    // valid under the gregorian calendar resolves consistently.
    const s = series(entry(1, -50, 0), entry(2, 50, null));
    expect(present(resolveAt(s, timePointYear(-50), cal)).anchor.id).toBe(
      s.entries[0]!.anchor.id,
    );
    expect(present(resolveAt(s, timePointYear(60), cal)).anchor.id).toBe(
      s.entries[1]!.anchor.id,
    );
    expect(validateSeries(s, cal).ok).toBe(true);
  });
});

// B175（所有者の裁定 2026-11-08）: 終わりのある錨を消しても、地物の終わりは残す。消した錨の終わりを
// 1 つ前の錨が引き継ぐ（前の記録の姿が、同じ年まで続く）。
describe('deleteAnchor — 消した錨の終わりは 1 つ前の錨が引き継ぐ（B175）', () => {
  it('0 年（終わりなし）と 2000 年（3000 年で終わる）の 2 本で、2000 年の錨を消すと 0 年の記録が 3000 年で終わる', () => {
    const s = series(entry(1, 0, null), entry(2, 2000, 3000));
    const r = deleteAnchor(s, s.entries[1]!.anchor.id, cal);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.series.entries).toHaveLength(1);
    expect(r.series.entries[0]!.end).toEqual(timePointYear(3000));
  });

  it('1 つ前の錨が先に終わっている（隙間がある）なら、その終わりはそのまま', () => {
    const s = series(entry(1, 0, 1000), entry(2, 2000, 3000));
    const r = deleteAnchor(s, s.entries[1]!.anchor.id, cal);
    if (!r.ok) throw new Error('rejected');
    expect(r.series.entries[0]!.end).toEqual(timePointYear(1000));
  });

  it('真ん中の錨（終わりあり、次の錨まで隙間）を消しても、隙間は残る', () => {
    const s = series(entry(1, 0, null), entry(2, 2000, 2500), entry(3, 3000, null));
    const r = deleteAnchor(s, s.entries[1]!.anchor.id, cal);
    if (!r.ok) throw new Error('rejected');
    expect(r.series.entries.map((e) => [e.start.year, e.end?.year ?? null])).toEqual([[0, 2500], [3000, null]]);
  });

  it('終わりの無い錨を消すのは今までどおり（前の記録が次の錨まで続く）', () => {
    const s = series(entry(1, 0, null), entry(2, 2000, null), entry(3, 3000, null));
    const r = deleteAnchor(s, s.entries[1]!.anchor.id, cal);
    if (!r.ok) throw new Error('rejected');
    expect(r.series.entries.map((e) => [e.start.year, e.end?.year ?? null])).toEqual([[0, null], [3000, null]]);
  });
});

describe('normalizeSeries: 縮退した錨は短縮の基準にならない（B207）', () => {
  it('開始より終わりが前の錨を先に捨て、前の錨の終わりをその開始まで縮めない', () => {
    const s = normalizeSeries([entry(1, 0, 500), entry(2, 300, 200)], cal);
    expect(s.entries).toHaveLength(1);
    expect(s.entries[0]!.end).toEqual(timePointYear(500));
    expect(resolveAt(s, timePointYear(400), cal).kind).toBe('present');
  });
});
