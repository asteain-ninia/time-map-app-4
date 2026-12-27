// UI layer (U39): the React CONTROLLER that mounts the file-operation flows into
// the live app (spec §A/B/C/D/E / 受け入れ基準 1-6). It is the bridge the review
// flagged as missing on App.tsx: it
//   - registers the ファイル menu commands (新規 / 開く / 保存 / 名前を付けて保存)
//     on the U20 command registry, so menu + shortcut + D&D all dispatch them
//     (教訓 5.6 同一ガード・同一フロー);
//   - drives the U20 modal vessels: the 3-choice unsaved warning (FR-107) and the
//     auto-repair UI (FR-106), each as a promise the flow awaits;
//   - reflects a loaded / repaired project + its save context into the U16 store
//     (確定後のみ, 教訓 5.22);
//   - supplies the current zoom CLAMP range to U17 on every settings change
//     (FR-10 / FR-109 即時反映) via the host's `setZoomRange`;
//   - intervenes on the window-close request with the SAME quit guard (FR-107).
//
// All file I/O goes through U15's typed IPC (`window.timeMapApi`); the renderer
// never touches `fs` (FR-02). The branch/flow logic lives in the pure modules
// (unsaved-guard / load-flow / repair-flow / save-context); this controller only
// supplies the live ports + React presentation (受け入れ基準 7).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StoreApi } from 'zustand/vanilla';

import type { Calendar } from '../../domain/time/calendar';
import type { ConsistencyReport, DomainProject } from '../../domain/persistence/index';
import type { FeatureId } from '../../domain/ids';
import { serialize } from '../../domain/persistence/index';
import { withRetiredFeatureIds } from '../../domain/persistence/retired-ids';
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
  BackupListing,
  LoadResponse,
  RestoredFrom,
  SaveRequest,
  TimeMapApi,
} from '../../shell/ipc/contract';
import type { ZoomRange } from '../../render/camera';

import type { SessionStore } from '../state/store';
import { COMMAND_ID, type CommandRegistry } from '../shell/commands';
import { runBackgroundSteps } from '../shell/process-progress';
import { fileNameOf } from '../shell/status-format';
import type { StatusMessageStore } from '../shell/status-message';
import { registerE2eHarnessAction } from '../e2e/harness';

import { fromSavedBundle, toSavedBundle } from '../discovery/bundle';
import { describeCause } from '../discovery/errors';
import { buildFileCommandPorts, cameraZoomRange, type FileOpsHost } from './bridge';
import {
  fromPersistedUiSettings,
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
import { dropLoadCommand } from './file-commands';
import { basemapReplaceResultText, runBasemapReplace } from './basemap-replace';
import { BasemapStaging } from './basemap-staging';
// 増分 8E（G-10）: 背景地図の縦横比を聞く板と、その置き場・補正。
import {
  BASEMAP_ASPECT_STRINGS,
  BasemapAspectPromptStore,
  padImageToTarget,
} from './basemap-aspect';
import { BasemapAspectDialog } from './BasemapAspectDialog';
import { UnsavedWarningDialog } from './UnsavedWarningDialog';
import { OverwriteConfirmDialog } from './OverwriteConfirmDialog';
import { PreSaveConfirmDialog } from './PreSaveConfirmDialog';
import { RepairDialog } from './RepairDialog';
import { BackupListDialog } from './BackupListDialog';
import { CLOSE_REFUSED_STRINGS, FILE_DROP_STRINGS, OVERWRITE_STRINGS, REPAIR_STRINGS } from './strings';
import type { RepairChoices, TriedRepair } from './repair-flow';
import { buildRepairNamer, type RepairNamer } from './repair-names';
import { readCalculatingEdit, readPausedChange, readProjectDrawing } from '../shell/project-drawing';
import type { AddDraftStore } from '../add/add-draft-store';
import type { PropertyDraftStatusStore } from '../property/draft-status';
import type { LedgerDraftStatusStore } from '../discovery/ledger-draft-status';
import { LOG_LEVEL, type DiagnosticLogger } from '../discovery/log';
import type { SettingsDraftStatusStore } from '../settings/settings-draft-status';
import type { ReplacementPrompt, UnsavedChoice } from './unsaved-guard';

/** Supply the camera clamp range to U17 (the renderer host). */
export type SupplyZoomRange = (range: ZoomRange) => void;

/**
 * Register the quit-guard RUNNER with the host (FR-107 終了確認ガード). The host
 * stores the supplied `runGuard` and, on a window-close request, awaits it and
 * closes ONLY when it resolves true. Returns an optional cleanup the controller
 * calls on unmount to detach the runner.
 */
export type WindowCloseHook = (
  runGuard: () => Promise<boolean>,
) => (() => void) | void;

/**
 * The native drag-and-drop handlers (FR-105 D&D 読み込み). Exposed so the host
 * binds them onto a POINTER-ACTIVE element that actually receives drop events in a
 * real browser (Electron Chromium) — the U20 map area / app root. The controller's
 * own container sits in the front overlay (pointer-events:none, 教訓 5.14) so it
 * never steals click / pan from the map; it therefore CANNOT be the drop target in
 * a real DOM hit-test. The host binds these on a layer that does receive pointers,
 * and drop events bubbling up from the map input layer reach them.
 */
export interface FileDropHandlers {
  /** dragover: must preventDefault so the element is a valid drop target. */
  readonly onDragOver: (e: React.DragEvent) => void;
  /** drop: extracts the dropped path and runs the SAME load flow as the menu (教訓 5.6). */
  readonly onDrop: (e: React.DragEvent, blockingDialogOpen?: boolean) => void;
}

/**
 * Register the D&D handlers with the host (FR-105). The host binds the supplied
 * handlers onto a pointer-active element (the app root over the map area) so a real
 * browser drop reaches the load flow. Returns an optional cleanup run on unmount.
 */
export type DropTargetHook = (handlers: FileDropHandlers) => (() => void) | void;

/**
 * Register the FR-04 base-map REPLACE runner with the host (the settings dialog's
 * 差し替えボタン invokes it through the host). The host stores the supplied `run` and
 * calls it when the user requests a replacement; `run` picks an image via U15 IPC,
 * guards it, and on a valid pick swaps the store domain baseMap + retains the SAVE
 * bytes + pushes the DISPLAY bytes. Returns an optional cleanup run on unmount. This
 * mirrors {@link WindowCloseHook}: the controller owns the capability (it holds the
 * asset refs + the IPC api), the host holds the trigger.
 */
export type BasemapReplaceHook = (run: () => Promise<void>) => (() => void) | void;

export interface FileOpsControllerProps {
  /** The U16 session store holding the DomainProject + UI settings. */
  readonly store: StoreApi<SessionStore<DomainProject>>;
  /** Read-only identity of an active property draft for document replacement (not quit). */
  readonly addDraftStore?: Pick<AddDraftStore, 'readReplacementFields'>;
  readonly propertyDraftStatus?: Pick<PropertyDraftStatusStore, 'readReplacementDraft'>;
  /** 一覧のその場編集の打ちかけ（所有者の決まり 2026-12-20）。確認の間は焦点外れの破棄も止める。 */
  readonly ledgerDraftStatus?: Pick<
    LedgerDraftStatusStore, 'readReplacementDraft' | 'hold' | 'discardForReplacement'
  >;
  /** 設定の画面で変えて［保存］していない値（B447）。終了の確認が数える。 */
  readonly settingsDraftStatus?: Pick<SettingsDraftStatusStore, 'readDraft'>;
  /** The U20 command registry the ファイル menu / shortcuts dispatch through. */
  readonly registry: CommandRegistry;
  /** U15 typed IPC. Defaults to `window.timeMapApi` (the only file-I/O path). */
  readonly api?: TimeMapApi;
  /** The active calendar for U14 consistency checks. */
  readonly calendar: Calendar;
  /** Supply the camera clamp range to U17 (FR-10). No-op until the map mounts. */
  readonly supplyZoomRange?: SupplyZoomRange;
  /**
   * Register a window-close interceptor with the host (FR-107 終了確認ガード). The
   * host calls the supplied `request()` and closes only when it resolves true.
   */
  readonly registerWindowClose?: WindowCloseHook;
  /**
   * Register the D&D handlers with the host (FR-105). The host binds them onto a
   * pointer-active element (the app root over the map area) so a real-browser drop
   * actually reaches the load flow — the overlay container cannot (教訓 5.14).
   */
  readonly registerDropTarget?: DropTargetHook;
  /**
   * Report whether a file-ops modal (FR-107 未保存警告 / FR-106 修復ダイアログ) is open
   * (bughunt3 H1). The modal-open state lives HERE, not in App.tsx, so the host needs
   * this lift to suspend the global shortcut dispatcher while the dialog owns the
   * keyboard — otherwise Ctrl+Z / Delete leak THROUGH the warning to a domain op.
   */
  readonly onModalOpenChange?: (open: boolean) => void;
  /**
   * 「バックアップから開く」の世代の一覧が出ている間、鍵盤の持ち主を名乗る口（増分 8D）。
   * 板の部品が自分で `useModalRegistration` に渡す（司令塔の決定 (13)）。App は
   * `toolModalChange('backup-list')` を配線する。
   */
  readonly onBackupListModalChange?: (open: boolean) => void;
  /**
   * 背景地図の縦横比を聞く板（増分 8E / G-10）が出ている間「板が出ている」と名乗る口。
   * 宿主（App）は鍵盤の持ち主の集合へ名前で足す（`toolModalChange('basemap-aspect')`）。
   */
  readonly onBasemapAspectModalChange?: (open: boolean) => void;
  /**
   * 保存の前の確認の板（増分 7 の手直し 2 回目。台帳 #27）が出ている間「板が出ている」と名乗る口。
   * 宿主（App）は鍵盤の持ち主の集合へ名前で足す（`toolModalChange('pre-save')`）。本体の取り込みで足した。
   */
  readonly onPreSaveModalChange?: (open: boolean) => void;
  /**
   * S7 出界図 結線 — forward the DISPLAYED project's base-map image bytes to the renderer
   * host (App caches them and hands them to the map renderer's `baseMap` getter). Called
   * on every COMMITTED 破壊的置換: a load that actually reached the domain pushes the
   * file's `baseMapImage` bytes (the project map, feature-aligned) so the renderer paints
   * it instead of the bundled preset; a 新規 pushes empty bytes so it reverts to the
   * preset (FR-03). A load the user aborted at the FR-106 repair dialog pushes NOTHING —
   * display and retained bytes are promoted together, after the domain commits (UC1), so
   * the map never shows a project the store does not hold. The SAME reference
   * `loadedAssetsRef` retains for save round-trip is forwarded (no divergent truth).
   * Optional so the standalone controller test needs no renderer.
   */
  readonly onBaseMapImageChange?: (image: Uint8Array) => void;
  /**
   * 読み込みを始めた（`active` 真。主プロセスへ頼む直前で、未保存の確認のあと）・その 1 回が終わった
   * （偽。反映した・やめた・失敗した、のどれでも）。引いている最中の押下を、反映まで待たずに取り消すのに
   * 使う（`docs/ui-redesign/README.md` の B-3）。
   */
  readonly onLoadActivity?: (active: boolean) => void;
  /**
   * FR-04 — register the base-map REPLACE runner with the host (the settings dialog's
   * 差し替えボタン triggers it). The controller owns the runner because it holds BOTH
   * the retained SAVE bytes (loadedAssetsRef → 保存往復) and the DISPLAY push
   * (onBaseMapImageChange → 即時再描画) AND the store domain — the three sinks a
   * replacement must update together (単一真実源). Optional so the standalone controller
   * test can omit it.
   */
  readonly registerBasemapReplace?: BasemapReplaceHook;
  /**
   * 選んだ背景地図を設定の［保存］まで置いておく場所と、背景地図の参照ごとの画像のバイトの対応表
   * （バグ狩り 2026-11-08-4 の 1-4）。App が持ち、設定の確定（命令）と共有する。無ければ内部の
   * 1 つを使う（単体試験）。
   */
  readonly basemapStaging?: BasemapStaging;
  /**
   * 保存の素性（いまの保存先と、最後に保存できた時刻）をホストへ上げる（設計書 §H.6 / V12）。
   * ここが唯一「どのファイルへ保存するのか」を知っている場所なのに、これまで外へ出す口が
   * 無かったため、ウィンドウタイトルにも状態行にもファイル名が出せなかった。
   * `onModalOpenChange` と同じ「上へ通知する」形にしてある。
   */
  readonly onSaveStatusChange?: (status: SaveStatus) => void;
  /**
   * 状態行の「直前の結果」枠（設計書 §H.5）。保存の成否をここへ書く。これまで成功は
   * どこにも出ず、失敗だけが OS の警告ボックスに出ていた（C6 / N-21）。
   */
  readonly statusMessages?: StatusMessageStore;
  /** 診断ログ（FR-117）。保存の途中の例外の、画面に出さない元の文を残す。 */
  readonly logger?: DiagnosticLogger;
}

/** The pending unsaved-warning modal (a resolver the dialog feeds the choice to). */
interface PendingUnsaved {
  readonly replacement?: ReplacementPrompt;
  readonly resolve: (choice: UnsavedChoice) => void;
}

/** The pending overwrite confirmation (上書き先 + a resolver for the yes/no). */
interface PendingOverwrite {
  readonly savePath: string;
  readonly resolve: (confirmed: boolean) => void;
}

/** 世代の一覧の板（並べる一覧 + 選んだ id か null を返す口）。増分 8D。 */
interface PendingBackupList {
  readonly listing: BackupListing;
  readonly resolve: (id: string | null) => void;
}

/** 保存の前の確認（年をまたぐ所属の食い違い）の板。 */
interface PendingPreSave {
  readonly lines: readonly string[];
  readonly resolve: (confirmed: boolean) => void;
}

/** The pending repair modal (the report to present + a resolver for the choices). */
interface PendingRepair {
  readonly report: ConsistencyReport;
  /** 対象を名前で呼ぶための引き先（増分 8D の手直し。読み込んだプロジェクトから作る）。 */
  readonly namer: RepairNamer;
  /** 選択肢を並べるために見るプロジェクト（読み込んだもの。適用と同じ並びにする）。 */
  readonly project: DomainProject;
  /** 出直しの板で、1 回目に選んだ方法（解消しなかった行の既定に戻さない。B79）。 */
  readonly tried: readonly TriedRepair[] | undefined;
  readonly resolve: (choices: RepairChoices | null) => void;
}

/** Read the live U15 API, defaulting to the contextBridge-exposed global. */
/**
 * 保存前の検査の文言に使う名前。記録から引く決まりの 1 本（`featureDisplayNameIn`）を通す。
 * その年に居て名前が無ければ id で呼び（仮決定 74）、その年に居なければ記録から引く。
 * 名前が引けないときは `undefined` を返し、文言側が id へ落とす。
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
 * 保存が書く中身の入力（ドメイン・プロジェクト設定・作業のまとまり・背景地図のバイト。アプリ全体設定は
 * ファイルに入らない＝1-3）。保存の直前に
 * `buildSaveRequest` がこれから manifest と資産を作る。どれも変わるたびに丸ごと差し替わるので、
 * 参照が全部同じなら書く中身も同じ。
 */
interface WrittenSnapshot {
  readonly domain: DomainProject;
  readonly projectSettings: SessionStore<DomainProject>['projectSettings'];
  readonly bundle: SessionStore<DomainProject>['ledger']['bundle'];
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
    bundle: state.ledger.bundle,
    baseMapImage: assets.baseMapImage,
  };
}

function sameWrittenSnapshot(a: WrittenSnapshot, b: WrittenSnapshot): boolean {
  return (
    a.domain === b.domain &&
    a.projectSettings === b.projectSettings &&
    a.bundle === b.bundle &&
    a.baseMapImage === b.baseMapImage
  );
}

export function FileOpsController(props: FileOpsControllerProps): JSX.Element | null {
  const { store, registry, calendar, supplyZoomRange, registerWindowClose, registerDropTarget,
    addDraftStore, propertyDraftStatus, ledgerDraftStatus, settingsDraftStatus } = props;
  const api = useMemo(() => liveApi(props.api), [props.api]);

  // The file-operation SAVE CONTEXT (spec §D): one value swapped wholesale on new
  // / load / save. Held in a ref so the (async) ports always read the current
  // value without riding a re-render (the dialogs are the only React-visible state).
  //
  // NOTE on dirty (spec §B 単一基準 / 教訓 5.30 過少共有の戒め): the SaveContext carries
  // NO dirty flag. The single dirty source is the U16 store's `projectDirty`, which
  // BOTH a domain edit (applyCommandResult) and a project-setting change
  // (updateProjectSetting, e.g. ズーム制限) set, and `markProjectSaved()` clears.
  // `isDirty()` reads ONLY that flag, so the unsaved guard observes setting changes
  // and domain edits through one basis (受け入れ基準 2 全経路).
  const contextRef = useRef<SaveContext>(buildNewProjectContext());

  // --- 保存の素性をホストへ上げる（設計書 §H.6 / V12）------------------------
  //
  // ここが唯一「どのファイルへ保存するのか」を知っている場所なのに、これまで外へ出す口が
  // 無かったため、ウィンドウタイトルにも状態行にもファイル名が出せなかった。最後に保存できた
  // 時刻は **セッションの事実** なので SaveContext には入れない（文書の属性ではない）。
  // プロジェクトを開き直すと null に戻り、状態行は「未保存」を出す。
  const savedAtMsRef = useRef<number | null>(null);
  // 直前の自動保存が書けなかった理由（B201。SaveStatus.autoSaveFailure）。
  const autoSaveFailureRef = useRef<string | null>(null);
  const loggerRef = useRef(props.logger);
  loggerRef.current = props.logger;
  const onSaveStatusChangeRef = useRef(props.onSaveStatusChange);
  onSaveStatusChangeRef.current = props.onSaveStatusChange;

  // このセッションで「上書きしてよい」と確認できた保存先。**確認は初回の 1 回だけ**にする
  // （毎回聞くと確認が儀式になり、読まずに押すようになる）。ここに載るのは
  //   (a) 利用者が上書き確認で「上書き保存する」を押した先（その保存をキャンセルしたら外す。B608）
  //   (b) 名前を付けて保存で利用者自身が選んだ先（main のネイティブダイアログが既に聞いている）
  // の 2 つだけ。**自動保存では載せない** — 自動保存が先に走ったせいで確認が一度も出ない、
  // という抜け道を作らないため。宣言がここにあるのは publishSaveStatus が読むからである。
  const overwriteConfirmedRef = useRef<Set<string>>(new Set());

  // 最後にそのパスのファイルと同じだと分かっている中身（バグ狩り 2026-11-08-3 の 1-5 と、その GPT の審査）。
  // 上書き保存で書くのを省くのは、**いま保存すれば書く中身がこれと同じ**ときだけにする。未保存の印は
  // 保存する中身の全部を見ていない（保存の途中の取り消し・束）ので、印だけを根拠に省かない。
  // 中身は保存の入力の参照（ドメイン・2 つの設定・束・背景地図のバイト）で持つ。どれも変わるたびに
  // 丸ごと差し替わるので、参照が全部同じなら書く中身も同じ。参照が違えば中身が同じでも書く（安全側）。
  // 開いた（修復していない）・書けた、で入れ替え、新規・世代から戻した・修復して開いた、では捨てる。
  const lastWrittenRef = useRef<WrittenContent | null>(null);

  /** いまの保存先へ自動保存してよいか（A4-a: 確認前の宛先には 1 バイトも書かない）。 */
  const autoSaveArmed = useCallback((): boolean => {
    const path = contextRef.current.savePath;
    return path !== null && overwriteConfirmedRef.current.has(path);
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

  // 保存文脈の **世代番号**（A2 / A6）。新規・読み込み・保存のたびに 1 進む。
  // 上書き確認の前後で「保存文脈が差し替わったか」を、参照の同一性ではなく数で言える
  // ようにしておく（純粋な判定 decideSaveAfterConfirm へ渡すため）。
  const contextGenRef = useRef(0);

  // 開いている **文書** の番号（B197）。上の保存文脈の世代と違い、保存では進まず、文書が差し替わった
  // とき（開く・ドラッグ＆ドロップ・世代から開く＝reflectProject、新規＝initialiseNewProject）だけ進む。
  // 保存は頼まれた時点のこの番号を控え、書く前に違えばやめる（bridge の performSave）。
  const documentGenRef = useRef(0);

  // この部品が画面に載っているか。開いた後の計算（B324）は、部品が外れたら続けない。
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 状態行の「直前の結果」枠（設計書 §H.5）。保存の成否をここへ書く。これまで成功は
  // どこにも出ず、失敗だけが OS の警告ボックスに出ていた（C6 / N-21）。
  const statusMessagesRef = useRef(props.statusMessages);
  statusMessagesRef.current = props.statusMessages;

  // 保存先が変わる唯一の経路（新規 / 読み込み / 保存）。ここを通ったら必ずホストへ知らせる
  // ので、タイトルと状態行が古い保存先を映したままになることが構造的に起きない。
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

  // BUG #6 (data-loss) fix — the loaded ASSET BYTES, retained between load and save.
  //
  // The base-map image bytes live ONLY on the IPC `LoadResponse`
  // (they are NOT part of `DomainProject`, which carries just a `baseMap.source`
  // reference). Previously `buildSaveRequest` shipped `new Uint8Array()` for
  // them, so the FIRST save overwrote the on-disk `.gimoza` with a zero-byte base-map
  // asset — permanently losing the loaded map image on round-trip. The renderer is
  // the only place that holds these bytes after a load, so we retain them here and
  // re-ship them on save until the live asset units rebind the base map. A new /
  // empty project carries no assets (an empty image). The ref holds the
  // assets of the COMMITTED project only: it is updated when a load reflects into the
  // domain (promotePendingAssets, see the staging holder below) or when FR-04 replaces
  // the base map, and reset on a new-project init, mirroring the save context's
  // lifecycle (教訓 5.36 同時初期化).
  /** The asset bytes belonging to one project (the save round-trip payload). */
  interface LoadedAssets {
    readonly baseMapImage: Uint8Array;
  }
  const loadedAssetsRef = useRef<LoadedAssets>({
    baseMapImage: new Uint8Array(),
  });
  // 未保存の印の基準になる背景地図（参照とバイト。B180 ①）。店の基準（`savedDomain`）と同じ所で入れ替える:
  // 新規・開いた（修復していない・世代から戻していない）・書けた。`lastWrittenRef` は保存先のパスの中身なので
  // 新規では無く、差し替えを取り消して新規の背景地図へ戻っても未保存の印が付いたままだった。
  // 起動直後の空のプロジェクトの背景地図（参照と空のバイト）も、新規と同じく基準にする（B195。店の側の
  // 基準は App が `initialDomainIsSaved` で作る）。
  const savedBaseMapRef = useRef<{ readonly ref: object; readonly bytes: Uint8Array } | null>({
    ref: store.getState().domain.baseMap,
    bytes: loadedAssetsRef.current.baseMapImage,
  });
  // 開いたファイルの画像のバイト列。読めないことを知らせたら空にする（B897）。
  const openedBaseMapRef = useRef<Uint8Array | null>(null);
  const resetLoadedAssets = useCallback(() => {
    loadedAssetsRef.current = { baseMapImage: new Uint8Array() };
  }, []);

  /**
   * **書く中身が、いまの保存先へ最後に書けた（開いた）中身と同じなら**（バグ狩り 2026-11-08-3 の 1-5）、
   * いまの中身を保存済みの基準にして未保存の印を下ろし、真を返す（ファイルはいまの中身を持っている）。
   * 比べるのは未保存の印ではなく `lastWrittenRef`（印は保存する中身の全部を見ていない ―― GPT の審査）。
   * 中身が同じでも印が立っていることがある（作業のまとまりを作って解いた）ので、ここで下ろす。
   * 保存先が未確定（新規・世代から戻した）なら名前を付けて保存へ落ちるので、同じとは言わない。
   * Ctrl+S を押したとき（書いている保存が無いとき）と、列に並んだ上書き保存の番が来たとき（bridge の
   * performSave。B210 (1)）の 2 か所が呼ぶ。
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
      // 画面とファイルの中身が同じなので、前の自動保存の失敗の知らせも消す（B201）。
      if (autoSaveFailureRef.current !== null) {
        autoSaveFailureRef.current = null;
        publishSaveStatus();
      }
    }
    return unchanged;
  }, [store, publishSaveStatus]);

  // UC1 (data-loss) fix — the STAGING holder for a load's asset bytes.
  //
  // The capture seam (below) is the ONLY place the renderer ever sees the raw
  // `LoadResponse.baseMapImage` (the load-adapter strips it, BUG #6),
  // but that seam fires the moment the IPC read succeeds — LONG BEFORE the flow knows
  // whether the file will actually become the live project. Between the two lie the
  // FR-106 repair dialog, its retry, and the reject branches, EVERY one of which can end
  // the load with the domain untouched. Writing `loadedAssetsRef` (the SAVE bytes) and
  // pushing the DISPLAY bytes at the capture seam therefore left, on a repair 中止:
  //   - the domain on the PREVIOUS project, but the retained assets on the NEW file, so
  //     the next 保存 / 自動保存 wrote 旧 manifest + 新 asset into one `.gimoza` — a
  //     corrupt, self-inconsistent file (the manifest's base-map references
  //     no longer describe the embedded bytes);
  //   - the displayed base map flipped to the file the user just refused to open.
  // So the capture is now TWO-STAGE: the seam only STAGES the bytes here, and
  // {@link promotePendingAssets} moves them into `loadedAssetsRef` + pushes the display
  // ONLY from `reflectProject`, i.e. after the domain is committed (教訓 5.22 確定後のみ
  // 反映). Every non-reflecting exit — 修復中止 / 二度目も Unresolved / reject / cancel /
  // 例外 — discards the staged capture, leaving the previous project's assets AND display
  // untouched (教訓 5.2 全経路で破棄). 保存 is deliberately NOT gated by the file-ops
  // mutex, so a Ctrl+S while the repair dialog is open must read the committed assets too
  // — staging (not overwriting) is what makes that read honest.
  const pendingAssetsRef = useRef<LoadedAssets | null>(null);

  // UC1 round-2 保存「宛先」の遅延昇格 — the STAGING holder for a load's commit TOKEN.
  //
  // main no longer promotes the save target on a successful read; it stages `{token,path}`
  // and hands the token back on `LoadResponse.commitToken`. This ref stages that token IN
  // LOCKSTEP with the asset bytes (same capture seam, same discard points), and it is
  // committed back to main (`api.commitLoadedPath`) from the SAME commit point that
  // promotes the assets — reflectProject, i.e. after the domain is confirmed. So a load
  // aborted at the FR-106 repair dialog (or one that throws at reflect) never moves the
  // save destination onto the file the user refused to open (the HIGH data-loss path:
  // A を開く→不整合 B→修復中止→Ctrl+S が B.gimoza を A の内容で上書き破壊). `null` = nothing
  // staged (a no-op to promote / discard), mirroring `pendingAssetsRef`.
  const pendingLoadTokenRef = useRef<string | null>(null);

  // 主プロセスへ送った保存先の確定（commitLoadedPath）の返事を待つ約束（B206）。保存はこれが落ち着いて
  // から行き先を決める: 返事が「動かさなかった」なら描画側は保存先を取り下げるので、その前に始めた
  // 上書き保存が、主プロセスの指したままの前のファイルへ新しい中身を書かないようにする。
  const loadCommitRef = useRef<Promise<void>>(Promise.resolve());

  // 増分 8D — 「世代から開いた」印の預かり。トークンと同じ捕捉点で預かり、同じ捨て場所で
  // 捨てる。reflectProject はこれを見て **保存先を確定させない**保存文脈を作る。捨て損ねると、
  // 世代を開いて修復で中止したあとに普通のファイルを開いたとき「世代から復旧」と出てしまう。
  const pendingRestoredRef = useRef<RestoredFrom | null>(null);

  // S7 出界図 結線 — the latest onBaseMapImageChange callback, held in a ref so the
  // asset-capture wrapper (inside the `host` memo) and the new-project init (inside an
  // effect) always call the CURRENT one without rebuilding those memos / re-running
  // those effects on a prop-identity change (教訓 5.6 — read live). Refreshed every
  // render so it never goes stale.
  const onBaseMapImageChangeRef = useRef(props.onBaseMapImageChange);
  onBaseMapImageChangeRef.current = props.onBaseMapImageChange;

  // バグ狩り 2026-11-08-4 の 1-4 — 背景地図の差し替えの置き場とバイトの対応表。
  const ownStagingRef = useRef<BasemapStaging | null>(null);
  ownStagingRef.current ??= new BasemapStaging();
  const staging: BasemapStaging = props.basemapStaging ?? ownStagingRef.current;
  useEffect(() => {
    // 設定の確定が、差し替える前の背景地図の参照へ「いまのバイト」を結び付けるのに使う読み口。
    staging.bindCurrentBytes(() => loadedAssetsRef.current.baseMapImage);
    // B897: 開いたファイルの画像が読めずに同梱の地図へ替わったら、1 回だけ知らせる。設定で選んだ画像は、選んだときに
    // 断るのでここでは言わない。開く途中の描画からも届くので、修復などの知らせが出たあとへ回し、後ろへ続ける。
    staging.bindUnusable((bytes) => {
      if (openedBaseMapRef.current !== bytes) return;
      openedBaseMapRef.current = null;
      const opened = documentGenRef.current;
      queueMicrotask(() => {
        if (!mountedRef.current || documentGenRef.current !== opened) return;
        statusMessagesRef.current?.noticeAfterKeepingAction(REPAIR_STRINGS.baseMapUnusable);
      });
    });
    // 根の背景地図の参照が変わったら（差し替えの確定・取り消し・やり直し）、その参照に結んだバイトへ
    // 保存用・表示用を合わせる。結んでいない参照（読み込み・新規）は何もしない（そちらは読み込みの
    // 流れが自分で合わせる）。
    let lastRef = store.getState().domain.baseMap;
    return store.subscribe((s) => {
      const ref = s.domain.baseMap;
      if (ref === lastRef) return;
      lastRef = ref;
      const bytes = staging.bytesOf(ref);
      if (bytes === undefined || bytes === loadedAssetsRef.current.baseMapImage) return;
      loadedAssetsRef.current = { ...loadedAssetsRef.current, baseMapImage: bytes };
      onBaseMapImageChangeRef.current?.(bytes);
      // 保存済み（新規・開いた・書けた）の基準と同じ参照・同じバイトへ戻ったなら、印は立てず（立っていれば下ろす）。
      const saved = savedBaseMapRef.current;
      const matchesSaved = saved !== null && saved.ref === ref && saved.bytes === bytes;
      s.markBaseMapBytesDirty(matchesSaved);
    });
  }, [store, staging]);

  /**
   * UC1 — drop a STAGED (not yet committed) capture. Called on every load exit that did
   * not reflect: 修復中止 / 二度目も Unresolved / reject / cancel / 例外 (the exclusive
   * runner's `finally` makes this total for every load entry). A no-op when nothing is
   * staged, so it is safe to call unconditionally (教訓 5.2 全経路で破棄).
   */
  const discardPendingAssets = useCallback(() => {
    pendingAssetsRef.current = null;
    // UC1 round-2: the staged save-destination token is discarded together with the
    // assets, so a non-reflecting load never commits its path either (同・全経路で破棄).
    pendingLoadTokenRef.current = null;
    // 増分 8D: 「世代から開いた」印も同じ場所で捨てる。
    pendingRestoredRef.current = null;
  }, []);

  /**
   * UC1 — PROMOTE the staged capture to the committed assets: the SAVE bytes
   * (`loadedAssetsRef`, re-shipped by buildSaveRequest) and the DISPLAY push
   * (`onBaseMapImageChange`, S7) move together, in ONE step, from the SAME staged
   * reference (単一真実源 — no divergent bytes copy). This is the ONLY promotion site and
   * it runs ONLY from `reflectProject` AFTER the store transition committed, so a load
   * that never reaches the domain can never leave its bytes behind. Clearing the stage
   * first makes a second reflect in the same flow a no-op rather than a re-push.
   */
  const promotePendingAssets = useCallback(() => {
    const staged = pendingAssetsRef.current;
    if (staged === null) {
      // UC1 invariant (LOW#1): reflectProject runs ONLY from a committed load, and every
      // load that reaches reflect first STAGED its capture at the capturingApi seam — so a
      // null stage HERE is the mirror image of the leak this two-stage design prevents: a
      // reflect that has no captured bytes to promote. It is NOT fatal (the domain is
      // already committed; the display simply keeps the previous project's base map, which
      // is the safe direction), so we deliberately do NOT throw. We surface a DEV-only
      // warning so a future wiring regression — a reflect path that skipped the capture
      // seam — is caught in development instead of silently dropping the display update.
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
    // S7: display the loaded PROJECT base-map image (feature-aligned) instead of the
    // preset. Forwards the SAME bytes reference retained above (no copy); the renderer
    // host decodes it once and paints it under the grid. Empty bytes (a project saved
    // without a base-map image) resolve to the preset in the host.
    onBaseMapImageChangeRef.current?.(staged.baseMapImage);
  }, []);

  // The EXACT store snapshot that was serialized into the in-flight save request.
  // A save serializes a snapshot at save START (buildSaveRequest); the IPC write is
  // async. If the user changes ANYTHING that the save persisted DURING the wait, the
  // store swaps in a new reference for that slice and re-arms projectDirty — but that
  // change is NOT on disk. So onSaved must clear dirty ONLY when the live snapshot is
  // still the exact one we wrote; otherwise the post-save state is genuinely unsaved
  // and the flag must stay set (教訓 5.36 単一基準: 保存済み扱いはディスク内容と一致する時だけ).
  //
  // CRITICAL (the settings half of the lost-edit guard): the save request folds the
  // store's projectSettings into the manifest's uiSettings, so a save persists BOTH
  // references (domain + the project settings slice。アプリ全体設定はファイルに入らない＝
  // バグ狩り 2026-11-08-3 の 1-3). Comparing the
  // domain reference ALONE would clear dirty even when a mid-write setting change
  // (e.g. zoomMax via updateProjectSetting) re-armed projectDirty without touching
  // the domain — silently losing that setting (the very state this snapshot guards).
  // The store swaps each slice WHOLESALE on every change (new object reference), so a
  // per-slice identity compare detects a mid-write change to ANY persisted slice.
  type SavedSnapshot = WrittenSnapshot;
  const savedSnapshotRef = useRef<SavedSnapshot | null>(null);

  // MED (save/load レース) symmetric guard — the SaveContext captured at save START.
  // buildSaveRequest snapshots it; onSaved applies the save's path/backupTarget update
  // ONLY if the context is still that exact reference. If a load reflected DURING the
  // async write it swapped in the loaded file's context (a new reference), and rolling
  // that back onto this (older) save's path would desync the renderer from main — which
  // already keeps the loaded destination via its own load-commit generation guard. This
  // is the renderer half of the two-sided fix (main: loadCommitCounter; here: identity).
  const saveStartContextRef = useRef<SaveContext | null>(null);

  // Clear the single dirty source ONLY if NO change landed during the save's async
  // write to ANY slice the save persisted (domain + projectSettings).
  // The save path records the serialized snapshot in savedSnapshotRef; here we
  // compare each slice by reference identity (the store swaps each whole slice on any
  // change). If any differs, the on-disk content no longer matches the live state, so
  // dirty must stay set (受け入れ基準 2 全経路: 設定だけの変更も取りこぼさない).
  //
  // 書いている間に中身が変わっていたら、**書けた中身を未保存の印の基準にし直す**（2026-11-08 の 3 回目の
  // バグ狩り 1-5 の GPT の審査）。保存の途中で取り消して書く前の中身へ戻すと、取り消しの時点では古い基準と
  // 同じなので印が消える。何もしないと、ディスクは書いた中身なのに印が無いまま残る。別の文書へ移った
  // あと（`sameDocument` が偽）の完了は、いまの文書の基準に触らない。
  const markClean = useCallback((sameDocument: boolean) => {
    const snapshot = savedSnapshotRef.current;
    if (snapshot === null || !sameDocument) return;
    if (sameWrittenSnapshot(snapshot, currentSnapshot(store.getState(), loadedAssetsRef.current))) {
      store.getState().markProjectSaved();
      return;
    }
    store.getState().markProjectWritten(snapshot);
  }, [store]);

  // 破壊的置換フローの相互排他ラッチ (5th bughunt #1/#2/#3 — concurrency data-loss/UX 根治).
  // 開く / 新規 / D&D / 終了ガード は未保存警告(FR-107)や修復(FR-106)モーダルを await する間、
  // 単一の pendingUnsaved / pendingRepair スロットと store reflect を占有する。直列化しないと
  // 第1フローがモーダルで中断中に第2フローが走り、ハントが観測した3つの不具合を起こす:
  //   #1 [HIGH/data-loss] load A の修復ダイアログ表示中に load B(クリーン)が reflect 済みになった後、
  //      A の修復解決が自分のクロージャ捕捉した(古い)プロジェクトを B の上へ reflect し、
  //      読み込んだばかりの B を無言で握り潰す;
  //   #2 [data-loss] 第2 load の promptUnsaved が単一 pendingUnsaved スロットを上書きし、
  //      第1 resolver を孤児化する(await が永久に settle しない=フローの漏れ);
  //   #3 [ux] 開く/新規 の promptUnsaved 中断中に auto-save ティックが走り、
  //      レンダラ内警告と同時にネイティブ Save-As を開く。
  // 破壊的置換フローを1つのラッチで相互排他し、その3つを根で断つ (教訓 5.6 同一フロー):
  // ラッチ保持中の破壊的エントリは DROP(no-op、後続の再ディスパッチで再試行可)。auto-save
  // ティックはラッチを『取らない』が『譲る』(下の購読を参照)。保存同士(保存A→保存B)は本ラッチ
  // ではなく bridge の saveChain がキュー直列化する(lost-edit guard の担当)ので、ここでは
  // 保存を gate しない(掛けると保存Bをドロップし interleave 挙動を壊す・教訓 5.24 責務の単一化)。
  // ラッチは ref(React state 非経由)ゆえ再レンダーなしで async ランナーを門番でき、finally で
  // 必ず解放するので thrown/中断でも全 file 操作を wedge しない (教訓 5.2)。
  const opInFlightRef = useRef(false);
  const onLoadActivityRef = useRef(props.onLoadActivity);
  onLoadActivityRef.current = props.onLoadActivity;
  const loadActiveRef = useRef(false);
  const noteLoadStarted = useCallback((): void => {
    loadActiveRef.current = true;
    store.getState().setDocumentLoadActive(true);
    onLoadActivityRef.current?.(true);
  }, [store]);
  const runExclusive = useCallback(
    async <T,>(op: () => Promise<T>): Promise<T | undefined> => {
      if (opInFlightRef.current) return undefined;
      opInFlightRef.current = true;
      try {
        return await op();
      } finally {
        opInFlightRef.current = false;
        if (loadActiveRef.current) {
          loadActiveRef.current = false;
          store.getState().setDocumentLoadActive(false);
          onLoadActivityRef.current?.(false);
        }
        // UC1: the TOTAL discard point for a staged asset capture. Every load entry
        // (開く / D&D) runs through here, so whatever path the flow took — reflected
        // (already promoted), 修復中止, 二度目も Unresolved, reject, cancel, or a throw —
        // no un-committed bytes survive the operation (教訓 5.2 全経路で破棄). A flow that
        // promoted has already cleared the stage, so this is then a no-op.
        discardPendingAssets();
      }
    },
    [discardPendingAssets, store],
  );

  const [pendingUnsaved, setPendingUnsaved] = useState<PendingUnsaved | null>(null);
  const [pendingRepair, setPendingRepair] = useState<PendingRepair | null>(null);
  // 修復の行は、修復を試しに当てて並べる（`buildRepairRows`）。この部品を描き直すたびに並べ直さない。
  const repairContext = useMemo(
    () => (pendingRepair === null ? undefined : { project: pendingRepair.project, calendar, tried: pendingRepair.tried }),
    [pendingRepair, calendar],
  );
  const [pendingBackupList, setPendingBackupList] = useState<PendingBackupList | null>(null);
  // 増分 8D の手直し: 一覧の地物数は板を出したあとで 1 行ずつ埋める（id → 数。読めなければ null）。
  // `backupListGenRef` は板の世代番号で、閉じた・元のファイルを選び直した板へ古い数を書かない。
  const [backupFeatureCounts, setBackupFeatureCounts] = useState<ReadonlyMap<string, number | null>>(
    () => new Map(),
  );
  const [pickingBackupSource, setPickingBackupSource] = useState(false);
  const backupListGenRef = useRef(0);
  const [pendingOverwrite, setPendingOverwrite] = useState<PendingOverwrite | null>(null);
  const [pendingPreSave, setPendingPreSave] = useState<PendingPreSave | null>(null);
  // 保存の前の確認の板が答えを待っている間は、自動保存のティックを落とす（統合ブランチの継ぎ目の
  // 検証 1-1）。板を待つ手動の保存は排他の鍵を取らないので、その間のティックは保存の列の後ろへ
  // 並び、利用者が［キャンセル］を選んだ直後に聞かずに書いていた（状態行は「やめました」のまま）。
  const preSaveWaitingRef = useRef(false);
  const [repairUnresolved, setRepairUnresolved] = useState(false);

  /**
   * 上書き確認を通してから保存する関数の置き場（A3）。`ports` から作るのに `host` が
   * 参照するので、参照の輪を切るために ref を挟む。実体はレンダーごとに入れ替わるが、
   * 呼ばれるのは常に非同期の実行時なので「いつも最新」で正しい
   * （`onSaveStatusChangeRef` と同じ作法）。
   */
  const saveWithOverwriteConfirmRef = useRef<(() => Promise<SaveOutcome>) | null>(null);

  // --- the live host capabilities (each is a dependency-unit API) -----------
  const host: FileOpsHost | null = useMemo(() => {
    if (api === null) return null;
    // BUG #6 fix (capture half): wrap the U15 load calls so a successful load KEEPS its
    // asset bytes before the load-adapter strips them (the adapter keeps only path +
    // manifest). This is the only seam where the renderer sees the raw
    // `LoadResponse.baseMapImage`; without keeping them here the bytes
    // are gone by the time a save assembles its request.
    //
    // UC1 fix (the two-stage half): the seam only STAGES them. Success HERE means "the
    // file was read", NOT "this project is now live" — the FR-106 repair dialog, its
    // retry and the reject branches all still lie ahead and any of them can end the load
    // with the domain unchanged. Committing the bytes at this point produced a `.gimoza`
    // whose manifest (old project) and assets (new file) came from DIFFERENT projects on
    // the next save. `promotePendingAssets` (called from reflectProject, 確定後) is the
    // only writer of the committed assets + display; a failed / cancelled / repair-aborted
    // load leaves both untouched. All other api members pass through unchanged.
    const captureAssets = (response: LoadResponse): LoadResponse => {
      if (response.ok) {
        pendingAssetsRef.current = {
          baseMapImage: response.baseMapImage,
        };
        // UC1 round-2: stage the save-destination token beside the assets — both are
        // promoted from reflectProject and discarded on every non-reflecting exit, so the
        // destination moves iff the load reaches the domain. A response without a token
        // (defensive / non-production) stages null → the commit is a safe no-op.
        pendingLoadTokenRef.current = response.commitToken ?? null;
        // 増分 8D: 世代から開いた読み込みだけが持つ印。普通の読み込みでは null に戻す。
        pendingRestoredRef.current = response.restoredFrom ?? null;
      } else {
        // A transport failure ends this load here: nothing to promote (the runner's
        // finally is the belt-and-braces discard for every other exit).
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
      // 増分 8D: 世代から開くのも同じ捕捉点を通す（資産・トークン・「世代から」の印を預ける）。
      openBackup: async (id: string) => {
        noteLoadStarted();
        return captureAssets(await api.openBackup(id));
      },
    };
    const buildSaveRequest = (): SaveRequest => {
      // Capture the EXACT snapshot the lost-edit guard compares against: the LIVE
      // store domain AND the project settings slice this save persists. onSaved can then
      // tell whether ANY persisted slice changed during the async write by reference
      // identity. We do NOT mutate any of them.
      const state = store.getState();
      const domain = state.domain;
      savedSnapshotRef.current = currentSnapshot(state, loadedAssetsRef.current);
      // MED (save/load レース): snapshot the save context at START so onSaved can tell
      // whether a load reflected (swapped the context reference) during the async write.
      saveStartContextRef.current = contextRef.current;
      // 二重真実源 fix: the user settings live in the U16 store, NOT in
      // domain.settings, so serialize(domain) alone would drop every settings-panel
      // change (zoom / timeline / grid / label / palette …). Fold the LIVE store
      // settings into the domain as `uiSettings` for THIS save so they persist; the
      // merge is a fresh object (the store domain reference is untouched, so the
      // lost-edit guard's identity comparison still holds).
      // 作業のまとまりも同じ形で畳み込む（増分 4 の手直し D / 司令塔の決定 (1)）。
      // セッション中はストアが真実源で、**保存の直前だけ**ファイルの形へ写す。
      // 束が無ければ節そのものを書かない（既存のファイルと同じ形になる）。
      const bundle = state.ledger.bundle;
      const domainToSave: DomainProject = {
        ...domain,
        uiSettings: toPersistedUiSettings(state.projectSettings),
        ...(bundle === null ? {} : { bundles: [toSavedBundle(bundle)] }),
      };
      // BUG #6 fix: ship the RETAINED asset bytes (the base-map image captured on
      // the last successful load), NOT zero bytes. Without this the first
      // save wrote an empty base-map asset over the loaded one, permanently losing the
      // map image on a load→save round-trip. A new/empty project retains empty assets,
      // so this is a no-op there. The live asset units can later update the ref when
      // the base map is rebound in the renderer; the save path already reaches U15.
      const assets = loadedAssetsRef.current;
      return {
        // The manifest is serialized from the current domain (U14 serialize).
        manifest: serialize(domainToSave),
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
      // 保存の直前の整合検査（司令塔の決定 (3)。増分 7 の手直し 2 回目で年を見るように
      // 直した）。ストアの生の企画を見て、「開き直すと地物が失われる形」が混ざっていれば
      // 理由の文を返して保存を止める。**年をまたぐ食い違いだけなら止めずに板で聞く**
      // （利用者を行き止まりにしない）。自動保存は聞く相手が居ないので、年をまたぐ
      // 食い違いはそのまま書く（この検査が入る前と同じ振る舞い。開くと修復を聞かれる）。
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
        // A6 世代ガード: この保存が始まったときの保存文脈と、いまの保存文脈が同じか。
        // 違えば「保存中に別のプロジェクトを開いた」ので、**この保存の結果を今の文書の
        // 表示に混ぜてはいけない**（B を開いた直後に「B は今保存された」「保存しました（A）」
        // と出て、B を保存済みと誤認したまま終了する事故が起きる）。
        const sameDocument = contextRef.current === saveStartContextRef.current;

        // 名前を付けて保存の **ネイティブダイアログを通ったか** で「確認済み」を決める（A7）。
        // 以前は保存前の needsSaveAs で見ていたので、既に保存先があるプロジェクトからの
        // 「名前を付けて保存」が載らず、直後の Ctrl+S でまた聞かれていた。**自動保存では
        // 載せない** — ネイティブダイアログを通っていない自動保存はここで真にならない。
        if (info.viaSaveAsDialog && info.origin === 'manual') {
          overwriteConfirmedRef.current.add(path);
        }
        // Path / backupTarget update happens independently of dirty: a successful write
        // establishes this file as the save target regardless of whether a later edit
        // re-dirtied the document (finding 2 切り離し).
        //
        // MED (save/load レース) symmetric guard: apply it ONLY if a load did NOT reflect
        // during this save's async write. buildSaveRequest snapshotted the context at save
        // start; a load that committed in between swapped contextRef to the loaded file's
        // context (a new reference). Rolling THAT back to this older save's path would
        // desync the renderer from main, which already keeps the loaded destination via its
        // own generation guard. A normal edit / settings change does NOT touch the context
        // (only new / load / save do), so the common path still applies here.
        if (sameDocument) {
          // 保存できた時刻は **同じ文書のときだけ** 動かす（A6）。古いファイルの保存完了が
          // 新しく開いたファイルの「最終保存」を汚さないようにする。
          savedAtMsRef.current = Date.now();
          // 書けたので、前の自動保存の失敗の知らせは消す（B201）。
          autoSaveFailureRef.current = null;
          applyContext(contextAfterSave(contextRef.current, path));
          // 書けた中身を、このパスの中身として覚える（上書き保存で書くのを省く比べの相手）。
          const written = savedSnapshotRef.current;
          lastWrittenRef.current = written === null ? null : { path, snapshot: written };
          if (written !== null) {
            savedBaseMapRef.current = { ref: written.domain.baseMap, bytes: written.baseMapImage };
            // 書いている間に背景地図を取り消し・差し替えていたら、いまの画像はディスク（書けた中身）と
            // 違うので印を立て直す（同じなら下ろす）。領域の比べ方は source・meta しか見ないので、
            // この印が無いと、書いている間に前の画像へ戻した状態を保存済みと読む（GPT の審査）。
            const live = store.getState();
            live.markBaseMapBytesDirty(
              live.domain.baseMap === written.domain.baseMap &&
                loadedAssetsRef.current.baseMapImage === written.baseMapImage,
            );
          }
        }
        // Clear dirty ONLY if no edit OR settings change landed during the async
        // write (lost-edit guard): markClean compares the live domain AND both
        // settings slices to the serialized snapshot.
        markClean(sameDocument);
        // 保存先が動かなかった経路（レース時のガード）でも時刻は動くので、ここでも知らせる。
        // 自動保存の「待機中 → 動いた」も含め、素性の変化はすべてここから上がる。
        publishSaveStatus();
        // A4-c: **自動保存の成功は「直前の結果」を書き替えない**（設計書 §H.5 の
        // 「自分から消えない」/ 教訓 5.12: 利用者が次の判断に使う文言を、利用者が
        // 起こしていない操作で上書きしない）。更新するのは「最終保存」枠だけ。
        // A6: 別の文書へ移ったあとの完了も、いまの文書の状態行には書かない。
        if (info.origin === 'manual' && sameDocument) {
          const name = fileNameOf(path) ?? path;
          if (info.backupFailed) statusMessagesRef.current?.notice(OVERWRITE_STRINGS.savedWithoutBackup(name));
          else statusMessagesRef.current?.success(OVERWRITE_STRINGS.saved(name));
        }
      },
      // The SINGLE dirty basis (spec §B): the store's projectDirty, set by BOTH
      // domain edits and project-setting changes (e.g. ズーム制限, FR-109). Reading
      // it here means「設定だけ変更→未保存警告」も 3 経路すべてで出る (受け入れ基準 2).
      isDirty: () => store.getState().projectDirty,
      promptUnsaved: (replacement) =>
        new Promise<UnsavedChoice>((resolve) => {
          // 板が焦点を取る前に止める。止めないと、一覧の入力欄の焦点外れが
          // 打ちかけを捨て、［キャンセル］でも戻らない（所有者の決まり 2026-12-20）。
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
          // BUG #2: a retry-open (the first chosen repairs left the project
          // inconsistent, REPAIR_OUTCOME.Unresolved) shows the『前回の修復では解消
          // できなかった』banner; a fresh first-open clears it. Without this the live
          // flow always passed unresolved={false}, so the banner (tested in isolation
          // in RepairDialog.test.tsx) was unreachable through the real load path.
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
        // 確定後のみ反映 (教訓 5.22): swap the domain, DISCARD the old project's
        // selection / tool / mode / focus, and clear dirty — all in ONE store
        // transition via reflectLoadedProject (受け入れ基準 4 同時初期化, 教訓 5.2 全経路で破棄).
        // A stale selection or focus from the previous project would otherwise
        // dangle against the new domain (finding 4).
        // 二重真実源 fix (the load half): hydrate the U16 store settings from the
        // loaded project's persisted UI settings so the panel / zoom clamp / label
        // threshold reflect THIS project, and a previous project's settings do not
        // linger. A pre-`ui` manifest carries NO uiSettings — in that case we must
        // hydrate the EXPLICIT DEFAULTS, NOT pass an empty patch (finding). passing
        // `{}` makes the hydrate keep the CURRENT settings, and the domain swap does
        // not touch the settings slices, so a previous project's edited zoom / grid /
        // timeline settings would leak into the freshly-loaded old-format project. The
        // new-project path likewise hydrates buildEmptyProject's default uiSettings;
        // this is its load-half analog (教訓 5.2 全経路で破棄, 教訓 5.36 同時初期化).
        //
        // ATOMIC reflect (bughunt2): the domain swap and the settings hydrate run in
        // ONE store transition (reflectLoadedProject), not as two calls. The two-call
        // form swapped the domain first, so if the settings hydrate threw on an inverted timeline range it stranded the NEW
        // domain alongside the OLD settings/range; the fused action derives the
        // timeline before mutating, so an invalid project rolls back fully and the
        // store stays on the previous project.
        // 作業のまとまりはファイルの中身なので、セッション状態を捨てたあとに戻す
        // （増分 4 の手直し D / 決定 (1)）。節が無い（古いファイル・新規）なら束は無い。
        // 記録には節を残さない。残すと、束を終了しても次の保存が読み込んだときの節を書く。
        const { bundles, ...records } = project;
        const savedBundle = bundles?.[0];
        const ledgerBundle = savedBundle === undefined ? null : fromSavedBundle(savedBundle);
        // 増分 8D の手直し: 世代から開いて **修復した** 中身は、元のファイルにも世代にも無い。
        // clean にすると、閉じたときに何も聞かれずに修復が失われるので、未保存で始める。
        const notOnDisk = pendingRestoredRef.current !== null && info?.repaired === true;
        // 作業リストの番号のうち、もう無い地物の番号は、後から作る地物に付けない（B640）。
        const members = ledgerBundle?.members.map((m) => m.featureId) ?? [];
        store.getState().reflectLoadedProject(withRetiredFeatureIds(records, members), {
          // アプリ全体設定は渡さない（読み込みで変えない。1-3）。
          projectSettings: projectSettingsOfRoot(project),
          ledgerBundle,
          ...(notOnDisk ? { notOnDisk: true } : {}),
        });
        // 文書が差し替わった（B197）。前の文書のために頼まれていた保存は、もう書かない。
        documentGenRef.current += 1;
        // 一覧の打ちかけは、差し替えが確定したここで理由文なしに消す。
        ledgerDraftStatus?.discardForReplacement();
        // 開き直したら「このセッションではまだ保存していない」へ戻す（状態行は「未保存」）。
        savedAtMsRef.current = null;
        autoSaveFailureRef.current = null;
        // 直前の結果もここで消える（設計書 §H.5 の消える条件③「プロジェクトを開き直したとき」）。
        // 時間の経過や無関係な操作では消さない（教訓 5.12 / K-7）。
        statusMessagesRef.current?.clear();
        // 増分 8D: 世代から開いたなら **保存先を確定させない**（設計書 §E.1 の V14 の規則 ①②・
        // §J.4 の #9 の ④）。`path` は世代そのもののパスなので、保存先にすると次の Ctrl+S が
        // 世代を上書きする。主プロセスの側も同じ規則で保存先を未確定へ戻す。
        const restoredFrom = pendingRestoredRef.current;
        pendingRestoredRef.current = null;
        const metadata = { name: project.baseMap.source, description: '' };
        applyContext(
          restoredFrom === null
            ? contextForLoadedFile({ path, metadata, baseMapId: project.baseMap.source })
            : contextForRestoredBackup({
                restoredFrom,
                metadata,
                baseMapId: project.baseMap.source,
              }),
        );
        // UC1: the domain is COMMITTED (reflectLoadedProject is atomic and would have
        // thrown/rolled back otherwise), so — and only so — this file's asset bytes
        // become the retained SAVE bytes and the DISPLAYED base map. Placed AFTER the
        // store transition so an invalid project that rolls back keeps the previous
        // project's assets AND display (教訓 5.22 確定後のみ反映).
        //
        // ORDER RATIONALE (LOW#2 — corrected): the display push in App
        // (handleBaseMapImageChange) does a SYNCHRONOUS paint — it calls
        // `rendererRef.current.redraw()` directly, NOT the U19 redraw-scheduler (rAF), so
        // it is NOT "collapsed into one rAF frame" with the domain-swap redraw. What makes
        // the new order correct is that the bytes are pushed AFTER the domain commit: that
        // synchronous paint therefore sees a domain and base-map bytes that already agree,
        // so the base-map host resolves the desired image key once. Pushing the bytes
        // before/independent of the commit could paint an intermediate frame whose domain
        // still names the OLD base map while the bytes are the NEW one — a wasted decode of
        // a mismatched desiredKey. Confirmed-then-push removes that wasted intermediate.
        //
        // B180: 設定で選んで置いてある背景地図の画像は、替わる前のプロジェクトのために選んだもの。
        // 設定を開いたまま別のファイルが反映されたら（落としたファイルの読み込みは設定を開いていても
        // 届く）ここで捨てる。残すと、新しいプロジェクトの上に出たままになり、設定の［保存］で入る。
        staging.discard();
        promotePendingAssets();
        // 修復していない普通のファイルなら、いまの中身がそのファイルの中身（上書き保存で書くのを省く相手）。
        // 修復した中身・世代から戻した中身は、そのパスのファイルと違うので覚えない（次の保存は書く）。
        lastWrittenRef.current =
          info?.repaired === true || restoredFrom !== null
            ? null
            : { path, snapshot: currentSnapshot(store.getState(), loadedAssetsRef.current) };
        // 未保存の印の基準になる背景地図は、店の保存済みの基準と同じ条件で入れ替える（B180 ①）: 中身が
        // どのファイルにも無い（世代から開いて修復した）ときだけ基準を作らない（上の `notOnDisk` と同じ）。
        // 世代から開いただけ・普通のファイルを修復しただけなら、店は開いた中身を基準にするので、ここも揃える。
        savedBaseMapRef.current =
          restoredFrom !== null && info?.repaired === true
            ? null
            : { ref: store.getState().domain.baseMap, bytes: loadedAssetsRef.current.baseMapImage };
        // UC1 round-2: the domain is committed, so promote the SAVE DESTINATION too —
        // echo the staged token back to main, which moves `currentPath` onto this file
        // (the SAME commit point as the asset promotion).
        //
        // ORDER: this commit is NOT awaited by the load flow, but every save awaits it
        // (`loadCommitRef`, read by the bridge's performSave before it picks the destination —
        // B206). So a 保存 pressed before main answers decides plain-save vs 名前を付けて保存 only
        // after a failed commit has retracted the target below; it never plain-saves onto the
        // file main still points at.
        //
        // HIGH-2 fail-safe (救済): the renderer has ALREADY adopted this file's path
        // (contextForLoadedFile above), but if the commit itself FAILS at main (reject /
        // throw — or main answers false because the token did not match, B206), main's
        // `currentPath` never moved onto it — so a following plain 保存 would
        // atomic-write THIS project's content to the PREVIOUS file's path (誤宛先=data-loss).
        // On failure we therefore RETRACT the renderer's save target (savePath→null) so the
        // next 保存 routes to 名前を付けて保存 (needsSaveAs=true) and main asks for a fresh
        // destination — it can never silently target the wrong file. Guarded by context
        // identity: retract ONLY if no later new/load/save swapped the context (that newer
        // context established its own correct destination and must not be clobbered).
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
        // FR-115: a Japanese notice. Surfaced through the host's alert hook; the
        // shell's toast unit can replace this without touching the flow.
        if (typeof globalThis.alert === 'function') globalThis.alert(message);
      },
      // 修復で捨てた記録の件数は、反映（状態行を消す）のあとで状態行に出す。
      reportRepairDiscards: (count: number) => {
        statusMessagesRef.current?.notice(REPAIR_STRINGS.discarded(count));
      },
      // 「そのまま残す」で読み込んだ地物の数も、反映のあとで状態行に出す（2026-10-04）。
      reportRepairKept: (count: number, discarded: number) => {
        statusMessagesRef.current?.notice(REPAIR_STRINGS.kept(count, discarded));
      },
      // 開くときに下位領域の記録を移した件数（B58）。修復の知らせがあれば、その後ろへ続ける（状態行は置き換え
      // なので、別の文にすると先の知らせが消える）。
      reportOwnSeriesMoved: (count: number) => {
        statusMessagesRef.current?.noticeAfter(REPAIR_STRINGS.movedToOwnSeries(count));
      },
      // B324: 記録を変えない知らせ。反映後の状態行で他の知らせに続ける。数え終わるのは開いた後なので、その間に
      // 出た別の結果（保存した・編集を確定した など）があれば、その文もボタンも消さずに後ろへ続ける。
      reportUnsharedSeams: (count: number) => {
        statusMessagesRef.current?.noticeAfterKeepingAction(REPAIR_STRINGS.unsharedSeams(count));
      },
      // B324: 開いた記録を数える計算は、画面に出した後で、区切りごとに画面へ譲りながら進める。反映の直後に
      // 呼ばれるので、文書の番号はいま開いた文書のもの。番号が進んだら（別のファイルを開いた・新規作成した）
      // 次の区切りで止め、結果を渡さない。編集・元に戻す・保存では番号が進まないので、開いた時点の記録を最後まで
      // 数える。計算が投げた例外は握りつぶさず、想定外のエラーの受け口（`discovery/global-handlers.ts`）へ流す。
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
      // B660: 壊れた領土リングの件数とは分けて、どの地物のどの年の形かを言う。
      reportWorldCirclingRings: (rings) => {
        statusMessagesRef.current?.noticeAfter(
          REPAIR_STRINGS.worldCirclingRings(
            rings.map((ring) => REPAIR_STRINGS.worldCirclingRingShape(ring.featureName, formatTimePoint(ring.at))),
          ),
        );
      },
      // A3: 未保存警告の「保存して続行」も上書き確認を通す。実体は下の runGuardedSave
      // （ports から作るので参照の輪を ref で切る）。ここへ来る時点で既に破壊的置換の
      // ラッチを握っているので、確認はラッチを取り直さない。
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

  // --- 上書き保存の前に行き先を見せる（設計書 §H.6 / 実装計画 増分 1 の中身 3）------
  //
  // **これまで Ctrl+S は確認なく読み込み元を上書きしていた**（V12）。実データの正準ファイルが
  // 調査中に上書きされた実績があり（開発ガイド §5.48）、フル版と間引き版のように名前の似た
  // ファイルを扱う運用では取り違えが起きる。**このセッションでその先へ初めて上書きするときだけ**
  // 名前とフルパスを見せて聞く。保存先が決まっていない新規は従来どおり名前を付けて保存へ落ちる
  // ので、ここでは聞かない（main のネイティブダイアログが聞く）。
  /**
   * 保存の結末を状態行へ 1 か所で出す（A5）。**成功と失敗の唯一の常設の場所は状態行**
   * なので、書き込み失敗を OS の警告ボックスにも出す二重通知はやめた（設計書 §H.5）。
   * 「やめました」は成功の色味ではなく中立で出す（緑で出すと保存できたと読み違える）。
   * 成功の文言は onSaved（ファイル名を知っている側）が出す。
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

  /**
   * 一覧の地物数を 1 行ずつ数えて埋める（増分 8D の手直し）。一覧そのものは中身を読まずに
   * 先に出ているので、ここで新しい順に 1 つずつ主プロセスへ頼む。板が閉じた・一覧が差し替わった
   * （世代番号が進んだ）ら止める。
   */
  const fillBackupFeatureCounts = useCallback(
    async (listing: BackupListing, gen: number): Promise<void> => {
      if (api === null || listing.basis !== 'file') return;
      for (const entry of listing.entries) {
        if (entry.featureCount !== undefined) continue;
        let count: number | null;
        try {
          count = await api.countBackupFeatures(entry.id);
        } catch {
          count = null;
        }
        if (backupListGenRef.current !== gen) return;
        setBackupFeatureCounts((prev) => new Map(prev).set(entry.id, count));
      }
    },
    [api],
  );

  /** 世代の一覧の板を出し、選ばれた id（やめたら null）を待つ（増分 8D）。 */
  const promptBackupList = useCallback(
    (listing: BackupListing) =>
      new Promise<string | null>((resolve) => {
        backupListGenRef.current += 1;
        const gen = backupListGenRef.current;
        setBackupFeatureCounts(new Map());
        setPickingBackupSource(false);
        setPendingBackupList({
          listing,
          resolve: (id) => {
            backupListGenRef.current += 1;
            setPendingBackupList(null);
            resolve(id);
          },
        });
        void fillBackupFeatureCounts(listing, gen);
      }),
    [fillBackupFeatureCounts],
  );

  /**
   * 基準が無いときの［元のファイルを選択…］（増分 8D の手直し）。主プロセスの「開く」ダイアログで
   * 元のファイルを選ばせ、その隣の世代で板を差し替える（保存先は変えない）。やめたらそのまま。
   */
  const pickBackupSource = useCallback(async (): Promise<void> => {
    if (api === null) return;
    const genAtStart = backupListGenRef.current;
    setPickingBackupSource(true);
    let listing: BackupListing;
    try {
      listing = await api.listBackups({ pickSource: true });
    } catch {
      listing = { basis: 'none' };
    }
    if (backupListGenRef.current !== genAtStart) return; // 選んでいる間に板が閉じた
    backupListGenRef.current += 1;
    const gen = backupListGenRef.current;
    setPickingBackupSource(false);
    setBackupFeatureCounts(new Map());
    setPendingBackupList((prev) => (prev === null ? prev : { ...prev, listing }));
    void fillBackupFeatureCounts(listing, gen);
  }, [api, fillBackupFeatureCounts]);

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
   * 上書き確認 → 保存 の 1 本道（A1 / A2 / A3 / A5）。
   *
   * `takeLatch` は「確認の間、他の破壊的操作を止めるラッチを自分で取るか」。
   *   - true  … 利用者が 保存 を実行した経路（メニュー / Ctrl+S）。**確認を出している
   *             間は 開く・新規・ドラッグ＆ドロップ・もう一度の保存・自動保存を全部
   *             止める**。増分 1 の検証で見つかった唯一の「致命」は、確認中に別の
   *             ファイルを読み込んでから「上書きする」を押すと、確認した先ではない
   *             ファイルへ書けてしまうことだった。ラッチが取れなければ **落とす**
   *             （確認ダイアログを二重に開かない＝1 個目の約束が孤児にならない）。
   *   - false … 未保存警告の「保存して続行」から呼ばれた経路。**すでに同じラッチの中に
   *             居る**ので取り直さない（取ると自分自身で詰まる）。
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
        // ラッチが取れずに落とした（別のファイル操作が進行中）。何も書かないし、
        // 状態行にも書かない——利用者は最初のダイアログを見ているところである。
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
        // 「確認済み」が増えると自動保存が動き出せるようになるので、素性を上げ直す。
        publishSaveStatus();
      }
      // 確認の間に読み込みが走って保存先が変わっている可能性があるので、needsSaveAs は
      // **いまの** context から取り直す（確認前の値を使うと別のファイルへ書きうる）。
      const outcome = await saveCommand(ports, needsSaveAs(contextRef.current));
      // 続けて出た確認でキャンセルしたら、上書きの確認も済んでいない扱いに戻す（B608）。残すと、何も
      // 書いていないのに自動保存が動き出し、次のティックで聞かずに上書きする。前の保存で確認済みの先は戻さない。
      if (outcome.kind === SAVE_OUTCOME.Cancelled && newlyConfirmed !== null) {
        overwriteConfirmedRef.current.delete(newlyConfirmed);
        publishSaveStatus();
      }
      reportSaveOutcome(outcome);
      return outcome;
    },
    [promptOverwrite, publishSaveStatus, reportSaveOutcome, runExclusive],
  );

  // A3: 未保存警告の「保存して続行」が呼ぶ実体をここで差し込む。レンダーごとに最新へ
  // 入れ替えるだけ（呼ばれるのは常に非同期の実行時なので、最新であることが正しい）。
  saveWithOverwriteConfirmRef.current =
    ports === null ? null : () => runGuardedSave(ports, { takeLatch: false });

  // --- register the ファイル menu commands on the U20 registry (教訓 5.6) -----
  useEffect(() => {
    if (ports === null) return undefined;
    const initialiseNewProject = (): void => {
      // Atomic new-project init: empty domain + discarded session state + clean
      // baseline + new save context (教訓 5.36 / 受け入れ基準 4: 同時初期化, 取り残さない,
      // 教訓 5.2 全経路で破棄). reflectLoadedProject clears selection / tool / mode /
      // focus so nothing from the previous project survives into the empty one
      // (finding 4), AND resets the store settings to the new project's defaults so a
      // 新規 after editing settings clears the panel back to defaults rather than
      // carrying the previous project's settings (二重真実源 fix, the new-project
      // half, 教訓 5.2 全経路で破棄). buildEmptyProject always carries default
      // uiSettings, so the settings slice is always defined. As with the load path,
      // the domain swap and the settings hydrate run in ONE rollback-safe transition
      // (bughunt2): the timeline is derived before any mutation.
      const empty = buildEmptyProject();
      store.getState().reflectLoadedProject(
        empty,
        empty.uiSettings !== undefined
          ? { projectSettings: fromPersistedUiSettings(empty.uiSettings) }
          : {},
      );
      // 文書が差し替わった（B197。reflectProject と同じ）。
      documentGenRef.current += 1;
      // 一覧の打ちかけは、差し替えが確定したここで理由文なしに消す。
      ledgerDraftStatus?.discardForReplacement();
      savedAtMsRef.current = null;
      autoSaveFailureRef.current = null;
      lastWrittenRef.current = null;
      statusMessagesRef.current?.clear();
      applyContext(buildNewProjectContext());
      // 増分 8D の手直し: 主プロセスにも「新規にした」と伝える（保存先・世代から戻した元の
      // ファイル・一覧の基準を捨てる）。これが無いと、新規の名前を付けて保存の既定に前の
      // ファイルの名前が出て、一覧と世代の数も前のファイルのものになっていた。待たない ――
      // 次の保存はこのあとに送られるので、主プロセスは先にこれを受け取る（commitLoadedPath と同じ）。
      if (api !== null) void api.forgetSaveTarget().catch(() => undefined);
      // B180: 設定で選んで置いてある背景地図の画像も、前のプロジェクトのものなので捨てる（読み込みと同じ）。
      staging.discard();
      // BUG #6 fix: a new project has NO loaded assets — drop any retained base-map
      // bytes from a previously-loaded project so 新規 after a load does not
      // write the old project's map image into the new file (教訓 5.2 全経路で破棄).
      resetLoadedAssets();
      // 新規の背景地図（参照と空のバイト）を未保存の印の基準にする（B180 ①）。
      savedBaseMapRef.current = {
        ref: store.getState().domain.baseMap,
        bytes: loadedAssetsRef.current.baseMapImage,
      };
      // S7: a new project reverts the DISPLAY to the bundled preset (FR-03) — push empty
      // bytes so the renderer host drops any previously-loaded project's map image
      // (教訓 5.2 全経路で破棄, the display half of resetLoadedAssets).
      onBaseMapImageChangeRef.current?.(new Uint8Array());
    };
    // 破壊的置換フロー(開く/新規)はラッチ経由で相互排他 (5th bughunt #1/#2): モーダル中断中に
    // 発火した2つ目は DROP。保存/名前を付けて保存は bridge の saveChain がキュー直列化するので
    // ラッチを掛けない(掛けると保存Bをドロップし lost-edit guard の interleave 挙動を壊す)。
    registry.register(COMMAND_ID.FileNew, {
      run: () => void runExclusive(() => newProjectCommand(ports, initialiseNewProject)),
    });
    registry.register(COMMAND_ID.FileOpen, {
      run: () => void runExclusive(() => openCommand(ports)),
    });
    // 増分 8D: バックアップから開く。一覧 → 行を選ぶ → 未保存の確認 → 開く を **1 つの
    // ラッチの中で**走らせる（開く・新規・D&D・自動保存のティックと交わらない）。
    registry.register(COMMAND_ID.FileOpenBackup, {
      run: () => void runExclusive(() => openBackupCommand(ports, promptBackupList)),
    });
    // A1: 保存は **確認の間だけ** ラッチを取る。確認が要らない（既に確認済みの先／
    // 新規で名前を付けて保存へ落ちる）保存は、これまでどおりラッチを取らずに走る
    // ——保存どうしの直列化は bridge の saveChain が担当する（lost-edit ガード）。
    registry.register(COMMAND_ID.FileSave, {
      run: () => {
        // **書く中身がファイルと同じなら書かない**（バグ狩り 2026-11-08-3 の 1-5。比べは
        // `adoptUnchangedContent`）。何も変えていない Ctrl+S でも毎回書き直し、世代の控えを 1 つ増やしていた
        // （既定 10 個なので、前の作業の世代が押し出される）。上書きの確認も出さない。
        // 保存がまだ走っている間はここで省かない（B202 (c)）: `lastWrittenRef` は書き終わるまで前の中身のままなので、
        // 書いている最中に前の中身へ取り消して押すと、ディスクは書いている中身になるのに「変更はありません」と
        // 言っていた。列に並べ、番が来たときに同じ比べをもう一度する（bridge の performSave。B210 (1)）。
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

  // dirty tracking lives in ONE place now (spec §B 単一基準): the U16 store's
  // `projectDirty`, set by BOTH applyCommandResult (domain edits)
  // AND updateProjectSetting (project settings, e.g. ズーム制限 FR-109). The guard's
  // isDirty() reads that flag directly, so there is no second dirty source to drift
  // (教訓 5.30 過少共有の戒め) and no per-path subscribe hook to keep in sync.

  // --- auto-save tick subscription (FR-108 / 受け入れ基準 3) ------------------
  //
  // BUG #5 (wiring-gap) fix: the FR-108 auto-save chain was complete on the main side
  // (the scheduler ticks and `webContents.send(AutoSaveTick)` fires) and the preload
  // exposed `onAutoSaveTick`, but NO renderer effect subscribed to it — so every tick
  // fell into the void and auto-save silently never saved. Subscribe here and route
  // the tick through the SAME save decision the menu uses (saveCommand with the live
  // needsSaveAs, 教訓 5.6 同一フロー): a never-saved project auto-saves via 名前を付けて保存
  // (main owns the dialog), an established one saves to its path. The subscription
  // returns an Unsubscribe that detaches the listener on unmount / re-arm. ports being
  // live guarantees the save chain (serialized, lost-edit-guarded) is in place.
  useEffect(() => {
    if (api === null || ports === null) return undefined;
    // 5th bughunt #3: skip the tick while a 破壊的置換 flow (開く/新規/D&D/終了ガード) holds a
    // 未保存警告 / 修復 dialog — otherwise the tick's 保存→名前を付けて保存 opens a native
    // Save-As CONCURRENTLY with that dialog. The tick YIELDS to the latch (checks it) but
    // does NOT take it: an auto-save must never block a user's 開く/新規. Save-vs-save
    // ordering (incl. tick-vs-manual) is handled by the bridge's saveChain queue.
    return api.onAutoSaveTick(() => {
      if (opInFlightRef.current) return;
      // 保存の前の確認の板が答えを待っている間は書かない（板の答えより先に並ばせない）。
      if (preSaveWaitingRef.current) return;
      // A4-a: **確認していない先には 1 バイトも書かない**。読み込んだファイルは、利用者が
      // 一度も行き先を確かめていなくても自動保存でディスクへ書かれていた（取り違えた
      // 正準ファイルが、確認ダイアログを見る前に上書き済みになる）。保存先が未確定なら
      // ネイティブの保存ダイアログを勝手に開くのも同じ理由で止める（5 分ごとに作業が
      // 止まる）。書かないことを黙っていると誤解のまま作業が進むので、状態行の
      // 「最終保存」枠に静かに出しておく（publishSaveStatus の autoSaveArmed）。
      if (!autoSaveArmed()) return;
      // A4-b: 変更が無いなら書かない。dirty でなくても毎ティック書いていたので、
      // 何も編集していない日でもファイルの更新時刻とバックアップ世代が動いていた。
      if (!store.getState().projectDirty) return;
      // A4-c: 自動保存は「直前の結果」を書き替えない別の口を通る（bridge の autoSave）。
      // B201: 書けなかったことは「最終保存」の枠へ出す（結果を捨てると、ディスクがいっぱい・他のアプリが
      // 握っている・保存を止める食い違いがある、のどれでも何も出ず、手で保存するまで気づけなかった）。
      // 書けたときは onSaved が消す。やめた（文書が変わった・保存の画面を閉じた）ときは何も言わない。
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

  // 増分 8E（G-10）: 縦横比を聞く板と差し替えの手続きをつなぐ置き場（React の外）。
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

  // --- window-close interception with the SAME quit guard (FR-107) ----------
  useEffect(() => {
    if (ports === null || registerWindowClose === undefined) return undefined;
    // Register the SAME guard the load / new paths use (教訓 5.6); the host awaits
    // it on a close request and closes only when it resolves true.
    // 5th bughunt #2: route the close guard through the SAME mutex. If a file op is
    // mid-flight (a dialog is open), refuse the close (return false) rather than open a
    // SECOND 未保存警告 over the first — which would orphan the first resolver. The user
    // resolves the open dialog first, then the close request works.
    // 断ったら理由を出す（B473）。黙ると、窓を閉じる操作が効かなかったようにしか見えない。縦横比を
    // 聞く画面は自分の中に出し、ほかは状態行に出す。
    const cleanup = registerWindowClose(async () => {
      // 保存の前の確認を待つ保存は排他の鍵を取らない。先に見ないと、保存の終わりを待って、書けた直後に終了する（B609）。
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

  // --- FR-04 base-map差し替え runner registration ---------------------------
  //
  // Register the replace RUNNER with the host (the settings dialog's差し替えボタン
  // triggers it). The controller is the natural owner: it holds BOTH the retained
  // SAVE bytes (loadedAssetsRef, re-shipped by buildSaveRequest → assets/basemap.img)
  // and the DISPLAY push (onBaseMapImageChangeRef → App.handleBaseMapImageChange →
  // 即時再描画), plus the store domain + the U15 IPC api — the exact set a replacement
  // must update in lock-step (単一真実源 — no divergent bytes copy). The pure decision
  // (pick → guard → decode-probe → keep meta / mark source) lives in {@link runBasemapReplace};
  // here we only wire the live effect ports. No-op when the IPC bridge is absent (jsdom).
  //
  // F1 (concurrency): the WHOLE replace runs through `runExclusive` (the SAME file-ops
  // mutex as 開く/新規/D&D/終了ガード), so it is serialized against load/save/new and can
  // NEVER interleave with an in-flight destructive flow. Without this, a replace firing
  // while a load's 修復/未保存 dialog is suspended would overwrite the load's captured
  // asset bytes (loadedAssetsRef) + display push, so the final reflect left domain(B) but
  // save/display bytes(R) — 資産とドメインの取り違え, next save writing R into B. A replace
  // that lands while the latch is held is dropped (no-op; the button re-dispatches).
  const registerBasemapReplace = props.registerBasemapReplace;
  useEffect(() => {
    if (api === null || registerBasemapReplace === undefined) return undefined;
    const run = (): Promise<void> =>
      runExclusive(() => {
        // 選び始めの印。処理が終わる前に設定が閉じられたら（discard）、終わっても登録されない。排他の鍵を
        // 取ってから付ける（続けて 2 回押したとき、捨てられる 2 回目が 1 回目の印を無効にしない。B611）。
        const ticket = staging.begin();
        return runBasemapReplace({
          // main opens the image dialog + reads the file; renderer gets the bytes or the reason.
          pickImage: () => api.openImage(),
          getBaseMap: () => store.getState().domain.baseMap,
          applyReplacement: ({ source, meta, bytes }) =>
            // バグ狩り 2026-11-08-4 の 1-4: 選んだ画像は **ここでは何も書き換えず、置くだけ**にする。
            // 設定の板の［保存］が、設定の変更と同じ 1 つの命令に入れて確定する（取り消しで戻る）。
            // ［キャンセル］は置いたものを捨てる。確定のあとの保存用・表示用のバイトは、下の購読が
            // 根の背景地図の参照から引いて合わせる（取り消し・やり直しでも同じ）。
            staging.stage({ source, meta, bytes }, ticket),
          // FR-115: a rejected image surfaces its日本語 reason on the existing alert sink.
          notify: (message: string) => {
            if (typeof globalThis.alert === 'function') globalThis.alert(message);
          },
          // 増分 8E（G-10）: 2:1 でない画像は板で聞く。補正は余白を足して 2:1 にする。
          confirmAspect: aspectPrompt.ask,
          correctImage: padImageToTarget,
          correctFailedNotice: BASEMAP_ASPECT_STRINGS.correctFailed,
        });
      }).then((outcome) => {
        // 増分 8E: 差し替えの結末を状態行へ（何が起きたか。補正したか・そのまま使ったか）。
        const result = outcome === undefined ? null : basemapReplaceResultText(outcome);
        if (result === null) return;
        if (result.tone === 'success') statusMessagesRef.current?.success(result.text);
        else statusMessagesRef.current?.notice(result.text);
      });
    const cleanup = registerBasemapReplace(run);
    return typeof cleanup === 'function' ? cleanup : undefined;
  }, [api, store, registerBasemapReplace, runExclusive, aspectPrompt]);

  // --- supply the camera clamp range to U17 on every settings change (FR-10) -
  useEffect(() => {
    if (supplyZoomRange === undefined) return undefined;
    const push = (s: SessionStore<DomainProject>): void => {
      const range = cameraZoomRange(s.projectSettings);
      supplyZoomRange({ minZoom: range.minZoom, maxZoom: range.maxZoom });
    };
    push(store.getState());
    return store.subscribe(push);
  }, [store, supplyZoomRange]);

  // --- D&D load entry: SAME flow as the menu load (教訓 5.6) -----------------
  // dragover MUST preventDefault so the bound element is a valid drop target; drop
  // extracts the dropped absolute path (preload の pathForDroppedFile) and joins the
  // common load flow. These are the handlers the host binds onto a pointer-active
  // layer (FR-105) — the overlay container is pointer-events:none and can never be
  // the real drop target in a browser hit-test (教訓 5.14).
  const onDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
  }, []);
  const onDrop = useCallback(
    (e: React.DragEvent, blockingDialogOpen = false) => {
      e.preventDefault();
      if (ports === null) return;
      const file = e.dataTransfer.files[0];
      if (api === null || file === undefined) return;
      const droppedPath = api.pathForDroppedFile(file);
      if (droppedPath === '') return;
      // 保存前の確認も、ほかのダイアログも、閉じた後に開く操作として予約しない（B210 / B416）。
      if (blockingDialogOpen || preSaveWaitingRef.current) {
        statusMessagesRef.current?.failure(FILE_DROP_STRINGS.blockedByDialog);
        return;
      }
      // Same mutex as the menu load (5th bughunt #1): a drop during an in-flight op is
      // dropped, never interleaved with a repair / unsaved dialog already in progress.
      void runExclusive(() => dropLoadCommand(ports, droppedPath));
    },
    [api, ports, runExclusive],
  );

  // --- register the D&D handlers with the host (FR-105) ---------------------
  // The host binds them onto the app root over the map area, which DOES receive
  // pointer / drop events (unlike the overlay container). Drop events bubble up
  // from the map input layer to that root, so a real-browser drop reaches the same
  // load flow as the ファイル menu (教訓 5.6 同一フロー). Re-registers whenever the
  // handlers change (i.e. when `ports` becomes live).
  useEffect(() => {
    if (registerDropTarget === undefined) return undefined;
    const cleanup = registerDropTarget({ onDragOver, onDrop });
    return typeof cleanup === 'function' ? cleanup : undefined;
  }, [registerDropTarget, onDragOver, onDrop]);

  // --- E2E 専用の投入口 window.__E2E__.loadProject(path) -------------
  // Playwright がネイティブダイアログ無しで実データ（.gimoza）を読み込むための口
  // preload が E2E ブリッジを公開している
  // （= main が E2E_TEST=1 で旗を積んだ）ときだけ登録され、本番ビルドでは何も生えない
  // （src/shell/ipc/e2e-harness.ts / src/ui/e2e/harness.ts）。
  // 経路は D&D と同一: `dropLoadCommand` を同じ相互排他ラッチの中で走らせるので、未保存
  // ガード（FR-107）→ 読込 → 修復判定（FR-106）→ reflect → 保存先の昇格（commitLoadedPath）
  // まで、メニューの「開く」と同じ流れを通る（教訓 5.6 同一フロー）。ここは path の出どころが
  // ドロップしたファイルではなく引数だという違いしかない。
  // 戻り値はテストが完了を待つための印: 'loaded'（ドメインが差し替わった）/ 'not-loaded'
  // （拒否・修復中止・失敗で現状維持）/ 'busy'（別の file 操作が進行中で落とされた）。
  useEffect(() => {
    if (ports === null) return undefined;
    return registerE2eHarnessAction(globalThis, 'loadProject', async (projectPath) => {
      const before = store.getState().domain;
      const ran = await runExclusive(async () => {
        await dropLoadCommand(ports, projectPath);
        return true;
      });
      if (ran === undefined) return 'busy';
      return store.getState().domain !== before ? 'loaded' : 'not-loaded';
    });
  }, [ports, runExclusive, store]);

  // bughunt3 (H1): mirror "a file-ops modal is open" up to the host so it suspends the
  // global shortcut dispatcher while the 未保存警告 / 修復 dialog owns the keyboard. The
  // pending* state here is the single truth; we only reflect it (no duplicate flag).
  // Cleared on unmount so a torn-down controller never leaves the dispatcher suspended.
  const onModalOpenChange = props.onModalOpenChange;
  useEffect(() => {
    if (onModalOpenChange === undefined) return undefined;
    onModalOpenChange(modalOpen);
    return () => onModalOpenChange(false);
  }, [modalOpen, onModalOpenChange]);

  // The controller's container lives in the front overlay (pointer-events:none,
  // 教訓 5.14) so it never steals click / pan from the map. The D&D drop target is
  // NOT this element — the host binds the exposed handlers onto a pointer-active
  // layer (see registerDropTarget). This container only hosts the modal vessels.
  // It still carries the handlers + test id so the standalone controller test can
  // exercise the real handler, but the live drop path is the host-bound one.
  return (
    <div
      className="file-ops-dropzone"
      data-testid="file-ops-dropzone"
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      {/* 増分 8E（G-10）: 背景地図の縦横比を聞く板（document.body へのポータル）。 */}
      <BasemapAspectDialog
        store={aspectPrompt}
        onModalChange={props.onBasemapAspectModalChange}
      />
      {/* A1: 破壊的な判断を聞いている間は、背後のクリックを通さない層を敷く
          （教訓 5.14「重なる UI は入力を受ける層も同時に設計する」）。ダイアログの
          外を押しても何も起きない = 聞かれていることに答えるまで先へ進めない。
          道具の帯やメニューを押してドメインを動かせてしまう抜け道もここで塞がる。 */}
      {modalOpen && (
        <div
          className="file-ops-backdrop"
          data-testid="file-ops-backdrop"
          aria-hidden="true"
          // 終了・入れ替えの確認と、続く上書き・保存前の確認（板は 1200）が出て
          // いる間は、背後を覆う層も重なりの画面（1000）より上に敷く（1150）。
          // そうしないと確認の板の外で重なりの画面を操作できてしまう。修復・
          // 以前の保存の一覧だけのときは従来どおり CSS の 900（板は 1000）。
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
