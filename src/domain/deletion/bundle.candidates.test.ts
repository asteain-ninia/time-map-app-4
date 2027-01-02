// 全部の年からの削除の結果を、手を抜かない素直な組み方と比べる（B177）。
//
// 削除は、速さのために 2 つを省く。触る所の無い歴史の錨と系列は作り直さずに使い回し、記録ごと落とすかを調べる
// 集約地物は、対象の上位領域とその上だけにする。素直な組み方は、全部の歴史の錨を作り直し、全部の地物を調べる。
// 系列・歴史の錨・地物・頂点の並びまで、同じ文字列になることを見る。
//
// 頂点の表は、どちらの組み方でも、抜ける頂点があるときだけ刈る。抜ける頂点が無い表は、並びが地物の引く順と
// 違っていても元のまま残す（B1513）。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { cutDormantDirectDomainRecords } from '../affiliation/direct-domain-records';
import { dropVacatedAggregates } from '../affiliation/vacated-aggregates';
import { scrubReferences, scrubReferencesToVanished } from '../affiliation/vanished-references';
import { createAnchorSnapshot } from '../anchor';
import { withEntrySnapshot } from '../anchor-series';
import { pruneVertexStore, referencedVertexIds, type Feature } from '../feature';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';

import { deleteFeatureFromHistories } from './bundle';
import { aggregate, fid, history, leafTile, randomHistories } from './fixtures';
import { childIdsIn } from '../hierarchy/fixtures-existence';
import { timePointYear } from '../time/time-point';
import { recordedSliceAt } from '../hierarchy/existence';
import type { VertexStore } from '../vertex';

const calendar = getCalendar('gregorian');

/**
 * `features` が参照しない頂点を除いたストア。参照されない頂点が無ければ、元のストアをそのまま返す
 * （並び順も維持）。
 */
function withoutUnused(vertices: VertexStore, features: readonly Feature[]): VertexStore {
  const used = new Set(features.flatMap((f) => referencedVertexIds(f)));
  return [...vertices.byId.keys()].every((id) => used.has(id)) ? vertices : pruneVertexStore(vertices, features);
}

/** 並びまで比べるための写し（Map は入れた順の組の並びにする）。 */
function dump(histories: readonly FeatureHistory[] | null): string {
  return JSON.stringify(histories, (_key, value: unknown) =>
    value instanceof Map ? ['<Map>', ...(value as Map<unknown, unknown>).entries()] : value,
  );
}

/** 記録のどこかに出てくる地物の id（所属の指す先も）と、どこにも居ない id。 */
function allIds(histories: readonly FeatureHistory[]): FeatureId[] {
  const ids = new Set<FeatureId>();
  for (const h of histories) {
    ids.add(h.featureId);
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) {
        ids.add(f.id);
        if (f.parentId !== undefined) ids.add(f.parentId);
      }
    }
  }
  ids.add(fid('どこにも居ない'));
  return [...ids];
}

/** 素直な組み方。`candidates` は、記録ごと落とすかを調べる地物（省くと全部）。 */
function naive(
  histories: readonly FeatureHistory[],
  target: FeatureId,
  candidates: readonly FeatureId[] = allIds(histories),
): readonly FeatureHistory[] | null {
  if (!histories.some((h) => h.series.entries.some((e) => e.anchor.snapshot.features.some((f) => f.id === target)))) return null;
  const live = cutDormantDirectDomainRecords(histories, histories, target, calendar);
  const swept = live
    .map((h): FeatureHistory => ({
      featureId: h.featureId,
      series: {
        entries: h.series.entries.map((e) => {
          const { features, vertices } = e.anchor.snapshot;
          const kept = scrubReferences(features.filter((f) => f.id !== target), new Set([target]));
          return withEntrySnapshot(e, createAnchorSnapshot(kept, withoutUnused(vertices, kept)));
        }),
      },
    }))
    .filter((h) => h.series.entries.some((e) => e.anchor.snapshot.features.length > 0));
  const dropped = dropVacatedAggregates(live, swept, candidates, calendar);
  return scrubReferencesToVanished(live, dropped, calendar);
}

function actual(histories: readonly FeatureHistory[], target: FeatureId): readonly FeatureHistory[] | null {
  return deleteFeatureFromHistories(histories, target, calendar)?.histories ?? null;
}

function expectSameForEveryTarget(histories: readonly FeatureHistory[]): void {
  for (const target of allIds(histories)) {
    expect(dump(actual(histories, target)), `対象 ${String(target)}`).toBe(dump(naive(histories, target)));
  }
}

/** 最上位の面 1 件の系列（錨は `years` の本数）。 */
function plainLeaf(id: string, x: number, years: readonly number[], parentId?: string): FeatureHistory {
  return history(
    id,
    years.map((year, i) => {
      const tile = leafTile(id, x, 0, 10 + i, 10, parentId);
      return { year, features: [tile.feature], vertices: tile.vertices };
    }),
  );
}

/** 無関係な最上位の面情報を 3 件返す（歴史の錨が複数あるもの・終了年があるものを含む）。 */
function bystanders(): FeatureHistory[] {
  const w = leafTile('W', 400, 0, 10, 10);
  return [
    plainLeaf('X', 200, [1000, 1100, 1200]),
    plainLeaf('Y', 300, [1050]),
    history('W', [{ year: 1000, end: 1150, features: [w.feature], vertices: w.vertices }]),
  ];
}

const SCENES: Record<string, () => FeatureHistory[]> = {
  '最上位の面だけ（錨が複数）': () => [plainLeaf('T', 0, [1000, 1100]), ...bystanders()],

  '連鎖: ただ 1 件の子を消すと集約地物が消え、その上の集約地物も消える（2 段）': () => [
    history('G', [{ year: 1000, features: [aggregate('G')], vertices: [] }]),
    history('F', [{ year: 1000, features: [aggregate('F', 'G')], vertices: [] }]),
    plainLeaf('a', 0, [1000, 1200], 'F'),
    ...bystanders(),
  ],

  '対象と関係の無い、もとから子の居ない集約地物': () => [
    plainLeaf('T', 0, [1000]),
    history('E', [{ year: 1000, features: [aggregate('E')], vertices: [] }]),
    ...bystanders(),
  ],

  '始まりの年には子が居らず、区間の途中から子が入る集約地物': () => [
    history('F', [{ year: 1100, features: [aggregate('F')], vertices: [] }]),
    history('a', [
      { year: 1000, features: [leafTile('a', 0, 0, 10, 10).feature], vertices: leafTile('a', 0, 0, 10, 10).vertices },
      { year: 1200, features: [leafTile('a', 0, 0, 10, 10, 'F').feature], vertices: leafTile('a', 0, 0, 10, 10).vertices },
    ]),
    history('b', [
      { year: 1000, features: [leafTile('b', 10, 0, 10, 10).feature], vertices: leafTile('b', 10, 0, 10, 10).vertices },
      { year: 1200, features: [leafTile('b', 10, 0, 10, 10, 'F').feature], vertices: leafTile('b', 10, 0, 10, 10).vertices },
    ]),
    ...bystanders(),
  ],

  '子が途中で終わり、集約地物が一部の年からだけ消える': () => {
    const a = leafTile('a', 0, 0, 10, 10, 'F');
    return [
      history('F', [
        { year: 1200, features: [aggregate('F')], vertices: [] },
        { year: 1400, features: [aggregate('F')], vertices: [] },
      ]),
      history('a', [{ year: 1200, end: 1400, features: [a.feature], vertices: a.vertices }]),
      plainLeaf('b', 10, [1200], 'F'),
      ...bystanders(),
    ];
  },

  '同じ id の地物が 2 つの系列にある（片方は親つき、片方は最上位）': () => {
    const inside = leafTile('d', 0, 0, 10, 10, 'P');
    return [
      history('P', [{ year: 1000, features: [aggregate('P'), inside.feature], vertices: inside.vertices }]),
      plainLeaf('d', 0, [1000, 1100]),
      ...bystanders(),
    ];
  },

  '同じ始まりの年の錨が 2 つある壊れた系列': () => {
    const k1 = leafTile('K', 500, 0, 10, 10);
    const k2 = leafTile('K', 500, 0, 12, 10);
    const c1 = leafTile('c', 0, 0, 10, 10, 'F');
    const c2 = leafTile('c', 0, 0, 12, 10, 'F');
    return [
      history('K', [
        { year: 1000, features: [k1.feature], vertices: k1.vertices },
        { year: 1000, features: [k2.feature], vertices: k2.vertices },
      ]),
      history('F', [{ year: 1000, features: [aggregate('F')], vertices: [] }]),
      history('c', [
        { year: 1000, features: [c1.feature], vertices: c1.vertices },
        { year: 1000, features: [c2.feature], vertices: c2.vertices },
      ]),
      plainLeaf('T', 100, [1000]),
      ...bystanders(),
    ];
  },

  '関係の無い錨が、地物の引かない頂点や並びの違う頂点の表を持つ': () => {
    const t = leafTile('T', 0, 0, 10, 10);
    const m = leafTile('M', 100, 0, 10, 10);
    const n = leafTile('N', 200, 0, 10, 10);
    const stray = leafTile('余り', 900, 0, 10, 10).vertices;
    return [
      history('T', [{ year: 1000, features: [t.feature], vertices: t.vertices }]),
      history('M', [
        { year: 1000, features: [m.feature], vertices: [...m.vertices, stray[0]!] },
        { year: 1100, features: [m.feature], vertices: m.vertices },
      ]),
      history('N', [{ year: 1000, features: [n.feature], vertices: [...n.vertices].reverse() }]),
      history('空', [{ year: 1000, features: [], vertices: stray }]),
      ...bystanders(),
    ];
  },
};

describe('全部の年からの削除は、全部を作り直して全部を調べる素直な組み方と同じ結果になる（B177）', () => {
  for (const [name, build] of Object.entries(SCENES)) {
    it(name, () => {
      expectSameForEveryTarget(build());
    });
  }

  it('でたらめに組んだ系列（階層・ほかの系列に載る地物・同じ id の写し・壊れた系列を含む）でも同じ', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 31 - 1 }), (seed) => {
        expectSameForEveryTarget(randomHistories(seed));
      }),
      { numRuns: 300 },
    );
  });

  it('比べ方の確かめ: 調べる集約地物を対象の上位領域だけにすると、その上の集約地物の記録が残る', () => {
    const chain = SCENES['連鎖: ただ 1 件の子を消すと集約地物が消え、その上の集約地物も消える（2 段）']!();
    expect(dump(naive(chain, fid('a'), [fid('F')]))).not.toBe(dump(naive(chain, fid('a'))));
  });
});

describe('削除の答えを値で固定する', () => {
  // 上の比較では、2 つの実装が一致することしか確認しない（両方が同じように壊れていてもテストが通る）。
  // ここでは期待値を直接指定する。
  it('最上位の面 200 件から 1 件を消すと、残りは同じ系列をそのまま返す', () => {
    const histories: FeatureHistory[] = [];
    for (let i = 0; i < 200; i += 1) histories.push(plainLeaf(`L${String(i)}`, i * 20, [1000, 1100, 1200]));
    const target = fid('L7');

    const out = deleteFeatureFromHistories(histories, target, calendar)!;
    expect(out.histories).toHaveLength(199);
    const kept = histories.filter((h) => h.featureId !== target);
    out.histories.forEach((h, i) => {
      expect(h).toBe(kept[i]);
    });
    expect([...out.deleted]).toEqual([target]);
  });

  it('ただ 1 件の子を消すと集約地物も消え、関係の無い面は残る', () => {
    const histories = [
      history('F', [{ year: 1000, features: [aggregate('F')], vertices: [] }]),
      plainLeaf('T', 0, [1000], 'F'),
      plainLeaf('S', 40, [1000]),
    ];
    const out = deleteFeatureFromHistories(histories, fid('T'), calendar)!;
    expect(out.histories.map((h) => h.featureId)).toEqual([fid('S')]);
    expect(out.histories[0]).toBe(histories[2]);
    expect([...out.deleted].sort()).toEqual([fid('F'), fid('T')]);
    expect([...out.survived]).toEqual([fid('S')]);
  });

  it('2 段の連鎖: ただ 1 件の子を消すと、集約地物もその上の集約地物も記録ごと消える', () => {
    const chain = SCENES['連鎖: ただ 1 件の子を消すと集約地物が消え、その上の集約地物も消える（2 段）']!();
    const out = deleteFeatureFromHistories(chain, fid('a'), calendar)!;
    expect([...out.deleted].sort()).toEqual([fid('F'), fid('G'), fid('a')]);
    expect([...out.survived].sort()).toEqual([fid('W'), fid('X'), fid('Y')]);
  });

  it('一部の年だけ下位領域を失う集約地物の記録は、歴史の錨の年も終わりも変えない', () => {
    const scene = SCENES['子が途中で終わり、集約地物が一部の年からだけ消える']!();
    const out = deleteFeatureFromHistories(scene, fid('b'), calendar)!;
    const f = out.histories.find((h) => h.featureId === fid('F'))!;
    expect(f.series.entries.map(({ start, end }) => [start.year, end])).toEqual([[1200, null], [1400, null]]);
    expect([1200, 1400].map((year) => childIdsIn(recordedSliceAt(out.histories, timePointYear(year), calendar).features, fid('F')))).toEqual([
      [fid('a')],
      [],
    ]);
  });

  it('もとから子の居ない集約地物の記録には触らない', () => {
    const scene = SCENES['対象と関係の無い、もとから子の居ない集約地物']!();
    const out = deleteFeatureFromHistories(scene, fid('T'), calendar)!;
    expect(out.histories.find((h) => h.featureId === fid('E'))).toBe(scene.find((h) => h.featureId === fid('E')));
  });
});
