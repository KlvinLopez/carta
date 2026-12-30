# Imagen portable de Carta (T-0.6, ADR-015): una sola imagen sirve la API y la PWA, sin proxy
# delante y sin saber en qué proveedor corre (Railway hoy; VM con Compose en deploy/vps/).
#
#   docker build -t carta .
#   docker run -p 8000:8000 --env-file .env carta
#
# La migración NO corre aquí: la corre el comando previo al despliegue
# (`uv run python scripts/predespliegue.py`, T-0.7) o el servicio `migracion` de
# deploy/vps/docker-compose.yml.

# ---------- Etapa 1: la PWA (frontend/dist) ----------
FROM node:22-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS frontend
WORKDIR /src/frontend
ENV CI=true
COPY frontend/package.json frontend/package-lock.json ./
# El build necesita las devDependencies (tsc, vite): sin --omit=dev.
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
# La configuración web de Firebase Auth se hornea en el bundle (frontend/src/admin/acceso/proveedor.ts
# lee import.meta.env.VITE_FIREBASE_*): Railway pasa las variables del servicio como build args;
# a mano, `docker build --build-arg VITE_FIREBASE_API_KEY=… …`. Sin ellas la imagen se construye
# igual y el panel del operador dice «acceso sin configurar». No son secretos: viajan al navegador.
ARG VITE_FIREBASE_API_KEY
ARG VITE_FIREBASE_AUTH_DOMAIN
ARG VITE_FIREBASE_PROJECT_ID
ARG VITE_FIREBASE_APP_ID
# DSN de Sentry para la PWA (T-4.2; no es secreta): sin ella la PWA no lo carga. La API lee la misma
# variable en ejecución para abrir `connect-src` de la CSP sólo a su host de ingesta.
ARG VITE_SENTRY_DSN
ENV VITE_FIREBASE_API_KEY=$VITE_FIREBASE_API_KEY \
    VITE_FIREBASE_AUTH_DOMAIN=$VITE_FIREBASE_AUTH_DOMAIN \
    VITE_FIREBASE_PROJECT_ID=$VITE_FIREBASE_PROJECT_ID \
    VITE_FIREBASE_APP_ID=$VITE_FIREBASE_APP_ID \
    VITE_SENTRY_DSN=$VITE_SENTRY_DSN
# Marcha atrás del service worker (T-2.7, deploy/README.md): con `VITE_SW_APAGADO=1` como variable del
# servicio, el build genera un `sw.js` que se da de baja y vacía las cachés de los teléfonos, y la
# página deja de registrar uno nuevo. Sin la variable (lo normal) sale el worker de siempre.
ARG VITE_SW_APAGADO
ENV VITE_SW_APAGADO=$VITE_SW_APAGADO
RUN npm run build

# ---------- Etapa 2: la API ----------
FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016 AS api
COPY --from=ghcr.io/astral-sh/uv:0.11.32@sha256:df4cae8f3a96d175e2e5f992e597550000edbe78fdc2594d5cd8de1a217f504c /uv /uvx /bin/

# PYTHONIOENCODING: con stdout no UTF-8 una ruta con acento perdería su línea de acceso.
ENV PYTHONIOENCODING=utf-8 \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_CACHE_DIR=/tmp/uv-cache \
    PATH="/app/.venv/bin:$PATH"

RUN groupadd --system carta \
    && useradd --system --gid carta --home-dir /app --shell /usr/sbin/nologin carta

WORKDIR /app

# Dependencias primero: la capa se reutiliza mientras no cambien pyproject.toml ni uv.lock.
# Sin `--mount=type=cache` (T-0.7): el builder de Railway rechaza los cache mounts que no llevan
# `id=s/<id-del-servicio>-<ruta>`, y ese id ataría la imagen a un proveedor. `--no-cache` deja la
# caché de uv fuera de la capa.
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev --no-install-project --no-cache

# Sólo lo que la imagen necesita (ver .dockerignore para lo que nunca entra).
COPY README.md alembic.ini ./
COPY app/ app/
# Los textos legales que se publican (ADR-027), uno por uno, y sus versiones congeladas: nada más de
# docs/ entra. Cambian juntos con `.dockerignore` y con `TEXTOS` de app/core/versiones_legales.py.
COPY docs/legal/aviso-de-privacidad.md docs/legal/aviso-corto-comensal.md docs/legal/aviso-del-personal.md docs/legal/aviso-del-dueno.md docs/legal/terminos.md docs/legal/condiciones-del-comensal.md docs/legal/acerca.md docs/legal/frases-de-las-pantallas.md docs/legal/
COPY docs/legal/versiones/ docs/legal/versiones/
COPY migrations/ migrations/
COPY scripts/ scripts/
COPY deploy/uvicorn_log.json deploy/uvicorn_log.json
RUN uv sync --locked --no-dev --no-cache

COPY --from=frontend /src/frontend/dist frontend/dist

# En tiempo de ejecución `uv run` no sincroniza ni escribe nada: el entorno ya está completo y
# el usuario no tiene permiso de escritura sobre /app (el código es de root, sólo lectura).
# FORWARDED_ALLOW_IPS=*: uvicorn sólo confía X-Forwarded-* desde 127.0.0.1; detrás del proxy de
# Railway o de Caddy `request.url.scheme` sería `http` (307 con Location http://, cookies
# Secure, URLs de QR). Ojo: con `*` `request.client.host` es el PRIMER elemento de
# X-Forwarded-For, el que escribe el cliente: no sirve para límites ni para `ip_hash`; la IP del
# cliente sale de app.api.publico.limites.ip_de_peticion (T-2.8: CF-Connecting-IP sólo con la
# cabecera secreta del borde, X-Carta-Borde = SECRETO_DEL_BORDE).
# ENTORNO=produccion por defecto (T-4.10): una imagen sin la variable no arranca en desarrollo
# (Swagger, /almacen, sin validar SECRET_KEY): `Settings` exige los secretos de producción y el
# proceso muere. Staging y producción lo fijan en Railway; docker-compose y la CI lo pasan explícito.
ENV UV_NO_SYNC=1 \
    FORWARDED_ALLOW_IPS=* \
    ENTORNO=produccion

USER carta
EXPOSE 8000

# GET a /health con la librería estándar (la imagen no trae curl). PORT lo pone Railway.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c 'import os, sys, urllib.request as u; sys.exit(0 if u.urlopen("http://127.0.0.1:%s/health" % os.environ.get("PORT", "8000"), timeout=3).status == 200 else 1)'

# `exec` deja a uvicorn como PID 1 (recibe SIGTERM y apaga a los workers con gracia).
# --log-config: con --workers N el supervisor escribiría texto plano; el JSON lo deja en una
# línea JSON por evento con el mismo formateador de la aplicación (deploy/uvicorn_log.json).
# WORKERS debe ser un entero ≥ 1: uvicorn con `--workers abc` moriría con una traza poco clara.
# `--timeout-graceful-shutdown 3` (ADR-018, T-3.20): las líneas de avisos no terminan solas y
# uvicorn esperaría todo el plazo del apagado; a los 3 s las cierra en orden (el `retry: 3000`
# del `hola` trae de vuelta al teléfono). Railway da esos segundos con
# `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=5` (deploy/railway/README.md). Sin `--limit-concurrency`:
# contaría cada línea abierta.
# `--timeout-keep-alive 130` (T-4.136): de fábrica uvicorn cierra a los 5 s la conexión que nadie
# usa. Si un proxy la guarda más, lo que mande en el instante del cierre es un 502 que la aplicación
# no recibe (un pedido, un «Atender»). En la VM, Caddy la guarda 120 s y cloudflared 90 s. Railway
# sólo publica 60 s, y son los de la conexión con el cliente: cuánto guarda las que tiene con la
# aplicación no se sabe. 130 pasa de las tres cifras; si alguno guardara más, el corte seguiría,
# más raro, y nada empeora. Al apagar, uvicorn cierra las calladas de inmediato. Lo ata
# tests/unit/test_despliegue.py.
CMD ["sh", "-c", "case \"${WORKERS:-2}\" in ''|*[!0-9]*|0) echo \"WORKERS debe ser un entero >= 1, no '${WORKERS:-}'\" >&2; exit 1;; esac; exec uvicorn app.main:app --host 0.0.0.0 --port \"${PORT:-8000}\" --workers \"${WORKERS:-2}\" --timeout-keep-alive 130 --timeout-graceful-shutdown 3 --log-config deploy/uvicorn_log.json"]
