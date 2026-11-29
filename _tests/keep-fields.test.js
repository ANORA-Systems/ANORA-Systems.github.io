// Tests for js/keep-fields.js, which carries what a visitor typed across the
// language switch. A bug here either loses a half-filled form or fills the
// other page (and jumps to the old scroll position) when nothing was typed.
// The fields are plain objects with the few properties the script reads.
//
// Run from the repo root (Node 20+, no dependencies): node --test
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const keep = require('../js/keep-fields.js');

// A field: text input by default. hidden puts it inside something hidden.
function field({ tagName = 'INPUT', type = 'text', id = '', name = '', value = '', defaultValue = '', checked = false, defaultChecked = false, disabled = false, hidden = false } = {}) {
    const events = [];
    return {
        tagName, type, id, name, value, defaultValue, checked, defaultChecked, disabled, events,
        closest: () => (hidden ? {} : null),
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

test('collect: only changed fields the visitor can see, by id or by name', () => {
    const fields = [
        field({ id: 'ef-name', value: 'Jane' }),
        field({ id: 'ef-company' }),
        select(pleaseChoose(), { id: 'ef-volume' }),
        select(pleaseChoose(), { id: 'ef-cadence', at: 2 }),
        box({ name: 'use', value: 'api', checked: true }),
        field({ id: 'pw', type: 'password', value: 'secret' }),
        field({ id: 'hp', value: 'bot', hidden: true }),
        field({ value: 'no key' }),
        // Switched off by "no account yet", with what was typed before.
        field({ id: 'ef-account', type: 'email', value: 'jane@example.com', disabled: true }),
    ];
    assert.deepEqual(keep.collect(page(fields)), {
        '#ef-name': 'Jane',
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
