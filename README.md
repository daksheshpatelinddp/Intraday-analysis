# Intraday Scanner

Static website (one file: `index.html`). Currently runs on sample data.

## Put it on GitHub
1. github.com > New repository (name: `intraday-scanner`, Public or Private).
2. Click "uploading an existing file", drop `index.html` and `README.md`, then Commit.

## Host it free (pick one)

**Cloudflare Pages**
1. Cloudflare dashboard > Workers & Pages > Create > Pages > Connect to Git.
2. Pick the repo. Build command: leave empty. Output directory: `/` (or leave empty).
3. Deploy. You get a `*.pages.dev` link.

**Render**
1. render.com > New > Static Site > connect the repo.
2. Build command: leave empty. Publish directory: `.`
3. Create Static Site. You get an `*.onrender.com` link.

Every later change to `index.html` on GitHub redeploys automatically.

## Next step
Replace the sample data in `index.html` (the `S` list and `D` array near the top of the script) with a live feed through a Cloudflare Worker.
