// UI layer — the LIVE time-existence resolver over the committed DomainProject.
//
// WHY THIS FILE EXISTS (教訓 5.5 / 5.6 / 5.29 — 単一の真実源):
// The session store (U16) re-validates time-dependent selection on EVERY
// time-change through an injected {@link ExistenceResolver} (existence.ts). The
// store re-implements NO time logic — it calls the injected predicates opaquely.
// The composition root must therefore supply predicates bound to the LIVE domain
// root so a time change actually deselects a feature / vertex that ceased to
// exist at the new time (FR-64 / FR-66 / FR-70). Before this, App.tsx created the
// store with NO `existence` option, so it fell back to ALWAYS_PRESENT_RESOLVER
// and the documented re-validation funnel was a silent no-op in the shipped app:
// selecting a feature effective only in [t0, t1] then moving the timeline past t1
// left it the active selection (property panel / delete / edit-move all acted on
// a feature `resolveAt` no longer returned) even though the map had dropped it.
//
// The resolution rule is the SAME live-lookup the renderer / hit-test / knife use
// (featuresAt / verticesAt), so "exists for re-validation" == "drawn / hittable"
// — no second truth source that could drift. The resolver reads the root through
// an injected `getRoot` thunk (NOT a captured snapshot, 教訓 5.6): the store is
// created before its own state exists, so the root is read live at call time, the
// same getRoot-ref pattern recordCommit uses.

import { existenceIntervals } from '../domain/hierarchy/existence';
import { vertexNameAliases } from '../domain/snap-mark';
import { getCalendar } from '../domain/time/calendar';
import { compare as compareTime } from '../domain/time/normalized';
import type { DomainProject } from '../domain/persistence/index';
import { FEATURE_KIND, type Feature } from '../domain/feature';
import type { FeatureId, VertexId } from '../domain/ids';
import type { TimePoint } from '../domain/time/time-point';
import { hasVertex } from '../domain/vertex';

import type { ExistenceResolver } from './state/existence';
import { featureByIdAt, featureExistsAt, liveExistenceIndex, verticesAt } from './live-lookup';

/**
 * 地物が引いている頂点の並び（リングごと。線は 1 本、点は 1 つ）。その地物が
 * その番号を引いているかを見るための読み取り。
 */
function vertexSequences(feature: Feature): readonly { key: string; ids: readonly VertexId[] }[] {
  switch (feature.kind) {
    case FEATURE_KIND.Leaf:
      return feature.shape.rings.map((ring) => ({ key: ring.id, ids: ring.vertexIds }));
    case FEATURE_KIND.Line:
      return [{ key: 'line', ids: feature.vertexIds }];
    case FEATURE_KIND.Point:
      return [{ key: 'point', ids: [feature.vertexId] }];
    case FEATURE_KIND.Aggregate:
      return [];
  }
}

/**
 * Build an {@link ExistenceResolver} bound to the live domain root. The `getRoot`
 * thunk is read on every predicate call so the resolver always sees the CURRENT
 * committed root (a load / new / edit swaps it wholesale), never a stale capture.
 *
 * - `featureExistsAt(id, t)` — the feature is effective at `t` iff it appears in
 *   the union of every present anchor's snapshot at `t` (featuresAt). This is the
 *   exact set the renderer draws and the hit-test picks from (単一真実源).
 * - `vertexExistsAt(owner, vid, t)` — その年の持ち主の地物が `vid` を引いているか。
 *   頂点の体がどこかに在るだけでは足りない ―― 持ち主がその番号を引いていない年で
 *   選択を保つと、別の頂点の選択になってしまう。集約地物は自分の形を持たないので、
 *   その場合だけ頂点の体の存在（verticesAt）で答える。
 */
export function createLiveExistenceResolver(
  getRoot: () => DomainProject,
): ExistenceResolver {
  // 同じ根のまま年を何度も替えるとき、対応のある角の集合は一度だけ作る。
  let relatedRoot: DomainProject | undefined;
  const relatedByOwner = new Map<FeatureId, ReadonlySet<VertexId>>();
  const aliasesById = new Map<VertexId, ReadonlySet<VertexId>>();
  const relatedFor = (root: DomainProject, owner: FeatureId): ReadonlySet<VertexId> => {
    if (relatedRoot !== root) {
      relatedRoot = root;
      relatedByOwner.clear();
      aliasesById.clear();
    }
    const cached = relatedByOwner.get(owner);
    if (cached !== undefined) return cached;
    const seed = (root.selectionRenames ?? []).filter(m => m.ownerFeatureId === owner)
      .flatMap(m => [m.from, m.to]);
    const related = new Set(seed);
    if (related.size > 0) {
      const adjacent = new Map<VertexId, VertexId[]>();
      const add = (a: VertexId, b: VertexId) => {
        const list = adjacent.get(a);
        if (list === undefined) adjacent.set(a, [b]);
        else list.push(b);
      };
      for (const m of root.snapMarks ?? []) {
        if (m.trackedBefore !== undefined && m.trackedBefore !== null) continue;
        add(m.from, m.to);
        add(m.to, m.from);
      }
      const todo = [...related];
      for (let i = 0; i < todo.length; i++) {
        for (const id of adjacent.get(todo[i]!) ?? []) {
          if (related.has(id)) continue;
          related.add(id);
          todo.push(id);
        }
      }
    }
    relatedByOwner.set(owner, related);
    return related;
  };
  const aliasesFor = (root: DomainProject, id: VertexId): ReadonlySet<VertexId> => {
    const cached = aliasesById.get(id);
    if (cached !== undefined) return cached;
    const aliases = vertexNameAliases(root.snapMarks, id);
    for (const alias of aliases) aliasesById.set(alias, aliases);
    return aliases;
  };
  const resolver: ExistenceResolver = {
    featureExistsAt: (featureId: FeatureId, time: TimePoint): boolean =>
      featureExistsAt(getRoot(), time, featureId),
    vertexExistsAt: (
      ownerFeatureId: FeatureId,
      vertexId: VertexId,
      time: TimePoint,
    ): boolean => {
      const root = getRoot();
      const owner = featureByIdAt(root, time, ownerFeatureId);
      if (owner === undefined) return false;
      if (owner.kind === FEATURE_KIND.Aggregate) {
        return hasVertex(verticesAt(root, time), vertexId);
      }
      return vertexSequences(owner).some((seq) => seq.ids.includes(vertexId));
    },
    // B26: どこかの年に存在するか（地図・一覧と同じ読み取り。`featureExistsAt` をどの年で引いても偽なら偽）。
    // 歴史の錨が残っていても、どの年にも存在しない地物（下位領域が 1 つも無いままの集約地物など）は偽
    // （問 2 の段 Q2-2）。編集・取り消しのあとに 1 回だけ読む（年の移動では読まない）。
    featureExistsInAnyYear: (featureId: FeatureId): boolean =>
      existenceIntervals(liveExistenceIndex(getRoot()), featureId).length > 0,
    // 旧番号が別の角に吸着で再利用されたとき、両端だけでは「同じ番号」が
    // 同じ角だと言えない。共有解除の記録を持つ所有者に限って錨ごとの対応を読む。
    ownerCornerForTimeMove: (owner, vertexId, fromTime, toTime) => {
      const root = getRoot();
      if (root.selectionRenames === undefined || root.selectionRenames.length === 0 ||
        !relatedFor(root, owner).has(vertexId)) return undefined;
      const marks = root.selectionRenames.filter(m => m.ownerFeatureId === owner);
      const cal = getCalendar(root.settings.calendarId);
      const compare = (a: TimePoint, b: TimePoint) => compareTime(a, b, cal);
      const forward = compare(fromTime, toTime) < 0;
      if (compare(fromTime, toTime) === 0) return undefined;
      const start = forward ? fromTime : toTime;
      const end = forward ? toTime : fromTime;
      const boundaries = (root.histories.find(h => h.featureId === owner)?.series.entries ?? [])
        .map(e => e.start).filter(t => compare(start, t) < 0 && compare(t, end) < 0)
        .sort(compare);
      const times = [start, ...boundaries, end].filter((t, i, a) => i === 0 || compare(a[i - 1]!, t) !== 0);
      if (!forward) times.reverse();
      let current: VertexId | null = vertexId;
      const pathIds = new Set<VertexId>([vertexId]);
      const affectedIds = new Set<VertexId>();
      for (let i = 0; i + 1 < times.length; i++) {
        const beforeTime = forward ? times[i]! : times[i + 1]!;
        const afterTime = forward ? times[i + 1]! : times[i]!;
        const before = featureByIdAt(root, beforeTime, owner);
        const after = featureByIdAt(root, afterTime, owner);
        if (before === undefined || after === undefined) return undefined;
        const oldIds = new Set(vertexSequences(before).flatMap(s => s.ids));
        const newIds = new Set(vertexSequences(after).flatMap(s => s.ids));
        const within = (at: TimePoint) => compare(beforeTime, at) < 0 && compare(at, afterTime) <= 0;
        const overrides = new Map<VertexId, VertexId | null>();
        const add = (from: VertexId, to: VertexId | null) => {
          if (overrides.has(from) && overrides.get(from) !== to) overrides.set(from, null);
          else overrides.set(from, to);
        };
        const displaced = new Map<VertexId, TimePoint[]>();
        for (const mark of marks) {
          const oldAliases = aliasesFor(root, mark.from);
          const sources = oldIds.has(mark.from) ? [mark.from]
            : [...oldIds].filter(id => oldAliases.has(id));
          if (sources.length !== 1) continue;
          const source = sources[0]!;
          const aliases = aliasesFor(root, mark.to);
          const choices = [...newIds].filter(id => id !== source && !oldIds.has(id) && aliases.has(id));
          // 錨の開始が移されたときは、元の年ではなく、所有者の新旧の引用の
          // 入れ替わりが証拠になる。別の角の吸着には同じ元の年の書き置きが必要。
          const incoming = (root.snapMarks ?? []).some(m =>
            m.trackedBefore === undefined && m.to === mark.from &&
            oldIds.has(m.from) && m.from !== source && !newIds.has(m.from) &&
            (within(m.at) || compare(m.at, mark.at) === 0));
          // 錨を別の錨より後ろに動かすと、解除した角だけが復活する場合も
          // ある。既に別の角が引いている元番号は、同じ境で吸着元が消える
          // 証拠が無い限り、昔の共有解除を使って奪わない。
          if (!within(mark.at) && newIds.has(mark.from) && !incoming) continue;
          if (choices.length === 0 && !(within(mark.at) && incoming && newIds.has(mark.from))) continue;
          add(source, choices.length === 1 ? choices[0]! : null);
          if (newIds.has(mark.from)) {
            const list = displaced.get(mark.from) ?? [];
            list.push(mark.at);
            displaced.set(mark.from, list);
          }
        }
        // 同じ錨の中で別の角が空いた元番号に吸着した場合も、前後の番号と
        // 吸着の書き置きが一致するときだけ、その別の角の対応を確定する。
        for (const [target, at] of displaced) {
          const incoming = new Set((root.snapMarks ?? []).filter(mark =>
            mark.trackedBefore === undefined &&
            (within(mark.at) || at.some(t => compare(t, mark.at) === 0)) &&
            mark.to === target && oldIds.has(mark.from) &&
            !newIds.has(mark.from) && !overrides.has(mark.from)
          ).map(mark => mark.from));
          for (const from of incoming) add(from, incoming.size === 1 ? target : null);
        }
        // 共有解除と別の年で元番号を再利用するときも、実際の吸着元を
        // 優先する。解除した角をこの錨で消した場合、古い対応の逆引きで
        // 元番号を得るのは別の角への誤った選択になる。
        for (const mark of marks) {
          if (oldIds.has(mark.from) || !newIds.has(mark.from)) continue;
          const incoming = new Set((root.snapMarks ?? []).filter(snap =>
            snap.trackedBefore === undefined && within(snap.at) && snap.to === mark.from &&
            oldIds.has(snap.from) && !newIds.has(snap.from)
          ).map(snap => snap.from));
          if (incoming.size === 0) continue;
          for (const source of incoming) add(source, incoming.size === 1 ? mark.from : null);
          const aliases = aliasesFor(root, mark.to);
          // 消した錨と再利用した錨が別でも、消えた角から後の元番号へ
          // 直行する既存の逆引きに戻してはいけない。
          for (const alias of aliases) affectedIds.add(alias);
          const targets = [...newIds].filter(id => aliases.has(id) && !oldIds.has(id) && id !== mark.from);
          for (const source of oldIds) {
            if (!aliases.has(source) || newIds.has(source) || incoming.has(source)) continue;
            add(source, targets.length === 1 ? targets[0]! : null);
          }
        }
        // 後年の吸着を記録した後に、その前の年で共有解除すると、既に
        // あった吸着は共有元の番号を鍵にしたまま残る。所有者の錨の境で
        // 解除側の角だけが消え、以前の吸着先が新しく引用されるなら、
        // その対応を使う。元番号を別角が引く境や複数候補は決め打ちしない。
        for (const mark of marks) {
          if (compare(mark.at, beforeTime) > 0 || oldIds.has(mark.from)) continue;
          const aliases = aliasesFor(root, mark.to);
          const sources = [...oldIds].filter(id =>
            aliases.has(id) && !newIds.has(id) && !overrides.has(id));
          if (sources.length !== 1) continue;
          const targets = new Set((root.snapMarks ?? []).filter(snap =>
            snap.trackedBefore === undefined && snap.from === mark.from &&
            within(snap.at) && newIds.has(snap.to) && !oldIds.has(snap.to)
          ).map(snap => snap.to));
          if (targets.size === 0) continue;
          const source = sources[0]!;
          if (targets.size !== 1) {
            add(source, null);
            continue;
          }
          const target = [...targets][0]!;
          // 同じ境で実在する別の角から吸着した記録があれば、過去の
          // 元番号を鍵にする記録よりそちらが強い。消された角を復活させない。
          const direct = new Set((root.snapMarks ?? []).filter(snap =>
            snap.trackedBefore === undefined && within(snap.at) && snap.to === target &&
            oldIds.has(snap.from) && !newIds.has(snap.from)
          ).map(snap => snap.from));
          if (direct.size === 0) add(source, target);
          else {
            if (!direct.has(source)) add(source, null);
            for (const from of direct) add(from, direct.size === 1 ? target : null);
          }
        }
        for (const [from, to] of overrides) {
          affectedIds.add(from);
          if (to !== null) affectedIds.add(to);
        }
        if (current === null) continue;
        // 逆は順向きの対応を反転する。複数の出所は選ばない。
        if (forward) {
          if (overrides.has(current)) {
            current = overrides.get(current) ?? null;
          } else if (!newIds.has(current)) {
            current = resolver.sameCornerVertexId?.(owner, current, beforeTime, afterTime) ?? null;
          }
        } else {
          const sources = [...overrides].filter(([, to]) => to === current).map(([from]) => from);
          if (sources.length > 1) current = null;
          else if (sources.length === 1) current = sources[0]!;
          else if (displaced.has(current)) current = null;
          else if (!oldIds.has(current)) {
            current = resolver.sameCornerVertexId?.(owner, current, afterTime, beforeTime) ?? null;
          }
        }
        if (current !== null) pathIds.add(current);
      }
      // 共有解除の実際の対応に触れなかった角では、両端の番号を保つ既存の
      // 規則を変えない（途中の空白・別の角の編集でむやみに選択を外さない）。
      return [...pathIds].some(id => affectedIds.has(id)) ? current : undefined;
    },
    // 年の移動で、選んでいる頂点が移動先の年に同じ番号で居ないとき、書き置きの
    // 対応で同じ角の別の番号を引く。輪の並びの位置では引かない ―― 削除と追加で
    // 並びが変わると、同じ位置には別の頂点が居て、選択がそちらへ移ってしまう。
    // 対応が無ければ undefined（選択は外れる）。
    sameCornerVertexId: (
      ownerFeatureId: FeatureId,
      vertexId: VertexId,
      fromTime: TimePoint,
      toTime: TimePoint,
    ): VertexId | undefined => {
      const root = getRoot();
      const after = featureByIdAt(root, toTime, ownerFeatureId);
      if (after === undefined) return undefined;
      const cited = new Set(vertexSequences(after).flatMap((seq) => seq.ids));
      // 移動元の年にその地物が引いている番号は、その地物の別の角である。
      // 書き置きの行き先がその番号なら、その書き置きはこの地物の角には
      // 当てはまらない（ほかの地物の角の付け替え）ので、そこへ進めない。
      const before = featureByIdAt(root, fromTime, ownerFeatureId);
      const citedBefore = new Set(
        before === undefined ? [] : vertexSequences(before).flatMap((seq) => seq.ids),
      );
      const calendar = getCalendar(root.settings.calendarId);
      // 共有解除の対応はこの持ち主だけの選択用。年を順にたどるときは下で
      // 移動期間に限り、錨の開始年が後から変わった場合も同じ角の候補を
      // 最後の一意性検査に使う。形の後追いに渡す snapMarks 自体は変えない。
      const ownerMarks = (root.selectionRenames ?? []).filter(m =>
        m.ownerFeatureId === ownerFeatureId
      ).map(m => ({ at: m.at, from: m.from, to: m.to, trackedBefore: null }));
      const marks = ownerMarks.length === 0 ? root.snapMarks ?? []
        : [...(root.snapMarks ?? []), ...ownerMarks].sort((a,b) => compareTime(a.at,b.at,calendar));
      // 移動のあいだに起きた付け替えを順にたどる。新しい年へ進むときは呼び名の
      // 変更（trackedBefore: null）と吸着（省略）のどちらも追う。古い年へ戻るときも
      // どちらも逆にたどるが、吸着の書き置きは、吸着前の番号を移動先の年の地物が
      // 引いているときに限る（引いていなければ、ほかの地物の角が吸着した記録で
      // あって、この地物の角の来歴ではない。吸着先の番号は古い年の地物が引いて
      // いないことがあるので、同じ番号を保つ側では拾えない）。範囲の付いた
      // 書き置き（trackedBefore が年）は地物ごとの事情で決まるので、ここでは当てない。
      let current = vertexId;
      if (compareTime(fromTime, toTime, calendar) <= 0) {
        for (const mark of marks) {
          if (
            mark.from === current &&
            !citedBefore.has(mark.to) &&
            (mark.trackedBefore === undefined || mark.trackedBefore === null) &&
            compareTime(fromTime, mark.at, calendar) < 0 &&
            compareTime(mark.at, toTime, calendar) <= 0
          ) {
            current = mark.to;
          }
        }
      } else {
        for (let i = marks.length - 1; i >= 0; i--) {
          const mark = marks[i]!;
          if (
            mark.to === current &&
            !citedBefore.has(mark.from) &&
            (mark.trackedBefore === null ||
              (mark.trackedBefore === undefined && cited.has(mark.from))) &&
            compareTime(toTime, mark.at, calendar) < 0 &&
            compareTime(mark.at, fromTime, calendar) <= 0
          ) {
            current = mark.from;
          }
        }
      }
      if (current !== vertexId && cited.has(current)) return current;
      // たどれなかった場合の受け皿: 同じ角の呼び名（書き置きでつながる番号）の
      // うち、移動先の地物が引いているものが 1 つだけならそれ。移動元の年に
      // その地物が引いていた番号は別の角なので候補から除く。複数あれば
      // どちらか決められないので選び直さない（別の頂点へ移すより外す）。
      const aliases = vertexNameAliases(marks, vertexId);
      const citedAliases = [...cited].filter(
        (id) => id !== vertexId && !citedBefore.has(id) && aliases.has(id),
      );
      return citedAliases.length === 1 ? citedAliases[0] : undefined;
    },
  };
  return resolver;
}
