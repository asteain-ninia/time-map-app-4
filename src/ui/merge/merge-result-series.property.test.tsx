// 性質テスト: 合体（結合）の結果地物の、合体した年より新しい年の歴史の錨（`domain/merge/result-series.ts`）。
//
// 形: 四角を 2 段 × 3 列に並べ（上の段 A・B・C、下の段 P・Q・R。隣と角を共有する。B は無作為に、A・C とは共有せず下の Q とだけ
// 共有する別の番号の角を持つ）、離れた所に Z を置く。どれかの地物に時間的飛び地を入れ、無作為な年に、角の移動・辺に頂点を足す・
// この年で終了する・所属変更（別の地物を下位領域に入れる）の本物の確定を重ねてから、無作為な年に 2 つか 3 つを
// 画面と同じ束ねで合体する。主体の、合体した年より新しい年には、次の形を混ぜる。
// - 終わる主体と、終わった後に時間的飛び地を挟んで戻る主体。
// - 離れていた B が A の角と同じ点まで動いて、別々の番号の角が初めて重なる（より新しい年の番号の付け替え）。
// - A が直轄領の無い集約地物になり、その下位領域 K が居ない間がある（ほかの主体は先に終わる。結果地物に土地の無い区間）。
//
// 確かめる性質（どの時点でも）:
// 1. 結果地物の土地は、確定の前の記録でその時点に続いている主体の土地を合わせたものに等しい（続いている主体が無ければ居ない）。
//    時間的飛び地の後に戻った主体の土地は入らない。
// 2. 主体と同じ番号の角を引いていた地物は、確定の後、結果地物の側と同じ番号を引く。
// 3. 主体・結果地物と、番号の付け替えを受けた地物のほかは、記録が 1 つも変わらない。付け替えを受けた地物も形は変わらない。
// 4. 重なりが生まれない（競合解決に入らず確定し、データ整合性チェックが新しく何も言わない）。
//
//   npx vitest run src/ui/merge/merge-result-series.property.test.tsx

import { fcSeed } from '../../test-setup';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { PROCESS_STATUS } from '../../domain/consistency/index';
import { createAggregateFeature, isDirectDomainLeaf, referencedVertexIds, type Feature, type LeafFeature } from '../../domain/feature';
import { asFeatureId } from '../../domain/ids';
import { mergeTargetReturns } from '../../domain/merge/result-period';
import { previewMergeResultSeries } from '../../domain/merge/result-series';
import type { GeoMultiPolygon } from '../../domain/geometry/types';
import { buildForest, leafDescendantIds } from '../../domain/hierarchy/forest';
import { resolveLeafShape } from '../../domain/hierarchy/resolve-shape';
import type { DomainProject } from '../../domain/persistence/index';
import { effectiveStateAt } from '../../domain/promotion/materialize-over-time';
import { periodicUnion } from '../../domain/promotion/periodic-union';
import { sameLandAcrossSeam } from '../../domain/promotion/subtract-across-seam';
import { ringShapeViolationsIntroduced } from '../ring-hierarchy-gate';
import {
  area,
  box,
  calendar,
  endAt,
  hist,
  insertVertex,
  move,
  problems,
  project,
  recordAt,
  reparent,
  timeOf,
  tryMerge,
  type Corner,
  type Record1,
} from './fixtures-merge-result-series';

const IDS = ['A', 'B', 'C', 'P', 'Q', 'R', 'Z'] as const;
type Id = (typeof IDS)[number];
const YEARS = [100, 200, 300, 400, 500, 600] as const;

interface Op {
  readonly kind: 'move' | 'insert' | 'end' | 'reparent';
  readonly id: Id;
  readonly other: Id;
  readonly year: number;
  readonly corner: number;
  readonly dx: number;
  readonly dy: number;
}

const yearArb = fc.constantFrom(...YEARS);
const opArb: fc.Arbitrary<Op> = fc.record({
  kind: fc.constantFrom('move', 'move', 'move', 'insert', 'insert', 'end', 'reparent'),
  id: fc.constantFrom(...IDS),
  other: fc.constantFrom(...IDS),
  year: yearArb,
  corner: fc.nat(11),
  dx: fc.integer({ min: -4, max: 4 }),
  dy: fc.integer({ min: -4, max: 4 }),
});
/** 主体の、合体した年より新しい年の終わり方。 */
const fateArb = fc.record({
  kind: fc.constantFrom('stays', 'stays', 'ends', 'returns'),
  /** 終わる年（合体した年より新しい {@link YEARS} の何番目か）。 */
  nth: fc.nat(5),
  /** 終わりを、中身の無い歴史の錨で書くか。 */
  empty: fc.boolean(),
});
const worldArb = fc.record({
  form: fc.constantFrom('plain', 'plain', 'apart', 'hollow'),
  fates: fc.tuple(fateArb, fateArb, fateArb),
  ownCorners: fc.boolean(),
  gap: fc.option(fc.record({ id: fc.constantFrom(...IDS), end: yearArb, back: yearArb, empty: fc.boolean() }), { nil: undefined }),
  ops: fc.array(opArb, { minLength: 1, maxLength: 5 }),
  targets: fc.constantFrom<readonly Id[]>(['A', 'B'], ['B', 'C'], ['A', 'B', 'C'], ['B', 'Q'], ['A', 'C'], ['A', 'Q'], ['P', 'Q', 'Z']),
  at: fc.constantFrom(50, 150, 200, 250, 350, 400),
});
type World = typeof worldArb extends fc.Arbitrary<infer T> ? T : never;

/** その形で合体する主体（`apart` と `hollow` は A を含む組に替える）。 */
function targetsOf(w: World): readonly Id[] {
  if (w.form === 'apart') return w.targets.length === 3 ? ['A', 'B', 'C'] : ['A', 'B'];
  return w.form === 'hollow' && !w.targets.includes('A') ? ['A', 'B'] : w.targets;
}

/** 合体した年より新しい {@link YEARS} の `nth` 番目（足りなければ頭へ戻る）。 */
function laterYear(at: number, nth: number): number {
  const later = YEARS.filter((y) => y > at);
  return later[nth % later.length]!;
}

function build(w: World): DomainProject {
  const targets = targetsOf(w);
  // 別の番号の角を持つ B は、上の辺で A・C と、下の辺で Q と接する。Q は下の辺の角を B の番号で引く。
  const b = (n: string, lon: number, lat: number): Corner => [`${w.ownCorners || w.form === 'apart' ? 'b' : ''}${n}`, lon, lat];
  // 離れている B の西の辺（下で、合体した年より新しい年に A の角と同じ点へ動かす）。
  const west = w.form === 'apart' ? 12 : 10;
  const drawn = {
    A: box('A', 0),
    B: area('B', [[b('p10_0', west, 0), b('p20_0', 20, 0), b('p20_10', 20, 10), b('p10_10', west, 10)]]),
    C: box('C', 20),
    P: box('P', 0, 10, -10),
    Q: area('Q', [[['p10_-10', 10, -10], ['p20_-10', 20, -10], b('p20_0', 20, 0), b('p10_0', west, 0)]]),
    R: box('R', 20, 10, -10),
    Z: box('Z', 60),
  };
  const hollowFrom = laterYear(w.at, 0);
  const records = (id: Id): readonly Record1[] => {
    const own = drawn[id];
    const target = targets.indexOf(id);
    if (w.form === 'hollow' && target >= 0) {
      if (id !== 'A') return [[0, own, hollowFrom - 10 * target]];
      const country = () => ({
        feature: createAggregateFeature(own.feature.id, own.feature.attributes, own.feature.color),
        vertices: [],
      });
      return [[0, own], [hollowFrom, country()], [hollowFrom + 30, country()], [hollowFrom + 60, country()]];
    }
    const fate = target < 0 ? undefined : w.fates[target];
    const absent =
      fate !== undefined && fate.kind !== 'stays'
        ? { end: laterYear(w.at, fate.nth), back: fate.kind === 'returns' ? laterYear(w.at, fate.nth) + 50 : undefined, empty: fate.empty }
        : w.gap?.id === id && w.gap.end < w.gap.back
          ? w.gap
          : undefined;
    if (absent === undefined) return [[0, own]];
    const again: readonly Record1[] = absent.back === undefined ? [] : [[absent.back, own]];
    return absent.empty ? [[0, own], [absent.end, null], ...again] : [[0, own, absent.end], ...again];
  };
  const k = box('K', 100);
  const under = { ...k, feature: { ...k.feature, parentId: asFeatureId('A') } };
  const root = project([
    ...IDS.map((id) => hist(id, records(id))),
    ...(w.form === 'hollow' ? [hist('K', [[hollowFrom, under, hollowFrom + 30], [hollowFrom + 60, under]])] : []),
  ]);
  expect(problems(root)).toEqual([]);
  const touchYear = laterYear(w.at, w.fates[2].nth);
  if (w.form !== 'apart' || recordAt(root, 'B', touchYear) === undefined) return root;
  const touched = move(root, 'B', touchYear, [[[12, 0], [10, 0]], [[12, 10], [10, 10]]]);
  return problems(touched).length === 0 ? touched : root;
}

/** 操作を 1 つ重ねる。その年に居ない・形が崩れる・重なる操作は捨てる。 */
function apply(root: DomainProject, op: Op): DomainProject {
  const record = recordAt(root, op.id, op.year);
  if (record?.feature.kind !== 'leaf') return root;
  const points = record.feature.shape.rings[0]!.vertexIds.map((v): readonly [number, number] => {
    const c = record.entry.anchor.snapshot.vertices.byId.get(v)!.coordinate;
    return [c.lon, c.lat];
  });
  const from = points[op.corner % points.length]!;
  const next = points[(op.corner + 1) % points.length]!;
  let out = root;
  try {
    if (op.kind === 'move') out = move(root, op.id, op.year, [[from, [from[0] + op.dx, from[1] + op.dy]]]);
    else if (op.kind === 'end') out = endAt(root, op.id, op.year);
    else if (op.kind === 'reparent') {
      if (op.other === op.id || recordAt(root, op.other, op.year)?.feature.kind !== 'leaf') return root;
      out = reparent(root, op.year, [op.other], op.id);
    } else {
      const middle = [(from[0] + next[0]) / 2 + (op.dx % 3), (from[1] + next[1]) / 2 + (op.dy % 3)] as const;
      out = insertVertex(root, op.id, op.year, from, next, middle);
    }
  } catch {
    return root; // 確定前の検査で断られる操作（その年に直轄領を作れない所属変更など）。
  }
  // ここの確定は画面の確定時の検査を通らないので、本来そこで弾かれる形（自分と交わる・長さ 0 の辺）
  // もここで捨てる。
  return problems(out).length === 0 && ringShapeViolationsIntroduced(root, out).length === 0 ? out : root;
}

/** 記録にある時点の全部（錨の始まりと書かれた終わり）と、`at`。 */
function yearsOf(root: DomainProject, at: number): readonly number[] {
  const years = new Set<number>([at]);
  for (const { series } of root.histories) {
    for (const e of series.entries) {
      years.add(e.start.year);
      if (e.end !== null) years.add(e.end.year);
    }
  }
  return [...years].filter((y) => y >= at).sort((a, b) => a - b);
}

/** その年の `id` の土地を作る末端地物。 */
function leavesAt(root: DomainProject, id: string, year: number): readonly LeafFeature[] {
  const { features } = effectiveStateAt(root, timeOf(year), calendar);
  const self = features.find((f) => String(f.id) === id);
  if (self === undefined) return [];
  const ids = self.kind === 'leaf' ? [self.id] : leafDescendantIds(buildForest(features), self.id);
  return features.filter((f): f is LeafFeature => f.kind === 'leaf' && ids.includes(f.id));
}

/**
 * 続いている主体 `going` の、その年の土地を作る末端地物。時間的飛び地の後に戻った主体は、続いている主体の下位領域に
 * なる年も結果地物の下へ移らない（`domain/merge/later-anchors.ts` の先頭の決まり）ので、その土地は入れない。
 */
function subjectLeavesAt(root: DomainProject, targets: readonly Id[], going: ReadonlySet<string>, year: number): readonly LeafFeature[] {
  const { features } = effectiveStateAt(root, timeOf(year), calendar);
  const parentOf = new Map(features.map((f) => [String(f.id), f.parentId === undefined ? undefined : String(f.parentId)]));
  const nearestTarget = (id: string | undefined): string | undefined =>
    id === undefined || targets.some((t) => t === id) ? id : nearestTarget(parentOf.get(id));
  return features.filter((f): f is LeafFeature => f.kind === 'leaf' && going.has(nearestTarget(String(f.id)) ?? ''));
}

function landOf(root: DomainProject, leaves: readonly LeafFeature[], year: number): GeoMultiPolygon {
  const { store } = effectiveStateAt(root, timeOf(year), calendar);
  const joined = periodicUnion(leaves.map((f) => resolveLeafShape(f.shape, store)!), [], 'record');
  if (joined.kind !== 'ok') throw new Error('比べる土地を合わせられない');
  return joined.area;
}

const idsOf = (features: readonly Feature[]): ReadonlySet<string> => new Set(features.flatMap((f) => referencedVertexIds(f).map(String)));

/** 例の中で実際に通った、より新しい年の形。 */
type Seen = 'checked' | 'change' | 'later-remap' | 'return' | 'end' | 'no-land' | 'neighbour-vertex';

/** 点 `p` が、辺 `a`→`b` の途中にちょうど乗るか（端点は含まない）。点は `経度,緯度` の文字列。 */
function liesMidEdge(p: string, a: string, b: string): boolean {
  const [px, py] = p.split(',').map(Number) as [number, number];
  const [ax, ay] = a.split(',').map(Number) as [number, number];
  const [bx, by] = b.split(',').map(Number) as [number, number];
  const cross = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const dot = (px - ax) * (px - bx) + (py - ay) * (py - by);
  return cross === 0 && dot < 0;
}

/** 1 つの例を確かめ、通った形を返す（合体まで進まなければ空）。 */
function check(w: { readonly targets: readonly Id[]; readonly at: number; readonly before: DomainProject }): readonly Seen[] {
  const { targets, at, before } = w;
  if (targets.some((id) => recordAt(before, id, at)?.feature.kind !== 'leaf')) return [];
  const result = tryMerge(before, at, targets);
  expect(result.status).toBe(PROCESS_STATUS.Committed);
  if (result.status !== PROCESS_STATUS.Committed) return [];
  const after = result.state;
  expect(problems(after)).toEqual([]);
  // 確定できる合体を、ダイアログの予告が「作れない」と言わない。
  const targetIds = targets.map((id) => asFeatureId(id));
  const plan = previewMergeResultSeries(before.histories, targetIds, timeOf(at), calendar);
  if (plan?.kind !== 'ok') throw new Error('確定できる合体の予告が、合わせた形を作れない');
  const seen: Seen[] = ['checked'];
  if (plan.steps.some((s) => s.changed.length > 0)) seen.push('change');
  if (plan.remaps.length > 0) seen.push('later-remap');
  if (mergeTargetReturns(before.histories, targetIds, timeOf(at), calendar).length > 0) seen.push('return');
  if (plan.end !== null) seen.push('end');

  const years = yearsOf(before, at);
  const going = new Set<string>(targets);
  for (const year of years) {
    for (const id of [...going]) if (recordAt(before, id, year) === undefined) going.delete(id);
    const subject = subjectLeavesAt(before, targets, going, year);
    // 主体のより新しい年の下位領域は結果地物の下へ移るので、結果地物の土地はその下位領域と直轄領を
    // 合わせたもの。
    const own = leavesAt(after, 'RES1', year);
    expect(own.length > 0).toBe(subject.length > 0);
    if (subject.length === 0 && going.size > 0 && !seen.includes('no-land')) seen.push('no-land');
    if (subject.length > 0) expect(sameLandAcrossSeam(landOf(after, own, year), landOf(before, subject, year))).toBe(true);

    const { features: wasAll, store: wasStore } = effectiveStateAt(before, timeOf(year), calendar);
    const { features: isAll, store: isStore } = effectiveStateAt(after, timeOf(year), calendar);
    const subjectIds = idsOf(subject);
    const resultIds = idsOf(own);
    const resultPoints = new Set([...resultIds].map((v) => pointOf(isStore, v)));
    for (const f of wasAll) {
      if (f.kind !== 'leaf' || subject.includes(f) || going.has(String(f.id)) || isDirectDomainLeaf(f)) continue;
      const now = isAll.find((g) => g.id === f.id);
      if (now?.kind !== 'leaf') throw new Error(`${String(f.id)} が ${String(year)} 年に居なくなった`);
      const was = referencedVertexIds(f).map(String);
      const is = referencedVertexIds(now).map(String);
      const wasPoints = was.map((v) => pointOf(wasStore, v));
      // 足されてよいのは、もとの辺の途中にちょうど乗り、かつ結果地物が同じ番号で引いている
      // 頂点だけ（直轄領と下位領域の境の途中にある既存の角は両方の面が参照する。
      // docs/技術方針.md §6.24）。それを除いた並びが、もとの並びと等しいこと。
      // 減る・動く・順が変わるものは、今までどおり落ちる。
      const keptPoints: string[] = [];
      const matchedIs: string[] = [];
      let j = 0;
      for (const v of is) {
        const point = pointOf(isStore, v);
        if (j < was.length && point === wasPoints[j]) {
          keptPoints.push(point);
          matchedIs.push(v);
          j += 1;
        } else {
          const from = wasPoints[(j + was.length - 1) % was.length]!;
          const to = wasPoints[j % was.length]!;
          expect(resultIds.has(v) && liesMidEdge(point, from, to), `${String(f.id)} ${String(year)}年 ${v}`).toBe(true);
          if (!seen.includes('neighbour-vertex')) seen.push('neighbour-vertex');
        }
      }
      expect(keptPoints).toEqual(wasPoints);
      was.forEach((v, i) => {
        // 主体どうしの境の中の角は、合わせた形に残らない。
        if (subjectIds.has(v) && resultPoints.has(pointOf(wasStore, v))) expect([...resultIds]).toContain(matchedIs[i]);
      });
    }
  }
  // 合体した年より古い記録と、主体（とその直轄領）と頂点を共有したことも、所属でつながったことも無い地物の記録は変わらない。
  const targetVertices = idsOf([
    ...featuresOfAll(before, targets),
    ...before.histories
      .flatMap((h) => h.series.entries.flatMap((e) => [...e.anchor.snapshot.features]))
      .filter((f) => isDirectDomainLeaf(f) && targets.some((id) => id === String(f.parentId))),
  ]);
  for (const history of before.histories) {
    const now = after.histories.find((h) => h.featureId === history.featureId);
    const old = history.series.entries.filter((e) => e.start.year < at);
    old.forEach((entry, i) => expect(now?.series.entries[i]?.anchor).toBe(entry.anchor));
    if (targets.some((id) => id === String(history.featureId))) continue;
    const records = history.series.entries.flatMap((e) => [...e.anchor.snapshot.features]);
    const joined = records.some((f) => f.kind === 'aggregate' || f.parentId !== undefined);
    if (!joined && ![...idsOf(records)].some((v) => targetVertices.has(v))) expect(now).toBe(history);
  }
  return seen;
}

const featuresOfAll = (root: DomainProject, ids: readonly string[]): readonly Feature[] =>
  root.histories.filter((h) => ids.includes(String(h.featureId))).flatMap((h) => h.series.entries.flatMap((e) => [...e.anchor.snapshot.features]));

function pointOf(store: ReturnType<typeof effectiveStateAt>['store'], id: string): string {
  const c = [...store.byId.values()].find((v) => String(v.id) === id)?.coordinate;
  return `${String(c?.lon)},${String(c?.lat)}`;
}

describe('合体の結果地物の、より新しい年の形（性質）', () => {
  it('どの時点でも主体の土地の和に等しく、隣と同じ番号を引き、ほかの記録を変えず、重ならない', () => {
    const counts: Record<Seen, number> = {
      checked: 0, change: 0, 'later-remap': 0, return: 0, end: 0, 'no-land': 0, 'neighbour-vertex': 0,
    };
    fc.assert(
      fc.property(worldArb, (w) => {
        const before = w.ops.reduce(apply, build(w));
        for (const seen of check({ targets: targetsOf(w), at: w.at, before })) counts[seen] += 1;
      }),
      { numRuns: 100, seed: fcSeed(20261224) },
    );
    // 捨てた例ばかりで通っていないこと。下限は種を +0〜+20 でずらして測った最小回数の半分
    // （最小が20回未満の形は0にし、下の固定の例で必ず通ることを見る）。
    const atLeast: Record<Seen, number> = {
      checked: 43, change: 23, 'later-remap': 0, return: 13, end: 0, 'no-land': 0, 'neighbour-vertex': 0,
    };
    for (const seen of Object.keys(atLeast) as Seen[]) expect(counts[seen], seen).toBeGreaterThanOrEqual(atLeast[seen]);
  }, 60_000);

  it('隣の辺の途中に乗る結果地物の角が、隣にも入る（種20261246の固定の例）', () => {
    // B は西の辺を別の番号で持ち、100年に A の角と同じ点まで動く。Q の西の角も一緒に
    // (10,1) へ動くので、A の角 p10_0 (10,0) は Q の辺 (10,1)–(10,-10) の途中に乗るが、
    // Q はその頂点を持たない。500年に Q が A の下位領域になるため、50年に A・B を合体すると
    // 結果地物は500年から直轄領を持ち、その角が Q の記録にも入る（形と面積は変わらない）。
    const b = (n: string, lon: number, lat: number): Corner => [`b${n}`, lon, lat];
    const drawn = {
      A: box('A', 0),
      B: area('B', [[b('p10_0', 12, 0), b('p20_0', 20, 0), b('p20_10', 20, 10), b('p10_10', 12, 10)]]),
      C: box('C', 20),
      P: box('P', 0, 10, -10),
      Q: area('Q', [[['p10_-10', 10, -10], ['p20_-10', 20, -10], b('p20_0', 20, 0), b('p10_0', 12, 0)]]),
      R: box('R', 20, 10, -10),
      Z: box('Z', 60),
    };
    let before = project(Object.entries(drawn).map(([id, d]) => hist(id, [[0, d]])));
    before = move(before, 'B', 100, [[[12, 0], [10, 0]], [[12, 10], [10, 10]]]);
    before = reparent(before, 500, ['Q'], 'A');
    before = move(before, 'Q', 100, [[[10, 0], [10, 1]]]);
    expect(check({ targets: ['A', 'B'], at: 50, before })).toContain('neighbour-vertex');
  });

  it('より新しい年に初めて重なる別々の番号の角が付け替えられる（固定の例）', () => {
    // B は西の辺を別の番号で持ち、離れた所から100年に A の角と同じ点まで動く。
    // 50年に A・B を合体すると、100年からの記録で番号の付け替えが要る。
    const b = (n: string, lon: number, lat: number): Corner => [`b${n}`, lon, lat];
    const drawn = {
      A: box('A', 0),
      B: area('B', [[b('p10_0', 12, 0), b('p20_0', 20, 0), b('p20_10', 20, 10), b('p10_10', 12, 10)]]),
      C: box('C', 20),
      P: box('P', 0, 10, -10),
      Q: area('Q', [[['p10_-10', 10, -10], ['p20_-10', 20, -10], b('p20_0', 20, 0), b('p10_0', 12, 0)]]),
      R: box('R', 20, 10, -10),
      Z: box('Z', 60),
    };
    let before = project(Object.entries(drawn).map(([id, d]) => hist(id, [[0, d]])));
    before = move(before, 'B', 100, [[[12, 0], [10, 0]], [[12, 10], [10, 10]]]);
    expect(check({ targets: ['A', 'B'], at: 50, before })).toContain('later-remap');
  });

  it('主体がどちらも終わると結果地物も終わる（固定の例）', () => {
    const before = project([
      hist('A', [[0, box('A', 0), 200]]),
      hist('B', [[0, box('B', 10), 300]]),
      hist('C', [[0, box('C', 20)]]),
      hist('P', [[0, box('P', 0, 10, -10)]]),
      hist('Q', [[0, box('Q', 10, 10, -10)]]),
      hist('R', [[0, box('R', 20, 10, -10)]]),
      hist('Z', [[0, box('Z', 60)]]),
    ]);
    expect(check({ targets: ['A', 'B'], at: 50, before })).toContain('end');
  });

  it('直轄領の無い集約地物になり、下位領域が居ない間は結果地物に土地が無い（固定の例）', () => {
    // A は100年から直轄領の無い集約地物で、下位領域 K は100〜130年と160年から居る。
    // B は90年に終わる。50年に A・B を合体すると、130〜160年は結果地物に土地が無い。
    const a = box('A', 0);
    const country = () => ({
      feature: createAggregateFeature(a.feature.id, a.feature.attributes, a.feature.color),
      vertices: [],
    });
    const k = box('K', 100);
    const under = { ...k, feature: { ...k.feature, parentId: asFeatureId('A') } };
    const before = project([
      hist('A', [[0, a], [100, country()], [130, country()], [160, country()]]),
      hist('B', [[0, box('B', 10), 90]]),
      hist('C', [[0, box('C', 20)]]),
      hist('P', [[0, box('P', 0, 10, -10)]]),
      hist('Q', [[0, box('Q', 10, 10, -10)]]),
      hist('R', [[0, box('R', 20, 10, -10)]]),
      hist('Z', [[0, box('Z', 60)]]),
      hist('K', [[100, under, 130], [160, under]]),
    ]);
    expect(check({ targets: ['A', 'B'], at: 50, before })).toContain('no-land');
  });
});
