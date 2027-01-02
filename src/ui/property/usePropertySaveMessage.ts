// 右サイドバーで、保存の失敗・検査・歴史の錨の削除を断られたときの文を、1 つのメッセージ欄に
// 表示する。
import { useCallback, useEffect, useRef, useState } from 'react';

export function usePropertySaveMessage(projectLoadNonce: number) {
  // 保存の失敗などのメッセージ。消えるのは、もう一度保存したとき、閉じたとき、保存が成功したとき、
  // プロジェクトを開いたとき。文字列をオブジェクトで包むのは、同じメッセージで続けて
  // 拒否されたときも、もう一度そのメッセージへスクロールするため。
  const [messageBox, setMessageBox] = useState<{ readonly text: string } | null>(null);
  const message = messageBox?.text ?? null;
  const setMessage = useCallback((text: string | null): void => setMessageBox(text === null ? null : { text }), []);
  useEffect(() => setMessage(null), [setMessage, projectLoadNonce]);
  // 高さが低いウィンドウでは、メッセージの分だけ保存の列が見えなくなることがあるため、メッセージを
  // 表示したらその位置までスクロールする。
  const messageRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (messageBox !== null) messageRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [messageBox]);
  /**
   * ［この錨を削除］が拒否されたときのメッセージ。取り下げるのは自分が出した文だけにし、保存の拒否
   * メッセージは残す。
   */
  const deleteRefusalRef = useRef<string | null>(null);
  const showDeleteRefusal = useCallback((text: string | null): void => {
    const shown = deleteRefusalRef.current;
    deleteRefusalRef.current = text;
    setMessageBox((current) => (text !== null ? { text } : current?.text === shown ? null : current));
  }, []);
  return { message, setMessage, messageRef, showDeleteRefusal };
}
