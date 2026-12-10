import React, { useState, useEffect, useMemo, useRef, useDeferredValue } from 'react';
import { 
  ClipboardCheck, Plus, Search, Trash2, Edit3, X, AlertCircle, CheckCircle2, ChevronDown,
  FileSpreadsheet, FileText, Tag, Package, Download, Hammer, Users, HelpCircle, Calendar, RotateCcw, Layers,
  Upload, SlidersHorizontal, Check
} from 'lucide-react';
import SearchableSelect from './SearchableSelect';
import Modal from './Modal';
import ExcelHeaderFilter from './ExcelHeaderFilter';
import ModuleHeader, { HEADER_BTN } from './ModuleHeader';
import BatchReassignBar from './BatchReassignBar';
import ImportarCambiosCampoModal from './ImportarCambiosCampoModal';
import { CaracteristicasFila, EspecificacionesFila } from './CamposFisicosFila';
import { cambiosEdicionFila, valoresEdicionFila } from '../utils/edicionFila';
import { esObraEnCurso, responsableVisible, custodioObra, responsableInventario } from '../utils/responsabilidad';
import { generateStandardPDF } from '../utils/pdfExportHelper';
import { 
  fetchInventarioFisico, fetchVerificacionesCampo, saveInventarioFisico, deleteInventarioFisico, fetchGenerarCodigoSobrante,
  fetchActivos, fetchBienesTerceros, fetchRegularizacion, fetchSubcategorias, fetchSucursales, fetchLocalidades, sortLocalidades,
  fetchAllPuestos, fetchPersonal, edicionLoteActivos, edicionLoteRegularizacion, saveRegularizacion,
  editarCaracteristicasInventarioAnterior,
  compareActasDesc, compareCodigoDesc, matchesMultiWordSearch, normSearch, formatUnidadPuesto
} from '../utils/api';

const MESES = [
  { value: '1', label: 'Enero' },
  { value: '2', label: 'Febrero' },
  { value: '3', label: 'Marzo' },
  { value: '4', label: 'Abril' },
  { value: '5', label: 'Mayo' },
  { value: '6', label: 'Junio' },
  { value: '7', label: 'Julio' },
  { value: '8', label: 'Agosto' },
  { value: '9', label: 'Septiembre' },
  { value: '10', label: 'Octubre' },
  { value: '11', label: 'Noviembre' },
  { value: '12', label: 'Diciembre' },
];

const parseDateParts = (dateVal) => {
  if (!dateVal || dateVal === '—') return { year: null, month: null };
  const dateStr = String(dateVal).trim();
  if (!dateStr || dateStr === 'null' || dateStr === 'undefined') return { year: null, month: null };
  const clean = dateStr.includes('T') ? dateStr.split('T')[0] : dateStr;
  if (clean.includes('-')) {
    const parts = clean.split('-');
    if (parts.length >= 2) {
      if (parts[0].length === 4) return { year: parts[0], month: parseInt(parts[1], 10).toString() };
      if (parts[2]?.length === 4) return { year: parts[2], month: parseInt(parts[1], 10).toString() };
    }
  } else if (clean.includes('/')) {
    const parts = clean.split('/');
    if (parts.length >= 3) {
      if (parts[2].length === 4) return { year: parts[2], month: parseInt(parts[1], 10).toString() };
      if (parts[0].length === 4) return { year: parts[0], month: parseInt(parts[1], 10).toString() };
    }
  }
  return { year: null, month: null };
};

const getItemDateStr = (item) => {
  if (!item) return '';
  return item.fecha_registro_contable || item.fecha_alta_factura || item.fecha_alta || item.fecha_ingreso || item.created_at || '';
};

const getFechaIngresoInventario = (item) => {
  if (item._sourceTable === 'REGULARIZACION' && item.id_regularizacion != null) return item.fecha_ingreso || '';
  return item.fecha_alta_factura || item.fecha_registro_contable || item.fecha_ingreso || '';
};

const getItemSpecifications = (item) => item.caracteristicas_accesorios ?? item.especificaciones ?? item.especificacion ?? '';

const INITIAL_FORM_STATE = {
  cod_patrimonial: '',
  tipo: 'FALTANTE', // FALTANTE | SOBRANTE
  cod_categoria: '',
  denominacion: '',
  marca: '',
  modelo: '',
  numero_serie: '',
  color: '',
  caracteristicas_accesorios: '',
  observaciones: '',
  id_sucursal: '',
  localidad: ''
};

export default function InventarioFisicoPanel({ activos: propActivos, onDataChanged }) {
  const [inventarioFisicoRaw, setInventarioFisicoRaw] = useState([]);
  const [verificacionesCampo, setVerificacionesCampo] = useState({});
  const [bienesTercerosList, setBienesTercerosList] = useState([]);
  const [regularizacionList, setRegularizacionList] = useState([]);
  const [activosList, setActivosList] = useState([]);
  const [allPuestosCat, setAllPuestosCat] = useState([]);
  const [personalCat, setPersonalCat] = useState([]);
  const [showImportModal, setShowImportModal] = useState(false);
  const [selectedUids, setSelectedUids] = useState(new Set());
  const [batchApplying, setBatchApplying] = useState(false);
  const [inlineEdit, setInlineEdit] = useState(null);
  const [inlineSaving, setInlineSaving] = useState(false);
  
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(false);

  // Auxiliares para el formulario y filtros
  const [subcategorias, setSubcategorias] = useState([]);
  const [selectedCategory, setSelectedCategory] = useState('');
  const [filtroSucursal, setFiltroSucursal] = useState('');
  const [filtroLocalidad, setFiltroLocalidad] = useState('');
  const [filtroEstado, setFiltroEstado] = useState('');
  const [filtroAnio, setFiltroAnio] = useState('');
  const [filtroMeses, setFiltroMeses] = useState([]);
  const [isMonthOpen, setIsMonthOpen] = useState(false);
  const monthDropdownRef = useRef(null);
  const [sucursales, setSucursales] = useState([]);
  const [localidades, setLocalidades] = useState([]);

  // Cerrar dropdown de meses al hacer clic fuera
  useEffect(() => {
    function handleClickOutside(event) {
      if (monthDropdownRef.current && !monthDropdownRef.current.contains(event.target)) {
        setIsMonthOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Pestañas / Filtro rápido por tipo o estado
  // ALL | ACTIVOS | OBRAS | TERCEROS | SOBRANTE | FALTANTE
  const [currentTab, setCurrentTab] = useState('ALL'); 
  const [searchTerm, setSearchTerm] = useState('');
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(100);

  const [colFilters, setColFilters] = useState({});
  const [sortConfig, setSortConfig] = useState({ key: null, direction: null });

  // Control del modal de registro de conciliación
  const [showModal, setShowModal] = useState(false);
  const [form, setForm] = useState(INITIAL_FORM_STATE);
  const [isEditMode, setIsEditMode] = useState(false);
  const [editingRegularizacionId, setEditingRegularizacionId] = useState(null);
  const [modalLoading, setModalLoading] = useState(false);
  const [modalError, setModalError] = useState(null);

  // Cargar todos los datos
  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [invData, tercerosData, regData, subcatData, sucursalData, localidadData, puestosData, personalData, campoData] = await Promise.all([
        fetchInventarioFisico().catch(() => []),
        fetchBienesTerceros().catch(() => []),
        fetchRegularizacion('ALL', false).catch(() => []),
        fetchSubcategorias().catch(() => []),
        fetchSucursales().catch(() => []),
        fetchLocalidades().catch(() => []),
        fetchAllPuestos().catch(() => []),
        fetchPersonal().catch(() => []),
        fetchVerificacionesCampo()
      ]);
      setInventarioFisicoRaw(invData || []);
      setVerificacionesCampo(campoData || {});
      setBienesTercerosList(tercerosData || []);
      setRegularizacionList(regData || []);
      setSubcategorias(subcatData || []);
      setSucursales(sucursalData || []);
      setLocalidades(localidadData || []);
      setAllPuestosCat(puestosData || []);
      setPersonalCat(personalData || []);

      if (!propActivos || propActivos.length === 0) {
        const actData = await fetchActivos().catch(() => []);
        setActivosList(actData || []);
      }
    } catch (err) {
      setError(err.message || 'Error al cargar los datos del inventario unificado.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  // Construcción del Inventario General Unificado (Activos Fijos + Regularización: Conciliación, Sobrantes, Faltantes, Terceros, Control)
  const rawUnifiedItems = useMemo(() => {
    const faltantesMap = new Map();
    const sobrantesLegacy = [];

    // Faltantes desde Regularización (fuente principal) + legacy inventario físico
    (regularizacionList || []).forEach(reg => {
      if (String(reg.sub_modulo || '').toUpperCase() === 'FALTANTE') {
        faltantesMap.set(String(reg.cod_patrimonial || '').trim(), reg);
      }
    });
    (inventarioFisicoRaw || []).forEach(inv => {
      const tipoUpper = String(inv.tipo || '').toUpperCase().trim();
      const cod = String(inv.cod_patrimonial || '').trim();
      if (tipoUpper === 'FALTANTE' && !faltantesMap.has(cod)) {
        faltantesMap.set(cod, inv);
      } else if (tipoUpper === 'SOBRANTE') {
        sobrantesLegacy.push(inv);
      }
    });

    const list = [];
    const seenCodes = new Set();
    const sourceActivos = (propActivos && propActivos.length > 0) ? propActivos : activosList;

    // 1. Activos Fijos, Obras en Curso e Incorporaciones
    (sourceActivos || []).forEach(act => {
      const cod = String(act.cod_patrimonial || '').trim();
      if (cod) seenCodes.add(cod);
      const isFaltante = faltantesMap.has(cod);
      const faltanteInfo = isFaltante ? faltantesMap.get(cod) : null;

      let tipo_origen = 'ACTIVO FIJO';
      const cta = String(act.cuenta_contable || '').trim();
      const docTipo = (act.documento_tipo || '').toUpperCase().trim();
      if (cod.startsWith('339') || cta.startsWith('339') || docTipo === 'OBRA') {
        tipo_origen = 'OBRA EN CURSO';
      } else if (docTipo === 'INCORPORACION' || act.fuente_origen) {
        tipo_origen = 'INCORPORACIÓN';
      }

      const estadoFinal = isFaltante ? 'FALTANTE' : (act.estado_activo || 'BUENO');

      list.push({
        ...act,
        _uid: `ACT:${cod}`,
        _sourceTable: 'ACTIVO',
        tipo_origen,
        estado_activo: estadoFinal,
        is_inventario_unified: true,
        observaciones_inventario: faltanteInfo ? (faltanteInfo.observaciones || 'Reportado como Faltante en inventario') : (act.observaciones || '')
      });
    });

    // 2. Registros del módulo Regularización (CONCILIACION, SOBRANTE, TERCERO, CONTROL)
    (regularizacionList || []).forEach(reg => {
      const sub = String(reg.sub_modulo || '').toUpperCase().trim();
      const cod = String(reg.cod_patrimonial || '').trim();
      if (sub === 'FALTANTE') return; // Faltantes se manejan en paso 1 / paso 4
      if (cod && seenCodes.has(cod)) return;
      if (cod) seenCodes.add(cod);

      const unidadOrg = reg.puesto || reg.unidad || '';

      if (sub === 'CONCILIACION') {
        list.push({
          ...reg,
          _uid: `REG:${reg.id_regularizacion}`,
          _sourceTable: 'REGULARIZACION',
          cod_patrimonial: cod || '—',
          denominacion: reg.denominacion || 'BIEN EN CONCILIACIÓN',
          tipo_origen: 'CONCILIACIÓN',
          estado_activo: reg.estado_activo || 'REGULAR',
          documento_tipo: 'CONCILIACION',
          n_doc: 'CONCILIACIÓN',
          cuenta_contable: reg.cuenta_contable || '—',
          centro_costo: reg.centro_costo || '—',
          fecha_alta: reg.fecha_alta_factura || '',
          sucursal: reg.sucursal || '—',
          localidad: reg.localidad || '—',
          fuente: 'CONCILIACIÓN',
          categoria: reg.categoria || 'CONCILIACIÓN',
          subcategoria: reg.subcategoria || reg.categoria || 'Pendiente O/C',
          especificaciones: getItemSpecifications(reg),
          valor_en_libros: Number(reg.valor_en_libros) || 0,
          valor_neto: Number(reg.valor_en_libros) || 0,
          depreciacion_acumulada: 0,
          responsable: reg.responsable || 'Sin Asignar',
          unidad: reg.unidad || '',
          puesto: reg.puesto || '',
          observaciones: reg.observaciones || reg.observaciones_calidad || '',
          is_conciliacion_origin: true,
        });
      } else if (sub === 'SOBRANTE') {
        list.push({
          ...reg,
          _uid: `REG:${reg.id_regularizacion}`,
          _sourceTable: 'REGULARIZACION',
          cod_patrimonial: cod || '—',
          denominacion: reg.denominacion || 'BIEN SOBRANTE',
          tipo_origen: 'SOBRANTE',
          estado_activo: reg.estado_activo || 'REGULAR',
          documento_tipo: 'SOBRANTE',
          n_doc: cod || 'SOBRANTE',
          cuenta_contable: '—',
          centro_costo: '—',
          fecha_alta: reg.fecha_alta_factura || '',
          sucursal: reg.sucursal || '—',
          localidad: reg.localidad || '—',
          fuente: 'SOBRANTE',
          categoria: reg.categoria || 'SOBRANTES',
          subcategoria: reg.subcategoria || reg.categoria || 'Sobrante de Inventario',
          especificaciones: getItemSpecifications(reg),
          valor_en_libros: Number(reg.valor_en_libros) || 0,
          valor_neto: Number(reg.valor_en_libros) || 0,
          depreciacion_acumulada: 0,
          responsable: reg.responsable || 'Sin Asignar',
          unidad: reg.unidad || '',
          puesto: reg.puesto || '',
          observaciones: reg.observaciones || '',
          is_sobrante_origin: true,
          raw_sobrante: reg,
        });
      } else if (sub === 'TERCERO' || sub === 'CONTROL') {
        const isTer = sub === 'TERCERO';
        list.push({
          ...reg,
          _uid: `REG:${reg.id_regularizacion}`,
          _sourceTable: 'REGULARIZACION',
          cod_patrimonial: cod || '—',
          denominacion: reg.denominacion || (isTer ? 'BIEN DE TERCEROS' : 'BIEN DE CONTROL'),
          tipo_origen: isTer ? 'BIEN DE TERCEROS' : 'BIEN DE CONTROL',
          estado_activo: reg.estado_activo || 'BUENO',
          documento_tipo: isTer ? 'TERCEROS' : 'CONTROL',
          n_doc: cod || '—',
          cuenta_contable: '—',
          centro_costo: '—',
          fecha_alta: reg.fecha_alta_factura || '',
          sucursal: reg.sucursal || 'SEDE CENTRAL',
          localidad: reg.localidad || 'LA MERCED',
          fuente: isTer ? 'Bienes de Terceros' : 'Bien de Control',
          categoria: reg.categoria || (isTer ? 'BIENES DE TERCEROS' : 'CONTROL'),
          subcategoria: reg.subcategoria || (isTer ? 'Custodia / Terceros' : 'Control Interno'),
          especificaciones: getItemSpecifications(reg),
          valor_en_libros: Number(reg.valor_en_libros) || 0,
          valor_neto: Number(reg.valor_en_libros) || 0,
          depreciacion_acumulada: 0,
          responsable: isTer ? (reg.propietario_manual || reg.responsable || 'Tercero') : (reg.responsable || 'Sin Asignar'),
          unidad: reg.unidad || '',
          puesto: reg.puesto || (!reg.unidad && isTer ? 'Propietario / Tercero' : ''),
          observaciones: reg.observaciones || '',
          is_terceros_origin: isTer,
        });
      }
    });

    // 3. Fallback legacy Bienes de Terceros / Sobrantes (solo si no existían ya en Regularización)
    (bienesTercerosList || []).forEach(ter => {
      const cod = String(ter.cod_patrimonial || '').trim();
      if (cod && seenCodes.has(cod)) return;
      if (cod) seenCodes.add(cod);
      const propFinal = String(ter.propietario_manual || ter.responsable || '').trim();
      const hasOwner = Boolean(propFinal && propFinal !== 'Sin Asignar' && propFinal !== '—');
      list.push({
        _uid: `TER:${cod}`,
        _sourceTable: 'BIENES_TERCEROS',
        cod_patrimonial: cod || '—',
        denominacion: ter.denominacion || 'BIEN DE TERCEROS',
        tipo_origen: hasOwner ? 'BIEN DE TERCEROS' : 'SOBRANTE',
        estado_activo: ter.estado_activo || 'REGULAR',
        documento_tipo: 'TERCEROS',
        n_doc: cod || '—',
        cuenta_contable: '—',
        centro_costo: '—',
        fecha_alta_factura: ter.fecha_ingreso || (ter.created_at ? ter.created_at.split('T')[0] : ''),
        fecha_registro_contable: ter.fecha_ingreso || '',
        fecha_asignacion: ter.fecha_asignacion || '',
        sucursal: ter.sucursal || 'SEDE CENTRAL',
        localidad: ter.localidad || 'LA MERCED',
        fuente: hasOwner ? 'Bienes de Terceros' : 'SOBRANTE',
        categoria: 'BIENES DE TERCEROS',
        subcategoria: ter.subcategoria || 'Custodia / Terceros',
        marca: ter.marca || '',
        modelo: ter.modelo || '',
        numero_serie: ter.numero_serie || '',
        color: ter.color || '',
        caracteristicas_accesorios: getItemSpecifications(ter),
        valor_en_libros: 0,
        valor_neto: 0,
        depreciacion_acumulada: 0,
        responsable: hasOwner ? propFinal : 'Sin Asignar',
        puesto: ter.puesto || '',
        observaciones: ter.observaciones || '',
        is_terceros_origin: true,
        raw_tercero: ter
      });
    });

    sobrantesLegacy.forEach(sob => {
      const sobCod = String(sob.cod_patrimonial || '').trim();
      if (sobCod && seenCodes.has(sobCod)) return;
      if (sobCod) seenCodes.add(sobCod);
      list.push({
        _uid: `INV:${sobCod}`,
        _sourceTable: 'INVENTARIO_FISICO',
        cod_patrimonial: sobCod || '—',
        denominacion: sob.denominacion || 'BIEN SOBRANTE',
        tipo_origen: 'SOBRANTE',
        estado_activo: sob.estado_activo || 'REGULAR',
        documento_tipo: 'SOBRANTE',
        n_doc: sobCod || '—',
        cuenta_contable: '—',
        centro_costo: '—',
        fecha_alta_factura: sob.created_at ? sob.created_at.split('T')[0] : '',
        fecha_registro_contable: '',
        fecha_asignacion: '',
        sucursal: sob.sucursal || '—',
        localidad: sob.localidad || '—',
        fuente: 'SOBRANTE',
        categoria: sob.categoria || 'SOBRANTES',
        subcategoria: sob.subcategoria || 'Sobrante de Inventario',
        marca: sob.marca || '',
        modelo: sob.modelo || '',
        numero_serie: sob.numero_serie || '',
        color: sob.color || '',
        caracteristicas_accesorios: getItemSpecifications(sob),
        valor_en_libros: 0,
        valor_neto: 0,
        depreciacion_acumulada: 0,
        responsable: 'Sin Asignar',
        puesto: '',
        observaciones: sob.observaciones || '',
        is_sobrante_origin: true,
        raw_sobrante: sob
      });
    });

    // 4. Faltantes que no hayan hecho match con ningún activo fijo
    faltantesMap.forEach((falt, cod) => {
      if (!seenCodes.has(cod)) {
        seenCodes.add(cod);
        list.push({
          _uid: falt.id_regularizacion ? `REG:${falt.id_regularizacion}` : `INV:${cod}`,
          _sourceTable: falt.id_regularizacion ? 'REGULARIZACION' : 'INVENTARIO_FISICO',
          id_regularizacion: falt.id_regularizacion || null,
          cod_patrimonial: cod,
          denominacion: falt.denominacion || 'BIEN FALTANTE',
          tipo_origen: 'FALTANTE',
          estado_activo: 'FALTANTE',
          documento_tipo: 'FALTANTE',
          n_doc: cod,
          cuenta_contable: falt.cuenta_contable || '—',
          centro_costo: falt.centro_costo || '—',
          fecha_alta_factura: falt.fecha_ingreso || (falt.created_at ? String(falt.created_at).split('T')[0] : ''),
          fecha_registro_contable: '',
          fecha_asignacion: '',
          sucursal: falt.sucursal || '—',
          localidad: falt.localidad || '—',
          fuente: 'FALTANTE',
          categoria: falt.categoria || 'FALTANTES',
          subcategoria: falt.subcategoria || 'Faltante de Inventario',
          marca: falt.marca || '',
          modelo: falt.modelo || '',
          numero_serie: falt.numero_serie || '',
          color: falt.color || '',
          caracteristicas_accesorios: getItemSpecifications(falt),
          valor_en_libros: Number(falt.valor_en_libros) || 0,
          valor_neto: 0,
          depreciacion_acumulada: 0,
          responsable: falt.responsable || 'PENDIENTE DE UBICACIÓN',
          unidad: falt.unidad || '',
          puesto: falt.puesto || '',
          observaciones: falt.observaciones || '',
          is_faltante_origin: true,
          raw_faltante: falt
        });
      }
    });

    // Precomputar índice de búsqueda en minúsculas para filtrado instantáneo O(1)
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      const campoUid = it._sourceTable === 'ACTIVO' ? `ACTIVO:${it.cod_patrimonial}` :
        (it._sourceTable === 'REGULARIZACION' && it.id_regularizacion ? `REG:${it.id_regularizacion}` : null);
      Object.assign(it, verificacionesCampo[campoUid] || { verificado: false, observaciones_inventario: it.observaciones || it.observaciones_inventario || '' });
      it._searchBlob = [
        it.cod_patrimonial, it.denominacion, it.marca, it.modelo, it.numero_serie,
        it.subcategoria, it.categoria, it.localidad, it.sucursal,
        responsableInventario(it), it.responsable_institucional, it.responsable, it.puesto, it.unidad, it.placa, it.n_doc,
        it.tipo_origen, it.estado_activo, getItemSpecifications(it)
      ].filter(Boolean).join(' ').toLowerCase();
    }

    return list;
  }, [propActivos, activosList, regularizacionList, bienesTercerosList, inventarioFisicoRaw, verificacionesCampo]);

  // Años disponibles extraídos del inventario unificado
  const aniosDisponibles = useMemo(() => {
    const set = new Set();
    rawUnifiedItems.forEach(item => {
      const { year } = parseDateParts(getItemDateStr(item));
      if (year && year.length === 4 && !isNaN(year)) {
        set.add(year);
      }
    });
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [rawUnifiedItems]);

  // Conteo de bienes por mes según filtros activos (pestaña, localidad, sucursal, año)
  const mesesConConteo = useMemo(() => {
    const counts = {};
    MESES.forEach(m => { counts[m.value] = 0; });

    rawUnifiedItems.forEach(item => {
      if (currentTab === 'ACTIVOS' && item.tipo_origen !== 'ACTIVO FIJO' && item.tipo_origen !== 'INCORPORACIÓN') return;
      if (currentTab === 'OBRAS' && item.tipo_origen !== 'OBRA EN CURSO') return;
      if (currentTab === 'CONCILIACION' && item.tipo_origen !== 'CONCILIACIÓN') return;
      if (currentTab === 'TERCEROS' && item.tipo_origen !== 'BIEN DE TERCEROS') return;
      if (currentTab === 'SOBRANTE' && item.tipo_origen !== 'SOBRANTE') return;
      if (currentTab === 'FALTANTE' && item.tipo_origen !== 'FALTANTE' && item.estado_activo !== 'FALTANTE') return;

      if (filtroSucursal && String(item.sucursal).trim() !== String(filtroSucursal).trim() && Number(item.id_sucursal) !== Number(filtroSucursal)) return;
      if (filtroLocalidad && (item.localidad || '').trim().toUpperCase() !== filtroLocalidad.trim().toUpperCase()) return;

      const { year, month } = parseDateParts(getItemDateStr(item));
      if (filtroAnio && String(year) !== String(filtroAnio)) return;
      if (month && counts[month] !== undefined) {
        counts[month] += 1;
      }
    });

    return MESES.map(m => ({ ...m, count: counts[m.value] || 0 }));
  }, [rawUnifiedItems, currentTab, filtroSucursal, filtroLocalidad, filtroAnio]);

  const handleToggleMonth = (monthVal) => {
    const strVal = String(monthVal);
    setFiltroMeses(prev => {
      if (prev.includes(strVal)) {
        return prev.filter(m => m !== strVal);
      }
      return [...prev, strVal].sort((a, b) => Number(a) - Number(b));
    });
  };

  const handleToggleAllMonths = () => {
    if (filtroMeses.length === MESES.length) {
      setFiltroMeses([]);
    } else {
      setFiltroMeses(MESES.map(m => m.value));
    }
  };

  const monthButtonLabel = useMemo(() => {
    if (filtroMeses.length === 0) return 'Todos los meses';
    if (filtroMeses.length === MESES.length) return 'Todos (12)';
    if (filtroMeses.length === 1) {
      const found = MESES.find(m => m.value === filtroMeses[0]);
      return found ? found.label : '1 mes';
    }
    if (filtroMeses.length <= 2) {
      return filtroMeses
        .map(val => MESES.find(m => m.value === val)?.label.substring(0, 3))
        .filter(Boolean)
        .join(', ');
    }
    return `${filtroMeses.length} meses`;
  }, [filtroMeses]);

  // Filtrado por localidad, sucursal, estado, año, meses y búsqueda (base para KPIs y pestañas)
  const baseFilteredItems = useMemo(() => {
    const hasMonthFilter = filtroMeses.length > 0 && filtroMeses.length < MESES.length;
    const targetLoc = normSearch(filtroLocalidad);
    const targetEst = normSearch(filtroEstado);
    return rawUnifiedItems.filter(item => {
      if (filtroSucursal && String(item.sucursal).trim() !== String(filtroSucursal).trim() && Number(item.id_sucursal) !== Number(filtroSucursal)) return false;
      if (targetLoc && normSearch(item.localidad || '') !== targetLoc) return false;
      if (targetEst && normSearch(item.estado_activo || '') !== targetEst) return false;

      if (filtroAnio || hasMonthFilter) {
        const { year, month } = parseDateParts(getItemDateStr(item));
        if (filtroAnio && String(year) !== String(filtroAnio)) return false;
        if (hasMonthFilter && (!month || !filtroMeses.includes(String(month)))) return false;
      }

      if (deferredSearchTerm.trim() && !matchesMultiWordSearch(item._searchBlob, deferredSearchTerm)) {
        return false;
      }

      return true;
    });
  }, [rawUnifiedItems, filtroSucursal, filtroLocalidad, filtroEstado, filtroAnio, filtroMeses, deferredSearchTerm]);

  // Indicadores Superiores (KPIs)
  const totalCount = baseFilteredItems.length;
  const totalActivosFijos = baseFilteredItems.filter(i => i.tipo_origen === 'ACTIVO FIJO' || i.tipo_origen === 'INCORPORACIÓN').length;
  const totalObras = baseFilteredItems.filter(i => i.tipo_origen === 'OBRA EN CURSO').length;
  const totalConciliacion = baseFilteredItems.filter(i => i.tipo_origen === 'CONCILIACIÓN').length;
  const totalTerceros = baseFilteredItems.filter(i => i.tipo_origen === 'BIEN DE TERCEROS').length;
  const totalSobrantes = baseFilteredItems.filter(i => i.tipo_origen === 'SOBRANTE').length;
  const totalFaltantes = baseFilteredItems.filter(i => i.tipo_origen === 'FALTANTE' || i.estado_activo === 'FALTANTE').length;
  const totalInversion = baseFilteredItems.reduce((acc, i) => acc + (Number(i.valor_en_libros) || 0), 0);

  // Helper de financiado
  const getFinanciadoText = (v) => {
    if (!v) return '';
    if (v.fuente && v.fuente.trim()) return v.fuente.trim();
    const codPat = String(v.cod_patrimonial || '').trim();
    const ctaContable = String(v.cuenta_contable || '').trim();
    const docTipo = (v.documento_tipo || '').toUpperCase().trim();
    const fuenteStr = (v.fuente_origen || v.documento_concepto || v.concepto || '').trim().toUpperCase();

    if (codPat.startsWith('339') || ctaContable.startsWith('339') || docTipo === 'OBRA') {
      return 'Obra en curso';
    } else if (fuenteStr.includes('TRANSF') || fuenteStr.includes('TRANSFERENCIA')) {
      return 'Transferencia';
    } else if (fuenteStr.includes('OBRA') || fuenteStr.includes('LIQ')) {
      return 'Liq. Obra';
    } else if (fuenteStr.includes('DONAC')) {
      return 'Donación';
    } else if (docTipo === 'INCORPORACION') {
      return (v.fuente_origen || '').trim();
    }
    return '';
  };

  // Agrupar por las columnas visibles; las fechas recientes van primero.
  const compareInventoryGroups = (a, b) => {
    const keys = [item => item.sucursal, item => item.localidad, getFinanciadoText,
      item => item.categoria, item => item.subcategoria];
    for (const key of keys) {
      const left = String(key(a) || '').trim();
      const right = String(key(b) || '').trim();
      if (!left !== !right) return left ? -1 : 1;
      const order = left.localeCompare(right, 'es', { sensitivity: 'base', numeric: true });
      if (order) return order;
    }
    const dateKey = item => {
      const { year, month } = parseDateParts(item.fecha_alta_factura || item.fecha_registro_contable || item.fecha_ingreso || item.fecha_alta);
      const raw = String(item.fecha_alta_factura || item.fecha_registro_contable || item.fecha_ingreso || item.fecha_alta || '').split('T')[0];
      const parts = raw.split(/[-/]/);
      const day = parts.length === 3 ? (parts[0].length === 4 ? parts[2] : parts[0]) : '';
      return year && month && day ? `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` : '';
    };
    const dateOrder = dateKey(b).localeCompare(dateKey(a));
    if (dateOrder) return dateOrder;
    for (const key of [responsableInventario, item => item.puesto]) {
      const left = String(key(a) || '').trim();
      const right = String(key(b) || '').trim();
      if (!left !== !right) return left ? -1 : 1;
      const order = left.localeCompare(right, 'es', { sensitivity: 'base', numeric: true });
      if (order) return order;
    }
    return 0;
  };

  const formatDateValue = (dateString) => {
    if (!dateString) return '—';
    try {
      const cleanStr = String(dateString).includes('T') ? String(dateString).split('T')[0] : String(dateString);
      const parts = cleanStr.split('-');
      if (parts.length === 3) return `${parts[2].padStart(2, '0')}/${parts[1].padStart(2, '0')}/${parts[0]}`;
      return dateString;
    } catch {
      return dateString;
    }
  };

  // Helper para ExcelHeaderFilter
  const getColValue = (item, key) => {
    switch (key) {
      case 'cod_patrimonial': return item.cod_patrimonial || '';
      case 'tipo_origen': return item.tipo_origen || '';
      case 'n_doc': return item.n_doc ? (item.documento_tipo === 'COMPRA' ? `OC-${item.n_doc}` : item.documento_tipo === 'OBRA' ? `OC-${item.n_doc}` : item.documento_tipo === 'INCORPORACION' ? `INC-${item.n_doc}` : item.n_doc) : '';
      case 'fecha_ingreso': return formatDateValue(getFechaIngresoInventario(item));
      case 'ubicacion': return item.sucursal || '';
      case 'localidad': return item.localidad || '';
      case 'fuente': return getFinanciadoText(item);
      case 'cuenta_contable': return item.cuenta_contable || '';
      case 'centro_costo': return item.centro_costo || '';
      case 'denominacion': return item.denominacion || '';
      case 'categoria': return item.categoria || '';
      case 'subcategoria': return item.subcategoria || '';
      case 'n_acta': return item.n_acta ? String(item.n_acta) : '';
      case 'marca': return item.marca || '';
      case 'placa': return item.placa || getItemSpecifications(item);
      case 'estado': return item.estado_activo || '';
      case 'valor_en_libros': return Number(item.valor_en_libros) || 0;
      case 'valor_neto': return (Number(item.valor_en_libros) || 0) - (Number(item.depreciacion_acumulada) || 0);
      case 'responsable': return responsableInventario(item);
      case 'puesto': return formatUnidadPuesto(item);
      default: return '';
    }
  };

  const handleFilterChange = (columnKey, values) => {
    setColFilters(prev => ({
      ...prev,
      [columnKey]: values
    }));
  };

  const handleSortChange = (columnKey, direction) => {
    setSortConfig({ key: columnKey, direction });
  };

  // Filtrado principal (aplica pestaña activa sobre baseFilteredItems)
  const filteredItems = useMemo(() => {
    return baseFilteredItems.filter(item => {
      if (currentTab === 'ACTIVOS' && item.tipo_origen !== 'ACTIVO FIJO' && item.tipo_origen !== 'INCORPORACIÓN') return false;
      if (currentTab === 'OBRAS' && item.tipo_origen !== 'OBRA EN CURSO') return false;
      if (currentTab === 'CONCILIACION' && item.tipo_origen !== 'CONCILIACIÓN') return false;
      if (currentTab === 'TERCEROS' && item.tipo_origen !== 'BIEN DE TERCEROS') return false;
      if (currentTab === 'SOBRANTE' && item.tipo_origen !== 'SOBRANTE') return false;
      if (currentTab === 'FALTANTE' && item.tipo_origen !== 'FALTANTE' && item.estado_activo !== 'FALTANTE') return false;
      return true;
    });
  }, [baseFilteredItems, currentTab]);

  const getFilterOptionsData = (targetKey) => {
    const activeKeys = Object.keys(colFilters).filter(k => k !== targetKey && colFilters[k]?.length > 0);
    if (activeKeys.length === 0) return filteredItems;
    return filteredItems.filter(item =>
      activeKeys.every(k => colFilters[k].includes(String(getColValue(item, k)).trim()))
    );
  };

  // Aplicar filtros de columnas de Excel y ordenamiento
  const filteredAndSortedItems = useMemo(() => {
    let result = [...filteredItems];

    // Filtros de cabecera Excel
    Object.keys(colFilters).forEach(key => {
      const selected = colFilters[key];
      if (selected && selected.length > 0) {
        result = result.filter(item => {
          const val = String(getColValue(item, key)).trim();
          return selected.includes(val);
        });
      }
    });

    // Ordenamiento
    if (sortConfig.key) {
      result.sort((a, b) => {
        if (sortConfig.key === 'fecha_ingreso') {
          const rawA = String(getFechaIngresoInventario(a));
          const rawB = String(getFechaIngresoInventario(b));
          const comp = rawA.localeCompare(rawB);
          return sortConfig.direction === 'asc' ? comp : -comp;
        }

        const valA = getColValue(a, sortConfig.key);
        const valB = getColValue(b, sortConfig.key);

        if (sortConfig.key === 'n_acta') {
          const comp = compareActasDesc(valA, valB);
          return sortConfig.direction === 'asc' ? -comp : comp;
        }

        if (sortConfig.key === 'cod_patrimonial') {
          const comp = compareCodigoDesc(valA, valB);
          return sortConfig.direction === 'asc' ? -comp : comp;
        }

        if (typeof valA === 'number' && typeof valB === 'number') {
          return sortConfig.direction === 'asc' ? valA - valB : valB - valA;
        }

        const strA = String(valA || '');
        const strB = String(valB || '');
        const comp = strA.localeCompare(strB, undefined, { numeric: true, sensitivity: 'base' });
        return sortConfig.direction === 'asc' ? comp : -comp;
      });
    } else {
      result.sort(compareInventoryGroups);
    }

    return result;
  }, [filteredItems, colFilters, sortConfig]);

  // Reiniciar página al cambiar filtros/búsqueda/pestaña
  useEffect(() => {
    setCurrentPage(1);
  }, [currentTab, deferredSearchTerm, filtroLocalidad, filtroSucursal, filtroEstado, filtroAnio, filtroMeses, colFilters, sortConfig, pageSize]);

  // Paginación de renderizado para respuesta instantánea (KPIs y Excel/PDF usan 100% de filteredAndSortedItems)
  const totalPages = pageSize === 0 ? 1 : Math.max(1, Math.ceil(filteredAndSortedItems.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedItems = useMemo(() => {
    if (pageSize === 0) return filteredAndSortedItems;
    const start = (safePage - 1) * pageSize;
    return filteredAndSortedItems.slice(start, start + pageSize);
  }, [filteredAndSortedItems, safePage, pageSize]);

  // Formateadores
  const formatCurrency = (val) => {
    return new Intl.NumberFormat('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(val) || 0);
  };

  const formatDate = (dateString) => {
    if (!dateString) return '—';
    try {
      const cleanStr = String(dateString).includes('T') ? String(dateString).split('T')[0] : String(dateString);
      const parts = cleanStr.split('-');
      if (parts.length === 3) {
        return `${parts[2].padStart(2, '0')}/${parts[1].padStart(2, '0')}/${parts[0]}`;
      }
      return dateString;
    } catch {
      return dateString;
    }
  };

  const getEstadoBadge = (estado) => {
    const styles = {
      BUENO: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      REGULAR: 'bg-blue-50 text-blue-700 border-blue-200',
      MALO: 'bg-amber-50 text-amber-700 border-amber-200',
      'PARA BAJA': 'bg-yellow-50 text-yellow-700 border-yellow-200',
      BAJA: 'bg-rose-50 text-rose-700 border-rose-200',
      FALTANTE: 'bg-rose-100 text-rose-800 border-rose-300 font-extrabold shadow-2xs',
      SOBRANTE: 'bg-purple-100 text-purple-800 border-purple-300 font-extrabold shadow-2xs',
      TERCEROS: 'bg-indigo-100 text-indigo-800 border-indigo-300 font-extrabold shadow-2xs',
    };
    return (
      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${styles[estado] || 'bg-slate-100 text-slate-700 border-slate-200'}`}>
        {estado}
      </span>
    );
  };

  // Exportar a Excel (con hoja de Detalle + hoja de Resumen por Origen/Situación)
  const handleExportExcel = () => {
    if (!window.XLSX) {
      alert('La librería SheetJS no está cargada.');
      return;
    }
    if (filteredAndSortedItems.length === 0) {
      alert('No hay registros filtrados para exportar a Excel.');
      return;
    }

    const sheetData = filteredAndSortedItems.map(item => ({
      "Código Patrimonial": item.cod_patrimonial,
      "Origen / Situación": item.tipo_origen || "ACTIVO FIJO",
      "Documento": item.n_doc ? (item.documento_tipo === 'COMPRA' ? `OC-${item.n_doc}` : item.documento_tipo === 'OBRA' ? `OC-${item.n_doc}` : item.documento_tipo === 'INCORPORACION' ? `INC-${item.n_doc}` : item.n_doc) : "",
      "Cuenta Contable": item.cuenta_contable || "",
      "Centro Costo": item.centro_costo || "",
      "Fecha Ingreso": formatDate(getFechaIngresoInventario(item)),
      "Fecha Alta": formatDate(item.fecha_alta),
      "Fecha Asignación": formatDate(item.fecha_asignacion),
      "Sucursal": item.sucursal || "",
      "Localidad": item.localidad || "",
      "Financiado / Fuente": getFinanciadoText(item) || item.fuente || "",
      "Categoría": item.categoria || "",
      "Subcategoría": item.subcategoria || "",
      "Denominación": item.denominacion || "",
      "N° Acta": item.n_acta || item.n_acta_entrega || "",
      "Marca": item.marca || "S/M",
      "Modelo": item.modelo || "S/M",
      "N° Serie": item.numero_serie || "S/S",
      "Color": item.color || "",
      "Especificaciones / Placa": item.placa || getItemSpecifications(item),
      "Estado": item.estado_activo || "",
      "Valor en Libros / Ref. (S/.)": Number(item.valor_en_libros) || 0,
      "Valor Neto (S/.)": (Number(item.valor_en_libros) || 0) - (Number(item.depreciacion_acumulada) || 0),
      "Responsable": responsableVisible(item),
      "Custodio": custodioObra(item),
      "Unidad Orgánica": item.unidad || "",
      "Puesto": formatUnidadPuesto(item),
      "Verificado en campo": item.verificado ? 'SÍ' : 'NO',
      "Observaciones de inventario": item.observaciones_inventario || ""
    }));

    // Hoja Resumen ejecutivo por Origen / Situación
    const resumenMap = {};
    filteredAndSortedItems.forEach(item => {
      const k = item.tipo_origen || 'ACTIVO FIJO';
      if (!resumenMap[k]) resumenMap[k] = { "Origen / Situación": k, "Cantidad de Bienes": 0, "Valor Libros / Ref. (S/.)": 0, "Valor Neto (S/.)": 0 };
      resumenMap[k]["Cantidad de Bienes"] += 1;
      resumenMap[k]["Valor Libros / Ref. (S/.)"] += Number(item.valor_en_libros) || 0;
      resumenMap[k]["Valor Neto (S/.)"] += (Number(item.valor_en_libros) || 0) - (Number(item.depreciacion_acumulada) || 0);
    });
    const resumenRows = Object.values(resumenMap);
    resumenRows.push({
      "Origen / Situación": "TOTAL GENERAL",
      "Cantidad de Bienes": filteredAndSortedItems.length,
      "Valor Libros / Ref. (S/.)": resumenRows.reduce((a, r) => a + r["Valor Libros / Ref. (S/.)"], 0),
      "Valor Neto (S/.)": resumenRows.reduce((a, r) => a + r["Valor Neto (S/.)"], 0),
    });

    const ws = window.XLSX.utils.json_to_sheet(sheetData);
    const wsRes = window.XLSX.utils.json_to_sheet(resumenRows);
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, ws, "InventarioGeneral");
    window.XLSX.utils.book_append_sheet(wb, wsRes, "Resumen");
    const suffix = currentTab !== 'ALL' ? `_${currentTab}` : '';
    window.XLSX.writeFile(wb, `Reporte_Inventario_General${suffix}_${new Date().toISOString().split('T')[0]}.xlsx`);
  };

  // Exportar a PDF
  const handleExportPDF = async () => {
    if (filteredAndSortedItems.length === 0) {
      alert('No hay registros filtrados para exportar a PDF.');
      return;
    }
    const headers = [[
      "N°",
      "Cód. Patrimonial\nOrigen / Doc",
      "Denominación\nCategoría",
      "Características / Placa",
      "Sucursal",
      "Estado",
      "Valor Libros\nValor Residual",
      "Responsable\nUnidad / Puesto"
    ]];

    const tableRows = filteredAndSortedItems.map((item, idx) => {
      const cod = item.cod_patrimonial || '—';
      const origen = item.tipo_origen || 'ACTIVO FIJO';
      const doc = item.n_doc
        ? (item.documento_tipo === 'COMPRA' ? `OC-${item.n_doc}` : item.documento_tipo === 'OBRA' ? `OC-${item.n_doc}` : item.documento_tipo === 'INCORPORACION' ? `INC-${item.n_doc}` : item.n_doc)
        : '';
      const codObj = {
        content: `${cod}\n[${origen}]${doc && doc !== origen ? `\n${doc}` : ''}`,
        cod,
        origen,
        doc: doc && doc !== origen ? doc : ''
      };

      const catLabel = item.categoria || '—';
      const denomObj = {
        content: `${item.denominacion || '—'}\n${catLabel}`,
        denom: item.denominacion || '—',
        cat: catLabel
      };

      const especs = `${item.placa ? `Placa: ${item.placa}\n` : ''}Marca: ${item.marca || 'S/M'}\nModelo: ${item.modelo || 'S/M'}\nSerie: ${item.numero_serie || 'S/S'}${item.color ? `\nCol: ${item.color}` : ''}`;

      const ubiObj = {
        content: `${item.sucursal || '—'}${item.localidad ? `\n(${item.localidad})` : ''}`,
        sucursal: item.sucursal || '—',
        localidad: (item.localidad && item.localidad.trim().toUpperCase() !== (item.sucursal || '').trim().toUpperCase()) ? item.localidad.trim() : ''
      };

      const estado = item.estado_activo || '—';
      const valLibrosNum = Number(item.valor_en_libros) || 0;
      const valResidualNum = item.valor_residual !== undefined && item.valor_residual !== null
        ? Number(item.valor_residual) || 0
        : (item.valor_neto !== undefined && item.valor_neto !== null
          ? Number(item.valor_neto) || 0
          : Math.max(0, valLibrosNum - (Number(item.depreciacion_acumulada) || 0)));

      const valLibrosStr = `S/. ${formatCurrency(valLibrosNum)}`;
      const valResidualStr = `S/. ${formatCurrency(valResidualNum)}`;
      const valorObj = {
        content: `${valLibrosStr}\nV. Res.: ${valResidualStr}`,
        valorActivo: valLibrosStr,
        valorResidual: valResidualStr
      };

      const unidadTxt = formatUnidadPuesto(item);
      const respObj = {
        content: `${responsableVisible(item)}${custodioObra(item) ? `\nCustodio: ${custodioObra(item)}` : ''}${unidadTxt ? `\n${unidadTxt}` : ''}`,
        resp: `${responsableVisible(item)}${custodioObra(item) ? ` (Cust.: ${custodioObra(item)})` : ''}`,
        puesto: unidadTxt
      };

      return [String(idx + 1), codObj, denomObj, especs, ubiObj, estado, valorObj, respObj];
    });

    const sumLibros = filteredAndSortedItems.reduce((a, it) => a + (Number(it.valor_en_libros) || 0), 0);
    const sumResidual = filteredAndSortedItems.reduce((a, it) => {
      const vl = Number(it.valor_en_libros) || 0;
      const vr = it.valor_residual !== undefined && it.valor_residual !== null
        ? Number(it.valor_residual) || 0
        : (it.valor_neto !== undefined && it.valor_neto !== null
          ? Number(it.valor_neto) || 0
          : Math.max(0, vl - (Number(it.depreciacion_acumulada) || 0)));
      return a + vr;
    }, 0);

    const columnStyles = {
      0: { cellWidth: 8, fontStyle: 'bold', halign: 'center' },
      1: { cellWidth: 28, fontStyle: 'bold', halign: 'center' },
      2: { cellWidth: 52 },
      3: { cellWidth: 54 },
      4: { cellWidth: 29, halign: 'center' },
      5: { cellWidth: 19, halign: 'center', fontStyle: 'bold' },
      6: { cellWidth: 34, halign: 'right' },
      7: { cellWidth: 53 }
    };

    const foot = [[
      "",
      `TOTAL: ${filteredAndSortedItems.length}`,
      "",
      "",
      "",
      "TOTALES",
      `S/. ${formatCurrency(sumLibros)}\nV. Res.: S/. ${formatCurrency(sumResidual)}`,
      ""
    ]];

    const sucursalNombre = filtroSucursal
      ? (sucursales.find(s => String(s.value) === String(filtroSucursal))?.label || filteredAndSortedItems[0]?.sucursal || filtroSucursal)
      : null;

    const activeFiltersList = [];
    if (currentTab !== 'ALL') activeFiltersList.push(`TIPO: ${currentTab}`);
    if (filtroLocalidad) activeFiltersList.push(`LOCALIDAD: ${filtroLocalidad}`);
    if (sucursalNombre) activeFiltersList.push(`SUCURSAL: ${sucursalNombre}`);
    if (filtroAnio) activeFiltersList.push(`AÑO: ${filtroAnio}`);
    if (filtroMeses.length > 0 && filtroMeses.length < MESES.length) {
      const mLabels = filtroMeses.map(m => MESES.find(x => x.value === m)?.label.slice(0, 3) || m).join(', ');
      activeFiltersList.push(`MESES: ${mLabels}`);
    }
    const filterSuffix = activeFiltersList.length > 0 ? ` (${activeFiltersList.join(' | ')})` : '';
    const fileSuffix = currentTab !== 'ALL' ? `_${currentTab}` : '';

    await generateStandardPDF({
      title: "EPS SELVA CENTRAL S.A. - CONTROL PATRIMONIAL",
      subtitle: `INVENTARIO GENERAL DE ACTIVOS Y BIENES${filterSuffix}`,
      headers: headers,
      data: tableRows,
      foot: foot,
      columnStyles: columnStyles,
      filename: `Reporte_Inventario_General${fileSuffix}_${new Date().toISOString().split('T')[0]}.pdf`,
      orientation: "landscape",
      sucursalFilter: filtroLocalidad || sucursalNombre || null
    });
  };

  // Descarga de Ficha Técnica Individual PDF
  const generateFichaPDF = async (activo) => {
    if (!window.jspdf || !window.jspdf.jsPDF) {
      alert('La librería jsPDF no está cargada.');
      return;
    }
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'portrait', format: 'a4' });
    
    const marginX = 14;
    let posY = 15;
    
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.text("EPS SELVA CENTRAL S.A.", marginX, posY);
    posY += 4;
    doc.text(activo.localidad || "LA MERCED", marginX, posY);
    posY += 4;
    doc.text("Versión: 2026.1.1-Control Patrimonial", marginX, posY);
    
    const now = new Date();
    const dateStr = now.toLocaleDateString('es-PE');
    const timeStr = now.toLocaleTimeString('es-PE');
    doc.text(`Fecha: ${dateStr}`, 196, 15, { align: 'right' });
    doc.text(`Hora: ${timeStr}`, 196, 19, { align: 'right' });
    
    posY += 10;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.text("FICHA DE REGISTRO DEL BIEN", 105, posY, { align: 'center' });
    
    posY += 3;
    doc.setDrawColor(200, 200, 200);
    doc.line(marginX, posY, 196, posY);
    
    posY += 6;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.text(`${activo.cod_patrimonial}   ${activo.denominacion}`, marginX, posY);
    
    posY += 2;
    doc.line(marginX, posY, 196, posY);
    
    posY += 6;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    
    doc.setFont("helvetica", "bold"); doc.text("Fec Ingreso:", marginX, posY);
    doc.setFont("helvetica", "normal"); doc.text(formatDate(getFechaIngresoInventario(activo)), marginX + 22, posY);
    doc.setFont("helvetica", "bold"); doc.text("Histórico:", 105, posY);
    doc.setFont("helvetica", "normal"); doc.text(`S/. ${Number(activo.valor_en_libros || 0).toFixed(2)}`, 105 + 22, posY);
    doc.setFont("helvetica", "bold"); doc.text("Tipo ing:", 155, posY);
    doc.setFont("helvetica", "normal"); doc.text(activo.tipo_origen || "Activo", 155 + 20, posY);
    
    posY += 5;
    doc.setFont("helvetica", "bold"); doc.text("Estado:", marginX, posY);
    doc.setFont("helvetica", "normal"); doc.text(activo.estado_activo || '—', marginX + 22, posY);
    doc.setFont("helvetica", "bold"); doc.text("Neto:", 105, posY);
    doc.setFont("helvetica", "normal"); doc.text(`S/. ${(Number(activo.valor_en_libros || 0) - Number(activo.depreciacion_acumulada || 0)).toFixed(2)}`, 105 + 22, posY);
    doc.setFont("helvetica", "bold"); doc.text("Docum:", 155, posY);
    doc.setFont("helvetica", "normal"); doc.text(activo.n_doc || '—', 155 + 20, posY);
    
    posY += 8;
    doc.line(marginX, posY, 196, posY);
    posY += 6;
    doc.setFont("helvetica", "bold");
    doc.text("Detalle Físico / Especificaciones:", marginX, posY);
    posY += 5;
    doc.setFont("helvetica", "bold"); doc.text("Marca:", marginX, posY);
    doc.setFont("helvetica", "normal"); doc.text(activo.marca || '—', marginX + 15, posY);
    doc.setFont("helvetica", "bold"); doc.text("Modelo:", 70, posY);
    doc.setFont("helvetica", "normal"); doc.text(activo.modelo || '—', 70 + 15, posY);
    doc.setFont("helvetica", "bold"); doc.text("Serie:", 135, posY);
    doc.setFont("helvetica", "normal"); doc.text(activo.numero_serie || '—', 135 + 15, posY);
    
    posY += 5;
    doc.setFont("helvetica", "bold"); doc.text("Custodio:", marginX, posY);
    doc.setFont("helvetica", "normal"); doc.text(responsableVisible(activo), marginX + 18, posY);
    
    posY += 5;
    doc.setFont("helvetica", "bold"); doc.text("Sucursal:", marginX, posY);
    doc.setFont("helvetica", "normal"); doc.text(`${activo.sucursal || '—'} (${activo.localidad || '—'})`, marginX + 18, posY);

    doc.save(`Ficha_Inventario_${activo.cod_patrimonial}.pdf`);
  };

  // Manejo de Modal de Registro Faltante / Sobrante
  const handleOpenCreate = () => {
    setForm(INITIAL_FORM_STATE);
    setSelectedCategory('');
    setIsEditMode(false);
    setEditingRegularizacionId(null);
    setModalError(null);
    setShowModal(true);
  };

  const handleOpenEdit = (item) => {
    setIsEditMode(true);
    const origin = item.raw_sobrante || item.raw_faltante || item;
    setEditingRegularizacionId(item._sourceTable === 'REGULARIZACION' ? item.id_regularizacion : null);
    setModalError(null);
    setForm({
      cod_patrimonial: item.cod_patrimonial || '',
      tipo: item.raw_sobrante ? 'SOBRANTE' : item.raw_faltante ? 'FALTANTE' : (item.tipo_origen === 'SOBRANTE' ? 'SOBRANTE' : 'FALTANTE'),
      cod_categoria: origin.cod_categoria || '',
      denominacion: item.denominacion || '',
      marca: item.marca || '',
      modelo: item.modelo || '',
      numero_serie: item.numero_serie || '',
      color: item.color || '',
      caracteristicas_accesorios: item.caracteristicas_accesorios || '',
      observaciones: item.observaciones || '',
      id_sucursal: origin.id_sucursal || '',
      localidad: item.localidad || ''
    });
    setShowModal(true);
  };

  const handleDelete = async (cod_patrimonial) => {
    if (window.confirm(`¿Está seguro de que desea eliminar el registro de conciliación ${cod_patrimonial}?`)) {
      try {
        await deleteInventarioFisico(cod_patrimonial);
        setSuccess(true);
        setTimeout(() => setSuccess(false), 3000);
        await loadData();
      } catch (err) {
        alert(`Error al eliminar: ${err.message}`);
      }
    }
  };

  const handleTypeChange = (newTipo) => {
    setForm(prev => ({
      ...INITIAL_FORM_STATE,
      tipo: newTipo,
      cod_categoria: newTipo === 'FALTANTE' ? '' : prev.cod_categoria
    }));
    setSelectedCategory('');
    setModalError(null);
  };

  const handleActivoSelect = (activoCod) => {
    if (!activoCod) {
      setForm(prev => ({ ...prev, cod_patrimonial: '' }));
      setSelectedCategory('');
      return;
    }
    const act = (propActivos || activosList).find(a => a.cod_patrimonial === activoCod);
    if (act) {
      const foundSubcat = subcategorias.find(s => Number(s.value) === Number(act.cod_categoria));
      if (foundSubcat) {
        setSelectedCategory(foundSubcat.categoria);
      }
      setForm(prev => ({
        ...prev,
        cod_patrimonial: act.cod_patrimonial,
        cod_categoria: act.cod_categoria,
        denominacion: act.denominacion || '',
        marca: act.marca || '',
        modelo: act.modelo || '',
        numero_serie: act.numero_serie || '',
        color: act.color || '',
        caracteristicas_accesorios: act.caracteristicas_accesorios || '',
        id_sucursal: act.id_sucursal || '',
        localidad: act.localidad || '',
        observaciones: prev.observaciones
      }));
    }
  };

  const handleCategorySelect = async (catId) => {
    if (!catId) {
      setForm(prev => ({ ...prev, cod_categoria: '', cod_patrimonial: '' }));
      return;
    }
    const subcat = subcategorias.find(s => Number(s.value) === Number(catId));
    const subcatName = subcat ? subcat.label : '';
    setForm(prev => ({
      ...prev,
      cod_categoria: Number(catId),
      denominacion: subcatName || prev.denominacion
    }));

    if (form.tipo === 'SOBRANTE' && !isEditMode) {
      try {
        const res = await fetchGenerarCodigoSobrante(catId);
        if (res && res.codigo) {
          setForm(prev => ({ ...prev, cod_patrimonial: res.codigo }));
        }
      } catch (err) {
        console.error('Error al generar código:', err);
      }
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setModalLoading(true);
    setModalError(null);
    try {
      if (!form.cod_patrimonial) throw new Error('El código es obligatorio.');
      if (!form.denominacion) throw new Error('La denominación es obligatoria.');

      if (editingRegularizacionId) {
        const { tipo, cod_patrimonial, cod_categoria, id_sucursal, ...fields } = form;
        await saveRegularizacion({
          ...fields,
          sub_modulo: tipo,
          cod_categoria: cod_categoria ? Number(cod_categoria) : null,
          id_sucursal: id_sucursal ? Number(id_sucursal) : null,
        }, editingRegularizacionId);
      } else {
        await saveInventarioFisico(form.cod_patrimonial, form, isEditMode);
      }
      setSuccess(true);
      setTimeout(() => setSuccess(false), 3000);
      setShowModal(false);
      await loadData();
    } catch (err) {
      setModalError(err.message || 'Error al guardar el registro.');
    } finally {
      setModalLoading(false);
    }
  };

  const ESTADOS_INLINE = ['BUENO', 'REGULAR', 'MALO', 'PARA BAJA', 'BAJA', 'FALTANTE'];

  const editableFilteredItems = useMemo(
    () => filteredAndSortedItems.filter((it) => it._sourceTable === 'ACTIVO' || it._sourceTable === 'REGULARIZACION'),
    [filteredAndSortedItems]
  );

  const selectedContexts = useMemo(() => {
    const ctxs = new Set();
    editableFilteredItems.forEach((it) => {
      if (selectedUids.has(it._uid)) {
        ctxs.add(Number(it.id_sucursal) === 1 ? 'SEDE_CENTRAL' : 'UNIDAD_OPERATIVA');
      }
    });
    return Array.from(ctxs);
  }, [editableFilteredItems, selectedUids]);

  const toggleSelectRow = (uid) => {
    if (!uid) return;
    setSelectedUids((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  const toggleSelectPage = (checked) => {
    setSelectedUids((prev) => {
      const next = new Set(prev);
      paginatedItems.forEach((it) => {
        if (it._sourceTable === 'ACTIVO' || it._sourceTable === 'REGULARIZACION') {
          if (checked) next.add(it._uid);
          else next.delete(it._uid);
        }
      });
      return next;
    });
  };

  const handleSelectAllFiltered = () => {
    const next = new Set(selectedUids);
    editableFilteredItems.forEach((it) => next.add(it._uid));
    setSelectedUids(next);
  };

  const handleApplyBatch = async (changes) => {
    if (selectedUids.size === 0) return;
    setBatchApplying(true);
    try {
      const actItems = [];
      const regItems = [];
      rawUnifiedItems.forEach((it) => {
        if (!selectedUids.has(it._uid)) return;
        if (it._sourceTable === 'ACTIVO') {
          actItems.push({ cod_patrimonial: it.cod_patrimonial, ...changes });
        } else if (it._sourceTable === 'REGULARIZACION' && it.id_regularizacion) {
          regItems.push({ id_regularizacion: it.id_regularizacion, ...changes });
        }
      });

      const promises = [];
      if (actItems.length > 0) promises.push(edicionLoteActivos(actItems, 'Reasignación en lote desde Inventario'));
      if (regItems.length > 0) promises.push(edicionLoteRegularizacion(regItems, 'Reasignación en lote desde Inventario'));
      await Promise.all(promises);

      setSelectedUids(new Set());
      await loadData();
      if (onDataChanged) await onDataChanged();
      setSuccess(true);
      setTimeout(() => setSuccess(false), 3000);
    } catch (err) {
      setError(err.message || 'Error en edición por lote.');
    } finally {
      setBatchApplying(false);
    }
  };

  const startInlineEdit = (item) => {
    setInlineEdit({
      _uid: item._uid,
      _sourceTable: item._sourceTable,
      cod_patrimonial: item.cod_patrimonial,
      id_regularizacion: item.id_regularizacion || null,
      ...valoresEdicionFila(item),
    });
  };

  const changeInlineField = (field, value) => setInlineEdit((prev) => ({ ...prev, [field]: value }));

  const saveInlineEdit = async () => {
    if (!inlineEdit || inlineSaving) return;
    setInlineSaving(true);
    try {
      const soloCaracteristicas = inlineEdit._sourceTable !== 'ACTIVO' && inlineEdit._sourceTable !== 'REGULARIZACION';
      const payloadBase = cambiosEdicionFila(inlineEdit, soloCaracteristicas);
      if (!Object.keys(payloadBase).length) {
        setInlineEdit(null);
        return;
      }

      let result;
      if (inlineEdit._sourceTable === 'ACTIVO') {
        result = await edicionLoteActivos(
          [{ cod_patrimonial: inlineEdit.cod_patrimonial, ...payloadBase }],
          'Edición rápida en fila desde Inventario'
        );
      } else if (inlineEdit._sourceTable === 'REGULARIZACION') {
        result = await edicionLoteRegularizacion(
          [{ id_regularizacion: inlineEdit.id_regularizacion, ...payloadBase }],
          'Edición rápida en fila desde Inventario'
        );
      } else {
        await editarCaracteristicasInventarioAnterior(inlineEdit._sourceTable, inlineEdit.cod_patrimonial, payloadBase);
      }
      if (result?.errors?.length) throw new Error(result.errors[0].error);
      setInlineEdit(null);
      await loadData();
      if (onDataChanged) await onDataChanged();
    } catch (err) {
      setError(err.message || 'Error al guardar edición rápida.');
    } finally {
      setInlineSaving(false);
    }
  };

  return (
    <div className="flex flex-col h-full space-y-2 overflow-hidden">
      <ModuleHeader
        icon={ClipboardCheck}
        iconTone="sky"
        title="Inventario Físico General"
        badge="Consolidado"
        actions={(
          <>
            <button
              type="button"
              onClick={() => setShowImportModal(true)}
              title="Revisar y aplicar los cambios enviados desde Inventario de Campo"
              className="h-8 px-3 inline-flex items-center gap-1.5 bg-amber-500 hover:bg-amber-600 text-white font-bold rounded-lg text-xs shadow-2xs cursor-pointer border-none"
            >
              <Upload className="w-3.5 h-3.5" /><span>Sincronizar campo</span>
            </button>
            <button type="button" onClick={handleExportExcel} className={HEADER_BTN.excel}>
              <FileSpreadsheet className="w-3.5 h-3.5" /><span>Excel</span>
            </button>
            <button type="button" onClick={handleExportPDF} className={HEADER_BTN.pdf}>
              <FileText className="w-3.5 h-3.5" /><span>PDF</span>
            </button>
            <button type="button" onClick={handleOpenCreate} className={HEADER_BTN.primary}>
              <Plus className="w-3.5 h-3.5" /><span>Registrar</span>
            </button>
          </>
        )}
      />

      {/* KPI Cards Interactivas (seleccionan cada vista del Inventario) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-1.5 shrink-0">
        <div 
          onClick={() => setCurrentTab('ALL')}
          title="Ver todos los bienes inventariados"
          className={`px-2.5 py-1.5 rounded-xl border transition-all cursor-pointer flex flex-col justify-between shadow-2xs ${
            currentTab === 'ALL' ? 'border-[#00B0F0] ring-2 ring-[#00B0F0]/20 bg-sky-50/50' : 'border-slate-200 bg-white hover:border-sky-300'
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-extrabold text-[#0077b6] uppercase tracking-wider truncate">Total General</span>
            <ClipboardCheck className="w-3.5 h-3.5 text-[#00B0F0] shrink-0" />
          </div>
          <span className="text-base font-black text-slate-900 font-mono leading-tight mt-0.5">{totalCount}</span>
        </div>

        <div 
          onClick={() => setCurrentTab('ACTIVOS')}
          title="Filtrar por Activos Fijos (Compras e Incorporaciones)"
          className={`px-2.5 py-1.5 rounded-xl border transition-all cursor-pointer flex flex-col justify-between shadow-2xs ${
            currentTab === 'ACTIVOS' ? 'border-emerald-500 ring-2 ring-emerald-500/20 bg-emerald-50/50' : 'border-slate-200 bg-white hover:border-emerald-300'
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-extrabold text-emerald-800 uppercase tracking-wider truncate">Activos Fijos</span>
            <Package className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          </div>
          <span className="text-base font-black text-emerald-900 font-mono leading-tight mt-0.5">{totalActivosFijos}</span>
        </div>

        <div 
          onClick={() => setCurrentTab('OBRAS')}
          title="Filtrar por Obras en Curso"
          className={`px-2.5 py-1.5 rounded-xl border transition-all cursor-pointer flex flex-col justify-between shadow-2xs ${
            currentTab === 'OBRAS' ? 'border-amber-500 ring-2 ring-amber-500/20 bg-amber-50/50' : 'border-slate-200 bg-white hover:border-amber-300'
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-extrabold text-amber-800 uppercase tracking-wider truncate">Obras</span>
            <Hammer className="w-3.5 h-3.5 text-amber-600 shrink-0" />
          </div>
          <span className="text-base font-black text-amber-900 font-mono leading-tight mt-0.5">{totalObras}</span>
        </div>

        <div 
          onClick={() => setCurrentTab('CONCILIACION')}
          title="Filtrar por Bienes en Regularización — Conciliación"
          className={`px-2.5 py-1.5 rounded-xl border transition-all cursor-pointer flex flex-col justify-between shadow-2xs ${
            currentTab === 'CONCILIACION' ? 'border-sky-500 ring-2 ring-sky-500/20 bg-sky-50/50' : 'border-slate-200 bg-white hover:border-sky-300'
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-extrabold text-sky-800 uppercase tracking-wider truncate">Conciliación</span>
            <Layers className="w-3.5 h-3.5 text-sky-600 shrink-0" />
          </div>
          <span className="text-base font-black text-sky-900 font-mono leading-tight mt-0.5">{totalConciliacion}</span>
        </div>

        <div 
          onClick={() => setCurrentTab('TERCEROS')}
          title="Filtrar por Bienes de Terceros con Propietario"
          className={`px-2.5 py-1.5 rounded-xl border transition-all cursor-pointer flex flex-col justify-between shadow-2xs ${
            currentTab === 'TERCEROS' ? 'border-indigo-500 ring-2 ring-indigo-500/20 bg-indigo-50/50' : 'border-slate-200 bg-white hover:border-indigo-300'
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-extrabold text-indigo-800 uppercase tracking-wider truncate">Terceros</span>
            <Users className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
          </div>
          <span className="text-base font-black text-indigo-900 font-mono leading-tight mt-0.5">{totalTerceros}</span>
        </div>

        <div 
          onClick={() => setCurrentTab('SOBRANTE')}
          title="Filtrar por Bienes Sobrantes (sin dueño / inventario)"
          className={`px-2.5 py-1.5 rounded-xl border transition-all cursor-pointer flex flex-col justify-between shadow-2xs ${
            currentTab === 'SOBRANTE' ? 'border-purple-500 ring-2 ring-purple-500/20 bg-purple-50/50' : 'border-slate-200 bg-white hover:border-purple-300'
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-extrabold text-purple-800 uppercase tracking-wider truncate">Sobrantes</span>
            <Tag className="w-3.5 h-3.5 text-purple-600 shrink-0" />
          </div>
          <span className="text-base font-black text-purple-900 font-mono leading-tight mt-0.5">{totalSobrantes}</span>
        </div>

        <div 
          onClick={() => setCurrentTab('FALTANTE')}
          title="Filtrar por Bienes Faltantes"
          className={`px-2.5 py-1.5 rounded-xl border transition-all cursor-pointer flex flex-col justify-between shadow-2xs ${
            currentTab === 'FALTANTE' ? 'border-rose-500 ring-2 ring-rose-500/20 bg-rose-50/50' : 'border-slate-200 bg-white hover:border-rose-300'
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-extrabold text-rose-800 uppercase tracking-wider truncate">Faltantes</span>
            <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
          </div>
          <span className="text-base font-black text-rose-900 font-mono leading-tight mt-0.5">{totalFaltantes}</span>
        </div>

        <div className="px-2.5 py-1.5 rounded-xl border border-teal-200 bg-teal-50/60 flex flex-col justify-between shadow-2xs col-span-2 sm:col-span-1">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-extrabold text-teal-800 uppercase tracking-wider truncate">Valor Libros</span>
            <span className="w-1.5 h-1.5 rounded-full bg-teal-600 shrink-0"></span>
          </div>
          <div className="flex items-baseline gap-1 mt-0.5 truncate">
            <span className="text-[11px] font-bold text-teal-700 font-mono">S/.</span>
            <span className="text-sm font-black text-slate-900 font-mono truncate">{formatCurrency(totalInversion)}</span>
          </div>
        </div>
      </div>

      {/* Barra de Búsqueda y Filtros */}
      <div className="flex flex-wrap items-center gap-1.5 bg-white p-2 rounded-xl border border-slate-200 shadow-2xs shrink-0">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[#00B0F0]" />
            <input
              type="text"
              placeholder="Buscar código, denominación, serie..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-8 pr-7 py-1 h-8 text-xs font-medium bg-slate-50 focus:bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-[#00B0F0] focus:ring-2 focus:ring-[#00B0F0]/20"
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

          <div className="relative">
            <select 
              value={filtroLocalidad} 
              onChange={e => setFiltroLocalidad(e.target.value)}
              className="appearance-none block w-full pl-2.5 pr-7 py-1 h-8 bg-slate-50 focus:bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-[#00B0F0]/20 focus:border-[#00B0F0] transition-all cursor-pointer" 
            >
              <option value="">Todas las localidades</option>
              {sortLocalidades(localidades).map(l => <option key={l.value} value={l.label}>{l.label}</option>)}
            </select>
            <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400 pointer-events-none" />
          </div>

          <div className="relative">
            <select 
              value={filtroSucursal} 
              onChange={e => setFiltroSucursal(e.target.value)}
              className="appearance-none block w-full pl-2.5 pr-7 py-1 h-8 bg-slate-50 focus:bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-[#00B0F0]/20 focus:border-[#00B0F0] transition-all cursor-pointer" 
            >
              <option value="">Todas las sucursales</option>
              {sucursales.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
            <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400 pointer-events-none" />
          </div>

          {/* Filtro de Estado */}
          <div className="relative">
            <select
              value={filtroEstado}
              onChange={(e) => setFiltroEstado(e.target.value)}
              title="Filtrar por Estado"
              className="appearance-none block w-full pl-2.5 pr-7 py-1 h-8 bg-slate-50 focus:bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-[#00B0F0]/20 focus:border-[#00B0F0] transition-all cursor-pointer"
            >
              <option value="">Todos los estados</option>
              {ESTADOS_INLINE.map(estado => <option key={estado} value={estado}>{estado}</option>)}
            </select>
            <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400 pointer-events-none" />
          </div>

          {/* Filtro de Año */}
          <div className="relative">
            <select
              value={filtroAnio}
              onChange={(e) => setFiltroAnio(e.target.value)}
              title="Filtrar por Año"
              className="appearance-none block w-full pl-2.5 pr-7 py-1 h-8 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all cursor-pointer"
            >
              <option value="">Todos los años</option>
              {aniosDisponibles.map(y => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
            <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400 pointer-events-none" />
          </div>

          {/* Filtro de Meses (Multiselección) */}
          <div className="relative" ref={monthDropdownRef}>
            <button
              type="button"
              onClick={() => setIsMonthOpen(!isMonthOpen)}
              title="Filtrar por Meses"
              className="h-8 min-w-[130px] flex items-center justify-between px-2.5 bg-white border border-slate-200 hover:border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all text-xs font-semibold text-slate-700 cursor-pointer gap-1.5"
            >
              <span className="flex items-center gap-1 truncate">
                <Calendar className="w-3.5 h-3.5 text-brand-500 shrink-0" />
                <span className="truncate">{monthButtonLabel}</span>
              </span>
              <div className="flex items-center gap-1 shrink-0">
                {filtroMeses.length > 0 && filtroMeses.length < MESES.length && (
                  <span className="text-[9.5px] text-brand-700 font-bold bg-brand-50 px-1.5 rounded-full border border-brand-200">
                    {filtroMeses.length}
                  </span>
                )}
                {filtroMeses.length > 0 && (
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      setFiltroMeses([]);
                    }}
                    className="p-0.5 rounded hover:bg-slate-200 text-slate-400 hover:text-slate-600 transition-colors"
                    title="Limpiar meses"
                  >
                    <X className="w-3 h-3" />
                  </span>
                )}
                <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform ${isMonthOpen ? 'rotate-180' : ''}`} />
              </div>
            </button>

            {isMonthOpen && (
              <div className="absolute right-0 z-50 w-56 mt-1 bg-white border border-slate-200 rounded-xl shadow-xl p-2.5 animate-fadeIn">
                <div className="flex items-center justify-between pb-2 mb-2 border-b border-slate-100">
                  <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-slate-700">
                    <input
                      type="checkbox"
                      checked={filtroMeses.length === MESES.length}
                      ref={el => {
                        if (el) el.indeterminate = filtroMeses.length > 0 && filtroMeses.length < MESES.length;
                      }}
                      onChange={handleToggleAllMonths}
                      className="w-3.5 h-3.5 rounded border-slate-300 text-brand-600 focus:ring-brand-500 cursor-pointer"
                    />
                    <span>Todos los meses</span>
                  </label>
                  {filtroMeses.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setFiltroMeses([])}
                      className="text-[10px] text-rose-600 hover:text-rose-700 font-semibold border-none bg-transparent cursor-pointer"
                    >
                      Limpiar
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-1 max-h-52 overflow-y-auto pr-0.5">
                  {mesesConConteo.map((m) => {
                    const isChecked = filtroMeses.includes(m.value);
                    return (
                      <label
                        key={m.value}
                        className={`flex items-center justify-between px-2 py-1 rounded-lg cursor-pointer text-[10.5px] font-medium transition-colors ${
                          isChecked
                            ? 'bg-brand-50 text-brand-700 font-bold border border-brand-200/60'
                            : 'text-slate-700 hover:bg-slate-50 border border-transparent'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 truncate">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => handleToggleMonth(m.value)}
                            className="w-3 h-3 rounded border-slate-300 text-brand-600 focus:ring-brand-500 cursor-pointer"
                          />
                          <span className="truncate">{m.label}</span>
                        </div>
                        {m.count > 0 && (
                          <span className={`text-[9px] px-1 py-0.2 rounded-full font-mono font-semibold ${isChecked ? 'bg-brand-100 text-brand-800' : 'text-slate-400 bg-slate-100'}`}>
                            {m.count}
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {(filtroLocalidad || filtroSucursal || filtroEstado || filtroAnio || filtroMeses.length > 0 || searchTerm || Object.values(colFilters).some(v => v?.length > 0)) && (
            <button
              type="button"
              onClick={() => {
                setFiltroLocalidad('');
                setFiltroSucursal('');
                setFiltroEstado('');
                setFiltroAnio('');
                setFiltroMeses([]);
                setSearchTerm('');
                setColFilters({});
                setSortConfig({ key: null, direction: null });
              }}
              title="Restablecer todos los filtros"
              className="h-8 px-2.5 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg text-rose-700 transition-all flex items-center gap-1 text-[11px] font-bold shadow-2xs cursor-pointer shrink-0"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Limpiar</span>
            </button>
          )}

          <div className="flex items-center px-2.5 py-1 rounded-lg bg-sky-50 text-[#0077b6] text-[11px] font-bold border border-sky-200 h-8 whitespace-nowrap ml-auto">
            <span>Mostrando <strong className="text-[#00509d] font-mono text-xs">{filteredAndSortedItems.length}</strong> de <strong className="text-[#00509d] font-mono text-xs">{rawUnifiedItems.length}</strong></span>
          </div>
      </div>

      {/* Alertas */}
      {success && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 p-2.5 rounded-xl flex items-center space-x-2 text-xs animate-fadeIn shrink-0">
          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          <span>¡Operación completada correctamente!</span>
        </div>
      )}
      {error && (
        <div className="bg-rose-50 border border-rose-200 text-rose-800 p-2.5 rounded-xl flex items-center space-x-2 text-xs animate-fadeIn shrink-0">
          <AlertCircle className="w-4 h-4 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      {/* Barra de Reasignación en Lote */}
      <BatchReassignBar
        selectedCount={selectedUids.size}
        totalFilteredCount={editableFilteredItems.length}
        selectedContexts={selectedContexts}
        onSelectAllFiltered={handleSelectAllFiltered}
        onClearSelection={() => setSelectedUids(new Set())}
        sucursales={sucursales}
        allPuestos={allPuestosCat}
        personal={personalCat}
        estados={ESTADOS_INLINE}
        onApply={handleApplyBatch}
        applying={batchApplying}
      />

      {/* Tabla Unificada de Inventario (Modelo Activos Fijos) */}
      <div className="glass-panel rounded-xl border border-slate-200 overflow-hidden w-full max-w-full flex-1 min-h-0 flex flex-col bg-white">
        <div className="records-scroll overflow-x-auto overflow-y-auto w-full flex-1 min-h-0" tabIndex={0} role="region" aria-label="Tabla de inventario">
          <table className="records-table records-table--inventory numeracion-propia w-full divide-y divide-slate-200 border-collapse">
            <thead className="sticky top-0 bg-[#00B0F0] text-white z-20 shadow-md">
              <tr>
                <th scope="col" className="px-2 py-1.5 text-center text-[10px] font-bold w-10">N°</th>
                <th scope="col" className="px-2 py-1.5 text-center w-8 min-w-[32px]">
                  <input
                    type="checkbox"
                    checked={
                      paginatedItems.some((it) => it._sourceTable === 'ACTIVO' || it._sourceTable === 'REGULARIZACION') &&
                      paginatedItems
                        .filter((it) => it._sourceTable === 'ACTIVO' || it._sourceTable === 'REGULARIZACION')
                        .every((it) => selectedUids.has(it._uid))
                    }
                    onChange={(e) => toggleSelectPage(e.target.checked)}
                    title="Seleccionar todos los de esta página"
                    className="rounded border-white/60 text-[#00509d] cursor-pointer h-3.5 w-3.5"
                  />
                </th>
                <th scope="col" className="px-2 py-1.5 text-center text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[105px] min-w-[105px]">
                  <ExcelHeaderFilter
                    title="Cód. Patrimonial"
                    columnKey="cod_patrimonial"
                    data={getFilterOptionsData('cod_patrimonial')}
                    selectedValues={colFilters.cod_patrimonial}
                    onFilterChange={(vals) => handleFilterChange('cod_patrimonial', vals)}
                    currentSort={sortConfig}
                    onSortChange={handleSortChange}
                    getValue={(item) => getColValue(item, 'cod_patrimonial')}
                  />
                </th>

                <th scope="col" className="px-2 py-1.5 text-center text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[130px] min-w-[130px]">
                  <div className="inline-flex flex-col items-start gap-0.5 min-w-[95px]">
                    <ExcelHeaderFilter
                      title="Documento"
                      className="w-full justify-between"
                      columnKey="n_doc"
                      data={getFilterOptionsData('n_doc')}
                      selectedValues={colFilters.n_doc}
                      onFilterChange={(vals) => handleFilterChange('n_doc', vals)}
                      currentSort={sortConfig}
                      onSortChange={handleSortChange}
                      getValue={(item) => getColValue(item, 'n_doc')}
                    />
                    <ExcelHeaderFilter
                      title="C. contable"
                      className="w-full justify-between"
                      columnKey="cuenta_contable"
                      data={getFilterOptionsData('cuenta_contable')}
                      selectedValues={colFilters.cuenta_contable}
                      onFilterChange={(vals) => handleFilterChange('cuenta_contable', vals)}
                      currentSort={sortConfig}
                      onSortChange={handleSortChange}
                      getValue={(item) => getColValue(item, 'cuenta_contable')}
                    />
                    <ExcelHeaderFilter
                      title="C. costo"
                      className="w-full justify-between"
                      columnKey="centro_costo"
                      data={getFilterOptionsData('centro_costo')}
                      selectedValues={colFilters.centro_costo}
                      onFilterChange={(vals) => handleFilterChange('centro_costo', vals)}
                      currentSort={sortConfig}
                      onSortChange={handleSortChange}
                      getValue={(item) => getColValue(item, 'centro_costo')}
                    />
                  </div>
                </th>

                <th scope="col" className="px-2 py-1.5 text-center text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[105px] min-w-[105px]">
                  <ExcelHeaderFilter
                    title="Fecha de ingreso"
                    columnKey="fecha_ingreso"
                    data={getFilterOptionsData('fecha_ingreso')}
                    selectedValues={colFilters.fecha_ingreso}
                    onFilterChange={(vals) => handleFilterChange('fecha_ingreso', vals)}
                    currentSort={sortConfig}
                    onSortChange={handleSortChange}
                    getValue={(item) => getColValue(item, 'fecha_ingreso')}
                  />
                </th>

                <th scope="col" className="px-2 py-1.5 text-center text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[130px] min-w-[130px]">
                  <div className="inline-flex flex-col items-start gap-0.5 min-w-[90px]">
                    <ExcelHeaderFilter
                      title="Sucursal"
                      className="w-full justify-between"
                      columnKey="ubicacion"
                      data={getFilterOptionsData('ubicacion')}
                      selectedValues={colFilters.ubicacion}
                      onFilterChange={(vals) => handleFilterChange('ubicacion', vals)}
                      currentSort={sortConfig}
                      onSortChange={handleSortChange}
                      getValue={(item) => getColValue(item, 'ubicacion')}
                    />
                    <ExcelHeaderFilter
                      title="Localidad"
                      className="w-full justify-between"
                      columnKey="localidad"
                      data={getFilterOptionsData('localidad')}
                      selectedValues={colFilters.localidad}
                      onFilterChange={(vals) => handleFilterChange('localidad', vals)}
                      currentSort={sortConfig}
                      onSortChange={handleSortChange}
                      getValue={(item) => getColValue(item, 'localidad')}
                    />
                    <ExcelHeaderFilter
                      title="Financiado"
                      className="w-full justify-between"
                      columnKey="fuente"
                      data={getFilterOptionsData('fuente')}
                      selectedValues={colFilters.fuente}
                      onFilterChange={(vals) => handleFilterChange('fuente', vals)}
                      currentSort={sortConfig}
                      onSortChange={handleSortChange}
                      getValue={(item) => getColValue(item, 'fuente')}
                    />
                  </div>
                </th>

                <th scope="col" className="px-2 py-1.5 text-left text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[180px] min-w-[180px]">
                  <div className="inline-flex flex-col items-start gap-0.5 min-w-[110px]">
                    <ExcelHeaderFilter
                      title="Denominación"
                      className="w-full justify-between"
                      columnKey="denominacion"
                      data={getFilterOptionsData('denominacion')}
                      selectedValues={colFilters.denominacion}
                      onFilterChange={(vals) => handleFilterChange('denominacion', vals)}
                      currentSort={sortConfig}
                      onSortChange={handleSortChange}
                      getValue={(item) => getColValue(item, 'denominacion')}
                    />
                    <ExcelHeaderFilter
                      title="Subcategoría"
                      className="w-full justify-between"
                      columnKey="subcategoria"
                      data={getFilterOptionsData('subcategoria')}
                      selectedValues={colFilters.subcategoria}
                      onFilterChange={(vals) => handleFilterChange('subcategoria', vals)}
                      currentSort={sortConfig}
                      onSortChange={handleSortChange}
                      getValue={(item) => getColValue(item, 'subcategoria')}
                    />
                    <ExcelHeaderFilter
                      title="Categoría"
                      className="w-full justify-between"
                      columnKey="categoria"
                      data={getFilterOptionsData('categoria')}
                      selectedValues={colFilters.categoria}
                      onFilterChange={(vals) => handleFilterChange('categoria', vals)}
                      currentSort={sortConfig}
                      onSortChange={handleSortChange}
                      getValue={(item) => getColValue(item, 'categoria')}
                    />
                    <ExcelHeaderFilter
                      title="N° Acta"
                      className="w-full justify-between"
                      columnKey="n_acta"
                      data={getFilterOptionsData('n_acta')}
                      selectedValues={colFilters.n_acta}
                      onFilterChange={(vals) => handleFilterChange('n_acta', vals)}
                      currentSort={sortConfig}
                      onSortChange={handleSortChange}
                      getValue={(item) => getColValue(item, 'n_acta')}
                    />
                  </div>
                </th>

                <th scope="col" className="px-2 py-1.5 text-left text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[140px] min-w-[140px]">
                  <ExcelHeaderFilter
                    title="Características"
                    columnKey="marca"
                    data={getFilterOptionsData('marca')}
                    selectedValues={colFilters.marca}
                    onFilterChange={(vals) => handleFilterChange('marca', vals)}
                    currentSort={sortConfig}
                    onSortChange={handleSortChange}
                    getValue={(item) => getColValue(item, 'marca')}
                  />
                </th>

                <th scope="col" className="px-2 py-1.5 text-left text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[150px] min-w-[150px]">
                  <ExcelHeaderFilter
                    title="Especificaciones"
                    columnKey="placa"
                    data={getFilterOptionsData('placa')}
                    selectedValues={colFilters.placa}
                    onFilterChange={(vals) => handleFilterChange('placa', vals)}
                    currentSort={sortConfig}
                    onSortChange={handleSortChange}
                    getValue={(item) => getColValue(item, 'placa')}
                  />
                </th>

                <th scope="col" className="px-2 py-1.5 text-center text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[95px] min-w-[95px]">
                  <ExcelHeaderFilter
                    title="Estado"
                    columnKey="estado"
                    data={getFilterOptionsData('estado')}
                    selectedValues={colFilters.estado}
                    onFilterChange={(vals) => handleFilterChange('estado', vals)}
                    currentSort={sortConfig}
                    onSortChange={handleSortChange}
                    getValue={(item) => getColValue(item, 'estado')}
                  />
                </th>

                <th scope="col" className="px-2 py-1.5 text-center text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[100px] min-w-[100px]">
                  <ExcelHeaderFilter
                    title="Valor libros"
                    columnKey="valor_en_libros"
                    data={getFilterOptionsData('valor_en_libros')}
                    selectedValues={colFilters.valor_en_libros}
                    onFilterChange={(vals) => handleFilterChange('valor_en_libros', vals)}
                    currentSort={sortConfig}
                    onSortChange={handleSortChange}
                    getValue={(item) => String(getColValue(item, 'valor_en_libros'))}
                  />
                </th>

                <th scope="col" className="px-2 py-1.5 text-center text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[100px] min-w-[100px]">
                  <ExcelHeaderFilter
                    title="Valor neto"
                    columnKey="valor_neto"
                    data={getFilterOptionsData('valor_neto')}
                    selectedValues={colFilters.valor_neto}
                    onFilterChange={(vals) => handleFilterChange('valor_neto', vals)}
                    currentSort={sortConfig}
                    onSortChange={handleSortChange}
                    getValue={(item) => String(getColValue(item, 'valor_neto'))}
                  />
                </th>

                <th scope="col" className="px-2 py-1.5 text-left text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[150px] min-w-[150px]">
                  <div className="inline-flex flex-col items-start gap-0.5 min-w-[95px]">
                    <ExcelHeaderFilter
                      title="Responsable"
                      className="w-full justify-between"
                      columnKey="responsable"
                      data={getFilterOptionsData('responsable')}
                      selectedValues={colFilters.responsable}
                      onFilterChange={(vals) => handleFilterChange('responsable', vals)}
                      currentSort={sortConfig}
                      onSortChange={handleSortChange}
                      getValue={(item) => getColValue(item, 'responsable')}
                    />
                    <ExcelHeaderFilter
                      title="Puesto"
                      className="w-full justify-between"
                      columnKey="puesto"
                      data={getFilterOptionsData('puesto')}
                      selectedValues={colFilters.puesto}
                      onFilterChange={(vals) => handleFilterChange('puesto', vals)}
                      currentSort={sortConfig}
                      onSortChange={handleSortChange}
                      getValue={(item) => getColValue(item, 'puesto')}
                    />
                  </div>
                </th>

                <th scope="col" className="px-2 py-1.5 text-center text-[0.625rem] font-bold text-white uppercase">Verificación</th>
                <th scope="col" className="px-2 py-1.5 text-left text-[0.625rem] font-bold text-white uppercase min-w-[160px]">Observaciones de inventario</th>
                <th scope="col" className="px-2 py-1.5 text-center text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[110px] min-w-[110px]">
                  Gestión
                </th>
              </tr>
            </thead>

            <tbody className="bg-white divide-y divide-slate-100 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={16} className="px-5 py-12 text-center text-slate-400">
                    <div className="flex flex-col items-center justify-center space-y-2">
                      <div className="w-8 h-8 border-4 border-brand-500 border-t-transparent rounded-full animate-spin"></div>
                      <span className="text-xs font-semibold">Cargando inventario general de bienes...</span>
                    </div>
                  </td>
                </tr>
              ) : filteredAndSortedItems.length === 0 ? (
                <tr>
                  <td colSpan={16} className="px-5 py-12 text-center text-slate-400">
                    <div className="flex flex-col items-center justify-center space-y-2">
                      <Package className="w-10 h-10 text-slate-300" />
                      <span className="text-sm font-semibold">No se encontraron bienes en el inventario.</span>
                      <span className="text-xs text-slate-400">Prueba ajustando los filtros de búsqueda o registra uno nuevo.</span>
                    </div>
                  </td>
                </tr>
              ) : (
                paginatedItems.map((item, idx) => {
                  let origenBadge = '';
                  if (item.tipo_origen === 'OBRA EN CURSO') {
                    origenBadge = '<span class="inline-block mt-0.5 px-1 py-0.2 text-[8px] font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded">OBRA</span>';
                  } else if (item.tipo_origen === 'CONCILIACIÓN') {
                    origenBadge = '<span class="inline-block mt-0.5 px-1 py-0.2 text-[8px] font-bold text-sky-700 bg-sky-50 border border-sky-200 rounded">CONCILIACIÓN</span>';
                  } else if (item.tipo_origen === 'INCORPORACIÓN') {
                    origenBadge = '<span class="inline-block mt-0.5 px-1 py-0.2 text-[8px] font-bold text-purple-700 bg-purple-50 border border-purple-200 rounded">INCORP.</span>';
                  } else if (item.tipo_origen === 'BIEN DE TERCEROS') {
                    origenBadge = '<span class="inline-block mt-0.5 px-1 py-0.2 text-[8px] font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 rounded">TERCERO</span>';
                  } else if (item.tipo_origen === 'SOBRANTE') {
                    origenBadge = '<span class="inline-block mt-0.5 px-1 py-0.2 text-[8px] font-bold text-purple-700 bg-purple-50 border border-purple-200 rounded">SOBRANTE</span>';
                  } else if (item.tipo_origen === 'FALTANTE' || item.estado_activo === 'FALTANTE') {
                    origenBadge = '<span class="inline-block mt-0.5 px-1 py-0.2 text-[8px] font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded">FALTANTE</span>';
                  } else if (item.tipo_origen === 'BIEN DE CONTROL') {
                    origenBadge = '<span class="inline-block mt-0.5 px-1 py-0.2 text-[8px] font-bold text-slate-700 bg-slate-100 border border-slate-300 rounded">CONTROL</span>';
                  } else {
                    origenBadge = '<span class="inline-block mt-0.5 px-1 py-0.2 text-[8px] font-bold text-blue-700 bg-blue-50 border border-blue-200 rounded">ACTIVO FIJO</span>';
                  }

                  const docStr = item.n_doc ? (item.documento_tipo === 'COMPRA' ? `OC-${item.n_doc}` : item.documento_tipo === 'OBRA' ? `OC-${item.n_doc}` : item.documento_tipo === 'INCORPORACION' ? `INC-${item.n_doc}` : item.n_doc) : '—';
                  const isEditableSource = item._sourceTable === 'ACTIVO' || item._sourceTable === 'REGULARIZACION';
                  const canEditCharacteristics = isEditableSource || item._sourceTable === 'INVENTARIO_FISICO' || item._sourceTable === 'BIENES_TERCEROS';
                  const isSelected = Boolean(item._uid && selectedUids.has(item._uid));
                  const isInline = Boolean(inlineEdit && inlineEdit._uid === item._uid);
                  const inlineCtx = Number(inlineEdit?.id_sucursal || item.id_sucursal) === 1 ? 'SEDE_CENTRAL' : 'UNIDAD_OPERATIVA';
                  const inlineUnidades = isInline
                    ? Array.from(new Set(allPuestosCat.filter(p => p.tipo_contexto === inlineCtx && p.departamento).map(p => p.departamento))).sort((a, b) => a.localeCompare(b))
                    : [];
                  const inlinePuestos = isInline
                    ? allPuestosCat.filter(p => p.tipo_contexto === inlineCtx && (!inlineEdit.unidad || p.departamento === inlineEdit.unidad))
                    : [];

                  return (
                    <tr key={item._uid || `${item.cod_patrimonial}_${idx}`} className={`${isInline ? 'bg-amber-50/80' : isSelected ? 'bg-sky-50/70' : (idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/60')} hover:bg-blue-50/75 transition-colors duration-150 text-slate-700`}>
                      <td className="px-2 py-1 text-center font-bold text-slate-500">{(pageSize === 0 ? 0 : (safePage - 1) * pageSize) + idx + 1}</td>
                      {/* Checkbox */}
                      <td className="px-2 py-1 text-center align-middle">
                        {isEditableSource ? (
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelectRow(item._uid)}
                            className="rounded border-slate-300 text-[#00509d] cursor-pointer h-3.5 w-3.5"
                          />
                        ) : (
                          <span className="text-slate-300 text-[10px]" title="Registro legado">—</span>
                        )}
                      </td>
                      {/* Código Patrimonial */}
                      <td className="px-2 py-1 whitespace-nowrap text-center align-middle">
                        <span className="inline-flex items-center px-1.5 py-0.2 rounded text-[10px] font-mono font-bold bg-blue-50 text-[#00509d] border border-blue-200">
                          {item.cod_patrimonial}
                        </span>
                        <div dangerouslySetInnerHTML={{ __html: origenBadge }} />
                      </td>

                      {/* Documento / C.Contable / C.Costo */}
                      <td className="px-2 py-1 whitespace-nowrap text-center align-middle">
                        <div className="font-extrabold text-slate-800 text-[10.5px] font-mono leading-tight">
                          {docStr}
                        </div>
                        <div className="text-[10px] text-[#0077b6] font-mono font-extrabold mt-0.5 leading-tight">
                          {item.cuenta_contable || '—'}
                        </div>
                        <div className="text-[9.5px] text-slate-500 font-mono mt-0.5 leading-tight">
                          {item.centro_costo || '—'}
                        </div>
                      </td>

                      {/* Fechas */}
                      <td className="px-2 py-1 whitespace-nowrap text-center align-middle text-[10px]">
                        <p className="text-slate-700 font-medium leading-tight">
                          Ingreso: <span className="text-slate-500 font-normal">{formatDate(getFechaIngresoInventario(item))}</span>
                        </p>
                        <p className="text-slate-700 font-medium leading-tight mt-0.5">
                          Alta: <span className="text-slate-500 font-normal">{formatDate(item.fecha_alta)}</span>
                        </p>
                        {item.fecha_asignacion && (
                          <p className="text-slate-700 font-medium leading-tight mt-0.5">
                            Asig.: <span className="text-slate-500 font-normal">{formatDate(item.fecha_asignacion)}</span>
                          </p>
                        )}
                      </td>

                      {/* Ubicación / Financiado */}
                      <td className="px-2 py-1 whitespace-nowrap text-center align-middle">
                        {isInline && isEditableSource ? (
                          <select
                            value={inlineEdit.id_sucursal}
                            onChange={(e) => {
                              const newSuc = e.target.value;
                              const newCtx = Number(newSuc) === 1 ? 'SEDE_CENTRAL' : 'UNIDAD_OPERATIVA';
                              const oldP = allPuestosCat.find(p => String(p.value) === String(inlineEdit.puesto_id));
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
                        ) : (
                          <>
                            <div className="font-bold text-slate-800 text-[10.5px] leading-tight">
                              {item.sucursal || '—'}
                            </div>
                            {item.localidad && (
                              <div className="text-[9px] text-slate-500 font-medium mt-0.5">
                                ({item.localidad})
                              </div>
                            )}
                            {getFinanciadoText(item) && (
                              <div className="text-[8.5px] text-slate-400 italic font-medium mt-0.5">
                                {getFinanciadoText(item)}
                              </div>
                            )}
                          </>
                        )}
                      </td>

                      {/* Denominación / Subcategoría / Categoría / Acta */}
                      <td className="px-2.5 py-1 min-w-[180px] align-middle">
                        <div className="text-[11px] font-bold text-slate-900 leading-tight">
                          {item.denominacion}
                        </div>
                        {item.subcategoria && item.subcategoria !== '—' && (
                          <div className="inventory-classification text-brand-700 italic mt-0.5">{item.subcategoria}</div>
                        )}
                        {item.categoria && item.categoria !== '—' && (
                          <div className="inventory-classification text-slate-600 mt-0.5">{item.categoria}</div>
                        )}
                        {item.n_acta && (
                          <div className="text-[9px] text-amber-600 font-mono font-semibold mt-0.5">
                            N° Acta {item.n_acta}
                          </div>
                        )}
                      </td>

                      {/* Características */}
                      <td className="px-2 py-1 text-[10px] min-w-[130px] text-slate-600 leading-tight align-middle">
                        {isInline ? <CaracteristicasFila values={inlineEdit} onChange={changeInlineField} disabled={inlineSaving} /> : (
                          <div className="space-y-0.5">
                          <div className="truncate"><span className="font-semibold text-slate-400">Marca:</span> <span className="text-slate-800 font-medium">{item.marca || 'S/M'}</span></div>
                          <div className="truncate"><span className="font-semibold text-slate-400">Modelo:</span> <span className="text-slate-700">{item.modelo || '—'}</span></div>
                          <div className="truncate"><span className="font-semibold text-slate-400">Serie:</span> <span className="text-slate-800 font-mono">{item.numero_serie || 'S/S'}</span>{item.color ? ` · ${item.color}` : ''}</div>
                          </div>
                        )}
                      </td>

                      {/* Especificaciones */}
                      <td className="px-2 py-1 text-[10px] min-w-[140px] leading-tight align-middle">
                        {isInline ? <EspecificacionesFila values={inlineEdit} onChange={changeInlineField} disabled={inlineSaving} /> : item.placa ? (
                          <div className="space-y-0.5 text-slate-600">
                            <div><span className="font-semibold text-slate-400">Placa:</span> <span className="font-extrabold font-mono text-slate-900 bg-amber-100/80 px-1 py-0.2 rounded text-[10px]">{item.placa}</span></div>
                            <div className="truncate"><span className="font-semibold text-slate-400">Mot:</span> <span className="text-slate-800 font-mono">{item.nro_motor || item.num_motor || '—'}</span></div>
                            {getItemSpecifications(item) && (
                              <div className="whitespace-pre-wrap break-words text-slate-800">{getItemSpecifications(item)}</div>
                            )}
                          </div>
                        ) : (
                          <div className="text-slate-600 line-clamp-2">
                            <span className="whitespace-pre-wrap break-words text-slate-800 font-medium">
                              {getItemSpecifications(item) || '—'}
                            </span>
                          </div>
                        )}
                      </td>

                      {/* Estado */}
                      <td className="px-2 py-1 whitespace-nowrap text-center align-middle">
                        {isInline && isEditableSource ? (
                          <select
                            value={inlineEdit.estado_activo}
                            onChange={(e) => setInlineEdit(prev => ({ ...prev, estado_activo: e.target.value }))}
                            className="h-7 px-1 text-[10.5px] font-bold bg-white border border-amber-400 rounded-md focus:outline-none"
                          >
                            {!ESTADOS_INLINE.includes(inlineEdit.estado_activo) && <option value={inlineEdit.estado_activo}>{inlineEdit.estado_activo}</option>}
                            {ESTADOS_INLINE.map(est => <option key={est} value={est}>{est}</option>)}
                          </select>
                        ) : (
                          getEstadoBadge(item.estado_activo)
                        )}
                      </td>

                      {/* Valor Libros */}
                      <td className="px-2 py-1 whitespace-nowrap text-[10px] font-medium text-slate-600 align-middle text-right font-mono">
                        S/. {formatCurrency(item.valor_en_libros)}
                      </td>

                      {/* Valor Neto */}
                      <td className="px-2 py-1 whitespace-nowrap text-[10.5px] font-bold text-emerald-700 align-middle text-right font-mono">
                        S/. {formatCurrency((Number(item.valor_en_libros) || 0) - (Number(item.depreciacion_acumulada) || 0))}
                      </td>

                      {/* Responsable */}
                      <td className="px-2 py-1 min-w-[165px] align-middle">
                        {isInline && isEditableSource ? (
                          <div className="space-y-1">
                            {esObraEnCurso(item) && <div className="text-[10px] font-bold text-sky-700">Custodio de la obra</div>}
                            <select
                              value={inlineEdit.cod_personal}
                              onChange={(e) => setInlineEdit(prev => ({ ...prev, cod_personal: e.target.value }))}
                              className="w-full h-6 px-1 text-[10px] font-bold bg-white border border-amber-400 rounded focus:outline-none"
                            >
                              <option value="">Sin asignar</option>
                              {personalCat.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
                            </select>
                            <select
                              value={inlineEdit.unidad}
                              onChange={(e) => setInlineEdit(prev => ({ ...prev, unidad: e.target.value, puesto_id: '' }))}
                              className="w-full h-6 px-1 text-[9.5px] font-semibold bg-white border border-amber-300 rounded focus:outline-none"
                            >
                              <option value="">Unidad orgánica...</option>
                              {inlineUnidades.map(u => <option key={u} value={u}>{u}</option>)}
                            </select>
                            <select
                              value={inlineEdit.puesto_id}
                              onChange={(e) => {
                                const val = e.target.value;
                                const pObj = allPuestosCat.find(p => String(p.value) === String(val));
                                setInlineEdit(prev => ({
                                  ...prev,
                                  puesto_id: val,
                                  unidad: pObj?.departamento || prev.unidad,
                                }));
                              }}
                              className="w-full h-6 px-1 text-[9.5px] font-semibold bg-white border border-amber-300 rounded focus:outline-none"
                            >
                              <option value="">Puesto...</option>
                              {inlinePuestos.map(p => <option key={p.value} value={p.value}>{inlineEdit.unidad ? p.label : `${p.departamento} · ${p.label}`}</option>)}
                            </select>
                          </div>
                        ) : (
                          <>
                            <div className="inventory-row-detail font-semibold text-slate-800">
                              {responsableInventario(item)}
                            </div>
                            {esObraEnCurso(item) && custodioObra(item) && (
                              <div className="text-[9px] text-slate-500">Responsable institucional: {item.responsable_institucional || 'OAD'}</div>
                            )}
                            {(item.puesto || item.unidad) && (
                              <div
                                className="inventory-row-detail text-slate-600 font-medium mt-0.5"
                                title={formatUnidadPuesto(item)}
                              >
                                {formatUnidadPuesto(item)}
                              </div>
                            )}
                          </>
                        )}
                      </td>

                      <td className="px-2 py-1 text-center align-middle"><input type="checkbox" checked={Boolean(item.verificado)} readOnly aria-label="Verificado en campo" /></td>
                      <td className="px-2 py-1 text-[10px] align-middle">{item.observaciones_inventario || '—'}</td>
                      {/* Gestión */}
                      <td className="px-1 py-1 whitespace-nowrap text-center align-middle text-xs">
                        {isInline ? (
                          <div className="flex items-center justify-center space-x-1">
                            <button
                              type="button"
                              disabled={inlineSaving}
                              onClick={saveInlineEdit}
                              title="Guardar cambios rápidos"
                              className="h-7 px-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg inline-flex items-center gap-1 text-[10px] font-bold cursor-pointer"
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
                        ) : (
                        <div className="flex items-center justify-center space-x-1">
                          {canEditCharacteristics && (
                            <button
                              type="button"
                              disabled={inlineSaving}
                              onClick={() => startInlineEdit(item)}
                              title="Edición rápida en fila"
                              aria-label={`Editar en fila ${item.cod_patrimonial}`}
                              className="h-7 w-7 bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-700 rounded-lg transition-all active:scale-95 inline-flex items-center justify-center shadow-xs cursor-pointer"
                            >
                              <SlidersHorizontal className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            onClick={() => generateFichaPDF(item)}
                            title="Descargar Ficha Técnica Oficial (PDF)"
                            className="h-7 w-7 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-emerald-600 hover:text-emerald-700 rounded-lg transition-all active:scale-95 inline-flex items-center justify-center shadow-xs cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>

                          {(item.raw_sobrante || item.raw_faltante) && (
                            <>
                              <button
                                onClick={() => handleOpenEdit(item)}
                                title="Editar Conciliación de Inventario"
                                className="h-7 w-7 bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-600 rounded-lg transition-all active:scale-95 inline-flex items-center justify-center shadow-xs cursor-pointer"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                onClick={() => handleDelete(item.cod_patrimonial)}
                                title="Eliminar Registro de Conciliación"
                                className="h-7 w-7 bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-600 rounded-lg transition-all active:scale-95 inline-flex items-center justify-center shadow-xs cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        {/* Barra de paginación rápida (los KPIs y Excel/PDF operan sobre el 100% de registros filtrados) */}
        {filteredAndSortedItems.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-slate-50 border-t border-slate-200 text-[11px] text-slate-600 shrink-0">
            <div className="flex items-center gap-2">
              <span>
                Mostrando{' '}
                <strong className="font-mono text-slate-900">
                  {pageSize === 0 ? 1 : (safePage - 1) * pageSize + 1}–
                  {pageSize === 0 ? filteredAndSortedItems.length : Math.min(safePage * pageSize, filteredAndSortedItems.length)}
                </strong>{' '}
                de <strong className="font-mono text-slate-900">{filteredAndSortedItems.length}</strong> registros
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

      {/* MODAL DE REGISTRO / EDICIÓN DE FALTANTE O SOBRANTE */}
      <Modal open={showModal} onClose={() => setShowModal(false)} maxWidth="520px">
        <div className="p-6 flex flex-col h-full overflow-hidden">
          <div className="flex items-center justify-between pb-4 border-b border-slate-100 shrink-0">
            <div>
              <h3 className="text-lg font-bold text-slate-900">
                {isEditMode ? 'Editar Registro de Inventario' : 'Registrar Conciliación de Inventario'}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Ingresa los datos del faltante o sobrante del relevamiento físico.
              </p>
            </div>
            <button
              onClick={() => setShowModal(false)}
              className="p-1 text-slate-400 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto pr-1 py-4 space-y-4">
            {modalError && (
              <div className="bg-rose-50 border border-rose-200 text-rose-800 text-xs p-3 rounded-xl flex items-center space-x-2 animate-fadeIn">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{modalError}</span>
              </div>
            )}

            {/* Selector de Tipo: FALTANTE vs SOBRANTE */}
            <div>
              <label className="field-label">Tipo de Conciliación</label>
              <div className="grid grid-cols-2 gap-3 mt-1">
                <button
                  type="button"
                  disabled={isEditMode}
                  onClick={() => handleTypeChange('FALTANTE')}
                  className={`flex items-center justify-center space-x-2 py-2.5 px-3 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                    form.tipo === 'FALTANTE'
                      ? 'bg-rose-50 border-rose-500 text-rose-700 shadow-sm'
                      : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <AlertCircle className="w-4 h-4 text-rose-500" />
                  <span>BIEN FALTANTE</span>
                </button>
                <button
                  type="button"
                  disabled={isEditMode}
                  onClick={() => handleTypeChange('SOBRANTE')}
                  className={`flex items-center justify-center space-x-2 py-2.5 px-3 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                    form.tipo === 'SOBRANTE'
                      ? 'bg-purple-50 border-purple-500 text-purple-700 shadow-sm'
                      : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <Tag className="w-4 h-4 text-purple-500" />
                  <span>BIEN SOBRANTE</span>
                </button>
              </div>
            </div>

            {/* Campos condicionales según FALTANTE o SOBRANTE */}
            {form.tipo === 'FALTANTE' ? (
              <div>
                <label className="field-label">Seleccionar Activo que Falta</label>
                <SearchableSelect
                  disabled={isEditMode}
                  options={(propActivos || activosList).map(a => ({
                    value: a.cod_patrimonial,
                    label: `${a.cod_patrimonial} - ${a.denominacion || ''} (${a.marca || ''} ${a.modelo || ''})`
                  }))}
                  value={form.cod_patrimonial}
                  onChange={handleActivoSelect}
                  placeholder="Buscar activo registrado..."
                />
              </div>
            ) : (
              <div className="space-y-4">
                <div>
                  <label className="field-label">Subcategoría del Sobrante</label>
                  <SearchableSelect
                    disabled={isEditMode}
                    options={subcategorias.map(s => ({
                      value: s.value,
                      label: `${s.categoria} > ${s.label}`
                    }))}
                    value={form.cod_categoria}
                    onChange={handleCategorySelect}
                    placeholder="Seleccionar subcategoría..."
                  />
                </div>
                <div>
                  <label className="field-label">Código Asignado (Sobrante)</label>
                  <input
                    type="text"
                    disabled={isEditMode}
                    value={form.cod_patrimonial}
                    onChange={(e) => setForm(p => ({ ...p, cod_patrimonial: e.target.value }))}
                    placeholder="Autogenerado al elegir subcategoría..."
                    className="field-input font-mono bg-slate-50 text-slate-700 font-bold"
                  />
                </div>
              </div>
            )}

            {/* Características del Bien */}
            <div className="space-y-3 pt-2">
              <span className="text-xs font-extrabold text-slate-800 uppercase tracking-wider block">Características del Bien</span>

              <div>
                <label className="field-label">Denominación</label>
                <input
                  type="text"
                  required
                  disabled={form.tipo === 'FALTANTE' && !isEditMode}
                  value={form.denominacion}
                  onChange={(e) => setForm(p => ({ ...p, denominacion: e.target.value }))}
                  placeholder="Ej: LAPTOP LENOVO THINKPAD"
                  className={`field-input ${form.tipo === 'FALTANTE' && !isEditMode ? 'bg-slate-50 text-slate-500' : ''}`}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="field-label">Marca</label>
                  <input
                    type="text"
                    disabled={form.tipo === 'FALTANTE' && !isEditMode}
                    value={form.marca}
                    onChange={(e) => setForm(p => ({ ...p, marca: e.target.value }))}
                    placeholder="Ej: LENOVO"
                    className={`field-input ${form.tipo === 'FALTANTE' && !isEditMode ? 'bg-slate-50 text-slate-500' : ''}`}
                  />
                </div>
                <div>
                  <label className="field-label">Modelo</label>
                  <input
                    type="text"
                    disabled={form.tipo === 'FALTANTE' && !isEditMode}
                    value={form.modelo}
                    onChange={(e) => setForm(p => ({ ...p, modelo: e.target.value }))}
                    placeholder="Ej: THINKPAD E14"
                    className={`field-input ${form.tipo === 'FALTANTE' && !isEditMode ? 'bg-slate-50 text-slate-500' : ''}`}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="field-label">Número de Serie</label>
                  <input
                    type="text"
                    disabled={form.tipo === 'FALTANTE' && !isEditMode}
                    value={form.numero_serie}
                    onChange={(e) => setForm(p => ({ ...p, numero_serie: e.target.value }))}
                    placeholder="Ej: PF3XG82Y"
                    className={`field-input ${form.tipo === 'FALTANTE' && !isEditMode ? 'bg-slate-50 text-slate-500' : ''}`}
                  />
                </div>
                <div>
                  <label className="field-label">Color</label>
                  <input
                    type="text"
                    disabled={form.tipo === 'FALTANTE' && !isEditMode}
                    value={form.color}
                    onChange={(e) => setForm(p => ({ ...p, color: e.target.value }))}
                    placeholder="Ej: NEGRO"
                    className={`field-input ${form.tipo === 'FALTANTE' && !isEditMode ? 'bg-slate-50 text-slate-500' : ''}`}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="field-label">Localidad</label>
                  <select
                    disabled={form.tipo === 'FALTANTE' && !isEditMode}
                    value={form.localidad}
                    onChange={(e) => setForm(p => ({ ...p, localidad: e.target.value }))}
                    className={`field-input ${form.tipo === 'FALTANTE' && !isEditMode ? 'bg-slate-50 text-slate-500' : ''} cursor-pointer`}
                  >
                    <option value="">Seleccionar localidad...</option>
                    {sortLocalidades(localidades).map(l => <option key={l.value} value={l.label}>{l.label}</option>)}
                  </select>
                </div>
                <div>
                  <label className="field-label">Sucursal</label>
                  <select
                    disabled={form.tipo === 'FALTANTE' && !isEditMode}
                    value={form.id_sucursal}
                    onChange={(e) => setForm(p => ({ ...p, id_sucursal: e.target.value ? Number(e.target.value) : '' }))}
                    className={`field-input ${form.tipo === 'FALTANTE' && !isEditMode ? 'bg-slate-50 text-slate-500' : ''} cursor-pointer`}
                  >
                    <option value="">Seleccionar sucursal...</option>
                    {sucursales.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                  </select>
                </div>
              </div>

              <div>
                <label className="field-label">Características / Accesorios</label>
                <textarea
                  rows="2"
                  disabled={form.tipo === 'FALTANTE' && !isEditMode}
                  value={form.caracteristicas_accesorios}
                  onChange={(e) => setForm(p => ({ ...p, caracteristicas_accesorios: e.target.value }))}
                  placeholder="Características físicas o accesorios..."
                  className={`field-input resize-none py-2 ${form.tipo === 'FALTANTE' && !isEditMode ? 'bg-slate-50 text-slate-500' : ''}`}
                />
              </div>

              <div>
                <label className="field-label">Observaciones de Inventario</label>
                <textarea
                  rows="2"
                  value={form.observaciones}
                  onChange={(e) => setForm(p => ({ ...p, observaciones: e.target.value }))}
                  placeholder="Detalles de la conciliación física..."
                  className="field-input resize-none py-2"
                />
              </div>
            </div>

            {/* Acciones */}
            <div className="flex justify-end space-x-3 pt-4 border-t border-slate-100 shrink-0">
              <button
                type="button"
                disabled={modalLoading}
                onClick={() => setShowModal(false)}
                className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-all disabled:opacity-60 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={modalLoading}
                className="px-5 py-2.5 bg-[#00509d] hover:bg-[#003f7e] text-white rounded-xl text-xs font-bold transition-all shadow-md active:scale-95 disabled:opacity-60 flex items-center space-x-1 cursor-pointer"
              >
                {modalLoading && <span className="h-3 w-3 border-2 border-white border-t-transparent rounded-full animate-spin mr-1"></span>}
                <span>{isEditMode ? 'Guardar Cambios' : 'Confirmar Registro'}</span>
              </button>
            </div>
          </form>
        </div>
      </Modal>

      <ImportarCambiosCampoModal
        open={showImportModal}
        onClose={() => setShowImportModal(false)}
        onSuccess={async () => {
          await loadData();
          if (onDataChanged) await onDataChanged();
        }}
      />
    </div>
  );
}
