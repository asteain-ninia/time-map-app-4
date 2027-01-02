// 画面とセッションの状態を持つ Zustand のストア。いまの不変なルート状態（ドメイン）への参照も持つ。
// Canvas はこのストアだけを購読し、React の描画を通らない。`zustand/vanilla` で作るので React に
// 依存しない。
//
// ここではしないこと:
// - ドメインの変更。コマンドが作った新しいルート状態と結果を受け取り、選択を決め直すだけである。
// - その年に存在するかの判定。外から渡された関数（existence.ts）を呼ぶ。
// - 描きかけの保持。各ツールの側が持つ。

import { createStore, type StoreApi } from 'zustand/vanilla';

import type { CommandResult } from '../../domain/command/result';
import type { AnchorId, FeatureId, VertexId } from '../../domain/ids';
import {
  EMPTY_SELECTION,
  IDLE_TRANSIENT,
  type ExistenceAtTime,
  type NextTargetPreference,
  type SelectionState,
  replaceVertices,
  reresolveAfterStructureChange,
  revalidateForDisplay,
  revalidateForTimeMove,
  revalidateAfterEdit,
  withActiveFeature,
  selectActiveFeature,
  withoutVertexSet,
} from '../../domain/selection';
import {
  cancelDraft as surveyCancelDraftTransition,
  clearSurvey as surveyClearTransition,
  clickPoint as surveyClickPointTransition,
  disableSurveyMode,
  enableSurveyMode,
  forgetRemovedSurveyLine,
  initialSurveyState,
  removeSurveyLine as surveyRemoveLineTransition,
  restoreRemovedSurveyLine,
  updateHover as surveyUpdateHoverTransition,
  type SurveyState,
} from '../../domain/survey/index';
import type { WorldCoordinate } from '../../domain/coordinate';
import { getCalendar, type Calendar } from '../../domain/time/calendar';
import { timePointKey } from '../../domain/anchor-id';
import { compareNormalized, normalize } from '../../domain/time/normalized';
import { type TimePoint, timePointYear } from '../../domain/time/time-point';

import {
  DEFAULT_FILTER_STATE,
  clearEmphasis,
  clearIndividualOverrides,
  reconcileToLiveFeatures,
  setDepthThreshold,
  setFeatureEmphasized,
  setIndividualHidden,
  setKindEmphasized,
  setEmphasizedDepth,
  setKindLabelToggle,
  setKindVisible,
  setOpacity,
  type FeatureKindAxis,
  type FilterState,
  type KindLabelToggle,
} from '../discovery/index';
import {
  DEFAULT_LEDGER_STATE,
  reconcileLedgerToLive,
  toggleExpanded as toggleLedgerExpandedRule,
  withRevealed as withLedgerRevealed,
  toggleMarked as toggleLedgerMarkedRule,
  withMarked as withLedgerMarked,
  clearMarked as clearLedgerMarked,
  type LedgerMode,
  type LedgerState,
} from '../discovery/ledger-state';
// `mode` の導出式。barrel（`../shell/index`）から読むと、ストアを読むモジュールまで引き込んで循環
// 参照になる。
import { modeForTool, toolShowsVertexHandles } from '../shell/tools';
// 上と同じ理由で、モジュールを直接読む。
import { clampToRange } from '../timeline/time-display';

import type { ExistenceResolver } from './existence';
import { ALWAYS_PRESENT_RESOLVER } from './existence';
import { createUnshareSuppression } from '../../domain/editing/unshare-suppression';
import type { DisplayGrabbabilityResolver } from './grabbability';
import {
  type AppSettingKey,
  type AppSettings,
  type ProjectSettingKey,
  type ProjectSettings,
  type SettingsScope,
  SETTINGS_SCOPE,
  classifySettingKey,
  clampRenderFps,
  DEFAULT_APP_SETTINGS,
  DEFAULT_PROJECT_SETTINGS,
  DEFAULT_TIMELINE_MAX,
  DEFAULT_TIMELINE_MIN,
} from './settings';
import { isProjectNoOp } from '../settings/diff';
import {
  type ActiveFeature,
  type Camera,
  type DisplayControl,
  type DisplayFocus,
  type EditMode,
  type SnapSettings,
  type ToolId,
  type VertexSelectionContext,
  clampSnapTolerancePx,
  DEFAULT_CAMERA,
  DEFAULT_DISPLAY_CONTROL,
  DEFAULT_SNAP_SETTINGS,
  EDIT_MODE,
  NO_DISPLAY_FOCUS,
  vertexSelectionContextOf,
} from './session';

/** 年を動かした経路。選択の見直しは経路によらず同じなので、これで分けない。 */
export const TIME_CHANGE_SOURCE = {
  NumericJump: 'numericJump',
  AnchorSync: 'anchorSync',
  Playback: 'playback',
  /** 設定で表示年の範囲が変わり、現在の年が補正されたことを表す。確認処理には通知するだけで、変更は止められない。 */
  RangeClamp: 'rangeClamp',
} as const;

export type TimeChangeSource =
  (typeof TIME_CHANGE_SOURCE)[keyof typeof TIME_CHANGE_SOURCE];

/**
 * 利用者の操作で年を移動するための関数型。シグネチャは {@link SessionStore.setCurrentTime} と
 * 同じ。合成ルートが渡す実体は時刻レールの 1 本（`Timeline` の `moveTimeRef`）で、移動したことを
 * 状態行に表示する。渡されていないコンポーネントはストアの `setCurrentTime` を直接呼ぶ。
 */
export type MoveTime = (
  time: TimePoint, source: TimeChangeSource, andThen?: () => void, options?: TimeMoveOptions,
) => void;

/** 設定変更の通知。購読側は変わったキーと適用範囲を見て、自分に関係するものだけを反映する。 */
export interface SettingsChange {
  readonly scope: SettingsScope;
  readonly key: ProjectSettingKey | AppSettingKey;
}

export interface TimeMoveOptions {
  /** 最後の承認を受け、年を動かす直前に実行する。 */
  readonly beforeMove?: () => void;
  /** 道具の破棄などの後始末。移動先の操作の続きとは別に保持する。 */
  readonly afterMove?: () => void;
  /** 右欄の確認で移動を取りやめたときの続き。道具の取りやめとは別。 */
  readonly onNavigationKept?: () => void;
  /**
   * 移動と一緒に選ぶ地物。選択は年と同時に書き換える。後から選ぶと、年の移動だけでは入力を
   * 失わないときに、右サイドバーの確認より先に年が動く。
   */
  readonly selectAfterMove?: FeatureId;
  /** 移動後に右サイドバーが選ぶ歴史の錨の行。右サイドバーの確認の判定にだけ使う。 */
  readonly anchorRowAfterMove?: AnchorId;
}

/** 年・選択を変更した後の状態。右サイドバーの入力が失われるかどうかを、これで判定する。 */
export interface NavigationDestination {
  readonly time: TimePoint;
  readonly selection: SelectionState;
  /** 右サイドバーが選ぶ歴史の錨の行。無ければ、今の行のまま。 */
  readonly anchorRow?: AnchorId | undefined;
}

/**
 * 時刻の変更を差し止める判定処理。真を返すと差し止める。`andThen` は移動の後続処理（一覧の行の
 * 選択など）で、差し止めたらこの処理側で預かる。`source` が `RangeClamp` のときは止められない（戻り
 * 値は参照しない）。
 */
export type TimeChangeGate = (
  time: TimePoint,
  source: TimeChangeSource,
  andThen?: () => void,
  options?: TimeMoveOptions,
) => boolean;

/** 年・選択を動かす前の最後の確認。道具の確認が済んでから呼ぶ。 */
export type ReplaceNavigationTime = (
  time: TimePoint, source: TimeChangeSource, andThen?: () => void, options?: TimeMoveOptions,
) => void;

export interface NavigationDraftGate {
  readonly waiting: () => boolean;
  /** 年の確認中なら、つまみを動かし続けた先の年と後続処理を受け取る。選択だけの確認なら何もしない。 */
  readonly replaceTime: ReplaceNavigationTime;
  readonly ask: (
    destination: NavigationDestination, commit: () => void,
    onKept?: () => void, replaceTime?: ReplaceNavigationTime,
  ) => boolean;
}

/** 破棄を承認したときだけ、捨てた内容を続きへ渡せる。 */
/**
 * 承認だけを先に取る処理は、後の確認まで描きかけを保持する。approvedDiscard はその描きかけの
 * 同一性を確認した呼び出し元が、最終確定時に一度だけ呼ぶ。
 */
export type DraftContinuation = (discardedDraft?: string, approvedDiscard?: () => void) => void;

/**
 * 操作の前に、ツールの未完了の入力があるかを確認する判定処理。真を返すと `proceed` を預かる
 * （［破棄する］で呼び、［続ける］では呼ばない）。確認が不要なら偽を返す。
 */
type DraftGateReason = 'select' | 'tool' | 'action' | 'lock';
export type DraftGate = (proceed: DraftContinuation, retainTool: boolean, reason?: DraftGateReason, approvalOnly?: boolean) => boolean;

export interface SessionStoreState<S> {
  /** いまの不変なルート状態への参照。コマンドの確定・取り消し・読み込みで丸ごと入れ替わる。 */
  readonly domain: S;

  /** 選択のただ 1 つの元。変更はすべてここを通る。 */
  readonly selection: SelectionState;
  /** `selection.activeFeature` の写し。直接書かない。 */
  readonly activeFeature: ActiveFeature;
  /** `selection` の頂点と所有地物の写し。直接書かない。 */
  readonly vertexSelection: VertexSelectionContext | null;

  readonly mode: EditMode;
  readonly activeTool: ToolId | null;
  /** 現在のツールの切り替えが、ツールバーで同じツールを解除した操作なら、そのツール。保存しない。 */
  readonly toolbarOffTool: ToolId | null;
  /**
   * 重なりの解決の後に、同じツールへ戻したところか（選択を渡して `setActiveTool` を呼んだとき）。戻したときは、
   * 選択している地物をツールの最初の対象にしない（`shell/tool-initial-target.ts`）。保存しない。
   */
  readonly toolResumed: boolean;

  /**
   * グリッドの表示の、このセッションだけの上書き。`null` ならプロジェクト設定
   * `gridVisible`に従う。
   *
   * 閲覧のみでもグリッドを消せるように、プロジェクト設定とは別に持つ。保存ファイルに書かず、
   * 未保存にもしない。保存する既定値は設定のダイアログだけが変える。
   */
  readonly gridVisibleOverride: boolean | null;
  /**
   * 赤道・0 度・180 度の強調を見せるか。`gridVisibleOverride` と同じく、保存せず、
   * 未保存にもしない。
   */
  readonly gridEmphasisVisible: boolean;

  /**
   * 作図中の吸着の設定。保存せず、未保存にもしない。
   *
   * 頂点を引きずって共有にするときの `appSettings.snapDistancePx`（50px）とは分ける。作図では
   * クリックのたびに効くので、50px だと実データの地図の 52〜73% が吸着の範囲に入る
   * （`scripts/measure-snap-tolerance.ts`）。
   */
  readonly snapSettings: SnapSettings;

  readonly currentTime: TimePoint;
  readonly lastTimeChangeSource: TimeChangeSource | null;
  readonly timelineMin: TimePoint;
  readonly timelineMax: TimePoint;

  readonly camera: Camera;
  /** 表示の中心の経度。 */
  readonly centerLon: number;

  /** 階層の深さとフォーカス。`mode`・ツール・選択とは独立で、互いのセッターが相手を書き換えない。 */
  readonly displayControl: DisplayControl;

  /**
   * 測量の状態。`mode`・ツール・選択とは独立で、保存せず、未保存にもしない。読み込み・新規で
   * 捨てる。
   */
  readonly survey: SurveyState;

  /**
   * 表示条件（種別・深さ・個別の非表示・不透明度・強調）。見え方だけを変える。保存せず、
   * 未保存にもしない。読み込み・新規で捨てる。
   */
  readonly filter: FilterState;

  /**
   * 一覧の母集団・並べ方・絞り込み・展開。一覧、検索して移動、所属変更の確定、地図の右クリックが
   * 同じ状態を読み書きするので、一覧の React state には置かない。保存せず、読み込み・新規で
   * 捨てる。
   */
  readonly ledger: LedgerState;
  /**
   * 取り消し／やり直しが起きた回数。
   *
   * 確認の答えを待つ操作（`shell/deferred-intent.ts`）と共有解除の抑止が、待つ間に取り消しが
   * 起きたかを見る。
   */
  readonly undoRedoNonce: number;
  /**
   * ファイルの読み込みが進行中か。真の間は文書を変更する操作を拒否する。反映（
   * {@link SessionStoreActions.reflectLoadedProject}）と同じ書き込みで偽に戻る。
   * 中断・失敗したときは `FileOpsController` が戻す。
   */
  readonly documentLoadActive: boolean;
  /**
   * プロジェクトを読み込んだ、または新規作成した回数。変わったら一覧のスクロールを先頭へ戻す
   * （スクロール位置は画面側が持つので、読み込みでは消えない）。
   */
  readonly projectLoadNonce: number;

  readonly projectSettings: ProjectSettings;
  readonly appSettings: AppSettings;
  /**
   * アプリ全体設定をアプリ側の設定ファイルから読み終えたか。読み終わるまでは既定値で動く。
   * 初回起動のガイドは読み終わるまで出さない（「今後表示しない」を押した人に
   * 一瞬表示されないようにするため）。true に設定するのは
   * {@link SessionStoreActions.hydrateAppSettings} だけ。
   */
  readonly appSettingsHydrated: boolean;
  /** 最後の保存からプロジェクトの内容が変わったか。アプリ全体設定の変更では立てない。 */
  readonly projectDirty: boolean;
  /** 直前の設定の変更。 */
  readonly lastSettingsChange: SettingsChange | null;
}

export interface SessionStoreActions<S> {
  /** 保存・購読の対象ではない、この編集セッションの共有解除メモ。 */
  getUnshareSuppression(): ReturnType<typeof createUnshareSuppression>;
  /**
   * ルート状態を差し替え、結果から選択を決め直す。次に操作する対象（結合の結果など）が分かっている
   * 場合は、呼び出し側が `preference` で渡す。
   */
  applyCommandResult(
    nextDomain: S,
    result: CommandResult,
    preference?: NextTargetPreference,
  ): void;
  /**
   * 取り消し・やり直しの 1 手を反映する。{@link applyCommandResult} との違いは、未保存かどうかを
   * 保存済みの基準と比べて決め直すことだけである。一度も保存していなければ未保存のままにする。
   */
  applyUndoRedoResult(
    nextDomain: S,
    result: CommandResult,
    preference?: NextTargetPreference,
  ): void;
  /**
   * 背景地図の画像のバイト列が、差し替えの確定・取り消し・やり直しで入れ替わったことを記録する。
   * バイト列はルート状態の外にあり、ルートの比較では分からない。`matchesSaved` が真（保存済みの
   * 画像へ戻った）なら記録を消して、未保存かどうかを計算し直す。
   */
  markBaseMapBytesDirty(matchesSaved?: boolean): void;

  setActiveFeature(featureId: FeatureId | null): void;
  /** 頂点の選択を置き換える。 */
  replaceVertexSelection(ownerFeatureId: FeatureId, vertexIds: Iterable<VertexId>): void;
  /** 選択（地物と頂点）をすべて外す。 */
  clearSelection(): void;
  /**
   * 選択をそのまま戻す。確定後に同じツールへ戻すとき、{@link setActiveTool} で変わった選択を元へ
   * 戻すのに使う。
   */
  restoreSelection(selection: SelectionState): void;

  /**
   * 編集ロックの切り替え。ツールを使うときの `mode` は {@link setActiveTool} が導くので、
   * 画面はこれを並べて呼ばない。
   */
  setMode(mode: EditMode): void;
  /**
   * ツールを使い始める・外す。選択は持ち越す。
   *
   * `preserveSelection` を渡すと、ツールの切り替えと同じ書き込みでその選択にする。重なりの解決の
   * 後にツールを一度外して戻すとき、途中で選択の空いた状態を購読側に見せないためである。
   */
  setActiveTool(tool: ToolId | null, preserveSelection?: SelectionState, source?: 'toolbar'): void;

  /**
   * `andThen` は「年を変更してから実行する」後続処理。年の変更後（同じ年ならそのまま）に
   * 実行される。差し止め判定に止められた場合は実行されず、判定側で保持して［破棄する］の操作と
   * 同時に実行する。呼び出し側は**後続処理をこの関数の外に書かない**（年の変更だけ止まって
   * 後続処理だけが実行されてしまう）。
   */
  setCurrentTime(time: TimePoint, source: TimeChangeSource, andThen?: () => void, options?: TimeMoveOptions): void;
  /**
   * 年の変更を差し止める確認処理を追加する。真を返すと変更は無かったことになり、選択の
   * 見直しもしない。同じ年への書き込みは止めない。戻り値は確認処理を解除する関数。
   */
  addTimeChangeGate(gate: TimeChangeGate): () => void;
  /** 道具の確認の後で、動く前に右欄の入力を確認する。 */
  setNavigationDraftGate(gate: NavigationDraftGate): () => void;
  /** 地図の利用者入力による選択。確定後の選択の書き戻しとは区別する。 */
  requestSelection(selection: SelectionState, andThen?: () => void): void;
  /**
   * 「別の地物を選んで、ツールを切り替える」のように、ツールの切り替えと一緒にほかの状態も
   * 変更する処理を通す。確認が必要な下書きがあれば［破棄する］が選ばれてから、無ければその場で
   * 実行する。先に変更してから戻す方式では、選択まで戻しきれない。
   */
  runAfterDraftSettled(proceed: DraftContinuation, retainTool?: boolean, reason?: DraftGateReason, approvalOnly?: boolean): void;
  /** {@link runAfterDraftSettled} の確認処理を足す（`shell/useDraftGate`）。戻り値は取り外す関数。 */
  addDraftGate(gate: DraftGate): () => void;
  /**
   * ツールの「描きかけを捨てますか」の確認が開いているか（更新するのは `shell/useDraftTimeGate`）。右
   * サイドバーの入力を捨てる前の確認は、これが閉じるまで表示しない。この確認への回答で選択が元へ戻れば、
   * サイドバー側の確認は不要になる。
   */
  readonly draftConfirmOpen: boolean;
  setDraftConfirmOpen(open: boolean): void;
  /** 読み込みの始まりと終わりを知らせる（持ち主は `FileOpsController`）。 */
  setDocumentLoadActive(active: boolean): void;
  /**
   * 文書を変える処理が必ず通る停止判定。読み込み中なら、断ったことを知らせて真を返す（呼ぶ側は
   * 何もせず帰る）。履歴はストアの外にあるので、履歴を進める前に `recordCommand` も呼ぶ。
   */
  refuseEditDuringLoad(): boolean;
  /** 断ったことを聞く口を足す（状態行へ出す `App`）。戻り値は取り外す関数。 */
  addLoadRefusalListener(listener: () => void): () => void;
  setTimelineRange(min: TimePoint, max: TimePoint): void;

  updateCamera(patch: Partial<Camera>): void;

  /** 表示する階層の深さ（全体）。 */
  setGlobalDepth(depth: number): void;
  /** フォーカスした地物の中の深さ。 */
  setFocusDepth(depth: number): void;
  /** フォーカスした地物を強調するか。 */
  setFocusEmphasize(emphasize: boolean): void;
  /** フォーカスを丸ごと置き換える。 */
  setDisplayFocus(focus: DisplayFocus): void;
  /** フォーカスを外す。 */
  clearDisplayFocus(): void;

  /**
   * 測量を始める。地図を覆う入力の層を 1 つに保つため、同じ書き込みでツールを外す。
   * 選択と確定した線は保つ。
   */
  surveyEnable(): void;
  /** 測量を終える。描きかけだけを捨て、確定した線は残す。 */
  surveyDisable(): void;
  /** 測量のクリック。1 点目で始点、2 点目で線を確定する。 */
  surveyClickPoint(point: WorldCoordinate): void;
  /** 測っている途中の線の終点を動かす。 */
  surveyUpdateHover(point: WorldCoordinate): void;
  /** 測っている途中の線をやめる。確定した線は残す。 */
  surveyCancelDraft(): void;
  /**
   * 測量の結果（確定線＋下書き）を **全部一度に** 消す唯一の経路（［測量結果をクリア］）。
   * 1 本だけ消すのは {@link surveyRemoveLine}。
   */
  surveyClear(): void;
  /**
   * 確定した線を 1 本だけ消す。測っている途中の始点には触らない。無い id なら何もしない（同じ
   * 参照のまま）。消した線は `survey.removed` に記録し、{@link surveyRestoreRemovedLine} で戻せる。
   */
  surveyRemoveLine(lineId: number): void;
  /** 直前に消した線を元の位置へ戻す。戻したら真。 */
  surveyRestoreRemovedLine(): boolean;

  setFilterKindVisible(axis: FeatureKindAxis, visible: boolean): void;
  setFilterDepthThreshold(threshold: number | null): void;
  setFilterOpacity(opacity: number): void;
  /** 地物を 1 つ非表示にする・戻す。 */
  setFeatureHidden(featureId: FeatureId, hidden: boolean): void;
  /** 個別の非表示をすべて解除する。 */
  showAllHiddenFeatures(): void;
  setFilterKindEmphasized(axis: FeatureKindAxis, emphasized: boolean): void;
  setFeatureEmphasized(featureId: FeatureId, emphasized: boolean): void;
  /** 強調をすべて解除する。 */
  clearAllEmphasis(): void;
  /** 種別の札（「島国」「州」など）ごとの 3 つの切り替え。 */
  setKindLabelToggle(kindLabel: string, toggle: KindLabelToggle, on: boolean): void;
  /** この深さまでを強調する。`null` で解除。 */
  setFilterEmphasizedDepth(depth: number | null): void;

  setLedgerMode(mode: LedgerMode): void;
  setLedgerTree(tree: boolean): void;
  setLedgerQuery(query: string): void;
  /**
   * 展開を 1 件切り替える。**いま開いているか**は呼び出し側（画面の三角）が渡す。絞り込み中は
   * 「一致した子の先祖を自動で開く」が効いているので、`expanded` の有無だけでは開閉が決まらない。
   */
  toggleLedgerExpanded(featureId: FeatureId, expandedNow: boolean): void;
  /**
   * 指定の地物を展開する（Ctrl+P / 右クリックから 1 件を表示するとき）。**利用者が自分で
   * 展開したものとは別に記録する**（`LedgerState.revealed`）ので、絞り込み条件に合わない子項目は
   * 表示されない。
   */
  expandLedgerPath(featureIds: Iterable<FeatureId>): void;

  /** 印を 1 件切り替える。選択（`activeFeature`）は動かさない。 */
  toggleFeatureMark(featureId: FeatureId): void;
  /** 印を置き換える（「その全下位領域を対象にする」など、まとめて立てるとき）。 */
  setFeatureMarks(featureIds: Iterable<FeatureId>): void;
  clearFeatureMarks(): void;

  updateProjectSetting<K extends ProjectSettingKey>(key: K, value: ProjectSettings[K]): void;
  /**
   * グリッドの表示の、このセッションだけの上書き。`null` で外す
   * （{@link SessionStoreState.gridVisibleOverride}）。
   */
  setGridVisibleOverride(next: boolean | null): void;
  setGridEmphasisVisible(next: boolean): void;
  /** 作図中の吸着の設定を部分的に更新する。 */
  setSnapSettings(patch: Partial<SnapSettings>): void;
  /**
   * 表示年の範囲の両端を 1 回の書き込みで変える。1 つずつ書くと、範囲を丸ごと
   * 後ろへずらしたときに途中で逆転し、{@link deriveTimelineState} が例外を投げる。最小 <
   * 最大は呼ぶ側が確かめておく。
   */
  setProjectTimelineRangeYears(minYear: number, maxYear: number): void;
  /**
   * 時間軸の範囲をこの 2 つの年にしたら、いまの年が範囲の外へ出て補正されるか。設定を確定する
   * **前に**聞くための読み口で、何も書かない。補正そのもの（`deriveTimelineState`）と同じ計算を
   * 通す。範囲として成り立たない値（最小 ≧ 最大、数でない）は偽 ―― 確定の検証が先に断る。
   */
  timeRangeMovesCurrentTime(minYear: number, maxYear: number): boolean;
  /**
   * アプリ全体設定を 1 つ変更する。プロジェクトは未保存にしない。`lastSettingsChange` を見て
   * `app-settings-sync` が設定ファイルへ書く。
   */
  updateAppSetting<K extends AppSettingKey>(key: K, value: AppSettings[K]): void;
  /**
   * アプリの設定ファイルから読んだアプリ全体設定を反映する（書き込みに失敗して元へ戻すときも）。
   * 利用者の変更ではないので `lastSettingsChange` を立てず、書き戻しも起きない。
   */
  hydrateAppSettings(settings: AppSettings): void;
  /**
   * 読み込み・新規の反映。ルート状態・設定・時間軸の範囲と年を 1 回の書き込みで入れ替える。
   * 範囲が不正なら例外を投げ、何も変えない。反映した内容が保存済みの基準になる。省いた設定は今の
   * 値を保つ。
   */
  reflectLoadedProject(
    nextDomain: S,
    settings: {
      readonly projectSettings?: ProjectSettings;
      /** 反映する内容がどのファイルにも無い。真なら保存済みの基準を作らず、未保存で始める。 */
      readonly notOnDisk?: boolean;
    },
  ): void;
  /** 保存できたので、今の内容を保存済みの基準にする。 */
  markProjectSaved(): void;
  /**
   * 保存の書き込みが終わったが、書いている間に内容が変わっていたときの処理。書いた内容を
   * 保存済みの基準にし、今の内容と比べて未保存かどうかを決め直す。基準を更新しないと、
   * 書き込み前の内容へ取り消したときに、ディスクと違うのに未保存でなくなる。
   */
  markProjectWritten(written: {
    readonly domain: S;
    readonly projectSettings: ProjectSettings;
  }): void;
}

export type SessionStore<S> = SessionStoreState<S> & SessionStoreActions<S>;

// 選択の規則は `domain/selection` だけが持つ。ストアは `SelectionState` を丸ごと持ち、読み取り用の
// 写しを下の関数で毎回一緒に作るので、食い違わない。

interface SelectionPatch {
  readonly selection: SelectionState;
  readonly activeFeature: ActiveFeature;
  readonly vertexSelection: VertexSelectionContext | null;
}

/**
 * ツールを切り替えたあとに残す選択。地物の選択と印は保ち、掴んでいる途中の状態は捨てる。頂点の
 * 選択を残すかは {@link keepVertexRule} が決める。
 */
function selectionAcrossToolSwitch(selection: SelectionState): SelectionState {
  return selection.transient === IDLE_TRANSIENT
    ? selection
    : { ...selection, transient: IDLE_TRANSIENT };
}

/**
 * 頂点を表示しないツールの間は、頂点の選択を持たない。見えない頂点が選ばれていると、Deleteがそれを
 * 消してしまう。ストアのすべての書き込み処理で適用するため、経路によらず成り立つ。
 */
function keepVertexRule<T extends Partial<SelectionPatch> & { readonly activeTool?: ToolId | null }>(
  state: { readonly selection: SelectionState; readonly activeTool: ToolId | null },
  patch: T,
): T | (T & SelectionPatch) {
  const selection = patch.selection ?? state.selection;
  if (selection.vertexIds.size === 0 && selection.vertexOwner === null) return patch;
  const tool = patch.activeTool !== undefined ? patch.activeTool : state.activeTool;
  if (toolShowsVertexHandles(tool)) return patch;
  return { ...patch, ...selectionPatch(withoutVertexSet(selection)) };
}

/**
 * `activeTool` を書くときは必ずこれを使い、`mode` も一緒に導く。`mode` を書き忘れると、画面は
 * 「選択」なのに内部は「追加」のままになり、選ぶことも追加することもできなくなる。
 */
function toolPatch(
  state: { readonly mode: EditMode },
  tool: ToolId | null,
  toolbarOffTool: ToolId | null = null,
  resumed = false,
): Pick<SessionStoreState<unknown>, 'activeTool' | 'mode' | 'toolbarOffTool' | 'toolResumed'> {
  // 編集ロックがオンの間はツールを使わせない。`activeTool` だけが入ると編集の画面が開いてしまう。
  const locked = state.mode === EDIT_MODE.View;
  const next = locked ? null : tool;
  return { activeTool: next, mode: modeForTool(locked, next), toolbarOffTool, toolResumed: resumed && next !== null };
}

/**
 * 直前に消した測量の線の記録を捨てる差分。このあとの Ctrl+Z は地物の取り消しに戻る。
 * 記録が無ければ空を返し、 `survey` の参照を変えない（測量の層を描き直さない）。
 */
function forgetRemovedSurveyPatch(state: {
  readonly survey: SurveyState;
}): { readonly survey?: SurveyState } {
  const next = forgetRemovedSurveyLine(state.survey);
  return next === state.survey ? {} : { survey: next };
}

function selectionPatch(selection: SelectionState): SelectionPatch {
  return {
    selection,
    activeFeature: selection.activeFeature,
    vertexSelection: vertexSelectionContextOf(selection),
  };
}

/**
 * 読み込み・新規のときの表示の深さ。全体の深さは保ち、前のプロジェクトの地物を指す
 * フォーカスだけを外す。外すものが無ければ同じ参照を返す（表示の計算の使い回しが参照で
 * 判定するため）。
 */
function clearedFocusControl(dc: DisplayControl): DisplayControl {
  if (
    dc.focus.originId === NO_DISPLAY_FOCUS.originId &&
    dc.focus.depth === NO_DISPLAY_FOCUS.depth &&
    dc.focus.emphasize === NO_DISPLAY_FOCUS.emphasize
  ) {
    return dc;
  }
  return { ...dc, focus: NO_DISPLAY_FOCUS };
}

/** フォーカスした地物が確定で消えていたら、フォーカスを外す。変わらなければ同じ参照を返す。 */
function focusControlAfterStructureChange(
  dc: DisplayControl,
  result: CommandResult,
): DisplayControl {
  if (dc.focus.originId === null) return dc;
  if (!result.deleted.has(dc.focus.originId)) return dc;
  return clearedFocusControl(dc);
}

/** 注入された判定関数を、選択の見直しが受け取る形に合わせる。 */
function existenceAtTime(
  existence: ExistenceResolver,
): ExistenceAtTime<TimePoint> {
  return {
    featureExistsAt: (featureId, time) =>
      existence.featureExistsAt(featureId, time),
    vertexExistsAt: (ownerFeatureId, vertexId, time) =>
      existence.vertexExistsAt(ownerFeatureId, vertexId, time),
    ...(existence.featureExistsInAnyYear === undefined
      ? {}
      : { featureExistsInAnyYear: existence.featureExistsInAnyYear }),
    ...(existence.confirmedCornerForTimeMove === undefined
      ? {}
      : { confirmedCornerForTimeMove: existence.confirmedCornerForTimeMove }),
    ...(existence.sameCornerVertexId === undefined
      ? {}
      : { sameCornerVertexId: existence.sameCornerVertexId }),
  };
}

/**
 * プロジェクト設定から、時間軸の範囲・範囲に収めた年・見直した選択を導く。範囲を
 * 導くのはここだけである。呼び出し側は設定と同じ書き込みで反映する。最小 < 最大は呼び出し側が
 * 確認しておく。逆転していたら例外を投げる。
 */
interface TimelineDerivation extends SelectionPatch {
  readonly timelineMin: TimePoint;
  readonly timelineMax: TimePoint;
  readonly currentTime: TimePoint;
}

function deriveTimelineState(
  effectiveProject: ProjectSettings,
  currentTime: TimePoint,
  selection: SelectionState,
  existence: ExistenceResolver,
  calendar: Calendar,
  // 範囲の補正で年が動くと表示も変わるので、表示に合わせた選択の見直しもする。
  displayHeal: (sel: SelectionState, time: TimePoint) => SelectionState,
): TimelineDerivation {
  const timelineMin = timePointYear(effectiveProject.timelineMinYear);
  const timelineMax = timePointYear(effectiveProject.timelineMaxYear);
  // 黙って丸めると、逆転した範囲の中で何も表示されなくなる。検証を忘れた呼び出し側に気づけるよう
  // 止める。
  if (compareNormalized(
    normalize(timelineMin, calendar),
    normalize(timelineMax, calendar),
  ) >= 0) {
    throw new Error(
      `deriveTimelineState: inverted timeline range — timelineMinYear ` +
        `(${String(effectiveProject.timelineMinYear)}) must be < timelineMaxYear ` +
        `(${String(effectiveProject.timelineMaxYear)}); the range must be ` +
        `validated (validateProjectSettings) before it reaches the store.`,
    );
  }
  const clampedTime = clampToRange(
    currentTime,
    timelineMin,
    timelineMax,
    calendar,
  );
  // 範囲の補正で年が動いたときも、選んでいる地物は保つ。
  const revalidated = revalidateForTimeMove(
    selection,
    clampedTime,
    existenceAtTime(existence),
    currentTime,
  );
  const healed = displayHeal(revalidated, clampedTime);
  return {
    timelineMin,
    timelineMax,
    currentTime: clampedTime,
    ...selectionPatch(healed),
  };
}

export interface CreateSessionStoreOptions<S> {
  readonly initialDomain: S;
  /** その年に存在するかの判定。省くと、いつも存在するとみなす。 */
  readonly existence?: ExistenceResolver;
  /** 取り消しを知らせる前に、戻す先のルート状態で頂点の参照を調べるための判定。 */
  readonly existenceForDomain?: (domain: S) => ExistenceResolver;
  /**
   * ルート状態の値の比較。取り消し・やり直しの後に未保存かどうかを決めるのに使う。コマンドが作り
   * 直したルートは、同じ値でも参照が違うため要る。省くと参照で比べる。
   */
  readonly domainEquals?: (a: S, b: S) => boolean;
  /**
   * 今の表示で頂点を所有する地物を取得する関数。表示を変える入力（深さ・フォーカス・年・ルート
   * 状態）が変わるたびに、頂点の選択を見直すのに使う。省くと見直さない。
   */
  readonly grabbability?: DisplayGrabbabilityResolver;
  /**
   * プロジェクトにある全部の地物の id（年によらない）。表示条件と一覧の展開から、
   * 無くなった地物の id を消すのに使う。確定の後に呼ぶ。省くと消さない。
   */
  readonly liveFeatureIds?: () => ReadonlySet<FeatureId>;
  /**
   * ルート状態に入っているプロジェクト設定を読む。設定やパレットの変更はコマンドがルート状態へ
   * 書くので、確定・取り消し・やり直しのたびにストアの設定へ写す。省くと写さない。
   */
  readonly readDomainProjectSettings?: (domain: S) => ProjectSettings;
  /** 年を範囲に収めるときに使う暦。省くとグレゴリオ暦。 */
  readonly calendar?: Calendar;
  /**
   * 真なら、起動直後の内容を保存済みの基準にする。編集を取り消して起動直後の内容へ戻ったときに、
   * 未保存でなくなるようにするためである。偽なら、一度も保存していない扱いで始める。
   */
  readonly initialDomainIsSaved?: boolean;
  readonly initial?: Partial<
    Pick<
      SessionStoreState<S>,
      | 'activeFeature'
      | 'vertexSelection'
      | 'mode'
      | 'activeTool'
      | 'currentTime'
      | 'camera'
      | 'centerLon'
      | 'displayControl'
      | 'filter'
      | 'projectSettings'
      | 'appSettings'
    >
  >;
}

export function createSessionStore<S>(
  options: CreateSessionStoreOptions<S>,
): StoreApi<SessionStore<S>> {
  const existence = options.existence ?? ALWAYS_PRESENT_RESOLVER;
  const grabbability = options.grabbability;
  const liveFeatureIds = options.liveFeatureIds;
  const readDomainProjectSettings = options.readDomainProjectSettings;
  const calendar = options.calendar ?? getCalendar('gregorian');
  // 年の変更を差し止める確認処理。
  const timeChangeGates = new Set<TimeChangeGate>();
  let navigationDraftGate: NavigationDraftGate | null = null;
  // ツールを切り替える前に、描きかけをどうするか確かめる確認処理。
  const draftGates = new Set<DraftGate>();
  const unshareSuppression = createUnshareSuppression();
  // 読み込み中に操作を断ったことを聞く口。
  const loadRefusalListeners = new Set<() => void>();
  // `setCurrentTime` が確認処理を通したあとの書き込み中（出口でもう一度知らせないため）。
  let committingTimeMove = false;
  const domainEquals = options.domainEquals ?? Object.is;
  const init = options.initial ?? {};

  // 今の表示に合わせて頂点の選択を見直す。関数が渡されていなければ何もしない。
  const revalidateDisplay = (
    selection: SelectionState,
    time: TimePoint,
    control: DisplayControl,
    filter: FilterState,
  ): SelectionState =>
    grabbability === undefined
      ? selection
      : revalidateForDisplay(selection, grabbability.displayOwnersAt(time, control, filter));

  // 保存済みの基準になるルート状態。一度も保存していなければ `null` で、取り消しても
  // 未保存のままになる。
  let savedDomain: S | null = null;

  // 保存済みの基準になるプロジェクト設定。`savedDomain` と必ず一緒に書く。設定を比べないと、
  // 設定だけを変えたあとの取り消しで未保存でなくなってしまう。
  let savedProjectSettings: ProjectSettings | null = null;

  // 最後の保存から、背景地図の画像のバイト列が変わったか。バイト列はルート状態の外にあり、
  // `domainEquals` では分からない。保存・読み込み・新規で解除する。取り消し・やり直しでは解除しない
  // （保存するまでファイルと違う）。
  let baseMapBytesDirtySinceSave = false;

  if (options.initialDomainIsSaved === true) {
    savedDomain = options.initialDomain;
    savedProjectSettings = init.projectSettings ?? DEFAULT_PROJECT_SETTINGS;
  }

  let initialSelection: SelectionState = EMPTY_SELECTION;
  if (init.activeFeature != null) {
    initialSelection = withActiveFeature(initialSelection, init.activeFeature);
  }
  if (init.vertexSelection != null) {
    initialSelection = replaceVertices(
      initialSelection,
      init.vertexSelection.ownerFeatureId,
      new Set(init.vertexSelection.vertexIds),
    );
  }
  const initialPatch = selectionPatch(
    toolShowsVertexHandles(init.activeTool ?? null)
      ? initialSelection
      : withoutVertexSet(initialSelection),
  );

  return createStore<SessionStore<S>>((rawSet, get) => {
    // このストアの書き込みはすべてここを通る（{@link keepVertexRule}）。
    const set = (patch: Partial<SessionStore<S>>): void => {
      // 表示年の範囲の補正など、`setCurrentTime` を通らずに年が動いたことも確認処理へ知らせる。
      // 読み込み・新規は `useDraftSwitchGuard` が別に扱う。
      if (
        !committingTimeMove &&
        patch.currentTime !== undefined &&
        patch.projectLoadNonce === undefined &&
        timePointKey(patch.currentTime) !== timePointKey(get().currentTime)
      ) {
        for (const gate of timeChangeGates) gate(patch.currentTime, TIME_CHANGE_SOURCE.RangeClamp);
      }
      rawSet(keepVertexRule(get(), patch));
    };
    // プロジェクト設定が保存済みの基準と同じか。同じ書き込みで設定も変えるときは、書いた後の値を
    // `projectOverride` で渡す（今の値と比べると、保存した設定へ戻したのに未保存のまま残る）。
    const settingsMatchSaved = (projectOverride?: ProjectSettings): boolean =>
      savedProjectSettings !== null &&
      isProjectNoOp(savedProjectSettings, projectOverride ?? get().projectSettings);

    // コマンドがルート状態へ書いたプロジェクト設定をストアへ写す。変わっていなければ同じ参照を返す。
    const mirrorProjectSettingsFromDomain = (current: ProjectSettings, nextDomain: S): ProjectSettings => {
      if (readDomainProjectSettings === undefined) return current;
      const fromDomain = readDomainProjectSettings(nextDomain);
      return isProjectNoOp(current, fromDomain) ? current : fromDomain;
    };
    // 写した設定で時間軸の範囲が変わったら、範囲と年を計算し直す。
    const timelinePatchFor = (
      before: ProjectSettings,
      after: ProjectSettings,
      selection: SelectionState,
    ): Partial<SessionStore<S>> =>
      before.timelineMinYear === after.timelineMinYear && before.timelineMaxYear === after.timelineMaxYear
        ? {}
        : deriveTimelineState(after, get().currentTime, selection, existence, calendar, timelineDisplayHeal);

    // 表示の深さ・フォーカスを変え、同じ書き込みで頂点の選択を見直す。所有する地物が集約されて
    // 描かれなくなると、右サイドバーが「所有地物を特定できません」になるためである。
    // 値が変わったときだけ呼ぶ。
    const commitDisplayControl = (nextControl: DisplayControl): void => {
      const selection = get().selection;
      const healed = revalidateDisplay(selection, get().currentTime, nextControl, get().filter);
      set({
        displayControl: nextControl,
        ...(healed !== selection ? selectionPatch(healed) : {}),
      });
    };

    const timelineDisplayHeal = (
      sel: SelectionState,
      t: TimePoint,
    ): SelectionState => revalidateDisplay(sel, t, get().displayControl, get().filter);

    // 無くなった地物の id を表示条件から消す。残すと、取り消しで同じ id が戻ったときに別の地物へ
    // 効いてしまう。新しい地物の一覧を読むので、確定の後に呼ぶ。
    //
    // 記録が残っていても、どの年にも存在しなくなる地物がある（下位領域が 1 つも無い
    // 集約地物など。B1559）。生きている id の集合には入ったままなので、選択の見直しと
    // 同じ存在の判定でも絞る。フォーカスも同じで、結果の `deleted` に入らない消え方を
    // するので、ここで外す。
    const reconcileFilterToLive = (): void => {
      const existsInAnyYear = existence.featureExistsInAnyYear;
      const dc = get().displayControl;
      if (
        dc.focus.originId !== null &&
        existsInAnyYear !== undefined &&
        !existsInAnyYear(dc.focus.originId)
      ) {
        set({ displayControl: clearedFocusControl(dc) });
      }
      if (liveFeatureIds === undefined) return;
      const live = liveFeatureIds();
      const cur = get().filter;
      const curLedger = get().ledger;
      // 整理の相手は表示条件と一覧が指している id だけなので、その範囲だけ存在の判定を
      // 通す（地物全部を調べない）。判定が無ければ、今までどおり生きている id の集合で見る。
      const effectiveLive =
        existsInAnyYear === undefined
          ? live
          : new Set<FeatureId>(
              [
                ...cur.emphasizedIds,
                ...cur.individual.keys(),
                ...curLedger.expanded,
                ...curLedger.collapsed,
                ...curLedger.revealed,
                ...curLedger.marked,
              ].filter((id) => live.has(id) && existsInAnyYear(id)),
            );
      const next = reconcileToLiveFeatures(cur, effectiveLive);
      if (next !== cur) commitFilter(next);
      // 一覧の展開集合も id をキーに持つので、同じ整理処理を通す。整理しないと、取り消しで同じ id
      // が戻ったときに古い展開状態が別の地物へ付く。
      const nextLedger = reconcileLedgerToLive(curLedger, effectiveLive);
      if (nextLedger !== curLedger) set({ ledger: nextLedger });
    };

    // 表示条件の書き込みはすべてここを通る。選んでいる地物を隠しても選択は外さない（選択中の地物は
    // 必ず描く。外すと、右サイドバーの情報が消える）。
    const commitFilter = (nextFilter: FilterState): void => {
      set({ filter: nextFilter });
    };

    return {
    domain: options.initialDomain,
    getUnshareSuppression: () => unshareSuppression,
    selection: initialPatch.selection,
    activeFeature: initialPatch.activeFeature,
    vertexSelection: initialPatch.vertexSelection,
    mode: init.mode ?? EDIT_MODE.View,
    activeTool: init.activeTool ?? null,
    toolbarOffTool: null,
    toolResumed: false,
    draftConfirmOpen: false,
    gridVisibleOverride: null,
    gridEmphasisVisible: true,
    snapSettings: DEFAULT_SNAP_SETTINGS,
    currentTime: init.currentTime ?? DEFAULT_TIMELINE_MIN,
    lastTimeChangeSource: null,
    timelineMin: DEFAULT_TIMELINE_MIN,
    timelineMax: DEFAULT_TIMELINE_MAX,
    camera: init.camera ?? DEFAULT_CAMERA,
    centerLon: init.centerLon ?? 0,
    displayControl: init.displayControl ?? DEFAULT_DISPLAY_CONTROL,
    survey: initialSurveyState(),
    filter: init.filter ?? DEFAULT_FILTER_STATE,
    ledger: DEFAULT_LEDGER_STATE,
    undoRedoNonce: 0,
    documentLoadActive: false,
    projectLoadNonce: 0,
    projectSettings: init.projectSettings ?? DEFAULT_PROJECT_SETTINGS,
    appSettings: init.appSettings ?? DEFAULT_APP_SETTINGS,
    appSettingsHydrated: false,
    projectDirty: false,
    lastSettingsChange: null,

    applyCommandResult(nextDomain, result, preference) {
      const reresolved = reresolveAfterStructureChange(
        get().selection,
        result,
        preference,
      );
      const nextDisplayControl = focusControlAfterStructureChange(
        get().displayControl,
        result,
      );
      // 先にルート状態を書き込む。存在の判定は確定済みのルートを読むので、
      // 下の見直しはその後でないと何も外せない。
      const curProjectSettings = get().projectSettings;
      const nextProjectSettings = mirrorProjectSettingsFromDomain(curProjectSettings, nextDomain);
      set({
        domain: nextDomain,
        projectDirty: true,
        displayControl: nextDisplayControl,
        ...forgetRemovedSurveyPatch(get()),
        ...(nextProjectSettings !== curProjectSettings
          ? { projectSettings: nextProjectSettings }
          : {}),
        ...selectionPatch(reresolved),
        ...timelinePatchFor(curProjectSettings, nextProjectSettings, reresolved),
      });
      // 見ている年の頂点を見直す。上の決め直しは歴史全体で見るので、この年の歴史の錨からだけ消えた
      // 頂点が残る。地物は、どの年にも記録が無くなったときだけ外す。
      //
      // 見直す相手は、上の書き込みが入れた選択である。範囲の補正で年が動くと頂点の番号も
      // 替わっているので、替わる前の `reresolved` から見直すと外れてしまう。
      const committed = get().selection;
      const revalidated = revalidateAfterEdit(
        committed,
        get().currentTime,
        existenceAtTime(existence),
      );
      // 確定で階層が変わると、所有する地物が描かれなくなることがある。表示に合わせてもう一度見直す。
      const healed = revalidateDisplay(
        revalidated,
        get().currentTime,
        nextDisplayControl,
        get().filter,
      );
      if (healed !== committed) {
        set(selectionPatch(healed));
      }
      reconcileFilterToLive();
      unshareSuppression.checkpoint(get(), nextDomain);
    },

    applyUndoRedoResult(nextDomain, result, preference) {
      const previousSelection = get().selection;
      const owner = previousSelection.vertexOwner;
      const candidates = preference?.undoVertexRenameCandidates;
      const forwardRenames = preference?.vertexRenames;
      const hasRenames = candidates !== undefined || (forwardRenames?.size ?? 0) > 0;
      // 戻した後も、見ている年の所有地物が参照している頂点なら選択を保つ。
      // 参照が残っていないときだけ、対応する番号が 1 つに決まれば選び直す。
      const resolveSelection = (resolver?: ExistenceResolver): SelectionState => {
        if (owner === null || !hasRenames || resolver === undefined) {
          return reresolveAfterStructureChange(previousSelection, result, preference);
        }
        const at = get().currentTime;
        const renames = new Map<VertexId, VertexId>();
        for (const id of previousSelection.vertexIds) {
          const forward = forwardRenames?.get(id);
          const possible = candidates?.get(id) ?? (forward === undefined ? undefined : [forward]);
          if (possible === undefined || resolver.vertexExistsAt(owner, id, at)) continue;
          const valid = possible.filter((target) => resolver.vertexExistsAt(owner, target, at));
          if (valid.length === 1) renames.set(id, valid[0]!);
        }
        const resolved = reresolveAfterStructureChange(previousSelection, result, {
          ...preference,
          vertexRenames: renames,
        });
        // 対応先が決まらなかった頂点は外す。
        return revalidateForTimeMove(resolved, at, existenceAtTime(resolver));
      };
      const candidateExistence = owner !== null && hasRenames
        ? options.existenceForDomain?.(nextDomain) : undefined;
      const next = resolveSelection(candidateExistence);
      const nextDisplayControl = focusControlAfterStructureChange(
        get().displayControl,
        result,
      );
      // ルート状態・プロジェクト設定・背景地図のバイト列が、すべて保存済みと同じときだけ
      // 未保存でなくする。設定は写した後の値で比べる。
      const curProjectSettings = get().projectSettings;
      const nextProjectSettings = mirrorProjectSettingsFromDomain(curProjectSettings, nextDomain);
      const clean =
        savedDomain !== null &&
        domainEquals(nextDomain, savedDomain) &&
        settingsMatchSaved(nextProjectSettings) &&
        !baseMapBytesDirtySinceSave;
      // 先にルート状態を書き込む（`applyCommandResult` と同じ理由）。
      set({
        domain: nextDomain,
        projectDirty: !clean,
        displayControl: nextDisplayControl,
        undoRedoNonce: get().undoRedoNonce + 1,
        ...forgetRemovedSurveyPatch(get()),
        ...(nextProjectSettings !== curProjectSettings
          ? { projectSettings: nextProjectSettings }
          : {}),
        ...selectionPatch(next),
        ...timelinePatchFor(curProjectSettings, nextProjectSettings, next),
      });
      // `applyCommandResult` と同じ見直し。上で済ませていれば、書き込んだ選択から見直す（年が動いて
      // 番号が替わった頂点を外さないため）。
      const committed = get().selection;
      const resolved = candidateExistence === undefined && owner !== null && hasRenames
        ? resolveSelection(existence) : committed;
      const revalidated = revalidateAfterEdit(
        resolved,
        get().currentTime,
        existenceAtTime(existence),
      );
      const healed = revalidateDisplay(
        revalidated,
        get().currentTime,
        nextDisplayControl,
        get().filter,
      );
      if (healed !== committed) {
        set(selectionPatch(healed));
      }
      reconcileFilterToLive();
      unshareSuppression.restoreForRoot(get(), nextDomain);
    },

    markBaseMapBytesDirty(matchesSaved = false) {
      if (matchesSaved) {
        // 保存済みの画像へ戻ったので、未保存かどうかをほかの基準だけで決め直す。
        baseMapBytesDirtySinceSave = false;
        const clean =
          savedDomain !== null &&
          domainEquals(get().domain, savedDomain) &&
          settingsMatchSaved();
        set({ projectDirty: !clean });
        return;
      }
      baseMapBytesDirtySinceSave = true;
      if (!get().projectDirty) set({ projectDirty: true });
    },

    setActiveFeature(featureId) {
      // 別の地物の頂点を、Delete の対象に残さない。
      set(selectionPatch(selectActiveFeature(get().selection, featureId)));
    },

    replaceVertexSelection(ownerFeatureId, vertexIds) {
      set(
        selectionPatch(
          replaceVertices(get().selection, ownerFeatureId, new Set(vertexIds)),
        ),
      );
    },

    clearSelection() {
      set(selectionPatch(EMPTY_SELECTION));
    },

    restoreSelection(selection) {
      set(selectionPatch(selection));
    },

    setMode(mode) {
      // ツールは必ず外す。選択は、編集ロックの切り替えでは保ち、「追加」と「編集」の間では捨てる。
      // `mode` は受け取った値をそのまま書かず、導き直す。ツールが無いのに「追加」になると、左
      // クリックがどこにも届かなくなる。
      const cur = get().mode;
      const patch = toolPatch({ mode }, null);
      const acrossViewOnly = cur === EDIT_MODE.View || patch.mode === EDIT_MODE.View;
      set({
        ...patch,
        ...selectionPatch(
          acrossViewOnly ? selectionAcrossToolSwitch(get().selection) : EMPTY_SELECTION,
        ),
        ...forgetRemovedSurveyPatch(get()),
      });
    },

    setActiveTool(tool, preserveSelection, source) {
      // ツールを切り替えても、地物の選択は捨てない。一覧で選んでから分割を始める、
      // という順で使えるようにするためである。描きかけは各ツールが捨てる。
      const before = get();
      const toolbarOffTool = source === 'toolbar' && tool === null ? before.activeTool : null;
      const patch = toolPatch(before, tool, toolbarOffTool, preserveSelection !== undefined);
      set({
        ...patch,
        ...selectionPatch(
          preserveSelection ?? selectionAcrossToolSwitch(get().selection),
        ),
        ...forgetRemovedSurveyPatch(get()),
      });
    },

    setCurrentTime(time, source, andThen, moveOptions) {
      // 年は範囲に収めてから書き込み、同じ年で選択を見直す。範囲の外の年では何も描かれない。
      const { selection, timelineMin, timelineMax, currentTime } = get();
      const clamped = clampToRange(time, timelineMin, timelineMax, calendar);
      // 選択の見直しより前に確認処理へ問い合わせる。先に選択が外れると、差し止めても元へ戻せない。同じ年への
      // 要求も確認処理へ渡す（確認の途中で行き先を元の年へ戻す要求を、確認処理に伝えるため）。
      if (source !== TIME_CHANGE_SOURCE.RangeClamp && navigationDraftGate?.waiting()) {
        navigationDraftGate.replaceTime(clamped, source, andThen, moveOptions);
        return;
      }
      for (const gate of timeChangeGates) {
        if (gate(clamped, source, andThen, moveOptions)) return;
      }
      const selectionAt = (at: TimePoint, selectAfterMove: FeatureId | undefined): SelectionState => {
        // 選んでいる地物は、移った年に存在しなくても保つ。存在しない頂点の選択だけを外す。
        const next = revalidateForTimeMove(selection, at, existenceAtTime(existence), currentTime);
        // 年が動くと、所有する地物が集約されて描かれなくなることがある。
        const shown = revalidateDisplay(next, at, get().displayControl, get().filter);
        return selectAfterMove === undefined ? shown : selectActiveFeature(shown, selectAfterMove);
      };
      const healed = selectionAt(clamped, moveOptions?.selectAfterMove);
      // 最新の要求の移動先と後続処理を保持する。先に承認を得たツールの破棄・後始末は差し替えない。
      const requested = {
        time: clamped, source, andThen, onKept: moveOptions?.onNavigationKept, selectAfterMove: moveOptions?.selectAfterMove,
      };
      let held = requested;
      const replace: ReplaceNavigationTime = (time, source, andThen, options) => {
        held = { time, source, andThen, onKept: options?.onNavigationKept, selectAfterMove: options?.selectAfterMove };
      };
      const commit = (): void => {
        const finalSelection = held === requested ? healed : selectionAt(held.time, held.selectAfterMove);
        // 道具の中断は右欄の確認も済んだ時点で初めて実行する。
        moveOptions?.beforeMove?.();
        committingTimeMove = true;
        try {
          set({
            currentTime: held.time,
            lastTimeChangeSource: held.source,
            ...selectionPatch(finalSelection),
          });
        } finally {
          committingTimeMove = false;
        }
        held.andThen?.();
        moveOptions?.afterMove?.();
      };
      if (source !== TIME_CHANGE_SOURCE.RangeClamp &&
          navigationDraftGate?.ask(
            { time: clamped, selection: healed, anchorRow: moveOptions?.anchorRowAfterMove },
            commit, () => held.onKept?.(), replace,
          )) return;
      commit();
    },

    setNavigationDraftGate(gate) {
      navigationDraftGate = gate;
      return () => { if (navigationDraftGate === gate) navigationDraftGate = null; };
    },

    requestSelection(selection, andThen) {
      const commit = (): void => {
        set(selectionPatch(selection));
        andThen?.();
      };
      if (!navigationDraftGate?.waiting() && !navigationDraftGate?.ask({ time: get().currentTime, selection }, commit)) commit();
    },

    addTimeChangeGate(gate) {
      timeChangeGates.add(gate);
      return () => {
        timeChangeGates.delete(gate);
      };
    },

    runAfterDraftSettled(proceed, retainTool = false, reason, approvalOnly) {
      for (const gate of draftGates) {
        if (gate(proceed, retainTool, reason, approvalOnly)) return;
      }
      proceed();
    },

    addDraftGate(gate) {
      draftGates.add(gate);
      return () => {
        draftGates.delete(gate);
      };
    },

    setDraftConfirmOpen(open) {
      if (get().draftConfirmOpen !== open) set({ draftConfirmOpen: open });
    },

    setDocumentLoadActive(active) {
      if (get().documentLoadActive !== active) set({ documentLoadActive: active });
    },

    refuseEditDuringLoad() {
      if (!get().documentLoadActive) return false;
      for (const listener of loadRefusalListeners) listener();
      return true;
    },

    addLoadRefusalListener(listener) {
      loadRefusalListeners.add(listener);
      return () => {
        loadRefusalListeners.delete(listener);
      };
    },

    setTimelineRange(min, max) {
      set({ timelineMin: min, timelineMax: max });
    },

    updateCamera(patch) {
      // 表の `centerLon` と `camera.centerLon` は同じ値なので、1 回の書き込みで一緒に変える。
      // 分けると、地図を動かすたびに購読が 2 回走る。
      const next: { camera: Camera; centerLon?: number } = {
        camera: { ...get().camera, ...patch },
      };
      if (patch.centerLon !== undefined) next.centerLon = patch.centerLon;
      set(next);
    },

    // 値が変わらなければ書き込まない。表示の計算結果の再利用と再描画の要否を `displayControl` の
    // 参照で判定するため、スライダーを動かす間、同じ深さで何度も描き直してしまう。
    setGlobalDepth(depth) {
      const dc = get().displayControl;
      if (dc.globalDepth === depth) return;
      commitDisplayControl({ ...dc, globalDepth: depth });
    },

    setFocusDepth(depth) {
      const dc = get().displayControl;
      if (dc.focus.depth === depth) return;
      commitDisplayControl({ ...dc, focus: { ...dc.focus, depth } });
    },

    setFocusEmphasize(emphasize) {
      const dc = get().displayControl;
      if (dc.focus.emphasize === emphasize) return;
      commitDisplayControl({ ...dc, focus: { ...dc.focus, emphasize } });
    },

    setDisplayFocus(focus) {
      const dc = get().displayControl;
      if (
        dc.focus.originId === focus.originId &&
        dc.focus.depth === focus.depth &&
        dc.focus.emphasize === focus.emphasize
      ) {
        return;
      }
      commitDisplayControl({ ...dc, focus });
    },

    clearDisplayFocus() {
      const dc = get().displayControl;
      if (
        dc.focus.originId === NO_DISPLAY_FOCUS.originId &&
        dc.focus.depth === NO_DISPLAY_FOCUS.depth &&
        dc.focus.emphasize === NO_DISPLAY_FOCUS.emphasize
      ) {
        return;
      }
      commitDisplayControl({ ...dc, focus: NO_DISPLAY_FOCUS });
    },

    // 規則は `domain/survey` にある。同じ参照が返ったら書き込まない（無駄に描き直さない）。
    surveyEnable() {
      set({
        survey: enableSurveyMode(get().survey),
        ...toolPatch(get(), null),
        ...selectionPatch(selectionAcrossToolSwitch(get().selection)),
      });
    },

    surveyDisable() {
      const cur = get().survey;
      const next = disableSurveyMode(cur);
      if (next !== cur) set({ survey: next });
    },

    surveyClickPoint(point) {
      const cur = get().survey;
      const next = surveyClickPointTransition(cur, point);
      if (next !== cur) set({ survey: next });
    },

    surveyUpdateHover(point) {
      const cur = get().survey;
      const next = surveyUpdateHoverTransition(cur, point);
      if (next !== cur) set({ survey: next });
    },

    surveyCancelDraft() {
      const cur = get().survey;
      const next = surveyCancelDraftTransition(cur);
      if (next !== cur) set({ survey: next });
    },

    surveyClear() {
      const cur = get().survey;
      const next = surveyClearTransition(cur);
      if (next !== cur) set({ survey: next });
    },

    surveyRemoveLine(lineId) {
      const cur = get().survey;
      const next = surveyRemoveLineTransition(cur, lineId);
      if (next !== cur) set({ survey: next });
    },

    surveyRestoreRemovedLine() {
      const cur = get().survey;
      const next = restoreRemovedSurveyLine(cur);
      if (next === cur) return false;
      set({ survey: next });
      return true;
    },

    // 値が変わらなければ書き込まない（`displayControl` と同じ理由）。
    setFilterKindVisible(axis, visible) {
      const cur = get().filter;
      if (cur.kindVisible[axis] === visible) return;
      commitFilter(setKindVisible(cur, axis, visible));
    },

    setFilterDepthThreshold(threshold) {
      const cur = get().filter;
      if (cur.depthThreshold === threshold) return;
      commitFilter(setDepthThreshold(cur, threshold));
    },

    setFilterOpacity(opacity) {
      const cur = get().filter;
      if (cur.opacity === opacity) return;
      commitFilter(setOpacity(cur, opacity));
    },

    setFeatureHidden(featureId, hidden) {
      const cur = get().filter;
      const prev = cur.individual.get(featureId);
      if ((prev?.hidden ?? false) === hidden) return;
      commitFilter(setIndividualHidden(cur, featureId, hidden));
    },

    showAllHiddenFeatures() {
      const cur = get().filter;
      const next = clearIndividualOverrides(cur);
      if (next !== cur) commitFilter(next);
    },

    setFilterKindEmphasized(axis, emphasized) {
      const cur = get().filter;
      const next = setKindEmphasized(cur, axis, emphasized);
      if (next !== cur) commitFilter(next);
    },

    setFeatureEmphasized(featureId, emphasized) {
      const cur = get().filter;
      const next = setFeatureEmphasized(cur, featureId, emphasized);
      if (next !== cur) commitFilter(next);
    },

    clearAllEmphasis() {
      const cur = get().filter;
      const next = clearEmphasis(cur);
      if (next !== cur) commitFilter(next);
    },

    setKindLabelToggle(kindLabel, toggle, on) {
      const cur = get().filter;
      const next = setKindLabelToggle(cur, kindLabel, toggle, on);
      if (next !== cur) commitFilter(next);
    },

    setFilterEmphasizedDepth(depth) {
      const cur = get().filter;
      if (cur.emphasizedDepth === depth) return;
      commitFilter(setEmphasizedDepth(cur, depth));
    },

    // 値が変わらなければ書き込まない（一覧の行の計算の使い回しが参照で判定するため）。
    setLedgerMode(mode) {
      const cur = get().ledger;
      if (cur.mode === mode) return;
      set({ ledger: { ...cur, mode } });
    },

    setLedgerTree(tree) {
      const cur = get().ledger;
      if (cur.tree === tree) return;
      set({ ledger: { ...cur, tree } });
    },

    setLedgerQuery(query) {
      const cur = get().ledger;
      if (cur.query === query) return;
      // 語が変わったら、利用者が閉じた印を空にする。残すと、後から絞り込みで下位領域が
      // 一致しても自動で開かず、一致した地物が一覧に出ない（B1536）。同じ語のまま
      // 閉じた親は、ここを通らないので閉じたままになる。
      set({ ledger: { ...cur, query, collapsed: new Set() } });
    },

    toggleLedgerExpanded(featureId, expandedNow) {
      const cur = get().ledger;
      set({ ledger: toggleLedgerExpandedRule(cur, featureId, expandedNow) });
    },

    expandLedgerPath(featureIds) {
      const cur = get().ledger;
      const next = withLedgerRevealed(cur, featureIds);
      if (next !== cur) set({ ledger: next });
    },

    toggleFeatureMark(featureId) {
      const cur = get().ledger;
      set({ ledger: toggleLedgerMarkedRule(cur, featureId) });
    },

    setFeatureMarks(featureIds) {
      const cur = get().ledger;
      const next = withLedgerMarked(cur, featureIds);
      if (next !== cur) set({ ledger: next });
    },

    clearFeatureMarks() {
      const cur = get().ledger;
      const next = clearLedgerMarked(cur);
      if (next !== cur) set({ ledger: next });
    },

    setGridVisibleOverride(next) {
      if (get().gridVisibleOverride === next) return;
      set({ gridVisibleOverride: next });
    },

    setGridEmphasisVisible(next) {
      if (get().gridEmphasisVisible === next) return;
      set({ gridEmphasisVisible: next });
    },

    /**
     * 許容値は {@link clampSnapTolerancePx} で有効な範囲に収める。0 や NaN が入ると、吸着が黙って
     * 効かなくなる。
     */
    setSnapSettings(patch) {
      const current = get().snapSettings;
      const next: SnapSettings = {
        enabled: patch.enabled ?? current.enabled,
        vertex: patch.vertex ?? current.vertex,
        tolerancePx:
          patch.tolerancePx === undefined
            ? current.tolerancePx
            : clampSnapTolerancePx(patch.tolerancePx),
      };
      if (
        next.enabled === current.enabled &&
        next.vertex === current.vertex &&
        next.tolerancePx === current.tolerancePx
      ) {
        return;
      }
      set({ snapSettings: next });
    },

    updateProjectSetting(key, value) {
      const scope = classifySettingKey(key);
      if (scope !== SETTINGS_SCOPE.Project) {
        throw new Error(`not a project setting: ${String(key)}`);
      }
      if (get().refuseEditDuringLoad()) return;
      const nextProject: ProjectSettings = {
        ...get().projectSettings,
        [key]: value,
      };
      // 表示年の範囲が変わるときは、範囲・年・選択も同じ書き込みで導き直す。
      const timelineChanged =
        key === 'timelineMinYear' || key === 'timelineMaxYear';
      const timelinePatch = timelineChanged
        ? deriveTimelineState(
            nextProject,
            get().currentTime,
            get().selection,
            existence,
            calendar,
            timelineDisplayHeal,
          )
        : null;
      set({
        projectSettings: nextProject,
        projectDirty: true,
        lastSettingsChange: { scope, key },
        ...(timelinePatch ?? {}),
      });
    },

    timeRangeMovesCurrentTime(minYear, maxYear) {
      if (!Number.isFinite(minYear) || !Number.isFinite(maxYear) || minYear >= maxYear) return false;
      const now = get().currentTime;
      const clamped = clampToRange(now, timePointYear(minYear), timePointYear(maxYear), calendar);
      return timePointKey(clamped) !== timePointKey(now);
    },

    setProjectTimelineRangeYears(minYear, maxYear) {
      if (get().refuseEditDuringLoad()) return;
      // 両端を 1 回で書く理由は、型の側の説明にある。
      const nextProject: ProjectSettings = {
        ...get().projectSettings,
        timelineMinYear: minYear,
        timelineMaxYear: maxYear,
      };
      const timelinePatch = deriveTimelineState(
        nextProject,
        get().currentTime,
        get().selection,
        existence,
        calendar,
        timelineDisplayHeal,
      );
      // 知らせるキーは上端にする（購読側は `timelineMaxYear` を見る）。
      set({
        projectSettings: nextProject,
        projectDirty: true,
        lastSettingsChange: {
          scope: SETTINGS_SCOPE.Project,
          key: 'timelineMaxYear',
        },
        ...timelinePatch,
      });
    },

    updateAppSetting(key, value) {
      const scope = classifySettingKey(key);
      if (scope !== SETTINGS_SCOPE.App) {
        throw new Error(`not an app setting: ${String(key)}`);
      }
      // 描画の FPS は 1〜60 に収める。
      const next: AppSettings = { ...get().appSettings, [key]: value };
      const clamped: AppSettings =
        key === 'renderFps'
          ? { ...next, renderFps: clampRenderFps(next.renderFps) }
          : next;
      // プロジェクトを未保存にせず、読み込み中も断らない（プロジェクトの内容ではない）。
      set({
        appSettings: clamped,
        lastSettingsChange: { scope, key },
      });
    },

    hydrateAppSettings(settings) {
      set({
        appSettings: { ...settings, renderFps: clampRenderFps(settings.renderFps) },
        appSettingsHydrated: true,
      });
    },

    reflectLoadedProject(nextDomain, settings) {
      // 例外を投げうるのはこの計算だけなので、何かを書き換える前に済ませる。
      const effectiveProject =
        settings.projectSettings ?? get().projectSettings;
      const notOnDisk = settings.notOnDisk === true;
      // 読み込み・新規では選択が空になるので、空の選択で計算する。年は時間軸の始まりにする。
      const timelinePatch = deriveTimelineState(
        effectiveProject,
        timePointYear(effectiveProject.timelineMinYear),
        EMPTY_SELECTION,
        existence,
        calendar,
        timelineDisplayHeal,
      );
      // 計算が成功してから、保存済みの基準を入れ替える。先に書くと、断った内容が基準として残る。
      savedDomain = notOnDisk ? null : nextDomain;
      savedProjectSettings = effectiveProject;
      baseMapBytesDirtySinceSave = false;
      unshareSuppression.reset();
      set({
        domain: nextDomain,
        mode: EDIT_MODE.View,
        activeTool: null,
        toolbarOffTool: null,
        toolResumed: false,
        displayControl: clearedFocusControl(get().displayControl),
        survey: initialSurveyState(),
        filter: DEFAULT_FILTER_STATE,
        ledger: DEFAULT_LEDGER_STATE,
        // スクロール位置は画面側が持つので、一覧へ先頭に戻るよう知らせる。
        projectLoadNonce: get().projectLoadNonce + 1,
        ...(settings.projectSettings !== undefined
          ? { projectSettings: settings.projectSettings }
          : {}),
        projectDirty: notOnDisk,
        // 反映の後に走る処理を断らない。
        documentLoadActive: false,
        ...timelinePatch,
      });
    },

    markProjectSaved() {
      // 保存済みの基準を書く所は 4 つある。
      // - 起動直後（`initialDomainIsSaved`）
      // - 読み込み・新規（`reflectLoadedProject`）。どのファイルにも無い内容なら基準を作らない。
      // - 保存（ここ）。今の値を基準にする。
      // - 書き込みの完了（`markProjectWritten`）。書いた値を基準にし、背景地図のバイト列の記録は
      //   保つ。
      savedDomain = get().domain;
      savedProjectSettings = get().projectSettings;
      baseMapBytesDirtySinceSave = false;
      set({ projectDirty: false });
    },

    markProjectWritten(written) {
      savedDomain = written.domain;
      savedProjectSettings = written.projectSettings;
      // 背景地図のバイト列の記録は解除しない（書いている間に差し替えられたかは、ここからは
      // 分からない）。
      const clean =
        domainEquals(get().domain, written.domain) &&
        settingsMatchSaved() &&
        !baseMapBytesDirtySinceSave;
      set({ projectDirty: !clean });
    },
    };
  });
}
