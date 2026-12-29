/**
 * El teléfono como servidor MCP (Streamable HTTP, sólo en 127.0.0.1) para que el modelo lo use como sus únicas
 * herramientas (T-4.68). Sin dependencias: sólo lo que un cliente MCP pide a un servidor de herramientas.
 *
 * Las llamadas van en fila: una persona no toca dos cosas a la vez, aunque el modelo las pida juntas.
 */
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

import { herramientas } from './telefono.mjs';

export const NOMBRE = 'telefono';

export async function abrirMcp(telefono) {
  const lista = herramientas(telefono.puedeEnsenar);
  const ruta = `/mcp/${randomBytes(16).toString('hex')}`;
  let fila = Promise.resolve();

  const llamar = (nombre, args) => {
    const turno = fila.then(async () => {
      if (!lista.some((h) => h.name === nombre)) return { content: [{ type: 'text', text: 'No puedes hacer eso con un teléfono.' }], isError: true };
      try {
        const r = await telefono[nombre](args ?? {});
        const content = [];
        if (r.texto) content.push({ type: 'text', text: r.texto });
        if (r.imagen) content.push({ type: 'image', data: r.imagen, mimeType: 'image/png' });
        if (content.length === 0) content.push({ type: 'text', text: 'Hecho.' });
        return { content };
      } catch {
        // Nunca el texto del error: es de la herramienta, no de lo que una persona ve.
        return { content: [{ type: 'text', text: 'El teléfono no respondió. Vuelve a mirar.' }], isError: true };
      }
    });
    fila = turno.catch(() => {});
    return turno;
  };

  async function responder(mensaje) {
    const { method, params } = mensaje;
    if (method === 'initialize') {
      return { protocolVersion: params?.protocolVersion ?? '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: NOMBRE, version: '1' } };
    }
    if (method === 'ping') return {};
    if (method === 'tools/list') return { tools: lista };
    if (method === 'tools/call') return llamar(params?.name, params?.arguments);
    return undefined;
  }

  const servidor = createServer((peticion, salida) => {
    if (peticion.url !== ruta) return salida.writeHead(404).end();
    if (peticion.method === 'DELETE') return salida.writeHead(200).end();
    if (peticion.method !== 'POST') return salida.writeHead(405, { allow: 'POST, DELETE' }).end();
    const trozos = [];
    peticion.on('data', (t) => trozos.push(t));
    peticion.on('end', async () => {
      let mensaje;
      try {
        mensaje = JSON.parse(Buffer.concat(trozos).toString('utf8'));
      } catch {
        return salida.writeHead(400).end();
      }
      if (mensaje.id === undefined) return salida.writeHead(202).end(); // una notificación
      const result = await responder(mensaje);
      const cuerpo = result === undefined ? { jsonrpc: '2.0', id: mensaje.id, error: { code: -32601, message: 'Method not found' } } : { jsonrpc: '2.0', id: mensaje.id, result };
      salida.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(cuerpo));
    });
  });
  await new Promise((listo) => servidor.listen(0, '127.0.0.1', listo));
  const url = `http://127.0.0.1:${servidor.address().port}${ruta}`;
  return {
    url,
    nombres: lista.map((h) => `mcp__${NOMBRE}__${h.name}`),
    cerrar: () => {
      servidor.closeAllConnections();
      servidor.close();
    },
  };
}
