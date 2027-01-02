// B110 のメッセージの分け方。集合演算そのものが拒否したときは、「面積が合わない」ではなく「残りの形を
// 計算できない」と表示する。現在の実装では集合演算が拒否する形を作れていないため、
// 差分処理を差し替えて再現する（§5.41）。

import { describe, expect, it, vi } from 'vitest';

import { parentExisting } from '../affiliation/decision';
import { MSG_AFFILIATION_DIFF_FAILED } from '../affiliation/messages';
import { buildAffiliationProposalForTargets } from '../affiliation/proposal';
import { createIdGeneratorState } from '../id-generator';
import { createVertexStore } from '../vertex';

import { box, leafOfOuterRings } from './fixtures';
import { subtractAcrossSeam } from './subtract-across-seam';

vi.mock('../geometry/index', async (importOriginal) => {
  const real = await importOriginal<typeof import('../geometry/index')>();
  const { BOOLEAN_OP } = await import('../geometry/boolean-ops');
  const refused = () => ({
    status: real.BOOLEAN_OP_STATUS.Rejected,
    op: BOOLEAN_OP.Difference,
    violations: [],
  });
  // 差分だけが、組み直しも含めて断る（和・共通部分はそのまま）。
  return {
    ...real,
    difference: refused,
    settledDifference: refused,
    differenceAndIntersection: (
      subject: Parameters<typeof real.intersection>[0],
      clip: Parameters<typeof real.intersection>[1],
    ) => [refused(), real.intersection(subject, clip)],
  };
});

describe('集合演算が断ったとき', () => {
  it('段は diff（面積の検算とは別）', () => {
    const r = subtractAcrossSeam([[box(-10, -10, 10, 10)]], [[box(-2, -2, 2, 2)]], []);
    expect(r).toEqual({ kind: 'rejected', stage: 'diff' });
  });

  it('所属変更は「残りの形を計算できなかった」と言って断る（面積の文を使わない）', () => {
    const parent = leafOfOuterRings('P', [box(-10, -10, 10, 10)]);
    const child = leafOfOuterRings('C', [box(-2, -2, 2, 2)]);
    const r = buildAffiliationProposalForTargets(
      [parent.feature, child.feature],
      [child.feature.id],
      parentExisting(parent.feature.id),
      {
        idState: createIdGeneratorState(),
        now: () => 1000,
        vertexStore: createVertexStore([...parent.vertices, ...child.vertices]),
      },
    );
    if (r.status === 'proposal') throw new Error('確定してしまった');
    expect(r.kind).toBe('diff-failed');
    expect(r.message).toBe(MSG_AFFILIATION_DIFF_FAILED);
  });
});
