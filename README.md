# fastify-apache-logs

[![NPM version](https://img.shields.io/npm/v/fastify-apache-logs.svg)](https://www.npmjs.com/package/fastify-apache-logs)
[![license](https://img.shields.io/npm/l/fastify-apache-logs.svg)](https://github.com/cheminfo/fastify-apache-logs/blob/main/LICENSE)

Keep the logs of a Fastify server in daily and weekly gzipped files: the requests as Apache writes them, and what the service logs with pino.

## Installation

```console
npm install fastify-apache-logs
```

## Usage

```js
import { join } from 'node:path';

import Fastify from 'fastify';
import { apacheLogs, serviceLog } from 'fastify-apache-logs';
import pino from 'pino';

const directory = join(dataDirectory, 'logs');

const fastify = Fastify({
  trustProxy: '192.168.1.5',
  logger: {
    stream: pino.multistream([
      { stream: pino.destination(1) },
      { stream: serviceLog({ directory }) },
    ]),
  },
});
// On the root instance, before the routes are registered.
apacheLogs(fastify, { directory });
```

```
data/logs/http/access_log                    today
data/logs/http/access_log.2026-12-23.gz      an earlier day
data/logs/http/error_log                     this week
data/logs/http/error_log.2026-12-14.gz       an earlier week, from its Monday
data/logs/service/service_log                today
data/logs/service/service_log.2026-12-23.gz  an earlier day
```

`service_log` has every line of the logger, as JSON.

`access_log` has every request, in the combined format:

```
192.0.2.7 - - [24/Dec/2026:00:00:01 +0000] "GET /v1/hello HTTP/1.1" 200 719 "-" "curl/7.61.1"
```

`error_log` has the requests answered with a status of 500 or more, with the stack of the error on the same line:

```
[Thu Dec 24 00:00:01.120 2026] [error] [pid 7] [client 192.0.2.7] GET /v1/broken 500: Error: no model\n    at load (model.ts:12:9)
```

- Days, weeks and times are in UTC.
- A finished file is compressed when the first line of a later period is written.
- Files are never deleted. They hold IP addresses and query strings.
- Behind a proxy, set Fastify's `trustProxy`, or every line carries the address of the proxy.
- The size is `-` for an answer without a `content-length`, such as a stream.
- An error outside a request, such as one of a background job, is in `service_log` and not in `error_log`.
- A crash is in neither: Node.js writes it to stderr.
- Only one process may write to a directory.

## License

[MIT](./LICENSE)
