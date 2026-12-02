import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Save, AlertCircle, CheckCircle2, ChevronDown, FileText, Plus, X } from 'lucide-react';
import SearchableSelect from './SearchableSelect';
import VehiculoDetalleForm from './VehiculoDetalleForm';
import Modal from './Modal';
import { 
  createActivo, updateActivo, fetchSucursales, fetchSubcategorias, fetchPuestos, fetchPersonal,
  fetchLocalidades, fetchCuentasContables, fetchCentrosCosto, fetchFuentes, fetchCompra, fetchIncorporacion,
  fetchCompras, fetchIncorporaciones, fetchVehiculoDetalle, upsertVehiculoDetalle,
  fetchObras, fetchObra, fetchCodigoPatrimonialObra, fetchUltimasActas,
  uploadTivePdf,
  createSoat, updateSoat, uploadSoatPdf,
  uploadActivoFiles,
  sortLocalidades
} from '../utils/api';

const INITIAL_FORM_STATE = {
  cod_patrimonial: '',
  documento_tipo: 'COMPRA',
  n_doc_compra: '',
  n_doc_incorporacion: '',
  n_doc_obra: '',
  cod_categoria: '',
  denominacion: '',
  color: '',
  marca: '',
  modelo: '',
  numero_serie: '',
  caracteristicas_accesorios: '',
  vida_util_anios: 0,
  id_sucursal: '',
  unidad: '',
  puesto_id: '',
  cod_personal: '',
  numero_factura: '',
  fecha_alta_factura: '',
  fecha_registro_contable: '',
  fecha_asignacion: '',
  valor_en_libros: '0.00',
  igv: '',
  informe_conformidad: '',
  n_acta: '',
  estado_activo: 'BUENO',
  
  // Campos Compra inline
  compra_fecha_oc: '',
  compra_id_localidad: '101',
  compra_nota_pedido: '',
  compra_certificacion_presupuestal: '',
  compra_id_fuente: '',
  compra_requerido_por: '',
  compra_concepto: '',

  // Campos Incorporacion inline
  inc_fecha_doc: '',
  inc_id_localidad: '101',
  inc_nota_pedido: '',
  inc_certificacion_presupuestal: '',
  inc_id_fuente: '',
  inc_fuente_origen: '',
  inc_origen: '',
  inc_fecha_alta: '',
  inc_concepto: '',

  // Campos Obras inline
  obra_fecha_doc: '',
  obra_id_localidad: '101',
  obra_nota_pedido: '',
  obra_certificacion_presupuestal: '',
  obra_id_fuente: '',
  obra_requerido_por: '',
  obra_concepto: '',
  
  // Campos del Activo Fijo directamente
  cuenta_contable: '',
  centro_costo: '',
  pdf_expediente_path: '',
  imagen_1_path: '',
  imagen_2_path: '',
  imagen_3_path: '',
  imagen_4_path: '',

  // Campos Regulatorios (SUNASS / Anexo 7)
  codigo_origen: 1,
  codigo_servicio: 1,
  clase_regulatoria: 16,
  revaluacion: '0.00',
  estado_regulatorio: 1,
  entidad_4: '',
  entidad_5: '',
};

export const ORIGEN_REGULATORIO_OPTS = [
  { value: 1, label: '1 - Activo Adquirido Recursos propios' },
  { value: 2, label: '2 - Activos recibidos por donación' },
  { value: 3, label: '3 - Recibido de Transferencia MVCS' },
  { value: 4, label: '4 - Recibido por Transferencia OTASS' },
  { value: 5, label: '5 - Recibido por Otras transferencias' },
  { value: 6, label: '6 - Adquirido por préstamos' },
  { value: 7, label: '7 - Trabajos en Curso' },
];

export const SERVICIO_REGULATORIO_OPTS = [
  { value: 1, label: '1 - Agua' },
  { value: 2, label: '2 - Alcantarillado' },
  { value: 3, label: '3 - Común' },
  { value: 4, label: '4 - Aguas Subterráneas' },
];

export const CLASE_REGULATORIA_OPTS = [
  { value: 1, label: '1 - Captación de Agua Cruda' },
  { value: 2, label: '2 - Tratamiento de agua cruda' },
  { value: 3, label: '3 - Transporte de agua potable' },
  { value: 4, label: '4 - Estación de Bombeo' },
  { value: 5, label: '5 - Almacenamiento' },
  { value: 6, label: '6 - Distribución' },
  { value: 7, label: '7 - Conexión de agua' },
  { value: 8, label: '8 - Medidores' },
  { value: 9, label: '9 - Conexión de alcantarillado' },
  { value: 10, label: '10 - Recolección' },
  { value: 11, label: '11 - Transporte de agua servida' },
  { value: 12, label: '12 - Estaciones de Bombeo' },
  { value: 13, label: '13 - Tratamiento de agua servida' },
  { value: 14, label: '14 - Disposición' },
  { value: 15, label: '15 - Activos Intangible' },
  { value: 16, label: '16 - Otros Activos fijos' },
  { value: 17, label: '17 - Aguas Subterráneas' },
];

export const ESTADO_REGULATORIO_OPTS = [
  { value: 1, label: '1 - Operativo' },
  { value: 2, label: '2 - Inoperativo' },
];



const formatMonetaryInput = (val) => {
  if (val === null || val === undefined) return '';
  let clean = String(val).replace(/[^\d.]/g, '');
  const parts = clean.split('.');
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  if (parts.length > 2) {
    clean = parts[0] + '.' + parts.slice(1).join('');
    const newParts = clean.split('.');
    return newParts[0] + '.' + newParts[1].substring(0, 4);
  }
  if (parts.length === 2) {
    return parts[0] + '.' + parts[1].substring(0, 4);
  }
  return parts[0];
};

const formatMonetaryValue = (val) => {
  if (val === null || val === undefined || val === '') return '';
  return formatMonetaryInput(String(val));
};

const cleanMoney = (val) => {
  if (!val) return 0;
  const cleaned = String(val).replace(/,/g, '');
  return Number(cleaned) || 0;
};

export default function ActivoForm({ onSuccess, editingActivo = null, activos = [], onCancelEdit = null, setIsDirty, preSelectedDoc, onClearPreSelectedDoc, onNavigateTab }) {
  const [form, setForm] = useState(() => {
    if (editingActivo) {
      const initialDocCompra = editingActivo.n_doc_compra || (editingActivo.documento_tipo === 'COMPRA' ? editingActivo.n_doc : '') || '';
      const initialDocInc = editingActivo.n_doc_incorporacion || (editingActivo.documento_tipo === 'INCORPORACION' ? editingActivo.n_doc : '') || '';
      const initialDocObra = editingActivo.n_doc_obra || (editingActivo.documento_tipo === 'OBRA' ? editingActivo.n_doc : '') || '';

      return {
        ...INITIAL_FORM_STATE,
        cod_patrimonial: editingActivo.cod_patrimonial || '',
        documento_tipo: editingActivo.documento_tipo || 'COMPRA',
        n_doc_compra: initialDocCompra,
        n_doc_incorporacion: initialDocInc,
        n_doc_obra: initialDocObra,
        cod_categoria: editingActivo.cod_categoria || '',
        denominacion: editingActivo.denominacion || '',
        color: editingActivo.color || '',
        marca: editingActivo.marca || '',
        modelo: editingActivo.modelo || '',
        numero_serie: editingActivo.numero_serie || '',
        caracteristicas_accesorios: editingActivo.caracteristicas_accesorios || '',
        vida_util_anios: editingActivo.vida_util_anios || 0,
        id_sucursal: editingActivo.id_sucursal || '',
        unidad: editingActivo.unidad || '',
        puesto_id: editingActivo.puesto_id || '',
        cod_personal: editingActivo.cod_personal || '',
        numero_factura: editingActivo.numero_factura || '',
        fecha_alta_factura: editingActivo.fecha_alta_factura || '',
        fecha_registro_contable: editingActivo.fecha_registro_contable || '',
        fecha_asignacion: editingActivo.fecha_asignacion || '',
        valor_en_libros: formatMonetaryValue(editingActivo.valor_en_libros),
        igv: formatMonetaryValue(editingActivo.igv),
        informe_conformidad: editingActivo.informe_conformidad || '',
        n_acta: editingActivo.n_acta || '',
        estado_activo: editingActivo.estado_activo || 'REGISTRADO',
        cuenta_contable: editingActivo.cuenta_contable || '',
        centro_costo: editingActivo.centro_costo || '',
        pdf_expediente_path: editingActivo.pdf_expediente_path || '',
        imagen_1_path: editingActivo.imagen_1_path || '',
        imagen_2_path: editingActivo.imagen_2_path || '',
        imagen_3_path: editingActivo.imagen_3_path || '',
        imagen_4_path: editingActivo.imagen_4_path || '',

        // Campos Regulatorios (SUNASS / Anexo 7)
        codigo_origen: editingActivo.codigo_origen ?? 1,
        codigo_servicio: editingActivo.codigo_servicio ?? 1,
        clase_regulatoria: editingActivo.clase_regulatoria ?? 16,
        revaluacion: formatMonetaryValue(editingActivo.revaluacion || '0.00'),
        estado_regulatorio: (editingActivo.estado_activo === 'BAJA' || editingActivo.estado_activo === 'PARA BAJA')
          ? 2
          : (editingActivo.estado_regulatorio ?? 1),
        entidad_4: editingActivo.entidad_4 || '',
        entidad_5: editingActivo.entidad_5 || '',
      };
    }
    return INITIAL_FORM_STATE;
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(false);
  const isEditMode = !!editingActivo;
  const [allowEditCodPatrimonial, setAllowEditCodPatrimonial] = useState(false);

  const [selectedPdf, setSelectedPdf] = useState(null);
  const [selectedImages, setSelectedImages] = useState([null, null, null, null]);
  const [isDraggingPdf, setIsDraggingPdf] = useState(false);
  const [dragOverIndex, setDragOverIndex] = useState(null);

  useEffect(() => {
    setSelectedPdf(null);
    setSelectedImages([null, null, null, null]);
    setIsDraggingPdf(false);
    setDragOverIndex(null);
    setAllowEditCodPatrimonial(false);
  }, [editingActivo]);

  const compressImage = (file) => {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = (event) => {
        const img = new Image();
        img.src = event.target.result;
        img.onload = () => {
          const canvas = document.createElement('canvas');
          const MAX_WIDTH = 1200;
          let width = img.width;
          let height = img.height;

          if (width > MAX_WIDTH) {
            height = Math.round((height * MAX_WIDTH) / width);
            width = MAX_WIDTH;
          }

          canvas.width = width;
          canvas.height = height;

          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);

          canvas.toBlob(
            (blob) => {
              if (blob) {
                const compressedFile = new File([blob], file.name.replace(/\.[^/.]+$/, "") + ".jpg", {
                  type: 'image/jpeg',
                  lastModified: Date.now()
                });
                resolve(compressedFile);
              } else {
                resolve(file);
              }
            },
            'image/jpeg',
            0.8
          );
        };
        img.onerror = () => resolve(file);
      };
      reader.onerror = () => resolve(file);
    });
  };

  const processPdfFile = (file) => {
    if (!file) return;
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      alert("Por favor, seleccione o arrastre un archivo en formato PDF.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      alert("El archivo PDF no debe superar los 5MB.");
      return;
    }
    setSelectedPdf(file);
  };

  const handlePdfChange = (e) => {
    const file = e.target.files?.[0];
    if (file) {
      processPdfFile(file);
    }
  };

  const handlePdfDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingPdf(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      processPdfFile(file);
    }
  };

  const processImageFile = async (file, index) => {
    if (!file) return;
    const isImg = file.type.startsWith('image/') || /\.(jpe?g|png|webp|bmp|gif)$/i.test(file.name);
    if (!isImg) {
      alert("Por favor, seleccione o arrastre un archivo de imagen válido (JPG, PNG, WebP).");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      alert("La imagen no debe superar los 10MB antes de la compresión.");
      return;
    }
    const compressed = await compressImage(file);
    setSelectedImages((prev) => {
      const updated = [...prev];
      updated[index] = compressed;
      return updated;
    });
  };

  const handleImageChange = async (e, index) => {
    const file = e.target.files?.[0];
    if (file) {
      await processImageFile(file, index);
    }
  };

  const handleImageDrop = async (e, index) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverIndex(null);
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      await processImageFile(file, index);
    }
  };

  const handleRemoveImage = (index) => {
    setSelectedImages((prev) => {
      const updated = [...prev];
      updated[index] = null;
      return updated;
    });
    const imgKey = `imagen_${index + 1}_path`;
    setForm((prev) => ({
      ...prev,
      [imgKey]: ''
    }));
  };

  const getUploadUrl = (path) => {
    if (!path) return '';
    const apiBase = import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8000/api';
    const uploadsBase = apiBase.replace('/api', '');
    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    return `${uploadsBase}${cleanPath}?t=${Date.now()}`;
  };

  // Listas de dimensiones y documentos
  const [sucursales, setSucursales] = useState([]);
  const [subcategorias, setSubcategorias] = useState([]);
  const [puestos, setPuestos] = useState([]);
  const [personal, setPersonal] = useState([]);
  const [localidades, setLocalidades] = useState([]);
  const [cuentasContables, setCuentasContables] = useState([]);
  const [centrosCosto, setCentrosCosto] = useState([]);
  const [fuentes, setFuentes] = useState([]);
  const [compras, setCompras] = useState([]);
  const [incorporaciones, setIncorporaciones] = useState([]);
  const [obras, setObras] = useState([]);
  const [ultimasActas, setUltimasActas] = useState([]);
  
  const [docSelectionMode, setDocSelectionMode] = useState('EXISTING_COMPRA'); // EXISTING_COMPRA | EXISTING_INCORPORACION | EXISTING_OBRA | NEW_DOCUMENT
  const [selectedCompraDetail, setSelectedCompraDetail] = useState(null);
  const [selectedIncDetail, setSelectedIncDetail] = useState(null);
  const [selectedObraDetail, setSelectedObraDetail] = useState(null);
  const [loadingListas, setLoadingListas] = useState(true);

  const [selectedCategory, setSelectedCategory] = useState('');
  const [vehiculoDetalleData, setVehiculoDetalleData] = useState(null);
  const [initialVehiculoDetalle, setInitialVehiculoDetalle] = useState(null);
  const [saveSuccessData, setSaveSuccessData] = useState(null);

  // Sincronizar selectedCategory cuando cambia cod_categoria o cuando se cargan las subcategorías
  useEffect(() => {
    if (form.cod_categoria && subcategorias.length > 0) {
      const found = subcategorias.find(s => Number(s.value) === Number(form.cod_categoria));
      if (found) {
        setSelectedCategory(found.categoria);
      }
    } else if (!form.cod_categoria) {
      setSelectedCategory('');
    }
  }, [form.cod_categoria, subcategorias]);

  const handleCategoryChange = (e) => {
    const value = e.target.value;
    setSelectedCategory(value);
    setForm((prev) => ({
      ...prev,
      cod_categoria: '',
      vida_util_anios: 0
    }));
  };

  const handleSubcategoryChange = (e) => {
    const value = e.target.value;
    const found = subcategorias.find((s) => Number(s.value) === Number(value));
    setForm((prev) => ({
      ...prev,
      cod_categoria: value,
      vida_util_anios: found ? found.vida_util_anios : 0
    }));
  };

  // Detectar si el formulario está modificado (sucio) para advertencias al salir
  useEffect(() => {
    const isFormDirty = JSON.stringify(form) !== JSON.stringify(INITIAL_FORM_STATE);
    if (setIsDirty) {
      setIsDirty(isFormDirty);
    }
  }, [form, setIsDirty]);

  // Bloquear salida del navegador o recarga si hay cambios
  useEffect(() => {
    const handleBeforeUnload = (e) => {
      const isFormDirty = JSON.stringify(form) !== JSON.stringify(INITIAL_FORM_STATE);
      if (isFormDirty) {
        e.preventDefault();
        e.returnValue = ''; // Diálogo estándar del navegador
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [form]);

  const formatDate = (dateString) => {
    if (!dateString) return '—';
    const parts = dateString.split('T')[0].split('-');
    if (parts.length === 3) {
      return `${parts[2]}/${parts[1]}/${parts[0]}`;
    }
    return dateString;
  };

  const isObra = docSelectionMode === 'EXISTING_OBRA' || (docSelectionMode === 'NEW_DOCUMENT' && form.documento_tipo === 'OBRA') || form.documento_tipo === 'OBRA';

  const autoGenerarCodigoObra = async (locId = null) => {
    try {
      const res = await fetchCodigoPatrimonialObra(locId || form.obra_id_localidad || form.id_localidad || 1);
      if (res && res.codigo) {
        setForm(prev => ({
          ...prev,
          cod_patrimonial: res.codigo
        }));
      }
    } catch (err) {
      console.error("Error al autogenerar código patrimonial de obra:", err);
    }
  };

  // Cargar listas y documentos al montar
  const reloadDocumentLists = async () => {
    try {
      const [cps, incs, obrs] = await Promise.all([fetchCompras(), fetchIncorporaciones(), fetchObras()]);
      setCompras(cps);
      setIncorporaciones(incs);
      setObras(obrs);
    } catch (err) {}
  };

  const reloadUltimasActas = async (docTipo = null) => {
    try {
      const tipo = docTipo || (isObra ? 'OBRA' : 'COMPRA');
      const actas = await fetchUltimasActas(tipo);
      setUltimasActas(actas);
    } catch (err) {}
  };

  useEffect(() => {
    Promise.all([
      fetchSucursales(), 
      fetchSubcategorias(), 
      fetchPersonal(),
      fetchLocalidades(),
      fetchCuentasContables(),
      fetchCentrosCosto(),
      fetchFuentes(),
      fetchCompras(),
      fetchIncorporaciones(),
      fetchObras(),
      fetchUltimasActas(isObra ? 'OBRA' : 'COMPRA').catch(() => [])
    ])
      .then(([suc, subcat, pers, loc, cta, cc, fte, cps, incs, obrs, actas]) => {
        setSucursales(suc);
        setSubcategorias(subcat);
        setPersonal(pers);
        setLocalidades(loc);
        setCuentasContables(cta);
        setCentrosCosto(cc);
        setFuentes(fte);
        setCompras(cps);
        setIncorporaciones(incs);
        setObras(obrs);
        setUltimasActas(actas);
      })
      .catch(() => {})
      .finally(() => setLoadingListas(false));
  }, []);

  // Recargar últimas actas y fijar Unidad Orgánica y autogenerar código cuando cambia el modo o tipo de obra
  useEffect(() => {
    reloadUltimasActas(isObra ? 'OBRA' : 'COMPRA');
    if (isObra) {
      setForm(prev => ({ ...prev, cuenta_contable: prev.cuenta_contable || '3391010101', centro_costo: '' }));
      if (!isEditMode && (!form.cod_patrimonial || !form.cod_patrimonial.startsWith('339') || form.cod_patrimonial.length !== 9)) {
        autoGenerarCodigoObra(form.obra_id_localidad);
      }
    } else {
      if (!isEditMode && form.cod_patrimonial && form.cod_patrimonial.startsWith('339')) {
        setForm(prev => ({ ...prev, cod_patrimonial: '' }));
      }
    }
  }, [isObra, docSelectionMode, form.documento_tipo]);

  // Cargar datos de activo y su documento de adquisición en modo edición
  useEffect(() => {
    if (editingActivo) {
      const initialDocCompra = editingActivo.n_doc_compra || (editingActivo.documento_tipo === 'COMPRA' ? editingActivo.n_doc : '') || '';
      const initialDocInc = editingActivo.n_doc_incorporacion || (editingActivo.documento_tipo === 'INCORPORACION' ? editingActivo.n_doc : '') || '';
      const initialDocObra = editingActivo.n_doc_obra || (editingActivo.documento_tipo === 'OBRA' ? editingActivo.n_doc : '') || '';

      setForm({
        ...INITIAL_FORM_STATE,
        cod_patrimonial: editingActivo.cod_patrimonial || '',
        documento_tipo: editingActivo.documento_tipo || 'COMPRA',
        n_doc_compra: initialDocCompra,
        n_doc_incorporacion: initialDocInc,
        n_doc_obra: initialDocObra,
        cod_categoria: editingActivo.cod_categoria || '',
        denominacion: editingActivo.denominacion || '',
        color: editingActivo.color || '',
        marca: editingActivo.marca || '',
        modelo: editingActivo.modelo || '',
        numero_serie: editingActivo.numero_serie || '',
        caracteristicas_accesorios: editingActivo.caracteristicas_accesorios || '',
        vida_util_anios: editingActivo.vida_util_anios || 0,
        id_sucursal: editingActivo.id_sucursal || '',
        unidad: editingActivo.unidad || '',
        puesto_id: editingActivo.puesto_id || '',
        cod_personal: editingActivo.cod_personal || '',
        numero_factura: editingActivo.numero_factura || '',
        fecha_alta_factura: editingActivo.fecha_alta_factura || '',
        fecha_registro_contable: editingActivo.fecha_registro_contable || '',
        fecha_asignacion: editingActivo.fecha_asignacion || '',
        valor_en_libros: formatMonetaryValue(editingActivo.valor_en_libros),
        igv: formatMonetaryValue(editingActivo.igv),
        informe_conformidad: editingActivo.informe_conformidad || '',
        n_acta: editingActivo.n_acta || '',
        estado_activo: editingActivo.estado_activo || 'REGISTRADO',
        cuenta_contable: editingActivo.cuenta_contable || '',
        centro_costo: editingActivo.centro_costo || '',
        pdf_expediente_path: editingActivo.pdf_expediente_path || '',
        imagen_1_path: editingActivo.imagen_1_path || '',
        imagen_2_path: editingActivo.imagen_2_path || '',
        imagen_3_path: editingActivo.imagen_3_path || '',
        imagen_4_path: editingActivo.imagen_4_path || '',

        // Campos Regulatorios (SUNASS / Anexo 7)
        codigo_origen: editingActivo.codigo_origen ?? 1,
        codigo_servicio: editingActivo.codigo_servicio ?? 1,
        clase_regulatoria: editingActivo.clase_regulatoria ?? 16,
        revaluacion: formatMonetaryValue(editingActivo.revaluacion || '0.00'),
        estado_regulatorio: (editingActivo.estado_activo === 'BAJA' || editingActivo.estado_activo === 'PARA BAJA')
          ? 2
          : (editingActivo.estado_regulatorio ?? 1),
        entidad_4: editingActivo.entidad_4 || '',
        entidad_5: editingActivo.entidad_5 || '',
      });
      setError(null);
      setSuccess(false);

      if (editingActivo.documento_tipo === 'COMPRA' && initialDocCompra) {
        setDocSelectionMode('EXISTING_COMPRA');
        fetchCompra(initialDocCompra)
          .then((compra) => {
            setSelectedCompraDetail(compra);
            setForm((prev) => ({
              ...prev,
              compra_fecha_oc: compra.fecha_oc || '',
              compra_id_localidad: compra.id_localidad || '',
              compra_nota_pedido: compra.nota_pedido || '',
              compra_certificacion_presupuestal: compra.certificacion_presupuestal || '',
              compra_id_fuente: compra.id_fuente || '',
              compra_requerido_por: compra.requerido_por || '',
              compra_concepto: compra.concepto || '',
            }));
          })
          .catch(() => {
            // Si el documento no existe en BD, cambiar a registro manual manteniendo el número
            setDocSelectionMode('NEW_DOCUMENT');
          });
      } else if (editingActivo.documento_tipo === 'INCORPORACION' && initialDocInc) {
        setDocSelectionMode('EXISTING_INCORPORACION');
        fetchIncorporacion(initialDocInc)
          .then((inc) => {
            setSelectedIncDetail(inc);
            setForm((prev) => ({
              ...prev,
              inc_fecha_doc: inc.fecha_doc || '',
              inc_id_localidad: inc.id_localidad || '',
              inc_nota_pedido: inc.nota_pedido || '',
              inc_certificacion_presupuestal: inc.certificacion_presupuestal || '',
              inc_id_fuente: inc.id_fuente || '',
              inc_fuente_origen: inc.fuente_origen || '',
              inc_origen: inc.origen || '',
              inc_fecha_alta: inc.fecha_alta || '',
              inc_concepto: inc.concepto || '',
            }));
          })
          .catch(() => {
            setDocSelectionMode('NEW_DOCUMENT');
          });
      } else if (editingActivo.documento_tipo === 'OBRA' && initialDocObra) {
        setDocSelectionMode('EXISTING_OBRA');
        fetchObra(initialDocObra)
          .then((obra) => {
            setSelectedObraDetail(obra);
            setForm((prev) => ({
              ...prev,
              obra_fecha_doc: obra.fecha_doc || '',
              obra_id_localidad: obra.id_localidad || '',
              obra_nota_pedido: obra.nota_pedido || '',
              obra_certificacion_presupuestal: obra.certificacion_presupuestal || '',
              obra_id_fuente: obra.id_fuente || '',
              obra_requerido_por: obra.requerido_por || '',
              obra_concepto: obra.concepto || '',
            }));
          })
          .catch(() => {
            setDocSelectionMode('NEW_DOCUMENT');
          });
      }
      setInitialVehiculoDetalle(null);
      setVehiculoDetalleData(null);
      if (editingActivo.categoria && editingActivo.categoria.toLowerCase().startsWith('vehiculo')) {
        fetchVehiculoDetalle(editingActivo.cod_patrimonial)
          .then((vehDetail) => {
            if (vehDetail) {
              setInitialVehiculoDetalle(vehDetail);
              setVehiculoDetalleData(vehDetail);
            }
          })
          .catch(() => {});
      }
    } else {
      setForm(INITIAL_FORM_STATE);
      setSelectedCompraDetail(null);
      setSelectedIncDetail(null);
      setSelectedObraDetail(null);
      setSelectedCategory('');
      setInitialVehiculoDetalle(null);
      setVehiculoDetalleData(null);
      setDocSelectionMode('EXISTING_COMPRA');
    }
  }, [editingActivo]);

  // Manejar el documento pre-seleccionado que proviene de la pestaña Documentos
  useEffect(() => {
    if (preSelectedDoc) {
      const { tipo, n_doc } = preSelectedDoc;
      setForm(prev => ({
        ...prev,
        documento_tipo: tipo,
        n_doc_compra: tipo === 'COMPRA' ? n_doc : '',
        n_doc_incorporacion: tipo === 'INCORPORACION' ? n_doc : '',
        n_doc_obra: tipo === 'OBRA' ? n_doc : '',
      }));
      if (tipo === 'COMPRA') {
        setDocSelectionMode('EXISTING_COMPRA');
        fetchCompra(n_doc)
          .then((compra) => {
            setSelectedCompraDetail(compra);
            setForm((prev) => ({
              ...prev,
              compra_fecha_oc: compra.fecha_oc || '',
              compra_id_localidad: compra.id_localidad || '',
              compra_nota_pedido: compra.nota_pedido || '',
              compra_certificacion_presupuestal: compra.certificacion_presupuestal || '',
              compra_id_fuente: compra.id_fuente || '',
              compra_requerido_por: compra.requerido_por || '',
              compra_concepto: compra.concepto || '',
              cuenta_contable: compra.cuenta_contable || prev.cuenta_contable || '',
              centro_costo: compra.centro_costo || prev.centro_costo || '',
            }));
          })
          .catch(() => {});
      } else if (tipo === 'INCORPORACION') {
        setDocSelectionMode('EXISTING_INCORPORACION');
        fetchIncorporacion(n_doc)
          .then((inc) => {
            setSelectedIncDetail(inc);
            setForm((prev) => ({
              ...prev,
              inc_fecha_doc: inc.fecha_doc || '',
              inc_id_localidad: inc.id_localidad || '',
              inc_nota_pedido: inc.nota_pedido || '',
              inc_certificacion_presupuestal: inc.certificacion_presupuestal || '',
              inc_id_fuente: inc.id_fuente || '',
              inc_fuente_origen: inc.fuente_origen || '',
              inc_origen: inc.origen || '',
              inc_fecha_alta: inc.fecha_alta || '',
              inc_concepto: inc.concepto || '',
              cuenta_contable: inc.cuenta_contable || prev.cuenta_contable || '',
              centro_costo: inc.centro_costo || prev.centro_costo || '',
            }));
          })
          .catch(() => {});
      } else if (tipo === 'OBRA') {
        setDocSelectionMode('EXISTING_OBRA');
        fetchObra(n_doc)
          .then((obra) => {
            setSelectedObraDetail(obra);
            setForm((prev) => ({
              ...prev,
              obra_fecha_doc: obra.fecha_doc || '',
              obra_id_localidad: obra.id_localidad || '',
              obra_nota_pedido: obra.nota_pedido || '',
              obra_certificacion_presupuestal: obra.certificacion_presupuestal || '',
              obra_id_fuente: obra.id_fuente || '',
              obra_fuente_origen: obra.fuente_origen || '',
              obra_origen: obra.origen || '',
              obra_fecha_alta: obra.fecha_alta || '',
              obra_concepto: obra.concepto || '',
              cuenta_contable: obra.cuenta_contable || prev.cuenta_contable || '',
              centro_costo: obra.centro_costo || prev.centro_costo || '',
            }));
          })
          .catch(() => {});
      }
    }
  }, [preSelectedDoc]);

  // Recargar puestos al cambiar sucursal
  useEffect(() => {
    if (form.id_sucursal) {
      fetchPuestos(form.id_sucursal)
        .then(setPuestos)
        .catch(() => setPuestos([]));
      if (!editingActivo || Number(editingActivo.id_sucursal) !== Number(form.id_sucursal)) {
        setForm((prev) => ({ ...prev, puesto_id: '', unidad: '' }));
      }
    } else {
      setPuestos([]);
      setForm((prev) => ({ ...prev, puesto_id: '', unidad: '' }));
    }
  }, [form.id_sucursal]);

  const handleSelectExistingCompra = async (e) => {
    const value = e.target.value;
    setForm((prev) => ({
      ...prev,
      n_doc_compra: value,
      n_doc_incorporacion: '',
      n_doc_obra: '',
      documento_tipo: 'COMPRA'
    }));
    if (value) {
      try {
        const compra = await fetchCompra(value);
        setSelectedCompraDetail(compra);
        setForm((prev) => ({
          ...prev,
          cuenta_contable: compra.cuenta_contable || prev.cuenta_contable || '',
          centro_costo: compra.centro_costo || prev.centro_costo || '',
        }));
      } catch (err) {
        setSelectedCompraDetail(null);
      }
    } else {
      setSelectedCompraDetail(null);
    }
  };

  const handleSelectExistingInc = async (e) => {
    const value = e.target.value;
    setForm((prev) => ({
      ...prev,
      n_doc_incorporacion: value,
      n_doc_compra: '',
      n_doc_obra: '',
      documento_tipo: 'INCORPORACION'
    }));
    if (value) {
      try {
        const inc = await fetchIncorporacion(value);
        setSelectedIncDetail(inc);
        setForm((prev) => ({
          ...prev,
          cuenta_contable: inc.cuenta_contable || prev.cuenta_contable || '',
          centro_costo: inc.centro_costo || prev.centro_costo || '',
        }));
      } catch (err) {
        setSelectedIncDetail(null);
      }
    } else {
      setSelectedIncDetail(null);
    }
  };

  const handleSelectExistingObra = async (e) => {
    const value = e.target.value;
    setForm((prev) => {
      return {
        ...prev,
        n_doc_obra: value,
        n_doc_compra: '',
        n_doc_incorporacion: '',
        documento_tipo: 'OBRA',
        centro_costo: '',
      };
    });
    if (value) {
      try {
        const obra = await fetchObra(value);
        setSelectedObraDetail(obra);
        
        let autogeneratedCode = '';
        try {
          const resCodigo = await fetchCodigoPatrimonialObra(obra.id_localidad || 1);
          autogeneratedCode = resCodigo.codigo;
        } catch (err) {
          console.error("Error generating patrimonial code:", err);
        }

        setForm((prev) => {
          return {
            ...prev,
            cod_patrimonial: autogeneratedCode || prev.cod_patrimonial || '',
            cuenta_contable: obra.cuenta_contable || prev.cuenta_contable || '3391010101',
            centro_costo: '',
          };
        });
      } catch (err) {
        setSelectedObraDetail(null);
      }
    } else {
      setSelectedObraDetail(null);
    }
  };

  const handleChange = (e) => {
    const { name, value } = e.target;
    if (name === 'valor_en_libros' || name === 'igv' || name === 'revaluacion') {
      const formatted = formatMonetaryInput(value);
      setForm((prev) => ({ ...prev, [name]: formatted }));
    } else if (name === 'estado_activo') {
      const isBaja = value === 'BAJA' || value === 'PARA BAJA';
      setForm((prev) => ({
        ...prev,
        estado_activo: value,
        estado_regulatorio: isBaja ? 2 : (prev.estado_regulatorio === 2 ? 1 : prev.estado_regulatorio)
      }));
    } else if (name === 'cod_patrimonial') {
      const valOnlyDigits = value.replace(/\D/g, '').slice(0, 9);
      setForm((prev) => ({ ...prev, [name]: valOnlyDigits }));
    } else if (name === 'id_sucursal') {
      setForm((prev) => ({
        ...prev,
        id_sucursal: value,
        unidad: '',
        puesto_id: '',
      }));
    } else if (name === 'unidad') {
      const matching = puestos.filter(p => p.departamento === value);
      setForm((prev) => ({
        ...prev,
        unidad: value,
        puesto_id: matching.length === 1 ? String(matching[0].value) : ''
      }));
    } else if (name === 'puesto_id') {
      const postObj = puestos.find(p => String(p.value) === String(value));
      setForm((prev) => ({
        ...prev,
        puesto_id: value,
        unidad: postObj?.departamento || prev.unidad
      }));
    } else {
      setForm((prev) => ({ ...prev, [name]: value }));
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccess(false);

    try {
      // Validaciones extras de negocio en frontend
      if (!form.id_sucursal) {
        throw new Error("Por favor, seleccione una Sucursal.");
      }
      if (!form.cod_categoria) {
        throw new Error("Por favor, seleccione una Subcategoría.");
      }
      if (!form.denominacion || !form.denominacion.trim()) {
        throw new Error("La Denominación del activo es obligatoria.");
      }
      if (form.cod_patrimonial.length !== 9 || !/^[0-9]+$/.test(form.cod_patrimonial)) {
        throw new Error("El Código Patrimonial debe tener exactamente 9 dígitos numéricos.");
      }

      const cleanDigits = (val) => val ? val.replace(/\D/g, '') : '';
      const ccClean = cleanDigits(form.cuenta_contable);
      if (!ccClean) {
        throw new Error("La Cuenta Contable es obligatoria para el activo fijo.");
      }
      if (ccClean.length !== 10) {
        throw new Error("La Cuenta Contable debe tener exactamente 10 dígitos (números).");
      }

      let ccCostoClean = null;
      if (docSelectionMode !== 'EXISTING_OBRA') {
        ccCostoClean = cleanDigits(form.centro_costo);
        if (!ccCostoClean) {
          throw new Error("El Centro de Costo es obligatorio para el activo fijo.");
        }
        if (ccCostoClean.length !== 8) {
          throw new Error("El Centro de Costo debe tener exactamente 8 dígitos (números).");
        }
      }

      let docTipo = form.documento_tipo;
      let docCompra = form.n_doc_compra;
      let docInc = form.n_doc_incorporacion;
      let docObra = form.n_doc_obra;

      if (docSelectionMode === 'EXISTING_COMPRA') {
        docTipo = 'COMPRA';
        if (!docCompra) throw new Error("Por favor, seleccione una Orden de Compra registrada.");
      } else if (docSelectionMode === 'EXISTING_INCORPORACION') {
        docTipo = 'INCORPORACION';
        if (!docInc) throw new Error("Por favor, seleccione un Documento de Incorporación registrado.");
      } else if (docSelectionMode === 'EXISTING_OBRA') {
        docTipo = 'OBRA';
        if (!docObra) throw new Error("Por favor, seleccione un Expediente de Obra registrado.");
      } else {
        // NEW DOCUMENT
        const cleanDigits = (val) => val ? val.replace(/\D/g, '') : '';
        if (docTipo === 'COMPRA') {
          docCompra = cleanDigits(form.n_doc_compra);
          if (docCompra.length !== 7) {
            throw new Error("El N° de Orden de Compra debe tener exactamente 7 dígitos (números).");
          }
          
          const npClean = cleanDigits(form.compra_nota_pedido);
          if (npClean && npClean.length > 7) {
            throw new Error("La Nota de Pedido no debe tener más de 7 dígitos.");
          }
          form.compra_nota_pedido = npClean;

          let certClean = cleanDigits(form.compra_certificacion_presupuestal);
          if (certClean && certClean.length < 4) {
            certClean = certClean.padStart(4, '0');
          }
          form.compra_certificacion_presupuestal = certClean;
        } else if (docTipo === 'INCORPORACION') {
          docInc = form.n_doc_incorporacion ? form.n_doc_incorporacion.trim() : '';
          if (!docInc) {
            throw new Error("El N° de Resolución/Expediente es requerido.");
          }
          if (docInc.length > 30) {
            throw new Error("El N° de Resolución/Expediente no debe exceder los 30 caracteres.");
          }
          
          const npClean = cleanDigits(form.inc_nota_pedido);
          if (npClean && npClean.length > 7) {
            throw new Error("La Nota de Pedido de la incorporación no debe tener más de 7 dígitos.");
          }
          form.inc_nota_pedido = npClean || null;

          let certClean = cleanDigits(form.inc_certificacion_presupuestal);
          if (certClean && certClean.length < 4) {
            certClean = certClean.padStart(4, '0');
          }
          form.inc_certificacion_presupuestal = certClean || null;
        } else {
          docObra = form.n_doc_obra ? form.n_doc_obra.trim() : '';
          if (!docObra) {
            throw new Error("El N° de Resolución/Expediente de Obra es requerido.");
          }
          if (docObra.length > 30) {
            throw new Error("El N° de Resolución/Expediente de Obra no debe exceder los 30 caracteres.");
          }
          
          const npClean = cleanDigits(form.obra_nota_pedido);
          if (npClean && npClean.length > 7) {
            throw new Error("La Nota de Pedido de la obra no debe tener más de 7 dígitos.");
          }
          form.obra_nota_pedido = npClean || null;

          let certClean = cleanDigits(form.obra_certificacion_presupuestal);
          if (certClean && certClean.length < 4) {
            certClean = certClean.padStart(4, '0');
          }
          form.obra_certificacion_presupuestal = certClean || null;
        }
      }

      const payload = {
        ...form,
        documento_tipo: docTipo,
        n_doc_compra: docTipo === 'COMPRA' ? docCompra : null,
        n_doc_incorporacion: docTipo === 'INCORPORACION' ? docInc : null,
        n_doc_obra: docTipo === 'OBRA' ? docObra : null,
        cod_categoria: Number(form.cod_categoria),
        id_sucursal: Number(form.id_sucursal),
        vida_util_anios: Number(form.vida_util_anios) || 0,
        valor_en_libros: cleanMoney(form.valor_en_libros),
        puesto_id: form.puesto_id ? Number(form.puesto_id) : null,
        igv: form.igv ? cleanMoney(form.igv) : null,
        cuenta_contable: ccClean,
        centro_costo: ccCostoClean,
        
        // Mapear campos Compra
        compra_fecha_oc: docSelectionMode === 'EXISTING_COMPRA' && selectedCompraDetail ? selectedCompraDetail.fecha_oc : (form.compra_fecha_oc || null),
        compra_id_localidad: docSelectionMode === 'EXISTING_COMPRA' && selectedCompraDetail ? selectedCompraDetail.id_localidad : (form.compra_id_localidad ? Number(form.compra_id_localidad) : null),
        compra_nota_pedido: docSelectionMode === 'EXISTING_COMPRA' && selectedCompraDetail ? selectedCompraDetail.nota_pedido : (form.compra_nota_pedido || null),
        compra_certificacion_presupuestal: docSelectionMode === 'EXISTING_COMPRA' && selectedCompraDetail ? selectedCompraDetail.certificacion_presupuestal : (form.compra_certificacion_presupuestal || null),
        compra_id_fuente: docSelectionMode === 'EXISTING_COMPRA' && selectedCompraDetail ? selectedCompraDetail.id_fuente : (form.compra_id_fuente ? Number(form.compra_id_fuente) : null),
        compra_requerido_por: docSelectionMode === 'EXISTING_COMPRA' && selectedCompraDetail ? selectedCompraDetail.requerido_por : (form.compra_requerido_por || null),
        compra_concepto: docSelectionMode === 'EXISTING_COMPRA' && selectedCompraDetail ? selectedCompraDetail.concepto : (form.compra_concepto || null),

        // Mapear campos Incorporacion
        inc_fecha_doc: docSelectionMode === 'EXISTING_INCORPORACION' && selectedIncDetail ? selectedIncDetail.fecha_doc : (form.inc_fecha_doc || null),
        inc_id_localidad: docSelectionMode === 'EXISTING_INCORPORACION' && selectedIncDetail ? selectedIncDetail.id_localidad : (form.inc_id_localidad ? Number(form.inc_id_localidad) : null),
        inc_nota_pedido: docSelectionMode === 'EXISTING_INCORPORACION' && selectedIncDetail ? selectedIncDetail.nota_pedido : (form.inc_nota_pedido || null),
        inc_certificacion_presupuestal: docSelectionMode === 'EXISTING_INCORPORACION' && selectedIncDetail ? selectedIncDetail.certificacion_presupuestal : (form.inc_certificacion_presupuestal || null),
        inc_id_fuente: docSelectionMode === 'EXISTING_INCORPORACION' && selectedIncDetail ? selectedIncDetail.id_fuente : (form.inc_id_fuente ? Number(form.inc_id_fuente) : null),
        inc_fuente_origen: (() => {
          if (docSelectionMode === 'EXISTING_INCORPORACION' && selectedIncDetail) {
            return selectedIncDetail.fuente_origen;
          }
          const selectedFuenteId = form.inc_id_fuente ? Number(form.inc_id_fuente) : null;
          if (selectedFuenteId === 5) return 'LIQ OBRAS';
          if (selectedFuenteId === 6) return 'TRANSFERENCIA';
          if (selectedFuenteId === 7) return 'DONACION';
          return null;
        })(),
        inc_origen: docSelectionMode === 'EXISTING_INCORPORACION' && selectedIncDetail ? selectedIncDetail.origen : (form.inc_origen || null),
        inc_fecha_alta: docSelectionMode === 'EXISTING_INCORPORACION' && selectedIncDetail ? selectedIncDetail.fecha_alta : (form.inc_fecha_alta || null),
        inc_concepto: docSelectionMode === 'EXISTING_INCORPORACION' && selectedIncDetail ? selectedIncDetail.concepto : (form.inc_concepto || null),

        // Mapear campos Obras
        obra_fecha_doc: docSelectionMode === 'EXISTING_OBRA' && selectedObraDetail ? selectedObraDetail.fecha_doc : (form.obra_fecha_doc || null),
        obra_id_localidad: docSelectionMode === 'EXISTING_OBRA' && selectedObraDetail ? selectedObraDetail.id_localidad : (form.obra_id_localidad ? Number(form.obra_id_localidad) : null),
        obra_nota_pedido: docSelectionMode === 'EXISTING_OBRA' && selectedObraDetail ? selectedObraDetail.nota_pedido : (form.obra_nota_pedido || null),
        obra_certificacion_presupuestal: docSelectionMode === 'EXISTING_OBRA' && selectedObraDetail ? selectedObraDetail.certificacion_presupuestal : (form.obra_certificacion_presupuestal || null),
        obra_id_fuente: docSelectionMode === 'EXISTING_OBRA' && selectedObraDetail ? selectedObraDetail.id_fuente : (form.obra_id_fuente ? Number(form.obra_id_fuente) : null),
        obra_fuente_origen: (() => {
          if (docSelectionMode === 'EXISTING_OBRA' && selectedObraDetail) {
            return selectedObraDetail.fuente_origen;
          }
          const selectedFuenteId = form.obra_id_fuente ? Number(form.obra_id_fuente) : null;
          if (selectedFuenteId === 5) return 'LIQ OBRAS';
          if (selectedFuenteId === 6) return 'TRANSFERENCIA';
          if (selectedFuenteId === 7) return 'DONACION';
          return null;
        })(),
        obra_origen: docSelectionMode === 'EXISTING_OBRA' && selectedObraDetail ? selectedObraDetail.origen : (form.obra_origen || null),
        obra_fecha_alta: docSelectionMode === 'EXISTING_OBRA' && selectedObraDetail ? selectedObraDetail.fecha_alta : (form.obra_fecha_alta || null),
        obra_concepto: docSelectionMode === 'EXISTING_OBRA' && selectedObraDetail ? selectedObraDetail.concepto : (form.obra_concepto || null),

        color: form.color || null,
        marca: form.marca || null,
        modelo: form.modelo || null,
        numero_serie: form.numero_serie || null,
        caracteristicas_accesorios: form.caracteristicas_accesorios || null,
        unidad: form.unidad || null,
        cod_personal: form.cod_personal || null,
        numero_factura: form.numero_factura || null,
        fecha_alta_factura: form.fecha_alta_factura || null,
        fecha_registro_contable: form.fecha_registro_contable || null,
        fecha_asignacion: form.fecha_asignacion || null,
        informe_conformidad: form.informe_conformidad || null,
        n_acta: form.n_acta || null,

        // Campos Regulatorios (SUNASS / Anexo 7)
        codigo_origen: Number(form.codigo_origen) || 1,
        codigo_servicio: Number(form.codigo_servicio) || 1,
        clase_regulatoria: Number(form.clase_regulatoria) || 16,
        revaluacion: form.revaluacion ? cleanMoney(form.revaluacion) : 0,
        estado_regulatorio: (form.estado_activo === 'BAJA' || form.estado_activo === 'PARA BAJA') 
          ? 2 
          : (Number(form.estado_regulatorio) || 1),
        entidad_4: form.entidad_4 || null,
        entidad_5: form.entidad_5 || null,
      };

      if (isEditMode) {
        await updateActivo(editingActivo?.cod_patrimonial || form.cod_patrimonial, payload);
      } else {
        await createActivo(payload);
      }

      if (selectedCategory && selectedCategory.toLowerCase().startsWith('vehiculo') && vehiculoDetalleData) {
        await upsertVehiculoDetalle(form.cod_patrimonial, vehiculoDetalleData);
        if (vehiculoDetalleData.tiveFile) {
          try {
            await uploadTivePdf(form.cod_patrimonial, vehiculoDetalleData.tiveFile);
          } catch (e) {
            console.error('Error subiendo TIVE PDF:', e);
          }
        }
        // Guardar o actualizar SOAT si se ingresaron datos
        if (vehiculoDetalleData.soat_fecha_inicio || vehiculoDetalleData.soat_fecha_vencimiento || vehiculoDetalleData.soat_numero_poliza || vehiculoDetalleData.soatFile) {
          try {
            const soatPayload = {
              cod_patrimonial: form.cod_patrimonial,
              numero_poliza: vehiculoDetalleData.soat_numero_poliza?.trim() || '',
              compania_aseguradora: vehiculoDetalleData.soat_compania_aseguradora?.trim() || '',
              fecha_inicio: vehiculoDetalleData.soat_fecha_inicio || null,
              fecha_vencimiento: vehiculoDetalleData.soat_fecha_vencimiento || null,
              monto: vehiculoDetalleData.soat_monto ? parseFloat(vehiculoDetalleData.soat_monto) : null,
              observaciones: vehiculoDetalleData.soat_observaciones?.trim() || ''
            };
            let savedSoat = null;
            if (vehiculoDetalleData.id_soat) {
              savedSoat = await updateSoat(vehiculoDetalleData.id_soat, soatPayload);
            } else if (soatPayload.fecha_inicio && soatPayload.fecha_vencimiento) {
              savedSoat = await createSoat(soatPayload);
            }
            if (vehiculoDetalleData.soatFile) {
              const soatTarget = savedSoat?.id_soat || vehiculoDetalleData.id_soat || form.cod_patrimonial;
              await uploadSoatPdf(soatTarget, vehiculoDetalleData.soatFile);
            }
          } catch (e) {
            console.error('Error guardando SOAT en vehiculo:', e);
          }
        }
      }

      // Subir archivos si existen
      if (selectedPdf || selectedImages.some(img => img !== null)) {
        const formData = new FormData();
        if (selectedPdf) formData.append('pdf_file', selectedPdf);
        if (selectedImages[0]) formData.append('imagen_1', selectedImages[0]);
        if (selectedImages[1]) formData.append('imagen_2', selectedImages[1]);
        if (selectedImages[2]) formData.append('imagen_3', selectedImages[2]);
        if (selectedImages[3]) formData.append('imagen_4', selectedImages[3]);
        
        await uploadActivoFiles(form.cod_patrimonial, formData);
      }

      setSuccess(true);
      reloadUltimasActas();

      if (isEditMode) {
        if (setIsDirty) setIsDirty(false);
        if (onSuccess) onSuccess();
        if (onCancelEdit) onCancelEdit();
      } else {
        if (setIsDirty) setIsDirty(false);
        if (onSuccess) onSuccess();
        setSaveSuccessData({
          cod_patrimonial: form.cod_patrimonial,
          denominacion: form.denominacion || 'Activo Registrado',
          documento_tipo: docTipo,
          n_doc: docTipo === 'COMPRA' ? docCompra : (docTipo === 'INCORPORACION' ? docInc : docObra)
        });
      }
    } catch (err) {
      setError(err.message || 'Error al guardar el activo fijo.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleContinueAdding = () => {
    const savedDocTipo = saveSuccessData?.documento_tipo;
    const isSavedObra = savedDocTipo === 'OBRA';
    setSaveSuccessData(null);
    setSuccess(false);

    setForm((prev) => ({
      ...INITIAL_FORM_STATE,
      documento_tipo: prev.documento_tipo,
      n_doc_compra: prev.n_doc_compra,
      n_doc_incorporacion: prev.n_doc_incorporacion,
      n_doc_obra: prev.n_doc_obra,
      id_sucursal: prev.id_sucursal,
      unidad: prev.unidad,
      puesto_id: prev.puesto_id,
      cod_personal: prev.cod_personal,
      fecha_asignacion: prev.fecha_asignacion,
      fecha_alta_factura: prev.fecha_alta_factura,
      fecha_registro_contable: prev.fecha_registro_contable,
      cuenta_contable: prev.cuenta_contable,
      centro_costo: isSavedObra ? '' : prev.centro_costo,
      
      // Mapear campos persistidos del documento
      compra_fecha_oc: prev.compra_fecha_oc,
      compra_id_localidad: prev.compra_id_localidad,
      compra_nota_pedido: prev.compra_nota_pedido,
      compra_certificacion_presupuestal: prev.compra_certificacion_presupuestal,
      compra_id_fuente: prev.compra_id_fuente,
      compra_requerido_por: prev.compra_requerido_por,
      compra_concepto: prev.compra_concepto,
      inc_fecha_doc: prev.inc_fecha_doc,
      inc_id_localidad: prev.inc_id_localidad,
      inc_nota_pedido: prev.inc_nota_pedido,
      inc_certificacion_presupuestal: prev.inc_certificacion_presupuestal,
      inc_id_fuente: prev.inc_id_fuente,
      inc_origen: prev.inc_origen,
      inc_fecha_alta: prev.inc_fecha_alta,
      inc_concepto: prev.inc_concepto,
      obra_fecha_doc: prev.obra_fecha_doc,
      obra_id_localidad: prev.obra_id_localidad,
      obra_nota_pedido: prev.obra_nota_pedido,
      obra_certificacion_presupuestal: prev.obra_certificacion_presupuestal,
      obra_id_fuente: prev.obra_id_fuente,
      obra_origen: prev.obra_origen,
      obra_fecha_alta: prev.obra_fecha_alta,
      obra_requerido_por: prev.obra_requerido_por,
      obra_concepto: prev.obra_concepto,
    }));
    setSelectedPdf(null);
    setSelectedImages([null, null, null]);
    setSelectedCategory('');
    setVehiculoDetalleData(null);

    if (isSavedObra) {
      autoGenerarCodigoObra(form.obra_id_localidad);
    }
  };

  const handleFinishAndExit = () => {
    if (setIsDirty) setIsDirty(false);
    setSaveSuccessData(null);
    setSuccess(false);
    setForm(INITIAL_FORM_STATE);
    setSelectedCompraDetail(null);
    setSelectedIncDetail(null);
    setSelectedObraDetail(null);
    setSelectedPdf(null);
    setSelectedImages([null, null, null]);
    setSelectedCategory('');
    setVehiculoDetalleData(null);
    if (onClearPreSelectedDoc) onClearPreSelectedDoc();
    if (onNavigateTab) onNavigateTab('DOCUMENTOS');
  };

  // Opciones de combos
  // Obtener categorías únicas
  const uniqueCategories = [...new Set(subcategorias.map(s => s.categoria))].sort();
  const categoryOpts = uniqueCategories.map(cat => ({ value: cat, label: cat }));

  // Obtener subcategorías filtradas por la categoría seleccionada
  const subcategoriaOpts = subcategorias
    .filter(s => s.categoria === selectedCategory)
    .map(s => ({
      value: String(s.value),
      label: s.label,
    }));


  const selectedSucursal = sucursales.find(s => Number(s.value) === Number(form.id_sucursal));
  const isSedeCentral = selectedSucursal?.tipo_sucursal === 'SEDE_CENTRAL';

  const sucursalOpts = sucursales.map((s) => ({
    value: s.value,
    label: s.label,
  }));

  const UO_ORDER = [
    'UNIDAD OPERATIVA',
    'COMERCIAL',
    'PTAP',
    'PTAR',
    'RESERVORIO',
    'PTA BOMBEO',
    'CAPTACIÓN',
    'L. CONDUCCIÓN',
    'L. ADUCCIÓN',
    'REDES DE AGUA',
    'REDES DE DESAGÜE',
  ];

  // Unidad Orgánica options
  let unidadOpts = [];
  if (form.id_sucursal) {
    const departments = Array.from(
      new Set(
        puestos
          .map(p => p.departamento)
          .filter(dept => dept && dept.trim() !== '')
      )
    );
    if (isSedeCentral) {
      departments.sort();
    } else {
      departments.sort((a, b) => {
        const ia = UO_ORDER.indexOf(a);
        const ib = UO_ORDER.indexOf(b);
        if (ia !== -1 && ib !== -1) return ia - ib;
        if (ia !== -1) return -1;
        if (ib !== -1) return 1;
        return a.localeCompare(b, 'es');
      });
    }
    unidadOpts = departments.map(dept => ({
      value: dept,
      label: dept
    }));
    if (form.unidad && !unidadOpts.some(o => o.value === form.unidad)) {
      unidadOpts = [...unidadOpts, { value: form.unidad, label: form.unidad }];
    }
  }

  // Puesto options (filtered by Unidad Orgánica for all sucursales)
  let puestoOpts = [];
  if (form.id_sucursal) {
    const filteredPuestos = form.unidad
      ? puestos.filter(p => p.departamento === form.unidad)
      : [];
    puestoOpts = filteredPuestos.map(p => ({
      value: String(p.value),
      label: p.label
    }));
    if (
      editingActivo &&
      form.puesto_id &&
      String(editingActivo.puesto_id) === String(form.puesto_id) &&
      !puestoOpts.some(o => String(o.value) === String(form.puesto_id))
    ) {
      puestoOpts = [
        ...puestoOpts,
        { value: String(editingActivo.puesto_id), label: editingActivo.puesto || String(editingActivo.puesto_id) }
      ];
    }
  }

  const personalOpts = personal.map((p) => ({
    value: p.value,
    label: p.label,
  }));

  const localidadOpts = sortLocalidades(localidades.map((l) => ({
    value: l.value,
    label: l.label,
  })));

  const cuentaContableOpts = cuentasContables.map((c) => ({
    value: c.value,
    label: c.label,
  }));

  const centroCostoOpts = centrosCosto.map((c) => ({
    value: c.value,
    label: c.label,
  }));

  // Orden de Compra: Solo comprende RECURSOS ORDINARIOS (1), PMO (2), MRSE (3), PCC (4), ordenados por value (id_fuente)
  const compraFuenteOpts = fuentes
    .filter(f => [1, 2, 3, 4].includes(Number(f.value)))
    .map(f => {
      let label = f.label;
      if (Number(f.value) === 3) label = 'MRESE';
      return { value: String(f.value), label };
    })
    .sort((a, b) => Number(a.value) - Number(b.value));

  const getFuenteLabel = (id_fuente) => {
    if (!id_fuente) return '—';
    const found = fuentes.find(f => Number(f.value) === Number(id_fuente));
    if (found) {
      if (Number(found.value) === 3) return 'MRESE';
      return found.label;
    }
    return String(id_fuente);
  };

  const getPersonalName = (codOrName) => {
    if (!codOrName) return '—';
    const found = personal.find(p => String(p.value).trim().toUpperCase() === String(codOrName).trim().toUpperCase());
    if (found) {
      return found.label;
    }
    return String(codOrName);
  };

  const getLocalidadLabel = (id_localidad) => {
    if (!id_localidad) return '—';
    const found = localidades.find(l => Number(l.value) === Number(id_localidad) || String(l.value) === String(id_localidad));
    if (found) return found.label;
    return String(id_localidad);
  };

  // Helper para contar cuántos activos están registrados bajo un número de acta
  const countBienesPorActa = (actaQuery) => {
    if (!actaQuery || !String(actaQuery).trim()) return 0;
    const rawClean = String(actaQuery).trim().toLowerCase();
    const digitsOnly = rawClean.replace(/\D/g, '');
    const numVal = parseInt(digitsOnly, 10);

    // 1. Conteo directo sobre la lista completa de activos en memoria
    if (activos && activos.length > 0) {
      const matched = activos.filter(item => {
        const a = String(item.n_acta || '').trim().toLowerCase();
        const aEntrega = String(item.n_acta_entrega || '').trim().toLowerCase();
        if (a === rawClean || aEntrega === rawClean) return true;
        const aDigits = a.replace(/\D/g, '');
        const aEntregaDigits = aEntrega.replace(/\D/g, '');
        if (!isNaN(numVal) && numVal > 0) {
          if (parseInt(aDigits, 10) === numVal) return true;
          if (parseInt(aEntregaDigits, 10) === numVal) return true;
        }
        return false;
      });
      return matched.length;
    }

    // 2. Fallback con la lista agregada del backend
    if (ultimasActas && ultimasActas.length > 0) {
      const found = ultimasActas.find(a => {
        const aStr = String(a.n_acta || '').trim().toLowerCase();
        if (aStr === rawClean) return true;
        const aDigits = aStr.replace(/\D/g, '');
        if (!isNaN(numVal) && numVal > 0 && parseInt(aDigits, 10) === numVal) return true;
        return false;
      });
      if (found) return found.total_bienes || 0;
    }
    return 0;
  };

  // Última acta registrada (priorizando año actual)
  const currentYear = new Date().getFullYear();
  const actasDelAnio = (ultimasActas || []).filter(a => Number(a.anio) === currentYear || !a.anio);
  const actasListToUse = actasDelAnio.length > 0 ? actasDelAnio : (ultimasActas || []);
  const ultimaActaObj = actasListToUse.length > 0 ? actasListToUse[0] : null;

  // Contador dinámico de registros para el acta escrita en el input
  const typedActaClean = (form.n_acta || '').trim();
  const typedActaCount = countBienesPorActa(typedActaClean);

  // Incorporación (Procedencia): Solo comprende Liquidación de obra (5), Transferencia (6), Donación (7), ordenados por value (id_fuente)
  const incProcedenciaOpts = fuentes
    .filter(f => [5, 6, 7].includes(Number(f.value)))
    .map(f => {
      let label = f.label;
      if (Number(f.value) === 5) label = 'LIQUIDACIÓN DE OBRAS';
      if (Number(f.value) === 6) label = 'TRANSFERENCIA';
      if (Number(f.value) === 7) label = 'DONACIÓN';
      return { value: String(f.value), label };
    })
    .sort((a, b) => Number(a.value) - Number(b.value));

  // Orígenes fijos sugeridos
  const fuenteOrigenOpts = [
    { value: 'LIQ OBRAS', label: 'LIQ OBRAS (Liquidación de Obras)' },
    { value: 'DONACION', label: 'DONACIÓN' },
    { value: 'TRANSFERENCIA', label: 'TRANSFERENCIA EXTERNA' },
    { value: 'OTROS', label: 'OTROS ORIGENES' },
  ];

  const origenOpts = [
    { value: 'MUNICIPALIDAD', label: 'MUNICIPALIDAD' },
    { value: 'GOBIERNO REGIONAL', label: 'GOBIERNO REGIONAL' },
    { value: 'MINISTERIO', label: 'MINISTERIO' },
    { value: 'PROYECTO ESPECIAL', label: 'PROYECTO ESPECIAL' },
    { value: 'OTROS', label: 'OTROS ENTIDADES' },
  ];

  return (
    <form onSubmit={handleSubmit} className="w-full space-y-6">
      {createPortal(
        (success || error) && (
          <div className="fixed top-20 right-4 left-4 md:left-auto md:w-[32rem] z-50 space-y-3 pointer-events-auto">
            {success && (
              <div className="flex items-center justify-between space-x-3 bg-emerald-50 border border-emerald-200 text-emerald-800 p-4 rounded-2xl shadow-xl animate-slideInRight">
                <div className="flex items-center space-x-3">
                  <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0" />
                  <span className="text-sm font-semibold">
                    {isEditMode ? '¡Activo y expediente actualizados exitosamente en la base de datos!' : '¡Activo y expediente registrados exitosamente en la base de datos!'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSuccess(false)}
                  className="text-emerald-500 hover:text-emerald-700 transition-colors p-1"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {error && (
              <div className="flex items-start justify-between space-x-3 bg-rose-50 border border-rose-200 text-rose-800 p-4 rounded-2xl shadow-xl animate-slideInRight">
                <div className="flex items-start space-x-3">
                  <AlertCircle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
                  <div className="text-sm">
                    <span className="font-semibold">Error al guardar:</span>
                    <p className="mt-1 text-xs">{error}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setError(null)}
                  className="text-rose-500 hover:text-rose-700 transition-colors p-1"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        ),
        document.body
      )}

      {loadingListas && (
        <div className="text-center text-xs text-slate-400 py-2 animate-pulse">
          Cargando listas de referencia y combos desde la base de datos...
        </div>
      )}

      {/* SECCIÓN 1: Documentación (Activo Fijo) */}
      <div className="glass-panel rounded-xl p-5 sm:p-6 relative focus-within:z-20">
        <h3 className="text-base font-bold text-slate-800 mb-4 border-b border-slate-100 pb-2">
          1. Documentación (Activo Fijo)
        </h3>

        {/* Sub-pestañas para seleccionar modo de asociación de documento */}
        <div className="flex flex-wrap gap-2 border-b border-slate-100 pb-px mb-5">
          <button
            type="button"
            onClick={() => {
              setDocSelectionMode('EXISTING_COMPRA');
              setForm(prev => ({ ...prev, documento_tipo: 'COMPRA', n_doc_incorporacion: '', n_doc_obra: '' }));
            }}
            className={`flex items-center space-x-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-all ${
              docSelectionMode === 'EXISTING_COMPRA'
                ? 'bg-[#00B0F0]/10 text-[#00B0F0]'
                : 'text-slate-400 hover:text-slate-600 hover:bg-slate-50'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Activo Fijo</span>
          </button>
          
          <button
            type="button"
            onClick={() => {
              setDocSelectionMode('EXISTING_OBRA');
              setForm(prev => ({ ...prev, documento_tipo: 'OBRA', n_doc_compra: '', n_doc_incorporacion: '' }));
            }}
            className={`flex items-center space-x-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-all ${
              docSelectionMode === 'EXISTING_OBRA'
                ? 'bg-[#00B0F0]/10 text-[#00B0F0]'
                : 'text-slate-400 hover:text-slate-600 hover:bg-slate-50'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Obra en Curso</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setDocSelectionMode('EXISTING_INCORPORACION');
              setForm(prev => ({ ...prev, documento_tipo: 'INCORPORACION', n_doc_compra: '', n_doc_obra: '' }));
            }}
            className={`flex items-center space-x-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-all ${
              docSelectionMode === 'EXISTING_INCORPORACION'
                ? 'bg-[#00B0F0]/10 text-[#00B0F0]'
                : 'text-slate-400 hover:text-slate-600 hover:bg-slate-50'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Incorporación de Activo Fijo</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setDocSelectionMode('NEW_DOCUMENT');
              if (!isEditMode) {
                setForm(prev => ({ ...prev, n_doc_compra: '', n_doc_incorporacion: '', n_doc_obra: '' }));
              }
              setSelectedCompraDetail(null);
              setSelectedIncDetail(null);
              setSelectedObraDetail(null);
            }}
            className={`flex items-center space-x-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-all ${
              docSelectionMode === 'NEW_DOCUMENT'
                ? 'bg-[#00B0F0]/10 text-[#00B0F0]'
                : 'text-slate-400 hover:text-slate-600 hover:bg-slate-50'
            }`}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>+ Registrar Nuevo Documento</span>
          </button>
        </div>

        {/* 1. ASOCIAR COMPRA EXISTENTE */}
        {docSelectionMode === 'EXISTING_COMPRA' && (
          <div className="space-y-4">
            <SearchableSelect
              label="Seleccionar Órden de Compra Registrada"
              name="n_doc_compra"
              value={form.n_doc_compra}
              onChange={handleSelectExistingCompra}
              options={compras.map(c => ({ value: c.n_doc, label: `OC-${c.n_doc}` })).sort((a, b) => b.value.localeCompare(a.value))}
              required
              placeholder="Buscar orden de compra registrada..."
            />
            
            {selectedCompraDetail && (
              <div className="p-4 bg-slate-50/70 border border-slate-200/50 rounded-2xl space-y-2 text-xs animate-fadeIn">
                <h4 className="font-extrabold text-[#00B0F0] uppercase tracking-wider mb-2">Detalles del Documento Seleccionado</h4>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-2 text-slate-600">
                  <div>
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">N° Documento:</span> 
                    <span className="font-mono text-slate-800 font-bold text-sm">OC-{selectedCompraDetail.n_doc}</span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Fecha O/C:</span> 
                    <span className="text-slate-800 font-semibold">{formatDate(selectedCompraDetail.fecha_oc)}</span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Nota Pedido:</span> 
                    <span className="font-mono text-slate-800 font-semibold">{selectedCompraDetail.nota_pedido || '—'}</span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Certificación:</span> 
                    <span className="font-mono text-slate-800 font-semibold">{selectedCompraDetail.certificacion_presupuestal || '—'}</span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Localidad:</span> 
                    <span className="text-slate-800 font-semibold">{getLocalidadLabel(selectedCompraDetail.id_localidad)}</span>
                  </div>
                  <div className="md:col-span-2">
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Solicitante:</span> 
                    <span className="text-slate-800 font-semibold">{getPersonalName(selectedCompraDetail.requerido_por)}</span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Fuente Financ.:</span> 
                    <span className="text-slate-800 font-semibold">{getFuenteLabel(selectedCompraDetail.id_fuente)}</span>
                  </div>
                </div>
                {selectedCompraDetail.concepto && (
                  <div className="mt-2 border-t border-slate-200/50 pt-2 text-slate-600">
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Concepto:</span>
                    <p className="italic text-slate-500">{selectedCompraDetail.concepto}</p>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* 2. ASOCIAR OBRA EXISTENTE */}
        {docSelectionMode === 'EXISTING_OBRA' && (
          <div className="space-y-4">
            <SearchableSelect
              label="Seleccionar Órden de Compra de Obra Registrada"
              name="n_doc_obra"
              value={form.n_doc_obra}
              onChange={handleSelectExistingObra}
              options={obras.map(o => ({ value: o.n_doc, label: `OC-${o.n_doc}` })).sort((a, b) => b.value.localeCompare(a.value))}
              required
              placeholder="Buscar orden de compra de obra registrada..."
            />
            
            {selectedObraDetail && (
              <div className="p-4 bg-slate-50/70 border border-slate-200/50 rounded-2xl space-y-2 text-xs animate-fadeIn">
                <h4 className="font-extrabold text-[#00B0F0] uppercase tracking-wider mb-2">Detalles del Documento Seleccionado</h4>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-2 text-slate-600">
                  <div>
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">N° Documento:</span> 
                    <span className="font-mono text-slate-800 font-bold text-sm">OC-{selectedObraDetail.n_doc}</span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Fecha O/C:</span> 
                    <span className="text-slate-800 font-semibold">{formatDate(selectedObraDetail.fecha_doc)}</span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Nota Pedido:</span> 
                    <span className="font-mono text-slate-800 font-semibold">{selectedObraDetail.nota_pedido || '—'}</span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Certificación:</span> 
                    <span className="font-mono text-slate-800 font-semibold">{selectedObraDetail.certificacion_presupuestal || '—'}</span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Localidad:</span> 
                    <span className="text-slate-800 font-semibold">{getLocalidadLabel(selectedObraDetail.id_localidad)}</span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Solicitante:</span> 
                    <span className="text-slate-800 font-semibold">{getPersonalName(selectedObraDetail.requerido_por)}</span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Fuente Financ.:</span> 
                    <span className="text-slate-800 font-semibold">{getFuenteLabel(selectedObraDetail.id_fuente)}</span>
                  </div>
                </div>
                {selectedObraDetail.concepto && (
                  <div className="mt-2 border-t border-slate-200/50 pt-2 text-slate-600">
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Concepto:</span>
                    <p className="italic text-slate-500">{selectedObraDetail.concepto}</p>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* 3. ASOCIAR INCORPORACION EXISTENTE */}
        {docSelectionMode === 'EXISTING_INCORPORACION' && (
          <div className="space-y-4">
            <SearchableSelect
              label="Seleccionar Documento de Incorporación Registrado"
              name="n_doc_incorporacion"
              value={form.n_doc_incorporacion}
              onChange={handleSelectExistingInc}
              options={incorporaciones.map(i => ({ value: i.n_doc, label: `INC-${i.n_doc}` }))}
              required
              placeholder="Buscar resolución registrada..."
            />
            
            {selectedIncDetail && (
              <div className="p-4 bg-slate-50/70 border border-slate-200/50 rounded-2xl space-y-2 text-xs animate-fadeIn">
                <h4 className="font-extrabold text-[#00B0F0] uppercase tracking-wider mb-2">Detalles del Documento Seleccionado</h4>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-2 text-slate-600">
                  <div>
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">N° Documento:</span> 
                    <span className="font-mono text-slate-800 font-bold text-sm">INC-{selectedIncDetail.n_doc}</span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Fecha Pliego:</span> 
                    <span className="text-slate-800 font-semibold">{formatDate(selectedIncDetail.fecha_doc)}</span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Fecha Alta:</span> 
                    <span className="text-slate-800 font-semibold">{formatDate(selectedIncDetail.fecha_alta)}</span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Localidad:</span> 
                    <span className="text-slate-800 font-semibold">{getLocalidadLabel(selectedIncDetail.id_localidad)}</span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Fuente Procedencia:</span> 
                    <span className="text-slate-800 font-semibold">{getFuenteLabel(selectedIncDetail.id_fuente)}</span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Fuente Origen:</span> 
                    <span className="text-slate-800 font-semibold">{selectedIncDetail.fuente_origen || '—'}</span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Origen:</span> 
                    <span className="text-slate-800 font-semibold">{selectedIncDetail.origen || '—'}</span>
                  </div>
                </div>
                {selectedIncDetail.concepto && (
                  <div className="mt-2 border-t border-slate-200/50 pt-2 text-slate-600">
                    <span className="font-bold text-slate-400 block uppercase tracking-wide text-[9px] mb-0.5">Concepto:</span>
                    <p className="italic text-slate-500">{selectedIncDetail.concepto}</p>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* 4. CREAR NUEVO DOCUMENTO (INLINE) */}
        {docSelectionMode === 'NEW_DOCUMENT' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">Tipo de Adquisición</label>
                <select
                  name="documento_tipo"
                  value={form.documento_tipo}
                  onChange={handleChange}
                  className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all text-slate-700 font-semibold"
                >
                  <option value="COMPRA">Orden de Compra</option>
                  <option value="OBRA">Obra en Curso</option>
                  <option value="INCORPORACION">Incorporación de AF</option>
                </select>
              </div>

              {form.documento_tipo === 'COMPRA' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">
                    N° Documento (Orden Compra) <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    name="n_doc_compra"
                    required
                    maxLength={7}
                    pattern="[0-9]{7}"
                    value={form.n_doc_compra}
                    onChange={handleChange}
                    placeholder="Ej: 2510126"
                    className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all font-mono"
                  />
                </div>
              )}

              {form.documento_tipo === 'INCORPORACION' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">
                    N° Expediente de Incorporación <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    name="n_doc_incorporacion"
                    required
                    maxLength={30}
                    value={form.n_doc_incorporacion}
                    onChange={handleChange}
                    placeholder="Ej: INC-2026-001"
                    className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all font-mono"
                  />
                </div>
              )}

              {form.documento_tipo === 'OBRA' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">
                    N° Documento (Orden Compra) <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    name="n_doc_obra"
                    required
                    maxLength={7}
                    pattern="[0-9]{7}"
                    value={form.n_doc_obra}
                    onChange={handleChange}
                    placeholder="Ej: 2650038"
                    className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all font-mono"
                  />
                </div>
              )}
            </div>

            {/* CONTENEDOR DE CAMPOS ESPECÍFICOS DE COMPRA */}
            {form.documento_tipo === 'COMPRA' && (
              <div className="mt-5 p-4 bg-slate-50/50 border border-slate-150 rounded-2xl space-y-4 animate-slideDown">
                <h4 className="text-xs font-extrabold text-brand-600 uppercase tracking-wider">
                  Datos de la Orden de Compra
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-500 mb-1">Fecha O/C</label>
                    <input
                      type="date"
                      name="compra_fecha_oc"
                      value={form.compra_fecha_oc}
                      onChange={handleChange}
                      className="block w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all text-slate-700"
                    />
                  </div>

                  <SearchableSelect
                    label="Localidad"
                    name="compra_id_localidad"
                    value={form.compra_id_localidad}
                    onChange={handleChange}
                    options={localidadOpts}
                    required
                    placeholder="Seleccionar localidad..."
                  />

                  <SearchableSelect
                    label="Solicitante (Personal)"
                    name="compra_requerido_por"
                    value={form.compra_requerido_por}
                    onChange={handleChange}
                    options={personalOpts}
                    required
                    placeholder="Seleccionar personal..."
                  />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-500 mb-1">Nota de Pedido (7 dígitos)</label>
                    <input
                      type="text"
                      name="compra_nota_pedido"
                      maxLength={7}
                      pattern="[0-9]{7}"
                      value={form.compra_nota_pedido}
                      onChange={handleChange}
                      placeholder="Ej: 0012456"
                      className="block w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-500 mb-1">N° Certificación (Cert. Presupuestal)</label>
                    <input
                      type="text"
                      name="compra_certificacion_presupuestal"
                      maxLength={6}
                      value={form.compra_certificacion_presupuestal}
                      onChange={handleChange}
                      placeholder="Ej: 1502"
                      className="block w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all font-mono"
                    />
                  </div>

                  <SearchableSelect
                    label="Fuente Financ."
                    name="compra_id_fuente"
                    value={form.compra_id_fuente}
                    onChange={handleChange}
                    options={compraFuenteOpts}
                    placeholder="Seleccionar fuente..."
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">Concepto / Detalle de la Adquisición</label>
                  <textarea
                    name="compra_concepto"
                    rows="2"
                    value={form.compra_concepto}
                    onChange={handleChange}
                    placeholder="Especifica el concepto de la adquisición..."
                    className="block w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all text-slate-700"
                  />
                </div>
              </div>
            )}

            {/* CONTENEDOR DE CAMPOS ESPECÍFICOS DE INCORPORACIÓN */}
            {form.documento_tipo === 'INCORPORACION' && (
              <div className="mt-5 p-4 bg-slate-50/50 border border-slate-150 rounded-2xl space-y-4 animate-slideDown">
                <h4 className="text-xs font-extrabold text-brand-600 uppercase tracking-wider">
                  Datos de la Incorporación de Activos Fijos
                </h4>
                
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-500 mb-1">Fecha del Pliego / Documento</label>
                    <input
                      type="date"
                      name="inc_fecha_doc"
                      required
                      value={form.inc_fecha_doc}
                      onChange={handleChange}
                      className="block w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all text-slate-700"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-500 mb-1">Fecha de Alta (Uso del Activo)</label>
                    <input
                      type="date"
                      name="inc_fecha_alta"
                      required
                      value={form.inc_fecha_alta}
                      onChange={handleChange}
                      className="block w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all text-slate-700"
                    />
                  </div>

                  <SearchableSelect
                    label="Localidad"
                    name="inc_id_localidad"
                    value={form.inc_id_localidad}
                    onChange={handleChange}
                    options={localidadOpts}
                    required
                    placeholder="Seleccionar localidad..."
                  />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <SearchableSelect
                    label="Procedencia"
                    name="inc_id_fuente"
                    value={form.inc_id_fuente}
                    onChange={handleChange}
                    options={incProcedenciaOpts}
                    placeholder="Seleccionar procedencia..."
                  />

                  <div>
                    <label className="block text-xs font-semibold text-slate-500 mb-1">
                      Entidad de Origen <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      name="inc_origen"
                      required
                      value={form.inc_origen}
                      onChange={handleChange}
                      placeholder="Ej: Municipalidad de cualquier distrito, tercero..."
                      className="block w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all text-slate-700 font-semibold"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-500 mb-1">N° Nota de Pedido</label>
                    <input
                      type="text"
                      name="inc_nota_pedido"
                      maxLength={7}
                      value={form.inc_nota_pedido}
                      onChange={handleChange}
                      placeholder="Ej: 0012456"
                      className="block w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-500 mb-1">N° Certificación Presupuestal</label>
                    <input
                      type="text"
                      name="inc_certificacion_presupuestal"
                      maxLength={6}
                      value={form.inc_certificacion_presupuestal}
                      onChange={handleChange}
                      placeholder="Ej: 1502"
                      className="block w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all font-mono"
                    />
                  </div>
                </div>


                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">Concepto/Detalle de Incorporación</label>
                  <textarea
                    name="inc_concepto"
                    rows="2"
                    value={form.inc_concepto}
                    onChange={handleChange}
                    placeholder="Especifica el concepto de la incorporación..."
                    className="block w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all text-slate-700"
                  />
                </div>
              </div>
            )}

            {/* CONTENEDOR DE CAMPOS ESPECÍFICOS DE OBRA - REPLICA DE ORDEN DE COMPRA */}
            {form.documento_tipo === 'OBRA' && (
              <div className="mt-5 p-4 bg-slate-50/50 border border-slate-150 rounded-2xl space-y-4 animate-slideDown">
                <h4 className="text-xs font-extrabold text-brand-600 uppercase tracking-wider">
                  Datos de la Orden de Compra (Obra en Curso)
                </h4>
                
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-500 mb-1">Fecha O/C</label>
                    <input
                      type="date"
                      name="obra_fecha_doc"
                      value={form.obra_fecha_doc}
                      onChange={handleChange}
                      className="block w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all text-slate-700"
                    />
                  </div>

                  <SearchableSelect
                    label="Localidad"
                    name="obra_id_localidad"
                    value={form.obra_id_localidad}
                    onChange={handleChange}
                    options={localidadOpts}
                    required
                    placeholder="Seleccionar localidad..."
                  />

                  <SearchableSelect
                    label="Solicitante (Personal)"
                    name="obra_requerido_por"
                    value={form.obra_requerido_por}
                    onChange={handleChange}
                    options={personalOpts}
                    required
                    placeholder="Seleccionar personal..."
                  />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-500 mb-1">Nota de Pedido (7 dígitos)</label>
                    <input
                      type="text"
                      name="obra_nota_pedido"
                      maxLength={7}
                      pattern="[0-9]{7}"
                      value={form.obra_nota_pedido}
                      onChange={handleChange}
                      placeholder="Ej: 0012456"
                      className="block w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-500 mb-1">N° Certificación (Cert. Presupuestal)</label>
                    <input
                      type="text"
                      name="obra_certificacion_presupuestal"
                      maxLength={6}
                      value={form.obra_certificacion_presupuestal}
                      onChange={handleChange}
                      placeholder="Ej: 1502"
                      className="block w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all font-mono"
                    />
                  </div>

                  <SearchableSelect
                    label="Fuente Financ."
                    name="obra_id_fuente"
                    value={form.obra_id_fuente}
                    onChange={handleChange}
                    options={compraFuenteOpts}
                    placeholder="Seleccionar fuente..."
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">Concepto / Detalle de la Adquisición (Obra en Curso)</label>
                  <textarea
                    name="obra_concepto"
                    rows="2"
                    value={form.obra_concepto}
                    onChange={handleChange}
                    placeholder="Especifica el concepto o detalle de la obra en curso..."
                    className="block w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all text-slate-700"
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* SECCIÓN 2: Clasificación Contable y de Costos */}
      <div className="glass-panel rounded-xl p-5 sm:p-6 relative focus-within:z-20">
        <h3 className="text-base font-bold text-slate-800 mb-4 border-b border-slate-100 pb-2">
          2. Clasificación Contable y de Costos del Activo Fijo
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">
              Cuenta Contable <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              name="cuenta_contable"
              required
              maxLength={10}
              value={form.cuenta_contable}
              onChange={handleChange}
              list="cuentas-activo-form"
              placeholder="Ej: 3341151101 (10 dígitos)"
              className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all font-mono text-slate-800"
            />
            <datalist id="cuentas-activo-form">
              {cuentaContableOpts.map(o => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </datalist>
          </div>

          {docSelectionMode !== 'EXISTING_OBRA' && (
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1">
                Centro de Costo <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                name="centro_costo"
                required={docSelectionMode !== 'EXISTING_OBRA'}
                maxLength={8}
                value={form.centro_costo}
                onChange={handleChange}
                list="cc-activo-form"
                placeholder="Ej: 90133301 (8 dígitos)"
                className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all font-mono text-slate-800"
              />
              <datalist id="cc-activo-form">
                {centroCostoOpts.map(o => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </datalist>
            </div>
          )}
        </div>
      </div>

      {/* SECCIÓN 3: Características y Especificaciones Físicas del Activo */}
      <div className="glass-panel rounded-xl p-5 sm:p-6 relative focus-within:z-20">
        <h3 className="text-base font-bold text-slate-800 mb-4 border-b border-slate-100 pb-2">
          3. Características y Especificaciones Físicas del Activo
        </h3>
        
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-semibold text-slate-500">
                Cód. Patrimonial (9 dígitos) <span className="text-rose-500">*</span>
              </label>
              {isEditMode && (
                <label className="inline-flex items-center gap-1 text-[0.6875rem] font-bold text-[#00509d] hover:text-[#003f7a] cursor-pointer select-none bg-blue-50/80 px-2 py-0.5 rounded-lg border border-blue-200/60">
                  <input
                    type="checkbox"
                    checked={allowEditCodPatrimonial}
                    onChange={(e) => setAllowEditCodPatrimonial(e.target.checked)}
                    className="rounded border-slate-300 text-brand-500 focus:ring-brand-500 cursor-pointer h-3.5 w-3.5"
                  />
                  <span>Modificar Código</span>
                </label>
              )}
            </div>
            <input
              type="text"
              name="cod_patrimonial"
              required
              maxLength={9}
              pattern="[0-9]{9}"
              disabled={(isObra && !isEditMode) || (isEditMode && !allowEditCodPatrimonial)}
              value={form.cod_patrimonial}
              onChange={handleChange}
              placeholder={isObra && !isEditMode ? "Autogenerado 339... (9 dígitos)" : "Ej: 310040041"}
              className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all font-mono text-slate-800 disabled:opacity-60 disabled:cursor-not-allowed"
            />
            {isObra && (
              <span className="text-[10px] font-bold text-[#00B0F0] mt-1 block">
                ⚡ Autogenerado con prefijo 339 (9 dígitos)
              </span>
            )}
            {isEditMode && allowEditCodPatrimonial && (
              <span className="text-[10px] font-bold text-amber-600 mt-1 block">
                ⚠️ Edición de código patrimonial habilitada
              </span>
            )}
          </div>

          <SearchableSelect
            label="Categoría"
            name="selected_category"
            value={selectedCategory}
            onChange={handleCategoryChange}
            options={categoryOpts}
            required
            placeholder="Seleccionar categoría..."
          />

          <SearchableSelect
            label="Subcategoría"
            name="cod_categoria"
            value={form.cod_categoria}
            onChange={handleSubcategoryChange}
            options={subcategoriaOpts}
            required
            placeholder={selectedCategory ? "Seleccionar subcategoría..." : "Seleccione categoría primero..."}
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-4">
          <div className="md:col-span-3">
            <label className="block text-xs font-semibold text-slate-500 mb-1">
              Denominación del Activo <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              name="denominacion"
              required
              maxLength={300}
              value={form.denominacion}
              onChange={handleChange}
              placeholder="Descripción del bien (ej. LAPTOP HP PROBOOK 450 G9)"
              className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">Vida Útil (Años)</label>
            <input
              type="number"
              name="vida_util_anios"
              value={form.vida_util_anios}
              onChange={handleChange}
              placeholder="Años"
              className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">Marca</label>
            <input type="text" name="marca" value={form.marca} onChange={handleChange} placeholder="Ej: HP, Dell"
              className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">Modelo</label>
            <input type="text" name="modelo" value={form.modelo} onChange={handleChange} placeholder="Ej: ProBook 450"
              className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">N° Serie</label>
            <input type="text" name="numero_serie" value={form.numero_serie} onChange={handleChange} placeholder="N° de Serie de fábrica"
              className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">Color</label>
            <input type="text" name="color" value={form.color} onChange={handleChange} placeholder="Ej: Negro, Gris"
              className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all" />
          </div>
        </div>
        <div className="mt-4">
          <label className="block text-xs font-semibold text-slate-500 mb-1">Características / Accesorios</label>
          <textarea name="caracteristicas_accesorios" rows="3" value={form.caracteristicas_accesorios} onChange={handleChange}
            placeholder="Especificaciones técnicas adicionales o accesorios incluidos..."
            className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all" />
        </div>
        {selectedCategory && selectedCategory.toLowerCase().startsWith('vehiculo') && (
          <VehiculoDetalleForm
            codPatrimonial={isEditMode ? form.cod_patrimonial : null}
            onChange={setVehiculoDetalleData}
            initialData={initialVehiculoDetalle}
            selectedSubcategory={
              subcategorias.find(s => Number(s.value) === Number(form.cod_categoria))?.label || ''
            }
          />
        )}
      </div>

      {/* SECCIÓN 4: Sucursal y Asignación */}
      <div className="glass-panel rounded-xl p-5 sm:p-6 relative focus-within:z-20">
        <h3 className="text-base font-bold text-slate-800 mb-4 border-b border-slate-100 pb-2">
          4. Sucursal y Asignación de Responsable
        </h3>
        {isObra && (
          <div className="mb-4 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">
            <strong>Responsable institucional: OAD</strong> · Gerencia Operacional. La ubicación física y el custodio se registran por separado.
          </div>
        )}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <SearchableSelect
            label="Sucursal"
            name="id_sucursal"
            value={form.id_sucursal}
            onChange={handleChange}
            options={sucursalOpts}
            required
            placeholder="Seleccionar sucursal..."
          />
          <div className="flex flex-col">
            <SearchableSelect
              label="Unidad Orgánica"
              name="unidad"
              value={form.unidad}
              onChange={handleChange}
              options={unidadOpts}
              disabled={!form.id_sucursal}
              placeholder={form.id_sucursal ? "Seleccionar unidad orgánica..." : "— Selecciona sucursal primero —"}
              required
            />
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4">
          <div className="flex flex-col">
            <SearchableSelect
              label={form.unidad ? 'Puesto de ubicación' : 'Puesto de ubicación (selecciona unidad orgánica primero)'}
              name="puesto_id"
              value={form.puesto_id}
              onChange={handleChange}
              options={puestoOpts}
              disabled={!form.id_sucursal || !form.unidad}
              placeholder={form.unidad ? 'Seleccionar puesto...' : '— Selecciona unidad orgánica primero —'}
            />
          </div>
          <SearchableSelect
            label={isObra ? 'Custodio (opcional)' : 'Personal Responsable'}
            name="cod_personal"
            value={form.cod_personal}
            onChange={handleChange}
            options={personalOpts}
            placeholder="Seleccionar personal..."
          />
          <div>
            <label className="block text-[0.8125rem] font-semibold text-slate-600 mb-1">Fecha de Asignación</label>
            <input type="date" name="fecha_asignacion" value={form.fecha_asignacion} onChange={handleChange}
              className="block w-full px-3 py-2 text-sm bg-slate-50/80 border border-slate-200 rounded-lg shadow-sm focus:ring-4 focus:ring-brand-500/10 focus:border-brand-600 transition-all font-medium text-slate-800" />
          </div>
        </div>
      </div>

      {/* SECCIÓN 5: Datos Contables y Financieros */}
      <div className="glass-panel rounded-xl p-5 sm:p-6 relative focus-within:z-20">
        <h3 className="text-base font-bold text-slate-800 mb-4 border-b border-slate-100 pb-2">
          5. Datos Contables, Financieros y Estado del Bien
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">N° Factura</label>
            <input type="text" name="numero_factura" value={form.numero_factura} onChange={handleChange} placeholder="F001-00021"
              className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all font-mono" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">Fecha Factura / Alta</label>
            <input type="date" name="fecha_alta_factura" value={form.fecha_alta_factura} onChange={handleChange}
              className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">Fecha Reg. Contable</label>
            <input type="date" name="fecha_registro_contable" value={form.fecha_registro_contable} onChange={handleChange}
              className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">Informe Conformidad</label>
            <input type="text" name="informe_conformidad" value={form.informe_conformidad} onChange={handleChange} placeholder="INF-TI-2026-004"
              className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all" />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mt-4">
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">
              Valor en Libros <span className="text-rose-500">*</span>
            </label>
            <input type="text" name="valor_en_libros" required value={form.valor_en_libros} onChange={handleChange} placeholder="0.00"
              className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all font-semibold" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">IGV</label>
            <input type="text" name="igv" value={form.igv} onChange={handleChange} placeholder="Opcional"
              className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">N° Acta (Física)</label>
            <input
              type="text"
              name="n_acta"
              value={form.n_acta}
              onChange={handleChange}
              placeholder={isObra ? "Ej: 001" : "Ej: 004"}
              className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all font-semibold"
            />
            {isObra ? (
              <div className="mt-1 text-[11px] leading-tight flex flex-col gap-0.5">
                {ultimaActaObj ? (
                  <span className="text-slate-600 font-medium">
                    Último registro: <strong className="font-extrabold text-[#00509d] ml-0.5">{`Acta N° ${ultimaActaObj.n_acta} (${ultimaActaObj.anio || currentYear})`}</strong>
                  </span>
                ) : (
                  <span className="font-bold text-emerald-600">Inicia en: 1 (Obra en Curso)</span>
                )}
                {typedActaClean && (
                  <span className="text-[11px] font-semibold text-slate-700">
                    Acta N° {typedActaClean}: <strong className={typedActaCount > 0 ? "text-[#00509d] font-extrabold" : "text-slate-500 font-bold"}>{`${typedActaCount} ${typedActaCount === 1 ? 'registro' : 'registros'}`}</strong>
                  </span>
                )}
              </div>
            ) : (
              <div className="mt-1 text-[11px] leading-tight flex flex-col gap-0.5">
                {ultimaActaObj ? (
                  <span className="text-slate-600 font-medium">
                    Último registro: <strong className="font-extrabold text-[#00509d] ml-0.5">{`Acta N° ${ultimaActaObj.n_acta} (${ultimaActaObj.anio || currentYear})`}</strong>
                  </span>
                ) : (
                  <span className="text-slate-400">Sin actas registradas</span>
                )}
                {typedActaClean && (
                  <span className="text-[11px] font-semibold text-slate-700">
                    Acta N° {typedActaClean}: <strong className={typedActaCount > 0 ? "text-[#00509d] font-extrabold" : "text-slate-500 font-bold"}>{`${typedActaCount} ${typedActaCount === 1 ? 'registro' : 'registros'}`}</strong>
                  </span>
                )}
              </div>
            )}
          </div>
          <SearchableSelect
            label="Estado del Bien"
            name="estado_activo"
            value={form.estado_activo}
            onChange={handleChange}
            options={[
              { value: 'BUENO', label: 'BUENO' },
              { value: 'REGULAR', label: 'REGULAR' },
              { value: 'MALO', label: 'MALO' },
              { value: 'PARA BAJA', label: 'PARA BAJA' },
              { value: 'BAJA', label: 'BAJA' },
              { value: 'FALTANTE', label: 'FALTANTE' }
            ]}
            required
            placeholder="Seleccionar estado..."
          />
        </div>
      </div>

      {/* SECCIÓN 6: Documento de Adquisición y Fotografías */}
      <div className="glass-panel rounded-xl p-5 sm:p-6 relative focus-within:z-20">
        <h3 className="text-base font-bold text-slate-800 mb-4 border-b border-slate-100 pb-2">
          6. Documento de Adquisición (PDF) y Fotografías del Activo (Max 4)
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* PDF Upload con Drag & Drop */}
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">
              Expediente de Compra / Adquisición (PDF)
            </label>
            <div
              onDragOver={(e) => { e.preventDefault(); setIsDraggingPdf(true); }}
              onDragEnter={(e) => { e.preventDefault(); setIsDraggingPdf(true); }}
              onDragLeave={(e) => { e.preventDefault(); setIsDraggingPdf(false); }}
              onDrop={handlePdfDrop}
              className={`mt-1 flex justify-center px-6 pt-5 pb-6 border-2 border-dashed rounded-xl transition-all duration-200 cursor-pointer ${
                isDraggingPdf
                  ? 'border-brand-500 bg-brand-50/80 ring-2 ring-brand-400 scale-[1.01]'
                  : 'border-slate-300 hover:border-brand-500 bg-slate-50/50 hover:bg-white'
              }`}
            >
              <div className="space-y-1.5 text-center pointer-events-auto">
                {isDraggingPdf ? (
                  <div className="py-2 text-brand-600 animate-pulse">
                    <span className="text-2xl block mb-1">📥</span>
                    <span className="text-xs font-bold">¡Suelta el archivo PDF aquí!</span>
                  </div>
                ) : (
                  <>
                    <div className="flex text-sm text-slate-600 justify-center">
                      <label className="relative cursor-pointer bg-transparent font-semibold text-brand-600 hover:text-brand-500 focus-within:outline-none">
                        <span className="flex items-center gap-1.5 justify-center">
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
                          </svg>
                          <span>Subir o arrastrar archivo PDF</span>
                        </span>
                        <input
                          type="file"
                          accept=".pdf,application/pdf"
                          className="sr-only"
                          onChange={handlePdfChange}
                        />
                      </label>
                    </div>
                    <p className="text-xs text-slate-400">PDF hasta 5MB (Arrastra y suelta aquí)</p>
                    {selectedPdf && (
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-emerald-50 border border-emerald-200 rounded-lg text-emerald-700 text-xs font-semibold max-w-[240px] truncate" title={selectedPdf.name}>
                        <span>📎</span>
                        <span className="truncate">{selectedPdf.name}</span>
                      </div>
                    )}
                    {!selectedPdf && form.pdf_expediente_path && (
                      <p className="text-xs text-slate-500 truncate max-w-[220px]">
                        Actualmente registrado: <a href={getUploadUrl(form.pdf_expediente_path)} target="_blank" rel="noreferrer" className="text-brand-600 hover:underline font-bold">Ver PDF</a>
                      </p>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Images Upload con Drag & Drop (4 Imágenes) */}
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-2">
              Fotografías del Activo (Máximo 4 imágenes, compresión automática)
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {[1, 2, 3, 4].map((num) => {
                const imgKey = `imagen_${num}_path`;
                const localFile = selectedImages[num - 1];
                const registeredUrl = form[imgKey];
                const isOver = dragOverIndex === num - 1;

                return (
                  <div
                    key={num}
                    onDragOver={(e) => { e.preventDefault(); setDragOverIndex(num - 1); }}
                    onDragEnter={(e) => { e.preventDefault(); setDragOverIndex(num - 1); }}
                    onDragLeave={(e) => { e.preventDefault(); if (dragOverIndex === num - 1) setDragOverIndex(null); }}
                    onDrop={(e) => handleImageDrop(e, num - 1)}
                    className={`relative group border rounded-xl overflow-hidden aspect-square flex flex-col items-center justify-center cursor-pointer transition-all ${
                      isOver
                        ? 'border-brand-500 bg-brand-100 ring-2 ring-brand-400 scale-105 shadow-md z-10'
                        : 'border-slate-200 bg-slate-50 hover:border-brand-500 hover:bg-slate-100/70'
                    }`}
                  >
                    {isOver && (
                      <div className="absolute inset-0 bg-brand-600/85 backdrop-blur-2xs flex flex-col items-center justify-center text-white z-20 pointer-events-none p-1 text-center">
                        <span className="text-lg animate-bounce">📥</span>
                        <span className="text-[10px] font-bold mt-0.5">¡Soltar aquí!</span>
                      </div>
                    )}

                    {localFile || registeredUrl ? (
                      <>
                        <img
                          src={localFile ? URL.createObjectURL(localFile) : getUploadUrl(registeredUrl)}
                          alt={`Imagen ${num}`}
                          className="w-full h-full object-cover"
                        />
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRemoveImage(num - 1);
                          }}
                          className="absolute top-1 right-1 p-1 bg-rose-500 text-white rounded-full hover:bg-rose-600 shadow-sm transition-colors z-10"
                          title="Eliminar imagen"
                        >
                          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      </>
                    ) : (
                      <label className="w-full h-full flex flex-col items-center justify-center cursor-pointer text-slate-400 hover:text-brand-500 p-2 text-center">
                        <svg className="w-5 h-5 mb-1 text-slate-400 group-hover:text-brand-500 transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                        </svg>
                        <span className="text-[10px] font-semibold">Foto {num}</span>
                        <span className="text-[8px] text-slate-400 mt-0.5">Arrastra o sube</span>
                        <input
                          type="file"
                          accept="image/*"
                          className="sr-only"
                          onChange={(e) => handleImageChange(e, num - 1)}
                        />
                      </label>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* SECCIÓN 7: Información Regulatoria (SUNASS / Anexo 7 - NIC 16) - Solo para Activos Fijos */}
      {!isObra && (
        <div className="glass-panel rounded-xl p-5 sm:p-6 relative focus-within:z-20 border-l-4 border-l-[#00B0F0]">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between border-b border-slate-100 pb-2 mb-4 gap-2">
            <div>
              <h3 className="text-base font-bold text-slate-800 flex items-center gap-2">
                <span>7. Información Regulatoria y Revaluación (SUNASS / Anexo 7)</span>
                <span className="text-[10px] bg-blue-50 text-blue-700 font-extrabold px-2 py-0.5 rounded-full border border-blue-200 uppercase tracking-wider">
                  Exclusivo Activos Fijos
                </span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Clasificación requerida para el Reporte Regulatorio de Activos Fijos y adaptación bajo NIC 16.
              </p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-extrabold border ${
                Number(form.estado_regulatorio) === 2 || form.estado_activo === 'BAJA' || form.estado_activo === 'PARA BAJA'
                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                  : 'bg-emerald-50 text-emerald-700 border-emerald-200'
              }`}>
                {Number(form.estado_regulatorio) === 2 || form.estado_activo === 'BAJA' || form.estado_activo === 'PARA BAJA'
                  ? '🔴 Estado: 2 - Inoperativo'
                  : '🟢 Estado: 1 - Operativo'}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Estado Regulatorio */}
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Estado Regulatorio (1=Operativo / 2=Inoperativo)
              </label>
              <select
                name="estado_regulatorio"
                value={form.estado_regulatorio}
                onChange={handleChange}
                disabled={form.estado_activo === 'BAJA' || form.estado_activo === 'PARA BAJA'}
                className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all font-semibold disabled:bg-slate-100 disabled:text-slate-500"
              >
                {ESTADO_REGULATORIO_OPTS.map(opt => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
              {(form.estado_activo === 'BAJA' || form.estado_activo === 'PARA BAJA') && (
                <p className="text-[11px] text-rose-600 font-medium mt-1">
                  🔒 Forzado a Inoperativo porque el estado del bien es {form.estado_activo}.
                </p>
              )}
            </div>

            {/* Código de Origen */}
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Código de Origen del Activo <span className="text-rose-500">*</span>
              </label>
              <select
                name="codigo_origen"
                value={form.codigo_origen}
                onChange={handleChange}
                className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all font-medium"
              >
                {ORIGEN_REGULATORIO_OPTS.map(opt => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </div>

            {/* Servicio */}
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Código de Servicio <span className="text-rose-500">*</span>
              </label>
              <select
                name="codigo_servicio"
                value={form.codigo_servicio}
                onChange={handleChange}
                className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all font-medium"
              >
                {SERVICIO_REGULATORIO_OPTS.map(opt => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
            {/* Clase Regulatoria */}
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Clase Regulatoria de Activo (Hoja DATA / SUNASS) <span className="text-rose-500">*</span>
              </label>
              <select
                name="clase_regulatoria"
                value={form.clase_regulatoria}
                onChange={handleChange}
                className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all font-medium"
              >
                {CLASE_REGULATORIA_OPTS.map(opt => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </div>

            {/* Revaluación NIC 16 */}
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1 flex items-center justify-between">
                <span>Revaluación de Activo (S/.) — <span className="text-brand-600 font-bold">NIC 16</span></span>
                <span className="text-[11px] text-slate-400 font-normal">Opcional (default 0.00)</span>
              </label>
              <input
                type="text"
                name="revaluacion"
                value={form.revaluacion}
                onChange={handleChange}
                placeholder="0.00"
                className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all font-mono font-semibold text-slate-800"
              />
            </div>
          </div>

          {/* Tarjeta de Cálculo y Resumen Contable NIC 16 */}
          <div className="mt-4 bg-gradient-to-r from-blue-50/70 via-indigo-50/40 to-slate-50 border border-blue-100 rounded-xl p-3.5">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs">
              <div className="space-y-1">
                <span className="font-bold text-slate-700 flex items-center gap-1.5">
                  <span>📐 Adaptación Contable según NIC 16 (Propiedades, Planta y Equipo)</span>
                </span>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  El valor de adquisición original se mantiene inalterado como <strong>Costo Histórico</strong> (<code className="bg-white/80 px-1 rounded border border-slate-200 text-slate-700">actexis</code>). La revaluación se adiciona como <code className="bg-white/80 px-1 rounded border border-slate-200 text-slate-700">revact</code>, determinando el nuevo valor bruto contable sin desnaturalizar el registro histórico.
                </p>
              </div>
              <div className="flex items-center gap-3 shrink-0 bg-white px-3 py-2 rounded-lg border border-blue-200/80 shadow-xs">
                <div className="text-right">
                  <div className="text-[10px] text-slate-400 uppercase font-semibold">Valor Bruto Total</div>
                  <div className="text-sm font-extrabold text-brand-700 font-mono">
                    S/. {(cleanMoney(form.valor_en_libros) + cleanMoney(form.revaluacion)).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Entidades Regulatorias Opcionales */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1">Entidad (4) (Opcional)</label>
              <input
                type="text"
                name="entidad_4"
                value={form.entidad_4}
                onChange={handleChange}
                placeholder="Opcional según requerimiento SUNASS"
                className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1">Entidad (5) (Opcional)</label>
              <input
                type="text"
                name="entidad_5"
                value={form.entidad_5}
                onChange={handleChange}
                placeholder="Opcional según requerimiento SUNASS"
                className="block w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 transition-all text-xs"
              />
            </div>
          </div>
        </div>
      )}

      {/* Botones de Guardar / Cancelar */}
      <div className="flex justify-end items-center space-x-2 pt-3">
        {isEditMode && (
          <button
            type="button"
            onClick={onCancelEdit}
            className="px-4 py-2 rounded-lg font-semibold text-xs border border-slate-200 text-slate-500 hover:bg-slate-50 transition-all active:scale-[0.98]"
          >
            Cancelar Edición
          </button>
        )}
        <button
          type="submit"
          disabled={submitting}
          className={`inline-flex items-center space-x-2 px-4 py-2 rounded-lg font-semibold text-xs transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-brand-500/50 ${
            submitting
              ? 'bg-slate-200 text-slate-400 cursor-not-allowed'
              : 'bg-gradient-to-r from-brand-600 to-[#00B0F0] hover:from-brand-700 hover:to-[#00A0E0] text-white active:scale-[0.98] shadow-sm shadow-brand-600/20'
          }`}
        >
          <Save className="w-3.5 h-3.5" />
          <span>{submitting ? 'Guardando...' : isEditMode ? 'Guardar Cambios' : 'Registrar Activo Fijo'}</span>
        </button>
      </div>

      {/* Modal de Confirmación tras Guardar Activo */}
      <Modal
        open={Boolean(saveSuccessData)}
        onClose={handleFinishAndExit}
        maxWidth="520px"
      >
        <div className="text-center py-2 px-1">
          <div className="w-16 h-16 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto mb-4 shadow-inner">
            <CheckCircle2 className="w-9 h-9 stroke-[2.2]" />
          </div>
          
          <h3 className="text-xl font-black text-slate-800 mb-2">
            ¡Activo Registrado Exitosamente!
          </h3>
          
          <p className="text-sm text-slate-600 mb-5 leading-relaxed">
            El bien <strong className="text-slate-800">{saveSuccessData?.denominacion}</strong> con código patrimonial <span className="font-mono font-bold text-brand-600 bg-brand-50 px-2 py-0.5 rounded border border-brand-200">{saveSuccessData?.cod_patrimonial}</span> ha sido guardado correctamente en el sistema.
          </p>

          <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-4 text-left mb-6 space-y-1 text-xs">
            <div className="flex justify-between text-slate-600">
              <span className="font-semibold text-slate-500">Documento Asociado:</span>
              <span className="font-mono font-medium text-slate-800">{saveSuccessData?.n_doc || '—'}</span>
            </div>
            <div className="flex justify-between text-slate-600">
              <span className="font-semibold text-slate-500">Tipo de Ingreso:</span>
              <span className="font-semibold text-slate-700">
                {saveSuccessData?.documento_tipo === 'COMPRA' ? 'Orden de Compra' : (saveSuccessData?.documento_tipo === 'INCORPORACION' ? 'Resolución de Incorporación' : 'Obra en Curso')}
              </span>
            </div>
          </div>

          <div className="text-center mb-6">
            <p className="text-base font-bold text-slate-800 mb-1">
              ¿Desea agregar otro activo a este documento?
            </p>
            <p className="text-xs text-slate-500">
              Si este fue el último activo, seleccione <strong>Finalizar</strong> para guardar y retornar a la lista de documentos.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={handleContinueAdding}
              className="flex items-center justify-center space-x-2 px-4 py-3 bg-[#00B0F0] hover:bg-[#009bd4] text-white font-bold rounded-xl shadow-md hover:shadow-lg transition-all text-sm active:scale-[0.98] cursor-pointer border-none"
            >
              <span>➕ Sí, Agregar Otro</span>
            </button>
            <button
              type="button"
              onClick={handleFinishAndExit}
              className="flex items-center justify-center space-x-2 px-4 py-3 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl shadow-md hover:shadow-lg transition-all text-sm active:scale-[0.98] cursor-pointer border-none"
            >
              <span>✅ Finalizar Registro</span>
            </button>
          </div>
        </div>
      </Modal>
    </form>
  );
}
