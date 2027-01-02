// 色の書き込み（`recolor-at-time.ts`）は、見ている年の歴史の錨だけに書く。`intoLaterAnchors` に挙げた地物だけは、より新しい
// 年の歴史の錨のうち、見ている年の書き込む前の色と同じ色のものにも同じ色を書く。まとめ書きと 1 件ずつの両方の入口で確かめる。
//
//   npx vitest run src/domain/editing/recolor-at-time.later-anchors.test.ts

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, withEntrySnapshot, type AnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo, type ColorInfo } from '../attributes';
import { FEATURE_KIND, createAggregateFeature, createLeafFeature, referencedVertexIds, withColor, type Feature, isAreaFeature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';

import { colorWriteSpans, rewriteFeatureColorAtTime, rewriteFeatureColorsAtTime } from './recolor-at-time';

const calendar = getCalendar('gregorian');
const auto = (fill: string): ColorInfo => createColorInfo(true, fill, fill, '#0d0d0d');
const BLUE = auto('#90caf9');
const RED = auto('#ff0000');
/** 利用者が決めた色（自動配色は無効）。 */
const MANUAL = createColorInfo(false, '#123456', '#123456', '#0d0d0d');

function leaf(id: string, color: ColorInfo): Feature {
  const vids = [0, 1, 2].map((k) => asVertexId(`${id}-v${String(k)}`));
  return createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 9999), color, createShape([createTerritoryRing(asRingId(`${id}-r`), vids)]));
}

function entry(id: string, color: ColorInfo, start: number): AnchorEntry {
  const feature = leaf(id, color);
  const store = createVertexStore(referencedVertexIds(feature).map((v, i) => createVertex(v, { lon: i, lat: 0 })));
  return createAnchorEntry(createAnchor(asAnchorId(`${id}@${String(start)}`), createAnchorSnapshot([feature], store)), timePointYear(start), null);
}

const history = (id: string, records: readonly (readonly [number, ColorInfo])[]): FeatureHistory => ({
  featureId: asFeatureId(id),
  series: { entries: records.map(([start, color]) => entry(id, color, start)) },
});

/** 地物 `id` の歴史の錨ごとの塗りの色（「年:色」）。 */
const fills = (histories: readonly FeatureHistory[], id: string): readonly string[] =>
  (histories.find((h) => h.featureId === asFeatureId(id))?.series.entries ?? []).map(
    (e) => `${String(e.start.year)}:${e.anchor.snapshot.features.find((f) => f.id === asFeatureId(id))?.color.fillColor ?? '-'}`,
  );

// X は 0・100・200・300 年に、Y は 0・100 年に歴史の錨を持つ。X の 200 年だけは利用者が決めた色。
const base: readonly FeatureHistory[] = [
  history('X', [[0, BLUE], [100, BLUE], [200, MANUAL], [300, BLUE]]),
  history('Y', [[0, BLUE], [100, BLUE]]),
];
const AT = timePointYear(50);
const writes = [
  { featureId: asFeatureId('X'), color: RED },
  { featureId: asFeatureId('Y'), color: RED },
];

describe('色の書き込みが、後の年の歴史の錨へ色を付ける地物', () => {
  it('挙げた地物は、書き込む前と同じ色の後の年の歴史の錨にも色が付く。違う色の錨と、挙げていない地物の錨は変わらない', () => {
    const next = rewriteFeatureColorsAtTime(base, writes, AT, calendar, new Set<FeatureId>([asFeatureId('X')]));
    expect(fills(next, 'X')).toEqual(['0:#90caf9', '50:#ff0000', '100:#ff0000', '200:#123456', '300:#ff0000']);
    expect(fills(next, 'Y')).toEqual(['0:#90caf9', '50:#ff0000', '100:#90caf9']);
    // 色のほか（歴史の錨の番号・始まり・頂点）は変えない。
    const before = base[0]!.series.entries[1]!;
    const after = next[0]!.series.entries[2]!;
    expect(after.anchor.id).toBe(before.anchor.id);
    expect(after.start).toEqual(before.start);
    expect(after.anchor.snapshot.vertices).toBe(before.anchor.snapshot.vertices);
  });

  it('挙げなければ、見ている年の歴史の錨だけに書く', () => {
    const next = rewriteFeatureColorsAtTime(base, writes, AT, calendar);
    expect(fills(next, 'X')).toEqual(['0:#90caf9', '50:#ff0000', '100:#90caf9', '200:#123456', '300:#90caf9']);
  });

  it('1 件ずつ書いても、まとめて書いたのと同じ記録になる', () => {
    const later = new Set<FeatureId>([asFeatureId('X')]);
    let one = base;
    for (const w of writes) one = rewriteFeatureColorAtTime(one, w.featureId, w.color, AT, calendar, later);
    expect(one).toEqual(rewriteFeatureColorsAtTime(base, writes, AT, calendar, later));
  });
});


const ORANGE = auto('#ff8800');
const GREEN = auto('#00aa00');
function countryAndDomain(): readonly FeatureHistory[] {
  const p = history('P', [[0, BLUE], [100, ORANGE]]);
  const d = history('D', [[0, BLUE], [100, ORANGE]]);
  return [
    { ...p, series: { entries: p.series.entries.map((e) => withEntrySnapshot(e, createAnchorSnapshot([
      createAggregateFeature(asFeatureId('P'), createBasicAttributes('P', 0, 0), e.anchor.snapshot.features.filter(isAreaFeature)[0]!.color),
    ], createVertexStore()))) } },
    { ...d, series: { entries: d.series.entries.map((e) => withEntrySnapshot(e, createAnchorSnapshot(
      e.anchor.snapshot.features.map((f) => {
        if (f.kind !== FEATURE_KIND.Leaf) throw new Error('直轄領の材料は末端地物');
        return { ...f, parentId: asFeatureId('P'), directDomain: true as const };
      }),
      e.anchor.snapshot.vertices,
    ))) } },
  ];
}
describe('B587: 国と直轄領のまとめ書きでも、書く順番による結果を揃える', () => {
  it('同じ国を2回書くと、2回目に新たに引き継ぐ後の年の錨が直轄領にも届く', () => {
    const root = countryAndDomain();
    const ordered = [{ featureId: asFeatureId('P'), color: ORANGE }, { featureId: asFeatureId('P'), color: GREEN }];
    const later = new Set([asFeatureId('P')]);
    let sequential = root;
    for (const w of ordered) sequential = rewriteFeatureColorAtTime(sequential, w.featureId, w.color, AT, calendar, later);
    const batch = rewriteFeatureColorsAtTime(root, ordered, AT, calendar, later);
    expect(fills(sequential, 'P')).toEqual(['0:#90caf9', '50:#00aa00', '100:#00aa00']);
    expect(fills(sequential, 'D')).toEqual(['0:#90caf9', '50:#00aa00', '100:#00aa00']);
    expect(batch).toEqual(sequential);
  });

  it.each([true, false])('親と直轄領を順番に書く (%s)', (parentFirst) => {
    const root = countryAndDomain();
    const p = { featureId: asFeatureId('P'), color: RED };
    const d = { featureId: asFeatureId('D'), color: GREEN };
    const ordered = parentFirst ? [p, d] : [d, p];
    let sequential = root;
    for (const w of ordered) sequential = rewriteFeatureColorAtTime(sequential, w.featureId, w.color, AT, calendar);
    expect(fills(sequential, 'D')).toEqual(['0:#90caf9', parentFirst ? '50:#00aa00' : '50:#ff0000', '100:#ff8800']);
    expect(rewriteFeatureColorsAtTime(root, ordered, AT, calendar)).toEqual(sequential);
  });
});

describe('B587: 色の記録は存在する年と変わった色だけに書く', () => {
  it('書く色と同じなら、国・直轄領・他の地物も元の系列・配列のまま', () => {
    const root = [...countryAndDomain(), ...base];
    expect(rewriteFeatureColorsAtTime(root, [
      { featureId: asFeatureId('P'), color: { ...BLUE } },
      { featureId: asFeatureId('D'), color: { ...BLUE } },
      { featureId: asFeatureId('X'), color: { ...BLUE } },
    ], AT, calendar)).toBe(root);
  });

  it('子の居ない集約地物は記録があっても不在。現在と後の不在の錨を書き換えない', () => {
    const country = countryAndDomain()[0]!;
    const root = [country];
    expect(rewriteFeatureColorAtTime(root, asFeatureId('P'), RED, AT, calendar)).toBe(root);
    const [countryWithLater, d] = countryAndDomain();
    const second = countryWithLater!.series.entries[1]!;
    const p = { ...countryWithLater!, series: { entries: [countryWithLater!.series.entries[0]!,
      withEntrySnapshot(second, createAnchorSnapshot([withColor(second.anchor.snapshot.features[0]!, BLUE)], second.anchor.snapshot.vertices)),
    ] } };
    const first = d!.series.entries[0]!;
    const limitedDomain = { ...d!, series: { entries: [{ ...first, end: timePointYear(75) }] } };
    const further = [p, limitedDomain];
    const next = rewriteFeatureColorAtTime(further, asFeatureId('P'), RED, AT, calendar, new Set([asFeatureId('P')]));
    expect(fills(next, 'P')).toEqual(['0:#90caf9', '50:#ff0000', '100:#90caf9']);
    expect(fills(next, 'D')).toEqual(['0:#90caf9', '50:#ff0000']);
    expect(next[0]!.series.entries[2]).toBe(p.series.entries[1]);
    expect(colorWriteSpans(further, [asFeatureId('P')], AT, calendar, new Set([asFeatureId('P')]))
      .get(asFeatureId('P'))?.map(({ entry }) => entry.start.year)).toEqual([0]);
  });

  it('親が末端地物の年は、直轄領の記録だけあっても書き込み対象にしない', () => {
    const [p, d] = countryAndDomain();
    const root = [{ ...p!, series: { entries: [entry('P', BLUE, 0), p!.series.entries[1]!] } }, d!];
    expect(rewriteFeatureColorAtTime(root, asFeatureId('D'), RED, AT, calendar)).toBe(root);
    expect(colorWriteSpans(root, [asFeatureId('D')], AT, calendar).has(asFeatureId('D'))).toBe(false);
  });

  it('同じ直轄領の記録を親の不在年で割らない。親の次の年の色はそのまま', () => {
    const [p, d] = countryAndDomain();
    const root = [
      { ...p!, series: { entries: [
        { ...p!.series.entries[0]!, end: timePointYear(75) },
        { ...p!.series.entries[1]!, start: timePointYear(150) },
      ] } },
      { ...d!, series: { entries: [d!.series.entries[0]!] } },
    ];
    const next = rewriteFeatureColorAtTime(root, asFeatureId('P'), RED, AT, calendar);
    expect(fills(next, 'P')).toEqual(['0:#90caf9', '50:#ff0000', '150:#ff8800']);
    // 親の不在年には、独立して残る直轄領の色を戻すためだけの歴史の錨を作らない。
    expect(fills(next, 'D')).toEqual(['0:#90caf9', '50:#ff0000', '150:#90caf9']);
  });

  it('親が末端の不在期間を経て再び国になるときも、直轄領の不在年に色錨を作らない', () => {
    const [p, d] = countryAndDomain();
    const root = [
      { ...p!, series: { entries: [
        { ...p!.series.entries[0]!, end: timePointYear(75) },
        { ...entry('P', ORANGE, 150), end: timePointYear(200) },
        { ...p!.series.entries[1]!, start: timePointYear(200) },
      ] } },
      { ...d!, series: { entries: [d!.series.entries[0]!] } },
    ];
    const next = rewriteFeatureColorAtTime(root, asFeatureId('P'), RED, AT, calendar);
    expect(fills(next, 'D')).toEqual(['0:#90caf9', '50:#ff0000', '200:#90caf9']);
  });

  it('親の隙間の後も同じ色に塗り直したら、直轄領の錨を色のためだけに分けない', () => {
    const [p, d] = countryAndDomain();
    const second = p!.series.entries[1]!;
    const root = [
      { ...p!, series: { entries: [
        { ...p!.series.entries[0]!, end: timePointYear(75) },
        { ...withEntrySnapshot(second, createAnchorSnapshot([withColor(second.anchor.snapshot.features[0]!, BLUE)], second.anchor.snapshot.vertices)), start: timePointYear(150) },
      ] } },
      { ...d!, series: { entries: [d!.series.entries[0]!] } },
    ];
    const next = rewriteFeatureColorAtTime(root, asFeatureId('P'), RED, AT, calendar, new Set([asFeatureId('P')]));
    expect(fills(next, 'D')).toEqual(['0:#90caf9', '50:#ff0000']);
  });

  it.each([true, false])('親・直轄領と独立の50地物を交ぜても逐次と同じ (%s)', (parentFirst) => {
    const independent = Array.from({ length: 50 }, (_, i) => history('L'+String(i), [[0, BLUE], [100, BLUE]]));
    const other = history('keep', [[0, MANUAL]]);
    const root = [...countryAndDomain(), ...independent, other];
    const p = { featureId: asFeatureId('P'), color: RED };
    const d = { featureId: asFeatureId('D'), color: GREEN };
    const independentWrites = independent.map((h) => ({ featureId: h.featureId, color: GREEN }));
    const writes = [parentFirst ? p : d, ...independentWrites, parentFirst ? d : p];
    let sequential: readonly FeatureHistory[] = root;
    for (const w of writes) sequential = rewriteFeatureColorAtTime(sequential, w.featureId, w.color, AT, calendar);
    const batched = rewriteFeatureColorsAtTime(root, writes, AT, calendar);
    expect(batched).toEqual(sequential);
    expect(batched.at(-1)).toBe(other);
  });
});
