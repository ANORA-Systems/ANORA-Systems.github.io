// Keeps what a visitor typed when they switch the language (DE/EN), and when they
// reload the page because the human check asks for it (js/human-check.js). Both
// load a page afresh, so a half-filled form would otherwise come up empty.
// Loaded on every page, after the page's own scripts, so the forms they build
// are there.
//
// A plain click on a language link (a[hreflang]), or the check's reload link
// through window.AnoraKeepFields.keep(), writes the filled fields and the scroll
// position into window.name, which a tab keeps across a navigation to the same
// site; the next page reads it, empties it at once and fills its fields of the
// same id. With them go the times chosen in the call scheduler, its step and
// whether it was open; js/call-scheduler.js drops the times no longer offered. A
// reload by the browser's own button keeps nothing.
//
// Nothing is written to a cookie or the browser's storage and nothing goes to a
// server: window.name lives in the tab's memory only, and browsers clear it on a
// navigation to another site. Fields are matched by id, or by name (plus value
// for tick boxes) where they have none; both languages' pages share them, and
// values of selects and boxes are language-neutral codes.
//
// Not kept: fields with neither id nor name, passwords and files, the honeypot
// (inside aria-hidden), and the fields of a form already sent, which its script
// marks with data-sent. Fields that are just not shown are kept: the details in
// the call scheduler while it is closed or on its first step. So is a field the
// page switched off: what was typed into it comes back when it is switched on
// again (the Enterprise account address under "no account yet").
//
// Another site can open a page of ours with any window.name, so what arrives is
// checked: a value of the wrong type counts as not given.
//
// Under Node (_tests/keep-fields.test.js) it exports its functions instead of
// wiring the page; they take the document or window to work on and tell fields
// apart by tag name, so the test can hand them plain objects.
(function () {
    'use strict';

    const PREFIX = 'anora-keep-fields:';
    const SKIPPED_TYPES = new Set(['hidden', 'password', 'file', 'submit', 'button', 'reset', 'image']);

    const isBox = (field) => field.type === 'checkbox' || field.type === 'radio';

    // The key a field is found by on the other page.
    function keyOf(field) {
        if (field.id) return `#${field.id}`;
        if (!field.name) return '';
        return isBox(field) ? `${field.name}=${field.value}` : field.name;
    }

    const FIELD_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

    function findField(doc, key) {
        if (key.startsWith('#')) {
            const node = doc.getElementById(key.slice(1));
            return node && FIELD_TAGS.has(node.tagName) ? node : null;
        }
        return Array.from(doc.querySelectorAll('input, textarea, select'))
            .find((node) => !node.id && keyOf(node) === key) || null;
    }

    function keepable(field) {
        return keyOf(field)
            && !SKIPPED_TYPES.has(field.type)
            && !field.closest('[aria-hidden="true"], [data-sent]');
    }

    // Whether the visitor changed the field from how the page loaded it.
    function changed(field) {
        if (isBox(field)) return field.checked !== field.defaultChecked;
        if (field.tagName === 'SELECT') {
            if (field.multiple) return Array.from(field.options).some((option) => option.selected !== option.defaultSelected);
            return field.selectedIndex !== startIndex(field);
        }
        return field.value !== field.defaultValue;
    }

    // The option a single select loads on (and a form reset returns to): the
    // last one marked selected, else none in a list box, else the first that
    // is not disabled, itself or by its group. "Please choose" carries no mark,
    // so comparing the marks alone would count every untouched dropdown as
    // changed.
    function startIndex(select) {
        const options = Array.from(select.options);
        const marked = options.map((option) => option.defaultSelected).lastIndexOf(true);
        if (marked >= 0) return marked;
        if (select.size > 1) return -1;
        return options.findIndex((option) => !option.matches(':disabled'));
    }

    // The page's changed fields, by key: what the other page should get.
    function collect(doc) {
        const fields = {};
        doc.querySelectorAll('input, textarea, select').forEach((field) => {
            if (!keepable(field) || !changed(field)) return;
            fields[keyOf(field)] = isBox(field) ? field.checked : field.value;
        });
        return fields;
    }

    function restore(doc, fields) {
        Object.keys(fields).forEach((key) => {
            const field = findField(doc, key);
            if (!field) return;
            const value = fields[key];
            if (typeof value !== (isBox(field) ? 'boolean' : 'string')) return;
            if (isBox(field)) field.checked = value;
            else field.value = value;
            // The page's scripts react as if the visitor had typed or ticked it
            // (e.g. "no account yet" switches the account field off).
            field.dispatchEvent(new Event('input', { bubbles: true }));
            field.dispatchEvent(new Event('change', { bubbles: true }));
        });
    }

    // Leaving: what the page at the path `to` should get. Nothing when the
    // visitor has entered nothing.
    function keep(win, to) {
        const fields = collect(win.document);
        const call = win.AnoraCallScheduler ? win.AnoraCallScheduler.state() : null;
        if (!Object.keys(fields).length && !call) return;
        win.name = PREFIX + JSON.stringify({ to, scroll: win.scrollY, fields, call });
    }

    // Arriving: take what the previous page left, if it was meant for this page.
    function take(win) {
        if (!win.name.startsWith(PREFIX)) return;
        let kept = null;
        try {
            kept = JSON.parse(win.name.slice(PREFIX.length));
        } catch (error) {
            kept = null;
        }
        win.name = '';
        if (!kept || kept.to !== win.location.pathname || !kept.fields) return;
        restore(win.document, kept.fields);
        if (kept.call && win.AnoraCallScheduler) win.AnoraCallScheduler.restore(kept.call);
        if (typeof kept.scroll === 'number' && kept.scroll > 0) win.requestAnimationFrame(() => win.scrollTo(0, kept.scroll));
    }

    if (typeof module === 'object' && module.exports) {
        module.exports = { keyOf, keepable, changed, startIndex, collect, restore, keep, take };
        return;
    }

    take(window);
    window.AnoraKeepFields = { keep: (to) => keep(window, to) };

    // Leaving through the language switch. Only a plain click: a link opened in a
    // new tab or window does not take this tab's name along.
    document.addEventListener('click', (event) => {
        const link = event.target.closest && event.target.closest('a[hreflang]');
        if (!link || event.defaultPrevented || event.button !== 0) return;
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        if (link.origin !== location.origin) return;
        keep(window, link.pathname);
    });
})();
