import React, { useState, useEffect, useMemo } from 'react';
import {
  CheckCircle2, AlertCircle, ArrowRight, Loader2, Check,
  DownloadCloud, RotateCcw, RefreshCw, ShieldAlert, History, Trash2
} from 'lucide-react';
import Modal from './Modal';
import {
  importarCambiosCampo,
  fetchPendientesGithubCampo,
  descargarPendienteGithubCampo,
  rechazarCambiosCampo,
  fetchRechazosCampo,
  fetchLotesCampo,
  vaciarHistorialCampo,
  revertirLoteCampo,
  sincronizarPublico,
} from '../utils/api';

function fechaCampo(value) {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime())
    ? date.toLocaleString('es-PE', { timeZone: 'America/Lima' }) : 'Sin fecha registrada';
}

function canConfirmRow(item) {
  return ['CON_CAMBIOS', 'NUEVO', 'ELIMINACION'].includes(item.status) || item.confirmable;
}

export default function ImportarCambiosCampoModal({ open, onClose, onSuccess }) {
  const [activeTab, setActiveTab] = useState('GITHUB');
  const [pendientes, setPendientes] = useState([]);
  const [pendientesMsg, setPendientesMsg] = useState('');
  const [loadingPendientes, setLoadingPendientes] = useState(false);

  const [lotes, setLotes] = useState([]);
  const [loadingLotes, setLoadingLotes] = useState(false);
  const [vaciandoHistorial, setVaciandoHistorial] = useState(false);
  const [revertingId, setRevertingId] = useState(null);
  const [rechazos, setRechazos] = useState([]);
  const [rechazo, setRechazo] = useState(null);
  const [rechazando, setRechazando] = useState(false);
  const [notice, setNotice] = useState('');

  const [rawPackage, setRawPackage] = useState(null);
  const [fileName, setFileName] = useState('');
  const [previewData, setPreviewData] = useState(null);
  const [checkedKeys, setCheckedKeys] = useState(new Set());
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState(null);
  const [applyResult, setApplyResult] = useState(null);
  const [publishing, setPublishing] = useState(false);

  // Barreras y preguntas obligatorias antes de ejecutar
  const [motivoInput, setMotivoInput] = useState('');
  const [errorPolicy, setErrorPolicy] = useState('OMITIR_ERRORES'); // OMITIR_ERRORES | ABORTAR
  const [forzarReaplicacion, setForzarReaplicacion] = useState(false);
  const [confirmCheck, setConfirmCheck] = useState(false);

  const resetPreview = () => {
    setRawPackage(null);
    setFileName('');
    setPreviewData(null);
    setCheckedKeys(new Set());
    setError(null);
    setApplyResult(null);
    setMotivoInput('');
    setErrorPolicy('OMITIR_ERRORES');
    setForzarReaplicacion(false);
    setConfirmCheck(false);
    setRechazo(null);
    setNotice('');
  };

  const handleClose = () => {
    if (applying || rechazando || revertingId || vaciandoHistorial) return;
    resetPreview();
    onClose();
  };

  const loadPendientes = async () => {
    setLoadingPendientes(true);
    setError(null);
    try {
      const res = await fetchPendientesGithubCampo();
      setPendientes(res.items || []);
      setPendientesMsg(res.message || '');
    } catch (err) {
      setPendientesMsg(err.message || 'No se pudo consultar GitHub.');
    } finally {
      setLoadingPendientes(false);
    }
  };

  const loadLotes = async () => {
    setLoadingLotes(true);
    try {
      const [data, rejected] = await Promise.all([fetchLotesCampo(), fetchRechazosCampo()]);
      setLotes(data || []);
      setRechazos(rejected || []);
    } catch (err) {
      setError(err.message || 'Error al cargar historial de lotes.');
    } finally {
      setLoadingLotes(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    loadPendientes();
    loadLotes();
  }, [open]);

  const runPreview = async ({ data: parsed, nombre: nombreArchivo, path: githubPendingPath, sha, huellas }) => {
    const cambios = Array.isArray(parsed) ? parsed : parsed?.cambios;
    if (!Array.isArray(cambios) || cambios.length === 0) {
      await loadPendientes();
      return;
    }
    const sucPkg = parsed?.sucursal_origen_paquete || null;
    setRawPackage({
      sucursal_origen_paquete: sucPkg,
      archivo_origen: nombreArchivo,
      github_pending_path: githubPendingPath,
      nota_envio: parsed?.nota_envio || null,
      fecha_envio: parsed?.generado_en || null,
      sha,
      huellas,
      cambios,
    });
    setFileName(nombreArchivo);
    setMotivoInput(
      parsed?.nota_envio
        ? `${parsed.nota_envio} (${sucPkg || nombreArchivo})`
        : `Verificación de campo ${sucPkg || nombreArchivo}`
    );
    setForzarReaplicacion(false);
    setConfirmCheck(false);
    setErrorPolicy('OMITIR_ERRORES');

    setLoading(true);
    const res = await importarCambiosCampo({
      preview: true,
      sucursal_origen_paquete: sucPkg,
      archivo_origen: nombreArchivo,
      github_pending_path: githubPendingPath,
      cambios,
    });
    setPreviewData(res);
    const validSet = new Set();
    (res.items || []).forEach((it) => {
      if (canConfirmRow(it)) validSet.add(it.index);
    });
    setCheckedKeys(validSet);
  };

  const handleSelectGithubPending = async (item) => {
    resetPreview();
    setLoading(true);
    try {
      const dl = await descargarPendienteGithubCampo(item.path);
      await runPreview(dl);
    } catch (err) {
      setError(err.message || 'No se pudo descargar el paquete desde GitHub.');
    } finally {
      setLoading(false);
    }
  };

  const validItems = useMemo(
    () => (previewData?.items || []).filter(canConfirmRow),
    [previewData]
  );

  const hasPackageErrors = Boolean(
    previewData && ((previewData.con_errores || 0) + (previewData.no_encontrados || 0)) > 0
  );

  const canExecuteApply = Boolean(
    rawPackage &&
    checkedKeys.size > 0 &&
    !applying &&
    !rechazo &&
    confirmCheck &&
    (!previewData?.ya_aplicado || forzarReaplicacion) &&
    (!hasPackageErrors || errorPolicy === 'OMITIR_ERRORES')
  );

  const handleToggleItem = (idx) => {
    setCheckedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const handleConfirmApply = async () => {
    if (!canExecuteApply) return;
    const selectedCambios = rawPackage.cambios.filter((_, idx) => checkedKeys.has(idx));
    if (selectedCambios.length === 0) return;

    setApplying(true);
    setError(null);
    try {
      const res = await importarCambiosCampo({
        preview: false,
        sucursal_origen_paquete: rawPackage.sucursal_origen_paquete,
        archivo_origen: rawPackage.archivo_origen,
        github_pending_path: rawPackage.github_pending_path,
        forzar_reaplicacion: forzarReaplicacion,
        motivo: motivoInput.trim() || `Importación campo (${rawPackage.sucursal_origen_paquete || fileName})`,
        cambios: selectedCambios,
      });
      setApplyResult(res);
      await Promise.all([loadPendientes(), loadLotes()]);
      if (onSuccess) await onSuccess();
    } catch (err) {
      setError(err.message || 'Error al aplicar cambios en la base de datos.');
    } finally {
      setApplying(false);
    }
  };

  const handleReject = async () => {
    if (rechazando || !rechazo?.motivo.trim()) return;
    setRechazando(true);
    setError(null);
    try {
      const result = await rechazarCambiosCampo({
        path: rawPackage.github_pending_path, sha: rawPackage.sha,
        huellas: rechazo.huellas, motivo: rechazo.motivo.trim(),
      });
      resetPreview();
      await Promise.all([loadPendientes(), loadLotes()]);
      setNotice(result.rechazados ? `${result.rechazados} registro(s) rechazado(s).` : 'La selección ya estaba rechazada.');
    } catch (err) {
      setError(err.message || 'No se pudo registrar el rechazo.');
    } finally {
      setRechazando(false);
    }
  };

  const retryPublication = async () => {
    setPublishing(true);
    setError(null);
    try {
      const response = await sincronizarPublico();
      setApplyResult((result) => ({ ...result, publicacion: response.git_sync }));
    } catch (err) {
      setError(err.message || 'No se pudo publicar la confirmación.');
    } finally {
      setPublishing(false);
    }
  };

  const handleRevertLote = async (lote) => {
    if (!window.confirm(
      `¿Está seguro de REVERTIR el lote '${lote.codigo_lote}' (${lote.total_filas} registro(s))?\n\n` +
      `Esta acción restaurará todos los activos y registros de regularización modificados en ese lote a sus valores anteriores exactos.`
    )) return;

    setRevertingId(lote.id_lote);
    setError(null);
    try {
      const res = await revertirLoteCampo(lote.id_lote);
      await loadLotes();
      if (onSuccess) await onSuccess();
      alert(res.message);
    } catch (err) {
      setError(err.message || 'Error al revertir lote.');
    } finally {
      setRevertingId(null);
    }
  };

  const handleVaciarHistorial = async () => {
    if (vaciandoHistorial || revertingId) return;
    if (!window.confirm('¿Eliminar del historial todos los lotes y rechazos? Los lotes retirados dejarán de aparecer para reversión en esta pantalla.')) return;
    setVaciandoHistorial(true);
    setError(null);
    setNotice('');
    try {
      const result = await vaciarHistorialCampo();
      await loadLotes();
      setNotice(`Historial limpiado. Se retiraron ${result.lotes} lote(s) y ${result.rechazos} rechazo(s).`);
    } catch (err) {
      setError(err.message || 'No se pudo eliminar el historial.');
    } finally {
      setVaciandoHistorial(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title="Sincronización de Inventario de Campo"
      maxWidth="1020px"
    >
      <div className="p-5 space-y-4 overflow-y-auto">
        {/* Pestañas superiores */}
        {!applyResult && (
          <div className="flex flex-wrap items-center gap-1.5 bg-slate-100 p-1 rounded-xl">
            <button
              type="button"
              onClick={() => { setActiveTab('GITHUB'); resetPreview(); }}
              className={`px-3 py-1.5 rounded-lg text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer transition-all ${
                activeTab === 'GITHUB' ? 'bg-white text-[#00509d] shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <DownloadCloud className="w-3.5 h-3.5" />
              <span>Envíos pendientes ({pendientes.length})</span>
            </button>
            <button
              type="button"
              onClick={() => { setActiveTab('HISTORIAL'); resetPreview(); loadLotes(); }}
              className={`px-3 py-1.5 rounded-lg text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer transition-all ${
                activeTab === 'HISTORIAL' ? 'bg-white text-[#00509d] shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              <span>Historial y Reversión ({lotes.length + rechazos.length})</span>
            </button>
          </div>
        )}

        {/* TAB 1: BANDEJA GITHUB PENDIENTES */}
        {activeTab === 'GITHUB' && !previewData && !applyResult && !loading && (
          <div className="border border-sky-200 bg-sky-50/40 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-extrabold text-[#00509d]">
                  Envíos de las sucursales
                </h4>
                <p className="text-[11px] text-slate-500">
                  Los cambios enviados desde sucursales aparecen aquí para revisión comparativa antes de aplicarse.
                </p>
              </div>
              <button
                type="button"
                onClick={loadPendientes}
                disabled={loadingPendientes}
                className="px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingPendientes ? 'animate-spin' : ''}`} />
                <span>Actualizar</span>
              </button>
            </div>

            {loadingPendientes ? (
              <div className="py-6 text-center text-xs text-slate-500 font-semibold">Consultando GitHub...</div>
            ) : pendientes.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-500 bg-white rounded-xl border border-slate-200">
                {pendientesMsg || 'No hay envíos por revisar.'}
              </div>
            ) : (
              <div className="space-y-2">
                {pendientesMsg && <p role="status" className="text-xs text-amber-800">{pendientesMsg}</p>}
                {pendientes.map((p) => (
                  <div
                    key={p.path}
                    className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 shadow-2xs"
                  >
                    <div>
                      <div className="text-xs font-extrabold text-slate-800">{p.sucursal || (p.error ? p.nombre : 'Todas las sucursales')}</div>
                      <div className="text-[10.5px] text-slate-500">
                        {p.error || `${p.registros} registro(s) por revisar · Enviado ${fechaCampo(p.fecha_envio)}`}
                      </div>
                      {p.nota && <div className="text-[11px] text-slate-600 mt-1">{p.nota}</div>}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleSelectGithubPending(p)}
                      disabled={Boolean(p.error)}
                      className="px-3 py-1.5 rounded-lg bg-[#0077b6] hover:bg-[#00509d] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <DownloadCloud className="w-3.5 h-3.5" />
                      <span>Revisar y Comparar</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB 3: HISTORIAL Y REVERSIÓN DE LOTES */}
        {activeTab === 'HISTORIAL' && !applyResult && (
          <>
          <div className="flex justify-end">
            <button type="button" onClick={handleVaciarHistorial}
              disabled={loadingLotes || vaciandoHistorial || Boolean(revertingId) || lotes.length + rechazos.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50">
              {vaciandoHistorial ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              Eliminar historial
            </button>
          </div>
          <div className="border border-slate-200 rounded-xl overflow-hidden max-h-[54vh] overflow-y-auto">
            {loadingLotes ? (
              <div className="p-8 text-center text-xs text-slate-500">Cargando historial de lotes...</div>
            ) : lotes.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">No hay lotes en el historial.</div>
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-[#0f2942] text-white sticky top-0 text-[10px] uppercase">
                  <tr>
                    <th className="p-2.5">Código de Lote</th>
                    <th className="p-2.5">Fecha / Usuario</th>
                    <th className="p-2.5">Motivo / Origen</th>
                    <th className="p-2.5 text-center">Cambios</th>
                    <th className="p-2.5 text-center">Estado</th>
                    <th className="p-2.5 text-center">Acción Reversible</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lotes.map((l) => (
                    <tr key={l.id_lote} className={l.estado_lote === 'REVERTIDO' ? 'bg-slate-50 text-slate-400' : 'bg-white'}>
                      <td className="p-2.5 font-mono font-bold text-[#00509d]">{l.codigo_lote}</td>
                      <td className="p-2.5 text-[11px]">
                        <div>{l.fecha_carga ? new Date(l.fecha_carga).toLocaleString('es-PE') : '—'}</div>
                        <div className="text-slate-500">{l.usuario}</div>
                      </td>
                      <td className="p-2.5 text-[11px]">
                        <div className="font-semibold text-slate-800">{l.observaciones || l.descripcion}</div>
                        <div className="text-slate-400 font-mono text-[10px]">{l.archivo_origen}</div>
                      </td>
                      <td className="p-2.5 text-center font-mono font-bold">{l.total_filas}</td>
                      <td className="p-2.5 text-center">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${
                          l.estado_lote === 'ACTIVO'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-slate-100 text-slate-500 border-slate-300'
                        }`}>
                          {l.estado_lote}
                        </span>
                      </td>
                      <td className="p-2.5 text-center">
                        {l.estado_lote === 'ACTIVO' ? (
                          <button
                            type="button"
                            disabled={vaciandoHistorial || Boolean(revertingId)}
                            onClick={() => handleRevertLote(l)}
                            className="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 border border-rose-300 text-rose-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            {revertingId === l.id_lote ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCcw className="w-3 h-3" />}
                            <span>Revertir</span>
                          </button>
                        ) : (
                          <span className="text-[10px]">
                            Revertido {l.revertido_at ? new Date(l.revertido_at).toLocaleDateString('es-PE') : ''}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          {rechazos.length > 0 && (
            <section className="space-y-2 max-h-[25vh] overflow-auto" aria-label="Cambios rechazados">
              <h4 className="text-xs font-extrabold text-slate-800">Cambios rechazados</h4>
              {rechazos.map((item) => (
                <div key={item.huella} className="rounded-lg border border-slate-200 p-2 text-xs">
                  <strong>{item.cod_patrimonial || 'Sin código'}</strong> · {fechaCampo(item.fecha_rechazo)} · {item.usuario}
                  <p className="text-slate-600">{item.motivo}</p>
                </div>
              ))}
            </section>
          )}
          </>
        )}

        {loading && (
          <div className="py-10 text-center text-slate-500 flex flex-col items-center gap-2">
            <Loader2 className="w-6 h-6 animate-spin text-[#0077b6]" />
            <span className="text-xs font-bold">Analizando diferencias y control anti-duplicados contra PostgreSQL...</span>
          </div>
        )}

        {error && (
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
        {notice && <div role="status" className="p-3 rounded-xl bg-emerald-50 text-emerald-900 text-xs">{notice}</div>}

        {applyResult && (
          <div className="p-5 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-2 text-center">
            <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
            <h4 className="text-sm font-extrabold text-emerald-900">{applyResult.message}</h4>
            {applyResult.reclasificaciones_control?.length > 0 && (
              <ul className="text-sm font-semibold text-emerald-900">
                {applyResult.reclasificaciones_control.map(({ anterior, nuevo }) => (
                  <li key={nuevo}>Control · {anterior} → {nuevo}</li>
                ))}
              </ul>
            )}
            {applyResult.codigo_lote && <p className="text-xs text-emerald-700">
              Si necesitas deshacer esta actualización más adelante, puedes hacerlo en 1 clic desde la pestaña <strong>Historial y Reversión</strong> (Lote: <span className="font-mono font-bold">{applyResult.codigo_lote}</span>).
            </p>}
            {applyResult.publicacion?.status === 'success' && (
              <p role="status" className="text-xs text-emerald-800">Confirmación publicada. En Inventario de Campo, pulsa «Actualizar cambios».</p>
            )}
            {applyResult.publicacion?.status === 'error' && (
              <div role="alert" className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900">
                <p>La confirmación en GitHub quedó pendiente. {applyResult.publicacion.message}</p>
                <button type="button" disabled={publishing} onClick={retryPublication}
                  className="mt-2 rounded-md border border-amber-300 px-2.5 py-1 font-bold disabled:opacity-50">
                  {publishing ? 'Publicando…' : 'Reintentar publicación'}
                </button>
              </div>
            )}
            <div className="pt-2">
              <button
                type="button"
                onClick={handleClose}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
              >
                Cerrar y Ver Tabla Actualizada
              </button>
            </div>
          </div>
        )}

        {/* VISOR DIFF + BARRERAS DE CONFIRMACIÓN */}
        {previewData && !applyResult && !loading && (
          <>
            <div className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs">
              <span>
                Paquete: <strong className="font-mono text-[#00509d]">{fileName}</strong>
              </span>
              <button
                type="button"
                onClick={resetPreview}
                className="text-rose-600 hover:underline font-bold text-[11px] cursor-pointer"
              >
                ← Elegir otro paquete
              </button>
            </div>

            {previewData.ya_aplicado && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs space-y-1.5">
                <div className="flex items-center gap-2 font-extrabold">
                  <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>¡Advertencia anti-duplicados! Este mismo paquete ya fue aplicado en el lote {previewData.lote_previo?.codigo_lote}.</span>
                </div>
                <label className="flex items-center gap-2 font-bold cursor-pointer pl-6">
                  <input
                    type="checkbox"
                    checked={forzarReaplicacion}
                    onChange={(e) => setForzarReaplicacion(e.target.checked)}
                  />
                  <span>Entiendo y deseo reaplicar de todas formas</span>
                </label>
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              <div className="p-2.5 rounded-xl border border-slate-200 bg-slate-50">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Recibidos</div>
                <div className="text-base font-black text-slate-800 font-mono">{previewData.total_recibidos}</div>
              </div>
              <div className="p-2.5 rounded-xl border border-emerald-200 bg-emerald-50">
                <div className="text-[10px] font-bold text-emerald-700 uppercase">Con Cambios</div>
                <div className="text-base font-black text-emerald-800 font-mono">{previewData.con_cambios}</div>
              </div>
              <div className="p-2.5 rounded-xl border border-indigo-200 bg-indigo-50">
                <div className="text-[10px] font-bold text-indigo-700 uppercase">Altas Nuevas</div>
                <div className="text-base font-black text-indigo-800 font-mono">{previewData.nuevos_registros || 0}</div>
              </div>
              <div className="p-2.5 rounded-xl border border-slate-200 bg-white">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Sin Diferencias</div>
                <div className="text-base font-black text-slate-700 font-mono">{previewData.sin_cambios}</div>
              </div>
              <div className="p-2.5 rounded-xl border border-rose-200 bg-rose-50">
                <div className="text-[10px] font-bold text-rose-700 uppercase">Errores / No Hallados</div>
                <div className="text-base font-black text-rose-800 font-mono">
                  {(previewData.con_errores || 0) + (previewData.no_encontrados || 0)}
                </div>
              </div>
            </div>

            <div className="border border-slate-200 rounded-xl overflow-hidden max-h-[34vh] overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-[#0f2942] text-white sticky top-0 text-[10px] uppercase">
                  <tr>
                    <th className="p-2 w-8 text-center">
                      <input
                        type="checkbox"
                        checked={validItems.length > 0 && validItems.every((i) => checkedKeys.has(i.index))}
                        onChange={(e) => {
                          if (e.target.checked) setCheckedKeys(new Set(validItems.map((i) => i.index)));
                          else setCheckedKeys(new Set());
                        }}
                      />
                    </th>
                    <th className="p-2">Código / Origen</th>
                    <th className="p-2">Denominación</th>
                    <th className="p-2">Fecha en campo</th>
                    <th className="p-2">Comparación de Cambios o Alta (Actual → Propuesto)</th>
                    <th className="p-2">Decisión</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(previewData.items || []).map((it) => {
                    const isSelectable = canConfirmRow(it);
                    const change = rawPackage?.cambios[it.index];
                    const fieldDate = change?.updated_at || change?.deleted_at || change?.created_at;
                    return (
                    <tr
                      key={it.index}
                      className={
                        it.status === 'ERROR' || it.status === 'NO_ENCONTRADO'
                          ? 'bg-rose-50/70'
                          : it.status === 'NUEVO'
                          ? 'bg-indigo-50/40 hover:bg-indigo-50/70'
                          : it.status === 'ELIMINACION'
                          ? 'bg-rose-50/70 hover:bg-rose-100/70'
                          : it.status === 'SIN_CAMBIOS'
                          ? 'bg-slate-50/50 text-slate-400'
                          : 'bg-white hover:bg-sky-50/40'
                      }
                    >
                      <td className="p-2 text-center align-top">
                        {isSelectable ? (
                          <input
                            type="checkbox"
                            checked={checkedKeys.has(it.index)}
                            onChange={() => handleToggleItem(it.index)}
                          />
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="p-2 align-top whitespace-nowrap">
                        <div className="font-mono font-bold text-[#00509d]">{it.cod_patrimonial}</div>
                        <div className={`inline-block mt-0.5 px-1.5 py-0.5 rounded text-[9.5px] font-extrabold ${
                          it.status === 'NUEVO'
                            ? 'bg-indigo-100 text-indigo-800 border border-indigo-200'
                            : it.status === 'ELIMINACION'
                            ? 'bg-rose-100 text-rose-800 border border-rose-200'
                            : 'text-slate-500'
                        }`}>
                          {it.reclasificacion_control ? 'PASAR A CONTROL' : it.status === 'ELIMINACION' ? 'ELIMINAR SOBRANTE' : it.origen_tabla}
                        </div>
                      </td>
                      <td className="p-2 align-top font-semibold text-slate-800 max-w-[200px]">
                        {it.denominacion}
                      </td>
                      <td className="p-2 align-top whitespace-nowrap">
                        {fechaCampo(fieldDate || rawPackage?.fecha_envio)}
                        {!fieldDate && rawPackage?.fecha_envio && <div className="text-slate-500">Fecha de envío</div>}
                      </td>
                      <td className="p-2 align-top">
                        {it.error ? (
                          <span className="text-rose-700 font-bold text-[11px]">{it.error}</span>
                        ) : it.status === 'SIN_CAMBIOS' ? (
                          <span className="text-[11px] italic">{it.advertencia || (it.confirmable ? 'Ya coincide con el inventario. Puedes confirmar su recepción.' : 'Sin cambios respecto a la BD actual.')}</span>
                        ) : (
                          <div className="space-y-1">
                            {it.advertencia && (
                              <div className="px-2 py-1 rounded bg-amber-50 border border-amber-300 text-amber-900 text-[10.5px] font-bold">
                                ⚠ {it.advertencia}
                              </div>
                            )}
                            {(it.cambios_campo || []).map((c, cIdx) => (
                              <div key={cIdx} className="flex flex-wrap items-center gap-1 text-[11px]">
                                <span className="font-bold text-slate-600">{c.label}:</span>
                                {c.antes && c.antes !== '—' && (
                                  <>
                                    <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 line-through">
                                      {c.antes}
                                    </span>
                                    <ArrowRight className="w-3 h-3 text-emerald-600" />
                                  </>
                                )}
                                <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-900 font-bold">
                                  {c.despues}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="p-2 align-top">
                        {rawPackage?.huellas?.[it.index] && (
                          <button type="button" disabled={applying || rechazando}
                            onClick={() => setRechazo({ huellas: [rawPackage.huellas[it.index]], motivo: '' })}
                            className="text-[11px] font-bold text-rose-700 hover:underline disabled:opacity-50">
                            Rechazar
                          </button>
                        )}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Preguntas de seguridad antes de aplicar */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2.5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[10.5px] font-extrabold text-slate-600 uppercase mb-1">
                    Motivo / N° Acta de Verificación
                  </label>
                  <input
                    type="text"
                    value={motivoInput}
                    onChange={(e) => setMotivoInput(e.target.value)}
                    placeholder="Ej. Verificación física SATIPO Nov-2026"
                    className="w-full h-8 px-2.5 bg-white border border-slate-300 rounded-lg text-xs font-semibold"
                  />
                </div>
                {hasPackageErrors && (
                  <div>
                    <label className="block text-[10.5px] font-extrabold text-rose-700 uppercase mb-1">
                      ¿Qué hacer con las filas con error / no halladas?
                    </label>
                    <select
                      value={errorPolicy}
                      onChange={(e) => setErrorPolicy(e.target.value)}
                      className="w-full h-8 px-2 bg-white border border-rose-300 rounded-lg text-xs font-bold text-slate-800"
                    >
                      <option value="OMITIR_ERRORES">Omitir errores y aplicar solo los válidos marcados</option>
                      <option value="ABORTAR">Cancelar aplicación hasta corregir el archivo</option>
                    </select>
                  </div>
                )}
              </div>

              <label className="flex items-center gap-2 font-bold text-slate-800 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={confirmCheck}
                  onChange={(e) => setConfirmCheck(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600"
                />
                <span>
                  Confirmo los <strong>{checkedKeys.size}</strong> registro(s) seleccionados. Los cambios se guardarán en PostgreSQL y se publicará el acuse para Inventario de Campo.
                </span>
              </label>
            </div>

            {rechazo && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 space-y-2 text-xs" role="group" aria-label="Confirmar rechazo">
                <label className="block font-bold text-rose-900" htmlFor="motivoRechazoCampo">
                  Motivo para rechazar {rechazo.huellas.length} registro(s)
                </label>
                <input id="motivoRechazoCampo" value={rechazo.motivo} maxLength={400} autoFocus disabled={rechazando}
                  onChange={(event) => setRechazo({ ...rechazo, motivo: event.target.value })}
                  className="w-full rounded-lg border border-rose-200 p-2" />
                <div className="flex justify-end gap-2">
                  <button type="button" disabled={rechazando} onClick={() => setRechazo(null)} className="px-3 py-2 text-slate-600">Cancelar rechazo</button>
                  <button type="button" disabled={rechazando || !rechazo.motivo.trim()} onClick={handleReject}
                    className="rounded-lg bg-rose-700 px-3 py-2 text-white font-bold disabled:opacity-50">Confirmar rechazo</button>
                </div>
              </div>
            )}
            <div className="flex items-center justify-end gap-2 pt-1">
              {rawPackage?.huellas?.length > 1 && (
                <button type="button" disabled={applying || rechazando} onClick={() => setRechazo({ huellas: rawPackage.huellas, motivo: '' })}
                  className="px-4 py-2 rounded-xl border border-rose-200 text-rose-700 text-xs font-bold">Rechazar envío</button>
              )}
              <button
                type="button"
                onClick={handleClose}
                className="px-4 py-2 rounded-xl border border-slate-200 text-slate-600 text-xs font-bold hover:bg-slate-50 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={!canExecuteApply}
                onClick={handleConfirmApply}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
              >
                {applying ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                <span>
                  {applying
                    ? 'Aplicando y creando respaldo...'
                    : `Aplicar ${checkedKeys.size} Registro(s) a PostgreSQL`}
                </span>
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
