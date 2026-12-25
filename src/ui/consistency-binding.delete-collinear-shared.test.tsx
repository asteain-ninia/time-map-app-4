// 問 22（所有者の答え 2026-12-11）: 隣り合う面情報が共有する、境の途中の（両隣の頂点と一直線に並ぶ）頂点を、片方の
// 面情報を選んで削除したときは、共有している全部の面情報から消す（形はどれも変わらない）。片方からだけ消すと、もう片方の
// 頂点が削除した側のまっすぐになった辺の途中に乗り（T 字）、後でその頂点を動かすと隙間ができた。一直線でない頂点の削除は
// 今のまま（選んだ面情報からだけ消す。`consistency-binding.deleted-shared-vertex.test.tsx`）。
//
// 所有者の答え 2026-12-13: まっすぐな所の頂点も特別扱いせず、見ている年から消す。その頂点を共有している面情報には、見ている
// 年の歴史の錨が 1 本ずつでき、前の年には頂点が残る（角の頂点の削除と同じ書き方）。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes } from '../domain/attributes';
import { createLeafFeature, referencedVertexIds, type Feature } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { detectUnsharedSeamInconsistencies } from '../domain/persistence/consistency';
import { createShape, createTerritoryRing } from '../domain/ring';
import { getVertex } from '../domain/vertex';
import type { DomainRoot } from './consistency-context';
import { distinctAnchorTimes } from '../domain/persistence/consistency';
import { buildForest } from '../domain/hierarchy/forest';
import { detectTerminalOverlaps } from '../domain/spatial/overlap';
import { extractTerminalShapes } from '../domain/spatial/terminals';
import { Y, VanishApp, aggOf, calendar, hist, issues, leafOf, project, reopen, starts, verts } from './fixtures-vanish-shape';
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

/** 全部の年（錨の切れ目）の、面情報どうしの重なりの組。 */
function overlaps(root: DomainRoot): string[] {
  return distinctAnchorTimes(root.histories, calendar).flatMap((t) =>
    detectTerminalOverlaps(extractTerminalShapes(buildForest(featuresAt(root, t)), verticesAt(root, t))).map(
      (p) => `${[String(p.a), String(p.b)].sort().join('×')}@${String(t.year)}`,
    ),
  );
}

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

  it('1500 年から先の甲にも乙にも d が無く、1000 年には残る。どちらにも 1500 年の歴史の錨が 1 本できる。形は変わらず、境は共有頂点でつながったまま', () => {
    expect(seams(base)).toEqual([]);
    const far = hist('遠方', [{
      year: 0,
      features: [leafOf('遠方', ['f0', 'f1', 'f2', 'f3'])],
      vertices: verts([['f0', 40, 0], ['f1', 50, 0], ['f2', 50, 10], ['f3', 40, 10]]),
    }]);
    const root = project([...base.histories, far]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('H', 1500, ['d'])).toEqual({ status: 'committed', plan: 'survive' });
    const after = app.root;

    for (const id of ['H', 'D']) expect(citedAt(after, id, 1000)).toContain('d');
    for (const year of [1500, 2600, 3500]) {
      expect(citedAt(after, 'H', year), `甲 ${String(year)}`).not.toContain('d');
      expect(citedAt(after, 'D', year), `乙 ${String(year)}`).not.toContain('d');
    }
    expect(starts(after, 'H')).toEqual(['0', '1500', '3000']);
    expect(starts(after, 'D')).toEqual(['0', '1500', '2500']);
    for (const year of [1000, 1500, 2600, 3500]) {
      expect(cornersAt(after, 'H', year)).toBe(cornersAt(base, 'H', year));
      expect(cornersAt(after, 'D', year)).toBe(cornersAt(base, 'D', year));
    }
    expect(seams(after)).toEqual([]);
    expect(issues(after)).toEqual([]);
    expect(issues(reopen(after))).toEqual([]);
    // 確定は 1 手として積まれ、書き換えた甲・乙の両方を触ったものに数える。
    expect([...app.lastTouched()].map(String).sort()).toEqual(['D', 'H']);

    // 取り消し 1 回で全部戻り、やり直すとまた両方から消える。
    app.undo();
    expect(app.root).toBe(root);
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

describe('まっすぐな所の頂点の削除は、見ている年から効く（所有者の答え 2026-12-13）', () => {
  it('2000 年には共有していなくても、3000 年から同じ頂点を引く乙にも削除が届く', () => {
    const root = project([
      hist('H', [{ year: 0, features: [H], vertices: V }]),
      hist('D', [{ year: 3000, features: [D], vertices: V }]),
    ]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('H', 2000, ['d']).status).toBe('committed');
    expect(citedAt(app.root, 'H', 1999)).toContain('d');
    expect(citedAt(app.root, 'H', 2000)).not.toContain('d');
    expect(citedAt(app.root, 'D', 3000)).not.toContain('d');
    expect(starts(app.root, 'D')).toEqual(['3000']);
    expect(seams(app.root)).toEqual([]);
    expect(issues(reopen(app.root))).toEqual([]);
  });

  it('2000 年には共有していなくても、3000 年からその頂点を角にする隣がいれば断る', () => {
    const root = project([
      hist('H', [{ year: 0, features: [H], vertices: V }]),
      hist('D1', [{ year: 3000, features: [leafOf('D1', ['q', 'd1', 'e', 'd'])], vertices: V }]),
    ]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('H', 2000, ['d']).status).toBe(`refused: ${APP_STRINGS.vertexDeleteRefusedJunction('3000年')}`);
    expect(app.root).toBe(root);
  });

  it('3000 年に辺に沿って動かした後、4000 年に元の位置に戻した頂点も残す', () => {
    const moved = V.map((vertex) => vertex.id === asVertexId('d') ? verts([['d', 10, 6]])[0]! : vertex);
    const root = project([
      hist('H', [
        { year: 0, features: [H], vertices: V },
        { year: 3000, features: [H], vertices: moved },
        { year: 4000, features: [H], vertices: V },
      ]),
      hist('D', [
        { year: 0, features: [D], vertices: V },
        { year: 3000, features: [D], vertices: moved },
        { year: 4000, features: [D], vertices: V },
      ]),
    ]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('H', 2000, ['d']).status).toBe('committed');
    for (const id of ['H', 'D']) {
      expect(citedAt(app.root, id, 2000)).not.toContain('d');
      expect(citedAt(app.root, id, 3000)).toContain('d');
      expect(citedAt(app.root, id, 4000)).toContain('d');
    }
    expect(seams(app.root)).toEqual([]);
  });

  it('前の年に 3 つの面情報が集まる点だったときは、その年の記録に残し、見ている年から先だけ消す', () => {
    // 乙の所は 0〜1000 年に d を通る線で上下 2 つ（D1・D2）に分かれ、1000 年から 1 つの乙になる。甲は 0 年の錨 1 本だけ。
    const root = project([
      hist('H', [{ year: 0, features: [H], vertices: V }]),
      hist('D1', [{ year: 0, end: 1000, features: [leafOf('D1', ['q', 'd1', 'e', 'd'])], vertices: V }]),
      hist('D2', [{ year: 0, end: 1000, features: [leafOf('D2', ['d', 'e', 'd2', 'p'])], vertices: V }]),
      hist('D', [{ year: 1000, features: [D], vertices: V }]),
    ]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('H', 1500, ['d']).status).toBe('committed');
    expect(citedAt(app.root, 'H', 500)).toContain('d');
    expect(citedAt(app.root, 'H', 1200)).toContain('d');
    expect(citedAt(app.root, 'D', 1200)).toContain('d');
    expect(citedAt(app.root, 'H', 1500)).not.toContain('d');
    expect(citedAt(app.root, 'D', 1500)).not.toContain('d');
    expect(starts(app.root, 'H')).toEqual(['0', '1500']);
    expect(starts(app.root, 'D')).toEqual(['1000', '1500']);
    expect(seams(app.root)).toEqual([]);
    expect(issues(app.root)).toEqual([]);
  });

  it('記録の途中の年に別の面情報がその点を引き始めても、片方だけに残らない（B324 の共有頂点の削除の残りの例）', () => {
    // 甲は 2000 年に終わり、同じ形の丙に替わる。乙は 1500〜2500 年に存在しない。
    const root = project([
      hist('H', [{ year: 0, end: 2000, features: [H], vertices: V }]),
      hist('C', [{ year: 2000, features: [leafOf('C', ['h0', 'q', 'd', 'p', 'h3'])], vertices: V }]),
      hist('D', [
        { year: 0, end: 1500, features: [D], vertices: V },
        { year: 2500, features: [D], vertices: V },
      ]),
    ]);
    expect(seams(root)).toEqual([]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('D', 1000, ['d']).status).toBe('committed');
    expect(citedAt(app.root, 'H', 1000)).not.toContain('d');
    expect(citedAt(app.root, 'D', 1000)).not.toContain('d');
    expect(citedAt(app.root, 'C', 2600)?.includes('d')).toBe(citedAt(app.root, 'D', 2600)?.includes('d'));
    expect(seams(app.root)).toEqual([]);
    expect(starts(app.root, 'D')).toEqual(['0-1000', '1000-1500', '2500']);
  });

  it('同じ形で、片方だけに残さないために消す記録の年に、その点がほかの面情報の角になるなら断る', () => {
    // 上の例に、2000〜2500 年だけ d を角に使う D1・D2 が居る。丙から d を消すと、その年の境がつながらなくなる。
    const root = project([
      hist('H', [{ year: 0, end: 2000, features: [H], vertices: V }]),
      hist('C', [{ year: 2000, features: [leafOf('C', ['h0', 'q', 'd', 'p', 'h3'])], vertices: V }]),
      hist('D', [
        { year: 0, end: 1500, features: [D], vertices: V },
        { year: 2500, features: [D], vertices: V },
      ]),
      hist('D1', [{ year: 2000, end: 2500, features: [leafOf('D1', ['q', 'd1', 'e', 'd'])], vertices: V }]),
      hist('D2', [{ year: 2000, end: 2500, features: [leafOf('D2', ['d', 'e', 'd2', 'p'])], vertices: V }]),
    ]);
    expect(seams(root)).toEqual([]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('D', 1000, ['d']).status).toBe(`refused: ${APP_STRINGS.vertexDeleteRefusedJunction('2000年')}`);
    expect(app.root).toBe(root);
  });

  it('角と一緒に選んで削除すると、どちらも見ている年から消える。角は選んだ面情報からだけ、一直線の頂点は隣からも消える', () => {
    const root = project([
      hist('H', [{ year: 0, features: [H], vertices: V }]),
      hist('D', [{ year: 0, features: [D], vertices: V }]),
    ]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('H', 1500, ['d', 'h0']).status).toBe('committed');
    expect(starts(app.root, 'H')).toEqual(['0', '1500']);
    expect(starts(app.root, 'D')).toEqual(['0', '1500']);
    expect(citedAt(app.root, 'H', 1000)).toEqual(['h0', 'q', 'd', 'p', 'h3']);
    expect(citedAt(app.root, 'H', 1500)).toEqual(['q', 'p', 'h3']);
    expect(citedAt(app.root, 'D', 1000)).toContain('d');
    expect(citedAt(app.root, 'D', 1500)).toEqual(['q', 'd1', 'd2', 'p']);
    expect(seams(app.root)).toEqual([]);
    expect(issues(app.root)).toEqual([]);
    app.undo();
    expect(app.root).toBe(root);
  });

  it('角だけの削除は今までどおり: 見ている年の歴史の錨で、選んだ面情報からだけ消す', () => {
    const root = project([hist('H', [{ year: 0, features: [H], vertices: V }]), hist('D', [{ year: 0, features: [D], vertices: V }])]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('H', 1500, ['h0']).status).toBe('committed');
    expect(starts(app.root, 'H')).toEqual(['0', '1500']);
    expect(citedAt(app.root, 'H', 1000)).toEqual(['h0', 'q', 'd', 'p', 'h3']);
  });

  it('隣と共有していない、辺の途中の一直線上の頂点は、角と同じに、見ている年の歴史の錨から消える（前の年の記録には残り、後の年の記録からは消える。B654）', () => {
    const W = verts([['h0', 0, 0], ['x', 5, 0], ['q', 10, 0], ['p', 10, 10], ['h3', 0, 10]]);
    const alone = leafOf('H', ['h0', 'x', 'q', 'p', 'h3']);
    const root = project([
      hist('H', [
        { year: 0, features: [alone], vertices: W },
        { year: 3000, features: [renamed(alone, '後の甲')], vertices: W },
      ]),
    ]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('H', 1500, ['x']).status).toBe('committed');
    expect(starts(app.root, 'H')).toEqual(['0', '1500', '3000']);
    expect(citedAt(app.root, 'H', 1500)).toEqual(['h0', 'q', 'p', 'h3']);
    expect(citedAt(app.root, 'H', 500)).toContain('x');
    expect(citedAt(app.root, 'H', 3500)).not.toContain('x');
    expect(issues(reopen(app.root))).toEqual([]);
    app.undo();
    expect(app.root).toBe(root);
  });

  it('今は隣と共有していない頂点でも、前の年に別の面情報の角だったなら、その年の記録に残し、選んだ面情報に見ている年の錨を立てる', () => {
    const root = project([
      hist('H', [{ year: 0, features: [H], vertices: V }]),
      hist('D1', [{ year: 0, end: 1000, features: [leafOf('D1', ['q', 'd1', 'e', 'd'])], vertices: V }]),
      hist('D2', [{ year: 0, end: 1000, features: [leafOf('D2', ['d', 'e', 'd2', 'p'])], vertices: V }]),
    ]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('H', 1500, ['d']).status).toBe('committed');
    expect(starts(app.root, 'H')).toEqual(['0', '1500']);
    expect(citedAt(app.root, 'H', 500)).toContain('d');
    expect(citedAt(app.root, 'H', 1500)).not.toContain('d');
    expect(seams(app.root)).toEqual([]);
  });

  // 斜めの境。目盛りに丸めた途中の頂点 m は辺の線からわずかに外れる。
  const S = verts([
    ['k0', 0, 0], ['a', 10, 0], ['m', 10.8571429, 2], ['b', 13, 7], ['k3', 0, 7], ['n1', 20, 0], ['n2', 20, 7],
    ['wa', 10, 0], ['wm', 10.8571429, 2], ['wb', 13, 7],
  ]);
  const K = leafOf('K', ['k0', 'a', 'm', 'b', 'k3']);

  it('斜めの境の途中の頂点も、見ている年から両方から消え、どの年も重ならない', () => {
    const root = project([
      hist('K', [{ year: 0, features: [K], vertices: S }]),
      hist('N', [{ year: 0, features: [leafOf('N', ['a', 'n1', 'n2', 'b', 'm'])], vertices: S }]),
    ]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('K', 1500, ['m']).status).toBe('committed');
    for (const id of ['K', 'N']) {
      expect(starts(app.root, id)).toEqual(['0', '1500']);
      expect(citedAt(app.root, id, 500)).toContain('m');
      expect(citedAt(app.root, id, 1500)).not.toContain('m');
    }
    expect(overlaps(app.root)).toEqual([]);
    expect(seams(app.root)).toEqual([]);
    expect(issues(reopen(app.root))).toEqual([]);
  });

  it('斜めの境を、前の年に別の id の頂点で持つ隣が居るときは、前の年の記録に残す（重なり・T 字を作らない）', () => {
    const root = project([
      hist('K', [{ year: 0, features: [K], vertices: S }]),
      hist('W', [{ year: 0, end: 1000, features: [leafOf('W', ['wa', 'n1', 'n2', 'wb', 'wm'])], vertices: S }]),
      hist('N', [{ year: 1000, features: [leafOf('N', ['a', 'n1', 'n2', 'b', 'm'])], vertices: S }]),
    ]);
    const before = seams(root);
    expect(overlaps(root)).toEqual([]);
    const app = new VanishApp(root);
    expect(app.deleteVertices('K', 1500, ['m']).status).toBe('committed');
    expect(citedAt(app.root, 'K', 500)).toContain('m');
    expect(citedAt(app.root, 'K', 1500)).not.toContain('m');
    expect(citedAt(app.root, 'N', 1500)).not.toContain('m');
    expect(overlaps(app.root)).toEqual([]);
    expect(seams(app.root)).toEqual(before);
    expect(issues(reopen(app.root))).toEqual(issues(root));
  });

  it('経度 ±180 の上の境と、±180 をまたぐ境の途中の頂点も、見ている年から両方から消える', () => {
    const W = verts([
      ['l0', 170, 0], ['q', -180, 0], ['d', -180, 5], ['p', -180, 10], ['l3', 170, 10], ['r1', -170, 0], ['r2', -170, 10],
      ['t0', 170, 20], ['x', -180, 10],
    ]);
    const L = leafOf('L', ['l0', 'q', 'd', 'p', 'l3']);
    const R = leafOf('R', ['q', 'r1', 'r2', 'p', 'd']);
    const onSeam = project([hist('L', [{ year: 0, features: [L], vertices: W }]), hist('R', [{ year: 0, features: [R], vertices: W }])]);
    const app = new VanishApp(onSeam);
    expect(app.deleteVertices('R', 1500, ['d']).status).toBe('committed');
    expect([starts(app.root, 'L'), starts(app.root, 'R')]).toEqual([['0', '1500'], ['0', '1500']]);
    expect(citedAt(app.root, 'L', 500)).toContain('d');
    expect(citedAt(app.root, 'L', 1500)).toEqual(['l0', 'q', 'p', 'l3']);
    expect(overlaps(app.root)).toEqual([]);
    expect(seams(app.root)).toEqual([]);

    // 下の面と上の面が、170 から -170 への横の辺を共有し、途中の x が -180 の上にある。
    const low = leafOf('L', ['l0', 'r1', 'r2', 'x', 'l3']);
    const high = leafOf('U', ['l3', 'x', 'r2', 't0']);
    const across = new VanishApp(
      project([hist('L', [{ year: 0, features: [low], vertices: W }]), hist('U', [{ year: 0, features: [high], vertices: W }])]),
    );
    expect(across.deleteVertices('U', 1500, ['x']).status).toBe('committed');
    expect([starts(across.root, 'L'), starts(across.root, 'U')]).toEqual([['0', '1500'], ['0', '1500']]);
    expect(citedAt(across.root, 'L', 500)).toContain('x');
    expect(citedAt(across.root, 'L', 1500)).toEqual(['l0', 'r1', 'r2', 'l3']);
    expect(overlaps(across.root)).toEqual([]);
    expect(seams(across.root)).toEqual([]);
  });

  it('直轄領と下位領域の境の途中の頂点も、見ている年から両方から消える。上位領域には歴史の錨を増やさない', () => {
    const root = project([
      hist('P', [{ year: 0, features: [aggOf('P', ['H', 'D'])], vertices: [] }]),
      hist('H', [{ year: 0, features: [leafOf('H', ['h0', 'q', 'd', 'p', 'h3'], { parent: 'P' })], vertices: V }]),
      hist('D', [{ year: 0, features: [leafOf('D', ['q', 'd1', 'd2', 'p', 'd'], { parent: 'P', directDomain: true })], vertices: V }]),
    ]);
    expect(issues(root)).toEqual([]);
    for (const owner of ['H', 'D']) {
      const app = new VanishApp(root);
      expect(app.deleteVertices(owner, 1500, ['d']).status).toBe('committed');
      expect(starts(app.root, 'P')).toEqual(['0']);
      for (const id of ['H', 'D']) {
        expect(starts(app.root, id)).toEqual(['0', '1500']);
        expect(citedAt(app.root, id, 500)).toContain('d');
        expect(citedAt(app.root, id, 1500)).not.toContain('d');
      }
      expect(seams(app.root)).toEqual([]);
      expect(issues(app.root)).toEqual([]);
    }
  });

  it('上位領域が存在しない年に削除しても、直轄領の記録からも消え、上位領域が戻る年に境が共有頂点でつながったまま', () => {
    // P は 1000〜2000 年に存在しないので、直轄領 D もその間は存在しない。その間だけ N が同じ場所に居る。
    const root = project([
      hist('P', [
        { year: 0, end: 1000, features: [aggOf('P', ['H', 'D'])], vertices: [] },
        { year: 2000, features: [aggOf('P', ['H', 'D'])], vertices: [] },
      ]),
      hist('H', [{ year: 0, features: [leafOf('H', ['h0', 'q', 'd', 'p', 'h3'], { parent: 'P' })], vertices: V }]),
      hist('D', [{ year: 0, features: [leafOf('D', ['q', 'd1', 'd2', 'p', 'd'], { parent: 'P', directDomain: true })], vertices: V }]),
      hist('N', [{ year: 1000, end: 2000, features: [leafOf('N', ['q', 'd1', 'd2', 'p', 'd'])], vertices: V }]),
    ]);
    expect(citedAt(root, 'D', 1500)).toBeNull();
    const app = new VanishApp(root);
    expect(app.deleteVertices('H', 1500, ['d']).status).toBe('committed');
    for (const [id, year] of [['H', 1500], ['N', 1500], ['H', 2500], ['D', 2500]] as const) {
      expect(citedAt(app.root, id, year), `${id} ${String(year)}`).not.toContain('d');
    }
    for (const id of ['H', 'D']) {
      expect(citedAt(app.root, id, 500)).toContain('d');
      expect(starts(app.root, id)).toEqual(['0', '1500']);
    }
    expect(seams(app.root)).toEqual([]);
    expect(issues(app.root)).toEqual(issues(root));
  });
});
