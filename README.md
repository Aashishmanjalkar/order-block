# OrderBlock personal terminal

A local reconstruction of the core workflows visible on order-block.com and in the supplied recording. Built with browser JavaScript, SVG, CSS and a Node server. Requires Node 22 or newer (Node 24 tested). Demo and CSV modes need no account; the optional Angel One connection requires SmartAPI access. The `ws` dependency handles its live market feed.

## Run

```sh
npm install
npm start
```

Open http://127.0.0.1:5173. Stop the server with Ctrl+C.

## Angel One setup

### Optional automatic login for local development

Fill in the project-root `.env` (see `.env.example`): set `ANGEL_AUTO_LOGIN=true`, `ANGEL_API_KEY`, `ANGEL_CLIENT_CODE`, `ANGEL_MPIN`, and `ANGEL_TOTP_SECRET`. The TOTP secret is the Base32 authenticator setup key from SmartAPI, not the changing six-digit code and not an API secret. Quote values containing `#`. `ANGEL_PUBLIC_IP` is optional. Restart `npm start` or `npm run dev` after editing.

The server reads `.env` on startup and attempts login once, generating a fresh six-digit code using the system clock. Existing process environment variables take precedence. The manual credential form remains available if login fails; set `ANGEL_AUTO_LOGIN=false` to use only that form. Disconnect stays disconnected until manual login or server restart. When the browser detects a connected account with no loaded stocks, it automatically loads the six starter stocks and subscribes to quotes. Choose a different stock list in the connection dialog to expand the board. Failed loads can be retried there; demo data is replaced only when real candles arrive.

`.env` contains local plaintext credentials and must stay private; it is excluded by `.gitignore` and cannot be served by the static-file allowlist. Credentials and the setup secret are never sent to the browser, prefilled into the form, or logged. Tokens remain in server memory. This optional local credential file is separate from the manual form, which still accepts only a current six-digit TOTP.

1. Open https://smartapi.angelone.in/ and register/sign in to SmartAPI using your Angel One account. Create an API app and obtain its API key. Enable TOTP using the portal's current instructions and an authenticator app.
2. In this local terminal click **Connect Angel One**. Enter your API key, Angel One client code, MPIN, and current six-digit authenticator code. Do not enter a TOTP setup seed or API secret. Credentials are cleared from the form when submitted; tokens stay in server memory and are lost when the server stops. No trading/order routes are exposed.
3. Choose **All NSE F&O stocks** to populate the list from the current SmartAPI instrument master, or enter your own NSE symbols, then choose **Load market data**. The six starter stocks are a small optional selection. Loading replaces demo data only after valid market candles arrive. Each symbol needs daily history plus completed five-minute history. Requests are serialized at least 1.6 seconds apart; 250 symbols can take about 14 minutes on the first load, plus network time.
4. The live feed updates last prices and the directional liquidity ratio from session OHLC. **Charts and structure zones remain completed historical snapshots**; use Load market data again to refresh candles. A live quote does not create a synthetic candle. Cross-session quotes do not reuse yesterday's chart/baseline: reload data after the new session starts.
5. Disconnected, delayed and closed-market prices remain labeled snapshots. Daily login expiry requires a fresh TOTP login. If IP discovery is blocked, the connection dialog accepts your public IPv4 address under Advanced settings. Sector labels from the SmartAPI master are unavailable, so real symbols are classified as Unclassified until a separate sector mapping is supplied.

The connector supports 1–500 manually chosen NSE equity symbols. The F&O selector includes NSE equities with a FUTSTK entry in the provider master, up to 500 stocks; it never silently truncates the list. You can return to CSV/demo mode without changing the journal. Live authentication and entitlement have not been verified on a real account; local HTTP/WebSocket fixtures test the integration without contacting Angel One. Read-only API routes and request protections are documented in [api/contract.md](api/contract.md).

## Included

- Market X-Ray: session-relative stock traces, directional breadth, stock tiles and six ranked picks.
- Search, directional filters, liquidity board, sector averages and persistent watchlist.
- Instrument dialog: 5/15/30-minute aggregated candles, volume, detected zones, support/resistance and daily range provenance.
- CSV import, CSV board export, downloadable synthetic candle dataset.
- Local completed-trade journal with fees, net P&L, win rate and JSON export.
- Responsive dark/light layouts and keyboard search with Ctrl/Cmd+K.

The 38-symbol demo is deterministic synthetic data, explicitly labeled throughout. CSV imports are snapshots; they do not stream or refresh. Browser localStorage retains imported candles, preferences, watchlist and journal. Use the same host and port to retain access to saved data. Browser data deletion removes these records; export backups.

## CSV

Required columns: `symbol,time,open,high,low,close,volume`.
Optional: `sector,averageDailyMove`. One candle per row; multiple symbols are supported. Example:

```csv
symbol,sector,time,open,high,low,close,volume,averageDailyMove
SBIN,Banking,2026-12-04T09:15:00+05:30,850,853,849,852,120000,16
SBIN,Banking,2026-12-04T09:20:00+05:30,852,855,851,854,135000,16
```

Use five-minute bars to match interval controls. Timestamps without timezone offsets are interpreted as IST. Completed prior sessions within 50 calendar days provide the mean session high–low baseline. A supplied positive `averageDailyMove` overrides this baseline and must be consistent within a symbol. With only current-session bars, the denominator is an explicitly labeled opening-bar range estimate. File limit: 20 MB. Failed validation preserves the existing data.

## Fidelity and limits

REA inspected public website behavior and shipped scripts, and native media decoding extracted frames from the supplied recording. Findings and screenshots are under `research/`. Public-site evidence suggests Go templates, custom CSS and direct DOM JavaScript, with Caddy in the response path. The authenticated terminal stack, market vendor and database remain unknown.

The liquidity ratio follows the public dominant-excursion rule, with an approximate high–low historical range denominator. Order blocks use a documented local displacement/structure-break heuristic, not recovered proprietary code. Synthetic inputs, incomplete intraday history, corporate actions and missing sessions can all change the output. Daily return is measured against prior session close where present; chart traces are relative to session open.

This is a functional reconstruction, not verified pixel or calculation parity with the paid service. The original's event-risk filtering, previous-minute rank tracking, trading-journal calendar, learning videos and moderated community are not implemented. Angel One supplies an independent live quote feed; it does not grant access to the original service's data. Six picks are simply the top three per direction; they do not apply the original's event-risk or sector-cap policy. No proprietary assets, lessons or authenticated data were copied.

## Validation

```sh
npm test
npm run check
```

Nineteen tests cover CSV validation/normalization, scoring and zones, HTTP authorization/errors, session expiry/cancellation, historical throttling, binary WebSocket decoding, actual local WebSocket subscriptions, live ranking, and local route protections. REA Chromium replay verified the connection dialog and a full login/load/chart flow against the local SmartAPI stand-in. These results establish local integration behavior, not a successful login to the real provider. The stand-in can be started with `node tests/fixtures/angel-server.mjs` at port 5174; it must never be mistaken for real market data.
