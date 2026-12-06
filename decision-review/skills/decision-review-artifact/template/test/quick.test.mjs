import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromeSkipReason, drive } from './drive.mjs';

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const MIXED_STORAGE_KEY = 'decision-page:quick-fixture';
const QUICK_ONLY_STORAGE_KEY = 'decision-page:quick-only-fixture';

const PRE_ANSWER_Q2 = `localStorage.setItem('${MIXED_STORAGE_KEY}', JSON.stringify({ Q2: { answer: 'no', at: '2026-01-01T00:00:00.000Z' } }));`;

const PRE_ANSWER_Q1_BLANK_OWN = `localStorage.setItem('${MIXED_STORAGE_KEY}', JSON.stringify({ Q1: { answer: 'own', text: '  ', at: '2026-01-01T00:00:00.000Z' } }));`;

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

const SNAPSHOT_HELPERS = `
const count = () => document.querySelector('.count').textContent;
const question = () => document.querySelector('.question')?.textContent ?? null;
const quickRows = () => [...document.querySelectorAll('#quick-list .overview-row')].map((row) => ({
  id: row.querySelector('.overview-row-id').textContent,
  line: row.querySelector('.quick-row-line').textContent,
  answer: row.querySelector('.overview-row-answer').textContent,
  unanswered: row.querySelector('.overview-row-answer').classList.contains('unanswered'),
}));
const snapshot = () => ({
  view: state.view,
  count: count(),
  question: question(),
  quickShown: Boolean(document.querySelector('#quick-approvals')),
  previousDisabled: document.querySelector('[aria-label="Previous card"], [aria-label="Back to quick approvals"]').disabled,
  nextDisabled: document.querySelector('[aria-label="Next card"]').disabled,
});`;

const MIXED_STEPS = `${SNAPSHOT_HELPERS}
const opening = snapshot();
key('1');
const afterFirstFull = snapshot();
key('ArrowRight');
const quickView = { ...snapshot(), rows: quickRows(), approveAll: document.querySelector('#approve-all').textContent };
key('ArrowLeft');
const backOnLastFull = snapshot();
key('ArrowRight');

click('#quick-row-Q1');
const openedQuickCard = { ...snapshot(), previousLabel: document.querySelector('.nav-button').getAttribute('aria-label') };
key('Escape');
const afterEscape = snapshot();

click('#quick-row-Q3');
key('x');
const afterAnsweringQuickCard = { ...snapshot(), rows: quickRows() };

document.activeElement.blur();
key('Enter');
const afterApproveAll = snapshot();
return {
  opening, afterFirstFull, quickView, backOnLastFull, openedQuickCard, afterEscape, afterAnsweringQuickCard, afterApproveAll,
  local: JSON.parse(localStorage.getItem('${MIXED_STORAGE_KEY}')),
  exported: exportMarkdown(),
  overviewRows: [...document.querySelectorAll('#overview-list .overview-row')].map((row) => row.querySelector('.overview-row-id').textContent),
};`;

const QUICK_ONLY_STEPS = `${SNAPSHOT_HELPERS}
const tick = () => new Promise((done) => requestAnimationFrame(() => done()));
const untilSynced = async () => {
  for (let attempts = 0; syncStatus() !== 'Synced'; attempts++) {
    if (attempts > 200) throw new Error('never synced, status: ' + syncStatus());
    await tick();
  }
};
await untilSynced();
const opening = { ...snapshot(), rows: quickRows() };
click('#approve-all');
await untilSynced();
return {
  opening,
  afterApproveAll: snapshot(),
  local: JSON.parse(localStorage.getItem('${QUICK_ONLY_STORAGE_KEY}')),
  synced: Object.fromEntries(window.__docs),
};`;

const BLANK_OWN_STEPS = `${SNAPSHOT_HELPERS}
key('ArrowRight');
key('ArrowRight');
const before = { rows: quickRows(), approveAll: document.querySelector('#approve-all').textContent };
click('#approve-all');
return { before, local: JSON.parse(localStorage.getItem('${MIXED_STORAGE_KEY}')) };`;

const RETURN_STEPS = `${SNAPSHOT_HELPERS}
const focusedId = () => document.activeElement?.id ?? null;
const currentRows = () => [...document.querySelectorAll('#overview-list .overview-row.current')].map((row) => row.id);
const toggleLabel = () => document.querySelector('#overview-toggle').textContent;
key('ArrowRight');
key('ArrowRight');
const focusOnArrival = focusedId();
click('#quick-row-Q1');
key('Escape');
const focusAfterEscape = focusedId();
click('#quick-row-Q3');
key('x');
const focusAfterAnswering = focusedId();
key('o');
const fromQuick = { label: toggleLabel(), currentRows: currentRows() };
key('o');
const focusAfterOverview = focusedId();
click('#quick-row-Q1');
key('o');
const fromQuickCard = { label: toggleLabel(), currentRows: currentRows() };
return { focusOnArrival, focusAfterEscape, focusAfterAnswering, fromQuick, focusAfterOverview, fromQuickCard };`;

describe('quick cards', { skip: chromeSkipReason }, () => {
  let mixed;
  let quickOnly;
  let blankOwn;
  let returns;
  before(async () => {
    mixed = await drive(join(fixturesDir, 'quick'), MIXED_STEPS, { beforePage: PRE_ANSWER_Q2 });
    blankOwn = await drive(join(fixturesDir, 'quick'), BLANK_OWN_STEPS, { beforePage: PRE_ANSWER_Q1_BLANK_OWN });
    returns = await drive(join(fixturesDir, 'quick'), RETURN_STEPS);
    quickOnly = await drive(join(fixturesDir, 'quick-only'), QUICK_ONLY_STEPS, { beforePage: FAKE_CLAUDE });
  });

  it('walks only the full cards, counting every card as answered', () => {
    assert.equal(mixed.opening.view, 'card');
    assert.equal(mixed.opening.question, 'Ship the redesign now?');
    assert.equal(mixed.opening.count, '1 of 3 · 1 answered');
    assert.equal(mixed.afterFirstFull.question, 'Cap a card at three options?');
    assert.equal(mixed.afterFirstFull.count, '2 of 3 · 2 answered');
  });

  it('shows Quick approvals after the last full card, one row per quick card', () => {
    assert.equal(mixed.quickView.view, 'quick');
    assert.equal(mixed.quickView.quickShown, true);
    assert.equal(mixed.quickView.count, '3 of 3 · 2 answered');
    assert.equal(mixed.quickView.nextDisabled, true);
    assert.equal(mixed.quickView.previousDisabled, false);
    assert.equal(mixed.quickView.approveAll, 'Approve allEnter');
    assert.deepEqual(mixed.quickView.rows, [
      { id: 'Q1', line: 'Rename the helper to match its module? → Rename it', answer: 'Unanswered', unanswered: true },
      { id: 'Q2', line: 'Drop the unused flag? → Drop it', answer: 'X  Don\'t do this', unanswered: false },
      { id: 'Q3', line: 'Pin the dev dependency version? → Pin it', answer: 'Unanswered', unanswered: true },
      { id: 'Q4', line: 'Delete the stale fixture file? → Delete it', answer: 'Unanswered', unanswered: true },
    ]);
    assert.equal(mixed.backOnLastFull.question, 'Cap a card at three options?');
  });

  it('opens a quick row in the card view and returns to Quick approvals', () => {
    assert.equal(mixed.openedQuickCard.view, 'card');
    assert.equal(mixed.openedQuickCard.question, 'Rename the helper to match its module?');
    assert.equal(mixed.openedQuickCard.previousLabel, 'Back to quick approvals');
    assert.equal(mixed.openedQuickCard.nextDisabled, true);
    assert.equal(mixed.afterEscape.view, 'quick');
    assert.equal(mixed.afterEscape.quickShown, true);
    assert.equal(mixed.afterAnsweringQuickCard.view, 'quick');
    const q3 = mixed.afterAnsweringQuickCard.rows.find((row) => row.id === 'Q3');
    assert.equal(q3.answer, 'X  Don\'t do this');
  });

  it('Approve all fills only unanswered quick cards, then continues to the overview', () => {
    assert.equal(mixed.afterApproveAll.view, 'overview');
    const answerOf = (id) => mixed.local[id]?.answer;
    assert.deepEqual(['F1', 'F2', 'Q1', 'Q2', 'Q3', 'Q4'].map((id) => answerOf(id) ?? null), ['1', null, '1', 'no', 'no', '1']);
    assert.equal(mixed.local.Q2.at, '2026-01-01T00:00:00.000Z');
  });

  it('lists quick cards in the overview and the export like full cards', () => {
    assert.deepEqual(mixed.overviewRows, ['F1', 'Q1', 'F2', 'Q2', 'Q3', 'Q4']);
    assert.equal(mixed.exported, [
      '# Quick cards fixture — decisions',
      '',
      '## Do',
      '- F1 — Ship the redesign now?',
      '  - option 1: Ship now',
      '- Q1 — Rename the helper to match its module?',
      '  - option 1: Rename it',
      '- Q4 — Delete the stale fixture file?',
      '  - option 1: Delete it',
      '',
      '## Not doing',
      '- Q2 — Drop the unused flag?',
      '- Q3 — Pin the dev dependency version?',
      '',
      '## Unanswered',
      '- F2 — Cap a card at three options?',
    ].join('\n'));
  });

  it('opens a quick-only deck on Quick approvals and approves every card', () => {
    assert.equal(quickOnly.opening.view, 'quick');
    assert.equal(quickOnly.opening.quickShown, true);
    assert.equal(quickOnly.opening.count, '1 of 1 · 0 answered');
    assert.equal(quickOnly.opening.question, null);
    assert.equal(quickOnly.opening.rows.length, 3);
    assert.equal(quickOnly.opening.previousDisabled, true);
    assert.equal(quickOnly.afterApproveAll.view, 'overview');
    assert.deepEqual(Object.values(quickOnly.local).map((entry) => entry.answer), ['1', '1', '1']);
    assert.deepEqual(Object.keys(quickOnly.synced).sort(), ['Q1', 'Q2', 'Q3']);
  });

  it('Approve all treats a blank write-in as unanswered, agreeing with the rows', () => {
    const q1 = blankOwn.before.rows.find((row) => row.id === 'Q1');
    assert.equal(q1.unanswered, true);
    assert.equal(blankOwn.before.approveAll, 'Approve allEnter');
    assert.equal(blankOwn.local.Q1.answer, '1');
  });

  it('puts focus on the row just left, or on Approve all otherwise', () => {
    assert.equal(returns.focusOnArrival, 'approve-all');
    assert.equal(returns.focusAfterEscape, 'quick-row-Q1');
    assert.equal(returns.focusAfterAnswering, 'quick-row-Q3');
    assert.equal(returns.focusAfterOverview, 'approve-all');
  });

  it('labels the overview toggle and marks the current row by where the overview was entered from', () => {
    assert.deepEqual(returns.fromQuick, { label: 'Back to quick approvals', currentRows: [] });
    assert.deepEqual(returns.fromQuickCard, { label: 'Back to card', currentRows: ['overview-row-Q1'] });
  });
});
