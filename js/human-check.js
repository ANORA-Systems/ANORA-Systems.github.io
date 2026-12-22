// The human check (Cap) in front of both contact forms, the written contact form
// (js/contact-form.js) and the call scheduler (js/call-scheduler.js). First the
// rules, which read no page: when a form may send, and what each error of Cap's
// widget means. Then the box on the page, mount(), and its texts. The look is
// the .human-check component in _build/site.css. It puts its functions on
// window.AnoraHumanCheck (module.exports under Node, where
// _tests/human-check.test.js runs all of it without a browser).
//
// The rules of the widget's errors come from the SpecScout dashboard's
// src/lib/auth/human-check-widget.svelte.ts at c27db64c2, checked against
// widget 0.1.67. The reasons are written out there.
(function (root) {
    'use strict';

    // The widget's endpoint, <Cap server>/<site key>/. Empty, the forms show no
    // box and send without a check. `_tools/serve.py --cap` replaces this line in
    // the copy it serves.
    const ENDPOINT = 'https://cap.anora-systems.com/ecdcc09021/';

    // Where a widget error leaves the check:
    //   'unsolved'     the box's "Try again" can fix it: the check took too long
    //                  the first time, or the puzzle's answer was wrong
    //   'blocked'      this browser cannot run the check: too slow a second time,
    //                  its iframe refused, or the Cap server refused the browser
    //   'unavailable'  Cap cannot check right now, also for a code not known here
    // timeoutsBefore: the 'instr_timeout' errors since the last solve. helpShown:
    // the widget shows its help link, which alone tells a refused browser from a
    // wrong answer.
    function afterError(code, helpShown, timeoutsBefore) {
        if (code === 'instr_timeout') return timeoutsBefore === 0 ? 'unsolved' : 'blocked';
        if (code === 'instr_blocked') return 'blocked';
        if (code !== 'invalid_solution') return 'unavailable';
        return helpShown ? 'blocked' : 'unsolved';
    }

    // The check of one form's box:
    //   'idle'         the widget is not asked for yet
    //   'loading'      its files are on the way
    //   'unsolved'     the box waits for the visitor's tick
    //   'checking'     the box works on it
    //   'solved'       there is a token, and only now
    //   'unavailable'  see afterError
    //   'blocked'      see afterError; also when the widget's file does not load
    // onChange(status) runs on a change of status only.
    function createState(onChange) {
        let status = 'idle';
        let token = null;
        let loaded = false;
        let timeouts = 0;

        function enter(next) {
            if (next === status) return;
            status = next;
            onChange(status);
        }

        return {
            status: () => status,
            token: () => token,
            start() {
                if (status === 'idle') enter('loading');
            },
            // A solve or an error can arrive first; it stands.
            loaded() {
                loaded = true;
                if (status === 'loading') enter('unsolved');
            },
            loadFailed() {
                if (status === 'loading') enter('blocked');
            },
            // A solve without a token would let the form send nothing.
            solve(solved) {
                if (typeof solved !== 'string' || solved === '') {
                    token = null;
                    enter('unavailable');
                    return;
                }
                token = solved;
                timeouts = 0;
                enter('solved');
            },
            // The widget's own reset, also when its token expires. The timeout
            // count stays: a browser whose iframe is blocked stays so.
            reset() {
                if (!loaded) return;
                token = null;
                enter('unsolved');
            },
            // verifying: the widget's own box says it works. Its workers report
            // progress after an error too, which is no new attempt.
            progress(verifying) {
                if (verifying && token === null) enter('checking');
            },
            // A token already held stays good whatever fails afterwards.
            error(code, helpShown) {
                if (token !== null) return;
                const next = afterError(code, helpShown, timeouts);
                if (code === 'instr_timeout') timeouts += 1;
                enter(next);
            },
        };
    }

    // The text a form shows when it is sent in this status, as its key; null
    // lets it send, which only 'solved' does.
    const REFUSAL_BY_STATUS = {
        idle: 'running',
        loading: 'running',
        checking: 'running',
        unsolved: 'required',
        unavailable: 'unavailable',
        blocked: 'blocked',
        solved: null,
    };

    function refusal(status) {
        // Own keys only: 'toString' is no status.
        return Object.prototype.hasOwnProperty.call(REFUSAL_BY_STATUS, status)
            ? REFUSAL_BY_STATUS[status]
            : 'unavailable';
    }

    // The line for show() after an answer of send() in js/contact-api.js, or null
    // when the answer is not about the check. counting: the button counts down to
    // the next try, which the line then explains.
    function answerLine(status, counting) {
        if (status === 'checkFailed') return 'failed';
        if (status === 'checkBusy') return counting ? 'busy' : 'unavailable';
        if (status === 'checkUnavailable') return counting ? 'unavailableWait' : 'unavailable';
        return null;
    }

    // A fetch for the widget's requests to Cap that gives up after `ms`: the
    // widget sets no limit of its own, so a server that never answers would keep
    // its box checking for minutes. AbortSignal.any is missing in older Safari
    // and Firefox, so the caller's signal is linked by hand. send() in
    // js/contact-api.js has its own, simpler limit: it reads the body itself and
    // has no caller's signal. Extract one helper if a second wrapper of fetch
    // like this one appears.
    function fetchWithin(ms, fetchImpl = fetch) {
        return (input, init = {}) => {
            const controller = new AbortController();
            const own = init.signal;
            const forward = () => controller.abort(own.reason);
            // The widget passes one signal for its whole life, so every request
            // takes its listener off again.
            const release = () => { if (own) own.removeEventListener('abort', forward); };
            if (own && own.aborted) forward();
            else if (own) own.addEventListener('abort', forward, { once: true });
            // A plain error without a `code`, so the widget reports a failed
            // request. Left running after an answer: it also bounds reading the
            // body.
            const timer = setTimeout(() => {
                release();
                controller.abort(new TypeError("The check's server did not answer in time"));
            }, ms);
            return fetchImpl(input, { ...init, signal: controller.signal }).catch((error) => {
                clearTimeout(timer);
                release();
                throw error;
            });
        };
    }

    // ---- The texts -----------------------------------------------------------
    // The lines under the box by key, and under `widget` what the widget shows and
    // reads out, by the name in its data-cap-i18n-<name> attribute (the web UI's
    // specscout_human_check_* texts). Its required-label is left out: the widget
    // shows it only with `required`, which the forms' own line replaces. A spoken
    // name (-aria-label) contains the words the box shows to act on, as voice
    // control finds it by them. Words in [brackets] become a link that loads the
    // page again.
    const texts = {
        de: {
            required: 'Setzen Sie zuerst das Häkchen oben.',
            running: 'Die Prüfung läuft noch. Einen Moment bitte.',
            unavailable: 'Die Prüfung ist gerade nicht verfügbar. Bitte versuchen Sie es in etwa einer Minute erneut.',
            unavailableWait: 'Die Prüfung ist gerade nicht verfügbar. Sie können wieder senden, sobald der Zähler am Button abgelaufen ist.',
            busy: 'Gerade kommen zu viele Prüfungen aus Ihrem Netzwerk. Sie können wieder senden, sobald der Zähler am Button abgelaufen ist.',
            failed: 'Wir konnten nicht bestätigen, dass Sie ein Mensch sind. Setzen Sie das Häkchen erneut und senden Sie noch einmal.',
            blocked: 'Die Prüfung funktioniert in diesem Browser nicht. Ein Werbeblocker kann sie blockieren: Nehmen Sie einen anderen Browser oder schalten Sie den Werbeblocker für diese Seite aus und [laden Sie die Seite neu].',
            mail: 'Per E-Mail senden',
            widget: {
                'initial-state': 'Ich bin ein Mensch',
                'verifying-label': 'Wird geprüft…',
                'slow-label': 'Wird noch geprüft…',
                'solved-label': 'Bestätigt',
                'failed-label': 'Etwas ist schiefgelaufen',
                'offline-label': 'Keine Verbindung',
                'timeout-label': 'Hat zu lange gedauert',
                'retry-label': 'Erneut versuchen',
                'expired-label': 'Abgelaufen',
                'verify-again-label': 'Erneut prüfen',
                'blocked-label': 'Dieser Browser konnte nicht geprüft werden',
                'instr-error-label': 'Die Prüfung konnte nicht starten',
                'unavailable-label': 'Prüfung nicht verfügbar',
                'csp-error-label': 'Von dieser Website blockiert',
                'wasm-disabled': 'Aktivieren Sie WebAssembly für eine deutlich schnellere Prüfung',
                'troubleshooting-label': 'Hilfe',
                'group-aria-label': 'Prüfung, ob Sie ein Mensch sind',
                'verify-aria-label': 'Ich bin ein Mensch',
                'verifying-aria-label': 'Es wird geprüft, ob Sie ein Mensch sind, bitte warten',
                'verified-aria-label': 'Bestätigt. Sie können fortfahren.',
                'error-aria-label': 'Die Prüfung ist fehlgeschlagen. Erneut versuchen.',
                'expired-aria-label': 'Die Prüfung ist abgelaufen. Erneut prüfen.',
            },
        },
        en: {
            required: 'Tick the box above first.',
            running: 'The check is still running. One moment, please.',
            unavailable: 'The check is not available right now. Please try again in about a minute.',
            unavailableWait: 'The check is not available right now. You can send again once the timer on the button runs out.',
            busy: 'Too many checks from your network right now. You can send again once the timer on the button runs out.',
            failed: 'We could not confirm that you are a person. Tick the box again and send once more.',
            blocked: 'The check does not work in this browser. An ad blocker can block it: try another browser, or turn the ad blocker off for this page and [reload the page].',
            mail: 'Send by email',
            widget: {
                'initial-state': 'I am a person',
                'verifying-label': 'Checking…',
                'slow-label': 'Still working on it…',
                'solved-label': 'Confirmed',
                'failed-label': 'Something went wrong',
                'offline-label': 'No connection',
                'timeout-label': 'Took too long',
                'retry-label': 'Try again',
                'expired-label': 'Expired',
                'verify-again-label': 'Check again',
                'blocked-label': 'Could not check this browser',
                'instr-error-label': 'Could not start the check',
                'unavailable-label': 'Check unavailable',
                'csp-error-label': 'Blocked by this website',
                'wasm-disabled': 'Turn on WebAssembly for a much faster check',
                'troubleshooting-label': 'Get help',
                'group-aria-label': 'Check that you are a person',
                'verify-aria-label': 'I am a person',
                'verifying-aria-label': 'Checking that you are a person, please wait',
                'verified-aria-label': 'Confirmed. You can go on.',
                'error-aria-label': 'The check failed. Please try again.',
                'expired-aria-label': 'The check expired. Select it to check again.',
            },
        },
    };

    // ---- The widget's file ---------------------------------------------------

    // How long the widget waits for each answer of the Cap server.
    const REQUEST_TIMEOUT = 15000;
    // Named although it is the widget's own default page: only an address it is
    // given stays as it is. To its default the widget adds a report for
    // trycap.dev with our page, the site key and details of the browser.
    const HELP_URL = 'https://trycap.dev/guide/troubleshooting/instrumentation.html';
    // This file's own address, which leads to assets/cap/ from every page. Only
    // known while the file runs for the first time.
    const OWN_URL = typeof document === 'undefined' ? null : document.currentScript.src;

    function capFile(name) {
        return new URL(`../assets/cap/${name}`, OWN_URL).href;
    }

    // From here on a refused send offers the email instead of "still running". The
    // browser itself gives up on a file that hangs only after minutes.
    const SLOW_LOAD = 15000;

    // A click on the still copy shows the check at work only after this time: a file
    // that comes sooner brings the widget, and both looks in a row would flicker.
    const QUICK_LOAD = 300;
    // How long a press on the still copy may hold the widget back.
    const LONG_PRESS = 1000;

    let widgetLoad = null;
    let loadingSince = null;    // only while the file is on its way

    // Loads the widget, once per page: resolves when <cap-widget> can be created.
    // It rejects when the file does not come, or comes without the widget, as from
    // an ad blocker that answers with an empty script. The settings come first:
    // without them the widget takes three files from jsDelivr.
    function loadWidget() {
        if (!widgetLoad) {
            widgetLoad = new Promise((resolve, reject) => {
                window.CAP_CUSTOM_WASM_URL = capFile('cap_wasm_bg.wasm');
                window.CAP_CUSTOM_HASHWX_URL = capFile('hashwx.wasm');
                window.CAP_PAKO_URL = capFile('pako_inflate.min.js');
                window.CAP_CUSTOM_FETCH = fetchWithin(REQUEST_TIMEOUT);
                // Leaves our address out of the widget's "Cap" link.
                window.CAP_DISABLE_WIDGET_REF = true;
                const script = document.createElement('script');
                script.onload = () => {
                    loadingSince = null;
                    if (customElements.get('cap-widget')) resolve();
                    else reject(new Error('The Cap script did not define its widget'));
                };
                script.onerror = () => {
                    loadingSince = null;
                    reject(new Error('The Cap script did not load'));
                };
                script.src = capFile('cap.min.js');
                loadingSince = Date.now();
                document.head.append(script);
            });
        }
        return widgetLoad;
    }

    // ---- The box on the page -------------------------------------------------

    const EMAIL = 'info@anora-systems.com';
    // Any of these in a form is using it. Not hovering, and not 'pointerdown',
    // which a finger that only scrolls past fires too: Cap may be contacted only
    // on use (privacy policy).
    const USES = ['focusin', 'input', 'click'];
    // The visitor has to do something, so the border turns red.
    const RED_LINES = new Set(['required', 'failed', 'blocked']);
    // Lines that only ask for the box, so without the email link.
    const LINES_WITHOUT_MAIL = new Set(['required', 'running']);
    // A failed check says why under the box before anything is sent.
    const FAILED = new Set(['unavailable', 'blocked']);

    // Which status takes a line away again. What refuse() said is out of date with
    // any change. An answer to a sent form stays while the visitor ticks the box
    // again, until the check is done or has failed. The two lines of a wait
    // explain the countdown on the button, so they stay until clear().
    const onAnyChange = () => true;
    const onResult = (status) => status === 'solved' || FAILED.has(status);
    const never = () => false;
    const ANSWER_ENDS = { failed: onResult, unavailable: onResult, busy: never, unavailableWait: never };

    function make(tag, className, ...children) {
        const node = document.createElement(tag);
        node.className = className;
        node.append(...children);
        return node;
    }

    function reloadLink(words) {
        const link = make('a', 'human-check-link', words);
        link.href = location.href;
        // By hand: a link to the page's own address with a #fragment only scrolls.
        link.addEventListener('click', (event) => {
            event.preventDefault();
            // Without js/keep-fields.js it only reloads.
            if (window.AnoraKeepFields) window.AnoraKeepFields.keep(location.pathname);
            location.reload();
        });
        return link;
    }

    // One box in `host`, from the still copy to its removal.
    function createBox(host, form, lang, onMailLink) {
        const t = texts[lang];
        const stillLabel = make('span', 'human-check-still-label', t.widget['initial-state']);
        const still = make('div', 'human-check-still',
            make('span', 'human-check-still-tick'), stillLabel, make('span', 'human-check-still-credit', 'Cap'));
        still.setAttribute('aria-hidden', 'true');
        const frame = make('div', 'human-check-box', still);
        // Both are always in the page, as screen readers only announce a change in
        // one that was there before. The widget's button is in its shadow root,
        // which no aria-describedby reaches.
        const alertLine = make('p', 'human-check-line human-check-alert');
        alertLine.setAttribute('role', 'alert');
        const noteLine = make('p', 'human-check-line');
        noteLine.setAttribute('role', 'status');

        const state = createState(statusChanged);
        let widget = null;
        let removed = false;
        let ticked = false;   // the visitor clicked the still copy
        let clickedFrom = null;   // what had the focus after that click
        let pressed = null;   // a promise: the visitor's press on it has ended
        let line = null;      // the alert: { key, ends(status), loading }, see sayRefusal()
        let noteKey = null;
        let attempt = 0;      // a solve or a reset ends one, and its late errors
        let slow = false;     // the file is taking longer than SLOW_LOAD
        let slowTimer = null;

        // False when there is no box yet.
        function focusBox(options) {
            const button = widget && part('[part="trigger"]');
            if (button) button.focus(options);
            return Boolean(button);
        }

        function write(node, key) {
            // A focused link would take the focus with it, and the keyboard would
            // start again at the top of the page.
            const focused = node.contains(document.activeElement);
            // Empty, it is out of the flow and takes no space, but can still announce.
            node.classList.toggle('sr-only', !key);
            node.replaceChildren();
            if (key) fill(node, key);
            // form.elements, as the scheduler's button is outside its form.
            if (focused && !focusBox()) Array.from(form.elements).find((field) => field.type === 'submit').focus();
        }

        function fill(node, key) {
            const [before, link, after] = t[key].split(/[[\]]/);
            node.append(before);
            if (link) node.append(reloadLink(link), after);
            if (LINES_WITHOUT_MAIL.has(key)) return;
            const mail = make('a', 'human-check-link', t.mail);
            mail.href = `mailto:${EMAIL}`;
            node.append(' ', mail);
            onMailLink(mail);
        }

        // Written again even with the same text, so it is announced again.
        function say(next) {
            line = next;
            write(alertLine, line && line.key);
            refresh();
        }

        // Why the form may not send, or null.
        const reason = () => (slow ? 'unavailable' : refusal(state.status()));

        // loading: said while the file was on its way, so it is not the last word.
        function sayRefusal() {
            say({ key: reason(), ends: onAnyChange, loading: state.status() === 'loading' });
        }

        // The polite line, which steps back for the alert, and the border.
        function refresh() {
            const status = state.status();
            const key = !line && FAILED.has(status) ? refusal(status) : null;
            if (key !== noteKey) {
                noteKey = key;
                write(noteLine, key);
            }
            host.toggleAttribute('data-invalid', RED_LINES.has(line ? line.key : key));
        }

        function statusChanged(status) {
            // The widget's file did not load, so the still copy stays.
            if (status === 'blocked' && !widget) {
                stillLabel.textContent = t.widget['blocked-label'];
                still.classList.toggle('human-check-still-checking', false);
                still.classList.add('human-check-still-blocked');
            }
            if (status !== 'loading') stopSlowTimer();
            // The box arrives unticked: without a line the visitor would not know
            // why nothing was sent.
            if (line && line.loading && status === 'unsolved') sayRefusal();
            else if (line && line.ends(status)) say(null);
            else refresh();
        }

        function startSlowTimer() {
            const left = loadingSince + SLOW_LOAD - Date.now();
            slow = left <= 0;
            if (slow) return;
            slowTimer = setTimeout(() => {
                slow = true;
                if (ticked || (line && line.loading)) sayRefusal();
            }, left);
        }

        function stopSlowTimer() {
            clearTimeout(slowTimer);
            slow = false;
        }

        // Not an event a script fires: js/keep-fields.js does so as it refills the
        // form after a language switch, before the visitor has used it. Nor a link
        // inside the form, as the call request's to the privacy policy.
        function used(event) {
            if (event.isTrusted && !event.target.closest('a[href]')) start();
        }

        function start() {
            USES.forEach((type) => form.removeEventListener(type, used));
            if (state.status() !== 'idle') return;
            state.start();
            loadWidget().then(() => pressed).then(draw, () => { if (!removed) state.loadFailed(); });
            if (loadingSince !== null) startSlowTimer();
        }

        // The still copy looks like the box, so a click on it is the tick, also
        // while the file is on its way.
        still.addEventListener('click', (event) => {
            if (!event.isTrusted) return;
            ticked = true;
            clickedFrom = document.activeElement;
            start();
            if (slow) sayRefusal();
            else setTimeout(showTicked, QUICK_LOAD);
        });

        // Browsers send no click when the widget takes the copy's place between press
        // and release, so it waits for the release, though not for one that never
        // comes. A mouse's click follows pointerup, hence the turn in between; a tap's
        // comes later, on the widget itself, which it ticks.
        still.addEventListener('pointerdown', (event) => {
            if (event.button !== 0) return;
            pressed = new Promise((resolve) => {
                ['pointerup', 'pointercancel'].forEach((type) => {
                    window.addEventListener(type, () => setTimeout(resolve, 0), { once: true });
                });
                setTimeout(resolve, LONG_PRESS);
            });
        });

        function showTicked() {
            if (widget || state.status() !== 'loading') return;
            stillLabel.textContent = t.widget['verifying-label'];
            still.classList.add('human-check-still-checking');
        }

        // Only now, as the widget contacts Cap as soon as it is in the page.
        function draw() {
            if (removed) return;
            widget = document.createElement('cap-widget');
            const attributes = {
                'api-endpoint': ENDPOINT,
                lang,
                theme: 'light',
                'troubleshooting-url': HELP_URL,
            };
            Object.keys(t.widget).forEach((key) => { attributes[`i18n-${key}`] = t.widget[key]; });
            Object.keys(attributes).forEach((name) => widget.setAttribute(`data-cap-${name}`, attributes[name]));
            Object.keys(on).forEach((type) => widget.addEventListener(type, follow));
            frame.replaceChildren(widget);
            // What a click on the widget's box does, and the focus it would have. Cap
            // did not see that click and notes a check "without interacting", which it
            // refuses only with the site key's option "requireInteraction": leave that
            // one off. Before loaded(), so that nothing asks for the tick again. A
            // failure also arrives as the widget's error event.
            if (ticked) {
                // Not when the visitor went on to something else, and where they
                // scrolled to stays. No ring, which is for the keyboard.
                if (document.activeElement === clickedFrom) focusBox({ focusVisible: false, preventScroll: true });
                widget.solve().catch(() => {});
            }
            state.loaded();
        }

        const part = (selector) => widget.shadowRoot && widget.shadowRoot.querySelector(selector);

        const on = {
            // Asked from the widget's box, which its background workers do not change.
            progress() {
                const box = part('.captcha');
                state.progress(Boolean(box) && box.dataset.state === 'verifying');
            },
            solve(event) {
                attempt += 1;
                state.solve(event.detail.token);
            },
            reset() {
                attempt += 1;
                state.reset();
            },
            error(event) {
                const { code } = event.detail;
                const failed = attempt;
                // The widget may show its help link after this listener ran.
                queueMicrotask(() => {
                    if (failed !== attempt || !widget.isConnected) return;
                    const help = part('[part="troubleshoot"]');
                    state.error(code, Boolean(help) && !help.hidden);
                });
            },
        };

        function follow(event) {
            // Both would bubble out under the names of a form's reset and of a
            // script error.
            if (event.type === 'reset' || event.type === 'error') event.stopPropagation();
            // The widget resets itself as it leaves the page.
            if (widget.isConnected) on[event.type](event);
        }

        host.classList.add('human-check');
        write(alertLine, null);
        write(noteLine, null);
        host.replaceChildren(frame, alertLine, noteLine);
        USES.forEach((type) => form.addEventListener(type, used));

        return {
            token: () => state.token(),
            refuse() {
                start();
                if (!reason()) return false;
                sayRefusal();
                focusBox();
                return true;
            },
            show(key) { say({ key, ends: ANSWER_ENDS[key] }); },
            clear() { say(null); },
            focus: focusBox,
            reset() { if (widget) widget.reset(); },
            remove() {
                removed = true;
                stopSlowTimer();
                USES.forEach((type) => form.removeEventListener(type, used));
                host.replaceChildren();
                host.toggleAttribute('data-invalid', false);
            },
        };
    }

    // Puts the check into `host`, an empty <div data-human-check> in the form. Cap
    // is contacted only once the visitor uses `form`. lang: 'de' or 'en'.
    // onMailLink(link) runs once for every email link a line gets, so that the
    // form can put its message into it. Returns:
    //   token()    the token to send, or null
    //   refuse()   true when the form may not send; says why and focuses the box
    //   show(key)  the line for an answer to the sent form: 'failed', 'busy',
    //              'unavailable' or 'unavailableWait' (the last two: without and
    //              with a countdown on the button), as answerLine() picks it.
    //              False without a box to show it: the form has to say it itself
    //   clear()    takes that line away
    //   focus()    puts the focus on the box. False without one, or before it can
    //              be ticked
    //   reset()    unticks the box: a token works once
    //   remove()   takes the box away, without a new check
    //   renew()    a fresh box, which waits for the form to be used again
    function mount(host, { form, lang, onMailLink }) {
        if (!ENDPOINT) {
            // The page reserves the box's height, which would stay as a gap.
            host.classList.add('hidden');
            const nothing = () => {};
            return { token: () => null, refuse: () => false, show: () => false, clear: nothing, focus: () => false, reset: nothing, remove: nothing, renew: nothing };
        }
        let box = null;
        function remove() {
            if (box) box.remove();
            box = null;
        }
        function renew() {
            remove();
            box = createBox(host, form, lang, onMailLink);
        }
        renew();
        return {
            token: () => (box ? box.token() : null),
            refuse() {
                // Never without a check, also after remove().
                if (!box) renew();
                return box.refuse();
            },
            show(key) {
                if (box) box.show(key);
                return Boolean(box);
            },
            clear() { if (box) box.clear(); },
            focus: () => Boolean(box) && box.focus(),
            reset() { if (box) box.reset(); },
            remove,
            renew,
        };
    }

    const api = { ENDPOINT, createState, refusal, answerLine, fetchWithin, texts, mount };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.AnoraHumanCheck = api;
})(typeof window !== 'undefined' ? window : globalThis);
