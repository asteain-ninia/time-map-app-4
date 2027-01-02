// U35 — ConflictResolutionModal component tests (受け入れ基準 1-9, 開発ガイド 1.9).
//
// jsdom React-component operation tests: modal display on a U13 pending result,
// the FULL list (片落としなし), policy choice, the apply gate (全件揃うまで無効・
// 一括適用), 再競合の再構成, 日本語拒否メッセージ, cancel が下書きを破棄, 初回
// ガイドと抑制/再表示, そしてバックドロップの入力遮断 (教訓 5.14).


import { immediateSteps } from '../../test-support/immediate-steps';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { asFeatureId, type FeatureId } from '../../domain/ids';
import { createCoordinate } from '../../domain/coordinate';
import type { GeoMultiPolygon } from '../../domain/geometry/types';
import { timePointYear } from '../../domain/time/time-point';
import {
  MSG_CONSTRAINT_VIOLATION,
  MSG_INTERNAL_ERROR,
  PROCESS_STATUS,
  REJECTION_KIND,
  UNTRIMMABLE_CONFLICT_KIND,
  applyResolutionSteps, createEditProposal, finishProcessSteps, startProcess,
  type ConsistencyPorts,
  type Conflict,
  type ConflictsPendingResult,
  type ProcessResult,
  type Resolution,
} from '../../domain/consistency/index';

import { ImpactConfirmDialog } from '../shell/ImpactConfirmDialog';
import { DEFAULT_PROJECT_SETTINGS } from '../state/settings';
import { ConflictResolutionModal } from './ConflictResolutionModal';
import { FakeContext2D } from '../../render/fake-canvas';
import type { ApplyResolutionsWithProgress } from './useConflictResolution';
import type { ProgressRequest } from '../shell/process-progress';
import type { ConflictShapes } from './preview';
import { ACTION_STRINGS, CONFLICT_ROW_TEXT, POLICY_STRINGS, REJECTION_TEXT } from './strings';
import { createCompositeCommand } from '../../domain/command/index';

const FA = asFeatureId('a');
const FB = asFeatureId('b');
const FC = asFeatureId('c');
const FD = asFeatureId('d');

const TRI: GeoMultiPolygon = [
  [[createCoordinate(0, 0), createCoordinate(1, 0), createCoordinate(1, 1)]],
];

function conflict(id: string, a: FeatureId, b: FeatureId, sameName?: string): Conflict {
  return {
    id,
    kind: 'terminal-overlap',
    time: { kind: 'point', at: timePointYear(800) },
    a: { featureId: a, displayName: sameName ?? `名前-${String(a)}` },
    b: { featureId: b, displayName: sameName ?? `名前-${String(b)}` },
    overlap: TRI,
  };
}

function pendingOf(conflicts: Conflict[]): ConflictsPendingResult<unknown> {
  return {
    status: PROCESS_STATUS.ConflictsPending,
    conflicts,
    // The opaque trial state the modal threads to shapesFor (never inspected here).
    trialState: {},
  };
}

const shapesFor = (c: Conflict): ConflictShapes => ({
  aFeatureId: c.a.featureId,
  aShape: TRI,
  bFeatureId: c.b.featureId,
  bShape: TRI,
});

/** 結果をその場で返す［適用］の口。 */
const immediately =
  (apply: (r: readonly Resolution[]) => ProcessResult<unknown>): ApplyResolutionsWithProgress<unknown> =>
  (resolutions, request) => { request.onFinished(apply(resolutions)); };

function renderModal(
  conflicts: Conflict[],
  opts: {
    applyResolutionsWithProgress?: ApplyResolutionsWithProgress<unknown>;
    captureCurrent?: () => () => boolean;
    showGuide?: boolean;
    onCancel?: () => void;
    onCommitted?: (r: ProcessResult<unknown>, answered: readonly Conflict[]) => void;
    onSuppressGuide?: () => void;
    repair?: boolean;
  } = {},
) {
  const applyResolutionsWithProgress =
    opts.applyResolutionsWithProgress ??
    immediately(() => ({
      status: PROCESS_STATUS.Committed,
      state: {},
      // The command is opaque to U35; a stub is sufficient here.
      command: {} as never,
    }));
  const { unmount } = render(
    <ConflictResolutionModal<unknown>
      mapSettings={DEFAULT_PROJECT_SETTINGS}
      pending={pendingOf(conflicts)}
      applyResolutionsWithProgress={applyResolutionsWithProgress}
      captureCurrent={opts.captureCurrent}
      shapesFor={shapesFor}
      showGuide={opts.showGuide ?? false}
      onCancel={opts.onCancel}
      onCommitted={opts.onCommitted}
      onSuppressGuide={opts.onSuppressGuide}
      repair={opts.repair}
    />,
  );
  return { unmount };
}

describe('表示と確定の一時停止 (受け入れ基準 1)', () => {
  it('競合ありで専用モーダルと一時停止バナーを表示する', () => {
    renderModal([conflict('c1', FA, FB)]);
    expect(screen.getByTestId('conflict-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('conflict-paused-banner')).toHaveTextContent(
      '確定を一時停止',
    );
  });
});

describe('差し引きの案内の文 (B91)', () => {
  it('編集中は全て重なっている年は存在しなくなると言う', () => {
    renderModal([conflict('c1', FA, FB)]);
    expect(screen.getByText(POLICY_STRINGS.adjustNote)).toBeInTheDocument();
  });

  it('修復のときは形が残らない差し引きは選び直しになると言う（断る動きと合わせる）', () => {
    renderModal([conflict('c1', FA, FB)], { repair: true });
    expect(screen.getByText(POLICY_STRINGS.adjustNoteRepair)).toBeInTheDocument();
    expect(screen.queryByText(POLICY_STRINGS.adjustNote)).not.toBeInTheDocument();
  });
});

describe('全競合のリスト表示 (受け入れ基準 2, 教訓 5.1)', () => {
  it('複数競合の全行が漏れなく現れ、双方の表示名・種類・時間を表示する', () => {
    renderModal([conflict('c1', FA, FB), conflict('c2', FC, FD)]);
    expect(screen.getByTestId('conflict-row-c1')).toBeInTheDocument();
    const row2 = screen.getByTestId('conflict-row-c2');
    expect(row2).toBeInTheDocument();
    // Both participant display names appear in the c2 row (片落としなし).
    expect(within(row2).getAllByText(/名前-c/).length).toBeGreaterThan(0);
    expect(within(row2).getAllByText(/名前-d/).length).toBeGreaterThan(0);
    expect(within(row2).getByText('末端地物の重なり')).toBeInTheDocument();
    expect(within(row2).getByText('800年')).toBeInTheDocument();
  });

  it('未選択の件数を表示し、状態を行に反映する', () => {
    renderModal([conflict('c1', FA, FB), conflict('c2', FC, FD)]);
    expect(screen.getByTestId('conflict-remaining')).toHaveTextContent('未選択2件');
    expect(screen.getByTestId('conflict-row-c1')).toHaveAttribute('data-state', 'unresolved');
  });
});

describe('方針選択と確定抑止 (受け入れ基準 4 / 5)', () => {
  it('全件揃うまで適用ボタンは無効、揃うと有効化', async () => {
    const user = userEvent.setup();
    renderModal([conflict('c1', FA, FB), conflict('c2', FC, FD)]);
    const apply = screen.getByTestId('conflict-apply');
    const status = screen.getByTestId('conflict-apply-status');
    expect(apply).toBeDisabled();
    // B593: 適用できない間も、できるようになった後も、「残す地物を選ぶ」と表示する（「方針」とは書き
    // 分けない）。
    expect(status).toHaveTextContent('残す地物を選ぶと');
    await user.click(screen.getByTestId(`policy-c1-${String(FA)}`));
    expect(apply).toBeDisabled(); // c2 が未選択 (部分確定の禁止)
    await user.click(screen.getByTestId(`policy-c2-${String(FC)}`));
    expect(apply).toBeEnabled();
    expect(status).toHaveTextContent('残す地物を選びました');
    expect(screen.getByTestId('conflict-dialog')).not.toHaveTextContent('方針');
    expect(screen.getByTestId('conflict-row-c1')).toHaveAttribute('data-state', 'resolved');
  });

  it('適用は全解決方針を一度に U13 へ渡す (一括適用, 受け入れ基準 5)', async () => {
    const user = userEvent.setup();
    const apply = vi.fn<(r: readonly Resolution[]) => ProcessResult<unknown>>(
      () => ({
        status: PROCESS_STATUS.Committed,
        state: {},
        command: {} as never,
      }),
    );
    renderModal([conflict('c1', FA, FB), conflict('c2', FC, FD)], {
      applyResolutionsWithProgress: immediately(apply),
    });
    await user.click(screen.getByTestId(`policy-c1-${String(FB)}`));
    await user.click(screen.getByTestId(`policy-c2-${String(FC)}`));
    await user.click(screen.getByTestId('conflict-apply'));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]![0]).toEqual([
      { conflictId: 'c1', priorityFeatureId: FB, adjustFeatureId: FA },
      { conflictId: 'c2', priorityFeatureId: FC, adjustFeatureId: FD },
    ]);
  });
});

describe('再競合とエラー提示 (受け入れ基準 6)', () => {
  it('さらに競合ありで更新後リストへ再構成し、下書きを破棄する', async () => {
    const user = userEvent.setup();
    const apply = vi.fn(
      (): ProcessResult<unknown> => ({
        status: PROCESS_STATUS.ConflictsPending,
        conflicts: [conflict('c9', FA, FB)],
        trialState: {},
      }),
    );
    renderModal([conflict('c1', FA, FB)], { applyResolutionsWithProgress: immediately(apply) });
    await user.click(screen.getByTestId(`policy-c1-${String(FA)}`));
    await user.click(screen.getByTestId('conflict-apply'));
    // Re-構成: the new conflict appears, the old one is gone, apply re-disabled.
    expect(screen.getByTestId('conflict-row-c9')).toBeInTheDocument();
    expect(screen.queryByTestId('conflict-row-c1')).not.toBeInTheDocument();
    expect(screen.getByTestId('conflict-apply')).toBeDisabled();
  });

  it('拒否で日本語メッセージを表示し、内部不整合には報告ヒントを付ける', async () => {
    const user = userEvent.setup();
    const apply = vi.fn(
      (): ProcessResult<unknown> => ({
        status: PROCESS_STATUS.Rejected,
        kind: REJECTION_KIND.Internal,
        message: '内部処理で想定外の問題が発生しました。',
      }),
    );
    renderModal([conflict('c1', FA, FB)], { applyResolutionsWithProgress: immediately(apply) });
    await user.click(screen.getByTestId(`policy-c1-${String(FA)}`));
    await user.click(screen.getByTestId('conflict-apply'));
    const banner = screen.getByTestId('conflict-rejection');
    expect(banner).toHaveTextContent('内部処理で想定外の問題');
    expect(banner).toHaveTextContent('開発者へ報告してください');
  });

  it('B130: 削る側の形が残らなくて断られたら、どの地物が削れないのかを名前で言う', async () => {
    const user = userEvent.setup();
    const c = conflict('c1', FA, FB);
    renderModal([c], {
      applyResolutionsWithProgress: immediately(() => ({
        status: PROCESS_STATUS.Rejected,
        kind: REJECTION_KIND.ConstraintViolation,
        message: MSG_CONSTRAINT_VIOLATION,
        detail: { kind: UNTRIMMABLE_CONFLICT_KIND, conflict: c, adjustFeatureId: FB },
      })),
    });
    await user.click(screen.getByTestId(`policy-c1-${String(FA)}`));
    await user.click(screen.getByTestId('conflict-apply'));
    const banner = screen.getByTestId('conflict-rejection');
    expect(banner).toHaveTextContent(REJECTION_TEXT.untrimmable('名前-a', '名前-b', 1));
    expect(banner).toHaveTextContent('名前-bを残す側に選ぶか');
    expect(banner).not.toHaveTextContent('ほかの行');
    expect(banner).not.toHaveTextContent(MSG_CONSTRAINT_VIOLATION);
  });

  it('重なりが 2 行以上なら、ほかの行の選択も影響する場合があると言う', async () => {
    const user = userEvent.setup();
    const c1 = conflict('c1', FA, FB);
    const c2 = conflict('c2', FC, FD);
    renderModal([c1, c2], {
      applyResolutionsWithProgress: immediately(() => ({
        status: PROCESS_STATUS.Rejected,
        kind: REJECTION_KIND.ConstraintViolation,
        message: MSG_CONSTRAINT_VIOLATION,
        detail: { kind: UNTRIMMABLE_CONFLICT_KIND, conflict: c1, adjustFeatureId: FB },
      })),
    });
    await user.click(screen.getByTestId(`policy-c1-${String(FA)}`));
    await user.click(screen.getByTestId(`policy-c2-${String(FC)}`));
    await user.click(screen.getByTestId('conflict-apply'));
    const banner = screen.getByTestId('conflict-rejection');
    expect(banner).toHaveTextContent(REJECTION_TEXT.untrimmable('名前-a', '名前-b', 2));
    expect(banner).toHaveTextContent('ほかの行の選択も影響する場合があります');
  });

  it('拒否後は下書きを破棄し、同じ方針での再適用を抑止する (教訓 5.2 全経路で破棄)', async () => {
    const user = userEvent.setup();
    const apply = vi.fn(
      (): ProcessResult<unknown> => ({
        status: PROCESS_STATUS.Rejected,
        kind: REJECTION_KIND.Internal,
        message: '内部処理で想定外の問題が発生しました。',
      }),
    );
    renderModal([conflict('c1', FA, FB)], { applyResolutionsWithProgress: immediately(apply) });
    await user.click(screen.getByTestId(`policy-c1-${String(FA)}`));
    await user.click(screen.getByTestId('conflict-apply'));
    expect(apply).toHaveBeenCalledTimes(1);
    // 全経路で破棄: the spent draft is cleared (the radio is no longer checked) and
    // the Rejected modal is NOT immediately re-applicable with the same policy.
    expect(screen.getByTestId(`policy-c1-${String(FA)}`)).not.toBeChecked();
    const applyBtn = screen.getByTestId('conflict-apply');
    expect(applyBtn).toBeDisabled();
    await user.click(applyBtn);
    expect(apply).toHaveBeenCalledTimes(1); // no re-fire from the rejected phase.
  });

  it('B1537: 断られた後に［選択し直す］を押さず選び直したら、全部選んだ時点で適用できる', async () => {
    const user = userEvent.setup();
    const apply = vi.fn(
      (): ProcessResult<unknown> => ({
        status: PROCESS_STATUS.Rejected,
        kind: REJECTION_KIND.Internal,
        message: '内部処理で想定外の問題が発生しました。',
      }),
    );
    renderModal([conflict('c1', FA, FB), conflict('c2', FC, FD)], {
      applyResolutionsWithProgress: immediately(apply),
    });
    await user.click(screen.getByTestId(`policy-c1-${String(FA)}`));
    await user.click(screen.getByTestId(`policy-c2-${String(FC)}`));
    await user.click(screen.getByTestId('conflict-apply'));
    expect(screen.getByTestId('conflict-rejection')).toBeInTheDocument();
    expect(screen.getByTestId('conflict-apply')).toBeDisabled();

    // ［選択し直す］を押さず、そのまま残す地物を選び直す。
    await user.click(screen.getByTestId(`policy-c1-${String(FB)}`));
    await user.click(screen.getByTestId(`policy-c2-${String(FD)}`));

    expect(screen.queryByTestId('conflict-rejection')).not.toBeInTheDocument();
    expect(screen.getByTestId('conflict-row-c1')).toHaveAttribute('data-state', 'resolved');
    expect(screen.getByTestId('conflict-row-c2')).toHaveAttribute('data-state', 'resolved');
    expect(screen.getByTestId('conflict-apply')).toBeEnabled();
    expect(screen.getByTestId('conflict-apply-status')).not.toHaveTextContent(
      'すべての重なりで残す地物を選ぶと適用できます。',
    );
  });

  it('再競合ラウンドで shapesFor に当ラウンドの試行状態を渡す (ミニマップ陳腐化の防止)', async () => {
    // ITEM-1 lock: the conflict-preview minimap must read participant geometry
    // from the TRIAL state the current round was detected against — the
    // difference-adjusted (trimmed) root the orchestrator hands back — NOT the
    // opening/committed root. Otherwise after a resolution round the preview shows
    // stale pre-resolution shapes. We tag the opening trial state and the
    // re-conflict trial state distinctly and assert shapesFor receives the round's
    // trial state once the modal re-構成s (教訓 5.6 / 5.29 single truth source).
    const user = userEvent.setup();
    const openingTrial = { round: 0 };
    const reconflictTrial = { round: 1 };
    const apply = vi.fn(
      (): ProcessResult<unknown> => ({
        status: PROCESS_STATUS.ConflictsPending,
        conflicts: [conflict('c2', FC, FD)],
        trialState: reconflictTrial,
      }),
    );
    // Record every trial state shapesFor is invoked with.
    const seenTrials: unknown[] = [];
    const recordingShapesFor = (c: Conflict, trialState: unknown): ConflictShapes => {
      seenTrials.push(trialState);
      return { aFeatureId: c.a.featureId, aShape: TRI, bFeatureId: c.b.featureId, bShape: TRI };
    };
    render(
      <ConflictResolutionModal<unknown>
        mapSettings={DEFAULT_PROJECT_SETTINGS}
        pending={{
          status: PROCESS_STATUS.ConflictsPending,
          conflicts: [conflict('c1', FA, FB)],
          trialState: openingTrial,
        }}
        applyResolutionsWithProgress={immediately(apply)}
        shapesFor={recordingShapesFor}
        showGuide={false}
      />,
    );
    // Opening round previews against the opening trial state.
    expect(seenTrials).toContain(openingTrial);
    seenTrials.length = 0;
    // Resolve c1 → re-conflict surfaces c2 with the difference-adjusted trial root.
    await user.click(screen.getByTestId(`policy-c1-${String(FA)}`));
    await user.click(screen.getByTestId('conflict-apply'));
    expect(screen.getByTestId('conflict-row-c2')).toBeInTheDocument();
    // The preview now reads the ROUND'S trial state: the LATEST shapesFor call (the
    // settled re-構成 render) uses the difference-adjusted trial root, not the stale
    // opening root. (Intermediate transition renders may briefly re-use the opening
    // state, but the committed render — what the user sees — is the new trial.)
    expect(seenTrials).toContain(reconflictTrial);
    expect(seenTrials[seenTrials.length - 1]).toBe(reconflictTrial);
  });

  it('再競合では生き残る競合の選択を保持する (pruneDrafts; 教訓 5.5)', async () => {
    const user = userEvent.setup();
    // First apply (c1 chosen) → re-conflict surfacing c1 (survives) + c2 (new).
    const apply = vi.fn(
      (): ProcessResult<unknown> => ({
        status: PROCESS_STATUS.ConflictsPending,
        conflicts: [conflict('c1', FA, FB), conflict('c2', FC, FD)],
        trialState: {},
      }),
    );
    renderModal([conflict('c1', FA, FB)], { applyResolutionsWithProgress: immediately(apply) });
    await user.click(screen.getByTestId(`policy-c1-${String(FA)}`));
    await user.click(screen.getByTestId('conflict-apply'));
    // c1 still present AND its earlier choice is retained (pruned, not discarded),
    // so only the genuinely-new c2 still needs a policy.
    expect(screen.getByTestId(`policy-c1-${String(FA)}`)).toBeChecked();
    expect(screen.getByTestId('conflict-row-c2')).toHaveAttribute('data-state', 'unresolved');
  });

  it('B662: 2 回目の質問まで答えて確定したら、答えた全部の組を最初に出た順で渡す', async () => {
    const user = userEvent.setup();
    const c1 = conflict('c1', FA, FB);
    const c2 = conflict('c2', FC, FD);
    const c3 = conflict('c3', FA, FD);
    // 1 回目（c1）→ 2 回目は c1 が残り c2 が増える → 3 回目は c3 だけ → 確定。
    const rounds: ProcessResult<unknown>[] = [
      { status: PROCESS_STATUS.ConflictsPending, conflicts: [c1, c2], trialState: {} },
      { status: PROCESS_STATUS.ConflictsPending, conflicts: [c3], trialState: {} },
      { status: PROCESS_STATUS.Committed, state: {}, command: {} as never },
    ];
    const onCommitted = vi.fn();
    renderModal([c1], { applyResolutionsWithProgress: immediately(() => rounds.shift()!), onCommitted });
    await user.click(screen.getByTestId(`policy-c1-${String(FA)}`));
    await user.click(screen.getByTestId('conflict-apply'));
    await user.click(screen.getByTestId(`policy-c2-${String(FC)}`));
    await user.click(screen.getByTestId('conflict-apply'));
    await user.click(screen.getByTestId(`policy-c3-${String(FD)}`));
    await user.click(screen.getByTestId('conflict-apply'));
    expect(onCommitted).toHaveBeenCalledTimes(1);
    expect(onCommitted.mock.calls[0]?.[1]).toEqual([c1, c2, c3]);
  });

  it('B662: 1 回で確定したら、その回の組だけを渡す', async () => {
    const user = userEvent.setup();
    const c1 = conflict('c1', FA, FB);
    const onCommitted = vi.fn();
    renderModal([c1], { onCommitted });
    await user.click(screen.getByTestId(`policy-c1-${String(FA)}`));
    await user.click(screen.getByTestId('conflict-apply'));
    expect(onCommitted.mock.calls[0]?.[1]).toEqual([c1]);
  });
});

describe('拒否フェーズの行き止まり解消 (FR-115 / 教訓 5.2)', () => {
  it('拒否後に「選択し直す」で Resolving へ戻り、別方針で再適用できる', async () => {
    const user = userEvent.setup();
    // First apply → Rejected; after retry + re-pick, the second apply commits.
    let call = 0;
    const apply = vi.fn<(r: readonly Resolution[]) => ProcessResult<unknown>>(() => {
      call += 1;
      if (call === 1) {
        return {
          status: PROCESS_STATUS.Rejected,
          kind: REJECTION_KIND.Internal,
          message: '内部処理で想定外の問題が発生しました。',
        };
      }
      return { status: PROCESS_STATUS.Committed, state: {}, command: {} as never };
    });
    const onCancel = vi.fn();
    const onCommitted = vi.fn();
    renderModal([conflict('c1', FA, FB)], {
      applyResolutionsWithProgress: immediately(apply),
      onCancel,
      onCommitted,
    });

    // Round 1: pick a policy, apply → rejected.
    await user.click(screen.getByTestId(`policy-c1-${String(FA)}`));
    await user.click(screen.getByTestId('conflict-apply'));
    expect(screen.getByTestId('conflict-rejection')).toBeInTheDocument();
    // Dead-end-killer: a retry control exists in the rejection banner.
    const retry = screen.getByTestId('conflict-retry');
    expect(retry).toBeInTheDocument();

    // Retry: re-enter Resolving WITHOUT abandoning the operation (no onCancel),
    // the rejection banner clears and the spent draft is gone (apply re-disabled).
    await user.click(retry);
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.queryByTestId('conflict-rejection')).not.toBeInTheDocument();
    expect(screen.getByTestId(`policy-c1-${String(FA)}`)).not.toBeChecked();
    expect(screen.getByTestId('conflict-apply')).toBeDisabled();

    // Re-pick a DIFFERENT priority and apply again → commits this time.
    await user.click(screen.getByTestId(`policy-c1-${String(FB)}`));
    const applyBtn = screen.getByTestId('conflict-apply');
    expect(applyBtn).toBeEnabled();
    await user.click(applyBtn);
    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply.mock.calls[1]![0]).toEqual([
      { conflictId: 'c1', priorityFeatureId: FB, adjustFeatureId: FA },
    ]);
    expect(onCommitted).toHaveBeenCalledTimes(1);
  });
});

describe('キャンセルと一時状態の破棄 (受け入れ基準 7, 教訓 5.2)', () => {
  it('キャンセルは onCancel を呼び、ドメイン適用は行わない', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    const apply = vi.fn();
    renderModal([conflict('c1', FA, FB)], {
      onCancel,
      applyResolutionsWithProgress: immediately(apply),
    });
    await user.click(screen.getByTestId(`policy-c1-${String(FA)}`));
    await user.click(screen.getByTestId('conflict-cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(apply).not.toHaveBeenCalled();
  });

  // The dialog focuses on mount, Esc cancels, and Tab wraps
  // (受け入れ基準 9: フォーカスはモーダル内に留まる) via the shared focus-trap helper.
  it('マウント時にダイアログへフォーカスし、Esc でキャンセルする (a11y)', () => {
    const onCancel = vi.fn();
    renderModal([conflict('c1', FA, FB)], { onCancel });
    const dialog = screen.getByTestId('conflict-dialog');
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('Tab は末尾から先頭へ循環し、フォーカスが背面へ抜けない (受け入れ基準 9)', () => {
    renderModal([conflict('c1', FA, FB)]);
    const dialog = screen.getByTestId('conflict-dialog');
    const focusables = dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    last.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
  });
});

describe('確定後の onCommitted 再生成でも二重確定しない (回帰: phase ゲート, 教訓 5.2)', () => {
  // 回帰防止: App の onConflictCommitted は conflictState を deps に持つため、確定
  // （setConflictState 経由）の前後で識別子が変わり、ConflictResolutionModal の onCommitted
  // プロップ → useConflictResolution.apply が再生成される。apply は phase !== Resolving で制限し、
  // onCommitted を呼ぶ前に Committed へ遷移するので、再生成された apply は二度と確定できない。
  // ここではモーダルを実際に確定させた後、新しい onCommitted 参照で再レンダーし、apply ボタンが
  // 無効のままで apply も onCommitted も一度しか呼ばれないことを検証する。
  it('確定後に onCommitted を差し替えて再レンダーしても再確定できない', async () => {
    const user = userEvent.setup();
    const apply = vi.fn<(r: readonly Resolution[]) => ProcessResult<unknown>>(
      () => ({
        status: PROCESS_STATUS.Committed,
        state: {},
        command: {} as never,
      }),
    );
    const onCommittedA = vi.fn<(r: ProcessResult<unknown>) => void>();
    const onCommittedB = vi.fn<(r: ProcessResult<unknown>) => void>();

    const props = {
      pending: pendingOf([conflict('c1', FA, FB)]),
      applyResolutionsWithProgress: immediately(apply),
      shapesFor,
      showGuide: false as boolean,
      mapSettings: DEFAULT_PROJECT_SETTINGS,
    };

    const { rerender } = render(
      <ConflictResolutionModal<unknown> {...props} onCommitted={onCommittedA} />,
    );

    await user.click(screen.getByTestId(`policy-c1-${String(FA)}`));
    await user.click(screen.getByTestId('conflict-apply'));

    // 一度だけ確定した。
    expect(apply).toHaveBeenCalledTimes(1);
    expect(onCommittedA).toHaveBeenCalledTimes(1);

    // App 側で conflictState が変わり onCommitted が再生成される状況を再現:
    // 新しい onCommitted 参照を渡して再レンダー (apply も内部で再生成される)。
    act(() => {
      rerender(
        <ConflictResolutionModal<unknown> {...props} onCommitted={onCommittedB} />,
      );
    });

    // phase は Committed のまま — apply ボタンは無効で、押しても再確定しない。
    const applyBtn = screen.getByTestId('conflict-apply');
    expect(applyBtn).toBeDisabled();
    await user.click(applyBtn);

    // 二重確定なし: apply は依然 1 回、いずれの onCommitted も再発火しない。
    expect(apply).toHaveBeenCalledTimes(1);
    expect(onCommittedA).toHaveBeenCalledTimes(1);
    expect(onCommittedB).not.toHaveBeenCalled();
  });
});

describe('初回ガイド (受け入れ基準 8, FR-118)', () => {
  it('初回はガイドを表示、抑制で消えてアプリ設定へ反映、再表示できる', async () => {
    const user = userEvent.setup();
    const onSuppressGuide = vi.fn();
    renderModal([conflict('c1', FA, FB)], { showGuide: true, onSuppressGuide });
    expect(screen.getByTestId('conflict-guide')).toBeInTheDocument();
    await user.click(screen.getByText('今後表示しない'));
    expect(onSuppressGuide).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('conflict-guide')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('conflict-guide-reshow'));
    expect(screen.getByTestId('conflict-guide')).toBeInTheDocument();
  });

  it('showGuide=false なら初回からガイドは出ない (回帰防止)', () => {
    renderModal([conflict('c1', FA, FB)], { showGuide: false });
    expect(screen.queryByTestId('conflict-guide')).not.toBeInTheDocument();
  });
});

describe('重なる UI の入力層 (受け入れ基準 9, 教訓 5.14)', () => {
  it('バックドロップが背面へのポインタ入力を遮断する', () => {
    renderModal([conflict('c1', FA, FB)]);
    const backdrop = screen.getByTestId('conflict-backdrop');
    const handler = vi.fn();
    backdrop.parentElement!.addEventListener('pointerdown', handler);
    fireEvent.pointerDown(backdrop);
    // The backdrop stops propagation, so the ancestor (背面 surface) never sees it.
    expect(handler).not.toHaveBeenCalled();
  });

  it('画面の外を押しても、フォーカスは画面の中に残る', async () => {
    renderModal([conflict('c1', FA, FB)]);
    const dialog = screen.getByTestId('conflict-dialog');
    await userEvent.click(screen.getByTestId('conflict-backdrop'));
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('下の確認の画面にフォーカスが残っていても、外を押せば重なりの解決へ移り、Esc は下に届かない', async () => {
    const [cancelBelow, cancelAbove] = [vi.fn(), vi.fn()];
    render(
      <ImpactConfirmDialog
        testIdPrefix="below" title="題" groups={[]} confirmLabel="実行" cancelLabel="やめる"
        onConfirm={() => {}} onCancel={cancelBelow}
      />,
    );
    const below = screen.getByTestId('below');
    renderModal([conflict('c1', FA, FB)], { onCancel: cancelAbove });
    // 後から上に出ても、フォーカスは下の画面に残る。
    expect(below.contains(document.activeElement)).toBe(true);

    await userEvent.click(screen.getByTestId('conflict-backdrop'));
    expect(document.activeElement).toBe(screen.getByTestId('conflict-dialog'));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(cancelAbove).toHaveBeenCalledTimes(1);
    expect(cancelBelow).not.toHaveBeenCalled();
  });
});

describe('色見本と冒頭の言い換え（N-17・V13）', () => {
  function renderWithColors(colors: Record<string, string>, conflicts: Conflict[] = [conflict('c1', FA, FB)]): void {
    render(
      <ConflictResolutionModal<unknown>
        mapSettings={DEFAULT_PROJECT_SETTINGS}
        pending={pendingOf(conflicts)}
        applyResolutionsWithProgress={vi.fn()}
        shapesFor={shapesFor}
        colorFor={(_c, fid) => colors[String(fid)]}
        showGuide={false}
      />,
    );
  }

  it('冒頭の文はそのままに、「国境を持つ面」の言い換えが添えてある', () => {
    renderWithColors({});
    expect(screen.getByTestId('conflict-paused-banner')).toHaveTextContent('末端地物どうしの重なり');
    expect(screen.getByTestId('conflict-paraphrase')).toHaveTextContent('国境を持つ面');
  });

  it('行とラジオに、地図の塗りの色の色見本が付く（色が引けない地物には付けない）', () => {
    renderWithColors({ a: '#112233', b: '#445566' });
    const row = screen.getByTestId('conflict-row-c1');
    const swatches = within(within(row).getByTestId('conflict-row-features')).getAllByTestId(
      'conflict-participant-swatch',
    );
    expect(swatches.map((s) => s.getAttribute('data-color'))).toEqual(['#112233', '#445566']);
    // 文字としては従来どおり「A ／ B」と読める（色見本は読み上げない飾り）。
    expect(within(row).getByTestId('conflict-row-features')).toHaveTextContent('名前-a ／ 名前-b');
    const options = within(row).getAllByTestId('policy-choice-option');
    expect(within(options[0]!).getByTestId('conflict-participant-swatch')).toHaveAttribute(
      'data-color',
      '#112233',
    );
  });

  it('色が引けなければ色見本を出さない', () => {
    renderWithColors({});
    expect(screen.queryAllByTestId('conflict-participant-swatch')).toHaveLength(0);
  });

  // 色見本で見分けられないときは番号札。
  it('2 つの色見本が同じなら、行・ラジオ・地図の下見に番号札（①②）が付く', () => {
    renderWithColors({ a: '#4e79a7', b: '#4e79a7' });
    const row = screen.getByTestId('conflict-row-c1');
    const features = within(row).getByTestId('conflict-row-features');
    expect(
      within(features).getAllByTestId('conflict-participant-tag').map((t) => t.textContent),
    ).toEqual(['①', '②']);
    const options = within(row).getAllByTestId('policy-choice-option');
    expect(within(options[0]!).getByTestId('conflict-participant-tag')).toHaveTextContent('①');
    expect(within(options[1]!).getByTestId('conflict-participant-tag')).toHaveTextContent('②');
    expect(screen.getByTestId('conflict-preview-c1')).toHaveAttribute('data-tags', '①②');
  });

  it('近い色（明るさが 1 段ちがう程度）でも番号札が付く', () => {
    renderWithColors({ a: '#2e7d32', b: '#388e3c' });
    expect(screen.getAllByTestId('conflict-participant-tag').length).toBeGreaterThan(0);
  });

  it('見分けられる色なら番号札を出さない', () => {
    renderWithColors({ a: '#4e79a7', b: '#f28e2b' });
    expect(screen.queryAllByTestId('conflict-participant-tag')).toHaveLength(0);
    expect(screen.getByTestId('conflict-preview-c1')).toHaveAttribute('data-tags', '');
  });

  it('色見本を出さない宿主（colorFor なし）では番号札も出さない', () => {
    render(
      <ConflictResolutionModal<unknown>
        mapSettings={DEFAULT_PROJECT_SETTINGS}
        pending={pendingOf([conflict('c1', FA, FB)])}
        applyResolutionsWithProgress={vi.fn()}
        shapesFor={shapesFor}
        showGuide={false}
      />,
    );
    expect(screen.queryAllByTestId('conflict-participant-tag')).toHaveLength(0);
  });

  // 名前が同じ 2 件は、色が少し違うだけでは、どちらを残すのかを読み取れない（B1511）。
  it('画面に出る名前が同じなら、色で見分けられても、行・ラジオ・地図の下見に番号札が付く', () => {
    renderWithColors({ a: '#4e79a7', b: '#f28e2b' }, [conflict('c1', FA, FB, '???州')]);
    const row = screen.getByTestId('conflict-row-c1');
    const features = within(row).getByTestId('conflict-row-features');
    expect(
      within(features).getAllByTestId('conflict-participant-tag').map((t) => t.textContent),
    ).toEqual(['①', '②']);
    const options = within(row).getAllByTestId('policy-choice-option');
    expect(within(options[0]!).getByTestId('conflict-participant-tag')).toHaveTextContent('①');
    expect(within(options[1]!).getByTestId('conflict-participant-tag')).toHaveTextContent('②');
    expect(screen.getByTestId('conflict-preview-c1')).toHaveAttribute('data-tags', '①②');
  });

  it('番号札は行ごとに決める（名前が同じ行にだけ付き、小さい地図は選んだ行に合わせる）', async () => {
    renderWithColors({ a: '#4e79a7', b: '#f28e2b', c: '#59a14f', d: '#e15759' }, [
      conflict('c1', FA, FB),
      conflict('c2', FC, FD, '???州'),
    ]);
    expect(within(screen.getByTestId('conflict-row-c1')).queryAllByTestId('conflict-participant-tag')).toHaveLength(0);
    expect(within(screen.getByTestId('conflict-row-c2')).getAllByTestId('conflict-participant-tag')).toHaveLength(4);
    expect(screen.getByTestId('conflict-preview-c1')).toHaveAttribute('data-tags', '');
    await userEvent.click(screen.getByTestId('conflict-row-select-c2'));
    expect(screen.getByTestId('conflict-preview-c2')).toHaveAttribute('data-tags', '①②');
  });

  it('色見本を出さない宿主でも、名前が同じなら番号札を出す', () => {
    render(
      <ConflictResolutionModal<unknown>
        mapSettings={DEFAULT_PROJECT_SETTINGS}
        pending={pendingOf([conflict('c1', FA, FB, '???州')])}
        applyResolutionsWithProgress={vi.fn()}
        shapesFor={shapesFor}
        showGuide={false}
      />,
    );
    expect(screen.getAllByTestId('conflict-participant-tag').map((t) => t.textContent)).toEqual(['①', '②', '①', '②']);
    expect(screen.getByTestId('conflict-preview-c1')).toHaveAttribute('data-tags', '①②');
  });

  it('凡例の各行にミニマップと同じ色の色見本があり、選ぶ前だけ灰色の行が出る', () => {
    renderWithColors({});
    expect(screen.getByTestId('conflict-legend-swatch-neutral')).toHaveAttribute('data-color', '#9e9e9e');
    expect(screen.getByTestId('conflict-legend-swatch-priority')).toHaveAttribute('data-color', '#2e7d32');
    expect(screen.getByTestId('conflict-legend-swatch-remaining')).toHaveAttribute('data-color', '#1565c0');
    expect(screen.getByTestId('conflict-legend-swatch-overlap')).toHaveAttribute('data-color', '#c62828');
    fireEvent.click(screen.getByTestId(`policy-c1-${String(FA)}`));
    expect(screen.queryByTestId('conflict-legend-neutral')).toBeNull();
  });
});

describe('B4 progress: conflict modal', () => {
  it('only the final result reaches the host; while busy the choices and apply are locked', () => {
    let request: ProgressRequest<unknown> | undefined;
    const commit = vi.fn();
    const cancel = vi.fn();
    const apply = vi.fn<ApplyResolutionsWithProgress<unknown>>((_r, req) => {
      request = req;
      req.onProgress({ stage: 'trim', round: 1, current: 1, total: 2 });
    });
    renderModal([conflict('c1', FA, FB)], { applyResolutionsWithProgress: apply, onCommitted: commit, onCancel: cancel });
    fireEvent.click(screen.getByTestId('policy-c1-a'));
    fireEvent.click(screen.getByTestId('conflict-apply'));
    expect(screen.getByTestId('conflict-progress')).toHaveTextContent('1巡目 1/2');
    expect(screen.getByTestId('conflict-cancel')).toBeEnabled();
    expect(screen.getByTestId('policy-c1-b')).toBeDisabled();
    fireEvent.click(screen.getByTestId('conflict-apply'));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    act(() => request!.onProgress({ stage: 'detect', slice: { current: 2, total: 4 } }));
    expect(screen.getByTestId('conflict-progress')).toHaveTextContent('断面 2/4');
    act(() => request!.onFinished({ status: PROCESS_STATUS.Committed, state: {}, command: {} as never }));
    expect(commit).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('conflict-progress')).not.toBeInTheDocument();
  });
  it('B490: 適用が進んでいる間も Esc でやめられ、遅れて届いた結果は確定しない', () => {
    let request: ProgressRequest<unknown> | undefined;
    const commit = vi.fn();
    const cancel = vi.fn();
    const apply = vi.fn<ApplyResolutionsWithProgress<unknown>>((_r, req) => {
      request = req;
      req.onProgress({ stage: 'trim', round: 1, current: 1, total: 2 });
    });
    renderModal([conflict('c1', FA, FB)], { applyResolutionsWithProgress: apply, onCommitted: commit, onCancel: cancel });
    fireEvent.click(screen.getByTestId('policy-c1-a'));
    fireEvent.click(screen.getByTestId('conflict-apply'));
    expect(screen.getByTestId('conflict-progress')).toHaveTextContent('1巡目 1/2');
    // 選択と適用は進んでいる間は触れないが、やめる道だけは開けておく（B490）。
    expect(screen.getByTestId('conflict-cancel')).toBeEnabled();
    expect(screen.getByTestId('policy-c1-b')).toBeDisabled();
    fireEvent.click(screen.getByTestId('conflict-apply'));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(request!.isCurrent()).toBe(true);
    fireEvent.keyDown(screen.getByTestId('conflict-dialog'), { key: 'Escape' });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
    // 計算の側へも「もう要らない」が伝わる（次の区切りで止まる）。
    expect(request!.isCurrent()).toBe(false);
    expect(screen.queryByTestId('conflict-progress')).not.toBeInTheDocument();
    // やめた後に遅れて届いた結果・進捗は、確定にも表示にもならない。
    act(() => request!.onProgress({ stage: 'detect', slice: { current: 2, total: 4 } }));
    act(() => request!.onFinished({ status: PROCESS_STATUS.Committed, state: {}, command: {} as never }));
    expect(commit).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('conflict-progress')).not.toBeInTheDocument();
  });
  it('B490: 適用が進んでいる間に［キャンセル］を押してもやめられる', () => {
    let request: ProgressRequest<unknown> | undefined;
    const commit = vi.fn();
    const cancel = vi.fn();
    renderModal([conflict('c1', FA, FB)], {
      applyResolutionsWithProgress: (_r, req) => {
        request = req;
        req.onProgress({ stage: 'trim', round: 1, current: 1, total: 2 });
      },
      onCommitted: commit,
      onCancel: cancel,
    });
    fireEvent.click(screen.getByTestId('policy-c1-a'));
    fireEvent.click(screen.getByTestId('conflict-apply'));
    fireEvent.click(screen.getByTestId('conflict-cancel'));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(request!.isCurrent()).toBe(false);
    act(() => request!.onFinished({ status: PROCESS_STATUS.Committed, state: {}, command: {} as never }));
    expect(commit).not.toHaveBeenCalled();
  });
  it('確定した後に Esc や［キャンセル］が届いても、取消しは届かない', () => {
    const commit = vi.fn();
    const cancel = vi.fn();
    renderModal([conflict('c1', FA, FB)], {
      applyResolutionsWithProgress: (_r, req) => {
        req.onFinished({ status: PROCESS_STATUS.Committed, state: {}, command: {} as never });
      },
      onCommitted: commit,
      onCancel: cancel,
    });
    fireEvent.click(screen.getByTestId('policy-c1-a'));
    fireEvent.click(screen.getByTestId('conflict-apply'));
    expect(commit).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByTestId('conflict-dialog'), { key: 'Escape' });
    fireEvent.click(screen.getByTestId('conflict-cancel'));
    expect(cancel).not.toHaveBeenCalled();
  });
  it('画面が外れたら計算をやめ、遅れて届いた結果を渡さない', () => {
    let request: ProgressRequest<unknown> | undefined;
    const commit = vi.fn();
    const { unmount } = renderModal([conflict('c1', FA, FB)], { captureCurrent: () => () => true, onCommitted: commit,
      applyResolutionsWithProgress: (_r, req) => { request = req; req.onProgress({ stage: 'detect' }); } });
    fireEvent.click(screen.getByTestId('policy-c1-a'));
    fireEvent.click(screen.getByTestId('conflict-apply'));
    unmount();
    expect(request!.isCurrent()).toBe(false);
    request!.onFinished({ status: PROCESS_STATUS.Committed, state: {}, command: {} as never });
    expect(commit).not.toHaveBeenCalled();
  });
  it('stale modal does not apply the late result', () => {
    let request: ProgressRequest<unknown> | undefined;
    let current = true;
    const commit = vi.fn();
    renderModal([conflict('c1', FA, FB)], { captureCurrent: () => () => current, onCommitted: commit,
      applyResolutionsWithProgress: (_r, req) => { request = req; req.onProgress({ stage: 'detect' }); } });
    fireEvent.click(screen.getByTestId('policy-c1-a'));
    fireEvent.click(screen.getByTestId('conflict-apply'));
    current = false;
    act(() => request!.onFinished({ status: PROCESS_STATUS.Committed, state: {}, command: {} as never }));
    expect(commit).not.toHaveBeenCalled();
    expect(screen.queryByTestId('conflict-progress')).not.toBeInTheDocument();
    expect(screen.getByTestId('policy-c1-a')).toBeChecked();
    expect(screen.getByRole('alert')).toHaveTextContent('記録しませんでした');
  });
  it('照合の基準は適用を押した時点で捕捉する（開いている間の変化では古くならない）', () => {
    let request: ProgressRequest<unknown> | undefined;
    let state = '開いた時点';
    const commit = vi.fn();
    renderModal([conflict('c1', FA, FB)], {
      captureCurrent: () => { const atApply = state; return () => state === atApply; },
      onCommitted: commit,
      applyResolutionsWithProgress: (_r, req) => { request = req; },
    });
    // 画面を開いてから適用を押すまでの無害な変化。
    state = '適用を押した時点';
    fireEvent.click(screen.getByTestId('policy-c1-a'));
    fireEvent.click(screen.getByTestId('conflict-apply'));
    act(() => request!.onFinished({ status: PROCESS_STATUS.Committed, state: {}, command: {} as never }));
    expect(commit).toHaveBeenCalledTimes(1);
  });
});

describe('一つの行だけを反転しても解けない重なり', () => {
  it('U13の先に削った結果が後の両方の選択を拒むとき、未試行案を示し、利用者が適用したときだけ進む', async () => {
    const user = userEvent.setup();
    const rows = [conflict('c1', FA, FB), conflict('c2', FA, FC)];
    type State = { readonly prefix?: FeatureId; readonly final?: boolean };
    const root: State = {};
    const proposal = createEditProposal(FA, timePointYear(800), {});
    // 実在の地図の代わりに、U13 が削る順を固定したテストデータ: c1 で A を残すと、その中間状態では
    // c2 の両側が拒否される。c1 を B にすれば通る。
    const ports: ConsistencyPorts<State, object> = {
      applyProposal: () => ({}),
      checkTime: () => ({ ok: true }),
      checkConstraints: () => [],
      detectSpatial: (state) => state.final ? [] : rows,
      applyResolutionSteps: immediateSteps((state, c, r) => {
        if (c === rows[0]) return { prefix: r.priorityFeatureId };
        return state.prefix === FB ? { ...state, final: true } : undefined;
      }),
      makeCommand: () => createCompositeCommand<State>('retry', []),
    };
    const initial = startProcess(root, proposal, ports);
    expect(initial.status).toBe(PROCESS_STATUS.ConflictsPending);
    const apply = vi.fn((r: readonly Resolution[]) => finishProcessSteps(applyResolutionSteps(root, proposal, r, ports)));
    const onCommitted = vi.fn();
    renderModal(rows, { applyResolutionsWithProgress: immediately(apply), onCommitted, captureCurrent: () => () => true });
    await user.click(screen.getByTestId(`policy-c1-${FA}`));
    await user.click(screen.getByTestId(`policy-c2-${FA}`));
    await user.click(screen.getByTestId('conflict-apply'));
    expect(screen.getByTestId('conflict-rejection')).toBeInTheDocument();
    expect(onCommitted).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('conflict-retry'));
    await user.click(screen.getByTestId(`policy-c1-${FA}`));
    await user.click(screen.getByTestId(`policy-c2-${FC}`));
    await user.click(screen.getByTestId('conflict-apply'));
    expect(screen.getByTestId('conflict-rejection')).toBeInTheDocument();
    expect(onCommitted).not.toHaveBeenCalled();
    // 2 行目はどちらを残しても拒否された。まだ試していない組で、自分で選んだ残し方に最も近いのは 1 行目を変える
    // 組。
    expect(screen.getByTestId('conflict-retry-guide')).toHaveTextContent(ACTION_STRINGS.retryNext(['名前-a／名前-b']));
    // 先の行まで選び直す案。ボタンを押しても確定しない。
    await user.click(screen.getByTestId('conflict-retry-untried'));
    expect(screen.getByTestId(`policy-c1-${FB}`)).toBeChecked();
    // 2 行目は断られたときの選び方のまま。変わった 1 行目にだけ印が付く。
    expect(screen.getByTestId(`policy-c2-${FC}`)).toBeChecked();
    expect(within(screen.getByTestId('conflict-row-c1')).getByTestId('conflict-row-changed')).toHaveTextContent(
      CONFLICT_ROW_TEXT.changedFromOwnChoice,
    );
    expect(within(screen.getByTestId('conflict-row-c2')).queryByTestId('conflict-row-changed')).not.toBeInTheDocument();
    expect(apply).toHaveBeenCalledTimes(2);
    expect(onCommitted).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('conflict-apply'));
    expect(apply).toHaveBeenCalledTimes(3);
    expect(onCommitted).toHaveBeenCalledTimes(1);
    expect(root).toEqual({});
  });
});

describe('選び直し案は同じ試行に限る', () => {
  const a = conflict('first', FA, FB);
  const b = conflict('later', FA, FC);
  const reject = (c: Conflict, adjustFeatureId: FeatureId = c.b.featureId): ProcessResult<unknown> => ({
    status: PROCESS_STATUS.Rejected,
    kind: REJECTION_KIND.ConstraintViolation,
    message: MSG_CONSTRAINT_VIOLATION,
    detail: { kind: UNTRIMMABLE_CONFLICT_KIND, conflict: c, adjustFeatureId },
  });
  it('再競合の行へ移った後の断りは初期の行の組合せとして数えない', () => {
    const apply = vi.fn()
      .mockReturnValueOnce(pendingOf([b]))
      .mockReturnValueOnce(reject(b));
    renderModal([a], { applyResolutionsWithProgress: immediately(apply), captureCurrent: () => () => true });
    fireEvent.click(screen.getByTestId('policy-first-a'));
    fireEvent.click(screen.getByTestId('conflict-apply'));
    fireEvent.click(screen.getByTestId('policy-later-a'));
    fireEvent.click(screen.getByTestId('conflict-apply'));
    expect(screen.getByTestId('conflict-rejection')).toBeInTheDocument();
    expect(screen.queryByTestId('conflict-retry-untried')).not.toBeInTheDocument();
  });

  it('記録が変わったら案だけを選んでも以前の選択を置かない', () => {
    let current = true;
    const apply = vi.fn(() => reject(a));
    renderModal([a], { applyResolutionsWithProgress: immediately(apply), captureCurrent: () => () => current });
    fireEvent.click(screen.getByTestId('policy-first-a'));
    fireEvent.click(screen.getByTestId('conflict-apply'));
    expect(screen.getByTestId('conflict-retry-untried')).toBeInTheDocument();
    current = false;
    fireEvent.click(screen.getByTestId('conflict-retry-untried'));
    expect(screen.queryByTestId('conflict-retry-untried')).not.toBeInTheDocument();
    expect(screen.getByTestId('conflict-apply')).toBeDisabled();
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('内部エラーになった選び方は試した分として覚え、未試行としてまた置かない', () => {
    const apply = vi.fn()
      .mockReturnValueOnce({
        status: PROCESS_STATUS.Rejected,
        kind: REJECTION_KIND.Internal,
        message: MSG_INTERNAL_ERROR,
      })
      .mockReturnValueOnce(reject(a));
    renderModal([a], { applyResolutionsWithProgress: immediately(apply), captureCurrent: () => () => true });
    fireEvent.click(screen.getByTestId('policy-first-a'));
    fireEvent.click(screen.getByTestId('conflict-apply'));
    // 内部エラーになった a 側は試した分に入り、案は b 側だけを置く。
    fireEvent.click(screen.getByTestId('conflict-retry-untried'));
    expect(screen.getByTestId('policy-first-b')).toBeChecked();
    fireEvent.click(screen.getByTestId('conflict-apply'));
    expect(screen.queryByTestId('conflict-retry-untried')).not.toBeInTheDocument();
    expect(screen.getByTestId('conflict-rejection')).toHaveTextContent(ACTION_STRINGS.retryNone(2));
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it('1 行の両方が断られたら、未試行案があると言わず、もう断られた選び方も勧めない', () => {
    const apply = vi.fn((r: readonly Resolution[]) =>
      reject(a, r[0]!.priorityFeatureId === a.a.featureId ? a.b.featureId : a.a.featureId));
    renderModal([a], { applyResolutionsWithProgress: immediately(apply), captureCurrent: () => () => true });
    fireEvent.click(screen.getByTestId('policy-first-a'));
    fireEvent.click(screen.getByTestId('conflict-apply'));
    // 1 回目: 何が起きたかと、まだ試していない選び方で変わる行を言う。
    const first = screen.getByTestId('conflict-rejection');
    expect(first).toHaveTextContent(REJECTION_TEXT.untrimmableFact('名前-a', '名前-b'));
    expect(first).toHaveTextContent(ACTION_STRINGS.retryNext(['名前-a／名前-b']));
    fireEvent.click(screen.getByTestId('conflict-retry-untried'));
    fireEvent.click(screen.getByTestId('conflict-apply'));
    expect(screen.queryByTestId('conflict-retry-untried')).not.toBeInTheDocument();
    const second = screen.getByTestId('conflict-rejection');
    expect(second).toHaveTextContent(REJECTION_TEXT.untrimmableFact('名前-b', '名前-a'));
    expect(second).toHaveTextContent(ACTION_STRINGS.retryNone(2));
    // 「名前-a を残す側に選ぶか」は、その選び方がすでに拒否されているため表示しない（案内のない場面の文は
    // 出さない）。
    expect(second).not.toHaveTextContent(REJECTION_TEXT.untrimmable('名前-b', '名前-a', 1));
    expect(apply).toHaveBeenCalledTimes(2);
  });
});

it('同じ根を確認する口の無い経路では、未試行と断言しない', () => {
  const c = conflict('single', FA, FB);
  renderModal([c], {
    applyResolutionsWithProgress: immediately(() => ({
      status: PROCESS_STATUS.Rejected,
      kind: REJECTION_KIND.ConstraintViolation,
      message: MSG_CONSTRAINT_VIOLATION,
      detail: { kind: UNTRIMMABLE_CONFLICT_KIND, conflict: c, adjustFeatureId: FB },
    })),
  });
  fireEvent.click(screen.getByTestId('policy-single-a'));
  fireEvent.click(screen.getByTestId('conflict-apply'));
  expect(screen.queryByTestId('conflict-retry-untried')).not.toBeInTheDocument();
});

describe('断られた後の次の手（B468）', () => {
  const r1 = conflict('r1', FA, FB);
  const r2 = conflict('r2', FC, FD);
  const r3 = conflict('r3', FA, FD);
  /** 確定する形の検査による断り（どの選び方でも返す）。 */
  const gate = {
    status: PROCESS_STATUS.Rejected,
    kind: REJECTION_KIND.ConstraintViolation,
    message: MSG_CONSTRAINT_VIOLATION,
    detail: [{ kind: 'ring-hierarchy' }],
  } as const;
  const alwaysRefuse = () => vi.fn((): ProcessResult<unknown> => gate);
  const chooseAndApply = (choices: readonly string[]): void => {
    for (const id of choices) fireEvent.click(screen.getByTestId(id));
    fireEvent.click(screen.getByTestId('conflict-apply'));
  };

  it('断りの文に続けて、選び方を変える手と、案が変える行を言う。案を置いただけでは確定しない', () => {
    const apply = alwaysRefuse();
    const onCommitted = vi.fn();
    renderModal([r1, r2, r3], { applyResolutionsWithProgress: immediately(apply), onCommitted, captureCurrent: () => () => true });
    chooseAndApply(['policy-r1-a', 'policy-r2-c', 'policy-r3-a']);
    const banner = screen.getByTestId('conflict-rejection');
    expect(banner).toHaveTextContent(gate.message);
    // 変わる行を、置く前に言う（1 行だけ。同数なら下の行から）。
    expect(screen.getByTestId('conflict-retry-guide')).toHaveTextContent(ACTION_STRINGS.retryNext(['名前-a／名前-d']));
    fireEvent.click(screen.getByTestId('conflict-retry-untried'));
    expect(screen.getByTestId('policy-r1-a')).toBeChecked();
    expect(screen.getByTestId('policy-r2-c')).toBeChecked();
    expect(screen.getByTestId('policy-r3-d')).toBeChecked();
    expect(screen.getAllByTestId('conflict-row-changed')).toHaveLength(1);
    expect(within(screen.getByTestId('conflict-row-r3')).getByTestId('conflict-row-changed')).toHaveTextContent(
      CONFLICT_ROW_TEXT.changedFromOwnChoice,
    );
    expect(apply).toHaveBeenCalledTimes(1);
    expect(onCommitted).not.toHaveBeenCalled();
  });

  it('案を重ねても、変えるのは自分で選んだ残し方から 1 行ずつ（前の案の変更を持ち越さない）', () => {
    renderModal([r1, r2, r3], { applyResolutionsWithProgress: immediately(alwaysRefuse()), captureCurrent: () => () => true });
    chooseAndApply(['policy-r1-a', 'policy-r2-c', 'policy-r3-a']);
    fireEvent.click(screen.getByTestId('conflict-retry-untried'));
    fireEvent.click(screen.getByTestId('conflict-apply'));
    // 2 つ目の案: 2 行目だけを変え、3 行目は自分で選んだ a に戻す（a・d・d にはしない）。
    expect(screen.getByTestId('conflict-retry-guide')).toHaveTextContent(ACTION_STRINGS.retryNext(['名前-c／名前-d']));
    fireEvent.click(screen.getByTestId('conflict-retry-untried'));
    expect(screen.getByTestId('policy-r1-a')).toBeChecked();
    expect(screen.getByTestId('policy-r2-d')).toBeChecked();
    expect(screen.getByTestId('policy-r3-a')).toBeChecked();
    expect(screen.getAllByTestId('conflict-row-changed')).toHaveLength(1);
    expect(within(screen.getByTestId('conflict-row-r2')).getByTestId('conflict-row-changed')).toBeInTheDocument();
  });

  it('置いた案を利用者が選び直して［適用］したら、その選び方が次の案の基準になる。選び直した行の印は消える', () => {
    renderModal([r1, r2, r3], { applyResolutionsWithProgress: immediately(alwaysRefuse()), captureCurrent: () => () => true });
    chooseAndApply(['policy-r1-a', 'policy-r2-c', 'policy-r3-a']);
    fireEvent.click(screen.getByTestId('conflict-retry-untried'));
    // 案（a・c・d）の 1 行目を b に選び直しても、3 行目の印は残る。3 行目を選び直すと消える。
    fireEvent.click(screen.getByTestId('policy-r1-b'));
    expect(screen.getAllByTestId('conflict-row-changed')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('policy-r3-a'));
    expect(screen.queryByTestId('conflict-row-changed')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('conflict-apply'));
    fireEvent.click(screen.getByTestId('conflict-retry-untried'));
    // 基準は利用者が適用した b・c・a。そこから 3 行目だけを変える（1 行目は b のまま）。
    expect(screen.getByTestId('policy-r1-b')).toBeChecked();
    expect(screen.getByTestId('policy-r2-c')).toBeChecked();
    expect(screen.getByTestId('policy-r3-d')).toBeChecked();
  });

  it('行が 8 行より多くても案を示す', () => {
    const many = Array.from({ length: 12 }, (_, n) => conflict(`m${String(n)}`, FA, asFeatureId(`x${String(n)}`)));
    const last = many[many.length - 1]!;
    renderModal(many, { applyResolutionsWithProgress: immediately(alwaysRefuse()), captureCurrent: () => () => true });
    chooseAndApply(many.map((c) => `policy-${c.id}-${String(c.b.featureId)}`));
    expect(screen.getByTestId('conflict-retry-guide')).toHaveTextContent(
      ACTION_STRINGS.retryNext([`名前-a／名前-${String(last.b.featureId)}`]),
    );
    fireEvent.click(screen.getByTestId('conflict-retry-untried'));
    expect(screen.getByTestId(`policy-${last.id}-a`)).toBeChecked();
    expect(screen.getByTestId(`policy-${many[0]!.id}-${String(many[0]!.b.featureId)}`)).toBeChecked();
  });
});


describe('B1293/B1294: 下見の計算回数と実画素', () => {
  it('別行だけの優先変更では下見を解決も描き直しもしない', () => {
    const ctx = new FakeContext2D();
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    try {
      const shapes = vi.fn(shapesFor);
      const pending = pendingOf([conflict('c1', FA, FB), conflict('c2', FC, FD)]);
      render(<ConflictResolutionModal pending={pending} shapesFor={shapes} showGuide={false} mapSettings={DEFAULT_PROJECT_SETTINGS}
        applyResolutionsWithProgress={vi.fn()} />);
      const count = shapes.mock.calls.length, paints = ctx.clearRects;
      expect(count).toBeGreaterThan(0);
      expect(paints).toBeGreaterThan(0);
      fireEvent.click(screen.getByTestId(`policy-c2-${String(FC)}`));
      expect(shapes.mock.calls.length).toBe(count);
      expect(ctx.clearRects).toBe(paints);
      fireEvent.click(screen.getByTestId(`policy-c1-${String(FA)}`));
      expect(ctx.clearRects).toBe(paints+1);
      expect(shapes.mock.calls.length).toBe(count);
      fireEvent.click(screen.getByTestId('conflict-row-select-c2'));
      expect(shapes.mock.calls.length).toBe(count+1);
      expect(ctx.clearRects).toBe(paints+2);
    } finally { spy.mockRestore(); }
  });

  it('DPR は明示値を優先し、窓の倍率変更では描き直さない', () => {
    const ctx = new FakeContext2D();
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    const mockQueue: Array<Set<() => void>> = [];
    const descriptor = Object.getOwnPropertyDescriptor(window,'matchMedia');
    Object.defineProperty(window,'matchMedia',{configurable:true,value:()=> {
      const queue = new Set<() => void>();
      mockQueue.push(queue);
      return {addEventListener: (_: string, callback: () => void) => queue.add(callback),
        removeEventListener: (_: string, callback: () => void) => queue.delete(callback)};
    }});
    const ratio = Object.getOwnPropertyDescriptor(window,'devicePixelRatio');
    try {
      Object.defineProperty(window,'devicePixelRatio',{configurable:true,value:2});
      const pending = pendingOf([conflict('explicit',FA,FB)]);
      const result = render(<ConflictResolutionModal pending={pending} shapesFor={shapesFor} mapSettings={DEFAULT_PROJECT_SETTINGS}
        showGuide={false} applyResolutionsWithProgress={vi.fn()} devicePixelRatio={1.5}/>);
      const canvas = screen.getByTestId('conflict-preview-explicit') as HTMLCanvasElement;
      expect([canvas.width,canvas.height]).toEqual([330,330]);
      const paint=ctx.clearRects;
      expect(mockQueue).toHaveLength(0);
      fireEvent(window,new Event('resize'));
      expect(ctx.clearRects).toBe(paint);
      result.rerender(<ConflictResolutionModal pending={pending} shapesFor={shapesFor} mapSettings={DEFAULT_PROJECT_SETTINGS}
        showGuide={false} applyResolutionsWithProgress={vi.fn()}/>);
      expect([canvas.width,canvas.height]).toEqual([440,440]);
      expect(mockQueue.at(-1)?.size).toBe(1);
      Object.defineProperty(window,'devicePixelRatio',{configurable:true,value:1.75});
      act(() => [...mockQueue.at(-1)!].forEach(fn=>fn()));
      expect([canvas.width,canvas.height]).toEqual([385,385]);
      expect(mockQueue.at(-2)?.size).toBe(0);
      const last=mockQueue.at(-1)!;
      result.unmount();
      expect(last.size).toBe(0);
    } finally {
      if (descriptor===undefined) Reflect.deleteProperty(window,'matchMedia');
      else Object.defineProperty(window,'matchMedia',descriptor);
      if(ratio===undefined) Reflect.deleteProperty(window,'devicePixelRatio');
      else Object.defineProperty(window,'devicePixelRatio',ratio);
      spy.mockRestore();
    }
  });

  it('通常の呼び出しでも窓の DPR を使い、移動先の画面倍率に合わせ直す', () => {
    const old = Object.getOwnPropertyDescriptor(window,'devicePixelRatio');
    const ctx = new FakeContext2D();
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    try {
      Object.defineProperty(window,'devicePixelRatio',{configurable:true,value:1.25});
      renderModal([conflict('density', FA, FB)]);
      const canvas = screen.getByTestId('conflict-preview-density') as HTMLCanvasElement;
      expect([canvas.width,canvas.height]).toEqual([275,275]);
      expect(canvas.style.width).toBe('220px');
      const paint = ctx.clearRects;
      Object.defineProperty(window,'devicePixelRatio',{configurable:true,value:2});
      fireEvent(window,new Event('resize'));
      expect([canvas.width,canvas.height]).toEqual([440,440]);
      expect(canvas.style.width).toBe('220px');
      expect(ctx.clearRects).toBe(paint+1);
      fireEvent(window,new Event('resize'));
      expect(ctx.clearRects).toBe(paint+1);
    } finally {
      if(old!==undefined)Object.defineProperty(window,'devicePixelRatio',old);
      else Reflect.deleteProperty(window,'devicePixelRatio');
      spy.mockRestore();
    }
  });
});
