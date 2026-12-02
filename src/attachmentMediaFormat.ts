export type AttachmentMediaKind = 'image' | 'video';

const imageMime = new Set([
  'image/jpeg', 'image/jpg', 'image/pjpeg', 'image/png', 'image/x-png', 'image/gif',
  'image/webp', 'image/bmp', 'image/x-ms-bmp', 'image/heic', 'image/heif', 'image/avif',
]);
const videoMime = new Set([
  'video/mp4', 'application/mp4', 'video/x-m4v', 'video/webm', 'video/x-matroska',
  'video/quicktime', 'video/3gpp', 'video/3gpp2',
]);

export function attachmentMediaKind(name: string, contentType: string): AttachmentMediaKind | undefined {
  const mime = contentType.split(';')[0].trim().toLowerCase();
  if (imageMime.has(mime)) return 'image';
  if (videoMime.has(mime)) return 'video';
  // Some storage providers supply an opaque type. Explicit document or text types take precedence.
  if (mime && mime !== 'application/octet-stream' && mime !== 'binary/octet-stream') return;
  if (/\.(jpe?g|jfif|png|gif|webp|bmp|heic|heif|avif|img)$/i.test(name.trim())) return 'image';
  if (/\.(mp4|m4v|webm|mkv|mov|3gp|3g2)$/i.test(name.trim())) return 'video';
}
