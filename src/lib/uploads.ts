import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import type { Request } from 'express';

/** Prefer a mounted volume path in production (e.g. Railway volume at /data/uploads). */
export const UPLOAD_DIR = path.resolve(
  process.env.UPLOAD_DIR ||
    process.env.RAILWAY_VOLUME_MOUNT_PATH ||
    path.join(process.cwd(), 'uploads'),
);

if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

const allowed = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
]);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
    const safeExt = [
      '.jpg',
      '.jpeg',
      '.png',
      '.webp',
      '.gif',
      '.mp4',
      '.webm',
      '.mov',
    ].includes(ext)
      ? ext
      : '.bin';
    cb(null, `${Date.now()}-${Math.random().toString(36).slice(2, 10)}${safeExt}`);
  },
});

const videoTypes = new Set(['video/mp4', 'video/webm', 'video/quicktime']);

export const videoUpload = multer({
  storage,
  limits: { fileSize: 200 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!videoTypes.has(file.mimetype)) {
      cb(new Error('Only MP4, WebM, or MOV video files are allowed.'));
      return;
    }
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, true);
    void ext;
  },
});

export const imageUpload = multer({
  storage,
  limits: { fileSize: 12 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const mime = (file.mimetype || '').toLowerCase();
    const ext = path.extname(file.originalname).toLowerCase();
    const okExt = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.heic', '.heif'].includes(ext);
    // Android galleries often send empty / octet-stream MIME — allow when extension is fine.
    const okMime =
      allowed.has(mime) ||
      mime === '' ||
      mime === 'application/octet-stream' ||
      mime === 'image/*';
    if (!okMime && !okExt) {
      cb(new Error('Only JPEG, PNG, WebP, GIF, or HEIC images are allowed.'));
      return;
    }
    cb(null, true);
  },
});

export function publicBaseUrl(req: Request) {
  const fromEnv = process.env.PUBLIC_BASE_URL?.replace(/\/$/, '');
  if (fromEnv) return fromEnv;
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol;
  const host = req.headers['x-forwarded-host'] || req.get('host');
  return `${proto}://${host}`;
}

export function filePublicUrl(req: Request, filename: string) {
  return `${publicBaseUrl(req)}/uploads/${filename}`;
}
