# BOSS KEY: Slack Off Together

> You don't work. You pretend to work.

A first-person office stealth game for 1 to 6 players, written in **TypeScript + Three.js**. Goof off all day without the boss noticing: listen for the door and the footsteps, then hit **SPACE** to swap your game for a spreadsheet in time. It runs in the browser, and as an Electron app with Steam multiplayer.

![The lobby, where the team meets before the day starts](docs/img/lobby.jpg)

| The office | The boss on patrol |
|---|---|
| ![Open-plan office with desks and coworkers](docs/img/office.jpg) | ![The boss leaving his room](docs/img/boss-patrol.jpg) |

**Status:** in development, not released. The game text, code comments and internal docs are in Portuguese ([README em português](README.pt-BR.md)). Solo project, built with an AI-assisted workflow (Claude Code).

## Run it

Requires Node 24 (the tests run TypeScript directly).

```bash
npm install
npm run dev      # http://localhost:5173
```

**Multiplayer without Steam:** open two tabs, choose *Criar sala* (create room) in one, and *Entrar com código* (join with code) in the other.

Controls: **WASD** and mouse to move and look, **click / E** to interact, **SPACE** to hide your screen, **TAB** for help.

## How it works

```mermaid
flowchart LR
  Game["Game loop<br/>day, boss AI, missions"] <--> Multi["Multi<br/>replication"]
  Multi <--> Protocol["Protocol<br/>typed messages"]
  Protocol <--> T{{"Transport + Lobby<br/>interfaces"}}
  T --- Local["LocalLobby<br/>BroadcastChannel"]
  T --- Steam["SteamLobby<br/>Electron bridge, Steam P2P"]
```

**One network interface, two backends.** The game only sees the `Lobby` and `Transport` interfaces. In the browser, rooms run over `BroadcastChannel`, so multiplayer can be developed and tested with no Steam client. On desktop, the same calls go through an Electron bridge to Steam P2P.

**The host decides the shared world.** The boss, the clock, the day's events, missions, items and purchases live on the host. Clients ask, and the host validates and answers. Each player simulates their own movement and meters, so input never waits for the network.

**Small, smooth updates.** Clients send their state 20 times per second and the host sends snapshots at 15 Hz. Positions are rounded to centimetres and angles to milliradians. Remote players are drawn 100 ms in the past, interpolated between received states. Events use reliable delivery; state that gets replaced anyway does not. Every state carries its day number, so late packets from yesterday are dropped.

**Boss AI.** A state machine (patrol, suspicious, checking screens, chasing and so on) with a vision cone, hearing, and A* pathfinding on a 0.5 m grid with line-of-sight smoothing.

**Generated content.** The office and its textures are built in code, and all audio is synthesized with Web Audio.

### Known trade-offs

- **No cheat protection.** The host trusts the meters each client reports. That is fine for a co-op game among friends, and wrong for a competitive one.
- **No host migration.** If the host leaves, the session ends.
- **`src/game/Game.ts` is too big** (over 4,000 lines). It grew with the prototype; the next step is to split the day flow from the player interactions.

## Where to look

| Path | What is there |
|---|---|
| `src/net/` | Message types, codec, and the two lobby/transport backends |
| `src/game/Multi.ts` | Replication, interpolation and host-side handling of requests |
| `src/game/Boss.ts` | Boss state machine and senses |
| `src/world/Nav.ts` | Pathfinding |
| `src/core/liveTexture.ts` | Fix for a canvas-upload stall that froze frames for about 20 ms |
| `src/balance.ts` | Every gameplay number in one place |

## Tests

| Command | What it checks |
|---|---|
| `npm test` | Game balance rules, message codec, and the join, leave and delivery rules of both room types. The Steam bridge is faked in memory. |
| `npm run typecheck` | Strict TypeScript |
| `npm run mptest` | Real multiplayer sessions in headless Chrome, with several players in one page |
| `npm run mpsoak` | Bots play full days while a judge compares every client with the host |
| `npm run tour` | Screenshots of the key moments |

CI runs the type check, `npm test` and the production build. The Chrome-based checks run locally.
