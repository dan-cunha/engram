import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const thisFile = fileURLToPath(import.meta.url);

export function loadValidateDeck() {
  const html = readFileSync(join(dirname(thisFile), 'index.html'), 'utf8');
  const match = html.match(/<script id="deck-rules">([\s\S]*?)<\/script>/);
  if (!match) throw new Error('index.html has no <script id="deck-rules"> block');
  return new Function(`${match[1]}\nreturn validateDeck;`)();
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

function exhibitImageSources(exhibit, where) {
  if (!isObject(exhibit)) return [];
  if (exhibit.type === 'image') return [[exhibit.src, where]];
  if (exhibit.type === 'pair') {
    return [
      [isObject(exhibit.before) ? exhibit.before.src : undefined, `${where} before`],
      [isObject(exhibit.after) ? exhibit.after.src : undefined, `${where} after`],
    ];
  }
  return [];
}

function exhibitFileProblem(dataDir, src) {
  let directory = dataDir;
  for (const segment of src.split('/').filter((part) => part !== '' && part !== '.')) {
    let entries;
    try {
      entries = readdirSync(directory);
    } catch {
      return 'not found';
    }
    if (!entries.includes(segment)) {
      return entries.some((entry) => entry.toLowerCase() === segment.toLowerCase())
        ? 'not found (path case differs from the file on disk)'
        : 'not found';
    }
    directory = join(directory, segment);
  }
  return statSync(directory, { throwIfNoEntry: false })?.isFile() ? null : 'is not a file';
}

function isRejectedByDeckRules(src) {
  return src.trim() === ''
    || !/^[A-Za-z0-9_.\-\/]+$/.test(src)
    || src.startsWith('/')
    || src.split('/').includes('..');
}

const CARD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

function missingImageErrors(deck, dataDir) {
  const errors = [];
  const cards = Array.isArray(deck?.cards) ? deck.cards : [];
  cards.forEach((card, cardIndex) => {
    if (!isObject(card)) return;
    const usableId = typeof card.id === 'string' && CARD_ID_PATTERN.test(card.id);
    const cardLabel = usableId ? `card ${card.id}` : `card #${cardIndex + 1}`;
    const options = Array.isArray(card.options) ? card.options : [];
    const exhibits = [
      [card.exhibit, `${cardLabel} exhibit`],
      ...options.map((option, index) => [isObject(option) ? option.exhibit : undefined, `${cardLabel} option ${index + 1} exhibit`]),
    ];
    for (const [exhibit, where] of exhibits) {
      for (const [src, label] of exhibitImageSources(exhibit, where)) {
        if (typeof src !== 'string' || /^data:/i.test(src) || isRejectedByDeckRules(src)) continue;
        const problem = exhibitFileProblem(dataDir, src);
        if (problem) errors.push(`${label}: src ${JSON.stringify(src)} ${problem}`);
      }
    }
  });
  return errors;
}

function runCli(argv) {
  if (argv.length !== 1) {
    console.error('usage: node check.mjs <path/to/data.json>');
    return 1;
  }
  const [dataPath] = argv;
  let raw;
  try {
    raw = readFileSync(dataPath, 'utf8');
  } catch (error) {
    console.error(`cannot read ${dataPath}: ${error.message}`);
    return 1;
  }
  let deck;
  try {
    deck = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (error) {
    console.error(`${dataPath} is not valid JSON: ${error.message}`);
    return 1;
  }
  const errors = [...loadValidateDeck()(deck), ...missingImageErrors(deck, dirname(dataPath))];
  if (errors.length > 0) {
    console.error(errors.join('\n'));
    return 1;
  }
  const cardCount = deck.cards.length;
  console.log(`ok: ${cardCount} ${cardCount === 1 ? 'card' : 'cards'}`);
  return 0;
}

function isEntryPoint() {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  process.exitCode = runCli(process.argv.slice(2));
}
