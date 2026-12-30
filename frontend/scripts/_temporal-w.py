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
s = s[:desde] + "      for (let vez = 0; vez < 40; vez++) {\n" + paso + "      }\n      throw new Error('fin de la repetición de W');\n" + s[hasta:]
open(p, 'w').write(s)
# Los límites por minuto cortarían la repetición: sólo en esta copia.
p = 'app/api/publico/limites.py'
s = open(p).read()
for a in ['LIMITE_POR_TOKEN = 120 ', 'LIMITE_POR_IP = 600 ']:
    assert s.count(a) == 1, a
    s = s.replace(a, a.split('=')[0] + '= 1_000_000 ')
open(p, 'w').write(s)
