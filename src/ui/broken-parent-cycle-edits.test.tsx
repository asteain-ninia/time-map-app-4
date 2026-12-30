// 所属が循環している壊れた記録（開くときの修復を通さずに渡された形）でも、存続期間の編集・すべての年からの削除・
// 所属変更は、上位領域や下位領域を辿り続けて止まらなくなることがなく、例外を投げずに確定か理由付きの拒否で終わる
// （教訓 5.28）。

import { describe, expect, it } from 'vitest';

import { parentExisting } from '../domain/affiliation/decision';
import { PROCESS_STATUS } from '../domain/consistency/index';
import type { Feature } from '../domain/feature';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { checkConsistency } from '../domain/persistence/consistency';
import type { DomainProject } from '../domain/persistence/serialize';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear as Y } from '../domain/time/time-point';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import { tryCreateDeleteFeatureCommandForRoot } from './delete-feature-command';
import { buildEmptyProject } from './file-ops/save-context';
import { buildChangeStartIntent, buildDeleteAnchorIntent, buildEndHereIntent, buildSetEndIntent } from './property/index';
import { startMove } from './reparent/fixtures-commit-move';

/**
 * S と U が互いを上位領域として指し、その下に州 x と国 P（州 y は 1500 年に独立、直轄領 D）がある。W は循環と
 * 関係のない面。
 */
function broken(): DomainProject {
  const x = leafTile('x', 0, 0, 10, 10, 'S');
  const y = leafTile('y', 20, 0, 10, 10, 'P');
  const free = leafTile('y', 20, 0, 10, 10);
  const d = leafTile('D', 40, 0, 10, 10, 'P');
  const domain: Feature = { ...d.feature, directDomain: true };
  const w = leafTile('W', 60, 0, 10, 10);
  return {
    ...buildEmptyProject(),
    histories: [
      history('S', [{ year: 1000, features: [aggregate('S', 'U')], vertices: [] }]),
      history('U', [{ year: 1000, features: [aggregate('U', 'S')], vertices: [] }]),
      history('P', [{ year: 1000, features: [aggregate('P', 'U')], vertices: [] }]),
      history('x', [{ year: 1000, features: [x.feature], vertices: x.vertices }]),
      history('y', [
        { year: 1000, end: 1500, features: [y.feature], vertices: y.vertices },
        { year: 1500, features: [free.feature], vertices: free.vertices },
      ]),
      history('D', [{ year: 1000, features: [domain], vertices: d.vertices }]),
      history('W', [{ year: 1000, features: [w.feature], vertices: w.vertices }]),
    ],
  };
}

describe('所属が輪になっている壊れた記録の編集は、必ず終わる', () => {
  const root = broken();

  it('見本の記録は、データ整合性チェックが所属の輪を指摘する', () => {
    const found = checkConsistency(root, getCalendar('gregorian')).inconsistencies;
    expect(found.map((i) => i.detail)).toContain('cycle');
  });

  it('どの歴史の錨の存続期間の編集も、確定か理由つきの断りになる', () => {
    let committed = 0;
    const refused = new Set<string>();
    for (const { featureId, series } of root.histories) {
      for (const { anchor } of series.entries) {
        for (const intent of [
          buildEndHereIntent(featureId, anchor.id, Y(1200)),
          buildChangeStartIntent(featureId, anchor.id, Y(900)),
          buildChangeStartIntent(featureId, anchor.id, Y(1300)),
          buildSetEndIntent(featureId, anchor.id, Y(1800)),
          buildDeleteAnchorIntent(featureId, anchor.id),
        ]) {
          const started = createLiveIntervalBinding({ getRoot: () => root }).start(intent);
          if (!started.ok) {
            refused.add(started.reason.code);
            continue;
          }
          // 途中の例外は `Rejected` になって返る。
          expect(started.result.status, `${String(featureId)} ${intent.op}`).toBe(PROCESS_STATUS.Committed);
          committed += 1;
        }
      }
    }
    expect(committed).toBeGreaterThan(20);
    expect([...refused].sort()).toEqual(['endBeyondNextEnd', 'endNotAfterStart', 'startCrossesAnchor', 'wouldBeEmpty']);
  });

  it('どの地物も、全部の年から削除できる', () => {
    for (const { featureId } of root.histories) {
      const built = tryCreateDeleteFeatureCommandForRoot(root, featureId);
      if (built.kind !== 'ready') throw new Error(`${String(featureId)}: ${built.kind}`);
      expect(built.command.execute(root).state.histories.some((h) => h.featureId === featureId)).toBe(false);
    }
  });

  it.each(['S', 'U'])('輪の中の国 %s を、輪の外へ移す確定が終わる', (id) => {
    expect(startMove(root, Y(1100), [fid(id)], parentExisting(fid('W'))).status).toBe('committed');
  });

  it.each(['x', 'P'])('輪の下の %s を移す提案は、階層の矛盾を理由に断る', (id) => {
    expect(() => startMove(root, Y(1100), [fid(id)], parentExisting(fid('W')))).toThrow('hierarchy');
  });
});
