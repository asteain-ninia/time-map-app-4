// 地物の確定結果を照合するため、プロジェクト設定だけを除いて保存内容のハッシュ値を計算する。
import { createHash } from 'node:crypto';

import { serialize, type DomainProject } from '../domain/persistence';

export function savedContentHash(root: DomainProject): string {
  const manifest = serialize(root);
  const { project: _project, ...ui } = manifest.ui;
  void _project;
  return createHash('sha256').update(JSON.stringify({ ...manifest, ui })).digest('hex');
}
