// 起動しただけで外へ通信しないこと（FR-02、B924）。

import { describe, expect, it, vi } from 'vitest';

import { blockSpellCheckDownloads, disableProxyLookup } from './offline-network';

describe('Electron が自分で行う通信を止める', () => {
  it('プロキシの自動検出を止める', () => {
    const appendSwitch = vi.fn();
    disableProxyLookup({ appendSwitch });
    expect(appendSwitch.mock.calls).toEqual([['no-proxy-server']]);
  });

  it('つづりの検査の辞書の取得先を、通信にならないアドレスにする', () => {
    const setUrl = vi.fn();
    blockSpellCheckDownloads({ setSpellCheckerDictionaryDownloadURL: setUrl });
    expect(setUrl).toHaveBeenCalledTimes(1);
    expect(new URL(String(setUrl.mock.calls[0]?.[0])).protocol).toBe('about:');
  });
});
