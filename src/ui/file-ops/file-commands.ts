// UI layer (U39): the file-operation COMMAND handlers (FR-105) — thin handlers
// that compose the typed IPC (U15), the unsaved guard (FR-107), the load flow
// (FR-104/106), and the save context (教訓 5.36) into the operations the U20 menu /
// shortcuts / D&D register (spec §A / §実装方針 2).
//
// 教訓 5.6 適用: 読み込み / D&D / 新規 / 終了 are reduced to a small set of handlers
// that ALL pass through the SAME guard + flow; D&D is NOT a separate flow — it only
// differs in how it obtains the dropped path, then joins the common load path
// (注意点「同一フローへの収束」).
//
// DEPENDENCY-INJECTED (受け入れ基準 7 / 教訓 5.41): every external effect (the typed
// IPC, the dialog, the domain reflect, the consistency check) is a port, so the
// handlers are unit-testable without Electron and the App bridge binds the live
// ports. The handlers re-implement none of U15's I/O, U14's checks, or U17's clamp
// (単一の真実源, spec §やらないこと).

import type { Calendar } from '../../domain/time/calendar';
import { finishProcessSteps } from '../../domain/consistency/index';
import { stringTupleKey } from '../../domain/ids';
import {
  detectLineZeroLengthEdges,
  detectTerritoryRingNotices,
  detectUnsharedSeamInconsistencySteps,
  INCONSISTENCY,
  type ConsistencyReport,
  type DomainProject,
  type Inconsistency,
} from '../../domain/persistence/index';
import type { TimePoint } from '../../domain/time/time-point';
import type { BackupListing } from '../../shell/ipc/contract';

import { alignOpenedProject } from './align-opened-project';
import { UNSAVED_STRINGS } from './strings';
import {
  classifyLoad,
  LOAD_STEP,
  LOAD_TRANSPORT_REASON,
  loadRejectionNotice,
  type LoadStep,
  type LoadTransport,
} from './load-flow';
import { GUARD_PURPOSE, hasAnyDraft, runUnsavedGuard, type GuardPurpose, type UnsavedGuardPorts } from './unsaved-guard';
import {
  applyChosenRepairs,
  buildRepairRows,
  REPAIR_OUTCOME,
  triedRepairsFrom,
  type RepairChoices,
  type TriedRepair,
} from './repair-flow';
import { REPAIR_STRINGS, type RepairSummary } from './strings';

/**
 * 保存の結末（設計書 §H.5 / 増分 1 の手直し A5）。
 *
 * これまで保存の戻りは **真偽値ひとつ**だった。そのため「利用者がネイティブの保存
 * ダイアログを閉じた（＝何も起きていない）」と「ディスクに書けなかった（＝要対処）」が
 * 区別できず、前者にも状態行へ赤い「保存できませんでした」が出ていた（実機で確認）。
 * 結末を種別で返し、呼び出し側が色味と文言を選べるようにする。
 *
 * - `saved` … 書けた。`path` は実際に書いた先（名前を付けて保存では利用者が選んだ先）。
 * - `cancelled` … 利用者がやめた（上書き確認の「やめる」／ネイティブダイアログを閉じた）。
 * - `destination-changed` … 上書き確認の最中に保存先が変わったので中止した（A2）。
 * - `busy` … 別のファイル操作が進行中で落とした（確認ダイアログを二重に開かないため）。
 * - `document-changed` … 保存を頼んだあと、書く前に、開いている文書が別のものに差し替わった
 *   （開く・新規・ドラッグ＆ドロップ。B197）。頼まれたのは前の文書の保存なので、何も書かずにやめた。
 * - `write-failed` … 書き込みに失敗した。`message` は main が返した日本語の理由。
 */
export const SAVE_OUTCOME = {
  Saved: 'saved',
  Cancelled: 'cancelled',
  DestinationChanged: 'destination-changed',
  Busy: 'busy',
  DocumentChanged: 'document-changed',
  WriteFailed: 'write-failed',
  /** 書く中身が、保存先のファイルへ最後に書けた（開いた）中身と同じなので書かなかった（B210 (1)）。 */
  Unchanged: 'unchanged',
} as const;

export type SaveOutcome =
  | { readonly kind: typeof SAVE_OUTCOME.Saved; readonly path: string }
  | { readonly kind: typeof SAVE_OUTCOME.Cancelled }
  | { readonly kind: typeof SAVE_OUTCOME.DestinationChanged }
  | { readonly kind: typeof SAVE_OUTCOME.Busy }
  | { readonly kind: typeof SAVE_OUTCOME.DocumentChanged }
  | { readonly kind: typeof SAVE_OUTCOME.WriteFailed; readonly message: string }
  | { readonly kind: typeof SAVE_OUTCOME.Unchanged };

/**
 * 保存できたか（未保存ガードの「保存して続行」は成功したときだけ先へ進む）。書き込まなかった場合
 * （内容がファイルと同じ）も成功に含める ―― ファイルには現在の内容がすでに保存されている。
 */
export function saveSucceeded(outcome: SaveOutcome): boolean {
  return outcome.kind === SAVE_OUTCOME.Saved || outcome.kind === SAVE_OUTCOME.Unchanged;
}

/**
 * Ports the file commands depend on. Each maps 1:1 to a dependency unit's public
 * API (U15 typed IPC / U14 checks / domain reflect / U20 modals), fixed as a
 * contract so the App bridge wires the live ones and tests inject mocks (教訓 5.33).
 */
interface ReplacementSnapshot {
  readonly drawing: object | null;
  readonly drawingFields: object | null;
  readonly propertyDraft: object | null;
  readonly ledgerDraft: object | null;
  /** 設定の画面で変えて［保存］していない値（B447）。 */
  readonly settingsDraft?: object | null;
  /** 重なりの画面で止まっている、描いた形の無い変更（B456）。 */
  readonly pausedChange?: object | null;
  /** 確定の計算が終わっていない移動・頂点の削除（B490）。 */
  readonly calculatingEdit?: object | null;
  readonly nonce: number;
  readonly matchesCurrentContents: () => boolean;
}

export interface FileCommandPorts {
  readonly readReplacement?: () => ReplacementSnapshot;
  // -- unsaved guard (FR-107) ------------------------------------------------
  readonly guard: UnsavedGuardPorts;

  // -- U15 typed IPC (FR-105) — the ONLY path to file I/O (FR-02 sandbox) ----
  /** Save to the current path; resolves the OUTCOME (保存後 dirty 解消は caller). */
  readonly save: () => Promise<SaveOutcome>;
  /** 名前を付けて保存: main opens the dialog; resolves the OUTCOME. */
  readonly saveAs: () => Promise<SaveOutcome>;
  /**
   * 自動保存の 1 回分（FR-108）。**手動の保存と別のメソッドにしてある**のは、成功しても状態行の
   * 「直前の結果」を書き替えないためである（設計書 §H.5「自分から消えない」/教訓 5.12: 利用者が
   * 次の判断に使う文言を、利用者が起こしていない操作で上書きしない）。保存の直列化・宛先の決定・
   * lost-edit ガードは手動と同一の経路を通る（教訓 5.6）。
   */
  readonly autoSave: () => Promise<SaveOutcome>;
  /**
   * 要求されてまだ完了していない保存があるか（書き込み中か、待ち行列に並んでいる。B202 (c)）。その
   * 間は「最後に保存できた内容」が古いため、「変更はありません」の判定で保存を省略しない。
   */
  readonly savePending: () => boolean;
  /** Load (main opens the open dialog). Resolves the transport result. */
  readonly load: () => Promise<LoadTransport>;
  /** D&D load: hand the dropped path to main. Resolves the transport result. */
  readonly loadDropped: (droppedPath: string) => Promise<LoadTransport>;
  /**
   * 世代の一覧を取得する（増分 8D）。メインプロセスがパスを伏せて id だけを返す。どのファイルの
   * 世代を参照すればよいか決められなければ `basis: 'none'` を返す（増分 8D の手直し。「無い」とは
   * 扱わない）。
   */
  readonly listBackups: () => Promise<BackupListing>;
  /** 一覧の id で世代を開く（増分 8D）。保存先は確定しない。 */
  readonly openBackup: (id: string) => Promise<LoadTransport>;
  /**
   * 「バックアップから開く」の 1 回分の操作が終了したときに呼ぶ（増分 8D の手直し）。
   * メインプロセスは、一覧に表示していた世代を保存時の間引き対象から除外するのをやめる。
   * キャンセル・読み込み完了・失敗のいずれの場合でも呼ぶ。
   */
  readonly endBackupChoice: () => void;

  // -- U14 consistency check (FR-106) ----------------------------------------
  /** Deserialize the parsed manifest to a domain project (persistence-internal seam). */
  readonly toProject: (parse: Extract<LoadStep, { kind: 'reflect-direct' }>['parse']) => DomainProject;
  /**
   * Run U14's load-time consistency check over the project (FR-106). 知らせ（`notices`）は
   * 入れない（`checkRepairConsistency`）。知らせは、反映した記録で数える（`completeLoad`）。
   */
  readonly checkConsistency: (project: DomainProject, calendar: Calendar) => ConsistencyReport;
  readonly calendar: Calendar;

  // -- auto-repair UI (FR-106) — returns the user's choices, or null to abort -
  //
  // `isRetry` distinguishes the FIRST open from a RE-PRESENT after the chosen
  // repairs left the project inconsistent (REPAIR_OUTCOME.Unresolved). The
  // controller shows the『前回の修復では解消できなかった』banner only on a retry —
  // completeLoad stays pure (it merely passes the flag), so the seam lives entirely
  // in the port contract (BUG #2: the retry banner was unreachable from the live
  // flow because the controller had no way to tell first-open from retry-open).
  //
  // `project` は修復前の読み込んだプロジェクト（増分 8D の手直し）。修復ダイアログが対象の
  // 地物を **名前で** 呼ぶ（名前が無ければ「名前のない面（1500年に作成）」）ために渡す。
  //
  // `tried` は出直しの板にだけ渡す、1 回目に選んだ方法（解消しなかった行の既定に戻さない。B79）。
  readonly promptRepair: (
    report: ConsistencyReport,
    isRetry: boolean,
    project: DomainProject,
    tried?: readonly TriedRepair[],
  ) => Promise<RepairChoices | null>;

  // -- reflect + notify ------------------------------------------------------
  /**
   * Reflect a validated project into the domain (確定後のみ, 教訓 5.22). `info.repaired` は、修復
   * ダイアログで直してから反映したかどうかを表す（増分 8D の手直し: 世代から開いて修復した
   * 内容はどのファイルにも保存されていないため、未保存として扱う）。
   */
  readonly reflectProject: (project: DomainProject, path: string, info?: ReflectInfo) => void;
  /** Show a Japanese rejection / failure notice (FR-115). */
  readonly notify: (message: string) => void;
  /** 修復ダイアログを通して読み込んだら、反映後に結果を通知する。省略可（通知先を持たないテスト用ホスト用）。 */
  readonly reportRepairOutcome?: (summary: RepairSummary) => void;
  /**
   * 開くときに、上位領域の歴史の錨の中に書かれていた下位領域の記録を下位領域ごとの歴史の錨へ移したら、
   * 反映後に件数を通知する（B58）。修復の通知（破棄した件数・残した件数）があれば、その後ろへ続ける。
   * 省略可。
   */
  readonly reportOwnSeriesMoved?: (count: number) => void;
  /** 修復の対象ではない境界を、開けた記録で1回だけ知らせる（B324）。数えるのは反映の後（{@link runAfterReflect}）。 */
  readonly reportUnsharedSeams?: (count: number) => void;
  /** B323: 開いた記録の、傷のある領土リングの件数を知らせる。数えるのは反映の直後。 */
  readonly reportBrokenTerritoryRings?: (count: number) => void;
  /**
   * B660: 開いた記録のうち、普通の輪として記録されたまま世界を一周する領土リングを通知する。壊れた領土リングの
   * 件数には含めず、どの地物のどの年の形かを渡す。数えるのは反映の直後。
   */
  readonly reportWorldCirclingRings?: (rings: readonly WorldCirclingRingNotice[]) => void;
  /** B420: 開いた記録の、隣り合う頂点が同じ位置にある線情報の件数を通知する。数えるのは反映の直後。 */
  readonly reportLineZeroLengthEdges?: (count: number) => void;
  /**
   * 反映した記録を数える時間のかかる計算を、画面に表示した後で区切りながら進め、終わったら結果を渡す（B324）。
   * 反映の直後に呼ぶ。別のプロジェクトに切り替わったら（開く・新規作成）途中で止め、結果を渡さない。編集・元に
   * 戻すでは止めず、渡した計算（開いた時点の記録）を最後まで進める。省略すると、その場で最後まで進める（予約機能を
   * 持たないテスト用ホスト向け）。
   */
  readonly runAfterReflect?: <T extends object>(steps: Generator<void, T, void>, onFinished: (result: T) => void) => void;
}

/** 世界を一周する領土リングの通知 1 件（B660）。その輪を持つ地物の名前（空のこともある）と、その形の歴史の錨の年。 */
export interface WorldCirclingRingNotice {
  readonly featureName: string;
  readonly at: TimePoint;
}

/** 反映のときに添える事情（増分 8D の手直し）。 */
export interface ReflectInfo {
  /** 修復ダイアログで直してから反映したか。 */
  readonly repaired: boolean;
}

/** The save (with 名前を付けて保存 委譲) outcome. */
async function doSave(ports: FileCommandPorts, needsSaveAs: boolean): Promise<SaveOutcome> {
  return needsSaveAs ? ports.saveAs() : ports.save();
}

/**
 * The 保存 command (FR-105 / spec §A). When the save target is undetermined it
 * routes to 名前を付けて保存; otherwise it saves to the current path. Returns the
 * {@link SaveOutcome} so the caller updates dirty / path (the store update is the
 * bridge's job) **and can tell「やめた」from「書けなかった」** — 真偽値ひとつでは
 * 利用者がダイアログを閉じただけの中止まで「保存できませんでした」と赤く出ていた。
 */
export function saveCommand(ports: FileCommandPorts, needsSaveAs: boolean): Promise<SaveOutcome> {
  return doSave(ports, needsSaveAs);
}

/** The 名前を付けて保存 command (FR-105). */
export function saveAsCommand(ports: FileCommandPorts): Promise<SaveOutcome> {
  return ports.saveAs();
}

/**
 * The SHARED load completion: classify the transport, then reject / reflect /
 * repair (FR-104/106). BOTH the menu/shortcut load and the D&D load call this, so
 * there is exactly one post-load flow (教訓 5.6). The unsaved guard has ALREADY run
 * before the transport was obtained (a破壊的置換 needs the guard first, spec §B).
 */
async function completeLoad(ports: FileCommandPorts, transport: LoadTransport, authorized = (): boolean => true): Promise<void> {
  // Classify with no report first to short-circuit cancel / reject without a
  // consistency pass; for an Ok parse we compute the report and re-classify.
  const pre = classifyLoad(transport, undefined);
  if (pre.kind === LOAD_STEP.Cancelled) return;
  if (pre.kind === LOAD_STEP.Reject) {
    const file =
      transport.ok || transport.reason === LOAD_TRANSPORT_REASON.Cancelled ? undefined : transport.file;
    ports.notify(loadRejectionNotice(pre.reason, pre.message, file));
    return;
  }

  // Ok parse: deserialize, run U14, classify with the report.
  // **検査の前に、確かめずに揃える**（B58。計画 §2 の案 C）: 上位領域の歴史の錨の中に書かれた下位領域の記録を、
  // 下位領域ごとの歴史の錨へ移す。どの年の見え方も変えない形だけを当てる（捨てる記録が出る・持ち主の居ない
  // 歴史が変わる形は当てず、入力のまま進む。その形は検査が置き場の行を言うので、修復のダイアログで聞く）。
  // 揃えた中身はファイルと違うので、反映は修復したときと同じ扱い
  // （`repaired: true`。開いた直後は未保存の印を付けず、次の上書き保存で揃えた形を書く）。
  const { project, rewritten, moved } = alignOpenedProject(ports.toProject(pre.parse), ports.calendar);
  /**
   * 揃えた件数を通知する（反映後、修復の通知の後ろ）。揃えなかった形は、検査処理が置き場の行を修復ダイアログに
   * 表示して揃えるので、反映するデータにほかの地物の歴史の錨の中の記録は残らない。
   */
  const reportOwnSeries = (): void => {
    if (moved > 0) ports.reportOwnSeriesMoved?.(moved);
  };
  const report = ports.checkConsistency(project, ports.calendar);
  /**
   * データを変更しない通知（B323・B324・B420・B660）を、反映後のデータ `opened` で数えて表示する。反映の直後に、どの
   * 経路（そのまま開く・修復して開く・修復をやり直して開く）でもここ 1 か所を呼ぶ。選んだ修復によって件数が
   * 変わることがあるため、修復前の検査報告からは数えない。輪の傷はすぐ数えられるのでその場で表示する。
   * 共有頂点でつながっていない境界は時間がかかるため、画面に表示した後へ回す（開く処理を待たせない）。通知は状態行の
   * 末尾に追記するため、互いに上書きされない。
   */
  const reportNoticesOf = (opened: DomainProject): void => {
    if (ports.reportBrokenTerritoryRings !== undefined || ports.reportWorldCirclingRings !== undefined) {
      const rings = detectTerritoryRingNotices(opened.histories, ports.calendar);
      const broken = rings.filter((row) => row.kind === INCONSISTENCY.BrokenTerritoryRing).length;
      if (broken > 0) ports.reportBrokenTerritoryRings?.(broken);
      const circling = rings.flatMap((row): WorldCirclingRingNotice[] =>
        row.kind === INCONSISTENCY.WorldCirclingRing && row.atTime !== undefined
          ? [{ featureName: row.featureNames[0] ?? '', at: row.atTime }]
          : [],
      );
      if (circling.length > 0) ports.reportWorldCirclingRings?.(circling);
    }
    if (ports.reportLineZeroLengthEdges !== undefined) {
      const lines = detectLineZeroLengthEdges(opened.histories, ports.calendar).length;
      if (lines > 0) ports.reportLineZeroLengthEdges(lines);
    }
    const reportCount = ports.reportUnsharedSeams;
    if (reportCount === undefined) return;
    const steps = detectUnsharedSeamInconsistencySteps(opened.histories, ports.calendar);
    const finished = (rows: readonly Inconsistency[]): void => {
      if (rows.length > 0) reportCount(rows.length);
    };
    if (ports.runAfterReflect === undefined) finished(finishProcessSteps(steps));
    else ports.runAfterReflect(steps, finished);
  };
  const step = classifyLoad(transport, report);

  if (step.kind === LOAD_STEP.ReflectDirect) {
    if (!authorized()) return;
    // 空レポートは正当値 (教訓 5.18): reflect without a repair dialog.
    if (moved > 0 || rewritten) {
      ports.reflectProject(project, transport.ok ? transport.path : '', { repaired: true });
    } else {
      ports.reflectProject(project, transport.ok ? transport.path : '');
    }
    reportOwnSeries();
    reportNoticesOf(project);
    return;
  }
  if (step.kind !== LOAD_STEP.Repair) return; // unreachable for an Ok parse

  // Inconsistencies: drive the auto-repair UI (first open, isRetry=false). A null
  // choice == 修復せず中止 — the user's explicit abort, which keeps the current state
  // and is NOT a failure to notify about (受け入れ基準 3: 中止は静かに現状維持).
  const choices = await ports.promptRepair(step.report, false, project);
  if (choices === null) return;
  const rows = buildRepairRows(step.report, { project, calendar: ports.calendar });
  const applied = applyChosenRepairs(project, rows, choices, ports.calendar);
  // 教訓 5.22: reflect ONLY when the repaired project is fully consistent.
  if (applied.outcome === REPAIR_OUTCOME.Applied) {
    if (!authorized()) return;
    ports.reflectProject(applied.project, transport.ok ? transport.path : '', { repaired: true });
    reportOutcome(ports, applied.repairedRows, applied.discardedRecords, applied.kept);
    reportOwnSeries();
    reportNoticesOf(applied.project);
    return;
  }
  if (applied.outcome === REPAIR_OUTCOME.Unresolved) {
    // The chosen repairs did not resolve everything; re-present ONCE (isRetry=true,
    // so the controller shows the『前回は解消できなかった』banner — BUG #2).
    const tried = triedRepairsFrom(rows, choices);
    const retry = await ports.promptRepair(applied.remaining, true, applied.project, tried);
    // BUG #5: a cancelled retry must NOT silently drop the load. Unlike the first
    // 中止 (which keeps the untouched current state with no surprise), reaching the
    // retry means we already told the user their first repair failed; cancelling now
    // is a genuine "could not make it consistent" outcome, so surface it explicitly.
    if (retry === null) {
      ports.notify(REPAIR_STRINGS.abortedUnresolved);
      return;
    }
    const retryRows = buildRepairRows(applied.remaining, {
      project: applied.project,
      calendar: ports.calendar,
      tried,
    });
    const retried = applyChosenRepairs(
      applied.project,
      retryRows,
      retry,
      ports.calendar,
      applied.kept ?? [],
    );
    if (retried.outcome === REPAIR_OUTCOME.Applied) {
      if (!authorized()) return;
      ports.reflectProject(retried.project, transport.ok ? transport.path : '', { repaired: true });
      reportOutcome(
        ports,
        applied.repairedRows + retried.repairedRows,
        applied.discardedRecords + retried.discardedRecords,
        retried.kept,
      );
      reportOwnSeries();
      reportNoticesOf(retried.project);
      return;
    }
    // BUG #5: the SECOND attempt is ALSO Unresolved (or Incomplete, which cannot
    // occur — promptRepair returns complete choices or null). We do NOT loop forever
    // and we do NOT silently load inconsistent data: abort the load and tell the user
    // the file could not be made consistent (教訓 5.22 確定までドメインを破壊しない).
    ports.notify(REPAIR_STRINGS.abortedUnresolved);
  }
  // Incomplete cannot occur here (promptRepair returns complete choices or null).
}

/** B35: 下書きはまだ捨てない。確認した文書・下書きに限って、置き換え直前に承認を使える。 */
async function authorizeReplacement(
  ports: FileCommandPorts,
  purpose: GuardPurpose = GUARD_PURPOSE.Replacement,
): Promise<(() => boolean) | null> {
  const before = ports.readReplacement?.();
  const drawing = before?.drawing != null;
  const property = before?.propertyDraft != null;
  const ledger = before?.ledgerDraft != null;
  // 設定画面の値は終了時のみ確認対象に含める（B447）。ファイルの切り替え時は、アプリ全体設定と
  // 「保存とバックアップ」の値は残り、プロジェクト設定の値は破棄されたと通知する（B215）。
  const settings = purpose === GUARD_PURPOSE.Quit && before?.settingsDraft != null;
  const pausedChange = before?.pausedChange != null;
  const calculatingEdit = before?.calculatingEdit != null;
  const drafts = { drawing, property, ledger, settings, pausedChange, calculatingEdit };
  const hasDraft = hasAnyDraft(drafts);
  let staleNotified = false;
  const isCurrent = (): boolean => {
    const current = ports.readReplacement?.();
    if (
      current?.nonce === before?.nonce &&
      current?.drawing === before?.drawing &&
      current?.drawingFields === before?.drawingFields &&
      current?.pausedChange === before?.pausedChange &&
      // 計算は、読み込みが始まると中止される（EditProcessHost）。確認で破棄すると答えた計算が
      // 消えただけなら「変わった」と数えない。記録まで済んだ・重なりで止まった場合は、書類の中身と
      // pausedChange の照合によって中止される。
      (current?.calculatingEdit === before?.calculatingEdit ||
        (before?.calculatingEdit != null && current?.calculatingEdit === null)) &&
      current?.propertyDraft === before?.propertyDraft &&
      // 一覧の入力途中の内容は、OS のウィンドウがフォーカスを失うと消える（FeatureLedger の
      // onBlurAwayEdit）。確認に回答した入力途中の内容が消えただけなら「変わった」とは数えない。
      // 別の値や新しい入力途中の内容になっていれば、従来どおり中止する（Claude 2026-12-23 18:06
      // 止める指摘）。
      (current?.ledgerDraft === before?.ledgerDraft ||
        (before?.ledgerDraft != null && current?.ledgerDraft === null)) &&
      (purpose !== GUARD_PURPOSE.Quit || current?.settingsDraft === before?.settingsDraft) &&
      (before === undefined || !hasDraft || before.matchesCurrentContents())
    ) return true;
    if (!staleNotified) {
      staleNotified = true;
      ports.notify(
        purpose === GUARD_PURPOSE.Quit ? UNSAVED_STRINGS.staleQuit : UNSAVED_STRINGS.staleReplacement,
      );
    }
    return false;
  };
  if (!(await runUnsavedGuard(ports.guard, { ...drafts, purpose, isCurrent }))) return null;
  return isCurrent() ? isCurrent : null;
}

/** 読み込み（FR-105）: 確認のあとに選択・読み込み・修復を行う。 */
export async function openCommand(ports: FileCommandPorts): Promise<void> {
  const authorized = await authorizeReplacement(ports);
  if (authorized === null) return;
  const transport = await ports.load();
  await completeLoad(ports, transport, authorized);
}

/**
 * The D&D load command (FR-105 / spec §A): SAME guard + SAME completion as the
 * menu load, only the path source differs (教訓 5.6 同一フローへの収束).
 */
export async function dropLoadCommand(ports: FileCommandPorts, droppedPath: string): Promise<void> {
  const authorized = await authorizeReplacement(ports);
  if (authorized === null) return;
  const transport = await ports.loadDropped(droppedPath);
  await completeLoad(ports, transport, authorized);
}

/**
 * 「バックアップから開く」（増分 8D / 設計書 §E.1 の V14 の手順 (a)・§J.4 の #9）。
 *
 * 順序は設計書のとおり: 世代の一覧を出す → 行を選ぶ → **①未保存の確認**（「開く」と同じ
 * 器）→ **②`openBackup` で読む** → 修復が要れば修復 → reflect（**③取り消し履歴はプロジェクト
 * 参照が変わるので現行どおり捨てられる**）。**④保存先を確定させない**のは reflect の側
 * （保存文脈）と主プロセスの側の両方が受け持つ。
 *
 * B35: 描きかけがある場合だけ、未保存の確認を一覧より先にまとめて出す。
 * 一覧で「やめる」を選んだら何もしない。未保存の確認で「キャンセル」を選んでも何もしない
 * （一覧へは戻らない ―― もう一度メニューから選べば済む）。
 *
 * 増分 8D の手直し: 一覧に出している世代は、この 1 回が終わるまで主プロセスが **保存の間引き
 * から外す**（未保存の確認で「保存」を選ぶと、その保存がいま選んだ世代を消していた）。
 * どの出口でも最後に `endBackupChoice` を呼んで、間引きの対象に戻す。
 */
export async function openBackupCommand(
  ports: FileCommandPorts,
  choose: (listing: BackupListing) => Promise<string | null>,
): Promise<void> {
  try {
    // 一覧の入力途中の内容も先に確認する。世代一覧のパネルがフォーカスを取得すると、入力欄から
    // フォーカスが外れて入力途中の内容が消えるため（所有者の決まり 2026-12-20）。
    const snapshot = ports.readReplacement?.();
    const early = snapshot?.drawing != null || snapshot?.pausedChange != null || snapshot?.calculatingEdit != null || snapshot?.ledgerDraft != null;
    const beforeList = early ? await authorizeReplacement(ports) : undefined;
    if (beforeList === null) return;
    let listing: BackupListing;
    try {
      listing = await ports.listBackups();
    } catch {
      listing = { basis: 'none' };
    }
    const id = await choose(listing);
    if (id === null) return;
    const authorized = beforeList ?? await authorizeReplacement(ports);
    if (authorized === null || !authorized()) return;
    const transport = await ports.openBackup(id);
    await completeLoad(ports, transport, authorized);
  } finally {
    ports.endBackupChoice();
  }
}

/**
 * The 新規プロジェクト command (FR-03 / spec §D): guard first (a破壊的置換), then the
 * caller initialises the new save context as ONE unit (`buildNewProjectContext` +
 * the empty domain). This handler only enforces the guard ordering; the atomic
 * initialisation is performed by the bridge so the store swap is one transition.
 */
export async function newProjectCommand(
  ports: FileCommandPorts,
  initialise: () => void,
): Promise<void> {
  const authorized = await authorizeReplacement(ports);
  if (authorized !== null && authorized()) initialise();
}

/**
 * The app-quit guard (FR-107 / spec §B): the window-close request runs the SAME
 * guard; the quit proceeds ONLY when it returns true (教訓 5.41: the branch is a
 * pure-tested function, the actual quit is the bridge's effect). Returns whether
 * the caller may close the window.
 */
export async function quitGuard(ports: FileCommandPorts): Promise<boolean> {
  // 終了時も、入れ替えと同じ1つの確認で下書きを対象に含める。閉じる直前にもう一度同一性を確認する
  // （確認のあとに変わっていたら中止して通知する）。
  const authorized = await authorizeReplacement(ports, GUARD_PURPOSE.Quit);
  return authorized !== null && authorized();
}

/** 「そのまま残す」を選んだ不整合の数（同じ地物・同じ組が年ごとに何行あっても 1 つ）。 */
export function keptFeatureCount(kept: readonly Inconsistency[]): number {
  return new Set(
    kept.map((k) =>
      k.kind === 'shape-preservation'
        ? stringTupleKey([k.kind, String(k.featureIds[0])])
        : stringTupleKey(['overlap', ...[...k.featureIds].map(String).sort()]),
    ),
  ).size;
}

/**
 * 修復して読み込んだあとの通知。修復した件数・捨てた記録の件数・そのまま残した件数を1回で渡す
 * （状態行は上書き表示のため、分けると先の通知が消える）。どれも0なら通知しない。
 */
function reportOutcome(
  ports: FileCommandPorts,
  repaired: number,
  discarded: number,
  kept: readonly Inconsistency[] = [],
): void {
  if (repaired === 0 && discarded === 0 && kept.length === 0) return;
  ports.reportRepairOutcome?.({ repaired, discarded, kept: keptFeatureCount(kept) });
}
