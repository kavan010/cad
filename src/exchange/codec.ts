import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate';

// ---------------------------------------------------------------------------
// Compact text encoding for geometry embedded in documents (works on the main
// thread, in the kernel worker and in Node tests). Encoded strings start with
// "z1:" (deflate + base64); anything else is treated as raw text (documents
// written before encoding existed stored STEP text verbatim).
// ---------------------------------------------------------------------------

const PREFIX = 'z1:';

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH) as unknown as number[]);
  return btoa(s);
}

export function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function encodeBytes(bytes: Uint8Array): string {
  return PREFIX + toBase64(deflateSync(bytes, { level: 6 }));
}

export function encodeText(text: string): string {
  return encodeBytes(strToU8(text));
}

export const isEncoded = (s: string) => s.startsWith(PREFIX);

export function decodeBytes(s: string): Uint8Array {
  if (!isEncoded(s)) return strToU8(s);
  return inflateSync(fromBase64(s.slice(PREFIX.length)));
}

export function decodeText(s: string): string {
  if (!isEncoded(s)) return s;
  return strFromU8(decodeBytes(s));
}

export function utf8(bytes: Uint8Array): string {
  return strFromU8(bytes);
}
