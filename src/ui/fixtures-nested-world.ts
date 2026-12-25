// 検査専用: 連合 ＞ 国 ＞ 州の、でたらめな記録の世界（区切りごとに州が居る・居ない・どの国の下か・連合の下かが変わる）。
// 存続期間の編集と所属変更・形を無くす確定の性質の検査が、同じ世界を使う。
//   - 州 a・b・c・e（8 目盛りの四角。升ごとに 20 目盛り離れる）、国 P・Q、連合 U。
//   - 関わりの無い地物: 下位領域の居ない集約地物 Z（前からどの年にも存在しない）と、末端地物 w。
//   - `hidden` なら、国の記録の無い区切りに、その国を指す直轄領 d の記録がある。

import fc from 'fast-check';

import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { createLeafFeature, FEATURE_KIND, isDirectDomainLeaf } from '../domain/feature';
import type { FeatureId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/index';
import type { FeatureHistory } from '../domain/persistence/serialize';

import { buildEmptyProject } from './file-ops/save-context';

export const EPOCHS = [1000, 1100, 1200, 1300, 1400] as const;
export const LEAVES = ['a', 'b', 'c', 'e'] as const;
export const COUNTRIES = ['P', 'Q'] as const;
export const UNION = 'U';
/** 下位領域の居ない集約地物 `Z`（前からどの年にも存在しない）と、関わりの無い末端地物 `w`。 */
export const OUTSIDERS = ['Z', 'w'] as const;

/** 末端地物 1 件の、区切り 1 つぶんの姿。`parent` は 0 = 最上位、1・2 = 国。`away` は隣の場所へ移る。 */
export interface Stay {
  readonly present: boolean;
  readonly parent: number;
  readonly away: boolean;
}
export interface Plan {
  readonly stays: readonly (readonly Stay[])[];
  /** 国が連合の下に居るか（国ごと・区切りごと）。 */
  readonly inUnion: readonly (readonly boolean[])[];
  /** 下位領域の居ない区切りにも、国の空の記録を書く。 */
  readonly shells: readonly (readonly boolean[])[];
  /** 直前の区切りと同じ姿なら歴史の錨を作らない。 */
  readonly merge: boolean;
  /** 国の記録の無い区切りに、その国を指す直轄領の記録を書く（国の番号。0 なら書かない）。 */
  readonly hidden: number;
}
const perEpoch = <T,>(arb: fc.Arbitrary<T>) => fc.array(arb, { minLength: EPOCHS.length, maxLength: EPOCHS.length });
export const planArb: fc.Arbitrary<Plan> = fc.record({
  stays: fc.array(
    perEpoch(
      fc.record({
        present: fc.boolean(),
        parent: fc.nat({ max: 2 }),
        away: fc.nat({ max: 3 }).map((n) => n === 0),
      }),
    ),
    { minLength: LEAVES.length, maxLength: LEAVES.length },
  ),
  inUnion: fc.array(perEpoch(fc.boolean()), { minLength: 2, maxLength: 2 }),
  shells: fc.array(perEpoch(fc.boolean()), { minLength: 2, maxLength: 2 }),
  merge: fc.boolean(),
  hidden: fc.nat({ max: 2 }),
});

type Entry = Parameters<typeof history>[1][number];
/** 区切りごとの姿（居なければ null）を、終わりの年を打った歴史の錨の列にする。 */
function runs(owner: string, states: readonly (Omit<Entry, 'year' | 'end'> | null)[], merge: boolean): FeatureHistory[] {
  const out: Entry[] = [];
  let last = '';
  states.forEach((state, i) => {
    const year = EPOCHS[i]!;
    const key = JSON.stringify([state?.features, state?.vertices]);
    const previous = out.at(-1);
    if (state === null) {
      if (previous !== undefined && states[i - 1] !== null) out[out.length - 1] = { ...previous, end: year };
    } else if (!merge || key !== last) {
      out.push({ year, ...state });
    }
    last = key;
  });
  return out.length === 0 ? [] : [history(owner, out)];
}

export function worldOf(plan: Plan): DomainProject {
  const slots = EPOCHS.map((_, e) => {
    const taken = new Set<number>();
    return LEAVES.map((_leaf, i) => {
      const stay = plan.stays[i]![e]!;
      if (!stay.present) return null;
      const cell = stay.away ? (i + 1) % LEAVES.length : i;
      if (taken.has(cell)) return null;
      taken.add(cell);
      return { cell, parent: stay.parent };
    });
  });
  const childrenOf = (country: number, e: number): string[] =>
    LEAVES.filter((_leaf, i) => slots[e]![i]?.parent === country + 1);
  const unionOf = (country: number, e: number): boolean =>
    plan.inUnion[country]![e]! && childrenOf(country, e).length > 0;
  const histories: FeatureHistory[] = LEAVES.flatMap((leaf, i) =>
    runs(leaf, slots.map((slot) => {
      const at = slot[i] ?? null;
      if (at === null) return null;
      const tile = leafTile(leaf, at.cell * 20, 0, 8, 8, at.parent === 0 ? undefined : COUNTRIES[at.parent - 1]);
      return { features: [tile.feature], vertices: tile.vertices };
    }), plan.merge));
  const recorded = (country: number, e: number): boolean =>
    childrenOf(country, e).length > 0 || plan.shells[country]![e]!;
  COUNTRIES.forEach((name, k) => {
    histories.push(...runs(name, EPOCHS.map((_, e) =>
      recorded(k, e)
        ? { features: [aggregate(name, childrenOf(k, e), unionOf(k, e) ? UNION : undefined)], vertices: [] }
        : null), plan.merge));
  });
  histories.push(...runs(UNION, EPOCHS.map((_, e) => {
    const members = COUNTRIES.filter((_name, k) => unionOf(k, e));
    return members.length === 0 ? null : { features: [aggregate(UNION, members)], vertices: [] };
  }), plan.merge));
  if (plan.hidden > 0) {
    const k = plan.hidden - 1;
    const d = leafTile('d', 120, 0, 8, 8);
    if (d.feature.kind !== FEATURE_KIND.Leaf) throw new Error('末端地物でない');
    const { id, attributes, color, shape } = d.feature;
    const domain = createLeafFeature(id, attributes, color, shape, { parentId: fid(COUNTRIES[k]!), directDomain: true });
    histories.push(...runs('d', EPOCHS.map((_, e) =>
      recorded(k, e) ? null : { features: [domain], vertices: d.vertices }), plan.merge));
  }
  const w = leafTile('w', 160, 0, 8, 8);
  histories.push(history('w', [{ year: 1000, features: [w.feature], vertices: w.vertices }]));
  histories.push(history('Z', [{ year: 1000, features: [aggregate('Z', [])], vertices: [] }]));
  return { ...buildEmptyProject(), histories };
}

/** 直轄領の記録が指す上位領域と、それを下位領域の一覧に持つ、その上の集約地物。 */
export function pointedByDomains(root: DomainProject): ReadonlySet<FeatureId> {
  const features = root.histories.flatMap((h) => h.series.entries.flatMap((e) => [...e.anchor.snapshot.features]));
  const out = new Set(features.flatMap((f) => (isDirectDomainLeaf(f) && f.parentId !== undefined ? [f.parentId] : [])));
  for (const id of out) {
    for (const f of features) if (f.kind === FEATURE_KIND.Aggregate && f.childIds.includes(id)) out.add(f.id);
  }
  return out;
}
