// B108 の守り — 引く形を全部の周へ複製する処理が壊れても、面 = 差分 + 共通部分 の検算が確定を断る。
//
// 読み直しの検算は差分の結果と比べるので、差分自体の誤りを通す。複製を差し替えて、いまの実装では
// 作れない「引き残し」の場面を作る（§5.41）。

import { describe, expect, it, vi } from 'vitest';

import { parentExisting } from '../affiliation/decision';
import { MSG_AFFILIATION_REMAINDER_MISMATCH } from '../affiliation/messages';
import { buildAffiliationProposalForTargets } from '../affiliation/proposal';
import { createIdGeneratorState } from '../id-generator';
import { createVertexStore } from '../vertex';

import { box, leafOfOuterRings } from './fixtures';
import { subtractAcrossSeam } from './subtract-across-seam';

vi.mock('../geo/index', async (importOriginal) => {
  const real = await importOriginal<typeof import('../geo/index')>();
  return {
    ...real,
    // 複製しない形に差し替える。
    replicateAcrossSeam: (clip: unknown) => clip,
  };
});

describe('複製が効かないとき', () => {
  it('引き残しを検算が断る', () => {
    // 面の 2 つ目の部分は基準 0 の窓の外へ出ていて、子は窓の反対側に置かれる。
    const r = subtractAcrossSeam(
      [[box(-10, -10, 10, 10)], [box(170, -10, 190, 10)]],
      [[box(181, -1, 183, 1)]],
      [],
    );
    expect(r).toEqual({ kind: 'rejected', stage: 'add-up' });
  });

  it('子が基準の側に居て引けるなら通る（検算は正しい差分を断らない）', () => {
    const r = subtractAcrossSeam(
      [[box(-10, -10, 10, 10)], [box(170, -10, 190, 10)]],
      [[box(-2, -2, 2, 2)]],
      [],
    );
    expect(r.kind).toBe('ok');
  });

  it('所属変更は確定せず断る', () => {
    const parent = leafOfOuterRings('P', [box(-10, -10, 10, 10), box(170, -10, 190, 10)]);
    const child = leafOfOuterRings('C', [box(181, -1, 183, 1)]);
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
    // 内部向けの拒否メッセージにしない。合わないのは残りの面積で、利用者に取れる対処がある
    // （B110）。
    expect(r.kind).toBe('remainder-mismatch');
    expect(r.message).toBe(MSG_AFFILIATION_REMAINDER_MISMATCH);
  });
});
