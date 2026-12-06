import React, { useState, useEffect, useMemo, useCallback, useDeferredValue } from 'react';
import {
  Layers, Search, Plus, Pencil, Trash2, X, CheckCircle2, AlertCircle,
  Upload, RotateCcw, ArrowRightCircle, FileSpreadsheet, FileText,
  Car, RefreshCw, FileCheck2, PackageSearch, SlidersHorizontal, Check
} from 'lucide-react';
import Modal from './Modal';
import SearchableSelect from './SearchableSelect';
import ExcelHeaderFilter from './ExcelHeaderFilter';
import ModuleHeader, { HEADER_BTN } from './ModuleHeader';
import BatchReassignBar from './BatchReassignBar';
import {
  fetchRegularizacion,
  fetchGenerarCodigoRegularizacion,
  fetchBuscarActivoParaFaltante,
  saveRegularizacion,
  deleteRegularizacion,
  pasarSobranteAControl,
  incorporarRegularizacionAActivo,
  fetchLotesRegularizacion,
  archivarHistorialExcelRegularizacion,
  importarExcelRegularizacion,
  revertirLoteRegularizacion,
  edicionLoteRegularizacion,
  fetchSubcategorias,
  fetchSucursales,
  fetchLocalidades,
  fetchPuestos,
  fetchPersonal,
  fetchCuentasContables,
  fetchCentrosCosto,
  fetchCompras,
  sortLocalidades,
  compareCodigoDesc,
  matchesMultiWordSearch,
  normSearch,
  formatUnidadPuesto,
} from '../utils/api';
import { generateStandardPDF } from '../utils/pdfExportHelper';

const SUB_TABS = [
  { key: 'CONCILIACION', label: 'Conciliación', desc: 'Bienes con código patrimonial pendientes de asociación a Orden de Compra' },
  { key: 'SOBRANTE', label: 'Sobrantes', desc: 'Bienes sin código patrimonial pendientes de incorporación a Activos Fijos' },
  { key: 'FALTANTE', label: 'Faltantes', desc: 'Bienes registrados en sistema no ubicados físicamente en inventario' },
  { key: 'TERCERO', label: 'Terceros', desc: 'Bienes propiedad de terceros en custodia' },
  { key: 'CONTROL', label: 'Control', desc: 'Bienes propios menores al umbral de capitalización con responsable asignado' },
];

const EMPTY_FORM = {
  sub_modulo: 'CONCILIACION',
  estado_regularizacion: 'PENDIENTE',
  cod_patrimonial: '',
  cod_categoria: '',
  denominacion: '',
  color: '',
  marca: '',
  modelo: '',
  numero_serie: '',
  caracteristicas_accesorios: '',
  vida_util_anios: 0,
  id_sucursal: '',
  localidad: '',
  unidad: '',
  puesto_id: '',
  cod_personal: '',
  propietario_manual: '',
  fecha_ingreso: '',
  fecha_salida: '',
  fecha_alta_factura: '',
  fecha_registro_contable: '',
  fecha_asignacion: '',
  valor_en_libros: '',
  valor_residual: 1,
  cuenta_contable: '',
  centro_costo: '',
  n_acta: '',
  estado_activo: 'BUENO',
  observaciones: '',
  motivo_cambio: '',
  // Campos vehiculares opcionales (adaptable a Vehículo o Activo Fijo)
  es_vehiculo: false,
  placa: '',
  nro_motor: '',
  nro_chasis: '',
  anio_fabricacion: '',
  combustible: '',
  tipo_vehiculo: '',
};

const formatDate = (dateString) => {
  if (!dateString) return '—';
  const clean = String(dateString).split('T')[0];
  const parts = clean.split('-');
  if (parts.length === 3) return `${parts[2]}/${parts[1]}/${parts[0]}`;
  return clean;
};

const formatMoney = (val) => {
  return new Intl.NumberFormat('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(val) || 0);
};

const isVehicleCategory = (subcatObj, catName = '') => {
  if (subcatObj?.c_cont_3 === '334') return true;
  const txt = `${catName || ''} ${subcatObj?.categoria || ''} ${subcatObj?.label || ''}`.toUpperCase();
  return txt.includes('VEHICUL') || txt.includes('TRANSPORT') || txt.includes('MOTOCICLET') || txt.includes('CAMIONET');
};

const VALID_ESTADOS_FISICOS = ['BUENO', 'REGULAR', 'MALO', 'PARA BAJA', 'BAJA'];

const normalizeEstadoFisico = (val, fallback = 'REGULAR') => {
  const clean = String(val || '').trim().toUpperCase();
  return VALID_ESTADOS_FISICOS.includes(clean) ? clean : fallback;
};

const renderEstadoBadge = (estado) => {
  const est = normalizeEstadoFisico(estado, 'REGULAR');
  const styles = {
    BUENO: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    REGULAR: 'bg-blue-50 text-blue-700 border-blue-200',
    MALO: 'bg-amber-50 text-amber-700 border-amber-200',
    'PARA BAJA': 'bg-yellow-50 text-yellow-700 border-yellow-200',
    BAJA: 'bg-rose-50 text-rose-700 border-rose-200',
  };
  return (
    <span className={`inline-block px-2 py-0.5 rounded-full text-[9.5px] font-bold border ${styles[est] || 'bg-slate-100 text-slate-700 border-slate-200'}`}>
      {est}
    </span>
  );
};

export default function RegularizacionPanel({ onActivoIncorporado = null }) {
  const [activeSubTab, setActiveSubTab] = useState('CONCILIACION');
  const [items, setItems] = useState([]);
  const [lotes, setLotes] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [successMsg, setSuccessMsg] = useState('');

  // Catálogos del sistema
  const [subcategorias, setSubcategorias] = useState([]);
  const [sucursales, setSucursales] = useState([]);
  const [localidades, setLocalidades] = useState([]);
  const [puestosForm, setPuestosForm] = useState([]);
  const [allPuestos, setAllPuestos] = useState([]);
  const [personal, setPersonal] = useState([]);
  const [cuentasContables, setCuentasContables] = useState([]);
  const [centrosCosto, setCentrosCosto] = useState([]);
  const [compras, setCompras] = useState([]);

  // Filtros
  const [searchTerm, setSearchTerm] = useState('');
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const [filtroLocalidad, setFiltroLocalidad] = useState('');
  const [filtroSucursal, setFiltroSucursal] = useState('');
  const [filtroEstado, setFiltroEstado] = useState('');
  const [soloObservados, setSoloObservados] = useState(false);
  const [colFilters, setColFilters] = useState({});
  const [sortConfig, setSortConfig] = useState({ key: null, direction: null });
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(100);

  // Reiniciar filtros de columna y selección al cambiar de sub-pestaña
  useEffect(() => {
    setColFilters({});
    setSortConfig({ key: null, direction: null });
    setCurrentPage(1);
    setSelectedIds(new Set());
    setInlineEdit(null);
  }, [activeSubTab]);

  // Edición en Lote e Inline (Alternativa 01)
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [batchApplying, setBatchApplying] = useState(false);
  const [inlineEdit, setInlineEdit] = useState(null);
  const [inlineSaving, setInlineSaving] = useState(false);
  const [passingControlId, setPassingControlId] = useState(null);

  // Modal Crear/Editar (específico por sub-pestaña)
  const [showFormModal, setShowFormModal] = useState(false);
  const [editingItem, setEditingItem] = useState(null);
  const [selectedCategory, setSelectedCategory] = useState('');
  const [form, setForm] = useState(EMPTY_FORM);
  const [savingForm, setSavingForm] = useState(false);
  const [formError, setFormError] = useState('');

  // Estado específico para búsqueda de activo en FALTANTES
  const [faltanteLookupCode, setFaltanteLookupCode] = useState('');
  const [faltanteActivoFound, setFaltanteActivoFound] = useState(null);
  const [searchingFaltante, setSearchingFaltante] = useState(false);

  // Modal Asociar O/C (Conciliación) / Incorporar (Sobrante)
  const [incorporarItem, setIncorporarItem] = useState(null);
  const [incForm, setIncForm] = useState({});
  const [ocMode, setOcMode] = useState('EXISTENTE');
  const [savingInc, setSavingInc] = useState(false);
  const [incError, setIncError] = useState('');

  // Modal Lotes e Importación Excel Homologado
  const [showLotesModal, setShowLotesModal] = useState(false);
  const [uploadFile, setUploadFile] = useState(null);
  const [soloSinErrores, setSoloSinErrores] = useState(false);
  const [importing, setImporting] = useState(false);
  const [loteMsg, setLoteMsg] = useState('');
  const [mostrarArchivados, setMostrarArchivados] = useState(false);
  const [archivando, setArchivando] = useState(false);
  const lotesVisibles = lotes.filter(lote => !lote.retirado_historial_en);
  const lotesArchivados = lotes.filter(lote => lote.retirado_historial_en);
  const lotesArchivables = lotesVisibles.filter(lote => ['ACTIVO', 'REVERTIDO'].includes(lote.estado_lote)).length;

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [regData, lotesData, subcatData, sucData, locData, persData, ctaData, ccData, comprasData, allPuestosData] = await Promise.all([
        fetchRegularizacion('ALL', false),
        fetchLotesRegularizacion(true).catch(() => []),
        fetchSubcategorias().catch(() => []),
        fetchSucursales().catch(() => []),
        fetchLocalidades().catch(() => []),
        fetchPersonal().catch(() => []),
        fetchCuentasContables().catch(() => []),
        fetchCentrosCosto().catch(() => []),
        fetchCompras().catch(() => []),
        fetchPuestos().catch(() => []),
      ]);
      setItems(regData || []);
      setLotes(lotesData || []);
      setSubcategorias(subcatData || []);
      setSucursales(sucData || []);
      setLocalidades(locData || []);
      setPersonal(persData || []);
      setCuentasContables(ctaData || []);
      setCentrosCosto(ccData || []);
      setCompras(comprasData || []);
      // Deduplicar catálogo completo de puestos por puesto_id
      const seenPuestos = new Map();
      (allPuestosData || []).forEach(p => {
        if (p && p.value != null && !seenPuestos.has(String(p.value))) {
          seenPuestos.set(String(p.value), p);
        }
      });
      setAllPuestos(Array.from(seenPuestos.values()));
    } catch (err) {
      setError(err.message || 'Error al cargar módulo Regularización.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Cargar puestos dinámicamente según la sucursal elegida en el formulario
  useEffect(() => {
    if (!showFormModal || !form.id_sucursal) {
      setPuestosForm([]);
      return;
    }
    fetchPuestos(Number(form.id_sucursal))
      .then(setPuestosForm)
      .catch(() => setPuestosForm([]));
  }, [showFormModal, form.id_sucursal]);

  const showToast = (msg) => {
    setSuccessMsg(msg);
    setTimeout(() => setSuccessMsg(''), 4000);
  };

  const countsBySubTab = useMemo(() => {
    const map = { CONCILIACION: 0, SOBRANTE: 0, FALTANTE: 0, TERCERO: 0, CONTROL: 0 };
    items.forEach(i => {
      if (map[i.sub_modulo] !== undefined) map[i.sub_modulo] += 1;
    });
    return map;
  }, [items]);

  const COLUMN_GETTERS = useMemo(() => ({
    cod_patrimonial: (i) => i.cod_patrimonial || '',
    cuenta_contable: (i) => i.cuenta_contable || '',
    centro_costo: (i) => i.centro_costo || '',
    fecha_ingreso: (i) => formatDate(i.fecha_alta_factura || i.fecha_ingreso),
    fecha_asignacion: (i) => formatDate(i.fecha_asignacion),
    fecha_salida: (i) => formatDate(i.fecha_salida),
    sucursal: (i) => i.sucursal || '',
    localidad: (i) => i.localidad || '',
    denominacion: (i) => i.denominacion || '',
    subcategoria: (i) => i.subcategoria || i.categoria || '',
    marca: (i) => i.marca || '',
    especificaciones: (i) => i.placa || i.caracteristicas_accesorios || '',
    estado_activo: (i) => i.estado_activo || '',
    valor_en_libros: (i) => formatMoney(i.valor_en_libros),
    vida_util_anios: (i) => (i.vida_util_anios ? `${i.vida_util_anios} años` : ''),
    propietario_manual: (i) => i.propietario_manual || '',
    responsable: (i) => i.responsable || 'Sin asignar',
    unidad_organica: (i) => formatUnidadPuesto(i),
    n_acta: (i) => i.n_acta || '',
  }), []);

  const handleColFilterChange = useCallback((colKey, vals) => {
    setColFilters(prev => {
      const next = { ...prev };
      if (!vals || vals.length === 0) {
        delete next[colKey];
      } else {
        next[colKey] = vals;
      }
      return next;
    });
  }, []);

  const handleSortChange = useCallback((key, direction) => {
    setSortConfig({ key, direction });
  }, []);

  const activeColFilterCount = useMemo(
    () => Object.keys(colFilters).length + (sortConfig.key ? 1 : 0),
    [colFilters, sortConfig]
  );

  // Índice de búsqueda precomputado para filtrado instantáneo
  const indexedItems = useMemo(() => {
    return items.map(i => ({
      ...i,
      _searchBlob: [
        i.cod_patrimonial, i.cod_patrimonial_anterior, i.denominacion, i.subcategoria, i.categoria,
        i.cuenta_contable, i.marca, i.modelo, i.numero_serie, i.placa,
        i.responsable, i.propietario_manual, i.puesto, i.unidad,
        i.sucursal, i.localidad, i.n_acta
      ].filter(Boolean).join(' ').toLowerCase(),
    }));
  }, [items]);

  const baseSubTabItems = useMemo(() => {
    const targetLoc = normSearch(filtroLocalidad);
    const targetEst = normSearch(filtroEstado);
    return indexedItems.filter(i => {
      if (i.sub_modulo !== activeSubTab) return false;
      if (targetLoc && normSearch(i.localidad || '') !== targetLoc) return false;
      if (filtroSucursal && Number(i.id_sucursal) !== Number(filtroSucursal)) return false;
      if (targetEst && normSearch(i.estado_activo || '') !== targetEst) return false;
      if (soloObservados && (!i.flag_calidad || i.flag_calidad === 'OK' || i.flag_calidad === 'VEHICULO')) return false;
      if (deferredSearchTerm.trim() && !matchesMultiWordSearch(i._searchBlob, deferredSearchTerm)) return false;
      return true;
    });
  }, [indexedItems, activeSubTab, filtroLocalidad, filtroSucursal, filtroEstado, soloObservados, deferredSearchTerm]);

  // Opciones en cascada tipo Excel: cada columna muestra valores filtrados por las demás columnas activas
  const getFilterOptionsData = useCallback((excludeKey) => {
    const otherKeys = Object.keys(colFilters).filter(k => k !== excludeKey && colFilters[k]?.length > 0);
    if (otherKeys.length === 0) return baseSubTabItems;
    return baseSubTabItems.filter(item =>
      otherKeys.every(k => {
        const getter = COLUMN_GETTERS[k] || ((x) => x[k] ?? '');
        const v = String(getter(item) ?? '').trim();
        return colFilters[k].includes(v);
      })
    );
  }, [baseSubTabItems, colFilters, COLUMN_GETTERS]);

  const filteredItems = useMemo(() => {
    const activeKeys = Object.keys(colFilters).filter(k => colFilters[k]?.length > 0);
    let result = activeKeys.length === 0
      ? baseSubTabItems
      : baseSubTabItems.filter(item =>
          activeKeys.every(k => {
            const getter = COLUMN_GETTERS[k] || ((x) => x[k] ?? '');
            const v = String(getter(item) ?? '').trim();
            return colFilters[k].includes(v);
          })
        );

    if (sortConfig.key && sortConfig.direction) {
      const dir = sortConfig.direction === 'asc' ? 1 : -1;
      const key = sortConfig.key;
      const getter = COLUMN_GETTERS[key] || ((x) => x[key] ?? '');
      result = [...result].sort((a, b) => {
        if (key === 'valor_en_libros') {
          return ((Number(a.valor_en_libros) || 0) - (Number(b.valor_en_libros) || 0)) * dir;
        }
        if (key === 'vida_util_anios') {
          return ((Number(a.vida_util_anios) || 0) - (Number(b.vida_util_anios) || 0)) * dir;
        }
        if (key === 'cod_patrimonial') {
          return compareCodigoDesc(String(b.cod_patrimonial || ''), String(a.cod_patrimonial || '')) * dir;
        }
        const va = String(getter(a) ?? '').trim();
        const vb = String(getter(b) ?? '').trim();
        return va.localeCompare(vb, undefined, { numeric: true, sensitivity: 'base' }) * dir;
      });
    }
    return result;
  }, [baseSubTabItems, colFilters, sortConfig, COLUMN_GETTERS]);

  useEffect(() => {
    setCurrentPage(1);
  }, [deferredSearchTerm, filtroLocalidad, filtroSucursal, filtroEstado, soloObservados, colFilters, sortConfig, pageSize]);

  const totalPages = pageSize === 0 ? 1 : Math.max(1, Math.ceil(filteredItems.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedItems = useMemo(() => {
    if (pageSize === 0) return filteredItems;
    const start = (safePage - 1) * pageSize;
    return filteredItems.slice(start, start + pageSize);
  }, [filteredItems, safePage, pageSize]);

  // Opciones dependientes como en ActivoForm.jsx
  const categoryOptions = useMemo(() => {
    const cats = [...new Set(subcategorias.map(s => s.categoria).filter(Boolean))].sort();
    return cats.map(c => ({ value: c, label: c }));
  }, [subcategorias]);

  const subcategoriaOptions = useMemo(() => {
    if (!selectedCategory) return [];
    return subcategorias
      .filter(s => s.categoria === selectedCategory)
      .map(s => ({ value: String(s.value), label: s.label }));
  }, [subcategorias, selectedCategory]);

  const selectedFormSucursal = useMemo(
    () => sucursales.find(s => Number(s.value) === Number(form.id_sucursal)),
    [sucursales, form.id_sucursal]
  );
  const isFormSedeCentral = selectedFormSucursal?.tipo_sucursal === 'SEDE_CENTRAL';

  // Lista completa de puestos disponibles (si hay sucursal elegida usa todos los puestos de esa sucursal; si no, todo el catálogo)
  const puestosDisponibles = useMemo(() => {
    if (form.id_sucursal && puestosForm.length > 0) return puestosForm;
    return allPuestos;
  }, [form.id_sucursal, puestosForm, allPuestos]);

  // Unidades Orgánicas disponibles según sucursal (Sede Central o Unidades Operativas)
  const unidadOrganicaOptions = useMemo(() => {
    const UO_ORDER = [
      'UNIDAD OPERATIVA', 'COMERCIAL', 'PTAP', 'PTAR', 'RESERVORIO', 'PTA BOMBEO',
      'CAPTACIÓN', 'L. CONDUCCIÓN', 'L. ADUCCIÓN', 'REDES DE AGUA', 'REDES DE DESAGÜE',
    ];
    const depts = Array.from(new Set(puestosDisponibles.map(p => p.departamento).filter(d => d && d.trim() !== '')));
    if (isFormSedeCentral) {
      depts.sort();
    } else {
      depts.sort((a, b) => {
        const ia = UO_ORDER.indexOf(a);
        const ib = UO_ORDER.indexOf(b);
        if (ia !== -1 && ib !== -1) return ia - ib;
        if (ia !== -1) return -1;
        if (ib !== -1) return 1;
        return a.localeCompare(b, 'es');
      });
    }
    const opts = depts.map(d => ({ value: d, label: d }));
    if (form.unidad && !opts.some(o => o.value === form.unidad)) {
      opts.push({ value: form.unidad, label: form.unidad });
    }
    return opts;
  }, [isFormSedeCentral, puestosDisponibles, form.unidad]);

  // Lista de Puestos filtrada por Unidad Orgánica para todas las sucursales (con respaldo para puestos históricos al editar)
  const puestoSelectOptions = useMemo(() => {
    let list = puestosDisponibles;
    if (form.unidad) {
      const byDept = puestosDisponibles.filter(
        p => (p.departamento || '').trim().toUpperCase() === form.unidad.trim().toUpperCase()
      );
      if (byDept.length > 0) {
        list = byDept;
      }
    }
    const opts = list
      .map(p => ({
        value: String(p.value),
        label: p.label,
        rawLabel: p.label,
        departamento: p.departamento || '',
      }))
      .sort((a, b) => a.label.localeCompare(b.label, 'es'));

    if (form.puesto_id && !opts.some(o => o.value === String(form.puesto_id))) {
      const legacy = allPuestos.find(p => String(p.value) === String(form.puesto_id));
      if (legacy) {
        opts.push({
          value: String(legacy.value),
          label: legacy.label,
          rawLabel: legacy.label,
          departamento: legacy.departamento || '',
        });
      }
    }
    return opts;
  }, [puestosDisponibles, allPuestos, form.unidad, form.puesto_id]);

  // Solo códigos para Cuenta Contable y Centro de Costo (sin texto descriptivo)
  const cuentaCodeOptions = useMemo(
    () => cuentasContables.map(c => ({ value: c.value, label: c.value })),
    [cuentasContables]
  );
  const centroCostoCodeOptions = useMemo(
    () => centrosCosto.map(c => ({ value: c.value, label: c.value })),
    [centrosCosto]
  );

  // Abrir modal Crear (adaptado a la sub-pestaña activa)
  const handleOpenCreate = async () => {
    setEditingItem(null);
    setSelectedCategory('');
    setFormError('');
    setFaltanteLookupCode('');
    setFaltanteActivoFound(null);

    let autoCode = '';
    if (['SOBRANTE', 'TERCERO', 'CONTROL'].includes(activeSubTab)) {
      try {
        const gen = await fetchGenerarCodigoRegularizacion(activeSubTab);
        autoCode = gen.codigo || '';
      } catch {}
    }
    const today = new Date().toISOString().split('T')[0];
    setForm({
      ...EMPTY_FORM,
      sub_modulo: activeSubTab,
      cod_patrimonial: autoCode,
      fecha_ingreso: today,
      fecha_alta_factura: activeSubTab === 'CONCILIACION' ? today : '',
      estado_activo: activeSubTab === 'SOBRANTE' ? 'REGULAR' : 'BUENO',
    });
    setShowFormModal(true);
  };

  // Abrir modal Editar
  const handleOpenEdit = (item) => {
    setEditingItem(item);
    const subObj = subcategorias.find(s => Number(s.value) === Number(item.cod_categoria));
    const catName = subObj?.categoria || item.categoria || '';
    setSelectedCategory(catName);
    setFormError('');
    setFaltanteLookupCode(item.cod_patrimonial || '');
    setFaltanteActivoFound(item.sub_modulo === 'FALTANTE' ? item : null);

    const hasVeh = Boolean(item.placa || item.nro_motor || item.nro_chasis || isVehicleCategory(subObj, catName));

    setForm({
      sub_modulo: item.sub_modulo || activeSubTab,
      estado_regularizacion: item.estado_regularizacion || 'PENDIENTE',
      cod_patrimonial: item.cod_patrimonial || '',
      cod_categoria: item.cod_categoria || '',
      denominacion: item.denominacion || '',
      color: item.color || '',
      marca: item.marca || '',
      modelo: item.modelo || '',
      numero_serie: item.numero_serie || '',
      caracteristicas_accesorios: item.caracteristicas_accesorios || '',
      vida_util_anios: item.vida_util_anios ?? 0,
      id_sucursal: item.id_sucursal || '',
      localidad: item.localidad || '',
      unidad: item.unidad || '',
      puesto_id: item.puesto_id || '',
      cod_personal: item.cod_personal || '',
      propietario_manual: item.propietario_manual || '',
      fecha_ingreso: item.fecha_ingreso ? String(item.fecha_ingreso).split('T')[0] : '',
      fecha_salida: item.fecha_salida ? String(item.fecha_salida).split('T')[0] : '',
      fecha_alta_factura: item.fecha_alta_factura ? String(item.fecha_alta_factura).split('T')[0] : '',
      fecha_registro_contable: item.fecha_registro_contable ? String(item.fecha_registro_contable).split('T')[0] : '',
      fecha_asignacion: item.fecha_asignacion ? String(item.fecha_asignacion).split('T')[0] : '',
      valor_en_libros: item.valor_en_libros ?? '',
      valor_residual: item.valor_residual ?? 1,
      cuenta_contable: item.cuenta_contable || '',
      centro_costo: item.centro_costo || '',
      n_acta: item.n_acta || '',
      estado_activo: normalizeEstadoFisico(
        item.estado_activo,
        item.sub_modulo === 'TERCERO' || item.sub_modulo === 'CONTROL' ? 'BUENO' : 'REGULAR'
      ),
      observaciones: item.observaciones || '',
      motivo_cambio: '',
      es_vehiculo: hasVeh,
      placa: item.placa || '',
      nro_motor: item.nro_motor || '',
      nro_chasis: item.nro_chasis || '',
      anio_fabricacion: item.vehiculo_anio || item.anio_fabricacion || '',
      combustible: item.combustible || '',
      tipo_vehiculo: item.tipo_vehiculo || '',
    });
    setShowFormModal(true);
  };

  // Buscar activo existente por código patrimonial para FALTANTES
  const handleLookupFaltante = async () => {
    const code = faltanteLookupCode.trim();
    if (!code) {
      setFormError('Ingrese el código patrimonial a buscar.');
      return;
    }
    setSearchingFaltante(true);
    setFormError('');
    setFaltanteActivoFound(null);
    try {
      const data = await fetchBuscarActivoParaFaltante(code);
      if (data.ya_en_faltantes) {
        setFormError(`El activo ${data.cod_patrimonial} ya se encuentra registrado en Faltantes.`);
      }
      setFaltanteActivoFound(data);
      const today = new Date().toISOString().split('T')[0];
      setForm(f => ({
        ...f,
        sub_modulo: 'FALTANTE',
        cod_patrimonial: data.cod_patrimonial,
        cod_categoria: data.cod_categoria || '',
        denominacion: data.denominacion || '',
        color: data.color || '',
        marca: data.marca || '',
        modelo: data.modelo || '',
        numero_serie: data.numero_serie || '',
        caracteristicas_accesorios: data.caracteristicas_accesorios || '',
        vida_util_anios: data.vida_util_anios ?? 0,
        id_sucursal: data.id_sucursal || '',
        localidad: data.localidad || '',
        unidad: data.unidad || '',
        puesto_id: data.puesto_id || '',
        cod_personal: data.cod_personal || '',
        fecha_ingreso: f.fecha_ingreso || today,
        fecha_alta_factura: data.fecha_alta_factura ? String(data.fecha_alta_factura).split('T')[0] : '',
        fecha_asignacion: data.fecha_asignacion ? String(data.fecha_asignacion).split('T')[0] : '',
        valor_en_libros: data.valor_en_libros ?? 0,
        valor_residual: data.valor_residual ?? 1,
        cuenta_contable: data.cuenta_contable || '',
        centro_costo: data.centro_costo || '',
        estado_activo: data.estado_activo || 'REGULAR',
      }));
    } catch (err) {
      setFormError(err.message || 'No se encontró el código patrimonial en Activos Fijos.');
    } finally {
      setSearchingFaltante(false);
    }
  };

  const handleSaveForm = async (e) => {
    e.preventDefault();
    if (form.sub_modulo === 'FALTANTE' && !editingItem) {
      if (!faltanteActivoFound) {
        setFormError('Primero busque y seleccione un Código Patrimonial válido en Activos Fijos.');
        return;
      }
      if (faltanteActivoFound.ya_en_faltantes) {
        setFormError('Este código patrimonial ya está registrado en Faltantes.');
        return;
      }
    }
    if (!form.denominacion.trim()) {
      setFormError('La denominación del bien es obligatoria.');
      return;
    }
    if (form.sub_modulo === 'TERCERO' && !form.propietario_manual.trim()) {
      setFormError('Ingrese el Propietario / Entidad Tercera del bien.');
      return;
    }

    setSavingForm(true);
    setFormError('');
    try {
      const payload = {
        sub_modulo: form.sub_modulo,
        estado_regularizacion: form.estado_regularizacion || 'PENDIENTE',
        cod_patrimonial: form.cod_patrimonial || null,
        cod_categoria: form.cod_categoria ? Number(form.cod_categoria) : null,
        denominacion: form.denominacion.trim().toUpperCase(),
        color: form.color || null,
        marca: form.marca || null,
        modelo: form.modelo || null,
        numero_serie: form.numero_serie || null,
        caracteristicas_accesorios: form.caracteristicas_accesorios || null,
        vida_util_anios: Number(form.vida_util_anios || 0),
        id_sucursal: form.id_sucursal ? Number(form.id_sucursal) : null,
        localidad: form.localidad || null,
        unidad: form.unidad || null,
        puesto_id: form.puesto_id ? Number(form.puesto_id) : null,
        cod_personal: form.cod_personal || null,
        propietario_manual: form.propietario_manual || null,
        fecha_ingreso: form.fecha_ingreso || null,
        fecha_salida: form.fecha_salida || null,
        fecha_alta_factura: form.fecha_alta_factura || null,
        fecha_asignacion: form.fecha_asignacion || null,
        n_acta: form.n_acta || null,
        valor_en_libros: form.valor_en_libros !== '' ? Number(form.valor_en_libros) : 0,
        valor_residual: form.valor_residual !== '' ? Number(form.valor_residual) : 1,
        cuenta_contable: form.cuenta_contable || null,
        centro_costo: form.centro_costo || null,
        estado_activo: normalizeEstadoFisico(
          form.estado_activo,
          form.sub_modulo === 'TERCERO' || form.sub_modulo === 'CONTROL' ? 'BUENO' : 'REGULAR'
        ),
        observaciones: form.observaciones || null,
        motivo_cambio: form.motivo_cambio || null,
        // Datos vehiculares si aplica
        ...(form.es_vehiculo && form.sub_modulo !== 'FALTANTE'
          ? {
              placa: form.placa || null,
              nro_motor: form.nro_motor || null,
              nro_chasis: form.nro_chasis || null,
              anio_fabricacion: form.anio_fabricacion ? Number(form.anio_fabricacion) : null,
              combustible: form.combustible || null,
              tipo_vehiculo: form.tipo_vehiculo || null,
            }
          : {}),
      };
      await saveRegularizacion(payload, editingItem?.id_regularizacion || null);
      setShowFormModal(false);
      showToast(editingItem ? 'Registro actualizado correctamente.' : `Registro creado en ${form.sub_modulo}.`);
      await loadAll();
    } catch (err) {
      setFormError(err.message || 'Error al guardar registro.');
    } finally {
      setSavingForm(false);
    }
  };

  const handlePassToControl = async (item) => {
    const confirmed = window.confirm(`¿Pasar a Control «${item.denominacion}» (${item.cod_patrimonial})? Se asignará un código CON y se conservará el anterior como referencia.`);
    if (!confirmed) return;
    setPassingControlId(item.id_regularizacion);
    setError(null);
    try {
      const result = await pasarSobranteAControl(item.id_regularizacion);
      setItems((previous) => previous.map((entry) =>
        entry.id_regularizacion === result.item.id_regularizacion ? result.item : entry));
      setActiveSubTab('CONTROL');
      showToast(`Ficha reclasificada en Control con código ${result.item.cod_patrimonial}.`);
      if (result.publicacion?.status === 'error') {
        setError(`La ficha está en Control. La publicación en Inventario de Campo quedó pendiente. ${result.publicacion.message}`);
      }
    } catch (err) {
      setError(err.message || 'No se pudo pasar la ficha a Control.');
    } finally {
      setPassingControlId(null);
    }
  };

  const handleDelete = async (item) => {
    if (!window.confirm(`¿Eliminar el registro ${item.cod_patrimonial} (${item.denominacion}) de ${item.sub_modulo}?`)) return;
    try {
      await deleteRegularizacion(item.id_regularizacion);
      showToast(`Registro ${item.cod_patrimonial} eliminado.`);
      await loadAll();
    } catch (err) {
      alert(err.message || 'Error al eliminar.');
    }
  };

  // Abrir modal Asociar O/C (Conciliación) o Incorporar (Sobrante - SOLO INCORPORACIÓN)
  const handleOpenIncorporar = (item) => {
    const isConciliacion = item.sub_modulo === 'CONCILIACION';
    const subcat = subcategorias.find(s => Number(s.value) === Number(item.cod_categoria));
    setIncorporarItem(item);
    setOcMode(compras.length > 0 ? 'EXISTENTE' : 'NUEVA');
    setIncError('');
    setIncForm({
      cod_patrimonial_final: isConciliacion ? (item.cod_patrimonial || '') : '',
      documento_tipo: isConciliacion ? 'COMPRA' : 'INCORPORACION',
      n_doc: '',
      cod_categoria: item.cod_categoria || '',
      cuenta_contable: item.cuenta_contable || '',
      centro_costo: item.centro_costo || '',
      id_sucursal: item.id_sucursal || '',
      unidad: item.unidad || '',
      puesto_id: item.puesto_id || '',
      cod_personal: item.cod_personal || '',
      denominacion: item.denominacion || '',
      estado_activo: ['BUENO', 'REGULAR', 'MALO', 'PARA BAJA', 'BAJA'].includes(item.estado_activo) ? item.estado_activo : 'BUENO',
      fecha_alta_factura: item.fecha_alta_factura ? String(item.fecha_alta_factura).split('T')[0] : new Date().toISOString().split('T')[0],
      fecha_registro_contable: item.fecha_registro_contable ? String(item.fecha_registro_contable).split('T')[0] : new Date().toISOString().split('T')[0],
      valor_en_libros: item.valor_tasacion_niif || item.valor_en_libros || '',
      valor_residual: item.valor_residual ?? 1,
      vida_util_anios: item.vida_util_tasada || item.vida_util_anios || subcat?.vida_util_anios || 5,
      es_tasacion_niif: !isConciliacion,
      perito_tasador: item.perito_tasador || '',
      nro_informe_tasacion: item.nro_informe_tasacion || '',
      observaciones_incorporacion: '',
    });
  };

  const handleConfirmIncorporar = async (e) => {
    e.preventDefault();
    const isConc = incorporarItem?.sub_modulo === 'CONCILIACION';
    if (!incForm.cod_patrimonial_final?.trim()) { setIncError('El código patrimonial definitivo es obligatorio.'); return; }
    if (!incForm.n_doc?.trim() || incForm.n_doc.trim() === '0000000') {
      setIncError(isConc ? 'Debe seleccionar o ingresar una Orden de Compra válida.' : 'Ingrese el N° de Documento / Resolución de Incorporación.');
      return;
    }
    if (!incForm.cod_categoria) { setIncError('El bien debe tener una subcategoría asignada (edítelo primero si falta).'); return; }
    if (!incForm.cuenta_contable) { setIncError('Seleccione la cuenta contable.'); return; }
    if (!incForm.id_sucursal) { setIncError('El bien debe tener una sucursal asignada (edítelo primero si falta).'); return; }
    if (incForm.valor_en_libros === '' || Number(incForm.valor_en_libros) < 0) { setIncError('Ingrese el valor en libros / tasación.'); return; }

    setSavingInc(true);
    setIncError('');
    try {
      const res = await incorporarRegularizacionAActivo(incorporarItem.id_regularizacion, {
        ...incForm,
        documento_tipo: isConc ? 'COMPRA' : 'INCORPORACION',
        cod_categoria: Number(incForm.cod_categoria),
        id_sucursal: Number(incForm.id_sucursal),
        unidad: incForm.unidad || null,
        puesto_id: incForm.puesto_id ? Number(incForm.puesto_id) : null,
        cod_personal: incForm.cod_personal || null,
        centro_costo: incForm.centro_costo || null,
        valor_en_libros: Number(incForm.valor_en_libros),
        valor_residual: Number(incForm.valor_residual || 0),
        vida_util_anios: Number(incForm.vida_util_anios || 0),
      });
      setIncorporarItem(null);
      showToast(res.mensaje || 'Bien incorporado correctamente a Activos Fijos.');
      await loadAll();
      if (onActivoIncorporado) onActivoIncorporado();
    } catch (err) {
      setIncError(err.message || 'Error al incorporar el bien.');
    } finally {
      setSavingInc(false);
    }
  };

  // Importar lote Excel homologado
  const handleImportExcel = async () => {
    if (!uploadFile) return;
    setImporting(true);
    setLoteMsg('');
    try {
      const res = await importarExcelRegularizacion(uploadFile, soloSinErrores);
      setUploadFile(null);
      setLoteMsg(`✅ Lote ${res.codigo_lote} importado: ${res.insertados} registros (${res.observados} observados, ${res.omitidos} omitidos).`);
      await loadAll();
    } catch (err) {
      setLoteMsg(`❌ ${err.message}`);
    } finally {
      setImporting(false);
    }
  };

  const handleRevertirLote = async (lote) => {
    if (!window.confirm(`¿Revertir el lote ${lote.codigo_lote} (${lote.total_filas} filas cargadas)? Esta acción elimina los bienes de esa carga si el lote es elegible.`)) return;
    try {
      const res = await revertirLoteRegularizacion(lote.id_lote);
      setLoteMsg(`↩️ Lote ${res.codigo_lote} revertido (${res.eliminados} registros eliminados).`);
      await loadAll();
    } catch (err) {
      setLoteMsg(`❌ ${err.message}`);
    }
  };

  const handleArchivarHistorial = async () => {
    if (!lotesArchivables || !window.confirm(`¿Archivar ${lotesArchivables} carga(s) de Excel concluidas? Los bienes se conservan y las cargas siguen disponibles en «Ver archivados».`)) return;
    setArchivando(true);
    setLoteMsg('');
    try {
      const result = await archivarHistorialExcelRegularizacion();
      setLotes(await fetchLotesRegularizacion(true));
      setLoteMsg(`${result.archivados} carga(s) archivadas. Puedes consultarlas en «Ver archivados».`);
    } catch (err) {
      setLoteMsg(err.message || 'No se pudo archivar el historial de Excel.');
    } finally {
      setArchivando(false);
    }
  };

  const handleExportExcel = () => {
    if (!window.XLSX || filteredItems.length === 0) return;
    const rows = filteredItems.map(i => {
      const unidadOrg = formatUnidadPuesto(i);
      if (activeSubTab === 'SOBRANTE') {
        return {
          'Código Ref.': i.cod_patrimonial,
          'Sucursal': i.sucursal || '',
          'Localidad': i.localidad || '',
          'Unidad Orgánica': unidadOrg,
          'Categoría': i.categoria || '',
          'Subcategoría': i.subcategoria || '',
          'Denominación': i.denominacion,
          'Marca': i.marca || '',
          'Modelo': i.modelo || '',
          'N° Serie': i.numero_serie || '',
          'Color': i.color || '',
          'Placa': i.placa || '',
          'Especificaciones': i.caracteristicas_accesorios || '',
          'Estado': i.estado_activo || '',
          'Valor Referencial (S/.)': Number(i.valor_en_libros) || 0,
          'Responsable': i.responsable || '',
          'Fecha Hallazgo': formatDate(i.fecha_ingreso),
          'Fecha Asignación': formatDate(i.fecha_asignacion),
          'Observaciones': i.observaciones_calidad || i.observaciones || '',
        };
      }
      if (activeSubTab === 'FALTANTE') {
        return {
          'Código Patrimonial': i.cod_patrimonial,
          'Cuenta Contable': i.cuenta_contable || '',
          'Centro Costo': i.centro_costo || '',
          'Sucursal': i.sucursal || '',
          'Localidad': i.localidad || '',
          'Unidad Orgánica': unidadOrg,
          'Denominación': i.denominacion,
          'Subcategoría': i.subcategoria || '',
          'Marca': i.marca || '',
          'Modelo': i.modelo || '',
          'N° Serie': i.numero_serie || '',
          'Placa': i.placa || '',
          'Valor Libros (S/.)': Number(i.valor_en_libros) || 0,
          'Responsable': i.responsable || '',
          'Fecha Detección': formatDate(i.fecha_ingreso),
          'N° Acta': i.n_acta || '',
          'Observaciones': i.observaciones || '',
        };
      }
      return {
        'Sub-Módulo': i.sub_modulo,
        'Código Patrimonial': i.cod_patrimonial,
        'Cuenta Contable': i.cuenta_contable || '',
        'Centro Costo': i.centro_costo || '',
        'Fecha Ingreso': formatDate(i.fecha_alta_factura || i.fecha_ingreso),
        'Fecha Asignación': formatDate(i.fecha_asignacion),
        'Sucursal': i.sucursal || '',
        'Localidad': i.localidad || '',
        'Unidad Orgánica': unidadOrg,
        'Categoría': i.categoria || '',
        'Subcategoría': i.subcategoria || '',
        'Denominación': i.denominacion,
        'Color': i.color || '',
        'Marca': i.marca || '',
        'Modelo': i.modelo || '',
        'N° Serie': i.numero_serie || '',
        'Placa': i.placa || '',
        'Especificaciones': i.caracteristicas_accesorios || '',
        'Estado': i.estado_activo || '',
        'Valor (S/.)': Number(i.valor_en_libros) || 0,
        'Responsable / Propietario': i.responsable || i.propietario_manual || '',
        'Observaciones': i.observaciones_calidad || i.observaciones || '',
      };
    });
    const ws = window.XLSX.utils.json_to_sheet(rows);
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, ws, activeSubTab);
    window.XLSX.writeFile(wb, `Regularizacion_${activeSubTab}_${new Date().toISOString().split('T')[0]}.xlsx`);
  };

  const handleExportPDF = async () => {
    if (filteredItems.length === 0) return;
    let headers;
    let data;
    if (activeSubTab === 'SOBRANTE') {
      headers = [['Código Ref.', 'Sucursal\nLocalidad', 'Denominación\nSubcategoría', 'Características / Placa', 'Estado', 'Valor Ref.', 'Responsable / Unidad Org.']];
      data = filteredItems.map(i => [
        i.cod_patrimonial || '—',
        `${i.sucursal || '—'}${i.localidad ? `\n(${i.localidad})` : ''}`,
        `${i.denominacion || '—'}\n[${i.subcategoria || i.categoria || '—'}]`,
        `${i.placa ? `Placa: ${i.placa}\n` : ''}Marca: ${i.marca || 'S/M'} | Mod: ${i.modelo || 'S/M'}\nSerie: ${i.numero_serie || 'S/S'}`,
        i.estado_activo || '—',
        `S/. ${formatMoney(i.valor_en_libros)}`,
        `${i.responsable || 'Sin asignar'}${formatUnidadPuesto(i) ? `\n${formatUnidadPuesto(i)}` : ''}`,
      ]);
    } else if (activeSubTab === 'FALTANTE') {
      headers = [['Cód. Patrimonial', 'C. Contable\nC. Costo', 'Sucursal\nLocalidad', 'Denominación\nSubcategoría', 'Valor Libros', 'Responsable / Puesto', 'Detección / Acta']];
      data = filteredItems.map(i => [
        i.cod_patrimonial || '—',
        `${i.cuenta_contable || '—'}\n${i.centro_costo || '—'}`,
        `${i.sucursal || '—'}${i.localidad ? `\n(${i.localidad})` : ''}`,
        `${i.denominacion || '—'}\n[${i.subcategoria || i.categoria || '—'}]`,
        `S/. ${formatMoney(i.valor_en_libros)}`,
        `${i.responsable || 'Sin asignar'}${formatUnidadPuesto(i) ? `\n${formatUnidadPuesto(i)}` : ''}`,
        `${formatDate(i.fecha_ingreso)}${i.n_acta ? `\nActa: ${i.n_acta}` : ''}`,
      ]);
    } else {
      headers = [['Cód. Patrimonial', 'C. Contable\nC. Costo', 'Sucursal\nLocalidad', 'Denominación\nSubcategoría', 'Características / Placa', 'Estado', 'Valor', 'Responsable / Puesto']];
      data = filteredItems.map(i => [
        i.cod_patrimonial || '—',
        `${i.cuenta_contable || '—'}\n${i.centro_costo || '—'}`,
        `${i.sucursal || '—'}${i.localidad ? `\n(${i.localidad})` : ''}`,
        `${i.denominacion || '—'}\n[${i.subcategoria || i.categoria || '—'}]`,
        `${i.placa ? `Placa: ${i.placa}\n` : ''}Marca: ${i.marca || 'S/M'} | Mod: ${i.modelo || 'S/M'}\nSerie: ${i.numero_serie || 'S/S'}`,
        i.estado_activo || '—',
        `S/. ${formatMoney(i.valor_en_libros)}`,
        `${i.responsable || i.propietario_manual || 'Sin asignar'}${formatUnidadPuesto(i) ? `\n${formatUnidadPuesto(i)}` : ''}`,
      ]);
    }
    await generateStandardPDF({
      title: 'CONTROL PATRIMONIAL - REGULARIZACIÓN',
      subtitle: `MÓDULO REGULARIZACIÓN - ${activeSubTab} (${filteredItems.length} registros)`,
      headers,
      data,
      filename: `Regularizacion_${activeSubTab}_${new Date().toISOString().split('T')[0]}.pdf`,
      orientation: 'landscape',
      sucursalFilter: filtroLocalidad || null,
    });
  };

  const isConciliacionModal = incorporarItem?.sub_modulo === 'CONCILIACION';
  const colSpanCount = activeSubTab === 'CONCILIACION' ? 12 : 10;

  const selectedContexts = useMemo(() => {
    const ctxs = new Set();
    filteredItems.forEach((i) => {
      if (selectedIds.has(i.id_regularizacion)) {
        ctxs.add(Number(i.id_sucursal) === 1 ? 'SEDE_CENTRAL' : 'UNIDAD_OPERATIVA');
      }
    });
    return Array.from(ctxs);
  }, [filteredItems, selectedIds]);

  const toggleSelectRow = (idReg) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(idReg)) next.delete(idReg);
      else next.add(idReg);
      return next;
    });
  };

  const toggleSelectPage = (checked) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      paginatedItems.forEach((i) => {
        if (checked) next.add(i.id_regularizacion);
        else next.delete(i.id_regularizacion);
      });
      return next;
    });
  };

  const handleSelectAllFiltered = () => {
    const next = new Set(selectedIds);
    filteredItems.forEach((i) => next.add(i.id_regularizacion));
    setSelectedIds(next);
  };

  const handleApplyBatch = async (changes) => {
    if (selectedIds.size === 0) return;
    setBatchApplying(true);
    try {
      const payloadItems = Array.from(selectedIds).map((id_regularizacion) => ({
        id_regularizacion,
        ...changes,
      }));
      const res = await edicionLoteRegularizacion(payloadItems, `Reasignación en lote (${activeSubTab})`);
      setSelectedIds(new Set());
      await loadAll();
      showToast(res.message || `Se actualizaron ${res.updated} registros.`);
    } catch (err) {
      setError(err.message || 'Error en edición por lote.');
    } finally {
      setBatchApplying(false);
    }
  };

  const startInlineEdit = (item) => {
    setInlineEdit({
      id_regularizacion: item.id_regularizacion,
      id_sucursal: item.id_sucursal ? String(item.id_sucursal) : '',
      unidad: item.unidad || '',
      puesto_id: item.puesto_id ? String(item.puesto_id) : '',
      cod_personal: item.cod_personal || '',
      estado_activo: normalizeEstadoFisico(item.estado_activo, 'REGULAR'),
    });
  };

  const saveInlineEdit = async () => {
    if (!inlineEdit || inlineSaving) return;
    setInlineSaving(true);
    try {
      const payloadItem = {
        id_regularizacion: inlineEdit.id_regularizacion,
        id_sucursal: inlineEdit.id_sucursal ? Number(inlineEdit.id_sucursal) : null,
        unidad: inlineEdit.unidad || '',
        estado_activo: inlineEdit.estado_activo,
      };
      if (inlineEdit.puesto_id) payloadItem.puesto_id = Number(inlineEdit.puesto_id);
      else payloadItem.clear_puesto = true;
      if (inlineEdit.cod_personal) payloadItem.cod_personal = inlineEdit.cod_personal;
      else payloadItem.clear_personal = true;

      await edicionLoteRegularizacion([payloadItem], `Edición rápida en fila (${activeSubTab})`);
      setInlineEdit(null);
      await loadAll();
      showToast('Registro actualizado en tabla.');
    } catch (err) {
      setError(err.message || 'Error al guardar edición rápida.');
    } finally {
      setInlineSaving(false);
    }
  };

  // Helpers de celdas reutilizables y consistentes (con soporte Inline Edit)
  const renderCheckboxCell = (item) => (
    <td className="px-2 py-1.5 text-center align-middle">
      <input
        type="checkbox"
        checked={selectedIds.has(item.id_regularizacion)}
        onChange={() => toggleSelectRow(item.id_regularizacion)}
        className="rounded border-slate-300 text-[#00509d] cursor-pointer h-3.5 w-3.5"
      />
    </td>
  );

  const renderSucursalCell = (item) => {
    if (inlineEdit?.id_regularizacion === item.id_regularizacion) {
      return (
        <td className="px-2 py-1.5 text-center align-middle">
          <select
            value={inlineEdit.id_sucursal}
            onChange={(e) => {
              const newSuc = e.target.value;
              const newCtx = Number(newSuc) === 1 ? 'SEDE_CENTRAL' : 'UNIDAD_OPERATIVA';
              const oldP = allPuestos.find(p => String(p.value) === String(inlineEdit.puesto_id));
              const keepP = oldP && oldP.tipo_contexto === newCtx;
              setInlineEdit(prev => ({
                ...prev,
                id_sucursal: newSuc,
                puesto_id: keepP ? prev.puesto_id : '',
                unidad: keepP ? prev.unidad : '',
              }));
            }}
            className="w-full h-7 px-1 text-[10.5px] font-bold bg-white border border-amber-400 rounded-md focus:outline-none"
          >
            <option value="">Sucursal...</option>
            {sucursales.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
        </td>
      );
    }
    return (
      <td className="px-2 py-1.5 text-center align-middle whitespace-nowrap">
        <div className="font-bold text-slate-800 text-[10.5px] leading-tight">{item.sucursal || '—'}</div>
        {item.localidad && <div className="text-[9px] text-slate-500 mt-0.5">({item.localidad})</div>}
      </td>
    );
  };

  const renderEstadoCell = (item) => {
    if (inlineEdit?.id_regularizacion === item.id_regularizacion) {
      return (
        <td className="px-2 py-1.5 text-center align-middle whitespace-nowrap">
          <select
            value={inlineEdit.estado_activo}
            onChange={(e) => setInlineEdit(prev => ({ ...prev, estado_activo: e.target.value }))}
            className="h-7 px-1 text-[10.5px] font-bold bg-white border border-amber-400 rounded-md focus:outline-none"
          >
            {VALID_ESTADOS_FISICOS.map(est => <option key={est} value={est}>{est}</option>)}
          </select>
        </td>
      );
    }
    return (
      <td className="px-2 py-1.5 text-center align-middle whitespace-nowrap">
        {renderEstadoBadge(item.estado_activo)}
      </td>
    );
  };

  const renderEspecificacionesCell = (item) => (
    <td className="px-2 py-1.5 align-middle text-[10px] leading-tight">
      {item.placa ? (
        <div className="space-y-0.5 text-slate-600">
          <div>
            <span className="text-slate-400 font-semibold">Placa:</span>{' '}
            <span className="font-mono font-extrabold text-slate-900 bg-amber-100/90 px-1 rounded">{item.placa}</span>
          </div>
          <div className="truncate"><span className="text-slate-400 font-semibold">Mot:</span> <span className="font-mono text-slate-800">{item.nro_motor || '—'}</span></div>
          <div className="truncate"><span className="text-slate-400 font-semibold">Chas:</span> <span className="font-mono text-slate-800">{item.nro_chasis || '—'}</span></div>
        </div>
      ) : (
        <div className="text-slate-700 line-clamp-2">
          {item.caracteristicas_accesorios || item.observaciones || <span className="text-slate-300">—</span>}
        </div>
      )}
    </td>
  );

  const renderResponsableUnidadCell = (item, fallback = 'Sin asignar') => {
    if (inlineEdit?.id_regularizacion === item.id_regularizacion) {
      const ctx = Number(inlineEdit.id_sucursal || item.id_sucursal) === 1 ? 'SEDE_CENTRAL' : 'UNIDAD_OPERATIVA';
      const unidades = Array.from(new Set(allPuestos.filter(p => p.tipo_contexto === ctx && p.departamento).map(p => p.departamento))).sort((a, b) => a.localeCompare(b));
      const puestos = allPuestos.filter(p => p.tipo_contexto === ctx && (!inlineEdit.unidad || p.departamento === inlineEdit.unidad));
      return (
        <td className="px-2 py-1.5 align-middle min-w-[175px]">
          <div className="space-y-1">
            <select
              value={inlineEdit.cod_personal}
              onChange={(e) => setInlineEdit(prev => ({ ...prev, cod_personal: e.target.value }))}
              className="w-full h-6 px-1 text-[10px] font-bold bg-white border border-amber-400 rounded focus:outline-none"
            >
              <option value="">Sin asignar</option>
              {personal.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
            </select>
            <select
              value={inlineEdit.unidad}
              onChange={(e) => setInlineEdit(prev => ({ ...prev, unidad: e.target.value, puesto_id: '' }))}
              className="w-full h-6 px-1 text-[9.5px] font-semibold bg-white border border-amber-300 rounded focus:outline-none"
            >
              <option value="">Unidad orgánica...</option>
              {unidades.map(u => <option key={u} value={u}>{u}</option>)}
            </select>
            <select
              value={inlineEdit.puesto_id}
              onChange={(e) => {
                const val = e.target.value;
                const pObj = allPuestos.find(p => String(p.value) === String(val));
                setInlineEdit(prev => ({
                  ...prev,
                  puesto_id: val,
                  unidad: pObj?.departamento || prev.unidad,
                }));
              }}
              className="w-full h-6 px-1 text-[9.5px] font-semibold bg-white border border-amber-300 rounded focus:outline-none"
            >
              <option value="">Puesto...</option>
              {puestos.map(p => <option key={p.value} value={p.value}>{inlineEdit.unidad ? p.label : `${p.departamento} · ${p.label}`}</option>)}
            </select>
          </div>
        </td>
      );
    }
    const unidadPuesto = formatUnidadPuesto(item);
    return (
      <td className="px-2 py-1.5 align-middle">
        <div className="font-bold text-slate-800 text-[10.5px] truncate max-w-[175px]">
          {item.responsable || fallback}
        </div>
        {unidadPuesto && (
          <div className="text-[9px] text-slate-500 font-medium uppercase truncate max-w-[175px] mt-0.5" title={unidadPuesto}>
            {unidadPuesto}
          </div>
        )}
      </td>
    );
  };

  const renderActionsCell = (item) => {
    if (inlineEdit?.id_regularizacion === item.id_regularizacion) {
      return (
        <td className="px-2 py-1.5 text-center align-middle whitespace-nowrap">
          <div className="flex items-center justify-center gap-1">
            <button
              type="button"
              disabled={inlineSaving}
              onClick={saveInlineEdit}
              title="Guardar edición rápida"
              className="h-7 px-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-extrabold inline-flex items-center gap-1 cursor-pointer border-none"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{inlineSaving ? '...' : 'Guardar'}</span>
            </button>
            <button
              type="button"
              disabled={inlineSaving}
              onClick={() => setInlineEdit(null)}
              title="Cancelar"
              className="h-7 w-7 bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-600 rounded-lg inline-flex items-center justify-center cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </td>
      );
    }
    const canIncorporar = item.sub_modulo === 'CONCILIACION' || item.sub_modulo === 'SOBRANTE';
    const canPassToControl = item.sub_modulo === 'SOBRANTE' && !['INCORPORADO', 'DESCARTADO'].includes(item.estado_regularizacion);
    return (
      <td className="px-2 py-1.5 text-center align-middle whitespace-nowrap">
        <div className="flex items-center justify-center gap-1">
          {canIncorporar && (
            <button
              type="button"
              onClick={() => handleOpenIncorporar(item)}
              title={item.sub_modulo === 'CONCILIACION' ? 'Asociar Orden de Compra e Incorporar a Activos Fijos' : 'Incorporar Sobrante a Activos Fijos'}
              className="h-7 px-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-extrabold inline-flex items-center gap-1 cursor-pointer border-none shadow-2xs"
            >
              {item.sub_modulo === 'CONCILIACION' ? <FileCheck2 className="w-3 h-3" /> : <ArrowRightCircle className="w-3 h-3" />}
              <span>{item.sub_modulo === 'CONCILIACION' ? 'Asociar O/C' : 'Incorporar'}</span>
            </button>
          )}
          {canPassToControl && (
            <button
              type="button"
              disabled={passingControlId !== null}
              onClick={() => handlePassToControl(item)}
              className="h-7 px-2 rounded-lg border border-sky-300 bg-sky-50 text-sky-800 text-[10px] font-semibold hover:bg-sky-100 disabled:opacity-50"
            >
              {passingControlId === item.id_regularizacion ? 'Publicando…' : 'Pasar a Control'}
            </button>
          )}
          <button
            type="button"
            onClick={() => startInlineEdit(item)}
            title="Edición rápida en fila (Sucursal, Puesto, Responsable, Estado)"
            className="h-7 w-7 bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-700 rounded-lg inline-flex items-center justify-center cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => handleOpenEdit(item)}
            title="Editar registro completo"
            className="h-7 w-7 bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-600 rounded-lg inline-flex items-center justify-center cursor-pointer"
          >
            <Pencil className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => handleDelete(item)}
            title="Eliminar registro"
            className="h-7 w-7 bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-600 rounded-lg inline-flex items-center justify-center cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </td>
    );
  };

  const registerButtonLabel = {
    CONCILIACION: 'Registrar Conciliación',
    SOBRANTE: 'Registrar Sobrante',
    FALTANTE: 'Registrar Faltante',
    TERCERO: 'Registrar Tercero',
    CONTROL: 'Registrar Control',
  }[activeSubTab] || 'Registrar';

  return (
    <div className="flex flex-col h-full space-y-2 overflow-hidden animate-fadeIn">
      <ModuleHeader
        icon={Layers}
        iconTone="sky"
        title="Regularización Patrimonial"
        badge="NIIF · NIC 16"
        actions={(
          <>
            <button
              type="button"
              onClick={() => { setLoteMsg(''); setMostrarArchivados(false); setShowLotesModal(true); }}
              className="h-8 px-3 inline-flex items-center gap-1.5 bg-slate-800 hover:bg-slate-900 text-white font-bold rounded-lg text-xs shadow-2xs cursor-pointer border-none"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Lotes / Excel ({lotesVisibles.filter(l => l.estado_lote === 'ACTIVO').length})</span>
            </button>
            <button type="button" onClick={handleExportExcel} className={HEADER_BTN.excel}>
              <FileSpreadsheet className="w-3.5 h-3.5" /><span>Excel</span>
            </button>
            <button type="button" onClick={handleExportPDF} className={HEADER_BTN.pdf}>
              <FileText className="w-3.5 h-3.5" /><span>PDF</span>
            </button>
            <button type="button" onClick={handleOpenCreate} className={HEADER_BTN.primary}>
              <Plus className="w-3.5 h-3.5" /><span>{registerButtonLabel}</span>
            </button>
          </>
        )}
      />

      {/* 5 Sub-pestañas KPI interactivas */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 shrink-0">
        {SUB_TABS.map(tab => {
          const active = activeSubTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveSubTab(tab.key)}
              title={tab.desc}
              className={`px-3 py-2 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between ${
                active
                  ? 'border-[#00B0F0] ring-2 ring-[#00B0F0]/20 bg-sky-50/60 shadow-xs'
                  : 'border-slate-200 bg-white hover:border-sky-300'
              }`}
            >
              <span className={`text-[10.5px] font-extrabold uppercase tracking-wider ${active ? 'text-[#0077b6]' : 'text-slate-600'}`}>
                {tab.label}
              </span>
              <span className={`text-base font-black font-mono ${active ? 'text-[#00509d]' : 'text-slate-900'}`}>
                {countsBySubTab[tab.key] || 0}
              </span>
            </button>
          );
        })}
      </div>

      {/* Barra de filtros */}
      <div className="flex flex-wrap items-center gap-2 bg-white p-2 rounded-xl border border-slate-200 shadow-2xs shrink-0">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[#00B0F0]" />
          <input
            type="text"
            placeholder="Buscar código, denominación, subcategoría, placa, serie, responsable..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-8 pr-7 h-8 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#00B0F0]/20 focus:border-[#00B0F0]"
          />
          {searchTerm && (
            <button
              type="button"
              onClick={() => setSearchTerm('')}
              title="Limpiar búsqueda"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-rose-500 border-none bg-transparent cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <select
          value={filtroLocalidad}
          onChange={(e) => setFiltroLocalidad(e.target.value)}
          className="h-8 px-2.5 bg-slate-50 focus:bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#00B0F0]/20 focus:border-[#00B0F0]"
        >
          <option value="">Todas las localidades</option>
          {sortLocalidades(localidades).map(l => (
            <option key={l.value} value={l.label}>{l.label}</option>
          ))}
        </select>

        <select
          value={filtroSucursal}
          onChange={(e) => setFiltroSucursal(e.target.value)}
          className="h-8 px-2.5 bg-slate-50 focus:bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#00B0F0]/20 focus:border-[#00B0F0]"
        >
          <option value="">Todas las sucursales</option>
          {sucursales.map(s => (
            <option key={s.value} value={s.value}>{s.label}</option>
          ))}
        </select>

        <select
          value={filtroEstado}
          onChange={(e) => setFiltroEstado(e.target.value)}
          className="h-8 px-2.5 bg-slate-50 focus:bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#00B0F0]/20 focus:border-[#00B0F0]"
        >
          <option value="">Todos los estados</option>
          {VALID_ESTADOS_FISICOS.map(est => (
            <option key={est} value={est}>{est}</option>
          ))}
        </select>

        {(activeSubTab === 'CONCILIACION' || activeSubTab === 'SOBRANTE') && (
          <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 px-2 py-1 rounded-lg bg-amber-50 border border-amber-200 cursor-pointer">
            <input
              type="checkbox"
              checked={soloObservados}
              onChange={(e) => setSoloObservados(e.target.checked)}
              className="rounded border-amber-300 text-amber-600 cursor-pointer"
            />
            <span>Solo Observados</span>
          </label>
        )}

        {(searchTerm || filtroLocalidad || filtroSucursal || filtroEstado || soloObservados || activeColFilterCount > 0) && (
          <button
            type="button"
            onClick={() => {
              setSearchTerm('');
              setFiltroLocalidad('');
              setFiltroSucursal('');
              setFiltroEstado('');
              setSoloObservados(false);
              setColFilters({});
              setSortConfig({ key: null, direction: null });
            }}
            className="h-8 px-2.5 flex items-center gap-1 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-[11px] font-bold cursor-pointer"
            title="Quitar todos los filtros"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Limpiar{activeColFilterCount > 0 ? ` (${activeColFilterCount})` : ''}</span>
          </button>
        )}

        <div className="px-2.5 py-1 rounded-lg bg-sky-50 border border-sky-200 text-[11px] font-bold text-[#0077b6]">
          Mostrando <span className="font-mono text-[#00509d]">{filteredItems.length}</span>
        </div>
      </div>

      {/* Notificaciones */}
      {successMsg && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-3 py-2 rounded-xl flex items-center gap-2 text-xs font-semibold shrink-0">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}
      {error && (
        <div className="bg-rose-50 border border-rose-200 text-rose-800 px-3 py-2 rounded-xl flex items-center gap-2 text-xs font-semibold shrink-0">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Barra de Reasignación en Lote */}
      <BatchReassignBar
        selectedCount={selectedIds.size}
        totalFilteredCount={filteredItems.length}
        selectedContexts={selectedContexts}
        onSelectAllFiltered={handleSelectAllFiltered}
        onClearSelection={() => setSelectedIds(new Set())}
        sucursales={sucursales}
        allPuestos={allPuestos}
        personal={personal}
        onApply={handleApplyBatch}
        applying={batchApplying}
      />

      {/* TABLA DINÁMICA POR SUB-PESTAÑA CON FILTROS EN ENCABEZADOS */}
      {(() => {
        const renderColFilter = (title, colKey, align = 'center') => (
          <ExcelHeaderFilter
            title={title}
            columnKey={colKey}
            data={getFilterOptionsData(colKey)}
            selectedValues={colFilters[colKey] || []}
            onFilterChange={(vals) => handleColFilterChange(colKey, vals)}
            currentSort={sortConfig}
            onSortChange={handleSortChange}
            getValue={COLUMN_GETTERS[colKey]}
            className={align === 'center' ? 'justify-center' : align === 'right' ? 'justify-end' : 'justify-start'}
          />
        );
        const renderSelectAllTh = () => (
          <th className="px-2 py-2 text-center w-8">
            <input
              type="checkbox"
              checked={paginatedItems.length > 0 && paginatedItems.every(i => selectedIds.has(i.id_regularizacion))}
              onChange={(e) => toggleSelectPage(e.target.checked)}
              title="Seleccionar todos los de esta página"
              className="rounded border-white/60 text-[#00509d] cursor-pointer h-3.5 w-3.5"
            />
          </th>
        );
        return (
      <div className="flex-1 min-h-0 bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden flex flex-col">
        <div className="flex-1 overflow-auto">
          <table className={`${activeSubTab === 'CONCILIACION' ? 'min-w-[1440px]' : 'min-w-[1220px]'} w-full divide-y divide-slate-200 border-collapse text-xs`}>
            <thead className="sticky top-0 bg-[#00B0F0] text-white z-10 shadow-sm">
              {activeSubTab === 'CONCILIACION' && (
                <tr className="text-[10px] font-extrabold uppercase tracking-wider">
                  {renderSelectAllTh()}
                  <th className="px-2 py-2 text-center w-28">{renderColFilter('Cód. Patrimonial', 'cod_patrimonial', 'center')}</th>
                  <th className="px-2 py-2 text-center w-28">
                    <div className="flex flex-col items-center gap-0.5">
                      {renderColFilter('C. Contable', 'cuenta_contable', 'center')}
                      {renderColFilter('C. Costo', 'centro_costo', 'center')}
                    </div>
                  </th>
                  <th className="px-2 py-2 text-center w-28">
                    <div className="flex flex-col items-center gap-0.5">
                      {renderColFilter('F. Ingreso', 'fecha_ingreso', 'center')}
                      {renderColFilter('F. Asig.', 'fecha_asignacion', 'center')}
                    </div>
                  </th>
                  <th className="px-2 py-2 text-center w-32">
                    <div className="flex flex-col items-center gap-0.5">
                      {renderColFilter('Sucursal', 'sucursal', 'center')}
                      {renderColFilter('Localidad', 'localidad', 'center')}
                    </div>
                  </th>
                  <th className="px-2.5 py-2 text-left min-w-[190px]">
                    <div className="flex flex-col items-start gap-0.5">
                      {renderColFilter('Denominación', 'denominacion', 'left')}
                      {renderColFilter('Subcategoría', 'subcategoria', 'left')}
                    </div>
                  </th>
                  <th className="px-2 py-2 text-left w-40">{renderColFilter('Características (Marca)', 'marca', 'left')}</th>
                  <th className="px-2 py-2 text-left w-44">{renderColFilter('Especificaciones / Placa', 'especificaciones', 'left')}</th>
                  <th className="px-2 py-2 text-center w-24">{renderColFilter('Estado', 'estado_activo', 'center')}</th>
                  <th className="px-2 py-2 text-right w-28">
                    <div className="flex flex-col items-end gap-0.5">
                      {renderColFilter('Valor Libros', 'valor_en_libros', 'right')}
                      {renderColFilter('Vida Útil', 'vida_util_anios', 'right')}
                    </div>
                  </th>
                  <th className="px-2 py-2 text-left w-44">
                    <div className="flex flex-col items-start gap-0.5">
                      {renderColFilter('Responsable', 'responsable', 'left')}
                      {renderColFilter('Puesto', 'unidad_organica', 'left')}
                    </div>
                  </th>
                  <th className="px-2 py-2 text-center w-40">Acciones</th>
                </tr>
              )}
              {activeSubTab === 'SOBRANTE' && (
                <tr className="text-[10px] font-extrabold uppercase tracking-wider">
                  {renderSelectAllTh()}
                  <th className="px-2 py-2 text-center w-32">{renderColFilter('Código Ref.', 'cod_patrimonial', 'center')}</th>
                  <th className="px-2 py-2 text-center w-32">
                    <div className="flex flex-col items-center gap-0.5">
                      {renderColFilter('Sucursal', 'sucursal', 'center')}
                      {renderColFilter('Localidad', 'localidad', 'center')}
                    </div>
                  </th>
                  <th className="px-2.5 py-2 text-left min-w-[200px]">
                    <div className="flex flex-col items-start gap-0.5">
                      {renderColFilter('Denominación', 'denominacion', 'left')}
                      {renderColFilter('Subcategoría', 'subcategoria', 'left')}
                    </div>
                  </th>
                  <th className="px-2 py-2 text-left w-44">{renderColFilter('Características (Marca)', 'marca', 'left')}</th>
                  <th className="px-2 py-2 text-left w-48">{renderColFilter('Especificaciones / Vehículo', 'especificaciones', 'left')}</th>
                  <th className="px-2 py-2 text-center w-24">{renderColFilter('Estado', 'estado_activo', 'center')}</th>
                  <th className="px-2 py-2 text-right w-28">{renderColFilter('Valor Ref. (S/.)', 'valor_en_libros', 'right')}</th>
                  <th className="px-2 py-2 text-left w-44">
                    <div className="flex flex-col items-start gap-0.5">
                      {renderColFilter('Responsable', 'responsable', 'left')}
                      {renderColFilter('Puesto', 'unidad_organica', 'left')}
                    </div>
                  </th>
                  <th className="px-2 py-2 text-center w-40">Acciones</th>
                </tr>
              )}
              {activeSubTab === 'FALTANTE' && (
                <tr className="text-[10px] font-extrabold uppercase tracking-wider">
                  {renderSelectAllTh()}
                  <th className="px-2 py-2 text-center w-28">{renderColFilter('Cód. Patrimonial', 'cod_patrimonial', 'center')}</th>
                  <th className="px-2 py-2 text-center w-28">
                    <div className="flex flex-col items-center gap-0.5">
                      {renderColFilter('C. Contable', 'cuenta_contable', 'center')}
                      {renderColFilter('C. Costo', 'centro_costo', 'center')}
                    </div>
                  </th>
                  <th className="px-2 py-2 text-center w-32">
                    <div className="flex flex-col items-center gap-0.5">
                      {renderColFilter('Sucursal', 'sucursal', 'center')}
                      {renderColFilter('Localidad', 'localidad', 'center')}
                    </div>
                  </th>
                  <th className="px-2.5 py-2 text-left min-w-[190px]">
                    <div className="flex flex-col items-start gap-0.5">
                      {renderColFilter('Denominación', 'denominacion', 'left')}
                      {renderColFilter('Subcategoría', 'subcategoria', 'left')}
                    </div>
                  </th>
                  <th className="px-2 py-2 text-left w-44">{renderColFilter('Características (Marca)', 'marca', 'left')}</th>
                  <th className="px-2 py-2 text-right w-28">{renderColFilter('Valor Libros', 'valor_en_libros', 'right')}</th>
                  <th className="px-2 py-2 text-left w-44">
                    <div className="flex flex-col items-start gap-0.5">
                      {renderColFilter('Responsable', 'responsable', 'left')}
                      {renderColFilter('Puesto', 'unidad_organica', 'left')}
                    </div>
                  </th>
                  <th className="px-2 py-2 text-left w-48">
                    <div className="flex flex-col items-start gap-0.5">
                      {renderColFilter('F. Detección', 'fecha_ingreso', 'left')}
                      {renderColFilter('N° Acta', 'n_acta', 'left')}
                    </div>
                  </th>
                  <th className="px-2 py-2 text-center w-24">Acciones</th>
                </tr>
              )}
              {activeSubTab === 'TERCERO' && (
                <tr className="text-[10px] font-extrabold uppercase tracking-wider">
                  {renderSelectAllTh()}
                  <th className="px-2 py-2 text-center w-28">{renderColFilter('Código', 'cod_patrimonial', 'center')}</th>
                  <th className="px-2 py-2 text-center w-28">
                    <div className="flex flex-col items-center gap-0.5">
                      {renderColFilter('F. Ingreso', 'fecha_ingreso', 'center')}
                      {renderColFilter('F. Salida', 'fecha_salida', 'center')}
                    </div>
                  </th>
                  <th className="px-2 py-2 text-center w-32">
                    <div className="flex flex-col items-center gap-0.5">
                      {renderColFilter('Sucursal', 'sucursal', 'center')}
                      {renderColFilter('Localidad', 'localidad', 'center')}
                    </div>
                  </th>
                  <th className="px-2.5 py-2 text-left min-w-[190px]">
                    <div className="flex flex-col items-start gap-0.5">
                      {renderColFilter('Denominación', 'denominacion', 'left')}
                      {renderColFilter('Subcategoría', 'subcategoria', 'left')}
                    </div>
                  </th>
                  <th className="px-2 py-2 text-left w-44">{renderColFilter('Características (Marca)', 'marca', 'left')}</th>
                  <th className="px-2 py-2 text-center w-24">{renderColFilter('Estado', 'estado_activo', 'center')}</th>
                  <th className="px-2 py-2 text-left w-44">{renderColFilter('Propietario (Tercero)', 'propietario_manual', 'left')}</th>
                  <th className="px-2 py-2 text-left w-44">
                    <div className="flex flex-col items-start gap-0.5">
                      {renderColFilter('Custodia', 'responsable', 'left')}
                      {renderColFilter('Puesto', 'unidad_organica', 'left')}
                    </div>
                  </th>
                  <th className="px-2 py-2 text-center w-24">Acciones</th>
                </tr>
              )}
              {activeSubTab === 'CONTROL' && (
                <tr className="text-[10px] font-extrabold uppercase tracking-wider">
                  {renderSelectAllTh()}
                  <th className="px-2 py-2 text-center w-28">{renderColFilter('Código', 'cod_patrimonial', 'center')}</th>
                  <th className="px-2 py-2 text-center w-28">
                    <div className="flex flex-col items-center gap-0.5">
                      {renderColFilter('F. Ingreso', 'fecha_ingreso', 'center')}
                      {renderColFilter('F. Asig.', 'fecha_asignacion', 'center')}
                    </div>
                  </th>
                  <th className="px-2 py-2 text-center w-32">
                    <div className="flex flex-col items-center gap-0.5">
                      {renderColFilter('Sucursal', 'sucursal', 'center')}
                      {renderColFilter('Localidad', 'localidad', 'center')}
                    </div>
                  </th>
                  <th className="px-2.5 py-2 text-left min-w-[190px]">
                    <div className="flex flex-col items-start gap-0.5">
                      {renderColFilter('Denominación', 'denominacion', 'left')}
                      {renderColFilter('Subcategoría', 'subcategoria', 'left')}
                    </div>
                  </th>
                  <th className="px-2 py-2 text-left w-44">{renderColFilter('Especificaciones', 'especificaciones', 'left')}</th>
                  <th className="px-2 py-2 text-center w-24">{renderColFilter('Estado', 'estado_activo', 'center')}</th>
                  <th className="px-2 py-2 text-right w-28">{renderColFilter('Valor Ref. (S/.)', 'valor_en_libros', 'right')}</th>
                  <th className="px-2 py-2 text-left w-44">
                    <div className="flex flex-col items-start gap-0.5">
                      {renderColFilter('Responsable', 'responsable', 'left')}
                      {renderColFilter('Puesto', 'unidad_organica', 'left')}
                    </div>
                  </th>
                  <th className="px-2 py-2 text-center w-24">Acciones</th>
                </tr>
              )}
            </thead>

            <tbody className="divide-y divide-slate-100 bg-white" style={{ '--inicio-registros': pageSize === 0 ? 0 : (safePage - 1) * pageSize }}>
              {loading ? (
                <tr>
                  <td colSpan={colSpanCount} className="p-10 text-center text-slate-400">
                    <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-brand-500" />
                    Cargando registros de Regularización...
                  </td>
                </tr>
              ) : filteredItems.length === 0 ? (
                <tr>
                  <td colSpan={colSpanCount} className="p-10 text-center text-slate-400">
                    No hay registros en <strong>{activeSubTab}</strong> con los filtros actuales.
                  </td>
                </tr>
              ) : (
                paginatedItems.map((item, idx) => {
                  const rowBg = `${idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/50'} hover:bg-blue-50/60 transition-colors`;
                  const hasFlag = item.flag_calidad && item.flag_calidad !== 'OK' && item.flag_calidad !== 'VEHICULO';

                  if (activeSubTab === 'CONCILIACION') {
                    return (
                      <tr key={item.id_regularizacion} className={rowBg}>
                        {renderCheckboxCell(item)}
                        <td className="px-2 py-1.5 text-center align-middle whitespace-nowrap">
                          <span className="inline-block px-1.5 py-0.5 rounded font-mono font-bold text-[10.5px] bg-blue-50 text-[#00509d] border border-blue-200">
                            {item.cod_patrimonial}
                          </span>
                          {hasFlag && (
                            <div className="mt-0.5 text-[8.5px] font-extrabold text-amber-700 bg-amber-50 border border-amber-200 rounded px-1 truncate max-w-[105px] mx-auto" title={item.flag_calidad}>
                              {item.flag_calidad}
                            </div>
                          )}
                        </td>
                        <td className="px-2 py-1.5 text-center align-middle whitespace-nowrap">
                          <div className="text-[10px] text-[#0077b6] font-mono font-extrabold leading-tight">{item.cuenta_contable || '—'}</div>
                          <div className="text-[9.5px] text-slate-500 font-mono mt-0.5 leading-tight">{item.centro_costo || '—'}</div>
                        </td>
                        <td className="px-2 py-1.5 text-center align-middle whitespace-nowrap text-[10px]">
                          <div className="text-slate-700 font-medium leading-tight">
                            Ing: <span className="text-slate-500 font-normal">{formatDate(item.fecha_alta_factura || item.fecha_ingreso)}</span>
                          </div>
                          <div className="text-slate-700 font-medium leading-tight mt-0.5">
                            Asig: <span className="text-slate-500 font-normal">{formatDate(item.fecha_asignacion)}</span>
                          </div>
                        </td>
                        {renderSucursalCell(item)}
                        <td className="px-2.5 py-1.5 align-middle">
                          <div className="font-bold text-slate-900 text-[11px] leading-tight">{item.denominacion}</div>
                          <div className="text-[9px] text-[#0077b6] font-bold italic uppercase mt-0.5">{item.subcategoria || item.categoria || '—'}</div>
                        </td>
                        <td className="px-2 py-1.5 align-middle text-[10px] text-slate-600 leading-tight">
                          <div className="truncate"><span className="text-slate-400 font-semibold">Marca:</span> <span className="text-slate-800 font-medium">{item.marca || 'S/M'}</span></div>
                          <div className="truncate"><span className="text-slate-400 font-semibold">Mod:</span> {item.modelo || '—'}</div>
                          <div className="truncate font-mono"><span className="text-slate-400 font-semibold font-sans">Serie:</span> {item.numero_serie || 'S/S'}{item.color ? ` · ${item.color}` : ''}</div>
                        </td>
                        {renderEspecificacionesCell(item)}
                        {renderEstadoCell(item)}
                        <td className="px-2 py-1.5 text-right align-middle whitespace-nowrap font-mono">
                          <div className="text-[10.5px] font-bold text-slate-800">S/. {formatMoney(item.valor_en_libros)}</div>
                          <div className="text-[9px] text-slate-400">{item.vida_util_anios ? `${item.vida_util_anios} años` : '—'}</div>
                        </td>
                        {renderResponsableUnidadCell(item)}
                        {renderActionsCell(item)}
                      </tr>
                    );
                  }

                  if (activeSubTab === 'SOBRANTE') {
                    return (
                      <tr key={item.id_regularizacion} className={rowBg}>
                        {renderCheckboxCell(item)}
                        <td className="px-2 py-1.5 text-center align-middle whitespace-nowrap">
                          <span className="inline-block px-1.5 py-0.5 rounded font-mono font-bold text-[10.5px] bg-amber-50 text-amber-800 border border-amber-200">
                            {item.cod_patrimonial}
                          </span>
                          {hasFlag && (
                            <div className="mt-0.5 text-[8.5px] font-extrabold text-amber-700 bg-amber-50 border border-amber-200 rounded px-1 truncate max-w-[110px] mx-auto" title={item.flag_calidad}>
                              {item.flag_calidad}
                            </div>
                          )}
                        </td>
                        {renderSucursalCell(item)}
                        <td className="px-2.5 py-1.5 align-middle">
                          <div className="font-bold text-slate-900 text-[11px] leading-tight">{item.denominacion}</div>
                          <div className="text-[9px] text-[#0077b6] font-bold italic uppercase mt-0.5">{item.subcategoria || item.categoria || '—'}</div>
                        </td>
                        <td className="px-2 py-1.5 align-middle text-[10px] text-slate-600 leading-tight">
                          <div className="truncate"><span className="text-slate-400 font-semibold">Marca:</span> <span className="text-slate-800 font-medium">{item.marca || 'S/M'}</span></div>
                          <div className="truncate"><span className="text-slate-400 font-semibold">Mod:</span> {item.modelo || '—'}</div>
                          <div className="truncate font-mono"><span className="text-slate-400 font-semibold font-sans">Serie:</span> {item.numero_serie || 'S/S'}{item.color ? ` · ${item.color}` : ''}</div>
                        </td>
                        {renderEspecificacionesCell(item)}
                        {renderEstadoCell(item)}
                        <td className="px-2 py-1.5 text-right align-middle whitespace-nowrap font-mono">
                          <div className="text-[10.5px] font-bold text-slate-800">S/. {formatMoney(item.valor_en_libros)}</div>
                          {item.fecha_ingreso && <div className="text-[9px] text-slate-500">Hallazgo: {formatDate(item.fecha_ingreso)}</div>}
                          {item.fecha_asignacion && <div className="text-[9px] text-slate-500">Asig.: {formatDate(item.fecha_asignacion)}</div>}
                        </td>
                        {renderResponsableUnidadCell(item)}
                        {renderActionsCell(item)}
                      </tr>
                    );
                  }

                  if (activeSubTab === 'FALTANTE') {
                    return (
                      <tr key={item.id_regularizacion} className={rowBg}>
                        {renderCheckboxCell(item)}
                        <td className="px-2 py-1.5 text-center align-middle whitespace-nowrap">
                          <span className="inline-block px-1.5 py-0.5 rounded font-mono font-bold text-[10.5px] bg-rose-50 text-rose-700 border border-rose-200">
                            {item.cod_patrimonial}
                          </span>
                        </td>
                        <td className="px-2 py-1.5 text-center align-middle whitespace-nowrap">
                          <div className="text-[10px] text-[#0077b6] font-mono font-extrabold leading-tight">{item.cuenta_contable || '—'}</div>
                          <div className="text-[9.5px] text-slate-500 font-mono mt-0.5 leading-tight">{item.centro_costo || '—'}</div>
                        </td>
                        {renderSucursalCell(item)}
                        <td className="px-2.5 py-1.5 align-middle">
                          <div className="font-bold text-slate-900 text-[11px] leading-tight">{item.denominacion}</div>
                          <div className="text-[9px] text-[#0077b6] font-bold italic uppercase mt-0.5">{item.subcategoria || item.categoria || '—'}</div>
                        </td>
                        <td className="px-2 py-1.5 align-middle text-[10px] text-slate-600 leading-tight">
                          {item.placa && (
                            <div className="mb-0.5">
                              <span className="font-mono font-extrabold text-slate-900 bg-amber-100/90 px-1 rounded">Placa: {item.placa}</span>
                            </div>
                          )}
                          <div className="truncate"><span className="text-slate-400 font-semibold">Marca:</span> {item.marca || 'S/M'} · {item.modelo || '—'}</div>
                          <div className="truncate font-mono"><span className="text-slate-400 font-semibold font-sans">Serie:</span> {item.numero_serie || 'S/S'}</div>
                        </td>
                        <td className="px-2 py-1.5 text-right align-middle whitespace-nowrap font-mono">
                          <div className="text-[10.5px] font-bold text-slate-800">S/. {formatMoney(item.valor_en_libros)}</div>
                        </td>
                        {renderResponsableUnidadCell(item)}
                        <td className="px-2 py-1.5 align-middle text-[10px] leading-tight">
                          <div className="font-semibold text-rose-700">
                            Detectado: {formatDate(item.fecha_ingreso)}
                          </div>
                          {item.n_acta && <div className="font-mono text-slate-700 font-bold">Acta: {item.n_acta}</div>}
                          {item.observaciones && <div className="text-slate-500 line-clamp-2 mt-0.5">{item.observaciones}</div>}
                        </td>
                        {renderActionsCell(item)}
                      </tr>
                    );
                  }

                  if (activeSubTab === 'TERCERO') {
                    return (
                      <tr key={item.id_regularizacion} className={rowBg}>
                        {renderCheckboxCell(item)}
                        <td className="px-2 py-1.5 text-center align-middle whitespace-nowrap">
                          <span className="inline-block px-1.5 py-0.5 rounded font-mono font-bold text-[10.5px] bg-indigo-50 text-indigo-700 border border-indigo-200">
                            {item.cod_patrimonial}
                          </span>
                        </td>
                        <td className="px-2 py-1.5 text-center align-middle whitespace-nowrap text-[10px]">
                          <div className="text-slate-700 font-medium leading-tight">Ing: <span className="text-slate-500 font-normal">{formatDate(item.fecha_ingreso)}</span></div>
                          <div className="text-slate-700 font-medium leading-tight mt-0.5">Sal: <span className="text-slate-500 font-normal">{formatDate(item.fecha_salida)}</span></div>
                        </td>
                        {renderSucursalCell(item)}
                        <td className="px-2.5 py-1.5 align-middle">
                          <div className="font-bold text-slate-900 text-[11px] leading-tight">{item.denominacion}</div>
                          <div className="text-[9px] text-[#0077b6] font-bold italic uppercase mt-0.5">{item.subcategoria || item.categoria || '—'}</div>
                        </td>
                        <td className="px-2 py-1.5 align-middle text-[10px] text-slate-600 leading-tight">
                          {item.placa && (
                            <div className="mb-0.5">
                              <span className="font-mono font-extrabold text-slate-900 bg-amber-100/90 px-1 rounded">Placa: {item.placa}</span>
                            </div>
                          )}
                          <div className="truncate"><span className="text-slate-400 font-semibold">Marca:</span> {item.marca || 'S/M'} · {item.modelo || '—'}</div>
                          <div className="truncate font-mono"><span className="text-slate-400 font-semibold font-sans">Serie:</span> {item.numero_serie || 'S/S'}</div>
                        </td>
                        {renderEstadoCell(item)}
                        <td className="px-2 py-1.5 align-middle">
                          <div className="font-bold text-indigo-900 text-[10.5px] truncate max-w-[175px]">
                            {item.propietario_manual || '—'}
                          </div>
                        </td>
                        {renderResponsableUnidadCell(item)}
                        {renderActionsCell(item)}
                      </tr>
                    );
                  }

                  // CONTROL
                  return (
                    <tr key={item.id_regularizacion} className={rowBg}>
                      {renderCheckboxCell(item)}
                      <td className="px-2 py-1.5 text-center align-middle whitespace-nowrap">
                        <span className="inline-block px-1.5 py-0.5 rounded font-mono font-bold text-[10.5px] bg-slate-100 text-slate-800 border border-slate-300">
                          {item.cod_patrimonial}
                        </span>
                        {item.cod_patrimonial_anterior && (
                          <div className="mt-0.5 text-[10px] text-slate-600">Antes: {item.cod_patrimonial_anterior}</div>
                        )}
                      </td>
                      <td className="px-2 py-1.5 text-center align-middle whitespace-nowrap text-[10px]">
                        <div className="text-slate-700 font-medium leading-tight">Ing: <span className="text-slate-500 font-normal">{formatDate(item.fecha_ingreso)}</span></div>
                        <div className="text-slate-700 font-medium leading-tight mt-0.5">Asig: <span className="text-slate-500 font-normal">{formatDate(item.fecha_asignacion)}</span></div>
                      </td>
                      {renderSucursalCell(item)}
                      <td className="px-2.5 py-1.5 align-middle">
                        <div className="font-bold text-slate-900 text-[11px] leading-tight">{item.denominacion}</div>
                        <div className="text-[9px] text-[#0077b6] font-bold italic uppercase mt-0.5">{item.subcategoria || item.categoria || '—'}</div>
                      </td>
                      {renderEspecificacionesCell(item)}
                      {renderEstadoCell(item)}
                      <td className="px-2 py-1.5 text-right align-middle whitespace-nowrap font-mono">
                        <div className="text-[10.5px] font-bold text-slate-800">S/. {formatMoney(item.valor_en_libros)}</div>
                      </td>
                      {renderResponsableUnidadCell(item)}
                      {renderActionsCell(item)}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        {filteredItems.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-slate-50 border-t border-slate-200 text-[11px] text-slate-600 shrink-0">
            <div className="flex items-center gap-2">
              <span>
                Mostrando{' '}
                <strong className="font-mono text-slate-900">
                  {pageSize === 0 ? 1 : (safePage - 1) * pageSize + 1}–
                  {pageSize === 0 ? filteredItems.length : Math.min(safePage * pageSize, filteredItems.length)}
                </strong>{' '}
                de <strong className="font-mono text-slate-900">{filteredItems.length}</strong> registros
              </span>
              <select
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value))}
                className="h-6 px-1.5 bg-white border border-slate-200 rounded text-[11px] font-semibold text-slate-700 cursor-pointer"
                title="Filas por página"
              >
                <option value={50}>50 / pág</option>
                <option value={100}>100 / pág</option>
                <option value={250}>250 / pág</option>
                <option value={0}>Todos</option>
              </select>
            </div>
            {pageSize > 0 && totalPages > 1 && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setCurrentPage(1)}
                  className="px-2 h-6 rounded border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 font-bold cursor-pointer"
                >
                  «
                </button>
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                  className="px-2 h-6 rounded border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 font-bold cursor-pointer"
                >
                  Anterior
                </button>
                <span className="px-2 font-mono font-bold text-slate-800">
                  Pág. {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                  className="px-2 h-6 rounded border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 font-bold cursor-pointer"
                >
                  Siguiente
                </button>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setCurrentPage(totalPages)}
                  className="px-2 h-6 rounded border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 font-bold cursor-pointer"
                >
                  »
                </button>
              </div>
            )}
          </div>
        )}
      </div>
        );
      })()}

      {/* MODAL CREAR / EDITAR — FORMATO ESPECÍFICO POR SUB-PESTAÑA */}
      <Modal open={showFormModal} onClose={() => setShowFormModal(false)} maxWidth="760px">
        <div className="p-5">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <div>
              <h3 className="text-base font-extrabold text-slate-900">
                {editingItem
                  ? `Editar ${form.sub_modulo} — ${editingItem.cod_patrimonial}`
                  : {
                      CONCILIACION: 'Nuevo Registro en Conciliación',
                      SOBRANTE: 'Registrar Bien Sobrante',
                      FALTANTE: 'Registrar Bien Faltante (desde Activos Fijos)',
                      TERCERO: 'Registrar Bien de Tercero en Custodia',
                      CONTROL: 'Registrar Bien de Control',
                    }[form.sub_modulo]}
              </h3>
              <p className="text-[11px] text-slate-500">
                {{
                  CONCILIACION: 'Estructura alineada a Activos Fijos (pendiente solo de asociar Orden de Compra)',
                  SOBRANTE: 'Características, especificaciones, ubicación y valor referencial (adaptable a vehículos o activos fijos)',
                  FALTANTE: 'Ingrese el código patrimonial para recuperar los datos registrados en el sistema',
                  TERCERO: 'Registro de custodia de bienes propiedad de terceros',
                  CONTROL: 'Bienes propios menores al umbral de capitalización',
                }[form.sub_modulo]}
              </p>
            </div>
            <button onClick={() => setShowFormModal(false)} className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer border-none bg-transparent">
              <X className="w-5 h-5" />
            </button>
          </div>

          <form onSubmit={handleSaveForm} className="mt-4 space-y-4 max-h-[76vh] overflow-y-auto pr-1 text-xs">
            {formError && (
              <div className="bg-rose-50 border border-rose-200 text-rose-700 p-2.5 rounded-lg font-semibold">{formError}</div>
            )}

            {/* ── FORMULARIO DEDICADO: FALTANTES ── */}
            {form.sub_modulo === 'FALTANTE' ? (
              <>
                {!editingItem && (
                  <div className="p-3.5 bg-rose-50/60 border border-rose-200 rounded-xl space-y-2.5">
                    <div className="text-[10.5px] font-extrabold text-rose-900 uppercase tracking-wider flex items-center gap-1.5">
                      <PackageSearch className="w-4 h-4" />
                      <span>1. Buscar Bien en Activos Fijos</span>
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={faltanteLookupCode}
                        onChange={(e) => setFaltanteLookupCode(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleLookupFaltante(); } }}
                        placeholder="Ingrese Código Patrimonial (ej. 410021003)..."
                        className="flex-1 h-9 px-3 bg-white border border-rose-300 rounded-lg font-mono font-bold"
                      />
                      <button
                        type="button"
                        onClick={handleLookupFaltante}
                        disabled={searchingFaltante}
                        className="h-9 px-4 bg-[#00509d] hover:bg-[#003f7e] text-white font-bold rounded-lg cursor-pointer border-none disabled:opacity-50"
                      >
                        {searchingFaltante ? 'Buscando...' : 'Buscar en Sistema'}
                      </button>
                    </div>
                  </div>
                )}

                {faltanteActivoFound && (
                  <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
                    <div className="text-[10.5px] font-extrabold text-[#00509d] uppercase tracking-wider">
                      Datos Recuperados del Sistema (Solo Lectura)
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
                      <div><span className="text-slate-400 font-semibold block">Código Patrimonial</span><span className="font-mono font-extrabold text-slate-900">{faltanteActivoFound.cod_patrimonial}</span></div>
                      <div className="col-span-2"><span className="text-slate-400 font-semibold block">Denominación</span><span className="font-bold text-slate-900">{faltanteActivoFound.denominacion}</span></div>
                      <div><span className="text-slate-400 font-semibold block">Categoría / Subcat.</span><span className="text-slate-700">{faltanteActivoFound.subcategoria || faltanteActivoFound.categoria || '—'}</span></div>
                      <div><span className="text-slate-400 font-semibold block">Marca / Modelo / Serie</span><span className="text-slate-700">{faltanteActivoFound.marca || 'S/M'} · {faltanteActivoFound.modelo || '—'} · {faltanteActivoFound.numero_serie || 'S/S'}</span></div>
                      <div><span className="text-slate-400 font-semibold block">Valor en Libros</span><span className="font-mono font-bold text-slate-900">S/. {formatMoney(faltanteActivoFound.valor_en_libros)}</span></div>
                      <div><span className="text-slate-400 font-semibold block">Sucursal / Localidad</span><span className="text-slate-700 font-semibold">{faltanteActivoFound.sucursal || '—'} ({faltanteActivoFound.localidad || '—'})</span></div>
                      <div><span className="text-slate-400 font-semibold block">Responsable / Unidad Org.</span><span className="text-slate-700">{faltanteActivoFound.responsable || 'Sin asignar'}{faltanteActivoFound.puesto || faltanteActivoFound.unidad ? ` · ${faltanteActivoFound.puesto || faltanteActivoFound.unidad}` : ''}</span></div>
                      <div><span className="text-slate-400 font-semibold block">C. Contable / C. Costo</span><span className="font-mono text-slate-700">{faltanteActivoFound.cuenta_contable || '—'} / {faltanteActivoFound.centro_costo || '—'}</span></div>
                    </div>
                  </div>
                )}

                <div className="p-3.5 bg-amber-50/50 border border-amber-200 rounded-xl space-y-2.5">
                  <div className="text-[10.5px] font-extrabold text-amber-900 uppercase tracking-wider">
                    2. Sustento del Faltante
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block font-bold text-slate-600 mb-1">Fecha de Detección / Inventario *</label>
                      <input
                        type="date"
                        required
                        value={form.fecha_ingreso}
                        onChange={(e) => setForm(f => ({ ...f, fecha_ingreso: e.target.value }))}
                        className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-slate-600 mb-1">N° Acta / Informe de Faltante</label>
                      <input
                        type="text"
                        value={form.n_acta}
                        onChange={(e) => setForm(f => ({ ...f, n_acta: e.target.value }))}
                        placeholder="Ej. ACTA-INV-2026-001"
                        className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg font-mono"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block font-bold text-slate-600 mb-1">Observaciones / Motivo del Faltante</label>
                    <textarea
                      rows={3}
                      value={form.observaciones}
                      onChange={(e) => setForm(f => ({ ...f, observaciones: e.target.value }))}
                      placeholder="Detalle de la verificación física, descargo pendiente, denuncia o seguimiento..."
                      className="w-full p-2.5 bg-white border border-slate-200 rounded-lg"
                    />
                  </div>
                </div>
              </>
            ) : (
              /* ── FORMULARIOS DEDICADOS: CONCILIACION, SOBRANTE, TERCERO, CONTROL ── */
              <>
                {/* Sección 1: Identificación y Clasificación */}
                <div className="p-3 bg-slate-50/70 border border-slate-200 rounded-xl space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="text-[10.5px] font-extrabold text-[#00509d] uppercase tracking-wider">
                      1. Identificación y Clasificación
                    </div>
                    <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700 cursor-pointer bg-white px-2 py-0.5 rounded-lg border border-slate-200">
                      <input
                        type="checkbox"
                        checked={!!form.es_vehiculo}
                        onChange={(e) => setForm(f => ({ ...f, es_vehiculo: e.target.checked }))}
                      />
                      <Car className="w-3.5 h-3.5 text-[#00509d]" />
                      <span>Es Vehículo</span>
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div>
                      <label className="block font-bold text-slate-600 mb-1">
                        {form.sub_modulo === 'CONTROL' ? 'Código de Control' : form.sub_modulo === 'CONCILIACION' ? 'Código Patrimonial *' : 'Código de Referencia'}
                      </label>
                      <input
                        type="text"
                        value={form.cod_patrimonial}
                        disabled={!!editingItem || form.sub_modulo !== 'CONCILIACION'}
                        onChange={(e) => setForm(f => ({ ...f, cod_patrimonial: e.target.value }))}
                        placeholder={form.sub_modulo === 'CONCILIACION' ? 'Ej. 410026003' : 'Autogenerado'}
                        className={`w-full h-9 px-2.5 border border-slate-200 rounded-lg font-mono font-bold ${
                          !!editingItem || form.sub_modulo !== 'CONCILIACION' ? 'bg-slate-100 text-slate-600' : 'bg-white'
                        }`}
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block font-bold text-slate-600 mb-1">Estado Físico</label>
                      <select
                        value={form.estado_activo}
                        onChange={(e) => setForm(f => ({ ...f, estado_activo: e.target.value }))}
                        className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg font-semibold"
                      >
                        <option value="BUENO">BUENO</option>
                        <option value="REGULAR">REGULAR</option>
                        <option value="MALO">MALO</option>
                        <option value="PARA BAJA">PARA BAJA</option>
                        <option value="BAJA">BAJA</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <SearchableSelect
                      label="Categoría"
                      value={selectedCategory}
                      onChange={(e) => {
                        const catVal = e.target.value;
                        setSelectedCategory(catVal);
                        setForm(f => ({
                          ...f,
                          cod_categoria: '',
                          es_vehiculo: isVehicleCategory(null, catVal) ? true : f.es_vehiculo,
                        }));
                      }}
                      options={categoryOptions}
                      placeholder="Seleccionar categoría..."
                    />
                    <SearchableSelect
                      label="Subcategoría"
                      value={form.cod_categoria ? String(form.cod_categoria) : ''}
                      onChange={(e) => {
                        const sub = subcategorias.find(s => String(s.value) === String(e.target.value));
                        setForm(f => ({
                          ...f,
                          cod_categoria: e.target.value,
                          vida_util_anios: sub?.vida_util_anios ?? f.vida_util_anios,
                          es_vehiculo: isVehicleCategory(sub, selectedCategory) ? true : f.es_vehiculo,
                        }));
                      }}
                      options={subcategoriaOptions}
                      placeholder={selectedCategory ? 'Seleccionar subcategoría...' : 'Seleccione categoría primero...'}
                      disabled={!selectedCategory}
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-slate-600 mb-1">Denominación del Bien *</label>
                    <input
                      type="text"
                      required
                      value={form.denominacion}
                      onChange={(e) => setForm(f => ({ ...f, denominacion: e.target.value.toUpperCase() }))}
                      className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg font-semibold"
                    />
                  </div>
                </div>

                {/* Sección 2: Características y Especificaciones (adaptable a Vehículo) */}
                <div className="p-3 bg-slate-50/70 border border-slate-200 rounded-xl space-y-2.5">
                  <div className="text-[10.5px] font-extrabold text-[#00509d] uppercase tracking-wider">
                    2. Características y Especificaciones
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div>
                      <label className="block font-bold text-slate-600 mb-1">Marca</label>
                      <input value={form.marca} onChange={e => setForm(f => ({ ...f, marca: e.target.value }))} className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg" />
                    </div>
                    <div>
                      <label className="block font-bold text-slate-600 mb-1">Modelo</label>
                      <input value={form.modelo} onChange={e => setForm(f => ({ ...f, modelo: e.target.value }))} className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg" />
                    </div>
                    <div>
                      <label className="block font-bold text-slate-600 mb-1">N° Serie</label>
                      <input value={form.numero_serie} onChange={e => setForm(f => ({ ...f, numero_serie: e.target.value }))} className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg font-mono" />
                    </div>
                    <div>
                      <label className="block font-bold text-slate-600 mb-1">Color</label>
                      <input value={form.color} onChange={e => setForm(f => ({ ...f, color: e.target.value }))} className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg" />
                    </div>
                  </div>

                  {form.es_vehiculo && (
                    <div className="p-2.5 bg-blue-50/60 border border-blue-200 rounded-lg space-y-2">
                      <div className="text-[10px] font-extrabold text-[#00509d] uppercase tracking-wider flex items-center gap-1">
                        <Car className="w-3.5 h-3.5" />
                        <span>Especificaciones Vehiculares</span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                        <div>
                          <label className="block font-bold text-slate-600 mb-1">Placa</label>
                          <input value={form.placa} onChange={e => setForm(f => ({ ...f, placa: e.target.value.toUpperCase() }))} placeholder="Ej. EAG-123" className="w-full h-8 px-2 bg-white border border-slate-200 rounded-lg font-mono font-bold" />
                        </div>
                        <div>
                          <label className="block font-bold text-slate-600 mb-1">N° Motor</label>
                          <input value={form.nro_motor} onChange={e => setForm(f => ({ ...f, nro_motor: e.target.value.toUpperCase() }))} className="w-full h-8 px-2 bg-white border border-slate-200 rounded-lg font-mono" />
                        </div>
                        <div>
                          <label className="block font-bold text-slate-600 mb-1">N° Chasis / VIN</label>
                          <input value={form.nro_chasis} onChange={e => setForm(f => ({ ...f, nro_chasis: e.target.value.toUpperCase() }))} className="w-full h-8 px-2 bg-white border border-slate-200 rounded-lg font-mono" />
                        </div>
                        <div>
                          <label className="block font-bold text-slate-600 mb-1">Año Fabricación</label>
                          <input type="number" min="1980" max="2035" value={form.anio_fabricacion} onChange={e => setForm(f => ({ ...f, anio_fabricacion: e.target.value }))} className="w-full h-8 px-2 bg-white border border-slate-200 rounded-lg font-mono" />
                        </div>
                        <div>
                          <label className="block font-bold text-slate-600 mb-1">Combustible</label>
                          <input value={form.combustible} onChange={e => setForm(f => ({ ...f, combustible: e.target.value.toUpperCase() }))} placeholder="GASOLINA / DIESEL" className="w-full h-8 px-2 bg-white border border-slate-200 rounded-lg" />
                        </div>
                        <div>
                          <label className="block font-bold text-slate-600 mb-1">Tipo Vehículo</label>
                          <input value={form.tipo_vehiculo} onChange={e => setForm(f => ({ ...f, tipo_vehiculo: e.target.value.toUpperCase() }))} placeholder="CAMIONETA / MOTO" className="w-full h-8 px-2 bg-white border border-slate-200 rounded-lg" />
                        </div>
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="block font-bold text-slate-600 mb-1">Especificaciones / Accesorios</label>
                    <input
                      value={form.caracteristicas_accesorios}
                      onChange={e => setForm(f => ({ ...f, caracteristicas_accesorios: e.target.value }))}
                      placeholder="Detalles físicos, dimensiones, accesorios..."
                      className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg"
                    />
                  </div>
                </div>

                {/* Sección 3: Ubicación (Sucursal y Unidad Orgánica) y Responsable */}
                <div className="p-3 bg-slate-50/70 border border-slate-200 rounded-xl space-y-2.5">
                  <div className="text-[10.5px] font-extrabold text-[#00509d] uppercase tracking-wider">
                    3. Ubicación y Responsable
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <SearchableSelect
                      label="Sucursal"
                      value={form.id_sucursal}
                      onChange={(e) => {
                        const suc = sucursales.find(s => Number(s.value) === Number(e.target.value));
                        setForm(f => ({ ...f, id_sucursal: e.target.value, localidad: suc?.localidad || f.localidad, unidad: '', puesto_id: '' }));
                      }}
                      options={sucursales.map(s => ({ value: s.value, label: s.label }))}
                      placeholder="Seleccionar sucursal..."
                    />
                    <SearchableSelect
                      label="Unidad Orgánica"
                      value={form.unidad || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        const matches = puestosDisponibles.filter(
                          p => (p.departamento || '').trim().toUpperCase() === val.trim().toUpperCase()
                        );
                        setForm(f => ({
                          ...f,
                          unidad: val,
                          puesto_id: matches.length === 1 ? String(matches[0].value) : ''
                        }));
                      }}
                      options={unidadOrganicaOptions}
                      placeholder={form.id_sucursal ? 'Seleccionar unidad orgánica...' : 'Elige sucursal primero'}
                    />
                    <SearchableSelect
                      label="Puesto"
                      value={form.puesto_id ? String(form.puesto_id) : ''}
                      onChange={(e) => {
                        const pObj = puestoSelectOptions.find(p => String(p.value) === String(e.target.value));
                        setForm(f => ({
                          ...f,
                          puesto_id: e.target.value,
                          unidad: pObj?.departamento || f.unidad,
                        }));
                      }}
                      options={puestoSelectOptions}
                      placeholder={form.unidad ? 'Seleccionar puesto...' : 'Seleccionar unidad primero...'}
                    />
                  </div>

                  {form.sub_modulo === 'TERCERO' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block font-bold text-slate-600 mb-1">Propietario / Entidad Tercera *</label>
                        <input
                          required
                          value={form.propietario_manual}
                          onChange={e => setForm(f => ({ ...f, propietario_manual: e.target.value.toUpperCase() }))}
                          placeholder="Nombre de la empresa o persona propietaria"
                          className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg font-semibold"
                        />
                      </div>
                      <SearchableSelect
                        label="Responsable Interno en Custodia"
                        value={form.cod_personal}
                        onChange={(e) => setForm(f => ({ ...f, cod_personal: e.target.value }))}
                        options={personal.map(p => ({ value: p.value, label: p.label }))}
                        placeholder="Seleccionar..."
                      />
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <SearchableSelect
                        label="Responsable"
                        value={form.cod_personal}
                        onChange={(e) => setForm(f => ({ ...f, cod_personal: e.target.value }))}
                        options={personal.map(p => ({ value: p.value, label: p.label }))}
                        placeholder="Seleccionar..."
                      />
                      <label className="block">
                        <span className="block font-bold text-slate-600 mb-1">Fecha de Asignación</span>
                        <input
                          type="date"
                          value={form.fecha_asignacion}
                          onChange={e => setForm(f => ({ ...f, fecha_asignacion: e.target.value }))}
                          className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg"
                        />
                      </label>
                      {form.sub_modulo === 'SOBRANTE' && (
                        <label className="block">
                          <span className="block font-bold text-slate-600 mb-1">Fecha de Hallazgo / Inventario</span>
                          <input
                            type="date"
                            value={form.fecha_ingreso}
                            onChange={e => setForm(f => ({ ...f, fecha_ingreso: e.target.value }))}
                            className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg"
                          />
                        </label>
                      )}
                    </div>
                  )}
                </div>

                {/* Sección 4: Específica por sub-pestaña */}
                {form.sub_modulo === 'CONCILIACION' && (
                  <div className="p-3 bg-blue-50/40 border border-blue-200/70 rounded-xl space-y-2.5">
                    <div className="text-[10.5px] font-extrabold text-blue-900 uppercase tracking-wider">
                      4. Información Contable y NIC 16
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <SearchableSelect
                        label="Cuenta Contable"
                        value={form.cuenta_contable}
                        onChange={(e) => setForm(f => ({ ...f, cuenta_contable: e.target.value }))}
                        options={cuentaCodeOptions}
                        placeholder="Código cuenta..."
                      />
                      <SearchableSelect
                        label="Centro de Costo"
                        value={form.centro_costo}
                        onChange={(e) => setForm(f => ({ ...f, centro_costo: e.target.value }))}
                        options={centroCostoCodeOptions}
                        placeholder="Código centro costo..."
                      />
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      <div>
                        <label className="block font-bold text-slate-600 mb-1">Fecha Ingreso / Alta</label>
                        <input type="date" value={form.fecha_alta_factura} onChange={e => setForm(f => ({ ...f, fecha_alta_factura: e.target.value }))} className="w-full h-9 px-2 bg-white border border-slate-200 rounded-lg" />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-600 mb-1">Valor en Libros (S/.)</label>
                        <input type="number" step="0.01" min="0" value={form.valor_en_libros} onChange={e => setForm(f => ({ ...f, valor_en_libros: e.target.value }))} className="w-full h-9 px-2 bg-white border border-slate-200 rounded-lg font-mono" />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-600 mb-1">Valor Residual (NIC 16)</label>
                        <input type="number" step="0.01" min="0" value={form.valor_residual} onChange={e => setForm(f => ({ ...f, valor_residual: e.target.value }))} className="w-full h-9 px-2 bg-white border border-slate-200 rounded-lg font-mono" />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-600 mb-1">Vida Útil (Años)</label>
                        <input type="number" min="0" max="100" value={form.vida_util_anios} onChange={e => setForm(f => ({ ...f, vida_util_anios: e.target.value }))} className="w-full h-9 px-2 bg-white border border-slate-200 rounded-lg font-mono" />
                      </div>
                    </div>
                    <div>
                      <label className="block font-bold text-slate-600 mb-1">Observaciones</label>
                      <input value={form.observaciones} onChange={e => setForm(f => ({ ...f, observaciones: e.target.value }))} className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg" />
                    </div>
                  </div>
                )}

                {form.sub_modulo === 'SOBRANTE' && (
                  <div className="p-3 bg-amber-50/40 border border-amber-200/80 rounded-xl space-y-2.5">
                    <div className="text-[10.5px] font-extrabold text-amber-900 uppercase tracking-wider">
                      4. Valoración Referencial y Observaciones
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div>
                        <label className="block font-bold text-slate-600 mb-1">Valor Referencial (S/.)</label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={form.valor_en_libros}
                          onChange={e => setForm(f => ({ ...f, valor_en_libros: e.target.value }))}
                          placeholder="0.00"
                          className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg font-mono font-bold"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block font-bold text-slate-600 mb-1">Observaciones</label>
                        <input
                          value={form.observaciones}
                          onChange={e => setForm(f => ({ ...f, observaciones: e.target.value }))}
                          placeholder="Referencia del hallazgo, condición, fuente estimada..."
                          className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {form.sub_modulo === 'TERCERO' && (
                  <div className="p-3 bg-indigo-50/40 border border-indigo-200/80 rounded-xl space-y-2.5">
                    <div className="text-[10.5px] font-extrabold text-indigo-900 uppercase tracking-wider">
                      4. Control de Permanencia en Custodia
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block font-bold text-slate-600 mb-1">Fecha de Ingreso</label>
                        <input type="date" value={form.fecha_ingreso} onChange={e => setForm(f => ({ ...f, fecha_ingreso: e.target.value }))} className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg" />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-600 mb-1">Fecha de Salida / Devolución</label>
                        <input type="date" value={form.fecha_salida} onChange={e => setForm(f => ({ ...f, fecha_salida: e.target.value }))} className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg" />
                      </div>
                    </div>
                    <div>
                      <label className="block font-bold text-slate-600 mb-1">Observaciones / Documento de Ingreso</label>
                      <input value={form.observaciones} onChange={e => setForm(f => ({ ...f, observaciones: e.target.value }))} className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg" />
                    </div>
                  </div>
                )}

                {form.sub_modulo === 'CONTROL' && (
                  <div className="p-3 bg-slate-100/70 border border-slate-200 rounded-xl space-y-2.5">
                    <div className="text-[10.5px] font-extrabold text-slate-700 uppercase tracking-wider">
                      4. Valor Referencial y Control
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div>
                        <label className="block font-bold text-slate-600 mb-1">Fecha Ingreso</label>
                        <input type="date" value={form.fecha_ingreso} onChange={e => setForm(f => ({ ...f, fecha_ingreso: e.target.value }))} className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg" />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-600 mb-1">Valor Referencial (S/.)</label>
                        <input type="number" step="0.01" min="0" value={form.valor_en_libros} onChange={e => setForm(f => ({ ...f, valor_en_libros: e.target.value }))} className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg font-mono" />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-600 mb-1">Observaciones</label>
                        <input value={form.observaciones} onChange={e => setForm(f => ({ ...f, observaciones: e.target.value }))} className="w-full h-9 px-2.5 bg-white border border-slate-200 rounded-lg" />
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button type="button" onClick={() => setShowFormModal(false)} className="px-4 py-2 bg-slate-100 rounded-lg font-bold text-slate-600 cursor-pointer border-none">Cancelar</button>
              <button
                type="submit"
                disabled={savingForm || (form.sub_modulo === 'FALTANTE' && !editingItem && (!faltanteActivoFound || faltanteActivoFound.ya_en_faltantes))}
                className="px-5 py-2 bg-[#00509d] text-white rounded-lg font-bold cursor-pointer border-none disabled:opacity-50"
              >
                {savingForm ? 'Guardando...' : 'Guardar Registro'}
              </button>
            </div>
          </form>
        </div>
      </Modal>

      {/* MODAL ASOCIAR O/C (CONCILIACIÓN) / INCORPORAR SOBRANTE (SOLO INCORPORACIÓN) */}
      <Modal open={!!incorporarItem} onClose={() => setIncorporarItem(null)} maxWidth="640px">
        <div className="p-5">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <div>
              <h3 className="text-base font-extrabold text-emerald-900 flex items-center gap-2">
                {isConciliacionModal ? <FileCheck2 className="w-5 h-5 text-emerald-600" /> : <ArrowRightCircle className="w-5 h-5 text-emerald-600" />}
                <span>
                  {isConciliacionModal
                    ? 'Asociar Orden de Compra e Incorporar a Activos Fijos'
                    : 'Incorporar Sobrante a Activos Fijos'}
                </span>
              </h3>
              <p className="text-[11px] text-slate-500 mt-0.5">
                <strong className="font-mono text-slate-800">{incorporarItem?.cod_patrimonial}</strong> — {incorporarItem?.denominacion}
                {incorporarItem?.sucursal ? ` · ${incorporarItem.sucursal}` : ''}
              </p>
            </div>
            <button onClick={() => setIncorporarItem(null)} className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer border-none bg-transparent">
              <X className="w-5 h-5" />
            </button>
          </div>

          <form onSubmit={handleConfirmIncorporar} className="mt-4 space-y-3.5 max-h-[75vh] overflow-y-auto pr-1 text-xs">
            {incError && (
              <div className="bg-rose-50 border border-rose-200 text-rose-700 p-2.5 rounded-lg font-semibold">{incError}</div>
            )}

            {/* Bloque principal: O/C para Conciliación | SOLO INCORPORACIÓN para Sobrantes */}
            <div className="p-3.5 bg-emerald-50/60 border border-emerald-200 rounded-xl space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] font-extrabold text-emerald-900 uppercase tracking-wider">
                  {isConciliacionModal ? 'Asociación de Orden de Compra (O/C)' : 'Incorporación a Activos Fijos (Tipo: INCORPORACIÓN)'}
                </span>
                {isConciliacionModal && (
                  <div className="flex bg-white p-0.5 rounded-lg border border-emerald-200">
                    <button
                      type="button"
                      onClick={() => { setOcMode('EXISTENTE'); setIncForm(f => ({ ...f, n_doc: '' })); }}
                      className={`px-2 py-0.5 text-[10px] font-bold rounded cursor-pointer border-none ${ocMode === 'EXISTENTE' ? 'bg-emerald-600 text-white' : 'bg-transparent text-slate-600'}`}
                    >
                      O/C Existente
                    </button>
                    <button
                      type="button"
                      onClick={() => { setOcMode('NUEVA'); setIncForm(f => ({ ...f, n_doc: '' })); }}
                      className={`px-2 py-0.5 text-[10px] font-bold rounded cursor-pointer border-none ${ocMode === 'NUEVA' ? 'bg-emerald-600 text-white' : 'bg-transparent text-slate-600'}`}
                    >
                      Nueva O/C
                    </button>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    {isConciliacionModal ? 'Código Patrimonial *' : 'Código Patrimonial a Asignar *'}
                  </label>
                  <input
                    type="text"
                    required
                    readOnly={isConciliacionModal}
                    value={incForm.cod_patrimonial_final || ''}
                    onChange={e => setIncForm(f => ({ ...f, cod_patrimonial_final: e.target.value }))}
                    placeholder="Ej. 410026003"
                    className={`w-full h-9 px-2.5 border border-slate-300 rounded-lg font-mono font-bold ${isConciliacionModal ? 'bg-slate-100 text-slate-700' : 'bg-white'}`}
                  />
                </div>

                {isConciliacionModal && ocMode === 'EXISTENTE' ? (
                  <SearchableSelect
                    label="Seleccionar Orden de Compra *"
                    value={incForm.n_doc || ''}
                    onChange={e => {
                      const oc = compras.find(c => c.n_doc === e.target.value);
                      setIncForm(f => ({
                        ...f,
                        documento_tipo: 'COMPRA',
                        n_doc: e.target.value,
                        fecha_alta_factura: oc?.fecha_oc ? String(oc.fecha_oc).split('T')[0] : f.fecha_alta_factura,
                      }));
                    }}
                    options={compras.map(c => {
                      const cleanNum = String(c.n_doc || '').replace(/^OC[-\s]*/i, '').trim();
                      return { value: c.n_doc, label: `OC ${cleanNum}` };
                    })}
                    placeholder="Buscar O/C (ej. OC 2610030)..."
                  />
                ) : (
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      {isConciliacionModal ? 'N° de Orden de Compra *' : 'N° Documento / Resolución de Incorporación *'}
                    </label>
                    <input
                      type="text"
                      required
                      value={incForm.n_doc || ''}
                      onChange={e => setIncForm(f => ({ ...f, n_doc: e.target.value }))}
                      placeholder={isConciliacionModal ? 'Ej. 001245' : 'Ej. INC-001-2026'}
                      className="w-full h-9 px-2.5 bg-white border border-emerald-300 rounded-lg font-mono font-bold"
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Datos Contables (solo códigos) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <SearchableSelect
                label="Cuenta Contable *"
                value={incForm.cuenta_contable || ''}
                onChange={e => setIncForm(f => ({ ...f, cuenta_contable: e.target.value }))}
                options={cuentaCodeOptions}
                placeholder="Código cuenta..."
              />
              <SearchableSelect
                label="Centro de Costo"
                value={incForm.centro_costo || ''}
                onChange={e => setIncForm(f => ({ ...f, centro_costo: e.target.value }))}
                options={centroCostoCodeOptions}
                placeholder="Código centro costo..."
              />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 bg-blue-50/50 p-3 rounded-xl border border-blue-100">
              <div>
                <label className="block font-bold text-blue-900 mb-1">
                  {isConciliacionModal ? 'Valor Libros (S/.) *' : 'Valor Incorporación *'}
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={incForm.valor_en_libros ?? ''}
                  onChange={e => setIncForm(f => ({ ...f, valor_en_libros: e.target.value }))}
                  className="w-full h-9 px-2 bg-white border border-blue-200 rounded-lg font-mono font-bold"
                />
              </div>
              <div>
                <label className="block font-bold text-blue-900 mb-1">Valor Residual (NIC 16)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={incForm.valor_residual ?? 1}
                  onChange={e => setIncForm(f => ({ ...f, valor_residual: e.target.value }))}
                  className="w-full h-9 px-2 bg-white border border-blue-200 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block font-bold text-blue-900 mb-1">Vida Útil (Años) *</label>
                <input
                  type="number"
                  min="0"
                  max="100"
                  required
                  value={incForm.vida_util_anios ?? 5}
                  onChange={e => setIncForm(f => ({ ...f, vida_util_anios: e.target.value }))}
                  className="w-full h-9 px-2 bg-white border border-blue-200 rounded-lg font-mono font-bold"
                />
              </div>
              <div>
                <label className="block font-bold text-blue-900 mb-1">
                  {isConciliacionModal ? 'Fecha Alta / O/C *' : 'Fecha Incorporación *'}
                </label>
                <input
                  type="date"
                  required
                  value={incForm.fecha_alta_factura || ''}
                  onChange={e => setIncForm(f => ({ ...f, fecha_alta_factura: e.target.value, fecha_registro_contable: e.target.value }))}
                  className="w-full h-9 px-2 bg-white border border-blue-200 rounded-lg"
                />
              </div>
            </div>

            {!isConciliacionModal && (
              <div className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2">
                <label className="flex items-center gap-2 font-bold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={!!incForm.es_tasacion_niif}
                    onChange={e => setIncForm(f => ({ ...f, es_tasacion_niif: e.target.checked }))}
                  />
                  <span>Registrar Tasación a Valor Razonable (NIC 16 / NIIF 13)</span>
                </label>
                {incForm.es_tasacion_niif && (
                  <div className="grid grid-cols-2 gap-2.5 pt-1">
                    <input
                      placeholder="Perito / Comisión Tasadora"
                      value={incForm.perito_tasador || ''}
                      onChange={e => setIncForm(f => ({ ...f, perito_tasador: e.target.value }))}
                      className="h-9 px-2.5 bg-white border border-slate-200 rounded-lg"
                    />
                    <input
                      placeholder="N° Informe Técnico de Tasación"
                      value={incForm.nro_informe_tasacion || ''}
                      onChange={e => setIncForm(f => ({ ...f, nro_informe_tasacion: e.target.value }))}
                      className="h-9 px-2.5 bg-white border border-slate-200 rounded-lg"
                    />
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <button type="button" onClick={() => setIncorporarItem(null)} className="px-4 py-2 bg-slate-100 rounded-lg font-bold text-slate-600 cursor-pointer border-none">Cancelar</button>
              <button type="submit" disabled={savingInc} className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-extrabold cursor-pointer border-none disabled:opacity-60">
                {savingInc ? 'Incorporando...' : isConciliacionModal ? 'Asociar O/C e Incorporar' : 'Confirmar Incorporación'}
              </button>
            </div>
          </form>
        </div>
      </Modal>

      {/* MODAL LOTES DE IMPORTACIÓN Y REVERSIÓN */}
      <Modal open={showLotesModal} onClose={() => setShowLotesModal(false)} maxWidth="660px">
        <div className="p-5 space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <div>
              <h3 className="text-base font-extrabold text-slate-900">Cargas por Lote y Reversión Controlada</h3>
              <p className="text-[11px] text-slate-500">Carga el Excel homologado y consulta las cargas de Regularización.</p>
            </div>
            <button onClick={() => setShowLotesModal(false)} className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer border-none bg-transparent">
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="p-3.5 bg-blue-50/60 border border-blue-200 rounded-xl space-y-2.5 text-xs">
            <div className="font-bold text-blue-950">Importar Excel Homologado (`CONSOLIDADO_INVENTARIO_FISICO_HOMOLOGADO.xlsx` o por localidad)</div>
            <input
              type="file"
              accept=".xlsx"
              onChange={e => setUploadFile(e.target.files?.[0] || null)}
              className="block w-full text-xs bg-white border border-blue-200 rounded-lg p-1.5"
            />
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 cursor-pointer">
                <input type="checkbox" checked={soloSinErrores} onChange={e => setSoloSinErrores(e.target.checked)} />
                <span>Omitir filas con duplicados / código incompleto / agrupados</span>
              </label>
              <button
                type="button"
                disabled={!uploadFile || importing}
                onClick={handleImportExcel}
                className="px-4 py-2 bg-[#00509d] hover:bg-[#003f7e] text-white rounded-lg font-bold text-xs cursor-pointer border-none disabled:opacity-50"
              >
                {importing ? 'Importando...' : 'Ejecutar Carga en Lote'}
              </button>
            </div>
            {loteMsg && <div role="status" className="text-xs font-bold pt-1 text-slate-800">{loteMsg}</div>}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              disabled={archivando}
              onClick={() => setMostrarArchivados(value => !value)}
              className="text-xs font-bold text-sky-800 hover:underline disabled:opacity-50"
            >
              {mostrarArchivados ? 'Ver historial' : `Ver archivados (${lotesArchivados.length})`}
            </button>
            {!mostrarArchivados && (
              <button
                type="button"
                disabled={!lotesArchivables || archivando || importing}
                onClick={handleArchivarHistorial}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                {archivando ? 'Archivando…' : 'Archivar historial'}
              </button>
            )}
          </div>

          <div className="max-h-64 overflow-y-auto border border-slate-200 rounded-xl">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-slate-100 text-slate-600 font-bold uppercase text-[10px]">
                <tr>
                  <th className="p-2">Código Lote</th>
                  <th className="p-2">Archivo / Origen</th>
                  <th className="p-2 text-center">Filas</th>
                  <th className="p-2 text-center">Estado</th>
                  <th className="p-2 text-center">Reversión</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(mostrarArchivados ? lotesArchivados : lotesVisibles).length === 0 && (
                  <tr>
                    <td colSpan={5} className="p-4 text-center text-slate-500">
                      {mostrarArchivados ? 'No hay cargas de Excel archivadas.' : 'No hay cargas de Excel visibles.'}
                    </td>
                  </tr>
                )}
                {(mostrarArchivados ? lotesArchivados : lotesVisibles).map(l => (
                  <tr key={l.id_lote}>
                    <td className="p-2 font-mono font-bold text-slate-800">{l.codigo_lote}</td>
                    <td className="p-2 text-slate-600 truncate max-w-[200px]" title={l.archivo_origen}>{l.archivo_origen}</td>
                    <td className="p-2 text-center font-mono font-bold">{l.total_filas}</td>
                    <td className="p-2 text-center">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        l.estado_lote === 'ACTIVO' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'
                      }`}>
                        {l.estado_lote}
                      </span>
                    </td>
                    <td className="p-2 text-center">
                      {l.estado_lote === 'ACTIVO' ? (
                        <button
                          type="button"
                          onClick={() => handleRevertirLote(l)}
                          className="px-2 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Revertir</span>
                        </button>
                      ) : (
                        <span className="text-[10px] text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </Modal>
    </div>
  );
}
