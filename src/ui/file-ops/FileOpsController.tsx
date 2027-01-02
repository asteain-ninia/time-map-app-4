// ファイル操作（新規・開く・保存・終了の確認・自動保存・背景地図の差し替え）を、画面につなぐ部品。
//
// - ファイルメニューのコマンドを登録する。メニュー・ショートカット・ドラッグ＆ドロップは、
//   同じ流れを通る。
// - 未保存の確認や修復などの画面を出し、答えを流れへ返す。
// - 開いたプロジェクトを、確定した後でだけストアへ反映する。
// - 設定が変わるたびに、地図の倍率の範囲を渡す。
//
// ファイルの読み書きは `window.timeMapApi` だけを使う。判断は
// `unsaved-guard`・`load-flow`・`repair-flow`・`save-context` にある。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StoreApi } from 'zustand/vanilla';

import type { Calendar } from '../../domain/time/calendar';
import type { ConsistencyReport, DomainProject } from '../../domain/persistence/index';
import type { FeatureId } from '../../domain/ids';
import { serialize } from '../../domain/persistence/index';
import { pruneOrphanSnapMarks } from '../../domain/persistence/prune-snap-marks';
import {
  checkBeforeSave,
  isBlockingPreSaveProblem,
  preSaveBlockMessage,
  preSaveConfirmLines,
} from '../../domain/persistence/pre-save';
import { featureDisplayNameIn, featureRecordAtIn } from '../../domain/editing/containing-history';
import { featureDisplayName } from '../../domain/feature';
import type { TimePoint } from '../../domain/time/time-point';
import { formatTimePoint } from '../timeline/time-display';
import type {
  LoadResponse,
  RestoredFrom,
  SaveRequest,
  TimeMapApi,
} from '../../shell/ipc/contract';
import type { ZoomRange } from '../../render/camera';

import { keepFocusOnBackdropPress } from '../a11y/index';
import type { SessionStore } from '../state/store';
import { COMMAND_ID, type CommandRegistry } from '../shell/commands';
import { runBackgroundSteps } from '../shell/process-progress';
import { fileNameOf } from '../shell/status-format';
import type { StatusMessageStore } from '../shell/status-message';

import { describeCause } from '../discovery/errors';
import { buildFileCommandPorts, cameraZoomRange, type FileOpsHost } from './bridge';
import {
  projectSettingsOfRoot,
  toPersistedUiSettings,
} from './ui-settings-bridge';
import {
  openBackupCommand,
  openCommand,
  newProjectCommand,
  saveCommand,
  saveAsCommand,
  quitGuard,
  SAVE_OUTCOME,
  type FileCommandPorts,
  type ReflectInfo,
  type SaveOutcome,
} from './file-commands';
import {
  buildEmptyProject,
  buildNewProjectContext,
  contextAfterSave,
  contextForLoadedFile,
  contextForRestoredBackup,
  contextWithoutSaveTarget,
  decideSaveAfterConfirm,
  needsSaveAs,
  SAVE_AFTER_CONFIRM,
  type SaveContext,
  type SaveStatus,
} from './save-context';
import { BasemapStaging } from './basemap-staging';
// 背景地図の縦横比を聞く画面と、その置き場・補正。
import {
  BasemapAspectPromptStore,
} from './basemap-aspect';
import { BasemapAspectDialog } from './BasemapAspectDialog';
import { UnsavedWarningDialog } from './UnsavedWarningDialog';
import { OverwriteConfirmDialog } from './OverwriteConfirmDialog';
import { PreSaveConfirmDialog } from './PreSaveConfirmDialog';
import { RepairDialog } from './RepairDialog';
import { BackupListDialog } from './BackupListDialog';
import { CLOSE_REFUSED_STRINGS, OVERWRITE_STRINGS, REPAIR_STRINGS } from './strings';
import { ADD_STRINGS } from '../add/strings';
import type { RepairChoices, TriedRepair } from './repair-flow';
import { buildRepairNamer, type RepairNamer } from './repair-names';
import { readCalculatingEdit, readPausedChange, readProjectDrawing } from '../shell/project-drawing';
import type { AddDraftStore } from '../add/add-draft-store';
import type { PropertyDraftStatusStore } from '../property/draft-status';
import type { LedgerDraftStatusStore } from '../discovery/ledger-draft-status';
import { LOG_LEVEL, type DiagnosticLogger } from '../discovery/log';
import type { SettingsDraftStatusStore } from '../settings/settings-draft-status';
import type { ReplacementPrompt, UnsavedChoice } from './unsaved-guard';
import { useFileOperationLatch } from './useFileOperationLatch';
import { useBackupListPrompt } from './useBackupListPrompt';
import { useBasemapReplaceRegistration } from './useBasemapReplaceRegistration';
import { useExternalFileLoadEntries } from './useExternalFileLoadEntries';

/** 地図の倍率の範囲を、描画へ渡す。 */
export type SupplyZoomRange = (range: ZoomRange) => void;

/**
 * 終了の確認を、App に預ける。App は、ウィンドウを閉じる要求があれば `runGuard` を呼び、
 * 真のときだけ閉じる。返り値は、登録を解除する後処理の関数。
 */
export type WindowCloseHook = (
  runGuard: () => Promise<boolean>,
) => (() => void) | void;

/**
 * ドラッグ＆ドロップのイベントハンドラー。このコンポーネントはマウス操作を受け取らない層にあり、
 * ドロップ先になれないため、App がマウス操作を受け取る要素へ付ける。
 */
export interface FileDropHandlers {
  /** `preventDefault` しないと、落とす先として認められない。 */
  readonly onDragOver: (e: React.DragEvent) => void;
  /** 落とされたファイルを、メニューの「開く」と同じ流れで読み込む。 */
  readonly onDrop: (e: React.DragEvent, blockingDialogOpen?: boolean) => void;
}

/** ドラッグ＆ドロップの受け口を App に預ける。返り値は、外すときの片付け。 */
export type DropTargetHook = (handlers: FileDropHandlers) => (() => void) | void;

/**
 * 背景地図の差し替え処理を App に登録する。設定の［差し替え］から呼ばれる。返り値は解除時の後処理。
 */
export type BasemapReplaceHook = (run: () => Promise<void>) => (() => void) | void;

export interface FileOpsControllerProps {
  readonly store: StoreApi<SessionStore<DomainProject>>;
  /**
   * 右サイドバーにある未確定の入力を読み取るインターフェース。文書を差し替えるときの確認に使う
   * （終了時には使わない）。
   */
  readonly addDraftStore?: Pick<AddDraftStore, 'readReplacementFields'>;
  readonly propertyDraftStatus?: Pick<PropertyDraftStatusStore, 'readReplacementDraft'>;
  /**
   * 一覧でその場編集している、未確定の入力。確認を出している間は、フォーカスが外れても
   * 破棄しない。
   */
  readonly ledgerDraftStatus?: Pick<
    LedgerDraftStatusStore, 'readReplacementDraft' | 'hold' | 'discardForReplacement'
  >;
  /** 設定の画面で変えて［保存］していない値。終了の確認が数える。 */
  readonly settingsDraftStatus?: Pick<SettingsDraftStatusStore, 'readDraft'>;
  readonly registry: CommandRegistry;
  /** ファイルの読み書きの口。省けば `window.timeMapApi`。 */
  readonly api?: TimeMapApi;
  readonly calendar: Calendar;
  /** 地図の倍率の範囲を渡す口。 */
  readonly supplyZoomRange?: SupplyZoomRange;
  /** ウィンドウを閉じる前の確認を預ける口。 */
  readonly registerWindowClose?: WindowCloseHook;
  /** ドラッグ＆ドロップの受け口を預ける口。 */
  readonly registerDropTarget?: DropTargetHook;
  /**
   * ファイル操作の画面が出ているか。出ている間、App はショートカットを止める。止めないと、
   * Ctrl+Z や Delete が確認の画面を通り抜ける。
   */
  readonly onModalOpenChange?: (open: boolean) => void;
  /**
   * 世代の一覧が出ている間、キー操作の持ち主を名乗る（App の
   * `toolModalChange('backup-list')`）。
   */
  readonly onBackupListModalChange?: (open: boolean) => void;
  /**
   * 縦横比の確認が出ている間、キー操作の持ち主を名乗る（App の
   * `toolModalChange('basemap-aspect')`）。
   */
  readonly onBasemapAspectModalChange?: (open: boolean) => void;
  /** 保存前の確認が出ている間、キー操作の持ち主を名乗る（App の `toolModalChange('pre-save')`）。 */
  readonly onPreSaveModalChange?: (open: boolean) => void;
  /**
   * 表示する背景地図の画像を渡す。開いたプロジェクトがストアに入った後でだけ呼ぶ。修復の画面で
   * 中止したときは呼ばない。空なら、描画側が同梱の地図に戻す。
   */
  readonly onBaseMapImageChange?: (image: Uint8Array) => void;
  /**
   * 読み込みを始めたとき（真。未保存の確認の後、メインプロセスへ頼む直前）と、終わったとき（偽。
   * 反映・中止・失敗のどれでも）に呼ぶ。始まったら、地図の上のドラッグを取り消すために使う。
   */
  readonly onLoadActivity?: (active: boolean) => void;
  /** 背景地図の差し替えを預ける口。 */
  readonly registerBasemapReplace?: BasemapReplaceHook;
  /**
   * 選択した背景地図を、設定の［保存］が押されるまで一時保管するオブジェクト。App が保持し、設定の
   * 確定処理と共有する。省略した場合は内部のものを使う（単体テスト用）。
   */
  readonly basemapStaging?: BasemapStaging;
  /** 今の保存先と、最後に保存できた時刻を通知する。タイトルと状態行に表示する。 */
  readonly onSaveStatusChange?: (status: SaveStatus) => void;
  /** 状態行の「直前の結果」の枠。保存できたか、できなかったかを出す。 */
  readonly statusMessages?: StatusMessageStore;
  /** 診断ログ。保存の途中の例外の、画面に出さない元の文を残す。 */
  readonly logger?: DiagnosticLogger;
}

/** 未保存の確認と、答えを返す関数。 */
interface PendingUnsaved {
  readonly replacement?: ReplacementPrompt;
  readonly resolve: (choice: UnsavedChoice) => void;
}

/** 上書きの確認。保存先と、答えを返す関数。 */
interface PendingOverwrite {
  readonly savePath: string;
  readonly resolve: (confirmed: boolean) => void;
}

/** 保存の前の確認（年をまたぐ所属の食い違い）の画面。 */
interface PendingPreSave {
  readonly lines: readonly string[];
  readonly resolve: (confirmed: boolean) => void;
}

/** 修復の画面。報告と、答えを返す関数。 */
interface PendingRepair {
  readonly report: ConsistencyReport;
  /** 対象を名前で呼ぶための引き先。 */
  readonly namer: RepairNamer;
  /** 選択肢を並べるために参照するプロジェクト（読み込んだもの。適用時と同じ並び順にする）。 */
  readonly project: DomainProject;
  /** やり直しの画面で、1 回目に選んだ方法。解消しなかった行を、既定の方法に戻さない。 */
  readonly tried: readonly TriedRepair[] | undefined;
  readonly resolve: (choices: RepairChoices | null) => void;
}

/**
 * 保存前の検査の文に使う地物の名前。その年に存在し、名前が無ければ id。その年に存在しなければ、
 * 記録から引く。どちらも無ければ `undefined`。
 */
export function nameOfFeatureIn(
  project: DomainProject,
  id: FeatureId,
  at: TimePoint | undefined,
  calendar: Calendar,
): string | undefined {
  if (at !== undefined) {
    const present = featureRecordAtIn(project.histories, id, at, calendar);
    if (present !== undefined) return featureDisplayName(present);
  }
  return featureDisplayNameIn(project.histories, id, at, calendar);
}

function liveApi(injected?: TimeMapApi): TimeMapApi | null {
  if (injected !== undefined) return injected;
  const w = globalThis as { timeMapApi?: TimeMapApi };
  return w.timeMapApi ?? null;
}

/**
 * 保存する中身の元（プロジェクト・プロジェクトの設定・背景地図の画像）。どれも変わるたびに丸ごと
 * 差し替わるので、参照が全部同じなら、保存する中身も同じ。アプリ全体の設定はファイルに入らない。
 */
interface WrittenSnapshot {
  readonly domain: DomainProject;
  readonly projectSettings: SessionStore<DomainProject>['projectSettings'];
  readonly baseMapImage: Uint8Array;
}

/** あるパスのファイルと同じだと分かっている中身（{@link WrittenSnapshot}）。 */
interface WrittenContent {
  readonly path: string;
  readonly snapshot: WrittenSnapshot;
}

function currentSnapshot(
  state: SessionStore<DomainProject>,
  assets: { readonly baseMapImage: Uint8Array },
): WrittenSnapshot {
  return {
    domain: state.domain,
    projectSettings: state.projectSettings,
    baseMapImage: assets.baseMapImage,
  };
}

function sameWrittenSnapshot(a: WrittenSnapshot, b: WrittenSnapshot): boolean {
  return (
    a.domain === b.domain &&
    a.projectSettings === b.projectSettings &&
    a.baseMapImage === b.baseMapImage
  );
}

export function FileOpsController(props: FileOpsControllerProps): JSX.Element | null {
  const { store, registry, calendar, supplyZoomRange, registerWindowClose, registerDropTarget,
    addDraftStore, propertyDraftStatus, ledgerDraftStatus, settingsDraftStatus } = props;
  const api = useMemo(() => liveApi(props.api), [props.api]);

  // 保存先などの状態。新規・読み込み・保存のたびに丸ごと差し替わる。非同期の処理がいつも今の値を
  // 読めるよう、ref に置く。
  //
  // 未保存かどうかはここに持たず、ストアの `projectDirty` だけで見る。
  const contextRef = useRef<SaveContext>(buildNewProjectContext());

  // 最後に保存できた時刻。文書でなく、起動中だけの事実なので、`SaveContext` には入れない。
  // プロジェクトを開き直すと null に戻る。
  const savedAtMsRef = useRef<number | null>(null);
  // 直前の自動保存が書けなかった理由（{@link SaveStatus.autoSaveFailure}）。
  const autoSaveFailureRef = useRef<string | null>(null);
  const loggerRef = useRef(props.logger);
  loggerRef.current = props.logger;
  const onSaveStatusChangeRef = useRef(props.onSaveStatusChange);
  onSaveStatusChangeRef.current = props.onSaveStatusChange;

  // 上書きしてよいと確認できた保存先。確認は、保存先ごとに初回だけ出す。毎回聞くと、
  // 読まずに押すようになる。
  //
  // 入れるのは、確認で「上書き保存する」を押した保存先（その保存をやめたら外す）と、名前を付けて
  // 保存で選んだ保存先だけ。自動保存では入れない。入れると、確認が 1 度も出ないまま上書きが続く。
  const overwriteConfirmedRef = useRef<Set<string>>(new Set());

  // そのパスのファイルと同じだと分かっている中身。上書き保存で書き込みを省くかを、これとの一致で
  // 決める。保存の途中で取り消すことがあるので、未保存の印だけでは決めない。
  //
  // 参照で比べるので、中身が同じでも参照が違えば書き込む（安全な側）。修復せずに開いたときと、
  // 保存できたときに更新し、新規・世代からの復元・修復して開いたときに捨てる。
  const lastWrittenRef = useRef<WrittenContent | null>(null);

  /**
   * 現在の文書を手動で保存できるまでは自動保存しない（FR-108）。保存先ごとの確認の印と、開いてから
   * 保存できたかは別のもの。保存できた時刻は文書の差し替えで null になる。
   */
  const autoSaveArmed = useCallback((): boolean => {
    const path = contextRef.current.savePath;
    return path !== null && savedAtMsRef.current !== null && overwriteConfirmedRef.current.has(path);
  }, []);

  const publishSaveStatus = useCallback((): void => {
    onSaveStatusChangeRef.current?.({
      savePath: contextRef.current.savePath,
      savedAtMs: savedAtMsRef.current,
      autoSaveArmed: autoSaveArmed(),
      destinationRetracted: contextRef.current.destinationRetracted,
      restoredFrom: contextRef.current.restoredFrom,
      autoSaveFailure: autoSaveFailureRef.current,
    });
  }, [autoSaveArmed]);

  // 保存先の状態の番号。新規・読み込み・保存のたびに増える。上書きの確認の前後で差し替わったかを
  // 調べる（`decideSaveAfterConfirm`）。
  const contextGenRef = useRef(0);

  // 開いている文書の番号。保存では増えず、開く・新規で文書が替わったときだけ増える。保存は頼まれた
  // 時点の番号を持ち、書く前に違っていれば中止する（`bridge.ts` の `performSave`）。
  const documentGenRef = useRef(0);

  // このコンポーネントがマウントされているか。開いた後の計算は、アンマウントされたら続けない。
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const statusMessagesRef = useRef(props.statusMessages);
  statusMessagesRef.current = props.statusMessages;

  // 保存先が変わる所は、必ずここを通る。App へも必ず知らせるので、タイトルと状態行に古い保存先が
  // 残らない。
  const applyContext = useCallback(
    (next: SaveContext) => {
      contextRef.current = next;
      contextGenRef.current += 1;
      publishSaveStatus();
    },
    [publishSaveStatus],
  );

  // 初回のマウントで一度知らせる（保存先未確定の新規 = タイトルは「（新規・未保存）」）。
  useEffect(() => {
    publishSaveStatus();
  }, [publishSaveStatus]);

  /**
   * 背景地図の画像。`DomainProject` は参照しか持たず、画像は読み込みの
   * 応答（`LoadResponse`）でしか届かない。ここに持っておき、保存のときに書き込む。持たないと、
   * 次の保存で画像が空になる。
   *
   * 入れるのは、確定したプロジェクトの画像だけ。
   */
  interface LoadedAssets {
    readonly baseMapImage: Uint8Array;
  }
  const loadedAssetsRef = useRef<LoadedAssets>({
    baseMapImage: new Uint8Array(),
  });
  // 未保存の印の基準になる背景地図（参照と画像）。ストアの基準（`savedDomain`）と同じときに
  // 更新する。`lastWrittenRef` は新規のときに無いので、これとは別に持つ。起動直後の空の
  // プロジェクトの背景地図も基準にする。
  const savedBaseMapRef = useRef<{ readonly ref: object; readonly bytes: Uint8Array } | null>({
    ref: store.getState().domain.baseMap,
    bytes: loadedAssetsRef.current.baseMapImage,
  });
  // 開いたファイルの画像のバイト列。読めないことを知らせたら空にする。
  const openedBaseMapRef = useRef<Uint8Array | null>(null);
  const resetLoadedAssets = useCallback(() => {
    loadedAssetsRef.current = { baseMapImage: new Uint8Array() };
  }, []);

  /**
   * 書く中身が、今の保存先のファイルと同じなら、保存済みの基準にし直して未保存の印を消し、
   * 真を返す。中身が同じでも、印が付いていることがある。保存先が未確定なら、名前を付けて
   * 保存になるので偽。
   *
   * Ctrl+S を押したときと、待っていた上書き保存の番が来たとき（`bridge.ts` の `performSave`）に
   * 呼ぶ。
   */
  const adoptUnchangedContent = useCallback((): boolean => {
    const last = lastWrittenRef.current;
    const unchanged =
      !needsSaveAs(contextRef.current) &&
      last !== null &&
      last.path === contextRef.current.savePath &&
      sameWrittenSnapshot(last.snapshot, currentSnapshot(store.getState(), loadedAssetsRef.current));
    if (unchanged) {
      store.getState().markProjectSaved();
      // 画面とファイルの内容が同じなので、前の自動保存の失敗通知も消す。
      if (autoSaveFailureRef.current !== null) {
        autoSaveFailureRef.current = null;
        publishSaveStatus();
      }
    }
    return unchanged;
  }, [store, publishSaveStatus]);

  // 読み込んだ画像を、確定するまで置いておく場所。
  //
  // 応答が届いた時点では、まだこのファイルが開くとは限らない（修復の画面で中止するなど）。
  // ここで保存用・表示用に入れると、前のプロジェクトの記録と新しいファイルの画像が、次の保存で
  // 1 つのファイルに混ざる。確定した後に {@link promotePendingAssets} が移し、開かなかったときは
  // 捨てる。
  const pendingAssetsRef = useRef<LoadedAssets | null>(null);

  // 保存先を確定するための印（`LoadResponse.commitToken`）を、確定するまで置いておく場所。
  // 画像と同じときに入れ、同じときに捨てる。プロジェクトが確定した後にメインプロセスへ返す。
  // 先に保存先を移すと、修復を中止した後の Ctrl+S が、開かなかったファイルを上書きする。
  const pendingLoadTokenRef = useRef<string | null>(null);

  // メインプロセスへ送った、保存先の確定の応答。保存は、これを待ってから保存先を決める。
  // 確定に失敗したら保存先を取り下げるので、待たないと、前のファイルへ書いてしまう。
  const loadCommitRef = useRef<Promise<void>>(Promise.resolve());

  // 世代から開いたことの印。上の 2 つと同じときに入れ、同じときに捨てる。{@link reflectProject} が
  // 見て、保存先を確定しない。捨て忘れると、次に開いた普通のファイルまで「世代から復旧」と出る。
  const pendingRestoredRef = useRef<RestoredFrom | null>(null);

  // 最新の `onBaseMapImageChange`。下の `host` や副作用を作り直さずに、常に最新のものを呼ぶため ref
  // に保持する。
  const onBaseMapImageChangeRef = useRef(props.onBaseMapImageChange);
  onBaseMapImageChangeRef.current = props.onBaseMapImageChange;

  // 背景地図の差し替えを置いておく場所。
  const ownStagingRef = useRef<BasemapStaging | null>(null);
  ownStagingRef.current ??= new BasemapStaging();
  const staging: BasemapStaging = props.basemapStaging ?? ownStagingRef.current;
  useEffect(() => {
    // 設定を確定するときに、差し替える前の背景地図へ現在の画像を結び付けるための取得関数。
    staging.bindCurrentBytes(() => loadedAssetsRef.current.baseMapImage);
    // 開いたファイルの画像が読めず、同梱の地図に替わったら、1 度だけ知らせる。設定で選んだ画像は
    // 選んだときに断るので、ここでは知らせない。修復などの知らせの後ろに続けて出す。
    staging.bindUnusable((bytes) => {
      if (openedBaseMapRef.current !== bytes) return;
      openedBaseMapRef.current = null;
      const opened = documentGenRef.current;
      queueMicrotask(() => {
        if (!mountedRef.current || documentGenRef.current !== opened) return;
        statusMessagesRef.current?.noticeAfterKeepingAction(REPAIR_STRINGS.baseMapUnusable);
      });
    });
    // ストアの背景地図の参照が変わったら（差し替えの確定・取り消し・やり直し）、結び付けた画像を
    // 保存用・表示用に入れる。結び付いていない参照（読み込み・新規）は、読み込みの側で入れるので
    // 何もしない。
    let lastRef = store.getState().domain.baseMap;
    return store.subscribe((s) => {
      const ref = s.domain.baseMap;
      if (ref === lastRef) return;
      lastRef = ref;
      const bytes = staging.bytesOf(ref);
      if (bytes === undefined || bytes === loadedAssetsRef.current.baseMapImage) return;
      loadedAssetsRef.current = { ...loadedAssetsRef.current, baseMapImage: bytes };
      onBaseMapImageChangeRef.current?.(bytes);
      // 保存済みの基準と同じ参照・同じ画像へ戻ったら、未保存の印を付けない（付いていれば消す）。
      const saved = savedBaseMapRef.current;
      const matchesSaved = saved !== null && saved.ref === ref && saved.bytes === bytes;
      s.markBaseMapBytesDirty(matchesSaved);
    });
  }, [store, staging]);

  /**
   * 確定しなかった読み込みの画像などを捨てる。読み込みの終わりに必ず呼ばれる。何も無ければ
   * 何もしない。
   */
  const discardPendingAssets = useCallback(() => {
    pendingAssetsRef.current = null;
    // 保存先を確定するための印も一緒に捨てる。
    pendingLoadTokenRef.current = null;
    // 「世代から開いた」印も同じ場所で捨てる。
    pendingRestoredRef.current = null;
  }, []);

  /**
   * 置いておいた画像を、保存用と表示用に入れる。プロジェクトがストアに入った後の
   * `reflectProject` からだけ呼ぶ。
   */
  const promotePendingAssets = useCallback(() => {
    const staged = pendingAssetsRef.current;
    if (staged === null) {
      // ここへ来るときは、画像が必ず置いてあるはず。無ければ配線の間違いなので、
      // 開発中だけ警告する。プロジェクトはもう確定しているので、例外にはしない。
      if (import.meta.env.DEV) {
        console.warn(
          '[file-ops] promotePendingAssets: reflect committed but no staged capture; ' +
            'asset/display promotion skipped (UC1 invariant surfaced — not fatal).',
        );
      }
      return;
    }
    pendingAssetsRef.current = null;
    loadedAssetsRef.current = staged;
    openedBaseMapRef.current = staged.baseMapImage;
    // 表示へも、同じ画像を渡す。空なら、描画側が同梱の地図を出す。
    onBaseMapImageChangeRef.current?.(staged.baseMapImage);
  }, []);

  // 書いている保存の、中身の控え。書き込みは非同期なので、その間に利用者が変えた分はファイルに
  // 無い。書き終わったときに参照が全部同じときだけ、未保存の印を消す。設定だけの変更も
  // 見落とさないよう、プロジェクトと設定の両方を比べる。
  type SavedSnapshot = WrittenSnapshot;
  const savedSnapshotRef = useRef<SavedSnapshot | null>(null);

  // 保存を始めたときの {@link SaveContext}。書いている間に別のファイルが開いたら、参照が変わる。
  // そのときは、この保存の保存先を当てない。
  const saveStartContextRef = useRef<SaveContext | null>(null);

  // 書いている間に何も変わっていなければ、未保存の印を消す。
  //
  // 変わっていたら、書けた中身を基準にし直す。しないと、取り消しで書く前の中身へ戻ったときに、
  // ファイルとは違うのに印が消える。別の文書へ移っていたら（`sameDocument` が偽）、
  // 今の文書の基準には触らない。
  const markClean = useCallback((sameDocument: boolean) => {
    const snapshot = savedSnapshotRef.current;
    if (snapshot === null || !sameDocument) return;
    if (sameWrittenSnapshot(snapshot, currentSnapshot(store.getState(), loadedAssetsRef.current))) {
      store.getState().markProjectSaved();
      return;
    }
    store.getState().markProjectWritten(snapshot);
  }, [store]);

  const { opInFlightRef, noteLoadStarted, loadSettled, runExclusive } = useFileOperationLatch(
    store, props.onLoadActivity, discardPendingAssets,
  );

  const [pendingUnsaved, setPendingUnsaved] = useState<PendingUnsaved | null>(null);
  const [pendingRepair, setPendingRepair] = useState<PendingRepair | null>(null);
  // 修復の行は、修復を仮適用して作る（{@link buildRepairRows}）ので、再描画するたびには作り
  // 直さない。
  const repairContext = useMemo(
    () => (pendingRepair === null ? undefined : { project: pendingRepair.project, calendar, tried: pendingRepair.tried }),
    [pendingRepair, calendar],
  );
  const { pendingBackupList, backupFeatureCounts, pickingBackupSource, promptBackupList, pickBackupSource } =
    useBackupListPrompt(api);
  const [pendingOverwrite, setPendingOverwrite] = useState<PendingOverwrite | null>(null);
  const [pendingPreSave, setPendingPreSave] = useState<PendingPreSave | null>(null);
  // 保存前の確認が答えを待っている間は、自動保存をしない。すると、［キャンセル］を押した直後に、
  // 待っていた自動保存が書いてしまう。
  const preSaveWaitingRef = useRef(false);
  const [repairUnresolved, setRepairUnresolved] = useState(false);

  /**
   * 上書きの確認を経てから保存する関数。`ports` から作り、`host` が使うため、循環しないよう ref を
   * 挟む。
   */
  const saveWithOverwriteConfirmRef = useRef<(() => Promise<SaveOutcome>) | null>(null);

  const host: FileOpsHost | null = useMemo(() => {
    if (api === null) return null;
    // 読み込みの応答から画像を取り、置いておく。この先の変換（`load-adapter.ts`）が画像を
    // 落とすので、画像が見えるのはここだけ。確定はまだしない（{@link promotePendingAssets}）。
    const captureAssets = (response: LoadResponse): LoadResponse => {
      if (response.ok) {
        pendingAssetsRef.current = {
          baseMapImage: response.baseMapImage,
        };
        // 保存先を確定するための印も、一緒に置いておく。
        pendingLoadTokenRef.current = response.commitToken ?? null;
        // 世代から開いた読み込みだけが持つ印。普通の読み込みでは null に戻す。
        pendingRestoredRef.current = response.restoredFrom ?? null;
      } else {
        // 読み込めなかったので、置いておいたものを捨てる。
        discardPendingAssets();
      }
      return response;
    };
    const capturingApi: TimeMapApi = {
      ...api,
      load: async () => {
        noteLoadStarted();
        return captureAssets(await api.load());
      },
      loadDropped: async (droppedPath: string) => {
        noteLoadStarted();
        return captureAssets(await api.loadDropped(droppedPath));
      },
      // 世代から開くのも同じ捕捉点を通す（資産・トークン・「世代から」の印を渡す）。
      openBackup: async (id: string) => {
        noteLoadStarted();
        return captureAssets(await api.openBackup(id));
      },
    };
    const buildSaveRequest = (): SaveRequest => {
      // この保存が書く中身の参照を控える。書き終わったときに比べる。
      const state = store.getState();
      const domain = state.domain;
      savedSnapshotRef.current = currentSnapshot(state, loadedAssetsRef.current);
      // この保存を始めたときの保存先の状態を控える。
      saveStartContextRef.current = contextRef.current;
      // 画面の設定はストアにあり、プロジェクトの中には無い。保存のときだけ入れる。
      // 新しいオブジェクトを作るので、ストアの参照は変わらない。
      const domainToSave: DomainProject = {
        ...domain,
        uiSettings: toPersistedUiSettings(state.projectSettings),
      };
      // 持っている背景地図の画像を書き込む。
      const assets = loadedAssetsRef.current;
      return {
        // 地物が全部無くなった頂点の付け替えの記録は、ファイルにだけ書かない。編集中は、
        // 取り消しのために持ち続ける。
        manifest: serialize(pruneOrphanSnapMarks(domainToSave)),
        baseMapImage: assets.baseMapImage,
      };
    };
    return {
      api: capturingApi,
      buildSaveRequest,
      needsSaveAs: () => needsSaveAs(contextRef.current),
      adoptUnchangedContent,
      documentGeneration: () => documentGenRef.current,
      loadCommitSettled: () => loadCommitRef.current,
      loadSettled,
      // 保存の直前の検査。開き直すと地物が失われる形なら、理由を返して止める。
      // 年をまたぐ食い違いだけなら、続けるかを聞く。自動保存では聞けないので、そのまま保存する
      // （開いたときに修復を聞かれる）。
      preSaveGate: async (origin) => {
        const domain = store.getState().domain;
        const problems = checkBeforeSave(domain, calendar);
        if (problems.length === 0) return { kind: 'proceed' };
        const blocked = preSaveBlockMessage(problems, (id) => nameOfFeatureIn(domain, id, undefined, calendar));
        if (blocked !== null) return { kind: 'block', message: blocked };
        if (origin === 'auto' || !problems.some((p) => !isBlockingPreSaveProblem(p))) {
          return { kind: 'proceed' };
        }
        const lines = preSaveConfirmLines(
          problems,
          (id, at) => nameOfFeatureIn(domain, id, at, calendar),
          (at) => formatTimePoint(at),
        );
        preSaveWaitingRef.current = true;
        const confirmed = await new Promise<boolean>((resolve) => {
          setPendingPreSave({
            lines,
            resolve: (ok) => {
              preSaveWaitingRef.current = false;
              setPendingPreSave(null);
              resolve(ok);
            },
          });
        });
        return confirmed ? { kind: 'proceed' } : { kind: 'cancel' };
      },
      onSaved: (path: string, info) => {
        // 保存を始めたときと同じ文書か。違えば、この保存の結果を今の文書の表示に出さない。
        const sameDocument = contextRef.current === saveStartContextRef.current;

        // 名前を付けて保存の画面で選んだ保存先は、確認済みにする。自動保存では入れない。
        if (info.viaSaveAsDialog && info.origin === 'manual') {
          overwriteConfirmedRef.current.add(path);
        }
        // 書き込めたなら、その後の編集に関係なく、保存先を更新する。ただし、書いている間に別の
        // ファイルが開いていたら、古い保存先へ戻さない。
        if (sameDocument) {
          savedAtMsRef.current = Date.now();
          // 書けたので、前の自動保存の失敗の知らせは消す。
          autoSaveFailureRef.current = null;
          applyContext(contextAfterSave(contextRef.current, path));
          // 保存できた内容を、このパスの内容として記録する（上書き保存を省略するための比較対象）。
          const written = savedSnapshotRef.current;
          lastWrittenRef.current = written === null ? null : { path, snapshot: written };
          if (written !== null) {
            savedBaseMapRef.current = { ref: written.domain.baseMap, bytes: written.baseMapImage };
            // 書いている間に背景地図が替わっていたら、未保存の印を付け直す。プロジェクトの比較は
            // 参照と範囲しか見ないので、画像の違いはここで見る。
            const live = store.getState();
            live.markBaseMapBytesDirty(
              live.domain.baseMap === written.domain.baseMap &&
                loadedAssetsRef.current.baseMapImage === written.baseMapImage,
            );
          }
        }
        // 書いている間に何も変わっていなければ、未保存の印を消す。
        markClean(sameDocument);
        // 保存先が変わらないときも、時刻は変わるので知らせる。
        publishSaveStatus();
        // 自動保存の成功では「直前の結果」を書き替えない。利用者が読もうとしている文が、
        // 勝手に消える。別の文書へ移った後の完了も出さない。
        if (info.origin === 'manual' && sameDocument) {
          const name = fileNameOf(path) ?? path;
          if (info.backupFailed) statusMessagesRef.current?.notice(OVERWRITE_STRINGS.savedWithoutBackup(name));
          else statusMessagesRef.current?.success(OVERWRITE_STRINGS.saved(name));
        }
      },
      // 未保存かどうかは、ストアの `projectDirty` だけで見る。編集でも設定の変更でも付く。
      isDirty: () => store.getState().projectDirty,
      promptUnsaved: (replacement) =>
        new Promise<UnsavedChoice>((resolve) => {
          // 確認の画面へフォーカスが移る前に止める。止めないと、一覧で入力中の内容が破棄され、
          // ［キャンセル］でも戻らない。
          const releaseLedgerDraft = replacement?.ledger
            ? ledgerDraftStatus?.hold()
            : undefined;
          setPendingUnsaved({
            ...(replacement === undefined ? {} : { replacement }),
            resolve: (choice) => {
              setPendingUnsaved(null);
              releaseLedgerDraft?.();
              resolve(choice);
            },
          });
        }),
      promptRepair: (
        report: ConsistencyReport,
        isRetry: boolean,
        project: DomainProject,
        tried?: readonly TriedRepair[],
      ) =>
        new Promise<RepairChoices | null>((resolve) => {
          // 1 回目の修復で解消しなかったときは、その旨を画面に出す。
          setRepairUnresolved(isRetry);
          setPendingRepair({
            report,
            namer: buildRepairNamer(project),
            project,
            tried,
            resolve: (choices) => {
              setPendingRepair(null);
              setRepairUnresolved(false);
              resolve(choices);
            },
          });
        }),
      reflectProject: (project: DomainProject, path: string, info?: ReflectInfo) => {
        // プロジェクトと設定を一度に差し替え、前のプロジェクトの選択・ツール・フォーカスを捨てる
        // （{@link reflectLoadedProject}）。途中で失敗したら、前のプロジェクトのまま残る。
        //
        // 世代から開いて修復した中身は、どのファイルにも無い。保存済みにすると、閉じるときに
        // 聞かれずに失われるので、未保存で始める。
        const notOnDisk = pendingRestoredRef.current !== null && info?.repaired === true;
        store.getState().reflectLoadedProject(project, {
          // アプリ全体設定は渡さない（読み込みで変えない。1-3）。
          projectSettings: projectSettingsOfRoot(project),
          ...(notOnDisk ? { notOnDisk: true } : {}),
        });
        // 前の文書のために頼まれていた保存は、もう書かない。
        documentGenRef.current += 1;
        // 一覧で入力中の内容は、差し替えが確定したここで理由文なしに消す。
        ledgerDraftStatus?.discardForReplacement();
        // 開き直したら「このセッションではまだ保存していない」へ戻す（状態行は「未保存」）。
        savedAtMsRef.current = null;
        autoSaveFailureRef.current = null;
        // プロジェクトを開き直したので、「直前の結果」を消す。
        statusMessagesRef.current?.clear();
        // 世代から開いたら、保存先を確定しない。世代のパスを保存先にすると、次の Ctrl+S で世代が
        // 上書きされる。メインプロセスの側も同じ。
        const restoredFrom = pendingRestoredRef.current;
        pendingRestoredRef.current = null;
        applyContext(
          restoredFrom === null
            ? contextForLoadedFile({ path })
            : contextForRestoredBackup({ restoredFrom }),
        );
        // 画像は、プロジェクトがストアに入った後に入れる。先に入れると、前のプロジェクトのままで
        // 画像だけ替わった地図を描いてしまう。
        //
        // 設定で選んで置いてある画像は、前のプロジェクトのもの。設定を開いたままでもファイルを
        // 落として開けるので、ここで捨てる。
        staging.discard();
        promotePendingAssets();
        // 修復していない普通のファイルなら、今の中身はそのファイルと同じ。修復した中身や世代の
        // 中身は違うので、覚えない。
        lastWrittenRef.current =
          info?.repaired === true || restoredFrom !== null
            ? null
            : { path, snapshot: currentSnapshot(store.getState(), loadedAssetsRef.current) };
        // 未保存の印の基準になる背景地図。ストアの基準と同じ条件で更新する。基準を作らないのは、
        // 世代から開いて修復したときだけ（上の `notOnDisk`）。
        savedBaseMapRef.current =
          restoredFrom !== null && info?.repaired === true
            ? null
            : { ref: store.getState().domain.baseMap, bytes: loadedAssetsRef.current.baseMapImage };
        // プロジェクトが確定したので、メインプロセスに保存先を確定してもらう。
        // 読み込みは待たないが、保存はこの応答を待つ（`loadCommitRef`）。
        //
        // 失敗したら、画面の側の保存先を取り下げる。取り下げないと、次の保存が、前のファイルへこの
        // プロジェクトを書く。その間に別のファイルが開いていれば、取り下げない。
        const commitToken = pendingLoadTokenRef.current;
        pendingLoadTokenRef.current = null;
        if (commitToken !== null) {
          const committedContext = contextRef.current;
          loadCommitRef.current = (async () => {
            let moved: boolean;
            try {
              moved = await api.commitLoadedPath(commitToken);
            } catch {
              moved = false;
            }
            if (!moved && contextRef.current === committedContext) {
              applyContext(contextWithoutSaveTarget(contextRef.current));
            }
          })();
        }
      },
      logSaveException: (error) => {
        loggerRef.current?.log(LOG_LEVEL.Error, OVERWRITE_STRINGS.logException, { cause: describeCause(error) });
      },
      notify: (message: string) => {
        if (typeof globalThis.alert === 'function') globalThis.alert(message);
      },
      // 修復の結果は、反映（状態行を消す）のあとで状態行に出す。
      reportRepairOutcome: (summary) => {
        statusMessagesRef.current?.notice(REPAIR_STRINGS.loaded(summary));
      },
      // 開くときに記録を移した件数。修復の通知があれば、その後ろに続けて表示する。
      reportOwnSeriesMoved: (count: number) => {
        statusMessagesRef.current?.noticeAfter(REPAIR_STRINGS.movedToOwnSeries(count));
      },
      // ファイルを開いた後で数え終わるので、その間に出た別の結果があれば、消さずに後ろへ足す。
      reportUnsharedSeams: (count: number) => {
        statusMessagesRef.current?.noticeAfterKeepingAction(REPAIR_STRINGS.unsharedSeams(count));
      },
      // 開いた記録を数える計算を、画面に出した後で、区切りながら進める。別のファイルを開くか
      // 新規にしたら（文書の番号が変わったら）、次の区切りでやめる。
      // 編集・取り消し・保存ではやめず、開いた時点の記録を最後まで数える。例外は、想定外のエラーの
      // 処理（`discovery/global-handlers.ts`）へ渡す。
      runAfterReflect: (steps, onFinished) => {
        const opened = documentGenRef.current;
        runBackgroundSteps(steps, {
          isCurrent: () => mountedRef.current && documentGenRef.current === opened,
          onFinished: (result) => {
            if (result !== undefined) onFinished(result);
          },
          onError: (error) => {
            throw error;
          },
        });
      },
      reportBrokenTerritoryRings: (count: number) => {
        statusMessagesRef.current?.noticeAfter(REPAIR_STRINGS.brokenTerritoryRings(count));
      },
      reportLineZeroLengthEdges: (count: number) => {
        statusMessagesRef.current?.noticeAfter(REPAIR_STRINGS.lineZeroLengthEdges(count));
      },
      // 壊れた領土リングの件数とは分けて、どの地物のどの年の形かを表示する。
      reportWorldCirclingRings: (rings) => {
        statusMessagesRef.current?.noticeAfter(
          REPAIR_STRINGS.worldCirclingRings(
            rings.map((ring) => REPAIR_STRINGS.worldCirclingRingShape(ring.featureName, formatTimePoint(ring.at))),
          ),
        );
      },
      // 未保存の確認の「保存して続行」も、上書きの確認を通す。もう排他の中にいるので、
      // 確認では排他を取り直さない。
      saveWithOverwriteConfirm: () =>
        saveWithOverwriteConfirmRef.current?.() ?? Promise.resolve({ kind: SAVE_OUTCOME.Busy }),
      calendar,
    };
  }, [
    api,
    store,
    calendar,
    applyContext,
    markClean,
    promotePendingAssets,
    discardPendingAssets,
    adoptUnchangedContent,
    loadSettled,
  ]);

  const ports: FileCommandPorts | null = useMemo(
    () => (host === null ? null : {
      ...buildFileCommandPorts(host),
      readReplacement: () => {
        const state = store.getState();
        const snapshot = currentSnapshot(state, loadedAssetsRef.current);
        return {
          drawing: readProjectDrawing(store),
          pausedChange: readPausedChange(store),
          calculatingEdit: readCalculatingEdit(store),
          drawingFields: addDraftStore?.readReplacementFields() ?? null,
          propertyDraft: propertyDraftStatus?.readReplacementDraft() ?? null,
          ledgerDraft: ledgerDraftStatus?.readReplacementDraft() ?? null,
          // 選んで［保存］を待つ背景地図の画像も、設定の画面の保存していない値である。
          settingsDraft: settingsDraftStatus?.readDraft() ?? staging.peek(),
          nonce: state.projectLoadNonce,
          matchesCurrentContents: () =>
            sameWrittenSnapshot(snapshot, currentSnapshot(store.getState(), loadedAssetsRef.current)),
        };
      },
    }),
    [host, addDraftStore, propertyDraftStatus, ledgerDraftStatus, settingsDraftStatus, staging, store],
  );

  /**
   * 保存の結果を、状態行の 1 か所に出す。OS の警告は出さない。やめたときは、成功と間違えないよう
   * 中立の色にする。成功の文は、ファイル名を知っている `onSaved` が出す。
   */
  const reportSaveOutcome = useCallback((outcome: SaveOutcome): void => {
    switch (outcome.kind) {
      case SAVE_OUTCOME.Saved:
      case SAVE_OUTCOME.Busy:
      case SAVE_OUTCOME.DestinationChanged:
        return;
      case SAVE_OUTCOME.Cancelled:
        statusMessagesRef.current?.notice(OVERWRITE_STRINGS.cancelled);
        return;
      case SAVE_OUTCOME.Unchanged:
        statusMessagesRef.current?.notice(OVERWRITE_STRINGS.noChanges);
        return;
      case SAVE_OUTCOME.DocumentChanged:
        statusMessagesRef.current?.notice(OVERWRITE_STRINGS.documentChanged);
        return;
      case SAVE_OUTCOME.WriteFailed:
        statusMessagesRef.current?.failure(OVERWRITE_STRINGS.failedWith(outcome.message));
        return;
      default: {
        const _never: never = outcome;
        return _never;
      }
    }
  }, []);

  const promptOverwrite = useCallback(
    (savePath: string) =>
      new Promise<boolean>((resolve) => {
        setPendingOverwrite({
          savePath,
          resolve: (confirmed) => {
            setPendingOverwrite(null);
            resolve(confirmed);
          },
        });
      }),
    [],
  );

  /**
   * 上書きの確認を通してから保存する。
   *
   * `takeLatch` は、確認の間、ほかのファイル操作を止めるか。
   * - 真: 利用者が保存したとき。止めないと、確認の間に別のファイルが開き、確認していない
   *   ファイルへ書いてしまう。止められなければ、この保存をやめる。
   * - 偽: 未保存の確認の「保存して続行」から。もう排他の中にいるので、取り直すと自分で詰まる。
   */
  const runGuardedSave = useCallback(
    async (
      ports: FileCommandPorts,
      options: { readonly takeLatch: boolean },
    ): Promise<SaveOutcome> => {
      const savePath = contextRef.current.savePath;
      let newlyConfirmed: string | null = null;
      if (savePath !== null && !overwriteConfirmedRef.current.has(savePath)) {
        const generationAtPrompt = contextGenRef.current;
        const confirmed = options.takeLatch
          ? await runExclusive(() => promptOverwrite(savePath))
          : await promptOverwrite(savePath);
        // 別のファイル操作が進んでいる。書かず、状態行にも出さない。
        if (confirmed === undefined) return { kind: SAVE_OUTCOME.Busy };
        const decision = decideSaveAfterConfirm({
          confirmed,
          pathAtPrompt: savePath,
          generationAtPrompt,
          pathNow: contextRef.current.savePath,
          generationNow: contextGenRef.current,
        });
        if (decision === SAVE_AFTER_CONFIRM.Cancel) {
          statusMessagesRef.current?.notice(OVERWRITE_STRINGS.cancelled);
          return { kind: SAVE_OUTCOME.Cancelled };
        }
        if (decision === SAVE_AFTER_CONFIRM.DestinationChanged) {
          statusMessagesRef.current?.failure(OVERWRITE_STRINGS.destinationChanged);
          return { kind: SAVE_OUTCOME.DestinationChanged };
        }
        overwriteConfirmedRef.current.add(savePath);
        newlyConfirmed = savePath;
        // 確認だけでは自動保存を始めない。実際に保存できたら onSaved が素性を上げ直す。
        publishSaveStatus();
      }
      const outcome = await saveCommand(ports);
      // 続く確認でやめたら、上書きの確認も取り消す。前から確認済みの保存先は外さない。
      if (outcome.kind === SAVE_OUTCOME.Cancelled && newlyConfirmed !== null) {
        overwriteConfirmedRef.current.delete(newlyConfirmed);
        publishSaveStatus();
      }
      reportSaveOutcome(outcome);
      return outcome;
    },
    [promptOverwrite, publishSaveStatus, reportSaveOutcome, runExclusive],
  );

  // いつも最新の関数に入れ替える。
  saveWithOverwriteConfirmRef.current =
    ports === null ? null : () => runGuardedSave(ports, { takeLatch: false });

  useEffect(() => {
    if (ports === null) return undefined;
    const initialiseNewProject = (): void => {
      // 空のプロジェクトにし、設定も既定へ戻し、選択・ツール・フォーカスを解除する。
      const empty = buildEmptyProject();
      store.getState().reflectLoadedProject(empty, { projectSettings: projectSettingsOfRoot(empty) });
      // 文書が替わった。
      documentGenRef.current += 1;
      // 一覧で入力中の内容は、差し替えが確定したここで理由文なしに消す。
      ledgerDraftStatus?.discardForReplacement();
      savedAtMsRef.current = null;
      autoSaveFailureRef.current = null;
      lastWrittenRef.current = null;
      statusMessagesRef.current?.clear();
      applyContext(buildNewProjectContext());
      // メインプロセスにも、保存先や世代の一覧の基準を捨ててもらう。しないと、名前を付けて保存の
      // 既定が前のファイルの名前になる。完了は待たない。次の保存は、必ずこの後に届く。
      if (api !== null) void api.forgetSaveTarget().catch(() => undefined);
      // 設定で選んで置いてある背景地図も捨てる。
      staging.discard();
      // 前のプロジェクトの背景地図の画像を捨てる。
      resetLoadedAssets();
      // 新規の背景地図（参照と空の画像）を、未保存の印の基準にする。
      savedBaseMapRef.current = {
        ref: store.getState().domain.baseMap,
        bytes: loadedAssetsRef.current.baseMapImage,
      };
      // 表示も同梱の地図へ戻す。
      onBaseMapImageChangeRef.current?.(new Uint8Array());
    };
    // 開く・新規は、同時に 1 つだけにする。確認の途中で来た 2 つ目は捨てる。保存は、`bridge.ts` が
    // 順番に並べるので、止めない。
    // 保存先を選ぶ画面・保存前の確認を出している間は長く待つ。その間に頼まれた新規・開くは、
    // 保存が終わった後に遅れて実行せず、その場で断って知らせる（B1555）。書いているだけの
    // 保存では、今までどおり終わるのを待ってから未保存の確認を出す。
    const refuseWhileSaveDialog = (): boolean => {
      if (ports.saveDialogPending?.() !== true && !preSaveWaitingRef.current) return false;
      statusMessagesRef.current?.notice(ADD_STRINGS.saveNavigationNotApplied('other'));
      return true;
    };
    registry.register(COMMAND_ID.FileNew, {
      run: () => {
        if (refuseWhileSaveDialog()) return;
        void runExclusive(() => newProjectCommand(ports, initialiseNewProject));
      },
    });
    registry.register(COMMAND_ID.FileOpen, {
      run: () => {
        if (refuseWhileSaveDialog()) return;
        void runExclusive(() => openCommand(ports));
      },
    });
    // 一覧・未保存の確認・読み込みを、1 つの排他の中で行う。
    registry.register(COMMAND_ID.FileOpenBackup, {
      run: () => {
        if (refuseWhileSaveDialog()) return;
        void runExclusive(() => openBackupCommand(ports, promptBackupList));
      },
    });
    // 保存は、確認の間だけ排他を取る。保存どうしの順番は `bridge.ts` が守る。
    registry.register(COMMAND_ID.FileSave, {
      run: () => {
        // 書く中身がファイルと同じなら、書かない。書くと、世代が 1 つ増えて、古い世代が押し
        // 出される。上書きの確認も出さない。
        //
        // 書いている保存があるときは、ここでは省かない。比べる中身がまだ前のもので、
        // 答えが変わりうる。順番を待ち、番が来たときに比べる（`bridge.ts` の `performSave`）。
        if (!ports.savePending() && adoptUnchangedContent()) {
          statusMessagesRef.current?.notice(OVERWRITE_STRINGS.noChanges);
          return;
        }
        void runGuardedSave(ports, { takeLatch: true });
      },
    });
    registry.register(COMMAND_ID.FileSaveAs, {
      run: () => void saveAsCommand(ports).then(reportSaveOutcome),
    });
    return () => {
      registry.unregister(COMMAND_ID.FileNew);
      registry.unregister(COMMAND_ID.FileOpen);
      registry.unregister(COMMAND_ID.FileOpenBackup);
      registry.unregister(COMMAND_ID.FileSave);
      registry.unregister(COMMAND_ID.FileSaveAs);
    };
  }, [
    ports,
    registry,
    store,
    applyContext,
    resetLoadedAssets,
    runExclusive,
    runGuardedSave,
    reportSaveOutcome,
    promptBackupList,
    api,
    adoptUnchangedContent,
  ]);

  // 未保存かどうかは、ストアの `projectDirty` だけで見る。

  // 自動保存の合図を受けて、手動と同じ流れで保存する。
  useEffect(() => {
    if (api === null || ports === null) return undefined;
    // 開く・新規・終了などの確認が出ている間は、自動保存をしない。自動保存のほうは排他を取らない
    // （利用者の操作を止めないため）。
    return api.onAutoSaveTick(() => {
      if (opInFlightRef.current) return;
      // 保存の操作が進んでいる間（名前を付けて保存の画面を開いている間を含む）に来た合図は、
      // 待たせずに見送る（B1532）。並ばせると、キャンセルした直後に元のファイルへ書いてしまう。
      // 次の時刻に保存する。
      if (ports.savePending()) return;
      // 保存前の確認画面で応答を待っている間は書き込まない（確認結果より先に処理を進めない）。
      if (preSaveWaitingRef.current) return;
      // この文書でまだ保存できていない間や、未確定の保存先には書き込まない。状態行の「最終保存」の
      // 欄に表示する（`publishSaveStatus` の `autoSaveArmed`）。
      if (!autoSaveArmed()) return;
      // 変更が無ければ書かない。書くと、更新時刻と世代が毎回変わる。
      if (!store.getState().projectDirty) return;
      // 自動保存は「直前の結果」を書き替えない。保存できなかったときは「最終保存」の枠に出し、
      // 保存できたら `onSaved` が消す。中止したときは何も出さない。
      const noteFailure = (detail: string): void => {
        autoSaveFailureRef.current = detail;
        publishSaveStatus();
      };
      void ports.autoSave().then(
        (outcome) => {
          if (outcome.kind === SAVE_OUTCOME.WriteFailed) {
            noteFailure(OVERWRITE_STRINGS.failedWith(outcome.message));
          }
        },
        () => noteFailure(OVERWRITE_STRINGS.failed),
      );
    });
  }, [api, ports, store, autoSaveArmed, publishSaveStatus]);

  // 縦横比を聞く画面と差し替えの手続きをつなぐ置き場（React の外）。
  const aspectPromptRef = useRef<BasemapAspectPromptStore | null>(null);
  aspectPromptRef.current ??= new BasemapAspectPromptStore();
  const aspectPrompt = aspectPromptRef.current;
  const modalOpen =
    pendingUnsaved !== null ||
    pendingRepair !== null ||
    pendingOverwrite !== null ||
    pendingBackupList !== null ||
    pendingPreSave !== null;
  const modalOpenRef = useRef(modalOpen);
  modalOpenRef.current = modalOpen;

  useEffect(() => {
    if (ports === null || registerWindowClose === undefined) return undefined;
    // ほかのファイル操作の確認が出ている間は、閉じるのを断る。2 つ目の確認を重ねて出すと、
    // 1 つ目の答えが行き場を失う。断ったら、理由を出す（縦横比の確認が出ていればその中に、
    // ほかは状態行に）。
    const cleanup = registerWindowClose(async () => {
      // 保存前の確認を待つ保存は、排他を取らない。先に確かめないと、保存が終わるのを待ち、
      // 書けた直後に終了する。
      if (preSaveWaitingRef.current) {
        statusMessagesRef.current?.failure(CLOSE_REFUSED_STRINGS.blockedByDialog);
        return false;
      }
      const verdict = await runExclusive(() => quitGuard(ports));
      if (verdict !== undefined) return verdict;
      if (aspectPrompt.refuseClose()) return false;
      statusMessagesRef.current?.failure(
        modalOpenRef.current
          ? CLOSE_REFUSED_STRINGS.blockedByDialog
          : CLOSE_REFUSED_STRINGS.blockedByFileOperation,
      );
      return false;
    });
    return typeof cleanup === 'function' ? cleanup : undefined;
  }, [ports, registerWindowClose, runExclusive, aspectPrompt]);

  useBasemapReplaceRegistration(
    api, store, props.registerBasemapReplace, runExclusive, aspectPrompt, staging, statusMessagesRef,
  );

  useEffect(() => {
    if (supplyZoomRange === undefined) return undefined;
    const push = (s: SessionStore<DomainProject>): void => {
      const range = cameraZoomRange(s.projectSettings);
      supplyZoomRange({ minZoom: range.minZoom, maxZoom: range.maxZoom });
    };
    push(store.getState());
    return store.subscribe(push);
  }, [store, supplyZoomRange]);

  const { onDragOver, onDrop } = useExternalFileLoadEntries(
    api, ports, store, registerDropTarget, runExclusive, preSaveWaitingRef, statusMessagesRef,
  );

  // ファイル操作の画面が出ているかを App へ知らせる。App は、その間ショートカットを止める。
  // 外れるときは必ず偽に戻す。
  const onModalOpenChange = props.onModalOpenChange;
  useEffect(() => {
    if (onModalOpenChange === undefined) return undefined;
    onModalOpenChange(modalOpen);
    return () => onModalOpenChange(false);
  }, [modalOpen, onModalOpenChange]);

  // この要素は画面を表示するだけで、マウス操作を受け取らない。ドラッグ＆ドロップは App が設定した
  // 要素で受け取る（`registerDropTarget`）。ここにも設定してあるのは単体テストのため。
  return (
    <div
      className="file-ops-dropzone"
      data-testid="file-ops-dropzone"
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      {/* 背景地図の縦横比を聞く画面（document.body へのポータル）。 */}
      <BasemapAspectDialog
        store={aspectPrompt}
        onModalChange={props.onBasemapAspectModalChange}
      />
      {/* 確認を出している間は、背後のクリックを通さない層を敷く（教訓 §5.14）。 */}
      {modalOpen && (
        <div
          className="file-ops-backdrop"
          data-testid="file-ops-backdrop"
          aria-hidden="true"
          onPointerDown={keepFocusOnBackdropPress}
          // 終了・差し替えの確認と、続く上書き・保存前の確認（1200）が出ている間は、
          // 背後を覆う層も、重なりの解決の画面（1000）より手前（1150）に置く。修復・世代の
          // 一覧だけなら、CSS の 900 のまま（画面は 1000）。
          {...(pendingUnsaved !== null || pendingOverwrite !== null || pendingPreSave !== null
            ? { style: { zIndex: 1150 } }
            : {})}
        />
      )}
      {pendingUnsaved !== null && (
        <UnsavedWarningDialog
          onChoose={pendingUnsaved.resolve}
          {...(pendingUnsaved.replacement === undefined ? {} : { replacement: pendingUnsaved.replacement })}
          savePath={contextRef.current.savePath}
        />
      )}
      {pendingOverwrite !== null && (
        <OverwriteConfirmDialog
          savePath={pendingOverwrite.savePath}
          fileName={fileNameOf(pendingOverwrite.savePath) ?? pendingOverwrite.savePath}
          onDecide={pendingOverwrite.resolve}
        />
      )}
      {pendingBackupList !== null && (
        <BackupListDialog
          listing={pendingBackupList.listing}
          featureCounts={backupFeatureCounts}
          onChoose={pendingBackupList.resolve}
          onPickSource={() => void pickBackupSource()}
          picking={pickingBackupSource}
          onModalChange={props.onBackupListModalChange}
        />
      )}
      {pendingPreSave !== null && (
        <PreSaveConfirmDialog
          lines={pendingPreSave.lines}
          onDecide={pendingPreSave.resolve}
          onModalChange={props.onPreSaveModalChange}
        />
      )}
      {pendingRepair !== null && repairContext !== undefined && (
        <RepairDialog
          report={pendingRepair.report}
          namer={pendingRepair.namer}
          context={repairContext}
          onResolve={pendingRepair.resolve}
          unresolved={repairUnresolved}
        />
      )}
    </div>
  );
}
