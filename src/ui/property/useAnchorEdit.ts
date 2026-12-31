// 「ほかの錨から項目を写す」を、右サイドバー・時間軸の右クリック・編集メニューから確定までつなぐ。
// どれも {@link AnchorEditHost.requestAnchorEdit} を通り、できるかどうかと理由は
// {@link refusalFor} で決める。

import { useCallback, useEffect, useMemo, useState } from 'react';

import { cascadedEnds } from '../../domain/affiliation/interval-edit';
import { settleVacatedAggregates } from '../../domain/affiliation/vacated-aggregates';
import { createEditProposal } from '../../domain/consistency/index';
import {
  ANCHOR_EDIT_ITEMS,
  anchorEditTable,
  type AnchorEditChoices,
  type AnchorEditTable,
} from '../../domain/editing/anchor-edit';
import { applyAnchorEdit, type AnchorEditSnapshot } from '../../domain/editing/apply-anchor-edit';
import { createGeoParams } from '../../domain/geo/geo-params';
import { asRingId, asVertexId, type AnchorId, type FeatureId } from '../../domain/ids';
import { resolveAt } from '../../domain/anchor-series';
import { createLiveAnchorEditBinding } from '../consistency-binding';
import { COMMAND_ID, COMMAND_REFUSAL, type CommandRegistry } from '../shell/commands';
import { canEdit } from '../shell/permissions';
import { formatThisTime, formatTimePoint } from '../timeline/time-display';
import type { SharedIdMint } from '../tool-bootstraps';

import { ANCHOR_EDIT_STRINGS as S } from './anchor-edit-strings';
import type { AnchorEditValueContext } from './anchor-edit-values';
import { cascadedImpactLines, cascadedImpactsOf } from './end-here-impact';
import { PROPERTY_TEXT } from './messages';
import { selectedPropertyTarget } from './live-selection-target';
import { confirmSidebarEdit, runAfterDrafts, type SidebarEditDeps } from './sidebar-edit';

export interface AnchorEditDeps extends SidebarEditDeps {
  readonly sharedMint: SharedIdMint;
  readonly registry: CommandRegistry;
}

export interface PendingAnchorEdit {
  readonly table: AnchorEditTable;
  readonly context: AnchorEditValueContext;
  readonly impactLines: (parent: AnchorEditChoices['parent']) => readonly string[];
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

  const deps = useMemo<SidebarEditDeps>(
    () => ({ store, calendar, statusMessageStore, propertyDraftStatus, recordCommit, startEditProcess, setConflictState }),
    [store, calendar, statusMessageStore, propertyDraftStatus, recordCommit, startEditProcess, setConflictState],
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
      const at = table.target.entry.start;
      const mintTime = Date.now();
      const proposalFor = (choices: AnchorEditChoices) =>
        createEditProposal<AnchorEditSnapshot>(featureId, at, { anchorId, choices, mintTime });
      setPending({
        table,
        context: { histories: before.domain.histories, calendar, geoParams: createGeoParams(equatorLengthKm, flattening) },
        impactLines: (parent) => {
          if (parent === undefined) return [];
          const { domain } = before;
          let trial;
          try {
            trial = applyAnchorEdit(domain, proposalFor({ parent }), calendar);
          } catch {
            // 所属を写せない場合は確定の入口で理由を表示する。
            return [];
          }
          const after = settleVacatedAggregates(domain.histories, trial.histories, calendar);
          const ends = cascadedEnds(domain.histories, after, featureId, calendar);
          return cascadedImpactLines(cascadedImpactsOf(domain, ends, calendar));
        },
        // 写す項目を選んでから、描いている途中の形と未確定の変更を捨ててよいかを確認する。
        confirm: (choices) => {
          setPending(null);
          const [start, items] = [formatTimePoint(at), itemNames(choices)];
          runAfterDrafts(deps, before, featureId, (discard) => confirmSidebarEdit(deps, {
            binding,
            proposal: proposalFor(choices),
            done: S.done(start, items),
            doneSentence: S.doneSentence(start, items),
            discard,
          }));
        },
      });
    },
    [store, calendar, statusMessageStore, binding, deps],
  );

  // 編集メニューのコマンド。表示中の時点に効いている、選択中の地物の歴史の錨を対象にする。
  useEffect(() => {
    const targetOf = () => {
      const live = store.getState();
      const { domain, currentTime } = live;
      const featureId = selectedPropertyTarget(live);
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
      unavailableHint: () => refusalFor() ?? undefined,
      onRefused: (reason) =>
        statusMessageStore.failure(reason === COMMAND_REFUSAL.ViewOnly ? S.refusedViewOnly : (refusalFor() ?? S.refusedNoTarget)),
    });
    return () => registry.unregister(COMMAND_ID.EditAnchorItems);
  }, [registry, store, calendar, requestAnchorEdit, statusMessageStore]);

  return { pendingAnchorEdit, closeAnchorEdit, requestAnchorEdit };
}
