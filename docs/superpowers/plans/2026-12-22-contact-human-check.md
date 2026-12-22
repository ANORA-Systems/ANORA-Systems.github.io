# Human Check on the Website's Forms Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The contact form, the Enterprise request and the call request send only after the visitor has passed our own Cap check.

**Architecture:** A new `js/human-check.js` holds the check: rules without a page (tested under Node) and the box on the page. `js/contact-api.js` sends the token and tells the API's answers apart by `code`. The two form scripts connect them. The widget is served from `assets/cap/`.

**Tech Stack:** Plain JavaScript (no npm, no framework), Tailwind 3.4.17 through `_build/build.py`, Python `unittest`, `node --test`, Cap widget 0.1.67.

**Spec:** `docs/superpowers/specs/2026-12-22-contact-human-check-design.md`

One change from the spec: the still copy of the box is drawn by `js/human-check.js` instead of standing in five places in the markup. The page reserves its 56 px, so nothing jumps, and look and wording have one home.

## Global Constraints

- Cap endpoint: `https://cap.anora-systems.com/ecdcc09021/` (public). The secret never appears in this repo.
- Never request a file from another server. Files served from `assets/cap/`, unchanged, with these SHA-256 values:
  - `cap.min.js` (`@cap.js/widget` 0.1.67) `bbdacd5a50140f3c0e092db5b9e27db1b7104fd28a93c066fe03ff99f59ea58e`
  - `cap_wasm_bg.wasm` (`@cap.js/wasm` 0.0.8, `browser/`) `e4f3c00246a775193661f9277ca1288cd310a6514de166ecc2176ccd26fb06a9`
  - `hashwx.wasm` (same package) `b1a0dbb3ef444d3c7069e0a5e0a0273ffa4cf8fef62cbbe43761c02f7cd6aff5`
  - `pako_inflate.min.js` (`pako` 2.1.0, `dist/`) `fa226c8e1e3556993260e6a5c1fe94e225da59b3418a06811fdc51d308f8bb43`
- No send without a solved token. The email link is offered on every failure of the check.
- Nothing contacts Cap before the visitor uses a form.
- Visible German uses "Sie". No em dashes in visible text.
- The hidden trap field (`website`) stays as it is.
- Run both suites before each commit: `python -m unittest discover -s _tests` and `node --test`.
- Nothing is pushed or merged without Erik's yes.

## Review Focus

- The token expires (2 hours) while someone writes: the box is unticked again, send says "tick the box", nothing typed is lost. (Task 3)
- Send is pressed twice, or while the box is still checking: one request at most, "still running". (Tasks 3, 5)
- A 429 or 503 without a readable JSON body, for example from a proxy: the plain "could not be sent" message, no countdown. (Task 1)
- Only one form got a "too many checks" answer: the other form's button waits too and explains why. (Tasks 1, 5)
- Fields filled by the language switch or autofill, so no field was ever focused: the check still starts. (Task 5)

---

### Task 1: The API's answers by code, and the token

**Files:**
- Modify: `js/contact-api.js` (`send`, `startWait`, `onWait`, header comment)
- Test: `_tests/contact-api.test.js`

**Interfaces:**
- Produces:
  - `send({ subject, message, senderEmail, website, humanCheckToken })` resolves to one of `{status:'sent'}`, `{status:'busy',retryAfter}`, `{status:'checkFailed'}`, `{status:'checkBusy',retryAfter}`, `{status:'checkUnavailable',retryAfter}`, `{status:'tooLong',over}`, `{status:'failed'}`
  - `startWait(seconds, reason = 'busy')`, `waitReason(): string | null`; listeners get `start(reason)`. Reasons: `'busy'`, `'checkBusy'`, `'checkUnavailable'`.

- [ ] **Step 1: Write the failing tests.** `fakeFetch(status, headers, body)` gets `json: async () => { if (body === undefined) throw new SyntaxError('no JSON'); return body; }`. Existing 429 tests pass `{ code: 'contact_request_rate_limit_exceeded' }`.

```js
test('send: each answer is told apart by its code, not its status', async () => {
    const cases = [
        [400, 'human_check_failed', { status: 'checkFailed' }],
        [429, 'human_check_busy', { status: 'checkBusy', retryAfter: 60 }],
        [429, 'contact_request_rate_limit_exceeded', { status: 'busy', retryAfter: 60 }],
        [503, 'human_check_unavailable', { status: 'checkUnavailable', retryAfter: 60 }],
        [503, 'contact_request_delivery_failed', { status: 'failed' }],
        [403, 'contact_request_origin_not_allowed', { status: 'failed' }],
        [429, 'something_new', { status: 'failed' }],
    ];
    for (const [status, code, expected] of cases) {
        const fetch = fakeFetch(status, { 'retry-after': '60' }, { code });
        assert.deepEqual(await withFetch(fetch, () => api.send(message)), expected, code);
    }
});
test('send: an error without a JSON body counts as failed', async () => {
    for (const status of [429, 503]) {
        assert.deepEqual(await withFetch(fakeFetch(status, { 'retry-after': '60' }), () => api.send(message)), { status: 'failed' });
    }
});
test('send: the token goes along as human_check_token, and is left out when there is none', async () => {
    const withToken = fakeFetch(204);
    await withFetch(withToken, () => api.send({ ...message, humanCheckToken: 'tok' }));
    assert.equal(JSON.parse(withToken.calls[0].options.body).human_check_token, 'tok');
    const without = fakeFetch(204);
    await withFetch(without, () => api.send(message));
    assert.equal('human_check_token' in JSON.parse(without.calls[0].options.body), false);
});
test('wait: every form learns the reason, also one that joins later', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 0 });
    const api = freshApi();
    const reasons = [];
    const listener = { start: (reason) => reasons.push(reason), tick() {}, done() {} };
    const stops = [api.onWait(listener)];
    assert.equal(api.waitReason(), null);
    api.startWait(5, 'checkBusy');
    stops.push(api.onWait(listener));
    assert.deepEqual(reasons, ['checkBusy', 'checkBusy']);
    assert.equal(api.waitReason(), 'checkBusy');
    t.mock.timers.tick(5000);
    assert.equal(api.waitReason(), null);
    stops.forEach((stop) => stop());
});
```

- [ ] **Step 2: Run `node --test _tests/contact-api.test.js`.** Expected: the four new tests fail.
- [ ] **Step 3: Implement.** Read the body inside the existing 20-second limit. Update the header comment with the request field and all codes.
- [ ] **Step 4: Run `node --test`.** Expected: 0 failures.
- [ ] **Step 5: Commit** "Tell the contact endpoint's answers apart by their code".

### Task 2: The widget's files

**Files:**
- Create: `assets/cap/cap.min.js`, `cap_wasm_bg.wasm`, `hashwx.wasm`, `pako_inflate.min.js`, `LICENSE-cap.txt` (full Apache 2.0 text with Cap's copyright line), `LICENSE-hashwx.txt` (HashWX is LGPL 3.0 or later, although the npm package says Apache 2.0), `LICENSE-pako.txt`, `README.md` (versions, source packages, how to update together with the dashboard and web UI)
- Modify: `.gitattributes` (`assets/cap/** -text`, so line endings and checksums stay), `open-source-lizenzen.html`, `en/open-source-licenses.html` (four rows: Cap widget 0.1.67, Cap WebAssembly 0.0.8, HashWX, pako 2.1.0)
- Test: `_tests/test_self_hosted_assets.py`

- [ ] **Step 1: Write the failing test** `test_cap_files_are_the_pinned_versions`: the built `assets/cap/` files have the four SHA-256 values above, and both licence pages link `LICENSE-cap.txt`, `LICENSE-hashwx.txt` and `LICENSE-pako.txt`.
- [ ] **Step 2: Run it.** Expected: FAIL, files missing.
- [ ] **Step 3: Add the files** from the npm packages `@cap.js/widget@0.1.67`, `@cap.js/wasm@0.0.8`, `pako@2.1.0`, and the licence rows.
- [ ] **Step 4: Except this one file from the CDN test.** `test_scripts_fetch_no_font_or_icon_cdn` skips `assets/cap/cap.min.js` only, with a comment: its three jsDelivr defaults are replaced by our loader, which Task 4 tests.
- [ ] **Step 5: Run both suites.** Expected: OK. **Commit** "Serve the Cap widget from our own site".

### Task 3: The rules of the check

**Files:**
- Create: `js/human-check.js` (module pattern of `js/contact-api.js`: `module.exports` under Node, else `window.AnoraHumanCheck`)
- Test: `_tests/human-check.test.js`

**Interfaces:**
- Produces:
  - `ENDPOINT = 'https://cap.anora-systems.com/ecdcc09021/'`
  - `createState(onChange: (status) => void)` returns `{ status(), token(), start(), loaded(), loadFailed(), solve(token), reset(), progress(verifying: boolean), error(code, helpShown: boolean) }`
  - statuses `'idle' | 'loading' | 'unsolved' | 'checking' | 'solved' | 'unavailable' | 'blocked'`
  - `refusal(status)` returns the text key `null | 'required' | 'running' | 'unavailable' | 'blocked'`
  - `fetchWithin(ms, fetchImpl = fetch)` returns a `fetch` that aborts after `ms` or with the caller's own signal; no `AbortSignal.any` (older Safari and Firefox)

- [ ] **Step 1: Write the failing tests**

```js
const started = () => { const s = check.createState(() => {}); s.start(); s.loaded(); return s; };
test('status: only a solve gives a token, and a reset or expiry takes it away', () => {
    const s = started();
    assert.equal(s.status(), 'unsolved');
    s.progress(true); assert.equal(s.status(), 'checking');
    s.solve('tok'); assert.deepEqual([s.status(), s.token()], ['solved', 'tok']);
    s.reset(); assert.deepEqual([s.status(), s.token()], ['unsolved', null]);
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
test('status: a file that does not load blocks the check, and start() runs once', () => {
    const seen = []; const s = check.createState((status) => seen.push(status));
    s.start(); s.start(); s.loadFailed();
    assert.deepEqual(seen, ['loading', 'blocked']);
});
test('refusal: only a solved check lets the form send', () => {
    const expected = { idle: 'running', loading: 'running', checking: 'running', unsolved: 'required', unavailable: 'unavailable', blocked: 'blocked', solved: null };
    for (const [status, key] of Object.entries(expected)) assert.equal(check.refusal(status), key, status);
});
```

  Also `fetchWithin: gives up after the limit` (15000 ms, mocked timers, the inner fetch's signal is aborted) and `fetchWithin: passes the caller's abort on`.
- [ ] **Step 2: Run `node --test _tests/human-check.test.js`.** Expected: FAIL, module missing.
- [ ] **Step 3: Implement.** A comment names the source: the dashboard's `src/lib/auth/human-check-widget.svelte.ts` at `c27db64c2`, checked against widget 0.1.67.
- [ ] **Step 4: Run `node --test`.** Expected: 0 failures. **Commit** "Add the rules of the human check".

### Task 4: The box on the page

**Files:**
- Modify: `js/human-check.js`, `_build/site.css` (component `.human-check`), `_tools/serve.py`
- Test: `_tests/human-check.test.js`, `_tests/test_self_hosted_assets.py`, `_tests/test_serve.py`

**Interfaces:**
- Consumes: Task 3.
- Produces: `mount(host, { form, lang, onMailLink })`, `host` an empty `<div data-human-check>`, returning
  - `token(): string | null`
  - `refuse(): boolean` starts the check if needed; if not solved, shows the line, focuses the box and returns `true`
  - `show(key)` with `'failed' | 'busy' | 'unavailable' | 'unavailableWait'`, and `clear()`
  - `reset()` clears the box after an answer; `remove()` takes the box away without a new challenge; `renew()` puts a fresh, not yet loaded box in place
  - `onMailLink(link)` is called once per mail link so the form can wire it

- [ ] **Step 1: Write the failing tests.** Python: `js/human-check.js` sets `CAP_CUSTOM_WASM_URL`, `CAP_CUSTOM_HASHWX_URL`, `CAP_PAKO_URL`, `CAP_CUSTOM_FETCH` and `CAP_DISABLE_WIDGET_REF`, each before `cap.min.js` is requested, and each file it names exists in the built site. Node: `texts.de` and `texts.en` have the same keys, none contains an em dash, and `texts.de` contains neither "du" nor "dein" as a word. Serve: `--cap http://127.0.0.1:3999/key/` replaces `ENDPOINT` in the served copy only.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement `mount`**
  - Start on the first `focusin`, `input` or `click` in the form. Not on hover and not on `pointerdown`: a mouse passing over the form, or a finger that scrolls the page, is not using it, and the privacy policy says Cap is contacted only on use. Load `assets/cap/cap.min.js` by script tag, once per page, its address taken from `document.currentScript.src`.
  - `<cap-widget>` gets `data-cap-api-endpoint`, `data-cap-lang`, `data-cap-theme="light"`, the texts, and `data-cap-troubleshooting-url="https://trycap.dev/guide/troubleshooting/instrumentation.html"` (without it the widget sends page and browser details there). No `required`.
  - Ignore events once the element is off the page; stop `reset` and `error` from bubbling; read the help link in a microtask, as it can appear after our listener.
  - Look from the spec, through `--cap-*` properties plus the widget's private `--_t-ok` and `--_t-err`. Still copy: `aria-hidden`, same measurements.
  - The line under the box is an alert when a send was refused, else a polite status that is always in the page. Red border only for `required`, `failed` and `blocked`.
- [ ] **Step 4: Use exactly these lines**

| Key | German | English |
|---|---|---|
| required | Setzen Sie zuerst das Häkchen oben. | Tick the box above first. |
| running | Die Prüfung läuft noch. Einen Moment bitte. | The check is still running. One moment, please. |
| unavailable | Die Prüfung ist gerade nicht verfügbar. Bitte versuchen Sie es in etwa einer Minute erneut. | The check is not available right now. Please try again in about a minute. |
| unavailableWait | Die Prüfung ist gerade nicht verfügbar. Sie können wieder senden, sobald der Zähler am Button abgelaufen ist. | The check is not available right now. You can send again once the timer on the button runs out. |
| busy | Gerade kommen zu viele Prüfungen aus Ihrem Netzwerk. Sie können wieder senden, sobald der Zähler am Button abgelaufen ist. | Too many checks from your network right now. You can send again once the timer on the button runs out. |
| failed | Wir konnten nicht bestätigen, dass Sie ein Mensch sind. Setzen Sie das Häkchen erneut und senden Sie noch einmal. | We could not confirm that you are a person. Tick the box again and send once more. |
| blocked | Die Prüfung funktioniert in diesem Browser nicht. Ein Werbeblocker kann sie blockieren: Nehmen Sie einen anderen Browser oder schalten Sie den Werbeblocker für diese Seite aus und [laden Sie die Seite neu]. | The check does not work in this browser. An ad blocker can block it: try another browser, or turn the ad blocker off for this page and [reload the page]. |
| mail link | Per E-Mail senden | Send by email |

  The bracketed words are a link that reloads the page. The mail link follows every line except `required` and `running`. The widget's own labels are the web UI's `specscout_human_check_*` texts, copied from its `messages/de.json` and `en.json`.
- [ ] **Step 5: Run both suites.** Expected: OK. **Commit** "Add the human check box".

### Task 5: The three forms

**Files:**
- Modify: `js/contact-form.js`, `js/call-scheduler.js`, `contact.html`, `enterprise.html`, `en/contact.html`, `en/enterprise.html`
- Test: `_tests/test_build.py`

**Interfaces:** Consumes Tasks 1 and 4.

- [ ] **Step 1: Write the failing test** `test_every_form_page_has_the_human_check`: each of the four pages has exactly one `data-human-check` between the trap field and `data-error`, reserves its height (`min-h-14`), and loads `human-check.js` before `contact-form.js` and `call-scheduler.js`.
- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Add the element and script to the pages**, and the element to the dialog's step 2, after the privacy line.
- [ ] **Step 4: Connect both scripts the same way**
  - Submit order: already sending or waiting, then `reportValidity()`, then `check.refuse()`, then send with `check.token()`.
  - `sent`: `check.remove()`. `tooLong`: keep the box, nothing was sent. Every other result: `check.reset()`.
  - `checkFailed`: `show('failed')`. `checkBusy` and `checkUnavailable`: `startWait(retryAfter, status)`; without a readable time, `show('unavailable')` text and no countdown.
  - The wait listener shows today's error box for reason `busy`, else the check's line (`busy` or `unavailableWait`), in both forms.
  - Mail links from `onMailLink` get the same `keepMailtoCurrent` and "mail" confirmation as the existing one.
  - A second call request after a sent one: `renew()` in the dialog's `reset()`.
- [ ] **Step 5: Run both suites.** Expected: OK. **Commit** "Ask for the human check before sending any form".

### Task 6: Try it in a real browser

**Files:** none, unless a defect is found (fix with a test in the task that owns the code).

- [ ] **Step 1: Start** `python _tools/serve.py 8010 --cap <local Cap endpoint>`. The local Cap runs as `cap-local` on 127.0.0.1:3999; it needs a site key that allows `http://localhost:8010`. Our API refuses this address, so its answers are simulated in the browser.
- [ ] **Step 2: Check on `/contact`, `/enterprise` and their English pages, and in the dialog:** no request to Cap before the form is used; solve and send; each API answer; Cap paused; `cap.min.js` blocked; an expired token; language switch with filled fields; two call requests in a row; no request to any foreign server.
- [ ] **Step 3: Check use:** keyboard only, the texts a screen reader gets (accessibility tree), widths 280, 320, 360 and 768 px, and that nothing moves when the box loads.
- [ ] **Step 4: Report** what was seen, with screenshots, including anything that could not be tested.

### Task 7: Legal texts and README

**Files:**
- Modify: `datenschutz.html`, `en/privacy.html`, `README.md`
- Test: `_tests/test_build.py`

Starts after the sign-up text (branch `docs/privacy-human-check`, section A.13) is approved and in this branch.

- [ ] **Step 1: Write the failing test** `test_privacy_pages_name_the_human_check_of_the_forms`: in both languages the sections B.2, B.3 and B.4 refer to A.13.
- [ ] **Step 2: Change the texts, both languages**
  - A.13: also before contact, Enterprise and call requests; on the website the connection starts when the visitor begins to use a form; the alternative is an email (A.2).
  - B.2: "Eine Verbindung zu unseren eigenen Servern entsteht erst, wenn Sie eines unserer Formulare benutzen: zu cap.anora-systems.com für die Prüfung auf automatisierte Zugriffe (A.13) und zu api.anora-systems.com, wenn Sie es absenden (B.3, B.4)." English: "A connection to our own servers is made only when you use one of our forms: to cap.anora-systems.com for the check for automated access (A.13), and to api.anora-systems.com when you send it (B.3, B.4)."
  - B.3, abuse paragraph, new first sentence: "Vor dem Absenden prüfen wir, ob ein Mensch das Formular ausfüllt (A.13)." English: "Before you send the form, we check whether a person is filling it in (A.13)." B.4 names the check among its protections.
  - Date: the day of publication.
- [ ] **Step 3: README:** the exception under "Self-hosted assets only", `serve.py --cap`, the new tests, the manual check from Task 6.
- [ ] **Step 4: Run both suites.** Expected: OK. **Commit** the legal texts and the README separately.

## After the tasks

1. Preview for Erik with a short checklist, and wait for "looks good".
2. Code review of the whole branch, repeated until nothing new turns up.
3. Bring in current `origin/dev`, run both suites, Erik's click-through, then his yes for the merge.
4. Live: website first, one test message per form, about a day later the API switch.
