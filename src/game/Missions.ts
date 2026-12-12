import * as THREE from 'three';
import { BIG_MISSIONS, MISSIONS, type BigMissionId, type MissionFamily } from '../balance';
import { W, bossW, LOBBY_DZ } from '../world/Office';
import type { Interactable } from './Player';
import type { Worker } from './Worker';
import type { Game } from './Game';
import type { MItem } from './Items';

/** Lugar para revistar (chaves extras, partes da senha do PC). */
interface Spot {
  name: string;
  /** Onde se fica de pé para revistar e onde o marcador aparece. */
  pos: THREE.Vector3;
  mark: THREE.Vector3;
}

/** Lugar de pôster: parede (ponto no mundo), virado para dentro da sala. */
interface PosterSpot {
  at: THREE.Vector3;
  yaw: number;
  stand: THREE.Vector3;
}

/** Relógio de parede (o do salão e, com 4+ jogadores, o do corredor) e onde mora o banquinho dele. */
interface ClockSpot {
  name: string;
  /** Onde o banquinho tem que ficar (embaixo do relógio). */
  at: THREE.Vector3;
  stoolHome: THREE.Vector3;
}

/** Perigo de uma frente, mostrado ANTES de fazer: 👁 fica à vista, 🔊 faz barulho. */
export type Risk = 'eye' | 'ear';

/**
 * Frente da missão do time (v0.12): uma coisa que dá para fazer AGORA, em paralelo com as outras. Quem começa vira o
 * dono (o nome aparece no post-it e no marcador dos colegas).
 */
export interface Front {
  key: string;
  icon: string;
  /** A ação, curta ("Revistar o casaco do cabideiro"). */
  action: string;
  pos: THREE.Vector3 | null;
  risk: Risk[];
  owner: Worker | null;
  /** Só esta pessoa pode fazer (ex.: comer o SEU salgadinho); null = qualquer um. */
  only?: Worker | null;
}

/** Na rede (host → todos), no snapshot. */
export interface MissionNet {
  b: number;
  s: number;
  d: 0 | 1;
  x: number;
  c: number;
  f: number;
  /** Donos das frentes: [chave, id de rede]. */
  o: [string, string][];
  /** Quem achou cada chave / parte da senha ('' = ninguém ainda). */
  fb: string[];
  /** Chaves giradas: segundos que faltam (décimos) e quem girou. */
  lk: number[];
  lb: string[];
  /** Pôsteres: estado de cada um e quem está segurando reto (bits). */
  ps: number[];
  ph: number;
  /** Vaquinha do salgadinho: quem pôs moedas, quem pegou o seu, quem já comeu. */
  pd: string[];
  gt: string[];
  at: string[];
  /** Relógios: etapa de cada um. */
  cs: number[];
}

/** No plano do dia: [missão, candidatos, lugares escondidos (chaves/partes), senha, pôsteres, jogadores]. */
export type MissionPlan = [number, number[], number[], string, number[], number];

const IDS: BigMissionId[] = ['grampeador', 'aquario', 'papel', 'salgadinho', 'lan', 'relogio', 'posteres'];
/** Flags do dia (bits): relógio já adiantado, salgadinho comprado, gaveta do chefe destrancada (aberta). */
const F = { clock: 4, bought: 8, drawer: 16 } as const;
const LETTER = 'ABCDEF';

/**
 * Missão grande do dia, do TIME (v0.12 "Missões do time"): cada missão tem frentes paralelas e um momento em que o
 * time precisa agir junto; quem enrola o chefe no papo (minigame de ritmo) abre a brecha. Cresce com quem joga:
 * - grampeador: revistar (as chaves extras) → girar TODAS as chaves da gaveta ao mesmo tempo (uma pessoa por chave)
 *   → esconder na sua mesa;
 * - aquário: carregar a dois (a quatro, com 4+) andando para o mesmo lado;
 * - papel: a senha vem em partes escondidas em lugares diferentes; quem digita só sabe a sua (o resto, por voz);
 * - salgadinho: vaquinha (cada um põe moedas) → um desce e compra um por pessoa → cada um pega o seu → todos comem;
 * - LAN: o abate só conta com o time inteiro na arena; cair com a tela escondida custa abate;
 * - relógio: alguém segura o banquinho enquanto o outro sobe (2 relógios com 4+);
 * - pôsteres: sempre em dupla — um segura reto (sintonizar), o outro cola.
 * Só o host decide; o convidado pede (`act` com `m:`) e segue o estado do snapshot. O solo é para testar: só sorteia
 * relógio, pôsteres e grampeador (1 chave).
 */
export class Missions {
  big: BigMissionId = 'grampeador';
  step = 0;
  done = false;
  private paid = false;
  /** Jogadores de hoje (decide a escala: chaves, partes, alças, relógios). */
  n = 1;
  /** Lugares candidatos de hoje, onde estão as chaves/partes e o que já foi revistado (bits). */
  cands: number[] = [];
  hide: number[] = [];
  searched = 0;
  /** Quem achou cada chave/parte. */
  foundBy: (Worker | null)[] = [];
  /** Senha do PC do chefe (papel de parede): 2 dígitos por parte (4 no solo). */
  code = '0000';
  /** Contador da etapa (abates do campeonato, pôsteres colados). */
  count = 0;
  flags = 0;
  /** Chaves da gaveta: até quando cada uma fica girada (tempo do jogo) e quem girou. */
  lockUntil: number[] = [];
  lockBy: (Worker | null)[] = [];
  /** Pôsteres de hoje: índices em `posterSpots` e o estado de cada um (0 nada, 1 torto, 2 colado). */
  posters: number[] = [];
  posterState: number[] = [];
  /** Pôsteres sendo segurados retos agora (bits; quem segura é o dono da frente `ph<k>`). */
  posterHeld = 0;
  private posterMeshes: THREE.Mesh[] = [];
  /** Quem deixou o pôster torto (leva a culpa se o chefe achar). */
  private posterBy: (Worker | null)[] = [];
  /** Vaquinha: quem pôs moedas, quem pegou o seu salgadinho, quem já comeu. */
  paidBy = new Set<Worker>();
  gotBy = new Set<Worker>();
  ateBy = new Set<Worker>();
  /** Relógios de hoje: etapa de cada um (0 pegar banquinho, 1 pôr embaixo, 2 adiantar, 3 devolver, 4 feito). */
  clockStep: number[] = [];
  private clock2: THREE.Group | null = null;
  /** Donos das frentes (quem começou por último). */
  owners = new Map<string, Worker>();
  /** Família de ontem (o sorteio não repete). */
  private lastFamily: MissionFamily | null = null;
  /** Meme no monitor do chefe (papel de parede feito). */
  private meme: THREE.Mesh | null = null;
  readonly spots: Spot[];
  readonly posterSpots: PosterSpot[];
  readonly clockSpots: ClockSpot[];
  /** Bancada da copa (destino do aquário). */
  readonly copaTarget = W(26.2, 10.55, 0.93);
  private readonly copaStand = W(26.2, 9.55);
  /** Gaveta trancada do chefe (no chão, na frente dela: fica atrás da escrivaninha, do lado do trono). */
  private readonly drawer = bossW(11.15, -1.55);
  /** Monitor do chefe: o PC se usa de trás da mesa, do lado do trono. */
  private readonly bossPc = bossW(9.0, -1.95);
  /** Balcão da lojinha do térreo (salgadinho). */
  private readonly counter = W(8.1, -27.3);

  constructor(private g: Game) {
    this.spots = [
      { name: 'casaco do cabideiro', pos: W(19.1, 9.5), mark: W(19.55, 9.1, 2.1) },
      { name: 'caixas do depósito', pos: W(21.1, -1.0), mark: W(21.9, -1.0, 1.3) },
      { name: 'geladeira da copa', pos: W(26.6, 9.55), mark: W(27.48, 9.55, 2.2) },
      { name: 'lixeira do corredor', pos: W(13.5, 6.6), mark: W(13.5, 5.95, 1.2) },
    ];
    const wall = (x: number, z: number, face: 1 | -1): PosterSpot => ({ at: W(x, z, 1.7), yaw: face > 0 ? Math.PI / 2 : -Math.PI / 2, stand: W(x + face * 0.9, z) });
    // paredes oeste e leste da sala dos jogadores, nos vãos entre as mesas (chega-se pelo corredor de trás)
    this.posterSpots = [wall(10.12, 12.05, 1), wall(19.88, 12.05, -1), wall(10.12, 16.9, 1), wall(19.88, 16.9, -1), wall(10.12, 9.4, 1)];
    this.clockSpots = [
      { name: 'relógio do corredor', at: W(21.95, 6.45), stoolHome: W(14.0, -1.0) },
      { name: 'relógio da sala', at: W(10.93, 16.0), stoolHome: W(16.0, -1.0) },
    ];
  }

  get spec() {
    return MISSIONS[this.big];
  }

  /** Alças do aquário de hoje (o grande, com 4+ jogadores, tem 4). */
  get handles() {
    return this.big === 'aquario' && this.n >= MISSIONS.bigAquarium ? 4 : 2;
  }

  /** Quantas chaves (grampeador) ou partes da senha (papel) hoje. */
  private get pieces() {
    return this.big === 'grampeador' ? MISSIONS.keys(this.n) : this.big === 'papel' ? MISSIONS.parts(this.n) : 0;
  }

  private humans() {
    const g = this.g;
    return g.net ? g.workers.filter((w) => w.isPlayer || w.remote) : [g.player];
  }
  private alive() {
    return this.humans().filter((w) => !w.fired);
  }

  // ------------------------------------------------------------------ sorteio (host)
  /** Host: sorteia a missão de hoje (sem repetir a família de ontem; o solo só as que funcionam sozinho). */
  roll(day: number, pool?: BigMissionId[]) {
    const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];
    if (day === 0) this.lastFamily = null;
    const ids = pool ?? (this.g.net ? BIG_MISSIONS : MISSIONS.solo);
    const fresh = ids.filter((id) => MISSIONS[id].family !== this.lastFamily);
    this.big = pick(fresh.length ? fresh : ids);
    this.lastFamily = MISSIONS[this.big].family;
    this.n = this.humans().length;
    const k = Math.max(1, MISSIONS.keys(this.n));
    const all = this.spots.map((_, i) => i).sort(() => Math.random() - 0.5);
    this.cands = all.slice(0, Math.min(this.spots.length, k + 2)).sort((a, b) => a - b);
    this.hide = [...this.cands].sort(() => Math.random() - 0.5).slice(0, k);
    this.code = Array.from({ length: Math.max(4, 2 * MISSIONS.parts(this.n)) }, () => Math.floor(Math.random() * 10)).join('');
    this.posters = this.posterSpots.map((_, i) => i).sort(() => Math.random() - 0.5).slice(0, MISSIONS.posters);
    this.begin();
  }

  plan(): MissionPlan {
    return [IDS.indexOf(this.big), this.cands, this.hide, this.code, this.posters, this.n];
  }

  applyPlan(p: MissionPlan) {
    this.big = IDS[p[0]] ?? 'grampeador';
    this.cands = p[1] ?? [];
    this.hide = p[2] ?? [];
    this.code = p[3] ?? '0000';
    this.posters = p[4] ?? [];
    this.n = p[5] ?? this.humans().length;
    this.begin();
  }

  /** Começa o dia da missão: zera as etapas e põe os itens no lugar. */
  private begin() {
    this.step = 0;
    this.done = false;
    this.paid = false;
    this.searched = 0;
    this.count = 0;
    this.flags = 0;
    this.owners.clear();
    // o plano guarda os esconderijos de máx(2, N÷2) peças para qualquer missão (o teste troca a missão e chama begin)
    const pieces = Math.min(this.pieces, this.hide.length);
    this.foundBy = Array.from({ length: pieces }, () => null);
    this.lockUntil = Array.from({ length: this.big === 'grampeador' ? pieces : 0 }, () => -99);
    this.lockBy = this.lockUntil.map(() => null);
    this.paidBy.clear();
    this.gotBy.clear();
    this.ateBy.clear();
    this.posterHeld = 0;
    this.clockApplied = 0;
    const g = this.g;
    this.meme?.removeFromParent();
    this.meme = null;
    for (const m of this.posterMeshes) m.removeFromParent();
    this.posterMeshes = [];
    const nPost = this.big === 'posteres' ? this.posters.length : 0;
    this.posterState = Array.from({ length: nPost }, () => 0);
    this.posterBy = Array.from({ length: nPost }, () => null);
    const nClocks = this.big === 'relogio' ? MISSIONS.clocks(this.n) : 0;
    this.clockStep = Array.from({ length: nClocks }, () => 0);
    this.clock2?.removeFromParent();
    this.clock2 = null;
    const spawn: Parameters<Game['items']['reset']>[0] = [];
    if (this.big === 'grampeador') spawn.push({ id: 'gramp', kind: 'grampeador', at: g.office.P.bossDrawer.clone() });
    if (this.big === 'aquario') spawn.push({ id: 'aqua', kind: 'aquario', at: g.office.aquariumStand.clone(), yaw: Math.PI });
    for (let c = 0; c < nClocks; c++) spawn.push({ id: `banco${c}`, kind: 'banquinho', at: this.clockSpots[c].stoolHome.clone() });
    g.items.reset(spawn);
    // o grampeador começa trancado na gaveta (aparece quando alguém abre)
    const gr = g.items.get('gramp');
    if (gr) gr.status = 'done';
    if (this.handles > 2) g.items.get('aqua')?.mesh.scale.setScalar(1.45);
    if (nClocks > 1) this.clock2 = makeClock(g, this.clockSpots[1].at);
    if (this.big === 'posteres')
      this.posters.forEach((i) => {
        const s = this.posterSpots[i];
        const m = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.85), new THREE.MeshStandardMaterial({ map: posterTex(i), roughness: 0.8 }));
        m.position.copy(s.at);
        m.rotation.y = s.yaw;
        m.visible = false;
        g.r.scene.add(m);
        this.posterMeshes.push(m);
      });
  }

  // ------------------------------------------------------------------ frentes (o que dá para fazer agora)
  /** Nome curto de quem: "você" para o jogador local. */
  who(w: Worker | null | undefined) {
    if (!w) return '';
    return w === this.g.player ? 'você' : w.name;
  }

  /** Quem é cada pedaço ("chave 2", "parte B"). */
  private pieceName(k: number) {
    return this.big === 'grampeador' ? `chave ${k + 1}` : `parte ${LETTER[k]}`;
  }

  private ownerOf(key: string) {
    return this.owners.get(key) ?? null;
  }

  /** As frentes abertas agora (iguais para todos; cada um vê o dono de cada uma). */
  fronts(): Front[] {
    if (this.done) return [];
    const g = this.g;
    const out: Front[] = [];
    const f = (key: string, icon: string, action: string, pos: THREE.Vector3 | null, risk: Risk[], owner: Worker | null = this.ownerOf(key), only: Worker | null = null) =>
      out.push({ key, icon, action, pos, risk, owner, only });
    const lock = g.surv.lockStep(this.big);
    const lockOpen = lock && !lock.solved && this.step >= lock.at;
    const searchFronts = () => {
      for (const i of this.cands) if (!(this.searched & (1 << i))) f(`s${i}`, '🔎', `Revistar ${this.spots[i].name}`, this.spots[i].pos, ['eye']);
    };
    const doorFront = () => {
      const m = g.surv.codeMarkers()[0];
      f('porta', '🔒', 'Achar o código da porta do chefe', m?.pos ?? null, ['eye']);
    };
    switch (this.big) {
      case 'grampeador': {
        if (this.step === 0) searchFronts();
        else if (this.step === 1) {
          if (lockOpen) doorFront();
          else if (!(this.flags & F.drawer))
            this.lockUntil.forEach((u, k) => f(`l${k}`, '🗝', `Girar a ${this.pieceName(k)} da gaveta do chefe`, this.drawer, ['eye', 'ear'], u > g.time ? this.lockBy[k] : this.ownerOf(`l${k}`)));
          else f('grab', '📎', 'Pegar o grampeador de ouro na gaveta', this.drawer, ['eye']);
        } else {
          const h = g.items.get('gramp')?.holders[0] ?? null;
          f('hide', '🗄', 'Esconder o grampeador na SUA mesa', h ? h.desk.standPos : null, ['eye'], h, h);
        }
        break;
      }
      case 'aquario': {
        const it = g.items.get('aqua');
        if (lockOpen) doorFront();
        else if (it) {
          const hs = it.status === 'held' ? it.holders : [];
          for (let k = 0; k < this.handles; k++) f(`a${k}`, '🐠', hs.length ? 'Pegar uma alça do aquário' : 'Pegar o aquário (uma alça cada)', it.pos, ['eye'], hs[k] ?? null);
          if (hs.length) f('deliver', '🍽', 'Levar o aquário até a bancada da copa', this.copaStand, ['eye', 'ear'], hs[0]);
        }
        break;
      }
      case 'papel':
        if (this.step === 0) searchFronts();
        else if (lockOpen) doorFront();
        else f('pc', '🖥', 'Digitar a senha no PC do chefe', this.bossPc, ['eye']);
        break;
      case 'salgadinho': {
        if (this.step === 0) {
          for (const w of this.alive()) if (!this.paidBy.has(w)) f(`pay-${w.name}`, '💰', 'Pôr moedas na vaquinha (sua mesa)', w.desk.standPos, [], w, w);
        } else if (this.step === 1) f('down', '⬇', 'Descer ao térreo pelo elevador', g.office.P.elevatorOut.clone(), ['eye']);
        else if (this.step === 2) f('buy', '🥨', `Comprar ${this.paidBy.size} salgadinhos no balcão`, this.counter, []);
        else if (this.step === 3) f('up', '⬆', 'Subir de volta ao 12º', g.office.lobby.elevMark.clone(), [], this.buyer);
        else {
          const buyer = this.buyer;
          for (const w of this.paidBy) {
            if (w.fired) continue;
            if (!this.gotBy.has(w)) f(`get-${w.name}`, '🥨', buyer ? `Pegar o seu salgadinho com ${this.who(buyer)}` : 'Pegar o seu salgadinho', buyer?.ball.pos ?? null, ['eye'], w, w);
            else if (!this.ateBy.has(w)) f(`eat-${w.name}`, '😋', 'Comer escondido na sua mesa', w.desk.standPos, ['ear'], w, w);
          }
        }
        break;
      }
      case 'lan':
        for (const w of this.alive()) if (!g.inArena(w)) f(`arena-${w.name}`, '🎮', 'Entrar na arena do Ball Ops (seu PC)', w.desk.standPos, ['eye'], w, w);
        if (!out.length) f('kills', '🎯', `Fazer abates em equipe (${this.count}/${this.lanGoal})`, null, ['eye']);
        break;
      case 'relogio':
        this.clockStep.forEach((st, c) => {
          const C = this.clockSpots[c];
          const it = g.items.get(`banco${c}`);
          const tag = this.clockStep.length > 1 ? ` (${C.name})` : '';
          if (st === 0) f(`c${c}`, '🪑', `Pegar o banquinho${tag}`, it?.pos ?? C.stoolHome, []);
          else if (st === 1) f(`c${c}`, '🪑', `Pôr o banquinho embaixo do ${C.name}`, C.at, ['eye'], it?.holders[0] ?? this.ownerOf(`c${c}`));
          else if (st === 2) {
            if (this.n > 1) f(`h${c}`, '🤲', `Segurar o banquinho do ${C.name}`, C.at, ['eye']);
            f(`c${c}`, '🕰', `Subir e adiantar o ${C.name}`, C.at, ['eye']);
          } else if (st === 3) f(`c${c}`, '↩', `Devolver o banquinho${tag}`, C.stoolHome, [], it?.holders[0] ?? this.ownerOf(`c${c}`));
        });
        break;
      case 'posteres':
        if (this.step === 0) f('roll', '🖼', 'Pegar o rolo de pôsteres na sua mesa', g.player.desk.standPos, []);
        else
          this.posters.forEach((i, k) => {
            if (this.posterState[k] === 2) return;
            const s = this.posterSpots[i];
            if (this.n > 1) f(`ph${k}`, '🤲', `Segurar o pôster ${k + 1} reto`, s.stand, ['eye']);
            f(`pg${k}`, '🖼', this.posterState[k] === 1 ? `Arrumar o pôster ${k + 1} torto` : `Colar o pôster ${k + 1}`, s.stand, ['eye']);
          });
        break;
    }
    return out;
  }

  /** Quem desceu para comprar (segura o saco de salgadinhos). */
  get buyer(): Worker | null {
    const it = this.g.items.get('salg');
    return it?.holders[0] ?? this.ownerOf('down') ?? this.ownerOf('buy');
  }

  /** Dependências que importam para quem está vendo ("a parte B está com Bruno"). */
  deps(): string[] {
    const g = this.g;
    const me = g.player;
    const out: string[] = [];
    if (this.big === 'grampeador' && this.step === 0 && this.pieces > 1) {
      const found = this.foundBy.filter(Boolean).length;
      out.push(`chaves achadas: ${found} de ${this.pieces}`);
    }
    if (this.big === 'grampeador' && this.step === 1 && !(this.flags & F.drawer) && this.lockUntil.length > 1) {
      const t = g.time;
      const turned = this.lockUntil.map((u, k) => (u > t ? `${this.pieceName(k)}: ${this.who(this.lockBy[k])}` : '')).filter(Boolean);
      out.push(turned.length ? `giradas agora: ${turned.join(' · ')}` : `${this.lockUntil.length} pessoas giram juntas (cada chave volta em ${MISSIONS.lockSync} s)`);
    }
    if (this.big === 'papel') {
      this.foundBy.forEach((w, k) => {
        if (!w) return;
        out.push(w === me ? `você tem a ${this.pieceName(k)}: <b>${this.part(k)}</b>` : `a ${this.pieceName(k)} está com ${w.name}`);
      });
      const missing = this.foundBy.filter((w) => !w).length;
      if (this.step === 0 && missing) out.push(`faltam ${missing} ${missing === 1 ? 'parte' : 'partes'} da senha`);
    }
    if (this.big === 'grampeador' && this.step === 2) {
      const h = g.items.get('gramp')?.holders[0];
      if (h && h !== me) out.push(`o grampeador está com ${h.name}`);
    }
    if (this.big === 'salgadinho') {
      if (this.step === 0) {
        const missing = this.alive().filter((w) => !this.paidBy.has(w));
        out.push(`vaquinha: ${this.paidBy.size} de ${this.alive().length}${missing.length ? ` · falta ${missing.map((w) => this.who(w)).join(', ')}` : ''}`);
      } else if (this.step >= 1 && this.step <= 3 && this.buyer && this.buyer !== me) out.push(`${this.buyer.name} foi buscar os salgadinhos`);
      else if (this.step === 4) out.push(`comeram: ${this.ateBy.size} de ${[...this.paidBy].filter((w) => !w.fired).length}`);
    }
    if (this.big === 'lan') {
      const al = this.alive();
      const out2 = al.filter((w) => !g.inArena(w));
      out.push(out2.length ? `na arena: ${al.length - out2.length} de ${al.length} · falta ${out2.map((w) => this.who(w)).join(', ')} (abate não conta)` : `todos na arena · ${this.count}/${this.lanGoal} abates`);
    }
    if (this.big === 'relogio')
      this.clockStep.forEach((st, c) => {
        if (st !== 2 || this.n <= 1) return;
        const h = this.ownerOf(`h${c}`);
        out.push(h ? `${this.who(h)} segura o banquinho do ${this.clockSpots[c].name}` : `ninguém segura o banquinho do ${this.clockSpots[c].name}: ele balança`);
      });
    if (this.big === 'posteres' && this.step === 1) {
      out.push(`colados: ${this.posterState.filter((x) => x === 2).length} de ${this.posters.length}`);
      if (this.n > 1)
        this.posters.forEach((_, k) => {
          const h = this.ownerOf(`ph${k}`);
          if (h && this.posterState[k] !== 2) out.push(`${this.who(h)} segura o pôster ${k + 1}`);
        });
    }
    return out;
  }

  /** Os 2 dígitos da parte `k` da senha (no solo, a senha inteira). */
  part(k: number) {
    const p = this.pieces;
    if (p <= 1) return this.code;
    return this.code.slice(k * 2, k * 2 + 2);
  }

  // ------------------------------------------------------------------ o que mostrar
  /** Subtarefas da missão grande: [texto, estado] — ✓ feita, ▸ a atual, ○ depois. */
  steps(): [string, 'ok' | 'now' | 'todo'][] {
    const list = this.labels();
    const lock = this.g.surv.lockStep(this.big);
    let cur = this.done ? 99 : this.stage();
    if (lock) {
      list.splice(lock.at, 0, lock.label);
      if (cur > lock.at || (cur === lock.at && lock.solved)) cur++;
    }
    return list.map((l, i): [string, 'ok' | 'now' | 'todo'] => [l, i < cur ? 'ok' : i === cur ? 'now' : 'todo']);
  }

  /** Etapa para a lista (o relógio anda pelo mais atrasado dos relógios). */
  private stage() {
    if (this.big === 'relogio') return Math.min(...this.clockStep, 4);
    if (this.big === 'grampeador' && this.step === 1 && this.flags & F.drawer) return 2;
    if (this.big === 'grampeador' && this.step === 2) return 3;
    if (this.big === 'lan') return this.alive().every((w) => this.g.inArena(w)) ? 1 : 0;
    return this.step;
  }

  private labels(): string[] {
    const P = this.pieces;
    switch (this.big) {
      case 'grampeador':
        return [P > 1 ? `achar as ${P} chaves extras` : 'achar a chave extra', P > 1 ? `girar as ${P} chaves JUNTOS` : 'destrancar a gaveta do chefe', 'pegar o grampeador', 'esconder na sua mesa'];
      case 'aquario':
        return [`pegar o aquário (${this.handles} alças)`, 'levar até a bancada da copa, andando juntos'];
      case 'papel':
        return [P > 1 ? `achar as ${P} partes da senha` : 'achar a senha do PC do chefe', 'trocar o papel de parede dele'];
      case 'salgadinho':
        return ['vaquinha: cada um põe moedas', 'descer ao térreo (elevador)', 'comprar um salgadinho por pessoa', 'subir de volta', 'cada um pega o seu e come escondido'];
      case 'lan':
        return ['o time todo na arena do Ball Ops', `fazer ${this.lanGoal} abates em equipe (${this.count}/${this.lanGoal})`];
      case 'relogio':
        return ['pegar o banquinho na copa', 'pôr o banquinho embaixo do relógio', this.n > 1 ? 'um segura o banquinho, o outro adianta' : 'adiantar o relógio', 'devolver o banquinho à copa'];
      case 'posteres':
        return ['pegar o rolo de pôsteres na sua mesa', `colar os pôsteres em dupla (${this.posterState.filter((x) => x === 2).length}/${this.posters.length})`];
    }
  }

  /** Subtarefas com o "onde ir e o que fazer" de cada uma (aba Objetivos do PC). */
  stepDetails(): { label: string; how: string; st: 'ok' | 'now' | 'todo' }[] {
    const how = this.hints();
    const lock = this.g.surv.lockStep(this.big);
    if (lock) how.splice(lock.at, 0, `A porta do chefe está trancada hoje. Revistar ${orList(this.g.surv.codeSpots.map((s) => s.name))} até achar o código (os lugares têm 🔒).`);
    return this.steps().map(([label, st], i) => ({ label, how: how[i] ?? '', st }));
  }

  private hints(): string[] {
    const spots = orList(this.cands.filter((i) => !(this.searched & (1 << i))).map((i) => this.spots[i].name));
    const bossRoom = 'Entre na sala do chefe quando ele estiver fora — ou com alguém enrolando ele no papo';
    const P = this.pieces;
    switch (this.big) {
      case 'grampeador':
        return [
          `Revistar ${spots}. Dá para dividir: cada um revista um lugar ao mesmo tempo.`,
          P > 1 ? `${bossRoom}. Cada chave é girada por uma pessoa (minigame da fechadura); todas têm que estar giradas AO MESMO TEMPO — cada uma volta sozinha em ${MISSIONS.lockSync} s. Contem até 3!` : `${bossRoom}, olhe para a gaveta (do lado do trono) e aperte <kbd>E</kbd>.`,
          'Aberta, pegue o grampeador com <kbd>E</kbd>.',
          'Leve até a SUA mesa e aperte <kbd>E</kbd>. Visto com ele: passe para um colega (botão direito).',
        ];
      case 'aquario':
        return [
          `${bossRoom}. Cada um pega uma alça (${this.handles}).`,
          'Andem para o MESMO lado: se cada um puxar para um canto, a água derrama (barulho e poça). Na bancada da copa, <kbd>E</kbd>.',
        ];
      case 'papel':
        return [
          P > 1 ? `Revistar ${spots}: cada parte da senha está num lugar. Quem acha só vê a SUA parte.` : `Revistar ${spots}: só um deles tem a senha.`,
          `${bossRoom}, aperte <kbd>E</kbd> no PC dele e digite a senha inteira${P > 1 ? ' (as partes dos colegas, eles falam)' : ''}.`,
        ];
      case 'salgadinho':
        return [
          'Cada um, na SUA mesa, em pé, olha a gaveta e aperta <kbd>E</kbd> para pôr moedas.',
          'Um desce pelo elevador. A cadeira dele fica vazia: um casaco do cabideiro ajuda.',
          'No térreo, o balcão da lojinha: um salgadinho para cada um que pôs moedas.',
          'Volte ao elevador do térreo e aperte <kbd>E</kbd> para subir.',
          'Cada um pega o seu com quem comprou (<kbd>E</kbd> perto dele) e come na própria mesa. Devagar: o CRUNCH chama atenção.',
        ];
      case 'lan':
        return [
          'Todo mundo sentado, aba Ball Ops aberta. Só conta abate com o time INTEIRO na arena.',
          'Chefe vindo: <kbd>ESPAÇO</kbd> esconde a tela, mas o seu boneco fica parado na arena e pode cair (−1 abate).',
        ];
      case 'relogio':
        return [
          'O banquinho fica na copa: pegue com <kbd>E</kbd>.',
          'Leve até embaixo do relógio e aperte <kbd>E</kbd>.',
          this.n > 1 ? 'Um aperta <kbd>E</kbd> para segurar o banquinho; o outro sobe e gira os ponteiros. Sem ninguém segurando, ele balança: o alvo diminui e errar faz barulho.' : 'Suba no banquinho com <kbd>E</kbd> e gire os ponteiros. Lá em cima você fica à vista do salão inteiro.',
          'Leve o banquinho de volta à copa e aperte <kbd>E</kbd>.',
        ];
      case 'posteres':
        return [
          'Na sua mesa, em pé, olhe para a gaveta e aperte <kbd>E</kbd>.',
          this.n > 1 ? 'Em dupla, nas paredes com 🖼: um SEGURA (mantém a agulha no sinal) e o outro COLA (alinha e alisa). Largou no meio, fica torto (e o chefe acha).' : 'Vá até as paredes com 🖼 e cole cada pôster. Sozinho ele balança muito.',
        ];
    }
  }

  get lanGoal() {
    return MISSIONS.lanKills(this.g.dayIndex, this.g.net ? Math.max(1, this.n) : 1);
  }

  /** Campeonato de hoje: o Ball Ops vira arena. */
  get lanOn() {
    return this.big === 'lan' && !this.done && this.g.phase === 'play';
  }

  /** Título e instrução da etapa atual (aba Objetivos). */
  stepText(): [string, string] {
    const S = this.spec;
    if (this.done) return [`✅ ${S.name}`, 'Missão do dia feita! Agora é fechar a <b>cota</b> e a ganância: as diversões em destaque.'];
    const now = this.steps().find((x) => x[1] === 'now');
    return [`${S.icon} ${S.name.toUpperCase()}`, `▸ <b>${now?.[0] ?? ''}</b>`];
  }

  /** Marcadores no mundo: todas as frentes, com o dono; a sua em destaque; feitas somem. */
  markers(): { pos: THREE.Vector3; icon: string; text: string; cls?: string }[] {
    if (this.done) return [];
    const g = this.g;
    const me = g.player.ball.pos;
    const out: { pos: THREE.Vector3; icon: string; text: string; cls?: string }[] = [];
    const seen = new Set<string>();
    for (const fr of this.fronts()) {
      if (!fr.pos) continue;
      if (fr.only && fr.only !== g.player) continue;
      // várias frentes no mesmo lugar (alças, chaves): um marcador só
      const at = fr.pos.clone();
      const id = `${Math.round(at.x * 2)}:${Math.round(at.z * 2)}:${fr.icon}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const mine = fr.owner === g.player;
      const owner = fr.owner && !mine ? ` · <b>${fr.owner.name}</b>` : fr.owner ? '' : ' · livre';
      const risk = fr.risk.map((r) => (r === 'eye' ? '👁' : '🔊')).join('');
      out.push({ pos: at.setY(Math.max(at.y, 1.9)), icon: fr.icon, text: `${fr.action}${owner}${risk ? ` ${risk}` : ''} · ${Math.round(me.distanceTo(fr.pos.clone().setY(0)))} m`, cls: mine ? 'mine' : fr.owner ? 'taken' : '' });
    }
    for (const it of g.items.list) {
      if (it.status !== 'rest' || it.pos.distanceTo(it.home) < 0.3) continue;
      out.push({ pos: it.pos.clone().setY(0.9), icon: '⚠', text: `largado aqui · ${Math.round(me.distanceTo(it.pos))} m` });
    }
    return out;
  }

  // ------------------------------------------------------------------ interações (jogador local)
  /** Começar uma frente: o seu nome nela (o host decide). */
  claim(key: string) {
    this.request(`m:claim:${key}`);
  }

  interactables(): Interactable[] {
    const g = this.g;
    if (g.player.fired || g.phase !== 'play' || this.done) return [];
    const list: Interactable[] = [];
    const me = g.player;
    const held = g.items.heldBy(me);
    const free = !g.pc.carrying && !held;
    const desk = me.desk.standPos;
    const drawer = g.office.bossDrawer;
    const req = (a: string) => () => this.request(`m:${a}`);
    const roomOk = g.surv.canEnterBossRoom();
    const search = (icon: string, what: string) => {
      for (const i of this.cands) {
        if (this.searched & (1 << i)) continue;
        const s = this.spots[i];
        list.push({
          id: `m-search${i}`, pos: s.pos, r: 1.5, hold: 0, prio: 1, claim: `s${i}`,
          mg: { kind: 'revirar', title: `🔎 Revistar: ${s.name}`, hint: `procurando ${what}`, opts: { found: this.hide.includes(i), icon } },
          label: `<kbd>E</kbd>🔎 Revistar ${s.name}`, hint: '👁 você fica parado e à toa enquanto procura',
          ok: () => free,
          act: (found) => this.request(found ? `m:found${i}` : `m:empty${i}`),
        });
      }
    };
    switch (this.big) {
      case 'grampeador':
        if (this.step === 0) search('🔑', this.pieces > 1 ? 'uma das chaves extras' : 'a chave extra');
        if (this.step === 1 && roomOk) {
          if (this.flags & F.drawer)
            list.push({ id: 'm-grab', pos: this.drawer, r: 1.4, hold: 0, prio: 2, obj: [drawer.gold], needView: true, label: '<kbd>E</kbd>📎 Pegar o grampeador de ouro', hint: '👁 com ele na mão, não deixe o chefe te ver', ok: () => free, act: req('grab') });
          else {
            // uma chave por pessoa: a que estiver livre (ou a que você já girou, para girar de novo)
            const t = g.time;
            const k0 = this.lockBy.findIndex((w, k) => w === me && this.lockUntil[k] > t);
            const k = k0 >= 0 ? k0 : this.lockUntil.findIndex((u) => u <= t);
            if (k >= 0)
              list.push({
                id: `m-lock${k}`, pos: this.drawer, r: 1.6, hold: 0, prio: 2, obj: drawer.front, needView: true, claim: `l${k}`,
                mg: { kind: 'fechadura', title: `🗝 Gaveta do chefe · ${this.pieceName(k)}`, hint: this.lockUntil.length > 1 ? `girem as ${this.lockUntil.length} juntos!` : 'a chave extra gira devagar…' },
                label: `<kbd>E</kbd>🗝 Girar a ${this.pieceName(k)} da gaveta`, hint: this.lockUntil.length > 1 ? `🔊 cada chave volta em ${MISSIONS.lockSync} s — todas giradas juntas abrem` : '🔊 faz um barulhinho',
                ok: () => free, act: req(`lock${k}`),
              });
          }
        }
        if (held?.kind === 'grampeador')
          list.push({ id: 'm-hide', pos: desk, r: 2.2, hold: 0, prio: 0, label: '<kbd>E</kbd>📎 Esconder o grampeador na sua gaveta', hint: 'missão do dia!', ok: () => true, act: req('hide') });
        break;
      case 'aquario': {
        const it = g.items.get('aqua');
        if (it && it.status === 'held' && it.holders.includes(me))
          list.push({ id: 'm-deliver', pos: this.copaStand, r: 1.6, hold: 0, prio: 3, label: '<kbd>E</kbd>🐠 Colocar o aquário na bancada', hint: 'missão do dia!', ok: () => true, act: req('deliver') });
        break;
      }
      case 'papel':
        if (this.step === 0) search('🔐', this.pieces > 1 ? 'uma parte da senha' : 'a senha do PC');
        if (this.step === 1 && roomOk) {
          const know = this.foundBy.map((w, k) => (w === me ? `${this.pieceName(k)}: ${this.part(k)}` : `${this.pieceName(k)}: com ${w?.name ?? '?'}`)).join(' · ');
          list.push({
            id: 'm-pc', pos: this.bossPc, r: 1.4, hold: 0, prio: 2, claim: 'pc',
            mg: { kind: 'digitar', title: '🖥 PC do chefe: senha', opts: { code: this.code, show: this.pieces > 1 ? know : `senha achada: ${this.code}` } },
            label: '<kbd>E</kbd>🖥 Entrar no PC do chefe', hint: '👁 troca o fundo por um meme', ok: () => free, act: req('pc'),
          });
        }
        break;
      case 'salgadinho': {
        if (this.step === 0 && !this.paidBy.has(me))
          list.push({ id: 'm-coins', pos: desk, r: 2.2, hold: 0, prio: 0, label: '<kbd>E</kbd>💰 Pôr moedas na vaquinha', hint: 'olhe para a gaveta (para o monitor você senta)', ok: () => free, act: req('coins') });
        const inCabin = g.office.inElevator(me.ball.pos);
        const inLobbyCabin = g.office.inLobbyCabin(me.ball.pos);
        if (this.step >= 1 && this.step <= 3 && inCabin) list.push({ id: 'm-down', pos: g.office.P.elevator, r: 2.6, hold: 0, prio: 3, claim: 'down', label: '<kbd>E</kbd>⬇ Descer ao térreo', hint: '👁 a sua cadeira fica vazia (casaco ajuda)', ok: () => true, act: () => g.rideMidday(true) });
        if (inLobbyCabin) list.push({ id: 'm-up', pos: g.office.P.elevator.clone().setZ(g.office.P.elevator.z + LOBBY_DZ), r: 2.6, hold: 0, prio: 3, label: '<kbd>E</kbd>⬆ Subir ao 12º', ok: () => true, act: () => g.rideMidday(false) });
        if (this.step === 2) {
          const n = Math.max(1, this.paidBy.size);
          list.push({ id: 'm-buy', pos: this.counter, r: 2.4, hold: 0, prio: 3, claim: 'buy', mg: { kind: 'balcao', title: `🥨 Lojinha do térreo · ${n} salgadinhos`, opts: { price: Math.round(MISSIONS.salgadinhoPrice * n * 100) / 100 } }, label: `<kbd>E</kbd>🥨 Comprar ${n} salgadinhos`, ok: () => free, act: req('buy') });
        }
        if (this.step === 4) {
          const buyer = this.buyer;
          if (this.paidBy.has(me) && !this.gotBy.has(me) && buyer && buyer !== me)
            list.push({ id: 'm-get', pos: buyer.ball.pos, r: 2.2, hold: 0, prio: 3, label: `<kbd>E</kbd>🥨 Pegar o seu salgadinho com ${buyer.name}`, hint: '👁 juntos com o saco na mão chamam atenção', ok: () => true, act: req('get') });
          if (this.gotBy.has(me) && !this.ateBy.has(me))
            list.push({ id: 'm-eat', pos: desk, r: 2.2, hold: 0, prio: 0, mg: { kind: 'comer', title: '🥨 Comer escondido', hint: 'devagar: CRUNCH chama atenção' }, label: '<kbd>E</kbd>🥨 Comer escondido na mesa', hint: '🔊 barulho', ok: () => true, act: (r) => this.request(r === 'barulho' ? 'm:eatLoud' : 'm:eat') });
        }
        break;
      }
      case 'lan':
        break;
      case 'relogio':
        this.clockStep.forEach((st, c) => {
          const C = this.clockSpots[c];
          if (st === 1 && held?.kind === 'banquinho' && held.id === `banco${c}`)
            list.push({ id: `m-stool${c}`, pos: C.at, r: 1.6, hold: 0, prio: 3, label: `<kbd>E</kbd>🪑 Pôr o banquinho embaixo do ${C.name}`, ok: () => true, act: req(`stool${c}`) });
          if (st === 2) {
            const holder = this.ownerOf(`h${c}`);
            if (this.n > 1 && holder !== me && !holder)
              list.push({ id: `m-shold${c}`, pos: C.at, r: 1.6, hold: 0, prio: 2, claim: `h${c}`, label: `<kbd>E</kbd>🤲 Segurar o banquinho do ${C.name}`, hint: '👁 fique parado aqui: sair solta o banquinho', ok: () => free, act: req(`shold${c}`) });
            if (holder !== me)
              list.push({
                id: `m-clock${c}`, pos: C.at, r: 1.6, hold: 0, prio: 3, claim: `c${c}`,
                mg: { kind: 'ponteiros', title: `🕰 Adiantar o ${C.name}`, hint: holder ? `${holder.name} segura o banquinho` : 'sem ninguém segurando, o banquinho balança', opts: { wobble: () => this.stoolWobble(c), onSlip: () => this.request(`m:slip${c}`) } },
                label: `<kbd>E</kbd>🕰 Subir e adiantar o ${C.name}`, hint: holder ? `👁 ${holder.name} segura` : '👁 🔊 sem ninguém segurando: balança e faz barulho', ok: () => free, act: req(`clock${c}`),
              });
          }
          if (st === 3 && held?.kind === 'banquinho' && held.id === `banco${c}`)
            list.push({ id: `m-return${c}`, pos: C.stoolHome, r: 1.8, hold: 0, prio: 3, label: '<kbd>E</kbd>↩ Devolver o banquinho', hint: 'quase lá!', ok: () => true, act: req(`return${c}`) });
        });
        break;
      case 'posteres':
        if (this.step === 0) list.push({ id: 'm-roll', pos: desk, r: 2.2, hold: 0, prio: 0, label: '<kbd>E</kbd>🖼 Pegar o rolo de pôsteres', hint: 'olhe para a gaveta (para o monitor você senta)', ok: () => free, act: req('roll') });
        if (this.step === 1)
          this.posters.forEach((i, k) => {
            if (this.posterState[k] === 2) return;
            const at = this.posterSpots[i].stand;
            const holder = this.ownerOf(`ph${k}`);
            if (this.n > 1 && !holder)
              list.push({
                id: `m-phold${k}`, pos: at, r: 1.5, hold: 0, prio: 0.6, // prioridade baixa: o ponto fica na parede, perto da bolinha de papel, do café e do teclado da porta, e roubava o E deles
                 claim: `ph${k}`,
                mg: { kind: 'sintonizar', title: `🤲 Segurar o pôster ${k + 1}`, hint: 'mantenha a agulha no sinal enquanto o colega cola', opts: { endless: true, onSignal: (on: boolean) => this.request(`m:psig${k}:${on ? 1 : 0}`) } },
                label: `<kbd>E</kbd>🤲 Segurar o pôster ${k + 1} reto`, hint: '👁 o colega cola enquanto você segura', ok: () => free, act: () => this.request(`m:prel${k}`), cancel: () => this.request(`m:prel${k}`),
              });
            if (holder === me) return;
            const need = this.n > 1 && !holder;
            list.push({
              id: `m-poster${k}`, pos: at, r: 1.5, hold: 0, prio: 1, claim: need ? undefined : `pg${k}`,
              mg: need ? undefined : { kind: 'poster', title: `🖼 Colar o pôster ${k + 1}`, hint: holder ? `${holder.name} segura` : 'alinhe na moldura e alise as bolhas', opts: { sway: () => this.posterSway(k) } },
              label: need ? `🖼 Pôster ${k + 1}: precisa de alguém segurando` : this.posterState[k] === 1 ? `<kbd>E</kbd>🖼 Arrumar o pôster ${k + 1} torto` : `<kbd>E</kbd>🖼 Colar o pôster ${k + 1}`,
              hint: '👁 largar no meio deixa torto (o chefe acha)', ok: () => free && !need,
              act: () => this.request(`m:poster${k}`), cancel: () => this.request(`m:torto${k}`),
            });
          });
        break;
    }
    return list;
  }

  /** Quanto o banquinho balança no relógio `c` (1 = firme; sem ninguém segurando, mais). */
  stoolWobble(c: number) {
    if (this.n <= 1) return 1.5;
    return this.ownerOf(`h${c}`) ? 1 : 2.4;
  }

  /** Quanto o pôster `k` balança para quem cola (segurado reto: quase nada). */
  posterSway(k: number) {
    if (this.n <= 1) return 2;
    return this.posterHeld & (1 << k) ? 0.5 : 2.6;
  }

  /** O lugar `i` ainda está para ser revistado hoje (o cabideiro não oferece casaco enquanto isso). */
  spotPending(i: number) {
    return (this.big === 'grampeador' || this.big === 'papel') && this.step === 0 && this.cands.includes(i) && !(this.searched & (1 << i));
  }

  /** Campeonato: um abate do time (o Ball Ops avisa). */
  lanKill() {
    this.request('m:kill');
  }

  /** Campeonato: o seu boneco caiu com a tela escondida. */
  lanDeath() {
    this.request('m:lanDeath');
  }

  /** Campeonato: alguém entrou na arena. */
  lanOpened() {
    this.claim(`arena-${this.g.player.name}`);
  }

  private request(a: string) {
    const g = this.g;
    if (g.auth) this.hostAct(g.player, a);
    else g.net?.act(a as `m:${string}`);
  }

  /** Host: um pedido de missão de `w`. */
  hostAct(w: Worker, a: string) {
    const g = this.g;
    if (this.done || w.fired) return;
    // convidado: a posição dele chega com atraso (rede), então o host dá uma folga
    const near = (p: THREE.Vector3, r: number) => w.ball.pos.distanceTo(p) < r + (w.remote ? 1.5 : 0);
    const own = (key: string) => this.owners.set(key, w);
    const advance = (to: number, kind: 'good' | 'info', head: string, sub: string) => {
      this.step = to;
      this.pop(w, kind, head, sub);
    };
    if (a.startsWith('m:claim:')) {
      own(a.slice(8));
      return;
    }
    // revistar (chaves extras / partes da senha)
    if ((a.startsWith('m:found') || a.startsWith('m:empty')) && this.step === 0 && (this.big === 'grampeador' || this.big === 'papel')) {
      const i = Number(a.slice(7));
      if (!this.cands.includes(i) || !near(this.spots[i].pos, 2.6) || this.searched & (1 << i)) return;
      this.searched |= 1 << i;
      this.owners.delete(`s${i}`);
      const k = this.hide.indexOf(i);
      if (a.startsWith('m:found') && k >= 0) {
        this.foundBy[k] = w;
        g.audio.play3D('coin', this.spots[i].pos, 0.8);
        const left = this.foundBy.filter((x) => !x).length;
        const paper = this.big === 'papel';
        const head = paper ? `🔐 ${this.pieces > 1 ? `${this.pieceName(k).toUpperCase()} DA SENHA` : 'SENHA'}: ${this.part(k)}` : `🔑 ACHOU A ${this.pieceName(k).toUpperCase()}!`;
        if (!left) advance(1, 'good', head, paper ? 'agora o PC dele, com ele fora (ou enrolado no papo)' : 'agora a gaveta dele, com ele fora (ou enrolado no papo)');
        else this.pop(w, 'good', head, `falta${left > 1 ? 'm' : ''} ${left} — os colegas revistam os outros lugares`);
      } else this.pop(w, 'info', 'NADA AQUI', 'está em outro lugar');
      return;
    }
    switch (this.big) {
      case 'grampeador':
        if (a.startsWith('m:lock') && this.step === 1 && !(this.flags & F.drawer) && near(this.drawer, 2.6)) {
          const k = Number(a.slice(6));
          if (this.lockUntil[k] === undefined) return;
          // uma chave por pessoa: girar outra solta a que você segurava
          this.lockBy.forEach((x, j) => {
            if (x === w && j !== k) this.lockUntil[j] = -99;
          });
          this.lockUntil[k] = g.time + MISSIONS.lockSync;
          this.lockBy[k] = w;
          g.noise(this.drawer, MISSIONS.drawerNoise, null);
          g.audio.play3D('click', this.drawer, 0.7);
          if (this.lockUntil.every((u) => u > g.time)) {
            this.flags |= F.drawer;
            g.audio.play3D('door', this.drawer, 0.5);
            for (const x of new Set(this.lockBy)) if (x) this.pop(x, 'good', '🗝 GAVETA ABERTA!', 'o grampeador de ouro está lá dentro');
          } else this.pop(w, 'info', `🗝 ${this.pieceName(k).toUpperCase()} GIRADA`, `segure: em ${MISSIONS.lockSync} s ela volta — os outros têm que girar junto`);
        }
        if (a === 'm:grab' && this.step === 1 && this.flags & F.drawer && near(this.drawer, 2.4) && !g.items.heldBy(w)) {
          const it = g.items.get('gramp')!;
          it.status = 'held';
          it.holders = [w];
          it.lastHolder = w;
          it.pos.copy(w.ball.pos);
          g.audio.play3D('coin', this.drawer, 0.6);
          advance(2, 'good', '📎 GRAMPEADOR DE OURO!', 'agora esconda na gaveta da SUA mesa');
        }
        if (a === 'm:hide' && this.step === 2) {
          const it = g.items.get('gramp');
          if (!it || !it.holders.includes(w) || !near(w.desk.standPos, 2.6)) return;
          it.holders = [];
          it.status = 'done';
          this.complete(w);
        }
        return;
      case 'aquario':
        if (a === 'm:deliver' && this.step >= 1) {
          const it = g.items.get('aqua');
          if (!it || !it.holders.includes(w) || !near(this.copaStand, 2.4)) return;
          for (const h of [...it.holders]) g.items.dropAll(h);
          it.status = 'done';
          it.pos.copy(this.copaTarget);
          it.home.copy(this.copaTarget);
          it.homeYaw = 0;
          this.complete(w);
        }
        return;
      case 'papel':
        if (a === 'm:pc' && this.step === 1 && near(this.bossPc, 2.4)) this.complete(w);
        return;
      case 'salgadinho':
        if (a === 'm:coins' && this.step === 0 && !this.paidBy.has(w)) {
          this.paidBy.add(w);
          this.owners.delete(`pay-${w.name}`);
          if (this.alive().every((x) => this.paidBy.has(x))) {
            this.step = 1;
            for (const x of this.paidBy) this.pop(x, 'good', '💰 VAQUINHA FECHADA', 'um de vocês desce pelo elevador para comprar');
          } else this.pop(w, 'good', '💰 MOEDAS NA VAQUINHA', 'esperando os colegas porem as deles');
        }
        if (a === 'm:buy' && this.step === 2 && near(this.counter, 3.2)) {
          g.items.spawn('salg', 'salgadinho', w);
          this.flags |= F.bought;
          own('buy');
          advance(3, 'good', `🥨 ${this.paidBy.size} SALGADINHOS!`, 'suba: cada um pega o seu com você — com o saco na mão, o chefe estranha');
        }
        if (a === 'm:get' && this.step === 4 && this.paidBy.has(w) && !this.gotBy.has(w)) {
          const b = this.buyer;
          if (!b || !near(b.ball.pos, 2.4)) return;
          this.gotBy.add(w);
          this.pop(w, 'good', '🥨 O SEU SALGADINHO', 'coma escondido na sua mesa');
          this.checkBag();
        }
        if ((a === 'm:eat' || a === 'm:eatLoud') && this.step === 4 && this.gotBy.has(w) && !this.ateBy.has(w)) {
          this.ateBy.add(w);
          if (a === 'm:eatLoud') g.noise(w.desk.seat, 8, w);
          g.addCrumbs(w);
          if ([...this.paidBy].filter((x) => !x.fired).every((x) => this.ateBy.has(x))) this.complete(w);
          else this.pop(w, 'good', '😋 COMEU!', 'esperando os colegas comerem os deles');
        }
        return;
      case 'lan':
        if (a === 'm:kill') {
          const al = this.alive();
          const out = al.filter((x) => !g.inArena(x));
          if (g.net && out.length) {
            this.pop(w, 'warn', 'ABATE NÃO CONTOU', `falta ${out.map((x) => x.name).join(', ')} na arena`);
            return;
          }
          this.count++;
          this.step = 1;
          if (this.count >= this.lanGoal) this.complete(w);
        }
        if (a === 'm:lanDeath' && this.count > 0) {
          this.count = Math.max(0, this.count - MISSIONS.lanDeath);
          this.teamNote('🎮 −1 ABATE DO TIME', `o boneco de ${w.name} caiu parado com a tela escondida`, w);
        }
        return;
      case 'relogio': {
        const c = Number(a.replace(/^m:[a-z]+/, ''));
        const C = this.clockSpots[c];
        const st = this.clockStep[c];
        const it = g.items.get(`banco${c}`);
        if (!C || st === undefined || !it) return;
        if (a.startsWith('m:stool') && st === 1 && it.holders.includes(w) && near(C.at, 2.2)) {
          g.items.dropAll(w);
          it.pos.copy(C.at);
          this.clockStep[c] = 2;
          this.owners.delete(`c${c}`);
          this.pop(w, 'info', '🪑 BANQUINHO NO LUGAR', this.n > 1 ? 'um segura o banquinho, o outro sobe' : 'suba e adiante o relógio (à vista do salão!)');
        }
        if (a.startsWith('m:shold') && st === 2 && near(C.at, 2.2)) {
          own(`h${c}`);
          this.pop(w, 'info', '🤲 SEGURANDO O BANQUINHO', 'fique aqui: sair solta');
        }
        if (a.startsWith('m:slip') && st === 2) {
          if (!this.ownerOf(`h${c}`)) {
            g.noise(C.at, 6, w);
            g.juice.text(C.at.clone().setY(2.2), '🪑 nhec!', 'ft-sus', 1);
          }
        }
        if (a.startsWith('m:clock') && st === 2 && near(C.at, 2.2)) {
          this.clockStep[c] = 3;
          this.owners.delete(`h${c}`);
          this.owners.delete(`c${c}`);
          this.applyClock(c);
          this.pop(w, 'good', `🕰 +${Math.round(MISSIONS.clockGain / this.clockStep.length)} s DE FOLGA!`, 'o expediente acaba mais cedo · agora devolva o banquinho');
        }
        if (a.startsWith('m:return') && st === 3 && it.holders.includes(w) && near(C.stoolHome, 2.4)) {
          g.items.dropAll(w);
          it.pos.copy(it.home);
          this.clockStep[c] = 4;
          this.owners.delete(`c${c}`);
          if (this.clockStep.every((x) => x >= 4)) this.complete(w);
          else this.pop(w, 'good', '↩ BANQUINHO DEVOLVIDO', 'falta o outro relógio');
        }
        this.step = Math.min(...this.clockStep);
        return;
      }
      case 'posteres':
        if (a === 'm:roll' && this.step === 0) advance(1, 'good', '🖼 ROLO DE PÔSTERES', this.n > 1 ? `colem os ${this.posters.length} em dupla: um segura, o outro cola` : `cole os ${this.posters.length} nos lugares marcados`);
        if (a.startsWith('m:psig') && this.step === 1) {
          const [k, on] = a.slice(6).split(':').map(Number);
          if (this.ownerOf(`ph${k}`) !== w) return;
          if (on) this.posterHeld |= 1 << k;
          else this.posterHeld &= ~(1 << k);
        }
        if (a.startsWith('m:prel')) {
          const k = Number(a.slice(6));
          if (this.ownerOf(`ph${k}`) === w) this.owners.delete(`ph${k}`);
          this.posterHeld &= ~(1 << k);
        }
        if (a.startsWith('m:poster') && this.step === 1) {
          const k = Number(a.slice(8));
          if (this.posterState[k] === undefined || !near(this.posterSpots[this.posters[k]].stand, 2.2)) return;
          if (this.n > 1 && !this.ownerOf(`ph${k}`)) return;
          this.posterState[k] = 2;
          this.posterBy[k] = null;
          this.owners.delete(`ph${k}`);
          this.owners.delete(`pg${k}`);
          this.posterHeld &= ~(1 << k);
          this.count = this.posterState.filter((x) => x === 2).length;
          g.audio.play3D('stamp', this.posterSpots[this.posters[k]].at, 0.6);
          if (this.posterState.every((x) => x === 2)) this.complete(w);
        }
        if (a.startsWith('m:torto') && this.step === 1) {
          const k = Number(a.slice(7));
          this.owners.delete(`pg${k}`);
          if (this.posterState[k] !== 0) return;
          this.posterState[k] = 1;
          this.posterBy[k] = w;
        }
        return;
    }
  }

  /** Salgadinho: todo mundo pegou o seu — o saco some da mão de quem comprou. */
  private checkBag() {
    const all = [...this.paidBy].filter((x) => !x.fired);
    if (all.every((x) => this.gotBy.has(x))) this.g.items.remove('salg');
  }

  /** Relógio `c` adiantado (host): marca; o `update` encurta o expediente em todas as janelas. */
  private applyClock(c: number) {
    this.flags |= (1 << (c + 5)) | F.clock;
    this.g.audio.play3D('tick', this.clockSpots[c].at, 1);
  }
  /** Relógios já descontados do expediente nesta janela (bits, como nas flags). */
  private clockApplied = 0;

  /** Avisos de etapa: para quem fez. */
  private pop(w: Worker, kind: 'good' | 'info' | 'warn', a: string, s: string) {
    const g = this.g;
    if (w.isPlayer) g.hud.popup(kind, a, s);
    else g.net?.pop(w, kind, a, s);
  }

  /** A missão voltou uma etapa: o time todo fica sabendo e por quê (quem causou leva o cartão com a dica). */
  private teamNote(a: string, s: string, culprit: Worker | null) {
    this.g.teamNote(a, s, true);
    if (culprit) this.g.punishFor(culprit, a.replace(/^\S+\s/, ''), s);
  }

  onPicked(it: MItem, w: Worker) {
    if (it.kind === 'aquario' && this.step === 0) this.step = 1;
    if (it.kind === 'banquinho') {
      const c = Number(it.id.slice(5));
      const st = this.clockStep[c];
      if (st === 0) this.clockStep[c] = 1;
      // o banquinho tirado de baixo do relógio antes de adiantar: volta uma etapa
      if (st === 2) {
        this.clockStep[c] = 1;
        this.owners.delete(`h${c}`);
      }
      this.owners.set(`c${c}`, w);
      this.step = Math.min(...this.clockStep);
    }
  }

  /** O chefe tomou o item de volta (demitiu quem segurava): a missão volta uma etapa e o time fica sabendo. */
  onConfiscated(it: MItem, w?: Worker) {
    if (this.done) return;
    const who = w?.name ?? 'alguém';
    // o grampeador volta para a gaveta, trancada de novo
    if (it.kind === 'grampeador' && this.step === 2) {
      this.step = 1;
      this.flags &= ~F.drawer;
      this.lockUntil = this.lockUntil.map(() => -99);
      this.teamNote('📎 O CHEFE PEGOU O GRAMPEADOR', `${who} foi pego(a) com ele — a gaveta trancou de novo`, null);
    }
    if (it.kind === 'aquario') {
      this.step = 0;
      this.teamNote('🐠 O AQUÁRIO VOLTOU PARA A SALA', `${who} foi pego(a) carregando`, null);
    }
    if (it.kind === 'banquinho') {
      const c = Number(it.id.slice(5));
      if (this.clockStep[c] !== undefined) this.clockStep[c] = this.clockStep[c] >= 3 ? 3 : 0;
      this.step = Math.min(...this.clockStep);
      this.teamNote('🪑 O BANQUINHO VOLTOU PARA A COPA', `${who} foi pego(a) com ele`, null);
    }
    if (it.kind === 'salgadinho') {
      this.step = 1;
      this.gotBy.clear();
      this.teamNote('🥨 OS SALGADINHOS FORAM CONFISCADOS', `${who} foi pego(a) com o saco — alguém tem que descer de novo`, null);
    }
  }

  /** Item da missão largado e achado pelo chefe (voltou para o lugar). */
  onEvidence(it: MItem, who: Worker | null = null) {
    if (this.done) return;
    const name = who?.name ?? 'alguém';
    if (it.kind === 'banquinho') {
      const c = Number(it.id.slice(5));
      if (this.clockStep[c] !== undefined) this.clockStep[c] = this.clockStep[c] >= 3 ? 3 : 0;
      this.step = Math.min(...this.clockStep);
      this.teamNote('🪑 O CHEFE ACHOU O BANQUINHO', `${name} largou por aí — voltou para a copa`, who);
    }
    if (it.kind === 'grampeador' && this.step === 2) {
      it.status = 'done';
      this.step = 1;
      this.flags &= ~F.drawer;
      this.lockUntil = this.lockUntil.map(() => -99);
      this.teamNote('📎 O CHEFE ACHOU O GRAMPEADOR', `${name} largou por aí — voltou para a gaveta, trancada`, who);
    }
    if (it.kind === 'aquario') {
      this.step = 0;
      this.teamNote('🐠 O CHEFE ACHOU O AQUÁRIO', `${name} largou por aí — voltou para a sala dele`, who);
    }
    if (it.kind === 'salgadinho') {
      this.g.items.remove('salg');
      this.step = 1;
      this.gotBy.clear();
      this.teamNote('🥨 O CHEFE ACHOU OS SALGADINHOS', `${name} largou o saco — alguém tem que descer de novo`, who);
    }
  }

  onStashed(_it: MItem, _locker: number, _w: Worker) {}

  private complete(w: Worker) {
    const g = this.g;
    this.done = true;
    this.owners.clear();
    g.audio.play('fanfare', 0.8);
    g.juice.confetti(w.ball.headWorld().add(new THREE.Vector3(0, 0.4, 0)), 60, 4);
    g.net?.announce('missao');
  }

  /** Todo quadro: o que se vê (pôsteres, meme, relógio) e, quando a missão fecha, cada um soma a sua parte do FUN. */
  update(dt: number) {
    const g = this.g;
    // gaveta do chefe: abre quando destrancada; o grampeador fica lá dentro até alguém pegar (dia do grampeador)
    const inDrawer = this.big === 'grampeador' && !this.done && this.step <= 1;
    g.office.setBossDrawer(this.big === 'grampeador' && this.flags & F.drawer ? 1 : 0, inDrawer);
    g.office.updateBossDrawer(dt);
    this.posterMeshes.forEach((m, k) => {
      const st = this.posterState[k];
      m.visible = st > 0;
      m.rotation.z = st === 1 ? 0.35 : 0;
    });
    if (this.clock2) {
      // o 2º relógio anda junto do expediente (e pula quando alguém adianta)
      const t = (g.time / Math.max(1, g.duration)) * 9 + 9;
      this.clock2.children[2].rotation.z = -((t % 12) / 12) * Math.PI * 2;
      this.clock2.children[3].rotation.z = -(t % 1) * Math.PI * 2;
    }
    if (g.auth) this.hostTick();
    if (this.big === 'papel' && this.done && !this.meme) {
      this.meme = new THREE.Mesh(new THREE.PlaneGeometry(0.84, 0.5), new THREE.MeshBasicMaterial({ map: posterTex(9), toneMapped: false }));
      this.meme.position.copy(bossW(9.05, -0.585, 1.55));
      this.meme.rotation.y = Math.PI + Math.PI / 2;
      g.r.scene.add(this.meme);
      g.subtitle('[chefe: "QUEM MEXEU NO MEU COMPUTADOR?!"]', this.meme.position);
    }
    // cada relógio adiantado encurta o expediente na sua parte (o host marca; cada janela desconta uma vez)
    this.clockStep.forEach((_, c) => {
      const bit = 1 << (c + 5);
      if (!(this.flags & bit) || this.clockApplied & bit) return;
      this.clockApplied |= bit;
      g.clockGained = true;
      g.duration -= MISSIONS.clockGain / this.clockStep.length;
    });
    if (!this.done || this.paid) return;
    this.paid = true;
    if (g.player.fired) return;
    const humans = g.net ? Math.max(1, g.workers.filter((w) => (w.isPlayer || w.remote) && !w.fired).length) : 1;
    const bonus = g.shop.count('gula') * MISSIONS.gulaBonus;
    const share = Math.round((g.goal * MISSIONS.bigShare) / humans) + bonus;
    g.missionFun(share, this.spec.name);
    g.hud.popup('good', `🎉 ${this.spec.name.toUpperCase()}!`, `missão do dia feita · +${share} FUN`);
  }

  /** Host: arrumação do quadro — donos que saíram, quem largou o banquinho/pôster, chave que voltou, pôster torto à vista. */
  private hostTick() {
    const g = this.g;
    for (const [k, w] of this.owners) if (w.fired) this.owners.delete(k);
    if (this.done) return;
    // relógio: quem segura o banquinho tem que ficar perto dele
    this.clockStep.forEach((st, c) => {
      const h = this.ownerOf(`h${c}`);
      if (h && (st !== 2 || h.ball.pos.distanceTo(this.clockSpots[c].at) > 2.4 + (h.remote ? 1 : 0))) {
        this.owners.delete(`h${c}`);
        if (st === 2) this.pop(h, 'warn', '🪑 SOLTOU O BANQUINHO', 'saiu de perto: ele balança de novo');
      }
    });
    // pôster: quem segura tem que estar na parede
    this.posters.forEach((i, k) => {
      const h = this.ownerOf(`ph${k}`);
      if (h && h.ball.pos.distanceTo(this.posterSpots[i].stand) > 2.6 + (h.remote ? 1 : 0)) {
        this.owners.delete(`ph${k}`);
        this.posterHeld &= ~(1 << k);
      }
    });
    // pôster torto à vista do chefe: ele arranca e quem largou leva a culpa
    this.posterState.forEach((st, k) => {
      if (st !== 1) return;
      const at = this.posterSpots[this.posters[k]].at;
      if (!g.bosses.some((b) => b.ball.root.visible && b.out && b.sees(at))) return;
      this.posterState[k] = 0;
      const who = this.posterBy[k] ?? g.player;
      g.bossSus(who, 8, 'pôster torto na parede', at);
      g.subtitle('[chefe: "quem colou ISSO aqui?!"]', at);
      this.teamNote('🖼 O CHEFE ARRANCOU UM PÔSTER', `${who.name} largou o pôster ${k + 1} torto — tem que colar de novo`, who);
    });
    // salgadinho: descer e subir avançam sozinhos (o host vê onde cada um está)
    if (this.big === 'salgadinho') {
      const humans = this.alive();
      if (this.step === 1) {
        const down = humans.find((x) => g.office.inLobby(x.ball.pos));
        if (down) {
          this.step = 2;
          this.owners.set('down', down);
        }
      }
      if (this.step === 3) {
        const h = g.items.get('salg')?.holders[0];
        if (h && !g.office.inLobby(h.ball.pos) && !g.office.inLobbyCabin(h.ball.pos)) {
          this.step = 4;
          // quem comprou já pega o dele
          if (this.paidBy.has(h)) this.gotBy.add(h);
          this.checkBag();
        }
      }
      // vaquinha com alguém demitido no meio: quem sobrou já basta
      if (this.step === 0 && this.paidBy.size && humans.every((x) => this.paidBy.has(x))) this.step = 1;
      if (this.step === 4 && [...this.paidBy].filter((x) => !x.fired).every((x) => this.ateBy.has(x))) this.complete(g.player);
    }
  }

  // ------------------------------------------------------------------ multi
  net(): MissionNet {
    const g = this.g;
    const peer = (w: Worker | null | undefined) => (w ? (g.net?.peerOf(w) ?? '') : '');
    const t = g.time;
    return {
      b: IDS.indexOf(this.big),
      s: this.step,
      d: this.done ? 1 : 0,
      x: this.searched,
      c: this.count,
      f: this.flags,
      o: [...this.owners].map(([k, w]): [string, string] => [k, peer(w)]),
      fb: this.foundBy.map(peer),
      lk: this.lockUntil.map((u) => Math.max(0, Math.round((u - t) * 10))),
      lb: this.lockBy.map(peer),
      ps: this.posterState,
      ph: this.posterHeld,
      pd: [...this.paidBy].map(peer),
      gt: [...this.gotBy].map(peer),
      at: [...this.ateBy].map(peer),
      cs: this.clockStep,
    };
  }

  applyNet(s: MissionNet) {
    const g = this.g;
    if (!s || typeof s !== 'object') return;
    const big = IDS[s.b];
    if (big && big !== this.big) return; // o plano do dia ainda não chegou
    const wk = (p: string) => (p ? (g.net?.workerOf(p) ?? null) : null);
    const set = (a: string[]) => new Set(a.map(wk).filter((w): w is Worker => !!w));
    this.step = s.s;
    this.searched = s.x;
    this.count = s.c;
    this.flags = s.f;
    this.owners = new Map(s.o.map(([k, p]) => [k, wk(p)] as const).filter((x): x is [string, Worker] => !!x[1]));
    this.foundBy = s.fb.map(wk);
    this.lockUntil = s.lk.map((v) => (v > 0 ? g.time + v / 10 : -99));
    this.lockBy = s.lb.map(wk);
    if (s.ps.length === this.posterState.length) this.posterState = s.ps;
    this.posterHeld = s.ph;
    this.paidBy = set(s.pd);
    this.gotBy = set(s.gt);
    this.ateBy = set(s.at);
    if (s.cs.length === this.clockStep.length) this.clockStep = s.cs;
    if (s.d && !this.done) this.done = true;
  }
}

/** Relógio de parede simples (o 2º relógio, com 4+ jogadores): mostrador, aro, ponteiro das horas e dos minutos. */
function makeClock(g: Game, at: THREE.Vector3) {
  const grp = new THREE.Group();
  const face = new THREE.Mesh(new THREE.CircleGeometry(0.32, 32), new THREE.MeshStandardMaterial({ color: '#f4f1e8', roughness: 0.6 }));
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.035, 8, 32), new THREE.MeshStandardMaterial({ color: '#ff8a3d', roughness: 0.5 }));
  const handMat = new THREE.MeshStandardMaterial({ color: '#1b2233', roughness: 0.5 });
  const hour = new THREE.Group();
  const hh = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.16, 0.01), handMat);
  hh.position.y = 0.08;
  hour.add(hh);
  const min = new THREE.Group();
  const mh = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.25, 0.01), handMat);
  mh.position.y = 0.125;
  min.add(mh);
  hour.position.z = min.position.z = 0.01;
  grp.add(face, rim, hour, min);
  // na parede do corredor (x = 0), virado para dentro do salão, alto
  grp.position.set(at.x - 0.83, 2.6, at.z);
  grp.rotation.y = Math.PI / 2;
  g.r.scene.add(grp);
  return grp;
}

/** Pôster colado (ou o meme do PC do chefe): textura de canvas simples. */
function posterTex(i: number) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 350;
  const g = c.getContext('2d')!;
  const looks = [
    ['#ff8a3d', 'SEXTA', 'EXISTE?'],
    ['#3e8cff', 'CAFÉ', 'É VIDA'],
    ['#3ddc97', 'SINERGIA', '???'],
    ['#b07cff', 'META', 'É MITO'],
    ['#e5484d', 'FUGA', '18:00'],
  ];
  const [bg, a, b] = i === 9 ? ['#ffd23f', '😎 MEME', 'DO DIA'] : looks[i % looks.length];
  g.fillStyle = bg;
  g.fillRect(0, 0, 256, 350);
  g.fillStyle = '#fff';
  g.font = '800 46px Fredoka, sans-serif';
  g.textAlign = 'center';
  g.fillText(a, 128, 150);
  g.fillText(b, 128, 215);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** "a, b ou c". */
function orList(names: string[]) {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ou ${names[names.length - 1]}`;
}
