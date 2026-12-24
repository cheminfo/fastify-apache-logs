import { join } from 'node:path';

import type { FastifyInstance, FastifyRequest } from 'fastify';

import { RotatingLog } from './RotatingLog.ts';
import { formatCombined } from './formatCombined.ts';
import { formatError } from './formatError.ts';

export interface ApacheLogsOptions {
  /**
   * Where the logs of the service are kept, usually `data/logs`: the files go to its `http` folder.
   */
  directory: string;
}

/**
 * Writes the requests a server answers, and those that failed, as Apache does, in the `http` folder of the logs.
 *
 * - `access_log` has every request, in the combined format. There is one file per day.
 * - `error_log` has the requests answered with a status of 500 or more, with the stack of the error. There is one file per week.
 * - A finished file becomes `access_log.YYYY-MM-DD.gz` or `error_log.YYYY-MM-DD.gz`, under its first day (UTC, weeks start on Monday).
 * - Files are never deleted.
 * - A file that cannot be written is reported on `fastify.log`, and the server keeps answering.
 *
 * Call it on the root instance, before the routes are registered.
 * @param fastify - The root instance.
 * @param options - Where the files are written.
 */
export function apacheLogs(
  fastify: FastifyInstance,
  options: ApacheLogsOptions,
): void {
  const directory = join(options.directory, 'http');
  const createLog = (name: string, period: 'day' | 'week') =>
    new RotatingLog({
      directory,
      name,
      period,
      onError: (error) => {
        fastify.log.error({ err: error }, `${name} could not be written`);
      },
    });
  const accessLog = createLog('access_log', 'day');
  const errorLog = createLog('error_log', 'week');
  const errors = new WeakMap<FastifyRequest, Error>();

  fastify.addHook('onError', async (request, reply, error) => {
    errors.set(request, error);
  });
  // The status is final here: an error handler may have changed it.
  fastify.addHook('onResponse', async (request, reply) => {
    accessLog.write(formatCombined(request, reply));
    if (reply.statusCode >= 500) {
      errorLog.write(formatError(request, reply, errors.get(request)));
    }
  });
  fastify.addHook('onClose', async () => {
    await Promise.all([accessLog.close(), errorLog.close()]);
  });
}
