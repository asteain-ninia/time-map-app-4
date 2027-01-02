// 上位領域を下位領域ごと終了させた記録（B730）に対する操作の確定。操作と関係のない年の土地が消えたり
// 現れたりしないことを確かめる。また、印の無い同じ記録に同じ操作をした結果と、印の影響を受けない年の地図が
// 同じになることも操作ごとに確かめる。

import { describe, expect, it } from 'vitest';

import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../domain/affiliation/decision';
import { setEndWithChildren } from '../domain/anchor-series';
import { createEditProposal } from '../domain/consistency/index';
import { fid } from '../domain/deletion/fixtures';
import { FEATURE_KIND, isDirectDomainLeaf, type LeafFeature } from '../domain/feature';
import { existingSliceAt, withoutEndingChildren } from '../domain/hierarchy/existence';
import { asRingId, asVertexId, type FeatureId } from '../domain/ids';
import { getVertex } from '../domain/vertex';
import { applyToEnd } from '../test-support/apply-to-end';
import { prepare, settle, type Kind } from '../test-support/mixed-operations';
import { createLiveAddBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { split } from './knife/fixtures-split';
import { featuresAt } from './live-lookup';
import { agg, calendar, commitMerge, direct, project, rec, tile, Y, type Drawn, type Histories } from './merge/fixtures-commit-merge';
import { commitMove } from './reparent/fixtures-commit-move';

/** U は 1200 年に下位領域ごと終わる（`marked` が偽なら解散）。A と B は、自分の歴史の錨か U の再登場で戻る。 */
type World = 'leaf' | 'country' | 'returnsWithU' | 'onlyBReturns' | 'union' | 'domain';
const WORLDS: readonly World[] = ['leaf', 'country', 'returnsWithU', 'onlyBReturns', 'union', 'domain'];

function worldOf(kind: World, marked: boolean): DomainRoot {
  const twice = (id: string, drawn: Drawn, ...years: number[]): Histories[number] =>
    rec(id, ...years.map((year) => [year, undefined, drawn] as const));
  const u = rec('U', [1000, 1200, agg('U')], ...(kind === 'returnsWithU' ? [[1500, undefined, agg('U')] as const] : []));
  const parts: Record<World, Histories> = {
    leaf: [twice('A', tile('A', 0, 'U'), 1000, 1300), twice('B', tile('B', 1, 'U'), 1000, 1300)],
    country: [
      twice('A', agg('A', 'U'), 1000, 1300), twice('Z', tile('Z', 0, 'A'), 1000, 1300), twice('DA', direct('DA', 1, 'A'), 1000, 1300),
      twice('B', tile('B', 2, 'U'), 1000, 1300),
    ],
    returnsWithU: [twice('A', tile('A', 0, 'U'), 1000), twice('B', tile('B', 1, 'U'), 1000, 1300)],
    onlyBReturns: [twice('A', tile('A', 0, 'U'), 1000), twice('B', tile('B', 1, 'U'), 1000, 1300)],
    // 国 A だけが戻り、州は戻った国の下に現れる。
    union: [
      twice('A', agg('A', 'U'), 1000, 1300), twice('Z', tile('Z', 0, 'A'), 1000), twice('DA', direct('DA', 1, 'A'), 1000),
      twice('B', tile('B', 2, 'U'), 1000, 1300),
    ],
    domain: [twice('A', tile('A', 0, 'U'), 1000, 1300), twice('B', tile('B', 1, 'U'), 1000, 1300), twice('DU', direct('DU', 3, 'U'), 1000)],
  };
  // U の結合の相手。U の終わりより前に終わる国 L（州 K）と国 V（州 W と直轄領 DV）、終わりの無い国 S（州 T と直轄領 DS）。
  const partner = [
    rec('L', [1000, 1150, agg('L')]), rec('K', [1000, 1150, tile('K', 4, 'L')]),
    rec('V', [1000, 1150, agg('V')]), rec('W', [1000, 1150, tile('W', 5, 'V')]), rec('DV', [1000, 1150, direct('DV', 6, 'V')]),
    rec('S', [1000, undefined, agg('S')]), rec('T', [1000, undefined, tile('T', 7, 'S')]), rec('DS', [1000, undefined, direct('DS', 8, 'S')]),
  ];
  return project([marked ? { ...u, series: setEndWithChildren(u.series, Y(1200), true, calendar) } : u, ...parts[kind], ...partner]) as DomainRoot;
}

const YEARS = [999, 1000, 1050, 1100, 1150, 1199, 1200, 1250, 1299, 1300, 1399, 1400, 1499, 1500, 1600, 3000];

/** その年の地図。格子点ごとの、そこにある面と上位領域の並び（`names` が真なら地物の名前、偽なら面の枚数だけ）。 */
function mapAt(root: DomainRoot, year: number, names: boolean): string {
  const { features, entries } = existingSliceAt(root.histories, Y(year), calendar);
  const parentOf = new Map(features.map((f) => [f.id, f.parentId]));
  const chain = (id: FeatureId): string => {
    const parent = parentOf.get(id);
    return parent === undefined || !parentOf.has(parent) ? String(id) : `${String(id)}<${chain(parent)}`;
  };
  const faces = entries.flatMap((e) => e.features.flatMap((f) => (f.kind !== FEATURE_KIND.Leaf ? [] : [{
    label: names ? `${isDirectDomainLeaf(f) ? '*' : ''}${chain(f.id)}` : '面',
    rings: f.shape.rings.map((r) => r.vertexIds.map((id) => getVertex(e.vertices, id)!.coordinate)),
  }])));
  const rows: string[] = [];
  for (let x = 0.3; x < 45; x += 1.1) for (let y = -4.7; y < 15; y += 1.3) {
    const here = faces.filter(({ rings }) => rings.reduce((inside, ring) => ring.reduce((now, p, i) => {
      const q = ring[(i + 1) % ring.length]!;
      return (p.lat > y) !== (q.lat > y) && x < p.lon + ((y - p.lat) * (q.lon - p.lon)) / (q.lat - p.lat) ? !now : now;
    }, inside), false)).map((f) => f.label).sort();
    if (here.length > 0) rows.push(`${x.toFixed(1)},${y.toFixed(1)}:${here.join('+')}`);
  }
  if (names) rows.push(features.filter((f) => f.kind === FEATURE_KIND.Aggregate).map((f) => chain(f.id)).sort().join(' '));
  return rows.join('\n');
}

const by = (kind: Kind, target: string) => (root: DomainRoot, year: number): DomainRoot | undefined => {
  const leaves = featuresAt(root, Y(year)).filter((f) => f.kind === FEATURE_KIND.Leaf);
  const done = prepare(root, { kind, target: leaves.findIndex((f) => f.id === fid(target)), year }, 0);
  return done?.preview;
};
const added = (parent: string | undefined, x: number, w: number, keep = true) => (root: DomainRoot, year: number): DomainRoot | undefined => {
  let n = 0;
  const c = tile('C', x / 10, parent);
  const scale = w / 10;
  const vertices = c.vertices.map((v, i) => ({ ...v, coordinate: { lon: i === 1 || i === 2 ? x + 10 * scale : x, lat: i < 2 ? 2 : 6 } }));
  const binding = createLiveAddBinding({
    getRoot: () => root, nextVertexId: () => asVertexId(`av${String((n += 1))}`), nextRingId: () => asRingId(`ar${String((n += 1))}`),
  });
  const proposal = createEditProposal(fid('C'), Y(year), { feature: c.feature as LeafFeature, vertices, sharedCandidateIds: new Map() });
  return settle(binding.startProcess(proposal), applyToEnd(binding, proposal), [fid('C')], keep)?.preview;
};
const moved = (ids: readonly string[], to: ParentDecision) => (root: DomainRoot, year: number): DomainRoot =>
  commitMove(root, Y(year), ids.map(fid), to) as DomainRoot;
const merged = (ids: readonly string[], to: ParentDecision, endWithChildren?: boolean) => (root: DomainRoot, year: number): DomainRoot =>
  commitMerge(root, ids, undefined, to, Y(year), undefined, endWithChildren) as DomainRoot;

interface Operation {
  readonly run: (root: DomainRoot, year: number) => DomainRoot | undefined;
  /** 土地のある場所をどの年も変えない世界か。 */
  readonly keepsLand: (world: World) => boolean;
  /** 印の無い記録と同じ結果にならない年。 */
  readonly differs?: (year: number) => boolean;
  /**
   * U を解散に戻すと、最初から解散だった記録と同じ地図になる世界か（省略時は全部）。終わったままの土地が無い年の姿から
   * 形を作る操作では、その年の錨に、戻した土地が入らない。
   */
  readonly restores?: (world: World) => boolean;
}
const always = (): boolean => true;
const never = (): boolean => false;
/** A と B が同じ年に戻る世界か。B だけが戻る世界では、B の下へ移した A も B と一緒に戻る。 */
const bothReturn = (world: World): boolean => world !== 'returnsWithU' && world !== 'onlyBReturns';
const under = parentExisting(fid('U'));
/** A が、州 Z と直轄領 DA を持つ国の世界か。 */
const hasCountry = (root: DomainRoot): boolean => root.histories.some((h) => h.featureId === fid('DA'));
const OPERATIONS: Readonly<Record<string, Operation>> = {
  'B を縦に分割': { run: (r, year) => split(r, 'B', [[hasCountry(r) ? 25 : 15, -5], [hasCountry(r) ? 25 : 15, 15]], { year }), keepsLand: always },
  'A の左の面を分割': { run: (r, year) => split(r, hasCountry(r) ? 'Z' : 'A', [[5, -5], [5, 15]], { year }), keepsLand: always },
  '直轄領を分割': { run: (r, year) => split(r, 'DA', [[15, -5], [15, 15]], { year }), keepsLand: always },
  'B に穴あけ': { run: by('drill', 'B'), keepsLand: always },
  '直轄領に穴あけ': { run: by('drill', 'DA'), keepsLand: always },
  '合体（U の下）': { run: merged(['A', 'B'], under), keepsLand: always, restores: bothReturn },
  // 最上位にした地物は U と一緒に終わらないので、終わったままだった年にも土地がある。
  '合体（最上位）': { run: merged(['A', 'B'], parentNone), keepsLand: never },
  '合体（新しい上位領域）': { run: merged(['A', 'B'], parentCreate({ name: 'F' }, under)), keepsLand: always, restores: bothReturn },
  // 残せば、U が解散する記録と同じになる。
  '終わる予定の U を合体（下位領域は残す）': { run: merged(['U', 'L'], parentNone, false), keepsLand: never },
  '終わる予定の U を合体（下位領域も終わらせる）': { run: merged(['U', 'L'], parentNone, true), keepsLand: always },
  // 直轄領が 1 つにまとまって番号が替わるので、印を外すと、DU ではなくまとめた直轄領が残る（合体してから結果の国を終わらせた記録と同じ）。
  '終わる予定の U を直轄領のある国と合体（下位領域も終わらせる）': {
    run: merged(['U', 'V'], parentNone, true), keepsLand: always, restores: (world) => world !== 'domain',
  },
  // U の下位領域のそれぞれに終了を記録するので、結果の国の印を外しても戻らない。
  '終わる予定の U を終わりの無い国と合体（下位領域も終わらせる）': { run: merged(['U', 'S'], parentNone, true), keepsLand: always, restores: never },
  '新しい上位領域へまとめる': { run: moved(['A', 'B'], parentCreate({ name: 'G' }, under)), keepsLand: always },
  '最上位へ移す': { run: moved(['A'], parentNone), keepsLand: never },
  'B を A の下へ移す': { run: moved(['B'], parentExisting(fid('A'))), keepsLand: always },
  'A を B の下へ移す': { run: moved(['A'], parentExisting(fid('B'))), keepsLand: bothReturn },
  'A の中に下位領域を追加': { run: (r, year) => added('A', hasCountry(r) ? 12 : 2, 6)(r, year), keepsLand: never, restores: bothReturn },
  'B の中に下位領域を追加': { run: (r, year) => added('B', hasCountry(r) ? 22 : 12, 6)(r, year), keepsLand: never },
  // C には 1300 年の歴史の錨が無いので、A と B が戻っても C は戻らない。
  'U の中に重ねて追加（C を残す）': { run: added('U', 6, 8), keepsLand: never, differs: (t) => t >= 1300 },
  '最上位に重ねて追加（C を削る）': { run: added(undefined, 6, 8, false), keepsLand: never, restores: never },
  '頂点を動かす': { run: by('move', 'B'), keepsLand: never },
  '辺に頂点を足す': { run: by('insert', 'B'), keepsLand: always },
};

describe('下位領域ごと終わる印のある記録の上での操作', () => {
  for (const [name, op] of Object.entries(OPERATIONS)) for (const world of WORLDS) for (const year of [1000, 1100, 1400]) {
    if (name.startsWith('直轄領') && !hasCountry(worldOf(world, true))) continue;
    it(`${name}・${world}・${String(year)}年`, () => {
      const [marked, plain] = [worldOf(world, true), worldOf(world, false)];
      const attempt = (root: DomainRoot): DomainRoot | string => {
        try { return op.run(root, year) ?? '確定しない'; } catch (e) { return String(e).slice(0, 300); }
      };
      const [after, control] = [attempt(marked), attempt(plain)];
      if (typeof after === 'string') {
        // 確定できないのは、A か U がその年に存在しない世界だけ。
        const present = existingSliceAt(marked.histories, Y(year), calendar).features.map((f) => f.id);
        expect([fid('A'), fid('U')].every((id) => present.includes(id)), after).toBe(false);
        return;
      }
      const bad: string[] = [];
      for (const t of YEARS) if (op.keepsLand(world) && mapAt(after, t, false) !== mapAt(marked, t, false)) bad.push(`土地${String(t)}`);
      if (typeof control !== 'string') for (const t of YEARS) {
        if (op.differs?.(t) === true) continue;
        const now = mapAt(control, t, true);
        if (mapAt(marked, t, true) === mapAt(plain, t, true) && mapAt(after, t, true) !== now) bad.push(`比べ${String(t)}`);
        if (op.restores?.(world) !== false && mapAt({ ...after, histories: withoutEndingChildren(after.histories) } as DomainRoot, t, true) !== now) bad.push(`外す${String(t)}`);
      }
      expect(bad).toEqual([]);
    });
  }
});
