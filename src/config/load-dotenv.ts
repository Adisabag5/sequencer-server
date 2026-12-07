import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

/**
 * Loads `.env` into `process.env`, once, for the few decisions that are made
 * **before** there is a ConfigService to ask.
 *
 * Nest builds its module graph from the metadata on the module classes, which
 * means a `static register()` on a dynamic module runs before any module —
 * `ConfigModule` included — has been instantiated. So a module that decides
 * whether to register itself by reading `process.env` sees only what the shell
 * exported: credentials supplied the normal way, in `.env`, were invisible to
 * it. The symptom is the worst kind — `validateEnv` passes, the boot log says
 * nothing, and the routes are simply absent.
 *
 * It parses with Node's own `util.parseEnv` (the reader behind `--env-file`),
 * so this adds no dependency, but it assigns the values itself rather than
 * calling `process.loadEnvFile`. Two reasons, and both matter:
 *
 * - **An existing variable wins.** That is what `@nestjs/config` does, and the
 *   two must agree or the registration decision and the validation could be
 *   made from different values. It is also what makes a real environment
 *   variable, a CI secret or a `docker compose` setting authoritative over a
 *   stray file.
 * - **`process.loadEnvFile` writes to the native environment**, which Jest's
 *   per-test copy of `process.env` never sees. Code whose behaviour cannot be
 *   observed in a test is code that quietly stops working.
 *
 * A missing `.env` is not an error. Production sets real environment variables
 * and ships no such file.
 */
let loaded = false;

export function loadDotEnvOnce(path = '.env'): void {
  if (loaded) return;
  loaded = true;

  let contents: string;

  try {
    contents = readFileSync(path, 'utf8');
  } catch {
    // No file, or no permission to read it. Either way there is nothing to
    // add, and whatever is already in process.env stands.
    return;
  }

  for (const [key, value] of Object.entries(parseEnv(contents))) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

/** For tests, which need to re-read after changing the file or the env. */
export function resetDotEnvForTests(): void {
  loaded = false;
}
