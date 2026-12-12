import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import multer from 'multer';
import { HttpError } from './http-errors.js';

export const uploadsDirectory = fileURLToPath(new URL('../uploads/', import.meta.url));
const maxBytes = 4 * 1024 * 1024;
const parseImageForm = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxBytes, files: 1, fields: 1, fieldSize: 32768, fieldNameSize: 32, parts: 3 },
}).single('image');

export function imageForm(request, response, next) {
  if (!request.is('multipart/form-data')) {
    return next(new HttpError(400, 'INVALID_PRODUCT_FORM', 'Передайте данные товара в форме.'));
  }
  parseImageForm(request, response, (error) => {
    if (error?.code === 'LIMIT_FILE_SIZE') return next(new HttpError(413, 'IMAGE_TOO_LARGE', 'Фотография должна быть не больше 4 МБ.'));
    if (error) return next(new HttpError(400, 'INVALID_PRODUCT_FORM', 'Проверьте данные и фотографию товара.'));
    return next();
  });
}

function extension({ mimetype, buffer }) {
  if (mimetype === 'image/png' && buffer.length >= 33 &&
      buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
      buffer.toString('ascii', 12, 16) === 'IHDR') return 'png';
  if (mimetype === 'image/jpeg' && buffer.length >= 8 &&
      buffer.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'jpg';
  if (mimetype === 'image/webp' && buffer.length >= 20 && buffer.toString('ascii', 0, 4) === 'RIFF' &&
      buffer.toString('ascii', 8, 12) === 'WEBP' && /^VP8[X L]/.test(buffer.toString('ascii', 12, 16))) return 'webp';
  throw new HttpError(400, 'INVALID_IMAGE', 'Загрузите фотографию в формате JPEG, PNG или WebP.', {
    image: 'Формат фотографии не распознан.',
  });
}

export async function saveImage(file) {
  if (!file) return null;
  const key = 'upload_' + randomUUID() + '.' + extension(file);
  await mkdir(uploadsDirectory, { recursive: true });
  try {
    await writeFile(join(uploadsDirectory, key), file.buffer, { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') await discardImage(key);
    throw error;
  }
  return key;
}

export async function discardImage(key) {
  if (!key || !/^upload_[0-9a-f-]{36}\.(?:jpg|png|webp)$/.test(key)) return;
  try {
    await unlink(join(uploadsDirectory, key));
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Не удалось удалить прежнюю фотографию товара.', error.code);
  }
}
