import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import {
  createAggregateFeature,
  createLeafFeature,
  createLineFeature,
  createPointFeature,
  type Feature,
} from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';

import {
  candidateIdSet,
  isFaceFeature,
  parentCandidates,
} from './parent-candidates';

const attrs = createBasicAttributes('x', 0, 100);
const color = createColorInfo(true, '#fff', '#0ff', '#000');

function leaf(id: string): Feature {
  const shape = createShape([
    createTerritoryRing(asRingId(`r-${id}`), [asVertexId('v1'), asVertexId('v2'), asVertexId('v3')]),
  ]);
  return createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 100), color, shape);
}

function line(id: string): Feature {
  return createLineFeature(asFeatureId(id), attrs, color, [asVertexId('a'), asVertexId('b')]);
}

function point(id: string): Feature {
  return createPointFeature(asFeatureId(id), attrs, color, asVertexId('p'));
}

describe('isFaceFeature (FR-77: only面情報 can parent)', () => {
  it('leaf is a face; line/point are not', () => {
    expect(isFaceFeature(leaf('L'))).toBe(true);
    expect(isFaceFeature(line('N'))).toBe(false);
    expect(isFaceFeature(point('P'))).toBe(false);
  });
});

describe('parentCandidates (FR-77 / 教訓 5.3 / 5.18)', () => {
  it('lists only displayed faces existing at the time', () => {
    const features = [leaf('A'), leaf('B'), line('N'), point('P')];
    const existsAt = (id: ReturnType<typeof asFeatureId>) => id !== asFeatureId('B');
    const cands = parentCandidates(features, existsAt);
    expect(cands.map((c) => c.featureId)).toEqual([asFeatureId('A')]);
    expect(cands[0]?.displayName).toBe('A');
  });

  it('B39（裁定 2026-11-03）: 印のある分け残し（直轄領）は候補に出さない。名前が「直轄領」でも印が無ければ出す', () => {
    const shape = createShape([
      createTerritoryRing(asRingId('r-dd'), [asVertexId('v1'), asVertexId('v2'), asVertexId('v3')]),
    ]);
    const marked = createLeafFeature(
      asFeatureId('DD'),
      createBasicAttributes('親 直轄領', 0, 100),
      color,
      shape,
      { parentId: asFeatureId('P'), directDomain: true },
    );
    const namedOnly = createLeafFeature(
      asFeatureId('N2'),
      createBasicAttributes('隣 直轄領', 0, 100),
      color,
      shape,
    );
    const cands = parentCandidates([leaf('A'), marked, namedOnly], () => true);
    expect(cands.map((c) => c.featureId)).toEqual([asFeatureId('A'), asFeatureId('N2')]);
  });

  it('returns an empty list (a valid value) when no covering face exists', () => {
    const cands = parentCandidates([line('N')], () => true);
    expect(cands).toEqual([]);
  });

  it('candidateIdSet builds a membership set', () => {
    const cands = parentCandidates([leaf('A')], () => true);
    expect(candidateIdSet(cands).has(asFeatureId('A'))).toBe(true);
  });

  // Regression (bughunt): an UNNAMED face (the add form's default — empty name)
  // must NOT produce a blank, sight-unselectable option label in the 親 dropdown.
  // The displayName must fall back to a visible identifier (the feature id).
  it('gives an unnamed face a non-blank display label (id fallback)', () => {
    const unnamed = createLeafFeature(
      asFeatureId('U'),
      createBasicAttributes('   ', 0, 100), // present-but-blank: a bare ?? would not fire
      color,
      createShape([
        createTerritoryRing(asRingId('r-U'), [asVertexId('v1'), asVertexId('v2'), asVertexId('v3')]),
      ]),
    );
    const cands = parentCandidates([unnamed], () => true);
    expect(cands).toHaveLength(1);
    expect(cands[0]?.displayName.trim().length).toBeGreaterThan(0);
    expect(cands[0]?.displayName).toBe('U');
  });

  it('B362: その年に存在しない集約地物は、存在する候補の後ろに印付きで出す', () => {
    const absent = createAggregateFeature(
      asFeatureId('GONE'),
      createBasicAttributes('消えた国', 0, 100),
      color,
      [],
    );
    const cands = parentCandidates([leaf('A')], () => true, [absent, leaf('B')]);
    expect(cands).toEqual([
      { featureId: asFeatureId('A'), displayName: 'A' },
      { featureId: asFeatureId('GONE'), displayName: '消えた国', absent: true },
    ]);
  });
});
