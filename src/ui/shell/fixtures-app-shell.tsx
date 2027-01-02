// テスト用: 編集ロックの切り替えをストアへつないだ `AppShell`。右サイドバーの確認は通さない。

import { AppShell, type AppShellProps } from './AppShell';
import { setShellLocked } from './useShell';

export function AppShellForTest<S>(props: Omit<AppShellProps<S>, 'onSetLocked'>): JSX.Element {
  return <AppShell {...props} onSetLocked={(locked) => setShellLocked(props.store, locked)} />;
}
