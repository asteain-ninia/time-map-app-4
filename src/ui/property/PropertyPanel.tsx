// 右サイドバーのプロパティ。選択と編集モードを購読し、何を出すかを `selection-display.ts` の
// `decideDisplay` で決める。
//
// 保存は、いつも見ている歴上点に効く。選んでいる歴史の錨の開始に効かせると、画面に「1200年」と
// 出ているのに 0 年の歴史の錨が書き換わる。上書きか、歴史の錨を作るか、保存できないかは
// {@link decideEditPlan} が決め、押す前にボタンの文と年の表示で見せる。歴史の錨を選ぶと、
// 見ている年もその開始へ動く。
//
// 下書き（名前・種別・参照名・見た目・作業メモ・存続期間）はこのパネルが 1 つだけ持ち、
// 下端に固定した［保存］1 回で全部を確定する。
//
// 未確定の変更があるときの扱い:
//
// - 捨てる前に確認する:
//   - 編集対象が変わる（別の地物・歴史の錨・年、同じ年の中で効いている歴史の錨が替わる月日、
//     選択の解除、存在しない年）。
//   - 取り消し・やり直しで、編集対象の歴史の錨が替わる。
//   - 記録を変える操作で、見ている年に地物が存在しなくなる。記録を変える前に聞く。
//   - 入力のある存続期間の歴史の錨を消す。影響の確認の後、確定の前に聞く。
//   - 名前などの入力だけがあるまま、ほかの形で歴史の錨を消す。確定の後に聞く。
//   - 「読むだけ」に切り替える、プロジェクトを開く、設定の保存で年や姿が変わる。
// - 確認せず、変えた項目だけを残す（ほかの項目は、いまの確定値に合わせる）:
//   - 確認で［元の場所に戻る］を選んだ。歴史の錨が替わっていれば、存続期間の入力は残らないことを
//     確認の文で先に言う。
//   - 編集対象は同じまま、取り消しなどで確定値が変わった。
// - 確認せず、そのまま残す:
//   - ［保存］が断られた。確認や重なりの解決をやめた。
//   - 形を確定して新しい地物の名前の入力へ進んだ。その間は隠す。
// - 確認せず作り直す: 自分の保存が成功した直後。失うものが無い。
//
// プロジェクトを開いた後は、［元の場所に戻る］を押せなくする。同じ id の地物があっても、
// 入力していた地物とは違う。

import { isPaintColor } from '../../domain/persistence/color-constraints';
import { displayedIntervals } from '../../domain/hierarchy/sole-direct-domain';
import { endHereSurvivalRefusal } from '../../domain/affiliation/interval-edit';
import { DISABLE_REASON_MESSAGE } from '../../domain/context-menu/items';
import { buildSetEndIntent, END_HERE_DISABLE_REASON } from './interval-edit';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { endTime, hasGapAfter, resolveAt, type AnchorEntry, type AnchorSeries } from '../../domain/anchor-series';
import type { TimePoint } from '../../domain/time/time-point';
import { FEATURE_KIND, MAX_DETAIL_DOCUMENT_LENGTH, type Feature } from '../../domain/feature';
import type { OriginEvent } from '../../domain/feature-origin';
import { stringTupleKey, type AnchorId, type FeatureId } from '../../domain/ids';
import type { VertexOwnerLookup } from '../../domain/selection';
import type { Calendar } from '../../domain/time/calendar';
import { compare as compareNormalizedTime } from '../../domain/time/normalized';
import { dissolvedStayIn } from '../../domain/affiliation/dissolved-direct-domain';
import { carriedAttributesOf, carryForwardTargets, nextDivergingEntry } from '../../domain/editing/carry-forward';

import { canEdit } from '../shell/permissions';
import { REVEAL_SCROLLER } from '../shell/sidebar-focus';
import type { StatusMessageStore } from '../shell/status-message';
import type { MoveTime, SessionStore } from '../state/store';
import { TIME_CHANGE_SOURCE } from '../state/store';
import { clampToRange, formatThisTime, formatTimePoint } from '../timeline/time-display';
import { useRowTimeMove } from '../timeline/useRowTimeMove';

import { DELETE_TARGET_KIND } from '../../domain/deletion';
import type { OutlineState } from '../../domain/world-ring/circling-shape';

import { existenceLabelOf, upcomingEndText } from './existence-label';
import { shownFeatureName } from './derived-values';
import { OriginRow } from './OriginRow';
import { useNamedOverlayRegistry } from '../a11y/index';

import { AnchorSection, type IntervalEditorSignal } from './AnchorSection';
import type { AnchorStartEditRequest, AnchorStartEditStore } from './anchor-start-edit';
import { BasicInfoForm } from './BasicInfoForm';
import { absenceKindOf } from './existence-status';
import { DeleteFeatureButton } from './DeleteFeatureButton';
import type { DeleteImpactView } from './delete-impact';
import { DetailDocumentSection } from './DetailDocumentSection';
import type {
  AnchorIntervalEditDispatch,
  AnchorIntervalEditIntent,
  AnchorSeriesLookup,
  CreatedAnchorSelection,
  EditDispatch,
  FeatureLookup,
  ImmediateIntervalIntent,
  PropertyEditIntent,
  PropertyEditValues,
} from './contracts';
import { buildEditIntent, isNoOpEdit, sameTextValues, valuesFromFeature } from './edit-intent';
import {
  changedIntervalFields,
  intervalDraftOf,
  intervalDraftsEqual,
  NO_INTERVAL_CHANGE,
  propertyDraftsEqual,
  propertySaveSteps,
  readIntervalDraft,
  rebasePropertyDraft,
  type IntervalDraft,
  type IntervalReading,
  type PropertyDraft,
} from './interval-draft';
import {
  decideEditPlan,
  saveEffectOf,
  EDIT_PLAN_KIND,
  EDIT_PLAN_STRINGS,
  type EditPlan,
} from './edit-plan';
import { saveFailureText } from './edit-refusal';
import { PROPERTY_STRINGS, PROPERTY_TEXT, detailDocumentTooLongMessage, featureKindJaLabel } from './messages';
import type { DeselectApproval, DraftChangeGuard, PropertyDraftStatusStore, SettingsDraftProbe } from './draft-status';
import type { OutlineEdit } from './outline-text';
import { usePanelScroll } from './usePanelScroll';
import { usePropertyReadModel } from './usePropertyReadModel';
import { usePropertySaveMessage } from './usePropertySaveMessage';
import {
  DISPLAY_KIND,
  decideDisplay,
} from './selection-display';

export interface PropertyPanelProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  readonly featureLookup: FeatureLookup;
  readonly anchorLookup: AnchorSeriesLookup;
  readonly editDispatch: EditDispatch;
  /** 存続期間の編集を記録する。省略すると、「歴史の錨」の節は読み取り専用になる。 */
  readonly anchorIntervalDispatch?: AnchorIntervalEditDispatch;
  readonly calendar: Calendar;
  /** 頂点を持つ地物を引く。省略すると、持ち主は無いとみなす。 */
  readonly ownerLookup?: VertexOwnerLookup;
  readonly onOpenDetail?: (featureId: FeatureId) => void;
  readonly onDeleteFeature?: (featureId: FeatureId) => void;
  /** 削除の影響を求める。押したときに呼ぶ。省略すると、名前だけの確認になる。 */
  readonly resolveDeleteImpact?: (featureId: FeatureId) => DeleteImpactView;
  /**
   * 上位領域の行の 3 つのボタン。押すとすぐに所属変更へ進む。3 つとも渡されているときだけ
   * 押せる。
   */
  readonly onParentPick?: (featureId: FeatureId) => void;
  readonly onParentCreate?: (featureId: FeatureId) => void;
  readonly onParentClear?: (featureId: FeatureId) => void;
  /** ［この年で終了する］。省略するとボタンを出さない。 */
  readonly onEndHere?: (featureId: FeatureId) => void;
  /**
   * ［この年に歴史の錨を作成］（Ctrl+K と同じ処理）。値を変えない保存は何もしないので、
   * 「この年から同じ姿が続く」を記録するにはこのボタンが要る。省略するとボタンを出さない。
   */
  readonly onCreateAnchorHere?: (featureId: FeatureId) => void;
  readonly createdAnchorSelection?: CreatedAnchorSelection | null;
  /** ほかの歴史の錨の項目を写す確認の画面を開く。省略するとボタンを出さない。 */
  readonly onEditAnchorItems?: (featureId: FeatureId, anchorId: AnchorId) => void;
  /**
   * 面積（km²）を id から求める。点情報・線情報と、形を求められない地物では `undefined`。
   * パネルが持つ地物は、id が同じなら編集の後も同じオブジェクトのことがあり、そこから求めると
   * 古い値になる。
   */
  readonly resolveAreaKm2?: (featureId: FeatureId) => number | undefined;
  /** 線情報の長さ（km）。線でなければ `undefined`。 */
  readonly resolveLengthKm?: (featureId: FeatureId) => number | undefined;
  /** 輪郭の種類。世界を一周する輪郭でも、地図の端まで下ろした形でもなければ `undefined`。 */
  readonly resolveOutline?: (featureId: FeatureId) => OutlineState | undefined;
  /** 分割・穴あけ・合体（結合）のつながりを引く。 */
  readonly resolveOrigins?: (featureId: FeatureId) => readonly OriginEvent[];
  /** ［反対側にする］［一周の輪郭に変換］の処理。無ければボタンを出さない。 */
  readonly onEditOutline?: (featureId: FeatureId, edit: OutlineEdit) => void;
  /** この中でダイアログが開いているかを知らせる。知らせないと、背後で Ctrl+Z や Delete が動く。 */
  readonly onModalChange?: (open: boolean) => void;
  /** 「この錨の開始年を変える」の要求（時間軸の右クリック）。 */
  readonly anchorStartEdit?: AnchorStartEditStore;
  /** 年を移す関数。省略すると、ストアの `setCurrentTime` を呼ぶ。 */
  readonly onMoveTime?: MoveTime;
  /**
   * 未確定の変更がある地物を外部へ通知する。一覧での編集が、入力途中の内容を
   * 上書きしないようにする。
   */
  readonly draftStatus?: PropertyDraftStatusStore;
  /** ステータスバー。歴史の錨の行から年を動かせなかった理由を出す。 */
  readonly statusMessages?: StatusMessageStore;
}

/** 入力途中の内容を捨てそうになったときに、覚えておくもの。 */
interface DraftOrigin {
  /** 選択を外す前に行った確認。選択も年もまだ変わっていないので、［元の場所に戻る］は閉じるだけ。 */
  readonly deselectApproval?: DeselectApproval | undefined;
  readonly featureId: FeatureId;
  /** 利用者が一覧で選んでいた歴史の錨（戻るときに選び直す。選んでいなければ null）。 */
  readonly selectedAnchorId: AnchorId | null;
  readonly time: TimePoint;
  readonly featureName: string;
  /** 地物が存在しない年で、存続期間だけを入力していたか。 */
  readonly absent: boolean;
  /** 操作を始めた時点のプロジェクトの読み込み回数。開き直すと戻り先は別のプロジェクトになる。 */
  readonly projectLoadNonce: number;
  /** 記録を変える操作の途中で止めたとき、［入力中の内容を破棄］のあとに続ける手。 */
  readonly then?: ((discard: () => void) => boolean | void) | undefined;
  /** 真なら、続きの操作が通ったときだけ入力を捨てる。断られたら残す。 */
  readonly keepDraftIfRefused?: boolean | undefined;
  /** 範囲を補正する前の確認。取りやめても入力の時点へ移動せず、いまの場所で続ける。 */
  readonly keepInPlace?: boolean | undefined;
  /** 返事の時点で確認する。偽なら入力を残し、続ける手も走らせない。 */
  readonly validateBeforeDiscard?: (() => boolean) | undefined;
  /** ［元の場所に戻る］と答えたときに走らせる手。 */
  readonly onKept?: (() => void) | undefined;
}

function propertyEditorAnchorId(
  series: AnchorSeries | null, selected: AnchorId | null, time: TimePoint, calendar: Calendar,
): AnchorId | null {
  if (series === null) return null;
  if (selected !== null && series.entries.some((entry) => entry.anchor.id === selected)) return selected;
  const resolved = resolveAt(series, time, calendar);
  return resolved.kind === 'present' ? resolved.entry.anchor.id : null;
}

/**
 * 編集対象のキー。地物・欄に出している歴史の錨・その時点の姿を決めている歴史の錨・年から作る。
 *
 * - 歴史の錨が 1 本だけの地物でも、年が違えば保存する所が変わるので、年を入れる。
 * - 一覧で選んだ歴史の錨は、時点が動いても替わらない。効いている歴史の錨も入れないと、
 *   同じ年の中で月日を動かしたときに、入力を黙って差し替えてしまう。
 * - 集約地物は、自分の歴史の錨が続いていても、下位領域が無ければ存在しない。`feature` はその
 *   時点の姿で、存在するかを見分ける。
 */
function propertyEditorKey(
  featureId: FeatureId | null, feature: Feature | null, series: AnchorSeries | null,
  selected: AnchorId | null, time: TimePoint, calendar: Calendar,
): string {
  const shown = propertyEditorAnchorId(series, selected, time, calendar);
  const inEffect = feature === null ? null : propertyEditorAnchorId(series, null, time, calendar);
  // id は任意の文字列を許すので、区切り文字でつなぐと、別の編集対象が同じキーになりうる。
  return stringTupleKey([
    featureId === null ? null : String(featureId),
    shown === null ? null : String(shown),
    inEffect === null ? null : String(inEffect),
    time.year,
  ]);
}

/** 下書きの種（作り直しの判定に使う）。 */
interface DraftSeed {
  /** 下書きを作ったときの編集対象（{@link propertyEditorKey}）。 */
  readonly key: string;
  /** 種になった値（＝そのときの確定済みの姿）。 */
  readonly baseline: PropertyDraft;
  /** 入力途中の内容を元の場所へ戻すために、覚えておくもの。 */
  readonly origin: DraftOrigin | null;
}

const EMPTY_VALUES: PropertyEditValues = {
  name: '',
  kindLabel: '',
  referenceName: '',
  detailDocument: '',
  fillColor: '',
  fillOpacity: 1,
  selectedColor: '',
  selectedOpacity: 1,
};

/** 確定済みの姿から作る下書きの初めの値。 */
function confirmedDraft(feature: Feature | null, series: AnchorSeries | null, anchorId: AnchorId | null): PropertyDraft {
  return {
    values: feature === null ? EMPTY_VALUES : valuesFromFeature(feature),
    interval: intervalDraftOf(series?.entries.find((entry) => entry.anchor.id === anchorId)),
  };
}

export function PropertyPanel<S>(props: PropertyPanelProps<S>): JSX.Element {
  const {
    store,
    featureLookup,
    anchorLookup,
    editDispatch,
    anchorIntervalDispatch,
    calendar,
    onOpenDetail,
    onDeleteFeature,
    onCreateAnchorHere,
    draftStatus,
  } = props;

  /** 地物を替えたら、スクロールを先頭へ戻すために持つ。 */
  const rootRef = useRef<HTMLDivElement | null>(null);
  /** 本文（見出しと保存の列のあいだ）。ふだんはここがスクロールする。 */
  const bodyRef = useRef<HTMLDivElement | null>(null);

  const reading = usePropertyReadModel(props);
  const {
    mode, currentTime, timelineMin, timelineMax, projectLoadNonce, domain,
    decision, targetFeatureId, feature, ownSeries, governing, displaySeries, existenceIndex,
    existence, absentState, absentName, anchorRows,
    areaKm2, lengthKm, outline, originLines, parentName, resolveParentName,
  } = reading;
  const { onEditOutline } = props;

  // 地物が替わったら捨てる。
  const [storedAnchorId, setSelectedAnchorId] = useState<AnchorId | null>(null);
  const [anchorKey, setAnchorKey] = useState<FeatureId | null>(null);
  const creation = props.createdAnchorSelection ?? null;
  const [seenCreation, setSeenCreation] = useState<CreatedAnchorSelection | null>(null);
  const storedAnchorExists = useMemo(
    () => storedAnchorId !== null && displaySeries?.entries.some((entry) => entry.anchor.id === storedAnchorId) === true,
    [displaySeries, storedAnchorId],
  );
  // 歴史の錨を作った合図があり、もっと古い歴史の錨を明示的に選んでいたときだけ、新しい歴史の錨へ
  // 選び直す。合図は 1 度だけ、対象と時点が同じで、実在する歴史の錨に使う。
  //
  // 時点を動かすだけなら、明示的な選択は残す。消えた歴史の錨の選択は忘れ、取り消しで同じ
  // id が戻っても選び直さない。
  const retainedId = anchorKey === targetFeatureId && storedAnchorExists ? storedAnchorId : null;
  const createdId = retainedId !== null && creation !== null && creation !== seenCreation &&
    creation.featureId === targetFeatureId && creation.projectLoadNonce === projectLoadNonce &&
    compareNormalizedTime(creation.at, currentTime, calendar) === 0 &&
    displaySeries?.entries.some((entry) => entry.anchor.id === creation.anchorId) === true
      ? creation.anchorId : null;
  const selectedAnchorId = createdId ?? retainedId;
  if (seenCreation !== creation) setSeenCreation(creation);
  if (anchorKey !== targetFeatureId) setAnchorKey(targetFeatureId);
  if (storedAnchorId !== selectedAnchorId) setSelectedAnchorId(selectedAnchorId);

  // 一覧で強調表示する歴史の錨。明示的に選んだもの、無ければ表示中の時点で有効なものを指す。
  // 保存対象はこれではなく、表示中の時点。
  const effectiveAnchorId = useMemo(
    () => propertyEditorAnchorId(displaySeries, selectedAnchorId, currentTime, calendar),
    [displaySeries, selectedAnchorId, currentTime, calendar],
  );

  // 行を選ぶと、見ている年をその開始へ動かす。確認で年の移動が止まったら、印も動かさない。
  // 確認は、印を移した後の姿で判定する。
  //
  // 時間軸の範囲の外の行では、年を動かさずに理由を言う。存続期間を編集できるときだけは印を移す。
  // 移さないと、範囲の外の歴史の錨の存続期間を直すことも、消すこともできない。
  const onMoveTime = props.onMoveTime;
  const moveToAnchorRow = useRowTimeMove(store, calendar, props.statusMessages, onMoveTime);
  const intervalEditableRef = useRef(false);
  const handleSelectAnchor = useCallback(
    (entry: AnchorEntry, andThen?: () => void) => {
      const mark = (): void => {
        setSelectedAnchorId(entry.anchor.id);
        andThen?.();
      };
      moveToAnchorRow(entry.start, mark, () => {
        if (intervalEditableRef.current) mark();
      }, { anchorRowAfterMove: entry.anchor.id });
    },
    [moveToAnchorRow],
  );

  // 「この錨の開始年を変える」。一覧の行を選んだときと同じ処理で編集対象にし、存続期間の欄を開く。
  // 購読は 1 回だけなので、行は要求が来たときの最新の値を読む。
  const anchorStartEdit = props.anchorStartEdit;
  const anchorRowsRef = useRef(anchorRows);
  anchorRowsRef.current = anchorRows;
  // 地物を替えた後に古い合図で節が開かないよう、どの地物への合図かも持つ。
  const [intervalEditorSignal, setIntervalEditorSignal] = useState<
    (IntervalEditorSignal & { readonly featureId: FeatureId | null }) | null
  >(null);
  // 頂点選択から年を移した結果、帯の地物を右欄で編集し直す必要がある場合の要求。
  const [pendingRailStart, setPendingRailStart] = useState<AnchorStartEditRequest | null>(null);
  const targetFeatureIdRef = useRef(targetFeatureId);
  targetFeatureIdRef.current = targetFeatureId;
  const openIntervalAtAnchor = useCallback((entry: AnchorEntry, field: IntervalEditorSignal['field'], move: boolean): void => {
    const featureId = targetFeatureIdRef.current;
    const before = store.getState().selection;
    const finish = (): void => {
      const selection = store.getState().selection;
      // 頂点だけを選んでいて、移動先の年にその頂点が無くても、存続期間を修正する対象は元の
      // 地物になる。年の移動が終わってから地物を選び直す。確認で止まった場合は、何も変更しない。
      if (featureId !== null && before.activeFeature === null && before.vertexOwner === featureId &&
          selection.activeFeature === null && selection.vertexOwner === null) {
        store.getState().setActiveFeature(featureId);
      }
      setIntervalEditorSignal((prev) => ({
        anchorId: entry.anchor.id,
        field,
        n: (prev?.n ?? 0) + 1,
        featureId,
      }));
    };
    if (move) handleSelectAnchor(entry, finish);
    else finish();
  }, [store, handleSelectAnchor]);
  useEffect(() => {
    if (anchorStartEdit === undefined) return;
    return anchorStartEdit.subscribe((request) => {
      if (request.recovery !== undefined) {
        setPendingRailStart(request);
        return;
      }
      if (targetFeatureIdRef.current !== request.featureId) return;
      const row = anchorRowsRef.current.find((r) => r.entry.anchor.id === request.anchorId);
      if (row === undefined) return;
      openIntervalAtAnchor(row.entry, 'start', true);
    });
  }, [anchorStartEdit, openIntervalAtAnchor]);

  const editPlan: EditPlan = useMemo(() => {
    // 存在しない理由（開始の前・終わった後・歴史の錨はあるのに存在しない）で、表示を分ける。
    const absence = absenceKindOf(existence);
    return decideEditPlan({
      currentTime,
      series: governing?.series ?? null,
      featurePresent: feature !== null,
      ...(absence === null ? {} : { featureAbsence: absence }),
      calendar,
      snapshotSize: governing?.effectiveSize ?? null,
      viewOnly: !canEdit(mode),
    });
  }, [currentTime, governing, feature, calendar, existence, mode]);

  const baseline = useMemo<PropertyDraft>(
    () => confirmedDraft(feature, displaySeries, effectiveAnchorId),
    [feature, displaySeries, effectiveAnchorId],
  );
  /** いま入力している場所。入力途中の内容を元の場所へ戻すために覚える。 */
  const origin = useMemo<DraftOrigin | null>(() => {
    if (targetFeatureId === null || (feature === null && baseline.interval === null)) return null;
    return {
      featureId: targetFeatureId,
      selectedAnchorId,
      time: currentTime,
      featureName: feature === null ? (absentName ?? PROPERTY_STRINGS.unnamedFeature) : shownFeatureName(feature),
      absent: feature === null,
      projectLoadNonce,
    };
  }, [targetFeatureId, feature, baseline.interval, absentName, selectedAnchorId, currentTime, projectLoadNonce]);
  const editTargetKey = useMemo(
    () => propertyEditorKey(targetFeatureId, feature, displaySeries, selectedAnchorId, currentTime, calendar),
    [targetFeatureId, feature, displaySeries, selectedAnchorId, currentTime, calendar],
  );

  // 入力を始めた場所は、最初の下書きから保持する。null のままだと、選んでから 1 度も対象が
  // 変わっていないときに、確認せずに破棄してしまう。
  const [seed, setSeed] = useState<DraftSeed>({ key: editTargetKey, baseline, origin });
  const [draft, setDraft] = useState<PropertyDraft>(baseline);
  // 入力した文字の Ctrl+Z の履歴が、どの下書き・どの時点のものか。変わったら `key` を進めて履歴を
  // 破棄する。値を元に戻しただけでは破棄しない。
  const [textHistory, setTextHistory] = useState<{ seed: DraftSeed; time: TimePoint; key: number }>(
    () => ({ seed, time: currentTime, key: 0 }),
  );
  const forgetTextHistory = useCallback(
    () => setTextHistory((previous) => ({ ...previous, key: previous.key + 1 })),
    [],
  );
  // この下書きで、自動配色を 1 度オフにしたか。下書きを破棄するときに一緒に消し、入力を引き継ぐとき
  // （`carryDraftOver`）は残す。見た目の欄に保持すると、選択を外しただけで消え、［元の場所に戻る］
  // で残した色が、次に自動配色をオフにしたときに上書きされる。
  const [autoColorWentManual, setAutoColorWentManual] = useState(false);
  const markAutoColorWentManual = useCallback(() => setAutoColorWentManual(true), []);
  const { message, setMessage, messageRef, showDeleteRefusal } = usePropertySaveMessage(projectLoadNonce);
  // 未確定の変更を捨てる前の確認。null なら出ていない。
  const [pendingDiscard, setPendingDiscard] = useState<DraftOrigin | null>(null);
  // ［元の場所に戻る］と答えた戻り先。戻った最初の描画で、入力をいまの確定値の上へ移す。
  const [resuming, setResuming] = useState<DraftOrigin | null>(null);
  // ツールの確認が開いている間は、こちらの確認を出さずに待つ。
  const draftConfirmOpen = useStore(store, (s) => s.draftConfirmOpen);
  const [waitingForTool, setWaitingForTool] = useState(false);
  /**
   * 自分が保存した直後の値。保存で歴史の錨が増えると編集対象が変わるので、覚えておかないと
   * 「入力中の内容が失われます」と聞いてしまう。
   *
   * いまの確定値と同じかどうかで見分けてはいけない。0 年で打った名前が、移った先の年の
   * 名前とたまたま同じだったとき、確認せずに捨ててしまう。
   */
  const savedRef = useRef<{ readonly seed: DraftSeed; readonly draft: PropertyDraft } | null>(null);
  // state にしない。重なりの解決の［適用］では、記録が切り替わった描画が、このフラグの描画より先に
  // 実行される。state にすると、保存した内容について「捨てますか」と確認してしまう。
  const justSaved =
    savedRef.current !== null &&
    savedRef.current.seed === seed &&
    propertyDraftsEqual(draft, savedRef.current.draft, calendar);

  const dirty = !justSaved && !propertyDraftsEqual(draft, seed.baseline, calendar);
  /** 存続期間に未確定の変更がある歴史の錨。 */
  const dirtyIntervalAnchorId =
    justSaved || intervalDraftsEqual(draft.interval, seed.baseline.interval, calendar)
      ? null
      : (draft.interval?.anchorId ?? null);
  /**
   * ［元の場所に戻る］でも残せない存続期間の欄。戻った先の歴史の錨が入力時と異なれば、変更した
   * 欄すべてが対象になる。
   */
  const lostOnReturn = useMemo(() => {
    if (pendingDiscard === null || pendingDiscard.keepInPlace) return [];
    const series = anchorLookup.anchorSeriesOf(pendingDiscard.featureId);
    const anchorId = propertyEditorAnchorId(series, pendingDiscard.selectedAnchorId, pendingDiscard.time, calendar);
    return anchorId === draft.interval?.anchorId
      ? []
      : changedIntervalFields(draft.interval, seed.baseline.interval, calendar);
  }, [pendingDiscard, anchorLookup, domain, calendar, draft.interval, seed.baseline]);
  /** 下書きを、いまの編集対象の確定済みの姿から作り直す。 */
  const startOver = (): void => {
    setSeed({ key: editTargetKey, baseline, origin });
    setDraft(baseline);
    setAutoColorWentManual(false); // 覚えも下書きと一緒に作り直す
  };
  /** 入力した項目だけを残して、下書きをいまの編集対象の確定済みの姿の上へ移す。 */
  const carryDraftOver = (): void => {
    const next: DraftSeed = { key: editTargetKey, baseline, origin };
    setSeed(next);
    setDraft(rebasePropertyDraft(draft, seed.baseline, baseline, calendar));
    // 文字の欄の確定値が変わったら、履歴を捨てる。残すと、取り消した名前が Ctrl+Z で戻る。
    if (sameTextValues(seed.baseline.values, baseline.values)) {
      setTextHistory((previous) => (previous.seed === seed ? { ...previous, seed: next } : previous));
    }
  };

  // 未確定の変更がある地物を外部へ通知する。一覧での編集は同じ保存処理を通るため、対象が変わらず
  // 確認も表示されない。通知しないと、入力が確認なしで上書きされる。
  const replacementDraft = useMemo(
    () => ({ draft, seed, autoColorWentManual }),
    [draft, seed, autoColorWentManual],
  );
  // 選択を外した確認の間は対象が空だが、入力は元の地物のものとして残っている。空のまま渡すと
  // 「入力なし」と扱われ、確認の間にウィンドウを閉じたときに、聞かずに消える。
  const draftOwnerId = pendingDiscard?.featureId ?? targetFeatureId;
  useLayoutEffect(() => {
    draftStatus?.set(dirty ? draftOwnerId : null, replacementDraft, dirtyIntervalAnchorId);
  }, [draftStatus, dirty, draftOwnerId, replacementDraft, dirtyIntervalAnchorId]);
  useLayoutEffect(() => () => { draftStatus?.set(null); }, [draftStatus]);

  // 設定を保存すると入力が失われるかを、確定前に調べる。破棄前の確認が開いている間は、その確認が
  // 先に処理されるため使われない。
  const settingsDraftProbe = useMemo<SettingsDraftProbe | null>(() => {
    if (!dirty || pendingDiscard !== null || !canEdit(mode) || targetFeatureId === null) return null;
    return {
      featureId: targetFeatureId,
      revision: replacementDraft,
      // 編集対象が替わらなければ、入力した項目は残る（`carryDraftOver`）。
      wouldLose: (feature, series, time, anchorRow) =>
        seed.key !== propertyEditorKey(targetFeatureId, feature, series, anchorRow ?? selectedAnchorId, time, calendar),
      // 種の値へ戻すだけでよい。編集対象が動いた次の描画で、下の枝が今の姿へ作り直す。
      discard: () => {
        setDraft(seed.baseline);
        setAutoColorWentManual(false);
      },
    };
  }, [dirty, mode, targetFeatureId, pendingDiscard, seed, selectedAnchorId, calendar, replacementDraft]);
  useLayoutEffect(() => {
    draftStatus?.setSettingsDraftProbe(settingsDraftProbe);
    return () => { draftStatus?.setSettingsDraftProbe(null); };
  }, [draftStatus, settingsDraftProbe]);

  // 「読むだけ」に切り替えたら下書きを破棄する。確認は切り替え前に済んでいる。残すと、編集に
  // 戻したときに古い下書きが復活する。
  const [wasEditable, setWasEditable] = useState(canEdit(mode));
  // ロックすると選択も外れ、同じ描画で「対象が変わった」にも該当する。破棄した直後は確認を
  // 表示しない。
  let discardedForLock = false;
  if (wasEditable !== canEdit(mode)) {
    setWasEditable(canEdit(mode));
    if (!canEdit(mode)) {
      discardedForLock = true;
      setPendingDiscard(null);
      startOver();
    }
  }

  const waitsForTool = pendingDiscard !== null && draftConfirmOpen;
  if (waitsForTool !== waitingForTool) {
    setWaitingForTool(waitsForTool);
    // ツールの確認の答えで、選択と年が入力したときの状態に戻っていれば、確認は要らない。
    // 残せない入力があるときと、記録を変える操作・選択を外す操作を止めているときは、場所が同じでも
    // 聞く。
    if (!discardedForLock && !draftConfirmOpen && pendingDiscard !== null &&
        pendingDiscard.then === undefined && pendingDiscard.deselectApproval === undefined &&
        pendingDiscard.projectLoadNonce === projectLoadNonce && lostOnReturn.length === 0 &&
        pendingDiscard.featureId === targetFeatureId &&
        compareNormalizedTime(pendingDiscard.time, currentTime, calendar) === 0) {
      setPendingDiscard(null);
      setIntervalEditorSignal(null);
      setResuming(pendingDiscard);
      setAnchorKey(pendingDiscard.featureId);
      setSelectedAnchorId(pendingDiscard.selectedAnchorId);
    }
  }

  let askingBeforeDiscard = pendingDiscard !== null;
  if (resuming !== null) {
    // 待機中に記録が変わると、戻った先の歴史の錨や姿が入力開始時と異なることがある。変更した
    // 項目だけを残し、編集対象を現在のものに切り替える。切り替えないと、同じ確認が再び
    // 表示されるか、入力が消える。
    setResuming(null);
    if (!discardedForLock && (feature !== null || resuming.absent) && resuming.featureId === targetFeatureId &&
        resuming.projectLoadNonce === projectLoadNonce &&
        compareNormalizedTime(resuming.time, currentTime, calendar) === 0 &&
        (seed.key !== editTargetKey || !propertyDraftsEqual(seed.baseline, baseline, calendar))) {
      carryDraftOver();
    }
  } else if (!discardedForLock && pendingDiscard === null && seed.key !== editTargetKey) {
    // 編集対象そのものが変わった（別の地物・別の錨・別の年・地物が解決できなくなった）。
    if (dirty && seed.origin !== null) {
      // 未確定の変更があれば、捨てずに確認を出す。
      setPendingDiscard(seed.origin);
      askingBeforeDiscard = true;
    } else {
      startOver();
    }
  } else if (
    !discardedForLock &&
    pendingDiscard === null &&
    (!propertyDraftsEqual(seed.baseline, baseline, calendar) ||
      (justSaved && !intervalDraftsEqual(draft.interval, baseline.interval, calendar)))
  ) {
    // 同じ編集対象のまま、取り消しなどで確定値だけが変わった。変えた項目だけを残し、ほかはいまの
    // 確定値に合わせる。合わせないと、取り消した名前が保存で復活する。
    //
    // 存続期間を保存した直後に、保存した値と違う確定値になることもある。延ばした期間の色が
    // 自動配色で変わると、元の終了年に歴史の錨ができ、編集している歴史の錨の終わりは
    // 元のままになる。このときも確定値に合わせる。
    if (dirty) carryDraftOver();
    else startOver();
  } else if (
    !discardedForLock && pendingDiscard === null && !dirty && !justSaved && origin !== null && seed.origin !== null &&
    (seed.origin.time.granularity !== origin.time.granularity ||
      compareNormalizedTime(seed.origin.time, origin.time, calendar) !== 0)
  ) {
    // 入力の無いまま、同じ編集対象の中で月日だけが動いた。［元の場所に戻る］で戻る時点を、
    // いまの時点にする。確定値は同じなので、文字の履歴は残す。
    const next: DraftSeed = { ...seed, origin };
    setSeed(next);
    setTextHistory((previous) => (previous.seed === seed ? { ...previous, seed: next } : previous));
  }

  // 歴史の錨は、その時点のすべてのデータの写しである。保存すると、より新しい歴史の錨が持つ
  // 写しにも、その項目が次に変わる所まで新しい値が反映される。どこまで反映されるかを、確定時と同じ
  // 関数で求め、ボタンを押す前に表示する。
  const carryPreview = useMemo(() => {
    const editTime = editPlan.editTime;
    if (feature === null || governing === null || editTime === null) {
      return { targets: [] as readonly AnchorEntry[], divergesAt: null as TimePoint | null };
    }
    const before = carriedAttributesOf(feature);
    // 直轄領がまとめられている年への保存は、また直轄領の記録で存在する年の手前まで
    // （`editDissolvedAt`）。
    const stopsAt = existenceIndex === null || !dirty
      ? null
      : (dissolvedStayIn(existenceIndex, feature.id, editTime)?.stopsAt ?? null);
    const entries = stopsAt === null
      ? governing.series.entries
      : governing.series.entries.filter((e) => compareNormalizedTime(e.start, stopsAt, calendar) < 0);
    return {
      targets: carryForwardTargets(
        entries,
        editTime,
        feature.id,
        before,
        draft.values,
        calendar,
      ),
      divergesAt: nextDivergingEntry(
        entries,
        editTime,
        feature.id,
        before,
        draft.values,
        calendar,
        !dirty,
      )?.start ?? stopsAt,
    };
  }, [feature, governing, editPlan.editTime, draft.values, calendar, dirty, existenceIndex]);

  // 値が同じだと保存しても何も起きないので、ボタンを押せなくし、代わりにできることを出す。
  const valuesChanged = feature !== null && !isNoOpEdit(feature, draft.values);
  const intervalReading = useMemo<IntervalReading>(
    () =>
      targetFeatureId === null
        ? NO_INTERVAL_CHANGE
        : readIntervalDraft(
            targetFeatureId,
            draft.interval,
            displaySeries?.entries.find((entry) => entry.anchor.id === effectiveAnchorId) ?? null,
            displaySeries?.entries ?? [],
            calendar,
          ),
    [targetFeatureId, draft.interval, displaySeries, effectiveAnchorId, calendar],
  );
  // 入力した年ではなく、保存した結果を表示する。連続する期間の途中の終わりを外しても、存在する
  // 期間は変わらないことがある。
  const intervalChange = useMemo(
    () => intervalReading.intents.length === 0
      ? null
      : (anchorIntervalDispatch?.describeIntervalChange?.(intervalReading.intents) ?? null),
    [intervalReading.intents, anchorIntervalDispatch],
  );
  const intervalEffect = intervalChange === null
    ? null
    : PROPERTY_STRINGS.saveIntervalEffect(
        existenceLabelOf([intervalChange.before]) ?? '', existenceLabelOf([intervalChange.after]) ?? '',
      );
  // 表示中の日に歴史の錨が無いときは、存続期間を変更してから名前などを書き込む。
  const savePlan = useMemo(() => {
    if (!valuesChanged || intervalChange === null || editPlan.kind !== EDIT_PLAN_KIND.NewAnchor) return editPlan;
    return decideEditPlan({
      currentTime, calendar, series: intervalChange.series, featurePresent: true,
      snapshotSize: governing?.effectiveSize ?? null,
      viewOnly: !canEdit(mode),
    });
  }, [valuesChanged, intervalChange, editPlan, currentTime, calendar, governing, mode]);
  const saveEffect = useMemo(
    () =>
      saveEffectOf(
        savePlan,
        carryPreview.targets.map((e) => formatTimePoint(e.start)),
        carryPreview.divergesAt === null ? null : formatTimePoint(carryPreview.divergesAt),
      ),
    [savePlan, carryPreview],
  );
  // 存続期間だけの保存は見ている年に何も書かないので、地物の存在しない年でもできる。
  const intervalOnly = intervalReading.changed && !valuesChanged;
  const savable = editPlan.savable || intervalOnly;

  // 確認が開いている間、App はアプリ全体のショートカットを止める。描き直しを増やさないよう、
  // 変わったときだけ知らせる。
  /** この中のダイアログは 2 つ以上あるので、名前ごとに数え、1 つにまとめて親へ知らせる。 */
  const propertyModals = useNamedOverlayRegistry();
  const { onModalChange } = props;
  const propertyModalOpen = propertyModals.anyOpen;
  useLayoutEffect(() => {
    onModalChange?.(propertyModalOpen);
  }, [onModalChange, propertyModalOpen]);
  useLayoutEffect(
    () => () => {
      onModalChange?.(false);
    },
    [onModalChange],
  );

  // 履歴は、下書きの対象・確定値と、文字を入力した時点に従う。破棄してよいかを確認している間は
  // 残し、移動が決まったら同じ年の中でも破棄する。未確定の変更があって同じ下書きが続く間は、
  // 時点だけが動いても破棄しない。
  const textHistoryHere = textHistory.seed === seed &&
    textHistory.time.granularity === currentTime.granularity &&
    compareNormalizedTime(textHistory.time, currentTime, calendar) === 0;
  if (!textHistoryHere && !askingBeforeDiscard) {
    if (dirty && textHistory.seed === seed) setTextHistory((previous) => ({ ...previous, time: currentTime }));
    else setTextHistory({ seed, time: currentTime, key: textHistory.key + 1 });
  }

  const patchDraft = useCallback((next: Partial<PropertyEditValues>) => {
    setDraft((prev) => ({ ...prev, values: { ...prev.values, ...next } }));
  }, []);

  const changeInterval = useCallback((interval: IntervalDraft) => {
    setDraft((prev) => ({ ...prev, interval }));
  }, []);

  const patchDetailDocument = useCallback(
    (next: string) => {
      patchDraft({ detailDocument: next });
    },
    [patchDraft],
  );

  /** 未確定の変更を捨てて、いまの編集対象から作り直す。 */
  const discardDraft = useCallback(() => {
    if (pendingDiscard?.validateBeforeDiscard?.() === false) {
      setPendingDiscard(null);
      return;
    }
    const deselect = pendingDiscard?.deselectApproval;
    if (deselect !== undefined && !deselect.proceed()) {
      setPendingDiscard(null);
      return;
    }
    const then = pendingDiscard?.then;
    setPendingDiscard(null);
    // 後続の操作が長い計算や重なりの解決で待機する場合は、確定したときに下書きを作り直す。表示中の
    // 年の編集対象が変わらない操作でも、破棄すると選択した入力を残さない。
    const discardLater = (): void => {
      savedRef.current = { seed, draft };
      setDraft((live) => (live === draft ? seed.baseline : live));
    };
    // 古くなった削除を断ったら、右サイドバーの入力もそのままにする。
    if (pendingDiscard?.keepDraftIfRefused === true && then?.(discardLater) !== true) return;
    setSeed({ key: editTargetKey, baseline, origin });
    setDraft(baseline);
    setAutoColorWentManual(false);
    // 記録を変える操作を止めていたなら、捨てた後に続ける。
    if (pendingDiscard?.keepDraftIfRefused !== true) then?.(discardLater);
  }, [editTargetKey, baseline, origin, pendingDiscard, seed, draft]);

  // 記録を変える操作を、未確定の変更があれば止めて確認する。関数は描くたびに最新のものへ
  // 替わるので、渡すのは 1 回でよい。
  //
  // 確認が開いている間に次の要求が来たら、開いている確認は替えず、要求も進めずに
  // `onKept` で知らせる。待つ間に記録が替わっていないかは、続きの側が調べる
  // （`deferred-intent.ts`）。
  const askBeforeChangeRef = useRef<DraftChangeGuard>(() => false);
  askBeforeChangeRef.current = (featureId, proceed, options) => {
    if (!dirty || featureId !== draftOwnerId || seed.origin === null) return false;
    if (pendingDiscard === null) {
      setPendingDiscard({
        ...seed.origin,
        then: proceed,
        keepDraftIfRefused: options?.keepDraftIfRefused,
        keepInPlace: options?.keepInPlace,
        validateBeforeDiscard: options?.validateBeforeDiscard,
        onKept: options?.onKept,
      });
    } else options?.onKept?.();
    return true;
  };
  useEffect(() => {
    if (draftStatus === undefined) return;
    return draftStatus.setGuard((...args) => askBeforeChangeRef.current(...args));
  }, [draftStatus]);

  const askBeforeDeselectRef = useRef<(featureId: FeatureId, approval: DeselectApproval) => boolean>(() => false);
  askBeforeDeselectRef.current = (featureId, approval) => {
    if (!dirty || featureId !== draftOwnerId || seed.origin === null) return false;
    if (pendingDiscard === null) setPendingDiscard({ ...seed.origin, deselectApproval: approval });
    return true;
  };
  useEffect(() => draftStatus?.setDeselectGuard((featureId, approval) =>
    askBeforeDeselectRef.current(featureId, approval)), [draftStatus]);

  /**
   * ［元の場所に戻る］を押せない理由。押せるなら null。入力していた地物が見ている年にもう
   * 存在しないと、戻っても確認が残るだけになる。
   */
  // 戻り先の時点を引ける関数があれば、別の時点でも判定する。無ければ同じ時点だけ。
  const returnTime = pendingDiscard?.time;
  // 不在年でも自分の錨があれば戻れるが、全期間の記録が消えた地物には戻れない。
  const absentRecordGone = pendingDiscard?.absent === true &&
    !anchorLookup.anchorSeriesOf(pendingDiscard.featureId)?.entries.length;
  const keepUnavailable =
    pendingDiscard === null || returnTime === undefined || pendingDiscard.absent
      ? false
      : featureLookup.featureAtTime !== undefined
        ? featureLookup.featureAtTime(pendingDiscard.featureId, returnTime) === null
        : feature === null &&
          pendingDiscard.featureId === targetFeatureId &&
          compareNormalizedTime(returnTime, currentTime, calendar) === 0;
  const originOutsideTimeline = returnTime !== undefined &&
    clampToRange(returnTime, timelineMin, timelineMax, calendar) !== returnTime;
  const keepInPlace = pendingDiscard?.deselectApproval !== undefined || pendingDiscard?.keepInPlace === true;
  // プロジェクトを開き直したら、同じ id の地物があっても、入力していた地物とは違う。
  const projectLoadedSinceDraft =
    pendingDiscard !== null && pendingDiscard.projectLoadNonce !== projectLoadNonce;
  const keepUnavailableReason = projectLoadedSinceDraft
    ? PROPERTY_STRINGS.draftDiscardKeepProjectLoaded
    : keepInPlace ? null : absentRecordGone
      ? PROPERTY_STRINGS.draftDiscardKeepRecordGone
      : keepUnavailable ? PROPERTY_STRINGS.draftDiscardKeepUnavailable
      : originOutsideTimeline ? PROPERTY_STRINGS.draftDiscardKeepOutsideTimeline : null;

  /** 入力を続けるために、入力していた場所へ戻る。 */
  const returnToDraftOrigin = useCallback(() => {
    const origin = pendingDiscard;
    setPendingDiscard(null);
    // 存続期間の欄を開こうとして年を移した途中なら、開くのもやめる。
    setIntervalEditorSignal(null);
    const railStart = pendingRailStart;
    setPendingRailStart(null);
    origin?.onKept?.();
    if (origin === null || origin.projectLoadNonce !== projectLoadNonce || origin.keepInPlace) return;
    setResuming(origin);
    if (returnTime === undefined || origin.deselectApproval !== undefined) return;
    (onMoveTime ?? store.getState().setCurrentTime)(returnTime, TIME_CHANGE_SOURCE.AnchorSync, () => {
      // 頂点だけを選んでいたときは、開始年の操作を始める前の選択も戻す。
      const restoredRailSelection = railStart?.featureId === origin.featureId &&
        railStart.recovery?.restore() === true;
      if (!restoredRailSelection && origin.featureId !== targetFeatureId) store.getState().setActiveFeature(origin.featureId);
      // 選んでいた歴史の錨も戻す。戻さないと、存続期間の入力の相手が替わり、残せなくなる。
      setAnchorKey(origin.featureId);
      setSelectedAnchorId(origin.selectedAnchorId);
    });
  }, [pendingDiscard, pendingRailStart, store, targetFeatureId, returnTime, projectLoadNonce, onMoveTime]);

  // 地物を求められないときも確認を出すので、答えた後の処理は ref で最新のものを指す。
  const draftConfirmAnswers = useRef({ keep: returnToDraftOrigin, drop: discardDraft });
  draftConfirmAnswers.current = { keep: returnToDraftOrigin, drop: discardDraft };
  const draftConfirmMessage = pendingDiscard === null || draftConfirmOpen ? null : [
    PROPERTY_STRINGS.draftDiscardBody(
      PROPERTY_STRINGS.draftOrigin(pendingDiscard.featureName, formatTimePoint(pendingDiscard.time)),
    ),
    ...(keepUnavailableReason === null && lostOnReturn.length > 0
      ? [PROPERTY_STRINGS.draftDiscardIntervalLost(lostOnReturn)]
      : []),
  ].join('');
  useLayoutEffect(() => {
    draftStatus?.setDiscardConfirm(draftConfirmMessage === null ? null : {
      message: draftConfirmMessage,
      keepBlockedReason: keepUnavailableReason,
      keep: () => draftConfirmAnswers.current.keep(),
      drop: () => draftConfirmAnswers.current.drop(),
    });
  }, [draftStatus, draftConfirmMessage, keepUnavailableReason]);
  useLayoutEffect(() => () => { draftStatus?.setDiscardConfirm(null); }, [draftStatus]);

  /** 右サイドバーの入力を全部、1 回の取り消し単位で確定する。 */
  const handleSave = useCallback((): void => {
    if (intervalReading.refusal !== null) {
      setMessage(intervalReading.refusal);
      return;
    }
    let attributes: PropertyEditIntent | null = null;
    if (!intervalOnly) {
      if (feature === null) {
        setMessage(`${PROPERTY_STRINGS.saveFailedPrefix}${PROPERTY_TEXT.saveFailedTargetUnresolved}`);
        return;
      }
      if (editPlan.editTime === null) {
        setMessage(
          `${PROPERTY_STRINGS.saveFailedPrefix}${editPlan.reason ?? PROPERTY_TEXT.saveFailedNotThisTime(formatThisTime(currentTime))}`,
        );
        return;
      }
      // 長すぎる作業メモはここで断る。ドメインの RangeError は、利用者に見せる断りではない。
      const memoLength = draft.values.detailDocument.length;
      if (memoLength > MAX_DETAIL_DOCUMENT_LENGTH) {
        setMessage(detailDocumentTooLongMessage(memoLength));
        return;
      }
      // 何も変わらない保存は記録しない。空の取り消しができてしまう。
      if (!valuesChanged) {
        setMessage(null);
        return;
      }
      if (draft.values.borderColor !== undefined && !isPaintColor(draft.values.borderColor)) {
        setMessage(PROPERTY_STRINGS.invalidBorderColor);
        return;
      }
      attributes = buildEditIntent(feature, editPlan.editTime, draft.values);
    }
    const committed = (): void => {
      setMessage(null);
      // 保存した値を覚え、次に編集対象が変わったときに確認を出さない。
      savedRef.current = { seed, draft };
      forgetTextHistory();
    };
    if (intervalReading.intents.length > 0 && anchorIntervalDispatch !== undefined) {
      setMessage(null);
      anchorIntervalDispatch.dispatchPropertySave(
        propertySaveSteps(intervalReading.intents, attributes, editPlan.kind === EDIT_PLAN_KIND.Overwrite),
        { onCommitted: committed, draftSettled: 'recordsDraft', onRefused: setMessage },
      );
      return;
    }
    if (attributes === null) return;
    try {
      editDispatch.dispatchEdit(attributes);
      committed();
    } catch (err) {
      setMessage(saveFailureText(err));
    }
  }, [
    feature, editPlan, draft, seed, valuesChanged, intervalOnly, intervalReading,
    editDispatch, anchorIntervalDispatch, forgetTextHistory,
  ]);

  const handleSubmitField = useCallback(
    (): void => {
      if (pendingDiscard !== null) return;
      // 保存できないときは、理由を出す。
      if (!savable) {
        setMessage(editPlan.reason ?? PROPERTY_STRINGS.saveUnavailable);
        return;
      }
      handleSave();
    },
    [handleSave, savable, editPlan.reason, pendingDiscard],
  );

  /** 影響の確認の後の、歴史の錨の削除。断られたら理由の文を `onRefused` へ渡す。 */
  const handleDeleteAnchor = useCallback(
    (intent: ImmediateIntervalIntent, onRefused: (message: string) => void): void => {
      anchorIntervalDispatch?.dispatchAnchorInterval(intent, { onRefused });
    },
    [anchorIntervalDispatch],
  );

  // 終了年を変えずに、下位領域も終了するかを選ぶ操作。確認の画面は［保存］と同じ。
  const chooseEndChildren = useMemo((): (() => void) | undefined => {
    const entries = ownSeries?.entries ?? [];
    const i = entries.findIndex((entry) => entry.anchor.id === effectiveAnchorId);
    const entry = entries[i];
    if (anchorIntervalDispatch === undefined || targetFeatureId === null || entry === undefined || entry.end === null) return undefined;
    if (i < entries.length - 1 && !hasGapAfter(entries, i, calendar)) return undefined;
    if (!entry.anchor.snapshot.features.some((f) => f.id === targetFeatureId && f.kind === FEATURE_KIND.Aggregate)) return undefined;
    const intent = buildSetEndIntent(targetFeatureId, entry.anchor.id, endTime(entry.end));
    return () => {
      setMessage(null);
      anchorIntervalDispatch.dispatchPropertySave([intent], { onRefused: setMessage });
    };
  }, [anchorIntervalDispatch, ownSeries, effectiveAnchorId, targetFeatureId, calendar]);

  const editingAllowed = canEdit(mode);
  const editable = decision.editable && editingAllowed;

  // 存続期間は、自身の系列があるときだけ編集できる。確認が出ている間、この欄は前の対象の入力を
  // 保持したままなので、現在の対象へ書き込まないように止める。
  const intervalEditable =
    anchorIntervalDispatch !== undefined &&
    editable &&
    ownSeries !== null &&
    pendingDiscard === null;
  intervalEditableRef.current = intervalEditable;

  // 合図は 1 回だけ使う。確認が出ている間は欄が無いので、答えるまで待つ。欄を開く effect は子の
  // 側にあり、ここより先に動く。合図を残すと、欄が作り直されたときに、押していないのに開いて
  // フォーカスが移る。
  const awaitingDiscardAnswer = pendingDiscard !== null;
  useEffect(() => {
    if (pendingRailStart === null) return;
    const { featureId, anchorId, at, recovery } = pendingRailStart;
    if (recovery === undefined || projectLoadNonce !== recovery.origin.projectLoadNonce ||
        compareNormalizedTime(currentTime, at, calendar) !== 0) {
      setPendingRailStart(null);
      return;
    }
    // 確認の間は移動前の入力を残し、選択を上書きしない。取りやめでは要求そのものを捨てる。
    if (awaitingDiscardAnswer || dirty) return;
    setPendingRailStart(null);
    if (!anchorLookup.anchorSeriesOf(featureId)?.entries.some((entry) => entry.anchor.id === anchorId) ||
        !recovery.select()) return;
    setAnchorKey(featureId);
    setSelectedAnchorId(anchorId);
    setIntervalEditorSignal((prev) => ({ anchorId, field: 'start', n: (prev?.n ?? 0) + 1, featureId }));
  }, [pendingRailStart, projectLoadNonce, currentTime, calendar, awaitingDiscardAnswer, dirty, anchorLookup]);
  useEffect(() => {
    if (intervalEditorSignal !== null && !awaitingDiscardAnswer) setIntervalEditorSignal(null);
  }, [intervalEditorSignal, awaitingDiscardAnswer]);

  /** 存続期間の 1 行。途中に存在しない期間があれば、それも出す。 */
  const existenceLabel = useMemo<string | undefined>(() => {
    if (displaySeries === null || targetFeatureId === null || existenceIndex === null) return undefined;
    return existenceLabelOf(displayedIntervals(existenceIndex, targetFeatureId));
  }, [displaySeries, targetFeatureId, existenceIndex]);

  /** 3 つとも渡されているときだけつなぐ。1 つでも欠けると、押せるのに動かないボタンができる。 */
  const onParentPick = props.onParentPick;
  const onParentCreate = props.onParentCreate;
  const onParentClear = props.onParentClear;
  const parentActions = useMemo(() => {
    if (
      targetFeatureId === null ||
      onParentPick === undefined ||
      onParentCreate === undefined ||
      onParentClear === undefined
    ) {
      return null;
    }
    const id = targetFeatureId;
    return {
      onParentPick: () => onParentPick(id),
      onParentCreate: () => onParentCreate(id),
      onParentClear: () => onParentClear(id),
    };
  }, [targetFeatureId, onParentPick, onParentCreate, onParentClear]);

  /** 押す前にどの年で終わるかが分かるよう、見ている年を文に入れる。 */
  const onEndHere = props.onEndHere;
  const endHereAction = useMemo(() => {
    if (targetFeatureId === null || onEndHere === undefined) return null;
    const id = targetFeatureId;
    // 現在の期間に終了年があれば、それを表示する。系列の中から終了年を持つ歴史の錨を
    // 探してはいけない。終了した後に再び現れた地物でも「終わっています」と表示されてしまう。
    // 終了年が無くても、下位領域が無くなって存在しなくなるなら、その理由を表示する。
    const endStateText = upcomingEndText(existence);
    const refusal = ownSeries === null
      ? null
      : endHereSurvivalRefusal(ownSeries, id, currentTime, calendar, () => anchorLookup.existenceIndex());
    return {
      onEndHere: () => onEndHere(id),
      endHereDisabledReason: refusal === null ? undefined : DISABLE_REASON_MESSAGE[END_HERE_DISABLE_REASON[refusal]],
      endHereLabel: PROPERTY_STRINGS.endHereLabel(formatTimePoint(currentTime)),
      endHereHint: PROPERTY_STRINGS.endHereHint(formatThisTime(currentTime)),
      ...(endStateText === null ? {} : { endStateText }),
    };
  }, [targetFeatureId, onEndHere, currentTime, existence, ownSeries, calendar, anchorLookup, domain]);

  /**
   * ［存続期間を編集］で、終了年を持つ歴史の錨の欄を開く。その歴史の錨を選んでいなければ、一覧の
   * 行を選んだときと同じく、印と表示中の年を移してから開く。下位領域が無くなって終わる年は、
   * 歴史の錨の終了年ではないので、対象にしない。
   */
  const endingEntry = useMemo<AnchorEntry | null>(() => {
    if (existence.kind !== 'present' || existence.endsAt === null || existence.endCause !== null) return null;
    const endsAt = existence.endsAt;
    return anchorRows.find((r) => r.entry.end !== null && compareNormalizedTime(r.entry.end, endsAt, calendar) === 0)?.entry ?? null;
  }, [existence, anchorRows, calendar]);
  const editEndYear = useCallback((): void => {
    if (endingEntry === null) return;
    openIntervalAtAnchor(endingEntry, 'end', endingEntry.anchor.id !== effectiveAnchorId);
  }, [endingEntry, effectiveAnchorId, openIntervalAtAnchor]);

  /** 影響の一覧を押した瞬間に解く（全錨の走査なので、開いている間は再計算しない）。 */
  const resolveDeleteImpactPort = props.resolveDeleteImpact;
  const resolveDeleteImpactRef = useCallback(
    (featureId: FeatureId): DeleteImpactView => {
      if (resolveDeleteImpactPort === undefined) {
        throw new Error(PROPERTY_TEXT.deleteImpactPortMissing);
      }
      return resolveDeleteImpactPort(featureId);
    },
    [resolveDeleteImpactPort],
  );

  // 地物を替えたら、スクロールを先頭へ戻す。戻さないと、名前の欄が画面の外にある状態で始まる。
  // どの要素がスクロールするかはウィンドウの高さで変わるので、本文から外へたどって探す
  // （`usePanelScroll`）。
  useEffect(() => {
    if (targetFeatureId === null) return;
    let el: HTMLElement | null = bodyRef.current ?? rootRef.current;
    while (el !== null) {
      if (el.scrollTop > 0 && el.scrollHeight > el.clientHeight) {
        el.scrollTop = 0;
        return;
      }
      el = el.parentElement;
    }
  }, [targetFeatureId]);

  /**
   * フォーカスを一覧へ戻す。一覧は別のコンポーネントなので、`role="tree"` の要素を探す。
   * 無ければ何もしない。
   */
  const focusLedger = useCallback((): void => {
    if (typeof document === 'undefined') return;
    const list = document.querySelector('[data-testid="ledger-scroller"]');
    if (list instanceof HTMLElement) list.focus();
  }, []);

  const absent = feature === null && absentName !== null && absentState !== null;
  usePanelScroll(
    rootRef,
    bodyRef,
    `${feature !== null ? 'present' : absent ? 'absent' : 'none'} ${String(intervalEditable)}`,
  );

  // 歴史の錨の一覧は、存在しない年の案内にも表示する。空の歴史の錨や、下位領域の無い集約地物の
  // 歴史の錨を選ぶと、存在しない年へ移動する。表示しないと、その歴史の錨を修正することも
  // 削除することもできない。
  const anchorSection =
    displaySeries !== null && targetFeatureId !== null ? (
      <AnchorSection
        // 地物が替わったら作り直し、畳み方などを初めに戻す。
        key={targetFeatureId}
        rows={anchorRows}
        featureIdForDiff={targetFeatureId}
        currentTime={currentTime}
        calendar={calendar}
        selectedAnchorId={effectiveAnchorId}
        onSelectAnchor={handleSelectAnchor}
        {...(intervalEditable && draft.interval !== null
          ? {
              intervalEditing: {
                featureId: targetFeatureId,
                draft: draft.interval,
                reading: intervalReading,
                onDraftChange: changeInterval,
                onDeleteAnchor: handleDeleteAnchor,
                onDeleteRefusal: showDeleteRefusal,
                ...(chooseEndChildren === undefined ? {} : { onChooseEndChildren: chooseEndChildren }),
                ...(props.onEditAnchorItems ? { onEditItems: props.onEditAnchorItems } : {}),
                // 開始・終了の確定値が変わったら、この欄の履歴だけを捨てる。残すと、取り消した年が
                // Ctrl+Z で戻る。
                textHistoryKey: `${textHistory.key} ${JSON.stringify(seed.baseline.interval)}`,
              },
            }
          : {})}
        {...(anchorIntervalDispatch?.describeAnchorDelete
          ? {
              describeAnchorDelete: (intent: AnchorIntervalEditIntent, deletedStart: TimePoint) =>
                anchorIntervalDispatch.describeAnchorDelete?.(intent, deletedStart) ?? {
                  cascaded: [],
                  outcome: null,
                },
            }
          : {})}
        onModalChange={propertyModals.channel('anchor-delete-impact')}
        resolveParentName={resolveParentName}
        openIntervalEditor={
          intervalEditorSignal !== null && !awaitingDiscardAnswer && intervalEditorSignal.featureId === targetFeatureId
            ? intervalEditorSignal
            : null
        }
      />
    ) : null;

  // 保存の列。常に表示されるよう、右サイドバーの下端に固定する。存在しない年でも、存続期間は
  // 編集できるため表示する。
  const saveBar = (
    <div className="property-panel__save-bar" data-testid="property-save-bar">
      {message !== null && (
        <div className="basic-info__message" role="alert" data-testid="save-message" ref={messageRef}>
          <span>{message}</span>
          <button
            type="button"
            aria-label={PROPERTY_STRINGS.dismissMessage}
            onClick={() => setMessage(null)}
          >
            ×
          </button>
        </div>
      )}
      {feature !== null && editPlan.reason !== null && !intervalOnly && (
        <p
          className="property-panel__save-reason"
          data-testid="save-disabled-reason"
          title={editPlan.reason}
        >
          {editPlan.reason}
        </p>
      )}
      {/* 押すまでは一覧も時間軸も元のままなので、存続期間がどう変わるかをここで言う。 */}
      {intervalEffect !== null && (
        <p className="property-panel__save-effect" data-testid="save-effect-interval">
          {intervalEffect}
        </p>
      )}

      {/* 保存した姿がいつまで続くかを、押す前に見せる。 */}
      {saveEffect.effectRange !== null && !intervalOnly && (
        <p className="property-panel__save-effect" data-testid="save-effect-range">
          {saveEffect.effectRange}
        </p>
      )}
      {/* 値が変わっていなければ保存は押せないので、代わりにできることを文で出す。 */}
      {editable && editPlan.savable && !valuesChanged && !intervalReading.changed && (
        <p
          className="property-panel__save-note"
          data-testid="save-no-change-note"
          title={
            editPlan.kind === EDIT_PLAN_KIND.NewAnchor
              ? EDIT_PLAN_STRINGS.noChangeNoteWithCreateAnchor(formatTimePoint(currentTime), formatThisTime(currentTime))
              : EDIT_PLAN_STRINGS.noChangeNote
          }
        >
          {editPlan.kind === EDIT_PLAN_KIND.NewAnchor
            ? EDIT_PLAN_STRINGS.noChangeNoteCreatable
            : EDIT_PLAN_STRINGS.noChangeNote}
        </p>
      )}
      {/* ［この年に歴史の錨を作成］。見ている時点に歴史の錨が無いときだけ出す。 */}
      {editable &&
        feature !== null &&
        onCreateAnchorHere !== undefined &&
        editPlan.kind === EDIT_PLAN_KIND.NewAnchor && (
          <button
            type="button"
            className="property-panel__create-anchor"
            data-testid="create-anchor-here"
            onClick={() => onCreateAnchorHere(feature.id)}
          >
            {EDIT_PLAN_STRINGS.createAnchorHereLabel(formatTimePoint(currentTime))}
          </button>
        )}
      {editable && (
        <div className="property-panel__save-row">
          <button
            type="button"
            className="basic-info__save"
            data-testid="save-button"
            disabled={!savable || pendingDiscard !== null || (!valuesChanged && !intervalReading.changed)}
            onClick={handleSave}
          >
            {intervalOnly ? EDIT_PLAN_STRINGS.saveLabelPlain : saveEffect.saveLabel}
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div className="property-panel" data-testid="property-panel" ref={rootRef}>
      {feature === null && absentName !== null && absentState !== null ? (
        // 地物が存在しない年でも選択は残し、存在しない理由を表示する。「見つかりません」と出すと、
        // 「この年で終了する」が失敗したように読める。
        <>
          <div className="property-panel__main" {...REVEAL_SCROLLER}>
            <div className="property-panel__absent" data-testid="property-absent">
              <div className="property-panel__head" data-testid="property-panel-head">
                <div className="property-panel__title">
                  <span className="property-panel__name" data-testid="property-title-name" title={absentName}>
                    {absentName}
                  </span>
                </div>
              </div>
            </div>
            {/* 存在する年と同じ位置に置く。存在しない年へ移っても一覧が作り直されず、フォーカスと
               開いた欄が残る。 */}
            <div className="property-panel__body" data-testid="property-panel-body" ref={bodyRef} {...REVEAL_SCROLLER}>
              {/* プロパティが出ない理由を先に言う。どの年にも存在しない地物には、「存在する年へ
                 移ると」とは言わない。 */}
              {existence.kind !== 'never' && (
                <p className="property-panel__guidance" data-testid="property-absent-year">
                  {PROPERTY_STRINGS.absentAtYear(formatTimePoint(currentTime))}
                </p>
              )}
              <p className="property-panel__guidance" data-testid="end-here-state">
                {absentState}
              </p>
              {/* 結合で終わった地物が、どの地物になったかを、ここでも読めるようにする。 */}
              <OriginRow lines={originLines} />
              {anchorSection}
            </div>
          </div>
          {intervalEditable && saveBar}
        </>
      ) : feature === null ? (
        <GuidanceMessage decision={decision} />
      ) : (
        <>
          <div className="property-panel__main" {...REVEAL_SCROLLER}>
            {/* 見出しと年の表示。スクロールしても消えない。ウィンドウが低くて本文が
               1 行も残らないときだけ、本文と一緒にスクロールする（`usePanelScroll`）。 */}
            <div className="property-panel__head" data-testid="property-panel-head">
              <div className="property-panel__title">
                <span className="property-panel__name" data-testid="property-title-name" title={shownFeatureName(feature)}>
                  {shownFeatureName(feature)}
                </span>
                <span className="property-panel__kind" data-testid="property-title-kind">
                  {featureKindJaLabel(feature.kind)}
                </span>
              </div>
              <div
                className="property-panel__badge"
                data-testid="edit-time-badge"
                data-plan={savePlan.kind}
              >
                <span className="property-panel__badge-time" data-testid="edit-time-badge-time">
                  {savePlan.badgeTime}
                </span>
                <span className="property-panel__badge-sep" aria-hidden="true">
                  {EDIT_PLAN_STRINGS.badgeSeparator}
                </span>
                <span
                  className="property-panel__badge-note"
                  data-testid="edit-time-badge-note"
                  title={savePlan.badgeNote}
                >
                  {savePlan.badgeNote}
                </span>
              </div>
            </div>

            {/* スクロールするのはここだけ。見出しと保存の列は、本文に重ねずに上下へ並べる。
               sticky で重ねると、保存の列が高い年に、名前の欄が下に隠れて押せなくなる。 */}
            <div className="property-panel__body" data-testid="property-panel-body" ref={bodyRef} {...REVEAL_SCROLLER}>
              <div className="property-panel__actions">
                <button
                  type="button"
                  data-testid="open-detail-button"
                  onClick={() => onOpenDetail?.(feature.id)}
                >
                  {PROPERTY_STRINGS.openDetailButton}
                </button>
              </div>

              <BasicInfoForm
                feature={feature}
                editable={editable}
                values={draft.values}
                onChange={patchDraft}
                onSubmit={handleSubmitField}
                pristine={!dirty}
                textHistoryKey={textHistory.key}
                onEscape={focusLedger}
                autoColorWentManual={autoColorWentManual}
                onAutoColorWentManual={markAutoColorWentManual}
                {...(areaKm2 !== undefined ? { areaKm2 } : {})}
                {...(lengthKm !== undefined ? { lengthKm } : {})}
                outline={outline}
                onEditOutline={onEditOutline && ((edit) => onEditOutline(feature.id, edit))}
                {...(parentName !== undefined ? { parentName } : {})}
                {...(existenceLabel !== undefined ? { existenceLabel } : {})}
                originLines={originLines}
                {...(parentActions === null ? {} : parentActions)}
                {...(endHereAction === null ? {} : endHereAction)}
                {...(endingEntry === null || ownSeries === null || anchorIntervalDispatch === undefined
                  ? {} : { onEditEndYear: editEndYear, editEndYearDisabled: !intervalEditable })}
              />

              {anchorSection}

              <DetailDocumentSection
                // ここで作り直すのは表示の状態だけ。下書きはパネルが持つ。
                key={`${String(targetFeatureId ?? 'none')}-${String(effectiveAnchorId ?? '')}`}
                feature={feature}
                editable={editable}
                draft={draft.values.detailDocument}
                onDraftChange={patchDetailDocument}
                textHistoryKey={textHistory.key}
              />

              {/* 全部の年からの削除は、畳んだ節の中に置く。目立つ所には［この年で終了する］を
                 置く。 */}
              {onDeleteFeature !== undefined && (
                <details className="property-panel__danger" data-testid="danger-zone">
                  <summary data-testid="danger-zone-summary">
                    {PROPERTY_STRINGS.dangerZoneTitle}
                  </summary>
                  <DeleteFeatureButton
                    target={{ kind: DELETE_TARGET_KIND.ActiveFeature, featureId: feature.id }}
                    onConfirm={onDeleteFeature}
                    refuseOpen={() => store.getState().refuseEditDuringLoad()}
                    editable={editable && pendingDiscard === null}
                    featureName={shownFeatureName(feature)}
                    {...(props.resolveDeleteImpact === undefined
                      ? {}
                      : { resolveImpact: () => resolveDeleteImpactRef(feature.id) })}
                    onModalChange={propertyModals.channel('delete-impact')}
                  />
                </details>
              )}
            </div>
          </div>

          {saveBar}
        </>
      )}
    </div>
  );
}

/** プロパティを出せないときの案内。 */
function GuidanceMessage(props: {
  readonly decision: ReturnType<typeof decideDisplay>;
}): JSX.Element {
  const { decision } = props;
  const message =
    decision.kind === DISPLAY_KIND.Empty ||
    decision.kind === DISPLAY_KIND.Multiple ||
    decision.kind === DISPLAY_KIND.Unknown
      ? decision.message
      : PROPERTY_STRINGS.featureMissing;
  return (
    <p className="property-panel__guidance" data-testid="property-guidance">
      {message}
    </p>
  );
}
