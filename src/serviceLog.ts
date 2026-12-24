import { join } from 'node:path';

import { RotatingLog } from './RotatingLog.ts';

export interface ServiceLogOptions {
  /**
   * Where the logs of the service are kept, usually `data/logs`: the files go to its `service` folder.
   */
  directory: string;
}

/**
 * A destination for pino.
 */
export interface ServiceLog {
  /**
   * Adds a line, without waiting for it.
   */
  write: (line: string) => void;
  /**
   * Waits until every line is written.
   */
  close: () => Promise<void>;
}

/**
 * Creates a pino destination that keeps what the service logs, one JSON object per line.
 *
 * - The current day goes to `service/service_log`.
 * - A finished day becomes `service/service_log.YYYY-MM-DD.gz` (UTC).
 * - Files are never deleted.
 * - A file that cannot be written is reported on stderr, as the logger itself writes here.
 * @param options - Where the files are written.
 * @returns The destination, for `pino.multistream`.
 */
export function serviceLog(options: ServiceLogOptions): ServiceLog {
  const log = new RotatingLog({
    directory: join(options.directory, 'service'),
    name: 'service_log',
    period: 'day',
    onError: (error) => {
      process.stderr.write(
        `service_log could not be written: ${String(error)}\n`,
      );
    },
  });
  return {
    write: (line) => log.write(line),
    close: () => log.close(),
  };
}
