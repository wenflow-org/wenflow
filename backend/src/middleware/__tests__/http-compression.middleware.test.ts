import express from 'express';
import http from 'http';
import { gunzipSync } from 'zlib';
import { AddressInfo } from 'net';
import { httpCompressionMiddleware } from '../http-compression.middleware';

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function request(app: express.Express, path: string, acceptEncoding = 'gzip'): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0);
    server.once('listening', () => {
      const { port } = server.address() as AddressInfo;
      const req = http.get({ host: '127.0.0.1', port, path, headers: { 'Accept-Encoding': acceptEncoding } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          server.close(() => resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }));
        });
      });
      req.on('error', (err) => server.close(() => reject(err)));
    });
  });
}

function buildApp(): express.Express {
  const app = express();
  app.use(httpCompressionMiddleware);
  app.get('/big', (_req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.json({ success: true, data: 'x'.repeat(4096) });
  });
  app.get('/small', (_req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.json({ ok: true });
  });
  app.get('/stream', (_req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.end('data: ' + 'y'.repeat(4096) + '\n\n');
  });
  return app;
}

describe('httpCompressionMiddleware', () => {
  it('压缩超过阈值且客户端接受 gzip 的 JSON 响应', async () => {
    const res = await request(buildApp(), '/big');
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(res.headers.vary).toContain('Accept-Encoding');
    expect(JSON.parse(gunzipSync(res.body).toString('utf8')).data).toHaveLength(4096);
  });

  it('客户端不接受 gzip 时原样返回', async () => {
    const res = await request(buildApp(), '/big', 'identity');
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(res.body.toString('utf8')).data).toHaveLength(4096);
  });

  it('小响应与 SSE 不压缩', async () => {
    const small = await request(buildApp(), '/small');
    expect(small.headers['content-encoding']).toBeUndefined();
    expect(small.body.toString('utf8')).toContain('"ok":true');

    const stream = await request(buildApp(), '/stream');
    expect(stream.headers['content-encoding']).toBeUndefined();
    expect(stream.body.toString('utf8')).toContain('data: yyy');
  });
});
