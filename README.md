# Watcher — Price

Click a price on any web page, get notified when it goes **up** or **down**. A local-first Chrome extension (Manifest V3): no account, no backend, no CSS selectors. Optional phone push via [ntfy](https://ntfy.sh).

<p align="center">
  <img src="docs/popup.png" alt="Watcher popup showing a watched price" width="330">
  <img src="docs/picker.png" alt="Picker highlighting a price on a product page" width="520">
</p>

## Features

- **Click, don't code** — open the popup, click **Watch price on this page**, then click the price itself. The hover tooltip previews exactly what will be watched (`Watch $249.00`). `Esc` cancels; clicking a non-price element only warns.
- **Generic detection** — reads the clicked element's text and parses prices with symbols or ISO codes (`$249.00`, `1.299,00 €`, `£51.77`, `PKR 3,990`, `Rs.3,990`, `12,800 JPY`), including prices split across spans (`$` + `249.00`). `Rs` is resolved from the site's country domain (`.pk` → PKR, `.in` → INR, …).
- **Resilient locators** — stores ordered candidates: `#id` → unique `data-testid` / `data-test` / `data-qa` / `data-cy` / `itemprop` / `aria-label` / `name` → structural path → structural path anchored to the nearest ancestor with an `id`.
- **Real-page checks** — `chrome.alarms` wakes the service worker every 5 minutes. Each watch is loaded in one reused, inactive "checker" tab in your own profile (real JS, your cookies, your region) and the price is re-read.
- **Notifications** — desktop notification (`Price dropped: $249.00 → $199.00` / `Price increased: …` with product title, percent and host) plus an optional phone push via ntfy. Clicking a desktop notification focuses the product tab or opens it; tapping the push opens the product page.
- **Failure handling** — if the price element is missing, the page did not load, or the text is not a price, the last good price is kept, the card shows a warning, and nothing is notified. The next successful read compares against the last good price.
- **Popup** — a light, Chrome-native layout: current price, last-change line (`↓ $50.00 (20.1%)` / `↑ $20.00 (8.0%)`), status, per-watch Check / Remove, Check all, Notify on change, and the optional Phone push (ntfy) topic with **Send test**. Checks always run every 5 minutes; there is no interval setting.

## Install

The extension is not on the Chrome Web Store; it is loaded unpacked from source.

1. Download this repository: on GitHub choose **Code → Download ZIP**, or download `watcher-price-0.3.0.zip` from the [Releases](https://github.com/Rayyan-Wahid/watcher-price/releases) page.
2. Unzip it somewhere permanent (the folder must contain `manifest.json`).
3. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and select the folder.
4. Pin **Watcher — Price** to the toolbar. Open a product page, click the icon, click **Watch price on this page**, then click the price.

Updates: `git pull` (or download the newer ZIP) and click **Reload** on `chrome://extensions`.

Manifest permissions: `storage`, `alarms`, `notifications`, `scripting`, `activeTab`, and `host_permissions` for `http://*/*` and `https://*/*` (needed to open pages in the checker tab and read the price). Nothing is sent anywhere unless you configure phone push.

## Try it locally (optional)

To see an alert without waiting for a real store to change its price, run the included demo page. It needs Node.js and works from the repo folder or an unzipped release:

```powershell
node demo\server.mjs
```

Open **http://127.0.0.1:8787** in Chrome, then:

1. Watch the price: click the Watcher icon → **Watch price on this page** → click **$249.00**.
2. On the demo page click **Set price to $199.00**. The page reloads with the new price.
3. Click the Watcher icon → **Check**. The row should show **$199.00** `↓ $50.00 (20.1%)`, and a desktop notification `Price dropped: $249.00 → $199.00` should appear.
4. Click **Set price to $319.00**, then **Check** again to test an increase (`Price increased: $199.00 → $319.00`). If ntfy is configured, the phone push arrives at the same time.

`Ctrl+C` stops the demo server. If desktop notifications stay silent, check that Windows notifications are enabled for Google Chrome and that Focus Assist / Do Not Disturb is off.

## Phone push (optional, ntfy)

Desktop notifications work with no setup. To also get alerts on your phone:

1. Install the free **ntfy** app ([Android](https://play.google.com/store/apps/details?id=io.heckel.ntfy), [iOS](https://apps.apple.com/us/app/ntfy/id1625396347)) or use [ntfy.sh](https://ntfy.sh) in a browser.
2. Pick a private topic name, e.g. `watcher-price-yourname-8f3k2`, and subscribe to it in the app on `ntfy.sh`.
3. In the extension popup under **Phone push**, enter the topic (`watcher-price-yourname-8f3k2`) or its URL (`https://ntfy.sh/watcher-price-yourname-8f3k2`), press Enter, then click **Send test**. A test notification should arrive on your phone.
4. A self-hosted ntfy server works too: enter its full URL, e.g. `https://ntfy.example.com/my-topic`. Authentication headers are not supported.

Notes:

- **The topic acts like a password.** On public `ntfy.sh`, anyone who knows the topic can subscribe to it or publish to it. Use a long, unguessable name.
- When a price changes, the push contains the product title, the old/new price, the percentage and a link to the product page. That information goes to your ntfy server. The extension sends `Cache: no` so public ntfy does not cache the message.
- **Notify on change** is the master switch for both desktop notifications and phone push. Clearing the topic disables push only.
- Push failures never affect price tracking or desktop notifications; **Send test** shows the error (invalid topic, HTTP error, network failure).

## Files

| File | Role |
| --- | --- |
| `manifest.json` | MV3 manifest |
| `price-core.js` | Shared price parser/formatter (service worker, popup, injected pages) |
| `ntfy-core.js` | Shared ntfy topic parsing and JSON publish helper (service worker, popup) |
| `background.js` | Storage, alarm, checker tab, locator re-resolution, change detection, desktop + ntfy notifications |
| `picker.js` | Hover highlight + tooltip, locator builder, save message, toasts |
| `popup.html` / `popup.css` / `popup.js` | Popup UI |
| `icons/` | Flat price-tag PNG icons |
| `demo/server.mjs` | Optional local price-change page for manual testing (`node demo\server.mjs`) |
| `docs/` | Screenshots used in this README |

## Tests

The browser tests use [playwright-core](https://playwright.dev/) and a Chrome for Testing build (branded Chrome 137+ ignores `--load-extension`). Install once from `test/`:

```powershell
npm install
npx @puppeteer/browsers install chrome@stable --path .browsers
```

Then run from `test/` (or set `CHROME_PATH` to any Chromium/Chrome for Testing binary):

```powershell
node --test unit.test.mjs   # 13 tests: price parsing/formatting + ntfy topic parsing/sending
node e2e.mjs                # 52 checks: picker -> popup -> drop/same/rise/missing/recover/remove
node popup-flow.mjs         # 8 checks: real toolbar popup -> picker -> save (driven via CDP)
node ntfy-flow.mjs          # 28 checks: popup push UI, Send test, push on drop, notify-off/topic-cleared silence
node real-site.mjs          # same flow on books.toscrape.com, a public site, incl. background re-check
```

`test/live-sapphire.mjs` is an optional live demo against `sapphireonline.pk` that leaves a real Chrome window open with the watch stored and the 5-minute alarm armed. It is not deterministic and is not part of the test suite.

The local fixture page exists only to make price changes deterministic. `real-site.mjs` and `live-sapphire.mjs` prove the picker and checker are not tied to it.

## How it works

- **Picking** — `picker.js` walks up to 5 ancestors (text ≤ 100 chars) to find the deepest element that parses as a price, preferring one that carries a currency symbol. It stores the element's locator candidates, the current price and the page title/URL.
- **Checking** — one inactive checker tab navigates to the watch URL, waits for load, injects `price-core.js`, and runs a self-contained extractor over the locator candidates (retrying up to 5 times while a JS-rendered price settles). The alarm runs every 5 minutes.
- **Change detection** — a difference of at least 0.005 triggers one notification per change and appends to the watch history. The same price is not re-notified. Clicking the same price element again refreshes the existing watch instead of duplicating it.
- **Notifications** — desktop notification via `chrome.notifications`; optional ntfy JSON publish (`POST` to the server root with `topic`, `title`, `message`, `click`, `priority`, `tags`).

## Known limits

- Price must be readable text in a regular DOM element. **Not supported:** iframes, canvas, shadow DOM, prices inside images, or `chrome://` / PDF / `file://` pages.
- If an element shows several prices (`$249.00 $199.00`), the first currency-tagged number is watched. Hover the tooltip before clicking; click the specific number when the site splits it into its own node. On a page with several products, click the exact price you want — one watch monitors one price element. Prefer product detail pages over listing/search pages, whose order can change.
- Variant-dependent prices (colour/size selection, location, login-only prices) reflect the page's default state unless the URL or default selection already shows the variant you want.
- Sites that rebuild their DOM between visits can miss the structural fallback; the watch then reads *not found* instead of guessing, keeps the last good price and does not notify.
- Polling is every 5 minutes while the browser is running; it is not for drops that sell out in seconds, and it does not run while the browser is closed or the computer sleeps (the alarm fires on wake).
- Currency is inferred from symbols/codes in the price text; unknown currencies still track the number but format without a symbol.
- ntfy push requires the browser to be running to send; messages are only as private as the topic/server you choose.

## Privacy

Watches, settings and history live in `chrome.storage.local` in your browser profile. There is no account, analytics or backend. Network requests happen only when: (a) the checker tab loads a watched page, or (b) you configure ntfy and a test or price-change push is sent to your ntfy server.

## License

[MIT](LICENSE)
