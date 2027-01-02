// ファイルメニュー・ショートカット・ドラッグ＆ドロップのコマンドの中身。
// 未保存の確認・読み込み・修復・保存を組み合わせる。
//
// ドラッグ＆ドロップも、ファイルの選び方が違うだけで、同じ流れを通る。外への働きかけは全部
// {@link FileCommandPorts} を通すので、単体テストで確かめられる。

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
 * 保存の結果。やめたのと、書けなかったのを、状態行で出し分ける。
 *
 * - `saved`: 書けた。`path` は実際に書いた先。
 * - `cancelled`: 利用者がやめた。
 * - `destination-changed`: 上書きの確認の間に保存先が変わったので、やめた。
 * - `busy`: 別のファイル操作が進んでいるので、やめた。
 * - `document-changed`: 頼まれた後に、別の文書へ替わったので、書かずにやめた。
 * - `write-failed`: 書けなかった。`message` はメインプロセスが返した理由。
 */
export const SAVE_OUTCOME = {
  Saved: 'saved',
  Cancelled: 'cancelled',
  DestinationChanged: 'destination-changed',
  Busy: 'busy',
  DocumentChanged: 'document-changed',
  WriteFailed: 'write-failed',
  /** 書く中身がファイルと同じなので、書かなかった。 */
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

/** 保存できたか。中身が同じで書かなかったときも真（ファイルには今の中身がある）。 */
export function saveSucceeded(outcome: SaveOutcome): boolean {
  return outcome.kind === SAVE_OUTCOME.Saved || outcome.kind === SAVE_OUTCOME.Unchanged;
}

interface ReplacementSnapshot {
  readonly drawing: object | null;
  readonly drawingFields: object | null;
  readonly propertyDraft: object | null;
  readonly ledgerDraft: object | null;
  /** 設定の画面で変えて［保存］していない値。 */
  readonly settingsDraft?: object | null;
  /** 重なりの画面で止まっている、描いた形の無い変更。 */
  readonly pausedChange?: object | null;
  /** 確定の計算が終わっていない移動・頂点の削除。 */
  readonly calculatingEdit?: object | null;
  readonly nonce: number;
  readonly matchesCurrentContents: () => boolean;
}

export interface FileCommandPorts {
  readonly readReplacement?: () => ReplacementSnapshot;
  readonly guard: UnsavedGuardPorts;

  /** 順番が来たときの保存先へ保存する。無ければ選ぶ。 */
  readonly save: () => Promise<SaveOutcome>;
  /** 名前を付けて保存する。保存先を選ぶ画面は、メインプロセスが出す。 */
  readonly saveAs: () => Promise<SaveOutcome>;
  /** 自動保存。成功しても、状態行の「直前の結果」を書き替えない。ほかは手動の保存と同じ。 */
  readonly autoSave: () => Promise<SaveOutcome>;
  /**
   * まだ終わっていない保存があるか（書いているものと、待っているもの）。その間は、比べる中身が
   * 古いので、「変更はありません」と判定して省略しない。
   */
  readonly savePending: () => boolean;
  /**
   * 保存先を選ぶ画面を出している保存があるか（B1555）。画面を出している間は長く待つので、
   * その間に頼まれた新規・開く・ドロップは、保存の後に遅れて実行せずその場で断る。
   * 書いているだけの保存では、新規・開くは今までどおり終わるのを待つ。
   */
  readonly saveDialogPending?: () => boolean;
  /** 開くファイルを選ばせて読み込む。 */
  readonly load: () => Promise<LoadTransport>;
  /** 落とされたファイルを読み込む。 */
  readonly loadDropped: (droppedPath: string) => Promise<LoadTransport>;
  /**
   * 世代の一覧。パスは渡さず id だけを返す。どのファイルの世代を見ればよいか分からなければ
   * `basis: 'none'`。
   */
  readonly listBackups: () => Promise<BackupListing>;
  /** 一覧の id で世代を開く。保存先は確定しない。 */
  readonly openBackup: (id: string) => Promise<LoadTransport>;
  /**
   * 「バックアップから開く」が終わったとき（やめた・開いた・失敗のどれでも）に呼ぶ。一覧に出した
   * 世代は、これを呼ぶまで間引かれない。
   */
  readonly endBackupChoice: () => void;

  /** 読み込んだ中身から `DomainProject` を組み立てる。 */
  readonly toProject: (parse: Extract<LoadStep, { kind: 'reflect-direct' }>['parse']) => DomainProject;
  /**
   * 読み込み時の整合性チェック。通知（`notices`）は入れない。通知は、反映した記録で数える
   * （{@link completeLoad}）。
   */
  readonly checkConsistency: (project: DomainProject, calendar: Calendar) => ConsistencyReport;
  readonly calendar: Calendar;

  // 修復の画面を出し、選んだ直し方か null（中止）を返す。
  //
  // - `isRetry`: 1 回目の修復で解消しなかったので、もう一度出すとき。
  // - `project`: 修復の前のプロジェクト。地物を名前で呼ぶために使う。
  // - `tried`: 1 回目に選んだ方法。もう一度出すときだけ渡す。
  readonly promptRepair: (
    report: ConsistencyReport,
    isRetry: boolean,
    project: DomainProject,
    tried?: readonly TriedRepair[],
  ) => Promise<RepairChoices | null>;

  /**
   * 確かめたプロジェクトを反映する。`info.repaired` は、修復したか。世代から開いて修復した
   * 中身は、どのファイルにも無いので、未保存として扱う。
   */
  readonly reflectProject: (project: DomainProject, path: string, info?: ReflectInfo) => void;
  /** 断ったときや失敗したときの知らせ。 */
  readonly notify: (message: string) => void;
  /** 修復して読み込んだ結果を、反映の後で知らせる。 */
  readonly reportRepairOutcome?: (summary: RepairSummary) => void;
  /** 開くときに記録を移した件数を、反映の後で知らせる。修復の知らせがあれば、その後ろに続ける。 */
  readonly reportOwnSeriesMoved?: (count: number) => void;
  /**
   * 共有頂点でつながっていない境の件数を、1 回だけ知らせる。数えるのは反映の
   * 後（{@link runAfterReflect}）。
   */
  readonly reportUnsharedSeams?: (count: number) => void;
  /** 開いた記録の、壊れた領土リングの件数を通知する。数えるのは反映の直後。 */
  readonly reportBrokenTerritoryRings?: (count: number) => void;
  /**
   * 普通の輪として記録されたまま世界を一周する輪を知らせる。壊れた輪の件数には含めない。
   * 数えるのは反映の直後。
   */
  readonly reportWorldCirclingRings?: (rings: readonly WorldCirclingRingNotice[]) => void;
  /** 開いた記録の、隣り合う頂点が同じ位置にある線情報の件数を通知する。数えるのは反映の直後。 */
  readonly reportLineZeroLengthEdges?: (count: number) => void;
  /**
   * 時間のかかる計算を、画面に反映した後で分割して進め、完了したら結果を渡す。別のプロジェクトに
   * 切り替わった場合は途中で中断し、結果を渡さない。編集や取り消しでは中断せず、開いた時点の記録を
   * 最後まで数える。省略した場合は、その場で最後まで進める（単体テスト用）。
   */
  readonly runAfterReflect?: <T extends object>(steps: Generator<void, T, void>, onFinished: (result: T) => void) => void;
}

/** 世界を一周する輪の知らせ 1 件。地物の名前（空のこともある）と、錨の年。 */
export interface WorldCirclingRingNotice {
  readonly featureName: string;
  readonly at: TimePoint;
}

/** 反映のときに添える事情。 */
export interface ReflectInfo {
  /** 修復ダイアログで直してから反映したか。 */
  readonly repaired: boolean;
}

/** 待っている間に保存先が決まることがあるため、ここでは選ばない。 */
export function saveCommand(ports: FileCommandPorts): Promise<SaveOutcome> {
  return ports.save();
}

/** 名前を付けて保存する。 */
export function saveAsCommand(ports: FileCommandPorts): Promise<SaveOutcome> {
  return ports.saveAs();
}

/**
 * 読み込みの後半。断る・反映する・修復する、のどれかへ進む。メニューとドラッグ＆ドロップの
 * 両方がここを通る。未保存の確認は、読み込む前に済んでいる。
 */
async function completeLoad(ports: FileCommandPorts, transport: LoadTransport, authorized = (): boolean => true): Promise<void> {
  // やめた・断るものは、検査をせずに先に終わらせる。
  const pre = classifyLoad(transport, undefined);
  if (pre.kind === LOAD_STEP.Cancelled) return;
  if (pre.kind === LOAD_STEP.Reject) {
    const file =
      transport.ok || transport.reason === LOAD_TRANSPORT_REASON.Cancelled ? undefined : transport.file;
    ports.notify(loadRejectionNotice(pre.reason, pre.message, file));
    return;
  }

  // 検査の前に、利用者に聞かずにそろえる。上位領域の錨の中にある下位領域の記録を、下位領域自身の
  // 歴史へ移す。どの年の見え方も変えないものだけを移し、残りは検査が見つけて、修復の画面で聞く。
  //
  // そろえた中身はファイルと違うので、修復したときと同じに扱う（`repaired: true`）。
  const { project, rewritten, moved } = alignOpenedProject(ports.toProject(pre.parse), ports.calendar);
  /** そろえた件数を、反映の後で知らせる。 */
  const reportOwnSeries = (): void => {
    if (moved > 0) ports.reportOwnSeriesMoved?.(moved);
  };
  const report = ports.checkConsistency(project, ports.calendar);
  /**
   * 反映した記録 `opened` で数えて知らせる。どの経路でも、反映の直後にここを通る。選んだ修復で
   * 件数が変わるので、修復の前の報告からは数えない。輪の傷はその場で、共有頂点でつながっていない
   * 境は時間がかかるので画面に出した後で数える。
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
    // 不整合が無ければ、修復の画面を出さずに反映する。
    if (moved > 0 || rewritten) {
      ports.reflectProject(project, transport.ok ? transport.path : '', { repaired: true });
    } else {
      ports.reflectProject(project, transport.ok ? transport.path : '');
    }
    reportOwnSeries();
    reportNoticesOf(project);
    return;
  }
  if (step.kind !== LOAD_STEP.Repair) return; // ここには来ない。

  // 不整合があれば、修復の画面を出す。中止したら、何も変えず、知らせも出さない。
  const choices = await ports.promptRepair(step.report, false, project);
  if (choices === null) return;
  const rows = buildRepairRows(step.report, { project, calendar: ports.calendar });
  const applied = applyChosenRepairs(project, rows, choices, ports.calendar);
  // 全部直ったときだけ反映する。
  if (applied.outcome === REPAIR_OUTCOME.Applied) {
    if (!authorized()) return;
    ports.reflectProject(applied.project, transport.ok ? transport.path : '', { repaired: true });
    reportOutcome(ports, applied.repairedRows, applied.discardedRecords, applied.kept);
    reportOwnSeries();
    reportNoticesOf(applied.project);
    return;
  }
  if (applied.outcome === REPAIR_OUTCOME.Unresolved) {
    // 直りきらなければ、1 回だけもう一度出す。
    const tried = triedRepairsFrom(rows, choices);
    const retry = await ports.promptRepair(applied.remaining, true, applied.project, tried);
    // もう一度出した画面で中止したら、直せなかったことを知らせる。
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
    // 2 回目でも直りきらなければ、読み込みをやめて知らせる。不整合のまま開くことはしない。
    ports.notify(REPAIR_STRINGS.abortedUnresolved);
  }
  // 直し方が足りないまま、ここへ来ることは無い。
}

/** 下書きはまだ捨てない。確認した文書・下書きに限って、置き換え直前に承認を使える。 */
async function authorizeReplacement(
  ports: FileCommandPorts,
  purpose: GuardPurpose = GUARD_PURPOSE.Replacement,
): Promise<(() => boolean) | null> {
  const before = ports.readReplacement?.();
  const drawing = before?.drawing != null;
  const property = before?.propertyDraft != null;
  const ledger = before?.ledgerDraft != null;
  // 設定画面で変更した値は、終了するときだけ確認対象に含める。ファイルを切り替えるときは、アプリ
  // 全体の設定はそのまま残る。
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
      // 計算は、読み込みが始まると中止される。破棄すると答えた計算が消えただけなら、
      // 「変わった」とは数えない。確定まで済んだか、重なりで止まったときは、文書の中身と
      // `pausedChange` の比較で分かる。
      (current?.calculatingEdit === before?.calculatingEdit ||
        (before?.calculatingEdit != null && current?.calculatingEdit === null)) &&
      current?.propertyDraft === before?.propertyDraft &&
      // 一覧で入力中の内容は、ウィンドウがフォーカスを失うと消える。消えただけなら「変わった」とは
      // 数えない。別の値になっていれば中止する。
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

/** 読み込み。確認のあとに選択・読み込み・修復を行う。 */
export async function openCommand(ports: FileCommandPorts): Promise<void> {
  const authorized = await authorizeReplacement(ports);
  if (authorized === null) return;
  const transport = await ports.load();
  await completeLoad(ports, transport, authorized);
}

/** 落とされたファイルを開く。ファイルの選び方が違うだけで、メニューの「開く」と同じ流れを通る。 */
export async function dropLoadCommand(ports: FileCommandPorts, droppedPath: string): Promise<void> {
  const authorized = await authorizeReplacement(ports);
  if (authorized === null) return;
  const transport = await ports.loadDropped(droppedPath);
  await completeLoad(ports, transport, authorized);
}

/**
 * 「バックアップから開く」。世代の一覧 → 選ぶ → 未保存の確認 → 読み込み → 修復 → 反映、
 * の順に進む。保存先は確定しない。
 *
 * 描きかけなど、確定していない入力があれば、一覧より先に確認する。どこかでやめたら、何もしない。
 *
 * 一覧に出した世代は、終わるまで間引かれない。未保存の確認で保存すると、選んだ世代が
 * 消えることがあるため。どの終わり方でも、最後に `endBackupChoice` を呼ぶ。
 */
export async function openBackupCommand(
  ports: FileCommandPorts,
  choose: (listing: BackupListing) => Promise<string | null>,
): Promise<void> {
  try {
    // 一覧で入力中の内容も、先に確認する。世代の一覧がフォーカスを取ると、入力中の内容が消える。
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

/** 新規。未保存の確認だけを行い、空のプロジェクトへの差し替えは呼び出し側が行う。 */
export async function newProjectCommand(
  ports: FileCommandPorts,
  initialise: () => void,
): Promise<void> {
  const authorized = await authorizeReplacement(ports);
  if (authorized !== null && authorized()) initialise();
}

/** 終了の前の確認。閉じてよければ真。 */
export async function quitGuard(ports: FileCommandPorts): Promise<boolean> {
  // 描きかけなども、差し替えのときと同じ確認で数える。確認の後に変わっていたら、中止して知らせる。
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
 * 修復して読み込んだ結果を、1 回で知らせる。状態行は置き換わるので、分けると先の知らせが消える。
 * 全部 0 なら知らせない。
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
