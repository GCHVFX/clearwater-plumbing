const MAX_DIMENSION = 2048;
const JPEG_QUALITY = 0.8;
const SKIP_THRESHOLD = 500 * 1024; // 500 KB
// Per-photo ceiling. 5 photos x 750 KB stays under the server's 4 MB total,
// which itself sits under Vercel's 4.5 MB request-body limit.
const TARGET_BYTES = 750 * 1024;

// Tried in order until a result fits TARGET_BYTES: lower quality first,
// then smaller dimensions.
const ATTEMPTS: ReadonlyArray<{ maxDimension: number; quality: number }> = [
  { maxDimension: MAX_DIMENSION, quality: JPEG_QUALITY },
  { maxDimension: MAX_DIMENSION, quality: 0.7 },
  { maxDimension: MAX_DIMENSION, quality: 0.6 },
  { maxDimension: MAX_DIMENSION, quality: 0.5 },
  { maxDimension: 1600, quality: 0.6 },
  { maxDimension: 1280, quality: 0.6 },
];

function isHeic(file: File): boolean {
  const type = file.type.toLowerCase();
  if (type === 'image/heic' || type === 'image/heif') return true;
  const ext = file.name.toLowerCase();
  return ext.endsWith('.heic') || ext.endsWith('.heif');
}

async function encode(bitmap: ImageBitmap, maxDimension: number, quality: number): Promise<Blob> {
  const { width, height } = bitmap;

  let newWidth = width;
  let newHeight = height;

  if (width > maxDimension || height > maxDimension) {
    const ratio = Math.min(maxDimension / width, maxDimension / height);
    newWidth = Math.round(width * ratio);
    newHeight = Math.round(height * ratio);
  }

  const canvas = new OffscreenCanvas(newWidth, newHeight);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas not supported');
  ctx.drawImage(bitmap, 0, 0, newWidth, newHeight);

  return canvas.convertToBlob({ type: 'image/jpeg', quality });
}

export async function compressImage(file: File): Promise<File> {
  if (isHeic(file)) {
    throw new Error('HEIC/HEIF photos are not supported. Please upload JPEG, PNG, or WebP images.');
  }

  if (file.type === 'image/jpeg' && file.size <= SKIP_THRESHOLD) {
    return file;
  }

  const bitmap = await createImageBitmap(file);
  let blob: Blob | null = null;
  try {
    for (const { maxDimension, quality } of ATTEMPTS) {
      blob = await encode(bitmap, maxDimension, quality);
      if (blob.size <= TARGET_BYTES) break;
    }
  } finally {
    bitmap.close();
  }
  if (!blob) throw new Error('Failed to process photo.');

  const name = file.name.replace(/\.[^.]+$/, '.jpg');
  return new File([blob], name, { type: 'image/jpeg' });
}
