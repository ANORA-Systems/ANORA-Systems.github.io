// The human check (Cap) in front of both contact forms, the written contact form
// (js/contact-form.js) and the call scheduler (js/call-scheduler.js): when a
// form may send, and what each error of Cap's widget means. It reads no page, so
// _tests/human-check.test.js can run all of it under Node without a browser.
// It puts its functions on window.AnoraHumanCheck (module.exports under Node).
//
// The rules of the widget's errors come from the SpecScout dashboard's
// src/lib/auth/human-check-widget.svelte.ts at c27db64c2, checked against
// widget 0.1.67. The reasons are written out there.
(function (root) {
    'use strict';

    // The widget's endpoint, <Cap server>/<site key>/.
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

    const api = { ENDPOINT, createState, refusal, fetchWithin };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.AnoraHumanCheck = api;
})(typeof window !== 'undefined' ? window : globalThis);
