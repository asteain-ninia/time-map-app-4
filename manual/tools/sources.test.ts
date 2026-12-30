import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DATASETS, ensureDataset, readTrackedDataset, sha256Hex, type SourceDataset } from './sources';

describe('見本の元データ（追跡している物）', () => {
  it('sources.ts に書いた追跡している元データは、manual/data/ にあり、SHA-256 が記録と同じ', () => {
    const tracked = Object.values(DATASETS as Record<string, SourceDataset>).filter(
      (d): d is Extract<SourceDataset, { kind: 'tracked' }> => d.kind === 'tracked',
    );
    expect(tracked.length).toBeGreaterThan(0);
    for (const ds of tracked) expect(sha256Hex(readTrackedDataset(ds))).toBe(ds.sha256);
  });

  it('中身が記録の SHA-256 と違えば読まずに断る', () => {
    const dir = mkdtempSync(join(tmpdir(), 'manual-sources-'));
    try {
      writeFileSync(join(dir, 'x.geojson'), '{"type":"FeatureCollection","features":[]}');
      const ds = { kind: 'tracked', fileName: 'x.geojson', sha256: '0'.repeat(64) } as const;
      expect(() => readTrackedDataset(ds, dir)).toThrow(/SHA-256 が記録と違う/);
      expect(() => readTrackedDataset({ ...ds, fileName: 'none.geojson' }, dir)).toThrow(/が無い/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('取り寄せに失敗したら、URL と原因と置き場を出す', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'manual-sources-'));
    try {
      const failing = () =>
        Promise.reject(new TypeError('fetch failed', { cause: new Error('connect ETIMEDOUT') }));
      await expect(
        ensureDataset('ne_110m_admin_0_countries', dir, failing as typeof fetch),
      ).rejects.toThrow(/ne_110m_admin_0_countries\.geojson を取り寄せられない（fetch failed: connect ETIMEDOUT）/);
      await expect(
        ensureDataset('ne_110m_admin_0_countries', dir, failing as typeof fetch),
      ).rejects.toThrow(/ne-v5\.1\.2-ne_110m_admin_0_countries\.geojson に同じ名前で置けば/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
