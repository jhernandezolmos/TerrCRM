# Spike 3 runbook: a real MCP client against the mini PC

Status: **ready to run, not run yet** (2026-12-11). Route chosen by Juan: the Compose bundle on the home mini PC,
reached from the internet through **Tailscale Funnel**, test data only. Closes row 15 of
[milestones/C.md](milestones/C.md) and spike 3 in [spikes.md](spikes.md) when it passes. Machine facts and known
gaps: [hosting-trial-mini-pc.md](hosting-trial-mini-pc.md).

Who does each step: **J** = Juan (the Tailscale account, `sudo` on the mini PC, secrets, anything typed into a
sign-in), **C** = Claude (images, checks, recording results). Nothing here touches AWS.

## Why Funnel

**Checked 2026-12-11 (Claude, from the Mac and read-only over SSH on the mini PC): port forwarding cannot work.**
- The home line is a mobile connection behind a 4G/5G router. IPv4 is carrier-grade NAT: the public address belongs
  to the operator's mobile pool and the second traceroute hop is a carrier-internal 10.x address. Port forwarding
  on the router cannot make IPv4 reachable.
- IPv6: the router hands out global addresses (the mini PC has some), and the Mac showed two different prefixes, so
  the prefix changes. NOT VERIFIED: whether the router or operator lets inbound IPv6 through, and whether Claude's
  connector servers can reach an IPv6-only host. Not a dependable route.
- Mini PC: on USB Wi-Fi (Ethernet port unplugged), same LAN as the Mac, nothing on 80/443, Docker 29.2.1,
  about 1.7 GB of memory available.
- DNS for the domain sits at the registrar's parking nameservers; the spike name `terr-spike.<domain>` is unused.

Juan's choice (2026-12-11): Tailscale Funnel on the mini PC. Rejected: Cloudflare Tunnel (Cloudflare would decrypt the
traffic), a public IPv4 address or fixed line (cost, not checked), a rented relay server (cost).

## What Tailscale's docs say (read 2026-12-11, not tested by us)

Sources: tailscale.com/kb/1223/funnel, /kb/1311/tailscale-funnel, /kb/1242/tailscale-serve, /kb/1282/docker.

- Funnel is in beta and available on every plan. It needs Tailscale v1.38.3 or newer, MagicDNS, HTTPS certificates
  and the `funnel` node attribute; the first `tailscale funnel` run opens a page where the tailnet admin allows it.
- Public ports 443, 8443 or 10000 only. The address is `https://<device-name>.<tailnet-name>.ts.net` (not our own
  domain). Public DNS can take up to 10 minutes to appear.
- **TLS ends on the mini PC**, in `tailscaled`; Tailscale says its relays "do not decrypt the traffic". The
  certificate comes from Let's Encrypt; too many requests can mean a 34-hour wait.
- Funnel proxies only to `http://127.0.0.1`, so `compose.spike3.yaml` publishes the api on loopback port 3000 and
  Caddy is not used for the spike.
- Funnel traffic has bandwidth limits; Tailscale gives no figures.
- The Docker image route (Tailscale as a container, no `sudo`) was considered and dropped: its docs give no
  example of the Funnel config file and do not say whether it can proxy to another container.
- **NOT VERIFIED:** which headers reach the api (`X-Forwarded-For`). The api trusts proxy headers only from
  loopback and private addresses; through Docker's port publishing the api sees Docker's gateway, so if Funnel adds
  no `X-Forwarded-For`, every caller shares one per-IP sign-in limit. Check during the run.
- **NOT VERIFIED:** whether `tailscaled`'s TLS negotiates X25519MLKEM768 (D30). Temporary, test data only.

## Steps

1. **J** Install Tailscale on the mini PC (needs `sudo`; follow tailscale.com's Linux install page), then
   `sudo tailscale up` and sign in. Name the device something like `terr-spike` in the admin console, which gives
   the address `https://terr-spike.<tailnet>.ts.net`. Optional: plug in Ethernet (the USB Wi-Fi is the weak link).
2. **C** Build the api image for the mini PC (x86_64). **Done 2026-12-11:** the committed tree was copied to
   `~/terr-spike3` on the mini PC (`git archive`, no `.env`) and `docker build -f docker/app.Dockerfile
   --build-arg APP=api -t terr-api:spike3 .` ran there (405 MB image; the CLIs, the migrate tool and argon2 checked
   inside it). Rebuild the same way after code changes.
3. **J** On the mini PC, in `~/terr-spike3` (next to `compose.yaml` and `compose.spike3.yaml`), a `.env` (never committed, never pasted
   in chat):
   - `TERR_PUBLIC_URL=https://<device>.<tailnet>.ts.net` (no trailing slash);
   - fresh random passwords for `POSTGRES_SUPERUSER_PASSWORD`, `TERR_OWNER_PASSWORD`, `TERR_APP_PASSWORD`,
     `TERR_SYSTEM_PASSWORD`, and `TERR_AUTH_KEY` (`openssl rand -base64 32`);
   - `TERR_OWNER_DATABASE_URL`, `TERR_APP_DATABASE_URL`, `TERR_SYSTEM_DATABASE_URL` pointing at
     `postgres:5432/terr` with the matching role and password.
4. **J/C** Start postgres, migrate, start the api (`C` = `docker compose -f compose.yaml -f compose.spike3.yaml`):
   - `C up -d postgres`
   - `C run --rm api node node_modules/@terr/db/dist/migrate-cli.js` (path checked in a local build, 2026-12-11)
   - `C up -d api`, then `curl -s http://127.0.0.1:3000/healthz` on the mini PC answers `ok`.
5. **J** `sudo tailscale funnel --bg 3000`; approve Funnel in the page it opens; `tailscale funnel status` shows the
   address. Wait up to 10 minutes for public DNS.
6. **J/C** From outside the home network (phone off Wi-Fi): `https://<address>/healthz` answers `ok`, and
   `https://<address>/.well-known/oauth-protected-resource/mcp` names the same address. **C** records the TLS key
   exchange (for example `openssl s_client -groups X25519MLKEM768`, OpenSSL 3.5+).
7. **J** Create the test tenant, fictional data only:
   - `C run --rm api node dist/cli/tenant.js admin-grant <your email>` (once)
   - `C run --rm api node dist/cli/tenant.js create --name "Spike 3" --owner <your email> --template <one from "tenant.js templates"> --operator <your email>`
     prints the tenant id and an invite link.
8. **J** `C run --rm -it api node dist/cli/activate.js --api http://api:3000 --tenant <tenant id> --enable-mcp`.
   Paste the invite link, choose a password (not shown as you type), add the key to your authenticator app, type its
   code, keep the recovery codes. This stands in for the invite and authenticator pages until milestone D.
9. **J** In Claude (Settings → Connectors → add a custom connector) enter `https://<address>/mcp`. Claude finds Terr's
   OAuth server, registers itself and opens Terr's sign-in and consent pages. Sign in, choose "read" first; list the
   tools, read one record, run `schema.describe`. Then reconnect with "write-propose", propose one change, and
   approve it as a human: `C run --rm -it api node dist/cli/proposals.js --api http://api:3000 --tenant <tenant id>`
   (signs in with password and authenticator code, lists pending proposals, shows each one's values, approves or
   rejects through `proposal.approve` / `proposal.reject`).
10. **C** Record in [spikes.md](spikes.md) (spike 3) and row 15 of [milestones/C.md](milestones/C.md): client and
    version, protocol version negotiated, how the client registered (client metadata document or dynamic
    registration), each step's result, the TLS key exchange, the headers seen, RSS of the api and Postgres
    containers (`docker stats --no-stream`, also feeds spike 1), and anything that failed. Measured facts only.
11. **J** When done: `sudo tailscale funnel --https=443 3000 off` (or `sudo tailscale funnel reset`),
    `C down`, and end the connection in Terr (`oauth_grant.revoke`) if the data stays.

## Risks while it is open

The sign-in, OAuth and MCP endpoints are on the public internet while Funnel is on. Keep it on only for the test.
Fictional test tenant only, never real customer data. Sign-in is limited to 10 attempts per minute per IP (an
initial default, not measured), possibly shared by every caller (see above). The mini PC's other services share
the box and its user (gap 7); the api container stays read-only and non-root as in `compose.yaml`.
