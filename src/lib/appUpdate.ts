// New-version check for the merchant app.
//
// The app is a single-page app: a tab opened before a deploy keeps running the
// old code until it reloads, and shop counters stay open all day. This polls
// /version.json (written by the build, see vite.config.ts) and, once a newer
// build is out, reloads at a safe moment:
//   - on the next navigation (the screen being left is discarded anyway), or
//   - after IDLE_RELOAD_MS without any input, on a screen that is known safe
//     (read-only screens, or one that registered a guard and isn't busy);
// and never while a screen reports unsaved work (useReloadGuard) or Firestore
// still has writes the server hasn't confirmed — a reload would drop those.
// A banner also offers the reload by hand.
//
// Only started by AdminApp; the storefront's short buyer sessions don't need it.

import { useEffect } from 'react';
import { waitForPendingWrites } from 'firebase/firestore';
import { db } from './Firebase';

declare const __BUILD_ID__: string | undefined;
const BUILD_ID = typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : '';

const CHECK_EVERY_MS = 30 * 60 * 1000;
const IDLE_RELOAD_MS = 20 * 60 * 1000;
const PENDING_WRITES_TIMEOUT_MS = 5000;

// Screens with nothing to lose on reload (lists, reports, dashboards).
const IDLE_SAFE = [
  /^\/$/, /^\/catalogue-home$/, /^\/journal$/, /^\/masters$/, /^\/reports$/, /^\/account$/,
  /-report$/, /^\/super-admin/,
];

let started = false;
let updateReady = false;
let reloading = false;
let lastInput = Date.now();
const listeners = new Set<() => void>();
// guard id -> has unsaved work
const guards = new Map<string, boolean>();

const notify = () => listeners.forEach((fn) => fn());

export const isUpdateReady = () => updateReady;

export const subscribeUpdate = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

/** A screen reports whether it holds unsaved work. Remove with `clearReloadGuard`. */
export const setReloadGuard = (id: string, busy: boolean) => {
  guards.set(id, busy);
};
export const clearReloadGuard = (id: string) => {
  guards.delete(id);
};

export const hasUnsavedWork = () => [...guards.values()].some(Boolean);

/**
 * For screens holding work a reload would lose (a bill being made): while
 * `busy` is true the app never reloads itself for an update. A mounted, idle
 * guarded screen also counts as safe for the idle reload.
 */
export const useReloadGuard = (id: string, busy: boolean) => {
  useEffect(() => {
    setReloadGuard(id, busy);
  }, [id, busy]);
  useEffect(() => () => clearReloadGuard(id), [id]);
};

const checkForUpdate = async () => {
  if (updateReady || !BUILD_ID) return;
  try {
    const res = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return;
    const { id } = (await res.json()) as { id?: string };
    if (id && id !== BUILD_ID) {
      updateReady = true;
      notify();
    }
  } catch {
    // offline or not deployed with a version file — try again later
  }
};

/** Reload onto the new build, unless writes are still unconfirmed. Returns whether it reloaded. */
export const reloadForUpdate = async (): Promise<boolean> => {
  if (reloading) return true;
  const settled = await Promise.race([
    waitForPendingWrites(db).then(() => true, () => false),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), PENDING_WRITES_TIMEOUT_MS)),
  ]);
  if (!settled) return false; // a bill/order is still being saved — try at the next safe moment
  reloading = true;
  window.location.reload();
  return true;
};

/** Call on every navigation (RootLayout does). */
export const onNavigation = () => {
  if (started && updateReady && !hasUnsavedWork()) void reloadForUpdate();
};

const idleSafeScreen = (pathname: string) =>
  guards.size > 0 ? !hasUnsavedWork() : IDLE_SAFE.some((re) => re.test(pathname));

export const startAppUpdateCheck = () => {
  if (started || import.meta.env.DEV || !BUILD_ID || typeof window === 'undefined') return;
  started = true;

  const touch = () => { lastInput = Date.now(); };
  for (const ev of ['pointerdown', 'keydown', 'touchstart', 'wheel']) {
    window.addEventListener(ev, touch, { passive: true, capture: true });
  }

  setInterval(() => void checkForUpdate(), CHECK_EVERY_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkForUpdate();
  });
  window.addEventListener('online', () => void checkForUpdate());
  void checkForUpdate();

  // Idle reload: a counter left open on a safe screen picks up the new build.
  setInterval(() => {
    if (!updateReady || hasUnsavedWork()) return;
    if (Date.now() - lastInput < IDLE_RELOAD_MS) return;
    if (!idleSafeScreen(window.location.pathname)) return;
    void reloadForUpdate();
  }, 60 * 1000);
};
