// 二次錨の印（`AnchorEntry.secondary`）は、系列の操作で勝手に変わらない（B1520）。
//
// 期待する印は、操作の前の系列から、記録の始まる年ごとに決める。
//   - 切る・つなぐ・戻す・終わりを動かす操作は、もうある記録の印を変えない。
//   - 足す記録（見ている年への書き込みで足す記録・分けてできた新しい側）の印は、書き込む理由で決まる
//     （`anchor-write-reason.ts`）。
//   - ユーザーの編集は、その年の記録を歴史の錨にする。アプリの都合の書き込みは、もうある記録の印を
//     変えない。開始年を動かした記録は歴史の錨になる。
//   - 同じ id・同じ開始でぶつかる記録を正規化すると、残る記録は、どちらかが歴史の錨なら歴史の錨。

import { fcSeed } from '../test-setup';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { absorbRepeatedAnchors } from './affiliation/absorb-repeated-anchors';
import { keptFrom } from './affiliation/dissolved-direct-domain';
import { cutSeries, splitSeriesAt } from './affiliation/series-intervals';
import { createAnchor, createAnchorSnapshot, type Anchor, type AnchorSnapshot } from './anchor';
import { WRITE_REASON_RULES, addsSecondary, isUserWrite, type WriteReason } from './anchor-write-reason';
import {
  applyPastEdit,
  changeStart,
  copyAnchorEntry,
  createAnchorEntry,
  createEntryFor,
  deleteAnchor,
  endTime,
  normalizeSeries,
  setEnd,
  setEndWithChildren,
  splitOffEntry,
  validateSeries,
  withEntryAnchor,
  withEntryEnd,
  withEntrySecondary,
  withEntrySnapshot,
  withEntryStart,
  withWriteMark,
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

/** 地物 `id` だけを含む記録内容。呼ぶたびに新しい参照を返す。同じ `name` なら同じ内容。 */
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
  | { readonly kind: 'edit'; readonly year: number; readonly pick: number; readonly onRecord: boolean; readonly name: number; readonly reason: WriteReason }
  | { readonly kind: 'move'; readonly pick: number; readonly to: number }
  | { readonly kind: 'end'; readonly pick: number; readonly end: number | null }
  | { readonly kind: 'endMark'; readonly pick: number; readonly marked: boolean }
  | { readonly kind: 'delete'; readonly pick: number }
  | { readonly kind: 'split'; readonly year: number; readonly reason: WriteReason }
  | { readonly kind: 'cut'; readonly from: number; readonly length: number | null }
  | { readonly kind: 'absorb'; readonly sinceRemembered: boolean }
  | { readonly kind: 'remember' }
  | { readonly kind: 'restore'; readonly from: number; readonly reason: WriteReason };
/** ユーザーの編集・境のための二次錨・歴史の錨のままにするアプリの書き込みを、1 つずつ。 */
const REASON = fc.constantFrom<WriteReason>('userEdit', 'sharedVertexMoved', 'overlapTrimmed');
const HALF_YEAR = fc.integer({ min: -62, max: 62 }).map((n) => n * 5);
const PICK = fc.nat({ max: 20 });
const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.constant<Op>({ kind: 'reorder' }),
  // 半分は、もうある記録の年へ書き込む。
  fc.record({ kind: fc.constant('edit' as const), year: HALF_YEAR, pick: PICK, onRecord: fc.boolean(), name: fc.integer({ min: 0, max: 2 }), reason: REASON }),
  fc.record({ kind: fc.constant('move' as const), pick: PICK, to: HALF_YEAR }),
  fc.record({ kind: fc.constant('end' as const), pick: PICK, end: fc.option(HALF_YEAR, { nil: null }) }),
  fc.record({ kind: fc.constant('endMark' as const), pick: PICK, marked: fc.boolean() }),
  fc.record({ kind: fc.constant('delete' as const), pick: PICK }),
  fc.record({ kind: fc.constant('split' as const), year: HALF_YEAR, reason: REASON }),
  fc.record({ kind: fc.constant('cut' as const), from: HALF_YEAR, length: fc.option(fc.integer({ min: 1, max: 12 }).map((n) => n * 5), { nil: null }) }),
  fc.record({ kind: fc.constant('absorb' as const), sinceRemembered: fc.boolean() }),
  fc.constant<Op>({ kind: 'remember' }),
  fc.record({ kind: fc.constant('restore' as const), from: HALF_YEAR, reason: REASON }),
);

const projectOf = (own: AnchorSeries, other: AnchorSeries): DomainProject => ({
  ...richValidProject(),
  histories: [{ featureId: F, series: own }, { featureId: G, series: other }],
});
const text = (series: AnchorSeries): string =>
  series.entries.map((e) => `${String(e.start.year)}${e.secondary ? '二' : '歴'}${e.end === null ? '' : `〜${String(e.end.year)}`}`).join(' ');

/** 記録の始まる年ごとの印。 */
const marksByYear = (series: AnchorSeries): Map<number, boolean> => new Map(series.entries.map((e) => [e.start.year, e.secondary]));
/** `year` に効いている（`year` 以前に始まる最後の）記録の印。 */
const markCovering = (series: AnchorSeries, year: number): boolean | undefined =>
  series.entries.filter((e) => e.start.year <= year).at(-1)?.secondary;

describe('系列の操作を重ねても、二次錨の印は勝手に変わらない', () => {
  it('分ける・切る・つなぐ・戻す・動かす・書き込むを重ねても、記録の印は、理由のある書き込みでだけ変わる', () => {
    const seen = new Set<string>();
    const written = new Set<string>();
    fc.assert(
      fc.property(specsArb, specsArb, fc.array(opArb, { minLength: 1, maxLength: 14 }), (specs, otherSpecs, ops) => {
        let series = seriesOf(F, specs);
        const other = seriesOf(G, otherSpecs);
        let remembered = series;
        for (const op of ops) {
          const picked = 'pick' in op ? series.entries[op.pick % series.entries.length]! : undefined;
          let next: AnchorSeries = series;
          /** 操作の後の、記録の始まる年ごとの、あるべき印。 */
          let want = marksByYear(series);
          switch (op.kind) {
            case 'reorder':
              next = normalizeSeries([...series.entries].reverse(), cal);
              break;
            case 'edit': {
              const year = op.onRecord ? picked!.start.year : op.year;
              const existing = want.get(year);
              // ユーザーの編集は歴史の錨にする。アプリによる書き込みは、既存の記録があれば印を保ち、無ければ
              // 書き込み理由に応じた印を付けて追加する。
              want.set(year, isUserWrite(op.reason) ? false : existing ?? addsSecondary(op.reason));
              next = applyPastEdit(series, y(year), () => anchorOf(F, op.name), cal, op.reason);
              written.add(`${existing === undefined ? '足す' : existing ? '二次錨へ' : '歴史の錨へ'}:${op.reason}`);
              break;
            }
            case 'move': {
              const r = changeStart(series, picked!.anchor.id, y(op.to), cal);
              if (r.ok) {
                next = r.series;
                // 開始年を動かした記録は、ユーザーが年を決めた記録なので歴史の錨。
                want.delete(picked!.start.year);
                want.set(op.to, false);
              }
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
              if (r.ok) {
                next = r.series;
                want.delete(picked!.start.year);
              }
              break;
            }
            case 'split':
              next = splitSeriesAt(series, F, y(op.year), cal, op.reason);
              // 分割でできた新しい側の印は、書き込み理由で決まる。既存の記録がある年では
              // 分割しない。
              if (next !== series) want.set(op.year, addsSecondary(op.reason));
              break;
            case 'cut': {
              const cut = cutSeries(series, F, [{ start: y(op.from), end: op.length === null ? null : y(op.from + op.length) }], cal);
              if (cut.entries.length > 0) {
                next = cut;
                // 切って残った片は、元の記録の印を持つ。
                want = new Map(cut.entries.map((e) => [e.start.year, markCovering(series, e.start.year)!]));
              }
              break;
            }
            case 'absorb':
              next = absorbRepeatedAnchors(series, F, cal, op.sinceRemembered ? remembered : undefined);
              // つないで残る記録は、古いほう。印もそのまま。
              want = new Map(next.entries.map((e) => [e.start.year, want.get(e.start.year)!]));
              break;
            case 'remember':
              remembered = series;
              break;
            case 'restore': {
              const kept = keptFrom(projectOf(remembered, other), projectOf(series, other), y(op.from), cal, op.reason);
              const untouched = kept.histories.find((h) => h.featureId === G);
              expect(untouched?.series).toBe(other);
              const own = kept.histories.find((h) => h.featureId === F);
              if (own !== undefined && own.series !== series) {
                next = own.series;
                // 戻す年より古い記録は確定後の印、戻す年以降の記録は確定前の印にする。戻す年で分割してできた記録は
                // 書き込み理由に応じた印にする。
                const old = marksByYear(remembered);
                want = new Map(next.entries.map((e) => [
                  e.start.year,
                  e.start.year < op.from ? want.get(e.start.year)! : old.get(e.start.year) ?? addsSecondary(op.reason),
                ]));
              }
              break;
            }
          }
          const got = marksByYear(next);
          if (JSON.stringify([...got].sort(([a], [b]) => a - b)) !== JSON.stringify([...want].sort(([a], [b]) => a - b))) {
            throw new Error(`${JSON.stringify(op)} の後の印が違う。前: ${text(series)}／後: ${text(next)}／あるべき印: ${JSON.stringify([...want])}`);
          }
          expect(validateSeries(next, cal)).toEqual({ ok: true });
          if (next !== series) seen.add(op.kind);
          series = next;
        }
      }),
      { numRuns: 400, seed: fcSeed(1520) },
    );
    // どの操作も、系列を変える形で 1 回は通っている（空振りの検査にしない）。
    expect([...seen].sort()).toEqual(['absorb', 'cut', 'delete', 'edit', 'end', 'endMark', 'move', 'reorder', 'restore', 'split']);
    // 書き込みは、記録の無い年・二次錨の年・歴史の錨の年のどれにも、3 つの理由で当たっている。
    expect([...written].sort()).toEqual(
      ['足す', '二次錨へ', '歴史の錨へ'].flatMap((to) => ['overlapTrimmed', 'sharedVertexMoved', 'userEdit'].map((r) => `${to}:${r}`)).sort(),
    );
  });

  it('二次錨と歴史の錨が混ざった系列で、印の付いた記録が最後まで残る例がある（表の比べが空振りでない）', () => {
    const series = seriesOf(F, [
      { year: 0, secondary: false, end: 'none', name: 0 },
      { year: 100, secondary: true, end: 'none', name: 1 },
      { year: 200, secondary: false, end: 'stop', name: 2 },
    ]);
    // 分割でできた新しい側の印は、元の記録の印ではなく、分割した理由で決まる。
    const split = splitSeriesAt(series, F, y(150), cal, 'sharedVertexMoved');
    expect(text(split)).toBe('0歴 100二 150二 200歴〜205');
    expect(text(splitSeriesAt(series, F, y(150), cal, 'userEdit'))).toBe('0歴 100二 150歴 200歴〜205');
    expect(text(splitSeriesAt(series, F, y(150), cal, 'overlapTrimmed'))).toBe('0歴 100二 150歴 200歴〜205');
    expect(text(splitSeriesAt(series, F, y(50), cal, 'sharedVertexMoved'))).toBe('0歴 50二 100二 200歴〜205');
    expect(text(splitSeriesAt(series, F, y(50), cal, 'userEdit'))).toBe('0歴 50歴 100二 200歴〜205');
    // もうある記録の年では分けないので、印は変わらない。
    expect(splitSeriesAt(series, F, y(100), cal, 'userEdit')).toBe(series);
    expect(text(cutSeries(split, F, [{ start: y(120), end: y(130) }, { start: y(160), end: y(170) }], cal)))
      .toBe('0歴 100二〜120 130二 150二〜160 170二 200歴〜205');
    expect(text(absorbRepeatedAnchors(split, F, cal, undefined))).toBe('0歴 100二 200歴〜205');
    // 開始年を動かした記録は歴史の錨になる。ほかの記録は変わらない。
    const moved = changeStart(split, split.entries[1]!.anchor.id, y(90), cal);
    expect(moved.ok && text(moved.series)).toBe('0歴 90歴 150二 200歴〜205');
    const ended = setEnd(split, split.entries[2]!.anchor.id, y(180), cal);
    expect(ended.ok && text(ended.series)).toBe('0歴 100二 150二〜180 200歴〜205');
    const deleted = deleteAnchor(split, split.entries[0]!.anchor.id, cal);
    expect(deleted.ok && text(deleted.series)).toBe('100二 150二 200歴〜205');
  });

  it('見ている年への書き込み: ユーザーの編集は歴史の錨にし、アプリの都合は、もうある記録の印を変えない', () => {
    const series = seriesOf(F, [
      { year: 0, secondary: false, end: 'none', name: 0 },
      { year: 100, secondary: true, end: 'none', name: 1 },
      { year: 200, secondary: false, end: 'stop', name: 2 },
    ]);
    const write = (year: number, reason: WriteReason): string => text(applyPastEdit(series, y(year), () => anchorOf(F, 0), cal, reason));
    // 二次錨の年。ユーザーの編集だけが歴史の錨に変える（FR-57）。
    expect(write(100, 'userEdit')).toBe('0歴 100歴 200歴〜205');
    expect(write(100, 'sharedVertexMoved')).toBe('0歴 100二 200歴〜205');
    expect(write(100, 'overlapTrimmed')).toBe('0歴 100二 200歴〜205');
    // 歴史の錨の年。どの理由でも歴史の錨のまま。
    expect(write(0, 'sharedVertexMoved')).toBe('0歴 100二 200歴〜205');
    expect(write(0, 'userEdit')).toBe('0歴 100二 200歴〜205');
    // 記録の無い年。足す記録の印は理由で決まる。
    expect(write(120, 'userEdit')).toBe('0歴 100二 120歴 200歴〜205');
    expect(write(120, 'sharedVertexMoved')).toBe('0歴 100二 120二 200歴〜205');
    expect(write(120, 'overlapTrimmed')).toBe('0歴 100二 120歴 200歴〜205');
    // 並べ直しの要る系列（同じ年に始まる記録が 2 つ）でも同じ。
    const doubled: AnchorSeries = { entries: [...series.entries, withEntrySecondary(createAnchorEntry(anchorOf(F, 2), y(100)), true)] };
    const onDoubled = (reason: WriteReason): string => text(applyPastEdit(doubled, y(100), () => anchorOf(F, 0), cal, reason));
    expect(onDoubled('userEdit')).toBe('0歴 100歴 200歴〜205');
    expect(onDoubled('sharedVertexMoved')).toBe('0歴 100二 200歴〜205');
  });
});

describe('理由の表', () => {
  it('ユーザーの編集の理由は、歴史の錨を足す', () => {
    const user = Object.entries(WRITE_REASON_RULES).filter(([, rule]) => rule.promotes === true);
    expect(user.map(([reason]) => reason)).toEqual(['userEdit']);
    for (const [reason, rule] of user) expect(rule.secondary, reason).toBe(false);
  });

  it('二次錨にするかがまだ決まっていない理由は、歴史の錨を足す', () => {
    const undecided = Object.entries(WRITE_REASON_RULES).filter(([, rule]) => rule.undecided === true);
    expect(undecided.map(([reason]) => reason).sort()).toEqual([
      'affiliationRewritten', 'autoRecolored', 'directDomainRecord', 'overlapTrimmed',
      'parentChildrenChanged', 'restoredFromStop', 'returnedAfterParentEnd',
    ]);
    for (const [reason, rule] of undecided) expect(rule.secondary, reason).toBe(false);
  });

  it('二次錨を足すのは、隣との境のための理由だけ', () => {
    const secondary = Object.entries(WRITE_REASON_RULES).filter(([, rule]) => rule.secondary);
    expect(secondary.map(([reason]) => reason).sort()).toEqual([
      'borderVertexShared', 'carveSeamAdded', 'collinearVertexDeleted', 'edgeVertexAdded',
      'mergeCornerRepointed', 'sharedVertexMoved', 'vertexRepointed', 'vertexTrackFollowed',
    ]);
  });

  it('足す記録・分けた側・書き込んだ記録の印は、表のとおり', () => {
    const source = withEntrySecondary(createAnchorEntry(anchorOf(F, 0), y(100), y(200)), true);
    for (const reason of Object.keys(WRITE_REASON_RULES) as WriteReason[]) {
      const rule = WRITE_REASON_RULES[reason];
      expect(createEntryFor(reason, anchorOf(F, 0), y(0)).secondary, reason).toBe(rule.secondary);
      expect(splitOffEntry(reason, source, anchorOf(F, 1), y(150), y(200)).secondary, reason).toBe(rule.secondary);
      expect(splitOffEntry(reason, withEntrySecondary(source, false), anchorOf(F, 1), y(150), y(200)).secondary, reason).toBe(rule.secondary);
      // 既存の記録への書き込みでは、ユーザーの編集だけが二次錨を歴史の錨に変える。
      expect(withWriteMark(source, reason).secondary, reason).toBe(rule.promotes !== true);
      expect(withWriteMark(withEntrySecondary(source, false), reason).secondary, reason).toBe(false);
    }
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
  const restored = (after: AnchorSeries, from: number, reason: WriteReason = 'restoredFromStop'): string =>
    text(keptFrom(projectOf(before, other), projectOf(after, other), y(from), cal, reason).histories.find((h) => h.featureId === F)!.series);

  it('戻す年からの記録は、中身が同じで印だけが違っても、確定の前の印になる', () => {
    expect(text(before)).toBe('0歴 100二 200歴');
    expect(restored(flipped(before, 200), 150)).toBe('0歴 100二 150歴 200歴');
    expect(restored(flipped(before, 100), 50)).toBe('0歴 50歴 100二 200歴');
    // 戻す年で分割してできた記録の印は、元の記録の印ではなく、戻す理由で決まる。
    expect(restored(flipped(before, 200), 150, 'sharedVertexMoved')).toBe('0歴 100二 150二 200歴');
    expect(restored(flipped(before, 100), 50, 'sharedVertexMoved')).toBe('0歴 50二 100二 200歴');
  });

  it('戻す年より古い記録の印は、確定の後のまま', () => {
    expect(restored(flipped(flipped(before, 0), 200), 150)).toBe('0二 100二 150歴 200歴');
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
        // 実装を使わない期待値の計算。id ごとに最後の要素を残し（並びは初出順）、開始年ごとに最後の要素を残す。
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
