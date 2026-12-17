import asyncio
import hashlib
import json
import os
import re
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Dict, List, Optional

import openpyxl
from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import get_current_user
from app.schemas.activos import ESTADOS_INVENTARIO

router = APIRouter()


def _serialize_row(row_mapping) -> dict:
    d = dict(row_mapping)
    for k, v in d.items():
        if isinstance(v, Decimal):
            d[k] = float(v)
        elif isinstance(v, (date, datetime)):
            d[k] = v.isoformat()
    return d


async def _log_campo_auditoria(
    db: AsyncSession,
    usuario: str,
    tabla_origen: str,
    registro_id: str,
    campo: str,
    valor_anterior: Any,
    valor_nuevo: Any,
    tipo_modificacion: str,
    motivo: Optional[str] = None,
    id_lote: Optional[int] = None,
):
    await db.execute(
        text("""
            INSERT INTO af.fct_auditoria_campos (
                usuario, tabla_origen, registro_id, campo_modificado,
                valor_anterior, valor_nuevo, tipo_modificacion, motivo, id_lote
            )
            VALUES (
                :usuario, :tabla, :reg_id, :campo,
                :val_ant, :val_nvo, :tipo, :motivo, :id_lote
            )
        """),
        {
            "usuario": usuario or "sistema",
            "tabla": tabla_origen,
            "reg_id": str(registro_id),
            "campo": campo,
            "val_ant": None if valor_anterior is None else str(valor_anterior),
            "val_nvo": None if valor_nuevo is None else str(valor_nuevo),
            "tipo": tipo_modificacion,
            "motivo": motivo,
            "id_lote": id_lote,
        },
    )


# ═══════════════════════════════════════════════════════════
# 1. VISTA UNIFICADA DE VEHÍCULOS (ACTIVOS FIJOS + REGULARIZACIÓN)
# ═══════════════════════════════════════════════════════════

@router.get("/vehiculos-completo", tags=["Vehículos"])
async def get_vehiculos_completo(db: AsyncSession = Depends(get_db)):
    """
    Retorna la flota vehicular completa integrando Activos Fijos y
    vehículos en REGULARIZACIÓN -> Conciliación (manteniendo SOAT, RT y PDFs).
    """
    res = await db.execute(
        text("SELECT * FROM af.vw_vehiculos_completo ORDER BY sucursal NULLS LAST, denominacion")
    )
    return [_serialize_row(r._mapping) for r in res.fetchall()]


# ═══════════════════════════════════════════════════════════
# 2. MÓDULO REGULARIZACIÓN (CONCILIACION, SOBRANTE, FALTANTE, TERCERO, CONTROL)
# ═══════════════════════════════════════════════════════════

VALID_ESTADOS_FISICOS = set(ESTADOS_INVENTARIO)


def _normalize_estado_activo(val: Optional[str], default: str = "REGULAR") -> str:
    clean = (val or "").strip().upper()
    return clean if clean in VALID_ESTADOS_FISICOS else default


class RegularizacionPayload(BaseModel):
    sub_modulo: str = Field(..., pattern="^(CONCILIACION|SOBRANTE|FALTANTE|TERCERO|CONTROL)$")
    estado_regularizacion: Optional[str] = "PENDIENTE"
    cod_patrimonial: Optional[str] = None
    cod_patrimonial_anterior: Optional[str] = None
    cod_categoria: Optional[int] = None
    denominacion: str
    color: Optional[str] = None
    marca: Optional[str] = None
    modelo: Optional[str] = None
    numero_serie: Optional[str] = None
    caracteristicas_accesorios: Optional[str] = None
    vida_util_anios: Optional[int] = 0
    id_sucursal: Optional[int] = None
    localidad: Optional[str] = None
    unidad: Optional[str] = None
    puesto_id: Optional[int] = None
    puesto_origen: Optional[str] = None
    cod_personal: Optional[str] = None
    responsable_origen: Optional[str] = None
    propietario_manual: Optional[str] = None
    fecha_ingreso: Optional[date] = None
    fecha_salida: Optional[date] = None
    fecha_alta_factura: Optional[date] = None
    fecha_registro_contable: Optional[date] = None
    fecha_asignacion: Optional[date] = None
    n_acta: Optional[str] = None
    valor_en_libros: Optional[Decimal] = Decimal("0")
    valor_residual: Optional[Decimal] = Decimal("1")
    cuenta_contable: Optional[str] = None
    centro_costo: Optional[str] = None
    estado_activo: Optional[str] = "REGULAR"
    valor_tasacion_niif: Optional[Decimal] = None
    fecha_tasacion_niif: Optional[date] = None
    perito_tasador: Optional[str] = None
    nro_informe_tasacion: Optional[str] = None
    vida_util_tasada: Optional[int] = None
    observaciones: Optional[str] = None
    motivo_cambio: Optional[str] = None
    # Campos opcionales para bienes vehiculares (af.fct_vehiculo_detalle)
    placa: Optional[str] = None
    nro_motor: Optional[str] = None
    nro_chasis: Optional[str] = None
    anio_fabricacion: Optional[int] = None
    combustible: Optional[str] = None
    tipo_vehiculo: Optional[str] = None


VEHICULO_FIELDS = ("placa", "nro_motor", "nro_chasis", "anio_fabricacion", "combustible", "tipo_vehiculo")


async def _upsert_vehiculo_detalle(db: AsyncSession, cod_patrimonial: str, veh_data: Dict[str, Any]):
    has_any = any(v is not None and str(v).strip() != "" for v in veh_data.values())
    if not has_any:
        return
    await db.execute(
        text("""
            INSERT INTO af.fct_vehiculo_detalle (
                cod_patrimonial, placa, nro_motor, nro_chasis,
                anio_fabricacion, combustible, tipo_vehiculo
            )
            VALUES (
                :cod, :placa, :nro_motor, :nro_chasis,
                :anio_fabricacion, :combustible, :tipo_vehiculo
            )
            ON CONFLICT (cod_patrimonial) DO UPDATE SET
                placa = COALESCE(EXCLUDED.placa, af.fct_vehiculo_detalle.placa),
                nro_motor = COALESCE(EXCLUDED.nro_motor, af.fct_vehiculo_detalle.nro_motor),
                nro_chasis = COALESCE(EXCLUDED.nro_chasis, af.fct_vehiculo_detalle.nro_chasis),
                anio_fabricacion = COALESCE(EXCLUDED.anio_fabricacion, af.fct_vehiculo_detalle.anio_fabricacion),
                combustible = COALESCE(EXCLUDED.combustible, af.fct_vehiculo_detalle.combustible),
                tipo_vehiculo = COALESCE(EXCLUDED.tipo_vehiculo, af.fct_vehiculo_detalle.tipo_vehiculo),
                updated_at = now()
        """),
        {
            "cod": cod_patrimonial,
            "placa": (veh_data.get("placa") or "").strip().upper() or None,
            "nro_motor": (veh_data.get("nro_motor") or "").strip().upper() or None,
            "nro_chasis": (veh_data.get("nro_chasis") or "").strip().upper() or None,
            "anio_fabricacion": veh_data.get("anio_fabricacion") or None,
            "combustible": (veh_data.get("combustible") or "").strip().upper() or None,
            "tipo_vehiculo": (veh_data.get("tipo_vehiculo") or "").strip().upper() or None,
        },
    )


class IncorporarActivoPayload(BaseModel):
    cod_patrimonial_final: str
    documento_tipo: str = Field("INCORPORACION", pattern="^(COMPRA|INCORPORACION|OBRA)$")
    n_doc: str
    cod_categoria: int
    cuenta_contable: str
    centro_costo: Optional[str] = None
    id_sucursal: int
    unidad: Optional[str] = None
    puesto_id: Optional[int] = None
    cod_personal: Optional[str] = None
    denominacion: Optional[str] = None
    estado_activo: Optional[str] = "BUENO"
    fecha_alta_factura: date
    fecha_registro_contable: Optional[date] = None
    fecha_asignacion: Optional[date] = None
    valor_en_libros: Decimal = Field(..., ge=0)
    valor_residual: Decimal = Field(Decimal("1.0000"), ge=0)
    vida_util_anios: int = Field(..., ge=0, le=100)
    # Datos de tasación NIC 16 / NIIF 13 (obligatorio recomendado para sobrantes)
    es_tasacion_niif: bool = False
    perito_tasador: Optional[str] = None
    nro_informe_tasacion: Optional[str] = None
    observaciones_incorporacion: Optional[str] = None


@router.get("/regularizacion", tags=["Regularización"])
async def list_regularizacion(
    sub_modulo: Optional[str] = Query(None),
    estado_regularizacion: Optional[str] = Query(None),
    include_incorporados: bool = Query(False),
    db: AsyncSession = Depends(get_db),
):
    where_clauses = []
    params: Dict[str, Any] = {}
    if sub_modulo and sub_modulo.upper() != "ALL":
        where_clauses.append("sub_modulo = :sub_modulo")
        params["sub_modulo"] = sub_modulo.upper()
    if estado_regularizacion and estado_regularizacion.upper() != "ALL":
        where_clauses.append("estado_regularizacion = :estado")
        params["estado"] = estado_regularizacion.upper()
    elif not include_incorporados:
        where_clauses.append("estado_regularizacion <> 'INCORPORADO'")
        where_clauses.append("NOT (sub_modulo = 'FALTANTE' AND estado_regularizacion = 'DESCARTADO')")

    where_sql = f"WHERE {' AND '.join(where_clauses)}" if where_clauses else ""
    res = await db.execute(
        text(f"SELECT * FROM af.vw_regularizacion_detalle {where_sql} ORDER BY id_regularizacion DESC"),
        params,
    )
    return [_serialize_row(r._mapping) for r in res.fetchall()]


@router.get("/regularizacion/resumen", tags=["Regularización"])
async def get_regularizacion_resumen(db: AsyncSession = Depends(get_db)):
    res = await db.execute(
        text("""
            SELECT
                sub_modulo,
                COUNT(*) FILTER (WHERE estado_regularizacion <> 'INCORPORADO'
                    AND NOT (sub_modulo = 'FALTANTE' AND estado_regularizacion = 'DESCARTADO')) AS activos,
                COUNT(*) FILTER (WHERE estado_regularizacion = 'INCORPORADO') AS incorporados,
                COUNT(*) FILTER (WHERE flag_calidad IS NOT NULL AND flag_calidad NOT IN ('OK', 'VEHICULO') AND estado_regularizacion <> 'INCORPORADO') AS observados
            FROM af.fct_regularizacion
            GROUP BY sub_modulo
        """)
    )
    return [_serialize_row(r._mapping) for r in res.fetchall()]


@router.get("/regularizacion/generar-codigo/{sub_modulo}", tags=["Regularización"])
async def generar_codigo_regularizacion(
    sub_modulo: str,
    cod_categoria: Optional[int] = None,
    db: AsyncSession = Depends(get_db),
):
    sub = sub_modulo.upper()
    if sub == "SOBRANTE":
        c3 = "330"
        if cod_categoria:
            c_res = await db.execute(
                text("SELECT c_cont_3 FROM af.dim_categoria WHERE cod_categoria = :c"),
                {"c": cod_categoria},
            )
            row = c_res.fetchone()
            if row and row[0]:
                c3 = str(row[0])
        prefix = f"SOB-{c3}-"
        pad = 4
    elif sub == "TERCERO":
        prefix = "TER-"
        pad = 5
    elif sub == "CONTROL":
        prefix = "CON-"
        pad = 5
    else:
        prefix = "REG-"
        pad = 5

    res = await db.execute(
        text("""
            SELECT cod_patrimonial FROM af.fct_regularizacion WHERE cod_patrimonial LIKE :p
            UNION ALL
            SELECT cod_patrimonial_anterior FROM af.fct_regularizacion WHERE cod_patrimonial_anterior LIKE :p
            UNION ALL
            SELECT valor_anterior FROM af.fct_auditoria_campos
            WHERE tabla_origen = 'af.fct_regularizacion' AND campo_modificado = 'cod_patrimonial'
              AND valor_anterior LIKE :p
            UNION ALL
            SELECT cod_patrimonial FROM af.fct_registro_activos WHERE cod_patrimonial LIKE :p
            UNION ALL
            SELECT cod_patrimonial FROM af.fct_inventario_fisico WHERE cod_patrimonial LIKE :p
            UNION ALL
            SELECT cod_patrimonial FROM af.fct_bienes_terceros WHERE cod_patrimonial LIKE :p
        """),
        {"p": f"{prefix}%"},
    )
    max_seq = 0
    pattern = re.compile(rf"^{re.escape(prefix)}(\d+)$")
    for (code,) in res.fetchall():
        m = pattern.match(str(code or ""))
        if m:
            max_seq = max(max_seq, int(m.group(1)))
    siguiente = max_seq + 1
    return {"codigo": f"{prefix}{siguiente:0{pad}d}", "siguiente": siguiente}


@router.get("/regularizacion/buscar-activo/{cod_patrimonial}", tags=["Regularización"])
async def buscar_activo_para_faltante(
    cod_patrimonial: str,
    db: AsyncSession = Depends(get_db),
):
    """
    Busca un bien registrado en Activos Fijos por su código patrimonial para precargar
    automáticamente todos sus datos al registrarlo en la sub-pestaña Faltantes.
    """
    cod = cod_patrimonial.strip()
    res = await db.execute(
        text("""
            SELECT
                a.cod_patrimonial,
                a.cod_categoria,
                c.categoria,
                c.subcategoria,
                c.c_cont_3,
                a.denominacion,
                a.color,
                a.marca,
                a.modelo,
                a.numero_serie,
                a.caracteristicas_accesorios,
                a.vida_util_anios,
                a.id_sucursal,
                s.sucursal,
                COALESCE(l.localidad, s.sucursal) AS localidad,
                a.unidad,
                a.puesto_id,
                p.puesto,
                a.cod_personal,
                pers.personal AS responsable,
                a.fecha_alta_factura,
                a.fecha_registro_contable,
                a.fecha_asignacion,
                a.valor_en_libros,
                a.valor_residual,
                a.cuenta_contable,
                a.centro_costo,
                a.estado_activo,
                a.n_acta,
                v.placa,
                v.nro_motor,
                v.nro_chasis,
                v.anio_fabricacion,
                v.combustible,
                v.tipo_vehiculo,
                EXISTS (
                    SELECT 1 FROM af.fct_regularizacion r
                    WHERE r.cod_patrimonial = a.cod_patrimonial
                      AND r.sub_modulo = 'FALTANTE'
                      AND r.estado_regularizacion <> 'INCORPORADO'
                ) AS ya_en_faltantes
            FROM af.fct_registro_activos a
            LEFT JOIN af.dim_categoria c ON c.cod_categoria = a.cod_categoria
            LEFT JOIN af.dim_sucursal s ON s.id_sucursal = a.id_sucursal
            LEFT JOIN af.dim_localidad l ON l.id_localidad = s.id_localidad
            LEFT JOIN af.dim_puesto p ON p.puesto_id = a.puesto_id
            LEFT JOIN af.dim_personal pers ON pers.cod_personal = a.cod_personal
            LEFT JOIN af.fct_vehiculo_detalle v ON v.cod_patrimonial = a.cod_patrimonial
            WHERE UPPER(TRIM(a.cod_patrimonial)) = UPPER(:cod)
            LIMIT 1
        """),
        {"cod": cod},
    )
    row = res.fetchone()
    if not row:
        raise HTTPException(
            status_code=404,
            detail=f"No se encontró ningún activo registrado con el código patrimonial '{cod}'.",
        )
    return _serialize_row(row._mapping)


@router.post("/regularizacion", status_code=status.HTTP_201_CREATED, tags=["Regularización"])
async def create_regularizacion(
    payload: RegularizacionPayload,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    usuario = current_user.get("email") or current_user.get("sub") or "usuario"
    cod = (payload.cod_patrimonial or "").strip()
    if payload.sub_modulo == "CONTROL":
        await db.execute(text("SET LOCAL lock_timeout = '8s'"))
        await db.execute(text("LOCK TABLE af.fct_regularizacion IN SHARE ROW EXCLUSIVE MODE"))
        cod = (await generar_codigo_regularizacion("CONTROL", db=db))["codigo"]
    if not cod and payload.sub_modulo == "FALTANTE":
        raise HTTPException(status_code=422, detail="El faltante requiere un código patrimonial registrado en Activos Fijos.")
    if not cod:
        gen = await generar_codigo_regularizacion(payload.sub_modulo, payload.cod_categoria, db)
        cod = gen["codigo"]

    exists = await db.execute(
        text("SELECT 1 FROM af.fct_regularizacion WHERE cod_patrimonial = :c"),
        {"c": cod},
    )
    if exists.fetchone():
        raise HTTPException(status_code=400, detail=f"Ya existe un registro en Regularización con el código '{cod}'.")

    if payload.sub_modulo == "FALTANTE":
        act_ex = await db.execute(
            text("SELECT 1 FROM af.fct_registro_activos WHERE cod_patrimonial = :c"),
            {"c": cod},
        )
        if not act_ex.fetchone():
            raise HTTPException(status_code=404, detail=f"El código '{cod}' no existe en Activos Fijos para registrarse como Faltante.")

    data = payload.model_dump()
    data["cod_patrimonial"] = cod
    data["estado_activo"] = _normalize_estado_activo(
        data.get("estado_activo"),
        default="BUENO" if payload.sub_modulo in ("TERCERO", "CONTROL") else "REGULAR",
    )
    data.pop("motivo_cambio", None)
    veh_data = {k: data.pop(k, None) for k in VEHICULO_FIELDS}

    cols = ", ".join(data.keys())
    vals = ", ".join(f":{k}" for k in data.keys())
    try:
        res = await db.execute(
            text(f"INSERT INTO af.fct_regularizacion ({cols}) VALUES ({vals}) RETURNING id_regularizacion"),
            data,
        )
        new_id = res.scalar_one()
        if payload.sub_modulo != "FALTANTE":
            await _upsert_vehiculo_detalle(db, cod, veh_data)
        await _log_campo_auditoria(
            db, usuario, "af.fct_regularizacion", cod, "registro", None,
            f"sub_modulo={payload.sub_modulo}", "CREACION", payload.motivo_cambio or "Registro manual"
        )
        await db.commit()
        view_res = await db.execute(
            text("SELECT * FROM af.vw_regularizacion_detalle WHERE id_regularizacion = :id"),
            {"id": new_id},
        )
        return _serialize_row(view_res.fetchone()._mapping)
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al crear registro en Regularización: {str(e)}")


@router.put("/regularizacion/{id_reg}", tags=["Regularización"])
async def update_regularizacion(
    id_reg: int,
    payload: RegularizacionPayload,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    usuario = current_user.get("email") or current_user.get("sub") or "usuario"
    curr_res = await db.execute(
        text("SELECT * FROM af.fct_regularizacion WHERE id_regularizacion = :id"),
        {"id": id_reg},
    )
    curr = curr_res.fetchone()
    if not curr:
        raise HTTPException(status_code=404, detail="Registro de Regularización no encontrado.")
    curr_dict = dict(curr._mapping)

    updates = payload.model_dump(exclude_unset=True)
    if "estado_activo" in updates:
        updates["estado_activo"] = _normalize_estado_activo(
            updates.get("estado_activo"),
            default="BUENO" if curr_dict.get("sub_modulo") in ("TERCERO", "CONTROL") else "REGULAR",
        )
    motivo = updates.pop("motivo_cambio", None) or "Actualización en Regularización"
    updates.pop("cod_patrimonial", None)  # Regla 1: no modificar código patrimonial automáticamente
    veh_data = {k: updates.pop(k, None) for k in VEHICULO_FIELDS if k in updates}

    if not updates and not veh_data:
        view_res = await db.execute(
            text("SELECT * FROM af.vw_regularizacion_detalle WHERE id_regularizacion = :id"),
            {"id": id_reg},
        )
        return _serialize_row(view_res.fetchone()._mapping)

    try:
        if updates:
            set_clause = ", ".join(f"{k} = :{k}" for k in updates.keys())
            params = {**updates, "id": id_reg}
            await db.execute(
                text(f"UPDATE af.fct_regularizacion SET {set_clause} WHERE id_regularizacion = :id"),
                params,
            )
            for campo, nuevo_val in updates.items():
                ant_val = curr_dict.get(campo)
                if str(ant_val or "") != str(nuevo_val or ""):
                    await _log_campo_auditoria(
                        db, usuario, "af.fct_regularizacion", curr_dict["cod_patrimonial"],
                        campo, ant_val, nuevo_val, "MODIFICACION", motivo
                    )
        if veh_data and curr_dict.get("sub_modulo") != "FALTANTE":
            await _upsert_vehiculo_detalle(db, curr_dict["cod_patrimonial"], veh_data)
        await db.commit()
        view_res = await db.execute(
            text("SELECT * FROM af.vw_regularizacion_detalle WHERE id_regularizacion = :id"),
            {"id": id_reg},
        )
        item = _serialize_row(view_res.fetchone()._mapping)
        from app.api.endpoints import trigger_bg_sincronizar
        asyncio.create_task(trigger_bg_sincronizar())
        return item
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al actualizar registro: {str(e)}")


@router.delete("/regularizacion/{id_reg}", status_code=status.HTTP_204_NO_CONTENT, tags=["Regularización"])
async def delete_regularizacion(
    id_reg: int,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    usuario = current_user.get("email") or current_user.get("sub") or "usuario"
    curr_res = await db.execute(
        text("SELECT cod_patrimonial, sub_modulo FROM af.fct_regularizacion WHERE id_regularizacion = :id"),
        {"id": id_reg},
    )
    curr = curr_res.fetchone()
    if not curr:
        raise HTTPException(status_code=404, detail="Registro no encontrado.")
    try:
        await db.execute(text("DELETE FROM af.fct_regularizacion WHERE id_regularizacion = :id"), {"id": id_reg})
        await _log_campo_auditoria(
            db, usuario, "af.fct_regularizacion", curr.cod_patrimonial,
            "registro", f"sub_modulo={curr.sub_modulo}", "ELIMINADO", "ELIMINACION",
            "Eliminación manual en Regularización"
        )
        await db.commit()
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al eliminar registro: {str(e)}")


@router.post("/regularizacion/{id_reg}/incorporar", tags=["Regularización"])
async def incorporar_a_activo_fijo(
    id_reg: int,
    payload: IncorporarActivoPayload,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """
    Migra/incorpora un bien de REGULARIZACIÓN (Conciliación o Sobrante) hacia
    af.fct_registro_activos completando los datos contables y de tasación NIC 16.
    Mantiene integridad de vehículos (fct_vehiculo_detalle y fct_soat).
    """
    usuario = current_user.get("email") or current_user.get("sub") or "usuario"
    res = await db.execute(
        text("SELECT * FROM af.fct_regularizacion WHERE id_regularizacion = :id"),
        {"id": id_reg},
    )
    reg = res.fetchone()
    if not reg:
        raise HTTPException(status_code=404, detail="Registro de Regularización no encontrado.")
    r = dict(reg._mapping)
    if r["estado_regularizacion"] == "INCORPORADO":
        raise HTTPException(status_code=400, detail="Este registro ya fue incorporado previamente a Activos Fijos.")

    cod_final = payload.cod_patrimonial_final.strip()
    if not cod_final:
        raise HTTPException(status_code=400, detail="El código patrimonial definitivo es obligatorio.")

    # Verificar que no exista ya en fct_registro_activos
    ex_act = await db.execute(
        text("SELECT 1 FROM af.fct_registro_activos WHERE cod_patrimonial = :c"),
        {"c": cod_final},
    )
    if ex_act.fetchone():
        raise HTTPException(status_code=400, detail=f"El código patrimonial '{cod_final}' ya existe en Activos Fijos.")

    try:
        # 1. Asegurar cuenta contable en catálogo
        await db.execute(
            text("""
                INSERT INTO af.dim_cuenta_contable (cuenta_contable, descripcion, activo)
                VALUES (:cta, 'Cuenta incorporada desde Regularización', TRUE)
                ON CONFLICT (cuenta_contable) DO NOTHING
            """),
            {"cta": payload.cuenta_contable.strip()},
        )

        # 2. Asegurar documento de adquisición (COMPRA / INCORPORACION / OBRA)
        loc_res = await db.execute(
            text("SELECT COALESCE(id_localidad, 101) FROM af.dim_sucursal WHERE id_sucursal = :s"),
            {"s": payload.id_sucursal},
        )
        id_loc = loc_res.scalar() or 101
        n_doc_clean = payload.n_doc.strip()

        n_doc_compra = None
        n_doc_inc = None
        n_doc_obra = None

        # Regla de negocio: SOBRANTE siempre entra por INCORPORACION (nunca O/C, Obra ni Transferencia)
        doc_tipo_efectivo = "INCORPORACION" if r["sub_modulo"] == "SOBRANTE" else payload.documento_tipo

        if doc_tipo_efectivo == "COMPRA":
            n_doc_compra = n_doc_clean
            await db.execute(
                text("""
                    INSERT INTO af.fct_compra (n_doc, fecha_oc, id_localidad, concepto)
                    VALUES (:n, :f, :loc, :c)
                    ON CONFLICT (n_doc) DO NOTHING
                """),
                {"n": n_doc_clean, "f": payload.fecha_alta_factura, "loc": id_loc, "c": payload.observaciones_incorporacion or "Regularización de Activo"},
            )
        elif doc_tipo_efectivo == "OBRA":
            n_doc_obra = n_doc_clean
            await db.execute(
                text("""
                    INSERT INTO af.fct_obra (n_doc, fecha_doc, id_localidad, fecha_alta, concepto)
                    VALUES (:n, :f, :loc, :f, :c)
                    ON CONFLICT (n_doc) DO NOTHING
                """),
                {"n": n_doc_clean, "f": payload.fecha_alta_factura, "loc": id_loc, "c": payload.observaciones_incorporacion or "Regularización de Obra"},
            )
        else:
            n_doc_inc = n_doc_clean
            await db.execute(
                text("""
                    INSERT INTO af.fct_incorporacion_af (n_doc, fecha_doc, id_localidad, fuente_origen, origen, fecha_alta, concepto)
                    VALUES (:n, :f, :loc, :fo, :orig, :f, :c)
                    ON CONFLICT (n_doc) DO NOTHING
                """),
                {
                    "n": n_doc_clean,
                    "f": payload.fecha_alta_factura,
                    "loc": id_loc,
                    "fo": "TASACIÓN NIIF / SOBRANTE" if payload.es_tasacion_niif else "INCORPORACIÓN DE SOBRANTE",
                    "orig": f"Migrado desde {r['sub_modulo']} ({r['cod_patrimonial']})",
                    "c": payload.observaciones_incorporacion or "Incorporación desde módulo Regularización",
                },
            )

        # 3. Insertar en af.fct_registro_activos
        effective_puesto_id = payload.puesto_id if payload.puesto_id is not None else r["puesto_id"]
        p_dept = None
        if effective_puesto_id is not None:
            dept_res = await db.execute(
                text("SELECT departamento FROM af.dim_puesto WHERE puesto_id = :pid"),
                {"pid": effective_puesto_id},
            )
            p_dept = dept_res.scalar_one_or_none()
        effective_unidad = (payload.unidad or "").strip() or p_dept or r["unidad"]

        fecha_reg_cont = payload.fecha_registro_contable or payload.fecha_alta_factura
        await db.execute(
            text("""
                INSERT INTO af.fct_registro_activos (
                    cod_patrimonial, documento_tipo, n_doc_compra, n_doc_incorporacion, n_doc_obra,
                    cod_categoria, denominacion, color, marca, modelo, numero_serie,
                    caracteristicas_accesorios, vida_util_anios, id_sucursal, unidad,
                    puesto_id, cod_personal, numero_factura, fecha_ingreso, fecha_alta_factura,
                    fecha_registro_contable, fecha_asignacion, fecha_disponible_uso,
                    valor_en_libros, valor_residual, igv, informe_conformidad, n_acta,
                    estado_activo, cuenta_contable, centro_costo,
                    pdf_expediente_path, imagen_1_path, imagen_2_path, imagen_3_path, imagen_4_path
                )
                VALUES (
                    :cod, :doc_tipo, :nd_c, :nd_i, :nd_o,
                    :cat, :den, :col, :mar, :mod, :ser,
                    :car, :vu, :suc, :uni,
                    :pue, :pers, :nfac, :fingreso, :falta,
                    :freg, :fasig, :freg,
                    :val, :vres, :igv, :inf, :nacta,
                    :est, :cta, :cc,
                    :pdf, :i1, :i2, :i3, :i4
                )
            """),
            {
                "cod": cod_final,
                "doc_tipo": doc_tipo_efectivo,
                "nd_c": n_doc_compra,
                "nd_i": n_doc_inc,
                "nd_o": n_doc_obra,
                "cat": payload.cod_categoria,
                "den": (payload.denominacion or r["denominacion"]).strip().upper(),
                "col": r["color"],
                "mar": r["marca"],
                "mod": r["modelo"],
                "ser": r["numero_serie"],
                "car": r["caracteristicas_accesorios"],
                "vu": payload.vida_util_anios,
                "suc": payload.id_sucursal,
                "uni": effective_unidad,
                "pue": effective_puesto_id,
                "pers": payload.cod_personal if payload.cod_personal is not None else r["cod_personal"],
                "nfac": r["numero_factura"],
                "fingreso": r["fecha_ingreso"],
                "falta": payload.fecha_alta_factura,
                "freg": fecha_reg_cont,
                "fasig": payload.fecha_asignacion or r["fecha_asignacion"],
                "val": payload.valor_en_libros,
                "vres": payload.valor_residual,
                "igv": r["igv"],
                "inf": r["informe_conformidad"],
                "nacta": r["n_acta"],
                "est": payload.estado_activo or r["estado_activo"] or "BUENO",
                "cta": payload.cuenta_contable.strip(),
                "cc": payload.centro_costo or r["centro_costo"],
                "pdf": r["pdf_expediente_path"],
                "i1": r["imagen_1_path"],
                "i2": r["imagen_2_path"],
                "i3": r["imagen_3_path"],
                "i4": r["imagen_4_path"],
            },
        )

        # 4. Si el código patrimonial cambió y el bien tenía detalle vehicular o SOAT, actualizar su referencia
        if cod_final != r["cod_patrimonial"]:
            await db.execute(
                text("UPDATE af.fct_vehiculo_detalle SET cod_patrimonial = :n WHERE cod_patrimonial = :a"),
                {"n": cod_final, "a": r["cod_patrimonial"]},
            )
            await db.execute(
                text("UPDATE af.fct_soat SET cod_patrimonial = :n WHERE cod_patrimonial = :a"),
                {"n": cod_final, "a": r["cod_patrimonial"]},
            )

        # 5. Si corresponde a tasación NIC 16 / NIIF 13 (ej. Sobrante), registrar evento en af.fct_revaluacion_activo
        if payload.es_tasacion_niif or r["sub_modulo"] == "SOBRANTE":
            await db.execute(
                text("""
                    INSERT INTO af.fct_revaluacion_activo (
                        cod_patrimonial, fecha_revaluacion, tipo_evento, metodo_nic16,
                        valor_libros_previo, dep_acum_previa, valor_razonable, ajuste_neto,
                        excedente_ori_57, perdida_deterioro_685, vida_util_remanente_nueva,
                        valor_residual_nuevo, perito_tasador, nro_informe_tasacion,
                        observaciones, usuario
                    )
                    VALUES (
                        :cod, :frev, 'TASACION_INCORPORACION', 'VALOR_RAZONABLE_INICIAL',
                        0, 0, :vraz, :vraz,
                        :vraz, 0, :vu,
                        :vres, :perito, :inf,
                        :obs, :usr
                    )
                """),
                {
                    "cod": cod_final,
                    "frev": fecha_reg_cont,
                    "vraz": payload.valor_en_libros,
                    "vu": payload.vida_util_anios,
                    "vres": payload.valor_residual,
                    "perito": payload.perito_tasador or r.get("perito_tasador"),
                    "inf": payload.nro_informe_tasacion or r.get("nro_informe_tasacion"),
                    "obs": payload.observaciones_incorporacion or f"Incorporación por tasación desde {r['sub_modulo']} ({r['cod_patrimonial']})",
                    "usr": usuario,
                },
            )

        # 6. Marcar registro en Regularización como INCORPORADO y recalcular depreciación NIC 16
        await db.execute(
            text("""
                UPDATE af.fct_regularizacion
                SET estado_regularizacion = 'INCORPORADO',
                    migrado_a_activo_cod = :cod_final,
                    fecha_migracion = now(),
                    valor_tasacion_niif = COALESCE(:v_tas, valor_tasacion_niif),
                    perito_tasador = COALESCE(:perito, perito_tasador),
                    nro_informe_tasacion = COALESCE(:inf, nro_informe_tasacion)
                WHERE id_regularizacion = :id
            """),
            {
                "cod_final": cod_final,
                "v_tas": payload.valor_en_libros if payload.es_tasacion_niif else None,
                "perito": payload.perito_tasador,
                "inf": payload.nro_informe_tasacion,
                "id": id_reg,
            },
        )

        await db.execute(
            text("SELECT af.fn_recalcular_depreciacion(:cod)"),
            {"cod": cod_final},
        )

        await _log_campo_auditoria(
            db, usuario, "af.fct_regularizacion", r["cod_patrimonial"],
            "estado_regularizacion", r["estado_regularizacion"], f"INCORPORADO -> {cod_final}",
            "INCORPORACION_ACTIVO_FIJO", payload.observaciones_incorporacion or "Incorporado a Activos Fijos"
        )

        await db.commit()
        return {
            "status": "ok",
            "cod_patrimonial_activo": cod_final,
            "mensaje": f"Bien incorporado correctamente a Activos Fijos con código {cod_final}.",
        }
    except HTTPException:
        await db.rollback()
        raise
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al incorporar bien a Activo Fijo: {str(e)}")


# ═══════════════════════════════════════════════════════════
# 3. GESTIÓN DE LOTES DE IMPORTACIÓN Y REVERSIÓN (ROLLBACK)
# ═══════════════════════════════════════════════════════════

@router.get("/regularizacion/lotes", tags=["Regularización"])
async def list_lotes(incluir_archivados: bool = False, db: AsyncSession = Depends(get_db)):
    """Lista las cargas de Excel de Regularización. El archivo conserva sus estados y trazabilidad."""
    res = await db.execute(
        text("""
            SELECT * FROM af.fct_lote_importacion
            WHERE starts_with(codigo_lote, 'LOTE_')
              AND (:incluir_archivados OR retirado_historial_en IS NULL)
            ORDER BY id_lote DESC
        """),
        {"incluir_archivados": incluir_archivados},
    )
    return [_serialize_row(r._mapping) for r in res.fetchall()]


@router.post("/regularizacion/lotes/archivar", tags=["Regularización"])
async def archivar_historial_excel(
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """Retira de la vista principal únicamente los lotes de Excel concluidos."""
    usuario = current_user.get("email") or current_user.get("sub") or "SISTEMA"
    await db.execute(text("SET LOCAL lock_timeout = '8s'"))
    result = await db.execute(text("""
        UPDATE af.fct_lote_importacion
        SET retirado_historial_en = CURRENT_TIMESTAMP, retirado_historial_por = :usuario
        WHERE starts_with(codigo_lote, 'LOTE_')
          AND estado_lote IN ('ACTIVO', 'REVERTIDO')
          AND retirado_historial_en IS NULL
    """), {"usuario": usuario})
    await db.commit()
    return {"archivados": result.rowcount}


@router.post("/regularizacion/importar-homologado", tags=["Regularización"])
async def importar_excel_homologado(
    file: UploadFile = File(...),
    solo_sin_errores_criticos: bool = Query(False),
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """
    Importa un archivo Excel homologado (con hojas CONCILIACION y SOBRANTES o HOMOLOGADO)
    dentro de un lote versionado y 100% reversible.
    """
    usuario = current_user.get("email") or current_user.get("sub") or "usuario"
    raw_bytes = await file.read()
    file_hash = hashlib.sha256(raw_bytes).hexdigest()

    # Evitar doble carga accidental del mismo archivo activo
    dup_lote = await db.execute(
        text("SELECT codigo_lote FROM af.fct_lote_importacion WHERE hash_archivo = :h AND estado_lote = 'ACTIVO'"),
        {"h": file_hash},
    )
    existing = dup_lote.fetchone()
    if existing:
        raise HTTPException(
            status_code=409,
            detail=f"Este archivo ya fue importado en el lote activo '{existing[0]}'. Revierta ese lote primero si desea recargarlo.",
        )

    import io
    wb = openpyxl.load_workbook(io.BytesIO(raw_bytes), read_only=True, data_only=True)
    target_sheets = [s for s in wb.sheetnames if s.upper() in ("CONCILIACION", "SOBRANTES", "HOMOLOGADO")]
    if not target_sheets:
        wb.close()
        raise HTTPException(status_code=400, detail="El Excel no contiene hojas válidas (CONCILIACION, SOBRANTES o HOMOLOGADO).")

    # Si existe HOMOLOGADO, usar solo esa; si existen CONCILIACION y SOBRANTES, usar ambas
    if "HOMOLOGADO" in [s.upper() for s in target_sheets]:
        target_sheets = [s for s in target_sheets if s.upper() == "HOMOLOGADO"]
    else:
        target_sheets = [s for s in target_sheets if s.upper() in ("CONCILIACION", "SOBRANTES")]

    codigo_lote = f"LOTE_{datetime.now().strftime('%Y%m%d_%H%M%S')}"
    try:
        lote_res = await db.execute(
            text("""
                INSERT INTO af.fct_lote_importacion (
                    codigo_lote, descripcion, archivo_origen, hoja_origen, hash_archivo, usuario, estado_lote
                )
                VALUES (:cod, :desc, :arch, :hojas, :hash, :usr, 'EN_PROCESO')
                RETURNING id_lote
            """),
            {
                "cod": codigo_lote,
                "desc": f"Carga homologada desde {file.filename}",
                "arch": file.filename,
                "hojas": ", ".join(target_sheets),
                "hash": file_hash,
                "usr": usuario,
            },
        )
        id_lote = lote_res.scalar_one()

        # Cargar códigos ya existentes en af.fct_regularizacion para evitar choques
        ex_codes_res = await db.execute(text("SELECT cod_patrimonial FROM af.fct_regularizacion"))
        existing_codes = {str(r[0]).strip() for r in ex_codes_res.fetchall()}

        # Contador secuencial para sobrantes sin código
        sob_seq_res = await db.execute(text("SELECT COUNT(*) FROM af.fct_regularizacion WHERE sub_modulo = 'SOBRANTE'"))
        sob_seq = (sob_seq_res.scalar() or 0) + 1

        insertados = 0
        omitidos = 0
        observados = 0

        for sh in target_sheets:
            ws = wb[sh]
            rows_iter = ws.iter_rows(values_only=True)
            headers_raw = next(rows_iter, None)
            if not headers_raw:
                continue
            hdr = [str(h).strip().lower() if h is not None else "" for h in headers_raw]

            def val(row_t, col_name):
                if col_name in hdr:
                    idx = hdr.index(col_name)
                    if idx < len(row_t) and row_t[idx] is not None and str(row_t[idx]).strip() != "":
                        return row_t[idx]
                return None

            for r in rows_iter:
                den = val(r, "denominacion")
                if not den:
                    continue
                flag_cal = str(val(r, "flag_calidad") or "OK")
                if solo_sin_errores_criticos and any(x in flag_cal for x in ("DUPLICADO", "COD_INCOMPLETO", "BIEN_AGRUPADO")):
                    omitidos += 1
                    continue

                sub_mod = str(val(r, "sub_modulo_regularizacion") or ("SOBRANTE" if sh.upper() == "SOBRANTES" else "CONCILIACION")).upper()
                if sub_mod not in ("CONCILIACION", "SOBRANTE", "FALTANTE", "TERCERO", "CONTROL"):
                    sub_mod = "CONCILIACION"

                cod_pat = str(val(r, "cod_patrimonial") or "").strip()
                c3 = str(val(r, "c_cont_3") or "330").strip() or "330"
                if not cod_pat:
                    while True:
                        cand = f"SOB-{c3}-{sob_seq:04d}"
                        sob_seq += 1
                        if cand not in existing_codes:
                            cod_pat = cand
                            break
                elif cod_pat in existing_codes:
                    # Si ya existe en regularización (ej. duplicado en el Excel), sufijar para revisión sin perder el registro
                    suf = 2
                    while f"{cod_pat}-DUP{suf}" in existing_codes:
                        suf += 1
                    cod_pat = f"{cod_pat}-DUP{suf}"
                    if "DUPLICADO" not in flag_cal:
                        flag_cal = f"{flag_cal} | DUPLICADO" if flag_cal != "OK" else "DUPLICADO"

                existing_codes.add(cod_pat)
                est_reg = "OBSERVADO" if flag_cal not in ("OK", "VEHICULO") else "PENDIENTE"
                if est_reg == "OBSERVADO":
                    observados += 1

                def to_int(v):
                    try:
                        return int(float(v)) if v is not None else None
                    except Exception:
                        return None

                def to_dec(v, default=0):
                    try:
                        return Decimal(str(v)) if v is not None else Decimal(str(default))
                    except Exception:
                        return Decimal(str(default))

                def to_date(v):
                    if isinstance(v, datetime):
                        return v.date()
                    if isinstance(v, date):
                        return v
                    if v:
                        try:
                            return date.fromisoformat(str(v).strip()[:10])
                        except Exception:
                            return None
                    return None

                await db.execute(
                    text("""
                        INSERT INTO af.fct_regularizacion (
                            sub_modulo, estado_regularizacion, cod_patrimonial, cod_patrimonial_anterior,
                            cod_categoria, denominacion, color, marca, modelo, numero_serie,
                            caracteristicas_accesorios, vida_util_anios, id_sucursal, localidad, unidad,
                            puesto_id, puesto_origen, cod_personal, responsable_origen,
                            fecha_alta_factura, valor_en_libros, valor_residual, estado_activo,
                            flag_calidad, observaciones_calidad, observaciones,
                            origen_datos, archivo_origen, hoja_origen, fila_origen, id_lote
                        )
                        VALUES (
                            :sub, :est_reg, :cod, :cod_ant,
                            :cat, :den, :col, :mar, :mod, :ser,
                            :car, :vu, :suc, :loc, :uni,
                            :pue_id, :pue_orig, :pers_id, :resp_orig,
                            :falta, :val, :vres, :est_act,
                            :flag, :obs_cal, :obs,
                            'EXCEL_HOMOLOGADO', :arch, :hoja, :fila, :lote
                        )
                    """),
                    {
                        "sub": sub_mod,
                        "est_reg": est_reg,
                        "cod": cod_pat,
                        "cod_ant": str(val(r, "cod_pat_anterior") or "") or None,
                        "cat": to_int(val(r, "cod_categoria")),
                        "den": str(den).strip().upper()[:300],
                        "col": str(val(r, "color") or "")[:120] or None,
                        "mar": str(val(r, "marca") or "")[:160] or None,
                        "mod": str(val(r, "modelo") or "")[:180] or None,
                        "ser": str(val(r, "numero_serie") or "")[:180] or None,
                        "car": str(val(r, "caracteristicas_accesorios") or "") or None,
                        "vu": to_int(val(r, "vida_util_anios")) or 0,
                        "suc": to_int(val(r, "id_sucursal")),
                        "loc": str(val(r, "localidad") or "")[:120] or None,
                        "uni": str(val(r, "unidad") or "")[:180] or None,
                        "pue_id": to_int(val(r, "puesto_id")),
                        "pue_orig": str(val(r, "puesto") or "")[:220] or None,
                        "pers_id": str(val(r, "cod_personal") or "")[:20] or None,
                        "resp_orig": str(val(r, "responsable") or "")[:260] or None,
                        "falta": to_date(val(r, "fecha_alta_factura")),
                        "val": to_dec(val(r, "valor_en_libros"), 0),
                        "vres": to_dec(val(r, "valor_residual"), 1),
                        "est_act": str(val(r, "estado_activo") or "REGULAR")[:30],
                        "flag": flag_cal[:250],
                        "obs_cal": str(val(r, "observaciones_revision") or "") or None,
                        "obs": str(val(r, "observaciones_origen") or "") or None,
                        "arch": str(val(r, "archivo_origen") or file.filename)[:260],
                        "hoja": str(val(r, "hoja_origen") or sh)[:120],
                        "fila": to_int(val(r, "fila_origen")),
                        "lote": id_lote,
                    },
                )
                insertados += 1

        wb.close()

        await db.execute(
            text("""
                UPDATE af.fct_lote_importacion
                SET estado_lote = 'ACTIVO', total_filas = :tot, filas_observadas = :obs
                WHERE id_lote = :id
            """),
            {"tot": insertados, "obs": observados, "id": id_lote},
        )
        await _log_campo_auditoria(
            db, usuario, "af.fct_lote_importacion", codigo_lote,
            "estado_lote", "EN_PROCESO", f"ACTIVO ({insertados} filas)",
            "IMPORTACION_LOTE", f"Archivo: {file.filename}", id_lote
        )
        await db.commit()
        return {
            "status": "ok",
            "id_lote": id_lote,
            "codigo_lote": codigo_lote,
            "insertados": insertados,
            "observados": observados,
            "omitidos": omitidos,
        }
    except HTTPException:
        await db.rollback()
        raise
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al importar Excel homologado: {str(e)}")


@router.post("/regularizacion/lotes/{id_lote}/revertir", tags=["Regularización"])
async def revertir_lote(
    id_lote: int,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """Revierte completamente un lote de importación (elimina los registros no incorporados de ese lote)."""
    usuario = current_user.get("email") or current_user.get("sub") or "usuario"
    lote_res = await db.execute(
        text("SELECT codigo_lote, estado_lote FROM af.fct_lote_importacion WHERE id_lote = :id FOR UPDATE"),
        {"id": id_lote},
    )
    lote = lote_res.fetchone()
    if not lote:
        raise HTTPException(status_code=404, detail="Lote no encontrado.")
    if lote.codigo_lote == "MIGRACION_OC_0000000":
        raise HTTPException(status_code=400, detail="Para revertir la migración inicial use el respaldo restaurar_punto_origen.bat.")
    if not lote.codigo_lote.startswith("LOTE_"):
        raise HTTPException(status_code=409, detail="Esta reversión se aplica a cargas de Excel de Regularización. Los lotes de Campo se gestionan desde Inventario.")
    if lote.estado_lote == "REVERTIDO":
        raise HTTPException(status_code=400, detail="Este lote ya fue revertido anteriormente.")
    if lote.estado_lote != "ACTIVO":
        raise HTTPException(status_code=409, detail="El lote debe estar activo para revertirlo.")

    inc_check = await db.execute(
        text("SELECT COUNT(*) FROM af.fct_regularizacion WHERE id_lote = :id AND estado_regularizacion = 'INCORPORADO'"),
        {"id": id_lote},
    )
    if (inc_check.scalar() or 0) > 0:
        raise HTTPException(
            status_code=400,
            detail="No se puede revertir el lote porque contiene bienes que ya fueron incorporados formalmente a Activos Fijos.",
        )

    try:
        del_res = await db.execute(
            text("DELETE FROM af.fct_regularizacion WHERE id_lote = :id"),
            {"id": id_lote},
        )
        eliminados = del_res.rowcount
        await db.execute(
            text("""
                UPDATE af.fct_lote_importacion
                SET estado_lote = 'REVERTIDO', revertido_at = now(), revertido_por = :usr
                WHERE id_lote = :id
            """),
            {"usr": usuario, "id": id_lote},
        )
        await _log_campo_auditoria(
            db, usuario, "af.fct_lote_importacion", lote.codigo_lote,
            "estado_lote", "ACTIVO", f"REVERTIDO ({eliminados} eliminados)",
            "REVERSION_LOTE", "Reversión controlada de lote", id_lote
        )
        await db.commit()
        return {"status": "ok", "codigo_lote": lote.codigo_lote, "eliminados": eliminados}
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al revertir lote: {str(e)}")


# ═══════════════════════════════════════════════════════════
# 4. MÓDULO NIIF / NIC 16: REVALUACIONES Y DETERIORO (NIC 36)
# ═══════════════════════════════════════════════════════════

class RevaluacionCreate(BaseModel):
    cod_patrimonial: str
    fecha_revaluacion: date
    tipo_evento: str = Field("REVALUACION", pattern="^(REVALUACION|TASACION_INCORPORACION|DETERIORO_NIC36|REVERSION_DETERIORO)$")
    metodo_nic16: str = Field("ELIMINACION", pattern="^(ELIMINACION|REEXPRESION_PROPORCIONAL|VALOR_RAZONABLE_INICIAL)$")
    valor_razonable: Decimal = Field(..., ge=0)
    vida_util_remanente_nueva: Optional[int] = Field(None, ge=0, le=100)
    valor_residual_nuevo: Optional[Decimal] = Field(None, ge=0)
    perito_tasador: Optional[str] = None
    nro_informe_tasacion: Optional[str] = None
    observaciones: Optional[str] = None


@router.get("/revaluaciones", tags=["NIIF / NIC 16"])
async def list_revaluaciones(cod_patrimonial: Optional[str] = None, db: AsyncSession = Depends(get_db)):
    if cod_patrimonial:
        res = await db.execute(
            text("SELECT * FROM af.fct_revaluacion_activo WHERE cod_patrimonial = :c ORDER BY fecha_revaluacion DESC, id_revaluacion DESC"),
            {"c": cod_patrimonial},
        )
    else:
        res = await db.execute(
            text("SELECT * FROM af.fct_revaluacion_activo ORDER BY fecha_revaluacion DESC, id_revaluacion DESC LIMIT 200")
        )
    return [_serialize_row(r._mapping) for r in res.fetchall()]


@router.post("/revaluaciones", status_code=status.HTTP_201_CREATED, tags=["NIIF / NIC 16"])
async def create_revaluacion(
    payload: RevaluacionCreate,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    usuario = current_user.get("email") or current_user.get("sub") or "usuario"
    act_res = await db.execute(
        text("SELECT cod_patrimonial, valor_en_libros, revaluacion, deterioro_acumulado, valor_residual, vida_util_anios, depreciacion_acumulada, valor_neto FROM af.vw_registro_activos_detalle WHERE cod_patrimonial = :c"),
        {"c": payload.cod_patrimonial},
    )
    act = act_res.fetchone()
    if not act:
        raise HTTPException(status_code=404, detail=f"Activo '{payload.cod_patrimonial}' no encontrado en Activos Fijos.")

    val_libros_prev = Decimal(str(act.valor_en_libros or 0))
    dep_prev = Decimal(str(act.depreciacion_acumulada or 0))
    val_neto_prev = Decimal(str(act.valor_neto or (val_libros_prev - dep_prev)))
    ajuste = payload.valor_razonable - val_neto_prev

    excedente_ori = ajuste if ajuste > 0 else Decimal("0")
    perdida_det = abs(ajuste) if ajuste < 0 else Decimal("0")

    try:
        res = await db.execute(
            text("""
                INSERT INTO af.fct_revaluacion_activo (
                    cod_patrimonial, fecha_revaluacion, tipo_evento, metodo_nic16,
                    valor_libros_previo, dep_acum_previa, valor_razonable, ajuste_neto,
                    excedente_ori_57, perdida_deterioro_685, vida_util_remanente_nueva,
                    valor_residual_nuevo, perito_tasador, nro_informe_tasacion,
                    observaciones, usuario
                )
                VALUES (
                    :cod, :frev, :tipo, :met,
                    :vlp, :dap, :vraz, :aj,
                    :ori, :det, :vu,
                    :vres, :per, :inf,
                    :obs, :usr
                )
                RETURNING id_revaluacion
            """),
            {
                "cod": payload.cod_patrimonial,
                "frev": payload.fecha_revaluacion,
                "tipo": payload.tipo_evento,
                "met": payload.metodo_nic16,
                "vlp": val_libros_prev,
                "dap": dep_prev,
                "vraz": payload.valor_razonable,
                "aj": ajuste,
                "ori": excedente_ori,
                "det": perdida_det,
                "vu": payload.vida_util_remanente_nueva,
                "vres": payload.valor_residual_nuevo,
                "per": payload.perito_tasador,
                "inf": payload.nro_informe_tasacion,
                "obs": payload.observaciones,
                "usr": usuario,
            },
        )
        new_id = res.scalar_one()

        # Actualizar saldos NIC 16 en af.fct_registro_activos
        upd_fields = []
        upd_params: Dict[str, Any] = {"cod": payload.cod_patrimonial}
        if excedente_ori > 0:
            upd_fields.append("revaluacion = COALESCE(revaluacion, 0) + :ori")
            upd_params["ori"] = excedente_ori
        if perdida_det > 0:
            upd_fields.append("deterioro_acumulado = COALESCE(deterioro_acumulado, 0) + :det")
            upd_params["det"] = perdida_det
        if payload.vida_util_remanente_nueva is not None:
            upd_fields.append("vida_util_anios = :vu")
            upd_params["vu"] = payload.vida_util_remanente_nueva
        if payload.valor_residual_nuevo is not None:
            upd_fields.append("valor_residual = :vres")
            upd_params["vres"] = payload.valor_residual_nuevo

        if upd_fields:
            await db.execute(
                text(f"UPDATE af.fct_registro_activos SET {', '.join(upd_fields)} WHERE cod_patrimonial = :cod"),
                upd_params,
            )

        await db.execute(text("SELECT af.fn_recalcular_depreciacion(:cod)"), {"cod": payload.cod_patrimonial})
        await _log_campo_auditoria(
            db, usuario, "af.fct_registro_activos", payload.cod_patrimonial,
            payload.tipo_evento, str(val_neto_prev), str(payload.valor_razonable),
            "REVALUACION_NIC16", payload.observaciones or f"Informe {payload.nro_informe_tasacion or 'S/N'}"
        )
        await db.commit()
        return {
            "status": "ok",
            "id_revaluacion": new_id,
            "ajuste_neto": float(ajuste),
            "excedente_ori_57": float(excedente_ori),
            "perdida_deterioro_685": float(perdida_det),
        }
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al registrar revaluación NIC 16: {str(e)}")


@router.get("/auditoria-campos", tags=["Auditoría"])
async def list_auditoria_campos(
    registro_id: Optional[str] = None,
    limit: int = Query(100, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
):
    if registro_id:
        res = await db.execute(
            text("SELECT * FROM af.fct_auditoria_campos WHERE registro_id = :r ORDER BY fecha_hora DESC LIMIT :lim"),
            {"r": registro_id, "lim": limit},
        )
    else:
        res = await db.execute(
            text("SELECT * FROM af.fct_auditoria_campos ORDER BY fecha_hora DESC LIMIT :lim"),
            {"lim": limit},
        )
    return [_serialize_row(r._mapping) for r in res.fetchall()]


class RegularizacionLoteItem(BaseModel):
    id_regularizacion: Optional[int] = None
    cod_patrimonial: Optional[str] = None
    id_sucursal: Optional[int] = None
    unidad: Optional[str] = None
    puesto_id: Optional[int] = None
    cod_personal: Optional[str] = None
    estado_activo: Optional[str] = None
    observaciones: Optional[str] = None
    caracteristicas_accesorios: Optional[str] = None
    marca: Optional[str] = None
    modelo: Optional[str] = None
    numero_serie: Optional[str] = None
    color: Optional[str] = None
    clear_puesto: bool = False
    clear_personal: bool = False


class RegularizacionLoteRequest(BaseModel):
    motivo: Optional[str] = "Edición en lote desde APP"
    items: List[RegularizacionLoteItem] = Field(..., min_length=1)


@router.post("/regularizacion/edicion-lote", tags=["Regularización"])
async def edicion_lote_regularizacion(
    payload: RegularizacionLoteRequest,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """
    Actualiza en lote registros de af.fct_regularizacion (Sucursal, Unidad Orgánica,
    Puesto, Responsable, Estado, Observaciones y características) con auditoría de campos.
    """
    usuario = current_user.get("email") or current_user.get("sub") or "usuario"
    motivo = (payload.motivo or "Edición en lote desde APP").strip()

    puestos_res = await db.execute(
        text("SELECT puesto_id, tipo_contexto, departamento FROM af.dim_puesto WHERE activo = true")
    )
    puesto_map = {r.puesto_id: {"tipo_contexto": r.tipo_contexto, "departamento": r.departamento} for r in puestos_res.fetchall()}

    updated = 0
    skipped = 0
    errors: List[Dict[str, Any]] = []

    try:
        for item in payload.items:
            row = None
            if item.id_regularizacion is not None:
                res = await db.execute(
                    text("SELECT * FROM af.fct_regularizacion WHERE id_regularizacion = :id"),
                    {"id": item.id_regularizacion},
                )
                row = res.fetchone()
            elif item.cod_patrimonial:
                res = await db.execute(
                    text("""
                        SELECT * FROM af.fct_regularizacion
                        WHERE cod_patrimonial = :cod AND estado_regularizacion <> 'INCORPORADO'
                        ORDER BY id_regularizacion DESC LIMIT 1
                    """),
                    {"cod": item.cod_patrimonial.strip()},
                )
                row = res.fetchone()

            if not row:
                errors.append({
                    "id_regularizacion": item.id_regularizacion,
                    "cod_patrimonial": item.cod_patrimonial,
                    "error": "Registro de regularización no encontrado."
                })
                continue

            curr = dict(row._mapping)
            updates: Dict[str, Any] = {}

            if item.id_sucursal is not None and item.id_sucursal != curr.get("id_sucursal"):
                updates["id_sucursal"] = item.id_sucursal

            if item.clear_puesto:
                updates["puesto_id"] = None
                if item.unidad is None:
                    updates["unidad"] = None
            elif item.puesto_id is not None:
                if item.puesto_id not in puesto_map:
                    errors.append({
                        "id_regularizacion": curr["id_regularizacion"],
                        "cod_patrimonial": curr.get("cod_patrimonial"),
                        "error": f"El puesto_id={item.puesto_id} no existe o está inactivo."
                    })
                    continue
                updates["puesto_id"] = item.puesto_id
                if item.unidad is None:
                    updates["unidad"] = puesto_map[item.puesto_id]["departamento"]
            elif "id_sucursal" in updates and curr.get("puesto_id") is not None:
                new_ctx = "SEDE_CENTRAL" if int(updates["id_sucursal"]) == 1 else "UNIDAD_OPERATIVA"
                curr_p = puesto_map.get(curr.get("puesto_id"))
                if not curr_p or curr_p["tipo_contexto"] != new_ctx:
                    updates["puesto_id"] = None
                    if item.unidad is None:
                        updates["unidad"] = None

            if item.unidad is not None:
                u_clean = item.unidad.strip().upper()
                updates["unidad"] = u_clean if u_clean else None

            if item.clear_personal:
                updates["cod_personal"] = None
            elif item.cod_personal is not None:
                cp_clean = item.cod_personal.strip()
                updates["cod_personal"] = cp_clean if cp_clean else None

            if item.estado_activo is not None:
                updates["estado_activo"] = _normalize_estado_activo(
                    item.estado_activo,
                    default="BUENO" if curr.get("sub_modulo") in ("TERCERO", "CONTROL") else "REGULAR",
                )

            for txt_field in ("observaciones", "caracteristicas_accesorios", "marca", "modelo", "numero_serie", "color"):
                val = getattr(item, txt_field, None)
                if val is not None:
                    updates[txt_field] = val.strip() if isinstance(val, str) else val

            changed_fields = {
                k: v for k, v in updates.items()
                if str(curr.get(k) if curr.get(k) is not None else "") != str(v if v is not None else "")
            }

            if not changed_fields:
                skipped += 1
                continue

            set_clause = ", ".join(f"{k} = :{k}" for k in changed_fields.keys())
            params = {**changed_fields, "id": curr["id_regularizacion"]}
            await db.execute(
                text(f"UPDATE af.fct_regularizacion SET {set_clause} WHERE id_regularizacion = :id"),
                params,
            )

            for campo, nuevo_val in changed_fields.items():
                await _log_campo_auditoria(
                    db,
                    usuario,
                    "af.fct_regularizacion",
                    curr.get("cod_patrimonial") or str(curr["id_regularizacion"]),
                    campo,
                    curr.get(campo),
                    nuevo_val,
                    "EDICION_LOTE",
                    motivo,
                )
            updated += 1

        if updated > 0:
            await db.commit()
            try:
                from app.api.endpoints import trigger_bg_sincronizar
                asyncio.create_task(trigger_bg_sincronizar())
            except Exception:
                pass
        else:
            await db.rollback()

        return {
            "status": "success",
            "updated": updated,
            "skipped": skipped,
            "errors": errors,
            "message": f"Se actualizaron {updated} registro(s) en Regularización ({skipped} sin cambios).",
        }
    except HTTPException:
        raise
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error en edición por lote: {str(e)}")
