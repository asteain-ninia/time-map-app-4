import { describe, expect, it } from 'vitest';

import { createAnchorEntry, resolveAt } from '../anchor-series';
import { makeAnchor } from '../anchor-series.arbitraries';
import { asFeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import { reshapeInOwnHistory } from './anchor-write';

const cal = getCalendar('gregorian');

// 同じ年に始まる歴史の錨が 2 つある履歴（開くときの検査で「時間の矛盾」になる壊れた記録）。その年に見えているのは
// 後ろの歴史の錨（resolveAt）で、地物はそこに載っている。分割・穴あけ・競合解決での削りの書き戻しは、その後ろの
// 歴史の錨を元にして書く。
describe('reshapeInOwnHistory: 始まりの重複した系列では、その年に見えている後ろの錨を書き換える', () => {
  it('前の錨に地物が無くても投げずに、後ろの錨の地物を書き換える', () => {
    const featureId = asFeatureId('f-2');
    const front = createAnchorEntry(makeAnchor(1), timePointYear(100), null); // 地物 f-1 だけ
    const back = createAnchorEntry(makeAnchor(2), timePointYear(100), null); // 地物 f-2
    const history: FeatureHistory = { featureId, series: { entries: [front, back] } };
    const at = timePointYear(100);
    const effective = resolveAt(history.series, at, cal);
    expect(effective.kind === 'present' && effective.entry.anchor.id).toBe(back.anchor.id);

    const renamed = 'renamed';
    const out = reshapeInOwnHistory(
      [history],
      featureId,
      at,
      (f) => ({ ...f, attributes: { ...f.attributes, name: renamed } }),
      [],
      cal, 'userEdit',
    );

    expect(out).toBeDefined();
    const written = out![0]!.series.entries;
    expect(written).toHaveLength(1);
    const feature = written[0]!.anchor.snapshot.features.find((f) => f.id === featureId);
    expect(feature?.attributes.name).toBe(renamed);
  });
});
