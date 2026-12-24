import { createReadStream, createWriteStream } from 'node:fs';
import {
  appendFile,
  mkdir,
  readdir,
  rename,
  stat,
  unlink,
} from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

const DAY_MS = 86_400_000;

export interface RotatingLogOptions {
  directory: string;
  /**
   * The name of the file, such as `access_log`.
   */
  name: string;
  period: 'day' | 'week';
  /**
   * Receives what went wrong, once until a line is written again.
   */
  onError: (error: unknown) => void;
}

/**
 * Appends lines to a file, and starts a new one every day or every week.
 *
 * - A finished file becomes `<name>.YYYY-MM-DD.gz`, under the first day of its period (UTC, weeks start on Monday).
 * - It is finished by the first line of a later period, also when the server was stopped in between.
 * - A compression that was interrupted is done again after the next start.
 * - Lines that cannot be written are lost, and the next ones are tried again.
 */
export class RotatingLog {
  readonly #options: RotatingLogOptions;
  readonly #path: string;
  #pending: Array<{ start: number; line: string }> = [];
  #writing: Promise<void> | undefined;
  #compressing: Promise<void> = Promise.resolve();
  /**
   * The start of the period the file is in, unknown before the first line.
   */
  #start: number | undefined;
  #isFailing = false;

  constructor(options: RotatingLogOptions) {
    this.#options = options;
    this.#path = join(options.directory, options.name);
  }

  async #writePending(): Promise<void> {
    for (;;) {
      const [first] = this.#pending;
      if (first === undefined) break;
      let count = 0;
      let text = '';
      for (const { start, line } of this.#pending) {
        if (start !== first.start) break;
        text += line;
        count++;
      }
      this.#pending.splice(0, count);
      try {
        // eslint-disable-next-line no-await-in-loop -- the lines are written in order
        await this.#append(first.start, text);
        this.#isFailing = false;
      } catch (error) {
        this.#report(error);
      }
    }
    this.#writing = undefined;
  }

  async #append(start: number, text: string): Promise<void> {
    if (this.#start === undefined) {
      await mkdir(this.#options.directory, { recursive: true });
      const modifiedAt = await modificationTime(this.#path);
      this.#start =
        modifiedAt === undefined ? start : this.#startOf(modifiedAt);
      if (this.#start >= start) this.#compress();
    }
    if (this.#start < start) {
      await this.#finish(this.#start);
      this.#start = start;
      this.#compress();
    }
    await appendFile(this.#path, text);
  }

  async #finish(start: number): Promise<void> {
    const day = new Date(start).toISOString().slice(0, 10);
    try {
      await rename(this.#path, `${this.#path}.${day}`);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }

  /**
   * Compresses the finished files behind the lines, which do not wait for it.
   */
  #compress(): void {
    this.#compressing = this.#compressAfter(this.#compressing);
  }

  async #compressAfter(previous: Promise<void>): Promise<void> {
    await previous;
    try {
      await compressFinished(this.#options);
    } catch (error) {
      this.#report(error);
    }
  }

  #report(error: unknown): void {
    if (this.#isFailing) return;
    this.#isFailing = true;
    this.#options.onError(error);
  }

  #startOf(time: number): number {
    const day = Math.floor(time / DAY_MS);
    // Day 0, 1 January 1970, was a Thursday.
    const sinceMonday = (day + 3) % 7;
    return (this.#options.period === 'day' ? day : day - sinceMonday) * DAY_MS;
  }

  /**
   * Waits until every line is written and every finished file compressed.
   */
  async close(): Promise<void> {
    await this.#writing;
    await this.#compressing;
  }

  /**
   * Adds a line to the file, without waiting for it.
   * @param line - The line, with its line feed.
   */
  write(line: string): void {
    this.#pending.push({ start: this.#startOf(Date.now()), line });
    this.#writing ??= this.#writePending();
  }
}

async function compressFinished(options: RotatingLogOptions): Promise<void> {
  const { directory, name } = options;
  const files = await readdir(directory);
  for (const file of files) {
    if (
      !file.startsWith(`${name}.`) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(file.slice(name.length + 1))
    ) {
      continue;
    }
    const path = join(directory, file);
    // Only a complete archive gets its name, and only then is the file deleted.
    // eslint-disable-next-line no-await-in-loop -- one file at a time
    await pipeline(
      createReadStream(path),
      new CompressionStream('gzip'),
      createWriteStream(`${path}.gz.tmp`),
    );
    // eslint-disable-next-line no-await-in-loop -- one file at a time
    await rename(`${path}.gz.tmp`, `${path}.gz`);
    // eslint-disable-next-line no-await-in-loop -- one file at a time
    await unlink(path);
  }
}

async function modificationTime(path: string): Promise<number | undefined> {
  try {
    const { mtimeMs } = await stat(path);
    return mtimeMs;
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}
