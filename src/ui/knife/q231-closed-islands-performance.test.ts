// B69: 切る計算は 1 回だけ。辺で接して 1 つになった外周は選択せず、離れた島だけを選択する。
import { expect, it } from 'vitest';
import { prepareSplit, SPLIT_CHECK_STATUS } from '../../domain/knife';
import { QUANTIZE_SCALE, toCell } from '../../domain/geometry/quantize';
import { face, box, oneYear } from '../fixtures-world-circling';
import { project, F, Y } from '../fixtures-vanish-shape';
import { featureByIdAt, verticesAt } from '../live-lookup';
import { lineOf } from './fixtures-split';

it.each(['別々に囲む', '全部接辺', '二つずつ接辺', '全部横切る'] as const)('飛び地100個：%s', (kind) => {
  const islands = Array.from({ length: 100 }, (_, i) => {
    const x = 25 + (kind === '全部接辺' ? i : kind === '二つずつ接辺' ? Math.floor(i / 2) * 3 + i % 2 : i * 1.2);
    // 実際に目盛り上にある100枚を作る（1.2*i の浮動小数の端数で元の記録が変わる島を混ぜない）。
    return box(toCell(x)/QUANTIZE_SCALE, 2, toCell(x+1)/QUANTIZE_SCALE, 6);
  });
  const before = project([oneYear(face('A', box(0, 0, 20, 20), [], islands))]);
  const target = featureByIdAt(before, Y(1000), F('A'))!;
  const store = verticesAt(before, Y(1000));
  const top = kind === '全部横切る' ? 4 : 10;
  const line = lineOf([[10, -5], [179, -5], [179, top], [10, top]], true);
  const times: number[] = [];
  for (let n = 0; n < 4; n += 1) {
    const start = performance.now();
    const { check, result } = prepareSplit(target, store, line);
    if (n > 0) times.push(performance.now() - start);
    expect(check.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    expect(result).toBeDefined();
    expect(result!.outlines?.islands.length ?? 0).toBe(kind === '別々に囲む' ? 100 : 0);
  }
  // 目標は100ms。CIの揺れを考え、初回を除く中央値の退行検査はゆるい上限にする。
  expect(times.sort((a, b) => a - b)[1]).toBeLessThan(250);
});
