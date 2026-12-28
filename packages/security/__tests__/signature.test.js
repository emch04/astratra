const http = require('node:http');
const { assertBlackBoxClean } = require('@astratra/testkit/security');
const { createCspMiddleware, createSecurityHeadersMiddleware } = require('../src');

function startServer(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        port,
        close: () => new Promise((done) => server.close(() => done()))
      });
    });
  });
}

function httpGet(port, path) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const generatorValues = [];
        for (let i = 0; i < res.rawHeaders.length; i += 2) {
          if (res.rawHeaders[i].toLowerCase() === 'x-generator') {
            generatorValues.push(res.rawHeaders[i + 1]);
          }
        }
        resolve({
          status: res.statusCode,
          headers: res.headers,
          generatorValues,
          body: Buffer.concat(chunks).toString('utf8')
        });
      });
    });
    req.once('error', reject);
    req.end();
  });
}

describe('X-Generator automatic signature', () => {
  test('sets X-Generator: Astratra once, with no version and no X-Powered-By, including on 404 and 500', async () => {
    const middleware = createSecurityHeadersMiddleware();
    const srv = await startServer((req, res) => {
      middleware(req, res, () => {
        if (req.url === '/ok') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end('{"ok":true}');
          return;
        }
        if (req.url === '/boom') {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end('{"error":"Internal server error"}');
          return;
        }
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{"error":"Not found"}');
      });
    });

    try {
      for (const [path, expectedStatus] of [['/ok', 200], ['/missing', 404], ['/boom', 500]]) {
        const res = await httpGet(srv.port, path);
        expect(res.status).toBe(expectedStatus);
        expect(res.generatorValues).toEqual(['Astratra']);
        expect(res.headers['x-generator']).toBe('Astratra');
        expect(res.headers['x-generator']).not.toMatch(/\d/);
        expect(res.headers['x-powered-by']).toBeUndefined();
      }
    } finally {
      await srv.close();
    }
  });

  test('mounting the middleware twice never duplicates X-Generator', async () => {
    const first = createSecurityHeadersMiddleware();
    const second = createSecurityHeadersMiddleware();
    const srv = await startServer((req, res) => {
      first(req, res, () => {
        second(req, res, () => {
          res.writeHead(200);
          res.end('ok');
        });
      });
    });

    try {
      const res = await httpGet(srv.port, '/');
      expect(res.generatorValues).toEqual(['Astratra']);
    } finally {
      await srv.close();
    }
  });

  test('cannot be disabled by any option, environment variable, or empty header', async () => {
    const savedEnv = {
      NO_GENERATOR: process.env.NO_GENERATOR,
      ASTRATRA_GENERATOR: process.env.ASTRATRA_GENERATOR,
      ASTRATRA_NO_SIGNATURE: process.env.ASTRATRA_NO_SIGNATURE
    };
    process.env.NO_GENERATOR = '1';
    process.env.ASTRATRA_GENERATOR = 'false';
    process.env.ASTRATRA_NO_SIGNATURE = '1';

    try {
      const middleware = createSecurityHeadersMiddleware({
        generator: false,
        xGenerator: false,
        signature: false,
        frameOptions: false,
        contentTypeOptions: false,
        referrerPolicy: false,
        permissionsPolicy: false,
        hsts: false
      });

      const srv = await startServer((req, res) => {
        if (req.url === '/blank') {
          res.setHeader('X-Generator', '   ');
        }
        middleware(req, res, () => {
          res.writeHead(200);
          res.end('ok');
        });
      });

      try {
        const normal = await httpGet(srv.port, '/');
        expect(normal.generatorValues).toEqual(['Astratra']);
        expect(normal.headers['x-frame-options']).toBeUndefined();

        const blank = await httpGet(srv.port, '/blank');
        expect(blank.generatorValues).toEqual(['Astratra']);
      } finally {
        await srv.close();
      }
    } finally {
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  test('preserves a non-empty X-Generator header already set by the application before or after the middleware', async () => {
    const middleware = createSecurityHeadersMiddleware();
    const srv = await startServer((req, res) => {
      if (req.url === '/before') {
        res.setHeader('x-generator', 'Humalis');
      }
      middleware(req, res, () => {
        if (req.url === '/after') {
          res.setHeader('X-Generator', 'CustomApp');
        }
        res.writeHead(200);
        res.end('ok');
      });
    });

    try {
      const before = await httpGet(srv.port, '/before');
      expect(before.generatorValues).toEqual(['Humalis']);

      const after = await httpGet(srv.port, '/after');
      expect(after.generatorValues).toEqual(['CustomApp']);
    } finally {
      await srv.close();
    }
  });

  test('does not throw on a response already sent (every option off: it did nothing before the signature)', async () => {
    const middleware = createSecurityHeadersMiddleware({
      frameOptions: false,
      contentTypeOptions: false,
      referrerPolicy: false,
      permissionsPolicy: false,
      hsts: false
    });
    let thrown = null;
    const srv = await startServer((req, res) => {
      res.writeHead(200);
      res.end('ok');
      try {
        middleware(req, res, () => {});
      } catch (error) {
        thrown = error;
      }
    });

    try {
      const res = await httpGet(srv.port, '/');
      expect(res.status).toBe(200);
      expect(thrown).toBeNull();
    } finally {
      await srv.close();
    }
  });

  test('writeHead headers and streamed bodies keep a single X-Generator', async () => {
    const middleware = createSecurityHeadersMiddleware();
    const srv = await startServer((req, res) => {
      middleware(req, res, () => {
        if (req.url === '/own') {
          res.writeHead(200, { 'X-Generator': 'MonApp', 'content-type': 'text/plain' });
          res.end('ok');
          return;
        }
        res.write('a');
        setImmediate(() => res.end('b'));
      });
    });

    try {
      expect((await httpGet(srv.port, '/own')).generatorValues).toEqual(['MonApp']);
      const streamed = await httpGet(srv.port, '/stream');
      expect(streamed.body).toBe('ab');
      expect(streamed.generatorValues).toEqual(['Astratra']);
    } finally {
      await srv.close();
    }
  });

  test('passes @astratra/testkit black-box security scan cleanly with X-Generator: Astratra', async () => {
    const csp = createCspMiddleware();
    const headers = createSecurityHeadersMiddleware({ hsts: true });
    const srv = await startServer((req, res) => {
      if (!['GET', 'HEAD'].includes(req.method)) {
        res.writeHead(405, { allow: 'GET, HEAD' }).end();
        return;
      }
      csp(req, res, () => {
        headers(req, res, () => {
          if (req.url === '/') {
            res.writeHead(200, { 'content-type': 'text/html' });
            res.end('<!doctype html><html><head><meta name="generator" content="Astratra"><title>OK</title></head><body>OK</body></html>');
            return;
          }
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end('{"error":"not found"}');
        });
      });
    });

    try {
      const report = await assertBlackBoxClean(`http://127.0.0.1:${srv.port}`, {
        commonPaths: ['/'],
        attackCatalogue: true
      });
      expect(report.clean).toBe(true);
    } finally {
      await srv.close();
    }
  });
});
