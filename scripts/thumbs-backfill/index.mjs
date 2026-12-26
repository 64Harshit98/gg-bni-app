// One-off backfill: storefront thumbnails + long cache headers for existing item photos.
//
// New uploads already do both (src/lib/itemPhotoUpload.ts). This makes the same
// for photos uploaded before that:
//   - for each item photo stored in our bucket, a ~400px copy at `<path>_thumb`
//     (same as the app), recorded on the item as thumbs: [{ src, thumb }]
//   - Cache-Control: public, max-age=31536000, immutable on the photo and the thumbnail
//     (safe: every item photo path contains Date.now(), so a replaced photo has a new URL)
// External photo URLs (Drive links, Excel URLs, Open Library covers) are skipped.
// Idempotent: photos that already have a thumbnail on the item are skipped, so it can be re-run.
//
// Each item write fires storefrontVersionOnItem for listed items (one tiny
// function run + 1 write each) — expected, and it refreshes the storefront cache.
//
// Usage (from this folder, after `npm install`):
//   gcloud auth application-default login         (or set GOOGLE_APPLICATION_CREDENTIALS)
//   node index.mjs --dry-run                      count what would change, write nothing
//   node index.mjs --company <companyId>          one shop first
//   node index.mjs                                every shop (listed items only)
// Options:
//   --all-items        include unlisted items (not shown in the storefront)
//   --project <id>     default sellar-88ced
//   --bucket <name>    default <project>.firebasestorage.app
//   --concurrency <n>  photos processed at once, default 4

import { randomUUID } from 'node:crypto';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import sharp from 'sharp';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const DRY_RUN = flag('dry-run');
const ALL_ITEMS = flag('all-items');
const ONLY_COMPANY = option('company', null);
const PROJECT = option('project', 'sellar-88ced');
const BUCKET = option('bucket', `${PROJECT}.firebasestorage.app`);
const CONCURRENCY = Math.max(1, Number(option('concurrency', '4')) || 4);

// Keep in step with src/lib/itemPhotoUpload.ts
const IMAGE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const THUMB_MAX_PX = 400;

initializeApp({ credential: applicationDefault(), projectId: PROJECT, storageBucket: BUCKET });
const db = getFirestore();
const bucket = getStorage().bucket(BUCKET);

const stats = { companies: 0, items: 0, photos: 0, made: 0, alreadyHad: 0, external: 0, missing: 0, failed: 0, itemsUpdated: 0, cacheSet: 0 };

// https://firebasestorage.googleapis.com/v0/b/<bucket>/o/<encoded path>?alt=media&token=...
function storagePathOf(url) {
    try {
        const u = new URL(url);
        if (u.hostname !== 'firebasestorage.googleapis.com') return null;
        const m = u.pathname.match(/^\/v0\/b\/([^/]+)\/o\/(.+)$/);
        if (!m || m[1] !== BUCKET) return null;
        return decodeURIComponent(m[2]);
    } catch {
        return null;
    }
}

const downloadUrlOf = (path, token) =>
    `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;

async function ensureCacheControl(file, metadata) {
    if (metadata.cacheControl === IMAGE_CACHE_CONTROL) return;
    stats.cacheSet++;
    if (!DRY_RUN) await file.setMetadata({ cacheControl: IMAGE_CACHE_CONTROL });
}

// Returns the thumbnail's download URL, or null when the photo can't be used.
async function makeThumb(photoPath) {
    const file = bucket.file(photoPath);
    const [exists] = await file.exists();
    if (!exists) {
        stats.missing++;
        return null;
    }
    const [metadata] = await file.getMetadata();
    await ensureCacheControl(file, metadata);

    const thumbPath = `${photoPath}_thumb`;
    const thumbFile = bucket.file(thumbPath);
    const [thumbExists] = await thumbFile.exists();
    if (thumbExists) {
        // Left by an earlier, interrupted run (or the app): reuse it.
        const [thumbMeta] = await thumbFile.getMetadata();
        await ensureCacheControl(thumbFile, thumbMeta);
        const token = String(thumbMeta.metadata?.firebaseStorageDownloadTokens || '').split(',')[0];
        if (token) return downloadUrlOf(thumbPath, token);
    }
    if (DRY_RUN) return 'dry-run';

    const [buffer] = await file.download();
    const image = sharp(buffer, { failOn: 'none' }).rotate();
    const { hasAlpha } = await image.metadata();
    const resized = image.resize(THUMB_MAX_PX, THUMB_MAX_PX, { fit: 'inside', withoutEnlargement: true });
    // Transparent photos stay transparent (WebP); everything else is a small JPEG.
    const [out, contentType] = hasAlpha
        ? [await resized.webp({ quality: 75 }).toBuffer(), 'image/webp']
        : [await resized.jpeg({ quality: 75, mozjpeg: true }).toBuffer(), 'image/jpeg'];

    const token = randomUUID();
    await thumbFile.save(out, {
        resumable: false,
        metadata: { contentType, cacheControl: IMAGE_CACHE_CONTROL, metadata: { firebaseStorageDownloadTokens: token } },
    });
    return downloadUrlOf(thumbPath, token);
}

async function processItem(doc) {
    const item = doc.data();
    const photos = [...new Set([item.imageUrl, ...(Array.isArray(item.imageUrls) ? item.imageUrls : [])]
        .filter((u) => typeof u === 'string' && u.trim() !== ''))];
    if (!photos.length) return;
    stats.items++;

    const existing = Array.isArray(item.thumbs) ? item.thumbs.filter((t) => t && typeof t.src === 'string' && typeof t.thumb === 'string') : [];
    const have = new Set(existing.map((t) => t.src));
    const added = [];

    for (const url of photos) {
        stats.photos++;
        if (have.has(url)) {
            stats.alreadyHad++;
            continue;
        }
        const path = storagePathOf(url);
        if (!path) {
            stats.external++;
            continue;
        }
        try {
            const thumb = await makeThumb(path);
            if (thumb) {
                stats.made++;
                added.push({ src: url, thumb });
            }
        } catch (error) {
            stats.failed++;
            console.warn(`  ! ${doc.ref.path} ${path}: ${error.message}`);
        }
    }

    if (!added.length || DRY_RUN) return;
    // Keep only pairs whose photo is still on the item (same rule as mergeItemThumbs in the app).
    const keep = new Set(photos);
    const thumbs = [...existing, ...added].filter((t) => keep.has(t.src));
    await doc.ref.update({ thumbs });
    stats.itemsUpdated++;
}

async function runPool(tasks, size) {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(size, tasks.length) }, async () => {
        while (next < tasks.length) await tasks[next++]();
    }));
}

async function processCompany(companyId) {
    stats.companies++;
    let q = db.collection('companies').doc(companyId).collection('items');
    if (!ALL_ITEMS) q = q.where('isListed', '==', true);
    const snap = await q.get();
    console.log(`${companyId}: ${snap.size} ${ALL_ITEMS ? '' : 'listed '}items`);
    await runPool(snap.docs.map((d) => () => processItem(d)), CONCURRENCY);
}

async function main() {
    console.log(`thumbs-backfill  project=${PROJECT} bucket=${BUCKET}${DRY_RUN ? '  DRY RUN (nothing written)' : ''}`);
    const companyIds = ONLY_COMPANY
        ? [ONLY_COMPANY]
        : (await db.collection('companies').select().get()).docs.map((d) => d.id);
    for (const id of companyIds) await processCompany(id);

    console.log('\nDone.', DRY_RUN ? '(dry run)' : '');
    console.table({
        'companies': stats.companies,
        'items with photos': stats.items,
        'photos seen': stats.photos,
        [DRY_RUN ? 'thumbnails to make' : 'thumbnails made']: stats.made,
        'already had a thumbnail': stats.alreadyHad,
        'external URL (skipped)': stats.external,
        'file missing (skipped)': stats.missing,
        'failed': stats.failed,
        [DRY_RUN ? 'cache headers to set' : 'cache headers set']: stats.cacheSet,
        'items updated': stats.itemsUpdated,
    });
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
