// Tests for js/human-check.js, the rules of the human check in front of both
// contact forms: when a form may send, and what each widget error means. A bug
// here either sends a message the backend refuses, or keeps a visitor from
// sending without telling them the step that helps.
//
// Run from the repo root (Node 20+, no dependencies): node --test
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const check = require('../js/human-check.js');

const started = () => { const s = check.createState(() => {}); s.start(); s.loaded(); return s; };

test('endpoint: our Cap server and site key, with the closing slash', () => {
    assert.equal(check.ENDPOINT, 'https://cap.anora-systems.com/ecdcc09021/');
});

test('status: only a solve gives a token, and a reset or expiry takes it away', () => {
    const s = started();
    assert.equal(s.status(), 'unsolved');
    s.progress(true); assert.equal(s.status(), 'checking');
    s.solve('tok'); assert.deepEqual([s.status(), s.token()], ['solved', 'tok']);
    s.reset(); assert.deepEqual([s.status(), s.token()], ['unsolved', null]);
});

test('status: nothing happens on the page until start()', () => {
    const seen = [];
    const s = check.createState((status) => seen.push(status));
    assert.deepEqual([s.status(), s.token(), seen], ['idle', null, []]);
    s.start(); s.loaded();
    assert.deepEqual(seen, ['loading', 'unsolved']);
});

test('status: each widget error leads to the step that helps', () => {
    const after = (...errors) => { const s = started(); errors.forEach(([code, help]) => s.error(code, !!help)); return s.status(); };
    assert.equal(after(['instr_timeout']), 'unsolved');
    assert.equal(after(['instr_timeout'], ['instr_timeout']), 'blocked');
    assert.equal(after(['instr_blocked']), 'blocked');
    assert.equal(after(['invalid_solution', false]), 'unsolved');
    assert.equal(after(['invalid_solution', true]), 'blocked');
    for (const code of ['network_error', 'solve_failed', 'redeem_failed', 'challenge_parse_error', 23, undefined, 'new_code']) {
        assert.equal(after([code]), 'unavailable', String(code));
    }
});

test('status: a solve starts the timeout count again, a reset does not', () => {
    const s = started();
    s.error('instr_timeout', false); s.solve('a'); s.reset(); s.error('instr_timeout', false);
    assert.equal(s.status(), 'unsolved');
    s.reset(); s.error('instr_timeout', false);
    assert.equal(s.status(), 'blocked');
});

test('status: late progress after an error does not look like a new attempt', () => {
    const s = started(); s.error('network_error', false); s.progress(false);
    assert.equal(s.status(), 'unavailable');
});

test('status: an error or late progress leaves a solved check as it is', () => {
    const s = started();
    s.solve('tok');
    for (const code of ['network_error', 'instr_blocked', 'instr_timeout']) s.error(code, false);
    s.progress(true);
    assert.deepEqual([s.status(), s.token()], ['solved', 'tok']);
    // The ignored timeout was not counted either.
    s.reset(); s.error('instr_timeout', false);
    assert.equal(s.status(), 'unsolved');
});

test('status: a reset before the widget has loaded changes nothing', () => {
    const seen = [];
    const s = check.createState((status) => seen.push(status));
    s.reset(); assert.equal(s.status(), 'idle');
    s.start(); s.reset(); assert.equal(s.status(), 'loading');
    s.loadFailed(); s.reset(); assert.equal(s.status(), 'blocked');
    assert.deepEqual(seen, ['loading', 'blocked']);
});

test('status: a file that does not load blocks the check, and start() runs once', () => {
    const seen = []; const s = check.createState((status) => seen.push(status));
    s.start(); s.start(); s.loadFailed();
    assert.deepEqual(seen, ['loading', 'blocked']);
    s.start();
    assert.deepEqual(seen, ['loading', 'blocked']);
});

test('status: onChange runs on a real change only', () => {
    const seen = [];
    const s = check.createState((status) => seen.push(status));
    s.start(); s.loaded(); s.reset();
    s.progress(true); s.progress(true);
    s.error('network_error', false); s.error('solve_failed', false);
    assert.deepEqual(seen, ['loading', 'unsolved', 'checking', 'unavailable']);
});

test('refusal: only a solved check lets the form send', () => {
    const expected = { idle: 'running', loading: 'running', checking: 'running', unsolved: 'required', unavailable: 'unavailable', blocked: 'blocked', solved: null };
    for (const [status, key] of Object.entries(expected)) assert.equal(check.refusal(status), key, status);
});

test('status: a solve without a token is not solved, and drops a token held', () => {
    for (const missing of [undefined, null, '', 42, {}]) {
        const s = started();
        s.solve(missing);
        assert.deepEqual([s.status(), s.token()], ['unavailable', null], String(missing));
    }
    const s = started();
    s.solve('tok'); s.solve('');
    assert.deepEqual([s.status(), s.token()], ['unavailable', null]);
});

test('status: loaded() keeps what a solve or an error already said, and notes the widget', () => {
    for (const [act, expected] of [[(s) => s.solve('tok'), 'solved'], [(s) => s.error('instr_blocked', false), 'blocked']]) {
        const s = check.createState(() => {});
        s.start(); act(s); s.loaded();
        assert.equal(s.status(), expected);
        s.reset();
        assert.equal(s.status(), 'unsolved');
    }
});

test('status: a late load failure changes nothing', () => {
    for (const [act, expected] of [[(s) => s.loaded(), 'unsolved'], [(s) => s.solve('tok'), 'solved'], [(s) => s.error('network_error', false), 'unavailable']]) {
        const s = check.createState(() => {});
        s.start(); act(s); s.loadFailed();
        assert.equal(s.status(), expected);
    }
});

test('status: a solve after an error gives the token', () => {
    const s = started();
    s.error('network_error', false); s.solve('tok');
    assert.deepEqual([s.status(), s.token()], ['solved', 'tok']);
});

test('status: a reset ends the attempt, and only a new one shows checking again', () => {
    const s = started();
    s.progress(true); s.reset(); s.progress(false);
    assert.equal(s.status(), 'unsolved');
    s.progress(true);
    assert.equal(s.status(), 'checking');
});

test('status: another error between two timeouts does not start the count again', () => {
    const s = started();
    s.error('instr_timeout', false); s.error('network_error', false); s.error('instr_timeout', false);
    assert.equal(s.status(), 'blocked');
});

test('refusal: an unknown status does not let the form send', () => {
    for (const status of ['done', '', undefined, null, 'toString', 'constructor', '__proto__']) {
        assert.equal(check.refusal(status), 'unavailable', String(status));
    }
});

// A fetch stand-in for a server that takes the request and never answers: it
// only ends when its signal aborts, with the signal's reason, as fetch does.
function silentFetch() {
    const calls = [];
    const fn = (input, init) => {
        calls.push({ input, init });
        return new Promise((resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
        });
    };
    fn.calls = calls;
    return fn;
}

// The caller's signal, with a count of the listeners still on it.
function countedSignal() {
    const controller = new AbortController();
    const { signal } = controller;
    const listeners = new Set();
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = (type, listener, options) => { listeners.add(listener); add(type, listener, options); };
    signal.removeEventListener = (type, listener, options) => { listeners.delete(listener); remove(type, listener, options); };
    return { controller, signal, listeners };
}

test('fetchWithin: gives up after the limit', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const inner = silentFetch();
    const request = check.fetchWithin(15000, inner)('https://cap.test/challenge', { method: 'POST' });
    const { input, init } = inner.calls[0];
    assert.deepEqual([input, init.method], ['https://cap.test/challenge', 'POST']);
    t.mock.timers.tick(14999);
    assert.equal(init.signal.aborted, false);
    t.mock.timers.tick(1);
    assert.equal(init.signal.aborted, true);
    // The widget reports an error's `code`; without one it is a failed request.
    await assert.rejects(request, (error) => error instanceof TypeError && error.code === undefined);
});

test('fetchWithin: passes the caller\'s abort on', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const inner = silentFetch();
    const caller = countedSignal();
    const request = check.fetchWithin(15000, inner)('https://cap.test/redeem', { signal: caller.signal });
    const reason = new Error('the widget left the page');
    caller.controller.abort(reason);
    assert.equal(inner.calls[0].init.signal.aborted, true);
    await assert.rejects(request, (error) => error === reason);
    assert.equal(caller.listeners.size, 0);
});

test('fetchWithin: a signal already aborted ends the request at once', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const reason = new Error('gone before the request');
    const signals = [];
    const inner = async (input, init) => { signals.push(init.signal); throw init.signal.reason; };
    const request = check.fetchWithin(15000, inner)('https://cap.test/redeem', { signal: AbortSignal.abort(reason) });
    assert.equal(signals[0].aborted, true);
    await assert.rejects(request, (error) => error === reason);
});

// The widget passes one signal for its whole life, so a listener per request
// would pile up on it. After an answer the limit still covers reading the body.
test('fetchWithin: an answered request keeps its limit for the body, then lets go of the signal', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const caller = countedSignal();
    let passed;
    const inner = async (input, init) => { passed = init.signal; return 'response'; };
    assert.equal(await check.fetchWithin(15000, inner)('https://cap.test/redeem', { signal: caller.signal }), 'response');
    assert.equal(passed.aborted, false);
    t.mock.timers.tick(15000);
    assert.equal(passed.aborted, true);
    assert.equal(caller.listeners.size, 0);
});

test('fetchWithin: a failed request lets go of the signal at once', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const caller = countedSignal();
    let passed;
    const inner = async (input, init) => { passed = init.signal; throw new TypeError('offline'); };
    await assert.rejects(check.fetchWithin(15000, inner)('https://cap.test/redeem', { signal: caller.signal }), /offline/);
    assert.equal(caller.listeners.size, 0);
    // Its time limit is gone too.
    t.mock.timers.tick(15000);
    assert.equal(passed.aborted, false);
});

test('fetchWithin: works in a browser without AbortSignal.any', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const any = AbortSignal.any;
    AbortSignal.any = undefined;
    t.after(() => { AbortSignal.any = any; });
    const inner = silentFetch();
    const request = check.fetchWithin(15000, inner)('https://cap.test/challenge', { signal: new AbortController().signal });
    t.mock.timers.tick(15000);
    await assert.rejects(request, TypeError);
});
