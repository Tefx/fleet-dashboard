import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workshopViewport } from '../web/workshop-scroll.mjs';

const roster = [...'abcdefghijklmnopqrstuvwx'];
const visible = view => view.keys.slice(view.first, view.last).join('');

test('adjacent navigation pans once a selection reaches the outside column', () => {
  let view = workshopViewport(roster, 5);
  assert.equal(visible(view), 'abcde');
  for (const [selected, seats] of [['b', 'abcde'], ['c', 'abcde'], ['d', 'abcde'], ['e', 'bcdef'], ['f', 'cdefg']]) {
    view = workshopViewport(roster, 5, view, { selected, reveal: true });
    assert.equal(visible(view), seats);
    assert.equal(view.jump, false);
  }
  view = workshopViewport(roster, 5, view, { selected: 'c', reveal: true });
  assert.equal(visible(view), 'bcdef');
});

test('center from the index clamps to the ends without stepping through intervening seats', () => {
  let view = workshopViewport(roster, 5);
  view = workshopViewport(roster, 5, view, { selected: 'm', center: true });
  assert.equal(visible(view), 'klmno');
  assert.equal(view.jump, true);
  view = workshopViewport(roster, 5, view, { selected: 'x', center: true });
  assert.equal(visible(view), 'tuvwx');
  assert.equal(view.end, roster.length);
  assert.equal(view.progress, 1);
  view = workshopViewport(roster, 5, view, { selected: 'a', center: true });
  assert.equal(visible(view), 'abcde');
  assert.equal(view.start, 0);
  assert.equal(view.progress, 0);
});

test('inventory changes preserve the selected screen column and fall back to a surviving neighbor', () => {
  const initial = workshopViewport(roster, 5, null, { selected: 'm', center: true });
  const more = ['new', ...roster.slice(0, 12), 'between', ...roster.slice(12)];
  const withAdditions = workshopViewport(more, 5, initial, { selected: 'm' });
  assert.equal(visible(withAdditions), 'lbetweenmno');
  assert.equal(withAdditions.keys.indexOf('m') - withAdditions.offset, 2);
  assert.equal(withAdditions.jump, false);
  const fewer = more.filter(key => key !== 'm' && key !== 'l');
  const withRemovals = workshopViewport(fewer, 5, withAdditions, { selected: 'm' });
  assert.equal(withRemovals.keys.indexOf('between') - withRemovals.offset, 1);
  assert.equal(withRemovals.jump, false);
});

test('virtualized seats include one neighbor on either side and tolerate viewport changes', () => {
  const start = workshopViewport(roster, 5);
  assert.deepEqual([start.first, start.last, start.start, start.end], [0, 5, 0, 6]);
  const middle = workshopViewport(roster, 5, start, { selected: 'm', center: true });
  assert.deepEqual([middle.first, middle.last, middle.start, middle.end], [10, 15, 9, 16]);
  const narrower = workshopViewport(roster, 3, middle, { selected: 'm', reveal: true });
  assert.deepEqual([narrower.first, narrower.last, narrower.start, narrower.end], [11, 14, 10, 15]);
  assert.equal(visible(narrower), 'lmn');
  const empty = workshopViewport([], 0, narrower, { selected: 'm' });
  assert.deepEqual([empty.first, empty.last, empty.start, empty.end], [0, 0, 0, 0]);
});
