import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * package.json describes a release to npm and server.json describes it to
 * the MCP Registry. Both are edited by hand, so check that they agree.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const readText = (name: string): string => readFileSync(path.join(root, name), 'utf-8');
const readJson = (name: string): any => JSON.parse(readText(name));

describe('Package metadata', () => {
  const pkg = readJson('package.json');
  const lock = readJson('package-lock.json');
  const server = readJson('server.json');

  it('installs one command, named like the package', () => {
    expect(Object.keys(pkg.bin)).toEqual([pkg.name]);
  });

  it('has the same name and version in package-lock.json', () => {
    expect(lock.name).toBe(pkg.name);
    expect(lock.version).toBe(pkg.version);
    expect(lock.packages[''].name).toBe(pkg.name);
    expect(lock.packages[''].version).toBe(pkg.version);
  });

  it('points every link at one GitHub repository', () => {
    const repository = /github\.com\/([^/]+\/[^/.#]+)/.exec(pkg.repository.url)?.[1];

    expect(repository).toBeDefined();
    expect(pkg.homepage).toBe(`https://github.com/${repository}#readme`);
    expect(pkg.bugs.url).toBe(`https://github.com/${repository}/issues`);
    expect(server.repository).toEqual({ url: `https://github.com/${repository}`, source: 'github' });
  });

  // The MCP Registry checks that the published npm package carries the
  // server's registry name, which has to start with the GitHub owner.
  it('names the MCP Registry entry after the GitHub owner', () => {
    const owner = /github\.com\/([^/]+)\//.exec(pkg.repository.url)?.[1];

    expect(pkg.mcpName).toBe(`io.github.${owner}/${pkg.name}`);
    expect(server.name).toBe(pkg.mcpName);
  });

  it('describes the same release in server.json', () => {
    expect(server.version).toBe(pkg.version);
    expect(server.packages).toHaveLength(1);
    expect(server.packages[0]).toMatchObject({
      registryType: 'npm',
      identifier: pkg.name,
      version: pkg.version,
      transport: { type: 'stdio' },
    });
  });

  it('keeps the registry description short', () => {
    expect(server.description.length).toBeGreaterThan(0);
    expect(server.description.length).toBeLessThanOrEqual(100);
  });

  it('lists only environment variables the server reads', () => {
    const source = readText('src/utils/config.ts');
    const variables: Array<{ name: string }> = server.packages[0].environmentVariables;

    expect(variables.map(variable => variable.name)).toContain('OBSIDIAN_VAULT_PATH');
    for (const variable of variables) {
      expect(source).toContain(`env.${variable.name}`);
    }
  });

  it('has a changelog section for the version', () => {
    expect(readText('CHANGELOG.md')).toMatch(new RegExp(`^## \\[${pkg.version.replace(/\./g, '\\.')}\\] - \\d{4}-\\d{2}-\\d{2}$`, 'm'));
  });
});
