// SONDA T-4.74 (rama desechable): ¿se pierde lo que un guion escribe justo después de unirse, y por qué?
import { abrirNavegador, decir, esperar, PersonalDeGuion, prepararServidor, unirseEnPantalla } from './comun.mjs';

const CON_ESPERA = process.argv.includes('--esperar');
const VECES = 24;
const rotulo = CON_ESPERA ? 'esperando a #app sin inert' : 'como hoy';

const servidor = await prepararServidor();
try {
  const personal = await PersonalDeGuion.entrar(servidor);
  const navegador = await abrirNavegador();
  const mesas = servidor.mesas();
  let perdidas = 0;
  let inertes = 0;
  for (let i = 0; i < VECES; i++) {
    const mesa = mesas[i % mesas.length];
    const ctx = await navegador.newContext({ viewport: { width: 390, height: 844 }, locale: 'es-MX', reducedMotion: 'reduce' });
    const p = await ctx.newPage();
    await p.clock.install();
    await p.goto(`${servidor.origen}/m/${mesa.codigo}/menu`, { waitUntil: 'load' });
    await p.getByRole('heading', { name: 'La Ceiba', level: 1 }).waitFor();
    await unirseEnPantalla(p, (await personal.darEntrada(mesa.numero)).cifras);
    await p.getByRole('heading', { name: 'La Ceiba', level: 1 }).waitFor();
    if (CON_ESPERA) await p.locator('#app:not([inert])').waitFor();
    const inert = await p.evaluate(() => document.getElementById('app').hasAttribute('inert'));
    const campo = p.getByRole('searchbox', { name: 'Buscar en el menú' });
    await campo.fill('nogada');
    const alEscribir = await campo.inputValue();
    await esperar(500);
    const despues = await campo.inputValue();
    if (inert) inertes++;
    if (despues !== 'nogada') perdidas++;
    if (inert || despues !== 'nogada') decir(`  · vuelta ${i}: inert=${inert} al escribir=«${alEscribir}» medio segundo después=«${despues}»`);
    await ctx.close();
  }
  decir(`SONDA (${rotulo}): ${VECES} vueltas · ${inertes} con #app inert al escribir · ${perdidas} búsquedas perdidas`);
  await navegador.close();
} finally {
  await servidor.detener();
}
