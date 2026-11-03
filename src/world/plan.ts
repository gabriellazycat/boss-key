import * as THREE from 'three';

/**
 * Dimensões da planta (metros). Origem da planta no canto superior esquerdo; x → direita, z → para baixo.
 * Planta v0.12 (x 0,9–28, z −7–17,6): depósito ao norte (z < 0), elevador no meio, corredor, sala do chefe a oeste,
 * cozinha a leste, banheiros e a sala dos jogadores ao sul. `north`: quanto a planta avança antes de z = 0.
 */
export const MAP = { w: 28.5, d: 18, ox: 10, oz: 12, wallH: 3, north: 7.5 };

/** Converte coordenadas da planta para o mundo (centrado). */
export const W = (mx: number, mz: number, y = 0) => new THREE.Vector3(mx - MAP.ox, y, mz - MAP.oz);

/** Elevador: a cabine vai de z = 0 até `ELEV_F` (a porta), larga o bastante para a sala toda mais o chefe. */
export const ELEV_F = 5.6;
/** Térreo: deslocamento (planta, z) da cabine do hall em relação à do escritório, e os limites do hall. */
export const LOBBY_DZ = -40;
export const LOBBY = { west: 5, east: 25, south: -20 };
/** Onde cada um espera em pé dentro da cabine (o slot da sala decide; o último vai no meio, junto da porta). */
export const ELEV_SPOTS = [W(13.85, 1.5), W(16.15, 1.5), W(13.85, 3.0), W(16.15, 3.0), W(13.85, 4.5), W(16.15, 4.5), W(15.0, 4.7)];

/**
 * Cômodos da planta v0.12 (planta). O corredor liga tudo: elevador (norte), passagens A e B para o depósito,
 * sala do chefe (oeste), cozinha (leste), banheiros e a sala dos jogadores (sul, vidro do lado do corredor).
 */
export const ROOMS = {
  depot: { x0: 7.5, x1: 22.5, z0: -7, z1: 0 },
  corridor: { x0: 7.5, x1: 22.5, z0: ELEV_F, z1: 8.6 },
  boss: { x0: 0.9, x1: 7.5, z0: 4.6, z1: 14.6 },
  kitchen: { x0: 22.5, x1: 28, z0: 3, z1: 15 },
  /** Divisória a meia altura que separa a copa (norte) da descompressão (sul). */
  loungeZ: 11,
  team: { x0: 10, x1: 20, z0: 8.6, z1: 17.6 },
  bathM: { x0: 7.5, x1: 10, z0: 8.6, z1: 15.2 },
  bathF: { x0: 20, x1: 22.5, z0: 8.6, z1: 15.2 },
  /** Passagens do corredor para o depósito, dos dois lados do elevador (vão livre entre as paredes). */
  passA: { x0: 10.9, x1: 13 },
  passB: { x0: 17, x1: 19.1 },
  /** Porta da sala do chefe (parede x = 7,5) e a janela com persiana ao lado dela. */
  bossDoor: { z0: 6.82, z1: 8.38 },
  bossWindow: { z0: 5.8, z1: 6.6 },
  /** Vão da cozinha (parede x = 22,5) e a porta de vidro da sala dos jogadores (parede z = 8,6). */
  kitchenDoor: { z0: 6.4, z1: 7.8 },
  teamDoor: { x0: 14.2, x1: 15.8 },
};
