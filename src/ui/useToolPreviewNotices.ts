// 分割・穴あけ・合体（結合）・所属変更のパネルに出す予告の文を、現在のルートと年から作る hook。

import { useCallback, useRef } from 'react';
import { createSessionStore } from './state/store';
import type { DomainRoot } from './consistency-context';
import type { Calendar } from '../domain/time/calendar';
import type { TimePoint } from '../domain/time/time-point';
import type { FeatureId } from '../domain/ids';
import type { Feature } from '../domain/feature';
import { directDomainToReuse } from '../domain/promotion/materialize-over-time';
import { existingFeaturesAt, liveExistenceIndex, recordedFeaturesAt } from './live-lookup';
import {
  featuresWithDestination,
  reusedDirectDomainName,
  type DirectDomainPreview,
} from '../domain/affiliation/index';
import type { CarryAcrossAbsence, CarryDestination } from '../domain/affiliation/parent-carry';
import { mergeParentAbsenceNotice, parentAbsenceNotice } from './shell/parent-absence-notice';
import { mergeAbsenceCrossingLines } from './merge/merge-absence-crossing-notice';
import { mergeDirectDomainPreview } from './merge/merge-direct-domain-notice';
import { mergeEmptiedNotice } from './merge/merge-emptied-notice';
import { mergeEndWithChildrenLines } from './merge/merge-end-with-children-notice';
import { mergeLaterNotice, type MergeLaterNotice } from './merge/merge-later-anchors-notice';
import {
  reparentAbsenceCrossingLines,
  reparentCarryNotice,
  reparentCycleNotice,
  reparentEmptiedNotice,
  type ReparentEmptiedNotice,
} from './reparent/carry-notice';
import { featureDisplayNameIn, latestRecordedNames } from '../domain/editing/containing-history';
import { idToString } from '../domain/ids';
import { carveEndOf } from '../domain/editing/apply-carve-proposal';
import { formatTimePoint } from './timeline/time-display';
import { ADD_STRINGS } from './add/strings';

export interface ToolPreviewNotices {
  readonly carveEndNoticeOf: (targetId: FeatureId) => string | null;
  readonly parentAbsenceNoticeOf: (parentId: FeatureId, targetIds: readonly FeatureId[], carryAcrossAbsence?: CarryAcrossAbsence) => string | null;
  readonly mergeParentAbsenceNoticeOf: (
    parentId: FeatureId,
    targetIds: readonly FeatureId[],
    carryAcrossAbsence?: CarryAcrossAbsence,
  ) => string | null;
  readonly mergeDirectDomainPreviewOf: (
    targetIds: readonly FeatureId[],
    gainingParentId: FeatureId,
  ) => DirectDomainPreview | null;
  readonly mergeEmptiedNoticeOf: (
    targetIds: readonly FeatureId[],
    gainingParentId: FeatureId | undefined,
    carryAcrossAbsence?: CarryAcrossAbsence,
  ) => readonly string[];
  readonly mergeLaterNoticeOf: (targetIds: readonly FeatureId[], carryAcrossAbsence?: CarryAcrossAbsence) => MergeLaterNotice;
  readonly mergeAbsenceCrossingNoticeOf: (targetIds: readonly FeatureId[]) => readonly string[];
  readonly mergeEndWithChildrenNoticeOf: (targetIds: readonly FeatureId[], carryAcrossAbsence?: CarryAcrossAbsence) => readonly string[];
  readonly reparentCarryNoticeOf: (
    destination: CarryDestination,
    targetIds: readonly FeatureId[],
    features: readonly Feature[],
    carryAcrossAbsence?: CarryAcrossAbsence,
    removedRecords?: ReadonlyMap<FeatureId, readonly TimePoint[]>,
  ) => readonly string[];
  /** 所属変更で、どの年にも存在しなくなる・より新しい年から始まる集約地物の予告。 */
  readonly reparentEmptiedNoticeOf: (
    destination: CarryDestination,
    targetIds: readonly FeatureId[],
    features: readonly Feature[],
    carryAcrossAbsence?: CarryAcrossAbsence,
  ) => ReparentEmptiedNotice;
  readonly reparentAbsenceCrossingNoticeOf: (
    destination: CarryDestination,
    targetIds: readonly FeatureId[],
    features: readonly Feature[],
  ) => readonly string[];
  readonly reparentCycleNoticeOf: (
    destination: CarryDestination,
    targetIds: readonly FeatureId[],
    features: readonly Feature[],
  ) => string | null;
  readonly reusedDirectDomainNamesOf: (ownerId: FeatureId, targetIds: readonly FeatureId[]) => ReadonlySet<string>;
  readonly reusedDirectDomainNameOf: (ownerId: FeatureId, targetIds: readonly FeatureId[]) => string | undefined;
  /** その年に存在しない地物の名前を、記録から引く。 */
  readonly recordedNameOf: (featureId: FeatureId) => string | undefined;
}

/**
 * より新しい年に存在しなくなる予告で、行き先を呼ぶ名前。その年に存在する地物は、名前が無ければ
 * ID を使う。その年に存在しない集約地物だけ、名前を記録から引く。
 */
export function absenceParentName(
  histories: DomainRoot['histories'],
  parentId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
  latest?: () => ReturnType<typeof latestRecordedNames>,
): string {
  // その年に存在して名前が無ければ、ID を使う。
  return featureDisplayNameIn(histories, parentId, at, calendar, latest) ?? idToString(parentId);
}

export function useToolPreviewNotices(
  store: ReturnType<typeof createSessionStore<DomainRoot>>,
  calendar: Calendar,
): ToolPreviewNotices {
  // 記録の最新の名前の表は、記録が替わるまで使い回す（パネルを描くたびに全記録を走査しない）。
  const latestCache = useRef<{
    readonly histories: DomainRoot['histories'];
    readonly table: ReturnType<typeof latestRecordedNames>;
  } | null>(null);
  const latestOf = useCallback(
    (histories: DomainRoot['histories']) => () => {
      if (latestCache.current?.histories !== histories) {
        latestCache.current = { histories, table: latestRecordedNames(histories, calendar) };
      }
      return latestCache.current.table;
    },
    [calendar],
  );
  /**
   * 選んだ上位領域が、より新しい年に存在しなくなるときの予告。数える区間は、所属変更では新しい
   * 所属が効く間、結合では結果地物が存在する間。
   */
  const absenceNoticeWith = useCallback(
    (notice: typeof parentAbsenceNotice, parentId: FeatureId, targetIds: readonly FeatureId[], carryAcrossAbsence?: CarryAcrossAbsence): string | null => {
      const s = store.getState();
      const name = absenceParentName(
        s.domain.histories,
        parentId,
        s.currentTime,
        calendar,
        latestOf(s.domain.histories),
      );
      return notice(
        s.domain.histories,
        parentId,
        name,
        s.currentTime,
        targetIds,
        calendar,
        liveExistenceIndex(s.domain, calendar),
        ...(carryAcrossAbsence === undefined ? [] : [carryAcrossAbsence] as const),
      );
    },
    [store, calendar, latestOf],
  );
  const parentAbsenceNoticeOf = useCallback(
    (parentId: FeatureId, targetIds: readonly FeatureId[], carryAcrossAbsence?: CarryAcrossAbsence): string | null =>
      absenceNoticeWith(parentAbsenceNotice, parentId, targetIds, carryAcrossAbsence),
    [absenceNoticeWith],
  );
  const mergeParentAbsenceNoticeOf = useCallback(
    (parentId: FeatureId, targetIds: readonly FeatureId[], carryAcrossAbsence?: CarryAcrossAbsence): string | null =>
      absenceNoticeWith(mergeParentAbsenceNotice, parentId, targetIds, carryAcrossAbsence),
    [absenceNoticeWith],
  );

  /** 結果地物の置き場が、集約地物と直轄領に変わる見込み。確定の前の記録で計算する。 */
  const mergeDirectDomainPreviewOf = useCallback(
    (targetIds: readonly FeatureId[], gainingParentId: FeatureId): DirectDomainPreview | null => {
      const s = store.getState();
      return mergeDirectDomainPreview(
        s.domain.histories,
        existingFeaturesAt(s.domain, s.currentTime),
        targetIds,
        gainingParentId,
        s.currentTime,
        calendar,
      );
    },
    [store, calendar],
  );

  // 結合で対象を失って存在しなくなる上位領域と、それが再び存在する年の予告。確定と同じ計画
  // （`planMergeParentChanges`）の、前後の存在の差から数える。
  const mergeEmptiedNoticeOf = useCallback(
    (
      targetIds: readonly FeatureId[],
      gainingParentId: FeatureId | undefined,
      carryAcrossAbsence?: CarryAcrossAbsence,
    ): readonly string[] => {
      const s = store.getState();
      return mergeEmptiedNotice(
        s.domain.histories,
        featuresWithDestination(
          existingFeaturesAt(s.domain, s.currentTime),
          recordedFeaturesAt(s.domain, s.currentTime),
          gainingParentId,
        ),
        targetIds,
        gainingParentId,
        s.currentTime,
        calendar,
        carryAcrossAbsence,
      );
    },
    [store, calendar],
  );

  /**
   * 結合した年より新しい年についての予告（結果地物が引き継ぐ変化と、結合で消える地物の錨）。
   * 確定と同じ計画を、確定の前の記録で計算する。
   */
  const mergeLaterNoticeOf = useCallback(
    (targetIds: readonly FeatureId[], carryAcrossAbsence?: CarryAcrossAbsence): MergeLaterNotice => {
      const s = store.getState();
      return mergeLaterNotice(
        s.domain.histories,
        existingFeaturesAt(s.domain, s.currentTime),
        targetIds,
        s.currentTime,
        calendar,
        carryAcrossAbsence,
      );
    },
    [store, calendar],
  );

  /**
   * 途中で存在しなくなって再び存在する、結合の対象の知らせ。選択肢を出すかどうかを決めるのに
   * 使う。
   */
  const mergeAbsenceCrossingNoticeOf = useCallback(
    (targetIds: readonly FeatureId[]): readonly string[] => {
      const s = store.getState();
      return mergeAbsenceCrossingLines(s.domain.histories, existingFeaturesAt(s.domain, s.currentTime), targetIds, s.currentTime, calendar);
    },
    [store, calendar],
  );

  /** 下位領域ごと終わる予定の結合対象の知らせ。 */
  const mergeEndWithChildrenNoticeOf = useCallback(
    (targetIds: readonly FeatureId[], carryAcrossAbsence?: CarryAcrossAbsence): readonly string[] => {
      const s = store.getState();
      return mergeEndWithChildrenLines(
        s.domain.histories,
        existingFeaturesAt(s.domain, s.currentTime),
        targetIds,
        s.currentTime,
        calendar,
        carryAcrossAbsence,
      );
    },
    [store, calendar],
  );

  /** 所属変更を、より新しい記録へどこまで引き継ぐかの予告。確定と同じ `planParentCarry` を使う。 */
  const reparentCarryNoticeOf = useCallback(
    (
      destination: CarryDestination,
      targetIds: readonly FeatureId[],
      features: readonly Feature[],
      carryAcrossAbsence?: CarryAcrossAbsence,
      removedRecords?: ReadonlyMap<FeatureId, readonly TimePoint[]>,
    ): readonly string[] => {
      const s = store.getState();
      return reparentCarryNotice(
        s.domain.histories,
        features,
        targetIds,
        destination,
        s.currentTime,
        calendar,
        carryAcrossAbsence,
        removedRecords,
      );
    },
    [store, calendar],
  );

  const reparentEmptiedNoticeOf = useCallback(
    (
      destination: CarryDestination,
      targetIds: readonly FeatureId[],
      features: readonly Feature[],
      carryAcrossAbsence?: CarryAcrossAbsence,
    ): ReparentEmptiedNotice => {
      const s = store.getState();
      return reparentEmptiedNotice(s.domain.histories, features, targetIds, destination, s.currentTime, calendar, carryAcrossAbsence);
    },
    [store, calendar],
  );

  /** 形だけが無い期間を越えて引き継ぐときの知らせ。選択肢を出すかどうかを決めるのに使う。 */
  const reparentAbsenceCrossingNoticeOf = useCallback(
    (
      destination: CarryDestination,
      targetIds: readonly FeatureId[],
      features: readonly Feature[],
    ): readonly string[] => {
      const s = store.getState();
      return reparentAbsenceCrossingLines(
        s.domain.histories,
        features,
        targetIds,
        destination,
        s.currentTime,
        calendar,
      );
    },
    [store, calendar],
  );

  /** より新しい年に、行き先が移す地物の下へ入るので確定できないことの知らせ。 */
  const reparentCycleNoticeOf = useCallback(
    (
      destination: CarryDestination,
      targetIds: readonly FeatureId[],
      features: readonly Feature[],
      carryAcrossAbsence?: CarryAcrossAbsence,
    ): string | null => {
      const s = store.getState();
      return reparentCycleNotice(s.domain.histories, features, targetIds, destination, s.currentTime, calendar, carryAcrossAbsence);
    },
    [store, calendar],
  );

  /** 行き先がほかの年に持っていて、確定が使い回す直轄領の名前。名前の欄が空のときに使う。 */
  const reusedDirectDomainNameOf = useCallback(
    (ownerId: FeatureId, targetIds: readonly FeatureId[]): string | undefined => {
      const s = store.getState();
      return reusedDirectDomainName(s.domain.histories, ownerId, targetIds, s.currentTime, calendar);
    },
    [store, calendar],
  );
  /** 使い回す直轄領に記録済みの名前。通常の新しい名前とは異なり、錨がまとまることがある。 */
  const reusedDirectDomainNamesOf = useCallback(
    (ownerId: FeatureId, targetIds: readonly FeatureId[]): ReadonlySet<string> => {
      const reused = directDomainToReuse(store.getState().domain.histories, ownerId, new Set(targetIds));
      const names = new Set<string>();
      if (reused !== undefined) {
        // `directDomainToReuse` は、全部の錨が同じ持ち主の直轄領である系列だけを返す。
        for (const entry of reused.series.entries) {
          const own = entry.anchor.snapshot.features.find(f => f.id === reused.featureId);
          if (own !== undefined) names.add(own.attributes.name);
        }
      }
      return names;
    }, [store],
  );
  /** その年に存在しない地物の名前を、記録から引く。 */
  const recordedNameOf = useCallback(
    (featureId: FeatureId): string | undefined => {
      const s = store.getState();
      return featureDisplayNameIn(s.domain.histories, featureId, s.currentTime, calendar, latestOf(s.domain.histories));
    },
    [store, calendar, latestOf],
  );
  const carveEndNoticeOf = useCallback(
    (targetId: FeatureId): string | null => {
      const { domain, currentTime } = store.getState();
      const carved = carveEndOf(domain, targetId, currentTime, calendar);
      if (carved === null) return null;
      return ADD_STRINGS.carveEndNotice(formatTimePoint(carved.end)) + (carved.mayEndEarlier ? ADD_STRINGS.carveMayEndEarlier : '');
    },
    [store, calendar],
  );
  return {
    carveEndNoticeOf,
    parentAbsenceNoticeOf,
    mergeParentAbsenceNoticeOf,
    mergeDirectDomainPreviewOf,
    mergeEmptiedNoticeOf,
    mergeLaterNoticeOf,
    mergeAbsenceCrossingNoticeOf,
    mergeEndWithChildrenNoticeOf,
    reparentCarryNoticeOf,
    reparentEmptiedNoticeOf,
    reparentAbsenceCrossingNoticeOf,
    reparentCycleNoticeOf,
    reusedDirectDomainNameOf,
    reusedDirectDomainNamesOf,
    recordedNameOf,
  };
}
