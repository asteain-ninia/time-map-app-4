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
import { alignPoleCorners } from '../../domain/editing/align-pole-corners';
import { withCanonicalWholeWorld } from '../../domain/editing/whole-world-outline';
import { stringTupleKey } from '../../domain/ids';
import {
  autoRepairOnLoad,
  detectTerritoryRingNotices,
  detectUnsharedSeamInconsistencySteps,
  INCONSISTENCY,
  type ConsistencyReport,
  type DomainProject,
  type Inconsistency,
} from '../../domain/persistence/index';
import type { TimePoint } from '../../domain/time/time-point';
import type { BackupListing } from '../../shell/ipc/contract';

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
import { REPAIR_STRINGS } from './strings';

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
 * 保存できたか（未保存ガードの「保存して続行」は成功したときだけ先へ進む）。書かなかった（中身が
 * ファイルと同じ）も成功に数える ―― ファイルはいまの中身を持っている。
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
   * 自動保存の 1 回ぶん（FR-108）。**手動の保存と別の口にしてある**のは、成功しても
   * 状態行の「直前の結果」を書き替えないためである（設計書 §H.5「自分から消えない」/
   * 教訓 5.12: 利用者が次の判断に使う文言を、利用者が起こしていない操作で上書きしない）。
   * 保存の直列化・宛先の決定・lost-edit ガードは手動と同一の経路を通る（教訓 5.6）。
   */
  readonly autoSave: () => Promise<SaveOutcome>;
  /**
   * 頼まれてまだ終わっていない保存があるか（書いている最中か、列に並んでいる。B202 (c)）。その間は
   * 「最後に書けた中身」が古いので、「変更はありません」の近道で保存を省かない。
   */
  readonly savePending: () => boolean;
  /** Load (main opens the open dialog). Resolves the transport result. */
  readonly load: () => Promise<LoadTransport>;
  /** D&D load: hand the dropped path to main. Resolves the transport result. */
  readonly loadDropped: (droppedPath: string) => Promise<LoadTransport>;
  /**
   * 世代の一覧（増分 8D）。主プロセスがパスを伏せて id だけを返す。どのファイルの世代を
   * 見ればよいか決められなければ `basis: 'none'`（増分 8D の手直し。「無い」とは言わない）。
   */
  readonly listBackups: () => Promise<BackupListing>;
  /** 一覧の id で世代を開く（増分 8D）。保存先は確定しない。 */
  readonly openBackup: (id: string) => Promise<LoadTransport>;
  /**
   * 「バックアップから開く」の 1 回が終わった（増分 8D の手直し）。主プロセスは一覧に出していた
   * 世代を保存の間引きから外すのをやめる。やめた・開き終えた・失敗した、のどれでも呼ぶ。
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
   * Reflect a validated project into the domain (確定後のみ, 教訓 5.22).
   * `info.repaired` は「修復ダイアログで直してから反映した」か（増分 8D の手直し: 世代から
   * 開いて修復した内容はどのファイルにも無いので、未保存として扱う）。
   */
  readonly reflectProject: (project: DomainProject, path: string, info?: ReflectInfo) => void;
  /** Show a Japanese rejection / failure notice (FR-115). */
  readonly notify: (message: string) => void;
  /**
   * 修復で捨てた記録があれば、反映のあとで件数を知らせる（増分 7 の手直し 2 回目。
   * 「中身のある記録を黙って捨てない」）。省略可（知らせる先を持たない試験の宿主）。
   */
  readonly reportRepairDiscards?: (count: number) => void;
  /**
   * 修復の板で「そのまま残す」を選んで、子を持つ末端のまま読み込んだ地物の数を知らせる
   * （2026-10-04、B39 の再検証 3-1）。記録は変えていないので、利用者が後で整えられるよう言う。
   */
  readonly reportRepairKept?: (count: number, discarded: number) => void;
  /**
   * 開くときに、上位領域の歴史の錨の中に書かれていた下位領域の記録を下位領域ごとの歴史の錨へ移したら、反映の
   * あとで件数を知らせる（B58）。修復の知らせ（捨てた・残した）があれば、その後ろへ続ける。省略可。
   */
  readonly reportOwnSeriesMoved?: (count: number) => void;
  /** 修復の対象ではない境界を、開けた記録で1回だけ知らせる（B324）。数えるのは反映の後（{@link runAfterReflect}）。 */
  readonly reportUnsharedSeams?: (count: number) => void;
  /** B323: 開いた記録の、傷のある領土リングの件数を知らせる。数えるのは反映の直後。 */
  readonly reportBrokenTerritoryRings?: (count: number) => void;
  /**
   * B660: 開いた記録の、普通の輪と記録されたまま世界を一周する領土リングを知らせる。壊れた領土リングの件数には入れず、どの地物の
   * どの年の形かを渡す。数えるのは反映の直後。
   */
  readonly reportWorldCirclingRings?: (rings: readonly WorldCirclingRingNotice[]) => void;
  /**
   * 反映した記録を数える時間のかかる計算を、画面に出した後で区切りながら進め、終わったら結果を渡す（B324）。
   * 反映の直後に呼ぶ。別のプロジェクトに替わったら（開く・新規作成）途中で止め、結果を渡さない。編集・元に戻すでは
   * 止めず、渡した計算（開いた時点の記録）を最後まで進める。省略すると、その場で最後まで進める（予約の口を持たない
   * 試験の宿主）。
   */
  readonly runAfterReflect?: <T extends object>(steps: Generator<void, T, void>, onFinished: (result: T) => void) => void;
}

/** 世界を一周する領土リングの知らせ 1 件（B660）。その輪を持つ地物の名前（空のこともある）と、その形の歴史の錨の年。 */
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
  const auto = autoRepairOnLoad(ports.toProject(pre.parse), ports.calendar);
  // 極に触れる輪郭は、極の点を両隣の頂点の経線の上に置いた形で記録する（技術方針 §6.27）。そろっていない輪は、ここで
  // 1 度だけそろえる。世界の全部を囲む外周の書き方（`whole-world-outline.ts`）も同じ。
  const outlined = withCanonicalWholeWorld(auto.project);
  const project = alignPoleCorners({ ...outlined, histories: [] }, outlined, ports.calendar);
  const rewritten = project !== auto.project;
  const moved = auto.createdCount + auto.mergedCount;
  /**
   * 揃えた件数を言う（反映のあと、修復の知らせの後ろ）。揃えなかった形は、検査が置き場の行を修復のダイアログに
   * 出して揃えるので、反映する中身にほかの地物の歴史の錨の中の記録は残らない。
   */
  const reportOwnSeries = (): void => {
    if (moved > 0) ports.reportOwnSeriesMoved?.(moved);
  };
  const report = ports.checkConsistency(project, ports.calendar);
  /**
   * 記録を変えない知らせ（B323・B324・B660）を、反映した記録 `opened` で数えて言う。反映の直後に、どの経路（そのまま
   * 開く・修復して開く・修復をやり直して開く）もここ 1 か所を呼ぶ。選んだ修復で件数が変わることがあるので、修復の前の
   * 検査の報告からは数えない。輪の傷はすぐ数えられるので、その場で言う。共有頂点でつながっていない境は時間がかかるので、
   * 画面に出した後へ回す（開くのを待たせない）。知らせは状態行の後ろへ続けるので、互いを消さない。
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
    reportOutcome(ports, applied.discardedRecords, applied.kept);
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
      reportOutcome(ports, applied.discardedRecords + retried.discardedRecords, retried.kept);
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
  // 設定の画面の値は終了のときだけ数える（B447）。書類の入れ替えでは、アプリ全体設定と
  // 「保存とバックアップ」の値は残り、プロジェクト設定の値は捨てたと知らせる（B215）。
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
      // 計算は、読み込みが始まると取りやめになる（EditProcessHost）。確認で捨てると答えた
      // 計算が消えただけなら「変わった」と数えない。記録まで済んだ・重なりで止まった場合は、
      // 書類の中身と pausedChange の照合が中止する。
      (current?.calculatingEdit === before?.calculatingEdit ||
        (before?.calculatingEdit != null && current?.calculatingEdit === null)) &&
      current?.propertyDraft === before?.propertyDraft &&
      // 一覧の打ちかけは、OS の窓で焦点を失うと消える（FeatureLedger の
      // onBlurAwayEdit）。確認で答えた打ちかけが消えただけなら「変わった」と
      // 数えない。別の値・新しい打ちかけは今までどおり中止する
      // （Claude 2026-12-23 18:06 止める指摘）。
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
    // 一覧の打ちかけも先に聞く。世代の一覧の板が焦点を取ると、入力欄の
    // 焦点外れで打ちかけが消えるため（所有者の決まり 2026-12-20）。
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
  // B35 の残り: 終了も入れ替えと同じ 1 枚の確認で下書きを数える。閉じる直前に
  // 同一性をもう一度見る（確認のあとに変わっていたら中止して知らせる）。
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
 * 修復して読み込んだあとの知らせ。「そのまま残した」ものがあれば、捨てた記録の件数も一緒に
 * 1 文で言う（状態行は置き換えなので、2 回に分けると先の知らせが消える）。
 */
function reportOutcome(
  ports: FileCommandPorts,
  discarded: number,
  kept: readonly Inconsistency[] | undefined,
): void {
  if (kept !== undefined && kept.length > 0 && ports.reportRepairKept !== undefined) {
    ports.reportRepairKept(keptFeatureCount(kept), discarded);
    return;
  }
  if (discarded > 0) ports.reportRepairDiscards?.(discarded);
}
