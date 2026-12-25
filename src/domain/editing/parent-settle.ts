// 確定に伴う上位領域の側の後始末。下位領域を全部失った上位領域を居ない区間だけ切る（重なりの解決だけ）・
// 下位領域の一覧（`childIds`）を揃える・形を持つ末端の行き先を集約地物＋直轄領に作り替える・形を無くして居なくなった
// 地物の上位領域を片付ける。
//
// 分割・穴あけ・合体（結合）・所属変更・通常編集の確定と、追加の後始末（`settle-after-add.ts`）が使う。確定のファイルのうち、読み込むのは土台（`anchor-write.ts`）だけ。純粋。

import { compare as compareTime } from '../time/normalized';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import { idToString, type FeatureId } from '../ids';
import { FEATURE_KIND, featureDisplayName, type LeafFeature } from '../feature';
import { recordWindowAt, type EmptiedParentPlan } from '../affiliation/emptied-parents';
import { syncAggregateChildIds as syncAggregateChildIdsInHistories } from '../affiliation/interval-edit';
import { cutOwnedSeries } from '../affiliation/direct-domain-records';
import { intersectIntervals, mergeIntervals, subtractIntervals, type TimeInterval } from '../affiliation/series-intervals';
import { dropVacatedAggregates, withAncestors } from '../affiliation/vacated-aggregates';
import { AffiliationDirectDomainError } from '../affiliation/direct-domain-refusal';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import {
  directDomainToReuse,
  tryMaterializeDirectDomainOverTime,
} from '../promotion/materialize-over-time';
import { existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
import { featureRecordAtIn } from './containing-history';
import { withHistories } from './anchor-write';

/**
 * 下位領域を全て失った上位領域を、計画（`affiliation/emptied-parents.ts`）どおり、居なくなる区間だけ自分の系列から
 * 切る（重なりの解決。`ui/consistency-resolution.ts` の `cutAdjustExistence`）。上位領域の錨には上位領域だけが載る
 * （記録の置き場は 1 通り。B58）ので、ほかの地物の記録は一緒に切れない。区間の外の記録は、編集の前の姿のまま残る。
 * 切った後に持ち主の載る錨が残らなければ（中身の無い錨だけが残る形も。`ownerless-history.ts`、B270）系列ごと落とす。純粋。
 */
export function cutEmptiedParents(
  histories: readonly FeatureHistory[],
  plans: readonly EmptiedParentPlan[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  let out = histories;
  for (const { featureId: cutId, lost } of plans) {
    const index = out.findIndex((h) => h.featureId === cutId);
    const own = index >= 0 ? out[index] : undefined;
    if (own === undefined) continue;
    const series = cutOwnedSeries(own.series, cutId, lost, calendar);
    out = series === undefined
      ? out.filter((_, i) => i !== index)
      : out.map((h, i) => (i === index ? { featureId: cutId, series } : h));
  }
  return out;
}

/**
 * 1 枚の面（末端地物）の記録を持つ `underId` を指す集約地物の記録のうち、その集約地物が存在しない年の分を切る。残すと、
 * 直轄領の作り替え（`tryMaterializeDirectDomainOverTime`）が記録で下位領域を数えるので、存在しない集約地物のために、その年の
 * 1 枚の面を集約地物 ＋ 直轄領に作り替えてしまう。
 *
 * 切るのは、`underId` がその年に 1 枚の面のまま残る分だけ。直轄領でない下位領域がほかに存在する年は、`underId` はどのみち
 * 集約地物になるので、記録を残す（後で下位領域が戻れば、そこに存在する）。確定の前の記録 `before` でも存在せず、`underId` を
 * 指していた年の分も残す（この確定が触っていない記録）。前から存在しない年でも、この確定で `underId` の下へ移した分は切る。
 * 切るものが無ければ `histories` を返す。純粋。
 */
function cutAbsentYearsUnderLeaf(
  before: readonly FeatureHistory[],
  histories: readonly FeatureHistory[],
  underId: FeatureId,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const index = existenceIndexOf(histories, calendar);
  const was = existenceIndexOf(before, calendar);
  const pointing = new Map<FeatureId, TimeInterval[]>();
  const occupied: TimeInterval[] = [];
  for (const { childId, span } of index.pointingAt.get(underId) ?? []) {
    if (span.kind === FEATURE_KIND.Aggregate) pointing.set(childId, [...(pointing.get(childId) ?? []), span.interval]);
    else if (span.directDomainOf === undefined) occupied.push(span.interval);
  }
  if (pointing.size === 0) return histories;
  for (const [id, spans] of pointing) {
    occupied.push(...intersectIntervals(mergeIntervals(spans, calendar), existenceIntervals(index, id), calendar));
  }
  const leafYears = (index.spansOf.get(underId) ?? []).flatMap((s) => (s.kind === FEATURE_KIND.Leaf ? [s.interval] : []));
  const staysLeaf = subtractIntervals(mergeIntervals(leafYears, calendar), mergeIntervals(occupied, calendar), calendar);
  if (staysLeaf.length === 0) return histories;

  let out = histories;
  for (const [id, spans] of pointing) {
    const pointedBefore = (was.spansOf.get(id) ?? []).flatMap((s) =>
      s.kind === FEATURE_KIND.Aggregate && s.parentId === underId ? [s.interval] : [],
    );
    const untouched = subtractIntervals(mergeIntervals(pointedBefore, calendar), existenceIntervals(was, id), calendar);
    const absent = subtractIntervals(mergeIntervals(spans, calendar), existenceIntervals(index, id), calendar);
    const cuts = subtractIntervals(intersectIntervals(staysLeaf, absent, calendar), untouched, calendar);
    if (cuts.length === 0) continue;
    out = out.flatMap((h) => {
      if (h.featureId !== id) return [h];
      const series = cutOwnedSeries(h.series, id, cuts, calendar);
      return series === undefined ? [] : [{ featureId: id, series }];
    });
  }
  return out;
}

/** {@link materializeDestinationDirectDomain} の渡し方。 */
interface DestinationDirectDomainOptions {
  /**
   * 行き先が **確定の年に** 形を持つ末端で、この確定で初めて下位領域を得るか。真なら、子を持つ末端の全部の錨を
   * 作り替え（確定の年の錨は確定の年より前に始まっていることが多いので、年で区切らない）、確定の年に集約地物に
   * ならなければ提案と食い違っているので投げる。偽なら（確定の年は集約地物）、確定の年から後に始まる錨だけを見て、
   * 末端へ戻る錨が無ければ何もしない。
   */
  readonly promoted: boolean;
  /** 採番で避ける id（編集の前の全部の id。`MaterializeOverTimeOptions.avoidIds`）。 */
  readonly avoidIds: ReadonlySet<string>;
  /** 作り替えられなかったときの断りの文が言う操作の名前（コマンドの名前。所属変更・結合・分割・穴あけ）。 */
  readonly operation: string;
  /** 分割・穴あけで新しくできた地物が後の年にも下位領域として残るための作り替えか（断りの文を分ける）。 */
  readonly newFeatureStays?: boolean;
  /** 新しく作る直轄領の型（`MaterializeOverTimeOptions.directDomainTemplate`）。 */
  readonly directDomainTemplate?: LeafFeature;
  /** 新しく書く直轄領の区間の名前（`MaterializeOverTimeOptions.directDomainName`）。 */
  readonly directDomainName?: { readonly name: string; readonly from: TimePoint };
}

/** 地物 `featureId` が、`from` の年から後に始まる錨で、形を持つ末端として載っているか。 */
export function revertsToLeafFrom(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  from: TimePoint,
  calendar: Calendar,
): boolean {
  return histories.some((h) =>
    h.series.entries.some(
      (e) =>
        compareTime(e.start, from, calendar) >= 0 &&
        e.anchor.snapshot.features.some((f) => f.id === featureId && f.kind === FEATURE_KIND.Leaf),
    ),
  );
}

/**
 * **行き先の形を持つ末端を、下位領域を持つ錨で集約地物 ＋ 直轄領に作り替える**（FR-37）。読み込みの修復・追加の
 * 後始末と同じ `tryMaterializeDirectDomainOverTime` を通す。所属変更の確定（手順 3c と、後の年に末端へ戻る行き先）と、
 * 合体（結合）の確定（結果地物の置き場。B249・B250。所有者の答え 2026-12-10「所属変更フローと同じにする」）が通る
 * 1 本（教訓 §5.44）。
 * - 直轄領は、行き先が **編集の前から** 持っていたものがあれば使い回す（B219。所有者の裁定 2026-11-03「直轄領を 1 つに
 *   保つ」。`directDomainToReuse` を編集の前の記録 `root.histories` に当てる）。`moving` は、いま移す地物。それが別の
 *   上位領域の直轄領だった（印を持つ）とき、使い回す相手に選ぶと、移す地物の形を行き先の残りの形で書き換えてしまう。
 *   結合では結合の主体を渡す（結合で消える直轄領を使い回さない）。
 * - その年に存在しない集約地物のためには作り替えない。先に、その年の記録を切る（{@link cutAbsentYearsUnderLeaf}）。
 * - 作り替えられなければ（後の年の形が解けない・面積が保てない）、確定させない（形を持ったまま子を持つ末端を黙って
 *   確定しない）。どの年のどの地物の形かを持たせて投げ、画面の守りがその年と名前を入れた文の断りに変える
 *   （`affiliation/direct-domain-refusal.ts`）。
 * 作り替えた記録を返す（切る記録も作り替える錨も無ければ `histories` のまま）。純粋。
 */
export function materializeDestinationDirectDomain(
  root: DomainProject,
  histories: readonly FeatureHistory[],
  destinationId: FeatureId,
  moving: ReadonlySet<FeatureId>,
  anchorTime: TimePoint,
  calendar: Calendar,
  options: DestinationDirectDomainOptions,
): readonly FeatureHistory[] {
  if (!options.promoted && !revertsToLeafFrom(histories, destinationId, anchorTime, calendar)) return histories;
  const reused = directDomainToReuse(root.histories, destinationId, moving)?.featureId;
  const current = cutAbsentYearsUnderLeaf(root.histories, histories, destinationId, calendar);
  const result = tryMaterializeDirectDomainOverTime(withHistories(root, current), destinationId, calendar, {
    ...(options.promoted ? {} : { notBefore: anchorTime }),
    avoidIds: options.avoidIds,
    historiesBefore: root.histories,
    ...(reused === undefined ? {} : { reuseDirectDomainId: reused }),
    ...(options.directDomainTemplate === undefined ? {} : { directDomainTemplate: options.directDomainTemplate }),
    ...(options.directDomainName === undefined ? {} : { directDomainName: options.directDomainName }),
  });
  if (result.kind === 'failed') {
    const { at, leaf, stage, contact } = result.failure;
    // 作れなかった区間が確定の年に始まるなら、いま画面に出ている年の形の話（確定の年に下位領域を得るので、行き先の
    // 錨は確定の年で割られ、その片の始まりが確定の年になる）。断りの文が年を言い分けられるように持たせる（B198 の (2)）。
    const atCommitYear = compareTime(at, anchorTime, calendar) === 0;
    throw new AffiliationDirectDomainError(
      destinationId,
      featureDisplayName(leaf),
      at,
      stage,
      contact,
      options.operation,
      atCommitYear,
      options.newFeatureStays === true,
    );
  }
  if (!options.promoted) return result.kind === 'materialized' ? result.project.histories : current;
  if (
    result.kind !== 'materialized' ||
    featureRecordAtIn(result.project.histories, destinationId, anchorTime, calendar)?.kind !== FEATURE_KIND.Aggregate
  ) {
    // 確定の年に子を持つ末端のはずなのに、作り替える錨が無かった。提案と食い違っている。
    throw new Error(`U44: could not materialize the direct domain of ${idToString(destinationId)} over time`);
  }
  return result.project.histories;
}

/**
 * **集約地物の下に面を足したあと、子の並び（`childIds`）を揃える**（B39 の 1 回目の直しで入れ、
 * 後始末を戻したあとも残したもの）。追加は新しい系列を足すだけで親の子の並びを書き換えないので、
 * 揃えないと次に開いたときに「子の並びの食い違い」で修復を聞かれる。揃える向きは常に
 * `parentId` から（U08）。地物の形・所属は何も変えない（分け残しも削らない）。集約地物の記録は
 * 自分の系列にある（記録の置き場は 1 通り。B58）。
 *
 * 純粋。何も変わらなければ `root` をそのまま返す。
 */
export function syncAggregateChildrenAfterAdd(
  root: DomainProject,
  parentId: FeatureId,
  calendar: Calendar,
): DomainProject {
  const histories = syncAggregateChildIdsInHistories(root.histories, [parentId], calendar);
  return histories === root.histories ? root : withHistories(root, histories);
}

/**
 * **形を無くして `at` の年から居なくなった地物 `vanishedId` の、上位領域の後始末**（バグ狩り 6 回目の H2）。削除の写しの
 * 確定は `at` に効いていた記録から地物を外すだけなので、そのままでは上位領域の下位領域の一覧に残る。
 *
 * 1. 元の上位領域 `parentId` の下位領域の一覧から、居なくなった区間（`at` に効いていた記録の間）だけ外す。後の記録で
 *    再び現れれば、そこからは一覧に残る（B176）。ほかの子・ほかの年の一覧は書かれたまま残す（前からの食い違いを黙って
 *    書き換えない）。
 * 2. 下位領域を全て失った上位領域の記録は切らない。その年に存在しないことは、読む側が決める（問 2 の段 Q2-8。
 *    `hierarchy/existence.ts`）。形を無くした地物の内容の無い歴史の錨を削除する・開始年を後ろへ動かすと、上位領域も
 *    その上も、記録のまま存在する。
 * 3. どの年にも存在しなくなった上位領域（その上も）だけ、記録ごと落とす（`dropVacatedAggregates`。存続期間の編集・
 *    所属変更と同じ 1 本）。落とした上位領域を指す所属と一覧の載りは、呼び手が `scrubReferencesToVanished` で外す。
 *
 * `before` は確定の前の記録、`histories` は削除を当てた後の記録。純粋。
 */
export function settleParentsAfterVanish(
  before: readonly FeatureHistory[],
  histories: readonly FeatureHistory[],
  vanishedId: FeatureId,
  parentId: FeatureId | undefined,
  at: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const window = recordWindowAt(before, vanishedId, at, calendar);
  if (parentId === undefined || window === undefined) return histories;
  const listed = syncChildIdsPartly(histories, [], new Map([[parentId, new Map([[vanishedId, [window]]])]]), calendar);
  return dropVacatedAggregates(
    before,
    listed,
    withAncestors(existenceIndexOf(before, calendar), [parentId]),
    calendar,
  );
}

/**
 * 上位領域の下位領域の一覧を揃える（結ぶの確定の手順 7 と、形を無くした地物の後始末 {@link settleParentsAfterVanish} が
 * 通す 1 本）。`whole` は全部の子で揃える上位領域、`partial` は載せた子の出入りだけを（区間を添えれば、その
 * 区間の中でだけ）揃える上位領域（`syncAggregateChildIds` の `onlyChildren`）。`options.notBefore` を渡すと、
 * その年より前の一覧は書かれたまま残す（B359）。揃えて一覧が変わらない上位領域は
 * 書き換えない（同じ参照のまま）。上位領域の錨には上位領域だけが載る（記録の置き場は 1 通り。B58）ので、揃えて
 * 錨を割っても、ほかの地物の記録は写らない。純粋。
 */
export function syncChildIdsPartly(
  histories: readonly FeatureHistory[],
  whole: Iterable<FeatureId>,
  partial: ReadonlyMap<FeatureId, ReadonlyMap<FeatureId, readonly TimeInterval[] | null>>,
  calendar: Calendar,
  options?: { readonly notBefore?: TimePoint },
): readonly FeatureHistory[] {
  const touched = [...whole, ...partial.keys()];
  if (touched.length === 0) return histories;
  return syncAggregateChildIdsInHistories(histories, touched, calendar, partial, options);
}
