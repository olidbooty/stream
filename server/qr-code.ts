import { renderUnicodeCompact } from 'uqr';

// Step 5.2: a QR code of the server's LAN address, printed in the terminal at
// startup, so a phone's camera opens the page without typing the address.
// Two rows of modules per line of text, with light modules drawn as blocks
// and the border as the quiet zone scanners need. Colour paints the blocks
// white on black, so the code reads the right way round on a light terminal
// too; without it (logs, Docker) it is only right way round on a dark one.
export function qrCode(text: string, { colour = false } = {}): string {
  const code = renderUnicodeCompact(text, { border: 2, ecc: 'L' });
  if (!colour) return code;
  return code
    .split('\n')
    .map((line) => `\x1b[97;40m${line}\x1b[0m`)
    .join('\n');
}
