/** Text taken from data (column, sheet or category names) and put into a markup field: escape the characters the markup reads, so it is drawn as typed. */
export function escapeMarkup(s: string): string {
  return s.replace(/[\\^_{}]/g, (c) => "\\" + c);
}
