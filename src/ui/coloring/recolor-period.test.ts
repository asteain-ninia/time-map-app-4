// 自動配色の色は、その色が効く期間（色を書く年の歴史の錨から、その地物の次の歴史の錨まで）に隣り合う面の色も避けて選ぶ
// （FR-101。`docs/技術方針.md` §6.9）。確定の入口と同じ `maybeComposeAutoRecolor` に、根を入れ替える命令を通して確かめる。
//
//   npx vitest run src/ui/coloring/recolor-period.test.ts

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createStateSwapCommand, defineCommandKind } from '../../domain/command/command';
import { createCommandResult } from '../../domain/command/result';
import { DEFAULT_BASE_COLORS, DEFAULT_PALETTE, colorAtIndex, deriveSelectedColor } from '../../domain/coloring';
import { createEditProposal } from '../../domain/consistency/types';
import { applyAddProposal } from '../../domain/editing/apply-add-proposal';
import { createAggregateFeature, createLeafFeature, type Feature } from '../../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import type { DomainProject, FeatureHistory } from '../../domain/persistence/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';

import { featureByIdAt } from '../live-lookup';
import { maybeComposeAutoRecolor } from './recolor-binding';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const [BLUE, ORANGE, , RED] = DEFAULT_BASE_COLORS as readonly [string, string, string, string];
const MANUAL = '#123456';

/** 角の頂点の番号。同じ番号を引く面どうしが隣り合う。 */
const X_RING = ['a', 'b', 'c', 'd'];
/** X の東の辺（b・c）を共有する隣の形。 */
const EAST_RING = ['b', 'e', 'f', 'c'];
const APART_RING = ['p', 'q', 'r', 's'];

function leaf(id: string, ring: readonly string[], fill: string, auto = true, parent?: string): Feature {
  return createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 0),
    createColorInfo(auto, fill, deriveSelectedColor(fill), '#0d0d0d'),
    createShape([createTerritoryRing(asRingId(`r-${id}`), ring.map((v) => asVertexId(v)))]),
    parent === undefined ? {} : { parentId: asFeatureId(parent) },
  );
}

type Span = readonly [start: number, end: number | null, feature: Feature];
function hist(...spans: readonly Span[]): FeatureHistory {
  const id = spans[0]![2].id;
  return {
    featureId: id,
    series: {
      entries: spans.map(([start, end, feature]) => {
        const ring = feature.kind === 'leaf' ? feature.shape.rings.flatMap((r) => r.vertexIds) : [];
        const vertices = createVertexStore(ring.map((v, i) => createVertex(v, { lon: i, lat: 0 })));
        return createAnchorEntry(
          createAnchor(asAnchorId(`${id}@${String(start)}`), createAnchorSnapshot([feature], vertices)),
          timePointYear(start),
          end === null ? null : timePointYear(end),
        );
      }),
    },
  };
}

function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/** `root` に `added` の歴史を追加する確定を、`at` 年の自動配色まで通す。 */
function add(root: DomainProject, at: number, ...added: readonly FeatureHistory[]) {
  const next: DomainProject = { ...root, histories: [...root.histories, ...added] };
  const swap = createStateSwapCommand(defineCommandKind('test-add'), 'add', root, next, createCommandResult({ survived: [] }));
  const command = maybeComposeAutoRecolor(swap, root, timePointYear(at));
  return { command, after: command.execute(root).state };
}

const fill = (root: DomainProject, id: string, year: number): string | undefined =>
  featureByIdAt(root, timePointYear(year), asFeatureId(id))?.color.fillColor;
const starts = (root: DomainProject, id: string): readonly number[] =>
  root.histories.find((h) => h.featureId === asFeatureId(id))!.series.entries.map((e) => e.start.year);

describe('色が効く期間に隣り合う面の色も避ける', () => {
  it('追加した面は、より新しい年から隣り合う面の色も避ける。隣の面は変わらない', () => {
    const root = project([hist([300, null, leaf('N', EAST_RING, BLUE)])]);
    const { command, after } = add(root, 200, hist([200, null, leaf('X', X_RING, BLUE)]));
    expect([fill(after, 'X', 200), fill(after, 'X', 400)]).toEqual([ORANGE, ORANGE]);
    expect([starts(after, 'X'), starts(after, 'N'), fill(after, 'N', 400)]).toEqual([[200], [300], BLUE]);
    expect(command.undo(after).state).toBe(root);
    expect(command.redo(root).state).toBe(after);
  });

  it('次の歴史の錨より新しい年の隣は数えない（その歴史の錨の色は、その歴史の錨が持つ）', () => {
    const root = project([hist([500, null, leaf('N', EAST_RING, BLUE)])]);
    const x = hist([200, 400, leaf('X', X_RING, BLUE)], [400, null, leaf('X', X_RING, MANUAL, false)]);
    const { after } = add(root, 200, x);
    expect([fill(after, 'X', 200), fill(after, 'X', 600)]).toEqual([BLUE, MANUAL]);
  });

  it('手動の色の隣も、途中から始まるものまで避ける', () => {
    const root = project([hist([300, null, leaf('N', EAST_RING, BLUE, false)])]);
    const { after } = add(root, 200, hist([200, null, leaf('X', X_RING, BLUE)]));
    expect([fill(after, 'X', 200), fill(after, 'N', 400)]).toEqual([ORANGE, BLUE]);
  });

  it('別の階層の面（上位領域が違う面）は、途中から始まっても避けない。上位領域が存在しない期間は同じ階層として避ける', () => {
    const country = createAggregateFeature(
      asFeatureId('P'), createBasicAttributes('P', 0, 0), createColorInfo(false, RED, RED, '#0d0d0d'),
    );
    const child = hist([300, null, leaf('N', EAST_RING, BLUE, true, 'P')]);
    const inCountry = project([hist([300, null, country]), child]);
    expect(fill(add(inCountry, 200, hist([200, null, leaf('X', X_RING, BLUE)])).after, 'X', 400)).toBe(BLUE);
    // P の記録が 600 年からなら、300〜600 年の N は最上位として X と隣り合う。
    const lateCountry = project([hist([600, null, country]), child]);
    expect(fill(add(lateCountry, 200, hist([200, null, leaf('X', X_RING, BLUE)])).after, 'X', 400)).toBe(ORANGE);
  });
});

describe('基準色で避けきれない密な形', () => {
  /** パレットの番号 `i` の色（6 番からは派生色）。 */
  const colorAt = (i: number): string => colorAtIndex(DEFAULT_PALETTE, i);
  const x = hist([200, null, leaf('X', X_RING, BLUE)]);
  // X（200 年〜）の東に、年を分けて面が入れ替わる。200 年の隣は青。
  const AT_COMMIT = hist([100, 250, leaf('H', EAST_RING, BLUE)]);
  /** 300 年から 100 年おきに、番号 `0..count-1` の色の隣が `years(i)` 年ずつ居る。 */
  const successive = (count: number, years: (i: number) => number): FeatureHistory[] =>
    Array.from({ length: count }, (_, i) =>
      hist([300 + 100 * i, 300 + 100 * i + years(i), leaf(`N${String(i)}`, EAST_RING, colorAt(i))]));

  it('基準色が全部ふさがっていれば、1 段先の派生色で避ける', () => {
    const { after } = add(project([AT_COMMIT, ...successive(6, () => 80)]), 200, x);
    expect(fill(after, 'X', 200)).toBe(colorAt(6));
    expect(DEFAULT_BASE_COLORS).not.toContain(colorAt(6));
  });

  it('1 段先の派生色までふさがっていれば、確定した年の隣の色を避け、同じ色で並ぶ年数が最も少ない色を選ぶ。2 段先の派生色は使わない', () => {
    // 番号 8 の色の隣だけ 30 年、ほかは 80 年。
    const { after } = add(project([AT_COMMIT, ...successive(12, (i) => (i === 8 ? 30 : 80))]), 200, x);
    expect(fill(after, 'X', 200)).toBe(colorAt(8));
    // 青は確定した年の隣の色なので、年数が最も少なくても選ばない。
    const blueShortest = add(project([AT_COMMIT, ...successive(12, (i) => (i === 0 ? 1 : i === 8 ? 30 : 80))]), 200, x).after;
    expect(fill(blueShortest, 'X', 200)).toBe(colorAt(8));
  });

  it('終わりの無い期間で同じ色の隣が居る色は、年数の決まった色より後に回す', () => {
    const forever = hist([2000, null, leaf('F', EAST_RING, colorAt(8))]);
    const { after } = add(project([AT_COMMIT, ...successive(12, (i) => (i === 8 ? 30 : i === 3 ? 50 : 80)), forever]), 200, x);
    expect(fill(after, 'X', 200)).toBe(colorAt(3));
  });

  it('同じ入力なら同じ色。元に戻すと確定の前の記録に戻る', () => {
    const root = project([AT_COMMIT, ...successive(12, (i) => (i === 8 ? 30 : 80))]);
    const first = add(root, 200, x);
    const second = add(root, 200, x);
    expect(second.after).toEqual(first.after);
    expect(first.command.undo(first.after).state).toBe(root);
  });
});

describe('その確定で作成された地物の、より新しい年の歴史の錨', () => {
  it('同じ色の歴史の錨には同じ色を書き、その歴史の錨の年から隣り合う面の色も避ける', () => {
    const root = project([hist([0, null, leaf('N', EAST_RING, BLUE)])]);
    // X は 500 年に形が変わり、そこから N と隣り合う。
    const x = hist([200, 500, leaf('X', APART_RING, BLUE)], [500, null, leaf('X', X_RING, BLUE)]);
    const { command, after } = add(root, 200, x);
    expect([starts(after, 'X'), fill(after, 'X', 300), fill(after, 'X', 600)]).toEqual([[200, 500], ORANGE, ORANGE]);
    expect([starts(after, 'N'), fill(after, 'N', 600)]).toEqual([[0], BLUE]);
    expect(command.undo(after).state).toBe(root);
  });

  it('分割で作成された地物が 1500 年にも歴史の錨を持つ形: 1000 年に決まった色を 1500 年の歴史の錨も持ち、元の地物の色は変わらない', () => {
    // 元の地物 P は 1500 年に歴史の錨を持つ。1000 年の分割で P の東が新しい地物 Q になり、Q も 1500 年に歴史の錨を持つ
    // （分割が確定した後の記録の形を、そのまま組む）。Q は P の色を写して作成される。
    const before = project([hist([1000, 1500, leaf('P', [...X_RING, 'e', 'f'], BLUE)], [1500, null, leaf('P', [...X_RING, 'e', 'f'], BLUE)])]);
    const p = hist([1000, 1500, leaf('P', X_RING, BLUE)], [1500, null, leaf('P', X_RING, BLUE)]);
    const q = hist([1000, 1500, leaf('Q', EAST_RING, BLUE)], [1500, null, leaf('Q', EAST_RING, BLUE)]);
    const after: DomainProject = { ...before, histories: [p, q] };
    const swap = createStateSwapCommand(defineCommandKind('test-split'), 'split', before, after, createCommandResult({ survived: [] }));
    const command = maybeComposeAutoRecolor(swap, before, timePointYear(1000));
    const state = command.execute(before).state;
    expect([starts(state, 'Q'), fill(state, 'Q', 1000), fill(state, 'Q', 1500)]).toEqual([[1000, 1500], ORANGE, ORANGE]);
    expect([starts(state, 'P'), fill(state, 'P', 1000), fill(state, 'P', 1500)]).toEqual([[1000, 1500], BLUE, BLUE]);
    expect(command.undo(state).state).toBe(before);
  });

  it('追加の確定が、吸着先の動く年に新しい地物の歴史の錨を割った形（B154）でも、その歴史の錨は追加した年に決まった色を持つ', () => {
    // K は 3000 年に角 k1 を動かす。2000 年に、k1 へ吸着した O を追加すると、O は 3000 年にも歴史の錨を持つ。
    const ring = (id: string, corners: readonly (readonly [string, number, number])[]) => ({
      feature: createLeafFeature(
        asFeatureId(id), createBasicAttributes(id, 0, 0), createColorInfo(true, BLUE, deriveSelectedColor(BLUE), '#0d0d0d'),
        createShape([createTerritoryRing(asRingId(`r-${id}`), corners.map(([v]) => asVertexId(v)))]),
      ),
      vertices: corners.map(([v, lon, lat]) => createVertex(asVertexId(v), { lon, lat })),
    });
    const k = ring('K', [['k0', 0, 10], ['k1', 10, 10], ['k2', 10, 0], ['k3', 0, 0]]);
    const moved = ring('K', [['k0', 0, 10], ['k1', 8, 8], ['k2', 10, 0], ['k3', 0, 0]]);
    const o = ring('O', [['k1', 10, 10], ['o1', 20, 10], ['o2', 20, 20], ['o3', 10, 20]]);
    const entry = (name: string, start: number, end: number | null, piece: typeof k) =>
      createAnchorEntry(
        createAnchor(asAnchorId(name), createAnchorSnapshot([piece.feature], createVertexStore(piece.vertices))),
        timePointYear(start), end === null ? null : timePointYear(end),
      );
    const before = project([{ featureId: k.feature.id, series: { entries: [entry('K@0', 0, 3000, k), entry('K@3000', 3000, null, moved)] } }]);
    const added = applyAddProposal(
      before,
      createEditProposal(o.feature.id, timePointYear(2000), { feature: o.feature, vertices: o.vertices, sharedCandidateIds: new Map() }),
      getCalendar('gregorian'),
    );
    expect(starts(added, 'O')).toEqual([2000, 3000]);
    const swap = createStateSwapCommand(defineCommandKind('test-add'), 'add', before, added, createCommandResult({ survived: [] }));
    const state = maybeComposeAutoRecolor(swap, before, timePointYear(2000)).execute(before).state;
    expect([starts(state, 'O'), fill(state, 'O', 2000), fill(state, 'O', 3500)]).toEqual([[2000, 3000], ORANGE, ORANGE]);
    expect([starts(state, 'K'), fill(state, 'K', 2000), fill(state, 'K', 3500)]).toEqual([[0, 3000], BLUE, BLUE]);
  });

  it('違う色を持つより新しい年の歴史の錨は変えない', () => {
    const root = project([hist([0, null, leaf('N', EAST_RING, BLUE)])]);
    const x = hist([200, 500, leaf('X', APART_RING, BLUE)], [500, null, leaf('X', X_RING, MANUAL, false)]);
    const { after } = add(root, 200, x);
    expect([fill(after, 'X', 300), fill(after, 'X', 600)]).toEqual([BLUE, MANUAL]);
  });
});

describe('関係のない地物の色は変わらない', () => {
  it('より新しい年に同じ色の隣が居るだけの、触っていない地物は塗り直さない', () => {
    // A と B は 500 年から同じ色で並ぶ。200 年に離れた所へ Z を追加しても、A・B の色も歴史の錨も変わらない。
    const root = project([hist([0, null, leaf('A', X_RING, BLUE)]), hist([500, null, leaf('B', EAST_RING, BLUE)])]);
    const { after } = add(root, 200, hist([200, null, leaf('Z', APART_RING, BLUE)]));
    expect([starts(after, 'A'), fill(after, 'A', 200), fill(after, 'A', 600)]).toEqual([[0], BLUE, BLUE]);
    expect([starts(after, 'B'), fill(after, 'B', 600)]).toEqual([[500], BLUE]);
  });
});
