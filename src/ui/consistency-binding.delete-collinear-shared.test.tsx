// 問 22（所有者の答え 2026-12-11）: 隣り合う面情報が共有する、境の途中の（両隣の頂点と一直線に並ぶ）頂点を、片方の
// 面情報を選んで削除したときは、共有している全部の面情報から消す（形はどれも変わらない）。片方からだけ消すと、もう片方の
// 頂点が削除した側のまっすぐになった辺の途中に乗り（T 字）、後でその頂点を動かすと隙間ができた。一直線でない頂点の削除は
// 今のまま（選んだ面情報からだけ消す。`consistency-binding.deleted-shared-vertex.test.tsx`）。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes } from '../domain/attributes';
import { createLeafFeature, referencedVertexIds, type Feature } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { detectUnsharedSeamInconsistencies } from '../domain/persistence/consistency';
import { createShape, createTerritoryRing } from '../domain/ring';
import { getVertex } from '../domain/vertex';
import type { DomainRoot } from './consistency-binding';
import { Y, VanishApp, calendar, hist, issues, leafOf, project, reopen, verts } from './fixtures-vanish-shape';
import { featuresAt, verticesAt } from './live-lookup';
import { APP_STRINGS } from './shell/strings';

/** その年の地物 `id` が引く頂点 id（居なければ null）。 */
function citedAt(root: DomainRoot, id: string, year: number): string[] | null {
  const f = featuresAt(root, Y(year)).find((x) => x.id === asFeatureId(id));
  return f === undefined ? null : referencedVertexIds(f).map(String);
}

/** その年の地物 `id` の輪の座標の並び（形が変わっていないかを見る。一直線上の途中の点は除く）。 */
function cornersAt(root: DomainRoot, id: string, year: number): string {
  const f = featuresAt(root, Y(year)).find((x) => x.id === asFeatureId(id));
  if (f === undefined) return '居ない';
  const store = verticesAt(root, Y(year));
  const pts = referencedVertexIds(f).map((v) => getVertex(store, v)!.coordinate);
  const corners = pts.filter((p, i) => {
    const a = pts[(i + pts.length - 1) % pts.length]!;
    const b = pts[(i + 1) % pts.length]!;
    return (b.lon - a.lon) * (p.lat - a.lat) - (b.lat - a.lat) * (p.lon - a.lon) !== 0;
  });
  return corners.map((p) => `${String(p.lon)},${String(p.lat)}`).join(' ');
}

const seams = (root: DomainRoot): string[] =>
  detectUnsharedSeamInconsistencies(root.histories, calendar).map(
    (i) => `${i.featureIds.join(',')}@${i.atTime === undefined ? '' : String(i.atTime.year)}`,
  );

/** 名前だけを変えた記録（後の年の錨を作る）。 */
function renamed(f: Feature, name: string): Feature {
  if (f.kind !== 'leaf') throw new Error('末端だけ');
  return createLeafFeature(f.id, createBasicAttributes(name, 0, 9999), f.color, f.shape);
}

// 甲（H, 左）と乙（D, 右）は 0 年から辺 q–d–p を共有する。d は q と p を結ぶ線の上（一直線上の途中の頂点）。
// D は 2500 年に、H は 3000 年に名前を変えた錨を持つ（後の錨へも消すことを見る）。
const V = verts([
  ['h0', 0, 0], ['q', 10, 0], ['d', 10, 5], ['p', 10, 10], ['h3', 0, 10],
  ['d1', 20, 0], ['d2', 20, 10], ['e', 20, 5],
]);
const H = leafOf('H', ['h0', 'q', 'd', 'p', 'h3']);
const D = leafOf('D', ['q', 'd1', 'd2', 'p', 'd']);

describe('境の途中の一直線上の共有頂点を片方から削除すると、共有している全部の面情報から消える（問 22）', () => {
  const base = project([
    hist('H', [
      { year: 0, features: [H], vertices: V },
      { year: 3000, features: [renamed(H, '後の甲')], vertices: V },
    ]),
    hist('D', [
      { year: 0, features: [D], vertices: V },
      { year: 2500, features: [renamed(D, '後の乙')], vertices: V },
    ]),
  ]);

  it('削除した年から、甲にも乙にも d が無い。形は変わらず、前の年は両方に残り、境は共有頂点でつながったまま', () => {
    expect(seams(base)).toEqual([]);
    const app = new VanishApp(base);
    expect(app.deleteVertices('H', 1500, ['d'])).toEqual({ status: 'committed', plan: 'survive' });
    const after = app.root;

    for (const year of [1500, 2600, 3500]) {
      expect(citedAt(after, 'H', year), `甲 ${String(year)}`).not.toContain('d');
      expect(citedAt(after, 'D', year), `乙 ${String(year)}`).not.toContain('d');
    }
    expect(citedAt(after, 'H', 1000)).toContain('d');
    expect(citedAt(after, 'D', 1000)).toContain('d');
    for (const year of [1000, 1500, 2600, 3500]) {
      expect(cornersAt(after, 'H', year)).toBe(cornersAt(base, 'H', year));
      expect(cornersAt(after, 'D', year)).toBe(cornersAt(base, 'D', year));
    }
    expect(seams(after)).toEqual([]);
    expect(issues(after)).toEqual([]);
    expect(issues(reopen(after))).toEqual([]);

    // 取り消し 1 回で全部戻り、やり直すとまた両方から消える。
    app.undo();
    expect(app.root).toBe(base);
    app.redo();
    expect(app.root).toBe(after);
  });

  it('乙の側を選んで削除しても同じ', () => {
    const app = new VanishApp(base);
    expect(app.deleteVertices('D', 1500, ['d']).status).toBe('committed');
    expect(citedAt(app.root, 'H', 1500)).not.toContain('d');
    expect(citedAt(app.root, 'D', 3500)).not.toContain('d');
    expect(seams(app.root)).toEqual([]);
  });

  it('同じ境の上の 2 つの頂点をまとめて選んで削除すると、2 つとも両方から消える', () => {
    const W = verts([
      ['h0', 0, 0], ['q', 10, 0], ['d', 10, 4], ['g', 10, 7], ['p', 10, 10], ['h3', 0, 10],
      ['d1', 20, 0], ['d2', 20, 10],
    ]);
    const root = project([
      hist('H', [{ year: 0, features: [leafOf('H', ['h0', 'q', 'd', 'g', 'p', 'h3'])], vertices: W }]),
      hist('D', [{ year: 0, features: [leafOf('D', ['q', 'd1', 'd2', 'p', 'g', 'd'])], vertices: W }]),
    ]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('H', 1500, ['d', 'g']).status).toBe('committed');
    expect(citedAt(app.root, 'D', 1500)).toEqual(['q', 'd1', 'd2', 'p']);
    expect(citedAt(app.root, 'H', 1500)).toEqual(['h0', 'q', 'p', 'h3']);
    expect(seams(app.root)).toEqual([]);
  });

  it('後の年に頂点が動いて角になる錨からは、どちらからも消さない', () => {
    const moved = verts([
      ['h0', 0, 0], ['q', 10, 0], ['d', 12, 5], ['p', 10, 10], ['h3', 0, 10],
      ['d1', 20, 0], ['d2', 20, 10],
    ]);
    const root = project([
      hist('H', [
        { year: 0, features: [H], vertices: V },
        { year: 2500, features: [H], vertices: moved },
      ]),
      hist('D', [
        { year: 0, features: [D], vertices: V },
        { year: 2500, features: [D], vertices: moved },
      ]),
    ]);
    expect(seams(root)).toEqual([]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('H', 1500, ['d']).status).toBe('committed');
    expect(citedAt(app.root, 'D', 2000)).not.toContain('d');
    expect(citedAt(app.root, 'H', 2600)).toContain('d');
    expect(citedAt(app.root, 'D', 2600)).toContain('d');
    expect(seams(app.root)).toEqual([]);
    expect(issues(app.root)).toEqual([]);
  });

  it('3 つの面情報が集まる点（ほかの面情報には角）は、削除を断って理由を言う（仮決定 28）', () => {
    // 右側は d で上下に分かれる（D1 は下、D2 は上）。d は甲には一直線上の途中、D1・D2 には角。
    const lower = createLeafFeature(
      asFeatureId('D1'),
      createBasicAttributes('D1の名', 0, 9999),
      D.color,
      createShape([createTerritoryRing(asRingId('r-D1'), ['q', 'd1', 'e', 'd'].map(asVertexId))]),
    );
    const upper = leafOf('D2', ['d', 'e', 'd2', 'p']);
    const root = project([
      hist('H', [{ year: 0, features: [H], vertices: V }]),
      hist('D1', [{ year: 0, features: [lower], vertices: V }]),
      hist('D2', [{ year: 0, features: [upper], vertices: V }]),
    ]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('H', 1500, ['d'])).toEqual({
      status: `refused: ${APP_STRINGS.vertexDeleteRefusedJunction('1500年')}`,
      plan: 'refused',
    });
    expect(app.root).toBe(root);
    // 角の側（D1）から選んだときは、今までどおり D1 からだけ消す（D1 の形が変わる削除）。
    expect(app.deleteVertices('D1', 1500, ['d']).status).toBe('committed');
  });

  it('後の年に、その頂点がほかの面情報の角になる記録があり、後ろの歴史の錨まで消すことになるときも断る（審査の低い指摘 7）', () => {
    // 乙は 2000 年に d を通る線で上下 2 つ（D1・D2）に分かれる。甲は 1800 年に名前だけ変えた歴史の錨を持つ。
    const lower = leafOf('D1', ['q', 'd1', 'e', 'd']);
    const upper = leafOf('D2', ['d', 'e', 'd2', 'p']);
    const root = project([
      hist('H', [
        { year: 0, features: [H], vertices: V },
        { year: 1800, features: [renamed(H, '後の甲')], vertices: V },
      ]),
      hist('D', [{ year: 0, end: 2000, features: [D], vertices: V }]),
      hist('D1', [{ year: 2000, features: [lower], vertices: V }]),
      hist('D2', [{ year: 2000, features: [upper], vertices: V }]),
    ]);
    expect(seams(root)).toEqual([]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('H', 1500, ['d']).status).toBe(`refused: ${APP_STRINGS.vertexDeleteRefusedJunction('2000年')}`);
    expect(app.root).toBe(root);
  });

  it('後の年に角になる点でも、その年の記録に削除が届かないなら断らない（再審査の低い指摘 1 の (a)）', () => {
    // 乙は 2000 年に d を通る線で上下 2 つに分かれる。甲も 2000 年から別の記録を持つので、1500 年の削除は 2000 年に届かない。
    const lower = leafOf('D1', ['q', 'd1', 'e', 'd']);
    const upper = leafOf('D2', ['d', 'e', 'd2', 'p']);
    const root = project([
      hist('H', [
        { year: 0, features: [H], vertices: V },
        { year: 2000, features: [renamed(H, '後の甲')], vertices: V },
      ]),
      hist('D', [{ year: 0, end: 2000, features: [D], vertices: V }]),
      hist('D1', [{ year: 2000, features: [lower], vertices: V }]),
      hist('D2', [{ year: 2000, features: [upper], vertices: V }]),
    ]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('H', 1500, ['d']).status).toBe('committed');
    expect(citedAt(app.root, 'H', 1500)).not.toContain('d');
    expect(citedAt(app.root, 'D', 1500)).not.toContain('d');
    expect(citedAt(app.root, 'H', 2500)).toContain('d');
    expect(seams(app.root)).toEqual([]);
    expect(issues(app.root)).toEqual([]);
  });

  it('面情報の頂点を全部選んでその年の面情報ごと消すときは、3 つの面情報が集まる点が入っていても断らない（再審査の低い指摘 1 の (b)）', () => {
    const lower = leafOf('D1', ['q', 'd1', 'e', 'd']);
    const upper = leafOf('D2', ['d', 'e', 'd2', 'p']);
    const root = project([
      hist('H', [{ year: 0, features: [H], vertices: V }]),
      hist('D1', [{ year: 0, features: [lower], vertices: V }]),
      hist('D2', [{ year: 0, features: [upper], vertices: V }]),
    ]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('H', 1500, ['h0', 'q', 'd', 'p', 'h3'])).toEqual({ status: 'committed', plan: 'delete-feature' });
    expect(citedAt(app.root, 'H', 1500)).toBeNull();
    expect(citedAt(app.root, 'D1', 1500)).toContain('d');
  });
});
