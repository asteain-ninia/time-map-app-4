// B654: 形が残る頂点の削除は、同じ地物のより新しい年の歴史の錨にも効く（所有者の決定 2026-12-25。技術方針 §6.22）。
//
// 歴史の錨はその年の全体の写しなので、より新しい年の錨は削除したはずの頂点の写しを持っている。削除が見ている年の
// 錨しか書き換えなかった頃は、1300 年に名前だけを変えた錨があると、1100 年に削除した頂点が 1300 年から戻った。
// 頂点の移動と辺への頂点の追加は 1300 年へ届くので、操作の順で地図が変わっていた。
//
// 止める所は頂点の移動と同じで、頂点ごとに決まる: その頂点を別の位置に持つ記録から先には反映しない。
//
//   npx vitest run src/ui/consistency-binding.delete-reaches-later.test.tsx

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../domain/consistency/index';
import { reportVertexDeleteCarry } from '../domain/editing/apply-proposal';
import { buildSnapshot } from '../domain/editing/edit-flow';
import {
  createLeafFeature,
  createLineFeature,
  referencedVertexIds,
  withAttributes,
  type Feature,
  type LeafFeature,
} from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { detectUnsharedSeamInconsistencies } from '../domain/persistence/consistency';
import { createHoleRing, createShape, createTerritoryRing } from '../domain/ring';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, getVertex, type Vertex } from '../domain/vertex';
import { createLiveEditBinding, createLiveShapeEditBinding, createVertexDeleteBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { Y, VanishApp, aggOf, calendar, hist, issues, leafOf, project, reopen, starts, verts } from './fixtures-vanish-shape';
import { featuresAt, verticesAt } from './live-lookup';
import { EDIT_OPERATION, editRejectionMessage, tagRejectionOperation } from './ring-hierarchy-gate';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { APP_STRINGS } from './shell/strings';
import { RING_BREAK_PHRASE_TEXT, RING_HIERARCHY_GATE_STRINGS } from './strings';
import { formatTimePoint } from './timeline/time-display';
import { buildVertexDeletePlan } from './vertex-delete';

const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

/** 名前だけを変えた記録（より新しい年の歴史の錨を作る）。 */
const renamed = <F extends Feature>(f: F, name: string): F =>
  withAttributes(f, createBasicAttributes(name, f.attributes.startYear, f.attributes.endYear));

const lineOf = (id: string, ids: readonly string[]): Feature =>
  createLineFeature(asFeatureId(id), createBasicAttributes(`${id}の名`, 0, 9999), pointLineColorOf(COLOR), ids.map(asVertexId));

/** その年の地物 `id` の「名前 座標の並び（輪は / で区切る）」。居なければ「居ない」。 */
function shapeAt(root: DomainRoot, id: string, year: number): string {
  const f = featuresAt(root, Y(year)).find((x) => x.id === asFeatureId(id));
  if (f === undefined) return '居ない';
  const store = verticesAt(root, Y(year));
  const at = (v: ReturnType<typeof asVertexId>): string => {
    const c = getVertex(store, v)?.coordinate;
    return c === undefined ? '?' : `${String(c.lon)},${String(c.lat)}`;
  };
  const lists =
    f.kind === 'leaf' ? f.shape.rings.map((r) => r.vertexIds) : f.kind === 'line' ? [f.vertexIds] : [];
  return `${f.attributes.name} ${lists.map((ids) => ids.map(at).join(' ')).join(' / ')}`;
}
const shapes = (root: DomainRoot, id: string, years: readonly number[]): string[] =>
  years.map((y) => `${String(y)}年 ${shapeAt(root, id, y)}`);

/** その年の地物 `id` が引く頂点 id。 */
const citedAt = (root: DomainRoot, id: string, year: number): string[] =>
  referencedVertexIds(featuresAt(root, Y(year)).find((x) => x.id === asFeatureId(id))!).map(String);

const seams = (root: DomainRoot): string[] =>
  detectUnsharedSeamInconsistencies(root.histories, calendar).map(
    (i) => `${i.featureIds.join(',')}@${i.atTime === undefined ? '' : String(i.atTime.year)}`,
  );

const access = (app: VanishApp) => ({ getRoot: (): DomainRoot => app.root });

function settle(app: VanishApp, result: ProcessResult<DomainRoot>): string {
  if (result.status !== PROCESS_STATUS.Committed) return result.status;
  app.root = result.state;
  return 'committed';
}

/** 右サイドバーの保存と同じ束ねで、その年に名前を変える。 */
function renameAt(app: VanishApp, id: string, year: number, name: string): string {
  const feature = featuresAt(app.root, Y(year)).find((f) => f.id === asFeatureId(id))!;
  return settle(
    app,
    createLiveEditBinding(access(app)).startProcess(
      createEditProposal(feature.id, Y(year), buildSnapshot({ feature: renamed(feature, name), vertices: [] })),
    ),
  );
}

/** 「頂点」の道具と同じ束ねで、その年に頂点を動かす（番号は変えない）。 */
function moveAt(app: VanishApp, id: string, year: number, body: Vertex): string {
  const feature = featuresAt(app.root, Y(year)).find((f) => f.id === asFeatureId(id))!;
  return settle(
    app,
    createLiveShapeEditBinding(access(app), UI_COMMAND_LABEL.VertexMove).startProcess(
      createEditProposal(feature.id, Y(year), buildSnapshot({ feature, vertices: [body] })),
    ),
  );
}

/** 「頂点」の道具と同じ束ねで、その年に面情報の辺 a–b へ頂点を追加して引く。 */
function insertAt(app: VanishApp, id: string, year: number, a: string, b: string, body: Vertex): string {
  const feature = featuresAt(app.root, Y(year)).find((f) => f.id === asFeatureId(id)) as LeafFeature;
  const ring = feature.shape.rings[0]!;
  const ids = [...ring.vertexIds];
  ids.splice(ids.indexOf(asVertexId(a)) + 1, 0, body.id);
  const after = createLeafFeature(feature.id, feature.attributes, feature.color, createShape([createTerritoryRing(ring.id, ids)]));
  return settle(
    app,
    createLiveShapeEditBinding(access(app), UI_COMMAND_LABEL.VertexMove).startProcess(
      createEditProposal(
        feature.id,
        Y(year),
        buildSnapshot({
          feature: after,
          vertices: [body],
          edgeInsert: { startVertexId: asVertexId(a), endVertexId: asVertexId(b), vertexId: body.id },
        }),
      ),
    ),
  );
}

// 四角 A。1000 年から続き、1300 年に名前だけを変えた歴史の錨を持つ。
const SQUARE = verts([['a0', 0, 0], ['a1', 20, 0], ['a2', 20, 20], ['a3', 0, 20]]);
const A = leafOf('A', ['a0', 'a1', 'a2', 'a3']);
const squareWithLater = (): DomainRoot =>
  project([
    hist('A', [
      { year: 1000, features: [A], vertices: SQUARE },
      { year: 1300, features: [renamed(A, '後の名')], vertices: SQUARE },
    ]),
  ]);
const squareAlone = (): DomainRoot => project([hist('A', [{ year: 1000, features: [A], vertices: SQUARE }])]);

// 線 L。
const LINE = verts([['l0', 0, 0], ['l1', 20, 0], ['l2', 20, 20], ['l3', 0, 20]]);
const L = lineOf('L', ['l0', 'l1', 'l2', 'l3']);
const lineAlone = (): DomainRoot => project([hist('L', [{ year: 1000, features: [L], vertices: LINE }])]);

describe('形が残る頂点の削除は、同じ地物のより新しい年の歴史の錨にも効く（B654）', () => {
  it('面情報: 1300 年に改名した後、1100 年で角を削除すると、1300 年からも角が無い。1000 年は変わらず、歴史の錨は 1100 年の 1 本だけ増える', () => {
    const base = squareWithLater();
    const app = new VanishApp(base);
    expect(app.deleteVertices('A', 1100, ['a2'])).toEqual({ status: 'committed', plan: 'survive' });
    expect(shapes(app.root, 'A', [1000, 1100, 1299, 1300, 2000])).toEqual([
      '1000年 Aの名 0,0 20,0 20,20 0,20',
      '1100年 Aの名 0,0 20,0 0,20',
      '1299年 Aの名 0,0 20,0 0,20',
      '1300年 後の名 0,0 20,0 0,20',
      '2000年 後の名 0,0 20,0 0,20',
    ]);
    expect(starts(app.root, 'A')).toEqual(['1000', '1100', '1300']);
    expect(issues(app.root)).toEqual([]);
    expect(issues(reopen(app.root))).toEqual([]);
    // 引かれなくなった頂点の体は、より新しい年の歴史の錨にも残さない（B204）。
    const later = app.root.histories[0]!.series.entries.at(-1)!.anchor.snapshot;
    expect(getVertex(later.vertices, asVertexId('a2'))).toBeUndefined();

    // 元に戻す 1 回で全部戻り、やり直すとまた両方の年から消える。
    const after = app.root;
    app.undo();
    expect(app.root).toBe(base);
    app.redo();
    expect(app.root).toBe(after);
  });

  for (const [kind, make, id, vertex] of [
    ['面情報', squareAlone, 'A', 'a2'],
    ['線情報', lineAlone, 'L', 'l2'],
    ['線情報の端の頂点', lineAlone, 'L', 'l3'],
  ] as const) {
    it(`${kind}: 「1100 年に削除 → 1300 年に改名」と「1300 年に改名 → 1100 年に削除」が同じ地図になる`, () => {
      const first = new VanishApp(make());
      expect(first.deleteVertices(id, 1100, [vertex]).status).toBe('committed');
      expect(renameAt(first, id, 1300, '後の名')).toBe('committed');

      const second = new VanishApp(make());
      expect(renameAt(second, id, 1300, '後の名')).toBe('committed');
      expect(second.deleteVertices(id, 1100, [vertex]).status).toBe('committed');

      const years = [1000, 1100, 1300, 2000];
      expect(shapes(second.root, id, years)).toEqual(shapes(first.root, id, years));
      expect(citedAt(second.root, id, 1300)).not.toContain(vertex);
      expect(issues(second.root)).toEqual([]);
    });
  }

  it('1300 年に改名 → 1100 年で辺に頂点を追加して引く → 同じ年にその頂点を削除すると、1300 年にも出っ張りが残らない', () => {
    const app = new VanishApp(squareWithLater());
    expect(insertAt(app, 'A', 1100, 'a0', 'a1', createVertex(asVertexId('x'), { lon: 10, lat: -4 }))).toBe('committed');
    expect(shapeAt(app.root, 'A', 1300)).toBe('後の名 0,0 10,-4 20,0 20,20 0,20');
    expect(app.deleteVertices('A', 1100, ['x']).status).toBe('committed');
    expect(shapes(app.root, 'A', [1000, 1100, 1300])).toEqual([
      '1000年 Aの名 0,0 20,0 20,20 0,20',
      '1100年 Aの名 0,0 20,0 20,20 0,20',
      '1300年 後の名 0,0 20,0 20,20 0,20',
    ]);
    expect(issues(app.root)).toEqual([]);
  });

  it('複数の頂点の一括の削除も、1300 年の歴史の錨から全部消える', () => {
    const V = verts([['h0', 0, 0], ['h1', 10, -5], ['h2', 20, 0], ['h3', 25, 10], ['h4', 20, 20], ['h5', 0, 20]]);
    const H = leafOf('H', ['h0', 'h1', 'h2', 'h3', 'h4', 'h5']);
    const app = new VanishApp(
      project([hist('H', [{ year: 1000, features: [H], vertices: V }, { year: 1300, features: [renamed(H, '後の名')], vertices: V }])]),
    );
    expect(app.deleteVertices('H', 1100, ['h1', 'h3', 'h4']).status).toBe('committed');
    expect(shapes(app.root, 'H', [1000, 1100, 1300])).toEqual([
      '1000年 Hの名 0,0 10,-5 20,0 25,10 20,20 0,20',
      '1100年 Hの名 0,0 20,0 0,20',
      '1300年 後の名 0,0 20,0 0,20',
    ]);
    expect(issues(app.root)).toEqual([]);
  });

  it('辺の途中に一直線に並ぶ頂点（ほかの面情報と共有していない）も、1300 年の歴史の錨から消える', () => {
    const V = verts([['a0', 0, 0], ['m', 10, 0], ['a1', 20, 0], ['a2', 20, 20], ['a3', 0, 20]]);
    const M = leafOf('A', ['a0', 'm', 'a1', 'a2', 'a3']);
    const app = new VanishApp(
      project([hist('A', [{ year: 1000, features: [M], vertices: V }, { year: 1300, features: [renamed(M, '後の名')], vertices: V }])]),
    );
    expect(app.deleteVertices('A', 1100, ['m']).status).toBe('committed');
    expect(citedAt(app.root, 'A', 1000)).toContain('m');
    expect(citedAt(app.root, 'A', 1100)).not.toContain('m');
    expect(citedAt(app.root, 'A', 1300)).not.toContain('m');
    expect(issues(app.root)).toEqual([]);
  });

  it('穴の頂点: 四角の穴は 1300 年も三角になり、三角の穴は 1300 年も穴ごと消える', () => {
    const V = verts([
      ['o0', 0, 0], ['o1', 40, 0], ['o2', 40, 40], ['o3', 0, 40],
      ['q0', 5, 5], ['q1', 5, 15], ['q2', 15, 15], ['q3', 15, 5],
      ['t0', 25, 25], ['t1', 25, 35], ['t2', 35, 35],
    ]);
    const holed = createLeafFeature(
      asFeatureId('A'),
      createBasicAttributes('Aの名', 0, 9999),
      COLOR,
      createShape([
        createTerritoryRing(asRingId('r-out'), ['o0', 'o1', 'o2', 'o3'].map(asVertexId)),
        createHoleRing(asRingId('r-quad'), ['q0', 'q1', 'q2', 'q3'].map(asVertexId), asRingId('r-out')),
        createHoleRing(asRingId('r-tri'), ['t0', 't1', 't2'].map(asVertexId), asRingId('r-out')),
      ]),
    );
    const app = new VanishApp(
      project([hist('A', [{ year: 1000, features: [holed], vertices: V }, { year: 1300, features: [renamed(holed, '後の名')], vertices: V }])]),
    );
    expect(app.deleteVertices('A', 1100, ['q2']).status).toBe('committed');
    expect(shapeAt(app.root, 'A', 1100)).toBe('Aの名 0,0 40,0 40,40 0,40 / 5,5 5,15 15,5 / 25,25 25,35 35,35');
    expect(shapeAt(app.root, 'A', 1300)).toBe('後の名 0,0 40,0 40,40 0,40 / 5,5 5,15 15,5 / 25,25 25,35 35,35');
    expect(app.deleteVertices('A', 1100, ['t1']).status).toBe('committed');
    expect(shapeAt(app.root, 'A', 1100)).toBe('Aの名 0,0 40,0 40,40 0,40 / 5,5 5,15 15,5');
    expect(shapeAt(app.root, 'A', 1300)).toBe('後の名 0,0 40,0 40,40 0,40 / 5,5 5,15 15,5');
    expect(issues(app.root)).toEqual([]);
    expect(issues(reopen(app.root))).toEqual([]);
  });

  it('日付変更線をまたぐ形: 経度 180 度の頂点を 1300 年の歴史の錨が -180 度と書いていても、同じ頂点として消える', () => {
    const at1000 = verts([['s0', 170, -10], ['s1', 180, -10], ['s2', -170, 0], ['s3', 180, 10], ['s4', 170, 10]]);
    const at1300 = verts([['s0', 170, -10], ['s1', -180, -10], ['s2', -170, 0], ['s3', -180, 10], ['s4', 170, 10]]);
    const S = leafOf('S', ['s0', 's1', 's2', 's3', 's4']);
    const app = new VanishApp(
      project([hist('S', [{ year: 1000, features: [S], vertices: at1000 }, { year: 1300, features: [renamed(S, '後の名')], vertices: at1300 }])]),
    );
    expect(app.deleteVertices('S', 1100, ['s1']).status).toBe('committed');
    expect(citedAt(app.root, 'S', 1100)).toEqual(['s0', 's2', 's3', 's4']);
    expect(citedAt(app.root, 'S', 1300)).toEqual(['s0', 's2', 's3', 's4']);
    expect(issues(app.root)).toEqual([]);
  });
});

describe('より新しい年のどこで止めるか（頂点の移動と同じ。頂点ごとに決まる）', () => {
  it('その頂点を別の位置に持つ記録から先には反映しない（利用者がその年に動かした記録）', () => {
    const moved = verts([['a0', 0, 0], ['a1', 20, 0], ['a2', 30, 30], ['a3', 0, 20]]);
    const app = new VanishApp(
      project([
        hist('A', [
          { year: 1000, features: [A], vertices: SQUARE },
          { year: 1300, features: [renamed(A, '後の名')], vertices: SQUARE },
          { year: 1500, features: [renamed(A, '後の名')], vertices: moved },
          { year: 1800, features: [renamed(A, 'もっと後の名')], vertices: moved },
        ]),
      ]),
    );
    expect(app.deleteVertices('A', 1100, ['a2']).status).toBe('committed');
    expect(shapes(app.root, 'A', [1100, 1300, 1500, 1800])).toEqual([
      '1100年 Aの名 0,0 20,0 0,20',
      '1300年 後の名 0,0 20,0 0,20',
      '1500年 後の名 0,0 20,0 30,30 0,20',
      '1800年 もっと後の名 0,0 20,0 30,30 0,20',
    ]);
    expect(issues(app.root)).toEqual([]);
  });

  it('ほかの頂点だけを動かした記録には反映する。順番を入れ替えても同じ地図になる', () => {
    const a0Moved = createVertex(asVertexId('a0'), { lon: -5, lat: -5 });
    const first = new VanishApp(squareAlone());
    expect(first.deleteVertices('A', 1100, ['a2']).status).toBe('committed');
    expect(moveAt(first, 'A', 1500, a0Moved)).toBe('committed');

    const second = new VanishApp(squareAlone());
    expect(moveAt(second, 'A', 1500, a0Moved)).toBe('committed');
    expect(second.deleteVertices('A', 1100, ['a2']).status).toBe('committed');

    expect(shapes(second.root, 'A', [1000, 1100, 1500])).toEqual([
      '1000年 Aの名 0,0 20,0 20,20 0,20',
      '1100年 Aの名 0,0 20,0 0,20',
      '1500年 Aの名 -5,-5 20,0 0,20',
    ]);
    expect(shapes(second.root, 'A', [1000, 1100, 1500])).toEqual(shapes(first.root, 'A', [1000, 1100, 1500]));
    expect(issues(second.root)).toEqual([]);
  });

  it('その頂点を削除すると輪が 3 点未満になる記録には反映しない（その記録から先は頂点が残る）', () => {
    // 1500 年の記録は、a3 の無い三角。ここから a2 も削除すると面情報が成り立たない。
    const triangle = leafOf('A', ['a0', 'a1', 'a2']);
    const app = new VanishApp(
      project([
        hist('A', [
          { year: 1000, features: [A], vertices: SQUARE },
          { year: 1500, features: [triangle], vertices: SQUARE.slice(0, 3) },
          { year: 1800, features: [renamed(triangle, '後の名')], vertices: SQUARE.slice(0, 3) },
        ]),
      ]),
    );
    expect(app.deleteVertices('A', 1100, ['a2'])).toEqual({ status: 'committed', plan: 'survive' });
    expect(shapes(app.root, 'A', [1100, 1500, 1800])).toEqual([
      '1100年 Aの名 0,0 20,0 0,20',
      '1500年 Aの名 0,0 20,0 20,20',
      '1800年 後の名 0,0 20,0 20,20',
    ]);
    expect(issues(app.root)).toEqual([]);
  });
});

describe('隣の地物との関係は、確定した年とより新しい年で同じになる', () => {
  // 甲（H, 左）と乙（D, 右）は辺 q–d–p を共有する。d は q と p を結ぶ線から乙の側へ外れた角。
  const V = verts([
    ['h0', 0, 0], ['q', 10, 0], ['d', 11, 5], ['p', 10, 10], ['h3', 0, 10],
    ['d1', 20, 0], ['d2', 20, 10],
  ]);
  const H = leafOf('H', ['h0', 'q', 'd', 'p', 'h3']);
  const D = leafOf('D', ['q', 'd1', 'd2', 'p', 'd']);

  it('隣と共有する角を削除すると、選んだ面情報からだけ消える。1300 年も同じで、隣の記録は 1 本も変わらない', () => {
    const base = project([
      hist('H', [{ year: 1000, features: [H], vertices: V }, { year: 1300, features: [renamed(H, '後の甲')], vertices: V }]),
      hist('D', [{ year: 1000, features: [D], vertices: V }, { year: 1300, features: [renamed(D, '後の乙')], vertices: V }]),
    ]);
    const app = new VanishApp(base);
    expect(app.deleteVertices('H', 1100, ['d']).status).toBe('committed');
    for (const year of [1100, 1300, 2000]) {
      expect(citedAt(app.root, 'H', year), `甲 ${String(year)}`).toEqual(['h0', 'q', 'p', 'h3']);
      expect(citedAt(app.root, 'D', year), `乙 ${String(year)}`).toEqual(['q', 'd1', 'd2', 'p', 'd']);
    }
    // 乙の記録は触らない（ほかの地物の形は変えない）。
    expect(app.root.histories[1]).toBe(base.histories[1]);
    expect(seams(app.root)).toEqual([]);
    expect(issues(app.root)).toEqual([]);
    expect(issues(reopen(app.root))).toEqual([]);
  });

  it('上位領域の下の直轄領と共有する角も同じ。直轄領の記録は 1 本も変わらない', () => {
    const P = leafOf('H', ['h0', 'q', 'd', 'p', 'h3'], { parent: 'N' });
    const DD = leafOf('D', ['q', 'd1', 'd2', 'p', 'd'], { parent: 'N', directDomain: true });
    const N = aggOf('N');
    const base = project([
      hist('N', [{ year: 1000, features: [N], vertices: [] }]),
      hist('H', [{ year: 1000, features: [P], vertices: V }, { year: 1300, features: [renamed(P, '後の州')], vertices: V }]),
      hist('D', [{ year: 1000, features: [DD], vertices: V }, { year: 1300, features: [DD], vertices: V }]),
    ]);
    expect(issues(base)).toEqual([]);
    const app = new VanishApp(base);
    expect(app.deleteVertices('H', 1100, ['d']).status).toBe('committed');
    for (const year of [1100, 1300]) {
      expect(citedAt(app.root, 'H', year), `州 ${String(year)}`).toEqual(['h0', 'q', 'p', 'h3']);
      expect(citedAt(app.root, 'D', year), `直轄領 ${String(year)}`).toEqual(['q', 'd1', 'd2', 'p', 'd']);
    }
    expect(app.root.histories[0]).toBe(base.histories[0]);
    expect(app.root.histories[2]).toBe(base.histories[2]);
    expect(issues(app.root)).toEqual([]);
  });

  it('直轄領そのものの角を削除しても、直轄領のより新しい年の歴史の錨から消える。州の記録は 1 本も変わらない', () => {
    const P = leafOf('H', ['h0', 'q', 'd', 'p', 'h3'], { parent: 'N' });
    const DD = leafOf('D', ['q', 'd1', 'd2', 'p', 'd'], { parent: 'N', directDomain: true });
    const base = project([
      hist('N', [{ year: 1000, features: [aggOf('N')], vertices: [] }]),
      hist('H', [{ year: 1000, features: [P], vertices: V }, { year: 1300, features: [renamed(P, '後の州')], vertices: V }]),
      hist('D', [{ year: 1000, features: [DD], vertices: V }, { year: 1300, features: [DD], vertices: V }]),
    ]);
    const app = new VanishApp(base);
    expect(app.deleteVertices('D', 1100, ['d1']).status).toBe('committed');
    for (const year of [1100, 1300]) {
      expect(citedAt(app.root, 'D', year), `直轄領 ${String(year)}`).toEqual(['q', 'd2', 'p', 'd']);
    }
    expect(app.root.histories[0]).toBe(base.histories[0]);
    expect(app.root.histories[1]).toBe(base.histories[1]);
    expect(issues(app.root)).toEqual([]);
    expect(issues(reopen(app.root))).toEqual([]);
  });

  it('より新しい年にだけ居る隣と重なるようになる削除は、頂点の移動と同じに、重なりの解決で止まる', () => {
    // d は甲の側へ入り込んだ角。甲から d を削除すると、甲は乙の出っ張り（q・d・p の三角形）を覆う。乙は 1300 年から
    // 存在する。
    const W = verts([
      ['h0', 0, 0], ['q', 10, 0], ['d', 9, 5], ['p', 10, 10], ['h3', 0, 10],
      ['d1', 20, 0], ['d2', 20, 10],
    ]);
    const app = new VanishApp(
      project([
        hist('H', [{ year: 1000, features: [H], vertices: W }, { year: 1300, features: [renamed(H, '後の甲')], vertices: W }]),
        hist('D', [{ year: 1300, features: [D], vertices: W }]),
      ]),
    );
    expect(app.deleteVertices('H', 1100, ['d']).status).toContain(PROCESS_STATUS.ConflictsPending);
  });

  it('1100 年には選んだ面情報だけが引く辺の途中の頂点が、1300 年から隣の角になるなら、1300 年の記録には残す（新しい T 字を作らない）', () => {
    const W = verts([
      ['a0', 0, 0], ['m', 10, 0], ['a1', 20, 0], ['a2', 20, 20], ['a3', 0, 20],
      ['b1', 5, -10], ['b2', 15, -10],
    ]);
    const M = leafOf('A', ['a0', 'm', 'a1', 'a2', 'a3']);
    const B = leafOf('B', ['m', 'b1', 'b2']);
    const base = project([
      hist('A', [
        { year: 1000, features: [M], vertices: W.slice(0, 5) },
        { year: 1200, features: [renamed(M, '中の名')], vertices: W.slice(0, 5) },
        { year: 1300, features: [renamed(M, '後の名')], vertices: W.slice(0, 5) },
      ]),
      hist('B', [{ year: 1300, features: [B], vertices: [W[1]!, W[5]!, W[6]!] }]),
    ]);
    expect(seams(base)).toEqual([]);
    const app = new VanishApp(base);
    expect(app.deleteVertices('A', 1100, ['m']).status).toBe('committed');
    expect(citedAt(app.root, 'A', 1100)).not.toContain('m');
    expect(citedAt(app.root, 'A', 1200)).not.toContain('m');
    expect(citedAt(app.root, 'A', 1300)).toContain('m');
    expect(app.root.histories[1]).toBe(base.histories[1]);
    expect(seams(app.root)).toEqual([]);
    expect(issues(reopen(app.root))).toEqual([]);
  });

  it('1100 年には角の頂点が、1300 年には選んだ面情報の辺の途中になり隣の角でもあるなら、1300 年の記録には残す', () => {
    // 1300 年は a0・a1 が動いて、v が辺 a0–a1 の途中に一直線に並ぶ記録。隣 B は 1300 年から v を角として引く。
    const at1000 = verts([['a0', 0, 0], ['v', 10, 2], ['a1', 20, 0], ['a2', 20, 20], ['a3', 0, 20]]);
    const at1300 = verts([['a0', 0, 2], ['v', 10, 2], ['a1', 20, 2], ['a2', 20, 20], ['a3', 0, 20]]);
    const F = leafOf('A', ['a0', 'v', 'a1', 'a2', 'a3']);
    const B = leafOf('B', ['v', 'b1', 'b2']);
    const base = project([
      hist('A', [{ year: 1000, features: [F], vertices: at1000 }, { year: 1300, features: [F], vertices: at1300 }]),
      hist('B', [{ year: 1300, features: [B], vertices: verts([['v', 10, 2], ['b1', 5, -10], ['b2', 15, -10]]) }]),
    ]);
    expect(seams(base)).toEqual([]);
    expect(issues(base)).toEqual([]);
    const app = new VanishApp(base);
    expect(app.deleteVertices('A', 1100, ['v']).status).toBe('committed');
    expect(citedAt(app.root, 'A', 1100)).not.toContain('v');
    expect(citedAt(app.root, 'A', 1300)).toContain('v');
    expect(seams(app.root)).toEqual([]);
    expect(issues(reopen(app.root))).toEqual([]);
  });

  it('選んだ面情報の記録が 1 本で、その途中の年から隣の角になるなら、今までどおり削除できない（歴史の錨を増やさないと残せない）', () => {
    const W = verts([
      ['a0', 0, 0], ['m', 10, 0], ['a1', 20, 0], ['a2', 20, 20], ['a3', 0, 20],
      ['b1', 5, -10], ['b2', 15, -10],
    ]);
    const base = project([
      hist('A', [{ year: 1000, features: [leafOf('A', ['a0', 'm', 'a1', 'a2', 'a3'])], vertices: W.slice(0, 5) }]),
      hist('B', [{ year: 1300, features: [leafOf('B', ['m', 'b1', 'b2'])], vertices: [W[1]!, W[5]!, W[6]!] }]),
    ]);
    const app = new VanishApp(base);
    const outcome = app.deleteVertices('A', 1100, ['m']);
    expect(outcome.plan).toBe('refused');
    expect(outcome.status).toContain(APP_STRINGS.vertexDeleteRefusedJunction(formatTimePoint(timePointYear(1300))));
    expect(app.root).toBe(base);
  });
});

describe('より新しい年の形だけが壊れる削除', () => {
  it('1300 年の形でだけ輪郭が自分自身と交わるなら、頂点の移動と同じに、削除を確定しない', () => {
    // 1300 年は a0 が (15,15) へ動いた記録。そこから v を削除すると、辺 e–a0 が辺 a1–a3 と交わる。
    const at1000 = verts([['a0', 0, 0], ['a1', 20, 0], ['v', 20, 20], ['a3', 0, 20], ['e', -5, 10]]);
    const at1300 = verts([['a0', 15, 15], ['a1', 20, 0], ['v', 20, 20], ['a3', 0, 20], ['e', -5, 10]]);
    const F = leafOf('A', ['a0', 'a1', 'v', 'a3', 'e']);
    const base = project([hist('A', [{ year: 1000, features: [F], vertices: at1000 }, { year: 1300, features: [F], vertices: at1300 }])]);
    expect(issues(base)).toEqual([]);
    const app = new VanishApp(base);
    expect(app.deleteVertices('A', 1100, ['v']).status).toContain(PROCESS_STATUS.Rejected);
    expect(app.root).toBe(base);

    // 画面が状態行に表示するメッセージは、どの地物のどの年の形かを示す（頂点の削除の表現を使い、画面と同じ
    // 組み立て処理を通す）。
    const plan = buildVertexDeletePlan(
      { getRoot: () => base, getTime: () => timePointYear(1100) },
      { ownerFeatureId: asFeatureId('A'), vertexIds: new Set([asVertexId('v')]) },
    );
    if (plan?.kind !== 'survive') throw new Error('計画が無い');
    const result = createVertexDeleteBinding({ getRoot: () => base }).startProcess(
      createEditProposal(plan.featureId, timePointYear(1100), plan.snapshot),
    );
    if (result.status !== PROCESS_STATUS.Rejected) throw new Error('断られない');
    expect(editRejectionMessage(tagRejectionOperation(result, EDIT_OPERATION.DeleteVertex, 1))).toBe(
      RING_HIERARCHY_GATE_STRINGS.refusedDeleteOne(
        RING_BREAK_PHRASE_TEXT.selfCross,
        RING_HIERARCHY_GATE_STRINGS.where('Aの名', formatTimePoint(timePointYear(1300))),
      ),
    );
  });
});

describe('形が無くなる削除（その年から地物が存在しなくなる）は変えない', () => {
  it('三角の角を削除すると 1100 年から存在しなくなり、1300 年の歴史の錨から再び現れる', () => {
    const T3 = leafOf('A', ['a0', 'a1', 'a2']);
    const app = new VanishApp(
      project([
        hist('A', [
          { year: 1000, features: [T3], vertices: SQUARE.slice(0, 3) },
          { year: 1300, features: [renamed(T3, '後の名')], vertices: SQUARE.slice(0, 3) },
        ]),
      ]),
    );
    expect(app.deleteVertices('A', 1100, ['a2'])).toEqual({ status: 'committed', plan: 'delete-feature' });
    expect(shapes(app.root, 'A', [1000, 1100, 1300])).toEqual([
      '1000年 Aの名 0,0 20,0 20,20',
      '1100年 居ない',
      '1300年 後の名 0,0 20,0 20,20',
    ]);
  });
});

describe('穴・飛び地がなくなる頂点の削除は、より新しい年に描き直してある穴・飛び地を描き直した形のまま残す（B670）', () => {
  const V = verts([
    ['o0', 0, 0], ['o1', 40, 0], ['o2', 40, 40], ['o3', 0, 40],
    ['e0', 50, 0], ['e1', 60, 0], ['e2', 60, 10], ['e3', 50, 10],
    ['t0', 25, 25], ['t1', 25, 35], ['t2', 35, 35],
  ]);
  const extra = verts([['x', 55, -8], ['y', 30, 25]]);
  const face = (exclave: readonly string[], hole: readonly string[]): LeafFeature =>
    createLeafFeature(asFeatureId('A'), createBasicAttributes('Aの名', 0, 9999), COLOR, createShape([
      createTerritoryRing(asRingId('r-out'), ['o0', 'o1', 'o2', 'o3'].map(asVertexId)),
      createTerritoryRing(asRingId('r-e'), exclave.map(asVertexId)),
      createHoleRing(asRingId('r-t'), hole.map(asVertexId), asRingId('r-out')),
    ]));
  const before = face(['e0', 'e1', 'e2', 'e3'], ['t0', 't1', 't2']);
  const app = (): VanishApp =>
    new VanishApp(project([hist('A', [
      { year: 1000, features: [before], vertices: V },
      { year: 1300, features: [renamed(face(['e0', 'x', 'e1', 'e2', 'e3'], ['t0', 't1', 't2', 'y']), '後の名')], vertices: [...V, ...extra] },
    ])]));
  const OUTER = '0,0 40,0 40,40 0,40';

  it('飛び地の頂点をまとめて削除しても、1300 年に頂点を足してある飛び地は 1 点も変わらない（三角形にならない）', () => {
    const a = app();
    expect(a.deleteVertices('A', 1150, ['e0', 'e1', 'e2', 'e3']).status).toBe('committed');
    expect(shapes(a.root, 'A', [1100, 1150, 1300])).toEqual([
      `1100年 Aの名 ${OUTER} / 50,0 60,0 60,10 50,10 / 25,25 25,35 35,35`,
      `1150年 Aの名 ${OUTER} / 25,25 25,35 35,35`,
      `1300年 後の名 ${OUTER} / 50,0 55,-8 60,0 60,10 50,10 / 25,25 25,35 35,35 30,25`,
    ]);
    expect(starts(a.root, 'A')).toEqual(['1000', '1150', '1300']);
    expect(issues(a.root)).toEqual([]);
    expect(issues(reopen(a.root))).toEqual([]);
  });

  it('3 点の穴の頂点を 1 つ削除して穴がなくなっても、1300 年に頂点を足してある穴は 1 点も変わらない', () => {
    const a = app();
    expect(a.deleteVertices('A', 1150, ['t1']).status).toBe('committed');
    expect(shapes(a.root, 'A', [1150, 1300])).toEqual([
      `1150年 Aの名 ${OUTER} / 50,0 60,0 60,10 50,10`,
      `1300年 後の名 ${OUTER} / 50,0 55,-8 60,0 60,10 50,10 / 25,25 25,35 35,35 30,25`,
    ]);
    expect(issues(reopen(a.root))).toEqual([]);
  });

  it('1150 年に飛び地をなくしてから 1300 年に改名しても、1300 年に改名してから飛び地をなくしても、同じ地図になる', () => {
    const all = ['e0', 'e1', 'e2', 'e3'];
    const alone = (): VanishApp => new VanishApp(project([hist('A', [{ year: 1000, features: [before], vertices: V }])]));
    const first = alone();
    expect(first.deleteVertices('A', 1150, all).status).toBe('committed');
    expect(renameAt(first, 'A', 1300, '後の名')).toBe('committed');
    const last = alone();
    expect(renameAt(last, 'A', 1300, '後の名')).toBe('committed');
    expect(last.deleteVertices('A', 1150, all).status).toBe('committed');
    const years = [1000, 1150, 1299, 1300, 1500];
    expect(shapes(last.root, 'A', years)).toEqual(shapes(first.root, 'A', years));
    expect(shapeAt(last.root, 'A', 1300)).toBe(`後の名 ${OUTER} / 25,25 25,35 35,35`);
  });

  it('1300 年の穴が写しのままで、1300 年から穴をちょうど埋めている別の面情報があるなら、重なりの解決で止まる', () => {
    const a = new VanishApp(project([
      hist('A', [
        { year: 1000, features: [before], vertices: V },
        { year: 1300, features: [renamed(before, '後の名')], vertices: V },
      ]),
      hist('B', [{ year: 1300, features: [leafOf('B', ['t0', 't1', 't2'])], vertices: V.slice(8) }]),
    ]));
    expect(a.deleteVertices('A', 1150, ['t1']).status).toContain(PROCESS_STATUS.ConflictsPending);
  });
});

describe('知らせの材料: より新しい年の記録を何件書き換えるか（reportVertexDeleteCarry）', () => {
  const proposalOf = (root: DomainRoot, id: string, year: number, ids: readonly string[]) => {
    const plan = buildVertexDeletePlan(
      { getRoot: () => root, getTime: () => timePointYear(year) },
      { ownerFeatureId: asFeatureId(id), vertexIds: new Set(ids.map(asVertexId)) },
    );
    if (plan === null || plan.kind === 'refused') throw new Error('計画が無い');
    return createEditProposal(plan.featureId, timePointYear(year), plan.snapshot);
  };

  it('1300 年の歴史の錨 1 本へ届くなら、1 件と、その始まりの年を返す', () => {
    const root = squareWithLater();
    expect(reportVertexDeleteCarry(root, proposalOf(root, 'A', 1100, ['a2']), calendar)).toEqual({
      anchorCount: 1,
      firstStart: timePointYear(1300),
    });
  });

  it('より新しい年の歴史の錨が無ければ 0 件', () => {
    const root = squareAlone();
    expect(reportVertexDeleteCarry(root, proposalOf(root, 'A', 1100, ['a2']), calendar)).toEqual({
      anchorCount: 0,
      firstStart: null,
    });
  });

  it('形が無くなる削除は数えない', () => {
    const T3 = leafOf('A', ['a0', 'a1', 'a2']);
    const root = project([
      hist('A', [
        { year: 1000, features: [T3], vertices: SQUARE.slice(0, 3) },
        { year: 1300, features: [renamed(T3, '後の名')], vertices: SQUARE.slice(0, 3) },
      ]),
    ]);
    expect(reportVertexDeleteCarry(root, proposalOf(root, 'A', 1100, ['a2']), calendar)).toEqual({
      anchorCount: 0,
      firstStart: null,
    });
  });
});
