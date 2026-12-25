# Escribe tu propio revisor

El revisor (evaluator) es la parte de KYP que le dice sí, espera o no a un pago antes de que se
haga. KYP trae uno ([`apps/evaluator-mcp`](../apps/evaluator-mcp/README.es.md), `npx kyp-evaluator`),
pero el protocolo no depende de él: cualquier proceso que responda una pregunta con un veredicto
firmado es un revisor. Qué revisa lo decides tú. Esta guía muestra el más chico que funciona.

Inglés: [WRITE-AN-EVALUATOR.md](WRITE-AN-EVALUATOR.md).

## Primero corre el ejemplo

[`examples/custom-evaluator`](../examples/custom-evaluator) es un revisor en un solo archivo, de
unas cien líneas, con una regla escrita a mano: un presupuesto diario. (El revisor de referencia
tiene el suyo desde el 2026-12-25, con la decisión del dueño por sobre él.)

```bash
pnpm install
node examples/custom-evaluator/check.ts
```

Levanta el revisor en su propio proceso y le hace seis preguntas con `kyp-agent`, el cliente que
usa un agente. Sin red, sin llaves que configurar, unos dos segundos:

```
ok    3 USDC to the store the owner allows: allow
ok    1 USDC to an account the owner did not list: block PAYEE_NOT_ALLOWED
ok    3 more USDC: 6 of today's 5 USDC budget: block ABOVE_DAILY_BUDGET
ok    2 USDC: exactly reaches the budget: allow
ok    a payment from an account this evaluator does not answer for: block PAYER_NOT_SERVED
ok    a client that trusts another key: block KYP_UNTRUSTED_EVALUATOR
```

El cliente verifica cada veredicto antes de informar `allow`. Un revisor que firma mal, o que
firma un pago distinto al que le preguntaron, aparece ahí como un bloqueo.

## Qué tiene que hacer un revisor

1. **Responder la herramienta MCP `kyp_check_payment`.** La pregunta trae `payer` (quién paga),
   `payee` (quién recibe), `amount` (`{ value, asset, decimals }`, donde `value` es un entero como
   texto en la unidad mínima del activo), `rail` (`{ protocol, network }`) y, opcionalmente, la
   oferta del vendedor (`offer`) como texto y el contexto del agente (`context`). Especificación 7.1.
2. **Decidir.** `allow` (permitir), `hold` (retener: una persona o un depósito en garantía tiene
   que actuar antes) o `block` (bloquear). Anota cada cosa que miraste como una comprobación:
   `{ type, result: "pass" | "fail" | "flag", code? }`. El `code` de una comprobación fallida es lo
   que van a leer el agente y su dueño, así que tiene que decir qué pasó.
3. **Firmar un veredicto sobre exactamente ese pago.** `signVerdict` de `kyp-protocol` calcula el
   hash, firma el cuerpo y se niega a firmar uno que un verificador rechazaría.
4. **Devolver `{ decision, verdict }`** como resultado de la herramienta.

El cuerpo, con para qué sirve cada campo:

```ts
const body: VerdictBody = {
  v: "kyp-verdict-0",
  id: newVerdictId(),                 // uno nuevo cada vez: quien cobra rechaza uno repetido
  issuedAt: now.toISOString(),
  expiresAt: inFiveMinutes.toISOString(),
  decision,                           // "allow" | "hold" | "block"
  level: 0,                           // 0: solo política. La especificación 5 dice qué agregan 1 y 2
  checks,
  evaluator: { id: "https://evaluator.example", alg: "ed25519", key },
  payer: asked.payer,                 // copiado de la pregunta, nunca reescrito
  payee: { account: asked.payee },
  amount: asked.amount,
  rail: asked.rail,
  policyHash,                         // sha256 de la política aplicada: un cambio de política queda a la vista
  // offerHash: sha256 del texto de la oferta. Solo junto con una comprobación `offer.match` (ver abajo)
};
const verdict = await signVerdict(body, seed);
```

Un veredicto `hold` lleva además `hold: { route: "human" | "escrow", ref, account? }`
(especificación 4.2). El revisor de referencia muestra el ciclo completo: retiene, el dueño decide
por una puerta que el agente no tiene, y un veredicto posterior con `supersedes` lo libera.

## Reglas que no son opcionales

- **La llave vive donde el agente no llega.** Corre el revisor como un servicio aparte, por HTTP,
  en una máquina donde el modelo del agente no ejecuta código. Un revisor levantado dentro del
  proceso del agente, o por stdio desde su anfitrión, no protege nada (especificación 9).
- **El veredicto nombra el pago por el que le preguntaron.** Copia `payer`, `payee`, `amount` y
  `rail` de la pregunta. Quien cobra los compara con el pago que tiene al frente y rechaza
  cualquier diferencia.
- **Solo enteros.** Compara montos como `BigInt` de `amount.value`. Nunca como números con decimales.
- **Vida corta.** Un veredicto habla de ahora. El de referencia usa cinco minutos.
- **Sin respuesta es un rechazo.** Para una cuenta que no atiendes, o una pregunta que no puedes
  leer, devuelve un error con `{ code, message, hint }` y ningún veredicto. Los agentes lo tratan
  como bloqueo.
- **Cero custodia.** La llave del revisor firma declaraciones. Nunca guarda ni mueve fondos.
- **Nunca imprimas la semilla.** Registra solo la llave pública.

## Cómo consigue que alguien confíe en él

La confianza en KYP es una lista de llaves públicas. En un revisor confía quien pone su llave en
su lista, y nadie más:

- El agente del dueño: `createKypClient({ evaluatorUrl, trustedKeys: [key] })` de `kyp-agent`.
- Una tienda o un facilitador: `verifyVerdict(verdict, { trustedKeys: [key], payment })` de
  `kyp-protocol`, `KYP_TRUSTED_KEYS` en [`apps/facilitator`](../apps/facilitator/README.md), o
  `createChargeGate({ trustedKeys })` de `kyp-mpp`.

Un veredicto firmado por una llave fuera de la lista es un bloqueo, por válido que parezca. La
última línea del ejemplo lo muestra.

## Compruébalo contra los vectores

Si tu revisor no está en TypeScript, tu lado verificador se puede comprobar contra los 35 vectores
de conformidad y contra veredictos al azar:

```bash
pnpm conformance -- --cmd "<tu comando>"     # una pregunta por stdin, una respuesta por stdout
pnpm --filter kyp-protocol cross --cmd "<tu comando, línea por línea>"
```

[`implementations/python`](../implementations/python/README.md) es un verificador escrito solo a
partir de la especificación, y pasa las dos.

## Lo que el ejemplo deja fuera

Es un punto de partida, no un producto. Guarda el gasto del día en memoria, así que un reinicio lo
olvida. No lee ofertas: un veredicto que lleva `offerHash` tiene que llevar también una comprobación
`offer.match` que comparó el pago con la oferta (especificación 4.8), y una tienda que guarda su
propia oferta rechaza un veredicto sin `offerHash`, así que este revisor no alcanza para esas
tiendas. No tiene retenciones ni aprobación del dueño, y no cofirma autorizaciones de cuentas
inteligentes de Stellar (especificación 7.3), que es lo que hace que un veredicto se haga cumplir
en la cadena. El revisor de referencia sí los tiene: lee
[`apps/evaluator-mcp/src/check.ts`](../apps/evaluator-mcp/src/check.ts) cuando los necesites.
