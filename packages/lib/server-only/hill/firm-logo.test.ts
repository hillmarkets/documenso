import { describe, expect, it } from 'vitest';

import { decodeHillFirmLogoPng, HILL_FIRM_LOGO_MAX_BYTES } from './firm-logo';

const PNG_HEADER = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const encode = (bytes: number[], padding = 0) =>
  Buffer.from([...bytes, ...new Array(padding).fill(1)]).toString('base64');

describe('Hill firm logo', () => {
  it('accepts a PNG by its signature and returns its bytes', () => {
    expect([...decodeHillFirmLogoPng(encode(PNG_HEADER, 20))].slice(0, 8)).toEqual(PNG_HEADER);
  });

  it('refuses a file that only claims to be one: a JPEG, an SVG and an empty PNG body', () => {
    expect(() => decodeHillFirmLogoPng(encode([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0]))).toThrow(/PNG/);
    expect(() =>
      decodeHillFirmLogoPng(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64')),
    ).toThrow(/PNG/);
    expect(() => decodeHillFirmLogoPng(encode([0x89, 0x50]))).toThrow(/PNG/);
  });

  it('refuses a logo over 256 KB and text that is not base64', () => {
    expect(() => decodeHillFirmLogoPng(encode(PNG_HEADER, HILL_FIRM_LOGO_MAX_BYTES))).toThrow(/256 KB/);
    expect(() => decodeHillFirmLogoPng('data:image/png;base64,iVBOR')).toThrow(/base64/);
  });
});
