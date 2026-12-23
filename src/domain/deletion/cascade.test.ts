// 全部の年からの削除で、対象のほかに居なくなる集約地物の数え方（`deletionCascadeBetween`）の検査（B293）。
//
// 固定すること: 数えるのは**確定の結果の記録**（`deleteFeatureFromHistories` が返すもの）と削除の前の記録の、存在の
// 差である。歴史の錨ごとの掃除の結果だけを読んでいた間は、後始末で一緒に居なくなる上位領域の上位領域を言わなかった。
// 一部の年だけ居なくなる集約地物は、居続ける年が古い側・新しい側のどちらにあるかも同じ差から読む（B484）。

import { describe, expect, it } from 'vitest';

import { FEATURE_KIND } from '../feature';
import { existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';

import { deleteFeatureFromHistories } from './bundle';
import { deletionCascadeBetween, REMAINING_SIDE, type DeletionCascade } from './cascade';
import { aggregate, fid, history, leafTile, randomHistories } from './fixtures';

const calendar = getCalendar('gregorian');
/** でたらめな系列（`randomHistories`）の境の年を全部またぐ、25 年刻みの年（975〜1775 年）。 */
const PROBE_YEARS: readonly number[] = Array.from({ length: 33 }, (_, i) => 975 + i * 25);

/** 確定と同じ 1 本で削除し、その結果から連鎖を数える。 */
function cascadeOfDeleting(histories: readonly FeatureHistory[], target: string): DeletionCascade {
  const out = deleteFeatureFromHistories(histories, fid(target), calendar);
  if (out === null) throw new Error('対象が居ない');
  return deletionCascadeBetween(histories, out.histories, fid(target), calendar);
}

function existsSomewhere(histories: readonly FeatureHistory[], id: FeatureId): boolean {
  return existenceIntervals(existenceIndexOf(histories, calendar), id).length > 0;
}

describe('削除の連鎖は、確定の結果の記録から数える（B293）', () => {
  // 現状.md の B293 の例: A・B を束ねる P、P だけを束ねる U。2999 年に B が最上位へ移る。A を全部の年から削除すると、
  // 2999 年からの P は下位領域を全て失い、P だけを束ねる U も同じ年から居なくなる。
  function parentOfParent(): FeatureHistory[] {
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 20, 0, 10, 10, 'P');
    const bTop = leafTile('B', 20, 0, 10, 10);
    return [
      history('A', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
      history('B', [
        { year: 1000, features: [b.feature], vertices: b.vertices },
        { year: 2999, features: [bTop.feature], vertices: bTop.vertices },
      ]),
      history('P', [
        { year: 1000, features: [aggregate('P', ['A', 'B'], 'U')], vertices: [] },
        { year: 2999, features: [aggregate('P', ['A'], 'U')], vertices: [] },
      ]),
      history('U', [{ year: 1000, features: [aggregate('U', ['P'])], vertices: [] }]),
    ];
  }

  it('下位領域を全て失う上位領域 P に加えて、P だけを束ねる上位領域 U も「一部の年だけ居なくなる」に数える', () => {
    const histories = parentOfParent();
    const cascade = cascadeOfDeleting(histories, 'A');
    expect(cascade.autoRemovedIds).toEqual([]);
    expect(cascade.partlyRemoved).toEqual([
      { featureId: fid('P'), remains: REMAINING_SIDE.Older },
      { featureId: fid('U'), remains: REMAINING_SIDE.Older },
    ]);

    // 確定の結果でも、P と U は 2999 年から居ない（2998 年までは居る）。
    const after = deleteFeatureFromHistories(histories, fid('A'), calendar)!.histories;
    const index = existenceIndexOf(after, calendar);
    for (const id of ['P', 'U']) {
      expect(existenceIntervals(index, fid(id)).map((iv) => [iv.start.year, iv.end?.year ?? null])).toEqual([[1000, 2999]]);
    }
  });

  it('最後の下位領域を消すと、空になる集約地物は「どの年にも居なくなる」に数える', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const histories = [
      history('agg', [{ year: 0, features: [aggregate('agg', ['a'])], vertices: [] }]),
      history('a', [{ year: 0, features: [a.feature], vertices: a.vertices }]),
    ];
    expect(cascadeOfDeleting(histories, 'a')).toEqual({ autoRemovedIds: [fid('agg')], partlyRemoved: [] });
  });

  it('下位領域が残る集約地物は数えない', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const b = leafTile('b', 10, 0, 10, 10, 'agg');
    const histories = [
      history('agg', [{ year: 0, features: [aggregate('agg', ['a', 'b'])], vertices: [] }]),
      history('a', [{ year: 0, features: [a.feature], vertices: a.vertices }]),
      history('b', [{ year: 0, features: [b.feature], vertices: b.vertices }]),
    ];
    expect(cascadeOfDeleting(histories, 'a')).toEqual({ autoRemovedIds: [], partlyRemoved: [] });
  });

  // 上位領域 P の下位領域が年ごとに入れ替わる形。`spans` は下位領域ごとの、P の下に居る区間（終わりの無い区間は null）。
  function relay(spans: Readonly<Record<string, readonly (readonly [number, number | null])[]>>): FeatureHistory[] {
    const years = [...new Set(Object.values(spans).flatMap((list) => list.flatMap(([s, e]) => (e === null ? [s] : [s, e]))))].sort((x, y) => x - y);
    const childrenAt = (year: number): string[] =>
      Object.keys(spans).filter((id) => spans[id]!.some(([s, e]) => s <= year && (e === null || year < e)));
    const out: FeatureHistory[] = [
      history('P', years.map((year) => ({ year, features: [aggregate('P', childrenAt(year))], vertices: [] }))),
    ];
    Object.keys(spans).forEach((id, i) => {
      const tile = leafTile(id, i * 20, 0, 10, 10, 'P');
      out.push(
        history(id, spans[id]!.map(([year, end]) => ({
          year,
          ...(end === null ? {} : { end }),
          features: [tile.feature],
          vertices: tile.vertices,
        }))),
      );
    });
    return out;
  }

  it('居続ける年が、居なくなる年より新しい側だけなら「新しい側」と読む（B484）', () => {
    // A は 1000〜2000 年、B は 2000 年から。A を消すと、P は 1000〜2000 年に居なくなり、2000 年からは居続ける。
    const cascade = cascadeOfDeleting(relay({ A: [[1000, 2000]], B: [[2000, null]] }), 'A');
    expect(cascade.partlyRemoved).toEqual([{ featureId: fid('P'), remains: REMAINING_SIDE.Newer }]);
  });

  it('居続ける年が古い側と新しい側の両方にあれば「両方」と読む（B484）', () => {
    const cascade = cascadeOfDeleting(relay({ B: [[1000, 1200]], A: [[1200, 1400]], C: [[1400, null]] }), 'A');
    expect(cascade.partlyRemoved).toEqual([{ featureId: fid('P'), remains: REMAINING_SIDE.Both }]);
  });

  it('居なくなる年どうしの間にだけ居続けるときも「両方」と読む（古い側だけ・新しい側だけとは言わない。B484）', () => {
    const cascade = cascadeOfDeleting(relay({ A: [[1000, 1200], [1400, null]], B: [[1200, 1400]] }), 'A');
    expect(cascade.partlyRemoved).toEqual([{ featureId: fid('P'), remains: REMAINING_SIDE.Both }]);
  });

  it('居続ける年が古い側だけなら「古い側」と読む（B484）', () => {
    const cascade = cascadeOfDeleting(relay({ B: [[1000, 1500]], A: [[1500, null]] }), 'A');
    expect(cascade.partlyRemoved).toEqual([{ featureId: fid('P'), remains: REMAINING_SIDE.Older }]);
  });

  it('でたらめな系列のどの地物を消しても、数えたものは確定の結果と合う', () => {
    let auto = 0;
    let partly = 0;
    const sides = new Set<string>();
    // でたらめな系列の境の年は 1000〜1550 年の 50 年刻みなので、25 年刻みの年で区間を見れば、どの区間にも当たる。
    const yearsIn = (intervals: ReturnType<typeof existenceIntervals>): number[] =>
      PROBE_YEARS.filter((year) => intervals.some((iv) => iv.start.year <= year && (iv.end === null || year < iv.end.year)));
    for (let seed = 1; seed <= 300; seed += 1) {
      const histories = randomHistories(seed);
      const aggregateIds = new Set<FeatureId>();
      for (const h of histories) {
        for (const e of h.series.entries) {
          for (const f of e.anchor.snapshot.features) if (f.kind === FEATURE_KIND.Aggregate) aggregateIds.add(f.id);
        }
      }
      for (const { featureId: target } of histories) {
        let out: ReturnType<typeof deleteFeatureFromHistories>;
        try {
          out = deleteFeatureFromHistories(histories, target, calendar);
        } catch {
          continue; // 壊れた記録で確定が断る形（B295）は、数える結果が無い。
        }
        if (out === null) continue;
        const cascade = deletionCascadeBetween(histories, out.histories, target, calendar);
        const partlyIds = cascade.partlyRemoved.map((p) => p.featureId);
        const listed = new Set([...cascade.autoRemovedIds, ...partlyIds]);
        expect(listed.has(target)).toBe(false);
        // 確定の後の記録に 1 つも載っていない集約地物は、全部「どの年にも居なくなる」に載る（でたらめな系列では、
        // 自分の系列が落ちても、ほかの地物の系列に記録が残る集約地物がある。それは居続けるので数えない）。
        const recordedAfter = new Set<FeatureId>();
        for (const h of out.histories) {
          for (const e of h.series.entries) for (const f of e.anchor.snapshot.features) recordedAfter.add(f.id);
        }
        for (const id of aggregateIds) {
          if (id !== target && !recordedAfter.has(id)) expect(cascade.autoRemovedIds).toContain(id);
        }
        // 「どの年にも居なくなる」は確定の後どの年にも存在せず、「一部の年だけ」は確定の後もどこかの年に存在する。
        for (const id of cascade.autoRemovedIds) expect(existsSomewhere(out.histories, id)).toBe(false);
        for (const { featureId: id, remains } of cascade.partlyRemoved) {
          expect(existsSomewhere(out.histories, id)).toBe(true);
          const now = existenceIntervals(existenceIndexOf(out.histories, calendar), id);
          const was = existenceIntervals(existenceIndexOf(histories, calendar), id);
          expect(now).not.toEqual(was);
          // 居続ける年の側を、年を 1 つずつ見る別の数え方と比べる: 居なくなる年より古い年・新しい年に居続けるか。
          const lostYears = yearsIn(was).filter((year) => !yearsIn(now).includes(year));
          const keptYears = yearsIn(now);
          const older = keptYears.some((year) => year < Math.min(...lostYears));
          const newer = keptYears.some((year) => year > Math.max(...lostYears));
          const between = keptYears.some((year) => year > Math.min(...lostYears) && year < Math.max(...lostYears));
          expect(remains).toBe(
            between || (older && newer) ? REMAINING_SIDE.Both : newer ? REMAINING_SIDE.Newer : REMAINING_SIDE.Older,
          );
          sides.add(remains);
        }
        auto += cascade.autoRemovedIds.length;
        partly += cascade.partlyRemoved.length;
      }
    }
    // 比べ方の確かめ: どちらの形も実際に出る。
    expect(auto).toBeGreaterThan(0);
    expect(partly).toBeGreaterThan(0);
    expect([...sides].sort()).toEqual([REMAINING_SIDE.Both, REMAINING_SIDE.Newer, REMAINING_SIDE.Older].sort());
  });
});
