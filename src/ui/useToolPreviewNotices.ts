// 分割・穴あけ・合体（結合）と所属変更のパネルに出す予告文（より新しい年で上位領域が存在しなくなる・空になる
// 上位領域・より新しい年の記録・一緒に移動する下位領域・所属の循環・再利用する直轄領の名前）を、現在の
// ルート状態と年から作る関数を返す hook。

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
  /** 所属変更で、どの年にも存在しなくなる・後の年から始まる集約地物の予告（B576・B763）。 */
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
  /** その年に存在しない地物の名前を記録から引く（B432。所属変更の画面の予告が空の名前にならないようにするため）。 */
  readonly recordedNameOf: (featureId: FeatureId) => string | undefined;
}

/**
 * より新しい年に存在しなくなる予告で行き先を呼ぶ名前。その年に存在する地物は、名前がなければ id を
 * 使う（仮決定 74）。その年に存在しない集約地物（行き先の候補には出る）だけ、名前を記録から引く。
 */
export function absenceParentName(
  histories: DomainRoot['histories'],
  parentId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
  latest?: () => ReturnType<typeof latestRecordedNames>,
): string {
  // その年に居て名前が無ければ featureDisplayNameIn が undefined を返し、id へ落ちる。
  return featureDisplayNameIn(histories, parentId, at, calendar, latest) ?? idToString(parentId);
}

export function useToolPreviewNotices(
  store: ReturnType<typeof createSessionStore<DomainRoot>>,
  calendar: Calendar,
): ToolPreviewNotices {
  // 記録の最新の名前の表は、記録が替わるまで使い回す（板を描くたびに全記録をなめない）。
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
   * 選んだ上位領域がより新しい年に存在しなくなるときの予告の文（B146）。所属変更の画面は、移す地物の新しい
   * 所属が効く区間（`parentAbsenceNotice`）、結合の画面は、結果地物が存在する区間
   * （`mergeParentAbsenceNotice`）で数える。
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

  /**
   * 結ぶ対象を失って自動で消える上位領域と、それが再び現れる年を予告する文（結ぶのパネルで使用する）。確定処理で
   * 対象の記録を更新するのと同じ処理を通した結果との、存在状態の差から算出する（`planMergeParentChanges`）。対象年の
   * 地物は、結ぶの提案に渡すものと同じである。具体的には、その年に存在する地物に加え、移動先がその年に存在しない
   * 集約地物であれば、その地物と上位の存在しない集約地物を含める（`featuresWithDestination`）。
   */
  /**
   * 結合の画面の、結果地物の置き場が集約地物と直轄領に変わる見込み（B249。画面は所属変更の画面と同じ文と直轄領の
   * 名前の欄を出す）。確定時と同じく、確定前の記録に対して計算する。
   */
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
   * 結合した年より新しい年についての行（結果地物が引き継ぐ変化と、結合で消える地物のより新しい年の錨。B218。結合の
   * ダイアログが使う）。確定と同じ計画を、確定時と同じく確定前の記録に対して計算する。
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

  /** 途中で存在しなくなって再び存在する結合対象の知らせ（B389・B558。結合のダイアログが選択を出すかどうか決める）。 */
  const mergeAbsenceCrossingNoticeOf = useCallback(
    (targetIds: readonly FeatureId[]): readonly string[] => {
      const s = store.getState();
      return mergeAbsenceCrossingLines(s.domain.histories, existingFeaturesAt(s.domain, s.currentTime), targetIds, s.currentTime, calendar);
    },
    [store, calendar],
  );

  /** 下位領域ごと終わる予定の結合対象の知らせ（B730。結合のダイアログが選択を出すかどうか決める）。 */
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

  /**
   * 移す地物の後続の記録への引き継ぎの予告の文（B160。所属変更の画面が使う）。年の計算には確定時と
   * 同じ `planParentCarry` を使い、確定前の記録に対して適用する。
   */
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

  /** 形だけ無い期間を越える所の知らせ（B389。所属変更の板が選択を出すかどうか決める）。 */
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

  /**
   * より新しい年に行き先が移す地物の下へ入るので確定できないことを知らせる文（所属変更の画面が使う。確定と同じ
   * 判定）。
   */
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

  /**
   * 行き先がほかの年に持っていて、所属変更の確定が使い回す直轄領の名前（B219。所属変更の板が空欄のときの名前に
   * 使う）。確定と同じ 1 本を、確定と同じく確定の前の記録に当てる。
   */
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
        // directDomainToReuse は全錨が同じ持ち主の直轄領である系列だけを返す。
        for (const entry of reused.series.entries) {
          const own = entry.anchor.snapshot.features.find(f => f.id === reused.featureId);
          if (own !== undefined) names.add(own.attributes.name);
        }
      }
      return names;
    }, [store],
  );
  /** その年に居ない地物の名前を、記録から引く決まりの 1 本で引く（B432・仮決定 74）。 */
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
