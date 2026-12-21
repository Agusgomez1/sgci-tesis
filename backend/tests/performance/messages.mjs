import { createInterface } from 'node:readline';
import { once } from 'node:events';

export function messages(input, output) {
  const lines = createInterface({input,crlfDelay:Infinity});
  const iterator = lines[Symbol.asyncIterator]();
  return {
    async send(message) {
      if (!output.write(JSON.stringify(message)+'\n')) await once(output,'drain');
    },
    async next(kind) {
      const {value,done} = await iterator.next();
      if (done) throw Error('CP-18: el otro equipo se desconectó.');
      let parsed;
      try { parsed=JSON.parse(value); } catch { throw Error('CP-18: mensaje de coordinación inválido.'); }
      if (parsed.kind !== kind) throw Error('CP-18: fase de coordinación inesperada.');
      return parsed;
    },
    close() { lines.close(); }
  };
}
