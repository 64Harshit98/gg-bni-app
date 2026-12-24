// The free plan allows one login at a time. Each sign-in is saved on the user's
// own doc as `activeLogin`; the newest one wins and the older one is signed out.

import { safeGetJSON, safeRemove, safeSetJSON } from './safeStorage';

export interface ActiveLogin {
  /** The browser (see getDeviceId). Tabs of one browser share it, so they never sign each other out. */
  device: string;
  /** When the person signed in, in ms. It stays the same when the app reloads or the token refreshes. */
  at: number;
}

export const readActiveLogin = (value: unknown): ActiveLogin | null => {
  const v = value as Partial<ActiveLogin> | null | undefined;
  return v && typeof v.device === 'string' && typeof v.at === 'number' ? { device: v.device, at: v.at } : null;
};

/**
 * What this login does when it sees the saved one:
 * 'claim' saves itself, 'signOut' gives way to a login on another device, 'keep' does nothing.
 */
export const loginDecision = (mine: ActiveLogin, saved: ActiveLogin | null): 'claim' | 'signOut' | 'keep' => {
  if (!saved || mine.at > saved.at) return 'claim';
  return saved.device === mine.device ? 'keep' : 'signOut';
};

// Why the person is back on the login page. Kept in localStorage because signing out in one tab
// signs out every tab of the browser, and each of them should say why. Old after 5 minutes.
const NOTE_KEY = 'sellar_signed_out_note';
const NOTE_LASTS_MS = 5 * 60_000;

export const setSignedOutNote = (text: string): void => safeSetJSON(NOTE_KEY, { text, at: Date.now() });

export const getSignedOutNote = (): string | null => {
  const note = safeGetJSON<{ text?: string; at?: number }>(NOTE_KEY, {});
  return note.text && note.at && Date.now() - note.at < NOTE_LASTS_MS ? note.text : null;
};

export const clearSignedOutNote = (): void => safeRemove(NOTE_KEY);
