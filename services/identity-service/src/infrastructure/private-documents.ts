import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile, readFile, unlink } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import type { DocumentStore } from '../application/admin-ports';
import { fail } from '../domain/identity';
export class PrivateDocuments implements DocumentStore {
  constructor(
    private readonly root = process.env.DOCUMENT_STORAGE_PATH ??
      resolve(__dirname, '../../private-documents'),
  ) {}
  private path(key: string) {
    if (!/^[0-9a-f-]{36}\.(jpg|png|pdf)$/.test(key))
      fail(404, 'NOT_FOUND', 'Không tìm thấy tài liệu');
    const base = resolve(this.root);
    const path = resolve(base, key);
    if (!path.startsWith(base + sep)) fail(404, 'NOT_FOUND', 'Không tìm thấy tài liệu');
    return path;
  }
  async put(bytes: Uint8Array) {
    if (bytes.length < 8 || bytes.length > 10485760)
      fail(400, 'INVALID_DOCUMENT', 'Giấy phép phải có dung lượng từ 8 byte đến 10 MB');
    const png = [137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => bytes[i] === n);
    const jpg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    const pdf = Buffer.from(bytes.subarray(0, 5)).toString('ascii') === '%PDF-';
    if (!png && !jpg && !pdf)
      fail(400, 'INVALID_DOCUMENT', 'Chỉ nhận ảnh JPEG, PNG hoặc PDF có định dạng hợp lệ');
    const key = `${randomUUID()}.${png ? 'png' : jpg ? 'jpg' : 'pdf'}`;
    await mkdir(this.root, { recursive: true });
    await writeFile(this.path(key), bytes, { flag: 'wx', mode: 0o600 });
    return {
      key,
      mimeType: png ? 'image/png' : jpg ? 'image/jpeg' : 'application/pdf',
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  }
  async read(key: string) {
    try {
      return await readFile(this.path(key));
    } catch {
      fail(404, 'NOT_FOUND', 'Không tìm thấy tài liệu');
    }
  }
  async remove(key: string) {
    await unlink(this.path(key)).catch(() => {});
  }
}
