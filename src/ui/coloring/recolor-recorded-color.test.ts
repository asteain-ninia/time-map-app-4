// 以前の歴史の錨に記録されている自動配色の色が、確定した年でそのまま効くようになったとき（錨編集で写す・手動の色の歴史の錨を
// 削除する・開始年を新しくする）、隣と違う色ならその色を変えない（FR-100・FR-101・FR-119。`docs/技術方針.md` §6.9）。
//
//   npx vitest run src/ui/coloring/recolor-recorded-color.test.ts

import { describe, expect, it } from 'vitest';

import { createColorInfo, type ColorInfo } from '../../domain/attributes';
import { DEFAULT_PALETTE, deriveSelectedColor } from '../../domain/coloring';
import { createEditProposal, PROCESS_STATUS } from '../../domain/consistency/index';
import { fid, history, leafTile } from '../../domain/deletion/fixtures';
import { createAggregateFeature, createLeafFeature, FEATURE_KIND, withColor } from '../../domain/feature';
import { asRingId, asVertexId } from '../../domain/ids';
import { timePointYear } from '../../domain/time/time-point';

import { createLiveAnchorEditBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { rootAfterSteps, type RecordEditStep } from '../consistency-interval-binding';
import { buildEmptyProject } from '../file-ops/index';
import { featureByIdAt } from '../live-lookup';
import { valuesFromFeature } from '../property/edit-intent';
import { maybeComposeAutoRecolor } from './recolor-binding';

/** 自動配色で付いた色（パレットの最小の番号の色ではない）。 */
const GREEN = '#59a14f';
const GRAY = '#999999';
const RED = '#cc0000';
const color = (auto: boolean, fill: string): ColorInfo => createColorInfo(auto, fill, deriveSelectedColor(fill), '#333333');
const auto = color(true, GREEN);
const manual = color(false, RED);

type Look = readonly [year: number, color: ColorInfo];

/** c と、c の東の辺を共有する n。`neighbourFirst` は記録の並び。 */
function world(c: readonly Look[], n: readonly Look[], neighbourFirst = false): DomainRoot {
  const own = leafTile('c', 0, 0, 10, 10);
  const next = leafTile('n', 10, 0, 10, 10, undefined, [own]);
  const both = [
    history('c', c.map(([year, look]) => ({ year, features: [withColor(own.feature, look)], vertices: own.vertices }))),
    history('n', n.map(([year, look]) => ({ year, features: [withColor(next.feature, look)], vertices: next.vertices }))),
  ];
  return { ...buildEmptyProject(), histories: neighbourFirst ? both.reverse() : both };
}

/** 地物の歴史の錨ごとの「年 色」。 */
const fills = (root: DomainRoot, id: string): string[] =>
  root.histories.find((h) => h.featureId === fid(id))!.series.entries.map((e) => `${String(e.start.year)} ${e.anchor.snapshot.features[0]!.color.fillColor}`);

const anchorOf = (root: DomainRoot, year: number) =>
  root.histories.find((h) => h.featureId === fid('c'))!.series.entries.find((e) => e.start.year === year)!.anchor.id;

function after(root: DomainRoot, step: RecordEditStep): DomainRoot {
  const result = rootAfterSteps(root, [step]);
  if (!result.ok) throw new Error(JSON.stringify(result.reason));
  return result.root;
}

/** c の `year` 年の歴史の錨へ、1 つ古い歴史の錨の色を写す。 */
function copyOlderColor(root: DomainRoot, year: number): DomainRoot {
  let minted = 0;
  const binding = createLiveAnchorEditBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`new-v${String((minted += 1))}`),
    nextRingId: () => asRingId(`new-r${String((minted += 1))}`),
  });
  const at = timePointYear(year);
  const result = binding.startProcess(createEditProposal(fid('c'), at, {
    anchorId: anchorOf(root, year), choices: { color: 'older' as const }, mintTime: 0,
  }));
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
  return maybeComposeAutoRecolor(result.command, root, at).execute(root).state;
}

describe('記録されている自動配色の色が、確定した年でそのまま効くようになった面', () => {
  const twoAnchors: readonly Look[] = [[900, auto], [1000, manual]];

  it('隣と違う色なら、写した色のままになる', () => {
    const done = copyOlderColor(world(twoAnchors, [[800, color(false, GRAY)]]), 1000);
    expect(fills(done, 'c')).toEqual([`900 ${GREEN}`, `1000 ${GREEN}`]);
  });

  it('手動の色の歴史の錨を削除しても、隣と違う色なら、その年に歴史の錨ができない', () => {
    const root = world(twoAnchors, [[800, color(false, GRAY)]]);
    const done = after(root, { featureId: fid('c'), anchorId: anchorOf(root, 1000), op: 'delete' });
    expect(fills(done, 'c')).toEqual([`900 ${GREEN}`]);
  });

  it('手動の色の歴史の錨の開始年を新しくしても、隣と違う色なら、元の年に歴史の錨ができない', () => {
    const root = world(twoAnchors, [[800, color(false, GRAY)]]);
    const done = after(root, { featureId: fid('c'), anchorId: anchorOf(root, 1000), op: 'changeStart', newStart: timePointYear(1500) });
    expect(fills(done, 'c')).toEqual([`900 ${GREEN}`, `1500 ${RED}`]);
  });

  it.each([
    ['手動の色', false, false],
    ['自動配色', true, false],
    ['自動配色（記録の並びが逆）', true, true],
  ])('隣の%sと同じ色になるなら、写した側の色だけを決め直す', (_name, neighbourAuto, neighbourFirst) => {
    const root = world(twoAnchors, [[800, color(neighbourAuto, GREEN)]], neighbourFirst);
    const done = copyOlderColor(root, 1000);
    expect(fills(done, 'n')).toEqual([`800 ${GREEN}`]);
    expect(fills(done, 'c')[0]).toBe(`900 ${GREEN}`);
    expect(fills(done, 'c')[1]).not.toBe(`1000 ${GREEN}`);
    expect(fills(done, 'c')[1]).not.toBe(`1000 ${RED}`);
  });

  it('上位領域へ写した色は、付いて行く直轄領でも、隣と違う色ならそのままになる', () => {
    const { feature, vertices } = leafTile('d', 0, 0, 10, 10, 'c');
    if (feature.kind !== FEATURE_KIND.Leaf) throw new Error('末端地物でない');
    const own = {
      feature: createLeafFeature(feature.id, feature.attributes, feature.color, feature.shape, { parentId: fid('c'), directDomain: true }),
      vertices,
    };
    const state = createAggregateFeature(fid('c'), own.feature.attributes, manual);
    const looks: readonly Look[] = [[900, auto], [1000, manual]];
    const root: DomainRoot = {
      ...buildEmptyProject(),
      histories: [
        history('c', looks.map(([year, look]) => ({ year, features: [withColor(state, look)], vertices: [] }))),
        history('d', looks.map(([year, look]) => ({
          year, features: [withColor(own.feature, look)], vertices: own.vertices,
        }))),
      ],
    };
    const done = copyOlderColor(root, 1000);
    expect([fills(done, 'c'), fills(done, 'd')]).toEqual([[`900 ${GREEN}`, `1000 ${GREEN}`], [`900 ${GREEN}`, `1000 ${GREEN}`]]);
  });

  it('右サイドバーで自動配色を許可した面は、以前の歴史の錨と同じ色でも、最小の番号の色から決め直す', () => {
    const at = timePointYear(1000);
    const root = world([[900, auto], [1000, color(false, GREEN)]], [[800, color(false, GRAY)]]);
    const shown = valuesFromFeature(featureByIdAt(root, at, fid('c'))!);
    const done = after(root, { featureId: fid('c'), editTime: at, attributes: { ...shown, autoColorEnabled: true } });
    expect(fills(done, 'c')).toEqual([`900 ${GREEN}`, `1000 ${DEFAULT_PALETTE.baseColors[0]!}`]);
  });
});
