// UI layer (U39): the APP BRIDGE that binds the file-operation flows to the LIVE
// dependency ports (spec §依存 / 受け入れ基準 1 / 6). This is the seam the review
// flagged as missing: it composes U15's typed IPC (`TimeMapApi`), U14's
// consistency check + manifest→project reconstruction, the U16 session store, and
// the U20 modal vessels into the {@link FileCommandPorts} the command handlers
// consume — so a menu/shortcut/D&D action actually reaches file I/O and the UI.
//
// SINGLE SOURCE OF TRUTH (教訓 5.33): every external effect is routed through a
// dependency unit's public API (typed IPC channels, `checkConsistency`,
// `manifestToProject`, the store actions, `zoomRangeOf`). This module re-implements
// none of them; it only WIRES them. It is framework-free (no React) so the
// wiring is unit-testable with mock ports (受け入れ基準 7), and the React
// controller (`FileOpsController.tsx`) mounts it.

import type { Calendar } from '../../domain/time/calendar';
import {
  checkRepairConsistency,
  manifestToProject,
  type ConsistencyReport,
  type DomainProject,
} from '../../domain/persistence/index';
import type { LoadResponse, SaveRequest, SaveResponse, TimeMapApi } from '../../shell/ipc/contract';

import { loadTransportFrom } from './load-adapter';
import type { LoadStep, LoadTransport } from './load-flow';
import {
  SAVE_OUTCOME,
  saveSucceeded,
  type FileCommandPorts,
  type ReflectInfo,
  type SaveOutcome,
} from './file-commands';
import type { RepairChoices, TriedRepair } from './repair-flow';
import { OVERWRITE_STRINGS, type RepairSummary } from './strings';
import type { UnsavedGuardPorts } from './unsaved-guard';
import { zoomRangeOf, type ZoomRangeValue } from './zoom-limit';
import type { ProjectSettings as UiProjectSettings } from '../state/settings';

/**
 * The live host capabilities the bridge needs from the React controller / store.
 * Each is a dependency-unit capability (not re-implemented here); the controller
 * supplies the concrete ones and tests supply mocks (教訓 5.33 契約越し).
 */
export interface FileOpsHost {
  /** U15 typed IPC surface (the ONLY path to file I/O, FR-02 sandbox). */
  readonly api: TimeMapApi;
  /** Build the save request (manifest + asset bytes) from the current domain. */
  readonly buildSaveRequest: () => SaveRequest;
  /** Whether the current project still needs 名前を付けて保存 (no save path yet). */
  readonly needsSaveAs: () => boolean;
  /**
   * 現在開いている文書の番号（B197）。開く・新規・ドラッグ＆ドロップ・世代から開く、で文書が差し
   * 替わったときだけ進む（保存では進まない）。保存は要求時点の番号を控え、書き込む前に番号が違えば何も
   * 書き込まずに中止する ―― 要求されたのは差し替え前の文書の保存であり、現在の文書の保存ではない。
   */
  readonly documentGeneration: () => number;
  /**
   * 読み込みの保存先の確定（主プロセスへの commitLoadedPath）の応答が完了するまで待つ（B206）。確定に
   * 失敗するとホストは保存先を取り下げるので、保存はそのあとで保存先を決める。
   */
  readonly loadCommitSettled: () => Promise<void>;
  /**
   * 保存の直前の整合検査（司令塔の決定 (3)。増分 7 の手直し 2 回目で年を見るように直した）。
   *   - `proceed`: 書いてよい。
   *   - `block`: 「開き直すと地物が失われる形」（持ち主の居ない系列／どの年にも居ない親を
   *     指す parentId）が混ざっているので止める。`message` が理由。
   *   - `cancel`: 年をまたぐ食い違いを板で見せ、利用者が［キャンセル］を選んだ。
   * 年をまたぐ食い違いだけなら、宿主は板で［このまま保存する］［キャンセル］を聞き、保存を
   * 止めて利用者を行き止まりにしない。自動保存（`origin === 'auto'`）では聞かない。
   * 省略可（検査を持たない試験の宿主は素通りする）。
   */
  readonly preSaveGate?: (origin: SaveOrigin) => Promise<PreSaveGateResult>;
  /**
   * 書き込む内容が、現在の保存先へ最後に保存した（または開いた）内容と同じなら、現在の内容を保存済みの
   * 基準にして未保存フラグを解除し、true を返す（B210 (1)）。上書き保存（`'save'`）は、待ち行列で
   * 自分の番が来たときにこれを呼び、true なら書き込まずに {@link SAVE_OUTCOME.Unchanged} を返す。書き
   * 込み中に押した Ctrl+S は、要求時点では前の書き込み結果が分からないため待ち行列に並ぶ。番が来た
   * 時点では前の書き込みが終わっており、成功していれば比較対象が保存済みの内容に更新されている。
   * フラグを解除するのは、内容が同じでも未保存フラグが立っていることがあるため。解除しないと、未保存の
   * 確認の［保存して続行］が同じ確認を出し続ける（GPT の審査）。省略可（比較機能を持たないテスト用
   * ホストでは、常に書き込む）。
   */
  readonly adoptUnchangedContent?: () => boolean;
  /**
   * Adopt a successful save (update save path + clear dirty, spec §A 保存後).
   *
   * `origin` は「誰が起こした保存か」（`'manual'` = 利用者の 保存 / 名前を付けて保存、
   * `'auto'` = 自動保存のティック）。自動保存の成功で状態行の「直前の結果」を書き替えて
   * しまうと、利用者が読もうとしていた拒否理由が 5 分後に勝手に消える（教訓 5.12）ので、
   * 呼び出し先はこの値で出し分ける。
   *
   * `viaSaveAsDialog` は「main のネイティブな保存ダイアログを通ったか」。通っていれば
   * 行き先は利用者自身が選んでおり、上書きの可否もそこで聞かれている——だから以後
   * このセッションではその先への上書き確認を出さない。**保存前の needsSaveAs で
   * 判定してはいけない**: 既に保存先があるプロジェクトからの「名前を付けて保存」は
   * needsSaveAs が false なので載らず、直後の Ctrl+S でまた聞かれていた（A7）。
   *
   * `backupFailed` は、保存はできたが、バックアップの世代を作れなかったか（B612）。
   */
  readonly onSaved: (
    path: string,
    info: { readonly origin: SaveOrigin; readonly viaSaveAsDialog: boolean; readonly backupFailed: boolean },
  ) => void;
  /** 保存処理中の例外を診断ログに記録する。画面には例外メッセージを表示しないので、元の内容はここにだけ残る。 */
  readonly logSaveException?: (error: unknown) => void;
  /** Is the project currently dirty? Single basis (spec §B / 教訓 5.24). */
  readonly isDirty: () => boolean;
  /** Show the 3-choice unsaved warning (U20 modal); resolves the choice (FR-107). */
  readonly promptUnsaved: UnsavedGuardPorts['promptUnsaved'];
  /**
   * Show the auto-repair UI (U20 modal); resolves choices or null (FR-106).
   * `isRetry` is true when re-presenting after the first repair left the project
   * inconsistent, so the controller shows the『前回は解消できなかった』banner (BUG #2).
   */
  readonly promptRepair: (
    report: ConsistencyReport,
    isRetry: boolean,
    project: DomainProject,
    tried?: readonly TriedRepair[],
  ) => Promise<RepairChoices | null>;
  /**
   * Reflect a validated project into the store + adopt its save context (教訓 5.22).
   * `info.repaired` は修復ダイアログで直してから反映したか（増分 8D の手直し）。
   */
  readonly reflectProject: (project: DomainProject, path: string, info?: ReflectInfo) => void;
  /** Show a Japanese rejection / failure notice (FR-115). */
  readonly notify: (message: string) => void;
  /**
   * 修復ダイアログを通して読み込んだ結果（修復した件数・破棄した記録の件数・そのまま残した件数）を、
   * 反映後に通知する。省略可（通知先を持たないテスト用ホスト用）。`buildFileCommandPorts` で引き
   * 継がないと届かない。
   */
  readonly reportRepairOutcome?: (summary: RepairSummary) => void;
  /** 開くときに下位領域の記録を下位領域ごとの歴史の錨へ移した件数を、反映のあとで知らせる（B58）。省略可。 */
  readonly reportOwnSeriesMoved?: (count: number) => void;
  /** B324: 開いた記録の共有頂点でつながっていない境界の件数。 */
  readonly reportUnsharedSeams?: (count: number) => void;
  /** B323: 開いた記録の、傷のある領土リングの件数。 */
  readonly reportBrokenTerritoryRings?: (count: number) => void;
  /** B660: 開いた記録の、普通の輪と記録されたまま世界を一周する領土リング（地物の名前と年）。 */
  readonly reportWorldCirclingRings?: FileCommandPorts['reportWorldCirclingRings'];
  /** B420: 開いた記録の、隣り合う頂点が同じ位置にある線情報の件数。 */
  readonly reportLineZeroLengthEdges?: (count: number) => void;
  /** B324: 反映した記録の時間のかかる計算を、画面に出した後で進める口（`FileCommandPorts.runAfterReflect`）。 */
  readonly runAfterReflect?: FileCommandPorts['runAfterReflect'];
  /**
   * 未保存警告の「保存して続行」から呼ばれる保存処理（A3）。**上書き確認を通す**ため、`save` とは
   * 別の関数にしてある。これまでこの経路だけが確認を素通りして、読み込み元のファイルを黙って
   * 上書きしていた（開く / 新規 / D&D / × / Alt+F4 / OS シャットダウンの 6 経路すべてがこの経路を
   * 通る）。確認ダイアログとセッションの「確認済み」一覧はコントローラが保持しているため、ここでは
   * インターフェースだけを定義し、実装は外部から渡す。
   */
  readonly saveWithOverwriteConfirm: () => Promise<SaveOutcome>;
  /** The active calendar for consistency checks. */
  readonly calendar: Calendar;
}

/** 保存を起こしたのは誰か（自動保存は状態行の「直前の結果」を書き替えない）。 */
export type SaveOrigin = 'manual' | 'auto';

/** {@link FileOpsHost.preSaveGate} の答え。 */
export type PreSaveGateResult =
  | { readonly kind: 'proceed' }
  | { readonly kind: 'block'; readonly message: string }
  | { readonly kind: 'cancel' };

/** Reconstruct a DomainProject from a validated parse (U14 boundary, R8-safe). */
function toProject(parse: Extract<LoadStep, { kind: 'reflect-direct' }>['parse']): DomainProject {
  // `parse` is the Ok ParseResult carrying an already-Zod-validated Manifest, so
  // `manifestToProject` is a pure reconstruction (no boundary hole, R8).
  return manifestToProject(parse.manifest);
}

/**
 * Build the {@link FileCommandPorts} from the live host (受け入れ基準 1 / 6). The
 * save / load / D&D ports map U15's `SaveResponse` / `LoadResponse` onto the
 * flow's value types through `loadTransportFrom` (the single seam adapter); the
 * consistency check + reconstruction come from U14; the modals + store reflection
 * come from the host. NOTHING here re-implements a dependency unit.
 */
export function buildFileCommandPorts(host: FileOpsHost): FileCommandPorts {
  // Saves are SERIALIZED through this single in-flight chain (lost-edit guard, the
  // 保存A→編集→保存B→A完了 case): without it two saves could overlap, and the second
  // save's snapshot would overwrite the first's, so the first's completion would
  // mark the project clean against the WRONG snapshot — clearing dirty while disk
  // still holds the earlier save's content. Chaining guarantees that when a save's
  // onSaved runs, its OWN snapshot (captured in buildSaveRequest) is the one the
  // lost-edit guard compares against, because no later save started in between.
  let saveChain: Promise<unknown> = Promise.resolve();
  // 頼まれてまだ終わっていない保存の数（書いている 1 本と、その後ろに並んでいるもの。B202 (c)）。
  let savesPending = 0;

  // `intent` is the caller's ASK, not the final destination:
  //   - 'saveAs' — an explicit 名前を付けて保存: ALWAYS writes through the Save-As dialog.
  //   - 'save'   — a plain 保存: "write to the current target, or 名前を付けて保存 if there
  //                is none". The save-vs-saveAs decision for this intent is re-evaluated at
  //                SERIALIZED EXECUTION time (below), NOT fixed at dispatch.
  const performSave = async (
    intent: 'save' | 'saveAs',
    origin: SaveOrigin,
    documentAtRequest: number,
  ): Promise<SaveOutcome> => {
    // B197: 要求された文書がまだ開いているかを確認する。待ち行列に並んでいる間や、後続のダイアログの
    // 応答を待っている間に別のファイルを開く・新規作成すると、そのまま進んだ場合に **確認していない新しい
    // ファイルへ新しい内容を書き込む**（ダイアログを出したまま B をドロップして開き、ダイアログの
    // ［このまま保存する］で B.gimoza を上書きしていた）。ダイアログを表示する前（差し替え前の文書の食い
    // 違いを確認しない）と、ダイアログの後（保存先と内容を決める直前）の 2 か所で確認する。
    const documentChanged = (): boolean => host.documentGeneration() !== documentAtRequest;
    // 開いたファイルの保存先の確定応答を先に待つ（B206。失敗ならホストが保存先を取り下げ、下の
    // needsSaveAs が名前を付けて保存へ切り替える）。
    await host.loadCommitSettled();
    if (documentChanged()) return { kind: SAVE_OUTCOME.DocumentChanged };
    // 内容がファイルと同じなら書き込まない（B210 (1)）。保存前の確認ダイアログより前に確認する（同じ
    // 内容を書き込んだ前回の保存で、すでに確認しているため）。
    if (intent === 'save' && host.adoptUnchangedContent?.() === true) {
      return { kind: SAVE_OUTCOME.Unchanged };
    }
    // 保存直前の整合検査（司令塔の決定 (3)）: アプリ自身が「開き直すと地物が失われるファイル」を
    // 書かないようにする。直列化された区間内の書き出し前に確認するため、待ち行列に並んでいる間に
    // 入った編集も含めて止められる。年をまたぐ食い違いはダイアログで確認する（待機する）ため、**
    // 保存先の決定と内容のコピーより前**に置く（下の 2 つの間に待機を挟まない ―― HIGH-1 の「同じ
    // 瞬間の生の状態を読む」を崩さない）。
    const gate = host.preSaveGate === undefined ? null : await host.preSaveGate(origin);
    if (gate?.kind === 'block') return { kind: SAVE_OUTCOME.WriteFailed, message: gate.message };
    if (gate?.kind === 'cancel') return { kind: SAVE_OUTCOME.Cancelled };
    // ダイアログの応答を待つ間に文書が差し替わっていたら、ここで中止する（下の 3 行と同じ
    // 同期区間内で確認する）。
    if (documentChanged()) return { kind: SAVE_OUTCOME.DocumentChanged };
    // HIGH-1 根治 — re-evaluate the DESTINATION at the moment this (possibly queued) save
    // actually runs. A plain 保存 that was dispatched while an earlier save was in flight is
    // queued behind it; between its dispatch and its turn a破壊的 context swap (新規 / load,
    // savePath=null) can land. Deciding save vs saveAs at DISPATCH would then run this queued
    // save as a plain `save`, atomic-writing the NEW project's manifest/assets to the OLD
    // file's currentPath in main — silent data-loss. Consulting host.needsSaveAs() HERE makes
    // such a queued save fall to 名前を付けて保存 (main asks for a fresh destination) instead, so
    // it can never overwrite the superseded file. An explicit 'saveAs' intent is unconditional.
    // （B197 のあと: 新規・読み込みによる差し替えは、上の文書の番号の比べで先にやめる。ここで取り直す
    // needsSaveAs が受け持つのは、同じ文書のまま保存先だけが外れた場合 ―― 読み込みの保存先の確定に
    // 失敗して取り下げた（contextWithoutSaveTarget）場合である。）
    //
    // needsSaveAs() and buildSaveRequest() BOTH read the LIVE store, synchronously and with no
    // intervening await, so the destination decision and the serialized snapshot always
    // describe the SAME live context (no split read). buildSaveRequest captures the snapshot
    // the lost-edit guard compares against; it MUST run inside the serialized section
    // (immediately before the awaited IPC call), so the snapshot reflects the state at THIS
    // save's actual start, not at dispatch time (otherwise a change made between dispatch and
    // turn would be missed).
    const useSaveAs = intent === 'saveAs' || host.needsSaveAs();
    // 自動保存は、保存先が決まっていなければ書き込まない（A4-a: 保存ダイアログを勝手に開かない）。
    // 実行開始時点では確認済みの保存先があっても、待ち行列で待つ間に保存先が解除されることがある
    // （開いたファイルの保存先の確定に失敗して取り下げた。B206 の GPT の審査）。
    if (useSaveAs && origin === 'auto') return { kind: SAVE_OUTCOME.Cancelled };
    const req = host.buildSaveRequest();
    const res: SaveResponse = useSaveAs ? await host.api.saveAs(req) : await host.api.save(req);
    if (res.ok) {
      host.onSaved(res.path, { origin, viaSaveAsDialog: useSaveAs, backupFailed: res.backupFailed === true });
      return { kind: SAVE_OUTCOME.Saved, path: res.path };
    }
    // cancelled is NOT a failure to notify about (受け入れ基準 2: 保存キャンセル時は
    // 元の操作を中止するだけ).
    if (res.reason === 'write-failed') {
      // A5: **`notify`（＝OS の警告ボックス）へは流さない**。同じ失敗が状態行にも表示されていたため
      // 二重に通知していた（設計書 §H.5「成功・失敗の唯一の常設の場所」に反する）。理由の文字列を
      // 結果に含めて返し、状態行へ表示するのは呼び出し側 1 か所に絞る。
      return { kind: SAVE_OUTCOME.WriteFailed, message: res.message };
    }
    return { kind: SAVE_OUTCOME.Cancelled };
  };

  const runSave = (intent: 'save' | 'saveAs', origin: SaveOrigin = 'manual'): Promise<SaveOutcome> => {
    // Append to the chain so saves run strictly one-at-a-time. A prior save's
    // failure/rejection must NOT poison the chain, so we swallow it (catch) before
    // queueing the next save; this save's own outcome is still returned faithfully.
    // 文書の番号は **頼まれた時点**で控える（列に並んでいる間の差し替えも見分けるため。B197）。
    const documentAtRequest = host.documentGeneration();
    savesPending += 1;
    const result = saveChain
      .then(() => performSave(intent, origin, documentAtRequest))
      // 保存処理中の例外（保存ダイアログの失敗、主プロセスへの要求が例外で返る、など）はここで
      // WriteFailed に変換する。例外のまま返すと手動保存・名前を付けて保存では失敗の通知を出さずに
      // 終わり、自動保存だけが捕捉する形になっていた。
      .catch((error: unknown): SaveOutcome => {
        // 例外の文は英語なので、画面へ出す文に入れない（FR-115）。
        host.logSaveException?.(error);
        return { kind: SAVE_OUTCOME.WriteFailed, message: OVERWRITE_STRINGS.failedUnknownReason };
      })
      .finally(() => {
        savesPending -= 1;
      });
    saveChain = result.catch(() => undefined);
    return result;
  };

  // 走っている保存が全部終わるまで待つ（B202 (b)）。待つ間に後ろへ並んだ保存も待つ。
  const settleSaves = async (): Promise<void> => {
    let tail: Promise<unknown>;
    do {
      tail = saveChain;
      await tail;
    } while (tail !== saveChain);
  };

  const loadVia = async (call: () => Promise<LoadResponse>): Promise<LoadTransport> =>
    loadTransportFrom(await call());

  return {
    guard: {
      isDirty: host.isDirty,
      promptUnsaved: host.promptUnsaved,
      // The guard's 保存 branch routes through the SAME save decision the menu uses
      // (過少共有しない: one save path) **and through the same 上書き確認** (A3): 未保存
      // 警告の「保存して続行」だけが確認を素通りしていたので、開く / 新規 / D&D / × /
      // Alt+F4 / OS シャットダウンの 6 経路が読み込み元を黙って上書きできていた。
      // save-vs-名前を付けて保存 の決定は直列化された実行時に performSave が行う（HIGH-1）。
      save: async () => saveSucceeded(await host.saveWithOverwriteConfirm()),
      settleSaves,
    },
    savePending: () => savesPending > 0,
    save: () => runSave('save'),
    saveAs: () => runSave('saveAs'),
    // FR-108 自動保存: 直列化も宛先の決定も lost-edit ガードも手動と同一（教訓 5.6）。
    // 違うのは「成功しても状態行の直前の結果を書き替えない」ことだけ。
    autoSave: () => runSave('save', 'auto'),
    load: () => loadVia(() => host.api.load()),
    loadDropped: (droppedPath: string) => loadVia(() => host.api.loadDropped(droppedPath)),
    // 増分 8D: 世代の一覧を取得する処理と、一覧の id を指定して開く処理。開いた結果は通常の読み
    // 込みと同じ変換（loadTransportFrom）を経て、同じ completeLoad へ合流する（教訓 5.6）。
    listBackups: () => host.api.listBackups(),
    openBackup: (id: string) => loadVia(() => host.api.openBackup(id)),
    // 増分 8D の手直し: 1 回の処理の終了をメインプロセスへ通知する（一覧の世代を間引きの対象に
    // 戻す）。完了は待たない。次の保存はこのあとに送られるため、メインプロセスは先にこれを受け
    // 取る。
    endBackupChoice: () => {
      void host.api.endBackupChoice().catch(() => undefined);
    },
    toProject,
    // 知らせ（B323・B324）は、開いた記録を反映した後で数える（file-commands.ts の completeLoad）。
    checkConsistency: (project: DomainProject, calendar: Calendar): ConsistencyReport =>
      checkRepairConsistency(project, calendar),
    calendar: host.calendar,
    promptRepair: host.promptRepair,
    reflectProject: host.reflectProject,
    notify: host.notify,
    ...(host.reportRepairOutcome === undefined ? {} : { reportRepairOutcome: host.reportRepairOutcome }),
    ...(host.reportOwnSeriesMoved === undefined ? {} : { reportOwnSeriesMoved: host.reportOwnSeriesMoved }),
    ...(host.reportUnsharedSeams === undefined ? {} : { reportUnsharedSeams: host.reportUnsharedSeams }),
    ...(host.reportBrokenTerritoryRings === undefined ? {} : { reportBrokenTerritoryRings: host.reportBrokenTerritoryRings }),
    ...(host.reportWorldCirclingRings === undefined ? {} : { reportWorldCirclingRings: host.reportWorldCirclingRings }),
    ...(host.reportLineZeroLengthEdges === undefined ? {} : { reportLineZeroLengthEdges: host.reportLineZeroLengthEdges }),
    ...(host.runAfterReflect === undefined ? {} : { runAfterReflect: host.runAfterReflect }),
  };
}

/** Derive the camera clamp range (FR-10) from the UI project settings (spec §E). */
export function cameraZoomRange(settings: UiProjectSettings): ZoomRangeValue {
  return zoomRangeOf(settings);
}
