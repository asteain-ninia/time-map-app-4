import { expect, it, vi } from 'vitest';
import { INTERNAL_ERROR_MESSAGE } from '../domain/internal-error-messages';
import { PROCESS_STATUS, REJECTION_KIND } from '../domain/consistency';
import { AnchorEditParentRefusedError } from '../domain/editing/apply-anchor-edit';
import { runStepped } from './consistency-binding';
import { buildEmptyProject } from './file-ops/save-context';
import { rejectionOfThrow, setUnexpectedCommitErrorReporter } from './rejection-of-throw';

it('FR-117: 新しいアプリを結び、前のアプリを解除しても新しい結線を外さない', () => {
  const first = vi.fn(), next = vi.fn();
  const removeFirst = setUnexpectedCommitErrorReporter(first);
  const removeNext = setUnexpectedCommitErrorReporter(next);
  try {
    removeFirst();
    const error = new Error('cause test');
    const result = rejectionOfThrow(error);
    expect(result).toMatchObject({ status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.Internal, message: INTERNAL_ERROR_MESSAGE });
    expect(first).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith(error);
    rejectionOfThrow(new AnchorEditParentRefusedError('known refusal'));
    expect(next).toHaveBeenCalledTimes(1);
  } finally {
    removeNext();
  }
  rejectionOfThrow(new Error('unmounted'));
  expect(next).toHaveBeenCalledTimes(1);
});

it('FR-117: 診断先が投げても、もとの確定の断りを保つ', () => {
  const remove = setUnexpectedCommitErrorReporter(() => { throw new Error('log failure'); });
  try {
    expect(rejectionOfThrow(new Error('commit failure'))).toMatchObject({
      status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.Internal, message: INTERNAL_ERROR_MESSAGE, detail: 'commit failure',
    });
  } finally {
    remove();
  }
});

it('FR-117: 確定の区切りの中で投げられた例外も1件として記録する', () => {
  const root = buildEmptyProject();
  const report = vi.fn();
  const remove = setUnexpectedCommitErrorReporter(report);
  try {
    const cause = new Error('generator step failure');
    const onFinished = vi.fn();
    runStepped({ getRoot: () => root }, function* () { yield { stage: 'prepare' as const }; throw cause; }, {
      isCurrent: () => true, onProgress: () => {}, onFinished,
    }, (result) => result);
    expect(onFinished).toHaveBeenCalledWith(expect.objectContaining({
      status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.Internal, message: INTERNAL_ERROR_MESSAGE,
    }));
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(cause);
  } finally {
    remove();
  }
});

it('FR-117: 既に前提が変わった確定の区切りは実行せず、エラーも残さない', () => {
  const root = buildEmptyProject();
  const report = vi.fn();
  const remove = setUnexpectedCommitErrorReporter(report);
  try {
    const onFinished = vi.fn();
    runStepped({ getRoot: () => root }, function* () { yield { stage: 'prepare' as const }; throw new Error('not executed'); }, {
      isCurrent: () => false, onProgress: () => {}, onFinished,
    }, (result) => result);
    expect(onFinished).toHaveBeenCalledWith(undefined);
    expect(report).not.toHaveBeenCalled();
  } finally {
    remove();
  }
});
