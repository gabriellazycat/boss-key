// Network layer: the wire codec, plus the lobby/transport contract that the browser room (BroadcastChannel) and the
// Steam room (P2P bridge) must both honour. No browser and no Steam needed: the bridge is faked in memory.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer, type ViteDevServer } from 'vite';

type Any = any;
let vite: ViteDevServer;
let P: Any, L: Any, Local: Any, Steam: Any;

before(async () => {
  // the modules are written for the browser; these two globals are all the network layer touches
  Object.assign(globalThis, { window: globalThis, location: { search: '' } });
  // src/ uses bundler-style imports, so load it through the project's own Vite instead of plain Node
  vite = await createServer({ server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', optimizeDeps: { noDiscovery: true }, logLevel: 'error' });
  P = await vite.ssrLoadModule('/src/net/Protocol.ts');
  L = await vite.ssrLoadModule('/src/net/Lobby.ts');
  Local = await vite.ssrLoadModule('/src/net/LocalLobby.ts');
  Steam = await vite.ssrLoadModule('/src/net/SteamLobby.ts');
});
after(() => vite.close());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => boolean, what: string, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(5)) if (ok()) return;
  assert.fail(`timed out waiting for: ${what}`);
}
const meta = (name: string, version = L.NET_VERSION) => ({ name, look: {}, ready: false, version });
let rooms = 0;
const roomCode = () => `T${process.pid}${rooms++}`.toUpperCase();

// ---- codec

test('quantization keeps positions within 0.5 cm and angles within 0.5 mrad', () => {
  for (let v = -60; v <= 60; v += 0.0137) {
    assert.ok(Number.isInteger(P.q(v)) && Number.isInteger(P.qa(v)));
    assert.ok(Math.abs(P.dq(P.q(v)) - v) <= 0.005 + 1e-9, `position ${v}`);
    assert.ok(Math.abs(P.dqa(P.qa(v)) - v) <= 0.0005 + 1e-9, `angle ${v}`);
  }
});

test('messages survive encode → decode', () => {
  const me = [120, -340, 1571, 0, 1, 0, null, 0, 0, 0, 12, 30, 'coffee', 'normal', 0, 1, 0];
  for (const m of [
    { t: 'in', d: 2, s: me },
    { t: 'snap', clock: 61.5, d: 2, p: { a: me }, b: [['chefe', 1, 10, 20, 0, 'normal', 0, 'patrol']], ev: [100, -1, 0, 0, 0, 0, 0, 0, 0, 0] },
    { t: 'fired', id: 'zé "aspas"', b: 'chefe', why: 'flagrante ☕' },
  ])
    assert.deepEqual(P.decode(P.encode(m)), m);
});

test('decode returns null for anything that is not a message', () => {
  for (const bad of ['', '{', 'null', '0', '"in"', '[]', '{}', '{"t":1}', '{"t":null}']) assert.equal(P.decode(bad), null, bad);
});

// ---- browser room

test('browser room: both sides agree on members and on who hosts', async (t) => {
  const code = roomCode();
  const host = Local.hostLocal(code, meta('Ana'));
  t.after(() => host.leave());
  const guest = await Local.localProvider().joinByCode(` ${code.toLowerCase()} `, meta('Bia'));
  assert.notEqual(typeof guest, 'string', `join refused: ${guest}`);
  t.after(() => guest.leave());
  await until(() => host.members().length === 2 && guest.members().length === 2, 'two members on both sides');
  const view = (l: Any) => l.members().map((m: Any) => `${m.id}:${m.name}:${m.host}`).sort();
  assert.deepEqual(view(host), view(guest));
  assert.deepEqual(host.members().filter((m: Any) => m.host).map((m: Any) => m.name), ['Ana']);
});

test('browser room: messages wait for poll(), keep their order and reach only their target', async (t) => {
  const code = roomCode();
  const host = Local.hostLocal(code, meta('Ana'));
  const [b, c] = await Promise.all(['Bia', 'Caio'].map((n) => Local.localProvider().joinByCode(code, meta(n))));
  for (const l of [host, b, c]) t.after(() => l.leave());
  const got: Record<string, string[]> = { host: [], b: [], c: [] };
  for (const [k, l] of Object.entries({ host, b, c })) l.transport.onMessage((from: string, d: string) => got[k].push(`${from === host.transport.self ? 'host' : from}>${d}`));
  host.transport.broadcast('1', true);
  host.transport.send(b.transport.self, 'only-b', true);
  host.transport.broadcast('2', true);
  await sleep(80);
  assert.deepEqual(got, { host: [], b: [], c: [] }, 'nothing is delivered between frames');
  for (const l of [host, b, c]) l.transport.poll();
  assert.deepEqual(got, { host: [], b: ['host>1', 'host>only-b', 'host>2'], c: ['host>1', 'host>2'] });
});

test('browser room: leaving notifies the others', async (t) => {
  const code = roomCode();
  const host = Local.hostLocal(code, meta('Ana'));
  t.after(() => host.leave());
  const guest = await Local.localProvider().joinByCode(code, meta('Bia'));
  await until(() => host.members().length === 2, 'guest seen by host');
  const left: string[] = [];
  host.transport.onPeerLeft((p: string) => left.push(p));
  guest.leave();
  await until(() => left.length > 0, 'peer-left');
  assert.deepEqual(left, [guest.transport.self]);
  assert.equal(host.members().length, 1);
});

test('browser room: refuses a missing room, another version, a day in progress and a full room', async (t) => {
  const join = (code: string) => Local.localProvider().joinByCode(code, meta('Bia'));
  assert.equal(await join(roomCode()), 'not-found');

  const old = roomCode();
  const oldHost = Local.hostLocal(old, meta('Ana', '0.0.1'));
  t.after(() => oldHost.leave());
  assert.equal(await join(old), 'version');

  const busy = roomCode();
  const busyHost = Local.hostLocal(busy, meta('Ana'));
  t.after(() => busyHost.leave());
  busyHost.setJoinable(false);
  assert.equal(await join(busy), 'in-day');

  const full = roomCode();
  const fullHost = Local.hostLocal(full, meta('Ana'));
  t.after(() => fullHost.leave());
  const guests = await Promise.all(Array.from({ length: L.MAX_PLAYERS - 1 }, () => join(full)));
  for (const g of guests) {
    assert.notEqual(typeof g, 'string', `join refused: ${g}`);
    t.after(() => g.leave());
  }
  assert.equal(await join(full), 'full');
});

// ---- Steam room, over an in-memory stand-in for the `window.steam` bridge

class FakeSteam {
  lobbies = new Map<string, { members: string[]; data: Map<string, string> }>();
  inbox = new Map<string, [string, string][]>();
  sent: { from: string; to: string; data: string; reliable: boolean }[] = [];
  private listeners: [string, (id: string) => void][] = [];
  private changed(id: string) {
    for (const [ev, cb] of this.listeners) if (ev === 'members') cb(id);
  }
  client(selfId: string, name: string): Any {
    this.inbox.set(selfId, []);
    return {
      available: true,
      selfId,
      name,
      createLobby: async () => {
        const id = String(10_000_000_000 + this.lobbies.size);
        this.lobbies.set(id, { members: [selfId], data: new Map() });
        return id;
      },
      joinLobby: async (id: string) => {
        const l = this.lobbies.get(id);
        if (!l) return { ok: false, error: 'gone' };
        l.members.push(selfId);
        this.changed(id);
        return { ok: true, id };
      },
      findLobby: async (game: string, code: string) => [...this.lobbies].find(([, l]) => l.data.get('game') === game && l.data.get('code') === code)?.[0] ?? null,
      leaveLobby: (id: string) => {
        const l = this.lobbies.get(id)!;
        l.members = l.members.filter((m) => m !== selfId);
        this.changed(id);
      },
      members: (id: string) => {
        const l = this.lobbies.get(id);
        return l ? { owner: l.members[0], members: [...l.members], limit: L.MAX_PLAYERS } : null;
      },
      getData: (id: string, k: string) => this.lobbies.get(id)?.data.get(k) ?? null,
      setData: (id: string, k: string, v: string) => !!this.lobbies.get(id)?.data.set(k, v),
      setJoinable: () => {},
      openInvite: () => {},
      send: (to: string, data: string, reliable: boolean) => {
        this.sent.push({ from: selfId, to, data, reliable });
        this.inbox.get(to)?.push([selfId, data]);
      },
      poll: () => this.inbox.get(selfId)!.splice(0),
      on: (ev: string, cb: (id: string) => void) => this.listeners.push([ev, cb]),
    };
  }
}

const provider = (bridge: Any) => {
  (globalThis as Any).steam = bridge;
  return Steam.steamProvider();
};

async function steamPair(t: Any) {
  const net = new FakeSteam();
  const host = await provider(net.client('1', 'Ana')).create(meta('Ana'));
  const frame = setInterval(() => host.transport.poll(), 5); // the host's game loop
  t.after(() => (clearInterval(frame), host.leave()));
  const guest = await provider(net.client('2', 'Bia')).joinByCode(host.code, meta('Bia'));
  assert.notEqual(typeof guest, 'string', `join refused: ${guest}`);
  t.after(() => guest.leave());
  await until(() => host.members().length === 2, 'host knows the guest');
  clearInterval(frame);
  return { net, host, guest };
}

test('Steam room: the join handshake gives both sides the same members', async (t) => {
  const { host, guest } = await steamPair(t);
  const view = (l: Any) => l.members().map((m: Any) => `${m.id}:${m.name}:${m.host}`).sort();
  assert.deepEqual(view(host), ['1:Ana:true', '2:Bia:false']);
  assert.deepEqual(view(guest), view(host));
  assert.ok(host.isHost && !guest.isHost);
});

test('Steam room: messages that arrive before the game subscribes are kept, in order', async (t) => {
  const { host, guest } = await steamPair(t);
  host.transport.broadcast('1', true);
  host.transport.send('2', '2', true);
  guest.transport.poll();
  const got: string[] = [];
  guest.transport.onMessage((_: string, d: string) => got.push(d));
  host.transport.broadcast('3', false);
  guest.transport.poll();
  assert.deepEqual(got, ['1', '2', '3']);
});

test('Steam room: control packets and strangers never reach the game', async (t) => {
  const { net, host, guest } = await steamPair(t);
  const got: string[] = [];
  host.transport.onMessage((_: string, d: string) => got.push(d));
  guest.setMeta({ ready: true });
  guest.transport.send('1', '\u0001M{broken json', true);
  net.client('99', 'Stranger').send('1', 'let me in', true);
  guest.transport.send('1', 'hi', true);
  host.transport.poll();
  assert.deepEqual(got, ['hi']);
  assert.equal(host.members().find((m: Any) => m.id === '2').ready, true, 'the metadata itself was applied');
});

test('Steam room: the reliable flag reaches the bridge', async (t) => {
  const { net, guest } = await steamPair(t);
  guest.transport.send('1', 'event', true);
  guest.transport.broadcast('snapshot', false);
  assert.deepEqual(net.sent.slice(-2).map((m) => [m.data, m.reliable]), [['event', true], ['snapshot', false]]);
});

test('Steam room: a refused guest is told why and does not stay in the lobby', async (t) => {
  const net = new FakeSteam();
  const host = await provider(net.client('1', 'Ana')).create(meta('Ana'));
  t.after(() => host.leave());
  const [lobby] = net.lobbies.values();
  const join = () => provider(net.client('2', 'Bia')).joinByCode(host.code, meta('Bia'));
  const refused = async (why: string) => {
    assert.equal(await join(), why);
    assert.ok(!lobby.members.includes('2'), `${why}: guest left behind`);
  };
  assert.equal(await provider(net.client('2', 'Bia')).joinByCode('NOPE', meta('Bia')), 'not-found');

  lobby.data.set('v', '0.0.1');
  await refused('version');
  lobby.data.set('v', L.NET_VERSION);

  host.setJoinable(false);
  await refused('in-day');
  host.setJoinable(true);

  lobby.members.push(...Array.from({ length: L.MAX_PLAYERS - 1 }, (_, i) => `x${i}`));
  await refused('full');
});
