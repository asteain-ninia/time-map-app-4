// 世代ファイル名の判定・並び順・連番と、地物数の覚え書きの境界を固定する。条件の反転や等号の削除を
// 1 つずつ試す検査（変異検査）で、既存の検査が検出できなかった箇所だけを追加したもの。本体の挙動は
// 変えていない。

import { describe, expect, it } from 'vitest';

import {
  backupKeyOf,
  backupName,
  compareBackupNames,
  countBackupFeatures,
  nextSequence,
} from './backup';
import { buildTmap, MAX_TMAP_BYTES } from './tmap';

const BASE = 'world.gimoza';

describe('世代と見なす名前の桁数', () => {
  it('時刻の桁数が足りても連番の桁数が足りなければ世代ではない', () => {
    // 時刻16桁・連番3桁。どちらか一方でも桁数が足りなければ世代ではない
    // （利用者のファイルを世代として数えて間引きで消さないため）。
    expect(backupKeyOf(BASE, `${BASE}.bak.0000000000001000-001`)).toBeUndefined();
  });

  it('連番の桁数が足りても時刻の桁数が足りなければ世代ではない', () => {
    expect(backupKeyOf(BASE, `${BASE}.bak.1000-0001`)).toBeUndefined();
  });
});

describe('世代でない名前同士・世代との並び', () => {
  const generation = backupName(BASE, 1000, 0);

  it('世代でない名前は、世代より後ろに並ぶ（どちら側に置いても）', () => {
    expect(compareBackupNames(BASE, generation, 'memo.txt')).toBeLessThan(0);
    expect(compareBackupNames(BASE, 'memo.txt', generation)).toBeGreaterThan(0);
  });

  it('世代でない名前同士は名前の順で、同じ名前は等しい', () => {
    expect(compareBackupNames(BASE, 'a.txt', 'b.txt')).toBeLessThan(0);
    expect(compareBackupNames(BASE, 'b.txt', 'a.txt')).toBeGreaterThan(0);
    expect(compareBackupNames(BASE, 'a.txt', 'a.txt')).toBe(0);
  });
});

describe('同じ時刻の連番', () => {
  it('既存の連番が大きい順に並んでいても、最大の次を返す', () => {
    const existing = [backupName(BASE, 1000, 5), backupName(BASE, 1000, 3)];
    expect(nextSequence(BASE, existing, 1000)).toBe(6n);
  });
});

describe('地物数の覚え書きの境目', () => {
  const good = buildTmap({
    manifest: { histories: [{ entries: [{ anchor: { snapshot: { features: [{ id: 'a' }] } } }] }] },
    baseMapImage: new Uint8Array([1]),
  });

  it('大きさが読み込み上限ちょうどの世代も数える（上限を超えたときだけ読まない）', async () => {
    let reads = 0;
    const ports = {
      stat: async () => ({ size: MAX_TMAP_BYTES, mtimeMs: 1 }),
      readFile: async () => {
        reads += 1;
        return good;
      },
    };
    await expect(countBackupFeatures(ports, '/d/a', undefined)).resolves.toBe(1);
    expect(reads).toBe(1);
  });

  it('覚え書きは上限の件数まで保ち、それを超えた分だけ古いものから捨てる', async () => {
    const memo = new Map<string, number | null>();
    for (let i = 0; i < 500; i += 1) memo.set(`/d/old-${String(i)}\u00001\u00001`, 0);
    const ports = {
      stat: async () => ({ size: good.length, mtimeMs: 1 }),
      readFile: async () => good,
    };
    await countBackupFeatures(ports, '/d/new', memo);
    // 501件目を入れたので最も古い1件だけが捨てられ、500件に保たれる。
    expect(memo.size).toBe(500);
    expect(memo.has('/d/old-0\u00001\u00001')).toBe(false);
    expect(memo.has('/d/old-1\u00001\u00001')).toBe(true);
  });
});
