import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromeSkipReason, drive } from './drive.mjs';

const sampleDeckDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'sample');
const STORAGE_KEY = 'decision-page:decision-template-sample';

const FAKE_CLAUDE = `
(() => {
  const docs = new Map();
  const db = {
    collection: () => ({
      get: async () => ({ docs: [] }),
      doc: (id) => ({ set: async (body) => { docs.set(id, JSON.parse(JSON.stringify(body))); } }),
    }),
  };
  window.__docs = docs;
  window.claude = { use: async (name) => (name === 'db' ? db : null) };
})();`;

const STEPS = `
const tick = () => new Promise((done) => requestAnimationFrame(() => done()));
const untilSynced = async () => {
  for (let attempts = 0; syncStatus() !== 'Synced'; attempts++) {
    if (attempts > 200) throw new Error('never synced, status: ' + syncStatus());
    await tick();
  }
};
const count = () => document.querySelector('.count').textContent;
await untilSynced();

const rendered = {
  count: count(),
  ids: state.deck.cards.map((card) => card.id),
  question: document.querySelector('.question').textContent,
  rows: document.querySelectorAll('.row[data-answer]').length,
};

key('1');
key('ArrowLeft');
const answered = {
  count: count(),
  picked: document.querySelector('.row[data-answer="1"]').classList.contains('picked'),
};
await untilSynced();
const afterFirstAnswer = Object.fromEntries(window.__docs);

key('ArrowRight');
key('2');
key('o');
const labelBefore = document.querySelector('#confirm-rest').textContent;
click('#confirm-rest');
await untilSynced();

return {
  rendered,
  answered,
  afterFirstAnswer,
  labelBefore,
  exported: exportMarkdown(),
  exportShown: document.querySelector('#export').textContent,
  local: JSON.parse(localStorage.getItem('${STORAGE_KEY}')),
  synced: Object.fromEntries(window.__docs),
  status: syncStatus(),
};`;

describe('decision page smoke', { skip: chromeSkipReason }, () => {
  let result;
  before(async () => {
    result = await drive(sampleDeckDir, STEPS, { beforePage: FAKE_CLAUDE });
  });

  it('renders the first card of the sample deck', () => {
    assert.deepEqual(result.rendered.ids, ['F2', 'F3', 'F5', 'F9', 'M1']);
    assert.equal(result.rendered.count, '1 of 5 · 0 answered');
    assert.equal(result.rendered.question, 'Cut the Later verdict?');
    assert.equal(result.rendered.rows, 2);
  });

  it('answers a card with a key, then confirms the rest with the recommendation', () => {
    assert.equal(result.answered.count, '1 of 5 · 1 answered');
    assert.equal(result.answered.picked, true);
    assert.equal(result.labelBefore, 'Confirm the remaining 3 with the recommendation');
    const answerOf = (id) => result.local[id].answer;
    assert.deepEqual(['F2', 'F3', 'F5', 'F9', 'M1'].map(answerOf), ['1', '2', '1', '1', '1']);
  });

  it('exports every card by section, matching the overview text', () => {
    assert.equal(result.exportShown, result.exported);
    assert.equal(result.exported, [
      '# Decision page template sample — decisions',
      '',
      '## Do',
      '- F2 — Cut the Later verdict?',
      '  - option 1: Cut it',
      '- F3 — Cap a card at three options?',
      '  - option 2: Cap at four',
      '- F5 — Replace filters with one overview list?',
      '  - option 1: Cut filters, keep the overview list',
      '- F9 — Add undo and ignore Cmd and Ctrl combos?',
      '  - option 1: Add all three',
      '- M1 — Group the export by what the CLI does next?',
      '  - option 1: Grouped as described: Talk first, Do, Your answers, Not doing, Unanswered',
    ].join('\n'));
  });

  it('persists answers to localStorage and syncs them to the database', () => {
    assert.deepEqual(Object.keys(result.afterFirstAnswer), ['F2']);
    assert.equal(result.afterFirstAnswer.F2.answer, '1');
    assert.equal(result.status, 'Synced');
    assert.deepEqual(Object.keys(result.synced).sort(), ['F2', 'F3', 'F5', 'F9', 'M1']);
    assert.deepEqual(result.synced.F3, result.local.F3);
  });
});
