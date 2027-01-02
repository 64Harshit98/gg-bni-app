// Partner uploads: KYC to partnerKyc/{uid}/…, GST invoices to partnerInvoices/{uid}/….
// storage.rules lets the partner add files there (image or PDF, under 8 MB) but not
// change them, so every upload gets a new name.
import { ref, uploadBytes } from 'firebase/storage';
import { storage } from '../Firebase';

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

/** Why this file can't be uploaded, or null when it can. */
export function fileProblem(f: File): string | null {
  if (!/^image\/|^application\/pdf$/.test(f.type)) return 'Upload a photo or a PDF.';
  if (f.size >= MAX_UPLOAD_BYTES) return 'This file is over 8 MB. Take a smaller photo or compress the PDF.';
  return null;
}

export async function uploadPartnerFile(folder: 'partnerKyc' | 'partnerInvoices', uid: string, label: string, f: File): Promise<string> {
  const problem = fileProblem(f);
  if (problem) throw new Error(problem);
  const ext = (f.name.split('.').pop() || (f.type === 'application/pdf' ? 'pdf' : 'jpg')).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5);
  const path = `${folder}/${uid}/${label}-${Date.now()}.${ext || 'bin'}`;
  try {
    await uploadBytes(ref(storage, path), f, { contentType: f.type });
  } catch (e) {
    console.error('Partner upload failed', e);
    throw new Error("Couldn't upload the file. Check your internet and try again.");
  }
  return path;
}
