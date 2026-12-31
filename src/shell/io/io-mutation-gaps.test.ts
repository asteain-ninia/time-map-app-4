// M6: 保存まわりの検査の穴（条件を反転する変更が既存の検査で落ちなかった所）。
// - 大きさの上限は「上限ちょうどは通る・上限を超えたら断る」。上限の判定を
//   `>` から `>=` へ変える変更を、境目ちょうどの入力で固定する。
// - 読み込みを断る理由の文は、断る種類（版が無い・版が合わない・中身が壊れている）
//   ごとに、その種類の文が届く。一般の失敗の文に落ちないことを固定する。

import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import {
  MSG_INVALID,
  MSG_VERSION_INCOMPATIBLE,
  MSG_VERSION_MISSING,
  PARSE_OUTCOME,
} from '../../domain/persistence/boundary';
import { BASEMAP_ENTRY, MANIFEST_ENTRY } from './entry-paths';
import { loadTmapBytes } from './load';
import { buildTmap, countFeaturesInTmap, readTmap } from './tmap';

const manifest = { histories: [] };
const manifestBytes = strToU8(JSON.stringify(manifest));

describe('readTmap の大きさの上限の境目', () => {
  it('入れ物の大きさが上限ちょうどなら読める', () => {
    const bytes = buildTmap({ manifest, baseMapImage: new Uint8Array([1, 2, 3]) });
    expect(readTmap(bytes, { maxContainerBytes: bytes.length }).ok).toBe(true);
    expect(readTmap(bytes, { maxContainerBytes: bytes.length - 1 }).ok).toBe(false);
  });

  it('エントリの展開後の大きさが上限ちょうどなら読める', () => {
    const bytes = buildTmap({ manifest, baseMapImage: new Uint8Array(40) });
    expect(readTmap(bytes, { maxEntryBytes: 40 }).ok).toBe(true);
    expect(readTmap(bytes, { maxEntryBytes: 39 }).ok).toBe(false);
  });

  it('展開後の合計が上限ちょうどなら読める', () => {
    const bytes = zipSync({
      [MANIFEST_ENTRY]: manifestBytes,
      [BASEMAP_ENTRY]: new Uint8Array(40),
      'assets/attachments/a.png': new Uint8Array(40),
    });
    const total = manifestBytes.length + 80;
    expect(readTmap(bytes, { maxEntryBytes: 1000, maxTotalBytes: total }).ok).toBe(true);
    expect(readTmap(bytes, { maxEntryBytes: 1000, maxTotalBytes: total - 1 }).ok).toBe(false);
  });
});

describe('countFeaturesInTmap の大きさの上限の境目', () => {
  it('入れ物の大きさが上限ちょうどなら数えられる', () => {
    const bytes = buildTmap({ manifest, baseMapImage: new Uint8Array([1, 2, 3]) });
    expect(countFeaturesInTmap(bytes, { maxContainerBytes: bytes.length })).toBe(0);
    expect(countFeaturesInTmap(bytes, { maxContainerBytes: bytes.length - 1 })).toBeNull();
  });

  it('マニフェストの大きさが上限ちょうどなら数えられる', () => {
    const bytes = buildTmap({ manifest, baseMapImage: new Uint8Array([1, 2, 3]) });
    expect(countFeaturesInTmap(bytes, { maxEntryBytes: manifestBytes.length })).toBe(0);
    expect(countFeaturesInTmap(bytes, { maxEntryBytes: manifestBytes.length - 1 })).toBeNull();
  });

  it('マニフェスト以外のエントリが壊れていても数えられる（展開しない）', () => {
    // 背景地図の圧縮データの先頭を壊す。展開すれば例外になる状態にして、「数える側は
    // マニフェストだけ展開する」を固定する。
    const bytes = zipSync({
      [MANIFEST_ENTRY]: manifestBytes,
      [BASEMAP_ENTRY]: new Uint8Array(4096).map((_, i) => i % 251),
    });
    // 2 つ目のエントリ（背景地図）の局所ヘッダから、圧縮された中身の始まりを求める。
    const headers: number[] = [];
    for (let i = 0; i + 4 <= bytes.length; i++) {
      if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 3 && bytes[i + 3] === 4) {
        headers.push(i);
      }
    }
    const header = headers[1];
    if (header === undefined) throw new Error('背景地図のエントリが見つからない');
    const nameLength = bytes[header + 26]! | (bytes[header + 27]! << 8);
    const extraLength = bytes[header + 28]! | (bytes[header + 29]! << 8);
    const payload = header + 30 + nameLength + extraLength;
    const broken = Uint8Array.from(bytes);
    for (let k = 0; k < 8; k++) broken[payload + k] = broken[payload + k]! ^ 0xff;
    expect(countFeaturesInTmap(broken)).toBe(0);
    // 対照: 同じ壊れ方は、全部を展開する readTmap では断られる。
    expect(readTmap(broken).ok).toBe(false);
  });
});

describe('loadTmapBytes が断る理由と文', () => {
  it.each([
    ['版が無い', { histories: [] }, PARSE_OUTCOME.VersionMissing, MSG_VERSION_MISSING],
    ['版が合わない', { version: 'tmap/999', histories: [] }, PARSE_OUTCOME.VersionIncompatible, MSG_VERSION_INCOMPATIBLE],
    ['中身が壊れている', { version: 'tmap/1', nonsense: true }, PARSE_OUTCOME.Invalid, MSG_INVALID],
  ] as const)('%s: その種類の理由と文で断る', (_name, badManifest, outcome, message) => {
    const bytes = zipSync({
      [MANIFEST_ENTRY]: strToU8(JSON.stringify(badManifest)),
      [BASEMAP_ENTRY]: new Uint8Array([1, 2, 3]),
    });
    const res = loadTmapBytes('/d/bad.gimoza', bytes);
    if (res.ok || res.reason === 'cancelled') throw new Error('断られていない');
    expect(res.reason).toBe('invalid');
    expect(res.parse?.outcome).toBe(outcome);
    expect(res.message).toBe(message);
  });
});

describe('自動保存の間隔を変えたときの古いタイマー', () => {
  it('間隔を変え直しても、生きているタイマーは 1 つだけ', async () => {
    const { createAutoSaveScheduler } = await import('./autosave');
    const live = new Map<object, () => void>();
    const timer = {
      setInterval: (callback: () => void) => {
        const handle = {};
        live.set(handle, callback);
        return handle;
      },
      clearInterval: (handle: unknown) => {
        live.delete(handle as object);
      },
    };
    let ticks = 0;
    const scheduler = createAutoSaveScheduler(() => {
      ticks += 1;
    }, timer);
    scheduler.reconfigure(1000);
    scheduler.reconfigure(2000);
    expect(live.size).toBe(1);
    for (const fire of live.values()) fire();
    expect(ticks).toBe(1);
    // 間隔を 0 にしたら、前のタイマーも止まる。
    scheduler.reconfigure(0);
    expect(live.size).toBe(0);
    expect(scheduler.isRunning()).toBe(false);
  });
});
