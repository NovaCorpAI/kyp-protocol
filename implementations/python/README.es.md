# Verificador de KYP en Python

[English](README.md)

Una segunda implementación del verificador de `spec/kyp-v0.md`, en un solo archivo. Existe para
responder una pregunta: ¿se puede implementar la especificación leyendo solo su texto?

## Cómo se escribió

Un modelo de IA escribió `kyp_verify.py` el 2026-12-19 con acceso a dos archivos: la
especificación y su JSON Schema. No vio el verificador en TypeScript de `packages/kyp`, ni los
vectores de conformidad, ni sus resultados esperados.

- En su primera corrida pasó 32 de los 33 vectores que existían ese día.
- Una comparación con 60 casos firmados adicionales encontró nueve en que las dos
  implementaciones respondían distinto. Cada uno era un punto donde la especificación callaba o
  decía algo que la referencia no hacía: el instante exacto en que un veredicto expira, si un
  bloqueo se informa antes o después de comparar el pago, qué código recibe un veredicto sin
  ventana de validez, y una fecha que no existe (30 de febrero), que la referencia aceptaba.
- Se corrigió la especificación (secciones 4.1, 4.3, 4.4, 4.8 y 6), la referencia dejó de aceptar
  fechas imposibles, se agregaron seis vectores, y quien mantiene el repositorio actualizó este
  archivo al texto corregido. Hoy las dos implementaciones pasan los vectores de veredicto (149 al 2026-12-27) y coinciden en
  los 60 casos.
- El 2026-12-27 un tercer verificador, en Rust, se comparó con los dos en casos dirigidos y en
  200.000 al azar. Donde los tres diferían se hizo que la especificación dijera una sola cosa y
  quien mantiene el repositorio cambió este archivo para coincidir: el base64 debe ser canónico,
  se confía en una llave por su texto y nunca por sus bytes decodificados, el monto del pago
  presentado se compara tal como está escrito, y un texto con la mitad de un par sustituto está
  mal formado. Pasa los 149 vectores de veredicto y los 56 de reporte. Estos cambios son la
  versión 0.0.4 de este paquete; la 0.0.3, la anterior, acepta lo que esta lista nombra.

Esto es evidencia de que el texto se puede implementar, no una revisión de un tercero. Nadie
fuera del proyecto ha revisado la especificación.

## Cómo correrlo

Python 3.10 o superior y el paquete `cryptography`, que hace la verificación Ed25519.

```bash
pnpm conformance:python
```

El comando lee una solicitud JSON por la entrada estándar y escribe una respuesta JSON por la
salida estándar. La sección 6.1 de la especificación describe los dos tipos de solicitud.

## Usarlo desde Python

```bash
pip install kyp-verify
```

Está en PyPI desde el 2026-12-24. Desde un clon también se instala con
`pip install ./implementations/python`, que es como la integración continua lo instala y lo corre
en cada subida.

```python
from datetime import datetime, timezone
import kyp_verify

answer = kyp_verify.verify(verdict, {
    "trustedKeys": [EVALUATOR_PUBLIC_KEY],                 # la confianza sale solo de tu lista
    "now": datetime.now(timezone.utc).isoformat(),          # obligatorio: sin reloj, rechaza
    "payment": {"payer": payer, "payee": payee, "amount": amount, "rail": rail},
})
if not answer["ok"]:
    raise RuntimeError(answer["code"])                     # todo lo que no es ok es un bloqueo
```

`verify(verdict, context)` devuelve `{"ok": True, "decision", "destination"}` o
`{"ok": False, "code": "KYP_..."}` y nunca lanza una excepción por un veredicto malo. La misma
llamada es el comando `kyp-verify`, que lee la solicitud por la entrada estándar. Solo verifica:
emitir veredictos está en el paquete de TypeScript. La API puede cambiar mientras la
especificación sea un borrador v0.

### Reportes de incidencias

Desde la 0.0.3 también lee el reporte de incidencias de la sección 8.1 (`kyp-incidents-0`): lo
que un revisor registró de un pagador y cómo lo trata.

```python
answer = kyp_verify.verify_report(report, {
    "trustedKeys": [EVALUATOR_PUBLIC_KEY],
    "now": datetime.now(timezone.utc).isoformat(),
    "payer": payer,             # opcional: la cuenta de la que debe hablar el reporte
    "maxAgeSeconds": 3600,      # opcional: rechaza un reporte más viejo
})
if answer["ok"] and report["body"]["posture"]["state"] == "normal":
    ...                         # atender al agente
```

Pasa los 56 vectores de reporte y se compara con el verificador de TypeScript sobre reportes al
azar en la misma prueba cruzada. A diferencia del verificador de veredictos, esta parte la
escribió el autor de la referencia cuando la sección ya existía: es una segunda implementación,
no una lectura independiente de la especificación.
