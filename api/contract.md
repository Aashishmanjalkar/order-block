# Local Angel One adapter contract

All endpoints are under `/api/angel`, bound to loopback. Responses are JSON with `Cache-Control: no-store`. POSTs require `Content-Type: application/json`, `X-OB-Request: 1`, a loopback Host and a matching Origin if supplied. No CORS is enabled. Request bodies are limited to 16 KiB. Errors are `{error:string}` with 400 validation, 401 no/expired session, 403 origin/header rejection, 409 busy, 429 throttling, 502 upstream failure, or 504 upstream timeout. Credentials and provider tokens are never returned by the API or written to disk by the server. Optional local development credentials can be supplied by the user in the ignored .env file; startup login generates TOTP on the server and leaves the manual login endpoint unchanged.

| Method | Path | Request | Response |
|---|---|---|---|
| GET | `/status` | — | `{connected,loading,progress,stream,message,loadedSymbols,lastTickAt,failures}` |
| POST | `/login` | `{apiKey,clientCode,password,totp}` | 200 status; login only, no orders |
| POST | `/load` | `{symbols:string[]}` 1–250 unique NSE equity symbols | 202 `{loading:true}`; background historical backfill |
| GET | `/data` | — | `{dataset,asOf,source:'Angel One',failures}`; empty dataset when not loaded |
| GET | `/events` | EventSource | SSE events `status`, `dataset`, `quote`; keepalive comments |
| POST | `/disconnect` | `{}` | 200 status; destroys local credentials and disconnects feed |

Backfill never combines synthetic and real symbols. Each symbol uses a fixed daily-range baseline from completed preceding sessions and real completed five-minute candles. Partial per-symbol failures are returned explicitly. Quote events carry `{symbol,price,open,high,low,close,volume,time}`. Live quote-based rankings and displayed prices can update while candlestick structure stays based on the completed historical snapshot; the UI must identify that distinction. No order execution endpoints are implemented.

Background load failures persist `error: true` and a sanitized `message` in status responses and SSE until the next load/login/disconnect. Only locally authored AngelError messages may be shown; raw provider bodies and unknown exception messages remain private. HTTP 403 from the provider indicates denied API access and preserves the session unless the provider explicitly returns a recognized authentication error code. HTTP 401 and recognized token failures invalidate the session.

Provider contracts: https://smartapi.angelone.in/docs and the official angel-one/smartapi-python source (login, historical, WebSocket V2). Live credentials have not been supplied, so provider authentication and market-feed entitlement require user verification. The installed Postman CLI is 1.33.1, below the simulation skill's minimum 1.70.0; Postman status, init and simulation are unavailable. Orbit discovery was attempted but failed at the network/TLS layer. Official provider documentation/SDK and local HTTP fixtures are the fallback; no owner-published Postman mock was searched without a signed-in supported CLI.

GET `/instruments` requires a connected session and returns `{instruments:[{symbol,tradingSymbol,token,exchange,sector,fno}]}` from the provider master. The UI selects all entries marked fno without truncation. Loads accept up to 500 symbols.
