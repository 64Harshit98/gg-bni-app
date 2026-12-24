import { arrayUnion, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from './Firebase';
import { safeGet, safeSet } from './safeStorage';

// A random id kept in this browser. It is sent at sign-up so a second shop made on
// the same phone, or a shop an agent signs up as their own, can be flagged for a look.
// It says nothing about the person or the phone, and it never blocks a sign-up.
const DEVICE_KEY = 'sellar_device_id';
const VALID = /^[A-Za-z0-9-]{8,64}$/; // same check as registerCompanyAndUser

const randomId = (): string =>
  // randomUUID exists only on https and localhost
  globalThis.crypto?.randomUUID?.() ??
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/** This browser's id, or null when it can't be kept (storage blocked): a new id each time is no use. */
export const getDeviceId = (): string | null => {
  const saved = safeGet(DEVICE_KEY);
  if (saved && VALID.test(saved)) return saved;
  const id = randomId();
  safeSet(DEVICE_KEY, id);
  return safeGet(DEVICE_KEY) === id ? id : null;
};

/** Saves this browser as one the partner uses. Once per browser; a failure is not worth stopping a login. */
export const rememberPartnerDevice = async (uid: string): Promise<void> => {
  const id = getDeviceId();
  const doneKey = `sellar_partner_device_${uid}`;
  if (!id || safeGet(doneKey) === id) return;
  try {
    await setDoc(
      doc(db, 'partnerDevices', uid),
      { deviceIds: arrayUnion(id), updatedAt: serverTimestamp() },
      { merge: true },
    );
    safeSet(doneKey, id);
  } catch (error) {
    console.warn('Could not save the partner device:', error);
  }
};
