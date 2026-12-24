import { act, renderHook } from '@testing-library/react';
import { createStore } from 'zustand/vanilla';
import { describe,expect,it,vi } from 'vitest';
import { asFeatureId, type FeatureId } from '../../domain/ids';
import { useTargetPromotion, type TargetPromotionStore } from './useTargetPromotion';

const A=asFeatureId('a'),B=asFeatureId('b'),C=asFeatureId('c');
function store(initial:FeatureId|null) {
  const write=vi.fn<(id:FeatureId|null)=>void>();
  const state=createStore<TargetPromotionStore>((set)=>({activeFeature:initial,setActiveFeature:(id)=>{
    write(id);set({activeFeature:id});
  }}));
  return {state,write};
}
describe('B453: useTargetPromotion',()=>{
  it.each([null,A])('対象を何度選び直しても最初の選択 %s を戻す',initial=>{
    const {state,write}=store(initial);
    const h=renderHook(()=>useTargetPromotion(state));
    act(()=>h.result.current.unpromoteOwnTarget());
    expect(write).not.toHaveBeenCalled();
    act(()=>{h.result.current.promoteTargetSelection(B);h.result.current.promoteTargetSelection(C);h.result.current.promoteTargetSelection(C);});
    expect(state.getState().activeFeature).toBe(C);
    act(()=>h.result.current.unpromoteOwnTarget());
    expect(state.getState().activeFeature).toBe(initial);
    act(()=>h.result.current.unpromoteOwnTarget());
    expect(write.mock.calls).toEqual([[B],[C],[C],[initial]]);
    // 次の昇格は新しい元の選択を保存する。
    act(()=>state.getState().setActiveFeature(B));
    act(()=>{h.result.current.promoteTargetSelection(A);h.result.current.unpromoteOwnTarget();});
    expect(state.getState().activeFeature).toBe(B);
  });
  it('道具の外で選び直された選択は戻さない。忘れる操作も選択に触れない',()=>{
    const {state,write}=store(A);
    const h=renderHook(()=>useTargetPromotion(state));
    act(()=>h.result.current.promoteTargetSelection(B));
    act(()=>state.getState().setActiveFeature(C));
    act(()=>h.result.current.unpromoteOwnTarget());
    expect(state.getState().activeFeature).toBe(C);
    expect(write.mock.calls).toEqual([[B],[C]]);
    act(()=>h.result.current.promoteTargetSelection(A));
    act(()=>h.result.current.forgetOwnPromotion());
    act(()=>h.result.current.unpromoteOwnTarget());
    expect(write.mock.calls).toEqual([[B],[C],[A]]);
    expect(state.getState().activeFeature).toBe(A);
    act(()=>{h.result.current.promoteTargetSelection(B);h.result.current.unpromoteOwnTarget();});
    expect(state.getState().activeFeature).toBe(A);
  });
});
