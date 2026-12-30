// 所属変更・結ぶの板の「親が後の年に居なくなる」予告の文（B146）。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry, setEndWithChildren } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createAggregateFeature, createLeafFeature } from '../../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';
import { PARENT_ABSENCE_STRINGS } from '../strings';

import { mergeParentAbsenceNotice, parentAbsenceNotice } from './parent-absence-notice';

const calendar = getCalendar('gregorian');
const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

/**
 * 子 C を持つ親 P。`spans` の区間だけ存在する（[3400,3600) と [3700,∞) など）。A は 3000 年から
 * 無期限。`aParentFrom` を渡すと、A はその年から P の下に属する記録を持つ（引き継ぎはそこで
 * 止まる）。
 */
function histories(
  spans: readonly (readonly [number | TimePoint, number | TimePoint | null])[],
  aParentFrom?: number,
): readonly FeatureHistory[] {
  const vs = [0, 1, 2, 3].map((i) => createVertex(asVertexId(`v${i}`), { lon: i, lat: i }));
  const ring = createTerritoryRing(asRingId('r'), vs.map((v) => v.id));
  const c = createLeafFeature(asFeatureId('C'), createBasicAttributes('C', 0, 9999), color, createShape([ring]), {
    parentId: asFeatureId('P'),
  });
  const p = createAggregateFeature(asFeatureId('P'), createBasicAttributes('P', 0, 9999), color);
  const a = createLeafFeature(asFeatureId('A'), createBasicAttributes('A', 0, 9999), color, createShape([ring]));
  const aUnderP = createLeafFeature(asFeatureId('A'), createBasicAttributes('A', 0, 9999), color, createShape([ring]), {
    parentId: asFeatureId('P'),
  });
  const anchor = (id: string, features: Parameters<typeof createAnchorSnapshot>[0]) =>
    createAnchor(asAnchorId(id), createAnchorSnapshot(features, createVertexStore(vs)));
  return [
    {
      featureId: a.id,
      series: {
        entries: [
          createAnchorEntry(anchor('A1', [a]), timePointYear(3000), null),
          ...(aParentFrom === undefined
            ? []
            : [createAnchorEntry(anchor('A2', [aUnderP]), timePointYear(aParentFrom), null)]),
        ],
      },
    },
    {
      featureId: p.id,
      series: {
        entries: spans.map(([s, e], i) =>
          createAnchorEntry(anchor(`P${String(i)}`, [p, c]), pointOf(s), e === null ? null : pointOf(e)),
        ),
      },
    },
  ];
}

const pointOf = (t: number | TimePoint): TimePoint => (typeof t === 'number' ? timePointYear(t) : t);
const at = timePointYear(3500);

describe('parentAbsenceNotice', () => {
  it('後の年に終わる親: 終わる年と、その年も親を指す地物が最上位になることを言う', () => {
    const text = parentAbsenceNotice(histories([[3400, 3600]]), asFeatureId('P'), '北州', at, [asFeatureId('A')], calendar);
    expect(text).toBe(PARENT_ABSENCE_STRINGS.parentEnds('北州', { label: '3600年', that: 'その年' }, null));
    expect(text).toContain('「北州」');
    expect(text).toContain('その年も所属先にこの上位領域を指定している地物は最上位になります');
    expect(text).not.toContain('再び存在');
  });

  it('途切れて再び現れる親: 再び現れる年と、その年も所属が続く場合の読み方を言う', () => {
    const text = parentAbsenceNotice(histories([[3400, 3600], [3700, null]]), asFeatureId('P'), '北州', at, [asFeatureId('A')], calendar);
    expect(text).toContain('3700年に上位領域が再び存在するため');
    expect(text).toContain('その年も所属先にこの上位領域を指定している地物はその下位領域になります');
  });

  it('終わる時点と再び現れる時点が年の途中なら、どちらも月日まで言う', () => {
    const spans = [
      [3400, timePointYearMonthDay(3600, 3, 1)],
      [timePointYearMonthDay(3600, 9, 1), null],
    ] as const;
    const text =
      '上位領域「北州」は3600年3月1日で終了して存在しなくなるため、3600年3月1日も所属先にこの上位領域を指定している地物は最上位になります。' +
      '3600年9月1日に上位領域が再び存在するため、3600年9月1日も所属先にこの上位領域を指定している地物はその下位領域になります';
    for (const notice of [parentAbsenceNotice, mergeParentAbsenceNotice]) {
      expect(notice(histories(spans), asFeatureId('P'), '北州', at, [asFeatureId('A')], calendar)).toBe(text);
    }
  });

  it('引き継ぎが止まる年に親が再び現れる形でも、再び現れる年を言う（B395）', () => {
    // P は 3600〜3700 年に存在しない。A は 3700 年から P の下に属する記録を持つため、3500 年に A を
    // P の下へ移す引き継ぎは 3700 年で止まる。確定すると A は 3600 年から最上位として扱われ、3700
    // 年から P の下に戻る。
    const text = parentAbsenceNotice(
      histories([[3400, 3600], [3700, null]], 3700),
      asFeatureId('P'),
      '北州',
      at,
      [asFeatureId('A')],
      calendar,
    );
    expect(text).toBe(PARENT_ABSENCE_STRINGS.parentEnds('北州', { label: '3600年', that: 'その年' }, { label: '3700年', that: 'その年' }));
  });

  it('ずっと居る親は null。名前が空なら「名前のない上位領域」', () => {
    expect(parentAbsenceNotice(histories([[3400, null]]), asFeatureId('P'), '北州', at, [asFeatureId('A')], calendar)).toBeNull();
    expect(parentAbsenceNotice(histories([[3400, 3600]]), asFeatureId('P'), '', at, [asFeatureId('A')], calendar)).toContain('名前のない上位領域は');
  });
});

describe('mergeParentAbsenceNotice', () => {
  it('親が下位領域ごと終わるなら、結合後の地物も同じ年に終わると言い、最上位になるとは言わない（B730）', () => {
    const said = (...spans: Parameters<typeof histories>[0]) => mergeParentAbsenceNotice(
      histories(spans).map((h) => h.featureId === asFeatureId('P')
        ? { ...h, series: setEndWithChildren(h.series, timePointYear(3600), true, calendar) } : h),
      asFeatureId('P'), '北州', at, [asFeatureId('A')], calendar);
    expect(said([3400, 3600])).toBe(PARENT_ABSENCE_STRINGS.resultEndsWithParent('北州', '3600年', null));
    expect(said([3400, 3600], [3700, null])).toBe(PARENT_ABSENCE_STRINGS.resultEndsWithParent('北州', '3600年', '3700年'));
    // 戻った後に、下位領域を残して終わる年は、今までどおり言う。
    expect(said([3400, 3600], [3700, 3800])).toBe([
      PARENT_ABSENCE_STRINGS.resultEndsWithParent('北州', '3600年', '3700年'),
      PARENT_ABSENCE_STRINGS.parentEnds('北州', { label: '3800年', that: 'その年' }, null),
    ].join('。'));
  });

  it('所属変更と同じく、親を指す地物に限って最上位になると言う（B395）', () => {
    const text = mergeParentAbsenceNotice(histories([[3400, 3600]]), asFeatureId('P'), '北州', at, [asFeatureId('A')], calendar);
    expect(text).toContain('その年も所属先にこの上位領域を指定している地物は最上位になります');
    expect(text).not.toContain('その年から最上位になります');
  });
});
