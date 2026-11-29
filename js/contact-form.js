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
// shorten it. When the hourly limit is used up and the backend says how long
// to wait, the send button stays off and counts down (m:ss) until the visitor
// may send again.
(function () {
    'use strict';

    const EMAIL = 'info@anora-systems.com';
    if (!window.AnoraContactApi) return;
    const { send, characters, waiting, startWait, onWait, holdButton, announce, keepMailtoCurrent } = window.AnoraContactApi;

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

    // Hide the form and show the matching confirmation.
    function finish(how, data) {
        unwatch.forEach((stop) => stop());
        const panel = el.done[how];
        const emailNode = panel.querySelector('[data-done-email]');
        if (emailNode) emailNode.textContent = data.email;
        form.classList.add('hidden');
        panel.classList.remove('hidden');
        const heading = panel.querySelector('[data-heading]');
        if (heading) heading.focus();
    }

    function buttonLabel() {
        return sending ? `<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> ${t.sending}` : submitLabel;
    }

    // During the wait after a 429 (from this form or the call scheduler) the
    // button counts down and the wait message shows; at zero both go and
    // screen readers, which heard the role="alert" message, hear that the
    // wait is over. finish() stops both, as the form is gone by then.
    const hold = holdButton(el.submit, t.waiting, buttonLabel);
    const unwatch = [hold.stop, onWait({
        start() { showError('wait'); },
        tick() {},
        done() {
            el.error.classList.add('hidden');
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
        const data = formData();
        el.error.classList.add('hidden');
        setSending(true);
        const result = await send({
            subject: subject(data),
            message: bodyLines(data).join('\n'),
            senderEmail: data.email,
            website: data.website,
        });
        setSending(false);
        if (result.status === 'sent') {
            finish('sent', data);
            return;
        }
        // A wait, new or started by the call scheduler while this request ran,
        // keeps its message rather than the one for this request.
        if (result.status === 'busy' && result.retryAfter) startWait(result.retryAfter);
        else if (!waiting()) showError(result.status, result.over);
    }

    form.addEventListener('submit', submit);

    // The link opens the email program with the message as it reads now;
    // then the matching confirmation.
    keepMailtoCurrent(el.errorMail, () => mailto(formData()));
    el.errorMail.addEventListener('click', () => {
        const data = formData();
        setTimeout(() => finish('mail', data), 0);
    });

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
