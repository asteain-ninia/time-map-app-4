// ショートカットの割り当てと実行。キーからコマンドを引き、可否を確かめて実行する。

import { COMMAND_REFUSAL, CommandRegistry, type CommandId } from './commands';
import { isViewOnlyRefusal, resolveCommandEnabled } from './permissions';
import type { EditMode } from '../state/session';

/** `ctrlOrMeta` は Windows・Linux では Ctrl、macOS では Cmd。`key` は `KeyboardEvent.key` の値。 */
export interface Shortcut {
  readonly key: string;
  readonly ctrlOrMeta?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
}

/** 割り当てを引くための文字列。文字のキーは小文字にそろえる。画面には出さない。 */
export function chordOf(s: Shortcut): string {
  const key = s.key.length === 1 ? s.key.toLowerCase() : s.key;
  const parts: string[] = [];
  if (s.ctrlOrMeta === true) parts.push('mod');
  if (s.alt === true) parts.push('alt');
  if (s.shift === true) parts.push('shift');
  parts.push(key);
  return parts.join('+');
}

export type Platform = 'mac' | 'other';

/** macOS かどうかを調べる。 */
export function detectPlatform(): Platform {
  if (typeof navigator === 'undefined') return 'other';
  const uaPlatform = (
    navigator as unknown as { userAgentData?: { platform?: string } }
  ).userAgentData?.platform;
  const probe = `${uaPlatform ?? ''} ${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`;
  return /mac/i.test(probe) ? 'mac' : 'other';
}

const KEY_DISPLAY: Readonly<Record<string, string>> = {
  '=': '+',
  // 空白は文字として見せると「何も書いていない」ようにしか読めない。
  ' ': 'Space',
  arrowleft: '←',
  arrowright: '→',
  arrowup: '↑',
  arrowdown: '↓',
};

function displayKey(key: string): string {
  const lower = key.toLowerCase();
  if (KEY_DISPLAY[lower] !== undefined) return KEY_DISPLAY[lower]!;
  // 文字のキーは大文字で見せる。
  return key.length === 1 ? key.toUpperCase() : key;
}

/** メニューやショートカット一覧に出す表記。 */
export function formatShortcut(shortcut: Shortcut, platform: Platform): string {
  const mod = platform === 'mac' ? '⌘' : 'Ctrl';
  const sep = platform === 'mac' ? '' : '+';
  const parts: string[] = [];
  if (shortcut.ctrlOrMeta === true) parts.push(mod);
  if (shortcut.alt === true) parts.push(platform === 'mac' ? '⌥' : 'Alt');
  if (shortcut.shift === true) parts.push(platform === 'mac' ? '⇧' : 'Shift');
  parts.push(displayKey(shortcut.key));
  return parts.join(sep);
}

export interface KeyChord {
  readonly key: string;
  /** Ctrl か Meta が押されているか。 */
  readonly ctrlOrMeta: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
}

export function chordOfEvent(e: KeyChord): string {
  return chordOf({
    key: e.key,
    ctrlOrMeta: e.ctrlOrMeta,
    shift: e.shift,
    alt: e.alt,
  });
}

export function keyChordFromEvent(e: KeyboardEvent): KeyChord {
  return {
    key: e.key,
    ctrlOrMeta: e.ctrlKey || e.metaKey,
    shift: e.shiftKey,
    alt: e.altKey,
  };
}

/** キーからコマンドを引く表。同じキーは後の登録が勝つ。 */
export class Keymap {
  private readonly byChord = new Map<string, CommandId>();

  bind(shortcut: Shortcut, commandId: CommandId): void {
    this.byChord.set(chordOf(shortcut), commandId);
  }

  resolve(chord: KeyChord): CommandId | undefined {
    return this.byChord.get(chordOfEvent(chord));
  }
}

export function buildKeymap(
  bindings: readonly { readonly shortcut: Shortcut; readonly commandId: CommandId }[],
): Keymap {
  const map = new Keymap();
  for (const b of bindings) map.bind(b.shortcut, b.commandId);
  return map;
}

export const DISPATCH_RESULT = {
  /** 割り当てが無い。イベントはそのまま流す。 */
  Unbound: 'unbound',
  /** 割り当てはあるが、いまは実行できない。 */
  Disabled: 'disabled',
  Ran: 'ran',
} as const;

export type DispatchResult = (typeof DISPATCH_RESULT)[keyof typeof DISPATCH_RESULT];

/** キーに割り当てたコマンドを、可否を確かめて実行する。 */
export function dispatchChord(
  chord: KeyChord,
  keymap: Keymap,
  registry: CommandRegistry,
  mode: EditMode,
): DispatchResult {
  const commandId = keymap.resolve(chord);
  if (commandId === undefined) return DISPATCH_RESULT.Unbound;

  const runnable = registry.isRunnable(commandId);
  const enabled = resolveCommandEnabled(commandId, { runnable, mode });
  if (!enabled) {
    // 断った理由を、コマンドの持ち主を通して知らせる。閲覧モードだからという理由を先に出す
    // （{@link isViewOnlyRefusal}）。
    registry.reportRefusal(
      commandId,
      isViewOnlyRefusal(commandId, mode) ? COMMAND_REFUSAL.ViewOnly : COMMAND_REFUSAL.NotRunnable,
    );
    return DISPATCH_RESULT.Disabled;
  }

  registry.dispatch(commandId);
  return DISPATCH_RESULT.Ran;
}
