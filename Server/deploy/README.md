# Hosting the watch party server

So that a party works between people on different networks, two things run on the server that
already hosts the Lavanya site (EC2 t4g.small, arm64, Ubuntu, Elastic IP 13.51.119.135, `ssh lavanya`):

| What | Where | Reached at |
|---|---|---|
| `party`: `Server/signal.ts` in Deno (`denoland/deno:2.9.8`) | Docker, on the Lavanya site's network | `https://party.shivammehta.dev` (wss `/ws`) through the Lavanya Caddy |
| `coturn`: TURN relay (`coturn/coturn:4.9`) | Docker, host network | `turn:party.shivammehta.dev:3478` (UDP and TCP), relay ports UDP 49160–49200 |

The app has `https://party.shivammehta.dev/` built in (`PARTY_SERVER_URL` in `Config/Branding.xcconfig`).
The server hands every app a TURN credential valid for six hours (`TURN_TTL_HOURS`), made from the secret it shares with
coturn, so nothing secret is in the app.

Files here: `compose.yaml` (both services), `turnserver.conf` (coturn, nothing secret in it),
`.env.example` (copy to `.env` on the server; `.env` is git-ignored), `check.ts` (checks a running server).

## 1. DNS (Vercel)

In Vercel → Domains → `shivammehta.dev` → DNS Records, add:

| Type | Name | Value | TTL |
|---|---|---|---|
| A | `party` | `13.51.119.135` | default |

Check from the Mac (may take a few minutes): `dig +short party.shivammehta.dev` → `13.51.119.135`.

## 2. AWS security group

EC2 → the instance → Security → its security group → Edit inbound rules → add (80 and 443 are already open):

| Type | Protocol | Port range | Source | Description |
|---|---|---|---|---|
| Custom TCP | TCP | 3478 | 0.0.0.0/0 | TURN over TCP |
| Custom UDP | UDP | 3478 | 0.0.0.0/0 | TURN / STUN |
| Custom UDP | UDP | 49160-49200 | 0.0.0.0/0 | TURN relay ports |

The relay range must match `min-port` / `max-port` in `turnserver.conf`. If `sudo ufw status` on the
server says active, open the same there: `sudo ufw allow 3478 && sudo ufw allow 49160:49200/udp`.

## 3. Caddy (in the Lavanya deployment)

The Lavanya site's Caddy (`~/app/deploy` on the server) already holds ports 80/443 and gets the
certificates, so it also serves `party.shivammehta.dev`. **Add this block at the end of
`~/app/deploy/Caddyfile`** (Caddy passes WebSockets through without any extra setting):

```
party.shivammehta.dev {
	reverse_proxy nebula-party:8787
}
```

Nothing else in the Lavanya deployment changes. The `party` service joins the Lavanya Compose network
(`lavanya_default`) under the alias `nebula-party`, so Caddy reaches it by name.

Why not `reverse_proxy host.docker.internal:8787` with `extra_hosts: ["host.docker.internal:host-gateway"]`
on the caddy service: that needs a change to the Lavanya `compose.yaml` too, and it does not work with
the party port bound to `127.0.0.1` (host-gateway is the Docker bridge address, 172.17.0.1, not loopback),
so the port would have to be published on a non-loopback address. The shared network needs neither.
The cost: the Lavanya site must be up before `docker compose up` here (the network has to exist), and
`docker compose down` for Lavanya will complain that the network is still in use while the party runs
(`up -d`, `restart` and `up -d --build web` are fine).

> **This edit must also be committed to the Lavanya repo** (`~/Documents/skin-care project/deploy/Caddyfile`).
> The Lavanya "Ship code" step unpacks the repo over `~/app`, which replaces the server's Caddyfile:
> without the block in the repo, `party.shivammehta.dev` stops working on the next Lavanya deploy.

## 4. Copy the files and start

From the Mac, in the Nebula repo, on a commit that has `Server/deploy` (this branch, or `main` after merging):

```bash
git archive --format=tar HEAD Server | ssh lavanya 'mkdir -p ~/nebula && tar -x -C ~/nebula'
```

On the server (`ssh lavanya`):

```bash
cd ~/nebula/Server/deploy
cp .env.example .env && chmod 600 .env
TOKEN=$(curl -sX PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 60')
PRIVATE_IP=$(curl -s -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/local-ipv4)
sed -i "s|^TURN_SECRET=.*|TURN_SECRET=$(openssl rand -hex 32)|; s|^TURN_PRIVATE_IP=.*|TURN_PRIVATE_IP=$PRIVATE_IP|" .env
cat .env    # TURN_SECRET filled in, TURN_PRIVATE_IP like 172.31.x.x
```

Add the Caddy block (step 3) and restart Caddy so it reads it (`--force-recreate` because the Caddyfile is
a single-file mount; the certificates live in the `caddy_data` volume and are kept):

```bash
cat >> ~/app/deploy/Caddyfile <<'EOF'

party.shivammehta.dev {
	reverse_proxy nebula-party:8787
}
EOF
cd ~/app/deploy && docker compose up -d --force-recreate caddy
```

Start the party server and the relay:

```bash
cd ~/nebula/Server/deploy && docker compose up -d && docker compose ps
docker compose logs --tail 30 coturn
cd ~/app/deploy && docker compose logs --tail 30 caddy    # "certificate obtained successfully" for party.shivammehta.dev
```

Memory: the party server is limited to 128 MB and coturn to 256 MB; both use far less when idle.

**Updating** after a change to `Server/signal.ts`: copy again (first command above), then
`cd ~/nebula/Server/deploy && docker compose restart party`. Parties that are already connected stay
connected while it restarts. After a change to `turnserver.conf` or `.env`: `docker compose up -d --force-recreate coturn party`.

## 5. Check

On the server: `curl -s 127.0.0.1:8787/healthz` → `ok`.

From the Mac:

```bash
curl https://party.shivammehta.dev/healthz
```

```bash
deno run --allow-net Server/deploy/check.ts https://party.shivammehta.dev
```

`check.ts` joins a made-up room over `wss://party.shivammehta.dev/ws` as the app does, prints the
STUN/TURN list (the last entry must have `turn:` addresses, a `username` and a `credential`), and prints a
`turnutils_uclient` command with that credential. Run that command (Docker on the Mac): it makes two
relay allocations that send to each other; the end of the output should say
`Total lost packets 0`. Add `-t` for TCP. Failures mean: no answer → UDP 3478 not open; `Cannot complete
Allocation` → secret differs between the two services; lost packets → the relay port range is not open.

In a browser, the same credential can be tried at
<https://webrtc.github.io/samples/src/content/peerconnection/trickle-ice/>: add the `turn:` URL with the
username and credential, Gather candidates, and look for a `relay` candidate with `13.51.119.135`.

**The real test**: two Macs on different networks (one on a phone's hotspot), both running a build
with this `PARTY_SERVER_URL`. Start a party on one, send the link, join on the other, and check play,
pause and chat arrive. The party server's log (`docker compose logs party`) shows nothing per party; the
apps' party logs show each connection's state.

## Abuse and limits

The relay shares the server and its address with the Lavanya site, and anyone who can reach the
signalling server can get a credential (it is handed out after a valid `join`, as the app needs it).
So it is capped and narrow:

- **What passes through.** The signalling server sees only sealed frames (ChaCha20-Poly1305 with a key
  from the invitation, which it never gets) and room names it cannot reverse. The relay carries a
  party's data channel (playback messages, chat) and voice, encrypted end to end by WebRTC (DTLS/SRTP).
  Never the video or torrent data: everyone plays their own copy.
- **Caps** (`turnserver.conf`): 40000 bytes/s (about 320 kbit/s) per session; 1.6 MB/s (about 13 Mbit/s)
  for the whole relay; 40 sessions at once, 12 per credential; allocations live at most an hour
  between refreshes; nonces expire after 5 minutes. A credential is valid for `TURN_TTL_HOURS` (6). It
  is not shorter on purpose: coturn refuses to refresh an allocation once the credential has expired, so
  a relayed party would drop mid-film, and a shorter one would not stop abuse anyway, since anyone who
  can join can fetch a fresh one.
- **Where it relays.** Only to public addresses: private, loopback, link-local (including AWS's
  metadata address 169.254.169.254), carrier-grade NAT, multicast and documentation ranges are refused,
  except the instance's own private address, so two relayed people can reach each other. No admin CLI.
- **Seeing usage.** `cd ~/nebula/Server/deploy && docker compose logs --since 24h coturn | grep -E 'new,|peer usage'`
  shows each allocation and how many bytes it relayed (`rb`, `sb`); `docker stats --no-stream` the
  current traffic; the instance's NetworkOut in CloudWatch the totals (AWS bills outgoing traffic beyond
  the free 100 GB a month).
- **Switching the relay off quickly** (for example if AWS reports abuse):

  ```bash
  cd ~/nebula/Server/deploy && echo 'TURN_URLS=' >> .env && docker compose up -d party && docker compose stop coturn
  ```

  The server then hands out STUN only, and coturn is stopped (parties on a direct connection are not
  affected). Removing the three security-group rules closes it from outside as well. To turn it back on,
  delete the `TURN_URLS=` line and run `docker compose up -d`.

## Notes

- **One instance only.** Rooms are in memory; never run two copies of `party`.
- **Privacy.** The server's STUN list still names Cloudflare's and Google's public STUN servers (the
  default in `signal.ts`); coturn answers STUN on 3478 as well. Using only our own would need `signal.ts`
  to combine a custom STUN list with the TURN credential (today `ICE_SERVERS` replaces both).
- **The secret** is on coturn's command line, so it shows in `docker inspect` and `ps` on the server.
- **No TLS for TURN.** What is relayed is already encrypted end to end by WebRTC; TURN over TLS on 443
  would only help networks that block everything but https, and 443 belongs to Caddy.
