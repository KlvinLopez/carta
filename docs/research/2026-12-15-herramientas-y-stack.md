# Herramientas nuevas (Rust y otras) y novedades del stack de Carta

**Fecha:** 15 de diciembre de 2026.

**Quién:** la sesión maestra de la apertura de la Fase 4, que corrió en la laptop de Calvin.

**Origen:** Calvin compartió cuatro videos de redes sociales y pidió revisar, con lo que sale día con día, qué herramientas mejoran el producto, el diseño, las animaciones y el desarrollo, con énfasis en las que usan Rust como motor.

**Método:**
- La maestra vio los cuatro videos en el navegador, sin iniciar sesión y sin descargarlos.
- Dos subagentes investigaron en la web: uno las herramientas Rust y creativas, otro las novedades del stack actual y los PRs mayores de Dependabot.
- La maestra contrastó el prototipo (`prototipo/`) con `frontend/src/`.

**Aviso sobre las cifras:**
- Las estrellas y versiones de GitHub vienen de la API pública, consultada por el subagente ese día. La maestra no las revisó una por una.
- Algunas son sospechosas, como un repositorio con decenas de miles de estrellas en tres días. Se marcan con «(dudoso)».
- Lo que ninguna fuente confirmó dice «sin verificar».

---

## 1. Los cuatro videos

| Video | Qué muestra | Para Carta |
|---|---|---|
| «10 repos de GitHub que convierten a Claude en editor de video» | Ghost Editor, una skill de FFmpeg, Claude Shorts, MotionClone, Motion Skills, yt-dlp, Whisper, skills de Three.js, HyperFrames y una lista de skills de video | **Marketing, no producto.** HyperFrames ya hizo los videos de lanzamiento (`marketing/video/`). FFmpeg 9 está en la laptop. Whisper sirve para subtítulos. **Se descartan** yt-dlp y MotionClone, porque descargan o calcan videos ajenos y eso choca con derechos de autor. Three.js tampoco: la v1 no tiene 3D (ADR-011). |
| «20 transiciones de interfaz que la IA no hace si no se las pides» | Microinteracciones: número que rebota, palomita de éxito, sacudida de error, esqueleto que se revela, aviso que entra y sale, cambio de rótulo, me gusta con partículas, etc. | **Sí, producto.** Pasan al catálogo de `/diseno-visual` §Movimiento y a la tarea T-4.11. |
| «20 principios de UX y animación» | Los principios de animación de Disney y las leyes de Fitts, Hick, Miller, Doherty, Postel y Jakob. Uno más: lo que se usa mucho debe animarse poco. | **Reglas 15 a 22** de `/diseno-visual`: menos de 300 ms, respuesta en menos de 400 ms, menos movimiento en la app del personal y una sola animación a la vez. |
| «20 efectos de motion design» | Tipografía en movimiento, máscaras, transiciones líquidas, glitch, conteo, rebote y estela | **Video de marketing** con HyperFrames. En el producto sólo entran el conteo y el rebote, que ya es el resorte de la marca. |

## 2. El prototipo frente a la app

El prototipo (`prototipo/Prototipo Carta.html`, `prototipo/js/`) tiene 12 animaciones con nombre. La app ya tiene:
- el toque;
- la pantalla que entra;
- la hoja que sube;
- el esqueleto con brillo;
- el pulso.

Le faltan:
- el número que rebota;
- la celebración (confeti) en los hitos;
- el anillo de espera;
- la alerta de la mesa con llamada;
- y, de los videos, la palomita, la sacudida y el cambio de rótulo.

El inventario completo, con qué existe y qué falta, está en el catálogo de `/diseno-visual` §Movimiento.

## 3. Herramientas en Rust y nuevas

**La conclusión primero:** hay mucho movimiento real en Rust, pero casi nada toca el producto de la v1. El valor está en tres frentes:
- las herramientas de desarrollo (más rápidas);
- el pipeline 3D de una versión futura;
- el video de marketing, donde FFmpeg 9 sigue siendo el estándar.

### 3.1 3D (para la versión con modelos de platillos)

| Herramienta | Qué es | Madurez | Veredicto |
|---|---|---|---|
| Brush | Entrena y muestra *gaussian splats* sin CUDA, con WebGPU; en Rust, licencia Apache-2.0 | v0.3.0 (septiembre de 2025), con commits en noviembre de 2026 | **Probar** en un piloto de captura de platillos reales |
| meshoptimizer / gltfpack | Comprime glTF (meshopt, KTX2); en C++ con licencia MIT. El paquete Rust sólo lo envuelve | v1.3 (septiembre de 2026) | **Adoptar** cuando llegue el 3D |
| glTF-Transform | CLI en TypeScript para optimizar glTF | estable; versión sin verificar | **Adoptar** cuando llegue el 3D |
| Forma | Modelado poliédrico sin interfaz, para agentes; en Rust, licencia GPL-3.0; exporta GLB | v0.4.5 (diciembre de 2026), proyecto de días (dudoso) | **Vigilar.** Es la «alternativa a Blender» que circula, pero no modela comida y la GPL limita su uso |
| Bevy, wgpu | Motor de juegos y capa WebGPU | Bevy 0.20, wgpu 31 | **No.** Pesan demasiado para una PWA. El visor decidido es `<model-viewer>` |

### 3.2 Video

| Herramienta | Qué es | Veredicto |
|---|---|---|
| HyperFrames | HTML a video, para agentes. Renderiza con Chrome sin ventana y codifica con FFmpeg. No es Rust | **Seguir usándolo y fijar la versión:** sale una nueva casi cada día (v0.10.46 el 15 de diciembre) |
| Remotion | React a video. Desde la v4 trae un binario Rust | **Vigilar.** Su licencia tiene condiciones comerciales: revisarla antes de cualquier uso pagado |
| Mediabunny | Lee, escribe y convierte video con WebCodecs, sin FFmpeg; en TypeScript, licencia MPL-2.0 | **Probar** para recortes y conversiones pequeñas de los videos de marketing |
| rav1d, gstreamer-rs, editores de video en Rust | Decodificador AV1, enlaces a GStreamer y editores jóvenes | **No.** Ninguno reemplaza a FFmpeg hoy |

### 3.3 Gestores de tareas para agentes (el «task manager»)

| Herramienta | Qué es | Veredicto |
|---|---|---|
| Worktrunk | CLI en Rust para worktrees de git, pensada para agentes en paralelo | **Probar** en la laptop: es lo que hace a mano la maestra local (un worktree por tarea) |
| Vibe Kanban | Tablero con un worktree por tarea; maneja Claude Code y otros agentes; Rust y Node | **Vigilar.** La empresa que lo hacía cerró en abril de 2026 y sigue como proyecto comunitario. Carta ya tiene su tablero en 04 y la orquestación en `/orquestar` |

### 3.4 Diseño y animación

| Herramienta | Qué es | Veredicto |
|---|---|---|
| Graphite | Editor vectorial y de mapas de bits; en Rust | **Probar** para ilustraciones de marketing y los estados vacíos |
| Rive, dotLottie/ThorVG | Motores de animación con WASM | **No por ahora.** Cuestan bundle y el catálogo se resuelve con CSS (regla 20) |
| Tauri | Apps de escritorio con webview | **No.** Carta es una PWA |

## 4. Novedades del stack actual

**Stack actual:**
- Frontend: Vite 7.3.7, React 18.3.1, TypeScript 5.9.3, Vitest 5.1.2, CSS Modules, sin linter de JS.
- Backend: uv, ruff, mypy, FastAPI, uvicorn y SQLAlchemy con asyncpg.

**Playwright no está declarado en `frontend/package.json`.** Los guiones de `frontend/scripts/` lo cargan con `require('playwright')`, porque «ya viene en el entorno de agente» (el de la nube). En la laptop no está.

| Actual → candidata | Qué gana Carta | Veredicto |
|---|---|---|
| Resortes `cubic-bezier` → CSS `linear()` | Resorte con física real (rigidez 300, amortiguación 20) sin un solo KB de JS. Funciona en todos los navegadores desde 2023 | **Fase 4** (T-4.11). Es lo que más rinde por lo que cuesta |
| `@starting-style` | Entradas sin JS | **Fase 4** como mejora progresiva |
| Vite 7 → 8 con Rolldown, en Rust (PR 96), junto con `@vitejs/plugin-react` 6 (PR 95) | Builds mucho más rápidos y Lightning CSS. El PR 96 pasa la CI, presupuesto incluido; el 95 exige Vite 8 | **Fase 4**, los dos juntos. Revisar `chunkFileNames` en `vite.config.ts` y `scripts/armazon.mjs`. Decide Calvin |
| TypeScript 5.9 → 7 nativo (PR 94) | `tsc -b` mucho más rápido | **Siguiente fase.** `openapi-typescript` pide TS 5 y la CI falla con ERESOLVE |
| Sin linter de JS → Oxlint (Rust) | Lint con tipos, estable desde julio de 2026 | **Opcional** en Fase 4 |
| mypy → ty 1.0 (Astral, en Rust; 1 de diciembre de 2026) | Mucho más rápido y reconoce Pydantic | **Siguiente fase**, primero en paralelo con mypy. Cambiarlo toca CLAUDE.md y la CI |
| uvicorn → granian (Rust) | Quizá más rendimiento, según cifras de terceros | **No.** Las reglas de IP del borde (`FORWARDED_ALLOW_IPS`) dependen de uvicorn |
| React 18 → 19.3 con `<ViewTransition>` | Transiciones nativas entre pantallas | **Siguiente fase.** Es un salto mayor (el PR 83 se cerró por eso) |
| Motion (mini) | Genera `linear()` por ti, con unos 2.5 KB | **No.** El CSS cubre el caso |

## 5. PRs mayores de Dependabot (los decide Calvin)

| PR | Cambio | CI | Recomendación de la maestra |
|---|---|---|---|
| 87 | `sqlalchemy` 2.1.8 → 2.1.10 | Roja: una prueba compara el nombre de la clase de error (`DataError` en vez de `DBAPIError`) | **Siguiente fase**, con una revisión de `app/core/idempotencia.py` y `app/services/orden.py`: la 2.1 envuelve más errores del controlador |
| 89 | `sentry-sdk` 2 → 3 | Verde. Hoy no se usa en `app/` | **Fusionarlo antes de T-4.2**, para escribir la observabilidad directo en la 3.x (sin el extra `[fastapi]`) |
| 90 | `pypdf` 6 → 7.3 | Verde | **Fase 4.** Trae límites contra PDFs maliciosos, útiles para importar menús. Hay que cambiar el pin `<7` |
| 94 | `typescript` 7 | Roja | Siguiente fase (ver §4) |
| 95 + 96 | `plugin-react` 6 + `vite` 8 | 96 verde, 95 roja sin el 96 | Fase 4, juntos (ver §4) |

## 6. Fuentes

- **Videos:** cuatro *reels* públicos que compartió Calvin. Los enlaces no se anotan porque llevan identificadores de quien comparte.
- **Herramientas:** las páginas de GitHub y la API pública de *releases*:
  - `heygen-com/hyperframes`, `remotion-dev/remotion`, `Vanilagy/mediabunny`, `memorysafety/rav1d`;
  - `ArthurBrussee/brush`, `zeux/meshoptimizer`, `donmccurdy/glTF-Transform`, `gfx-rs/wgpu`, `bevyengine/bevy`;
  - `BloopAI/vibe-kanban` y su aviso de cierre en `vibekanban.com/blog/shutdown`, `max-sixty/worktrunk`;
  - `GraphiteEditor/Graphite`, `rive-app/rive-runtime`, `LottieFiles/dotlottie-rs`, `thorvg/thorvg`, `tauri-apps/tauri`;
  - `osrepos.com` (Forma).
- **Stack:**
  - TypeScript 7.0 (devblogs.microsoft.com, 8 de julio de 2026);
  - Vite 8 y 8.4 (vite.dev/blog);
  - React 19.3 (react.dev/blog, 9 de septiembre de 2026);
  - ty 1.0 (astral.sh/blog/ty, 1 de diciembre de 2026);
  - Pyrefly 1.0 (pyrefly.org);
  - Oxlint con tipos (oxc.rs, 22 de julio de 2026);
  - `linear()` (web-features-explorer);
  - Motion (motion.dev, tamaños de terceros);
  - SQLAlchemy 2.1 (docs.sqlalchemy.org);
  - Sentry Python 3 (docs.sentry.io);
  - pypdf (changelog en readthedocs).
- **Sin verificar:**
  - el soporte de las animaciones ligadas al scroll en Firefox y Safari;
  - las versiones vigentes de uv, ruff y asyncpg;
  - la integración de react-router 7 con `<ViewTransition>`;
  - el peso real del bundle con Vite 8 en este repositorio.
