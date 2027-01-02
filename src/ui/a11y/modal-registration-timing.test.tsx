// 板の開閉は、描画の確定と同時に伝わる（B1047）。遅れて伝わると、その間に届いた入力が板の裏に効く。
//
//   npx vitest run src/ui/a11y/modal-registration-timing.test.tsx

import { useLayoutEffect } from 'react';
import { render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { useModalRegistration } from './useModalRegistration';

function Board({ onModalChange }: { readonly onModalChange: (open: boolean) => void }) {
  useModalRegistration(onModalChange, true);
  return <div />;
}

it('板が画面に出たときと消えたときには、もう伝わっている', () => {
  const onModalChange = vi.fn();
  const atCommit: unknown[] = [];
  function Host({ open }: { readonly open: boolean }) {
    // 親の処理は、モーダルのコンポーネントが描画の確定と同時に行う処理の後、遅れて行う処理の前に
    // 実行される。
    useLayoutEffect(() => {
      atCommit.push(onModalChange.mock.lastCall?.[0]);
    });
    return open ? <Board onModalChange={onModalChange} /> : null;
  }

  const { rerender } = render(<Host open />);
  rerender(<Host open={false} />);

  expect(atCommit).toEqual([true, false]);
});
