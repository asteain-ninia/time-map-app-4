// B409 の残り（審査の低い指摘）: もとから一直線の輪を持つ記録があっても、関係の無い編集は
// 確定の入口（編集の束ね）を通して断られない。関門の単体（ring-hierarchy-gate.test.tsx）だけでは
// 入口の結線までは確かめられないので、画面と同じ束ねで名前の変更を確定させる。
//
//   npx vitest run src/ui/consistency-binding.b409-collinear-entry.test.tsx

import { describe, expect, it } from 'vitest';

import { createBasicAttributes } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal } from '../domain/consistency/index';
import { createLeafFeature, type LeafFeature } from '../domain/feature';
import { asFeatureId } from '../domain/ids';

import { createLiveEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { Y, hist, leafOf, project, verts } from './fixtures-vanish-shape';
import { featuresAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';

// 目盛り（1e-7 度）の上で一直線に並ぶ 3 点。倍精度の値ではわずかに外れる形。
const collinearVerts = verts([
  ['c0', 0, 0],
  ['c1', 0.1, 0.3],
  ['c2', 0.3, 0.9],
]);
const squareVerts = verts([
  ['s0', 10, 0],
  ['s1', 20, 0],
  ['s2', 20, 10],
  ['s3', 10, 10],
]);
const collinear = leafOf('C', ['c0', 'c1', 'c2']);
const square = leafOf('S', ['s0', 's1', 's2', 's3']);

function base(): DomainRoot {
  return project([
    hist('C', [{ year: 1000, features: [collinear], vertices: collinearVerts }]),
    hist('S', [{ year: 1000, features: [square], vertices: squareVerts }]),
  ]);
}

function renamed(f: LeafFeature, name: string): LeafFeature {
  return createLeafFeature(f.id, createBasicAttributes(name, 0, 9999), f.color, f.shape);
}

describe('B409: もとから一直線の輪があっても、関係の無い編集は確定の入口で断られない', () => {
  it('別の地物の名前の変更が確定する', () => {
    const root = base();
    const binding = createLiveEditBinding({ getRoot: () => root }, UI_COMMAND_LABEL.Edit);
    const result = binding.startProcess(
      createEditProposal(asFeatureId('S'), Y(1500), { feature: renamed(square, '改めた名'), vertices: [] }),
    );
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    const after = featuresAt(result.state, Y(1500)).find((f) => f.id === asFeatureId('S'));
    expect(after?.attributes.name).toBe('改めた名');
  });

  it('一直線の輪を持つ地物そのものの名前の変更も確定する', () => {
    const root = base();
    const binding = createLiveEditBinding({ getRoot: () => root }, UI_COMMAND_LABEL.Edit);
    const result = binding.startProcess(
      createEditProposal(asFeatureId('C'), Y(1500), { feature: renamed(collinear, '改めた名'), vertices: [] }),
    );
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    const after = featuresAt(result.state, Y(1500)).find((f) => f.id === asFeatureId('C'));
    expect(after?.attributes.name).toBe('改めた名');
  });
});
