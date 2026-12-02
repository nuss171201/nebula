// Checks a running party server from anywhere: joins a made-up room the way the app does, prints
// the STUN/TURN list the server hands out, and the command that tests the TURN relay with it.
//
//   deno run --allow-net Server/deploy/check.ts https://party.shivammehta.dev
//   deno run --allow-net Server/deploy/check.ts http://127.0.0.1:8787      (a local copy)
//
// Exits 1 if the server cannot be reached or hands out no TURN credential.

const base = new URL(Deno.args[0] ?? "https://party.shivammehta.dev");
const socketURL = new URL("/ws", base);
socketURL.protocol = base.protocol === "http:" ? "ws:" : "wss:";

const health = await fetch(new URL("/healthz", base)).then((response) => response.text()).catch((error) => `${error}`);
console.log(`healthz: ${health.trim()}`);

const room = [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
type IceServer = { urls: string[]; username?: string; credential?: string };

const ice = await new Promise<IceServer[]>((resolve, reject) => {
  const socket = new WebSocket(socketURL);
  const timer = setTimeout(() => reject(new Error(`no answer from ${socketURL} in 10 s`)), 10_000);
  socket.onopen = () => socket.send(JSON.stringify({ t: "join", room, peer: "check" }));
  socket.onerror = () => reject(new Error(`could not connect to ${socketURL}`));
  socket.onmessage = (event) => {
    const frame = JSON.parse(String(event.data));
    if (frame.t !== "joined") return reject(new Error(`unexpected answer: ${event.data}`));
    clearTimeout(timer);
    socket.send(JSON.stringify({ t: "leave" }));
    socket.close();
    resolve(frame.ice);
  };
}).catch((error) => {
  console.error(`${error.message ?? error}`);
  Deno.exit(1);
});

console.log(`websocket: joined a room at ${socketURL}`);
console.log(JSON.stringify(ice, null, 2));

const turn = ice.find((server) => server.urls.some((url) => url.startsWith("turn")) && server.username);
if (!turn) {
  console.error("No TURN server in the list: TURN_URLS / TURN_SECRET are not set where the server runs.");
  Deno.exit(1);
}
const expires = new Date(Number(turn.username) * 1000).toISOString();
const host = new URL(turn.urls[0].replace(/^turns?:/, "turn://")).hostname;
console.log(`\nTURN credential valid until ${expires}. To test the relay (two allocations sending to each other):`);
console.log(`docker run --rm --entrypoint turnutils_uclient coturn/coturn:4.9 -y -n 10 -u '${turn.username}' -w '${turn.credential}' ${host}`);
console.log("Add -t to try TCP instead of UDP.");
