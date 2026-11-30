const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const pause = require('../admin-pause.js');

const now = new Date(2026, 11, 15); // December 2026
const open = { start: '2026-11', end: null };

test('starting a pause adds a fixed or open-ended period and keeps earlier periods', () => {
    const old = { start: '2026-01', end: '2026-02' };
    assert.deepEqual(pause.applyPeriod([old], null, { start: '2026-11', end: '2027-01' }), [old, { start: '2026-11', end: '2027-01' }]);
    assert.deepEqual(pause.applyPeriod([old], null, open), [old, open]);
});

test('editing replaces only the selected period', () => {
    const old = { start: '2026-01', end: '2026-02' };
    assert.deepEqual(pause.applyPeriod([old, open], open, { start: '2026-11', end: '2027-01' }), [old, { start: '2026-11', end: '2027-01' }]);
});

test('invalid months, reversed ranges and months before October 2025 are refused', () => {
    for (const bad of [{ start: '', end: null }, { start: '2026-13', end: null }, { start: '2027-02', end: '2027-01' },
        { start: '2026-11', end: '' }, { start: '2025-09', end: null }]) {
        assert.throws(() => pause.applyPeriod([], null, bad), /월/);
    }
});

test('resuming keeps already paused months on record', () => {
    assert.deepEqual(pause.resumePeriod([open], open, '2026-12'), [{ start: '2026-11', end: '2026-11' }]);
    assert.deepEqual(pause.resumePeriod([open], open, '2027-01'), [{ start: '2026-11', end: '2026-12' }]);
});

test('resuming in the first paused month removes only that period', () => {
    const old = { start: '2026-01', end: '2026-02' }, current = { start: '2026-12', end: null };
    assert.deepEqual(pause.resumePeriod([old, current], current, '2026-12'), [old]);
});

test('the current period is preferred, then the next upcoming one; finished periods are never edited', () => {
    const done = { start: '2026-01', end: '2026-11' }, later = { start: '2027-03', end: null };
    assert.equal(pause.editablePeriod([done], now), null);
    assert.deepEqual(pause.editablePeriod([done, later], now), later);
    assert.deepEqual(pause.editablePeriod([open], now), open);
});

test('changes report which past or current months become payable or paused', () => {
    assert.deepEqual(pause.affectedMonths([open], [{ start: '2027-01', end: null }], now), { payable: ['2026-11', '2026-12'], paused: [] });
    assert.deepEqual(pause.affectedMonths([open], [{ start: '2026-11', end: '2026-11' }], now), { payable: ['2026-12'], paused: [] });
    assert.deepEqual(pause.affectedMonths([open], [{ start: '2026-10', end: null }], now), { payable: [], paused: ['2026-10'] });
    assert.deepEqual(pause.affectedMonths([open], [{ start: '2026-11', end: '2027-01' }], now), { payable: [], paused: [] });
});

function database(initial) {
    const state = { data: initial, writes: [], user: { uid: 'admin' }, fail: false, during: null };
    return { state, api: {
        user: () => state.user, doc: (...parts) => parts.join('/'), serverTimestamp: () => 'now',
        transaction: async run => {
            const pending = [];
            const result = await run({
                get: async () => { if (state.during) state.during(); return { exists: () => state.data !== null, data: () => structuredClone(state.data) }; },
                set: (ref, value, options) => pending.push({ ref, value, options })
            });
            if (state.fail) throw new Error('offline');
            pending.forEach(item => { state.data = { ...state.data, ...item.value }; state.writes.push(item); });
            return result;
        } } };
}

test('saving writes only the pause document, including the first save when it does not exist', async () => {
    const db = database(null), next = [{ start: '2026-11', end: '2027-01' }];
    assert.deepEqual(await pause.save(db.api, [open], next), next);
    assert.equal(db.state.writes.length, 1);
    assert.equal(db.state.writes[0].ref, 'meeting_account/dues_pause');
    assert.deepEqual(db.state.writes[0].options, { merge: true });
    assert.deepEqual(db.state.writes[0].value, { periods: next, updatedAt: 'now', updatedBy: 'admin' });
});

test('a change made elsewhere, a malformed document, sign-out, account change or failure never overwrites data', async () => {
    const next = [{ start: '2026-11', end: '2027-01' }];
    const cases = [
        [db => { db.state.data = { periods: [{ start: '2026-11', end: '2026-12' }] }; }, /다른 화면/],
        [db => { db.state.data = { periods: 'broken' }; }, /형식/],
        [db => { db.state.user = null; }, /로그인/],
        [db => { db.state.during = () => { db.state.user = { uid: 'other' }; }; }, /계정/],
        [db => { db.state.fail = true; }, /offline/]
    ];
    for (const [change, message] of cases) {
        const db = database({ periods: [open] }); change(db);
        await assert.rejects(pause.save(db.api, [open], next), message);
        assert.equal(db.state.writes.length, 0);
    }
});

test('an explicit empty list is kept and is not replaced by the built-in default', async () => {
    const db = database({ periods: [] });
    assert.deepEqual(await pause.save(db.api, [], [open]), [open]);
    const stale = database({ periods: [] });
    await assert.rejects(pause.save(stale.api, [open], []), /다른 화면/);
});

test('the admin page loads its modules in order and starts and stops with sign-in', () => {
    const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
    assert.ok(html.indexOf('src="meeting-pause.js') > 0 && html.indexOf('src="meeting-pause.js') < html.indexOf('src="admin-pause.js'));
    assert.match(html, /id="admin-dues-pause"/);
    assert.match(html, /window\.adminDuesPause\.start\(\)/);
    assert.match(html, /window\.adminDuesPause\.stop\(\)/);
});
