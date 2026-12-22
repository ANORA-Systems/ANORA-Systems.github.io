# Cap, the human check

The contact forms' human check, served from this site like every other script.

| File | npm package | Licence |
| --- | --- | --- |
| `cap.min.js` | [@cap.js/widget](https://www.npmjs.com/package/@cap.js/widget) 0.1.67 | Apache 2.0, `LICENSE-cap.txt` |
| `cap_wasm_bg.wasm` | [@cap.js/wasm](https://www.npmjs.com/package/@cap.js/wasm) 0.0.8, folder `browser/` | Apache 2.0, `LICENSE-cap.txt` |
| `hashwx.wasm` | [@cap.js/wasm](https://www.npmjs.com/package/@cap.js/wasm) 0.0.8, folder `browser/` | LGPL 3.0 or later, `LICENSE-hashwx.txt` |
| `pako_inflate.min.js` | [pako](https://www.npmjs.com/package/pako) 2.1.0, folder `dist/` | MIT and Zlib, `LICENSE-pako.txt` |

`hashwx.wasm` is [HashWX](https://github.com/tevador/hashwx) by tevador. The licence field of @cap.js/wasm says Apache-2.0 and does not mention HashWX, so check its licence and source commit again on every update.

The files are the published ones, unchanged. Their SHA-256 checksums are in `_tests/test_self_hosted_assets.py` (`CAP_SHA256`).

The widget has three jsDelivr addresses built in (the two WebAssembly modules and pako). `js/human-check.js` replaces them with the files here.

Update the versions together with the dashboard and the web UI. An update replaces the files, the licence texts, the checksums in the test, the versions in this file and the Cap section on both open-source licence pages.
