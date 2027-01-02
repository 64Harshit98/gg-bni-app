import imageCompression from 'browser-image-compression';
import { getDownloadURL, ref, uploadBytes, type FirebaseStorage, type UploadMetadata } from 'firebase/storage';
import type { ItemThumb } from '../constants/models';

// Item and store photos are uploaded under paths that contain Date.now(), so a
// replaced photo always gets a new path and URL. That makes a long, immutable
// browser cache safe: repeat storefront visits load photos from disk instead of
// re-downloading them (Firebase Storage's default is `private, max-age=0`).
export const IMAGE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

/** Upload metadata for a photo: long cache, and its content type when known. */
export const photoUploadMetadata = (file: Blob): UploadMetadata => ({
    cacheControl: IMAGE_CACHE_CONTROL,
    ...(file.type ? { contentType: file.type } : {}),
});

// Storefront cards are 148-184px wide (2x on retina): 400px is plenty, and at
// ~30-50 KB it is about a tenth of the full (≤1024px, ≤500 KB) photo.
const THUMB_OPTIONS = { maxWidthOrHeight: 400, maxSizeMB: 0.05, useWebWorker: true };

export const thumbPathOf = (photoPath: string) => `${photoPath}_thumb`;

/**
 * Makes and uploads the thumbnail of a photo just uploaded at `photoPath`.
 * Never throws: a missing thumbnail only means the storefront shows the full
 * photo, so a failure here must not fail the item save.
 */
export const uploadItemThumb = async (storage: FirebaseStorage, photoPath: string, file: Blob): Promise<string | null> => {
    try {
        const source = file instanceof File ? file : new File([file], 'photo', { type: file.type || 'image/jpeg' });
        const thumb = await imageCompression(source, THUMB_OPTIONS);
        const thumbRef = ref(storage, thumbPathOf(photoPath));
        await uploadBytes(thumbRef, thumb, photoUploadMetadata(thumb));
        return await getDownloadURL(thumbRef);
    } catch (error) {
        console.warn('Thumbnail upload failed; the full photo will be used', error);
        return null;
    }
};

/**
 * The item's `thumbs` after a save: earlier pairs plus new ones, keeping only
 * pairs whose photo is still on the item (a removed photo drops its thumbnail).
 */
export const mergeItemThumbs = (
    existing: ItemThumb[] | undefined | null,
    added: ItemThumb[],
    photoUrls: (string | null | undefined)[],
): ItemThumb[] => {
    const keep = new Set(photoUrls.filter((u): u is string => !!u));
    const bySrc = new Map<string, ItemThumb>();
    for (const t of [...(existing || []), ...added]) {
        if (t && typeof t.src === 'string' && typeof t.thumb === 'string' && keep.has(t.src)) bySrc.set(t.src, { src: t.src, thumb: t.thumb });
    }
    return [...bySrc.values()];
};
