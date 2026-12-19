const http = require('http');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

let PORT = parseInt(process.env.PORT, 10) || 3000;
const root = __dirname;
const MAX_PORT_RETRIES = 20;
let retryCount = 0;

const BLOCKED_TOP_LEVEL = new Set([
  'server.js',
  'run.bat',
  'huong_dan_su_dung.md',
  'debug.log',
  'graphify-out'
]);

function isBlockedPath(resolvedRoot, targetPath) {
  const rel = path.relative(resolvedRoot, targetPath);
  if (!rel || rel === '') return false;
  if (rel.startsWith('..') || path.isAbsolute(rel)) return true;
  const segments = rel.split(path.sep);
  if (segments.some(seg => seg.startsWith('.'))) return true;
  if (BLOCKED_TOP_LEVEL.has(segments[0].toLowerCase())) return true;
  return false;
}

function streamFile(filePath, res, opts) {
  const stream = fs.createReadStream(filePath, opts);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('500 Internal Server Error');
    } else if (!res.writableEnded) {
      res.end();
    }
  });
  res.on('close', () => {
    if (!stream.destroyed) {
      stream.destroy();
    }
  });
  stream.pipe(res);
}

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
  '.m4s': 'video/iso.segment'
};

const server = http.createServer((req, res) => {
  const isHead = req.method === 'HEAD';
  let reqPath;
  try {
    reqPath = decodeURIComponent(req.url.split('?')[0]);
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('400 Bad Request');
    return;
  }
  if (reqPath.includes('\0')) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('400 Bad Request');
    return;
  }
  if (reqPath === '/' || reqPath === '' || reqPath === '/work') reqPath = '/index.html';

  const resolvedRoot = path.resolve(root);
  let filePath = path.join(resolvedRoot, reqPath);
  const resolvedFile = path.resolve(filePath);
  if ((resolvedFile !== resolvedRoot && !resolvedFile.startsWith(resolvedRoot + path.sep)) || isBlockedPath(resolvedRoot, resolvedFile)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('403 Forbidden');
    return;
  }

  if (resolvedFile !== resolvedRoot && (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile())) {
    if (fs.existsSync(filePath + '.html') && fs.statSync(filePath + '.html').isFile()) {
      const candidatePath = path.resolve(filePath + '.html');
      if (isBlockedPath(resolvedRoot, candidatePath)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('403 Forbidden');
        return;
      }
      filePath = candidatePath;
    }
  }

  if (!fs.existsSync(filePath) && (reqPath === '/reportage' || reqPath === '/reportage.html')) {
    filePath = path.join(resolvedRoot, 'gallery.html');
  }

  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const stat = fs.statSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const contentType = mimeTypes[ext] || 'application/octet-stream';

    if (ext === '.mp4' || ext === '.webm') {
      const range = req.headers.range;
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
        if (!match || stat.size === 0) {
          res.writeHead(416, {
            'Content-Range': `bytes */${stat.size}`,
            'Accept-Ranges': 'bytes',
            'Access-Control-Allow-Origin': '*'
          });
          res.end();
          return;
        }
        const startStr = match[1];
        const endStr = match[2];
        if (startStr === '' && endStr === '') {
          res.writeHead(416, {
            'Content-Range': `bytes */${stat.size}`,
            'Accept-Ranges': 'bytes',
            'Access-Control-Allow-Origin': '*'
          });
          res.end();
          return;
        }
        let start;
        let end;
        if (startStr === '') {
          const suffix = parseInt(endStr, 10);
          if (Number.isNaN(suffix) || suffix <= 0) {
            res.writeHead(416, {
              'Content-Range': `bytes */${stat.size}`,
              'Accept-Ranges': 'bytes',
              'Access-Control-Allow-Origin': '*'
            });
            res.end();
            return;
          }
          start = Math.max(0, stat.size - suffix);
          end = stat.size - 1;
        } else {
          start = parseInt(startStr, 10);
          end = endStr !== '' ? parseInt(endStr, 10) : stat.size - 1;
          if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start >= stat.size || start > end) {
            res.writeHead(416, {
              'Content-Range': `bytes */${stat.size}`,
              'Accept-Ranges': 'bytes',
              'Access-Control-Allow-Origin': '*'
            });
            res.end();
            return;
          }
          end = Math.min(end, stat.size - 1);
        }
        const chunksize = (end - start) + 1;
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': chunksize,
          'Content-Type': contentType,
          'Access-Control-Allow-Origin': '*'
        });
        if (isHead) {
          res.end();
          return;
        }
        streamFile(filePath, res, { start, end });
        return;
      } else {
        res.writeHead(200, {
          'Content-Length': stat.size,
          'Accept-Ranges': 'bytes',
          'Content-Type': contentType,
          'Access-Control-Allow-Origin': '*'
        });
        if (isHead) {
          res.end();
          return;
        }
        streamFile(filePath, res);
        return;
      }
    }

    res.writeHead(200, {
      'Content-Length': stat.size,
      'Content-Type': contentType,
      'Access-Control-Allow-Origin': '*'
    });
    if (isHead) {
      res.end();
      return;
    }
    streamFile(filePath, res);
  } else {
    const error404Path = path.join(resolvedRoot, '404.html');
    if (fs.existsSync(error404Path)) {
      const error404Stat = fs.statSync(error404Path);
      res.writeHead(404, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': error404Stat.size
      });
      if (isHead) {
        res.end();
        return;
      }
      streamFile(error404Path, res);
    } else {
      const body = '404 Not Found: ' + reqPath;
      res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': Buffer.byteLength(body)
      });
      if (isHead) {
        res.end();
        return;
      }
      res.end(body);
    }
  }
});

function startServer(port) {
  server.listen(port, () => {
    const url = `http://localhost:${port}`;
    console.log(`\n======================================================`);
    console.log(`  🎬 FELIX ALGORITHM PORTFOLIO LOCAL SERVER DANG CHAY`);
    console.log(`  🔗 01. Work:       ${url}`);
    console.log(`  🔗 02. Gallery:    ${url}/gallery`);
    console.log(`  🔗 03. Commission: ${url}/commission`);
    console.log(`  🔗 04. Contact:    ${url}/contact`);
    console.log(`======================================================\n`);

    if (!process.env.NO_OPEN) {
      exec(`start ${url}`);
    }
  });
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    retryCount++;
    if (retryCount > MAX_PORT_RETRIES) {
      console.error(`Khong tim duoc cong trong sau ${MAX_PORT_RETRIES} lan thu.`);
      process.exit(1);
    }
    const nextPort = PORT + 1;
    console.log(`⚠️  Cong ${PORT} dang ban, tu dong chuyen sang cong ${nextPort}...`);
    PORT = nextPort;
    startServer(PORT);
  } else {
    console.error('Loi server:', err);
  }
});

if (require.main !== module) {
  module.exports = server;
} else {
  startServer(PORT);
}
