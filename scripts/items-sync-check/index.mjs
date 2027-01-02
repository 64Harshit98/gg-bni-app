// Read-only diagnosis: why does a device of one company show only part of its items?
//
// Devices keep items in IndexedDB and, after the first full download, only ask
// for items whose updatedAt is a Timestamp newer than their last sync
// (src/lib/ItemsFirebase.ts). This reports what in the company's data can keep
// items off a device:
//   - items whose updatedAt is missing or not a Timestamp: a "changed since"
//     query never matches them, so a device that synced before they were
//     written never receives them
//   - items with a tombstone (deletedItems) newer than their updatedAt: every
//     device drops those from its cache, e.g. after a restore that kept old timestamps
//   - the size of the item list, which a device keeps as one IndexedDB value
// Writes nothing.
//
// Usage (from this folder, after `npm install`):
//   gcloud auth application-default login         (or set GOOGLE_APPLICATION_CREDENTIALS)
//   node index.mjs --company <companyId>          counts only: about 1 read per 1000 items, per count
//   node index.mjs --company <companyId> --scan   also reads every item and tombstone once
//                                                 (one read each) for the tombstone check
// Options:
//   --project <id>     default sellar-88ced

import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const COMPANY = option('company', null);
const PROJECT = option('project', 'sellar-88ced');
const SCAN = flag('scan');

if (!COMPANY) {
    console.error('Give the company: node index.mjs --company <companyId>');
    process.exit(1);
}

initializeApp({ credential: applicationDefault(), projectId: PROJECT });
const db = getFirestore();
const items = db.collection(`companies/${COMPANY}/items`);
const tombstones = db.collection(`companies/${COMPANY}/deletedItems`);

const count = async (q) => (await q.count().get()).data().count;
const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

// A range filter only matches values of its own type, so each count is one type
const [total, softDeleted, timestamps, nulls, numbers, strings, tombstoneCount] = await Promise.all([
    count(items),
    count(items.where('isDeleted', '==', true)),
    count(items.where('updatedAt', '>', new Timestamp(0, 0))),
    count(items.where('updatedAt', '==', null)),
    count(items.where('updatedAt', '>=', -Number.MAX_VALUE)),
    count(items.where('updatedAt', '>=', '')),
    count(tombstones),
]);
const missing = total - timestamps - nulls - numbers - strings;

console.log(`Company ${COMPANY}`);
console.log(`  items:                        ${total}`);
console.log(`  soft-deleted (isDeleted true): ${softDeleted}`);
console.log(`  shown on a fully synced device: ${total - softDeleted}`);
console.log('  updatedAt:');
console.log(`    Timestamp (syncs normally):  ${timestamps}`);
console.log(`    null:                        ${nulls}`);
console.log(`    number:                      ${numbers}`);
console.log(`    text:                        ${strings}`);
console.log(`    missing / other:             ${missing}`);
console.log(`  tombstones (deletedItems):     ${tombstoneCount}`);

const notSyncing = total - timestamps;
if (notSyncing > 0) {
    console.log(`\n! ${notSyncing} items have no Timestamp updatedAt. A device that last synced before`);
    console.log('  they were written never gets them from a "changed since" query; only a full');
    console.log('  download does. Edits to them never reach any device either.');
}

// Size: a device keeps every item in one IndexedDB value
const sample = await items.limit(200).get();
if (!sample.empty) {
    const bytes = sample.docs.reduce((sum, d) => sum + JSON.stringify(d.data()).length, 0);
    const perItem = bytes / sample.size;
    const biggest = sample.docs
        .map((d) => ({ id: d.id, size: JSON.stringify(d.data()).length }))
        .sort((a, b) => b.size - a.size)[0];
    console.log(`\n  average item (first ${sample.size}): ${(perItem / 1024).toFixed(1)} KB, biggest ${(biggest.size / 1024).toFixed(1)} KB (${biggest.id})`);
    console.log(`  whole list on a device:       about ${mb(perItem * total)}`);
    const dataUrls = sample.docs.filter((d) => JSON.stringify(d.data()).includes('data:image')).length;
    if (dataUrls) console.log(`! ${dataUrls} of the first ${sample.size} items hold images inline (data:image), which bloats the list`);
}

if (SCAN) {
    const [itemDocs, tombstoneDocs] = await Promise.all([
        items.select('updatedAt').get(),
        tombstones.get(),
    ]);
    const deletedAt = new Map(tombstoneDocs.docs.map((d) => [d.id, d.get('deletedAt')?.toMillis?.() ?? 0]));
    const toMillis = (v) => v?.toMillis?.() ?? 0;
    const hidden = itemDocs.docs.filter((d) => deletedAt.has(d.id) && toMillis(d.get('updatedAt')) <= deletedAt.get(d.id));
    console.log(`\n  live items with a tombstone:  ${itemDocs.docs.filter((d) => deletedAt.has(d.id)).length}`);
    console.log(`  of those, hidden on devices:  ${hidden.length} (tombstone newer than updatedAt)`);
    if (hidden.length) console.log(`  e.g. ${hidden.slice(0, 5).map((d) => d.id).join(', ')}`);
} else {
    console.log('\n  (run with --scan to check items hidden by tombstones)');
}

process.exit(0);
