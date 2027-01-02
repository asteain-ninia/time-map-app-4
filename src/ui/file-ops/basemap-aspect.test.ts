// G-10: 背景地図の縦横比の判定・問い・差し替えの手続きへのつなぎ。

import { describe, expect, it, vi } from 'vitest';

import { FULL_WORLD_META, PRESET_BASEMAP_ID } from '../../domain/basemap/index';

import {
  BASEMAP_ASPECT_CHOICE,
  BasemapAspectPromptStore,
  aspectRatioLabel,
  basemapAspectQuestion,
  correctShiftAxis,
  padImageToTarget,
  type BasemapAspectChoice,
} from './basemap-aspect';
import { BASEMAP_ASPECT_STRINGS } from './strings';
import {
  BASEMAP_REPLACE_OUTCOME,
  basemapReplaceResultText,
  runBasemapReplace,
  type BasemapReplacePorts,
} from './basemap-replace';

describe('aspectRatioLabel', () => {
  it('約分して小さな整数になれば「3:2」', () => {
    expect(aspectRatioLabel(300, 200)).toBe('3:2');
    expect(aspectRatioLabel(4096, 2048)).toBe('2:1');
    expect(aspectRatioLabel(1600, 900)).toBe('16:9');
  });
  it('約分しても大きな数なら小数の比', () => {
    expect(aspectRatioLabel(1366, 768)).toBe('1.78:1');
  });
});

describe('basemapAspectQuestion（判定は decideBasemapReplacement の 1 本）', () => {
  it('2:1（許し幅の内）なら聞かない', () => {
    expect(basemapAspectQuestion({ widthPx: 4096, heightPx: 2048 })).toBeNull();
    expect(basemapAspectQuestion({ widthPx: 3601, heightPx: 1800 })).toBeNull();
  });
  it('3:2 なら補正できる問い（補正後は縦をそのまま、横を 2 倍）', () => {
    expect(basemapAspectQuestion({ widthPx: 300, heightPx: 200 })).toEqual({
      widthPx: 300,
      heightPx: 200,
      ratioLabel: '3:2',
      correctable: true,
      corrected: { widthPx: 400, heightPx: 200 },
    });
  });
  it('第247 G2: 元の総画素数が範囲内でも余白を足すと上限を超えるときは補正不可',()=>{
    expect(basemapAspectQuestion({widthPx:10000,heightPx:10000})).toEqual({
      widthPx:10000,heightPx:10000,ratioLabel:'1:1',correctable:false,correctionTooLarge:true,corrected:null,
    });
    expect(basemapAspectQuestion({widthPx:8192,heightPx:8192})).toMatchObject({correctable:true});
  });
  it('離れすぎていれば補正できない問い', () => {
    expect(basemapAspectQuestion({ widthPx: 1000, heightPx: 100 })).toMatchObject({
      ratioLabel: '10:1',
      correctable: false,
      corrected: null,
    });
  });
});

// 補正で絵が地図の中で縮んで見える向きを板が言う。
describe('correctShiftAxis', () => {
  it('B1485: 幅が奇数で縦横に余白が要るときは両方を知らせる', () => {
    const q = basemapAspectQuestion({ widthPx: 99, heightPx: 30 })!;
    expect(q.corrected).toEqual({ widthPx: 100, heightPx: 50 });
    expect(correctShiftAxis(q)).toBe(BASEMAP_ASPECT_STRINGS.axisBoth);
  });

  it('縦長すぎる画像（3:2）は横に余白を足すので、横方向に縮んで見える', () => {
    const q = basemapAspectQuestion({ widthPx: 300, heightPx: 200 })!;
    expect(correctShiftAxis(q)).toBe('横');
    expect(BASEMAP_ASPECT_STRINGS.explainCorrectShift(correctShiftAxis(q))).toBe(
      '余白を追加するため、画像は横方向に縮んで見え、地図の端の地物と位置が合わなくなることがあります。',
    );
  });
  it('横長すぎる画像（5:2）は縦に余白を足すので、縦方向に縮んで見える', () => {
    const q = basemapAspectQuestion({ widthPx: 500, heightPx: 200 })!;
    expect(q.correctable).toBe(true);
    expect(correctShiftAxis(q)).toBe('縦');
  });
});

describe('B1486: ベースマップの補正', () => {
  it.each(['成功', '描画で例外', '描画できない'])('%s の場合も読み取った画像を一度だけ解放する', async (step) => {
    const bitmap = { width: 99, height: 30, close: vi.fn() };
    const drawImage = vi.fn(() => {
      if (step === '描画で例外') throw new Error();
    });
    vi.stubGlobal('createImageBitmap', async () => bitmap);
    vi.stubGlobal('OffscreenCanvas', class {
      getContext() { return step === '描画できない' ? null : { drawImage }; }
      async convertToBlob() { return new Blob([new Uint8Array([7])]); }
    });
    try {
      const result = await padImageToTarget(new Uint8Array([1]), 'image/png', { widthPx: 100, heightPx: 50 });
      expect(result).toEqual(step === '成功' ? new Uint8Array([7]) : null);
      if (step !== '描画できない') expect(drawImage).toHaveBeenCalledWith(bitmap, 1, 10);
      expect(bitmap.close).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('BasemapAspectPromptStore', () => {
  it('問いを置いて答えを待ち、答えたら閉じる', async () => {
    const store = new BasemapAspectPromptStore();
    const q = basemapAspectQuestion({ widthPx: 300, heightPx: 200 })!;
    const answer = store.ask(q);
    expect(store.get()).toBe(q);
    store.answer(BASEMAP_ASPECT_CHOICE.Keep);
    await expect(answer).resolves.toBe('keep');
    expect(store.get()).toBeNull();
  });
});

// --- runBasemapReplace へのつなぎ ----------------------------------------------

/** 300×200 の PNG と見なすための読み込み時の検査の差し替え（ヘッダの解析は既存のテストで確認している）。 */
function portsFor(
  choice: BasemapAspectChoice,
  overrides: Partial<BasemapReplacePorts> = {},
): { ports: BasemapReplacePorts; applied: ReturnType<typeof vi.fn> } {
  const applied = vi.fn(() => true);
  const ports: BasemapReplacePorts = {
    pickImage: async () => ({ ok: true, bytes: new Uint8Array([1, 2, 3]) }),
    getBaseMap: () => ({ source: PRESET_BASEMAP_ID, meta: FULL_WORLD_META }),
    applyReplacement: applied,
    checkBytes: () => ({ ok: true, mimeType: 'image/png', widthPx: 300, heightPx: 200 }),
    decodeProbe: async (_bytes, header) => header,
    confirmAspect: async () => choice,
    correctImage: async () => new Uint8Array([9, 9]),
    ...overrides,
  };
  return { ports, applied };
}

describe('runBasemapReplace — 縦横比（G-10）', () => {
  it('「補正する」なら、補正したバイト列を差し替えに使う', async () => {
    const { ports, applied } = portsFor(BASEMAP_ASPECT_CHOICE.Correct);
    const outcome = await runBasemapReplace(ports);
    expect(outcome).toMatchObject({ status: 'applied', aspect: 'corrected', ratioLabel: '3:2' });
    expect(applied.mock.calls[0]![0].bytes).toEqual(new Uint8Array([9, 9]));
    expect(basemapReplaceResultText(outcome)?.text).toBe(BASEMAP_ASPECT_STRINGS.appliedCorrected);
  });

  it('「このまま使う」なら、元のバイト列のまま使う', async () => {
    const { ports, applied } = portsFor(BASEMAP_ASPECT_CHOICE.Keep);
    const outcome = await runBasemapReplace(ports);
    expect(outcome).toMatchObject({ status: 'applied', aspect: 'kept' });
    expect(applied.mock.calls[0]![0].bytes).toEqual(new Uint8Array([1, 2, 3]));
    expect(basemapReplaceResultText(outcome)?.text).toContain('3:2 のまま');
  });

  it('「やめる」なら何も変えず、やめたことを言う', async () => {
    const { ports, applied } = portsFor(BASEMAP_ASPECT_CHOICE.Cancel);
    const outcome = await runBasemapReplace(ports);
    expect(outcome).toEqual({ status: BASEMAP_REPLACE_OUTCOME.Cancelled, atAspect: true });
    expect(applied).not.toHaveBeenCalled();
    expect(basemapReplaceResultText(outcome)?.text).toBe(BASEMAP_ASPECT_STRINGS.cancelled);
  });

  it('補正に失敗したら差し替えを中止して知らせる', async () => {
    const notify = vi.fn();
    const { ports, applied } = portsFor(BASEMAP_ASPECT_CHOICE.Correct, {
      correctImage: async () => null,
      notify,
      correctFailedNotice: '補正できません',
    });
    const outcome = await runBasemapReplace(ports);
    expect(outcome.status).toBe(BASEMAP_REPLACE_OUTCOME.Rejected);
    expect(applied).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith('補正できません');
  });

  it('2:1 の画像なら聞かずに使う', async () => {
    const confirmAspect = vi.fn();
    const { ports } = portsFor(BASEMAP_ASPECT_CHOICE.Keep, {
      checkBytes: () => ({ ok: true, mimeType: 'image/png', widthPx: 400, heightPx: 200 }),
      confirmAspect,
    });
    const outcome = await runBasemapReplace(ports);
    expect(confirmAspect).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ status: 'applied', aspect: 'adequate', ratioLabel: null });
  });

  it('聞く口が無ければ（これまでの経路）聞かずにそのまま使う', async () => {
    const { ports, applied } = portsFor(BASEMAP_ASPECT_CHOICE.Keep);
    const { confirmAspect: _omit, ...withoutConfirm } = ports;
    void _omit;
    const outcome = await runBasemapReplace(withoutConfirm);
    expect(outcome).toMatchObject({ status: 'applied', aspect: 'unchecked' });
    expect(applied).toHaveBeenCalledTimes(1);
  });
});
