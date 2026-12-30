// 地図と一覧の右クリックメニューを組み立てる関数と、項目から呼ぶ操作を持つ hook。

import { useRef, useCallback } from 'react';
import { type IdGeneratorState, createIdGeneratorState } from '../domain/id-generator';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import type { VertexId, FeatureId } from '../domain/ids';
import { runUnshare } from './live-unshare';
import type { ToolId } from './state/session';
import { SIDEBAR_SECTION } from './shell';
import type { TimePoint } from '../domain/time/time-point';
import { anchorStartsAt } from './property/save-result';
import { monthDayLabel } from './timeline/time-display';
import { type ContextMenuRequest, promoteHitToSelection } from './map/live-context-menu-port';
import {
  NO_MENU,
  type ContextMenuModel,
  type NoMenu,
  sharedLookupFromSet,
} from '../domain/context-menu/index';
import { resolveDisplayFor } from './map/display-resolution-cache';
import { composeMenuFor } from './map/context-menu-adapter';
import { featureByIdAt, liveExistenceIndex } from './live-lookup';
import { HIT_KIND, ownerLookupFromMap } from '../domain/selection';
import {
  vertexOwnersUnderFilter,
  isEmphasizedByOtherAxisUnderFilter,
} from './map/filtered-display';
import { sharedVertexIdsFor } from './map/shared-vertex-derivation';
import { endHereSurvivalRefusal } from '../domain/affiliation/interval-edit';
import { END_HERE_DISABLE_REASON } from './property/interval-edit';
import { createSessionStore } from './state/store';
import type { DomainRoot } from './consistency-context';
import type { Calendar } from '../domain/time/calendar';
import type { LiveConsistencyBinding } from './consistency-binding';
import type { FeatureSnapshot } from '../domain/editing/index';
import type { SidebarFocusStore } from './shell/sidebar-focus';
import type { RecordCommand } from './commit-ports';

export interface ContextMenuActionsDeps {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
  readonly vertexDeleteBinding: LiveConsistencyBinding<FeatureSnapshot>;
  readonly recordCommand: RecordCommand;
  readonly sidebarFocusStore: SidebarFocusStore;
  readonly calendar: Calendar;
}

export interface ContextMenuActions {
  readonly runUnshareIntent: (vertexIds: ReadonlySet<VertexId>, ownerFeatureId: FeatureId | null) => void;
  readonly armEditTool: (tool: ToolId) => void;
  readonly armEditToolOn: (tool: ToolId, featureId: FeatureId, discardApproved?: boolean, onArmed?: () => void) => void;
  readonly focusPropertyTab: () => void;
  readonly anchorExistsAt: (featureId: FeatureId, at: TimePoint) => boolean;
  readonly composeContextMenuFor: (request: ContextMenuRequest) => ContextMenuModel | NoMenu;
}

export function useContextMenuActions({
  store,
  vertexDeleteBinding,
  recordCommand,
  sidebarFocusStore,
  calendar,
}: ContextMenuActionsDeps): ContextMenuActions {
  // 共有解除の採番の状態。使うたびに進め、同じ ID を 2 度作らない。
  const unshareIdStateRef = useRef<IdGeneratorState>(createIdGeneratorState());
  const unshareTickRef = useRef(0);
  // 全部の年の、地物・頂点・輪の ID。根が替わるまで使い回す。
  const reservedRawIdsRef = useRef<{ root: DomainRoot | null; ids: ReadonlySet<string> }>({
    root: null,
    ids: new Set<string>(),
  });
  const getReservedRawIds = useCallback((): ReadonlySet<string> => {
    const root = store.getState().domain;
    if (reservedRawIdsRef.current.root !== root) {
      reservedRawIdsRef.current = { root, ids: collectRawIds(root) };
    }
    return reservedRawIdsRef.current.ids;
  }, [store]);

  // 共有解除を実行する。地物の編集と同じ関数で根に適用し、根を丸ごと入れ替えるコマンドとして
  // 記録する。
  const runUnshareIntent = useCallback(
    (vertexIds: ReadonlySet<VertexId>, ownerFeatureId: FeatureId | null): void => {
      runUnshare(
        { vertexIds, ownerFeatureId },
        {
          getRoot: () => store.getState().domain,
          getTime: () => store.getState().currentTime,
          getIdState: () => unshareIdStateRef.current,
          now: () => (unshareTickRef.current += 1),
          getReservedVertexIds: getReservedRawIds,
          applyProposal: (root, proposal) => vertexDeleteBinding.ports.applyProposal(root, proposal),
          recordCommit: (command, preference) =>
            recordCommand(command, preference, store.getState().currentTime),
          onDetached: (pairs) => {
            const state = store.getState();
            const tracker = state.getUnshareSuppression();
            tracker.remember(state, pairs);
            // onDetached は履歴への記録の後なので、新しい根の控えもここで更新する。
            tracker.checkpoint(state, state.domain);
          },
          onIdStateAdvanced: (next) => {
            unshareIdStateRef.current = next;
          },
        },
      );
    },
    [store, getReservedRawIds, vertexDeleteBinding, recordCommand],
  );

  // ツールを選ぶ。モードはツールから決まるので `setMode` は呼ばない。先に呼ぶと、読み取り専用の
  // ロックを無言で外してしまう。ロック中は `setActiveTool` が断る。
  const armEditTool = useCallback(
    (tool: ToolId): void => {
      store.getState().setActiveTool(tool);
    },
    [store],
  );

  /**
   * 右クリックした地物を選んで、ツールを替える。確認の要る描きかけがあれば、［破棄する］が
   * 選ばれるまで選択もツールも変えない。同じツールをすでに使っているときは、前の対象を外すため、
   * いったん外してから選び直す。
   */
  const armEditToolOn = useCallback(
    (tool: ToolId, featureId: FeatureId, discardApproved = false, onArmed?: () => void): void => {
      const arm = () => {
        const rearms = store.getState().activeTool === tool;
        store.getState().setActiveTool(rearms ? null : tool);
        store.getState().setActiveFeature(featureId);
        const armed = (): void => {
          if (store.getState().activeTool === tool) onArmed?.();
        };
        if (rearms) queueMicrotask(() => { store.getState().setActiveTool(tool); armed(); });
        else armed();
      };
      if (discardApproved) arm();
      else store.getState().runAfterDraftSettled(arm);
    },
    [store],
  );

  // 右サイドバーの選択中の地物の欄へ移る。地物は呼び出し側が選んでおく。
  const focusPropertyTab = useCallback((): void => {
    sidebarFocusStore.focus(SIDEBAR_SECTION.Properties);
  }, [sidebarFocusStore]);

  /** その年ちょうどに歴史の錨があるか（保存が上書きになるか、新しく作るか）。 */
  const anchorExistsAt = useCallback(
    (featureId: FeatureId, at: TimePoint): boolean =>
      anchorStartsAt(store.getState().domain, featureId, at, calendar),
    [store, calendar],
  );

  // 右クリックした時点の状態から、メニューの項目を組み立てる。地物の種類・頂点の持ち主・
  // 共有しているかは、描画や当たり判定と同じ関数で取得する。
  const composeContextMenuFor = useCallback(
    (request: ContextMenuRequest): ContextMenuModel | NoMenu => {
      // 空白のクリックでは、選択は変えず、選択中の地物の操作も出さない。表示の操作と、
      // ツールの確定・取り消しは MapContextMenu が足す。
      if (request.hit.kind === HIT_KIND.Empty) return NO_MENU;
      const s = store.getState();
      const resolution = resolveDisplayFor(s.domain, s.currentTime, s.displayControl);
      return composeMenuFor({
        // 項目の対象は、右クリックした地物。ツールの描きかけがあって選択を変えていないときも同じ。
        selection: promoteHitToSelection(s.selection, request.hit),
        mode: s.mode,
        activeTool: s.activeTool,
        position: { x: request.clientX, y: request.clientY },
        lookups: {
          featureKindLookup: {
            kindOf: (fid) => featureByIdAt(s.domain, s.currentTime, fid)?.kind ?? null,
          },
          // 絞り込みを踏まえた持ち主。当たり判定や選択の見直しと同じものを使う。
          ownerLookup: ownerLookupFromMap(vertexOwnersUnderFilter(resolution, s.filter)),
          sharedLookup: sharedLookupFromSet(sharedVertexIdsFor(resolution)),
        },
        // 「強調」と「強調を解除」のどちらを出すかを決める。
        emphasizedFeatureIds: s.filter.emphasizedIds,
        isIndividuallyHidden: (fid) => s.filter.individual.get(fid)?.hidden === true,
        // 種別や深さの設定で強調されている地物では、個別の強調を切り替えても見た目が
        // 変わらないので、項目を押せなくする。
        axisEmphasisLookup: {
          isEmphasizedByOtherAxis: (fid) =>
            isEmphasizedByOtherAxisUnderFilter(resolution, s.filter, fid),
        },
        // すでに歴史の錨がある年では、「この年に歴史の錨を作成」を灰色にして理由を見せる。
        hasAnchorAt: (fid) => anchorExistsAt(fid, s.currentTime),
        endHereRefusal: (fid) => {
          const series = s.domain.histories.find((h) => h.featureId === fid)?.series;
          if (series === undefined) return null;
          const refusal = endHereSurvivalRefusal(
            series, fid, s.currentTime, calendar, () => liveExistenceIndex(s.domain, calendar),
          );
          return refusal === null ? null : END_HERE_DISABLE_REASON[refusal];
        },
        // 右クリックした時点のチェックを渡す。「選んだ n 件をまとめて…」は、表示したときと同じ
        // 対象に効く。
        markedFeatureIds: s.ledger.marked,
        monthDay: monthDayLabel(s.currentTime) ?? undefined,
      });
    },
    [store, anchorExistsAt, calendar],
  );
  return {
    runUnshareIntent,
    armEditTool,
    armEditToolOn,
    focusPropertyTab,
    anchorExistsAt,
    composeContextMenuFor,
  };
}
