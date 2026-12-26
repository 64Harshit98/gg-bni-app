import { describe, it, expect, vi } from 'vitest';

vi.mock('browser-image-compression', () => ({ default: vi.fn() }));
vi.mock('firebase/storage', () => ({ getDownloadURL: vi.fn(), ref: vi.fn(), uploadBytes: vi.fn() }));
vi.mock('./safeStorage', () => ({ safeGet: vi.fn() }));
vi.mock('../Catalogue/storefront/buyerStorage', () => ({ readLeadData: vi.fn() }));

import { IMAGE_CACHE_CONTROL, mergeItemThumbs, photoUploadMetadata } from './itemPhotoUpload';
import { getItemThumbs, getItemThumbsWithFallback } from '../Catalogue/storefront/storefront.utils';
import type { Item } from '../constants/models';

const item = (patch: Partial<Item>) => patch as Item;

describe('mergeItemThumbs', () => {
    it('adds new pairs and keeps earlier ones whose photo is still on the item', () => {
        const merged = mergeItemThumbs(
            [{ src: 'a', thumb: 'a_t' }, { src: 'gone', thumb: 'gone_t' }],
            [{ src: 'b', thumb: 'b_t' }],
            ['a', 'b', null],
        );
        expect(merged).toEqual([{ src: 'a', thumb: 'a_t' }, { src: 'b', thumb: 'b_t' }]);
    });

    it('lets a new thumbnail replace an older one for the same photo, and ignores junk', () => {
        const merged = mergeItemThumbs(
            [{ src: 'a', thumb: 'old' }, null as never, { src: 'a' } as never],
            [{ src: 'a', thumb: 'new' }],
            ['a'],
        );
        expect(merged).toEqual([{ src: 'a', thumb: 'new' }]);
    });

    it('returns an empty list when the item has no thumbnails left', () => {
        expect(mergeItemThumbs(undefined, [], ['a'])).toEqual([]);
    });
});

describe('photoUploadMetadata', () => {
    it('sets the long cache and the content type when known', () => {
        expect(photoUploadMetadata(new Blob([], { type: 'image/png' }))).toEqual({ cacheControl: IMAGE_CACHE_CONTROL, contentType: 'image/png' });
        expect(photoUploadMetadata(new Blob([]))).toEqual({ cacheControl: IMAGE_CACHE_CONTROL });
    });
});

describe('getItemThumbs', () => {
    it('swaps in thumbnails, keeping order and full URLs where there is none', () => {
        const it1 = item({ imageUrl: 'a', imageUrls: ['a', 'b', 'c'], thumbs: [{ src: 'c', thumb: 'c_t' }, { src: 'a', thumb: 'a_t' }] });
        expect(getItemThumbs(it1)).toEqual(['a_t', 'b', 'c_t']);
        expect(getItemThumbsWithFallback(it1)).toEqual(['a_t', 'a', 'b', 'c_t', 'c']);
    });

    it('ignores a stale pair for a photo no longer on the item, and items with no thumbs', () => {
        expect(getItemThumbs(item({ imageUrl: 'a', thumbs: [{ src: 'old', thumb: 'old_t' }] }))).toEqual(['a']);
        expect(getItemThumbs(item({ imageUrls: ['x'] }))).toEqual(['x']);
    });
});
