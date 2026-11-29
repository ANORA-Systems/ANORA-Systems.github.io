// Tests for js/time-calculator.js, the time calculator in the benchmark page's hero.
// A slip here goes unnoticed on the page but overstates the time saved: one or two
// products must not come out faster than one product alone, and the formatting must
// match what the build writes for 100 products (calc_duration in _build/build.py).
//
// Run from the repo root (Node 20+, no dependencies): node --test
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const calc = require('../js/time-calculator.js');

const FIGURES = { seconds: 18.5, parallel: 3, manualMinutes: 23.0135 };

test('one, two and three products take as long as one: they run side by side', () => {
    for (const count of [1, 2, 3]) {
        assert.equal(calc.specscoutSeconds(count, 18.5, 3), 18.5);
    }
    assert.equal(calc.specscoutSeconds(4, 18.5, 3), 37);
    assert.equal(calc.specscoutSeconds(6, 18.5, 3), 37);
    assert.equal(calc.specscoutSeconds(7, 18.5, 3), 55.5);
});

test('SpecScout is never faster per product than one product alone', () => {
    for (let count = 1; count <= 50; count++) {
        assert.ok(calc.specscoutSeconds(count, 18.5, 3) >= 18.5 * count / 3, `count ${count}`);
        assert.ok(calc.specscoutSeconds(count, 18.5, 3) >= 18.5, `count ${count}`);
    }
});

test('the SpecScout bar follows the time to true scale, longest for one product', () => {
    const bar = (count) => calc.barPercent(count, FIGURES);
    assert.ok(Math.abs(bar(1) - 18.5 / (23.0135 * 60) * 100) < 1e-9);
    assert.ok(Math.abs(bar(2) - bar(1) / 2) < 1e-9);
    assert.ok(Math.abs(bar(3) - bar(1) / 3) < 1e-9);
    assert.ok(Math.abs(bar(4) - bar(2)) < 1e-9);
    assert.ok(bar(1) > bar(2) && bar(2) > bar(3));
    for (let count = 1; count <= 1000; count++) assert.ok(bar(count) >= bar(3) - 1e-9, `count ${count}`);
});

test('by hand, products take one after the other', () => {
    assert.equal(calc.manualSeconds(1, 23), 1380);
    assert.equal(calc.manualSeconds(2, 23), 2760);
});

test('the results read as on the page, in both languages', () => {
    assert.deepEqual(calc.results(1, FIGURES, 'de'), { specscout: '18,5 s', manual: '~23 min', days: '' });
    assert.deepEqual(calc.results(2, FIGURES, 'de'), { specscout: '18,5 s', manual: '~46 min', days: '' });
    assert.deepEqual(calc.results(100, FIGURES, 'de'), { specscout: '~10 min', manual: '~38 h', days: '≈ 4,8 Arbeitstage' });
    assert.deepEqual(calc.results(100, FIGURES, 'en'), { specscout: '~10 min', manual: '~38 h', days: '≈ 4.8 working days' });
    assert.deepEqual(calc.results(5000, FIGURES, 'de'), { specscout: '~8,6 h', manual: '~1.918 h', days: '≈ 240 Arbeitstage' });
    assert.deepEqual(calc.results(5000, FIGURES, 'en'), { specscout: '~8.6 h', manual: '~1,918 h', days: '≈ 240 working days' });
});

test('short times stay in seconds, then minutes, then hours', () => {
    assert.equal(calc.duration(37, 'de'), '37 s');
    assert.equal(calc.duration(89, 'de'), '89 s');
    assert.equal(calc.duration(90, 'de'), '~2 min');
    assert.equal(calc.duration(3599, 'de'), '~60 min');
    assert.equal(calc.duration(3600, 'de'), '~1 h');
    assert.equal(calc.duration(5 * 3600 + 900, 'en'), '~5.3 h');
});

test('working days show from one full day on', () => {
    assert.equal(calc.workingDays(7.9 * 3600, 'de'), '');
    assert.equal(calc.workingDays(8 * 3600, 'de'), '≈ 1 Arbeitstag');
    assert.equal(calc.workingDays(8 * 3600, 'en'), '≈ 1 working day');
    assert.equal(calc.workingDays(12 * 3600, 'de'), '≈ 1,5 Arbeitstage');
});

test('only whole counts from 1 to the maximum are taken', () => {
    assert.equal(calc.parseCount('100'), 100);
    assert.equal(calc.parseCount(' 7 '), 7);
    assert.equal(calc.parseCount('2.9'), 2);
    assert.equal(calc.parseCount(''), null);
    assert.equal(calc.parseCount('0'), null);
    assert.equal(calc.parseCount('-5'), null);
    assert.equal(calc.parseCount('abc'), null);
    assert.equal(calc.parseCount('999999'), calc.MAX_COUNT);
});
