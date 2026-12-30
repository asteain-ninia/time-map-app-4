// 確定の計算を始める口（`StartEditProcess`）の、検査用の代わり。画面は区切りごとに譲りながら進めるが、
// 検査は同じ束ねを 1 回で最後まで動かし、結果をその場で受け取る。

import type { LiveConsistencyBinding } from '../ui/consistency-binding';
import type { StartEditProcess } from '../ui/EditProcessHost';

export const startAtOnce: StartEditProcess = (binding, proposal, onFinished) =>
  onFinished((binding as LiveConsistencyBinding<typeof proposal.snapshot>).startProcess(proposal));
