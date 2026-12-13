// Unit tests for the sticker / seller-link helpers (src/lib/seller-link.ts). No server needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanSellerCode, sellerLinkTarget, stickerName, spacedCode, sheets, labelPosition, SELLER_COOKIE_DAYS, STICKERS_PER_SHEET } from '../src/lib/seller-link.ts';

test('seller codes: digits only, exactly 6', () => {
  assert.equal(cleanSellerCode('482917'), '482917');
  assert.equal(cleanSellerCode('482 917'), '482917');
  assert.equal(cleanSellerCode('48291'), null);
  assert.equal(cleanSellerCode('4829170'), null);
  assert.equal(cleanSellerCode(''), null);
  assert.equal(cleanSellerCode(undefined), null);
  assert.equal(spacedCode('482917'), '482 917');
  assert.equal(SELLER_COOKIE_DAYS, 14);
});

test('sticker link: one event → that event, several → pick, none → events page', () => {
  assert.deepEqual(sellerLinkTarget([]), { kind: 'none' });
  assert.deepEqual(sellerLinkTarget([{ slug: 'winter-concert' }]), { kind: 'event', slug: 'winter-concert' });
  const two = [{ slug: 'a' }, { slug: 'b' }];
  assert.deepEqual(sellerLinkTarget(two), { kind: 'pick', events: two });
});

test('sticker name: first initial and full last name', () => {
  assert.equal(stickerName('Maya Rodriguez'), 'M. Rodriguez');
  assert.equal(stickerName('  maya   Rodriguez '), 'M. Rodriguez');
  assert.equal(stickerName('Mary Ann Smith'), 'M. Smith');
  assert.equal(stickerName('Sam Lee Jr.'), 'S. Lee Jr.');
  assert.equal(stickerName('Cher'), 'Cher');
  assert.equal(stickerName(''), '');
});

test('sheets of 10, laid out 2 across × 5 down on Letter paper', () => {
  assert.equal(STICKERS_PER_SHEET, 10);
  assert.deepEqual(sheets([]), []);
  const s = sheets(Array.from({ length: 23 }, (_, i) => i));
  assert.deepEqual(s.map((p) => p.length), [10, 10, 3]);
  assert.equal(s[2][0], 20);
  assert.deepEqual(labelPosition(0), { left: 0.15625, top: 0.5, width: 4, height: 2 });
  assert.deepEqual(labelPosition(1), { left: 4.34375, top: 0.5, width: 4, height: 2 });
  assert.deepEqual(labelPosition(9), { left: 4.34375, top: 8.5, width: 4, height: 2 });
  // Every label fits on an 8.5″ × 11″ page, and none overlap.
  for (let i = 0; i < 10; i++) {
    const p = labelPosition(i);
    assert.ok(p.left >= 0 && p.left + p.width <= 8.5 && p.top >= 0 && p.top + p.height <= 11);
  }
  assert.ok(labelPosition(1).left >= labelPosition(0).left + 4);
});
