// UI layer (U32 / property panel): the sidebar property panel (FR-83 / FR-84 /
// FR-97 / FR-99前段 / FR-60 / FR-57).
//
// The main panel. It SUBSCRIBES to the session store (U16) for the raw selection
// (active feature id + the vertex set + its owner lookup) and the edit mode, then
// runs the SINGLE display judgment (selection-display.decideDisplay) over the raw
// IDs (教訓 5.10).
//
// **編集時刻は常に現在時刻である**（増分 2 の中核。設計書 §D.3 / 裁定 §N-2 の (A)）。
// 以前は「選択中の錨の開始時刻」に保存が効いていたので、画面の真ん中に「1200年」と
// 出ていても保存すると **0 年の錨が黙って書き換わり**、「1500 年から国名が変わった」を
// 記録する手段が画面に 1 つも無かった（現状分析 C2(a)、FR-57 must と FR-84 should の
// 衝突）。いまは:
//   - 保存の行き先（上書きか、新しい錨か、押せないか）を {@link decideEditPlan} が決め、
//     **押す前に**編集時刻バッジと保存ボタンの文言で見せる。
//   - 渡す時刻は、年ちょうどなら年だけ、月日があればその時点のまま（`editTimeOf`）。
//   - 判定に使う系列は `governingSeriesOf` で引く（その地物の自分の系列と、その年の錨の規模。
//     記録の置き場は下位領域も自分の系列だけ＝技術方針 §6.15。設計書 §C.6 / §N-15）。
//
// 下書き（名前・種別ラベル・参照名・見た目・作業メモ・存続期間）は **このパネルが 1 つだけ持つ**。保存列は
// 素性欄の下端に固定してあり（設計書 §C.6 / C7）、1 回の押下で全部が確定する
// （N-46: 「押さないと保存されない」場所が 2 つあった状態を 1 つに揃えた）。
//
// 錨を選ぶと現在時刻がその錨の開始時刻へ同期する（FR-84 前半は維持）。これは今までと
// 同じ単一経路 setCurrentTime を通る（教訓 5.6 / 5.15）。
//
// **打ちかけの下書きを、どの経路でどう扱うか**（K-5「一時状態は全経路で捨てる」。
// 増分 2 の手直し A4 / GPT#2。捨てるのは全経路で同じ、聞くかどうかだけが経路ごとに違う）:
//
//   | 経路                                        | 下書き           | 確認 |
//   | ------------------------------------------- | ---------------- | ---- |
//   | 編集対象が変わる（別の地物・別の錨・別の年）| 捨てる前に聞く   | 出す |
//   | 同じ年の中で、効いている錨が替わる月日へ移る（一覧で錨を選んでいても） | 捨てる前に聞く | 出す（B538） |
//   | 対象が解決できなくなった（選択解除・不在年）| 捨てる前に聞く   | 出す |
//   | 自分の保存が成功した直後                    | 黙って追従       | 出さない（失われるものが無い、教訓 5.53） |
//   | 確認で［元の場所に戻る］を選んだ            | 入力した項目だけ残す | 出さない（ほかの項目は今の確定値に合わせる。戻った所の歴史の錨が替わっていれば、存続期間の入力は残らないと、確認の文で先に言う） |
//   | 編集対象は同じまま確定値が変わる（取り消し／やり直し・ほかの歴史の錨の削除など） | 入力した項目だけ残す | 出さない（ほかの項目は今の確定値に合わせる） |
//   | 取り消し／やり直しで編集対象の歴史の錨が替わる（錨を作った保存の取り消しなど） | 捨てる前に聞く | 出す（戻ると、変えた項目が残る。存続期間の入力は残らないと、確認の文で先に言う） |
//   | 元に戻す・やり直す・結合・所属変更で、見ている年に地物が存在しなくなる | 捨てる前に聞く | 出す（記録を変える前。戻ると何も変わらない。B555・B655） |
//   | ［保存］が断られた・確認や重なりの解決をやめた | そのまま残す  | 出さない |
//   | 入力のある存続期間の歴史の錨を消す          | 捨てる前に聞く   | 出す（影響の確認の後、確定の前。B29） |
//   | 歴史の錨を消すと、見ている年に地物が存在しなくなる | 捨てる前に聞く | 出す（同上。後では戻れない） |
//   | 名前などだけの入力があるまま、ほかの形で歴史の錨を消す | 捨てる前に聞く | 出す（確定の後。戻ると入力が残る） |
//   | 鍵を「読むだけ」にする                      | 捨てる前に聞く   | 入口で出す（B414） |
//   | プロジェクトを開く／新規                    | 捨てる前に聞く   | 出す（下の注記） |
//   | 設定の保存で年が範囲へ寄る・姿が変わる      | 捨てる前に聞く   | 設定の画面の中で、保存する前に出す（B400・B492） |
//   | 形を確定して名前の入力へ進む                | 隠して残す       | 出さない（B415。確認は右の欄の外に出るので、立っても隠したまま） |
//
// **注記（プロジェクトの読み込み）**: 読み込みは選択を消すので、確認は
// 「編集対象が変わった」経路で出る（捨てはする＝K-5 は守られる）。打ちかけた
// 時点の読み込み回数（`projectLoadNonce`）を出所に覚え、開き直した後は
// ［元の場所に戻る］を押せなくして理由を言う（B32。新しいプロジェクトに同じ
// id の地物が居ても、それは打っていた地物ではない）。
//
// 確認は画面全体を覆う（器はほかの確認と同じ `ImpactConfirmDialog`。出すのは
// `PropertyDraftConfirm`）。答えるまで、地図・一覧・時間軸・設定・鍵盤のどれも背後へ届かない。
//
// The panel holds NO map-draw state in React (技術方針 2.3); it reads the store.

import { endHereSurvivalRefusal } from '../../domain/affiliation/interval-edit';
import { DISABLE_REASON_MESSAGE } from '../../domain/context-menu/items';
import { END_HERE_DISABLE_REASON } from './interval-edit';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { resolveAt, type AnchorEntry, type AnchorSeries } from '../../domain/anchor-series';
import type { TimePoint } from '../../domain/time/time-point';
import type { PaletteThemeId } from '../../domain/coloring';
import { FEATURE_KIND, type Feature } from '../../domain/feature';
import type { OriginEvent } from '../../domain/feature-origin';
import { existenceIntervals } from '../../domain/hierarchy/existence';
import { stringTupleKey, type AnchorId, type FeatureId } from '../../domain/ids';
import { ownerLookupFromMap, type VertexOwnerLookup } from '../../domain/selection';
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

import { anchorRowsOf, type AnchorRow } from './anchor-diff';
import { absentStateText, existenceLabelOf, upcomingEndText } from './existence-label';
import { parentNameOf, shownFeatureName } from './derived-values';
import { originText } from './origin-text';
import { OriginRow } from './OriginRow';
import { useNamedOverlayRegistry } from '../a11y/index';

import { AnchorSection, type IntervalEditorSignal } from './AnchorSection';
import type { AnchorStartEditStore } from './anchor-start-edit';
import { BasicInfoForm } from './BasicInfoForm';
import {
  absenceKindOf,
  existenceStatusAt,
  featureSnapshotNear,
  type ExistenceStatus,
} from './existence-status';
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
  GoverningAnchorSeries,
  ImmediateIntervalIntent,
  PropertyEditIntent,
  PropertyEditValues,
} from './contracts';
import { DETAIL_DOCUMENT_PLAN, planDetailDocumentEdit } from './detail-document';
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
import {
  DISPLAY_KIND,
  decideDisplay,
  targetFeatureIdOf,
} from './selection-display';

export interface PropertyPanelProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  readonly featureLookup: FeatureLookup;
  readonly anchorLookup: AnchorSeriesLookup;
  readonly editDispatch: EditDispatch;
  /**
   * HB3-12: the存続期間編集 dispatch (U09 changeStart / setEnd / deleteAnchor). When
   * wired AND the form is editable the anchor section shows a per-anchor存続期間 editor
   * (開始・終了・継続中 are saved with ［保存］; この錨を削除 asks first); when omitted the section stays the read-only
   * view (honest-stub discipline — no dead control, 教訓 5.7).
   */
  readonly anchorIntervalDispatch?: AnchorIntervalEditDispatch;
  readonly calendar: Calendar;
  /**
   * Resolve the owner of a vertex (U22 / U03). Used to evaluate the RAW owner set
   * for the display judgment (教訓 5.10). Defaults to "no owner" so a host that
   * has not wired it shows the guidance cases rather than crashing.
   */
  readonly ownerLookup?: VertexOwnerLookup;
  /** Open a detail panel for the feature (FR-99後段). */
  readonly onOpenDetail?: (featureId: FeatureId) => void;
  /** FR-85: delete the feature shown in the panel (the「地物を削除」button's confirm). */
  readonly onDeleteFeature?: (featureId: FeatureId) => void;
  /**
   * **消す前に見せる影響の一覧**（設計書 §A.3 / 増分 7 の中身 6）。押した瞬間に
   * ホストが `forecastDeleteForRoot` → `buildDeleteImpactView` で組み立てて返す。
   * 未配線なら名前だけを出す従来の確認へ落ちる。
   */
  readonly resolveDeleteImpact?: (featureId: FeatureId) => DeleteImpactView;
  /**
   * 親欄の 3 ボタン（G-3 / FR-46 must。増分 7 の中身 3b）。**押した瞬間に所属変更の手順へ入る**
   * （素性欄の保存ボタンでは親を変えない。設計書 §C.6 の「保存の対象」）。3 つとも
   * 設定されているときだけ押せる。
   */
  readonly onParentPick?: (featureId: FeatureId) => void;
  readonly onParentCreate?: (featureId: FeatureId) => void;
  readonly onParentClear?: (featureId: FeatureId) => void;
  /**
   * **この年で終了する**（設計書 §A.3 の削除の入口 A。増分 7 の中身 5）。
   * ホストは存続期間のコマンド（`setEnd`）1 本へ繋ぐ。未配線ならボタンを出さない。
   */
  readonly onEndHere?: (featureId: FeatureId) => void;
  /**
   * 「この年に歴史の錨を作成」（Ctrl+K, 実装計画 増分 2 の中身 3 / 設計書 §D.3）の
   * 素性欄側の入口。**保存ボタンとは別のコマンド**で、値を変えていなくても錨を
   * 1 本増やす（保存は `isNoOpEdit` の関門で何もしないので、この経路が無いと
   * 「1500 年から同じ姿が続く」を記録できない）。ホストはこれを
   * `COMMAND_ID.EditCreateAnchorHere` の 1 本に繋ぐ（権限の関門も可否の判定も
   * そこで 1 回だけ行われる、教訓 5.13 / 5.30）。未配線ならボタンを出さない。
   */
  readonly onCreateAnchorHere?: (featureId: FeatureId) => void;
  readonly createdAnchorSelection?: CreatedAnchorSelection | null;
  /** 選んでいる歴史の錨に、ほかの錨の項目を写す確認画面を開くコールバック。未設定ならボタンを出さない。 */
  readonly onEditAnchorItems?: (featureId: FeatureId, anchorId: AnchorId) => void;
  /**
   * Palette themes for the U33「スタイル」section dropdown (from settings, FR-109).
   * Forwarded to the basic-info form's StyleSection. When omitted the form falls
   * back to the feature's own theme so the section still renders.
   */
  readonly paletteThemes?: readonly PaletteThemeId[];
  /**
   * FR-20 / FR-35: resolve a feature's 面積（km²）by id, computed by the HOST from
   * the LIVE domain + current time + FR-109 geoParams. Returns `undefined` for a
   * point / line, an unresolvable shape, or an unknown id — the panel then shows NO
   * 面積 row (honest-stub, no fabricated value).
   *
   * WHY A BY-ID PORT (not a resolved shape prop): the panel keys its resolved
   * feature to the target ID (教訓 5.2) so a structural edit that keeps the SAME id
   * does not churn the form draft — but that also means the memoized `feature`
   * object does NOT change reference on such an edit, so an area derived from it
   * would go STALE. The host owns reactivity and hands a FRESH resolver each render.
   */
  readonly resolveAreaKm2?: (featureId: FeatureId) => number | undefined;
  /**
   * FR-19 must（G-1 / 現状.md R1）: 線情報の長さ（km）。面積とまったく同じ形の口で、
   * ホストが測地の 1 本（`lineLengthKm`）から出す。線でなければ `undefined`。
   */
  readonly resolveLengthKm?: (featureId: FeatureId) => number | undefined;
  /** 面の輪郭の種類（FR-07）。一周の輪郭とも、地図の端まで下ろした形とも違えば `undefined`。 */
  readonly resolveOutline?: (featureId: FeatureId) => OutlineState | undefined;
  /** 分割・穴あけ・合体（結合）のつながりを引く口（ホストが `domain/feature-origin.ts` を繋ぐ）。 */
  readonly resolveOrigins?: (featureId: FeatureId) => readonly OriginEvent[];
  /** ［反対側にする］［一周の輪郭に変換］の口。未配線ならボタンを出さない。 */
  readonly onEditOutline?: (featureId: FeatureId, edit: OutlineEdit) => void;
  /**
   * 素性欄の中で「本物の板」が出ている間、そう名乗る口（司令塔の決定 (13)）。
   * いまは錨の削除の確認が使う。名乗らないと背後で Ctrl+Z / Delete が走る。
   */
  readonly onModalChange?: (open: boolean) => void;
  /**
   * 「この錨の開始年の欄を開いて焦点を置いて」という要求の受け口（時刻レールの右クリック。増分 7 の
   * 手直し 項目 6）。
   */
  readonly anchorStartEdit?: AnchorStartEditStore;
  /** 年を移る口（B541）。省略すると店の `setCurrentTime` を直接呼ぶ。 */
  readonly onMoveTime?: MoveTime;
  /**
   * 「いま打ちかけを抱えている地物」を外部へ通知する窓口（増分 4 の手直し B11）。一覧のその
   * 場編集がこれを参照し、編集中の内容をそのまま上書きしないようにする。
   */
  readonly draftStatus?: PropertyDraftStatusStore;
  /** 状態行。歴史の錨の行から年を動かせなかった理由を出す。 */
  readonly statusMessages?: StatusMessageStore;
}

/** 打ちかけの下書きが捨てられそうになったときに握っておく文脈（N-04）。 */
interface DraftOrigin {
  /** 選択を外す前に行った確認。選択も年もまだ変更されていないので、［元の場所に戻る］は閉じるだけ。 */
  readonly deselectApproval?: DeselectApproval | undefined;
  readonly featureId: FeatureId;
  /** 利用者が一覧で選んでいた歴史の錨（戻るときに選び直す。選んでいなければ null）。 */
  readonly selectedAnchorId: AnchorId | null;
  readonly time: TimePoint;
  readonly featureName: string;
  /** 地物の存在しない年で、存続期間だけを打っていたか（B268 の歴史の錨の欄）。 */
  readonly absent: boolean;
  /** 操作を始めた時点のプロジェクトの読み込み回数。開き直すと戻り先は別のプロジェクトになる（B32）。 */
  readonly projectLoadNonce: number;
  /** 記録を変える操作の途中で止めたとき、［入力中の内容を破棄］のあとに続ける手（B156）。 */
  readonly then?: ((discard: () => void) => boolean | void) | undefined;
  /** 真なら、続ける手が通ったときだけ入力を捨てる（断られたら入力を残す。B423）。 */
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
 * 編集対象の鍵: 地物 × 欄に出している錨 × その時点の姿を決めている錨 × 年。
 *
 * - 年を入れるのは、錨が 1 本しか無い地物でも、年が違えば保存の行き先が変わるから（N-04）。
 * - 一覧で選んだ錨は時点が動いても替わらないので、効いている錨も入れる。入れないと、同じ年の中の月日の移動で
 *   名前などの元の値が替わっても同じ編集対象に見え、入力を黙って差し替える（B538）。
 * - `feature` はその時点の姿。集約地物は、自分の錨が続いていても下位領域が居なくなると存在しないので、
 *   錨だけでは見分けられない。
 */
function propertyEditorKey(
  featureId: FeatureId | null, feature: Feature | null, series: AnchorSeries | null,
  selected: AnchorId | null, time: TimePoint, calendar: Calendar,
): string {
  const shown = propertyEditorAnchorId(series, selected, time, calendar);
  const inEffect = feature === null ? null : propertyEditorAnchorId(series, null, time, calendar);
  // id は任意の文字列を許すので、区切り文字で連結すると別の編集対象が同じキーになりうる（B308）。id
  // が無い場合（null）と空文字の id も区別する。
  return stringTupleKey([
    featureId === null ? null : String(featureId),
    shown === null ? null : String(shown),
    inEffect === null ? null : String(inEffect),
    time.year,
  ]);
}

/** 下書きの種（作り直しの判定に使う）。 */
interface DraftSeed {
  /** 種を作ったときの編集対象（{@link propertyEditorKey}）。 */
  readonly key: string;
  /** 種になった値（＝そのときの確定済みの姿）。 */
  readonly baseline: PropertyDraft;
  /** 打ちかけを「元の場所へ戻す」ために覚えておく文脈。 */
  readonly origin: DraftOrigin | null;
}

const EMPTY_VALUES: PropertyEditValues = {
  name: '',
  kindLabel: '',
  referenceName: '',
  detailDocument: '',
  autoColorEnabled: false,
  fillColor: '',
  fillOpacity: 1,
  selectedColor: '',
  selectedOpacity: 1,
  borderColor: '',
  paletteTheme: '',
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

  /** 素性欄の根。**地物を替えたらスクロール位置を先頭へ戻す**ために持つ（C5 の④）。 */
  const rootRef = useRef<HTMLDivElement | null>(null);
  /** 本文（見出しと保存の列のあいだ）。ふだんはここがスクロールする。 */
  const bodyRef = useRef<HTMLDivElement | null>(null);

  // Raw selection inputs (教訓 5.10): each is read from the store's mirror of
  // U22's truth. The display judgment evaluates these raw values directly.
  const activeFeatureId = useStore(store, (s) => s.selection.activeFeature);
  const vertexIds = useStore(store, (s) => s.selection.vertexIds);
  const mode = useStore(store, (s) => s.mode);
  const currentTime = useStore(store, (s) => s.currentTime);
  const timelineMin = useStore(store, (s) => s.timelineMin);
  const timelineMax = useStore(store, (s) => s.timelineMax);
  const projectLoadNonce = useStore(store, (s) => s.projectLoadNonce);
  // The committed domain root (F1). Subscribed here so the panel re-renders on a
  // committed-domain swap AND so the memos below can key on it — an edit swaps the
  // root but leaves the selection + the current time unchanged, and the production
  // lookups have a STABLE identity across that swap (教訓 5.5).
  const domain = useStore(store, (s) => s.domain);

  const ownerLookup = useMemo(
    () => props.ownerLookup ?? ownerLookupFromMap(new Map()),
    [props.ownerLookup],
  );

  const decision = useMemo(
    () => decideDisplay({ activeFeatureId, vertexIds, ownerLookup }),
    [activeFeatureId, vertexIds, ownerLookup],
  );

  const targetFeatureId = targetFeatureIdOf(decision);

  // Memoize the resolved feature by the target feature ID (教訓 5.2 / 5.12), with
  // `currentTime` AND `domain` as deps: the production FeatureLookup resolves
  // `featuresAt(getRoot(), getTime())` but its object identity is stable across both
  // a time move and a committed-domain swap, so without these deps the panel froze
  // at the selection-time snapshot (bughunt 第12波 #1 / A9 = BH1-01).
  const feature = useMemo(
    () => (targetFeatureId !== null ? featureLookup.featureAt(targetFeatureId) : null),
    [featureLookup, targetFeatureId, currentTime, domain],
  );

  // その地物の歴史の錨（自分の系列。記録の置き場は下位領域も自分の系列だけ＝技術方針 §6.15）。`domain` が
  // 依存配列に含まれるのは上と同じ理由（存続期間の編集は根を差し替えるが、選択も時刻も変更しない。教訓
  // 5.5）。
  const ownSeries = useMemo<AnchorSeries | null>(
    () => (targetFeatureId !== null ? anchorLookup.anchorSeriesOf(targetFeatureId) : null),
    [anchorLookup, targetFeatureId, domain],
  );

  // 保存の行き先の判定に使う系列と、その年の錨の規模（設計書 §C.6 / 裁定 §N-15）。ホストが
  // コールバックを設定していなければ自分の系列で代用し、規模は示さない（honest stub）。
  const governing = useMemo<GoverningAnchorSeries | null>(() => {
    if (targetFeatureId === null) return null;
    const resolved = anchorLookup.governingSeriesOf?.(targetFeatureId, currentTime) ?? null;
    if (resolved !== null) return resolved;
    if (ownSeries === null) return null;
    return { series: ownSeries, effectiveSize: null };
  }, [anchorLookup, targetFeatureId, currentTime, domain, ownSeries]);

  // 錨の一覧に出す系列。**キーは `governing` ではなく `governing.series`**（2026-09-07、増分 6 の
  // 実測で判明）。`governingSeriesOf(featureId, currentTime)` は **時刻を引数に取る**ので毎回新しい
  // オブジェクトを返す。オブジェクトをキーにすると、時刻を動かすだけで下の行の組み立てが走る。中の
  // `series` はドメインが差し替わったときだけ新しい参照になるので、そちらをキーにする。実測: 5 万錨を
  // 選んだまま 1 年送ると 1 フレームが 3ms → 31ms になっていた。
  const governingSeries = governing?.series ?? null;
  const displaySeries = useMemo<AnchorSeries | null>(
    () => governingSeries ?? ownSeries,
    [governingSeries, ownSeries],
  );
  // 存在する区間の索引（記録 1 式ごと。地図・一覧と同じ読み取り処理）。集約地物の存在は下位領域の歴史の錨で
  // 決まるため、キーは自分の系列ではなく `domain` とする（下位領域を終わらせただけでも見出しと「続く」の行が
  // 変わる）。地物を選んでいないあいだは参照しない（確定のたびに索引を作らない）。
  const hasTarget = targetFeatureId !== null;
  const existenceIndex = useMemo(
    () => (hasTarget ? anchorLookup.existenceIndex() : null),
    [anchorLookup, domain, hasTarget],
  );
  // **いま見ている年に、選んでいる地物がどういう状態か**（司令塔の決定 (12) / 設計適合
  // 指摘 5・GPT #5・バグ狩り 2-3）。終わらせた年（以後）に選択を保ったまま「○○年で
  // 終わっています」と読めるようにする。時刻レールの見出しも同じ 1 本から決める。
  const existence = useMemo<ExistenceStatus>(
    () => existenceStatusAt(existenceIndex, targetFeatureId, currentTime),
    [existenceIndex, targetFeatureId, currentTime],
  );
  /** 存在しない年に、理由を言う文（存在する年・状態が分からないときは null）。 */
  const absentState = useMemo(() => absentStateText(existence), [existence]);
  /** 居ない年に見出しへ出す名前（その年より前の最後の姿、無ければ最初の姿）。 */
  const absentName = useMemo<string | null>(() => {
    if (feature !== null) return null;
    const found = featureSnapshotNear(displaySeries, targetFeatureId, currentTime, calendar);
    return found === undefined ? null : shownFeatureName(found);
  }, [feature, displaySeries, targetFeatureId, currentTime, calendar]);

  const anchorRows = useMemo<readonly AnchorRow[]>(() => {
    if (displaySeries === null || targetFeatureId === null) return [];
    return anchorRowsOf(displaySeries.entries);
  }, [displaySeries, targetFeatureId]);

  // FR-20 / FR-35: the DERIVED area (km²). KEYED TO THE TARGET ID, NOT the resolved
  // `feature` OBJECT, so a structural edit that keeps the id still re-derives (教訓 5.3).
  const { resolveAreaKm2 } = props;
  const areaKm2 = useMemo<number | undefined>(() => {
    if (targetFeatureId === null || resolveAreaKm2 === undefined) return undefined;
    return resolveAreaKm2(targetFeatureId);
  }, [targetFeatureId, resolveAreaKm2]);

  // FR-19 must（G-1 / R1）: 線の長さ。面積とまったく同じ鍵（対象 id ＋ ホストの
  // 解決関数の参照）で memo する。
  //
  // **線のときだけ呼ぶ。** 面や点でも呼ぶと、長さの解決が毎回もう 1 回
  // `featuresAt`（O(履歴 × 錨)）を走らせる ―― 面積の側が「1 回だけ」を守っている
  // 意味が無くなる（`SidebarContent.test.tsx` の「featuresAt を 1 回だけ」が
  // これを固定している）。線かどうかは既に解決済みの `feature` から分かる。
  const { resolveLengthKm } = props;
  const isLine = feature !== null && feature.kind === FEATURE_KIND.Line;
  const lengthKm = useMemo<number | undefined>(() => {
    if (targetFeatureId === null || resolveLengthKm === undefined || !isLine) {
      return undefined;
    }
    return resolveLengthKm(targetFeatureId);
  }, [targetFeatureId, resolveLengthKm, isLine]);

  const { resolveOutline, onEditOutline } = props;
  const outline = useMemo(
    () => (targetFeatureId === null ? undefined : resolveOutline?.(targetFeatureId)),
    [targetFeatureId, resolveOutline],
  );

  const { resolveOrigins } = props;
  const originLines = useMemo(
    () => (targetFeatureId === null ? [] : (resolveOrigins?.(targetFeatureId) ?? []).map(originText)),
    [targetFeatureId, resolveOrigins],
  );

  /**
   * 上位領域（親）の表示名（`docs/実装済み.md` の B27 / 設計書 §C.6）。**取得できないときは
   * `undefined`** にして行ごと表示しない。無い値を捏造しない（honest absence）。
   */
  const parentName = useMemo<string | null | undefined>(() => {
    if (feature === null) return undefined;
    return parentNameOf(feature, featureLookup.featureAt);
  }, [feature, featureLookup, currentTime, domain]);

  /**
   * 錨表の差分の文が「親が変わった」を出すときの代替の参照先（バグ狩り #5）。錨の
   * スナップショットから取得できなかったときだけ、**親欄と同じ参照元**（根の live-lookup）で取得し
   * 直す。所属を変えた直後の新しい親は、移した地物の錨には含まれていないので「別の地物」と
   * 出ていた。
   */
  const resolveParentName = useCallback(
    (featureId: FeatureId): string | null => {
      const f = featureLookup.featureAt(featureId);
      return f === null ? null : shownFeatureName(f);
    },
    [featureLookup],
  );

  // The edit-target anchor is local UI文脈 (教訓 5.4). Keyed by feature so it is
  // discarded when the target feature changes (教訓 5.2).
  const [storedAnchorId, setSelectedAnchorId] = useState<AnchorId | null>(null);
  const [anchorKey, setAnchorKey] = useState<FeatureId | null>(null);
  const creation = props.createdAnchorSelection ?? null;
  const [seenCreation, setSeenCreation] = useState<CreatedAnchorSelection | null>(null);
  const storedAnchorExists = useMemo(
    () => storedAnchorId !== null && displaySeries?.entries.some((entry) => entry.anchor.id === storedAnchorId) === true,
    [displaySeries, storedAnchorId],
  );
  // 明示的に古い錨を選んでいた場合だけ、作成確定の合図で選び直す。もともと実効錨に追従していたなら、
  // 作った時点では新しい錨に追従しており、以後の年移動も追従し続ける（B591）。
  // 合図は一度だけ、対象と時点が同じで実在する錨に限って使う。
  // 時点を動かすだけなら明示選択は残す。消えた錨の選択は忘れ、Undo で番号が戻っても復活させない。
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

  // 錨表で目立たせる錨: 利用者が明示的に選んだもの、無ければ現在時刻で実効なもの。
  // **編集時刻はこれではなく現在時刻である**（増分 2）。ここは「どの行に印を付けるか」
  // と「下書きをいつ作り直すか」の目印にだけ使う。
  const effectiveAnchorId = useMemo(
    () => propertyEditorAnchorId(displaySeries, selectedAnchorId, currentTime, calendar),
    [displaySeries, selectedAnchorId, currentTime, calendar],
  );

  // 教訓 5.6 / 5.15: anchor selection syncs the session current time to the
  // anchor START via the SAME setCurrentTime action every time path uses.
  // 印は移動の続きとして渡す ―― 下書きの板で年が止まったら、印も動かない（B112）。
  //
  // 時間軸の範囲の外の行では、年を動かさずに理由を言う（B533）。存続期間を編集できるときだけは印を
  // 移す ―― 存続期間の欄は印の付いた歴史の錨にしか出ないので、移さないと、範囲の外の歴史の錨の
  // 開始・終了を直す手と削除する手が無くなる。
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
      });
    },
    [moveToAnchorRow],
  );

  // 時刻レールの右クリック「この錨の開始年を変える」（項目 6）。錨一覧の行を選んだときと同じ処理
  // （`handleSelectAnchor`）でその錨を編集対象にし、存続期間の欄を開く通知を出す。行は要求の瞬間の
  // 最新値を読む（購読は 1 回だけ張る）。
  const anchorStartEdit = props.anchorStartEdit;
  const anchorRowsRef = useRef(anchorRows);
  anchorRowsRef.current = anchorRows;
  // 合図は **どの地物に対するものか**も持つ（地物を替えたあとに古い合図で節が開かない）。
  const [intervalEditorSignal, setIntervalEditorSignal] = useState<
    (IntervalEditorSignal & { readonly featureId: FeatureId | null }) | null
  >(null);
  const targetFeatureIdRef = useRef(targetFeatureId);
  targetFeatureIdRef.current = targetFeatureId;
  const openIntervalAtAnchor = useCallback((entry: AnchorEntry, field: IntervalEditorSignal['field'], move: boolean): void => {
    const featureId = targetFeatureIdRef.current;
    const before = store.getState().selection;
    const finish = (): void => {
      const selection = store.getState().selection;
      // 頂点だけを選んでいたとき、移った年でその頂点が無くなっても、存続期間を直す対象は元の地物。
      // 年の移動が確定してから地物を選び直す。破棄の確認で止まった場合は、選択も欄も変えない（B1115）。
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
    return anchorStartEdit.subscribe((anchorId) => {
      const row = anchorRowsRef.current.find((r) => r.entry.anchor.id === anchorId);
      if (row === undefined) return;
      openIntervalAtAnchor(row.entry, 'start', true);
    });
  }, [anchorStartEdit, openIntervalAtAnchor]);

  // --- 保存の行き先（設計書 §D.3 の表） -------------------------------------
  const editPlan: EditPlan = useMemo(() => {
    // 存在しない理由（開始前・終了後・歴史の錨はあるのに存在しない）を、バッジでも区別して
    // 表示する。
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

  // --- 下書き（名前・種別ラベル・参照名・見た目・作業メモ・存続期間、設計書 §C.6） ------
  const baseline = useMemo<PropertyDraft>(
    () => confirmedDraft(feature, displaySeries, effectiveAnchorId),
    [feature, displaySeries, effectiveAnchorId],
  );
  /** いま打っている場所（打ちかけを「元へ戻す」ために覚えておく、N-04）。 */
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

  // 初回の下書きの元データでも、**入力していた場所を記憶しておく**。null のままにしていたときは、
  // 選んでから一度も対象が変わっていない状態で入力途中の内容を捨てていた（N-04 が効かない）。
  const [seed, setSeed] = useState<DraftSeed>({ key: editTargetKey, baseline, origin });
  const [draft, setDraft] = useState<PropertyDraft>(baseline);
  // 欄に入力した文字の Ctrl+Z の履歴が、どの下書き・どの時点のものかを保持する。変わったら `key` を進めて
  // 履歴を捨てる（`shell/text-history.ts`）。値を元に戻しただけでは履歴を捨てない（B393）ので、未保存の
  // 変更の有無とは別に管理する。
  const [textHistory, setTextHistory] = useState<{ seed: DraftSeed; time: TimePoint; key: number }>(
    () => ({ seed, time: currentTime, key: 0 }),
  );
  const forgetTextHistory = useCallback(
    () => setTextHistory((previous) => ({ ...previous, key: previous.key + 1 })),
    [],
  );
  // 「この下書きで 1 度、自動配色を OFF にしたか」（G-15）。**下書きと同じ場所** で管理し、下書きを
  // 捨てるときに一緒に消す。入力を残して新しい確定値の上へ移すとき（`carryDraftOver`）は、この記録も
  // 残す。「見た目」の欄のコンポーネントに持たせると、選択を外したり存在しない年へ移動したりしたときに
  // コンポーネントだけが外れて記録が消え、確認の［元の場所に戻る］で残った下書きの色が、次の ON → OFF
  // で上書きされる。
  const [autoColorWentManual, setAutoColorWentManual] = useState(false);
  const markAutoColorWentManual = useCallback(() => setAutoColorWentManual(true), []);
  // 教訓 5.12: the save-failure / validation message is dedicated state. It is
  // cleared by ONLY four契機 — a same-operation re-save attempt, an explicit
  // dismiss, a妥当値での再保存成功, or 別の書類の読み込み・新規作成（B534）.
  // 値を箱に入れるのは、同じ文で続けて断られたときも、文の所まで送り直すため（B735）。
  const [messageBox, setMessageBox] = useState<{ readonly text: string } | null>(null);
  const message = messageBox?.text ?? null;
  const setMessage = useCallback((text: string | null): void => setMessageBox(text === null ? null : { text }), []);
  useEffect(() => setMessage(null), [setMessage, projectLoadNonce]);
  // 高さの低いウィンドウでは、メッセージが増えた分だけ保存欄が表示範囲の外へ出ることがある。メッセージを
  // 表示したときに、その位置までスクロールする。
  const messageRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (messageBox !== null) messageRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [messageBox]);
  /** ［この錨を削除］の断り。取り下げるのは自分が出した文だけにし、保存の断りは残す。 */
  const deleteRefusalRef = useRef<string | null>(null);
  const showDeleteRefusal = useCallback((text: string | null): void => {
    const shown = deleteRefusalRef.current;
    deleteRefusalRef.current = text;
    setMessageBox((current) => (text !== null ? { text } : current?.text === shown ? null : current));
  }, []);
  // N-04: 打ちかけを捨てる前の確認。null なら確認は出ていない。
  const [pendingDiscard, setPendingDiscard] = useState<DraftOrigin | null>(null);
  // ［元の場所に戻る］と答えた戻り先。戻った最初の描画で、入力をいまの確定値の上へ移す。
  const [resuming, setResuming] = useState<DraftOrigin | null>(null);
  // ツールの「描きかけを捨てますか」を優先する（所有者の決まり）。そちらが開いている間は、こちらの確認は
  // 画面に出さずに待つ。
  const draftConfirmOpen = useStore(store, (s) => s.draftConfirmOpen);
  const [waitingForTool, setWaitingForTool] = useState(false);
  /**
   * **自分が保存した直後の値**（教訓 5.53 の例外はこれと、捨てると答えた値だけ）。保存が成功すると
   * 錨が 1 本増えて編集対象が変わるので、素の「種と違う」判定では
   * 自分で保存した直後に「入力中の内容が失われます」と聞かれる。
   *
   * 旧: 「いまの確定済みの姿とも違う」を条件に足していた。しかしそれだと
   * **0 年で A→B と打って、移動先 1200 年の確定名がたまたま B だったとき**、確認なしで
   * 「0 年へ B を保存する」という意図が消えていた（GPT#2）。例外の相手を
   * 「自分が保存した値」だけに絞ると、この穴が閉じる。
   */
  const savedRef = useRef<{ readonly seed: DraftSeed; readonly draft: PropertyDraft } | null>(null);
  // 下書きの元データを作り直せば、この印は自然に外れる。state にしないのは、重なりの解決の［適用］（キー入力や
  // クリックの外）で確定したとき、データの差し替えの描画がフラグの描画より先に走り、保存済みの内容に対して
  // 「捨てますか」と確認が出てしまうため。
  const justSaved =
    savedRef.current !== null &&
    savedRef.current.seed === seed &&
    propertyDraftsEqual(draft, savedRef.current.draft, calendar);

  // 「打ちかけの内容がある」＝ **種にした姿と違う**こと（ただし自分の保存の直後を除く）。
  const dirty = !justSaved && !propertyDraftsEqual(draft, seed.baseline, calendar);
  /** 存続期間に打ちかけがある歴史の錨。 */
  const dirtyIntervalAnchorId =
    justSaved || intervalDraftsEqual(draft.interval, seed.baseline.interval, calendar)
      ? null
      : (draft.interval?.anchorId ?? null);
  /**
   * ［元の場所に戻る］を選んでも保持できない存続期間の欄。戻った先の歴史の錨が入力時の歴史の錨と異なるときに、
   * 変更された欄をすべて返す。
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
    setAutoColorWentManual(false); // 増分 8E の再手直し: 覚えも下書きと一緒に作り直す
  };
  /** 入力した項目だけを残して、下書きをいまの編集対象の確定済みの姿の上へ移す。 */
  const carryDraftOver = (): void => {
    const next: DraftSeed = { key: editTargetKey, baseline, origin };
    setSeed(next);
    setDraft(rebasePropertyDraft(draft, seed.baseline, baseline, calendar));
    // 文字の欄の確定値が変わったら、履歴は前の確定値の頃の文字なので捨てる。残すと、取り消した名前が Ctrl+Z で戻る。
    if (sameTextValues(seed.baseline.values, baseline.values)) {
      setTextHistory((previous) => (previous.seed === seed ? { ...previous, seed: next } : previous));
    }
  };

  // **打ちかけの相手を外へ知らせる**（増分 4 の手直し B11）。一覧のその場編集は
  // 素性欄とまったく同じ保存の 1 本を通るので、素性欄が同じ地物を打ちかけていると
  // **黙って上書きされる**（対象が変わっていないので N-04 の確認も出ない）。
  // 打ちかけを持っているのはこの欄なので、持っている事実だけを渡し、書き込みを
  // 断るかどうかは呼び出し側に決めてもらう（K-5 の趣旨: 一時状態を黙って失わせない）。
  const replacementDraft = useMemo(
    () => ({ draft, seed, autoColorWentManual }),
    [draft, seed, autoColorWentManual],
  );
  // 選択を外して出した確認では対象が空になるが、入力途中の内容は元の地物のものとして残っている。
  // 空の対象をそのまま渡すと「入力途中の内容なし」と扱われ、確認中にウィンドウを閉じると（確認
  // ダイアログが出ていても操作が届く）、確認せずに入力が消えてしまう。
  const draftOwnerId = pendingDiscard?.featureId ?? targetFeatureId;
  useLayoutEffect(() => {
    draftStatus?.set(dirty ? draftOwnerId : null, replacementDraft, dirtyIntervalAnchorId);
  }, [draftStatus, dirty, draftOwnerId, replacementDraft, dirtyIntervalAnchorId]);
  useLayoutEffect(() => () => { draftStatus?.set(null); }, [draftStatus]);

  // 設定を保存すると入力が失われるかを、設定の確定前に、実際の種と錨の選び方で
  // 確認できるようにする。捨てる前の確認が開いている間は、確認画面が設定の上に出て先に
  // 回答されるため、参照する側はない。
  const settingsDraftProbe = useMemo<SettingsDraftProbe | null>(() => {
    if (!dirty || pendingDiscard !== null || !canEdit(mode) || targetFeatureId === null) return null;
    return {
      featureId: targetFeatureId,
      revision: replacementDraft,
      // 編集対象が替わらなければ、確定値が変わっても入力した項目は下の枝（`carryDraftOver`）で残る（B554）。
      wouldLose: (feature, series, time) =>
        seed.key !== propertyEditorKey(targetFeatureId, feature, series, selectedAnchorId, time, calendar),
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

  // 鍵を「読むだけ」にしたら下書きは捨てる（K-5 / GPT#2）。捨てる前の確認は鍵の入口で出す（B414。
  // 道具の確認が先で、右の欄の確認はその後）。ここへ来るのは確認が済んで閉じると決まった後なので、
  // ここでは確認せずに捨てる。編集経路そのものが閉じるので、開け直したときに古い下書きが
  // 復活してはいけない。
  const [wasEditable, setWasEditable] = useState(canEdit(mode));
  // ロックすると選択も外れる（store.setMode が一時状態を捨てる）ので、**同じ描画で**「対象が
  // 変わった」の分岐も成立してしまう。破棄した直後は確認を出さない。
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
    // ツールの確認への回答で選択と年が入力時の状態に戻っていれば、もう確認は出さない。［元の場所に戻る］と
    // 同じく入力を残す。残せない入力があるなら、黙って破棄せずに確認する。データを変える操作や選択を外す操作の
    // 途中で止めた確認は、場所が動いていなくても表示する。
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
    // 待つ間に記録が変わっていると、戻り先の錨や姿が入力を始めたときと違う。入力した項目だけを残して
    // 編集対象を今のものへ付け替える。付け替えないと、同じ確認がまた出るか、下の枝が入力を消す。
    // 戻れなかったとき（年の移動が止められたなど）は、次の描画で今までどおり聞く。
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
      // **打ちかけがあるなら捨てない**。確認を出して利用者に決めてもらう（N-04）。
      // 本設計は時刻を動かす頻度が上がるので、黙って消すと被害が比例して増える。
      // 確認そのものは素性欄の枝の外に描く（地物が解決できないときにも出す、反証 F3）。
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
    // 同じ編集対象のまま、確定済みの状態だけが変わった（取り消し・やり直し・ほかの歴史の錨の削除など）。入力した
    // 項目だけを残し、変更していない項目は今の確定値に合わせる。合わせないと、取り消したはずの名前が保存で復活する。
    // 残した入力が新しい記録と合わなければ、欄の下の断りと保存時の断りがそのまま表示される。保存した存続期間と違う
    // 確定値になったときも、確定値に合わせる。延ばした期間の色が自動配色で変わると、元の終了年に歴史の錨ができ、
    // 編集している歴史の錨の終了年は保存前と同じ年になる（B634）。
    if (dirty) carryDraftOver();
    else startOver();
  } else if (
    !discardedForLock && pendingDiscard === null && !dirty && !justSaved && origin !== null && seed.origin !== null &&
    (seed.origin.time.granularity !== origin.time.granularity ||
      compareNormalizedTime(seed.origin.time, origin.time, calendar) !== 0)
  ) {
    // 入力の無いまま、同じ編集対象の中で月日だけが動いた。［元の場所に戻る］の行き先を、これから入力する時点にする。
    // 入力を始めた後は動かさない。確定値は同じなので、文字の履歴は引き継ぐ（入力を戻し切った後もやり直せる）。
    const next: DraftSeed = { ...seed, origin };
    setSeed(next);
    setTextHistory((previous) => (previous.seed === seed ? { ...previous, seed: next } : previous));
  }

  // --- 引き継ぎの予告（A1 / 反証 F1。設計書 §D.3 の「危険と打ち消し方」） ------
  //
  // 錨は「その時点の全体の写し」なので、T より後ろの錨は直す前の値の写しを持っている。
  // 保存はその写しも「次にその属性が本当に変わる錨」まで新値へ引き継ぐ（ドメインの
  // `applyCarryForward`）。**画面はその範囲を押す前に文字で見せる**。数え直さず、
  // ドメインとまったく同じ純粋関数を呼ぶ（教訓 5.29）。
  const carryPreview = useMemo(() => {
    const editTime = editPlan.editTime;
    if (feature === null || governing === null || editTime === null) {
      return { targets: [] as readonly AnchorEntry[], divergesAt: null as TimePoint | null };
    }
    const before = carriedAttributesOf(feature);
    // 解散の年の直轄領への保存は、また直轄領の記録で存在する年の手前まで（`editDissolvedAt`）。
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

  const saveEffect = useMemo(
    () =>
      saveEffectOf(
        editPlan,
        carryPreview.targets.map((e) => formatTimePoint(e.start)),
        carryPreview.divergesAt === null ? null : formatTimePoint(carryPreview.divergesAt),
      ),
    [editPlan, carryPreview],
  );

  // 教訓 5.24 の裏返し（A6 / GPT#6）: 「1500年に錨を作って保存」と書いてあるボタンが、値が同じだと
  // 黙って何もしない状態だった。**押せないことと、その代替手段を表示する。**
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
  // 入力した年ではなく保存の結果を表示する（続く期間の途中の終了を継続中にしても、有効な期間は
  // 変わらないなど）。
  const intervalEffect = useMemo(() => {
    const change = intervalReading.intents.length === 0
      ? null
      : (anchorIntervalDispatch?.describeIntervalChange?.(intervalReading.intents) ?? null);
    return change === null
      ? null
      : PROPERTY_STRINGS.saveIntervalEffect(existenceLabelOf([change.before]) ?? '', existenceLabelOf([change.after]) ?? '');
  }, [intervalReading.intents, anchorIntervalDispatch]);
  // 存続期間だけの保存は見ている年に何も書かないので、地物の存在しない年でもできる。
  const intervalOnly = intervalReading.changed && !valuesChanged;
  const savable = editPlan.savable || intervalOnly;

  // A4 (c): 確認が開いているあいだ、ホストは大域ショートカットを止める。開閉が変わった
  // ときだけ伝える（描画のたびに呼ぶと親が無駄に再描画する）。
  /**
   * 素性欄の中で開いているモーダルを名前ごとに数え、1 つにまとめて親へ通知する（司令塔の決定
   * (13)）。素性欄は「すべての年から削除」の確認と「錨を削除」の確認の 2 つを持つので、真偽値を 2
   * つ OR する形にするとモーダルが増えるたびに書き足しが必要になる。
   */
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

  // 下書きが採用している地物・錨・確定値と、実際に打った時点にだけ従う。
  // 捨ててよいかを聞いている途中なら履歴は残し、移動が確定したら同じ年内でも捨てる。
  // 未確定の変更があって同じ下書きが続く間は、時点だけが動いても捨てない（打った文字が残っているため）。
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

  /** 打ちかけを捨てて、いまの編集対象へ作り直す。 */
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
    // 続行する処理が時間のかかる計算や重なりの解決で止まったら、確定したときに、保存直後と同じく黙って
    // 下書きを作り直す。表示中の年の編集対象が変わらない操作（別の年で終わらせたなど）でも、破棄すると
    // 答えた入力を残さない。
    const discardLater = (): void => {
      savedRef.current = { seed, draft };
      setDraft((live) => (live === draft ? seed.baseline : live));
    };
    // B423: 古くなった削除を断ったら、素性の入力もそのままにする。
    if (pendingDiscard?.keepDraftIfRefused === true && then?.(discardLater) !== true) return;
    setSeed({ key: editTargetKey, baseline, origin });
    setDraft(baseline);
    setAutoColorWentManual(false);
    // 判断用のメッセージは残す（教訓 5.12: 3 つの契機に「対象の変更」は入らない）。
    // 記録を変える操作の途中で止めていたなら、捨てたあとに続ける（B156）。
    if (pendingDiscard?.keepDraftIfRefused !== true) then?.(discardLater);
  }, [editTargetKey, baseline, origin, pendingDiscard, seed, draft]);

  // 記録を変える操作（時刻レール・地図の右クリックの「終わったことにする」など）を、打ちかけがあれば
  // この確認で止める（B156）。手は毎描画で最新を指すので、預けるのは 1 回でよい。
  //
  // 確認は画面全体を覆うので、開いている間に利用者の次の操作は来ない。それでも開いている間に
  // 手が届いたら（先に出ていた別の確認の続きなど）、開いている確認を書き替えず、届いた手も進めない。
  // 進めないことは `onKept` で頼んだ側へ知らせる（重なりの解決が、止めていた道具を戻せるように）。
  // 続きの側は、裏で書類・記録が替わったことを自分で見て先に断る（`deferred-intent.ts`）。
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
   * ［元の場所に戻る］が無効になる理由（なければ null）。入力していた地物がいまの年にもう存在しない
   * （同じ地物・同じ時点のまま、素性欄を取得できない）ときは、戻っても何も変わらず、ダイアログが
   * 残るだけになる（バグ狩り 1-5）。ボタンを押せなくして理由を表示する。破棄する操作は残す。
   */
  // 戻り先の時点を引ける口があれば、別の時点でも判定する（B156）。無ければ同じ時点だけ。
  const returnTime = pendingDiscard?.time;
  // B1122: 不在年でも自分の錨があれば戻れるが、全期間の記録が消えた地物には戻れない。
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
  // 入力途中にプロジェクトを開き直したら、戻り先はもう存在しない（B32）。新しいプロジェクトに同じ
  // id の地物があっても、それは入力していた地物ではない。
  const projectLoadedSinceDraft =
    pendingDiscard !== null && pendingDiscard.projectLoadNonce !== projectLoadNonce;
  const keepUnavailableReason = projectLoadedSinceDraft
    ? PROPERTY_STRINGS.draftDiscardKeepProjectLoaded
    : keepInPlace ? null : absentRecordGone
      ? PROPERTY_STRINGS.draftDiscardKeepRecordGone
      : keepUnavailable ? PROPERTY_STRINGS.draftDiscardKeepUnavailable
      : originOutsideTimeline ? PROPERTY_STRINGS.draftDiscardKeepOutsideTimeline : null;

  /** 打ちかけを続けるために、打っていた場所へ戻る。 */
  const returnToDraftOrigin = useCallback(() => {
    const origin = pendingDiscard;
    setPendingDiscard(null);
    // 存続期間の欄を開こうとして年を移した途中なら、開くのもやめる。
    setIntervalEditorSignal(null);
    origin?.onKept?.();
    if (origin === null || origin.projectLoadNonce !== projectLoadNonce || origin.keepInPlace) return;
    setResuming(origin);
    if (returnTime === undefined || origin.deselectApproval !== undefined) return;
    (onMoveTime ?? store.getState().setCurrentTime)(returnTime, TIME_CHANGE_SOURCE.AnchorSync, () => {
      if (origin.featureId !== targetFeatureId) store.getState().setActiveFeature(origin.featureId);
      // 選んでいた歴史の錨も戻す。戻さないと、存続期間の入力の相手が別の錨になって捨てるしかなくなる。
      setAnchorKey(origin.featureId);
      setSelectedAnchorId(origin.selectedAnchorId);
    });
  }, [pendingDiscard, store, targetFeatureId, returnTime, projectLoadNonce, onMoveTime]);

  // 確認は、地物が特定できないときにも出す（選択が外れた・その年に地物が存在しなくなった場合でも、
  // 入力途中の内容は失われうる）。回答時の処理への参照は、毎描画で最新のものを指す。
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

  // --- 保存 ------------------------------------------------------------------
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
      // FR-98 の書き込みガード（長すぎる作業メモのチェック）。ドメイン層の RangeError は最後の
      // 防波堤であり、ユーザー向けのエラー案内ではない。判定は単一の判定元である
      // planDetailDocumentEdit を通す（教訓 5.29）。
      const docPlan = planDetailDocumentEdit(feature, draft.values.detailDocument);
      if (docPlan.kind === DETAIL_DOCUMENT_PLAN.TooLong) {
        setMessage(detailDocumentTooLongMessage(docPlan.length));
        return;
      }
      // 教訓 5.24: no-op guard. 値が同じ保存は dispatch しない（幽霊の取り消しを作らない）。
      // **Ctrl+K（この年に歴史の錨を作成）はこの関門に飲まれない別のコマンド**である（設計書 §D.3）。
      if (!valuesChanged) {
        setMessage(null);
        return;
      }
      attributes = buildEditIntent(feature, editPlan.editTime, draft.values);
    }
    const committed = (): void => {
      setMessage(null);
      // 教訓 5.53: 保存が成功すると編集対象が変わる。**いま保存した値**
      // だけを例外として覚えておき、次に対象が変わったときに黙って追従させる。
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

  /** 名前欄・種別欄・参照名欄の Enter = 保存（設計書 §I.2）。 */
  const handleSubmitField = useCallback(
    (): void => {
      if (pendingDiscard !== null) return;
      // **保存できないときは理由を出す**（増分 4 の手直し B11）。旧版は黙って return
      // していたので、Enter を押しても何も起きず、なぜ保存できないのか（その年に錨が
      // 無い・読むだけ・値が同じ）が画面のどこにも出なかった。理由は保存ボタンの
      // 可否を決めている `decideEditPlan` が既に持っている（同じ 1 本、教訓 5.30）。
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

  // 教訓 5.13 / K-6: 権限の判定は `permissions.ts` の canEdit(mode) **1 本** に寄せる。
  const editingAllowed = canEdit(mode);
  const editable = decision.editable && editingAllowed;

  // 存続期間の編集は **自分の系列** があるときだけ。
  // 確認が出ている間、この欄は「前の対象の入力」と「今の対象」を持ったままになる。前の入力を今の対象へ書かないよう、
  // 保存・存続期間の操作・削除はこの欄の中でも止める。
  const intervalEditable =
    anchorIntervalDispatch !== undefined &&
    editable &&
    ownSeries !== null &&
    pendingDiscard === null;
  intervalEditableRef.current = intervalEditable;

  // 合図は 1 回だけ使う。確認が出ている間は欄がないので、回答があるまで待つ。欄を開く effect は子の側にあり、ここより
  // 先に実行される。合図を残したままにすると、欄を開けなかったときや、別の地物・歴史の錨から戻って欄が作り
  // 直されたときに、押していないのに開いてフォーカスが移る。
  const awaitingDiscardAnswer = pendingDiscard !== null;
  useEffect(() => {
    if (intervalEditorSignal !== null && !awaitingDiscardAnswer) setIntervalEditorSignal(null);
  }, [intervalEditorSignal, awaitingDiscardAnswer]);

  /**
   * 本物の存続期間（U-23: 正本は錨の並び）を 1 行にする（増分 2 の手直し B3）。
   * **途中に存在しない期間（穴）を隠さない**（設計 C4 / 反証 F7 / バグ狩り #7）。
   * 「0年 → 2000年、3000年 → 継続中」のように出す。
   */
  const existenceLabel = useMemo<string | undefined>(() => {
    if (displaySeries === null || targetFeatureId === null || existenceIndex === null) return undefined;
    return existenceLabelOf(existenceIntervals(existenceIndex, targetFeatureId));
  }, [displaySeries, targetFeatureId, existenceIndex]);

  /**
   * 親欄の 3 ボタンの接続（増分 7 の中身 3b）。**3 つとも渡されているときだけ**接続する。1 つでも
   * 欠けたまま押せるようにすると「押せるのに動かない部品」ができる。
   */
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

  /**
   * 「この年で終了する」（設計書 §A.3 の入口 A。増分 7 の中身 5）。文言には
   * **いま見ている年**を入れる ―― どの年で終わることになるのかが押す前に読めないと、
   * T25 の事故（見えている終了年が飾りだった）が形を変えて戻る。
   */
  const onEndHere = props.onEndHere;
  const endHereAction = useMemo(() => {
    if (targetFeatureId === null || onEndHere === undefined) return null;
    const id = targetFeatureId;
    // **いま居る区間に終わりが打たれていれば、その年を言う**（司令塔の決定 (12) / GPT #5）。
    // 旧版は「終わりのある最初の錨」から引いていたので、過去に終わって後で再び現れた
    // 地物や、終わる年より前を見ているときも「終わっています」と言っていた。いま見ている
    // 年の解決結果（`existence`）から決める。終わった後の年の表示は下の `ended` の欄。
    // 終了年が無いまま、下位領域が存在しなくなって先の年に存在しなくなるときは、その理由を言う（`upcomingEndText`）。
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
   * 「…で終了します。」の横の［存続期間を編集］（B591）。終了年を持つ歴史の錨の、終了年の欄を開く。その錨に印が
   * 付いていなければ、一覧の行を選択したときと同じく印と表示中の年を移してから開く。下位領域が存在しなくなって
   * 終わる年は、歴史の錨の終了年ではないので出さない。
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

  // **地物を替えたらスクロール位置を先頭へ戻す**（現状分析 C5 の④ / 設計書 §C.6）。
  // 旧: 前の地物で下のほうを見ていると、次の地物でも同じ位置から始まるので、名前欄が
  // 画面の外にある状態で開く。
  //
  // **DOM を名前で探さない**（結合点 #3 の反省）。本文から**外へたどって最初に実際に
  // スクロールしている器**を見つけて戻す ―― どこがスクロールするかは窓の高さで変わる
  // （`usePanelScroll`）。根（`rootRef`）からたどると、その内側でスクロールする本文を通らない。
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
   * 焦点を一覧へ返す（2026-09-06、2 回目の手直し。名前欄の Escape）。
   *
   * **一覧は別の部品**なので ref は渡ってこない。役割で探す（`role="tree"` を持つ
   * 一覧の器）1 か所だけに閉じ込め、見つからなければ何もしない（一覧を出していない
   * 画面でも壊れない）。焦点が入るのは器なので、`aria-activedescendant` で示している
   * 行がそのまま「いま居る行」になる。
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

  // 歴史の錨の一覧表は、存在する年の属性欄と、存在しない年の案内の両方に出す（B268）。空の錨や
  // 下位領域の無い集約地物の錨を選ぶとその年へ移動するため、存在しない年の案内だけでは、その錨の
  // 開始年を変更・削除する欄へアクセスできなかった。表示するコンポーネントと処理は 1 つにまとめ、
  // 分岐ごとに複製しない（教訓 §5.44）。
  const anchorSection =
    displaySeries !== null && targetFeatureId !== null ? (
      <AnchorSection
        // Feature-scoped key so React REMOUNTS the section on a target change,
        // resetting its transient state (教訓 5.2).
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
                ...(props.onEditAnchorItems ? { onEditItems: props.onEditAnchorItems } : {}),
                // 開始・終了の確定値が変わったら、この欄の履歴だけを捨てる。残すと、元に戻した年が Ctrl+Z で戻る。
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

  // 保存列。**素性欄の下端に固定**する（設計書 §C.6 / C7）。現物は保存ボタンの
  // offsetTop が 755.8px で初期表示（高さ 362px）の外にあり、誰も見なかった
  // （BH1-03）。押す前に行き先が読める文言はここに出る。存在しない年でも、歴史の錨の存続期間は直せるので出す。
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
      {/* 押すまでは一覧も時間軸も元のままなので、存続期間がどう変わるかをここで言う（B29）。 */}
      {intervalEffect !== null && (
        <p className="property-panel__save-effect" data-testid="save-effect-interval">
          {intervalEffect}
        </p>
      )}

      {/* **押す前に効く範囲を見せる**（A1 / 設計書 §D.3 の「危険と打ち消し方」）。
          保存は後ろの錨が持つ「直す前の値の写し」も、次にその属性が本当に変わる
          錨まで新値へ引き継ぐ。だから「いつまでこの姿が続くのか」を常に出す。 */}
      {saveEffect.effectRange !== null && !intervalOnly && (
        <p className="property-panel__save-effect" data-testid="save-effect-range">
          {saveEffect.effectRange}
        </p>
      )}
      {/* A6 / GPT#6: 値が変わっていないのに「錨を作って保存」と書いてあるボタンが
          押せて、押しても黙って何も起きなかった。押せなくしたうえで、代わりの
          一手（この年に錨だけ作る）を文字で出す。 */}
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
      {/* 「この年に歴史の錨を作成」（Ctrl+K）。**現在時刻に錨が無いときだけ**出す
          （設計書 §D.3）。値を変えない保存は何もしないので、「この年から同じ姿が
          続く」を記録するにはこの入口が要る。 */}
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
        // **選択は保ったまま、居ない理由を名前で言う**（司令塔の決定 (12)）。終わらせた年
        // （以後）に「選択された地物が見つかりません。」と出すと、押した操作が失敗した
        // ように読める（設計適合 指摘 5 / バグ狩り 2-3）。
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
            {/* 本文の器は存在する年の枝と同じ位置に置く。空の錨を選んで不在の年へ移っても
                錨表が作り直されず、焦点と開いた欄が残る（B268）。 */}
            <div className="property-panel__body" data-testid="property-panel-body" ref={bodyRef} {...REVEAL_SCROLLER}>
              {/* **その年には存在しないことを先に言う**（B26。2026-11-03 の所有者の裁定）。年を動かしても
                  選択は保つので、素性の欄が無い理由と、戻れば続けられることをここで読ませる。錨表は
                  下に出す（B268）。どの年にも存在しない地物には「存在する年へ移ると」と言わない
                  （下の行が、どの年にも存在しないと言う）。 */}
              {existence.kind !== 'never' && (
                <p className="property-panel__guidance" data-testid="property-absent-year">
                  {PROPERTY_STRINGS.absentAtYear(formatTimePoint(currentTime))}
                </p>
              )}
              <p className="property-panel__guidance" data-testid="end-here-state">
                {absentState}
              </p>
              {/* 結合で終わった地物は結合した年から存在しないので、どの地物になったかをここでも読めるようにする。 */}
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
            {/* 見出しと編集時刻バッジ。**スクロールしても消えない**（設計書 §C.6）。窓が低くて本文が
                1 行分も残らないときだけ、本文と一緒にスクロールする（`usePanelScroll`）。 */}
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
                data-plan={editPlan.kind}
              >
                <span className="property-panel__badge-time" data-testid="edit-time-badge-time">
                  {editPlan.badgeTime}
                </span>
                <span className="property-panel__badge-sep" aria-hidden="true">
                  {EDIT_PLAN_STRINGS.badgeSeparator}
                </span>
                <span
                  className="property-panel__badge-note"
                  data-testid="edit-time-badge-note"
                  title={editPlan.badgeNote}
                >
                  {editPlan.badgeNote}
                </span>
              </div>
            </div>

            {/* **スクロールするのはここだけ**（2026-09-06、2 回目の手直し）。
                見出しと保存列は重ねずに上下へ並べ、この本文が残りの高さを受け取る。
                以前は見出しを `sticky; top`、保存列を `sticky; bottom` で **中身の上に
                重ねて**いたので、保存列が育つ年（錨のない年は説明文＋ボタン 2 つで
                103px）には、あいだの帯が 20px しか残らず **名前欄がどのスクロール位置
                でもマウスで押せなかった**（教訓 5.61 の再々発）。重ねない作りなら、
                保存列がいくら育っても本文がその上に残る。 */}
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
                {...(props.paletteThemes ? { paletteThemes: props.paletteThemes } : {})}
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
                // 下書きの作り直しは編集対象（`propertyEditorKey`）が変わったときだけ。パネルが
                // 下書きを持つので、ここは key で閲覧/編集の一時状態だけ捨てる（教訓 5.2）。
                key={`${String(targetFeatureId ?? 'none')}-${String(effectiveAnchorId ?? '')}`}
                feature={feature}
                editable={editable}
                draft={draft.values.detailDocument}
                onDraftChange={patchDetailDocument}
                textHistoryKey={textHistory.key}
              />

              {/* **削除の入口 B**（設計書 §A.3 / 増分 7 の中身 5）。「すべての年から削除」は
                  取り返しがつかないので **畳んだ節の中**へ下ろす ―― 目立つ位置に置くのは
                  「この年で終了する」（入口 A、上の存続期間の行の隣）のほうである。
                  N-03 / K-6: このボタンだけが権限の関門を素通りしていて表示専用でも押せた。 */}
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

/** The guidance message for a non-editable decision (FR-83). */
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
