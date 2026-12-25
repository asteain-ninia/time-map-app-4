// 自動配色の既定が効く道具と、予告を捨てる境目を直接固定する（変異検査で見つけた穴）。
// 自動配色の既定は面だけに効く（B182）。予告は片方だけ残っていても捨て、
// 両方とも無ければ元のセッションをそのまま返す（描き直しを起こさない）。
//
//   npx vitest run src/domain/add/add-mutation-gaps.test.ts

import { describe, expect, it } from 'vitest';

import { asFeatureId } from '../ids';

import {
  ADD_TOOL_KIND,
  autoColorDefaultAppliesFor,
  clearPreview,
  startSession,
  updatePreview,
} from './session';

const C = (lon: number, lat: number) => ({ lon, lat });

describe('autoColorDefaultAppliesFor（B182）', () => {
  it('自動配色の既定は面だけに効き、線・点には効かない', () => {
    expect(autoColorDefaultAppliesFor(ADD_TOOL_KIND.Face)).toBe(true);
    expect(autoColorDefaultAppliesFor(ADD_TOOL_KIND.Line)).toBe(false);
    expect(autoColorDefaultAppliesFor(ADD_TOOL_KIND.Point)).toBe(false);
  });
});

describe('clearPreview の境目', () => {
  it('予告が両方とも無ければ元のセッションをそのまま返す', () => {
    const s = startSession(ADD_TOOL_KIND.Face);
    expect(clearPreview(s)).toBe(s);
  });

  it('カーソルの点だけ残っていても捨てる', () => {
    const s = updatePreview(startSession(ADD_TOOL_KIND.Face), C(2, 3));
    const cleared = clearPreview(s);
    expect(cleared).not.toBe(s);
    expect(cleared.preview).toBeNull();
    expect(cleared.previewSnap).toBeNull();
  });

  it('吸着の予告だけ残っていても捨てる', () => {
    const base = startSession(ADD_TOOL_KIND.Face);
    const s = {
      ...base,
      previewSnap: { coordinate: C(2, 3), sharedCandidateId: asFeatureId('f1') },
    };
    const cleared = clearPreview(s);
    expect(cleared).not.toBe(s);
    expect(cleared.preview).toBeNull();
    expect(cleared.previewSnap).toBeNull();
  });
});
