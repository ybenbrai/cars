import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';

import { CIRCUITS } from '../js/data/circuits.js';

test('every circuit has an aerial preview photo', () => {
  for (const circuit of CIRCUITS) {
    const file = `assets/maps/${circuit.reverseOf || circuit.id}.webp`;
    assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), `${circuit.id} needs ${file}`);
  }
});
