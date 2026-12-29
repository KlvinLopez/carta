// Rehace `public/compartir.png`: la imagen de la vista previa cuando alguien manda un enlace de Carta por un chat
// (T-4.118, AC-49.30). Se corre a mano, sólo cuando cambia el dibujo; necesita Playwright:
//
//   node frontend/scripts/imagen-al-compartir.mjs
//
// El dibujo sale del ícono y de las fuentes que ya sirve la PWA, sin nada de ningún restaurante. Va todo en el cuadro
// central de 630 × 630 porque algunos chats enseñan una miniatura cuadrada, y sólo lleva el ícono y el nombre: una
// frase no se leería en la miniatura chica (la frase va en `og:description`). WhatsApp pide menos de 600 KB
// (https://developers.facebook.com/documentation/business-messaging/whatsapp/link-previews/, leída el 28 de diciembre
// de 2026); la prueba `src/vista-previa.test.ts` la detiene en 300 KB.
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const PUBLICO = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const SALIDA = join(PUBLICO, 'compartir.png');

const enBase64 = (ruta) => readFileSync(join(PUBLICO, ruta)).toString('base64');

const pagina = `<!doctype html>
<meta charset="utf-8" />
<style>
  @font-face {
    font-family: 'DM Serif Display';
    src: url(data:font/woff2;base64,${enBase64('fonts/DMSerifDisplay-Regular-latin.woff2')}) format('woff2');
  }
  body {
    width: 1200px;
    height: 630px;
    margin: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 36px;
    background: #fef9f1;
    color: #4f1728;
    font: 210px/1 'DM Serif Display';
  }
  img {
    width: 260px;
    height: 260px;
  }
</style>
<img src="data:image/svg+xml;base64,${enBase64('icono.svg')}" alt="" />
<div>Carta</div>`;

const navegador = await chromium.launch();
try {
  const hoja = await navegador.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await hoja.setContent(pagina);
  // Sin la fuente saldría con la del sistema y nada lo diría.
  const conFuente = await hoja.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts].some((f) => f.family.includes('DM Serif Display') && f.status === 'loaded');
  });
  if (!conFuente) throw new Error('No cargó DM Serif Display: la imagen no se escribe.');
  await hoja.screenshot({ path: SALIDA });
} finally {
  await navegador.close();
}
console.log(`✓ ${SALIDA} (${Math.ceil(statSync(SALIDA).size / 1024)} KB)`);
