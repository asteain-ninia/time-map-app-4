// 検査ごとの一時フォルダ（`%TEMP%` に残さない）。作った検査が `removeAll` で消す。打ち切りや強制終了で残った
// ものを次の実行が片付けるのは、名前の頭が `e2e/stale-userdata.ts` の一覧にあるものだけ。
//
//   const scratch = createScratchDirs('gimoza-xxx-');
//   test.afterEach(scratch.removeAll);

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface ScratchDirs {
  /** 新しい一時フォルダを作る。 */
  readonly make: () => string;
  /**
   * ここまでに作ったものをすべて削除する。Electron を閉じた直後は使用中になっていることがあるので、少し
   * 待って再試行する。
   */
  readonly removeAll: () => void;
}

export function createScratchDirs(prefix: string): ScratchDirs {
  const made: string[] = [];
  return {
    make: () => {
      const dir = mkdtempSync(join(tmpdir(), prefix));
      made.push(dir);
      return dir;
    },
    removeAll: () => {
      for (const dir of made.splice(0)) {
        rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      }
    },
  };
}
