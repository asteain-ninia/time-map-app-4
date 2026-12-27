// 開発と検査のための環境変数を、配布版では読まないこと（B928）。

import { describe, expect, it } from 'vitest';

import { readDevEnv } from './dev-env';

const ALL = {
  SMOKE_TEST: '1',
  E2E_TEST: '1',
  E2E_OFFSCREEN: '1',
  E2E_SAVE_AS_PATH: '/save',
  E2E_OPEN_PATH: '/open',
  ELECTRON_RENDERER_URL: 'http://localhost:5173',
};
const NONE = {
  smokeTest: false,
  e2eTest: false,
  e2eOffscreen: false,
  e2eSaveAsPath: null,
  e2eOpenPath: null,
  rendererUrl: undefined,
};

describe('開発と検査のための環境変数', () => {
  it('開発中は読む', () => {
    expect(readDevEnv(ALL, false)).toEqual({
      smokeTest: true,
      e2eTest: true,
      e2eOffscreen: true,
      e2eSaveAsPath: '/save',
      e2eOpenPath: '/open',
      rendererUrl: 'http://localhost:5173',
    });
    expect(readDevEnv({}, false)).toEqual(NONE);
  });

  it('配布版では 1 つも読まない', () => {
    expect(readDevEnv(ALL, true)).toEqual(NONE);
  });

  it('保存先と開くファイルは E2E_TEST=1 のときだけ読む', () => {
    const env = readDevEnv({ ...ALL, E2E_TEST: undefined }, false);
    expect(env.e2eSaveAsPath).toBeNull();
    expect(env.e2eOpenPath).toBeNull();
  });
});
