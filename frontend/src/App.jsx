import React, { useState, useEffect, useRef, useMemo } from 'react';
import { 
  ClipboardList, FolderOpen, PlusCircle, Smartphone, Car, ShieldCheck, 
  RefreshCw, LayoutDashboard, LogOut, Mail, Lock, AlertCircle,
  ClipboardCheck, Users, Hammer, Coins, FileSpreadsheet, FileText, ArrowLeftRight,
  ChevronDown, Menu, X, ExternalLink, Package, HardHat, Scale, Layers
} from 'lucide-react';

import Filters from './components/Filters';
import ActivosTable from './components/ActivosTable';
import ActivoForm from './components/ActivoForm';
import Modal from './components/Modal';
import ModuleHeader, { HEADER_BTN } from './components/ModuleHeader';
import {
  fetchActivos, getDashboardUrl, compareActivosHierarchical,
  loginUser, logoutUser, isTokenValid, getTokenRemainingMs,
  verifySession, refreshSessionToken, matchesMultiWordSearch, normSearch
} from './utils/api';
import { generateStandardPDF } from './utils/pdfExportHelper';
import { responsableVisible, custodioObra } from './utils/responsabilidad';

// Importación directa de módulos para navegación instantánea y sin fallos de carga diferida
import SyncPanel from './components/SyncPanel';
import DocumentosPanel from './components/DocumentosPanel';
import CelularesModule from './components/CelularesModule';
import SoatModule from './components/SoatModule';
import VehiculosModule from './components/VehiculosModule';
import AdminDashboard from './components/AdminDashboard';
import InventarioFisicoPanel from './components/InventarioFisicoPanel';
import RegularizacionPanel from './components/RegularizacionPanel';
import ReporteContable from './components/ReporteContable';
import SalidaBienesPanel from './components/SalidaBienesPanel';
import TransferenciasPanel from './components/TransferenciasPanel';
import UsuarioPanel from './components/UsuarioPanel';
import ReporteRegulatorio from './components/ReporteRegulatorio';

class ModuleErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }
  componentDidCatch(error, errorInfo) {
    console.error('Error en módulo:', error, errorInfo);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="bg-rose-50 border border-rose-200 text-rose-800 p-6 rounded-2xl max-w-xl mx-auto my-8 text-center space-y-3">
          <AlertCircle className="w-8 h-8 text-rose-600 mx-auto" />
          <h3 className="text-base font-extrabold">Error al cargar la pestaña</h3>
          <p className="text-xs text-rose-700">{this.state.error?.message || 'Se produjo un error inesperado al mostrar este módulo.'}</p>
          <button
            type="button"
            onClick={() => {
              this.setState({ hasError: false, error: null });
              window.location.reload();
            }}
            className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-xl cursor-pointer border-none"
          >
            Recargar Módulo
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}


// Componente de Login alineado al diseño del prototipo con autenticación en Backend
function Login({ onLogin, expiredNotice, onClearNotice }) {
  const [email, setEmail] = useState('eps.patrimonio@gmail.com');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (onClearNotice) onClearNotice();
    setLoading(true);
    try {
      await loginUser(email, password);
      onLogin();
    } catch (err) {
      setError(err.message || 'Clave de seguridad o correo incorrectos.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen app-shell flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl p-7 sm:p-8 max-w-md w-full shadow-xl shadow-slate-200/70 border border-slate-200/80 text-center animate-fadeIn">
        {/* Logo */}
        <div className="flex justify-center mb-4">
          <div className="relative">
            <img src="/logo.jpg" alt="Logo EPS Selva Central" className="w-24 h-24 object-contain rounded-xl p-1 bg-white ring-1 ring-slate-200 shadow-sm" />
            <div className="absolute -right-2 -bottom-2 h-9 w-9 rounded-xl bg-gradient-to-tr from-brand-500 to-[#00B0F0] text-white flex items-center justify-center shadow-lg shadow-brand-500/30">
              <ShieldCheck className="w-5 h-5" />
            </div>
          </div>
        </div>
        
        {/* Título */}
        <p className="text-[0.6875rem] text-brand-700 font-extrabold tracking-wider uppercase">Juan Eder Systems</p>
        <h2 className="text-2xl font-extrabold text-slate-900 tracking-tight mt-1">Control Patrimonial</h2>
        <div className="mt-1 mb-6 space-y-0.5">
          <p className="text-xs text-slate-500 font-medium">Registro, control y consulta de activos fijos</p>
        </div>

        {expiredNotice && !error && (
          <div className="flex items-center space-x-2 bg-amber-50 border border-amber-200 text-amber-800 px-4 py-3 rounded-2xl mb-4 text-left animate-fadeIn text-xs font-medium">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>{expiredNotice}</span>
          </div>
        )}

        {error && (
          <div className="flex items-center space-x-2 bg-rose-50 border border-rose-200 text-rose-800 px-4 py-3 rounded-2xl mb-4 text-left animate-fadeIn text-xs">
            <AlertCircle className="w-4 h-4 text-rose-500 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-5 text-left">
          {/* Correo */}
          <div>
            <label className="block text-[0.8125rem] font-semibold text-slate-600 mb-1.5">Correo</label>
            <div className="relative">
              <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="eps.patrimonio@gmail.com"
                className="block w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-lg focus:ring-4 focus:ring-brand-500/10 focus:border-brand-600 transition-all text-slate-800"
              />
            </div>
          </div>

          {/* Clave de Seguridad */}
          <div>
            <div className="flex justify-between items-center mb-1.5">
              <label className="block text-[0.8125rem] font-semibold text-slate-600">Clave de seguridad</label>
            </div>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="•••••"
                className="block w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-lg focus:ring-4 focus:ring-brand-500/10 focus:border-brand-600 transition-all text-slate-800"
              />
            </div>
          </div>

          {/* Botón Ingresar */}
          <button
            type="submit"
            disabled={loading}
            className="w-full bg-gradient-to-r from-brand-600 to-[#00B0F0] hover:from-brand-700 hover:to-[#00A0E0] text-white font-bold py-3 px-4 rounded-xl shadow-lg shadow-brand-600/20 transition-all active:scale-[0.98] text-sm mt-2 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-75 disabled:cursor-not-allowed"
          >
            {loading ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin text-white" />
                <span>Verificando credenciales...</span>
              </>
            ) : (
              <span>Ingresar al Sistema</span>
            )}
          </button>
        </form>

        <div className="border-t border-slate-100 mt-8 pt-4">
          <span className="text-[0.6875rem] font-bold text-slate-400 tracking-wider uppercase">
            Juan Eder Systems &copy; {new Date().getFullYear()}
          </span>
        </div>
      </div>
    </div>
  );
}

// Componente para pestañas desplegables (Dropdowns) en la barra superior
function NavDropdown({ label, icon: Icon, active, isOpen, onToggle, items }) {
  return (
    <div className="relative">
      <button
        type="button"
        onClick={onToggle}
        className={`flex items-center space-x-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all duration-200 cursor-pointer ${
          active || isOpen
            ? 'bg-white text-[#00509d] shadow-md shadow-black/10 font-extrabold ring-1 ring-white/30'
            : 'text-white/90 hover:text-white hover:bg-white/15'
        }`}
      >
        <Icon className="w-3.5 h-3.5" />
        <span>{label}</span>
        <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} />
      </button>

      {isOpen && (
        <div className="absolute left-0 mt-2 w-64 bg-white border border-slate-200/90 rounded-2xl shadow-xl z-50 p-1.5 animate-fadeIn">
          {items.map((item, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => item.onClick()}
              className={`w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl text-xs font-bold transition-all text-left ${
                item.active
                  ? 'bg-brand-50 text-[#00509d] font-extrabold'
                  : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <span className={`flex items-center justify-center w-6 h-6 rounded-lg text-xs ${item.active ? 'bg-[#000080] text-white' : 'bg-slate-100 text-slate-600'}`}>
                {item.icon}
              </span>
              <span className="flex-1">{item.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [isLoggedIn, setIsLoggedIn] = useState(() => {
    return isTokenValid();
  });
  const [expiredNotice, setExpiredNotice] = useState(() => {
    try {
      return sessionStorage.getItem('authExpiredReason') || '';
    } catch (e) {
      return '';
    }
  });
  const lastActivityRef = useRef(Date.now());
  const [activeTab, setActiveTab] = useState('INVENTARIO'); // INVENTARIO | OBRAS | REGISTRO | DOCUMENTOS | CELULARES | VEHICULOS | SOAT | SINCRONIZAR
  const [filters, setFilters] = useState({ search: '', estado_activo: '', localidad: '', id_sucursal: '', n_doc: '', categoria: '', subcategoria: '', anio: '', mes: '', cuenta_contable: '' });
  const [activos, setActivos] = useState([]);
  const [filteredActivos, setFilteredActivos] = useState([]);
  const [filteredObras, setFilteredObras] = useState([]);
  const [tableFilteredActivos, setTableFilteredActivos] = useState(null);
  const [tableFilteredObras, setTableFilteredObras] = useState(null);
  const [colFilterResetTick, setColFilterResetTick] = useState(0);
  const [activeColFiltersCount, setActiveColFiltersCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [editingActivo, setEditingActivo] = useState(null);
  const [editingSourceTab, setEditingSourceTab] = useState(null);
  const [isFormDirty, setIsFormDirty] = useState(false);
  const [preSelectedDoc, setPreSelectedDoc] = useState(null);
  const [documentPrompt, setDocumentPrompt] = useState(null); // { tipo, n_doc }

  const handleDocumentRegistered = (tipo, n_doc) => {
    setDocumentPrompt({ tipo, n_doc });
  };

  const handleConfirmDocPromptYes = () => {
    if (documentPrompt) {
      setPreSelectedDoc({ tipo: documentPrompt.tipo, n_doc: documentPrompt.n_doc });
      setActiveTab('REGISTRO');
    }
    setDocumentPrompt(null);
  };

  const handleConfirmDocPromptNo = () => {
    setDocumentPrompt(null);
  };

  const handleTabChange = (newTab) => {
    if (isFormDirty) {
      const confirmLeave = window.confirm(
        "Tiene datos sin guardar en el formulario.\n\n" +
        "• Aceptar: Salir sin guardar los cambios actuales.\n" +
        "• Cancelar: Quedarse en el formulario para guardar."
      );
      if (!confirmLeave) return;
    }
    setIsFormDirty(false);
    setEditingActivo(null);
    if (newTab !== 'REGISTRO') {
      setPreSelectedDoc(null);
      setEditingSourceTab(null);
    }
    setTableFilteredActivos(null);
    setTableFilteredObras(null);
    setActiveTab(newTab);
  };

  const handleExportActivosExcel = (data, title) => {
    if (!data || data.length === 0) {
      alert('No hay registros filtrados para exportar a Excel.');
      return;
    }
    if (!window.XLSX) {
      alert('La librería SheetJS no está cargada.');
      return;
    }
    const dateToExcelSerial = (dateStr) => {
      if (!dateStr || dateStr === '—') return null;
      const cleanStr = dateStr.includes('T') ? dateStr.split('T')[0] : dateStr;
      const parts = cleanStr.split('-');
      if (parts.length === 3 && parts[0].length === 4) {
        const y = parseInt(parts[0], 10);
        const m = parseInt(parts[1], 10);
        const d = parseInt(parts[2], 10);
        const baseDate = Date.UTC(1899, 11, 30);
        const targetDate = Date.UTC(y, m - 1, d);
        const msPerDay = 24 * 60 * 60 * 1000;
        return (targetDate - baseDate) / msPerDay;
      }
      return null;
    };

    const sheetData = data.map(item => ({
      "Código Patrimonial": item.cod_patrimonial,
      "Documento": item.n_doc ? (item.documento_tipo === 'COMPRA' ? `OC-${item.n_doc}` : item.documento_tipo === 'OBRA' ? `OC-${item.n_doc}` : `INC-${item.n_doc}`) : '—',
      "Fuente": item.fuente || '—',
      "Fecha de Alta": dateToExcelSerial(item.fecha_alta_factura || item.fecha_alta),
      "Fecha Reg. Contable": dateToExcelSerial(item.fecha_registro_contable),
      "Nota de Pedido": item.nota_pedido || '—',
      "Centro de Costo": item.centro_costo || '—',
      "Solicitado Por": item.requerido_por || '—',
      "F. Asignación": dateToExcelSerial(item.fecha_asignacion),
      "Sucursal": item.sucursal || '—',
      "Localidad": item.localidad || '—',
      "Denominación del Activo": item.denominacion,
      "Subcategoría": item.subcategoria || '—',
      "Marca": item.marca || '—',
      "Modelo": item.modelo || '—',
      "N° Serie": item.numero_serie || '—',
      "Color": item.color || '—',
      "Estado": item.estado_activo,
      "Valor Libros": item.valor_en_libros ? Number(Number(item.valor_en_libros).toFixed(4)) : 0,
      "Valor Neto": item.valor_neto ? Number(Number(item.valor_neto).toFixed(4)) : 0,
      "Responsable": responsableVisible(item),
      "Custodio": custodioObra(item),
      "Cuenta Contable": item.cuenta_contable || '—'
    }));
    // Agregar fila de totales al final
    const sumLibros = data.reduce((acc, item) => acc + (Number(item.valor_en_libros) || 0), 0);
    const sumNeto = data.reduce((acc, item) => acc + (Number(item.valor_neto) || 0), 0);
    sheetData.push({});
    sheetData.push({
      "Código Patrimonial": `TOTAL (${data.length} REGISTROS)`,
      "Estado": "TOTALES",
      "Valor Libros": Number(sumLibros.toFixed(4)),
      "Valor Neto": Number(sumNeto.toFixed(4))
    });

    const ws = window.XLSX.utils.json_to_sheet(sheetData);

    // Force dd/mm/yyyy format on date cells and #,##0.00 on currency/number cells
    const dateHeaders = ["Fecha de Alta", "Fecha Reg. Contable", "F. Asignación", "Fecha Inicio", "Fecha Vencimiento", "Fecha Ingreso", "Fecha Registro"];
    const moneyHeaders = ["Valor Libros", "Valor Neto", "Valor en Libros", "Saldo Total (S/.)"];
    if (ws['!ref']) {
      const range = window.XLSX.utils.decode_range(ws['!ref']);
      const dateCols = [];
      const moneyCols = [];
      for (let c = range.s.c; c <= range.e.c; ++c) {
        const cellAddress = window.XLSX.utils.encode_cell({ r: 0, c: c });
        const cell = ws[cellAddress];
        if (cell) {
          if (dateHeaders.includes(cell.v)) dateCols.push(c);
          if (moneyHeaders.includes(cell.v)) moneyCols.push(c);
        }
      }
      for (let r = range.s.r + 1; r <= range.e.r; ++r) {
        for (const colIdx of dateCols) {
          const cellAddress = window.XLSX.utils.encode_cell({ r: r, c: colIdx });
          const cell = ws[cellAddress];
          if (cell && cell.t === 'n') {
            cell.z = 'dd/mm/yyyy';
          }
        }
        for (const colIdx of moneyCols) {
          const cellAddress = window.XLSX.utils.encode_cell({ r: r, c: colIdx });
          const cell = ws[cellAddress];
          if (cell && cell.t === 'n') {
            cell.z = '#,##0.00';
          }
        }
      }
    }

    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, ws, title);
    window.XLSX.writeFile(wb, `${title}_${new Date().toISOString().split('T')[0]}.xlsx`);
  };

  const handleExportActivosPDF = async (data, title) => {
    if (!data || data.length === 0) {
      alert('No hay registros filtrados para exportar a PDF.');
      return;
    }
    const headers = [["Código", "Documento\nCta Contable", "Sucursal\nFinanciado", "Denominación del Activo\nCategoría del Activo", "Características\nEspecificaciones", "Estado", "Valor Libros", "Valor Neto", "Responsable"]];
    
    const getUbicacionFinanciado = (v) => {
      const sucursal = (v.sucursal || '—').trim();
      const localidad = v.localidad ? v.localidad.trim() : '';

      const codPat = String(v.cod_patrimonial || '').trim();
      const ctaContable = String(v.cuenta_contable || '').trim();
      const docTipo = (v.documento_tipo || '').toUpperCase().trim();
      const fuenteStr = (
        v.fuente || 
        v.fuente_origen || 
        v.documento_concepto || 
        v.concepto || 
        v.observaciones || 
        v.n_doc || 
        ''
      ).trim().toUpperCase();

      let financiado = '';
      if (codPat.startsWith('339') || ctaContable.startsWith('339') || docTipo === 'OBRA') {
        financiado = 'Obra en curso';
      } else if (fuenteStr.includes('TRANSF') || fuenteStr.includes('TRANSFERENCIA')) {
        financiado = 'Transferencia';
      } else if (fuenteStr.includes('OBRA') || fuenteStr.includes('LIQ')) {
        financiado = 'Liq. Obra';
      } else if (fuenteStr.includes('DONAC')) {
        financiado = 'Donación';
      } else if (docTipo === 'COMPRA') {
        financiado = '';
      } else if (docTipo === 'INCORPORACION') {
        financiado = (v.fuente || v.fuente_origen || '').trim();
      }

      const lines = [sucursal];
      if (localidad && localidad.toUpperCase() !== sucursal.toUpperCase()) {
        lines.push(localidad);
      }
      if (financiado) {
        lines.push(financiado);
      }

      return lines.join('\n');
    };

    const tableRows = data.map(item => {
      const docCode = item.n_doc ? (item.documento_tipo === 'COMPRA' ? `OC-${item.n_doc}` : item.documento_tipo === 'OBRA' ? `OC-${item.n_doc}` : `INC-${item.n_doc}`) : '—';
      const docObj = {
        content: `${docCode}\n${item.cuenta_contable || '—'}`,
        doc: docCode,
        cta: item.cuenta_contable || '—'
      };

      const getFinanciadoText = (v) => {
        const codPat = String(v.cod_patrimonial || '').trim();
        const ctaContable = String(v.cuenta_contable || '').trim();
        const docTipo = (v.documento_tipo || '').toUpperCase().trim();
        const fuenteStr = (
          v.fuente || 
          v.fuente_origen || 
          v.documento_concepto || 
          v.concepto || 
          v.observaciones || 
          v.n_doc || 
          ''
        ).trim().toUpperCase();

        if (codPat.startsWith('339') || ctaContable.startsWith('339') || docTipo === 'OBRA') {
          return 'Obra en curso';
        } else if (fuenteStr.includes('TRANSF') || fuenteStr.includes('TRANSFERENCIA')) {
          return 'Transferencia';
        } else if (fuenteStr.includes('OBRA') || fuenteStr.includes('LIQ')) {
          return 'Liq. Obra';
        } else if (fuenteStr.includes('DONAC')) {
          return 'Donación';
        } else if (docTipo === 'COMPRA') {
          return '';
        } else if (docTipo === 'INCORPORACION') {
          return (v.fuente || v.fuente_origen || '').trim();
        }
        return '';
      };

      const ubiObj = {
        content: getUbicacionFinanciado(item),
        sucursal: (item.sucursal || '—').trim(),
        localidad: (item.localidad && item.localidad.trim().toUpperCase() !== (item.sucursal || '').trim().toUpperCase()) ? item.localidad.trim() : '',
        financiado: getFinanciadoText(item)
      };

      const denomObj = {
        content: `${(item.denominacion || '').toUpperCase()}\n${(item.subcategoria || item.categoria || '—').toUpperCase()}`,
        denom: item.denominacion || '',
        cat: item.subcategoria || item.categoria || '—'
      };

      const isVehiculo = (item.categoria && item.categoria.toLowerCase().includes('vehiculo')) ||
                         (item.subcategoria && item.subcategoria.toLowerCase().includes('vehiculo')) ||
                         (item.cod_categoria && String(item.cod_categoria).startsWith('4')) ||
                         (item.placa && item.placa !== '');

      let especsFormatted = '';
      if (isVehiculo) {
        const catVeh = item.categoria_vehiculo || item.subcategoria || item.categoria || 'VEHÍCULO';
        const anioVeh = item.vehiculo_anio || item.anio_fabricacion || item.anio_modelo || '—';
        especsFormatted = `Color: ${item.color || '—'}\nMarca: ${item.marca || '—'}\nModelo: ${item.modelo || '—'}\nPlaca: ${item.placa || '—'}\nMotor: ${item.nro_motor || '—'}\nChasis: ${item.nro_chasis || '—'}\nCategoría: ${catVeh}\nAño Modelo: ${anioVeh}`;
      } else {
        const especStr = (item.especificaciones || item.especificacion || item.caracteristicas_accesorios || item.observaciones || '').trim();
        const lines = [
          `Color: ${item.color || '—'}`,
          `Marca: ${item.marca || '—'}`,
          `Modelo: ${item.modelo || '—'}`,
          `Serie: ${item.numero_serie || '—'}`
        ];
        if (especStr) lines.push(`Especificaciones: ${especStr}`);
        especsFormatted = lines.join('\n');
      }

      const respObj = {
        content: `${responsableVisible(item)}${custodioObra(item) ? `\nCustodio: ${custodioObra(item)}` : ''}${item.puesto ? `\n${item.puesto}` : ''}`,
        resp: responsableVisible(item),
        puesto: item.puesto || ''
      };

      return [
        item.cod_patrimonial,
        docObj,
        ubiObj,
        denomObj,
        especsFormatted,
        item.estado_activo,
        new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN' }).format(Number(item.valor_en_libros) || 0),
        new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN' }).format(Number(item.valor_neto) || 0),
        respObj
      ];
    });

    const sumLibros = data.reduce((acc, item) => acc + (Number(item.valor_en_libros) || 0), 0);
    const sumNeto = data.reduce((acc, item) => acc + (Number(item.valor_neto) || 0), 0);

    const activeFiltersDesc = [];
    if (filters.localidad && filters.localidad !== 'Todos') activeFiltersDesc.push(`LOCALIDAD: ${filters.localidad}`);
    if (filters.anio && filters.anio !== 'Todos') activeFiltersDesc.push(`AÑO: ${filters.anio}`);
    if (filters.mes && filters.mes !== 'Todos') {
      const mLabel = Array.isArray(filters.mes) ? filters.mes.join(', ') : filters.mes;
      activeFiltersDesc.push(`MES: ${mLabel}`);
    }
    if (filters.categoria) activeFiltersDesc.push(`CAT: ${filters.categoria}`);
    if (filters.subcategoria) activeFiltersDesc.push(`SUBCAT: ${filters.subcategoria}`);
    if (filters.cuenta_contable) activeFiltersDesc.push(`CTA: ${filters.cuenta_contable}`);
    if (filters.search) activeFiltersDesc.push(`BÚSQ: "${filters.search}"`);

    const filterText = activeFiltersDesc.length > 0 ? ` (${activeFiltersDesc.join(' | ')})` : '';
    const finalSubtitle = `${title.toUpperCase().replace(/_/g, ' ')}${filterText}`;

    const columnStyles = {
      0: { cellWidth: 24, fontStyle: 'bold', halign: 'center' },
      1: { cellWidth: 24, fontStyle: 'bold', halign: 'center' },
      2: { cellWidth: 30, halign: 'center' },
      3: { cellWidth: 44 },
      4: { cellWidth: 50 },
      5: { cellWidth: 20, halign: 'center' },
      6: { cellWidth: 24, halign: 'right' },
      7: { cellWidth: 24, halign: 'right' },
      8: { cellWidth: 32 }
    };

    const foot = [
      [
        `TOTAL: ${data.length} REGISTROS`,
        "",
        "",
        "",
        "",
        "TOTALES",
        new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN' }).format(sumLibros),
        new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN' }).format(sumNeto),
        ""
      ]
    ];

    await generateStandardPDF({
      title: "CONTROL PATRIMONIAL",
      subtitle: finalSubtitle,
      headers: headers,
      data: tableRows,
      foot: foot,
      columnStyles: columnStyles,
      filename: `${title}_${new Date().toISOString().split('T')[0]}.pdf`,
      orientation: "landscape",
      sucursalFilter: filters.localidad || (filters.id_sucursal ? `Sucursal ${filters.id_sucursal}` : null)
    });
  };

  const handleEdit = (activo) => {
    setEditingSourceTab(activeTab);
    setEditingActivo(activo);
    setActiveTab('REGISTRO');
  };

  const handleCancelEdit = () => {
    setIsFormDirty(false);
    setEditingActivo(null);
    if (editingSourceTab) {
      setActiveTab(editingSourceTab);
      setEditingSourceTab(null);
    } else {
      setActiveTab('INVENTARIO');
    }
  };

  const handleLogin = () => {
    setExpiredNotice('');
    try {
      sessionStorage.removeItem('authExpiredReason');
    } catch (e) {}
    lastActivityRef.current = Date.now();
    setIsLoggedIn(true);
    localStorage.setItem('isLoggedIn', 'true');
  };

  const handleLogout = () => {
    if (isFormDirty) {
      const confirmLeave = window.confirm(
        "Tiene datos sin guardar en el formulario.\n\n" +
        "• Aceptar: Salir del sistema sin guardar los cambios actuales.\n" +
        "• Cancelar: Quedarse en el formulario para guardar."
      );
      if (!confirmLeave) return;
    }
    setIsFormDirty(false);
    setExpiredNotice('');
    try {
      sessionStorage.removeItem('authExpiredReason');
    } catch (e) {}
    logoutUser();
    setIsLoggedIn(false);
  };

  // Escuchar eventos globales de expiración o cierre de sesión (desde api.js al recibir 401)
  useEffect(() => {
    const handleAuthLogout = (e) => {
      const reason = e?.detail?.reason || '';
      setIsFormDirty(false);
      setIsLoggedIn(false);
      if (reason) {
        setExpiredNotice(reason);
      }
    };
    window.addEventListener('auth:logout', handleAuthLogout);
    return () => window.removeEventListener('auth:logout', handleAuthLogout);
  }, []);

  // Monitorear vigencia del token, validar al iniciar/recuperar foco y renovar si el usuario está trabajando
  useEffect(() => {
    if (!isLoggedIn) return;

    const recordActivity = () => {
      lastActivityRef.current = Date.now();
    };

    const checkAndMaintainSession = async () => {
      const remainingMs = getTokenRemainingMs();
      if (remainingMs <= 10000) {
        logoutUser('Las credenciales han vencido. Por seguridad, el sistema se ha cerrado; por favor ingrese su clave nuevamente.');
        return;
      }
      // Si quedan menos de 30 minutos y el usuario estuvo activo recientemente (o tiene datos en el formulario), renovar token
      const idleMs = Date.now() - lastActivityRef.current;
      if (remainingMs <= 30 * 60 * 1000 && (idleMs <= 15 * 60 * 1000 || isFormDirty)) {
        await refreshSessionToken();
      }
    };

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        verifySession();
      }
    };

    // Validar sesión contra el servidor apenas se abre el programa
    verifySession();

    const intervalId = setInterval(checkAndMaintainSession, 15000);
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('keydown', recordActivity, { passive: true });
    window.addEventListener('mousedown', recordActivity, { passive: true });
    window.addEventListener('mousemove', recordActivity, { passive: true });
    window.addEventListener('touchstart', recordActivity, { passive: true });

    return () => {
      clearInterval(intervalId);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('keydown', recordActivity);
      window.removeEventListener('mousedown', recordActivity);
      window.removeEventListener('mousemove', recordActivity);
      window.removeEventListener('touchstart', recordActivity);
    };
  }, [isLoggedIn, isFormDirty]);

  // Cargar activos desde el backend
  const loadActivos = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchActivos({});
      const sorted = [...data].sort(compareActivosHierarchical);
      setActivos(sorted);
    } catch (err) {
      setError(err.message || 'Error al conectar con el servidor.');
    } finally {
      setLoading(false);
    }
  };

  // Cargar activos al iniciar sesión o cuando aún no se han descargado en memoria
  useEffect(() => {
    if (isLoggedIn && activos.length === 0 && ['INVENTARIO', 'OBRAS', 'CONTABLE', 'REGULATORIO', 'SALIDAS', 'USUARIO', 'TRANSFERENCIAS', 'TRANSFERENCIAS_REGISTRO', 'TRANSFERENCIAS_TABLA'].includes(activeTab)) {
      loadActivos();
    }
  }, [activeTab, isLoggedIn]);

  // Filtro del buscador global, estado, localidad, categoría, subcategoría y documento en memoria local
  useEffect(() => {
    let result = activos;

    if (filters.search) {
      result = result.filter((act) =>
        matchesMultiWordSearch([
          act.cod_patrimonial,
          act.denominacion,
          act.marca,
          act.modelo,
          act.numero_serie,
          act.placa,
          act.n_doc,
          act.cuenta_contable,
          act.centro_costo,
          act.sucursal,
          act.localidad,
          responsableVisible(act), act.responsable,
          act.puesto,
          act.unidad,
          act.n_acta,
          act.subcategoria,
          act.categoria,
          act.estado_activo,
        ], filters.search)
      );
    }

    if (filters.estado_activo) {
      const targetEstado = normSearch(filters.estado_activo);
      if (targetEstado === 'REGULAR_MALO') {
        result = result.filter((act) => {
          const st = normSearch(act.estado_activo || '');
          return st === 'REGULAR' || st === 'MALO';
        });
      } else {
        result = result.filter((act) => normSearch(act.estado_activo || '') === targetEstado);
      }
    }

    if (filters.categoria) {
      result = result.filter((act) => {
        const cat = act.categoria || (act.cod_categoria ? `Categoría ${act.cod_categoria}` : null);
        return cat === filters.categoria;
      });
    }

    if (filters.subcategoria) {
      result = result.filter((act) => act.subcategoria === filters.subcategoria);
    }

    if (filters.n_doc) {
      result = result.filter((act) => act.n_doc === filters.n_doc);
    }

    if (filters.localidad) {
      const targetLoc = normSearch(filters.localidad);
      result = result.filter((act) => normSearch(act.localidad || '') === targetLoc);
    }

    if (filters.id_sucursal) {
      result = result.filter((act) => Number(act.id_sucursal) === Number(filters.id_sucursal));
    }

    if (filters.cuenta_contable) {
      result = result.filter((act) => act.cuenta_contable === filters.cuenta_contable);
    }

    const parseYearMonth = (dateVal) => {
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

    if (filters.anio || (filters.mes && (Array.isArray(filters.mes) ? filters.mes.length > 0 : !!filters.mes))) {
      const selectedMonths = Array.isArray(filters.mes)
        ? filters.mes.map(String)
        : (filters.mes ? [String(filters.mes)] : []);

      result = result.filter((act) => {
        // Prioridad estricta en Fecha de Registro Contable
        const dateStr = act.fecha_registro_contable || act.fecha_alta_factura || act.fecha_alta || act.fecha_ingreso || act.fecha_asignacion || act.created_at;
        const { year, month } = parseYearMonth(dateStr);

        if (filters.anio && year !== String(filters.anio)) {
          return false;
        }

        if (selectedMonths.length > 0) {
          if (!month || !selectedMonths.includes(String(month))) {
            return false;
          }
        }

        return true;
      });
    }

    // Dividir los bienes muebles en Activos Fijos generales y Obras en Curso (inician con 339)
    const assetsOnly = result.filter((act) => !act.cod_patrimonial?.startsWith('339'));
    const obrasOnly = result.filter((act) => act.cod_patrimonial?.startsWith('339'));

    setFilteredActivos(assetsOnly);
    setFilteredObras(obrasOnly);
    setTableFilteredActivos(null);
    setTableFilteredObras(null);
  }, [
    filters.search,
    filters.estado_activo,
    filters.localidad,
    filters.id_sucursal,
    filters.categoria,
    filters.subcategoria,
    filters.n_doc,
    filters.cuenta_contable,
    filters.anio,
    filters.mes,
    activos
  ]);

  const formatMoney = (val) => {
    return new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN' }).format(val || 0);
  };

  const displayedActivos = tableFilteredActivos ?? filteredActivos;
  const displayedObras = tableFilteredObras ?? filteredObras;

  const totalValorLibrosActivos = useMemo(() => {
    return displayedActivos.reduce((sum, a) => sum + (Number(a.valor_en_libros) || 0), 0);
  }, [displayedActivos]);

  const totalValorNetoActivos = useMemo(() => {
    return displayedActivos.reduce((sum, a) => sum + (Number(a.valor_neto) || 0), 0);
  }, [displayedActivos]);

  const totalValorLibrosObras = useMemo(() => {
    return displayedObras.reduce((sum, a) => sum + (Number(a.valor_en_libros) || 0), 0);
  }, [displayedObras]);

  const totalValorNetoObras = useMemo(() => {
    return displayedObras.reduce((sum, a) => sum + (Number(a.valor_neto) || 0), 0);
  }, [displayedObras]);

  const activosEstadoCounts = useMemo(() => {
    let bueno = 0;
    let regularMalo = 0;
    let paraBaja = 0;
    displayedActivos.forEach((a) => {
      const st = normSearch(a.estado_activo || '');
      if (st === 'BUENO') bueno += 1;
      else if (st === 'REGULAR' || st === 'MALO') regularMalo += 1;
      else if (st === 'PARA BAJA' || st === 'BAJA') paraBaja += 1;
    });
    return { bueno, regularMalo, paraBaja };
  }, [displayedActivos]);

  const obrasSucursalesCount = useMemo(() => {
    const s = new Set();
    displayedObras.forEach((a) => {
      if (a.sucursal) s.add(a.sucursal);
    });
    return s.size;
  }, [displayedObras]);

  const toggleEstadoKpi = (targetVal) => {
    setFilters((prev) => ({
      ...prev,
      estado_activo: prev.estado_activo === targetVal ? '' : targetVal,
    }));
  };

  const [openDropdown, setOpenDropdown] = useState(null);
  const navRef = useRef(null);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (navRef.current && !navRef.current.contains(event.target)) {
        setOpenDropdown(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  if (!isLoggedIn) {
    return (
      <Login
        onLogin={handleLogin}
        expiredNotice={expiredNotice}
        onClearNotice={() => {
          setExpiredNotice('');
          try { sessionStorage.removeItem('authExpiredReason'); } catch (e) {}
        }}
      />
    );
  }

  return (
    <div className="app-shell h-screen overflow-hidden flex flex-col">
      {/* Barra de Navegación Superior */}
      <header className="app-topbar shrink-0">
        <div className="max-w-[1920px] w-full mx-auto px-2.5 sm:px-4">
          {/* Fila Principal: Logo + Título + Menús Desplegables + Logout */}
          <div className="flex items-center justify-between py-1.5 sm:py-2 gap-3">
            <div className="flex items-center space-x-3 shrink-0">
              <img 
                src="/logo.jpg" 
                alt="Logo EPS Selva Central" 
                className="w-10 h-10 object-contain rounded-lg bg-white p-0.5 shadow-sm ring-1 ring-white/20" 
              />
              <div>
                <span className="bg-white/20 text-white text-[0.6rem] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider">
                  EPS SELVA CENTRAL
                </span>
                <h1 className="text-base sm:text-lg font-bold tracking-tight text-white leading-tight mt-0.5">Control Patrimonial</h1>
              </div>
            </div>

            {/* Menús Desplegables Organizados (Dropdown Menus) */}
            <div ref={navRef} className="hidden lg:flex items-center gap-2 relative">
              <NavDropdown
                label="Operaciones y Registro"
                icon={FolderOpen}
                isOpen={openDropdown === 'OPERACIONES'}
                onToggle={() => setOpenDropdown(openDropdown === 'OPERACIONES' ? null : 'OPERACIONES')}
                active={['DOCUMENTOS', 'REGISTRO', 'TRANSFERENCIAS_REGISTRO'].includes(activeTab)}
                items={[
                  { label: 'Documentos', icon: <FolderOpen className="w-3.5 h-3.5" />, active: activeTab === 'DOCUMENTOS', onClick: () => { handleTabChange('DOCUMENTOS'); setOpenDropdown(null); } },
                  { label: 'Registrar Activo', icon: <PlusCircle className="w-3.5 h-3.5" />, active: activeTab === 'REGISTRO', onClick: () => { handleTabChange('REGISTRO'); setOpenDropdown(null); } },
                  { label: 'Transferencia Interna', icon: <ArrowLeftRight className="w-3.5 h-3.5" />, active: activeTab === 'TRANSFERENCIAS_REGISTRO', onClick: () => { handleTabChange('TRANSFERENCIAS_REGISTRO'); setOpenDropdown(null); } },
                ]}
              />

              <NavDropdown
                label="Tablas y Consultas"
                icon={ClipboardList}
                isOpen={openDropdown === 'CONSULTAS'}
                onToggle={() => setOpenDropdown(openDropdown === 'CONSULTAS' ? null : 'CONSULTAS')}
                active={['INVENTARIO', 'OBRAS', 'SOAT', 'CELULARES', 'INVENTARIO_FISICO', 'REGULARIZACION', 'USUARIO', 'SALIDAS', 'SALIDAS_TABLA', 'SALIDAS_REGISTRO', 'TRANSFERENCIAS', 'TRANSFERENCIAS_TABLA'].includes(activeTab)}
                items={[
                  { label: 'Activos Fijos', icon: <ClipboardList className="w-3.5 h-3.5" />, active: activeTab === 'INVENTARIO', onClick: () => { handleTabChange('INVENTARIO'); setOpenDropdown(null); } },
                  { label: 'Obras en Curso', icon: <Hammer className="w-3.5 h-3.5" />, active: activeTab === 'OBRAS', onClick: () => { handleTabChange('OBRAS'); setOpenDropdown(null); } },
                  { label: 'Vehículos - SOAT & RT', icon: <Car className="w-3.5 h-3.5" />, active: activeTab === 'SOAT', onClick: () => { handleTabChange('SOAT'); setOpenDropdown(null); } },
                  { label: 'Inventario', icon: <ClipboardCheck className="w-3.5 h-3.5" />, active: activeTab === 'INVENTARIO_FISICO', onClick: () => { handleTabChange('INVENTARIO_FISICO'); setOpenDropdown(null); } },
                  { label: 'Regularización', icon: <Layers className="w-3.5 h-3.5" />, active: activeTab === 'REGULARIZACION', onClick: () => { handleTabChange('REGULARIZACION'); setOpenDropdown(null); } },
                  { label: 'Equipos Celulares', icon: <Smartphone className="w-3.5 h-3.5" />, active: activeTab === 'CELULARES', onClick: () => { handleTabChange('CELULARES'); setOpenDropdown(null); } },
                  { label: 'Usuario: Salida de Bienes', icon: <LogOut className="w-3.5 h-3.5 rotate-180" />, active: ['USUARIO', 'SALIDAS', 'SALIDAS_TABLA', 'SALIDAS_REGISTRO'].includes(activeTab), onClick: () => { handleTabChange('SALIDAS'); setOpenDropdown(null); } },
                  { label: 'Usuario: Transferencia Interna', icon: <ArrowLeftRight className="w-3.5 h-3.5" />, active: ['TRANSFERENCIAS', 'TRANSFERENCIAS_TABLA'].includes(activeTab), onClick: () => { handleTabChange('TRANSFERENCIAS_TABLA'); setOpenDropdown(null); } },
                ]}
              />

              <NavDropdown
                label="Reportes y Procesos"
                icon={Coins}
                isOpen={openDropdown === 'REPORTES'}
                onToggle={() => setOpenDropdown(openDropdown === 'REPORTES' ? null : 'REPORTES')}
                active={['CONTABLE', 'REGULATORIO', 'DASHBOARD'].includes(activeTab)}
                items={[
                  { label: 'Reporte Contable', icon: <Coins className="w-3.5 h-3.5" />, active: activeTab === 'CONTABLE', onClick: () => { handleTabChange('CONTABLE'); setOpenDropdown(null); } },
                  { label: 'Reporte Regulatorio (SUNASS)', icon: <Scale className="w-3.5 h-3.5" />, active: activeTab === 'REGULATORIO', onClick: () => { handleTabChange('REGULATORIO'); setOpenDropdown(null); } },
                  { label: 'Dashboard', icon: <LayoutDashboard className="w-3.5 h-3.5" />, active: activeTab === 'DASHBOARD', onClick: () => { handleTabChange('DASHBOARD'); setOpenDropdown(null); } },
                ]}
              />

              <NavDropdown
                label="Configuración"
                icon={RefreshCw}
                isOpen={openDropdown === 'CONFIG'}
                onToggle={() => setOpenDropdown(openDropdown === 'CONFIG' ? null : 'CONFIG')}
                active={['SINCRONIZAR'].includes(activeTab)}
                items={[
                  { label: 'Sincronizar Dashboard', icon: <RefreshCw className="w-3.5 h-3.5" />, active: activeTab === 'SINCRONIZAR', onClick: () => { handleTabChange('SINCRONIZAR'); setOpenDropdown(null); } },
                  { label: 'Abrir Dashboard ↗', icon: <ExternalLink className="w-3.5 h-3.5" />, onClick: () => { window.open(getDashboardUrl(), '_blank'); setOpenDropdown(null); } }
                ]}
              />
            </div>

            <div className="flex items-center space-x-2 shrink-0">
              <button
                onClick={handleLogout}
                title="Cerrar Sesión"
                className="flex items-center space-x-1.5 px-3 py-1.5 rounded-xl text-white/90 hover:text-white hover:bg-white/15 transition-all duration-200 text-xs font-bold border border-white/10 cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span className="hidden sm:inline">Cerrar Sesión</span>
              </button>
            </div>
          </div>

          {/* Selector de Pestañas Rápido Estilo public_dashboard (Single row pill switcher) */}
          <div className="py-2 overflow-x-auto border-t border-white/10 flex items-center gap-1.5 no-scrollbar">
            <button
              onClick={() => handleTabChange('DOCUMENTOS')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'DOCUMENTOS' ? 'bg-white text-[#00509d] shadow-sm font-extrabold' : 'text-white/80 hover:text-white hover:bg-white/10'
              }`}
            >
              📄 Documentos
            </button>
            <button
              onClick={() => handleTabChange('REGISTRO')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'REGISTRO' ? 'bg-white text-[#00509d] shadow-sm font-extrabold' : 'text-white/80 hover:text-white hover:bg-white/10'
              }`}
            >
              ➕ Registrar Activo
            </button>
            <button
              onClick={() => handleTabChange('INVENTARIO')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'INVENTARIO' ? 'bg-white text-[#00509d] shadow-sm font-extrabold' : 'text-white/80 hover:text-white hover:bg-white/10'
              }`}
            >
              💼 Activos Fijos
            </button>
            <button
              onClick={() => handleTabChange('OBRAS')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'OBRAS' ? 'bg-white text-[#00509d] shadow-sm font-extrabold' : 'text-white/80 hover:text-white hover:bg-white/10'
              }`}
            >
              🚧 Obras en Curso
            </button>
            <button
              onClick={() => handleTabChange('SOAT')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'SOAT' ? 'bg-white text-[#00509d] shadow-sm font-extrabold' : 'text-white/80 hover:text-white hover:bg-white/10'
              }`}
            >
              🚗 Vehículos - SOAT & RT
            </button>
            <button
              onClick={() => handleTabChange('INVENTARIO_FISICO')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'INVENTARIO_FISICO' ? 'bg-white text-[#00509d] shadow-sm font-extrabold' : 'text-white/80 hover:text-white hover:bg-white/10'
              }`}
            >
              📋 Inventario
            </button>
            <button
              onClick={() => handleTabChange('REGULARIZACION')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'REGULARIZACION' ? 'bg-white text-[#00509d] shadow-sm font-extrabold' : 'text-white/80 hover:text-white hover:bg-white/10'
              }`}
            >
              ⚖️ Regularización
            </button>
            <button
              onClick={() => handleTabChange('CELULARES')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'CELULARES' ? 'bg-white text-[#00509d] shadow-sm font-extrabold' : 'text-white/80 hover:text-white hover:bg-white/10'
              }`}
            >
              📱 Celulares
            </button>
            <button
              onClick={() => handleTabChange('USUARIO')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1.5 cursor-pointer ${
                ['USUARIO', 'SALIDAS', 'SALIDAS_REGISTRO', 'SALIDAS_TABLA', 'TRANSFERENCIAS', 'TRANSFERENCIAS_REGISTRO', 'TRANSFERENCIAS_TABLA'].includes(activeTab) ? 'bg-white text-[#00509d] shadow-sm font-extrabold' : 'text-white/80 hover:text-white hover:bg-white/10'
              }`}
            >
              👤 Usuario
            </button>
            <button
              onClick={() => handleTabChange('CONTABLE')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'CONTABLE' ? 'bg-white text-[#00509d] shadow-sm font-extrabold' : 'text-white/80 hover:text-white hover:bg-white/10'
              }`}
            >
              📊 Rep. Contable
            </button>
            <button
              onClick={() => handleTabChange('REGULATORIO')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'REGULATORIO' ? 'bg-white text-[#00509d] shadow-sm font-extrabold' : 'text-white/80 hover:text-white hover:bg-white/10'
              }`}
            >
              🏛️ Rep. Regulatorio
            </button>
            <button
              onClick={() => handleTabChange('DASHBOARD')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'DASHBOARD' ? 'bg-white text-[#00509d] shadow-sm font-extrabold' : 'text-white/80 hover:text-white hover:bg-white/10'
              }`}
            >
              📈 Dashboard
            </button>
            <button
              onClick={() => handleTabChange('SINCRONIZAR')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'SINCRONIZAR' ? 'bg-white text-[#00509d] shadow-sm font-extrabold' : 'text-white/80 hover:text-white hover:bg-white/10'
              }`}
            >
              ☁️ Sincronizar
            </button>
          </div>
        </div>
      </header>

      <main className={`flex-1 max-w-[1920px] w-full mx-auto px-2.5 sm:px-4 py-2 sm:py-2.5 min-w-0 ${
        ['DOCUMENTOS', 'INVENTARIO', 'OBRAS', 'VEHICULOS', 'SOAT', 'CELULARES', 'INVENTARIO_FISICO', 'REGULARIZACION', 'USUARIO', 'TRANSFERENCIAS', 'TRANSFERENCIAS_REGISTRO', 'TRANSFERENCIAS_TABLA', 'SALIDAS', 'SALIDAS_REGISTRO', 'SALIDAS_TABLA', 'DASHBOARD', 'ADMIN', 'REGULATORIO'].includes(activeTab) ? 'overflow-hidden flex flex-col' : 'overflow-y-auto'
      }`}>
        <ModuleErrorBoundary key={activeTab}>
          {activeTab === 'INVENTARIO' && (
          <div className="flex-1 flex flex-col min-h-0 space-y-2 animate-fadeIn w-full max-w-full overflow-hidden">
            <ModuleHeader
              icon={Package}
              iconTone="sky"
              title="Activos Fijos"
              badge="Patrimonio"
              actions={(
                <>
                  <button type="button" onClick={() => handleExportActivosExcel(displayedActivos, 'Inventario')} className={HEADER_BTN.excel}>
                    <FileSpreadsheet className="w-3.5 h-3.5" /><span>Excel</span>
                  </button>
                  <button type="button" onClick={() => handleExportActivosPDF(displayedActivos, 'Inventario')} className={HEADER_BTN.pdf}>
                    <FileText className="w-3.5 h-3.5" /><span>PDF</span>
                  </button>
                </>
              )}
            />

            {/* KPIs interactivos homogéneos */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setFilters((prev) => ({ ...prev, estado_activo: '' }))}
                className={`text-left bg-white border rounded-xl px-3 py-1.5 shadow-xs transition-all cursor-pointer ${
                  !filters.estado_activo ? 'border-[#00B0F0] ring-2 ring-[#00B0F0]/20' : 'border-slate-200/80 hover:border-slate-300'
                }`}
              >
                <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Total encontrados</div>
                <div className="text-base font-extrabold text-slate-800 leading-tight">{displayedActivos.length}</div>
              </button>
              <button
                type="button"
                onClick={() => toggleEstadoKpi('BUENO')}
                className={`text-left bg-emerald-50/70 border rounded-xl px-3 py-1.5 shadow-xs transition-all cursor-pointer ${
                  filters.estado_activo === 'BUENO' ? 'border-emerald-500 ring-2 ring-emerald-500/20' : 'border-emerald-200/70 hover:border-emerald-300'
                }`}
              >
                <div className="text-[10px] font-bold text-emerald-700 uppercase tracking-wider">Estado Bueno</div>
                <div className="text-base font-extrabold text-emerald-800 leading-tight">{activosEstadoCounts.bueno}</div>
              </button>
              <button
                type="button"
                onClick={() => toggleEstadoKpi('REGULAR_MALO')}
                className={`text-left bg-amber-50/70 border rounded-xl px-3 py-1.5 shadow-xs transition-all cursor-pointer ${
                  filters.estado_activo === 'REGULAR_MALO' ? 'border-amber-500 ring-2 ring-amber-500/20' : 'border-amber-200/70 hover:border-amber-300'
                }`}
              >
                <div className="text-[10px] font-bold text-amber-700 uppercase tracking-wider">Regular / Malo</div>
                <div className="text-base font-extrabold text-amber-800 leading-tight">{activosEstadoCounts.regularMalo}</div>
              </button>
              <button
                type="button"
                onClick={() => toggleEstadoKpi('PARA BAJA')}
                className={`text-left bg-rose-50/70 border rounded-xl px-3 py-1.5 shadow-xs transition-all cursor-pointer ${
                  filters.estado_activo === 'PARA BAJA' ? 'border-rose-500 ring-2 ring-rose-500/20' : 'border-rose-200/70 hover:border-rose-300'
                }`}
              >
                <div className="text-[10px] font-bold text-rose-700 uppercase tracking-wider">Para Baja / Baja</div>
                <div className="text-base font-extrabold text-rose-800 leading-tight">{activosEstadoCounts.paraBaja}</div>
              </button>
              <div className="bg-sky-50/70 border border-sky-200/80 rounded-xl px-3 py-1.5 shadow-xs">
                <div className="text-[10px] font-bold text-[#0077b6] uppercase tracking-wider">Valor Libros</div>
                <div className="text-sm font-extrabold text-[#00509d] leading-tight truncate">{formatMoney(totalValorLibrosActivos)}</div>
              </div>
              <div className="bg-emerald-50/70 border border-emerald-200/80 rounded-xl px-3 py-1.5 shadow-xs">
                <div className="text-[10px] font-bold text-emerald-700 uppercase tracking-wider">Valor Neto</div>
                <div className="text-sm font-extrabold text-emerald-800 leading-tight truncate">{formatMoney(totalValorNetoActivos)}</div>
              </div>
            </div>
            
            <div className="shrink-0">
              <Filters
                filters={filters}
                onChange={setFilters}
                activeTab={activeTab}
                activos={activos}
                activeColFiltersCount={activeColFiltersCount}
                onClearColFilters={() => setColFilterResetTick(t => t + 1)}
              />
            </div>

            <div className="flex-1 min-h-0 overflow-hidden">
              <ActivosTable 
                activos={filteredActivos} 
                loading={loading} 
                error={error} 
                onEdit={handleEdit} 
                onDeleteSuccess={loadActivos} 
                onDataUpdated={loadActivos}
                activeTab={activeTab}
                onFilteredDataChange={setTableFilteredActivos}
                colFilterResetTick={colFilterResetTick}
                onActiveColFiltersCountChange={setActiveColFiltersCount}
              />
            </div>
          </div>
        )}

        {activeTab === 'OBRAS' && (
          <div className="flex-1 flex flex-col min-h-0 space-y-2 animate-fadeIn w-full max-w-full overflow-hidden">
            <ModuleHeader
              icon={HardHat}
              iconTone="amber"
              title="Obras en Curso"
              badge="Cuenta 339"
              actions={(
                <>
                  <button type="button" onClick={() => handleExportActivosExcel(displayedObras, 'Obras_En_Curso')} className={HEADER_BTN.excel}>
                    <FileSpreadsheet className="w-3.5 h-3.5" /><span>Excel</span>
                  </button>
                  <button type="button" onClick={() => handleExportActivosPDF(displayedObras, 'Obras_En_Curso')} className={HEADER_BTN.pdf}>
                    <FileText className="w-3.5 h-3.5" /><span>PDF</span>
                  </button>
                </>
              )}
            />

            {/* KPIs Obras homogéneos */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 shrink-0">
              <div className="bg-white border border-slate-200/80 rounded-xl px-3 py-1.5 shadow-xs">
                <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Total obras</div>
                <div className="text-base font-extrabold text-slate-800 leading-tight">{displayedObras.length}</div>
              </div>
              <div className="bg-sky-50/70 border border-sky-200/80 rounded-xl px-3 py-1.5 shadow-xs">
                <div className="text-[10px] font-bold text-[#0077b6] uppercase tracking-wider">Sucursales / Sedes</div>
                <div className="text-base font-extrabold text-[#00509d] leading-tight">{obrasSucursalesCount}</div>
              </div>
              <div className="bg-amber-50/70 border border-amber-200/80 rounded-xl px-3 py-1.5 shadow-xs">
                <div className="text-[10px] font-bold text-amber-700 uppercase tracking-wider">Valor Libros</div>
                <div className="text-sm font-extrabold text-amber-900 leading-tight truncate">{formatMoney(totalValorLibrosObras)}</div>
              </div>
              <div className="bg-emerald-50/70 border border-emerald-200/80 rounded-xl px-3 py-1.5 shadow-xs">
                <div className="text-[10px] font-bold text-emerald-700 uppercase tracking-wider">Valor Neto</div>
                <div className="text-sm font-extrabold text-emerald-800 leading-tight truncate">{formatMoney(totalValorNetoObras)}</div>
              </div>
            </div>
            
            <div className="shrink-0">
              <Filters
                filters={filters}
                onChange={setFilters}
                activeTab={activeTab}
                activos={activos}
                activeColFiltersCount={activeColFiltersCount}
                onClearColFilters={() => setColFilterResetTick(t => t + 1)}
              />
            </div>

            <div className="flex-1 min-h-0 overflow-hidden">
              <ActivosTable 
                activos={filteredObras} 
                loading={loading} 
                error={error} 
                onEdit={handleEdit} 
                onDeleteSuccess={loadActivos} 
                onDataUpdated={loadActivos}
                activeTab={activeTab}
                onFilteredDataChange={setTableFilteredObras}
                colFilterResetTick={colFilterResetTick}
                onActiveColFiltersCountChange={setActiveColFiltersCount}
              />
            </div>
          </div>
        )}

        {activeTab === 'CONTABLE' && (
          <ReporteContable 
            assets={activos} 
            loading={loading} 
            error={error} 
          />
        )}

        {activeTab === 'REGULATORIO' && (
          <ReporteRegulatorio 
            assets={activos} 
            loading={loading} 
            onEdit={handleEdit}
          />
        )}

        {activeTab === 'DOCUMENTOS' && (
          <div className="flex-1 flex flex-col min-h-0 space-y-4 animate-fadeIn w-full max-w-full overflow-hidden">
            <DocumentosPanel onDocumentRegistered={handleDocumentRegistered} />
          </div>
        )}

        {activeTab === 'REGISTRO' && (
          <div className="space-y-3 animate-fadeIn w-full max-w-full overflow-hidden">
            <ModuleHeader
              icon={PlusCircle}
              iconTone="sky"
              title={editingActivo ? 'Editar Activo Fijo' : 'Registrar Activo Fijo'}
              badge={editingActivo ? editingActivo.cod_patrimonial : 'Nuevo'}
            />
            
            <ActivoForm 
              onSuccess={loadActivos} 
              editingActivo={editingActivo} 
              activos={activos}
              onCancelEdit={handleCancelEdit}
              setIsDirty={setIsFormDirty}
              preSelectedDoc={preSelectedDoc}
              onClearPreSelectedDoc={() => setPreSelectedDoc(null)}
              onNavigateTab={handleTabChange}
            />
          </div>
        )}

        {activeTab === 'SINCRONIZAR' && (
          <div className="space-y-3 animate-fadeIn w-full max-w-full overflow-hidden">
            <SyncPanel />
          </div>
        )}

        {activeTab === 'CELULARES' && (
          <div className="animate-fadeIn flex flex-col flex-1 min-h-0">
            <CelularesModule />
          </div>
        )}

        {activeTab === 'VEHICULOS' && (
          <div className="animate-fadeIn flex flex-col flex-1 min-h-0">
            <VehiculosModule onNavigateTab={handleTabChange} onEditActivo={handleEdit} />
          </div>
        )}

        {activeTab === 'SOAT' && (
          <div className="animate-fadeIn flex flex-col flex-1 min-h-0">
            <SoatModule />
          </div>
        )}

        {activeTab === 'INVENTARIO_FISICO' && (
          <div className="animate-fadeIn flex flex-col flex-1 min-h-0">
            <InventarioFisicoPanel activos={activos} onDataChanged={loadActivos} />
          </div>
        )}

        {activeTab === 'REGULARIZACION' && (
          <div className="animate-fadeIn flex flex-col flex-1 min-h-0">
            <RegularizacionPanel onActivoIncorporado={loadActivos} />
          </div>
        )}

        {(activeTab === 'DASHBOARD' || activeTab === 'ADMIN') && (
          <div className="animate-fadeIn flex flex-col flex-1 min-h-0 overflow-y-auto">
            <AdminDashboard />
          </div>
        )}

        {(activeTab === 'USUARIO' || activeTab === 'SALIDAS' || activeTab === 'SALIDAS_REGISTRO' || activeTab === 'SALIDAS_TABLA') && (
          <UsuarioPanel initialModule="SALIDA" onActivosUpdated={loadActivos} />
        )}

        {(activeTab === 'TRANSFERENCIAS' || activeTab === 'TRANSFERENCIAS_REGISTRO') && (
          <UsuarioPanel initialModule="TRANSFERENCIA" initialTransfSubTab="REGISTRO" onActivosUpdated={loadActivos} />
        )}
        {activeTab === 'TRANSFERENCIAS_TABLA' && (
          <UsuarioPanel initialModule="TRANSFERENCIA" initialTransfSubTab="CONSULTAS" onActivosUpdated={loadActivos} />
        )}
        </ModuleErrorBoundary>
      </main>

      {/* Modal de Confirmación para Registrar Activo tras Guardar Documento */}
      <Modal
        open={Boolean(documentPrompt)}
        onClose={handleConfirmDocPromptNo}
        maxWidth="480px"
      >
        <div className="text-center py-2 px-1">
          <div className="w-16 h-16 bg-[#00B0F0]/10 text-[#00B0F0] rounded-full flex items-center justify-center mx-auto mb-4 shadow-inner">
            <FileText className="w-8 h-8" />
          </div>
          
          <h3 className="text-xl font-black text-slate-800 mb-2">
            Documento Guardado Exitosamente
          </h3>
          
          <p className="text-sm text-slate-600 mb-4 leading-relaxed">
            Se ha guardado el documento <span className="font-mono font-bold text-slate-800 bg-slate-100 px-2 py-0.5 rounded border border-slate-200">{documentPrompt?.n_doc}</span> correctamente.
          </p>

          <p className="text-base font-bold text-slate-800 mb-6">
            ¿Se va a registrar un activo fijo?
          </p>

          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={handleConfirmDocPromptYes}
              className="flex items-center justify-center space-x-2 px-6 py-3.5 bg-[#00B0F0] hover:bg-[#009bd4] text-white font-bold rounded-xl shadow-md hover:shadow-lg transition-all text-base active:scale-[0.98]"
            >
              <span>SÍ</span>
            </button>
            <button
              type="button"
              onClick={handleConfirmDocPromptNo}
              className="flex items-center justify-center space-x-2 px-6 py-3.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl transition-all text-base border border-slate-300/80 active:scale-[0.98]"
            >
              <span>NO</span>
            </button>
          </div>
        </div>
      </Modal>

      {/* Pie de Página */}
      <footer className="bg-white border-t border-slate-200/80 py-4 mt-8">
        <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 text-center text-[0.8125rem] text-slate-400">
          Control Patrimonial v1.0.0 © {new Date().getFullYear()} - Juan Eder Systems
        </div>
      </footer>
    </div>
  );
}
