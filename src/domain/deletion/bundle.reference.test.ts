// 束の組み立て（`deletionStateFromHistories`）を、素直な組み方と比べる（B177 の続き）。
//
// 素直な組み方: 錨の始まりの時刻ごとに、全部の系列を `resolveAt` で 1 本ずつ引き、その時刻に
// 効いている錨の地物と頂点を系列の順に並べる。区間の途中の束も同じ組み方で、錨の区間
// [始まり, 実際の終わり) の途中にある全系列の境目の時刻ごとに組む。
// 組み立てを速くしても（系列ごとの始まりの正規化を 1 回にする・頂点の表を読むときに組む）、
// 錨・出どころ・束の中の位置・束の地物と頂点（並びまで）・区間の途中の束が同じ文字列になることを見る。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { resolveAt } from '../anchor-series';
import type { Feature } from '../feature';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { compare, normalize } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertexStore, type Vertex } from '../vertex';

import { deletionStateFromHistories } from './bundle';
import { aggregate, history, leafTile, randomHistories } from './fixtures';

const calendar = getCalendar('gregorian');

/** 並びまで比べるための写し（Map は入れた順の組の並びにする）。 */
function dump(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v instanceof Map ? ['<Map>', ...(v as Map<unknown, unknown>).entries()] : v,
  );
}

/** 素直な組み方で、比べる中身を並べる。 */
function naive(histories: readonly FeatureHistory[]): unknown {
  const keyOf = (t: TimePoint): string => JSON.stringify(t);
  const sliceAt = (t: TimePoint): { snapshot: { features: Feature[]; vertices: unknown }; ranges: ({ from: number; to: number } | undefined)[] } => {
    const features: Feature[] = [];
    const vertices: Vertex[] = [];
    const ranges = histories.map((h) => {
      const r = resolveAt(h.series, t, calendar);
      if (r.kind !== 'present') return undefined;
      const from = features.length;
      features.push(...r.entry.anchor.snapshot.features);
      for (const v of r.entry.anchor.snapshot.vertices.byId.values()) vertices.push(v);
      return { from, to: features.length };
    });
    return { snapshot: { features, vertices: createVertexStore(vertices) }, ranges };
  };

  const bundleIndex = new Map<string, number>();
  const bundles: unknown[] = [];
  const anchors: unknown[] = [];
  const slots: unknown[] = [];
  const origins: unknown[] = [];
  const spans: { start: TimePoint; end: TimePoint | null }[] = [];
  histories.forEach((h, historyIndex) => {
    const entries = h.series.entries;
    entries.forEach((entry, entryIndex) => {
      const key = keyOf(entry.start);
      const slice = sliceAt(entry.start);
      if (!bundleIndex.has(key)) {
        bundleIndex.set(key, bundles.length);
        bundles.push(slice.snapshot);
      }
      const effective = resolveAt(h.series, entry.start, calendar);
      const range = slice.ranges[historyIndex];
      const onBundle = effective.kind === 'present' && effective.entry === entry && range !== undefined;
      anchors.push(entry.anchor);
      slots.push(onBundle ? { bundle: bundleIndex.get(key), from: range.from, to: range.to } : undefined);
      origins.push({ historyIndex, entryIndex });
      const next = entries[entryIndex + 1];
      const end =
        entry.end === null
          ? (next?.start ?? null)
          : next !== undefined && compare(next.start, entry.end, calendar) < 0
            ? next.start
            : entry.end;
      spans.push({ start: entry.start, end });
    });
  });

  const byKey = new Map<string, TimePoint>();
  for (const h of histories) {
    for (const e of h.series.entries) {
      byKey.set(keyOf(e.start), e.start);
      if (e.end !== null) byKey.set(keyOf(e.end), e.end);
    }
  }
  const boundaries = [...byKey.values()].sort((a, b) => compare(a, b, calendar));
  const interior = spans.map((span) => {
    const out: Feature[][] = [];
    for (const t of boundaries) {
      if (compare(t, span.start, calendar) <= 0) continue;
      if (span.end !== null && compare(t, span.end, calendar) >= 0) break;
      out.push(sliceAt(t).snapshot.features);
    }
    return out;
  });
  return { anchors, slots, origins, bundles, interior };
}

/** 本物の組み立ての結果を、{@link naive} と同じ形に並べる。 */
function actual(histories: readonly FeatureHistory[]): unknown {
  const { state, origins } = deletionStateFromHistories(histories, calendar);
  const bundling = state.bundling!;
  return {
    anchors: state.anchors,
    slots: bundling.slots,
    origins,
    bundles: bundling.bundles.map((b) => ({ features: b.features, vertices: b.vertices() })),
    interior: state.anchors.map((_, i) => bundling.interior?.(i) ?? []),
  };
}

/** 集約地物の子が自分の系列を持ち、始まりの年が系列ごとにずれる形（探針の小さい版）。 */
function nestedStaggered(): FeatureHistory[] {
  const out: FeatureHistory[] = [];
  const childIds: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const id = `c${String(i)}`;
    childIds.push(id);
    out.push(
      history(
        id,
        [0, 100, 200].map((base, a) => {
          const tile = leafTile(id, i * 20, 0, 10 + a, 10, 'P');
          return { year: base + (a > 0 ? i % 3 : 0), features: [tile.feature], vertices: tile.vertices };
        }),
      ),
    );
  }
  out.push(history('P', [{ year: 0, features: [aggregate('P', childIds)], vertices: [] }]));
  const loose = leafTile('L', 500, 0, 10, 10);
  out.push(history('L', [{ year: 50, end: 150, features: [loose.feature], vertices: loose.vertices }]));
  // 130 年は終わりだけの境目（どの錨も始まらないので、始まりの束が無い）。
  const short = leafTile('M', 600, 0, 10, 10);
  out.push(history('M', [{ year: 60, end: 130, features: [short.feature], vertices: short.vertices }]));
  return out;
}

describe('束の組み立てを、素直な組み方と比べる（B177）', () => {
  it('集約地物の子が自分の系列を持ち、始まりの年が系列ごとにずれる形', () => {
    const histories = nestedStaggered();
    expect(dump(actual(histories))).toBe(dump(naive(histories)));
  });

  it('でたらめに組んだ系列（並んでいない系列・同じ始まりの錨・「年」と「年 1 月」の書き分けを含む）', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 31 - 1 }), (seed) => {
        const histories = randomHistories(seed);
        expect(dump(actual(histories))).toBe(dump(naive(histories)));
      }),
      { numRuns: 500 },
    );
  });

  it('頂点の表は何度読んでも同じ表、区間の途中の束は始まりの束と同じ地物の列（掃除の覚えが当たる）', () => {
    const histories = nestedStaggered();
    const { state, origins } = deletionStateFromHistories(histories, calendar);
    const bundling = state.bundling!;
    for (const b of bundling.bundles) expect(b.vertices()).toBe(b.vertices());
    const indexOf = (historyIndex: number, entryIndex: number): number =>
      origins.findIndex((o) => o.historyIndex === historyIndex && o.entryIndex === entryIndex);
    // 系列 L（50〜150 年）の錨の区間の途中に、60 年（M の始まり）・100・101・102 年（子の錨の
    // 始まり）・130 年（M の終わり）が入る。
    const loose = indexOf(histories.length - 2, 0);
    const inside = bundling.interior!(loose);
    expect(inside).toHaveLength(5);
    // 100 年は c0 の 2 本目の錨の始まりの束がある。その地物の列そのものを返す。
    const c0second = indexOf(0, 1);
    const at100 = bundling.slots[c0second]!;
    expect(inside[1]).toBe(bundling.bundles[at100.bundle]!.features);
    // 始まりの束の無い 130 年も、錨をまたいで同じ列（c0 の 2 本目は 100〜200 年で、途中は 101・102・130・150 年）。
    const c0inside = bundling.interior!(c0second);
    expect(c0inside).toHaveLength(4);
    expect(c0inside[2]).toBe(inside[4]);
    // 何度引いても同じ列。
    expect(bundling.interior!(loose)[4]).toBe(inside[4]);
  });

  it('比べ方の確かめ: でたらめな系列は、並んでいない系列・同じ始まりの錨・書き分けた同じ時点を実際に作る', () => {
    let unsorted = 0;
    let tie = 0;
    let spelledTwice = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const histories = randomHistories(seed);
      const keysOfInstant = new Map<number, Set<string>>();
      for (const h of histories) {
        const starts = h.series.entries.map((e) => normalize(e.start, calendar) as number);
        if (starts.some((s, i) => i > 0 && s < starts[i - 1]!)) unsorted += 1;
        if (new Set(starts).size < starts.length) tie += 1;
        for (const e of h.series.entries) {
          const n = normalize(e.start, calendar) as number;
          const keys = keysOfInstant.get(n) ?? new Set<string>();
          keys.add(JSON.stringify(e.start));
          keysOfInstant.set(n, keys);
        }
      }
      if ([...keysOfInstant.values()].some((keys) => keys.size > 1)) spelledTwice += 1;
    }
    expect(unsorted).toBeGreaterThan(0);
    expect(tie).toBeGreaterThan(0);
    expect(spelledTwice).toBeGreaterThan(0);
  });
});
