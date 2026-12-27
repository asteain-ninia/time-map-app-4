// U15 受け入れ基準5: 読込データは必ず U14 の Zod 検証を通る。スキーマ不一致/
// バージョン不一致/破損/必須エントリ欠落は成功結果でなく拒否理由を返す（互換
// マイグレーションは行わない）。

import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { manifestToProject, projectsEqual, serialize } from '../../domain/persistence/serialize';
import { asFeatureId, asVertexId } from '../../domain/ids';
import { timePointYearMonthDay } from '../../domain/time/time-point';
import { richValidProject } from '../../domain/persistence/fixtures';
import { MAX_PARSE_ISSUES, PARSE_OUTCOME } from '../../domain/persistence/boundary';
import { BASEMAP_ENTRY, MANIFEST_ENTRY } from './entry-paths';
import { buildTmap } from './tmap';
import { loadTmapBytes } from './load';

const baseMap = new Uint8Array([1, 2, 3]);

/** Build a .gimoza whose manifest entry is the given arbitrary JSON value. */
function tmapWithManifest(manifest: unknown): Uint8Array {
  return zipSync({
    [MANIFEST_ENTRY]: new TextEncoder().encode(JSON.stringify(manifest)),
    [BASEMAP_ENTRY]: baseMap,
  });
}

describe('loadTmapBytes routes through the Zod boundary (受け入れ基準5)', () => {
  it('a valid .gimoza loads and returns the typed manifest + assets', () => {
    const manifest = serialize(richValidProject());
    const bytes = buildTmap({ manifest, baseMapImage: baseMap });
    const res = loadTmapBytes('/d/world.gimoza', bytes);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.path).toBe('/d/world.gimoza');
    expect(res.manifest).toEqual(manifest);
    expect(Array.from(res.baseMapImage)).toEqual(Array.from(baseMap));
  });

  it('B925: 深く入れ子にした下位領域の一覧（childIds）は、画面の側へ渡さない', () => {
    const manifest = serialize(richValidProject());
    const depth = 5_000;
    const text = JSON.stringify(manifest).replace(
      '"kind":"aggregate",',
      `"kind":"aggregate","childIds":${'['.repeat(depth)}${']'.repeat(depth)},`,
    );
    expect(text).toContain('"childIds":[[');
    const res = loadTmapBytes('/d/deep.gimoza', zipSync({
      [MANIFEST_ENTRY]: new TextEncoder().encode(text),
      [BASEMAP_ENTRY]: baseMap,
    }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.manifest).toEqual(manifest);
  });

  it('B926: 誤りが大量にあるファイルは、途中で検査をやめて断る', () => {
    const manifest = { ...(serialize(richValidProject()) as object), histories: new Array(200_000).fill(0) };
    const res = loadTmapBytes('/d/broken.gimoza', tmapWithManifest(manifest));
    expect(res.ok).toBe(false);
    if (res.ok || res.reason !== 'invalid' || res.parse?.outcome !== PARSE_OUTCOME.Invalid) {
      throw new Error('形の誤りとして断る');
    }
    const { issues } = res.parse;
    expect(issues.length).toBe(MAX_PARSE_ISSUES);
    expect(issues[0]?.path).toEqual(['histories', 0]);
  });

  it('B465: 共有解除の選択用の対応を .gimoza で往復し、不正な自己対応は断る', () => {
    const base = richValidProject();
    const project = {
      ...base,
      selectionRenames: [{
        ownerFeatureId: asFeatureId('owner-before'), at: timePointYearMonthDay(1200,6,3),
        from: asVertexId('former'), to: asVertexId('detached'),
      }],
    };
    // 保存後に所有者の全履歴を消した場合も対応の番号を別の角には再採番しないため、
    // この記録は履歴の外に残り得る。ZIP はその値を落とさず戻す。
    const manifest = serialize(project);
    expect(manifest.snapMarks).toEqual(serialize(base).snapMarks);
    const result = loadTmapBytes('/d/selection.gimoza',buildTmap({manifest,baseMapImage:baseMap}));
    if (!result.ok) throw new Error(result.reason);
    expect(projectsEqual(manifestToProject(result.manifest),project)).toBe(true);
    expect(result.manifest.selectionRenames).toEqual(manifest.selectionRenames);
    expect(serialize(base).selectionRenames).toBeUndefined();
    const mark=manifest.selectionRenames![0]!;
    const bad=loadTmapBytes('/d/bad.gimoza',tmapWithManifest({
      ...manifest,selectionRenames:[{...mark,to:mark.from}],
    }));
    expect(bad.ok).toBe(false);
    if (!bad.ok && bad.reason !== 'cancelled') expect(bad.parse?.outcome).toBe(PARSE_OUTCOME.Invalid);
  });

  it('a schema-mismatch manifest is REJECTED (invalid), not returned (受け入れ基準5)', () => {
    // Correct version, but body is structurally wrong (histories missing etc.).
    const bytes = tmapWithManifest({ version: 'tmap/1', nonsense: true });
    const res = loadTmapBytes('/d/bad.gimoza', bytes);
    expect(res.ok).toBe(false);
    if (res.ok || res.reason === 'cancelled') return;
    expect(res.reason).toBe('invalid');
    expect(res.parse?.outcome).toBe(PARSE_OUTCOME.Invalid);
    expect(res.message.length).toBeGreaterThan(0);
  });

  it('a version-mismatch manifest is REJECTED, never migrated (受け入れ基準5)', () => {
    const bytes = tmapWithManifest({ version: 'tmap/999', histories: [] });
    const res = loadTmapBytes('/d/old.gimoza', bytes);
    expect(res.ok).toBe(false);
    if (res.ok || res.reason === 'cancelled') return;
    expect(res.reason).toBe('invalid');
    expect(res.parse?.outcome).toBe(PARSE_OUTCOME.VersionIncompatible);
  });

  it('a missing-version manifest is REJECTED', () => {
    const bytes = tmapWithManifest({ histories: [] });
    const res = loadTmapBytes('/d/x.gimoza', bytes);
    expect(res.ok).toBe(false);
    if (res.ok || res.reason === 'cancelled') return;
    expect(res.parse?.outcome).toBe(PARSE_OUTCOME.VersionMissing);
  });

  it('a corrupt ZIP returns a rejection, does not throw (受け入れ基準5)', () => {
    expect(() => loadTmapBytes('/d/x.gimoza', new Uint8Array([0, 1, 2]))).not.toThrow();
    const res = loadTmapBytes('/d/x.gimoza', new Uint8Array([0, 1, 2]));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('corrupt');
  });

  it('大きすぎるだけのファイルは、壊れたと言わず読み取りの失敗にする（B596）', () => {
    const bytes = zipSync({ [MANIFEST_ENTRY]: new Uint8Array([1]) });
    // 中央ディレクトリ（PK 01 02）の「展開後の大きさ」を 1 GiB と書き替える。
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = 0;
    while (view.getUint32(at, true) !== 0x02014b50) at += 1;
    view.setUint32(at + 24, 1024 * 1024 * 1024, true);
    const res = loadTmapBytes('/d/x.gimoza', bytes);
    expect(res).toMatchObject({ ok: false, reason: 'read-failed' });
    expect(!res.ok && res.reason !== 'cancelled' && res.message).toContain('大きすぎます');
  });

  it('a .gimoza missing the manifest entry returns a rejection', () => {
    const bytes = zipSync({ [BASEMAP_ENTRY]: baseMap });
    const res = loadTmapBytes('/d/x.gimoza', bytes);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('corrupt');
  });
});
