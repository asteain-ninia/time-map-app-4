// B640: 記録から無くなった地物の番号の覚えと、それを避ける採番。

import { describe, expect, it } from 'vitest';

import { fid, history, leafTile } from '../deletion/fixtures';
import { deterministicMint } from '../promotion/materialize-over-time';
import { richValidProject } from './fixtures';
import { withRetiredFeatureIds } from './retired-ids';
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
  it('どの年にも居ない番号だけを覚え、番号が記録に戻るか、作業リストが無くなれば外す', () => {
    const held = [fid('a'), fid('b')];
    const deleted = withRetiredFeatureIds(project('a'), held);
    expect(deleted.retiredFeatureIds).toEqual([fid('b')]);
    expect(withRetiredFeatureIds({ ...deleted, histories: project('a', 'b').histories }, held)).not.toHaveProperty('retiredFeatureIds');
    expect(withRetiredFeatureIds(deleted, [])).not.toHaveProperty('retiredFeatureIds');
  });

  it('覚えが変わらなければ、渡した記録をそのまま返す', () => {
    const plain = project('a');
    expect(withRetiredFeatureIds(plain, [])).toBe(plain);
    expect(withRetiredFeatureIds(plain, [fid('a')])).toBe(plain);
    const retired = withRetiredFeatureIds(plain, [fid('b')]);
    expect(withRetiredFeatureIds(retired, [fid('b')])).toBe(retired);
  });

  it('覚えは保存せず、記録が同じかの比べにも入れない', () => {
    const plain = project('a');
    const retired = withRetiredFeatureIds(plain, [fid('gone')]);
    expect(retired.retiredFeatureIds).toEqual([fid('gone')]);
    expect(serialize(retired)).toEqual(serialize(plain));
    expect(projectsEqual(retired, plain)).toBe(true);
  });

  it('採番は覚えの番号と作業リストの番号を避け、同じ記録からは同じ番号を出す', () => {
    const plain = project('a');
    const first = deterministicMint(plain)('f');
    const retired = withRetiredFeatureIds(plain, [fid(first)]);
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
