import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { jest } from '@jest/globals';
import { defaultConfigPaths, expandPath, getExampleConfig, loadConfig, saveConfig, validateConfig } from '../config.js';

describe('Config Utils', () => {
  describe('getExampleConfig', () => {
    it('should return valid example configuration', () => {
      const config = getExampleConfig();
      
      expect(config).toHaveProperty('vaults');
      expect(config).toHaveProperty('server');
      expect(Array.isArray(config.vaults)).toBe(true);
      expect(config.vaults.length).toBeGreaterThan(0);
    });

    it('should have valid vault configurations', () => {
      const config = getExampleConfig();
      
      config.vaults.forEach(vault => {
        expect(vault).toHaveProperty('name');
        expect(vault).toHaveProperty('type');
        expect(['local', 'remote']).toContain(vault.type);
        
        if (vault.type === 'local') {
          expect(vault).toHaveProperty('path');
        } else if (vault.type === 'remote') {
          expect(vault).toHaveProperty('url');
        }
      });
    });

    it('should have server configuration', () => {
      const config = getExampleConfig();
      
      expect(config.server).toHaveProperty('name');
      expect(config.server).toHaveProperty('version');
      expect(typeof config.server?.name).toBe('string');
      expect(typeof config.server?.version).toBe('string');
    });

    it('should have Obsidian API configuration', () => {
      const config = getExampleConfig();
      
      if (config.obsidianApi) {
        expect(config.obsidianApi).toHaveProperty('restApiUrl');
        expect(config.obsidianApi).toHaveProperty('apiKey');
      }
    });
  });

  describe('validateConfig', () => {
    it('accepts the example configuration', () => {
      const config = validateConfig(getExampleConfig(), '/base');

      expect(config.vaults).toHaveLength(2);
      expect(config.vaults[0].path).toBe(path.resolve('/path/to/obsidian/vault'));
    });

    it('keeps the documented optional sections and drops unknown keys', () => {
      const config = validateConfig(
        {
          vaults: [{ name: 'v', type: 'local', path: '/v', description: 'free text', readOnly: true, periodicNotes: { daily: { folder: 'D' } } }],
          periodicNotes: { daily: { folder: 'Journal', format: 'YYYY-MM-DD', template: 'Templates/daily.md' } },
          templates: { folder: 'Meta/Templates' },
          obsidianApi: { restApiUrl: 'http://127.0.0.1:27123', apiKey: 'k', description: 'note' },
        },
        '/base'
      );

      expect(config.vaults[0]).toEqual({
        name: 'v',
        type: 'local',
        path: path.resolve('/v'),
        readOnly: true,
        periodicNotes: { daily: { folder: 'D' } },
      });
      expect(config.periodicNotes?.daily).toEqual({ folder: 'Journal', format: 'YYYY-MM-DD', template: 'Templates/daily.md' });
      expect(config.templates).toEqual({ folder: 'Meta/Templates' });
      expect(config.obsidianApi).toEqual({ restApiUrl: 'http://127.0.0.1:27123', apiKey: 'k' });
      expect(config.server).toEqual({ name: 'mcp-server-obsidian' });
    });

    it.each([
      [null, /Invalid configuration format/],
      ['text', /Invalid configuration format/],
      [[], /Invalid configuration format/],
      [{}, /Configuration must have a "vaults" array/],
      [{ vaults: 'nope' }, /Configuration must have a "vaults" array/],
      [{ vaults: [{ type: 'local', path: '/v' }] }, /vaults\[0\]\.name: Each vault must have a "name"/],
      [{ vaults: [{ name: 'v', type: 'cloud' }] }, /vaults\[0\]\.type: Vault "type" must be "local" or "remote"/],
      [{ vaults: [{ name: 'v', type: 'local' }] }, /vaults\[0\]\.path: Local vaults must have a "path"/],
      [{ vaults: [{ name: 'v', type: 'remote' }] }, /vaults\[0\]\.url: Remote vaults must have a "url"/],
      [{ vaults: [{ name: 'v', type: 'remote', url: 'ftp://x' }] }, /must start with http/],
      [{ vaults: [{ name: 'v', type: 'local', path: '/v', readOnly: 'yes' }] }, /vaults\[0\]\.readOnly/],
      [
        { vaults: [{ name: 'same', type: 'local', path: '/a' }, { name: 'same', type: 'local', path: '/b' }] },
        /vaults\[1\]\.name: Vault name "same" is used more than once/,
      ],
    ])('rejects %j', (config, message) => {
      expect(() => validateConfig(config, '/base')).toThrow(message);
    });
  });

  describe('expandPath', () => {
    it('expands ~ and resolves relative paths against the base folder', () => {
      expect(expandPath('~', '/base', '/home/ada')).toBe(path.resolve('/home/ada'));
      expect(expandPath('~/Documents/Vault', '/base', '/home/ada')).toBe(path.resolve('/home/ada/Documents/Vault'));
      expect(expandPath('vaults/work', '/base', '/home/ada')).toBe(path.resolve('/base/vaults/work'));
      expect(expandPath('/absolute/vault', '/base', '/home/ada')).toBe(path.resolve('/absolute/vault'));
      // Only a leading ~ on its own means "home".
      expect(expandPath('~notes', '/base', '/home/ada')).toBe(path.resolve('/base/~notes'));
    });
  });

  describe('defaultConfigPaths', () => {
    it('looks in the working directory, next to the server, then in the home directory', () => {
      expect(defaultConfigPaths({ cwd: '/work', home: '/home/ada', packageRoot: '/opt/server' })).toEqual([
        path.resolve('/work/obsidian-mcp.json'),
        path.resolve('/opt/server/obsidian-mcp.json'),
        path.resolve('/home/ada/.obsidian-mcp.json'),
      ]);
    });

    it('lists each place once', () => {
      expect(defaultConfigPaths({ cwd: '/same', home: '/home/ada', packageRoot: '/same' })).toHaveLength(2);
    });
  });

  describe('loadConfig', () => {
    let dir: string;
    let warn: ReturnType<typeof jest.spyOn>;

    const options = (overrides: Record<string, unknown> = {}) => ({
      env: {},
      cwd: path.join(dir, 'cwd'),
      home: path.join(dir, 'home'),
      packageRoot: path.join(dir, 'server'),
      ...overrides,
    });

    const writeConfig = async (relativePath: string, config: unknown) => {
      const file = path.join(dir, relativePath);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, typeof config === 'string' ? config : JSON.stringify(config));
      return file;
    };

    const local = (name: string, vaultPath = '/vaults/' + name) => ({ vaults: [{ name, type: 'local', path: vaultPath }] });

    beforeEach(async () => {
      dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-mcp-config-')));
      warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    afterEach(async () => {
      warn.mockRestore();
      await fs.rm(dir, { recursive: true, force: true });
    });

    it('loads the file it is given', async () => {
      const file = await writeConfig('custom/my-config.json', local('explicit'));

      const config = await loadConfig(file, options());

      expect(config.vaults.map(vault => vault.name)).toEqual(['explicit']);
    });

    it('loads the file named by OBSIDIAN_MCP_CONFIG', async () => {
      const file = await writeConfig('env-config.json', local('from-env-file'));

      const config = await loadConfig(undefined, options({ env: { OBSIDIAN_MCP_CONFIG: file } }));

      expect(config.vaults[0].name).toBe('from-env-file');
    });

    it('fails loudly when a named file is missing or broken', async () => {
      const broken = await writeConfig('broken.json', '{ "vaults": [');
      const invalid = await writeConfig('invalid.json', { vaults: [{ name: 'v', type: 'local' }] });

      await expect(loadConfig(path.join(dir, 'missing.json'), options())).rejects.toThrow(/Failed to load config from .*missing\.json: file not found/);
      await expect(loadConfig(broken, options())).rejects.toThrow(/broken\.json: not valid JSON/);
      await expect(loadConfig(invalid, options())).rejects.toThrow(/invalid\.json: Invalid configuration: vaults\[0\]\.path/);
    });

    it('finds obsidian-mcp.json in the working directory first', async () => {
      await writeConfig('cwd/obsidian-mcp.json', local('from-cwd'));
      await writeConfig('server/obsidian-mcp.json', local('from-server'));
      await writeConfig('home/.obsidian-mcp.json', local('from-home'));

      expect((await loadConfig(undefined, options())).vaults[0].name).toBe('from-cwd');
    });

    it('finds a config next to the server, whatever the working directory', async () => {
      // MCP clients start servers from a directory of their own choosing.
      await writeConfig('server/obsidian-mcp.json', local('from-server'));
      await writeConfig('home/.obsidian-mcp.json', local('from-home'));

      expect((await loadConfig(undefined, options())).vaults[0].name).toBe('from-server');
    });

    it('falls back to the home directory', async () => {
      await writeConfig('home/.obsidian-mcp.json', local('from-home'));

      expect((await loadConfig(undefined, options())).vaults[0].name).toBe('from-home');
    });

    it('does not skip a broken config file in favour of a later one', async () => {
      await writeConfig('cwd/obsidian-mcp.json', '{ oops');
      await writeConfig('home/.obsidian-mcp.json', local('from-home'));

      await expect(loadConfig(undefined, options())).rejects.toThrow(/cwd.*obsidian-mcp\.json: not valid JSON/);
    });

    it('resolves vault paths relative to the config file and expands ~', async () => {
      await writeConfig('cwd/obsidian-mcp.json', {
        vaults: [
          { name: 'relative', type: 'local', path: 'vaults/notes' },
          { name: 'home', type: 'local', path: '~/Documents/Vault' },
        ],
      });

      const config = await loadConfig(undefined, options());

      expect(config.vaults[0].path).toBe(path.join(dir, 'cwd', 'vaults', 'notes'));
      expect(config.vaults[1].path).toBe(path.join(dir, 'home', 'Documents', 'Vault'));
    });

    it('builds a configuration from environment variables', async () => {
      const config = await loadConfig(
        undefined,
        options({
          env: {
            OBSIDIAN_VAULT_PATH: '~/Vault',
            OBSIDIAN_VAULT_NAME: 'mine',
            OBSIDIAN_REMOTE_URL: 'https://sync.example.com/api',
            OBSIDIAN_REMOTE_API_KEY: 'key',
            OBSIDIAN_SYNC_INTERVAL: '60000',
            OBSIDIAN_API_URL: 'http://127.0.0.1:27123',
            OBSIDIAN_API_KEY: 'plugin-key',
            OBSIDIAN_READ_ONLY: 'true',
          },
        })
      );

      expect(config.vaults).toEqual([
        { name: 'mine', type: 'local', path: path.join(dir, 'home', 'Vault'), readOnly: true },
        { name: 'remote', type: 'remote', url: 'https://sync.example.com/api', apiKey: 'key', syncInterval: 60000, readOnly: true },
      ]);
      expect(config.obsidianApi).toEqual({ restApiUrl: 'http://127.0.0.1:27123', apiKey: 'plugin-key', vaultName: 'mine' });
    });

    it('uses default names and ignores a sync interval that is not a number', async () => {
      const config = await loadConfig(
        undefined,
        options({ env: { OBSIDIAN_VAULT_PATH: '/v', OBSIDIAN_REMOTE_URL: 'http://localhost:9', OBSIDIAN_SYNC_INTERVAL: 'soon' } })
      );

      expect(config.vaults.map(vault => vault.name)).toEqual(['default', 'remote']);
      expect(config.vaults[1].syncInterval).toBeUndefined();
      expect(config.vaults[0].readOnly).toBeUndefined();
    });

    it('prefers a config file over environment variables', async () => {
      await writeConfig('cwd/obsidian-mcp.json', local('from-file'));

      const config = await loadConfig(undefined, options({ env: { OBSIDIAN_VAULT_PATH: '/v', OBSIDIAN_VAULT_NAME: 'from-env' } }));

      expect(config.vaults[0].name).toBe('from-file');
    });

    it('starts with no vaults and a warning when nothing is configured', async () => {
      const config = await loadConfig(undefined, options());

      expect(config.vaults).toEqual([]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('No configuration found'));
    });

    it('hands out a fresh default each time', async () => {
      const first = await loadConfig(undefined, options());
      first.vaults.push({ name: 'leak', type: 'local', path: '/x' });

      expect((await loadConfig(undefined, options())).vaults).toEqual([]);
    });
  });

  describe('saveConfig', () => {
    it('writes a file that loads back', async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-mcp-save-'));
      const file = path.join(dir, 'saved.json');

      await saveConfig({ vaults: [{ name: 'v', type: 'local', path: '/v' }] }, file);
      const config = await loadConfig(file, { env: {} });

      expect(config.vaults[0].name).toBe('v');
      await fs.rm(dir, { recursive: true, force: true });
    });
  });

});
