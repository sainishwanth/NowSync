import { test } from 'node:test';
import assert from 'node:assert/strict';
import { job } from './fake.mjs';
import { explain, receipt } from '../dist/messages.js';

const said = more => receipt(job(more));

test('only a matched and captured text is called verified', () => {
  assert.equal(said({ state: 'verified', value: 'matched', capture: 'proven' }).level, 'info');
  assert.match(said({ state: 'verified', value: 'matched', capture: 'proven' }).text, /^Verified/);
  for (const more of [
    { state: 'verified' }, { state: 'verified', value: 'matched', capture: 'unknown' }, { state: 'verified', value: 'matched', capture: 'not_proven' },
    { state: 'saved', value: 'matched', capture: 'not_proven' }, { state: 'unknown', value: 'matched', capture: 'unknown' },
    { state: 'unknown', value: 'unknown', capture: 'unknown' }, { state: 'held' }, { state: 'rejected' }, { state: 'conflict' }, { state: 'dispatching' },
  ]) {
    const { level, text } = said(more);
    assert.notEqual(level, 'info', JSON.stringify(more));
    assert.doesNotMatch(text, /verified/i, JSON.stringify(more));
  }
});

test('every end of a push has its own words', () => {
  assert.match(said({ state: 'saved', value: 'matched', capture: 'not_proven' }).text, /^Saved, capture not proven/);
  assert.match(said({ state: 'rejected', problems: ['update_rejected'] }).text, /^Rejected/);
  assert.match(said({ state: 'held', problems: ['set_changed'] }).text, /^Held.*Nothing was sent.*update set.*changed/);
  assert.match(said({ state: 'unknown' }).text, /^Unknown.*Do not push again/);
});

test('a conflict says whether the text was sent', () => {
  assert.match(said({ state: 'conflict', problems: ['stale_base'] }).text, /^Conflict.*Nothing was sent/);
  const sent = said({ state: 'conflict', value: 'mismatch', capture: 'unknown', problems: ['overlap_possible'] }).text;
  assert.match(sent, /^Conflict.*was sent/);
  assert.doesNotMatch(sent, /Nothing was sent/);
});

test('a name from the instance cannot become a link in a notification', () => {
  assert.doesNotMatch(said({ state: 'held', name: '[x](command:evil)' }).text, /\[x\]\(/);
});

test('an unknown outcome is shown as it is', () => {
  assert.match(explain('some_new_outcome'), /some_new_outcome/);
});
