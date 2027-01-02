import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import { describe,expect,it,vi } from 'vitest';
import { useToolKeydown, type UseToolKeydownOptions } from './useToolKeydown';

function key(target: Element | Node | Window | Document, name:string, init:KeyboardEventInit={}):KeyboardEvent {
  const event=new KeyboardEvent('keydown',{key:name,bubbles:true,cancelable:true,...init});
  fireEvent(target,event);
  return event;
}
describe('B453: useToolKeydown',()=>{
  it('付ける局面だけ登録し、繰り返しの描画・受け手の交換・解除で二重に動かない',()=>{
    const first=vi.fn(),second=vi.fn(),other=vi.fn();
    const h=renderHook(({active,onEscape}:{active:boolean;onEscape:UseToolKeydownOptions['onEscape']})=>
      useToolKeydown({active,confirmOpen:null,escapeInEditable:false,onEscape,onOtherKey:other,deps:[active,onEscape,other]}),
      {initialProps:{active:false,onEscape:first}});
    key(window,'Escape');
    expect(first).not.toHaveBeenCalled();
    h.rerender({active:true,onEscape:first});
    const e=key(window,'Escape');
    expect(first).toHaveBeenCalledWith(e,{inEditable:false,target:expect.objectContaining({tagName:'BODY',isContentEditable:false})});
    expect(e.defaultPrevented).toBe(false);
    h.rerender({active:true,onEscape:first});
    key(window,'Enter');
    expect(other).toHaveBeenCalledOnce();
    h.rerender({active:true,onEscape:second});
    key(window,'Escape');
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
    h.unmount();
    key(window,'Escape');
    expect(second).toHaveBeenCalledOnce();
  });
  it('その他の打鍵を持たない道具では未処理の打鍵を止めず、段だけが既定の動きを止められる',()=>{
    const escape=vi.fn((e:KeyboardEvent)=>e.preventDefault());
    renderHook(()=>useToolKeydown({active:true,confirmOpen:null,escapeInEditable:false,onEscape:escape,deps:[]}));
    expect(key(window,'Enter').defaultPrevented).toBe(false);
    expect(key(window,'Escape').defaultPrevented).toBe(true);
    expect(escape).toHaveBeenCalledOnce();
  });
  it.each([false,true])('文字入力中のEscapeは指定した道具だけ（%s）、その他のキーは文字の欄に残す',allow=>{
    const escape=vi.fn(),other=vi.fn();
    render(<><input data-testid="text" data-pristine="true"/><input data-testid="range" type="range"/></>);
    renderHook(()=>useToolKeydown({active:true,confirmOpen:()=>false,escapeInEditable:allow,onEscape:escape,onOtherKey:other,deps:[]}));
    const input=screen.getByTestId('text');
    key(input,'Enter');
    key(input,'z',{ctrlKey:true});
    expect(other).not.toHaveBeenCalled();
    key(input,'Escape');
    if(allow)expect(escape).toHaveBeenCalledWith(expect.any(KeyboardEvent),{inEditable:true,target:expect.objectContaining({tagName:'INPUT',pristine:true})});
    else expect(escape).not.toHaveBeenCalled();
    // 文字入力でない control はここで止めず、道具の局面条件に委ねる。
    key(screen.getByTestId('range'),'Enter');
    expect(other).toHaveBeenCalledOnce();
  });
  it('Tab で移ったオプションバーのボタンの Enter はボタンに渡し、マウスで押した後のボタンの Enter は道具が受ける',()=>{
    const other=vi.fn();
    render(<><div className="option-bar"><button data-testid="undo">1 つ戻す</button></div><button data-testid="tool">分割</button></>);
    renderHook(()=>useToolKeydown({active:true,confirmOpen:null,escapeInEditable:false,onEscape:vi.fn(),onOtherKey:other,deps:[]}));
    const undo=screen.getByTestId('undo');
    expect(key(undo,'Enter').defaultPrevented).toBe(false);
    expect(other).not.toHaveBeenCalled();
    fireEvent.pointerDown(undo);
    key(undo,'Enter');
    expect(other).toHaveBeenCalledTimes(1);
    key(undo,'Tab');
    other.mockClear();
    key(undo,'Enter');
    expect(other).not.toHaveBeenCalled();
    // オプションバーの外（ツールバーのボタンなど）にフォーカスが残っていても、作図の Enter として
    // 扱う。
    key(screen.getByTestId('tool'),'Enter');
    expect(other).toHaveBeenCalledTimes(1);
  });
  it('キーで移ったメニューバーのボタンの Enter はボタンに渡し、マウスで押した後の Enter は道具が受ける',()=>{
    const other=vi.fn();
    render(<div className="menubar"><button data-testid="file">ファイル</button><button data-testid="edit">編集</button></div>);
    renderHook(()=>useToolKeydown({active:true,confirmOpen:null,escapeInEditable:false,onEscape:vi.fn(),onOtherKey:other,deps:[]}));
    const file=screen.getByTestId('file');
    expect(key(file,'Enter').defaultPrevented).toBe(false);
    expect(other).not.toHaveBeenCalled();
    // メニューの項目をマウスで選ぶと、フォーカスは上の段のボタンに残る。
    fireEvent.pointerDown(screen.getByTestId('edit'));
    key(file,'Enter');
    expect(other).toHaveBeenCalledOnce();
    // メニューから開いた設定の画面を、マウスで閉じて戻ったとき。
    fireEvent.pointerDown(document.body);
    key(file,'Enter');
    expect(other).toHaveBeenCalledTimes(2);
    key(file,'F10');
    other.mockClear();
    key(file,'Enter');
    expect(other).not.toHaveBeenCalled();
  });
  it('自分の確認を毎回読み、他のパネル/メニュー/IME は抑制条件ありなら無視する。nullとは別',()=>{
    let open=false;
    const escape=vi.fn(),other=vi.fn();
    const h=renderHook(({gated}:{gated:boolean})=>useToolKeydown({active:true,confirmOpen:gated?()=>open:null,
      escapeInEditable:true,onEscape:escape,onOtherKey:other,deps:[gated]}),{initialProps:{gated:true}});
    key(window,'Enter');
    open=true;
    key(window,'Enter');
    key(window,'Escape');
    expect(other).toHaveBeenCalledOnce();
    expect(escape).toHaveBeenCalledOnce();
    open=false;
    const panel=render(<div data-testid="parent" hidden><div role="dialog">板</div></div>);
    key(window,'Enter'); // hidden の祖先の板は開いていない
    expect(other).toHaveBeenCalledTimes(2);
    panel.rerender(<div role="menu">メニュー</div>);
    key(window,'Escape');
    key(window,'Enter');
    expect(escape).toHaveBeenCalledOnce();
    expect(other).toHaveBeenCalledTimes(2);
    panel.unmount();
    key(window,'Escape',{isComposing:true});
    key(window,'Enter',{isComposing:true});
    expect(escape).toHaveBeenCalledOnce();
    expect(other).toHaveBeenCalledTimes(2);
    h.rerender({gated:false});
    const menu=render(<div role="dialog">板</div>);
    key(window,'Escape',{isComposing:true});
    key(window,'Enter');
    expect(escape).toHaveBeenCalledTimes(2);
    expect(other).toHaveBeenCalledTimes(3);
    menu.unmount();
  });
});
