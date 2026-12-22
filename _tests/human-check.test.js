// Tests for js/human-check.js, the human check in front of both contact forms:
// when a form may send, what each widget error means, and what the box on the
// page does. A bug here either sends a message the backend refuses, or keeps a
// visitor from sending without telling them the step that helps.
//
// The box runs here on a small stand-in for the page and the widget. How it
// looks, what a screen reader says and what the real widget does need a browser.
//
// Run from the repo root (Node 20+, no dependencies): node --test
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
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

test('answerLine: the line for each answer about the check, with and without a countdown', () => {
    const cases = [
        ['checkFailed', 'failed', 'failed'],
        ['checkBusy', 'unavailable', 'busy'],
        ['checkUnavailable', 'unavailable', 'unavailableWait'],
    ];
    for (const [status, line, waitLine] of cases) {
        assert.deepEqual([check.answerLine(status, false), check.answerLine(status, true)], [line, waitLine], status);
        for (const key of [line, waitLine]) assert.equal(typeof check.texts.de[key], 'string', key);
    }
});

test('answerLine: an answer that is not about the check has no line', () => {
    for (const status of ['sent', 'busy', 'tooLong', 'failed', 'toString', undefined]) {
        for (const counting of [false, true]) assert.equal(check.answerLine(status, counting), null, String(status));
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

// ---- The texts -------------------------------------------------------------

// { required: '...', 'widget.initial-state': '...' }
function flatTexts(texts, prefix = '') {
    return Object.assign({}, ...Object.entries(texts).map(([key, value]) => (
        typeof value === 'string' ? { [prefix + key]: value } : flatTexts(value, `${prefix}${key}.`))));
}

test('texts: German and English have the same keys, and no em dash', () => {
    const de = flatTexts(check.texts.de);
    const en = flatTexts(check.texts.en);
    assert.deepEqual(Object.keys(de).sort(), Object.keys(en).sort());
    for (const [key, text] of [...Object.entries(de), ...Object.entries(en)]) {
        assert.ok(text.trim(), key);
        assert.doesNotMatch(text, /\u2014/, key);
    }
});

test('texts: German says "Sie", never "du"', () => {
    for (const [key, text] of Object.entries(flatTexts(check.texts.de))) {
        assert.doesNotMatch(text, /(?<!\p{L})(du|dich|dir|dein\p{L}*)(?!\p{L})/iu, key);
    }
});

test('texts: the widget\'s spoken names contain the words it shows, for voice control', () => {
    Object.values(check.texts).forEach(({ widget }) => {
        assert.equal(widget['verify-aria-label'], widget['initial-state']);
        [['error-aria-label', 'retry-label'], ['expired-aria-label', 'verify-again-label']].forEach(([name, label]) => {
            assert.ok(widget[name].toLowerCase().includes(widget[label].toLowerCase()), `"${widget[name]}" lacks "${widget[label]}"`);
        });
    });
});

test('texts: every status that holds a send back has its line', () => {
    for (const status of ['idle', 'loading', 'checking', 'unsolved', 'unavailable', 'blocked']) {
        assert.equal(typeof check.texts.de[check.refusal(status)], 'string', status);
    }
});

// ---- The box on the page ---------------------------------------------------

const SOURCE = fs.readFileSync(path.join(__dirname, '../js/human-check.js'), 'utf8');

// What had the focus last, for document.activeElement.
let focusedNode = null;

// The few things js/human-check.js asks of an element. An element is on the
// page while its topmost parent is `page`.
class Node extends EventTarget {
    constructor(tag) {
        super();
        Object.assign(this, { tag, parent: null, children: [], attributes: {}, focused: 0 });
        const names = new Set();
        this.classList = {
            add: (name) => names.add(name),
            contains: (name) => names.has(name),
            toggle: (name, on) => (on ? names.add(name) : names.delete(name)),
        };
    }
    get isConnected() { return this.parent ? this.parent.isConnected : this.tag === 'page'; }
    get textContent() { return this.children.map((child) => (typeof child === 'string' ? child : child.textContent)).join(''); }
    set textContent(text) { this.replaceChildren(text); }
    append(...nodes) {
        nodes.forEach((node) => {
            this.children.push(node);
            if (node instanceof Node) node.parent = this;
        });
    }
    replaceChildren(...nodes) {
        const before = this.children.filter((child) => child instanceof Node);
        const widgets = before.flatMap((child) => child.all('cap-widget'));
        before.forEach((child) => { child.parent = null; });
        this.children = [];
        // The real widget resets itself as it leaves the page.
        widgets.forEach((widget) => widget.reset());
        this.append(...nodes);
    }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    toggleAttribute(name, on) { if (on) this.attributes[name] = ''; else delete this.attributes[name]; }
    focus(options) { this.focused += 1; this.focusOptions = options; focusedNode = this; }
    closest(selector) { return selector === `${this.tag}[href]` && this.href ? this : this.parent && this.parent.closest(selector); }
    contains(node) { return this === node || this.children.some((child) => child instanceof Node && child.contains(node)); }
    all(tag) {
        return [...(this.tag === tag ? [this] : []), ...this.children.flatMap((child) => (child instanceof Node ? child.all(tag) : []))];
    }
}

// The widget: its box with a state, its button and its help link.
class Widget extends Node {
    constructor() {
        super('cap-widget');
        this.box = { dataset: { state: '' } };
        this.button = new Node('div');
        this.help = { hidden: true };
        this.resets = 0;
        const parts = { '.captcha': this.box, '[part="trigger"]': this.button, '[part="troubleshoot"]': this.help };
        this.shadowRoot = { querySelector: (selector) => parts[selector] || null };
    }
    emit(type, detail = {}) {
        const event = new CustomEvent(type, { detail, bubbles: true });
        this.dispatchEvent(event);
        return event;
    }
    reset() { this.resets += 1; this.box.dataset.state = ''; this.lastReset = this.emit('reset'); }
    work() { this.box.dataset.state = 'verifying'; this.emit('progress', { progress: 0 }); }
    // Also what a click on its button starts. The real one takes a while and
    // rejects after an error.
    solve(token = 'tok') { this.work(); this.box.dataset.state = 'done'; this.emit('solve', { token }); return Promise.resolve(); }
    fail(code, help = false) {
        this.box.dataset.state = 'error';
        const event = this.emit('error', { code });
        // Its own listener may show the help link after ours ran.
        this.help.hidden = !help;
        return event;
    }
}

const settle = () => new Promise((resolve) => { setImmediate(resolve); });

// A page that has loaded js/human-check.js. `source` stands in for the file.
function openPage(source = SOURCE) {
    const page = new Node('page');
    const head = new Node('head');
    let defined = false;
    const widgets = [];
    const location = { href: 'https://site.test/contact', pathname: '/contact', reloads: 0, reload() { this.reloads += 1; } };
    focusedNode = null;
    const document = {
        get activeElement() { return focusedNode && focusedNode.isConnected ? focusedNode : page; },
        body: page,
        currentScript: { src: 'https://site.test/js/human-check.js' },
        head,
        createElement: (tag) => {
            const node = tag === 'cap-widget' ? new Widget() : new Node(tag);
            if (node instanceof Widget) widgets.push(node);
            return node;
        },
    };
    const window = new EventTarget();
    // A test that ends while the file is on its way must not hold Node open.
    const setIdleTimeout = (run, ms) => { const timer = setTimeout(run, ms); timer.unref(); return timer; };
    new Function('window', 'document', 'customElements', 'location', 'module', 'setTimeout', source)(
        window, document, { get: () => (defined ? Widget : undefined) }, location, undefined, setIdleTimeout);
    return {
        page, window, head, location, widgets,
        // The widget's script arrives; defines: false is a blocker's empty stand-in.
        async load({ defines = true } = {}) { defined = defines; head.children[0].onload(); await settle(); },
        async failLoad() { head.children[0].onerror(); await settle(); },
        form(lang = 'de') {
            const host = new Node('div');
            page.append(host);
            const form = new Node('form');
            const field = Object.assign(new Node('input'), { type: 'text' });
            const submit = Object.assign(new Node('button'), { type: 'submit' });
            page.append(field, submit);
            // The scheduler's button is outside its form, tied to it by its form="...".
            form.elements = [field, submit];
            const links = [];
            const box = window.AnoraHumanCheck.mount(host, { form, lang, onMailLink: (link) => links.push(link) });
            const byRole = (role) => host.all('p').find((node) => node.attributes.role === role);
            return {
                host, form, box, links, field, submit,
                // The visitor's own events are trusted, those of a script are not.
                use: (type = 'focusin', isTrusted = true) => (
                    form.dispatchEvent(Object.defineProperty(new Event(type), 'isTrusted', { value: isTrusted }))),
                widget: () => host.all('cap-widget')[0],
                alert: () => byRole('alert').textContent,
                note: () => byRole('status').textContent,
                red: () => 'data-invalid' in host.attributes,
            };
        },
    };
}

// A page with one form whose widget is there.
async function openForm(lang) {
    const page = openPage();
    const form = page.form(lang);
    form.use();
    await page.load();
    return { page, ...form };
}

const DE = check.texts.de;
const withMail = (text) => `${text} ${DE.mail}`;
const plain = (text) => text.replace(/[[\]]/g, '');

test('box: nothing is loaded before the form is used, and the still copy shows', () => {
    const page = openPage();
    const { host, use, widget } = page.form();
    use('pointerenter'); use('mousemove');
    assert.equal(page.head.children.length, 0);
    assert.equal(widget(), undefined);
    const still = host.all('div').find((node) => node.attributes['aria-hidden'] === 'true');
    assert.match(still.textContent, /Ich bin ein Mensch.*Cap/);
});

test('box: a finger that only scrolls past the form loads nothing', () => {
    const page = openPage();
    page.form().use('pointerdown');
    assert.equal(page.head.children.length, 0);
});

// js/keep-fields.js fires such events as it refills the form after a language
// switch, which is a mere page load.
test('box: an event a script fires is no use and loads nothing, a later real one does', () => {
    const page = openPage();
    const { use } = page.form();
    for (const type of ['focusin', 'input', 'click']) use(type, false);
    assert.equal(page.head.children.length, 0);
    use('input');
    assert.equal(page.head.children.length, 1);

    // A refused send starts the check of a form that only a script filled.
    const filled = openPage();
    const other = filled.form();
    other.use('input', false);
    assert.equal(other.box.refuse(), true);
    assert.equal(filled.head.children.length, 1);
});

for (const type of ['focusin', 'input', 'click']) {
    test(`box: the first ${type} in the form loads the widget from our own site`, async () => {
        const page = openPage();
        const { host, use, widget } = page.form();
        use(type); use(type);
        assert.deepEqual(page.head.children.map((script) => script.src), ['https://site.test/assets/cap/cap.min.js']);
        assert.equal(widget(), undefined, 'the element contacts Cap, so it waits for the file');
        await page.load();
        assert.equal(host.all('cap-widget').length, 1);
        assert.doesNotMatch(host.textContent, /Ich bin ein Mensch/, 'the still copy is gone');
    });
}

// The first thing a visitor touches can be the box itself, while it is still a
// copy.
const stillOf = ({ host }) => host.all('div').find((node) => node.attributes['aria-hidden'] === 'true');
const tick = (form, isTrusted = true) => {
    stillOf(form).dispatchEvent(Object.defineProperty(new Event('click'), 'isTrusted', { value: isTrusted }));
};

test('box: a click on the still copy counts as the tick, before and while the file loads', async () => {
    for (const usedBefore of [false, true]) {
        const page = openPage();
        const form = page.form();
        if (usedBefore) form.use();
        tick(form); tick(form);
        assert.equal(page.head.children.length, 1);
        await page.load();
        assert.equal(form.box.token(), 'tok');
        assert.deepEqual([form.alert(), form.red()], ['', false]);
    }
});

test('box: without a click on it the box arrives unticked, also after a script\'s click', async () => {
    const page = openPage();
    const form = page.form();
    tick(form, false);
    assert.equal(page.head.children.length, 0);
    form.use();
    await page.load();
    assert.equal(form.box.token(), null);
});

test('box: a click on the still copy after a refused send never asks for the tick again', async () => {
    const page = openPage();
    const form = page.form();
    form.box.refuse();
    tick(form);
    const said = [];
    const line = form.host.all('p').find((node) => node.attributes.role === 'alert');
    const replace = line.replaceChildren.bind(line);
    line.replaceChildren = (...nodes) => { replace(...nodes); said.push('cleared'); };
    const append = line.append.bind(line);
    line.append = (...nodes) => { append(...nodes); said.push(line.textContent); };
    await page.load();
    assert.ok(!said.includes(DE.required), said.join(' | '));
    assert.equal(form.box.refuse(), false);
});

// Browsers send no click when what was pressed leaves the page before the release.
const press = (form, button = 0) => {
    stillOf(form).dispatchEvent(Object.assign(new Event('pointerdown'), { button }));
};

test('box: the widget does not take the place of the still copy while that is pressed', async () => {
    const page = openPage();
    const form = page.form();
    form.use();
    press(form);
    await page.load();
    assert.equal(form.widget(), undefined);
    page.window.dispatchEvent(new Event('pointerup'));
    tick(form);
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    assert.equal(form.box.token(), 'tok');
});

test('box: a press that ends without a click, or never, does not keep the widget away', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    for (const [end, ms] of [['pointercancel', 1], [null, 1000]]) {
        const page = openPage();
        const form = page.form();
        form.use();
        press(form);
        await page.load();
        assert.equal(form.widget(), undefined);
        if (end) page.window.dispatchEvent(new Event(end));
        t.mock.timers.tick(ms);
        await settle();
        assert.equal(form.box.token(), null);
        assert.ok(form.widget(), String(end));
    }
    const right = openPage();
    const form = right.form();
    form.use();
    press(form, 2);
    await right.load();
    assert.ok(form.widget(), 'the right button is no tick');
});

test('box: a click on the still copy shows the check at work when the file takes a while', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const page = openPage();
    const form = page.form();
    tick(form);
    assert.match(stillOf(form).textContent, /Ich bin ein Mensch/, 'no flicker when the file is quick');
    t.mock.timers.tick(300);
    assert.match(stillOf(form).textContent, /Wird geprüft/);
    assert.ok(stillOf(form).classList.contains('human-check-still-checking'));
    assert.equal(form.alert(), '');
    t.mock.timers.tick(14_700);
    assert.equal(form.alert(), withMail(DE.unavailable), 'after 15 seconds it says so without a send');
    await page.load();
    assert.deepEqual([form.box.token(), form.alert()], ['tok', '']);
});

test('box: a click on the still copy of a file that already takes too long says so at once', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const form = openPage().form();
    form.use();
    t.mock.timers.tick(15_000);
    assert.equal(form.alert(), '');
    tick(form);
    assert.equal(form.alert(), withMail(DE.unavailable));
});

test('box: a file that fails after a click on the still copy ends the look of a check at work', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const page = openPage();
    const form = page.form();
    tick(form);
    t.mock.timers.tick(300);
    await page.failLoad();
    tick(form);
    t.mock.timers.tick(20_000);
    assert.equal(stillOf(form).classList.contains('human-check-still-checking'), false);
    assert.match(stillOf(form).textContent, new RegExp(DE.widget['blocked-label']));
    assert.equal(form.note(), withMail(plain(DE.blocked)));
});

test('box: after a click on the still copy the focus is on the box, unless the visitor went on', async () => {
    for (const wentOn of [false, true]) {
        const page = openPage();
        const form = page.form();
        tick(form);
        if (wentOn) form.field.focus();
        await page.load();
        assert.equal(form.widget().button.focused, wentOn ? 0 : 1);
        // The page stays where the visitor scrolled to, and the ring is for the keyboard.
        if (!wentOn) assert.deepEqual(form.widget().button.focusOptions, { focusVisible: false, preventScroll: true });
    }
    // In the call request a click beside the fields puts the focus on the dialog.
    const page = openPage();
    const form = page.form();
    const dialog = new Node('dialog');
    page.page.append(dialog);
    dialog.focus();
    tick(form);
    await page.load();
    assert.equal(form.widget().button.focused, 1, 'in the dialog');
    const { widget } = await openForm();
    assert.equal(widget().button.focused, 0, 'not without that click');
});

test('box: a click on the still copy counts for that box only, not for the one after it', async () => {
    const page = openPage();
    const form = page.form();
    tick(form);
    form.box.renew();
    form.use();
    await page.load();
    assert.equal(form.box.token(), null);
});

// The call request has a link to the privacy policy inside its form.
test('box: following a link in the form is no use of it', () => {
    const page = openPage();
    const { form, use } = page.form();
    const link = Object.assign(new Node('a'), { href: '/datenschutz' });
    form.append(link);
    for (const type of ['focusin', 'click']) {
        form.dispatchEvent(Object.defineProperties(new Event(type), { isTrusted: { value: true }, target: { value: link } }));
    }
    assert.equal(page.head.children.length, 0);
    use('click');
    assert.equal(page.head.children.length, 1);
});

test('box: a failed check after a click on the still copy is no unhandled error', async () => {
    const page = openPage();
    const form = page.form();
    tick(form);
    const solve = Widget.prototype.solve;
    Widget.prototype.solve = function () { this.work(); this.fail('network_error'); return Promise.reject(new Error('network_error')); };
    try { await page.load(); await settle(); } finally { Widget.prototype.solve = solve; }
    assert.equal(form.note(), withMail(DE.unavailable));
});

test('box: the widget takes all its files from our own site and its requests have a limit', () => {
    const page = openPage();
    page.form().use();
    const { window } = page;
    assert.equal(window.CAP_CUSTOM_WASM_URL, 'https://site.test/assets/cap/cap_wasm_bg.wasm');
    assert.equal(window.CAP_CUSTOM_HASHWX_URL, 'https://site.test/assets/cap/hashwx.wasm');
    assert.equal(window.CAP_PAKO_URL, 'https://site.test/assets/cap/pako_inflate.min.js');
    assert.equal(window.CAP_DISABLE_WIDGET_REF, true);
    assert.equal(typeof window.CAP_CUSTOM_FETCH, 'function');
});

test('box: the widget gets its address, texts and a help page without a report', async () => {
    const { widget } = await openForm('en');
    const { attributes } = widget();
    assert.equal(attributes['data-cap-api-endpoint'], check.ENDPOINT);
    assert.equal(attributes['data-cap-lang'], 'en');
    assert.equal(attributes['data-cap-theme'], 'light');
    assert.equal(attributes['data-cap-troubleshooting-url'], 'https://trycap.dev/guide/troubleshooting/instrumentation.html');
    assert.equal('required' in attributes, false);
    for (const [key, text] of Object.entries(check.texts.en.widget)) assert.equal(attributes[`data-cap-i18n-${key}`], text);
});

test('box: two forms on one page share the widget\'s file, and each has its own check', async () => {
    const page = openPage();
    const [one, two] = [page.form(), page.form()];
    one.use(); two.use();
    assert.equal(page.head.children.length, 1);
    await page.load();
    one.widget().solve('one');
    assert.deepEqual([one.box.token(), two.box.token()], ['one', null]);
});

test('box: a file that does not load, or loads empty, blocks the check', async () => {
    for (const fail of [(page) => page.failLoad(), (page) => page.load({ defines: false })]) {
        const page = openPage();
        const { use, note, alert, red, box, widget } = page.form();
        use();
        await fail(page);
        assert.equal(widget(), undefined);
        assert.deepEqual([note(), alert(), red()], [withMail(plain(DE.blocked)), '', true]);
        assert.equal(box.refuse(), true);
        assert.deepEqual([note(), alert(), red()], ['', withMail(plain(DE.blocked)), true]);
    }
});

test('refuse: starts the check of a form never used, and says it is running', () => {
    const page = openPage();
    const { box, alert, red } = page.form();
    assert.equal(box.refuse(), true);
    assert.equal(page.head.children.length, 1);
    assert.deepEqual([alert(), red()], [DE.running, false]);
});

test('refuse: an unticked box gets the line, the red border and the focus', async () => {
    const { box, widget, alert, red } = await openForm();
    assert.deepEqual([alert(), red()], ['', false]);
    assert.equal(box.refuse(), true);
    assert.deepEqual([alert(), red(), widget().button.focused], [DE.required, true, 1]);
    widget().work();
    assert.deepEqual([alert(), red()], ['', false], 'the tick withdraws the line');
    assert.equal(box.refuse(), true);
    assert.deepEqual([alert(), red()], [DE.running, false]);
});

test('refuse: a send refused while the file loads asks for the tick once the box is there', async () => {
    const page = openPage();
    const { box, widget, alert, note, red } = page.form();
    box.refuse();
    await page.load();
    assert.deepEqual([alert(), note(), red()], [DE.required, '', true]);
    assert.equal(widget().button.focused, 0, 'the visitor may be somewhere else by now');
    widget().work();
    assert.equal(alert(), '');

    // Without a refused send the box appears without a line.
    const quiet = page.form();
    quiet.use();
    await settle();
    assert.deepEqual([quiet.alert(), quiet.note(), quiet.red()], ['', '', false]);
});

test('refuse: a file that takes over 15 s turns the running line into the one with the email link', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const page = openPage();
    const { box, alert, note, red, links, widget } = page.form();
    box.refuse();
    t.mock.timers.tick(14999);
    assert.equal(alert(), DE.running);
    t.mock.timers.tick(1);
    assert.deepEqual([alert(), red(), links.length], [withMail(DE.unavailable), false, 1]);
    assert.equal(box.refuse(), true);
    assert.equal(alert(), withMail(DE.unavailable));

    // It is no failure: the file may still arrive.
    await page.load();
    assert.deepEqual([alert(), note(), red()], [DE.required, '', true]);
    widget().solve('tok');
    assert.deepEqual([box.refuse(), box.token(), alert()], [false, 'tok', '']);
});

test('refuse: the 15 s count from the request for the file, and are silent until a send', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const page = openPage();
    const [one, two] = [page.form(), page.form()];
    one.use();
    t.mock.timers.tick(10000);
    two.use();
    t.mock.timers.tick(5000);
    assert.deepEqual([one.alert(), one.note()], ['', '']);
    for (const { box, alert } of [one, two]) {
        box.refuse();
        assert.equal(alert(), withMail(DE.unavailable));
    }
    // A fresh box waits for the same file.
    one.box.renew(); one.box.refuse();
    assert.equal(one.alert(), withMail(DE.unavailable));
});

test('refuse: the 15 s end with the load or the box', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const page = openPage();
    const [kept, gone] = [page.form(), page.form()];
    kept.box.refuse(); gone.box.refuse();
    gone.box.remove();
    t.mock.timers.tick(14999);
    await page.load();
    t.mock.timers.tick(20000);
    kept.box.refuse();
    assert.deepEqual([kept.alert(), gone.links.length], [DE.required, 0]);
    // A box made long after the file came does not take it for a slow one.
    kept.box.renew(); kept.box.refuse();
    assert.equal(kept.alert(), DE.running);
    await settle();
    assert.equal(kept.alert(), DE.required);

    const removed = openPage();
    const { box, links } = removed.form();
    box.refuse(); box.remove();
    t.mock.timers.tick(20000);
    assert.equal(links.length, 0);
});

test('refuse: a solved box lets the form send', async () => {
    const { box, widget, alert } = await openForm();
    box.refuse();
    widget().solve('tok');
    assert.deepEqual([box.refuse(), box.token(), alert()], [false, 'tok', '']);
});

test('box: a failed check says so politely, and as an alert when the form is sent', async () => {
    const { box, widget, alert, note, red } = await openForm();
    widget().work(); widget().fail('network_error');
    await settle();
    assert.deepEqual([alert(), note(), red()], ['', withMail(DE.unavailable), false]);
    box.refuse();
    assert.deepEqual([alert(), note(), red()], [withMail(DE.unavailable), '', false]);
    widget().work();
    assert.deepEqual([alert(), note()], ['', '']);
});

test('box: the help link that appears after our listener tells a refused browser', async () => {
    const { widget, note, box } = await openForm();
    widget().fail('invalid_solution', true);
    assert.equal(note(), '', 'not decided before the link can be read');
    await settle();
    assert.equal(note(), withMail(plain(DE.blocked)));
    box.reset();
    widget().fail('invalid_solution', false);
    await settle();
    assert.equal(note(), '');
});

test('box: a late error does not count after a solve, a reset or the box going away', async () => {
    const { page, box, widget, note } = await openForm();
    widget().fail('network_error'); widget().reset();
    await settle();
    assert.equal(note(), '');
    widget().fail('network_error'); widget().solve('tok');
    // The token is gone again before the error is looked at.
    widget().reset();
    await settle();
    assert.equal(note(), '');
    widget().fail('network_error');
    box.renew();
    await settle();
    assert.equal(note(), '');
    assert.equal(page.head.children.length, 1);
});

test('box: progress of the background workers is no attempt', async () => {
    const { box, widget, alert } = await openForm();
    widget().emit('progress', { progress: 40 });
    box.refuse();
    assert.equal(alert(), DE.required);
});

test('box: reset and error stay inside the box', async () => {
    const { widget } = await openForm();
    widget().reset();
    assert.equal(widget().lastReset.cancelBubble, true);
    assert.equal(widget().fail('network_error').cancelBubble, true);
});

test('show: an answer\'s line, red only when the visitor has to act', async () => {
    const { box, alert, red } = await openForm();
    for (const [key, isRed] of [['failed', true], ['busy', false], ['unavailable', false], ['unavailableWait', false]]) {
        assert.equal(box.show(key), true);
        assert.deepEqual([alert(), red()], [withMail(DE[key]), isRed], key);
    }
    box.clear();
    assert.deepEqual([alert(), red()], ['', false]);
});

test('show: a refused token\'s line stays for the new tick and goes with its result', async () => {
    const { box, widget, alert, red } = await openForm();
    widget().solve('tok');
    box.reset(); box.show('failed');
    assert.equal(box.token(), null);
    widget().work();
    assert.deepEqual([alert(), red()], [withMail(DE.failed), true]);
    widget().solve('new');
    assert.deepEqual([alert(), red()], ['', false]);
});

test('show: the line of a wait stays until clear(), as the button still counts', async () => {
    const { box, widget, alert, note } = await openForm();
    box.show('busy');
    widget().solve('tok');
    assert.equal(alert(), withMail(DE.busy));
    widget().reset(); widget().fail('instr_blocked');
    await settle();
    assert.deepEqual([alert(), note()], [withMail(DE.busy), '']);
    box.clear();
    assert.deepEqual([alert(), note()], ['', withMail(plain(DE.blocked))]);
});

test('lines: each new mail link is handed over once', async () => {
    const { box, host, links } = await openForm();
    box.refuse();
    assert.equal(links.length, 0);
    box.show('busy');
    assert.equal(links.length, 1);
    assert.equal(host.all('a')[0], links[0]);
    assert.match(links[0].href, /^mailto:info@anora-systems\.com$/);
    box.show('failed');
    assert.equal(links.length, 2);
    assert.notEqual(links[0], links[1]);
});

test('lines: the focus on a link of a line that goes moves to the box', async () => {
    const { box, host, widget, submit } = await openForm();
    box.show('busy');
    host.all('a')[0].focus();
    box.clear();
    assert.deepEqual([widget().button.focused, submit.focused], [1, 0]);

    // The polite line too.
    widget().fail('network_error');
    await settle();
    host.all('a')[0].focus();
    widget().reset();
    assert.deepEqual([widget().button.focused, submit.focused], [2, 0]);
});

test('lines: without a box the focus moves to the submit button', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const page = openPage();
    const { box, host, submit, note } = page.form();
    box.refuse();
    t.mock.timers.tick(15000);
    host.all('a')[0].focus();
    await page.failLoad();
    assert.deepEqual([submit.focused, note()], [1, withMail(plain(DE.blocked))]);
});

test('lines: the focus stays where it is when it is on no link of the line', async () => {
    const { box, widget, field, submit } = await openForm();
    field.focus();
    box.show('busy'); box.clear();
    widget().fail('network_error');
    await settle();
    widget().reset();
    assert.deepEqual([field.focused, widget().button.focused, submit.focused], [1, 0, 0]);
});

test('lines: the blocked line\'s link loads the page again', async () => {
    const { page, box, widget, host, links } = await openForm();
    widget().fail('instr_blocked');
    await settle();
    box.refuse();
    const [reload, mail] = host.all('a');
    assert.deepEqual([reload.textContent, mail], ['laden Sie die Seite neu', links.at(-1)]);
    const click = new Event('click', { cancelable: true });
    reload.dispatchEvent(click);
    assert.deepEqual([click.defaultPrevented, page.location.reloads], [true, 1]);
});

test('lines: the reload keeps what was typed first', async () => {
    const { page, box, widget, host } = await openForm();
    const calls = [];
    page.window.AnoraKeepFields = { keep: (to) => calls.push([to, page.location.reloads]) };
    widget().fail('instr_blocked');
    await settle();
    box.refuse();
    host.all('a')[0].dispatchEvent(new Event('click', { cancelable: true }));
    assert.deepEqual([calls, page.location.reloads], [[['/contact', 0]], 1]);
});

test('focus: goes to the box, and says when there is none', async () => {
    const page = openPage();
    const { box, use, widget } = page.form();
    assert.equal(box.focus(), false, 'the still copy cannot take it');
    use();
    await page.load();
    assert.deepEqual([box.focus(), widget().button.focused], [true, 1]);
    box.remove();
    assert.equal(box.focus(), false);
});

test('remove: takes the box away without a new check', async () => {
    const { page, box, host, widget, use } = await openForm();
    const gone = widget();
    gone.solve('tok');
    box.remove();
    assert.deepEqual([host.children.length, box.token()], [0, null]);
    use(); box.reset(); box.clear();
    assert.equal(box.show('failed'), false);
    await settle();
    assert.deepEqual([host.children.length, gone.resets, page.head.children.length], [0, 1, 1]);
});

test('remove: a box taken away while its file loads never appears', async () => {
    for (const arrive of [(page) => page.load(), (page) => page.failLoad()]) {
        const page = openPage();
        const { box, host, use, links } = page.form();
        use(); box.remove();
        await arrive(page);
        assert.deepEqual([host.children.length, page.widgets.length, links.length], [0, 0, 0]);
    }
});

test('remove: an error on its way writes no line for a box that is gone', async () => {
    const { box, widget, links } = await openForm();
    widget().fail('network_error');
    box.remove();
    await settle();
    assert.equal(links.length, 0);
});

test('box: the reset the widget sends as it leaves the page is ignored', async () => {
    const { page, box, widget } = await openForm();
    const leaving = widget();
    leaving.solve('tok');
    page.page.replaceChildren();
    assert.deepEqual([leaving.resets, box.token()], [1, 'tok']);
});

test('renew: a fresh box that waits for the form to be used again', async () => {
    const { page, box, widget, use } = await openForm();
    widget().solve('tok');
    box.remove(); box.renew();
    assert.deepEqual([widget(), box.token()], [undefined, null]);
    use();
    await settle();
    assert.equal(page.head.children.length, 1);
    widget().solve('second');
    assert.equal(box.token(), 'second');
});

test('box: without an endpoint there is no box, and the forms send as before', () => {
    const page = openPage(SOURCE.replace(check.ENDPOINT, ''));
    const { box, host, use } = page.form();
    use(); box.renew();
    assert.equal(box.show('failed'), false, 'the form has to say it itself');
    assert.equal(box.focus(), false);
    assert.equal(host.classList.contains('hidden'), true, 'no gap where the box would be');
    assert.deepEqual([box.refuse(), box.token(), host.children.length, page.head.children.length], [false, null, 0, 0]);
});
