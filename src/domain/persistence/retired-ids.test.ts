// B640: 記録から無くなった地物の番号の覚えと、それを避ける採番。

import { describe, expect, it } from 'vitest';

import { fid, history, leafTile } from '../deletion/fixtures';
import { deterministicMint } from '../promotion/materialize-over-time';
import { richValidProject } from './fixtures';
import { retireAbsentFeatureIds, withRetiredFeatureIds } from './retired-ids';
import { projectsEqual, serialize, type DomainProject } from './serialize';

function project(...owners: readonly string[]): DomainProject {
  return {
    ...richValidProject(),
    histories: owners.map((id, i) => {
      const tile = leafTile(id, i * 20, 0, 10, 10);
      return history(id, [{ year: 0, features: [tile.feature], vertices: tile.vertices }]);
    }),
  };
}

describe('無くなった地物の番号の覚え', () => {
  it('無くなった番号だけを足し、取り消しで古い記録へ戻っても引き継ぐ', () => {
    const empty = project('a');
    const made = withRetiredFeatureIds(empty, project('a', 'b'));
    expect(made.retiredFeatureIds).toBeUndefined();
    // 作った確定の取り消し: 作った番号が無くなる。戻る先の記録は覚えを持っていない。
    const undone = withRetiredFeatureIds(made, empty);
    expect(undone.retiredFeatureIds).toEqual([fid('b')]);
    // 続けて別の確定をしても残る。
    const next = withRetiredFeatureIds(undone, project('a', 'c'));
    expect(next.retiredFeatureIds).toEqual([fid('b')]);
    // 番号が記録に戻れば、覚えから外れる。
    expect(withRetiredFeatureIds(next, project('a', 'b', 'c')).retiredFeatureIds).toBeUndefined();
  });

  it('足すものが無ければ、渡した記録をそのまま返す', () => {
    const before = project('a');
    const after = { ...before, histories: [...before.histories] };
    expect(withRetiredFeatureIds(before, after)).toBe(after);
    expect(retireAbsentFeatureIds(before, [fid('a')])).toBe(before);
  });

  it('覚えは保存せず、記録が同じかの比べにも入れない', () => {
    const plain = project('a');
    const retired = retireAbsentFeatureIds(plain, [fid('gone')]);
    expect(retired.retiredFeatureIds).toEqual([fid('gone')]);
    expect(serialize(retired)).toEqual(serialize(plain));
    expect(projectsEqual(retired, plain)).toBe(true);
  });

  it('採番は覚えの番号と作業リストの番号を避け、同じ記録からは同じ番号を出す', () => {
    const plain = project('a');
    const first = deterministicMint(plain)('f');
    const retired = retireAbsentFeatureIds(plain, [fid(first)]);
    const listed: DomainProject = {
      ...plain,
      bundles: [
        { presetId: null, label: 'x', kind: 'expression', expression: 'x', cursor: 0, createdAt: '2026-12-25T00:00:00.000Z',
          members: [{ featureId: first, baselineName: '', baselineKindLabel: '' }] },
      ],
    };
    for (const p of [retired, listed]) {
      const next = deterministicMint(p)('f');
      expect(next).not.toBe(first);
      expect(deterministicMint(p)('f')).toBe(next);
    }
  });
});
