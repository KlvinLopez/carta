// TEMPORAL (T-4.137): ¿aplica el motor el último cuadro de una animación corta? Página mínima, sin Carta. No se integra.
import { abrirNavegador, WEBKIT } from './comun.mjs';

const [, , GRUPO = 'aviso', MODO = 'sola'] = process.argv;
const MINUTOS = Number(process.env.MINUTOS ?? 15);

const RESORTE = 'linear(0, 0.053, 0.183, 0.351, 0.527, 0.693, 0.833, 0.944, 1.024, 1.074, 1.101, 1.108, 1.103, 1.089, 1.071, 1.051, 1.033, 1.018, 1.006, 0.998, 0.992, 0.989, 0.988, 0.989, 0.99, 0.992, 0.994, 0.996, 1)';
const CUADROS = `
  @keyframes entra { from { opacity: 0; transform: translateY(8px) scale(0.96); } }
  @keyframes sale { to { opacity: 0; transform: translateY(-4px); visibility: hidden; } }
  @keyframes sale-opacidad { to { opacity: 0; } }
  @keyframes arranque-ayuda { to { opacity: 1; visibility: visible; } }
  @keyframes arranque-propuesta { from { opacity: 0; visibility: visible; } 30% { opacity: 1; visibility: visible; } to { opacity: 1; visibility: visible; } }
  @keyframes aparece { from { opacity: 0; } to { opacity: 1; } }
  @keyframes sube { from { transform: translateY(40px); opacity: 0; } to { transform: translateY(0); opacity: 1; } }
  @keyframes abrir { from { opacity: 0; transform: translateY(24px) scale(0.96); } to { opacity: 1; transform: none; } }
  @keyframes pantalla-entra { from { opacity: 0; transform: scale(0.96); } to { opacity: 1; transform: scale(1); } }`;
const REDUCIR = `@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 1ms !important; animation-iteration-count: 1 !important; transition-duration: 1ms !important; } }`;

const OCULTO = { opacity: '0', visibility: 'hidden' };
const A_LA_VISTA = { opacity: '1', visibility: 'visible' };
/** `css` del elemento, cuánto se espera y cómo debe quedar. */
const CASOS = {
  aviso: [
    { nombre: 'aviso como está (1 ms, demora 2.2 s)', reducir: true, css: `animation: entra 250ms ${RESORTE} backwards, sale 150ms ease-in 2.2s forwards`, ms: 2200, fin: { visibility: 'hidden' } },
    { nombre: 'aviso de control, 150 ms sin «Reducir movimiento»', reducir: false, css: `animation: entra 250ms ${RESORTE} backwards, sale 150ms ease-in 2.2s forwards`, ms: 2450, fin: { visibility: 'hidden' } },
    { nombre: 'aviso sin la animación de entrada (1 ms)', reducir: true, css: 'animation: sale 150ms ease-in 2.2s forwards', ms: 2200, fin: { visibility: 'hidden' } },
    { nombre: 'aviso de control, 300 ms sin «Reducir movimiento»', reducir: false, css: `animation: entra 250ms ${RESORTE} backwards, sale 300ms ease-in 2.2s forwards`, ms: 2600, fin: { visibility: 'hidden' } },
    { nombre: 'aviso sólo con opacidad (1 ms)', reducir: true, css: 'animation: sale-opacidad 150ms ease-in 2.2s forwards', ms: 2200, fin: { opacity: '0' } },
  ],
  ayuda: [
    { nombre: 'ayuda como está (1 ms, demora 12 s)', reducir: false, css: 'opacity: 0; visibility: hidden; animation: arranque-ayuda 1ms linear 12s forwards', ms: 12000, fin: A_LA_VISTA },
    { nombre: 'ayuda con demora de 1 s', reducir: false, css: 'opacity: 0; visibility: hidden; animation: arranque-ayuda 1ms linear 1s forwards', ms: 1000, fin: A_LA_VISTA },
    { nombre: 'ayuda propuesta (300 ms, visible casi toda), demora 1 s', reducir: false, css: 'opacity: 0; visibility: hidden; animation: arranque-propuesta 300ms linear 1s forwards', ms: 1300, fin: A_LA_VISTA },
  ],
  entradas: [
    { nombre: 'velo de la hoja (aparece, both)', reducir: true, css: 'animation: aparece 250ms ease both', ms: 0, fin: A_LA_VISTA },
    { nombre: 'hoja (sube, both)', reducir: true, css: `animation: sube 320ms ${RESORTE} both`, ms: 0, fin: A_LA_VISTA },
    { nombre: 'platillo (abrir, both)', reducir: true, css: `animation: abrir 320ms ${RESORTE} both`, ms: 0, fin: A_LA_VISTA },
    { nombre: '.pantalla (backwards)', reducir: true, css: `animation: pantalla-entra 250ms ${RESORTE} backwards`, ms: 0, fin: A_LA_VISTA },
    { nombre: 'hoja con demora de 1 s', reducir: true, css: `animation: sube 320ms ${RESORTE} 1s both`, ms: 1000, fin: A_LA_VISTA },
    { nombre: 'platillo con demora de 1 s', reducir: true, css: `animation: abrir 320ms ${RESORTE} 1s both`, ms: 1000, fin: A_LA_VISTA },
    { nombre: '.pantalla con demora de 1 s', reducir: true, css: `animation: pantalla-entra 250ms ${RESORTE} 1s backwards`, ms: 1000, fin: A_LA_VISTA },
  ],
};

const HOJA = (caso) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body { margin: 0; font: 16px sans-serif; background: #FEF9F1; } .pie { position: fixed; left: 0; right: 0; bottom: 0; display: flex; flex-wrap: wrap; padding: 12px; background: #FEF9F1; }
#otro { position: fixed; top: 0; } .x { margin: 0; color: #1f6b45; font-weight: 600; ${caso.css}; } ${CUADROS} ${caso.reducir ? REDUCIR : ''}</style>
<p id="otro">.</p><div class="pie"></div>`;

/** Un intento: monta un nodo nuevo, espera su animación y dice si quedó como debía y, si no, qué lo destraba. */
const intento = (pagina, caso) =>
  pagina.evaluate(
    async ({ ms, fin }) => {
      const dormir = (n) => new Promise((l) => setTimeout(l, n));
      const el = document.createElement('p');
      el.className = 'x';
      el.textContent = 'Agregado a tu orden';
      document.querySelector('.pie').appendChild(el);
      const bien = () => Object.entries(fin).every(([k, v]) => getComputedStyle(el)[k] === v);
      await dormir(ms + 1200);
      if (bien()) {
        el.remove();
        return null;
      }
      const estado = el.getAnimations().map((a) => `${a.animationName}:${a.playState}:va ${a.currentTime}:avance ${a.effect.getComputedTiming().progress}`);
      const visto = { estado, calculado: `${getComputedStyle(el).opacity}/${getComputedStyle(el).visibility}` };
      window.__atorado = el;
      return visto;
    },
    { ms: caso.ms, fin: caso.fin },
  );

/** Sobre el nodo atorado: si se pinta como se ve sin él, y qué es lo primero que lo destraba. */
async function destrabar(pagina, caso) {
  const caja = await pagina.evaluate(() => {
    const r = window.__atorado.getBoundingClientRect();
    return { x: r.x, y: r.y, width: Math.max(r.width, 1), height: Math.max(r.height, 1) };
  });
  const con = await pagina.screenshot({ clip: caja, animations: 'allow' });
  const queda = await pagina.evaluate((fin) => Object.entries(fin).every(([k, v]) => getComputedStyle(window.__atorado)[k] === v), caso.fin);
  const como = queda
    ? 'una captura de pantalla'
    : await pagina.evaluate(async (fin) => {
        const el = window.__atorado;
        const bien = () => Object.entries(fin).every(([k, v]) => getComputedStyle(el)[k] === v);
        const dos = () => new Promise((l) => requestAnimationFrame(() => requestAnimationFrame(l)));
        const pasos = [
          ['esperar 1 s', () => new Promise((l) => setTimeout(l, 1000))],
          ['pedir la disposición', () => void el.offsetHeight],
          ['dos cuadros', dos],
          ['cambiar otro elemento', async () => ((document.getElementById('otro').textContent += '.'), await dos())],
          ['cambiar su estilo', async () => ((el.style.outline = '1px solid transparent'), await dos())],
        ];
        for (const [nombre, hacer] of pasos) {
          await hacer();
          if (bien()) return nombre;
        }
        return 'nada';
      }, caso.fin);
  await pagina.evaluate(() => (window.__atorado.style.display = 'none'));
  const sin = await pagina.screenshot({ clip: caja, animations: 'allow' });
  await pagina.evaluate(() => window.__atorado.remove());
  // Con el fin escondido, «se pinta distinto de sin él» es que la persona lo ve; con el fin a la vista, lo contrario.
  return { como, sePintaElNodo: !con.equals(sin) };
}

const navegador = await abrirNavegador();
const hasta = Date.now() + MINUTOS * 60_000;
const cuentas = new Map(CASOS[GRUPO].map((c) => [c.nombre, { n: 0, atorados: 0, como: {}, pintados: 0, muestra: null }]));

async function correr(caso) {
  const contexto = await navegador.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: caso.reducir ? 'reduce' : 'no-preference' });
  const pagina = await contexto.newPage();
  await pagina.setContent(HOJA(caso));
  const cuenta = cuentas.get(caso.nombre);
  while (Date.now() < hasta) {
    if (MODO === 'sola') {
      const visto = await intento(pagina, caso);
      cuenta.n += 1;
      if (visto) {
        cuenta.atorados += 1;
        cuenta.muestra ??= visto;
        const r = await destrabar(pagina, caso);
        cuenta.como[r.como] = (cuenta.como[r.como] ?? 0) + 1;
        if (r.sePintaElNodo) cuenta.pintados += 1;
        console.log(`  atorado · ${caso.nombre} · ${JSON.stringify(visto)} · lo destraba ${r.como} · se pinta: ${r.sePintaElNodo}`);
      }
    } else {
      // «muchas»: 40 nodos, uno cada 50 ms, cada uno con su animación; se mira cada uno cuando la suya ya pasó.
      const atorados = await pagina.evaluate(
        async ({ ms, fin }) => {
          const dormir = (n) => new Promise((l) => setTimeout(l, n));
          const uno = async (i) => {
            await dormir(i * 50);
            const el = document.createElement('p');
            el.className = 'x';
            el.textContent = '.';
            document.querySelector('.pie').appendChild(el);
            await dormir(ms + 1200);
            const bien = Object.entries(fin).every(([k, v]) => getComputedStyle(el)[k] === v);
            const mal = bien ? null : `${getComputedStyle(el).opacity}/${getComputedStyle(el).visibility} ${el.getAnimations().map((a) => `${a.animationName}:${a.playState}:avance ${a.effect.getComputedTiming().progress}`)}`;
            el.remove();
            return mal;
          };
          return (await Promise.all(Array.from({ length: 40 }, (_, i) => uno(i)))).filter(Boolean);
        },
        { ms: caso.ms, fin: caso.fin },
      );
      cuenta.n += 40;
      cuenta.atorados += atorados.length;
      cuenta.muestra ??= atorados[0];
    }
  }
  await contexto.close();
}

// Todos los casos del grupo a la vez, cada uno en su página.
await Promise.all(CASOS[GRUPO].map(correr));
await navegador.close();
console.log(`== ${GRUPO} · ${MODO} · ${WEBKIT ? 'webkit' : 'chromium'}`);
for (const [nombre, c] of cuentas) console.log(`RESUMEN ${nombre}: ${c.atorados} de ${c.n} sin el último cuadro · destraba ${JSON.stringify(c.como)} · se pintan ${c.pintados}${c.muestra ? ` · ${JSON.stringify(c.muestra)}` : ''}`);
