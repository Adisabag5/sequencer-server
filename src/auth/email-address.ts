/**
 * Compares two email addresses.
 *
 * Case-insensitively on the domain and, in practice, on the local part too:
 * every provider worth naming treats them that way, and the alternative here is
 * refusing a confirmation link because it arrived for `Adi@Example.com`. MySQL's
 * default collation agrees, so a comparison made in SQL and one made here give
 * the same answer.
 *
 * Its own file because two different decisions turn on it — redeeming a
 * verification token, and linking an external identity by address — and a copy
 * in each is a copy that can drift.
 */
export function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}
