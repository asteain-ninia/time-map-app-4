import { existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
// 存続期間の編集が所属の記録を一緒に動かすことの検査（増分 7 の手直し 2 回目）。
//
// 固定するのは次のとおり。
//   1. 集約地物を終わらせると、直接の子はその年から最上位と読まれる（B191 段階 4: 記録の所属は
//      指したまま残り、所属を外す錨は増えない。実効の所属で見る）。
//   2. 子が後の年に別の親へ移っていたら、その所属は外さない（反証 #1 / GPT #2）。
//   3. 集約地物が後の年の錨で再び現れるなら、子はその年から元の所属に戻る（殻を作らない）。
//   4. 孫は最上位にしない（反証 #5）。
//   5. 自分の系列を持つ子を終わらせると、親の子の並びからその年以後は外れる（バグ狩り §3 / D1）。
//   6. 開始年を後ろへ動かした集約地物の、居なくなった年の子も最上位と読まれる（GPT #4 の例）。
//   7. 終わりのある錨を割っても、後ろの片が終わりを越えて続かない。
//   8. 押す前の板の数え上げ（`planEnding`）と確定は同じ結果になる。

import { describe, expect, it } from 'vitest';
import { effectiveStateAt } from '../promotion/materialize-over-time';
import { createIdGeneratorState } from '../id-generator';
import {
  applyAffiliationProposal,
  toAffiliationEditProposal,
} from '../editing/apply-affiliation-proposal';
import { buildAffiliationProposal } from './proposal';
import { parentExisting, parentNone } from './decision';

import { resolveAt, changeStart, deleteAnchor, hasGapAfter, setEnd, type AnchorSeries } from '../anchor-series';
import { withName } from '../attributes';
import { aggregate, anchorOf, eachInOwnSeries, fid, leafTile } from '../deletion/fixtures';
import { defaultDirectDomainName } from '../promotion/direct-domain';
import { createLeafFeature, isTopLevelByUser, withChosenParentId, withParentId, type Feature } from '../feature';
import { recordsLeftWithoutExistence } from '../hierarchy/fixtures-existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { checkConsistency } from '../persistence/consistency';
import type { DomainProject } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import {
  childrenPromotedByEnding,
  cutSeries,
  editFeatureInterval,
  emptyAggregateIntervals,
  endRunAt,
  insideAny,
  planEnding,
  tailEmptyCuts,
  presenceOf,
  subtractIntervals,
  syncAggregateChildIds,
  visibleRestoredChildren,
  type TimeInterval,
} from './interval-edit';

const calendar = getCalendar('gregorian');
const y = timePointYear;

/**
 * 材料を、どの地物も自分の歴史の錨を持つ形（ファイルを開いた後の形。B58）にする。集約地物の錨に子を並べて書き、
 * ここで子ごとの歴史の錨へ写す（錨の区切りはそのまま）。
 */
function aligned(histories: readonly FeatureHistory[]): readonly FeatureHistory[] {
  return eachInOwnSeries(histories, calendar);
}

function entryOf(id: string, year: number, features: readonly Feature[], vertices: Parameters<typeof anchorOf>[2], end: number | null = null) {
  return { anchor: anchorOf(`anchor-${id}-${year}`, features, vertices), start: y(year), end: end === null ? null : y(end) };
}

/**
 * その年に `id` が居れば、その **実効の**親（最上位と読まれるなら null）。居なければ undefined。
 * B191 段階 4 以後は、上位領域が居ない年も記録は指したままなので、生の `parentId` ではなく
 * 「指す先がその年に存在するか」で見る（存在しない年は最上位）。生の値そのものを見る検査は
 * {@link rawParentAt} を使う。
 */
function parentAt(histories: readonly FeatureHistory[], id: string, year: number): string | null | undefined {
  const raw = rawParentAt(histories, id, year);
  if (raw === undefined || raw === null) return raw;
  const present = insideAny(y(year), existenceIntervals(existenceIndexOf(histories, calendar), fid(raw)), calendar);
  return present ? raw : null;
}

/** その年に `id` が居れば、記録に書かれた生の親（書かれていなければ null）。居なければ undefined。 */
function rawParentAt(histories: readonly FeatureHistory[], id: string, year: number): string | null | undefined {
  for (const h of histories) {
    const r = resolveAt(h.series, y(year), calendar);
    if (r.kind !== 'present') continue;
    const f = r.entry.anchor.snapshot.features.find((x) => x.id === fid(id));
    if (f !== undefined) return f.parentId === undefined ? null : String(f.parentId);
  }
  return undefined;
}

/**
 * `id` の所属を `fromYear` 年から `parentId`（undefined なら最上位）に書き換えた材料。
 * B191 段階 4 以後は終わらせても子の記録に境目の錨が書かれないので、「終わらせた後に移した・
 * 最上位にした」形は、効いている記録をその年で割って作る。`chosen` は利用者が最上位にした印つき。
 */
function withParentFrom(
  histories: readonly FeatureHistory[],
  id: string,
  fromYear: number,
  parentId: FeatureId | undefined,
  chosen = false,
): readonly FeatureHistory[] {
  return histories.map((h) => {
    if (h.featureId !== fid(id)) return h;
    const entries: (typeof h.series.entries)[number][] = [];
    h.series.entries.forEach((e, i) => {
      const next = h.series.entries[i + 1];
      const rewritten = (startYear: number) => ({
        ...e,
        start: y(startYear),
        anchor: anchorOf(
          `${String(e.anchor.id)}-from-${startYear}`,
          e.anchor.snapshot.features.map((f) =>
            f.id === fid(id) ? (chosen ? withChosenParentId(f, parentId) : withParentId(f, parentId)) : f,
          ),
          [...e.anchor.snapshot.vertices.byId.values()],
        ),
      });
      if (e.start.year >= fromYear) {
        entries.push(rewritten(e.start.year));
        return;
      }
      entries.push(e);
      const coversFromYear =
        (next === undefined || next.start.year > fromYear) && (e.end === null || e.end.year > fromYear);
      if (coversFromYear) entries.push(rewritten(fromYear));
    });
    return { featureId: h.featureId, series: { entries } };
  });
}

function childIdsAt(histories: readonly FeatureHistory[], aggId: string, year: number): string[] | undefined {
  for (const h of histories) {
    const r = resolveAt(h.series, y(year), calendar);
    if (r.kind !== 'present') continue;
    const f = r.entry.anchor.snapshot.features.find((x) => x.id === fid(aggId));
    if (f !== undefined && f.kind === 'aggregate') return f.childIds.map(String).sort();
  }
  return undefined;
}

/** 「この年に終わったことにする」と同じ: その年から先の途切れずに続く記録をまとめて終わらせる。 */
function endHereAt(histories: readonly FeatureHistory[], id: string, year: number) {
  const own = histories.find((h) => h.featureId === fid(id))!;
  const r = resolveAt(own.series, y(year), calendar);
  if (r.kind !== 'present') throw new Error('absent');
  const anchorId = r.entry.anchor.id;
  return editFeatureInterval(histories, fid(id), (s: AnchorSeries) => endRunAt(s, fid(id), anchorId, y(year), calendar), calendar);
}

function endAt(histories: readonly FeatureHistory[], id: string, year: number) {
  const own = histories.find((h) => h.featureId === fid(id))!;
  const r = resolveAt(own.series, y(year), calendar);
  if (r.kind !== 'present') throw new Error('absent');
  const anchorId = r.entry.anchor.id;
  return editFeatureInterval(histories, fid(id), (s: AnchorSeries) => setEnd(s, anchorId, y(year), calendar), calendar);
}

/** 読み込みの検査の報告（履歴だけの入れ物。§5.39 のキャストはここ 1 か所）。 */
function reportOf(histories: readonly FeatureHistory[]) {
  return checkConsistency({ histories } as unknown as DomainProject, calendar);
}

function treeIssues(histories: readonly FeatureHistory[]): string[] {
  const report = reportOf(histories);
  return report.inconsistencies
    .filter((i) => i.kind === 'tree-topology')
    .map((i) => `${i.detail ?? ''}@${i.atTime?.year ?? '?'}:${i.featureIds.map(String).join(',')}`);
}

/** 集約地物 agg（1000 年〜、錨は `aggYears`）と子 a・b。どれも自分の歴史の錨を `aggYears` の年に持つ。 */
function nested(aggYears: readonly number[] = [1000]): readonly FeatureHistory[] {
  const a = leafTile('a', 0, 0, 10, 10, 'agg');
  const b = leafTile('b', 10, 0, 10, 10, 'agg', [a]);
  const agg = aggregate('agg', ['a', 'b']);
  return aligned([
    {
      featureId: fid('agg'),
      series: { entries: aggYears.map((year) => entryOf('agg', year, [agg, a.feature, b.feature], [...a.vertices, ...b.vertices])) },
    },
  ]);
}

describe('presenceOf / subtractIntervals', () => {
  it('終わりを打った区間が「居なくなる区間」になる', () => {
    const before = nested([1000, 1600])[0]!.series;
    const anchorId = before.entries[0]!.anchor.id;
    const ended = setEnd(before, anchorId, y(1500), calendar);
    if (!ended.ok) throw new Error('rejected');
    const lost = subtractIntervals(presenceOf(before, calendar), presenceOf(ended.series, calendar), calendar);
    expect(lost.map((iv) => [iv.start.year, iv.end?.year ?? null])).toEqual([[1500, 1600]]);
  });
});

describe('editFeatureInterval — 集約地物を終わらせる（決定 (2) と手直し 2 回目）', () => {
  it('子は、その年から最上位にする（前の年の所属は残る）', () => {
    const result = endAt(nested(), 'agg', 1500);
    if (!result.ok) throw new Error('rejected');
    expect(result.promoted.map(String).sort()).toEqual(['a', 'b']);
    expect(parentAt(result.histories, 'a', 1400)).toBe('agg');
    expect(parentAt(result.histories, 'a', 1500)).toBeNull();
    expect(parentAt(result.histories, 'b', 3000)).toBeNull();
    expect(parentAt(result.histories, 'agg', 1500)).toBeUndefined();
    expect(treeIssues(result.histories)).toEqual([]);
  });

  it('子が後の年に別の親へ移っていたら、その所属は外さない（反証 #1）', () => {
    // a は自分の系列を持つ: 1000 年は agg の子、1700 年から q の子。
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const b = leafTile('b', 10, 0, 10, 10, 'agg', [a]);
    const q = leafTile('qq', 50, 0, 10, 10);
    const histories: readonly FeatureHistory[] = aligned([
      { featureId: fid('agg'), series: { entries: [entryOf('agg', 1000, [aggregate('agg', ['a', 'b']), b.feature], b.vertices), entryOf('agg', 1700, [aggregate('agg', ['b']), b.feature], b.vertices)] } },
      { featureId: fid('q'), series: { entries: [entryOf('q', 1000, [aggregate('q', []), q.feature], q.vertices), entryOf('q', 1700, [aggregate('q', ['a']), q.feature], q.vertices)] } },
      { featureId: fid('a'), series: { entries: [entryOf('a', 1000, [a.feature], a.vertices), entryOf('a', 1700, [withParentId(a.feature, fid('q'))], a.vertices)] } },
    ]);
    const result = endAt(histories, 'agg', 1500);
    if (!result.ok) throw new Error('rejected');
    expect(parentAt(result.histories, 'a', 1600)).toBeNull();
    expect(parentAt(result.histories, 'a', 1700)).toBe('q');
    expect(parentAt(result.histories, 'a', 1400)).toBe('agg');
  });

  it('途切れの後に再び現れるなら、子はその年から元の所属に戻る（殻を作らない。手直し 3 回目で「途切れの後」だけに狭めた）', () => {
    // agg は [1000, 1400) と [1600, ∞) の 2 つの続き（1400〜1600 年は居ない＝途切れ）。
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const b = leafTile('b', 10, 0, 10, 10, 'agg', [a]);
    const agg = aggregate('agg', ['a', 'b']);
    const histories: readonly FeatureHistory[] = aligned([
      {
        featureId: fid('agg'),
        series: {
          entries: [
            entryOf('agg', 1000, [agg, a.feature, b.feature], [...a.vertices, ...b.vertices], 1400),
            entryOf('agg', 1600, [agg, a.feature, b.feature], [...a.vertices, ...b.vertices]),
          ],
        },
      },
    ]);
    const result = endHereAt(histories, 'agg', 1300);
    if (!result.ok) throw new Error('rejected');
    expect(parentAt(result.histories, 'a', 1350)).toBeNull();
    expect(parentAt(result.histories, 'a', 1600)).toBe('agg');
    expect(childIdsAt(result.histories, 'agg', 1600)).toEqual(['a', 'b']);
    expect(planEnding(histories, fid('agg'), y(1300), calendar)?.reappearsAt?.year).toBe(1600);
    expect(treeIssues(result.histories)).toEqual([]);
  });

  it('途切れずに続いている後ろの錨は一緒に終わり、再び現れない（再検証 #2 / 締め A）', () => {
    // 1000・1600 の 2 錨は途切れずに続いている（1000 の錨に終わりが無い）。
    const histories = nested([1000, 1600]);
    const plan = planEnding(histories, fid('agg'), y(1500), calendar);
    expect(plan?.reappearsAt).toBeNull();
    // 1600 年の錨は 1000 年と中身が同じ（帳簿の錨）なので、数える「中身の変わる記録」は 0 件（4 回目 #5）。
    expect(plan?.trimmedLaterRecords).toBe(0);
    const result = endHereAt(histories, 'agg', 1500);
    if (!result.ok) throw new Error('rejected');
    expect(parentAt(result.histories, 'agg', 1600)).toBeUndefined();
    expect(parentAt(result.histories, 'agg', 3000)).toBeUndefined();
    expect(parentAt(result.histories, 'a', 1600)).toBeNull();
    expect(parentAt(result.histories, 'b', 3000)).toBeNull();
    expect(treeIssues(result.histories)).toEqual([]);
  });

  it('孫は最上位にしない（中間の集約地物は子を保ったまま最上位と読まれる。反証 #5）', () => {
    const d = leafTile('d', 0, 0, 10, 10, 'c');
    const e = leafTile('e', 10, 0, 10, 10, 'c', [d]);
    const x = leafTile('x', 20, 0, 10, 10, 'p', [e]);
    const c = aggregate('c', ['d', 'e'], 'p');
    const p = aggregate('p', ['c', 'x']);
    const histories: readonly FeatureHistory[] = aligned([
      { featureId: fid('p'), series: { entries: [entryOf('p', 1000, [p, c, d.feature, e.feature, x.feature], [...d.vertices, ...e.vertices, ...x.vertices])] } },
    ]);
    const result = endAt(histories, 'p', 1500);
    if (!result.ok) throw new Error('rejected');
    expect(result.promoted.map(String).sort()).toEqual(['c', 'x']);
    expect(parentAt(result.histories, 'c', 1600)).toBeNull();
    expect(parentAt(result.histories, 'd', 1600)).toBe('c');
    expect(parentAt(result.histories, 'e', 1600)).toBe('c');
    expect(childIdsAt(result.histories, 'c', 1600)).toEqual(['d', 'e']);
    expect(childrenPromotedByEnding(histories, fid('p'), y(1500), calendar).map(String).sort()).toEqual(['c', 'x']);
    expect(treeIssues(result.histories)).toEqual([]);
  });

  it('前の年の錨でだけ子だった地物は数えない', () => {
    const base = nested();
    const own = base.find((h) => h.featureId === fid('a'))!;
    // a を 1200 年から最上位にしておく（それ以後は agg の子ではない）。
    const detached: readonly FeatureHistory[] = base.map((h) =>
      h === own
        ? { featureId: fid('a'), series: { entries: [...own.series.entries, { ...own.series.entries[0]!, anchor: anchorOf('anchor-a-1200', [withParentId(own.series.entries[0]!.anchor.snapshot.features[0]!, undefined)], [...own.series.entries[0]!.anchor.snapshot.vertices.byId.values()]), start: y(1200) }] } }
        : h,
    );
    expect(childrenPromotedByEnding(detached, fid('agg'), y(1500), calendar).map(String)).toEqual(['b']);
  });
});

describe('editFeatureInterval — 子を終わらせる・開始年を動かす', () => {
  /** agg（自分の系列）と、自分の系列を持つ子 a・b（どちらも 1000 年から agg の子）。 */
  function federation(): readonly FeatureHistory[] {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const b = leafTile('b', 10, 0, 10, 10, 'agg', [a]);
    return [
      { featureId: fid('agg'), series: { entries: [entryOf('agg', 1000, [aggregate('agg', ['a', 'b'])], [])] } },
      { featureId: fid('a'), series: { entries: [entryOf('a', 1000, [a.feature], a.vertices)] } },
      { featureId: fid('b'), series: { entries: [entryOf('b', 1000, [b.feature], b.vertices)] } },
    ];
  }

  it('自分の系列を持つ子を終わらせると、親の子の並びからその年以後は外れる（D1）', () => {
    const result = endAt(federation(), 'a', 1200);
    if (!result.ok) throw new Error('rejected');
    expect(childIdsAt(result.histories, 'agg', 1100)).toEqual(['a', 'b']);
    expect(childIdsAt(result.histories, 'agg', 1200)).toEqual(['b']);
    expect(treeIssues(result.histories)).toEqual([]);
  });

  it('集約地物の開始年を後ろへ動かすと、居なくなった年の子は最上位と読まれる（GPT #4 の例）', () => {
    const base = federation();
    const anchorId = base[0]!.series.entries[0]!.anchor.id;
    const result = editFeatureInterval(base, fid('agg'), (s) => changeStart(s, anchorId, y(1200), calendar), calendar);
    if (!result.ok) throw new Error('rejected');
    expect(parentAt(result.histories, 'a', 1100)).toBeNull();
    expect(parentAt(result.histories, 'a', 1200)).toBe('agg');
    expect(treeIssues(result.histories)).toEqual([]);
  });

  it('終わりのある錨を割っても、後ろの片が終わりを越えて続かない', () => {
    // a は [1000, 1600) だけ居る。agg を 1500 で終わらせると a は 1500 から最上位、1600 で居なくなる。
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const histories: readonly FeatureHistory[] = aligned([
      { featureId: fid('agg'), series: { entries: [entryOf('agg', 1000, [aggregate('agg', ['a'])], [])] } },
      { featureId: fid('a'), series: { entries: [entryOf('a', 1000, [a.feature], a.vertices, 1600)] } },
    ]);
    const result = endAt(histories, 'agg', 1500);
    if (!result.ok) throw new Error('rejected');
    expect(parentAt(result.histories, 'a', 1550)).toBeNull();
    expect(parentAt(result.histories, 'a', 1600)).toBeUndefined();
    expect(parentAt(result.histories, 'a', 3000)).toBeUndefined();
  });

  it('入力を変えない（取り消しは構築時の根をそのまま戻す）', () => {
    const base = nested();
    const before = JSON.stringify(base.map((h) => h.series.entries.map((e) => e.anchor.snapshot.features.map((f) => [f.id, f.parentId ?? null]))));
    endAt(base, 'agg', 1500);
    expect(JSON.stringify(base.map((h) => h.series.entries.map((e) => e.anchor.snapshot.features.map((f) => [f.id, f.parentId ?? null]))))).toBe(before);
  });
});

describe('syncAggregateChildIds — 子の並びを時刻ごとの所属に揃える', () => {
  it('揃っていれば同一参照を返す', () => {
    const base = nested();
    expect(syncAggregateChildIds(base, [fid('agg')], calendar)).toBe(base);
  });

  it('区間の途中で子が抜けるなら、その年で錨を割る', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const histories: readonly FeatureHistory[] = aligned([
      { featureId: fid('agg'), series: { entries: [entryOf('agg', 1000, [aggregate('agg', ['a', 'b'])], [])] } },
      { featureId: fid('a'), series: { entries: [entryOf('a', 1000, [a.feature], a.vertices)] } },
      { featureId: fid('b'), series: { entries: [entryOf('b', 1000, [leafTile('b', 10, 0, 10, 10, 'agg', [a]).feature], leafTile('b', 10, 0, 10, 10, undefined, [a]).vertices, 1300)] } },
    ]);
    const synced = syncAggregateChildIds(histories, [fid('agg') as FeatureId], calendar);
    const agg = synced.find((h) => h.featureId === fid('agg'))!;
    expect(agg.series.entries.map((e) => e.start.year)).toEqual([1000, 1300]);
    expect(childIdsAt(synced, 'agg', 1200)).toEqual(['a', 'b']);
    expect(childIdsAt(synced, 'agg', 1300)).toEqual(['a']);
  });

  // B359: 確定の年（notBefore）より前の一覧は書かれたまま残す。確定の年をまたぐ錨は一覧揃え自身が
  // 確定の年で割る（合体の手順 2 で割られていない上位領域の代わり）。
  describe('notBefore — 確定の年より前の一覧は書かれたまま残す（B359）', () => {
    /** U の錨ごとの [開始年, 書かれた一覧（並び・重複そのまま）]。 */
    function writtenLists(histories: readonly FeatureHistory[]): [number, string[]][] {
      const u = histories.find((h) => h.featureId === fid('U'))!;
      return u.series.entries.map((e) => {
        const f = e.anchor.snapshot.features.find((x) => x.id === fid('U'))!;
        return [e.start.year, f.kind === 'aggregate' ? f.childIds.map(String) : []];
      });
    }

    function unionWith(listed: readonly string[], end: number | null = null): readonly FeatureHistory[] {
      const c = leafTile('C', 0, 0, 10, 10, 'U');
      return [
        { featureId: fid('U'), series: { entries: [entryOf('U', 1000, [aggregate('U', [...listed])], [], end)] } },
        { featureId: fid('C'), series: { entries: [entryOf('C', 1000, [c.feature], c.vertices, end)] } },
      ];
    }

    it('全部の子を揃える形・確定の年をまたぐ錨: 前の片は書かれたまま、後の片だけ揃える', () => {
      const synced = syncAggregateChildIds(unionWith([]), [fid('U')], calendar, undefined, { notBefore: y(3200) });
      expect(writtenLists(synced)).toEqual([
        [1000, []],
        [3200, ['C']],
      ]);
    });

    it('一部の子だけ揃える形・確定の年をまたぐ錨: 前の片は書かれたまま、後の片に足りない子が付く', () => {
      const v = leafTile('V', 0, 0, 10, 10, 'U');
      const n = leafTile('N', 10, 0, 10, 10, 'U', [v]);
      const histories: readonly FeatureHistory[] = [
        { featureId: fid('U'), series: { entries: [entryOf('U', 1000, [aggregate('U', ['V'])], [])] } },
        { featureId: fid('V'), series: { entries: [entryOf('V', 1000, [v.feature], v.vertices)] } },
        { featureId: fid('N'), series: { entries: [entryOf('N', 1000, [n.feature], n.vertices)] } },
      ];
      const only = new Map([[fid('U'), new Map<FeatureId, readonly TimeInterval[] | null>([[fid('N'), null]])]]);
      const synced = syncAggregateChildIds(histories, [fid('U')], calendar, only, { notBefore: y(3200) });
      expect(writtenLists(synced)).toEqual([
        [1000, ['V']],
        [3200, ['V', 'N']],
      ]);
    });

    it('整合した記録では錨が増えず、入力と同じ参照を返す', () => {
      const base = unionWith(['C']);
      expect(syncAggregateChildIds(base, [fid('U')], calendar, undefined, { notBefore: y(3200) })).toBe(base);
    });

    it('確定の年より前で終わる錨は触らない', () => {
      const base = unionWith([], 3000);
      const synced = syncAggregateChildIds(base, [fid('U')], calendar, undefined, { notBefore: y(3200) });
      expect(synced).toBe(base);
      expect(writtenLists(synced)).toEqual([[1000, []]]);
    });

    it('書かれた一覧の重複は、前の片では畳まない', () => {
      const synced = syncAggregateChildIds(unionWith(['C', 'C']), [fid('U')], calendar, undefined, {
        notBefore: y(3200),
      });
      expect(writtenLists(synced)).toEqual([
        [1000, ['C', 'C']],
        [3200, ['C']],
      ]);
    });
  });
});

describe('手直し 3 回目 — 途切れずに続く記録をまとめて終わらせる・後ろ側が空の集約地物を終わらせる', () => {
  /** 連邦 F（自分の系列）と、自分の系列を持つ州 a・b（どちらも 1200 年から F の子）。 */
  function federation(): readonly FeatureHistory[] {
    const a = leafTile('a', 0, 0, 10, 10, 'F');
    const b = leafTile('b', 10, 0, 10, 10, 'F', [a]);
    return [
      { featureId: fid('F'), series: { entries: [entryOf('F', 1200, [aggregate('F', ['a', 'b'])], [])] } },
      { featureId: fid('a'), series: { entries: [entryOf('a', 1200, [a.feature], a.vertices)] } },
      { featureId: fid('b'), series: { entries: [entryOf('b', 1200, [b.feature], b.vertices)] } },
    ];
  }
  function presentAt(histories: readonly FeatureHistory[], id: string, year: number): boolean {
    return parentAt(histories, id, year) !== undefined;
  }

  it('途切れの定義: 明示の終わりの後に間をあけて始まるときだけ途切れ（終わりの無い錨のあとは続いている）', () => {
    const a = leafTile('a', 0, 0, 10, 10);
    const continuous = [entryOf('a', 1000, [a.feature], a.vertices), entryOf('a', 1500, [a.feature], a.vertices)];
    const touching = [entryOf('a', 1000, [a.feature], a.vertices, 1500), entryOf('a', 1500, [a.feature], a.vertices)];
    const gapped = [entryOf('a', 1000, [a.feature], a.vertices, 1400), entryOf('a', 1500, [a.feature], a.vertices)];
    expect(hasGapAfter(continuous, 0, calendar)).toBe(false);
    expect(hasGapAfter(touching, 0, calendar)).toBe(false);
    expect(hasGapAfter(gapped, 0, calendar)).toBe(true);
  });

  it('再検証 #2 の再現: 州 a を 1500 年で終わらせて F が割られても、F を 1300 年で終わらせれば 1500 年に戻らない', () => {
    const r1 = endHereAt(federation(), 'a', 1500);
    if (!r1.ok) throw new Error('rejected');
    // F は子の並びを揃えるために 1500 年で割られている（帳簿の錨）。
    expect(r1.histories.find((h) => h.featureId === fid('F'))!.series.entries.length).toBe(2);
    const r2 = endHereAt(r1.histories, 'F', 1300);
    if (!r2.ok) throw new Error('rejected');
    expect(presentAt(r2.histories, 'F', 1250)).toBe(true);
    expect(presentAt(r2.histories, 'F', 1500)).toBe(false);
    expect(presentAt(r2.histories, 'F', 3000)).toBe(false);
    expect(parentAt(r2.histories, 'b', 1500)).toBeNull();
    expect(parentAt(r2.histories, 'b', 1250)).toBe('F');
    expect(treeIssues(r2.histories)).toEqual([]);
  });

  it('締め B: 終わらせる範囲の後ろの錨にだけ居る州は、自分の歴史の錨に最上位として残る', () => {
    // P の 1000 年の錨には a、1700 年の錨には a と「1600 年に加わった州」x が居る（x は 1700 年の錨にだけ居る）。
    const a = leafTile('a', 0, 0, 10, 10, 'P');
    const x = leafTile('x', 20, 0, 10, 10, 'P');
    const histories: readonly FeatureHistory[] = aligned([
      {
        featureId: fid('P'),
        series: {
          entries: [
            entryOf('P', 1000, [aggregate('P', ['a']), a.feature], a.vertices),
            entryOf('P', 1700, [aggregate('P', ['a', 'x']), a.feature, x.feature], [...a.vertices, ...x.vertices]),
          ],
        },
      },
    ]);
    const result = endHereAt(histories, 'P', 1500);
    if (!result.ok) throw new Error('rejected');
    // 1700 年の錨は P と一緒に終わるが、そこにだけ居た x の記録は x 自身の年表に残る（最上位）。
    expect(parentAt(result.histories, 'x', 1700)).toBeNull();
    expect(parentAt(result.histories, 'x', 3000)).toBeNull();
    expect(result.histories.some((h) => h.featureId === fid('x'))).toBe(true);
    expect(parentAt(result.histories, 'P', 1700)).toBeUndefined();
    expect(parentAt(result.histories, 'a', 1700)).toBeNull();
    expect(treeIssues(result.histories)).toEqual([]);
  });

  it('1-1: 州を全部同じ年で終わらせると、後ろ側が空になった連邦もその年から終わる（記録は前の年に残る）', () => {
    const r1 = endHereAt(federation(), 'a', 1400);
    if (!r1.ok) throw new Error('rejected');
    expect(r1.cascaded).toEqual([]);
    const plan = planEnding(r1.histories, fid('b'), y(1400), calendar);
    expect(plan?.cascaded.map((c) => [String(c.featureId), c.at.year])).toEqual([['F', 1400]]);
    const r2 = endHereAt(r1.histories, 'b', 1400);
    if (!r2.ok) throw new Error('rejected');
    expect(r2.cascaded.map((c) => String(c.featureId))).toEqual(['F']);
    expect(presentAt(r2.histories, 'F', 1300)).toBe(true);
    expect(childIdsAt(r2.histories, 'F', 1300)).toEqual(['a', 'b']);
    expect(presentAt(r2.histories, 'F', 1400)).toBe(false);
    const report = checkConsistency({ histories: r2.histories } as unknown as DomainProject, calendar);
    expect(report.inconsistencies).toEqual([]);
  });

  it('1-1 の連鎖: 帝国 G ＞ 連邦 F ＞ 州 a で、a を終わらせると F も G もその年から終わる', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'F');
    const histories: readonly FeatureHistory[] = aligned([
      { featureId: fid('G'), series: { entries: [entryOf('G', 1200, [aggregate('G', ['F'])], [])] } },
      { featureId: fid('F'), series: { entries: [entryOf('F', 1200, [aggregate('F', ['a'], 'G')], [])] } },
      { featureId: fid('a'), series: { entries: [entryOf('a', 1200, [a.feature], a.vertices)] } },
    ]);
    const result = endHereAt(histories, 'a', 1500);
    if (!result.ok) throw new Error('rejected');
    expect(result.cascaded.map((c) => [String(c.featureId), c.at.year]).sort()).toEqual([
      ['F', 1500],
      ['G', 1500],
    ]);
    expect(presentAt(result.histories, 'G', 1400)).toBe(true);
    expect(presentAt(result.histories, 'G', 1500)).toBe(false);
    expect(checkConsistency({ histories: result.histories } as unknown as DomainProject, calendar).inconsistencies).toEqual([]);
  });

  it('締め C: 最初から子が居ない集約地物・途中だけ空の集約地物は終わらせない', () => {
    const lonely: readonly FeatureHistory[] = aligned([
      { featureId: fid('L'), series: { entries: [entryOf('L', 1000, [aggregate('L', [])], [])] } },
    ]);
    // 編集の前から子が居ない（関係の無い編集）なら触らない。
    expect(tailEmptyCuts(lonely, fid('L'), calendar, lonely)).toEqual([]);
    expect(emptyAggregateIntervals(lonely, fid('L'), calendar)).toEqual([]);
    // 途中だけ空: a は [1200,1300)、b は 1400 から F の子。1300〜1400 年だけ子が居ない。
    const a = leafTile('a', 0, 0, 10, 10, 'F');
    const b = leafTile('b', 10, 0, 10, 10, 'F', [a]);
    const middle: readonly FeatureHistory[] = aligned([
      { featureId: fid('F'), series: { entries: [entryOf('F', 1200, [aggregate('F', ['a', 'b'])], [])] } },
      { featureId: fid('a'), series: { entries: [entryOf('a', 1200, [a.feature], a.vertices, 1300)] } },
      { featureId: fid('b'), series: { entries: [entryOf('b', 1400, [b.feature], b.vertices)] } },
    ]);
    expect(tailEmptyCuts(middle, fid('F'), calendar, middle)).toEqual([]);
    expect(emptyAggregateIntervals(middle, fid('F'), calendar).map((iv) => [iv.start.year, iv.end?.year ?? null])).toEqual([
      [1300, 1400],
    ]);
  });

  it('1-1: 子の開始年を親より前へ動かすと、親が居ない区間は最上位と読まれる（再検証 #1 の 2）', () => {
    const base = federation();
    const aAnchor = base.find((h) => h.featureId === fid('a'))!.series.entries[0]!.anchor.id;
    const result = editFeatureInterval(base, fid('a'), (s) => changeStart(s, aAnchor, y(1100), calendar), calendar);
    if (!result.ok) throw new Error('rejected');
    expect(parentAt(result.histories, 'a', 1150)).toBeNull();
    expect(parentAt(result.histories, 'a', 1200)).toBe('F');
    expect(checkConsistency({ histories: result.histories } as unknown as DomainProject, calendar).inconsistencies).toEqual([]);
  });

  it('続きの始まりで終わらせる（何も残らない）のは断る', () => {
    const histories = federation();
    const own = histories.find((h) => h.featureId === fid('a'))!;
    const anchorId = own.series.entries[0]!.anchor.id;
    expect(endRunAt(own.series, fid('a'), anchorId, y(1200), calendar).ok).toBe(false);
  });
});

describe('手直し 4 回目 — どの年にも子が居なくなる集約地物・後ろの別の所属・帳簿の錨・関係の無い空', () => {
  /** 州 a・b（1000 年から最上位、1200 年から連邦 F の子）と連邦 F（1200 年から）。 */
  function federatedAt1200(): readonly FeatureHistory[] {
    const a = leafTile('a', 0, 0, 10, 10);
    const b = leafTile('b', 10, 0, 10, 10, undefined, [a]);
    return [
      { featureId: fid('F'), series: { entries: [entryOf('F', 1200, [aggregate('F', ['a', 'b'])], [])] } },
      {
        featureId: fid('a'),
        series: { entries: [entryOf('a', 1000, [a.feature], a.vertices), entryOf('a', 1200, [withParentId(a.feature, fid('F'))], a.vertices)] },
      },
      {
        featureId: fid('b'),
        series: { entries: [entryOf('b', 1000, [b.feature], b.vertices), entryOf('b', 1200, [withParentId(b.feature, fid('F'))], b.vertices)] },
      },
    ];
  }
  const noIssues = (hs: readonly FeatureHistory[]) =>
    checkConsistency({ histories: hs } as unknown as DomainProject, calendar).inconsistencies;

  it('#1 Q2a: 連邦を作った年のうちに州を全部終わらせると、連邦は記録ごと無くなる（所属変更で全部外したときと同じ）', () => {
    const r1 = endHereAt(federatedAt1200(), 'a', 1200);
    if (!r1.ok) throw new Error('rejected');
    expect(r1.cascaded).toEqual([]);
    const plan = planEnding(r1.histories, fid('b'), y(1200), calendar);
    expect(plan?.cascaded.map((c) => [String(c.featureId), c.whole])).toEqual([['F', true]]);
    const r2 = endHereAt(r1.histories, 'b', 1200);
    if (!r2.ok) throw new Error('rejected');
    expect(r2.histories.some((h) => h.featureId === fid('F'))).toBe(false);
    expect(noIssues(r2.histories)).toEqual([]);
  });

  it('#1 Q2b: 州の連邦入りの錨を全部消すと、連邦は記録ごと無くなる', () => {
    const base = federatedAt1200();
    const aAnchor = base.find((h) => h.featureId === fid('a'))!.series.entries[1]!.anchor.id;
    const r1 = editFeatureInterval(base, fid('a'), (s) => deleteAnchor(s, aAnchor, calendar), calendar);
    if (!r1.ok) throw new Error('rejected');
    const bAnchor = r1.histories.find((h) => h.featureId === fid('b'))!.series.entries[1]!.anchor.id;
    const r2 = editFeatureInterval(r1.histories, fid('b'), (s) => deleteAnchor(s, bAnchor, calendar), calendar);
    if (!r2.ok) throw new Error('rejected');
    expect(r2.cascaded.map((c) => [String(c.featureId), c.whole])).toEqual([['F', true]]);
    expect(r2.histories.some((h) => h.featureId === fid('F'))).toBe(false);
    expect(noIssues(r2.histories)).toEqual([]);
  });

  /** 州 a（1000 年から最上位、1700 年から G の子）と G（1700 年から）。`withQ` なら G には q も居る。 */
  function laterG(withQ: boolean): readonly FeatureHistory[] {
    const a = leafTile('a', 0, 0, 10, 10);
    const q = leafTile('q', 30, 0, 10, 10, 'G');
    return aligned([
      { featureId: fid('G'), series: { entries: [entryOf('G', 1700, [aggregate('G', withQ ? ['a', 'q'] : ['a'])], [])] } },
      {
        featureId: fid('a'),
        series: { entries: [entryOf('a', 1000, [a.feature], a.vertices), entryOf('a', 1700, [withParentId(a.feature, fid('G'))], a.vertices)] },
      },
      ...(withQ ? [{ featureId: fid('q'), series: { entries: [entryOf('q', 1700, [q.feature], q.vertices)] } }] : []),
    ]);
  }

  it('#2 Q2c: 州を終わらせて後ろの記録が切り詰められると、別の連邦 G への所属が一緒に終わることを数える', () => {
    const histories = laterG(true);
    const plan = planEnding(histories, fid('a'), y(1400), calendar);
    expect(plan?.laterAffiliations.map((x) => [String(x.parentId), x.from.year])).toEqual([['G', 1700]]);
    expect(plan?.cascaded).toEqual([]);
    const r = endHereAt(histories, 'a', 1400);
    if (!r.ok) throw new Error('rejected');
    expect(childIdsAt(r.histories, 'G', 1800)).toEqual(['q']);
    expect(noIssues(r.histories)).toEqual([]);
  });

  it('#1・#2 Q2d: 1 人だけの連邦 G の州を、連邦入りより前の年で終わらせると、G は記録ごと無くなり、そう数える', () => {
    const histories = laterG(false);
    const plan = planEnding(histories, fid('a'), y(1400), calendar);
    expect(plan?.laterAffiliations.map((x) => String(x.parentId))).toEqual(['G']);
    expect(plan?.cascaded.map((c) => [String(c.featureId), c.whole])).toEqual([['G', true]]);
    const r = endHereAt(histories, 'a', 1400);
    if (!r.ok) throw new Error('rejected');
    expect(r.histories.some((h) => h.featureId === fid('G'))).toBe(false);
    expect(noIssues(r.histories)).toEqual([]);
  });

  it('#4 Q7: 関係の無い編集では、前から空だった集約地物に触らない', () => {
    // G{F, Z}: F・Z は 1600 年に G から出ている（G は 1600 年から子の居ない古い形）。
    const f = leafTile('Fx', 0, 0, 10, 10);
    const z = leafTile('Z', 10, 0, 10, 10, undefined, [f]);
    const histories: readonly FeatureHistory[] = aligned([
      { featureId: fid('G'), series: { entries: [entryOf('G', 1000, [aggregate('G', ['Fx', 'Z'])], [])] } },
      {
        featureId: fid('Fx'),
        series: { entries: [entryOf('Fx', 1000, [withParentId(f.feature, fid('G'))], f.vertices), entryOf('Fx', 1600, [f.feature], f.vertices)] },
      },
      {
        featureId: fid('Z'),
        series: { entries: [entryOf('Z', 1000, [withParentId(z.feature, fid('G'))], z.vertices), entryOf('Z', 1600, [z.feature], z.vertices)] },
      },
    ]);
    const r = endHereAt(histories, 'Z', 1800);
    if (!r.ok) throw new Error('rejected');
    expect(r.cascaded).toEqual([]);
    expect(parentAt(r.histories, 'G', 1700)).toBeNull();
  });

  it('#5: 一緒に終わる後ろの記録は、中身の変わる記録だけ数える（帳簿のために割られた錨は数えない）', () => {
    const a = leafTile('a', 0, 0, 10, 10);
    const renamed = { ...a.feature, attributes: { ...a.feature.attributes, name: '改名' } } as Feature;
    const histories: readonly FeatureHistory[] = aligned([
      {
        featureId: fid('a'),
        series: {
          entries: [
            entryOf('a', 1000, [a.feature], a.vertices),
            entryOf('a', 1500, [a.feature], a.vertices), // 帳簿の錨（中身が同じ）
            entryOf('a', 1700, [renamed], a.vertices), // 利用者の記録（改名）
          ],
        },
      },
    ]);
    expect(planEnding(histories, fid('a'), y(1400), calendar)?.trimmedLaterRecords).toBe(1);
  });

  it('#5: 形を無くした年の中身の無い錨（地物が載っていない）は、一緒に終わる後ろの記録に数えない（B287）', () => {
    const a = leafTile('a', 0, 0, 10, 10);
    const histories: readonly FeatureHistory[] = aligned([
      { featureId: fid('a'), series: { entries: [entryOf('a', 1000, [a.feature], a.vertices), entryOf('a', 3000, [], [])] } },
    ]);
    expect(planEnding(histories, fid('a'), y(2000), calendar)?.trimmedLaterRecords).toBe(0);
  });
});

// --- バグ狩り 2026-11-08-5 の 1-1: 終わらせた集約地物の終わりを外す・後ろへ延ばすと、下位領域を戻す ---------
//
// 所有者の裁定（2026-11-08）: 終わらせたときに最上位と読まれるようになった下位領域は、延ばした期間に元の上位領域の下へ戻る。
// その間に別の所へ移した下位領域は戻さない。延ばした期間の途中で下位領域が終わっていれば、居る間だけ戻す。

function allIssues(histories: readonly FeatureHistory[]): string[] {
  const report = reportOf(histories);
  return report.inconsistencies
    .filter((i) => i.kind === 'tree-topology' || i.kind === 'shape-preservation')
    .map((i) => `${i.kind}/${i.detail ?? ''}@${i.atTime?.year ?? '?'}:${i.featureIds.map(String).join(',')}`);
}

/** 集約地物 `id` の、その年に効いている錨に終わりを置き直す（`null` = 継続中にする）。 */
function setEndAt(histories: readonly FeatureHistory[], id: string, atYear: number, newEnd: number | null) {
  const own = histories.find((h) => h.featureId === fid(id))!;
  const r = resolveAt(own.series, y(atYear), calendar);
  if (r.kind !== 'present') throw new Error('absent');
  const anchorId = r.entry.anchor.id;
  return editFeatureInterval(
    histories,
    fid(id),
    (s: AnchorSeries) => setEnd(s, anchorId, newEnd === null ? null : y(newEnd), calendar),
    calendar,
  );
}

describe('editFeatureInterval — 終わらせた集約地物の終わりを外す・後ろへ延ばす（5 回目の 1-1）', () => {
  /** 子 a・b を持つ agg を 1500 年で終わらせた形（a・b は 1500 年から最上位と読まれる。記録は指したまま）。 */
  function endedNested(): readonly FeatureHistory[] {
    const ended = endAt(nested(), 'agg', 1500);
    if (!ended.ok) throw new Error('rejected');
    expect(allIssues(ended.histories)).toEqual([]);
    return ended.histories;
  }

  it('症状の出る入力: 終わりを外すと、延ばした区間で子が元の所属に戻り、記録の食い違いを作らない', () => {
    const result = setEndAt(endedNested(), 'agg', 1000, null);
    if (!result.ok) throw new Error('rejected');
    expect(result.restored.map((r) => String(r.featureId)).sort()).toEqual(['a', 'b']);
    expect(result.restored[0]!.from.year).toBe(1500);
    expect(parentAt(result.histories, 'a', 1600)).toBe('agg');
    expect(parentAt(result.histories, 'b', 3000)).toBe('agg');
    expect(childIdsAt(result.histories, 'agg', 1600)).toEqual(['a', 'b']);
    expect(allIssues(result.histories)).toEqual([]);
  });

  it('症状の出ない入力: 末端地物を終わらせてから終わりを外しても、何も戻すものは無い', () => {
    const a = leafTile('a', 0, 0, 10, 10);
    const histories: readonly FeatureHistory[] = aligned([{ featureId: fid('a'), series: { entries: [entryOf('a', 1000, [a.feature], a.vertices)] } }]);
    const ended = endAt(histories, 'a', 1500);
    if (!ended.ok) throw new Error('rejected');
    const result = setEndAt(ended.histories, 'a', 1000, null);
    if (!result.ok) throw new Error('rejected');
    expect(result.restored).toEqual([]);
    expect(parentAt(result.histories, 'a', 1600)).toBeNull();
    expect(allIssues(result.histories)).toEqual([]);
  });

  it('終わりを後ろの年（1800 年）へ置き直すと、1500〜1800 年だけ戻る', () => {
    const result = setEndAt(endedNested(), 'agg', 1000, 1800);
    if (!result.ok) throw new Error('rejected');
    expect(parentAt(result.histories, 'a', 1700)).toBe('agg');
    expect(parentAt(result.histories, 'a', 1800)).toBeNull();
    expect(parentAt(result.histories, 'agg', 1800)).toBeUndefined();
    expect(allIssues(result.histories)).toEqual([]);
  });

  it('その間に別の上位領域へ移した子は戻さず、子の並びからも外す', () => {
    // 終わらせた後、a を 1500 年から q の下へ移した形（段階 4 以後は終わらせた境目の錨が
    // a の記録に無いので、移した年で割って作る）。
    const q = leafTile('qq', 50, 0, 10, 10);
    const moved = withParentFrom(endedNested(), 'a', 1500, fid('q'));
    const withQ: readonly FeatureHistory[] = aligned([
      ...moved,
      { featureId: fid('q'), series: { entries: [entryOf('q', 1500, [aggregate('q', ['a']), q.feature], q.vertices)] } },
    ]);
    expect(allIssues(withQ)).toEqual([]);
    const result = setEndAt(withQ, 'agg', 1000, null);
    if (!result.ok) throw new Error('rejected');
    expect(result.restored.map((r) => String(r.featureId))).toEqual(['b']);
    expect(parentAt(result.histories, 'a', 1600)).toBe('q');
    expect(parentAt(result.histories, 'b', 1600)).toBe('agg');
    expect(childIdsAt(result.histories, 'agg', 1600)).toEqual(['b']);
    expect(allIssues(result.histories)).toEqual([]);
  });

  it('延ばした期間の途中で子が終わっていれば、居る間だけ戻す。子が全部居なくなった年からは末端地物として続く（B74）', () => {
    const base = endedNested();
    const aEnded = endAt(base, 'a', 1700);
    if (!aEnded.ok) throw new Error('rejected');
    const result = setEndAt(aEnded.histories, 'agg', 1000, null);
    if (!result.ok) throw new Error('rejected');
    expect(parentAt(result.histories, 'a', 1600)).toBe('agg');
    expect(parentAt(result.histories, 'a', 1700)).toBeUndefined();
    expect(childIdsAt(result.histories, 'agg', 1600)).toEqual(['a', 'b']);
    expect(childIdsAt(result.histories, 'agg', 1800)).toEqual(['b']);
    expect(allIssues(result.histories)).toEqual([]);

    const bEnded = endAt(aEnded.histories, 'b', 1700);
    if (!bEnded.ok) throw new Error('rejected');
    const both = setEndAt(bEnded.histories, 'agg', 1000, null);
    if (!both.ok) throw new Error('rejected');
    expect(childIdsAt(both.histories, 'agg', 1600)).toEqual(['a', 'b']);
    // 1700 年からは下位領域が 1 件も居ないので、直前の年（1500 年からの姿）の和の形の末端地物として続く（B74。
    // 所有者の答え 2026-12-10。前は「下位領域を全て失った集約地物」としてそこで終わっていた）。
    expect(parentAt(both.histories, 'agg', 1700)).toBeNull();
    expect(childIdsAt(both.histories, 'agg', 1700)).toBeUndefined();
    expect(both.leafPeriods.map((p) => `${String(p.featureId)}@${String(p.interval.start.year)}/${p.source}`)).toEqual(['agg@1700/preceding']);
    expect(both.cascaded).toEqual([]);
    expect(allIssues(both.histories)).toEqual([]);
  });

  it('延ばした期間に戻せる子が 1 件も居なければ、延ばした期間の全部が末端地物になる（B74。前は断っていた）', () => {
    // 終わらせた後に、a・b の 1500 年からの記録を無くした形（1500 年ちょうどからは居ない）。
    const gone = endedNested().map((h) =>
      h.featureId === fid('a') || h.featureId === fid('b')
        ? { featureId: h.featureId, series: cutSeries(h.series, h.featureId, [{ start: y(1500), end: null }], calendar) }
        : h,
    );
    expect(parentAt(gone, 'a', 1500)).toBeUndefined();
    const result = setEndAt(gone, 'agg', 1000, null);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    expect(result.restored).toEqual([]);
    expect(result.leafPeriods.map((p) => `${String(p.interval.start.year)}-${String(p.interval.end?.year ?? '')}@${String(p.shapeAt.year)}`)).toEqual(['1500-@1000']);
    expect(parentAt(result.histories, 'agg', 3000)).toBeNull();
    expect(allIssues(result.histories)).toEqual([]);
  });

  it('多段: 帝国 G ＞ 連邦 agg ＞ 州 a・b で、G の終わりを外すと agg だけが G の下へ戻り、a・b は agg の下のまま', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const b = leafTile('b', 10, 0, 10, 10, 'agg', [a]);
    const histories: readonly FeatureHistory[] = aligned([
      {
        featureId: fid('G'),
        series: { entries: [entryOf('G', 1000, [aggregate('G', ['agg']), aggregate('agg', ['a', 'b'], 'G'), a.feature, b.feature], [...a.vertices, ...b.vertices])] },
      },
    ]);
    const ended = endAt(histories, 'G', 1500);
    if (!ended.ok) throw new Error('rejected');
    expect(ended.promoted.map(String)).toEqual(['agg']);
    expect(parentAt(ended.histories, 'a', 1600)).toBe('agg');
    const result = setEndAt(ended.histories, 'G', 1000, null);
    if (!result.ok) throw new Error('rejected');
    expect(result.restored.map((r) => String(r.featureId))).toEqual(['agg']);
    expect(parentAt(result.histories, 'agg', 1600)).toBe('G');
    expect(parentAt(result.histories, 'a', 1600)).toBe('agg');
    expect(childIdsAt(result.histories, 'G', 1600)).toEqual(['agg']);
    expect(allIssues(result.histories)).toEqual([]);
  });

  it('後の錨の開始を前の記録の終わりまで前へ動かしても、増えた区間で子の所属は変えない（GPT の審査 2）', () => {
    // P は 1000〜1500 年に子 A、2000 年から子 B。B は 2000 年より前は最上位（自分の系列）。
    // P の 2000 年の錨の開始を 1500 年へ動かす: 増えた 1500〜2000 年は前の終わりに接するが、延ばしたのではない。
    // 増えた区間は下位領域が居ないので末端地物にする区間（B74）で、形の元の B がそこに最上位で居るので、開始年を
    // 動かさずに断る（質問 b。README の B-2 の仮決定 4）。B を戻して確定することはしない。
    const a = leafTile('a', 0, 0, 10, 10, 'P');
    const b = leafTile('b', 10, 0, 10, 10, undefined, [a]);
    const histories: readonly FeatureHistory[] = aligned([
      {
        featureId: fid('P'),
        series: {
          entries: [
            entryOf('P', 1000, [aggregate('P', ['a']), a.feature], a.vertices, 1500),
            entryOf('P', 2000, [aggregate('P', ['b'])], []),
          ],
        },
      },
      { featureId: fid('b'), series: { entries: [entryOf('b', 1000, [b.feature], b.vertices), entryOf('b', 2000, [withParentId(b.feature, fid('P'))], b.vertices)] } },
    ]);
    expect(allIssues(histories)).toEqual([]);
    const own = histories.find((h) => h.featureId === fid('P'))!;
    const anchorId = own.series.entries[1]!.anchor.id;
    const result = editFeatureInterval(histories, fid('P'), (s: AnchorSeries) => changeStart(s, anchorId, y(1500), calendar), calendar);
    expect(result.ok ? 'ok' : result.reason?.code).toBe('leafPeriodChildrenPresent');

    // B が 2000 年より前に居なければ、増えた区間は 2000 年の形の末端地物になり、子の所属は変えない。
    const later = histories.map((h) =>
      h.featureId === fid('b') ? { featureId: h.featureId, series: { entries: h.series.entries.slice(1) } } : h,
    );
    const moved = editFeatureInterval(later, fid('P'), (s: AnchorSeries) => changeStart(s, anchorId, y(1500), calendar), calendar);
    if (!moved.ok) throw new Error(JSON.stringify(moved.reason));
    expect(moved.restored).toEqual([]);
    expect(moved.leafPeriods.map((p) => `${String(p.interval.start.year)}-${String(p.interval.end?.year ?? '')}/${p.source}`)).toEqual(['1500-2000/following']);
    expect(parentAt(moved.histories, 'b', 1700)).toBeUndefined();
    expect(allIssues(moved.histories)).toEqual([]);
  });

  it('延ばした期間の途中の空は末端地物にする。形の元の子が別の上位領域の下に居れば断る（途中の空。GPT の審査 1・B74）', () => {
    // P は 1000〜1500 年に子 A（1500 年から別の上位領域 Q へ）、2000 年から子 B。P の最初の錨の終わりを外す。
    const a = leafTile('a', 0, 0, 10, 10, 'P');
    const b = leafTile('b', 10, 0, 10, 10, 'P', [a]);
    const q = leafTile('qq', 50, 0, 10, 10);
    const histories: readonly FeatureHistory[] = aligned([
      {
        featureId: fid('P'),
        series: {
          entries: [
            entryOf('P', 1000, [aggregate('P', ['a'])], [], 1500),
            entryOf('P', 2000, [aggregate('P', ['b']), b.feature], b.vertices),
          ],
        },
      },
      { featureId: fid('a'), series: { entries: [entryOf('a', 1000, [a.feature], a.vertices), entryOf('a', 1500, [withParentId(a.feature, fid('Q'))], a.vertices)] } },
      { featureId: fid('Q'), series: { entries: [entryOf('Q', 1500, [aggregate('Q', ['a']), q.feature], q.vertices)] } },
    ]);
    expect(allIssues(histories)).toEqual([]);
    // 1500〜2000 年は下位領域が居ないので直前の年（A が居た年）の形の末端地物にするが、A はその期間に Q の下に居る
    // ので、写すと重なる。終わりの側でも質問 b と同じく断る（進め役の決定。終わりの側の文で言う）。
    const result = setEndAt(histories, 'P', 1000, null);
    expect(result.ok ? 'ok' : result.reason?.code).toBe('leafPeriodFormerChildrenPresent');
  });

  // --- B184: 終わらせたあとで利用者が所属変更で「最上位へ」にした下位領域は戻さない（所有者の答え 2026-11-08「よくある」） ---
  //
  // 段階 4 以前の旧記録では、終わらせたときに最上位になった記録と、利用者が最上位にした記録は、どちらも
  // 親が無い形で同じだったので、「利用者が最上位にした」印（`topLevelByUser`。所属変更の確定と後の記録への
  // 引き継ぎが書く）で見分ける。段階 4 以後は終わらせても指したままなので、印つき最上位だけが戻らない。

  /** 終わらせたあとで、利用者が `id` を `fromYear` 以降の記録で「最上位へ」にした形（所属変更が書く印つきの記録）。 */
  function chosenTopFrom(histories: readonly FeatureHistory[], id: string, fromYear: number): readonly FeatureHistory[] {
    return withParentFrom(histories, id, fromYear, undefined, true);
  }

  function markedAt(histories: readonly FeatureHistory[], id: string, year: number): boolean | undefined {
    for (const h of histories) {
      const r = resolveAt(h.series, y(year), calendar);
      if (r.kind !== 'present') continue;
      const f = r.entry.anchor.snapshot.features.find((x) => x.id === fid(id));
      if (f !== undefined) return isTopLevelByUser(f);
    }
    return undefined;
  }

  it('B184 症状の出る入力: 利用者が「最上位へ」にした子（印つき）は戻さず、子の並びからも外す。印の無い子は戻る', () => {
    const marked = chosenTopFrom(endedNested(), 'a', 1500);
    expect(markedAt(marked, 'a', 1600)).toBe(true);
    expect(markedAt(marked, 'b', 1600)).toBe(false);
    expect(allIssues(marked)).toEqual([]);
    const result = setEndAt(marked, 'agg', 1000, null);
    if (!result.ok) throw new Error('rejected');
    expect(result.restored.map((r) => String(r.featureId))).toEqual(['b']);
    expect(parentAt(result.histories, 'a', 1600)).toBeNull();
    expect(markedAt(result.histories, 'a', 1600)).toBe(true);
    expect(parentAt(result.histories, 'b', 1600)).toBe('agg');
    expect(markedAt(result.histories, 'b', 1600)).toBe(false);
    expect(childIdsAt(result.histories, 'agg', 1600)).toEqual(['b']);
    expect(allIssues(result.histories)).toEqual([]);
  });

  it('B184: 延ばした期間の子が全部「利用者が最上位にした」なら、戻せる子が居ない。末端地物にすると写す形がその子と重なるので断る（B74）', () => {
    const marked = chosenTopFrom(chosenTopFrom(endedNested(), 'a', 1500), 'b', 1500);
    const result = setEndAt(marked, 'agg', 1000, null);
    expect(result.ok ? 'ok' : result.reason?.code).toBe('leafPeriodFormerChildrenPresent');
  });

  it('B184: 利用者が最上位にした年が延ばした期間の途中なら、その年の手前までだけ戻す', () => {
    // 1500 年で終わらせた agg。a は 2000 年の記録から利用者が「最上位へ」（1500〜2000 年は agg を指したまま）。
    const base = endedNested().map((h) => {
      if (h.featureId !== fid('a')) return h;
      const last = h.series.entries[h.series.entries.length - 1]!;
      const later = {
        ...last,
        anchor: anchorOf(`${String(last.anchor.id)}-2000`, last.anchor.snapshot.features, [...last.anchor.snapshot.vertices.byId.values()]),
        start: y(2000),
      };
      return { featureId: h.featureId, series: { entries: [...h.series.entries, later] } };
    });
    const marked = chosenTopFrom(base, 'a', 2000);
    const result = setEndAt(marked, 'agg', 1000, null);
    if (!result.ok) throw new Error('rejected');
    expect(result.restored.map((r) => String(r.featureId)).sort()).toEqual(['a', 'b']);
    expect(parentAt(result.histories, 'a', 1600)).toBe('agg');
    expect(parentAt(result.histories, 'a', 2000)).toBeNull();
    expect(markedAt(result.histories, 'a', 2000)).toBe(true);
    expect(childIdsAt(result.histories, 'agg', 1600)).toEqual(['a', 'b']);
    expect(childIdsAt(result.histories, 'agg', 2000)).toEqual(['b']);
    expect(allIssues(result.histories)).toEqual([]);
  });
});

describe('B191 段階 4 — 上位領域が居ない年のために所属を外す錨を書かない（所有者の裁定 2026-12-22）', () => {
  it('上位領域を終わらせても子の錨は増えず、所属は指したまま最上位と読まれる', () => {
    const before = nested();
    const result = endAt(before, 'agg', 1500);
    if (!result.ok) throw new Error('rejected');
    expect(result.promoted.map(String).sort()).toEqual(['a', 'b']);
    for (const id of ['a', 'b']) {
      const entries = result.histories.find((h) => h.featureId === fid(id))!.series.entries;
      // 所属を外す錨が割られて増えていない（開始年は元の 1000 年の 1 本だけ）。
      expect(entries.map((e) => e.start.year)).toEqual([1000]);
      expect(rawParentAt(result.histories, id, 1600)).toBe('agg');
      expect(parentAt(result.histories, id, 1600)).toBeNull();
    }
    expect(allIssues(result.histories)).toEqual([]);
  });

  it('終わらせた年より後に加わった子も、終わりを外すと戻り、知らせの restored に入る', () => {
    const ended = endAt(nested(), 'agg', 1500);
    if (!ended.ok) throw new Error('rejected');
    // c は agg が居ない 1700 年に加わり、agg を指している（延ばした錨の子の並びには居ない）。
    const c = leafTile('c', 20, 0, 10, 10, 'agg');
    const withC: readonly FeatureHistory[] = [
      ...ended.histories,
      { featureId: fid('c'), series: { entries: [entryOf('c', 1700, [c.feature], c.vertices)] } },
    ];
    expect(parentAt(withC, 'c', 1800)).toBeNull();
    const result = setEndAt(withC, 'agg', 1000, null);
    if (!result.ok) throw new Error('rejected');
    expect(result.restored.map((r) => [String(r.featureId), r.from.year])).toEqual([
      ['a', 1500],
      ['b', 1500],
      ['c', 1700],
    ]);
    expect(parentAt(result.histories, 'c', 1800)).toBe('agg');
    expect(childIdsAt(result.histories, 'agg', 1600)).toEqual(['a', 'b']);
    expect(childIdsAt(result.histories, 'agg', 1800)).toEqual(['a', 'b', 'c']);
    expect(allIssues(result.histories)).toEqual([]);
  });

  it('旧記録（所属を外す錨が書かれた形）から終わりを外すと、印なし最上位の子が書き戻って戻る', () => {
    const ended = endAt(nested(), 'agg', 1500);
    if (!ended.ok) throw new Error('rejected');
    // 段階 4 以前の記録: 終わらせた 1500 年から a・b の所属が外れた錨が書かれている（印なし）。
    const old = withParentFrom(withParentFrom(ended.histories, 'a', 1500, undefined), 'b', 1500, undefined);
    expect(rawParentAt(old, 'a', 1600)).toBeNull();
    const result = setEndAt(old, 'agg', 1000, null);
    if (!result.ok) throw new Error('rejected');
    expect(result.restored.map((r) => [String(r.featureId), r.from.year])).toEqual([
      ['a', 1500],
      ['b', 1500],
    ]);
    expect(rawParentAt(result.histories, 'a', 1600)).toBe('agg');
    expect(parentAt(result.histories, 'b', 3000)).toBe('agg');
    expect(childIdsAt(result.histories, 'agg', 1600)).toEqual(['a', 'b']);
    expect(allIssues(result.histories)).toEqual([]);
  });

  it('開始年を親より前へ動かしても錨は増えず、所属は指したまま最上位と読まれる', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const b = leafTile('b', 10, 0, 10, 10, 'agg', [a]);
    const base: readonly FeatureHistory[] = [
      { featureId: fid('agg'), series: { entries: [entryOf('agg', 1200, [aggregate('agg', ['a', 'b'])], [])] } },
      { featureId: fid('a'), series: { entries: [entryOf('a', 1200, [a.feature], a.vertices)] } },
      { featureId: fid('b'), series: { entries: [entryOf('b', 1200, [b.feature], b.vertices)] } },
    ];
    const aAnchor = base.find((h) => h.featureId === fid('a'))!.series.entries[0]!.anchor.id;
    const result = editFeatureInterval(base, fid('a'), (s) => changeStart(s, aAnchor, y(1100), calendar), calendar);
    if (!result.ok) throw new Error('rejected');
    const entries = result.histories.find((h) => h.featureId === fid('a'))!.series.entries;
    expect(entries.map((e) => e.start.year)).toEqual([1100]);
    expect(rawParentAt(result.histories, 'a', 1150)).toBe('agg');
    expect(parentAt(result.histories, 'a', 1150)).toBeNull();
    expect(parentAt(result.histories, 'a', 1200)).toBe('agg');
    expect(allIssues(result.histories)).toEqual([]);
  });
});

// --- B353: 形を無くした年の記録（中身の無い錨）が覆う年に、直轄領を上位領域の無いまま残さない -------------------
//
// 存続期間の編集で上位領域が居なくなる年には、その上位領域を指す直轄領も居ない（技術方針 §6.16。「この年に終わった
// ことにする」と合体（結合）の B345 と同じ）。形を無くした年の記録は、錨としては年を覆うが地物は載っていないので、
// 錨が覆う区間だけで「居なくなる区間」を数えると、その記録が延びて覆う年を数え落とす。

/**
 * 末端地物 B（0 年〜）の形を `vanishYear` 年に無くし（中身の無い錨）、`bornYear` 年に A を B の下へ移した形（B はその
 * 年から集約地物で、下位領域は A と直轄領 D）。どれも自分の歴史の錨を持つ。
 */
function vanishedThenBorn(vanishYear: number, bornYear: number): readonly FeatureHistory[] {
  const leafB = leafTile('B', 0, 0, 20, 10);
  const topA = leafTile('A', 20, 0, 10, 10, undefined, [leafB]);
  const d = leafTile('D', 0, 0, 20, 10, 'B');
  const a = leafTile('A', 20, 0, 10, 10, 'B', [d]);
  if (d.feature.kind !== 'leaf') throw new Error('leaf');
  // 直轄領の名前は既定の名前（上位領域の名前に付いて行く記録。B303）。
  const dd = createLeafFeature(
    d.feature.id,
    withName(d.feature.attributes, defaultDirectDomainName(aggregate('B', ['A', 'D']).attributes.name)),
    d.feature.color,
    d.feature.shape,
    { parentId: fid('B'), directDomain: true },
  );
  return [
    {
      featureId: fid('B'),
      series: {
        entries: [
          entryOf('B', 0, [leafB.feature], leafB.vertices),
          entryOf('B', vanishYear, [], []),
          entryOf('B', bornYear, [aggregate('B', ['A', 'D'])], []),
        ],
      },
    },
    { featureId: fid('A'), series: { entries: [entryOf('A', 0, [topA.feature], topA.vertices), entryOf('A', bornYear, [a.feature], a.vertices)] } },
    { featureId: fid('D'), series: { entries: [entryOf('D', bornYear, [dd], d.vertices)] } },
  ];
}

/**
 * B が 2500 年から集約地物（下位領域は A と直轄領 D）で、3000 年に形を無くした記録がある形（直轄領 D は 3000 年で
 * 終わる。上の材料の形を無くした記録の開始年を 3000 年へ動かした後の形）。
 */
function bornThenVanished(): readonly FeatureHistory[] {
  const leafB = leafTile('B', 0, 0, 20, 10);
  const topA = leafTile('A', 20, 0, 10, 10, undefined, [leafB]);
  const d = leafTile('D', 0, 0, 20, 10, 'B');
  const a = leafTile('A', 20, 0, 10, 10, 'B', [d]);
  if (d.feature.kind !== 'leaf') throw new Error('leaf');
  // 直轄領の名前は既定の名前（上位領域の名前に付いて行く記録。B303）。
  const dd = createLeafFeature(
    d.feature.id,
    withName(d.feature.attributes, defaultDirectDomainName(aggregate('B', ['A', 'D']).attributes.name)),
    d.feature.color,
    d.feature.shape,
    { parentId: fid('B'), directDomain: true },
  );
  return [
    {
      featureId: fid('B'),
      series: {
        entries: [
          entryOf('B', 0, [leafB.feature], leafB.vertices),
          entryOf('B', 2500, [aggregate('B', ['A', 'D'])], []),
          entryOf('B', 3000, [], []),
        ],
      },
    },
    { featureId: fid('A'), series: { entries: [entryOf('A', 0, [topA.feature], topA.vertices), entryOf('A', 2500, [a.feature], a.vertices)] } },
    { featureId: fid('D'), series: { entries: [entryOf('D', 2500, [dd], d.vertices, 3000)] } },
  ];
}

/** `id` の歴史の錨のうち、`year` 年に始まるものの id。 */
function anchorStartingAt(histories: readonly FeatureHistory[], id: string, year: number) {
  const entry = histories.find((h) => h.featureId === fid(id))?.series.entries.find((e) => e.start.year === year);
  if (entry === undefined) throw new Error(`${id} に ${String(year)} 年の錨が無い`);
  return entry.anchor.id;
}

/** 上位領域の記録が居ない年に、直轄領の記録が残っている年（今の存続期間の編集は切る。段 Q2-6 まで）。 */
function directDomainIssues(histories: readonly FeatureHistory[]): string[] {
  return recordsLeftWithoutExistence(histories, calendar)
    .filter((r) => r.detail === 'direct-domain-parent-absent')
    .map((r) => `${r.detail}@${String(r.year)}:${r.featureId}`);
}

describe('editFeatureInterval — 形を無くした年の記録が覆う年に、直轄領を残さない（B353）', () => {
  it('材料は食い違いを持たない', () => {
    expect(treeIssues(vanishedThenBorn(1500, 2500))).toEqual([]);
  });

  it('症状の出る入力: 集約地物になった年の歴史の錨を削除すると、直轄領も一緒に居なくなる', () => {
    const base = vanishedThenBorn(1500, 2500);
    const anchorId = anchorStartingAt(base, 'B', 2500);
    const result = editFeatureInterval(base, fid('B'), (s) => deleteAnchor(s, anchorId, calendar), calendar);
    if (!result.ok) throw new Error('rejected');
    expect(parentAt(result.histories, 'B', 2500)).toBeUndefined();
    expect(parentAt(result.histories, 'D', 2500)).toBeUndefined();
    expect(result.histories.some((h) => h.featureId === fid('D'))).toBe(false);
    expect(directDomainIssues(result.histories)).toEqual([]);
    expect(allIssues(result.histories)).toEqual([]);
  });

  it('形を無くした記録の開始年を、集約地物になった年へ動かしても、直轄領は残らない', () => {
    const base = vanishedThenBorn(1200, 3000);
    const anchorId = anchorStartingAt(base, 'B', 1200);
    const result = editFeatureInterval(base, fid('B'), (s) => changeStart(s, anchorId, y(3000), calendar), calendar);
    if (!result.ok) throw new Error('rejected');
    expect(parentAt(result.histories, 'B', 3000)).toBeUndefined();
    expect(parentAt(result.histories, 'D', 3000)).toBeUndefined();
    expect(directDomainIssues(result.histories)).toEqual([]);
    expect(allIssues(result.histories)).toEqual([]);
  });

  it('集約地物の開始年を後ろへ動かすと、形を無くした記録が延びて覆う年だけ直轄領が居なくなる（その後の年は残る）', () => {
    const base = vanishedThenBorn(1500, 2500);
    const anchorId = anchorStartingAt(base, 'B', 2500);
    const result = editFeatureInterval(base, fid('B'), (s) => changeStart(s, anchorId, y(3000), calendar), calendar);
    if (!result.ok) throw new Error('rejected');
    expect(parentAt(result.histories, 'B', 2600)).toBeUndefined();
    expect(parentAt(result.histories, 'D', 2600)).toBeUndefined();
    expect(parentAt(result.histories, 'D', 3000)).toBe('B');
    expect(directDomainIssues(result.histories)).toEqual([]);
    expect(allIssues(result.histories)).toEqual([]);
  });

  it('形を無くした記録の開始年を、集約地物の期間の途中へ動かすと、その年から直轄領も居なくなる（前の年は残る）', () => {
    const base = vanishedThenBorn(1500, 2500);
    const anchorId = anchorStartingAt(base, 'B', 1500);
    const result = editFeatureInterval(base, fid('B'), (s) => changeStart(s, anchorId, y(3000), calendar), calendar);
    if (!result.ok) throw new Error('rejected');
    expect(parentAt(result.histories, 'D', 2900)).toBe('B');
    expect(parentAt(result.histories, 'B', 3000)).toBeUndefined();
    expect(parentAt(result.histories, 'D', 3000)).toBeUndefined();
    expect(directDomainIssues(result.histories)).toEqual([]);
    expect(allIssues(result.histories)).toEqual([]);
  });

  it('形を無くした記録の開始年を前へ動かすと、前へ広がった年だけ直轄領も居なくなる', () => {
    const base = bornThenVanished();
    expect(allIssues(base)).toEqual([]);
    const anchorId = anchorStartingAt(base, 'B', 3000);
    const result = editFeatureInterval(base, fid('B'), (s) => changeStart(s, anchorId, y(2700), calendar), calendar);
    if (!result.ok) throw new Error('rejected');
    expect(parentAt(result.histories, 'D', 2600)).toBe('B');
    expect(parentAt(result.histories, 'B', 2700)).toBeUndefined();
    expect(parentAt(result.histories, 'D', 2700)).toBeUndefined();
    expect(directDomainIssues(result.histories)).toEqual([]);
    expect(allIssues(result.histories)).toEqual([]);
  });

  it('集約地物の開始年を形を無くした年より前へ動かすのは、下位領域の居ない年ができるので断る（B74 の直し残し 6-d）', () => {
    const base = vanishedThenBorn(1500, 2500);
    const anchorId = anchorStartingAt(base, 'B', 2500);
    const result = editFeatureInterval(base, fid('B'), (s) => changeStart(s, anchorId, y(1200), calendar), calendar);
    expect(result.ok ? 'ok' : result.reason?.code).toBe('aggregateWithoutChildren');
  });

  it('症状の出ない入力: 終わりを打つ・この年に終わったことにする・終わりを外す（B284）', () => {
    const base = vanishedThenBorn(1500, 2500);
    const ended = setEndAt(base, 'B', 2500, 3000);
    if (!ended.ok) throw new Error('rejected');
    expect(parentAt(ended.histories, 'D', 2900)).toBe('B');
    expect(parentAt(ended.histories, 'D', 3000)).toBeUndefined();
    expect(directDomainIssues(ended.histories)).toEqual([]);
    const here = endHereAt(base, 'B', 3000);
    if (!here.ok) throw new Error('rejected');
    expect(parentAt(here.histories, 'D', 3000)).toBeUndefined();
    expect(directDomainIssues(here.histories)).toEqual([]);
    const unended = setEndAt(ended.histories, 'B', 2500, null);
    if (!unended.ok) throw new Error('rejected');
    expect(parentAt(unended.histories, 'D', 3000)).toBe('B');
    expect(parentAt(unended.histories, 'A', 3000)).toBe('B');
    expect(directDomainIssues(unended.histories)).toEqual([]);
  });
});

// --- B355: 形を無くした年の記録が縮む・消えて、集約地物が再び載る年に、切った直轄領を戻す ---------------------------
//
// B353 の対。形を無くした年の記録が延びて覆う年には直轄領を切る（B353）ので、その記録が縮む・消えて集約地物の歴史の錨が
// 同じ年を覆い直したら、切った直轄領を戻す。錨としては前から覆われていた年なので、錨が覆う区間の差では「増えた区間」に
// 入らない。下位領域（直轄領でないもの）の所属は B353 では外していないので、そのまま元の上位領域の下に戻る。

describe('editFeatureInterval — 集約地物が再び載る年に、切った直轄領を戻す（B355）', () => {
  it('症状の出る入力（例 1）: 集約地物の開始年を後ろへ動かしてから元の年へ戻すと、直轄領も元の年から居て、記録が元に戻る', () => {
    const base = vanishedThenBorn(1500, 2500);
    const moved = editFeatureInterval(base, fid('B'), (s) => changeStart(s, anchorStartingAt(base, 'B', 2500), y(3000), calendar), calendar);
    if (!moved.ok) throw new Error('rejected');
    expect(parentAt(moved.histories, 'D', 2600)).toBeUndefined();
    const back = editFeatureInterval(
      moved.histories,
      fid('B'),
      (s) => changeStart(s, anchorStartingAt(moved.histories, 'B', 3000), y(2500), calendar),
      calendar,
    );
    if (!back.ok) throw new Error('rejected');
    expect(parentAt(back.histories, 'D', 2500)).toBe('B');
    expect(parentAt(back.histories, 'D', 2400)).toBeUndefined();
    expect(childIdsAt(back.histories, 'B', 2500)).toEqual(['A', 'D']);
    expect(allIssues(back.histories)).toEqual([]);
    expect(back.histories).toEqual(base);
    expect(back.restored).toEqual([]);
  });

  it('B355(6): 集約地物の開始年を形を無くした記録の後ろへ動かして戻しても、下位領域の一覧は食い違わない', () => {
    // 2500 年から集約地物（下位領域は A と直轄領 D）で 3000 年に形を無くす B の、
    // 2500 年の錨の開始年を 3600 年へ動かすと、2500〜3000 年は下位領域を持つ末端地物の
    // 状態（B252）になるはずだったが、作り替えで集約地物に戻る（§6.23）。
    // 2500 年へ戻す手で一覧から直轄領が外れる形（B355(6)）は、そのため起きない。
    const base = bornThenVanished();
    const moved = editFeatureInterval(base, fid('B'), (s) => changeStart(s, anchorStartingAt(base, 'B', 2500), y(3600), calendar), calendar);
    if (!moved.ok) throw new Error('rejected');
    expect(childIdsAt(moved.histories, 'B', 2500)).toEqual(['A', 'D']);
    expect(childIdsAt(moved.histories, 'B', 3600)).toEqual(['A']);
    expect(parentAt(moved.histories, 'D', 2600)).toBe('B');
    expect(allIssues(moved.histories)).toEqual([]);
    const back = editFeatureInterval(
      moved.histories,
      fid('B'),
      (s) => changeStart(s, anchorStartingAt(moved.histories, 'B', 3600), y(2500), calendar),
      calendar,
    );
    if (!back.ok) throw new Error('rejected');
    expect(childIdsAt(back.histories, 'B', 2500)).toEqual(['A', 'D']);
    expect(allIssues(back.histories)).toEqual([]);
    expect(back.histories).toEqual(base);
  });

  it('症状の出る入力（例 2）: 形を無くした記録の開始年を後ろへ動かしてからその歴史の錨を削除すると、直轄領の終わりが外れる', () => {
    const base = vanishedThenBorn(1500, 2500);
    const moved = editFeatureInterval(base, fid('B'), (s) => changeStart(s, anchorStartingAt(base, 'B', 1500), y(3000), calendar), calendar);
    if (!moved.ok) throw new Error('rejected');
    expect(parentAt(moved.histories, 'D', 3000)).toBeUndefined();
    const deleted = editFeatureInterval(
      moved.histories,
      fid('B'),
      (s) => deleteAnchor(s, anchorStartingAt(moved.histories, 'B', 3000), calendar),
      calendar,
    );
    if (!deleted.ok) throw new Error('rejected');
    expect(parentAt(deleted.histories, 'B', 3500)).toBeNull();
    expect(parentAt(deleted.histories, 'D', 2900)).toBe('B');
    expect(parentAt(deleted.histories, 'D', 3500)).toBe('B');
    expect(parentAt(deleted.histories, 'A', 3500)).toBe('B');
    expect(childIdsAt(deleted.histories, 'B', 3500)).toEqual(['A', 'D']);
    expect(anchorSpansOf(deleted.histories, 'D')).toEqual(['2500..']);
    expect(allIssues(deleted.histories)).toEqual([]);
  });

  it('形を無くした記録の開始年を集約地物の期間の途中へ動かしてから、元の年より後ろへ動かすと、直轄領はその年まで延びる', () => {
    const base = bornThenVanished();
    const result = editFeatureInterval(base, fid('B'), (s) => changeStart(s, anchorStartingAt(base, 'B', 3000), y(3400), calendar), calendar);
    if (!result.ok) throw new Error('rejected');
    expect(parentAt(result.histories, 'D', 3300)).toBe('B');
    expect(parentAt(result.histories, 'D', 3400)).toBeUndefined();
    expect(anchorSpansOf(result.histories, 'D')).toEqual(['2500..3400']);
    expect(allIssues(result.histories)).toEqual([]);
  });

  it('戻せない直轄領（その年には最上位の面情報として居る）は、再び載る年の一覧から外す（その後の年の一覧は残る）', () => {
    const leafB = leafTile('B', 0, 0, 20, 10);
    const topA = leafTile('A', 20, 0, 10, 10, undefined, [leafB]);
    const d = leafTile('D', 0, 0, 20, 10, 'B');
    const a = leafTile('A', 20, 0, 10, 10, 'B', [d]);
    if (d.feature.kind !== 'leaf') throw new Error('leaf');
    const topD = createLeafFeature(d.feature.id, d.feature.attributes, d.feature.color, d.feature.shape);
    const dd = createLeafFeature(d.feature.id, d.feature.attributes, d.feature.color, d.feature.shape, {
      parentId: fid('B'),
      directDomain: true,
    });
    const base: readonly FeatureHistory[] = [
      {
        featureId: fid('B'),
        series: { entries: [entryOf('B', 0, [leafB.feature], leafB.vertices), entryOf('B', 1500, [], []), entryOf('B', 3000, [aggregate('B', ['A', 'D'])], [])] },
      },
      { featureId: fid('A'), series: { entries: [entryOf('A', 0, [topA.feature], topA.vertices), entryOf('A', 2500, [a.feature], a.vertices)] } },
      { featureId: fid('D'), series: { entries: [entryOf('D', 2000, [topD], d.vertices), entryOf('D', 3000, [dd], d.vertices)] } },
    ];
    expect(allIssues(base)).toEqual([]);
    const result = editFeatureInterval(base, fid('B'), (s) => changeStart(s, anchorStartingAt(base, 'B', 3000), y(2500), calendar), calendar);
    if (!result.ok) throw new Error('rejected');
    expect(parentAt(result.histories, 'D', 2600)).toBeNull();
    expect(childIdsAt(result.histories, 'B', 2500)).toEqual(['A']);
    expect(childIdsAt(result.histories, 'B', 3000)).toEqual(['A', 'D']);
    expect(anchorSpansOf(result.histories, 'D')).toEqual(['2000..', '3000..']);
    expect(allIssues(result.histories)).toEqual([]);
  });

  it('再び載る年に効く一覧に載っていない直轄領は、前へ延ばさない', () => {
    const leafB = leafTile('B', 0, 0, 20, 10);
    const topA = leafTile('A', 20, 0, 10, 10, undefined, [leafB]);
    const d = leafTile('D', 0, 0, 20, 10, 'B');
    const a = leafTile('A', 20, 0, 10, 10, 'B', [d]);
    if (d.feature.kind !== 'leaf') throw new Error('leaf');
    const dd = createLeafFeature(d.feature.id, d.feature.attributes, d.feature.color, d.feature.shape, {
      parentId: fid('B'),
      directDomain: true,
    });
    const base: readonly FeatureHistory[] = [
      {
        featureId: fid('B'),
        series: {
          entries: [
            entryOf('B', 0, [leafB.feature], leafB.vertices),
            entryOf('B', 2500, [aggregate('B', ['A'])], []),
            entryOf('B', 2700, [], []),
            entryOf('B', 3000, [aggregate('B', ['A', 'D'])], []),
          ],
        },
      },
      { featureId: fid('A'), series: { entries: [entryOf('A', 0, [topA.feature], topA.vertices), entryOf('A', 2500, [a.feature], a.vertices)] } },
      { featureId: fid('D'), series: { entries: [entryOf('D', 3000, [dd], d.vertices)] } },
    ];
    expect(allIssues(base)).toEqual([]);
    const result = editFeatureInterval(base, fid('B'), (s) => deleteAnchor(s, anchorStartingAt(base, 'B', 2700), calendar), calendar);
    if (!result.ok) throw new Error('rejected');
    expect(childIdsAt(result.histories, 'B', 2800)).toEqual(['A']);
    expect(childIdsAt(result.histories, 'B', 3000)).toEqual(['A', 'D']);
    expect(anchorSpansOf(result.histories, 'D')).toEqual(['3000..']);
    expect(allIssues(result.histories)).toEqual([]);
  });

  it('再び載る年に直轄領だけが居る形（編集の前から、上位領域の居ない年に直轄領が残っている記録）でも、一覧から去った下位領域を外す', () => {
    const leafB = leafTile('B', 0, 0, 20, 10);
    const topA = leafTile('A', 20, 0, 10, 10, undefined, [leafB]);
    const d = leafTile('D', 0, 0, 20, 10, 'B');
    const a = leafTile('A', 20, 0, 10, 10, 'B', [d]);
    if (d.feature.kind !== 'leaf') throw new Error('leaf');
    const dd = createLeafFeature(d.feature.id, d.feature.attributes, d.feature.color, d.feature.shape, {
      parentId: fid('B'),
      directDomain: true,
    });
    // B は 3000 年から形を無くした記録。A は 3000 年から最上位。直轄領 D の記録は 3000 年より後も残っている（その年は存在しない）。
    const base: readonly FeatureHistory[] = [
      {
        featureId: fid('B'),
        series: { entries: [entryOf('B', 0, [leafB.feature], leafB.vertices), entryOf('B', 2500, [aggregate('B', ['A', 'D'])], []), entryOf('B', 3000, [], [])] },
      },
      {
        featureId: fid('A'),
        series: { entries: [entryOf('A', 0, [topA.feature], topA.vertices), entryOf('A', 2500, [a.feature], a.vertices), entryOf('A', 3000, [topA.feature], topA.vertices)] },
      },
      { featureId: fid('D'), series: { entries: [entryOf('D', 2500, [dd], d.vertices)] } },
    ];
    expect(directDomainIssues(base)).toEqual(['direct-domain-parent-absent@3000:D']);
    const result = editFeatureInterval(base, fid('B'), (s) => deleteAnchor(s, anchorStartingAt(base, 'B', 3000), calendar), calendar);
    if (!result.ok) throw new Error('rejected');
    expect(childIdsAt(result.histories, 'B', 2500)).toEqual(['A', 'D']);
    expect(childIdsAt(result.histories, 'B', 3000)).toEqual(['D']);
    expect(allIssues(result.histories)).toEqual([]);
  });

  it('B355(8)・B518: 終わりのある形を無くした記録の開始年を前へ動かすと、直轄領はその終わりの年まで戻る', () => {
    // B は 600 年から集約地物（下位領域は A と直轄領 D）、1200〜2100 年は形を無くした記録。
    // その開始年を 0 年へ動かすと、集約地物の錨が跡を埋めて 2100 年まで効く（続いている記録の全体の終わりは
    // 変わらない）。再び載る区間（1200〜2100 年）には直轄領も戻る。形を無くした記録を削除したとき（下）と同じ。
    const leafB = leafTile('B', 0, 0, 20, 10);
    const topA = leafTile('A', 20, 0, 10, 10, undefined, [leafB]);
    const d = leafTile('D', 0, 0, 20, 10, 'B');
    const a = leafTile('A', 20, 0, 10, 10, 'B', [d]);
    if (d.feature.kind !== 'leaf') throw new Error('leaf');
    const dd = createLeafFeature(
      d.feature.id,
      withName(d.feature.attributes, defaultDirectDomainName(aggregate('B', ['A', 'D']).attributes.name)),
      d.feature.color,
      d.feature.shape,
      { parentId: fid('B'), directDomain: true },
    );
    const base: readonly FeatureHistory[] = [
      {
        featureId: fid('B'),
        series: {
          entries: [
            entryOf('B', 0, [leafB.feature], leafB.vertices),
            entryOf('B', 600, [aggregate('B', ['A', 'D'])], []),
            entryOf('B', 1200, [], [], 2100),
          ],
        },
      },
      { featureId: fid('A'), series: { entries: [entryOf('A', 0, [topA.feature], topA.vertices), entryOf('A', 600, [a.feature], a.vertices)] } },
      { featureId: fid('D'), series: { entries: [entryOf('D', 600, [dd], d.vertices, 1200)] } },
    ];
    expect(allIssues(base)).toEqual([]);
    const result = editFeatureInterval(base, fid('B'), (s) => changeStart(s, anchorStartingAt(base, 'B', 1200), y(0), calendar), calendar);
    if (!result.ok) throw new Error('rejected');
    expect(parentAt(result.histories, 'D', 1500)).toBe('B');
    expect(parentAt(result.histories, 'D', 2200)).toBeUndefined();
    expect(childIdsAt(result.histories, 'B', 1500)).toEqual(['A', 'D']);
    expect(anchorSpansOf(result.histories, 'B')).toEqual(['0..', '600..2100']);
    expect(anchorSpansOf(result.histories, 'D')).toEqual(['600..2100']);
    expect(allIssues(result.histories)).toEqual([]);
    // 形を無くした記録を削除する形では、終わりは 1 つ前の錨が引き継ぐ（B175）ので
    // B も直轄領も 2100 年で終わる（終わりの先へは広がらない）。
    const deleted = editFeatureInterval(base, fid('B'), (s) => deleteAnchor(s, anchorStartingAt(base, 'B', 1200), calendar), calendar);
    if (!deleted.ok) throw new Error('rejected');
    expect(parentAt(deleted.histories, 'D', 1500)).toBe('B');
    expect(parentAt(deleted.histories, 'D', 2200)).toBeUndefined();
    expect(childIdsAt(deleted.histories, 'B', 1500)).toEqual(['A', 'D']);
    expect(allIssues(deleted.histories)).toEqual([]);
  });

  it('B355(8): 再び載る年に接して、時間的飛び地だった年にも集約地物が居るようになるなら、直轄領はそこまで戻る', () => {
    // B は 1000〜1200 年が形を無くした記録、1200〜1500 年が時間的飛び地。1500 年の歴史の錨の開始年を 1000 年へ動かすと、
    // 1000〜1200 年は再び載る年、1200〜1500 年は新しく居る年になる。
    const d = leafTile('D', 0, 0, 20, 10, 'B');
    const a = leafTile('A', 20, 0, 10, 10, 'B', [d]);
    if (d.feature.kind !== 'leaf') throw new Error('leaf');
    const ag = aggregate('B', ['A', 'D']);
    const dd = createLeafFeature(d.feature.id, withName(d.feature.attributes, defaultDirectDomainName(ag.attributes.name)),
      d.feature.color, d.feature.shape, { parentId: fid('B'), directDomain: true });
    const base: readonly FeatureHistory[] = [
      { featureId: fid('B'), series: { entries: [entryOf('B', 600, [ag], []), entryOf('B', 1000, [], [], 1200), entryOf('B', 1500, [ag], [])] } },
      { featureId: fid('A'), series: { entries: [entryOf('A', 600, [a.feature], a.vertices)] } },
      { featureId: fid('D'), series: { entries: [entryOf('D', 600, [dd], d.vertices, 1000), entryOf('D', 1500, [dd], d.vertices)] } },
    ];
    expect(allIssues(base)).toEqual([]);
    const result = editFeatureInterval(base, fid('B'), (s) => changeStart(s, anchorStartingAt(base, 'B', 1500), y(1000), calendar), calendar);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    expect([700, 1100, 1300, 1600].map((year) => childIdsAt(result.histories, 'B', year))).toEqual(Array(4).fill(['A', 'D']));
    expect([700, 1100, 1300, 1600].map((year) => parentAt(result.histories, 'D', year))).toEqual(Array(4).fill('B'));
    expect(allIssues(result.histories)).toEqual([]);
  });

  it('症状の出ない入力: 再び載る年に下位領域が居なければ、前と同じ理由で断る（B74 の直し残し 6-d）', () => {
    const base = vanishedThenBorn(1500, 2500);
    const moved = editFeatureInterval(base, fid('B'), (s) => changeStart(s, anchorStartingAt(base, 'B', 2500), y(3000), calendar), calendar);
    if (!moved.ok) throw new Error('rejected');
    // 下位領域 A が B の下に入る年を 2800 年へ動かす（2500〜2800 年の A は最上位。2800〜3000 年は B が居ないので所属が外れる）。
    const later = editFeatureInterval(
      moved.histories,
      fid('A'),
      (s) => changeStart(s, anchorStartingAt(moved.histories, 'A', 2500), y(2800), calendar),
      calendar,
    );
    if (!later.ok) throw new Error('rejected');
    const back = editFeatureInterval(
      later.histories,
      fid('B'),
      (s) => changeStart(s, anchorStartingAt(later.histories, 'B', 3000), y(2500), calendar),
      calendar,
    );
    expect(back.ok ? 'ok' : back.reason?.code).toBe('aggregateWithoutChildren');
  });

  it('終わりを打った後の年へ開始年を戻す形（歴史の錨が覆う年が増える形）は、下位領域が指したままなので戻る', () => {
    const base = vanishedThenBorn(1500, 2500);
    // 形を無くした記録を、明示の終わりに替えた形（B は 1500〜2500 年に歴史の錨を持たない）。
    const ended: readonly FeatureHistory[] = base.map((h) =>
      h.featureId !== fid('B')
        ? h
        : { featureId: h.featureId, series: { entries: [{ ...h.series.entries[0]!, end: y(1500) }, h.series.entries[2]!] } },
    );
    expect(allIssues(ended)).toEqual([]);
    const moved = editFeatureInterval(ended, fid('B'), (s) => changeStart(s, anchorStartingAt(ended, 'B', 2500), y(3000), calendar), calendar);
    if (!moved.ok) throw new Error('rejected');
    expect(moved.promoted.map(String)).toEqual(['A']);
    const back = editFeatureInterval(
      moved.histories,
      fid('B'),
      (s) => changeStart(s, anchorStartingAt(moved.histories, 'B', 3000), y(2500), calendar),
      calendar,
    );
    // B191 段階 4 で意味が変わる: 前は開始年を 3000 年へ動かしたときに A の所属を外していたので、
    // 2500 年へ戻すと下位領域の居ない集約地物の期間ができ、末端地物にすると A と重なって断っていた。
    // 今は A が B を指したままなので、2500〜3000 年も A の居る集約地物としてそのまま戻る。
    // 直轄領 D は切られた記録のまま（開始年を戻す形では戻さない）で、3000 年から一覧に戻る。
    if (!back.ok) throw new Error(JSON.stringify(back.reason));
    expect(parentAt(back.histories, 'A', 2600)).toBe('B');
    expect(childIdsAt(back.histories, 'B', 2600)).toEqual(['A']);
    expect(childIdsAt(back.histories, 'B', 3100)).toEqual(['A', 'D']);
    expect(allIssues(back.histories)).toEqual([]);
  });
});

/** `id` の歴史の錨の区間（`開始年..終了年`。終わりが無ければ `開始年..`）。 */
function anchorSpansOf(histories: readonly FeatureHistory[], id: string): string[] {
  const own = histories.find((h) => h.featureId === fid(id));
  return (own?.series.entries ?? []).map((e) => `${String(e.start.year)}..${e.end === null ? '' : String(e.end.year)}`);
}

it('B518: 集約地物の先頭の歴史の錨の開始年を動かしても、終わりの年より後に再び現れない', () => {
  const leaves = Array.from({ length: 6 }, (_, i) =>
    leafTile(String(i), i * 10, 0, 10, 10, i < 2 ? 'A' : i < 4 ? 'B' : 'C'));
  const features = [aggregate('A', ['0', '1'], 'U'), aggregate('B', ['2', '3'], 'U'),
    aggregate('C', ['4', '5']), aggregate('U', ['A', 'B']), ...leaves.map((x) => x.feature)];
  const initial = aligned([{ featureId: fid('U'), series: { entries: [1000, 1600].map((year) =>
    entryOf('U', year, features, leaves.flatMap((x) => x.vertices))) } }]);
  const relevant = (h: readonly FeatureHistory[]) => reportOf(h).inconsistencies.filter(
    (v) => v.kind === 'orphan-history' || v.kind === 'tree-topology');
  expect(relevant(initial)).toEqual([]);
  function move(h: readonly FeatureHistory[], id: string, parent: string | null, year: number) {
    const at = y(year);
    const state = effectiveStateAt({ histories: h }, at, calendar);
    const intent = parent === null ? parentNone : parentExisting(fid(parent));
    const proposal = buildAffiliationProposal(state.features, fid(id), intent, {
      idState: createIdGeneratorState(), now: () => 1, vertexStore: state.store,
    });
    if (proposal.status !== 'proposal') throw new Error('affiliation rejected');
    const project: DomainProject = {
      histories: h,
      settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
      baseMap: { source: 'fixture', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    };
    const next = applyAffiliationProposal(project, toAffiliationEditProposal(proposal.proposal, at), calendar).histories;
    expect(relevant(next)).toEqual([]);
    return next;
  }
  const before = move(move(move(initial, '5', null, 1050), '4', 'A', 1800), '1', 'C', 1200);
  const anchor = anchorStartingAt(before, 'C', 1000);
  const changed = editFeatureInterval(before, fid('C'), (s) => changeStart(s, anchor, y(1650), calendar), calendar);
  if (!changed.ok) throw new Error('interval edit rejected');
  expect(anchorSpansOf(before, 'C').at(-1)).toBe('1200..1800');
  expect(anchorSpansOf(changed.histories, 'C').at(-1)).toBe('1200..1800');
  expect(childIdsAt(changed.histories, 'C', 1700)).toEqual(['1', '4']);
  expect(childIdsAt(changed.histories, 'C', 1800)).toBeUndefined();
  expect(relevant(changed.histories)).toEqual([]);
});

it('B388: 開始年を前へ動かして集約地物が新しく居る年も、実際の子を載せる', () => {
  const a = leafTile('A', 0, 0, 10, 10, 'B');
  const f = leafTile('F', 20, 0, 10, 10, 'B');
  const topF = leafTile('F', 20, 0, 10, 10);
  const h: readonly FeatureHistory[] = [
    { featureId: fid('B'), series: { entries: [entryOf('B', 1500, [aggregate('B', ['A'])], [])] } },
    { featureId: fid('A'), series: { entries: [entryOf('A', 1000, [a.feature], a.vertices)] } },
    { featureId: fid('F'), series: { entries: [entryOf('F', 1000, [f.feature], f.vertices), entryOf('F', 1300, [topF.feature], topF.vertices)] } },
  ];
  expect(reportOf(h).inconsistencies).toEqual([]);
  const result = editFeatureInterval(h, fid('B'), (s) => changeStart(s, anchorStartingAt(h, 'B', 1500), y(1000), calendar), calendar);
  if (!result.ok) throw new Error(JSON.stringify(result.reason));
  expect([1100, 1400, 1600].map((year) => childIdsAt(result.histories, 'B', year))).toEqual([['A', 'F'], ['A'], ['A']]);
  expect(reportOf(result.histories).inconsistencies).toEqual([]);
});

it.each([false, true])('B388: 土地を返すとき持ち主のいなくなった直轄領の系列を残さない（錨を消す: %s）', (deleteFirst) => {
  const d = leafTile('D', 0, 0, 20, 10, 'B');
  const a = leafTile('A', 20, 0, 10, 10, 'B', [d]);
  if (d.feature.kind !== 'leaf') throw new Error('leaf');
  const dd = createLeafFeature(d.feature.id, d.feature.attributes, d.feature.color, d.feature.shape,
    { parentId: fid('B'), directDomain: true });
  const h = [
    { featureId: fid('B'), series: { entries: [entryOf('B', 1000, [aggregate('B', ['A', 'D'])], []), entryOf('B', 1500, [aggregate('B', ['A'])], [])] } },
    { featureId: fid('A'), series: { entries: [entryOf('A', 1000, [a.feature], a.vertices),
      ...(deleteFirst ? [entryOf('A', 1500, [a.feature], a.vertices)] : [])] } },
    { featureId: fid('D'), series: { entries: [entryOf('D', 1000, [dd], d.vertices, 1500), entryOf('D', 1500, [], [])] } },
  ];
  expect(reportOf(h).inconsistencies).toEqual([]);
  const anchor = anchorStartingAt(h, 'A', 1000);
  const result = editFeatureInterval(h, fid('A'), (s) => deleteFirst
    ? deleteAnchor(s, anchor, calendar) : changeStart(s, anchor, y(1500), calendar), calendar);
  if (!result.ok) throw new Error('rejected');
  expect(result.histories.some((item) => item.featureId === fid('D'))).toBe(false);
  expect(reportOf(result.histories).inconsistencies).toEqual([]);
});

it('B388 review: gained aggregate interval retains only the direct domain', () => {
  const d = leafTile('D', 0, 0, 20, 10, 'B');
  const a = leafTile('A', 20, 0, 10, 10, 'B', [d]);
  if (d.feature.kind !== 'leaf') throw new Error('leaf');
  const dd = createLeafFeature(d.feature.id, d.feature.attributes, d.feature.color, d.feature.shape,
    { parentId: fid('B'), directDomain: true });
  const ag = aggregate('B', ['A', 'D']);
  const h = [
    { featureId: fid('B'), series: { entries: [entryOf('B', 1500, [ag], [])] } },
    { featureId: fid('A'), series: { entries: [entryOf('A', 1500, [a.feature], a.vertices)] } },
    { featureId: fid('D'), series: { entries: [entryOf('D', 1000, [dd], d.vertices)] } },
  ];
  const anchor = anchorStartingAt(h, 'B', 1500);
  const result = editFeatureInterval(h, fid('B'), (s) => changeStart(s, anchor, y(1000), calendar), calendar);
  if (!result.ok) throw new Error(JSON.stringify(result.reason));
  expect([1000, 1500].map((year) => childIdsAt(result.histories, 'B', year))).toEqual([['D'], ['A', 'D']]);
  expect(reportOf(result.histories).inconsistencies).toEqual([]);
});

it('B355(5): 再登場は子のいない錨でなく、存在が戻る年', () => {
  const a = leafTile('a', 0, 0, 10, 10, 'n');
  const d = leafTile('d', 20, 0, 10, 10, 'n');
  const f = leafTile('f', 40, 0, 10, 10, 'n');
  const h = (id: string, entries: readonly ReturnType<typeof entryOf>[]) => ({featureId: fid(id), series: {entries}});
  const base = [
    h('n', [
      entryOf('n', 800, [aggregate('n', ['a'])], [], 1000),
      entryOf('n', 1500, [aggregate('n', ['d'])], []),
      entryOf('n', 2000, [aggregate('n', ['d', 'f'])], []),
    ]),
    h('a', [entryOf('a', 800, [a.feature], a.vertices, 1000)]),
    h('d', [entryOf('d', 1000, [], []), entryOf('d', 1500, [d.feature], d.vertices)]),
    h('f', [entryOf('f', 2000, [f.feature], f.vertices)]),
  ];
  expect(reportOf(base).inconsistencies).toEqual([]);
  const moved = editFeatureInterval(base, fid('d'), (s) => changeStart(s, base[2]!.series.entries[1]!.anchor.id, y(2500), calendar), calendar);
  if (!moved.ok) throw new Error(JSON.stringify(moved));
  expect(reportOf(moved.histories).inconsistencies).toEqual([]);
  const ended = endHereAt(moved.histories, 'n', 900);
  if (!ended.ok) throw new Error(JSON.stringify(ended));
  expect(reportOf(ended.histories).inconsistencies).toEqual([]);
  expect(existenceIntervals(existenceIndexOf(ended.histories, calendar), fid('n')).map(iv => iv.start.year)).toEqual([800, 2000]);
  expect(planEnding(moved.histories, fid('n'), y(900), calendar)?.reappearsAt?.year).toBe(2000);
});

it('B427: 戻る下位領域の年は空の錨ではなく実際に存在する年', () => {
  const a = leafTile('a', 0, 0, 10, 10, 'n');
  const d = leafTile('d', 20, 0, 10, 10, 'n');
  const f = leafTile('f', 40, 0, 10, 10, 'n');
  const x = leafTile('x', 60, 0, 10, 10, 'g');
  const h = (id: string, entries: readonly ReturnType<typeof entryOf>[]) => ({ featureId: fid(id), series: { entries } });
  const base = [
    h('g', [entryOf('g', 800, [aggregate('g', ['n', 'x'])], []), entryOf('g', 1000, [aggregate('g', ['x'])], []), entryOf('g', 1500, [aggregate('g', ['n', 'x'])], [])]),
    h('n', [entryOf('n', 800, [aggregate('n', ['a'], 'g')], [], 1000), entryOf('n', 1500, [aggregate('n', ['d'], 'g')], []), entryOf('n', 2000, [aggregate('n', ['d', 'f'], 'g')], [])]),
    h('a', [entryOf('a', 800, [a.feature], a.vertices, 1000)]),
    h('d', [entryOf('d', 1000, [], []), entryOf('d', 1500, [d.feature], d.vertices)]),
    h('f', [entryOf('f', 2000, [f.feature], f.vertices)]),
    h('x', [entryOf('x', 800, [x.feature], x.vertices)]),
  ];
  expect(allIssues(base)).toEqual([]);
  const ended = endHereAt(base, 'g', 1000);
  if (!ended.ok) throw new Error(JSON.stringify(ended));
  const moved = editFeatureInterval(ended.histories, fid('d'), (s) => changeStart(s, base[3]!.series.entries[1]!.anchor.id, y(2500), calendar), calendar);
  if (!moved.ok) throw new Error(JSON.stringify(moved));
  expect(allIssues(moved.histories)).toEqual([]);
  const result = setEndAt(moved.histories, 'g', 800, 2600);
  if (!result.ok) throw new Error(JSON.stringify(result));
  expect(allIssues(result.histories)).toEqual([]);
  // n は 1500〜2000 年、下位領域が居ないので居ない（B355(1)）。戻るのは f の入る 2000 年から。
  expect(result.restored.map(({ featureId, from }) => [featureId, from.year])).toContainEqual(['n', 2000]);
  const visible = visibleRestoredChildren(result.histories, fid('g'), result.restored, calendar);
  expect(visible.map(({ featureId, from }) => [featureId, from.year])).toEqual([['n', 2000], ['x', 1000]]);
  // 先に終わる延長では、n が存在する 2000 年に届かないので、n の書き戻し自体が無い。
  const short = setEndAt(moved.histories, 'g', 800, 1900);
  if (!short.ok) throw new Error(JSON.stringify(short));
  expect(short.restored.map(({ featureId }) => featureId)).not.toContain(fid('n'));
  expect(visibleRestoredChildren(short.histories, fid('g'), short.restored, calendar)
    .map(({ featureId, from }) => [featureId, from.year])).toEqual([['x', 1000]]);
});

it('B396: 空の錨の存続期間を短くしても、下位領域の所属の記録は書き換わらない', () => {
  const t = leafTile('t', 0, 0, 10, 10, 'p');
  const h = (id: string, entries: readonly ReturnType<typeof entryOf>[]) => ({ featureId: fid(id), series: { entries } });
  const base = [
    h('p', [
      entryOf('p', 1000, [aggregate('p', ['t'])], []),
      entryOf('p', 1500, [], []),
      entryOf('p', 2500, [aggregate('p', ['t'])], []),
    ]),
    h('t', [entryOf('t', 1000, [t.feature], t.vertices)]),
  ];
  expect(allIssues(base)).toEqual([]);
  const result = setEndAt(base, 'p', 1500, 2000);
  if (!result.ok) throw new Error(JSON.stringify(result));
  // p は 1500〜2500 年もともと居ないので、居なくなる区間も、最上位になる子も無い。
  expect(result.lost).toEqual([]);
  expect(result.promoted).toEqual([]);
  // t の記録は 1 本のまま（2000 年の所属解除・2500 年の復帰の錨が増えない）。
  const tAfter = result.histories.find((x) => x.featureId === fid('t'))!;
  expect(tAfter.series.entries.map((e) => e.start.year)).toEqual([1000]);
  // 生の記録は p を指したまま（実効では p が居ない年なので最上位と読まれる）。
  expect(rawParentAt(result.histories, 't', 2200)).toBe('p');
  expect(parentAt(result.histories, 't', 2200)).toBeNull();
  expect(allIssues(result.histories)).toEqual([]);
  // 終わりを外せば元の形に戻り、空の錨は削除できる（所属の錨が増えて断られない）。
  const unended = setEndAt(result.histories, 'p', 1500, null);
  if (!unended.ok) throw new Error(JSON.stringify(unended));
  expect(unended.restored).toEqual([]);
  expect(unended.histories.find((x) => x.featureId === fid('t'))!.series.entries.map((e) => e.start.year)).toEqual([1000]);
  const emptyAnchorId = anchorStartingAt(unended.histories, 'p', 1500);
  const deleted = editFeatureInterval(unended.histories, fid('p'), (s) => deleteAnchor(s, emptyAnchorId, calendar), calendar);
  if (!deleted.ok) throw new Error(JSON.stringify(deleted));
  // 同じ中身の 2500 年の錨は吸収され、1000 年の錨が続く。
expect(deleted.histories.find((x) => x.featureId === fid('p'))!.series.entries.map((e) => e.start.year)).toEqual([1000]);
  expect(parentAt(deleted.histories, 't', 1600)).toBe('p');
  expect(allIssues(deleted.histories)).toEqual([]);
  // 空の期間をまたいで終わらせる形: 所属の記録はどの年も指したまま残す（上位領域が居ない年は
  // 読む側で最上位と読む。B191 段階 4。終わりを外せば元の所属に戻る）。
  const ended = endHereAt(base, 'p', 1200);
  if (!ended.ok) throw new Error(JSON.stringify(ended));
  expect(ended.lost.map((iv) => [iv.start.year, iv.end?.year ?? null])).toEqual([[1200, 1500], [2500, null]]);
  expect(parentAt(ended.histories, 't', 1300)).toBeNull();
  // 空の期間（1500〜2500 年）も生の記録は p を指したまま（実効では最上位）。
  expect(rawParentAt(ended.histories, 't', 1600)).toBe('p');
  expect(parentAt(ended.histories, 't', 1600)).toBeNull();
  expect(parentAt(ended.histories, 't', 2600)).toBeNull();
  expect(allIssues(ended.histories)).toEqual([]);
});

it('B396: 空の錨を短くしても、直轄領と上位領域の記録は書き換わらない', () => {
  const t = leafTile('t', 0, 0, 10, 10, 'p');
  const x = leafTile('x', 20, 0, 10, 10, 'u', [t]);
  const d = leafTile('d', 0, 0, 10, 10, 'p');
  if (d.feature.kind !== 'leaf') throw new Error('leaf');
  const dd = createLeafFeature(
    d.feature.id,
    withName(d.feature.attributes, defaultDirectDomainName(aggregate('p', ['t', 'd']).attributes.name)),
    d.feature.color,
    d.feature.shape,
    { parentId: fid('p'), directDomain: true },
  );
  const h = (id: string, entries: readonly ReturnType<typeof entryOf>[]) => ({ featureId: fid(id), series: { entries } });
  const base = [
    h('u', [
      entryOf('u', 1000, [aggregate('u', ['p', 'x'])], []),
      entryOf('u', 1500, [aggregate('u', ['x'])], []),
      entryOf('u', 2500, [aggregate('u', ['p', 'x'])], []),
    ]),
    h('p', [
      entryOf('p', 1000, [aggregate('p', ['t', 'd'], 'u')], []),
      entryOf('p', 1500, [], []),
      entryOf('p', 2500, [aggregate('p', ['t', 'd'], 'u')], []),
    ]),
    h('t', [entryOf('t', 1000, [t.feature], t.vertices)]),
    h('d', [entryOf('d', 1000, [dd], d.vertices)]),
    h('x', [entryOf('x', 1000, [x.feature], x.vertices)]),
  ];
  expect(allIssues(base)).toEqual([]);
  const result = setEndAt(base, 'p', 1500, 2000);
  if (!result.ok) throw new Error(JSON.stringify(result));
  expect(result.lost).toEqual([]);
  expect(result.promoted).toEqual([]);
  expect(result.cascaded).toEqual([]);
  for (const id of ['t', 'd', 'x']) {
    const after = result.histories.find((v) => v.featureId === fid(id))!;
    expect(after.series.entries.map((e) => e.start.year)).toEqual([1000]);
  }
  expect(rawParentAt(result.histories, 'd', 2200)).toBe('p');
  expect(childIdsAt(result.histories, 'u', 2200)).toEqual(['x']);
  expect(result.histories.find((v) => v.featureId === fid('u'))!.series.entries.map((e) => e.start.year)).toEqual([1000, 1500, 2500]);
  expect(allIssues(result.histories)).toEqual([]);
});

it('B355(1): 形を無くした記録が延びて上位領域が途中の年だけ下位領域を全て失うと、その間だけ上位領域も居なくなる', () => {
  const f = leafTile('F', 0, 0, 10, 10, 'P');
  const g = leafTile('G', 10, 0, 10, 10, 'P', [f]);
  const h = (id: string, entries: readonly ReturnType<typeof entryOf>[]) => ({ featureId: fid(id), series: { entries } });
  const base = [
    h('U', [
      entryOf('U', 0, [aggregate('U', ['P'])], []),
      entryOf('U', 1500, [], []),
      entryOf('U', 2000, [aggregate('U', ['P'])], []),
    ]),
    h('P', [
      entryOf('P', 0, [aggregate('P', ['F'], 'U')], []),
      entryOf('P', 1500, [], []),
      entryOf('P', 2000, [aggregate('P', ['F'], 'U')], []),
      entryOf('P', 2500, [aggregate('P', ['F', 'G'], 'U')], []),
    ]),
    h('F', [
      entryOf('F', 0, [f.feature], f.vertices),
      entryOf('F', 1500, [], []),
      entryOf('F', 2000, [f.feature], f.vertices),
      entryOf('F', 3000, [f.feature], f.vertices),
    ]),
    h('G', [entryOf('G', 2500, [g.feature], g.vertices)]),
  ];
  expect(allIssues(base)).toEqual([]);
  const result = editFeatureInterval(
    base,
    fid('F'),
    (s) => deleteAnchor(s, anchorStartingAt(base, 'F', 2000), calendar),
    calendar,
  );
  if (!result.ok) throw new Error(JSON.stringify(result));
  // F の空の記録が 1500〜3000 年へ延びる。P は 2000〜2500 年、下位領域が居ない間だけ居なくなり、
  // G の入る 2500 年から戻る。P だけを下位領域に持つ U も同じ間だけ居なくなる。
  expect(childIdsAt(result.histories, 'P', 2200)).toBeUndefined();
  expect(childIdsAt(result.histories, 'P', 2600)).toEqual(['G']);
  expect(childIdsAt(result.histories, 'P', 3100)).toEqual(['F', 'G']);
  expect(childIdsAt(result.histories, 'U', 2200)).toBeUndefined();
  expect(childIdsAt(result.histories, 'U', 2600)).toEqual(['P']);
  expect(parentAt(result.histories, 'F', 3100)).toBe('P');
  expect(
    result.cascaded.map((c) => [String(c.featureId), c.at.year, c.returnsAt?.year ?? null]).sort(),
  ).toEqual([
    ['P', 2000, 2500],
    ['U', 2000, 2500],
  ]);
  expect(allIssues(result.histories)).toEqual([]);
});
