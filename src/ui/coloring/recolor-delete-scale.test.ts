// 5,000 件で「すべての年から削除」を確定・取り消し・やり直しする重さの検査（4 回目のバグ狩りの 1-2）。
//
// 合成データ（`buildSyntheticProject`。1 件ごとに頂点 4 つと錨 1 本、全部が自動の配色）をパレットに無い色へ
// 塗ってから 1 件消すと、残りの 4,999 件が塗り直しの対象になる。塗り直しの命令が 1 件ずつ色を書いていたときは、
// 書くたびに根が新しくなって全系列を引き直していたので、確定・取り消し・やり直しがそれぞれ
// 0 年で約 1.6 秒、3000 年で約 2.5〜3 秒かかった（件数 × 系列数）。まとめて書くようにした
// 後は 1 回 10〜20ms。上限は直した後の 10 倍以上、直す前の 5 分の 1 以下に置く（ほかの検査と
// 並んで走っても落ちない幅。multi-vertex-drag.fr80.test.ts の流儀）。

import { describe, expect, it } from 'vitest';

import { createColorInfo } from '../../domain/attributes';
import { createHistory, execute, redo, undo } from '../../domain/command/history';
import { rewriteFeatureColorsAtTime } from '../../domain/editing/recolor-at-time';
import { asFeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createDeleteFeatureCommandForRoot } from '../delete-feature-command';
import { buildSyntheticProject } from '../e2e/synthetic-project';
import { buildEmptyProject } from '../file-ops/index';
import { featureByIdAt } from '../live-lookup';

import { maybeComposeAutoRecolor } from './recolor-binding';

const COUNT = 5000;
/** 確定・取り消し・やり直しの 3 回の合計の上限（ms）。直す前は 0 年で約 5 秒、3000 年で約 8 秒。 */
const LIMIT_MS = 1000;

/** 全部の地物を、パレットに無い色で塗る（自動の配色のまま）。塗り直しの対象が全件になる。 */
function paintedOffPalette(root: DomainProject): DomainProject {
  const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
  const writes = root.histories.map(({ featureId }) => ({ featureId, color }));
  return { ...root, histories: rewriteFeatureColorsAtTime(root.histories, writes, timePointYear(0), getCalendar('gregorian')) };
}

describe('5,000 件ですべての年から削除: 塗り直しの確定・取り消し・やり直しが件数の 2 乗にならない', () => {
  for (const year of [0, 3000]) {
    it(`${String(year)} 年で消す`, () => {
      const root = paintedOffPalette(buildSyntheticProject(buildEmptyProject(), COUNT));
      const time = timePointYear(year);
      const target = asFeatureId('syn-0010');
      const command = createDeleteFeatureCommandForRoot(root, target);
      expect(command).not.toBeNull();
      const wrapped = maybeComposeAutoRecolor(command!, root, time);
      // パレットに無い色は塗り直しの答えと違うので、塗り直しを抱えた命令になる（測る対象がある）。
      expect(wrapped).not.toBe(command);

      let history = createHistory(root, 100);
      const started = performance.now();
      history = execute(history, wrapped).history;
      const afterDelete = history.state;
      history = undo(history).history;
      const afterUndo = history.state;
      history = redo(history).history;
      const elapsed = performance.now() - started;

      expect(featureByIdAt(afterDelete, time, target)).toBeUndefined();
      expect(afterUndo).toBe(root);
      expect(history.state).toEqual(afterDelete);
      expect(elapsed).toBeLessThan(LIMIT_MS);
    }, 60_000);
  }
});
