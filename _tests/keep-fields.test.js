// Tests for js/keep-fields.js, which carries what a visitor typed across the
// language switch and the reload the human check asks for. A bug here either
// loses a half-filled form or fills the other page (and jumps to the old scroll
// position) when nothing was typed.
// The fields are plain objects with the few properties the script reads.
//
// Run from the repo root (Node 20+, no dependencies): node --test
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const keep = require('../js/keep-fields.js');

// A field: text input by default. inside: the selector of something around it.
function field({ tagName = 'INPUT', type = 'text', id = '', name = '', value = '', defaultValue = '', checked = false, defaultChecked = false, disabled = false, inside = '' } = {}) {
    const events = [];
    return {
        tagName, type, id, name, value, defaultValue, checked, defaultChecked, disabled, events,
        closest: (selectors) => (selectors.split(', ').includes(inside) ? {} : null),
        dispatchEvent: (event) => { events.push(event.type); },
    };
}

const box = (options) => field({ type: 'checkbox', value: 'on', ...options });

// An option: marked is its selected attribute; groupDisabled puts it in a
// disabled <optgroup>, which :disabled matches as the browser does.
function option(value, { marked = false, disabled = false, groupDisabled = false } = {}) {
    return { value, defaultSelected: marked, selected: false, matches: (selector) => selector === ':disabled' && (disabled || groupDisabled) };
}

// A single select showing the option at `at`, as the browser loaded or the visitor picked it.
function select(options, { id = 'sel', at = 0, size = 0 } = {}) {
    const node = field({ tagName: 'SELECT', type: 'select-one', id });
    node.options = options;
    node.size = size;
    node.multiple = false;
    // Each option's selected flag follows selectedIndex, as in the browser.
    let index = at;
    Object.defineProperty(node, 'selectedIndex', {
        get: () => index,
        set: (value) => { index = value; node.options.forEach((o, i) => { o.selected = i === value; }); },
    });
    node.selectedIndex = at;
    Object.defineProperty(node, 'value', {
        get: () => (node.options[node.selectedIndex] ? node.options[node.selectedIndex].value : ''),
        set: (value) => { node.selectedIndex = node.options.findIndex((o) => o.value === value); },
    });
    return node;
}

function page(fields) {
    return {
        getElementById: (id) => fields.find((f) => f.id === id) || null,
        querySelectorAll: () => fields,
    };
}

const pleaseChoose = () => [option(''), option('under-500'), option('500-2000')];

test('startIndex: the option a select loads on', () => {
    assert.equal(keep.startIndex(select([option('a'), option('b', { marked: true }), option('c')])), 1, 'the marked one');
    assert.equal(keep.startIndex(select([option('a', { marked: true }), option('b', { marked: true })])), 1, 'the last marked one');
    assert.equal(keep.startIndex(select(pleaseChoose())), 0, 'no mark: the first');
    assert.equal(keep.startIndex(select([option('a', { disabled: true }), option('b')])), 1, 'a disabled first option is skipped');
    assert.equal(keep.startIndex(select([option('a', { groupDisabled: true }), option('b', { groupDisabled: true }), option('c')])), 2, 'so is a disabled group');
    assert.equal(keep.startIndex(select(pleaseChoose(), { size: 4 })), -1, 'a list box without a mark starts on none');
});

test('changed: an untouched "Please choose" dropdown is unchanged, a picked one changed', () => {
    assert.equal(keep.changed(select(pleaseChoose(), { at: 0 })), false);
    assert.equal(keep.changed(select(pleaseChoose(), { at: 1 })), true);
    assert.equal(keep.changed(select([option('a', { groupDisabled: true }), option('b')], { at: 1 })), false, 'loaded past a disabled group');
});

test('changed: text and boxes compare with how the page loaded them', () => {
    assert.equal(keep.changed(field({ value: '', defaultValue: '' })), false);
    assert.equal(keep.changed(field({ value: 'Jane', defaultValue: '' })), true);
    assert.equal(keep.changed(box({ name: 'use', checked: false })), false);
    assert.equal(keep.changed(box({ name: 'use', checked: true })), true);
});

test('collect: only changed fields, by id or by name, and none of a sent form', () => {
    const fields = [
        field({ id: 'ef-name', value: 'Jane' }),
        field({ id: 'ef-company' }),
        select(pleaseChoose(), { id: 'ef-volume' }),
        select(pleaseChoose(), { id: 'ef-cadence', at: 2 }),
        box({ name: 'use', value: 'api', checked: true }),
        field({ id: 'pw', type: 'password', value: 'secret' }),
        field({ id: 'hp', value: 'bot', inside: '[aria-hidden="true"]' }),
        field({ id: 'cf-name', value: 'Sent', inside: '[data-sent]' }),
        // In a step of the call dialog that is not shown.
        field({ id: 'cs-message', value: 'Call me', inside: '.hidden' }),
        field({ value: 'no key' }),
        // Switched off by "no account yet", with what was typed before.
        field({ id: 'ef-account', type: 'email', value: 'jane@example.com', disabled: true }),
    ];
    assert.deepEqual(keep.collect(page(fields)), {
        '#ef-name': 'Jane',
        '#cs-message': 'Call me',
        '#ef-cadence': '500-2000',
        'use=api': true,
        '#ef-account': 'jane@example.com',
    });
});

test('collect: an untouched form gives nothing, so the switch loads the other page fresh', () => {
    const fields = [field({ id: 'ef-name' }), select(pleaseChoose(), { id: 'ef-volume' }), box({ name: 'no_account' })];
    assert.deepEqual(keep.collect(page(fields)), {});
});

test('restore: fills fields by key, a switched-off one too, and lets the page react', () => {
    const name = field({ id: 'ef-name' });
    const volume = select(pleaseChoose(), { id: 'ef-volume' });
    const use = box({ name: 'use', value: 'api' });
    const account = field({ id: 'ef-account', type: 'email', disabled: true });
    keep.restore(page([name, volume, use, account]), {
        '#ef-name': 'Jane', '#ef-volume': 'under-500', 'use=api': true, '#ef-account': 'jane@example.com', '#gone': 'x',
    });
    assert.equal(name.value, 'Jane');
    assert.equal(volume.value, 'under-500');
    assert.equal(use.checked, true);
    assert.equal(account.value, 'jane@example.com');
    for (const node of [name, volume, use, account]) assert.deepEqual(node.events, ['input', 'change']);
});

// ---- From one page to the next ------------------------------------------------

// A window on `pathname` with these fields. `call` is what the call scheduler
// has to keep; what it gets back lands in `restored`.
function openWindow({ name = '', pathname = '/contact', fields = [], call } = {}) {
    const win = {
        name, scrollY: 640, scrolled: null, restored: [], document: page(fields), location: { pathname },
        requestAnimationFrame: (run) => run(),
        scrollTo(x, y) { win.scrolled = y; },
    };
    if (call !== undefined) win.AnoraCallScheduler = { state: () => call, restore: (state) => win.restored.push(state) };
    return win;
}

test('keep and take: the next page gets the fields and the scroll position, once', () => {
    const left = openWindow({ fields: [field({ id: 'cf-name', value: 'Jane' })] });
    keep.keep(left, '/contact');
    const name = field({ id: 'cf-name' });
    const next = openWindow({ name: left.name, fields: [name] });
    keep.take(next);
    assert.deepEqual([name.value, next.scrolled, next.name], ['Jane', 640, '']);
});

test('keep and take: the call scheduler gets its state back, also without a typed field', () => {
    const call = { picks: [1, 2], step: 2, opener: 0 };
    const left = openWindow({ call });
    keep.keep(left, '/contact');
    const next = openWindow({ name: left.name, call: null });
    keep.take(next);
    assert.deepEqual(next.restored, [call]);
});

test('keep: nothing typed and no times chosen leaves nothing behind', () => {
    const left = openWindow({ fields: [field({ id: 'cf-name' })], call: null });
    keep.keep(left, '/contact');
    assert.equal(left.name, '');
});

test('take: another page, and a name that is not ours, fill nothing', () => {
    const left = openWindow({ fields: [field({ id: 'cf-name', value: 'Jane' })], call: { picks: [1], step: 1, opener: -1 } });
    keep.keep(left, '/contact');
    const name = field({ id: 'cf-name' });
    const other = openWindow({ name: left.name, pathname: '/preise', fields: [name], call: null });
    keep.take(other);
    assert.deepEqual([name.value, other.restored, other.scrolled, other.name], ['', [], null, '']);
    const foreign = openWindow({ name: 'popup', fields: [name] });
    keep.take(foreign);
    assert.deepEqual([name.value, foreign.name], ['', 'popup']);
});

// Another site can open ours with any window.name. JSON can hold objects that
// throw when they are turned into a text or a number.
test('take: values of a wrong type are left out and stop nothing', () => {
    const odd = { toString: 1, valueOf: 1 };
    const arrive = (kept) => {
        const fields = [field({ id: 'cf-name' }), field({ id: 'cf-email' })];
        const win = openWindow({ name: `anora-keep-fields:${JSON.stringify({ to: '/contact', ...kept })}`, fields, call: null });
        keep.take(win);
        return [fields.map((f) => f.value), win.restored.length, win.scrolled];
    };
    assert.deepEqual(arrive({ fields: { '#cf-name': odd, '#cf-email': 'jane@example.com' }, call: { step: 1 }, scroll: odd }), [['', 'jane@example.com'], 1, null]);
    for (const fields of ['text', 7, true, ['x']]) {
        assert.deepEqual(arrive({ fields, call: { step: 1 }, scroll: '640' }), [['', ''], 1, null]);
    }
});
