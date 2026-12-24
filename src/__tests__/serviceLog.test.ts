import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import fastify from 'fastify';
import pino from 'pino';
import { expect, onTestFinished, test, vi } from 'vitest';

import { serviceLog } from '../index.ts';

function createDirectory() {
  const directory = mkdtempSync(join(tmpdir(), 'service-log-'));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('keeps what the logger of a server writes, outside requests too', async () => {
  const directory = createDirectory();
  const destination = serviceLog({ directory });
  const server = fastify({
    logger: { stream: pino.multistream([{ stream: destination }]) },
  });
  server.log.error(new Error('the daily job failed'));
  server.log.info('started');
  await server.close();
  await destination.close();

  const text = readFileSync(join(directory, 'service', 'service_log'), 'utf8');
  const messages: string[] = [];
  for (const line of text.trimEnd().split('\n')) {
    const { level, msg } = JSON.parse(line) as { level: number; msg: string };
    messages.push(`${level} ${msg}`);
  }

  expect(readdirSync(directory)).toStrictEqual(['service']);
  expect(messages).toStrictEqual(['50 the daily job failed', '30 started']);
});

test('says once on stderr that it cannot be written', async () => {
  const directory = createDirectory();
  writeFileSync(join(directory, 'service'), 'a file, not a folder');
  const messages: string[] = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((text) => {
    messages.push(String(text));
    return true;
  });
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  const destination = serviceLog({ directory });
  destination.write('one\n');
  await destination.close();
  destination.write('two\n');
  await destination.close();

  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatch(
    /^service_log could not be written: Error: EEXIST/,
  );
});
