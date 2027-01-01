// 二次錨の印（`AnchorEntry.secondary`）は、系列の操作で勝手に変わらない（B1520）。
//
// 期待する印は、実装の関数を使わずに、記録の中身（スナップショットの参照）ごとの表で持つ。
//   - 分ける・切る・つなぐ・戻す・開始や終わりを動かす操作は、中身の参照を保つので、印も元のまま。
//   - 見ている年への書き込みは、その年に記録があれば印を保ち、無ければ新しい歴史の錨を足す。
//   - 同じ id・同じ開始でぶつかる記録を正規化すると、残る記録は、どちらかが歴史の錨なら歴史の錨。

import { fcSeed } from '../test-setup';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { absorbRepeatedAnchors } from './affiliation/absorb-repeated-anchors';
import { keptFrom } from './affiliation/dissolved-direct-domain';
import { cutSeries, splitSeriesAt } from './affiliation/series-intervals';
import { createAnchor, createAnchorSnapshot, type Anchor, type AnchorSnapshot } from './anchor';
import {
  applyPastEdit,
  changeStart,
  copyAnchorEntry,
  createAnchorEntry,
  deleteAnchor,
  endTime,
  normalizeSeries,
  setEnd,
  setEndWithChildren,
  validateSeries,
  withEntryAnchor,
  withEntryEnd,
  withEntrySecondary,
  withEntrySnapshot,
  withEntryStart,
  type AnchorEntry,
  type AnchorSeries,
} from './anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from './attributes';
import { createCoordinate } from './coordinate';
import { createPointFeature } from './feature';
import { asAnchorId, asFeatureId, asVertexId } from './ids';
import { richValidProject } from './persistence/fixtures';
import type { DomainProject } from './persistence/serialize';
import { getCalendar } from './time/calendar';
import { timePointYear as y } from './time/time-point';
import { createVertex, createVertexStore } from './vertex';

const cal = getCalendar('gregorian');
const F = asFeatureId('f');
const G = asFeatureId('g');

/** 地物 `id` だけが載る記録の中身。呼ぶたびに新しい参照を返す。同じ `name` なら同じ内容。 */
function snapshotOf(id: typeof F, name: number): AnchorSnapshot {
  const vid = asVertexId(`v-${String(id)}`);
  const feature = createPointFeature(
    id,
    createBasicAttributes(`名前${String(name)}`, 0, 1),
    pointLineColorOf(createColorInfo(true, '#102030', '#405060', '#708090')),
    vid,
  );
  return createAnchorSnapshot([feature], createVertexStore([createVertex(vid, createCoordinate(10, 20))]));
}
let serial = 0;
const anchorOf = (id: typeof F, name: number): Anchor =>
  createAnchor(asAnchorId(`a-${String(id)}-${String((serial += 1))}`), snapshotOf(id, name));

interface EntrySpec {
  readonly year: number;
  readonly secondary: boolean;
  readonly end: 'none' | 'gapless' | 'gap' | 'stop';
  readonly name: number;
}
const YEAR = fc.integer({ min: -30, max: 30 }).map((n) => n * 10);
const specsArb: fc.Arbitrary<EntrySpec[]> = fc.uniqueArray(
  fc.record({
    year: YEAR,
    secondary: fc.boolean(),
    end: fc.constantFrom('none' as const, 'gapless' as const, 'gap' as const, 'stop' as const),
    name: fc.integer({ min: 0, max: 2 }),
  }),
  { minLength: 1, maxLength: 6, selector: (s) => s.year },
);
function seriesOf(id: typeof F, specs: readonly EntrySpec[]): AnchorSeries {
  const sorted = [...specs].sort((a, b) => a.year - b.year);
  return normalizeSeries(sorted.map((s, i) => {
    const next = sorted[i + 1]?.year;
    const end =
      next === undefined ? (s.end === 'stop' ? y(s.year + 5) : null)
      : s.end === 'gapless' ? y(next)
      : s.end === 'gap' ? y(s.year + 5)
      : null;
    return withEntrySecondary(createAnchorEntry(anchorOf(id, s.name), y(s.year), end), s.secondary);
  }), cal);
}

type Op =
  | { readonly kind: 'reorder' }
  | { readonly kind: 'edit'; readonly year: number; readonly name: number }
  | { readonly kind: 'move'; readonly pick: number; readonly to: number }
  | { readonly kind: 'end'; readonly pick: number; readonly end: number | null }
  | { readonly kind: 'endMark'; readonly pick: number; readonly marked: boolean }
  | { readonly kind: 'delete'; readonly pick: number }
  | { readonly kind: 'split'; readonly year: number }
  | { readonly kind: 'cut'; readonly from: number; readonly length: number | null }
  | { readonly kind: 'absorb'; readonly sinceRemembered: boolean }
  | { readonly kind: 'remember' }
  | { readonly kind: 'restore'; readonly from: number };
const HALF_YEAR = fc.integer({ min: -62, max: 62 }).map((n) => n * 5);
const PICK = fc.nat({ max: 20 });
const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.constant<Op>({ kind: 'reorder' }),
  fc.record({ kind: fc.constant('edit' as const), year: HALF_YEAR, name: fc.integer({ min: 0, max: 2 }) }),
  fc.record({ kind: fc.constant('move' as const), pick: PICK, to: HALF_YEAR }),
  fc.record({ kind: fc.constant('end' as const), pick: PICK, end: fc.option(HALF_YEAR, { nil: null }) }),
  fc.record({ kind: fc.constant('endMark' as const), pick: PICK, marked: fc.boolean() }),
  fc.record({ kind: fc.constant('delete' as const), pick: PICK }),
  fc.record({ kind: fc.constant('split' as const), year: HALF_YEAR }),
  fc.record({ kind: fc.constant('cut' as const), from: HALF_YEAR, length: fc.option(fc.integer({ min: 1, max: 12 }).map((n) => n * 5), { nil: null }) }),
  fc.record({ kind: fc.constant('absorb' as const), sinceRemembered: fc.boolean() }),
  fc.constant<Op>({ kind: 'remember' }),
  fc.record({ kind: fc.constant('restore' as const), from: HALF_YEAR }),
);

const projectOf = (own: AnchorSeries, other: AnchorSeries): DomainProject => ({
  ...richValidProject(),
  histories: [{ featureId: F, series: own }, { featureId: G, series: other }],
});
const text = (series: AnchorSeries): string =>
  series.entries.map((e) => `${String(e.start.year)}${e.secondary ? '二' : '歴'}${e.end === null ? '' : `〜${String(e.end.year)}`}`).join(' ');

describe('系列の操作を重ねても、二次錨の印は勝手に変わらない', () => {
  it('分ける・切る・つなぐ・戻す・動かす・書き込むを重ねても、記録の中身ごとの印が保たれる', () => {
    const seen = new Set<string>();
    fc.assert(
      fc.property(specsArb, specsArb, fc.array(opArb, { minLength: 1, maxLength: 14 }), (specs, otherSpecs, ops) => {
        let series = seriesOf(F, specs);
        const other = seriesOf(G, otherSpecs);
        /** 記録の中身（参照）ごとの、あるべき印。 */
        const marks = new Map<AnchorSnapshot, boolean>();
        for (const e of [...series.entries, ...other.entries]) marks.set(e.anchor.snapshot, e.secondary);
        let remembered = series;
        const expectMarksKept = (entries: readonly AnchorEntry[], op: Op): void => {
          for (const e of entries) {
            const want = marks.get(e.anchor.snapshot);
            if (want !== e.secondary) {
              throw new Error(`${JSON.stringify(op)} の後、${String(e.start.year)}年の記録の印が ${String(want)} でなく ${String(e.secondary)}: ${text({ entries })}`);
            }
          }
        };
        for (const op of ops) {
          const picked = 'pick' in op ? series.entries[op.pick % series.entries.length]! : undefined;
          let next: AnchorSeries = series;
          switch (op.kind) {
            case 'reorder':
              next = normalizeSeries([...series.entries].reverse(), cal);
              break;
            case 'edit': {
              const written = anchorOf(F, op.name);
              const existing = series.entries.find((e) => e.start.year === op.year);
              // その年に記録があれば、中身だけが替わって印は元のまま。無ければ、新しい歴史の錨。
              marks.set(written.snapshot, existing?.secondary ?? false);
              next = applyPastEdit(series, y(op.year), () => written, cal);
              break;
            }
            case 'move': {
              const r = changeStart(series, picked!.anchor.id, y(op.to), cal);
              if (r.ok) next = r.series;
              break;
            }
            case 'end': {
              const r = setEnd(series, picked!.anchor.id, op.end === null ? null : y(op.end), cal);
              if (r.ok) next = r.series;
              break;
            }
            case 'endMark':
              next = setEndWithChildren(series, picked!.end === null ? picked!.start : endTime(picked!.end), op.marked, cal);
              break;
            case 'delete': {
              const r = deleteAnchor(series, picked!.anchor.id, cal);
              if (r.ok) next = r.series;
              break;
            }
            case 'split':
              next = splitSeriesAt(series, F, y(op.year), cal);
              break;
            case 'cut': {
              const cut = cutSeries(series, F, [{ start: y(op.from), end: op.length === null ? null : y(op.from + op.length) }], cal);
              if (cut.entries.length > 0) next = cut;
              break;
            }
            case 'absorb':
              next = absorbRepeatedAnchors(series, F, cal, op.sinceRemembered ? remembered : undefined);
              break;
            case 'remember':
              remembered = series;
              break;
            case 'restore': {
              const kept = keptFrom(projectOf(remembered, other), projectOf(series, other), y(op.from), cal);
              const untouched = kept.histories.find((h) => h.featureId === G);
              expect(untouched?.series).toBe(other);
              const own = kept.histories.find((h) => h.featureId === F);
              if (own !== undefined) next = own.series;
              break;
            }
          }
          expectMarksKept(next.entries, op);
          expect(validateSeries(next, cal)).toEqual({ ok: true });
          if (next !== series) seen.add(op.kind);
          series = next;
        }
      }),
      { numRuns: 400, seed: fcSeed(1520) },
    );
    // どの操作も、系列を変える形で 1 回は通っている（空振りの検査にしない）。
    expect([...seen].sort()).toEqual(['absorb', 'cut', 'delete', 'edit', 'end', 'endMark', 'move', 'reorder', 'restore', 'split']);
  });

  it('二次錨と歴史の錨が混ざった系列で、印の付いた記録が最後まで残る例がある（表の比べが空振りでない）', () => {
    const series = seriesOf(F, [
      { year: 0, secondary: false, end: 'none', name: 0 },
      { year: 100, secondary: true, end: 'none', name: 1 },
      { year: 200, secondary: false, end: 'stop', name: 2 },
    ]);
    const split = splitSeriesAt(series, F, y(150), cal);
    expect(text(split)).toBe('0歴 100二 150二 200歴〜205');
    expect(text(splitSeriesAt(series, F, y(50), cal))).toBe('0歴 50歴 100二 200歴〜205');
    expect(text(cutSeries(split, F, [{ start: y(120), end: y(130) }, { start: y(160), end: y(170) }], cal)))
      .toBe('0歴 100二〜120 130二 150二〜160 170二 200歴〜205');
    expect(text(absorbRepeatedAnchors(split, F, cal, undefined))).toBe('0歴 100二 200歴〜205');
    const moved = changeStart(split, split.entries[1]!.anchor.id, y(90), cal);
    expect(moved.ok && text(moved.series)).toBe('0歴 90二 150二 200歴〜205');
    const ended = setEnd(split, split.entries[2]!.anchor.id, y(180), cal);
    expect(ended.ok && text(ended.series)).toBe('0歴 100二 150二〜180 200歴〜205');
    const deleted = deleteAnchor(split, split.entries[0]!.anchor.id, cal);
    expect(deleted.ok && text(deleted.series)).toBe('100二 150二 200歴〜205');
    // 見ている年への書き込み: 記録のある年は印を保ち、無い年には歴史の錨を足す。
    expect(text(applyPastEdit(series, y(100), () => anchorOf(F, 0), cal))).toBe('0歴 100二 200歴〜205');
    expect(text(applyPastEdit(series, y(120), () => anchorOf(F, 0), cal))).toBe('0歴 100二 120歴 200歴〜205');
  });
});

describe('確定の前の記録へ戻す処理は、印も確定の前へ戻す', () => {
  const specs: EntrySpec[] = [
    { year: 0, secondary: false, end: 'none', name: 0 },
    { year: 100, secondary: true, end: 'none', name: 1 },
    { year: 200, secondary: false, end: 'none', name: 2 },
  ];
  const other = seriesOf(G, [{ year: 0, secondary: true, end: 'none', name: 0 }]);
  const before = seriesOf(F, specs);
  const flipped = (series: AnchorSeries, year: number): AnchorSeries =>
    ({ entries: series.entries.map((e) => (e.start.year === year ? withEntrySecondary(e, !e.secondary) : e)) });
  const restored = (after: AnchorSeries, from: number): string =>
    text(keptFrom(projectOf(before, other), projectOf(after, other), y(from), cal).histories.find((h) => h.featureId === F)!.series);

  it('戻す年からの記録は、中身が同じで印だけが違っても、確定の前の印になる', () => {
    expect(text(before)).toBe('0歴 100二 200歴');
    expect(restored(flipped(before, 200), 150)).toBe('0歴 100二 150二 200歴');
    expect(restored(flipped(before, 100), 50)).toBe('0歴 50歴 100二 200歴');
  });

  it('戻す年より古い記録の印は、確定の後のまま', () => {
    expect(restored(flipped(flipped(before, 0), 200), 150)).toBe('0二 100二 150二 200歴');
  });
});

describe('記録を写す関数は、印を元の記録から運ぶ', () => {
  const source = withEntrySecondary(createAnchorEntry(anchorOf(F, 0), y(100), y(200)), true);

  it('新しく作る記録は歴史の錨', () => {
    expect(createAnchorEntry(anchorOf(F, 0), y(0)).secondary).toBe(false);
  });

  it.each([
    ['開始を替える', (e: AnchorEntry) => withEntryStart(e, y(50))],
    ['終わりを替える', (e: AnchorEntry) => withEntryEnd(e, null)],
    ['錨を替える', (e: AnchorEntry) => withEntryAnchor(e, anchorOf(F, 1))],
    ['中身を替える', (e: AnchorEntry) => withEntrySnapshot(e, snapshotOf(F, 1))],
    ['錨・開始・終わりを替えて写す', (e: AnchorEntry) => copyAnchorEntry(e, anchorOf(F, 1), y(300), null)],
  ])('%s', (_name, copy) => {
    expect(copy(source).secondary).toBe(true);
    expect(copy(withEntrySecondary(source, false)).secondary).toBe(false);
  });

  it('印を替える関数は、変わらなければ同じ値を返す', () => {
    expect(withEntrySecondary(source, true)).toBe(source);
    expect(withEntrySecondary(source, false)).toEqual({ ...source, secondary: false });
  });
});

describe('正規化でぶつかった記録は、どちらかが歴史の錨なら歴史の錨', () => {
  const at = (year: number, secondary: boolean, id?: string): AnchorEntry => {
    const anchor = anchorOf(F, 0);
    return withEntrySecondary(createAnchorEntry(id === undefined ? anchor : createAnchor(asAnchorId(id), anchor.snapshot), y(year)), secondary);
  };

  it('同じ開始: 中身は後のもの、印はどちらかが歴史の錨なら歴史の錨', () => {
    const cases: [boolean, boolean, boolean][] = [[true, true, true], [true, false, false], [false, true, false], [false, false, false]];
    for (const [first, later, want] of cases) {
      const [a, b] = [at(100, first), at(100, later)];
      const out = normalizeSeries([a, b], cal).entries;
      expect(out).toHaveLength(1);
      expect(out[0]!.anchor).toBe(b.anchor);
      expect(out[0]!.secondary).toBe(want);
    }
  });

  it('同じ id: 中身は後のもの、印はどちらかが歴史の錨なら歴史の錨', () => {
    const cases: [boolean, boolean, boolean][] = [[true, true, true], [true, false, false], [false, true, false], [false, false, false]];
    for (const [first, later, want] of cases) {
      const [a, b] = [at(100, first, 'same'), at(300, later, 'same')];
      const out = normalizeSeries([a, at(200, true), b], cal).entries;
      expect(out.map((e) => e.start.year)).toEqual([200, 300]);
      expect(out[1]!.anchor).toBe(b.anchor);
      expect(out.map((e) => e.secondary)).toEqual([true, want]);
    }
  });

  it('ぶつからない記録は、同じ参照のまま返す', () => {
    const entries = [at(100, true), at(200, false), at(300, true)];
    expect(normalizeSeries(entries, cal).entries.every((e, i) => e === entries[i])).toBe(true);
  });

  it('ばらばらの入力でも、残る記録の印は、ぶつかった記録の全部が二次錨のときだけ二次錨', () => {
    const rawArb = fc.array(
      fc.record({ id: fc.integer({ min: 0, max: 5 }), year: fc.integer({ min: 0, max: 5 }), secondary: fc.boolean(), ends: fc.boolean() }),
      { minLength: 1, maxLength: 10 },
    );
    fc.assert(
      fc.property(rawArb, (raw) => {
        const entries = raw.map((r) => withEntrySecondary(
          createAnchorEntry(createAnchor(asAnchorId(`id-${String(r.id)}`), snapshotOf(F, 0)), y(r.year * 10), r.ends ? y(r.year * 10 + 5) : null),
          r.secondary,
        ));
        // 実装を使わない期待値。id ごとに最後のものを残し（並びは最初に現れた順）、開始ごとに最後のものを残す。
        const byId = new Map<number, { year: number; secondary: boolean }>();
        for (const r of raw) {
          const earlier = byId.get(r.id);
          byId.set(r.id, { year: r.year, secondary: r.secondary && (earlier?.secondary ?? true) });
        }
        const byYear = new Map<number, { id: number; secondary: boolean }>();
        for (const [id, { year, secondary }] of byId) {
          const earlier = byYear.get(year);
          byYear.set(year, { id, secondary: secondary && (earlier?.secondary ?? true) });
        }
        const want = [...byYear].sort(([a], [b]) => a - b).map(([year, { id, secondary }]) => [`id-${String(id)}`, year * 10, secondary]);
        const got = normalizeSeries(entries, cal).entries.map((e) => [String(e.anchor.id), e.start.year, e.secondary]);
        expect(got).toEqual(want);
      }),
      { numRuns: 300, seed: fcSeed(1521) },
    );
  });
});
