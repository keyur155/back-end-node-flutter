import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import multer from 'multer';

const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

const ALLOWED_IMAGE_MIME_TO_EXT = Object.freeze({
  'image/jpeg': Object.freeze(['.jpg', '.jpeg']),
  'image/png': Object.freeze(['.png']),
  'image/webp': Object.freeze(['.webp']),
  'image/gif': Object.freeze(['.gif']),
});

const getSafeUploadExtension = (file) => {
  if (!file || typeof file.mimetype !== 'string') {
    return null;
  }
  const allowedExts = ALLOWED_IMAGE_MIME_TO_EXT[file.mimetype.toLowerCase()];
  if (!allowedExts) {
    return null;
  }
  const originalExt = path.extname(file.originalname || '').toLowerCase();
  if (!originalExt) {
    return allowedExts[0];
  }
  return allowedExts.includes(originalExt) ? originalExt : null;
};

const imageFileFilter = (_req, file, cb) => {
  const safeExt = getSafeUploadExtension(file);
  if (!safeExt) {
    const error = new Error('Only JPEG, PNG, WebP, and GIF image files are allowed');
    error.status = 400;
    error.expose = true;
    return cb(error, false);
  }
  return cb(null, true);
};

// Memory storage for web uploads
const memoryStorage = multer.memoryStorage();

// Safe disk storage for mobile uploads (random UUID filename prevents path traversal / overwrites)
const diskStorage = multer.diskStorage({
  destination(_req, _file, cb) {
    const uploadPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '../uploads');
    if (!fs.existsSync(uploadPath)) {
      fs.mkdirSync(uploadPath, { recursive: true });
    }
    cb(null, uploadPath);
  },
  filename(_req, file, cb) {
    const safeExt = getSafeUploadExtension(file) || '.bin';
    cb(null, `${randomUUID()}${safeExt}`);
  },
});

const cleanupUploadedFile = (file) => {
  if (!file?.path) {
    return;
  }
  fs.unlink(file.path, () => {
    // Best-effort temp file cleanup.
  });
};

const createMulterInstance = (storage) =>
  multer({
    storage,
    fileFilter: imageFileFilter,
    limits: {
      fileSize: MAX_FILE_SIZE_BYTES,
      files: 1,
    },
  }).single('image');

const memoryUpload = createMulterInstance(memoryStorage);
const diskUpload = createMulterInstance(diskStorage);

// Conditional storage based on request type (never allows arbitrary filenames or oversized files)
const upload = (req, res, next) => {
  const isWebUpload = req.headers['x-upload-type'] === 'web';
  const uploader = isWebUpload ? memoryUpload : diskUpload;
  uploader(req, res, next);
};

export {
  ALLOWED_IMAGE_MIME_TO_EXT,
  MAX_FILE_SIZE_BYTES,
  cleanupUploadedFile,
  getSafeUploadExtension,
  imageFileFilter,
};
export default upload;
