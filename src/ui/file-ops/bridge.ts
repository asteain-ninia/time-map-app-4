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
import { OVERWRITE_STRINGS } from './strings';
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
   * いま開いている文書の番号（B197）。開く・新規・ドラッグ＆ドロップ・世代から開く、で文書が
   * 差し替わったときだけ進む（保存では進まない）。保存は頼まれた時点の番号を控え、書く前に
   * 番号が違えば何も書かずにやめる ―― 頼まれたのは前の文書の保存であって、いまの文書の保存ではない。
   */
  readonly documentGeneration: () => number;
  /**
   * 読み込みの保存先の確定（主プロセスへの commitLoadedPath）の返事が落ち着くまで待つ（B206）。確定に
   * 失敗すると宿主は保存先を取り下げるので、保存はそのあとで行き先を決める。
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
   * 書く中身が、いまの保存先へ最後に書けた（開いた）中身と同じなら、いまの中身を保存済みの基準にして
   * （未保存の印を下ろして）真を返す（B210 (1)）。上書き保存（`'save'`）は、列で自分の番が来たときに
   * これを呼び、真なら書かずに {@link SAVE_OUTCOME.Unchanged} を返す。書いている間に押した Ctrl+S は、
   * 頼んだ時点では前の書き込みの結果が分からないので列に並ぶ。番が来た時点なら前の書き込みは終わって
   * いて、成功していればこの比べの相手が書けた中身に替わっている。
   * 印を下ろすのは、中身が同じでも印が立っていることがあるから（作業のまとまりを作って解いた）。
   * 下ろさないと、未保存の確認の［保存して続行］が同じ確認を出し続ける（GPT の審査）。
   * 省略可（比べを持たない試験の宿主は、いつも書く）。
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
  /** 保存の途中の例外を、診断ログに書く。画面には例外の文を出さないので、元の文はここにだけ残る。 */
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
   * 修復で捨てた記録があれば、反映のあとで件数を知らせる（増分 7 の手直し 2 回目。「中身のある記録を
   * 黙って捨てない」）。**ここで型に載せて `buildFileCommandPorts` で写す** ―― 本体（増分 7）では
   * 宿主（`FileOpsController`）にだけあって、この型と写しに無かったので、知らせが一度も出ていなかった
   * （統合ブランチの継ぎ目の検証 2-1）。省略可（知らせる先を持たない試験の宿主）。
   */
  readonly reportRepairDiscards?: (count: number) => void;
  /** 「そのまま残す」で読み込んだ地物の数を、反映のあとで知らせる（2026-10-04）。省略可。 */
  readonly reportRepairKept?: (count: number, discarded: number) => void;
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
   * 未保存警告の「保存して続行」から呼ばれる保存（A3）。**上書き確認を通す**ので
   * `save` とは別の口にしてある: これまでこの枝だけが確認を素通りして、読み込み元の
   * ファイルを黙って上書きしていた（開く / 新規 / D&D / × / Alt+F4 / OS シャットダウンの
   * 6 経路すべてがこの枝を通る）。確認ダイアログとセッションの「確認済み」集合を持って
   * いるのはコントローラなので、ここでは口だけを定義して実体を注入してもらう。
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
    // B197: 頼まれた文書がまだ開いているか。列に並んでいる間や、下の板の答えを待っている間に
    // 別のファイルを開く・新規にすると、そのまま進めば **確認していない新しいファイルへ新しい中身を書く**
    // （板を出したまま B を落として開き、板の［このまま保存する］で B.gimoza を上書きしていた）。
    // 板を出す前（前の文書の食い違いを聞かない）と、板のあと（行き先と中身を決める直前）の 2 か所で見る。
    const documentChanged = (): boolean => host.documentGeneration() !== documentAtRequest;
    // 開いたファイルの保存先の確定の返事を先に待つ（B206。失敗なら宿主が保存先を取り下げ、下の
    // needsSaveAs が名前を付けて保存へ落とす）。
    await host.loadCommitSettled();
    if (documentChanged()) return { kind: SAVE_OUTCOME.DocumentChanged };
    // 中身がファイルと同じなら書かない（B210 (1)）。保存の前の確認の板より前に見る（同じ中身を書いた
    // 前の保存が、もう聞いている）。
    if (intent === 'save' && host.adoptUnchangedContent?.() === true) {
      return { kind: SAVE_OUTCOME.Unchanged };
    }
    // 保存の直前の整合検査（司令塔の決定 (3)）: アプリ自身が「開き直すと地物が失われる
    // ファイル」を書かないようにする。直列化された区間の中、書き出しの前に見るので、
    // 待ち行列に並んでいる間に入った編集も見たうえで止められる。年をまたぐ食い違いは
    // 板で聞く（待つ）ので、**行き先の決定と中身の写しより前**に置く（下の 2 つの間に
    // 待ちを挟まない ―― HIGH-1 の「同じ瞬間の生の状態を読む」を崩さない）。
    const gate = host.preSaveGate === undefined ? null : await host.preSaveGate(origin);
    if (gate?.kind === 'block') return { kind: SAVE_OUTCOME.WriteFailed, message: gate.message };
    if (gate?.kind === 'cancel') return { kind: SAVE_OUTCOME.Cancelled };
    // 板の答えを待つ間に文書が差し替わっていたら、ここでやめる（下の 3 行と同じ同期の区間で見る）。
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
    // 自動保存は、行き先が決まっていなければ書かない（A4-a: 保存の画面を勝手に開かない）。ティックの
    // 時点では確認済みの保存先があっても、列で待つ間に保存先が外れることがある（開いたファイルの
    // 保存先の確定に失敗して取り下げた。B206 の GPT の審査）。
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
      // A5: **`notify`（＝OS の警告ボックス）へは流さない**。同じ失敗が状態行にも出て
      // いたので二重に知らせていた（設計書 §H.5「成功・失敗の唯一の常設の場所」に反する）。
      // 理由の文字列を結末に載せて返し、状態行へ出すのは呼び出し側 1 か所に絞る。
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
      // 保存の途中の例外（保存先の窓の失敗、主プロセスへの頼みが例外で返る、など）は
      // ここで WriteFailed に変える。例外のまま返すと手動保存・名前を付けて保存は
      // 失敗の知らせを出さずに終わり、自動保存だけが受け止める形になっていた。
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
    // 増分 8D: 世代の一覧と、一覧の id で開く口。開いた結果は普通の読み込みと同じ
    // 変換（loadTransportFrom）を通り、同じ completeLoad へ合流する（教訓 5.6）。
    listBackups: () => host.api.listBackups(),
    openBackup: (id: string) => loadVia(() => host.api.openBackup(id)),
    // 増分 8D の手直し: 1 回の終わりを主プロセスへ（一覧の世代を間引きの対象に戻す）。
    // 待たない ―― 次の保存はこのあとに送られるので、主プロセスは先にこれを受け取る。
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
    ...(host.reportRepairDiscards === undefined
      ? {}
      : { reportRepairDiscards: host.reportRepairDiscards }),
    ...(host.reportRepairKept === undefined ? {} : { reportRepairKept: host.reportRepairKept }),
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
