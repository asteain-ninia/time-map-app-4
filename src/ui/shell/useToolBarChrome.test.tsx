import { act, renderHook } from '@testing-library/react';
import { describe,expect,it,vi } from 'vitest';
import { OptionBarStore, type OptionBarCommitButton } from './option-bar';
import { useOptionBarEpoch, useToolBarChrome, useToolBarTarget } from './useToolBarChrome';

const confirm: readonly OptionBarCommitButton[]=[{id:'commit',label:'確定',onClick:vi.fn()}];
const cancel: readonly OptionBarCommitButton[]=[{id:'cancel',label:'キャンセル',onClick:vi.fn(),disabled:true}];
describe('B453: useToolBarChrome / useToolBarTarget',()=>{
  it('帯なし／構えていないときは押し込まず、構えた後の値と解除を読む',()=>{
    const bar=new OptionBarStore();
    const h=renderHook<number,{optionBar:OptionBarStore|undefined;active:boolean;step:string|null}>(({optionBar,active,step})=>{
      useToolBarChrome({optionBar,active,slotId:'slot',nextStep:step,nextStepIsRefusal:false,commit:confirm,extras:'補助'});
      useToolBarTarget({optionBar,active,stage:step,targetName:'地物'});
      return useOptionBarEpoch(optionBar);
    },{initialProps:{optionBar:undefined,active:true,step:'手順1'}});
    expect(h.result.current).toBe(0);
    h.rerender({optionBar:bar,active:false,step:'手順1'});
    expect(bar.get().nextStep).toBeNull();
    expect(bar.get().slots).toEqual([]);
    h.rerender({optionBar:bar,active:true,step:'手順1'});
    expect(bar.get()).toMatchObject({nextStep:'手順1',target:{stage:'手順1',name:'地物'},commit:confirm,slots:[{id:'slot',node:'補助'}]});
    const snapshot=bar.get();
    h.rerender({optionBar:bar,active:true,step:'手順1'});
    expect(bar.get()).toBe(snapshot);
    h.rerender({optionBar:bar,active:true,step:null});
    expect(bar.get().nextStep).toBeNull();
    expect(bar.get().target).toEqual({stage:null,name:'地物'});
    h.unmount();
    expect(bar.get()).toMatchObject({nextStep:null,target:{stage:null,name:null},commit:[],slots:[]});
  });
  it('持ち直しで消えた案内・確定・対象・設定欄を再度押し込む',()=>{
    const bar=new OptionBarStore();
    const h=renderHook(()=>{
      useToolBarChrome({optionBar:bar,active:true,slotId:'slot',nextStep:'案内',nextStepIsRefusal:false,commit:confirm,extras:'補助'});
      useToolBarTarget({optionBar:bar,active:true,stage:'段階',targetName:'対象'});
      return useOptionBarEpoch(bar);
    });
    for(let i=0;i<3;i+=1){
      const epoch=h.result.current;
      act(()=>{bar.claim({});});
      expect(h.result.current).toBe(epoch+1);
      expect(bar.get()).toMatchObject({nextStep:'案内',target:{stage:'段階',name:'対象'},commit:confirm,slots:[{id:'slot',node:'補助'}]});
    }
  });
  it('同じ値でも書いた人が変わり、空の補助欄や確定欄を残さない',()=>{
    const bar=new OptionBarStore();
    const useBar=()=>{
      useToolBarChrome({optionBar:bar,active:true,slotId:'same',nextStep:'同じ',nextStepIsRefusal:false,commit:confirm,extras:'同じ'});
      useToolBarTarget({optionBar:bar,active:true,stage:'同じ',targetName:'同じ'});
    };
    const first=renderHook(useBar);
    const snapshot=bar.get();
    const second=renderHook(useBar);
    // 値の一致は再描画の理由にならないが、解除の権利は後の登録に移る。
    expect(bar.get()).toBe(snapshot);
    first.unmount();
    expect(bar.get()).toBe(snapshot);
    second.unmount();
    expect(bar.get()).toMatchObject({nextStep:null,target:{stage:null,name:null},commit:[],slots:[]});
    const empty=renderHook(()=>useToolBarChrome({optionBar:bar,active:true,slotId:'same',nextStep:null,nextStepIsRefusal:false,commit:[],extras:null}));
    expect(bar.get()).toMatchObject({nextStep:null,commit:[],slots:[]});
    empty.unmount();
  });
  it('古い道具の遅い解除は、同じ区画・同じslotIdに入れた次の道具を消さない',()=>{
    const bar=new OptionBarStore();
    const first=renderHook(()=>{
      useToolBarChrome({optionBar:bar,active:true,slotId:'same',nextStep:'前',nextStepIsRefusal:false,commit:confirm,extras:'前'});
      useToolBarTarget({optionBar:bar,active:true,stage:'前',targetName:'前'});
    });
    const second=renderHook(()=>{
      useToolBarChrome({optionBar:bar,active:true,slotId:'same',nextStep:'後',nextStepIsRefusal:false,commit:cancel,extras:'後'});
      useToolBarTarget({optionBar:bar,active:true,stage:'後',targetName:'後'});
    });
    first.unmount();
    expect(bar.get()).toMatchObject({nextStep:'後',target:{stage:'後',name:'後'},commit:cancel,slots:[{id:'same',node:'後'}]});
    second.unmount();
    expect(bar.get()).toMatchObject({nextStep:null,target:{stage:null,name:null},commit:[],slots:[]});
  });
});
