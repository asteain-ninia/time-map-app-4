import { useLayoutEffect } from 'react';
import { renderHook } from '@testing-library/react';
import { describe,expect,it,vi } from 'vitest';
import { asFeatureId, type FeatureId } from '../../domain/ids';
import { DRAFTING_TOOL, type DraftingTool } from './tool-keys';
import { useReportDrawing, useReportModal, useReportToolPointUndo, useReportUndoPoint, type ReportTiming } from './useToolReports';

const A=asFeatureId('a'),B=asFeatureId('b');
describe('B453: useToolReports',()=>{
  it.each(['layout','effect'] as const)('下書き・板の報せ（%s）: 対象・時点・値が変わらない再描画・解除',timing=>{
    const drawing=vi.fn<(active:boolean,target?:FeatureId)=>void>();
    const modal=vi.fn<(open:boolean)=>void>();
    const layout=vi.fn();
    const h=renderHook<void,{active:boolean;target:FeatureId|null;open:boolean}>(({active,target,open})=>{
      useReportDrawing(timing,drawing,active,target);
      useReportModal(timing,modal,open);
      useLayoutEffect(()=>{layout(drawing.mock.calls.at(-1),modal.mock.calls.at(-1));});
    },{initialProps:{active:true,target:A,open:true}});
    expect(layout.mock.calls[0]).toEqual(timing==='layout'?[[true,A],[true]]:[undefined,undefined]);
    expect(drawing.mock.calls).toEqual([[true,A]]);
    expect(modal.mock.calls).toEqual([[true]]);
    h.rerender({active:true,target:A,open:true});
    expect(drawing).toHaveBeenCalledOnce();
    expect(modal).toHaveBeenCalledOnce();
    h.rerender({active:true,target:B,open:false});
    expect(drawing).toHaveBeenLastCalledWith(true,B);
    expect(modal).toHaveBeenLastCalledWith(false);
    h.rerender({active:false,target:B,open:false});
    expect(drawing).toHaveBeenLastCalledWith(false); // 非active時には対象を付けない
    const n=drawing.mock.calls.length;
    h.rerender({active:false,target:A,open:false});
    expect(drawing).toHaveBeenCalledTimes(n); // 効かない対象の変化で報せ直さない
    h.rerender({active:true,target:null,open:false});
    expect(drawing).toHaveBeenLastCalledWith(true); // 対象なしは引数一つ
    h.unmount();
    expect(drawing).toHaveBeenLastCalledWith(false);
    expect(modal).toHaveBeenLastCalledWith(false);
  });
  it('戻せる点と点戻しの登録をlayoutで報せ、解除値をそれぞれ適切に戻す',()=>{
    const point=vi.fn<(hasPoint:boolean)=>void>(),undo=vi.fn(),registration=vi.fn<(tool:DraftingTool,fn:(()=>void)|null)=>void>();
    const layout=vi.fn();
    const h=renderHook<void,{hasPoint:boolean;fn:(()=>void)|null;tool:DraftingTool}>(({hasPoint,fn,tool})=>{
      useReportUndoPoint(point,hasPoint);useReportToolPointUndo(registration,tool,fn);
      useLayoutEffect(()=>{layout(point.mock.calls.at(-1),registration.mock.calls.at(-1));});
    },{initialProps:{hasPoint:false,fn:null,tool:DRAFTING_TOOL.Knife}});
    expect(layout.mock.calls[0]).toEqual([[false],[DRAFTING_TOOL.Knife,null]]);
    h.rerender({hasPoint:true,fn:undo,tool:DRAFTING_TOOL.Knife});
    expect(layout.mock.calls.at(-1)).toEqual([[true],[DRAFTING_TOOL.Knife,undo]]);
    const n=registration.mock.calls.length;
    h.rerender({hasPoint:true,fn:undo,tool:DRAFTING_TOOL.Knife});
    expect(registration).toHaveBeenCalledTimes(n);
    h.rerender({hasPoint:true,fn:undo,tool:DRAFTING_TOOL.Drill});
    expect(registration.mock.calls.slice(-2)).toEqual([[DRAFTING_TOOL.Knife,null],[DRAFTING_TOOL.Drill,undo]]);
    h.unmount();
    expect(point).toHaveBeenLastCalledWith(true);
    expect(registration).toHaveBeenLastCalledWith(DRAFTING_TOOL.Drill,null);
    expect(undo).not.toHaveBeenCalled(); // 登録のみで実行しない
  });
  it('報せ口なしから有りへ替え、さらに無しへ戻しても後片付けできる',()=>{
    const drawing=vi.fn();
    const h=renderHook(({report,timing}:{report:((active:boolean)=>void)|undefined;timing:ReportTiming})=>{
      useReportDrawing(timing,report,true);
      useReportModal(timing,undefined,true);
      useReportUndoPoint(undefined,false);
      useReportToolPointUndo(undefined,DRAFTING_TOOL.Add,null);
    },{initialProps:{report:undefined,timing:'layout'}});
    h.rerender({report:drawing,timing:'layout'});
    expect(drawing.mock.calls).toEqual([[true]]);
    h.rerender({report:undefined,timing:'layout'});
    expect(drawing.mock.calls).toEqual([[true],[false]]);
    h.unmount();
    expect(drawing).toHaveBeenCalledTimes(2);
  });
});
