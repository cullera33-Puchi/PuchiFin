import * as XLSX from 'xlsx'
import { describe, expect, it } from 'vitest'
import { comprobarBaseDatos, datosIniciales } from '../datos/operaciones'
import { contieneIdentificativo } from '../lib/identificativos'
import { calcularResumen, periodoMes } from '../lib/resumen'
import type { BaseDatos } from '../lib/tipos'
import { escribirXlsx, generarExcelPrueba, NOMBRES_PRUEBA } from './excelPrueba'
import { confirmarImportacion, conceptoLimpio, deshacerImportacion, proponer, cuentaSugerida, type Propuesta } from './importar'
import { extraer, leerFecha, leerFichero, leerImporte } from './lector'
import { cuadrarCuenta } from '../lib/saldos'
import { claveComercio } from '../lib/conceptos'
import { marcarFuera } from '../datos/movimientos'

const EXCELS = generarExcelPrueba({ desde: '2026-10-01', hasta: '2026-11-30' })
const fichero = (parte: string) => escribirXlsx(EXCELS.find((e) => e.nombre.includes(parte))!.filas)

function importar(db: BaseDatos, parte: string, aceptarTodo = true): { db: BaseDatos; p: Propuesta } {
  const lectura = leerFichero(fichero(parte))
  const cuenta = parte === 'cuenta 2' ? db.cuentas[1] : cuentaSugerida(db, lectura)!
  const p = proponer(db, lectura, cuenta.id)
  const aceptadas = new Set(aceptarTodo ? p.nuevos.filter((m) => m.sugerencia).map((m) => m.id) : [])
  return { db: confirmarImportacion(db, p, { aceptadas }), p }
}

describe('lector', () => {
  it('lee fechas y importes en los formatos habituales', () => {
    expect(leerFecha('03/11/2026')).toBe('2026-11-03')
    expect(leerFecha('2026-11-03')).toBe('2026-11-03')
    expect(leerFecha(46329)).toBe('2026-11-03')
    expect(leerFecha('31/02/2026')).toBeNull()
    expect(leerImporte('-1.234,56 €')).toBe(-1234.56)
    expect(leerImporte('12,3')).toBe(12.3)
    expect(leerImporte(-45.2)).toBe(-45.2)
    expect(leerImporte('abc')).toBeNull()
  })

  it('reconoce el origen por las cabeceras y salta las filas de cabecera del banco', () => {
    const cuenta = leerFichero(fichero('cuenta principal'))
    expect(cuenta.plantilla.origen).toBe('bbva_cuenta')
    expect(cuenta.filas[0].numero).toBe(6) // la fila 5 es la cabecera, como en el Excel real
    expect(cuenta.filas.every((f) => f.saldo !== null)).toBe(true)
    expect(leerFichero(fichero('tarjeta')).plantilla.origen).toBe('bbva_tarjeta')
  })

  it('no lee las columnas que no están en la plantilla (el IBAN de la cabecera no aparece)', () => {
    const cuenta = leerFichero(fichero('cuenta principal'))
    expect(JSON.stringify(cuenta.filas)).not.toContain('ES91 2100')
  })

  it('rechaza un fichero que no es de BBVA', () => {
    expect(() => extraer([['Nombre', 'Apellidos'], ['a', 'b']])).toThrow(/No se reconoce/)
  })

  it('acepta CSV', () => {
    const csv = 'Fecha;Concepto;Importe\n03/11/2026;MERCADONA;-45,20\n'
    const libro = XLSX.read(csv, { type: 'string', FS: ';' })
    const filas = XLSX.utils.sheet_to_json<unknown[]>(libro.Sheets[libro.SheetNames[0]], { header: 1, raw: false })
    expect(extraer(filas).filas[0]).toMatchObject({ fecha_operacion: '2026-11-03', importe: -45.2 })
  })
})

describe('conceptoLimpio', () => {
  it('quita los números enmascarados y pone mayúscula por palabra', () => {
    expect(conceptoLimpio('LIQUIDACION TARJETA CREDITO ************1234')).toBe('Liquidacion Tarjeta Credito')
    expect(conceptoLimpio('COMPRA TARJ. **** **** **** 7890 MERCADONA')).toBe('Mercadona')
    expect(conceptoLimpio('TRANSFERENCIA DE Empresa NOMINA', ['Empresa'])).toBe('Transferencia de Empresa Nomina')
    expect(conceptoLimpio('NETFLIX')).toBe('Netflix')
    expect(conceptoLimpio('TARJETA ************1234 BOX FITNESS')).toBe('Tarjeta Box Fitness')
    expect(conceptoLimpio('PAGO XXXX 1234 TAXI')).toBe('Pago Taxi')
    expect(conceptoLimpio('ADEUDO A SU CARGO N ************4204 SPOTIFY AB')).toBe('Adeudo a Su Cargo Spotify Ab')
  })
})

describe('importación completa con los Excel de prueba', () => {
  let db = datosIniciales()
  db = { ...db, ajustes: { ...db.ajustes, alias_terceros: [{ alias: 'Empresa', patrones: [NOMBRES_PRUEBA.empresa] }, { alias: 'Familia', patrones: [NOMBRES_PRUEBA.familia] }, { alias: 'Otros', patrones: [] }] } }

  const tarjeta = importar(db, 'tarjeta')
  db = tarjeta.db
  const principal = importar(db, 'cuenta principal')
  db = principal.db
  const segunda = importar(db, 'cuenta 2')
  db = segunda.db

  it('entra todo lo que trae el fichero, sin fecha de inicio', () => {
    expect(db.movimientos.some((m) => m.fecha_operacion < '2026-10-01')).toBe(true)
    expect(tarjeta.p.nuevos.length).toBe(leerFichero(fichero('tarjeta')).filas.length)
  })

  it('no guarda ningún dato identificativo ni nombres sin alias', () => {
    expect(comprobarBaseDatos(db)).toEqual([])
    const textos = db.movimientos.flatMap((m) => [m.concepto_original, m.concepto_limpio])
    expect(textos.some(contieneIdentificativo)).toBe(false)
    const todo = textos.join(' | ')
    for (const prohibido of ['ACME', 'MARIA GARCIA', 'LAURA MARTINEZ', '12345678Z', 'ES12 0049', '4940 1912']) expect(todo).not.toContain(prohibido)
    expect(todo).toContain('Empresa')
    expect(todo).toContain('Familia')
  })

  it('conserva los dos cafés iguales del mismo día', () => {
    const claves = db.movimientos.filter((m) => m.ocurrencia === 2)
    expect(claves.length).toBeGreaterThanOrEqual(1)
  })

  it('reimportar el mismo fichero no añade nada', () => {
    const otra = proponer(db, leerFichero(fichero('tarjeta')), db.cuentas[2].id)
    expect(otra.nuevos).toHaveLength(0)
    expect(otra.duplicados).toBe(tarjeta.p.nuevos.length)
  })

  it('un fichero que se solapa solo añade lo que falta', () => {
    const filas = EXCELS.find((e) => e.nombre.includes('tarjeta'))!.filas
    const parcial = escribirXlsx(filas.slice(0, filas.length - 10)) // sin los 10 más antiguos
    const base = { ...datosIniciales(), ajustes: db.ajustes }
    const primero = confirmarImportacion(base, proponer(base, leerFichero(parcial), base.cuentas[2].id), { aceptadas: new Set() })
    const completo = proponer(primero, leerFichero(fichero('tarjeta')), primero.cuentas[2].id)
    expect(completo.nuevos.length).toBe(10)
  })

  it('el saldo de las dos cuentas cuadra con el del banco tras importar', () => {
    for (const c of db.cuentas.filter((x) => x.tipo === 'cuenta')) {
      const r = cuadrarCuenta(db.movimientos.filter((m) => m.cuenta_id === c.id))
      expect(r).toMatchObject({ conSaldo: true, cuadra: true, huecos: [], duplicados: [] })
    }
  })

  it('reimportar un tramo solapado de la cuenta no añade nada aunque cambien los alias', () => {
    const lectura = leerFichero(fichero('cuenta principal'))
    const tramo = { ...lectura, filas: lectura.filas.filter((f) => f.fecha_operacion >= '2026-10-20') }
    // Entre una importación y otra se cambia el alias de la empresa: el concepto limpio cambia, el saldo no
    const otrosAlias = { ...db, ajustes: { ...db.ajustes, alias_terceros: db.ajustes.alias_terceros.map((a) => (a.alias === 'Empresa' ? { ...a, alias: 'Trabajo' } : a)) } }
    const p = proponer(otrosAlias, tramo, db.cuentas[0].id)
    expect(p.nuevos).toHaveLength(0)
    expect(p.duplicados).toBe(tramo.filas.length)
    expect(p.repetidos).toHaveLength(tramo.filas.length)
  })

  it('reconoce la cuenta del fichero por los saldos aunque la última elegida sea otra', () => {
    const lectura = leerFichero(fichero('cuenta principal'))
    expect(cuentaSugerida(db, lectura, db.cuentas[1].id)!.id).toBe(db.cuentas[0].id)
    expect(cuentaSugerida(db, leerFichero(fichero('cuenta 2')), db.cuentas[0].id)!.id).toBe(db.cuentas[1].id)
    // Elegida a mano la cuenta equivocada: aviso en la revisión
    const p = proponer(db, lectura, db.cuentas[1].id)
    expect(p.avisos.some((a) => a.includes('parece de Cuenta principal'))).toBe(true)
  })

  it('la primera vez que se pega la segunda cuenta no se propone la principal, aunque fuera la última usada', () => {
    let base = { ...datosIniciales(), ajustes: db.ajustes }
    base = importar(base, 'cuenta principal').db
    const lectura = leerFichero(fichero('cuenta 2'))
    expect(cuentaSugerida(base, lectura, base.cuentas[0].id)!.id).toBe(base.cuentas[1].id)
    expect(proponer(base, lectura, base.cuentas[0].id).avisos.some((a) => a.includes('no encajan'))).toBe(true)
  })

  it('reconoce la cuenta cuando el fichero sigue donde acabó la importación anterior', () => {
    const lectura = leerFichero(fichero('cuenta 2'))
    const base = { ...datosIniciales(), ajustes: db.ajustes }
    const primera = { ...lectura, filas: lectura.filas.filter((f) => f.fecha_operacion < '2026-11-01') }
    const segunda = { ...lectura, filas: lectura.filas.filter((f) => f.fecha_operacion >= '2026-11-01') }
    const con = confirmarImportacion(base, proponer(base, primera, base.cuentas[1].id), { aceptadas: new Set() })
    expect(cuentaSugerida(con, segunda, con.cuentas[0].id)!.id).toBe(con.cuentas[1].id)
  })

  it('las filas pegadas dos veces en el mismo fichero se importan una sola vez', () => {
    const lectura = leerFichero(fichero('cuenta 2'))
    const base = { ...datosIniciales(), ajustes: db.ajustes }
    const doble = { ...lectura, filas: [...lectura.filas, ...lectura.filas.map((f) => ({ ...f, numero: f.numero + 1000 }))] }
    const p = proponer(base, doble, base.cuentas[1].id)
    const simple = proponer(base, lectura, base.cuentas[1].id)
    expect(p.nuevos).toHaveLength(simple.nuevos.length)
    const r = confirmarImportacion(base, p, { aceptadas: new Set() })
    expect(cuadrarCuenta(r.movimientos.filter((m) => m.cuenta_id === base.cuentas[1].id)).cuadra).toBe(true)
  })

  it('marca la liquidación de la tarjeta como traspaso y cuadra con el mes anterior', () => {
    const liq = db.movimientos.filter((m) => m.concepto_normalizado.startsWith('liquidacion tarjeta'))
    expect(liq.length).toBeGreaterThan(0)
    expect(liq.every((m) => m.tipo === 'traspaso_interno')).toBe(true)
    expect(principal.p.avisos.filter((a) => a.includes('no cuadra'))).toEqual([])
    expect(principal.p.avisos.some((a) => a.includes('cuadra con las compras de la tarjeta'))).toBe(true)
  })

  it('importando primero las cuentas y después la tarjeta, la liquidación se comprueba al importar la tarjeta', () => {
    let base = { ...datosIniciales(), ajustes: db.ajustes }
    base = importar(base, 'cuenta principal').db
    const sinTarjeta = proponer(base, leerFichero(fichero('cuenta principal')), base.cuentas[0].id)
    expect(sinTarjeta.nuevos).toHaveLength(0)
    const t = proponer(base, leerFichero(fichero('tarjeta')), base.cuentas[2].id)
    expect(t.avisos.some((a) => a.includes('cuadra con las compras de la tarjeta'))).toBe(true)
    expect(t.avisos.filter((a) => a.includes('no cuadra'))).toEqual([])
  })

  it('empareja los traspasos entre cuentas propias en los dos lados', () => {
    expect(segunda.p.traspasos.length).toBeGreaterThan(0)
    const traspasos = db.movimientos.filter((m) => m.concepto_normalizado.startsWith('traspaso'))
    expect(traspasos.every((m) => m.tipo === 'traspaso_interno')).toBe(true)
  })

  it('categoriza con las reglas de la app y no propone gastos de empleado ni reembolsos', () => {
    const nomina = db.movimientos.find((m) => m.concepto_normalizado.includes('nomina'))!
    expect(db.categorias.find((c) => c.id === nomina.categoria_id)?.nombre).toBe('Nómina')
    expect(nomina.tipo).toBe('normal')
    const sugeridos = [...tarjeta.p.nuevos, ...principal.p.nuevos].filter((m) => m.sugerencia?.tipo === 'gasto_empleado' || m.sugerencia?.tipo === 'reembolso_empresa')
    expect(sugeridos).toEqual([])
    expect(db.movimientos.some((m) => m.tipo === 'gasto_empleado' || m.tipo === 'reembolso_empresa')).toBe(false)
    const sinCategoria = db.movimientos.filter((m) => m.tipo === 'normal' && !m.categoria_id)
    expect(sinCategoria.length).toBeLessThan(db.movimientos.length * 0.15)
  })

  it('las sugerencias descartadas no cambian el tipo y debilitan la regla', () => {
    const base = { ...datosIniciales(), ajustes: db.ajustes }
    const lectura = leerFichero(fichero('cuenta principal'))
    const p = proponer(base, lectura, cuentaSugerida(base, lectura)!.id)
    const regla = base.reglas.find((r) => r.nombre === 'Pago a la familia')!
    const m = p.nuevos.find((x) => x.importe < 0 && x.tipo === 'normal')!
    m.sugerencia = { tipo: 'pago_deuda', motivo: 'Pago a la familia', regla_id: regla.id, confianza: 0.9 }
    const sinAceptar = confirmarImportacion(base, p, { aceptadas: new Set() })
    expect(sinAceptar.movimientos.find((x) => x.id === m.id)!.tipo).toBe('normal')
    expect(sinAceptar.reglas.find((r) => r.id === regla.id)!.descartes).toBe(1)
  })

  it('el resumen de noviembre sale coherente con lo importado (con la nómina del 30 de octubre)', () => {
    const r = calcularResumen(periodoMes('2026-11-01'), db.movimientos, db.categorias)
    expect(r.totales.ingresos).toBeGreaterThan(4000)
    expect(r.empleado.gastosNumero).toBe(0)
  })

  it('deshacer una importación la quita entera y devuelve los traspasos emparejados', () => {
    const imp = db.importaciones.find((i) => i.cuenta_id === db.cuentas[1].id)!
    const sin = deshacerImportacion(db, imp.id)
    expect(sin.movimientos.some((m) => m.importacion_id === imp.id)).toBe(false)
    expect(sin.importaciones.find((i) => i.id === imp.id)!.estado).toBe('deshecha')
    for (const { id, tipo } of imp.modificados) expect(sin.movimientos.find((m) => m.id === id)!.tipo).toBe(tipo)
    expect(() => deshacerImportacion(sin, imp.id)).toThrow(/ya está deshecha/)
  })

  it('no deja deshacer una importación si hay otra posterior de la misma cuenta con las mismas fechas', () => {
    const imp = db.importaciones.find((i) => i.cuenta_id === db.cuentas[1].id)!
    const otra = { ...imp, id: 'posterior', movimientos_nuevos: 0, modificados: [] }
    const con = { ...db, importaciones: [...db.importaciones, otra] }
    expect(() => deshacerImportacion(con, imp.id)).toThrow(/posterior/)
    expect(() => deshacerImportacion(con, 'posterior')).not.toThrow()
  })

  it('bloquea la importación si queda un dato identificativo', () => {
    const p = proponer(db, leerFichero(fichero('tarjeta')), db.cuentas[0].id) // otra cuenta: todo nuevo
    p.nuevos[0].concepto_original = 'PAGO ES91 2100 0418 4502 0005 1332'
    p.problemas.push({ fila: p.nuevos[0].fila, texto: `Fila ${p.nuevos[0].fila}: contiene un IBAN` })
    expect(() => confirmarImportacion(db, p, { aceptadas: new Set() })).toThrow(/bloqueada/)
  })
})

describe('lo que no cuenta, por comercio (v0.47.0)', () => {
  // La tarjeta en dos tandas: las compras más antiguas primero y el resto después
  const filas = EXCELS.find((e) => e.nombre.includes('tarjeta'))!.filas
  const cabecera = filas.findIndex((f) => Array.isArray(f) && f.includes('Concepto'))
  const datos = filas.slice(cabecera + 1)
  const mitad = Math.floor(datos.length / 2)
  // Las filas del Excel van de la más reciente a la más antigua
  const antiguas = escribirXlsx([...filas.slice(0, cabecera + 1), ...datos.slice(mitad)])
  const base = datosIniciales()
  const primero = confirmarImportacion(base, proponer(base, leerFichero(antiguas), base.cuentas[2].id), { aceptadas: new Set() })
  // El comercio que más se repite en la primera tanda
  const porClave = new Map<string, string[]>()
  for (const m of primero.movimientos) if (m.importe < 0) porClave.set(claveComercio(m.concepto_limpio), [...(porClave.get(claveComercio(m.concepto_limpio)) ?? []), m.id])
  const [clave, ids] = [...porClave.entries()].sort((a, b) => b[1].length - a[1].length)[0]
  const conClave = (p: Propuesta) => p.nuevos.filter((m) => claveComercio(m.concepto_limpio) === clave)

  it('si lo marcaste fuera más veces de las que lo dejaste contar, lo nuevo viene fuera y se puede devolver', () => {
    // Todo lo de ese comercio, fuera del extracto
    const marcado = marcarFuera(primero, ids, true)
    const p = proponer(marcado, leerFichero(fichero('tarjeta')), marcado.cuentas[2].id)
    const nuevos = conClave(p)
    expect(nuevos.length).toBeGreaterThan(0)
    for (const m of nuevos) expect(m.sugerencia).toMatchObject({ tipo: 'gasto_empleado', confianza: 0.9, motivo: `Lo has marcado ${ids.length} veces como que no cuenta` })
    // Aceptadas: fuera y protegidas de las reglas, como marcadas a mano. Una devuelta en la revisión sigue contando
    const [devuelto, ...resto] = nuevos
    const hecho = confirmarImportacion(marcado, p, { aceptadas: new Set(resto.map((m) => m.id)) })
    for (const m of resto) expect(hecho.movimientos.find((x) => x.id === m.id)).toMatchObject({ tipo: 'gasto_empleado', tipo_manual: true })
    expect(hecho.movimientos.find((x) => x.id === devuelto.id)!.tipo).toBe('normal')
  })

  it('con una sola vez, o si cuenta más veces de las que no, no se sugiere nada', () => {
    expect(ids.length).toBeGreaterThanOrEqual(3)
    const una = marcarFuera(primero, ids.slice(0, 1), true)
    expect(conClave(proponer(una, leerFichero(fichero('tarjeta')), una.cuentas[2].id)).every((m) => !m.sugerencia)).toBe(true)
    // Mitad o menos fuera: sigue contando
    const pocas = marcarFuera(primero, ids.slice(0, Math.floor(ids.length / 2)), true)
    expect(conClave(proponer(pocas, leerFichero(fichero('tarjeta')), pocas.cuentas[2].id)).every((m) => !m.sugerencia)).toBe(true)
  })
})
