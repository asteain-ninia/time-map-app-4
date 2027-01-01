// U39 / FR-04 unit test (node): the PURE base-map 差し替え seam.
// Covers (task §フェーズ2 seam 単体): valid image → applyReplacement with the swapped
// source + KEPT meta (座標契約 v2) + bytes; a preset project gets the user marker while
// a user project keeps its source; cancel (null) → 無変更; 不正 bytes → 拒否 + notify,
// no apply. The store/dirty/save/display sinks are the caller's — exercised in the
// FileOpsController integration test; here we assert the seam's decision + ports.

import { describe, it, expect, vi } from 'vitest';

import {
  runBasemapReplace,
  REPLACED_BASEMAP_SOURCE,
  BASEMAP_REPLACE_OUTCOME,
  type BasemapReplacePorts,
} from './basemap-replace';
import { BASE_MAP_IMAGE_REJECTION } from '../map/base-map-image-guard';
import { MAX_BASE_MAP_IMAGE_BYTES } from '../../domain/basemap/format';
import { BASEMAP_REPLACE_TEXT } from './strings';
import { BASEMAP_ASPECT_CHOICE } from './basemap-aspect';
import { PRESET_BASEMAP_ID, FULL_WORLD_META } from '../../domain/basemap/index';
import type { BaseMapReference } from '../../domain/persistence/index';

/** A minimal valid PNG header (sig + IHDR w×h) that passes checkBaseMapImageBytes. */
function pngHeaderBytes(widthPx = 4096, heightPx = 2048): Uint8Array {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0); // PNG signature
  b.set([0x00, 0x00, 0x00, 0x0d], 8); // IHDR chunk length (13)
  b.set([0x49, 0x48, 0x44, 0x52], 12); // 'IHDR'
  b.set([(widthPx >>> 24) & 0xff, (widthPx >>> 16) & 0xff, (widthPx >>> 8) & 0xff, widthPx & 0xff], 16);
  b.set([(heightPx >>> 24) & 0xff, (heightPx >>> 16) & 0xff, (heightPx >>> 8) & 0xff, heightPx & 0xff], 20);
  return b;
}

const PRESET_BASEMAP: BaseMapReference = { source: PRESET_BASEMAP_ID, meta: FULL_WORLD_META };
const USER_META = { lonWest: -170, lonEast: 190, latNorth: 85, latSouth: -85 } as const;
const USER_BASEMAP: BaseMapReference = { source: 'derle/world.img', meta: USER_META };

function makePorts(overrides: Partial<BasemapReplacePorts> = {}): {
  ports: BasemapReplacePorts;
  applied: { source: string; meta: unknown; bytes: Uint8Array }[];
  notices: string[];
} {
  const applied: { source: string; meta: unknown; bytes: Uint8Array }[] = [];
  const notices: string[] = [];
  const ports: BasemapReplacePorts = {
    pickImage: async () => ({ ok: true, bytes: pngHeaderBytes() }),
    getBaseMap: () => PRESET_BASEMAP,
    applyReplacement: (next) => {
      applied.push({ ...next });
      return true;
    },
    notify: (m) => notices.push(m),
    ...overrides,
  };
  return { ports, applied, notices };
}

describe('runBasemapReplace — valid image adoption (FR-04)', () => {
  it.each([
    [300, 200, '2:3', 600],
    [400, 200, '1:2', 800],
    [200, 400, null, 0],
  ] as const)('B85: JPEG の %i×%i が回転して描かれるときは、描画時の寸法で確認と補正をする', async (w, h, ratio, target) => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, h >> 8, h, w >> 8, w, 1, 1, 17, 0]);
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', async () => ({ width: h, height: w, close }));
    try {
      const confirmAspect = vi.fn(async () => BASEMAP_ASPECT_CHOICE.Correct);
      const correctImage = vi.fn<NonNullable<BasemapReplacePorts['correctImage']>>(
        async (_bytes, _mime, size) => pngHeaderBytes(size.widthPx, size.heightPx),
      );
      const { ports, applied } = makePorts({
        pickImage: async () => ({ ok: true, bytes }), confirmAspect, correctImage,
      });
      expect(await runBasemapReplace(ports)).toMatchObject({
        status: 'applied', aspect: ratio === null ? 'adequate' : 'corrected', ratioLabel: ratio,
      });
      expect(close).toHaveBeenCalledOnce();
      if (ratio === null) {
        expect(confirmAspect).not.toHaveBeenCalled();
        expect(correctImage).not.toHaveBeenCalled();
        expect(applied[0]!.bytes).toBe(bytes);
      } else {
        expect(confirmAspect).toHaveBeenCalledWith(expect.objectContaining({ widthPx: h, heightPx: w, ratioLabel: ratio }));
        expect(correctImage).toHaveBeenCalledWith(bytes, 'image/jpeg', { widthPx: target, heightPx: w });
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('applies a valid PNG on a PRESET project: user marker source, kept meta, bytes', async () => {
    const bytes = pngHeaderBytes();
    const { ports, applied } = makePorts({ pickImage: async () => ({ ok: true, bytes: bytes }) });

    const outcome = await runBasemapReplace(ports);

    expect(outcome.status).toBe(BASEMAP_REPLACE_OUTCOME.Applied);
    expect(applied).toHaveLength(1);
    // A preset project needs a non-preset source so resolveDisplayedBasemap picks user.
    expect(applied[0]!.source).toBe(REPLACED_BASEMAP_SOURCE);
    // META 保持: the preset carries the full-world equirectangular meta — kept verbatim.
    expect(applied[0]!.meta).toEqual(FULL_WORLD_META);
    // The exact picked bytes are forwarded (no copy / mutation).
    expect(applied[0]!.bytes).toBe(bytes);
  });

  it('KEEPS a user project source AND meta — only the image bytes change (座標契約 v2)', async () => {
    const bytes = pngHeaderBytes();
    const { ports, applied } = makePorts({
      getBaseMap: () => USER_BASEMAP,
      pickImage: async () => ({ ok: true, bytes: bytes }),
    });

    const outcome = await runBasemapReplace(ports);

    expect(outcome.status).toBe(BASEMAP_REPLACE_OUTCOME.Applied);
    // マニフェスト参照は無傷 (swap-basemap.js 同義): the existing user source is preserved.
    expect(applied[0]!.source).toBe('derle/world.img');
    // 投影/範囲維持: the project's own meta is preserved, NOT reset to full-world.
    expect(applied[0]!.meta).toEqual(USER_META);
    expect(applied[0]!.bytes).toBe(bytes);
  });
});

describe('runBasemapReplace — no-op / rejection paths', () => {
  it('cancel leaves everything unchanged, no notify', async () => {
    const { ports, applied, notices } = makePorts({ pickImage: async () => ({ ok: false, reason: 'cancelled' }) });

    const outcome = await runBasemapReplace(ports);

    expect(outcome.status).toBe(BASEMAP_REPLACE_OUTCOME.Cancelled);
    expect(applied).toHaveLength(0); // 無変更
    expect(notices).toHaveLength(0); // a cancel is silent
  });

  it('rejects明白に不正な bytes: notify + no apply (適用前に拒否)', async () => {
    const { ports, applied, notices } = makePorts({
      // Not a PNG / JPEG signature → guard UnknownFormat.
      pickImage: async () => ({ ok: true, bytes: new Uint8Array([1, 2, 3, 4]) }),
    });

    const outcome = await runBasemapReplace(ports);

    expect(outcome.status).toBe(BASEMAP_REPLACE_OUTCOME.Rejected);
    expect(applied).toHaveLength(0); // the project asset is never touched
    expect(notices).toEqual([BASEMAP_REPLACE_TEXT.rejectNotice]); // FR-115 honest reason
  });

  it('B929: 断りの文の上限は、実際の上限と同じ', () => {
    expect(BASEMAP_REPLACE_TEXT.tooLarge).toContain(`${MAX_BASE_MAP_IMAGE_BYTES / (1024 * 1024)} MB`);
  });

  it.each([
    ['too-large', BASE_MAP_IMAGE_REJECTION.TooManyBytes, BASEMAP_REPLACE_TEXT.tooLarge],
    ['read-failed', BASE_MAP_IMAGE_REJECTION.Unreadable, BASEMAP_REPLACE_TEXT.readFailed],
  ] as const)('B929: 主プロセスが %s を返したら、理由を知らせて何も変えない', async (reason, rejection, notice) => {
    const { ports, applied, notices } = makePorts({ pickImage: async () => ({ ok: false, reason }) });

    expect(await runBasemapReplace(ports)).toEqual({
      status: BASEMAP_REPLACE_OUTCOME.Rejected,
      reason: rejection,
    });
    expect(applied).toHaveLength(0);
    expect(notices).toEqual([notice]);
  });

  it('honours an injected checkBytes verdict (guard is the single source)', async () => {
    const applyReplacement = vi.fn(() => true);
    const outcome = await runBasemapReplace({
      pickImage: async () => ({ ok: true, bytes: pngHeaderBytes() }),
      getBaseMap: () => PRESET_BASEMAP,
      applyReplacement,
      checkBytes: () => ({ ok: false, reason: 'badDimensions' }),
    });

    expect(outcome.status).toBe(BASEMAP_REPLACE_OUTCOME.Rejected);
    expect(applyReplacement).not.toHaveBeenCalled();
  });
});

describe('runBasemapReplace — F4 async decode validation (header-valid but undecodable)', () => {
  it('rejects a header-valid image whose bytes do NOT actually decode: no apply, notify', async () => {
    // A truncated PNG passes the sync header guard (signature + IHDR dims) yet fails a
    // real createImageBitmap decode. It must be rejected BEFORE the project asset is
    // mutated, so no downstream save persists a broken base map (task F4 / Codex 規律).
    const applyReplacement = vi.fn(() => true);
    const notices: string[] = [];
    const outcome = await runBasemapReplace({
      pickImage: async () => ({ ok: true, bytes: pngHeaderBytes() }),
      getBaseMap: () => PRESET_BASEMAP,
      applyReplacement,
      notify: (m) => notices.push(m),
      // The sync guard passes; the async decode proves the bytes are NOT decodable.
      decodeProbe: async () => null,
    });

    expect(outcome.status).toBe(BASEMAP_REPLACE_OUTCOME.Rejected);
    if (outcome.status === BASEMAP_REPLACE_OUTCOME.Rejected) {
      expect(outcome.reason).toBe('undecodable');
    }
    expect(applyReplacement).not.toHaveBeenCalled(); // the asset is never touched
    expect(notices).toEqual([BASEMAP_REPLACE_TEXT.rejectNotice]); // FR-115 honest reason
  });

  it('applies when the decode probe PROVES the bytes decode (probe is awaited before apply)', async () => {
    const probeOrder: string[] = [];
    const outcome = await runBasemapReplace({
      pickImage: async () => ({ ok: true, bytes: pngHeaderBytes() }),
      getBaseMap: () => PRESET_BASEMAP,
      applyReplacement: () => probeOrder.push('apply') > 0,
      decodeProbe: async (_bytes, header) => {
        probeOrder.push(`probe:${header.mimeType}`);
        return header;
      },
    });

    expect(outcome.status).toBe(BASEMAP_REPLACE_OUTCOME.Applied);
    // The decode probe runs (with the guard's sniffed MIME) and PRECEDES the apply.
    expect(probeOrder).toEqual(['probe:image/png', 'apply']);
  });

  it('default probe: with a decoder present that THROWS, the image is rejected (real decode gate)', async () => {
    // Exercise the built-in default probe (no injected decodeProbe): a decoder that
    // throws on these bytes must yield a rejection, proving the default actually runs a
    // decode rather than trusting the header.
    const applyReplacement = vi.fn(() => true);
    const createImageBitmap = vi.fn(async () => { throw new Error('decode failed'); });
    vi.stubGlobal('createImageBitmap', createImageBitmap);
    try {
      const outcome = await runBasemapReplace({
        pickImage: async () => ({ ok: true, bytes: pngHeaderBytes() }),
        getBaseMap: () => PRESET_BASEMAP,
        applyReplacement,
      });
      expect(outcome.status).toBe(BASEMAP_REPLACE_OUTCOME.Rejected);
      expect(createImageBitmap).toHaveBeenCalledTimes(1);
      expect(applyReplacement).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('default probe: with NO decoder available (node), it does NOT block (renderer enforces)', async () => {
    // In an environment without createImageBitmap (node/jsdom unit env) the default
    // probe cannot run the decode and so must NOT reject — the real renderer, which has
    // the decoder, is where the gate bites. This keeps the seam usable in node tests.
    const applyReplacement = vi.fn(() => true);
    const outcome = await runBasemapReplace({
      pickImage: async () => ({ ok: true, bytes: pngHeaderBytes() }),
      getBaseMap: () => PRESET_BASEMAP,
      applyReplacement,
    });
    expect(outcome.status).toBe(BASEMAP_REPLACE_OUTCOME.Applied);
    expect(applyReplacement).toHaveBeenCalledTimes(1);
  });
});
