> RETIRED 2026-10-28: code-server was shut down and its container and the adsurf.store/vscode route were removed. This page is kept for history only; do not follow it. See docs/ARCHITECTURE.md for current access.

# Browser IDE

The production VPS runs code-server at `https://adsurf.store/vscode/`. Caddy serves HTTPS and forwards this path to a private code-server container on the app's Docker network. The editor port is not published on the VPS.

The editor opens `/opt/adsurf-business`. Its terminal has Node.js 22.23.4 and the Docker CLI. The project folder is mounted from the VPS, so edits are made to the production deployment copy. The code-server container is managed separately from the main Compose stack with `deploy/code-server.compose.yml` and restarts automatically after a VPS reboot.

## Login and password changes

code-server uses password authentication. The password is stored only on the VPS in `/root/.config/code-server/config.yaml`, with file mode `600`; do not add it to the repository. To change it, edit the `password` value on the VPS and restart the editor:

```sh
ssh root@adsurf.store
nano /root/.config/code-server/config.yaml
docker compose -f /opt/adsurf-business/deploy/code-server.compose.yml restart
```

## Runtime and access

Node.js 22.23.4 is installed under `/opt/node-v22.23.4` from the official Node.js release archive. The Docker CLI binary and Docker socket are mounted so terminal commands can manage the VPS's containers. The editor runs as root inside its container and access to the Docker socket grants root-equivalent control of the VPS. Keep the password private and rotate it if it is exposed.

The editor joins the existing `adsurf-business_private` network. If that network is deliberately removed and recreated, restart the browser IDE with:

```sh
docker compose -f /opt/adsurf-business/deploy/code-server.compose.yml up -d
```
