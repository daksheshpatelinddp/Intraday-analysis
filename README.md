# Intraday Scanner

Files
- `index.html` : the website (hosted on Render)
- `worker.js`  : Cloudflare Worker that fetches live NSE data (free)

## Step 1: Deploy the Worker (Cloudflare)
1. Cloudflare dashboard > Workers & Pages > Create > Worker. Name it `intraday-data`, click Deploy.
2. Click "Edit code", delete everything, paste all of `worker.js`, click Deploy.
3. Open `https://intraday-data.<yourname>.workers.dev/api/market` in a browser.
   - You should see JSON with a `stocks` list. That is live data.
   - If you see `{"error": "NSE returned 403 ..."}` NSE is blocking the request. Send me that text.

## Step 2: Connect the website
1. In `index.html`, find the line `var API="";` near the bottom.
2. Put your link in it: `var API="https://intraday-data.<yourname>.workers.dev/api/market";`
3. Commit the change on GitHub. Render redeploys by itself.

## What is live
Price, change vs yesterday's close, change vs today's open, gap, volume, industry grouping, F&O flag and OI change (best effort).
Not available from NSE: 3H/1H/15m/5m/3m/1m trend and relative volume. Those need a broker feed (for example Angel One SmartAPI).

Use for your own analysis only; NSE data is not for redistribution.
