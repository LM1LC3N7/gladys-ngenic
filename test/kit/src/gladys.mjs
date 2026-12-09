// The fake Gladys is the SDK's (createFakeGladys in
// @gladysassistant/integration-sdk/testing): it is enough, the kit only
// finds it from a throwaway script and gives a logger that keeps its lines.

import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The SDK testing module as installed in `repo` (createFakeGladys, ...). */
export const sdkTesting = (repo) =>
  import(pathToFileURL(join(repo, 'node_modules/@gladysassistant/integration-sdk/esm/testing.mjs')).href);

/** A logger keeping `lines` ('warn message ...'). */
export function memoryLogger() {
  const lines = [];
  const log = (level) => (...args) => lines.push(`${level} ${args.map((a) => a?.message ?? String(a)).join(' ')}`);
  return { lines, debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') };
}
