// 重なりの解決の［適用］を、譲らずに最後まで進めて結果を返す。画面と同じ、区切って進む口を通す。
import { vi } from 'vitest';

import type { ProcessResult, Resolution } from '../domain/consistency/index';
import type { DomainRoot } from '../ui/consistency-context';
import type { ProgressRequest } from '../ui/shell/process-progress';

/** 重なりの解決の口を持つ束ね。 */
export interface ApplyingBinding<Proposal> {
  readonly applyResolutionsWithProgressFor: (
    proposal: Proposal,
  ) => (resolutions: readonly Resolution[], request: ProgressRequest<DomainRoot>) => void;
}

/**
 * `proposal` の［適用］の口。答えを積み重ねるので、続けて答えるときは同じ口を呼ぶ。
 * 進めている間は時計を止める（止めないと、時間のかかった計算が途中で画面へ譲り、結果がその場で返らない）。
 */
export function applyToEnd<Proposal>(
  binding: ApplyingBinding<Proposal>,
  proposal: Proposal,
): (resolutions: readonly Resolution[]) => ProcessResult<DomainRoot> {
  const apply = binding.applyResolutionsWithProgressFor(proposal);
  return (resolutions) => {
    let result: ProcessResult<DomainRoot> | undefined;
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    try {
      apply(resolutions, { isCurrent: () => true, onProgress: () => {}, onFinished: (r) => { result = r; } });
    } finally {
      clock.mockRestore();
    }
    if (result === undefined) throw new Error('［適用］の結果が返らない');
    return result;
  };
}
