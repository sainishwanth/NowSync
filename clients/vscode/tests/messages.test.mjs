import { test } from 'node:test';
import assert from 'node:assert/strict';
import { job } from './fake.mjs';
import { explain, hiddenChanges, receipt } from '../dist/messages.js';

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

test('an unconfirmed update names the script role as a possible cause, also after a later check', () => {
  for (const more of [{ state: 'unknown' }, { state: 'rejected', value: 'not_saved' }]) {
    assert.match(said({ ...more, problems: ['delivery_unknown'] }).text, /possible cause.*403.*snc_required_script_writer_permission/);
  }
});

test('a push that the last check stopped was not sent and not refused', () => {
  const { level, text } = said({ state: 'rejected', problems: ['update_rejected'] });
  assert.equal(level, 'error');
  assert.match(text, /^Not sent:.*last check.*nothing was sent/);
  assert.doesNotMatch(text, /refused|role|403|did not take/i);
  assert.match(explain('unsupported_field'), /class/);
});

test('every end of a push has its own words', () => {
  assert.match(said({ state: 'saved', value: 'matched', capture: 'not_proven' }).text, /^Saved, capture not proven/);
  assert.match(said({ state: 'rejected', value: 'not_saved', problems: ['capture_unknown'] }).text, /^Rejected/);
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

test('a review names what a diff does not show', () => {
  const [lf, dos, mixed] = ['LF', 'CRLF', 'mixed CRLF and LF'];
  const endings = (instance, saved) => `Line endings: instance ${instance}, saved ${saved}`;
  const only = 'Whitespace-only change';
  assert.deepEqual(hiddenChanges('a\r\nb\r\n', 'a\nb\n'), [endings(dos, lf), only]);
  assert.deepEqual(hiddenChanges('a\nb\n', 'a\r\nc\n'), [endings(lf, mixed)]);
  assert.deepEqual(hiddenChanges('a\nb', 'a\nc\n'), ['Final newline: instance no [noeol], saved yes']);
  assert.deepEqual(hiddenChanges('a\nb\n', 'a\nb'), ['Final newline: instance yes, saved no [noeol]', only]);
  // Other lines may have changed their ending, although both texts are mixed.
  assert.deepEqual(hiddenChanges('a\r\nb\nc', 'a\nb\r\nc'), [endings(mixed, mixed), only]);
  assert.deepEqual(hiddenChanges('if (a)  b', 'if (a) b'), [only]);
  // VS Code also breaks a line at a lone carriage return.
  assert.deepEqual(hiddenChanges('a\rb', 'a\nb'), [only]);
});

test('a review of other changes adds nothing', () => {
  assert.deepEqual(hiddenChanges('a\r\nb\r\n', 'a\r\nc\r\n'), []);
  assert.deepEqual(hiddenChanges('', 'a'), []);
  assert.deepEqual(hiddenChanges('same', 'same'), []);
  // A text without a line break has no line ending to compare.
  assert.deepEqual(hiddenChanges('a', 'a\r\nb'), []);
});

test('a stopped job distinguishes uncertain delivery from no dispatch', () => {
  assert.match(said({ state: 'abandoned' }).text, /may still arrive/);
  assert.match(said({ state: 'rejected', problems: ['not_sent'] }).text, /^Not sent:/);
  assert.match(explain('default_set_unknown'), /default update set/);
  assert.match(explain('set_scope_unknown'), /cannot read which application the current update set belongs to.*push again/i);
  assert.match(explain('set_unknown'), /could not be read just now.*try again/i);
  // The report shows it as well as the review.
  assert.doesNotMatch(explain('list_changed'), /review/);
  assert.match(explain('no_text'), /no longer holds/);
  assert.match(explain('queue_full'), /job discard/);
});

test('an unknown outcome is shown as it is', () => {
  assert.match(explain('some_new_outcome'), /some_new_outcome/);
});
