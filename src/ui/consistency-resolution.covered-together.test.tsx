// 重なりの解決で、削る地物を、残すと選んだ複数の地物が合わせて全部覆う年（B668）。
//
// 1 組ずつ順に削ると、途中の削りの角が残した地物の辺に一直線上の頂点として残る。削る地物の歴史の錨の区間の終わりまで
// 覆われ続けるなら、一部ずつ削らずに存在を切り、残した地物の記録を変えない。土地の結果は 1 組ずつ削るのと同じで、
// 組の並ぶ順番で結果が変わらないことも固定する。
import { immediateSteps } from '../test-support/immediate-steps';
import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../domain/anchor';
import { createAnchorEntry, normalizeSeries } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createCompositeCommand } from '../domain/command/index';
import {
  applyResolutionSteps,
  conflictIdFor,
  createEditProposal,
  finishProcessSteps,
  PROCESS_STATUS,
  type Conflict,
  type ConsistencyPorts,
  type ProcessResult,
  type Resolution,
  type ResolutionRow,
} from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { createLeafFeature, FEATURE_KIND, type LeafFeature } from '../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { checkConsistency } from '../domain/persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';
import type { FeatureHistory } from '../domain/persistence/index';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { createShape, createTerritoryRing } from '../domain/ring';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../domain/vertex';
import type { DomainRoot } from './consistency-context';
import { applyResolutionAt } from './consistency-resolution';
import { featuresAt, verticesAt } from './live-lookup';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 1, 1);

/**
 * 四角の面 1 枚（角は西南・東南・東北・西北の順）。`share` に同じ点の頂点があれば、その頂点を使う。
 * 新しい頂点の番号は `prefix` から付ける（同じ地物の、形の違う記録を作るときに変える）。
 */
function tile(
  id: string,
  [west, south, east, north]: readonly [number, number, number, number],
  share: readonly Vertex[] = [],
  prefix = id,
): { readonly feature: LeafFeature; readonly vertices: Vertex[] } {
  const vertices = [[west, south], [east, south], [east, north], [west, north]].map(([lon, lat], i) => {
    const shared = share.find((v) => v.coordinate.lon === lon && v.coordinate.lat === lat);
    return shared ?? createVertex(asVertexId(`${prefix}${String(i)}`), createCoordinate(lon!, lat!));
  });
  const ring = createTerritoryRing(asRingId(`${id}-r`), vertices.map((v) => v.id));
  return {
    feature: createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 9999), COLOR, createShape([ring])),
    vertices,
  };
}

function history(id: string, anchors: readonly (readonly [number, ReturnType<typeof tile>, (number | null)?])[]): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: normalizeSeries(
      anchors.map(([year, { feature, vertices }, end], i) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`${id}-${String(year)}`), createAnchorSnapshot([feature], createVertexStore(vertices))),
          timePointYear(year),
          end === undefined ? (i + 1 < anchors.length ? timePointYear(anchors[i + 1]![0]) : null) : end === null ? null : timePointYear(end),
        ),
      ),
      CAL,
    ),
  };
}

const rootOf = (...histories: FeatureHistory[]): DomainRoot => ({ histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS });

/** `keep` を残して `trim` を削る 1 行。重なりは `from` から `until` まで続き、`slices` の年にどちらかの形が変わる。 */
function row(keep: string, trim: string, from: number, slices: readonly number[] = [from], until: number | null = null): ResolutionRow {
  const [a, b] = [asFeatureId(keep), asFeatureId(trim)];
  const conflict: Conflict = {
    id: conflictIdFor(a, b),
    kind: 'terminal-overlap',
    time: { kind: 'range', from: timePointYear(from), spans: [{ from: timePointYear(from), until: until === null ? null : timePointYear(until) }] },
    slices: slices.map((y) => timePointYear(y)),
    a: { featureId: a, displayName: keep },
    b: { featureId: b, displayName: trim },
    overlap: [],
  };
  return { conflict, resolution: { conflictId: conflict.id, priorityFeatureId: a, adjustFeatureId: b } };
}

/** 行を並んだ順に適用する（確定手続きの 1 回分）。`together` が偽なら、ほかの行を考慮せずに 1 行ずつ適用する。 */
function applyRows(root: DomainRoot, year: number, rows: readonly ResolutionRow[], together = true): DomainRoot | undefined {
  let n = 0;
  const apply = applyResolutionAt({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`nv${String((n += 1))}`),
    nextRingId: () => asRingId(`nr${String((n += 1))}`),
  }, timePointYear(year));
  let work: DomainRoot | undefined = root;
  for (const { conflict, resolution } of rows) {
    if (work === undefined) return undefined;
    work = together ? apply(work, conflict, resolution, rows) : apply(work, conflict, resolution);
  }
  return work;
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));
}

const idsAt = (root: DomainRoot, year: number): string[] => featuresAt(root, timePointYear(year)).map((f) => String(f.id)).sort();
const recordOf = (root: DomainRoot, id: string): FeatureHistory | undefined => root.histories.find((h) => String(h.featureId) === id);
const startsOf = (root: DomainRoot, id: string): number[] => recordOf(root, id)?.series.entries.map((e) => e.start.year) ?? [];

/** その年のその地物の、経度と緯度の範囲（西・南・東・北）。居なければ undefined。 */
function boxAt(root: DomainRoot, id: string, year: number): [number, number, number, number] | undefined {
  const feature = featuresAt(root, timePointYear(year)).find((f) => String(f.id) === id);
  if (feature === undefined || feature.kind !== FEATURE_KIND.Leaf) return undefined;
  const store = verticesAt(root, timePointYear(year));
  const points = feature.shape.rings.flatMap((r) => r.vertexIds.map((v) => store.byId.get(v)!.coordinate));
  return [Math.min(...points.map((p) => p.lon)), Math.min(...points.map((p) => p.lat)), Math.max(...points.map((p) => p.lon)), Math.max(...points.map((p) => p.lat))];
}

/** 年ごとの土地（誰がどこを持つか）。一直線上の頂点は形を変えないので外し、輪の始まりと向きを揃える。 */
function landOf(root: DomainRoot, years: readonly number[]): string[] {
  return years.map((year) => {
    const store = verticesAt(root, timePointYear(year));
    const faces = featuresAt(root, timePointYear(year)).flatMap((f) => {
      if (f.kind !== FEATURE_KIND.Leaf) return [];
      const rings = f.shape.rings.map((ring) => {
        const points = ring.vertexIds.map((v) => store.byId.get(v)!.coordinate).map((c) => [c.lon, c.lat] as const);
        const corners = points.filter((q, i) => {
          const a = points[(i + points.length - 1) % points.length]!;
          const c = points[(i + 1) % points.length]!;
          return Math.abs((q[0] - a[0]) * (c[1] - a[1]) - (q[1] - a[1]) * (c[0] - a[0])) > 1e-9;
        });
        const area = corners.reduce((sum, p, i) => {
          const next = corners[(i + 1) % corners.length]!;
          return sum + p[0] * next[1] - next[0] * p[1];
        }, 0);
        const turned = area < 0 ? [...corners].reverse() : corners;
        const first = turned.reduce((m, q, i) => (q[0] < turned[m]![0] || (q[0] === turned[m]![0] && q[1] < turned[m]![1]) ? i : m), 0);
        return [...turned.slice(first), ...turned.slice(0, first)].map((q) => q.join(',')).join(' ');
      });
      return [`${String(f.id)}: ${rings.sort().join(' | ')}`];
    });
    return `${String(year)}年 ${faces.sort().join(' ; ')}`;
  });
}

const expectSound = (root: DomainRoot): void => {
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
  expect(checkBeforeSave(root, CAL)).toEqual([]);
};

// 残す 3 枚 K1・K2・K3 が東西に並び、削る X がその 3 枚にまたがる。
const K1 = tile('k1', [0, 0, 10, 10]);
const K2 = tile('k2', [10, 0, 20, 10], K1.vertices);
const K3 = tile('k3', [20, 0, 30, 10], K2.vertices);
const KEPT = [history('k1', [[1000, K1]]), history('k2', [[1000, K2]]), history('k3', [[1000, K3]])];
const X_COVERED = tile('x', [5, 2, 25, 8]);
const YEARS = [1000, 1499, 1500, 1799, 1800, 1999, 2000, 2500];

describe('残すと選んだ複数の地物が、合わせて削る地物を全部覆う年（B668）', () => {
  it('一部ずつ削らずに存在を切り、残した地物の記録を変えない。行の並ぶ順番で結果が変わらない', () => {
    const root = rootOf(...KEPT, history('x', [[1500, X_COVERED]]));
    const rows = [row('k1', 'x', 1500), row('k2', 'x', 1500), row('k3', 'x', 1500)];
    const results = permutations(rows).map((order) => applyRows(root, 1500, order));
    for (const result of results) {
      expect(result).toBeDefined();
      if (result === undefined) return;
      expect(idsAt(result, 1500)).toEqual(['k1', 'k2', 'k3']);
      expect(result.histories.map((h) => String(h.featureId))).toEqual(['k1', 'k2', 'k3']);
      // 残した地物には、頂点も歴史の錨も増えない。
      for (const kept of KEPT) expect(recordOf(result, String(kept.featureId))).toEqual(kept);
      expect(result).toEqual(results[0]);
      expectSound(result);
    }
  });

  it('前の年から居る地物は、全部覆われる年から存在しなくなり、前の年の記録は変わらない', () => {
    const before = history('x', [[1200, tile('x', [40, 0, 50, 10])], [1500, X_COVERED]]);
    const root = rootOf(...KEPT, before);
    const rows = [row('k1', 'x', 1500), row('k2', 'x', 1500), row('k3', 'x', 1500)];
    for (const order of permutations(rows)) {
      const result = applyRows(root, 1500, order);
      expect(result).toBeDefined();
      if (result === undefined) return;
      expect(idsAt(result, 1499)).toEqual(['k1', 'k2', 'k3', 'x']);
      expect(boxAt(result, 'x', 1499)).toEqual([40, 0, 50, 10]);
      expect(idsAt(result, 1500)).toEqual(['k1', 'k2', 'k3']);
      expect(startsOf(result, 'x')).toEqual([1200]);
      for (const kept of KEPT) expect(recordOf(result, String(kept.featureId))).toEqual(kept);
      expectSound(result);
    }
  });

  it('日付変更線をまたいで並ぶ地物が合わせて覆うときも、存在を切り、残した地物の記録を変えない', () => {
    const w = tile('w', [160, 0, 170, 10]);
    const m = tile('m', [170, 0, -170, 10], w.vertices);
    const e = tile('e', [-170, 0, -160, 10], m.vertices);
    const kept = [history('w', [[1000, w]]), history('m', [[1000, m]]), history('e', [[1000, e]])];
    const root = rootOf(...kept, history('x', [[1500, tile('x', [165, 2, -165, 8])]]));
    const rows = [row('w', 'x', 1500), row('m', 'x', 1500), row('e', 'x', 1500)];
    for (const order of permutations(rows)) {
      const result = applyRows(root, 1500, order);
      expect(result).toBeDefined();
      if (result === undefined) return;
      expect(idsAt(result, 1500)).toEqual(['e', 'm', 'w']);
      for (const k of kept) expect(recordOf(result, String(k.featureId))).toEqual(k);
      expectSound(result);
    }
  });

  it('残した地物の形がより新しい年に変わっても、覆われ続けるなら、記録の終わりまで存在を切る', () => {
    // K2 は 2000 年に南へ 1 度だけ縮むが、X（緯度 2〜8）はまだ全部覆われている。
    const k2 = history('k2', [[1000, K2], [2000, tile('k2', [10, 1, 20, 10], [...K1.vertices, ...K2.vertices], 'k2s')]]);
    const kept = [KEPT[0]!, k2, KEPT[2]!];
    const root = rootOf(...kept, history('x', [[1500, X_COVERED]]));
    const rows = [row('k1', 'x', 1500), row('k2', 'x', 1500, [1500, 2000]), row('k3', 'x', 1500)];
    const results = permutations(rows).map((order) => applyRows(root, 1500, order));
    for (const result of results) {
      expect(result).toBeDefined();
      if (result === undefined) return;
      expect(idsAt(result, 1500)).toEqual(['k1', 'k2', 'k3']);
      expect(idsAt(result, 2000)).toEqual(['k1', 'k2', 'k3']);
      expect(result.histories.map((h) => String(h.featureId))).toEqual(['k1', 'k2', 'k3']);
      for (const k of kept) expect(recordOf(result, String(k.featureId))).toEqual(k);
      expect(result).toEqual(results[0]);
      expectSound(result);
    }
  });

  it('削る地物の次の歴史の錨からは、その錨の形で 1 組ずつ削る', () => {
    // X は 2200 年の歴史の錨で北へ 4 度広がり、覆われない所ができる。1500 年から 2200 年の手前までは存在しない。
    const root = rootOf(...KEPT, history('x', [[1500, X_COVERED], [2200, tile('x', [5, 2, 25, 12])]]));
    const rows = [row('k1', 'x', 1500, [1500, 2200]), row('k2', 'x', 1500, [1500, 2200]), row('k3', 'x', 1500, [1500, 2200])];
    const results = permutations(rows).map((order) => applyRows(root, 1500, order));
    for (const [i, result] of results.entries()) {
      expect(result).toBeDefined();
      if (result === undefined) return;
      expect(idsAt(result, 1500)).toEqual(['k1', 'k2', 'k3']);
      expect(idsAt(result, 2199)).toEqual(['k1', 'k2', 'k3']);
      expect(boxAt(result, 'x', 2200)).toEqual([5, 10, 25, 12]);
      expect(startsOf(result, 'x')).toEqual([2200]);
      expect(landOf(result, YEARS)).toEqual(landOf(results[0]!, YEARS));
      expect(landOf(result, YEARS)).toEqual(landOf(applyRows(root, 1500, permutations(rows)[i]!, false)!, YEARS));
      expectSound(result);
    }
  });
});

describe('合わせても全部は覆われない年・合わせて見ない組は、1 組ずつ削るのと同じ結果になる（B668）', () => {
  it('一部だけ残る年は、ほかの行を知らせずに 1 行ずつ当てた結果と同じ', () => {
    // X は北へ 2 度はみ出すので、3 枚を合わせても覆われない。
    const root = rootOf(...KEPT, history('x', [[1500, tile('x', [5, 2, 25, 12])]]));
    const rows = [row('k1', 'x', 1500), row('k2', 'x', 1500), row('k3', 'x', 1500)];
    for (const order of permutations(rows)) {
      const result = applyRows(root, 1500, order);
      expect(result).toBeDefined();
      expect(boxAt(result!, 'x', 1500)).toEqual([5, 10, 25, 12]);
      expect(result).toEqual(applyRows(root, 1500, order, false));
    }
  });

  it('相手が 1 つだけの組は、ほかの行を知らせずに当てた結果と同じ', () => {
    const root = rootOf(...KEPT, history('x', [[1500, tile('x', [2, 2, 8, 8])]]), history('y', [[1500, tile('y', [22, 2, 28, 8])]]));
    const rows = [row('k1', 'x', 1500), row('k3', 'y', 1500)];
    const result = applyRows(root, 1500, rows);
    expect(result).toBeDefined();
    expect(idsAt(result!, 1500)).toEqual(['k1', 'k2', 'k3']);
    expect(result).toEqual(applyRows(root, 1500, rows, false));
  });

  it('残す側の地物が、削る地物を削らない別の地物に同じ回で削られるなら、合わせて見ない', () => {
    // Q は K2 を削るが、X を削る行は無い。K2 は Q に削られて縮むので、K1・K2・K3 を合わせた形で X を判定できない。
    const root = rootOf(...KEPT, history('q', [[1000, tile('q', [12, -5, 18, 5])]]), history('x', [[1500, X_COVERED]]));
    const rows = [row('k1', 'x', 1500), row('k2', 'x', 1500), row('k3', 'x', 1500), row('q', 'k2', 1500)];
    for (const order of permutations(rows)) {
      const result = applyRows(root, 1500, order);
      expect(result).toEqual(applyRows(root, 1500, order, false));
    }
  });

  it('覆われる期間の途中で、残した地物が縮んで覆われなくなる年があるなら、最初の年から合わせて見ない', () => {
    // K2 は 2000 年に南半分へ縮み、X の一部が覆われなくなる。合わせて存在を切ると、X は切る前の形で 2000 年に戻り、
    // 1 行ずつ削った結果（先に削られた形で戻る。行の順番によっては戻らない。現状.md の B666）と土地が変わる。
    const root = rootOf(
      KEPT[0]!,
      history('k2', [[1000, K2], [2000, tile('k2', [10, 0, 20, 5], [...K1.vertices, ...K2.vertices], 'k2s')]]),
      KEPT[2]!,
      history('x', [[1500, X_COVERED]]),
    );
    const rows = [row('k1', 'x', 1500), row('k2', 'x', 1500, [1500, 2000]), row('k3', 'x', 1500)];
    for (const order of permutations(rows)) {
      expect(applyRows(root, 1500, order)).toEqual(applyRows(root, 1500, order, false));
    }
  });

  it('残した地物の 1 つが途中で終わる年からは、残りの地物に覆われていない所だけで戻る。土地は 1 行ずつ削るのと同じ', () => {
    const root = rootOf(KEPT[0]!, KEPT[1]!, history('k3', [[1000, K3, 1800]]), history('x', [[1500, X_COVERED]]));
    const rows = [row('k1', 'x', 1500), row('k2', 'x', 1500), row('k3', 'x', 1500, [1500], 1800)];
    const results = permutations(rows).map((order) => applyRows(root, 1500, order));
    for (const [i, result] of results.entries()) {
      expect(result).toBeDefined();
      if (result === undefined) return;
      expect(idsAt(result, 1799)).toEqual(['k1', 'k2', 'k3']);
      expect(boxAt(result, 'x', 1800)).toEqual([20, 2, 25, 8]);
      expect(landOf(result, YEARS)).toEqual(landOf(results[0]!, YEARS));
      expect(landOf(result, YEARS)).toEqual(landOf(applyRows(root, 1500, permutations(rows)[i]!, false)!, YEARS));
      expectSound(result);
    }
  });

  it('削る地物を残す側に選んだ行が、その地物を削る行の間に並ぶなら、合わせて見ない', () => {
    // X は Y を削る側でもある。X を削る行の間でその行が適用されると、Y は途中まで削られた X の形で
    // 削られる。
    const root = rootOf(...KEPT, history('x', [[1500, X_COVERED]]), history('y', [[1000, tile('y', [12, 4, 18, 6])]]));
    const rows = [row('k1', 'x', 1500), row('x', 'y', 1500), row('k2', 'x', 1500), row('k3', 'x', 1500)];
    const result = applyRows(root, 1500, rows);
    expect(result).toEqual(applyRows(root, 1500, rows, false));
  });
});

describe('2 回目からの質問で答えた組が加わって、初めて全部覆われる形（B668）', () => {
  // 確定手続きと削り処理は実際のものを使い、重なりの検出だけをモックにする。K3 との重なりは、X が K1・K2 と
  // 重ならなくなってから出る（最初の検出では出ない組）。
  const rows = [row('k1', 'x', 1500), row('k2', 'x', 1500), row('k3', 'x', 1500)];
  const at = timePointYear(1500);
  const overlaps = (state: DomainRoot, kept: string): boolean => {
    const x = boxAt(state, 'x', 1500);
    const k = boxAt(state, kept, 1500);
    return x !== undefined && k !== undefined && x[0] < k[2] && k[0] < x[2] && x[1] < k[3] && k[1] < x[3];
  };
  const detectSpatial = (state: DomainRoot): Conflict[] => {
    const first = rows.slice(0, 2).filter(({ conflict }) => overlaps(state, String(conflict.a.featureId)));
    const found = first.length > 0 ? first : rows.slice(2).filter(({ conflict }) => overlaps(state, String(conflict.a.featureId)));
    return found.map(({ conflict }) => conflict);
  };
  /** `together` が偽なら、削りへ同じ回の行を知らせない（1 行ずつ削る今までの道）。 */
  function process(root: DomainRoot, answers: readonly Resolution[], together = true): ProcessResult<DomainRoot> {
    let n = 0;
    const apply = applyResolutionAt({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`nv${String((n += 1))}`),
      nextRingId: () => asRingId(`nr${String((n += 1))}`),
    }, at);
    const ports: ConsistencyPorts<DomainRoot, null> = {
      applyProposal: (current) => current,
      checkTime: () => ({ ok: true }),
      checkConstraints: () => [],
      detectSpatial,
      applyResolutionSteps: immediateSteps((state, conflict, resolution, round) => { return apply(state, conflict, resolution, together ? round : undefined); }),
      makeCommand: () => createCompositeCommand<DomainRoot>('重なりの解決', []),
    };
    return finishProcessSteps(applyResolutionSteps(root, createEditProposal(asFeatureId('x'), at, null), answers, ports));
  }

  it('最初の質問の組だけでは存在を切らず、2 回目の組で存在しなくなる。答えの並ぶ順番で結果が変わらず、1 行ずつ削るのと同じ結果になる', () => {
    const root = rootOf(...KEPT, history('x', [[1500, X_COVERED]]));
    const answers = rows.map(({ resolution }) => resolution);
    // 最初の質問（K1・K2）にだけ答えると、X は K3 の上の部分だけが残り、K3 との重なりの確認が
    // 求められる。
    const asked = process(root, answers.slice(0, 2));
    expect(asked.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (asked.status !== PROCESS_STATUS.ConflictsPending) return;
    expect(asked.conflicts).toEqual([rows[2]!.conflict]);
    expect(boxAt(asked.trialState, 'x', 1500)).toEqual([20, 2, 25, 8]);
    // 3 つとも答えると確定し、X は存在しなくなる。
    const results = permutations(answers).map((order) => process(root, order));
    for (const result of results) {
      expect(result.status).toBe(PROCESS_STATUS.Committed);
      if (result.status !== PROCESS_STATUS.Committed) return;
      expect(idsAt(result.state, 1500)).toEqual(['k1', 'k2', 'k3']);
      expect(result.state).toEqual(results[0]!.status === PROCESS_STATUS.Committed ? results[0]!.state : undefined);
      expectSound(result.state);
    }
    // 合わせて見るのは同じ回の組だけなので、この形は 1 行ずつ削った結果と同じ（残した地物に削りの角が残る）。
    const alone = process(root, answers, false);
    expect(alone.status).toBe(PROCESS_STATUS.Committed);
    if (alone.status !== PROCESS_STATUS.Committed || results[0]!.status !== PROCESS_STATUS.Committed) return;
    expect(results[0]!.state).toEqual(alone.state);
    expect(recordOf(alone.state, 'k1')).not.toEqual(KEPT[0]);
  });
});
