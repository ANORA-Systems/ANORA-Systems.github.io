// Tests for the two form scripts: js/contact-form.js (contact form and
// Enterprise request) and js/call-scheduler.js (call request dialog). They run
// as on the page, one after the other, with the real js/contact-api.js and
// js/call-slots.js, so the wait both forms share is the real one. The page is
// made of small stub elements, the human check and the server are stand-ins
// that record what the forms ask of them. Nothing leaves this process.
//
// Run from the repo root (Node 20+, no dependencies): node --test
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { answerLine } = require('../js/human-check.js');

// ---- The page ---------------------------------------------------------------

// The document of the test that runs, which knows what has the focus.
let doc = null;

// Just enough of an element. querySelector() makes up what it is asked for and
// returns the same stub each time; lists have to be set in `lists`.
class El {
    #disabled = false;

    constructor() {
        Object.assign(this, { found: {}, lists: {}, handlers: {}, attrs: {}, dataset: {}, style: {}, elements: {}, validity: {}, value: '', textContent: '', innerHTML: '' });
        const names = new Set();
        this.classList = {
            add: (name) => names.add(name),
            remove: (name) => names.delete(name),
            contains: (name) => names.has(name),
            toggle: (name, on) => (on ? names.add(name) : names.delete(name)),
        };
    }

    get ownerDocument() { return doc; }
    get disabled() { return this.#disabled; }
    // As in a browser, a button that is switched off loses the focus.
    set disabled(on) {
        this.#disabled = on;
        if (on && doc.activeElement === this) doc.activeElement = doc.body;
    }

    contains(node) { return node === this || Object.values(this.found).includes(node); }
    querySelector(selector) { return this.found[selector] ??= new El(); }
    querySelectorAll(selector) { return this.lists[selector] || []; }
    addEventListener(type, handler) { (this.handlers[type] ??= []).push(handler); }
    fire(type, more) {
        const event = { target: this, prevented: false, preventDefault() { this.prevented = true; }, ...more };
        (this.handlers[type] || []).forEach((handler) => handler(event));
        return event;
    }

    setAttribute(name, value) { this.attrs[name] = value; }
    removeAttribute(name) { delete this.attrs[name]; }
    closest() { return this; }
    reportValidity() { return true; }
    setCustomValidity() {}
    insertAdjacentHTML() {}
    focus() { if (!this.disabled) doc.activeElement = this; }
    reset() {}
    showModal() { this.open = true; }
    close() { this.open = false; this.fire('close'); }
}
class Select extends El {}
class Radios extends Array {}

const hidden = (node) => node.classList.contains('hidden');
const hide = (node) => { node.classList.add('hidden'); return node; };

// Stands in for js/human-check.js: `line` is what its box says, `calls` what
// the form asked for.
function fakeCheck(button, { onMailLink }) {
    const check = {
        calls: [], line: null, box: true, trigger: new El(), refusing: false, heldAtClear: [], onMailLink,
        token: () => 'the-token',
        refuse() { check.calls.push('refuse'); return check.refusing; },
        show(key) { check.calls.push('show'); if (check.box) check.line = key; return check.box; },
        clear() { check.calls.push('clear'); check.line = null; check.heldAtClear.push('aria-disabled' in button.attrs || button.disabled); },
        focus() { if (check.box) check.trigger.focus(); return check.box; },
        reset() { check.calls.push('reset'); },
        remove() { check.calls.push('remove'); check.box = false; check.line = null; },
        renew() { check.calls.push('renew'); check.box = true; check.line = null; },
    };
    return check;
}

const DETAILS = { name: 'Jane Doe', email: 'jane@example.com', message: 'Hallo', website: '' };

function enterpriseFields(form) {
    const option = (text, checked) => Object.assign(new El(), { checked, labels: [{ textContent: text }] });
    const uses = [option('API', true), option('Dashboard', false)];
    form.dataset.contactForm = 'enterprise';
    form.values = { ...DETAILS, company: 'ACME', account: 'shop@example.com', categories: 'Schuhe\n\nTaschen' };
    form.lists['[name="use"]'] = uses;
    form.elements = {
        account: new El(),
        no_account: new El(),
        volume: Object.assign(new Select(), { value: 'm', selectedOptions: [{ textContent: 'bis 10.000' }] }),
        cadence: Radios.from([option('einmalig', false), option('laufend', true)]),
        use: Radios.from(uses),
    };
}

// Loads the scripts into a fresh page. without: files that did not load.
function load(t, { enterprise = false, without = [] } = {}) {
    // A Wednesday, so that slots are open; time moves only with tick().
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.UTC(2026, 9, 14, 6) });

    const form = new El();
    const dialog = new El();
    const trigger = new El();
    const document = new El();
    doc = document;
    const callForm = dialog.querySelector('#cs-form');
    form.dataset.contactForm = '';
    form.values = { ...DETAILS };
    callForm.values = { ...DETAILS };
    if (enterprise) enterpriseFields(form);
    form.lists['[data-error-text]'] = ['failed', 'busy', 'wait', 'tooLong'].map((kind) => {
        const node = new El();
        node.dataset.errorText = kind;
        return node;
    });
    dialog.lists['[data-step]'] = [1, 2, 3].map((n) => {
        const node = new El();
        node.dataset.step = String(n);
        return node;
    });
    [form, dialog].forEach((node) => hide(node.querySelector('[data-error]')));
    // The email link is inside the error box.
    [form, dialog].forEach((node) => { node.querySelector('[data-error]').found.mail = node.querySelector('[data-action="mail"]'); });
    ['sent', 'mail'].forEach((how) => hide(document.querySelector(`[data-done="${how}"]`)));
    document.documentElement = Object.assign(new El(), { lang: 'de' });
    document.head = new El();
    document.body = new El();
    document.activeElement = document.body;
    document.found['[data-contact-form]'] = form;
    document.lists['[data-call-scheduler]'] = [trigger];
    document.getElementById = (id) => (id === 'call-scheduler' ? dialog : null);

    const checks = new Map();
    const window = {};
    if (!without.includes('human-check.js')) {
        window.AnoraHumanCheck = {
            answerLine,
            mount(host, options) {
                const button = (options.form === form ? form : dialog).querySelector('[data-submit]');
                checks.set(options.form, fakeCheck(button, options));
                return checks.get(options.form);
            },
        };
    }
    // The server: every request waits in `sent` until the test answers it.
    const sent = [];
    const fetch = (url, { body }) => new Promise((resolve, reject) => {
        sent.push({
            ...JSON.parse(body),
            async answer({ status = 204, code, retryAfter = null, offline }) {
                if (offline) reject(new TypeError('offline'));
                else resolve({ ok: status === 204, json: async () => ({ code }), headers: { get: () => retryAfter } });
                await settle();
            },
        });
    });
    class FormData {
        constructor(node) { this.values = node.values; }
        forEach(each) { Object.entries(this.values).forEach(([key, value]) => each(value, key)); }
    }
    const globals = { window, document, fetch, FormData, HTMLDialogElement: El, HTMLSelectElement: Select, RadioNodeList: Radios, module: undefined };
    ['contact-api.js', 'contact-form.js', 'call-slots.js', 'call-scheduler.js'].filter((file) => !without.includes(file)).forEach((file) => {
        const filename = path.join(__dirname, '..', 'js', file);
        vm.compileFunction(fs.readFileSync(filename, 'utf8'), Object.keys(globals), { filename })(...Object.values(globals));
    });

    // Both forms by the same handles, so that one test can run for each.
    // error(): the kind of message in the error box; confirmations(): 'sent', 'mail'.
    const contact = {
        fields: form.values,
        check: checks.get(form),
        host: form.querySelector('[data-human-check]'),
        markedSent: () => 'sent' in form.dataset,
        button: form.querySelector('[data-submit]'),
        errorLink: form.querySelector('[data-action="mail"]'),
        open() {},
        submit: () => form.fire('submit'),
        clickMail(link) { link.fire('click'); },
        error: () => (hidden(form.querySelector('[data-error]')) ? null : form.lists['[data-error-text]'].filter((node) => !hidden(node)).map((node) => node.dataset.errorText).join()),
        confirmations: () => ['sent', 'mail'].filter((how) => !hidden(document.querySelector(`[data-done="${how}"]`))),
    };
    const step = () => dialog.lists['[data-step]'].findIndex((node) => !hidden(node)) + 1;
    const call = {
        fields: callForm.values,
        check: checks.get(callForm),
        host: dialog.querySelector('[data-human-check]'),
        markedSent: () => 'sent' in callForm.dataset,
        button: dialog.querySelector('[data-submit]'),
        errorLink: dialog.querySelector('[data-action="mail"]'),
        step,
        close: () => dialog.close(),
        isOpen: () => dialog.open,
        // How many chosen times the summary lists.
        times: () => (dialog.querySelector('[data-picks="summary"]').innerHTML.match(/<li/g) || []).length,
        next: () => dialog.fire('click', { target: Object.assign(new El(), { dataset: { action: 'next' } }) }),
        live: () => dialog.querySelector('[data-live]').textContent,
        // Opens the dialog and picks the first time.
        open() {
            trigger.fire('click');
            const [ts] = [...window.AnoraCallSlots.buildSlots().values()].flat();
            const slot = new El();
            slot.dataset = { action: 'slot', ts: String(ts) };
            dialog.fire('click', { target: slot });
        },
        submit: () => callForm.fire('submit'),
        clickMail(link) { link.fire('click'); dialog.fire('click', { target: link }); },
        error() {
            if (hidden(dialog.querySelector('[data-error]'))) return null;
            const text = dialog.querySelector('[data-error-text]').textContent;
            return [['konnte gerade nicht', 'failed'], ['später noch einmal', 'busy'], ['Zähler', 'wait'], ['zu lang', 'tooLong']].find(([part]) => text.includes(part))[1];
        },
        confirmations: () => (step() === 3 ? [dialog.querySelector('[data-done-title]').textContent === 'Vielen Dank!' ? 'sent' : 'mail'] : []),
    };
    return { window, contact, call, sent, checks, tick: (ms) => t.mock.timers.tick(ms) };
}

// Lets the answer run through send() and the form; setImmediate is not mocked.
const settle = () => new Promise((resolve) => { setImmediate(resolve); });

const held = (form) => 'aria-disabled' in form.button.attrs;
const messageOf = (form) => ({ error: form.error(), line: form.check.line });

const SENT = { status: 204 };
const CHECK_FAILED = { status: 400, code: 'human_check_failed' };
const CHECK_BUSY = { status: 429, code: 'human_check_busy', retryAfter: '30' };
const LIMIT = { status: 429, code: 'contact_request_rate_limit_exceeded', retryAfter: '30' };

// The three forms; `key` is the handle load() returns.
const FORMS = [
    { name: 'contact form', key: 'contact' },
    { name: 'Enterprise request', key: 'contact', enterprise: true },
    { name: 'call request', key: 'call' },
];

for (const { name, key, enterprise } of FORMS) {
    const start = (t, options) => {
        const page = load(t, { enterprise, ...options });
        page[key].open();
        return { page, form: page[key] };
    };

    // ---- Answers ------------------------------------------------------------

    test(`${name}: a sent message carries the token and shows the confirmation`, async (t) => {
        const { page, form } = start(t);
        assert.equal(form.submit().prevented, true);
        assert.equal(form.markedSent(), false);
        assert.equal(form.button.disabled, true);
        assert.equal(page.sent[0].human_check_token, 'the-token');
        assert.equal(page.sent[0].sender_email, 'jane@example.com');
        assert.match(page.sent[0].message, /Hallo/);
        await page.sent[0].answer(SENT);
        assert.deepEqual(form.confirmations(), ['sent']);
        assert.equal(form.markedSent(), true);
        assert.equal(form.error(), null);
        assert.equal(form.check.box, false);
    });

    for (const [title, answer, error, line] of [
        ['a refused token', CHECK_FAILED, null, 'failed'],
        ['too many checks, without a time', { ...CHECK_BUSY, retryAfter: null }, null, 'unavailable'],
        ['no check possible, without a time', { status: 503, code: 'human_check_unavailable' }, null, 'unavailable'],
        ['the hourly limit, without a time', { ...LIMIT, retryAfter: null }, 'busy', null],
        ['a failed delivery', { status: 503, code: 'contact_request_delivery_failed' }, 'failed', null],
        ['no connection', { offline: true }, 'failed', null],
    ]) {
        test(`${name}: ${title} is explained and a new try is possible`, async (t) => {
            const { page, form } = start(t);
            form.submit();
            await page.sent[0].answer(answer);
            assert.deepEqual(messageOf(form), { error, line });
            assert.ok(form.check.calls.includes('reset'));
            assert.equal(form.button.disabled, false);
            assert.equal(held(form), false);
            assert.deepEqual(form.confirmations(), []);
            form.submit();
            assert.equal(page.sent.length, 2);
        });
    }

    for (const [title, answer, error, line] of [
        ['too many checks', CHECK_BUSY, null, 'busy'],
        ['no check possible', { ...CHECK_BUSY, status: 503, code: 'human_check_unavailable' }, null, 'unavailableWait'],
        ['the hourly limit', LIMIT, 'wait', null],
    ]) {
        test(`${name}: ${title}, with a time, holds the button until it is over`, async (t) => {
            const { page, form } = start(t);
            form.submit();
            await page.sent[0].answer(answer);
            assert.deepEqual(messageOf(form), { error, line });
            assert.equal(held(form), true);
            assert.match(form.button.innerHTML, /0:30/);
            form.submit();
            assert.equal(page.sent.length, 1);

            form.check.heldAtClear.length = 0;
            page.tick(30000);
            assert.deepEqual(messageOf(form), { error: null, line: null });
            // clear() may move the focus to the button, so it has to be free by then.
            assert.deepEqual(form.check.heldAtClear, [false]);
            form.submit();
            assert.equal(page.sent.length, 2);
        });
    }

    test(`${name}: a message that is too long is not sent and keeps the check`, async (t) => {
        const { page, form } = start(t);
        form.fields.message = 'x'.repeat(5001);
        form.submit();
        await settle();
        assert.equal(page.sent.length, 0);
        assert.equal(form.error(), 'tooLong');
        assert.equal(form.check.calls.includes('reset'), false);
    });

    test(`${name}: without a solved check nothing is sent`, async (t) => {
        const { page, form } = start(t);
        form.check.refusing = true;
        assert.equal(form.submit().prevented, true);
        await settle();
        assert.equal(page.sent.length, 0);
        assert.equal(form.button.disabled, false);
    });

    test(`${name}: without a box for the check's line the error box speaks`, async (t) => {
        const { page, form } = start(t);
        form.check.box = false;
        form.submit();
        await page.sent[0].answer(CHECK_FAILED);
        assert.equal(form.error(), 'failed');
        form.submit();
        await page.sent[1].answer(CHECK_BUSY);
        assert.equal(form.error(), 'wait');
    });

    // ---- The keyboard focus after an answer -----------------------------------

    const focused = () => doc.activeElement;

    // Sends with the focus on the button, as a click or the keyboard does.
    async function sendFocused(form, page, answer) {
        form.button.focus();
        form.submit();
        assert.equal(focused(), doc.body, 'the button is off while sending');
        await page.sent.at(-1).answer(answer);
    }

    for (const [title, answer] of [['a refused token', CHECK_FAILED], ['too many checks', CHECK_BUSY], ['the hourly limit', LIMIT], ['no connection', { offline: true }]]) {
        test(`${name}: after ${title} the focus is on the box, to be ticked again`, async (t) => {
            const { page, form } = start(t);
            await sendFocused(form, page, answer);
            assert.equal(focused(), form.check.trigger);
        });
    }

    test(`${name}: without a box the focus is on the send button, or on the email link while it counts down`, async (t) => {
        const { page, form } = start(t);
        form.check.box = false;
        await sendFocused(form, page, CHECK_FAILED);
        assert.equal(focused(), form.button);
        await sendFocused(form, page, LIMIT);
        assert.equal(focused(), form.errorLink);
        // The link goes with the message, the focus must not.
        page.tick(30000);
        assert.equal(form.error(), null);
        assert.equal(focused(), form.button);
    });

    test(`${name}: after a message that is too long the focus is back on the send button`, async (t) => {
        const { form } = start(t);
        form.fields.message = 'x'.repeat(5001);
        form.button.focus();
        form.submit();
        await settle();
        assert.equal(form.error(), 'tooLong');
        assert.equal(focused(), form.button);
    });

    test(`${name}: an answer does not move the focus of a visitor who is somewhere else`, async (t) => {
        const { page, form } = start(t);
        const field = new El();
        form.button.focus();
        form.submit();
        field.focus();
        await page.sent[0].answer(CHECK_FAILED);
        assert.equal(focused(), field);
        // Sent with Enter in the field, which keeps the focus.
        form.submit();
        await page.sent[1].answer(CHECK_FAILED);
        assert.equal(focused(), field);
        // Sent without any focus, as Safari does for a click on the button.
        doc.activeElement = doc.body;
        form.submit();
        await page.sent[2].answer(CHECK_FAILED);
        assert.equal(focused(), doc.body);
    });

    // ---- A script that did not load -------------------------------------------

    for (const without of [['human-check.js'], ['contact-api.js'], ['human-check.js', 'contact-api.js']]) {
        test(`${name}: without ${without.join(' and ')} the email link takes over`, async (t) => {
            const { page, form } = start(t, { without });
            assert.equal(form.submit().prevented, true, 'the browser must not send the form itself');
            await settle();
            assert.equal(page.sent.length, 0);
            assert.equal(form.error(), 'failed');
            assert.equal(form.button.disabled, false);
            // No box that could only be solved in vain, and no gap for it.
            assert.equal(page.checks.size, 0);
            assert.equal(hidden(form.host), true);

            // Typed after the error, and opened with any mouse button.
            form.fields.message = 'Neuer Text';
            form.errorLink.fire('pointerdown');
            assert.match(decodeURIComponent(form.errorLink.href), /^mailto:info@anora-systems\.com\?.*Neuer Text/s);
            form.fields.message = 'Noch neuer';
            form.clickMail(form.errorLink);
            assert.match(decodeURIComponent(form.errorLink.href), /Noch neuer/);
            page.tick(0);
            assert.deepEqual(form.confirmations(), ['mail']);
        });
    }
}

test('Enterprise request: the mail lists what was picked, as the visitor reads it', (t) => {
    const { contact, sent } = load(t, { enterprise: true });
    contact.submit();
    assert.equal(sent[0].subject, 'Enterprise-Anfrage von Jane Doe (ACME)');
    assert.equal(sent[0].message, [
        'Unternehmen: ACME', 'Suchen pro Monat: bis 10.000', 'Einmalig oder laufend: laufend', 'Nutzung: API',
        'SpecScout-Konto: shop@example.com', 'Produktkategorien:', '- Schuhe', '- Taschen', '', 'Hallo',
        '', '--', 'Name: Jane Doe', 'E-Mail: jane@example.com',
    ].join('\n'));
});

test('call request: picking a time is read out without contact-api.js too', (t) => {
    const { call, tick } = load(t, { without: ['contact-api.js'] });
    call.open();
    tick(100);
    assert.match(call.live(), /hinzugefügt/);
});

// ---- The dialog after a reload (js/keep-fields.js) ----------------------------

const reopened = (t, state) => {
    t.mock.timers.reset();
    const page = load(t);
    page.window.AnoraCallScheduler.restore(state);
    return page;
};

test('call request: after a reload the dialog is open again at its step, with its times', (t) => {
    const { call, window } = load(t);
    assert.equal(window.AnoraCallScheduler.state(), null);
    call.open();
    call.next();
    const state = JSON.parse(JSON.stringify(window.AnoraCallScheduler.state()));
    const again = reopened(t, state);
    assert.deepEqual([again.call.isOpen(), again.call.step(), again.call.times()], [true, 2, 1]);
    assert.deepEqual(again.window.AnoraCallScheduler.state(), state);
});

test('call request: times that are over or not offered do not come back', (t) => {
    const { call, window } = load(t);
    call.open();
    call.next();
    const state = window.AnoraCallScheduler.state();
    const [good] = state.picks;
    const past = Date.UTC(2026, 9, 13, 8);
    const some = reopened(t, { ...state, picks: [past, good, good + 60000] });
    assert.deepEqual([some.call.step(), some.window.AnoraCallScheduler.state().picks], [2, [good]]);
    const none = reopened(t, { ...state, picks: [past] });
    assert.deepEqual([none.call.isOpen(), none.call.step(), none.call.times()], [true, 1, 0]);
});

test('call request: a closed dialog stays closed and keeps its times, a sent one keeps nothing', async (t) => {
    const { call, window } = load(t);
    call.open();
    call.next();
    call.close();
    const again = reopened(t, window.AnoraCallScheduler.state());
    assert.equal(Boolean(again.call.isOpen()), false);
    again.call.open();
    assert.equal(again.call.step(), 2);

    t.mock.timers.reset();
    const page = load(t);
    page.call.open();
    page.call.submit();
    await page.sent[0].answer(SENT);
    assert.deepEqual([page.call.step(), page.window.AnoraCallScheduler.state()], [3, null]);
    page.call.close();
    assert.equal(page.call.markedSent(), true);
    page.call.open();
    assert.equal(page.call.markedSent(), false, 'a new request');
});

test('call request: the next request has a fresh check before anything is sent', async (t) => {
    const { call, sent } = load(t);
    call.open();
    call.submit();
    await sent[0].answer(SENT);
    call.close();
    call.check.calls.length = 0;
    call.open();
    assert.ok(call.check.calls.includes('renew'));
    assert.equal(call.check.box, true);
});

for (const [answer, message] of [[CHECK_BUSY, { error: null, line: 'busy' }], [LIMIT, { error: 'wait', line: null }]]) {
    test(`call request: the next request says why it is held by a wait for ${answer.code}`, async (t) => {
        const { call, contact, sent } = load(t);
        call.open();
        call.submit();
        await sent[0].answer(SENT);
        call.close();
        contact.submit();
        await sent[1].answer(answer);
        call.open();
        assert.deepEqual(messageOf(call), message);
        assert.equal(held(call), true);
    });
}

test('call request: what is not a state of the dialog counts as not given', (t) => {
    const { call, window } = load(t);
    call.open();
    const { picks: [first] } = window.AnoraCallScheduler.state();
    const offered = [...window.AnoraCallSlots.buildSlots().values()].flat().slice(0, 5);
    const after = (state) => {
        const page = reopened(t, state);
        const now = page.window.AnoraCallScheduler.state();
        return [Boolean(page.call.isOpen()), page.call.step(), now && now.picks];
    };
    assert.deepEqual(after({ opener: 0 }), [true, 1, null], 'no times');
    for (const picks of ['text', 7, { length: 1 }, [String(first), null, { toString: 1, valueOf: 1 }]]) {
        assert.deepEqual(after({ picks, step: 2, opener: 0 }), [true, 1, null]);
    }
    for (const step of ['x', '2', 0, 3, null]) assert.deepEqual(after({ picks: [first], step, opener: 0 }), [true, 1, [first]]);
    assert.deepEqual(after({ picks: [first, first, ...offered], step: 2, opener: 0 }), [true, 2, offered.slice(0, 3)], 'each once, three at most');
    // Closed: no step is shown yet.
    for (const opener of ['0', 'length', 5, 0.5, null]) assert.deepEqual(after({ picks: [first], step: 1, opener }), [false, 1, [first]]);
    assert.deepEqual(after('text'), [false, 1, null]);
});

// ---- The wait both forms share ------------------------------------------------

for (const [answer, message] of [[CHECK_BUSY, { error: null, line: 'busy' }], [LIMIT, { error: 'wait', line: null }]]) {
    for (const [asking, other] of [['contact', 'call'], ['call', 'contact']]) {
        test(`a wait for ${answer.code} from "${asking}" holds "${other}" too, with its reason`, async (t) => {
            const page = load(t);
            page.call.open();
            page[asking].submit();
            await page.sent[0].answer(answer);
            assert.deepEqual(messageOf(page[other]), message);
            assert.equal(held(page[other]), true);
            page[other].submit();
            assert.equal(page.sent.length, 1);
            page.tick(30000);
            assert.deepEqual(messageOf(page[other]), { error: null, line: null });
            assert.equal(held(page[other]), false);
        });
    }
}

// ---- An answer that comes after its form was finished -------------------------

// `late` is sending when the answer to the other form starts a wait; the
// visitor then takes the email link in the line that explains it.
async function finishByMailWhileSending(page, late, other) {
    page.call.open();
    page[late].submit();
    page[other].submit();
    await page.sent[1].answer(CHECK_BUSY);
    const link = new El();
    page[late].check.onMailLink(link);
    page[late].clickMail(link);
}

for (const [title, answer] of [['sent', SENT], ['refused', CHECK_FAILED], ['failed', { offline: true }]]) {
    test(`contact form: a late answer (${title}) leaves the email confirmation alone`, async (t) => {
        const page = load(t);
        await finishByMailWhileSending(page, 'contact', 'call');
        page.tick(0);
        assert.deepEqual(page.contact.confirmations(), ['mail']);
        page.contact.check.calls.length = 0;
        await page.sent[0].answer(answer);
        assert.deepEqual(page.contact.confirmations(), ['mail']);
        assert.deepEqual(page.contact.check.calls, []);
    });

    test(`call request: a late answer (${title}) does not touch the next request`, async (t) => {
        const page = load(t);
        const { call } = page;
        await finishByMailWhileSending(page, 'call', 'contact');
        page.tick(0);
        assert.deepEqual(call.confirmations(), ['mail']);
        call.close();
        call.open();
        page.tick(30000);
        call.check.calls.length = 0;

        // The new request can be sent, and only its own answer ends it.
        call.submit();
        assert.equal(page.sent.length, 3);
        await page.sent[0].answer(answer);
        assert.equal(call.step(), 1);
        assert.deepEqual(messageOf(call), { error: null, line: null });
        assert.deepEqual(call.check.calls, ['refuse']);
        assert.equal(call.button.disabled, true);
        await page.sent[2].answer(SENT);
        assert.deepEqual(call.confirmations(), ['sent']);
    });
}

for (const [late, other] of [['contact', 'call'], ['call', 'contact']]) {
    test(`"${late}": a late answer still starts the wait it brings`, async (t) => {
        const page = load(t);
        await finishByMailWhileSending(page, late, other);
        page.tick(30000);
        assert.equal(held(page[other]), false);
        await page.sent[0].answer(LIMIT);
        assert.deepEqual(messageOf(page[other]), { error: 'wait', line: null });
        assert.equal(held(page[other]), true);
        assert.deepEqual(page[late].confirmations(), ['mail']);
    });

    test(`"${late}": an answer between the click on the email link and its confirmation shows only one`, async (t) => {
        const page = load(t);
        await finishByMailWhileSending(page, late, other);
        await page.sent[0].answer(SENT);
        page.tick(0);
        assert.deepEqual(page[late].confirmations(), ['sent']);
    });
}
