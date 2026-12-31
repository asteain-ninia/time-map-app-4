// 不透明度・深さの入力を検査する（FR-116）。

import { z } from 'zod';

import { OPACITY_MAX, OPACITY_MIN } from './filter-state';

export const opacitySchema = z
  .number()
  .finite()
  .min(OPACITY_MIN)
  .max(OPACITY_MAX);

export type ValidOpacity = z.infer<typeof opacitySchema>;

/** 範囲の外や有限でない値は null。 */
export function validateOpacity(raw: number): ValidOpacity | null {
  return opacitySchema.safeParse(raw).data ?? null;
}

export const depthThresholdSchema = z.number().int().nonnegative();

export type ValidDepth = z.infer<typeof depthThresholdSchema>;

/** 0 以上の整数でなければ null。 */
export function validateDepthThreshold(raw: number): ValidDepth | null {
  return depthThresholdSchema.safeParse(raw).data ?? null;
}
