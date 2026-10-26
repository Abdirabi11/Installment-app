import { describe, expect, it } from 'vitest';

import { detectDocumentType } from '../src/files/fileType.js';

const bytes = (...b: number[]): Uint8Array => Uint8Array.from(b);

describe('detectDocumentType (magic bytes)', () => {
  it('recognises the accepted types by their signatures', () => {
    expect(detectDocumentType(Buffer.from('%PDF-1.4\n'))).toBe('application/pdf');
    expect(detectDocumentType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00))).toBe('image/png');
    expect(detectDocumentType(bytes(0xff, 0xd8, 0xff, 0xe1))).toBe('image/jpeg');
  });

  it('recognises nothing else — including near misses and truncated headers', () => {
    expect(detectDocumentType(Buffer.from('MZ\x90\x00'))).toBeNull(); // Windows executable
    expect(detectDocumentType(Buffer.from('PK\x03\x04'))).toBeNull(); // zip / docx
    expect(detectDocumentType(Buffer.from('<html>'))).toBeNull();
    expect(detectDocumentType(Buffer.from('%PDF'))).toBeNull(); // missing the dash
    expect(detectDocumentType(bytes(0x89, 0x50, 0x4e, 0x47))).toBeNull(); // PNG cut short
    expect(detectDocumentType(bytes(0xff, 0xd8))).toBeNull();
    expect(detectDocumentType(bytes())).toBeNull();
  });
});
