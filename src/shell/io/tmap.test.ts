// U15 受け入れ基準1: .gimoza (ZIP) の往復 — manifest と base-map が欠落・破損なく往復できること。
// エントリパスの規約が 1 か所に集約されていること。添付画像の領域は持たない（FR-98 の改定〔
// 2026-11-03〕で地物の資料の本文は本アプリの外が正本になった）。

import { strFromU8, strToU8, unzipSync, Zip, ZipPassThrough, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { serialize } from '../../domain/persistence/serialize';
import { richValidProject } from '../../domain/persistence/fixtures';
import { BASEMAP_ENTRY, MANIFEST_ENTRY } from './entry-paths';
import {
  buildTmap,
  buildTmapAsync,
  countFeaturesInTmap,
  countManifestFeatures,
  deflateInThreadPool,
  readTmap,
} from './tmap';

const baseMap = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]); // PNG-ish bytes

describe('tmap ZIP round-trip', () => {
  it('round-trips the manifest and the base-map (受け入れ基準1)', () => {
    const manifest = serialize(richValidProject());
    const zip = buildTmap({ manifest, baseMapImage: baseMap });

    const read = readTmap(zip);
    expect(read.ok).toBe(true);
    if (!read.ok) return;

    // manifest survives as the same structural value (version先頭含む).
    expect(read.contents.manifest).toEqual(manifest);
    // base-map bytes intact.
    expect(Array.from(read.contents.baseMapImage)).toEqual(Array.from(baseMap));
    // 書くのはこの 2 つだけ（添付の領域は無い）。
    expect(Object.keys(unzipSync(zip)).sort()).toEqual([BASEMAP_ENTRY, MANIFEST_ENTRY].sort());
  });

  it('ほかのエントリは読み飛ばし、書き直すと残らない', () => {
    const manifest = serialize(richValidProject());
    const withExtra = zipSync({
      [MANIFEST_ENTRY]: new TextEncoder().encode(JSON.stringify(manifest)),
      [BASEMAP_ENTRY]: baseMap,
      'assets/attachments/attach-1.png': new Uint8Array([9, 8, 7]),
    });
    const read = readTmap(withExtra);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.contents.manifest).toEqual(manifest);
    expect(Object.keys(read.contents).sort()).toEqual(['baseMapImage', 'manifest']);
    const rewritten = buildTmap(read.contents);
    expect(Object.keys(unzipSync(rewritten)).sort()).toEqual(
      [BASEMAP_ENTRY, MANIFEST_ENTRY].sort(),
    );
  });
});

describe('entry-path convention is the single source of truth (受け入れ基準1)', () => {
  it('a ZIP whose manifest was written at a NON-standard path is rejected (proves both sides share one path)', () => {
    // Writer used the wrong manifest path; reader (using MANIFEST_ENTRY) cannot find it.
    const zip = zipSync({
      'wrong-manifest.json': new Uint8Array([1, 2, 3]),
      [BASEMAP_ENTRY]: baseMap,
    });
    const read = readTmap(zip);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.reason).toBe('missing-entry');
    if (read.reason !== 'missing-entry') return;
    expect(read.entry).toBe(MANIFEST_ENTRY);
  });
});

describe('readTmap rejects corrupt / incomplete inputs (受け入れ基準5)', () => {
  it('returns corrupt (not throw) for non-ZIP bytes', () => {
    const read = readTmap(new Uint8Array([0, 1, 2, 3, 4]));
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.reason).toBe('corrupt');
  });

  it('returns missing-entry when the base-map entry is absent', () => {
    const zip = zipSync({ [MANIFEST_ENTRY]: new Uint8Array([123, 125]) }); // "{}"
    const read = readTmap(zip);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.reason).toBe('missing-entry');
    if (read.reason !== 'missing-entry') return;
    expect(read.entry).toBe(BASEMAP_ENTRY);
  });

  // B495: 画面にそのまま出る理由なので、部品の英語（invalid zip data / Unexpected token …）を混ぜない。
  it.each([
    ['ZIP でない', () => new Uint8Array([0, 1, 2, 3, 4])],
    ['途中で切れた ZIP', () => {
      const zip = buildTmap({ manifest: { a: 1 }, baseMapImage: new Uint8Array(64) });
      return zip.slice(0, zip.length - 30);
    }],
    ['中身の JSON が壊れている', () =>
      zipSync({ [MANIFEST_ENTRY]: strToU8('{ not json'), [BASEMAP_ENTRY]: new Uint8Array([1]) })],
  ] as const)('%s: 理由は日本語だけで言う', (_name, bytes) => {
    const read = readTmap(bytes());
    if (read.ok) throw new Error('expected a rejection');
    expect(read.reason).toBe('corrupt');
    expect(read.message).toMatch(/[ぁ-ん]/);
    expect(read.message).not.toMatch(/[A-Za-z]/);
  });

  it('名前の途中で UTF-8 が切れたら、文字を置き換えて開いたり世代の地物数を出したりしない', () => {
    const project = richValidProject();
    const manifest = serialize({ ...project, baseMap: { ...project.baseMap, source: '国' } });
    const [prefix, suffix] = JSON.stringify(manifest).split('"source":"国"');
    // 「国」の最後の 1 バイトだけが欠け、引用符と残りの記録は残った。
    const zip = zipSync({
      [MANIFEST_ENTRY]: Uint8Array.of(
        ...strToU8(`${prefix!}"source":"国`).slice(0, -1),
        ...strToU8(`"${suffix!}`),
      ),
      [BASEMAP_ENTRY]: baseMap,
    });
    const original = zip.slice();
    expect.soft(readTmap(zip)).toMatchObject({ ok: false, reason: 'corrupt' });
    expect.soft(countFeaturesInTmap(zip)).toBeNull();
    expect(zip).toEqual(original);
  });

  it('名前に書かれた置換文字そのものは読み戻せる', () => {
    const manifest = { name: '国�' };
    const zip = buildTmap({ manifest, baseMapImage: baseMap });
    expect(readTmap(zip)).toMatchObject({ ok: true, contents: { manifest } });
  });

  it.each([MANIFEST_ENTRY, BASEMAP_ENTRY])('%s の中身が 1 バイト変わったら、JSON を読めても破損を知らせる', (entry) => {
    const manifest = strToU8('{"histories":[],"name":"ABC"}');
    const zip = zipSync({
      [MANIFEST_ENTRY]: manifest,
      [BASEMAP_ENTRY]: baseMap,
    }, { level: 0, comment: 'gimoza' });
    // 圧縮していないので中身の位置が分かる。名前の B を C に、または画像の先頭を変更する。
    const bytes = Buffer.from(zip);
    const offset = entry === MANIFEST_ENTRY ? bytes.indexOf('ABC') + 1 : bytes.indexOf(baseMap);
    expect(offset).toBeGreaterThan(0);
    bytes[offset] = bytes[offset]! ^ 1;
    const original = Uint8Array.from(bytes);
    expect.soft(readTmap(bytes)).toMatchObject({ ok: false, reason: 'corrupt' });
    expect.soft(countFeaturesInTmap(bytes)).toBe(entry === MANIFEST_ENTRY ? null : 0);
    expect(Uint8Array.from(bytes)).toEqual(original);
  });

  it.each([
    ['署名', 0],
    ['圧縮方法', 8],
    ['CRC', 14],
    ['圧縮後の長さ', 18],
    ['展開後の長さ', 22],
    ['名前', 30],
    ['末尾の一覧の長さ', -10],
  ] as const)('ZIP の%sが壊れていたら、展開できても開かず、地物数も出さない', (_, offset) => {
    const zip = buildTmap({ manifest: serialize(richValidProject()), baseMapImage: baseMap });
    const at = offset < 0 ? zip.length + offset : offset;
    zip[at] = zip[at]! ^ 1;
    const original = zip.slice();
    expect(readTmap(zip)).toMatchObject({ ok: false, reason: 'corrupt' });
    expect(countFeaturesInTmap(zip)).toBeNull();
    expect(zip).toEqual(original);
  });

  it('CRC と長さをデータの後に書いた ZIP も読み戻せる', () => {
    const parts: Uint8Array[] = [];
    const zip = new Zip((error, chunk) => {
      if (error) throw error;
      parts.push(chunk);
    });
    const manifest = { histories: [] };
    for (const [name, data] of [
      [MANIFEST_ENTRY, strToU8(JSON.stringify(manifest))],
      [BASEMAP_ENTRY, baseMap],
    ] as const) {
      const entry = new ZipPassThrough(name);
      zip.add(entry);
      entry.push(data, true);
    }
    zip.end();
    const bytes = Uint8Array.from(Buffer.concat(parts));
    expect(readTmap(bytes)).toEqual({ ok: true, contents: { manifest, baseMapImage: baseMap } });
    expect(countFeaturesInTmap(bytes)).toBe(0);

    const descriptor = Buffer.from(bytes).indexOf(Buffer.from([0x50, 0x4b, 0x07, 0x08]));
    expect(descriptor).toBeGreaterThan(0);
    bytes[descriptor + 4] = bytes[descriptor + 4]! ^ 1;
    expect(readTmap(bytes)).toMatchObject({ ok: false, reason: 'corrupt' });
    expect(countFeaturesInTmap(bytes)).toBeNull();
  });

  it('returns corrupt when the manifest JSON is malformed', () => {
    const zip = zipSync({
      [MANIFEST_ENTRY]: new Uint8Array([0x7b, 0x21]), // "{!" — invalid JSON
      [BASEMAP_ENTRY]: baseMap,
    });
    const read = readTmap(zip);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.reason).toBe('corrupt');
  });
});

// Codex 全体レビュー MED — サイズ上限 (container / zip-bomb) の回帰ロック。
describe('readTmap size caps (Codex MED)', () => {
  it('rejects a container larger than the cap without unzipping', () => {
    const big = new Uint8Array(64);
    const res = readTmap(big, { maxContainerBytes: 32 });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('too-large');
    expect(res.message).toContain('大きすぎます');
  });

  it('rejects an entry whose EXPANDED size exceeds the cap (zip-bomb guard)', () => {
    const bytes = buildTmap({
      manifest: { v: 1 },
      baseMapImage: new Uint8Array(100), // expands to 100 bytes > cap 10
    });
    const res = readTmap(bytes, { maxEntryBytes: 10 });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('too-large');
    expect(res.message).toContain('大きすぎます');
  });

  it('caps leave a normal round-trip untouched (default caps)', () => {
    const bytes = buildTmap({
      manifest: { v: 1 },
      baseMapImage: new Uint8Array([9, 9]),
    });
    const res = readTmap(bytes);
    expect(res.ok).toBe(true);
  });
});

describe('読み込む ZIP の項目の名前', () => {
  const manifest = new TextEncoder().encode('{"version":"tmap/1"}');

  it('フォルダの外を指す名前・絶対パス・__proto__ の項目があっても、決まった 2 つだけを取り出す', () => {
    const zipped = zipSync({
      '../../evil.txt': new Uint8Array([1]),
      'C:/Windows/evil.txt': new Uint8Array([2]),
      'xxprotoxx': new Uint8Array([3]),
      [MANIFEST_ENTRY]: manifest,
      [BASEMAP_ENTRY]: new Uint8Array([9]),
    });
    // zipSync は `__proto__` という名前を書けないので、同じ長さの名前を後から書き替える。
    const patched = Buffer.from(Buffer.from(zipped).toString('latin1').replaceAll('xxprotoxx', '__proto__'), 'latin1');
    const res = readTmap(new Uint8Array(patched));
    expect(res).toEqual({ ok: true, contents: { manifest: { version: 'tmap/1' }, baseMapImage: new Uint8Array([9]) } });
  });
});

// GPT-5.6 Sol レビュー #2 — 展開後「合計」サイズ上限(個別には通る複数エントリの合算 OOM 封鎖)。
describe('readTmap total-size cap (Sol review #2)', () => {
  it('rejects when the SUMMED expanded size exceeds the total cap', () => {
    // 本アプリが書き込まない余計なエントリも合計に数える（読み飛ばすエントリでも展開コストが
    // かかるので、上限から外さない）。
    const bytes = zipSync({
      [MANIFEST_ENTRY]: new TextEncoder().encode('{"v":1}'),
      [BASEMAP_ENTRY]: new Uint8Array(40),
      'assets/attachments/a.png': new Uint8Array(40),
      'assets/attachments/b.png': new Uint8Array(40),
    });
    // Each entry is well under the per-entry cap (60) but the sum exceeds 100.
    const res = readTmap(bytes, { maxEntryBytes: 60, maxTotalBytes: 100 });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('too-large');
    expect(res.message).toContain('合計');
  });
});

describe('buildTmap が書く ZIP の形（B24）', () => {
  /** 末尾の一覧から、エントリごとの値と、指す先にある前のヘッダーの値を読む。 */
  function headersOf(zip: Uint8Array): {
    name: string;
    central: readonly number[];
    local: readonly number[];
    localSignature: number;
  }[] {
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    const end = zip.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    const count = view.getUint16(end + 10, true);
    let at = view.getUint32(end + 16, true);
    expect(at + view.getUint32(end + 12, true)).toBe(end);
    return Array.from({ length: count }, () => {
      const nameLength = view.getUint16(at + 28, true);
      const offset = view.getUint32(at + 42, true);
      // CRC・圧縮後のサイズ・展開後のサイズ。
      const values = (base: number): number[] => [0, 4, 8].map((d) => view.getUint32(base + d, true));
      const header = {
        name: strFromU8(zip.subarray(at + 46, at + 46 + nameLength)),
        central: values(at + 16),
        local: values(offset + 14),
        localSignature: view.getUint32(offset, true),
      };
      at += 46 + nameLength;
      return header;
    });
  }

  it('CRC とサイズを、エントリの前のヘッダーと末尾の一覧の両方に書く', () => {
    const manifest = { name: '出界の国々' };
    const zip = buildTmap({ manifest, baseMapImage: strToU8('123456789') });
    const headers = headersOf(zip);
    expect(headers.map((h) => h.name)).toEqual([MANIFEST_ENTRY, BASEMAP_ENTRY]);
    for (const h of headers) {
      expect(h.localSignature).toBe(0x04034b50);
      expect(h.local).toEqual(h.central);
    }
    // 展開後のサイズは文字数ではなく UTF-8 のバイト数である。
    expect(headers[0]!.central[2]).toBe(strToU8(JSON.stringify(manifest)).length);
    // CRC-32 の検査値（"123456789"）。
    expect(headers[1]!.central[0]).toBe(0xcbf43926);
    expect(headers[1]!.central[2]).toBe(9);
  });

  it('空の画像、日本語の名前、数 MB の画像を、欠けずに読み戻せる', () => {
    const large = new Uint8Array(3_000_000);
    for (let i = 0; i < large.length; i++) large[i] = (i * 2654435761) >>> 24;
    const manifest = { histories: [], name: '𠮷野の国「出」' };
    for (const baseMapImage of [new Uint8Array(), baseMap, large]) {
      const res = readTmap(buildTmap({ manifest, baseMapImage }));
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.contents.manifest).toEqual(manifest);
      expect(Buffer.compare(res.contents.baseMapImage, baseMapImage)).toBe(0);
    }
  });

  it('同期でも別スレッドの圧縮でも、同じ入力からは同じバイト列を返す', async () => {
    const contents = { manifest: serialize(richValidProject()), baseMapImage: baseMap };
    const expected = buildTmap(contents);
    expect(buildTmap(contents)).toEqual(expected);
    const { manifest, baseMapImage } = contents;
    expect(await buildTmapAsync({ manifestJson: JSON.stringify(manifest), baseMapImage }, deflateInThreadPool)).toEqual(expected);
  });

});

// Sol レビュー2周目 #1 — サイズ宣言を書き換えたファイルでも実測値で打ち切れること。旧実装
// (unzipSync) は宣言値でしか制御できず、宣言を小さく書き換えたエントリの展開量を制限できなかった。
// streaming 化後は実際の出力バイト数で中断する。Sol レビュー3周目 #2/#4 の退行防止 — unzipSync
// 版が完全性 (切り詰め ZIP) とプレフィックス付き・非 ZIP を正しく扱うこと (2周目の streaming 版で
// 退行したため revert)。
describe('readTmap completeness + ZIP tolerance (Sol round-3 #2/#4)', () => {
  it('a TRUNCATED archive (cut before the central directory) is rejected, not read with dropped entries', () => {
    const full = buildTmap({
      manifest: { v: 1 },
      baseMapImage: new Uint8Array([1, 2, 3]),
    });
    // Cut off the tail (central directory + EOCD). unzipSync needs the central
    // directory to enumerate entries, so a truncated container is corrupt — never a
    // silently-partial project that a later save would persist with lost entries.
    const truncated = full.slice(0, Math.floor(full.length / 2));
    const res = readTmap(truncated);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('corrupt');
  });

  it('a full, honest archive round-trips (non-regression for the revert)', () => {
    const bytes = buildTmap({
      manifest: { v: 1 },
      baseMapImage: new Uint8Array(500),
    });
    const res = readTmap(bytes, { maxEntryBytes: 1000 });
    expect(res.ok).toBe(true);
  });
});

// --- 増分 8D: 世代の一覧の「地物数」 ---------------------------------------------

describe('countFeaturesInTmap / countManifestFeatures（増分 8D）', () => {
  it('全部の歴史・全部の錨に出てくる地物 ID の種類を数える（同じ地物は 1 回）', () => {
    const manifest = {
      histories: [
        {
          entries: [
            { anchor: { snapshot: { features: [{ id: 'a' }, { id: 'b' }] } } },
            { anchor: { snapshot: { features: [{ id: 'a' }] } } },
          ],
        },
        { entries: [{ anchor: { snapshot: { features: [{ id: 'c' }] } } }] },
      ],
    };
    expect(countManifestFeatures(manifest)).toBe(3);
    expect(countManifestFeatures({ histories: [] })).toBe(0);
  });

  it('形が違えば null（一覧はその行の地物数を「—」にする）', () => {
    for (const bad of [null, 3, {}, { histories: 'x' }, { histories: [{ entries: 1 }] }]) {
      expect(countManifestFeatures(bad)).toBeNull();
    }
  });

  it('保存ファイルから数える。マニフェスト以外は展開しない', () => {
    const bytes = buildTmap({
      manifest: serialize(richValidProject()),
      baseMapImage: baseMap,
    });
    const counted = countFeaturesInTmap(bytes);
    expect(counted).toBe(countManifestFeatures(serialize(richValidProject())));
    expect(counted).toBeGreaterThan(0);
  });

  it('壊れた ZIP・マニフェストの無い ZIP・大きすぎる入れ物は null（例外にしない）', () => {
    expect(countFeaturesInTmap(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(countFeaturesInTmap(zipSync({ [BASEMAP_ENTRY]: baseMap }))).toBeNull();
    const ok = buildTmap({ manifest: serialize(richValidProject()), baseMapImage: baseMap });
    expect(countFeaturesInTmap(ok, { maxContainerBytes: 10 })).toBeNull();
  });
});
