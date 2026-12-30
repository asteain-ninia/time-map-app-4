// 名前の付け替えを一時的に断られても保存できること。Windows では、続けて保存すると、ほかのプログラムが
// 前のファイルを一瞬開いているだけで断られることがある。
import { mkdtemp, open, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { atomicWrite, nodeFsOps, RENAME_RETRY_WAITS_MS, renameWhenFree } from './atomic';

const refused = (code: string): Error => Object.assign(new Error(`${code}: rename`), { code });

/** `failures` を順に投げ、尽きたら成功する付け替え。試した回数と待った時間を残す。 */
function scripted(failures: readonly Error[]) {
  const log = { tries: 0, waits: [] as number[] };
  const rename = async (): Promise<void> => {
    const error = failures[log.tries];
    log.tries += 1;
    if (error !== undefined) throw error;
  };
  return { log, run: () => renameWhenFree(rename, async (ms) => { log.waits.push(ms); }) };
}

describe('renameWhenFree', () => {
  it.each(['EPERM', 'EACCES', 'EBUSY'])('%s で断られたら、待ってやり直す', async (code) => {
    const { log, run } = scripted([refused(code), refused(code)]);
    await run();
    expect(log).toEqual({ tries: 3, waits: RENAME_RETRY_WAITS_MS.slice(0, 2) });
  });

  it('断られ続けたら、最後のエラーを投げる', async () => {
    const errors = Array.from({ length: RENAME_RETRY_WAITS_MS.length + 1 }, () => refused('EPERM'));
    const { log, run } = scripted(errors);
    await expect(run()).rejects.toBe(errors.at(-1));
    expect(log).toEqual({ tries: errors.length, waits: RENAME_RETRY_WAITS_MS });
  });

  it('待っても直らない失敗は、やり直さない', async () => {
    const error = refused('ENOENT');
    const { log, run } = scripted([error]);
    await expect(run()).rejects.toBe(error);
    expect(log).toEqual({ tries: 1, waits: [] });
  });
});

describe('本物のファイル', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'gimoza-rename-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('保存先を開いているプログラムが閉じれば、同じ保存の中で書き終わる', async () => {
    const target = join(dir, 'world.gimoza');
    await writeFile(target, '前の地図');
    const reader = await open(target, 'r');
    const saving = atomicWrite(nodeFsOps, target, Uint8Array.of(7), 'token');
    setTimeout(() => void reader.close(), 100);
    expect(await saving).toEqual({ ok: true });
    expect([...(await readFile(target))]).toEqual([7]);
    expect(await readdir(dir)).toEqual(['world.gimoza']);
  });
});
