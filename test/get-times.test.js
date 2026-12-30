import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as SunCalc from '../index.js';

// Locations below sea level (e.g. the Dead Sea shore at about -430 m) pass a
// negative observer height. That used to make sqrt(height) NaN, so every
// sun time came back null with alwaysUp/alwaysDown both false.
test('getTimes handles a negative observer height', () => {
    const date = new Date('2026-06-21T12:00:00Z');
    const seaLevel = SunCalc.getTimes(date, 31.5, 35.5, 0);
    const below = SunCalc.getTimes(date, 31.5, 35.5, -430);

    assert.ok(below.sunrise instanceof Date);
    assert.ok(below.sunset instanceof Date);
    assert.equal(below.alwaysUp, undefined);
    assert.equal(below.alwaysDown, undefined);
    // A raised horizon delays sunrise and advances sunset.
    assert.ok(below.sunrise > seaLevel.sunrise);
    assert.ok(below.sunset < seaLevel.sunset);
});

test('getTimes height effect is monotonic across zero', () => {
    const date = new Date('2026-06-21T12:00:00Z');
    const sunrises = [-430, -10, 0, 10, 430].map(
        height => SunCalc.getTimes(date, 31.5, 35.5, height).sunrise.valueOf());
    for (let i = 1; i < sunrises.length; i++) {
        assert.ok(sunrises[i] < sunrises[i - 1], `height step ${i}`);
    }
});
