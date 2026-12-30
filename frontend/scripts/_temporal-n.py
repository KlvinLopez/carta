# TEMPORAL (T-4.137): el paso n agrega 25 toques más, para mirar muchas veces cómo se quita el aviso. No se integra.
p = 'frontend/scripts/verificar-pwa.mjs'
s = open(p).read()


def cambiar(a, b):
    global s
    assert s.count(a) == 1, a
    s = s.replace(a, b)


cambiar(
    "      // Uno de más que llegue cuando el toque ya terminó entra en el «antes» del siguiente: sólo lo ve el total.\n",
    """      const cuadros = () => p.evaluate(() => new Promise((listo) => { let n = 0; const c = () => { n += 1; requestAnimationFrame(c); }; requestAnimationFrame(c); setTimeout(() => listo(n), 1000); }));
      decir(`  · cuadros por segundo antes de los toques de más: ${await cuadros()}`);
      for (let i = 0; i < 25; i += 1) {
        await seQuita();
        await tocar(0);
        if (i % 8 === 0) decir(`  · toque de más ${i + 1}: ${await cuadros()} cuadros por segundo`);
      }
      decir('  · 25 avisos de más, todos se quitaron');
""",
)
cambiar("const esperados = (WEBKIT ? 0 : 2) + 1 + 1 + 0 + 2;", "const esperados = (WEBKIT ? 0 : 2) + 1 + 1 + 0 + 2 + 25;")
open(p, 'w').write(s)
