import assert from 'node:assert/strict';
import test from 'node:test';
import { productSearch, productSearchCursor } from '../src/products/search.ts';

const id = '00000000-0000-0000-0000-000000000001';
test('T65 cursor enlazado al término, con Unicode máximo y sin comodines implícitos', () => {
  for (const term of ['', 'Artículo', ' %_\\ ', '😀'.repeat(120)]) {
    const q = term.trim(); const after = productSearchCursor(q, id);
    assert.ok(after.length <= 1024);
    assert.deepEqual(productSearch({ q: term, after }), { term: q, after: id });
    assert.throws(() => productSearch({ q: q + 'x', after }), { code: 'INVALID_INPUT' });
  }
});
test('T65 rechaza consultas/cursor inválidos sin relajar el contrato del catálogo', () => {
  for (const query of [{}, { q: ['a'] }, { q: 'a'.repeat(121) }, { q: 'a\0' }, { q: 'a\n' }, { q: '', limit: 1000 },
    { q: '', after: '' }, { q: '', after: ['abc'] }, { q: '', after: 'a'.repeat(1025) },
    { q: '', after: productSearchCursor('', id) + '=' },
    ...[[2,'',id],[1,'',id,'extra'],[1,'','invalid'],[1,'different',id],null].map(value => ({ q: '', after: Buffer.from(JSON.stringify(value)).toString('base64url') }))]) {
    assert.throws(() => productSearch(query), { code: 'INVALID_INPUT' });
  }
});
