/**
 * Shared helpers for tests that need real files.
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

export interface TempVault {
  /** Folder that contains the vault and anything "outside" it. */
  base: string;
  /** The vault folder itself. */
  vault: string;
  write(relativePath: string, content: string): Promise<string>;
  read(relativePath: string): Promise<string>;
  exists(relativePath: string): Promise<boolean>;
  cleanup(): Promise<void>;
}

/**
 * Create a vault in a fresh temp directory, optionally with files in it.
 */
export async function createTempVault(files: Record<string, string> = {}): Promise<TempVault> {
  // realpath: on macOS the temp dir is itself reached through a symlink.
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-mcp-test-')));
  const vault = path.join(base, 'vault');
  await fs.mkdir(vault, { recursive: true });

  const temp: TempVault = {
    base,
    vault,
    async write(relativePath, content) {
      const fullPath = path.join(vault, ...relativePath.split('/'));
      await fs.mkdir(path.dirname(fullPath), { recursive: true });
      await fs.writeFile(fullPath, content, 'utf-8');
      return fullPath;
    },
    read(relativePath) {
      return fs.readFile(path.join(vault, ...relativePath.split('/')), 'utf-8');
    },
    async exists(relativePath) {
      try {
        await fs.lstat(path.join(vault, ...relativePath.split('/')));
        return true;
      } catch {
        return false;
      }
    },
    cleanup() {
      return fs.rm(base, { recursive: true, force: true });
    },
  };

  for (const [relativePath, content] of Object.entries(files)) {
    await temp.write(relativePath, content);
  }

  return temp;
}

declare global {
  /** Set by jest.environment.js; changes the real `TZ` environment variable. */
  var __setProcessTimeZone: ((timeZone: string | undefined) => void) | undefined;
}

function currentTimeZone(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * Wall-clock time of an instant in `timeZone` (the process's own zone when
 * omitted), as `YYYY-MM-DDTHH:mm`.
 */
function wallClock(instant: number, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(instant));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(entry => entry.type === type)?.value ?? '';

  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`;
}

/**
 * True when local time in this process is the wall-clock time of `timeZone`.
 * Compared by what the clock shows in winter and in summer rather than by
 * name, because a zone can be reported under an alias (Asia/Kolkata as
 * Asia/Calcutta).
 */
function localTimeIs(timeZone: string): boolean {
  const two = (value: number) => String(value).padStart(2, '0');

  return [Date.UTC(2025, 0, 15, 12), Date.UTC(2025, 6, 15, 12)].every(instant => {
    const date = new Date(instant);
    const fromDate =
      `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}` +
      `T${two(date.getHours())}:${two(date.getMinutes())}`;
    const expected = wallClock(instant, timeZone);

    return fromDate === expected && wallClock(instant) === expected;
  });
}

/**
 * Run `callback` with the process time zone set to `timeZone` (an IANA name
 * such as `America/Chicago`), and put the previous zone back afterwards.
 *
 * `process.env` inside a test is a copy, so assigning `process.env.TZ` here
 * would silently do nothing. The change goes through the hook that
 * jest.environment.js installs, and is checked before the callback runs.
 */
export async function withTimeZone<T>(timeZone: string, callback: () => T | Promise<T>): Promise<T> {
  const setTimeZone = globalThis.__setProcessTimeZone;
  if (!setTimeZone) {
    throw new Error('withTimeZone() needs the test environment in jest.environment.js');
  }

  const previousVariable = process.env.TZ;
  const previousZone = currentTimeZone();

  setTimeZone(timeZone);
  try {
    if (!localTimeIs(timeZone)) {
      throw new Error(`Could not switch the time zone to ${timeZone} (still ${currentTimeZone()})`);
    }
    return await callback();
  } finally {
    setTimeZone(previousVariable);
    if (currentTimeZone() !== previousZone) {
      // Without the variable the zone comes from the system; name it instead.
      setTimeZone(previousZone);
    }
  }
}

/**
 * Pause long enough for a rewritten file to get a new modification time.
 */
export function tick(ms = 20): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export interface RecordedRequest {
  method: string;
  /** Path and query exactly as sent, still percent-encoded. */
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export interface MockResponse {
  status?: number;
  headers?: Record<string, string>;
  /** Objects are sent as JSON, strings as they are. */
  body?: unknown;
  /** Delay before answering, in milliseconds. */
  delayMs?: number;
}

export interface MockServer {
  url: string;
  requests: RecordedRequest[];
  close(): Promise<void>;
}

/**
 * Start an HTTP server on a free local port that answers with whatever
 * `handler` returns and records every request it receives.
 */
export async function startMockServer(
  handler: (request: RecordedRequest) => MockResponse | Promise<MockResponse>
): Promise<MockServer> {
  const http = await import('node:http');
  const requests: RecordedRequest[] = [];

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const recorded: RecordedRequest = {
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf-8'),
      };
      requests.push(recorded);

      void Promise.resolve(handler(recorded)).then(response => {
        const send = () => {
          const isText = typeof response.body === 'string';
          const payload = response.body === undefined ? '' : isText ? (response.body as string) : JSON.stringify(response.body);
          res.writeHead(response.status ?? 200, {
            'Content-Type': isText ? 'text/markdown' : 'application/json',
            ...response.headers,
          });
          res.end(payload);
        };
        if (response.delayMs) {
          setTimeout(send, response.delayMs);
        } else {
          send();
        }
      });
    });
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Mock server has no port');
  }

  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise<void>(resolve => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
