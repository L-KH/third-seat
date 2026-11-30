const test = require('node:test');
const assert = require('node:assert/strict');
const { findRings } = require('../web/live.js');

// An independent oracle enumerates candidate settlement routes. This checks
// the live desk's graph walk when preferences form tails or disjoint rings.
function possibleRoutes(ids) {
  const routes = [];
  function extend(path) {
    if (path.length >= 2) routes.push(path);
    for (const id of ids) {
      if (id > path[0] && !path.includes(id)) extend([...path, id]);
    }
  }
  for (const id of ids) extend([id]);
  return routes;
}

test('desk finds exactly the consented rings in every four-seat board', () => {
  const ids = [1, 2, 3, 4];
  const alternatives = ids.map(id => [0, ...ids.filter(other => other !== id)]);
  const routes = possibleRoutes(ids);
  for (let config = 0; config < 4 ** 4; config++) {
    for (let spentMask = 0; spentMask < 16; spentMask++) {
      const seats = ids.map((id, i) => ({
        id,
        wanted: alternatives[i][Math.floor(config / (4 ** i)) % 4],
        revision: id * 11,
        redeemed: Boolean(spentMask & (1 << i))
      }));
      const expected = routes.filter(route => route.every((id, i) => {
        const seat = seats[id - 1];
        return !seat.redeemed && seat.wanted === route[(i + 1) % route.length];
      })).map(route => ({route, revisions: route.map(id => id * 11)}));
      const actual = findRings(seats);
      const byStart = (a, b) => a.route[0] - b.route[0];
      assert.deepEqual(actual.sort(byStart), expected.sort(byStart),
        'preferences ' + config + ', spent mask ' + spentMask);
    }
  }
});
