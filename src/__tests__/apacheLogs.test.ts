import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import fastify from 'fastify';
import { expect, onTestFinished, test, vi } from 'vitest';

import { apacheLogs } from '../index.ts';

function createDirectory() {
  const root = mkdtempSync(join(tmpdir(), 'apache-logs-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return join(root, 'logs', 'http');
}

function createServer(directory: string) {
  const server = fastify({ trustProxy: true });
  apacheLogs(server, { directory: join(directory, '..') });
  server.register(
    async (scope) => {
      scope.get('/hello', async () => 'hello');
      scope.get('/broken', async () => {
        throw new Error('the "model" is gone', {
          cause: new Error('no such file'),
        });
      });
      scope.get('/refused', async () => {
        throw Object.assign(new Error('wrong formula'), { statusCode: 422 });
      });
      scope.get('/busy', async (request, reply) =>
        reply.code(503).send('later'),
      );
    },
    { prefix: '/v1' },
  );
  return server;
}

function readLog(directory: string, name = 'access_log') {
  return readFileSync(join(directory, name), 'utf8');
}

async function readArchive(directory: string, name: string) {
  const { body } = new Response(readFileSync(join(directory, name)));
  const text = body?.pipeThrough(new DecompressionStream('gzip'));
  return new Response(text).text();
}

function setClock(iso: string) {
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(iso) });
}

test('writes the combined format, in the order of the answers', async () => {
  const directory = createDirectory();
  setClock('2026-12-04T08:05:09Z');
  const server = createServer(directory);
  await server.inject({
    url: '/v1/hello?a=1%202',
    remoteAddress: '192.0.2.7',
    headers: { 'user-agent': 'curl/8.0', referer: 'https://example.org/' },
  });
  await server.inject({
    url: '/missing',
    remoteAddress: '192.0.2.7',
    headers: { 'user-agent': '' },
  });
  await server.inject({
    method: 'HEAD',
    url: '/v1/hello',
    headers: { 'user-agent': 'a "b" \\ é\n', 'x-forwarded-for': '192.0.2.8' },
  });
  await server.close();

  const time = String.raw`\[04/Dec/2026:08:05:0[89] \+0000\]`;
  const lines = readLog(directory).split('\n');

  expect(lines).toHaveLength(4);
  expect(lines[0]).toMatch(
    new RegExp(
      String.raw`^192\.0\.2\.7 - - ${time} "GET /v1/hello\?a=1%202 HTTP/1\.1" 200 5 "https://example\.org/" "curl/8\.0"$`,
    ),
  );
  expect(lines[1]).toMatch(
    new RegExp(
      String.raw`^192\.0\.2\.7 - - ${time} "GET /missing HTTP/1\.1" 404 \d+ "-" "-"$`,
    ),
  );
  expect(lines[2]?.replace(new RegExp(time), '[time]')).toBe(
    String.raw`192.0.2.8 - - [time] "HEAD /v1/hello HTTP/1.1" 200 - "-" "a \"b\" \\ \xc3\xa9\n"`,
  );
  expect(lines[3]).toBe('');
});

test('gzips the file of an earlier day at startup, under its own day', async () => {
  const directory = createDirectory();
  mkdirSync(directory, { recursive: true });
  const path = join(directory, 'access_log');
  const earlier = new Date(Date.now() - 3 * 24 * 3600 * 1000);
  writeFileSync(path, 'earlier\n');
  utimesSync(path, earlier, earlier);

  const server = createServer(directory);
  await server.inject('/v1/hello');
  await server.close();

  const archive = `access_log.${earlier.toISOString().slice(0, 10)}.gz`;

  expect(new Set(readdirSync(directory))).toStrictEqual(
    new Set([archive, 'access_log']),
  );

  await expect(readArchive(directory, archive)).resolves.toBe('earlier\n');
  expect(readLog(directory)).toContain('"GET /v1/hello HTTP/1.1" 200 5');
});

test('goes on with the file of the same day after a restart', async () => {
  const directory = createDirectory();
  for (let i = 0; i < 2; i++) {
    const server = createServer(directory);
    // eslint-disable-next-line no-await-in-loop -- one server after the other
    await server.inject('/v1/hello');
    // eslint-disable-next-line no-await-in-loop -- one server after the other
    await server.close();
  }

  expect(readdirSync(directory)).toStrictEqual(['access_log']);
  expect(readLog(directory).trimEnd().split('\n')).toHaveLength(2);
});

test('keeps answering when the directory cannot be written', async () => {
  const directory = createDirectory();
  // The parent of the directory is a file.
  writeFileSync(join(directory, '..'), '');
  const server = createServer(directory);
  const error = vi.spyOn(server.log, 'error');

  const first = await server.inject('/v1/hello');
  await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
  const second = await server.inject('/v1/hello');
  await server.close();

  expect([first.body, second.body]).toStrictEqual(['hello', 'hello']);
  expect(error.mock.calls[0]?.[1]).toBe('access_log could not be written');
});

test('the requests that failed go to the error log, on one line each', async () => {
  const directory = createDirectory();
  setClock('2026-12-04T08:05:09.120Z');
  const server = createServer(directory);
  const remoteAddress = '192.0.2.7';
  for (const url of ['/v1/hello', '/v1/broken', '/v1/refused', '/v1/busy']) {
    // eslint-disable-next-line no-await-in-loop -- the order of the lines is tested
    await server.inject({ url, remoteAddress });
  }
  await server.close();

  const lines = readLog(directory, 'error_log').split('\n');
  const start = `[Fri Dec 04 08:05:09.120 2026] [error] [pid ${process.pid}] [client 192.0.2.7]`;

  expect(readLog(directory).trimEnd().split('\n')).toHaveLength(4);
  expect(lines).toHaveLength(3);
  expect(lines[0]).toContain(
    String.raw`${start} GET /v1/broken 500: Error: the \"model\" is gone\n    at `,
  );
  expect(lines[0]).toContain(
    String.raw`\nCaused by: Error: no such file\n    at `,
  );
  expect(lines[1]).toBe(`${start} GET /v1/busy 503: no error thrown`);
  expect(lines[2]).toBe('');
});

test('a server that stays up starts an access log a day and an error log a week', async () => {
  const directory = createDirectory();
  // A Sunday, then the Monday and the Tuesday after it.
  setClock('2026-12-20T23:59:59Z');
  const server = createServer(directory);
  await server.inject('/v1/busy');
  vi.setSystemTime(new Date('2026-12-21T00:00:01Z'));
  await server.inject('/v1/busy');
  vi.setSystemTime(new Date('2026-12-22T12:00:00Z'));
  await server.inject('/v1/busy');
  await server.close();

  expect(new Set(readdirSync(directory))).toStrictEqual(
    new Set([
      'access_log',
      'access_log.2026-12-20.gz',
      'access_log.2026-12-21.gz',
      'error_log',
      'error_log.2026-12-14.gz',
    ]),
  );
  await expect(
    readArchive(directory, 'access_log.2026-12-21.gz'),
  ).resolves.toContain(
    '[21/Dec/2026:00:00:00 +0000] "GET /v1/busy HTTP/1.1" 503',
  );
  await expect(
    readArchive(directory, 'error_log.2026-12-14.gz'),
  ).resolves.toMatch(
    /^\[Sun Dec 20 23:59:59\.000 2026\] .* 503: no error thrown\n$/,
  );
  expect(readLog(directory, 'error_log').trimEnd().split('\n')).toHaveLength(2);
});

test('restarts within a week keep the same error log', async () => {
  const directory = createDirectory();
  mkdirSync(directory, { recursive: true });
  const path = join(directory, 'error_log');
  const monday = new Date('2026-12-21T00:00:01Z');
  writeFileSync(path, 'monday\n');
  utimesSync(path, monday, monday);
  setClock('2026-12-27T23:59:59Z');

  const server = createServer(directory);
  await server.inject('/v1/busy');
  await server.close();

  expect(readLog(directory, 'error_log')).toMatch(/^monday\n\[Sun Dec 27 /);
});

test('a compression that was interrupted is done again', async () => {
  const directory = createDirectory();
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'access_log.2026-12-01'), 'finished\n');
  writeFileSync(join(directory, 'access_log.2026-12-01.gz.tmp'), 'half');
  writeFileSync(join(directory, 'access_log.old'), 'not ours\n');

  const server = createServer(directory);
  await server.inject('/v1/hello');
  await server.close();

  expect(new Set(readdirSync(directory))).toStrictEqual(
    new Set(['access_log', 'access_log.2026-12-01.gz', 'access_log.old']),
  );
  await expect(
    readArchive(directory, 'access_log.2026-12-01.gz'),
  ).resolves.toBe('finished\n');
});

test('writes again once the directory can be written', async () => {
  const directory = createDirectory();
  const parent = join(directory, '..');
  writeFileSync(parent, '');
  const server = createServer(directory);
  const error = vi.spyOn(server.log, 'error');
  await server.inject('/v1/hello');
  await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
  rmSync(parent);
  await server.inject('/v1/hello');
  await server.close();

  expect(readLog(directory).trimEnd().split('\n')).toHaveLength(1);
});
