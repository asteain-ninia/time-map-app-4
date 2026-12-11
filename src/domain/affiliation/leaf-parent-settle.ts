// 存続期間の編集で、**上位領域がその年に末端地物（1 枚の面）なのに下位領域に指される記録**（B252・B253 の形）ができたら、
// その上位領域のその年の記録を集約地物 ＋ 直轄領に作り替える（問 2 の段 Q2-12a）。
//
// **所有者の答え**（`docs/ui-redesign/README.md` の裁定一覧 A、2026-12-11 の「問 1 の聞き直し」）: 国を作り替える。1100〜1200 年の
// 国を「州＋国の直轄領」を束ねる国にし、州は国の下のまま（面情報の中に州を描いたときと同じ結果。原則 3）。直す前は、国が
// 1 枚の面のまま州を抱え、開き直すと修復を聞かれ、その年の直轄領は画面に出なかった（仮決定 31 の読み方）。
//
// **入口**（どれも存続期間の編集。`docs/現状.md` の B252・B253）:
//   - 下位領域の開始年を前へ動かす・終わりを外す（後ろへ延ばす）と、上位領域が末端地物の年へ下位領域が入る。
//   - 上位領域の、集約地物に変わった年の歴史の錨を削除する・その開始年を後ろへ動かすと、前の末端地物の歴史の錨が、
//     下位領域の居る年を覆う。
//   - 集約地物の開始年を前へ動かした期間（B74 で末端地物にした期間）へ、下位領域の開始年を前へ動かす。
//
// **作り替え**は、所属変更・合体（結合）・分割・穴あけ・読み込みの修復・面の追加の後始末と同じ 1 本
// （`promotion/materialize-over-time.ts` の `tryMaterializeDirectDomainOverTime`。教訓 §5.44）。直轄領は、その期間の上位領域の
// 形から下位領域を引いた残りで、上位領域が編集の前から持っていた直轄領があれば使い回す（B219。所有者の裁定 2026-11-03
// 「直轄領を 1 つに保つ」）。
//
// **作り替えるのは、この編集で新しくできた形だけ**（編集の前後で「末端地物の記録が下位領域に指される区間」を比べ、増えた
// 上位領域の、増えた区間に重なる錨だけ）。編集の前からこの形を持つ記録（読み込みで「そのまま残す」を選んだファイル。
// 所属が輪になった記録など）の年には触らない。作り替えると、輪のある年で形が解けずに、関係の無い編集まで断ることになる。
//
// **作り替えられないとき**は、年と上位領域の名前を言って編集を断る（問 19: 開き直すと修復を聞かれる形は作らない）。次の
// 2 つがある。
//   - 形が解けない・面積が保てない（経度 180 度の継ぎ目など。作り替えの 1 本が止まった年）。
//   - 上位領域を指すのが直轄領だけ（直轄領の開始年だけを前へ動かした）。直轄領は上位領域の土地の残りなので、下位領域の
//     居ない年の上位領域は 1 枚の面のままで、直轄領はその年には成り立たない（仮決定 31）。
//
// 純粋。

import { featureDisplayName, FEATURE_KIND, type Feature } from '../feature';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { directDomainToReuse, tryMaterializeDirectDomainOverTime } from '../promotion/materialize-over-time';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { effectiveEnd, intersectIntervals, mergeIntervals, subtractIntervals, type TimeInterval } from './interval-edit';

/** {@link settleLeafParentsAfterIntervalEdit} の結果。 */
export type LeafParentSettleResult =
  | { readonly ok: true; readonly histories: readonly FeatureHistory[] }
  | {
      readonly ok: false;
      readonly reason: {
        readonly code: 'parentLeafWithChildren';
        /** 作り替えられなかった最初の年。 */
        readonly at: TimePoint;
        readonly parentId: FeatureId;
        /** その年の上位領域の表示名。 */
        readonly parentName: string;
      };
    };

const NO_FEATURE_IDS: ReadonlySet<FeatureId> = new Set();

/** 編集で入れ替わった・増えた・消えた系列（参照で比べる。編集が触らなかった系列は同じ参照のまま返る）。 */
function changedHistories(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
): readonly FeatureHistory[] {
  const beforeById = new Map(before.map((h) => [h.featureId, h]));
  const afterById = new Map(after.map((h) => [h.featureId, h]));
  const out: FeatureHistory[] = [];
  for (const h of after) if (beforeById.get(h.featureId) !== h) out.push(h);
  for (const h of before) if (afterById.get(h.featureId) !== h) out.push(h);
  return out;
}

/**
 * 見る上位領域の候補: 入れ替わった系列の持ち主と、その系列の記録が所属に書く地物。この形ができるのは、上位領域の記録か、
 * 上位領域を指す記録が変わったときだけで、どちらも入れ替わった系列にある（記録の置き場は自分の歴史の錨の 1 通り。B58）。
 */
function candidateParents(changed: readonly FeatureHistory[]): ReadonlySet<FeatureId> {
  const out = new Set<FeatureId>();
  for (const h of changed) {
    out.add(h.featureId);
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) if (f.parentId !== undefined) out.add(f.parentId);
    }
  }
  return out;
}

/**
 * 候補の上位領域ごとに、**その上位領域の記録が末端地物で、ほかの地物の記録がそれを上位領域に書いている区間**。
 * 全部の系列を 1 回だけ歩く（年ごとに全部の系列を引かない。B247）。
 */
function leafWithChildrenIntervals(
  histories: readonly FeatureHistory[],
  candidates: ReadonlySet<FeatureId>,
  calendar: Calendar,
): ReadonlyMap<FeatureId, readonly TimeInterval[]> {
  const leafOf = new Map<FeatureId, TimeInterval[]>();
  const pointedOf = new Map<FeatureId, TimeInterval[]>();
  const push = (map: Map<FeatureId, TimeInterval[]>, id: FeatureId, iv: TimeInterval): void => {
    const list = map.get(id);
    if (list === undefined) map.set(id, [iv]);
    else list.push(iv);
  };
  for (const h of histories) {
    const entries = h.series.entries;
    entries.forEach((entry, i) => {
      const end = effectiveEnd(entries, i, calendar);
      if (end !== null && compare(entry.start, end, calendar) >= 0) return;
      const iv: TimeInterval = { start: entry.start, end };
      for (const f of entry.anchor.snapshot.features) {
        if (f.kind === FEATURE_KIND.Leaf && candidates.has(f.id)) push(leafOf, f.id, iv);
        if (f.parentId !== undefined && f.parentId !== f.id && candidates.has(f.parentId)) push(pointedOf, f.parentId, iv);
      }
    });
  }
  const out = new Map<FeatureId, readonly TimeInterval[]>();
  for (const [id, leaf] of leafOf) {
    const pointed = pointedOf.get(id);
    if (pointed === undefined) continue;
    const both = intersectIntervals(mergeIntervals(leaf, calendar), mergeIntervals(pointed, calendar), calendar);
    if (both.length > 0) out.set(id, both);
  }
  return out;
}

/** 編集の前（`before`）に無く、`now` の記録にある「下位領域を持つ末端地物」の区間（上位領域ごと）。 */
function newlyLeafWithChildren(
  before: ReadonlyMap<FeatureId, readonly TimeInterval[]>,
  now: readonly FeatureHistory[],
  candidates: ReadonlySet<FeatureId>,
  calendar: Calendar,
): ReadonlyMap<FeatureId, readonly TimeInterval[]> {
  const out = new Map<FeatureId, readonly TimeInterval[]>();
  for (const [id, intervals] of leafWithChildrenIntervals(now, candidates, calendar)) {
    const fresh = subtractIntervals(intervals, before.get(id) ?? [], calendar);
    if (fresh.length > 0) out.set(id, fresh);
  }
  return out;
}

/** `at` の年に効いている `featureId` の記録（自分の系列から引く）。 */
function recordAt(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): Feature | undefined {
  const own = histories.find((h) => h.featureId === featureId);
  if (own === undefined) return undefined;
  const entries = own.series.entries;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const e = entries[i]!;
    if (compare(e.start, at, calendar) > 0) continue;
    const end = effectiveEnd(entries, i, calendar);
    if (end !== null && compare(at, end, calendar) >= 0) return undefined;
    return e.anchor.snapshot.features.find((f) => f.id === featureId);
  }
  return undefined;
}

/**
 * 存続期間の編集の結果 `after`（編集の前は `before`）で、新しく「下位領域を持つ末端地物」になった上位領域を、集約地物 ＋
 * 直轄領に作り替える（先頭の注記）。何も無ければ `after` をそのまま返す。`avoidIds` は採番で避ける、記録には無い id
 * （吸着の書き置きが指す頂点。B213）。
 */
export function settleLeafParentsAfterIntervalEdit(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
  avoidIds?: ReadonlySet<string>,
): LeafParentSettleResult {
  const changed = changedHistories(before, after);
  if (changed.length === 0) return { ok: true, histories: after };
  const candidates = candidateParents(changed);
  if (candidates.size === 0) return { ok: true, histories: after };
  const was = leafWithChildrenIntervals(before, candidates, calendar);
  const fresh = newlyLeafWithChildren(was, after, candidates, calendar);
  if (fresh.size === 0) return { ok: true, histories: after };

  let histories = after;
  for (const [parentId, within] of fresh) {
    const reused = directDomainToReuse(before, parentId, NO_FEATURE_IDS)?.featureId;
    const result = tryMaterializeDirectDomainOverTime({ histories }, parentId, calendar, {
      within,
      ...(avoidIds === undefined ? {} : { avoidIds }),
      historiesBefore: before,
      ...(reused === undefined ? {} : { reuseDirectDomainId: reused }),
    });
    if (result.kind === 'failed') {
      const { at, leaf } = result.failure;
      return { ok: false, reason: { code: 'parentLeafWithChildren', at, parentId, parentName: featureDisplayName(leaf) } };
    }
    if (result.kind === 'materialized') histories = result.project.histories;
  }

  // 作り替えても残る（上位領域を指すのが直轄領だけ）なら断る。
  const left = newlyLeafWithChildren(was, histories, candidates, calendar);
  for (const [parentId, intervals] of left) {
    const at = intervals[0]!.start;
    const record = recordAt(histories, parentId, at, calendar);
    return {
      ok: false,
      reason: {
        code: 'parentLeafWithChildren',
        at,
        parentId,
        parentName: record === undefined ? String(parentId) : featureDisplayName(record),
      },
    };
  }
  return { ok: true, histories };
}
