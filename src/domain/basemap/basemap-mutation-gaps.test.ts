// basemap / command の変異検査で生き残った、動きが変わる境目の固定。
// - 画像寸法の検証は、片方だけが小さすぎる場合も断り、最小・最大ちょうどは通す。
// - 自動補正の上限ちょうど（縦横比が目標の4倍・1/4）は補正できる側に入る。
// - 赤道の強調は許容値ちょうどでも効く。
// - 経線の列挙は、幅0の範囲でもその経線を出し、上限ちょうどの本数は出す。
// - ベクター背景地図は、バイト上限ちょうどの妥当なJSONを受け入れ、
//   上限を超えた妥当なJSONは読まずに断る。
// - 背景地図画像のバイト上限は64MiB。

import { describe, expect, it } from 'vitest';

import {
  BASEMAP_OUTCOME,
  IMAGE_VALIDATION_ERROR,
  MAX_BASE_MAP_IMAGE_BYTES,
  MAX_IMAGE_DIMENSION_PX,
  MIN_IMAGE_DIMENSION_PX,
  decideBasemapReplacement,
  validateImageDescriptor,
} from './format';
import { GRID_EMPHASIS, graticuleLongitudes, latitudeEmphasis } from './grid';
import { MAX_VECTOR_BASEMAP_BYTES, VECTOR_BASEMAP_KIND, parseVectorBaseMap } from './vector';

const desc = (widthPx: number, heightPx: number) => ({ widthPx, heightPx, source: '' });

describe('画像寸法の検証の境目', () => {
  it('片方だけが最小未満でも断る', () => {
    expect(validateImageDescriptor(desc(1, 1800))).toEqual({
      ok: false,
      error: IMAGE_VALIDATION_ERROR.TooSmall,
    });
    expect(validateImageDescriptor(desc(3600, 1))).toEqual({
      ok: false,
      error: IMAGE_VALIDATION_ERROR.TooSmall,
    });
  });

  it('最小ちょうど・最大ちょうどは通す', () => {
    expect(validateImageDescriptor(desc(MIN_IMAGE_DIMENSION_PX, 1800)).ok).toBe(true);
    expect(validateImageDescriptor(desc(3600, MIN_IMAGE_DIMENSION_PX)).ok).toBe(true);
    expect(validateImageDescriptor(desc(MAX_IMAGE_DIMENSION_PX, 1800)).ok).toBe(true);
    expect(validateImageDescriptor(desc(3600, MAX_IMAGE_DIMENSION_PX)).ok).toBe(true);
  });

  it('背景地図画像のバイト上限は64MiB', () => {
    expect(MAX_BASE_MAP_IMAGE_BYTES).toBe(64 * 1024 * 1024);
  });
});

describe('自動補正できる範囲の境目', () => {
  it('縦横比が目標の4倍ちょうど・1/4ちょうどは補正できる', () => {
    // 8:1 は目標2:1の4倍、1:2 は目標の1/4。
    expect(decideBasemapReplacement(validateImageDescriptor(desc(8000, 1000))).outcome).toBe(BASEMAP_OUTCOME.CorrectedAndAdopted);
    expect(decideBasemapReplacement(validateImageDescriptor(desc(1000, 2000))).outcome).toBe(BASEMAP_OUTCOME.CorrectedAndAdopted);
  });
});

describe('格子の境目', () => {
  it('赤道の強調は許容値ちょうどでも効く', () => {
    expect(latitudeEmphasis(1e-9)).toBe(GRID_EMPHASIS.Equator);
    expect(latitudeEmphasis(-1e-9)).toBe(GRID_EMPHASIS.Equator);
  });

  it('幅0の範囲でも、その位置の経線を出す', () => {
    expect(graticuleLongitudes(10, 10, 10)).toEqual([10]);
  });

  it('上限ちょうどの本数は出す', () => {
    const lons = graticuleLongitudes(0, 9990, 10);
    expect(lons).toHaveLength(1000);
    expect(lons[0]).toBe(0);
    expect(lons[lons.length - 1]).toBe(9990);
  });
});

describe('ベクター背景地図のバイト上限の境目', () => {
  const validJson = new TextEncoder().encode(
    JSON.stringify({
      kind: VECTOR_BASEMAP_KIND,
      viewBox: { x: 0, y: 0, width: 360, height: 180 },
      background: '#556fb5',
      layers: [],
    }),
  );
  // 妥当なJSONの後ろを空白で埋めて、ちょうど指定のバイト数にする。
  const paddedTo = (size: number): Uint8Array => {
    const bytes = new Uint8Array(size).fill(0x20);
    bytes.set(validJson);
    return bytes;
  };

  it('上限ちょうどの妥当なJSONは受け入れる', () => {
    expect(parseVectorBaseMap(paddedTo(MAX_VECTOR_BASEMAP_BYTES))).not.toBeNull();
  });

  it('上限を超えた妥当なJSONは読まずに断る', () => {
    expect(parseVectorBaseMap(paddedTo(MAX_VECTOR_BASEMAP_BYTES + 1))).toBeNull();
  });
});
