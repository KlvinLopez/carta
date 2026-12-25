// La carta no trae nada del panel (ADR-023). Se mira el grafo de módulos de su pase, no el texto ni el nombre de los
// trozos: un `import` estático no crea trozo, casi ningún módulo del panel escribe una URL reconocible, y el nombre de
// la carpeta (`dist/panel-assets`) no dice qué lleva dentro un trozo de la carta. `presupuesto.mjs` conserva su guarda por marcas como segunda red.
const DEL_PANEL = /[\\/]src[\\/]admin[\\/]|[\\/]node_modules[\\/](?:@firebase|firebase)[\\/]/;

/** Plugin de Vite: rechaza el build de la carta si algún trozo incluye un módulo del panel o el SDK de Firebase. */
export function sinPanelEnLaCarta() {
  return {
    name: 'carta-sin-panel-en-la-carta',
    apply: 'build',
    applyToEnvironment: (entorno) => entorno.name === 'client',
    // El grafo entero, no lo que quedó en cada trozo: un módulo que sólo exporta constantes se incrusta y desaparece.
    generateBundle() {
      const corta = (id) => id.replace(/^.*[\\/](?=src[\\/]|node_modules[\\/])/, '');
      const culpables = [...this.getModuleIds()]
        .filter((id) => DEL_PANEL.test(id))
        .map((id) => {
          const desde = (this.getModuleInfo(id)?.importers ?? []).filter((quien) => !DEL_PANEL.test(quien));
          return { id, desde };
        })
        // Los que entran por otro módulo del panel sobran en el mensaje: se nombra la puerta.
        .sort((a, b) => b.desde.length - a.desde.length)
        .map(({ id, desde }) => (desde.length > 0 ? `${corta(id)} (lo importa ${desde.map(corta).join(', ')})` : corta(id)));
      if (culpables.length > 0) {
        this.error(`La carta trae código del panel (ADR-023): ${culpables.slice(0, 10).join('; ')}`);
      }
    },
  };
}

// «Carta Avisos» no tiene sesión: ni Firebase, ni Sentry, ni nada del panel (ADR-025 §2). Lo mismo su worker.
const NO_EN_AVISOS = /[\\/]src[\\/](?:admin|observabilidad)[\\/]|[\\/]node_modules[\\/](?:@firebase|firebase|@sentry)[\\/]/;

/** Plugin de Vite: rechaza el build de la página de avisos o de su worker si traen algo de eso. */
export function avisosSinPanel() {
  return {
    name: 'carta-avisos-sin-panel',
    apply: 'build',
    applyToEnvironment: (entorno) => entorno.name === 'avisos' || entorno.name === 'workerAvisos',
    generateBundle() {
      const culpables = [...this.getModuleIds()].filter((id) => NO_EN_AVISOS.test(id));
      if (culpables.length > 0) {
        this.error(`La página de avisos trae lo que no debe (ADR-025 §2): ${culpables.slice(0, 10).join('; ')}`);
      }
    },
  };
}
