// 所属変更・結ぶの板の「親が後の年に居なくなる」予告の文（B146）。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createAggregateFeature, createLeafFeature } from '../../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';
import { PARENT_ABSENCE_STRINGS } from '../strings';

import { mergeParentAbsenceNotice, parentAbsenceNotice } from './parent-absence-notice';

const calendar = getCalendar('gregorian');
const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

/** 子 C を持つ親 P。`spans` の区間だけ居る（[3400,3600) と [3700,∞) など）。A は 3000 年から無期限。 */
function histories(spans: readonly (readonly [number, number | null])[]): readonly FeatureHistory[] {
  const vs = [0, 1, 2, 3].map((i) => createVertex(asVertexId(`v${i}`), { lon: i, lat: i }));
  const ring = createTerritoryRing(asRingId('r'), vs.map((v) => v.id));
  const c = createLeafFeature(asFeatureId('C'), createBasicAttributes('C', 0, 9999), color, createShape([ring]), {
    parentId: asFeatureId('P'),
  });
  const p = createAggregateFeature(asFeatureId('P'), createBasicAttributes('P', 0, 9999), color, [c.id]);
  const a = createLeafFeature(asFeatureId('A'), createBasicAttributes('A', 0, 9999), color, createShape([ring]));
  const anchor = (id: string, features: Parameters<typeof createAnchorSnapshot>[0]) =>
    createAnchor(asAnchorId(id), createAnchorSnapshot(features, createVertexStore(vs)));
  return [
    { featureId: a.id, series: { entries: [createAnchorEntry(anchor('A1', [a]), timePointYear(3000), null)] } },
    {
      featureId: p.id,
      series: {
        entries: spans.map(([s, e], i) =>
          createAnchorEntry(anchor(`P${String(i)}`, [p, c]), timePointYear(s), e === null ? null : timePointYear(e)),
        ),
      },
    },
  ];
}

const at = timePointYear(3500);

describe('parentAbsenceNotice', () => {
  it('後の年に終わる親: 終わる年と、その年も親を指す地物が最上位になることを言う', () => {
    const text = parentAbsenceNotice(histories([[3400, 3600]]), asFeatureId('P'), '北州', at, [asFeatureId('A')], calendar);
    expect(text).toBe(PARENT_ABSENCE_STRINGS.parentEnds('北州', '3600年', null));
    expect(text).toContain('「北州」');
    expect(text).toContain('その年もこの上位領域を指す地物は、最上位になります');
    expect(text).not.toContain('再び現れ');
  });

  it('途切れて再び現れる親: 再び現れる年と、その年も所属が続く場合の読み方を言う', () => {
    const text = parentAbsenceNotice(histories([[3400, 3600], [3700, null]]), asFeatureId('P'), '北州', at, [asFeatureId('A')], calendar);
    expect(text).toContain('3700年に上位領域が再び現れます');
    expect(text).toContain('その年もこの上位領域を指す地物は、その下位領域になります');
  });

  it('ずっと居る親は null。名前が空なら「名前のない上位領域」', () => {
    expect(parentAbsenceNotice(histories([[3400, null]]), asFeatureId('P'), '北州', at, [asFeatureId('A')], calendar)).toBeNull();
    expect(parentAbsenceNotice(histories([[3400, 3600]]), asFeatureId('P'), '', at, [asFeatureId('A')], calendar)).toContain('名前のない上位領域は');
  });
});

describe('mergeParentAbsenceNotice', () => {
  it('所属変更と同じく、親を指す地物に限って最上位になると言う（B395）', () => {
    const text = mergeParentAbsenceNotice(histories([[3400, 3600]]), asFeatureId('P'), '北州', at, [asFeatureId('A')], calendar);
    expect(text).toContain('その年もこの上位領域を指す地物は、最上位になります');
    expect(text).not.toContain('その年から最上位になります');
  });
});
