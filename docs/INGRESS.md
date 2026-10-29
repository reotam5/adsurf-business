# Ingress & Edge Architecture

Status: active since 2026-10-28. All public web and SSH traffic reaches the VPS through a Cloudflare Tunnel. Direct web access to the origin is closed at the firewall.

## Components

- **Tunnel**: `adsurf-ingress` (Cloudflare, remotely managed = false; config local).
  - cloudflared runs as a systemd service (`cloudflared.service`), 4 edge connections, QUIC.
  - Config: `/etc/cloudflared/config.yml`. Ingress order:
    1. `*/.well-known/acme-challenge/*` -> `http://localhost:80` (Caddy ACME solver; keeps origin cert renewal working while 80/443 are closed publicly)
    2. `adsurf.store`, `dev.adsurf.store` -> `https://localhost:443` with `originServerName` set per host (Caddy serves the LE origin certs)
    3. `ssh.adsurf.store` -> `ssh://localhost:22` (browser/ProxyCommand SSH; see below)
    4. catch-all -> HTTP 404
  - Credentials (metadata only; values never in this repo): tunnel token/credentials JSON at `/root/.cloudflared/<tunnel-id>.json`, origin cert at `/root/.cloudflared/cert.pem`. Both root-only on the VPS.
- **DNS (Cloudflare zone)**: `adsurf.store`, `dev.adsurf.store`, `ssh.adsurf.store` are CNAMEs to `<tunnel-id>.cfargotunnel.com`, proxied. The old apex A record to the origin IP was removed.
- **Origin TLS**: Caddy terminates TLS for both hosts using Let's Encrypt certs (apex expires 2027-01-18, dev 2027-01-26). Renewal runs through the tunnel via the ACME path rule above; Caddy renews ~30 days before expiry. cloudflared connects to Caddy over HTTPS with `originServerName`, so cert validity matters.
- **SSH**: three independent paths, deliberately kept during migration:
  1. `ssh.adsurf.store` via tunnel (`cloudflared access ssh` ProxyCommand or browser-rendered SSH once Access is configured)
  2. Direct `root@62.238.29.82:22` (recovery path; closing it is a separate, explicit decision - do not close casually)
  3. Tailscale tailnet

## Firewall (direct web ingress closed)

Docker-published ports bypass ufw (DOCKER chain), so enforcement lives in the `DOCKER-USER` chain:

```
iptables  -I DOCKER-USER -i eth0 -p tcp -m multiport --dports 80,443 -j DROP
iptables  -I DOCKER-USER -i eth0 -p udp --dport 443 -j DROP   # QUIC
ip6tables (same two rules)
```

- The `-i eth0` qualifier is LOAD-BEARING. See the incident note below.
- Persistence:
  - `/etc/systemd/system/docker.service.d/adsurf-docker-user.conf` (ExecStartPost, idempotent `-C || -I`) re-applies all four rules on every Docker daemon start.
  - `/etc/systemd/system/adsurf-ingress-guard.service` (oneshot, `After=docker.service ufw.service`, enabled) re-applies them at boot after both ufw and Docker.
  - Do NOT put `-A DOCKER-USER` lines in `/etc/ufw/after.rules`/`after6.rules`: ufw reload appends to the chain without flushing it, duplicating the rule on every reload.
- Only Caddy publishes 80/443 (plus 443/udp). Postgres is bound to 127.0.0.1 only. Other containers expose container ports with no host publish.
- Tailnet access to published ports is intentionally not blocked (recovery path).

## Incident 2026-10-28: egress-breaking firewall rule

When the direct-ingress drop was first added it had no interface qualifier:
`-A DOCKER-USER -p tcp -m multiport --dports 80,443 -j DROP`.
`DOCKER-USER` sits in the FORWARD chain, so this matched BOTH inbound web traffic AND the containers' outbound HTTPS (destination port 443 to Google, Stripe, Resend, R2, etc). All container internet egress was silently dropped for ~12 minutes (approx 18:00-18:12 PDT).

Symptoms and how they presented:
- Google sign-in failed: better-auth `validateAuthorizationCode` timed out connecting to Google (ETIMEDOUT), redirecting to `/api/auth/error?error=invalid_code`.
- Authenticated requests hung: the session/me path reads the Stripe subscription synchronously; Stripe calls hung ~80s and browsers gave up. cloudflared logged "Incoming request ended abruptly: context canceled" for `/api/me`.
- Anonymous traffic looked completely healthy (landing 200, `/api/me` 401 fast) because it needs no egress - which is why the first verification pass missed this. Do not trust anonymous-only checks after firewall changes.

Fix: restrict the drop to internet-facing ingress with `-i eth0` (tcp 80/443 + udp 443, v4 and v6). Outbound from containers leaves via `-i <docker-bridge>` and is unaffected; return traffic for outbound connections has an ephemeral destination port and is not matched.

## Verification checklist (run after ANY ingress/firewall/edge change)

1. Anonymous: `curl -s https://adsurf.store/` = 200 fast; `/api/me` = 401 fast.
2. Authenticated end-to-end: real Google sign-in in a browser, then confirm `/api/me` returns 200 quickly and the dashboard and billing pages render (billing previously surfaced errors - check it explicitly).
3. Container egress probes (this is the step that catches FORWARD-chain mistakes):
   - `docker exec adsurf-business-api-1` fetch `https://oauth2.googleapis.com/.well-known/openid-configuration` (any HTTP response = connectivity OK)
   - same for `https://api.stripe.com` and the DB: a signed-in `/api/me` covers the DB+Stripe path together.
4. Direct origin still closed: from an outside host, TCP 80 and 443 and UDP 443 to the origin IP must time out (v4 and v6). Note: TCP-connect probes from some sandboxes pass through a proxy that accepts anything - only full protocol responses (HTTP/TLS handshake) count as evidence.
5. Tunnel health: `systemctl status cloudflared` (0 restarts), `journalctl -u cloudflared` without a rising error rate; all 4 connections registered.
6. SSH paths: tunnel SSH, direct 22, and tailnet each still authenticate.
7. Persistence: `ufw reload` must not duplicate DOCKER-USER rules (`iptables -S DOCKER-USER | grep -c DROP` stays constant); rules re-applied by the two systemd units above after daemon restart/boot.

## Rollback (restore direct web ingress)

1. DNS: delete the three tunnel CNAMEs; re-add apex A record -> origin IP (62.238.29.82), proxied (and dev record as before).
2. Remove the four DOCKER-USER DROP rules and disable `adsurf-ingress-guard.service` and the docker drop-in.
3. Keep cloudflared installed/running for SSH if desired, or stop and disable `cloudflared.service`.
Pre-migration snapshots of firewall/ufw/cloudflared config are in `/opt/adsurf-workflow-backups/` on the VPS.

## Zero Trust / Access (in progress)

- Plan: Zero Trust Free (user-registered 2026-10-28). Free-tier limits are hard caps (50 users / 50 apps / 50 service tokens / 1,000 tunnels), not billing meters; billable changes require deliberate opt-in.
- Planned: Access self-hosted app for `ssh.adsurf.store` with browser-rendered SSH, policy = OTP to the owner email; service token for automation (stored only in the agent vault, never in this repo). Direct port 22 stays open until an explicit separate decision.
