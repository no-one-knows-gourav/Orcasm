import { readFileSync } from 'node:fs';

// Read from package.json so the version is only ever written in one place.
// The path is relative to the compiled file, dist/version.js.
const packageJsonUrl = new URL('../package.json', import.meta.url);
const packageJson = JSON.parse(readFileSync(packageJsonUrl, 'utf8')) as {
  version: string;
};

/** The installed version of orcasm. */
export const VERSION: string = packageJson.version;
