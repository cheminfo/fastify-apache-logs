/**
 * Escapes what a client sent as Apache does, so it cannot forge a field or a line.
 * @param value - The value, if any.
 * @returns The escaped value, `-` when there is none.
 */
export function escapeField(value: string | undefined): string {
  if (!value) return '-';
  return value
    .replaceAll(/["\\]/g, String.raw`\$&`)
    .replaceAll('\n', String.raw`\n`)
    .replaceAll(/[^ -~]/gu, (character) => {
      let bytes = '';
      for (const byte of Buffer.from(character)) {
        bytes += String.raw`\x${byte.toString(16).padStart(2, '0')}`;
      }
      return bytes;
    });
}
