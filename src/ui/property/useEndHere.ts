// 「この年で終了する」と、時刻レールの右クリック（歴史の錨の開始年変更・削除・この錨での終了）を
// 確定処理へつなぐ hook。確認ダイアログを開いている間の状態も持つ。App.tsx の 1 か所で呼ぶ。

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
import { endChildrenChoices, endedTogetherLines, endsWithChildrenOf } from './promoted-children-impact';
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
import type { StatusMessage, StatusMessageStore } from '../shell/status-message';
import { discardFollowUp, type PropertyDraftStatusStore } from './draft-status';
import type { ToolId } from '../state/session';

/** {@link useEndHere} が組み立て（App.tsx）から受け取るもの。 */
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
  readonly requestRailAnchorStartEdit: (entry: AnchorEntry) => void;
  readonly pendingRailAnchorDelete: {
    readonly featureId: FeatureId;
    readonly entry: AnchorEntry;
    readonly description: AnchorDeleteDescription;
  } | null;
  readonly setPendingRailAnchorDelete: Dispatch<SetStateAction<EndHereHost['pendingRailAnchorDelete']>>;
  readonly requestRailAnchorDelete: (entry: AnchorEntry) => void;
  readonly pendingEndHere: {
    readonly featureId: FeatureId;
    readonly at: TimePoint;
    readonly name: string;
    /** 押した瞬間に 1 度だけ数えた影響（板を開いているあいだ数え直さない）。 */
    readonly view: EndHereImpactView;
    /** 影響を承認した後の続き（道具・右の欄の捨てる確認→確定。B385）。`choice` は選択肢で選んだ値。 */
    readonly approve: (choice?: string) => void;
  } | null;
  readonly setPendingEndHere: Dispatch<SetStateAction<EndHereHost['pendingEndHere']>>;
  readonly endFeatureHere: (featureId: FeatureId, atOverride?: TimePoint) => void;
  readonly requestRailEndAtAnchor: (entry: AnchorEntry) => void;
  readonly railEndAtAnchorRefusal: (entry: AnchorEntry) => string | null;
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
   * 「この年で終了する」（設計書 §A.3 の削除の入口 A / 増分 7 の中身 5）。
   *
   * いま見ている年に効いている錨の存続期間へ終了を打つ。終了の結果、地物の記録が全部なくなる場合もある。
   * 取り消しは Ctrl+Z 1 手で、既存の存続期間コマンド 1 本を通す
   * （2 つ目の経路を作らない＝教訓 5.30）。
   *
   * ここは終わりを打つ本体（板を通った後も、板を出さない地物も、ここ 1 本を通る）。
   * `at` は **押した瞬間の年**（板が出ているあいだに年が動くことは無いが、控えた値で打つ）。
   * `withChildren` は、下位領域も同じ年に終わらせるか（聞いていなければ undefined）。
   * `discard` は、入力を破棄してよいと答えたときに渡る。記録したときだけ呼ぶ。戻り値は、呼んだ実行の中で記録まで済んだか。
   */
  const commitEndHere = useCallback(
    (
      featureId: FeatureId, at: TimePoint, name: string, withChildren: boolean | undefined,
      discardedDraft?: string, discard?: () => void,
    ): boolean => {
      const s = store.getState();
      // 現在の年に有効な、この地物自身の錨。押す前の確認画面（`planEnding`）と同じ `resolveAt` で取得する（教訓 §
      // 5.44）。下位領域も自分の歴史の錨を持つ（開くときに揃える。B58）ため、終了はこの地物の錨にだけ記録し、
      // 上位領域の錨は書き換えない。有効な錨が無ければ、まだ始まっていない・もう存在しない、のどちらかを返す（B142
      // で修正。以前は空の名前で「親の「」が持っている」と、事実と違う理由を出していた）。
      const target = endHereTargetOf(s.domain, featureId, at, calendar);
      if (target.kind === 'refused') {
        statusMessageStore.failure(target.message);
        return false;
      }
      const entry = target.entry;
      // **黙らない**（手直し 3 回目 / 締め D）: より新しい年の歴史の錨で再び存在する・下位領域を
      // 全て失った集約地物が一緒に終わるときは、状態行でもそう言う。確定と同じ 1 本で数える。
      const plan = planEnding(s.domain.histories, featureId, at, calendar, withChildren);
      const apart = withChildren === true ? planEnding(s.domain.histories, featureId, at, calendar, false) : null;
      const endedCount = plan === null || apart === null
        ? 0
        : endedTogether(apart.after, plan.after, calendar).filter((e) => !e.directDomain).length;
      // 一緒に終わった集約地物についての説明（終わる年・どの年にも存在しなくなるか・再び現れる年）は、押す前の
      // ダイアログと同じデータから生成する（バグ狩り hunt6 の F4 の審査）。
      const cascadedText = cascadedDoneStatus(cascadedImpactsOf(s.domain, plan?.cascaded ?? [], calendar), calendar);
      const onRecorded = (): void => {
        // **終わらせても選択は保つ**（司令塔の決定 (12)）。確定後の選択の洗い直しは
        // 「その年に居ない地物」を外すので、押した瞬間に素性欄もレーンも空になり、
        // **終端が見えないまま**になっていた。ここで選び直せば、レーンに終端の印が
        // 立っているのが読める（読むだけでも選べる＝増分 2 の裁定と同じ立場）。
        store.getState().setActiveFeature(featureId);
        statusMessageStore.success(
          PROPERTY_STRINGS.endHereDone(name, formatTimePoint(at)) +
            (endedCount === 0 ? '' : PROPERTY_STRINGS.endChildrenDone(endedCount)) +
            (plan?.reappearsAt == null ? '' : PROPERTY_STRINGS.endHereDoneReappears(formatTimePoint(plan.reappearsAt))) +
            cascadedText,
        );
        if (discardedDraft !== undefined && discardedDraft !== '') statusMessageStore.noticeAfter(discardedDraft);
        // 同じ対象の終了でも、確定後の描画で道具が面を手放すことがある。
        operationResultRef.current = statusMessageStore.get();
      };
      // 重なりの解決で止まった場合（B131。終了するだけでは重なりは増えないので通常は起きない）、その画面の確定処理が
      // メッセージを表示する。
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

  /**
   * **地物を終わらせる前の影響の板**（司令塔の決定 (2)）。素性欄のボタンと右クリックの
   * 項目は、どちらもこの `endFeatureHere` に合流するので、板もここ 1 か所で出す。
   */
  // --- 項目 6: 時刻レールの右クリック（設計書 §I.3）---------------------------
  /** 「この錨の開始年を変える」の口（素性欄の存続期間の欄を開いて焦点を置く）。 */
  const anchorStartEditRef = useRef<AnchorStartEditStore | null>(null);
  anchorStartEditRef.current ??= new AnchorStartEditStore();
  const anchorStartEditStore = anchorStartEditRef.current;
  const requestRailAnchorStartEdit = useCallback(
    (entry: AnchorEntry): void => {
      focusPropertyTab();
      anchorStartEditStore.request(entry.anchor.id);
    },
    [focusPropertyTab, anchorStartEditStore],
  );
  /** 「この錨を消す」の板（押した瞬間の対象を控える）。 */
  const [pendingRailAnchorDelete, setPendingRailAnchorDelete] = useState<{
    readonly featureId: FeatureId;
    readonly entry: AnchorEntry;
    /** 押した瞬間に数えた、一緒に終わる集約地物（B78）と消した後のこの地物（1-3）。素性欄の錨表と同じ口。 */
    readonly description: AnchorDeleteDescription;
  } | null>(null);
  const requestRailAnchorDelete = useCallback(
    (entry: AnchorEntry): void => {
      const featureId = store.getState().selection.activeFeature;
      if (featureId === null) return;
      if (store.getState().refuseEditDuringLoad()) return;
      const description: AnchorDeleteDescription = anchorIntervalDispatchRef.current?.describeAnchorDelete?.(
        buildDeleteAnchorIntent(featureId, entry.anchor.id),
        entry.start,
      ) ?? { cascaded: [], outcome: null };
      // 確定時に必ず拒否される歴史の錨（`describeAnchorDelete` の注記）は、ダイアログを開かずに拒否の文言を表示する
      // （素性欄の歴史の錨の表と同じ内容）。
      if (description.refusal !== undefined) {
        statusMessageStore.failure(description.refusal);
        return;
      }
      setPendingRailAnchorDelete({ featureId, entry, description });
    },
    [store, statusMessageStore],
  );

  const [pendingEndHere, setPendingEndHere] = useState<EndHereHost['pendingEndHere']>(null);

  // 押した時点で影響を調べ、確認ダイアログが必要ならその表示データを返す（B385: 確認ダイアログを
  // 先に出し、破棄の確認は承認後に行う）。ダイアログが不要なら view は null。
  const prepareEndHere = useCallback(
    (featureId: FeatureId, at: TimePoint): { readonly name: string; readonly view: EndHereImpactView | null } => {
      const s = store.getState();
      // **名前は打つ前に取る**（Fable #6 / バグ狩り #6）。終了を打つとその年には
      // 居なくなるので、あとから引くと必ず空になり、状態行が「を 1500 年に終わった
      // ことにしました」と読めない文になっていた。錨の年で終わらせるときは、その年の名前。
      const atFeature = featureByIdAt(s.domain, at, featureId);
      const name =
        atFeature !== undefined
          ? featureDisplayName(atFeature)
          : (featureDisplayNameIn(s.domain.histories, featureId, at, calendar) ?? idToString(featureId));
      // **子への影響があるとき・より新しい年から再び存在するときは板を出す**（決定 (2) / B672・B675）。
      // 数え上げは確定（`editIntervalState`）と同じ `editFeatureInterval`
      // を空打ちする `planEnding`（直接の子だけ）を通し
      // （教訓 5.26 / 5.29: 予告と確定で別の数え方を作らない）、そのうち **この年にこの地物の
      // 下位領域である**子だけを「この年から最上位になります」と言う（`planEnding` の `promoted`。
      // B288）―― それより前に離れた子・後の年に加わる子は、この年の画面上の姿が変わらない。
      // 後の年に加わる子は、加わる年と一緒に別の行で言う（`laterChildren`。B191）。
      // ちょうどその年から始まる歴史の錨は削除されるので、そのことを言う（`removedAnchorNotice`）。
      // 子や他の地物への影響が無く、再び存在する年も無くなる変化も無ければ、起きることは「この地物が終わる」だけで、
      // それはボタンの文がそのまま言っている（Ctrl+Z 1 回で戻る）ので、板は出さない。
      //
      // **下位領域を全て失う集約地物が一緒に終わるときも板を出す**（手直し 3 回目 / 締め D）。
      // 末端を終わらせるだけでも、別の地物（親）が変わるなら押す前に見せる。
      const viewOf = (plan: ReturnType<typeof planEnding>, togetherLines: readonly string[] = []): EndHereImpactView | null => {
      const promoted = plan?.promoted ?? [];
      const cascaded = cascadedImpactsOf(s.domain, plan?.cascaded ?? [], calendar);
      const directDomainLines = directDomainInputLines(s.domain, plan?.lostDirectDomainInputs ?? [], calendar);
      const laterChildren = plan?.laterChildren ?? [];
      const releasedDirectDomains = plan?.releasedDirectDomains ?? [];
      const reappearsAt = plan?.reappearsAt ?? null;
      const removed = plan?.removedAnchor ?? null;
      const removedAnchor = removed === null ? undefined : removedAnchorNotice(s.domain, featureId, removed, calendar);
      const targetHistoryRemoved = plan?.targetHistoryRemoved === true;
      if (!targetHistoryRemoved && reappearsAt === null && removedAnchor?.changes === undefined &&
        [promoted, releasedDirectDomains, cascaded, directDomainLines, laterChildren, togetherLines].every((group) => group.length === 0)) {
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
          releasedDirectDomains: releasedDirectDomains.map((d) => ({ name: nameThen(d.featureId, at), returnsAt: d.returnsAt })),
          ...(removedAnchor === undefined ? {} : { removedAnchor }),
          ...(reappearsAt === null ? {} : { reappearsAt }),
          returningPromotedCount: plan?.returningPromotedCount ?? 0,
          cascaded,
          directDomainLines,
          // 終わらせる年にはまだ居ないこともあるので、下位領域になるはずだった年の名前で言う。
          laterChildren: laterChildren.map((c) => ({ name: nameThen(c.featureId, c.from), yearLabel: formatTimePoint(c.from) })),
          returningLaterChildCount: plan?.returningLaterChildCount ?? 0,
        });
      };
      // 下位領域を残すか、同じ年に終わらせるかで結果が違うときは、確認で選ばせる（B730）。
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
   * 「終わったことにする」の共通の入口（素性欄のボタン・地図の右クリック・時刻レールの右クリックがすべてここを
   * 通る）。素性欄にその地物の未保存の編集があるときは、操作の前に確認ダイアログで尋ねる（B156）。
   */
  const endFeatureHere = useCallback(
    (featureId: FeatureId, atOverride?: TimePoint): void => {
      if (store.getState().refuseEditDuringLoad()) return;
      // 押した時点を閉じ込める。板で聞いているあいだに年を動かしても、押した年で終わらせる。
      const at = atOverride ?? store.getState().currentTime;
      // 影響を調べた時点の記録。確認を待つ間に記録が変わったら、調べた影響と食い違う確定を行わない
      // （範囲5止める1。B400 の文言で拒否する）。比較するのは記録の同一性だけ。年の移動・描き
      // 足し・ツールの切り替えは既存の処理で扱う。
      const pressedDomain = store.getState().domain;
      const recordsStillCurrent = (): boolean => store.getState().domain === pressedDomain;
      const onChanged = (): void => statusMessageStore.failure(DEFERRED_INTENT_CHANGED);
      // B385 所有者の決まり: 影響の確認を先に出し、決めてから破棄の確認を行う。影響の確認で
      // キャンセルすれば、作成途中の図形も入力途中の内容も消えない。
      const { name, view } = prepareEndHere(featureId, at);
      const proceed = (choice?: string): void => {
      const withChildren = endsWithChildrenOf(choice);
      // 捨てる確認を聞く前に断る（断る操作のために入力・描きかけを捨てさせない）。
      if (!recordsStillCurrent()) {
        onChanged();
        return;
      }
      // 控えは影響を承認した時点で取り直す（板の間に描き足した分も捨てる確認で聞く）。
      const before = store.getState();
      const willLoseDrawing = (live: typeof before): boolean => {
        // 追加の作成途中の状態では、監視の基準（最後に選択していた地物）へ選択が戻るだけなら、
        // 押しのけとは判定しない。基準が空なら従来どおり押しのけとみなす。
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
        // 以後の選択を見張る道具は、元の地物が残っていても下書きを手放す。
        if (displacedBySelection) return true;
        if (heldTarget === null) return false;
        return projectedHeldDrawingLoss(
          { ...live, domain: preview.finalState, activeFeature: featureId },
          heldTarget,
        );
      };
      // B433: ツール側で確認するかどうかは右の欄の入力の有無とは無関係に決める。確定できる
      // 作成途中の図形があり、この終了操作で失うときだけツールの確認を先に出す。
      const askToolFirst = readProjectDrawing(store) !== null && willLoseDrawing(before);
      // 右の欄で入力を捨てるかどうかの確認に答えた時点でも、記録を見直す。変わっていれば入力を
      // 捨てる前に断り、入力を残す。
      const validateRecords = (): boolean => {
        if (recordsStillCurrent()) return true;
        onChanged();
        return false;
      };
      const askProperty = (discardedDraft?: string): void => {
        const commit = (discard?: () => void): boolean => commitEndHere(featureId, at, name, withChildren, discardedDraft, discard);
        runEndHereGuarded(
          {
            // 一覧で別の行のメニューを開いても、入力中の内容は元の地物のままにし、終わらせる対象は
            // 変えない。入力は記録が完了したときに捨てる。長い計算を取りやめたときや断られたときに
            // 残すため（B490）。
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
      // B385: 両方に入力途中の内容があるなら、作図ツール側から確認する。「続ける」を選んだら右の
      // 欄には触れない。B423 と同じく、対象を直接扱っている場合は承認後も描きかけを確定まで残す。
      // 対象そのものを扱っていない場合（別地物・面/線の追加）に残すと、確定時に選択が移って同じ
      // 描きかけについてもう一度確認することになるため、そちらは答えた時点で捨てる。
      before.runAfterDraftSettled((discardedDraft) => {
        if (deferredIntentStillCurrent(before, store.getState(), onChanged, calendar)) askProperty(discardedDraft);
      }, true, 'action',
      activeHeldDrawingTarget(endHereDrawingTarget.current, before.activeTool)?.id === featureId);
      };
      if (view !== null) {
        // 影響の板が既に出ている間は、続きを上書きしない。
        if (pendingEndHere !== null) return;
        setPendingEndHere({ featureId, at, name, view, approve: proceed });
        return;
      }
      proceed();
    },
    [store, propertyDraftStatus, prepareEndHere, commitEndHere, pendingEndHere, statusMessageStore, calendar],
  );

  /**
   * 時刻レールの歴史の錨の右クリック「○年に終わったことにする」（B66。2026-11-03 の所有者の裁定
   * 「その錨の年で地物を終わらせる」）。素性欄のボタンと同じ `endFeatureHere` を **その錨の年**で
   * 呼ぶ。影響の表示・確定・取り消し 1 回はそちらの処理に集約する（別の経路を作らない）。
   */
  const requestRailEndAtAnchor = useCallback(
    (entry: AnchorEntry): void => {
      const featureId = store.getState().selection.activeFeature;
      if (featureId === null) return;
      endFeatureHere(featureId, endAtAnchorTime(entry));
    },
    [store, endFeatureHere],
  );
  /**
   * 同じ項目を押せない理由（押す前に灰色にする＝出す=起きる、教訓 5.6）。素性欄のボタン・地図の右クリックと同じ
   * 判定を通す（`endAtAnchorRefusal`）。
   */
  const railEndAtAnchorRefusal = useCallback(
    (entry: AnchorEntry): string | null => {
      const s = store.getState();
      const featureId = s.selection.activeFeature;
      if (featureId === null) return null;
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
