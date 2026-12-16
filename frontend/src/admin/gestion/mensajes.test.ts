import { describe, expect, it } from 'vitest';
import { ErrorApi } from '../../compartido/http';
import { esperaEnPalabras, mensajeDe, noSeAplico } from './mensajes';

describe('mensajes del panel ante un 429 (T-4.1)', () => {
  it('un 429 conserva el PIN tecleado: el servidor no aplicó nada', () => {
    expect(noSeAplico(new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'Demasiadas peticiones; espera un momento.', {}, null, 12))).toBe(true);
    expect(noSeAplico(new ErrorApi(409, 'CONFLICTO', 'Ya existe.'))).toBe(false);
  });

  it('un 429 dice cuánto esperar con su Retry-After', () => {
    const limite = new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'Demasiadas peticiones; espera un momento.', {}, null, 12);
    expect(mensajeDe(limite, 'x')).toBe('Demasiadas peticiones; espera un momento. Podrás volver a intentarlo en 12 segundos.');
    const cuota = new ErrorApi(429, 'CUOTA_DE_IMPORTACIONES', 'Ya subiste muchas cartas hoy.', { cuota_diaria: 10 }, null, 20 * 3600);
    expect(mensajeDe(cuota, 'x')).toBe('Ya subiste muchas cartas hoy. Podrás volver a intentarlo mañana.');
  });

  it('sin Retry-After, o con otro estado, queda el mensaje del servidor', () => {
    expect(mensajeDe(new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'Espera.'), 'x')).toBe('Espera.');
    expect(mensajeDe(new ErrorApi(503, 'SERVICIO_OCUPADO', 'Ocupado.', {}, null, 30), 'x')).toBe('Ocupado.');
    expect(mensajeDe(new Error('otra'), 'por defecto')).toBe('por defecto');
  });

  it.each([
    [1, 'Podrás volver a intentarlo en un segundo.'],
    [59, 'Podrás volver a intentarlo en 59 segundos.'],
    [60, 'Podrás volver a intentarlo en un minuto.'],
    [125, 'Podrás volver a intentarlo en 3 minutos.'],
    [3600, 'Podrás volver a intentarlo en una hora.'],
    [3 * 3600, 'Podrás volver a intentarlo en unas 3 horas.'],
    [7 * 3600, 'Podrás volver a intentarlo mañana.'],
  ])('%i s → %s', (segundos, texto) => {
    expect(esperaEnPalabras(segundos)).toBe(texto);
  });
});
