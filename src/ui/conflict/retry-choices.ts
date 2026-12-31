// 断られた残し方を覚え、まだ試していないものを出す。確定できるかは、確定の手続きだけが決める。
//
// 次の案は、利用者が自分で選んだ残し方から、変える行がいちばん少ないもの。少ない順に作って
// 確かめるので、手間は断られた回数 × 行の数まで。
//
// 採らなかった案:
// - 直前に断られた組から、変える行がいちばん少ないものを探す。全部の組（2 の行数乗）を数えるので
//   8 行で打ち切ることになり、重ねるうちに利用者の選び方から離れる。
// - 断られた理由の行までが同じ組を、まとめて捨てる。実データの 8 例（10,256 組）で、
//   行で決まる断りは 1 件も無かった。
import type { Conflict } from '../../domain/consistency/index';
import type { ResolutionDrafts } from './model';

/** 1 行の選び方。a を残す = 0、b を残す = 1。 */
export type RowChoice = 0 | 1;

/**
 * 各行で選んだ側。行が無い・同じ id の行がある・同じ地物どうしの行・選んでいない行があれば、
 * undefined。
 */
export function rowChoices(conflicts: readonly Conflict[], drafts: ResolutionDrafts): readonly RowChoice[] | undefined {
  if (conflicts.length === 0 || new Set(conflicts.map((c) => c.id)).size !== conflicts.length) return undefined;
  const choices: RowChoice[] = [];
  for (const c of conflicts) {
    const selected = drafts.get(c.id);
    if (c.a.featureId === c.b.featureId) return undefined;
    if (selected === c.a.featureId) choices.push(0);
    else if (selected === c.b.featureId) choices.push(1);
    else return undefined;
  }
  return choices;
}

/** {@link rowChoices} の逆。画面の選択の形に戻す。 */
export function draftsOfChoices(conflicts: readonly Conflict[], choices: readonly RowChoice[]): ResolutionDrafts {
  return new Map(conflicts.map((c, i) => [c.id, choices[i] === 1 ? c.b.featureId : c.a.featureId]));
}

/** 断られた組の覚えに使う鍵。 */
export function choicesKey(choices: readonly RowChoice[]): string {
  return choices.join('');
}

/**
 * 拒否された組み合わせ（`rejected`。{@link choicesKey} の集合）に含まれないもののうち、`own` から
 * 変更する行がいちばん少ないもの。同数の場合は、上の行を `own` のままにする。すべて拒否されていれば
 * null。
 */
export function nearestUntried(
  own: readonly RowChoice[],
  rejected: ReadonlySet<string>,
): readonly RowChoice[] | null {
  const rows = own.length;
  if (rejected.size >= 2 ** rows) return null;
  // `changes` 行だけを変えた組を、上の行を保つ順に作り、断られていない最初の組を返す。
  const search = (row: number, changes: number, head: readonly RowChoice[]): readonly RowChoice[] | null => {
    if (rows - row < changes) return null;
    const kept = own[row];
    if (kept === undefined) return rejected.has(choicesKey(head)) ? null : head;
    return (
      search(row + 1, changes, [...head, kept]) ??
      (changes > 0 ? search(row + 1, changes - 1, [...head, kept === 0 ? 1 : 0]) : null)
    );
  };
  for (let changes = 0; changes <= rows; changes += 1) {
    const found = search(0, changes, []);
    if (found !== null) return found;
  }
  return null;
}
