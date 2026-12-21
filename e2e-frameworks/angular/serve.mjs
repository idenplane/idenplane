import { writeFileSync } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('./dist/angular/browser/', import.meta.url));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
};
await access(join(root, 'index.html'));

createServer(async (request, response) => {
  try {
    const { pathname } = new URL(request.url, 'http://localhost:4200');
    const file = extname(pathname) ? pathname : '/index.html';
    const content = await readFile(join(root, file));
    response.writeHead(200, {
      'Content-Type': types[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    response.end(content);
  } catch {
    response.writeHead(404).end();
  }
}).listen(4200, '127.0.0.1', () => {
  console.log('Serving the Angular build at http://localhost:4200');
  // Only signal readiness once this process owns the port.
  if (process.argv[2]) writeFileSync(process.argv[2], '', { flag: 'wx' });
});
