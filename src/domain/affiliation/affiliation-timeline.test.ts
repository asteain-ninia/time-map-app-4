// 確定後の所属の年表（B395）。引き継ぎが止まる年に上位領域が再び現れる形で、
// 閉じの区間（記録どおり上位領域の下に戻る区間）まで年表に出ることを固定する。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createAggregateFeature, createLeafFeature } from '../feature';
import { existenceIndexOf } from '../hierarchy/existence';
import { asAnchorId, asFeatureId, asRingId, asVertexId, idToString } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';

import { affiliationTimeline } from './affiliation-timeline';
import { planParentCarry, CARRY_DESTINATION } from './parent-carry';

const calendar = getCalendar('gregorian');
const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

/** P（子 C を持つ集約地物）は 1000〜1500 年居ない。A は 1500 年から P の下の記録を持つ。 */
function histories(): readonly FeatureHistory[] {
  const vs = [0, 1, 2, 3].map((i) => createVertex(asVertexId(`v${i}`), { lon: i, lat: i }));
  const ring = createTerritoryRing(asRingId('r'), vs.map((v) => v.id));
  const c = createLeafFeature(asFeatureId('C'), createBasicAttributes('C', 0, 9999), color, createShape([ring]), {
    parentId: asFeatureId('P'),
  });
  const p = createAggregateFeature(asFeatureId('P'), createBasicAttributes('P', 0, 9999), color, [c.id]);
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
          createAnchorEntry(anchor('A1', [a]), timePointYear(0), null),
          createAnchorEntry(anchor('A2', [aUnderP]), timePointYear(1500), null),
        ],
      },
    },
    {
      featureId: p.id,
      series: {
        entries: [
          createAnchorEntry(anchor('P1', [p, c]), timePointYear(0), timePointYear(1000)),
          createAnchorEntry(anchor('P2', [p, c]), timePointYear(1500), null),
        ],
      },
    },
  ];
}

describe('affiliationTimeline', () => {
  it('止まる年＝再び現れる年でも、閉じの区間まで出る（B395）', () => {
    const hs = histories();
    const at = timePointYear(0);
    const index = existenceIndexOf(hs, calendar);
    const [plan] = planParentCarry(
      hs,
      [asFeatureId('A')],
      { kind: CARRY_DESTINATION.Existing, parentId: asFeatureId('P') },
      at,
      calendar,
      index,
    );
    const timeline = affiliationTimeline({
      histories: hs,
      index,
      targetId: asFeatureId('A'),
      destinationParentId: asFeatureId('P'),
      at,
      stopsAt: plan!.stopsAt,
      gainingDuring: [],
    });
    const read = timeline.map((s) => ({
      start: s.interval.start,
      recorded: s.recordedAfterParentId === undefined ? null : idToString(s.recordedAfterParentId),
      after: s.afterParentId === undefined ? null : idToString(s.afterParentId),
    }));
    expect(read).toEqual([
      { start: timePointYear(0), recorded: 'P', after: 'P' },
      { start: timePointYear(1000), recorded: 'P', after: null },
      { start: timePointYear(1500), recorded: 'P', after: 'P' },
    ]);
  });
});
