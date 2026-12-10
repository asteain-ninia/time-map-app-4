// 「全部の年から消す」で束に載せる系列を絞っても、全系列を載せたときと結果が同じであること（B177）。
//
// 5,000 件 × 錨 10 本では、錨の始まりの年ごとに全系列の地物と頂点を束ねるのが、確定のいちばん
// 重い所だった。掃除が結果を変えうる系列（`seriesInvolvedInDeletion`）だけを束に載せる。
// 比べる相手は、同じ関数に「全部の系列が関わる」と渡した結果で、錨・地物・頂点の並びまで
// 同じ文字列になることを見る。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { materializeOwnSeries, residentFeatureIds } from '../affiliation/materialize';
import { scrubReferencesToVanished } from '../affiliation/vanished-references';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';

import {
  deleteFeatureFromHistories,
  seriesInvolvedInDeletion,
  settlePartlyVanished,
  sweepTargetFromHistories,
} from './bundle';
import { aggregate, fid, history, leafTile, randomHistories } from './fixtures';

const calendar = getCalendar('gregorian');

/** 並びまで比べるための写し（Map は入れた順の組の並びにする）。 */
function dump(histories: readonly FeatureHistory[] | null): string {
  return JSON.stringify(histories, (_key, value: unknown) =>
    value instanceof Map ? ['<Map>', ...(value as Map<unknown, unknown>).entries()] : value,
  );
}

/** 系列を組んだ結果の写し。投げたら、その文。 */
function outcome(build: () => readonly FeatureHistory[] | null): string {
  try {
    return dump(build());
  } catch (e) {
    return `投げた: ${(e as Error).message}`;
  }
}

function prepare(histories: readonly FeatureHistory[], target: FeatureId): readonly FeatureHistory[] {
  return materializeOwnSeries(histories, residentFeatureIds(histories, target), calendar).histories;
}

/** 全系列を束に載せた結果（絞る前の動き）。 */
function sweepOnAll(histories: readonly FeatureHistory[], target: FeatureId): string {
  const prepared = prepare(histories, target);
  return dump(sweepTargetFromHistories(prepared, prepared.map(() => true), target, calendar));
}

/** 絞った結果。 */
function sweepNarrowed(histories: readonly FeatureHistory[], target: FeatureId): string {
  const prepared = prepare(histories, target);
  return dump(
    sweepTargetFromHistories(prepared, seriesInvolvedInDeletion(prepared, target), target, calendar),
  );
}

/** 対象の地物を錨に持つ系列だけを束に載せた結果（絞りすぎの見本）。 */
function sweepTargetSeriesOnly(histories: readonly FeatureHistory[], target: FeatureId): string {
  const prepared = prepare(histories, target);
  const involved = prepared.map((h) =>
    h.series.entries.some((e) => e.anchor.snapshot.features.some((f) => f.id === target)),
  );
  return dump(sweepTargetFromHistories(prepared, involved, target, calendar));
}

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

function expectSameForEveryTarget(histories: readonly FeatureHistory[]): void {
  for (const target of allIds(histories)) {
    expect(sweepNarrowed(histories, target), `対象 ${String(target)}`).toBe(
      sweepOnAll(histories, target),
    );
    // 入口（居候の起こしと、一部の年から外れた集約地物の後始末と、どの年からも消えた地物への参照の掃除を含む）も、
    // 全系列を載せた掃除に同じ後始末と掃除を当てた系列を返す。後始末は形を無くす確定と同じ 1 本で、壊れた系列（始まりの重なる錨・循環・同じ id の写し）では計画と
    // 記録が食い違って投げることがある（U44）。読み込みの検査を通らない形なので、両方が同じに投げることまでを比べる。
    const prepared = prepare(histories, target);
    const swept = sweepTargetFromHistories(prepared, prepared.map(() => true), target, calendar);
    expect(outcome(() => deleteFeatureFromHistories(histories, target, calendar)?.histories ?? null)).toBe(
      outcome(() =>
        swept === null
          ? null
          : scrubReferencesToVanished(prepared, settlePartlyVanished(prepared, swept, target, calendar)),
      ),
    );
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

/** 関係の無い最上位の面を 3 件（錨が複数あるもの・終わりのあるものを含む）。 */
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
    history('G', [{ year: 1000, features: [aggregate('G', ['F'])], vertices: [] }]),
    history('F', [{ year: 1000, features: [aggregate('F', ['a'], 'G')], vertices: [] }]),
    plainLeaf('a', 0, [1000, 1200], 'F'),
    ...bystanders(),
  ],

  '集約地物の錨に居候する子と、自分の系列を持つ子の混在': () => {
    const entries = [1000, 1200].map((year) => {
      const a = leafTile('a', 0, 0, 10, 10, 'P');
      const b = leafTile('b', 10, 0, 10, 10, 'P');
      return {
        year,
        features: [aggregate('P', ['a', 'b', 'c']), a.feature, b.feature],
        vertices: [...a.vertices, ...b.vertices],
      };
    });
    return [history('P', entries), plainLeaf('c', 20, [1000, 1100], 'P'), ...bystanders()];
  },

  '対象と関係の無い、もとから子の居ない集約地物': () => [
    plainLeaf('T', 0, [1000]),
    history('E', [{ year: 1000, features: [aggregate('E', [])], vertices: [] }]),
    ...bystanders(),
  ],

  '始まりの年には子が居らず、区間の途中から子が入る集約地物': () => [
    history('F', [{ year: 1100, features: [aggregate('F', ['a', 'b'])], vertices: [] }]),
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
        { year: 1200, features: [aggregate('F', ['a', 'b'])], vertices: [] },
        { year: 1400, features: [aggregate('F', ['b'])], vertices: [] },
      ]),
      history('a', [{ year: 1200, end: 1400, features: [a.feature], vertices: a.vertices }]),
      plainLeaf('b', 10, [1200], 'F'),
      ...bystanders(),
    ];
  },

  '同じ id の地物が 2 つの系列にある（片方は親つき、片方は最上位）': () => {
    const inside = leafTile('d', 0, 0, 10, 10, 'P');
    return [
      history('P', [{ year: 1000, features: [aggregate('P', ['d']), inside.feature], vertices: inside.vertices }]),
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
      history('F', [{ year: 1000, features: [aggregate('F', ['c'])], vertices: [] }]),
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

describe('束に載せる系列を絞っても、全系列を載せたときと同じ結果になる（B177）', () => {
  for (const [name, build] of Object.entries(SCENES)) {
    it(name, () => {
      expectSameForEveryTarget(build());
    });
  }

  it('比べ方の確かめ: 対象の系列だけに絞ると、関係の無い集約地物の扱いが変わって違う結果になる', () => {
    const emptyAggregate = SCENES['対象と関係の無い、もとから子の居ない集約地物']!();
    expect(sweepTargetSeriesOnly(emptyAggregate, fid('T'))).not.toBe(sweepOnAll(emptyAggregate, fid('T')));
    const chain = SCENES['連鎖: ただ 1 件の子を消すと集約地物が消え、その上の集約地物も消える（2 段）']!();
    expect(sweepTargetSeriesOnly(chain, fid('a'))).not.toBe(sweepOnAll(chain, fid('a')));
  });

  it('でたらめに組んだ系列（階層・居候・同じ id の写し・壊れた系列を含む）でも同じ', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 31 - 1 }), (seed) => {
        expectSameForEveryTarget(randomHistories(seed));
      }),
      { numRuns: 300 },
    );
  });
});

describe('関わらない系列は束に載せず、そのまま返す（B177）', () => {
  it('最上位の面 200 件から 1 件を消すと、関わるのは対象の系列だけで、残りは同じ系列をそのまま返す', () => {
    const histories: FeatureHistory[] = [];
    for (let i = 0; i < 200; i += 1) histories.push(plainLeaf(`L${String(i)}`, i * 20, [1000, 1100, 1200]));
    const target = fid('L7');

    const involved = seriesInvolvedInDeletion(histories, target);
    expect(involved.filter(Boolean)).toHaveLength(1);
    expect(involved[7]).toBe(true);

    const out = deleteFeatureFromHistories(histories, target, calendar)!;
    expect(out.histories).toHaveLength(199);
    const kept = histories.filter((h) => h.featureId !== target);
    out.histories.forEach((h, i) => {
      expect(h).toBe(kept[i]);
    });
    expect([...out.deleted]).toEqual([target]);
  });

  it('入口の答えを値で固定する: ただ 1 件の子を消すと集約地物も消え、関係の無い面は残る', () => {
    // 上の比べる検査は、絞った結果と全部を載せた結果が同じことしか見ない（両方が同じように
    // 壊れても通る）。ここは系列・消えた地物・残った地物を値で持つ。
    const histories = [
      history('F', [{ year: 1000, features: [aggregate('F', ['T'])], vertices: [] }]),
      plainLeaf('T', 0, [1000], 'F'),
      plainLeaf('S', 40, [1000]),
    ];
    const out = deleteFeatureFromHistories(histories, fid('T'), calendar)!;
    expect(out.histories.map((h) => h.featureId)).toEqual([fid('S')]);
    expect(out.histories[0]).toBe(histories[2]);
    expect([...out.deleted].sort()).toEqual([fid('F'), fid('T')]);
    expect([...out.survived]).toEqual([fid('S')]);
  });

  it('集約地物と、親を持つ地物の系列は関わる（親として指されるだけの面は関わらない）', () => {
    const histories = [
      plainLeaf('T', 0, [1000]),
      history('F', [{ year: 1000, features: [aggregate('F', ['c'])], vertices: [] }]),
      plainLeaf('c', 20, [1000], 'F'),
      plainLeaf('親の面', 40, [1000]),
      plainLeaf('面の子', 60, [1000], '親の面'),
      plainLeaf('Z', 80, [1000]),
    ];
    expect(seriesInvolvedInDeletion(histories, fid('T'))).toEqual([true, true, true, false, true, false]);
  });
});
