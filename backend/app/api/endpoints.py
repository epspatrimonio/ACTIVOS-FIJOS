import hashlib
import os
import json
import asyncio
import unicodedata
from collections import Counter
from datetime import datetime, timezone
from typing import List, Optional, Union, Any, Dict
from pathlib import Path
import shutil
import time
import re
from fastapi import APIRouter, Depends, HTTPException, Request, status, File, UploadFile
from sqlalchemy import text, func
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.future import select

from app.core.config import settings
from app.core.public_sync import publish_dashboard
from app.core.database import get_db
from app.models.activos import (
    Activo, VwRegistroActivosDetalle,
    VwListaSucursal, VwListaSubcategoria, VwListaPuestoPorSucursal, VwListaPersonal,
    Compra, Incorporacion, Obra, VwListaLocalidad, VwListaCuentaContable, VwListaCentroCosto, VwListaFuente,
    Celular, VwCelularesDetalle,
    VehiculoDetalle,
    Soat, VwSoatVigencia,
    InventarioFisico, VwInventarioFisicoDetalle,
    BienTercero, VwBienesTercerosDetalle,
    SalidaBienes, SalidaBienesDetalle,
    TransferenciaBienes, TransferenciaBienesDetalle,
)
from app.schemas.activos import (
    ESTADOS_INVENTARIO,
    ActivoCreate, ActivoResponse, ActivoPublicoDTO,
    SucursalDTO, SubcategoriaDTO, PuestoDTO, PersonalDTO,
    LocalidadDTO, CuentaContableDTO, CentroCostoDTO, FuenteDTO,
    CompraCreate, CompraResponse, IncorporacionCreate, IncorporacionResponse,
    ObraCreate, ObraResponse,
    CelularCreate, CelularResponse,
    VehiculoDetalleCreate, VehiculoDetalleResponse,
    SoatCreate, SoatResponse, SoatVigenciaDTO,
    DocumentRename,
    InventarioFisicoCreate, InventarioFisicoResponse,
    BienTerceroCreate, BienTerceroResponse,
    SalidaBienesCreate, SalidaBienesResponse,
    TransferenciaBienesCreate, TransferenciaBienesResponse,
)
from pydantic import BaseModel, Field
from app.core.security import get_current_user, create_access_token, verify_password

router = APIRouter()

def _huella_cambio_campo(item):
    return hashlib.sha256(json.dumps(item, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


async def _acuses_campo(db, repo_root):
    path = Path(repo_root) / "INVENTARIO" / "sincronizacion_campo.json"
    receipt = {"operaciones": {}, "paquetes": {}}
    if path.is_file():
        published = json.loads(path.read_text(encoding="utf-8"))
        receipt["paquetes"].update(published.get("paquetes", {}))
        receipt["operaciones"].update(published.get("operaciones", {}))
    lots = await db.execute(text("""
        SELECT codigo_lote, estado_lote, fecha_carga, ruta_respaldo_bd
        FROM af.fct_lote_importacion WHERE codigo_lote LIKE 'CAMPO_%'
        ORDER BY id_lote
    """))
    for lot in lots:
        if lot.estado_lote != "ACTIVO":
            receipt["operaciones"] = {digest: item for digest, item in receipt["operaciones"].items()
                                       if item.get("lote") != lot.codigo_lote}
            continue
        snapshot = Path(lot.ruta_respaldo_bd) if lot.ruta_respaldo_bd else None
        if not snapshot or not snapshot.is_file():
            continue
        for digest in json.loads(snapshot.read_text(encoding="utf-8")).get("acuses_campo", []):
            receipt["operaciones"][digest] = {"estado": "SINCRONIZADO", "lote": lot.codigo_lote,
                                              "fecha": lot.fecha_carga.isoformat()}
    if (await db.execute(text("SELECT to_regclass('af.fct_rechazo_campo')"))).scalar():
        rejected = await db.execute(text("SELECT huella, fecha_rechazo FROM af.fct_rechazo_campo"))
        for item in rejected:
            receipt["operaciones"][item.huella] = {"estado": "RECHAZADO", "fecha": item.fecha_rechazo.isoformat()}
    return receipt


def _fecha_ingreso_inventario(record):
    value = record.get("fecha_ingreso") or record.get("fecha_alta_factura") or record.get("fecha_registro_contable")
    if isinstance(value, datetime):
        value = value.date()
    return str(value) if value else None

class LoginRequest(BaseModel):
    email: str
    password: str

class LoginResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: dict

_LOGIN_ATTEMPTS: dict[str, list[float]] = {}
MAX_LOGIN_ATTEMPTS = 5
LOGIN_WINDOW_SECONDS = 60

@router.post("/auth/login", response_model=LoginResponse, tags=["Autenticación"])
async def login_user(creds: LoginRequest, request: Request):
    """
    Autentica al usuario administrador y devuelve un token de acceso criptográfico.
    Incluye protección contra fuerza bruta por IP.
    """
    client_ip = request.client.host if request.client else "unknown"
    now = time.time()
    attempts = [t for t in _LOGIN_ATTEMPTS.get(client_ip, []) if now - t < LOGIN_WINDOW_SECONDS]
    _LOGIN_ATTEMPTS[client_ip] = attempts

    if len(attempts) >= MAX_LOGIN_ATTEMPTS:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Demasiados intentos fallidos. Por favor, espere un minuto antes de intentar nuevamente."
        )

    if creds.email.strip().lower() == settings.ADMIN_EMAIL.lower() and verify_password(creds.password, settings.ADMIN_PASSWORD):
        _LOGIN_ATTEMPTS.pop(client_ip, None)
        token = create_access_token({"sub": creds.email, "email": creds.email, "role": "admin"})
        return {
            "access_token": token,
            "token_type": "bearer",
            "user": {"email": creds.email, "role": "admin"}
        }

    attempts.append(now)
    _LOGIN_ATTEMPTS[client_ip] = attempts
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Correo electrónico o clave de seguridad incorrectos."
    )

@router.get("/auth/me", tags=["Autenticación"])
async def get_current_user_profile(current_user: dict = Depends(get_current_user)):
    """
    Verifica la validez del token de sesión actual.
    """
    return {"user": current_user, "status": "authenticated"}

@router.post("/auth/refresh", response_model=LoginResponse, tags=["Autenticación"])
async def refresh_access_token(current_user: dict = Depends(get_current_user)):
    """
    Renueva el token de acceso activo para mantener la sesión mientras el usuario trabaja.
    """
    email = current_user.get("email") or current_user.get("sub") or settings.ADMIN_EMAIL
    role = current_user.get("role", "admin")
    token = create_access_token({"sub": email, "email": email, "role": role})
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": {"email": email, "role": role}
    }

@router.get("/activos/ultimas-actas")
async def get_ultimas_actas(documento_tipo: Optional[str] = None, db: AsyncSession = Depends(get_db)):
    """
    Obtiene la lista de los últimos números de acta registrados con sus años correspondientes.
    Soporta filtro por tipo de documento ('OBRA' vs Activo Fijo regular).
    """
    try:
        from sqlalchemy import text
        if documento_tipo == 'OBRA':
            query = text("""
                SELECT n_acta, anio, COUNT(*)::integer as total_bienes
                FROM (
                    SELECT 
                        TRIM(COALESCE(
                            NULLIF(TRIM(n_acta), ''), 
                            NULLIF(TRIM(SPLIT_PART(n_acta_entrega, '-', 1)), '')
                        )) as n_acta,
                        EXTRACT(YEAR FROM COALESCE(fecha_alta_factura, fecha_asignacion, CURRENT_DATE))::integer as anio
                    FROM af.fct_registro_activos
                    WHERE ((n_acta IS NOT NULL AND TRIM(n_acta) <> '') OR (n_acta_entrega IS NOT NULL AND TRIM(n_acta_entrega) <> '')) 
                      AND (documento_tipo = 'OBRA' OR n_doc_obra IS NOT NULL OR cuenta_contable LIKE '339%' OR cod_patrimonial LIKE '339%')
                ) sub
                WHERE n_acta IS NOT NULL AND n_acta <> ''
                GROUP BY n_acta, anio
                ORDER BY anio DESC, CASE WHEN substring(n_acta from '^[0-9]+') IS NOT NULL THEN (substring(n_acta from '^[0-9]+'))::integer ELSE 0 END DESC
                LIMIT 100
            """)
        else:
            query = text("""
                SELECT n_acta, anio, COUNT(*)::integer as total_bienes
                FROM (
                    SELECT 
                        TRIM(COALESCE(
                            NULLIF(TRIM(n_acta), ''), 
                            NULLIF(TRIM(SPLIT_PART(n_acta_entrega, '-', 1)), '')
                        )) as n_acta,
                        EXTRACT(YEAR FROM COALESCE(fecha_alta_factura, fecha_asignacion, CURRENT_DATE))::integer as anio
                    FROM af.fct_registro_activos
                    WHERE ((n_acta IS NOT NULL AND TRIM(n_acta) <> '') OR (n_acta_entrega IS NOT NULL AND TRIM(n_acta_entrega) <> '')) 
                      AND (documento_tipo IS NULL OR documento_tipo <> 'OBRA') AND n_doc_obra IS NULL AND (cuenta_contable IS NULL OR NOT cuenta_contable LIKE '339%') AND (cod_patrimonial IS NULL OR NOT cod_patrimonial LIKE '339%')
                ) sub
                WHERE n_acta IS NOT NULL AND n_acta <> ''
                GROUP BY n_acta, anio
                ORDER BY anio DESC, CASE WHEN substring(n_acta from '^[0-9]+') IS NOT NULL THEN (substring(n_acta from '^[0-9]+'))::integer ELSE 0 END DESC
                LIMIT 100
            """)
        result = await db.execute(query)
        rows = result.fetchall()
        return [{"n_acta": r[0], "anio": r[1], "total_bienes": r[2]} for r in rows]
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error al obtener las últimas actas: {str(e)}"
        )

@router.get("/activos", response_model=List[ActivoResponse])
async def get_activos(
    estado_activo: Optional[str] = None,
    id_sucursal: Optional[int] = None,
    cuenta_contable: Optional[str] = None,
    centro_costo: Optional[str] = None,
    page: Optional[int] = None,
    page_size: Optional[int] = None,
    db: AsyncSession = Depends(get_db)
):
    """
    Obtiene la lista de activos fijos con filtros opcionales por estado de activo, sucursal,
    cuenta contable y centro de costo, con soporte opcional para paginación.
    """
    try:
        query = select(VwRegistroActivosDetalle)
        if estado_activo:
            query = query.where(VwRegistroActivosDetalle.estado_activo == estado_activo)
        if id_sucursal:
            query = query.where(VwRegistroActivosDetalle.id_sucursal == id_sucursal)
        if cuenta_contable:
            query = query.where(VwRegistroActivosDetalle.cuenta_contable == cuenta_contable)
        if centro_costo:
            query = query.where(VwRegistroActivosDetalle.centro_costo == centro_costo)

        # Ordenar jerárquicamente: 1° Actas (DESC) > 2° Código Patrimonial (DESC) > 3° Fecha de Ingreso (DESC) > 4° Doc (DESC)
        query = query.order_by(
            VwRegistroActivosDetalle.n_acta_entrega.desc().nullslast(),
            VwRegistroActivosDetalle.cod_patrimonial.desc().nullslast(),
            VwRegistroActivosDetalle.fecha_alta.desc().nullslast(),
            VwRegistroActivosDetalle.n_doc.desc().nullslast(),
        )

        if page is not None and page_size is not None and page > 0 and page_size > 0:
            offset_val = (page - 1) * page_size
            query = query.offset(offset_val).limit(page_size)

        result = await db.execute(query)
        activos = result.scalars().all()
        return activos
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error al obtener los activos: {str(e)}"
        )


from sqlalchemy import text

def clean_digits(val: Optional[str]) -> Optional[str]:
    if not val:
        return None
    cleaned = "".join(filter(str.isdigit, val))
    return cleaned if cleaned else None

async def ensure_cuenta_contable_exists(db: AsyncSession, cuenta: str):
    if not cuenta:
        return
    res = await db.execute(
        text("SELECT 1 FROM af.dim_cuenta_contable WHERE cuenta_contable = :cc"),
        {"cc": cuenta}
    )
    if not res.scalar():
        await db.execute(
            text("INSERT INTO af.dim_cuenta_contable (cuenta_contable, descripcion) VALUES (:cc, :desc)"),
            {"cc": cuenta, "desc": f"Cuenta {cuenta} (10 digitos)"}
        )

async def ensure_centro_costo_exists(db: AsyncSession, cc: str):
    if not cc:
        return
    res = await db.execute(
        text("SELECT 1 FROM af.dim_centro_costo WHERE centro_costo = :cc"),
        {"cc": cc}
    )
    if not res.scalar():
        await db.execute(
            text("INSERT INTO af.dim_centro_costo (centro_costo, descripcion) VALUES (:cc, :desc)"),
            {"cc": cc, "desc": f"Centro Costo {cc} (8 digitos)"}
        )

async def upsert_acquisition_document(db: AsyncSession, activo_in: ActivoCreate):
    if activo_in.documento_tipo == "COMPRA":
        n_doc_clean = clean_digits(activo_in.n_doc_compra)
        if not n_doc_clean:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="N° Doc Compra es requerido para Tipo de Adquisición COMPRA."
            )
        if len(n_doc_clean) != 7:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="El N° Documento de la orden de compra debe tener exactamente 7 dígitos."
            )
        activo_in.n_doc_compra = n_doc_clean

        # Primero buscamos si ya existe el documento
        result = await db.execute(select(Compra).where(Compra.n_doc == n_doc_clean))
        db_compra = result.scalar_one_or_none()

        np_clean = clean_digits(activo_in.compra_nota_pedido)
        if np_clean:
            if len(np_clean) > 7:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="La Nota de Pedido no debe tener más de 7 dígitos."
                )
        activo_in.compra_nota_pedido = np_clean

        cert_clean = clean_digits(activo_in.compra_certificacion_presupuestal)
        if cert_clean:
            if len(cert_clean) < 4:
                cert_clean = cert_clean.zfill(4)
        activo_in.compra_certificacion_presupuestal = cert_clean

        c_cont_3 = activo_in.cuenta_contable[:3] if (activo_in.cuenta_contable and len(activo_in.cuenta_contable) >= 3) else None

        if db_compra:
            db_compra.fecha_oc = activo_in.compra_fecha_oc or db_compra.fecha_oc
            db_compra.id_localidad = activo_in.compra_id_localidad or db_compra.id_localidad
            db_compra.nota_pedido = np_clean or db_compra.nota_pedido
            db_compra.certificacion_presupuestal = cert_clean or db_compra.certificacion_presupuestal
            db_compra.c_cont_3 = c_cont_3 or db_compra.c_cont_3
            db_compra.id_fuente = activo_in.compra_id_fuente or db_compra.id_fuente
            db_compra.requerido_por = activo_in.compra_requerido_por or db_compra.requerido_por
            db_compra.concepto = activo_in.compra_concepto or db_compra.concepto
        else:
            db_compra = Compra(
                n_doc=n_doc_clean,
                fecha_oc=activo_in.compra_fecha_oc,
                id_localidad=activo_in.compra_id_localidad or 1,
                nota_pedido=np_clean,
                certificacion_presupuestal=cert_clean,
                c_cont_3=c_cont_3,
                id_fuente=activo_in.compra_id_fuente,
                requerido_por=activo_in.compra_requerido_por,
                concepto=activo_in.compra_concepto
            )
            db.add(db_compra)
            
    elif activo_in.documento_tipo == "INCORPORACION":
        n_doc_clean = activo_in.n_doc_incorporacion.strip() if activo_in.n_doc_incorporacion else None
        if not n_doc_clean:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="N° Doc Incorporación es requerido para Tipo de Adquisición INCORPORACION."
            )
        if len(n_doc_clean) > 30:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="El N° Expediente de Incorporación no debe exceder los 30 caracteres."
            )
        activo_in.n_doc_incorporacion = n_doc_clean

        # Buscar si ya existe el documento
        result = await db.execute(select(Incorporacion).where(Incorporacion.n_doc == n_doc_clean))
        db_inc = result.scalar_one_or_none()

        np_clean = clean_digits(activo_in.inc_nota_pedido) if activo_in.inc_nota_pedido else None
        if np_clean:
            if len(np_clean) > 7:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="La Nota de Pedido de la incorporación no debe tener más de 7 dígitos."
                )
        activo_in.inc_nota_pedido = np_clean

        cert_clean = clean_digits(activo_in.inc_certificacion_presupuestal) if activo_in.inc_certificacion_presupuestal else None
        if cert_clean:
            if len(cert_clean) < 4:
                cert_clean = cert_clean.zfill(4)
        activo_in.inc_certificacion_presupuestal = cert_clean
            
        if db_inc:
            db_inc.fecha_doc = activo_in.inc_fecha_doc or db_inc.fecha_doc
            db_inc.id_localidad = activo_in.inc_id_localidad or db_inc.id_localidad
            db_inc.nota_pedido = np_clean or db_inc.nota_pedido
            db_inc.certificacion_presupuestal = cert_clean or db_inc.certificacion_presupuestal
            db_inc.id_fuente = activo_in.inc_id_fuente or db_inc.id_fuente
            db_inc.fuente_origen = activo_in.inc_fuente_origen or db_inc.fuente_origen
            db_inc.origen = activo_in.inc_origen or db_inc.origen
            db_inc.fecha_alta = activo_in.inc_fecha_alta or db_inc.fecha_alta
            db_inc.concepto = activo_in.inc_concepto or db_inc.concepto
        else:
            db_inc = Incorporacion(
                n_doc=n_doc_clean,
                fecha_doc=activo_in.inc_fecha_doc,
                id_localidad=activo_in.inc_id_localidad or 1,
                nota_pedido=np_clean,
                certificacion_presupuestal=cert_clean,
                id_fuente=activo_in.inc_id_fuente,
                fuente_origen=activo_in.inc_fuente_origen,
                origen=activo_in.inc_origen,
                fecha_alta=activo_in.inc_fecha_alta,
                concepto=activo_in.inc_concepto
            )
            db.add(db_inc)
            
    elif activo_in.documento_tipo == "OBRA":
        n_doc_clean = activo_in.n_doc_obra.strip() if activo_in.n_doc_obra else None
        if not n_doc_clean:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="N° Doc Obra es requerido para Tipo de Adquisición OBRA."
            )
        if len(n_doc_clean) > 30:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="El N° Expediente de Obra no debe exceder los 30 caracteres."
            )
        activo_in.n_doc_obra = n_doc_clean

        # Buscar si ya existe el documento
        result = await db.execute(select(Obra).where(Obra.n_doc == n_doc_clean))
        db_obra = result.scalar_one_or_none()

        np_clean = clean_digits(activo_in.obra_nota_pedido) if activo_in.obra_nota_pedido else None
        if np_clean:
            if len(np_clean) > 7:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="La Nota de Pedido de la obra no debe tener más de 7 dígitos."
                )
        activo_in.obra_nota_pedido = np_clean

        cert_clean = clean_digits(activo_in.obra_certificacion_presupuestal) if activo_in.obra_certificacion_presupuestal else None
        if cert_clean:
            if len(cert_clean) < 4:
                cert_clean = cert_clean.zfill(4)
        activo_in.obra_certificacion_presupuestal = cert_clean
            
        if db_obra:
            db_obra.fecha_doc = activo_in.obra_fecha_doc or db_obra.fecha_doc
            db_obra.id_localidad = activo_in.obra_id_localidad or db_obra.id_localidad
            db_obra.nota_pedido = np_clean or db_obra.nota_pedido
            db_obra.certificacion_presupuestal = cert_clean or db_obra.certificacion_presupuestal
            db_obra.c_cont_3 = '339'
            db_obra.id_fuente = activo_in.obra_id_fuente or db_obra.id_fuente
            db_obra.fuente_origen = activo_in.obra_fuente_origen or db_obra.fuente_origen
            db_obra.origen = activo_in.obra_origen or db_obra.origen
            db_obra.fecha_alta = activo_in.obra_fecha_alta or db_obra.fecha_alta
            db_obra.requerido_por = activo_in.obra_requerido_por or db_obra.requerido_por
            db_obra.concepto = activo_in.obra_concepto or db_obra.concepto
        else:
            db_obra = Obra(
                n_doc=n_doc_clean,
                fecha_doc=activo_in.obra_fecha_doc,
                id_localidad=activo_in.obra_id_localidad or 1,
                nota_pedido=np_clean,
                certificacion_presupuestal=cert_clean,
                c_cont_3='339',
                id_fuente=activo_in.obra_id_fuente,
                fuente_origen=activo_in.obra_fuente_origen,
                origen=activo_in.obra_origen,
                fecha_alta=activo_in.obra_fecha_alta,
                requerido_por=activo_in.obra_requerido_por,
                concepto=activo_in.obra_concepto
            )
            db.add(db_obra)


def clean_db_error_message(e: Exception) -> str:
    err_str = str(e)
    if "fct_registro_activos_id_sucursal_fkey" in err_str:
        return "La sucursal seleccionada no existe en la base de datos o es inválida."
    if "fct_registro_activos_cod_categoria_fkey" in err_str:
        return "La subcategoría seleccionada no existe en la base de datos o es inválida."
    if "fct_registro_activos_puesto_id_fkey" in err_str:
        return "El puesto seleccionado no existe en la base de datos."
    if "fct_registro_activos_cod_personal_fkey" in err_str:
        return "El personal responsable seleccionado no existe en la base de datos."
    if "fct_vehiculo_detalle_placa_key" in err_str or ("placa" in err_str and "duplicate key" in err_str.lower()):
        return "La placa ingresada ya está registrada para otro vehículo."
    if "no corresponde al tipo de sucursal" in err_str:
        import re
        m = re.search(r"El puesto \d+ no corresponde al tipo de sucursal \w+", err_str)
        if m:
            return f"Error de asignación: {m.group(0)}. Seleccione un puesto correspondiente a la sucursal indicada."
    if "duplicate key" in err_str.lower() or "llave duplicada" in err_str.lower():
        return "El código patrimonial ingresado ya está registrado para otro activo."
    
    import re
    match = re.search(r"DETAIL:\s*(.+)", err_str)
    if match:
        return f"Error de restricciones e integridad de datos: {match.group(1)}"
    return f"Error de integridad en los datos: {err_str}"


@router.post("/activos", response_model=ActivoResponse, status_code=status.HTTP_201_CREATED)
async def create_activo(
    activo_in: ActivoCreate,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user)
):
    """
    Registra un nuevo activo fijo en af.fct_registro_activos. Requiere autenticación.
    """
    db_activo_check = await db.get(Activo, activo_in.cod_patrimonial)
    if db_activo_check:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"El activo con código patrimonial '{activo_in.cod_patrimonial}' ya existe."
        )

    # Validar cuenta contable y centro de costo del activo
    cuenta_clean = clean_digits(activo_in.cuenta_contable) if activo_in.cuenta_contable else ""
    if not cuenta_clean:
        raise HTTPException(status_code=400, detail="La Cuenta Contable es obligatoria para el activo fijo.")
    if len(cuenta_clean) != 10:
        raise HTTPException(status_code=400, detail="La Cuenta Contable del activo debe tener exactamente 10 dígitos.")
    activo_in.cuenta_contable = cuenta_clean
    await ensure_cuenta_contable_exists(db, cuenta_clean)

    cc_clean = clean_digits(activo_in.centro_costo) if activo_in.centro_costo else ""
    if activo_in.documento_tipo == "OBRA":
        activo_in.centro_costo = None
    else:
        if not cc_clean:
            raise HTTPException(status_code=400, detail="El Centro de Costo es obligatorio para el activo fijo.")
        if len(cc_clean) != 8:
            raise HTTPException(status_code=400, detail="El Centro de Costo del activo debe tener exactamente 8 dígitos.")
        activo_in.centro_costo = cc_clean
        await ensure_centro_costo_exists(db, cc_clean)
    if activo_in.puesto_id and not (activo_in.unidad or "").strip():
        res_dept = await db.execute(
            text("SELECT departamento FROM af.dim_puesto WHERE puesto_id = :pid"),
            {"pid": activo_in.puesto_id},
        )
        dept_val = res_dept.scalar_one_or_none()
        if dept_val:
            activo_in.unidad = dept_val
        
    await upsert_acquisition_document(db, activo_in)
    await db.flush()

    # Sincronizar estado regulatorio con estado_activo según especificación regulatoria
    if activo_in.estado_activo in ["BAJA", "PARA BAJA"]:
        activo_in.estado_regulatorio = 2
    elif not activo_in.estado_regulatorio:
        activo_in.estado_regulatorio = 1
    
    activo_data = activo_in.model_dump()
    for field in list(activo_data.keys()):
        if field.startswith("compra_") or field.startswith("inc_") or field.startswith("obra_"):
            del activo_data[field]
            
    for field in ["imagen_1_path", "imagen_2_path", "imagen_3_path", "imagen_4_path", "pdf_expediente_path"]:
        if field in activo_data and isinstance(activo_data[field], str) and activo_data[field].strip() == "":
            activo_data[field] = None

    db_activo = Activo(**activo_data)
    db.add(db_activo)
    try:
        await registrar_auditoria(
            db, "CREAR", "ACTIVO", db_activo.cod_patrimonial,
            f"Registrado: {db_activo.denominacion}",
            usuario=current_user.get("email", "SISTEMA")
        )
        await db.commit()
        await db.refresh(db_activo)
        try:
            asyncio.create_task(trigger_bg_sincronizar())
        except Exception:
            pass
        return db_activo
    except Exception as e:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Error al registrar el activo: {clean_db_error_message(e)}"
        )


@router.put("/activos/{cod_patrimonial}", response_model=ActivoResponse)
async def update_activo(
    cod_patrimonial: str,
    activo_in: ActivoCreate,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user)
):
    """
    Actualiza los datos de un activo fijo existente por su código patrimonial. Requiere autenticación.
    """
    db_activo = await db.get(Activo, cod_patrimonial)
    if not db_activo:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"El activo con código patrimonial '{cod_patrimonial}' no existe."
        )

    # Validar cuenta contable y centro de costo del activo
    cuenta_clean = clean_digits(activo_in.cuenta_contable) if activo_in.cuenta_contable else ""
    if not cuenta_clean:
        raise HTTPException(status_code=400, detail="La Cuenta Contable es obligatoria para el activo fijo.")
    if len(cuenta_clean) != 10:
        raise HTTPException(status_code=400, detail="La Cuenta Contable del activo debe tener exactamente 10 dígitos.")
    activo_in.cuenta_contable = cuenta_clean
    await ensure_cuenta_contable_exists(db, cuenta_clean)

    cc_clean = clean_digits(activo_in.centro_costo) if activo_in.centro_costo else ""
    if activo_in.documento_tipo == "OBRA":
        activo_in.centro_costo = None
    else:
        if not cc_clean:
            raise HTTPException(status_code=400, detail="El Centro de Costo es obligatorio para el activo fijo.")
        if len(cc_clean) != 8:
            raise HTTPException(status_code=400, detail="El Centro de Costo del activo debe tener exactamente 8 dígitos.")
        activo_in.centro_costo = cc_clean
        await ensure_centro_costo_exists(db, cc_clean)
    if activo_in.puesto_id and not (activo_in.unidad or "").strip():
        res_dept = await db.execute(
            text("SELECT departamento FROM af.dim_puesto WHERE puesto_id = :pid"),
            {"pid": activo_in.puesto_id},
        )
        dept_val = res_dept.scalar_one_or_none()
        if dept_val:
            activo_in.unidad = dept_val
        
    await upsert_acquisition_document(db, activo_in)
    await db.flush()

    new_cod = activo_in.cod_patrimonial.strip() if activo_in.cod_patrimonial else cod_patrimonial
    if new_cod != cod_patrimonial:
        existing = await db.get(Activo, new_cod)
        if existing:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Ya existe otro activo registrado con el código patrimonial '{new_cod}'."
            )
        
        # Renombrar archivos físicos adjuntos si existen
        current_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
        uploads_dir = os.path.join(current_dir, "uploads")
        public_uploads_dir = os.path.join(current_dir, "public_dashboard", "uploads")
        for attr, suffix in [("pdf_expediente_path", "expediente"), ("imagen_1_path", "img1"), ("imagen_2_path", "img2"), ("imagen_3_path", "img3"), ("imagen_4_path", "img4")]:
            curr_val = getattr(db_activo, attr, None)
            if curr_val and isinstance(curr_val, str) and curr_val.strip():
                old_fname = os.path.basename(curr_val)
                ext = os.path.splitext(old_fname)[1]
                new_fname = f"{new_cod}_{suffix}{ext}"
                for d in [uploads_dir, public_uploads_dir]:
                    old_p = os.path.join(d, old_fname)
                    new_p = os.path.join(d, new_fname)
                    if os.path.exists(old_p):
                        try:
                            if os.path.exists(new_p):
                                os.remove(new_p)
                            os.rename(old_p, new_p)
                        except Exception:
                            pass
                setattr(db_activo, attr, f"/uploads/{new_fname}")
                if hasattr(activo_in, attr) and getattr(activo_in, attr) == curr_val:
                    setattr(activo_in, attr, f"/uploads/{new_fname}")

        from sqlalchemy import text
        # Actualizar tablas dependientes sin ON UPDATE CASCADE
        await db.execute(
            text("UPDATE af.fct_salida_bienes_detalle SET cod_patrimonial = :new_cod WHERE cod_patrimonial = :old_cod"),
            {"new_cod": new_cod, "old_cod": cod_patrimonial}
        )
        await db.execute(
            text("UPDATE af.fct_transferencia_bienes SET cod_patrimonial = :new_cod WHERE cod_patrimonial = :old_cod"),
            {"new_cod": new_cod, "old_cod": cod_patrimonial}
        )
        # Actualizar tabla principal (PostgreSQL aplica CASCADE a vehiculo_detalle, soat, depreciacion_activo)
        await db.execute(
            text("UPDATE af.fct_registro_activos SET cod_patrimonial = :new_cod WHERE cod_patrimonial = :old_cod"),
            {"new_cod": new_cod, "old_cod": cod_patrimonial}
        )
        # Desvincular instancia anterior de la sesión SQLAlchemy para evitar StaleDataError
        db.expunge(db_activo)
        db_activo = await db.get(Activo, new_cod)

    update_data = activo_in.model_dump(exclude_unset=True)
    for field in list(update_data.keys()):
        if field.startswith("compra_") or field.startswith("inc_") or field.startswith("obra_"):
            del update_data[field]
            
    for field in ["imagen_1_path", "imagen_2_path", "imagen_3_path", "imagen_4_path", "pdf_expediente_path"]:
        if field in update_data and isinstance(update_data[field], str) and update_data[field].strip() == "":
            update_data[field] = None

    # Sincronizar estado regulatorio si cambia el estado del activo
    if update_data.get("estado_activo") in ["BAJA", "PARA BAJA"]:
        update_data["estado_regulatorio"] = 2
    elif "estado_regulatorio" not in update_data or not update_data.get("estado_regulatorio"):
        update_data["estado_regulatorio"] = 1

    for field, value in update_data.items():
        setattr(db_activo, field, value)
        
    try:
        await registrar_auditoria(
            db, "ACTUALIZAR", "ACTIVO", db_activo.cod_patrimonial,
            f"Actualizado: {db_activo.denominacion}",
            usuario=current_user.get("email", "SISTEMA")
        )
        await db.commit()
        await db.refresh(db_activo)

        try:
            asyncio.create_task(trigger_bg_sincronizar())
        except Exception:
            pass

        return db_activo
    except Exception as e:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Error al actualizar el activo: {clean_db_error_message(e)}"
        )


MAX_FILE_SIZE = 10 * 1024 * 1024  # 10 MB
ALLOWED_IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}
ALLOWED_PDF_EXTENSIONS = {".pdf"}

def sanitize_filename_part(val: str) -> str:
    """Sanitiza un identificador para evitar caracteres de recorrido de rutas (path traversal)."""
    cleaned = re.sub(r'[^A-Za-z0-9_\-]', '_', str(val or '').strip())
    return cleaned or "archivo"

async def validate_upload_file(file: UploadFile, allowed_extensions: set, max_size: int = MAX_FILE_SIZE):
    if not file or not file.filename:
        return
    ext = os.path.splitext(file.filename)[1].lower()
    if ext not in allowed_extensions:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Formato de archivo '{ext}' no permitido. Permitidos: {', '.join(allowed_extensions)}"
        )
    # Leer el tamaño del contenido y primeros bytes (magic bytes)
    file.file.seek(0, os.SEEK_END)
    file_size = file.file.tell()
    file.file.seek(0)
    if file_size > max_size:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"El archivo '{file.filename}' excede el límite máximo de {max_size // (1024 * 1024)}MB."
        )
    header = file.file.read(16)
    file.file.seek(0)
    if ext == ".pdf" and not header.startswith(b"%PDF"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"El archivo '{file.filename}' no tiene una cabecera PDF válida."
        )
    if ext in ALLOWED_IMAGE_EXTENSIONS:
        is_jpeg = header.startswith(b"\xff\xd8\xff")
        is_png = header.startswith(b"\x89PNG\r\n\x1a\n")
        is_webp = header.startswith(b"RIFF") and b"WEBP" in header[:16]
        if not (is_jpeg or is_png or is_webp):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"El archivo '{file.filename}' no es una imagen válida (JPG, PNG o WebP)."
            )

@router.post("/activos/{cod_patrimonial}/upload", status_code=status.HTTP_200_OK)
async def upload_activo_files(
    cod_patrimonial: str,
    pdf_file: Optional[UploadFile] = File(None),
    imagen_1: Optional[UploadFile] = File(None),
    imagen_2: Optional[UploadFile] = File(None),
    imagen_3: Optional[UploadFile] = File(None),
    imagen_4: Optional[UploadFile] = File(None),
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user)
):
    """
    Sube archivos asociados a un activo fijo (expediente PDF e imágenes). Requiere autenticación.
    """
    db_activo = await db.get(Activo, cod_patrimonial)
    if not db_activo:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"El activo con código patrimonial '{cod_patrimonial}' no existe."
        )

    current_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
    uploads_dir = os.path.join(current_dir, "uploads")
    os.makedirs(uploads_dir, exist_ok=True)
    public_uploads_dir = os.path.join(current_dir, "public_dashboard", "uploads")
    os.makedirs(public_uploads_dir, exist_ok=True)

    updates = {}
    safe_cod = sanitize_filename_part(cod_patrimonial)

    if pdf_file:
        await validate_upload_file(pdf_file, ALLOWED_PDF_EXTENSIONS)
        filename = f"{safe_cod}_expediente.pdf"
        file_path = os.path.join(uploads_dir, filename)
        pdf_file.file.seek(0)
        with open(file_path, "wb") as buffer:
            shutil.copyfileobj(pdf_file.file, buffer)
        try:
            shutil.copyfile(file_path, os.path.join(public_uploads_dir, filename))
        except Exception:
            pass
        db_activo.pdf_expediente_path = f"/uploads/{filename}"
        updates["pdf_expediente_path"] = db_activo.pdf_expediente_path

    if imagen_1:
        await validate_upload_file(imagen_1, ALLOWED_IMAGE_EXTENSIONS)
        ext = os.path.splitext(imagen_1.filename)[1].lower() or ".jpg"
        filename = f"{safe_cod}_img1{ext}"
        file_path = os.path.join(uploads_dir, filename)
        imagen_1.file.seek(0)
        with open(file_path, "wb") as buffer:
            shutil.copyfileobj(imagen_1.file, buffer)
        try:
            shutil.copyfile(file_path, os.path.join(public_uploads_dir, filename))
        except Exception:
            pass
        db_activo.imagen_1_path = f"/uploads/{filename}"
        updates["imagen_1_path"] = db_activo.imagen_1_path

    if imagen_2:
        await validate_upload_file(imagen_2, ALLOWED_IMAGE_EXTENSIONS)
        ext = os.path.splitext(imagen_2.filename)[1].lower() or ".jpg"
        filename = f"{safe_cod}_img2{ext}"
        file_path = os.path.join(uploads_dir, filename)
        imagen_2.file.seek(0)
        with open(file_path, "wb") as buffer:
            shutil.copyfileobj(imagen_2.file, buffer)
        try:
            shutil.copyfile(file_path, os.path.join(public_uploads_dir, filename))
        except Exception:
            pass
        db_activo.imagen_2_path = f"/uploads/{filename}"
        updates["imagen_2_path"] = db_activo.imagen_2_path

    if imagen_3:
        await validate_upload_file(imagen_3, ALLOWED_IMAGE_EXTENSIONS)
        ext = os.path.splitext(imagen_3.filename)[1].lower() or ".jpg"
        filename = f"{safe_cod}_img3{ext}"
        file_path = os.path.join(uploads_dir, filename)
        imagen_3.file.seek(0)
        with open(file_path, "wb") as buffer:
            shutil.copyfileobj(imagen_3.file, buffer)
        try:
            shutil.copyfile(file_path, os.path.join(public_uploads_dir, filename))
        except Exception:
            pass
        db_activo.imagen_3_path = f"/uploads/{filename}"
        updates["imagen_3_path"] = db_activo.imagen_3_path

    if imagen_4:
        await validate_upload_file(imagen_4, ALLOWED_IMAGE_EXTENSIONS)
        ext = os.path.splitext(imagen_4.filename)[1].lower() or ".jpg"
        filename = f"{safe_cod}_img4{ext}"
        file_path = os.path.join(uploads_dir, filename)
        imagen_4.file.seek(0)
        with open(file_path, "wb") as buffer:
            shutil.copyfileobj(imagen_4.file, buffer)
        try:
            shutil.copyfile(file_path, os.path.join(public_uploads_dir, filename))
        except Exception:
            pass
        db_activo.imagen_4_path = f"/uploads/{filename}"
        updates["imagen_4_path"] = db_activo.imagen_4_path

    if updates:
        try:
            await db.commit()
            await db.refresh(db_activo)
        except Exception as e:
            await db.rollback()
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Error al guardar los adjuntos: {str(e)}"
            )


    return {"status": "success", "updates": updates}


async def registrar_auditoria(db: AsyncSession, accion: str, entidad: str, entidad_id: str, detalle: Optional[str] = None, usuario: str = "SISTEMA"):
    """
    Registra una entrada en la tabla af.audit_logs para auditoría y trazabilidad.
    """
    try:
        sql = text("""
            INSERT INTO af.audit_logs (usuario, accion, entidad, entidad_id, detalle)
            VALUES (:usuario, :accion, :entidad, :entidad_id, :detalle)
        """)
        await db.execute(sql, {
            "usuario": usuario or "SISTEMA",
            "accion": accion,
            "entidad": entidad,
            "entidad_id": str(entidad_id),
            "detalle": detalle
        })
    except Exception:
        pass

@router.delete("/activos/{cod_patrimonial}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_activo(
    cod_patrimonial: str,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user)
):
    """
    Elimina un activo fijo de la base de datos por su código patrimonial. Requiere autenticación.
    """
    db_activo = await db.get(Activo, cod_patrimonial)
    if not db_activo:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"El activo con código patrimonial '{cod_patrimonial}' no existe."
        )
    try:
        denominacion = db_activo.denominacion
        await db.delete(db_activo)
        await registrar_auditoria(db, "ELIMINAR", "ACTIVO", cod_patrimonial, f"Eliminado: {denominacion}", usuario=current_user.get("email", "SISTEMA"))
        await db.commit()
        return None
    except Exception as e:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Error al eliminar el activo: {str(e)}"
        )


def _transferencia_sort_key(t):
    n_tr = t.get("n_transferencia") if isinstance(t, dict) else getattr(t, "n_transferencia", "")
    parts = str(n_tr or "").strip().split("-")
    num = 0
    year = 0
    if len(parts) == 3 and parts[1].isdigit() and parts[2].isdigit():
        num = int(parts[1])
        year = int(parts[2])
    elif len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
        num = int(parts[0])
        year = int(parts[1])
    fecha = str(t.get("fecha_transferencia") if isinstance(t, dict) else getattr(t, "fecha_transferencia", "") or "")
    item_id = (t.get("id") if isinstance(t, dict) else getattr(t, "id", 0)) or 0
    return (year, num, fecha, item_id)


async def _importar_transferencias_json_core(payload: Union[List[dict], dict], db: AsyncSession, auto_sync: bool = True):
    """
    Inserta en af.fct_transferencia_bienes y af.fct_transferencia_bienes_detalle
    cualquier transferencia del payload JSON cuyo n_transferencia no exista aún.
    """
    items = payload if isinstance(payload, list) else payload.get("transferencias", payload.get("data", []))
    if not isinstance(items, list):
        raise HTTPException(status_code=400, detail="Formato JSON inválido. Se esperaba una lista de transferencias.")

    db_res = await db.execute(select(TransferenciaBienes.n_transferencia))
    existing_transfs = set(db_res.scalars().all())

    from datetime import date
    imported_count = 0
    for ext_t in items:
        n_tr = ext_t.get("n_transferencia")
        if n_tr and n_tr not in existing_transfs:
            fecha_str = ext_t.get("fecha_transferencia")
            try:
                f_date = date.fromisoformat(str(fecha_str)[:10]) if fecha_str else date.today()
            except Exception:
                f_date = date.today()

            bienes_list = ext_t.get("bienes") or []
            if not bienes_list and (ext_t.get("denominacion") or ext_t.get("cod_patrimonial")):
                bienes_list = [{
                    "cod_patrimonial": ext_t.get("cod_patrimonial") or None,
                    "denominacion": ext_t.get("denominacion") or (ext_t.get("cod_patrimonial") or "BIEN SIN DESCRIPCIÓN"),
                    "color": "NEGRO",
                    "marca": "S/M",
                    "modelo": "S/M",
                    "numero_serie": "S/S",
                    "estado_activo": "BUENO",
                    "accesorios": "—",
                    "es_manual": not bool(ext_t.get("cod_patrimonial")),
                }]

            first_b = bienes_list[0] if bienes_list else {}
            first_cod = str(first_b.get("cod_patrimonial") or ext_t.get("cod_patrimonial") or "").strip()
            first_den = str(first_b.get("denominacion") or ext_t.get("denominacion") or "BIEN MANUAL").strip()
            if len(bienes_list) <= 1:
                hdr_cod = (first_cod[:30] if first_cod else "MANUAL")
                hdr_den = first_den[:300]
            else:
                hdr_cod = (first_cod[:30] if first_cod else f"VARIOS ({len(bienes_list)})"[:30])
                hdr_den = f"{first_den[:250]} (+{len(bienes_list) - 1} MÁS)"[:300]

            new_tr = TransferenciaBienes(
                n_transferencia=n_tr,
                fecha_transferencia=f_date,
                tipo_transferencia=(ext_t.get("tipo_transferencia") or "Reasignación de personal")[:80],
                cod_patrimonial=hdr_cod,
                denominacion=hdr_den,
                resp_origen=ext_t.get("resp_origen") or "",
                cargo_origen=ext_t.get("cargo_origen") or "",
                sucursal_origen=ext_t.get("sucursal_origen") or "",
                resp_destino=ext_t.get("resp_destino") or "SIN ASIGNAR",
                cargo_destino=ext_t.get("cargo_destino") or "",
                sucursal_destino=ext_t.get("sucursal_destino") or "",
                motivo=ext_t.get("motivo") or "Reasignación de personal",
                observaciones=ext_t.get("observaciones") or "",
                estado_transferencia=(ext_t.get("estado_transferencia") or "PENDIENTE")[:30],
                obs_control=ext_t.get("obs_control") or "",
                origen_registro=(ext_t.get("origen_registro") or "PUBLIC")[:20],
            )
            db.add(new_tr)
            await db.flush()

            for b in bienes_list:
                cod_b = str(b.get("cod_patrimonial") or "").strip() or None
                new_det = TransferenciaBienesDetalle(
                    id_transferencia=new_tr.id,
                    cod_patrimonial=cod_b,
                    denominacion=str(b.get("denominacion") or "BIEN MANUAL")[:300],
                    color=b.get("color") or "NEGRO",
                    marca=b.get("marca") or "S/M",
                    modelo=b.get("modelo") or "S/M",
                    numero_serie=b.get("numero_serie") or "S/S",
                    estado_activo=b.get("estado_activo") or "BUENO",
                    accesorios=b.get("accesorios") or "—",
                    es_manual=bool(b.get("es_manual")) if "es_manual" in b else (not bool(cod_b)),
                )
                db.add(new_det)

            existing_transfs.add(n_tr)
            imported_count += 1

    if imported_count > 0:
        await db.commit()
        if auto_sync:
            try:
                asyncio.create_task(trigger_bg_sincronizar())
            except Exception:
                pass

    return {
        "status": "success",
        "imported": imported_count,
        "message": f"Se importaron {imported_count} nuevas transferencias a la base de datos.",
    }


_SYNC_LOCK: asyncio.Lock | None = None


def _get_sync_lock() -> asyncio.Lock:
    """Retorna el candado global lazy para serializar sincronizaciones y borrados en disco."""
    global _SYNC_LOCK
    if _SYNC_LOCK is None:
        _SYNC_LOCK = asyncio.Lock()
    return _SYNC_LOCK


def _purge_item_from_local_jsons(
    filename: str,
    item_id: int,
    code_field: str,
    code_value: str | None = None,
) -> None:
    """Elimina un registro borrado en BD de las copias JSON locales antes de sincronizar."""
    from pathlib import Path

    endpoints_path = Path(__file__).resolve()
    project_root = endpoints_path.parents[3]
    candidate_dirs = [
        project_root,
        project_root / "public_dashboard",
        project_root / "frontend" / "public",
        project_root / "backend" / "app" / "static",
    ]
    export_dir = getattr(settings, "PUBLIC_EXPORT_PATH", None)
    if export_dir:
        candidate_dirs.insert(0, Path(export_dir))

    seen_files: set[Path] = set()
    for base_dir in candidate_dirs:
        target = (base_dir / filename).resolve()
        if target in seen_files or not target.exists():
            continue
        seen_files.add(target)
        try:
            data = json.loads(target.read_text(encoding="utf-8"))
            if not isinstance(data, list):
                continue
            filtered = [
                row for row in data
                if not (
                    isinstance(row, dict)
                    and (
                        row.get("id") == item_id
                        or (code_value and row.get(code_field) == code_value)
                    )
                )
            ]
            if len(filtered) != len(data):
                target.write_text(
                    json.dumps(filtered, ensure_ascii=False, separators=(",", ":")),
                    encoding="utf-8",
                )
        except Exception as e:
            print(f"Error depurando {target}: {e}")


async def _sincronizar_publico_unlocked(db: AsyncSession):
    """
    Consulta las vistas del sistema, exporta físicamente los archivos JSON y sincroniza con Git.
    """
    try:
        # 1. Consultar y serializar activos (incluyendo vehículos), ordenados jerárquicamente: 1° Actas DESC > 2° Cód. DESC > 3° Fecha DESC
        query = select(VwRegistroActivosDetalle).order_by(
            VwRegistroActivosDetalle.n_acta_entrega.desc().nullslast(),
            VwRegistroActivosDetalle.cod_patrimonial.desc().nullslast(),
            VwRegistroActivosDetalle.fecha_alta.desc().nullslast(),
            VwRegistroActivosDetalle.n_doc.desc().nullslast()
        )
        result = await db.execute(query)
        items = result.scalars().all()
        
        serialized_data = [
            ActivoPublicoDTO.model_validate(item).model_dump(mode="json") 
            for item in items
        ]
        for record in serialized_data:
            if record.get("documento_tipo") == "OBRA":
                record["custodio"] = record.get("responsable") or ""
                record["responsable"] = "OAD"
                record["responsable_institucional"] = "OAD"
        
        # 2. Consultar y serializar celulares
        cel_query = select(VwCelularesDetalle)
        cel_result = await db.execute(cel_query)
        cel_items = cel_result.scalars().all()
        
        serialized_celulares = [
            CelularResponse.model_validate(item).model_dump(mode="json")
            for item in cel_items
        ]
        
        # 3. Consultar y serializar inventario físico (faltantes y sobrantes)
        inv_query = select(VwInventarioFisicoDetalle)
        inv_result = await db.execute(inv_query)
        inv_items = inv_result.scalars().all()
        
        serialized_inv = [
            InventarioFisicoResponse.model_validate(item).model_dump(mode="json")
            for item in inv_items
        ]
        
        # 4. Consultar y serializar bienes de terceros y control
        ter_query = select(VwBienesTercerosDetalle)
        ter_result = await db.execute(ter_query)
        ter_items = ter_result.scalars().all()
        
        serialized_ter = [
            BienTerceroResponse.model_validate(item).model_dump(mode="json")
            for item in ter_items
        ]

        # 4b. Consultar y serializar Regularización y Vehículos Completos (Activos Fijos + Conciliación)
        from decimal import Decimal as _Dec
        from datetime import date as _date, datetime as _dt
        def _ser_row(rm):
            d = dict(rm)
            for k, v in d.items():
                if isinstance(v, _Dec):
                    d[k] = float(v)
                elif isinstance(v, (_date, _dt)):
                    d[k] = v.isoformat()
            return d

        try:
            reg_res = await db.execute(text("SELECT * FROM af.vw_regularizacion_detalle WHERE estado_regularizacion <> 'INCORPORADO' ORDER BY id_regularizacion DESC"))
            serialized_reg = [_ser_row(r._mapping) for r in reg_res.fetchall()]
        except Exception as exc:
            raise RuntimeError("No se pudo exportar regularización") from exc

        try:
            veh_comp_res = await db.execute(text("SELECT * FROM af.vw_vehiculos_completo ORDER BY sucursal NULLS LAST, denominacion"))
            serialized_veh_comp = [_ser_row(r._mapping) for r in veh_comp_res.fetchall()]
        except Exception as exc:
            raise RuntimeError("No se pudo exportar vehículos") from exc
        
        # Obtener ruta física del config y raíz del repositorio
        export_path = settings.PUBLIC_EXPORT_PATH
        dir_name = os.path.dirname(export_path) # public_dashboard
        repo_root = os.path.dirname(dir_name)   # c:\APP ActivosFijos
        
        cel_export_path = os.path.join(dir_name, "celulares.json")
        inv_export_path = os.path.join(dir_name, "inventario_fisico.json")
        ter_export_path = os.path.join(dir_name, "bienes_terceros.json")
        sal_export_path = os.path.join(dir_name, "salidas.json")
        transf_export_path = os.path.join(dir_name, "transferencias.json")
        cat_export_path = os.path.join(dir_name, "catalogos_usuario.json")
        reg_export_path = os.path.join(dir_name, "regularizacion.json")
        veh_export_path = os.path.join(dir_name, "vehiculos_completo.json")
        inv_unif_export_path = os.path.join(dir_name, "inventario_unificado.json")
        cat_inv_export_path = os.path.join(dir_name, "catalogos_inventario.json")

        inventario_portal_dir = os.path.join(repo_root, "INVENTARIO")
        inv_portal_unif_path = os.path.join(inventario_portal_dir, "inventario_unificado.json")
        inv_portal_cat_path = os.path.join(inventario_portal_dir, "catalogos_inventario.json")
        inv_portal_receipt_path = os.path.join(inventario_portal_dir, "sincronizacion_campo.json")
        serialized_campo_receipts = await _acuses_campo(db, repo_root)

        root_export_path = os.path.join(repo_root, "activos.json")
        root_cel_export_path = os.path.join(repo_root, "celulares.json")
        root_inv_export_path = os.path.join(repo_root, "inventario_fisico.json")
        root_ter_export_path = os.path.join(repo_root, "bienes_terceros.json")
        root_sal_export_path = os.path.join(repo_root, "salidas.json")
        root_transf_export_path = os.path.join(repo_root, "transferencias.json")
        root_cat_export_path = os.path.join(repo_root, "catalogos_usuario.json")
        root_reg_export_path = os.path.join(repo_root, "regularizacion.json")
        root_veh_export_path = os.path.join(repo_root, "vehiculos_completo.json")
        root_inv_unif_export_path = os.path.join(repo_root, "inventario_unificado.json")
        root_cat_inv_export_path = os.path.join(repo_root, "catalogos_inventario.json")

        # 5. Fusión Bidireccional: Importar órdenes registradas externamente a PostgreSQL antes de exportar
        try:
            target_json_path = sal_export_path if os.path.exists(sal_export_path) else root_sal_export_path
            if os.path.exists(target_json_path):
                with open(target_json_path, "r", encoding="utf-8") as f:
                    external_salidas = json.load(f)
                if isinstance(external_salidas, list) and len(external_salidas) > 0:
                    db_sal_query = select(SalidaBienes.n_orden)
                    db_sal_res = await db.execute(db_sal_query)
                    existing_ordens = set(db_sal_res.scalars().all())
                    
                    has_new = False
                    for ext_s in external_salidas:
                        n_ord = ext_s.get("n_orden")
                        if n_ord and n_ord not in existing_ordens:
                            fecha_str = ext_s.get("fecha_orden")
                            from datetime import date
                            try:
                                f_date = date.fromisoformat(fecha_str) if fecha_str else date.today()
                            except Exception:
                                f_date = date.today()
                            new_sb = SalidaBienes(
                                n_orden=n_ord,
                                fecha_orden=f_date,
                                tipo_salida=ext_s.get("tipo_salida") or "Mantenimiento",
                                motivo=ext_s.get("motivo") or "",
                                responsable=ext_s.get("responsable") or "",
                                cargo=ext_s.get("cargo") or "",
                                ubicacion=ext_s.get("ubicacion") or "",
                                resp_tecnico=ext_s.get("resp_tecnico") or "ÁREA TÉCNICA",
                                observaciones=ext_s.get("observaciones") or "",
                                estado_devolucion=ext_s.get("estado_devolucion") or "SALIDA",
                                obs_devolucion=ext_s.get("obs_devolucion") or ""
                            )
                            db.add(new_sb)
                            await db.flush()
                            for b in (ext_s.get("bienes") or []):
                                new_det = SalidaBienesDetalle(
                                    id_salida=new_sb.id,
                                    cod_patrimonial=b.get("cod_patrimonial") or "",
                                    denominacion=b.get("denominacion") or "",
                                    color=b.get("color") or "NEGRO",
                                    marca=b.get("marca") or "S/M",
                                    modelo=b.get("modelo") or "S/M",
                                    numero_serie=b.get("numero_serie") or "S/S",
                                    estado_activo=b.get("estado_activo") or "BUENO",
                                    accesorios=b.get("accesorios") or "—"
                                )
                                db.add(new_det)
                            existing_ordens.add(n_ord)
                            has_new = True
                    if has_new:
                        await db.commit()
        except Exception as err_merge:
            print(f"Error merging salidas.json into database: {err_merge}")

        # 5b. Fusión Bidireccional: Importar transferencias internas registradas externamente a PostgreSQL
        try:
            target_transf_path = transf_export_path if os.path.exists(transf_export_path) else root_transf_export_path
            if os.path.exists(target_transf_path):
                with open(target_transf_path, "r", encoding="utf-8") as f:
                    external_transfs = json.load(f)
                if isinstance(external_transfs, list) and len(external_transfs) > 0:
                    await _importar_transferencias_json_core(external_transfs, db, auto_sync=False)
        except Exception as err_merge_t:
            print(f"Error merging transferencias.json into database: {err_merge_t}")

        # 6. Consultar y serializar salidas de bienes consolidadas
        sal_query = select(SalidaBienes).order_by(SalidaBienes.fecha_orden.desc(), SalidaBienes.id.desc())
        sal_result = await db.execute(sal_query)
        sal_items = sal_result.scalars().all()
        
        serialized_sal = [
            SalidaBienesResponse.model_validate(item).model_dump(mode="json")
            for item in sal_items
        ]

        def _salida_sort_key(s):
            n_ord = s.get('n_orden') if isinstance(s, dict) else getattr(s, 'n_orden', '')
            parts = str(n_ord or '').strip().split('-')
            num = 0
            year = 0
            if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
                num = int(parts[0])
                year = int(parts[1])
            elif len(parts) == 3 and parts[1].isdigit() and parts[2].isdigit():
                year = int(parts[1])
                num = int(parts[2])
            fecha = str(s.get('fecha_orden') if isinstance(s, dict) else getattr(s, 'fecha_orden', '') or '')
            item_id = s.get('id') if isinstance(s, dict) else getattr(s, 'id', 0) or 0
            return (year, num, fecha, item_id)

        serialized_sal = sorted(serialized_sal, key=_salida_sort_key, reverse=True)

        # 6b. Consultar y serializar transferencias internas consolidadas
        transf_query = select(TransferenciaBienes).order_by(TransferenciaBienes.fecha_transferencia.desc(), TransferenciaBienes.id.desc())
        transf_result = await db.execute(transf_query)
        transf_items = transf_result.scalars().all()
        serialized_transf = [
            TransferenciaBienesResponse.model_validate(item).model_dump(mode="json")
            for item in transf_items
        ]
        serialized_transf = sorted(serialized_transf, key=_transferencia_sort_key, reverse=True)

        # 6c. Serializar catálogos para el módulo Usuario del Dashboard Público
        try:
            p_res = await db.execute(select(VwListaPersonal).order_by(VwListaPersonal.label))
            personal_vals = list(dict.fromkeys([
                p.label.strip().upper() for p in p_res.scalars().all() if p.label and p.label.strip()
            ]))
            s_res = await db.execute(select(VwListaSucursal).order_by(VwListaSucursal.value))
            exclude_suc = {"SELVA CENTRAL", "EPS SELVA CENTRAL", "SELVA CENTRAL S.A.", "RETIRADAS", "SIN ASIGNAR"}
            sucursal_vals = list(dict.fromkeys([
                s.label.strip().upper() for s in s_res.scalars().all()
                if s.label and s.label.strip().upper() not in exclude_suc and (s.localidad or "").strip().upper() not in exclude_suc
            ]))
            pst_res = await db.execute(select(VwListaPuestoPorSucursal.label).distinct().order_by(VwListaPuestoPorSucursal.label))
            puesto_vals = list(dict.fromkeys([
                p.strip().upper() for p in pst_res.scalars().all() if p and p.strip()
            ]))
            serialized_catalogos = {
                "personal": personal_vals,
                "sucursales": sucursal_vals,
                "puestos": puesto_vals,
            }
        except Exception as err_cat:
            raise RuntimeError("No se pudo exportar el catálogo de usuarios") from err_cat

        # 6d. Serializar catálogos e inventario unificado para el Portal de Inventario de Campo (INVENTARIO/)
        try:
            suc_q = await db.execute(text("""
                SELECT s.id_sucursal, s.sucursal, s.id_localidad, COALESCE(l.localidad, s.sucursal) AS localidad
                FROM af.dim_sucursal s
                LEFT JOIN af.dim_localidad l ON l.id_localidad = s.id_localidad
                WHERE UPPER(TRIM(s.sucursal)) NOT IN ('SELVA CENTRAL', 'EPS SELVA CENTRAL', 'SELVA CENTRAL S.A.', 'RETIRADAS', 'SIN ASIGNAR')
                  AND UPPER(TRIM(COALESCE(l.localidad, ''))) NOT IN ('SELVA CENTRAL', 'EPS SELVA CENTRAL', 'SELVA CENTRAL S.A.', 'RETIRADAS', 'SIN ASIGNAR')
                ORDER BY s.id_sucursal
            """))
            inv_sucursales = [
                {
                    "id_sucursal": r.id_sucursal,
                    "sucursal": (r.sucursal or "").strip(),
                    "id_localidad": r.id_localidad,
                    "localidad": (r.localidad or "").strip(),
                    "tipo_contexto": "SEDE_CENTRAL" if int(r.id_sucursal) == 1 else "UNIDAD_OPERATIVA",
                }
                for r in suc_q.fetchall()
            ]
            pst_q = await db.execute(text("""
                SELECT puesto_id, tipo_contexto, departamento, puesto
                FROM af.dim_puesto
                WHERE activo = true
                ORDER BY tipo_contexto, departamento NULLS LAST, puesto
            """))
            inv_puestos = [
                {
                    "puesto_id": r.puesto_id,
                    "tipo_contexto": r.tipo_contexto,
                    "departamento": (r.departamento or "").strip(),
                    "puesto": (r.puesto or "").strip(),
                }
                for r in pst_q.fetchall()
            ]
            pers_q = await db.execute(text("""
                SELECT cod_personal, personal
                FROM af.dim_personal
                ORDER BY personal
            """))
            inv_personal = [
                {
                    "cod_personal": str(r.cod_personal).strip(),
                    "personal": (r.personal or "").strip().upper(),
                }
                for r in pers_q.fetchall() if r.personal and str(r.personal).strip()
            ]
            cat_q = await db.execute(text("""
                SELECT cod_categoria, categoria, subcategoria, c_cont_3
                FROM af.dim_categoria
                WHERE COALESCE(activo, true) = true
                ORDER BY categoria, subcategoria
            """))
            inv_categorias = [
                {
                    "cod_categoria": int(r.cod_categoria),
                    "categoria": (r.categoria or "").strip().upper(),
                    "subcategoria": (r.subcategoria or "").strip().upper(),
                    "c_cont_3": str(r.c_cont_3 or "").strip(),
                }
                for r in cat_q.fetchall()
            ]
            serialized_catalogos_inv = {
                "sucursales": inv_sucursales,
                "puestos": inv_puestos,
                "personal": inv_personal,
                "categorias": inv_categorias,
                "estados": list(ESTADOS_INVENTARIO),
                "generado_en": datetime.now(timezone.utc).isoformat(),
            }
        except Exception as err_cat_inv:
            raise RuntimeError("No se pudo exportar el catálogo de inventario") from err_cat_inv

        try:
            faltantes_map = {}
            for reg in (serialized_reg or []):
                if str(reg.get("sub_modulo") or "").strip().upper() == "FALTANTE" and reg.get("estado_regularizacion") != "DESCARTADO":
                    cod_f = str(reg.get("cod_patrimonial") or "").strip()
                    if cod_f:
                        faltantes_map[cod_f] = reg
            for inv_i in (serialized_inv or []):
                if str(inv_i.get("tipo") or "").strip().upper() == "FALTANTE":
                    cod_f = str(inv_i.get("cod_patrimonial") or "").strip()
                    if cod_f and cod_f not in faltantes_map:
                        faltantes_map[cod_f] = inv_i

            verification_rows = await db.execute(text("SELECT uid, verificado, observaciones FROM af.fct_verificacion_campo"))
            verification_map = {r.uid: {"verificado": r.verificado, "observaciones_inventario": r.observaciones} for r in verification_rows}
            serialized_inv_unificado = []
            seen_inv_codes = set()

            for orm_act, s_act in zip(items, serialized_data):
                cod = str(s_act.get("cod_patrimonial") or "").strip()
                if cod:
                    seen_inv_codes.add(cod)
                cta = str(s_act.get("cuenta_contable") or "").strip()
                doc_tipo = str(s_act.get("documento_tipo") or "").strip().upper()
                if cod.startswith("339") or cta.startswith("339") or doc_tipo == "OBRA":
                    tipo_origen = "OBRA EN CURSO"
                elif doc_tipo == "INCORPORACION":
                    tipo_origen = "INCORPORACIÓN"
                else:
                    tipo_origen = "ACTIVO FIJO"

                falt_info = faltantes_map.get(cod)
                estado_final = "FALTANTE" if falt_info else (s_act.get("estado_activo") or "BUENO")
                serialized_inv_unificado.append({
                    "uid": f"ACTIVO:{cod}",
                    "origen_tabla": "ACTIVO",
                    "documento_tipo": doc_tipo,
                    "cod_patrimonial": cod,
                    "tipo_origen": tipo_origen,
                    "n_doc": s_act.get("n_doc") or "",
                    "n_acta": s_act.get("n_acta") or s_act.get("n_acta_entrega") or "",
                    "fecha_ingreso": _fecha_ingreso_inventario(s_act),
                    "denominacion": s_act.get("denominacion") or "",
                    "categoria": s_act.get("categoria") or "",
                    "subcategoria": s_act.get("subcategoria") or "",
                    "marca": s_act.get("marca") or "",
                    "modelo": s_act.get("modelo") or "",
                    "numero_serie": s_act.get("numero_serie") or "",
                    "color": s_act.get("color") or "",
                    "placa": s_act.get("placa") or "",
                    "caracteristicas_accesorios": s_act.get("caracteristicas_accesorios") or "",
                    "observaciones": (falt_info.get("observaciones") if falt_info else "") or "",
                    "id_sucursal": getattr(orm_act, "id_sucursal", None),
                    "sucursal": s_act.get("sucursal") or "",
                    "localidad": s_act.get("localidad") or "",
                    "unidad": s_act.get("unidad") or "",
                    "puesto_id": getattr(orm_act, "puesto_id", None),
                    "puesto": s_act.get("puesto") or "",
                    "cod_personal": getattr(orm_act, "cod_personal", None),
                    "responsable": (s_act.get("custodio") if doc_tipo == "OBRA" else s_act.get("responsable")) or "Sin Asignar",
                    "responsable_institucional": "OAD" if doc_tipo == "OBRA" else "",
                    "estado_activo": estado_final,
                    "valor_en_libros": s_act.get("valor_en_libros") or 0,
                    "valor_neto": s_act.get("valor_neto") or 0,
                })

            for reg in (serialized_reg or []):
                sub = str(reg.get("sub_modulo") or "").strip().upper()
                if sub == "FALTANTE":
                    continue
                cod = str(reg.get("cod_patrimonial") or "").strip()
                if cod and cod in seen_inv_codes:
                    continue
                if cod:
                    seen_inv_codes.add(cod)

                if sub == "CONCILIACION":
                    tipo_origen = "CONCILIACIÓN"
                elif sub == "SOBRANTE":
                    tipo_origen = "SOBRANTE"
                elif sub == "TERCERO":
                    tipo_origen = "BIEN DE TERCEROS"
                elif sub == "CONTROL":
                    tipo_origen = "BIEN DE CONTROL"
                else:
                    tipo_origen = sub or "REGULARIZACIÓN"

                id_reg = reg.get("id_regularizacion")
                serialized_inv_unificado.append({
                    "uid": f"REG:{id_reg}",
                    "origen_tabla": "REGULARIZACION",
                    "id_regularizacion": id_reg,
                    "sub_modulo": sub,
                    "cod_patrimonial": cod or str(id_reg),
                    "cod_patrimonial_anterior": (reg.get("cod_patrimonial_anterior") or "") if sub == "CONTROL" else "",
                    "tipo_origen": tipo_origen,
                    "n_doc": reg.get("n_acta") or cod or "",
                    "n_acta": reg.get("n_acta") or "",
                    "fecha_ingreso": _fecha_ingreso_inventario(reg),
                    "denominacion": reg.get("denominacion") or "",
                    "categoria": reg.get("categoria") or "",
                    "subcategoria": reg.get("subcategoria") or "",
                    "marca": reg.get("marca") or "",
                    "modelo": reg.get("modelo") or "",
                    "numero_serie": reg.get("numero_serie") or "",
                    "color": reg.get("color") or "",
                    "placa": reg.get("placa") or "",
                    "caracteristicas_accesorios": reg.get("caracteristicas_accesorios") or "",
                    "observaciones": reg.get("observaciones") or reg.get("observaciones_calidad") or "",
                    "id_sucursal": reg.get("id_sucursal"),
                    "sucursal": reg.get("sucursal") or "",
                    "localidad": reg.get("localidad") or "",
                    "unidad": reg.get("unidad") or "",
                    "puesto_id": reg.get("puesto_id"),
                    "puesto": reg.get("puesto") or "",
                    "cod_personal": reg.get("cod_personal"),
                    "responsable": (reg.get("propietario_manual") or reg.get("responsable") or "Sin Asignar") if sub == "TERCERO" else (reg.get("responsable") or "Sin Asignar"),
                    "estado_activo": reg.get("estado_activo") or "REGULAR",
                    "valor_en_libros": reg.get("valor_en_libros") or 0,
                    "valor_neto": reg.get("valor_en_libros") or 0,
                })

            for cod_f, falt in faltantes_map.items():
                if cod_f in seen_inv_codes:
                    continue
                seen_inv_codes.add(cod_f)
                id_reg = falt.get("id_regularizacion")
                serialized_inv_unificado.append({
                    "uid": f"REG:{id_reg or cod_f}",
                    "origen_tabla": "REGULARIZACION" if id_reg else "INVENTARIO_FISICO",
                    "id_regularizacion": id_reg,
                    "sub_modulo": "FALTANTE",
                    "cod_patrimonial": cod_f,
                    "tipo_origen": "FALTANTE",
                    "n_doc": cod_f,
                    "n_acta": falt.get("n_acta") or "",
                    "fecha_ingreso": _fecha_ingreso_inventario(falt),
                    "denominacion": falt.get("denominacion") or "BIEN FALTANTE",
                    "categoria": falt.get("categoria") or "FALTANTES",
                    "subcategoria": falt.get("subcategoria") or "Faltante de Inventario",
                    "marca": falt.get("marca") or "",
                    "modelo": falt.get("modelo") or "",
                    "numero_serie": falt.get("numero_serie") or "",
                    "color": falt.get("color") or "",
                    "placa": falt.get("placa") or "",
                    "caracteristicas_accesorios": falt.get("caracteristicas_accesorios") or "",
                    "observaciones": falt.get("observaciones") or "",
                    "id_sucursal": falt.get("id_sucursal"),
                    "sucursal": falt.get("sucursal") or "",
                    "localidad": falt.get("localidad") or "",
                    "unidad": falt.get("unidad") or "",
                    "puesto_id": falt.get("puesto_id"),
                    "puesto": falt.get("puesto") or "",
                    "cod_personal": falt.get("cod_personal"),
                    "responsable": falt.get("responsable") or "PENDIENTE DE UBICACIÓN",
                    "estado_activo": "FALTANTE",
                    "valor_en_libros": falt.get("valor_en_libros") or 0,
                    "valor_neto": 0,
                })
            # Incluye los bienes de las tablas anteriores que aún no figuran en Regularización.
            origins = (
                ("BIENES_TERCEROS", "TER", serialized_ter),
                ("INVENTARIO_FISICO", "INV", [row for row in serialized_inv if row.get("tipo") == "SOBRANTE"]),
            )
            origin_labels = {"TERCERO": "BIEN DE TERCEROS", "CONTROL": "BIEN DE CONTROL", "SOBRANTE": "SOBRANTE"}
            for source, prefix, records in origins:
                for record in records:
                    cod = str(record.get("cod_patrimonial") or "").strip()
                    tipo = record.get("tipo")
                    if not cod or cod in seen_inv_codes or tipo not in origin_labels:
                        continue
                    seen_inv_codes.add(cod)
                    fields = (
                        "denominacion", "categoria", "subcategoria", "marca", "modelo", "numero_serie",
                        "color", "caracteristicas_accesorios", "observaciones", "id_sucursal",
                        "sucursal", "localidad", "cod_personal",
                    )
                    serialized_inv_unificado.append({
                        **{field: record.get(field) for field in fields},
                        "uid": f"{prefix}:{cod}",
                        "origen_tabla": source,
                        "sub_modulo": tipo,
                        "cod_patrimonial": cod,
                        "tipo_origen": origin_labels[tipo],
                        "fecha_ingreso": _fecha_ingreso_inventario(record),
                        "estado_activo": "REGULAR",
                        "responsable": record.get("propietario_manual") or record.get("responsable") or "Sin Asignar",
                    })
        except Exception as err_inv_unif:
            raise RuntimeError("No se pudo exportar el inventario unificado") from err_inv_unif
        
        puestos_inv_por_id = {p["puesto_id"]: p for p in inv_puestos}
        for record in serialized_inv_unificado:
            puesto = puestos_inv_por_id.get(record.get("puesto_id"))
            contexto = "SEDE_CENTRAL" if record.get("id_sucursal") == 1 else "UNIDAD_OPERATIVA"
            if puesto and puesto["tipo_contexto"] == contexto and puesto["departamento"]:
                record["unidad"] = puesto["departamento"]
            record.update(verification_map.get(record.get("uid"), {"verificado": False, "observaciones_inventario": record.get("observaciones") or ""}))

        # Crear directorios si no existen
        if dir_name:
            os.makedirs(dir_name, exist_ok=True)
        os.makedirs(inventario_portal_dir, exist_ok=True)
            
        # Escribir físicamente los JSONs minificados y compactos (sin campos null/vacíos -> ~70% más ligeros en GitHub Pages)
        def _compact_payload(obj):
            if isinstance(obj, list):
                return [_compact_payload(item) for item in obj]
            if isinstance(obj, dict):
                return {
                    k: (_compact_payload(v) if isinstance(v, (dict, list)) else v)
                    for k, v in obj.items()
                    if v is not None and v != ""
                }
            return obj

        def save_files():
            inventory = _compact_payload(serialized_inv_unificado)
            catalog = _compact_payload(serialized_catalogos_inv)
            receipts = _compact_payload(serialized_campo_receipts)
            try:
                previous_catalog = json.loads(Path(inv_portal_cat_path).read_bytes())
                previous_cutoff = previous_catalog.pop("generado_en", None)
                if (
                    previous_cutoff
                    and previous_catalog == {key: value for key, value in catalog.items() if key != "generado_en"}
                    and json.loads(Path(inv_portal_unif_path).read_bytes()) == inventory
                    and json.loads(Path(inv_portal_receipt_path).read_bytes()) == receipts
                ):
                    catalog["generado_en"] = previous_cutoff
            except (OSError, ValueError, AttributeError):
                pass

            files_to_save = [
                (export_path, serialized_data), (root_export_path, serialized_data),
                (cel_export_path, serialized_celulares), (root_cel_export_path, serialized_celulares),
                (inv_export_path, serialized_inv), (root_inv_export_path, serialized_inv),
                (ter_export_path, serialized_ter), (root_ter_export_path, serialized_ter),
                (sal_export_path, serialized_sal), (root_sal_export_path, serialized_sal),
                (transf_export_path, serialized_transf), (root_transf_export_path, serialized_transf),
                (cat_export_path, serialized_catalogos), (root_cat_export_path, serialized_catalogos),
                (reg_export_path, serialized_reg), (root_reg_export_path, serialized_reg),
                (veh_export_path, serialized_veh_comp), (root_veh_export_path, serialized_veh_comp),
                (inv_unif_export_path, inventory), (root_inv_unif_export_path, inventory), (inv_portal_unif_path, inventory),
                (inv_portal_receipt_path, receipts),
                (cat_inv_export_path, catalog), (root_cat_inv_export_path, catalog), (inv_portal_cat_path, catalog),
            ]
            encoded_cache = {
                id(data): json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                for data in (inventory, catalog, receipts)
            }
            for target_file, data in files_to_save:
                key = id(data)
                if key not in encoded_cache:
                    encoded_cache[key] = json.dumps(_compact_payload(data), ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                target = Path(target_file)
                content = encoded_cache[key]
                if not target.is_file() or target.read_bytes() != content:
                    target.write_bytes(content)
                
            # Copiar archivos físicos subidos al dashboard público y raíz del repositorio
            uploads_dir = os.path.join(repo_root, "uploads")
            public_uploads_dir = os.path.join(dir_name, "uploads")
            if os.path.exists(uploads_dir):
                os.makedirs(public_uploads_dir, exist_ok=True)
                for item in os.listdir(uploads_dir):
                    s_path = os.path.join(uploads_dir, item)
                    d_path = os.path.join(public_uploads_dir, item)
                    if os.path.isfile(s_path):
                        shutil.copy2(s_path, d_path)
                        
            # Mantener assets locales en el portal independiente INVENTARIO/
            inv_vendor_dir = os.path.join(inventario_portal_dir, "vendor")
            os.makedirs(inv_vendor_dir, exist_ok=True)
            for vendor_file in ("xlsx.full.min.js", "jspdf.umd.min.js", "jspdf.plugin.autotable.min.js"):
                pub_vf = os.path.join(dir_name, "vendor", vendor_file)
                if os.path.exists(pub_vf):
                    shutil.copy2(pub_vf, os.path.join(inv_vendor_dir, vendor_file))
            pub_logo = os.path.join(dir_name, "logo.jpg")
            if os.path.exists(pub_logo):
                shutil.copy2(pub_logo, os.path.join(inventario_portal_dir, "logo.jpg"))

            # Sincronizar salidas.json y transferencias.json con el frontend React estático
            for src_file, rel_name in [
                (root_sal_export_path, "salidas.json"),
                (root_transf_export_path, "transferencias.json"),
            ]:
                for fe_target in [
                    os.path.join(repo_root, "frontend", "public", rel_name),
                    os.path.join(repo_root, "frontend", "dist", rel_name),
                    os.path.join(repo_root, "backend", "app", "static", rel_name),
                ]:
                    if os.path.exists(os.path.dirname(fe_target)):
                        shutil.copy2(src_file, fe_target)
                        
            # Copiar carpeta soat_pdfs tanto a public_dashboard/soat_pdfs como a repo_root/soat_pdfs
            uploads_soat_dir = os.path.join(uploads_dir, "soat_pdfs")
            public_soat_dir = os.path.join(dir_name, "soat_pdfs")
            root_soat_dir = os.path.join(repo_root, "soat_pdfs")
            if os.path.exists(uploads_soat_dir):
                os.makedirs(public_soat_dir, exist_ok=True)
                os.makedirs(root_soat_dir, exist_ok=True)
                for item in os.listdir(uploads_soat_dir):
                    s_path = os.path.join(uploads_soat_dir, item)
                    if os.path.isfile(s_path):
                        shutil.copy2(s_path, os.path.join(public_soat_dir, item))
                        shutil.copy2(s_path, os.path.join(root_soat_dir, item))

            # Copiar carpeta tive_pdfs tanto a public_dashboard/tive_pdfs como a repo_root/tive_pdfs
            uploads_tive_dir = os.path.join(uploads_dir, "tive_pdfs")
            public_tive_dir = os.path.join(dir_name, "tive_pdfs")
            root_tive_dir = os.path.join(repo_root, "tive_pdfs")
            if os.path.exists(uploads_tive_dir):
                os.makedirs(public_tive_dir, exist_ok=True)
                os.makedirs(root_tive_dir, exist_ok=True)
                for item in os.listdir(uploads_tive_dir):
                    s_path = os.path.join(uploads_tive_dir, item)
                    if os.path.isfile(s_path):
                        shutil.copy2(s_path, os.path.join(public_tive_dir, item))
                        shutil.copy2(s_path, os.path.join(root_tive_dir, item))
        await asyncio.to_thread(save_files)
        
        # Publicar sobre la rama de GitHub Pages sin modificar el repositorio local.
        git_status = await asyncio.to_thread(publish_dashboard, repo_root)

        if git_status["status"] != "success":
            raise HTTPException(status_code=502, detail=f"{git_status['message']} {git_status.get('detail', '')}")

        return {
            "status": "success",
            "message": f"Sincronización completada exitosamente. Se exportaron {len(serialized_data)} activos y {len(serialized_celulares)} celulares.",
            "export_path": export_path,
            "total_records": len(serialized_data),
            "total_celulares": len(serialized_celulares),
            "git_sync": git_status
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error durante el proceso de exportación y sincronización: {str(e)}"
        )


async def _sincronizar_publico_core(db: AsyncSession):
    """Serializa la sincronización pública para evitar carreras entre borrados y JSON locales."""
    async with _get_sync_lock():
        return await _sincronizar_publico_unlocked(db)


@router.post("/activos/sincronizar-publico", status_code=status.HTTP_200_OK)
async def sincronizar_publico(
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user)
):
    """Exporta los archivos JSON del dashboard y sincroniza con Git. Requiere autenticación."""
    return await _sincronizar_publico_core(db)


async def trigger_bg_sincronizar():
    """Ejecuta la sincronización en background usando una sesión dedicada e independiente."""
    try:
        from app.core.database import async_session
        async with async_session() as bg_db:
            result = await _sincronizar_publico_core(bg_db)
            return result["git_sync"]
    except HTTPException as e:
        print(f"Background sync error: {e.detail}")
        return {"status": "error", "message": str(e.detail)}
    except Exception as e:
        print(f"Background sync error: {e}")
        return {"status": "error", "message": "No se pudo publicar la confirmación del inventario."}


# ── Endpoints de listas de dimensiones (para selectores del formulario) ──────

@router.get("/listas/sucursales", response_model=List[SucursalDTO], tags=["Listas"])
async def get_lista_sucursales(db: AsyncSession = Depends(get_db)):
    """Retorna las sucursales activas desde vw_lista_sucursal ordenadas por id_sucursal."""
    try:
        result = await db.execute(select(VwListaSucursal).order_by(VwListaSucursal.value))
        sucursales = result.scalars().all()
        EXCLUDE = {"SELVA CENTRAL", "EPS SELVA CENTRAL", "SELVA CENTRAL S.A.", "RETIRADAS", "SIN ASIGNAR"}
        return [
            s for s in sucursales 
            if (s.label or '').upper().strip() not in EXCLUDE and (s.localidad or '').upper().strip() not in EXCLUDE
        ]
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/listas/subcategorias", response_model=List[SubcategoriaDTO], tags=["Listas"])
async def get_lista_subcategorias(db: AsyncSession = Depends(get_db)):
    """Retorna las subcategorías activas desde vw_lista_subcategoria."""
    try:
        result = await db.execute(select(VwListaSubcategoria))
        return result.scalars().all()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/listas/puestos", response_model=List[PuestoDTO], tags=["Listas"])
async def get_lista_puestos(
    id_sucursal: Optional[int] = None,
    db: AsyncSession = Depends(get_db)
):
    """Retorna los puestos activos, filtrados opcionalmente por id_sucursal."""
    try:
        query = select(VwListaPuestoPorSucursal)
        if id_sucursal:
            query = query.where(VwListaPuestoPorSucursal.id_sucursal == id_sucursal)
        result = await db.execute(query)
        return result.scalars().all()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/listas/personal", response_model=List[PersonalDTO], tags=["Listas"])
async def get_lista_personal(db: AsyncSession = Depends(get_db)):
    """Retorna el personal activo desde vw_lista_personal."""
    try:
        result = await db.execute(select(VwListaPersonal))
        return result.scalars().all()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/listas/localidades", response_model=List[LocalidadDTO], tags=["Listas"])
async def get_lista_localidades(db: AsyncSession = Depends(get_db)):
    """Retorna las localidades seleccionables ordenadas por id_localidad.
    Excluye SELVA CENTRAL (usada como agrupador), SIN ASIGNAR y RETIRADAS.
    """
    try:
        result = await db.execute(
            select(VwListaLocalidad).order_by(VwListaLocalidad.value)
        )
        return result.scalars().all()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/listas/cuentas-contables", response_model=List[CuentaContableDTO], tags=["Listas"])
async def get_lista_cuentas_contables(db: AsyncSession = Depends(get_db)):
    """Retorna las cuentas contables desde vw_lista_cuenta_contable."""
    try:
        result = await db.execute(select(VwListaCuentaContable))
        return result.scalars().all()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/listas/centros-costo", response_model=List[CentroCostoDTO], tags=["Listas"])
async def get_lista_centros_costo(db: AsyncSession = Depends(get_db)):
    """Retorna los centros de costo desde vw_lista_centro_costo."""
    try:
        result = await db.execute(select(VwListaCentroCosto))
        return result.scalars().all()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/listas/fuentes", response_model=List[FuenteDTO], tags=["Listas"])
async def get_lista_fuentes(db: AsyncSession = Depends(get_db)):
    """Retorna las fuentes de financiamiento desde vw_lista_fuente."""
    try:
        result = await db.execute(select(VwListaFuente))
        return result.scalars().all()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/compras", response_model=List[CompraResponse], tags=["Documentos"])
async def get_compras(db: AsyncSession = Depends(get_db)):
    """Obtiene la lista de todos los expedientes de compra registrados."""
    try:
        result = await db.execute(select(Compra).order_by(Compra.n_doc.desc()))
        compras = result.scalars().all()
        
        # Check which ones are in use
        in_use_res = await db.execute(
            select(Activo.n_doc_compra).where(Activo.n_doc_compra.isnot(None)).distinct()
        )
        in_use_docs = set(in_use_res.scalars().all())
        
        for c in compras:
            c.en_uso = c.n_doc in in_use_docs
            
        return compras
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/compras", response_model=CompraResponse, tags=["Documentos"])
async def create_compra(compra_in: CompraCreate, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Registra o actualiza un expediente de compra directamente."""
    n_doc_clean = clean_digits(compra_in.n_doc)
    if not n_doc_clean:
        raise HTTPException(status_code=400, detail="El número de documento es obligatorio.")
    if len(n_doc_clean) != 7:
        raise HTTPException(status_code=400, detail="El N° Documento de Orden de Compra debe tener exactamente 7 dígitos.")
    compra_in.n_doc = n_doc_clean

    np_clean = clean_digits(compra_in.nota_pedido)
    if np_clean:
        if len(np_clean) > 7:
            raise HTTPException(status_code=400, detail="La Nota de Pedido no debe tener más de 7 dígitos.")
    compra_in.nota_pedido = np_clean

    cert_clean = clean_digits(compra_in.certificacion_presupuestal)
    if cert_clean:
        if len(cert_clean) < 4:
            cert_clean = cert_clean.zfill(4)
    compra_in.certificacion_presupuestal = cert_clean

    result = await db.execute(select(Compra).where(Compra.n_doc == n_doc_clean))
    db_compra = result.scalar_one_or_none()
    
    # c_cont_3 is derived from the first account code associated with assets of this doc if needed, or left empty
    c_cont_3 = None

    if db_compra:
        db_compra.fecha_oc = compra_in.fecha_oc
        db_compra.id_localidad = compra_in.id_localidad
        db_compra.nota_pedido = np_clean
        db_compra.certificacion_presupuestal = cert_clean
        db_compra.c_cont_3 = c_cont_3
        db_compra.id_fuente = compra_in.id_fuente
        db_compra.requerido_por = compra_in.requerido_por
        db_compra.concepto = compra_in.concepto
    else:
        db_compra = Compra(
            n_doc=n_doc_clean,
            fecha_oc=compra_in.fecha_oc,
            id_localidad=compra_in.id_localidad,
            nota_pedido=np_clean,
            certificacion_presupuestal=cert_clean,
            c_cont_3=c_cont_3,
            id_fuente=compra_in.id_fuente,
            requerido_por=compra_in.requerido_por,
            concepto=compra_in.concepto
        )
        db.add(db_compra)
        
    try:
        if compra_in.fecha_oc:
            await db.execute(
                text("""
                    UPDATE af.fct_registro_activos
                    SET fecha_alta_factura = :fecha_oc
                    WHERE (n_doc_compra = :n_doc OR (n_doc = :n_doc AND documento_tipo = 'COMPRA'))
                """),
                {"fecha_oc": compra_in.fecha_oc, "n_doc": n_doc_clean}
            )

        await db.commit()
        await db.refresh(db_compra)

        try:
            asyncio.create_task(trigger_bg_sincronizar())
        except Exception:
            pass

        return db_compra
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al registrar la compra: {str(e)}")


@router.get("/compras/{n_doc}", tags=["Documentos"])
async def get_compra(n_doc: str, db: AsyncSession = Depends(get_db)):
    """Busca un expediente de compra por su número de documento."""
    result = await db.execute(select(Compra).where(Compra.n_doc == n_doc))
    db_compra = result.scalar_one_or_none()
    if not db_compra:
        raise HTTPException(status_code=404, detail="Compra no encontrada.")
    return db_compra


@router.delete("/compras/{n_doc}", status_code=status.HTTP_204_NO_CONTENT, tags=["Documentos"])
async def delete_compra(n_doc: str, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Elimina una compra si no está vinculada a ningún activo fijo."""
    result = await db.execute(select(Compra).where(Compra.n_doc == n_doc))
    db_compra = result.scalar_one_or_none()
    if not db_compra:
        raise HTTPException(status_code=404, detail="Compra no encontrada.")
    
    # Validar vínculo
    vinculos_res = await db.execute(select(Activo).where(Activo.n_doc_compra == n_doc))
    if vinculos_res.scalars().first():
        raise HTTPException(
            status_code=400,
            detail="No se puede eliminar la Orden de Compra porque está vinculada a uno o más activos fijos."
        )
    
    try:
        await db.delete(db_compra)
        await db.commit()
        return None
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al eliminar la orden de compra: {str(e)}")


@router.put("/compras/{n_doc}/rename", response_model=CompraResponse, tags=["Documentos"])
async def rename_compra(n_doc: str, rename_in: DocumentRename, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Renombra un expediente de compra modificando su clave primaria y propagando a activos fijos."""
    result = await db.execute(select(Compra).where(Compra.n_doc == n_doc))
    db_compra = result.scalar_one_or_none()
    if not db_compra:
        raise HTTPException(status_code=404, detail="Orden de compra no encontrada.")

    new_n_doc_clean = clean_digits(rename_in.new_n_doc)
    if not new_n_doc_clean:
        raise HTTPException(status_code=400, detail="El número de documento es obligatorio.")
    if len(new_n_doc_clean) != 7:
        raise HTTPException(status_code=400, detail="El nuevo N° Documento de Orden de Compra debe tener exactamente 7 dígitos.")

    if new_n_doc_clean == n_doc:
        return db_compra

    exist_result = await db.execute(select(Compra).where(Compra.n_doc == new_n_doc_clean))
    if exist_result.scalar_one_or_none():
        raise HTTPException(status_code=400, detail="Ya existe otra orden de compra con el nuevo número de documento.")

    try:
        await db.execute(
            text("UPDATE af.fct_compra SET n_doc = :new_doc WHERE n_doc = :old_doc"),
            {"new_doc": new_n_doc_clean, "old_doc": n_doc}
        )
        await db.commit()
        new_result = await db.execute(select(Compra).where(Compra.n_doc == new_n_doc_clean))
        return new_result.scalar_one()
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al renombrar la orden de compra: {str(e)}")


@router.get("/incorporaciones", response_model=List[IncorporacionResponse], tags=["Documentos"])
async def get_incorporaciones(db: AsyncSession = Depends(get_db)):
    """Obtiene la lista de todas las incorporaciones registradas."""
    try:
        result = await db.execute(select(Incorporacion).order_by(Incorporacion.n_doc.desc()))
        incorporaciones = result.scalars().all()
        
        # Check which ones are in use
        in_use_res = await db.execute(
            select(Activo.n_doc_incorporacion).where(Activo.n_doc_incorporacion.isnot(None)).distinct()
        )
        in_use_docs = set(in_use_res.scalars().all())
        
        for i in incorporaciones:
            i.en_uso = i.n_doc in in_use_docs
            
        return incorporaciones
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/incorporaciones", response_model=IncorporacionResponse, tags=["Documentos"])
async def create_incorporacion(inc_in: IncorporacionCreate, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Registra o actualiza una incorporación directamente."""
    n_doc_clean = inc_in.n_doc.strip() if inc_in.n_doc else None
    if not n_doc_clean:
        raise HTTPException(status_code=400, detail="El número de documento es obligatorio.")
    if len(n_doc_clean) > 30:
        raise HTTPException(status_code=400, detail="El N° Expediente de Incorporación no debe exceder los 30 caracteres.")
    inc_in.n_doc = n_doc_clean

    np_clean = clean_digits(inc_in.nota_pedido) if inc_in.nota_pedido else None
    if np_clean:
        if len(np_clean) > 7:
            raise HTTPException(status_code=400, detail="La Nota de Pedido no debe tener más de 7 dígitos.")
    inc_in.nota_pedido = np_clean

    cert_clean = clean_digits(inc_in.certificacion_presupuestal) if inc_in.certificacion_presupuestal else None
    if cert_clean:
        if len(cert_clean) < 4:
            cert_clean = cert_clean.zfill(4)
    inc_in.certificacion_presupuestal = cert_clean

    result = await db.execute(select(Incorporacion).where(Incorporacion.n_doc == n_doc_clean))
    db_inc = result.scalar_one_or_none()
    
    if db_inc:
        db_inc.fecha_doc = inc_in.fecha_doc
        db_inc.id_localidad = inc_in.id_localidad
        db_inc.nota_pedido = np_clean
        db_inc.certificacion_presupuestal = cert_clean
        db_inc.id_fuente = inc_in.id_fuente
        db_inc.fuente_origen = inc_in.fuente_origen
        db_inc.origen = inc_in.origen
        db_inc.fecha_alta = inc_in.fecha_alta
        db_inc.concepto = inc_in.concepto
    else:
        db_inc = Incorporacion(
            n_doc=n_doc_clean,
            fecha_doc=inc_in.fecha_doc,
            id_localidad=inc_in.id_localidad,
            nota_pedido=np_clean,
            certificacion_presupuestal=cert_clean,
            id_fuente=inc_in.id_fuente,
            fuente_origen=inc_in.fuente_origen,
            origen=inc_in.origen,
            fecha_alta=inc_in.fecha_alta,
            concepto=inc_in.concepto
        )
        db.add(db_inc)
        
    try:
        if inc_in.fecha_doc or inc_in.fecha_alta:
            await db.execute(
                text("""
                    UPDATE af.fct_registro_activos
                    SET fecha_alta_factura = COALESCE(:fecha_doc, fecha_alta_factura),
                        fecha_asignacion = COALESCE(:fecha_alta, fecha_asignacion)
                    WHERE (n_doc_incorporacion = :n_doc OR (n_doc = :n_doc AND documento_tipo = 'INCORPORACION'))
                """),
                {
                    "fecha_doc": inc_in.fecha_doc,
                    "fecha_alta": inc_in.fecha_alta,
                    "n_doc": n_doc_clean
                }
            )

        await db.commit()
        await db.refresh(db_inc)

        try:
            asyncio.create_task(trigger_bg_sincronizar())
        except Exception:
            pass

        return db_inc
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al registrar la incorporación: {str(e)}")


@router.get("/incorporaciones/{n_doc}", tags=["Documentos"])
async def get_incorporacion(n_doc: str, db: AsyncSession = Depends(get_db)):
    """Busca un documento de incorporación por su número de documento."""
    result = await db.execute(select(Incorporacion).where(Incorporacion.n_doc == n_doc))
    db_inc = result.scalar_one_or_none()
    if not db_inc:
        raise HTTPException(status_code=404, detail="Incorporación no encontrada.")
    return db_inc


@router.put("/incorporaciones/{n_doc}/rename", response_model=IncorporacionResponse, tags=["Documentos"])
async def rename_incorporacion(n_doc: str, rename_in: DocumentRename, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Renombra un expediente de incorporación modificando su clave primaria y propagando a activos fijos."""
    result = await db.execute(select(Incorporacion).where(Incorporacion.n_doc == n_doc))
    db_inc = result.scalar_one_or_none()
    if not db_inc:
        raise HTTPException(status_code=404, detail="Resolución de incorporación no encontrada.")

    new_n_doc_clean = rename_in.new_n_doc.strip() if rename_in.new_n_doc else None
    if not new_n_doc_clean:
        raise HTTPException(status_code=400, detail="El número de documento es obligatorio.")
    if len(new_n_doc_clean) > 30:
        raise HTTPException(status_code=400, detail="El nuevo N° Expediente de Incorporación no debe exceder los 30 caracteres.")

    if new_n_doc_clean == n_doc:
        return db_inc

    exist_result = await db.execute(select(Incorporacion).where(Incorporacion.n_doc == new_n_doc_clean))
    if exist_result.scalar_one_or_none():
        raise HTTPException(status_code=400, detail="Ya existe otra resolución de incorporación con el nuevo número de documento.")

    try:
        await db.execute(
            text("UPDATE af.fct_incorporacion_af SET n_doc = :new_doc WHERE n_doc = :old_doc"),
            {"new_doc": new_n_doc_clean, "old_doc": n_doc}
        )
        await db.commit()
        new_result = await db.execute(select(Incorporacion).where(Incorporacion.n_doc == new_n_doc_clean))
        return new_result.scalar_one()
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al renombrar la resolución de incorporación: {str(e)}")


@router.delete("/incorporaciones/{n_doc}", status_code=status.HTTP_204_NO_CONTENT, tags=["Documentos"])
async def delete_incorporacion(n_doc: str, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Elimina una incorporación si no está vinculada a ningún activo fijo."""
    result = await db.execute(select(Incorporacion).where(Incorporacion.n_doc == n_doc))
    db_inc = result.scalar_one_or_none()
    if not db_inc:
        raise HTTPException(status_code=404, detail="Incorporación no encontrada.")
        
    # Validar vínculo
    vinculos_res = await db.execute(select(Activo).where(Activo.n_doc_incorporacion == n_doc))
    if vinculos_res.scalars().first():
        raise HTTPException(
            status_code=400,
            detail="No se puede eliminar la Incorporación porque está vinculada a uno o más activos fijos."
        )
        
    try:
        await db.delete(db_inc)
        await db.commit()
        return None
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al eliminar la incorporación: {str(e)}")


@router.get("/obras", response_model=List[ObraResponse], tags=["Documentos"])
async def get_obras(db: AsyncSession = Depends(get_db)):
    """Obtiene la lista de todas las obras en curso registradas."""
    try:
        result = await db.execute(select(Obra).order_by(Obra.n_doc.desc()))
        obras = result.scalars().all()
        
        # Check which ones are in use
        in_use_res = await db.execute(
            select(Activo.n_doc_obra).where(Activo.n_doc_obra.isnot(None)).distinct()
        )
        in_use_docs = set(in_use_res.scalars().all())
        
        for o in obras:
            o.en_uso = o.n_doc in in_use_docs
            
        return obras
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/obras", response_model=ObraResponse, tags=["Documentos"])
async def create_obra(obra_in: ObraCreate, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Registra o actualiza una obra en curso directamente."""
    n_doc_clean = obra_in.n_doc.strip() if obra_in.n_doc else None
    if not n_doc_clean:
        raise HTTPException(status_code=400, detail="El número de documento es obligatorio.")
    if len(n_doc_clean) > 30:
        raise HTTPException(status_code=400, detail="El N° Expediente de Obra no debe exceder los 30 caracteres.")
    obra_in.n_doc = n_doc_clean

    np_clean = clean_digits(obra_in.nota_pedido) if obra_in.nota_pedido else None
    if np_clean:
        if len(np_clean) > 7:
            raise HTTPException(status_code=400, detail="La Nota de Pedido no debe tener más de 7 dígitos.")
    obra_in.nota_pedido = np_clean

    cert_clean = clean_digits(obra_in.certificacion_presupuestal) if obra_in.certificacion_presupuestal else None
    if cert_clean:
        if len(cert_clean) < 4:
            cert_clean = cert_clean.zfill(4)
    obra_in.certificacion_presupuestal = cert_clean

    result = await db.execute(select(Obra).where(Obra.n_doc == n_doc_clean))
    db_obra = result.scalar_one_or_none()
    
    if db_obra:
        db_obra.fecha_doc = obra_in.fecha_doc
        db_obra.id_localidad = obra_in.id_localidad
        db_obra.nota_pedido = np_clean
        db_obra.certificacion_presupuestal = cert_clean
        db_obra.c_cont_3 = obra_in.c_cont_3 or '339'
        db_obra.id_fuente = obra_in.id_fuente
        db_obra.fuente_origen = obra_in.fuente_origen
        db_obra.origen = obra_in.origen
        db_obra.fecha_alta = obra_in.fecha_alta
        db_obra.requerido_por = obra_in.requerido_por
        db_obra.concepto = obra_in.concepto
    else:
        db_obra = Obra(
            n_doc=n_doc_clean,
            fecha_doc=obra_in.fecha_doc,
            id_localidad=obra_in.id_localidad,
            nota_pedido=np_clean,
            certificacion_presupuestal=cert_clean,
            c_cont_3=obra_in.c_cont_3 or '339',
            id_fuente=obra_in.id_fuente,
            fuente_origen=obra_in.fuente_origen,
            origen=obra_in.origen,
            fecha_alta=obra_in.fecha_alta,
            requerido_por=obra_in.requerido_por,
            concepto=obra_in.concepto
        )
        db.add(db_obra)
        
    try:
        if obra_in.fecha_doc or obra_in.fecha_alta:
            await db.execute(
                text("""
                    UPDATE af.fct_registro_activos
                    SET fecha_alta_factura = COALESCE(:fecha_doc, fecha_alta_factura),
                        fecha_asignacion = COALESCE(:fecha_alta, fecha_asignacion)
                    WHERE (n_doc_obra = :n_doc OR (n_doc = :n_doc AND documento_tipo = 'OBRA'))
                """),
                {
                    "fecha_doc": obra_in.fecha_doc,
                    "fecha_alta": obra_in.fecha_alta,
                    "n_doc": n_doc_clean
                }
            )

        await db.commit()
        await db.refresh(db_obra)

        try:
            asyncio.create_task(trigger_bg_sincronizar())
        except Exception:
            pass

        return db_obra
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al registrar el expediente de obra: {str(e)}")


@router.get("/obras/generar-codigo-patrimonial", tags=["Documentos"])
@router.get("/obras/generar-codigo-patrimonial/{id_localidad}", tags=["Documentos"])
async def generar_codigo_patrimonial_obra(id_localidad: Optional[int] = 1, db: AsyncSession = Depends(get_db)):
    """
    Genera en automático el código patrimonial de 9 dígitos que comienza con 339 para Obras en Curso.
    Formato: 339 + id_localidad (3d) + correlativo (3d) = 9 dígitos totales (ej: 339001001, 339105001).
    """
    try:
        loc_id = id_localidad if (id_localidad and id_localidad > 0) else 1
        prefix = f"339{loc_id:03d}"
        
        # Buscar activos que tengan este prefijo de 6 dígitos
        result = await db.execute(
            select(Activo).where(Activo.cod_patrimonial.like(f"{prefix}%"))
        )
        activos = result.scalars().all()
        
        max_seq = 0
        import re
        for a in activos:
            if a.cod_patrimonial:
                match = re.match(rf"^{prefix}(\d{{3}})$", a.cod_patrimonial)
                if match:
                    try:
                        seq = int(match.group(1))
                        if seq > max_seq:
                            max_seq = seq
                    except ValueError:
                        pass
        
        siguiente = max_seq + 1
        codigo = f"{prefix}{siguiente:03d}"
        
        # Verificar unicidad
        for _ in range(500):
            existe = await db.execute(select(Activo).where(Activo.cod_patrimonial == codigo))
            if not existe.scalar_one_or_none():
                break
            siguiente += 1
            codigo = f"{prefix}{siguiente:03d}"
            
        return {"codigo": codigo, "siguiente": siguiente}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error al generar código patrimonial para obra: {str(e)}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/obras/{n_doc}", tags=["Documentos"])
async def get_obra(n_doc: str, db: AsyncSession = Depends(get_db)):
    """Busca un expediente de obra en curso por su número de documento."""
    result = await db.execute(select(Obra).where(Obra.n_doc == n_doc))
    db_obra = result.scalar_one_or_none()
    if not db_obra:
        raise HTTPException(status_code=404, detail="Expediente de obra no encontrado.")
    return db_obra


@router.put("/obras/{n_doc}/rename", response_model=ObraResponse, tags=["Documentos"])
async def rename_obra(n_doc: str, rename_in: DocumentRename, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Renombra un expediente de obra modificando su clave primaria y propagando a activos fijos."""
    result = await db.execute(select(Obra).where(Obra.n_doc == n_doc))
    db_obra = result.scalar_one_or_none()
    if not db_obra:
        raise HTTPException(status_code=404, detail="Expediente de obra no encontrado.")

    new_n_doc_clean = rename_in.new_n_doc.strip() if rename_in.new_n_doc else None
    if not new_n_doc_clean:
        raise HTTPException(status_code=400, detail="El número de documento es obligatorio.")
    if len(new_n_doc_clean) > 30:
        raise HTTPException(status_code=400, detail="El nuevo N° Expediente de Obra no debe exceder los 30 caracteres.")

    if new_n_doc_clean == n_doc:
        return db_obra

    exist_result = await db.execute(select(Obra).where(Obra.n_doc == new_n_doc_clean))
    if exist_result.scalar_one_or_none():
        raise HTTPException(status_code=400, detail="Ya existe otro expediente de obra con el nuevo número de documento.")

    try:
        await db.execute(
            text("UPDATE af.fct_obra SET n_doc = :new_doc WHERE n_doc = :old_doc"),
            {"new_doc": new_n_doc_clean, "old_doc": n_doc}
        )
        await db.commit()
        new_result = await db.execute(select(Obra).where(Obra.n_doc == new_n_doc_clean))
        return new_result.scalar_one()
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al renombrar el expediente de obra: {str(e)}")


@router.delete("/obras/{n_doc}", status_code=status.HTTP_204_NO_CONTENT, tags=["Documentos"])
async def delete_obra(n_doc: str, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Elimina un expediente de obra si no está vinculado a ningún activo fijo."""
    result = await db.execute(select(Obra).where(Obra.n_doc == n_doc))
    db_obra = result.scalar_one_or_none()
    if not db_obra:
        raise HTTPException(status_code=404, detail="Expediente de obra no encontrado.")
        
    # Validar vínculo
    vinculos_res = await db.execute(select(Activo).where(Activo.n_doc_obra == n_doc))
    if vinculos_res.scalars().first():
        raise HTTPException(
            status_code=400,
            detail="No se puede eliminar la Obra en Curso porque está vinculada a uno o más activos fijos."
        )
        
    try:
        await db.delete(db_obra)
        await db.commit()
        return None
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al eliminar el expediente de obra: {str(e)}")


# ═══════════════════════════════════════════════════════════
# ENDPOINTS MÓDULO CELULARES
# ═══════════════════════════════════════════════════════════

@router.get("/celulares/generar-codigo/{id_sucursal}", tags=["Celulares"])
async def generar_codigo_celular(id_sucursal: int, db: AsyncSession = Depends(get_db)):
    """
    Genera el siguiente código de control disponible para un celular
    en la sucursal indicada. Formato: {id_sucursal}-{siguiente:03d}
    """
    try:
        # Obtener la sucursal para validar que existe
        suc_result = await db.execute(
            select(VwListaSucursal).where(VwListaSucursal.value == id_sucursal)
        )
        suc = suc_result.scalar_one_or_none()
        if not suc:
            raise HTTPException(status_code=404, detail="Sucursal no encontrada.")

        # Obtener los celulares registrados en esta sucursal
        result = await db.execute(
            select(Celular).where(Celular.id_sucursal == id_sucursal)
        )
        celulares = result.scalars().all()

        # Parsear los códigos existentes para encontrar el secuencial máximo
        max_seq = 0
        import re
        for c in celulares:
            if c.cod_control:
                # Buscar patrón numerico: {id_sucursal}-{secuencial}
                match = re.match(rf"^{id_sucursal}-(\d+)$", c.cod_control)
                if match:
                    try:
                        seq = int(match.group(1))
                        if seq > max_seq:
                            max_seq = seq
                    except ValueError:
                        pass

        siguiente = max_seq + 1
        codigo = f"{id_sucursal}-{siguiente:03d}"

        # Verificar unicidad just in case
        for _ in range(100):
            existe = await db.execute(select(Celular).where(Celular.cod_control == codigo))
            if not existe.scalar_one_or_none():
                break
            siguiente += 1
            codigo = f"{id_sucursal}-{siguiente:03d}"

        return {"codigo": codigo, "siguiente": siguiente}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/celulares", response_model=List[CelularResponse], tags=["Celulares"])
async def get_celulares(
    id_sucursal: Optional[int] = None,
    estado: Optional[str] = None,
    cod_personal: Optional[str] = None,
    db: AsyncSession = Depends(get_db)
):
    """Lista todos los celulares con datos de dimensiones resueltos."""
    try:
        query = select(VwCelularesDetalle)
        if id_sucursal:
            query = query.where(VwCelularesDetalle.id_sucursal == id_sucursal)
        if estado:
            query = query.where(VwCelularesDetalle.estado == estado)
        if cod_personal:
            query = query.where(VwCelularesDetalle.cod_personal == cod_personal)
        result = await db.execute(query)
        return result.scalars().all()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/celulares", response_model=CelularResponse, status_code=status.HTTP_201_CREATED, tags=["Celulares"])
async def create_celular(celular_in: CelularCreate, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Registra un nuevo celular como activo sujeto a control."""
    # Verificar que el cod_control no exista
    result = await db.execute(select(Celular).where(Celular.cod_control == celular_in.cod_control))
    if result.scalar_one_or_none():
        raise HTTPException(status_code=400, detail=f"El código de control '{celular_in.cod_control}' ya existe.")
    data = celular_in.model_dump()
    # Si no viene fecha_ingreso, usar fecha actual
    if not data.get('fecha_ingreso'):
        from datetime import date as date_type
        data['fecha_ingreso'] = date_type.today()
    db_celular = Celular(**data)
    db.add(db_celular)
    try:
        await db.commit()
        await db.refresh(db_celular)
        # Retornar desde la vista con joins resueltos
        res = await db.execute(select(VwCelularesDetalle).where(VwCelularesDetalle.id_celular == db_celular.id_celular))
        return res.scalar_one()
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al registrar celular: {str(e)}")


@router.get("/celulares/{id_celular}", response_model=CelularResponse, tags=["Celulares"])
async def get_celular(id_celular: int, db: AsyncSession = Depends(get_db)):
    """Obtiene un celular por ID con datos de dimensiones."""
    result = await db.execute(select(VwCelularesDetalle).where(VwCelularesDetalle.id_celular == id_celular))
    row = result.scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="Celular no encontrado.")
    return row


@router.put("/celulares/{id_celular}", response_model=CelularResponse, tags=["Celulares"])
async def update_celular(id_celular: int, celular_in: CelularCreate, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Actualiza los datos de un celular existente."""
    db_celular = await db.get(Celular, id_celular)
    if not db_celular:
        raise HTTPException(status_code=404, detail="Celular no encontrado.")
    # Verificar unicidad de cod_control si cambió
    if celular_in.cod_control != db_celular.cod_control:
        res = await db.execute(select(Celular).where(Celular.cod_control == celular_in.cod_control))
        if res.scalar_one_or_none():
            raise HTTPException(status_code=400, detail=f"El código de control '{celular_in.cod_control}' ya está en uso.")
    for field, value in celular_in.model_dump().items():
        setattr(db_celular, field, value)
    try:
        await db.commit()
        await db.refresh(db_celular)
        res = await db.execute(select(VwCelularesDetalle).where(VwCelularesDetalle.id_celular == db_celular.id_celular))
        return res.scalar_one()
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al actualizar celular: {str(e)}")


@router.delete("/celulares/{id_celular}", status_code=status.HTTP_204_NO_CONTENT, tags=["Celulares"])
async def delete_celular(id_celular: int, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Elimina un celular del registro."""
    db_celular = await db.get(Celular, id_celular)
    if not db_celular:
        raise HTTPException(status_code=404, detail="Celular no encontrado.")
    try:
        await db.delete(db_celular)
        await db.commit()
        return None
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al eliminar celular: {str(e)}")


# ═══════════════════════════════════════════════════════════
# ENDPOINTS MÓDULO VEHÍCULO DETALLE
# ═══════════════════════════════════════════════════════════

@router.get("/vehiculos/generar-codigo/{id_sucursal}", tags=["Vehículos"])
async def generar_codigo_vehiculo(id_sucursal: int, db: AsyncSession = Depends(get_db)):
    """
    Genera el siguiente código de control disponible para un vehículo sujeto a control
    en la sucursal indicada. Formato: 339{id_sucursal}{siguiente:03d}
    """
    try:
        # Validar sucursal
        suc_result = await db.execute(
            select(VwListaSucursal).where(VwListaSucursal.value == id_sucursal)
        )
        suc = suc_result.scalar_one_or_none()
        if not suc:
            raise HTTPException(status_code=404, detail="Sucursal no encontrada.")

        # Obtener todos los activos que empiecen con '339'
        result = await db.execute(
            select(Activo).where(Activo.cod_patrimonial.like("339%"))
        )
        activos = result.scalars().all()

        # Parsear secuencial máximo para esta sucursal
        max_seq = 0
        import re
        for a in activos:
            if a.cod_patrimonial:
                # Primero intentar el nuevo formato de 9 dígitos: 339 + sucursal (2d) + secuencia (4d)
                match = re.match(rf"^339{id_sucursal:02d}(\d{{4}})$", a.cod_patrimonial)
                if match:
                    try:
                        seq = int(match.group(1))
                        if seq > max_seq:
                            max_seq = seq
                    except ValueError:
                        pass
                else:
                    # Si no coincide, intentar el formato antiguo de 8 dígitos: 339 + sucursal + secuencia (3d)
                    match_old = re.match(rf"^339{id_sucursal}(\d{{3}})$", a.cod_patrimonial)
                    if match_old:
                        try:
                            seq = int(match_old.group(1))
                            if seq > max_seq:
                                max_seq = seq
                        except ValueError:
                            pass

        siguiente = max_seq + 1
        codigo = f"339{id_sucursal:02d}{siguiente:04d}"

        # Verificar que sea único
        for _ in range(100):
            existe = await db.execute(select(Activo).where(Activo.cod_patrimonial == codigo))
            if not existe.scalar_one_or_none():
                break
            siguiente += 1
            codigo = f"339{id_sucursal:02d}{siguiente:04d}"

        return {"codigo": codigo, "siguiente": siguiente}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/vehiculos/{cod_patrimonial}/detalle", response_model=VehiculoDetalleResponse, tags=["Vehículos"])
async def get_vehiculo_detalle(cod_patrimonial: str, db: AsyncSession = Depends(get_db)):
    """Obtiene el detalle particular de un vehículo por su código patrimonial."""
    db_veh = await db.get(VehiculoDetalle, cod_patrimonial)
    if not db_veh:
        raise HTTPException(status_code=404, detail="Detalle de vehículo no encontrado.")
    return db_veh


@router.post("/vehiculos/{cod_patrimonial}/detalle", response_model=VehiculoDetalleResponse, tags=["Vehículos"])
async def upsert_vehiculo_detalle(
    cod_patrimonial: str,
    veh_in: VehiculoDetalleCreate,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user)
):
    """Crea o actualiza el detalle particular de un vehículo. Hace upsert por cod_patrimonial."""
    # Verificar que el activo existe en fct_registro_activos
    db_activo = await db.get(Activo, cod_patrimonial)
    if not db_activo:
        raise HTTPException(status_code=404, detail=f"No existe el activo '{cod_patrimonial}' en el registro de activos.")

    db_veh = await db.get(VehiculoDetalle, cod_patrimonial)
    if db_veh:
        for field, value in veh_in.model_dump().items():
            setattr(db_veh, field, value)
    else:
        db_veh = VehiculoDetalle(cod_patrimonial=cod_patrimonial, **veh_in.model_dump())
        db.add(db_veh)
    try:
        await db.commit()
        await db.refresh(db_veh)
        return db_veh
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al guardar detalle de vehículo: {clean_db_error_message(e)}")


@router.post("/vehiculos/{cod_patrimonial}/upload-tive", response_model=VehiculoDetalleResponse, tags=["Vehículos"])
async def upload_vehiculo_tive(
    cod_patrimonial: str,
    pdf_file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user)
):
    """
    Sube y reemplaza el archivo PDF del TIVE (Tarjeta de Identificación Vehicular) para el vehículo.
    Guarda el archivo como {cod_patrimonial}_tive.pdf en uploads/tive_pdfs, public_dashboard/tive_pdfs y tive_pdfs.
    """
    db_veh = await db.get(VehiculoDetalle, cod_patrimonial)
    if not db_veh:
        db_activo = await db.get(Activo, cod_patrimonial)
        if not db_activo:
            raise HTTPException(status_code=404, detail=f"Vehículo con código '{cod_patrimonial}' no encontrado.")
        db_veh = VehiculoDetalle(cod_patrimonial=cod_patrimonial, placa=cod_patrimonial)
        db.add(db_veh)
        await db.commit()
        await db.refresh(db_veh)

    await validate_upload_file(pdf_file, ALLOWED_PDF_EXTENSIONS)

    current_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
    
    uploads_tive_dir = os.path.join(current_dir, "uploads", "tive_pdfs")
    os.makedirs(uploads_tive_dir, exist_ok=True)
    
    safe_cod = sanitize_filename_part(cod_patrimonial)
    clean_filename = f"{safe_cod}_tive.pdf"
    file_path = os.path.join(uploads_tive_dir, clean_filename)
    
    pdf_file.file.seek(0)
    with open(file_path, "wb") as buffer:
        shutil.copyfileobj(pdf_file.file, buffer)

    public_tive_dir = os.path.join(current_dir, "public_dashboard", "tive_pdfs")
    os.makedirs(public_tive_dir, exist_ok=True)
    shutil.copyfile(file_path, os.path.join(public_tive_dir, clean_filename))
    
    root_tive_dir = os.path.join(current_dir, "tive_pdfs")
    os.makedirs(root_tive_dir, exist_ok=True)
    shutil.copyfile(file_path, os.path.join(root_tive_dir, clean_filename))
    
    db_veh.pdf_tive_path = f"tive_pdfs/{clean_filename}"
    
    try:
        await db.commit()
        await db.refresh(db_veh)
        
        try:
            asyncio.create_task(trigger_bg_sincronizar())
        except Exception:
            pass

        return db_veh
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al guardar el PDF del TIVE: {str(e)}")


@router.get("/vehiculos", response_model=List[VehiculoDetalleResponse], tags=["Vehículos"])
async def get_vehiculos(db: AsyncSession = Depends(get_db)):
    """Lista todos los vehículos con su detalle particular."""
    try:
        result = await db.execute(select(VehiculoDetalle))
        return result.scalars().all()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ═══════════════════════════════════════════════════════════
# ENDPOINTS MÓDULO SOAT
# ═══════════════════════════════════════════════════════════

@router.get("/soat", response_model=List[SoatVigenciaDTO], tags=["SOAT"])
async def get_soat_todos(db: AsyncSession = Depends(get_db)):
    """
    Lista todos los registros SOAT con días de vigencia y estado calculados,
    ordenados por días de vigencia ascendente (los más urgentes primero).
    """
    try:
        from sqlalchemy import asc, nulls_first
        query = select(VwSoatVigencia).order_by(asc(VwSoatVigencia.dias_vigencia))
        result = await db.execute(query)
        return result.scalars().all()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/soat/vehiculo/{cod_patrimonial}", response_model=List[SoatVigenciaDTO], tags=["SOAT"])
async def get_soat_por_vehiculo(cod_patrimonial: str, db: AsyncSession = Depends(get_db)):
    """Lista el historial SOAT de un vehículo específico."""
    try:
        result = await db.execute(
            select(VwSoatVigencia)
            .where(VwSoatVigencia.cod_patrimonial == cod_patrimonial)
            .order_by(VwSoatVigencia.fecha_vencimiento.desc())
        )
        return result.scalars().all()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/soat", response_model=SoatVigenciaDTO, status_code=status.HTTP_201_CREATED, tags=["SOAT"])
async def create_soat(soat_in: SoatCreate, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """
    Registra o actualiza (reemplaza) el registro único de SOAT para un vehículo.
    Sin generar historial acumulativo: se mantiene 1 solo registro por vehículo.
    """
    if soat_in.fecha_vencimiento <= soat_in.fecha_inicio:
        raise HTTPException(status_code=400, detail="La fecha de vencimiento debe ser posterior a la fecha de inicio.")
    
    # Buscar si ya existe un registro SOAT previo para este vehículo
    res_existing = await db.execute(
        select(Soat)
        .where(Soat.cod_patrimonial == soat_in.cod_patrimonial)
        .order_by(Soat.id_soat.desc())
    )
    db_soat = res_existing.scalars().first()

    if db_soat:
        # Reemplazar datos en el registro único del vehículo
        for field, value in soat_in.model_dump().items():
            setattr(db_soat, field, value)
    else:
        # Crear el único registro SOAT para este vehículo
        db_soat = Soat(**soat_in.model_dump())
        db.add(db_soat)

    try:
        await db.commit()
        await db.refresh(db_soat)
        res = await db.execute(select(VwSoatVigencia).where(VwSoatVigencia.id_soat == db_soat.id_soat))
        soat_dto = res.scalars().first()
        if not soat_dto:
            return SoatVigenciaDTO.model_validate(db_soat)
        return soat_dto
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al registrar SOAT: {clean_db_error_message(e)}")


@router.put("/soat/{identifier}", response_model=SoatVigenciaDTO, tags=["SOAT"])
async def update_soat(identifier: str, soat_in: SoatCreate, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Actualiza/Reemplaza los datos del SOAT del vehículo. 'identifier' puede ser id_soat o cod_patrimonial."""
    if soat_in.fecha_vencimiento <= soat_in.fecha_inicio:
        raise HTTPException(status_code=400, detail="La fecha de vencimiento debe ser posterior a la fecha de inicio.")
    
    db_soat = None
    if identifier.isdigit():
        db_soat = await db.get(Soat, int(identifier))
    if not db_soat:
        res = await db.execute(
            select(Soat)
            .where((Soat.cod_patrimonial == soat_in.cod_patrimonial) | (Soat.cod_patrimonial == identifier))
            .order_by(Soat.id_soat.desc())
        )
        db_soat = res.scalars().first()

    if db_soat:
        for field, value in soat_in.model_dump().items():
            setattr(db_soat, field, value)
    else:
        db_soat = Soat(**soat_in.model_dump())
        db.add(db_soat)

    try:
        await db.commit()
        await db.refresh(db_soat)
        res = await db.execute(select(VwSoatVigencia).where(VwSoatVigencia.id_soat == db_soat.id_soat))
        soat_dto = res.scalars().first()
        if not soat_dto:
            return SoatVigenciaDTO.model_validate(db_soat)
        return soat_dto
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al actualizar SOAT: {clean_db_error_message(e)}")


@router.delete("/soat/{id_soat}", status_code=status.HTTP_204_NO_CONTENT, tags=["SOAT"])
async def delete_soat(id_soat: int, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Elimina un registro SOAT."""
    db_soat = await db.get(Soat, id_soat)
    if not db_soat:
        raise HTTPException(status_code=404, detail="Registro SOAT no encontrado.")
    try:
        await db.delete(db_soat)
        await db.commit()
        return None
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al eliminar SOAT: {str(e)}")


@router.post("/soat/{identifier}/upload-pdf", response_model=SoatVigenciaDTO, tags=["SOAT"])
async def upload_soat_pdf(
    identifier: str,
    pdf_file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user)
):
    """
    Sube y reemplaza el archivo PDF único del SOAT para el vehículo.
    Guarda el archivo reemplazable como {cod_patrimonial}_soat.pdf en uploads/soat_pdfs y public_dashboard/soat_pdfs.
    """
    db_soat = None
    
    if identifier.isdigit():
        id_val = int(identifier)
        db_soat = await db.get(Soat, id_val)
        
    if not db_soat:
        res = await db.execute(
            select(Soat)
            .where(Soat.cod_patrimonial == identifier)
            .order_by(Soat.id_soat.desc())
        )
        db_soat = res.scalars().first()
        
    if not db_soat:
        from datetime import date
        res_veh = await db.execute(
            select(Activo).where(Activo.cod_patrimonial == identifier)
        )
        activo_item = res_veh.scalars().first()
        if activo_item:
            cod_pat = activo_item.cod_patrimonial
        else:
            res_det = await db.execute(
                select(VehiculoDetalle).where(VehiculoDetalle.placa == identifier)
            )
            veh_det = res_det.scalars().first()
            cod_pat = veh_det.cod_patrimonial if veh_det else identifier

        today_date = date.today()
        one_year_later = today_date.replace(year=today_date.year + 1)
        
        db_soat = Soat(
            cod_patrimonial=cod_pat,
            numero_poliza=None,
            compania_aseguradora=None,
            fecha_inicio=today_date,
            fecha_vencimiento=one_year_later,
            observaciones="Registrado automáticamente al adjuntar PDF del SOAT"
        )
        db.add(db_soat)
        await db.commit()
        await db.refresh(db_soat)

    await validate_upload_file(pdf_file, ALLOWED_PDF_EXTENSIONS)

    current_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
    
    uploads_soat_dir = os.path.join(current_dir, "uploads", "soat_pdfs")
    os.makedirs(uploads_soat_dir, exist_ok=True)
    
    # Nombre único y reemplazable por vehículo (sin sufijo id_soat variable)
    safe_cod = sanitize_filename_part(db_soat.cod_patrimonial)
    clean_filename = f"{safe_cod}_soat.pdf"
    file_path = os.path.join(uploads_soat_dir, clean_filename)
    
    pdf_file.file.seek(0)
    with open(file_path, "wb") as buffer:
        shutil.copyfileobj(pdf_file.file, buffer)

    public_soat_dir = os.path.join(current_dir, "public_dashboard", "soat_pdfs")
    os.makedirs(public_soat_dir, exist_ok=True)
    shutil.copyfile(file_path, os.path.join(public_soat_dir, clean_filename))
    
    root_soat_dir = os.path.join(current_dir, "soat_pdfs")
    os.makedirs(root_soat_dir, exist_ok=True)
    shutil.copyfile(file_path, os.path.join(root_soat_dir, clean_filename))
    
    db_soat.pdf_soat_path = f"soat_pdfs/{clean_filename}"
    
    try:
        await db.commit()
        await db.refresh(db_soat)
        
        try:
            asyncio.create_task(trigger_bg_sincronizar())
        except Exception:
            pass

        res = await db.execute(select(VwSoatVigencia).where(VwSoatVigencia.id_soat == db_soat.id_soat))
        soat_dto = res.scalars().first()
        if not soat_dto:
            return SoatVigenciaDTO.model_validate(db_soat)
        return soat_dto
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al guardar el PDF del SOAT: {str(e)}")


# ═══════════════════════════════════════════════════════════
# ENDPOINTS MÓDULO INVENTARIO FÍSICO (Faltantes y Sobrantes)
# ═══════════════════════════════════════════════════════════

@router.get("/inventario-fisico/generar-codigo/{cod_categoria}", tags=["Inventario Físico"])
async def generar_codigo_sobrante(cod_categoria: int, db: AsyncSession = Depends(get_db)):
    """Genera el siguiente código disponible para un Sobrante en base a su subcategoría (c_cont_3)."""
    try:
        cat_result = await db.execute(
            select(VwListaSubcategoria).where(VwListaSubcategoria.value == cod_categoria)
        )
        cat = cat_result.scalar_one_or_none()
        if not cat:
            raise HTTPException(status_code=404, detail="Categoría no encontrada.")

        c_cont_3 = cat.c_cont_3 or "330"
        prefix = f"SOB-{c_cont_3}-"
        result = await db.execute(
            select(InventarioFisico).where(InventarioFisico.cod_patrimonial.like(f"{prefix}%"))
        )
        items = result.scalars().all()
        
        max_seq = 0
        import re
        for i in items:
            if i.cod_patrimonial:
                match = re.match(rf"^SOB-{c_cont_3}-(\d{{3}})$", i.cod_patrimonial)
                if match:
                    try:
                        seq = int(match.group(1))
                        if seq > max_seq:
                            max_seq = seq
                    except ValueError:
                        pass
        
        siguiente = max_seq + 1
        codigo = f"{prefix}{siguiente:03d}"
        
        for _ in range(100):
            existe = await db.execute(select(InventarioFisico).where(InventarioFisico.cod_patrimonial == codigo))
            if not existe.scalar_one_or_none():
                break
            siguiente += 1
            codigo = f"{prefix}{siguiente:03d}"
            
        return {"codigo": codigo, "siguiente": siguiente}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/inventario-fisico", response_model=List[InventarioFisicoResponse], tags=["Inventario Físico"])
async def get_inventario_fisico(tipo: Optional[str] = None, db: AsyncSession = Depends(get_db)):
    """Lista todos los registros del inventario físico (faltantes/sobrantes) con joins."""
    try:
        query = select(VwInventarioFisicoDetalle)
        if tipo:
            query = query.where(VwInventarioFisicoDetalle.tipo == tipo)
        result = await db.execute(query)
        return result.scalars().all()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/inventario-fisico", response_model=InventarioFisicoResponse, status_code=status.HTTP_201_CREATED, tags=["Inventario Físico"])
async def create_inventario_fisico(item_in: InventarioFisicoCreate, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Registra un nuevo faltante o sobrante en el inventario físico."""
    if item_in.tipo == 'FALTANTE':
        db_activo = await db.get(Activo, item_in.cod_patrimonial)
        if not db_activo:
            raise HTTPException(
                status_code=404, 
                detail=f"No se encontró un activo con el código patrimonial '{item_in.cod_patrimonial}' en el registro principal para ser marcado como Faltante."
            )
            
    existe = await db.get(InventarioFisico, item_in.cod_patrimonial)
    if existe:
        raise HTTPException(
            status_code=400, 
            detail=f"El código patrimonial '{item_in.cod_patrimonial}' ya está registrado en el Inventario Físico."
        )
        
    db_item = InventarioFisico(**item_in.model_dump())
    db.add(db_item)
    try:
        await db.commit()
        await db.refresh(db_item)
        res = await db.execute(select(VwInventarioFisicoDetalle).where(VwInventarioFisicoDetalle.cod_patrimonial == db_item.cod_patrimonial))
        return res.scalar_one()
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al registrar en inventario físico: {str(e)}")


@router.put("/inventario-fisico/{cod_patrimonial}", response_model=InventarioFisicoResponse, tags=["Inventario Físico"])
async def update_inventario_fisico(cod_patrimonial: str, item_in: InventarioFisicoCreate, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Actualiza los datos básicos de un registro del inventario físico."""
    db_item = await db.get(InventarioFisico, cod_patrimonial)
    if not db_item:
        raise HTTPException(status_code=404, detail="Registro no encontrado.")
        
    for field, value in item_in.model_dump().items():
        if field not in ('cod_patrimonial', 'tipo'):
            setattr(db_item, field, value)
            
    try:
        await db.commit()
        await db.refresh(db_item)
        res = await db.execute(select(VwInventarioFisicoDetalle).where(VwInventarioFisicoDetalle.cod_patrimonial == cod_patrimonial))
        return res.scalar_one()
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al actualizar registro de inventario físico: {str(e)}")


@router.delete("/inventario-fisico/{cod_patrimonial}", status_code=status.HTTP_204_NO_CONTENT, tags=["Inventario Físico"])
async def delete_inventario_fisico(cod_patrimonial: str, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Elimina un registro del inventario físico."""
    db_item = await db.get(InventarioFisico, cod_patrimonial)
    if not db_item:
        raise HTTPException(status_code=404, detail="Registro no encontrado.")
    try:
        await db.delete(db_item)
        await db.commit()
        return None
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al eliminar registro de inventario físico: {str(e)}")


# ═══════════════════════════════════════════════════════════
# ENDPOINTS MÓDULO BIENES DE TERCEROS Y CONTROL
# ═══════════════════════════════════════════════════════════

@router.get("/bienes-terceros/generar-codigo/{tipo}", tags=["Bienes de Terceros"])
async def generar_codigo_tercero_control(tipo: str, db: AsyncSession = Depends(get_db)):
    """Genera el siguiente código disponible para un bien de tercero (TER-xxxxx) o control (CON-xxxxx)."""
    if tipo not in ('TERCERO', 'CONTROL'):
        raise HTTPException(status_code=400, detail="Tipo inválido. Debe ser TERCERO o CONTROL.")
    try:
        prefix = "TER-" if tipo == "TERCERO" else "CON-"
        result = await db.execute(
            select(BienTercero).where(BienTercero.cod_patrimonial.like(f"{prefix}%"))
        )
        items = result.scalars().all()
        
        max_seq = 0
        import re
        for i in items:
            if i.cod_patrimonial:
                match = re.match(rf"^{prefix}(\d{{5}})$", i.cod_patrimonial)
                if match:
                    try:
                        seq = int(match.group(1))
                        if seq > max_seq:
                            max_seq = seq
                    except ValueError:
                        pass
                        
        siguiente = max_seq + 1
        codigo = f"{prefix}{siguiente:05d}"
        
        for _ in range(100):
            existe = await db.execute(select(BienTercero).where(BienTercero.cod_patrimonial == codigo))
            if not existe.scalar_one_or_none():
                break
            siguiente += 1
            codigo = f"{prefix}{siguiente:05d}"
            
        return {"codigo": codigo, "siguiente": siguiente}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/bienes-terceros", response_model=List[BienTerceroResponse], tags=["Bienes de Terceros"])
async def get_bienes_terceros(tipo: Optional[str] = None, db: AsyncSession = Depends(get_db)):
    """Lista todos los bienes de terceros o activos no fijos controlados."""
    try:
        query = select(VwBienesTercerosDetalle)
        if tipo:
            query = query.where(VwBienesTercerosDetalle.tipo == tipo)
        result = await db.execute(query)
        items = result.scalars().all()
        res_list = []
        for item in items:
            resp = item.responsable or item.propietario_manual or 'Sin Asignar'
            item_dict = {
                'cod_patrimonial': item.cod_patrimonial,
                'tipo': item.tipo,
                'denominacion': item.denominacion,
                'marca': item.marca,
                'modelo': item.modelo,
                'numero_serie': item.numero_serie,
                'color': item.color,
                'caracteristicas_accesorios': item.caracteristicas_accesorios,
                'cod_personal': item.cod_personal,
                'propietario_manual': item.propietario_manual,
                'fecha_ingreso': item.fecha_ingreso,
                'fecha_salida': item.fecha_salida,
                'observaciones': item.observaciones,
                'id_sucursal': item.id_sucursal,
                'localidad': item.localidad,
                'responsable': resp,
                'sucursal': item.sucursal,
                'created_at': item.created_at,
                'updated_at': item.updated_at
            }
            res_list.append(item_dict)
        return res_list
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


def _format_bien_tercero_response(item, db_bien=None):
    if item:
        resp = item.responsable or item.propietario_manual or 'Sin Asignar'
        return {
            'cod_patrimonial': item.cod_patrimonial,
            'tipo': item.tipo,
            'denominacion': item.denominacion,
            'marca': item.marca,
            'modelo': item.modelo,
            'numero_serie': item.numero_serie,
            'color': item.color,
            'caracteristicas_accesorios': item.caracteristicas_accesorios,
            'cod_personal': item.cod_personal,
            'propietario_manual': item.propietario_manual,
            'fecha_ingreso': item.fecha_ingreso,
            'fecha_salida': item.fecha_salida,
            'observaciones': item.observaciones,
            'id_sucursal': item.id_sucursal,
            'localidad': item.localidad,
            'responsable': resp,
            'sucursal': getattr(item, 'sucursal', None),
            'created_at': item.created_at,
            'updated_at': item.updated_at
        }
    if db_bien:
        return {
            'cod_patrimonial': db_bien.cod_patrimonial,
            'tipo': db_bien.tipo,
            'denominacion': db_bien.denominacion,
            'marca': db_bien.marca,
            'modelo': db_bien.modelo,
            'numero_serie': db_bien.numero_serie,
            'color': db_bien.color,
            'caracteristicas_accesorios': db_bien.caracteristicas_accesorios,
            'cod_personal': db_bien.cod_personal,
            'propietario_manual': db_bien.propietario_manual,
            'fecha_ingreso': db_bien.fecha_ingreso,
            'fecha_salida': db_bien.fecha_salida,
            'observaciones': db_bien.observaciones,
            'id_sucursal': db_bien.id_sucursal,
            'localidad': db_bien.localidad,
            'responsable': db_bien.propietario_manual or 'Sin Asignar',
            'sucursal': None,
            'created_at': db_bien.created_at,
            'updated_at': db_bien.updated_at
        }
    return {}


@router.post("/bienes-terceros", response_model=BienTerceroResponse, status_code=status.HTTP_201_CREATED, tags=["Bienes de Terceros"])
async def create_bien_tercero(bien_in: BienTerceroCreate, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Registra un nuevo bien de terceros o activo no fijo controlado."""
    existe = await db.get(BienTercero, bien_in.cod_patrimonial)
    if existe:
        raise HTTPException(status_code=400, detail=f"El código '{bien_in.cod_patrimonial}' ya está registrado.")
        
    db_bien = BienTercero(**bien_in.model_dump())
    db.add(db_bien)
    try:
        await db.commit()
        await db.refresh(db_bien)
        res = await db.execute(select(VwBienesTercerosDetalle).where(VwBienesTercerosDetalle.cod_patrimonial == db_bien.cod_patrimonial))
        item = res.scalar_one_or_none()
        return _format_bien_tercero_response(item, db_bien)
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al registrar bien: {str(e)}")


@router.put("/bienes-terceros/{cod_patrimonial}", response_model=BienTerceroResponse, tags=["Bienes de Terceros"])
async def update_bien_tercero(cod_patrimonial: str, bien_in: BienTerceroCreate, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Actualiza los datos de un bien de terceros o activo no fijo controlado."""
    db_bien = await db.get(BienTercero, cod_patrimonial)
    if not db_bien:
        raise HTTPException(status_code=404, detail="Registro no encontrado.")
        
    for field, value in bien_in.model_dump().items():
        if field not in ('cod_patrimonial', 'tipo'):
            setattr(db_bien, field, value)
            
    try:
        await db.commit()
        await db.refresh(db_bien)
        res = await db.execute(select(VwBienesTercerosDetalle).where(VwBienesTercerosDetalle.cod_patrimonial == cod_patrimonial))
        item = res.scalar_one_or_none()
        return _format_bien_tercero_response(item, db_bien)
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al actualizar bien: {str(e)}")


@router.patch("/bienes-terceros/{cod_patrimonial}/fecha-salida", response_model=BienTerceroResponse, tags=["Bienes de Terceros"])
async def update_fecha_salida_tercero(cod_patrimonial: str, payload: dict, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Actualiza la fecha de salida de un bien de terceros."""
    db_bien = await db.get(BienTercero, cod_patrimonial)
    if not db_bien:
        raise HTTPException(status_code=404, detail="Registro no encontrado.")
    
    val = payload.get("fecha_salida")
    db_bien.fecha_salida = val if val else None
    try:
        await db.commit()
        await db.refresh(db_bien)
        res = await db.execute(select(VwBienesTercerosDetalle).where(VwBienesTercerosDetalle.cod_patrimonial == cod_patrimonial))
        item = res.scalar_one_or_none()
        return _format_bien_tercero_response(item, db_bien)
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al actualizar fecha de salida: {str(e)}")


@router.delete("/bienes-terceros/{cod_patrimonial}", status_code=status.HTTP_204_NO_CONTENT, tags=["Bienes de Terceros"])
async def delete_bien_tercero(cod_patrimonial: str, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """Elimina un registro de bien de terceros o activo no fijo controlado."""
    db_bien = await db.get(BienTercero, cod_patrimonial)
    if not db_bien:
        raise HTTPException(status_code=404, detail="Registro no encontrado.")
    try:
        await db.delete(db_bien)
        await db.commit()
        return None
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error al eliminar bien: {str(e)}")


_SALIDA_FK_CHECKED = False


async def _create_salida_core(salida_in: SalidaBienesCreate, db: AsyncSession):
    """
    Lógica compartida para registrar una orden de salida de bienes (uso privado y público).
    Autogenera el correlativo n_orden (XXX-YYYY) y sincroniza en segundo plano.
    """
    global _SALIDA_FK_CHECKED
    try:
        if not _SALIDA_FK_CHECKED:
            try:
                await db.execute(text("ALTER TABLE af.fct_salida_bienes_detalle DROP CONSTRAINT IF EXISTS fct_salida_bienes_detalle_cod_patrimonial_fkey;"))
                await db.commit()
            except Exception:
                await db.rollback()
            _SALIDA_FK_CHECKED = True

        anio = salida_in.fecha_orden.year

        query = select(SalidaBienes.n_orden).where(
            text("EXTRACT(YEAR FROM fecha_orden) = :anio")
        ).params(anio=anio)
        result = await db.execute(query)
        ordenes = result.scalars().all()

        max_num = 0
        for orden in ordenes:
            parts = str(orden or "").split("-")
            if len(parts) == 2 and parts[0].isdigit():
                num = int(parts[0])
                if num > max_num:
                    max_num = num
            elif len(parts) == 3 and parts[2].isdigit():
                num = int(parts[2])
                if num > max_num:
                    max_num = num

        next_num = max_num + 1
        n_orden_generado = f"{next_num:03d}-{anio}"

        db_salida = SalidaBienes(
            n_orden=n_orden_generado,
            fecha_orden=salida_in.fecha_orden,
            tipo_salida=salida_in.tipo_salida,
            motivo=salida_in.motivo,
            responsable=salida_in.responsable,
            cargo=salida_in.cargo,
            ubicacion=salida_in.ubicacion,
            resp_tecnico=salida_in.resp_tecnico,
            observaciones=salida_in.observaciones
        )

        db.add(db_salida)
        await db.flush()

        for bien in salida_in.bienes:
            db_detalle = SalidaBienesDetalle(
                id_salida=db_salida.id,
                cod_patrimonial=bien.cod_patrimonial,
                denominacion=bien.denominacion,
                color=bien.color,
                marca=bien.marca,
                modelo=bien.modelo,
                numero_serie=bien.numero_serie,
                estado_activo=bien.estado_activo,
                accesorios=bien.accesorios
            )
            db.add(db_detalle)

        await db.commit()
        await db.refresh(db_salida)

        try:
            asyncio.create_task(trigger_bg_sincronizar())
        except Exception:
            pass

        return db_salida

    except Exception as e:
        await db.rollback()
        err_msg = str(e)
        if "INSERT INTO" in err_msg or "STATEMENT:" in err_msg or "sqlalche" in err_msg:
            err_msg = err_msg.split("\n")[0]
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Error al registrar la orden de salida: {err_msg}"
        )


@router.post("/activos/salidas", response_model=SalidaBienesResponse, status_code=status.HTTP_201_CREATED, tags=["Salida de Bienes"])
async def create_salida_bienes(salida_in: SalidaBienesCreate, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """
    Registra una nueva orden de salida de bienes desde el panel administrativo.
    """
    return await _create_salida_core(salida_in, db)


@router.post("/public/salidas", response_model=SalidaBienesResponse, status_code=status.HTTP_201_CREATED, tags=["Public Dashboard"])
async def create_public_salida_bienes(salida_in: SalidaBienesCreate, db: AsyncSession = Depends(get_db)):
    """
    Permite al Usuario registrar su Orden de Salida de Bienes desde el Dashboard Público sin sesión administrativa.
    """
    return await _create_salida_core(salida_in, db)


async def _importar_salidas_json_core(payload: Union[List[dict], dict], db: AsyncSession, auto_sync: bool = True):
    items = payload if isinstance(payload, list) else payload.get("salidas", payload.get("data", []))
    if not isinstance(items, list):
        raise HTTPException(status_code=400, detail="Formato JSON inválido. Se esperaba una lista de órdenes.")

    db_res = await db.execute(select(SalidaBienes.n_orden))
    existing_ordens = set(db_res.scalars().all())

    from datetime import date
    imported_count = 0
    for ext_s in items:
        n_ord = ext_s.get("n_orden")
        if n_ord and n_ord not in existing_ordens:
            fecha_str = ext_s.get("fecha_orden")
            try:
                f_date = date.fromisoformat(fecha_str) if fecha_str else date.today()
            except Exception:
                f_date = date.today()
            new_sb = SalidaBienes(
                n_orden=n_ord,
                fecha_orden=f_date,
                tipo_salida=ext_s.get("tipo_salida") or "Mantenimiento",
                motivo=ext_s.get("motivo") or "",
                responsable=ext_s.get("responsable") or "",
                cargo=ext_s.get("cargo") or "",
                ubicacion=ext_s.get("ubicacion") or "",
                resp_tecnico=ext_s.get("resp_tecnico") or "ÁREA TÉCNICA",
                observaciones=ext_s.get("observaciones") or "",
                estado_devolucion=ext_s.get("estado_devolucion") or "SALIDA",
                obs_devolucion=ext_s.get("obs_devolucion") or ""
            )
            db.add(new_sb)
            await db.flush()
            for b in (ext_s.get("bienes") or []):
                new_det = SalidaBienesDetalle(
                    id_salida=new_sb.id,
                    cod_patrimonial=b.get("cod_patrimonial") or "",
                    denominacion=b.get("denominacion") or "",
                    color=b.get("color") or "NEGRO",
                    marca=b.get("marca") or "S/M",
                    modelo=b.get("modelo") or "S/M",
                    numero_serie=b.get("numero_serie") or "S/S",
                    estado_activo=b.get("estado_activo") or "BUENO",
                    accesorios=b.get("accesorios") or "—"
                )
                db.add(new_det)
            existing_ordens.add(n_ord)
            imported_count += 1

    if imported_count > 0:
        await db.commit()
        if auto_sync:
            try:
                asyncio.create_task(trigger_bg_sincronizar())
            except Exception:
                pass

    return {
        "status": "success",
        "imported": imported_count,
        "message": f"Se importaron {imported_count} nuevas órdenes a la base de datos."
    }


@router.post("/activos/salidas/importar-json", tags=["Salida de Bienes"])
async def importar_salidas_json(payload: Union[List[dict], dict], db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """
    Recibe una lista de órdenes en formato JSON (exportadas desde la web o localStorage)
    e inserta en PostgreSQL cualquier orden que no exista aún.
    """
    try:
        return await _importar_salidas_json_core(payload, db, auto_sync=True)
    except HTTPException:
        raise
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=500, detail=f"Error al importar órdenes JSON: {str(e)}")


@router.post("/activos/salidas/sincronizar-web", tags=["Salida de Bienes"])
async def sincronizar_salidas_web(db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """
    Descarga el archivo salidas.json desde GitHub y fusiona cualquier orden
    nueva con la base de datos PostgreSQL local. Si no hay conexión a internet,
    retorna status 'offline' con mensaje descriptivo.
    """
    try:
        import urllib.request
        
        remote_url = "https://raw.githubusercontent.com/epspatrimonio/ACTIVOS-FIJOS/master/salidas.json"
        req = urllib.request.Request(remote_url, headers={"Cache-Control": "no-cache", "User-Agent": "Mozilla/5.0"})
        
        imported_count = 0
        github_connected = False
        try:
            with urllib.request.urlopen(req, timeout=8) as resp:
                if resp.status == 200:
                    data = json.loads(resp.read().decode("utf-8"))
                    if isinstance(data, list):
                        res_imp = await _importar_salidas_json_core(data, db, auto_sync=False)
                        imported_count = res_imp.get("imported", 0)
                        github_connected = True
        except Exception as e_fetch:
            print(f"No se pudo descargar de raw GitHub: {e_fetch}")
            try:
                pages_url = "https://epspatrimonio.github.io/ACTIVOS-FIJOS/salidas.json"
                req_pages = urllib.request.Request(pages_url, headers={"Cache-Control": "no-cache", "User-Agent": "Mozilla/5.0"})
                with urllib.request.urlopen(req_pages, timeout=8) as resp_pages:
                    if resp_pages.status == 200:
                        data_pages = json.loads(resp_pages.read().decode("utf-8"))
                        if isinstance(data_pages, list):
                            res_imp = await _importar_salidas_json_core(data_pages, db, auto_sync=False)
                            imported_count = res_imp.get("imported", 0)
                            github_connected = True
            except Exception as e_pages:
                print(f"Error alternativo de descarga GitHub Pages: {e_pages}")

        # Ejecutar sincronización bidireccional local
        await _sincronizar_publico_core(db)

        if not github_connected:
            return {
                "status": "offline",
                "imported": 0,
                "message": "No se puede conectar a la tabla de GitHub para extraer los datos. Verifique su conexión a internet."
            }

        return {
            "status": "success",
            "imported": imported_count,
            "message": f"Sincronización con GitHub completada con éxito. Se integraron {imported_count} nuevas órdenes."
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error al sincronizar con GitHub: {str(e)}")


@router.get("/activos/salidas", response_model=List[SalidaBienesResponse], tags=["Salida de Bienes"])
async def list_salidas_bienes(db: AsyncSession = Depends(get_db)):
    """
    Retorna la lista de todas las órdenes de salida de bienes registradas con su detalle.
    """
    try:
        # Se usa order_by en orden cronológico inverso
        query = select(SalidaBienes).order_by(SalidaBienes.fecha_orden.desc(), SalidaBienes.id.desc())
        result = await db.execute(query)
        salidas = result.scalars().all()

        def _salida_sort_key(s):
            n_ord = getattr(s, 'n_orden', '')
            parts = str(n_ord or '').strip().split('-')
            num = 0
            year = 0
            if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
                num = int(parts[0])
                year = int(parts[1])
            elif len(parts) == 3 and parts[1].isdigit() and parts[2].isdigit():
                year = int(parts[1])
                num = int(parts[2])
            fecha = str(getattr(s, 'fecha_orden', '') or '')
            item_id = getattr(s, 'id', 0) or 0
            return (year, num, fecha, item_id)

        return sorted(list(salidas), key=_salida_sort_key, reverse=True)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error al obtener el historial de salidas: {str(e)}"
        )


@router.put("/activos/salidas/{salida_id}", response_model=SalidaBienesResponse, tags=["Salida de Bienes"])
async def update_salida_bienes(salida_id: int, payload: dict, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """
    Actualiza los datos de cabecera de una orden de salida de bienes existente.
    """
    try:
        result = await db.execute(select(SalidaBienes).where(SalidaBienes.id == salida_id))
        db_salida = result.scalar_one_or_none()
        if not db_salida:
            raise HTTPException(status_code=404, detail=f"Orden de salida con id {salida_id} no encontrada.")

        campos_editables = ["fecha_orden", "tipo_salida", "motivo", "responsable", "cargo", "ubicacion", "resp_tecnico", "observaciones", "estado_devolucion", "obs_devolucion"]
        for campo in campos_editables:
            if campo in payload and payload[campo] is not None:
                if campo == "fecha_orden":
                    from datetime import date
                    val = payload[campo]
                    if isinstance(val, str):
                        val = date.fromisoformat(val)
                    setattr(db_salida, campo, val)
                else:
                    setattr(db_salida, campo, payload[campo])

        await db.commit()
        await db.refresh(db_salida)

        try:
            asyncio.create_task(trigger_bg_sincronizar())
        except Exception:
            pass

        return db_salida
    except HTTPException:
        raise
    except Exception as e:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error al actualizar la orden de salida: {str(e)}"
        )


@router.patch("/activos/salidas/{salida_id}/devolucion", response_model=SalidaBienesResponse, tags=["Salida de Bienes"])
async def update_devolucion_salida(salida_id: int, payload: dict, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """
    Actualiza únicamente el estado de retorno/devolución y su observación.
    """
    try:
        result = await db.execute(select(SalidaBienes).where(SalidaBienes.id == salida_id))
        db_salida = result.scalar_one_or_none()
        if not db_salida:
            raise HTTPException(status_code=404, detail="Orden de salida no encontrada.")
        
        if "estado_devolucion" in payload:
            db_salida.estado_devolucion = payload["estado_devolucion"]
        if "obs_devolucion" in payload:
            db_salida.obs_devolucion = payload["obs_devolucion"]

        await db.commit()
        await db.refresh(db_salida)

        try:
            asyncio.create_task(trigger_bg_sincronizar())
        except Exception:
            pass

        return db_salida
    except HTTPException:
        raise
    except Exception as e:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error al actualizar la devolución: {str(e)}"
        )


@router.delete("/activos/salidas/{salida_id}", status_code=status.HTTP_204_NO_CONTENT, tags=["Salida de Bienes"])
async def delete_salida_bienes(salida_id: int, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """
    Elimina una orden de salida de bienes por su ID y sincroniza el dashboard público.
    """
    try:
        async with _get_sync_lock():
            result = await db.execute(select(SalidaBienes).where(SalidaBienes.id == salida_id))
            db_salida = result.scalar_one_or_none()
            if not db_salida:
                raise HTTPException(status_code=404, detail="Orden de salida no encontrada.")

            n_orden = db_salida.n_orden
            await db.delete(db_salida)
            await db.commit()
            _purge_item_from_local_jsons("salidas.json", salida_id, "n_orden", n_orden)

        try:
            asyncio.create_task(trigger_bg_sincronizar())
        except Exception:
            pass

        return None
    except HTTPException:
        raise
    except Exception as e:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error al eliminar la orden de salida: {str(e)}"
        )


# ═══════════════════════════════════════════════════════════
# ENDPOINTS MÓDULO TRANSFERENCIA INTERNA DE BIENES
# ═══════════════════════════════════════════════════════════

async def _generar_correlativo_transferencia(db: AsyncSession, year: int) -> str:
    from datetime import date
    start_date = date(year, 1, 1)
    end_date = date(year, 12, 31)
    query_count = select(TransferenciaBienes.n_transferencia).where(
        TransferenciaBienes.fecha_transferencia >= start_date,
        TransferenciaBienes.fecha_transferencia <= end_date
    )
    res_count = await db.execute(query_count)
    existing_transfs = res_count.scalars().all()
    max_num = 0
    for code in existing_transfs:
        m = re.match(r"^TR-(\d+)-\d{4}$", str(code or "").strip())
        if m:
            seq = int(m.group(1))
            if seq > max_num:
                max_num = seq
    next_num = max(max_num, len(existing_transfs)) + 1
    return f"TR-{next_num:03d}-{year}"


async def _aplicar_transferencia_a_activos(
    db: AsyncSession,
    db_transf: TransferenciaBienes,
    usuario_email: str = "SISTEMA"
) -> int:
    """
    Aplica el cambio de responsable, cargo/puesto, sucursal y fecha de asignación
    en af.fct_registro_activos para todos los bienes con código patrimonial válido.
    """
    codes = [
        str(b.cod_patrimonial).strip()
        for b in (db_transf.bienes or [])
        if b.cod_patrimonial and str(b.cod_patrimonial).strip()
    ]
    if not codes and db_transf.cod_patrimonial:
        hdr_cod = str(db_transf.cod_patrimonial).strip()
        if hdr_cod and hdr_cod != "MANUAL" and not hdr_cod.startswith("VARIOS"):
            codes = [hdr_cod]
    codes = list(dict.fromkeys(codes))
    if not codes:
        return 0

    cod_personal_dest = None
    if db_transf.resp_destino and db_transf.resp_destino.strip():
        resp_upper = db_transf.resp_destino.strip().upper()
        res_p = await db.execute(
            select(VwListaPersonal).where(func.upper(func.trim(VwListaPersonal.label)) == resp_upper)
        )
        p_obj = res_p.scalars().first()
        if p_obj and p_obj.value:
            cod_personal_dest = p_obj.value

    suc_id_dest = None
    if db_transf.sucursal_destino and db_transf.sucursal_destino.strip():
        suc_upper = db_transf.sucursal_destino.strip().upper()
        res_suc = await db.execute(
            select(VwListaSucursal).where(func.upper(func.trim(VwListaSucursal.label)) == suc_upper)
        )
        suc_obj = res_suc.scalars().first()
        if suc_obj and suc_obj.value:
            suc_id_dest = suc_obj.value

    cargo_upper = (db_transf.cargo_destino or "").strip().upper()
    updated_count = 0

    for cod in codes:
        res_act = await db.execute(select(Activo).where(Activo.cod_patrimonial == cod))
        activo = res_act.scalar_one_or_none()
        if not activo:
            continue

        if cod_personal_dest:
            activo.cod_personal = cod_personal_dest
        if db_transf.cargo_destino and db_transf.cargo_destino.strip():
            activo.unidad = db_transf.cargo_destino.strip()[:180]

        suc_changed = False
        if suc_id_dest and activo.id_sucursal != suc_id_dest:
            activo.id_sucursal = suc_id_dest
            suc_changed = True

        effective_suc_id = suc_id_dest or activo.id_sucursal
        matched_puesto = None
        matched_dept = None
        if cargo_upper and effective_suc_id:
            res_pst = await db.execute(
                select(VwListaPuestoPorSucursal).where(
                    VwListaPuestoPorSucursal.id_sucursal == effective_suc_id,
                    func.upper(func.trim(VwListaPuestoPorSucursal.label)) == cargo_upper
                )
            )
            pst_obj = res_pst.scalars().first()
            if pst_obj:
                matched_puesto = pst_obj.value
                matched_dept = pst_obj.departamento

        if matched_puesto is not None:
            activo.puesto_id = matched_puesto
            if matched_dept:
                activo.unidad = matched_dept
        elif suc_changed:
            activo.puesto_id = None

        activo.fecha_asignacion = db_transf.fecha_transferencia

        await registrar_auditoria(
            db, "TRANSFERIR", "ACTIVO", cod,
            f"Transferencia {db_transf.n_transferencia} a {db_transf.resp_destino}",
            usuario=usuario_email
        )
        updated_count += 1

    return updated_count


async def _create_transferencia_core(
    payload: TransferenciaBienesCreate,
    db: AsyncSession,
    origen_registro: str,
    aplicar_en_activos: bool,
    usuario_email: str
):
    bienes_norm = []
    for b in (payload.bienes or []):
        denom = (b.denominacion or "").strip().upper()
        if not denom:
            continue
        cod_b = (b.cod_patrimonial or "").strip().upper() or None
        bienes_norm.append({
            "cod_patrimonial": cod_b[:30] if cod_b else None,
            "denominacion": denom[:300],
            "color": (b.color or "NEGRO").strip().upper()[:120],
            "marca": (b.marca or "S/M").strip().upper()[:160],
            "modelo": (b.modelo or "S/M").strip().upper()[:180],
            "numero_serie": (b.numero_serie or "S/S").strip().upper()[:180],
            "estado_activo": (b.estado_activo or "BUENO").strip().upper()[:30],
            "accesorios": (b.accesorios or "—").strip().upper(),
            "es_manual": bool(b.es_manual or not cod_b),
        })

    if not bienes_norm and (payload.denominacion or payload.cod_patrimonial):
        cod_b = (payload.cod_patrimonial or "").strip().upper() or None
        denom = (payload.denominacion or cod_b or "BIEN MANUAL").strip().upper()
        bienes_norm.append({
            "cod_patrimonial": cod_b[:30] if cod_b else None,
            "denominacion": denom[:300],
            "color": "NEGRO",
            "marca": "S/M",
            "modelo": "S/M",
            "numero_serie": "S/S",
            "estado_activo": "BUENO",
            "accesorios": "—",
            "es_manual": not bool(cod_b),
        })

    if not bienes_norm:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Debe agregar al menos un bien patrimonial o fila manual para registrar la transferencia."
        )

    first_b = bienes_norm[0]
    first_cod = first_b["cod_patrimonial"] or ""
    if len(bienes_norm) == 1:
        hdr_cod = (first_cod[:30] if first_cod else "MANUAL")
        hdr_den = first_b["denominacion"][:300]
    else:
        hdr_cod = (first_cod[:30] if first_cod else f"VARIOS ({len(bienes_norm)})"[:30])
        hdr_den = f"{first_b['denominacion'][:250]} (+{len(bienes_norm) - 1} MÁS)"[:300]

    n_transf = await _generar_correlativo_transferencia(db, payload.fecha_transferencia.year)
    db_transf = TransferenciaBienes(
        n_transferencia=n_transf,
        fecha_transferencia=payload.fecha_transferencia,
        tipo_transferencia=(payload.tipo_transferencia or "Reasignación de personal")[:80],
        cod_patrimonial=hdr_cod,
        denominacion=hdr_den,
        resp_origen=(payload.resp_origen or "SIN ASIGNAR").strip().upper()[:260],
        cargo_origen=(payload.cargo_origen or "—").strip().upper()[:220],
        sucursal_origen=(payload.sucursal_origen or "SEDE CENTRAL").strip().upper()[:160],
        resp_destino=payload.resp_destino.strip().upper()[:260],
        cargo_destino=(payload.cargo_destino or "—").strip().upper()[:220],
        sucursal_destino=(payload.sucursal_destino or "SEDE CENTRAL").strip().upper()[:160],
        motivo=payload.motivo.strip(),
        observaciones=(payload.observaciones or "").strip(),
        estado_transferencia="PENDIENTE",
        obs_control=(payload.obs_control or "").strip(),
        origen_registro=origen_registro[:20],
    )
    db.add(db_transf)
    await db.flush()

    for b in bienes_norm:
        db.add(TransferenciaBienesDetalle(
            id_transferencia=db_transf.id,
            cod_patrimonial=b["cod_patrimonial"],
            denominacion=b["denominacion"],
            color=b["color"],
            marca=b["marca"],
            modelo=b["modelo"],
            numero_serie=b["numero_serie"],
            estado_activo=b["estado_activo"],
            accesorios=b["accesorios"],
            es_manual=b["es_manual"],
        ))
    await db.flush()
    await db.refresh(db_transf)

    if aplicar_en_activos:
        await _aplicar_transferencia_a_activos(db, db_transf, usuario_email)
        db_transf.estado_transferencia = "APLICADA"

    await db.commit()
    await db.refresh(db_transf)

    try:
        asyncio.create_task(trigger_bg_sincronizar())
    except Exception:
        pass

    return db_transf


@router.post("/activos/transferencias", response_model=TransferenciaBienesResponse, status_code=status.HTTP_201_CREATED, tags=["Transferencia de Bienes"])
async def create_transferencia_bienes(
    payload: TransferenciaBienesCreate,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user)
):
    """
    Registra una transferencia interna multi-bien desde la APP administrativa.
    """
    try:
        aplicar = True if payload.aplicar_en_activos is None else bool(payload.aplicar_en_activos)
        return await _create_transferencia_core(
            payload, db,
            origen_registro="APP",
            aplicar_en_activos=aplicar,
            usuario_email=current_user.get("email", "SISTEMA")
        )
    except HTTPException:
        await db.rollback()
        raise
    except Exception as e:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Error al registrar la transferencia interna: {str(e)}"
        )


@router.post("/public/transferencias", response_model=TransferenciaBienesResponse, status_code=status.HTTP_201_CREATED, tags=["Public Dashboard"])
async def create_public_transferencia_bienes(
    payload: TransferenciaBienesCreate,
    db: AsyncSession = Depends(get_db)
):
    """
    Permite al Usuario registrar una solicitud de Transferencia Interna desde el Dashboard Público.
    Se guarda en estado PENDIENTE para validación y aplicación en Activos Fijos por Control Patrimonial.
    """
    try:
        return await _create_transferencia_core(
            payload, db,
            origen_registro="PUBLIC",
            aplicar_en_activos=False,
            usuario_email="PUBLIC_DASHBOARD"
        )
    except HTTPException:
        await db.rollback()
        raise
    except Exception as e:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Error al registrar la solicitud de transferencia: {str(e)}"
        )


@router.get("/activos/transferencias", response_model=List[TransferenciaBienesResponse], tags=["Transferencia de Bienes"])
async def list_transferencias_bienes(db: AsyncSession = Depends(get_db)):
    """
    Retorna la lista de todas las transferencias internas registradas con su detalle de bienes.
    """
    try:
        query = select(TransferenciaBienes).order_by(TransferenciaBienes.fecha_transferencia.desc(), TransferenciaBienes.id.desc())
        result = await db.execute(query)
        transferencias = result.scalars().all()
        return sorted(list(transferencias), key=_transferencia_sort_key, reverse=True)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error al obtener el historial de transferencias: {str(e)}"
        )


@router.put("/activos/transferencias/{transf_id}", response_model=TransferenciaBienesResponse, tags=["Transferencia de Bienes"])
async def update_transferencia_bienes(transf_id: int, payload: dict, db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    """
    Actualiza los datos de un registro de transferencia existente.
    """
    try:
        result = await db.execute(select(TransferenciaBienes).where(TransferenciaBienes.id == transf_id))
        db_transf = result.scalar_one_or_none()
        if not db_transf:
            raise HTTPException(status_code=404, detail=f"Transferencia con id {transf_id} no encontrada.")

        campos_editables = [
            "fecha_transferencia", "tipo_transferencia",
            "resp_origen", "cargo_origen", "sucursal_origen",
            "resp_destino", "cargo_destino", "sucursal_destino",
            "motivo", "observaciones", "estado_transferencia", "obs_control"
        ]
        for campo in campos_editables:
            if campo in payload and payload[campo] is not None:
                if campo == "fecha_transferencia":
                    from datetime import date
                    val = payload[campo]
                    if isinstance(val, str):
                        val = date.fromisoformat(val)
                    setattr(db_transf, campo, val)
                else:
                    setattr(db_transf, campo, payload[campo])

        if isinstance(payload.get("bienes"), list) and len(payload["bienes"]) > 0:
            await db.execute(
                text("DELETE FROM af.fct_transferencia_bienes_detalle WHERE id_transferencia = :tid"),
                {"tid": db_transf.id}
            )
            for b in payload["bienes"]:
                cod_b = str(b.get("cod_patrimonial") or "").strip().upper() or None
                denom_b = str(b.get("denominacion") or "BIEN MANUAL").strip().upper()[:300]
                db.add(TransferenciaBienesDetalle(
                    id_transferencia=db_transf.id,
                    cod_patrimonial=cod_b,
                    denominacion=denom_b,
                    color=b.get("color") or "NEGRO",
                    marca=b.get("marca") or "S/M",
                    modelo=b.get("modelo") or "S/M",
                    numero_serie=b.get("numero_serie") or "S/S",
                    estado_activo=b.get("estado_activo") or "BUENO",
                    accesorios=b.get("accesorios") or "—",
                    es_manual=bool(b.get("es_manual") or not cod_b),
                ))

        await db.commit()
        await db.refresh(db_transf)

        try:
            asyncio.create_task(trigger_bg_sincronizar())
        except Exception:
            pass

        return db_transf
    except HTTPException:
        raise
    except Exception as e:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error al actualizar la transferencia: {str(e)}"
        )


@router.patch("/activos/transferencias/{transf_id}/estado", tags=["Transferencia de Bienes"])
async def update_estado_transferencia(
    transf_id: int,
    payload: dict,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user)
):
    """
    Cambia el estado de validación de una transferencia interna (PENDIENTE, APLICADA, OBSERVADA, ANULADA).
    Si pasa a APLICADA, actualiza los activos correspondientes en af.fct_registro_activos.
    """
    try:
        result = await db.execute(select(TransferenciaBienes).where(TransferenciaBienes.id == transf_id))
        db_transf = result.scalar_one_or_none()
        if not db_transf:
            raise HTTPException(status_code=404, detail="Transferencia no encontrada.")

        prev_estado = (db_transf.estado_transferencia or "PENDIENTE").upper()
        new_estado = str(payload.get("estado_transferencia") or prev_estado).strip().upper()
        if new_estado not in {"PENDIENTE", "APLICADA", "OBSERVADA", "ANULADA"}:
            raise HTTPException(status_code=400, detail="Estado de transferencia inválido.")

        updated_activos = 0
        if new_estado == "APLICADA" and prev_estado != "APLICADA":
            updated_activos = await _aplicar_transferencia_a_activos(
                db, db_transf, current_user.get("email", "SISTEMA")
            )

        db_transf.estado_transferencia = new_estado
        if "obs_control" in payload:
            db_transf.obs_control = payload.get("obs_control") or ""

        await db.commit()
        await db.refresh(db_transf)

        try:
            asyncio.create_task(trigger_bg_sincronizar())
        except Exception:
            pass

        return {
            "transferencia": TransferenciaBienesResponse.model_validate(db_transf),
            "activos_actualizados": updated_activos
        }
    except HTTPException:
        raise
    except Exception as e:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error al actualizar el estado de la transferencia: {str(e)}"
        )


@router.delete("/activos/transferencias/{transf_id}", status_code=status.HTTP_204_NO_CONTENT, tags=["Transferencia de Bienes"])
async def delete_transferencia_bienes(
    transf_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user)
):
    """
    Elimina una transferencia interna por su ID y sincroniza el dashboard público.
    """
    try:
        async with _get_sync_lock():
            result = await db.execute(select(TransferenciaBienes).where(TransferenciaBienes.id == transf_id))
            db_transf = result.scalar_one_or_none()
            if not db_transf:
                raise HTTPException(status_code=404, detail="Transferencia no encontrada.")

            n_transf = db_transf.n_transferencia
            await db.delete(db_transf)
            await db.commit()
            _purge_item_from_local_jsons("transferencias.json", transf_id, "n_transferencia", n_transf)

        try:
            asyncio.create_task(trigger_bg_sincronizar())
        except Exception:
            pass

        return None
    except HTTPException:
        raise
    except Exception as e:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error al eliminar la transferencia: {str(e)}"
        )


@router.post("/activos/transferencias/importar-json", tags=["Transferencia de Bienes"])
async def importar_transferencias_json(
    payload: Union[List[dict], dict],
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user)
):
    """
    Importa solicitudes de transferencia interna exportadas desde el Dashboard Público.
    """
    try:
        return await _importar_transferencias_json_core(payload, db, auto_sync=True)
    except HTTPException:
        raise
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=500, detail=f"Error al importar transferencias JSON: {str(e)}")


@router.post("/activos/transferencias/sincronizar-web", tags=["Transferencia de Bienes"])
async def sincronizar_transferencias_web(
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user)
):
    """
    Descarga transferencias.json desde GitHub y fusiona nuevas solicitudes con PostgreSQL.
    """
    try:
        import urllib.request

        remote_url = "https://raw.githubusercontent.com/epspatrimonio/ACTIVOS-FIJOS/master/transferencias.json"
        req = urllib.request.Request(remote_url, headers={"Cache-Control": "no-cache", "User-Agent": "Mozilla/5.0"})

        imported_count = 0
        github_connected = False
        try:
            with urllib.request.urlopen(req, timeout=8) as resp:
                if resp.status == 200:
                    data = json.loads(resp.read().decode("utf-8"))
                    if isinstance(data, list):
                        res_imp = await _importar_transferencias_json_core(data, db, auto_sync=False)
                        imported_count = res_imp.get("imported", 0)
                        github_connected = True
        except Exception as e_fetch:
            print(f"No se pudo descargar transferencias de raw GitHub: {e_fetch}")
            try:
                pages_url = "https://epspatrimonio.github.io/ACTIVOS-FIJOS/transferencias.json"
                req_pages = urllib.request.Request(pages_url, headers={"Cache-Control": "no-cache", "User-Agent": "Mozilla/5.0"})
                with urllib.request.urlopen(req_pages, timeout=8) as resp_pages:
                    if resp_pages.status == 200:
                        data_pages = json.loads(resp_pages.read().decode("utf-8"))
                        if isinstance(data_pages, list):
                            res_imp = await _importar_transferencias_json_core(data_pages, db, auto_sync=False)
                            imported_count = res_imp.get("imported", 0)
                            github_connected = True
            except Exception as e_pages:
                print(f"Error alternativo descarga transferencias GitHub Pages: {e_pages}")

        await _sincronizar_publico_core(db)

        if not github_connected:
            return {
                "status": "offline",
                "imported": 0,
                "message": "No se puede conectar con GitHub para descargar las transferencias. Verifique su conexión."
            }

        return {
            "status": "success",
            "imported": imported_count,
            "message": f"Sincronización completada con éxito. Se integraron {imported_count} nueva(s) transferencia(s)."
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error al sincronizar transferencias con GitHub: {str(e)}")


def _norm_lookup(val: Any) -> str:
    if val is None:
        return ""
    s = unicodedata.normalize("NFD", str(val))
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    return re.sub(r"\s+", " ", s.strip().upper())


VALID_ESTADOS_ACTIVO_LOTE = {"BUENO", "REGULAR", "MALO", "PARA BAJA", "BAJA", "REGISTRADO"}


class ActivoLoteUpdateItem(BaseModel):
    cod_patrimonial: str
    id_sucursal: Optional[int] = None
    unidad: Optional[str] = None
    puesto_id: Optional[int] = None
    cod_personal: Optional[str] = None
    estado_activo: Optional[str] = None
    caracteristicas_accesorios: Optional[str] = None
    marca: Optional[str] = None
    modelo: Optional[str] = None
    numero_serie: Optional[str] = None
    color: Optional[str] = None
    clear_puesto: bool = False
    clear_personal: bool = False


class ActivosLoteUpdateRequest(BaseModel):
    motivo: Optional[str] = "Edición en lote desde APP"
    items: List[ActivoLoteUpdateItem] = Field(..., min_length=1)


async def _insert_campo_auditoria(
    db: AsyncSession,
    usuario: str,
    tabla_origen: str,
    registro_id: str,
    campo: str,
    valor_anterior: Any,
    valor_nuevo: Any,
    tipo_modificacion: str,
    motivo: str,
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


async def _cambiar_identidad_regularizacion(db, id_reg, codigo_actual, identidad):
    params = {
        **identidad, "id": id_reg, "codigo_actual": codigo_actual, "uid": f"REG:{id_reg}",
    }
    await db.execute(text("""
        UPDATE af.fct_regularizacion
        SET sub_modulo = :sub_modulo, cod_patrimonial = :cod_patrimonial,
            cod_patrimonial_anterior = :cod_patrimonial_anterior
        WHERE id_regularizacion = :id
    """), params)
    await db.execute(text("""
        UPDATE af.fct_verificacion_campo SET cod_patrimonial = :cod_patrimonial WHERE uid = :uid
    """), params)
    for table in ("af.fct_vehiculo_detalle", "af.fct_soat"):
        await db.execute(text(f"""
            UPDATE {table} SET cod_patrimonial = :cod_patrimonial WHERE cod_patrimonial = :codigo_actual
        """), params)


async def _asignar_codigo_control(db, id_reg, actual, usuario, motivo, id_lote=None):
    from app.api.regularizacion import generar_codigo_regularizacion

    anterior = {key: actual[key] for key in ("sub_modulo", "cod_patrimonial", "cod_patrimonial_anterior")}
    nuevo = {
        "sub_modulo": "CONTROL",
        "cod_patrimonial": (await generar_codigo_regularizacion("CONTROL", db=db))["codigo"],
        "cod_patrimonial_anterior": anterior["cod_patrimonial_anterior"] or anterior["cod_patrimonial"],
    }
    await _cambiar_identidad_regularizacion(db, id_reg, anterior["cod_patrimonial"], nuevo)
    for campo in ("sub_modulo", "cod_patrimonial"):
        if anterior[campo] != nuevo[campo]:
            await _insert_campo_auditoria(
                db, usuario, "af.fct_regularizacion", nuevo["cod_patrimonial"], campo,
                anterior[campo], nuevo[campo], "MODIFICACION", motivo, id_lote=id_lote,
            )
    return {
        "operacion": "RECLASIFICACION_CONTROL", "tabla": "REGULARIZACION", "id_registro": id_reg,
        "valores_anteriores": anterior, "valores_nuevos": nuevo,
    }


async def _revertir_identidad_control(db, rec, usuario, motivo, id_lote):
    anterior = rec["valores_anteriores"]
    nuevo = rec["valores_nuevos"]
    reg_id = int(rec["id_registro"])
    current = await db.execute(text("""
        SELECT sub_modulo, cod_patrimonial, cod_patrimonial_anterior, estado_regularizacion
        FROM af.fct_regularizacion WHERE id_regularizacion = :id
    """), {"id": reg_id})
    actual = current.mappings().one_or_none()
    if (actual is None or actual["estado_regularizacion"] in {"DESCARTADO", "INCORPORADO"}
            or any(actual[key] != nuevo[key] for key in nuevo)):
        raise HTTPException(status_code=409, detail="La identidad del bien de Control cambió después de este lote.")
    occupied = await db.execute(text("""
        SELECT 1 FROM af.fct_regularizacion WHERE cod_patrimonial = :codigo AND id_regularizacion <> :id
    """), {"codigo": anterior["cod_patrimonial"], "id": reg_id})
    if occupied.scalar_one_or_none() is not None:
        raise HTTPException(status_code=409, detail="El código anterior ya está en uso.")
    await _cambiar_identidad_regularizacion(db, reg_id, nuevo["cod_patrimonial"], anterior)
    for campo in ("sub_modulo", "cod_patrimonial"):
        if nuevo[campo] != anterior[campo]:
            await _insert_campo_auditoria(
                db, usuario, "af.fct_regularizacion", anterior["cod_patrimonial"], campo,
                nuevo[campo], anterior[campo], "REVERSION_CAMPO", motivo, id_lote=id_lote,
            )


@router.post("/regularizacion/{id_reg}/pasar-a-control", tags=["Regularización"])
async def pasar_sobrante_a_control(
    id_reg: int,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """Asigna el correlativo de Control y conserva la ficha y su trazabilidad."""
    from app.api.regularizacion import _serialize_row

    await db.execute(text("SET LOCAL lock_timeout = '8s'"))
    await db.execute(text("LOCK TABLE af.fct_regularizacion IN SHARE ROW EXCLUSIVE MODE"))
    current = await db.execute(text("""
        SELECT cod_patrimonial, cod_patrimonial_anterior, sub_modulo, estado_regularizacion
        FROM af.fct_regularizacion WHERE id_regularizacion = :id
    """), {"id": id_reg})
    old = current.mappings().one_or_none()
    if old is None:
        raise HTTPException(status_code=404, detail="No se encontró la ficha de Regularización.")
    if old["sub_modulo"] not in {"SOBRANTE", "CONTROL"} or old["estado_regularizacion"] in {"INCORPORADO", "DESCARTADO"}:
        raise HTTPException(status_code=409, detail="Solo se pueden pasar a Control los sobrantes vigentes.")

    old_code = old["cod_patrimonial"]
    if old["sub_modulo"] == "SOBRANTE" or not re.fullmatch(r"CON-\d{5,}", old_code):
        usuario = current_user.get("email") or current_user.get("sub") or "SISTEMA"
        await _asignar_codigo_control(db, id_reg, old, usuario, "Reclasificación de sobrante a Control")

    view = await db.execute(text("""
        SELECT * FROM af.vw_regularizacion_detalle WHERE id_regularizacion = :id
    """), {"id": id_reg})
    item = _serialize_row(view.mappings().one())
    await db.commit()
    publication = await trigger_bg_sincronizar()
    return {"item": item, "publicacion": publication}


@router.post("/activos/edicion-lote", tags=["Activos"])
async def edicion_lote_activos(
    payload: ActivosLoteUpdateRequest,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """
    Actualiza en lote activos fijos en af.fct_registro_activos (Sucursal, Unidad Orgánica,
    Puesto, Responsable, Estado y características) validando contexto e integridad.
    """
    usuario = current_user.get("email") or current_user.get("sub") or "SISTEMA"
    motivo = (payload.motivo or "Edición en lote desde APP").strip()

    puestos_res = await db.execute(
        text("SELECT puesto_id, tipo_contexto, departamento FROM af.dim_puesto WHERE activo = true")
    )
    puesto_map = {
        r.puesto_id: {"tipo_contexto": r.tipo_contexto, "departamento": r.departamento}
        for r in puestos_res.fetchall()
    }

    updated = 0
    skipped = 0
    errors: List[Dict[str, Any]] = []

    try:
        for item in payload.items:
            cod = item.cod_patrimonial.strip()
            db_activo = await db.get(Activo, cod)
            if not db_activo:
                errors.append({"cod_patrimonial": cod, "error": "Activo fijo no encontrado."})
                continue

            curr = {
                "id_sucursal": db_activo.id_sucursal,
                "unidad": db_activo.unidad,
                "puesto_id": db_activo.puesto_id,
                "cod_personal": db_activo.cod_personal,
                "estado_activo": db_activo.estado_activo,
                "estado_regulatorio": db_activo.estado_regulatorio,
                "caracteristicas_accesorios": db_activo.caracteristicas_accesorios,
                "marca": db_activo.marca,
                "modelo": db_activo.modelo,
                "numero_serie": db_activo.numero_serie,
                "color": db_activo.color,
            }
            updates: Dict[str, Any] = {}

            if item.id_sucursal is not None and item.id_sucursal != curr["id_sucursal"]:
                updates["id_sucursal"] = item.id_sucursal

            effective_suc = updates.get("id_sucursal", curr["id_sucursal"])

            if item.clear_puesto:
                updates["puesto_id"] = None
                if item.unidad is None:
                    updates["unidad"] = None
            elif item.puesto_id is not None:
                if item.puesto_id not in puesto_map:
                    errors.append({"cod_patrimonial": cod, "error": f"El puesto_id={item.puesto_id} no existe o está inactivo."})
                    continue
                updates["puesto_id"] = item.puesto_id
                if item.unidad is None:
                    updates["unidad"] = puesto_map[item.puesto_id]["departamento"]
            elif "id_sucursal" in updates and curr["puesto_id"] is not None:
                new_ctx = "SEDE_CENTRAL" if int(updates["id_sucursal"]) == 1 else "UNIDAD_OPERATIVA"
                curr_p = puesto_map.get(curr["puesto_id"])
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
                est_clean = item.estado_activo.strip().upper()
                if est_clean not in VALID_ESTADOS_ACTIVO_LOTE:
                    errors.append({"cod_patrimonial": cod, "error": f"Estado inválido: {item.estado_activo}"})
                    continue
                updates["estado_activo"] = est_clean
                updates["estado_regulatorio"] = 2 if est_clean in ("BAJA", "PARA BAJA") else 1

            for txt_field in ("caracteristicas_accesorios", "marca", "modelo", "numero_serie", "color"):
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

            for campo, nuevo_val in changed_fields.items():
                setattr(db_activo, campo, nuevo_val)
                await _insert_campo_auditoria(
                    db,
                    usuario,
                    "af.fct_registro_activos",
                    cod,
                    campo,
                    curr.get(campo),
                    nuevo_val,
                    "EDICION_LOTE",
                    motivo,
                )

            await registrar_auditoria(
                db,
                "ACTUALIZAR",
                "ACTIVO",
                cod,
                f"Edición lote ({', '.join(changed_fields.keys())})",
                usuario=usuario,
            )
            updated += 1

        if updated > 0:
            await db.commit()
            try:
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
            "message": f"Se actualizaron {updated} activo(s) fijo(s) ({skipped} sin cambios).",
        }
    except HTTPException:
        raise
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"Error en edición por lote de activos: {str(e)}")


@router.get("/inventario/verificaciones-campo", tags=["Inventario Físico"])
async def listar_verificaciones_campo(db: AsyncSession = Depends(get_db), current_user: dict = Depends(get_current_user)):
    rows = await db.execute(text("SELECT uid, verificado, observaciones FROM af.fct_verificacion_campo"))
    return {row.uid: {"verificado": row.verificado, "observaciones_inventario": row.observaciones} for row in rows}


class CambioCampoItem(BaseModel):
    uid: Optional[str] = None
    tipo_operacion: Optional[str] = "MODIFICACION"  # MODIFICACION | ALTA_* | ELIMINACION_SOBRANTE | RECLASIFICACION_CONTROL
    sub_modulo: Optional[str] = None  # SOBRANTE | TERCERO | CONTROL
    origen_tabla: Optional[str] = None  # ACTIVO | REGULARIZACION | NUEVO_CAMPO
    id_regularizacion: Optional[int] = None
    cod_patrimonial: Optional[str] = None
    cod_categoria: Optional[int] = None
    categoria: Optional[str] = None
    subcategoria: Optional[str] = None
    denominacion: Optional[str] = None
    id_sucursal: Optional[int] = None
    sucursal: Optional[str] = None
    unidad: Optional[str] = None
    puesto_id: Optional[int] = None
    puesto: Optional[str] = None
    cod_personal: Optional[str] = None
    responsable: Optional[str] = None
    propietario_manual: Optional[str] = None
    estado_activo: Optional[str] = None
    observaciones: Optional[str] = None
    observaciones_inventario: Optional[str] = None
    verificado: Optional[bool] = None
    caracteristicas_accesorios: Optional[str] = None
    marca: Optional[str] = None
    modelo: Optional[str] = None
    numero_serie: Optional[str] = None
    color: Optional[str] = None
    placa: Optional[str] = None
    campos_modificados: Optional[List[str]] = None
    valores_base: Optional[Dict[str, Any]] = None


class ImportarCambiosCampoRequest(BaseModel):
    preview: bool = True
    sucursal_origen_paquete: Optional[str] = None
    archivo_origen: Optional[str] = None
    github_pending_path: Optional[str] = None
    forzar_reaplicacion: bool = False
    motivo: Optional[str] = "Importación de verificación de campo (Portal INVENTARIO)"
    cambios: List[CambioCampoItem] = Field(..., min_length=1)


async def _aplicar_faltante_campo(db, action, code, ficha, user, reason, lot_id, source, observation):
    if action == "REGISTRAR":
        result = await db.execute(text("""
            INSERT INTO af.fct_regularizacion (
                sub_modulo, estado_regularizacion, cod_patrimonial, cod_categoria, denominacion,
                color, marca, modelo, numero_serie, caracteristicas_accesorios, vida_util_anios,
                id_sucursal, localidad, unidad, puesto_id, cod_personal, fecha_ingreso, n_acta,
                fecha_alta_factura, fecha_registro_contable, fecha_asignacion, valor_en_libros,
                valor_residual, cuenta_contable, centro_costo, estado_activo,
                observaciones, origen_datos, archivo_origen, id_lote
            )
            SELECT 'FALTANTE', 'PENDIENTE', a.cod_patrimonial, a.cod_categoria, a.denominacion,
                a.color, a.marca, a.modelo, a.numero_serie, a.caracteristicas_accesorios, COALESCE(a.vida_util_anios, 0),
                a.id_sucursal, COALESCE(l.localidad, s.sucursal), a.unidad, a.puesto_id, a.cod_personal, CURRENT_DATE, a.n_acta,
                a.fecha_alta_factura, a.fecha_registro_contable, a.fecha_asignacion, COALESCE(a.valor_en_libros, 0),
                COALESCE(a.valor_residual, 0), a.cuenta_contable, a.centro_costo, 'FALTANTE',
                :observacion, 'PORTAL_CAMPO', :archivo, :lote
            FROM af.fct_registro_activos a
            LEFT JOIN af.dim_sucursal s ON s.id_sucursal = a.id_sucursal
            LEFT JOIN af.dim_localidad l ON l.id_localidad = s.id_localidad
            WHERE a.cod_patrimonial = :codigo
            RETURNING id_regularizacion
        """), {"codigo": code, "observacion": observation or None, "archivo": source[:200], "lote": lot_id})
        ficha_id = result.scalar_one()
        await _insert_campo_auditoria(db, user, "af.fct_regularizacion", code, "registro", None, "FALTANTE",
                                      "IMPORTACION_CAMPO_FALTANTE", reason, id_lote=lot_id)
        return {"operacion": "ALTA", "tabla": "REGULARIZACION", "sub_modulo": "FALTANTE", "faltante_campo": True,
                "id_registro": ficha_id, "cod_patrimonial": code}

    state = "DESCARTADO" if action == "CERRAR" else "PENDIENTE"
    previous = {"estado_regularizacion": ficha["estado_regularizacion"], "id_lote": ficha["id_lote"]}
    updated = {"estado_regularizacion": state, "id_lote": lot_id}
    await db.execute(text("""
        UPDATE af.fct_regularizacion SET estado_regularizacion = :estado_regularizacion, id_lote = :id_lote
        WHERE id_regularizacion = :id
    """), {**updated, "id": ficha["id_regularizacion"]})
    await _insert_campo_auditoria(db, user, "af.fct_regularizacion", code, "estado_regularizacion",
                                  previous["estado_regularizacion"], state, "IMPORTACION_CAMPO_FALTANTE", reason, id_lote=lot_id)
    return {"operacion": "MODIFICACION", "tabla": "REGULARIZACION", "faltante_campo": True,
            "id_registro": ficha["id_regularizacion"], "cod_patrimonial": code,
            "valores_anteriores": previous, "valores_nuevos": updated}


@router.post("/inventario/importar-cambios-campo", tags=["Inventario Físico"])
async def importar_cambios_campo(
    payload: ImportarCambiosCampoRequest,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
    request: Request = None,
):
    """
    Previsualiza (preview=True) o aplica (preview=False) cambios y altas nuevas
    enviadas desde el portal remoto INVENTARIO comparándolos contra PostgreSQL,
    con detección anti-duplicados, snapshot previo y lote reversible en af.fct_lote_importacion.
    Las solicitudes RECLASIFICACION_CONTROL conservan la ficha y reciben un código CON al aprobarse.
    """
    usuario = current_user.get("email") or current_user.get("sub") or "SISTEMA"
    motivo = (payload.motivo or "Importación de verificación de campo").strip()
    raw_changes = (await request.json()).get("cambios", []) if request else []
    digests = [_huella_cambio_campo(item) for item in raw_changes]
    repo_root_dir = Path(__file__).resolve().parents[3]
    if not payload.preview:
        await db.execute(text("SET LOCAL lock_timeout = '8s'"))
        await db.execute(text("LOCK TABLE af.fct_registro_activos, af.fct_regularizacion, "
                              "af.fct_verificacion_campo, af.fct_lote_importacion IN SHARE ROW EXCLUSIVE MODE"))
    previous_acks = (await _acuses_campo(db, repo_root_dir))["operaciones"] if digests else {}
    identities = [change.uid or change.cod_patrimonial for change in payload.cambios]
    repeated = Counter(identity for identity in identities if identity)

    # Hash determinístico del paquete para control anti-duplicados
    hash_paquete = hashlib.sha256(
        json.dumps([c.model_dump(exclude={"valores_base"}) for c in payload.cambios], sort_keys=True, default=str).encode("utf-8")
    ).hexdigest()

    prev_lote_row = (
        await db.execute(
            text("""
                SELECT id_lote, codigo_lote, fecha_carga, usuario
                FROM af.fct_lote_importacion
                WHERE hash_archivo = :h AND estado_lote = 'ACTIVO'
                ORDER BY id_lote DESC LIMIT 1
            """),
            {"h": hash_paquete},
        )
    ).fetchone()
    ya_aplicado = prev_lote_row is not None
    lote_previo = (
        {
            "id_lote": prev_lote_row.id_lote,
            "codigo_lote": prev_lote_row.codigo_lote,
            "fecha_carga": prev_lote_row.fecha_carga.isoformat() if prev_lote_row.fecha_carga else None,
            "usuario": prev_lote_row.usuario,
        }
        if prev_lote_row
        else None
    )

    if not payload.preview and ya_aplicado and not payload.forzar_reaplicacion:
        raise HTTPException(
            status_code=409,
            detail=f"Este paquete ya fue aplicado anteriormente en el lote '{prev_lote_row.codigo_lote}'. Si deseas aplicarlo nuevamente, marca la opción de reaplicar.",
        )

    # 1. Cargar catálogos oficiales desde BD
    suc_rows = (
        await db.execute(
            text("""
                SELECT s.id_sucursal, s.sucursal, COALESCE(l.localidad, s.sucursal) AS localidad
                FROM af.dim_sucursal s
                LEFT JOIN af.dim_localidad l ON l.id_localidad = s.id_localidad
            """)
        )
    ).fetchall()
    suc_by_id = {int(r.id_sucursal): (r.sucursal or "").strip() for r in suc_rows}
    suc_loc_by_id = {int(r.id_sucursal): (r.localidad or r.sucursal or "").strip() for r in suc_rows}
    suc_by_name = {_norm_lookup(r.sucursal): int(r.id_sucursal) for r in suc_rows if r.sucursal}

    pst_rows = (await db.execute(
        text("SELECT puesto_id, tipo_contexto, departamento, puesto FROM af.dim_puesto WHERE activo = true")
    )).fetchall()
    pst_by_id = {
        int(r.puesto_id): {
            "puesto_id": int(r.puesto_id),
            "tipo_contexto": r.tipo_contexto,
            "departamento": (r.departamento or "").strip(),
            "puesto": (r.puesto or "").strip(),
        }
        for r in pst_rows
    }
    pst_by_ctx_dept_name: Dict[tuple, int] = {}
    pst_by_ctx_name: Dict[tuple, int] = {}
    for pid, pinfo in pst_by_id.items():
        ctx = pinfo["tipo_contexto"]
        pst_by_ctx_dept_name[(ctx, _norm_lookup(pinfo["departamento"]), _norm_lookup(pinfo["puesto"]))] = pid
        pst_by_ctx_name[(ctx, _norm_lookup(pinfo["puesto"]))] = pid

    pers_rows = (await db.execute(text("SELECT cod_personal, personal FROM af.dim_personal"))).fetchall()
    pers_by_cod = {str(r.cod_personal).strip(): (r.personal or "").strip().upper() for r in pers_rows}
    pers_by_name = {_norm_lookup(r.personal): str(r.cod_personal).strip() for r in pers_rows if r.personal}

    cat_rows = (
        await db.execute(
            text("""
                SELECT cod_categoria, categoria, subcategoria, c_cont_3
                FROM af.dim_categoria
                WHERE COALESCE(activo, true) = true
            """)
        )
    ).fetchall()
    cat_by_id = {
        int(r.cod_categoria): {
            "cod_categoria": int(r.cod_categoria),
            "categoria": (r.categoria or "").strip().upper(),
            "subcategoria": (r.subcategoria or "").strip().upper(),
            "c_cont_3": str(r.c_cont_3 or "").strip(),
        }
        for r in cat_rows
    }
    cat_by_names = {
        (_norm_lookup(r.categoria), _norm_lookup(r.subcategoria)): int(r.cod_categoria)
        for r in cat_rows
    }

    # 2. Indexar registros actuales de BD para comparación rápida y detección de series duplicadas
    act_rows = (await db.execute(text("""
        SELECT cod_patrimonial, documento_tipo, denominacion, id_sucursal, unidad, puesto_id,
               cod_personal, estado_activo, estado_regulatorio, caracteristicas_accesorios, marca, modelo, numero_serie, color
        FROM af.fct_registro_activos
    """))).fetchall()
    act_by_cod = {str(r.cod_patrimonial).strip(): dict(r._mapping) for r in act_rows}

    reg_rows = (await db.execute(text("""
        SELECT id_regularizacion, sub_modulo, cod_patrimonial, cod_patrimonial_anterior, denominacion, id_sucursal, unidad,
               estado_regularizacion, origen_datos, id_lote,
               puesto_id, cod_personal, estado_activo, observaciones, caracteristicas_accesorios,
               marca, modelo, numero_serie, color
        FROM af.fct_regularizacion
    """))).fetchall()
    reg_by_id = {int(r.id_regularizacion): dict(r._mapping) for r in reg_rows if r.estado_regularizacion != "INCORPORADO"}
    reg_by_cod = {str(r["cod_patrimonial"]).strip(): r for r in reg_by_id.values() if r["cod_patrimonial"]}
    all_reg_by_cod = {str(r.cod_patrimonial).strip(): dict(r._mapping) for r in reg_rows if r.cod_patrimonial}
    campo_rows = await db.execute(text("SELECT uid, cod_patrimonial, verificado, observaciones FROM af.fct_verificacion_campo"))
    campo_by_uid = {r.uid: dict(r._mapping) for r in campo_rows}

    INVALID_SERIES = {"", "-", "S/S", "SS", "SIN SERIE", "SN", "S/N", "NA", "N/A", "NONE", "NO TIENE"}
    serial_index: Dict[str, List[str]] = {}
    for row_map in list(act_by_cod.values()) + list(reg_by_id.values()):
        s_norm = _norm_lookup(row_map.get("numero_serie"))
        if len(s_norm) >= 3 and s_norm not in INVALID_SERIES:
            suc_lbl = suc_by_id.get(row_map.get("id_sucursal"), "S/S")
            serial_index.setdefault(s_norm, []).append(f"{row_map.get('cod_patrimonial')} ({suc_lbl})")

    preview_items: List[Dict[str, Any]] = []
    con_cambios = 0
    nuevos_registros = 0
    sin_cambios = 0
    no_encontrados = 0
    con_errores = 0
    aplicados_activos = 0
    aplicados_regularizacion = 0
    creados_regularizacion = 0
    faltantes_registrados = 0
    faltantes_cerrados = 0
    eliminados_sobrantes = 0

    def _puesto_label(pid: Optional[int], unidad_txt: Optional[str]) -> str:
        u = (unidad_txt or "").strip()
        p = pst_by_id.get(pid, {}).get("puesto", "") if pid else ""
        if u and p and u.upper() != p.upper():
            return f"{u} · {p}"
        return p or u or "—"

    def _resolve_puesto_id(ch_pid: Optional[int], ch_puesto: Optional[str], target_ctx: str, unidad_ctx: Optional[str], err_list: List[str]) -> Optional[int]:
        if ch_pid is not None and int(ch_pid) in pst_by_id:
            cand = pst_by_id[int(ch_pid)]
            if cand["tipo_contexto"] == target_ctx:
                return cand["puesto_id"]
        if ch_puesto:
            p_norm = _norm_lookup(ch_puesto)
            if p_norm in ("", "SIN ASIGNAR", "-"):
                return None
            u_norm = _norm_lookup(unidad_ctx)
            found = pst_by_ctx_dept_name.get((target_ctx, u_norm, p_norm)) or pst_by_ctx_name.get((target_ctx, p_norm))
            if found is None:
                err_list.append(f"Puesto '{ch_puesto}' no corresponde a sucursal/unidad.")
            return found
        return None

    def _resolve_personal_cod(ch_cod: Optional[str], ch_resp: Optional[str], err_list: List[str], allow_unmatched: bool = False) -> Optional[str]:
        r_norm = _norm_lookup(ch_resp)
        if (ch_cod is None or ch_cod == "") and r_norm in ("", "SIN ASIGNAR", "-"):
            return None
        if ch_cod and str(ch_cod).strip() in pers_by_cod:
            return str(ch_cod).strip()
        if r_norm and r_norm in pers_by_name:
            return pers_by_name[r_norm]
        if not allow_unmatched and (ch_cod or ch_resp):
            err_list.append(f"Responsable no encontrado en catálogo: '{ch_resp or ch_cod}'")
        return None

    try:
        ops_to_apply: List[Dict[str, Any]] = []
        already_current = []
        for idx, ch in enumerate(payload.cambios):
            if idx < len(digests) and digests[idx] in previous_acks:
                rejected = previous_acks[digests[idx]].get("estado") == "RECHAZADO"
                sin_cambios += 1
                preview_items.append({"index": idx, "uid": ch.uid, "cod_patrimonial": ch.cod_patrimonial,
                                      "status": "SIN_CAMBIOS", "cambios_campo": [],
                                      "advertencia": "Esta revisión fue rechazada." if rejected else "Esta revisión ya fue sincronizada."})
                continue
            if repeated[identities[idx]] > 1:
                con_errores += 1
                preview_items.append({"index": idx, "uid": ch.uid, "cod_patrimonial": ch.cod_patrimonial,
                                      "status": "ERROR", "cambios_campo": [],
                                      "error": "El bien aparece más de una vez en el mismo envío."})
                continue
            operation = str(ch.tipo_operacion or "").strip().upper()
            solicita_control = operation == "RECLASIFICACION_CONTROL"
            is_new = not solicita_control and (
                operation.startswith("ALTA")
                or str(ch.origen_tabla or "").strip().upper() == "NUEVO_CAMPO"
            )
            cod = (ch.cod_patrimonial or "").strip()
            solicita_faltante = (ch.campos_modificados is None or "estado_activo" in ch.campos_modificados) and (
                ch.estado_activo or ""
            ).strip().upper() == "FALTANTE"
            if solicita_faltante and (is_new or cod not in act_by_cod):
                con_errores += 1
                preview_items.append({"index": idx, "uid": ch.uid, "cod_patrimonial": cod,
                                      "status": "ERROR", "cambios_campo": [],
                                      "error": "El faltante requiere un código patrimonial registrado en Activos Fijos."})
                continue

            # Regla de seguridad: Inventario de Campo únicamente puede solicitar la
            # eliminación de SOBRANTES en Regularización. Nunca busca ni elimina
            # registros de Activos Fijos, incluso si el paquete fue alterado.
            if operation == "ELIMINACION_SOBRANTE":
                curr = None
                if ch.id_regularizacion is not None:
                    curr = reg_by_id.get(ch.id_regularizacion)
                if curr is None and cod:
                    curr = reg_by_cod.get(cod)

                if not curr:
                    no_encontrados += 1
                    preview_items.append({
                        "index": idx,
                        "uid": ch.uid,
                        "cod_patrimonial": cod or str(ch.id_regularizacion or ""),
                        "denominacion": ch.denominacion or "—",
                        "origen_tabla": "REGULARIZACION",
                        "status": "NO_ENCONTRADO",
                        "error": "No se encontró el sobrante activo en Regularización.",
                        "cambios_campo": [],
                    })
                    continue

                if str(curr.get("sub_modulo") or "").strip().upper() != "SOBRANTE":
                    con_errores += 1
                    preview_items.append({
                        "index": idx,
                        "uid": ch.uid,
                        "id_regularizacion": curr.get("id_regularizacion"),
                        "cod_patrimonial": curr.get("cod_patrimonial"),
                        "denominacion": curr.get("denominacion"),
                        "origen_tabla": "REGULARIZACION",
                        "status": "ERROR",
                        "error": "Por seguridad, solo se permite eliminar registros del submódulo SOBRANTE; los Activos Fijos no se modifican.",
                        "cambios_campo": [],
                    })
                    continue

                con_cambios += 1
                preview_items.append({
                    "index": idx,
                    "uid": ch.uid,
                    "id_regularizacion": curr.get("id_regularizacion"),
                    "cod_patrimonial": curr.get("cod_patrimonial"),
                    "denominacion": curr.get("denominacion"),
                    "origen_tabla": "REGULARIZACION",
                    "status": "ELIMINACION",
                    "cambios_campo": [{
                        "campo": "registro",
                        "label": "Eliminación solicitada",
                        "antes": f"SOBRANTE {curr.get('cod_patrimonial') or ''}".strip(),
                        "despues": "ELIMINAR SOBRANTE",
                    }],
                })
                if not payload.preview:
                    ops_to_apply.append({"target_tipo": "ELIMINAR_SOBRANTE", "curr": curr})
                continue

            if is_new:
                sub_mod = str(ch.sub_modulo or "SOBRANTE").strip().upper()
                if sub_mod not in {"SOBRANTE", "TERCERO", "CONTROL"}:
                    sub_mod = "SOBRANTE"
                item_errors: List[str] = []

                denom = (ch.denominacion or "").strip().upper()
                if not denom:
                    item_errors.append("La denominación es obligatoria para un bien nuevo.")

                resolved_suc = None
                if ch.id_sucursal is not None and int(ch.id_sucursal) in suc_by_id:
                    resolved_suc = int(ch.id_sucursal)
                elif ch.sucursal and _norm_lookup(ch.sucursal) in suc_by_name:
                    resolved_suc = suc_by_name[_norm_lookup(ch.sucursal)]
                else:
                    item_errors.append(f"Sucursal obligatoria o no reconocida: '{ch.sucursal or ch.id_sucursal or ''}'")

                resolved_cat = None
                if ch.cod_categoria is not None and int(ch.cod_categoria) in cat_by_id:
                    resolved_cat = int(ch.cod_categoria)
                elif ch.categoria and ch.subcategoria:
                    resolved_cat = cat_by_names.get((_norm_lookup(ch.categoria), _norm_lookup(ch.subcategoria)))
                if resolved_cat is None:
                    item_errors.append("Categoría y Subcategoría obligatorias o no reconocidas en el catálogo.")

                unidad_prop = ch.unidad.strip().upper() if isinstance(ch.unidad, str) and ch.unidad.strip() else None
                resolved_pid = None
                resolved_u = unidad_prop
                if resolved_suc is not None:
                    target_ctx = "SEDE_CENTRAL" if resolved_suc == 1 else "UNIDAD_OPERATIVA"
                    resolved_pid = _resolve_puesto_id(ch.puesto_id, ch.puesto, target_ctx, unidad_prop, item_errors)
                    if resolved_pid is not None:
                        dept = pst_by_id[resolved_pid]["departamento"]
                        if resolved_u and _norm_lookup(resolved_u) != _norm_lookup(dept):
                            item_errors.append(f"La unidad '{resolved_u}' no corresponde al puesto seleccionado ('{dept}').")
                        elif not resolved_u:
                            resolved_u = dept

                resolved_cod_pers = _resolve_personal_cod(
                    ch.cod_personal,
                    ch.responsable,
                    item_errors,
                    allow_unmatched=(sub_mod == "TERCERO"),
                )
                propietario_val = None
                if sub_mod == "TERCERO":
                    propietario_val = (ch.propietario_manual or (ch.responsable if not resolved_cod_pers else None) or "").strip().upper() or None

                est_clean = (ch.estado_activo or ("BUENO" if sub_mod in ("TERCERO", "CONTROL") else "REGULAR")).strip().upper()
                if est_clean not in {"BUENO", "REGULAR", "MALO", "PARA BAJA", "BAJA"}:
                    item_errors.append(f"Estado inválido: '{ch.estado_activo}'")

                serie_val = (ch.numero_serie or "").strip() or None
                serie_norm = _norm_lookup(serie_val)
                advertencia = None
                if len(serie_norm) >= 3 and serie_norm not in INVALID_SERIES and serie_norm in serial_index:
                    hits = serial_index[serie_norm][:3]
                    advertencia = f"Posible duplicado: serie '{serie_val}' ya existe en {', '.join(hits)}"

                if item_errors:
                    con_errores += 1
                    preview_items.append({
                        "index": idx,
                        "uid": ch.uid,
                        "origen_tabla": f"NUEVO_{sub_mod}",
                        "sub_modulo": sub_mod,
                        "cod_patrimonial": "POR ASIGNAR",
                        "denominacion": denom or "—",
                        "status": "ERROR",
                        "error": "; ".join(item_errors),
                        "cambios_campo": [],
                    })
                    continue

                nuevos_registros += 1
                cat_info = cat_by_id[resolved_cat]
                obs_val = (ch.observaciones or "").strip() or None
                esp_val = (ch.caracteristicas_accesorios or "").strip() or None
                marca_val = (ch.marca or "").strip() or None
                modelo_val = (ch.modelo or "").strip() or None
                color_val = (ch.color or "").strip() or None
                placa_val = (ch.placa or "").strip().upper() or None

                cambios_campo = [
                    {"campo": "sub_modulo", "label": "Tipo Alta", "antes": "—", "despues": sub_mod},
                    {"campo": "cod_categoria", "label": "Categoría", "antes": "—", "despues": f"{cat_info['categoria']} — {cat_info['subcategoria']}"},
                    {"campo": "id_sucursal", "label": "Sucursal", "antes": "—", "despues": suc_by_id.get(resolved_suc, "—")},
                    {"campo": "puesto", "label": "Unidad / Puesto", "antes": "—", "despues": _puesto_label(resolved_pid, resolved_u)},
                    {"campo": "estado_activo", "label": "Estado", "antes": "—", "despues": est_clean},
                ]
                if resolved_cod_pers:
                    cambios_campo.append({"campo": "cod_personal", "label": "Responsable", "antes": "—", "despues": pers_by_cod.get(resolved_cod_pers, resolved_cod_pers)})
                elif propietario_val:
                    cambios_campo.append({"campo": "propietario_manual", "label": "Propietario", "antes": "—", "despues": propietario_val})
                for f_lbl, f_v in (("Marca", marca_val), ("Modelo", modelo_val), ("N° Serie", serie_val), ("Color", color_val), ("Placa", placa_val), ("Observaciones", obs_val)):
                    if f_v:
                        cambios_campo.append({"campo": f_lbl.lower(), "label": f_lbl, "antes": "—", "despues": f_v})
                if esp_val:
                    cambios_campo.append({
                        "campo": "caracteristicas_accesorios",
                        "label": "Especificaciones / Accesorios",
                        "antes": "—",
                        "despues": esp_val,
                    })

                preview_items.append({
                    "index": idx,
                    "uid": ch.uid,
                    "origen_tabla": f"NUEVO_{sub_mod}",
                    "sub_modulo": sub_mod,
                    "cod_patrimonial": "POR ASIGNAR",
                    "denominacion": denom,
                    "status": "NUEVO",
                    "advertencia": advertencia,
                    "cambios_campo": cambios_campo,
                })

                if not payload.preview:
                    ops_to_apply.append({
                        "target_tipo": "NUEVO_REGULARIZACION",
                        "sub_modulo": sub_mod,
                        "cod_categoria": resolved_cat,
                        "placa": placa_val,
                        "campo_nuevo": {"verificado": bool(ch.verificado), "observaciones": (ch.observaciones_inventario or "").strip()},
                        "insert_data": {
                            "sub_modulo": sub_mod,
                            "estado_regularizacion": "PENDIENTE",
                            "cod_categoria": resolved_cat,
                            "denominacion": denom,
                            "color": color_val,
                            "marca": marca_val,
                            "modelo": modelo_val,
                            "numero_serie": serie_val,
                            "id_sucursal": resolved_suc,
                            "localidad": suc_loc_by_id.get(resolved_suc),
                            "unidad": resolved_u,
                            "puesto_id": resolved_pid,
                            "cod_personal": resolved_cod_pers,
                            "propietario_manual": propietario_val,
                            "estado_activo": est_clean,
                            "observaciones": obs_val,
                            "caracteristicas_accesorios": esp_val,
                            "origen_datos": "PORTAL_CAMPO",
                            "archivo_origen": (payload.archivo_origen or "portal_inventario.json")[:200],
                        },
                    })
                continue

            # Flujo existente: MODIFICACION sobre bien existente
            origen_hint = (ch.origen_tabla or "").strip().upper()
            target_tipo = None
            curr = None

            if origen_hint == "REGULARIZACION" or (ch.id_regularizacion is not None and ch.id_regularizacion in reg_by_id):
                if ch.id_regularizacion is not None and ch.id_regularizacion in reg_by_id:
                    curr = reg_by_id[ch.id_regularizacion]
                    target_tipo = "REGULARIZACION"
                elif cod and cod in reg_by_cod:
                    curr = reg_by_cod[cod]
                    target_tipo = "REGULARIZACION"
            elif cod and cod in act_by_cod:
                curr = act_by_cod[cod]
                target_tipo = "ACTIVO"
            elif cod and cod in reg_by_cod:
                curr = reg_by_cod[cod]
                target_tipo = "REGULARIZACION"

            if not curr:
                no_encontrados += 1
                preview_items.append({
                    "index": idx,
                    "uid": ch.uid,
                    "cod_patrimonial": cod or str(ch.id_regularizacion or ""),
                    "denominacion": ch.denominacion or "—",
                    "origen_tabla": origen_hint or "DESCONOCIDO",
                    "status": "NO_ENCONTRADO",
                    "error": "No se encontró el bien en Activos Fijos ni en Regularización activa.",
                    "cambios_campo": [],
                })
                continue

            item_errors = []
            db_updates: Dict[str, Any] = {}
            modified_set = set(ch.campos_modificados) if ch.campos_modificados is not None else None
            ficha_identificada = (
                target_tipo == "REGULARIZACION" and origen_hint == "REGULARIZACION"
                and ch.id_regularizacion == curr.get("id_regularizacion")
                and ch.uid == f"REG:{ch.id_regularizacion}"
            )
            codigo_vigente = str(curr.get("cod_patrimonial") or "").strip()
            alias_control = (
                ficha_identificada and curr.get("sub_modulo") == "CONTROL"
                and re.fullmatch(r"CON-\d{5,}", codigo_vigente)
                and bool(cod) and cod == str(curr.get("cod_patrimonial_anterior") or "").strip()
            )
            if cod and cod != codigo_vigente and not alias_control:
                item_errors.append("El código patrimonial no coincide con el registro indicado.")
            reclasificar_control = solicita_control and curr.get("sub_modulo") == "SOBRANTE"
            if solicita_control and (
                not ficha_identificada or not cod or curr.get("estado_regularizacion") in {"DESCARTADO", "INCORPORADO"}
                or not (reclasificar_control or alias_control)
            ):
                item_errors.append("Solo se pueden pasar a Control sobrantes vigentes identificados por ficha y código.")

            def _should_check(field_aliases: tuple[str, ...]) -> bool:
                if modified_set is not None:
                    return any(a in modified_set for a in field_aliases)
                return any(getattr(ch, a, None) is not None for a in field_aliases if hasattr(ch, a))

            campo_uid = f"ACTIVO:{curr['cod_patrimonial']}" if target_tipo == "ACTIVO" else f"REG:{curr['id_regularizacion']}"
            campo_anterior = campo_by_uid.get(campo_uid)
            campo_updates = {}
            if _should_check(("verificado",)) and ch.verificado is not None:
                if ch.verificado != (campo_anterior or {}).get("verificado", False):
                    campo_updates["verificado"] = ch.verificado
            observacion_vigente = (campo_anterior or {}).get("observaciones", curr.get("observaciones") or "")
            observacion_campo = ch.observaciones_inventario if _should_check(("observaciones_inventario",)) else None
            if observacion_campo is None and target_tipo == "ACTIVO" and _should_check(("observaciones",)):
                observacion_campo = ch.observaciones
            if observacion_campo is not None and observacion_campo.strip() != (observacion_vigente or ""):
                campo_updates["observaciones"] = observacion_campo.strip()

            # Sucursal
            eff_suc_id = curr.get("id_sucursal")
            if _should_check(("id_sucursal", "sucursal")):
                resolved_suc = None
                if ch.id_sucursal is not None and int(ch.id_sucursal) in suc_by_id:
                    resolved_suc = int(ch.id_sucursal)
                elif ch.sucursal and _norm_lookup(ch.sucursal) in suc_by_name:
                    resolved_suc = suc_by_name[_norm_lookup(ch.sucursal)]
                elif ch.id_sucursal is not None or ch.sucursal:
                    item_errors.append(f"Sucursal no reconocida: '{ch.sucursal or ch.id_sucursal}'")
                if resolved_suc is not None and resolved_suc != curr.get("id_sucursal"):
                    db_updates["id_sucursal"] = resolved_suc
                    eff_suc_id = resolved_suc

            target_ctx = "SEDE_CENTRAL" if eff_suc_id == 1 else "UNIDAD_OPERATIVA"

            # Unidad Orgánica y Puesto
            unidad_propuesta = ch.unidad.strip().upper() if isinstance(ch.unidad, str) and ch.unidad.strip() else None
            puesto_check = _should_check(("puesto_id", "puesto", "unidad"))
            if puesto_check:
                resolved_pid = _resolve_puesto_id(ch.puesto_id, ch.puesto, target_ctx, unidad_propuesta or curr.get("unidad"), item_errors)
                if resolved_pid is not None:
                    p_info = pst_by_id[resolved_pid]
                    if unidad_propuesta and _norm_lookup(unidad_propuesta) != _norm_lookup(p_info["departamento"]):
                        item_errors.append(f"La unidad '{unidad_propuesta}' no corresponde al puesto seleccionado ('{p_info['departamento']}').")
                    if resolved_pid != curr.get("puesto_id"):
                        db_updates["puesto_id"] = resolved_pid
                    resolved_u = unidad_propuesta or p_info["departamento"]
                    if resolved_u and resolved_u != (curr.get("unidad") or ""):
                        db_updates["unidad"] = resolved_u
                elif ch.puesto == "" or (ch.puesto_id is None and "id_sucursal" in db_updates and curr.get("puesto_id")):
                    curr_p_info = pst_by_id.get(curr.get("puesto_id"))
                    if curr_p_info and curr_p_info["tipo_contexto"] != target_ctx:
                        db_updates["puesto_id"] = None
                        db_updates["unidad"] = unidad_propuesta
                elif unidad_propuesta:
                    if unidad_propuesta != (curr.get("unidad") or ""):
                        db_updates["unidad"] = unidad_propuesta

            # Responsable
            if _should_check(("cod_personal", "responsable")):
                r_norm = _norm_lookup(ch.responsable)
                if (ch.cod_personal is None or ch.cod_personal == "") and r_norm in ("", "SIN ASIGNAR", "-"):
                    if curr.get("cod_personal") is not None:
                        db_updates["cod_personal"] = None
                else:
                    cp = _resolve_personal_cod(ch.cod_personal, ch.responsable, item_errors, allow_unmatched=False)
                    if cp and cp != (curr.get("cod_personal") or ""):
                        db_updates["cod_personal"] = cp

            # La ficha de faltante pertenece al activo patrimonial, aunque el estado ya coincida.
            ficha_faltante = all_reg_by_cod.get(cod)
            faltante_action = None
            # Estado
            if _should_check(("estado_activo",)) and ch.estado_activo is not None:
                est_clean = ch.estado_activo.strip().upper()
                if est_clean not in ESTADOS_INVENTARIO:
                    item_errors.append(f"Estado inválido: '{ch.estado_activo}'")
                else:
                    if est_clean == "FALTANTE":
                        if target_tipo != "ACTIVO" or (ficha_faltante and (
                            ficha_faltante["sub_modulo"] != "FALTANTE" or ficha_faltante["estado_regularizacion"] == "INCORPORADO"
                        )):
                            item_errors.append("El código patrimonial tiene una ficha de Regularización incompatible con Faltantes.")
                        elif not ficha_faltante:
                            faltante_action = "REGISTRAR"
                        elif ficha_faltante["estado_regularizacion"] == "DESCARTADO":
                            faltante_action = "REABRIR"
                    elif target_tipo == "ACTIVO" and ficha_faltante and ficha_faltante["sub_modulo"] == "FALTANTE" and (
                        ficha_faltante["origen_datos"] == "PORTAL_CAMPO" and ficha_faltante["estado_regularizacion"] not in ("DESCARTADO", "INCORPORADO")
                    ):
                        faltante_action = "CERRAR"
                    if est_clean != (curr.get("estado_activo") or "").strip().upper():
                        db_updates["estado_activo"] = est_clean
                        if target_tipo == "ACTIVO" and est_clean != "FALTANTE":
                            db_updates["estado_regulatorio"] = 2 if est_clean in ("BAJA", "PARA BAJA") else 1

            # Observaciones / Características y campos descriptivos
            if target_tipo == "REGULARIZACION":
                if _should_check(("observaciones",)) and ch.observaciones is not None:
                    obs_c = ch.observaciones.strip()
                    if obs_c != (curr.get("observaciones") or "").strip():
                        db_updates["observaciones"] = obs_c
                if _should_check(("caracteristicas_accesorios",)) and ch.caracteristicas_accesorios is not None:
                    car_c = ch.caracteristicas_accesorios.strip()
                    if car_c != (curr.get("caracteristicas_accesorios") or "").strip():
                        db_updates["caracteristicas_accesorios"] = car_c
            else:
                if _should_check(("caracteristicas_accesorios",)):
                    new_esp = ch.caracteristicas_accesorios
                    if new_esp is not None:
                        esp_c = new_esp.strip()
                        if esp_c != (curr.get("caracteristicas_accesorios") or "").strip():
                            db_updates["caracteristicas_accesorios"] = esp_c

            for txt_f in ("marca", "modelo", "numero_serie", "color"):
                if _should_check((txt_f,)) and getattr(ch, txt_f) is not None:
                    val_c = getattr(ch, txt_f).strip()
                    if val_c != (curr.get(txt_f) or "").strip():
                        db_updates[txt_f] = val_c
            if "numero_serie" in db_updates:
                proposed_serial = _norm_lookup(db_updates["numero_serie"])
                other_records = [label for label in serial_index.get(proposed_serial, [])
                                 if not label.startswith(f"{curr['cod_patrimonial']} (")]
                if other_records:
                    item_errors.append(f"Número de serie ya asignado a {', '.join(other_records)}.")

            values_before = ch.valores_base or {}
            proposed = {**db_updates}
            if "verificado" in campo_updates:
                proposed["verificado"] = campo_updates["verificado"]
            saved = {**curr, "verificado": (campo_anterior or {}).get("verificado", False)}
            saved_position = pst_by_id.get(curr.get("puesto_id"))
            saved_context = "SEDE_CENTRAL" if curr.get("id_sucursal") == 1 else "UNIDAD_OPERATIVA"
            if saved_position and saved_position["tipo_contexto"] == saved_context:
                saved["unidad"] = saved_position["departamento"]

            def comparable(value):
                return str(value if value is not None else "").strip().casefold()

            for key, proposed_value in proposed.items():
                # Las observaciones de texto libre se registran como cambios, sin bloquear la conciliación.
                if key == "observaciones" or key not in values_before:
                    continue
                base_value = values_before[key]
                actual_value = saved.get(key)
                if comparable(actual_value) not in {comparable(base_value), comparable(proposed_value)}:
                    item_errors.append(f"Conflicto en {key}: base {base_value!r}, maestro {actual_value!r}, campo {proposed_value!r}.")

            if item_errors:
                con_errores += 1
                preview_items.append({
                    "index": idx,
                    "uid": ch.uid,
                    "origen_tabla": target_tipo,
                    "id_regularizacion": curr.get("id_regularizacion"),
                    "cod_patrimonial": curr.get("cod_patrimonial"),
                    "denominacion": curr.get("denominacion"),
                    "status": "ERROR",
                    "error": "; ".join(item_errors),
                    "cambios_campo": [],
                })
                continue

            # Construir Diff legible Antes -> Después
            cambios_campo = []
            if "id_sucursal" in db_updates:
                cambios_campo.append({
                    "campo": "id_sucursal",
                    "label": "Sucursal",
                    "antes": suc_by_id.get(curr.get("id_sucursal"), "—"),
                    "despues": suc_by_id.get(db_updates["id_sucursal"], "—"),
                })
            if "puesto_id" in db_updates or "unidad" in db_updates:
                cambios_campo.append({
                    "campo": "puesto",
                    "label": "Unidad / Puesto",
                    "antes": _puesto_label(curr.get("puesto_id"), curr.get("unidad")),
                    "despues": _puesto_label(
                        db_updates.get("puesto_id", curr.get("puesto_id")),
                        db_updates.get("unidad", curr.get("unidad")),
                    ),
                })
            if "cod_personal" in db_updates:
                cambios_campo.append({
                    "campo": "cod_personal",
                    "label": "Responsable",
                    "antes": pers_by_cod.get(str(curr.get("cod_personal") or ""), "Sin Asignar"),
                    "despues": pers_by_cod.get(str(db_updates["cod_personal"] or ""), "Sin Asignar"),
                })
            if "estado_activo" in db_updates:
                cambios_campo.append({
                    "campo": "estado_activo",
                    "label": "Estado",
                    "antes": curr.get("estado_activo") or "—",
                    "despues": db_updates["estado_activo"],
                })
            for f_key, f_lbl in (
                ("observaciones", "Observaciones"),
                ("caracteristicas_accesorios", "Especificaciones / Accesorios"),
                ("marca", "Marca"),
                ("modelo", "Modelo"),
                ("numero_serie", "N° Serie"),
                ("color", "Color"),
            ):
                if f_key in db_updates:
                    cambios_campo.append({
                        "campo": f_key,
                        "label": f_lbl,
                        "antes": curr.get(f_key) or "—",
                        "despues": db_updates[f_key] or "—",
                    })

            for f_key, f_lbl in (("verificado", "Verificado en campo"), ("observaciones", "Observaciones de inventario")):
                if f_key in campo_updates:
                    cambios_campo.append({"campo": f"campo_{f_key}", "label": f_lbl,
                        "antes": (campo_anterior or {}).get("verificado", False) if f_key == "verificado" else observacion_vigente,
                        "despues": campo_updates[f_key]})

            if faltante_action:
                cambios_campo.append({"campo": "ficha_faltante", "label": "Regularización · Faltantes",
                                      "antes": ficha_faltante["estado_regularizacion"] if ficha_faltante else "—",
                                      "despues": "CERRAR FICHA" if faltante_action == "CERRAR" else "PENDIENTE"})

            if reclasificar_control:
                cambios_campo.append({
                    "campo": "sub_modulo", "label": "Clasificación y código", "antes": f"SOBRANTE · {codigo_vigente}",
                    "despues": "CONTROL · Código CON al aprobar",
                })

            if not cambios_campo:
                sin_cambios += 1
                can_confirm = bool(payload.github_pending_path and idx < len(digests))
                if can_confirm:
                    already_current.append(digests[idx])
                preview_items.append({
                    "index": idx,
                    "uid": ch.uid,
                    "origen_tabla": target_tipo,
                    "id_regularizacion": curr.get("id_regularizacion"),
                    "cod_patrimonial": curr.get("cod_patrimonial"),
                    "denominacion": curr.get("denominacion"),
                    "status": "SIN_CAMBIOS",
                    "cambios_campo": [],
                    "confirmable": can_confirm,
                })
                continue

            con_cambios += 1
            preview_items.append({
                "index": idx,
                "uid": ch.uid,
                "origen_tabla": target_tipo,
                "id_regularizacion": curr.get("id_regularizacion"),
                "cod_patrimonial": curr.get("cod_patrimonial"),
                "denominacion": curr.get("denominacion"),
                "status": "CON_CAMBIOS",
                "cambios_campo": cambios_campo,
                "reclasificacion_control": reclasificar_control,
            })

            if not payload.preview:
                ops_to_apply.append({
                    "target_tipo": target_tipo,
                    "curr": curr,
                    "db_updates": db_updates,
                    "campo_uid": campo_uid,
                    "campo_anterior": campo_anterior,
                    "campo_updates": campo_updates,
                    "faltante_action": faltante_action,
                    "ficha_faltante": ficha_faltante,
                    "reclasificar_control": reclasificar_control,
                })

        if not payload.preview:
            total_ap = len(ops_to_apply)
            id_lote_creado = None
            codigo_lote = None
            backup_path = None
            publication = None
            controles = []

            if total_ap or already_current:
                from app.api.regularizacion import generar_codigo_regularizacion, _upsert_vehiculo_detalle

                suc_slug = re.sub(r"[^A-Z0-9]+", "_", (payload.sucursal_origen_paquete or "CAMPO").upper()).strip("_")[:14] or "CAMPO"
                codigo_lote = f"CAMPO_{suc_slug}_{datetime.now().strftime('%Y%m%d_%H%M%S_%f')}"
                repo_root_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
                backups_dir = os.path.join(repo_root_dir, "backend", "scripts", "backups", "lotes_campo")
                os.makedirs(backups_dir, exist_ok=True)
                backup_path = os.path.join(backups_dir, f"{codigo_lote}.json")

                lote_res = await db.execute(
                    text("""
                        INSERT INTO af.fct_lote_importacion (
                            codigo_lote, descripcion, archivo_origen, hoja_origen,
                            hash_archivo, usuario, fecha_carga, estado_lote,
                            total_filas, filas_observadas, ruta_respaldo_bd, observaciones
                        )
                        VALUES (
                            :cod, :desc, :arch, :hoja,
                            :hash, :usr, NOW(), 'ACTIVO',
                            :tot, :obs_cnt, :ruta, :obs
                        )
                        RETURNING id_lote
                    """),
                    {
                        "cod": codigo_lote,
                        "desc": f"Verificación de Campo ({payload.sucursal_origen_paquete or 'MULTISEDE'})",
                        "arch": (payload.archivo_origen or "portal_inventario.json")[:200],
                        "hoja": (payload.sucursal_origen_paquete or "CAMPO")[:80],
                        "hash": hash_paquete,
                        "usr": usuario,
                        "tot": total_ap + len(already_current),
                        "obs_cnt": con_errores + no_encontrados,
                        "ruta": backup_path,
                        "obs": motivo,
                    },
                )
                id_lote_creado = int(lote_res.scalar_one())
                snapshot_records = []

                for op in ops_to_apply:
                    t_tipo = op["target_tipo"]
                    if t_tipo == "NUEVO_REGULARIZACION":
                        ins = dict(op["insert_data"])
                        gen = await generar_codigo_regularizacion(op["sub_modulo"], op["cod_categoria"], db)
                        cod_gen = gen["codigo"]
                        ins["cod_patrimonial"] = cod_gen
                        ins["id_lote"] = id_lote_creado
                        cols_sql = ", ".join(ins.keys())
                        vals_sql = ", ".join(f":{k}" for k in ins.keys())
                        res_ins = await db.execute(
                            text(f"INSERT INTO af.fct_regularizacion ({cols_sql}) VALUES ({vals_sql}) RETURNING id_regularizacion"),
                            ins,
                        )
                        new_id = int(res_ins.scalar_one())
                        campo_nuevo = op.get("campo_nuevo") or {}
                        if campo_nuevo.get("verificado") or campo_nuevo.get("observaciones"):
                            campo_uid = f"REG:{new_id}"
                            await db.execute(text("""
                                INSERT INTO af.fct_verificacion_campo (uid, cod_patrimonial, verificado, observaciones)
                                VALUES (:uid, :cod, :verificado, :observaciones)
                            """), {"uid": campo_uid, "cod": cod_gen, **campo_nuevo})
                            snapshot_records.append({"operacion": "CAMPO", "tabla": "VERIFICACION_CAMPO",
                                                     "uid": campo_uid, "valores_anteriores": None})
                        if op.get("placa"):
                            await _upsert_vehiculo_detalle(db, cod_gen, {"placa": op["placa"]})
                        await _insert_campo_auditoria(
                            db, usuario, "af.fct_regularizacion", cod_gen,
                            "registro", None, f"{op['sub_modulo']}:{cod_gen}",
                            "IMPORTACION_CAMPO_ALTA", motivo, id_lote=id_lote_creado
                        )
                        snapshot_records.append({
                            "operacion": "ALTA",
                            "tabla": "REGULARIZACION",
                            "id_registro": new_id,
                            "cod_patrimonial": cod_gen,
                            "sub_modulo": op["sub_modulo"],
                            "valores_nuevos": ins,
                        })
                        creados_regularizacion += 1
                    elif t_tipo == "ELIMINAR_SOBRANTE":
                        curr_r = op["curr"]
                        # Se vuelve a proteger la operación en el SQL. No existe una
                        # ruta de eliminación para af.fct_registro_activos en este flujo.
                        veh_res = await db.execute(
                            text("SELECT * FROM af.fct_vehiculo_detalle WHERE cod_patrimonial = :cod"),
                            {"cod": curr_r.get("cod_patrimonial")},
                        )
                        vehiculo_previo = veh_res.mappings().first()
                        if vehiculo_previo:
                            await db.execute(
                                text("DELETE FROM af.fct_vehiculo_detalle WHERE cod_patrimonial = :cod"),
                                {"cod": curr_r.get("cod_patrimonial")},
                            )
                        del_res = await db.execute(
                            text("""
                                DELETE FROM af.fct_regularizacion
                                WHERE id_regularizacion = :id
                                  AND sub_modulo = 'SOBRANTE'
                                  AND estado_regularizacion <> 'INCORPORADO'
                                RETURNING *
                            """),
                            {"id": curr_r["id_regularizacion"]},
                        )
                        eliminado = del_res.mappings().first()
                        if not eliminado:
                            raise HTTPException(
                                status_code=409,
                                detail=f"El sobrante '{curr_r.get('cod_patrimonial')}' ya no está disponible para eliminar.",
                            )
                        eliminado_dict = dict(eliminado)
                        await _insert_campo_auditoria(
                            db, usuario, "af.fct_regularizacion", eliminado_dict.get("cod_patrimonial") or str(curr_r["id_regularizacion"]),
                            "registro", json.dumps(eliminado_dict, default=str), "ELIMINADO",
                            "IMPORTACION_CAMPO_ELIMINACION", motivo, id_lote=id_lote_creado
                        )
                        snapshot_records.append({
                            "operacion": "ELIMINACION",
                            "tabla": "REGULARIZACION",
                            "id_registro": eliminado_dict.get("id_regularizacion"),
                            "cod_patrimonial": eliminado_dict.get("cod_patrimonial"),
                            "valores_anteriores": eliminado_dict,
                            "vehiculo_detalle_anterior": dict(vehiculo_previo) if vehiculo_previo else None,
                        })
                        eliminados_sobrantes += 1
                    elif t_tipo == "ACTIVO":
                        curr_r = op["curr"]
                        upd_r = op["db_updates"]
                        if upd_r:
                            set_sql = ", ".join(f"{k} = :{k}" for k in upd_r.keys())
                            await db.execute(
                                text(f"UPDATE af.fct_registro_activos SET {set_sql} WHERE cod_patrimonial = :cod"),
                                {**upd_r, "cod": curr_r["cod_patrimonial"]},
                            )
                        for campo, n_val in upd_r.items():
                            await _insert_campo_auditoria(
                                db, usuario, "af.fct_registro_activos", curr_r["cod_patrimonial"],
                                campo, curr_r.get(campo), n_val, "IMPORTACION_CAMPO", motivo, id_lote=id_lote_creado
                            )
                        snapshot_records.append({
                            "operacion": "MODIFICACION",
                            "tabla": "ACTIVO",
                            "id_registro": curr_r["cod_patrimonial"],
                            "cod_patrimonial": curr_r.get("cod_patrimonial"),
                            "valores_anteriores": {k: curr_r.get(k) for k in upd_r.keys()},
                            "valores_nuevos": dict(upd_r),
                        })
                        aplicados_activos += 1
                    else:
                        curr_r = op["curr"]
                        upd_r = op["db_updates"]
                        if upd_r:
                            set_sql = ", ".join(f"{k} = :{k}" for k in upd_r.keys())
                            await db.execute(
                                text(f"UPDATE af.fct_regularizacion SET {set_sql} WHERE id_regularizacion = :id"),
                                {**upd_r, "id": curr_r["id_regularizacion"]},
                            )
                        for campo, n_val in upd_r.items():
                            await _insert_campo_auditoria(
                                db, usuario, "af.fct_regularizacion",
                                curr_r.get("cod_patrimonial") or str(curr_r["id_regularizacion"]),
                                campo, curr_r.get(campo), n_val, "IMPORTACION_CAMPO", motivo, id_lote=id_lote_creado
                            )
                        snapshot_records.append({
                            "operacion": "MODIFICACION",
                            "tabla": "REGULARIZACION",
                            "id_registro": curr_r["id_regularizacion"],
                            "cod_patrimonial": curr_r.get("cod_patrimonial"),
                            "valores_anteriores": {k: curr_r.get(k) for k in upd_r.keys()},
                            "valores_nuevos": dict(upd_r),
                        })
                        aplicados_regularizacion += 1

                    if action := op.get("faltante_action"):
                        notes = op.get("campo_updates", {}).get("observaciones", (op.get("campo_anterior") or {}).get("observaciones"))
                        snapshot_records.append(await _aplicar_faltante_campo(
                            db, action, op["curr"]["cod_patrimonial"], op["ficha_faltante"], usuario, motivo,
                            id_lote_creado, payload.archivo_origen or "portal_inventario.json", notes,
                        ))
                        faltantes_registrados += int(action != "CERRAR")
                        faltantes_cerrados += int(action == "CERRAR")

                    if op.get("campo_updates"):
                        previous = op.get("campo_anterior")
                        current_field = {"verificado": False, "observaciones": "", **(previous or {}), **op["campo_updates"]}
                        await db.execute(text("""
                            INSERT INTO af.fct_verificacion_campo (uid, cod_patrimonial, verificado, observaciones)
                            VALUES (:uid, :cod, :verificado, :observaciones)
                            ON CONFLICT (uid) DO UPDATE SET verificado=EXCLUDED.verificado,
                              observaciones=EXCLUDED.observaciones, actualizado_en=now()
                        """), {"uid": op["campo_uid"], "cod": op["curr"]["cod_patrimonial"],
                                "verificado": current_field["verificado"], "observaciones": current_field["observaciones"]})
                        for campo, nuevo in op["campo_updates"].items():
                            await _insert_campo_auditoria(
                                db, usuario, "af.fct_verificacion_campo", op["curr"]["cod_patrimonial"],
                                campo, (previous or {}).get(campo), nuevo, "IMPORTACION_CAMPO", motivo,
                                id_lote=id_lote_creado,
                            )
                        snapshot_records.append({"operacion": "CAMPO", "tabla": "VERIFICACION_CAMPO",
                                                 "uid": op["campo_uid"], "valores_anteriores": previous,
                                                 "valores_nuevos": dict(op["campo_updates"])})

                    if op.get("reclasificar_control"):
                        snapshot = await _asignar_codigo_control(
                            db, op["curr"]["id_regularizacion"], op["curr"], usuario, motivo, id_lote=id_lote_creado,
                        )
                        snapshot_records.append(snapshot)
                        controles.append({
                            "anterior": snapshot["valores_anteriores"]["cod_patrimonial"],
                            "nuevo": snapshot["valores_nuevos"]["cod_patrimonial"],
                        })

                with open(backup_path, "w", encoding="utf-8") as bf:
                    json.dump(
                        {
                            "codigo_lote": codigo_lote,
                            "usuario": usuario,
                            "motivo": motivo,
                            "fecha": datetime.now().isoformat(),
                            "registros": snapshot_records,
                            "acuses_campo": [*already_current, *(digests[r["index"]] for r in preview_items
                                             if r["index"] < len(digests) and r["status"] in {"CON_CAMBIOS", "NUEVO", "ELIMINACION"})],
                        },
                        bf,
                        ensure_ascii=False,
                        indent=2,
                        default=str,
                    )

                await db.commit()
                publication = await trigger_bg_sincronizar()
            else:
                await db.rollback()
            return {
                "preview": False,
                "status": "success",
                "id_lote": id_lote_creado,
                "codigo_lote": codigo_lote,
                "ruta_respaldo_bd": backup_path,
                "aplicados_activos": aplicados_activos,
                "aplicados_regularizacion": aplicados_regularizacion,
                "creados_regularizacion": creados_regularizacion,
                "eliminados_sobrantes": eliminados_sobrantes,
                "faltantes_registrados": faltantes_registrados,
                "faltantes_cerrados": faltantes_cerrados,
                "total_aplicados": total_ap,
                "reclasificaciones_control": controles,
                "confirmados_sin_cambios": len(already_current),
                "publicacion": publication,
                "omitidos": sin_cambios,
                "no_encontrados": no_encontrados,
                "errores": con_errores,
                "items": preview_items,
                "message": (
                    f"Se aplicaron {total_ap} registro(s) a la base de datos "
                    f"({aplicados_activos} Activos Fijos, {aplicados_regularizacion} Regularización, "
                    f"{creados_regularizacion} Altas nuevas, {eliminados_sobrantes} Sobrante(s) eliminado(s)). "
                    f"Faltantes registrados: {faltantes_registrados}. Faltantes cerrados: {faltantes_cerrados}. "
                    + (f"{len(already_current)} registro(s) ya coincidían con el inventario. " if already_current else "")
                    + (f"Lote: {codigo_lote}." if codigo_lote else "")
                ),
            }

        return {
            "preview": True,
            "status": "ok",
            "ya_aplicado": ya_aplicado,
            "lote_previo": lote_previo,
            "hash_paquete": hash_paquete,
            "total_recibidos": len(payload.cambios),
            "con_cambios": con_cambios,
            "nuevos_registros": nuevos_registros,
            "sin_cambios": sin_cambios,
            "no_encontrados": no_encontrados,
            "con_errores": con_errores,
            "items": preview_items,
        }
    except HTTPException:
        raise
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=500, detail=f"Error al procesar cambios de campo: {str(e)}")


class DescargarPendienteGithubRequest(BaseModel):
    path: str
    download_url: Optional[str] = None


class RechazarEnvioCampoRequest(BaseModel):
    path: str
    sha: str = Field(pattern=r"^[0-9a-f]{40}$")
    huellas: List[str] = Field(min_length=1)
    motivo: str = Field(min_length=1, max_length=400)


_CAMPO_REMOTE = "https://api.github.com/repos/epspatrimonio/ACTIVOS-FIJOS/contents/INVENTARIO/pendientes?ref=main"
_CAMPO_RAW = "https://raw.githubusercontent.com/epspatrimonio/ACTIVOS-FIJOS/main/INVENTARIO/pendientes/"
_CAMPO_FILE = re.compile(r"[A-Za-z0-9_.-]+\.json", re.IGNORECASE)


def _http_campo(url):
    import urllib.request

    request = urllib.request.Request(url, headers={"Cache-Control": "no-cache", "User-Agent": "EPS-ActivosFijos-App"})
    with urllib.request.urlopen(request, timeout=8) as response:
        return response.read()


def _blob_campo(raw):
    return hashlib.sha1(f"blob {len(raw)}\0".encode() + raw).hexdigest()


def _envio_campo(nombre, directorio, sha=None, remoto=True):
    local = directorio / nombre
    raw = local.read_bytes() if local.is_file() else None
    if remoto and (not sha or raw is None or _blob_campo(raw) != sha):
        try:
            raw = _http_campo(_CAMPO_RAW + nombre)
        except OSError:
            if raw is None or sha:
                raise
    if raw is None:
        raise FileNotFoundError(nombre)
    if sha and _blob_campo(raw) != sha:
        raise ValueError("La revisión del envío cambió. Actualiza la bandeja.")
    parsed = json.loads(raw.decode("utf-8-sig"))
    if isinstance(parsed, list):
        parsed = {"cambios": parsed}
    changes = parsed.get("cambios") if isinstance(parsed, dict) else None
    if not isinstance(changes, list) or not changes or not all(isinstance(change, dict) for change in changes):
        raise ValueError("El envío no tiene registros válidos.")
    return parsed, _blob_campo(raw)


def _cambios_pendientes_campo(paquete, nombre, sha, acuses):
    if acuses["paquetes"].get(nombre) == sha:
        return []
    return [item for item in paquete["cambios"] if _huella_cambio_campo(item) not in acuses["operaciones"]]


def _nombre_envio_campo(path):
    name = path.rsplit("/", 1)[-1]
    if not _CAMPO_FILE.fullmatch(name) or path != f"INVENTARIO/pendientes/{name}":
        raise HTTPException(status_code=400, detail="Identificador de envío inválido.")
    return name


@router.get("/inventario/pendientes-github", tags=["Inventario Físico"])
async def listar_pendientes_github_campo(
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    from urllib.error import HTTPError

    root = Path(__file__).resolve().parents[3]
    directory = root / "INVENTARIO" / "pendientes"
    receipts = await _acuses_campo(db, root)
    files = {}
    message = ""
    try:
        listing = json.loads(await asyncio.to_thread(_http_campo, _CAMPO_REMOTE))
        if not isinstance(listing, list):
            raise ValueError("Respuesta de GitHub inválida")
        files = {entry["name"]: entry.get("sha") for entry in listing
                 if entry.get("type") == "file" and _CAMPO_FILE.fullmatch(entry.get("name", ""))}
    except (OSError, ValueError) as error:
        if not isinstance(error, HTTPError) or error.code != 404:
            message = "GitHub no está disponible. Se muestran las copias locales pendientes."
            files = {file.name: None for file in directory.glob("*.json") if _CAMPO_FILE.fullmatch(file.name)}

    limit = asyncio.Semaphore(6)

    async def inspect_file(name, sha):
        if sha and receipts["paquetes"].get(name) == sha:
            return None
        item = {"nombre": name, "path": f"INVENTARIO/pendientes/{name}", "sha": sha,
                "origen": "GITHUB" if sha else "LOCAL"}
        try:
            async with limit:
                package, blob = await asyncio.to_thread(_envio_campo, name, directory, sha, bool(sha))
        except (OSError, ValueError):
            return {**item, "error": "No se pudo verificar este envío. Actualiza la bandeja para reintentar."}
        changes = _cambios_pendientes_campo(package, name, blob, receipts)
        if not changes:
            return None
        return {**item, "sucursal": package.get("sucursal_origen_paquete"), "fecha_envio": package.get("generado_en"),
                "nota": package.get("nota_envio"), "registros": len(changes)}

    items = await asyncio.gather(*(inspect_file(name, sha) for name, sha in files.items()))
    items = sorted((item for item in items if item), key=lambda item: item.get("fecha_envio") or "", reverse=True)
    return {"status": "offline" if message else "ok", "message": message, "items": items}


@router.post("/inventario/pendientes-github/descargar", tags=["Inventario Físico"])
async def descargar_pendiente_github_campo(
    payload: DescargarPendienteGithubRequest,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    root = Path(__file__).resolve().parents[3]
    name = _nombre_envio_campo(payload.path)
    try:
        package, sha = await asyncio.to_thread(_envio_campo, name, root / "INVENTARIO" / "pendientes")
    except OSError:
        raise HTTPException(status_code=404, detail="El envío ya no está disponible. Actualiza la bandeja.")
    except ValueError:
        raise HTTPException(status_code=422, detail="El contenido del envío no es válido.")
    receipts = await _acuses_campo(db, root)
    pending = _cambios_pendientes_campo(package, name, sha, receipts)
    return {"nombre": name, "path": payload.path, "sha": sha,
            "huellas": [_huella_cambio_campo(change) for change in pending],
            "data": {**package, "cambios": pending}}


@router.post("/inventario/pendientes-github/rechazar", tags=["Inventario Físico"])
async def rechazar_envio_campo(
    payload: RechazarEnvioCampoRequest,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    name = _nombre_envio_campo(payload.path)
    reason = payload.motivo.strip()
    if not reason:
        raise HTTPException(status_code=422, detail="Indica el motivo del rechazo.")
    root = Path(__file__).resolve().parents[3]
    try:
        package, sha = await asyncio.to_thread(_envio_campo, name, root / "INVENTARIO" / "pendientes", payload.sha)
    except (ValueError, OSError):
        raise HTTPException(status_code=409, detail="El envío cambió o dejó de estar disponible. Actualiza la bandeja.")
    selected = set(payload.huellas)
    entries = {_huella_cambio_campo(change): change for change in package["cambios"]}
    if not selected <= entries.keys():
        raise HTTPException(status_code=409, detail="La selección ya no coincide con el envío revisado.")

    await db.execute(text("SET LOCAL lock_timeout = '8s'"))
    await db.execute(text("LOCK TABLE af.fct_lote_importacion IN SHARE ROW EXCLUSIVE MODE"))
    receipts = await _acuses_campo(db, root)
    if receipts["paquetes"].get(name) == sha or any(
        receipts["operaciones"].get(key, {}).get("estado") == "SINCRONIZADO" for key in selected
    ):
        raise HTTPException(status_code=409, detail="La selección contiene cambios que ya se aplicaron. Actualiza la bandeja.")
    username = current_user.get("email") or current_user.get("sub") or "SISTEMA"
    count = 0
    for key in sorted(selected):
        entry = entries[key]
        result = await db.execute(text("""
            INSERT INTO af.fct_rechazo_campo (huella, archivo_origen, cod_patrimonial, motivo, usuario)
            VALUES (:huella, :archivo, :codigo, :motivo, :usuario)
            ON CONFLICT (huella) DO NOTHING RETURNING huella
        """), {"huella": key, "archivo": name, "codigo": entry.get("cod_patrimonial") or entry.get("uid"),
                "motivo": reason, "usuario": username})
        if result.scalar_one_or_none():
            count += 1
    await db.commit()
    if count:
        asyncio.create_task(trigger_bg_sincronizar())
    return {"rechazados": count}


@router.get("/inventario/rechazos-campo", tags=["Inventario Físico"])
async def listar_rechazos_campo(
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    result = await db.execute(text("""
        SELECT huella, archivo_origen, cod_patrimonial, motivo, usuario, fecha_rechazo
        FROM af.fct_rechazo_campo
        WHERE retirado_historial_en IS NULL
        ORDER BY fecha_rechazo DESC LIMIT 100
    """))
    return [dict(row) for row in result.mappings()]


@router.get("/inventario/lotes-campo", tags=["Inventario Físico"])
async def listar_lotes_campo(
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """Lista los lotes aplicados desde el módulo de verificación de campo para auditoría y reversión."""
    res = await db.execute(text("""
        SELECT id_lote, codigo_lote, descripcion, archivo_origen, hoja_origen,
               usuario, fecha_carga, estado_lote, total_filas, filas_observadas,
               ruta_respaldo_bd, observaciones, revertido_at, revertido_por
        FROM af.fct_lote_importacion
        WHERE starts_with(codigo_lote, 'CAMPO_') AND retirado_historial_en IS NULL
        ORDER BY id_lote DESC
        LIMIT 50
    """))
    out = []
    for r in res.fetchall():
        d = dict(r._mapping)
        for k in ("fecha_carga", "revertido_at"):
            if d.get(k):
                d[k] = d[k].isoformat()
        out.append(d)
    return out


@router.post("/inventario/historial-campo/vaciar", tags=["Inventario Físico"])
async def vaciar_historial_campo(
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    usuario = current_user.get("email") or current_user.get("sub") or "SISTEMA"
    await db.execute(text("SET LOCAL lock_timeout = '8s'"))
    await db.execute(text("LOCK TABLE af.fct_lote_importacion, af.fct_rechazo_campo IN SHARE ROW EXCLUSIVE MODE"))
    lotes = await db.execute(text("""
        UPDATE af.fct_lote_importacion
        SET retirado_historial_en = CURRENT_TIMESTAMP, retirado_historial_por = :usuario
        WHERE starts_with(codigo_lote, 'CAMPO_') AND retirado_historial_en IS NULL
    """), {"usuario": usuario})
    rechazos = await db.execute(text("""
        UPDATE af.fct_rechazo_campo
        SET retirado_historial_en = CURRENT_TIMESTAMP, retirado_historial_por = :usuario
        WHERE retirado_historial_en IS NULL
    """), {"usuario": usuario})
    await db.commit()
    return {"lotes": lotes.rowcount, "rechazos": rechazos.rowcount}


@router.post("/inventario/lotes-campo/{id_lote}/revertir", tags=["Inventario Físico"])
async def revertir_lote_campo(
    id_lote: int,
    db: AsyncSession = Depends(get_db),
    current_user: dict = Depends(get_current_user),
):
    """
    Revierte completamente un lote de verificación de campo (CAMPO_*) restaurando cada registro
    de Activos Fijos o Regularización a sus valores anteriores exactos.
    """
    usuario = current_user.get("email") or current_user.get("sub") or "SISTEMA"
    await db.execute(text("SET LOCAL lock_timeout = '8s'"))
    await db.execute(text("LOCK TABLE af.fct_registro_activos, af.fct_regularizacion, "
                          "af.fct_verificacion_campo, af.fct_lote_importacion IN SHARE ROW EXCLUSIVE MODE"))
    lote_row = (
        await db.execute(
            text("SELECT * FROM af.fct_lote_importacion WHERE id_lote = :id AND codigo_lote LIKE 'CAMPO_%'"),
            {"id": id_lote},
        )
    ).fetchone()
    if not lote_row:
        raise HTTPException(status_code=404, detail="Lote de campo no encontrado.")
    if lote_row.estado_lote == "REVERTIDO":
        raise HTTPException(status_code=400, detail=f"El lote '{lote_row.codigo_lote}' ya fue revertido anteriormente.")

    restaurados_activos = 0
    restaurados_regularizacion = 0
    restaurados_control = 0
    eliminados_alta = 0
    restaurados_sobrantes_eliminados = 0
    INT_FIELDS = {"id_sucursal", "puesto_id", "estado_regulatorio", "id_lote"}

    def _cast_val(col: str, val: Any):
        if val is None or val == "":
            return None
        if col in INT_FIELDS:
            return int(val)
        return str(val)

    try:
        backup_file = lote_row.ruta_respaldo_bd
        if backup_file and os.path.exists(backup_file):
            with open(backup_file, "r", encoding="utf-8") as bf:
                snap = json.load(bf)
            for rec in snap.get("registros", []):
                if rec.get("operacion") == "RECLASIFICACION_CONTROL":
                    await _revertir_identidad_control(db, rec, usuario, f"Reversión lote {lote_row.codigo_lote}", id_lote)
                    restaurados_control += 1
                    continue
                if rec.get("faltante_campo"):
                    ficha_actual = (await db.execute(text("""
                        SELECT sub_modulo, estado_regularizacion, id_lote FROM af.fct_regularizacion
                        WHERE id_regularizacion = :id
                    """), {"id": rec["id_registro"]})).first()
                    expected = (rec.get("valores_nuevos") or {}).get("estado_regularizacion", "PENDIENTE")
                    if not ficha_actual or tuple(ficha_actual) != ("FALTANTE", expected, id_lote):
                        raise HTTPException(status_code=409, detail="La ficha de faltante cambió después de este lote.")
                if rec.get("operacion") == "CAMPO":
                    previous = rec.get("valores_anteriores")
                    if previous is None:
                        await db.execute(text("DELETE FROM af.fct_verificacion_campo WHERE uid = :uid"), {"uid": rec["uid"]})
                    else:
                        await db.execute(text("""
                            INSERT INTO af.fct_verificacion_campo (uid, cod_patrimonial, verificado, observaciones)
                            VALUES (:uid, :cod_patrimonial, :verificado, :observaciones)
                            ON CONFLICT (uid) DO UPDATE SET verificado=EXCLUDED.verificado,
                              observaciones=EXCLUDED.observaciones, actualizado_en=now()
                        """), previous)
                    continue
                if rec.get("operacion") == "ALTA":
                    reg_id = int(rec.get("id_registro"))
                    curr_reg = (
                        await db.execute(
                            text("SELECT cod_patrimonial, estado_regularizacion FROM af.fct_regularizacion WHERE id_regularizacion = :id"),
                            {"id": reg_id},
                        )
                    ).fetchone()
                    if curr_reg:
                        if curr_reg.estado_regularizacion == "INCORPORADO":
                            raise HTTPException(
                                status_code=400,
                                detail=f"No se puede revertir el alta '{curr_reg.cod_patrimonial}' porque ya fue incorporada a Activos Fijos.",
                            )
                        if rec.get("sub_modulo") != "FALTANTE":
                            await db.execute(
                                text("DELETE FROM af.fct_vehiculo_detalle WHERE cod_patrimonial = :cod"),
                                {"cod": curr_reg.cod_patrimonial},
                            )
                        await db.execute(
                            text("DELETE FROM af.fct_regularizacion WHERE id_regularizacion = :id"),
                            {"id": reg_id},
                        )
                        await _insert_campo_auditoria(
                            db, usuario, "af.fct_regularizacion", curr_reg.cod_patrimonial,
                            "registro", f"{rec.get('sub_modulo') or ''}:{curr_reg.cod_patrimonial}", "ELIMINADO",
                            "REVERSION_CAMPO", f"Reversión alta lote {lote_row.codigo_lote}", id_lote=id_lote
                        )
                        eliminados_alta += 1
                    continue

                if rec.get("operacion") == "ELIMINACION":
                    previo = rec.get("valores_anteriores") or {}
                    reg_id = previo.get("id_regularizacion") or rec.get("id_registro")
                    if not previo or not reg_id:
                        continue
                    existente = (
                        await db.execute(
                            text("SELECT id_regularizacion FROM af.fct_regularizacion WHERE id_regularizacion = :id"),
                            {"id": reg_id},
                        )
                    ).fetchone()
                    if existente:
                        continue

                    cols = list(previo.keys())
                    cols_sql = ", ".join(cols)
                    vals_sql = ", ".join(f":{col}" for col in cols)
                    await db.execute(
                        text(f"INSERT INTO af.fct_regularizacion ({cols_sql}) VALUES ({vals_sql})"),
                        previo,
                    )
                    vehiculo_previo = rec.get("vehiculo_detalle_anterior") or {}
                    if vehiculo_previo:
                        veh_cols = list(vehiculo_previo.keys())
                        veh_cols_sql = ", ".join(veh_cols)
                        veh_vals_sql = ", ".join(f":{col}" for col in veh_cols)
                        await db.execute(
                            text(
                                f"INSERT INTO af.fct_vehiculo_detalle ({veh_cols_sql}) VALUES ({veh_vals_sql}) "
                                "ON CONFLICT (cod_patrimonial) DO NOTHING"
                            ),
                            vehiculo_previo,
                        )
                    await _insert_campo_auditoria(
                        db, usuario, "af.fct_regularizacion", previo.get("cod_patrimonial") or str(reg_id),
                        "registro", "ELIMINADO", json.dumps(previo, default=str),
                        "REVERSION_CAMPO_ELIMINACION", f"Reversión eliminación lote {lote_row.codigo_lote}", id_lote=id_lote
                    )
                    restaurados_sobrantes_eliminados += 1
                    continue

                tabla = rec.get("tabla")
                val_ant = rec.get("valores_anteriores") or {}
                if not val_ant:
                    continue
                casted = {k: _cast_val(k, v) for k, v in val_ant.items()}
                set_sql = ", ".join(f"{k} = :{k}" for k in casted.keys())
                if tabla == "ACTIVO":
                    cod = str(rec.get("id_registro") or rec.get("cod_patrimonial"))
                    await db.execute(
                        text(f"UPDATE af.fct_registro_activos SET {set_sql} WHERE cod_patrimonial = :cod"),
                        {**casted, "cod": cod},
                    )
                    for campo, prev_v in casted.items():
                        await _insert_campo_auditoria(
                            db, usuario, "af.fct_registro_activos", cod,
                            campo, (rec.get("valores_nuevos") or {}).get(campo), prev_v,
                            "REVERSION_CAMPO", f"Reversión lote {lote_row.codigo_lote}", id_lote=id_lote
                        )
                    restaurados_activos += 1
                elif tabla == "REGULARIZACION":
                    reg_id = int(rec.get("id_registro"))
                    await db.execute(
                        text(f"UPDATE af.fct_regularizacion SET {set_sql} WHERE id_regularizacion = :id"),
                        {**casted, "id": reg_id},
                    )
                    for campo, prev_v in casted.items():
                        await _insert_campo_auditoria(
                            db, usuario, "af.fct_regularizacion",
                            rec.get("cod_patrimonial") or str(reg_id),
                            campo, (rec.get("valores_nuevos") or {}).get(campo), prev_v,
                            "REVERSION_CAMPO", f"Reversión lote {lote_row.codigo_lote}", id_lote=id_lote
                        )
                    restaurados_regularizacion += 1
        else:
            # La reclasificación requiere el respaldo para restaurar sus referencias.
            has_control = await db.execute(text("""
                SELECT 1 FROM af.fct_auditoria_campos
                WHERE id_lote = :id AND tabla_origen = 'af.fct_regularizacion'
                  AND campo_modificado = 'cod_patrimonial' LIMIT 1
            """), {"id": id_lote})
            if has_control.scalar_one_or_none() is not None:
                raise HTTPException(status_code=409, detail="El respaldo de la reclasificación a Control no está disponible.")
            # Fallback reconstruyendo desde af.fct_auditoria_campos
            aud_rows = (
                await db.execute(
                    text("""
                        SELECT tabla_origen, registro_id, campo_modificado, valor_anterior, valor_nuevo, tipo_modificacion
                        FROM af.fct_auditoria_campos
                        WHERE id_lote = :id AND tipo_modificacion IN ('IMPORTACION_CAMPO', 'IMPORTACION_CAMPO_ALTA')
                        ORDER BY id_auditoria DESC
                    """),
                    {"id": id_lote},
                )
            ).fetchall()
            grouped: Dict[tuple, Dict[str, Any]] = {}
            altas_cods: List[str] = []
            for a in aud_rows:
                if a.tipo_modificacion == "IMPORTACION_CAMPO_ALTA":
                    altas_cods.append(a.registro_id)
                else:
                    grouped.setdefault((a.tabla_origen, a.registro_id), {})[a.campo_modificado] = _cast_val(a.campo_modificado, a.valor_anterior)
            for cod_a in altas_cods:
                curr_reg = (
                    await db.execute(
                        text("SELECT id_regularizacion, estado_regularizacion FROM af.fct_regularizacion WHERE cod_patrimonial = :cod"),
                        {"cod": cod_a},
                    )
                ).fetchone()
                if curr_reg and curr_reg.estado_regularizacion != "INCORPORADO":
                    await db.execute(text("DELETE FROM af.fct_vehiculo_detalle WHERE cod_patrimonial = :cod"), {"cod": cod_a})
                    await db.execute(text("DELETE FROM af.fct_regularizacion WHERE id_regularizacion = :id"), {"id": curr_reg.id_regularizacion})
                    eliminados_alta += 1
            for (tbl, reg_key), vals in grouped.items():
                set_sql = ", ".join(f"{k} = :{k}" for k in vals.keys())
                if tbl == "af.fct_registro_activos":
                    await db.execute(
                        text(f"UPDATE af.fct_registro_activos SET {set_sql} WHERE cod_patrimonial = :cod"),
                        {**vals, "cod": reg_key},
                    )
                    restaurados_activos += 1
                elif tbl == "af.fct_regularizacion":
                    await db.execute(
                        text(f"UPDATE af.fct_regularizacion SET {set_sql} WHERE cod_patrimonial = :cod OR id_regularizacion::text = :cod"),
                        {**vals, "cod": reg_key},
                    )
                    restaurados_regularizacion += 1

        await db.execute(
            text("""
                UPDATE af.fct_lote_importacion
                SET estado_lote = 'REVERTIDO', revertido_at = NOW(), revertido_por = :usr
                WHERE id_lote = :id
            """),
            {"usr": usuario, "id": id_lote},
        )
        await db.commit()
        try:
            asyncio.create_task(trigger_bg_sincronizar())
        except Exception:
            pass

        return {
            "status": "success",
            "id_lote": id_lote,
            "codigo_lote": lote_row.codigo_lote,
            "restaurados_activos": restaurados_activos,
            "restaurados_regularizacion": restaurados_regularizacion,
            "restaurados_control": restaurados_control,
            "restaurados_sobrantes_eliminados": restaurados_sobrantes_eliminados,
            "eliminados_alta": eliminados_alta,
            "message": (
                f"Lote '{lote_row.codigo_lote}' revertido exitosamente "
                f"({restaurados_activos} Activos, {restaurados_regularizacion} Regularización restaurados, "
                f"{restaurados_sobrantes_eliminados} Sobrante(s) restaurado(s), {eliminados_alta} Altas eliminadas, "
                f"{restaurados_control} reclasificaciones a Control revertidas)."
            ),
        }
    except HTTPException:
        raise
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=500, detail=f"Error al revertir lote de campo: {str(e)}")
