import type { FastifyReply, FastifyRequest } from 'fastify';

import { escapeField } from './escapeField.ts';

/**
 * Formats an answered request as a line of the Apache combined log format.
 *
 * - The time is when the request arrived, in UTC.
 * - The size is the `content-length` of the answer, `-` when it has none.
 * @param request - The request.
 * @param reply - Its answer, sent.
 * @returns The line, with its line feed.
 */
export function formatCombined(
  request: FastifyRequest,
  reply: FastifyReply,
): string {
  const { headers, ip, method, raw } = request;
  const time = formatTime(new Date(Date.now() - reply.elapsedTime));
  const url = escapeField(request.originalUrl);
  const length = reply.getHeader('content-length');
  const size = method === 'HEAD' || length === undefined ? '-' : String(length);
  const referer = escapeField(headers.referer);
  const userAgent = escapeField(headers['user-agent']);
  return `${escapeField(ip)} - - [${time}] "${method} ${url} HTTP/${raw.httpVersion}" ${reply.statusCode} ${size} "${referer}" "${userAgent}"\n`;
}

function formatTime(date: Date): string {
  const [, day, month, year, time] = date.toUTCString().split(/,? /, 5);
  return `${day}/${month}/${year}:${time} +0000`;
}
