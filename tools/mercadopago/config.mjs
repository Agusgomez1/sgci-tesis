// No values from configuration or provider responses may enter a report/error.
const fields = ['version', 'integration', 'environment', 'country', 'applicationId', 'expectedUserId', 'credentialOrigin', 'accessToken'];
const idPattern = /^[1-9][0-9]{0,19}$/;
const tokenPattern = /^[A-Za-z0-9._~+/=-]{20,4096}$/;
const state = (value, valid) => value === '' || value === undefined ? 'ausente' : valid ? 'válido' : 'inconsistente';

export function validateConfig(value, integration) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { formato: 'inconsistente' };
  return {
    formato: Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key)) ? 'válido' : 'inconsistente',
    version: state(value.version, value.version === 1),
    integracion: state(value.integration, value.integration === integration),
    ambienteDeclarado: state(value.environment, value.environment === 'test'),
    paisDeclarado: state(value.country, value.country === 'AR'),
    aplicacion: state(value.applicationId, typeof value.applicationId === 'string' && idPattern.test(value.applicationId)),
    cuentaEsperada: state(value.expectedUserId, typeof value.expectedUserId === 'string' && idPattern.test(value.expectedUserId)),
    origenDeclarado: state(value.credentialOrigin, value.credentialOrigin === 'panel_pruebas'),
    token: state(value.accessToken, typeof value.accessToken === 'string' && tokenPattern.test(value.accessToken)),
  };
}

export function isValid(report) { return Object.values(report).every(value => value === 'válido'); }

export function validateSeparation(qr, point) {
  // A shared collector or identical token is not evidence that the apps must be recreated.
  return {
    aplicacionesSeparadas: qr.applicationId !== point.applicationId ? 'válido' : 'inconsistente',
    cuentaUnica: qr.expectedUserId === point.expectedUserId ? 'válido' : 'inconsistente',
  };
}

export function summarizeIdentity(body, expectedUserId) {
  const responseId = typeof body?.id === 'number' && Number.isSafeInteger(body.id) ? String(body.id) : body?.id;
  const compare = (value, expected) => value === undefined ? 'NO VERIFICADO' : value === expected ? 'válido' : 'inconsistente';
  return {
    accesoIdentidad: 'válido',
    cuentaEsperada: compare(responseId, expectedUserId),
    pais: compare(body?.country_id, 'AR'),
    sitio: compare(body?.site_id, 'MLA'),
    usuarioDePrueba: Array.isArray(body?.tags) && body.tags.includes('test_user') ? 'válido' : 'NO VERIFICADO',
    vinculoTokenAplicacion: 'NO VERIFICADO',
    permisosDeCobro: 'NO VERIFICADO',
    recursos: 'NO VERIFICADO',
  };
}
