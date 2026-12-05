# Testing Guide

## Running Tests

### Install Dependencies
```bash
npm install
```

### Run All Tests
```bash
npm test
```

### Watch Mode (for development)
```bash
npm run test:watch
```

### Generate Coverage Report
```bash
npm run test:coverage
```

### Everything at once
```bash
npm run check
```
Runs the linter, the type-checker, the tests with coverage and a build. This is what CI and the release script run.

## Test Structure

Tests live in a `__tests__` folder next to the code they cover:

```
src/
├── __tests__/
│   ├── helpers.ts                 # temp vaults, mock HTTP server, time zones
│   ├── package.test.ts            # package.json, lockfile and server.json agree
│   └── server.test.ts             # end-to-end through a real MCP client
├── api/__tests__/
│   └── ObsidianAPI.test.ts
├── connectors/__tests__/
│   ├── LocalConnector.test.ts
│   └── RemoteConnector.test.ts
├── services/__tests__/
│   ├── CanvasService.test.ts
│   ├── DataviewService.test.ts
│   ├── KnowledgeGraph.test.ts
│   ├── PeriodicNotesService.test.ts
│   ├── TemplateService.test.ts
│   └── vault-traversal.test.ts
└── utils/__tests__/
    ├── config.test.ts
    ├── date.test.ts
    ├── errors.test.ts
    ├── frontmatter.test.ts
    ├── fs.test.ts
    ├── http.test.ts
    ├── links.test.ts
    ├── markdown.test.ts
    └── paths.test.ts
```

## What's Tested

### ✅ Utils Tests
- **markdown.ts**: Link extraction, tag extraction, note parsing, serialization, word counting
- **frontmatter.ts**: YAML parsing and writing, merging without disturbing untouched keys, hostile input
- **paths.ts**: Vault boundary checks, including symbolic links
- **date.ts**: Local calendar dates across time zones, ISO weeks, format tokens
- **links.ts**: Link resolution and backlinks
- **fs.ts**: Vault walking, file locks
- **http.ts**: The HTTP client, against a local server
- **config.ts**: Configuration loading, lookup order and validation

### ✅ Connector Tests
- **LocalConnector.ts**: Against real files in a temp directory: reading, writing, the vault boundary, changes made by other programs, read-only mode
- **RemoteConnector.ts**: Against a local HTTP server implementing the documented contract

### ✅ Service Tests
- **KnowledgeGraph.ts**: Graph building, path finding, related notes, analysis, tag/folder queries
- **CanvasService.ts**: Canvas editing, concurrent edits, validation
- **DataviewService.ts**: Filters, sorting, grouping, inline fields, dates across time zones
- **TemplateService.ts**: Variables, date formats, frontmatter merging
- **PeriodicNotesService.ts**: Naming, settings, date ranges, time zones
- **vault-traversal.test.ts**: Regression tests for the path traversal reports (issues #3 and #5)

### ✅ API and Server Tests
- **ObsidianAPI.ts**: Against a local HTTP server standing in for the Local REST API plugin
- **server.ts**: Every tool and the note resources, called by an MCP client over an in-memory transport

Tests use real files and real HTTP on `127.0.0.1` rather than mocks, so they exercise the same code paths as production.

### Time zones

Date handling is tested in several time zones, because a test that passes in UTC (where CI runs) says nothing about a day boundary in Chicago or Tokyo. Wrap the test in `withTimeZone` from `src/__tests__/helpers.ts`:

```typescript
await withTimeZone('America/Chicago', () => {
  expect(formatDate(parseLocalDate('2025-10-16'), 'YYYY-MM-DD')).toBe('2025-10-16');
});
```

Do not assign `process.env.TZ` in a test. Jest gives each test file a copy of `process.env`, so the assignment succeeds and changes nothing. `withTimeZone` goes through the test environment in `jest.environment.js`, which changes the real variable, and fails the test if the zone did not change.

## Coverage Goals

- **Branches**: 70%
- **Functions**: 70%
- **Lines**: 70%
- **Statements**: 70%

## CI/CD

Tests run automatically on:
- Push to `main`, `master`, or `develop` branches
- Pull requests to these branches

GitHub Actions tests on Node.js versions:
- 22.13.0 (the oldest supported version)
- 22.x
- 24.x
- 26.x

plus one run on macOS.

## Writing New Tests

### Example Test File
```typescript
import { jest } from '@jest/globals'; // only needed for jest.fn(), jest.spyOn(), ...
import { MyService } from '../MyService.js';

describe('MyService', () => {
  let service: MyService;

  beforeEach(() => {
    service = new MyService();
  });

  describe('myMethod', () => {
    it('should do something', () => {
      const result = service.myMethod('input');
      expect(result).toBe('expected');
    });

    it('should handle edge cases', () => {
      expect(() => service.myMethod('')).toThrow();
    });
  });
});
```

### Best Practices
1. **Arrange-Act-Assert** pattern
2. Test both success and error cases
3. Use descriptive test names
4. Keep tests isolated and independent
5. Prefer a temp vault (`createTempVault`) and the local mock server (`startMockServer`) from `src/__tests__/helpers.ts` over mocks
6. Test edge cases and boundary conditions
7. For a bug fix, write the test so that it fails on the old code

## Debugging Tests

### Run Specific Test File
```bash
npm test -- markdown.test.ts
```

### Run Tests Matching Pattern
```bash
npm test -- --testNamePattern="extractInternalLinks"
```

### Debug with VS Code
Add to `.vscode/launch.json`:
```json
{
  "type": "node",
  "request": "launch",
  "name": "Jest Current File",
  "runtimeArgs": ["--experimental-vm-modules"],
  "program": "${workspaceFolder}/node_modules/jest/bin/jest.js",
  "args": [
    "${fileBasenameNoExtension}",
    "--config",
    "jest.config.js"
  ],
  "console": "integratedTerminal",
  "internalConsoleOptions": "neverOpen"
}
```

## Troubleshooting

### ESM Module Issues
The project is ESM and Jest runs it as ESM (`node --experimental-vm-modules`, set up in the `test` script). If you see errors about ESM modules:
- Run tests through `npm test`, not `npx jest`
- Use `.js` extensions in imports
- Import `jest` from `@jest/globals` when you need it; it is not a global in ESM mode
- `jest.mock()` does not hoist in ESM mode; use real collaborators or `jest.unstable_mockModule`

### Type Errors
```bash
# Rebuild TypeScript
npm run build
```

### Stale Test Cache
```bash
# Clear Jest cache
npm test -- --clearCache
```

## Test Dependencies

- **jest**: Test framework
- **jest-environment-node**: Base of the test environment in `jest.environment.js`
- **ts-jest**: TypeScript support for Jest
- **@types/jest**, **@jest/globals**: TypeScript types for Jest

## Continuous Integration

See `.github/workflows/test.yml` for CI configuration.

### Badges
```markdown
![Tests](https://github.com/bazylhorsey/mcp-server-obsidian/actions/workflows/test.yml/badge.svg)
```

Coverage is uploaded to Codecov when a `CODECOV_TOKEN` secret is set on the repository.
