/** Argument shell POSIX entre apostrophes : rien n'y est interprété, une apostrophe devient '\''. */
export function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}
