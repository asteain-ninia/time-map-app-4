// 右サイドバーの、保存の失敗・検査・歴史の錨の削除の断りを、1 つのメッセージ欄に出す。
import { useCallback, useEffect, useRef, useState } from 'react';

export function usePropertySaveMessage(projectLoadNonce: number) {
  // 保存の失敗などの文。消えるのは、もう一度保存したとき、閉じたとき、保存が成功したとき、
  // プロジェクトを開いたとき。文字列を箱に入れるのは、同じ文で続けて断られたときも、もう一度その
  // 文へスクロールするため。
  const [messageBox, setMessageBox] = useState<{ readonly text: string } | null>(null);
  const message = messageBox?.text ?? null;
  const setMessage = useCallback((text: string | null): void => setMessageBox(text === null ? null : { text }), []);
  useEffect(() => setMessage(null), [setMessage, projectLoadNonce]);
  // 低いウィンドウでは、文の分だけ保存の列が見えなくなることがあるので、文を出したらその位置まで
  // スクロールする。
  const messageRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (messageBox !== null) messageRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [messageBox]);
  /** ［この錨を削除］の断り。取り下げるのは自分が出した文だけにし、保存の断りは残す。 */
  const deleteRefusalRef = useRef<string | null>(null);
  const showDeleteRefusal = useCallback((text: string | null): void => {
    const shown = deleteRefusalRef.current;
    deleteRefusalRef.current = text;
    setMessageBox((current) => (text !== null ? { text } : current?.text === shown ? null : current));
  }, []);
  return { message, setMessage, messageRef, showDeleteRefusal };
}
