// El puesto describe la ubicación física; OAD es la unidad responsable de la obra.
export function esObraEnCurso(item) {
  return String(item?.documento_tipo || '').trim().toUpperCase() === 'OBRA';
}

export function responsableVisible(item) {
  return esObraEnCurso(item) ? 'OAD' : (item?.responsable || 'Sin asignar');
}

export function custodioObra(item) {
  if (!esObraEnCurso(item)) return '';
  const value = String(item?.custodio || item?.responsable || '').trim();
  return value && !/^(sin asignar|oad)$/i.test(value) ? value : '';
}
