# Public OrderBlock product and technology findings

Reviewed on 5 December 2026. These findings cover the public website, product guides and three scripts linked from the homepage. Member functionality below reflects the publisher’s descriptions. The authenticated terminal and live feed were outside this inspection.

## Product behavior

- The terminal ranks Indian F&O stocks on separate bullish and bearish boards. The published method compares the dominant excursion from the session open with the stock’s average daily move over roughly 50 calendar days of completed sessions. An excursion must exceed twice the opposing excursion to qualify. The denominator is fixed near the open. The company describes minute updates during the 09:15–15:30 IST regular session and the previous closing snapshot outside it. The feed vendor is unnamed. [Methodology](https://order-block.com/disclosures) · [Homepage FAQ](https://order-block.com/)
- The 20 strongest names per side can be inspected in a chart. The publisher describes three top picks on each side with a two-per-sector cap and an event-risk exclusion. The detail view includes name, sector, price, daily move, sparkline, rank, percentile, selection reason, zone, invalidation price, liquidity levels, reward-to-risk and VWAP. On mobile the view supports searching stocks and stepping to the next one. [Popup guide](https://order-block.com/blog/read-order-block-popup) · [Release notes](https://order-block.com/updates)
- The publisher identifies a block from the last opposing candle before a displacement closes beyond a prior swing or opening range. The guide describes using completed five-minute candles for zones and one-minute price updates. A close through the far side invalidates the zone. Prior setups keep their original chart positions. The latest setup has labels. [Order block guide](https://order-block.com/blog/what-is-an-order-block) · [Popup guide](https://order-block.com/blog/read-order-block-popup)
- Market X-Ray plots individual stocks by daily movement around a horizontal zero line. It includes directional counts and names the leading and lagging sectors. Sector flow ranks average constituent strength. Rank-change indicators compare each row with the prior minute and highlight new top-ten entrants. [Release notes](https://order-block.com/updates)
- Journal entries include symbol, direction, quantity, entry and exit prices, date range, note and setup tags. A calendar displays trade P&L. Learning videos save viewing progress. Members can share moderated community posts. Public sign-in offers Google authentication or a four-digit code delivered to an Indian WhatsApp number. [Release notes](https://order-block.com/updates) · [Sign-in page](https://order-block.com/login) · [Privacy policy](https://order-block.com/privacy)

## Technology evidence

| Observation | Evidence and interpretation |
| --- | --- |
| HTML and CSS | The original HTTP response contains the homepage text, structured data and ordinary links. It loads custom UI and site CSS. Google Fonts requests identify Inter Tight and JetBrains Mono. [Homepage](https://order-block.com/) |
| Browser JavaScript | Deferred scripts use a shared browser global, native DOM selection, event listeners and media queries. REA parsed all three selected files without executing them. [Shared core](https://order-block.com/static/js/core.js?v=19d3e37987) · [Public site behavior](https://order-block.com/static/js/site.js?v=f6e0c9ba48) |
| Server language clue | A shipped script’s header names `site/videos.go`, `home.html` and `layout.html`. This supports Go involvement in the public site. The server framework and member terminal implementation remain unknown. [Video script](https://order-block.com/static/js/home-videos.js?v=ac0a04ba63) |
| HTTP intermediary | The sign-in response included `Via: 1.1 Caddy`. This identifies an intermediary in the response path. Database, hosting provider, and upstream application server remain unknown. [Sign-in page](https://order-block.com/login) |

REA static analysis record `ev_908b456fa8e0d8575347440eb3cab4a75fa30616c0a8e9f8db32c57278866b36` covers three selected public JavaScript files. It establishes syntax and file coverage. Ranking accuracy, feed latency and member-only workflows were not independently tested.
