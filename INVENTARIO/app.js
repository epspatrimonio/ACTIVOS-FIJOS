(function () {
  "use strict";

  const DRAFT_STORAGE_KEY = "eps_inventario_campo_v1";
  const GH_TOKEN_SESSION_KEY = "eps_inv_gh_pat_sess";
  const GH_TOKEN_LOCAL_KEY = "eps_inv_gh_pat_local";
  const GH_OWNER = "epspatrimonio";
  const GH_REPO = "ACTIVOS-FIJOS";
  const GH_BRANCH = "main";
  const CONTROL_REQUEST = "RECLASIFICACION_CONTROL";
  // Hash SHA-256 de la clave autorizada + validación directa para entornos HTTP LAN sin crypto.subtle
  const ACCESS_KEY_SHA256 = "6b4d18a060d1833674da885839e68ccf44ed05c0de1f610b13ce56bc0f614180";
  const ACCESS_FALLBACK_PLAIN = "patrimonio1996";

  const INITIAL_CHUNK = 250;
  const SCROLL_CHUNK = 200;

  function getGhToken() {
    return sessionStorage.getItem(GH_TOKEN_SESSION_KEY) || localStorage.getItem(GH_TOKEN_LOCAL_KEY) || "";
  }
  function saveGhToken(token, remember) {
    const clean = String(token || "").trim();
    sessionStorage.setItem(GH_TOKEN_SESSION_KEY, clean);
    if (remember) localStorage.setItem(GH_TOKEN_LOCAL_KEY, clean);
    else localStorage.removeItem(GH_TOKEN_LOCAL_KEY);
  }
  function clearGhToken() {
    sessionStorage.removeItem(GH_TOKEN_SESSION_KEY);
    localStorage.removeItem(GH_TOKEN_LOCAL_KEY);
  }

  // Permite configurar el token de GitHub mediante parámetro de enlace: ?token=ghp_... o #token=ghp_...
  function checkUrlTokenParam() {
    try {
      const searchParams = new URLSearchParams(window.location.search);
      const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
      const t = searchParams.get("token") || hashParams.get("token") || searchParams.get("pat") || hashParams.get("pat");
      if (t && (t.startsWith("ghp_") || t.startsWith("github_pat_") || t.length >= 20)) {
        saveGhToken(t, true);
        searchParams.delete("token");
        searchParams.delete("pat");
        hashParams.delete("token");
        hashParams.delete("pat");
        const sStr = searchParams.toString();
        const hStr = hashParams.toString();
        const clean = window.location.pathname + (sStr ? `?${sStr}` : "") + (hStr ? `#${hStr}` : "");
        window.history.replaceState({}, document.title, clean);
      }
    } catch (e) {}
  }
  checkUrlTokenParam();
  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  const ESTADOS_INVENTARIO = ["BUENO", "REGULAR", "MALO", "PARA BAJA", "BAJA", "FALTANTE"];
  const LOCATION_FIELDS = ["id_sucursal", "sucursal", "unidad", "puesto_id", "puesto"];
  const PERSON_FIELDS = ["cod_personal", "responsable"];
  const SORT_COLUMNS = [
    ["sucursal", "Sucursal"], ["unidad", "Unidad Orgánica"], ["puesto", "Puesto"],
    ["responsable", "Responsable / Custodio"], ["cod_patrimonial", "Código patrimonial"],
    ["tipo_origen", "Origen"], ["denominacion", "Denominación"], ["categoria", "Categoría"],
    ["subcategoria", "Subcategoría"], ["fecha_ingreso", "Fecha de ingreso"], ["marca", "Marca"],
    ["modelo", "Modelo"], ["numero_serie", "Serie"], ["color", "Color"],
    ["caracteristicas_accesorios", "Especificaciones Técnicas"], ["estado_activo", "Estado"],
    ["observaciones", "Observaciones"],
  ];
  const EDITABLE_FIELDS = [...LOCATION_FIELDS, ...PERSON_FIELDS, "estado_activo", "observaciones",
    "caracteristicas_accesorios", "marca", "modelo", "numero_serie", "color", "observaciones_inventario", "verificado",
    "denominacion", "cod_categoria", "fecha_ingreso"];
  const state = {
    catalogos: { sucursales: [], puestos: [], personal: [], categorias: [], estados: ESTADOS_INVENTARIO },
    items: [],
    newItems: [], // Bienes nuevos agregados en campo (SOBRANTE / CONTROL / TERCERO)
    drafts: {}, // uid -> { uid, origen_tabla, id_regularizacion, cod_patrimonial, ..., campos_modificados: [] }
    // Operaciones de eliminación pendientes. Solo se permiten SOBRANTES de Regularización.
    deletions: {},
    selectedUids: new Set(),
    filteredCache: [],
    renderedCount: 0,
    activeSucursalId: "ALL",
    search: "",
    filterUnidad: "",
    filterPuesto: "",
    filterEstado: "",
    activePill: "ALL",
    filterModified: false,
    sortMode: "JERARQUICO",
    sortLevels: [],
    colFilters: {}, // colKey -> [val1, val2, ...]
    activeColPopoverKey: null,
    personalLookup: new Map(), // norm(name) -> { cod_personal, personal }
    sucursalById: new Map(),
    puestoById: new Map(),
    categoriaById: new Map(),
  };

  function normText(v) {
    if (v === undefined || v === null) return "";
    return String(v)
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toUpperCase();
  }

  function formatSucursalTitle(name) {
    const clean = String(name || "").trim();
    if (!clean) return "—";
    return clean.toLowerCase().replace(/(^|\s)\S/g, (l) => l.toUpperCase());
  }

  function formatFechaIngreso(value) {
    const iso = String(value ?? "").slice(0, 10);
    const match = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.exec(iso);
    return match && match[1] !== "0000" ? `${match[3]}/${match[2]}/${match[1]}` : "—";
  }

  function esObraEnCurso(item) {
    if (item.documento_tipo) return normText(item.documento_tipo) === "OBRA";
    return item.origen_tabla === "ACTIVO" && normText(item.tipo_origen) === "OBRA EN CURSO";
  }

  function responsableVisible(item) {
    if (esObraEnCurso(item)) return "OAD";
    const responsable = String(item.responsable ?? "").trim();
    return !responsable || normText(responsable) === "SIN ASIGNAR" ? "Sin Asignar" : responsable;
  }

  function custodioObra(item) {
    if (!esObraEnCurso(item)) return "";
    const value = String(item.custodio || item.responsable || "").trim();
    return value && !["SIN ASIGNAR", "OAD"].includes(normText(value)) ? value : "";
  }

  function getEstadoSelectClass(est) {
    const k = normText(est);
    if (k === "BUENO") return "est-bueno";
    if (k === "REGULAR") return "est-regular";
    if (k === "MALO") return "est-malo";
    if (k === "PARA BAJA" || k === "BAJA" || k === "FALTANTE") return "est-baja";
    return "";
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2800);
  }

  async function verifyAccessKey(inputVal) {
    const clean = String(inputVal || "").trim();
    if (window.crypto && window.crypto.subtle) {
      try {
        const buf = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(clean));
        const hex = Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
        if (hex === ACCESS_KEY_SHA256) return true;
      } catch (e) {}
    }
    return clean === ACCESS_FALLBACK_PLAIN;
  }

  // ── Persistencia de Borradores en localStorage ─────────────────────────────
  let sentDrafts = {};
  let sendingChanges = false;

  function loadDrafts() {
    try {
      const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          state.drafts = (parsed.drafts && typeof parsed.drafts === "object") ? parsed.drafts : {};
          state.newItems = Array.isArray(parsed.newItems) ? parsed.newItems : [];
          state.deletions = (parsed.deletions && typeof parsed.deletions === "object") ? parsed.deletions : {};
          sentDrafts = parsed.sentDrafts || {};
        }
      }
    } catch (e) {
      sentDrafts = {};
      state.drafts = {};
      state.newItems = [];
      state.deletions = {};
    }
  }

  function persistDrafts() {
    try {
      localStorage.setItem(
        DRAFT_STORAGE_KEY,
        JSON.stringify({
          saved_at: new Date().toISOString(),
          drafts: state.drafts,
          newItems: state.newItems,
          deletions: state.deletions,
          sentDrafts,
        })
      );
    } catch (e) {
      showToast("Aviso: No se pudo guardar en localStorage.");
    }
  }

  function normalizeItemUnit(item) {
    const puesto = state.puestoById.get(Number(item.puesto_id));
    if (!puesto || !puesto.departamento || puesto.tipo_contexto !== getContextForSucursal(item.id_sucursal)) return item;
    return item.unidad === puesto.departamento ? item : { ...item, unidad: puesto.departamento };
  }

  function normalizeItemCategory(item) {
    const entry = state.categoriaById.get(Number(item.cod_categoria));
    if (!entry || (entry.categoria === item.categoria && entry.subcategoria === item.subcategoria)) return item;
    return { ...item, categoria: entry.categoria, subcategoria: entry.subcategoria };
  }

  function getEffectiveItem(baseItem) {
    const deletion = isSobranteDeletable(baseItem) ? state.deletions[baseItem.uid] : null;
    if (deletion) {
      return {
        ...baseItem,
        ...deletion,
        _isPendingDeletion: true,
        _isModified: true,
        _changedFields: [],
      };
    }
    const shared = sharedItem(baseItem);
    const draft = editableDraft(baseItem.uid);
    if (!draft) return shared;
    const fields = new Set([...(shared._changedFields || []), ...(draft.campos_modificados || [])]);
    return normalizeItemCategory(normalizeItemUnit({ ...shared, ...draft, cod_patrimonial: baseItem.cod_patrimonial,
      _isModified: true, _changedFields: [...fields] }));
  }

  function getAllWorkingItems() {
    const news = state.newItems.map((n) => normalizeItemCategory(normalizeItemUnit({
      ...n,
      _isNew: true,
      _isModified: true,
      _changedFields: Array.isArray(n._changedFields) ? n._changedFields : [],
    })));
    return news.concat(state.items.map(getEffectiveItem));
  }

  function isPreviousInventoryRecord(item) {
    return item.origen_tabla === "INVENTARIO_FISICO" || item.origen_tabla === "BIENES_TERCEROS";
  }

  function findWorkingItemByUid(uid) {
    const n = state.newItems.find((x) => x.uid === uid);
    if (n) return normalizeItemCategory({ ...n, _isNew: true, _isModified: true, _changedFields: n._changedFields || [] });
    const b = state.items.find((x) => x.uid === uid);
    if (isSobranteDeletable(b) && state.deletions[uid]) return null;
    return b ? getEffectiveItem(b) : null;
  }

  function getContextForSucursal(idSucursal) {
    return Number(idSucursal) === 1 ? "SEDE_CENTRAL" : "UNIDAD_OPERATIVA";
  }

  function getUnidadesForContext(ctx) {
    const set = new Set();
    state.catalogos.puestos.forEach((p) => {
      if (!ctx || p.tipo_contexto === ctx) {
        if (p.departamento) set.add(p.departamento);
      }
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }

  function getPuestosFor(ctx, unidad) {
    return state.catalogos.puestos.filter((p) => {
      if (ctx && p.tipo_contexto !== ctx) return false;
      if (unidad && p.departamento !== unidad) return false;
      return true;
    });
  }

  // ── Carga de Datos Unificados desde JSON ───────────────────────────────────
  async function fetchJsonWithFallback(filename) {
    const ts = `v=${Date.now()}`;
    const candidates = [`./${filename}?${ts}`, `../${filename}?${ts}`, `../public_dashboard/${filename}?${ts}`];
    if (window.location.hostname === `${GH_OWNER}.github.io`) {
      candidates.unshift(`https://raw.githubusercontent.com/${GH_OWNER}/${GH_REPO}/${GH_BRANCH}/INVENTARIO/${filename}?${ts}`);
    }
    for (const url of candidates) {
      try {
        const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(6500) });
        if (res.ok) return await res.json();
      } catch (e) {}
    }
    throw new Error(`No se pudo cargar ${filename}`);
  }

  function setPublishedInventory(catData, invData) {
    if (!Array.isArray(invData)) throw new Error("La base de Inventario no está disponible.");
    state.items = invData;
    if (catData) {
      state.catalogos = {
        sucursales: Array.isArray(catData.sucursales) ? catData.sucursales : [],
        puestos: Array.isArray(catData.puestos) ? catData.puestos : [],
        personal: Array.isArray(catData.personal) ? catData.personal : [],
        categorias: Array.isArray(catData.categorias) ? catData.categorias : [],
        estados: [...new Set([...ESTADOS_INVENTARIO, ...(Array.isArray(catData.estados) ? catData.estados : [])])],
        generado_en: catData.generado_en || null,
      };
      state.sucursalById.clear();
      state.catalogos.sucursales.forEach((s) => state.sucursalById.set(Number(s.id_sucursal), s));

      state.puestoById.clear();
      state.catalogos.puestos.forEach((p) => state.puestoById.set(Number(p.puesto_id), p));

      state.categoriaById.clear();
      state.catalogos.categorias.forEach((c) => state.categoriaById.set(Number(c.cod_categoria), c));

      state.personalLookup.clear();
      const dl = document.getElementById("dl-personal");
      if (dl) {
        dl.innerHTML = `<option value="Sin Asignar"></option>` + state.catalogos.personal
          .map((p) => {
            state.personalLookup.set(normText(p.personal), p);
            return `<option value="${escapeHtml(p.personal)}"></option>`;
          })
          .join("");
      }

      populateStaticSelects();
    }

    // Una eliminación enviada se conserva hasta recibir su confirmación exacta.
    let cleanedDeletionDrafts = false;
    for (const uid of Object.keys(state.deletions)) {
      const item = state.items.find((it) => it.uid === uid);
      if (!isSobranteDeletable(item) && !sentDrafts[uid]) {
        delete state.deletions[uid];
        cleanedDeletionDrafts = true;
      }
    }
    if (cleanedDeletionDrafts) persistDrafts();

    const metaEl = document.getElementById("catalogMeta");
    if (metaEl) {
      const cutoff = state.catalogos.generado_en;
      const fechaTxt = cutoff ? new Date(cutoff).toLocaleString("es-PE", { timeZone: "America/Lima" }) : "actualizado";
      metaEl.textContent = `${state.items.length} bienes inventariados · ${state.catalogos.sucursales.length} sucursales activas · Corte: ${fechaTxt}`;
    }
  }

  async function initData() {
    loadDrafts();
    try {
      const [catData, invData] = await Promise.all([
        fetchJsonWithFallback("catalogos_inventario.json"),
        fetchJsonWithFallback("inventario_unificado.json"),
      ]);
      setPublishedInventory(catData, invData);
      await loadAcknowledgedChanges();
      renderAll();
      loadRemotePendingFromGitHub();
    } catch (err) {
      const tbody = document.getElementById("tableBody");
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="12" style="text-align:center; padding:40px; color:#e11d48; font-weight:700;">Error al cargar inventario: ${escapeHtml(err.message)}. Ejecute Sincronizar en el APP Activos Fijos.</td></tr>`;
      }
    }
  }

  const remotePending = new Map();
  const remoteProposals = new Map();
  const remoteWorkingFields = new Map();
  const remoteRevisions = new Set();
  const remotePackages = new Map();
  const acknowledgedPackages = new Map();
  let acknowledgments = {};
  let remotePendingRequest;
  let refreshAfterEdit = false;

  function stableChange(value) {
    if (Array.isArray(value)) return value.map(stableChange);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableChange(value[key])]));
    }
    return value;
  }

  async function changeFingerprint(entry) {
    if (!globalThis.crypto?.subtle) return "";
    const bytes = new TextEncoder().encode(JSON.stringify(stableChange(entry)));
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  function revisionText(change) {
    return JSON.stringify(stableChange(change));
  }

  function modificationEntry(draft) {
    const { sucursal_original, solicitar_control, ...fields } = draft;
    return { ...fields, tipo_operacion: solicitar_control ? CONTROL_REQUEST : "MODIFICACION" };
  }

  function editableDraft(uid) {
    const draft = state.drafts[uid];
    if (!draft) return null;
    const revision = revisionText(modificationEntry(draft));
    return revision === sentDrafts[uid] || remoteRevisions.has(revision) ? null : draft;
  }

  function sharedItem(base) {
    const fields = remoteWorkingFields.get(base.uid);
    const sent = state.drafts[base.uid];
    if (sent && !editableDraft(base.uid) && !remoteProposals.has(base.uid)) {
      return normalizeItemCategory(normalizeItemUnit({ ...base, ...sent, cod_patrimonial: base.cod_patrimonial,
        _changedFields: sent.campos_modificados || [] }));
    }
    return normalizeItemCategory(normalizeItemUnit(fields ? { ...base, ...fields, _changedFields: Object.keys(fields) } : base));
  }

  function unsentChanges(built) {
    return (built?.payload.cambios || []).filter((change) => {
      const revision = revisionText(change);
      return sentDrafts[change.uid] !== revision && !remoteRevisions.has(revision);
    });
  }

  async function loadAcknowledgedChanges() {
    try {
      await applyAcknowledgedChanges(await fetchJsonWithFallback("sincronizacion_campo.json"));
    } catch (error) {
      return;
    }
  }

  async function applyAcknowledgedChanges(receipts) {
    if (!receipts || typeof receipts !== "object" || Array.isArray(receipts)) {
      throw new Error("La confirmación de Inventario de Campo no es válida.");
    }
    acknowledgments = receipts;
    const processed = receipts.operaciones || {};
    const entries = buildChangesPayload(false)?.payload.cambios || [];
    const checked = await Promise.all(entries.map(async (entry) => ({
      entry, revision: revisionText(entry), confirmed: await hasOperationReceipt(entry, processed),
    })));
    const unconfirmed = checked.filter(({ entry, revision, confirmed }) =>
      !confirmed && sentDrafts[entry.uid] === revision);
    if (unconfirmed.length) {
      const shas = [...new Set(Object.values(receipts.paquetes || {}))].filter((sha) => /^[0-9a-f]{40}$/.test(sha));
      const results = await Promise.allSettled(shas.map(async (sha) => {
        if (!acknowledgedPackages.has(sha)) {
          const payload = await fetchGitHubFieldJson(`git/blobs/${sha}`, "application/vnd.github.raw+json");
          const changes = Array.isArray(payload) ? payload : payload.cambios;
          if (!Array.isArray(changes)) throw new Error("El paquete confirmado no es válido.");
          acknowledgedPackages.set(sha, changes.map(revisionText));
        }
        return acknowledgedPackages.get(sha);
      }));
      const confirmedRevisions = new Set(results.flatMap((result) => result.value || []));
      for (const checkedEntry of unconfirmed) checkedEntry.confirmed = confirmedRevisions.has(checkedEntry.revision);
    }
    const current = new Map((buildChangesPayload(false)?.payload.cambios || []).map((entry) => [entry.uid, revisionText(entry)]));
    let cleared = 0;
    let changed = false;
    for (const { entry, revision, confirmed } of checked) {
      if (!confirmed) continue;
      if (sentDrafts[entry.uid] === revision) {
        delete sentDrafts[entry.uid];
        changed = true;
      }
      if (current.get(entry.uid) !== revision) continue;
      if (entry.tipo_operacion === "MODIFICACION" || entry.tipo_operacion === CONTROL_REQUEST) delete state.drafts[entry.uid];
      else if (entry.tipo_operacion.startsWith("ALTA_")) state.newItems = state.newItems.filter((item) => item.uid !== entry.uid);
      else if (entry.tipo_operacion === "ELIMINACION_SOBRANTE") delete state.deletions[entry.uid];
      cleared++;
      changed = true;
    }
    if (changed) persistDrafts();
    return cleared;
  }

  async function hasOperationReceipt(entry, processed) {
    if (processed[await changeFingerprint(entry)]) return true;
    if (!entry.tipo_operacion.startsWith("ALTA_")) return false;
    const { created_at, updated_at, ...legacy } = entry;
    return Boolean(processed[await changeFingerprint(legacy)]);
  }

  async function fetchGitHubFieldJson(path, accept = "application/vnd.github+json") {
    const token = getGhToken();
    const url = `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/${path}`;
    const headers = { Accept: accept };
    const options = { headers, cache: "no-store", signal: AbortSignal.timeout(12000) };
    let response = await fetch(url, {
      ...options,
      headers: token ? { ...headers, Authorization: `Bearer ${token}` } : headers,
    });
    if (token && [401, 403, 404].includes(response.status)) response = await fetch(url, options);
    if (!response.ok) throw Object.assign(new Error(`GitHub respondió ${response.status}.`), { status: response.status });
    return response.json();
  }

  async function listRemotePendingFiles() {
    try {
      return await fetchGitHubFieldJson(`contents/INVENTARIO/pendientes?ref=${GH_BRANCH}`);
    } catch (error) {
      if (error.status !== 404) throw error;
      const inventory = await fetchGitHubFieldJson(`contents/INVENTARIO?ref=${GH_BRANCH}`);
      if (!Array.isArray(inventory) || inventory.some((file) => file.name === "pendientes")) throw error;
      return [];
    }
  }

  function loadRemotePendingFromGitHub() {
    if (!remotePendingRequest) {
      const button = document.getElementById("btnRefreshRemoteChanges");
      button.disabled = true;
      remotePendingRequest = refreshRemotePending().finally(() => {
        remotePendingRequest = null;
        button.disabled = false;
      });
    }
    return remotePendingRequest;
  }

  async function refreshRemotePending() {
    const banner = document.getElementById("remoteChangesBanner");
    const label = document.getElementById("remoteBannerText");
    try {
      const [files, catalogs, freshReceipts] = await Promise.all([
        listRemotePendingFiles().catch((error) => {
          console.warn("No se pudieron consultar los envíos de GitHub:", error);
          return null;
        }),
        fetchJsonWithFallback("catalogos_inventario.json").catch(() => null),
        fetchJsonWithFallback("sincronizacion_campo.json").catch(() => null),
      ]);
      const receipts = freshReceipts || acknowledgments;
      const listingAvailable = Array.isArray(files);
      const pending = (listingAvailable ? files : []).filter((file) => file.type === "file" &&
        file.name?.endsWith(".json") && /^[0-9a-f]{40}$/.test(file.sha) && receipts.paquetes?.[file.name] !== file.sha);
      const receivedConfirmation = revisionText(receipts) !== revisionText(acknowledgments);
      const publishedCutoff = Date.parse(catalogs?.generado_en);
      const currentCutoff = Date.parse(state.catalogos.generado_en) || 0;
      const newCutoff = publishedCutoff > currentCutoff;
      const [updatedItems, packages] = await Promise.all([
        newCutoff || receivedConfirmation ? fetchJsonWithFallback("inventario_unificado.json") : null,
        Promise.allSettled(pending.map(async ({ name, sha }) => {
          if (!remotePackages.has(sha)) {
            const payload = await fetchGitHubFieldJson(`git/blobs/${sha}`, "application/vnd.github.raw+json");
            if (!Array.isArray(payload.cambios)) throw new Error("El envío no contiene una lista de cambios.");
            const proposals = await Promise.all(payload.cambios.filter((entry) => entry?.uid).map(async (entry) => ({
              entry, sentAt: payload.generado_en, fingerprint: await changeFingerprint(entry),
            })));
            remotePackages.set(sha, proposals);
          }
          return remotePackages.get(sha).map((proposal) => ({ ...proposal, name, sha }));
        })),
      ]);
      if (document.activeElement?.closest("#tableBody input, #tableBody select, #tableBody textarea")) {
        refreshAfterEdit = true;
        return "deferred";
      }
      if (newCutoff || receivedConfirmation) {
        setPublishedInventory(newCutoff ? catalogs : null, updatedItems);
      }
      const cleared = await applyAcknowledgedChanges(receipts);
      if (listingAvailable) {
        const activeShas = new Set(pending.map((file) => file.sha));
        for (const sha of remotePackages.keys()) if (!activeShas.has(sha)) remotePackages.delete(sha);
      }
      const currentItems = new Map(state.items.map((item) => [item.uid, item]));
      const unavailable = packages.filter((result) => result.status === "rejected").length;
      const previousProposals = new Map(remoteProposals);
      remotePending.clear();
      remoteProposals.clear();
      remoteWorkingFields.clear();
      remoteRevisions.clear();
      const availableProposals = listingAvailable
        ? packages.flatMap((result) => result.value || [])
        : [...previousProposals.values()].flat();
      for (const proposal of availableProposals) {
        const { entry, fingerprint, name, sha } = proposal;
        if (receipts.operaciones?.[fingerprint] || receipts.paquetes?.[name] === sha) continue;
        const revision = revisionText(entry);
        if (remoteRevisions.has(revision)) continue;
        remoteRevisions.add(revision);
        const current = currentItems.get(entry.uid);
        const changes = remoteProposals.get(entry.uid) || [];
        changes.push({ ...proposal, current });
        remoteProposals.set(entry.uid, changes);
        const branches = remotePending.get(entry.uid) || new Set();
        [entry.id_sucursal, current?.id_sucursal].filter(Boolean).forEach((id) => branches.add(String(id)));
        remotePending.set(entry.uid, branches);
      }
      let conflictingAssets = 0;
      for (const [uid, proposals] of remoteProposals) {
        const base = currentItems.get(uid);
        if (!base) continue;
        const { values, conflicts } = projectRemoteFields(base, proposals);
        if (conflicts.size) conflictingAssets++;
        if (Object.keys(values).length) remoteWorkingFields.set(uid, values);
      }
      label.textContent = [remotePending.size
        ? `${remotePending.size} bien(es) con cambios enviados, pendientes de revisión en Activos Fijos.`
        : "", conflictingAssets ? `${conflictingAssets} bien(es) con propuestas incompatibles. Consulta los envíos pendientes.` : "",
        !catalogs ? "No se pudo comprobar el último corte de la base maestra." : "",
        !freshReceipts ? "No se pudo comprobar la confirmación de Patrimonio." : "",
        !listingAvailable ? "No se pudo consultar los envíos de GitHub." : "",
        unavailable ? `${unavailable} envío(s) sin cargar. Vuelve a consultar GitHub.` : ""].filter(Boolean).join(" ");
      const partial = !catalogs || !freshReceipts || !listingAvailable || unavailable > 0;
      banner.classList.toggle("hidden", !remotePending.size && !partial);
      document.getElementById("btnViewRemoteChanges").classList.toggle("hidden", !remotePending.size);
      renderHeaderAndTabs();
      refreshDynamicFilters();
      const proposalsChanged = previousProposals.size !== remoteProposals.size ||
        [...remoteProposals].some(([uid, proposals]) =>
          proposals.length !== previousProposals.get(uid)?.length ||
          proposals.some((proposal, index) => proposal.entry !== previousProposals.get(uid)[index].entry));
      if (updatedItems || proposalsChanged || cleared) renderTable(true);
      return cleared ? { cleared } : partial ? "partial" : "ok";
    } catch (error) {
      console.warn("No se pudo consultar la cola de Inventario de Campo:", error);
      label.textContent = "No se pudo actualizar el inventario. Vuelve a intentar con Actualizar cambios.";
      banner.classList.remove("hidden");
      document.getElementById("btnViewRemoteChanges").classList.toggle("hidden", !remotePending.size);
      return "error";
    }
  }

  const remoteFieldLabels = {
    id_sucursal: "Sucursal", sucursal: "Sucursal", unidad: "Unidad", puesto_id: "Puesto", puesto: "Puesto",
    cod_personal: "Responsable", responsable: "Responsable", estado_activo: "Estado", marca: "Marca",
    modelo: "Modelo", numero_serie: "Serie", color: "Color", placa: "Placa", denominacion: "Denominación",
    categoria: "Categoría", subcategoria: "Subcategoría", cod_categoria: "Categoría / Subcategoría",
    fecha_ingreso: "Fecha de ingreso",
    observaciones_inventario: "Observaciones", observaciones: "Observaciones",
    caracteristicas_accesorios: "Características", verificado: "Verificado",
  };

  function remoteFields({ entry, current }) {
    if (entry.tipo_operacion === "ELIMINACION_SOBRANTE") return [];
    const keys = Array.isArray(entry.campos_modificados) ? entry.campos_modificados : Object.keys(remoteFieldLabels);
    const preferred = { sucursal: "id_sucursal", puesto_id: "puesto", cod_personal: "responsable", observaciones: "observaciones_inventario" };
    const format = (key, value) => {
      if (key === "id_sucursal") value = state.sucursalById.get(Number(value))?.sucursal ?? value;
      if (key === "puesto_id") value = state.puestoById.get(Number(value))?.puesto ?? value;
      if (key === "cod_categoria") {
        const category = state.categoriaById.get(Number(value));
        if (category) value = `${category.categoria} / ${category.subcategoria}`;
      }
      if (key === "fecha_ingreso") return formatFechaIngreso(value);
      if (key === "cod_personal" && value) {
        const personnel = state.catalogos?.personal || [];
        value = personnel.find((person) => String(person.cod_personal) === String(value))?.personal ?? value;
      }
      if (typeof value === "boolean") return value ? "Sí" : "No";
      return value == null || value === "" ? "—" : String(value);
    };
    return keys.filter((key) => Object.hasOwn(remoteFieldLabels, key) && Object.hasOwn(entry, key) &&
      !(Object.hasOwn(preferred, key) && keys.includes(preferred[key]) && Object.hasOwn(entry, preferred[key])))
      .map((key) => ({
        label: remoteFieldLabels[key],
        before: format(key, current?.[key] ?? (key === "observaciones_inventario" ? current?.observaciones : undefined)),
        after: format(key, entry[key]),
      }));
  }

  function projectRemoteFields(base, proposals) {
    const original = normalizeItemUnit(base);
    const values = {};
    const conflicts = new Set();
    const ordered = proposals.filter(({ entry }) => entry.tipo_operacion === "MODIFICACION" || entry.tipo_operacion === CONTROL_REQUEST)
      .sort((a, b) => String(a.sentAt || "").localeCompare(String(b.sentAt || "")));
    for (const { entry } of ordered) {
      const changed = Array.isArray(entry.campos_modificados) ? entry.campos_modificados : EDITABLE_FIELDS;
      for (const key of EDITABLE_FIELDS) {
        if (!changed.includes(key) || !Object.hasOwn(entry, key)) continue;
        const field = key === "observaciones" ? "observaciones_inventario" : key;
        if (key !== field && changed.includes(field) && Object.hasOwn(entry, field)) continue;
        const initial = draftFieldValue(original, field);
        const pending = Object.hasOwn(values, field) ? values[field] : initial;
        const before = entry.valores_base && Object.hasOwn(entry.valores_base, key) ? entry.valores_base[key] : initial;
        if (normalizedDraftValue(field, pending) === normalizedDraftValue(field, entry[key])) continue;
        if (normalizedDraftValue(field, pending) !== normalizedDraftValue(field, before)) {
          conflicts.add(field);
        } else {
          values[field] = entry[key];
        }
      }
    }
    for (const group of [LOCATION_FIELDS, PERSON_FIELDS]) {
      if (group.some((field) => conflicts.has(field))) group.forEach((field) => delete values[field]);
    }
    for (const field of conflicts) delete values[field];
    return { values, conflicts };
  }

  function showRemoteChanges() {
    const proposals = [...remoteProposals.values()].flat();
    const rows = [...proposals].sort((a, b) => String(b.sentAt || "").localeCompare(String(a.sentAt || "")));
    document.getElementById("remoteChangesList").innerHTML = rows.map(({ entry, current, sentAt }) => {
      const fieldDate = entry.updated_at || entry.deleted_at || entry.created_at;
      const date = new Date(fieldDate || sentAt || "");
      const when = Number.isNaN(date.getTime()) ? "Sin fecha registrada" :
        `${fieldDate ? "Cambio" : "Envío"} ${date.toLocaleString("es-PE", { timeZone: "America/Lima" })}`;
      const description = entry.denominacion || current?.denominacion || "";
      const details = remoteFields({ entry, current }).map(({ label, before, after }) =>
        `<li><strong>${escapeHtml(label)}</strong> · ${current ? `Vigente: ${escapeHtml(before)} · ` : ""}Propuesto: ${escapeHtml(after)}</li>`).join("");
      const operation = entry.tipo_operacion === "ELIMINACION_SOBRANTE" ? "Baja solicitada" :
        entry.tipo_operacion === CONTROL_REQUEST ? "Paso a Control solicitado" :
        entry.tipo_operacion?.startsWith("ALTA_") ? "Alta solicitada" : "Modificación";
      const branch = state.sucursalById.get(Number(entry.id_sucursal || current?.id_sucursal))?.sucursal;
      return `<details class="info-box"><summary><strong>${escapeHtml(description || entry.uid)}</strong> · ${escapeHtml(entry.cod_patrimonial || "")} · ${escapeHtml(operation)} · ${escapeHtml(branch || "")} · ${escapeHtml(when)}</summary>${details ? `<ul>${details}</ul>` : ""}</details>`;
    }).join("") || "<p>Este envío ya no figura como pendiente.</p>";
    document.getElementById("remoteChangesModal").classList.remove("hidden");
    document.getElementById("btnCloseRemoteChanges").focus();
  }

  function populateStaticSelects() {
    const estOpts = state.catalogos.estados.map((e) => `<option value="${escapeHtml(e)}">${escapeHtml(e)}</option>`).join("");
    document.getElementById("batchEstado").innerHTML = `<option value="">— Estado —</option>${estOpts}`;

    const sucOpts = state.catalogos.sucursales
      .map((s) => `<option value="${s.id_sucursal}">${escapeHtml(s.sucursal)} (${escapeHtml(s.localidad)})</option>`)
      .join("");
    document.getElementById("batchSucursal").innerHTML = `<option value="">— Cambiar Sucursal —</option>${sucOpts}`;
    refreshDynamicFilters();
    refreshBatchCascadeOptions();
  }

  const EMPTY_FILTER = "__EMPTY__";

  function getColFilterValue(it, key) {
    if (key === "responsable") return responsableVisible(it);
    if (key === "observaciones") {
      return String(it.observaciones_inventario ?? it.observaciones ?? "").trim();
    }
    return String(it[key] || "").trim();
  }

  function hasPendingChanges(item) {
    return Boolean(item._isModified || remotePending.has(item.uid));
  }

  function filterItemsExcluding(exclude = {}, items = getAllWorkingItems()) {
    const qTokens = exclude.search ? [] : normText(state.search).split(/\s+/).filter(Boolean);
    const activeSucId = state.activeSucursalId;
    const activeColKeys = Object.keys(state.colFilters || {}).filter(
      (k) => k !== exclude.colKey && Array.isArray(state.colFilters[k]) && state.colFilters[k].length > 0
    );

    return items
      .filter((it) => {
        if (!exclude.sucursal && activeSucId !== "ALL" && String(it.id_sucursal || "") !== String(activeSucId)) return false;
        if (!exclude.modified && state.filterModified && !hasPendingChanges(it)) return false;

        if (!exclude.pill) {
          if (state.activePill === "ACTIVO" && it.origen_tabla !== "ACTIVO") return false;
          if (state.activePill === "OBRA" && it.tipo_origen !== "OBRA EN CURSO") return false;
          if (state.activePill === "CONCILIACION" && it.sub_modulo !== "CONCILIACION") return false;
          if (state.activePill === "SOBRANTE" && it.sub_modulo !== "SOBRANTE") return false;
          if (state.activePill === "CONTROL" && it.sub_modulo !== "CONTROL") return false;
          if (state.activePill === "SIN_RESP") {
            const resp = normText(responsableVisible(it));
            if (resp && resp !== "SIN ASIGNAR" && resp !== "PENDIENTE DE UBICACION") return false;
          }
        }

        if (!exclude.unidad && state.filterUnidad) {
          const uNorm = normText(it.unidad);
          if (state.filterUnidad === EMPTY_FILTER ? uNorm !== "" : uNorm !== normText(state.filterUnidad)) return false;
        }
        if (!exclude.puesto && state.filterPuesto) {
          const pNorm = normText(it.puesto);
          if (state.filterPuesto === EMPTY_FILTER ? pNorm !== "" : pNorm !== normText(state.filterPuesto)) return false;
        }
        if (!exclude.estado && state.filterEstado) {
          const eNorm = normText(it.estado_activo);
          if (state.filterEstado === EMPTY_FILTER ? eNorm !== "" : eNorm !== normText(state.filterEstado)) return false;
        }

        for (let i = 0; i < activeColKeys.length; i++) {
          const ck = activeColKeys[i];
          if (!state.colFilters[ck].includes(getColFilterValue(it, ck))) return false;
        }

        if (qTokens.length > 0) {
          const blob = normText([
            it.cod_patrimonial, it.cod_patrimonial_anterior, it.denominacion, it.marca, it.modelo, it.numero_serie,
            it.color, it.placa, responsableVisible(it), it.responsable, it.unidad, it.puesto, it.sucursal,
            it.caracteristicas_accesorios
          ].join(" "));
          if (!qTokens.every((t) => blob.includes(t))) return false;
        }
        return true;
      });
  }

  function closeColFilterPopover() {
    const pop = document.getElementById("excel-col-filter-popover");
    if (pop) pop.classList.add("hidden");
    state.activeColPopoverKey = null;
  }

  function updateColFilterIndicators() {
    let activeColCount = 0;
    document.querySelectorAll(".th-filter-btn").forEach((btn) => {
      const k = btn.dataset.colfilter;
      const sel = state.colFilters[k] || [];
      const badge = btn.querySelector(".th-filter-badge");
      if (sel.length > 0) {
        activeColCount += 1;
        btn.classList.add("active");
        if (badge) {
          badge.textContent = String(sel.length);
          badge.classList.remove("hidden");
        }
      } else {
        btn.classList.remove("active");
        if (badge) badge.classList.add("hidden");
      }
    });
    const resetBtn = document.getElementById("btnResetFilters");
    if (resetBtn) {
      resetBtn.textContent = activeColCount > 0 ? `Limpiar Filtros (${activeColCount} col.)` : "Limpiar Filtros";
    }
  }

  function openColFilterPopover(colKey, labelText, triggerEl) {
    const pop = document.getElementById("excel-col-filter-popover");
    if (!pop) return;
    if (state.activeColPopoverKey === colKey && !pop.classList.contains("hidden")) {
      closeColFilterPopover();
      return;
    }
    state.activeColPopoverKey = colKey;

    const cascadeData = filterItemsExcluding({ colKey });
    const valueCounts = new Map();
    cascadeData.forEach((it) => {
      const v = getColFilterValue(it, colKey);
      valueCounts.set(v, (valueCounts.get(v) || 0) + 1);
    });

    const activeSet = new Set(state.colFilters[colKey] || []);
    const sortLevel = state.sortLevels.find(({ key }) => key === colKey);
    const allUniqueVals = Array.from(valueCounts.keys()).sort((a, b) => {
      const aSel = activeSet.has(a);
      const bSel = activeSet.has(b);
      if (aSel !== bSel) return aSel ? -1 : 1;
      if (colKey === "estado") return compareEstado(a, b);
      return a.localeCompare(b, "es", { numeric: true, sensitivity: "base" });
    });

    let draftSelected = new Set(state.colFilters[colKey] || []);
    let searchQ = "";

    pop.innerHTML = `
      <div class="col-pop-hdr">
        <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(labelText)}</span>
        <div style="display:flex; align-items:center; gap:6px; shrink:0;">
          <span id="ecf-hdr-badge" style="font-size:10px; background:rgba(255,255,255,0.22); padding:1px 6px; border-radius:999px;"></span>
          <button type="button" id="ecf-close" style="background:transparent; border:none; color:#fff; font-weight:800; cursor:pointer; font-size:12px;">✕</button>
        </div>
      </div>
      <div class="col-pop-sort">
        <button type="button" id="ecf-sort-asc" class="${sortLevel?.direction === "asc" ? "active" : ""}">↑ A → Z</button>
        <button type="button" id="ecf-sort-desc" class="${sortLevel?.direction === "desc" ? "active" : ""}">↓ Z → A</button>
      </div>
      <div class="col-pop-search">
        <input type="text" id="ecf-search" placeholder="Buscar valor... (Enter para aplicar)" />
      </div>
      <div class="col-pop-master">
        <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
          <input type="checkbox" id="ecf-select-all" />
          <span>(Seleccionar todo)</span>
        </label>
        <span id="ecf-count-lbl" style="font-family:monospace; font-size:10px; color:#64748b;"></span>
      </div>
      <div id="ecf-list" class="col-pop-list"></div>
      <div class="col-pop-ftr">
        <button type="button" id="ecf-clear" class="pg-btn">Limpiar</button>
        <div style="display:flex; gap:6px;">
          <button type="button" id="ecf-cancel" class="pg-btn">Cancelar</button>
          <button type="button" id="ecf-apply" class="btn btn-primary" style="padding:5px 12px;">Aceptar</button>
        </div>
      </div>
    `;

    const listEl = pop.querySelector("#ecf-list");
    const searchEl = pop.querySelector("#ecf-search");
    const selectAllEl = pop.querySelector("#ecf-select-all");
    const countLbl = pop.querySelector("#ecf-count-lbl");
    const hdrBadge = pop.querySelector("#ecf-hdr-badge");

    const getVisibleVals = () => {
      const tokens = normText(searchQ).split(/\s+/).filter(Boolean);
      if (tokens.length === 0) return allUniqueVals;
      return allUniqueVals.filter((v) => {
        const vn = normText(v || "(Vacío)");
        return tokens.every((t) => vn.includes(t));
      });
    };

    const syncMaster = () => {
      const vis = getVisibleVals();
      const selCount = vis.filter((v) => draftSelected.has(v)).length;
      selectAllEl.checked = vis.length > 0 && selCount === vis.length;
      selectAllEl.indeterminate = selCount > 0 && selCount < vis.length;
      countLbl.textContent = `${vis.length} valor(es)`;
      hdrBadge.textContent = draftSelected.size > 0 ? `${draftSelected.size} sel.` : "Todos";
    };

    const applyAndClose = () => {
      const vis = getVisibleVals();
      if (draftSelected.size > 0) {
        if (!searchQ.trim() && draftSelected.size === allUniqueVals.length) {
          delete state.colFilters[colKey];
        } else {
          state.colFilters[colKey] = Array.from(draftSelected);
        }
      } else if (searchQ.trim() !== "") {
        if (vis.length > 0 && vis.length < allUniqueVals.length) {
          state.colFilters[colKey] = vis;
        } else if (vis.length === 0) {
          state.colFilters[colKey] = ["__SIN_COINCIDENCIAS__"];
        } else {
          delete state.colFilters[colKey];
        }
      } else {
        delete state.colFilters[colKey];
      }
      closeColFilterPopover();
      refreshDynamicFilters();
      updateColFilterIndicators();
      renderTable();
    };

    const renderList = () => {
      const vis = getVisibleVals();
      listEl.innerHTML = "";
      if (vis.length === 0) {
        listEl.innerHTML = `<div style="padding:16px; text-align:center; color:#94a3b8; font-style:italic; font-size:11px;">No hay coincidencias</div>`;
        syncMaster();
        return;
      }
      const frag = document.createDocumentFragment();
      vis.slice(0, 400).forEach((val) => {
        const row = document.createElement("div");
        row.className = "col-pop-row";

        const lbl = document.createElement("label");
        const chk = document.createElement("input");
        chk.type = "checkbox";
        chk.checked = draftSelected.has(val);
        chk.addEventListener("change", () => {
          if (chk.checked) draftSelected.add(val);
          else draftSelected.delete(val);
          syncMaster();
        });
        const span = document.createElement("span");
        span.className = "col-pop-val";
        span.textContent = val || "(Vacío)";
        span.title = val || "(Vacío)";
        if (!val) span.style.color = "#94a3b8";
        lbl.appendChild(chk);
        lbl.appendChild(span);

        const right = document.createElement("div");
        right.style.cssText = "display:flex; align-items:center; gap:4px; shrink:0;";

        const soloBtn = document.createElement("button");
        soloBtn.type = "button";
        soloBtn.className = "col-pop-solo";
        soloBtn.textContent = "Solo";
        soloBtn.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          state.colFilters[colKey] = [val];
          closeColFilterPopover();
          refreshDynamicFilters();
          updateColFilterIndicators();
          renderTable();
        });

        const cnt = document.createElement("span");
        cnt.className = "col-pop-cnt";
        cnt.textContent = String(valueCounts.get(val) || 0);

        right.appendChild(soloBtn);
        right.appendChild(cnt);
        row.appendChild(lbl);
        row.appendChild(right);
        frag.appendChild(row);
      });
      if (vis.length > 400) {
        const more = document.createElement("div");
        more.style.cssText = "padding:6px; text-align:center; font-size:10px; color:#64748b;";
        more.textContent = `Mostrando primeros 400 de ${vis.length}. Usa el buscador para filtrar.`;
        frag.appendChild(more);
      }
      listEl.appendChild(frag);
      syncMaster();
    };

    renderList();

    pop.classList.remove("hidden");
    const rect = triggerEl.getBoundingClientRect();
    const popW = 285;
    const popH = pop.offsetHeight || 360;
    const left = Math.min(Math.max(8, rect.left - 120), window.innerWidth - popW - 8);
    const top = rect.bottom + 6 + popH > window.innerHeight ? Math.max(8, rect.top - popH - 6) : rect.bottom + 6;
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;

    searchEl.focus();
    searchEl.addEventListener("input", (ev) => { searchQ = ev.target.value; renderList(); });
    searchEl.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") { ev.preventDefault(); applyAndClose(); }
      else if (ev.key === "Escape") closeColFilterPopover();
    });
    selectAllEl.addEventListener("change", () => {
      const vis = getVisibleVals();
      if (selectAllEl.checked) vis.forEach((v) => draftSelected.add(v));
      else vis.forEach((v) => draftSelected.delete(v));
      renderList();
    });
    pop.querySelector("#ecf-sort-asc").addEventListener("click", () => {
      state.sortLevels = [{ key: colKey, direction: "asc" }];
      updateSortHeaderIndicators();
      closeColFilterPopover();
      renderTable();
    });
    pop.querySelector("#ecf-sort-desc").addEventListener("click", () => {
      state.sortLevels = [{ key: colKey, direction: "desc" }];
      updateSortHeaderIndicators();
      closeColFilterPopover();
      renderTable();
    });
    pop.querySelector("#ecf-clear").addEventListener("click", () => {
      delete state.colFilters[colKey];
      closeColFilterPopover();
      refreshDynamicFilters();
      updateColFilterIndicators();
      renderTable();
    });
    pop.querySelector("#ecf-cancel").addEventListener("click", closeColFilterPopover);
    pop.querySelector("#ecf-close").addEventListener("click", closeColFilterPopover);
    pop.querySelector("#ecf-apply").addEventListener("click", applyAndClose);
  }

  function compareEstado(a, b) {
    const idxA = ESTADOS_INVENTARIO.indexOf(normText(a));
    const idxB = ESTADOS_INVENTARIO.indexOf(normText(b));
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    return String(a).localeCompare(String(b), "es", { numeric: true, sensitivity: "base" });
  }

  function buildDynamicSelect(selectEl, items, getValue, allLabel, emptyLabel, currentVal, customSort = null) {
    const counts = new Map();
    let emptyCount = 0;

    items.forEach((it) => {
      const raw = String(getValue(it) || "").trim();
      const key = normText(raw);
      if (!key) {
        emptyCount += 1;
        return;
      }
      const existing = counts.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(key, { value: raw, label: raw, count: 1 });
      }
    });

    let nextVal = currentVal || "";
    if (nextVal === EMPTY_FILTER) {
      if (emptyCount === 0 && !state.filterModified) nextVal = "";
    } else if (nextVal) {
      const currNorm = normText(nextVal);
      const option = counts.get(currNorm);
      if (option) nextVal = option.value;
      else if (state.filterModified) counts.set(currNorm, { value: nextVal, label: nextVal, count: 0 });
      else nextVal = "";
    }

    const sorted = Array.from(counts.values()).sort((a, b) =>
      customSort ? customSort(a.label, b.label) : a.label.localeCompare(b.label, "es", { numeric: true, sensitivity: "base" })
    );

    const opts = [`<option value="">${escapeHtml(allLabel)} (${items.length})</option>`]
      .concat(
        sorted.map(
          (entry) =>
            `<option value="${escapeHtml(entry.value)}" ${entry.value === nextVal ? "selected" : ""}>${escapeHtml(entry.label)} (${entry.count})</option>`
        )
      );
    if (emptyCount > 0 || nextVal === EMPTY_FILTER) {
      opts.push(
        `<option value="${EMPTY_FILTER}" ${nextVal === EMPTY_FILTER ? "selected" : ""}>${escapeHtml(emptyLabel)} (${emptyCount})</option>`
      );
    }
    selectEl.innerHTML = opts.join("");
    return nextVal;
  }

  function refreshDynamicFilters() {
    // 1. Unidad Orgánica (según sucursal, búsqueda, píldora y estado)
    const unidadItems = filterItemsExcluding({ unidad: true, puesto: true });
    state.filterUnidad = buildDynamicSelect(
      document.getElementById("filterUnidad"),
      unidadItems,
      (it) => it.unidad,
      "Todas las Unidades Orgánicas",
      "(Sin Unidad Orgánica)",
      state.filterUnidad
    );

    // 2. Puesto (en cascada tras unidad)
    const puestoItems = filterItemsExcluding({ puesto: true });
    state.filterPuesto = buildDynamicSelect(
      document.getElementById("filterPuesto"),
      puestoItems,
      (it) => it.puesto,
      "Todos los Puestos",
      "(Sin Puesto)",
      state.filterPuesto
    );

    // 3. Estado real en la tabla filtrada (orden fijo: BUENO, REGULAR, MALO, PARA BAJA, BAJA, FALTANTE)
    const estadoItems = filterItemsExcluding({ estado: true });
    state.filterEstado = buildDynamicSelect(
      document.getElementById("filterEstado"),
      estadoItems,
      (it) => it.estado_activo,
      "Todos los Estados",
      "(Sin Estado)",
      state.filterEstado,
      compareEstado
    );

    // 4. Píldoras rápidas con conteos reales de la vista actual
    const pillItems = filterItemsExcluding({ pill: true });
    const pillCounts = {
      ALL: pillItems.length,
      ACTIVO: 0,
      OBRA: 0,
      CONCILIACION: 0,
      SOBRANTE: 0,
      CONTROL: 0,
      SIN_RESP: 0,
    };
    pillItems.forEach((it) => {
      if (it.origen_tabla === "ACTIVO") pillCounts.ACTIVO += 1;
      if (it.tipo_origen === "OBRA EN CURSO") pillCounts.OBRA += 1;
      if (it.sub_modulo === "CONCILIACION") pillCounts.CONCILIACION += 1;
      if (it.sub_modulo === "SOBRANTE") pillCounts.SOBRANTE += 1;
      if (it.sub_modulo === "CONTROL") pillCounts.CONTROL += 1;
      const resp = normText(responsableVisible(it));
      if (!resp || resp === "SIN ASIGNAR" || resp === "PENDIENTE DE UBICACION") pillCounts.SIN_RESP += 1;
    });

    document.querySelectorAll("#quickPills .q-pill[data-pill]").forEach((btn) => {
      const key = btn.dataset.pill;
      btn.classList.toggle("active", key === state.activePill);
      const cnt = pillCounts[key] ?? 0;
      const cntSpan = btn.querySelector(".q-pill-cnt");
      if (cntSpan) cntSpan.textContent = `(${cnt})`;
      btn.disabled = cnt === 0 && key !== "ALL" && state.activePill !== key;
    });
    const modCount = filterItemsExcluding({ modified: true }).filter(hasPendingChanges).length;
    document.getElementById("modPillCount").textContent = `(${modCount})`;
    const modifiedButton = document.getElementById("filterModificados");
    modifiedButton.setAttribute("aria-pressed", String(state.filterModified));
    modifiedButton.classList.toggle("active", state.filterModified);
  }

  function refreshBatchCascadeOptions() {
    const sucVal = document.getElementById("batchSucursal").value;
    const ctx = sucVal ? getContextForSucursal(sucVal) : (state.activeSucursalId !== "ALL" ? getContextForSucursal(state.activeSucursalId) : null);
    const bUni = document.getElementById("batchUnidad");
    const prevU = bUni.value;
    const unidades = getUnidadesForContext(ctx);
    const nextU = unidades.includes(prevU) ? prevU : "";
    bUni.innerHTML = `<option value="">— Unidad Orgánica —</option>` +
      unidades.map((u) => `<option value="${escapeHtml(u)}" ${u === nextU ? "selected" : ""}>${escapeHtml(u)}</option>`).join("");

    const bPst = document.getElementById("batchPuesto");
    const prevP = bPst.value;
    const puestos = getPuestosFor(ctx, nextU || null);
    bPst.innerHTML = `<option value="">— Puesto —</option>` +
      puestos.map((p) => `<option value="${p.puesto_id}" ${String(p.puesto_id) === String(prevP) ? "selected" : ""}>${nextU ? escapeHtml(p.puesto) : `${escapeHtml(p.departamento)} · ${escapeHtml(p.puesto)}`}</option>`).join("");
  }

  // ── Filtrado, Ordenamiento Jerárquico y Conteos ────────────────────────────
  function cmpText(a, b, emptyLast = true) {
    const sa = String(a || "").trim();
    const sb = String(b || "").trim();
    if (emptyLast) {
      const ea = !sa || sa === "—" || sa.toUpperCase() === "SIN ASIGNAR";
      const eb = !sb || sb === "—" || sb.toUpperCase() === "SIN ASIGNAR";
      if (ea && !eb) return 1;
      if (!ea && eb) return -1;
      if (ea && eb) return 0;
    }
    return sa.localeCompare(sb, "es", { numeric: true, sensitivity: "base" });
  }

  function compareJerarquico(a, b) {
    return (
      cmpText(a.sucursal, b.sucursal) ||
      cmpText(a.unidad, b.unidad) ||
      cmpText(a.puesto, b.puesto) ||
      cmpText(responsableVisible(a), responsableVisible(b)) ||
      compareClasificacion(a, b) ||
      cmpText(a.cod_patrimonial, b.cod_patrimonial)
    );
  }

  function compareClasificacion(a, b) {
    return cmpText(a.categoria, b.categoria) ||
      cmpText(a.subcategoria, b.subcategoria) ||
      cmpText(a.denominacion, b.denominacion);
  }

  function sortItems(list) {
    const arr = [...list];
    if (state.sortLevels.length) {
      arr.sort((a, b) => {
        for (const { key, direction } of state.sortLevels) {
          const result = cmpText(getColFilterValue(a, key), getColFilterValue(b, key));
          if (result !== 0) return direction === "desc" ? -result : result;
        }
        return state.sortLevels.length === 1 ? compareJerarquico(a, b) : 0;
      });
      return arr;
    }

    switch (state.sortMode) {
      case "UNIDAD_PUESTO":
        arr.sort((a, b) =>
          cmpText(a.unidad, b.unidad) ||
          cmpText(a.puesto, b.puesto) ||
          compareClasificacion(a, b) ||
          cmpText(a.cod_patrimonial, b.cod_patrimonial)
        );
        break;
      case "RESPONSABLE":
        arr.sort((a, b) =>
          cmpText(responsableVisible(a), responsableVisible(b)) ||
          cmpText(a.puesto, b.puesto) ||
          compareClasificacion(a, b)
        );
        break;
      case "CODIGO_ASC":
        arr.sort((a, b) => cmpText(a.cod_patrimonial, b.cod_patrimonial));
        break;
      case "CODIGO_DESC":
        arr.sort((a, b) => -cmpText(a.cod_patrimonial, b.cod_patrimonial));
        break;
      case "DENOMINACION":
        arr.sort((a, b) => cmpText(a.denominacion, b.denominacion) || compareJerarquico(a, b));
        break;
      case "CLASIFICACION":
        arr.sort((a, b) => compareClasificacion(a, b) || cmpText(a.cod_patrimonial, b.cod_patrimonial));
        break;
      case "ESTADO":
        arr.sort((a, b) => cmpText(a.estado_activo, b.estado_activo) || compareJerarquico(a, b));
        break;
      case "MODIFICADOS":
        arr.sort((a, b) => Number(hasPendingChanges(b)) - Number(hasPendingChanges(a)) || compareJerarquico(a, b));
        break;
      case "JERARQUICO":
      default:
        arr.sort(compareJerarquico);
        break;
    }
    return arr;
  }

  function updateSortHeaderIndicators() {
    document.getElementById("sortSelect").value = state.sortLevels.length ? "PERSONALIZADO" : state.sortMode;
    const button = document.getElementById("btnCustomSort");
    button.textContent = state.sortLevels.length ? `Orden personalizado (${state.sortLevels.length})` : "Orden personalizado";
    document.querySelectorAll("thead th.sortable-th").forEach((th) => {
      const ind = th.querySelector(".sort-ind");
      if (!ind) return;
      const priority = state.sortLevels.findIndex(({ key }) => key === th.dataset.sort);
      const level = state.sortLevels[priority];
      ind.textContent = level ? (level.direction === "asc" ? "▲" : "▼") +
        (state.sortLevels.length > 1 ? ` ${priority + 1}` : "") : "";
    });
  }

  function getFilteredItems() {
    return sortItems(filterItemsExcluding());
  }

  // ── Mutación de Borradores ─────────────────────────────────────────────────
  function normalizedDraftValue(key, value) {
    if (key === "verificado") return Boolean(value);
    if (key === "responsable" && normText(value) === "SIN ASIGNAR") return "";
    return String(value ?? "").trim();
  }

  function draftFieldValue(item, field) {
    if (field === "verificado") return item.verificado ?? false;
    if (field === "observaciones_inventario") return item.observaciones_inventario ?? item.observaciones ?? "";
    return item[field] ?? "";
  }

  function draftIdentity(base) {
    return {
      uid: base.uid, origen_tabla: base.origen_tabla, id_regularizacion: base.id_regularizacion || null,
      cod_patrimonial: base.cod_patrimonial, sucursal_original: base.sucursal || "",
    };
  }

  function updateField(uid, fieldUpdates) {
    if (state.deletions[uid]) return;
    const newIdx = state.newItems.findIndex((x) => x.uid === uid);
    if (newIdx !== -1) {
      if (Object.entries(fieldUpdates).every(([key, value]) =>
        normalizedDraftValue(key, state.newItems[newIdx][key]) === normalizedDraftValue(key, value))) return;
      const target = { ...state.newItems[newIdx], ...fieldUpdates, updated_at: new Date().toISOString() };
      const chSet = new Set(target._changedFields || []);
      Object.keys(fieldUpdates).forEach((k) => {
        if (!["updated_at", "_changedFields", "_isNew", "_isModified"].includes(k)) chSet.add(k);
      });
      target._changedFields = Array.from(chSet);
      state.newItems[newIdx] = target;
      persistDrafts();
      renderHeaderAndTabs();
      renderBatchBar();

      return;
    }

    const base = state.items.find((x) => x.uid === uid);
    if (!base || isPreviousInventoryRecord(base)) return;
    const original = sharedItem(base);
    const editing = editableDraft(uid);
    const prevDraft = editing || draftIdentity(base);

    const nextDraft = { ...prevDraft };
    const previousValues = { ...prevDraft.valores_base };
    for (const key of EDITABLE_FIELDS) {
      if (!Object.hasOwn(fieldUpdates, key)) continue;
      const before = draftFieldValue(original, key);
      const current = Object.hasOwn(nextDraft, key) ? nextDraft[key] : before;
      const after = fieldUpdates[key];
      if (normalizedDraftValue(key, current) === normalizedDraftValue(key, after)) continue;
      if (normalizedDraftValue(key, before) === normalizedDraftValue(key, after)) {
        delete nextDraft[key];
        delete previousValues[key];
      } else {
        if (!Object.hasOwn(nextDraft, key)) previousValues[key] = before;
        nextDraft[key] = after;
      }
    }
    const changedFields = EDITABLE_FIELDS.filter((key) => Object.hasOwn(nextDraft, key));
    if (changedFields.length === 0 && !nextDraft.solicitar_control) {
      if (!editing) return;
      delete state.drafts[uid];
    } else {
      nextDraft.campos_modificados = changedFields;
      if (Object.keys(previousValues).length) nextDraft.valores_base = previousValues;
      else delete nextDraft.valores_base;
      if (revisionText(nextDraft) !== revisionText(prevDraft)) nextDraft.updated_at = new Date().toISOString();
      state.drafts[uid] = nextDraft;
    }
    persistDrafts();
    renderHeaderAndTabs();
    renderBatchBar();

  }

  function revertItem(uid) {
    if (state.drafts[uid]) {
      delete state.drafts[uid];
      persistDrafts();
      renderAll(true);
      showToast(sentDrafts[uid] || remotePending.has(uid)
        ? "Borrador local descartado. El envío sigue pendiente de revisión en Activos Fijos."
        : "Registro restaurado a su valor original.");
    }
  }

  function deleteNewItem(uid) {
    const idx = state.newItems.findIndex((x) => x.uid === uid);
    if (idx === -1) return;
    state.newItems.splice(idx, 1);
    state.selectedUids.delete(uid);
    persistDrafts();
    renderAll();
    showToast("Bien nuevo eliminado del borrador.");
  }

  function isSobranteDeletable(item) {
    return Boolean(
      item &&
      item.origen_tabla === "REGULARIZACION" &&
      normText(item.sub_modulo) === "SOBRANTE" &&
      item.id_regularizacion !== undefined &&
      item.id_regularizacion !== null
    );
  }

  function hasControlRequest(uid) {
    return Boolean(state.drafts[uid]?.solicitar_control ||
      remoteProposals.get(uid)?.some(({ entry }) => entry.tipo_operacion === CONTROL_REQUEST));
  }

  function canRequestControl(item) {
    if (!isSobranteDeletable(item) && !(item?._isNew && item.sub_modulo === "SOBRANTE")) return false;
    const draft = state.drafts[item.uid];
    const sent = item._isNew ? sentDrafts[item.uid] : draft && !editableDraft(item.uid);
    return !state.deletions[item.uid] && !sent && !remotePending.has(item.uid);
  }

  function requestControl(uid) {
    const item = findWorkingItemByUid(uid);
    if (!canRequestControl(item)) return;
    if (item._isNew) {
      updateField(uid, { sub_modulo: "CONTROL", tipo_origen: "NUEVO BIEN CONTROL" });
      if (state.activePill === "SOBRANTE") state.activePill = "CONTROL";
      showToast("Borrador cambiado a Bien de Control.");
    } else {
      const draft = editableDraft(uid) || draftIdentity(item);
      state.drafts[uid] = {
        ...draft, solicitar_control: true, campos_modificados: draft.campos_modificados || [],
        updated_at: new Date().toISOString(),
      };
      persistDrafts();
      showToast("Solicitud guardada. Envíala para que Patrimonio asigne el código CON.");
    }
    renderAll();
  }

  function cancelControlRequest(uid) {
    const draft = editableDraft(uid);
    if (!draft?.solicitar_control) return;
    if (draft.campos_modificados?.length) {
      const { solicitar_control, ...remaining } = draft;
      state.drafts[uid] = { ...remaining, updated_at: new Date().toISOString() };
    } else {
      delete state.drafts[uid];
    }
    persistDrafts();
    renderAll();
    showToast("Solicitud de Control retirada del borrador.");
  }

  function queueSobranteDeletion(uid) {
    const base = state.items.find((x) => x.uid === uid);
    if (!isSobranteDeletable(base)) {
      showToast("Solo se pueden eliminar registros de Sobrantes.");
      return;
    }
    if (hasControlRequest(uid)) {
      showToast("La ficha tiene una solicitud para pasar a Control.");
      return;
    }

    delete state.drafts[uid];
    state.deletions[uid] = {
      uid: base.uid,
      origen_tabla: "REGULARIZACION",
      sub_modulo: "SOBRANTE",
      id_regularizacion: base.id_regularizacion,
      cod_patrimonial: base.cod_patrimonial,
      denominacion: base.denominacion || "",
      deleted_at: new Date().toISOString(),
    };
    state.selectedUids.delete(uid);
    persistDrafts();
    renderAll(true);

    showToast("Sobrante marcado para eliminación. Falta sincronizar y aprobar en Activos Fijos.");
  }

  function cancelSobranteDeletion(uid) {
    if (!state.deletions[uid]) return;
    delete state.deletions[uid];
    persistDrafts();
    renderAll(true);
    showToast("Eliminación de sobrante cancelada.");
  }

  // ── Renderizado ────────────────────────────────────────────────────────────
  function renderHeaderAndTabs() {
    const allDrafts = Object.values(state.drafts);
    const allNew = state.newItems;
    const allDeletions = Object.values(state.deletions);
    const totalMod = allDrafts.length + allNew.length + allDeletions.length;
    const localUids = new Set([...allDrafts, ...allNew, ...allDeletions].map((row) => row.uid));
    const queuedOnly = Array.from(remotePending).filter(([uid]) => !localUids.has(uid));
    const branchModCount = (sucId) => {
      if (sucId === "ALL") return totalMod;
      const editCnt = state.items.reduce((acc, base) => {
        const d = state.drafts[base.uid];
        if (!d) return acc;
        const effSuc = d.id_sucursal !== undefined ? d.id_sucursal : sharedItem(base).id_sucursal;
        const original = state.sucursalById.get(Number(sucId))?.sucursal;
        if (String(effSuc) === String(sucId) || String(base.id_sucursal) === String(sucId) ||
            (original && normText(d.sucursal_original) === normText(original))) return acc + 1;
        return acc;
      }, 0);
      const newCnt = allNew.reduce((acc, n) => {
        if (String(n.id_sucursal || "") === String(sucId)) return acc + 1;
        return acc;
      }, 0);
      const delCnt = allDeletions.reduce((acc, d) => {
        const base = state.items.find((it) => it.uid === d.uid);
        return base && String(base.id_sucursal || "") === String(sucId) ? acc + 1 : acc;
      }, 0);
      const remoteCount = queuedOnly.filter(([, branches]) => branches.has(String(sucId))).length;
      return editCnt + newCnt + delCnt + remoteCount;
    };

    document.getElementById("btnClearDraft").classList.toggle("hidden", totalMod === 0);

    const hasToken = Boolean(getGhToken());
    const tokBtn = document.getElementById("btnTokenConfig");
    if (tokBtn) {
      tokBtn.textContent = hasToken ? "🟢 GitHub Conectado" : "🔑 Token GitHub";
      tokBtn.style.background = hasToken ? "rgba(16, 185, 129, 0.28)" : "rgba(255,255,255,0.12)";
    }
    const pushBtn = document.getElementById("btnPushGithub");
    if (pushBtn) {
      const count = unsentChanges(buildChangesPayload(true)).length;
      pushBtn.classList.toggle("hidden", count === 0);
      pushBtn.disabled = sendingChanges;
      pushBtn.textContent = `Enviar cambios (${count})`;
    }

    const banner = document.getElementById("pendingChangesBanner");
    if (banner) {
      const count = unsentChanges(buildChangesPayload(false)).length;
      banner.classList.toggle("hidden", count === 0);
      if (count) {
        document.getElementById("pendingBannerTitle").textContent = `${count} cambio(s) por enviar`;
        document.getElementById("pendingBannerSub").textContent = hasToken
          ? "Guardados en este navegador. Envía los cambios para que Patrimonio los revise."
          : "Guardados en este navegador. Conecta GitHub para enviarlos.";
      }
    }

    const workingItems = getAllWorkingItems();
    const sucCounts = new Map();
    workingItems.forEach((eff) => {
      const sid = String(eff.id_sucursal || "");
      sucCounts.set(sid, (sucCounts.get(sid) || 0) + 1);
    });

    const tabsHtml = [
      `<button type="button" class="suc-tab ${state.activeSucursalId === "ALL" ? "active" : ""}" data-suc="ALL">
        <span>TODAS LAS SUCURSALES</span>
        <span class="suc-count">${workingItems.length}</span>
        ${totalMod + queuedOnly.length > 0 ? `<span class="suc-mod-badge">✏️ ${totalMod + queuedOnly.length}</span>` : ""}
      </button>`,
      ...state.catalogos.sucursales.map((s) => {
        const sid = String(s.id_sucursal);
        const cnt = sucCounts.get(sid) || 0;
        const mCnt = branchModCount(sid);
        return `<button type="button" class="suc-tab ${state.activeSucursalId === sid ? "active" : ""}" data-suc="${sid}">
          <span>${escapeHtml(s.sucursal)}</span>
          <span class="suc-count">${cnt}</span>
          ${mCnt > 0 ? `<span class="suc-mod-badge">✏️ ${mCnt}</span>` : ""}
        </button>`;
      }),
    ].join("");
    document.getElementById("sucursalTabs").innerHTML = tabsHtml;
  }

  function renderBatchBar() {
    const bar = document.getElementById("batchBar");
    const cnt = state.selectedUids.size;
    bar.classList.toggle("hidden", cnt === 0);
    if (cnt > 0) {
      document.getElementById("batchCountLabel").textContent = `${cnt} bien(es) seleccionado(s)`;
    }
  }

  function createRowOptionBuilders() {
    const sucOptionsCache = new Map();
    const buildSucOpts = (currId) => {
      const key = String(currId || "");
      if (!sucOptionsCache.has(key)) {
        const opts = [`<option value="">— Seleccionar —</option>`].concat(
          state.catalogos.sucursales.map(
            (s) => `<option value="${s.id_sucursal}" ${String(s.id_sucursal) === key ? "selected" : ""}>${escapeHtml(s.sucursal)}</option>`
          )
        ).join("");
        sucOptionsCache.set(key, opts);
      }
      return sucOptionsCache.get(key);
    };

    const estOptionsCache = new Map();
    const buildEstOpts = (currEst) => {
      const key = normText(currEst);
      if (!estOptionsCache.has(key)) {
        const list = [...state.catalogos.estados];
        if (key && !list.includes(key)) list.push(key);
        estOptionsCache.set(
          key,
          list.map((e) => `<option value="${escapeHtml(e)}" ${normText(e) === key ? "selected" : ""}>${escapeHtml(e)}</option>`).join("")
        );
      }
      return estOptionsCache.get(key);
    };

    return { buildSucOpts, buildEstOpts };
  }

  let cachedOptionBuilders = null;
  function getOptionBuilders() {
    if (!cachedOptionBuilders) cachedOptionBuilders = createRowOptionBuilders();
    return cachedOptionBuilders;
  }

  function renderRowHtml(it, buildSucOpts, buildEstOpts, index) {
    const isNew = Boolean(it._isNew);
    const isPendingDeletion = Boolean(it._isPendingDeletion);
    const previousInventory = isPreviousInventoryRecord(it);
    const locked = isPendingDeletion || previousInventory ? "disabled" : "";
    const draft = editableDraft(it.uid);
    const controlRequested = it.sub_modulo === "SOBRANTE" && hasControlRequest(it.uid);
    const chSet = new Set(it._changedFields || []);
    const isSelected = state.selectedUids.has(it.uid);

    const ctx = getContextForSucursal(it.id_sucursal);
    const unidades = getUnidadesForContext(ctx);
    const currUni = (it.unidad || "").trim();
    const unitList = currUni && !unidades.includes(currUni) ? [currUni, ...unidades] : unidades;
    const puestos = currUni ? getPuestosFor(ctx, currUni) : [];
    const puestoRegistradoFueraCatalogo = it.puesto && !puestos.some((p) => String(p.puesto_id) === String(it.puesto_id || ""));

    let originClass = "origin-ACTIVO";
    if (isNew) originClass = "origin-NUEVO";
    else if (it.tipo_origen === "OBRA EN CURSO") originClass = "origin-OBRA";
    else if (it.sub_modulo === "CONCILIACION") originClass = "origin-CONC";
    else if (it.sub_modulo === "SOBRANTE") originClass = "origin-SOB";
    else if (it.sub_modulo === "FALTANTE" || it.estado_activo === "FALTANTE") originClass = "origin-FALT";

    const obsFieldKey = "observaciones_inventario";
    const obsValue = it.observaciones_inventario ?? it.observaciones ?? "";

    const respNorm = normText(it.responsable);
    const respValid = !respNorm || respNorm === "SIN ASIGNAR" || respNorm === "PENDIENTE DE UBICACION" || state.personalLookup.has(respNorm);
    const estClass = getEstadoSelectClass(it.estado_activo);

    return `
      <tr data-uid="${escapeHtml(it.uid)}" class="${isPendingDeletion ? "row-pending-delete" : (isNew ? "row-new" : (draft ? "row-modified" : ""))} ${isSelected ? "row-selected" : ""}">
        <td style="text-align:center; font-weight:700; color:#475569;">${index + 1}</td>
        <td style="text-align:center;">
          <input type="checkbox" class="row-check" data-uid="${escapeHtml(it.uid)}" ${isSelected ? "checked" : ""} ${locked} />
        </td>
        <td>
          <span class="code-badge">${escapeHtml(it.cod_patrimonial)}</span><br/>
          <span class="origin-tag ${originClass}"${previousInventory ? ' title="Edición disponible en APP Activos Fijos"' : ""}>${escapeHtml(it.tipo_origen || it.origen_tabla)}</span>
          ${it.cod_patrimonial_anterior ? `<div class="ingreso-fecha">Antes: ${escapeHtml(it.cod_patrimonial_anterior)}</div>` : ""}
          <div class="ingreso-fecha">Ingreso: ${formatFechaIngreso(it.fecha_ingreso)}</div>
          ${isPendingDeletion
            ? `<div><span class="mod-tag" style="background:#fee2e2; color:#b91c1c; border-color:#fca5a5;">ELIMINACIÓN PENDIENTE</span> <button type="button" class="undo-btn" data-cancel-delete="${escapeHtml(it.uid)}" title="Cancelar eliminación">↺ Cancelar</button></div>`
            : isNew
            ? `<div><span class="mod-tag" style="background:#c7d2fe; color:#312e81; border-color:#818cf8;">NUEVO</span> <button type="button" class="undo-btn" data-delnew="${escapeHtml(it.uid)}" title="Eliminar este registro nuevo">🗑 Eliminar</button></div>`
            : (draft && (!draft.solicitar_control || draft.campos_modificados?.length)
              ? `<div><span class="mod-tag">MODIFICADO</span> <button type="button" class="undo-btn" data-undo="${escapeHtml(it.uid)}" title="Deshacer cambios de esta fila">↺</button></div>`
              : ""
            )}
          ${controlRequested
            ? `<div><span class="mod-tag">${draft?.solicitar_control ? "CONTROL EN BORRADOR" : "CONTROL SOLICITADO"}</span>
              ${draft?.solicitar_control ? `<button type="button" class="undo-btn" data-cancel-control="${escapeHtml(it.uid)}">Retirar solicitud</button>` : ""}</div>`
            : canRequestControl(it) ? `<div><button type="button" class="undo-btn" data-request-control="${escapeHtml(it.uid)}">${isNew ? "Cambiar a Control" : "Solicitar pasar a Control"}</button></div>` : ""}
          ${!isPendingDeletion && !controlRequested && isSobranteDeletable(it)
            ? `<div><button type="button" class="undo-btn" data-delete-sobrante="${escapeHtml(it.uid)}" title="Solicitar eliminación de este sobrante">🗑 Eliminar sobrante</button></div>`
            : ""}
        </td>
        <td>
          <div style="font-weight:800; color:#0f172a; line-height:1.28;">${escapeHtml(it.denominacion)}</div>
          <div style="font-size:10px; color:#64748b; margin-top:3px;">${escapeHtml(it.subcategoria || "Sin subcategoría")}</div>
          <div style="font-size:10px; color:#64748b;">${escapeHtml(it.categoria || "Sin categoría")}</div>
          ${locked ? "" : `<button type="button" class="undo-btn" data-edit-asset="${escapeHtml(it.uid)}">Editar datos</button>`}
          <div style="font-size:10px; color:#64748b; margin-top:3px; display:flex; flex-wrap:wrap; align-items:center; gap:5px;">
            ${it.placa ? `<span style="background:#fef3c7; padding:1px 5px; border-radius:4px; font-weight:800; color:#92400e; border:1px solid #fde68a;">PLACA: ${escapeHtml(it.placa)}</span>` : ""}
            ${it.propietario_manual ? `<span style="color:#4338ca; font-weight:700;">Prop: ${escapeHtml(it.propietario_manual)}</span>` : ""}
          </div>
        </td>
        <td>
          <div class="spec-grid">
            <div class="spec-field">
              <span class="spec-lbl">Marca</span>
              <input type="text" class="cell-input spec-input ${chSet.has("marca") ? "cell-changed" : ""}" data-field="marca" value="${escapeHtml(it.marca || "")}" placeholder="S/M" ${locked} />
            </div>
            <div class="spec-field">
              <span class="spec-lbl">Modelo</span>
              <input type="text" class="cell-input spec-input ${chSet.has("modelo") ? "cell-changed" : ""}" data-field="modelo" value="${escapeHtml(it.modelo || "")}" placeholder="S/M" ${locked} />
            </div>
            <div class="spec-field">
              <span class="spec-lbl">Serie</span>
              <input type="text" class="cell-input spec-input spec-mono ${chSet.has("numero_serie") ? "cell-changed" : ""}" data-field="numero_serie" value="${escapeHtml(it.numero_serie || "")}" placeholder="S/S" ${locked} />
            </div>
            <div class="spec-field">
              <span class="spec-lbl">Color</span>
              <input type="text" class="cell-input spec-input ${chSet.has("color") ? "cell-changed" : ""}" data-field="color" value="${escapeHtml(it.color || "")}" placeholder="Color" ${locked} />
            </div>
            <label class="spec-field spec-detail">
              <span class="spec-lbl">Especificaciones</span>
              <textarea rows="2" class="cell-input spec-textarea ${chSet.has("caracteristicas_accesorios") ? "cell-changed" : ""}" data-field="caracteristicas_accesorios" ${locked}>${escapeHtml(it.caracteristicas_accesorios || "")}</textarea>
            </label>
          </div>
        </td>
        <td>
          <select class="cell-select ${chSet.has("id_sucursal") ? "cell-changed" : ""}" data-field="id_sucursal" ${locked}>
            ${buildSucOpts(it.id_sucursal)}
          </select>
        </td>
        <td>
          <select class="cell-select ${chSet.has("unidad") ? "cell-changed" : ""}" data-field="unidad" ${locked}>
            <option value="">— Seleccionar Unidad —</option>
            ${unitList.map((u) => `<option value="${escapeHtml(u)}" ${u === currUni ? "selected" : ""}>${escapeHtml(u)}</option>`).join("")}
          </select>
        </td>
        <td>
          <select class="cell-select ${chSet.has("puesto_id") ? "cell-changed" : ""}" data-field="puesto_id" ${locked}>
            <option value="">— Seleccionar Puesto —</option>
            ${puestoRegistradoFueraCatalogo ? `<option value="${escapeHtml(String(it.puesto_id || ""))}" selected disabled>${escapeHtml(it.puesto)} (registrado)</option>` : ""}
            ${puestos.map((p) => `<option value="${p.puesto_id}" ${String(p.puesto_id) === String(it.puesto_id || "") ? "selected" : ""}>${currUni ? escapeHtml(p.puesto) : `${escapeHtml(p.departamento)} · ${escapeHtml(p.puesto)}`}</option>`).join("")}
          </select>
        </td>
        <td>
          ${esObraEnCurso(it) ? '<div style="font-weight:800;color:#075985;">OAD</div><div style="font-size:10px;color:#64748b;">Gerencia Operacional · Custodio (opcional)</div>' : ''}
          <input
            type="text"
            list="dl-personal"
            class="cell-input ${chSet.has("cod_personal") || chSet.has("responsable") ? "cell-changed" : ""} ${!respValid ? "cell-warn" : ""}"
            data-field="responsable"
            value="${escapeHtml(it.responsable || "")}"
            placeholder="${esObraEnCurso(it) ? 'Buscar custodio...' : 'Buscar personal...'}"
            title="${respValid ? (esObraEnCurso(it) ? 'Custodio, si corresponde' : 'Seleccione del padrón oficial') : 'Nombre no coincide exactamente con el padrón oficial'}"
            ${locked}
          />
        </td>
        <td>
          <select class="cell-select ${estClass} ${chSet.has("estado_activo") ? "cell-changed" : ""}" data-field="estado_activo" ${locked}>
            ${buildEstOpts(it.estado_activo)}
          </select>
        </td>
        <td>
          <input type="checkbox" class="verification-check ${chSet.has("verificado") ? "cell-changed" : ""}" data-field="verificado" ${it.verificado ? "checked" : ""} ${locked} aria-label="Bien encontrado en campo" />
        </td>
        <td>
          <input
            type="text"
            class="cell-input ${chSet.has(obsFieldKey) ? "cell-changed" : ""}"
            data-field="${obsFieldKey}"
            value="${escapeHtml(obsValue)}"
            placeholder="Observación..."
            ${locked}
          />
        </td>
      </tr>
    `;
  }

  function updateFooterInfo() {
    const total = state.filteredCache.length;
    const shown = state.renderedCount;
    const infoEl = document.getElementById("tableCountInfo");
    const loadAllBtn = document.getElementById("btnLoadAllRows");
    if (infoEl) {
      if (total === 0) {
        infoEl.textContent = "Mostrando 0 de 0 registros";
      } else if (shown < total) {
        infoEl.textContent = `Mostrando ${shown} de ${total} registros (deslice hacia abajo para ver los demás)`;
      } else {
        infoEl.textContent = `Mostrando todos los ${total} registros`;
      }
    }
    if (loadAllBtn) {
      const rem = total - shown;
      loadAllBtn.classList.toggle("hidden", rem <= 0);
      if (rem > 0) loadAllBtn.textContent = `⬇ Cargar todos los ${rem} restantes`;
    }

    const checkAll = document.getElementById("checkPageAll");
    if (checkAll) {
      const selectable = state.filteredCache.filter((item) => !isPreviousInventoryRecord(item) && !item._isPendingDeletion);
      checkAll.checked = selectable.length > 0 && selectable.every((item) => state.selectedUids.has(item.uid));
    }
  }

  function renderTable(preserveScroll = false) {
    cachedOptionBuilders = null;
    state.filteredCache = getFilteredItems();
    const tbody = document.getElementById("tableBody");
    const scrollBox = document.getElementById("tableScroll");
    const scrollTop = scrollBox?.scrollTop || 0;
    const scrollLeft = scrollBox?.scrollLeft || 0;
    if (scrollBox && !preserveScroll) scrollBox.scrollTop = 0;

    if (state.filteredCache.length === 0) {
      state.renderedCount = 0;
      tbody.innerHTML = `<tr><td colspan="12" style="text-align:center; padding:42px; color:#64748b; font-weight:600;">No se encontraron bienes con los filtros actuales.</td></tr>`;
      updateFooterInfo();
      return;
    }

    const { buildSucOpts, buildEstOpts } = getOptionBuilders();
    const firstChunk = state.filteredCache.slice(0, preserveScroll ? Math.max(INITIAL_CHUNK, state.renderedCount) : INITIAL_CHUNK);
    state.renderedCount = firstChunk.length;
    tbody.innerHTML = firstChunk.map((it, index) => renderRowHtml(it, buildSucOpts, buildEstOpts, index)).join("");
    if (scrollBox && preserveScroll) scrollBox.scrollTo({ top: scrollTop, left: scrollLeft, behavior: "instant" });
    updateFooterInfo();
  }

  function appendMoreRows(limit = SCROLL_CHUNK) {
    if (state.renderedCount >= state.filteredCache.length) return;
    const nextEnd = limit === Infinity
      ? state.filteredCache.length
      : Math.min(state.renderedCount + limit, state.filteredCache.length);
    const slice = state.filteredCache.slice(state.renderedCount, nextEnd);
    if (slice.length === 0) return;
    const { buildSucOpts, buildEstOpts } = getOptionBuilders();
    const tbody = document.getElementById("tableBody");
    tbody.insertAdjacentHTML("beforeend", slice.map((it, index) => renderRowHtml(it, buildSucOpts, buildEstOpts, state.renderedCount + index)).join(""));
    state.renderedCount = nextEnd;
    updateFooterInfo();
  }

  function rerenderSingleRow(uid) {
    const eff = findWorkingItemByUid(uid);
    if (!eff) return;
    const idx = state.filteredCache.findIndex((x) => x.uid === uid);
    const previous = state.filteredCache[idx];
    if (!previous || filterItemsExcluding({}, [eff]).length === 0 ||
        state.sortLevels.some(({ key }) => getColFilterValue(previous, key) !== getColFilterValue(eff, key))) {
      refreshDynamicFilters();
      renderTable(true);
      return;
    }
    state.filteredCache[idx] = eff;

    const tbody = document.getElementById("tableBody");
    const tr = Array.from(tbody.querySelectorAll("tr[data-uid]")).find((el) => el.dataset.uid === uid);
    if (!tr) {
      updateFooterInfo();
      return;
    }
    const { buildSucOpts, buildEstOpts } = getOptionBuilders();
    const tmp = document.createElement("tbody");
    tmp.innerHTML = renderRowHtml(eff, buildSucOpts, buildEstOpts, idx).trim();
    if (tmp.firstElementChild) {
      tr.replaceWith(tmp.firstElementChild);
    }
    refreshDynamicFilters();
    updateFooterInfo();
  }

  function renderAll(preserveScroll = false) {
    renderHeaderAndTabs();
    renderBatchBar();
    refreshDynamicFilters();
    renderTable(preserveScroll);
  }

  // ── Exportaciones y Envío Seguro a GitHub ─────────────────────────────────
  function buildChangesPayload(onlyActiveSucursal, extraMeta = {}) {
    const allDrafts = Object.values(state.drafts);
    const allDeletions = Object.values(state.deletions);
    let targetDrafts = allDrafts;
    let targetNews = [...state.newItems];
    let targetDeletions = allDeletions;
    let sucLabel = "TODAS";
    if (onlyActiveSucursal && state.activeSucursalId !== "ALL") {
      const sucObj = state.sucursalById.get(Number(state.activeSucursalId));
      sucLabel = sucObj ? sucObj.sucursal : state.activeSucursalId;
      targetDrafts = allDrafts.filter((d) => {
        const base = state.items.find((x) => x.uid === d.uid);
        if (!base) return false;
        const effSuc = d.id_sucursal !== undefined ? d.id_sucursal : sharedItem(base).id_sucursal;
        return String(effSuc) === String(state.activeSucursalId) || String(base.id_sucursal) === String(state.activeSucursalId);
      });
      targetNews = state.newItems.filter((n) => String(n.id_sucursal || "") === String(state.activeSucursalId));
      targetDeletions = allDeletions.filter((d) => {
        const base = state.items.find((it) => it.uid === d.uid);
        return base && String(base.id_sucursal || "") === String(state.activeSucursalId);
      });
    }
    const totalCount = targetDrafts.length + targetNews.length + targetDeletions.length;
    if (totalCount === 0) return null;

    const mappedDrafts = targetDrafts.map(modificationEntry);
    const mappedNews = targetNews.map(normalizeItemCategory).map((n) => ({
      uid: n.uid,
      tipo_operacion: `ALTA_${n.sub_modulo || "SOBRANTE"}`,
      sub_modulo: n.sub_modulo || "SOBRANTE",
      origen_tabla: "NUEVO_CAMPO",
      cod_categoria: n.cod_categoria,
      categoria: n.categoria || "",
      subcategoria: n.subcategoria || "",
      denominacion: n.denominacion || "",
      ...(n.fecha_ingreso ? { fecha_ingreso: n.fecha_ingreso } : {}),
      id_sucursal: n.id_sucursal,
      sucursal: n.sucursal || "",
      unidad: n.unidad || "",
      puesto_id: n.puesto_id || null,
      puesto: n.puesto || "",
      cod_personal: n.cod_personal || "",
      responsable: n.responsable || "Sin Asignar",
      propietario_manual: n.propietario_manual || "",
      estado_activo: n.estado_activo || "REGULAR",
      observaciones: n.observaciones || "",
      observaciones_inventario: n.observaciones_inventario ?? n.observaciones ?? "",
      verificado: Boolean(n.verificado),
      marca: n.marca || "",
      modelo: n.modelo || "",
      numero_serie: n.numero_serie || "",
      color: n.color || "",
      placa: n.placa || "",
      created_at: n.created_at || n.updated_at,
      updated_at: n.updated_at,
    }));
    const mappedDeletions = targetDeletions.map((d) => ({
      uid: d.uid,
      tipo_operacion: "ELIMINACION_SOBRANTE",
      sub_modulo: "SOBRANTE",
      origen_tabla: "REGULARIZACION",
      id_regularizacion: d.id_regularizacion,
      cod_patrimonial: d.cod_patrimonial,
      denominacion: d.denominacion || "",
      deleted_at: d.deleted_at,
    }));

    const payload = {
      version: "1.2",
      origen: "PORTAL_INVENTARIO_CAMPO",
      generado_en: new Date().toISOString(),
      sucursal_origen_paquete: sucLabel,
      total_cambios: totalCount,
      total_modificaciones: mappedDrafts.filter((change) => change.tipo_operacion === "MODIFICACION").length,
      total_reclasificaciones_control: mappedDrafts.filter((change) => change.tipo_operacion === CONTROL_REQUEST).length,
      total_altas_nuevas: mappedNews.length,
      total_eliminaciones_sobrantes: mappedDeletions.length,
      ...extraMeta,
      cambios: [...mappedDrafts, ...mappedNews, ...mappedDeletions],
    };
    return { payload, sucLabel, targetDrafts, targetNews, targetDeletions, totalCount };
  }

  function openTokenModal() {
    const modal = document.getElementById("tokenModal");
    const inp = document.getElementById("ghTokenInput");
    const rem = document.getElementById("ghTokenRemember");
    const fb = document.getElementById("tokenFeedback");
    const rmBtn = document.getElementById("btnRemoveToken");
    const existing = getGhToken();
    inp.value = existing;
    rem.checked = Boolean(localStorage.getItem(GH_TOKEN_LOCAL_KEY));
    fb.className = "hidden";
    fb.textContent = "";
    rmBtn.classList.toggle("hidden", !existing);
    modal.classList.remove("hidden");
  }

  async function saveAndTestToken() {
    const inp = document.getElementById("ghTokenInput");
    const rem = document.getElementById("ghTokenRemember");
    const fb = document.getElementById("tokenFeedback");
    const btn = document.getElementById("btnSaveTestToken");
    const token = inp.value.trim();
    if (!token) {
      fb.className = "err-box";
      fb.textContent = "Ingrese un token válido.";
      return;
    }
    btn.disabled = true;
    btn.textContent = "Verificando...";
    try {
      const res = await fetch(`https://api.github.com/repos/${GH_OWNER}/${GH_REPO}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
      });
      if (!res.ok) {
        const errJ = await res.json().catch(() => ({}));
        throw new Error(errJ.message || `GitHub rechazó el token (HTTP ${res.status})`);
      }
      const repoInfo = await res.json();
      if (repoInfo.permissions && repoInfo.permissions.push === false) {
        throw new Error("El token es solo lectura. Debe tener permiso Contents: Read & Write.");
      }
      saveGhToken(token, rem.checked);
      fb.className = "ok-box";
      fb.textContent = `✓ Token verificado correctamente para ${GH_OWNER}/${GH_REPO}.`;
      document.getElementById("btnRemoveToken").classList.remove("hidden");
      renderHeaderAndTabs();
      loadRemotePendingFromGitHub();
      setTimeout(() => document.getElementById("tokenModal").classList.add("hidden"), 900);
    } catch (e) {
      fb.className = "err-box";
      fb.textContent = e.message || "Error al validar token con GitHub.";
    } finally {
      btn.disabled = false;
      btn.textContent = "✓ Probar y Guardar Token";
    }
  }

  function openPushConfirmModal() {
    if (!getGhToken()) {
      openTokenModal();
      showToast("Primero configura tu Token GitHub para enviar en línea.");
      return;
    }
    const built = buildChangesPayload(true);
    if (!built) {
      showToast("No hay cambios ni altas en esta vista para enviar.");
      return;
    }
    const totalCount = unsentChanges(built).length;
    if (!totalCount) return;
    const { sucLabel } = built;
    const summaryBox = document.getElementById("pushSummaryBox");
    summaryBox.textContent = `${sucLabel} · ${totalCount} registro(s) para revisar en Activos Fijos.`;
    const review = document.getElementById("pushReviewList");
    review.replaceChildren();
    const itemsByUid = new Map(state.items.map((item) => [item.uid, item]));
    for (const change of unsentChanges(built)) {
      const item = itemsByUid.get(change.uid);
      const row = document.createElement("li");
      const type = change.tipo_operacion.startsWith("ALTA_") ? "Alta" :
        change.tipo_operacion === "ELIMINACION_SOBRANTE" ? "Baja" :
        change.tipo_operacion === CONTROL_REQUEST ? "Pasar a Control" : "Modificación";
      row.textContent = [type, change.cod_patrimonial || item?.cod_patrimonial, change.denominacion || item?.denominacion].filter(Boolean).join(" · ");
      review.appendChild(row);
    }
    const fb = document.getElementById("pushFeedback");
    fb.className = "hidden";
    fb.textContent = "";
    document.getElementById("btnConfirmPush").disabled = false;
    document.getElementById("pushConfirmModal").classList.remove("hidden");
  }

  async function confirmPushToGithub() {
    if (sendingChanges) return;
    const token = getGhToken();
    if (!token) { openTokenModal(); return; }
    const note = document.getElementById("pushNoteInput").value.trim();
    const fb = document.getElementById("pushFeedback");
    const btn = document.getElementById("btnConfirmPush");

    const built = buildChangesPayload(true, note ? { nota_envio: note } : {});
    const changes = unsentChanges(built);
    if (!changes.length) { showToast("No hay cambios por enviar."); return; }

    const { sucLabel } = built;
    const totalCount = changes.length;
    const payload = { ...built.payload, cambios: changes, total_cambios: totalCount,
      total_modificaciones: changes.filter((change) => change.tipo_operacion === "MODIFICACION").length,
      total_reclasificaciones_control: changes.filter((change) => change.tipo_operacion === CONTROL_REQUEST).length,
      total_altas_nuevas: changes.filter((change) => change.tipo_operacion.startsWith("ALTA_")).length,
      total_eliminaciones_sobrantes: changes.filter((change) => change.tipo_operacion === "ELIMINACION_SOBRANTE").length,
    };
    const slug = normText(sucLabel).replace(/[^A-Z0-9]+/g, "_") || "CAMPO";
    sendingChanges = true;
    btn.disabled = true;
    btn.textContent = "Enviando…";
    fb.className = "hidden";

    try {
      const sortedRevisions = changes.map(revisionText).sort();
      const batchId = await changeFingerprint(sortedRevisions);
      if (!batchId) throw new Error("Abre Inventario de Campo con HTTPS para enviar los cambios.");
      const filename = `cambios_${slug}_${batchId}.json`;
      const url = `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/contents/INVENTARIO/pendientes/${filename}`;
      const contentB64 = utf8ToBase64(JSON.stringify(payload, null, 2));
      const res = await fetch(url, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        body: JSON.stringify({
          message: `Verificación de campo ${sucLabel}: ${totalCount} registro(s)`,
          content: contentB64,
          branch: GH_BRANCH,
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        if (res.status !== 409 && res.status !== 422) throw new Error(errData.message || `GitHub respondió ${res.status}.`);
        const existing = await fetch(`${url}?ref=${GH_BRANCH}`, {
          headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github.raw+json" }, cache: "no-store",
        });
        if (!existing.ok) throw new Error(errData.message || "No se pudo confirmar el envío en GitHub.");
        const previous = await existing.json();
        if (JSON.stringify(previous.cambios?.map(revisionText).sort()) !== JSON.stringify(sortedRevisions)) {
          throw new Error("El envío existente contiene otra revisión. Actualiza e inténtalo de nuevo.");
        }
      }

      for (const change of changes) sentDrafts[change.uid] = revisionText(change);
      persistDrafts();
      fb.className = "ok-box";
      fb.textContent = `${totalCount} registro(s) enviados para revisión en Activos Fijos.`;
      await remotePendingRequest;
      loadRemotePendingFromGitHub();
      setTimeout(() => {
        document.getElementById("pushConfirmModal").classList.add("hidden");
      }, 2400);
    } catch (e) {
      fb.className = "err-box";
      fb.textContent = `No se pudo enviar: ${e.message}`;
      btn.disabled = false;
    } finally {
      sendingChanges = false;
      btn.textContent = "Confirmar y enviar";
      renderHeaderAndTabs();
    }
  }

  function exportExcelTable() {
    if (!window.XLSX) {
      showToast("Librería Excel no disponible.");
      return;
    }
    const filtered = getFilteredItems();
    if (filtered.length === 0) {
      showToast("No hay registros filtrados para exportar.");
      return;
    }
    const rows = filtered.map((it) => ({
      "CÓDIGO PATRIMONIAL": it.cod_patrimonial,
      "ORIGEN": it.tipo_origen || it.origen_tabla,
      "DENOMINACIÓN": it.denominacion || "",
      "MARCA": it.marca || "",
      "MODELO": it.modelo || "",
      "SERIE": it.numero_serie || "",
      "COLOR": it.color || "",
      "PLACA": it.placa || "",
      "SUCURSAL": it.sucursal || "",
      "UNIDAD ORGÁNICA": it.unidad || "",
      "PUESTO": it.puesto || "",
      "RESPONSABLE": responsableVisible(it),
      "CUSTODIO": custodioObra(it),
      "ESTADO": it.estado_activo || "",
      "VERIFICADO": it.verificado ? "SÍ" : "NO",
      "OBSERVACIONES": it.observaciones_inventario ?? it.observaciones ?? "",
      "MODIFICADO": it._isNew ? "NUEVO" : (hasPendingChanges(it) ? "SI" : "NO"),
      "CAMPOS MODIFICADOS": (it._changedFields || []).join(", "),
    }));
    const ws = window.XLSX.utils.json_to_sheet(rows);
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, ws, "InventarioCampo");
    const sucObj = state.activeSucursalId !== "ALL" ? state.sucursalById.get(Number(state.activeSucursalId)) : null;
    const slug = sucObj ? normText(sucObj.sucursal).replace(/[^A-Z0-9]+/g, "_") : "TODAS";
    window.XLSX.writeFile(wb, `Inventario_Campo_${slug}_${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  function loadLogoBase64() {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        try {
          const c = document.createElement("canvas");
          c.width = img.naturalWidth;
          c.height = img.naturalHeight;
          c.getContext("2d").drawImage(img, 0, 0);
          resolve(c.toDataURL("image/jpeg", 0.9));
        } catch (e) {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = "./logo.jpg";
    });
  }

  function loadSelloBase64() {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        try {
          const c = document.createElement("canvas");
          c.width = img.naturalWidth;
          c.height = img.naturalHeight;
          c.getContext("2d").drawImage(img, 0, 0);
          resolve(c.toDataURL("image/png"));
        } catch (e) {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = "./Sello Post Firma - CP1.png";
    });
  }

  async function exportVerificationPDF() {
    if (!window.jspdf || !window.jspdf.jsPDF) {
      showToast("Librería PDF no cargada.");
      return;
    }
    const filtered = getFilteredItems();
    if (filtered.length === 0) {
      showToast("No hay registros filtrados para exportar a PDF.");
      return;
    }

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const marginX = 10;

    const [logoData, selloData] = await Promise.all([loadLogoBase64(), loadSelloBase64()]);
    const selloW = 36;
    const selloH = selloW * (216 / 391);
    const signatureGap = 2.5;
    const sealSpace = selloData ? selloH : 0;
    const footerMargin = 13 + sealSpace + signatureGap;
    const tableBottomByPage = new Map();
    const sucObj = state.activeSucursalId !== "ALL" ? state.sucursalById.get(Number(state.activeSucursalId)) : null;
    const sucursales = [...new Set(filtered.map((it) => (it.sucursal || "").trim()))];
    const sucTitle = sucObj ? formatSucursalTitle(sucObj.sucursal)
      : sucursales.length === 1 && sucursales[0] ? formatSucursalTitle(sucursales[0]) : "Todas las Sucursales";
    const modCount = filtered.filter(hasPendingChanges).length;

    const filterBadges = [`Sucursal: ${sucTitle}`];
    if (state.filterUnidad) filterBadges.push(`Unidad: ${state.filterUnidad}`);
    if (state.filterPuesto) filterBadges.push(`Puesto: ${state.filterPuesto}`);
    if (state.filterEstado) filterBadges.push(`Estado: ${state.filterEstado}`);
    if (state.activePill !== "ALL") filterBadges.push(`Filtro: ${state.activePill}`);
    if (state.filterModified) filterBadges.push("Solo modificados");
    const nowStr = new Date().toLocaleString("es-PE");

    const drawPageHeader = () => {
      if (logoData) {
        try { doc.addImage(logoData, "JPEG", marginX, 7, 13, 13); } catch (e) {}
      }
      const xTxt = logoData ? marginX + 16 : marginX;
      doc.setFont("helvetica", "bold");
      doc.setFontSize(11);
      doc.setTextColor(0, 80, 157);
      doc.text('E.P.S. "SELVA CENTRAL" S.A. — CONTROL PATRIMONIAL', xTxt, 11.5);

      doc.setFont("helvetica", "bold");
      doc.setFontSize(9.5);
      doc.setTextColor(15, 23, 42);
      doc.text("RELACIÓN DE BIENES PARA VERIFICACIÓN FÍSICA DE INVENTARIO", xTxt, 16.5);

      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.5);
      doc.setTextColor(71, 85, 105);
      doc.text(filterBadges.join("   |   "), xTxt, 21);

      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.5);
      doc.setTextColor(0, 119, 182);
      doc.text(`Total: ${filtered.length} bien(es)  ·  Modificados: ${modCount}`, pageW - marginX, 11.5, { align: "right" });
      doc.setFont("helvetica", "normal");
      doc.setTextColor(100, 116, 139);
      doc.text(`Emisión: ${nowStr}`, pageW - marginX, 16.5, { align: "right" });

      doc.setDrawColor(0, 176, 240);
      doc.setLineWidth(0.5);
      doc.line(marginX, 23.5, pageW - marginX, 23.5);
    };

    const getPdfOrigenColorInv = (origen) => {
      const o = normText(origen);
      if (o.includes("OBRA")) return [180, 83, 9];
      if (o.includes("INCORP")) return [67, 56, 202];
      if (o.includes("SOBRANTE")) return [109, 40, 217];
      if (o.includes("CONCIL")) return [15, 118, 110];
      if (o.includes("FALTANTE")) return [190, 18, 60];
      if (o.includes("CONTROL")) return [3, 105, 161];
      if (o.includes("TERCERO")) return [124, 58, 237];
      return [0, 80, 157];
    };

    const bodyRows = filtered.map((it, idx) => {
      const tipoOrigen = it.tipo_origen || it.origen_tabla || "ACTIVO FIJO";
      const fechaIng = formatFechaIngreso(it.fecha_ingreso);
      const codObj = {
        content: `${it.cod_patrimonial || "—"}\n[${tipoOrigen}]\nIngreso: ${fechaIng}`,
        cod: it.cod_patrimonial || "—",
        origen: tipoOrigen,
        fechaIng: `Ingreso: ${fechaIng}`,
      };

      const catText = it.categoria || "Sin categoría";
      const placaText = it.placa ? `Placa: ${it.placa}` : "";
      const denomObj = {
        content: `${it.denominacion || "—"}\n${catText}${placaText ? `\n${placaText}` : ""}`,
        denom: it.denominacion || "—",
        cat: catText,
        placa: placaText,
      };

      const identificacion = [
        `Marca: ${it.marca?.trim() || "—"}`,
        `Modelo: ${it.modelo?.trim() || "—"}`,
        `Serie: ${it.numero_serie?.trim() || "—"}`,
        `Color: ${it.color?.trim() || "—"}`,
      ].join("\n");

      const unidadPuesto = [it.unidad, it.puesto].filter(Boolean).join(" · ");
      const custodio = custodioObra(it);
      const lineasResponsable = [
        { texto: responsableVisible(it) },
        { texto: unidadPuesto, ubicacion: true },
        { texto: custodio && `Custodio: ${custodio}` },
        { texto: sucursales.length > 1 && formatSucursalTitle(it.sucursal) },
      ].filter(({ texto }) => texto);

      const rawObs = it.observaciones_inventario ?? it.observaciones ?? "";
      const prefixTag = it._isNew ? "[NUEVO] " : "";
      const obsText = `${prefixTag}${rawObs}`;

      return {
        num: String(idx + 1),
        cod: codObj,
        denom: denomObj,
        identificacion,
        specs: (it.caracteristicas_accesorios || "").trim() || "—",
        resp: { content: lineasResponsable.map(({ texto }) => texto).join("\n"), lineasResponsable },
        est: it.estado_activo || "—",
        check: "",
        _verificado: Boolean(it.verificado),
        obs: obsText,
        _isModified: Boolean(it._isModified),
      };
    });

    doc.autoTable({
      startY: 26,
      margin: { top: 26, left: marginX, right: marginX, bottom: footerMargin },
      rowPageBreak: "avoid",
      columns: [
        { header: "N°", dataKey: "num" },
        { header: "Cód. Patrimonial\nOrigen / Ingreso", dataKey: "cod" },
        { header: "Denominación\nCategoría", dataKey: "denom" },
        { header: "Marca / Modelo\nSerie / Color", dataKey: "identificacion" },
        { header: "Especificaciones\nTécnicas", dataKey: "specs" },
        { header: "Responsable / Custodio\nUnidad Orgánica / Puesto", dataKey: "resp" },
        { header: "Estado", dataKey: "est" },
        { header: "Verificación", dataKey: "check" },
        { header: "Observaciones", dataKey: "obs" },
      ],
      body: bodyRows,
      theme: "grid",
      styles: {
        font: "helvetica",
        fontSize: 7.0,
        cellPadding: { top: 1.5, right: 2, bottom: 1.5, left: 2 },
        lineColor: [203, 213, 225],
        lineWidth: 0.2,
        textColor: [15, 23, 42],
        valign: "middle",
        overflow: "linebreak",
      },
      headStyles: {
        fillColor: [0, 176, 240],
        textColor: [255, 255, 255],
        fontStyle: "bold",
        fontSize: 7.3,
        halign: "center",
        valign: "middle",
      },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      columnStyles: {
        num: { cellWidth: 8, halign: "center", fontStyle: "bold" },
        cod: { cellWidth: 25, halign: "center", fontStyle: "bold",
          cellPadding: { top: 1.8, right: 1.5, bottom: 1.8, left: 1.5 } },
        denom: { cellWidth: 42, fontStyle: "bold" },
        identificacion: { cellWidth: 40, fontSize: 6.5 },
        specs: { cellWidth: 48, fontSize: 6.2 },
        resp: { cellWidth: 52, fontSize: 6.4 },
        est: { cellWidth: 16, halign: "center", fontStyle: "bold" },
        check: { cellWidth: 19, halign: "center" },
        obs: { cellWidth: 27, fontSize: 6.2 },
      },
      didParseCell: (data) => {
        if (data.section === "body") {
          if (data.row.raw && data.row.raw._isModified) {
            data.cell.styles.fillColor = [254, 249, 195];
          }
          if (data.column.dataKey === "est") {
            const estVal = normText(data.cell.raw);
            if (estVal === "BUENO") data.cell.styles.textColor = [5, 150, 105];
            else if (estVal === "REGULAR") data.cell.styles.textColor = [217, 119, 6];
            else if (estVal === "MALO") data.cell.styles.textColor = [220, 38, 38];
            else if (estVal === "PARA BAJA" || estVal === "BAJA" || estVal === "FALTANTE") data.cell.styles.textColor = [153, 27, 27];
          }
        }
      },
      willDrawCell: (data) => {
        if (
          data.section === "body" &&
          data.cell.raw &&
          typeof data.cell.raw === "object" &&
          !Array.isArray(data.cell.raw) &&
          (data.cell.raw.cod !== undefined || data.cell.raw.denom !== undefined || data.cell.raw.lineasResponsable)
        ) {
          data.cell.customRaw = data.cell.raw;
          data.cell.text = [];
        }
      },
      didDrawCell: (data) => {
        if (data.section === "body" && data.cell.customRaw) {
          const cell = data.cell;
          const raw = cell.customRaw;
          const x = cell.x + cell.padding("left");
          const centerX = cell.x + cell.width / 2;
          const availWidth = cell.width - cell.padding("left") - cell.padding("right");
          const lineStep = 3.0;

          if (raw.cod !== undefined) {
            doc.setFont("helvetica", "bold");
            doc.setFontSize(7.3);
            const codLines = doc.splitTextToSize(String(raw.cod || "—"), availWidth);
            doc.setFont("helvetica", "bold");
            doc.setFontSize(5.9);
            const orgLines = doc.splitTextToSize(`[${String(raw.origen || "").toUpperCase()}]`, availWidth);
            doc.setFont("helvetica", "italic");
            doc.setFontSize(5.8);
            const fecLines = raw.fechaIng ? doc.splitTextToSize(raw.fechaIng, availWidth) : [];

            const total = codLines.length + orgLines.length + fecLines.length;
            let y = cell.y + (cell.height - (total - 1) * lineStep) / 2 + 0.8;

            doc.setFont("helvetica", "bold");
            doc.setFontSize(7.3);
            doc.setTextColor(15, 23, 42);
            codLines.forEach((l) => { doc.text(l, centerX, y, { align: "center" }); y += lineStep; });

            doc.setFont("helvetica", "bold");
            doc.setFontSize(5.9);
            doc.setTextColor(...getPdfOrigenColorInv(raw.origen));
            orgLines.forEach((l) => { doc.text(l, centerX, y, { align: "center" }); y += lineStep; });

            if (fecLines.length > 0) {
              doc.setFont("helvetica", "italic");
              doc.setFontSize(5.8);
              doc.setTextColor(100, 116, 139);
              fecLines.forEach((l) => { doc.text(l, centerX, y, { align: "center" }); y += lineStep; });
            }
          } else if (raw.denom !== undefined) {
            doc.setFont("helvetica", "bold");
            doc.setFontSize(7.2);
            const denomLines = doc.splitTextToSize(String(raw.denom || "—").toUpperCase(), availWidth);
            doc.setFont("helvetica", "italic");
            doc.setFontSize(6.0);
            const catLines = doc.splitTextToSize(String(raw.cat || "Sin categoría").toUpperCase(), availWidth);
            const placaLines = raw.placa ? doc.splitTextToSize(raw.placa, availWidth) : [];

            const total = denomLines.length + catLines.length + placaLines.length;
            let y = cell.y + (cell.height - (total - 1) * lineStep) / 2 + 0.8;

            doc.setFont("helvetica", "bold");
            doc.setFontSize(7.2);
            doc.setTextColor(15, 23, 42);
            denomLines.forEach((l) => { doc.text(l, x, y); y += lineStep; });

            doc.setFont("helvetica", "italic");
            doc.setFontSize(6.0);
            doc.setTextColor(100, 116, 139);
            catLines.forEach((l) => { doc.text(l, x, y); y += lineStep; });

            if (placaLines.length > 0) {
              doc.setFont("helvetica", "bold");
              doc.setFontSize(5.9);
              doc.setTextColor(180, 83, 9);
              placaLines.forEach((l) => { doc.text(l, x, y); y += lineStep; });
            }
          } else if (raw.lineasResponsable) {
            const fontSize = cell.styles.fontSize;
            const step = fontSize * doc.getLineHeightFactor() / doc.internal.scaleFactor;
            doc.setFontSize(fontSize);
            const lineas = raw.lineasResponsable.flatMap(({ texto, ubicacion }) => {
              doc.setFont("helvetica", ubicacion ? "italic" : "normal");
              return doc.splitTextToSize(texto, availWidth).map((linea) => ({ linea, ubicacion }));
            });
            let y = cell.y + (cell.height - (lineas.length - 1) * step) / 2 + step / 3;
            for (const { linea, ubicacion } of lineas) {
              doc.setFont("helvetica", ubicacion ? "italic" : "normal");
              doc.setTextColor(...(ubicacion ? [100, 116, 139] : [15, 23, 42]));
              doc.text(linea, x, y);
              y += step;
            }
          }
        }
        if (data.section === "body" && data.column.dataKey === "check") {
          const boxSize = 4;
          const x = data.cell.x + (data.cell.width - boxSize) / 2;
          const y = data.cell.y + (data.cell.height - boxSize) / 2;
          doc.setDrawColor(100, 116, 139);
          doc.setLineWidth(0.3);
          doc.rect(x, y, boxSize, boxSize);
          if (window.jspdf.AcroFormCheckBox) {
            for (const [offset, answer] of [[0, "encontrado"]]) {
              const checkbox = new window.jspdf.AcroFormCheckBox();
              checkbox.fieldName = `verificacion_${data.row.index + 1}_${answer}`;
              checkbox.Rect = [x + offset, y, boxSize, boxSize];
              checkbox.value = data.row.raw._verificado ? "On" : "Off";
              checkbox.appearanceState = data.row.raw._verificado ? "On" : "Off";
              const appearance = window.jspdf.AcroFormAppearance;
              if (appearance && appearance.CheckBox && appearance.internal) {
                const makeAppearance = (field, checked) => {
                  const form = appearance.CheckBox.OffPushDown(field);
                  const w = appearance.internal.getWidth(field);
                  const h = appearance.internal.getHeight(field);
                  form.stream = `q 1 1 1 rg 0 0 ${w} ${h} re f 0.35 0.42 0.52 RG 0.8 w 0.4 0.4 ${w - 0.8} ${h - 0.8} re S` +
                    (checked ? ` 0 0 0 RG 1.2 w ${w * 0.18} ${h * 0.5} m ${w * 0.42} ${h * 0.2} l ${w * 0.84} ${h * 0.8} l S` : "") + " Q";
                  return form;
                };
                checkbox.appearanceStreamContent.N.Off = field => makeAppearance(field, false);
                checkbox.appearanceStreamContent.N.On = field => makeAppearance(field, true);
                checkbox.appearanceStreamContent.D.Off = field => makeAppearance(field, false);
                checkbox.appearanceStreamContent.D.On = field => makeAppearance(field, true);
              }
              doc.addField(checkbox);
            }
          } else if (data.row.raw._verificado) {
            doc.line(x + 0.7, y + 2, x + 1.7, y + 3.2);
            doc.line(x + 1.7, y + 3.2, x + 3.4, y + 0.7);
          }
        }
      },
      didDrawPage: (data) => {
        tableBottomByPage.set(data.pageNumber, data.cursor.y);
        drawPageHeader();
      },
    });

    // Firmas institucionales y numeración en CADA HOJA del documento
    const totalPages = doc.internal.getNumberOfPages();
    const sigWidth = 72;
    const x1 = marginX + 6;
    const x2 = (pageW - sigWidth) / 2;
    const x3 = pageW - marginX - 6 - sigWidth;

    for (let i = 1; i <= totalPages; i++) {
      doc.setPage(i);
      const sigY = tableBottomByPage.get(i) + signatureGap + sealSpace;

      // Sello CP sobre la firma de CONTROL PATRIMONIAL
      if (selloData) {
        const selloX = x1 + (sigWidth - selloW) / 2;
        const selloY = sigY - selloH;
        try {
          doc.addImage(selloData, "PNG", selloX, selloY, selloW, selloH);
        } catch (e) { /* imagen no disponible */ }
      }

      // Líneas de firma
      doc.setDrawColor(100, 116, 139);
      doc.setLineWidth(0.35);
      doc.line(x1, sigY, x1 + sigWidth, sigY);
      doc.line(x2, sigY, x2 + sigWidth, sigY);
      doc.line(x3, sigY, x3 + sigWidth, sigY);

      // Rótulos principales
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.5);
      doc.setTextColor(15, 23, 42);
      doc.text("CONTROL PATRIMONIAL", x1 + sigWidth / 2, sigY + 3.8, { align: "center" });
      doc.text("RESPONSABLE DEL ACTIVO", x2 + sigWidth / 2, sigY + 3.8, { align: "center" });
      doc.text("JEFE O GERENTE DE ÁREA", x3 + sigWidth / 2, sigY + 3.8, { align: "center" });

      // Subtítulos
      doc.setFont("helvetica", "normal");
      doc.setFontSize(6.5);
      doc.setTextColor(100, 116, 139);
      doc.text("Nombre, Firma y Fecha", x1 + sigWidth / 2, sigY + 7.2, { align: "center" });
      doc.text("Nombre, Firma y Sello", x2 + sigWidth / 2, sigY + 7.2, { align: "center" });
      doc.text("Nombre, Firma y Sello", x3 + sigWidth / 2, sigY + 7.2, { align: "center" });

      // Pie de página institucional
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7);
      doc.setTextColor(148, 163, 184);
      doc.text(`Portal de Inventario de Campo — ${sucTitle}`, marginX, pageH - 3.5);
      doc.text(`Página ${i} de ${totalPages}`, pageW - marginX, pageH - 3.5, { align: "right" });
    }

    const slug = sucObj ? normText(sucObj.sucursal).replace(/[^A-Z0-9]+/g, "_") : "TODAS";
    doc.save(`Verificacion_Inventario_${slug}_${new Date().toISOString().slice(0, 10)}.pdf`);
    showToast(`PDF generado con ${filtered.length} bien(es).`);
  }

  let sessionOpen = false;

  function bindAccessEvents() {
    const authScreen = document.getElementById("authScreen");
    const authForm = document.getElementById("authForm");
    const input = document.getElementById("authPassword");
    const error = document.getElementById("authError");
    const appShell = document.getElementById("appShell");
    let pendingLogin = null;

    function closeSession() {
      pendingLogin = null;
      sessionOpen = false;
      input.value = "";
      error.classList.add("hidden");
      appShell.classList.add("hidden");
      document.querySelectorAll(".modal-backdrop:not(.hidden)").forEach((modal) => modal.classList.add("hidden"));
      document.getElementById("ghTokenInput").value = "";
      closeColFilterPopover();
      authScreen.classList.remove("hidden");
    }

    authForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (sessionOpen || pendingLogin) return;
      const attempt = verifyAccessKey(input.value);
      pendingLogin = attempt;
      input.value = "";
      error.classList.add("hidden");
      const valid = await attempt;
      if (pendingLogin !== attempt) return;
      pendingLogin = null;
      if (!valid) {
        error.classList.remove("hidden");
        input.focus();
        return;
      }
      sessionOpen = true;
      authScreen.classList.add("hidden");
      appShell.classList.remove("hidden");
      initData();
    });

    document.getElementById("btnLogout").addEventListener("click", () => {
      closeSession();
      input.focus();
    });
    window.addEventListener("pagehide", closeSession);
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) {
        closeSession();
        input.focus();
      }
    });
  }

  // ── Listeners de Eventos ───────────────────────────────────────────────────
  function bindEvents() {

    // Sucursal Tabs
    document.getElementById("sucursalTabs").addEventListener("click", (e) => {
      const btn = e.target.closest(".suc-tab");
      if (!btn) return;
      state.activeSucursalId = btn.dataset.suc;
      state.selectedUids.clear();
      state.colFilters = {};
      closeColFilterPopover();
      updateColFilterIndicators();
      refreshDynamicFilters();
      refreshBatchCascadeOptions();
      renderAll();
    });

    // Filtros
    let searchTimeout = null;
    document.getElementById("searchInput").addEventListener("input", (e) => {
      const val = e.target.value;
      document.getElementById("searchClear").classList.toggle("hidden", !val);
      clearTimeout(searchTimeout);
      searchTimeout = setTimeout(() => {
        state.search = val;
        refreshDynamicFilters();
        renderTable();
      }, 150);
    });
    document.getElementById("searchClear").addEventListener("click", () => {
      document.getElementById("searchInput").value = "";
      document.getElementById("searchClear").classList.add("hidden");
      state.search = "";
      refreshDynamicFilters();
      renderTable();
    });
    document.getElementById("filterUnidad").addEventListener("change", (e) => {
      state.filterUnidad = e.target.value;
      state.filterPuesto = "";
      refreshDynamicFilters();
      renderTable();
    });
    document.getElementById("filterPuesto").addEventListener("change", (e) => {
      state.filterPuesto = e.target.value;
      refreshDynamicFilters();
      renderTable();
    });
    document.getElementById("filterEstado").addEventListener("change", (e) => {
      state.filterEstado = e.target.value;
      refreshDynamicFilters();
      renderTable();
    });
    const sortDialog = document.getElementById("customSort");
    const levelList = document.getElementById("sortLevels");
    const addLevel = document.getElementById("btnAddSortLevel");
    let levels = [];

    function renderSortLevels() {
      levelList.innerHTML = levels.map(({ key, direction }, i) => {
        const available = SORT_COLUMNS.filter(([column]) => column === key || !levels.some((level) => level.key === column));
        return `<div class="sort-level" data-level="${i}">
          <label class="form-field"><span class="form-lbl">${i === 0 ? "Ordenar por" : "Luego por"}</span>
            <select data-sort-column class="cell-select">${available.map(([column, label]) =>
              `<option value="${column}" ${column === key ? "selected" : ""}>${label}</option>`).join("")}</select>
          </label>
          <label class="form-field"><span class="form-lbl">Orden</span>
            <select data-sort-direction class="cell-select">
              <option value="asc" ${direction === "asc" ? "selected" : ""}>A a Z</option>
              <option value="desc" ${direction === "desc" ? "selected" : ""}>Z a A</option>
            </select>
          </label>
          <div class="sort-level-actions">
            <button type="button" class="pg-btn" data-sort-action="up" aria-label="Subir nivel ${i + 1}" ${i === 0 ? "disabled" : ""}>↑</button>
            <button type="button" class="pg-btn" data-sort-action="down" aria-label="Bajar nivel ${i + 1}" ${i === levels.length - 1 ? "disabled" : ""}>↓</button>
            <button type="button" class="pg-btn" data-sort-action="remove" aria-label="Quitar nivel ${i + 1}" ${levels.length === 1 ? "disabled" : ""}>Quitar</button>
          </div>
        </div>`;
      }).join("");
      addLevel.disabled = levels.length === SORT_COLUMNS.length;
    }

    document.getElementById("btnCustomSort").addEventListener("click", () => {
      levels = state.sortLevels.length ? state.sortLevels.map((level) => ({ ...level })) : [{ key: "sucursal", direction: "asc" }];
      renderSortLevels();
      sortDialog.showModal();
    });
    levelList.addEventListener("change", (event) => {
      const index = Number(event.target.closest("[data-level]").dataset.level);
      if (event.target.matches("[data-sort-direction]")) {
        levels[index].direction = event.target.value;
        return;
      }
      levels[index].key = event.target.value;
      renderSortLevels();
      levelList.querySelector(`[data-level="${index}"] [data-sort-column]`).focus();
    });
    levelList.addEventListener("click", (event) => {
      const action = event.target.closest("[data-sort-action]")?.dataset.sortAction;
      if (!action) return;
      const index = Number(event.target.closest("[data-level]").dataset.level);
      const destination = action === "up" ? index - 1 : index + 1;
      const [level] = levels.splice(index, 1);
      if (action !== "remove") levels.splice(destination, 0, level);
      renderSortLevels();
      const focusIndex = action === "remove" ? Math.min(index, levels.length - 1) : destination;
      levelList.querySelector(`[data-level="${focusIndex}"] [data-sort-column]`).focus();
    });
    addLevel.addEventListener("click", () => {
      const next = SORT_COLUMNS.find(([key]) => !levels.some((level) => level.key === key));
      if (!next) return;
      levels.push({ key: next[0], direction: "asc" });
      renderSortLevels();
      levelList.querySelector(`[data-level="${levels.length - 1}"] [data-sort-column]`).focus();
    });
    sortDialog.querySelector("[data-sort-cancel]").addEventListener("click", () => sortDialog.close());
    sortDialog.querySelector("form").addEventListener("submit", (event) => {
      event.preventDefault();
      state.sortLevels = levels;
      sortDialog.close();
      updateSortHeaderIndicators();
      renderTable();
    });
    document.getElementById("sortSelect").addEventListener("change", (e) => {
      state.sortMode = e.target.value;
      state.sortLevels = [];
      updateSortHeaderIndicators();
      renderTable();
    });
    document.querySelector("thead").addEventListener("click", (e) => {
      const filterBtn = e.target.closest(".th-filter-btn");
      if (filterBtn) {
        e.stopPropagation();
        openColFilterPopover(filterBtn.dataset.colfilter, filterBtn.dataset.collabel || filterBtn.dataset.colfilter, filterBtn);
        return;
      }
      const th = e.target.closest("th.sortable-th");
      if (!th) return;
      const key = th.dataset.sort;
      const [current] = state.sortLevels;
      const direction = current?.key === key && current.direction === "asc" ? "desc" : "asc";
      state.sortLevels = [{ key, direction }];
      updateSortHeaderIndicators();
      renderTable();
    });
    document.addEventListener("click", (e) => {
      const pop = document.getElementById("excel-col-filter-popover");
      if (!pop || pop.classList.contains("hidden")) return;
      if (!pop.contains(e.target) && !e.target.closest(".th-filter-btn")) {
        closeColFilterPopover();
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeColFilterPopover();
    });
    document.getElementById("btnResetFilters").addEventListener("click", () => {
      state.search = "";
      state.filterUnidad = "";
      state.filterPuesto = "";
      state.filterEstado = "";
      state.activePill = "ALL";
      state.filterModified = false;
      state.sortMode = "JERARQUICO";
      state.sortLevels = [];
      state.colFilters = {};
      closeColFilterPopover();
      updateColFilterIndicators();
      document.getElementById("searchInput").value = "";
      document.getElementById("searchClear").classList.add("hidden");
      updateSortHeaderIndicators();
      refreshDynamicFilters();
      renderTable();
    });

    document.getElementById("filterModificados").addEventListener("click", () => {
      state.filterModified = !state.filterModified;
      refreshDynamicFilters();
      renderTable();
    });

    // Píldoras
    document.getElementById("quickPills").addEventListener("click", (e) => {
      const pill = e.target.closest(".q-pill");
      if (!pill || pill.disabled) return;
      state.activePill = pill.dataset.pill;
      refreshDynamicFilters();
      renderTable();
    });

    // Edición inline en tabla (delegación de eventos)
    const tbody = document.getElementById("tableBody");
    tbody.addEventListener("focusout", () => {
      if (!refreshAfterEdit) return;
      setTimeout(() => {
        if (document.activeElement?.closest("#tableBody input, #tableBody select, #tableBody textarea")) return;
        refreshAfterEdit = false;
        loadRemotePendingFromGitHub();
      }, 0);
    });
    tbody.addEventListener("click", (e) => {
      const editBtn = e.target.closest("[data-edit-asset]");
      if (editBtn) {
        openAssetDetails(editBtn.dataset.editAsset);
        return;
      }
      const controlBtn = e.target.closest("[data-request-control]");
      if (controlBtn) {
        requestControl(controlBtn.dataset.requestControl);
        return;
      }
      const cancelControlBtn = e.target.closest("[data-cancel-control]");
      if (cancelControlBtn) {
        cancelControlRequest(cancelControlBtn.dataset.cancelControl);
        return;
      }
      const cancelDeleteBtn = e.target.closest("[data-cancel-delete]");
      if (cancelDeleteBtn) {
        cancelSobranteDeletion(cancelDeleteBtn.dataset.cancelDelete);
        return;
      }
      const undoBtn = e.target.closest("[data-undo]");
      if (undoBtn) {
        revertItem(undoBtn.dataset.undo);
        return;
      }
      const delBtn = e.target.closest("[data-delnew]");
      if (delBtn) {
        if (confirm("¿Eliminar este bien nuevo del borrador local?")) {
          deleteNewItem(delBtn.dataset.delnew);
        }
        return;
      }
      const deleteSobranteBtn = e.target.closest("[data-delete-sobrante]");
      if (deleteSobranteBtn) {
        const item = state.items.find((it) => it.uid === deleteSobranteBtn.dataset.deleteSobrante);
        const name = item ? `${item.cod_patrimonial || "sin código"} — ${item.denominacion || "Sobrante"}` : "este sobrante";
        if (confirm(
          `¿Solicitar la eliminación de ${name}?\n\n` +
          "Solo se enviará una solicitud para este Sobrante. Los Activos Fijos no se pueden eliminar desde Inventario y no serán modificados."
        )) {
          queueSobranteDeletion(deleteSobranteBtn.dataset.deleteSobrante);
        }
      }
    });

    const details = document.getElementById("assetDetails");
    const category = details.querySelector("[name=categoria]");
    const subcategory = details.querySelector("[name=cod_categoria]");
    const denomination = details.querySelector("[name=denominacion]");
    const entryDate = details.querySelector("[name=fecha_ingreso]");
    let editingUid = null;
    function fillSubcategories(selected) {
      subcategory.replaceChildren(new Option("Seleccionar", ""), ...state.catalogos.categorias
        .filter((entry) => entry.categoria === category.value)
        .map((entry) => new Option(entry.subcategoria, entry.cod_categoria)));
      subcategory.value = selected ?? "";
    }
    function openAssetDetails(uid) {
      const item = findWorkingItemByUid(uid);
      if (!item || item._isPendingDeletion || isPreviousInventoryRecord(item)) return;
      editingUid = uid;
      const entry = state.categoriaById.get(Number(item.cod_categoria));
      details.querySelector("#assetDetailsCode").textContent = item.cod_patrimonial;
      denomination.value = item.denominacion || "";
      entryDate.value = item.fecha_ingreso || "";
      category.replaceChildren(new Option("Seleccionar", ""), ...[...new Set(state.catalogos.categorias.map((entry) => entry.categoria))]
        .sort((a, b) => a.localeCompare(b, "es")).map((name) => new Option(name, name)));
      category.value = entry?.categoria || item.categoria || "";
      fillSubcategories(entry?.cod_categoria);
      details.showModal();
    }
    category.addEventListener("change", () => fillSubcategories(""));
    details.querySelector("[data-cancel]").addEventListener("click", () => details.close());
    details.querySelector("form").addEventListener("submit", (event) => {
      event.preventDefault();
      const item = findWorkingItemByUid(editingUid);
      if (!item || item._isPendingDeletion || isPreviousInventoryRecord(item)) return;
      const label = denomination.value.trim();
      if (!label) {
        showToast("Ingresa una denominación.");
        return;
      }
      if (category.value && !subcategory.value) {
        showToast("Selecciona una subcategoría.");
        return;
      }
      const updates = {};
      if (label !== item.denominacion) updates.denominacion = label.toUpperCase();
      if (subcategory.value && Number(subcategory.value) !== Number(item.cod_categoria)) updates.cod_categoria = Number(subcategory.value);
      if (entryDate.value && entryDate.value !== item.fecha_ingreso) updates.fecha_ingreso = entryDate.value;
      details.close();
      if (Object.keys(updates).length) {
        updateField(editingUid, updates);
        rerenderSingleRow(editingUid);
      }
    });

    tbody.addEventListener("change", (e) => {
      if (e.target.classList.contains("row-check")) {
        const uid = e.target.dataset.uid;
        if (e.target.checked) state.selectedUids.add(uid);
        else state.selectedUids.delete(uid);
        renderBatchBar();
        const tr = e.target.closest("tr[data-uid]");
        if (tr) tr.classList.toggle("row-selected", e.target.checked);
        updateFooterInfo();
        return;
      }

      const tr = e.target.closest("tr[data-uid]");
      if (!tr) return;
      const uid = tr.dataset.uid;
      const field = e.target.dataset.field;
      if (!field) return;

      const eff = findWorkingItemByUid(uid);
      if (!eff) return;
      if (field === "verificado") {
        updateField(uid, { verificado: e.target.checked });
        rerenderSingleRow(uid);
        return;
      }
      const val = e.target.value;

      if (field === "id_sucursal") {
        const newSucId = val ? Number(val) : null;
        const sucObj = newSucId ? state.sucursalById.get(newSucId) : null;
        const upd = { id_sucursal: newSucId, sucursal: sucObj ? sucObj.sucursal : "" };
        if (newSucId) {
          const newCtx = getContextForSucursal(newSucId);
          const currP = eff.puesto_id ? state.puestoById.get(Number(eff.puesto_id)) : null;
          if (!currP || currP.tipo_contexto !== newCtx) {
            upd.puesto_id = null;
            upd.puesto = "";
            upd.unidad = "";
          }
        }
        updateField(uid, upd);
        rerenderSingleRow(uid);
      } else if (field === "unidad") {
        const ctx = getContextForSucursal(eff.id_sucursal);
        const validPuestos = val ? getPuestosFor(ctx, val) : [];
        const upd = { unidad: val };
        if (validPuestos.length === 1) {
          upd.puesto_id = validPuestos[0].puesto_id;
          upd.puesto = validPuestos[0].puesto;
        } else {
          const currP = eff.puesto_id ? state.puestoById.get(Number(eff.puesto_id)) : null;
          if (!val || !currP || currP.departamento !== val) {
            upd.puesto_id = null;
            upd.puesto = "";
          }
        }
        updateField(uid, upd);
        rerenderSingleRow(uid);
      } else if (field === "puesto_id") {
        const pid = val ? Number(val) : null;
        const pObj = pid ? state.puestoById.get(pid) : null;
        const upd = {
          puesto_id: pid,
          puesto: pObj ? pObj.puesto : "",
        };
        if (pObj && pObj.departamento) upd.unidad = pObj.departamento;
        updateField(uid, upd);
        rerenderSingleRow(uid);
      } else if (field === "responsable") {
        const clean = normText(val);
        if (!clean || clean === "SIN ASIGNAR") {
          updateField(uid, { cod_personal: "", responsable: "Sin Asignar" });
        } else if (state.personalLookup.has(clean)) {
          const pers = state.personalLookup.get(clean);
          updateField(uid, { cod_personal: pers.cod_personal, responsable: pers.personal });
        } else {
          updateField(uid, { cod_personal: "", responsable: val.trim().toUpperCase() });
        }
        rerenderSingleRow(uid);
      } else {
        updateField(uid, { [field]: val });
        rerenderSingleRow(uid);
      }
    });

    // Selección global de visibles / Lote
    document.getElementById("checkPageAll").addEventListener("change", (e) => {
      const checked = e.target.checked;
      state.filteredCache.forEach((it) => {
        if (checked && !it._isPendingDeletion && !isPreviousInventoryRecord(it)) state.selectedUids.add(it.uid);
        else state.selectedUids.delete(it.uid);
      });
      document.querySelectorAll("#tableBody tr[data-uid]").forEach((tr) => {
        const chk = tr.querySelector(".row-check");
        if (!chk || chk.disabled) return;
        tr.classList.toggle("row-selected", checked);
        chk.checked = checked;
      });
      renderBatchBar();
      updateFooterInfo();
    });

    document.getElementById("btnSelectAllFiltered").addEventListener("click", () => {
      state.filteredCache.filter((it) => !it._isPendingDeletion && !isPreviousInventoryRecord(it))
        .forEach((it) => state.selectedUids.add(it.uid));
      document.querySelectorAll("#tableBody tr[data-uid]").forEach((tr) => {
        const chk = tr.querySelector(".row-check");
        if (!chk || chk.disabled) return;
        tr.classList.add("row-selected");
        chk.checked = true;
      });
      renderBatchBar();
      updateFooterInfo();
    });
    document.getElementById("btnClearSelection").addEventListener("click", () => {
      state.selectedUids.clear();
      document.querySelectorAll("#tableBody tr[data-uid]").forEach((tr) => {
        tr.classList.remove("row-selected");
        const chk = tr.querySelector(".row-check");
        if (chk) chk.checked = false;
      });
      renderBatchBar();
      updateFooterInfo();
    });

    document.getElementById("batchSucursal").addEventListener("change", refreshBatchCascadeOptions);
    document.getElementById("batchUnidad").addEventListener("change", refreshBatchCascadeOptions);

    document.getElementById("btnApplyBatch").addEventListener("click", () => {
      const sucVal = document.getElementById("batchSucursal").value;
      const uniVal = document.getElementById("batchUnidad").value;
      const pstVal = document.getElementById("batchPuesto").value;
      const respVal = document.getElementById("batchResponsable").value;
      const estVal = document.getElementById("batchEstado").value;

      if (!sucVal && !uniVal && !pstVal && !respVal.trim() && !estVal) {
        showToast("Elija al menos un campo para aplicar en lote.");
        return;
      }

      const upd = {};
      if (sucVal) {
        const sObj = state.sucursalById.get(Number(sucVal));
        upd.id_sucursal = Number(sucVal);
        upd.sucursal = sObj ? sObj.sucursal : "";
      }
      if (uniVal) upd.unidad = uniVal;
      if (pstVal) {
        const pObj = state.puestoById.get(Number(pstVal));
        if (pObj) {
          upd.puesto_id = pObj.puesto_id;
          upd.puesto = pObj.puesto;
          if (!upd.unidad && pObj.departamento) upd.unidad = pObj.departamento;
        }
      }
      if (respVal.trim()) {
        const rNorm = normText(respVal);
        if (rNorm === "SIN ASIGNAR") {
          upd.cod_personal = "";
          upd.responsable = "Sin Asignar";
        } else if (state.personalLookup.has(rNorm)) {
          const p = state.personalLookup.get(rNorm);
          upd.cod_personal = p.cod_personal;
          upd.responsable = p.personal;
        } else {
          showToast("El responsable debe coincidir con el padrón oficial.");
          return;
        }
      }
      if (estVal) upd.estado_activo = estVal;

      let count = 0;
      state.selectedUids.forEach((uid) => {
        const eff = findWorkingItemByUid(uid);
        if (!eff) return;
        const rowUpd = { ...upd };
        if (rowUpd.id_sucursal && !rowUpd.puesto_id) {
          const ctx = getContextForSucursal(rowUpd.id_sucursal);
          const currP = eff.puesto_id ? state.puestoById.get(Number(eff.puesto_id)) : null;
          if (!currP || currP.tipo_contexto !== ctx) {
            rowUpd.puesto_id = null;
            rowUpd.puesto = "";
            if (!rowUpd.unidad) rowUpd.unidad = "";
          }
        }
        updateField(uid, rowUpd);
        count++;
      });

      document.getElementById("batchSucursal").value = "";
      document.getElementById("batchUnidad").value = "";
      document.getElementById("batchPuesto").value = "";
      document.getElementById("batchResponsable").value = "";
      document.getElementById("batchEstado").value = "";
      state.selectedUids.clear();
      refreshBatchCascadeOptions();
      renderAll(true);
      showToast(`Cambios aplicados a ${count} bien(es).`);
    });

    // Descargas, Envío GitHub y Borrador
    document.getElementById("btnTokenConfig").addEventListener("click", openTokenModal);
    document.getElementById("btnCloseTokenModal").addEventListener("click", () => document.getElementById("tokenModal").classList.add("hidden"));
    document.getElementById("btnCancelToken").addEventListener("click", () => document.getElementById("tokenModal").classList.add("hidden"));
    document.getElementById("btnSaveTestToken").addEventListener("click", saveAndTestToken);
    document.getElementById("btnRemoveToken").addEventListener("click", () => {
      clearGhToken();
      renderHeaderAndTabs();
      document.getElementById("tokenModal").classList.add("hidden");
      showToast("Token eliminado del navegador.");
    });

    document.getElementById("btnPushGithub").addEventListener("click", openPushConfirmModal);
    document.getElementById("btnClosePushModal").addEventListener("click", () => document.getElementById("pushConfirmModal").classList.add("hidden"));
    document.getElementById("btnCancelPush").addEventListener("click", () => document.getElementById("pushConfirmModal").classList.add("hidden"));
    document.getElementById("btnConfirmPush").addEventListener("click", confirmPushToGithub);

    const refreshIfVisible = () => {
      if (!document.hidden && sessionOpen) loadRemotePendingFromGitHub();
    };
    document.addEventListener("visibilitychange", refreshIfVisible);
    setInterval(refreshIfVisible, 90000);
    document.getElementById("btnRefreshRemoteChanges").addEventListener("click", async () => {
      const previousCutoff = state.catalogos.generado_en;
      const result = await loadRemotePendingFromGitHub();
      if (result?.cleared) {
        showToast(`${result.cleared} registro(s) confirmados por Patrimonio y retirados del borrador.`);
      } else if (state.catalogos.generado_en !== previousCutoff) {
        showToast("Base maestra actualizada desde APP Activos Fijos.");
      } else if (result === "ok") {
        showToast(remotePending.size ? `Base maestra al día · ${remotePending.size} bien(es) pendientes de revisión.` : "Base maestra al día. Sin envíos pendientes.");
      }
    });
    document.getElementById("btnViewRemoteChanges").addEventListener("click", showRemoteChanges);
    document.getElementById("btnCloseRemoteChanges").addEventListener("click", () => {
      document.getElementById("remoteChangesModal").classList.add("hidden");
      (remotePending.size ? document.getElementById("btnViewRemoteChanges") : document.getElementById("btnRefreshRemoteChanges")).focus();
    });
    document.getElementById("btnExportPdf").addEventListener("click", exportVerificationPDF);
    document.getElementById("btnExportExcel").addEventListener("click", exportExcelTable);
    document.getElementById("btnClearDraft").addEventListener("click", () => {
      const cnt = Object.keys(state.drafts).length + state.newItems.length + Object.keys(state.deletions).length;
      if (cnt === 0) return;
      if (!confirm(`¿Descartar los ${cnt} registro(s) pendientes (ediciones, bienes nuevos y eliminaciones) guardados en este navegador?`)) return;
      state.drafts = {};
      state.newItems = [];
      state.deletions = {};
      sentDrafts = {};
      persistDrafts();
      renderAll();
      showToast("Borrador local limpiado.");
    });

    // Modal Agregar Nuevo Bien en Campo
    const populateNewAssetSubcategories = (catName) => {
      const subSel = document.getElementById("newSubcategoria");
      const subs = state.catalogos.categorias
        .filter((c) => !catName || c.categoria === catName)
        .sort((a, b) => a.subcategoria.localeCompare(b.subcategoria, "es"));
      subSel.innerHTML = `<option value="">— Seleccionar Subcategoría —</option>` +
        subs.map((c) => `<option value="${c.cod_categoria}">${escapeHtml(c.subcategoria)}</option>`).join("");
      document.getElementById("newPlacaWrap").classList.add("hidden");
    };

    const populateNewAssetCascade = () => {
      const sucVal = document.getElementById("newSucursal").value;
      const ctx = sucVal ? getContextForSucursal(sucVal) : null;
      const uSel = document.getElementById("newUnidad");
      const prevU = uSel.value;
      const unidades = getUnidadesForContext(ctx);
      const nextU = unidades.includes(prevU) ? prevU : "";
      uSel.innerHTML = `<option value="">— Seleccionar Unidad Orgánica —</option>` +
        unidades.map((u) => `<option value="${escapeHtml(u)}" ${u === nextU ? "selected" : ""}>${escapeHtml(u)}</option>`).join("");

      const pSel = document.getElementById("newPuesto");
      const prevP = pSel.value;
      const puestos = getPuestosFor(ctx, nextU || null);
      pSel.innerHTML = `<option value="">— Seleccionar Puesto —</option>` +
        puestos.map((p) => `<option value="${p.puesto_id}" ${String(p.puesto_id) === String(prevP) ? "selected" : ""}>${nextU ? escapeHtml(p.puesto) : `${escapeHtml(p.departamento)} · ${escapeHtml(p.puesto)}`}</option>`).join("");
    };

    const checkNewAssetSerieDuplicate = () => {
      const warnEl = document.getElementById("newSerieWarning");
      const valNorm = normText(document.getElementById("newSerie").value);
      const IGNORED = new Set(["", "-", "S/S", "SS", "SIN SERIE", "SN", "S/N", "NA", "N/A", "NONE", "NO TIENE"]);
      if (valNorm.length < 3 || IGNORED.has(valNorm)) {
        warnEl.classList.add("hidden");
        warnEl.textContent = "";
        return;
      }
      const hits = getAllWorkingItems().filter((it) => normText(it.numero_serie) === valNorm);
      if (hits.length === 0) {
        warnEl.classList.add("hidden");
        warnEl.textContent = "";
        return;
      }
      const previewHits = hits.slice(0, 3).map((h) => `${h.cod_patrimonial} (${h.sucursal || "—"} · ${h.denominacion})`).join("; ");
      warnEl.textContent = `⚠ Atención: esta serie ya coincide con ${hits.length} registro(s) en inventario: ${previewHits}. Verifica que no sea duplicado.`;
      warnEl.classList.remove("hidden");
    };

    const setNewAssetType = (type) => {
      document.getElementById("newSubModulo").value = type;
      document.getElementById("newPropietarioWrap").classList.toggle("hidden", type !== "TERCERO");
      document.getElementById("newEstado").value = type === "SOBRANTE" ? "REGULAR" : "BUENO";
    };

    const openAddAssetModal = (type) => {
      document.getElementById("addAssetForm").reset();
      document.getElementById("newAssetError").classList.add("hidden");
      document.getElementById("newSerieWarning").classList.add("hidden");

      const sucSel = document.getElementById("newSucursal");
      sucSel.innerHTML = `<option value="">— Seleccionar Sucursal —</option>` +
        state.catalogos.sucursales.map(
          (s) => `<option value="${s.id_sucursal}" ${String(s.id_sucursal) === String(state.activeSucursalId) ? "selected" : ""}>${escapeHtml(s.sucursal)} (${escapeHtml(s.localidad)})</option>`
        ).join("");

      const estSel = document.getElementById("newEstado");
      estSel.innerHTML = state.catalogos.estados.filter((estado) => estado !== "FALTANTE").map(
        (e) => `<option value="${escapeHtml(e)}" ${e === "REGULAR" ? "selected" : ""}>${escapeHtml(e)}</option>`
      ).join("");

      const catSel = document.getElementById("newCategoria");
      const catNames = Array.from(new Set(state.catalogos.categorias.map((c) => c.categoria))).sort((a, b) => a.localeCompare(b, "es"));
      catSel.innerHTML = `<option value="">— Seleccionar Categoría —</option>` +
        catNames.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");
      populateNewAssetSubcategories("");
      populateNewAssetCascade();

      setNewAssetType(type);
      document.getElementById("newPlacaWrap").classList.add("hidden");
      document.getElementById("addAssetModal").classList.remove("hidden");
    };

    document.querySelectorAll("[data-new-asset]").forEach((button) => {
      button.addEventListener("click", () => openAddAssetModal(button.dataset.newAsset));
    });
    document.getElementById("btnCloseAddAsset").addEventListener("click", () => document.getElementById("addAssetModal").classList.add("hidden"));
    document.getElementById("btnCancelAddAsset").addEventListener("click", () => document.getElementById("addAssetModal").classList.add("hidden"));

    document.getElementById("newSubModulo").addEventListener("change", (e) => setNewAssetType(e.target.value));
    document.getElementById("newSucursal").addEventListener("change", () => {
      document.getElementById("newUnidad").value = "";
      document.getElementById("newPuesto").value = "";
      populateNewAssetCascade();
    });
    document.getElementById("newUnidad").addEventListener("change", () => {
      document.getElementById("newPuesto").value = "";
      populateNewAssetCascade();
    });
    document.getElementById("newCategoria").addEventListener("change", (e) => {
      populateNewAssetSubcategories(e.target.value);
    });
    document.getElementById("newSubcategoria").addEventListener("change", (e) => {
      const catObj = e.target.value ? state.categoriaById.get(Number(e.target.value)) : null;
      if (catObj && !document.getElementById("newCategoria").value) {
        document.getElementById("newCategoria").value = catObj.categoria;
      }
      document.getElementById("newPlacaWrap").classList.toggle("hidden", !(catObj && catObj.c_cont_3 === "334"));
    });
    document.getElementById("newSerie").addEventListener("input", checkNewAssetSerieDuplicate);

    document.getElementById("addAssetForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const errBox = document.getElementById("newAssetError");
      errBox.classList.add("hidden");

      const subModulo = document.getElementById("newSubModulo").value || "SOBRANTE";
      const sucVal = document.getElementById("newSucursal").value;
      const catIdVal = document.getElementById("newSubcategoria").value;
      const denom = document.getElementById("newDenominacion").value.trim().toUpperCase();
      const estado = document.getElementById("newEstado").value;

      if (!sucVal) { errBox.textContent = "Seleccione la sucursal."; errBox.classList.remove("hidden"); return; }
      if (!catIdVal) { errBox.textContent = "Seleccione la categoría y subcategoría."; errBox.classList.remove("hidden"); return; }
      if (!denom) { errBox.textContent = "Ingrese la denominación del bien."; errBox.classList.remove("hidden"); return; }

      const sucObj = state.sucursalById.get(Number(sucVal));
      const catObj = state.categoriaById.get(Number(catIdVal));
      const uniVal = document.getElementById("newUnidad").value || "";
      const pstIdVal = document.getElementById("newPuesto").value ? Number(document.getElementById("newPuesto").value) : null;
      const pObj = pstIdVal ? state.puestoById.get(pstIdVal) : null;
      const effUni = uniVal || (pObj ? pObj.departamento : "");

      const respInput = document.getElementById("newResponsable").value.trim();
      const respNorm = normText(respInput);
      let codPersonal = "";
      let respFinal = "Sin Asignar";
      if (respNorm && respNorm !== "SIN ASIGNAR") {
        if (state.personalLookup.has(respNorm)) {
          const pers = state.personalLookup.get(respNorm);
          codPersonal = pers.cod_personal;
          respFinal = pers.personal;
        } else if (subModulo === "TERCERO") {
          respFinal = respInput.toUpperCase();
        } else {
          errBox.textContent = "El responsable debe coincidir con el padrón oficial o dejarse vacío ('Sin Asignar').";
          errBox.classList.remove("hidden");
          return;
        }
      }

      const propietarioManual = subModulo === "TERCERO" ? document.getElementById("newPropietario").value.trim().toUpperCase() : "";
      const uid = `NEW:${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const tipoLabelMap = {
        SOBRANTE: "NUEVO SOBRANTE",
        CONTROL: "NUEVO BIEN CONTROL",
        TERCERO: "NUEVO TERCERO",
      };

      const newItem = {
        uid,
        origen_tabla: "NUEVO_CAMPO",
        sub_modulo: subModulo,
        cod_patrimonial: "POR ASIGNAR",
        tipo_origen: tipoLabelMap[subModulo] || "NUEVO SOBRANTE",
        cod_categoria: catObj ? catObj.cod_categoria : Number(catIdVal),
        categoria: catObj ? catObj.categoria : "",
        subcategoria: catObj ? catObj.subcategoria : "",
        denominacion: denom,
        marca: document.getElementById("newMarca").value.trim(),
        modelo: document.getElementById("newModelo").value.trim(),
        numero_serie: document.getElementById("newSerie").value.trim(),
        color: document.getElementById("newColor").value.trim(),
        placa: document.getElementById("newPlaca").value.trim().toUpperCase(),
        id_sucursal: Number(sucVal),
        sucursal: sucObj ? sucObj.sucursal : "",
        localidad: sucObj ? sucObj.localidad : "",
        unidad: effUni,
        puesto_id: pstIdVal,
        puesto: pObj ? pObj.puesto : "",
        cod_personal: codPersonal,
        responsable: respFinal,
        propietario_manual: propietarioManual,
        estado_activo: estado || "REGULAR",
        observaciones: document.getElementById("newObservaciones").value.trim(),
        _isNew: true,
        _isModified: true,
        _changedFields: ["denominacion", "id_sucursal", "estado_activo"],
        updated_at: new Date().toISOString(),
      };

      state.newItems.unshift(newItem);
      persistDrafts();
      if (subModulo === "SOBRANTE" || subModulo === "CONTROL") state.activePill = subModulo;

      if (state.activeSucursalId !== "ALL" && String(state.activeSucursalId) !== String(newItem.id_sucursal)) {
        state.activeSucursalId = String(newItem.id_sucursal);
        refreshBatchCascadeOptions();
      }

      document.getElementById("addAssetModal").classList.add("hidden");
      renderAll();
      showToast(`✓ Bien agregado como ${subModulo} en ${sucObj ? sucObj.sucursal : "borrador"}.`);
    });

    // Scroll continuo sin paginación
    const scrollBox = document.getElementById("tableScroll");
    if (scrollBox) {
      scrollBox.addEventListener("scroll", () => {
        if (scrollBox.scrollTop + scrollBox.clientHeight >= scrollBox.scrollHeight - 500) {
          appendMoreRows(SCROLL_CHUNK);
        }
      });
    }
    document.getElementById("btnLoadAllRows").addEventListener("click", () => appendMoreRows(Infinity));
    document.getElementById("btnScrollTop").addEventListener("click", () => {
      if (scrollBox) scrollBox.scrollTo({ top: 0, behavior: "smooth" });
    });
  }

  // Arranque
  bindAccessEvents();
  bindEvents();
})();
