// 未保存の印の基準（最後に書いた中身）が、保存ファイルに載る中身の全部を見ているか
// （2026-11-08 の 3 回目のバグ狩り 1-5 の GPT の審査）。
//
// 保存の途中で取り消すと、取り消し先が保存を始める前の基準と同じなので印が消え、そのあと書き
// 終わった中身（取り消す前のもの）を基準にし直さなかった。ディスクは取り消す前の中身のまま、
// 印は無い、という食い違いが残り、自動保存も止まった。書けた中身を基準にし直す
// （`markProjectWritten`）。

import { describe, expect, it } from 'vitest';

import { createCommandResult } from '../../domain/command/result';
import { asFeatureId, type FeatureId } from '../../domain/ids';

import { createSessionStore } from './store';

interface TestDomain {
  readonly tag: string;
}
const f = (s: string): FeatureId => asFeatureId(s);
const edit = createCommandResult({ created: [f('A')] });
const undoResult = createCommandResult({ deleted: [f('A')] });

function store() {
  return createSessionStore<TestDomain>({
    initialDomain: { tag: 'd0' },
    domainEquals: (a, b) => a.tag === b.tag,
  });
}

describe('未保存の印の基準は、保存ファイルに載る中身の全部を見る', () => {
  it('保存の途中で取り消した: 書けた中身（取り消す前）を基準にし直し、印を立てる', () => {
    const s = store();
    s.getState().reflectLoadedProject({ tag: 'd0' }, {});
    s.getState().applyCommandResult({ tag: 'd1' }, edit);
    // 保存が d1 を書き始める（書いた中身を控える）。
    const st = s.getState();
    const written = {
      domain: st.domain,
      projectSettings: st.projectSettings,
      appSettings: st.appSettings,
    };
    // 書き終わる前に取り消して d0 へ戻る ―― 保存を始める前の基準と同じなので、ここでは印が消える。
    s.getState().applyUndoRedoResult({ tag: 'd0' }, undoResult);
    expect(s.getState().projectDirty).toBe(false);
    // 書き終わった。ディスクは d1、いまは d0。
    s.getState().markProjectWritten(written);
    expect(s.getState().projectDirty).toBe(true);
    // やり直して d1 へ戻れば、ディスクと同じなので印は消える。
    s.getState().applyUndoRedoResult({ tag: 'd1' }, edit);
    expect(s.getState().projectDirty).toBe(false);
  });
});
