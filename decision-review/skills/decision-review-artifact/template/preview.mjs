import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const templateDir = dirname(fileURLToPath(import.meta.url));

const CONTENT_TYPES = {
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

const PAGE_HEAD = '<!doctype html><html{theme}><head><meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover"><style>:root{color-scheme:light;padding:env(safe-area-inset-top,0px) 0 env(safe-area-inset-bottom,0px)}body{margin:0;font:14px system-ui,sans-serif}img{max-width:100%}[hidden]{display:none!important}</style></head><body>';
const PAGE_TAIL = '</body></html>';

export async function renderPage(theme, { beforePage = '', afterPage = '' } = {}) {
  const file = await readFile(join(templateDir, 'index.html'), 'utf8');
  const themeAttribute = theme === 'dark' || theme === 'light' ? ` data-theme="${theme}"` : '';
  return PAGE_HEAD.replace('{theme}', themeAttribute) + beforePage + file + afterPage + PAGE_TAIL;
}

async function servePage(url, response) {
  const page = await renderPage(url.searchParams.get('theme'));
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(page);
}

async function serveDeckFile(deckDir, pathname, response) {
  let relativePath;
  try {
    relativePath = decodeURIComponent(pathname);
  } catch {
    response.writeHead(400).end('bad path');
    return;
  }
  const target = resolve(deckDir, `.${relativePath}`);
  if (target !== deckDir && !target.startsWith(deckDir + sep)) {
    response.writeHead(403).end('forbidden');
    return;
  }
  try {
    const body = await readFile(target);
    response.writeHead(200, { 'content-type': CONTENT_TYPES[extname(target).toLowerCase()] ?? 'application/octet-stream' });
    response.end(body);
  } catch {
    response.writeHead(404).end('not found');
  }
}

export function startPreview(deckDirectory, port, extraRoutes = {}) {
  const deckDir = resolve(deckDirectory);
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      if (Object.hasOwn(extraRoutes, url.pathname)) await extraRoutes[url.pathname](url, response);
      else if (url.pathname === '/') await servePage(url, response);
      else await serveDeckFile(deckDir, url.pathname, response);
    } catch (error) {
      if (error?.code === 'ERR_INVALID_URL') response.writeHead(400).end('bad request');
      else response.writeHead(500).end(String(error));
    }
  });
  return new Promise((resolveStart, rejectStart) => {
    server.once('error', rejectStart);
    server.listen(port, () => resolveStart(server));
  });
}

async function isEntryPoint() {
  try {
    return import.meta.url === pathToFileURL(await realpath(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (await isEntryPoint()) {
  const [deckArgument, portArgument] = process.argv.slice(2);
  const port = portArgument === undefined ? 0 : Number(portArgument);
  const portIsValid = Number.isInteger(port) && port >= 0 && port <= 65535 && portArgument?.trim() !== '';
  if (!deckArgument || (portArgument !== undefined && !portIsValid)) {
    console.error('usage: node preview.mjs <deck-dir> [port]  (port: integer 0-65535)');
    process.exit(1);
  }
  const server = await startPreview(deckArgument, port);
  console.log(`http://localhost:${server.address().port}/`);
}
