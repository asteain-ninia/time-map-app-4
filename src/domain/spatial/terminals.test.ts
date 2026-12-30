// U10 terminal-extraction tests — criterion 1 (FR-27 / 教訓5.25): aggregates are
// never indexed nor tested. We build a real forest (U08) with a leaf terminal
// and an aggregate, and confirm the aggregate never appears as a terminal shape.

import { describe, expect, it } from 'vitest';

import { aggregate, leafTile } from '../deletion/fixtures';
import { buildForest } from '../hierarchy/forest';
import { asFeatureId } from '../ids';
import { createVertexStore } from '../vertex';
import { extractTerminalShapes } from './terminals';

describe('criterion 1: aggregates excluded from terminal extraction (FR-27)', () => {
  it('an aggregate (feature with children) is never returned as a terminal shape', () => {
    // CHILD is a leaf under aggregate PARENT. The aggregate derives its area from
    // CHILD, so it spatially coincides with CHILD — yet it must NOT be a terminal.
    const child = leafTile('CHILD', 0, 0, 10, 10, 'PARENT');
    const forest = buildForest([aggregate('PARENT'), child.feature]);
    const store = createVertexStore(child.vertices);

    const terminals = extractTerminalShapes(forest, store);
    const ids = new Set(terminals.map((t) => t.id));
    expect(ids.has(asFeatureId('CHILD'))).toBe(true);
    expect(ids.has(asFeatureId('PARENT'))).toBe(false);
  });
});
