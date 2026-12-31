import { describe, expect, it } from 'vitest';
import { LEDGER_MATCH, ledgerSearch, matchLedgerSearch } from './search';

function match(query: string, label = 'ローマ', kind = '都市', memo = '**イタリア**の\n 都市') {
  return matchLedgerSearch(ledgerSearch(query), label, kind, memo);
}

describe('地物一覧の照合を 1 箇所にそろえる（B48/B53）', () => {
  it('名前・種別との一致を、作業メモだけの一致と区別する', () => {
    expect(match('ローマ')).toBe(LEDGER_MATCH.Label);
    expect(match('都市')).toBe(LEDGER_MATCH.Label);
    expect(match('イタリア')).toBe(LEDGER_MATCH.Memo);
    expect(match('ローマ 都市')).toBe(LEDGER_MATCH.Label);
    expect(match('不明')).toBe(LEDGER_MATCH.None);
  });
  it('以前の名前・種別の照合と同じく幅と大小文字を無視し、両端だけ整える', () => {
    expect(match('  rome  ', 'Ｒｏｍｅ')).toBe(LEDGER_MATCH.Label);
    expect(match('ローマ  都市')).toBe(LEDGER_MATCH.None);
    expect(match('　　')).toBe(LEDGER_MATCH.Label);
  });
  it('作業メモは記法の文字を消さず、改行・不可視文字・空白を整えて照合する', () => {
    expect(match('**イタリア**の 都市')).toBe(LEDGER_MATCH.Memo);
    expect(match('a  b', 'ローマ', '都市', 'Ａ\u200b\n\tＢ')).toBe(LEDGER_MATCH.Memo);
    expect(match('都市', 'ローマ', '港', '都\u200b市')).toBe(LEDGER_MATCH.Memo);
    expect(match('\u200b', 'ローマ', '港', 'メモ')).toBe(LEDGER_MATCH.None);
  });
  it('空のメモと長い語を従来の絞り込み同様扱い、年の属性を検索に足さない', () => {
    expect(match('1000')).toBe(LEDGER_MATCH.None);
    expect(match('1000', 'ローマ', '港', '1000年に見たもの')).toBe(LEDGER_MATCH.Memo);
    expect(match('a'.repeat(257), 'a'.repeat(257), '', '')).toBe(LEDGER_MATCH.Label);
    expect(match('a'.repeat(257), 'ローマ', '都市', 'a'.repeat(257))).toBe(LEDGER_MATCH.Memo);
    expect(match('港', 'ローマ', '港', '')).toBe(LEDGER_MATCH.Label);
  });
});
