// 分割・穴あけ・合体（結合）の提案を、画面の編集ツールと同じ条件で組み立てる。元の頂点を新しい地物が使い
// 回してよいかの判定と、合体時の隣接境界は、確定前の記録 `root` から作る（渡し忘れると、画面では起きない番号の使い
// 方を検証してしまう）。バインディングや確定処理まで通す検査では、提案の関数を直接呼ばずにこれを使う（ESLint が
// エラーにする）。

import { drillRegion, type DrillInput } from '../domain/drill/drill';
import { assembleSplitProposal, type AssembleSplitInput } from '../domain/knife/proposal';
import { createNeighbourBorders } from '../domain/merge/neighbour-borders';
import { buildMergeProposal, type BuildMergeProposalInput } from '../domain/merge/proposal';
import type { DomainProject } from '../domain/persistence/index';
import type { TimePoint } from '../domain/time/time-point';
import { mergeReuseAt, pieceReuseAt } from '../domain/vertex-reuse';

/** `at` に分割する提案。 */
export function splitOnScreen(root: DomainProject, at: TimePoint, input: Omit<AssembleSplitInput, 'reusable'>) {
  return assembleSplitProposal({ ...input, reusable: pieceReuseAt(root, at) });
}

/** `input.editBaseTime` に穴をあける提案。 */
export function drillOnScreen(root: DomainProject, input: Omit<DrillInput, 'reusable'>) {
  return drillRegion({ ...input, reusable: pieceReuseAt(root, input.editBaseTime) });
}

/** `at` に合体する提案。 */
export function mergeOnScreen(root: DomainProject, at: TimePoint, input: Omit<BuildMergeProposalInput, 'reusable' | 'neighbours'>) {
  return buildMergeProposal({
    ...input,
    reusable: mergeReuseAt(root, at),
    neighbours: createNeighbourBorders(root.histories, input.targetIds),
  });
}
