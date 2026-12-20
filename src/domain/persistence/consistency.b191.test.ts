// B191 の形（上位領域 P の記録が途切れて再び現れ、下位領域 C は所属を外していない 1 本の錨で P を指す）を、
// 読み込みの検査と保存の前の検査に掛ける。材料は `hierarchy/fixtures-b191.ts`。
//
// 段階 B191-2 で緩めるのは「その年に存在しない上位領域を指す」の 1 つだけ。ほかの検査（どの年にも存在しない
// 上位領域・所属の輪・上位領域が戻る年の下位領域の一覧の食い違い・どの年にも下位領域の無い集約地物・点情報と線情報の
// 上位領域・上位領域がその年は末端地物である形）が一緒に緩まないことを、ここで固定する。どの材料も、全部の
// 地物が自分の歴史の錨を持つ形で書く。上位領域が存在しない年の直轄領は、問 2 の段 Q2-3 から、その年に存在しない
// だけと読む（`consistency.q2-3.test.ts`）。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { shareCorners } from '../deletion/fixtures';
import {
  createAggregateFeature,
  createLeafFeature,
  createPointFeature,
  type Feature,
  type OptionalCommonFields,
} from '../feature';
import { b191Root } from '../hierarchy/fixtures-b191';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { checkConsistency, NEVER_EXISTS_DETAIL, type Inconsistency } from './consistency';
import { REPAIR_OPTION, repairOptionsFor, repairOptionsInContext } from './repair';
import { repairAndRecheck } from './fixtures-repair';
import { checkBeforeSave, PRE_SAVE_PROBLEM } from './pre-save';
import type { DomainProject, FeatureHistory } from './serialize';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

/** 報告を「種類:細目@年:地物」の文字列にする（並びは報告の順のまま）。 */
function issues(project: DomainProject): string[] {
  return checkConsistency(project, calendar).inconsistencies.map(
    (i) => `${i.kind}:${i.detail ?? ''}@${i.atTime === undefined ? '' : String(i.atTime.year)}:${i.featureIds.map(String).join(',')}`,
  );
}

/**
 * 左下 (x, y)・一辺 10 の四角の面と、その頂点。頂点の id は地物の id を頭に付ける。`shareWith` の四角と同じ座標の角は
 * その頂点を使う（隣と共有頂点でつなぐ）。
 */
function square(
  id: string,
  x: number,
  y: number,
  optional: OptionalCommonFields = {},
  shareWith: readonly { readonly vertices: readonly Vertex[] }[] = [],
): { feature: Feature; vertices: Vertex[] } {
  const vertices = shareCorners(
    [
      createVertex(asVertexId(`${id}0`), { lon: x, lat: y }),
      createVertex(asVertexId(`${id}1`), { lon: x + 10, lat: y }),
      createVertex(asVertexId(`${id}2`), { lon: x + 10, lat: y + 10 }),
      createVertex(asVertexId(`${id}3`), { lon: x, lat: y + 10 }),
    ],
    shareWith,
  );
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 1000, 1000),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    optional,
  );
  return { feature, vertices };
}

function aggregate(id: string, childIds: readonly string[], optional: OptionalCommonFields = {}): Feature {
  return createAggregateFeature(asFeatureId(id), createBasicAttributes(id, 1000, 1000), COLOR, childIds.map(asFeatureId), optional);
}

/** 自分の歴史の錨。`spans` は［始まり, 終わり］の組で、錨ごとに中身を変えられる。 */
function history(owner: string, spans: readonly (readonly [number, number | null, Feature, readonly Vertex[]])[]): FeatureHistory {
  return {
    featureId: asFeatureId(owner),
    series: {
      entries: spans.map(([start, end, feature, vertices]) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${owner}-${String(start)}`), { features: [feature], vertices: createVertexStore(vertices) }),
          timePointYear(start),
          end === null ? null : timePointYear(end),
        ),
      ),
    },
  };
}

function project(histories: readonly FeatureHistory[]): DomainProject {
  const root = b191Root();
  return { ...root, histories };
}

const P: FeatureId = asFeatureId('P');

describe('B191 の形の材料を読み込みの検査に掛ける', () => {
  it('何も言わない（上位領域が存在しない 1550 年の C は最上位と読む。材料はほかの食い違いを持たない）', () => {
    expect(issues(b191Root())).toEqual([]);
  });

  it('保存の前の検査も、止めも聞きもしない', () => {
    expect(checkBeforeSave(b191Root(), calendar)).toEqual([]);
  });
});

describe('「その年に存在しない上位領域」を緩めても、ほかの検査は言い続ける（B191-2）', () => {
  it('どの年にも存在しない上位領域を指す: 読み込みは dangling-parent、保存の前は止める', () => {
    const c = square('C', 0, 0, { parentId: asFeatureId('X') });
    const p = project([history('C', [[1100, null, c.feature, c.vertices]])]);
    expect(issues(p)).toEqual(['tree-topology:dangling-parent@1100:C']);
    expect(checkBeforeSave(p, calendar).map((q) => q.kind)).toEqual([PRE_SAVE_PROBLEM.DanglingParent]);
  });

  it('所属の輪', () => {
    const a = square('A', 0, 0, { parentId: asFeatureId('B') });
    const b = square('B', 20, 0, { parentId: asFeatureId('A') });
    const p = project([history('A', [[1100, null, a.feature, a.vertices]]), history('B', [[1100, null, b.feature, b.vertices]])]);
    expect(issues(p)).toContain('tree-topology:cycle@1100:A,B');
  });

  it('上位領域が戻る年に、下位領域の一覧が実際の所属と食い違う', () => {
    const c = square('C', 0, 0, { parentId: P });
    const p = project([
      history('P', [
        [1100, 1500, aggregate('P', ['C']), []],
        [1600, null, aggregate('P', []), []],
      ]),
      history('C', [[1100, null, c.feature, c.vertices]]),
    ]);
    expect(issues(p)).toContain('tree-topology:child-parent-mismatch@1600:P,C');
  });

  it('どの年にも下位領域の無い集約地物', () => {
    const p = project([history('P', [[1100, null, aggregate('P', []), []]])]);
    expect(issues(p)).toContain(`shape-preservation:${NEVER_EXISTS_DETAIL.Aggregate}@:P`);
  });

  it('点情報を上位領域にしている', () => {
    const v = createVertex(asVertexId('pt'), { lon: 50, lat: 50 });
    const point = createPointFeature(asFeatureId('L'), createBasicAttributes('L', 1000, 1000), COLOR, v.id);
    const c = square('C', 0, 0, { parentId: asFeatureId('L') });
    const p = project([history('L', [[1100, null, point, [v]]]), history('C', [[1100, null, c.feature, c.vertices]])]);
    expect(issues(p)).toContain('tree-topology:point-line-parent@1100:C');
  });

  it('上位領域がその年は末端地物（B252・B253 の形。計画の D2: 上位領域が存在する年は、その下位領域と読む）', () => {
    const parent = square('P', 0, 0);
    const c = square('C', 2, 2, { parentId: P });
    const p = project([
      history('P', [[1100, null, parent.feature, parent.vertices]]),
      history('C', [[1100, null, c.feature, c.vertices]]),
    ]);
    expect(issues(p)).toContain('shape-preservation:leaf-with-children@1100:P');
  });
});

/** 報告の中から、細目が `detail` の行を 1 つ取る。 */
function rowOf(root: DomainProject, detail: string): Inconsistency {
  const row = checkConsistency(root, calendar).inconsistencies.find((i) => i.detail === detail);
  if (row === undefined) throw new Error(`行が無い: ${detail}`);
  return row;
}

describe('読み込みの修復（B191-2）', () => {
  it('どの年にも存在しない上位領域の行: 選択肢は「全部の年で最上位」と「除外」（区間の修復は意味が無いので出さない）', () => {
    const c = square('C', 0, 0, { parentId: asFeatureId('X') });
    const root = project([history('C', [[1100, null, c.feature, c.vertices]])]);
    const row = rowOf(root, 'dangling-parent');
    expect(repairOptionsFor(row).map((o) => o.id)).toEqual([REPAIR_OPTION.DetachToTopLevel, REPAIR_OPTION.DropTopologyFeature]);
    const done = repairAndRecheck(root, row, REPAIR_OPTION.DetachToTopLevel, calendar);
    expect(done.resolved).toBe(true);
    expect(done.remaining.inconsistencies).toEqual([]);
  });

  it('どの年にも下位領域の無い集約地物の行: 集約地物の記録が無い年にだけ指す地物は下位領域と数えず、除外の方法を出さない', () => {
    // Q の記録は [1000, 1100) だけで、下位領域の一覧は空。C は Q の記録が無い 1200 年から Q を指す（その年は最上位）。
    const c = square('C', 0, 0, { parentId: asFeatureId('Q') });
    const root = project([
      history('Q', [[1000, 1100, aggregate('Q', []), []]]),
      history('C', [[1200, null, c.feature, c.vertices]]),
    ]);
    const row = rowOf(root, NEVER_EXISTS_DETAIL.Aggregate);
    expect(row.featureIds).toEqual([asFeatureId('Q')]);
    expect(repairOptionsInContext(row, root, calendar).options.map((o) => o.id)).toEqual([REPAIR_OPTION.KeepEmptyAggregate]);
  });
});
