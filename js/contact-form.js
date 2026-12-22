// Written contact form on the contact pages (data-contact-form) and the
// Enterprise request on the Enterprise pages (data-contact-form="enterprise").
// The form sends through js/contact-api.js, which the page loads first and
// which describes the endpoint and its answers. Texts the script generates
// (subject, trailer labels, button labels) are picked from <html lang>; the
// visitor-facing blocks (error, confirmations) are markup on the page.
//
// The two forms differ only in the subject and in how the mail reads. The
// Enterprise request also checks two rules the browser cannot check on its
// own: at least one way of using SpecScout is ticked, and the SpecScout
// account's address is given unless "no account yet" is ticked.
//
// On any failure the form shows an error with a link that opens the visitor's
// email program with the same message instead. A mail longer than the
// backend takes is not sent; the error says by how many characters to
// shorten it. When the hourly limit is used up, or the human check is busy or
// unavailable, and the backend says how long to wait, the send button stays off
// and counts down (m:ss) until the visitor may send again.
//
// Nothing is sent before the visitor has solved the human check
// (js/human-check.js, which the page loads before this file): its box sits in
// the form's [data-human-check] and says in a line of its own what is missing
// or went wrong with the check. The error above is for everything else.
//
// If one of the two scripts did not load (a blocker), nothing can be sent: the
// form then shows the error with its email link. If this file did not load, the
// form does nothing: its method="dialog" keeps the browser from putting
// everything typed into the page's address.
(function () {
    'use strict';

    const EMAIL = 'info@anora-systems.com';
    const canSend = Boolean(window.AnoraContactApi && window.AnoraHumanCheck);
    // Without one of them these stand in for what the form still uses then. No
    // box even if only js/contact-api.js is missing: it would be solved in vain.
    // js/call-scheduler.js has the same, as no shared file is sure to load.
    const { answerLine, mount } = canSend ? window.AnoraHumanCheck : {
        mount(host) {
            // The page reserves the box's height, which would stay as a gap.
            host.classList.add('hidden');
            return { clear() {}, remove() {} };
        },
    };
    const { send, characters, waiting, startWait, onWait, holdButton, keepFocus, announce, keepMailtoCurrent } = window.AnoraContactApi || {
        waiting: () => false,
        onWait: () => () => {},
        holdButton: () => ({ stop() {}, refresh() {} }),
        // Any mouse button, then the keyboard.
        keepMailtoCurrent(link, build) {
            ['pointerdown', 'click'].forEach((type) => link.addEventListener(type, () => { link.href = build(); }));
        },
    };

    const TEXT = {
        de: {
            subject: (name) => `Nachricht von ${name}`,
            mailSubject: 'Anfrage über anora-systems.com',
            name: 'Name',
            email: 'E-Mail',
            labels: { company: 'Unternehmen', shop: 'Shopsystem', catalog: 'Katalogumfang' },
            invalidEmail: 'Ungültige E-Mail-Adresse',
            sending: 'Wird gesendet …',
            waiting: (time) => `Erneut senden in ${time}`,
            ready: 'Sie können Ihre Nachricht jetzt wieder senden.',
            enterprise: {
                subject: (name, company) => `Enterprise-Anfrage von ${name} (${company})`,
                mailSubject: 'Enterprise-Anfrage über anora-systems.com',
                labels: { company: 'Unternehmen', volume: 'Suchen pro Monat', use: 'Nutzung', account: 'SpecScout-Konto', categories: 'Produktkategorien', cadence: 'Einmalig oder laufend' },
                noAccount: 'noch keins',
                useMissing: 'Bitte kreuzen Sie mindestens eine Art der Nutzung an.',
                accountMissing: 'Bitte geben Sie die E-Mail-Adresse Ihres SpecScout-Kontos an oder kreuzen Sie an, dass Sie noch keins haben.',
                ready: 'Sie können Ihre Anfrage jetzt wieder senden.',
            },
        },
        en: {
            subject: (name) => `Message from ${name}`,
            mailSubject: 'Inquiry via anora-systems.com',
            name: 'Name',
            email: 'Email',
            labels: { company: 'Company', shop: 'Shop system', catalog: 'Catalog size' },
            invalidEmail: 'Invalid email',
            sending: 'Sending …',
            waiting: (time) => `Send again in ${time}`,
            ready: 'You can send your message again now.',
            enterprise: {
                subject: (name, company) => `Enterprise request from ${name} (${company})`,
                mailSubject: 'Enterprise request via anora-systems.com',
                labels: { company: 'Company', volume: 'Searches per month', use: 'Use', account: 'SpecScout account', categories: 'Product categories', cadence: 'One-off or ongoing' },
                noAccount: 'none yet',
                useMissing: 'Please tick at least one way you want to use SpecScout.',
                accountMissing: 'Please enter the email address of your SpecScout account, or tick that you do not have one yet.',
                ready: 'You can send your request again now.',
            },
        },
    };

    const form = document.querySelector('[data-contact-form]');
    if (!form) return;

    const lang = document.documentElement.lang.toLowerCase().startsWith('de') ? 'de' : 'en';
    const t = TEXT[lang];
    const enterprise = form.dataset.contactForm === 'enterprise';
    const el = {
        submit: form.querySelector('[data-submit]'),
        error: form.querySelector('[data-error]'),
        errorTexts: form.querySelectorAll('[data-error-text]'),
        errorMail: form.querySelector('[data-action="mail"]'),
        email: form.querySelector('[name="email"]'),
        live: form.querySelector('[data-live]'),
        done: {
            sent: document.querySelector('[data-done="sent"]'),
            mail: document.querySelector('[data-done="mail"]'),
        },
    };
    const submitLabel = el.submit.innerHTML;
    let sending = false;
    // Raised when the form is finished, so that submit() can tell that its
    // answer comes too late: the email link works while a request is open.
    let request = 0;

    function formData() {
        const data = {};
        new FormData(form).forEach((value, key) => { data[key] = String(value).trim(); });
        return data;
    }

    // The message, then the visitor's details, as the mail should read.
    function messageLines(data) {
        const lines = [data.message, '', '--', `${t.name}: ${data.name}`, `${t.email}: ${data.email}`];
        Object.keys(t.labels).forEach((key) => {
            if (data[key]) lines.push(`${t.labels[key]}: ${data[key]}`);
        });
        return lines;
    }

    // What the visitor picked, as they read it: the text of the chosen option
    // or the labels of the ticked boxes, not the values behind them.
    function choiceText(name) {
        const field = form.elements[name];
        if (!field) return '';
        if (field instanceof HTMLSelectElement) return field.value ? field.selectedOptions[0].textContent.trim() : '';
        const boxes = field instanceof RadioNodeList ? Array.from(field) : [field];
        return boxes.filter((box) => box.checked).map((box) => box.labels[0].textContent.trim()).join(', ');
    }

    // The Enterprise request: what they need first, then their message and details.
    function enterpriseLines(data) {
        const e = t.enterprise;
        const lines = [
            `${e.labels.company}: ${data.company}`,
            `${e.labels.volume}: ${choiceText('volume')}`,
            `${e.labels.cadence}: ${choiceText('cadence')}`,
            `${e.labels.use}: ${choiceText('use')}`,
            // The address field is switched off (and so not sent) while "no account yet" is ticked.
            `${e.labels.account}: ${data.no_account ? e.noAccount : data.account}`,
        ];
        // One category per line in the form; listed as such in the mail.
        const categories = data.categories.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        if (categories.length) lines.push(`${e.labels.categories}:`, ...categories.map((category) => `- ${category}`));
        if (data.message) lines.push('', data.message);
        lines.push('', '--', `${t.name}: ${data.name}`, `${t.email}: ${data.email}`);
        return lines;
    }

    const bodyLines = enterprise ? enterpriseLines : messageLines;
    const subject = (data) => (enterprise ? t.enterprise.subject(data.name, data.company) : t.subject(data.name));
    const mailSubject = enterprise ? t.enterprise.mailSubject : t.mailSubject;

    function mailto(data) {
        return `mailto:${EMAIL}?subject=${encodeURIComponent(mailSubject)}&body=${encodeURIComponent(bodyLines(data).join('\r\n'))}`;
    }

    // kind: 'failed', 'busy' (limit used up, no time known), 'wait' (limit
    // used up, the button counts down) or 'tooLong' (the mail would be longer
    // than the backend takes by `over` characters, shown in its [data-over]).
    // Every form page carries a text for each kind (_tests/test_build.py).
    // Only the Enterprise form can reach 'tooLong' today: the contact form's
    // field limits keep its mail below the backend's. Kept for both, so a
    // longer field or a lower backend limit still gets a clear message.
    function showError(kind, over) {
        if (kind === 'tooLong') form.querySelector('[data-error-text="tooLong"] [data-over]').textContent = characters(over, lang);
        el.errorTexts.forEach((node) => {
            node.classList.toggle('hidden', node.dataset.errorText !== kind);
        });
        el.error.classList.remove('hidden');
    }

    // Hidden, a focused email link would take the focus with it.
    function hideError() {
        const focused = el.error.contains(document.activeElement);
        el.error.classList.add('hidden');
        if (focused) el.submit.focus();
    }

    // What explains the countdown on the button: the error box for the hourly
    // limit, the check's own line for a wait the check asked for. Without a box
    // for that line, the error box too.
    function showWait(reason) {
        const line = answerLine(reason, true);
        if (line && check.show(line)) {
            hideError();
            return;
        }
        check.clear();
        showError('wait');
    }

    // Hide the form and show the matching confirmation. The check goes with the
    // form, so that no new one starts behind it. data-sent tells
    // js/keep-fields.js to leave the fields behind.
    function finish(how, data) {
        request += 1;
        setSending(false);
        unwatch.forEach((stop) => stop());
        check.remove();
        const panel = el.done[how];
        const emailNode = panel.querySelector('[data-done-email]');
        if (emailNode) emailNode.textContent = data.email;
        form.dataset.sent = '';
        form.classList.add('hidden');
        panel.classList.remove('hidden');
        const heading = panel.querySelector('[data-heading]');
        if (heading) heading.focus();
    }

    function buttonLabel() {
        return sending ? `<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> ${t.sending}` : submitLabel;
    }

    // An email link opens the email program with the message as it reads now;
    // then the matching confirmation shows.
    function wireMailLink(link) {
        keepMailtoCurrent(link, () => mailto(formData()));
        link.addEventListener('click', () => {
            const data = formData();
            const current = request;
            // Not when the answer to an open request finished the form just before.
            setTimeout(() => { if (current === request) finish('mail', data); }, 0);
        });
    }

    const check = mount(form.querySelector('[data-human-check]'), { form, lang, onMailLink: wireMailLink });

    // During the wait the backend asked for (this form or the call scheduler)
    // the button counts down and the wait message shows; at zero both go and
    // screen readers, which heard the role="alert" message, hear that the
    // wait is over. finish() stops both, as the form is gone by then.
    // holdButton comes first, so at zero the button is free again when
    // check.clear() may have to move the focus to it.
    const hold = holdButton(el.submit, t.waiting, buttonLabel);
    const unwatch = [hold.stop, onWait({
        start: showWait,
        tick() {},
        done() {
            hideError();
            check.clear();
            // While a request of this form is still open, its result speaks next.
            if (!sending) announce(el.live, enterprise ? t.enterprise.ready : t.ready);
        },
    })];

    function setSending(on) {
        sending = on;
        el.submit.disabled = on;
        el.submit.innerHTML = buttonLabel();
        hold.refresh();
    }

    async function submit(event) {
        event.preventDefault();
        if (sending || waiting()) return;
        // The form is novalidate so the browser does not add its own hover
        // tooltips to invalid fields; this shows the usual warning instead.
        if (!form.reportValidity()) return;
        el.error.classList.add('hidden');
        if (!canSend) {
            showError('failed');
            return;
        }
        if (check.refuse()) return;
        const data = formData();
        const current = request;
        const refocus = keepFocus(el.submit);
        setSending(true);
        const result = await send({
            subject: subject(data),
            message: bodyLines(data).join('\n'),
            senderEmail: data.email,
            website: data.website,
            humanCheckToken: check.token(),
        });
        if (current !== request) {
            // Too late for this form, but a wait applies to the visitor.
            if (result.retryAfter) startWait(result.retryAfter, result.status);
            return;
        }
        setSending(false);
        if (result.status === 'sent') {
            finish('sent', data);
            return;
        }
        // A token works once, and also a request that timed out may have used it.
        // Only a message that was too long never left the page.
        if (result.status !== 'tooLong') check.reset();
        // A wait, new or started by the call scheduler while this request ran,
        // keeps its message rather than the one for this request.
        if (result.retryAfter) startWait(result.retryAfter, result.status);
        else if (!waiting()) showResult(result);
        refocus(() => focusNext(result.status));
    }

    // Where the focus goes after an answer: to the box, which has to be ticked
    // again. A message that was too long keeps its check. Without a box, to what
    // can be used now: the button, or the error's email link while it counts down.
    function focusNext(status) {
        if (status === 'tooLong') el.submit.focus();
        else if (!check.focus()) (waiting() ? el.errorMail : el.submit).focus();
    }

    // An answer without a countdown: the check's own line, or the error box.
    function showResult({ status, over }) {
        const line = answerLine(status, false);
        if (line && check.show(line)) return;
        showError(line ? 'failed' : status, over);
    }

    form.addEventListener('submit', submit);

    wireMailLink(el.errorMail);

    // A short message instead of the browser's detailed one ("Please include an '@' ...").
    // Rechecked on every keystroke, because the browser keeps an open warning
    // up to date while the visitor types.
    const checkEmail = () => el.email.setCustomValidity(el.email.validity.typeMismatch ? t.invalidEmail : '');
    el.email.addEventListener('invalid', checkEmail);
    el.email.addEventListener('input', checkEmail);

    if (!enterprise) return;

    // At least one way of use: the message sits on the first box, where the
    // browser shows it.
    const uses = Array.from(form.querySelectorAll('[name="use"]'));
    // "Not sure yet" (data-exclusive) and the actual ways of use exclude each
    // other: ticking one side unticks the other.
    uses.forEach((box) => box.addEventListener('change', () => {
        if (!box.checked) return;
        uses.forEach((other) => {
            if (('exclusive' in other.dataset) !== ('exclusive' in box.dataset)) other.checked = false;
        });
    }));
    const checkUse = () => uses[0].setCustomValidity(uses.some((box) => box.checked) ? '' : t.enterprise.useMissing);
    uses.forEach((box) => box.addEventListener('change', checkUse));
    checkUse();

    // The account's address, unless "no account yet" is ticked. Ticking it
    // switches the field off: a disabled field is neither checked nor sent,
    // and what was typed comes back when the box is unticked.
    const account = form.elements.account;
    const noAccount = form.elements.no_account;
    const checkAccount = () => {
        account.disabled = noAccount.checked;
        const { valueMissing, typeMismatch } = account.validity;
        account.setCustomValidity(valueMissing ? t.enterprise.accountMissing : typeMismatch ? t.invalidEmail : '');
    };
    noAccount.addEventListener('change', checkAccount);
    account.addEventListener('input', checkAccount);
    checkAccount();
})();
