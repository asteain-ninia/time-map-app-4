import { deferredIntentStillCurrent } from './deferred-intent';
// 右サイドバーの中身（地物一覧とプロパティ）を、ストアにつないで作る。
//
// どちらも、地図と同じ記録を、見ている年で読む。一覧で行を選ぶと `store.setActiveFeature` を
// 通るので、プロパティの欄も同じ地物になる。

import { useCallback, useMemo } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { AnchorSeries } from '../../domain/anchor-series';
import { type Feature } from '../../domain/feature';
import { createGeoParams } from '../../domain/geo/geo-params';
import type { AnchorId, FeatureId } from '../../domain/ids';
import { originEventsOf } from '../../domain/feature-origin';
import { endingChildrenIntervals, existenceIntervals } from '../../domain/hierarchy/existence';
import type { DomainProject } from '../../domain/persistence/index';
import type { VertexOwnerLookup } from '../../domain/selection';
import type { Calendar } from '../../domain/time/calendar';
import { isWithin } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';

import { featureByIdAt, liveExistenceIndex } from '../live-lookup';
import { AddDraftForm } from '../add/AddPropertyForm';
import type { AddDraftStore } from '../add/add-draft-store';
import { FeatureLedger, type LedgerQuickEdit } from '../discovery/FeatureLedger';
import type { LedgerDraftStatusStore } from '../discovery/ledger-draft-status';
import type { LedgerCommandStore } from '../discovery/ledger-commands';
import type { LedgerFilterFocusStore } from '../discovery/ledger-focus';
import { propertyOwnerLookup } from '../property/live-selection-target';
import { featureAreaKm2At, featureLengthKmAt, featureOutlineAt } from '../property/derived-values';
import type { OutlineEdit } from '../property/outline-text';
import type { CreatedAnchorSelection } from '../property/contracts';
import type { MoveTime, SessionStore } from '../state/store';
import {
  PropertyPanel,
  PROPERTY_STRINGS,
  buildEditIntent,
  decideEditPlan,
  isNoOpEdit,
  valuesFromFeature,
  type AnchorStartEditStore,
  PropertyDraftStatusStore,
  type AnchorSeriesLookup,
  type EditDispatch,
  type AnchorIntervalEditDispatch,
  type FeatureLookup,
  type GoverningAnchorSeries,
  type DeleteImpactView,
} from '../property/index';
import { EditRefusedError, saveFailureText } from '../property/edit-refusal';

import { resolveGoverningSeries } from '../time/governing-series';
import { formatThisTime } from '../timeline/time-display';

import type { OptionBarAction } from './option-bar';
import { DEFERRED_INTENT_CHANGED, SIDEBAR_CONTENT_STRINGS } from './strings';
import type { SidebarProps } from './Sidebar';
import type { SidebarFocusStore } from './sidebar-focus';
import type { StatusMessageStore } from './status-message';

/** 見ている年の地物を id で探す関数。呼ばれるたびに、いまの記録から読む。 */
function featureLookupOf(
  getRoot: () => DomainProject,
  getTime: () => TimePoint,
): FeatureLookup {
  return {
    featureAt(featureId: FeatureId): Feature | null {
      return featureByIdAt(getRoot(), getTime(), featureId) ?? null;
    },
    featureAtTime(featureId: FeatureId, time: TimePoint): Feature | null {
      return featureByIdAt(getRoot(), time, featureId) ?? null;
    },
  };
}

/** 地物の歴史の錨をすべて返す関数。 */
function anchorLookupOf(getRoot: () => DomainProject, calendar: Calendar): AnchorSeriesLookup {
  return {
    anchorSeriesOf(featureId: FeatureId): AnchorSeries | null {
      const history = getRoot().histories.find((h) => h.featureId === featureId);
      return history?.series ?? null;
    },
    /**
     * その地物の歴史の錨と、その時刻の歴史の錨の大きさ。時間軸と同じ
     * `ui/time/governing-series.ts` で求める。
     */
    governingSeriesOf(featureId: FeatureId, at: TimePoint): GoverningAnchorSeries | null {
      return resolveGoverningSeries(getRoot(), featureId, at, calendar);
    },
    // 見出しと「続く」の行が引く、存在する区間の索引（記録 1 式ごとに 1 回作る）。
    existenceIndex: () => liveExistenceIndex(getRoot(), calendar),
  };
}

export interface SidebarContentDeps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  readonly getRoot: () => DomainProject;
  readonly getTime: () => TimePoint;
  readonly calendar: Calendar;
  /** 名前などの編集を記録する口。省略すると、保存したときに断りを出す。 */
  readonly editDispatch?: EditDispatch;
  /** 存続期間の編集を記録する口。省略すると、存続期間の欄を出さない。 */
  readonly anchorIntervalDispatch?: AnchorIntervalEditDispatch;
  readonly onOpenDetail?: (featureId: FeatureId) => void;
  /** 「地物を削除」を確定した。 */
  readonly onDeleteFeature?: (featureId: FeatureId) => void;
  /** 「この年に歴史の錨を作成」。Ctrl+K と同じ処理につなぐ。 */
  readonly onCreateAnchorHere?: (featureId: FeatureId) => void;
  readonly createdAnchorSelection?: CreatedAnchorSelection | null;
  /** 歴史の錨にほかの錨の項目を写す確認の画面を開く口。 */
  readonly onEditAnchorItems?: (featureId: FeatureId, anchorId: AnchorId) => void;
  /** 面の輪郭を変える口（［反対側にする］［一周の輪郭に変換］）。 */
  readonly onEditOutline?: (featureId: FeatureId, edit: OutlineEdit) => void;
  /** 右サイドバーから、所属変更を始める・この年で終了する・すべての年から削除する、の口。 */
  readonly onParentPick?: (featureId: FeatureId) => void;
  readonly onParentCreate?: (featureId: FeatureId) => void;
  readonly onParentClear?: (featureId: FeatureId) => void;
  readonly onEndHere?: (featureId: FeatureId) => void;
  readonly resolveDeleteImpact?: (featureId: FeatureId) => DeleteImpactView;
  /** 右サイドバーの中でダイアログが開いているかを知らせる。 */
  readonly onPropertyModalChange?: (open: boolean) => void;
  /** 年を移る。右サイドバーと地物一覧が使う。 */
  readonly onMoveTime?: MoveTime;
  /** 時間軸の右クリック「この錨の開始年を変える」の要求。 */
  readonly anchorStartEdit?: AnchorStartEditStore;
  /** 右サイドバーの未確定の変更。記録を変える操作が確認を出せるように、ホストが持って渡す。 */
  readonly draftStatus?: PropertyDraftStatusStore;
  /**
   * 一覧で選んだ地物に、視点を合わせる。行を選んだ後（通史では年も合わせた後）に呼ぶ。
   * 地図をクリックして選んだときは、呼ばない。
   */
  readonly onFocusFeatureCamera?: (featureId: FeatureId) => void;
  /**
   * 追加ツールが、形を確定した後の入力を頼む口。入力待ちの間は、プロパティの代わりに、
   * 新しい地物の入力欄を出す。
   */
  readonly addDraft?: AddDraftStore;
  /** 右サイドバーの、どの区画を見せるかの口。そのまま {@link SidebarProps} へ渡す。 */
  readonly focusStore?: SidebarFocusStore;
  /** 一覧での編集が断られたとき、理由をオプションバーとステータスバーに出す口。 */
  readonly onRefusal?: (
    message: string | null,
    actions?: readonly OptionBarAction[],
  ) => void;
  /**
   * うまくいったことを、ステータスバーに出す口。出さないと、やり直して通った後も、
   * 前の断りが残る。
   */
  readonly onResult?: (message: string) => void;
  /** 一覧の絞り込み欄に、フォーカスを入れる口（Ctrl+F）。 */
  readonly filterFocus?: LedgerFilterFocusStore;
  /** 一覧への指図（F2）の口。合成ルートが `CommandRegistry` に繋ぐ。 */
  readonly ledgerCommands?: LedgerCommandStore;
  /** 一覧の行の右クリック。地図と同じメニューを出す。 */
  readonly onRowContextMenu?: (
    featureId: FeatureId,
    clientX: number,
    clientY: number,
  ) => void;
  /** 一覧で入力途中の変更を、捨てる前の確認に加える口。 */
  readonly ledgerDraftStatus?: LedgerDraftStatusStore;
  /** ステータスバー。一覧と右サイドバーの行から年を動かせなかった理由を、時間軸の断りと同じ場所へ出す。 */
  readonly statusMessages?: StatusMessageStore;
}

/** 右サイドバーに渡す中身を組み立てる。 */
export function buildSidebarContent<S>(deps: SidebarContentDeps<S>): SidebarProps {
  const {
    store,
    getRoot,
    getTime,
    calendar,
    editDispatch,
    anchorIntervalDispatch,
    onOpenDetail,
    onDeleteFeature,
    onCreateAnchorHere,
    createdAnchorSelection,
    onEditAnchorItems,
    onEditOutline,
    onParentPick,
    onParentCreate,
    onParentClear,
    onEndHere,
    resolveDeleteImpact,
    onPropertyModalChange,
    onMoveTime,
    anchorStartEdit,
    draftStatus: hostDraftStatus,
    onFocusFeatureCamera,
    addDraft,
    focusStore,
    onRefusal,
    onResult,
    filterFocus,
    ledgerCommands,
    onRowContextMenu,
    ledgerDraftStatus,
    statusMessages,
  } = deps;

  // 右サイドバーに未確定の変更がある地物を、一覧へ知らせる。
  const draftStatus = hostDraftStatus ?? new PropertyDraftStatusStore();

  const dispatch: EditDispatch = editDispatch ?? {
    // 記録する口が渡されていないときは、保存したことにせず、断りを出す。
    dispatchEdit() {
      throw new EditRefusedError(PROPERTY_STRINGS.editNotWired);
    },
  };

  const featureLookup = featureLookupOf(getRoot, getTime);
  const anchorLookup = anchorLookupOf(getRoot, calendar);

  /** 一覧での名前・種別の編集。プロパティの保存と同じ処理を通す。断られたら、理由の文を返す。 */
  const quickEdit: LedgerQuickEdit = (featureId, patch) => {
    // 同じ地物を右サイドバーで入力途中なら、書き込まずに理由を返す。書き込むと、入力途中の変更が
    // 消える。
    if (draftStatus.get() === featureId) {
      return PROPERTY_STRINGS.quickEditDraftPending;
    }
    const root = getRoot();
    const time = getTime();
    const feature = featureByIdAt(root, time, featureId);
    if (feature === undefined) return SIDEBAR_CONTENT_STRINGS.quickEditNoTarget(formatThisTime(time));
    const governing = anchorLookup.governingSeriesOf?.(featureId, time) ?? null;
    const plan = decideEditPlan({
      currentTime: time,
      series: governing?.series ?? null,
      featurePresent: true,
      calendar,
      snapshotSize: governing?.effectiveSize ?? null,
    });
    if (plan.editTime === null) {
      return plan.reason ?? SIDEBAR_CONTENT_STRINGS.quickEditNotSavable(formatThisTime(time));
    }
    const values = { ...valuesFromFeature(feature), ...patch };
    // 値が同じなら dispatch しない（幽霊の取り消しを作らない）。
    if (isNoOpEdit(feature, values)) return null;
    try {
      dispatch.dispatchEdit(buildEditIntent(feature, plan.editTime, values));
      return null;
    } catch (err) {
      return saveFailureText(err);
    }
  };

  const propertyPanel = (
    <PropertyPanelHost<S>
      store={store}
      getRoot={getRoot}
      getTime={getTime}
      featureLookup={featureLookup}
      anchorLookup={anchorLookup}
      editDispatch={dispatch}
      calendar={calendar}
      {...(anchorIntervalDispatch ? { anchorIntervalDispatch } : {})}
      {...(onOpenDetail ? { onOpenDetail } : {})}
      {...(onDeleteFeature ? { onDeleteFeature } : {})}
      {...(onCreateAnchorHere ? { onCreateAnchorHere } : {})}
      {...(createdAnchorSelection ? { createdAnchorSelection } : {})}
      {...(onEditAnchorItems ? { onEditAnchorItems } : {})}
      {...(onEditOutline ? { onEditOutline } : {})}
      {...(onParentPick ? { onParentPick } : {})}
      {...(onParentCreate ? { onParentCreate } : {})}
      {...(onParentClear ? { onParentClear } : {})}
      {...(onEndHere ? { onEndHere } : {})}
      {...(resolveDeleteImpact ? { resolveDeleteImpact } : {})}
      {...(onPropertyModalChange ? { onPropertyModalChange } : {})}
      {...(onMoveTime ? { onMoveTime } : {})}
      {...(anchorStartEdit ? { anchorStartEdit } : {})}
      {...(statusMessages ? { statusMessages } : {})}
      draftStatus={draftStatus}
    />
  );

  return {
    listContent: (
      <FeatureLedger<S>
        store={store}
        getRoot={getRoot}
        getTime={getTime}
        askBeforeRowSelect={(featureId, proceed, validate) => {
          const dirtyFeature = draftStatus.get();
          if (dirtyFeature === null || dirtyFeature === featureId) return false;
          const before = store.getState();
          let sameTurn = true;
          let stopped = true;
          // ツールで続けるなら、右サイドバーの未確定の変更には触らない。
          before.runAfterDraftSettled(() => {
            if (sameTurn) {
              stopped = draftStatus.askBeforeChange(dirtyFeature, proceed, { validateBeforeDiscard: validate });
              return;
            }
            if (!deferredIntentStillCurrent(before, store.getState(),
              () => onRefusal?.(DEFERRED_INTENT_CHANGED), calendar)) return;
            if (!draftStatus.askBeforeChange(dirtyFeature, proceed, { validateBeforeDiscard: validate })) proceed();
          }, true, 'select');
          sameTurn = false;
          return stopped;
        }}
        {...(onFocusFeatureCamera ? { onFocusFeatureCamera } : {})}
        {...(onMoveTime ? { onMoveTime } : {})}
        {...(quickEdit !== undefined ? { onQuickEdit: quickEdit } : {})}
        {...(onRefusal ? { onRefusal } : {})}
        {...(onResult ? { onResult } : {})}
        {...(filterFocus ? { filterFocus } : {})}
        {...(ledgerCommands ? { commands: ledgerCommands } : {})}
        {...(ledgerDraftStatus ? { draftStatus: ledgerDraftStatus } : {})}
        {...(statusMessages ? { statusMessages } : {})}
        {...(onRowContextMenu ? { onRowContextMenu } : {})}
      />
    ),
    // ふだんは選んでいる地物のプロパティを、形を確定した直後は新しい地物の入力欄を出す。
    propertiesContent:
      addDraft === undefined ? (
        propertyPanel
      ) : (
        <AddDraftForm
          store={addDraft}
          autoColorDefault={() => store.getState().projectSettings.newAreaAutoColorDefault}
          parentEndAt={(featureId, at) => {
            // 表示用の終了年ではなく、いま存在している期間の終わり。
            const index = liveExistenceIndex(getRoot(), calendar);
            const end = existenceIntervals(index, featureId)
              .find((interval) => isWithin(at, interval.start, interval.end, calendar))?.end ?? null;
            return end === null ? null : {
              at: end,
              withChildren: endingChildrenIntervals(index, featureId).some((iv) => isWithin(end, iv.start, iv.end, calendar)),
            };
          }}
          hasUnsavedInput={() => draftStatus.get() !== null}
        >
          {propertyPanel}
        </AddDraftForm>
      ),
    ...(focusStore !== undefined ? { focusStore } : {}),
  };
}

/**
 * プロパティの欄を、ストアにつなぐ。
 *
 * 面積と長さは、記録か設定が変わったときだけ計算し直す。求める関数の参照が変わらなければ、
 * 欄は前の値を使う。赤道の長さと扁平率は、ストアの `projectSettings` にだけある。
 */
function PropertyPanelHost<S>(props: {
  readonly store: StoreApi<SessionStore<S>>;
  readonly getRoot: () => DomainProject;
  readonly getTime: () => TimePoint;
  readonly featureLookup: FeatureLookup;
  readonly anchorLookup: AnchorSeriesLookup;
  readonly editDispatch: EditDispatch;
  readonly calendar: Calendar;
  readonly anchorIntervalDispatch?: AnchorIntervalEditDispatch;
  readonly onOpenDetail?: (featureId: FeatureId) => void;
  readonly onDeleteFeature?: (featureId: FeatureId) => void;
  readonly onCreateAnchorHere?: (featureId: FeatureId) => void;
  readonly createdAnchorSelection?: CreatedAnchorSelection | null;
  /** 歴史の錨にほかの錨の項目を写す確認の画面を開く口。 */
  readonly onEditAnchorItems?: (featureId: FeatureId, anchorId: AnchorId) => void;
  /** 面の輪郭を変える口（［反対側にする］［一周の輪郭に変換］）。 */
  readonly onEditOutline?: (featureId: FeatureId, edit: OutlineEdit) => void;
  /** 右サイドバーから、所属変更を始める・この年で終了する・すべての年から削除する、の口。 */
  readonly onParentPick?: (featureId: FeatureId) => void;
  readonly onParentCreate?: (featureId: FeatureId) => void;
  readonly onParentClear?: (featureId: FeatureId) => void;
  readonly onEndHere?: (featureId: FeatureId) => void;
  readonly resolveDeleteImpact?: (featureId: FeatureId) => DeleteImpactView;
  /** 右サイドバーの中でダイアログが開いているかを知らせる。 */
  readonly onPropertyModalChange?: (open: boolean) => void;
  readonly onMoveTime?: MoveTime;
  readonly anchorStartEdit?: AnchorStartEditStore;
  readonly draftStatus?: PropertyDraftStatusStore;
  readonly statusMessages?: StatusMessageStore;
}): JSX.Element {
  const { store, getRoot, getTime, calendar } = props;
  // 面積が変わる材料を購読する。
  const equatorLengthKm = useStore(store, (s) => s.projectSettings.equatorLengthKm);
  const flattening = useStore(store, (s) => s.projectSettings.flattening);
  const domain = useStore(store, (s) => s.domain);
  const currentTime = useStore(store, (s) => s.currentTime);
  // 表示の深さが変わると、頂点を持つ地物が変わる。
  const displayControl = useStore(store, (s) => s.displayControl);
  // 絞り込みでも変わる。隠れた地物の代わりに、見えている地物を返す。
  const filter = useStore(store, (s) => s.filter);

  // 選んだ頂点を持つ地物を調べる関数。頂点だけを選んだときも、その地物のプロパティを出せる。
  //
  // 当たり判定と描画が使うのと同じ `vertexOwnersUnderFilter` を使うので、クリックで選べた頂点は、
  // 必ず見つかる。記録・年・深さ・絞り込みが変わったときだけ、作り直す。
  const ownerLookup = useMemo<VertexOwnerLookup>(
    () =>
      propertyOwnerLookup(getRoot(), getTime(), displayControl, filter),
    [getRoot, getTime, domain, currentTime, displayControl, filter],
  );

  // 地物の面積（km²。FR-20・FR-35）。末端地物は自分の形、集約地物は下位領域を合わせた形で、
  // 地図の描画と同じ `resolveDrawnArea` から求める。点情報・線情報と、形を求められない地物は
  // `undefined` を返し、行を出さない。
  const resolveAreaKm2 = useCallback((featureId: FeatureId): number | undefined => {
    return featureAreaKm2At(getRoot(), getTime(), featureId, createGeoParams(equatorLengthKm, flattening));
    // 面積が変わる材料。`domain` と `currentTime` は、作り直すきっかけにだけ使う。中では、
    // いまの値を `getRoot` と `getTime` で読む。
  }, [getRoot, getTime, equatorLengthKm, flattening, domain, currentTime]);

  /**
   * 線情報の長さ（km。FR-19）。面情報・点情報と、形を求められない線情報は `undefined` を返し、
   * 行を出さない。作り直すきっかけは、面積と同じ。
   */
  const resolveLengthKm = useCallback(
    (featureId: FeatureId) =>
      featureLengthKmAt(getRoot(), getTime(), featureId, createGeoParams(equatorLengthKm, flattening)),
    [getRoot, getTime, equatorLengthKm, flattening, domain, currentTime],
  );

  /** 面の輪郭の種類。下位領域を持つ面では、地図に出るのは下位領域の形なので、出さない。 */
  const resolveOutline = useCallback(
    (featureId: FeatureId) => featureOutlineAt(getRoot(), getTime(), featureId, calendar),
    [getRoot, getTime, calendar, domain, currentTime],
  );

  // 記録を再取得するのは確定した記録が変わったときだけ（年を動かしても、読む文は変わらない）。
  const resolveOrigins = useCallback(
    (featureId: FeatureId) => originEventsOf(getRoot(), featureId, calendar),
    [getRoot, calendar, domain],
  );

  return (
    <PropertyPanel<S>
      store={props.store}
      featureLookup={props.featureLookup}
      anchorLookup={props.anchorLookup}
      editDispatch={props.editDispatch}
      calendar={props.calendar}
      ownerLookup={ownerLookup}
      resolveAreaKm2={resolveAreaKm2}
      resolveLengthKm={resolveLengthKm}
      resolveOutline={resolveOutline}
      resolveOrigins={resolveOrigins}
      {...(props.anchorIntervalDispatch ? { anchorIntervalDispatch: props.anchorIntervalDispatch } : {})}
      {...(props.onOpenDetail ? { onOpenDetail: props.onOpenDetail } : {})}
      {...(props.onDeleteFeature ? { onDeleteFeature: props.onDeleteFeature } : {})}
      {...(props.onCreateAnchorHere ? { onCreateAnchorHere: props.onCreateAnchorHere } : {})}
      {...(props.createdAnchorSelection ? { createdAnchorSelection: props.createdAnchorSelection } : {})}
      {...(props.onEditAnchorItems ? { onEditAnchorItems: props.onEditAnchorItems } : {})}
      {...(props.onEditOutline ? { onEditOutline: props.onEditOutline } : {})}
      {...(props.onParentPick ? { onParentPick: props.onParentPick } : {})}
      {...(props.onParentCreate ? { onParentCreate: props.onParentCreate } : {})}
      {...(props.onParentClear ? { onParentClear: props.onParentClear } : {})}
      {...(props.onEndHere ? { onEndHere: props.onEndHere } : {})}
      {...(props.resolveDeleteImpact ? { resolveDeleteImpact: props.resolveDeleteImpact } : {})}
      {...(props.onPropertyModalChange
        ? { onModalChange: props.onPropertyModalChange }
        : {})}
      {...(props.onMoveTime ? { onMoveTime: props.onMoveTime } : {})}
      {...(props.anchorStartEdit ? { anchorStartEdit: props.anchorStartEdit } : {})}
      {...(props.draftStatus ? { draftStatus: props.draftStatus } : {})}
      {...(props.statusMessages ? { statusMessages: props.statusMessages } : {})}
    />
  );
}

