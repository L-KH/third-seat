const test = require('node:test');
const assert = require('node:assert/strict');
const {newReference, attendeeLink, doorDecision} = require('../web/gate');
const {webcrypto} = require('node:crypto');

test('station links carry a fresh 128-bit reference and only the selected seat', () => {
  const refs = new Set(Array.from({length: 100}, () => newReference(webcrypto)));
  assert.equal(refs.size, 100);
  const [ref] = refs;
  assert.match(ref, /^[0-9a-f]{32}$/);
  const link = new URL(attendeeLink('https://example.test/x/gate.html?src=staff#debug', 2, 32, ref));
  assert.deepEqual([...link.searchParams], [['board','2'], ['seat','32'], ['ref',ref]]);
  assert.equal(link.hash, '');
  for (const args of [[0,1,ref],[1,33,ref],[1,1,'123'],['2abc',2,ref]]) {
    assert.throws(() => attendeeLink(link, ...args));
  }
});

test('only current owner, same station, first presentation can admit one', () => {
  const current = {owner:'Cy', redeemed:false};
  const session = {owner:'Cy',seen:false};
  assert.equal(doorDecision(current, null, false), 'available');
  assert.equal(doorDecision(current, session, false), 'waiting');
  assert.equal(doorDecision(current, {owner:'Ada'}, false), 'changed');
  const used = {...current,redeemed:true};
  assert.equal(doorDecision(used, null, true), 'spent');
  assert.equal(doorDecision(used, {owner:'Ada'}, true), 'spent');
  assert.equal(doorDecision(used, session, false), 'spent');
  assert.equal(doorDecision(used, session, true), 'admit');
  assert.equal(doorDecision(used, {...session,seen:true}, true), 'previous');
});
