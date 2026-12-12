// Fotos da planta (v0.12): vista de cima sem a laje e algumas vistas em 1ª pessoa, para conferir o redesenho.
// Uso: node tools/playtest/_planta.mjs [porta] [pasta de saída]
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
const port = process.argv.find((a) => /^\d+$/.test(a)) ?? '5173';
const out = process.argv.find((a, i) => i > 1 && !/^\d+$/.test(a)) ?? 'tools/playtest/out/planta';
mkdirSync(out, { recursive: true });
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio'] });
const p = await b.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await p.goto(`http://localhost:${port}/?debug`);
await p.waitForFunction(() => window.game && window.step && window.quickstart);
await p.evaluate(() => {
  window.quickstart(0);
  window.skipElevator();
  window.step(1.0);
});
/** Câmera em planta (x, y, z) olhando para (lx, ly, lz); `cut` corta tudo acima dessa altura (tira a laje). */
const shot = async (name, pos, look, cut = 0, fov = 62) => {
  await p.evaluate(([pos, look, cut, fov]) => {
    const R = window.renderer;
    const T = R.camera.position.constructor;
    const W = (x, y, z) => new T(x - 10, y, z - 12);
    // sem a laje: some tudo o que fica inteiro acima de `cut` (as malhas estáticas são mescladas em coordenadas do mundo)
    window.renderer.scene.traverse((o) => {
      if (!o.isMesh) return;
      if (o.userData.hiddenByCut !== undefined) o.visible = o.userData.hiddenByCut;
      if (!cut) return;
      o.geometry.computeBoundingBox();
      const bb = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld);
      if (bb.min.y > cut) {
        o.userData.hiddenByCut = o.visible;
        o.visible = false;
      }
    });
    window.game.pc.mode = 'cinematic';
    R.camera.fov = fov;
    R.camera.updateProjectionMatrix();
    R.camera.position.copy(W(...pos));
    R.camera.lookAt(W(...look));
    R.camera.updateMatrixWorld();
    // desenha e lê o canvas na mesma tarefa: o laço do jogo (requestAnimationFrame) mexeria na câmera antes da foto
    for (let i = 0; i < 6; i++) R.render(0);
    return R.renderer.domElement.toDataURL('image/png');
  }, [pos, look, cut, fov]).then((url) => writeFileSync(`${out}/${name}.png`, Buffer.from(url.split(',')[1], 'base64')));
};
await shot('cima', [14.5, 34, 5.3], [14.5, 0, 5.4], 2.6, 50);
await shot('sala-entrada', [15, 1.6, 7.4], [15, 1.1, 14]);
await shot('corredor-oeste', [21.5, 1.6, 7.1], [8, 1.3, 7.1]);
await shot('chefe', [6.6, 1.7, 13.6], [2, 0.9, 6.5]);
await shot('cozinha', [23.2, 1.7, 3.6], [26.5, 0.9, 14]);
await shot('deposito', [8.3, 1.8, -0.6], [20, 0.9, -5]);
await shot('banheiro', [8.8, 1.6, 9.0], [8.8, 1.0, 15]);
await shot('deposito-norte', [15, 1.7, -0.5], [15, 1.0, -7]);
await shot('hall-cima', [15, 24, -27.2], [15, 0, -27.1], 4.6, 50);
await shot('hall-porta', [15, 1.7, -20.8], [15, 1.4, -33]);
await shot('hall-elevador', [15, 1.7, -33.2], [15, 1.2, -21]);
const d = await p.evaluate(() => {
  const g = window.game;
  const seat = g.office.desks[0].seat;
  return [seat.x + 10, seat.z + 12];
});
await shot('sentado-mesa0', [d[0], 1.15, d[1]], [d[0] + 3, 1.1, d[1] - 1.5], 0, 75);
console.log(JSON.stringify({ errors: errors.slice(0, 10) }));
await b.close();
