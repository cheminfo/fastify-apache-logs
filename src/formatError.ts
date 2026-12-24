import type { FastifyReply, FastifyRequest } from 'fastify';

import { escapeField } from './escapeField.ts';

/**
 * Formats a failed request as a line of an Apache error log.
 * @param request - The request.
 * @param reply - Its answer, sent.
 * @param error - What was thrown, if anything was.
 * @returns The line, with its line feed. The lines of the stack are separated by `\n`, written as two characters.
 */
export function formatError(
  request: FastifyRequest,
  reply: FastifyReply,
  error: Error | undefined,
): string {
  const { ip, method, originalUrl } = request;
  const reason = error === undefined ? 'no error thrown' : describe(error);
  return `[${formatTime(new Date())}] [error] [pid ${process.pid}] [client ${escapeField(ip)}] ${method} ${escapeField(originalUrl)} ${reply.statusCode}: ${escapeField(reason)}\n`;
}

/**
 * The stack of an error and of its causes.
 * @param error - The error.
 * @returns The text, on several lines.
 */
function describe(error: Error): string {
  let text = error.stack ?? String(error);
  let { cause } = error;
  // Bounded, as a cause may lead back to itself.
  for (let depth = 0; depth < 5 && cause instanceof Error; depth++) {
    text += `\nCaused by: ${cause.stack ?? String(cause)}`;
    cause = cause.cause;
  }
  return text;
}

/**
 * Formats a date as Apache does in its error log, in UTC.
 * @param date - The date.
 * @returns For example `Thu Dec 24 08:05:09.123 2026`.
 */
function formatTime(date: Date): string {
  const [weekday, day, month, year] = date.toUTCString().split(/,? /, 4);
  const time = date.toISOString().slice(11, 23);
  return `${weekday} ${month} ${day} ${time} ${year}`;
}
