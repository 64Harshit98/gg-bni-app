// Category image: centre-crop to 128x128, JPEG, compressed until it is small enough for a Firestore doc
// Matches the 4:3 card photo area. 480x360 stays sharp on retina cards (~230px wide).
const CATEGORY_IMAGE_WIDTH = 480;
const CATEGORY_IMAGE_HEIGHT = 360;
const CATEGORY_IMAGE_MAX_BYTES = 45 * 1024; // ~45 KB, still safe for a Firestore doc
const CATEGORY_IMAGE_MAX_UPLOAD_MB = 10;

export const fileToCategoryImage = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) return reject(new Error('Please choose an image file.'));
    if (file.size > CATEGORY_IMAGE_MAX_UPLOAD_MB * 1024 * 1024) {
      return reject(new Error(`Image is too large. Max ${CATEGORY_IMAGE_MAX_UPLOAD_MB} MB.`));
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the image.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Could not load the image.'));
      img.onload = () => {
        // Centre-crop to the same 4:3 ratio the card shows, so nothing is zoomed twice
        const targetRatio = CATEGORY_IMAGE_WIDTH / CATEGORY_IMAGE_HEIGHT;
        let sw = img.width;
        let sh = img.height;
        if (img.width / img.height > targetRatio) {
          sw = img.height * targetRatio; // too wide: trim the sides
        } else {
          sh = img.width / targetRatio;  // too tall: trim top and bottom
        }
        const sx = (img.width - sw) / 2;
        const sy = (img.height - sh) / 2;
        const canvas = document.createElement('canvas');
        canvas.width = CATEGORY_IMAGE_WIDTH;
        canvas.height = CATEGORY_IMAGE_HEIGHT;
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Could not process the image.'));
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.fillStyle = '#ffffff'; // transparent PNGs would turn black in JPEG
        ctx.fillRect(0, 0, CATEGORY_IMAGE_WIDTH, CATEGORY_IMAGE_HEIGHT);
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, CATEGORY_IMAGE_WIDTH, CATEGORY_IMAGE_HEIGHT);

        // WebP is ~30% smaller than JPEG at the same quality. Browsers that can't
        // encode it silently return PNG, so check the prefix and fall back to JPEG.
        const webpTest = canvas.toDataURL('image/webp', 0.9);
        const mime = webpTest.startsWith('data:image/webp') ? 'image/webp' : 'image/jpeg';

        let quality = 0.9;
        let dataUrl = canvas.toDataURL(mime, quality);
        while (dataUrl.length * 0.75 > CATEGORY_IMAGE_MAX_BYTES && quality > 0.5) {
          quality -= 0.05;
          dataUrl = canvas.toDataURL(mime, quality);
        }
        resolve(dataUrl);
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });

// Must be a valid https URL that actually loads as an image. Stored as-is.
export const loadImageFromUrl = (rawUrl: string): Promise<string> =>
  new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return reject(new Error('Please enter a valid image link.'));
    }
    if (parsed.protocol !== 'https:') {
      return reject(new Error('Image link must start with https://'));
    }
    const img = new Image();
    img.onload = () => resolve(parsed.toString());
    img.onerror = () => reject(new Error('Could not load an image from this link.'));
    img.src = parsed.toString();
  });