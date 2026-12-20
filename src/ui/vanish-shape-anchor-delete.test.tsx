// H4（バグ狩り 6 回目）: 頂点の削除で形を無くした地物の、前の錨を削除すると、どの年にも存在しなくなるのに
// 中身の無い歴史の錨だけが残り、保存の前の検査が「持ち主の居ない歴史」として保存を止めていた。押す前の板は
// 「どの年にも存在しなくなる」と言うので、確定もそのとおり、持ち主の載る錨が 1 本も無い歴史を丸ごと落とす。
import { describe, expect, it } from 'vitest';

import { previewAnchorIntervalForRoot } from './consistency-interval-binding';
import {
  F,
  VanishApp,
  Y,
  calendar,
  hist,
  issues,
  leafOf,
  preSave,
  project,
  reopen,
  starts,
  verts,
} from './fixtures-vanish-shape';
import { anchorDeleteOutcomeAcross } from './property/existence-status';

const A5 = () => verts([['a0', 0, 0], ['s0', 10, 0], ['s1', 10, 10], ['a3', 0, 10], ['a4', 0, 5]]);
const la = () => leafOf('A', ['a0', 's0', 's1', 'a3', 'a4']);

/** 面 A を 1000 年に描き、1200 年に頂点を 3 点未満まで削除した（A は 1000〜1200 年だけ居る）。 */
function vanishedAt1200(): VanishApp {
  const app = new VanishApp(project([hist('A', [{ year: 1000, features: [la()], vertices: A5() }])]));
  expect(app.deleteVertices('A', 1200, ['a0', 'a3', 'a4'])).toEqual({ status: 'committed', plan: 'delete-feature' });
  expect(starts(app.root, 'A')).toEqual(['1000', '1200']);
  expect(issues(app.root)).toEqual([]);
  return app;
}

describe('H4: 形を無くした地物の前の錨を削除すると、歴史ごと無くなる', () => {
  it('例の形: 1000 年の錨を削除すると、A の歴史が残らず、検査も保存の前の確認も何も言わない', () => {
    const app = vanishedAt1200();
    const before = app.root;
    // 押す前の板（錨の表と時刻レールの右クリックが同じ口を通る）は「どの年にも存在しなくなる」と言う。
    const preview = previewAnchorIntervalForRoot(before, app.intervalIntent('A', 1000));
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(
      anchorDeleteOutcomeAcross(before.histories, preview.finalState.histories, F('A'), Y(1000), calendar),
    ).toEqual({ kind: 'gone' });

    expect(app.deleteAnchor('A', 1000)).toBe('committed');
    expect(starts(app.root, 'A')).toBeNull();
    expect(app.root).toEqual(preview.finalState);
    expect(issues(app.root)).toEqual([]);
    expect(preSave(app.root)).toEqual([]);
    expect(issues(reopen(app.root))).toEqual([]);
    expect(starts(reopen(app.root), 'A')).toBeNull();

    app.undo();
    expect(app.root).toBe(before);
    app.redo();
    expect(starts(app.root, 'A')).toBeNull();
  });

  it('錨のある年（1300 年）に形を無くし、1000 年の錨を削除する', () => {
    const app = new VanishApp(
      project([
        hist('A', [
          { year: 1000, features: [la()], vertices: A5() },
          { year: 1300, features: [la()], vertices: A5() },
        ]),
      ]),
    );
    expect(app.deleteVertices('A', 1300, ['a0', 'a3', 'a4']).status).toBe('committed');
    expect(starts(app.root, 'A')).toEqual(['1000', '1300']);
    expect(app.deleteAnchor('A', 1000)).toBe('committed');
    expect(starts(app.root, 'A')).toBeNull();
    expect(issues(app.root)).toEqual([]);
    expect(preSave(app.root)).toEqual([]);
  });

  it('中身の無い錨（1200 年）の開始年を 1000 年へ動かして中身のある錨を押し出すと、歴史ごと無くなる', () => {
    const app = vanishedAt1200();
    expect(app.changeStart('A', 1200, 1000)).toBe('committed');
    expect(starts(app.root, 'A')).toBeNull();
    expect(issues(app.root)).toEqual([]);
    expect(preSave(app.root)).toEqual([]);
  });

  it('比べる形: 中身のある錨（1000 年）の開始年を 1200 年へ動かすと、A は 1200 年から居る', () => {
    const app = vanishedAt1200();
    expect(app.changeStart('A', 1000, 1200)).toBe('committed');
    expect(starts(app.root, 'A')).toEqual(['1200']);
    expect(issues(app.root)).toEqual([]);
  });

  it('比べる形: 中身の無い錨（1200 年）を削除すると、A はずっと続く（1 つ前の記録の姿が続く）', () => {
    const app = vanishedAt1200();
    const preview = previewAnchorIntervalForRoot(app.root, app.intervalIntent('A', 1200));
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(
      anchorDeleteOutcomeAcross(app.root.histories, preview.finalState.histories, F('A'), Y(1200), calendar)?.kind,
    ).toBe('previous-continues');
    expect(app.deleteAnchor('A', 1200)).toBe('committed');
    expect(starts(app.root, 'A')).toEqual(['1000']);
    expect(issues(app.root)).toEqual([]);
  });
});
