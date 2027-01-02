// B72: 頂点を揃える修復は、**その年に食い違っている頂点だけ**を、**その年の間だけ**揃える。
//
// 同じ頂点 id が年によって別の場所を指すのは正常な形（`editing/vertex-carry-forward.ts`）。
// 検査（`detectVertexDivergence`）が問題にするのは「同じ年に効いている記録どうしで座標が違う」
// ことだけなので、修復もそこだけを書き換える。期待値はどれも手で組んだ座標。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, resolveAt, type AnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLeafFeature, createPointFeature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { checkConsistency, INCONSISTENCY } from './consistency';
import { CAL, projectOf } from './fixtures';
import { REPAIR_OPTION } from './repair';
import { repairAndRecheck } from './fixtures-repair';
import type { DomainProject, FeatureHistory } from './serialize';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 1, 1);

type Pt = readonly [string, number, number];

let anchorNo = 0;
function entry(
  featureId: string,
  points: readonly Pt[],
  start: number,
  end: number | null = null,
  stray: readonly Pt[] = [],
): AnchorEntry {
  const body = (p: Pt): Vertex => createVertex(asVertexId(p[0]), createCoordinate(p[1], p[2]));
  const feature = createLeafFeature(
    asFeatureId(featureId),
    createBasicAttributes(featureId, 0, 0),
    COLOR,
    createShape([
      createTerritoryRing(
        asRingId(`${featureId}-r`),
        points.map((p) => asVertexId(p[0])),
      ),
    ]),
  );
  anchorNo += 1;
  return createAnchorEntry(
    createAnchor(
      asAnchorId(`a${String(anchorNo)}`),
      createAnchorSnapshot([feature], createVertexStore([...points, ...stray].map(body))),
    ),
    timePointYear(start),
    end === null ? null : timePointYear(end),
  );
}

/** 点の地物の錨。`cited` だけを参照し、`stray` は頂点の表に残るだけ（どの地物からも参照されない写し）。 */
function pointEntry(
  featureId: string,
  cited: Pt,
  start: number,
  end: number | null = null,
  stray: readonly Pt[] = [],
): AnchorEntry {
  const body = (p: Pt): Vertex => createVertex(asVertexId(p[0]), createCoordinate(p[1], p[2]));
  anchorNo += 1;
  return createAnchorEntry(
    createAnchor(
      asAnchorId(`a${String(anchorNo)}`),
      createAnchorSnapshot(
        [
          createPointFeature(
            asFeatureId(featureId),
            createBasicAttributes(featureId, 0, 0),
            pointLineColorOf(COLOR),
            asVertexId(cited[0]),
          ),
        ],
        createVertexStore([cited, ...stray].map(body)),
      ),
    ),
    timePointYear(start),
    end === null ? null : timePointYear(end),
  );
}

const history = (featureId: string, entries: readonly AnchorEntry[]): FeatureHistory => ({
  featureId: asFeatureId(featureId),
  series: { entries },
});

function repaired(project: DomainProject): DomainProject {
  const inc = checkConsistency(project, CAL).inconsistencies.find(
    (i) => i.kind === INCONSISTENCY.VertexCoordinateDivergence,
  );
  if (inc === undefined) throw new Error('食い違いが検出されない（試験の組み方の誤り）');
  const applied = repairAndRecheck(project, inc, REPAIR_OPTION.ReconcileVertexCoordinate, CAL);
  expect(applied.resolved).toBe(true);
  expect(
    applied.remaining.inconsistencies.filter(
      (i) => i.kind === INCONSISTENCY.VertexCoordinateDivergence,
    ),
  ).toEqual([]);
  return applied.project;
}

/** その地物の系列の、その年に効いている頂点の座標（[経度, 緯度]）。 */
function coordAt(project: DomainProject, featureId: string, year: number, vertexId: string): readonly [number, number] {
  const h = project.histories.find((x) => x.featureId === asFeatureId(featureId))!;
  const r = resolveAt(h.series, timePointYear(year), CAL);
  if (r.kind !== 'present') throw new Error(`${featureId} は ${String(year)} 年に居ない`);
  const v = r.entry.anchor.snapshot.vertices.byId.get(asVertexId(vertexId))!;
  return [v.coordinate.lon, v.coordinate.lat];
}

const startsOf = (project: DomainProject, featureId: string): readonly (readonly [number, number | null])[] =>
  project.histories
    .find((x) => x.featureId === asFeatureId(featureId))!
    .series.entries.map((e) => [e.start.year, e.end === null ? null : e.end.year] as const);

/** F: 正方形。角 a2 だけが年で動く。a1 は G と共有する。 */
const F = (a2: readonly [number, number]): Pt[] => [
  ['a0', 0, 0],
  ['a1', 10, 0],
  ['a2', a2[0], a2[1]],
  ['a3', 0, 10],
];
/** G: F の右下で a1 だけで接する正方形。a1 の座標を指定できる。 */
const G = (a1: readonly [number, number]): Pt[] => [
  ['a1', a1[0], a1[1]],
  ['g1', 20, 0],
  ['g2', 20, -10],
  ['g3', 10, -10],
];

describe('B72: 頂点を揃える修復は、食い違っていない年と頂点を書き換えない', () => {
  it('1500 年の別の頂点 a1 が食い違っていても、正しく動かした a2 の座標は全部の年でそのまま', () => {
    const project = projectOf([
      history('F', [entry('F', F([10, 10]), 1000, 1500), entry('F', F([12, 12]), 1500)]),
      history('G', [entry('G', G([10, -1]), 1500)]),
    ]);
    const out = repaired(project);
    // 動かした記録は残る。
    expect(coordAt(out, 'F', 1000, 'a2')).toEqual([10, 10]);
    expect(coordAt(out, 'F', 1500, 'a2')).toEqual([12, 12]);
    // 食い違っていた a1 は 1500 年に揃う（どちらも動かしていないので、先に存在する F の座標）。
    expect(coordAt(out, 'F', 1500, 'a1')).toEqual([10, 0]);
    expect(coordAt(out, 'G', 1500, 'a1')).toEqual([10, 0]);
    // 錨は増えない。
    expect(startsOf(out, 'F')).toEqual([[1000, 1500], [1500, null]]);
    expect(startsOf(out, 'G')).toEqual([[1500, null]]);
  });

  it.each([
    ['F が先', true],
    ['G が先', false],
  ])('片方の系列が 1500 年に動かした記録は巻き戻らない。もう片方は 1500 年から揃う（%s）', (_n, fFirst) => {
    const f = history('F', [entry('F', F([10, 10]), 1000)]);
    const g = history('G', [
      entry('G', G([10, 0]), 1000, 1500),
      entry('G', G([11, 0]), 1500),
    ]);
    const out = repaired(projectOf(fFirst ? [f, g] : [g, f]));
    // G の動かした記録が正。
    expect(coordAt(out, 'G', 1000, 'a1')).toEqual([10, 0]);
    expect(coordAt(out, 'G', 1500, 'a1')).toEqual([11, 0]);
    // F の 1 本の錨は、1500 年の境目で分割し、それ以降だけを揃える。1000 年は元の座標のまま。
    expect(coordAt(out, 'F', 1000, 'a1')).toEqual([10, 0]);
    expect(coordAt(out, 'F', 1500, 'a1')).toEqual([11, 0]);
    expect(startsOf(out, 'F')).toEqual([[1000, 1500], [1500, null]]);
  });

  it('動かした記録がどちらにも無ければ、先に居た系列の座標が正（後から現れた写しが古い）', () => {
    // 隣が 1500 年から現れ、移動前の座標の写しを持っている形（vertex-carry-forward.ts の注記の形）。
    const f = history('F', [entry('F', F([10, 10]), 0)]);
    const g = history('G', [entry('G', G([10, -1]), 1500)]);
    for (const order of [[f, g], [g, f]]) {
      const out = repaired(projectOf(order));
      expect(coordAt(out, 'F', 0, 'a1')).toEqual([10, 0]);
      expect(coordAt(out, 'F', 1500, 'a1')).toEqual([10, 0]);
      expect(coordAt(out, 'G', 1500, 'a1')).toEqual([10, 0]);
      expect(startsOf(out, 'F')).toEqual([[0, null]]);
    }
  });

  it('終わりのある錨を割っても終わりの年は変わらず、後ろの年の記録にも触らない', () => {
    const f = history('F', [
      entry('F', F([10, 10]), 1000, 2000),
      entry('F', F([10, 10]).map((p): Pt => (p[0] === 'a1' ? ['a1', 9, 0] : p)), 2500),
    ]);
    const g = history('G', [
      entry('G', G([10, 0]), 1000, 1500),
      entry('G', G([11, 0]), 1500, 1800),
    ]);
    const out = repaired(projectOf([f, g]));
    expect(startsOf(out, 'F')).toEqual([[1000, 1500], [1500, 1800], [1800, 2000], [2500, null]]);
    expect(coordAt(out, 'F', 1000, 'a1')).toEqual([10, 0]);
    expect(coordAt(out, 'F', 1500, 'a1')).toEqual([11, 0]);
    // G が終わった年からは食い違っていないので、F の元の座標のまま。
    expect(coordAt(out, 'F', 1800, 'a1')).toEqual([10, 0]);
    expect(coordAt(out, 'F', 2500, 'a1')).toEqual([9, 0]);
  });

  it('両方の系列が別の年に動かしていれば、年ごとにいちばん新しい記録へ揃う', () => {
    const f = history('F', [
      entry('F', F([10, 10]), 0, 1500),
      entry('F', F([10, 10]).map((p): Pt => (p[0] === 'a1' ? ['a1', 12, 0] : p)), 1500),
    ]);
    const g = history('G', [
      entry('G', G([10, 0]), 0, 1200),
      entry('G', G([11, 0]), 1200),
    ]);
    const out = repaired(projectOf([f, g]));
    const years: readonly [number, number][] = [
      [0, 10],
      [1200, 11],
      [1500, 12],
    ];
    for (const [year, lon] of years) {
      expect(coordAt(out, 'F', year, 'a1')).toEqual([lon, 0]);
      expect(coordAt(out, 'G', year, 'a1')).toEqual([lon, 0]);
    }
  });

  it('どの地物も引いていない版は、動かした記録があっても正にしない', () => {
    // G の 1500 年の錨に a2 の紛れ込みの版がある。F が引いている座標が正。
    const f = history('F', [entry('F', F([12, 12]), 1000)]);
    const g = history('G', [
      entry('G', G([10, 0]), 1000, 1500, [['a2', 50, 50]]),
      entry('G', G([10, 0]), 1500, null, [['a2', 60, 60]]),
    ]);
    const out = repaired(projectOf([g, f]));
    expect(coordAt(out, 'F', 1000, 'a2')).toEqual([12, 12]);
    expect(coordAt(out, 'F', 1500, 'a2')).toEqual([12, 12]);
    expect(coordAt(out, 'G', 1500, 'a2')).toEqual([12, 12]);
  });

  it('入力のプロジェクトを書き換えない', () => {
    const f = history('F', [entry('F', F([10, 10]), 1000)]);
    const g = history('G', [entry('G', G([10, 0]), 1000, 1500), entry('G', G([11, 0]), 1500)]);
    const project = projectOf([f, g]);
    repaired(project);
    expect(project.histories[0]!.series.entries).toHaveLength(1);
    expect(coordAt(project, 'F', 1500, 'a1')).toEqual([10, 0]);
  });

  // 表に残っているだけの写しは、その錨でその頂点が存在したことの記録ではない。
  it('初めて頂点を引いた錨を「動かした版」と読まず、動かした記録を巻き戻さない', () => {
    const project = projectOf([
      // A は 100 年に v を (0,0) から (1,0) へ動かした。
      history('A', [pointEntry('A', ['v', 0, 0], 0, 100), pointEntry('A', ['v', 1, 0], 100)]),
      // B は 200 年まで w を引く。表に引かれていない v=(50,0) が残り、200 年に初めて v=(0,0) を引く。
      history('B', [
        pointEntry('B', ['w', 30, 0], 0, 200, [['v', 50, 0]]),
        pointEntry('B', ['v', 0, 0], 200),
      ]),
    ]);
    const out = repaired(project);
    expect(coordAt(out, 'A', 0, 'v')).toEqual([0, 0]);
    expect(coordAt(out, 'A', 100, 'v')).toEqual([1, 0]);
    expect(coordAt(out, 'A', 200, 'v')).toEqual([1, 0]);
    expect(coordAt(out, 'A', 300, 'v')).toEqual([1, 0]);
    expect(startsOf(out, 'A')).toEqual([[0, 100], [100, null]]);
    // 揃えられるのは、動かしていない B の側。
    expect(coordAt(out, 'B', 200, 'v')).toEqual([1, 0]);
  });

  it('動かした記録がどちらにも無いとき、表に残っていた写しを「先に居た」根拠にしない', () => {
    const project = projectOf([
      // C は 200 年に初めて v を引く。それより前の表の v=(5,5) は引かれていない写し。
      history('C', [
        pointEntry('C', ['w', 30, 0], 0, 200, [['v', 5, 5]]),
        pointEntry('C', ['v', 5, 5], 200),
      ]),
      // D は 100 年から v=(6,6) を引いている。実際に先に居たのは D。
      history('D', [pointEntry('D', ['v', 6, 6], 100)]),
    ]);
    const out = repaired(project);
    expect(coordAt(out, 'D', 100, 'v')).toEqual([6, 6]);
    expect(coordAt(out, 'D', 200, 'v')).toEqual([6, 6]);
    expect(coordAt(out, 'C', 200, 'v')).toEqual([6, 6]);
    expect(startsOf(out, 'D')).toEqual([[100, null]]);
  });

  it('過去の錨で実際に引いていれば、動かした記録は今までどおり勝つ', () => {
    const project = projectOf([
      // E は 0 年から v を引き、200 年に (2,0) へ動かした。
      history('E', [pointEntry('E', ['v', 0, 0], 0, 200), pointEntry('E', ['v', 2, 0], 200)]),
      // G は 100 年から動かしていない。
      history('G', [pointEntry('G', ['v', 0, 0], 100)]),
    ]);
    const out = repaired(project);
    expect(coordAt(out, 'E', 200, 'v')).toEqual([2, 0]);
    expect(coordAt(out, 'G', 150, 'v')).toEqual([0, 0]);
    expect(coordAt(out, 'G', 200, 'v')).toEqual([2, 0]);
  });

  it('引いていない錨を挟むと、その先へ遡って「動かした」と読まない', () => {
    const project = projectOf([
      // J は 100 年まで v=(0,0) を引き、200 年までは引かず、200 年に (9,9) で引き直す。
      history('J', [
        pointEntry('J', ['v', 0, 0], 0, 100),
        pointEntry('J', ['w', 30, 0], 100, 200, [['v', 0, 0]]),
        pointEntry('J', ['v', 9, 9], 200),
      ]),
      // K は 50 年から動かしていない。連続して引いている K が先に居た版。
      history('K', [pointEntry('K', ['v', 0, 0], 50)]),
    ]);
    const out = repaired(project);
    expect(coordAt(out, 'K', 200, 'v')).toEqual([0, 0]);
    expect(coordAt(out, 'J', 200, 'v')).toEqual([0, 0]);
  });
});

describe('頂点を揃える修復は、同じ点の別の表記（経度 180 と -180）を「動かした記録」と読まない', () => {
  // F は経度 170〜180、G は継ぎ目の向こうの -180〜-170 で、角 a1 だけを共有する。
  const FS = (a1: readonly [number, number]): Pt[] => [
    ['a0', 170, 0],
    ['a1', a1[0], a1[1]],
    ['a2', 180, 10],
    ['a3', 170, 10],
  ];
  const GS = (a1: readonly [number, number]): Pt[] => [
    ['a1', a1[0], a1[1]],
    ['g1', -170, 0],
    ['g2', -170, -10],
    ['g3', -180, -10],
  ];

  it.each([
    ['F が先', true],
    ['G が先', false],
  ])('本当に動かした記録が正で、表記だけを書き換えた後の錨は巻き戻しの根拠にならない（%s）', (_n, fFirst) => {
    // F は 1500 年に a1 を (179, 0) へ動かした。G の 2000 年の歴史の錨は、動く前の a1 を -180 と
    // 書いているだけ（G の 1000 年の歴史の錨は同じ点を 180 と書いている。動かしてはいない）。
    const f = history('F', [entry('F', FS([180, 0]), 1000, 1500), entry('F', FS([179, 0]), 1500)]);
    const g = history('G', [entry('G', GS([180, 0]), 1000, 2000), entry('G', GS([-180, 0]), 2000)]);
    const out = repaired(projectOf(fFirst ? [f, g] : [g, f]));
    expect(coordAt(out, 'F', 1000, 'a1')).toEqual([180, 0]);
    expect(coordAt(out, 'G', 1000, 'a1')).toEqual([180, 0]);
    for (const year of [1500, 2000]) {
      expect(coordAt(out, 'F', year, 'a1')).toEqual([179, 0]);
      expect(coordAt(out, 'G', year, 'a1')).toEqual([179, 0]);
    }
  });

  it('1 目盛り動かした記録は、今までどおり「動かした記録」と読む', () => {
    const f = history('F', [entry('F', FS([180, 0]), 1000)]);
    const g = history('G', [entry('G', GS([180, 0]), 1000, 1500), entry('G', GS([-179.9999999, 0]), 1500)]);
    const out = repaired(projectOf([f, g]));
    expect(coordAt(out, 'F', 1500, 'a1')).toEqual([-179.9999999, 0]);
    expect(coordAt(out, 'G', 1500, 'a1')).toEqual([-179.9999999, 0]);
  });
});

describe('共有頂点の座標を揃える修復', () => {
  /** F: 正方形。左下 a1 と右下 a2 を隣と共有する。 */
  const F = (a1: readonly [number, number], a2: readonly [number, number]): Pt[] => [
    ['a1', a1[0], a1[1]],
    ['a2', a2[0], a2[1]],
    ['f2', 10, 10],
    ['f3', 0, 10],
  ];
  /** G: F の左下で a1 だけで接する正方形。 */
  const G = (a1: readonly [number, number]): Pt[] => [
    ['a1', a1[0], a1[1]],
    ['g1', -10, 0],
    ['g2', -10, -10],
    ['g3', 0, -10],
  ];
  /** H: F の右下で a2 だけで接する正方形。 */
  const H = (a2: readonly [number, number]): Pt[] => [
    ['a2', a2[0], a2[1]],
    ['h1', 20, 0],
    ['h2', 20, -10],
    ['h3', 10, -10],
  ];

  it('両側が同じ年に同じ角を別々に動かしたら、走査順で先の版を正とする', () => {
    const project = projectOf([
      history('F', [entry('F', F([0, 0], [10, 0]), 1000), entry('F', F([1, 0], [10, 0]), 1500)]),
      history('G', [entry('G', G([0, 0]), 1000), entry('G', G([2, 0]), 1500)]),
    ]);
    const after = repaired(project);
    // どちらも 1500 年に動かした記録があるので、同点は走査順で先の F の版。
    expect(coordAt(after, 'F', 1500, 'a1')).toEqual([1, 0]);
    expect(coordAt(after, 'G', 1500, 'a1')).toEqual([1, 0]);
    expect(coordAt(after, 'F', 1200, 'a1')).toEqual([0, 0]);

    // 歴史の並びを入れ替えると、今度は G の版が正になる（名前の順ではない）。
    const reversed = projectOf([
      history('G', [entry('G', G([0, 0]), 1000), entry('G', G([2, 0]), 1500)]),
      history('F', [entry('F', F([0, 0], [10, 0]), 1000), entry('F', F([1, 0], [10, 0]), 1500)]),
    ]);
    const afterReversed = repaired(reversed);
    expect(coordAt(afterReversed, 'F', 1500, 'a1')).toEqual([2, 0]);
    expect(coordAt(afterReversed, 'G', 1500, 'a1')).toEqual([2, 0]);
  });

  it('食い違いに関わらない歴史の錨は、そのまま残す', () => {
    const far = history('Z', [
      entry(
        'Z',
        [
          ['z0', 100, 40],
          ['z1', 110, 40],
          ['z2', 110, 50],
          ['z3', 100, 50],
        ],
        1000,
      ),
    ]);
    const project = projectOf([
      history('F', [entry('F', F([0, 0], [10, 0]), 1000)]),
      history('G', [entry('G', G([0, 0]), 1000), entry('G', G([1, 0]), 1500)]),
      far,
    ]);
    const after = repaired(project);
    expect(coordAt(after, 'F', 1500, 'a1')).toEqual([1, 0]);
    expect(after.histories.find((h) => h.featureId === asFeatureId('Z'))).toBe(far);
  });

  it('角ごとに食い違う年がずれていれば、その年ごとにその角だけを揃える', () => {
    const project = projectOf([
      history('F', [entry('F', F([0, 0], [10, 0]), 1000)]),
      history('G', [
        entry('G', G([0, 0]), 1000),
        entry('G', G([1, 0]), 1200),
        entry('G', G([0, 0]), 1400),
      ]),
      history('H', [
        entry('H', H([10, 0]), 1000),
        entry('H', H([11, 0]), 1400),
        entry('H', H([10, 0]), 1600),
      ]),
    ]);
    const after = repaired(project);
    // 1200〜1400 年は a1 だけ、1400〜1600 年は a2 だけが F の側で書き換わる。
    expect(coordAt(after, 'F', 1300, 'a1')).toEqual([1, 0]);
    expect(coordAt(after, 'F', 1300, 'a2')).toEqual([10, 0]);
    expect(coordAt(after, 'F', 1500, 'a1')).toEqual([0, 0]);
    expect(coordAt(after, 'F', 1500, 'a2')).toEqual([11, 0]);
    expect(coordAt(after, 'F', 1700, 'a1')).toEqual([0, 0]);
    expect(coordAt(after, 'F', 1700, 'a2')).toEqual([10, 0]);
    const starts = after.histories
      .find((h) => h.featureId === asFeatureId('F'))!
      .series.entries.map((e) => e.start.year);
    expect(starts).toEqual([1000, 1200, 1400, 1600]);
  });
});
