// 重なりの行が最初のままの局面で、断られた選び方を覚え、まだ試していない選び方を示す（B468）。
// 解けるかどうかは U13 の確定の手続きだけが判断する。ここから確定は呼ばない。
//
// 次の案は、基準の選び方（呼ぶ側が渡す。画面は利用者が自分で選んだ残し方）から変える行が最少の、まだ断られていない組。
// 変える行の少ない順に 1 つずつ作って確かめるので、手間は断られた回数 × 行の数までで、行が増えても全部の組は
// 数え上げない。
//
// 採らなかった案:
// - 直前に断られた組を基準にし、全部の組（2 の行数乗）から変える行が最少の組を探す形。数え上げるので 8 行で打ち切る
//   必要があり、案を重ねるうちに利用者の選び方から離れる。同数のときに組の番号の小さいほうを採ると、地物の id の順
//   しだいで確定までの回数が大きく変わる（実データの 10 行の例の机上で、平均 125 回にも 3 回にもなった）。
// - U13 が「削れなかった断りを決めた行」を添え、その行までの選び方が同じ組をまとめて消す形。重なりの見逃しの直し
//   （B457）の後は、実データの面の移動 8 例（3〜13 行、合わせて 10,256 組）で、行で決まる断りが 1 件も出なかった。
//   断りは全部、確定する形の関門か収束の失敗で、どの行で決まったとは言えない。
import type { Conflict } from '../../domain/consistency/index';
import type { ResolutionDrafts } from './model';

/** 1 行の選び方。a を残す = 0、b を残す = 1。 */
export type RowChoice = 0 | 1;

/**
 * 固定された行順での、各行の選択内容。行が無い・同じ id の行がある・同じ地物どうしの行・未選択の行があれば
 * undefined を返す（推測して補わない）。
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

/** {@link rowChoices} の逆。選択欄に置く形にする。 */
export function draftsOfChoices(conflicts: readonly Conflict[], choices: readonly RowChoice[]): ResolutionDrafts {
  return new Map(conflicts.map((c, i) => [c.id, choices[i] === 1 ? c.b.featureId : c.a.featureId]));
}

/** 断られた組の覚えに使う鍵。 */
export function choicesKey(choices: readonly RowChoice[]): string {
  return choices.join('');
}

/**
 * 拒否された組み合わせ（`rejected`。{@link choicesKey} の集合）に含まれない組み合わせのうち、`own` から選択を
 * 変える行が最少のものを返す。同数なら、上の行を `own` のまま保つ方（変えるのは下の行）を選ぶ。すべての組み
 * 合わせが拒否されていれば null。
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
