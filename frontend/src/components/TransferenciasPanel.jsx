import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  ArrowLeftRight, Search, CheckCircle, FileText, FileSpreadsheet,
  RefreshCw, User, Building, Briefcase, Calendar, AlertCircle, Edit3, X,
  Trash2, Plus, Upload, Download, Layers, Clock, CheckCircle2, AlertTriangle, Package, RotateCcw
} from 'lucide-react';
import {
  fetchTransferencias, createTransferencia, updateTransferencia,
  updateEstadoTransferencia, deleteTransferencia, sincronizarTransferenciasWeb,
  importarTransferenciasJson, fetchActivos, fetchPersonal, fetchSucursales,
  fetchPuestos, getDashboardUrl, matchesMultiWordSearch
} from '../utils/api';
import ModuleHeader, { HEADER_BTN } from './ModuleHeader';

const SUCURSAL_ORDER = [
  'SEDE CENTRAL',
  'LA MERCED',
  'SAN RAMON',
  'SAN RAMÓN',
  'PICHANAKI',
  'SANGANI',
  'OXAPAMPA',
  'VILLA RICA',
  'SATIPO',
  'PERENE',
  'PERENÉ'
];

function sortSucursalesList(list) {
  const EXCLUDED = new Set(['SELVA CENTRAL', 'EPS SELVA CENTRAL', 'SELVA CENTRAL S.A.', 'RETIRADAS', 'SIN ASIGNAR', 'TODAS', '']);
  const cleanList = [...new Set((list || []).map(s => (s || '').trim().toUpperCase()))].filter(s => s && !EXCLUDED.has(s));
  return cleanList.sort((a, b) => {
    let idxA = SUCURSAL_ORDER.indexOf(a);
    let idxB = SUCURSAL_ORDER.indexOf(b);
    if (idxA === -1) idxA = 999;
    if (idxB === -1) idxB = 999;
    if (idxA !== idxB) return idxA - idxB;
    return a.localeCompare(b);
  });
}

function getBienesFromTransferencia(t) {
  if (t && Array.isArray(t.bienes) && t.bienes.length > 0) {
    return t.bienes;
  }
  if (t && (t.denominacion || t.cod_patrimonial)) {
    return [{
      cod_patrimonial: t.cod_patrimonial || '',
      denominacion: t.denominacion || '',
      color: 'NEGRO',
      marca: 'S/M',
      modelo: 'S/M',
      numero_serie: 'S/S',
      estado_activo: 'BUENO',
      accesorios: '—',
      es_manual: !t.cod_patrimonial
    }];
  }
  return [];
}

function parseTransferenciaOrder(item) {
  if (!item) return { year: 0, num: 0, dateStr: '', id: 0 };
  let year = 0;
  let num = 0;
  if (item.n_transferencia) {
    const str = String(item.n_transferencia).trim();
    const parts = str.split('-');
    if (parts.length === 3 && !isNaN(parts[1]) && !isNaN(parts[2])) {
      num = parseInt(parts[1], 10);
      year = parseInt(parts[2], 10);
    } else if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
      num = parseInt(parts[0], 10);
      year = parseInt(parts[1], 10);
    }
  }
  return { year, num, dateStr: item.fecha_transferencia || '', id: item.id || 0 };
}

const loadImage = (url) =>
  new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'Anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });

export async function generarTransferenciaInternaPDF(transfData, skipConfirm = false) {
  if (!skipConfirm) {
    const verificado = window.confirm('¿Ha revisado y verificado que todos los datos consignados en el formato de Transferencia Interna de Bienes son correctos antes de generar e imprimir el PDF?');
    if (!verificado) return false;
  }
  if (!window.jspdf?.jsPDF) {
    alert('La librería jsPDF no está disponible.');
    return false;
  }
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const marginX = 15;
  let posY = 12;

  const [logoImg, selloImg] = await Promise.all([
    loadImage('/logo_eps2.png'),
    loadImage('/Sello Post Firma - CP1.png')
  ]);

  // 1. Logo Mascota (18x21mm)
  if (logoImg) doc.addImage(logoImg, 'JPEG', marginX, posY, 18, 21);

  // 2. Datos Entidad
  const textX = marginX + 21;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(15, 23, 42);
  doc.text('E.P.S. "SELVA CENTRAL" S.A.', textX, posY + 5);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(7); doc.setTextColor(0, 176, 240);
  doc.text('ENTIDAD PRESTADORA DE SERVICIOS DE SANEAMIENTO', textX, posY + 9.5);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(6.5); doc.setTextColor(71, 85, 105);
  doc.text('Chanchamayo - Oxapampa - Satipo  |  RUC: N° 20121876290', textX, posY + 13.5);

  // 3. Fecha y N° Transferencia
  const dateParts = (transfData.fecha_transferencia || '').split('-');
  const fechaFmt = dateParts.length === 3 ? `${dateParts[2]}/${dateParts[1]}/${dateParts[0]}` : (transfData.fecha_transferencia || '');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(51, 65, 85);
  doc.text(`FECHA: ${fechaFmt}`, 195, posY + 5, { align: 'right' });
  if (transfData.n_transferencia) {
    doc.setFontSize(8.5); doc.setTextColor(0, 176, 240);
    doc.text(`N° TRANSF.: ${transfData.n_transferencia}`, 195, posY + 10, { align: 'right' });
  }

  // Línea separadora
  doc.setLineWidth(0.4); doc.setDrawColor(226, 232, 240);
  doc.line(15, posY + 22, 195, posY + 22);

  // 4. Título Principal
  posY += 31;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(12.5); doc.setTextColor(15, 23, 42);
  const titleStr = 'TRANSFERENCIA INTERNA DE BIENES PATRIMONIALES';
  doc.text(titleStr, 105, posY, { align: 'center' });
  const tw = doc.getTextWidth(titleStr);
  doc.setLineWidth(0.6); doc.setDrawColor(0, 176, 240);
  doc.line(105 - tw / 2, posY + 1.5, 105 + tw / 2, posY + 1.5);

  // 5. Tipo / Concepto
  posY += 9;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(0, 0, 0);
  doc.text('TIPO DE TRANSFERENCIA', marginX, posY);
  posY += 5;
  const selectedTipo = (transfData.tipo_transferencia || 'Reasignación de personal').toLowerCase();
  const tipos = ['Reasignación de personal', 'Traslado de área / sede', 'Rotación / Encargatura', 'Otros'];
  let posX = marginX;
  tipos.forEach((t, idx) => {
    const isChecked = selectedTipo === t.toLowerCase() ||
      (t === 'Otros' && !['reasignación de personal', 'traslado de área / sede', 'rotación / encargatura'].includes(selectedTipo));
    doc.setLineWidth(0.3); doc.setDrawColor(100, 100, 100); doc.setFillColor(255, 255, 255);
    doc.circle(posX + 2, posY - 1.5, 1.8, 'FD');
    if (isChecked) { doc.setFillColor(0, 176, 240); doc.circle(posX + 2, posY - 1.5, 1, 'FD'); }
    doc.setFont('helvetica', isChecked ? 'bold' : 'normal'); doc.setFontSize(7.6); doc.setTextColor(30, 41, 59);
    doc.text(t, posX + 5.5, posY - 0.5);
    posX += (idx === 0 ? 48 : idx === 1 ? 47 : idx === 2 ? 47 : 38);
  });

  posY += 7;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(0, 0, 0);
  doc.text('MOTIVO DETALLADO', marginX, posY);
  posY += 4;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(30, 41, 59);
  const splitMotivo = doc.splitTextToSize((transfData.motivo || 'REASIGNACIÓN DE PERSONAL').trim().toUpperCase(), 180);
  doc.text(splitMotivo, marginX, posY);
  posY += splitMotivo.length * 4 + 3;

  // 6. Datos del Traslado (Cedente vs Receptor)
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(0, 0, 0);
  doc.text('DATOS DEL TRASLADO (ORIGEN Y DESTINO)', marginX, posY);
  posY += 3;
  doc.autoTable({
    head: [[
      { content: 'CAMPO', styles: { halign: 'center', fontStyle: 'bold', fillColor: [51, 65, 85], textColor: [255, 255, 255] } },
      { content: 'CEDENTE / ENTREGANTE (ORIGEN)', styles: { halign: 'center', fontStyle: 'bold', fillColor: [0, 76, 150], textColor: [255, 255, 255] } },
      { content: 'RECEPTOR / NUEVO RESPONSABLE (DESTINO)', styles: { halign: 'center', fontStyle: 'bold', fillColor: [0, 176, 240], textColor: [255, 255, 255] } },
    ]],
    body: [
      ['RESPONSABLE:', (transfData.resp_origen || '—').toUpperCase(), (transfData.resp_destino || '—').toUpperCase()],
      ['CARGO / PUESTO:', (transfData.cargo_origen || '—').toUpperCase(), (transfData.cargo_destino || '—').toUpperCase()],
      ['SUCURSAL - DEP.:', (transfData.sucursal_origen || '—').toUpperCase(), (transfData.sucursal_destino || '—').toUpperCase()],
    ],
    startY: posY,
    theme: 'grid',
    styles: { fontSize: 7.5, cellPadding: 2, valign: 'middle' },
    columnStyles: {
      0: { cellWidth: 34, fontStyle: 'bold', fillColor: [241, 245, 249] },
      1: { cellWidth: 73 },
      2: { cellWidth: 73 },
    },
    margin: { left: marginX, right: marginX },
  });
  posY = doc.lastAutoTable.finalY + 5;

  // 7. Descripción de Bienes Transferidos
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(0, 0, 0);
  doc.text('DESCRIPCIÓN DE LOS BIENES TRANSFERIDOS', marginX, posY);
  posY += 3;

  const bienes = getBienesFromTransferencia(transfData);
  const headers = [
    [
      { content: 'N°', rowSpan: 2, styles: { halign: 'center', valign: 'middle', fontStyle: 'bold' } },
      { content: 'CÓD. PAT.', rowSpan: 2, styles: { halign: 'center', valign: 'middle', fontStyle: 'bold' } },
      { content: 'DENOMINACIÓN', rowSpan: 2, styles: { halign: 'center', valign: 'middle', fontStyle: 'bold' } },
      { content: 'CARACTERÍSTICAS DEL BIEN', colSpan: 4, styles: { halign: 'center', fontStyle: 'bold' } },
      { content: 'ESTADO', rowSpan: 2, styles: { halign: 'center', valign: 'middle', fontStyle: 'bold' } },
      { content: 'ACCES. / OBS.', rowSpan: 2, styles: { halign: 'center', valign: 'middle', fontStyle: 'bold' } },
    ],
    [
      { content: 'COLOR', styles: { halign: 'center', fontStyle: 'bold' } },
      { content: 'MARCA', styles: { halign: 'center', fontStyle: 'bold' } },
      { content: 'MODELO', styles: { halign: 'center', fontStyle: 'bold' } },
      { content: 'SERIE', styles: { halign: 'center', fontStyle: 'bold' } },
    ],
  ];

  doc.autoTable({
    head: headers,
    body: bienes.map((b, idx) => [
      idx + 1,
      (b.cod_patrimonial || 'MANUAL').toUpperCase(),
      (b.denominacion || '').toUpperCase(),
      (b.color || 'NEGRO').toUpperCase(),
      (b.marca || 'S/M').toUpperCase(),
      (b.modelo || 'S/M').toUpperCase(),
      (b.numero_serie || 'S/S').toUpperCase(),
      (b.estado_activo || 'BUENO').toUpperCase(),
      (b.accesorios || '—').toUpperCase(),
    ]),
    startY: posY,
    theme: 'grid',
    styles: { fontSize: 7, cellPadding: 1.8, valign: 'middle' },
    headStyles: { fillColor: [0, 176, 240], textColor: [255, 255, 255] },
    columnStyles: {
      0: { cellWidth: 9, halign: 'center', fontStyle: 'bold' },
      1: { cellWidth: 20, halign: 'center', fontStyle: 'bold' },
      2: { cellWidth: 34 },
      3: { cellWidth: 16 },
      4: { cellWidth: 18 },
      5: { cellWidth: 20 },
      6: { cellWidth: 24 },
      7: { cellWidth: 16, halign: 'center' },
      8: { cellWidth: 23 },
    },
    margin: { left: marginX, right: marginX },
  });
  posY = doc.lastAutoTable.finalY + 5;

  const pageHeight = doc.internal.pageSize.height;
  const pageWidth = doc.internal.pageSize.width;
  const contentWidth = pageWidth - marginX * 2;

  const obsText = transfData.observaciones ? transfData.observaciones.trim().toUpperCase() : 'SIN OBSERVACIONES ADICIONALES.';
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
  const splitObs = doc.splitTextToSize(obsText, contentWidth);

  const notaText = 'EL TRABAJADOR RECEPTOR ASUME LA RESPONSABILIDAD DIRECTA DE LA CUSTODIA, CONSERVACIÓN Y USO ADECUADO DE LOS BIENES PATRIMONIALES DESCRITOS, QUEDANDO SUJETO A LAS DIRECTIVAS VIGENTES DE CONTROL PATRIMONIAL DE LA EPS SELVA CENTRAL S.A. CUALQUIER TRASLADO POSTERIOR DEBERÁ SER COMUNICADO OPORTUNAMENTE A CONTROL PATRIMONIAL.';
  const padX = 3.5;
  const notaInnerWidth = contentWidth - padX * 2;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(6.8);
  const splitNota = doc.splitTextToSize(notaText, notaInnerWidth);
  const notaLineH = 3.2;
  const notaBoxH = 6.5 + splitNota.length * notaLineH + 2;

  const footerNeeded = 10 + splitObs.length * 4 + notaBoxH + 40;
  if (posY + footerNeeded > pageHeight - 10) {
    doc.addPage();
    posY = 20;
  }

  doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(0, 0, 0);
  doc.text('OBSERVACIONES:', marginX, posY);
  posY += 4;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(30, 41, 59);
  doc.text(splitObs, marginX, posY);
  posY += splitObs.length * 4 + 4;

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.25);
  doc.roundedRect(marginX, posY, contentWidth, notaBoxH, 1.5, 1.5, 'FD');
  doc.setFillColor(0, 176, 240);
  doc.rect(marginX, posY, 1.2, notaBoxH, 'F');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.setTextColor(15, 23, 42);
  doc.text('NOTA', marginX + padX, posY + 4.3);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(6.8); doc.setTextColor(30, 41, 59);
  doc.text(notaText, marginX + padX, posY + 7.8, { align: 'justify', maxWidth: notaInnerWidth, lineHeightFactor: 1.3 });

  const yLine = pageHeight - 34;
  doc.setDrawColor(150, 150, 150); doc.setLineWidth(0.25);
  doc.line(15, yLine, 65, yLine);
  doc.line(80, yLine, 130, yLine);
  doc.line(145, yLine, 195, yLine);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.2); doc.setTextColor(15, 23, 42);
  doc.text('ENTREGADO POR (CEDENTE)', 40, yLine + 4, { align: 'center' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(6.5);
  doc.text((transfData.resp_origen || '').toUpperCase().slice(0, 32), 40, yLine + 7.5, { align: 'center' });

  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.2);
  doc.text('RECIBIDO POR (RECEPTOR)', 105, yLine + 4, { align: 'center' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(6.5);
  doc.text((transfData.resp_destino || '').toUpperCase().slice(0, 32), 105, yLine + 7.5, { align: 'center' });

  doc.setFont('helvetica', 'bold'); doc.setFontSize(7.2);
  doc.text('V°B° CONTROL PATRIMONIAL', 170, yLine + 4, { align: 'center' });
  if (selloImg) doc.addImage(selloImg, 'PNG', 143, yLine - 26, 54, 25);

  const sanitize = (transfData.resp_destino || 'RECEPTOR').replace(/\s+/g, '_').toUpperCase();
  doc.save(`Transferencia_Interna_${transfData.n_transferencia || 'SN'}_${sanitize}.pdf`);
  return true;
}

export default function TransferenciasPanel({ embedded = false, initialSubTab = 'CONSULTAS', onActivosUpdated }) {
  const [activeSubTab, setActiveSubTab] = useState(initialSubTab);
  const [transferencias, setTransferencias] = useState([]);
  const [activos, setActivos] = useState([]);
  const [personalList, setPersonalList] = useState([]);
  const [sucursalesList, setSucursalesList] = useState([]);
  const [puestosList, setPuestosList] = useState([]);

  const [loading, setLoading] = useState(true);
  const [sincronizandoWeb, setSincronizandoWeb] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [successMsg, setSuccessMsg] = useState('');

  // Filtros vista Tablas y Consultas
  const [filtroSucursal, setFiltroSucursal] = useState('Todas');
  const [filtroEstado, setFiltroEstado] = useState('TODOS');
  const [searchHistory, setSearchHistory] = useState('');
  const [verBienesModal, setVerBienesModal] = useState(null);
  const [editando, setEditando] = useState(null);
  const [editFormData, setEditFormData] = useState({});
  const fileInputRef = useRef(null);

  // Estado Formulario Registro
  const [modoRegistro, setModoRegistro] = useState('SISTEMA'); // 'SISTEMA' | 'MANUAL'
  const [formFecha, setFormFecha] = useState(new Date().toISOString().split('T')[0]);
  const [formTipo, setFormTipo] = useState('Reasignación de personal');
  const [formMotivo, setFormMotivo] = useState('');

  const [formRespOrigen, setFormRespOrigen] = useState('');
  const [respOrigenSug, setRespOrigenSug] = useState([]);
  const [formCargoOrigen, setFormCargoOrigen] = useState('');
  const [formSucursalOrigen, setFormSucursalOrigen] = useState('');

  const [formRespDestino, setFormRespDestino] = useState('');
  const [respDestinoSug, setRespDestinoSug] = useState([]);
  const [formCargoDestino, setFormCargoDestino] = useState('');
  const [formSucursalDestino, setFormSucursalDestino] = useState('');
  const [formObservaciones, setFormObservaciones] = useState('');
  const [aplicarEnActivos, setAplicarEnActivos] = useState(true);

  const [searchActivo, setSearchActivo] = useState('');
  const [activoSuggestions, setActivoSuggestions] = useState([]);
  const [bienesSeleccionados, setBienesSeleccionados] = useState([]);

  useEffect(() => {
    if (initialSubTab) setActiveSubTab(initialSubTab);
  }, [initialSubTab]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [transfData, activosData, personalData, sucData, puestosData] = await Promise.all([
        fetchTransferencias().catch(() => []),
        fetchActivos().catch(() => []),
        fetchPersonal().catch(() => []),
        fetchSucursales().catch(() => []),
        fetchPuestos().catch(() => [])
      ]);
      setTransferencias(Array.isArray(transfData) ? transfData : []);
      setActivos(Array.isArray(activosData) ? activosData : []);
      if (Array.isArray(personalData)) setPersonalList(personalData);
      if (Array.isArray(sucData)) {
        const sucs = sortSucursalesList(sucData.map(s => s.label || s.sucursal));
        setSucursalesList(sucs);
      }
      if (Array.isArray(puestosData)) {
        setPuestosList([...new Set(puestosData.map(p => (p.label || '').trim().toUpperCase()).filter(Boolean))].sort());
      }
    } catch (err) {
      setError('Error al cargar datos de transferencias: ' + err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  // Nombres combinados de personal y responsables de activos
  const allPersonalNames = useMemo(() => {
    const set = new Set();
    personalList.forEach(p => {
      const lbl = (p.label || p.personal || p.nombres_completos || '').trim().toUpperCase();
      if (lbl) set.add(lbl);
    });
    activos.forEach(a => {
      const r = (a.responsable || '').trim().toUpperCase();
      if (r && r !== 'SIN ASIGNAR') set.add(r);
    });
    return [...set].sort();
  }, [personalList, activos]);

  const filterPeople = (query) => {
    const q = (query || '').trim().toUpperCase();
    if (!q) return [];
    const words = q.split(/\s+/).filter(Boolean);
    return allPersonalNames.filter(name => words.every(w => name.includes(w))).slice(0, 10);
  };

  const handleSelectRespOrigen = (nombre) => {
    setFormRespOrigen(nombre);
    setRespOrigenSug([]);
    const words = nombre.split(/\s+/).filter(Boolean);
    const assigned = activos.filter(a => {
      const r = (a.responsable || '').trim().toUpperCase();
      return r && words.every(w => r.includes(w));
    });
    if (assigned.length > 0) {
      if (assigned[0].puesto || assigned[0].unidad) {
        setFormCargoOrigen((assigned[0].puesto || assigned[0].unidad || '').toUpperCase());
      }
      if (assigned[0].sucursal) {
        setFormSucursalOrigen(assigned[0].sucursal.trim().toUpperCase());
      }
      if (modoRegistro === 'SISTEMA') {
        setBienesSeleccionados(assigned.map(a => ({
          cod_patrimonial: a.cod_patrimonial || '',
          denominacion: a.denominacion || '',
          color: a.color || 'NEGRO',
          marca: a.marca || 'S/M',
          modelo: a.modelo || 'S/M',
          numero_serie: a.numero_serie || 'S/S',
          estado_activo: a.estado_activo || 'BUENO',
          accesorios: a.caracteristicas_accesorios || '—',
          es_manual: false,
          seleccionado: true
        })));
      }
    }
  };

  const handleSelectRespDestino = (nombre) => {
    setFormRespDestino(nombre);
    setRespDestinoSug([]);
    const words = nombre.split(/\s+/).filter(Boolean);
    const match = activos.find(a => {
      const r = (a.responsable || '').trim().toUpperCase();
      return r && words.every(w => r.includes(w));
    });
    if (match) {
      if (match.puesto || match.unidad) setFormCargoDestino((match.puesto || match.unidad || '').toUpperCase());
      if (match.sucursal) setFormSucursalDestino(match.sucursal.trim().toUpperCase());
    }
  };

  const handleSearchActivoChange = (val) => {
    setSearchActivo(val);
    const q = val.trim().toUpperCase();
    if (!q) { setActivoSuggestions([]); return; }
    const words = q.split(/\s+/).filter(Boolean);
    const matches = activos.filter(a => {
      const blob = `${a.cod_patrimonial || ''} ${a.denominacion || ''} ${a.numero_serie || ''} ${a.responsable || ''}`.toUpperCase();
      return words.every(w => blob.includes(w));
    }).slice(0, 10);
    setActivoSuggestions(matches);
  };

  const handleAddSystemActivo = (a) => {
    if (!bienesSeleccionados.some(b => b.cod_patrimonial && b.cod_patrimonial === a.cod_patrimonial)) {
      setBienesSeleccionados(prev => ([
        ...prev,
        {
          cod_patrimonial: a.cod_patrimonial || '',
          denominacion: a.denominacion || '',
          color: a.color || 'NEGRO',
          marca: a.marca || 'S/M',
          modelo: a.modelo || 'S/M',
          numero_serie: a.numero_serie || 'S/S',
          estado_activo: a.estado_activo || 'BUENO',
          accesorios: a.caracteristicas_accesorios || '—',
          es_manual: false,
          seleccionado: true
        }
      ]));
      if (!formRespOrigen && a.responsable) setFormRespOrigen(a.responsable.toUpperCase());
      if (!formCargoOrigen && (a.puesto || a.unidad)) setFormCargoOrigen((a.puesto || a.unidad).toUpperCase());
      if (!formSucursalOrigen && a.sucursal) setFormSucursalOrigen(a.sucursal.toUpperCase());
    }
    setSearchActivo('');
    setActivoSuggestions([]);
  };

  const handleAddManualRow = () => {
    setBienesSeleccionados(prev => ([
      ...prev,
      {
        cod_patrimonial: '',
        denominacion: '',
        color: 'NEGRO',
        marca: 'S/M',
        modelo: 'S/M',
        numero_serie: 'S/S',
        estado_activo: 'BUENO',
        accesorios: '',
        es_manual: true,
        seleccionado: true
      }
    ]));
  };

  const switchModoRegistro = (nuevoModo) => {
    setModoRegistro(nuevoModo);
    if (nuevoModo === 'MANUAL') {
      setBienesSeleccionados([{
        cod_patrimonial: '',
        denominacion: '',
        color: 'NEGRO',
        marca: 'S/M',
        modelo: 'S/M',
        numero_serie: 'S/S',
        estado_activo: 'BUENO',
        accesorios: '',
        es_manual: true,
        seleccionado: true
      }]);
    } else {
      setBienesSeleccionados([]);
    }
  };

  const handleRegistrarTransferencia = async (e) => {
    e.preventDefault();
    if (!formFecha || !formMotivo.trim() || !formRespDestino.trim() || !formSucursalDestino) {
      alert('Complete los campos obligatorios: Fecha, Motivo, Receptor y Sucursal Destino.');
      return;
    }
    const bienesAEnviar = bienesSeleccionados
      .filter(b => b.seleccionado !== false)
      .map(({ cod_patrimonial, denominacion, color, marca, modelo, numero_serie, estado_activo, accesorios, es_manual }) => ({
        cod_patrimonial: (cod_patrimonial || '').trim().toUpperCase() || null,
        denominacion: (denominacion || '').trim().toUpperCase(),
        color: (color || 'NEGRO').trim().toUpperCase(),
        marca: (marca || 'S/M').trim().toUpperCase(),
        modelo: (modelo || 'S/M').trim().toUpperCase(),
        numero_serie: (numero_serie || 'S/S').trim().toUpperCase(),
        estado_activo: estado_activo || 'BUENO',
        accesorios: (accesorios || '—').trim().toUpperCase(),
        es_manual: Boolean(es_manual || !cod_patrimonial)
      }));

    if (bienesAEnviar.length === 0) {
      alert('Agregue al menos un bien patrimonial o registro manual para la transferencia.');
      return;
    }
    for (let i = 0; i < bienesAEnviar.length; i++) {
      if (!bienesAEnviar[i].denominacion) {
        alert(`Ingrese la denominación para el bien N° ${i + 1}.`);
        return;
      }
    }

    setSaving(true);
    setError(null);
    setSuccessMsg('');
    try {
      const payload = {
        fecha_transferencia: formFecha,
        tipo_transferencia: formTipo,
        cod_patrimonial: bienesAEnviar[0].cod_patrimonial || 'MANUAL',
        denominacion: bienesAEnviar[0].denominacion,
        resp_origen: (formRespOrigen || 'SIN ASIGNAR').trim().toUpperCase(),
        cargo_origen: (formCargoOrigen || '—').trim().toUpperCase(),
        sucursal_origen: formSucursalOrigen || 'SEDE CENTRAL',
        resp_destino: formRespDestino.trim().toUpperCase(),
        cargo_destino: (formCargoDestino || '—').trim().toUpperCase(),
        sucursal_destino: formSucursalDestino,
        motivo: formMotivo.trim(),
        observaciones: formObservaciones.trim(),
        aplicar_en_activos: aplicarEnActivos,
        bienes: bienesAEnviar
      };

      const newTransf = await createTransferencia(payload);
      setSuccessMsg(`Transferencia ${newTransf.n_transferencia} registrada exitosamente (${bienesAEnviar.length} bien/es).`);
      await generarTransferenciaInternaPDF(newTransf, true);

      setFormMotivo('');
      setFormRespOrigen('');
      setFormCargoOrigen('');
      setFormSucursalOrigen('');
      setFormRespDestino('');
      setFormCargoDestino('');
      setFormSucursalDestino('');
      setFormObservaciones('');
      setBienesSeleccionados([]);

      await loadData();
      if (aplicarEnActivos && onActivosUpdated) onActivosUpdated();
      setActiveSubTab('CONSULTAS');
    } catch (err) {
      setError(err.message || 'Error al registrar la transferencia.');
    } finally {
      setSaving(false);
    }
  };

  // Métricas y Filtrado en Tablas y Consultas
  const baseForMetrics = useMemo(() => {
    return transferencias.filter(t => {
      if (filtroSucursal !== 'Todas') {
        const sOrig = (t.sucursal_origen || '').trim().toUpperCase();
        const sDest = (t.sucursal_destino || '').trim().toUpperCase();
        if (sOrig !== filtroSucursal && sDest !== filtroSucursal) return false;
      }
      if (searchHistory.trim()) {
        const bienes = getBienesFromTransferencia(t);
        const match = matchesMultiWordSearch([
          t.n_transferencia, t.resp_origen, t.cargo_origen, t.sucursal_origen,
          t.resp_destino, t.cargo_destino, t.sucursal_destino,
          t.motivo, t.tipo_transferencia, t.estado_transferencia,
          t.cod_patrimonial, t.denominacion,
          ...bienes.flatMap(b => [b.cod_patrimonial, b.denominacion, b.marca, b.numero_serie])
        ], searchHistory);
        if (!match) return false;
      }
      return true;
    });
  }, [transferencias, filtroSucursal, searchHistory]);

  const totalTransf = baseForMetrics.length;
  const pendientesCount = baseForMetrics.filter(t => !t.estado_transferencia || t.estado_transferencia === 'PENDIENTE').length;
  const aplicadasCount = baseForMetrics.filter(t => t.estado_transferencia === 'APLICADA').length;
  const observadasCount = baseForMetrics.filter(t => t.estado_transferencia === 'OBSERVADA').length;
  const totalBienesCount = baseForMetrics.reduce((sum, t) => sum + getBienesFromTransferencia(t).length, 0);

  const historialFiltrado = useMemo(() => {
    return baseForMetrics
      .filter(t => {
        if (filtroEstado === 'TODOS') return true;
        if (filtroEstado === 'PENDIENTE') return !t.estado_transferencia || t.estado_transferencia === 'PENDIENTE';
        return t.estado_transferencia === filtroEstado;
      })
      .sort((a, b) => {
        const pA = parseTransferenciaOrder(a);
        const pB = parseTransferenciaOrder(b);
        if (pA.year !== pB.year && pA.year > 0 && pB.year > 0) return pB.year - pA.year;
        if (pA.num !== pB.num && pA.num > 0 && pB.num > 0) return pB.num - pA.num;
        if (pA.dateStr !== pB.dateStr && pA.dateStr && pB.dateStr) return pB.dateStr.localeCompare(pA.dateStr);
        return (pB.id || 0) - (pA.id || 0);
      });
  }, [baseForMetrics, filtroEstado]);

  const handleSincronizarGitHub = async () => {
    setSincronizandoWeb(true);
    try {
      const res = await sincronizarTransferenciasWeb();
      if (res.status === 'offline') {
        alert('⚠️ No se puede conectar con GitHub para descargar las solicitudes web. Verifique su conexión.');
      } else {
        alert(`✅ ${res.message || 'Sincronización de transferencias completada.'}`);
      }
      await loadData();
    } catch (err) {
      alert('⚠️ ' + (err.message || 'Error al sincronizar desde GitHub.'));
    } finally {
      setSincronizandoWeb(false);
    }
  };

  const handleImportJsonFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await importarTransferenciasJson(parsed);
      alert(`✅ ${res.message || 'Importación completada.'}`);
      await loadData();
    } catch (err) {
      alert('Error al importar JSON: ' + err.message);
    } finally {
      e.target.value = '';
    }
  };

  const handleExportExcel = () => {
    if (!window.XLSX) { alert('La librería SheetJS no está cargada.'); return; }
    const sheetData = historialFiltrado.map(t => {
      const bienes = getBienesFromTransferencia(t);
      return {
        'N° Transferencia': t.n_transferencia,
        'Fecha': t.fecha_transferencia,
        'Tipo': t.tipo_transferencia || 'Reasignación de personal',
        'Cedente (Origen)': t.resp_origen || '—',
        'Cargo Origen': t.cargo_origen || '—',
        'Sucursal Origen': t.sucursal_origen || '—',
        'Receptor (Destino)': t.resp_destino,
        'Cargo Destino': t.cargo_destino || '—',
        'Sucursal Destino': t.sucursal_destino || '—',
        'Cant. Bienes': bienes.length,
        'Bienes': bienes.map(b => `${b.cod_patrimonial || 'MANUAL'}: ${b.denominacion}`).join(' | '),
        'Motivo': t.motivo,
        'Estado': t.estado_transferencia || 'PENDIENTE',
        'Obs. Control': t.obs_control || '',
        'Origen': t.origen_registro || 'APP'
      };
    });
    const ws = window.XLSX.utils.json_to_sheet(sheetData);
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, ws, 'Transferencias');
    window.XLSX.writeFile(wb, `Historial_Transferencias_${new Date().toISOString().split('T')[0]}.xlsx`);
  };

  const handleExportPDFMasivo = () => {
    if (!window.jspdf?.jsPDF) { alert('La librería jsPDF no está cargada.'); return; }
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'landscape', format: 'a4' });
    doc.setFont('helvetica', 'bold'); doc.setFontSize(14);
    doc.text('EPS SELVA CENTRAL - CONTROL PATRIMONIAL', 14, 15);
    doc.setFontSize(11);
    doc.text('HISTORIAL GENERAL DE TRANSFERENCIAS INTERNAS DE BIENES', 14, 21);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
    doc.text(`Fecha de Reporte: ${new Date().toLocaleDateString('es-PE')}`, 14, 27);
    doc.autoTable({
      startY: 32,
      head: [['N° Transf.', 'Fecha', 'Cedente (Origen)', 'Receptor (Destino)', 'Sucursal Destino', 'Motivo', 'Bienes', 'Estado']],
      body: historialFiltrado.map(t => [
        t.n_transferencia,
        (t.fecha_transferencia || '').split('-').reverse().join('/'),
        (t.resp_origen || '—').toUpperCase(),
        (t.resp_destino || '—').toUpperCase(),
        (t.sucursal_destino || '—').toUpperCase(),
        t.motivo || '—',
        getBienesFromTransferencia(t).length,
        t.estado_transferencia || 'PENDIENTE'
      ]),
      theme: 'grid',
      headStyles: { fillColor: [0, 176, 240], textColor: [255, 255, 255], fontStyle: 'bold' },
      styles: { fontSize: 8, cellPadding: 2.5 },
    });
    doc.save(`Historial_Transferencias_${new Date().toISOString().split('T')[0]}.pdf`);
  };

  const handleSaveEdit = async (e) => {
    e.preventDefault();
    if (!editando) return;
    try {
      await updateTransferencia(editando.id, editFormData);
      setEditando(null);
      await loadData();
    } catch (err) {
      alert('Error al actualizar: ' + err.message);
    }
  };

  const tipoBadge = (tipo) => {
    const map = {
      'reasignación de personal': 'bg-blue-50 text-blue-700 border border-blue-100',
      'traslado de área / sede': 'bg-indigo-50 text-indigo-700 border border-indigo-100',
      'rotación / encargatura': 'bg-amber-50 text-amber-700 border border-amber-100',
    };
    return map[(tipo || '').toLowerCase()] || 'bg-slate-100 text-slate-600';
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 space-y-2 animate-fadeIn w-full max-w-full overflow-hidden">
      <datalist id="datalist-puestos-transf">
        {puestosList.map(p => <option key={p} value={p} />)}
      </datalist>
      <input ref={fileInputRef} type="file" accept=".json,application/json" onChange={handleImportJsonFile} className="hidden" />

      {!embedded && (
        <ModuleHeader
          icon={ArrowLeftRight}
          iconTone="sky"
          title="Transferencia Interna de Bienes"
          badge="V°B° y Reasignación"
          tabs={(
            <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg border border-slate-200/80 ml-1">
              <button
                type="button"
                onClick={() => setActiveSubTab('CONSULTAS')}
                className={`px-2.5 py-1 text-xs font-bold rounded-md transition-all border-none cursor-pointer ${
                  activeSubTab === 'CONSULTAS' ? 'bg-[#00B0F0] text-white shadow-xs' : 'text-slate-600 hover:text-slate-900 bg-transparent'
                }`}
              >
                Consulta
              </button>
              <button
                type="button"
                onClick={() => setActiveSubTab('REGISTRO')}
                className={`px-2.5 py-1 text-xs font-bold rounded-md transition-all border-none cursor-pointer ${
                  activeSubTab === 'REGISTRO' ? 'bg-[#00B0F0] text-white shadow-xs' : 'text-slate-600 hover:text-slate-900 bg-transparent'
                }`}
              >
                Registro
              </button>
            </div>
          )}
        />
      )}

      {error && (
        <div className="flex items-center space-x-2 bg-rose-50 border border-rose-200 text-rose-800 px-3 py-2 rounded-xl text-xs shrink-0">
          <AlertCircle className="w-4 h-4 text-rose-500 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {successMsg && (
        <div className="flex items-center space-x-2 bg-emerald-50 border border-emerald-200 text-emerald-800 px-3 py-2 rounded-xl text-xs shrink-0">
          <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* VISTA CONSULTAS */}
      {activeSubTab === 'CONSULTAS' && (
        <div className="flex-1 flex flex-col min-h-0 space-y-2">
          {/* 5 KPI Cards (primero, homogéneo con Salida de Bienes y el resto de módulos) */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 shrink-0">
            <div onClick={() => setFiltroEstado('TODOS')} className={`flex items-center gap-2.5 px-3 py-1.5 rounded-xl border cursor-pointer transition-all ${filtroEstado === 'TODOS' ? 'border-[#00B0F0] ring-2 ring-[#00B0F0]/20 bg-sky-50/40' : 'border-slate-200 bg-white'}`}>
              <div className="w-7 h-7 rounded-lg bg-sky-50 text-[#00B0F0] flex items-center justify-center shrink-0"><Layers className="w-4 h-4" /></div>
              <div>
                <p className="text-base font-black text-slate-900 leading-none">{totalTransf}</p>
                <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mt-0.5">Total Transfer.</p>
              </div>
            </div>
            <div onClick={() => setFiltroEstado(filtroEstado === 'PENDIENTE' ? 'TODOS' : 'PENDIENTE')} className={`flex items-center gap-2.5 px-3 py-1.5 rounded-xl border cursor-pointer transition-all ${filtroEstado === 'PENDIENTE' ? 'border-amber-500 ring-2 ring-amber-500/20 bg-amber-50/30' : 'border-slate-200 bg-white'}`}>
              <div className="w-7 h-7 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center shrink-0"><Clock className="w-4 h-4" /></div>
              <div>
                <p className="text-base font-black text-amber-700 leading-none">{pendientesCount}</p>
                <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mt-0.5">Pendientes (V°B°)</p>
              </div>
            </div>
            <div onClick={() => setFiltroEstado(filtroEstado === 'APLICADA' ? 'TODOS' : 'APLICADA')} className={`flex items-center gap-2.5 px-3 py-1.5 rounded-xl border cursor-pointer transition-all ${filtroEstado === 'APLICADA' ? 'border-emerald-500 ring-2 ring-emerald-500/20 bg-emerald-50/30' : 'border-slate-200 bg-white'}`}>
              <div className="w-7 h-7 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0"><CheckCircle2 className="w-4 h-4" /></div>
              <div>
                <p className="text-base font-black text-emerald-700 leading-none">{aplicadasCount}</p>
                <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mt-0.5">Aplicadas</p>
              </div>
            </div>
            <div onClick={() => setFiltroEstado(filtroEstado === 'OBSERVADA' ? 'TODOS' : 'OBSERVADA')} className={`flex items-center gap-2.5 px-3 py-1.5 rounded-xl border cursor-pointer transition-all ${filtroEstado === 'OBSERVADA' ? 'border-rose-500 ring-2 ring-rose-500/20 bg-rose-50/30' : 'border-slate-200 bg-white'}`}>
              <div className="w-7 h-7 rounded-lg bg-rose-50 text-rose-600 flex items-center justify-center shrink-0"><AlertTriangle className="w-4 h-4" /></div>
              <div>
                <p className="text-base font-black text-rose-700 leading-none">{observadasCount}</p>
                <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mt-0.5">Observadas</p>
              </div>
            </div>
            <div className="flex items-center gap-2.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white">
              <div className="w-7 h-7 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0"><Package className="w-4 h-4" /></div>
              <div>
                <p className="text-base font-black text-indigo-700 leading-none">{totalBienesCount}</p>
                <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mt-0.5">Bienes Transfer.</p>
              </div>
            </div>
          </div>

          {/* Barra de Filtros y Acciones */}
          <div className="flex flex-wrap items-center justify-between gap-2 bg-white p-2 rounded-xl border border-slate-200/80 shadow-2xs shrink-0">
            <div className="flex flex-wrap items-center gap-1.5 flex-1 min-w-[240px]">
              {embedded && (
                <div className="flex items-center gap-0.5 bg-slate-100 p-0.5 rounded-lg border border-slate-200/80">
                  <button
                    type="button"
                    onClick={() => setActiveSubTab('CONSULTAS')}
                    className="h-7 px-2.5 text-[11px] font-bold rounded-md bg-[#00B0F0] text-white shadow-2xs border-none cursor-pointer"
                  >
                    Consulta
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveSubTab('REGISTRO')}
                    className="h-7 px-2.5 text-[11px] font-bold rounded-md text-slate-600 hover:text-slate-900 bg-transparent border-none cursor-pointer"
                  >
                    Registro
                  </button>
                </div>
              )}
              <div className="relative flex-1 min-w-[170px] max-w-xs">
                <Search className="w-3.5 h-3.5 text-[#00B0F0] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchHistory}
                  onChange={e => setSearchHistory(e.target.value)}
                  placeholder="Buscar transferencia, cedente, bien..."
                  className="w-full h-8 rounded-lg border border-slate-200 pl-8 pr-7 bg-slate-50 focus:bg-white text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#00B0F0]/20 focus:border-[#00B0F0]"
                />
                {searchHistory && (
                  <button
                    type="button"
                    onClick={() => setSearchHistory('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-rose-500 border-none bg-transparent cursor-pointer"
                    title="Limpiar búsqueda"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <select
                value={filtroSucursal}
                onChange={e => setFiltroSucursal(e.target.value)}
                className="h-8 rounded-lg border border-slate-200 px-2.5 bg-slate-50 focus:bg-white text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-[#00B0F0]/20 focus:border-[#00B0F0] cursor-pointer"
              >
                <option value="Todas">Todas las Sucursales</option>
                {sucursalesList.map(s => <option key={s} value={s}>{s}</option>)}
              </select>

              {(searchHistory || filtroSucursal !== 'Todas' || filtroEstado !== 'TODOS') && (
                <button
                  type="button"
                  onClick={() => { setSearchHistory(''); setFiltroSucursal('Todas'); setFiltroEstado('TODOS'); }}
                  className="h-8 px-2.5 bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" /><span>Limpiar</span>
                </button>
              )}

              <div className="h-8 flex items-center gap-1 bg-sky-50 border border-sky-200/80 rounded-lg px-2.5 text-[11px] font-bold text-[#0077b6]">
                <span>Mostrando <strong className="text-[#00509d] font-mono">{historialFiltrado.length}</strong> de <strong className="text-[#00509d] font-mono">{transferencias.length}</strong></span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleSincronizarGitHub}
                disabled={sincronizandoWeb}
                className="h-8 px-2.5 inline-flex items-center gap-1 bg-sky-50 hover:bg-sky-100 text-[#0077b6] border border-sky-200 font-bold rounded-lg text-xs cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${sincronizandoWeb ? 'animate-spin' : ''}`} />
                <span>{sincronizandoWeb ? 'Sincronizando...' : 'Sync Web'}</span>
              </button>
              <button type="button" onClick={() => fileInputRef.current?.click()} className={HEADER_BTN.secondary}>
                <Upload className="w-3.5 h-3.5" /><span>JSON</span>
              </button>
              <button type="button" onClick={handleExportExcel} className={HEADER_BTN.excel}>
                <FileSpreadsheet className="w-3.5 h-3.5" /><span>Excel</span>
              </button>
              <button type="button" onClick={handleExportPDFMasivo} className={HEADER_BTN.pdf}>
                <FileText className="w-3.5 h-3.5" /><span>PDF</span>
              </button>
              <button type="button" onClick={loadData} title="Actualizar historial" className={HEADER_BTN.refresh}>
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#00B0F0]' : ''}`} />
              </button>
              <a
                href={`${getDashboardUrl()}#usuario-transferencia`}
                target="_blank"
                rel="noreferrer"
                className={`${HEADER_BTN.primary} no-underline`}
              >
                <Plus className="w-3.5 h-3.5" /><span>Nuevo (Public)</span>
              </a>
            </div>
          </div>

          {/* Tabla */}
          <div className="flex-1 overflow-auto min-h-0 bg-white rounded-xl border border-slate-200 shadow-xs">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-[#00B0F0] text-white font-bold uppercase tracking-wider text-[10px] sticky top-0 z-10 shadow-md">
                <tr>
                  <th className="p-3 w-32">N° Transf.</th>
                  <th className="p-3 w-24">Fecha</th>
                  <th className="p-3">Cedente (Origen)</th>
                  <th className="p-3">Receptor (Destino)</th>
                  <th className="p-3">Motivo / Tipo</th>
                  <th className="p-3 w-24 text-center">Bienes</th>
                  <th className="p-3 w-40 text-center">Estado / Control</th>
                  <th className="p-3 w-40 text-center">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading && (
                  <tr>
                    <td colSpan={8} className="p-10 text-center text-slate-400 font-medium">
                      <RefreshCw className="w-4 h-4 animate-spin inline mr-2 text-brand-500" />
                      Cargando transferencias...
                    </td>
                  </tr>
                )}
                {!loading && historialFiltrado.length === 0 && (
                  <tr>
                    <td colSpan={8} className="p-12 text-center text-slate-400 font-medium">
                      No se encontraron solicitudes de transferencia interna registradas.
                    </td>
                  </tr>
                )}
                {!loading && historialFiltrado.map(t => {
                  const bienes = getBienesFromTransferencia(t);
                  const estado = t.estado_transferencia || 'PENDIENTE';
                  return (
                    <tr key={t.id || t.n_transferencia} className="hover:bg-slate-50/70 transition-colors align-middle">
                      <td className="px-2.5 py-2 font-black text-brand-600 font-mono text-xs whitespace-nowrap">
                        <div>{t.n_transferencia}</div>
                        {t.origen_registro === 'PUBLIC' && (
                          <span className="inline-block mt-0.5 text-[9px] font-extrabold px-1.5 py-0.2 rounded bg-cyan-50 text-cyan-700 border border-cyan-200">WEB</span>
                        )}
                      </td>
                      <td className="px-2.5 py-2 text-slate-600 font-semibold text-[11px] whitespace-nowrap">
                        {(t.fecha_transferencia || '').split('-').reverse().join('/')}
                      </td>
                      <td className="px-2.5 py-2">
                        <div className="font-bold text-rose-700 text-[11px]">{(t.resp_origen || '—').toUpperCase()}</div>
                        <div className="text-[10px] text-slate-500">{t.cargo_origen || '—'} · {t.sucursal_origen || '—'}</div>
                      </td>
                      <td className="px-2.5 py-2">
                        <div className="font-bold text-emerald-700 text-[11px]">{(t.resp_destino || '—').toUpperCase()}</div>
                        <div className="text-[10px] text-slate-500">{t.cargo_destino || '—'} · {t.sucursal_destino || '—'}</div>
                      </td>
                      <td className="px-2.5 py-2 max-w-[240px]">
                        <span className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-[9px] font-bold mb-0.5 ${tipoBadge(t.tipo_transferencia)}`}>
                          {t.tipo_transferencia || 'Reasignación de personal'}
                        </span>
                        <div className="text-slate-700 truncate text-[11px] font-medium" title={t.motivo || ''}>{t.motivo || '—'}</div>
                      </td>
                      <td className="px-2.5 py-2 text-center">
                        <button
                          type="button"
                          onClick={() => setVerBienesModal(t)}
                          title="Ver detalle de bienes"
                          className="bg-slate-100 hover:bg-brand-50 text-slate-800 hover:text-brand-700 border border-slate-200 font-extrabold px-2 py-1 rounded-lg text-[10px] cursor-pointer transition-colors"
                        >
                          {bienes.length} {bienes.length === 1 ? 'bien' : 'bienes'}
                        </button>
                      </td>
                      <td className="px-2.5 py-2 text-center">
                        <select
                          value={estado}
                          onChange={async (e) => {
                            const newEstado = e.target.value;
                            if (newEstado === 'APLICADA' && estado !== 'APLICADA') {
                              const ok = window.confirm(
                                `¿Confirmar V°B° y APLICAR la transferencia ${t.n_transferencia}?\n\nLos bienes con código patrimonial del sistema pasarán a nombre de ${t.resp_destino} en Activos Fijos.`
                              );
                              if (!ok) return;
                            }
                            let newObs = t.obs_control || '';
                            if (newEstado === 'OBSERVADA') {
                              const userObs = window.prompt('Ingrese observación de control patrimonial:', newObs);
                              if (userObs !== null) newObs = userObs.trim();
                            }
                            try {
                              const res = await updateEstadoTransferencia(t.id, { estado_transferencia: newEstado, obs_control: newObs });
                              setTransferencias(prev => prev.map(item => item.id === t.id ? res.transferencia : item));
                              if (newEstado === 'APLICADA') {
                                alert(`✅ Transferencia aplicada. Se actualizaron ${res.activos_actualizados || 0} activo(s) en Activos Fijos.`);
                                if (onActivosUpdated) onActivosUpdated();
                              }
                            } catch (err) {
                              alert('Error al actualizar estado: ' + err.message);
                            }
                          }}
                          className={`px-2 py-1 rounded text-[10px] font-bold border cursor-pointer focus:outline-none ${
                            estado === 'APLICADA' ? 'bg-emerald-50 text-emerald-700 border-emerald-300' :
                            estado === 'OBSERVADA' ? 'bg-amber-50 text-amber-700 border-amber-300' :
                            estado === 'ANULADA' ? 'bg-slate-100 text-slate-500 border-slate-300' :
                            'bg-blue-50 text-blue-700 border-blue-300'
                          }`}
                        >
                          <option value="PENDIENTE">🟡 PENDIENTE</option>
                          <option value="APLICADA">🟢 APLICADA</option>
                          <option value="OBSERVADA">🟠 OBSERVADA</option>
                          <option value="ANULADA">⚫ ANULADA</option>
                        </select>
                        {t.obs_control && (
                          <div className="text-[9px] text-amber-700 italic mt-0.5 truncate max-w-[130px] mx-auto" title={t.obs_control}>
                            {t.obs_control}
                          </div>
                        )}
                      </td>
                      <td className="px-2.5 py-2 text-center">
                        <div className="flex items-center justify-center gap-1">
                          <button
                            type="button"
                            onClick={() => generarTransferenciaInternaPDF(t)}
                            className="flex items-center gap-1 bg-slate-900 hover:bg-slate-700 text-white font-bold py-1 px-2 rounded-md text-[10px] cursor-pointer border-none"
                          >
                            <Download className="w-3 h-3" /> PDF
                          </button>
                          <button
                            type="button"
                            onClick={() => { setEditando(t); setEditFormData(t); }}
                            className="flex items-center gap-1 bg-brand-50 hover:bg-brand-100 text-brand-700 border border-brand-200 font-bold py-1 px-2 rounded-md text-[10px] cursor-pointer"
                          >
                            <Edit3 className="w-3 h-3" /> Editar
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              if (window.confirm(`¿Eliminar transferencia ${t.n_transferencia}?`)) {
                                try {
                                  await deleteTransferencia(t.id);
                                  setTransferencias(prev => prev.filter(x => x.id !== t.id));
                                } catch (err) {
                                  alert('Error al eliminar: ' + err.message);
                                }
                              }
                            }}
                            className="flex items-center bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold py-1 px-2 rounded-md text-[10px] cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* VISTA REGISTRO MULTI-BIEN */}
      {activeSubTab === 'REGISTRO' && (
        <form onSubmit={handleRegistrarTransferencia} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-white p-3 rounded-2xl border border-slate-200 shadow-xs">
            <div className="flex flex-wrap items-center gap-2">
              {embedded && (
                <div className="flex items-center gap-0.5 bg-slate-100 p-0.5 rounded-lg border border-slate-200/80">
                  <button
                    type="button"
                    onClick={() => setActiveSubTab('CONSULTAS')}
                    className="h-7 px-2.5 text-[11px] font-bold rounded-md text-slate-600 hover:text-slate-900 bg-transparent border-none cursor-pointer"
                  >
                    Consulta
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveSubTab('REGISTRO')}
                    className="h-7 px-2.5 text-[11px] font-bold rounded-md bg-[#00B0F0] text-white shadow-2xs border-none cursor-pointer"
                  >
                    Registro
                  </button>
                </div>
              )}
              <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200">
                <button
                  type="button"
                  onClick={() => switchModoRegistro('SISTEMA')}
                  className={`px-3 py-1 text-xs font-bold rounded-lg border-none cursor-pointer transition-all ${
                    modoRegistro === 'SISTEMA' ? 'bg-brand-500 text-white shadow-xs' : 'text-slate-600 hover:bg-white bg-transparent'
                  }`}
                >
                  ⚡ Opción 1: Filtrar Sistema
                </button>
                <button
                  type="button"
                  onClick={() => switchModoRegistro('MANUAL')}
                  className={`px-3 py-1 text-xs font-bold rounded-lg border-none cursor-pointer transition-all ${
                    modoRegistro === 'MANUAL' ? 'bg-brand-500 text-white shadow-xs' : 'text-slate-600 hover:bg-white bg-transparent'
                  }`}
                >
                  ✍️ Opción 2: Manual
                </button>
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer bg-emerald-50 border border-emerald-200 px-3 py-1.5 rounded-xl">
              <input
                type="checkbox"
                checked={aplicarEnActivos}
                onChange={e => setAplicarEnActivos(e.target.checked)}
                className="w-4 h-4 text-emerald-600 rounded cursor-pointer"
              />
              <span>Aplicar cambio de responsable en Activos Fijos al guardar</span>
            </label>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Columna Izquierda */}
            <div className="lg:col-span-4 space-y-3.5">
              <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs space-y-3">
                <h4 className="font-extrabold text-xs text-slate-800 uppercase tracking-wider border-b border-slate-100 pb-1.5">Información General</h4>
                <div>
                  <label className="block text-[10px] font-extrabold text-slate-500 uppercase tracking-wider mb-1">Fecha Transferencia *</label>
                  <input type="date" required value={formFecha} onChange={e => setFormFecha(e.target.value)} className="w-full rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold" />
                </div>
                <div>
                  <label className="block text-[10px] font-extrabold text-slate-500 uppercase tracking-wider mb-1">Tipo de Transferencia *</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {['Reasignación de personal', 'Traslado de área / sede', 'Rotación / Encargatura', 'Otros'].map(tipo => (
                      <label key={tipo} className="flex items-center gap-1.5 p-1.5 border border-slate-200 rounded-xl text-[11px] font-semibold text-slate-700 cursor-pointer hover:bg-slate-50">
                        <input type="radio" name="transf_tipo_react" value={tipo} checked={formTipo === tipo} onChange={e => setFormTipo(e.target.value)} />
                        <span>{tipo}</span>
                      </label>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="block text-[10px] font-extrabold text-slate-500 uppercase tracking-wider mb-1">Motivo Detallado *</label>
                  <textarea rows={2} required value={formMotivo} onChange={e => setFormMotivo(e.target.value)} placeholder="Describa el motivo del traslado..." className="w-full rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold resize-none" />
                </div>
              </div>

              <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs space-y-3">
                <h4 className="font-extrabold text-xs text-rose-700 uppercase tracking-wider border-b border-slate-100 pb-1.5">Usuario Cedente (Entrega)</h4>
                <div className="relative">
                  <label className="block text-[10px] font-extrabold text-slate-500 uppercase tracking-wider mb-1">Responsable Origen</label>
                  <input
                    type="text"
                    value={formRespOrigen}
                    onChange={e => { setFormRespOrigen(e.target.value); setRespOrigenSug(filterPeople(e.target.value)); }}
                    placeholder="Filtrar quien entrega..."
                    className="w-full rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold"
                  />
                  {respOrigenSug.length > 0 && (
                    <div className="absolute left-0 right-0 z-30 bg-white border border-slate-200 rounded-xl shadow-lg mt-1 max-h-44 overflow-y-auto">
                      {respOrigenSug.map(name => (
                        <div key={name} onClick={() => handleSelectRespOrigen(name)} className="p-2 hover:bg-brand-50 cursor-pointer text-xs font-bold text-slate-800 border-b border-slate-100 last:border-b-0">
                          {name}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] font-extrabold text-slate-500 uppercase tracking-wider mb-1">Puesto Origen</label>
                    <input type="text" list="datalist-puestos-transf" value={formCargoOrigen} onChange={e => setFormCargoOrigen(e.target.value)} placeholder="Puesto..." className="w-full rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-extrabold text-slate-500 uppercase tracking-wider mb-1">Sucursal Origen</label>
                    <select value={formSucursalOrigen} onChange={e => setFormSucursalOrigen(e.target.value)} className="w-full rounded-xl border border-slate-200 px-2 py-1.5 text-xs font-semibold bg-white">
                      <option value="">-- Seleccionar --</option>
                      {sucursalesList.map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </div>
                </div>
              </div>

              <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs space-y-3">
                <h4 className="font-extrabold text-xs text-emerald-700 uppercase tracking-wider border-b border-slate-100 pb-1.5">Usuario Receptor (Recibe)</h4>
                <div className="relative">
                  <label className="block text-[10px] font-extrabold text-slate-500 uppercase tracking-wider mb-1">Nuevo Responsable *</label>
                  <input
                    type="text"
                    required
                    value={formRespDestino}
                    onChange={e => { setFormRespDestino(e.target.value); setRespDestinoSug(filterPeople(e.target.value)); }}
                    placeholder="Filtrar quien recibe..."
                    className="w-full rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold"
                  />
                  {respDestinoSug.length > 0 && (
                    <div className="absolute left-0 right-0 z-30 bg-white border border-slate-200 rounded-xl shadow-lg mt-1 max-h-44 overflow-y-auto">
                      {respDestinoSug.map(name => (
                        <div key={name} onClick={() => handleSelectRespDestino(name)} className="p-2 hover:bg-emerald-50 cursor-pointer text-xs font-bold text-slate-800 border-b border-slate-100 last:border-b-0">
                          {name}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] font-extrabold text-slate-500 uppercase tracking-wider mb-1">Puesto Destino</label>
                    <input type="text" list="datalist-puestos-transf" value={formCargoDestino} onChange={e => setFormCargoDestino(e.target.value)} placeholder="Puesto..." className="w-full rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-extrabold text-slate-500 uppercase tracking-wider mb-1">Sucursal Destino *</label>
                    <select required value={formSucursalDestino} onChange={e => setFormSucursalDestino(e.target.value)} className="w-full rounded-xl border border-slate-200 px-2 py-1.5 text-xs font-semibold bg-white">
                      <option value="">-- Seleccionar --</option>
                      {sucursalesList.map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-[10px] font-extrabold text-slate-500 uppercase tracking-wider mb-1">Observaciones</label>
                  <input type="text" value={formObservaciones} onChange={e => setFormObservaciones(e.target.value)} placeholder="Opcional..." className="w-full rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold" />
                </div>
              </div>
            </div>

            {/* Columna Derecha: Tabla multi-bien */}
            <div className="lg:col-span-8 space-y-3.5">
              <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h4 className="font-extrabold text-xs text-slate-900 uppercase tracking-wider">Bienes Patrimoniales a Transferir</h4>
                    <span className="bg-slate-100 text-slate-700 px-2 py-0.5 rounded-full text-[11px] font-bold border border-slate-200">
                      {bienesSeleccionados.filter(b => b.seleccionado !== false).length} Seleccionados
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleAddManualRow}
                    className="px-3 py-1.5 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl border border-slate-300 cursor-pointer"
                  >
                    + Agregar Fila Manual
                  </button>
                </div>

                {modoRegistro === 'SISTEMA' && (
                  <div className="relative">
                    <label className="block text-[10px] font-extrabold text-slate-500 uppercase tracking-wider mb-1">Buscar Activo por Código, Denominación o Serie</label>
                    <input
                      type="text"
                      value={searchActivo}
                      onChange={e => handleSearchActivoChange(e.target.value)}
                      placeholder="Ej: 742205560002 o LAPTOP..."
                      className="w-full rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold"
                    />
                    {activoSuggestions.length > 0 && (
                      <div className="absolute left-0 right-0 z-30 bg-white border border-slate-200 rounded-xl shadow-xl mt-1 max-h-52 overflow-y-auto divide-y divide-slate-100">
                        {activoSuggestions.map(a => (
                          <div key={a.cod_patrimonial} onClick={() => handleAddSystemActivo(a)} className="p-2.5 hover:bg-brand-50 cursor-pointer text-xs">
                            <div className="flex justify-between font-bold text-brand-700 font-mono">
                              <span>{a.cod_patrimonial}</span>
                              <span className="text-slate-500 font-sans">{a.sucursal || 'SEDE CENTRAL'}</span>
                            </div>
                            <div className="font-semibold text-slate-800 truncate">{a.denominacion}</div>
                            <div className="text-[10px] text-slate-400">Resp: {a.responsable || 'SIN ASIGNAR'} · Serie: {a.numero_serie || 'S/S'}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="overflow-x-auto border border-slate-200 rounded-xl">
                  <table className="numeracion-propia w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-100 text-slate-700 font-extrabold uppercase text-[10px] tracking-wider">
                      <tr>
                        <th className="p-2 w-8 text-center">N°</th>
                        {modoRegistro === 'SISTEMA' && <th className="p-2 w-10 text-center">Inc.</th>}
                        <th className="p-2 w-28">Cód. Pat.</th>
                        <th className="p-2 min-w-[150px]">Denominación *</th>
                        <th className="p-2 w-20">Color</th>
                        <th className="p-2 w-20">Marca</th>
                        <th className="p-2 w-20">Modelo</th>
                        <th className="p-2 w-24">Serie</th>
                        <th className="p-2 w-22 text-center">Estado</th>
                        <th className="p-2 w-28">Acces. / Obs.</th>
                        <th className="p-2 w-10 text-center">Quitar</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {bienesSeleccionados.length === 0 ? (
                        <tr>
                          <td colSpan={modoRegistro === 'SISTEMA' ? 11 : 10} className="p-6 text-center text-slate-400 text-xs font-semibold">
                            Seleccione un cedente o busque bienes arriba, o haga clic en "+ Agregar Fila Manual".
                          </td>
                        </tr>
                      ) : bienesSeleccionados.map((b, idx) => {
                        const updateRow = (field, val) => {
                          setBienesSeleccionados(prev => prev.map((row, rIdx) => rIdx === idx ? { ...row, [field]: val } : row));
                        };
                        return (
                          <tr key={idx} className="hover:bg-slate-50 align-middle">
                            <td className="p-2 text-center font-bold text-slate-500">{idx + 1}</td>
                            {modoRegistro === 'SISTEMA' && (
                              <td className="p-2 text-center">
                                <input type="checkbox" checked={b.seleccionado !== false} onChange={e => updateRow('seleccionado', e.target.checked)} className="w-4 h-4 cursor-pointer" />
                              </td>
                            )}
                            <td className="p-2">
                              {b.es_manual ? (
                                <input type="text" value={b.cod_patrimonial} onChange={e => updateRow('cod_patrimonial', e.target.value)} placeholder="Opcional" className="w-full px-2 py-1 text-xs border border-slate-200 rounded font-mono" />
                              ) : (
                                <span className="font-mono font-bold text-brand-600">{b.cod_patrimonial}</span>
                              )}
                            </td>
                            <td className="p-2">
                              {b.es_manual ? (
                                <input type="text" value={b.denominacion} onChange={e => updateRow('denominacion', e.target.value)} placeholder="Ej: ESCRITORIO..." className="w-full px-2 py-1 text-xs font-semibold border border-slate-200 rounded" />
                              ) : (
                                <span className="font-semibold text-slate-800">{b.denominacion}</span>
                              )}
                            </td>
                            <td className="p-2"><input type="text" value={b.color} onChange={e => updateRow('color', e.target.value)} className="w-full px-2 py-1 text-xs border border-slate-200 rounded" /></td>
                            <td className="p-2"><input type="text" value={b.marca} onChange={e => updateRow('marca', e.target.value)} className="w-full px-2 py-1 text-xs border border-slate-200 rounded" /></td>
                            <td className="p-2"><input type="text" value={b.modelo} onChange={e => updateRow('modelo', e.target.value)} className="w-full px-2 py-1 text-xs border border-slate-200 rounded" /></td>
                            <td className="p-2"><input type="text" value={b.numero_serie} onChange={e => updateRow('numero_serie', e.target.value)} className="w-full px-2 py-1 text-xs border border-slate-200 rounded" /></td>
                            <td className="p-2">
                              <select value={b.estado_activo} onChange={e => updateRow('estado_activo', e.target.value)} className="px-1.5 py-1 text-[11px] font-bold border border-slate-200 rounded bg-white">
                                <option value="BUENO">BUENO</option>
                                <option value="REGULAR">REGULAR</option>
                                <option value="MALO">MALO</option>
                              </select>
                            </td>
                            <td className="p-2"><input type="text" value={b.accesorios || ''} onChange={e => updateRow('accesorios', e.target.value)} placeholder="Opcional" className="w-full px-2 py-1 text-xs border border-slate-200 rounded" /></td>
                            <td className="p-2 text-center">
                              <button type="button" onClick={() => setBienesSeleccionados(prev => prev.filter((_, rIdx) => rIdx !== idx))} className="p-1 hover:bg-rose-50 text-rose-600 rounded border-none cursor-pointer font-bold">✕</button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="flex justify-end gap-3 bg-white p-3.5 rounded-2xl border border-slate-200 shadow-xs">
                <button
                  type="submit"
                  disabled={saving}
                  className="flex items-center gap-2 bg-[#00B0F0] hover:bg-[#009ad4] text-white font-extrabold px-5 py-2.5 rounded-xl text-xs shadow-md transition-all cursor-pointer border-none disabled:opacity-60"
                >
                  <CheckCircle className="w-4 h-4" />
                  <span>{saving ? 'Registrando...' : 'Registrar Transferencia Interna y Generar PDF'}</span>
                </button>
              </div>
            </div>
          </div>
        </form>
      )}

      {/* Modal Detalle de Bienes */}
      {verBienesModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl p-5 max-w-3xl w-full shadow-2xl border border-slate-200 space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex justify-between items-center border-b border-slate-100 pb-3 shrink-0">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900">Bienes Incluidos — {verBienesModal.n_transferencia}</h3>
                <p className="text-xs text-slate-500">
                  {verBienesModal.resp_origen || '—'} → <strong className="text-emerald-700">{verBienesModal.resp_destino}</strong>
                </p>
              </div>
              <button type="button" onClick={() => setVerBienesModal(null)} className="text-slate-400 hover:text-slate-600 cursor-pointer border-none bg-transparent">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="overflow-auto flex-1 border border-slate-200 rounded-xl">
              <table className="numeracion-propia w-full text-left text-xs border-collapse">
                <thead className="bg-[#00B0F0] text-white font-bold uppercase text-[10px]">
                  <tr>
                    <th className="p-2.5 text-center">N°</th>
                    <th className="p-2.5">Cód. Pat.</th>
                    <th className="p-2.5">Denominación</th>
                    <th className="p-2.5">Marca / Modelo</th>
                    <th className="p-2.5">Serie</th>
                    <th className="p-2.5 text-center">Estado</th>
                    <th className="p-2.5">Acces. / Obs.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {getBienesFromTransferencia(verBienesModal).map((b, i) => (
                    <tr key={i}>
                      <td className="p-2 text-center font-bold text-slate-500">{i + 1}</td>
                      <td className="p-2 font-mono font-bold text-brand-700">{b.cod_patrimonial || 'MANUAL'}</td>
                      <td className="p-2 font-semibold text-slate-900">{b.denominacion}</td>
                      <td className="p-2 text-slate-600">{b.marca || 'S/M'} · {b.modelo || 'S/M'}</td>
                      <td className="p-2 font-mono text-slate-600">{b.numero_serie || 'S/S'}</td>
                      <td className="p-2 text-center font-bold">{b.estado_activo || 'BUENO'}</td>
                      <td className="p-2 text-slate-600">{b.accesorios || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Modal Edición de Transferencia */}
      {editando && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-fadeIn">
          <div className="bg-white rounded-2xl p-6 max-w-lg w-full shadow-2xl border border-slate-200 space-y-4">
            <div className="flex justify-between items-center border-b border-slate-100 pb-3">
              <h3 className="text-base font-extrabold text-slate-900">Editar Transferencia {editando.n_transferencia}</h3>
              <button type="button" onClick={() => setEditando(null)} className="text-slate-400 hover:text-slate-600 cursor-pointer border-none bg-transparent">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveEdit} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Fecha</label>
                  <input type="date" value={editFormData.fecha_transferencia || ''} onChange={e => setEditFormData({ ...editFormData, fecha_transferencia: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2" />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Tipo</label>
                  <select value={editFormData.tipo_transferencia || 'Reasignación de personal'} onChange={e => setEditFormData({ ...editFormData, tipo_transferencia: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2 bg-white">
                    <option>Reasignación de personal</option>
                    <option>Traslado de área / sede</option>
                    <option>Rotación / Encargatura</option>
                    <option>Otros</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Nuevo Responsable (Receptor)</label>
                <input type="text" required value={editFormData.resp_destino || ''} onChange={e => setEditFormData({ ...editFormData, resp_destino: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2 font-semibold" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Cargo Destino</label>
                  <input type="text" value={editFormData.cargo_destino || ''} onChange={e => setEditFormData({ ...editFormData, cargo_destino: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2" />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Sucursal Destino</label>
                  <select value={editFormData.sucursal_destino || ''} onChange={e => setEditFormData({ ...editFormData, sucursal_destino: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2 font-bold bg-white">
                    <option value="">-- Seleccionar --</option>
                    {sucursalesList.map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Motivo</label>
                <input type="text" value={editFormData.motivo || ''} onChange={e => setEditFormData({ ...editFormData, motivo: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2" />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Observaciones</label>
                <textarea rows={2} value={editFormData.observaciones || ''} onChange={e => setEditFormData({ ...editFormData, observaciones: e.target.value })} className="w-full rounded-xl border border-slate-300 px-3 py-2 resize-none" />
              </div>
              <div className="flex justify-end space-x-2 pt-2 border-t border-slate-100">
                <button type="button" onClick={() => setEditando(null)} className="px-4 py-2 bg-slate-100 text-slate-700 font-bold rounded-xl border-none cursor-pointer">Cancelar</button>
                <button type="submit" className="px-4 py-2 bg-brand-600 text-white font-bold rounded-xl border-none cursor-pointer">Guardar Cambios</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
