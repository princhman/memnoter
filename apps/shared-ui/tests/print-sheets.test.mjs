import test from 'node:test';
import assert from 'node:assert/strict';
import { printSheets } from '../src/lib/documents.ts';

// iOS paginates the print copy at one sheet size; each logical page must fit
// one sheet exactly, or the host prints blank or split pages.
test('print sheets keep pages of the first size and turn the other orientation', () => {
  const letter = { width: 816, height: 1056 };
  const landscape = { width: 1056, height: 816 };
  assert.equal(printSheets([letter, { ...letter, width: 820 }]).sheets[1].scale, 816 / 820);
  const a4 = { width: 794, height: 1123 };
  assert.deepEqual(printSheets([letter, landscape, a4]), {
    width: 816, height: 1056,
    sheets: [{ rotate: false, scale: 1 }, { rotate: true, scale: 1 }, { rotate: false, scale: 1056 / 1123 }],
  });
  assert.deepEqual(printSheets([{ width: 960, height: 540 }, { width: 960, height: 540 }]).sheets, [{ rotate: false, scale: 1 }, { rotate: false, scale: 1 }]);
});
