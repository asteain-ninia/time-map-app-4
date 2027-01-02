// 「この年で終了する」と、時間軸の右クリック（歴史の錨の開始年の変更・削除・この錨での終了）を、
// 確定につなぐ。確認が開いている間の状態も持つ。

import {
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import { idToString, type FeatureId } from '../../domain/ids';
import { FEATURE_KIND, featureDisplayName } from '../../domain/feature';
import type { TimePoint } from '../../domain/time/time-point';
import { compare } from '../../domain/time/normalized';
import type { AnchorStartEditOrigin, AnchorStartEditRequest } from './anchor-start-edit';
import { selectedPropertyTarget } from './live-selection-target';
import { resolveDisplayFor } from '../map/display-resolution-cache';
import { isFeatureVisibleUnderFilter } from '../map/filtered-display';
import { canEdit } from '../shell/permissions';
import {
  endHereTargetOf,
  cascadedDoneStatus,
  cascadedImpactsOf,
  buildEndHereIntent,
  END_HERE_DISABLE_REASON,
  PROPERTY_STRINGS,
  AnchorStartEditStore,
  type AnchorDeleteDescription,
  buildDeleteAnchorIntent,
  type EndHereImpactView,
  buildEndHereImpactView,
} from './index';
import { endsWithChildren } from '../../domain/anchor-series';
import { endedTogether } from '../../domain/affiliation/children-left-top-level';
import { planEnding } from '../../domain/affiliation/interval-edit';
import { endChildrenChoices, endedTogetherLines, endsWithChildrenOf, promotedDescendantLines } from './promoted-children-impact';
import { featureDisplayNameIn } from '../../domain/editing/containing-history';
import { featureByIdAt, recordedFeaturesAt } from '../live-lookup';
import type { HostAnchorIntervalDispatch } from './usePropertyEditing';
import { formatTimePoint, monthDayLabel } from '../timeline/time-display';
import { removedAnchorNotice } from './removed-anchor-changes';
import { directDomainInputLines } from './direct-domain-inputs-impact';
import type { AnchorEntry } from '../../domain/anchor-series';
import { runEndHereGuarded } from './end-here-guard';
import { activeHeldDrawingTarget, selectionDisplacesDrawing } from '../shell/draft-selection';
import { readAddDrawingSelectionBaseline, readProjectDrawing } from '../shell/project-drawing';
import { isAddTool } from '../shell/tools';
import { previewAnchorIntervalForRoot } from '../consistency-interval-binding';
import { projectedHeldDrawingLoss } from '../useToolHost';
import { DEFERRED_INTENT_CHANGED } from '../shell/strings';
import { deferredIntentStillCurrent } from '../shell/deferred-intent';
import { endAtAnchorTime, endAtAnchorRefusal } from '../timeline/end-at-anchor';
import { RAIL_STRINGS } from '../timeline/rail-strings';
import { DISABLE_REASON_MESSAGE } from '../../domain/context-menu/items';
import { createSessionStore } from '../state/store';
import type { DomainRoot } from '../consistency-context';
import type { Calendar } from '../../domain/time/calendar';
import { moveTrailerKey, type StatusMessage, type StatusMessageStore } from '../shell/status-message';
import { discardFollowUp, type PropertyDraftStatusStore } from './draft-status';
import type { ToolId } from '../state/session';

export interface EndHereDeps {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
  readonly calendar: Calendar;
  readonly statusMessageStore: StatusMessageStore;
  readonly anchorIntervalDispatchRef: MutableRefObject<HostAnchorIntervalDispatch | null>;
  readonly operationResultRef: MutableRefObject<StatusMessage | null>;
  readonly focusPropertyTab: () => void;
  readonly propertyDraftStatus: PropertyDraftStatusStore;
  readonly endHereDrawingTarget: MutableRefObject<{ readonly tool: ToolId; readonly id: FeatureId } | null>;
}

export interface EndHereHost {
  readonly anchorStartEditStore: AnchorStartEditStore;
  readonly requestRailAnchorStartEdit: (featureId: FeatureId, entry: AnchorEntry, origin: AnchorStartEditOrigin) => void;
  readonly pendingRailAnchorDelete: {
    readonly featureId: FeatureId;
    readonly entry: AnchorEntry;
    readonly description: AnchorDeleteDescription;
  } | null;
  readonly setPendingRailAnchorDelete: Dispatch<SetStateAction<EndHereHost['pendingRailAnchorDelete']>>;
  readonly requestRailAnchorDelete: (featureId: FeatureId, entry: AnchorEntry) => void;
  readonly pendingEndHere: {
    readonly featureId: FeatureId;
    readonly at: TimePoint;
    readonly name: string;
    /** 押したときに 1 度だけ計算した影響。確認を開いている間は計算し直さない。 */
    readonly view: EndHereImpactView;
    /** 影響を承認した後の続き（入力を捨てる確認と、確定）。`choice` は選んだ値。 */
    readonly approve: (choice?: string) => void;
  } | null;
  readonly setPendingEndHere: Dispatch<SetStateAction<EndHereHost['pendingEndHere']>>;
  readonly endFeatureHere: (featureId: FeatureId, atOverride?: TimePoint) => void;
  readonly requestRailEndAtAnchor: (featureId: FeatureId, entry: AnchorEntry) => void;
  readonly railEndAtAnchorRefusal: (featureId: FeatureId, entry: AnchorEntry) => string | null;
}

export function useEndHere({
  store,
  calendar,
  statusMessageStore,
  anchorIntervalDispatchRef,
  operationResultRef,
  focusPropertyTab,
  propertyDraftStatus,
  endHereDrawingTarget,
}: EndHereDeps): EndHereHost {
  /**
   * 見ている年に効いている歴史の錨に、終わりを書く。確認を通った後も、確認が要らないときも、
   * ここを通る。結果として、地物の記録が全部無くなることもある。
   *
   * - `at`: ボタンを押したときの年。
   * - `withChildren`: 下位領域も同じ年に終わらせるか。聞いていなければ undefined。
   * - `discard`: 入力を捨てると答えたときに渡る。記録したときだけ呼ぶ。
   *
   * 戻り値は、呼び出しの中で記録まで済んだか。
   */
  const commitEndHere = useCallback(
    (
      featureId: FeatureId, at: TimePoint, name: string, withChildren: boolean | undefined,
      discardedDraft?: string, discard?: () => void,
    ): boolean => {
      const s = store.getState();
      // 確認の文と同じ `resolveAt` で、この地物自身の歴史の錨を引く。上位領域の歴史の錨は
      // 書き換えない。無ければ、まだ始まっていないか、もう存在しないかを返す。
      const target = endHereTargetOf(s.domain, featureId, at, calendar);
      if (target.kind === 'refused') {
        statusMessageStore.failure(target.message);
        return false;
      }
      const entry = target.entry;
      // より新しい年に再び存在するときと、下位領域を全て失った集約地物が一緒に終わるときは、
      // ステータスバーでも表示する。
      const plan = planEnding(s.domain.histories, featureId, at, calendar, withChildren);
      const apart = withChildren === true ? planEnding(s.domain.histories, featureId, at, calendar, false) : null;
      const endedCount = plan === null || apart === null
        ? 0
        : endedTogether(apart.after, plan.after, calendar).filter((e) => !e.directDomain).length;
      // 確認と同じ材料から作る。
      const cascadedText = cascadedDoneStatus(cascadedImpactsOf(s.domain, plan?.cascaded ?? [], calendar), calendar);
      const onRecorded = (): void => {
        // 終わらせた後も選択を残す。確定の後は、その年に存在しない地物の選択が外れるので、
        // 選び直さないと、終わったことがプロパティにも時間軸にも出ない。
        store.getState().setActiveFeature(featureId);
        statusMessageStore.success(
          PROPERTY_STRINGS.endHereDone(name, formatTimePoint(at)) +
            (endedCount === 0 ? '' : PROPERTY_STRINGS.endChildrenDone(endedCount)) +
            (plan?.reappearsAt == null ? '' : PROPERTY_STRINGS.endHereDoneReappears(formatTimePoint(plan.reappearsAt))) +
            cascadedText,
        );
        if (discardedDraft !== undefined && discardedDraft !== '') statusMessageStore.noticeAfter(discardedDraft);
        // 同じ対象の終了でも、確定した後の描画でツールが対象の面を手放すことがある。
        operationResultRef.current = statusMessageStore.get();
      };
      // 重なりの解決で止まったときは、その画面が結果の文を出す。
      return anchorIntervalDispatchRef.current?.dispatchAnchorInterval(
        buildEndHereIntent(featureId, entry.anchor.id, at, withChildren),
        {
          ...discardFollowUp(discard),
          onRecorded,
          onRefused: (message) => statusMessageStore.failure(message),
        },
      ) ?? false;
    },
    [store, calendar, statusMessageStore],
  );

  /** 「この錨の開始年を変更」の処理。存続期間の欄を開いてフォーカスを移す。 */
  const anchorStartEditRef = useRef<AnchorStartEditStore | null>(null);
  anchorStartEditRef.current ??= new AnchorStartEditStore();
  const anchorStartEditStore = anchorStartEditRef.current;
  const requestRailAnchorStartEdit = useCallback(
    (featureId: FeatureId, entry: AnchorEntry, origin: AnchorStartEditOrigin): void => {
      const arrived = store.getState();
      if (arrived.refuseEditDuringLoad()) return;
      // 頂点だけを選んでいると、年移動で頂点の選択が無くなったり持ち主が変わったりする。
      // 元の地物をもう一度選ぶのは、右欄の入力を捨てるかどうか決まった後だけ。
      const available = (live: typeof arrived): boolean =>
        featureByIdAt(live.domain, live.currentTime, featureId) !== undefined &&
        isFeatureVisibleUnderFilter(resolveDisplayFor(live.domain, live.currentTime, live.displayControl), live.filter, featureId);
      const needsRecovery = selectedPropertyTarget(arrived) !== featureId;
      if (needsRecovery && !available(arrived)) {
        // 移動の通知が後から出るため、欄を開けない理由もその文に続ける。
        statusMessageStore.stageMoveTrailer(moveTrailerKey(entry.start), RAIL_STRINGS.menuReasonStartTargetUnavailable);
      }
      const recovery: AnchorStartEditRequest['recovery'] = !needsRecovery ? undefined : {
        origin,
        select: () => {
          const live = store.getState();
          if (live.projectLoadNonce !== origin.projectLoadNonce || live.domain !== arrived.domain ||
              compare(live.currentTime, entry.start, calendar) !== 0 || !canEdit(live.mode) ||
              live.selection !== arrived.selection ||
              (live.selection.activeFeature !== null && live.selection.activeFeature !== featureId)) {
            statusMessageStore.failure(DEFERRED_INTENT_CHANGED);
            return false;
          }
          if (!available(live)) {
            statusMessageStore.failure(RAIL_STRINGS.menuReasonStartTargetUnavailable);
            return false;
          }
          if (selectedPropertyTarget(live) !== featureId) live.setActiveFeature(featureId);
          return true;
        },
        restore: () => {
          const live = store.getState();
          if (live.projectLoadNonce !== origin.projectLoadNonce || live.domain !== arrived.domain ||
              live.filter !== arrived.filter || live.displayControl !== arrived.displayControl ||
              compare(live.currentTime, origin.time, calendar) !== 0) return false;
          live.restoreSelection(origin.selection);
          return true;
        },
      };
      focusPropertyTab();
      anchorStartEditStore.request({ featureId, anchorId: entry.anchor.id, at: entry.start, ...(recovery ? { recovery } : {}) });
    },
    [store, calendar, statusMessageStore, focusPropertyTab, anchorStartEditStore],
  );
  /** 「この錨を削除」の確認。押したときの対象を覚えておく。 */
  const [pendingRailAnchorDelete, setPendingRailAnchorDelete] = useState<{
    readonly featureId: FeatureId;
    readonly entry: AnchorEntry;
    /** ボタンを押したときに求めた影響（一緒に終わる集約地物と、消した後のこの地物）。 */
    readonly description: AnchorDeleteDescription;
  } | null>(null);
  const requestRailAnchorDelete = useCallback(
    (featureId: FeatureId, entry: AnchorEntry): void => {
      if (store.getState().refuseEditDuringLoad()) return;
      const description: AnchorDeleteDescription = anchorIntervalDispatchRef.current?.describeAnchorDelete?.(
        buildDeleteAnchorIntent(featureId, entry.anchor.id),
        entry.start,
      ) ?? { cascaded: [], outcome: null };
      // 確定で必ず断られる歴史の錨では、確認を開かずに断りの文を出す。
      if (description.refusal !== undefined) {
        statusMessageStore.failure(description.refusal);
        return;
      }
      setPendingRailAnchorDelete({ featureId, entry, description });
    },
    [store, statusMessageStore],
  );

  /**
   * 地物を終わらせる前の確認。右サイドバーのボタンも右クリックも `endFeatureHere` を通るので、
   * ここだけで出す。
   */
  const [pendingEndHere, setPendingEndHere] = useState<EndHereHost['pendingEndHere']>(null);

  // ボタンを押したときに影響を調べ、確認が要るならその中身を返す。要らなければ view は null。
  const prepareEndHere = useCallback(
    (featureId: FeatureId, at: TimePoint): { readonly name: string; readonly view: EndHereImpactView | null } => {
      const s = store.getState();
      // 名前は、終了を記録する前に取得する。記録した後は、その年に存在しないので取得できない。
      // 歴史の錨の年で終わらせるときは、その年の名前を使う。
      const atFeature = featureByIdAt(s.domain, at, featureId);
      const name =
        atFeature !== undefined
          ? featureDisplayName(atFeature)
          : (featureDisplayNameIn(s.domain.histories, featureId, at, calendar) ?? idToString(featureId));
      // 次のどれかがあるときだけ、確認を出す。影響は、確定と同じ処理を試す `planEnding` で求める。
      //
      // - この年にこの地物の下位領域であるものが、最上位になる（`promoted`）。先に離れたものや、
      //   後から加わるものは、この年の姿が変わらない。
      // - より新しい年に下位領域が加わる（`laterChildren`）。年と一緒に言う。
      // - ちょうどその年に始まる歴史の錨が消える（`removedAnchorNotice`）。
      // - この地物がより新しい年に再び存在する。
      // - 下位領域を全て失う集約地物が一緒に終わる。末端地物を終わらせるときも、
      //   上位領域が変わるなら言う。
      //
      // どれも無ければ、起きることはボタンの文のとおりなので、確認を出さない。
      const viewOf = (plan: ReturnType<typeof planEnding>, togetherLines: readonly string[] = []): EndHereImpactView | null => {
      const promoted = plan?.promoted ?? [];
      const descendants = plan === null ? [] : promotedDescendantLines(s.domain, plan.after, featureId, calendar);
      const cascaded = cascadedImpactsOf(s.domain, plan?.cascaded ?? [], calendar);
      const directDomainLines = directDomainInputLines(s.domain, plan?.lostDirectDomainInputs ?? [], calendar);
      const laterChildren = plan?.laterChildren ?? [];
      const releasedDirectDomains = plan?.releasedDirectDomains ?? [];
      const reappearsAt = plan?.reappearsAt ?? null;
      const removed = plan?.removedAnchor ?? null;
      const removedAnchor = removed === null ? undefined : removedAnchorNotice(s.domain, featureId, removed, calendar);
      const targetHistoryRemoved = plan?.targetHistoryRemoved === true;
      if (!targetHistoryRemoved && reappearsAt === null && removedAnchor?.changes === undefined &&
        [promoted, descendants, releasedDirectDomains, cascaded, directDomainLines, laterChildren, togetherLines].every((group) => group.length === 0)) {
        return null;
      }
      const nameThen = (id: FeatureId, when: TimePoint): string => {
        // 直轄領だけの国では、国を終了して初めて直轄領が別の面として現れる。
        const feature = featureByIdAt(s.domain, when, id) ?? recordedFeaturesAt(s.domain, when).find(f => f.id === id);
        return feature !== undefined ? featureDisplayName(feature) : idToString(id);
      };
      const promotedNames = promoted.map((id) => nameThen(id, at));
      return buildEndHereImpactView({
          targetName: name,
          endedTogetherLines: togetherLines,
          targetHistoryRemoved,
          at,
          promotedCount: promoted.length,
          promotedNames,
          promotedDescendantLines: descendants,
          releasedDirectDomains: releasedDirectDomains.map((d) => ({ name: nameThen(d.featureId, at), returnsAt: d.returnsAt })),
          ...(removedAnchor === undefined ? {} : { removedAnchor }),
          ...(reappearsAt === null ? {} : { reappearsAt }),
          returningPromotedCount: plan?.returningPromotedCount ?? 0,
          cascaded,
          directDomainLines,
          // 終わらせる年にはまだ存在しないこともあるので、下位領域になるはずだった年の名前で示す。
          laterChildren: laterChildren.map((c) => ({ name: nameThen(c.featureId, c.from), yearLabel: formatTimePoint(c.from) })),
          returningLaterChildCount: plan?.returningLaterChildCount ?? 0,
        });
      };
      // 下位領域を残すか、同じ年に終わらせるかで結果が違うときは、確認で選ばせる。
      const target = endHereTargetOf(s.domain, featureId, at, calendar);
      const aggregate = target.kind === 'present' &&
        target.entry.anchor.snapshot.features.some((f) => f.id === featureId && f.kind === FEATURE_KIND.Aggregate);
      if (aggregate) {
        const [apart, together] = [false, true].map((marked) => planEnding(s.domain.histories, featureId, at, calendar, marked));
        const ended = apart == null || together == null ? [] : endedTogether(apart.after, together.after, calendar);
        if (ended.length > 0) {
          const views = [viewOf(apart!), viewOf(together!, endedTogetherLines(s.domain, ended, calendar))];
          const view = views[0] ?? views[1]!;
          return {
            name,
            view: { ...view, choices: endChildrenChoices(
              endsWithChildren(target.entry.end), (marked) => views[marked ? 1 : 0]?.groups ?? [],
            ) },
          };
        }
      }
      return { name, view: viewOf(planEnding(s.domain.histories, featureId, at, calendar)) };
    },
    [store, calendar],
  );

  /**
   * 「この年で終了する」の入口。右サイドバー・地図の右クリック・時間軸の右クリックが、
   * 全部ここを通る。その地物に未確定の変更があれば、先に確認する。
   */
  const endFeatureHere = useCallback(
    (featureId: FeatureId, atOverride?: TimePoint): void => {
      if (store.getState().refuseEditDuringLoad()) return;
      // 押した時点を保持する。確認の間に年を動かしても、押した年で終わらせる。
      const at = atOverride ?? store.getState().currentTime;
      // 影響を調べたときの記録。確認を待つ間に記録が変わったら、調べた影響と食い違うので
      // 確定しない。比べるのは記録だけで、年の移動やツールの切り替えは、ほかの処理が扱う。
      const pressedDomain = store.getState().domain;
      const recordsStillCurrent = (): boolean => store.getState().domain === pressedDomain;
      const onChanged = (): void => statusMessageStore.failure(DEFERRED_INTENT_CHANGED);
      // 影響の確認を先に出し、その後で入力を捨てる確認を出す。影響の確認でやめれば、
      // 描いている途中の形も未確定の変更も残る。
      const { name, view } = prepareEndHere(featureId, at);
      const proceed = (choice?: string): void => {
      const withChildren = endsWithChildrenOf(choice);
      // 捨てる確認を出す前に断る。断る操作のために、入力途中の内容を捨てさせない。
      if (!recordsStillCurrent()) {
        onChanged();
        return;
      }
      // 保持し直すのは、影響を承認したとき。確認の間に描き足した分も、破棄してよいかを確認する。
      const before = store.getState();
      const willLoseDrawing = (live: typeof before): boolean => {
        // 面などを追加している途中で、選択が保持していた元の地物へ戻るだけなら、ほかの地物が
        // 選ばれたとはみなさない。元の地物が無ければ、選ばれたとみなす。
        const displacedBySelection = selectionDisplacesDrawing(
          live.activeFeature,
          featureId,
          isAddTool(live.activeTool) ? readAddDrawingSelectionBaseline(store) : undefined,
        );
        const heldTarget = activeHeldDrawingTarget(endHereDrawingTarget.current, live.activeTool);
        if (heldTarget === null && !(displacedBySelection && isAddTool(live.activeTool))) return false;
        const target = endHereTargetOf(live.domain, featureId, at, calendar);
        if (target.kind === 'refused') return false;
        const preview = previewAnchorIntervalForRoot(live.domain, buildEndHereIntent(featureId, target.entry.anchor.id, at, withChildren));
        if (!preview.ok) return false;
        // 選択が変わると、ツールは、元の地物が残っていても下書きを手放す。
        if (displacedBySelection) return true;
        if (heldTarget === null) return false;
        return projectedHeldDrawingLoss(
          { ...live, domain: preview.finalState, activeFeature: featureId },
          heldTarget,
        );
      };
      // ツールの確認が要るかは、右サイドバーの入力の有無とは別に決める。確定できる途中の形があり、
      // この操作で失うときだけ、先に確認する。
      const askToolFirst = readProjectDrawing(store) !== null && willLoseDrawing(before);
      // 入力を捨てる確認に答えたときも、記録を調べ直す。変わっていれば、入力を捨てる前に断る。
      const validateRecords = (): boolean => {
        if (recordsStillCurrent()) return true;
        onChanged();
        return false;
      };
      const askProperty = (discardedDraft?: string): void => {
        const commit = (discard?: () => void): boolean => commitEndHere(featureId, at, name, withChildren, discardedDraft, discard);
        runEndHereGuarded(
          {
            // 一覧で別の行のメニューを開いても、入力は元の地物のもので、終わらせる対象も変えない。
            // 入力は、記録が済んだときに捨てる。長い計算をやめたときや、断られたときは残す。
            askBeforeChange: (id, proceed) => propertyDraftStatus.askBeforeChange(
              propertyDraftStatus.get() ?? id, proceed,
              { keepDraftIfRefused: true, validateBeforeDiscard: validateRecords }),
            existsAt: (id, t) => featureByIdAt(store.getState().domain, t, id) !== undefined,
            run: (_id, _at, discard) => commit(discard),
            refuse: (t) =>
              statusMessageStore.failure(PROPERTY_STRINGS.endHereGoneWhileAsking(formatTimePoint(t))),
          },
          featureId,
          at,
          commit,
        );
      };
      if (!askToolFirst) {
        askProperty();
        return;
      }
      // ツールと右サイドバーの両方に途中の内容があれば、ツールから確認する。描くのを続けると
      // 答えたら、右サイドバーには触れない。
      //
      // ツールが終わらせる地物そのものを扱っているなら、承認の後も、確定するまで途中の形を残す。
      // それ以外は、答えたときに捨てる。残すと、確定で選択が移ったときに、
      // 同じ形についてもう一度確認することになる。
      before.runAfterDraftSettled((discardedDraft) => {
        if (deferredIntentStillCurrent(before, store.getState(), onChanged, calendar)) askProperty(discardedDraft);
      }, true, 'action',
      activeHeldDrawingTarget(endHereDrawingTarget.current, before.activeTool)?.id === featureId);
      };
      if (view !== null) {
        // 影響の確認がもう出ている間は、続きを上書きしない。
        if (pendingEndHere !== null) return;
        setPendingEndHere({ featureId, at, name, view, approve: proceed });
        return;
      }
      proceed();
    },
    [store, propertyDraftStatus, prepareEndHere, commitEndHere, pendingEndHere, statusMessageStore, calendar],
  );

  /** 時間軸の歴史の錨の右クリックから、その歴史の錨の年で `endFeatureHere` を呼ぶ。 */
  const requestRailEndAtAnchor = useCallback(
    (featureId: FeatureId, entry: AnchorEntry): void => {
      endFeatureHere(featureId, endAtAnchorTime(entry));
    },
    [endFeatureHere],
  );
  /**
   * 同じ項目を押せない理由。右サイドバーや地図の右クリックと同じ判定を使う
   * （`endAtAnchorRefusal`）。
   */
  const railEndAtAnchorRefusal = useCallback(
    (featureId: FeatureId, entry: AnchorEntry): string | null => {
      const s = store.getState();
      const refusal = endAtAnchorRefusal(s.domain, featureId, entry, calendar);
      if (refusal === null) return null;
      const monthDay = monthDayLabel(entry.start);
      if (refusal === 'absent') {
        return monthDay === null ? RAIL_STRINGS.menuReasonEndAtAbsent : RAIL_STRINGS.menuReasonEndAtAbsentOn(monthDay);
      }
      if (refusal !== 'endNotAfterStart') return DISABLE_REASON_MESSAGE[END_HERE_DISABLE_REASON[refusal]];
      return monthDay === null ? RAIL_STRINGS.menuReasonEndAtRunStart : RAIL_STRINGS.menuReasonEndAtRunStartOn(monthDay);
    },
    [store, calendar],
  );
  return {
    anchorStartEditStore,
    requestRailAnchorStartEdit,
    pendingRailAnchorDelete,
    setPendingRailAnchorDelete,
    requestRailAnchorDelete,
    pendingEndHere,
    setPendingEndHere,
    endFeatureHere,
    requestRailEndAtAnchor,
    railEndAtAnchorRefusal,
  };
}
