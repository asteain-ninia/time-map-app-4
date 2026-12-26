// 直轄領の名前は、上位領域の改名の年に付いて行く。上位領域の改名の年にある直轄領の歴史の錨を動かしても、同じ年に同じ中身の
// 歴史の錨がまたできて記録が変わらないので、確定せずに理由を言う（何も起きない取り消しの 1 手を積まない）。

import { describe, expect, it } from 'vitest';

import type { Feature } from '../domain/feature';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { checkConsistency } from '../domain/persistence/consistency';
import type { DomainProject } from '../domain/persistence/serialize';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear as Y } from '../domain/time/time-point';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import { buildEmptyProject } from './file-ops/save-context';
import { withName } from './fixtures-app-bench';
import { buildChangeStartIntent } from './property/index';

describe('直轄領の歴史の錨の開始年の変更', () => {
  it('国を改名した年の直轄領の歴史の錨を 1400 年へ動かしても記録が変わらないので、そのことで断る', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'A');
    const d = leafTile('D', 20, 0, 10, 10, 'A');
    const domain = (name: string): Feature => ({ ...withName(d.feature, name), directDomain: true });
    const root: DomainProject = {
      ...buildEmptyProject(),
      histories: [
        history('A', [
          { year: 1000, features: [withName(aggregate('A'), '甲国')], vertices: [] },
          { year: 1300, features: [withName(aggregate('A'), '乙国')], vertices: [] },
        ]),
        history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
        history('D', [
          { year: 1000, features: [domain('甲国 直轄領')], vertices: d.vertices },
          { year: 1300, features: [domain('乙国 直轄領')], vertices: d.vertices },
        ]),
      ],
    };
    expect(checkConsistency(root, getCalendar('gregorian')).inconsistencies).toEqual([]);
    const anchorId = root.histories.find((h) => h.featureId === fid('D'))!.series.entries[1]!.anchor.id;
    const tried = createLiveIntervalBinding({ getRoot: () => root }).start(buildChangeStartIntent(fid('D'), anchorId, Y(1400)));
    expect(tried).toMatchObject({ ok: false, reason: { code: 'startLeavesRecordsUnchanged' } });
  });
});
