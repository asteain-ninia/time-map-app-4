import { describe, expect, it } from 'vitest';
import { asFeatureId } from '../../domain/ids';
import type { Conflict } from '../../domain/consistency/index';
import { timePointYear } from '../../domain/time/time-point';
import { choicesKey, draftsOfChoices, nearestUntried, rowChoices, type RowChoice } from './retry-choices';

function rows(count: number): Conflict[] {
  return Array.from({ length: count }, (_, n) => ({
    id: String(n),
    kind: 'terminal-overlap',
    time: { kind: 'point', at: timePointYear(1500) },
    a: { featureId: asFeatureId('A'), displayName: 'A' },
    b: { featureId: asFeatureId('B' + String(n)), displayName: 'B' + String(n) },
    overlap: [],
  }));
}

const bits = (text: string): RowChoice[] => [...text].map((c) => (c === '1' ? 1 : 0));
const changedRows = (x: readonly RowChoice[], y: readonly RowChoice[]): number => x.filter((c, i) => c !== y[i]).length;

/**
 * 確定の手続きの代わりに `commits`（確定できる組か）を使い、提案に従って［適用］を繰り返す。試した組の一覧と結果を
 * 返す。提案の基準は、画面と同じく利用者が自分で選んだ残し方（ここでは出発点 `own`）。
 */
function follow(
  own: readonly RowChoice[],
  commits: (choices: readonly RowChoice[]) => boolean,
): { readonly tried: readonly string[]; readonly end: 'committed' | 'none' } {
  const rejected = new Set<string>();
  const tried: string[] = [];
  let current: readonly RowChoice[] | null = own;
  while (current !== null) {
    expect(current).toHaveLength(own.length);
    expect(rejected.has(choicesKey(current))).toBe(false);
    tried.push(choicesKey(current));
    if (commits(current)) return { tried, end: 'committed' };
    rejected.add(choicesKey(current));
    current = nearestUntried(own, rejected);
  }
  return { tried, end: 'none' };
}

describe('行の選び方の読み取り', () => {
  it('行ごとに a を残す = 0、b を残す = 1 で読み、選択欄へ戻せる', () => {
    const conflicts = rows(3);
    const drafts = draftsOfChoices(conflicts, [0, 1, 0]);
    expect(drafts.get('1')).toBe(asFeatureId('B1'));
    expect(rowChoices(conflicts, drafts)).toEqual([0, 1, 0]);
  });

  it('行が無い・選んでいない行がある・同じ id の行がある・同じ地物どうしの行は、推測して補わない', () => {
    const conflicts = rows(3);
    expect(rowChoices([], new Map())).toBeUndefined();
    expect(rowChoices(conflicts, new Map([['0', asFeatureId('A')]]))).toBeUndefined();
    const one = conflicts[0]!;
    expect(rowChoices([one, one], new Map([[one.id, one.a.featureId]]))).toBeUndefined();
    const same: Conflict = { ...one, b: one.a };
    expect(rowChoices([same], new Map([[same.id, same.a.featureId]]))).toBeUndefined();
  });
});

describe('まだ試していない選び方', () => {
  it('基準の選び方が断られていなければ、そのまま返す', () => {
    expect(nearestUntried(bits('0101'), new Set())).toEqual(bits('0101'));
  });

  it('1 行だけを変える組から出す。同数なら上の行を保ち、下の行から変える', () => {
    const rejected = new Set(['0101']);
    expect(nearestUntried(bits('0101'), rejected)).toEqual(bits('0100'));
    rejected.add('0100');
    expect(nearestUntried(bits('0101'), rejected)).toEqual(bits('0111'));
  });

  it('1 行だけを変える組が全部断られてから、2 行を変える組を出す（前の案の変更を持ち越さない）', () => {
    const rejected = new Set(['000', '001', '010']);
    // 011（2 行）より、1 行だけを変える 100 が近い。
    expect(nearestUntried(bits('000'), rejected)).toEqual(bits('100'));
    rejected.add('100');
    expect(nearestUntried(bits('000'), rejected)).toEqual(bits('011'));
  });

  it('全部の組が断られたら、案は無い', () => {
    expect(nearestUntried(bits('01'), new Set(['00', '01', '10', '11']))).toBeNull();
  });
});

describe('案に従って進む', () => {
  it('どの組も確定できない 8 行は、256 通りを重複せず尽くして止まる', () => {
    const { tried, end } = follow(bits('00000000'), () => false);
    expect(end).toBe('none');
    expect(tried).toHaveLength(256);
    expect(new Set(tried).size).toBe(256);
  });

  it('着く組は、確定できる組のうち、自分で選んだ残し方から変える行が最少の組', () => {
    // 小さな乱数の表を総当たりで確かめる（6 行。確定できる組の割合を変えて 60 表、出発点は 64 通り全部）。
    let seed = 20261224;
    const random = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const everyChoice = Array.from({ length: 64 }, (_, n) => bits(n.toString(2).padStart(6, '0')));
    for (let table = 0; table < 60; table += 1) {
      const share = [0, 0.02, 0.1, 0.5][table % 4]!;
      const good = new Set(everyChoice.filter(() => random() < share).map(choicesKey));
      for (const own of everyChoice) {
        const { tried, end } = follow(own, (choices) => good.has(choicesKey(choices)));
        expect(end).toBe(good.size > 0 ? 'committed' : 'none');
        expect(new Set(tried).size).toBe(tried.length);
        if (good.size === 0) continue;
        const fewest = Math.min(...everyChoice.filter((c) => good.has(choicesKey(c))).map((c) => changedRows(c, own)));
        expect(changedRows(bits(tried[tried.length - 1]!), own)).toBe(fewest);
      }
    }
  });

  it('40 行でも、全部の組を数え上げずに案を出す', () => {
    // 1 行を変えれば確定できる。1 行だけを変える 40 組のうち、いちばん上の行を変える組に到達するまでに 41
    // 回かかる。
    const own = bits('0110100110010110100101100110100110010110');
    const answer = [...own];
    answer[0] = 1;
    const { tried, end } = follow(own, (choices) => choicesKey(choices) === choicesKey(answer));
    expect(end).toBe('committed');
    expect(tried).toHaveLength(41);
  });
});
