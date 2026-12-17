import React, { useState, useEffect, useMemo } from 'react';
import { Package, Trash2, Edit3, Download, FileText, ChevronLeft, ChevronRight, SlidersHorizontal, Check, X } from 'lucide-react';
import {
  deleteActivo,
  compareActivosHierarchical,
  compareActasDesc,
  compareCodigoDesc,
  formatUnidadPuesto,
  fetchSucursales,
  fetchAllPuestos,
  fetchPersonal,
  edicionLoteActivos,
} from '../utils/api';
import ExcelHeaderFilter from './ExcelHeaderFilter';
import BatchReassignBar from './BatchReassignBar';
import { CaracteristicasFila, EspecificacionesFila } from './CamposFisicosFila';
import { cambiosEdicionFila, valoresEdicionFila } from '../utils/edicionFila';
import { esObraEnCurso, responsableVisible, custodioObra, responsableInventario } from '../utils/responsabilidad';

const ESTADOS_INLINE = ['BUENO', 'REGULAR', 'MALO', 'PARA BAJA', 'BAJA', 'REGISTRADO'];

export default function ActivosTable({
  activos,
  loading,
  error,
  onEdit,
  onDeleteSuccess,
  onDataUpdated,
  activeTab,
  onFilteredDataChange,
  colFilterResetTick = 0,
  onActiveColFiltersCountChange,
}) {
  const [colFilters, setColFilters] = useState({});
  const [sortConfig, setSortConfig] = useState({ key: null, direction: null });
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(100);

  // Estado para Edición Rápida en Lote e Inline (Alternativa 01)
  const [sucursalesCat, setSucursalesCat] = useState([]);
  const [allPuestosCat, setAllPuestosCat] = useState([]);
  const [personalCat, setPersonalCat] = useState([]);
  const [selectedCodes, setSelectedCodes] = useState(new Set());
  const [batchApplying, setBatchApplying] = useState(false);
  const [inlineEdit, setInlineEdit] = useState(null);
  const [inlineSaving, setInlineSaving] = useState(false);

  useEffect(() => {
    Promise.all([
      fetchSucursales().catch(() => []),
      fetchAllPuestos().catch(() => []),
      fetchPersonal().catch(() => []),
    ]).then(([sucs, psts, pers]) => {
      setSucursalesCat(sucs || []);
      setAllPuestosCat(psts || []);
      setPersonalCat(pers || []);
    });
  }, []);

  // Resetear filtros de columna y selección al cambiar de pestaña o pulsar Limpiar
  useEffect(() => {
    setColFilters({});
    setSortConfig({ key: null, direction: null });
    setCurrentPage(1);
    setSelectedCodes(new Set());
    setInlineEdit(null);
  }, [activeTab, colFilterResetTick]);

  // Notificar conteo de filtros de columna activos al componente padre
  useEffect(() => {
    if (onActiveColFiltersCountChange) {
      const count = Object.values(colFilters).filter(v => Array.isArray(v) && v.length > 0).length;
      onActiveColFiltersCountChange(count);
    }
  }, [colFilters, onActiveColFiltersCountChange]);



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
    doc.text("Versión: 2026.1.1-Juan Eder Systems", marginX, posY);
    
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
    
    const formatDateStr = (dateVal) => {
      if (!dateVal) return '—';
      const parts = dateVal.split('T')[0].split('-');
      if (parts.length === 3) return `${parts[2]}/${parts[1]}/${parts[0]}`;
      return dateVal;
    };
    
    // Fila 1
    doc.setFont("helvetica", "bold"); doc.text("Fec Ingreso:", marginX, posY);
    doc.setFont("helvetica", "normal"); doc.text(formatDateStr(activo.fecha_alta_factura || activo.fecha_registro_contable) || '—', marginX + 22, posY);
    
    doc.setFont("helvetica", "bold"); doc.text("Histórico:", 105, posY);
    doc.setFont("helvetica", "normal"); doc.text(`S/. ${Number(activo.valor_en_libros || 0).toFixed(2)}`, 105 + 22, posY);
    
    const tipoIngStr = activo.documento_tipo === 'INCORPORACION' ? 'INC - Incorporación' : activo.documento_tipo === 'OBRA' ? 'OB - Obra en Curso' : 'CO - Compra';
    const docTipoStr = activo.documento_tipo === 'INCORPORACION' ? 'RES - Incorporación' : activo.documento_tipo === 'OBRA' ? 'EXP - Obra' : 'OC - Orden de Compra';

    doc.setFont("helvetica", "bold"); doc.text("Tipo ing:", 155, posY);
    doc.setFont("helvetica", "normal"); doc.text(tipoIngStr, 155 + 20, posY);
    
    // Fila 2
    posY += 5;
    doc.setFont("helvetica", "bold"); doc.text("Ingreso:", marginX, posY);
    doc.setFont("helvetica", "normal"); doc.text(formatDateStr(activo.fecha_alta_factura || activo.fecha_registro_contable) || '—', marginX + 22, posY);
    
    doc.setFont("helvetica", "bold"); doc.text("Libros:", 105, posY);
    doc.setFont("helvetica", "normal"); doc.text(`S/. ${Number(activo.valor_en_libros || 0).toFixed(2)}`, 105 + 22, posY);
    
    doc.setFont("helvetica", "bold"); doc.text("Docum:", 155, posY);
    doc.setFont("helvetica", "normal"); doc.text(docTipoStr, 155 + 20, posY);
    
    // Fila 3
    posY += 5;
    doc.setFont("helvetica", "bold"); doc.text("Alta:", marginX, posY);
    doc.setFont("helvetica", "normal"); doc.text(formatDateStr(activo.fecha_alta) || '—', marginX + 22, posY);
    
    doc.setFont("helvetica", "bold"); doc.text("Tasación:", 105, posY);
    doc.setFont("helvetica", "normal"); doc.text("0.00", 105 + 22, posY);
    
    doc.setFont("helvetica", "bold"); doc.text("O/C:", 155, posY);
    doc.setFont("helvetica", "normal"); doc.text(activo.n_doc || '—', 155 + 20, posY);
    
    // Fila 4
    posY += 5;
    doc.setFont("helvetica", "bold"); doc.text("Estado:", marginX, posY);
    doc.setFont("helvetica", "normal"); doc.text(activo.estado_activo || '—', marginX + 22, posY);
    
    doc.setFont("helvetica", "bold"); doc.text("Neto:", 105, posY);
    doc.setFont("helvetica", "normal"); doc.text(`S/. ${Number(activo.valor_neto || 0).toFixed(2)}`, 105 + 22, posY);
    
    doc.setFont("helvetica", "bold"); doc.text("Seguro:", 155, posY);
    doc.setFont("helvetica", "normal"); doc.text("Si", 155 + 20, posY);
    
    // Fila 5
    posY += 5;
    doc.setFont("helvetica", "bold"); doc.text("Proyecto:", marginX, posY);
    doc.setFont("helvetica", "normal"); doc.text("—", marginX + 22, posY);
    
    doc.setFont("helvetica", "bold"); doc.text("Depreciación:", 105, posY);
    const depAcum = (Number(activo.valor_en_libros || 0) - Number(activo.valor_neto || 0)).toFixed(2);
    doc.setFont("helvetica", "normal"); doc.text(`S/. ${depAcum}`, 105 + 22, posY);
    
    // Fila 6
    posY += 5;
    doc.setFont("helvetica", "bold"); doc.text("Principal:", marginX, posY);
    doc.setFont("helvetica", "normal"); doc.text("Si", marginX + 22, posY);
    
    doc.setFont("helvetica", "bold"); doc.text("Revaluado:", 105, posY);
    doc.setFont("helvetica", "normal"); doc.text("0.00", 105 + 22, posY);
    
    doc.setFont("helvetica", "bold"); doc.text("Vida util:", 155, posY);
    doc.setFont("helvetica", "normal"); doc.text(`${activo.vida_util_anios} Años`, 155 + 20, posY);
    
    // Fila 7
    posY += 5;
    doc.setFont("helvetica", "bold"); doc.text("Dep Inic:", 105, posY);
    doc.setFont("helvetica", "normal"); doc.text("0.00", 105 + 22, posY);
    
    doc.setFont("helvetica", "bold"); doc.text("Factor:", 155, posY);
    doc.setFont("helvetica", "normal"); doc.text("—", 155 + 20, posY);

    // Segmento Independiente: Detalle Físico
    posY += 8;
    doc.line(marginX, posY, 196, posY);
    
    posY += 6;
    doc.setFont("helvetica", "bold");
    doc.text("Detalle Físico del Activo / Especificaciones:", marginX, posY);
    
    posY += 5;
    doc.setFont("helvetica", "bold"); doc.text("Marca:", marginX, posY);
    doc.setFont("helvetica", "normal"); doc.text(activo.marca || '—', marginX + 15, posY);
    
    doc.setFont("helvetica", "bold"); doc.text("Modelo:", 70, posY);
    doc.setFont("helvetica", "normal"); doc.text(activo.modelo || '—', 70 + 15, posY);
    
    doc.setFont("helvetica", "bold"); doc.text("Serie:", 135, posY);
    doc.setFont("helvetica", "normal"); doc.text(activo.numero_serie || '—', 135 + 15, posY);
    
    posY += 5;
    doc.setFont("helvetica", "bold"); doc.text("Especificaciones:", marginX, posY);
    const specText = activo.caracteristicas_accesorios || '—';
    const splitSpecs = doc.splitTextToSize(specText, 150);
    doc.setFont("helvetica", "normal");
    doc.text(splitSpecs, marginX + 30, posY);
    
    posY += (splitSpecs.length * 4);
    
    doc.line(marginX, posY, 196, posY);
    
    posY += 6;
    doc.setFont("helvetica", "bold"); doc.text("Localización:", marginX, posY);
    doc.setFont("helvetica", "normal"); doc.text(activo.sucursal || '—', marginX + 22, posY);
    
    posY += 5;
    doc.setFont("helvetica", "bold"); doc.text("Responsable:", marginX, posY);
    doc.setFont("helvetica", "normal"); doc.text(responsableVisible(activo), marginX + 22, posY);
    
    posY += 5;
    doc.setFont("helvetica", "bold"); doc.text("Cuenta:", marginX, posY);
    doc.setFont("helvetica", "normal"); doc.text(activo.cuenta_contable || '—', marginX + 22, posY);
    
    posY += 5;
    doc.setFont("helvetica", "bold"); doc.text("C.Costo:", marginX, posY);
    doc.setFont("helvetica", "normal"); doc.text(activo.centro_costo || '—', marginX + 22, posY);
    
    posY += 3;
    doc.line(marginX, posY, 196, posY);
    
    posY += 6;
    doc.setFont("helvetica", "bold"); doc.text("Cod. Regulatorio:", marginX, posY);
    doc.setFont("helvetica", "normal"); doc.text("—", marginX + 32, posY);
    
    const servMap = { 1: '1 - Agua', 2: '2 - Alcantarillado', 3: '3 - Común', 4: '4 - Aguas Subterráneas' };
    doc.setFont("helvetica", "bold"); doc.text("Cla. SUNASS:", 105, posY);
    doc.setFont("helvetica", "normal"); doc.text(activo.clase_regulatoria ? `Clase ${activo.clase_regulatoria}` : "16 - Otros Activos", 105 + 25, posY);
    
    posY += 5;
    doc.setFont("helvetica", "bold"); doc.text("Tipo Serv. SUNASS:", marginX, posY);
    doc.setFont("helvetica", "normal"); doc.text(servMap[Number(activo.codigo_servicio)] || "1 - Agua", marginX + 32, posY);
    
    doc.setFont("helvetica", "bold"); doc.text("Mod. Adquisicion:", 105, posY);
    doc.setFont("helvetica", "normal"); doc.text(activo.documento_tipo || '—', 105 + 25, posY);
    
    posY += 3;
    doc.line(marginX, posY, 196, posY);
    
    posY += 6;
    doc.setFont("helvetica", "bold");
    doc.text("Historial de Depreciación:", marginX, posY);
    
    const getHistorialDepreciacion = (act, year) => {
      const cost = Number(act.valor_en_libros) || 0;
      const lifeYears = Number(act.vida_util_anios) || 0;
      const startStr = act.fecha_alta_factura || act.fecha_alta || act.fecha_registro_contable;
      
      const monthlyValues = Array(13).fill("0.00");
      
      if (cost > 0 && lifeYears > 0 && startStr) {
        const startDate = new Date(startStr);
        const startYear = startDate.getFullYear();
        const startMonth = startDate.getMonth() + 1;
        
        const totalMonthsOfLife = lifeYears * 12;
        const monthlyDepRate = cost / totalMonthsOfLife;
        
        const currentRealDate = new Date();
        const currentRealYear = currentRealDate.getFullYear();
        const currentRealMonth = currentRealDate.getMonth() + 1;
        
        let lastVal = 0;
        for (let m = 1; m <= 12; m++) {
          if (year > currentRealYear || (year === currentRealYear && m > currentRealMonth)) {
            monthlyValues[m - 1] = "—";
            continue;
          }
          
          const elapsedMonths = (year - startYear) * 12 + (m - startMonth);
          if (elapsedMonths < 0) {
            monthlyValues[m - 1] = "0.00";
          } else if (elapsedMonths >= totalMonthsOfLife) {
            const val = cost;
            monthlyValues[m - 1] = val.toFixed(2);
            lastVal = val;
          } else {
            const val = monthlyDepRate * elapsedMonths;
            monthlyValues[m - 1] = val.toFixed(2);
            lastVal = val;
          }
        }
        monthlyValues[12] = lastVal.toFixed(2);
      }
      return monthlyValues;
    };

    const depHeaders = [["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Setiembre", "Octubre", "Noviembre", "Diciembre", "Total"]];
    const depData = [getHistorialDepreciacion(activo, new Date().getFullYear())];
    
    doc.autoTable({
      startY: posY + 2,
      head: depHeaders,
      body: depData,
      theme: 'plain',
      styles: { fontSize: 7.5, halign: 'center' },
      headStyles: { fontStyle: 'bold', fillColor: [240, 240, 240] },
      margin: { left: marginX, right: marginX }
    });
    
    posY = doc.lastAutoTable.finalY + 6;
    
    doc.line(marginX, posY, 196, posY);
    posY += 5;
    doc.setFont("helvetica", "bold"); doc.text("Detalle Activo:", marginX, posY);
    
    const detParts = [];
    if (activo.n_doc_compra) detParts.push(`O/C: ${activo.n_doc_compra}`);
    if (activo.nota_pedido) detParts.push(`NOTA DE PEDIDO: ${activo.nota_pedido}`);
    if (activo.certificacion_presupuestal) detParts.push(`CERTIFICACIÓN PRESUPUESTAL: ${activo.certificacion_presupuestal}`);
    if (activo.numero_factura) detParts.push(`FACTURA: ${activo.numero_factura}`);
    detParts.push(activo.denominacion);
    
    posY += 4;
    doc.setFont("helvetica", "normal");
    doc.text(detParts.join(" / "), marginX, posY, { maxWidth: 180 });
    
    const imagesToDraw = [];
    if (activo.imagen_1_path && activo.imagen_1_path.trim()) imagesToDraw.push(activo.imagen_1_path.trim());
    if (activo.imagen_2_path && activo.imagen_2_path.trim()) imagesToDraw.push(activo.imagen_2_path.trim());
    if (activo.imagen_3_path && activo.imagen_3_path.trim()) imagesToDraw.push(activo.imagen_3_path.trim());
    if (activo.imagen_4_path && activo.imagen_4_path.trim()) imagesToDraw.push(activo.imagen_4_path.trim());
    
    if (imagesToDraw.length > 0) {
      const contentWidth = 182; // 196 - 14
      const numImgs = imagesToDraw.length;
      let cols = 1;
      let imgWidth = 110;
      let imgHeight = 68;
      let gapX = 8;
      let gapY = 6;
      let neededHeight = 75;

      if (numImgs === 1) {
        cols = 1;
        imgWidth = 130;
        imgHeight = 95;
        neededHeight = 115;
      } else if (numImgs === 2) {
        cols = 2;
        gapX = 8;
        imgWidth = (contentWidth - gapX) / 2; // 87mm
        imgHeight = 82;
        neededHeight = 105;
      } else if (numImgs === 3) {
        cols = 2;
        gapX = 8;
        gapY = 6;
        imgWidth = (contentWidth - gapX) / 2; // 87mm
        imgHeight = 82;
        neededHeight = 82 * 2 + gapY + 15;
      } else { // 4 imágenes: cuadrícula 2x2
        cols = 2;
        gapX = 8;
        gapY = 6;
        imgWidth = (contentWidth - gapX) / 2; // 87mm
        imgHeight = 82; // Alargado de 52mm a 82mm para conservar nitidez y legibilidad del texto
        neededHeight = 82 * 2 + gapY + 15;
      }

      if (posY + neededHeight > 284) {
        doc.addPage();
        posY = 18;
      } else {
        posY += 8;
        doc.line(marginX, posY, 196, posY);
        posY += 5;
      }
      doc.setFont("helvetica", "bold");
      doc.setFontSize(9);
      doc.text("Imágenes del Activo:", marginX, posY);
      posY += 4;
      
      const loadImgAsBase64 = (url) => {
        return new Promise((resolve) => {
          const img = new Image();
          img.crossOrigin = 'Anonymous';
          img.onload = () => {
            try {
              const canvas = document.createElement('canvas');
              canvas.width = img.naturalWidth || img.width || 800;
              canvas.height = img.naturalHeight || img.height || 600;
              const ctx = canvas.getContext('2d');
              ctx.fillStyle = '#FFFFFF';
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
              resolve(canvas.toDataURL('image/jpeg', 0.98));
            } catch (e) {
              console.warn('Error procesando imagen para PDF:', e);
              resolve(null);
            }
          };
          img.onerror = () => {
            console.warn('No se pudo cargar la imagen desde:', url);
            resolve(null);
          };
          img.src = url;
        });
      };
      
      for (let i = 0; i < imagesToDraw.length; i++) {
        const rawPath = imagesToDraw[i];
        const cleanPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
        const apiBase = import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8000/api';
        const uploadsBase = apiBase.replace('/api', '');
        const fullUrl = `${uploadsBase}${cleanPath}?t=${Date.now()}_${i}`;
        const base64Data = await loadImgAsBase64(fullUrl);
        if (base64Data) {
          let posX = marginX;
          let currentY = posY;
          if (numImgs === 1) {
            posX = marginX + (contentWidth - imgWidth) / 2;
            currentY = posY;
          } else if (numImgs === 3 && i === 2) {
            posX = marginX + (contentWidth - imgWidth) / 2;
            currentY = posY + (imgHeight + gapY);
          } else if (cols === 2) {
            const col = i % 2;
            const row = Math.floor(i / 2);
            posX = marginX + col * (imgWidth + gapX);
            currentY = posY + row * (imgHeight + gapY);
          }
          doc.addImage(base64Data, 'JPEG', posX, currentY, imgWidth, imgHeight);
        }
      }
    }
    
    doc.save(`Ficha_Activo_${activo.cod_patrimonial}.pdf`);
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

  const getFinanciadoText = (v) => {
    if (!v) return '';
    // Si el activo tiene el campo fuente directamente poblado (viene de la vista), usarlo
    if (v.fuente && v.fuente.trim()) return v.fuente.trim();
    // Fallback: deducir desde fuente_origen o tipo de documento
    const codPat = String(v.cod_patrimonial || '').trim();
    const ctaContable = String(v.cuenta_contable || '').trim();
    const docTipo = (v.documento_tipo || '').toUpperCase().trim();
    const fuenteStr = (
      v.fuente_origen || 
      v.documento_concepto || 
      v.concepto || 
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
    } else if (docTipo === 'INCORPORACION') {
      return (v.fuente_origen || '').trim();
    }
    return '';
  };

  const formatDateValue = (dateString) => {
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

  const getColValue = (item, key) => {
    switch (key) {
      case 'cod_patrimonial': return item.cod_patrimonial || '';
      case 'n_doc': return item.n_doc ? (item.documento_tipo === 'COMPRA' ? `OC-${item.n_doc}` : item.documento_tipo === 'OBRA' ? `OC-${item.n_doc}` : `INC-${item.n_doc}`) : '';
      case 'fecha_ingreso': return formatDateValue(item.fecha_ingreso || item.fecha_alta_factura || item.fecha_registro_contable || '');
      case 'ubicacion': return item.sucursal || '';
      case 'localidad': return item.localidad || '';
      case 'fuente': return getFinanciadoText(item);
      case 'cuenta_contable': return item.cuenta_contable || '';
      case 'centro_costo': return item.centro_costo || '';
      case 'denominacion': return item.denominacion || '';
      case 'subcategoria': return item.subcategoria || item.categoria || '';
      case 'n_acta': {
        if (!item.n_acta) return '';
        const dateStr = item.fecha_ingreso || item.fecha_alta_factura || item.fecha_registro_contable || item.fecha_asignacion;
        let year = new Date().getFullYear();
        if (dateStr) {
          const y = new Date(dateStr).getFullYear();
          if (y && !isNaN(y)) year = y;
        }
        let text = String(item.n_acta).trim();
        const hasPrefix = /^acta\s*n[°o]?\s*/i.test(text);
        const prefix = hasPrefix ? '' : 'Acta N° ';
        const hasYear = /\b(19|20)\d{2}\b/.test(text);
        const suffix = hasYear ? '' : ` - ${year}`;
        return `${prefix}${text}${suffix}`;
      }
      case 'marca': return item.marca || '';
      case 'placa': return item.placa || '';
      case 'estado': return item.estado_activo || '';
      case 'valor_en_libros': return Number(item.valor_en_libros) || 0;
      case 'valor_neto': return Number(item.valor_neto ?? ((Number(item.valor_en_libros) || 0) - (Number(item.depreciacion_acumulada) || 0))) || 0;
      case 'responsable': return responsableInventario(item);
      case 'puesto': return formatUnidadPuesto(item);
      case 'unidad': return item.unidad || '';
      default: return '';
    }
  };

  // Opciones en cascada para cada columna: excluye el propio filtro para mostrar valores alcanzables
  const getFilterOptionsData = (targetKey) => {
    const activeKeys = Object.keys(colFilters).filter(k => k !== targetKey && colFilters[k]?.length > 0);
    if (activeKeys.length === 0) return activos;
    return activos.filter(item =>
      activeKeys.every(k => colFilters[k].includes(String(getColValue(item, k)).trim()))
    );
  };

  const filteredAndSortedActivos = useMemo(() => {
    let result = [...activos];

    // Apply column filters
    Object.keys(colFilters).forEach(key => {
      const selected = colFilters[key];
      if (selected && selected.length > 0) {
        result = result.filter(item => {
          const val = String(getColValue(item, key)).trim();
          return selected.includes(val);
        });
      }
    });

    // Apply sort
    if (sortConfig.key) {
      result.sort((a, b) => {
        if (sortConfig.key === 'fecha_ingreso') {
          const rawA = String(a.fecha_ingreso || a.fecha_alta_factura || a.fecha_registro_contable || '');
          const rawB = String(b.fecha_ingreso || b.fecha_alta_factura || b.fecha_registro_contable || '');
          const comp = rawA.localeCompare(rawB);
          return sortConfig.direction === 'asc' ? comp : -comp;
        }

        const valA = getColValue(a, sortConfig.key);
        const valB = getColValue(b, sortConfig.key);

        if (sortConfig.key === 'n_acta_entrega' || sortConfig.key === 'n_acta') {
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
      result.sort(compareActivosHierarchical);
    }

    return result;
  }, [activos, colFilters, sortConfig]);

  // Reiniciar a página 1 al cambiar filtros o datos
  useEffect(() => {
    setCurrentPage(1);
  }, [activos, colFilters, sortConfig, pageSize]);

  const totalItems = filteredAndSortedActivos.length;
  const effectivePageSize = pageSize === 'ALL' ? Math.max(totalItems, 1) : pageSize;
  const totalPages = Math.max(1, Math.ceil(totalItems / effectivePageSize));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedActivos = useMemo(() => {
    if (pageSize === 'ALL') return filteredAndSortedActivos;
    const startIdx = (safePage - 1) * effectivePageSize;
    return filteredAndSortedActivos.slice(startIdx, startIdx + effectivePageSize);
  }, [filteredAndSortedActivos, safePage, effectivePageSize, pageSize]);

  // Notificar al componente padre cuando cambien los datos filtrados en la tabla
  useEffect(() => {
    if (onFilteredDataChange) {
      onFilteredDataChange(filteredAndSortedActivos);
    }
  }, [filteredAndSortedActivos, onFilteredDataChange]);

  const handleDelete = async (cod_patrimonial) => {
    if (window.confirm(`¿Está seguro de que desea eliminar el activo ${cod_patrimonial}?`)) {
      try {
        await deleteActivo(cod_patrimonial);
        if (onDeleteSuccess) onDeleteSuccess();
      } catch (err) {
        alert(`Error al eliminar: ${err.message}`);
      }
    }
  };

  const getEstadoBadge = (estado) => {
    const styles = {
      BUENO: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      REGULAR: 'bg-blue-50 text-blue-700 border-blue-200',
      MALO: 'bg-amber-50 text-amber-700 border-amber-200',
      'PARA BAJA': 'bg-yellow-50 text-yellow-700 border-yellow-200',
      BAJA: 'bg-rose-50 text-rose-700 border-rose-200',
      FALTANTE: 'bg-red-50 text-red-700 border-red-300 font-extrabold',
      SOBRANTE: 'bg-purple-50 text-purple-700 border-purple-200',
      TERCEROS: 'bg-indigo-50 text-indigo-700 border-indigo-200'
    };
    return (
      <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-[0.6875rem] font-bold border ${styles[estado] || 'bg-slate-100 text-slate-700 border-slate-200'}`}>
        {estado}
      </span>
    );
  };

  const formatCurrency = (value) => {
    return new Intl.NumberFormat('es-PE', {
      style: 'currency',
      currency: 'PEN',
    }).format(Number(value) || 0);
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

  const selectedContexts = useMemo(() => {
    const ctxs = new Set();
    filteredAndSortedActivos.forEach((a) => {
      if (selectedCodes.has(a.cod_patrimonial)) {
        ctxs.add(Number(a.id_sucursal) === 1 ? 'SEDE_CENTRAL' : 'UNIDAD_OPERATIVA');
      }
    });
    return Array.from(ctxs);
  }, [filteredAndSortedActivos, selectedCodes]);

  const toggleSelectRow = (cod) => {
    setSelectedCodes((prev) => {
      const next = new Set(prev);
      if (next.has(cod)) next.delete(cod);
      else next.add(cod);
      return next;
    });
  };

  const toggleSelectPage = (checked) => {
    setSelectedCodes((prev) => {
      const next = new Set(prev);
      paginatedActivos.forEach((a) => {
        if (checked) next.add(a.cod_patrimonial);
        else next.delete(a.cod_patrimonial);
      });
      return next;
    });
  };

  const handleSelectAllFiltered = () => {
    const next = new Set(selectedCodes);
    filteredAndSortedActivos.forEach((a) => next.add(a.cod_patrimonial));
    setSelectedCodes(next);
  };

  const handleApplyBatch = async (changes) => {
    if (selectedCodes.size === 0) return;
    setBatchApplying(true);
    try {
      const items = Array.from(selectedCodes).map((cod) => ({ cod_patrimonial: cod, ...changes }));
      const res = await edicionLoteActivos(items, 'Reasignación en lote desde Activos Fijos');
      setSelectedCodes(new Set());
      if (onDataUpdated) await onDataUpdated();
      else if (onDeleteSuccess) await onDeleteSuccess();
      alert(res.message || `Se actualizaron ${res.updated} activos.`);
    } catch (err) {
      alert(`Error en edición en lote: ${err.message}`);
    } finally {
      setBatchApplying(false);
    }
  };

  const startInlineEdit = (activo) => {
    setInlineEdit({ cod_patrimonial: activo.cod_patrimonial, ...valoresEdicionFila(activo) });
  };

  const changeInlineField = (field, value) => setInlineEdit((prev) => ({ ...prev, [field]: value }));

  const saveInlineEdit = async () => {
    if (!inlineEdit || inlineSaving) return;
    setInlineSaving(true);
    try {
      const changes = cambiosEdicionFila(inlineEdit);
      if (Object.keys(changes).length === 0) {
        setInlineEdit(null);
        return;
      }
      const result = await edicionLoteActivos([{ cod_patrimonial: inlineEdit.cod_patrimonial, ...changes }], 'Edición rápida en fila desde Activos Fijos');
      if (result.errors?.length) throw new Error(result.errors[0].error);
      setInlineEdit(null);
      if (onDataUpdated) await onDataUpdated();
      else if (onDeleteSuccess) await onDeleteSuccess();
    } catch (err) {
      alert(`Error al guardar cambios en fila: ${err.message}`);
    } finally {
      setInlineSaving(false);
    }
  };

  if (error) {
    return (
      <div className="glass-panel rounded-xl p-8 text-center text-rose-500 border-rose-200">
        <p className="font-semibold">Error al cargar la tabla</p>
        <p className="text-sm text-slate-500 mt-1">{error}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full gap-2 overflow-hidden">
      <BatchReassignBar
        selectedCount={selectedCodes.size}
        totalFilteredCount={filteredAndSortedActivos.length}
        selectedContexts={selectedContexts}
        onSelectAllFiltered={handleSelectAllFiltered}
        onClearSelection={() => setSelectedCodes(new Set())}
        sucursales={sucursalesCat}
        allPuestos={allPuestosCat}
        personal={personalCat}
        onApply={handleApplyBatch}
        applying={batchApplying}
      />

      <div className="glass-panel rounded-xl border border-slate-200 overflow-hidden w-full max-w-full flex-1 min-h-0 flex flex-col">
        {/* Contenedor de scroll con altura máxima para hacer efectiva la cabecera sticky */}
        <div className="records-scroll overflow-x-auto overflow-y-auto w-full flex-1 min-h-0" tabIndex={0} role="region" aria-label="Tabla de activos">
          <table className="records-table numeracion-propia w-full divide-y divide-slate-200 border-collapse">
            <thead className="sticky top-0 bg-[#00B0F0] text-white z-20 shadow-md">
              <tr>
                <th scope="col" className="px-2 py-1.5 text-center text-[10px] font-bold w-10">N°</th>
                <th scope="col" className="px-2 py-1.5 text-center w-8 min-w-[32px]">
                  <input
                    type="checkbox"
                    checked={paginatedActivos.length > 0 && paginatedActivos.every((a) => selectedCodes.has(a.cod_patrimonial))}
                    onChange={(e) => toggleSelectPage(e.target.checked)}
                    title="Seleccionar todos los de esta página"
                    className="rounded border-white/60 text-[#00509d] cursor-pointer h-3.5 w-3.5"
                  />
                </th>
                <th scope="col" className="px-2 py-1.5 text-center text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[110px] min-w-[110px]">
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
              <th scope="col" className="px-2 py-1.5 text-center text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[135px] min-w-[135px]">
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

              <th scope="col" className="px-2 py-1.5 text-center text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[110px] min-w-[110px]">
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

              <th scope="col" className="px-2 py-1.5 text-left text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[190px] min-w-[190px]">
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
                    title="N° acta"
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
              <th scope="col" className="px-2 py-1.5 text-left text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[150px] min-w-[150px]">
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
              <th scope="col" className="px-2 py-1.5 text-left text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[160px] min-w-[160px]">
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
              <th scope="col" className="px-2 py-1.5 text-center text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[105px] min-w-[105px]">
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
              <th scope="col" className="px-2 py-1.5 text-center text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[105px] min-w-[105px]">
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
              <th scope="col" className="px-2 py-1.5 text-left text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[160px] min-w-[160px]">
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
              <th scope="col" className="px-2 py-1.5 text-center text-[0.625rem] font-bold text-white uppercase tracking-wide leading-tight w-[135px] min-w-[135px]">Gestión</th>
            </tr>
          </thead>
          
          <tbody className="bg-white divide-y divide-slate-100">
            {loading ? (
              Array.from({ length: 3 }).map((_, idx) => (
                <tr key={idx} className="animate-pulse">
                  <td className="px-2 py-3" aria-hidden="true"></td>
                  <td className="px-2 py-3"><div className="h-4 bg-slate-200 rounded w-4 mx-auto"></div></td>
                  <td className="px-3 py-3"><div className="h-4 bg-slate-200 rounded w-16 mx-auto"></div></td>
                  <td className="px-3 py-3"><div className="h-5 bg-slate-200 rounded w-20 mx-auto"></div></td>
                  
                  <td className="px-3 py-3"><div className="h-4 bg-slate-200 rounded w-16 mx-auto"></div></td>

                  <td className="px-3 py-3"><div className="h-5 bg-slate-200 rounded w-20 mx-auto"></div></td>
                  <td className="px-3 py-3">
                    <div className="h-4 bg-slate-200 rounded w-28 mb-1"></div>
                    <div className="h-3 bg-slate-150 rounded w-20"></div>
                  </td>
                  <td className="px-3 py-3">
                    <div className="h-3 bg-slate-200 rounded w-24 mb-1"></div>
                    <div className="h-3 bg-slate-150 rounded w-16"></div>
                  </td>
                  <td className="px-3 py-3">
                    <div className="h-3 bg-slate-200 rounded w-28 mb-1"></div>
                    <div className="h-3 bg-slate-150 rounded w-20"></div>
                  </td>
                  <td className="px-3 py-3"><div className="h-5 bg-slate-200 rounded-full w-14 mx-auto"></div></td>
                  <td className="px-3 py-3"><div className="h-4 bg-slate-200 rounded w-16 mx-auto"></div></td>
                  <td className="px-3 py-3"><div className="h-4 bg-slate-200 rounded w-16 mx-auto"></div></td>
                  <td className="px-3 py-3"><div className="h-4 bg-slate-200 rounded w-24"></div></td>
                  <td className="px-3 py-3"><div className="h-5 bg-slate-200 rounded w-16 mx-auto"></div></td>
                </tr>
              ))
            ) : filteredAndSortedActivos.length === 0 ? (
              <tr>
                <td colSpan={14} className="px-5 py-12 text-center text-slate-400">
                  <div className="flex flex-col items-center justify-center">
                    <Package className="w-12 h-12 text-slate-300 mb-3" />
                    <p className="text-sm font-semibold">No se encontraron activos fijos</p>
                    <p className="text-xs text-slate-400 mt-1">Registra uno nuevo o cambia los filtros de búsqueda.</p>
                  </div>
                </td>
              </tr>
            ) : (
              paginatedActivos.map((activo, idx) => {
                const isInline = inlineEdit?.cod_patrimonial === activo.cod_patrimonial;
                const isSelected = selectedCodes.has(activo.cod_patrimonial);
                const inlineCtx = Number(inlineEdit?.id_sucursal || activo.id_sucursal) === 1 ? 'SEDE_CENTRAL' : 'UNIDAD_OPERATIVA';
                const inlineUnidades = isInline
                  ? Array.from(new Set(allPuestosCat.filter(p => p.tipo_contexto === inlineCtx && p.departamento).map(p => p.departamento))).sort((a, b) => a.localeCompare(b))
                  : [];
                const inlinePuestos = isInline
                  ? allPuestosCat.filter(p => p.tipo_contexto === inlineCtx && (!inlineEdit.unidad || p.departamento === inlineEdit.unidad))
                  : [];
                return (
                <tr key={activo.cod_patrimonial} className={`${isInline ? 'bg-amber-50/80' : isSelected ? 'bg-sky-50/70' : (idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/60')} hover:bg-blue-50/75 transition-colors duration-150 text-slate-700`}>
                  <td className="px-2 py-1 text-center font-bold text-slate-500">{(safePage - 1) * effectivePageSize + idx + 1}</td>
                  {/* Checkbox */}
                  <td className="px-2 py-1 text-center align-middle">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggleSelectRow(activo.cod_patrimonial)}
                      className="rounded border-slate-300 text-[#00509d] cursor-pointer h-3.5 w-3.5"
                    />
                  </td>
                  {/* Código Patrimonial */}
                  <td className="px-2 py-1 whitespace-nowrap text-center align-middle">
                    <span className="inline-flex items-center px-1.5 py-0.2 rounded-md text-[10.5px] font-mono font-bold bg-blue-50/80 text-[#00509d] border border-blue-200/60 shadow-2xs">
                      {activo.cod_patrimonial}
                    </span>
                  </td>
                  
                  {/* Documento / Cta Contable / Centro Costo */}
                  <td className="px-2 py-1 whitespace-nowrap text-center align-middle">
                    <div className="font-extrabold text-slate-800 text-[10.5px] font-mono leading-tight">
                      {activo.n_doc ? (activo.documento_tipo === 'COMPRA' ? `OC-${activo.n_doc}` : activo.documento_tipo === 'OBRA' ? `OC-${activo.n_doc}` : `INC-${activo.n_doc}`) : '—'}
                    </div>
                    <div className="text-[10px] text-[#0077b6] font-mono font-extrabold mt-0.5 leading-tight">
                      {activo.cuenta_contable || '—'}
                    </div>
                    <div className="text-[9.5px] text-slate-500 font-mono mt-0.5 leading-tight">
                      {activo.centro_costo || '—'}
                    </div>
                  </td>
                  
                  {/* Fecha de Ingreso y Fecha de Alta */}
                  <td className="px-2 py-1 whitespace-nowrap text-center align-middle text-[10px]">
                    <p className="text-slate-700 font-medium leading-tight">
                      Ingreso: <span className="text-slate-500 font-normal">{formatDate(activo.fecha_ingreso || activo.fecha_alta_factura || activo.fecha_registro_contable)}</span>
                    </p>
                    <p className="text-slate-700 font-medium leading-tight mt-0.5">
                      Alta: <span className="text-slate-500 font-normal">{formatDate(activo.fecha_alta)}</span>
                    </p>
                    {activo.fecha_asignacion && (
                      <p className="text-slate-700 font-medium leading-tight mt-0.5">
                        Asig.: <span className="text-slate-500 font-normal">{formatDate(activo.fecha_asignacion)}</span>
                      </p>
                    )}
                  </td>
                  
                  {/* Ubicación / Financiado */}
                  <td className="px-2 py-1 whitespace-nowrap text-center align-middle">
                    {isInline ? (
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
                        {sucursalesCat.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                      </select>
                    ) : (
                      <>
                        <div className="font-bold text-slate-800 text-[10.5px] leading-tight">
                          {activo.sucursal || '—'}
                        </div>
                        {activo.localidad && (
                          <div className="text-[9px] text-slate-500 font-medium mt-0.5">
                            ({activo.localidad})
                          </div>
                        )}
                        {getFinanciadoText(activo) && (
                          <div className="text-[8.5px] text-slate-400 italic font-medium mt-0.5">
                            {getFinanciadoText(activo)}
                          </div>
                        )}
                      </>
                    )}
                  </td>
                  
                  {/* Denominación / Subcategoría / N° Acta */}
                  <td className="px-2.5 py-1 min-w-[190px] align-middle">
                    <div className="text-[11px] font-bold text-slate-900 leading-tight">
                      {activo.denominacion}
                    </div>
                    <div className="text-[9px] text-brand-600 font-bold italic uppercase mt-0.5">
                      {activo.subcategoria || activo.categoria || '—'}
                    </div>
                    {activo.n_acta && (
                      <div className="text-[9px] text-amber-600 font-mono font-semibold mt-0.5">
                        {(() => {
                          const dateStr = activo.fecha_ingreso || activo.fecha_alta_factura || activo.fecha_registro_contable || activo.fecha_asignacion;
                          let year = new Date().getFullYear();
                          if (dateStr) {
                            const y = new Date(dateStr).getFullYear();
                            if (y && !isNaN(y)) year = y;
                          }
                          let text = String(activo.n_acta).trim();
                          const hasPrefix = /^acta\s*n[°o]?\s*/i.test(text);
                          const prefix = hasPrefix ? '' : 'Acta N° ';
                          const hasYear = /\b(19|20)\d{2}\b/.test(text);
                          const suffix = hasYear ? '' : ` - ${year}`;
                          return `${prefix}${text}${suffix}`;
                        })()}
                      </div>
                    )}
                  </td>
                  
                  {/* Características */}
                  <td className="px-2 py-1 text-[10px] min-w-[145px] text-slate-600 leading-tight align-middle">
                    {isInline ? (
                      <CaracteristicasFila values={inlineEdit} onChange={changeInlineField} disabled={inlineSaving} />
                    ) : (
                      <div className="space-y-0.5">
                        <div className="truncate"><span className="font-semibold text-slate-400">Marca:</span> <span className="text-slate-800 font-medium">{activo.marca || 'S/M'}</span>{activo.modelo && activo.modelo !== 'S/M' && activo.modelo !== '—' ? <span className="text-slate-700"> · {activo.modelo}</span> : ''}</div>
                        <div className="truncate"><span className="font-semibold text-slate-400">Serie:</span> <span className="text-slate-800 font-mono font-medium">{activo.numero_serie || 'S/S'}</span>{activo.color && activo.color !== '—' && activo.color !== 'S/C' ? <span className="text-slate-700"> · Col: {activo.color}</span> : ''}</div>
                      </div>
                    )}
                  </td>
                  
                  {/* Especificaciones */}
                  <td className="px-2 py-1 text-[10px] min-w-[150px] leading-tight align-middle">
                    {isInline ? (
                      <EspecificacionesFila values={inlineEdit} onChange={changeInlineField} disabled={inlineSaving} />
                    ) : (() => {
                      const isVehicle = (activo.categoria && activo.categoria.toLowerCase().includes('vehiculo')) ||
                                        (activo.subcategoria && activo.subcategoria.toLowerCase().includes('vehiculo')) ||
                                        (activo.cod_categoria && String(activo.cod_categoria).startsWith('4')) ||
                                        (activo.placa && activo.placa !== '');
                      if (isVehicle) {
                        return (
                          <div className="space-y-0.5 text-slate-600">
                            <div>
                              <span className="font-semibold text-slate-400">Placa:</span>{' '}
                              {activo.placa && activo.placa !== 'SIN PLACA' && !activo.placa.startsWith('SP-') ? (
                                <span className="font-extrabold font-mono text-slate-900 bg-amber-100/80 px-1 py-0.2 rounded text-[10px]">{activo.placa}</span>
                              ) : (
                                <span className="font-bold text-slate-500 bg-slate-100 px-1.5 py-0.2 rounded text-[10px]">Sin Placa</span>
                              )}
                            </div>
                            <div className="truncate"><span className="font-semibold text-slate-400">Motor:</span> <span className="text-slate-800 font-mono">{activo.nro_motor || activo.num_motor || '—'}</span> · <span className="font-semibold text-slate-400">Chas:</span> <span className="text-slate-800 font-mono">{activo.nro_chasis || activo.num_chasis || '—'}</span></div>
                            {activo.caracteristicas_accesorios && (
                              <div className="whitespace-pre-wrap break-words text-slate-800">{activo.caracteristicas_accesorios}</div>
                            )}
                          </div>
                        );
                      } else {
                        const especStr = String(activo.caracteristicas_accesorios ?? activo.especificaciones ?? activo.especificacion ?? activo.observaciones ?? '').trim();
                        return (
                          <div className="text-slate-600">
                            {especStr ? (
                              <span className="whitespace-pre-wrap break-words text-slate-800 font-medium">{especStr}</span>
                            ) : (
                              <span className="text-slate-400 font-mono">—</span>
                            )}
                          </div>
                        );
                      }
                    })()}
                  </td>
                  
                  {/* Estado */}
                  <td className="px-2 py-1 whitespace-nowrap text-center align-middle">
                    {isInline ? (
                      <select
                        value={inlineEdit.estado_activo}
                        onChange={(e) => setInlineEdit(prev => ({ ...prev, estado_activo: e.target.value }))}
                        className="h-7 px-1 text-[10.5px] font-bold bg-white border border-amber-400 rounded-md focus:outline-none"
                      >
                        {!ESTADOS_INLINE.includes(inlineEdit.estado_activo) && (
                          <option value={inlineEdit.estado_activo}>{inlineEdit.estado_activo}</option>
                        )}
                        {ESTADOS_INLINE.map(est => <option key={est} value={est}>{est}</option>)}
                      </select>
                    ) : (
                      getEstadoBadge(activo.estado_activo)
                    )}
                  </td>
                  
                  {/* Valor Libros */}
                  <td className="px-2 py-1 whitespace-nowrap text-[10px] font-medium text-slate-600 align-middle text-center font-mono">
                    S/. {new Intl.NumberFormat('es-PE', { minimumFractionDigits: 2 }).format(Number(activo.valor_en_libros) || 0)}
                  </td>
                  
                  {/* Valor Neto */}
                  <td className="px-2 py-1 whitespace-nowrap text-[10.5px] font-bold text-emerald-700 align-middle text-center font-mono">
                    S/. {new Intl.NumberFormat('es-PE', { minimumFractionDigits: 2 }).format(Number(activo.valor_neto) || 0)}
                  </td>

                  {/* Responsable / Puesto */}
                  <td className="px-2 py-1 min-w-[165px] align-middle">
                    {isInline ? (
                      <div className="space-y-1">
                        {esObraEnCurso(activo) && <div className="text-[10px] font-bold text-sky-700">Custodio de la obra</div>}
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
                        <div className="text-[10.5px] font-bold text-slate-800 leading-tight truncate">
                          {responsableInventario(activo)}
                        </div>
                        {esObraEnCurso(activo) && custodioObra(activo) && (
                          <div className="text-[9px] text-slate-500">Responsable institucional: {activo.responsable_institucional || 'OAD'}</div>
                        )}
                        {(activo.puesto || activo.unidad) && (
                          <div
                            className="text-[9px] text-slate-500 font-medium uppercase mt-0.5 truncate"
                            title={formatUnidadPuesto(activo)}
                          >
                            {formatUnidadPuesto(activo)}
                          </div>
                        )}
                      </>
                    )}
                  </td>
                  
                  {/* Gestión */}
                  <td className="px-1 py-1 whitespace-nowrap text-center align-middle text-xs w-[145px] min-w-[145px]">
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
                          title="Cancelar edición rápida"
                          className="h-7 w-7 bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-600 rounded-lg inline-flex items-center justify-center cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                    <div className="flex items-center justify-center space-x-1">
                      {/* Edición Rápida Inline */}
                      <button
                        type="button"
                        disabled={inlineSaving}
                        onClick={() => startInlineEdit(activo)}
                        title="Edición rápida en fila"
                        aria-label={`Editar en fila ${activo.cod_patrimonial}`}
                        className="h-7 w-7 bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-700 rounded-lg transition-all duration-150 active:scale-95 inline-flex items-center justify-center shadow-xs cursor-pointer"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                      </button>
                      {/* Descargar Ficha Técnica Oficial (Verde) */}
                      <button
                        onClick={() => generateFichaPDF(activo)}
                        title="Descargar Ficha Técnica del Activo (PDF)"
                        className="h-7 w-7 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-emerald-600 hover:text-emerald-700 rounded-lg transition-all duration-150 active:scale-95 inline-flex items-center justify-center shadow-xs cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>

                      {/* Descargar Expediente de Adquisición / Incorporación (PDF) */}
                      {activo.pdf_expediente_path && activo.pdf_expediente_path.trim() ? (
                        <a
                          href={(() => {
                            const apiBase = import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8000/api';
                            const uploadsBase = apiBase.replace('/api', '');
                            const cleanPath = activo.pdf_expediente_path.startsWith('/') ? activo.pdf_expediente_path : `/${activo.pdf_expediente_path}`;
                            return `${uploadsBase}${cleanPath}?t=${Date.now()}`;
                          })()}
                          target="_blank"
                          rel="noreferrer"
                          download={`Expediente_${activo.cod_patrimonial}.pdf`}
                          title="Descargar Expediente del Activo Fijo (PDF)"
                          className="h-7 w-7 bg-rose-50 hover:bg-rose-100 border border-rose-300 text-rose-600 hover:text-rose-700 rounded-lg transition-all duration-150 active:scale-95 inline-flex items-center justify-center shadow-xs cursor-pointer"
                        >
                          <FileText className="w-3.5 h-3.5" />
                        </a>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            alert(`El activo ${activo.cod_patrimonial} (${activo.denominacion}) aún no tiene un expediente PDF adjunto.\n\nPuede adjuntarlo haciendo clic en el botón azul de editar.`);
                          }}
                          title="Sin Expediente PDF adjunto (Haga clic para más información)"
                          className="h-7 w-7 bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-500 hover:text-slate-700 rounded-lg transition-all duration-150 active:scale-95 inline-flex items-center justify-center shadow-xs cursor-pointer"
                        >
                          <FileText className="w-3.5 h-3.5" />
                        </button>
                      )}

                      {/* Editar Activo (Azul) */}
                      <button
                        onClick={() => onEdit(activo)}
                        title="Editar Activo / Adjuntar Archivos"
                        className="h-7 w-7 bg-brand-50 hover:bg-brand-100 border border-brand-200 text-brand-600 hover:text-brand-700 rounded-lg transition-all duration-150 active:scale-95 inline-flex items-center justify-center shadow-xs cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>

                      {/* Eliminar Activo (Rojo) */}
                      <button
                        onClick={() => handleDelete(activo.cod_patrimonial)}
                        title="Eliminar Activo"
                        className="h-7 w-7 bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-500 hover:text-rose-600 rounded-lg transition-all duration-150 active:scale-95 inline-flex items-center justify-center shadow-xs cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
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
      {/* Paginación compacta */}
      {totalItems > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-slate-50/90 border-t border-slate-200 text-[11px] text-slate-600 shrink-0">
          <div className="flex items-center gap-2 font-medium">
            <span>
              Mostrando <strong className="text-slate-900">{pageSize === 'ALL' ? 1 : (safePage - 1) * effectivePageSize + 1}</strong>–<strong className="text-slate-900">{pageSize === 'ALL' ? totalItems : Math.min(safePage * effectivePageSize, totalItems)}</strong> de <strong className="text-[#0077b6]">{totalItems}</strong> registros
            </span>
            <select
              value={pageSize}
              onChange={(e) => setPageSize(e.target.value === 'ALL' ? 'ALL' : Number(e.target.value))}
              className="h-6 px-1.5 bg-white border border-slate-200 rounded-md text-[11px] font-bold text-slate-700 cursor-pointer focus:outline-none focus:border-[#00B0F0]"
              title="Registros por página"
            >
              <option value={50}>50 / pág.</option>
              <option value={100}>100 / pág.</option>
              <option value={250}>250 / pág.</option>
              <option value={500}>500 / pág.</option>
              <option value="ALL">Todos ({totalItems})</option>
            </select>
          </div>
          {totalPages > 1 && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                className="h-6 px-2 rounded-md border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-0.5 font-bold cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Ant.</span>
              </button>
              <span className="px-2 font-bold text-slate-700">
                Pág. {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                className="h-6 px-2 rounded-md border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-0.5 font-bold cursor-pointer"
              >
                <span>Sig.</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      )}
      </div>
    </div>
  );
}
