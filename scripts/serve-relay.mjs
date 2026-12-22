import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
for (const [site, port] of [
  ['planner', 4281],
  ['source', 4282],
]) {
  const dir = await realpath(resolve('dist-relay', site));
  const headers = (await readFile(resolve(dir, '_headers'), 'utf8'))
    .trim()
    .split('\n\n')
    .map((block) => block.split('\n'));
  createServer(async (req, res) => {
    try {
      if (!['HEAD', 'GET'].includes(req.method)) throw Error();
      const url = new URL(req.url, 'http://127.0.0.1');
      const name = decodeURIComponent(url.pathname);
      const file = await realpath(resolve(dir, '.' + (name === '/' ? '/index.html' : name)));
      if (!file.startsWith(dir + sep) || !mime[extname(file)]) throw Error();
      const content = await readFile(file);
      for (const [pattern, ...lines] of headers) {
        if (
          pattern.includes('*')
            ? name.startsWith(pattern.split('*')[0]) && name.endsWith(pattern.split('*')[1])
            : pattern === name
        ) {
          for (const line of lines) {
            const pos = line.indexOf(':');
            res.setHeader(line.slice(0, pos).trim(), line.slice(pos + 1).trim());
          }
        }
      }
      res.setHeader('Content-Type', mime[extname(file)]);
      res.end(content);
    } catch {
      res.writeHead(404);
      res.end();
    }
  }).listen(port, '127.0.0.1', () => console.log(site, 'http://127.0.0.1:' + port));
}
