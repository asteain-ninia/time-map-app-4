// 確定の計算を開始する関数（`StartEditProcess`）のテスト用代替実装。画面では区切りごとに処理を
// 譲りながら進めるが、テストでは同じまとまりを 1 回で最後まで実行し、結果をその場で受け取る。

import type { LiveConsistencyBinding } from '../ui/consistency-binding';
import type { StartEditProcess } from '../ui/EditProcessHost';

export const startAtOnce: StartEditProcess = (binding, proposal, onFinished) =>
  onFinished((binding as LiveConsistencyBinding<typeof proposal.snapshot>).startProcess(proposal));
