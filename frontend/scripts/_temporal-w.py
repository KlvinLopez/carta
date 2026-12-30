# TEMPORAL (T-4.137): el paso W de verificar-personal, muchas veces seguidas; después corta el guion.
p = 'frontend/scripts/verificar-personal.mjs'
s = open(p).read()
desde = s.index('      await limpiar();\n      for (let ronda = 0; ronda < 2; ronda++) {', s.index('      // W. Dos pedidos sin atender'))
hasta = s.index('\n', s.index("      anotar('W. un doble toque en la franja")) + 1
paso = s[desde:hasta]
def c(a, b):
    global paso
    assert paso.count(a) == 1, a
    paso = paso.replace(a, b)
c("getByLabel('Comanda 4')", "getByLabel(`Comanda ${4 + 2 * vez}`, { exact: true })")
i = paso.index("      console.log(`[W] antes")
paso = paso[:i] + "      console.log(`[W] vez ${vez}: ${quedo === 'Atender' && siguen === 2 ? 'bien' : 'ROJO'} «${quedo}» ${siguen} · antes: ${antesDelToque} · tras: ${trasElToque}`);\n"
c("      const antesDelToque", "      await pagina.evaluate(() => { window.toquesALaFranja = []; });\n      const antesDelToque")
# Tandas de 10: mesa nueva y página nueva, como la única vuelta del guion de verdad.
w = s.index('      // Un clic que llega con `preventDefault`')
vigia = s[w:desde]
s = s[:w] + s[desde:]
desde, hasta = desde - len(vigia), hasta - len(vigia)
tanda = """      if (vez % 10 === 0) {
      await limpiar();
      servidor.sql(`update sesion_grupal s set estado = 'cerrada', fin = now() from mesa m where m.id = s.mesa_id and m.numero = ${mesaU.numero} and s.estado <> 'cerrada'`);
      sola = await sentar(mesaU);
      await alPiso();
      await tarjeta(mesaU.numero).click();
      await pagina.getByRole('heading', { name: `Mesa ${mesaU.numero}`, exact: true }).waitFor();
""" + vigia + """      }
"""
paso = tanda + paso.replace("Comanda ${4 + 2 * vez}", "Comanda ${2 + 2 * (vez % 10)}").replace("      await pagina.evaluate(() => { window.toquesALaFranja = []; });\n", "      await pagina.evaluate(() => { window.toquesALaFranja = []; });\n")
a_sola = '      const sola = await sentar(mesaU);\n'
assert s.count(a_sola) == 1
s = s.replace(a_sola, '      let sola = await sentar(mesaU);\n')
desde, hasta = desde - 2, hasta - 2
s = s[:desde] + "      for (let vez = 0; vez < 40; vez++) {\n" + paso + "      }\n      throw new Error('fin de la repetición de W');\n" + s[hasta:]
open(p, 'w').write(s)
# Los límites por minuto cortarían la repetición: sólo en esta copia.
p = 'app/api/publico/limites.py'
s = open(p).read()
for a in ['LIMITE_POR_TOKEN = 120 ', 'LIMITE_POR_IP = 600 ']:
    assert s.count(a) == 1, a
    s = s.replace(a, a.split('=')[0] + '= 1_000_000 ')
open(p, 'w').write(s)
