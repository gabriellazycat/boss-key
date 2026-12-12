// Mede o custo do quadro (CPU + GPU, sincronizado com readPixels) em cenas fixas: dentro da cabine olhando o espelho,
// com e sem ele, e no escritório. Uso: node tools/playtest/_fps.mjs [porta] [--headed]
import { chromium } from 'playwright-core';
const port = process.argv.find((a) => /^\d+$/.test(a)) ?? '5173';
const headed = process.argv.includes('--headed');
const b = await chromium.launch({ channel: 'chrome', headless: !headed, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--disable-frame-rate-limit', '--disable-gpu-vsync'] });
const p = await b.newPage({ viewport: { width: 1600, height: 900 } });
await p.goto(`http://localhost:${port}/?debug`);
await p.waitForFunction(() => window.game && window.step && window.quickstart);
const out = await p.evaluate(async () => {
  const g = window.game, R = window.renderer, gl = R.renderer.getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '?';
  window.quickstart(0);
  window.skipElevator();
  window.step(1.5);
  const o = g.office, cam = R.camera, px = new Uint8Array(4);
  const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  // espera os shaders assíncronos terminarem
  for (let i = 0; i < 40; i++) { R.render(i / 60); sync(); await new Promise((r) => setTimeout(r, 25)); }
  const bench = (n = 120) => {
    for (let i = 0; i < 15; i++) { o.frame++; R.render(i / 60); sync(); }
    const t0 = performance.now();
    for (let i = 0; i < n; i++) { o.frame++; R.render(i / 60); sync(); }
    const ms = (performance.now() - t0) / n;
    return { ms: +ms.toFixed(2), calls: R.renderer.info.render.calls, programs: R.renderer.info.programs.length };
  };
  // o espelho ficava no fundo da cabine (parede de z menor)
  const M = o.elevMirror;
  const eb = o.elevBox;
  const mp = new (cam.position.constructor)((eb.minX + eb.maxX) / 2, 1.65, eb.minZ);
  const res = { gpu };
  cam.position.set(mp.x, 1.6, mp.z + 1.4); cam.lookAt(mp.x, 1.55, mp.z); cam.updateMatrixWorld();
  if (M) { M.visible = true; M.userData.every = 1; res.cabineComEspelho = bench(); M.visible = false; }
  res.cabineSemEspelho = bench();
  cam.position.set(mp.x, 1.6, mp.z + 1.0); cam.lookAt(mp.x, 1.55, mp.z + 5); cam.updateMatrixWorld();
  if (M) { M.visible = true; res.cabineDeCostasComEspelho = bench(); M.visible = false; }
  res.cabineDeCostasSemEspelho = bench();
  const d = o.desks[0]; cam.position.copy(d.seat).setY(1.12); cam.lookAt(d.screenCenter); cam.updateMatrixWorld();
  res.mesa = bench();
  // escritório: sai da cabine e olha o salão
  cam.position.set(mp.x, 1.6, mp.z + 8); cam.lookAt(mp.x - 6, 1.2, mp.z + 16); cam.updateMatrixWorld();
  res.escritorio = bench();
  // efeitos um a um (escritório)
  R.ao.enabled = false; res.escritorioSemAO = bench(); R.ao.enabled = true;
  R.bloom.enabled = false; res.escritorioSemBloom = bench(); R.bloom.enabled = true;
  const se = R.renderer.shadowMap.enabled; R.renderer.shadowMap.autoUpdate = false; res.escritorioSombraCongelada = bench(); R.renderer.shadowMap.autoUpdate = true;
  let lights = 0, shadowLights = [];
  R.scene.traverse((x) => { if (x.isLight) { lights++; if (x.castShadow) shadowLights.push(`${x.type} ${x.shadow.mapSize.x} vis=${x.visible}`); } });
  res.luzes = lights; res.luzesComSombra = shadowLights; res.shadowOn = se;
  return res;
});
console.log(JSON.stringify(out, null, 1));
await b.close();
