// 確定の前に同じ頂点を共有していた面と、確定で新しく角が重なった面は、確定の後のどの年でも、同じ位置の角を 1 つの頂点で持つ
// （要件定義書 §4.7 の原則 9）。追加・移動・重なりの解決を続けた記録を、乱数で作って確かめる。
//
//   npx vitest run src/ui/consistency-binding.same-corner-number.test.tsx
//   SEEDS=5000 FROM=0 npx vitest run src/ui/consistency-binding.same-corner-number.test.tsx   # 数を増やす
//
// 数を増やすと、確定 1 万回に 1 回ほど、`docs/現状.md` の B815 に残る形（解決でできた角の位置に、同じ年に別の頂点がある）で落ちる。

import { describe, expect, it } from 'vitest';

import { createEditProposal, PROCESS_STATUS, type EditProposal } from '../domain/consistency/index';
import { buildSnapshot } from '../domain/editing/edit-flow';
import { FEATURE_KIND, referencedVertexIds } from '../domain/feature';
import { asRingId, asVertexId } from '../domain/ids';
import { applyToEnd } from '../test-support/apply-to-end';

import { createLiveAddBinding, createLiveShapeEditBinding, type LiveConsistencyBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { shapesAt } from './fixtures-edit-rig';
import { F, Y, aggOf, hist, leafOf, project, starts, verts, type EntrySpec } from './fixtures-vanish-shape';
import { featuresAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';

type Pt = readonly [string, number, number];
const rec = (id: string, year: number, ring: readonly Pt[], opts: Parameters<typeof leafOf>[2] = {}): EntrySpec =>
  ({ year, features: [leafOf(id, ring.map(([v]) => v), opts)], vertices: verts(ring) });
const box = (id: string, w: number, s: number, e: number, n: number): readonly Pt[] =>
  [[`${id}0`, w, s], [`${id}1`, e, s], [`${id}2`, e, n], [`${id}3`, w, n]];

let minted = 0;
const portsOf = (root: DomainRoot) => ({
  getRoot: () => root, nextVertexId: () => asVertexId(`w-${String((minted += 1))}`), nextRingId: () => asRingId(`w-${String((minted += 1))}`),
});
type Keep = (a: string, b: string) => boolean;
/** 面を足す。重なりは、`keepsFirst` が真なら 1 つ目の地物を残す。断られたら undefined。 */
function add(root: DomainRoot, id: string, year: number, ring: readonly Pt[], keepsFirst: Keep): DomainRoot | undefined {
  const binding = createLiveAddBinding(portsOf(root));
  const proposal = createEditProposal(F(id), Y(year), { feature: leafOf(id, ring.map(([v]) => v)), vertices: verts(ring), sharedCandidateIds: new Map() });
  return settled(binding, proposal, keepsFirst);
}
/** 頂点を、書いた座標へちょうど動かす（吸着なし）。 */
function move(root: DomainRoot, id: string, year: number, moved: readonly Pt[], keepsFirst: Keep): DomainRoot | undefined {
  const binding = createLiveShapeEditBinding(portsOf(root), UI_COMMAND_LABEL.Edit);
  const feature = featuresAt(root, Y(year)).find((f) => f.id === F(id))!;
  const proposal = createEditProposal(F(id), Y(year), buildSnapshot({ feature, vertices: verts(moved) }));
  return settled(binding, proposal, keepsFirst);
}
function settled<S>(binding: LiveConsistencyBinding<S>, proposal: EditProposal<S>, keepsFirst: Keep): DomainRoot | undefined {
  const first = binding.startProcess(proposal);
  const result = first.status === PROCESS_STATUS.ConflictsPending
    ? applyToEnd(binding, proposal)(first.conflicts.map(({ id: conflictId, a, b }) => {
      const [keep, cut] = keepsFirst(String(a.featureId), String(b.featureId)) ? [a, b] : [b, a];
      return { conflictId, priorityFeatureId: keep.featureId, adjustFeatureId: cut.featureId };
    }))
    : first;
  return result.status === PROCESS_STATUS.Committed ? result.state : undefined;
}

/** `year` に、位置ごとに、面が持つ頂点。 */
function cornersAt(root: DomainRoot, year: number): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const [face, rings] of shapesAt(root, Y(year))) {
    for (const v of rings.flat()) {
      const spot = `${String(v.lon)},${String(v.lat)}`;
      out.set(spot, (out.get(spot) ?? new Map<string, string>()).set(face, v.id));
    }
  }
  return out;
}
/** `year` より新しい年に別の位置へ動く頂点（`docs/現状.md` の B974 で、つなぐのを見送るもの）か。 */
function movesLater(root: DomainRoot, id: string, spot: string, year: number): boolean {
  // 動いた先で別の頂点へ吸着していれば、番号でなく、吸着の書き置きで分かる。
  if ((root.snapMarks ?? []).some((m) => m.from === id && m.at.year > year)) return true;
  return root.histories.some(({ series }) => series.entries.some(({ start, anchor: { snapshot } }) => {
    if (start.year <= year) return false;
    const cited = snapshot.features.some((f) => f.kind === FEATURE_KIND.Leaf && referencedVertexIds(f).some((v) => v === id));
    const c = snapshot.vertices.byId.get(asVertexId(id))?.coordinate;
    return cited && c !== undefined && `${String(c.lon)},${String(c.lat)}` !== spot;
  }));
}

/**
 * 確定の前後の記録で、同じ位置の角を別々の頂点で持つことになった 2 枚の面。例外は次の 3 つ。
 * - 前から別々の頂点だった角と、置いた年に別々の頂点が 2 つ以上あった位置の角（どれともつながず、その後の年もそのまま続く）。
 * - より新しい年に別の位置へ動く頂点（B974）。
 * - 重なりの解決で面に付いた角（`docs/現状.md` の B815 の残り）。歴史の錨を増やさずに入るので、解決した年と違う年に、
 *   同じ位置に別の頂点を持つ隣が居ることがある。解決で新しくできた角（`w-`）を古い年から持つ面に、より新しい年から別の
 *   面の角が来る形と、より新しい年の解決の角が、古い年まで入る形。
 */
function splitCorners(before: DomainRoot, after: DomainRoot): string[] {
  const years = [...new Set([...before.histories, ...after.histories].flatMap(({ series }) => series.entries.map((e) => e.start.year)))].sort((a, b) => a - b);
  const was = new Map(years.map((y) => [y, cornersAt(before, y)] as const));
  /** 確定の前のどこかの年に、同じ位置に別々にあった 2 つの頂点（共有を解除した角）。 */
  const apart = new Set([...was.values()].flatMap((spots) => [...spots].flatMap(([spot, faces]) => {
    const ids = [...new Set(faces.values())];
    return ids.flatMap((a) => ids.filter((b) => a !== b).map((b) => `${spot}|${a}|${b}`));
  })));
  const out: string[] = [];
  for (const year of years) {
    for (const [spot, faces] of cornersAt(after, year)) {
      const old = was.get(year)!.get(spot) ?? new Map<string, string>();
      // 前から別々の頂点が 2 つある位置へ来た角は、どちらともつながない。
      const crowded = new Set(old.values()).size > 1;
      const list = [...faces];
      list.forEach(([a, va], i) => {
        for (const [b, vb] of list.slice(i + 1)) {
          if (va === vb) continue;
          const [oa, ob] = [old.get(a), old.get(b)];
          const shared = oa !== undefined && oa === ob;
          if (!shared && ((oa !== undefined && ob !== undefined) || crowded || apart.has(`${spot}|${va}|${vb}`))) continue;
          if (!shared && [before, after].some((r) => movesLater(r, va, spot, year) || movesLater(r, vb, spot, year))) continue;
          const midway = ([v, holder, other, id]: readonly string[]): boolean => {
            return v!.startsWith('w-') && years.some((y) => {
              const then = y < year ? cornersAt(after, y).get(spot) : undefined;
              return then?.get(holder!) === v && then?.get(other!) !== id;
            });
          };
          /** 頂点 `v` を、`year` には `holder` だけが持ち、より新しい年にほかの面が持つ。 */
          const fromLater = (v: string, holder: string): boolean =>
            ![...faces].some(([f, id]) => f !== holder && id === v) &&
            years.some((y) => y > year && [before, after].some((r) => [...(cornersAt(r, y).get(spot) ?? [])].some(([f, id]) => f !== holder && id === v)));
          const crowdedSince = (v: string, holder: string): boolean => years.some((y) =>
            y < year && new Set(was.get(y)!.get(spot)?.values()).size > 1 && cornersAt(after, y).get(spot)?.get(holder) === v);
          if (!shared && (crowdedSince(va, a) || crowdedSince(vb, b))) continue;
          if (!shared && (fromLater(va, a) || fromLater(vb, b))) continue;
          if (!shared && (midway([va, a, b, vb]) || midway([vb, b, a, va]))) continue;
          out.push(`${String(year)}年 (${spot}) ${a}:${va} ${b}:${vb}${shared ? '（前は共有）' : ''}`);
        }
      });
    }
  }
  return out;
}

describe('同じ位置の角の番号', () => {
  it('より新しい年に形の違う隣を、重なりの解決で削っても、両側の角は 1 つの頂点で、一緒に動く', () => {
    const later: readonly Pt[] = [['d0', 10, 0], ['d1', 20, 0], ['d4', 22, 10], ['d3', 10, 10]];
    const root = project([hist('D', [rec('D', 300, box('d', 10, 0, 20, 10)), rec('D', 400, later)])]);
    const drawn = add(root, 'T', 250, box('t', 20, 0, 30, 10), (a) => a === 'T')!;
    expect(splitCorners(root, drawn)).toEqual([]);
    const corner = cornersAt(drawn, 450).get('20,0')!.get('T')!;
    const moved = move(drawn, 'T', 450, [[corner, 21, 1]], () => true)!;
    expect(cornersAt(moved, 450).get('21,1')?.get('D')).toBe(cornersAt(moved, 450).get('21,1')!.get('T'));
    expect(starts(drawn, 'D')).toEqual(['300', '400']);
  });

  it.each([
    ['300 年から存在する面', [300, 400], undefined],
    ['100 年から続く面', [100, 400], undefined],
    ['100〜200 年と 300 年から存在する面', [100, 300, 400], 200],
    ['国が 300 年からの直轄領（記録は 100 年から）', [100, 400], 'P'],
  ] as const)('%sとの境は、描いた後で角を動かすと一緒に動く', (_, years, special) => {
    const land = special === 'P' ? { parent: 'P', directDomain: true } : {};
    const D = years.map((year, i): EntrySpec => ({
      ...rec('D', year, [['d0', 10, 0], ['d1', 20, 0], year === 400 ? ['d4', 22, 10] : ['d2', 20, 10], ['d3', 10, 10]], land),
      ...(i === 0 && special === 200 ? { end: 200 } : {}),
    }));
    const country = special !== 'P' ? [] : [
      hist('P', [{ year: 300, features: [aggOf('P')], vertices: [] }]), hist('S', [rec('S', 300, box('s', 60, 0, 70, 10), { parent: 'P' })]),
    ];
    const root = project([...country, hist('D', D)]);
    const drawn = add(root, 'T', 250, box('t', 20, 0, 30, 10), (a) => a === 'T')!;
    expect(splitCorners(root, drawn)).toEqual([]);
    for (const year of [300, 450]) expect(cornersAt(drawn, year).get('20,0')!.get('D')).toBe(cornersAt(drawn, year).get('20,0')!.get('T'));
    const moved = move(drawn, 'T', 450, [[cornersAt(drawn, 450).get('20,0')!.get('T')!, 23, -2]], () => true)!;
    expect(cornersAt(moved, 450).get('23,-2')!.size).toBe(2);
  });

  it.each([
    ['ふつうの面', 'd2', {}],
    ['広がった年だけ別の番号を持つ面', 'd9', {}],
    ['直轄領', 'd2', { parent: 'P', directDomain: true }],
  ] as const)('後の年で広がって戻る%sの横に描いた面へ、別の面を重ねても、2 枚は同じ頂点を持ち、一緒に動く', (_, wide, land) => {
    // D の東の辺は、400〜600 年だけ経度 22 にある。
    const D = [20, 22, 20].map((e, i) => rec('D', [300, 400, 600][i]!, [['d0', 10, 0], ['d1', e, 0], [i === 1 ? wide : 'd2', e, 10], ['d3', 10, 10]], land));
    const country = 'parent' in land
      ? [hist('P', [{ year: 300, features: [aggOf('P')], vertices: [] }]), hist('S', [rec('S', 300, box('s', 60, 0, 70, 10), { parent: 'P' })])]
      : [];
    const root = project([...country, hist('D', D)]);
    const first = add(root, 'T', 250, box('t', 20, 0, 30, 12), (a) => a === 'T')!;
    expect(splitCorners(root, first)).toEqual([]);
    const now = add(first, 'K', 550, box('k', 20, 10, 30, 16), (a) => a === 'K')!;
    expect(splitCorners(first, now)).toEqual([]);
    // 600 年からの D の角 (20,10) は、T を描いたときの解決で、既に T と別々の頂点（`docs/現状.md` の B815 の残り）。
    expect(new Set(cornersAt(now, 550).get('20,10')!.values()).size).toBe(1);
    for (const year of [550, 599, 600, 1000]) {
      for (const spot of ['20,10', '30,10']) {
        const corner = cornersAt(now, year).get(spot)!;
        expect(corner.get('T'), `${String(year)} 年 ${spot}`).toBeDefined();
        expect(corner.get('K'), `${String(year)} 年 ${spot}`).toBe(corner.get('T'));
      }
    }
    const moved = move(now, 'K', 600, [[cornersAt(now, 600).get('20,10')!.get('K')!, 21, 11]], () => true)!;
    expect([...cornersAt(moved, 600).get('21,11')!.keys()]).toEqual(expect.arrayContaining(['K', 'T']));
  });

  it('追加・移動・重なりの解決を 2〜4 回続けても、確定で角が別々の頂点にならない', () => {
    const [from, seeds] = [Number(process.env.FROM ?? 0), Number(process.env.SEEDS ?? 60)];
    const failures: string[] = [];
    let commits = 0;
    for (let seed = from; seed < from + seeds; seed += 1) {
      let s = (seed + 1) * 2654435761;
      const random = (): number => {
        s = (s + 0x6d2b79f5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
      const boxOf = (id: string): readonly Pt[] => {
        const [w, n] = [pick([0, 10, 20]), pick([0, 5, 10])];
        return box(id, w, n, w + pick([10, 20]), n + pick([5, 10]));
      };
      const log: string[] = [];
      let root = project([]);
      const ops = 3 + Math.floor(random() * 4);
      for (let k = 0; k < ops; k += 1) {
        const year = pick([100, 200, 300, 400, 500]);
        const flip = random() < 0.5;
        const keep: Keep = (a, b) => (a < b) === flip;
        const faces = [...shapesAt(root, Y(year))];
        let next: DomainRoot | undefined;
        if (faces.length === 0 || random() < 0.5) {
          const ring = boxOf(`k${String(k)}-`);
          log.push(`${String(year)} add F${String(k)} ${ring.map(([, x, y]) => `${String(x)},${String(y)}`).join(' ')} ${flip ? '<' : '>'}`);
          next = add(root, `F${String(k)}`, year, ring, keep);
        } else {
          const [id, rings] = pick(faces);
          const [dx, dy] = [pick([-10, -5, 0, 5, 10]), pick([-5, 0, 5])];
          const whole = random() < 0.4;
          const moved = whole ? rings.flat() : [pick(rings.flat())];
          log.push(`${String(year)} move ${id} ${moved.map((v) => v.id).join(' ')} ${String(dx)},${String(dy)} ${flip ? '<' : '>'}`);
          next = move(root, id, year, moved.map((v) => [v.id, v.lon + dx, v.lat + dy]), keep);
        }
        if (next === undefined) { log.push('  断り'); continue; }
        commits += 1;
        const bad = splitCorners(root, next);
        if (bad.length > 0) { failures.push([`seed ${String(seed)}`, ...log, ...bad].join('\n')); break; }
        root = next;
      }
    }
    expect(commits).toBeGreaterThan(seeds);
    if (process.env.OUT !== undefined) console.log(`commits ${String(commits)} failures ${String(failures.length)}`);
    expect(failures.sort((a, b) => a.length - b.length).slice(0, 5)).toEqual([]);
  }, 600_000);
});
