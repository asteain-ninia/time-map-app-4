// 存続期間の編集の後始末（leaf-parent-settle）の変異検査で生き残った分岐を落とす検査。
// 編集の前後の記録を直接渡し、作り替え・断り方・名前の引き方を確かめる。
import { describe, expect, it } from 'vitest';
import { createBasicAttributes } from '../attributes';
import { aggregate, anchorOf, fid, leafTile } from '../deletion/fixtures';
import { FEATURE_KIND, type Feature } from '../feature';
import { recordedSliceAt } from '../hierarchy/existence';
import { childIdsIn } from '../hierarchy/fixtures-existence';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { settleLeafParentsAfterIntervalEdit, type LeafParentSettleResult } from './leaf-parent-settle';

const calendar = getCalendar('gregorian');
const y = timePointYear;

function entry(
  id: string,
  year: number,
  features: readonly Feature[],
  vertices: Parameters<typeof anchorOf>[2],
  end: number | null = null,
  anchorId?: string,
) {
  return {
    anchor: anchorOf(anchorId ?? `anchor-${id}-${year}`, features, vertices),
    start: y(year),
    end: end === null ? null : y(end),
  };
}

function hist(id: string, entries: ReturnType<typeof entry>[]): FeatureHistory {
  return { featureId: fid(id), series: { entries } };
}

function historiesOf(r: LeafParentSettleResult): readonly FeatureHistory[] {
  if (!r.ok) throw new Error(`断られた: ${JSON.stringify(r.reason)}`);
  return r.histories;
}

/** その年の記録で `id` を上位領域に指している地物。 */
function childrenAt(r: LeafParentSettleResult, id: string, year: number) {
  return childIdsIn(recordedSliceAt(historiesOf(r), y(year), calendar).features, fid(id));
}

function entriesOf(r: LeafParentSettleResult, id: string) {
  return historiesOf(r).find((h) => h.featureId === fid(id))?.series.entries ?? [];
}

/** P は 1000 年から 1 枚の面。S は編集前は上位領域なしで 1200 年から、編集後は P の下で 1100 年から。 */
function childEntersLeafParent(avoidIds?: ReadonlySet<string>): LeafParentSettleResult {
  const p = leafTile('P', 0, 0, 20, 10);
  const s = leafTile('S', 0, 0, 10, 10, 'P', [p]);
  const sAlone = leafTile('S', 0, 0, 10, 10, undefined, [p]);
  const before = [
    hist('P', [entry('P', 1000, [p.feature], p.vertices)]),
    hist('S', [entry('S', 1200, [sAlone.feature], sAlone.vertices)]),
  ];
  const after = [before[0]!, hist('S', [entry('S', 1100, [s.feature], s.vertices)])];
  return settleLeafParentsAfterIntervalEdit(before, after, calendar, avoidIds);
}

/**
 * P は 1000〜1200 年は 1 枚の面、1200 年から州 S（1250 年まで）と直轄領 D を束ねる。
 * 編集で集約地物の錨の開始年を 1200→1300 年へ動かすと、1200〜1300 年に末端の P を S・D が指す形ができる。
 * 直轄領 D は編集の前も後もその年に記録を持つので、上位領域だけを集約地物へ戻す形になる。
 */
function aggregateStartMovedLater(
  extra: readonly FeatureHistory[] = [],
  pLeafSnapshot?: (
    p: ReturnType<typeof leafTile>,
    s: ReturnType<typeof leafTile>,
  ) => { features: Feature[]; vertices: Parameters<typeof anchorOf>[2] },
): LeafParentSettleResult {
  const p = leafTile('P', 0, 0, 20, 10);
  const s = leafTile('S', 0, 0, 10, 10, 'P', [p]);
  const d = leafTile('D', 10, 0, 10, 10, 'P', [p, s]);
  const snap = pLeafSnapshot ? pLeafSnapshot(p, s) : { features: [p.feature], vertices: p.vertices };
  const before = [
    hist('P', [entry('P', 1000, snap.features, snap.vertices), entry('P', 1200, [aggregate('P')], [])]),
    hist('S', [entry('S', 1200, [s.feature], s.vertices, 1250)]),
    hist('D', [entry('D', 1200, [{ ...d.feature, directDomain: true as const }], d.vertices)]),
    ...extra,
  ];
  const after = [
    hist('P', [
      entry('P', 1000, snap.features, snap.vertices),
      entry('P', 1300, [aggregate('P')], [], null, 'anchor-P-1200'),
    ]),
    before[1]!,
    before[2]!,
    ...extra,
  ];
  return settleLeafParentsAfterIntervalEdit(before, after, calendar);
}

/**
 * P の末端の記録と集約地物の記録が同じ名前・色で、集約地物の錨の開始年を 1200→1300 年へ動かす形。
 * 作り替えで割った 1200 年の錨と動かした 1300 年の錨が同じ中身になる。
 */
function movedAnchorDuplicatesSplit(sAnchorId?: string, leafEnd: number | null = null): LeafParentSettleResult {
  const p = leafTile('P', 0, 0, 20, 10);
  const s = leafTile('S', 0, 0, 10, 10, 'P', [p]);
  const d = leafTile('D', 10, 0, 10, 10, 'P', [p, s]);
  const attrs = createBasicAttributes('P国', 0, 1);
  const pLeaf = { ...p.feature, attributes: attrs };
  const pAgg = { ...aggregate('P'), attributes: attrs, color: p.feature.color };
  const before = [
    hist('P', [entry('P', 1000, [pLeaf], p.vertices, leafEnd), entry('P', 1200, [pAgg], [])]),
    hist('S', [entry('S', 1200, [s.feature], s.vertices)]),
    hist('D', [entry('D', 1200, [{ ...d.feature, directDomain: true as const }], d.vertices)]),
  ];
  const after = [
    hist('P', [
      entry('P', 1000, [pLeaf], p.vertices, leafEnd),
      entry('P', 1300, [pAgg], [], null, 'anchor-P-1200'),
    ]),
    sAnchorId === undefined
      ? before[1]!
      : hist('S', [entry('S', 1200, [s.feature], s.vertices, null, sAnchorId)]),
    before[2]!,
  ];
  return settleLeafParentsAfterIntervalEdit(before, after, calendar);
}

/**
 * B379 の形: P は 1000〜1200 年は 1 枚の面、1200〜1400 年は州 S と直轄領 D を束ね、1400〜1500 年は
 * 1 枚の面。S・D は 1200〜1300 年、別の直轄領 E は 1300〜1500 年。集約地物の錨の開始年を
 * 1200→1350 年へ動かすと、作り替えが D を使い回して 1300〜1350 年に D の記録を作り、E と合わせて
 * 直轄領が 2 つ居る年ができる。
 */
function twoDirectDomainsCreated(extraAfter: readonly FeatureHistory[] = []): LeafParentSettleResult {
  const p = leafTile('P', 0, 0, 20, 10);
  const s = leafTile('S', 0, 0, 10, 10, 'P', [p]);
  const d = leafTile('D', 10, 0, 10, 10, 'P', [p, s]);
  const e = leafTile('E', 10, 0, 10, 10, 'P', [p, s]);
  const before = [
    hist('P', [
      entry('P', 1000, [p.feature], p.vertices),
      entry('P', 1200, [aggregate('P')], []),
      entry('P', 1400, [p.feature], p.vertices, 1500),
    ]),
    hist('S', [entry('S', 1200, [s.feature], s.vertices, 1300)]),
    hist('D', [entry('D', 1200, [{ ...d.feature, directDomain: true as const }], d.vertices, 1300)]),
    hist('E', [entry('E', 1300, [{ ...e.feature, directDomain: true as const }], e.vertices, 1500)]),
  ];
  const after = [
    hist('P', [
      before[0]!.series.entries[0]!,
      entry('P', 1350, [aggregate('P')], [], null, 'anchor-P-1200'),
      before[0]!.series.entries[2]!,
    ]),
    before[1]!,
    before[2]!,
    before[3]!,
    ...extraAfter,
  ];
  return settleLeafParentsAfterIntervalEdit(before, after, calendar);
}

describe('存続期間の編集でできた末端の上位領域の後始末', () => {
  it('子が末端の上位領域へ入ると集約地物と直轄領に作り替える', () => {
    const r = childEntersLeafParent();
    const pEntries = entriesOf(r, 'P');
    expect(pEntries.map((e) => e.start.year)).toEqual([1000, 1100]);
    const agg = pEntries[1]!.anchor.snapshot.features.find((f) => f.id === fid('P'));
    expect(agg?.kind).toBe(FEATURE_KIND.Aggregate);
    expect(childrenAt(r, 'P', 1100)).toContain(fid('S'));
    const dd = historiesOf(r).find((h) => h.featureId !== fid('P') && h.featureId !== fid('S'));
    expect(dd?.series.entries[0]?.start.year).toBe(1100);
    expect(dd?.series.entries[0]?.anchor.snapshot.features[0]?.parentId).toBe(fid('P'));
  });

  it('避ける id は直轄領の採番に使わない', () => {
    // 避けなければ直轄領の id は f-0-0 になる記録で、それを避けると別の id になる。
    const r = childEntersLeafParent(new Set(['f-0-0']));
    expect(historiesOf(r).map((h) => h.featureId)).not.toContain(fid('f-0-0'));
    expect(historiesOf(r).map((h) => h.featureId)).toContain(fid('f-0-1'));
  });

  it('直轄領が編集の前後とも記録を持つ年は上位領域だけを集約地物へ戻し、直轄領の記録を残す', () => {
    const r = aggregateStartMovedLater();
    const pEntries = entriesOf(r, 'P');
    expect(pEntries.map((e) => e.start.year)).toEqual([1000, 1200, 1300]);
    expect(
      pEntries.map((e) => e.anchor.snapshot.features.find((f) => f.id === fid('P'))?.kind),
    ).toEqual([FEATURE_KIND.Leaf, FEATURE_KIND.Aggregate, FEATURE_KIND.Aggregate]);
    expect(childrenAt(r, 'P', 1200)).toEqual([fid('S'), fid('D')]);
    // 州 S が終わる 1250 年からは直轄領だけになるが、P の歴史の錨は増えない。
    expect(childrenAt(r, 'P', 1250)).toEqual([fid('D')]);
    // 直轄領 D の記録は作り直されず、元の錨のまま。
    expect(entriesOf(r, 'D').map((e) => e.anchor.id)).toEqual(['anchor-D-1200']);
  });

  it('上位領域の記録に下位領域の写しが先に載っていても上位領域自身を集約地物にする', () => {
    const r = aggregateStartMovedLater([], (p, s) => ({
      features: [s.feature, p.feature],
      vertices: [...s.vertices, ...p.vertices],
    }));
    const at1200 = entriesOf(r, 'P').find((e) => e.start.year === 1200);
    const features = at1200?.anchor.snapshot.features ?? [];
    expect(features.find((f) => f.id === fid('P'))?.kind).toBe(FEATURE_KIND.Aggregate);
    expect(features.find((f) => f.id === fid('S'))?.kind).toBe(FEATURE_KIND.Leaf);
  });

  it('集約地物の記録の途中に写しの区間の境目があっても、集約地物の錨は割らない', () => {
    // P は 1000〜1200 年は 1 枚の面、1200 年と 1250 年に集約地物の錨。編集で開始年をそれぞれ
    // 1300 年・1400 年へ動かし、R の錨に 1350〜1380 年の P の末端の写しが増える。写しの形は
    // 作り替えられずに残るので断るが、集約地物の錨を写しの境目で割った形にはならない
    // （割ると 1400 年の錨が「同じ中身」として別の理由で断られてしまう）。
    const p = leafTile('P', 0, 0, 20, 10);
    const s = leafTile('S', 0, 0, 10, 10, 'P', [p]);
    const d = leafTile('D', 10, 0, 10, 10, 'P', [p, s]);
    const rTile = leafTile('R', 30, 0, 10, 10);
    const before = [
      hist('P', [
        entry('P', 1000, [p.feature], p.vertices),
        entry('P', 1200, [aggregate('P')], []),
        entry('P', 1250, [aggregate('P')], []),
      ]),
      hist('S', [entry('S', 1200, [s.feature], s.vertices)]),
      hist('D', [entry('D', 1200, [{ ...d.feature, directDomain: true as const }], d.vertices)]),
      hist('R', [entry('R', 1350, [rTile.feature], rTile.vertices, 1380)]),
    ];
    const after = [
      hist('P', [
        entry('P', 1000, [p.feature], p.vertices),
        entry('P', 1300, [aggregate('P')], [], null, 'anchor-P-1200'),
        entry('P', 1400, [aggregate('P')], [], null, 'anchor-P-1250'),
      ]),
      before[1]!,
      before[2]!,
      hist('R', [
        entry('R', 1350, [rTile.feature, p.feature], [...rTile.vertices, ...p.vertices], 1380, 'anchor-R-1350'),
      ]),
    ];
    const r = settleLeafParentsAfterIntervalEdit(before, after, calendar);
    expect(r.ok).toBe(false);
    if (r.ok || r.reason.code !== 'parentLeafWithChildren') throw new Error(`断り方が違う: ${JSON.stringify(r)}`);
    expect(r.reason.at.year).toBe(1350);
    expect(r.reason.parentName).toBe('agg-P');
  });

  it('動かした錨が作り替えで割った錨と同じ中身になる編集は断る', () => {
    const r = movedAnchorDuplicatesSplit();
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason.code).toBe('startChangesNothing');
      expect(r.reason.at.year).toBe(1300);
    }
  });

  it('子の錨の id が割った錨の id と同じでも、同じ中身になる編集は断る', () => {
    const r = movedAnchorDuplicatesSplit('anchor:P@1200');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason.code).toBe('startChangesNothing');
  });

  it('割った錨と動かした錨の間に途切れがあれば断らない', () => {
    // 末端の記録が 1250 年で終わり、動かした集約地物の錨は 1300 年から。間が空くので同じ中身でも断らない。
    const r = movedAnchorDuplicatesSplit(undefined, 1250);
    expect(r.ok).toBe(true);
    expect(entriesOf(r, 'P').map((e) => e.start.year)).toEqual([1000, 1200, 1300]);
  });

  it('自分自身を上位領域に書く記録は下位領域として数えない', () => {
    const p = leafTile('P', 0, 0, 20, 10);
    const before = [hist('P', [entry('P', 1000, [p.feature], p.vertices)])];
    const after = [hist('P', [entry('P', 1000, [{ ...p.feature, parentId: fid('P') }], p.vertices)])];
    const r = settleLeafParentsAfterIntervalEdit(before, after, calendar);
    expect(r.ok).toBe(true);
    expect(entriesOf(r, 'P')[0]?.anchor.snapshot.features[0]?.kind).toBe(FEATURE_KIND.Leaf);
  });

  it('始まりと終わりが同じ年の末端の記録は区間として数えない', () => {
    const p = leafTile('P', 0, 0, 20, 10);
    const s = leafTile('S', 0, 0, 10, 10, 'P', [p]);
    const before = [
      hist('P', [entry('P', 1000, [p.feature], p.vertices, 1100)]),
      hist('S', [entry('S', 1100, [s.feature], s.vertices, 1300)]),
    ];
    const after = [
      hist('P', [entry('P', 1000, [p.feature], p.vertices, 1100), entry('P', 1200, [p.feature], p.vertices, 1200)]),
      before[1]!,
    ];
    const r = settleLeafParentsAfterIntervalEdit(before, after, calendar);
    expect(r.ok).toBe(true);
    expect(historiesOf(r)).toBe(after);
  });

  it('末端の区間と下位領域の区間が接するだけなら作り替えない', () => {
    const p = leafTile('P', 0, 0, 20, 10);
    const s = leafTile('S', 0, 0, 10, 10, 'P', [p]);
    const d = leafTile('D', 10, 0, 10, 10, 'P', [p, s]);
    const attrs = createBasicAttributes('P国', 0, 1);
    const pLeaf = { ...p.feature, attributes: attrs };
    const pAgg = { ...aggregate('P'), attributes: attrs, color: p.feature.color };
    const before = [
      hist('P', [entry('P', 1000, [pLeaf], p.vertices), entry('P', 1200, [pAgg], [])]),
      hist('S', [entry('S', 1200, [s.feature], s.vertices)]),
      hist('D', [entry('D', 1200, [{ ...d.feature, directDomain: true as const }], d.vertices)]),
    ];
    // 集約地物の錨が 1200 年と 1300 年に 2 本ある形への編集。末端は 1200 年まで、下位領域は 1200 年からで接するだけ。
    const after = [
      hist('P', [
        entry('P', 1000, [pLeaf], p.vertices),
        entry('P', 1200, [pAgg], [], null, 'anchor-P-1200b'),
        entry('P', 1300, [pAgg], [], null, 'anchor-P-1200'),
      ]),
      before[1]!,
      before[2]!,
    ];
    const r = settleLeafParentsAfterIntervalEdit(before, after, calendar);
    expect(r.ok).toBe(true);
    expect(historiesOf(r)).toBe(after);
  });

  it('直轄領が 2 つ居る年を作る編集は断る', () => {
    const r = twoDirectDomainsCreated();
    expect(r.ok).toBe(false);
    if (r.ok || r.reason.code !== 'parentLeafWithChildren') throw new Error(`断り方が違う: ${JSON.stringify(r)}`);
    expect(r.reason.at.year).toBe(1300);
    expect(r.reason.parentId).toBe(fid('P'));
    expect(r.reason.parentName).toBe('leaf-P');
  });

  it('直轄領が 2 つ居る年が後から始まる形も断る', () => {
    // P は 1000〜1200 年は 1 枚の面、1200 年から州 S（1400 年まで）と直轄領 D（1300 年まで）を束ね、
    // 別の直轄領 E は 1350〜1500 年。集約地物の錨の開始年を 1200→1500 年へ動かすと作り替えが D を
    // 使い回し、1400 年からは S が居なくなって直轄領 D・E だけが居る年ができる。
    const p = leafTile('P', 0, 0, 20, 10);
    const s = leafTile('S', 0, 0, 10, 10, 'P', [p]);
    const d = leafTile('D', 10, 0, 10, 10, 'P', [p, s]);
    const e = leafTile('E', 10, 0, 10, 10, 'P', [p, s]);
    const before = [
      hist('P', [entry('P', 1000, [p.feature], p.vertices), entry('P', 1200, [aggregate('P')], [])]),
      hist('S', [entry('S', 1200, [s.feature], s.vertices, 1400)]),
      hist('D', [entry('D', 1200, [{ ...d.feature, directDomain: true as const }], d.vertices, 1300)]),
      hist('E', [entry('E', 1350, [{ ...e.feature, directDomain: true as const }], e.vertices, 1500)]),
    ];
    const after = [
      hist('P', [
        entry('P', 1000, [p.feature], p.vertices),
        entry('P', 1500, [aggregate('P')], [], null, 'anchor-P-1200'),
      ]),
      before[1]!,
      before[2]!,
      before[3]!,
    ];
    const r = settleLeafParentsAfterIntervalEdit(before, after, calendar);
    expect(r.ok).toBe(false);
    if (r.ok || r.reason.code !== 'parentLeafWithChildren') throw new Error(`断り方が違う: ${JSON.stringify(r)}`);
    expect(r.reason.at.year).toBe(1400);
    expect(r.reason.parentName).toBe('leaf-P');
  });

  it('自分自身を指す集約地物の写しは、直轄領が 2 つ居る年を隠さない', () => {
    const rHist = hist('R', [entry('R', 1300, [aggregate('P', 'P')], [], 1350)]);
    const r = twoDirectDomainsCreated([rHist]);
    expect(r.ok).toBe(false);
    if (r.ok || r.reason.code !== 'parentLeafWithChildren') throw new Error(`断り方が違う: ${JSON.stringify(r)}`);
    expect(r.reason.at.year).toBe(1300);
    expect(r.reason.parentName).toBe('leaf-P');
  });

  it('終わった直轄領は、その後の年の直轄領と合わせて数えない', () => {
    // 別の直轄領 E が 1000〜1200 年に居て、1200 年からは直轄領 D だけ。E の終わりと D の始まりが接する。
    const p = leafTile('P', 0, 0, 20, 10);
    const e = leafTile('E', 10, 0, 10, 10, 'P', [p]);
    const eHist = hist('E', [
      entry('E', 1000, [{ ...e.feature, directDomain: true as const }], e.vertices, 1200),
    ]);
    const r = aggregateStartMovedLater([eHist]);
    expect(r.ok).toBe(true);
    expect(entriesOf(r, 'P').map((en) => en.start.year)).toEqual([1000, 1200, 1300]);
  });

  it('作り替えでは既存の直轄領を使い回す', () => {
    // P は 1000〜1300 年は 1 枚の面、1300 年から S と直轄領 D を束ねる。S の開始年を 1300→1100 年へ動かす。
    const p = leafTile('P', 0, 0, 20, 10);
    const s = leafTile('S', 0, 0, 10, 10, 'P', [p]);
    const d = leafTile('D', 10, 0, 10, 10, 'P', [p, s]);
    const before = [
      hist('P', [entry('P', 1000, [p.feature], p.vertices), entry('P', 1300, [aggregate('P')], [])]),
      hist('S', [entry('S', 1300, [s.feature], s.vertices)]),
      hist('D', [entry('D', 1300, [{ ...d.feature, directDomain: true as const }], d.vertices)]),
    ];
    const after = [
      before[0]!,
      hist('S', [entry('S', 1100, [s.feature], s.vertices, null, 'anchor-S-1300')]),
      before[2]!,
    ];
    const r = settleLeafParentsAfterIntervalEdit(before, after, calendar);
    expect(r.ok).toBe(true);
    expect(historiesOf(r).map((h) => h.featureId)).toEqual([fid('P'), fid('S'), fid('D')]);
    expect(entriesOf(r, 'D').map((e) => e.start.year)).toEqual([1100, 1300]);
    expect(entriesOf(r, 'P').map((e) => e.start.year)).toEqual([1000, 1100, 1300]);
  });

  it('上位領域自身の記録が無い年で直轄領が 2 つ居る形を断るとき、名前は写しから引く', () => {
    // P 自身の記録は 1000〜1200 年だけ。1200〜1500 年は R の錨に P の末端の写しが載り、
    // S・直轄領 D（1200〜1300 年）と別の直轄領 E（1300〜1500 年）が P を指す。写しが増える編集。
    const p = leafTile('P', 0, 0, 20, 10);
    const s = leafTile('S', 0, 0, 10, 10, 'P', [p]);
    const d = leafTile('D', 10, 0, 10, 10, 'P', [p, s]);
    const e = leafTile('E', 10, 0, 10, 10, 'P', [p, s]);
    const rTile = leafTile('R', 30, 0, 10, 10);
    const before = [
      hist('P', [entry('P', 1000, [p.feature], p.vertices, 1200)]),
      hist('S', [entry('S', 1200, [s.feature], s.vertices, 1300)]),
      hist('D', [entry('D', 1200, [{ ...d.feature, directDomain: true as const }], d.vertices, 1300)]),
      hist('E', [entry('E', 1300, [{ ...e.feature, directDomain: true as const }], e.vertices, 1500)]),
      hist('R', [entry('R', 1200, [rTile.feature], rTile.vertices, 1500)]),
    ];
    const after = [
      before[0]!,
      before[1]!,
      before[2]!,
      hist('E', [
        entry('E', 1300, [{ ...e.feature, directDomain: true as const }], e.vertices, 1500, 'anchor-E-1300b'),
      ]),
      hist('R', [
        entry('R', 1200, [rTile.feature, p.feature], [...rTile.vertices, ...p.vertices], 1500, 'anchor-R-1200'),
      ]),
    ];
    const r = settleLeafParentsAfterIntervalEdit(before, after, calendar);
    expect(r.ok).toBe(false);
    if (r.ok || r.reason.code !== 'parentLeafWithChildren') throw new Error(`断り方が違う: ${JSON.stringify(r)}`);
    expect(r.reason.at.year).toBe(1300);
    expect(r.reason.parentName).toBe('leaf-P');
  });

  it('作り替えられずに残る形を断るとき、上位領域自身の記録が無い年でも名前を引く', () => {
    // P 自身の記録は 1000〜1100 年だけ。1100 年からは R の錨に P の末端の写しと、P を指す S の写しが載るが、
    // S 自身の記録は Q の下なので、作り替えの子として数えられず形が残る。
    const p = leafTile('P', 0, 0, 20, 10);
    const sQ = leafTile('S', 0, 0, 10, 10, 'Q', [p]);
    const sP = leafTile('S', 0, 0, 10, 10, 'P', [p]);
    const rTile = leafTile('R', 30, 0, 10, 10);
    const before = [
      hist('P', [entry('P', 1000, [p.feature], p.vertices, 1100)]),
      hist('S', [entry('S', 1100, [sQ.feature], sQ.vertices)]),
      hist('R', [entry('R', 1100, [rTile.feature], rTile.vertices)]),
    ];
    const after = [
      before[0]!,
      before[1]!,
      hist('R', [
        entry(
          'R',
          1100,
          [rTile.feature, p.feature, sP.feature],
          [...rTile.vertices, ...p.vertices, ...sP.vertices],
          null,
          'anchor-R-1100',
        ),
      ]),
    ];
    const r = settleLeafParentsAfterIntervalEdit(before, after, calendar);
    expect(r.ok).toBe(false);
    if (r.ok || r.reason.code !== 'parentLeafWithChildren') throw new Error(`断り方が違う: ${JSON.stringify(r)}`);
    expect(r.reason.at.year).toBe(1100);
    expect(r.reason.parentName).toBe('leaf-P');
  });
});
