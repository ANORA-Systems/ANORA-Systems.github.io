// The time calculator in the benchmark page's hero (benchmark.html, en/benchmark.html):
// the visitor picks a number of products, the card shows the research time with
// SpecScout and by hand. The figures come from the page (data-* attributes written by
// the build from _build/benchmark.json); _tests/time-calculator.test.js runs the
// arithmetic under Node (module.exports there, window.AnoraTimeCalculator in a browser).
// Without JavaScript the card shows the values for 100 products, written by the build
// with the same rules (calc_duration in _build/build.py): change both together.
(function (root) {
    'use strict';

    const MAX_COUNT = 100000;
    const HOURS_PER_DAY = 8;
    const TEXT = {
        de: { locale: 'de-DE', days: (x) => '≈ ' + x + (x === '1' ? ' Arbeitstag' : ' Arbeitstage') },
        en: { locale: 'en-US', days: (x) => '≈ ' + x + (x === '1' ? ' working day' : ' working days') },
    };

    // SpecScout runs `parallel` products at a time, so n products take whole rounds:
    // one, two or three products take as long as one.
    function specscoutSeconds(count, secondsPerProduct, parallel) {
        return Math.ceil(count / parallel) * secondsPerProduct;
    }

    // By hand, one product after the other.
    function manualSeconds(count, minutesPerProduct) {
        return count * minutesPerProduct * 60;
    }

    function number(value, digits, lang) {
        return new Intl.NumberFormat(TEXT[lang].locale, { minimumFractionDigits: 0, maximumFractionDigits: digits }).format(value);
    }

    function round(value, digits) {
        const factor = 10 ** digits;
        return Math.round(value * factor) / factor;
    }

    // "18,5 s", "~23 min", "~3,8 h", "~38 h", "~1.918 h"
    function duration(seconds, lang) {
        if (seconds < 90) return number(round(seconds, 1), 1, lang) + ' s';
        if (seconds < 3600) return '~' + number(Math.round(seconds / 60), 0, lang) + ' min';
        const hours = seconds / 3600;
        return '~' + (hours < 10 ? number(round(hours, 1), 1, lang) : number(Math.round(hours), 0, lang)) + ' h';
    }

    // "≈ 4,8 Arbeitstage" from a full working day on, else "" (the line is hidden).
    function workingDays(seconds, lang) {
        const days = seconds / 3600 / HOURS_PER_DAY;
        if (days < 1) return '';
        return TEXT[lang].days(days < 10 ? number(round(days, 1), 1, lang) : number(Math.round(days), 0, lang));
    }

    // The typed count as a whole number from 1 to MAX_COUNT, or null while the field
    // holds nothing usable (empty, 0, a minus sign): the card then keeps its last result.
    function parseCount(text) {
        const value = Math.floor(Number(String(text).trim()));
        if (!Number.isFinite(value) || value < 1) return null;
        return Math.min(value, MAX_COUNT);
    }

    // The SpecScout bar's width in percent of the manual bar (always full), to true scale:
    // the bars do not change with the count except below a full round of `parallel`.
    function barPercent(count, figures) {
        return specscoutSeconds(count, figures.seconds, figures.parallel) / manualSeconds(count, figures.manualMinutes) * 100;
    }

    function results(count, figures, lang) {
        const specscout = specscoutSeconds(count, figures.seconds, figures.parallel);
        const manual = manualSeconds(count, figures.manualMinutes);
        return { specscout: duration(specscout, lang), manual: duration(manual, lang), days: workingDays(manual, lang) };
    }

    function setUp(card) {
        const lang = (document.documentElement.lang || 'de').slice(0, 2) === 'en' ? 'en' : 'de';
        const figures = {
            seconds: Number(card.dataset.seconds),
            parallel: Number(card.dataset.parallel),
            manualMinutes: Number(card.dataset.manualMinutes),
        };
        const input = card.querySelector('[data-count]');
        const presets = Array.from(card.querySelectorAll('[data-preset]'));
        const out = (name) => card.querySelector('[data-out="' + name + '"]');

        let current = 1;

        function show(count) {
            current = count;
            const shown = results(count, figures, lang);
            out('specscout').textContent = shown.specscout;
            out('manual').textContent = shown.manual;
            out('days').textContent = shown.days;
            out('days').hidden = !shown.days;
            out('bar').style.width = 'max(4px, ' + barPercent(count, figures).toFixed(3) + '%)';
            for (const button of presets) button.setAttribute('aria-pressed', String(Number(button.dataset.preset) === count));
        }

        input.addEventListener('input', () => {
            const count = parseCount(input.value);
            if (count !== null) show(count);
        });
        // Leaving the field empty, at 0 or above the maximum writes back the count shown.
        input.addEventListener('change', () => {
            if (input.value !== String(current)) input.value = String(current);
        });
        for (const button of presets) {
            button.addEventListener('click', () => {
                input.value = button.dataset.preset;
                show(Number(button.dataset.preset));
            });
        }
        show(parseCount(input.value) || 1);
    }

    const api = { MAX_COUNT, specscoutSeconds, manualSeconds, duration, workingDays, parseCount, barPercent, results };
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    } else {
        root.AnoraTimeCalculator = api;
        for (const card of document.querySelectorAll('[data-time-calculator]')) setUp(card);
    }
})(typeof window !== 'undefined' ? window : globalThis);
