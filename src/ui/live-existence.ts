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
  return {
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
}
