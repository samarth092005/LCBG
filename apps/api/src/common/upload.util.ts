import { BadRequestException } from '@nestjs/common';
import * as crypto from 'crypto';
import * as path from 'path';
import { MAX_UPLOAD_BYTES } from './constants';
import { getRepoRoot } from './python-runner';
import type { UploadedFileDto } from './types';

export function getDataDir(): string {
  return process.env.DATA_DIR || path.join(getRepoRoot(), 'data');
}

export function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function assertFileValid(
  file: UploadedFileDto | undefined,
  allowedExt: Set<string>,
): { ext: string; sha256: string } {
  if (!file || !file.buffer) {
    throw new BadRequestException('File is required (multipart field "file")');
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new BadRequestException('File exceeds 20 MB limit');
  }
  const ext = path.extname(file.originalname || '').toLowerCase();
  if (!allowedExt.has(ext)) {
    throw new BadRequestException(`Unsupported file type "${ext}". Allowed: ${[...allowedExt].join(', ')}`);
  }
  return { ext, sha256: sha256Buffer(file.buffer) };
}
