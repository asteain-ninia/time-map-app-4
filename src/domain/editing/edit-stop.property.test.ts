// 編集が止まる年（`edit-stop.ts`）の性質。
//
//   - 止まる年は、必ず見ている年より新しい。原因は、その年に始まる歴史の錨（二次錨ではない）。
//   - 愚直な版（頂点ごとに、全部の記録を歩く）と答えが同じ。愚直な版は、`edit-stop.ts` と `resolveAt` を使わない。
//   - 地物の並び順に依らない。
//   - 二次錨を足しても消しても、答えは変わらない。足し消しするのは、次のどちらかに限る。
//       - 見ている年より新しい年の二次錨（引く頂点は何でもよい）。
//       - 見ている年か、それより古い年に、その年に効いている記録と同じ中身で足す二次錨。
//     見ている年か、それより古い年に、中身の違う二次錨を足し消しすると、その年に頂点を引いている地物が変わるので、
//     答えが変わってよい。
//
// この 1 本だけ走らせる:
//   npx vitest run src/domain/editing/edit-stop.property.test.ts

import { fcSeed } from '../../test-setup';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import {
  copyAnchorEntry,
  createAnchorEntry,
  endTime,
  resolveAt,
  validateSeries,
  withEntrySecondary,
  type AnchorEntry,
} from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createLeafFeature, referencedVertexIds } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId, type VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { compare } from '../time/normalized';
import { timePointYear as y, type TimePoint } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';

import { featureEditStop, vertexEditStops, type EditStop } from './edit-stop';

const cal = getCalendar('gregorian');
const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
const VERTICES = ['v0', 'v1', 'v2', 'v3', 'v4', 'v5'].map(asVertexId);
const FEATURES = ['a', 'b', 'c', 'd', 'e'];

/** 記録 1 本の材料。`gap` が真なら、次の記録の手前で終わる（途切れができる）。 */
interface RecSpec {
  readonly year: number;
  readonly secondary: boolean;
  readonly gap: boolean;
  readonly cites: readonly VertexId[];
}
const citesArb = fc.subarray(VERTICES, { maxLength: 4 });
const recArb: fc.Arbitrary<RecSpec> = fc.record({
  year: fc.integer({ min: -5, max: 5 }).map((n) => n * 10),
  secondary: fc.boolean(),
  gap: fc.boolean(),
  cites: citesArb,
});
/** 系列の並びは、地物の id の順とは別に混ぜる。 */
const projectArb = fc
  .shuffledSubarray(FEATURES, { minLength: 1 })
  .chain((names) =>
    fc.tuple(
      ...names.map((name) =>
        fc
          .uniqueArray(recArb, { minLength: 1, maxLength: 6, selector: (r) => r.year })
          .map((recs) => historyOf(name, recs)),
      ),
    ),
  );
/** 見ている年。記録の開始ちょうどの年と、間の年の両方を出す。 */
const timeArb = fc.integer({ min: -11, max: 11 }).map((n) => y(n * 5));

let serial = 0;
function entryOf(name: string, { year, secondary, gap, cites }: RecSpec): AnchorEntry {
  const feature = createLeafFeature(
    asFeatureId(name),
    createBasicAttributes(name, 0, 0),
    color,
    createShape([createTerritoryRing(asRingId(`r-${name}`), cites)]),
  );
  const vertices = createVertexStore(cites.map((v, i) => createVertex(v, { lon: i + year, lat: i })));
  const anchor = createAnchor(asAnchorId(`${name}-${String((serial += 1))}`), createAnchorSnapshot([feature], vertices));
  return withEntrySecondary(createAnchorEntry(anchor, y(year), gap ? y(year + 5) : null), secondary);
}
function historyOf(name: string, recs: readonly RecSpec[]): FeatureHistory {
  const entries = [...recs].sort((p, q) => p.year - q.year).map((r) => entryOf(name, r));
  return { featureId: asFeatureId(name), series: { entries } };
}
const sorted = (entries: readonly AnchorEntry[]): AnchorEntry[] =>
  [...entries].sort((p, q) => compare(p.start, q.start, cal));

/** 比べる形。止まる年と、原因の（地物, 歴史の錨）の並び。 */
type Shown = { at: TimePoint; causes: string[] } | null;
const shown = (stop: EditStop | null | undefined): Shown =>
  stop === null || stop === undefined
    ? null
    : { at: stop.at, causes: stop.causes.map((c) => `${String(c.featureId)}/${String(c.anchorId)}`) };
const vertexStops = (histories: readonly FeatureHistory[], time: TimePoint): Shown[] => {
  const stops = vertexEditStops(histories, VERTICES, time, cal);
  return VERTICES.map((v) => shown(stops.get(v)));
};

// ---- 愚直な版 ----

const cites = (entry: AnchorEntry, v: VertexId): boolean =>
  entry.anchor.snapshot.features.some((f) => referencedVertexIds(f).includes(v));

/** `time` に効いている記録。開始が `time` より新しくない記録のうちいちばん新しく、終わりが `time` より新しいもの。 */
function recordAt(entries: readonly AnchorEntry[], time: TimePoint): AnchorEntry | undefined {
  let now: AnchorEntry | undefined;
  for (const e of entries) {
    if (compare(e.start, time, cal) > 0) continue;
    if (now === undefined || compare(e.start, now.start, cal) > 0) now = e;
  }
  if (now === undefined || now.end === null) return now;
  return compare(endTime(now.end), time, cal) > 0 ? now : undefined;
}

/** `time` より新しい歴史の錨を、古い順に。 */
const laterAnchors = (entries: readonly AnchorEntry[], time: TimePoint): AnchorEntry[] =>
  sorted(entries.filter((e) => !e.secondary && compare(e.start, time, cal) > 0));

interface Candidate {
  readonly featureId: FeatureId;
  readonly entry: AnchorEntry;
}
function oldest(candidates: readonly Candidate[]): Shown {
  if (candidates.length === 0) return null;
  const at = candidates.map((c) => c.entry.start).reduce((p, q) => (compare(p, q, cal) <= 0 ? p : q));
  const keys = candidates
    .filter((c) => compare(c.entry.start, at, cal) === 0)
    .map((c) => `${String(c.featureId)}/${String(c.entry.anchor.id)}`);
  return { at, causes: [...new Set(keys)].sort() };
}
function naiveVertexStop(histories: readonly FeatureHistory[], v: VertexId, time: TimePoint): Shown {
  const candidates: Candidate[] = [];
  for (const { featureId, series } of histories) {
    const now = recordAt(series.entries, time);
    const later = laterAnchors(series.entries, time);
    if (now !== undefined && cites(now, v) && later.length > 0) candidates.push({ featureId, entry: later[0]! });
    for (const entry of later) if (cites(entry, v)) candidates.push({ featureId, entry });
  }
  return oldest(candidates);
}
function naiveFeatureStop(histories: readonly FeatureHistory[], ids: readonly FeatureId[], time: TimePoint): Shown {
  return oldest(
    histories
      .filter((h) => ids.includes(h.featureId))
      .flatMap(({ featureId, series }) => laterAnchors(series.entries, time).slice(0, 1).map((entry) => ({ featureId, entry }))),
  );
}

// ---- 二次錨の足し消し ----

/** 足す二次錨。年は、材料の記録の開始（10 の倍数）と重ならない。 */
interface ExtraSpec {
  readonly feature: number;
  readonly year: number;
  readonly cites: readonly VertexId[];
}
const extrasArb: fc.Arbitrary<ExtraSpec[]> = fc.array(
  fc.record({
    feature: fc.nat(FEATURES.length - 1),
    year: fc.integer({ min: -6, max: 5 }).map((n) => n * 10 + 7),
    cites: citesArb,
  }),
  { maxLength: 8 },
);

function withExtraSecondaries(
  histories: readonly FeatureHistory[],
  extras: readonly ExtraSpec[],
  time: TimePoint,
): FeatureHistory[] {
  return histories.map((history, i) => {
    let entries = history.series.entries;
    for (const extra of extras) {
      if (extra.feature % histories.length !== i) continue;
      const start = y(extra.year);
      if (entries.some((e) => compare(e.start, start, cal) === 0)) continue;
      if (compare(start, time, cal) > 0) {
        const added = entryOf(String(history.featureId), { ...extra, secondary: true, gap: false });
        entries = sorted([...entries, added]);
        continue;
      }
      // 対象の年か、それより古い年には、その年に有効な記録と同じ内容で追加する。存在しない年には
      // 追加しない。
      const source = recordAt(entries, start);
      if (source === undefined) continue;
      const anchor = createAnchor(asAnchorId(`x-${String((serial += 1))}`), source.anchor.snapshot);
      entries = sorted([...entries, withEntrySecondary(copyAnchorEntry(source, anchor, start, source.end), true)]);
    }
    return { ...history, series: { entries } };
  });
}

/** 対象の年より新しい二次錨をすべて削除する。記録が残らない系列は、系列ごと削除する。 */
function withoutLaterSecondaries(histories: readonly FeatureHistory[], time: TimePoint): FeatureHistory[] {
  return histories
    .map((history) => ({
      ...history,
      series: { entries: history.series.entries.filter((e) => !e.secondary || compare(e.start, time, cal) <= 0) },
    }))
    .filter((history) => history.series.entries.length > 0);
}

describe('編集が止まる年の性質', () => {
  it('材料の系列は、系列の条件を満たす（足した後も）', () => {
    fc.assert(
      fc.property(projectArb, extrasArb, timeArb, (histories, extras, time) => {
        for (const { series } of [...histories, ...withExtraSecondaries(histories, extras, time)]) {
          expect(validateSeries(series, cal)).toEqual({ ok: true });
        }
      }),
      { seed: fcSeed(0x1520_0401) },
    );
  });

  it('止まる年は見ている年より新しく、原因はその年に始まる歴史の錨', () => {
    fc.assert(
      fc.property(projectArb, timeArb, (histories, time) => {
        const stops = [
          ...vertexEditStops(histories, VERTICES, time, cal).values(),
          ...histories.flatMap((h) => featureEditStop(histories, [h.featureId], time, cal) ?? []),
        ];
        for (const stop of stops) {
          expect(compare(stop.at, time, cal)).toBe(1);
          expect(stop.causes.length).toBeGreaterThan(0);
          for (const cause of stop.causes) {
            const series = histories.find((h) => h.featureId === cause.featureId)?.series;
            const entry = series?.entries.find((e) => e.anchor.id === cause.anchorId);
            expect(entry?.secondary).toBe(false);
            expect(entry?.start).toBe(cause.start);
            expect(compare(cause.start, stop.at, cal)).toBe(0);
          }
        }
      }),
      { seed: fcSeed(0x1520_0402) },
    );
  });

  it('愚直な版と答えが同じ（頂点）', () => {
    fc.assert(
      fc.property(projectArb, timeArb, (histories, time) => {
        expect(vertexStops(histories, time)).toEqual(VERTICES.map((v) => naiveVertexStop(histories, v, time)));
        // 愚直な版の「効いている記録」は、本体の読み方と同じ記録を指す。
        for (const { series } of histories) {
          const now = resolveAt(series, time, cal);
          expect(now.kind === 'present' ? now.entry : undefined).toBe(recordAt(series.entries, time));
        }
      }),
      { seed: fcSeed(0x1520_0403) },
    );
  });

  it('愚直な版と答えが同じ（地物の項目。系列を 1 つ渡しても、いくつか渡しても）', () => {
    fc.assert(
      fc.property(projectArb, timeArb, fc.subarray(FEATURES.map(asFeatureId)), (histories, time, ids) => {
        expect(shown(featureEditStop(histories, ids, time, cal))).toEqual(naiveFeatureStop(histories, ids, time));
        for (const { featureId } of histories) {
          expect(shown(featureEditStop(histories, [featureId], time, cal))).toEqual(
            naiveFeatureStop(histories, [featureId], time),
          );
        }
      }),
      { seed: fcSeed(0x1520_0404) },
    );
  });

  it('地物の並び順にも、頂点を渡す順にも依らない', () => {
    const shuffledArb = projectArb.chain((histories) =>
      fc.tuple(fc.constant(histories), fc.shuffledSubarray(histories, { minLength: histories.length })),
    );
    fc.assert(
      fc.property(
        shuffledArb,
        fc.shuffledSubarray(VERTICES, { minLength: VERTICES.length }),
        timeArb,
        ([histories, shuffled], vertices, time) => {
          expect(vertexStops(shuffled, time)).toEqual(vertexStops(histories, time));
          const inOtherOrder = vertexEditStops(shuffled, vertices, time, cal);
          expect(VERTICES.map((v) => shown(inOtherOrder.get(v)))).toEqual(vertexStops(histories, time));
          const ids = histories.map((h) => h.featureId);
          expect(shown(featureEditStop(shuffled, [...ids].reverse(), time, cal))).toEqual(
            shown(featureEditStop(histories, ids, time, cal)),
          );
        },
      ),
      { seed: fcSeed(0x1520_0405) },
    );
  });

  it('二次錨を足しても消しても、答えは変わらない', () => {
    fc.assert(
      fc.property(projectArb, extrasArb, timeArb, (histories, extras, time) => {
        const expected = vertexStops(histories, time);
        const added = withExtraSecondaries(histories, extras, time);
        expect(vertexStops(added, time)).toEqual(expected);
        expect(vertexStops(withoutLaterSecondaries(histories, time), time)).toEqual(expected);
        expect(vertexStops(withoutLaterSecondaries(added, time), time)).toEqual(expected);
        for (const { featureId } of histories) {
          const own = shown(featureEditStop(histories, [featureId], time, cal));
          expect(shown(featureEditStop(added, [featureId], time, cal))).toEqual(own);
          expect(shown(featureEditStop(withoutLaterSecondaries(histories, time), [featureId], time, cal))).toEqual(own);
        }
      }),
      { seed: fcSeed(0x1520_0406) },
    );
  });
});
