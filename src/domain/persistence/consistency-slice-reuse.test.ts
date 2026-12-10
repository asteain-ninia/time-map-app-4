// U14 — 時刻断面の幾何の検査を、地物ごとに使い回すことの回帰テスト (B137)。
//
// 読み込みの検査は、錨の年の種類ごとに時刻断面を 1 本ずつ見る。形がまったく同じ断面は結果を
// 丸ごと使い回す (B21) が、1 地物の頂点 id が 1 つ違うだけで全地物ぶんを計算し直していたので、
// 年が 1 種増えるごとに実データの読み込みが約 2 秒ずつ伸びた。いまは最後に計算した断面と
// 地物ごとに比べ、形の変わった地物を含む重なりの組と、下の木の変わった集約地物だけを調べる。
//
// ここで固定するのは:
//   1. 結果を変えない: 断面ごとの指摘が、その断面だけを切り出して全部を調べたときと同じ
//      (重なり・隙間・環の入れ子の傷が途中の断面にだけある形、後で消える形、所属の変わる形、
//      共有頂点の座標が履歴ごとに食い違って後勝ちで上書きされる形、面の下に面を置く形、
//      親子の輪を、乱数で作って比べる)。
//   2. 調べ直す範囲: 頂点 id だけ違う錨や改名だけの錨では何も調べ直さず、面を動かした断面では
//      その面を含む組と、その面の祖先の集約地物だけを調べる。

import fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  checkConsistency,
  distinctAnchorTimes,
  HIERARCHY_DETAIL_DIRECT_DOMAIN_PARENT_ABSENT,
  INCONSISTENCY,
  type Inconsistency,
} from './consistency';
import { HIERARCHY_VIOLATION } from '../hierarchy/validate';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS } from './fixtures';
import type { DomainProject, FeatureHistory } from './serialize';
import { createAnchor, createAnchorSnapshot, type AnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries, resolveAt, type AnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createAggregateFeature, createLeafFeature, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

/** 重い検査 2 つへ渡された「調べる範囲」を記録する (中身はそのまま本物を呼ぶ)。 */
const calls = vi.hoisted(() => ({
  overlap: [] as (readonly string[] | 'all')[],
  aggregate: [] as (readonly string[] | 'all')[],
}));

vi.mock('../spatial/overlap', async (importOriginal) => {
  const real = await importOriginal<typeof import('../spatial/overlap')>();
  return {
    ...real,
    detectTerminalOverlaps: (...args: Parameters<typeof real.detectTerminalOverlaps>) => {
      const only = args[1]?.onlyInvolving;
      calls.overlap.push(only === undefined ? 'all' : [...only].map(String).sort());
      return real.detectTerminalOverlaps(...args);
    },
  };
});

vi.mock('../hierarchy/validate', async (importOriginal) => {
  const real = await importOriginal<typeof import('../hierarchy/validate')>();
  return {
    ...real,
    checkAggregateShapes: (...args: Parameters<typeof real.checkAggregateShapes>) => {
      const only = args[2];
      calls.aggregate.push(only === undefined ? 'all' : [...only].map(String).sort());
      return real.checkAggregateShapes(...args);
    },
  };
});

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');
const YEARS = [0, 100, 200, 300, 400] as const;
const CELL = 10;

// --- 小さな世界: 3×3 の升目の面と、それを束ねる集約地物 ------------------------------

/** 升目の格子点の頂点 id。隣り合う升目の履歴が同じ id の頂点を持つ (共有頂点)。 */
const latticeId = (x: number, y: number): string => `g${String(x)}_${String(y)}`;

type CellVariant =
  | 'keep' // 前の錨をそのまま続ける (錨を足さない)
  | 'renew' // 同じ形の錨を足す (改名と同じ。地物も頂点も新しいオブジェクト)
  | 'vid' // 頂点 id を 1 つだけ変えた錨 (座標は同じ。B136 の形)
  | 'shiftShared' // 共有頂点の id のまま右へ半升ずらす (隣と重なり、頂点表は後勝ちで食い違う)
  | 'shiftOwn' // 自分だけの頂点で右へ半升ずらす (隣と重なる)
  | 'shrink' // 小さくする (囲まれていれば集約地物に隙間)
  | 'badHole' // 面の外にはみ出した穴を足す (環の入れ子の傷)
  | 'goodHole' // 面の内側に穴を足す (自分の穴なので隙間ではない)
  | 'absent'; // この年は無い

const CELL_VARIANTS: readonly CellVariant[] = [
  'keep',
  'keep',
  'renew',
  'vid',
  'shiftShared',
  'shiftOwn',
  'shrink',
  'badHole',
  'goodHole',
  'absent',
];

/**
 * 親。'c00' は面の下に面を置く形 (下位領域を持った末端地物。子が抜けると親はまた重なりの
 * 検査の対象に戻る)。c00 自身が 'c00' を選ぶと親子の輪になり、その断面は全部を調べる。
 */
type ParentChoice = 'P' | 'Q' | 'c00' | 'none';

interface CellStep {
  readonly variant: CellVariant;
  readonly parent: ParentChoice;
}

interface World {
  /** cells[升目][年] */
  readonly cells: readonly (readonly CellStep[])[];
  /** 年ごとに、集約地物 P が集約地物 T の下に居るか。 */
  readonly pUnderT: readonly boolean[];
}

const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), createCoordinate(lon, lat));

function square(prefix: string, ox: number, oy: number, size: number): Vertex[] {
  return [
    v(`${prefix}-0`, ox, oy),
    v(`${prefix}-1`, ox + size, oy),
    v(`${prefix}-2`, ox + size, oy + size),
    v(`${prefix}-3`, ox, oy + size),
  ];
}

/** 升目 (i, j) の k 年目の錨のスナップショット。 */
function cellSnapshot(i: number, j: number, k: number, step: CellStep): AnchorSnapshot {
  const id = `c${String(i)}${String(j)}`;
  const ox = i * CELL;
  const oy = j * CELL;
  const corners = [
    v(latticeId(i, j), ox, oy),
    v(latticeId(i + 1, j), ox + CELL, oy),
    v(latticeId(i + 1, j + 1), ox + CELL, oy + CELL),
    v(latticeId(i, j + 1), ox, oy + CELL),
  ];
  let territory: Vertex[] = corners;
  let hole: Vertex[] | undefined;
  switch (step.variant) {
    case 'keep':
    case 'renew':
    case 'absent':
      break;
    case 'vid':
      territory = [v(`${latticeId(i, j)}~${String(k)}`, ox, oy), ...corners.slice(1)];
      break;
    case 'shiftShared':
      territory = corners.map((c) => v(c.id, c.coordinate.lon + CELL / 2, c.coordinate.lat));
      break;
    case 'shiftOwn':
      territory = square(`${id}-m${String(k)}`, ox + CELL / 2, oy, CELL);
      break;
    case 'shrink':
      territory = square(`${id}-s${String(k)}`, ox + 2, oy + 2, CELL - 4);
      break;
    case 'badHole':
      hole = square(`${id}-bh${String(k)}`, ox + CELL * 5, oy, 2);
      break;
    case 'goodHole':
      hole = square(`${id}-gh${String(k)}`, ox + 3, oy + 3, CELL - 6);
      break;
  }
  const territoryRing = createTerritoryRing(
    asRingId(`${id}-r`),
    territory.map((x) => x.id),
  );
  const rings =
    hole === undefined
      ? [territoryRing]
      : [territoryRing, createHoleRing(asRingId(`${id}-h${String(k)}`), hole.map((x) => x.id), territoryRing.id)];
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(`升${id}`, 0, 100),
    COLOR,
    createShape(rings),
    step.parent === 'none' ? {} : { parentId: asFeatureId(step.parent) },
  );
  return createAnchorSnapshot([feature], createVertexStore([...territory, ...(hole ?? [])]));
}

/** 年ごとのスナップショット (null は無い年、'keep' は前の錨を続ける) から履歴を作る。 */
function historyOf(
  featureId: string,
  perYear: readonly (AnchorSnapshot | null | 'keep')[],
): FeatureHistory | undefined {
  const starts: { year: number; snapshot: AnchorSnapshot | null }[] = [];
  perYear.forEach((s, k) => {
    const year = YEARS[k]!;
    const last = starts[starts.length - 1];
    if (s === 'keep') {
      if (last === undefined) throw new Error('最初の年は keep にできない');
      return;
    }
    if (s === null && (last === undefined || last.snapshot === null)) return;
    starts.push({ year, snapshot: s });
  });
  const entries: AnchorEntry[] = [];
  starts.forEach((s, n) => {
    if (s.snapshot === null) return;
    const next = starts[n + 1];
    entries.push(
      createAnchorEntry(
        createAnchor(asAnchorId(`${featureId}-a${String(s.year)}`), s.snapshot),
        timePointYear(s.year),
        next === undefined ? null : timePointYear(next.year),
      ),
    );
  });
  if (entries.length === 0) return undefined;
  return { featureId: asFeatureId(featureId), series: normalizeSeries(entries, CAL) };
}

function aggregateSnapshot(id: string, parent: string | undefined): AnchorSnapshot {
  const feature: Feature = createAggregateFeature(
    asFeatureId(id),
    createBasicAttributes(`集${id}`, 0, 100),
    COLOR,
    [],
    parent === undefined ? {} : { parentId: asFeatureId(parent) },
  );
  return createAnchorSnapshot([feature], createVertexStore([]));
}

function buildWorld(world: World): DomainProject {
  const histories: FeatureHistory[] = [];
  const aggT = historyOf('T', YEARS.map(() => aggregateSnapshot('T', undefined)));
  const aggP = historyOf(
    'P',
    world.pUnderT.map((under, k) =>
      k > 0 && under === world.pUnderT[k - 1] ? 'keep' : aggregateSnapshot('P', under ? 'T' : undefined),
    ),
  );
  const aggQ = historyOf('Q', YEARS.map((_, k) => (k === 0 ? aggregateSnapshot('Q', 'T') : 'keep')));
  for (const h of [aggT, aggP, aggQ]) if (h !== undefined) histories.push(h);
  world.cells.forEach((steps, n) => {
    const i = n % 3;
    const j = Math.floor(n / 3);
    const perYear = steps.map((step, k) => {
      if (step.variant === 'absent') return null;
      // 'keep' は前の年と所属も同じ錨を続ける。前の年が無ければ新しく打つ。
      if (step.variant === 'keep' && k > 0 && steps[k - 1]!.variant !== 'absent' && steps[k - 1]!.parent === step.parent) {
        return 'keep' as const;
      }
      return cellSnapshot(i, j, k, step);
    });
    const h = historyOf(`c${String(i)}${String(j)}`, perYear);
    if (h !== undefined) histories.push(h);
  });
  return { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP };
}

const stepArb: fc.Arbitrary<CellStep> = fc.record({
  variant: fc.constantFrom(...CELL_VARIANTS),
  parent: fc.constantFrom<ParentChoice>('P', 'P', 'P', 'Q', 'Q', 'c00', 'none'),
});

const worldArb: fc.Arbitrary<World> = fc.record({
  cells: fc.array(fc.array(stepArb, { minLength: YEARS.length, maxLength: YEARS.length }), {
    minLength: 9,
    maxLength: 9,
  }),
  pUnderT: fc.array(fc.boolean(), { minLength: YEARS.length, maxLength: YEARS.length }),
});

// --- 比べ方 -------------------------------------------------------------------------

const describeInc = (i: Inconsistency): string =>
  JSON.stringify([i.kind, i.featureIds, i.featureNames, i.atTime ?? null, i.detail ?? null]);

/**
 * 断面だけでは決まらない指摘か。上位領域がその断面に居ないとき、言うかどうか（どの年にも存在しない・直轄領）は
 * 全部の年の記録で決まる（B191）。切り出した断面では別の年が見えないので、比べる相手から外す（使い回すのは
 * 幾何の検査だけで、階層の検査は断面ごとに毎回回している）。
 */
const dependsOnOtherYears = (i: Inconsistency): boolean =>
  i.kind === INCONSISTENCY.TreeTopology &&
  (i.detail === HIERARCHY_VIOLATION.DanglingParent || i.detail === HIERARCHY_DETAIL_DIRECT_DOMAIN_PARENT_ABSENT);

/**
 * 時刻 `t` の断面だけを切り出したプロジェクト。各履歴のその時刻に効いている錨を、`t` から
 * 始まる 1 本の錨にする。断面が 1 本なので、checkConsistency は使い回しをせずに全部を調べる。
 */
function sliceAlone(project: DomainProject, t: (typeof YEARS)[number]): DomainProject {
  const time = timePointYear(t);
  const histories: FeatureHistory[] = [];
  for (const h of project.histories) {
    const res = resolveAt(h.series, time, CAL);
    if (res.kind !== 'present') continue;
    histories.push({
      featureId: h.featureId,
      series: normalizeSeries([createAnchorEntry(res.entry.anchor, time, null)], CAL),
    });
  }
  return { ...project, histories };
}

const GEOMETRY_KINDS = new Set<string>([
  'terminal-exclusion',
  'anchor-spatial-overlap',
  'aggregate-sum-mismatch',
  'ring-hierarchy-invalid',
]);

beforeEach(() => {
  calls.overlap.length = 0;
  calls.aggregate.length = 0;
});

describe('読み込みの検査 — 地物ごとに使い回しても、断面ごとの指摘は全部を調べたときと同じ (B137)', () => {
  it('傷が途中の断面にだけある形・後で消える形・所属が変わる形・共有頂点が上書きされる形で同じ', () => {
    let laterGeometry = 0;
    let changedBetweenSlices = 0;
    fc.assert(
      fc.property(worldArb, (world) => {
        const project = buildWorld(world);
        const report = checkConsistency(project, CAL);
        let previous: string | undefined;
        for (const time of distinctAnchorTimes(project.histories, CAL)) {
          const t = time.year as (typeof YEARS)[number];
          const swept = report.inconsistencies
            .filter((i) => i.atTime !== undefined && i.atTime.year === t && !dependsOnOtherYears(i))
            .map(describeInc)
            .sort();
          const alone = checkConsistency(sliceAlone(project, t), CAL)
            .inconsistencies.filter((i) => i.atTime !== undefined && !dependsOnOtherYears(i))
            .map(describeInc)
            .sort();
          expect(swept).toEqual(alone);
          const geometry = swept.filter((s) => GEOMETRY_KINDS.has(JSON.parse(s)[0] as string));
          if (t > 0) laterGeometry += geometry.length;
          const joined = geometry.join('\n');
          if (previous !== undefined && joined !== previous) changedBetweenSlices += 1;
          previous = joined;
        }
      }),
      { seed: 13702, numRuns: 120 },
    );
    // 比べた世界に、後の年の幾何の傷と、断面ごとに変わる傷が実際に含まれていること (空振りでない)。
    expect(laterGeometry).toBeGreaterThan(100);
    expect(changedBetweenSlices).toBeGreaterThan(50);
  });
});

describe('読み込みの検査 — 調べ直すのは変わった所だけ (B137)', () => {
  /** P の下の 3×3 の升目と、根の面 X・Y。年ごとに 1 つずつ変える。 */
  function scenario(): DomainProject {
    const keepAll = (): CellStep => ({ variant: 'keep', parent: 'P' });
    const cells: CellStep[][] = Array.from({ length: 9 }, () => YEARS.map(keepAll));
    // 200 年: 升目 c00 を右へずらして c10 に重ねる (自分の頂点で)。
    cells[0]![2] = { variant: 'shiftOwn', parent: 'P' };
    cells[0]![3] = { variant: 'keep', parent: 'P' };
    cells[0]![4] = { variant: 'keep', parent: 'P' };
    const project = buildWorld({ cells, pUnderT: YEARS.map(() => false) });
    const rootLeaf = (id: string, ox: number, vertexSuffix: string): AnchorSnapshot => {
      const vs = square(`${id}${vertexSuffix}`, ox, 100, CELL);
      const feature = createLeafFeature(
        asFeatureId(id),
        createBasicAttributes(id, 0, 100),
        COLOR,
        createShape([createTerritoryRing(asRingId(`${id}-r`), vs.map((x) => x.id))]),
      );
      return createAnchorSnapshot([feature], createVertexStore(vs));
    };
    // X は 100 年に、Y は 300 年に、頂点 id だけ違う錨を打つ (形は同じ)。400 年の X は改名だけの錨。
    const x = historyOf('X', [rootLeaf('X', 200, ''), rootLeaf('X', 200, '~v'), 'keep', 'keep', rootLeaf('X', 200, '~v')])!;
    const y = historyOf('Y', [rootLeaf('Y', 300, ''), 'keep', 'keep', rootLeaf('Y', 300, '~v'), 'keep'])!;
    return { ...project, histories: [...project.histories, x, y] };
  }

  it('頂点 id だけ違う錨・改名だけの錨の断面では、重なりも隙間も調べ直さない', () => {
    const report = checkConsistency(scenario(), CAL);
    // 0 年は全部、200 年はずらした c00 を含む組と、その親の P だけ。100・300・400 年は何もしない。
    expect(calls.overlap).toEqual(['all', ['c00']]);
    expect(calls.aggregate).toEqual(['all', ['P']]);
    // ずらした c00 と c10 の重なりは、200 年に見つかり、300・400 年にも引き継がれて出る。
    const overlapYears = report.inconsistencies
      .filter((i) => i.kind === 'terminal-exclusion')
      .map((i) => [i.atTime?.year, [...i.featureIds].map(String).sort()]);
    expect(overlapYears).toEqual([
      [200, ['c00', 'c10']],
      [300, ['c00', 'c10']],
      [400, ['c00', 'c10']],
    ]);
  });

  it('使い回した断面の報告には、その断面の時刻と今の名前が載る (重なりを引き継いだ断面)', () => {
    const report = checkConsistency(scenario(), CAL);
    const at300 = report.inconsistencies.filter(
      (i) => i.kind === 'anchor-spatial-overlap' && i.atTime?.year === 300,
    );
    expect(at300).toHaveLength(1);
    expect(at300[0]?.featureNames).toEqual(expect.arrayContaining(['升c00', '升c10']));
  });

  it('下位領域が抜けて末端に戻った面は、形が同じでも重なりを調べ直す', () => {
    const cells: CellStep[][] = Array.from({ length: 9 }, () =>
      YEARS.map((): CellStep => ({ variant: 'keep', parent: 'P' })),
    );
    // c00 は最初から右へずれて c10 に重なっている。0 年は c11 を下に持つので末端ではなく、
    // 重なりの検査の対象外。100 年に c11 が P へ移ると、c00 は (錨も形もそのまま) 末端に戻る。
    cells[0] = YEARS.map((_, k): CellStep => ({ variant: k === 0 ? 'shiftOwn' : 'keep', parent: 'P' }));
    cells[4] = YEARS.map((_, k): CellStep => ({ variant: 'keep', parent: k === 0 ? 'c00' : 'P' }));
    const report = checkConsistency(buildWorld({ cells, pUnderT: YEARS.map(() => false) }), CAL);
    expect(calls.overlap).toEqual(['all', ['c00']]);
    const overlapYears = report.inconsistencies
      .filter((i) => i.kind === 'terminal-exclusion')
      .map((i) => [i.atTime?.year, [...i.featureIds].map(String).sort()]);
    expect(overlapYears).toEqual([
      [100, ['c00', 'c10']],
      [200, ['c00', 'c10']],
      [300, ['c00', 'c10']],
      [400, ['c00', 'c10']],
    ]);
  });

  it('所属が変わった断面では、元の親と新しい親の両方を調べ直す', () => {
    const cells: CellStep[][] = Array.from({ length: 9 }, () =>
      YEARS.map((): CellStep => ({ variant: 'keep', parent: 'P' })),
    );
    // 100 年に中央の升目 c11 が Q へ移る (形は変えない)。P には囲まれた隙間ができる。
    cells[4]![1] = { variant: 'keep', parent: 'Q' };
    cells[4]![2] = { variant: 'keep', parent: 'Q' };
    cells[4]![3] = { variant: 'keep', parent: 'Q' };
    cells[4]![4] = { variant: 'keep', parent: 'Q' };
    const report = checkConsistency(buildWorld({ cells, pUnderT: YEARS.map(() => false) }), CAL);
    // P は子が抜けた。Q は子が入った (0 年は子が居ないので判定も無い)。T は下位領域 Q の面が変わった。
    expect(calls.aggregate).toEqual(['all', ['P', 'Q', 'T']]);
    // 面の形は誰も変えていないので、重なりは 0 年に調べたきり。
    expect(calls.overlap).toEqual(['all']);
    const gaps = report.inconsistencies
      .filter((i) => i.kind === 'aggregate-sum-mismatch')
      .map((i) => [i.atTime?.year, String(i.featureIds[0])]);
    // 200 年から先は T が改名だけの錨を打つ断面 (形が 100 年と同じなので丸ごと使い回す)。
    expect(gaps).toEqual([
      [100, 'P'],
      [200, 'P'],
      [300, 'P'],
      [400, 'P'],
    ]);
  });
});

describe('読み込みの検査 — 区切りの文字を含む地物 id でも、引き継いだ断面で重なりを落とさない (B137 の審査)', () => {
  /** 根の面 1 つの履歴。各錨の年から、左下を (ox, 0) に置いた一辺 CELL の四角にする。 */
  function leafHistory(id: string, steps: readonly { year: number; ox: number }[]): FeatureHistory {
    const entries = steps.map((step, n) => {
      const vs = square(`${id}-${String(step.year)}`, step.ox, 0, CELL);
      const feature = createLeafFeature(
        asFeatureId(id),
        createBasicAttributes(id, 0, 100),
        COLOR,
        createShape([createTerritoryRing(asRingId(`${id}-r`), vs.map((x) => x.id))]),
      );
      const next = steps[n + 1];
      return createAnchorEntry(
        createAnchor(asAnchorId(`${id}-a${String(step.year)}`), createAnchorSnapshot([feature], createVertexStore(vs))),
        timePointYear(step.year),
        next === undefined ? null : timePointYear(next.year),
      );
    });
    return { featureId: asFeatureId(id), series: normalizeSeries(entries, CAL) };
  }

  it('A=a–B=b(NUL)c と C=a(NUL)b–D=c が重なり、100 年に A だけ離れても C–D は出続ける', () => {
    const project: DomainProject = {
      histories: [
        leafHistory('a', [
          { year: 0, ox: 0 },
          { year: 100, ox: 500 },
        ]),
        leafHistory('b\u0000c', [{ year: 0, ox: 5 }]),
        leafHistory('a\u0000b', [{ year: 0, ox: 100 }]),
        leafHistory('c', [{ year: 0, ox: 105 }]),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
    };
    const report = checkConsistency(project, CAL);
    const pairsAt = (year: number) =>
      report.inconsistencies
        .filter((i) => i.kind === 'terminal-exclusion' && i.atTime?.year === year)
        .map((i) => i.featureIds.map(String).join('|'))
        .sort();
    expect(pairsAt(0)).toEqual(['a\u0000b|c', 'a|b\u0000c']);
    expect(pairsAt(100)).toEqual(['a\u0000b|c']);
    // 100 年だけを切り出して全部を調べても同じ。
    const alone = checkConsistency(sliceAlone(project, 100), CAL)
      .inconsistencies.filter((i) => i.kind === 'terminal-exclusion')
      .map((i) => i.featureIds.map(String).join('|'));
    expect(alone).toEqual(['a\u0000b|c']);
  });
});
