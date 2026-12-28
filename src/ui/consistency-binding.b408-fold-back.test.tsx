// B408 のとげ落としにより、競合解決が終わらなくなるケース（先読み審査の範囲4・止める指摘2）。細長い
// 輪の先端を落とすと境が目盛り以下ずれて、解決の相手でない面との重なりが新しく生まれ、その解決で
// 元の重なりが戻って振動していた。材料C・E は審査の材料そのまま。同じ座標の角は共有頂点にし、競合は
// 新しい面を優先（材料Eの3件目は3枚目だけ先にある方を優先）して、8 回以内に確定することを確認する。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../domain/consistency/index';
import { createLeafFeature, type LeafFeature } from '../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { checkConsistency, INCONSISTENCY } from '../domain/persistence/consistency';
import type { FeatureHistory } from '../domain/persistence/serialize';
import { createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../domain/vertex';

import { createLiveAddBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { applyToEnd } from '../test-support/apply-to-end';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
type Pt = readonly [number, number];

interface Face {
  readonly feature: LeafFeature;
  readonly vertices: readonly Vertex[];
}

/** 同じ座標の角は同じ頂点 id（共有頂点）にするための置き場。材料ごとに作り直す。 */
function makeFaces() {
  const byCoord = new Map<string, Vertex>();
  const vertexAt = ([lon, lat]: Pt): Vertex => {
    const key = `${String(lon)},${String(lat)}`;
    let vertex = byCoord.get(key);
    if (vertex === undefined) {
      vertex = createVertex(asVertexId(`v${String(byCoord.size)}`), { lon, lat });
      byCoord.set(key, vertex);
    }
    return vertex;
  };
  return (id: string, pts: readonly Pt[]): Face => {
    const vertices = pts.map(vertexAt);
    return {
      feature: createLeafFeature(
        asFeatureId(id),
        createBasicAttributes(id, 1000, 9999),
        COLOR,
        createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
      ),
      vertices,
    };
  };
}

function history(id: string, f: Face): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: {
      entries: [
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${id}`), {
            features: [f.feature],
            vertices: createVertexStore(f.vertices),
          }),
          timePointYear(1000),
        ),
      ],
    },
  };
}

function project(histories: readonly FeatureHistory[]): DomainRoot {
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/** S0・S1 を 1000 年に置き、N0・N1・N2 を 1500 年に順に足す。競合は新しい面を優先。 */
function runMaterial(
  initial: readonly (readonly [string, readonly Pt[]])[],
  adds: readonly (readonly [string, readonly Pt[]])[],
  // 3枚目の追加だけ先にある方を優先する形（範囲4の確認で出た退行の材料）。
  lastAddKeepsExisting = false,
  allKeepExisting = false,
): DomainRoot {
  const face = makeFaces();
  let root = project(initial.map(([id, pts]) => history(id, face(id, pts))));
  const order = initial.map(([id]) => id);
  for (const [addIndex, [id, pts]] of adds.entries()) {
    order.push(id);
    const added = face(id, pts);
    const proposal = createEditProposal(asFeatureId(id), timePointYear(1500), {
      feature: added.feature,
      vertices: added.vertices,
      sharedCandidateIds: new Map(),
    });
    let n = 0;
    const binding = createLiveAddBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`new-v-${id}-${String((n += 1))}`),
      nextRingId: () => asRingId(`new-r-${id}-${String((n += 1))}`),
    });
    let result = binding.startProcess(proposal);
    // 再競合も同じ提案の確定口を使う。作り直すと、初回の選択を忘れて初回の行に戻る（B443）。
    const apply = applyToEnd(binding, proposal);
    for (let round = 0; round < 8 && result.status === PROCESS_STATUS.ConflictsPending; round += 1) {
      const resolutions = result.conflicts.map((c) => {
        const a = String(c.a.featureId);
        const b = String(c.b.featureId);
        const newer = order.indexOf(a) >= order.indexOf(b) ? a : b;
        const priority =
          allKeepExisting || (lastAddKeepsExisting && addIndex === adds.length - 1)
            ? newer === a
              ? b
              : a
            : newer;
        return {
          conflictId: c.id,
          priorityFeatureId: asFeatureId(priority),
          adjustFeatureId: asFeatureId(priority === a ? b : a),
        };
      });
      result = apply(resolutions);
    }
    expect(result.status, `${id} の追加`).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result));
    root = result.state;
  }
  return root;
}

describe('B408 とげ落としで競合解決が終わらなくならない（範囲4・止める指摘2）', () => {
  it('材料C: 3枚目の追加まで確定し、重なりが残らない', () => {
    const root = runMaterial(
      [
        ['S0', [[16, 18], [23, 18], [25, 39], [16, 39]]],
        ['S1', [[23, 18], [40, 18], [42, 39], [25, 39]]],
      ],
      [
        ['N0', [[23, 28], [17, 19], [25, 36]]],
        ['N1', [[23, 28], [17, 19], [22, 35]]],
        ['N2', [[17, 19], [25, 36], [36, 41]]],
      ],
    );
    const overlapKinds: ReadonlySet<string> = new Set([
      INCONSISTENCY.TerminalExclusion,
      INCONSISTENCY.AnchorSpatialOverlap,
    ]);
    const overlaps = checkConsistency(root, calendar).inconsistencies.filter((issue) =>
      overlapKinds.has(issue.kind),
    );
    expect(overlaps).toEqual([]);
  });

  it('材料E: 3枚目の追加まで確定し、重なりが残らない', () => {
    const root = runMaterial(
      [
        ['S0', [[18.6, 8.1], [20.7, 8.1], [20.6, 8.9], [20.6, 11.3], [18.5, 11.3]]],
        ['S1', [[20.7, 8.1], [25.1, 8.1], [25.8, 11.3], [20.6, 11.3], [20.6, 8.9]]],
      ],
      [
        ['N0', [[18.6, 7.7], [24.1, 8.9], [21.5, 8.7]]],
        ['N1', [[18.6, 7.7], [24.1, 8.9], [23.5, 9.2]]],
        ['N2', [[24.1, 8.9], [21.5, 8.7], [22, 11.9]]],
      ],
    );
    const overlapKinds: ReadonlySet<string> = new Set([
      INCONSISTENCY.TerminalExclusion,
      INCONSISTENCY.AnchorSpatialOverlap,
    ]);
    const overlaps = checkConsistency(root, calendar).inconsistencies.filter((issue) =>
      overlapKinds.has(issue.kind),
    );
    expect(overlaps).toEqual([]);
  });

  it('範囲8c: 辺を共有する2面へ三角を足し、新しい面を優先しても確定する', () => {
    // 先読み審査の範囲8c・止める指摘1。角の共有を見送ると、三角と2面・
    // 2面どうしの競合解決が繰り返し出て確定しない（上限8回で失敗する形）。
    const root = runMaterial(
      [
        ['S0', [[31, 5.6], [33.1, 5.6], [33.5, 11.2], [30.4, 11.2], [30.8, 7.4]]],
        ['S1', [[33.1, 5.6], [35.2, 5.6], [35.1, 6.2], [34.6, 10.8], [34.6, 11.2], [33.5, 11.2]]],
      ],
      [['N', [[35.4, 10.8], [35.9, 9.1], [30.4, 5.3]]]],
    );
    const overlapKinds: ReadonlySet<string> = new Set([
      INCONSISTENCY.TerminalExclusion,
      INCONSISTENCY.AnchorSpatialOverlap,
    ]);
    const overlaps = checkConsistency(root, calendar).inconsistencies.filter((issue) =>
      overlapKinds.has(issue.kind),
    );
    expect(overlaps).toEqual([]);
  });

  it('材料E: 3枚目だけ先にある方を優先しても確定する', () => {
    const root = runMaterial(
      [
        ['S0', [[18.6, 8.1], [20.7, 8.1], [20.6, 8.9], [20.6, 11.3], [18.5, 11.3]]],
        ['S1', [[20.7, 8.1], [25.1, 8.1], [25.8, 11.3], [20.6, 11.3], [20.6, 8.9]]],
      ],
      [
        ['N0', [[18.6, 7.7], [24.1, 8.9], [21.5, 8.7]]],
        ['N1', [[18.6, 7.7], [24.1, 8.9], [23.5, 9.2]]],
        ['N2', [[24.1, 8.9], [21.5, 8.7], [22, 11.9]]],
      ],
      true,
    );
    const overlapKinds: ReadonlySet<string> = new Set([
      INCONSISTENCY.TerminalExclusion,
      INCONSISTENCY.AnchorSpatialOverlap,
    ]);
    const overlaps = checkConsistency(root, calendar).inconsistencies.filter((issue) =>
      overlapKinds.has(issue.kind),
    );
    expect(overlaps).toEqual([]);
  });
});

// B443 の報告材料全体。順番どおりに置き、先にある面をすべて優先する。
it('B443: 材料Cで先にある方を選び続けても重なりが残らない', () => {
  const root = runMaterial([
    ['S0', [[16, 18], [23, 18], [25, 39], [16, 39]]],
    ['S1', [[23, 18], [40, 18], [42, 39], [25, 39]]],
  ], [
    ['N0', [[23, 28], [17, 19], [25, 36]]],
    ['N1', [[23, 28], [17, 19], [22, 35]]],
    ['N2', [[17, 19], [25, 36], [36, 41]]],
  ], false, true);
  expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
});

// 材料 C から N1 を除き、S0・S1 の外側の角を 1 つずつ除いて 4 枚すべてを三角形にした形。N0 は新しい方、N2 は古い
// 方を残す。N2 を削った切り口は、N0 と共有する辺の途中にできる（切り口は N0 にも入る。B440）。
it('B443: 最小の四つの三角形で、先にある方を残しても重なりが残らない', () => {
  const root = runMaterial([
    ['S0', [[16, 18], [23, 18], [25, 39]]],
    ['S1', [[23, 18], [42, 39], [25, 39]]],
  ], [
    ['N0', [[23, 28], [17, 19], [25, 36]]],
    ['N2', [[17, 19], [25, 36], [36, 41]]],
  ], true);
  expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
});

// 競合解決の回をまたいで解決方針を蓄積する（B443）。次の回に送るのは、未回答の行の方針だけである。
// 確定処理が前の回の方針を保持し忘れると、回答済みの行が未解決に戻り、2 種類の一覧が交互に
// 表示されて確定しない。N2 の 1 回目は 1 行だけ回答し、残りの行を 2 回目に回答する。
it('B443: 進み具合を返す本番の口でも、後の回の方針をそれまでの方針に足して一つの確定で閉じる', async () => {
  const face = makeFaces();
  let root = project([
    history('S0', face('S0', [[16, 18], [23, 18], [25, 39]])),
    history('S1', face('S1', [[23, 18], [42, 39], [25, 39]])),
  ]);
  const order = ['S0', 'S1', 'N0', 'N2'];
  for (const id of ['N0', 'N2'] as const) {
    const added = face(id, id === 'N0' ? [[23, 28], [17, 19], [25, 36]] : [[17, 19], [25, 36], [36, 41]]);
    const proposal = createEditProposal(asFeatureId(id), timePointYear(1500), {
      feature: added.feature, vertices: added.vertices, sharedCandidateIds: new Map(),
    });
    let n = 0;
    const binding = createLiveAddBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`new-v-${id}-${String(++n)}`),
      nextRingId: () => asRingId(`new-r-${id}-${String(++n)}`),
    });
    let result = binding.startProcess(proposal);
    const resolve = binding.applyResolutionsWithProgressFor(proposal);
    const asked: string[][] = [];
    for (let round = 0; round < 8 && result.status === PROCESS_STATUS.ConflictsPending; round += 1) {
      const unresolvedIds = result.unresolvedConflictIds;
      const unresolved = result.conflicts.filter((c) => unresolvedIds.includes(c.id));
      asked.push(unresolved.map((c) => c.id));
      const answering = id === 'N2' && round === 0 ? unresolved.slice(0, 1) : unresolved;
      const choices = answering.map((c) => {
        const previous = order.indexOf(c.a.featureId) < order.indexOf(c.b.featureId) ? c.a : c.b;
        const newer = previous === c.a ? c.b : c.a;
        const [keep, trim] = id === 'N0' ? [newer, previous] : [previous, newer];
        return { conflictId: c.id, priorityFeatureId: keep.featureId, adjustFeatureId: trim.featureId };
      });
      // 途中の状態は確定しない。最終結果が返るまで編集前の根はそのまま。
      const before = root;
      result = await new Promise<ProcessResult<DomainRoot>>((done, fail) =>
        resolve(choices, {
          isCurrent: () => root === before,
          onProgress: () => { expect(root).toBe(before); },
          onFinished: (value) => value === undefined ? fail(new Error('stale')) : done(value),
        }),
      );
    }
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (id === 'N2') {
      expect(asked).toHaveLength(2);
      expect(asked[0]).toHaveLength(3);
      expect(asked[0]![0]).toBe('N0__N2');
      // 2 回目に出るのは、1 回目に答えなかった行だけ。
      expect(asked[1]).toEqual(asked[0]!.slice(1));
    }
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    root = result.state;
  }
  expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
});
