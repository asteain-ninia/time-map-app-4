// ファイル操作の流れ（`file-commands.ts`）が使う {@link FileCommandPorts} を、実際の機能から
// 組み立てる。React を使わないので、単体テストで確かめられる。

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

/** React の側（`FileOpsController.tsx`）が用意する機能。 */
export interface FileOpsHost {
  /** ファイルの読み書きの口。 */
  readonly api: TimeMapApi;
  /** 今のプロジェクトから、保存する中身を作る。 */
  readonly buildSaveRequest: () => SaveRequest;
  /** 保存先がまだ無く、名前を付けて保存が要るか。 */
  readonly needsSaveAs: () => boolean;
  /**
   * 開いている文書の番号。開く・新規で文書が替わったときだけ進む。保存は、頼まれた時点の番号を
   * 控え、書く前に違っていれば中止する。
   */
  readonly documentGeneration: () => number;
  /**
   * 開いたファイルの保存先を、メインプロセスが確定するまで待つ。失敗すると保存先が
   * 取り下げられるので、保存はその後で保存先を決める。
   */
  readonly loadCommitSettled: () => Promise<void>;
  /**
   * 読み込みが終わるまで待つ（B1552）。読み込み中に頼まれた保存を、文書が替わるかどうかが
   * 決まる前に始めると、保存先を選ぶ画面を出している間に文書が替わり、前の文書を選んだ先へ
   * 書いてしまう。終わった後で文書の番号を見れば、替わった保存は中止できる。
   */
  readonly loadSettled?: () => Promise<void>;
  /**
   * 保存の直前の検査。
   *
   * - `proceed`: 書いてよい。
   * - `block`: 開き直すと地物が失われる形なので止める。`message` が理由。
   * - `cancel`: 年をまたぐ食い違いを見せ、利用者がやめた。
   *
   * 自動保存では聞かない。
   */
  readonly preSaveGate?: (origin: SaveOrigin) => Promise<PreSaveGateResult>;
  /**
   * 書く中身が今の保存先のファイルと同じなら、未保存の印を消して true を返す。上書き保存は、
   * 番が来たときに呼び、true なら書かない（{@link SAVE_OUTCOME.Unchanged}）。頼まれた時点では、
   * 書いている保存の結果がまだ分からない。
   *
   * 中身が同じでも、印が付いていることがある。消さないと、未保存の確認が同じことを聞き続ける。
   */
  readonly adoptUnchangedContent?: () => boolean;
  /**
   * 保存できたとき。保存先を更新し、未保存の印を消す。
   *
   * - `origin`: 利用者の保存（`'manual'`）か、自動保存（`'auto'`）か。自動保存では、
   *   状態行の「直前の結果」を書き替えない。
   * - `viaSaveAsDialog`: 保存先を選ぶ画面を通ったか。通っていれば、以後その保存先の上書きを
   *   確認しない。保存の前の `needsSaveAs` では決められない（保存先があっても、名前を付けて
   *   保存はできる）。
   * - `backupFailed`: 保存はできたが、世代を作れなかった。
   */
  readonly onSaved: (
    path: string,
    info: { readonly origin: SaveOrigin; readonly viaSaveAsDialog: boolean; readonly backupFailed: boolean },
  ) => void;
  /** 保存中の例外を、診断ログに残す。画面には例外の文を出さない。 */
  readonly logSaveException?: (error: unknown) => void;
  /** 未保存の変更があるか。 */
  readonly isDirty: () => boolean;
  /** 未保存の確認を出し、答えを返す。 */
  readonly promptUnsaved: UnsavedGuardPorts['promptUnsaved'];
  /**
   * 修復の画面を出し、選んだ直し方か null を返す。`isRetry` は、1 回目の修復で
   * 解消しなかったときに真。
   */
  readonly promptRepair: (
    report: ConsistencyReport,
    isRetry: boolean,
    project: DomainProject,
    tried?: readonly TriedRepair[],
  ) => Promise<RepairChoices | null>;
  /** 確かめたプロジェクトをストアへ入れ、保存先を決める。`info.repaired` は、修復したか。 */
  readonly reflectProject: (project: DomainProject, path: string, info?: ReflectInfo) => void;
  /** 断ったときや失敗したときの知らせ。 */
  readonly notify: (message: string) => void;
  /** 修復して読み込んだ結果（直した件数・捨てた件数・そのまま残した件数）を、反映の後で知らせる。 */
  readonly reportRepairOutcome?: (summary: RepairSummary) => void;
  /** 開くときに記録を移した件数を、反映の後で知らせる。 */
  readonly reportOwnSeriesMoved?: (count: number) => void;
  /** 開いた記録の共有頂点でつながっていない境界の件数。 */
  readonly reportUnsharedSeams?: (count: number) => void;
  /** 開いた記録の、傷のある領土リングの件数。 */
  readonly reportBrokenTerritoryRings?: (count: number) => void;
  /** 開いた記録のうち、通常の輪として記録されたまま世界を一周している領土リング（地物の名前と年）。 */
  readonly reportWorldCirclingRings?: FileCommandPorts['reportWorldCirclingRings'];
  /** 開いた記録の、隣り合う頂点が同じ位置にある線情報の件数。 */
  readonly reportLineZeroLengthEdges?: (count: number) => void;
  /** 時間のかかる計算を、画面に出した後で進める（{@link FileCommandPorts.runAfterReflect}）。 */
  readonly runAfterReflect?: FileCommandPorts['runAfterReflect'];
  /** 未保存の確認の「保存して続行」が使う保存。上書きの確認を通す。 */
  readonly saveWithOverwriteConfirm: () => Promise<SaveOutcome>;
  readonly calendar: Calendar;
}

/** 保存の実行元（自動保存は状態行の「直前の結果」を書き替えない）。 */
export type SaveOrigin = 'manual' | 'auto';

/** {@link FileOpsHost.preSaveGate} の答え。 */
export type PreSaveGateResult =
  | { readonly kind: 'proceed' }
  | { readonly kind: 'block'; readonly message: string }
  | { readonly kind: 'cancel' };

/** 読み込んだ中身から `DomainProject` を組み立てる。 */
function toProject(parse: Extract<LoadStep, { kind: 'reflect-direct' }>['parse']): DomainProject {
  // `parse.manifest` は検査済み。
  return manifestToProject(parse.manifest);
}

/** {@link FileOpsHost} から {@link FileCommandPorts} を組み立てる。 */
export function buildFileCommandPorts(host: FileOpsHost): FileCommandPorts {
  // 保存は 1 つずつ順番に行う。重なると、後の保存の控えが前の控えを上書きし、書けていない変更を
  // 保存済みとみなしてしまう。
  let saveChain: Promise<unknown> = Promise.resolve();
  // 頼まれて、まだ終わっていない保存の数（書いているものと、待っているもの）。
  let savesPending = 0;
  // 保存先を選ぶ画面を出している保存の数（B1555）。画面を出している間は長く待つので、
  // その間に頼まれた新規・開く・ドロップは、遅れて実行せずその場で断る。
  let saveDialogsPending = 0;
  // 頼まれた保存の通し番号と、キャンセルでまとめてやめる範囲（B1554）。保存を続けて押して
  // 並んだ保存は、前の保存の確認・画面でキャンセルしたら、同じ確認・画面をもう一度出さない。
  // キャンセルの後に改めて頼まれた保存は、通常どおり進む。
  let saveSeq = 0;
  let cancelledThroughSeq = 0;

  // `intent` は、頼まれた保存の種類。`'saveAs'` は必ず保存先を選ぶ画面を出す。`'save'` は今の
  // 保存先へ書き、無ければ画面を出す。どちらになるかは、順番が来たときに決める。
  const performSave = async (
    intent: 'save' | 'saveAs',
    origin: SaveOrigin,
    documentAtRequest: number,
    seq: number,
  ): Promise<SaveOutcome> => {
    // 前の保存のキャンセルより前に頼まれていた保存は、確認・画面をもう一度出さずにやめる（B1554）。
    if (origin === 'manual' && seq <= cancelledThroughSeq) return { kind: SAVE_OUTCOME.Cancelled };
    // 保存先を選ぶ画面を出す保存は、読み込みが終わるまで始めない（B1552）。画面を出している間に
    // 文書が替わると、前の文書を選んだ先へ書いてしまう。文書が替われば、下の番号の確認で中止する。
    // 保存先が決まっている保存は、今の文書をその保存先へ書くので、読み込み中でも進めてよい。
    if (origin === 'manual' && (intent === 'saveAs' || host.needsSaveAs())) await host.loadSettled?.();
    // 頼まれた文書がまだ開いているか。待っている間や、確認を出している間に別のファイルが開くと、
    // 確認していないファイルへ書いてしまう。確認を出す前と、保存先を決める直前の 2 か所で確認する。
    const documentChanged = (): boolean => host.documentGeneration() !== documentAtRequest;
    // 保存先の確定を待つ。失敗していれば保存先が取り下げられ、下の `needsSaveAs` が真になる。
    await host.loadCommitSettled();
    if (documentChanged()) return { kind: SAVE_OUTCOME.DocumentChanged };
    // 中身がファイルと同じなら書かない。保存前の確認より先に確認する（同じ中身を書いたときに、もう
    // 確認している）。
    if (intent === 'save' && host.adoptUnchangedContent?.() === true) {
      return { kind: SAVE_OUTCOME.Unchanged };
    }
    // 保存の直前の検査。待っている間に入った編集も含めて検査する。応答を待つことがあるので、
    // 保存先を決めて中身を写すより前に行う。
    const gate = host.preSaveGate === undefined ? null : await host.preSaveGate(origin);
    if (gate?.kind === 'block') return { kind: SAVE_OUTCOME.WriteFailed, message: gate.message };
    if (gate?.kind === 'cancel') return { kind: SAVE_OUTCOME.Cancelled };
    // 確認の間に文書が替わっていたら、やめる。
    if (documentChanged()) return { kind: SAVE_OUTCOME.DocumentChanged };
    // 保存先は、頼まれたときでなく、ここで決める。待っている間に保存先が取り下げられることがあり、
    // 頼まれたときの答えで書くと、前のファイルを上書きする。
    //
    // 保存先を決めてから中身を写すまで、間に `await` を挟まない。同じ時点の状態を読むため。
    const useSaveAs = intent === 'saveAs' || host.needsSaveAs();
    // 自動保存は、保存先が無ければ書かない。待っている間に取り下げられることがある。
    if (useSaveAs && origin === 'auto') return { kind: SAVE_OUTCOME.Cancelled };
    const req = host.buildSaveRequest();
    let res: SaveResponse;
    if (useSaveAs) {
      saveDialogsPending += 1;
      try {
        res = await host.api.saveAs(req);
      } finally {
        saveDialogsPending -= 1;
      }
    } else {
      res = await host.api.save(req);
    }
    if (res.ok) {
      host.onSaved(res.path, { origin, viaSaveAsDialog: useSaveAs, backupFailed: res.backupFailed === true });
      return { kind: SAVE_OUTCOME.Saved, path: res.path };
    }
    // 保存をやめたのは失敗ではないので、知らせない。
    if (res.reason === 'write-failed') {
      // 失敗の理由は、結果に入れて返す。状態行へ出すのは、呼び出し側の 1 か所だけ。
      return { kind: SAVE_OUTCOME.WriteFailed, message: res.message };
    }
    return { kind: SAVE_OUTCOME.Cancelled };
  };

  const runSave = (intent: 'save' | 'saveAs', origin: SaveOrigin = 'manual'): Promise<SaveOutcome> => {
    // 列の後ろに並べる。前の保存が失敗しても、次へ進める。文書の番号は、頼まれた時点で控える。
    const documentAtRequest = host.documentGeneration();
    savesPending += 1;
    saveSeq += 1;
    const seq = saveSeq;
    const result = saveChain
      .then(async () => {
        const outcome = await performSave(intent, origin, documentAtRequest, seq);
        // 手動の保存をキャンセルしたら、その時点で並んでいた保存もまとめてやめる（B1554）。
        // 自動保存の見送り（保存先が無い）では、並んだ手動の保存をやめない。
        // やめる範囲を広げるのは、実際に確認・画面を出してキャンセルされた保存だけ。
        // すでにやめる範囲に入っていて飛ばされた保存が広げると、キャンセルの後に
        // 改めて頼まれた保存まで消えてしまう。
        if (origin === 'manual' && outcome.kind === SAVE_OUTCOME.Cancelled && seq > cancelledThroughSeq) {
          cancelledThroughSeq = Math.max(cancelledThroughSeq, saveSeq);
        }
        return outcome;
      })
      // 保存中の例外を、ここで「書けなかった」に直す。例外のまま返すと、何も知らせずに終わる。
      .catch((error: unknown): SaveOutcome => {
        // 例外の文は英語なので、画面へ出す文に入れない。
        host.logSaveException?.(error);
        return { kind: SAVE_OUTCOME.WriteFailed, message: OVERWRITE_STRINGS.failedUnknownReason };
      })
      .finally(() => {
        savesPending -= 1;
      });
    saveChain = result.catch(() => undefined);
    return result;
  };

  // 書いている保存が全部終わるまで待つ。待つ間に並んだ保存も待つ。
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
      // 未保存の確認の「保存して続行」も、上書きの確認を通す。
      save: async () => saveSucceeded(await host.saveWithOverwriteConfirm()),
      settleSaves,
    },
    savePending: () => savesPending > 0,
    saveDialogPending: () => saveDialogsPending > 0,
    save: () => runSave('save'),
    saveAs: () => runSave('saveAs'),
    // 自動保存も同じ流れを通る。違うのは、成功しても状態行の「直前の結果」を書き替えないことだけ。
    autoSave: () => runSave('save', 'auto'),
    load: () => loadVia(() => host.api.load()),
    loadDropped: (droppedPath: string) => loadVia(() => host.api.loadDropped(droppedPath)),
    // 世代から開いたときも、普通の読み込みと同じ流れへ合流する。
    listBackups: () => host.api.listBackups(),
    openBackup: (id: string) => loadVia(() => host.api.openBackup(id)),
    // 世代の一覧を閉じたことを知らせる（一覧に出した世代も、また間引いてよくなる）。
    // 完了は待たない。次の保存は、必ずこの後に届く。
    endBackupChoice: () => {
      void host.api.endBackupChoice().catch(() => undefined);
    },
    toProject,
    // 知らせは、反映の後で数える（`file-commands.ts` の `completeLoad`）。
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

/** プロジェクトの設定から、地図の倍率の範囲を作る。 */
export function cameraZoomRange(settings: UiProjectSettings): ZoomRangeValue {
  return zoomRangeOf(settings);
}
