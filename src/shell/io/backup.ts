// U15: 世代バックアップの命名と間引き（FR-108 / NFR 5.2 / 受け入れ基準 3）。
//
// 保存ファイルごとに、時刻付きのバックアップを最大 N 世代残す。
// 件数が N を超えたら古いものから削除する。新旧の順序はファイル名に埋め込んだ決定的なキーによって
// `compareBackupNames` の 1 か所で決める。これにより、新旧の判定がファイルシステムの更新時刻や
// 各所での現在時刻の取得に依存しない（教訓 5.15 の注意点）。
//
// 衝突回避（教訓 5.37）: 時刻には保存を実行した実時間を用いる。作中時間ではない。
// ただし、短時間に連続して保存するとミリ秒精度だけでは衝突する。
// そのため、同じミリ秒内で増えるゼロ埋めの連番もファイル名に含める。
// 命名と間引き対象の選択のどちらにも同じ時刻と連番の組の全順序を使うため、両者の結果が一致する。
//
// 命名と選択の関数は Electron に依存しない純粋関数である（受け入れ基準 7）。
// 実際のディレクトリ一覧取得、コピー、削除は、外部からポートを受け取る薄いラッパーである
// `runBackup` が行う。

import { countFeaturesInTmap, MAX_TMAP_BYTES } from './tmap';

/** 世代数の上限の既定値（FR-108）。設定で上書きできる。 */
export const DEFAULT_MAX_GENERATIONS = 10;

/** 元の保存ファイル名と世代を表す数字の間に入れる文字列。 */
const BACKUP_INFIX = '.bak.';

/**
 * `baseName` を時刻 `timestampMs` と同一ミリ秒内の連番 `sequence` で保存したときの
 * バックアップファイル名を作る。時刻は固定桁のゼロ埋め 10 進数として出力するため、
 * 文字列比較と時系列順の比較が一致する。同値のときは、同じくゼロ埋めした連番で順序を決める
 * （教訓 5.37）。
 *
 * 形式: `<baseName>.bak.<ts16>-<seq4>`（例: `world.gimoza.bak.0001718870400000-0003`）
 */
export function backupName(baseName: string, timestampMs: number, sequence: number): string {
  const ts = String(Math.trunc(timestampMs)).padStart(16, '0');
  const seq = String(Math.trunc(sequence)).padStart(4, '0');
  return `${baseName}${BACKUP_INFIX}${ts}-${seq}`;
}

/** バックアップファイル名から抽出したソート用キー。 */
interface BackupKey {
  readonly ts: string;
  readonly seq: string;
}

/**
 * バックアップファイル名から `(ts, seq)` キーを抽出する。
 * バックアップの形式に合致しない場合は undefined を返す。
 *
 * 時刻と連番がアプリの出力する桁数（{@link backupName} の 16 桁以上の数字と 4 桁以上の
 * 数字）のときだけ世代とみなす（{@link parseBackupFileName} と同じ判定）。
 * 桁数を確認しないと、利用者が付けた `world.gimoza.bak.2024-10` のような名前まで世代として
 * 数えてしまう。その結果、上限枠を消費して正規の古い世代が早く消えたり、並び順で古い側に来た利用
 * 者のファイル自体が間引きで削除されたりする。
 */
export function backupKeyOf(baseName: string, fileName: string): BackupKey | undefined {
  const prefix = `${baseName}${BACKUP_INFIX}`;
  if (!fileName.startsWith(prefix)) return undefined;
  const rest = fileName.slice(prefix.length);
  const dash = rest.indexOf('-');
  if (dash <= 0) return undefined;
  const ts = rest.slice(0, dash);
  const seq = rest.slice(dash + 1);
  if (!/^\d{16,}$/.test(ts) || !/^\d{4,}$/.test(seq)) return undefined;
  return { ts, seq };
}

/**
 * 同じ元ファイルに属するバックアップファイル名の全順序を定義する。昇順は古い順を表す。
 * ゼロ埋めした時刻、次に連番を固定桁の文字列として比較するため、結果は決定的でありファイルの更新
 * 時刻に依存しない（教訓 5.15）。バックアップとして解析できない名前は正規の世代ではないため末尾に
 * 並べる。
 */
export function compareBackupNames(baseName: string, a: string, b: string): number {
  const ka = backupKeyOf(baseName, a);
  const kb = backupKeyOf(baseName, b);
  if (ka === undefined && kb === undefined) return a < b ? -1 : a > b ? 1 : 0;
  if (ka === undefined) return 1;
  if (kb === undefined) return -1;
  if (ka.ts !== kb.ts) return ka.ts < kb.ts ? -1 : 1;
  if (ka.seq !== kb.seq) return ka.seq < kb.seq ? -1 : 1;
  return 0;
}

/**
 * `baseName` の既存バックアップファイル名の一覧から、新しいバックアップを 1 つ追加した後の総数を
 * `maxGenerations` 以下にするために削除すべきものを選ぶ。超過分を古い順に選択する。
 * `maxGenerations` が 0 以下の場合は、追加する 1 つ以外は残さないものとして既存のものをすべて削除
 * 対象にする。同じ入力に対して同じ結果を返す純粋関数である。
 */
export function selectBackupsToDelete(
  baseName: string,
  existing: readonly string[],
  maxGenerations: number,
  keep: ReadonlySet<string> = NO_NAMES,
): string[] {
  const backups = existing
    .filter((name) => backupKeyOf(baseName, name) !== undefined)
    .sort((a, b) => compareBackupNames(baseName, a, b)); // 古い順。
  // 新しいバックアップを 1 つ追加すると件数は backups.length + 1 になる。
  // 最終的な件数を `maxGenerations` 以下に収めるため、超過分を古い順に削除する。
  const cap = Math.max(0, Math.trunc(maxGenerations));
  const keepExisting = Math.max(0, cap - 1); // 追加する新しいバックアップの枠。
  const deleteCount = Math.max(0, backups.length - keepExisting);
  // 増分 8D の修正: `keep` に含まれる世代（「バックアップから開く」の一覧で利用者に表示している
  // 世代）は削除せずに飛ばす。代わりに新しい世代を削除することはしない。
  // 利用者が選択しようとしている世代を保存処理が消さないよう、上限を一時的に超えるだけにとどめる。
  return backups.slice(0, deleteCount).filter((name) => !keep.has(name));
}

const NO_NAMES: ReadonlySet<string> = new Set();

/**
 * ファイル名が世代の名前の形（`<元の名前>.bak.<数字>-<数字>`）であれば、元の名前と保存時刻を返す
 * （増分 8D の修正）。世代の世代（`a.gimoza.bak.1-0000.bak.2-0000`）は元の名前まで取り除く。
 *
 * 世代のファイルをドラッグアンドドロップや「開く」で直接開いたときに、世代そのものを保存
 * 先にしないための判定に使う（設計書 §E.1 の V14 で指摘された危険）。
 */
export function parseBackupFileName(
  fileName: string,
): { readonly baseName: string; readonly savedAtMs: number } | undefined {
  const match = BACKUP_NAME_PATTERN.exec(fileName);
  if (match === null) return undefined;
  const savedAtMs = Number.parseInt(match[2]!, 10);
  if (!Number.isFinite(savedAtMs)) return undefined;
  let baseName = match[1]!;
  for (let inner = BACKUP_NAME_PATTERN.exec(baseName); inner !== null; inner = BACKUP_NAME_PATTERN.exec(baseName)) {
    baseName = inner[1]!;
  }
  return { baseName, savedAtMs };
}

/**
 * 世代のファイル名パターン。時刻と連番がアプリの出力する桁数（{@link backupName} の 16 桁以上と 4
 * 桁以上）のときだけ世代とみなす（再検証 1-2: `計画.bak.2024-10` のような利用者が付けた名前まで
 * 世代とみなし、「1970 年の世代から復旧」と表示されていた）。
 */
const BACKUP_NAME_PATTERN = /^(.+)\.bak\.(\d{16,})-(\d{4,})$/;

/**
 * 既存のバックアップ名の一覧から、`timestampMs` に対する同一ミリ秒内の次の連番を選ぶ。
 * 同じ時刻のバックアップがすでに存在する場合は最大の既存連番 + 1 を返し、存在しなければ 0 を返す。
 * 同一ミリ秒内に複数回保存しても衝突しない一意な名前を保証する（教訓 5.37）。
 */
export function nextSequence(
  baseName: string,
  existing: readonly string[],
  timestampMs: number,
): number {
  const ts = String(Math.trunc(timestampMs)).padStart(16, '0');
  let max = -1;
  for (const name of existing) {
    const key = backupKeyOf(baseName, name);
    if (key === undefined || key.ts !== ts) continue;
    const seq = Number.parseInt(key.seq, 10);
    if (Number.isFinite(seq) && seq > max) max = seq;
  }
  return max + 1;
}

// --- 世代の一覧（増分 8D。設計書 §E.1 の V14） ------------------------------

/**
 * 一覧に表示する 1 世代分の情報。ファイル名から読み取れる範囲のみを保持する。
 * `savedAtMs` は名前に埋め込んだ実時間の保存時刻であり、ファイルの更新時刻は見ない。
 * 新旧の並び順は名前のキーだけで決める（{@link compareBackupNames}、教訓 5.15）。
 */
export interface BackupGeneration {
  /** 世代のファイル名。ディレクトリは含まない。 */
  readonly fileName: string;
  /** 保存した時刻（エポックミリ秒）。 */
  readonly savedAtMs: number;
}

/**
 * ディレクトリ内のファイル名から、`baseName` の世代だけを新しい順に取り出す純粋関数。
 *
 * 世代かどうかの判定は {@link backupKeyOf} の 1 か所で行う。
 * アプリが出力する桁数の数字だけを対象とし、利用者が付けた似た名前は一覧にも出さない。
 */
export function listBackupGenerations(
  baseName: string,
  names: readonly string[],
): BackupGeneration[] {
  const generations: BackupGeneration[] = [];
  for (const fileName of names) {
    const key = backupKeyOf(baseName, fileName);
    if (key === undefined) continue;
    const savedAtMs = Number.parseInt(key.ts, 10);
    if (!Number.isFinite(savedAtMs)) continue;
    generations.push({ fileName, savedAtMs });
  }
  // `compareBackupNames` は古い順だが、一覧では新しいものを上に表示する。
  return generations.sort((a, b) => compareBackupNames(baseName, b.fileName, a.fileName));
}

/** ファイルの大きさと更新時刻。地物数のキャッシュのキーに使う。 */
export interface BackupFileStat {
  readonly size: number;
  /** 更新時刻（エポックミリ秒）。取得できない環境では -1 とし、キーには大きさとパスだけを使う。 */
  readonly mtimeMs: number;
}

/** 一覧の作成時に読み取る処理のポート。外部から注入するため、Electron なしで単体テストできる。 */
export interface BackupInspectPorts {
  /** ディレクトリ内のファイル名の一覧。 */
  listDir: (dir: string) => Promise<readonly string[]>;
  /** ファイルの大きさと更新時刻を取得する。ファイルの中身は読まない。 */
  stat: (path: string) => Promise<BackupFileStat>;
}

/** 一覧の 1 行分の内容。メインプロセス内部の形式であり、画面へ渡す id はまだ割り当てていない。 */
export interface DescribedBackup extends BackupGeneration {
  /** 世代の絶対パス。メインプロセスの外へは出さない。 */
  readonly path: string;
  readonly byteSize: number;
  /** 更新時刻。地物数のキャッシュのキーに使う。 */
  readonly mtimeMs: number;
}

/**
 * `dir` にある `baseName` の世代を新しい順に並べ、ファイルサイズを付ける。
 *
 * 中身は読まない（増分 8D の修正）。以前は一覧を表示するたびにすべての世代を読み込んで地物を
 * 数えていたため、100 世代で 4〜6 秒かかり、その間は一覧の画面が表示されなかった。
 * 地物数は一覧を表示した後に、{@link countBackupFeatures} が 1 行ずつ埋める。
 *
 * - 一覧の作成中に消えるなどして大きさを取得できない世代は、開けないため行ごと出さない。
 * - ディレクトリが読めない場合は例外にせず、空の一覧を返す。
 */
export async function describeBackups(
  ports: BackupInspectPorts,
  joinPath: (dir: string, name: string) => string,
  dir: string,
  baseName: string,
): Promise<DescribedBackup[]> {
  let names: readonly string[];
  try {
    names = await ports.listDir(dir);
  } catch {
    return [];
  }
  const rows: DescribedBackup[] = [];
  for (const generation of listBackupGenerations(baseName, names)) {
    const path = joinPath(dir, generation.fileName);
    let info: BackupFileStat;
    try {
      info = await ports.stat(path);
    } catch {
      continue;
    }
    rows.push({ ...generation, path, byteSize: info.size, mtimeMs: info.mtimeMs });
  }
  return rows;
}

/**
 * `dir` にある `baseName` の世代の数だけを返す（増分 8D の修正）。
 * 設定画面の「いまの世代の数」に使う。ディレクトリ内の名前を確認するだけで、
 * ファイルは 1 つも開かない。読めない場合は 0 を返す。
 */
export async function countBackups(
  listDir: (dir: string) => Promise<readonly string[]>,
  dir: string,
  baseName: string,
): Promise<number> {
  try {
    return listBackupGenerations(baseName, await listDir(dir)).length;
  } catch {
    return 0;
  }
}

/**
 * 世代 1 つの地物数を数える（増分 8D の修正）。同じパス・大きさ・更新時刻の世代は `memo` に
 * キャッシュした数を使い、2 回目からはファイルを読まない。
 * 読めない世代や大きすぎる世代は null を返す。
 */
export async function countBackupFeatures(
  ports: { readonly stat: BackupInspectPorts['stat']; readonly readFile: (path: string) => Promise<Uint8Array> },
  path: string,
  memo: Map<string, number | null> | undefined,
): Promise<number | null> {
  let info: BackupFileStat;
  try {
    info = await ports.stat(path);
  } catch {
    return null;
  }
  const key = `${path}\u0000${String(info.size)}\u0000${String(info.mtimeMs)}`;
  if (memo?.has(key) === true) return memo.get(key) ?? null;
  let count: number | null = null;
  if (info.size <= MAX_TMAP_BYTES) {
    try {
      count = countFeaturesInTmap(await ports.readFile(path));
    } catch {
      count = null;
    }
  }
  if (memo !== undefined) {
    memo.set(key, count);
    // キャッシュを小さく保つため古いものから削除する。上限は 100 世代 × 数ファイル分。
    while (memo.size > FEATURE_MEMO_LIMIT) {
      const oldest = memo.keys().next().value;
      if (oldest === undefined) break;
      memo.delete(oldest);
    }
  }
  return count;
}

const FEATURE_MEMO_LIMIT = 500;

/**
 * キャッシュにすでに数がある世代なら、ファイルを読まずにその数を返す。無ければ undefined を返す。
 */
export function memoizedFeatureCount(
  memo: ReadonlyMap<string, number | null> | undefined,
  row: Pick<DescribedBackup, 'path' | 'byteSize' | 'mtimeMs'>,
): number | null | undefined {
  if (memo === undefined) return undefined;
  const key = `${row.path}\u0000${String(row.byteSize)}\u0000${String(row.mtimeMs)}`;
  return memo.has(key) ? (memo.get(key) ?? null) : undefined;
}

// --- 薄いファイルシステム実行ラッパー（ポート注入・Electron 非依存） --------

/**
 * バックアップ実行時に行うディレクトリ操作のポート。大きなディレクトリで一覧取得や各世代のコピー・
 * 削除がメインプロセスを止めないよう、すべての操作を非同期（Promise を返す形）にしている
 * （bughunt4）。作成してから間引きする順序は、各手順を順に await して保証する（{@link runBackup} を
 * 参照）。
 */
export interface BackupFsOps {
  /** `dir` 内のファイル名の一覧を取得する。フルパスではない。 */
  listDir: (dir: string) => Promise<readonly string[]>;
  /** すでに原子的に書き込み済みの元ファイルを `destPath` にコピーする。 */
  copyFile: (sourcePath: string, destPath: string) => Promise<void>;
  /** 指定したフルパスのバックアップファイルを削除する。 */
  remove: (path: string) => Promise<void>;
  /** ファイルの更新時刻（エポックミリ秒）。ファイルが無ければ `undefined` を返す。 */
  modifiedAt: (path: string) => Promise<number | undefined>;
}

/** バックアップ実行の結果。 */
export type BackupResult =
  | { readonly ok: true; readonly createdName: string; readonly deletedNames: readonly string[] }
  /** `created` は、新しい世代は作成でき、古い世代の削除だけに失敗したかどうかを表す（B612）。 */
  | { readonly ok: false; readonly created: boolean; readonly message: string };

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * 正規の保存ファイルから時刻付きのバックアップを 1 つ作成し、古い世代を `maxGenerations` まで間引く
 * （FR-108）。バックアップはすでに原子的に配置済みの正規ファイルからコピーする。
 * これにより、書きかけのファイルがコピーされないようにする（受け入れ基準 3、教訓 5.22）。
 * 間引きは新しいコピーが成功した後に行い、先に削除して途中で異常終了した場合に世代数が期待より
 * 少なくならないようにする。コピーに失敗した場合は、今回付けた名前の書きかけの世代を削除する。
 * 残しておくと次の保存で 1 世代として数えられ、代わりに読める古い世代が消えてしまう（B612）。
 *
 * `dir` は保存ファイルがあるディレクトリ、`baseName` はそのファイル名。
 * `joinPath` はディレクトリと名前からフルパスを組み立てる関数であり、単体テストで Electron や path
 * モジュールに依存しないよう外部から注入する。
 */
export async function runBackup(
  fs: BackupFsOps,
  joinPath: (dir: string, name: string) => string,
  dir: string,
  baseName: string,
  timestampMs: number,
  maxGenerations: number,
  keep: ReadonlySet<string> = NO_NAMES,
): Promise<BackupResult> {
  let created = false;
  try {
    const before = await fs.listDir(dir);
    const seq = nextSequence(baseName, before, timestampMs);
    const newName = backupName(baseName, timestampMs, seq);
    // 追加前のリストから削除対象を決める。`selectBackupsToDelete` が追加分の 1 枠を予約するため、
    // 追加後の総数はちょうど `maxGenerations` になる。増分 8D の修正: 一覧に表示している世代の名前
    // （`keep`）は削除しない。
    const toDelete = selectBackupsToDelete(baseName, before, maxGenerations, keep)
      // 今回作成したばかりの世代は最新のため、念のため削除対象から外す。
      .filter((name) => name !== newName);
    // 1) 最初に、確定済みの正規ファイルから新しいバックアップを作成する。削除を始める前にコピーが
    // 完了するよう await する。
    const newPath = joinPath(dir, newName);
    try {
      await fs.copyFile(joinPath(dir, baseName), newPath);
    } catch (error) {
      const leftover = await fs.remove(newPath).then(() => null, reasonOf);
      return { ok: false, created, message: [reasonOf(error), ...(leftover === null ? [] : [leftover])].join(' / ') };
    }
    created = true;
    // 2) 新しいバックアップを作成した後でのみ、古い超過分を削除する（教訓 5.22: 先に削除して途中で
    // 異常終了した場合に、世代数が期待より少なくならないようにする）。
    // 消せない世代があっても、ほかの超過分の間引きは続ける（B1129）。
    // 作成済みの世代はそのまま、失敗の理由は既存の診断ログの経路にまとめて渡す。
    const failures: string[] = [];
    for (const name of toDelete) {
      try {
        await fs.remove(joinPath(dir, name));
      } catch (error) {
        failures.push(reasonOf(error));
      }
    }
    if (failures.length > 0) return { ok: false, created, message: failures.join(' / ') };
    return { ok: true, createdName: newName, deletedNames: toDelete };
  } catch (error) {
    return { ok: false, created, message: reasonOf(error) };
  }
}

/**
 * 上書きの前に、いまのファイルを最初の世代として複製する（B889）。
 *
 * {@link runBackup} は書き込んだ後の内容を複製するので、世代が 1 つも無いファイルを上書きすると、
 * 開いた時点の内容がどこにも残らない。世代が 1 つでもあるとき、またはファイルがまだ無いときは、
 * 何もせずに `undefined` を返す。
 *
 * 世代の時刻にはファイルの更新時刻を使う。一覧で、いつの内容かが分かるようにするためである。
 * 更新時刻が `nowMs` より新しいときは `nowMs` にする。この後の保存で作る世代のほうが新しく並ぶ。
 */
export async function backupBeforeFirstOverwrite(
  fs: BackupFsOps,
  joinPath: (dir: string, name: string) => string,
  dir: string,
  baseName: string,
  nowMs: number,
  maxGenerations: number,
): Promise<BackupResult | undefined> {
  let modifiedAtMs: number | undefined;
  try {
    modifiedAtMs = await fs.modifiedAt(joinPath(dir, baseName));
    if (modifiedAtMs === undefined) return undefined;
    if (listBackupGenerations(baseName, await fs.listDir(dir)).length > 0) return undefined;
  } catch (error) {
    return { ok: false, created: false, message: reasonOf(error) };
  }
  const savedAtMs = modifiedAtMs > 0 ? Math.min(modifiedAtMs, nowMs) : nowMs;
  return runBackup(fs, joinPath, dir, baseName, savedAtMs, maxGenerations);
}
