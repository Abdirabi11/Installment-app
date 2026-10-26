import type { DocumentMimeType } from '@alacak-takip/shared';

// §6.3 "extension and magic-byte check": what a file *is*, from its own
// leading bytes — not from its name or the Content-Type the client declared,
// both of which the client controls. Only the accepted document types are
// recognised; anything else is null (refused by the caller).
const SIGNATURES: ReadonlyArray<{ mime: DocumentMimeType; bytes: readonly number[] }> = [
  { mime: 'application/pdf', bytes: [0x25, 0x50, 0x44, 0x46, 0x2d] }, // "%PDF-"
  { mime: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] }, // \x89PNG\r\n\x1a\n
  { mime: 'image/jpeg', bytes: [0xff, 0xd8, 0xff] }, // SOI + first marker
];

export const detectDocumentType = (head: Uint8Array): DocumentMimeType | null => {
  for (const { mime, bytes } of SIGNATURES) {
    if (head.length >= bytes.length && bytes.every((b, i) => head[i] === b)) {
      return mime;
    }
  }
  return null;
};
