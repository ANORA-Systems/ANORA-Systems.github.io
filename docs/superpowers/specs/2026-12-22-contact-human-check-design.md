# Human check on the website's forms: design

Status: approved by Erik on 2026-12-22. Tracking issue: ANORA-Systems/SpecScout_API#357.

## Why

On 2026-12-22 the contact form received its first spam message; the hidden trap field was
left empty, so it did not help. The visitor now ticks "I am a person", and our own Cap server
checks the browser before a message can be sent.

Goal: a simple bot can no longer send through any of our forms, and a person is held up by
one click. It would be a failure if a real customer could not reach us, so the email link
stays available whenever the check does not work.

Not part of this: other bot protection, changes to the API or to the Cap server.

## Decided

| Decision | By |
|---|---|
| The website has its own Cap site key, allowing only `https://anora-systems.com` | Erik |
| The look is copied from the dashboard's sign-up form (its `dev` at `c27db64c2`) | Erik |
| All three forms get the check: contact form, Enterprise request, call request | Erik |
| No send without a solved check | API brief, as on the sign-up forms |

All three forms post to the same API route, and the API has one switch for that route. A form
left out would stop working when the switch goes on.

## Approaches

1. **Visible box, loaded when a visitor starts using a form (chosen).** Someone who only reads
   the page never contacts Cap and does not download the check. Cost: a visitor who taps the
   box before anything else waits for it to load; the tap already counts as the tick.
2. **Visible box, loaded with the page.** Simpler, but every visitor to `/contact` and
   `/enterprise` contacts our Cap server, because the box does so as soon as it appears.
3. **Invisible check.** No click, but Cap's "require a click" protection would have to be off.

## Look

As on the dashboard, with the website's own input colours:

- Directly above the error message and the send button, as wide as the form, 56 px high.
- White, `gray-300` border, `rounded-md`, Inter 14 px medium. Checkbox 22 px. Spinner and tick
  in `anoraTeal`, focus ring as on the inputs. No dark mode.
- Until the real box is there, a still copy of it is part of the page, so nothing jumps.
- Messages about the check are one line under the box. The border turns red only when the
  visitor has to do something, not for a wait.

      [ ] Ich bin ein Mensch                                    Cap
      Setzen Sie zuerst das Häkchen oben.

      [ Nachricht senden ]

German uses "Sie": the web UI's texts where they fit, the rest adapted from the dashboard.
"Too many sign-ups" becomes "too many checks". No em dashes.

## Behaviour

Pressing send first checks the fields as today, then the box. The button stays enabled and the
line under the box says what is missing.

| Situation | What the visitor sees |
|---|---|
| Box clicked before anything else | One click ticks it, although Cap is only contacted then. Cap notes these checks as "without interacting", so the site key's option `requireInteraction` stays off |
| Not ticked | "Tick the box above first", focus on the box |
| Still loading or checking | "The check is still running" |
| Cap cannot be reached, or takes over 15 seconds | "Not available, try again in about a minute", email link |
| Browser refused, or the check's file is blocked | "Try another browser, or turn the ad blocker off and reload the page", email link |
| API: `human_check_failed` | "Could not confirm that you are a person, tick the box again" |
| API: `human_check_busy` | "Too many checks from your network", countdown on the button, email link |
| API: `human_check_unavailable` | "Not available", countdown on the button, email link |
| API: any other error | As today |
| Sent | The thank-you message replaces the form; no new check starts |

- A token works once, so the box is cleared after every answer except success, and after a
  request that timed out.
- The email link carries what was typed, as today.
- After a sent call request the box is removed. A second request in the same dialog gets a
  new one.
- The hidden trap field stays as it is.

## Parts

- **`js/human-check.js` (new)**: the address and key, loading the widget, the box's status
  (`loading`, `unsolved`, `checking`, `solved`, `unavailable`, `blocked`), the texts and the
  line under the box. All three forms use it. The rules for turning widget errors into a
  status are taken from the dashboard's `human-check-widget.svelte.ts` and run under Node.
- **`js/contact-api.js`**: `send()` takes the token, sends it as `human_check_token`, and
  tells errors apart by `code` only. The shared wait also carries its reason, so each form
  shows the right text.
- **`js/contact-form.js`, `js/call-scheduler.js`**: show the box and hold the send back.
- **`assets/cap/`**: `@cap.js/widget` 0.1.67, `@cap.js/wasm` 0.0.8 (two files) and `pako`
  2.1.0, unchanged, with licences. The same versions as the dashboard and web UI.
- **Contact and Enterprise pages, German and English**: the still copy and the script tag.

Details that are easy to miss:

- The widget has three jsDelivr addresses built in and uses them unless told otherwise. The
  loader must set all three to our own files before the widget runs. The self-hosting test
  forbids such addresses in scripts, so it gets one exception, for this file at its exact
  SHA-256, plus a check that the loader sets all three.
- The widget's help link must be set explicitly. Otherwise it sends the page address, site
  key and browser details to trycap.dev.
- The widget sends a `reset` event when it is removed from the page; it must be ignored.
- One `instr_timeout` means "not ticked", a second in a row means "blocked".
- Without a key configured the forms show no box and send as today.
- Local preview: `_tools/serve.py` gets an option for a local Cap address, since the real key
  accepts only anora-systems.com. The dev preview site cannot pass the check, but it cannot
  send today either.

## Legal pages, both languages

- **Privacy policy B.2**: a connection to our server also starts when a visitor begins to use
  a form.
- **Privacy policy B.3 and B.4**: what the check does, which data our Cap server processes
  and for how long, and the legal basis (protection against abuse). Erik reads the wording
  before it goes live.

  Facts from the production Cap server (4.1.5, read by the API session on 2026-12-22): it runs
  on our own server and keeps each event for 30 days, then deletes it. An event holds the
  time, the shortened IP address (IPv4 without its last part, IPv6 first 48 bits), possibly
  the country and network, browser, operating system, language, time zone, the page, a device
  fingerprint, how long the check took, and the result of the behaviour check. Mouse and touch
  input is evaluated and the result stored; whether raw movements are kept anywhere is not
  verified. The full IP address is held for about 5 seconds for a rate limit. A challenge
  lives 15 minutes, a token 2 hours.

  The device fingerprint must be named, and section 25 TDDDG (reading information from the
  visitor's device) addressed. B.2's "no analytics or tracking tools" must still read true
  next to it.
- **Open-source licences**: Cap widget, Cap WebAssembly modules, pako.
- **README**: the exception under "Self-hosted assets only", the tests, the manual check.

## Checks before launch

- Node tests: errors by code, token sent, box status for every widget error, the wait's reason.
- Python tests: every form page has the box and script, no foreign server, licences present.
- In a real browser against a local Cap: solve, wrong answer, outage, blocked file, expiry, a
  second call request.
- Keyboard only, screen reader texts and narrow phones. The dashboard has not tested these.
- Erik's click-through before anything reaches dev.

## Order of going live

1. Erik creates the site key. The API session passes on the public key and the address.
2. The website goes live with the box. The API ignores the token until its switch is on.
3. One test message through each of the three forms.
4. The API switch goes on. An open page from before step 2 then gets an error with the email
   link, so leave about a day between steps 2 and 4.
