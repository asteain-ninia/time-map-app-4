// B1551: 線情報どうしで共有する、一直線上の途中の頂点を片方の線から削除すると、
// 共有している全部の線から消える（面情報と同じ）。確認の「形は変わりません」の判定も、
// 線の一直線上の頂点だけの削除では真になる。

import { describe, expect, it } from 'vitest';

import { asFeatureId, asVertexId } from '../domain/ids';
import { referencedVertexIds } from '../domain/feature';
import type { DomainRoot } from './consistency-context';
import { lineOf } from './fixtures-edit-rig';
import { VanishApp, Y, hist, issues, project, reopen, starts, verts } from './fixtures-vanish-shape';
import { featuresAt } from './live-lookup';
import { buildVertexDeletePlan } from './vertex-delete';

/** その年の地物 `id` が引く頂点 id（居なければ null）。 */
function citedAt(root: DomainRoot, id: string, year: number): string[] | null {
  const f = featuresAt(root, Y(year)).find((x) => x.id === asFeatureId(id));
  return f === undefined ? null : referencedVertexIds(f).map(String);
}

const V = verts([['a', 0, 0], ['b', 10, 0], ['c', 20, 0]]);

describe('B1551 線の一直線上の共有頂点の削除', () => {
  it('同じ a–b–c を共有する2本の線の片方から b を消すと、両方から消える。後の年の記録からも消え、前の年には残る', () => {
    const root = project([
      hist('L', [{ year: 0, features: [lineOf('L', ['a', 'b', 'c'])], vertices: V }]),
      hist('M', [
        { year: 0, features: [lineOf('M', ['a', 'b', 'c'])], vertices: V },
        { year: 2500, features: [lineOf('M', ['a', 'b', 'c'])], vertices: V },
      ]),
    ]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('L', 1500, ['b'])).toEqual({ status: 'committed', plan: 'survive' });

    for (const id of ['L', 'M']) expect(citedAt(app.root, id, 1000)).toContain('b');
    for (const year of [1500, 2600]) {
      expect(citedAt(app.root, 'L', year), `L ${String(year)}`).not.toContain('b');
      expect(citedAt(app.root, 'M', year), `M ${String(year)}`).not.toContain('b');
    }
    expect(starts(app.root, 'M')).toEqual(['0', '1500', '2500']);
    expect(issues(app.root)).toEqual([]);
    expect(issues(reopen(app.root))).toEqual([]);

    // 取り消し1回で両方戻る。
    app.undo();
    expect(app.root).toBe(root);
  });

  it('線の一直線上の頂点だけの削除は、確認で形が変わらないと判定する。曲がった頂点では変わると判定する', () => {
    const straight = project([
      hist('L', [{ year: 0, features: [lineOf('L', ['a', 'b', 'c'])], vertices: V }]),
    ]);
    const plan = buildVertexDeletePlan(
      { getRoot: () => straight, getTime: () => Y(100) },
      { ownerFeatureId: asFeatureId('L'), vertexIds: new Set([asVertexId('b')]) },
    );
    expect(plan).toMatchObject({ kind: 'survive', shapeKept: true });

    const bentVerts = verts([['a', 0, 0], ['b', 10, 10], ['c', 20, 0]]);
    const bent = project([
      hist('L', [{ year: 0, features: [lineOf('L', ['a', 'b', 'c'])], vertices: bentVerts }]),
    ]);
    const bentPlan = buildVertexDeletePlan(
      { getRoot: () => bent, getTime: () => Y(100) },
      { ownerFeatureId: asFeatureId('L'), vertexIds: new Set([asVertexId('b')]) },
    );
    expect(bentPlan).toMatchObject({ kind: 'survive', shapeKept: false });
  });

  it('同じ辺の上の2つの頂点をまとめて選んで削除すると、2つとも両方の線から消える', () => {
    const W = verts([['a', 0, 0], ['b', 10, 0], ['g', 15, 0], ['c', 20, 0]]);
    const root = project([
      hist('L', [{ year: 0, features: [lineOf('L', ['a', 'b', 'g', 'c'])], vertices: W }]),
      hist('M', [{ year: 0, features: [lineOf('M', ['a', 'b', 'g', 'c'])], vertices: W }]),
    ]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('L', 1500, ['b', 'g']).status).toBe('committed');
    expect(citedAt(app.root, 'L', 1500)).toEqual(['a', 'c']);
    expect(citedAt(app.root, 'M', 1500)).toEqual(['a', 'c']);
    expect(citedAt(app.root, 'M', 1000)).toEqual(['a', 'b', 'g', 'c']);
    expect(issues(app.root)).toEqual([]);
  });

  it('端で引く線が同居しても、途中で引く線の後の年の記録から消える。端の線には残る', () => {
    const W = verts([['a', 0, 0], ['b', 10, 0], ['c', 20, 0], ['d', 10, 10]]);
    const root = project([
      hist('L', [
        { year: 0, features: [lineOf('L', ['a', 'b', 'c'])], vertices: W },
        { year: 2500, features: [lineOf('L', ['a', 'b', 'c'])], vertices: W },
      ]),
      hist('M', [
        { year: 0, features: [lineOf('M', ['a', 'b', 'c'])], vertices: W },
        { year: 2500, features: [lineOf('M', ['a', 'b', 'c'])], vertices: W },
      ]),
      hist('K', [{ year: 0, features: [lineOf('K', ['b', 'd'])], vertices: W }]),
    ]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('L', 1500, ['b']).status).toBe('committed');
    expect(citedAt(app.root, 'M', 1600)).toEqual(['a', 'c']);
    expect(citedAt(app.root, 'M', 2600)).toEqual(['a', 'c']);
    expect(citedAt(app.root, 'K', 2600)).toEqual(['b', 'd']);
    expect(citedAt(app.root, 'M', 1000)).toEqual(['a', 'b', 'c']);
  });

  it('同じ記録に途中と端の線が同居しても、途中の線の後の年の記録から消える', () => {
    const W = verts([['a', 0, 0], ['b', 10, 0], ['c', 20, 0], ['d', 10, 10]]);
    const both = [lineOf('M', ['a', 'b', 'c']), lineOf('K', ['b', 'd'])];
    const root = project([
      hist('L', [{ year: 0, features: [lineOf('L', ['a', 'b', 'c'])], vertices: W }]),
      hist('M', [
        { year: 0, features: both, vertices: W },
        { year: 2500, features: both, vertices: W },
      ]),
    ]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('L', 1500, ['b']).status).toBe('committed');
    expect(citedAt(app.root, 'M', 1600)).toEqual(['a', 'c']);
    expect(citedAt(app.root, 'M', 2600)).toEqual(['a', 'c']);
    expect(citedAt(app.root, 'K', 2600)).toEqual(['b', 'd']);
  });
});
