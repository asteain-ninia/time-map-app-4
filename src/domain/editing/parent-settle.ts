// 確定に伴う上位領域の側の後始末。下位領域を全部失った上位領域を居ない区間だけ切る・下位領域の一覧（`childIds`）を
// 揃える・形を持つ末端の行き先を集約地物＋直轄領に作り替える・形を無くして居なくなった地物の上位領域を片付ける。
//
// 分割・穴あけ・合体（結合）・所属変更・通常編集の確定と、追加の後始末（`settle-after-add.ts`）・削除
// （`deletion/bundle.ts`）が使う。確定のファイルのうち、読み込むのは土台（`anchor-write.ts`）だけ。純粋。

import { resolveAt } from '../anchor-series';
import { compare as compareTime } from '../time/normalized';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import { idToString, type FeatureId } from '../ids';
import { FEATURE_KIND, featureDisplayName, isDirectDomainLeaf, type LeafFeature } from '../feature';
import { existenceDiff, existenceIndexOf } from '../hierarchy/existence';
import {
  childrenToResyncAfterCut,
  planVanishEmptiedParents,
  recordWindowAt,
  type EmptiedParentPlan,
} from '../affiliation/emptied-parents';
import {
  cutSeries,
  syncAggregateChildIds as syncAggregateChildIdsInHistories,
  type TimeInterval,
} from '../affiliation/interval-edit';
import { AffiliationDirectDomainError } from '../affiliation/direct-domain-refusal';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import {
  directDomainToReuse,
  tryMaterializeDirectDomainOverTime,
} from '../promotion/materialize-over-time';
import { featureRecordAtIn } from './containing-history';
import { seriesCarriesOwner } from './ownerless-history';
import { withHistories } from './anchor-write';

/**
 * **自動で消える上位領域** を、計画（`affiliation/emptied-parents.ts`）どおり、居なくなる区間だけ自分の系列から
 * 切る（所属変更と結ぶの確定が通る 1 本。B229）。上位領域の錨には上位領域だけが載る（記録の置き場は 1 通り。
 * B58）ので、ほかの地物の記録は一緒に切れない。区間の外の記録は、編集の前の姿のまま残る。確定の年に消すはずの上位領域が、切った後もその年に居れば、
 * 提案と記録が食い違っているので投げる。切った後に持ち主の載る錨が残らなければ（中身の無い錨だけが残る形も。
 * `ownerless-history.ts`、B270）系列ごと落とす。純粋。
 */
export function cutEmptiedParents(
  histories: readonly FeatureHistory[],
  plans: readonly EmptiedParentPlan[],
  anchorTime: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  let out = histories;
  for (const { featureId: cutId, emptiedAtStart, lost } of plans) {
    const index = out.findIndex((h) => h.featureId === cutId);
    const own = index >= 0 ? out[index] : undefined;
    if (own === undefined) continue;
    const series = cutSeries(own.series, cutId, lost, calendar);
    if (emptiedAtStart && resolveAt(series, anchorTime, calendar).kind === 'present') {
      // 提案は確定の年に消すと言っているのに、記録からはその年に下位領域が居ると読める。食い違っている。
      throw new Error(`U44: auto-removed a feature that still has children: ${idToString(cutId)}`);
    }
    out =
      !seriesCarriesOwner(series, cutId)
        ? out.filter((_, i) => i !== index)
        : out.map((h, i) => (i === index ? { featureId: cutId, series } : h));
  }
  return out;
}

/**
 * 計画どおり居ない区間を切った後に、**下位領域の無い自分の記録だけが残って、どの年にも存在しなくなった上位領域** を
 * 系列ごと落とす（B381・B496。所属変更と合体（結合）の確定が通る 1 本）。
 *
 * - 見るのは計画に載り、居なくなる区間のある上位領域だけで、前はどこかの年に存在していたものに限る。前からどの年にも
 *   存在しない記録は触らない。確定の年に空になるか、後の年にだけ空になるか（`emptiedAtStart`）は問わない。
 * - 下位領域の一覧にまだ載っているのが、もう記録の無い地物と、この片付けで一緒に消える上位領域だけなら、空と数える。
 *   消えた地物の一覧からの掃除（`scrubReferencesToVanished`）は後に走るので、数えないと、国が消えた連合が空のまま残る。
 * - 重複した持ち主・別の系列に載る記録は修復の仕事なので触らない。直轄領の記録がなお指す国も残す。国の記録を
 *   消して参照と印を外すと、存在しなかった直轄領がふつうの面として現れるため。
 *
 * 純粋。
 */
export function dropVacatedAggregates(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  plans: readonly EmptiedParentPlan[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  const emptied = new Set(plans.filter((plan) => plan.lost.length > 0).map((plan) => plan.featureId));
  if (emptied.size === 0) return after;
  /** 自分の空の記録だけの系列の、下位領域の一覧に残っている id。 */
  const listed = new Map<FeatureId, Set<FeatureId>>();
  for (const { featureId, series } of after) {
    if (!emptied.has(featureId) || series.entries.length === 0) continue;
    const children = new Set<FeatureId>();
    const own = series.entries.every(({ anchor }) => {
      const [self] = anchor.snapshot.features;
      if (anchor.snapshot.features.length !== 1 || anchor.snapshot.vertices.byId.size > 0) return false;
      if (self?.id !== featureId || self.kind !== FEATURE_KIND.Aggregate) return false;
      for (const id of self.childIds) children.add(id);
      return true;
    });
    if (own) listed.set(featureId, children);
  }
  if (listed.size === 0) return after;
  for (const histories of [before, after]) {
    const seen = new Set<FeatureId>();
    for (const history of histories) {
      if (seen.has(history.featureId)) listed.delete(history.featureId);
      seen.add(history.featureId);
      for (const entry of history.series.entries) {
        for (const feature of entry.anchor.snapshot.features) {
          if (feature.id !== history.featureId) listed.delete(feature.id);
          if (histories === after && isDirectDomainLeaf(feature) && feature.parentId !== undefined) {
            listed.delete(feature.parentId);
          }
        }
      }
      if (listed.size === 0) return after;
    }
  }
  const removed = new Set(
    existenceDiff(existenceIndexOf(before, calendar), existenceIndexOf(after, calendar), listed.keys())
      .filter((change) => change.whole)
      .map((change) => change.featureId),
  );
  const remaining = new Set(after.map((history) => history.featureId).filter((id) => !removed.has(id)));
  // 残る地物を一覧に持つ上位領域は落とさない。落とさないと決めた上位領域を持つ、その上も同じ。
  for (let changed = true; changed;) {
    changed = false;
    for (const id of removed) {
      if (![...listed.get(id)!].some((child) => remaining.has(child))) continue;
      removed.delete(id);
      remaining.add(id);
      changed = true;
    }
  }
  return removed.size === 0 ? after : after.filter((history) => !removed.has(history.featureId));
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
 * - 作り替えられなければ（後の年の形が解けない・面積が保てない）、確定させない（形を持ったまま子を持つ末端を黙って
 *   確定しない）。どの年のどの地物の形かを持たせて投げ、画面の守りがその年と名前を入れた文の断りに変える
 *   （`affiliation/direct-domain-refusal.ts`）。
 * 作り替えた記録を返す（作り替える錨が無ければ `histories` のまま）。純粋。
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
  const result = tryMaterializeDirectDomainOverTime(withHistories(root, histories), destinationId, calendar, {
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
  if (!options.promoted) return result.kind === 'materialized' ? result.project.histories : histories;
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
 * 確定は `at` に効いていた記録から地物を外すだけなので、上位領域の下位領域の一覧に残り、最後の下位領域なら下位領域の
 * 無い上位領域が残っていた。
 *
 * 1. 下位領域を全て失う上位領域は、下位領域が居ない間だけ居なくする（FR-35。計画は押す前の板と同じ
 *    `planVanishEmptiedParents` を確定の前の記録 `before` に当てる。切り方は所属変更・結ぶと同じ
 *    {@link cutEmptiedParents}）。
 * 2. 元の上位領域 `parentId` の下位領域の一覧から、居なくなった区間（`at` に効いていた記録の間）だけ外す。後の記録で
 *    再び現れれば、そこからは一覧に残る（B176）。1 で切った上位領域を載せていた上位領域（連合）も、切った区間だけ
 *    揃える。ほかの子・ほかの年の一覧は書かれたまま残す（前からの食い違いを黙って書き換えない）。
 *
 * `histories` は削除を当てた後の記録。純粋。
 *
 * 全部の年から削除の掃除（`deletion/bundle.ts` の `deleteFeatureFromHistories`）で、下位領域を全て失って一部の年の
 * 記録からだけ外れた集約地物も、外れた記録ごとにこの 1 本を通す（バグ狩り hunt7a の F4。B285。教訓 §5.44）。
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
  const plans = planVanishEmptiedParents(before, vanishedId, at, calendar);
  const out = cutEmptiedParents(histories, plans, at, calendar);

  const only = new Map<FeatureId, Map<FeatureId, readonly TimeInterval[] | null>>();
  const syncChild = (aggId: FeatureId, childId: FeatureId, within: readonly TimeInterval[] | null): void => {
    const children = only.get(aggId) ?? new Map<FeatureId, readonly TimeInterval[] | null>();
    children.set(childId, within);
    only.set(aggId, children);
  };
  for (const [aggId, children] of childrenToResyncAfterCut(before, plans, calendar)) {
    for (const childId of children) syncChild(aggId, childId, null);
  }
  syncChild(parentId, vanishedId, [window]);
  return syncChildIdsPartly(out, [], only, calendar);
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
