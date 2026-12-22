// Sending to the SpecScout backend's contact endpoint, shared by the written
// contact form (js/contact-form.js) and the call scheduler
// (js/call-scheduler.js). It reads no page on its own: the few browser helpers
// (holdButton, keepFocus, announce, keepMailtoCurrent) work only on the
// elements they are given, so _tests/contact-api.test.js can run all of it
// under Node without a browser.
// The contact pages load this file first; it puts its functions on
// window.AnoraContactApi (module.exports under Node).
//
// It also keeps the wait the backend asks for, for both forms (startWait,
// onWait, holdButton below).
//
// The endpoint mails the message to us with the visitor's address as Reply-To.
// Request body (backend: app/models/pydantic/contact_request.py):
//   {
//     "subject": "Message from Jane Doe",   // one line, max 200 chars; mailed with a "[Contact request]" prefix
//     "message": "...",                     // max 5000 chars
//     "sender_email": "jane@example.com",   // becomes the mail's Reply-To
//     "website": "",                        // honeypot, bots fill it in
//     "human_check_token": "..."            // from the solved human check (Cap); left out when there is none
//   }
// 204 on success. Errors come as {"detail": "...", "code": "..."}. Only the
// code tells them apart: one HTTP status stands for different things.
//   400 human_check_failed                  the token was not accepted
//   429 human_check_busy                    too many checks from this network
//   503 human_check_unavailable             the check cannot be done right now
//   429 contact_request_rate_limit_exceeded the per-visitor or the total hourly limit is used up
//   503 contact_request_delivery_failed     the mail server did not take the message
//   403 contact_request_origin_not_allowed  sent from a foreign origin
// The busy, unavailable and limit answers carry a Retry-After header with the
// seconds until the visitor may send again; the backend exposes it to this
// page through CORS (Access-Control-Expose-Headers).
(function (root) {
    'use strict';

    const ENDPOINT = 'https://api.anora-systems.com/api/v1/contact';
    // The backend's limits, in characters as Python counts them (code points,
    // so an emoji counts once). A longer subject is cut, since it only names
    // the request and the message repeats its parts; a longer message is not
    // sent: the forms ask send() and show its 'tooLong' answer instead of
    // knowing the number.
    const SUBJECT_MAX_LENGTH = 200;
    const MESSAGE_MAX_LENGTH = 5000;
    // The backend sends the mail while the request waits.
    const TIMEOUT = 20000;

    // The subject cut to the backend's limit at the last whole symbol that
    // fits: a flag, an emoji with a skin tone or a letter with a separate
    // accent is several code points and must not lose its end. Browsers
    // without Intl.Segmenter cut at code points, which at worst splits such
    // a symbol but never leaves half a code point the backend cannot mail.
    function cutSubject(subject) {
        if (Array.from(subject).length <= SUBJECT_MAX_LENGTH) return subject;
        if (typeof Intl === 'undefined' || typeof Intl.Segmenter !== 'function') {
            return Array.from(subject).slice(0, SUBJECT_MAX_LENGTH).join('');
        }
        let cut = '';
        let length = 0;
        for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(subject)) {
            length += Array.from(segment).length;
            if (length > SUBJECT_MAX_LENGTH) break;
            cut += segment;
        }
        return cut;
    }

    // Seconds from a Retry-After value, or null when it is missing, zero or
    // not a whole number. The backend sends only seconds, never the HTTP-date
    // form, so a date counts as unreadable and the page shows its message
    // without a time.
    function retryAfterSeconds(value) {
        const text = String(value == null ? '' : value).trim();
        if (!/^\d+$/.test(text)) return null;
        const seconds = Number(text);
        return seconds > 0 && Number.isSafeInteger(seconds) ? seconds : null;
    }

    // "m:ss" for the countdown on the send button: 1260 -> "21:00", 59 -> "0:59".
    function clock(seconds) {
        const s = Math.max(0, Math.ceil(seconds));
        return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    }

    // The backend's error codes that the forms answer in their own way, and the
    // status send() gives for each. A Map, so that a code such as "toString"
    // finds nothing.
    const STATUS_BY_CODE = new Map([
        ['human_check_failed', 'checkFailed'],
        ['human_check_busy', 'checkBusy'],
        ['human_check_unavailable', 'checkUnavailable'],
        ['contact_request_rate_limit_exceeded', 'busy'],
    ]);

    // POSTs one message. Resolves to one of:
    //   { status: 'sent' }
    //   { status: 'busy', retryAfter }              the hourly limit is used up
    //   { status: 'checkFailed' }                   the token was not accepted
    //   { status: 'checkBusy', retryAfter }         too many checks
    //   { status: 'checkUnavailable', retryAfter }  the check cannot be done
    //   { status: 'tooLong', over }                 characters past the limit; nothing
    //                                               is sent, since the backend would refuse it
    //   { status: 'failed' }                        everything else, also offline,
    //                                               blocked and timed-out requests
    // retryAfter is in seconds, or null. Never rejects.
    async function send({ subject, message, senderEmail, website, humanCheckToken }) {
        const length = Array.from(message).length;
        if (length > MESSAGE_MAX_LENGTH) return { status: 'tooLong', over: length - MESSAGE_MAX_LENGTH };
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TIMEOUT);
        try {
            const response = await fetch(ENDPOINT, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    subject: cutSubject(subject),
                    message,
                    sender_email: senderEmail,
                    website: website || '',
                    // JSON leaves out an undefined value.
                    human_check_token: humanCheckToken || undefined,
                }),
                signal: controller.signal,
            });
            if (response.ok) return { status: 'sent' };
            // Read within the time limit too. An answer that is not JSON (a
            // proxy's error page) throws and counts as failed.
            const body = await response.json();
            const status = STATUS_BY_CODE.get(body && body.code) || 'failed';
            if (status === 'failed' || status === 'checkFailed') return { status };
            return { status, retryAfter: retryAfterSeconds(response.headers.get('Retry-After')) };
        } catch (error) {
            return { status: 'failed' };
        } finally {
            clearTimeout(timer);
        }
    }

    // Counts down from `seconds`, calling onTick(remainingSeconds) right away
    // and then every second, and onDone() once at zero. Measured against the
    // clock rather than counting ticks, so a tab the browser put to sleep
    // still ends on time. onDone never runs before countdown() has returned,
    // so a caller may keep the returned stop function without a race. Returns
    // a function that stops it without onDone.
    function countdown(seconds, onTick, onDone, now = Date.now) {
        const end = now() + seconds * 1000;
        let timer = null;
        const left = () => Math.ceil((end - now()) / 1000);
        if (left() <= 0) {
            timer = setTimeout(onDone, 0);
            return () => clearTimeout(timer);
        }
        timer = setInterval(() => {
            if (left() > 0) {
                onTick(left());
                return;
            }
            clearInterval(timer);
            onDone();
        }, 1000);
        onTick(left());
        return () => clearInterval(timer);
    }

    // ---- The wait the backend asks for --------------------------------------
    // The hourly limit and the human check apply to the visitor, not to one
    // form, so the wait is kept here once per page: an answer to the contact
    // form also holds the call scheduler's button, and the other way round.
    // Each form subscribes with onWait() and shows its own message and button;
    // the reason ('busy', 'checkBusy' or 'checkUnavailable') picks the message.

    // Each reason is a limit of its own, and the visitor may send only when all
    // are over. So each keeps its end, and the latest one is the wait shown.
    const waitEnds = new Map();    // reason -> end, by the clock
    let waitStop = null;
    let waitLeft = 0;
    let waitEnd = 0;    // of the wait shown
    let waitingFor = null;
    const waitListeners = new Set();

    function waiting() {
        return waitStop !== null;
    }

    // Why the running wait runs, or null without one.
    function waitReason() {
        return waitingFor;
    }

    // A second answer for the same reason brings a new Retry-After for the same
    // limit, which is the more current one, also when it is shorter.
    function startWait(seconds, reason = 'busy') {
        if (!(seconds > 0)) return;
        waitEnds.set(reason, Date.now() + seconds * 1000);
        showLatestWait();
    }

    // Shows the limit that ends last, or the end of the wait when none is left.
    // The listeners hear of it only when the reason or the end shown changes.
    function showLatestWait() {
        const now = Date.now();
        let latest = null;
        waitEnds.forEach((end, reason) => {
            if (end <= now) {
                waitEnds.delete(reason);
                return;
            }
            const lead = latest === null ? 1 : end - waitEnds.get(latest);
            // Of two that end together the one shown stays.
            if (lead > 0 || (lead === 0 && reason === waitingFor)) latest = reason;
        });
        if (latest !== null && latest === waitingFor && waitEnds.get(latest) === waitEnd) return;
        if (waitStop) waitStop();
        waitStop = null;
        waitingFor = latest;
        if (latest === null) {
            waitLeft = 0;
            waitListeners.forEach((listener) => listener.done());
            return;
        }
        waitEnd = waitEnds.get(latest);
        waitListeners.forEach((listener) => listener.start(latest));
        waitStop = countdown((waitEnd - now) / 1000, (left) => {
            waitLeft = left;
            waitListeners.forEach((listener) => listener.tick(left));
        }, () => {
            // By name, so that a clock set back just now cannot keep it.
            waitEnds.delete(latest);
            showLatestWait();
        });
    }

    // listener: { start(reason), tick(secondsLeft), done() }. A listener added
    // during a wait joins it right away. Returns a function that removes it.
    function onWait(listener) {
        waitListeners.add(listener);
        if (waiting()) {
            listener.start(waitingFor);
            listener.tick(waitLeft);
        }
        return () => waitListeners.delete(listener);
    }

    // Holds a send button during the wait: it shows the time left (m:ss) and
    // is marked unavailable with aria-disabled rather than disabled, so it
    // keeps full contrast and stays reachable for screen readers, which read
    // out the time; the form's submit handler ignores it while waiting().
    // label(time) builds the button text around the time; idle() gives the
    // button's markup for when no wait runs, from the form's own state (its
    // "sending" label while a request it sent is still open).
    // Returns { stop, refresh }: refresh() puts the time back after the form
    // wrote the button itself (its "sending" label), as the wait takes
    // precedence.
    function holdButton(button, label, idle) {
        // One span for the label: the buttons are flex rows with a gap, which
        // would otherwise also open between the words and the time.
        const render = (left) => {
            button.innerHTML = `<i class="fa-solid fa-clock" aria-hidden="true"></i><span>${label(`<span class="tabular-nums">${clock(left)}</span>`)}</span>`;
        };
        const stop = onWait({
            start() { button.setAttribute('aria-disabled', 'true'); },
            tick: render,
            done() {
                button.removeAttribute('aria-disabled');
                button.innerHTML = idle();
            },
        });
        return { stop, refresh() { if (waiting()) render(waitLeft); } };
    }

    // For the focus of a send button that is disabled while sending, which takes
    // the focus from it. Call it before that; the function it returns runs
    // place() after the answer, but only if the button had the focus and the
    // visitor has not gone elsewhere since.
    function keepFocus(button) {
        const page = button.ownerDocument;
        const had = page.activeElement === button;
        return (place) => {
            const now = page.activeElement;
            // Still the button when the answer came before the browser took it away.
            if (had && (!now || now === page.body || now === button)) place();
        };
    }

    // "1 character", "12 characters" or "12 Zeichen": how far a message is over
    // the limit, for the 'tooLong' texts of both forms. lang: 'de' or 'en'.
    function characters(n, lang) {
        if (lang === 'de') return `${n} Zeichen`;
        return n === 1 ? '1 character' : `${n} characters`;
    }

    // Keeps a "send by email" link's mailto in step with the form: build()
    // returns the href from what the form holds now. Rebuilt on every way to
    // reach the link (hover for the status bar, focus, press including the
    // middle button, right-click for "copy address", click), so edits after
    // the error are always in it. A click follows the link after its
    // handlers, so it opens the href set here.
    function keepMailtoCurrent(link, build) {
        const refresh = () => { link.href = build(); };
        ['pointerenter', 'focus', 'pointerdown', 'contextmenu', 'click'].forEach((type) => {
            link.addEventListener(type, refresh);
        });
    }

    // Has a polite live region read out `text`. Emptied first and filled a
    // moment later, so the same text is read again when it repeats.
    function announce(node, text) {
        node.textContent = '';
        setTimeout(() => { node.textContent = text; }, 50);
    }

    const api = { ENDPOINT, SUBJECT_MAX_LENGTH, MESSAGE_MAX_LENGTH, retryAfterSeconds, clock, characters, send, countdown, waiting, waitReason, startWait, onWait, holdButton, keepFocus, announce, keepMailtoCurrent };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.AnoraContactApi = api;
})(typeof window !== 'undefined' ? window : globalThis);
