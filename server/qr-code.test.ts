import { encode } from 'uqr';
import { describe, expect, it } from 'vitest';
import { qrCode } from './qr-code.js';

// Reads the printed code back into modules: each character is two rows, a
// light module drawn and a dark one blank.
function modules(text: string): boolean[][] {
  const rows: boolean[][] = [];
  for (const line of text.split('\n')) {
    const chars = [...line];
    rows.push(chars.map((c) => c === ' ' || c === '▄'));
    rows.push(chars.map((c) => c === ' ' || c === '▀'));
  }
  return rows;
}

describe('qrCode', () => {
  it('draws the encoded address with a two-module quiet zone', () => {
    const url = 'http://192.168.1.20:1234';
    const { data, size } = encode(url, { border: 2, ecc: 'L' });
    const drawn = modules(qrCode(url)).slice(0, size);
    expect(drawn).toEqual(data);
    // The quiet zone is light.
    expect(drawn[0].every((dark) => !dark)).toBe(true);
    expect(drawn[2][2]).toBe(true);
  });

  it('paints it white on black for a terminal of any colour', () => {
    const url = 'http://192.168.1.20:1234';
    const lines = qrCode(url, { colour: true }).split('\n');
    expect(lines.every((line) => line.startsWith('\x1b[97;40m'))).toBe(true);
    expect(lines.every((line) => line.endsWith('\x1b[0m'))).toBe(true);
    const plain = lines
      .join('\n')
      .replaceAll('\x1b[97;40m', '')
      .replaceAll('\x1b[0m', '');
    expect(plain).toBe(qrCode(url));
  });
});
