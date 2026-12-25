// 「ほかの錨から項目を写す」（錨編集）を、画面の入口（右サイドバー・時間軸の右クリック・編集メニュー）から確定まで結ぶ hook。
// 入口はどれも {@link AnchorEditHost.requestAnchorEdit} を通り、可否と理由は {@link refusalFor} 1 か所で決める。

import { useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';

import { createEditProposal, PROCESS_STATUS, type ProcessResult } from '../../domain/consistency/index';
import {
  ANCHOR_EDIT_ITEMS,
  anchorEditTable,
  type AnchorEditChoices,
  type AnchorEditTable,
} from '../../domain/editing/anchor-edit';
import type { AnchorEditSnapshot } from '../../domain/editing/apply-anchor-edit';
import { createGeoParams } from '../../domain/geo/geo-params';
import { asRingId, asVertexId, type AnchorId, type FeatureId } from '../../domain/ids';
import { resolveAt } from '../../domain/anchor-series';
import type { Calendar } from '../../domain/time/calendar';
import type { RecordCommit } from '../commit-ports';
import { createLiveAnchorEditBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import type { StartEditProcess } from '../EditProcessHost';
import { rejectionOfThrow } from '../rejection-of-throw';
import { COMMAND_ID, COMMAND_REFUSAL, type CommandRegistry } from '../shell/commands';
import { deferredIntentStillCurrent } from '../shell/deferred-intent';
import { canEdit } from '../shell/permissions';
import { readProjectDrawing } from '../shell/project-drawing';
import type { StatusMessageStore } from '../shell/status-message';
import { DEFERRED_INTENT_CHANGED } from '../shell/strings';
import type { createSessionStore } from '../state/store';
import { formatThisTime, formatTimePoint } from '../timeline/time-display';
import type { SharedIdMint } from '../tool-bootstraps';
import { captureCurrentFor, editConflictPending, type ConflictPending } from '../useConflictHandlers';

import { ANCHOR_EDIT_STRINGS as S } from './anchor-edit-strings';
import type { AnchorEditValueContext } from './anchor-edit-values';
import type { PropertyDraftStatusStore } from './draft-status';
import { PROPERTY_TEXT } from './messages';

export interface AnchorEditDeps {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
  readonly calendar: Calendar;
  readonly sharedMint: SharedIdMint;
  readonly registry: CommandRegistry;
  readonly statusMessageStore: StatusMessageStore;
  readonly propertyDraftStatus: PropertyDraftStatusStore;
  readonly recordCommit: RecordCommit;
  readonly startEditProcess: StartEditProcess;
  readonly setConflictState: Dispatch<SetStateAction<ConflictPending | null>>;
}

export interface PendingAnchorEdit {
  readonly table: AnchorEditTable;
  readonly context: AnchorEditValueContext;
  readonly confirm: (choices: AnchorEditChoices) => void;
}

export interface AnchorEditHost {
  /** 開いている確認の画面（無ければ null）。 */
  readonly pendingAnchorEdit: PendingAnchorEdit | null;
  readonly closeAnchorEdit: () => void;
  /** 地物 `featureId` の歴史の錨 `anchorId` の、項目を写す確認の画面を開く。 */
  readonly requestAnchorEdit: (featureId: FeatureId, anchorId: AnchorId) => void;
}

/** 写した項目の名前を、表の並びで並べる。 */
function itemNames(choices: AnchorEditChoices): string {
  return ANCHOR_EDIT_ITEMS.filter((item) => choices[item] !== undefined).map((item) => S.items[item]).join(PROPERTY_TEXT.nameSeparator);
}

export function useAnchorEdit({
  store,
  calendar,
  sharedMint,
  registry,
  statusMessageStore,
  propertyDraftStatus,
  recordCommit,
  startEditProcess,
  setConflictState,
}: AnchorEditDeps): AnchorEditHost {
  const [pendingAnchorEdit, setPending] = useState<PendingAnchorEdit | null>(null);
  const closeAnchorEdit = useCallback(() => setPending(null), []);

  const binding = useMemo(
    () =>
      createLiveAnchorEditBinding({
        getRoot: () => store.getState().domain,
        nextVertexId: () => asVertexId(sharedMint('v')),
        nextRingId: () => asRingId(sharedMint('r')),
      }),
    [store, sharedMint],
  );

  const commit = useCallback(
    (featureId: FeatureId, anchorId: AnchorId, table: AnchorEditTable, choices: AnchorEditChoices, discard?: () => void): boolean => {
      const root = store.getState().domain;
      const at = table.target.entry.start;
      const snapshot: AnchorEditSnapshot = { anchorId, choices, mintTime: Date.now() };
      const proposal = createEditProposal(featureId, at, snapshot);
      const settle = (result: ProcessResult<DomainRoot>): boolean => {
        if (result.status === PROCESS_STATUS.Rejected) {
          statusMessageStore.failure(result.message);
          return false;
        }
        if (result.status === PROCESS_STATUS.ConflictsPending) {
          setConflictState({
            ...editConflictPending({
              pending: result,
              applyResolutionsWithProgress: binding.applyResolutionsWithProgressFor(proposal),
              captureCurrent: captureCurrentFor(store),
              anchorTime: at,
              featureId,
              resolvedNote: () => S.doneSentence(formatTimePoint(at), itemNames(choices)),
            }),
            ...(discard === undefined ? {} : { onCommitted: discard }),
          });
          return false;
        }
        const gone = recordCommit(result, { featureId }, at);
        if (store.getState().domain === root) return false;
        statusMessageStore.success(S.done(formatTimePoint(at), itemNames(choices)));
        if (gone !== '') statusMessageStore.noticeAfter(gone);
        discard?.();
        return true;
      };
      let recorded = false;
      try {
        startEditProcess(binding, proposal, (result) => {
          if (result !== undefined) recorded = settle(result);
        });
      } catch (err) {
        statusMessageStore.failure(rejectionOfThrow(err).message);
      }
      return recorded;
    },
    [store, binding, recordCommit, startEditProcess, setConflictState, statusMessageStore],
  );

  const requestAnchorEdit = useCallback(
    (featureId: FeatureId, anchorId: AnchorId): void => {
      const before = store.getState();
      if (before.refuseEditDuringLoad()) return;
      if (!canEdit(before.mode)) {
        statusMessageStore.failure(S.refusedViewOnly);
        return;
      }
      const series = before.domain.histories.find((h) => h.featureId === featureId)?.series;
      const table = series === undefined ? undefined : anchorEditTable(series, featureId, anchorId, { histories: before.domain.histories, calendar });
      if (table === undefined) return;
      if (table.sources.older === undefined && table.sources.newer === undefined) {
        statusMessageStore.failure(S.refusedSoleAnchor);
        return;
      }
      const { equatorLengthKm, flattening } = before.projectSettings;
      const validate = (): boolean =>
        deferredIntentStillCurrent(before, store.getState(), () => statusMessageStore.failure(DEFERRED_INTENT_CHANGED), calendar);
      setPending({
        table,
        context: { histories: before.domain.histories, calendar, geoParams: createGeoParams(equatorLengthKm, flattening) },
        // 影響を選んでから、作成中の形・右サイドバーの入力を破棄してよいかを確認する（「この年で終了する」と同じ順。B385）。
        confirm: (choices) => {
          setPending(null);
          const askProperty = (): void => {
            if (!validate()) return;
            const run = (discard?: () => void): boolean => commit(featureId, anchorId, table, choices, discard);
            const asked = propertyDraftStatus.askBeforeChange(
              propertyDraftStatus.get() ?? featureId, run, { keepDraftIfRefused: true, validateBeforeDiscard: validate },
            );
            if (!asked) run();
          };
          if (readProjectDrawing(store) === null) askProperty();
          else before.runAfterDraftSettled(askProperty, true, 'action');
        },
      });
    },
    [store, calendar, statusMessageStore, propertyDraftStatus, commit],
  );

  // 編集メニューのコマンド。表示中の時点に効いている、選択中の地物の歴史の錨を対象にする。
  useEffect(() => {
    const targetOf = () => {
      const { selection, domain, currentTime } = store.getState();
      const featureId = selection.activeFeature;
      const series = domain.histories.find((h) => h.featureId === featureId)?.series;
      const governing = series === undefined ? undefined : resolveAt(series, currentTime, calendar);
      return { featureId, series, entry: governing?.kind === 'present' ? governing.entry : undefined, currentTime };
    };
    const refusalFor = (): string | null => {
      const { featureId, series, entry, currentTime } = targetOf();
      if (featureId === null) return S.refusedNoTarget;
      if (entry === undefined) return S.refusedNoAnchor(formatThisTime(currentTime));
      return series !== undefined && series.entries.length > 1 ? null : S.refusedSoleAnchor;
    };
    registry.register(COMMAND_ID.EditAnchorItems, {
      run: () => {
        const { featureId, entry } = targetOf();
        if (featureId !== null && entry !== undefined) requestAnchorEdit(featureId, entry.anchor.id);
      },
      canRun: () => refusalFor() === null,
      onRefused: (reason) =>
        statusMessageStore.failure(reason === COMMAND_REFUSAL.ViewOnly ? S.refusedViewOnly : (refusalFor() ?? S.refusedNoTarget)),
    });
    return () => registry.unregister(COMMAND_ID.EditAnchorItems);
  }, [registry, store, calendar, requestAnchorEdit, statusMessageStore]);

  return { pendingAnchorEdit, closeAnchorEdit, requestAnchorEdit };
}
