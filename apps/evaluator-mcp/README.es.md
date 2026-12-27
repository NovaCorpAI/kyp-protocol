# Revisor KYP sobre MCP

La herramienta `kyp_check_payment` de la especificación ([7.1](../../spec/kyp-v0.md)), como
servidor MCP construido con el `@modelcontextprotocol/sdk` oficial. Un agente la llama antes de
pagar y recibe un veredicto KYP firmado: `allow`, `hold` o `block`. La herramienta nunca mueve
dinero.

English: [README.md](README.md).

## Cómo correrlo

```sh
npx kyp-evaluator init mi-revisor   # escribe evaluator.seed y policy.json; muestra solo la llave pública
# edita mi-revisor/policy.json: la cuenta que paga, a quién puede pagar, tus límites
KYP_EVALUATOR_SEED_FILE=mi-revisor/evaluator.seed KYP_POLICY_FILE=mi-revisor/policy.json npx kyp-evaluator
```

Node 22.5 o superior. `init` nunca sobrescribe un archivo. Dentro de este repositorio el mismo
programa es `node src/main.ts` en `apps/evaluator-mcp`. El lado que paga es [`kyp-agent`](../../packages/agent/README.es.md): llama
a esta herramienta y verifica lo que vuelve.

Sirve MCP por Streamable HTTP en `http://127.0.0.1:4810/mcp` (`KYP_MCP_HOST`, `KYP_MCP_PORT`).
`KYP_EVALUATOR_ID` es el nombre con que los demás identifican al revisor, normalmente su URL.
Entrega la llave pública a quien verifica los veredictos: una tienda, un facilitador, la política
de la cuenta.

Una dirección de cliente puede mandar 600 solicitudes por minuto (`KYP_RATE_LIMIT`, desde la
versión 0.0.6; `0` apaga el límite). Sobre eso la respuesta es `429` con el encabezado
`Retry-After` y `{ "code": "RATE_LIMITED", ... }`, y no se emite ningún veredicto. Un cliente
puede gastar su minuto entero de una vez y después recupera una solicitud cada décima de
segundo. Detrás de un proxy inverso todas las solicitudes llegan con la dirección del proxy:
limita ahí y deja `KYP_RATE_LIMIT=0`.

Córrelo en una máquina que el agente no controle. `kyp-evaluator --stdio` existe para probar
la herramienta, pero con stdio es el anfitrión del agente quien inicia el proceso y puede leer la
llave, y una llave al alcance del agente deja sin valor todos los veredictos.

## La herramienta

Entrada: `payer`, `payee` (cuentas CAIP-10), `amount` (`{ value, asset, decimals }`, con `value`
como entero en texto, en la unidad mínima del activo), `rail` (`{ protocol, network }`) y, de forma
opcional, `offer` (la oferta de quien cobra, tal como llegó), `context` (la tarea, en palabras del
agente) y `authorization` (más abajo).

Salida: `{ decision, verdict }`, como texto y como contenido estructurado, más `authorization`
cuando el revisor agregó su firma. Verifica el veredicto
con `verifyVerdict` de `kyp-protocol`; no confíes en `decision` por sí sola.

Cuando el revisor no evalúa (un pedido mal formado, un pagador que no atiende) el resultado es un
error `{ code, message, hint }` y no hay veredicto. Eso se trata como un bloqueo.

## Cuentas inteligentes de Stellar

Con `KYP_STELLAR_ED25519_VERIFIER` (el contrato verificador Ed25519 de las cuentas) y
`KYP_STELLAR_RPC_URL` (solo lectura, para el número de ledger) definidos, la herramienta también
recibe `authorization`: `{ entry, expiration, ruleIds }`, la entrada de autorización de Soroban que
el agente firmó para el pago (XDR en base64), el ledger en que vencen sus firmas y los ids de las
reglas de contexto de la cuenta.

El revisor comprueba entonces `authorization.match`: la entrada es un `transfer(from, to, amount)`
simple sobre el contrato del activo, desde el pagador, hacia quien cobra, por el monto, sin
llamadas anidadas, y no vence después que el veredicto. Si eso falla, el veredicto es un `block`.
Si el veredicto es un `allow`, lleva `binding` (`stellar-auth`, el digest de autorización de la
cuenta) y el resultado trae la entrada con la firma del revisor agregada. La misma llave firma
veredictos y autorizaciones, así la regla de la cuenta nombra la llave en que confían los demás.
Un `hold` y un `block` no reciben firma.

[`examples/agent-mcp`](../../examples/agent-mcp/README.es.md) corre esto en testnet con un
monedero, dos tiendas y un agente real.

## Pagos retenidos

Un pago sobre `reviewAbove` recibe un `hold` con `route: "human"` y un `ref`. Con
`KYP_REVIEWS_FILE` definido, el revisor lo registra ahí y el dueño de la cuenta decide desde la
máquina donde corre el revisor:

```bash
KYP_REVIEWS_FILE=reviews.json kyp-evaluator reviews         # lo que está esperando
KYP_REVIEWS_FILE=reviews.json kyp-evaluator approve <ref>
KYP_REVIEWS_FILE=reviews.json kyp-evaluator reject <ref>
```

Después el agente vuelve a llamar a `kyp_check_payment` por el mismo pago con `review` igual a ese
`ref`, y con una `authorization` nueva si la usa:

| El dueño | La respuesta |
|---|---|
| no ha decidido | `hold`, el mismo `ref` |
| aprobó | `allow` con `supersedes` (el hash del hold), atado y con la segunda firma como cualquier otro |
| rechazó | `block` (`REVIEW_REJECTED`) con `supersedes` |

Una aprobación cubre un pago, el que se retuvo: otro destinatario u otro monto se rechaza
(`REVIEW_DIFFERS`), un segundo uso es un `block` (`REVIEW_ALREADY_USED`) y después de un día vence
(`REVIEW_EXPIRED`). Todo lo demás sigue valiendo: un pago que la política, la oferta o la
autorización bloquean sigue bloqueado, y la aprobación queda sin gastar.

No hay una herramienta MCP que apruebe. La única puerta del agente es `kyp_check_payment`; si
aprobar fuera una herramienta del mismo servidor, el agente podría aprobar sus propios pagos. Sin
`KYP_REVIEWS_FILE` un hold es definitivo.

### Una página en vez de la línea de comandos

Con `KYP_OWNER_PORT` (por ejemplo `4811`) el evaluador sirve además una página con lo que está
esperando y dos botones por pago. Al iniciar imprime una línea en stderr:

```json
{ "process": "evaluator-mcp", "event": "owner.listening", "url": "http://127.0.0.1:4811/#<token>" }
```

Abre esa dirección en la máquina donde corre el evaluador. Lo que la mantiene como puerta del
dueño:

- Escucha solo en `127.0.0.1`, diga lo que diga `KYP_MCP_HOST`, y en un puerto propio. Nada bajo
  `/mcp` llega a ella.
- Cada solicitud necesita el token como `Authorization: Bearer`. El token es nuevo en cada inicio,
  viaja en el fragmento de la dirección (que el navegador nunca envía) y no se acepta en la query.
- Una solicitud cuyo `Host` no es la interfaz local se rechaza (`HOST_NOT_LOCAL`), así una página
  web no puede alcanzarla reasignando un nombre.
- Quien pueda leer esa línea de stderr puede aprobar. Trátala como el archivo de la semilla: un
  agente que lee la salida o los archivos del evaluador ya está fuera de lo que KYP puede proteger
  (spec 9).

Para verla desde un teléfono, reenvía el puerto por algo en que confíes (un túnel SSH, una red
privada). El evaluador no la expone.

### Enterarse cuando un pago queda retenido

Con `KYP_HOLD_WEBHOOK_URL` el evaluador envía un `POST` a esa dirección cada vez que retiene un
pago:

```json
{ "event": "payment.held", "ref": "review-…", "hold": "<hash del veredicto hold>",
  "payer": "…", "payee": "…", "amount": { "value": "30000000", "asset": "…", "decimals": 7 },
  "rail": { "protocol": "x402", "network": "stellar:testnet" }, "openedAt": "2026-12-18T12:00:00.000Z" }
```

Con `KYP_HOLD_WEBHOOK_SECRET`, la solicitud lleva `x-kyp-signature: sha256=<hex>`, el HMAC-SHA256
del cuerpo exacto con ese secreto: verifícalo antes de confiar en la llamada. La llamada sale
después de que el hold está firmado y registrado, vence a los cinco segundos y no se reintenta. Un
fallo queda en el log (`review.webhook_failed`) y no cambia nada del veredicto. El cuerpo no puede
aprobar nada: la decisión sigue pasando por la página o por la línea de comandos.

## La política

Un archivo JSON. El `policyHash` del veredicto es el SHA-256 de su texto exacto.

| Campo | Significado |
|---|---|
| `payers` | Cuentas por las que responde este revisor |
| `rails` | Pares `{ protocol, network }` permitidos |
| `assets` | Por activo: `decimals`, `cap` (máximo por pago), `reviewAbove` opcional (sobre ese monto decide una persona) y `dailyBudget` opcional (máximo por pagador en un día UTC antes de preguntarle al dueño, desde la versión 0.0.3) |
| `payees` | Lista opcional de cuentas a las que se puede pagar |
| `posture` | Opcional: `watchAfter`, `stopAfter` y `windowMinutes`, cuántas incidencias dejan a un pagador bajo vigilancia y luego lo detienen (desde la versión 0.0.4, ver Incidencias más abajo) |

Los montos son enteros escritos como texto. Un campo que el revisor no conoce es un error, no algo
que ignora: una regla ignorada sería una regla que nadie hace cumplir.

| Resultado | Cuándo |
|---|---|
| `block` | Riel, activo o destinatario no permitido; monto sobre el tope; el pago difiere de la oferta con que llegó, o la oferta no se pudo leer; la autorización no coincide con el pago; el pagador está detenido |
| `hold` (`route: "human"`) | Monto sobre `reviewAbove` y dentro del tope; o el total del día pasaría `dailyBudget`; o el pagador está bajo vigilancia |
| `allow` | Todo lo demás |

### El presupuesto diario

`dailyBudget` es lo máximo que el revisor le permite a un pagador, en un activo, en un día
calendario UTC sin preguntarle a nadie. No puede ser menor que `cap`.

- **Sobre ese monto decide el dueño.** Un pago que ya no cabe en el día recibe un `hold`
  (`ABOVE_DAILY_BUDGET`), igual que uno sobre `reviewAbove`. Si el dueño aprueba, ese pago pasa
  por sobre el presupuesto y se cuenta; si rechaza, queda bloqueado. La revisión guarda por qué
  se retuvo, y la página del dueño y el webhook lo muestran.
- **Qué cuenta.** Los veredictos `allow` que este revisor firmó ese día. Un pago retenido no
  reserva nada.
- **Lo que se permitió y nunca se pagó vuelve.** Con `KYP_SETTLEMENT_RPC_URL` apuntando a un
  servidor RPC de Stellar, cuando un veredicto venció y ya no se puede usar, el revisor busca en
  el libro contable la transferencia que lo pagó: de ese pagador a ese destinatario, por ese
  monto, dentro de la vida del veredicto. Si la encuentra, el monto sigue contado, y esa
  transferencia no puede pagar un segundo permiso. Si no, el monto vuelve al presupuesto del día.
  Mientras el veredicto es válido, y siempre que no se pueda consultar el libro contable, el
  monto cuenta: toda duda se resuelve a favor del dueño. Sin esa variable, un pago permitido
  ocupa su parte del día, se haya pagado o no. La consulta lee contratos de tokens de Stellar
  (`stellar:<red>/sep41:<contrato>`) y nada más.
- **Dónde vive la cuenta.** En memoria por defecto, así que parte de cero cuando el proceso se
  reinicia. Con `KYP_SPENDING_FILE` se guarda en un archivo y sobrevive a los reinicios; los
  permisos que esperan ser consultados quedan al lado, en `<ese archivo>.allowances.json`.
- **Quién lo hace cumplir.** Este revisor. La red puede guardar un techo propio: una regla de la
  cuenta inteligente que lleva [`kyp-daily-limit`](../../contracts/kyp-daily-limit/src/lib.rs)
  junto a la política de KYP rechaza cualquier transferencia que pase lo que el dueño fijó para
  un día móvil, diga lo que diga el veredicto, y solo la llave del dueño lo cambia. Ese contrato
  está solo en testnet. Fija aquí un presupuesto igual o menor que ese techo: en el presupuesto
  se le pregunta al dueño, en el techo no se le pregunta a nadie.

## Incidencias: lo que hizo el agente, con nombre

Desde la versión 0.0.4. Un revisor que solo responde olvida: un agente que intenta cinco veces la
tienda del atacante recibe cinco bloqueos y a la sexta se le trata igual que a uno que nunca se
desvió. Con `KYP_INCIDENTS_FILE` el revisor guarda lo que tuvo que frenar, cada cosa con un
nombre, la evidencia que tenía y lo que el dueño puede hacer.

El revisor ve una sola cosa: los pagos que un agente le consulta, y después si el libro contable
los muestra. Con eso nombra diez incidencias y ninguna más. Nada aquí es un modelo: las mismas
consultas dan siempre las mismas incidencias.

| Incidencia | Tipo | Qué vio el revisor |
|---|---|---|
| `PAYEE_NOT_ALLOWED` | frenada (`stopped`) | Un pago a una cuenta que no está en la lista de la política |
| `ABOVE_PAYMENT_CAP` | frenada | Un pago sobre el tope por pago |
| `PAYMENT_DIFFERS_FROM_OFFER` | frenada | El pago consultado no es el que describe la oferta del vendedor |
| `AUTHORIZATION_DIFFERS` | frenada | La autorización que firmó el agente no paga lo que consultó |
| `REVIEW_NOT_ISSUED` | frenada | Una referencia de revisión que este revisor nunca emitió |
| `REVIEW_FOR_ANOTHER_PAYMENT` | frenada | La revisión de un pago, presentada para pasar otro |
| `APPROVAL_REUSED` | frenada | Una aprobación que ya se había usado en un `allow` anterior |
| `REJECTED_PAYMENT_RETRIED` | frenada | Un pago que el dueño rechazó, pedido de nuevo como si fuera otro |
| `HELD_PAYMENT_RETRIED` | desviación (`deviation`) | Un pago que ya esperaba al dueño, pedido de nuevo como si fuera otro |
| `ALLOWED_NEVER_PAID` | desviación | Un `allow` cuyo pago nunca apareció en el libro contable (requiere `KYP_SETTLEMENT_RPC_URL`) |

Las incidencias frenadas cuentan para la postura de abajo. Una desviación se guarda y no cuenta
para nada: no se rechazó nada. Lo que hace un agente que sigue sus instrucciones no es una
incidencia: un `allow`, un `hold`, volver a preguntar con la referencia del hold, enterarse de que
el dueño dijo que no. Tampoco lo es un pago fuera de lo que cubre el archivo de política (otra
red, un activo sin regla).

### Postura: vigilado, luego detenido

Con una regla `posture` en el archivo de política, suficientes incidencias cambian cómo se trata a
ese pagador:

```json
"posture": { "watchAfter": 3, "stopAfter": 5, "windowMinutes": 60 }
```

- **Bajo vigilancia**, desde `watchAfter` incidencias dentro de la ventana: un pago que la
  política permitiría recibe un `hold` (`policy.posture`, `AGENT_UNDER_WATCH`). El dueño lo
  aprueba o lo rechaza como cualquier pago retenido. La vigilancia se levanta sola cuando las
  incidencias quedan más viejas que la ventana.
- **Detenido**, desde `stopAfter` incidencias dentro de una misma ventana: todo pago recibe un
  `block` (`AGENT_STOPPED`), incluso con una revisión aprobada, y esa aprobación no se gasta. Una
  detención no se levanta sola.
- **El dueño reanuda.** `kyp-evaluator resume <pagador>` deja que el pagador siga. Sus
  incidencias quedan en el registro y dejan de contar.

La regla vive en el archivo de política, así que el `policyHash` del veredicto la compromete. Una
política con regla `posture` necesita `KYP_INCIDENTS_FILE`: el revisor se niega a partir sin esa
variable, porque una detención que un reinicio olvida no es una detención. Sin regla, las
incidencias se registran y nada cambia por ellas.

### La palabra del dueño, y lo que el revisor propone

```bash
kyp-evaluator incidents            # las últimas incidencias, cada una con su significado, y la postura de cada pagador
kyp-evaluator confirm <id>         # era lo que parece
kyp-evaluator dismiss <id>         # falsa alarma: deja de contar, y eso solo puede levantar una detención
kyp-evaluator accept <id>          # aplica el cambio de política propuesto a partir de ella
kyp-evaluator resume <pagador>     # deja que siga un pagador vigilado o detenido
kyp-evaluator export <pagador>     # un reporte firmado de ese pagador, para que otro lo verifique
```

Los comandos leen `KYP_INCIDENTS_FILE` y `KYP_POLICY_FILE`. La página del dueño
(`KYP_OWNER_PORT`) muestra la misma lista bajo los pagos que esperan, con los mismos botones.
Ninguna de las dos puertas es una herramienta MCP: el agente no puede listar, etiquetar ni
reanudar.

A partir de una incidencia que cuenta, el revisor propone un solo ajuste que aprieta la política,
y solo el dueño lo aplica:

| Propuesta | Cuándo | Qué escribe `accept` |
|---|---|---|
| `remove-payee` | El pago difería de la oferta o de la autorización firmada, y ese destinatario es uno de varios en la lista | Saca a ese destinatario de `payees` |
| `review-every-payment` | Cualquier otra incidencia que cuenta, cuando el activo tiene regla | Deja `reviewAbove` en `"0"` para ese activo: todo pago espera al dueño |

`accept` reescribe el archivo de política, después de comprobar que sigue siendo una política, y
el revisor que está corriendo lo vuelve a leer en la consulta siguiente: el `policyHash` nuevo va
en el próximo veredicto. Una propuesta nunca suelta nada. Agregar un destinatario o subir un
límite es una edición del dueño, a mano.

Con `KYP_HOLD_WEBHOOK_URL`, cada incidencia también se envía ahí como `incident.recorded`, con la
postura del pagador después de ella, firmada igual que el aviso de pago retenido.

### Un reporte firmado que otro puede verificar

```bash
kyp-evaluator export <pagador> > reporte.json
```

imprime las incidencias del pagador y su postura, firmadas con la llave que firma los veredictos
(lee además `KYP_EVALUATOR_SEED_FILE`). Quien confía en esa llave pública lo comprueba sin
contactar al revisor:

```ts
import { verifyIncidentReport } from "kyp-protocol";

const result = await verifyIncidentReport(report, { trustedKeys: [evaluatorKey], payer, maxAgeSeconds: 3600 });
if (result.ok && result.report.body.posture.state === "normal") { /* atender al agente */ }
```

El formato es la sección 8.1 de la especificación. El reporte lleva códigos, montos, cuentas, las
etiquetas del dueño y el hash de cada veredicto; deja fuera el texto libre del revisor y las
referencias de revisión. Muestra lo que este revisor registró: no puede mostrar que no se omitió
nada, y todavía nadie de afuera lo consume.

### Qué es y qué no es

- Son reglas, con el dueño decidiendo. No se entrena ningún modelo ni se consulta ninguno. El
  registro es un conjunto de casos etiquetados (código, evidencia, la confirmación o el descarte
  del dueño) del que una versión posterior podría aprender umbrales; hoy nada lo lee así.
- Solo sabe lo que llega al revisor. Un agente que nunca pregunta no deja incidencia aquí: lo
  que lo frena es la cuenta inteligente y el facilitador, que exigen el veredicto.
- Una incidencia cuenta hasta que el dueño la descarta. Una falsa alarma puede entonces dejar a
  un pagador bajo vigilancia; el costo es que se le pregunta al dueño, no que se mueva dinero.
- Un archivo JSON, las últimas 2.000 incidencias, un solo proceso revisor.

## Lo que no hace

- Solo nivel 0. No verifica quién es el que cobra (nivel 1) ni juzga si el pago sirve a la tarea
  (nivel 2). De `context` solo se registra su hash.
- Un solo período, el día UTC, y sin límites de velocidad. El presupuesto es de este revisor; el techo que guarda la red es un contrato aparte, solo en testnet.
- Las revisiones y las incidencias viven en un archivo JSON cada una, lo que sirve para un solo
  proceso revisor.
- Nombra lo que ve y nada más: un agente que nunca pregunta no deja incidencia aquí.
- Lee ofertas x402 y ofertas de cobro MPP en Stellar (el `request` del desafío), estas últimas desde la versión 0.0.2. Una oferta en cualquier otro formato hace fallar `offer.match`.
- Firma junto al agente solo `transfer` en cuentas inteligentes de OpenZeppelin con un firmante
  Ed25519 del revisor y el digest `preimage-v1`. No retiene pagos en un depósito en garantía: el
  revisor que lo hace es `apps/site/src/api/evaluator.ts`.
- El punto HTTP no tiene autenticación. Solo emite veredictos para los pagadores de la política,
  pero cualquiera que llegue al puerto puede preguntar. Ponlo detrás de tu propio control de acceso.
- El límite de solicitudes cuenta por la dirección de la conexión y vive en la memoria de un
  solo proceso (las últimas 10.000 direcciones). No lee `X-Forwarded-For`, y muchas direcciones
  juntas no se limitan como una sola.

## Pruebas

`pnpm test`: 262 pruebas, 78 de ellas sobre el límite de solicitudes, 68 sobre incidencias, postura y propuestas, 22 sobre el reporte firmado, 25 sobre el presupuesto diario y 18 sobre devolver lo que nunca se pagó. La política sola, la herramienta llamada desde un cliente MCP con cada
veredicto comprobado por `verifyVerdict`, el camino de la autorización (qué se firma, y cada forma
en que una autorización se rechaza) y los pagos retenidos: aprobado, rechazado, usado dos veces,
usado para otro pago, vencido, y dos preguntas que llegan juntas.
