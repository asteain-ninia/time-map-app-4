// 地図と一覧の右クリックメニューの組み立て（composeContextMenuFor）と、メニューの項目が呼ぶ操作のうち
// 頂点の共有の解除・道具を構える・右サイドバーのプロパティを開く・その年に歴史の錨があるかを持つ hook。
// 組み立て（App.tsx）が 1 か所で呼ぶ。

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
import { DISABLE_REASON } from '../domain/context-menu/items';
import { createSessionStore } from './state/store';
import type { DomainRoot } from './consistency-context';
import type { Calendar } from '../domain/time/calendar';
import type { LiveConsistencyBinding } from './consistency-binding';
import type { FeatureSnapshot } from '../domain/editing/index';
import type { SidebarFocusStore } from './shell/sidebar-focus';
import type { RecordCommand } from './commit-ports';

/** {@link useContextMenuActions} が組み立て（App.tsx）から受け取るもの。 */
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
  readonly armEditToolOn: (tool: ToolId, featureId: FeatureId, discardApproved?: boolean) => void;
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
  // --- fr96 右クリックメニューの本結線 (FR-96 / FR-33) -------------------------
  //
  // The U36 composition (composeMenuFor) + dispatch (dispatchMenuItem) were live and
  // unit-tested, and the MapContextMenu mount already carried the DYNAMIC render path
  // (composeFor/onSelectItem additive props) — but the App never supplied them, so a
  // right-click still opened the LEGACY 2-item static menu (教訓 5.7 ロジックはあるが
  // UI から呼ばれない). This block supplies the live lookups + the intent router so
  // the dynamic menu composes from the SAME truth the renderer / hit-test resolve
  // (resolveDisplayFor owners / sharedVertexIdsFor / featureByIdAt, 教訓 5.29) and
  // every offered item fires the SAME flow the UI-button path runs (教訓 5.6).

  // FR-33 unshare — the id-generation state the unshare launcher threads through its
  // sequential mints. Session-local and monotonic; advanced via onIdStateAdvanced so
  // a second unshare can never re-mint an id of the first (教訓 5.37). The tick is a
  // monotonic integer source (never wall-clock alone — 教訓 5.37).
  const unshareIdStateRef = useRef<IdGeneratorState>(createIdGeneratorState());
  const unshareTickRef = useRef(0);
  // 教訓 5.37 (5.37 重複チェック): EVERY project raw id — features / vertices / rings
  // across ALL anchors — so an unshare-minted vertex id can collide with nothing that
  // exists at ANY time. Derived by the SAME collectRawIds the shared minter
  // scans, memoized per root IDENTITY (the root is immutable; a commit swaps it).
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

  // FR-33 共有解除 — run the live unshare launcher (live-unshare.ts). The ports are
  // the App's existing seams: store 直読 getRoot/getTime, the SAME pure applyProposal
  // the edit binding applies a FeatureSnapshot with (U44 applyEditProposal — reusing
  // vertexDeleteBinding's ports, a createLiveEditBinding over the live root), and the
  // whole-state-swap command recorded through the ONE history-record seam
  // (recordCommand → historyExecute → applyCommandResult, whose U22 reresolve promotes
  // the launcher-built preference — the new-id remap is already inside it).
  const runUnshareIntent = useCallback(
    (vertexIds: ReadonlySet<VertexId>, ownerFeatureId: FeatureId | null): void => {
      runUnshare(
        { vertexIds, ownerFeatureId },
        {
          getRoot: () => store.getState().domain,
          getTime: () => store.getState().currentTime,
          getIdState: () => unshareIdStateRef.current,
          now: () => (unshareTickRef.current += 1),
          // 必須 (教訓 5.37): the project-wide raw-id reservation set.
          getReservedVertexIds: getReservedRawIds,
          applyProposal: (root, proposal) => vertexDeleteBinding.ports.applyProposal(root, proposal),
          // fr100: the unshare plan is built and committed at getTime() = currentTime
          // in ONE synchronous run — that is the commit's anchor time.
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

  // 道具を構える。The SAME store transitions the toolbar buttons drive (単一真実源, 教訓 5.29).
  // 頂点の選択は `setActiveTool` の出口で捨てる（B114。印の無い道具に見えない頂点を残さない）。
  //
  // **増分 5b: `setMode(Edit)` を先に立てるのをやめた。** モードは道具から導出される
  // ようになったので（設計書 §D.1）、ここで立てるのは二重であり、しかも **鍵が
  // 閉じているときに黙って開けてしまう**（K-6 の抜け道）。鍵が閉じていれば
  // `setActiveTool` 自身が構えを断る。
  const armEditTool = useCallback(
    (tool: ToolId): void => {
      store.getState().setActiveTool(tool);
    },
    [store],
  );

  /**
   * 右クリックした地物を選んで、道具を替える（分割 / 所属変更 / 結合。地図と一覧の共通の 1 本）。聞く価値の
   * ある描きかけがあれば、［破棄する］と答えられるまで選択も道具も動かさない（B386）。既にその道具を構えているときは、
   * 掴んでいる前の対象を離すために、`reArmActiveTool` と同じくいったん外して構え直す。
   */
  const armEditToolOn = useCallback(
    (tool: ToolId, featureId: FeatureId, discardApproved = false): void => {
      const arm = () => {
        const rearms = store.getState().activeTool === tool;
        store.getState().setActiveTool(rearms ? null : tool);
        store.getState().setActiveFeature(featureId);
        if (rearms) queueMicrotask(() => store.getState().setActiveTool(tool));
      };
      if (discardApproved) arm();
      else store.getState().runAfterDraftSettled(arm);
    },
    [store],
  );

  // fr96 EditProperties — 右パネルの「選んだ地物」の区画へ寄せる（増分 4 / 結合点 #3）。
  //
  // **旧: `document.getElementById('sidebar-tab-properties')?.click()`。** タブの DOM が
  // 在ることと、押すと切り替わることの両方に依存していて、**排他タブをやめて上下 2 区画に
  // した瞬間に成り立たなくなる**（同じ箇所のコメント自身が「明示的なタブ状態 API は
  // shell の改修になるので後回し」と認めていた）。増分 4 でその API を作ったので、
  // ここは口を 1 回呼ぶだけになった（教訓 5.33: 層をまたぐ契約は型で固定する）。
  //
  // 2 区画なので「切り替える」ではなく「その区画を先頭まで戻して印を移す」である
  // （設計書 §I.3）。対象の地物は呼び出し側が既に `setActiveFeature` で選んでいる。
  const focusPropertyTab = useCallback((): void => {
    sidebarFocusStore.focus(SIDEBAR_SECTION.Properties);
  }, [sidebarFocusStore]);

  /**
   * その時刻ちょうどに錨があるか（＝この保存は上書きか、新設か）。判定は `anchorStartsAt`
   * 1 か所で、保存の結果の文（B172）も同じものを使う。
   */
  const anchorExistsAt = useCallback(
    (featureId: FeatureId, at: TimePoint): boolean =>
      anchorStartsAt(store.getState().domain, featureId, at, calendar),
    [store, calendar],
  );

  // fr96 composeFor — assemble the U36 ComposeInput from the LIVE store snapshot at
  // right-click time (store.getState() per request — never a stale capture, 教訓 5.6)
  // and the three single-source lookups:
  //   featureKindLookup ← featureByIdAt (the same effective-at-time feature the draw
  //     / hit-test resolve);
  //   ownerLookup       ← resolveDisplayFor(...).owners (the grabbable vertex→owner
  //     map the hit-test grabs from — a cache HIT off the frame already resolved);
  //   sharedLookup      ← sharedVertexIdsFor (the RAW depth-independent shared set the
  //     FR-30 marker draws and the FR-33 unshare detaches — no drift, 教訓 5.29).
  const composeContextMenuFor = useCallback(
    (request: ContextMenuRequest): ContextMenuModel | NoMenu => {
      // B706: 空白で既存の選択は動かさないが、その地物の操作も出さない (§I.3)。
      // 表示操作と道具の確定・取り消しは MapContextMenu が別に載せる。
      if (request.hit.kind === HIT_KIND.Empty) return NO_MENU;
      const s = store.getState();
      const resolution = resolveDisplayFor(s.domain, s.currentTime, s.displayControl);
      return composeMenuFor({
        // 項目の相手は **押した地物**。選択へ引き上げた後なら選択と同じで、道具が描きかけを持っていて引き上げて
        // いないときも、道具の対象ではなく押した地物に向ける（引き上げるのと同じ 1 本で読み替える）。
        selection: promoteHitToSelection(s.selection, request.hit),
        mode: s.mode,
        activeTool: s.activeTool,
        hit: request.hit,
        position: { x: request.clientX, y: request.clientY },
        lookups: {
          featureKindLookup: {
            kindOf: (fid) => featureByIdAt(s.domain, s.currentTime, fid)?.kind ?? null,
          },
          // 持ち主は絞り込みを踏まえた 1 本から（B42。当たり判定・選択の見直し・素性欄と同じ）。
          ownerLookup: ownerLookupFromMap(vertexOwnersUnderFilter(resolution, s.filter)),
          sharedLookup: sharedLookupFromSet(sharedVertexIdsFor(resolution)),
        },
        // FR-113 Phase 2: the LIVE per-feature 強調集合 decides WHICH of「この地物を強調」/
        // 「強調を解除」the menu offers — read from the SAME store slice the draw path
        // resolves emphasis from, at right-click time (never a stale capture, 教訓 5.6).
        emphasizedFeatureIds: s.filter.emphasizedIds,
        isIndividuallyHidden: (fid) => s.filter.individual.get(fid)?.hidden === true,
        // ...and the 種別/深度軸 decides whether that item is ENABLED. The axis verdict comes
        // from the SAME FR-113 resolution the map paints (教訓 5.29 単一解決) with the
        // per-feature集合 factored out, so an axis-emphasized target gets the shown-but-
        // disabled item rather than a no-op toggle (出す=起きる, 教訓 5.6).
        axisEmphasisLookup: {
          isEmphasizedByOtherAxis: (fid) =>
            isEmphasizedByOtherAxisUnderFilter(resolution, s.filter, fid),
        },
        // 「この年に歴史の錨を作成」の出し分け（増分 2 の手直し A5 / GPT#9）。組み立ては純粋で
        // 錨の系列を知らないので、**対象の地物を組み立てと同じ判定で解いてから**ここで
        // ドメインを引く。既に錨がある年では出したまま灰色にして理由を見せる
        // （「押せる項目を押したら拒否される」をなくす、出す=起きる, 教訓 5.6）。
        hasAnchorAt: (fid) => anchorExistsAt(fid, s.currentTime),
        endHereRefusal: (fid) => {
          const series = s.domain.histories.find((h) => h.featureId === fid)?.series;
          if (series === undefined) return null;
          const refusal = endHereSurvivalRefusal(
            series, fid, s.currentTime, calendar, () => liveExistenceIndex(s.domain, calendar),
          );
          return refusal === 'endHereNoSurvivingPeriod' ? DISABLE_REASON.EndHereNoSurvivingPeriod
            : refusal === 'endNotAfterStart' ? DISABLE_REASON.EndHereAtRunStart : null;
        },
        // 対象の印（増分 7 / 設計書 §D.5・§I.3）。**右クリックした瞬間の集合**を模型が
        // 運ぶので、「選んだ n 件をまとめて…」は出したときと同じ相手に発火する。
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
