// 轻量响应压缩（gzip）：不引入额外依赖，仅压缩较大的可压缩文本响应。
// SSE（text/event-stream）、已压缩响应、小响应一律跳过；压缩失败时退回原始响应。
import type { Request, Response, NextFunction } from 'express';
import { gzip } from 'zlib';

const MIN_COMPRESS_BYTES = 1024;
const COMPRESSIBLE_CONTENT_TYPE = /^(?:application\/(?:json|javascript|xml)|text\/(?!event-stream))/i;

type PatchedEnd = (chunk?: unknown, encoding?: unknown, cb?: unknown) => Response;

export function httpCompressionMiddleware(req: Request, res: Response, next: NextFunction): void {
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (!/\bgzip\b/i.test(acceptEncoding)) {
    next();
    return;
  }

  const originalEnd = res.end.bind(res) as (...args: unknown[]) => Response;
  const patchedEnd: PatchedEnd = (chunk, encoding, cb) => {
    const callback = typeof encoding === 'function'
      ? encoding as () => void
      : (typeof cb === 'function' ? cb as () => void : undefined);
    const encodingName = typeof encoding === 'string' ? encoding as BufferEncoding : undefined;

    if (res.headersSent || chunk === undefined || chunk === null) {
      return originalEnd(chunk, encodingName, callback);
    }
    const contentType = String(res.getHeader('Content-Type') || '');
    if (!COMPRESSIBLE_CONTENT_TYPE.test(contentType) || res.getHeader('Content-Encoding')) {
      return originalEnd(chunk, encodingName, callback);
    }
    const buf = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(String(chunk), encodingName || 'utf8');
    if (buf.length < MIN_COMPRESS_BYTES) {
      return originalEnd(chunk, encodingName, callback);
    }

    gzip(buf, (err, zipped) => {
      if (err) {
        originalEnd(chunk, encodingName, callback);
        return;
      }
      res.setHeader('Content-Encoding', 'gzip');
      const prevVary = res.getHeader('Vary');
      if (!prevVary) res.setHeader('Vary', 'Accept-Encoding');
      else if (typeof prevVary === 'string' && !/accept-encoding/i.test(prevVary)) {
        res.setHeader('Vary', `${prevVary}, Accept-Encoding`);
      }
      res.setHeader('Content-Length', String(zipped.length));
      originalEnd(zipped, callback);
    });
    return res;
  };

  (res as unknown as { end: PatchedEnd }).end = patchedEnd;
  next();
}
