import { ArrowLeftRight, Briefcase, CalendarArrowUp, CircleCheck, ClipboardPaste, CopyCheck, FileSpreadsheet, Landmark, ShieldAlert, Tag, Target } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Aviso, BarraNavegacion } from '../componentes/Encabezado'
import { Baldosa } from '../componentes/Icono'
import { Flotante, Interruptor, useInterfaz } from '../componentes/Interfaz'
import { ContenidoMovimiento, SelectorCategoria } from '../componentes/movimientos'
import { CuadreSaldo } from '../componentes/Saldo'
import { intentar, useDatos } from '../datos/ProveedorDatos'
import { obtenerDatos } from '../datos/almacen'
import { confirmarImportacion, cuentaSugerida, deshacerImportacion, proponer, type MovimientoPropuesto } from '../importacion/importar'
import { ErrorLectura, leerFichero, leerPortapapeles, type Lectura } from '../importacion/lector'
import { hacerCopia } from '../lib/copias'
import { formatearFecha, formatearImporte, plural } from '../lib/formato'
import { hoyIso, nombreMes, sumarMeses } from '../lib/fechas'
import { mesEfectivo, mesSiguiente } from '../lib/imputacion'
import { avisosPresupuesto } from '../lib/presupuesto'
import { registrar } from '../lib/registro'
import { cuadrarCuenta } from '../lib/saldos'
import { cuadrarLiquidaciones } from '../lib/tarjeta'
import { esPendiente } from '../importacion/pendientes'
import { NOMBRE_TIPO_MOVIMIENTO } from '../lib/tipos'

const CLAVE_CUENTA = 'puchifin-importar-cuenta-'

function Bloque({ titulo, icono, color, nota, children }: { titulo: string; icono: typeof Tag; color: string; nota?: string; children?: React.ReactNode }) {
  return (
    <section>
      <div className="mb-1.5 flex items-center gap-2 px-1">
        <Baldosa glifo={icono} color={color} tamano="sm" />
        <h3 className="text-[15px] font-semibold">{titulo}</h3>
      </div>
      {nota && <p className="mb-2 px-1 text-xs text-zinc-500">{nota}</p>}
      {children}
    </section>
  )
}

export function Importar() {
  const db = useDatos()
  const navegar = useNavigate()
  const { avisar, confirmar } = useInterfaz()
  const entrada = useRef<HTMLInputElement>(null)
  const [lectura, setLectura] = useState<Lectura | null>(null)
  const [cuentaId, setCuentaId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Sugerencias desactivadas, ligadas a la propuesta a la que pertenecen
  const [desactivadas, setDesactivadas] = useState<{ para: unknown; ids: Set<string> } | null>(null)
  const [categorias, setCategorias] = useState<Map<string, string | null>>(new Map())
  const [alMes, setAlMes] = useState<Map<string, boolean>>(new Map())
  const [pegando, setPegando] = useState(false)
  const [eligiendo, setEligiendo] = useState<MovimientoPropuesto | null>(null)
  const [verTodos, setVerTodos] = useState(false)
  const [verRepetidos, setVerRepetidos] = useState(false)
  const [hecha, setHecha] = useState<{ id: string; nuevos: number; cuenta_id: string } | null>(null)
  const [guardando, setGuardando] = useState(false)
  // Varios ficheros elegidos a la vez (v0.37.0): se revisan uno detrás de otro
  const [cola, setCola] = useState<{ pendientes: File[]; total: number }>({ pendientes: [], total: 0 })
  const quedan = cola.pendientes.length
  // Importaciones hechas en esta tanda de varios ficheros, para el resumen final (v0.38.0)
  const [lote, setLote] = useState<string[]>([])
  /** «2 de 3»: el fichero que se está viendo */
  const posicion = cola.total > 1 ? `${cola.total - quedan} de ${cola.total}` : ''

  // La propuesta se calcula con los datos del momento de leer el fichero o de cambiar de cuenta
  const [base, setBase] = useState(db)
  const calculo = useMemo(() => {
    if (!lectura || !cuentaId) return { propuesta: null, error: null }
    try {
      return { propuesta: proponer(base, lectura, cuentaId), error: null }
    } catch (e) {
      return { propuesta: null, error: (e as Error).message }
    }
  }, [lectura, cuentaId, base])
  const propuesta = calculo.propuesta
  // Saldo de la cuenta tal como quedará: lo guardado más lo nuevo
  const cuadre = useMemo(
    () => (propuesta ? cuadrarCuenta([...base.movimientos.filter((m) => m.cuenta_id === propuesta.cuenta_id), ...propuesta.nuevos]) : null),
    [propuesta, base],
  )
  // Al acabar una tanda de varios ficheros: lo importado entre todos (sin lo deshecho) y lo que queda sin categoría
  const resumenLote = useMemo(() => {
    if (!hecha || cola.total < 2 || cola.pendientes.length) return null
    const ids = new Set(db.importaciones.filter((i) => lote.includes(i.id) && i.estado === 'confirmada').map((i) => i.id))
    const movs = db.movimientos.filter((m) => m.importacion_id && ids.has(m.importacion_id))
    return { ficheros: ids.size, total: cola.total, movimientos: movs.length, pendientes: movs.filter(esPendiente).length }
  }, [hecha, cola, lote, db])
  const pendientesHecha = resumenLote ? resumenLote.pendientes : hecha ? db.movimientos.filter((m) => m.importacion_id === hecha.id && esPendiente(m)).length : 0
  const cuadreHecha = useMemo(() => (hecha ? cuadrarCuenta(db.movimientos.filter((m) => m.cuenta_id === hecha.cuenta_id)) : null), [hecha, db])
  // Presupuesto: categorías que pasan del 80 % o del 100 % en el mes en curso o el anterior, si la importación los toca
  const avisosHecha = useMemo(() => {
    if (!hecha) return []
    const hoy = hoyIso()
    const recientes = new Set([hoy.slice(0, 7), sumarMeses(`${hoy.slice(0, 7)}-01`, -1).slice(0, 7)])
    const meses = [...new Set(db.movimientos.filter((m) => m.importacion_id === hecha.id).map(mesEfectivo))].filter((m) => recientes.has(m)).sort()
    return avisosPresupuesto(db, meses, hoy)
  }, [hecha, db])
  // Por defecto, las sugerencias seguras (confianza 0,75 o más) vienen aceptadas y las dudosas no
  const rechazadas =
    desactivadas && desactivadas.para === propuesta
      ? desactivadas.ids
      : new Set((propuesta?.nuevos ?? []).filter((m) => m.sugerencia && m.sugerencia.confianza < 0.75).map((m) => m.id))
  const setRechazadas = (f: Set<string> | ((s: Set<string>) => Set<string>)) =>
    setDesactivadas({ para: propuesta, ids: typeof f === 'function' ? f(rechazadas) : f })

  const leer = (f: File) => cargar(async () => leerFichero(new Uint8Array(await f.arrayBuffer())))
  const sinCola = () => {
    setCola({ pendientes: [], total: 0 })
    setLote([])
  }
  /** Pasa al siguiente fichero de los elegidos; el que se estaba viendo se deja */
  const siguiente = () => {
    const [f, ...resto] = cola.pendientes
    if (!f) return
    setCola({ ...cola, pendientes: resto })
    return leer(f)
  }

  // Pegar: lo copiado en BBVA (fichero, tabla de la web o texto)
  const pegarDelPortapapeles = async () => {
    sinCola()
    try {
      if (!navigator.clipboard?.read) throw new Error('sin lectura')
      const items = await navigator.clipboard.read()
      for (const item of items) {
        const tipoArchivo = item.types.find((t) => /sheet|excel|octet-stream|csv/.test(t))
        if (tipoArchivo) return cargar(async () => leerPortapapeles({ archivo: await item.getType(tipoArchivo) }))
        if (item.types.includes('text/html')) {
          const html = await (await item.getType('text/html')).text()
          if (/<table[\s>]/i.test(html)) return cargar(() => leerPortapapeles({ html }))
        }
        if (item.types.includes('text/plain')) {
          const texto = await (await item.getType('text/plain')).text()
          return cargar(() => leerPortapapeles({ texto }))
        }
      }
      setError('Lo copiado no es un Excel ni una tabla de movimientos')
    } catch {
      // Safari puede no dejar leer el portapapeles desde un botón: se pega en la zona de pegado
      setPegando(true)
    }
  }

  const cargar = async (obtener: () => Promise<Lectura>) => {
    setError(null)
    setHecha(null)
    setPegando(false)
    try {
      const l = await obtener()
      let ultima: string | undefined
      try {
        ultima = localStorage.getItem(CLAVE_CUENTA + l.plantilla.origen) ?? undefined
      } catch {
        ultima = undefined
      }
      const sugerida = cuentaSugerida(db, l, ultima)
      setBase(db)
      setLectura(l)
      setCuentaId(sugerida?.id ?? null)
      setCategorias(new Map())
      setAlMes(new Map())
      setDesactivadas(null)
      registrar('info', 'Movimientos leídos', { origen: l.plantilla.origen, filas: l.filas.length, ilegibles: l.ilegibles.length, hoja: l.hoja })
    } catch (e) {
      const msg = e instanceof ErrorLectura ? e.message : 'No se ha podido leer lo copiado o el fichero'
      registrar('aviso', `Leer Excel: ${msg}`)
      setError(msg)
      setLectura(null)
    }
  }

  const cuentasPosibles = lectura ? db.cuentas.filter((c) => c.activa && c.tipo === lectura.plantilla.tipo_cuenta) : []
  const sugeridas = propuesta?.nuevos.filter((m) => m.sugerencia) ?? []
  const sinCategoria = propuesta?.nuevos.filter((m) => m.tipo === 'normal' && !(categorias.has(m.id) ? categorias.get(m.id) : m.categoria_id) && !(m.sugerencia && !rechazadas.has(m.id))) ?? []

  const importar = async () => {
    if (!propuesta) return
    setGuardando(true)
    setError(null)
    const t0 = performance.now()
    try {
      await hacerCopia('antes de importar')
      const aceptadas = new Set(sugeridas.filter((m) => !rechazadas.has(m.id)).map((m) => m.id))
      let id = ''
      const e = await intentar((d) => {
        const r = confirmarImportacion(d, propuesta, { aceptadas, categorias, mesSiguiente: alMes })
        id = r.importaciones[r.importaciones.length - 1].id
        return r
      })
      if (e) {
        setError(e)
        return
      }
      try {
        localStorage.setItem(CLAVE_CUENTA + propuesta.origen, propuesta.cuenta_id)
      } catch {
        // sin almacenamiento
      }
      registrar('info', 'Importación confirmada', {
        origen: propuesta.origen,
        nuevos: propuesta.nuevos.length,
        duplicados: propuesta.duplicados,
        sugerencias: aceptadas.size,
        noCuentan: sugeridas.filter((m) => aceptadas.has(m.id) && (m.sugerencia!.tipo === 'gasto_empleado' || m.sugerencia!.tipo === 'reembolso_empresa')).length,
        traspasos: propuesta.traspasos.length,
        cuadra: cuadre?.conSaldo ? cuadre.cuadra : null,
        // Liquidaciones de la tarjeta que no cuadran con sus compras, tras importar (v0.46.1)
        liquidacionesSinCuadrar: cuadrarLiquidaciones(obtenerDatos()).filter((l) => l.estado === 'no_cuadra').length,
        ms: Math.round(performance.now() - t0),
      })
      setHecha({ id, nuevos: propuesta.nuevos.length, cuenta_id: propuesta.cuenta_id })
      if (cola.total > 1) setLote((l) => [...l, id])
      setLectura(null)
    } finally {
      setGuardando(false)
    }
  }

  const deshacer = async () => {
    if (!hecha) return
    const ok = await confirmar({ titulo: 'Deshacer la importación', texto: `Se quitan ${hecha.nuevos === 1 ? 'el movimiento importado' : `los ${hecha.nuevos} movimientos importados`} y todo lo que dependía de ellos.`, aceptar: 'Deshacer', peligro: true })
    if (!ok) return
    const e = await intentar((d) => deshacerImportacion(d, hecha.id), 'Importación deshecha')
    if (e) setError(e)
    else {
      avisar('Importación deshecha')
      setHecha(null)
    }
  }

  return (
    <>
      <BarraNavegacion titulo="Importar" atras="Movimientos" destino="/movimientos" subtitulo="Excel de movimientos de BBVA, de cuenta o de tarjeta" />
      <input
        ref={entrada}
        type="file"
        accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv"
        multiple
        className="hidden"
        onChange={(e) => {
          const elegidos = [...(e.target.files ?? [])]
          e.target.value = ''
          if (!elegidos.length) return
          setCola({ pendientes: elegidos.slice(1), total: elegidos.length })
          setLote([])
          if (elegidos.length > 1) registrar('info', 'Varios ficheros elegidos para importar', { ficheros: elegidos.length })
          leer(elegidos[0])
        }}
      />

      {(error || calculo.error) && (
        <div className="mb-3">
          <Aviso>{error ?? calculo.error}</Aviso>
        </div>
      )}

      {hecha && (
        <div className="tarjeta space-y-3 text-center">
          <CircleCheck className="mx-auto size-12 text-[#34C759]" strokeWidth={1.5} />
          <p className="text-[17px] font-semibold">{plural(hecha.nuevos, 'movimiento importado', 'movimientos importados')}</p>
          {resumenLote && (
            <p className="rounded-xl bg-zinc-100 px-3 py-2 text-[13px] dark:bg-zinc-800" role="status">
              <span className="font-medium">Tanda terminada.</span> {resumenLote.ficheros === resumenLote.total ? `Los ${resumenLote.total} ficheros importados` : `${resumenLote.ficheros} de ${resumenLote.total} ficheros importados`}:{' '}
              {plural(resumenLote.movimientos, 'movimiento nuevo', 'movimientos nuevos')}
              {resumenLote.pendientes ? `, ${resumenLote.pendientes} sin categoría` : ', todos con categoría'}.
            </p>
          )}
          {cuadreHecha?.conSaldo && (
            <div className="text-left">
              <CuadreSaldo cuadre={cuadreHecha} />
            </div>
          )}
          {avisosHecha.length > 0 && (
            <Link to="/extracto/presupuesto" className="block rounded-xl bg-zinc-100 px-3 py-2 text-left dark:bg-zinc-800">
              <span className="flex items-center gap-1.5 text-[13px] font-medium text-[#C93400] dark:text-[#FF9F0A]">
                <Target className="size-4" strokeWidth={2} /> Presupuesto
              </span>
              {avisosHecha.map((a) => (
                <span key={`${a.mes}|${a.categoria.id}`} className="mt-0.5 block text-[13px]">
                  {a.categoria.nombre} ({nombreMes(`${a.mes}-01`).toLowerCase()}): {a.estado === 'superado' ? 'superado' : `camino de pasarse, cerrará en unos ${formatearImporte(a.cierre ?? a.gastado)}`},{' '}
                  {formatearImporte(a.gastado)} de {formatearImporte(a.presupuesto)}
                </span>
              ))}
            </Link>
          )}
          {quedan > 0 && (
            <button className="boton-primario w-full" onClick={siguiente}>
              Seguir con el siguiente ({cola.total - quedan + 1} de {cola.total})
            </button>
          )}
          {pendientesHecha > 0 && (
            <button className={quedan ? 'boton-secundario w-full' : 'boton-primario w-full'} onClick={() => navegar('/movimientos/categorizar')}>
              Categorizar {plural(pendientesHecha, 'pendiente', 'pendientes')}
            </button>
          )}
          <div className="flex flex-wrap justify-center gap-2">
            <button className={pendientesHecha > 0 || quedan ? 'boton-secundario' : 'boton-primario'} onClick={() => navegar('/movimientos')}>
              Ver movimientos
            </button>
            {!quedan && (
              <button className="boton-secundario" onClick={() => entrada.current?.click()}>
                Importar otro
              </button>
            )}
          </div>
          <button className="boton-texto text-red-600 dark:text-red-500" onClick={deshacer}>
            Deshacer esta importación
          </button>
        </div>
      )}

      {/* Un fichero de los elegidos no se pudo leer o se dejó: se sigue con los que quedan */}
      {!lectura && !hecha && quedan > 0 && (
        <div className="tarjeta mb-4 space-y-3 text-center">
          <p className="text-[15px]">{quedan === 1 ? 'Queda un fichero de los que elegiste.' : `Quedan ${quedan} ficheros de los que elegiste.`}</p>
          <div className="flex justify-center gap-2">
            <button className="boton-primario" onClick={siguiente}>
              Seguir con el siguiente ({cola.total - quedan + 1} de {cola.total})
            </button>
            <button className="boton-secundario" onClick={sinCola}>
              Dejarlo
            </button>
          </div>
        </div>
      )}

      {!lectura && !hecha && !quedan && (
        <div className="tarjeta space-y-4 text-center">
          <FileSpreadsheet className="mx-auto size-12 text-[#34C759]" strokeWidth={1.5} />
          <p className="text-[15px]">
            Descarga los Excel de movimientos en BBVA y elígelos desde Archivos, o copia uno y pégalo aquí. Puedes elegir varios a la vez (las dos cuentas y la tarjeta): la app
            reconoce de qué es cada uno y los revisas seguidos.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <button className="boton-primario" onClick={() => entrada.current?.click()}>
              <FileSpreadsheet className="size-4" strokeWidth={2} /> Elegir ficheros
            </button>
            <button className="boton-secundario" onClick={pegarDelPortapapeles}>
              <ClipboardPaste className="size-4" strokeWidth={2} /> Pegar
            </button>
          </div>
          {pegando && (
            <div
              contentEditable
              suppressContentEditableWarning
              role="textbox"
              aria-label="Zona de pegado"
              className="min-h-24 rounded-[10px] border-2 border-dashed border-marca-600 bg-marca-50/40 p-3 text-left text-sm text-zinc-500 outline-none dark:bg-marca-900/20"
              onPaste={(e) => {
                e.preventDefault()
                const dt = e.clipboardData
                const archivo = dt.files?.[0] ?? null
                const html = dt.getData('text/html')
                const texto = dt.getData('text/plain')
                cargar(() => leerPortapapeles({ archivo, html, texto }))
              }}
            >
              Mantén pulsado aquí y elige «Pegar».
            </div>
          )}
          <p className="text-xs text-zinc-500">
            El fichero se lee en el iPhone y no se guarda: solo los movimientos, ya sin números de cuenta, tarjetas ni nombres. ¿Sin ficheros todavía? Descarga los{' '}
            <Link to="/ajustes/herramientas/prueba" className="text-marca-700 underline dark:text-marca-500">
              Excel de prueba
            </Link>
            .
          </p>
        </div>
      )}

      {/* Sin cuenta a la que asignar el fichero (por ejemplo, ninguna tarjeta activa): se explica y se ofrece salida */}
      {lectura && !propuesta && !calculo.error && (
        <div className="tarjeta space-y-3 text-center">
          <FileSpreadsheet className="mx-auto size-12 text-zinc-400" strokeWidth={1.5} />
          <p className="font-semibold">{lectura.plantilla.nombre}</p>
          {cuentasPosibles.length ? (
            <label className="block text-left">
              <span className="etiqueta">¿De qué cuenta es?</span>
              <select className="campo" value="" onChange={(e) => setCuentaId(e.target.value || null)}>
                <option value="">Elige la cuenta</option>
                {cuentasPosibles.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.alias}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p className="text-[15px] text-zinc-600 dark:text-zinc-400">
              No hay ninguna {lectura.plantilla.tipo_cuenta === 'tarjeta_credito' ? 'tarjeta' : 'cuenta'} activa a la que asignar estos movimientos. Dala de alta o actívala en Ajustes, Cuentas.
            </p>
          )}
          <div className="flex justify-center gap-2">
            {!cuentasPosibles.length && (
              <Link to="/ajustes/cuentas" className="boton-primario">
                Ir a Cuentas
              </Link>
            )}
            <button className="boton-secundario" onClick={() => { setLectura(null); setPegando(false) }}>
              {quedan ? 'Dejar este fichero' : 'Cancelar'}
            </button>
          </div>
        </div>
      )}

      {lectura && propuesta && (
        <div className="space-y-5 pb-20">
          <div className="tarjeta space-y-3">
            <div className="flex items-center gap-3">
              <Baldosa glifo={FileSpreadsheet} color="#34C759" />
              <div className="flex-1">
                <p className="font-semibold">{lectura.plantilla.nombre}</p>
                <p className="text-xs text-zinc-500">
                  {posicion ? `Fichero ${posicion}. ` : ''}
                  {propuesta.fecha_desde ? `Del ${formatearFecha(propuesta.fecha_desde)} al ${formatearFecha(propuesta.fecha_hasta!)}` : 'Sin movimientos nuevos'}
                </p>
              </div>
              <button
                className="boton-texto"
                onClick={() => {
                  if (quedan) registrar('info', 'Fichero saltado sin importar', { origen: lectura?.plantilla.origen })
                  return quedan ? siguiente() : (setLectura(null), setPegando(false))
                }}
              >
                {quedan ? 'Saltar' : 'Cambiar'}
              </button>
            </div>
            <label className="block">
              <span className="etiqueta">Cuenta</span>
              <select className="campo" value={cuentaId ?? ''} onChange={(e) => setCuentaId(e.target.value)}>
                {cuentasPosibles.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.alias}
                  </option>
                ))}
              </select>
            </label>
            <dl className="grid grid-cols-2 gap-2 text-center">
              <div className="rounded-[10px] bg-zinc-50 py-2 dark:bg-zinc-800/50">
                <dt className="text-[11px] text-zinc-500">Nuevos</dt>
                <dd className="text-lg font-semibold">{propuesta.nuevos.length}</dd>
              </div>
              <div className="rounded-[10px] bg-zinc-50 py-2 dark:bg-zinc-800/50">
                <dt className="text-[11px] text-zinc-500">Ya importados</dt>
                <dd className="text-lg font-semibold">{propuesta.duplicados}</dd>
              </div>
            </dl>
          </div>

          {cuadre?.conSaldo && propuesta.nuevos.length > 0 && (
            <Bloque
              titulo="Saldo tras importar"
              icono={Landmark}
              color="#007AFF"
              nota="Se comprueba con el saldo que trae el Excel tras cada movimiento. Si no cuadra, falta algún tramo o hay algo repetido."
            >
              <div className="tarjeta">
                <CuadreSaldo cuadre={cuadre} />
              </div>
            </Bloque>
          )}

          {propuesta.repetidos.length > 0 && (
            <Bloque
              titulo={`Ya importados (${propuesta.repetidos.length})`}
              icono={CopyCheck}
              color="#8E8E93"
              nota="Estaban guardados de otra importación (mismo día, importe y saldo del banco, o mismo concepto). No se vuelven a subir."
            >
              <button className="boton-texto mb-2 px-1" onClick={() => setVerRepetidos((v) => !v)}>
                {verRepetidos ? 'Ocultar' : 'Ver cuáles'}
              </button>
              {verRepetidos && (
                <ul className="lista divide-y divide-zinc-200/70 dark:divide-zinc-800">
                  {propuesta.repetidos.map((r) => (
                    <li key={r.fila} className="flex items-center gap-3 px-4 py-2 text-[15px]">
                      <span className="w-12 shrink-0 text-xs text-zinc-500">{formatearFecha(r.fecha).slice(0, 5)}</span>
                      <span className="min-w-0 flex-1 truncate">{r.concepto}</span>
                      <span className="tabular-nums">{formatearImporte(r.importe)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Bloque>
          )}

          {propuesta.problemas.length > 0 && (
            <Bloque titulo="Importación bloqueada" icono={ShieldAlert} color="#FF3B30" nota="Quedan datos identificativos en estas filas. Revisa el fichero o las plantillas de lectura.">
              <ul className="lista divide-y divide-zinc-200/70 dark:divide-zinc-800">
                {propuesta.problemas.map((p) => (
                  <li key={p.fila} className="px-4 py-2 text-sm text-red-700 dark:text-red-400">
                    {p.texto}
                  </li>
                ))}
              </ul>
            </Bloque>
          )}

          {propuesta.avisos.map((a) => (
            <Aviso key={a} tipo="info">
              {a}
            </Aviso>
          ))}

          {sugeridas.length > 0 && (
            <Bloque titulo={`Sugerencias (${sugeridas.length})`} icono={Briefcase} color="#5856D6" nota="Pagos de la deuda familiar y movimientos de comercios que ya sacaste del extracto (vienen fuera si lo has hecho más veces de las que los dejaste contar). Los muy probables vienen activados: desactiva los que sí cuenten. Lo que decidas también enseña a la app.">
              <div className="mb-2 flex gap-3 px-1">
                <button className="boton-texto" onClick={() => setRechazadas(new Set())}>
                  Aceptar todas
                </button>
                <button className="boton-texto" onClick={() => setRechazadas(new Set(sugeridas.map((m) => m.id)))}>
                  Ninguna
                </button>
              </div>
              <ul className="lista divide-y divide-zinc-200/70 dark:divide-zinc-800">
                {sugeridas.map((m) => (
                  <li key={m.id} className="flex items-center gap-3 px-4 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[15px]">{m.concepto_limpio}</p>
                      <p className="truncate text-xs text-zinc-500">
                        {formatearFecha(m.fecha_operacion)}, {formatearImporte(m.importe)}. {NOMBRE_TIPO_MOVIMIENTO[m.sugerencia!.tipo]}: {m.sugerencia!.motivo.toLowerCase()}
                      </p>
                    </div>
                    <Interruptor
                      etiqueta={`${NOMBRE_TIPO_MOVIMIENTO[m.sugerencia!.tipo]}: ${m.concepto_limpio}`}
                      activo={!rechazadas.has(m.id)}
                      onCambio={(v) =>
                        setRechazadas((s) => {
                          const n = new Set(s)
                          if (v) n.delete(m.id)
                          else n.add(m.id)
                          return n
                        })
                      }
                    />
                  </li>
                ))}
              </ul>
            </Bloque>
          )}

          {propuesta.nuevos.some((m) => m.mes_imputacion || propuesta.alMesSiguiente.includes(m.id)) && (
            <Bloque
              titulo="Cuentan en el mes siguiente"
              icono={CalendarArrowUp}
              color="#007AFF"
              nota="Cobros y cargos de fin de mes que son del mes siguiente (nómina, hipoteca o lo que pasaste a mano antes). Cuentan desde el día 1."
            >
              <ul className="lista divide-y divide-zinc-200/70 dark:divide-zinc-800">
                {propuesta.nuevos
                  .filter((m) => propuesta.alMesSiguiente.includes(m.id))
                  .map((m) => (
                    <li key={m.id} className="flex items-center gap-3 px-4 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[15px]">{m.concepto_limpio}</p>
                        <p className="truncate text-xs text-zinc-500">
                          {formatearFecha(m.fecha_operacion)}, {formatearImporte(m.importe)}. Cuenta en {nombreMes(`${mesSiguiente(m.fecha_operacion)}-01`)}
                        </p>
                      </div>
                      <Interruptor
                        etiqueta={`Mes siguiente: ${m.concepto_limpio}`}
                        activo={alMes.get(m.id) ?? true}
                        onCambio={(v) => setAlMes((mapa) => new Map(mapa).set(m.id, v))}
                      />
                    </li>
                  ))}
              </ul>
            </Bloque>
          )}

          {propuesta.nuevos.some((m) => m.tipo === 'traspaso_interno') && (
            <Bloque
              titulo={`Traspasos entre tus cuentas (${propuesta.nuevos.filter((m) => m.tipo === 'traspaso_interno').length})`}
              icono={ArrowLeftRight}
              color="#8E8E93"
              nota={`Traspasos y liquidación de la tarjeta: no computan como gasto ni como ingreso, así que se netean entre las dos cuentas.${propuesta.traspasos.length ? ` ${propuesta.traspasos.length} ya están emparejados con su movimiento en la otra cuenta.` : ' Al importar la otra cuenta se emparejarán.'}`}
            />
          )}

          {sinCategoria.length > 0 && (
            <Bloque titulo={`Sin categoría (${sinCategoria.length})`} icono={Tag} color="#FF9500" nota="Toca uno para elegir su categoría. También puedes hacerlo después, en Movimientos.">
              <ul className="lista divide-y divide-zinc-200/70 dark:divide-zinc-800">
                {sinCategoria.map((m) => (
                  <li key={m.id}>
                    <button className="w-full text-left" onClick={() => setEligiendo(m)}>
                      <ContenidoMovimiento m={m} conFecha />
                    </button>
                  </li>
                ))}
              </ul>
            </Bloque>
          )}

          <Bloque titulo={`Movimientos nuevos (${propuesta.nuevos.length})`} icono={FileSpreadsheet} color="#34C759">
            <button className="boton-texto mb-2 px-1" onClick={() => setVerTodos((v) => !v)}>
              {verTodos ? 'Ocultar' : 'Ver todos'}
            </button>
            {verTodos && (
              <ul className="lista divide-y divide-zinc-200/70 dark:divide-zinc-800">
                {propuesta.nuevos.map((m) => {
                  const cat = categorias.has(m.id) ? categorias.get(m.id)! : m.categoria_id
                  const tipo = m.sugerencia && !rechazadas.has(m.id) ? m.sugerencia.tipo : m.tipo
                  return (
                    <li key={m.id}>
                      <button className="w-full text-left" onClick={() => setEligiendo(m)}>
                        <ContenidoMovimiento m={{ ...m, categoria_id: cat, tipo }} conFecha />
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </Bloque>

          <Flotante>
            {!propuesta.nuevos.length && quedan > 0 ? (
              // Todo estaba ya importado y quedan ficheros: el botón lleva al siguiente
              <button
                className="boton-primario w-full py-3 text-[17px] shadow-lg"
                onClick={() => {
                  registrar('info', 'Nada nuevo que importar', { origen: lectura?.plantilla.origen, duplicados: propuesta.duplicados })
                  return siguiente()
                }}
              >
                Nada nuevo: seguir con el siguiente
              </button>
            ) : (
              <button
                className="boton-primario w-full py-3 text-[17px] shadow-lg"
                disabled={guardando || !propuesta.nuevos.length || propuesta.problemas.length > 0}
                onClick={importar}
              >
                {guardando ? 'Importando…' : propuesta.nuevos.length ? `Importar ${plural(propuesta.nuevos.length, 'movimiento', 'movimientos')}` : 'Nada nuevo que importar'}
              </button>
            )}
          </Flotante>
        </div>
      )}

      <SelectorCategoria
        abierta={!!eligiendo}
        actual={eligiendo ? (categorias.has(eligiendo.id) ? categorias.get(eligiendo.id) : eligiendo.categoria_id) : undefined}
        onElegir={(c) => {
          if (eligiendo) setCategorias((m) => new Map(m).set(eligiendo.id, c))
          setEligiendo(null)
        }}
        onCerrar={() => setEligiendo(null)}
      />
    </>
  )
}
