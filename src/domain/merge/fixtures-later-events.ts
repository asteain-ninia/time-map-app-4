// 単体テスト用の部品: 集約地物を含む合体（結合）を確定した記録から、合体した年より新しい年に起きたことを読み取る。
// 予告の計画（`later-events.ts`）は使わず、合体の前後の記録を年ごとに比較するだけにする（性質テストが、予告と突き
// 合わせる）。

import { existingSliceAt } from '../hierarchy/existence';
import { FEATURE_KIND, isDirectDomainLeaf, type Feature } from '../feature';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import type { MergeLaterEvents } from './later-events';

export interface RecordedLaterEvents {
  /** 起きたことのある年だけ（`changed` の `~` は、主体がその年に 1 枚の面であること）。 */
  readonly events: readonly { readonly year: number; readonly changed: readonly string[]; readonly ended: readonly string[]; readonly children: readonly string[] }[];
  readonly end: number | null;
  readonly returns: readonly string[];
}

interface Year {
  readonly byId: ReadonlyMap<string, Feature>;
  /** 末端地物の輪郭（輪ごとの座標。番号・輪の並び・始点・向きは見ない）。 */
  readonly outlineOf: (id: string) => string;
}

/** 輪の点の並び（始点と向きを、文字列がいちばん小さくなるものに揃える）。 */
function cyclic(points: readonly string[]): string {
  const from = points.reduce((best, p, i) => (p < points[best]! ? i : best), 0);
  const forward = [...points.slice(from), ...points.slice(0, from)];
  const backward = [...forward.slice(0, 1), ...forward.slice(1).reverse()];
  return [forward.join(' '), backward.join(' ')].sort()[0]!;
}

function yearOf(histories: readonly FeatureHistory[], year: number, calendar: Calendar): Year {
  const slice = existingSliceAt(histories, timePointYear(year), calendar);
  const byId = new Map(slice.features.map((f) => [String(f.id), f]));
  const outlineOf = (id: string): string => {
    const feature = byId.get(id);
    const store = slice.entries.find((e) => String(e.ownerId) === id)?.vertices;
    if (feature?.kind !== FEATURE_KIND.Leaf || store === undefined) return '';
    return feature.shape.rings
      .map((ring) => {
        const points = ring.vertexIds.map((v) => {
          const { lon, lat } = store.byId.get(v)!.coordinate;
          return `${String(lon === -180 ? 180 : lon)},${String(lat)}`;
        });
        return `${ring.kind}[${cyclic(points)}]`;
      })
      .sort()
      .join('');
  };
  return { byId, outlineOf };
}

/** `id` から上へたどって最初に当たる `ids` の地物（`id` 自身も見る）。 */
function nearest(id: string, ids: ReadonlySet<string>, { byId }: Year): string | undefined {
  const walked = new Set<string>();
  for (let at: string | undefined = id; at !== undefined && !walked.has(at); at = parentOf(byId.get(at))) {
    if (!byId.has(at)) return undefined;
    if (ids.has(at)) return at;
    walked.add(at);
  }
  return undefined;
}
const parentOf = (f: Feature | undefined): string | undefined => (f?.parentId === undefined ? undefined : String(f.parentId));

/**
 * 合体の前の記録 `before` と確定した記録 `after` から読む（年だけの記録に使う）。`stopsAtAbsence` は、存在しない期間の後に
 * 再び存在する主体を、元の地物として残す選択で確定したか。
 */
export function recordedLaterEvents(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  at: number,
  targetIds: readonly string[],
  endingIds: readonly string[],
  resultId: string,
  calendar: Calendar,
  stopsAtAbsence = false,
): RecordedLaterEvents {
  const targets = new Set(targetIds);
  const ending = new Set(endingIds);
  const result = new Set([resultId]);
  const years = [
    ...new Set([...before, ...after].flatMap((h) => h.series.entries.flatMap((e) => [e.start.year, ...(e.end === null ? [] : [e.end.year])]))),
  ]
    .filter((year) => year > at)
    .sort((a, b) => a - b);

  /** 主体の自分の土地（1 枚の面か、直轄領）の輪郭。 */
  const ownLand = (id: string, y: Year): string =>
    y.outlineOf(id) || [...y.byId.values()].filter((f) => isDirectDomainLeaf(f) && parentOf(f) === id).map((f) => y.outlineOf(String(f.id))).join('');
  const resultLand = (y: Year): string => ownLand(resultId, y);
  const inResult = (id: string, y: Year): boolean => nearest(id, result, y) !== undefined;

  // 直接移された普通の州を確定後の断面から独立に拾う。一旦、結果地物の別の下位領域の下へ移っても
  // その州が後で外へ移る場合を比べる。
  const adopted = new Set<string>();
  for (const year of [at, ...years]) {
    const pre = yearOf(before, year, calendar);
    const post = yearOf(after, year, calendar);
    for (const [id, feature] of post.byId) {
      const parent = parentOf(pre.byId.get(id));
      if (!targets.has(id) && !isDirectDomainLeaf(feature) && parentOf(feature) === resultId &&
          parent !== undefined && ending.has(parent)) adopted.add(id);
    }
  }
  const events: { year: number; changed: string[]; ended: string[]; children: string[] }[] = [];
  const returns = new Map<string, number>();
  // 消える主体のうち、合体した年から記録が途切れずに続いているものと、続く末端地物のうち結果地物の下で終わったもの。
  const running = new Set(endingIds);
  const finished = new Set<string>();
  let end: number | null = null;
  for (const year of years) {
    const [preWas, pre, postWas, post] = [
      yearOf(before, year - 1, calendar),
      yearOf(before, year, calendar),
      yearOf(after, year - 1, calendar),
      yearOf(after, year, calendar),
    ];
    const recorded = (id: string): boolean =>
      before.some((h) =>
        h.series.entries.some((e, i, all) => {
          const next = all[i + 1]?.start.year ?? Infinity;
          return e.start.year <= year && year < Math.min(e.end?.year ?? Infinity, next) && e.anchor.snapshot.features.some((f) => String(f.id) === id);
        }),
      );
    const landChanged = resultLand(postWas) !== resultLand(post);
    const event = { year, changed: [] as string[], ended: [] as string[], children: [] as string[] };
    for (const id of targetIds) {
      const wasRunning = running.has(id);
      if (ending.has(id)) {
        if (wasRunning && (!recorded(id) || (stopsAtAbsence && !pre.byId.has(id)))) running.delete(id);
        if (!returns.has(id) && post.byId.has(id)) returns.set(id, year);
        if (landChanged && running.has(id) && pre.byId.has(id) && ownLand(id, preWas) !== ownLand(id, pre)) {
          event.changed.push(pre.byId.get(id)?.kind === FEATURE_KIND.Leaf ? `${id}~` : id);
        }
      } else if (post.byId.has(id)) {
        if (inResult(id, post)) finished.delete(id);
        else if (finished.has(id) && !returns.has(id)) returns.set(id, year);
      }
      if (!preWas.byId.has(id) || pre.byId.has(id)) continue;
      // 対象に選んだ別の国の直轄領は、結果地物の新しい番号の直轄領にまとまると、確定した記録に残らない。
      // 土地がほかの主体に引き継がれて残る年も、消える主体と同じく、結果地物の形が変われば終わりと読む（B559）。
      const folded = !ending.has(id) && !postWas.byId.has(id) && isDirectDomainLeaf(preWas.byId.get(id)!) && resultLand(postWas) !== '';
      if (!(ending.has(id) ? wasRunning : folded || inResult(id, postWas))) continue;
      if (!ending.has(id)) finished.add(id);
      const others = [...preWas.byId.values()].filter(
        (f) =>
          f.kind !== FEATURE_KIND.Aggregate &&
          nearest(String(f.id), targets, preWas) === id &&
          inResult(String(f.id), postWas) &&
          !(ending.has(id) && isDirectDomainLeaf(f) && parentOf(f) === id),
      );
      const leaves = others.some((f) => !inResult(String(f.id), post));
      if (leaves || ((ending.has(id) || folded) && landChanged && ownLand(id, preWas) !== '')) event.ended.push(id);
    }
    // B559: 予告と同じ区間計算はせず、確定した前後の地物を直接比較する。
    // 主体自身・直轄領・主体の終了や戻りだけで変わった所属は、別の予告が言う。
    for (const id of adopted) {
      const old = postWas.byId.get(id);
      const live = post.byId.get(id);
      const wasIn = inResult(id, postWas);
      const isIn = inResult(id, post);
      if (wasIn === isIn) continue;
      if (isIn) {
        if (live === undefined || isDirectDomainLeaf(live) ||
            (old !== undefined && parentOf(preWas.byId.get(id)) === parentOf(pre.byId.get(id)))) continue;
        event.children.push(`added:${id}`);
        continue;
      }
      const oldParent = parentOf(preWas.byId.get(id));
      if (old === undefined || isDirectDomainLeaf(old) ||
          (oldParent !== undefined && event.ended.includes(oldParent))) continue;
      if (live === undefined) event.children.push(`ended:${id}`);
      else if (parentOf(pre.byId.get(id)) !== oldParent) {
        const parent = parentOf(live);
        if (parent !== undefined && post.byId.get(parent)?.kind === FEATURE_KIND.Aggregate) event.children.push(`moved:${id}:${parent}`);
        else event.children.push(`topLevel:${id}`);
      }
    }
    event.children.sort();
    if (event.changed.length + event.ended.length + event.children.length > 0) events.push(event);
    if (post.byId.has(resultId)) end = null;
    else if (postWas.byId.has(resultId)) end = year;
  }
  const last = end;
  return {
    events: last === null ? events : events.filter((e) => e.year < last),
    end,
    returns: targetIds.flatMap((id) => (returns.has(id) ? [`${id}@${String(returns.get(id))}`] : [])),
  };
}

/** 予告の計画を、{@link recordedLaterEvents} と比べる形にする。 */
export function plannedLaterEvents(plan: Extract<MergeLaterEvents, { readonly kind: 'ok' }>): RecordedLaterEvents {
  return {
    events: plan.events.map(({ at, changed, ended, children }) => ({
      year: at.year,
      changed: changed.map(({ featureId, asLeaf }) => `${String(featureId)}${asLeaf ? '~' : ''}`),
      ended: ended.map(String),
      children: children.map((c) => c.kind === 'moved' ? `moved:${String(c.featureId)}:${String(c.destinationId)}` : `${c.kind}:${String(c.featureId)}`).sort(),
    })),
    end: plan.end === null ? null : plan.end.year,
    returns: plan.returns.map((back) => `${String(back.featureId)}@${String(back.at.year)}`),
  };
}
