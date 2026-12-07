import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadDotEnvOnce, resetDotEnvForTests } from './load-dotenv';

/**
 * This exists because a dynamic module's `register()` runs before @nestjs/config
 * does, so anything decided there sees only what the shell exported. Credentials
 * put in `.env` the normal way were invisible, and the symptom was silence: the
 * routes simply were not registered.
 */
describe('loadDotEnvOnce', () => {
  const ORIGINAL = { ...process.env };

  let dir: string;

  const envFile = (contents: string): string => {
    const path = join(dir, '.env');
    writeFileSync(path, contents);
    return path;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dotenv-'));
    resetDotEnvForTests();
  });

  afterEach(() => {
    process.env = { ...ORIGINAL };
    resetDotEnvForTests();
  });

  it('puts the file s values into process.env', () => {
    delete process.env.GOOGLE_CLIENT_ID;

    loadDotEnvOnce(envFile('GOOGLE_CLIENT_ID=from-the-file\n'));

    expect(process.env.GOOGLE_CLIENT_ID).toBe('from-the-file');
  });

  it('leaves a variable the environment already set alone', () => {
    // Matching @nestjs/config, which does the same. If the two disagreed, the
    // registration decision and `validateEnv` could see different values.
    process.env.GOOGLE_CLIENT_ID = 'from-the-shell';

    loadDotEnvOnce(envFile('GOOGLE_CLIENT_ID=from-the-file\n'));

    expect(process.env.GOOGLE_CLIENT_ID).toBe('from-the-shell');
  });

  it('is quiet about a missing file', () => {
    // Production sets real environment variables and ships no .env, so this is
    // the normal case there, not an error.
    expect(() => loadDotEnvOnce(join(dir, 'nothing-here'))).not.toThrow();
  });

  it('reads the file once, however many modules ask', () => {
    const path = envFile('GOOGLE_CLIENT_ID=first\n');
    loadDotEnvOnce(path);

    writeFileSync(path, 'GOOGLE_CLIENT_SECRET=second\n');
    loadDotEnvOnce(path);

    expect(process.env.GOOGLE_CLIENT_SECRET).toBeUndefined();
  });
});
