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

Los montos son enteros escritos como texto. Un campo que el revisor no conoce es un error, no algo
que ignora: una regla ignorada sería una regla que nadie hace cumplir.

| Resultado | Cuándo |
|---|---|
| `block` | Riel, activo o destinatario no permitido; monto sobre el tope; el pago difiere de la oferta con que llegó, o la oferta no se pudo leer; la autorización no coincide con el pago |
| `hold` (`route: "human"`) | Monto sobre `reviewAbove` y dentro del tope; o el total del día pasaría `dailyBudget` |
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

## Lo que no hace

- Solo nivel 0. No verifica quién es el que cobra (nivel 1) ni juzga si el pago sirve a la tarea
  (nivel 2). De `context` solo se registra su hash.
- Un solo período, el día UTC, y sin límites de velocidad. El presupuesto es de este revisor; el techo que guarda la red es un contrato aparte, solo en testnet.
- No le avisa al dueño que hay un pago esperando ni tiene una página para decidir: el dueño corre
  un comando. Las revisiones viven en un archivo JSON, lo que sirve para un solo proceso revisor.
- Lee ofertas x402 y ofertas de cobro MPP en Stellar (el `request` del desafío), estas últimas desde la versión 0.0.2. Una oferta en cualquier otro formato hace fallar `offer.match`.
- Firma junto al agente solo `transfer` en cuentas inteligentes de OpenZeppelin con un firmante
  Ed25519 del revisor y el digest `preimage-v1`. No retiene pagos en un depósito en garantía: el
  revisor que lo hace es `apps/site/src/api/evaluator.ts`.
- El punto HTTP no tiene autenticación. Solo emite veredictos para los pagadores de la política,
  pero cualquiera que llegue al puerto puede preguntar. Ponlo detrás de tu propio control de acceso.

## Pruebas

`pnpm test`: 94 pruebas, 25 de ellas sobre el presupuesto diario y 18 sobre devolver lo que nunca se pagó. La política sola, la herramienta llamada desde un cliente MCP con cada
veredicto comprobado por `verifyVerdict`, el camino de la autorización (qué se firma, y cada forma
en que una autorización se rechaza) y los pagos retenidos: aprobado, rechazado, usado dos veces,
usado para otro pago, vencido, y dos preguntas que llegan juntas.
