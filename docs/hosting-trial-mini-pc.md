# Hosting trial 1: Terr on the home mini PC (2026-12-07)

Status: **desk check only**. Nothing was deployed or run on the mini PC. Decision D3 (AWS eu-central-1 on the
credits) still stands; this note records whether self-hosting is a realistic fallback and what a real trial needs.

## Question
Can the Compose bundle (`compose.yaml`: caddy, api, worker, omy, postgres) run on Juan's home mini PC instead of the
planned EC2 t4g.small (`infra/lib/host-stack.ts`)?

## Facts (checked 2026-12-07 over SSH)
| | AWS plan | Mini PC |
|---|---|---|
| Machine | EC2 t4g.small | Intel NUC D53427RKE |
| CPU | 2 vCPU Graviton, burstable | Intel Core i5-3427U, 2 cores / 4 threads, 1.8-2.8 GHz (no AVX2) |
| RAM | 2 GiB | 3.7 GiB (one 4 GB DDR3-1333 stick; second slot empty, max 16 GB) |
| Disk | 20 GB gp3, encrypted | 120 GB Samsung 840 EVO mSATA, 60 GB free |
| Architecture | arm64 | x86_64 (`docker/app.Dockerfile` already builds linux/amd64) |
| OS / runtime | Amazon Linux | Ubuntu 24.04.4, Docker 29.2.1, Compose v5.0.2 |
| Ports 80 / 443 / 5432 | - | free |
| Power | - | CPU package 2.2 W at idle (turbostat), wall ~7-9 W (NOT VERIFIED, no meter) |
| Network | Elastic IP | USB Wi-Fi on a home connection; LAN IP has changed between networks; gigabit Ethernet unused |

Already using RAM on the mini PC: two Hermes gateways, Node processes and the GNOME desktop, about 2.5 GB in use
and 0.7 GB in swap at the time of the check.

## Assessment
Fits:
- The bundle is plain Docker Compose and is designed to run the same file locally and on the host.
- The mini PC has more RAM, threads and disk than the t4g.small.

Gaps to close before a real deployment:
1. **Public HTTPS for remote MCP.** Claude / Copilot connectors need a stable public HTTPS endpoint with OAuth
   (spike 3). A home line has a changing IP and may not allow inbound ports. Candidate: Cloudflare Tunnel or
   Tailscale Funnel in front of the api, no inbound ports; Caddy then serves only the LAN or is dropped.
   The home line is mobile with carrier-grade NAT (checked 2026-12-11), so no inbound ports; Juan chose Tailscale Funnel on the mini PC for spike 3: [spike-3-mini-pc.md](spike-3-mini-pc.md).
   2026-12-19: public at `https://terrcrm.de` through a Hostinger edge in front of Funnel (D43); TLS ends at that edge, a D30 deviation.
2. **Bedrock credentials.** On EC2 the instance role grants access. At home: a narrow IAM user or IAM Roles Anywhere,
   kept per skill `secrets-and-privacy`. Mistral and Qwen providers are unaffected.
3. **Backups offsite.** `scripts/backup.sh` must still ship to S3 (or another offsite target); the SSD is about
   13 years old and the box has no UPS.
4. **Memory.** Bundle RSS is NOT VERIFIED (spike 1 is still open). Rough guess 0.6-0.9 GB: tight on 4 GB alongside
   Hermes unless the desktop is turned off; comfortable after a 2 x 8 GB DDR3L upgrade.
5. **Builds.** `pnpm install` + build inside Docker may run out of memory on the mini PC: build images on the Mac
   (`docker buildx --platform linux/amd64`) and load them on the host.
   2026-12-11: the api image (405 MB) built on the mini PC itself with `docker build`; the lowest available memory
   seen (15 s samples) was 1450 MB. The two Hermes gateways and the OpenClaw gateway were stopped part-way through at
   Juan's request, so this is not a clean measurement. The download over the mobile line was the slow part.
6. **Old CPU.** Prebuilt native modules (for example `@node-rs/argon2`) on an Ivy Bridge CPU without AVX2: checked
   2026-12-11 in the api image built on the mini PC: Terr's `hashPassword` + `verifyPassword` (argon2id, m=19 MiB, t=2)
   ran in 91 ms in total and verified. Other native modules: not checked.
7. **Host hardening.** The host user is in the `docker` group (root-equivalent); other services on the box (Hermes
   Telegram bot) share that user. Run Terr under a separate user or rootless Docker.

## Next trial (not started; needs Juan's go)
Run the bundle on the mini PC with **no public exposure** (LAN only, mock LLM provider), then record in
[spikes.md](spikes.md) spike 1 style: RSS per container at idle and under the 20-user load test, CPU, and whether the
native modules load. If it fits, try a tunnel for spike 3. Any switch away from AWS goes in [decisions.md](decisions.md)
as a new D-entry.
