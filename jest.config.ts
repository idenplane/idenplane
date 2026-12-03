/** @type {import('jest').Config} */
module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: 'src',
  testRegex: '.*\\.spec\\.ts$',
  transform: {
    // Override the project tsconfig's "module": "nodenext" to plain
    // "commonjs" for this transform only. Under nodenext, TypeScript
    // preserves a literal `await import(...)` expression verbatim (correct
    // for real Node, which supports dynamic import from CJS natively) — but
    // Jest's default CJS test environment can't execute that syntax without
    // --experimental-vm-modules. Plain "commonjs" makes TypeScript downlevel
    // it to a require()-based Promise instead, which Jest runs fine. This
    // only affects how ts-jest compiles for tests; the real build
    // (nest build / tsconfig.build.json) is untouched.
    '^.+\\.(t|j)s$': ['ts-jest', { tsconfig: { module: 'commonjs' } }],
  },
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  collectCoverageFrom: ['**/*.(t|j)s'],
  coverageDirectory: '../coverage',
  // CI runs `npm test -- --coverage`, which fails below these floors, so
  // coverage can only go up. Set just under what the suite reached
  // (Nov 2026: statements 77.2, branches 69.1, functions 71.9, lines 77.6,
  // counted without the folders below). Raise them when coverage rises;
  // never lower them to get a change through.
  coverageThreshold: {
    global: { statements: 76, branches: 68, functions: 71, lines: 77 },
    // Folders that were badly covered (18-37% of lines) and now have
    // thorough specs: they keep their own, higher floor.
    './src/continuous-verification/': {
      statements: 90,
      branches: 85,
      functions: 90,
      lines: 90,
    },
    './src/registration/': {
      statements: 90,
      branches: 85,
      functions: 90,
      lines: 90,
    },
    './src/step-up/': { statements: 90, branches: 85, functions: 90, lines: 90 },
  },
  testEnvironment: 'node',
  // ESM-only dependencies (NestJS 12, jose, sanitize-html's htmlparser2 tree)
  // are loaded natively through Node's require(esm), which Jest supports on
  // Node 24.9+ when run with --experimental-vm-modules — the `test*` npm
  // scripts pass that flag. So nothing under node_modules is transformed
  // any more. Don't reintroduce per-package transform exceptions: a
  // dependency ts-jest rewrites to CommonJS while its package.json still
  // says "type": "module" fails with "exports is not defined".
  transformIgnorePatterns: ['/node_modules/'],
  // A worker's heap grows with every test file it runs (module registries
  // under --experimental-vm-modules are not released): from 0.6 GB to over
  // 2.2 GB across the suite with two workers. On the 7 GB macOS runner of
  // the dev-setup job, next to the backend and the console it has started,
  // that ended in swapping: test files took nine times longer at the end of
  // the run than at the start, and a different test hit the 30 s limit each
  // time. A worker whose heap passes 1 GB after a test file is replaced.
  workerIdleMemoryLimit: '1GB',
};
