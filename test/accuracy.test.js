// Truth-anchored regression gate. Runs SunCalc against the vendored external-truth fixtures
// (JPL Horizons + USNO, see fetch-truth.js) and asserts per-field error stays within tolerance.
// Replaces the old self-referential test.js: expectations come from independent ephemerides,
// not from SunCalc's own output, so internal refactors that stay accurate stay green.
//
// Each tolerance is set just above the level currently achieved, with the eventual TARGET noted.
// Reimplemented functions get tight gates; functions still on the legacy low-order math get
// honest loose gates so the suite is green and truthful as the rewrite progresses. Tighten the
// matching row whenever a function is reimplemented. `node test/validate.js` prints the full
// live distribution behind these numbers.

import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as SunCalc from '../index.js';
import fx from './fixtures.json' with {type: 'json'};
import moonPhases from './moon-phases.json' with {type: 'json'};
import {measure, stats} from './compare.js';

const collectors = measure(SunCalc, fx);

// field -> {mean, max} ceilings, in the field's unit (deg / fraction / km / minutes).
const TOLERANCE = {
    // Sun position — Meeus ch.25 apparent equatorial coords. TARGET ~0.05°; residual is
    // horizon refraction-model divergence vs Horizons' atmosphere.
    'sun.altitude': {mean: 0.12, max: 0.25},
    'sun.azimuth': {mean: 0.02, max: 0.05},
    'sun.angularSep': {mean: 0.12, max: 0.25},

    // Sun times — Meeus ch.15 hour-angle solver on the apparent sunCoords. Sub-0.3-min mean,
    // sub-min max. The harness matches each USNO event to the SunCalc event nearest in absolute
    // time (date+/-1), so SunCalc's solar-noon centring no longer surfaces as a polar day-label
    // artifact (see compare.js nearestTimeDiff).
    'time.sunrise': {mean: 0.4, max: 0.8},
    'time.sunset': {mean: 0.4, max: 0.8},
    'time.solarNoon': {mean: 0.4, max: 0.8},
    'time.dawn': {mean: 0.4, max: 0.8},
    'time.dusk': {mean: 0.4, max: 0.8},

    // Moon position — Meeus ch.47 series + topocentric parallax (ch.40). Residual matches the
    // Sun: horizon refraction-model divergence vs Horizons' atmosphere. azimuth/altitude omitted —
    // angularSep is the headline (raw az error blows up near the zenith).
    'moon.angularSep': {mean: 0.12,  max: 0.25},

    // Moon illumination — Meeus ch.47/48, now essentially exact. TARGET <0.005.
    'moon.fraction': {mean: 0.002, max: 0.005},

    // Moon distance — full ch.47 distance series. TARGET <500 km.
    'moon.distance_km': {mean: 100, max: 100},

    // Moon times — ch.47 series + topocentric parallax, with each crossing bracketed between samples and
    // solved directly against moonHeight (centre altitude + distance-varying semidiameter + horizon
    // refraction). Mean ~0.26 min, max <1 min; the floor is USNO's whole-minute rounding.
    'moontime.rise': {mean: 0.4,  max: 0.9},
    'moontime.set': {mean: 0.4,  max: 0.9},

    // Moon transits — hour angle solved to zero (upper) or 180° (lower) against the ch.47 series.
    'moontime.transit': {mean: 0.4,  max: 0.9},
    'moontime.lowerTransit': {mean: 0.4,  max: 0.9}
};

for (const [field, tol] of Object.entries(TOLERANCE)) {
    test(field, () => {
        const s = stats(collectors[field]);
        assert.ok(s && s.n, `no samples recorded for ${field}`);
        assert.ok(s.mean <= tol.mean, `${field} mean ${s.mean.toFixed(3)} exceeds tolerance ${tol.mean} (n=${s.n})`);
        assert.ok(s.max <= tol.max, `${field} max ${s.max.toFixed(3)} exceeds tolerance ${tol.max} (n=${s.n})`);
    });
}

// No silently-dropped samples: compare.js records a `missing.*` entry whenever external truth has an
// event but SunCalc returns no usable time. Any such entry is a regression (a dropped comparison that
// would otherwise lower the count without failing a tolerance), so the suite must see zero of them.
test('no dropped samples (every truth event has a SunCalc time)', () => {
    const dropped = Object.keys(collectors).filter(k => k.startsWith('missing.'));
    assert.deepEqual(dropped, [],
        `SunCalc produced no time where truth has an event: ${dropped.map(k => `${k.slice(8)} x${collectors[k].length}`).join(', ')}`);
});

// Polar absence contract (R2): when an event genuinely doesn't occur, getTimes/getMoonTimes must
// return null / a flag — never an Invalid Date — and set exactly one of alwaysUp/alwaysDown.
test('getTimes flags polar day/night instead of returning Invalid Date', () => {
    let sawPolar = false;
    for (const loc of fx.locations) {
        for (const date of Object.keys(fx.times[loc.name] ?? {})) {
            const r = SunCalc.getTimes(new Date(`${date}T12:00:00Z`), loc.lat, loc.lng);
            for (const [, rise, set] of SunCalc.times) {
                for (const f of [rise, set]) {
                    assert.ok(!(r[f] instanceof Date && isNaN(r[f])), `${f} is Invalid Date at ${loc.name} ${date}`);
                    assert.ok(r[f] === null || r[f] === undefined || !isNaN(r[f]), `${f} unusable at ${loc.name} ${date}`);
                }
            }
            if (r.sunrise === null && r.sunset === null) {
                sawPolar = true;
                assert.equal(r.alwaysUp === true ? 1 : 0, r.alwaysDown === true ? 0 : 1,
                    `expected exactly one of alwaysUp/alwaysDown at ${loc.name} ${date}`);
            } else {
                assert.equal(r.alwaysUp, undefined, `alwaysUp set on a normal day at ${loc.name} ${date}`);
                assert.equal(r.alwaysDown, undefined, `alwaysDown set on a normal day at ${loc.name} ${date}`);
            }
        }
    }
    assert.ok(sawPolar, 'fixture matrix should include at least one polar day/night case');
});

test('getTimes distinguishes sunrise from sunset near the poles even when they occur in the opposite half-day', () => {
    for (const [date, lat, offset, event, absent] of [
        ['2026-09-25', 89.99, 0, 'sunset', 'sunrise'],
        ['2026-09-20', -89.99, 0, 'sunrise', 'sunset'],
        // Civil days that pick up the same crossings from adjacent solar days.
        ['2026-09-24', 89.99, -420, 'sunset', 'sunrise'],
        ['2026-09-21', -89.99, 540, 'sunrise', 'sunset']
    ]) {
        const times = SunCalc.getTimes(new Date(`${date}T12:00:00Z`), lat, 0, 0, offset);
        assert.equal(times[absent], null, `${date}: unexpected ${absent}`);
        assert.ok(times[event] instanceof Date, `${date}: missing ${event}`);
        const t = times[event].valueOf();
        const before = SunCalc.getPosition(new Date(t - 300000), lat, 0).altitude;
        const after = SunCalc.getPosition(new Date(t + 300000), lat, 0).altitude;
        assert.equal(after > before, event === 'sunrise', `${date}: wrong direction for ${event}`);
    }
});

// Near a grazing contact both crossings can fall within one two-hour sample.
// Check the direction against the position model, independently of the quadratic fit.
test('getMoonTimes keeps close moonrise and moonset on opposite sides of the extremum', () => {
    for (const [date, lat] of [['2026-04-10', -66], ['2021-11-09', -64], ['2020-10-19', 70]]) {
        const lng = 10;
        const m = SunCalc.getMoonTimes(new Date(date), lat, lng, 0);
        const height = (ms) => {
            const p = SunCalc.getMoonPosition(new Date(ms), lat, lng);
            return p.altitude + 0.2725 * Math.asin(6378.14 / p.distance) * 180 / Math.PI + 0.09;
        };
        assert.ok(m.rise && m.set, date);
        assert.ok(height(+m.rise - 60000) < 0 && height(+m.rise + 60000) > 0, `rise on ${date}`);
        assert.ok(height(+m.set - 60000) > 0 && height(+m.set + 60000) < 0, `set on ${date}`);
    }
});

test('getMoonTimes flags no-crossing days instead of returning a bogus time', () => {
    const polar = fx.locations.reduce((a, b) => Math.abs(b.lat) > Math.abs(a.lat) ? b : a);
    for (const date of Object.keys(fx.times[polar.name] ?? {})) {
        const r = SunCalc.getMoonTimes(new Date(`${date}T00:00:00Z`), polar.lat, polar.lng, 0);
        if (r.rise === undefined && r.set === undefined) {
            assert.ok(r.alwaysUp === true || r.alwaysDown === true,
                `expected alwaysUp/alwaysDown flag on ${date} at ${polar.name}`);
        } else {
            assert.ok(!(r.rise instanceof Date && isNaN(r.rise)), `rise Invalid Date ${date}`);
            assert.ok(!(r.set instanceof Date && isNaN(r.set)), `set Invalid Date ${date}`);
        }
    }
});

// regression for #186: on a no-crossing day the alwaysUp/alwaysDown direction must agree with the
// library's own position model, not with an extrapolated parabola extremum that can flip sign.
test('getMoonTimes no-crossing flag matches the actual altitude sign (issue #186)', () => {
    const lat = 78, lng = 78;
    for (const date of ['2022-01-14', '2022-01-15', '2022-01-16']) {
        const r = SunCalc.getMoonTimes(new Date(`${date}T12:00:00Z`), lat, lng, 0);
        assert.equal(r.rise, undefined, `unexpected rise on ${date}`);
        assert.equal(r.set, undefined, `unexpected set on ${date}`);

        const dayStart = new Date(`${date}T00:00:00Z`).valueOf();
        let max = -Infinity, min = Infinity;
        for (let h = 0; h <= 24; h += 0.5) {
            const {altitude} = SunCalc.getMoonPosition(new Date(dayStart + h * 3600e3), lat, lng);
            max = Math.max(max, altitude);
            min = Math.min(min, altitude);
        }
        assert.ok(min > 0, `${date}: moon dips below horizon, fixture assumption wrong`);
        assert.equal(r.alwaysUp, true, `${date}: moon stays up (${min.toFixed(1)}..${max.toFixed(1)}°) but not alwaysUp`);
        assert.equal(r.alwaysDown, false, `${date}: moon stays up but flagged alwaysDown`);
    }
});

// regression for #187: getTimes must anchor to the local solar day containing the input instant.
// Rounding to the nearest UTC noon first put antimeridian longitudes a full day off whenever the
// input landed within minutes of that UTC boundary — the local solar day is ~12 h out of phase there.
test('getTimes resolves the anchored solar day at every longitude (issue #187)', () => {
    const day = Date.UTC(2026, 7, 19, 12), lat = 40, hourMs = 3600e3;
    for (const lng of [-180, -179.9, -179.7, -179.676, -179.6, -90, 0, 90, 179.9, 180]) {
        const anchor = new Date(day - (lng / 15) * hourMs); // that longitude's own local solar noon
        const off = (SunCalc.getTimes(anchor, lat, lng).solarNoon - anchor) / hourMs;
        assert.ok(Math.abs(off) < 1, `lng ${lng}: solarNoon ${off.toFixed(2)} h from local solar noon`);
    }
});

// regression for #189: getMoonTimes must scan the same day getTimes resolves (the local solar day
// containing the instant), not the UTC day, which missed Boston's 20:23 EDT moonrise on Sep 30.
test('getMoonTimes scans the local solar day getTimes resolves (issue #189)', () => {
    const r = SunCalc.getMoonTimes(new Date('2026-09-30T16:00:00Z'), 42.764767, -71.042023);
    assert.ok(r.rise && Math.abs(r.rise - Date.UTC(2026, 9, 1, 0, 23)) < 60e3, `rise ${r.rise?.toISOString()}`);

    const day = Date.UTC(2026, 8, 30, 12), lat = 40, hourMs = 3600e3;
    for (const lng of [-180, -179.7, -90, -71, 0, 90, 179.9, 180]) {
        for (const h of [-6, 0, 6]) {
            const date = new Date(day - (lng / 15 - h) * hourMs);
            const {nadir} = SunCalc.getTimes(date, lat, lng);
            const m = SunCalc.getMoonTimes(date, lat, lng);
            for (const t of [m.rise, m.set, m.transit, m.lowerTransit]) {
                if (t) assert.ok(t >= nadir - 60e3 && t < nadir.valueOf() + 24 * hourMs + 60e3,
                    `lng ${lng} h ${h}: ${t.toISOString()} outside the solar day from ${nadir.toISOString()}`);
            }
        }
    }
});

// on days the Sun barely reaches an altitude, each event lands on its line within its half day or is
// null — never thrown hours or days away by an ill-conditioned step; Horizons times (issue #191).
test('getTimes resolves grazing events or reports them absent (issue #191)', () => {
    const cases = [
        // [date, lat, lng, field, expected UTC time or null]
        ['2026-05-22', 51.5074, -0.1278, 'night', null],
        ['2026-05-22', 51.5074, -0.1278, 'nightEnd', '2026-05-22T00:18:06Z'],
        ['2027-07-26', 52.52, 13.405, 'nightEnd', null],
        ['2027-07-26', 52.52, 13.405, 'night', '2027-07-26T22:50:31Z'],
        ['2026-08-14', 69.6496, 18.956, 'dawn', null],
        ['2026-08-14', 69.6496, 18.956, 'dusk', '2026-08-14T22:14:03Z'],
        ['2026-05-18', 69.6496, 18.956, 'sunrise', '2026-05-17T22:52:02Z'],
        ['2026-07-25', 69.6496, 18.956, 'sunset', '2026-07-25T22:37:09Z'],
        ['2026-04-18', 67, 18.956, 'nauticalDusk', null]
    ];
    for (const [day, lat, lng, field, expected] of cases) {
        const t = SunCalc.getTimes(new Date(`${day}T12:00:00Z`), lat, lng)[field];
        if (expected === null) assert.equal(t, null, `${day} ${field}: ${t?.toISOString()}`);
        else assert.ok(t && Math.abs(t - new Date(expected)) < 60e3, `${day} ${field}: ${t?.toISOString()}`);
    }

    for (let lat = 48; lat <= 72; lat += 0.5) {
        for (let day = 0; day < 365; day += 3) {
            const r = SunCalc.getTimes(new Date(Date.UTC(2026, 0, 1 + day, 12)), lat, 10);
            for (const [angle, riseName, setName] of SunCalc.times) {
                for (const name of [riseName, setName]) {
                    const t = r[name];
                    if (!t) continue;
                    const dt = (t - r.solarNoon) * (name === riseName ? -1 : 1);
                    assert.ok(dt >= 0 && dt <= 43200e3, `${lat} ${day} ${name} outside its half day`);
                    if (angle < -1) { // below the horizon, getPosition adds a constant ~0.484° refraction
                        const alt = SunCalc.getPosition(t, lat, 10).altitude - 0.484;
                        assert.ok(Math.abs(alt - angle) < 0.01, `${lat} ${day} ${name} at ${alt}°`);
                    }
                }
            }
        }
    }
});

// with the observer's UTC offset, both functions resolve the civil day containing the instant
// regardless of its time-of-day, fixing the local-midnight flips of #149 and #174.
test('utcOffset anchors getTimes and getMoonTimes to the civil day', () => {
    const cases = [
        // [civil date, lat, lng, utcOffset in minutes]
        ['2020-10-09', 56, 35, 180], // #149
        ['2022-04-14', -14.415, 128.525, 480], // #174
        ['2026-09-30', 42.764767, -71.042023, -240], // #189
        ['2026-08-19', 40, -179.7, -720],
        ['2026-08-19', 40, 179.7, 720],
        ['2026-08-19', 27.7, 85.3, 345]
    ];
    for (const [date, lat, lng, off] of cases) {
        const start = Date.parse(`${date}T00:00:00Z`) - off * 60e3, end = start + 86400e3;
        for (const ms of [start, start + 43200e3, end - 60e3]) {
            const t = SunCalc.getTimes(new Date(ms), lat, lng, 0, off);
            assert.ok(t.solarNoon >= start && t.solarNoon < end, `${date} ${lng}: solarNoon ${t.solarNoon.toISOString()}`);

            const m = SunCalc.getMoonTimes(new Date(ms), lat, lng, off);
            for (const e of [m.rise, m.set, m.transit, m.lowerTransit]) {
                if (e) assert.ok(e >= start && e < end, `${date} ${lng}: moon event ${e.toISOString()}`);
            }
        }
    }
    const m = SunCalc.getMoonTimes(new Date('2026-09-30T00:00:00-04:00'), 42.764767, -71.042023, -240);
    assert.ok(m.rise && m.set, 'reporter input with offset gets both rise and set');
});

// with an offset, events between civil midnight and the solar nadir come from the neighbouring solar
// day instead of being swapped for the next day's ones (issue #192)
test('getTimes with utcOffset reports only events inside the civil day (issue #192)', () => {
    const cases = [
        // [civil date, lat, lng, utcOffset, field, expected UTC time or null]
        ['2026-06-01', 42.2406, -8.7207, 120, 'night', '2026-05-31T22:11:55Z'],
        ['2026-06-21', 39.4704, 75.9898, 480, 'night', '2026-06-20T16:27:38Z'],
        ['2026-07-25', 69.6492, 18.9553, 120, 'sunset', null]
    ];
    for (const [date, lat, lng, off, field, expected] of cases) {
        const start = Date.parse(`${date}T00:00:00Z`) - off * 60e3;
        for (const ms of [start, start + 43200e3, start + 86400e3 - 1]) {
            const r = SunCalc.getTimes(new Date(ms), lat, lng, 0, off);
            const t = r[field];
            if (expected === null) {
                assert.equal(t, null, `${date} ${field}: ${t?.toISOString()}`);
                assert.equal(r.alwaysUp, true, `${date}: expected alwaysUp`);
            } else assert.ok(t && Math.abs(t - new Date(expected)) < 60e3, `${date} ${field}: ${t?.toISOString()}`);
        }
    }
});

test('getTimes returns null events for NaN or infinite inputs instead of hanging (issue #193)', () => {
    const date = new Date('2026-08-28T12:00:00Z');
    const cases = [
        [date, NaN, NaN], [date, NaN, 10], [date, 48.85, NaN], [new Date('x'), 48.85, 2.35],
        [date, undefined, undefined], [date, 48.85, 2.35, NaN], [date, 48.85, 2.35, 0, NaN], [date, Infinity, 2.35]
    ];
    for (const args of cases) {
        const r = SunCalc.getTimes(...args);
        for (const [, riseName, setName] of SunCalc.times) {
            assert.equal(r[riseName], null, `${args.slice(1)} ${riseName}`);
            assert.equal(r[setName], null, `${args.slice(1)} ${setName}`);
        }
    }
});

// consecutive daily windows must report every meridian crossing exactly once: transits ~24.8 h apart,
// so each kind skips about one day a month, and they're reported even when the moon stays down
test('getMoonTimes reports each moon transit exactly once across consecutive days', () => {
    for (const [lat, lng, off] of [[51.5, -0.1, 0], [-33.9, 151.2, 600], [40, -179.7, -720], [78.2, 15.6, 60]]) {
        for (const field of ['transit', 'lowerTransit']) {
            let prev, skipped = 0;
            for (let i = 0; i < 60; i++) {
                const m = SunCalc.getMoonTimes(new Date(Date.UTC(2026, 0, 1 + i, 12)), lat, lng, off);
                if (!m[field]) { skipped++; continue; }
                if (prev) {
                    const gap = (m[field] - prev) / 3600e3;
                    assert.ok(gap > 24.2 && gap < 25.6, `${lat},${lng} ${field}: ${gap.toFixed(2)} h after previous`);
                }
                prev = m[field];
            }
            assert.ok(skipped === 2, `${lat},${lng} ${field}: ${skipped} days without one in 60`);
        }
    }
});

test('getMoonIllumination phase crosses the named values at the USNO phase instants (issue #190)', () => {
    let sum = 0, max = 0;
    for (const [iso, target] of moonPhases) {
        const t = Date.parse(iso);
        // bisect the instant phase passes target within ±12 h; signed offset wraps across 0/1
        const past = ms => (SunCalc.getMoonIllumination(new Date(ms)).phase - target + 1.5) % 1 - 0.5;
        let a = t - 12 * 3600e3, b = t + 12 * 3600e3;
        while (b - a > 1e3) {
            const m = (a + b) / 2;
            if (past(m) < 0) a = m; else b = m;
        }
        const err = Math.abs(b - t) / 60e3;
        sum += err;
        max = Math.max(max, err);
    }
    // USNO times are rounded to the minute, so ~0.5 min mean is the floor
    assert.ok(sum / moonPhases.length < 1, `mean ${(sum / moonPhases.length).toFixed(2)} min`);
    assert.ok(max < 2, `max ${max.toFixed(2)} min`);
});

test('getMoonIllumination phase matches the USNO new/full moon instants before 1900', () => {
    // aa.usno.navy.mil/api/moon/phases/year; the phase moves ~0.0000235 per minute
    for (const [iso, target] of [
        ['1700-07-16T09:34Z', 0],
        ['1700-07-01T06:08Z', 0.5],
        ['1776-07-15T15:25Z', 0],
        ['1776-07-01T15:31Z', 0.5],
        ['1800-07-21T21:47Z', 0],
        ['1800-07-06T14:56Z', 0.5],
        ['1850-07-09T14:28Z', 0],
        ['1850-07-24T05:24Z', 0.5]
    ]) {
        const {phase} = SunCalc.getMoonIllumination(new Date(iso));
        const err = Math.abs((phase - target + 1.5) % 1 - 0.5) * 29.530589 * 24 * 60;
        assert.ok(err < 3, `${iso}: phase ${phase} is ${err.toFixed(1)} min off`);
    }
});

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
