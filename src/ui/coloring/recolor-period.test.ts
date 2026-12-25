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
import { DEFAULT_BASE_COLORS, deriveSelectedColor } from '../../domain/coloring';
import { createAggregateFeature, createLeafFeature, type Feature } from '../../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import type { DomainProject, FeatureHistory } from '../../domain/persistence/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';

import { featureByIdAt } from '../live-lookup';
import { maybeComposeAutoRecolor } from './recolor-binding';

const [BLUE, ORANGE, GREEN, RED, PURPLE, YELLOW] = DEFAULT_BASE_COLORS as readonly [string, string, string, string, string, string];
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
      asFeatureId('P'), createBasicAttributes('P', 0, 0), createColorInfo(false, RED, RED, '#0d0d0d'), [asFeatureId('N')],
    );
    const child = hist([300, null, leaf('N', EAST_RING, BLUE, true, 'P')]);
    const inCountry = project([hist([300, null, country]), child]);
    expect(fill(add(inCountry, 200, hist([200, null, leaf('X', X_RING, BLUE)])).after, 'X', 400)).toBe(BLUE);
    // P の記録が 600 年からなら、300〜600 年の N は最上位として X と隣り合う。
    const lateCountry = project([hist([600, null, country]), child]);
    expect(fill(add(lateCountry, 200, hist([200, null, leaf('X', X_RING, BLUE)])).after, 'X', 400)).toBe(ORANGE);
  });
});

describe('パレットの色で避けきれない密な形', () => {
  // X（200 年〜）の東に、年を分けて 7 つの面が入れ替わる。200 年の隣は青。
  const neighbours = (greenEnd: number | null): FeatureHistory[] => [
    hist([100, 250, leaf('H', EAST_RING, BLUE)]),
    hist([250, 300, leaf('N0', EAST_RING, BLUE)]),
    hist([300, 400, leaf('N1', EAST_RING, ORANGE)]),
    hist([400, 450, leaf('N2', EAST_RING, GREEN)]),
    hist([450, 700, leaf('N3', EAST_RING, RED)]),
    hist([700, 900, leaf('N4', EAST_RING, PURPLE)]),
    hist([900, 1100, leaf('N5', EAST_RING, YELLOW)]),
    hist([1100, greenEnd, leaf('N6', EAST_RING, GREEN)]),
  ];
  const x = hist([200, null, leaf('X', X_RING, BLUE)]);

  it('確定した年の隣の色は必ず避け、残りは同じ色で並ぶ年数が最も少ない色を選ぶ。派生色は増やさない', () => {
    // 緑の隣は 400〜450 年と 1100〜1120 年の 70 年。オレンジは 100 年、ほかは 200 年以上。
    const { after } = add(project(neighbours(1120)), 200, x);
    expect(fill(after, 'X', 200)).toBe(GREEN);
  });

  it('終わりの無い期間で同じ色の隣が居る色は、年数の決まった色より後に回す', () => {
    const { after } = add(project(neighbours(null)), 200, x);
    expect(fill(after, 'X', 200)).toBe(ORANGE);
  });

  it('同じ入力なら同じ色。元に戻すと確定の前の記録に戻る', () => {
    const root = project(neighbours(1120));
    const first = add(root, 200, x);
    const second = add(root, 200, x);
    expect(second.after).toEqual(first.after);
    expect(first.command.undo(first.after).state).toBe(root);
    expect(DEFAULT_BASE_COLORS).toContain(fill(first.after, 'X', 200));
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
