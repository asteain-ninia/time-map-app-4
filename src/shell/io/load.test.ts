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

  describe('FR-116: 色と背景地図の範囲を検証する', () => {
    const make = () => serialize(richValidProject());
    const fail = (manifest: unknown, pathSuffix?: readonly (string | number)[]) => {
      const result = loadTmapBytes('/d/invalid.gimoza', tmapWithManifest(manifest));
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('正しくない値を開いた');
      expect(result.reason).toBe('invalid');
      if (result.reason !== 'invalid') throw new Error('構造の誤りではない');
      if (pathSuffix !== undefined) {
        expect(result.parse?.outcome).toBe(PARSE_OUTCOME.Invalid);
        if (result.parse?.outcome !== PARSE_OUTCOME.Invalid) throw new Error('構造の誤りではない');
        expect(result.parse.issues.some((i) => JSON.stringify(i.path.slice(-pathSuffix.length)) === JSON.stringify(pathSuffix))).toBe(true);
      }
    };
    it.each(['gridColor', 'gridEmphasisColor'] as const)('%s に読めない文字があると拒否する', (field) => {
      const manifest = make();
      const ui = manifest.ui!;
      const polluted = { ...manifest, ui: { ...ui, project: { ...ui.project, [field]: 'あか' } } };
      fail(polluted, ['project', field]);
    });

    it('カスタムパレットの途中の色を検証する', () => {
      const manifest = make();
      const ui = manifest.ui!;
      fail({ ...manifest, ui: { ...ui, project: { ...ui.project, customPalette: ['#112233', 'あか', '#abcdef'] } } }, ['customPalette', 1]);
    });

    it.each(['あか', '', 'rgb(1,2,3,4,5)', 'var(--unknown)', 'rgb(1 2 3 / var(--alpha))', 'color(foo 1 2 3)', 'color-mix(in srgb, red, wat)'])('面情報の境界色 %s を検証する', (value) => {
      const manifest = make();
      const feature = manifest.histories.flatMap((h) => h.entries.flatMap((e) => e.anchor.snapshot.features))
        .find((f) => f.kind === 'leaf')!;
      expect(feature.kind).toBe('leaf');
      Object.assign(feature.color, { borderColor: value });
      fail(manifest, ['color', 'borderColor']);
    });

    for (const kind of ['leaf', 'aggregate', 'point', 'line'] as const) {
      const fields = kind === 'leaf' || kind === 'aggregate'
        ? ['fillColor', 'selectedColor', 'borderColor'] as const
        : ['fillColor', 'selectedColor'] as const;
      for (const field of fields) {
        it.each(['あか', 'red', '#abc', '#11223344', 'rgb(1, 2, 3)'])(`${kind} の ${field} が6桁のRGBでない: %s`, (value) => {
          const manifest = make();
          const feature = manifest.histories.flatMap((h) => h.entries.flatMap((e) => e.anchor.snapshot.features))
            .find((f) => f.kind === kind)!;
          expect(feature.kind).toBe(kind);
          Object.assign(feature.color, { [field]: value });
          fail(manifest, ['color', field]);
        });
      }
    }

    it('色だけの誤りが多くても、件数の上限で検査を止める', () => {
      const manifest = make();
      const result = loadTmapBytes('/d/invalid.gimoza', tmapWithManifest({
        ...manifest,
        ui: { project: { ...manifest.ui.project, customPalette: Array.from({ length: 500 }, () => 'あか') } },
      }));
      expect(result.ok).toBe(false);
      if (result.ok || result.reason !== 'invalid' || result.parse?.outcome !== PARSE_OUTCOME.Invalid) throw new Error('色の誤りを拒否しない');
      expect(result.parse.issues).toHaveLength(MAX_PARSE_ISSUES);
      expect(result.parse.issues[0]?.path).toEqual(['ui', 'project', 'customPalette', 0]);
      expect(result.parse.issues.at(-1)?.path).toEqual(['ui', 'project', 'customPalette', MAX_PARSE_ISSUES - 1]);
    });

    it.each(['rgba(1,2,3,0.5)', 'hsl(0, 100%, 50%)', 'transparent', 'currentColor', 'oklch(0.7 0.1 60)', 'color-mix(in srgb, red, blue)'])('色として解釈できても6桁のRGBでない境界色 %s は断る', (color) => {
      const manifest = make();
      const feature = manifest.histories.flatMap((h) => h.entries.flatMap((e) => e.anchor.snapshot.features))
        .find((f) => f.kind === 'leaf')!;
      Object.assign(feature.color, { borderColor: color });
      fail(manifest, ['color', 'borderColor']);
    });

    it.each(['#abcdef', '#ABCDEF', '#010203', '#000000'])('6桁のRGB %s はすべての色欄で変えずに読み込む', (color) => {
      const manifest = make();
      for (const feature of manifest.histories.flatMap((h) => h.entries.flatMap((e) => e.anchor.snapshot.features))) {
        Object.assign(feature.color, { fillColor: color, selectedColor: color });
        if (feature.kind === 'leaf' || feature.kind === 'aggregate') {
          Object.assign(feature.color, { borderColor: color });
        }
      }
      Object.assign(manifest.ui.project, { gridColor: color, gridEmphasisColor: color, customPalette: [color] });
      const result = loadTmapBytes('/d/colors.gimoza', tmapWithManifest(manifest));
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('色を拒否した');
      expect(result.manifest).toEqual(manifest);
    });

    const bad = [
      { lonWest: -180, lonEast: 180, latNorth: -20, latSouth: 20 },
      { lonWest: -180, lonEast: 180, latNorth: 91, latSouth: -90 },
      { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -91 },
      { lonWest: -180, lonEast: 180, latNorth: 0, latSouth: 0 },
      { lonWest: 170, lonEast: -170, latNorth: 10, latSouth: -10 },
      { lonWest: 1, lonEast: 1, latNorth: 90, latSouth: -90 },
      { lonWest: -180, lonEast: 181, latNorth: 90, latSouth: -90 },
    ] as const;
    it.each(bad)('背景地図の範囲が成立しない: %j', (meta) => {
      const manifest = make();
      fail({ ...manifest, baseMap: { ...manifest.baseMap, meta } });
    });

    const good = [
      { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 },
      { lonWest: 170, lonEast: 190, latNorth: 10, latSouth: -10 },
      { lonWest: -200, lonEast: -100, latNorth: 90, latSouth: -90 },
      { lonWest: -170, lonEast: 190, latNorth: 85, latSouth: -85 },
    ] as const;
    it.each(good)('背景地図の範囲を正しく保存・復元する: %j', (meta) => {
      const manifest = make();
      const material = { ...manifest, baseMap: { ...manifest.baseMap, meta } };
      const result = loadTmapBytes('/d/valid.gimoza', tmapWithManifest(material));
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('正しい範囲を断った');
      expect(result.manifest.baseMap.meta).toEqual(meta);
    });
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
    if (!bad.ok) expect(bad.reason).not.toBe('cancelled');
    if (!bad.ok && bad.reason !== 'cancelled') expect(bad.parse?.outcome).toBe(PARSE_OUTCOME.Invalid);
  });

  it('a corrupt ZIP returns a rejection, does not throw (受け入れ基準5)', () => {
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
