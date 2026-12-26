# thumbs-backfill

One-off script for item photos uploaded before storefront thumbnails existed.
New uploads already get both of these from `src/lib/itemPhotoUpload.ts`:

- a ~400px thumbnail at `<photo path>_thumb`, recorded on the item as `thumbs: [{ src, thumb }]`
- `Cache-Control: public, max-age=31536000, immutable` on the photo and its thumbnail

The script skips external photo URLs (Drive links, URLs from Excel imports) and photos that already have a thumbnail, so you can safely re-run it.
Each item it updates fires `storefrontVersionOnItem`. That's expected: it refreshes that shop's storefront cache.

## Run

```sh
cd scripts/thumbs-backfill
npm install
gcloud auth application-default login      # or set GOOGLE_APPLICATION_CREDENTIALS to a service-account key

node index.mjs --dry-run                   # counts only, writes nothing
node index.mjs --company <companyId>       # one shop first; check its storefront
node index.mjs                             # every shop (listed items only)
```

Options:
- `--all-items`: include unlisted items.
- `--project <id>`: defaults to `sellar-88ced`.
- `--bucket <name>`: defaults to `<project>.firebasestorage.app`.
- `--concurrency <n>`: defaults to 4.

## Optional: cache headers for photos the script doesn't touch

These are unlisted items and storefront banners. Only headers change, so URLs stay the same. A long cache is safe because every path under these folders contains `Date.now()`.

```sh
gsutil -m setmeta -h "Cache-Control:public, max-age=31536000, immutable" \
  "gs://sellar-88ced.firebasestorage.app/companies/*/items/**" \
  "gs://sellar-88ced.firebasestorage.app/companies/*/storefront/**"
```
