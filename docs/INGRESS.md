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

## Zero Trust / Access (LIVE since 2026-10-28)

- Plan: Zero Trust Free (user-registered 2026-10-28). Free-tier limits are hard caps (50 users / 50 apps / 50 service tokens / 1,000 tunnels), not billing meters; billable changes require deliberate opt-in.
- Team domain: purple-tooth-0d19.cloudflareaccess.com. Identity provider: "Cloudflare" (the owner's dashboard identity; no separate PIN config).
- Access application "ssh" for `ssh.adsurf.store`, Browser SSH rendering ON, policies (evaluated in order):
  1. `ssh-automation-token` - action **Service Auth**, include Service Token `adsurf-ssh-automation`. Automation/machine path. Token values live ONLY in the agent vault (entry "Cloudflare Access service token (AdSurf SSH automation)"); 1-year duration, expires ~2027-10-28 - rotate before then.
  2. `owner-only` - action **Allow**, include Emails: reotamai5@gmail.com. Human path.
- Human paths:
  - Mac -> VPS over tailnet (100.98.214.30): unchanged, verified working after the port-22 closure (handshake reaches auth stage from the Mac). This is the existing human route.
  - Browser at https://ssh.adsurf.store: Access login -> Cloudflare IdP -> SSH user prompt. NOTE: the in-browser webshell cannot complete auth because host SSH is key-only (no passwords). Interactive CLI use (`cloudflared access ssh` ProxyCommand on a user device) works after a one-time browser approval; not yet exercised from a user device.
  - Gotcha recorded: a Service Token policy saved with action "Allow" instead of "Service Auth" returns 403 at the app ("websocket: bad handshake" from cloudflared). Verify the action column after saving a policy.
- Automation usage (from the agent sandbox):
  `TUNNEL_SERVICE_TOKEN_ID/SECRET` env from the vault write-file paths, then
  `ssh -o ProxyCommand="cloudflared access ssh --hostname ssh.adsurf.store" -i <root deploy key> root@ssh.adsurf.store`.
  Mac access from the sandbox: `-J` jump via a ssh-config alias that uses that ProxyCommand (verified).

## Public port 22: CLOSED 2026-10-28 (user-directed)

- `ufw delete allow OpenSSH` (v4+v6). Only `tailscale0` inbound allows remain (unrestricted, private recovery net).
- Verified after closure: direct ssh to the public IP times out (no SSH banner); fresh tunnel SSH as root works; web 200 / api 401 / Stripe egress OK; Mac jump via tunnel works.
- Rollback (re-open): `ufw allow OpenSSH`. Reachable via tailnet SSH or the tunnel SSH path above.
