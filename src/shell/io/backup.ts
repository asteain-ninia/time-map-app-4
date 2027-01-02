// 保存のたびに作るバックアップの世代。最大 N 個残し、超えたら古いものから消す。
//
// 新旧は、ファイル名に入れた時刻と連番で決める。更新時刻は、コピーなどで変わるので使わない。
// 連番は、同じミリ秒に 2 回保存したときのため。

import { open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { countFeaturesInTmap, MAX_TMAP_BYTES } from './tmap';

/** 世代数の上限の既定値。設定で上書きできる。 */
export const DEFAULT_MAX_GENERATIONS = 10;

/** 元の保存ファイル名と世代を表す数字の間に入れる文字列。 */
const BACKUP_INFIX = '.bak.';

/**
 * 世代のファイル名。時刻と連番は最小の桁数まで 0 で埋める。
 *
 * 形: `<baseName>.bak.<ts16>-<seq4>`（例: `world.gimoza.bak.0001718870400000-0003`）
 */
export function backupName(baseName: string, timestampMs: number, sequence: number | bigint): string {
  const ts = String(Math.trunc(timestampMs)).padStart(16, '0');
  const seq = String(typeof sequence === 'bigint' ? sequence : Math.trunc(sequence)).padStart(4, '0');
  return `${baseName}${BACKUP_INFIX}${ts}-${seq}`;
}

/** バックアップファイル名から抽出したソート用キー。 */
interface BackupKey {
  readonly ts: string;
  readonly seq: string;
}

/**
 * 世代のファイル名から、時刻と連番を取り出す。世代の名前でなければ undefined。
 *
 * 桁数も見る（{@link parseBackupFileName} と同じ）。見ないと、利用者が付けた
 * `world.gimoza.bak.2024-10` のような名前を世代と数え、消してしまう。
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

/** 世代の名前を、古い順に比べる。世代でない名前は最後に置く。 */
export function compareBackupNames(baseName: string, a: string, b: string): number {
  const ka = backupKeyOf(baseName, a);
  const kb = backupKeyOf(baseName, b);
  if (ka === undefined && kb === undefined) return a < b ? -1 : a > b ? 1 : 0;
  if (ka === undefined) return 1;
  if (kb === undefined) return -1;
  // 桁が増えても、連番を決めるときと同じ整数で比べる。
  const diff = BigInt(ka.ts) - BigInt(kb.ts) || BigInt(ka.seq) - BigInt(kb.seq);
  return diff < 0n ? -1 : diff > 0n ? 1 : 0;
}

/**
 * 新しい世代を 1 つ足した後の数が `maxGenerations` を超えないよう、消す世代を古い順に選ぶ。
 * 0 以下なら、今ある世代を全部選ぶ。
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
  // 足した後の数は backups.length + 1 になる。
  const cap = Math.max(0, Math.trunc(maxGenerations));
  const keepExisting = Math.max(0, cap - 1); // 追加する新しいバックアップの枠。
  const deleteCount = Math.max(0, backups.length - keepExisting);
  // `keep` の世代（「バックアップから開く」の一覧に出ているもの）は消さない。代わりに新しい世代を
  // 消すことはせず、一時的に上限を超えたままにする。
  return backups.slice(0, deleteCount).filter((name) => !keep.has(name));
}

const NO_NAMES: ReadonlySet<string> = new Set();

/**
 * 世代の名前（`<元の名前>.bak.<数字>-<数字>`）なら、元の名前と保存の時刻を返す。世代の世代は、
 * 元の名前まで取り除く。
 *
 * 世代のファイルを直接開いたときに、世代そのものを保存先にしないために使う。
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
 * 世代のファイル名の形式。桁数も確認する。確認しないと `計画.bak.2024-10` のような名前まで
 * 世代とみなし、「1970 年の世代」と表示されてしまう。
 */
const BACKUP_NAME_PATTERN = /^(.+)\.bak\.(\d{16,})-(\d{4,})$/s;

/** 同じミリ秒の世代があれば、いちばん大きい連番 + 1。無ければ 0。 */
export function nextSequence(
  baseName: string,
  existing: readonly string[],
  timestampMs: number,
): bigint {
  const ts = BigInt(Math.trunc(timestampMs));
  let max = -1n;
  for (const name of existing) {
    const key = backupKeyOf(baseName, name);
    if (key === undefined || BigInt(key.ts) !== ts) continue;
    const seq = BigInt(key.seq);
    if (seq > max) max = seq;
  }
  return max + 1n;
}

// --- 世代の一覧 ------------------------------

/** 一覧に出す世代 1 つ。`savedAtMs` は、ファイル名に入っている保存の時刻。 */
export interface BackupGeneration {
  /** 世代のファイル名。ディレクトリは含まない。 */
  readonly fileName: string;
  /** 保存した時刻（エポックミリ秒）。 */
  readonly savedAtMs: number;
}

/** フォルダの中の名前から、`baseName` の世代だけを新しい順に取り出す。 */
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
  // 比べる関数は古い順なので、逆にする。
  return generations.sort((a, b) => compareBackupNames(baseName, b.fileName, a.fileName));
}

/** ファイルの大きさと更新時刻。地物数のキャッシュのキーに使う。 */
export interface BackupFileStat {
  readonly size: number;
  /** 更新時刻（epoch ms）。分からなければ -1。 */
  readonly mtimeMs: number;
}

/** 一覧を作るときに使う、ファイルの操作。 */
export interface BackupInspectPorts {
  /** ディレクトリ内のファイル名の一覧。 */
  listDir: (dir: string) => Promise<readonly string[]>;
  /** ファイルの大きさと更新時刻を取得する。ファイルの中身は読まない。 */
  stat: (path: string) => Promise<BackupFileStat>;
}

/** 一覧の 1 行分。画面へ渡す id は、まだ付いていない。 */
export interface DescribedBackup extends BackupGeneration {
  /** 世代の絶対パス。メインプロセスの外へは出さない。 */
  readonly path: string;
  readonly byteSize: number;
  /** 更新時刻。地物数のキャッシュのキーに使う。 */
  readonly mtimeMs: number;
}

/**
 * `dir` にある `baseName` の世代を新しい順に並べ、大きさを付ける。
 *
 * 中身は読まない。全部読むと、100 世代で 4〜6 秒かかる。地物の数は、一覧を出した後で
 * {@link countBackupFeatures} が 1 行ずつ数える。
 *
 * 大きさの分からない世代（途中で消えたなど）は、開けないので出さない。フォルダが読めなければ、
 * 空の一覧を返す。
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

/** `dir` にある `baseName` の世代の数。名前だけを見て、ファイルは開かない。読めなければ 0。 */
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
 * 世代 1 つの地物の数。パス・ファイルサイズ・更新時刻が同じなら、`memo` に記録した数を使う。
 * 読めないか、大きすぎれば null を返す。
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

/** もう数えてある世代なら、その数を返す。無ければ undefined。 */
export function memoizedFeatureCount(
  memo: ReadonlyMap<string, number | null> | undefined,
  row: Pick<DescribedBackup, 'path' | 'byteSize' | 'mtimeMs'>,
): number | null | undefined {
  if (memo === undefined) return undefined;
  const key = `${row.path}\u0000${String(row.byteSize)}\u0000${String(row.mtimeMs)}`;
  return memo.has(key) ? (memo.get(key) ?? null) : undefined;
}

/**
 * 世代を作って消すときに使う、ファイルの操作。大きなフォルダでアプリが止まらないよう、
 * 全部非同期。
 */
export interface BackupFsOps {
  /** `dir` 内のファイル名の一覧を取得する。フルパスではない。 */
  listDir: (dir: string) => Promise<readonly string[]>;
  /** コピーを新規作成したときだけ onCreated を呼ぶ。同名のファイルがあれば EEXIST で失敗する。 */
  copyFile: (sourcePath: string, destPath: string, onCreated: () => void) => Promise<void>;
  /** 指定したフルパスのバックアップファイルを削除する。 */
  remove: (path: string) => Promise<void>;
  /** ファイルの更新時刻（エポックミリ秒）。ファイルが無ければ `undefined` を返す。 */
  modifiedAt: (path: string) => Promise<number | undefined>;
}

export const nodeCopyBackup: BackupFsOps['copyFile'] = async (source, dest, onCreated) => {
  // コピーのエラーだけでは、写しを作る前と途中の失敗を区別できない。
  const input = await open(source, 'r');
  try {
    const { mode, size } = await input.stat();
    const output = await open(dest, 'wx', mode);
    try {
      onCreated();
      // 途中で元が短くなっても読み取りは正常に終わる。増え続ける場合も 1 バイト余分に読めば分かる。
      const writer = output.createWriteStream();
      await pipeline(input.createReadStream({ end: size, highWaterMark: 1024 * 1024 }), writer);
      if (writer.bytesWritten !== size) throw new Error('Backup source size changed during copy');
    } finally {
      await output.close();
    }
  } finally {
    await input.close();
  }
};

/** バックアップ実行の結果。 */
export type BackupResult =
  | { readonly ok: true }
  /** `created` は、新しい世代は作成でき、古い世代の削除だけに失敗したかどうかを表す。 */
  | { readonly ok: false; readonly created: boolean; readonly message: string };

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * 保存したファイルから世代を 1 つ作り、古い世代を `maxGenerations` まで減らす。
 *
 * 必ず、作った後で消す。先に消すと、途中で失敗したときに世代が減る。作るのに失敗したら、
 * 書きかけの世代を消す。残すと次の保存で 1 世代と数えられ、代わりに読める世代が消える。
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
    const source = joinPath(dir, baseName);
    for (const number of [seq, seq + 1n]) {
      const newPath = joinPath(dir, backupName(baseName, timestampMs, number));
      let started = false;
      try {
        await fs.copyFile(source, newPath, () => { started = true; });
        break;
      } catch (error) {
        if (!started) {
          if (number === seq && (error as NodeJS.ErrnoException | null)?.code === 'EEXIST') continue;
          throw error;
        }
        const leftover = await fs.remove(newPath).then(() => null, reasonOf);
        return { ok: false, created, message: [reasonOf(error), ...(leftover === null ? [] : [leftover])].join(' / ') };
      }
    }
    created = true;
    const toDelete = selectBackupsToDelete(baseName, before, maxGenerations, keep);
    // 2) 古い世代を消す。消せない世代があっても、ほかは消す。失敗の理由は、まとめて診断ログへ渡す。
    const failures: string[] = [];
    for (const name of toDelete) {
      try {
        await fs.remove(joinPath(dir, name));
      } catch (error) {
        failures.push(reasonOf(error));
      }
    }
    if (failures.length > 0) return { ok: false, created, message: failures.join(' / ') };
    return { ok: true };
  } catch (error) {
    return { ok: false, created, message: reasonOf(error) };
  }
}

/**
 * 上書きの前に、今のファイルを最初の世代として残す。
 *
 * {@link runBackup} は書いた後の中身を写すので、世代が 1 つも無いファイルを上書きすると、
 * 開いたときの中身がどこにも残らない。世代があるか、ファイルがまだ無ければ、何もせずに
 * `undefined` を返す。
 *
 * 世代の時刻は、いつの中身か分かるように、ファイルの更新時刻にする。`nowMs` より新しければ
 * `nowMs` にして、この後の保存で作る世代のほうが新しく並ぶようにする。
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
