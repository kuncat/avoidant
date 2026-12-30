# Avoidant

## Developing

### Prerequisites

WebAssembly compilation target

```sh
rustup target add wasm32-unknown-unknown
```

wasm-pack

```sh
cargo install wasm-pack
```

Nightly Rust toolchain (required for WebAssembly threads via wasm-bindgen-rayon)

```sh
rustup toolchain install nightly --component rust-src --target wasm32-unknown-unknown
```

On static hosting, ensure cross-origin isolation headers (for browser WebAssembly threads):
`Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp`

### Running

Install dependencies with `npm install` then start a development server:

```sh
npm run dev

# or start the server and open the app in a new browser tab
npm run dev -- --open
```

## Building

### WASM

```
npm run build:wasm
```

### App

```sh
npm run build
```

You can preview the production build with `npm run preview`.

## Testing

### WASM Headless Browser test

```
cd crates/game && wasm-pack test --headless --firefox
```

### Apple TV map generator

`crates/apple` is the C boundary the Apple TV app (`kuncat.com/tv/apple`) links: the same map
generator, asked for a catalog map by name. `just apple::check` formats, lints and tests it on
any host; on a Mac, `just apple::xcframework` builds
`../kuncat.com/tv/apple/Vendor/AvoidantEngine.xcframework`.

`src/lib/stage/stage-cases.json` is what the shared screen's logic answers for fixed inputs;
the Apple TV app's Swift twin is tested against a copy. After changing that logic, rewrite it:
`STAGE_CASES=write npx vitest --run src/lib/stage/stage-cases.test.ts`.

## Multiplayer

The existing New Game menu offers Solo, Collaborative and Territory. All
multiplayer modes require a Kuncat account and use the trusted Rust authority.
Collaborative games share reveals and a team score; territory use their
respective competitive rules. Invitations join through the same menu and login flow.
Solo stays local and does not require an account. Iroh transport and peer host/join APIs have been removed.

See [the implementation plan](docs/multiplayer-plan.md) for rules, identity and
architecture diagrams, and [the server guide](server/README.md) for deployment.
The component's optional `competitive` configuration supplies the server URL and
Kuncat account client for all multiplayer modes. Without configuration,
multiplayer controls remain disabled. The sibling website configures shared OIDC;
the sibling infra repository provisions identity, database and Workers.

```sh
npm ci
npm --prefix server ci
npm run dev:multiplayer -- --host
```

The local launcher supplies test accounts to the ordinary menu. Production builds
exclude that adapter. Open the printed player URLs, choose New Game and a mode,
then share the invitation link. No cloud provisioning is needed for local play.

```sh
cargo test -p avoidant --lib
cargo test -p avoidant-competitive
npm --prefix server test
```

The shared menu uses DaisyUI 5 with Tailwind 4. Consumers of the Svelte package
must install `daisyui` and enable its Tailwind plugin (themes `winter` and `night`),
as configured in `src/app.css` and the sibling games site's stylesheet.

## Client package and embedding

`@kuncat/avoidant` provides one Svelte client package for embedders. Matchmaking
integration does not require a separate package edition.

`AvoidantGame` accepts optional integration props: `competitive` supplies the
multiplayer endpoint and account adapter, `accountClient` supports account access,
`plansUrl` supplies the subscription destination, and `menuFooter` supplies footer
content. The optional `matchmaking` snippet is rendered on the Join screen when
competitive play is configured. It receives the current locale and a function that
joins a game by its id or invitation, so embedders can supply their own open-game
browser. The optional `joinBadge` snippet is rendered inside the Join Game button,
for example a count of open games, and receives the current locale. The standalone
app currently supplies neither snippet.

The npm archive contains the client `dist`, including generated WASM and translations.
It does not contain or deploy the multiplayer Worker in `server/`. Hosting public
rooms requires a compatible multiplayer server with discovery support and configured
services. The current server implementation also imports shared modules outside
this repository; installing the client package alone does not provide a complete
standalone server deployment.

## TV spectators

`AvoidantSpectator` renders an existing match with a `SpectatorSession` capability.
The Games launcher offers “Watch a game”: entering an active sharing code obtains
that session without host approval. The existing “Scan to host” QR flow remains
available for creating a game from a phone. Anyone with a sharing code can join or
watch. `POST /pair` accepts `{code}` and returns `{id,capability}`; attempts are
limited to 60 per IP/hour. Display credentials expire after 24 hours or room cleanup.
Four active spectator sockets are allowed per match, with separate pending-ticket
capacity for players. Reconnects reuse the credential and replace the old display
socket. Up to 128 credentials are retained, pruning the oldest inactive credentials.
The server enforces read-only sockets independently of UI controls. Spectators
receive the same redacted snapshot as players and do not consume player seats.
A screen with its own sign-in hosts instead: it creates the match with `hostOnly`, then
renders `AvoidantSpectator` with a `HostSession` (`host`) in place of `spectator`. The
component reports `MatchProgress` through `onprogress` and exposes `start()` and `again()`
for the screen's own controls. Players see Play again beside Exit when a match ends.
A shared screen (`spectator` or `host`) is a broadcast, not a control surface:

- The camera is automatic (`src/lib/stage/director.ts`). It opens on the whole map, circling
  it; goes to each play, framed to hold every cell that opened; stays while further plays land
  inside the picture; leaves at once for a void; after a quiet spell shows where rival
  territories meet or numbers border unopened ground; then pulls back. Moves are damped and a
  long move pulls back and goes around the map. Nothing on the screen steers it.
- Commentary (`src/lib/stage/commentary.ts`) captions each play, one line at a time, most
  important first, and reads it aloud through the `voice` the host page passes
  (`{ speak(text, locale), cancel() }`). Without a `voice` there are captions only.
- The picture (`StageScene.svelte`) is drawn for TV chips: one opaque pass with color worked
  out per vertex, void counts as one mesh cut from one picture of the digits, territory
  patterns read from a texture, and no per-frame sorting. Each match's map is cut to
  `STAGE_TRIANGLES` (`src/lib/stage/budget.ts`); every multiplayer map fits at the finest cut.
  On the Google TV Streamer at 1920 by 1080 with antialiasing, all eight 320-cell shapes run
  at 60 frames a second (the phone's renderer, turned at the same rate there: 6). A 5,000-cell
  map, the most single-player setup allows, runs at 60 at the coarsest cut.

To measure it, build the scripted-match fixture (`VITE_STAGE_FIXTURE=1 npx vite build`; the
page is empty in any other build) and run `node server/tests/stage-fixture.mjs` for a desktop
browser or `node server/tests/stage-device.mjs` for the TV app's web view on a device. Both
state the variables they need.

`CompetitiveConfig.tvPair` links a phone-created match to a pending TV display.
The normal game menu hides solo mode during this setup.

With the Games dependencies installed, run `node server/tests/tv-browser.mjs` after
building the server and updating the bundled website package to test a TV and two
phones. This test uses only local test accounts, never production authentication.
