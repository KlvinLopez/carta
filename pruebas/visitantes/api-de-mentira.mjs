/**
 * Una API de Anthropic de mentira, en 127.0.0.1, para ver **qué le manda el CLI al modelo** sin gastar nada ni usar
 * ninguna credencial (T-4.68, AC-46.6). Guarda sólo los cuerpos de las peticiones, nunca las cabeceras. Contesta lo
 * que diga `guion(numero, cuerpo)`: bloques `tool_use` o `text`.
 *
 * También sirve de intermediario HTTP (`HTTP_PROXY`): así el CLI cree que habla con la API de verdad, que es cuando usa
 * sus «Message Threads». Nada sale de esta máquina: todo `CONNECT` se niega.
 */
import { createServer } from 'node:http';
import * as zlib from 'node:zlib';

/** Para la guarda del tamaño: unos 4 caracteres por token. [supuesto] */
const pesoEnTokens = (texto) => Math.ceil(texto.length / 4);

export async function abrirApiDeMentira(guion) {
  const cuerpos = [];
  const servidor = createServer((peticion, salida) => {
    const trozos = [];
    peticion.on('data', (t) => trozos.push(t));
    peticion.on('end', () => {
      let crudo = Buffer.concat(trozos);
      const comprimido = { gzip: zlib.gunzipSync, zstd: zlib.zstdDecompressSync }[peticion.headers['content-encoding']];
      if (comprimido) crudo = comprimido(crudo);
      // Como intermediario llega la dirección entera.
      const { pathname } = new URL(peticion.url, 'http://api.anthropic.com');
      const texto = crudo.toString('utf8');
      const json = (estado, datos) => salida.writeHead(estado, { 'content-type': 'application/json' }).end(JSON.stringify(datos));
      if (peticion.method !== 'POST' || !pathname.startsWith('/v1/messages')) return json(404, {});
      if (pathname.startsWith('/v1/messages/count_tokens')) return json(200, { input_tokens: pesoEnTokens(texto) });
      let cuerpo;
      try {
        cuerpo = JSON.parse(texto);
      } catch {
        return json(400, {});
      }
      cuerpos.push(cuerpo);
      const bloques = guion(cuerpos.length, cuerpo);
      const fin = bloques.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn';
      // Con forma de id de verdad: sin ella el CLI no sigue un hilo.
      const mensaje = { id: `msg_${String(cuerpos.length).padStart(24, '0')}`, type: 'message', role: 'assistant', model: cuerpo.model, content: [], stop_reason: null, stop_sequence: null };
      const uso = { input_tokens: pesoEnTokens(texto), output_tokens: 1 };
      if (!cuerpo.stream) return json(200, { ...mensaje, content: bloques, stop_reason: fin, usage: uso });
      salida.writeHead(200, { 'content-type': 'text/event-stream' });
      const evento = (type, datos) => salida.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...datos })}\n\n`);
      evento('message_start', { message: { ...mensaje, usage: uso } });
      bloques.forEach((bloque, index) => {
        const herramienta = bloque.type === 'tool_use';
        evento('content_block_start', { index, content_block: herramienta ? { ...bloque, input: {} } : { type: 'text', text: '' } });
        evento('content_block_delta', { index, delta: herramienta ? { type: 'input_json_delta', partial_json: JSON.stringify(bloque.input) } : { type: 'text_delta', text: bloque.text } });
        evento('content_block_stop', { index });
      });
      evento('message_delta', { delta: { stop_reason: fin, stop_sequence: null }, usage: { output_tokens: 10 } });
      evento('message_stop', {});
      salida.end();
    });
  });
  servidor.on('connection', (enchufe) => enchufe.on('error', () => {}));
  servidor.on('connect', (_, enchufe) => enchufe.end('HTTP/1.1 403 Forbidden\r\n\r\n'));
  await new Promise((listo) => servidor.listen(0, '127.0.0.1', listo));
  return {
    url: `http://127.0.0.1:${servidor.address().port}`,
    cuerpos,
    cerrar: () => {
      servidor.closeAllConnections();
      servidor.close();
    },
  };
}
