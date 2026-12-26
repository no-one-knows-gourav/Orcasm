import assert from 'node:assert';
import { multiply } from './src/math.mjs';

assert.equal(multiply(3, 4), 12);
console.log('All tests passed');
