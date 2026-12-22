// 「この年に終わったことにする」と、時刻レールの右クリック（歴史の錨の開始年を変える・錨を消す・この錨で終わらせる）を
// 確定へ結ぶ hook。確認の板を開いている間の状態も持つ。組み立て（App.tsx）が 1 か所で呼ぶ。

import {
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import { idToString, type FeatureId } from '../../domain/ids';
import { featureDisplayName } from '../../domain/feature';
import type { TimePoint } from '../../domain/time/time-point';
import {
  endHereTargetOf,
  cascadedDoneStatus,
  buildEndHereIntent,
  PROPERTY_STRINGS,
  AnchorStartEditStore,
  type AnchorDeleteDescription,
  buildDeleteAnchorIntent,
  type EndHereImpactView,
  buildEndHereImpactView,
} from './index';
import { planEnding } from '../../domain/affiliation/interval-edit';
import { featureDisplayNameIn } from '../../domain/editing/containing-history';
import { featureByIdAt } from '../live-lookup';
import { cascadedImpactsOf, type HostAnchorIntervalDispatch } from './usePropertyEditing';
import { formatTimePoint } from '../timeline/time-display';
import { PROPERTY_TEXT } from './messages';
import type { AnchorEntry } from '../../domain/anchor-series';
import { runEndHereGuarded } from './end-here-guard';
import { activeHeldDrawingTarget, planDrawingApproval, selectionDisplacesDrawing } from '../shell/draft-selection';
import { readAddDrawingSelectionBaseline, readProjectDrawing } from '../shell/project-drawing';
import { isAddTool } from '../shell/tools';
import { previewAnchorIntervalForRoot } from '../consistency-interval-binding';
import { projectedHeldDrawingLoss } from '../useToolHost';
import { DEFERRED_INTENT_CHANGED } from '../shell/strings';
import { deferredIntentStillCurrent } from '../shell/deferred-intent';
import { endAtAnchorTime, endAtAnchorRefusal } from '../timeline/end-at-anchor';
import { RAIL_STRINGS } from '../timeline/rail-strings';
import { CONTEXT_MENU_ITEM_MESSAGES } from '../../domain/context-menu/item-messages';
import { createSessionStore } from '../state/store';
import type { DomainRoot } from '../consistency-context';
import type { Calendar } from '../../domain/time/calendar';
import type { StatusMessage, StatusMessageStore } from '../shell/status-message';
import type { PropertyDraftStatusStore } from './draft-status';
import type { ToolId } from '../state/session';

/** {@link useEndHere} が組み立て（App.tsx）から受け取るもの。 */
export interface EndHereDeps {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
  readonly calendar: Calendar;
  readonly statusMessageStore: StatusMessageStore;
  readonly anchorIntervalDispatchRef: MutableRefObject<HostAnchorIntervalDispatch | null>;
  readonly endHereResultRef: MutableRefObject<StatusMessage | null>;
  readonly focusPropertyTab: () => void;
  readonly propertyDraftStatus: PropertyDraftStatusStore;
  readonly endHereDrawingTarget: MutableRefObject<{ readonly tool: ToolId; readonly id: FeatureId } | null>;
}

export interface EndHereHost {
  readonly commitEndHere: (featureId: FeatureId, at: TimePoint, name: string, discardedDraft?: string) => void;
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
    /** 影響を承認した後の続き（道具・右の欄の捨てる確認→確定。B385）。 */
    readonly approve: () => void;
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
  endHereResultRef,
  focusPropertyTab,
  propertyDraftStatus,
  endHereDrawingTarget,
}: EndHereDeps): EndHereHost {
  /**
   * 「この年に終わったことにする」（設計書 §A.3 の削除の入口 A / 増分 7 の中身 5）。
   *
   * **削除ではない。** いま見ている年に効いている錨の存続期間へ終了を打つ（U09 の
   * `setEnd`）。取り消しは Ctrl+Z 1 手で、既存の存続期間コマンド 1 本を通す
   * （2 つ目の経路を作らない＝教訓 5.30）。
   *
   * ここは終わりを打つ本体（板を通った後も、板を出さない地物も、ここ 1 本を通る）。
   * `at` は **押した瞬間の年**（板が出ているあいだに年が動くことは無いが、控えた値で打つ）。
   */
  const commitEndHere = useCallback(
    (featureId: FeatureId, at: TimePoint, name: string, discardedDraft?: string): void => {
      const s = store.getState();
      // いまの年に効いている、この地物自身の錨。押す前の板（`planEnding`）と同じ `resolveAt` で引く
      // （教訓 §5.44）。下位領域も自分の歴史の錨を持つ（開くときに揃える。B58）ので、終わりはこの地物の
      // 錨にだけ打ち、上位領域の錨は書き換えない。効いている錨が無ければ、まだ始まっていない・もう存在しない、
      // のどちらかを言う（B142 で直した。以前は空の名前で「親の「」が持っている」と、事実と違う理由を言っていた）。
      const target = endHereTargetOf(s.domain, featureId, at, calendar);
      if (target.kind === 'refused') {
        statusMessageStore.failure(target.message);
        return;
      }
      const entry = target.entry;
      // **黙らない**（手直し 3 回目 / 締め D）: 後ろの続いていた記録が一緒に終わる・下位領域を
      // 全て失った集約地物が一緒に終わるときは、状態行でもそう言う。確定と同じ 1 本で数える。
      const plan = planEnding(s.domain.histories, featureId, at, calendar);
      // 名前の無い地物は空でなく id で呼ぶ（仮決定 74）。その年に居ない地物は
      // いま見ている年でなく記録から名前を引く（featureDisplayNameIn の決まり）。
      const nameAnyYear = (id: FeatureId, when: TimePoint): string =>
        featureDisplayNameIn(s.domain.histories, id, when, calendar) ?? idToString(id);
      const laterNames = (plan?.laterAffiliations ?? []).map((a) => nameAnyYear(a.parentId, a.from));
      // 一緒に終わった集約地物（終わる年・記録ごと無くなるか・再び現れる年）は、押す前のダイアログと同じ材料から
      // 言う（バグ狩り hunt6 の F4 の審査）。
      const cascadedText = cascadedDoneStatus(cascadedImpactsOf(s.domain, plan?.cascaded ?? [], calendar), calendar);
      try {
        // その年から先の、途切れずに続いている記録をまとめて終わらせる（手直し 3 回目 2）。
        const committed = anchorIntervalDispatchRef.current?.dispatchAnchorInterval(
          buildEndHereIntent(featureId, entry.anchor.id, at),
        );
        // 板で止まった（B131。終わらせるだけでは重なりは増えないので、普通は起きない）。板の確定が文を出す。
        if (committed === false) return;
        // **終わらせても選択は保つ**（司令塔の決定 (12)）。確定後の選択の洗い直しは
        // 「その年に居ない地物」を外すので、押した瞬間に素性欄もレーンも空になり、
        // **終端が見えないまま**になっていた。ここで選び直せば、レーンに終端の印が
        // 立っているのが読める（読むだけでも選べる＝増分 2 の裁定と同じ立場）。
        store.getState().setActiveFeature(featureId);
        const trimmed = plan?.trimmedLaterRecords ?? 0;
        statusMessageStore.success(
          PROPERTY_STRINGS.endHereDone(name, formatTimePoint(at)) +
            (trimmed > 0 ? PROPERTY_STRINGS.endHereDoneTrimmed(trimmed) : '') +
            (laterNames.length > 0 ? PROPERTY_STRINGS.endHereDoneLaterAffiliation(laterNames.join(PROPERTY_TEXT.nameSeparator)) : '') +
            cascadedText,
        );
        if (discardedDraft !== undefined && discardedDraft !== '') statusMessageStore.noticeAfter(discardedDraft);
        // 同じ対象の終了でも、確定後の描画で道具が面を手放すことがある。
        endHereResultRef.current = statusMessageStore.get();
      } catch (e) {
        statusMessageStore.failure(e instanceof Error ? e.message : String(e));
      }
    },
    [store, calendar, statusMessageStore],
  );

  /**
   * **集約地物を終わらせる前の影響の板**（司令塔の決定 (2)）。素性欄のボタンと右クリックの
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
      // 確定が必ず断る歴史の錨（`describeAnchorDelete` の注記）は、板を開かずに断りの文を言う（素性欄の歴史の錨の表と同じ答え）。
      if (description.refusal !== undefined) {
        statusMessageStore.failure(description.refusal);
        return;
      }
      setPendingRailAnchorDelete({ featureId, entry, description });
    },
    [store, statusMessageStore],
  );

  const [pendingEndHere, setPendingEndHere] = useState<EndHereHost['pendingEndHere']>(null);

  // 押した時点で影響を数え、板が要るならその材料を返す（B385: 板を先に出し、
  // 捨てる確認は承認の後）。板が要らなければ view は null。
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
      // **子が居るときだけ板を出す**（決定 (2) / 実装係 2 の判断。進捗 増分7.md §12.6）。
      // 数え上げは確定（`createAnchorIntervalCommandForRoot`）と同じ `editFeatureInterval`
      // を空打ちする `planEnding`（直接の子だけ）を通し
      // （教訓 5.26 / 5.29: 予告と確定で別の数え方を作らない）、そのうち **この年にこの地物の
      // 下位領域である**子だけを「この年から最上位になります」と言う（`planEnding` の `promoted`。
      // B288）―― それより前に離れた子・後の年に加わる子は、この年の画面上の姿が変わらない。
      // 子が 1 件も居なければ、起きることは「この地物が終わる」だけで、
      // それはボタンの文がそのまま言っている（Ctrl+Z 1 回で戻る）ので、板は出さない。
      //
      // **下位領域を全て失う集約地物が一緒に終わるときも板を出す**（手直し 3 回目 / 締め D）。
      // 末端を終わらせるだけでも、別の地物（親）が変わるなら押す前に見せる。
      const plan = planEnding(s.domain.histories, featureId, at, calendar);
      const promoted = plan?.promoted ?? [];
      const cascaded = cascadedImpactsOf(s.domain, plan?.cascaded ?? [], calendar);
      // 切り詰める後ろの記録の中の、別の上位領域への所属（4 回目 #2）。その上位領域の下位領域が
      // 変わるので、押す前の板を出す（締め D）。
      const laterAffiliations = (plan?.laterAffiliations ?? []).map((a) => {
        const parent = featureByIdAt(s.domain, a.from, a.parentId);
        return {
          name:
            parent !== undefined
              ? featureDisplayName(parent)
              : (featureDisplayNameIn(s.domain.histories, a.parentId, a.from, calendar) ?? idToString(a.parentId)),
          yearLabel: formatTimePoint(a.from),
        };
      });
      if (promoted.length === 0 && cascaded.length === 0 && laterAffiliations.length === 0) {
        return { name, view: null };
      }
      const promotedNames = promoted.map((id) => {
        const feature = featureByIdAt(s.domain, at, id);
        return feature !== undefined ? featureDisplayName(feature) : idToString(id);
      });
      return {
        name,
        view: buildEndHereImpactView({
          targetName: name,
          // 錨の時点で終わらせるときは月日まで言う（年だけの時点なら「1200年」のまま）。
          yearLabel: formatTimePoint(at),
          promotedCount: promoted.length,
          promotedNames,
          ...(plan?.reappearsAt == null
            ? {}
            : { reappearsLabel: formatTimePoint(plan.reappearsAt) }),
          returningPromotedCount: plan?.returningPromotedCount ?? 0,
          trimmedCount: plan?.trimmedLaterRecords ?? 0,
          cascaded,
          laterAffiliations,
        }),
      };
    },
    [store, calendar],
  );

  /**
   * 「終わったことにする」の入口（素性欄のボタン・地図の右クリック・時刻レールの右クリックが全部ここを通る）。
   * 素性欄がその地物の打ちかけを抱えているときは、操作の前に打ちかけの板で聞く（B156）。
   */
  const endFeatureHere = useCallback(
    (featureId: FeatureId, atOverride?: TimePoint): void => {
      if (store.getState().refuseEditDuringLoad()) return;
      // 押した時点を閉じ込める。板で聞いているあいだに年を動かしても、押した年で終わらせる。
      const at = atOverride ?? store.getState().currentTime;
      // 影響を数えた時点の記録。確認を待つ間に記録が変わったら、数えた影響と
      // 食い違う確定をしない（範囲5止める1。B400文で断る）。比べるのは記録の
      // 同一性だけ: 年の移動・描き足し・道具の持ち替えは既存の流れが受け止める。
      const pressedDomain = store.getState().domain;
      const recordsStillCurrent = (): boolean => store.getState().domain === pressedDomain;
      const onChanged = (): void => statusMessageStore.failure(DEFERRED_INTENT_CHANGED);
      // B385 所有者の決まり: 影響の確認を先に出し、決めてから捨てる確認を聞く。
      // 影響でやめれば、描きかけも打ちかけも何も消えない。
      const { name, view } = prepareEndHere(featureId, at);
      const proceed = (): void => {
      // 捨てる確認を聞く前に断る（断る操作のために入力・描きかけを捨てさせない）。
      if (!recordsStillCurrent()) {
        onChanged();
        return;
      }
      // 控えは影響を承認した時点で取り直す（板の間に描き足した分も捨てる確認で聞く）。
      const before = store.getState();
      const owner = propertyDraftStatus.get();
      const willLoseDrawing = (live: typeof before): boolean => {
        // B424 の残り: 追加の描きかけでは、見張りの基準（最後に選んでいた地物）へ選択が
        // 戻るだけなら押しのけと読まない。基準が空なら従来どおり押しのけになる。
        const displacedBySelection = selectionDisplacesDrawing(
          live.activeFeature,
          featureId,
          isAddTool(live.activeTool) ? readAddDrawingSelectionBaseline(store) : undefined,
        );
        const heldTarget = activeHeldDrawingTarget(endHereDrawingTarget.current, live.activeTool);
        if (heldTarget === null && !(displacedBySelection && isAddTool(live.activeTool))) return false;
        const target = endHereTargetOf(live.domain, featureId, at, calendar);
        if (target.kind === 'refused') return false;
        const preview = previewAnchorIntervalForRoot(live.domain, buildEndHereIntent(featureId, target.entry.anchor.id, at));
        if (!preview.ok) return false;
        // 以後の選択を見張る道具は、元の地物が残っていても下書きを手放す。
        if (displacedBySelection) return true;
        if (heldTarget === null) return false;
        return projectedHeldDrawingLoss(
          { ...live, domain: preview.finalState, activeFeature: featureId },
          heldTarget,
        );
      };
      // B433: 道具に聞くかは右の欄の入力の有無と無関係に決める。判定は削除と共通の
      // planDrawingApproval 1 本で、確定できる描きかけがありこの終了で失うときだけ
      // 道具の確認を先に出す。B430の残り: 確認を待つ間に描き足した・描き直した、
      // 承認のない描きかけをこの終了で失うなら、答えの時点で断って全部残す
      // （頼んだ時点の掴み方によらない）。
      const plan = planDrawingApproval({
        targetHeldAtStart:
          activeHeldDrawingTarget(endHereDrawingTarget.current, before.activeTool)?.id === featureId,
        drawingAtStart: readProjectDrawing(store),
        wouldLoseAtStart: willLoseDrawing(before),
        readDrawing: () => readProjectDrawing(store),
        wouldLoseNow: () => willLoseDrawing(store.getState()),
        onChanged,
      });
      // 右の欄の捨てる確認の答えの時点でも記録を見直す。変わっていれば入力を
      // 捨てる前に断り、入力を残す（validateBeforeDiscard の既存の守りに乗る）。
      const validateDrawing = (): boolean => {
        if (!recordsStillCurrent()) {
          onChanged();
          return false;
        }
        return plan.validate();
      };
      const askProperty = (discardedDraft?: string): void => {
        // 確定直前の最後の関門（捨てる確認が無い形・相乗りした形もここを通る）。
        const commitIfCurrent = (): void => {
          if (!recordsStillCurrent()) {
            onChanged();
            return;
          }
          commitEndHere(featureId, at, name, discardedDraft);
        };
        runEndHereGuarded(
          {
            // 一覧で別の行のメニューを開いても、入力を持つのは元の地物。終わらせる対象は変えない。
            askBeforeChange: (id, proceed) => {
              const draftOwner = propertyDraftStatus.get() ?? id;
              // 届け方は削除と同じ2本立て。対象を掴んでいた形は、右の欄の入力を捨てる前に
              // 手の中で見直し、先に開いている確認へは相乗りしない。対象そのものを掴んでいなかった形は
              // 答えの最初の照合で見直し、相乗りできる（落ちると先の操作も走らない）。
              if (plan.placement === 'in-hand') {
                return propertyDraftStatus.askBeforeChange(draftOwner, () => {
                  if (!validateDrawing()) return false;
                  proceed();
                  return true;
                }, onChanged, undefined,
                () => statusMessageStore.failure(PROPERTY_STRINGS.draftDiscardConfirmAlreadyOpen));
              }
              return propertyDraftStatus.askBeforeChange(draftOwner, proceed, undefined, validateDrawing);
            },
            existsAt: (id, t) => featureByIdAt(store.getState().domain, t, id) !== undefined,
            run: commitIfCurrent,
            // 記録が変わって対象が消えた形は、消えた理由でなく B400文で言う。
            refuse: (t) => {
              if (!recordsStillCurrent()) {
                onChanged();
                return;
              }
              statusMessageStore.failure(PROPERTY_STRINGS.endHereGoneWhileAsking(formatTimePoint(t)));
            },
          },
          featureId,
          at,
          commitIfCurrent,
        );
      };
      if (!plan.askToolFirst) {
        askProperty();
        return;
      }
      // B385: 両方に打ちかけがあるなら道具から聞く。「続ける」なら右の欄には触れない。
      // B423 と同じく、対象を掴んでいる形では承認後も描きかけを確定まで残し、同一性を控えて
      // 描き足しを見分ける。対象そのものを掴んでいない形（別地物・面/線の追加）で残すと、確定で選択が移って同じ描きかけを
      // もう一度聞くので、そちらは答えた時点で捨てる（描き直しは同一性で見分ける）。
      before.runAfterDraftSettled((discardedDraft) => {
        plan.noteApproved();
        const live = store.getState();
        if (!deferredIntentStillCurrent(before, live, { kind: 'edit', calendar, onChanged })) return;
        if (propertyDraftStatus.get() !== owner) {
          onChanged();
          return;
        }
        askProperty(discardedDraft);
      }, true, 'action', plan.keepDrawingAfterApproval);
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
   * 時刻レールの錨の右クリック「○年に終わったことにする」（B66。2026-11-03 の所有者の裁定
   * 「その錨の年で地物を終わらせる」）。素性欄のボタンと同じ `endFeatureHere` を **その錨の年**で
   * 呼ぶ ―― 影響の板・確定・取り消し 1 回はそちらの 1 本が持つ（2 つ目の経路を作らない）。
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
   * 同じ項目を押せない理由（押す前に灰色にする＝出す=起きる、教訓 5.6）。**確定と同じ判定**
   * を通す: その年に地物が存在しないは、確定が使う `endHereTargetOf` で、その年で終わらせると何も残らない
   * （錨の年に現れたばかり）は、確定が使う `planEnding` の空打ちが null を返すことで読む（`endAtAnchorRefusal`）。
   */
  const railEndAtAnchorRefusal = useCallback(
    (entry: AnchorEntry): string | null => {
      const s = store.getState();
      const featureId = s.selection.activeFeature;
      if (featureId === null) return null;
      const refusal = endAtAnchorRefusal(s.domain, featureId, entry, calendar);
      if (refusal === null) return null;
      if (refusal === 'absent') return RAIL_STRINGS.menuReasonEndAtAbsent;
      if (refusal === 'no-surviving-period') return CONTEXT_MENU_ITEM_MESSAGES.disabledEndHereNoSurvivingPeriod;
      return RAIL_STRINGS.menuReasonEndAtRunStart;
    },
    [store, calendar],
  );
  return {
    commitEndHere,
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
