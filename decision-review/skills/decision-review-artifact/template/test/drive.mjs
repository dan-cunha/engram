import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderPage, startPreview } from '../preview.mjs';

export const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const chromeSkipReason = existsSync(CHROME_PATH) ? false : `Chrome is not installed at ${CHROME_PATH}`;

const CHROME_TIMEOUT_MS = 60_000;
const DRIVE_ROUTE = '/drive';
// Headless Chrome under a virtual-time budget sometimes stops delivering animation frames, which hangs every rAF wait in the steps.
const TIMER_BACKED_FRAMES = 'window.requestAnimationFrame = (callback) => setTimeout(() => callback(performance.now()), 16);';

function inlineScript(source) {
  return `<script>${source.replaceAll('</script', '<\\/script')}</script>`;
}

function driverScript(steps) {
  return inlineScript(`(async () => {
const tick = () => new Promise((done) => requestAnimationFrame(() => done()));
const key = (name, options = {}) => {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...options });
  (document.activeElement ?? document.body).dispatchEvent(event);
  return event.defaultPrevented;
};
const click = (selector) => {
  const element = document.querySelector(selector);
  if (!element) throw new Error('click: nothing matches ' + selector);
  element.click();
};
const type = (selector, text) => {
  const element = document.querySelector(selector);
  if (!element) throw new Error('type: nothing matches ' + selector);
  element.value = text;
  element.dispatchEvent(new Event('input', { bubbles: true }));
};
let result;
try {
  for (let attempts = 0; !document.querySelector('#card-extras, #quick-approvals'); attempts++) {
    if (attempts > 100) throw new Error('neither the card screen nor the quick approvals screen appeared');
    await tick();
  }
  result = await (async () => {
${steps}
  })();
} catch (error) {
  result = { driveError: String(error?.stack ?? error) };
}
const output = document.createElement('pre');
output.id = 'drive-result';
output.hidden = true;
output.textContent = JSON.stringify(result ?? null);
document.body.append(output);
})();`);
}

function startDriveServer(deckDir, { steps = '', beforePage = '' } = {}) {
  const route = async (url, response) => {
    const page = await renderPage(url.searchParams.get('theme'), {
      beforePage: inlineScript(TIMER_BACKED_FRAMES) + (beforePage ? inlineScript(beforePage) : ''),
      afterPage: driverScript(steps),
    });
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(page);
  };
  return startPreview(deckDir, 0, { [DRIVE_ROUTE]: route });
}

function driveUrl(server, query = '') {
  return `http://localhost:${server.address().port}${DRIVE_ROUTE}${query}`;
}

function runChrome(flags, url) {
  return new Promise((resolve, reject) => {
    const chrome = spawn(CHROME_PATH, [...flags, url], { stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks = [];
    const timer = setTimeout(() => {
      chrome.kill('SIGKILL');
      reject(new Error(`Chrome did not finish within ${CHROME_TIMEOUT_MS}ms`));
    }, CHROME_TIMEOUT_MS);
    chrome.stdout.on('data', (chunk) => chunks.push(chunk));
    chrome.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    chrome.on('close', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}

function decodeEntities(text) {
  return text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&amp;', '&');
}

function parseDriveResult(dom) {
  const match = dom.match(/<pre id="drive-result"[^>]*>([\s\S]*?)<\/pre>/);
  if (!match) throw new Error(`the driver wrote no result; the page dump began: ${dom.slice(0, 300)}`);
  const result = JSON.parse(decodeEntities(match[1]));
  if (result?.driveError) throw new Error(`the steps failed in the page: ${result.driveError}`);
  return result;
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
}

export async function drive(deckDir, steps, serverOptions = {}) {
  const server = await startDriveServer(deckDir, { steps, ...serverOptions });
  const profileDir = await mkdtemp(join(tmpdir(), 'decision-drive-'));
  try {
    const flags = [
      '--headless',
      '--dump-dom',
      '--virtual-time-budget=5000',
      '--window-size=1280,800',
      `--user-data-dir=${profileDir}`,
    ];
    return parseDriveResult(await runChrome(flags, driveUrl(server)));
  } finally {
    await closeServer(server);
    await rm(profileDir, { recursive: true, force: true });
  }
}
