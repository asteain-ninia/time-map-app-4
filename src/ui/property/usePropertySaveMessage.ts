// 素性欄の保存失敗・検証・錨削除の断りを、同じメッセージ欄で管理する。
import { useCallback, useEffect, useRef, useState } from 'react';

export function usePropertySaveMessage(projectLoadNonce: number) {
  // 教訓 5.12: the save-failure / validation message is dedicated state. It is
  // cleared by ONLY four契機 — a same-operation re-save attempt, an explicit
  // dismiss, a妥当値での再保存成功, or 別の書類の読み込み・新規作成（B534）.
  // 値を箱に入れるのは、同じ文で続けて断られたときも、文の所まで送り直すため（B735）。
  const [messageBox, setMessageBox] = useState<{ readonly text: string } | null>(null);
  const message = messageBox?.text ?? null;
  const setMessage = useCallback((text: string | null): void => setMessageBox(text === null ? null : { text }), []);
  useEffect(() => setMessage(null), [setMessage, projectLoadNonce]);
  // 高さの低いウィンドウでは、メッセージが増えた分だけ保存欄が表示範囲の外へ出ることがある。メッセージを
  // 表示したときに、その位置までスクロールする。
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
