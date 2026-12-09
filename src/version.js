// -----------------------------------------------------------------------------
// The User-Agent of this integration: its own name and version (read from
// package.json by index.js, never written here), and where it comes from.
// -----------------------------------------------------------------------------

export const REPOSITORY = 'https://github.com/LM1LC3N7/gladys-ngenic';

export const userAgentOf = (version) => `gladys-ngenic/${version} (+${REPOSITORY})`;
