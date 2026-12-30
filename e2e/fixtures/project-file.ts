// 検査で開く .gimoza を、その検査の出力フォルダへ書く。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from '@playwright/test';

import { serialize, type DomainProject } from '../../src/domain/persistence';
import { buildTmap } from '../../src/shell/io/tmap';
import { buildEmptyProject } from '../../src/ui/file-ops/save-context';

/** 空のプロジェクトに `parts` を載せて `fileName` へ書き、絶対パスを返す。 */
export function writeProjectFile(fileName: string, parts: Partial<DomainProject>): string {
  const path = test.info().outputPath(fileName);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({ ...buildEmptyProject(), ...parts }),
    baseMapImage: new Uint8Array(),
  }));
  return path;
}
