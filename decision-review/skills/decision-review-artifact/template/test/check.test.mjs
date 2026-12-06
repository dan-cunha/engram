import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadValidateDeck } from '../check.mjs';

const templateDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixturePath = join(templateDir, 'fixtures', 'sample', 'data.json');
const checkPath = join(templateDir, 'check.mjs');

test('check.mjs accepts the sample fixture and rejects a deck with too many options', () => {
  const validateDeck = loadValidateDeck();
  const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
  assert.deepEqual(validateDeck(fixture), []);

  const broken = structuredClone(fixture);
  broken.cards[0].options = Array(9).fill({ text: 'Option' });
  assert.notDeepEqual(validateDeck(broken), []);

  const cli = spawnSync(process.execPath, [checkPath, fixturePath], { encoding: 'utf8' });
  assert.equal(cli.status, 0);
  assert.equal(cli.stdout.trim(), 'ok: 5 cards');
});

test('check.mjs requires a known why_user on every card', () => {
  const validateDeck = loadValidateDeck();
  const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));

  const missing = structuredClone(fixture);
  delete missing.cards[0].why_user;
  assert.deepEqual(validateDeck(missing), [
    'card F2: why_user is required (one of taste, scope, outward, money, others-work, conflict, only-you)',
  ]);

  const unknown = structuredClone(fixture);
  unknown.cards[1].why_user = 'because';
  assert.deepEqual(validateDeck(unknown), [
    'card F3: why_user "because" is not one of taste, scope, outward, money, others-work, conflict, only-you',
  ]);
});

test('check.mjs accepts why_dan as a legacy alias for why_user', () => {
  const validateDeck = loadValidateDeck();
  const legacy = JSON.parse(readFileSync(fixturePath, 'utf8'));
  for (const card of legacy.cards) {
    card.why_dan = card.why_user;
    delete card.why_user;
  }
  assert.deepEqual(validateDeck(legacy), []);

  legacy.cards[1].why_dan = 'because';
  assert.deepEqual(validateDeck(legacy), [
    'card F3: why_dan "because" is not one of taste, scope, outward, money, others-work, conflict, only-you',
  ]);
});

test('check.mjs rejects a card carrying both why_user and why_dan', () => {
  const validateDeck = loadValidateDeck();
  const both = JSON.parse(readFileSync(fixturePath, 'utf8'));
  both.cards[0].why_dan = both.cards[0].why_user;
  assert.deepEqual(validateDeck(both), ['card F2: has both why_user and why_dan: keep why_user only']);
});

test('check.mjs reports a bad why_user alongside the both-fields error in one pass', () => {
  const validateDeck = loadValidateDeck();
  const both = JSON.parse(readFileSync(fixturePath, 'utf8'));
  both.cards[0].why_dan = 'taste';
  both.cards[0].why_user = 'tast';
  assert.deepEqual(validateDeck(both), [
    'card F2: has both why_user and why_dan: keep why_user only',
    'card F2: why_user "tast" is not one of taste, scope, outward, money, others-work, conflict, only-you',
  ]);
});

const sampleDeck = () => JSON.parse(readFileSync(fixturePath, 'utf8'));
const quickCard = (id) => ({
  id,
  quick: true,
  why_user: 'taste',
  question: 'Rename the helper?',
  where: 'lib/helpers.js',
  context: 'Trivial rename with one obvious answer.',
  options: [{ text: 'Rename it' }],
});
const fullCard = (id) => ({ ...quickCard(id), quick: undefined, options: [{ text: 'Rename it' }, { text: 'Leave it' }] });
const deckWith = (cards) => ({ ...sampleDeck(), cards });

test('quick cards: a valid quick card is accepted', () => {
  const validateDeck = loadValidateDeck();
  const deck = sampleDeck();
  deck.cards.push(quickCard('q1'));
  assert.deepEqual(validateDeck(deck), []);
});

test('quick cards: constraints reject extra options, exhibits, long context, non-boolean quick', () => {
  const validateDeck = loadValidateDeck();
  const withQuick = (change) => {
    const deck = sampleDeck();
    const card = quickCard('q1');
    change(card);
    deck.cards.push(card);
    return validateDeck(deck);
  };

  assert.deepEqual(withQuick((card) => card.options.push({ text: 'Leave it' })), [
    'card q1: quick card has 2 options (exactly 1: the recommendation)',
  ]);
  assert.deepEqual(withQuick((card) => { card.exhibit = { type: 'terminal', text: 'x' }; }), [
    'card q1: quick card must not have an exhibit',
  ]);
  assert.deepEqual(withQuick((card) => { card.options[0].exhibit = { type: 'terminal', text: 'x' }; }), [
    'card q1 option 1: quick card option must not have an exhibit',
  ]);
  assert.deepEqual(withQuick((card) => { card.conflicts = 'Clashes with the other rename.'; }), [
    'card q1: quick card must not have conflicts (a card with conflicts is not trivial)',
  ]);
  assert.deepEqual(withQuick((card) => { card.context = Array(21).fill('word').join(' '); }), [
    'card q1: context is 21 words (limit 20)',
  ]);
  assert.deepEqual(withQuick((card) => { card.context = Array(20).fill('word').join(' '); }), []);
  assert.deepEqual(withQuick((card) => { card.quick = 'yes'; }), ['card q1: quick must be true or false']);
});

test('quick cards: a full card keeps the 45-word context and multiple options', () => {
  const validateDeck = loadValidateDeck();
  const card = fullCard('f1');
  card.context = Array(45).fill('word').join(' ');
  assert.deepEqual(validateDeck(deckWith([card])), []);
});

test('card caps: more than 10 full cards fails, 10 full plus quick passes, more than 20 quick fails', () => {
  const validateDeck = loadValidateDeck();
  const full = (count) => Array.from({ length: count }, (_, index) => fullCard(`f${index}`));
  const quick = (count) => Array.from({ length: count }, (_, index) => quickCard(`q${index}`));

  assert.deepEqual(validateDeck(deckWith(full(11))), [
    'deck: more than 10 full cards (11): whittle (SKILL.md: a card that fits no why_user is not a card — do the obvious ones yourself) or mark trivial ones quick',
  ]);
  assert.deepEqual(validateDeck(deckWith(full(10))), []);
  assert.deepEqual(validateDeck(deckWith([...full(10), ...quick(20)])), []);
  assert.deepEqual(validateDeck(deckWith(quick(21))), [
    'deck: more than 20 quick cards (21): whittle (SKILL.md: a card that fits no why_user is not a card — do the obvious ones yourself) or fold the rest into fewer cards',
  ]);
  assert.notDeepEqual(validateDeck(deckWith([])), []);
});

test('card caps: a malformed entry is not counted as a full card', () => {
  const validateDeck = loadValidateDeck();
  const full = Array.from({ length: 10 }, (_, index) => fullCard(`f${index}`));
  assert.deepEqual(validateDeck(deckWith([...full, null])), ['card #11: must be an object']);
});
