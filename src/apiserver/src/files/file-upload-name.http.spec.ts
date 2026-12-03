import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { Controller, Module, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FileInterceptor } from '@nestjs/platform-express';

import { MAX_UPLOAD_BYTES } from '../attachments/attachments.media';
import { FILE_UPLOAD_STORAGE, type FileUpload } from './file-upload-storage';
import { removeTempFile } from './file-store';

/**
 * A file keeps the name its client gave it, whatever script that name is in. A browser's FormData
 * writes `filename="安徽.docx"` as raw UTF-8 bytes; busboy reads such a name as Latin-1 unless told
 * otherwise, and the name was kept as mojibake ("å®å¾½.docx"). Over real HTTP, through the
 * same multer options every upload door declares.
 */

// The upload is written under the files directory first: a directory of this run's, since the default
// (/var/lib/orbit/files) is one CI's runner user cannot create, and the upload answers 500 there.
const filesDir = mkdtempSync(path.join(tmpdir(), 'orbit-upload-name-'));
process.env.ORBIT_DRIVE_DIR = filesDir;
after(() => rmSync(filesDir, { recursive: true, force: true }));

const UPLOAD_OPTIONS = "FileInterceptor('file', { storage: FILE_UPLOAD_STORAGE, limits: { fileSize: MAX_UPLOAD_BYTES }, defParamCharset: 'utf8' })";

@Controller('upload')
class UploadController {
  @Post()
  @UseInterceptors(FileInterceptor('file', { storage: FILE_UPLOAD_STORAGE, limits: { fileSize: MAX_UPLOAD_BYTES }, defParamCharset: 'utf8' }))
  async upload(@UploadedFile() file: FileUpload): Promise<{ name: string }> {
    await removeTempFile(file.path);
    return { name: file.originalname };
  }
}

@Module({ controllers: [UploadController] })
class UploadModule {}

async function nameKept(t: { after: (fn: () => Promise<void>) => void }, disposition: Buffer): Promise<string> {
  const app = await NestFactory.create(UploadModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  t.after(() => app.close());
  const body = Buffer.concat([
    Buffer.from('--b\r\nContent-Disposition: form-data; name="file"; '),
    disposition,
    Buffer.from('\r\nContent-Type: text/plain\r\n\r\nhello\r\n--b--\r\n'),
  ]);
  const res = await fetch(`${await app.getUrl()}/upload`, {
    method: 'POST',
    headers: { 'content-type': 'multipart/form-data; boundary=b' },
    body,
  });
  assert.equal(res.status, 201);
  return ((await res.json()) as { name: string }).name;
}

test('a raw UTF-8 file name, as a browser sends it, is kept as written', async (t) => {
  const name = await nameKept(t, Buffer.concat([Buffer.from('filename="'), Buffer.from('安徽中考完形填空.docx', 'utf8'), Buffer.from('"')]));
  assert.equal(name, '安徽中考完形填空.docx');
});

test('an RFC 5987 filename*, as the runner sends it, still wins', async (t) => {
  const name = await nameKept(t, Buffer.from(`filename="a.docx"; filename*=UTF-8''${encodeURIComponent('完形填空.docx')}`));
  assert.equal(name, '完形填空.docx');
});

test('every upload door that keeps a client-given name reads it as UTF-8', () => {
  const source = (rel: string) => readFileSync(path.resolve(__dirname, '../..', 'src', rel), 'utf8');
  for (const [rel, doors] of [
    ['attachments/attachments.controller.ts', 1],
    ['runner-api/runner-api.controller.ts', 2],
    ['session-guests/session-guests.controller.ts', 1],
  ] as const) {
    assert.equal(source(rel).split(UPLOAD_OPTIONS).length - 1, doors, `${rel}: each upload door declares defParamCharset: 'utf8'`);
  }
});
