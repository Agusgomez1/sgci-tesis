// Count Unicode code points like PostgreSQL char_length, including astral characters.
export function validObservations(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 1000) return false;
  const chars = [...value];
  return chars.length <= 500 && chars.every(char => {
    const code = char.codePointAt(0)!;
    return code >= 32 && !(code >= 127 && code <= 159) && !(code >= 0xd800 && code <= 0xdfff);
  });
}
