// U18 base-map format/correction/fallback decision tests (FR-04, 受け入れ基準
// 3 / 4 / 5 / 15). Boundary cases: aspect exactly 2:1, slightly off, correctable,
// uncorrectable, invalid input.

import { describe, expect, it } from 'vitest';

import {
  BASEMAP_FALLBACK_REASON,
  BASEMAP_OUTCOME,
  IMAGE_VALIDATION_ERROR,
  MAX_IMAGE_DIMENSION_PX,
  aspectRatio,
  correctedDimensions,
  decideBasemapReplacement,
  isFormatAdequate,
  validateImageDescriptor,
} from './format';

const desc = (widthPx: number, heightPx: number) => ({ widthPx, heightPx });

describe('validateImageDescriptor (boundary, FR-116 / R8)', () => {
  it('accepts a valid integer in-range descriptor', () => {
    const v = validateImageDescriptor(desc(3600, 1800));
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.descriptor.widthPx).toBe(3600);
    }
  });

  it('rejects non-finite dimensions', () => {
    const v = validateImageDescriptor(desc(Number.NaN, 1800));
    expect(v).toEqual({ ok: false, error: IMAGE_VALIDATION_ERROR.NotFinite });
  });

  it('rejects fractional dimensions', () => {
    const v = validateImageDescriptor(desc(3600.5, 1800));
    expect(v).toEqual({ ok: false, error: IMAGE_VALIDATION_ERROR.NotInteger });
  });

  it('rejects a degenerate tiny image', () => {
    const v = validateImageDescriptor(desc(1, 1));
    expect(v).toEqual({ ok: false, error: IMAGE_VALIDATION_ERROR.TooSmall });
  });

  it('rejects an absurdly large image', () => {
    const v = validateImageDescriptor(desc(MAX_IMAGE_DIMENSION_PX + 1, 1800));
    expect(v).toEqual({ ok: false, error: IMAGE_VALIDATION_ERROR.TooLarge });
  });
});

describe('format adequacy (aspect 2:1)', () => {
  it('aspectRatio = width/height', () => {
    expect(aspectRatio({ widthPx: 3600, heightPx: 1800 })).toBe(2);
  });

  it('exactly 2:1 is adequate', () => {
    expect(isFormatAdequate({ widthPx: 3600, heightPx: 1800 })).toBe(true);
  });

  it('within tolerance (3601x1800) is adequate', () => {
    expect(isFormatAdequate({ widthPx: 3601, heightPx: 1800 })).toBe(true);
  });

  it('clearly off 2:1 is inadequate', () => {
    expect(isFormatAdequate({ widthPx: 4000, heightPx: 1800 })).toBe(false);
  });
});

describe('correctability + corrected dimensions', () => {
  it.each([
    [5, 2, 6], [99, 30, 100], [199, 75, 200], [16383, 5000, 16383],
  ])('B1485: 幅が奇数の %i×%i を補正しても絵が欠けず、もう一度補正する必要がない', (w, h, width) => {
    const decision = decideBasemapReplacement(validateImageDescriptor(desc(w, h)));
    expect(decision.outcome).toBe(BASEMAP_OUTCOME.CorrectedAndAdopted);
    if (decision.outcome !== BASEMAP_OUTCOME.CorrectedAndAdopted) return;
    const { widthPx, heightPx } = decision.dimensions;
    expect(widthPx).toBe(width);
    expect(heightPx).toBeGreaterThanOrEqual(h);
    expect(decideBasemapReplacement(validateImageDescriptor(decision.dimensions)).outcome).toBe(BASEMAP_OUTCOME.Adopted);
  });

  it('a moderately-off aspect is correctable', () => {
    expect(decideBasemapReplacement(validateImageDescriptor(desc(3000, 1800)))).toMatchObject({
      outcome: BASEMAP_OUTCOME.CorrectedAndAdopted,
      dimensions: { widthPx: 3600, heightPx: 1800 },
    });
  });

  it('an extreme banner (10:1) is not correctable', () => {
    expect(decideBasemapReplacement(validateImageDescriptor(desc(10000, 1000)))).toMatchObject({
      outcome: BASEMAP_OUTCOME.FallbackToPreset,
      reason: BASEMAP_FALLBACK_REASON.Uncorrectable,
    });
  });

  it('an extreme portrait (1:5) is not correctable', () => {
    expect(decideBasemapReplacement(validateImageDescriptor(desc(1000, 5000)))).toMatchObject({
      outcome: BASEMAP_OUTCOME.FallbackToPreset,
      reason: BASEMAP_FALLBACK_REASON.Uncorrectable,
    });
  });

  it.each([[10000,10000],[20000,5000],[8193,8193]])('第247 G2: 補正後の総画素数が上限を超える %i×%i は補正不可',(w,h)=>{
    const validation=validateImageDescriptor(desc(w,h));
    expect(validation.ok).toBe(true);
    expect(decideBasemapReplacement(validation)).toMatchObject({
      outcome: BASEMAP_OUTCOME.FallbackToPreset,
      reason: BASEMAP_FALLBACK_REASON.CorrectionTooLarge,
    });
  });

  it('第247 G2: 8192×8192 は補正後が上限ちょうどなので補正可能',()=>{
    expect(decideBasemapReplacement(validateImageDescriptor(desc(8192, 8192)))).toMatchObject({
      outcome: BASEMAP_OUTCOME.CorrectedAndAdopted,
      dimensions: { widthPx: 16384, heightPx: 8192 },
    });
  });

  it('too-wide corrects by growing height to halve aspect', () => {
    expect(correctedDimensions({ widthPx: 3000, heightPx: 1000 })).toEqual({
      widthPx: 3000,
      heightPx: 1500,
    });
  });

  it('too-tall corrects by growing width to double aspect', () => {
    expect(correctedDimensions({ widthPx: 1000, heightPx: 1000 })).toEqual({
      widthPx: 2000,
      heightPx: 1000,
    });
  });
});

describe('decideBasemapReplacement (fixed-order flow, 教訓 5.26)', () => {
  it('adequate → Adopted', () => {
    const d = decideBasemapReplacement(validateImageDescriptor(desc(3600, 1800)));
    expect(d.outcome).toBe(BASEMAP_OUTCOME.Adopted);
    if (d.outcome === BASEMAP_OUTCOME.Adopted) {
      expect(d.dimensions).toEqual({ widthPx: 3600, heightPx: 1800 });
    }
  });

  it('inadequate-but-correctable → CorrectedAndAdopted', () => {
    const d = decideBasemapReplacement(validateImageDescriptor(desc(3000, 1000)));
    expect(d.outcome).toBe(BASEMAP_OUTCOME.CorrectedAndAdopted);
    if (d.outcome === BASEMAP_OUTCOME.CorrectedAndAdopted) {
      expect(d.dimensions).toEqual({ widthPx: 3000, heightPx: 1500 });
    }
  });

  it('uncorrectable → FallbackToPreset', () => {
    const d = decideBasemapReplacement(validateImageDescriptor(desc(10000, 1000)));
    expect(d.outcome).toBe(BASEMAP_OUTCOME.FallbackToPreset);
    if (d.outcome === BASEMAP_OUTCOME.FallbackToPreset) {
      expect(d.reason).toBe(BASEMAP_FALLBACK_REASON.Uncorrectable);
    }
  });

  it('invalid input → FallbackToPreset (InvalidImage)', () => {
    const d = decideBasemapReplacement(validateImageDescriptor(desc(Number.NaN, 1800)));
    expect(d.outcome).toBe(BASEMAP_OUTCOME.FallbackToPreset);
    if (d.outcome === BASEMAP_OUTCOME.FallbackToPreset) {
      expect(d.reason).toBe(BASEMAP_FALLBACK_REASON.InvalidImage);
    }
  });
});
