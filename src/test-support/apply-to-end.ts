// 重なりの解決の［適用］を、途中で制御を譲らずに最後まで実行して結果を返す。画面と同じく、処理を
// 区切って進める入り口を通す。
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
 * `proposal` の［適用］の呼び出し口。結果を積み重ねるので、続けて適用するときは同じ関数を呼ぶ。進めている
 * 間は時計を止める（止めないと、時間のかかった計算が途中で画面へ制御を譲り、結果がその場で返らない）。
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
