# Spike 3 runbook: a real MCP client against the mini PC

Status: **ready to run, not run yet** (2026-12-11). Route chosen by Juan: open the home mini PC to the internet
(a domain, port forwarding, a Let's Encrypt certificate from Caddy) and run the Compose bundle there, test data only.
Closes row 15 of [milestones/C.md](milestones/C.md) and spike 3 in [spikes.md](spikes.md) when it passes. Machine
facts and known gaps: [hosting-trial-mini-pc.md](hosting-trial-mini-pc.md).

Who does each step: **J** = Juan (router, DNS, the mini PC, secrets, anything typed into a sign-in),
**C** = Claude (images, checks, recording results). Nothing here touches AWS.

## Decisions for Juan before starting

1. **The address.** It becomes the OAuth issuer that clients remember (open question 9 in
   [decisions.md](decisions.md)). For the spike, a throwaway subdomain (for example `spike.<your domain>`) keeps the
   real name free; deleting the DNS record afterwards ends it.
2. **Can the home line accept inbound connections?** Compare the router's WAN address with the public address a
   website such as ifconfig.me shows. If they differ (carrier-grade NAT), port forwarding cannot work and this route
   is blocked; ask the provider for a public IPv4 address, or fall back to a tunnel.

**Checked 2026-12-11 (Claude, from the Mac and read-only over SSH on the mini PC): the route is blocked as written.**
- The home line is a mobile connection behind a 4G/5G router. IPv4 is carrier-grade NAT: the public address belongs
  to the operator's mobile pool and the second traceroute hop is a carrier-internal 10.x address. Port forwarding
  on the router cannot make IPv4 reachable.
- IPv6: the router hands out global addresses (the mini PC has some), and the Mac showed two different prefixes, so
  the prefix changes. NOT VERIFIED: whether the router or operator lets inbound IPv6 through, and whether Claude's
  connector servers can reach an IPv6-only host. Not a dependable route.
- Mini PC: on USB Wi-Fi (Ethernet port unplugged), same LAN as the Mac, nothing on 80/443, Docker 29.2.1,
  about 1.7 GB of memory available.
- DNS for the domain sits at the registrar's parking nameservers; the spike name `terr-spike.<domain>` is unused.

Ways forward (Juan decides): run a tunnel on the mini PC itself (Tailscale Funnel works on Linux with the normal
`tailscale` package and ends TLS on the mini PC; Cloudflare Tunnel ends TLS at Cloudflare), get a public IPv4 address
or a fixed-line connection, or relay through a small rented server (a cost: ask first).

## Steps

1. **J** Mini PC on Ethernet with a fixed LAN address (DHCP reservation in the router); the Wi-Fi address has changed
   before. Optional but advised (gap 7): a separate user for Terr, not the one running Hermes.
2. **J** DNS: an A record (and AAAA if the line has IPv6 and the mini PC answers on it) for the address, pointing
   to the home public IP. If that IP changes, a dynamic DNS updater is needed; for a short spike, checking it before
   each session is enough.
3. **J** Router: forward TCP 80 and 443 to the mini PC, nothing else. Port 80 is needed for the certificate
   challenge and the redirect to HTTPS. Postgres stays unpublished (it has no port in `compose.yaml`).
4. **C** Build the api image on the Mac for the mini PC (gap 5: building there may run out of memory):
   `docker buildx build --platform linux/amd64 -f docker/app.Dockerfile --build-arg APP=api -t terr-api:spike3 --load .`
   The Mac's Docker had no `buildx` on 2026-12-11 and its classic builder cannot build for amd64; install buildx
   (or use Docker Desktop), or build on the mini PC and watch its memory.
   then **J** copies it over: `docker save terr-api:spike3 | ssh <mini pc> docker load`, and copies the repo's
   `compose.yaml` and `docker/` folder. The Compose file needs `image: terr-api:spike3` on the api service for this run
   (a local override file, not committed).
5. **J** On the mini PC, a `.env` next to `compose.yaml` (never committed, never pasted in chat):
   - `TERR_DOMAIN=<address>` and `TERR_PUBLIC_URL=https://<address>` (no trailing slash);
   - fresh random passwords for `POSTGRES_SUPERUSER_PASSWORD`, `TERR_OWNER_PASSWORD`, `TERR_APP_PASSWORD`,
     `TERR_SYSTEM_PASSWORD`, and `TERR_AUTH_KEY` (32 random bytes, base64: `openssl rand -base64 32`);
   - `TERR_OWNER_DATABASE_URL`, `TERR_APP_DATABASE_URL`, `TERR_SYSTEM_DATABASE_URL` pointing at
     `postgres:5432/terr` with the matching role and password.
6. **J** Start only what the spike needs (no worker, no Omy, no model calls):
   - `docker compose up -d postgres`
   - `docker compose run --rm api node node_modules/@terr/db/dist/migrate-cli.js` (migrations as `terr_owner`;
     path checked in a local build of the image on 2026-12-11, migrations up to 0025)
   - `docker compose up -d caddy` (starts the api too). `docker compose logs caddy` shows the certificate being issued.
7. **J/C** From outside the home network (phone off Wi-Fi): `https://<address>/healthz` answers `ok`, and
   `https://<address>/.well-known/oauth-protected-resource/mcp` names the same address. **C** records whether TLS
   offers the post-quantum exchange (D30; for example `openssl s_client -groups X25519MLKEM768` with OpenSSL 3.5+).
   NOT VERIFIED until then: whether Caddy 2.11 offers it.
8. **J** Create the test tenant with fictional data only:
   - `docker compose run --rm api node dist/cli/tenant.js admin-grant <your email>` (once)
   - `docker compose run --rm api node dist/cli/tenant.js create --name "Spike 3" --owner <your email> --template <one from "tenant.js templates"> --operator <your email>`
     prints the tenant id and an invite link.
9. **J** `docker compose run --rm -it api node dist/cli/activate.js --api http://api:3000 --tenant <tenant id> --enable-mcp`.
   Paste the invite link, choose a password (not shown as you type), add the key to your authenticator app, type its
   code, keep the recovery codes. This stands in for the invite and authenticator pages until milestone D, through
   the same `/auth` routes.
10. **J** In Claude (Settings → Connectors → add a custom connector) enter `https://<address>/mcp`. Claude finds Terr's
    OAuth server, registers itself and opens Terr's sign-in and consent pages. Sign in, choose "read" first; list the
    tools, read one record, run `schema.describe`. Then reconnect with "write-propose", propose one change, and
    approve it as a human through the commands API (`proposal.approve`).
11. **C** Record in [spikes.md](spikes.md) (spike 3) and row 15 of [milestones/C.md](milestones/C.md): client and
    version, protocol version negotiated, how the client registered (client metadata document or dynamic
    registration), each step's result, the TLS key exchange, RSS of the api and Postgres containers
    (`docker stats --no-stream`, also feeds spike 1), and anything that failed. Measured facts only.
12. **J** When done: remove the port forwards, `docker compose down`, delete the DNS record if it was a throwaway,
    and end the connection in Terr (`oauth_grant.revoke`) if the bundle stays.

## Risks while it is open

The sign-in, OAuth and MCP endpoints are on the public internet from a home network. Only 80 and 443 to the mini PC;
nothing else forwarded. Fictional test tenant only, never real customer data. Sign-in is limited to 10 attempts per
minute per IP (an initial default, not measured). Caddy passes the caller's address in
`X-Forwarded-For`; the api trusts it only from loopback and private addresses (`trustProxy: "loopback,
uniquelocal"`), which include Docker's bridge network, so per-IP limits should see the real caller (NOT VERIFIED
until the spike). The mini PC's other services share the box (gap 7).
