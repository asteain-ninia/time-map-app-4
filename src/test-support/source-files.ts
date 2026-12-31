// 検査が実装のソースを走査するときの、ファイルの列挙。

import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/** `dir` の下にある .ts と .tsx の全部（下のフォルダも含む）。 */
export function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.isFile() && /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}
