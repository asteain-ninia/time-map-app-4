// 残すと選んだ複数の地物が合わせて全部を覆う地物の存在を切るとき（B668）の、判定する年・行の並び順・境界の後始末
// （B679・B680・B681）を確かめる。形を変える編集の確定（重なりの検出から［適用］まで）を実際の部品で通す。行の並び
// 順を変える比較だけは、検出した重なりを並べ替えて削り処理へ直接渡す。
import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../domain/anchor';
import { createAnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createEditProposal, PROCESS_STATUS, type Conflict, type ResolutionRow } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { rng } from '../domain/deletion/fixtures';
import { buildSnapshot } from '../domain/editing/index';
import { createAggregateFeature, createLeafFeature, referencedVertexIds } from '../domain/feature';
import { difference, isOk, type GeoMultiPolygon } from '../domain/geometry/index';
import { resolveLeafShape } from '../domain/hierarchy/resolve-shape';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { checkConsistency, detectUnsharedSeamInconsistencies } from '../domain/persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';
import type { FeatureHistory } from '../domain/persistence/index';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { createShape, createTerritoryRing } from '../domain/ring';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore } from '../domain/vertex';
import { applyToEnd } from '../test-support/apply-to-end';
import { createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { applyResolutionAt } from './consistency-resolution';
import { featuresAt, recordedFeaturesAt, verticesAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 1, 1);

/** 角（経度・緯度・頂点の番号）。番号を省くと「地物の番号-角の順番」。同じ番号は共有頂点。 */
type Corner = readonly [lon: number, lat: number, id?: string];

/** 面情報 1 つの歴史。`records` は始まりの年と形。 */
function faces(
  id: string,
  records: readonly (readonly [year: number, corners: readonly Corner[]])[],
  parent?: string,
  directDomain?: true,
): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: {
      entries: records.map(([year, corners]) => {
        const vertices = corners.map(([lon, lat, vid], i) => createVertex(asVertexId(vid ?? `${id}-${String(i)}`), createCoordinate(lon, lat)));
        const feature = createLeafFeature(
          asFeatureId(id),
          createBasicAttributes(id, 0, 9999),
          COLOR,
          createShape([createTerritoryRing(asRingId(`${id}-r`), vertices.map((v) => v.id))]),
          parent === undefined ? {} : { parentId: asFeatureId(parent), ...(directDomain === undefined ? {} : { directDomain }) },
        );
        return createAnchorEntry(
          createAnchor(asAnchorId(`${id}-${String(year)}`), createAnchorSnapshot([feature], createVertexStore(vertices))),
          timePointYear(year),
        );
      }),
    },
  };
}

const country = (id: string): FeatureHistory => ({
  featureId: asFeatureId(id),
  series: {
    entries: [createAnchorEntry(
      createAnchor(asAnchorId(`${id}-1000`), createAnchorSnapshot(
        [createAggregateFeature(asFeatureId(id), createBasicAttributes(id, 0, 9999), COLOR)],
        createVertexStore([]),
      )),
      timePointYear(1000),
    )],
  },
});

const rootOf = (...histories: FeatureHistory[]): DomainRoot => ({ histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS });

const portsOf = (root: DomainRoot) => {
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`nv${String((n += 1))}`),
    nextRingId: () => asRingId(`nr${String((n += 1))}`),
  };
};

/** 組ごとの残す側。`ranking` で先に並ぶ地物を残す。 */
const rowOf = (conflict: Conflict, ranking: readonly string[]): ResolutionRow => {
  const { a, b } = conflict;
  const [keep, trim] = ranking.indexOf(String(a.featureId)) < ranking.indexOf(String(b.featureId)) ? [a, b] : [b, a];
  return { conflict, resolution: { conflictId: conflict.id, priorityFeatureId: keep.featureId, adjustFeatureId: trim.featureId } };
};

/**
 * 地物 `target` の編集として頂点を動かす。重なりの確認で止まった結果（試しの状態と組）と、最後まで進めるための関数を
 * 返す。
 */
function moveVertices(
  root: DomainRoot,
  target: string,
  year: number,
  moved: readonly (readonly [id: string, lon: number, lat: number])[],
  ranking: readonly string[],
) {
  const binding = createLiveShapeEditBinding(portsOf(root), UI_COMMAND_LABEL.VertexMove);
  const feature = featuresAt(root, timePointYear(year)).find((f) => String(f.id) === target)!;
  const proposal = createEditProposal(asFeatureId(target), timePointYear(year), buildSnapshot({
    feature,
    vertices: moved.map(([id, lon, lat]) => createVertex(asVertexId(id), createCoordinate(lon, lat))),
  }));
  const asked = binding.startProcess(proposal);
  if (asked.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`重なりを聞かれない: ${asked.status}`);
  const commit = (): DomainRoot => {
    const apply = applyToEnd(binding, proposal);
    let result = apply(asked.conflicts.map((c) => rowOf(c, ranking).resolution));
    for (let round = 0; round < 3 && result.status === PROCESS_STATUS.ConflictsPending; round += 1) {
      result = apply(result.conflicts.map((c) => rowOf(c, ranking).resolution));
    }
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
    return result.state;
  };
  /**
   * 確定処理の 1 回分を、`order` の組の順に適用する。`together` が偽なら、ほかの行の情報を使わずに 1 行ずつ適用する。
   */
  const applyInOrder = (order: readonly string[], together = true): DomainRoot => {
    const apply = applyResolutionAt(portsOf(root), timePointYear(year));
    const pairOf = (c: Conflict): string => [String(c.a.featureId), String(c.b.featureId)].sort().join('/');
    const rows = order.map((pair) => rowOf(asked.conflicts.find((c) => pairOf(c) === pair)!, ranking));
    expect(rows).toHaveLength(asked.conflicts.length);
    return rows.reduce((state, { conflict, resolution }) =>
      apply(state, conflict, resolution, together ? rows : undefined)!, asked.trialState);
  };
  return { conflicts: asked.conflicts, trialState: asked.trialState, commit, applyInOrder };
}

const recordOf = (root: DomainRoot, id: string): FeatureHistory | undefined => root.histories.find((h) => String(h.featureId) === id);
const startsOf = (root: DomainRoot, id: string): number[] => recordOf(root, id)?.series.entries.map((e) => e.start.year) ?? [];
const cornersAt = (root: DomainRoot, id: string, year: number): string[] => {
  const feature = recordedFeaturesAt(root, timePointYear(year)).find((f) => String(f.id) === id);
  return feature === undefined ? [] : referencedVertexIds(feature).map(String);
};
/** 片方の頂点がもう片方の辺の途中に乗っている境（T 字）の組。 */
const looseEdges = (root: DomainRoot): string[] =>
  detectUnsharedSeamInconsistencies(root.histories, CAL)
    .filter((i) => i.detail === 't-junction')
    .map((i) => (i as unknown as { readonly featureIds: readonly string[] }).featureIds.join('/'));

const expectSound = (root: DomainRoot): void => {
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
  expect(checkBeforeSave(root, CAL)).toEqual([]);
};

describe('残す側の地物が、同じ回の先の削りで、より新しい年に頂点の動きに付いて行くとき（B679）', () => {
  // 1500 年に国キュー（下位領域は K2 と X）を動かす。K2 は K1 へ張り出し、X は K1 と K2 にまたがる。K2 を残して K1 を
  // 削ると、K1 は K2 の頂点 vm を参照する。vm は、K2 が参照しなくなった後の 1800 年に、ゼットの記録で別の点へ動く。K1
  // はそれに追従し、1800 年からは X の土地の一部を覆わない。X を削る組の重なりは、1800 年には変わらない。
  const root = rootOf(
    country('Q'),
    faces('K1', [[1000, [[0, 0], [24, 0], [24, 20], [14, 20], [14, 5, 'b'], [10, 5, 'a'], [10, 20], [0, 20]]]]),
    faces('K2', [
      [1000, [[10, 5, 'a'], [14, 5, 'b'], [14, 8, 'vm'], [14, 10, 'p'], [14, 12, 'r'], [10, 12]]],
      [1700, [[10, 9.5, 'k21'], [14, 9.5, 'k22'], [14, 10, 'p'], [14, 10.5, 'k23'], [10, 10.5, 'k24']]],
    ], 'Q'),
    faces('K5', [[1700, [[12.9, 5.9], [14, 5.9], [14, 8.9], [12.9, 8.9]]]]),
    faces('Z', [[1800, [[11, 5.5], [12.5, 5.5, 'vm'], [11, 6]]]]),
    faces('X', [[1000, [[40, 6], [43, 6], [43, 8.6], [40, 7.7]]]], 'Q'),
  );
  const edit = () => moveVertices(root, 'Q', 1500, [
    ['X-0', 13, 6], ['X-1', 16, 6], ['X-2', 16, 8.6], ['X-3', 13, 7.7], ['p', 18, 10],
  ], ['K5', 'K2', 'K1', 'X']);
  const ORDER = ['K1/K2', 'K1/X', 'K2/X', 'K5/X'];

  it('覆われなくなる年が検出の切れ目に無くても、その年をまたいで存在を切らず、1 組ずつ削るのと同じ結果になる', () => {
    const { conflicts, applyInOrder } = edit();
    // 1800 年は、X を削るどの組の切れ目にも無い。
    const withX = conflicts.filter(
      ({ a, b }) => a.featureId === asFeatureId('X') || b.featureId === asFeatureId('X'),
    );
    expect(withX.length).toBeGreaterThan(0);
    for (const { slices } of withX) {
      expect(slices).toBeDefined();
      expect(slices?.map((t) => t.year)).not.toContain(1800);
    }
    const together = applyInOrder(ORDER);
    expect(startsOf(together, 'K1')).toEqual([1000, 1500, 1800]);
    expect(startsOf(together, 'X')).toEqual([1000, 1800]);
    expect(together).toEqual(applyInOrder(ORDER, false));
  });

  it('確定しても、X は 1800 年から存在する', () => {
    const committed = edit().commit();
    expect(cornersAt(committed, 'X', 1500)).toEqual([]);
    expect(cornersAt(committed, 'X', 1800)).not.toEqual([]);
    expectSound(committed);
  });
});

describe('区間の途中の年に、今の組の相手だけが先に削られて重ならなくなっているとき（B680）', () => {
  // 1500 年に K1 と K2 の共有頂点 p を動かすと、K1 と K2 は合わせて X を覆う。1600 年からの K2 は 1 つで X を覆い、
  // K1 の X と重なる所も覆うので、先に K2 で削られた K1 は、1600 年には X と重ならない。
  const root = rootOf(
    faces('X', [[1000, [[14, 2.8], [17, 2.8], [17, 4], [14, 4]]]]),
    faces('K1', [[1000, [[10, 0], [25, 0], [25, 1.5], [13, 1.5], [12, 5, 'p'], [11, 5, 'q']]]]),
    faces('K2', [
      [1000, [[11, 5, 'q'], [12, 5, 'p'], [25, 5], [25, 10], [11, 10]]],
      [1600, [[0, 5, 'k5'], [12, 5, 'p'], [25, 5, 'K2-2'], [25, 10, 'K2-3'], [0, 10, 'k6']]],
    ]),
  );
  const edit = () => moveVertices(root, 'K1', 1500, [['p', 19, 1.6]], ['K2', 'K1', 'X']);

  it('組の並ぶ順番によらず存在を切り、残した地物の 1500 年の記録に頂点を増やさない', () => {
    const { applyInOrder } = edit();
    const results = [['K1/K2', 'K1/X', 'K2/X'], ['K1/K2', 'K2/X', 'K1/X']].map((order) => applyInOrder(order));
    for (const result of results) {
      expect(startsOf(result, 'X')).toEqual([1000]);
      expect(cornersAt(result, 'X', 1500)).toEqual([]);
      expect(cornersAt(result, 'K1', 1500)).toEqual(['K1-0', 'K1-1', 'K1-2', 'K1-3', 'p', 'q']);
      expect(cornersAt(result, 'K2', 1500)).toEqual(['q', 'p', 'K2-2', 'K2-3', 'K2-4']);
      expect(result).toEqual(results[0]);
    }
  });

  it('確定した記録も同じ', () => {
    const committed = edit().commit();
    expect(cornersAt(committed, 'X', 1500)).toEqual([]);
    expect(cornersAt(committed, 'K1', 1500)).toEqual(['K1-0', 'K1-1', 'K1-2', 'K1-3', 'p', 'q']);
    expectSound(committed);
  });
});

describe('より古い年の削りで丸めた角が、残す側どうしの境に入っているとき（B680）', () => {
  // 1500 年にワイを動かすと、K2 だけが重なってワイの一部を削る。1800 年からは K1 も現れ、K2 と合わせてワイを覆う。
  // 1500 年の削りの角は K2 の 1800 年の記録にも入り、目盛りへ丸めた分だけ K1 との境が曲がる。
  const root = rootOf(
    faces('K1', [[1800, [[7, 0.5], [11, -0.5, 'm'], [14, 6.5, 'n'], [5, 6]]]]),
    faces('K2', [
      [1000, [[12, 0.5, 'm'], [18.5, -0.5, 'e'], [17, 6, 'f'], [13, 6.5, 'n']]],
      [1800, [[11, -0.5, 'm'], [19.5, 0, 'e'], [17, 6, 'f'], [14, 6.5, 'n']]],
    ]),
    faces('Y', [[1000, [[8.5, 42], [16, 42], [16, 44], [8.5, 44]]]]),
  );

  it('引く順番で細い残りが出ても、組の並ぶ順番によらず、1800 年から存在を切る', () => {
    const { applyInOrder } = moveVertices(root, 'Y', 1500, [['Y-0', 8.5, 2], ['Y-1', 16, 2], ['Y-2', 16, 4], ['Y-3', 8.5, 4]], ['K2', 'K1', 'Y']);
    for (const order of [['K1/Y', 'K2/Y'], ['K2/Y', 'K1/Y']]) {
      const result = applyInOrder(order);
      expect(cornersAt(result, 'Y', 1500)).not.toEqual([]);
      expect(cornersAt(result, 'Y', 1800)).toEqual([]);
      expect(cornersAt(result, 'K1', 1800), order.join()).toEqual(['K1-0', 'm', 'n', 'K1-3']);
      expect(cornersAt(result, 'K2', 1800), order.join()).toEqual(['m', 'e', 'f', 'n']);
    }
  });
});

describe('合わせて覆って存在を切った後の、直轄領との境（B681）', () => {
  // 国ピーの下位領域は X と、X の北の直轄領 D。1500 年に国キュー（下位領域は K1 と K2）を北へ 10 度動かすと、K1 と K2
  // が合わせて X を覆い、北の辺が D の南の辺と重なる（両端の角は D の角と同じ位置に来るので、同じ頂点になる。原則
  // 9）。X だけが参照していた D の角 c は K1 の辺、g は K2 の辺の途中に乗る。
  const D: readonly Corner[] = [[0, 10], [5, 10, 'c'], [25, 10, 'g'], [30, 10], [30, 20], [0, 20]];
  const worldOf = (domainYears: readonly number[]): DomainRoot => rootOf(
    country('P'),
    country('Q'),
    faces('X', [[1000, [[5, 2], [25, 2], [25, 10, 'g'], [5, 10, 'c']]]], 'P'),
    faces('D', domainYears.map((year) => [year, D] as const), 'P', true),
    faces('K1', [[1000, [[0, -10], [15, -10, 'm'], [15, 0, 'n'], [0, 0]]]], 'Q'),
    faces('K2', [[1000, [[15, -10, 'm'], [30, -10], [30, 0], [15, 0, 'n']]]], 'Q'),
  );
  const edit = (domainYears: readonly number[]) => moveVertices(worldOf(domainYears), 'Q', 1500, [
    ['K1-0', 0, 0], ['m', 15, 0], ['n', 15, 10], ['K1-3', 0, 10], ['K2-1', 30, 0], ['K2-2', 30, 10],
  ], ['K1', 'K2', 'X', 'D']);
  const ORDERS = [['K1/X', 'K2/X'], ['K2/X', 'K1/X']];

  it('直轄領がその年に歴史の錨を持つなら、X だけが引いていた角をどちらも直轄領から外し、直轄領の境に残した地物の角を入れる', () => {
    const { applyInOrder, commit } = edit([1000, 1500]);
    for (const result of [...ORDERS.map((order) => applyInOrder(order)), commit()]) {
      expect(cornersAt(result, 'X', 1500)).toEqual([]);
      expect(cornersAt(result, 'D', 1500)).toEqual(['D-0', 'n', 'D-3', 'D-4', 'D-5']);
      expect(cornersAt(result, 'D', 1000)).toEqual(cornersAt(worldOf([1000, 1500]), 'D', 1000));
      expect(cornersAt(result, 'K1', 1500)).toEqual(['K1-0', 'm', 'n', 'D-0']);
      expect(looseEdges(result)).toEqual([]);
      expectSound(result);
    }
  });

  it('直轄領の歴史の錨が古い年から続くなら、残した地物のそれぞれに、辺の途中に乗る角を入れる。組の並ぶ順番によらない', () => {
    const { applyInOrder, commit } = edit([1000]);
    for (const result of [...ORDERS.map((order) => applyInOrder(order)), commit()]) {
      expect(cornersAt(result, 'K1', 1500)).toEqual(['K1-0', 'm', 'n', 'c', 'D-0']);
      expect(cornersAt(result, 'K2', 1500)).toEqual(['m', 'K2-1', 'D-3', 'g', 'n']);
      expectSound(result);
    }
    for (const order of ORDERS) {
      expect(cornersAt(applyInOrder(order), 'D', 1500)).toEqual(['D-0', 'c', 'g', 'D-3', 'D-4', 'D-5']);
    }
    // 確定するときは、動かした国の角 n も、動かした年から直轄領の境に入る（B198）。境の全部がつながる。
    const committed = commit();
    expect(cornersAt(committed, 'D', 1500)).toEqual(['D-0', 'c', 'n', 'g', 'D-3', 'D-4', 'D-5']);
    expect(cornersAt(committed, 'D', 1000)).not.toContain('n');
    expect(looseEdges(committed)).toEqual([]);
  });
});

describe('残す側が合わせて全部覆い続ける形を、種から作る（B679〜B681）', () => {
  // 横に並ぶ K0〜K3 が 0〜30 度・0〜10 度を隙間なく覆い、その間の境は、より新しい年の記録でも動く。1500 年に国ピー
  // （X とその北の直轄領 D）を南へ 40 度動かすと、X はどの年も K0〜K3 に合わせて覆われ、D の南の辺は K0〜K3 の北の辺に
  // 接する。
  const YEARS = [1000, 1500, 1600, 1700, 1800] as const;
  const caseOf = (seed: number) => {
    const next = rng(seed);
    const int = (n: number): number => Math.floor(next() * n);
    const count = 2 + int(3);
    const ids = Array.from({ length: count }, (_, i) => `K${String(i)}`);
    /** 境 i（左から 1 番目以降）の南と北の端の経度。両端の境は動かさない。 */
    const borders = Array.from({ length: count + 1 }, (_, i): [number, number] => [(30 * i) / count, (30 * i) / count]);
    const records = new Map(ids.map((id) => [id, [] as [number, Corner[]][]]));
    for (const year of YEARS) {
      if (year === 1500 || (year !== 1000 && next() < 0.4)) continue;
      const moved = borders.map((border, i): boolean => {
        if (i === 0 || i === count || next() < 0.4) return false;
        borders[i] = [border[0] + (int(5) - 2) * 0.5, border[1] + (int(5) - 2) * 0.5];
        return true;
      });
      ids.forEach((id, i) => {
        if (year !== 1000 && !moved[i] && !moved[i + 1]) return;
        const [west, east] = [borders[i]!, borders[i + 1]!];
        records.get(id)!.push([year, [
          [west[0], 0, `s${String(i)}`], [east[0], 0, `s${String(i + 1)}`],
          [east[1], 10, `n${String(i + 1)}`], [west[1], 10, `n${String(i)}`],
        ]]);
      });
    }
    const [west, east, south] = [0.75 + int(8) * 0.5, 29.25 - int(8) * 0.5, 1 + int(5)];
    const X: Corner[] = [[west, 40 + south], [east, 40 + south], [east, 50, 'g'], [west, 50, 'c']];
    const D: Corner[] = [[0, 50], [west, 50, 'c'], [east, 50, 'g'], [30, 50], [30, 60], [0, 60]];
    const root = rootOf(
      country('P'),
      ...ids.map((id) => faces(id, records.get(id)!)),
      faces('X', [[1000, X]], 'P'),
      faces('D', next() < 0.5 ? [[1000, D]] : [[1000, D], [1500, D]], 'P', true),
    );
    const shift = (id: string, [lon, lat, name]: Corner, i: number) => [name ?? `${id}-${String(i)}`, lon, lat - 40] as const;
    const edited = moveVertices(root, 'P', 1500, [...X.map((c, i) => shift('X', c, i)), ...D.map((c, i) => shift('D', c, i))], [...ids, 'D', 'X']);
    const pairs = edited.conflicts.map((c) => [String(c.a.featureId), String(c.b.featureId)].sort().join('/'));
    const shuffled = pairs.map((pair) => [next(), pair] as const).sort(([a], [b]) => a - b).map(([, pair]) => pair);
    return { ...edited, ids, orders: [pairs, [...pairs].reverse(), shuffled] };
  };
  const areaAt = (root: DomainRoot, id: string, year: number): GeoMultiPolygon => {
    const time = timePointYear(year);
    const feature = featuresAt(root, time).find((f) => String(f.id) === id);
    return feature?.kind === 'leaf' ? resolveLeafShape(feature.shape, verticesAt(root, time)) ?? [] : [];
  };

  /** `a` のうち `b` の外にある土地。 */
  const outside = (a: GeoMultiPolygon, b: GeoMultiPolygon): GeoMultiPolygon => {
    const cut = difference(a, b);
    if (!isOk(cut)) throw new Error('差を計算できない');
    return cut.result;
  };

  it('組の並ぶ順番によらず同じ記録になり、残した地物の土地は変わらず、存在を切った土地は残した地物が覆う', () => {
    let changing = 0;
    let released = 0;
    for (let seed = 1; seed <= 60; seed += 1) {
      const { conflicts, trialState, orders, ids, commit, applyInOrder } = caseOf(seed);
      if (conflicts.some((c) => (c.slices?.length ?? 0) > 1)) changing += 1;
      const results = orders.map((order) => applyInOrder(order));
      for (const result of results) expect(result, `種 ${String(seed)}`).toEqual(results[0]);
      const rowByRow = looseEdges(applyInOrder(orders[0]!, false));
      const committed = commit();
      expectSound(committed);
      for (const root of [results[0]!, committed]) {
        // 利用者が動かした D の辺に、残した地物の角が初めから乗っている組は残る。1 組ずつ削るときより増やさない。
        expect(rowByRow, `種 ${String(seed)}`).toEqual(expect.arrayContaining(looseEdges(root)));
        expect(startsOf(root, 'X'), `種 ${String(seed)}`).toEqual([1000]);
        for (const id of ids) expect(startsOf(root, id), `種 ${String(seed)} ${id}`).toEqual(startsOf(trialState, id));
        for (const year of YEARS.slice(1)) {
          expect(cornersAt(root, 'X', year)).toEqual([]);
          let left = areaAt(trialState, 'X', year);
          for (const id of ids) {
            for (const [a, b] of [[root, trialState], [trialState, root]] as const) {
              expect(outside(areaAt(a, id, year), areaAt(b, id, year)), `種 ${String(seed)} ${String(year)} 年 ${id}`).toEqual([]);
            }
            left = outside(left, areaAt(root, id, year));
          }
          expect(left, `種 ${String(seed)} ${String(year)} 年に X の土地が覆われない`).toEqual([]);
        }
      }
      if (cornersAt(committed, 'D', 1500).length < 6) released += 1;
    }
    // 区間の途中で残す側の形が変わるケースと、X だけが参照していた角を直轄領から外すケースの、どちらも
    // 試していること。
    expect(changing).toBeGreaterThan(20);
    expect(released).toBeGreaterThan(5);
  });
});
