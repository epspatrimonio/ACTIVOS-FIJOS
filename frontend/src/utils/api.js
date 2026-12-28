const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8000/api';

/**
 * Orden personalizado de localidades.
 */
export const LOCALIDAD_ORDER = ['LA MERCED', 'SAN RAMON', 'SAN RAMÓN', 'PICHANAKI', 'OXAPAMPA', 'VILLA RICA', 'SATIPO'];

/**
 * Normaliza una cadena eliminando tildes/diacríticos y espacios extra en minúsculas.
 */
export function normSearch(str) {
  if (str === undefined || str === null) return '';
  return String(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Evalúa si todos los tokens de búsqueda (separados por espacio, sin tildes) coinciden
 * en el conjunto de campos o texto pre-indexado.
 */
export function matchesMultiWordSearch(fieldsOrBlob, query) {
  const qNorm = normSearch(query);
  if (!qNorm) return true;
  const tokens = qNorm.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const blob = Array.isArray(fieldsOrBlob)
    ? fieldsOrBlob.filter((v) => v !== undefined && v !== null && v !== '').map(normSearch).join(' ')
    : normSearch(fieldsOrBlob);
  return tokens.every((t) => blob.includes(t));
}

/**
 * Ordena un array de localidades ({ value, label }) según el orden personalizado.
 */
export function sortLocalidades(localidades) {
  return [...localidades].sort((a, b) => {
    const ia = LOCALIDAD_ORDER.findIndex(o => o === (a.label || '').toUpperCase());
    const ib = LOCALIDAD_ORDER.findIndex(o => o === (b.label || '').toUpperCase());
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return (a.label || '').localeCompare(b.label || '');
  });
}

export function getDashboardUrl() {
  if (typeof window !== 'undefined' && window.location.port === '5173') {
    const host = window.location.hostname || '127.0.0.1';
    return `http://${host}:8000/public/`;
  }
  if (API_BASE_URL.startsWith('http')) {
    return API_BASE_URL.replace(/\/api\/?$/, '/public/');
  }
  return '/public/';
}

export function parseTokenPayload(token) {
  if (!token || typeof token !== 'string') return null;
  try {
    const parts = token.split('.');
    if (parts.length < 2) return null;
    const base64Url = parts[0];
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const jsonStr = atob(padded);
    return JSON.parse(jsonStr);
  } catch (e) {
    return null;
  }
}

export function getTokenRemainingMs() {
  const token = localStorage.getItem('authToken');
  if (!token) return 0;
  const payload = parseTokenPayload(token);
  if (!payload || !payload.exp) return 0;
  return (payload.exp * 1000) - Date.now();
}

export function isTokenValid() {
  const isLogged = localStorage.getItem('isLoggedIn') === 'true';
  const remaining = getTokenRemainingMs();
  if (!isLogged || remaining <= 10000) {
    if (isLogged || localStorage.getItem('authToken')) {
      localStorage.removeItem('authToken');
      localStorage.removeItem('isLoggedIn');
      localStorage.removeItem('userEmail');
      try {
        sessionStorage.setItem(
          'authExpiredReason',
          'Las credenciales de la sesión anterior han vencido. Por favor, ingrese su clave nuevamente.'
        );
      } catch (e) {}
    }
    return false;
  }
  return true;
}

export function getAuthHeaders() {
  const token = localStorage.getItem('authToken');
  return token ? { 'Authorization': `Bearer ${token}` } : {};
}

export async function loginUser(email, password) {
  const response = await fetch(`${API_BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });

  if (!response.ok) {
    await handleResponseError(response, 'Error al autenticar usuario.', true);
  }

  const data = await response.json();
  if (data.access_token) {
    localStorage.setItem('authToken', data.access_token);
    localStorage.setItem('isLoggedIn', 'true');
    localStorage.setItem('userEmail', data.user?.email || email);
    try {
      sessionStorage.removeItem('authExpiredReason');
    } catch (e) {}
  }
  return data;
}

export async function verifySession() {
  const token = localStorage.getItem('authToken');
  if (!token || !isTokenValid()) {
    logoutUser('Las credenciales han vencido. Por favor, inicie sesión nuevamente.');
    return false;
  }
  try {
    const response = await fetch(`${API_BASE_URL}/auth/me`, {
      headers: { ...getAuthHeaders() },
    });
    if (response.status === 401) {
      logoutUser('Las credenciales han vencido. Por favor, inicie sesión nuevamente.');
      return false;
    }
    return response.ok;
  } catch (e) {
    return isTokenValid();
  }
}

export async function refreshSessionToken() {
  const token = localStorage.getItem('authToken');
  if (!token || !isTokenValid()) return false;
  try {
    const response = await fetch(`${API_BASE_URL}/auth/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
    });
    if (response.status === 401) {
      logoutUser('Las credenciales han vencido. Por favor, inicie sesión nuevamente.');
      return false;
    }
    if (!response.ok) return false;
    const data = await response.json();
    if (data.access_token) {
      localStorage.setItem('authToken', data.access_token);
      localStorage.setItem('isLoggedIn', 'true');
      return true;
    }
    return false;
  } catch (e) {
    return false;
  }
}

export function logoutUser(reason = null) {
  localStorage.removeItem('authToken');
  localStorage.removeItem('isLoggedIn');
  localStorage.removeItem('userEmail');
  if (reason) {
    try {
      sessionStorage.setItem('authExpiredReason', reason);
    } catch (e) {}
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('auth:logout', { detail: { reason } }));
  }
}

async function handleResponseError(response, defaultMsg, isLoginRequest = false) {
  const errorData = await response.json().catch(() => ({}));
  let msg = errorData.detail;
  if (msg && typeof msg === 'object') {
    if (Array.isArray(msg)) {
      msg = msg.map(e => {
        const fieldName = e.loc ? e.loc[e.loc.length - 1] : 'campo';
        return `${fieldName}: ${e.msg}`;
      }).join(', ');
    } else {
      msg = JSON.stringify(msg);
    }
  }
  if (response.status === 401 && !isLoginRequest) {
    const expMsg = msg || 'Las credenciales han vencido. El sistema se ha cerrado por seguridad; por favor inicie sesión nuevamente.';
    logoutUser(expMsg);
    msg = expMsg;
  }
  throw new Error(msg || defaultMsg);
}

/**
 * Obtiene la lista de activos del backend local.
 * Soporta filtros opcionales de estado_activo e id_sucursal.
 */
export async function fetchActivos(filters = {}) {
  const url = new URL(`${API_BASE_URL}/activos`, window.location.origin);

  if (filters.estado_activo) {
    url.searchParams.append('estado_activo', filters.estado_activo);
  }
  if (filters.id_sucursal) {
    url.searchParams.append('id_sucursal', filters.id_sucursal);
  }
  if (filters.cuenta_contable) {
    url.searchParams.append('cuenta_contable', filters.cuenta_contable);
  }
  if (filters.centro_costo) {
    url.searchParams.append('centro_costo', filters.centro_costo);
  }

  const response = await fetch(url.toString(), {
    headers: {
      ...getAuthHeaders(),
    }
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al cargar los activos.');
  }
  return response.json();
}

export async function fetchUltimasActas(documentoTipo = null) {
  const url = new URL(`${API_BASE_URL}/activos/ultimas-actas`, window.location.origin);
  if (documentoTipo) {
    url.searchParams.append('documento_tipo', documentoTipo);
  }
  const response = await fetch(url.toString(), {
    headers: {
      ...getAuthHeaders(),
    }
  });
  if (!response.ok) throw new Error('Error al cargar las últimas actas.');
  return response.json();
}

/**
 * Registra un nuevo activo en la base de datos local.
 */
export async function createActivo(activoData) {
  const response = await fetch(`${API_BASE_URL}/activos`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(activoData),
  });

  if (!response.ok) {
    await handleResponseError(response, 'Error al registrar el activo.');
  }
  return response.json();
}

/**
 * Desencadena la sincronización pública (exportación de activos.json).
 */
export async function sincronizarPublico() {
  const response = await fetch(`${API_BASE_URL}/activos/sincronizar-publico`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
  });

  if (!response.ok) {
    await handleResponseError(response, 'Error al sincronizar el dashboard público.');
  }
  return response.json();
}

// ── Listas de dimensiones (para selectores del formulario) ──────────────────

export async function fetchSucursales() {
  const response = await fetch(`${API_BASE_URL}/listas/sucursales`);
  if (!response.ok) throw new Error('Error al cargar sucursales.');
  return response.json();
}

export async function fetchSubcategorias() {
  const response = await fetch(`${API_BASE_URL}/listas/subcategorias`);
  if (!response.ok) throw new Error('Error al cargar subcategorías.');
  return response.json();
}

export async function fetchPuestos(id_sucursal = null) {
  const url = new URL(`${API_BASE_URL}/listas/puestos`, window.location.origin);
  if (id_sucursal) url.searchParams.append('id_sucursal', id_sucursal);
  const response = await fetch(url.toString());
  if (!response.ok) throw new Error('Error al cargar puestos.');
  return response.json();
}

export async function fetchPersonal() {
  const response = await fetch(`${API_BASE_URL}/listas/personal`);
  if (!response.ok) throw new Error('Error al cargar personal.');
  return response.json();
}

export async function fetchLocalidades() {
  const response = await fetch(`${API_BASE_URL}/listas/localidades`);
  if (!response.ok) throw new Error('Error al cargar localidades.');
  return response.json();
}

export async function fetchCuentasContables() {
  const response = await fetch(`${API_BASE_URL}/listas/cuentas-contables`);
  if (!response.ok) throw new Error('Error al cargar cuentas contables.');
  return response.json();
}

export async function fetchCentrosCosto() {
  const response = await fetch(`${API_BASE_URL}/listas/centros-costo`);
  if (!response.ok) throw new Error('Error al cargar centros de costo.');
  return response.json();
}

export async function fetchFuentes() {
  const response = await fetch(`${API_BASE_URL}/listas/fuentes`);
  if (!response.ok) throw new Error('Error al cargar fuentes de financiamiento.');
  return response.json();
}

/**
 * Actualiza un activo existente en el backend.
 */
export async function updateActivo(cod_patrimonial, activoData) {
  const response = await fetch(`${API_BASE_URL}/activos/${cod_patrimonial}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(activoData),
  });

  if (!response.ok) {
    await handleResponseError(response, 'Error al actualizar el activo.');
  }
  return response.json();
}

/**
 * Elimina un activo del backend.
 */
export async function deleteActivo(cod_patrimonial) {
  const response = await fetch(`${API_BASE_URL}/activos/${cod_patrimonial}`, {
    method: 'DELETE',
    headers: {
      ...getAuthHeaders(),
    },
  });

  if (!response.ok) {
    await handleResponseError(response, 'Error al eliminar el activo.');
  }
  return true;
}

/**
 * Sube los archivos adjuntos (expediente PDF y fotos) asociados a un activo fijo.
 */
export async function uploadActivoFiles(cod_patrimonial, formData) {
  const response = await fetch(`${API_BASE_URL}/activos/${encodeURIComponent(cod_patrimonial)}/upload`, {
    method: 'POST',
    headers: {
      ...getAuthHeaders(),
    },
    body: formData,
  });

  if (!response.ok) {
    await handleResponseError(response, 'Error al subir los archivos adjuntos.');
  }
  return response.json();
}

export async function fetchCompra(n_doc) {
  const response = await fetch(`${API_BASE_URL}/compras/${encodeURIComponent(n_doc)}`);
  if (!response.ok) throw new Error('Expediente de compra no encontrado.');
  return response.json();
}

export async function fetchIncorporacion(n_doc) {
  const response = await fetch(`${API_BASE_URL}/incorporaciones/${encodeURIComponent(n_doc)}`);
  if (!response.ok) throw new Error('Documento de incorporación no encontrado.');
  return response.json();
}

export async function fetchCompras() {
  const response = await fetch(`${API_BASE_URL}/compras`);
  if (!response.ok) throw new Error('Error al cargar expedientes de compra.');
  return response.json();
}

export async function fetchIncorporaciones() {
  const response = await fetch(`${API_BASE_URL}/incorporaciones`);
  if (!response.ok) throw new Error('Error al cargar documentos de incorporación.');
  return response.json();
}

export async function createCompra(compraData) {
  const response = await fetch(`${API_BASE_URL}/compras`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(compraData),
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al registrar el expediente de compra.');
  }
  return response.json();
}

export async function createIncorporacion(incData) {
  const response = await fetch(`${API_BASE_URL}/incorporaciones`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(incData),
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al registrar la incorporación.');
  }
  return response.json();
}

export async function renameCompra(oldNDoc, newNDoc) {
  const response = await fetch(`${API_BASE_URL}/compras/${encodeURIComponent(oldNDoc)}/rename`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify({ new_n_doc: newNDoc }),
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al renombrar la orden de compra.');
  }
  return response.json();
}

export async function renameIncorporacion(oldNDoc, newNDoc) {
  const response = await fetch(`${API_BASE_URL}/incorporaciones/${encodeURIComponent(oldNDoc)}/rename`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify({ new_n_doc: newNDoc }),
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al renombrar la resolución de incorporación.');
  }
  return response.json();
}

export async function fetchObra(n_doc) {
  const response = await fetch(`${API_BASE_URL}/obras/${encodeURIComponent(n_doc)}`);
  if (!response.ok) throw new Error('Expediente de obra no encontrado.');
  return response.json();
}

export async function fetchObras() {
  const response = await fetch(`${API_BASE_URL}/obras`);
  if (!response.ok) throw new Error('Error al cargar expedientes de obra.');
  return response.json();
}

export async function createObra(obraData) {
  const response = await fetch(`${API_BASE_URL}/obras`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(obraData),
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al registrar el expediente de obra.');
  }
  return response.json();
}

export async function renameObra(oldNDoc, newNDoc) {
  const response = await fetch(`${API_BASE_URL}/obras/${encodeURIComponent(oldNDoc)}/rename`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify({ new_n_doc: newNDoc }),
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al renombrar el expediente de obra.');
  }
  return response.json();
}

export async function fetchCodigoPatrimonialObra(idLocalidad) {
  const response = await fetch(`${API_BASE_URL}/obras/generar-codigo-patrimonial/${idLocalidad}`);
  if (!response.ok) throw new Error('Error al generar el código patrimonial automático para la obra.');
  return response.json();
}

export async function deleteCompra(nDoc) {
  const response = await fetch(`${API_BASE_URL}/compras/${encodeURIComponent(nDoc)}`, {
    method: 'DELETE',
    headers: { ...getAuthHeaders() },
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al eliminar la orden de compra.');
  }
}

export async function deleteIncorporacion(nDoc) {
  const response = await fetch(`${API_BASE_URL}/incorporaciones/${encodeURIComponent(nDoc)}`, {
    method: 'DELETE',
    headers: { ...getAuthHeaders() },
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al eliminar la incorporación.');
  }
}

export async function deleteObra(nDoc) {
  const response = await fetch(`${API_BASE_URL}/obras/${encodeURIComponent(nDoc)}`, {
    method: 'DELETE',
    headers: { ...getAuthHeaders() },
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al eliminar el expediente de obra.');
  }
}

// ── Celulares (activos sujetos a control) ────────────────────────────────────

export async function fetchCelulares(filters = {}) {
  const url = new URL(`${API_BASE_URL}/celulares`, window.location.origin);
  if (filters.id_sucursal) url.searchParams.append('id_sucursal', filters.id_sucursal);
  if (filters.estado) url.searchParams.append('estado', filters.estado);
  if (filters.cod_personal) url.searchParams.append('cod_personal', filters.cod_personal);
  const response = await fetch(url.toString());
  if (!response.ok) await handleResponseError(response, 'Error al cargar celulares.');
  return response.json();
}

export async function createCelular(data) {
  const response = await fetch(`${API_BASE_URL}/celulares`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify(data),
  });
  if (!response.ok) await handleResponseError(response, 'Error al registrar el celular.');
  return response.json();
}

export async function updateCelular(id_celular, data) {
  const response = await fetch(`${API_BASE_URL}/celulares/${id_celular}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify(data),
  });
  if (!response.ok) await handleResponseError(response, 'Error al actualizar el celular.');
  return response.json();
}

export async function deleteCelular(id_celular) {
  const response = await fetch(`${API_BASE_URL}/celulares/${id_celular}`, {
    method: 'DELETE',
    headers: { ...getAuthHeaders() },
  });
  if (!response.ok) await handleResponseError(response, 'Error al eliminar el celular.');
  return true;
}

export async function fetchGenerarCodigoCelular(id_sucursal) {
  const response = await fetch(`${API_BASE_URL}/celulares/generar-codigo/${id_sucursal}`);
  if (!response.ok) throw new Error('Error al generar código de celular.');
  return response.json(); // { codigo, prefijo, siguiente }
}

export async function fetchGenerarCodigoVehiculo(id_sucursal) {
  const response = await fetch(`${API_BASE_URL}/vehiculos/generar-codigo/${id_sucursal}`);
  if (!response.ok) throw new Error('Error al generar código de vehículo.');
  return response.json();
}

// ── Vehículos: Detalle particular ────────────────────────────────────────────

export async function fetchVehiculoDetalle(cod_patrimonial) {
  const response = await fetch(`${API_BASE_URL}/vehiculos/${encodeURIComponent(cod_patrimonial)}/detalle`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('Error al cargar detalle del vehículo.');
  return response.json();
}

export async function upsertVehiculoDetalle(cod_patrimonial, data) {
  const response = await fetch(`${API_BASE_URL}/vehiculos/${encodeURIComponent(cod_patrimonial)}/detalle`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify(data),
  });
  if (!response.ok) await handleResponseError(response, 'Error al guardar detalle del vehículo.');
  return response.json();
}

export async function uploadTivePdf(cod_patrimonial, file) {
  const formData = new FormData();
  formData.append('pdf_file', file);
  const response = await fetch(`${API_BASE_URL}/vehiculos/${encodeURIComponent(cod_patrimonial)}/upload-tive`, {
    method: 'POST',
    headers: { ...getAuthHeaders() },
    body: formData,
  });
  if (!response.ok) await handleResponseError(response, 'Error al subir el archivo PDF del TIVE.');
  return response.json();
}

export function getTivePdfUrl(path) {
  if (!path) return '';
  if (path.startsWith('http://') || path.startsWith('https://')) return path;
  let clean = path.replace(/^\.?\/+/, '');
  if (clean.includes('/')) {
    const parts = clean.split('/');
    clean = parts[parts.length - 1];
  }
  const baseUrl = getDashboardUrl();
  return `${baseUrl}tive_pdfs/${clean}`;
}

export function getSoatPdfUrl(path) {
  if (!path) return '';
  if (path.startsWith('http://') || path.startsWith('https://')) return path;
  let clean = path.replace(/^\.?\/+/, '');
  if (clean.includes('/')) {
    const parts = clean.split('/');
    clean = parts[parts.length - 1];
  }
  const baseUrl = getDashboardUrl();
  return `${baseUrl}soat_pdfs/${clean}`;
}

export async function fetchVehiculos() {
  const response = await fetch(`${API_BASE_URL}/vehiculos`);
  if (!response.ok) throw new Error('Error al cargar detalles de vehículos.');
  return response.json();
}

// ── SOAT ─────────────────────────────────────────────────────────────────────

export async function fetchSoat() {
  const response = await fetch(`${API_BASE_URL}/soat`);
  if (!response.ok) await handleResponseError(response, 'Error al cargar registros SOAT.');
  return response.json();
}

export async function fetchSoatPorVehiculo(cod_patrimonial) {
  const response = await fetch(`${API_BASE_URL}/soat/vehiculo/${encodeURIComponent(cod_patrimonial)}`);
  if (!response.ok) await handleResponseError(response, 'Error al cargar SOAT del vehículo.');
  return response.json();
}

export async function createSoat(data) {
  const response = await fetch(`${API_BASE_URL}/soat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify(data),
  });
  if (!response.ok) await handleResponseError(response, 'Error al registrar el SOAT.');
  return response.json();
}

export async function updateSoat(id_soat, data) {
  const response = await fetch(`${API_BASE_URL}/soat/${id_soat}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify(data),
  });
  if (!response.ok) await handleResponseError(response, 'Error al actualizar el SOAT.');
  return response.json();
}

export async function deleteSoat(id_soat) {
  const response = await fetch(`${API_BASE_URL}/soat/${id_soat}`, {
    method: 'DELETE',
    headers: { ...getAuthHeaders() },
  });
  if (!response.ok) await handleResponseError(response, 'Error al eliminar el SOAT.');
  return true;
}

export async function uploadSoatPdf(identifier, file) {
  const formData = new FormData();
  formData.append('pdf_file', file);
  const response = await fetch(`${API_BASE_URL}/soat/${encodeURIComponent(identifier)}/upload-pdf`, {
    method: 'POST',
    headers: { ...getAuthHeaders() },
    body: formData,
  });
  if (!response.ok) await handleResponseError(response, 'Error al subir el archivo PDF del SOAT.');
  return response.json();
}


// ── Inventario Físico (Faltantes y Sobrantes) ──────────────────────────────────

export async function fetchInventarioFisico(tipo = '') {
  const url = new URL(`${API_BASE_URL}/inventario-fisico`, window.location.origin);
  if (tipo) url.searchParams.append('tipo', tipo);
  const response = await fetch(url.toString());
  if (!response.ok) await handleResponseError(response, 'Error al cargar inventario físico.');
  return response.json();
}

export async function fetchVerificacionesCampo() {
  const response = await fetch(`${API_BASE_URL}/inventario/verificaciones-campo`, { headers: getAuthHeaders() });
  if (!response.ok) await handleResponseError(response, 'Error al cargar las verificaciones de campo.');
  return response.json();
}

export async function saveInventarioFisico(cod_patrimonial, data, isEdit = false) {
  const method = isEdit ? 'PUT' : 'POST';
  const url = isEdit
    ? `${API_BASE_URL}/inventario-fisico/${encodeURIComponent(cod_patrimonial)}`
    : `${API_BASE_URL}/inventario-fisico`;

  const response = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    await handleResponseError(response, isEdit ? 'Error al actualizar inventario físico.' : 'Error al registrar inventario físico.');
  }
  return response.json();
}

export async function deleteInventarioFisico(cod_patrimonial) {
  const response = await fetch(`${API_BASE_URL}/inventario-fisico/${encodeURIComponent(cod_patrimonial)}`, {
    method: 'DELETE',
    headers: { ...getAuthHeaders() },
  });
  if (!response.ok) await handleResponseError(response, 'Error al eliminar registro de inventario físico.');
  return true;
}

export async function editarCaracteristicasInventarioAnterior(origen, codigo, changes) {
  const path = origen === 'INVENTARIO_FISICO' ? 'inventario-fisico' : 'bienes-terceros';
  const response = await fetch(`${API_BASE_URL}/${path}/${encodeURIComponent(codigo)}/caracteristicas`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify(changes),
  });
  if (!response.ok) await handleResponseError(response, 'Error al guardar características del inventario.');
}

export async function fetchGenerarCodigoSobrante(cod_categoria) {
  const response = await fetch(`${API_BASE_URL}/inventario-fisico/generar-codigo/${cod_categoria}`);
  if (!response.ok) throw new Error('Error al generar código de sobrante.');
  return response.json(); // { codigo, siguiente }
}

// ── Bienes de Terceros y Control ─────────────────────────────────────────────

export async function fetchBienesTerceros(tipo = '') {
  const url = new URL(`${API_BASE_URL}/bienes-terceros`, window.location.origin);
  if (tipo) url.searchParams.append('tipo', tipo);
  const response = await fetch(url.toString());
  if (!response.ok) await handleResponseError(response, 'Error al cargar bienes de terceros/control.');
  return response.json();
}

export async function saveBienTercero(cod_patrimonial, data, isEdit = false) {
  const method = isEdit ? 'PUT' : 'POST';
  const url = isEdit
    ? `${API_BASE_URL}/bienes-terceros/${encodeURIComponent(cod_patrimonial)}`
    : `${API_BASE_URL}/bienes-terceros`;

  const response = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    await handleResponseError(response, isEdit ? 'Error al actualizar bien.' : 'Error al registrar bien.');
  }
  return response.json();
}

export async function deleteBienTercero(cod_patrimonial) {
  const response = await fetch(`${API_BASE_URL}/bienes-terceros/${encodeURIComponent(cod_patrimonial)}`, {
    method: 'DELETE',
    headers: { ...getAuthHeaders() },
  });
  if (!response.ok) await handleResponseError(response, 'Error al eliminar bien.');
  return true;
}

export async function fetchGenerarCodigoTerceroControl(tipo) {
  const response = await fetch(`${API_BASE_URL}/bienes-terceros/generar-codigo/${tipo}`);
  if (!response.ok) throw new Error('Error al generar código.');
  return response.json(); // { codigo, siguiente }
}

export async function updateFechaSalidaTercero(cod_patrimonial, fecha_salida) {
  const response = await fetch(`${API_BASE_URL}/bienes-terceros/${encodeURIComponent(cod_patrimonial)}/fecha-salida`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify({ fecha_salida }),
  });
  if (!response.ok) await handleResponseError(response, 'Error al actualizar fecha de salida.');
  return response.json();
}

export async function fetchSalidas() {
  // 1. Intentar API con timeout de 2 segundos para no bloquear la interfaz
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2000);
    const response = await fetch(`${API_BASE_URL}/activos/salidas`, {
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    if (response.ok) {
      const data = await response.json();
      if (Array.isArray(data) && data.length > 0) return data;
    }
  } catch (err) {
    console.warn('API /activos/salidas no respondió a tiempo o no disponible, usando fallback JSON:', err);
  }

  // 2. Fallbacks a archivos JSON estáticos con cache-busting
  let loadedData = [];
  const ts = Date.now();
  for (const path of [`./salidas.json?t=${ts}`, `/salidas.json?t=${ts}`, `/public/salidas.json?t=${ts}`, `salidas.json?t=${ts}`]) {
    try {
      const res = await fetch(path, { cache: 'no-store' });
      if (res.ok) {
        const json = await res.json();
        if (Array.isArray(json) && json.length > 0) {
          loadedData = json;
          break;
        }
      }
    } catch (e) {}
  }

  // 3. Combinar con registros locales de localStorage si existen
  try {
    const localSaved = JSON.parse(localStorage.getItem('salidas_custom_history') || '[]');
    if (Array.isArray(localSaved) && localSaved.length > 0) {
      localSaved.forEach(item => {
        if (item && item.n_orden && !loadedData.some(s => s.n_orden === item.n_orden)) {
          loadedData.unshift(item);
        }
      });
    }
  } catch (e) {}

  return loadedData;
}

export async function createSalida(payload) {
  const response = await fetch(`${API_BASE_URL}/activos/salidas`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al registrar la orden de salida.');
  }
  return response.json();
}

export async function updateSalida(salidaId, payload) {
  const response = await fetch(`${API_BASE_URL}/activos/salidas/${encodeURIComponent(salidaId)}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al actualizar la orden de salida.');
  }
  return response.json();
}

export async function updateDevolucionSalida(salidaId, payload) {
  const response = await fetch(`${API_BASE_URL}/activos/salidas/${encodeURIComponent(salidaId)}/devolucion`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al actualizar el estado de devolución.');
  }
  return response.json();
}

export async function deleteSalida(salidaId) {
  const response = await fetch(`${API_BASE_URL}/activos/salidas/${encodeURIComponent(salidaId)}`, {
    method: 'DELETE',
    headers: {
      ...getAuthHeaders(),
    },
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al eliminar la orden de salida.');
  }
  return true;
}

export async function sincronizarSalidasWeb() {
  const response = await fetch(`${API_BASE_URL}/activos/salidas/sincronizar-web`, {
    method: 'POST',
    headers: {
      ...getAuthHeaders(),
    },
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al sincronizar órdenes desde GitHub.');
  }
  return response.json();
}

export async function importarSalidasJson(items) {
  const response = await fetch(`${API_BASE_URL}/activos/salidas/importar-json`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(items),
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al importar órdenes de salida JSON.');
  }
  return response.json();
}

// ── Transferencia de Bienes (Cambio de Responsable) ─────────────────────────

export async function fetchTransferencias() {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2000);
    const response = await fetch(`${API_BASE_URL}/activos/transferencias`, {
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    if (response.ok) {
      const data = await response.json();
      if (Array.isArray(data)) return data;
    }
  } catch (err) {
    console.warn('API /activos/transferencias no respondió a tiempo o no disponible, usando fallback JSON:', err);
  }

  let loadedData = [];
  const ts = Date.now();
  for (const path of [`./transferencias.json?t=${ts}`, `/transferencias.json?t=${ts}`, `/public/transferencias.json?t=${ts}`, `transferencias.json?t=${ts}`]) {
    try {
      const res = await fetch(path, { cache: 'no-store' });
      if (res.ok) {
        const json = await res.json();
        if (Array.isArray(json)) {
          loadedData = json;
          break;
        }
      }
    } catch (e) {}
  }

  try {
    const localSaved = JSON.parse(localStorage.getItem('transferencias_custom_history') || '[]');
    if (Array.isArray(localSaved) && localSaved.length > 0) {
      localSaved.forEach(item => {
        if (item && item.n_transferencia && !loadedData.some(t => t.n_transferencia === item.n_transferencia)) {
          loadedData.unshift(item);
        }
      });
    }
  } catch (e) {}

  return loadedData;
}

export async function createTransferencia(payload) {
  const response = await fetch(`${API_BASE_URL}/activos/transferencias`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al registrar la transferencia.');
  }
  return response.json();
}

export async function updateTransferencia(id, payload) {
  const response = await fetch(`${API_BASE_URL}/activos/transferencias/${id}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al actualizar la transferencia.');
  }
  return response.json();
}

export async function updateEstadoTransferencia(id, payload) {
  const response = await fetch(`${API_BASE_URL}/activos/transferencias/${encodeURIComponent(id)}/estado`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al actualizar el estado de la transferencia.');
  }
  return response.json();
}

export async function deleteTransferencia(id) {
  const response = await fetch(`${API_BASE_URL}/activos/transferencias/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: {
      ...getAuthHeaders(),
    },
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al eliminar la transferencia.');
  }
  return true;
}

export async function sincronizarTransferenciasWeb() {
  const response = await fetch(`${API_BASE_URL}/activos/transferencias/sincronizar-web`, {
    method: 'POST',
    headers: {
      ...getAuthHeaders(),
    },
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al sincronizar transferencias desde GitHub.');
  }
  return response.json();
}

export async function importarTransferenciasJson(items) {
  const response = await fetch(`${API_BASE_URL}/activos/transferencias/importar-json`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(items),
  });
  if (!response.ok) {
    await handleResponseError(response, 'Error al importar transferencias JSON.');
  }
  return response.json();
}

/**
 * Utilidades para ordenamiento jerárquico de activos y filtros:
 * 1. Actas de mayor a menor (para los bienes que tengan Acta)
 * 2. Código Patrimonial de mayor a menor
 * 3. Fecha de Ingreso de mayor a menor
 * 4. Documento / O/C de mayor a menor
 */
export function parseActaSortKey(actaStr) {
  if (!actaStr) return { hasActa: false, year: 0, num: 0, raw: '' };
  const str = String(actaStr).trim();
  if (!str || str === '—' || str === '-' || str.toUpperCase() === 'SIN ACTA' || str.toUpperCase() === 'NULL' || str.toUpperCase() === 'UNDEFINED') {
    return { hasActa: false, year: 0, num: 0, raw: '' };
  }
  // Check pattern "NUM - YEAR" or "NUM/YEAR"
  const matchYear = str.match(/(\d+)\s*[-/]\s*(\d{4})/);
  if (matchYear) {
    return { hasActa: true, year: parseInt(matchYear[2], 10), num: parseInt(matchYear[1], 10), raw: str };
  }
  // Check pattern "YEAR - NUM"
  const matchYearFirst = str.match(/(\d{4})\s*[-/]\s*(\d+)/);
  if (matchYearFirst) {
    return { hasActa: true, year: parseInt(matchYearFirst[1], 10), num: parseInt(matchYearFirst[2], 10), raw: str };
  }
  const onlyNum = str.replace(/\D/g, '');
  if (onlyNum) {
    return { hasActa: true, year: 0, num: parseInt(onlyNum, 10), raw: str };
  }
  return { hasActa: true, year: 0, num: 0, raw: str };
}

export function compareActasDesc(actaA, actaB) {
  const aKey = parseActaSortKey(actaA);
  const bKey = parseActaSortKey(actaB);

  if (aKey.hasActa && bKey.hasActa) {
    if (aKey.year !== bKey.year) {
      return bKey.year - aKey.year; // Año de mayor a menor (2026 > 2025)
    }
    if (aKey.num !== bKey.num) {
      return bKey.num - aKey.num; // Número de acta de mayor a menor (050 > 001)
    }
    return bKey.raw.localeCompare(aKey.raw, undefined, { numeric: true, sensitivity: 'base' });
  }
  if (aKey.hasActa && !bKey.hasActa) return -1;
  if (!aKey.hasActa && bKey.hasActa) return 1;
  return 0;
}

export function compareCodigoDesc(codA, codB) {
  const sA = String(codA || '').trim();
  const sB = String(codB || '').trim();
  if (sA && !sB) return -1;
  if (!sA && sB) return 1;
  if (!sA && !sB) return 0;

  const numA = Number(sA);
  const numB = Number(sB);
  if (!isNaN(numA) && !isNaN(numB) && sA !== '' && sB !== '') {
    return numB - numA;
  }
  return sB.localeCompare(sA, undefined, { numeric: true, sensitivity: 'base' });
}

export function compareActivosHierarchical(a, b) {
  // 1. Actas (de mayor a menor) para los activos que tengan Acta
  const actaA = a.n_acta_entrega || a.n_acta || a.acta;
  const actaB = b.n_acta_entrega || b.n_acta || b.acta;
  const compActa = compareActasDesc(actaA, actaB);
  if (compActa !== 0) return compActa;

  // 2. Código Patrimonial de mayor a menor
  const codA = a.cod_patrimonial || a.cod_control || a.codigo;
  const codB = b.cod_patrimonial || b.cod_control || b.codigo;
  const compCod = compareCodigoDesc(codA, codB);
  if (compCod !== 0) return compCod;

  // 3. Fecha de Ingreso (de mayor a menor / más reciente primero)
  const dateA = a.fecha_alta_factura || a.fecha_alta || a.fecha_registro_contable || a.fecha_asignacion || a.created_at || '0000-00-00';
  const dateB = b.fecha_alta_factura || b.fecha_alta || b.fecha_registro_contable || b.fecha_asignacion || b.created_at || '0000-00-00';
  const compDate = String(dateB).localeCompare(String(dateA));
  if (compDate !== 0) return compDate;

  // 4. Orden de Compra (n_doc / n_doc_compra) de mayor a menor
  const ocA = String(a.n_doc_compra || a.n_doc || '').trim();
  const ocB = String(b.n_doc_compra || b.n_doc || '').trim();
  return compareCodigoDesc(ocA, ocB);
}




// ═══════════════════════════════════════════════════════════
// API MÓDULO REGULARIZACIÓN, LOTES, VEHÍCULOS COMPLETO Y NIIF/NIC 16
// ═══════════════════════════════════════════════════════════

export async function fetchVehiculosCompleto() {
  const response = await fetch(`${API_BASE_URL}/vehiculos-completo`);
  if (!response.ok) throw new Error('Error al cargar la flota vehicular unificada.');
  return response.json();
}

export async function fetchRegularizacion(subModulo = null, includeIncorporados = false) {
  const params = new URLSearchParams();
  if (subModulo && subModulo !== 'ALL') params.append('sub_modulo', subModulo);
  if (includeIncorporados) params.append('include_incorporados', 'true');
  const qs = params.toString() ? `?${params.toString()}` : '';
  const response = await fetch(`${API_BASE_URL}/regularizacion${qs}`);
  if (!response.ok) throw new Error('Error al cargar registros de Regularización.');
  return response.json();
}

export async function fetchRegularizacionResumen() {
  const response = await fetch(`${API_BASE_URL}/regularizacion/resumen`);
  if (!response.ok) throw new Error('Error al cargar resumen de Regularización.');
  return response.json();
}

export async function fetchGenerarCodigoRegularizacion(subModulo, codCategoria = null) {
  const qs = codCategoria ? `?cod_categoria=${encodeURIComponent(codCategoria)}` : '';
  const response = await fetch(`${API_BASE_URL}/regularizacion/generar-codigo/${encodeURIComponent(subModulo)}${qs}`);
  if (!response.ok) throw new Error('Error al generar código.');
  return response.json();
}

export async function fetchBuscarActivoParaFaltante(codPatrimonial) {
  const response = await fetch(`${API_BASE_URL}/regularizacion/buscar-activo/${encodeURIComponent(codPatrimonial.trim())}`);
  if (!response.ok) await handleResponseError(response, 'No se encontró el activo en el sistema.');
  return response.json();
}

export async function saveRegularizacion(payload, idRegularizacion = null) {
  const url = idRegularizacion
    ? `${API_BASE_URL}/regularizacion/${idRegularizacion}`
    : `${API_BASE_URL}/regularizacion`;
  const response = await fetch(url, {
    method: idRegularizacion ? 'PUT' : 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify(payload),
  });
  if (!response.ok) await handleResponseError(response, 'Error al guardar registro en Regularización.');
  return response.json();
}

export async function pasarSobranteAControl(idRegularizacion) {
  const response = await fetch(`${API_BASE_URL}/regularizacion/${encodeURIComponent(idRegularizacion)}/pasar-a-control`, {
    method: 'POST',
    headers: getAuthHeaders(),
  });
  if (!response.ok) await handleResponseError(response, 'No se pudo pasar el sobrante a Control.');
  return response.json();
}

export async function deleteRegularizacion(idRegularizacion) {
  const response = await fetch(`${API_BASE_URL}/regularizacion/${idRegularizacion}`, {
    method: 'DELETE',
    headers: { ...getAuthHeaders() },
  });
  if (!response.ok) await handleResponseError(response, 'Error al eliminar registro de Regularización.');
  return true;
}

export async function incorporarRegularizacionAActivo(idRegularizacion, payload) {
  const response = await fetch(`${API_BASE_URL}/regularizacion/${idRegularizacion}/incorporar`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify(payload),
  });
  if (!response.ok) await handleResponseError(response, 'Error al incorporar bien a Activos Fijos.');
  return response.json();
}

export async function fetchLotesRegularizacion(incluirArchivados = false) {
  const query = incluirArchivados ? '?incluir_archivados=true' : '';
  const response = await fetch(`${API_BASE_URL}/regularizacion/lotes${query}`);
  if (!response.ok) throw new Error('Error al cargar lotes de importación.');
  return response.json();
}

export async function archivarHistorialExcelRegularizacion() {
  const response = await fetch(`${API_BASE_URL}/regularizacion/lotes/archivar`, {
    method: 'POST',
    headers: getAuthHeaders(),
  });
  if (!response.ok) await handleResponseError(response, 'No se pudo archivar el historial de Excel.');
  return response.json();
}

export async function importarExcelRegularizacion(file, soloSinErroresCriticos = false) {
  const formData = new FormData();
  formData.append('file', file);
  const response = await fetch(
    `${API_BASE_URL}/regularizacion/importar-homologado?solo_sin_errores_criticos=${soloSinErroresCriticos}`,
    {
      method: 'POST',
      headers: { ...getAuthHeaders() },
      body: formData,
    }
  );
  if (!response.ok) await handleResponseError(response, 'Error al importar Excel homologado.');
  return response.json();
}

export async function revertirLoteRegularizacion(idLote) {
  const response = await fetch(`${API_BASE_URL}/regularizacion/lotes/${idLote}/revertir`, {
    method: 'POST',
    headers: { ...getAuthHeaders() },
  });
  if (!response.ok) await handleResponseError(response, 'Error al revertir lote.');
  return response.json();
}

export async function fetchRevaluaciones(codPatrimonial = null) {
  const qs = codPatrimonial ? `?cod_patrimonial=${encodeURIComponent(codPatrimonial)}` : '';
  const response = await fetch(`${API_BASE_URL}/revaluaciones${qs}`);
  if (!response.ok) throw new Error('Error al cargar historial de revaluaciones NIC 16.');
  return response.json();
}

export async function createRevaluacion(payload) {
  const response = await fetch(`${API_BASE_URL}/revaluaciones`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify(payload),
  });
  if (!response.ok) await handleResponseError(response, 'Error al registrar revaluación NIC 16.');
  return response.json();
}

/**
 * Formatea "UNIDAD ORGÁNICA · PUESTO" evitando duplicar si ambos coinciden.
 */
export function formatUnidadPuesto(item) {
  const u = String(item?.unidad || '').trim();
  const p = String(item?.puesto || '').trim();
  if (u && p && u.toUpperCase() !== p.toUpperCase()) return `${u} · ${p}`;
  return p || u;
}

/**
 * Obtiene los 80 puestos activos deduplicados con su tipo_contexto y departamento.
 */
export async function fetchAllPuestos() {
  const [sede, uo] = await Promise.all([
    fetchPuestos(1).catch(() => []),
    fetchPuestos(10).catch(() => []),
  ]);
  const map = new Map();
  [...sede, ...uo].forEach((p) => {
    if (p && p.value != null && !map.has(p.value)) {
      map.set(p.value, p);
    }
  });
  return Array.from(map.values());
}

/**
 * Edición en lote de Activos Fijos (af.fct_registro_activos).
 */
export async function edicionLoteActivos(items, motivo = 'Edición en lote desde APP') {
  const response = await fetch(`${API_BASE_URL}/activos/edicion-lote`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify({ items, motivo }),
  });
  if (!response.ok) await handleResponseError(response, 'Error en edición en lote de activos.');
  return response.json();
}

/**
 * Edición en lote de Regularización (af.fct_regularizacion).
 */
export async function edicionLoteRegularizacion(items, motivo = 'Edición en lote desde APP') {
  const response = await fetch(`${API_BASE_URL}/regularizacion/edicion-lote`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify({ items, motivo }),
  });
  if (!response.ok) await handleResponseError(response, 'Error en edición en lote de regularización.');
  return response.json();
}

/**
 * Previsualiza o aplica cambios de verificación de campo exportados desde el portal INVENTARIO.
 */
export async function importarCambiosCampo(payload) {
  const response = await fetch(`${API_BASE_URL}/inventario/importar-cambios-campo`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify(payload),
  });
  if (!response.ok) await handleResponseError(response, 'Error al procesar archivo de cambios de campo.');
  return response.json();
}

export async function fetchPendientesGithubCampo() {
  const response = await fetch(`${API_BASE_URL}/inventario/pendientes-github`, {
    headers: { ...getAuthHeaders() },
  });
  if (!response.ok) await handleResponseError(response, 'Error al consultar bandeja pendiente en GitHub.');
  return response.json();
}

export async function descargarPendienteGithubCampo(path, downloadUrl = null, sha = null) {
  const response = await fetch(`${API_BASE_URL}/inventario/pendientes-github/descargar`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify({ path, download_url: downloadUrl, sha }),
  });
  if (!response.ok) await handleResponseError(response, 'Error al descargar paquete pendiente desde GitHub.');
  return response.json();
}

export async function rechazarCambiosCampo(payload) {
  const response = await fetch(`${API_BASE_URL}/inventario/pendientes-github/rechazar`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    body: JSON.stringify(payload),
  });
  if (!response.ok) await handleResponseError(response, 'No se pudieron rechazar los cambios.');
  return response.json();
}

export async function fetchRechazosCampo() {
  const response = await fetch(`${API_BASE_URL}/inventario/rechazos-campo`, { headers: getAuthHeaders() });
  if (!response.ok) await handleResponseError(response, 'No se pudo consultar el historial de rechazos.');
  return response.json();
}

export async function fetchLotesCampo() {
  const response = await fetch(`${API_BASE_URL}/inventario/lotes-campo`, {
    headers: { ...getAuthHeaders() },
  });
  if (!response.ok) await handleResponseError(response, 'Error al cargar historial de lotes de campo.');
  return response.json();
}

export async function vaciarHistorialCampo() {
  const response = await fetch(`${API_BASE_URL}/inventario/historial-campo/vaciar`, {
    method: 'POST',
    headers: getAuthHeaders(),
  });
  if (!response.ok) await handleResponseError(response, 'No se pudo eliminar el historial de campo.');
  return response.json();
}

export async function revertirLoteCampo(idLote) {
  const response = await fetch(`${API_BASE_URL}/inventario/lotes-campo/${idLote}/revertir`, {
    method: 'POST',
    headers: { ...getAuthHeaders() },
  });
  if (!response.ok) await handleResponseError(response, 'Error al revertir lote de campo.');
  return response.json();
}
