# kyp-mpp

KYP sobre el [Machine Payments Protocol](https://mpp.dev), método de cobro de Stellar.
[English](README.md)

> **En simple.** MPP es otra forma en que un agente le paga a un servicio web: el servicio
> responde "402, págame esto", el agente firma una transferencia y el servicio la transmite. Este
> paquete agrega la pregunta de KYP en los dos lugares donde todavía se puede detener el pago. El
> agente le pregunta al evaluador del dueño **antes de firmar**. El servicio se niega a transmitir
> un pago que no trae un veredicto válido.

Es el segundo riel donde corre KYP, después de x402. El veredicto es el mismo, con
`rail.protocol: "mpp"`. Nada del formato del veredicto cambió.

Estado: borrador v0, sin revisión externa. Corrió en la testnet de Stellar el 2026-12-22. Nunca
ha corrido en mainnet.

## Instalación

```sh
npm install kyp-mpp kyp-agent @stellar/mpp mppx@^0.6.31 @stellar/stellar-sdk@^15 viem@~2.55.0
```

Por qué `viem` va en esa línea: `mppx` 0.6 necesita `viem`, y `viem` desde la 2.58 pide `mppx`
0.17 o posterior, así que npm rechaza el par (`ERESOLVE`). Ese conflicto es entre esos dos
paquetes, no de `kyp-mpp`, que no usa `viem`. Nombrar un `viem` anterior a ese requisito lo
resuelve (probado con npm el 2026-12-24). pnpm instala sin eso.

`@stellar/mpp` 0.7 necesita `@stellar/stellar-sdk` 15 y `mppx` 0.6. `kyp-mpp` lee las
transacciones con el `@stellar/stellar-sdk` que tengas, desde la 15.1 (probado con 15.1.0 y
17.5.0). Node 22.5 o posterior.

El evaluador del dueño es [`kyp-evaluator`](../../apps/evaluator-mcp/README.es.md), versión 0.0.2
o posterior: la 0.0.1 solo lee ofertas x402 y bloquea un pago MPP con
`OFFER_FORMAT_UNSUPPORTED`. Su archivo de política lista el riel:

```json
{ "rails": [{ "protocol": "mpp", "network": "stellar:testnet" }] }
```

## El lado que paga

Un cliente `mppx` con una línea más. Sin permiso no hay firma.

```ts
import { Mppx } from "mppx/client";
import * as stellar from "@stellar/mpp/charge/client";
import { createKypClient } from "kyp-agent";
import { kypMppClient, KypPaymentRefused } from "kyp-mpp";

const kyp = createKypClient({ evaluatorUrl: "http://127.0.0.1:4810/mcp", trustedKeys: [OWNER_EVALUATOR_KEY] });

const mppx = Mppx.create({
  polyfill: false,
  methods: [stellar.charge({ keypair, mode: "pull" })],
  ...kypMppClient({ kyp, payer: keypair.publicKey(), decimals: 7 }),
});

try {
  const response = await mppx.fetch("https://seller.example/report");
} catch (error) {
  if (error instanceof KypPaymentRefused) {
    // error.decision es "hold" o "block"; error.code dice por qué; no se firmó nada.
    // En una retención, error.review es la referencia para volver a preguntar cuando el dueño decida.
  }
}
```

`kypMppClient` devuelve las dos cosas que `Mppx.create` acepta para esto: `onChallenge`, que le
pregunta al evaluador cuando llega el 402 y lanza `KypPaymentRefused` ante una retención o un
bloqueo, y `fetch`, que agrega el veredicto a la solicitud que lleva el pago, en el encabezado
`KYP-Verdict`. Con `reviewFor` se vuelve a preguntar después de una retención, y con `context` se
le dice al evaluador para qué es el pago.

## El lado que cobra

Un middleware delante del manejador de MPP.

```ts
import { Mppx } from "mppx/express";
import { Store } from "mppx/server";
import * as stellar from "@stellar/mpp/charge/server";
import { requireVerdict } from "kyp-mpp";

const kyp = requireVerdict({ trustedKeys: [EVALUATOR_KEY], network: "stellar:testnet", decimals: 7 });

app.get("/report", kyp, mppx.charge({ amount: "1" }), (req, res) => res.json({ report: "…" }));
```

Una solicitud sin pago pasa, así que MPP sigue respondiendo con su desafío 402. Una solicitud
que trae un pago se lee: la puerta decodifica la transacción que firmó el cliente, toma pagador,
destinatario, monto y token **de la transacción**, y corre contra ellos la verificación de la
sección 6 de la especificación. Todo lo que no sea un `allow` válido para exactamente esa
transferencia recibe `403` y un error tipado, y nunca llega a MPP.

¿No usas Express? `createChargeGate(options)` es la misma revisión como función de dos valores de
encabezado, para cualquier servidor.

| Opción | Significado |
| ------ | ----------- |
| `trustedKeys` | Llaves públicas en base64 de los evaluadores que este servidor acepta. Vacía lanza error |
| `network` | `stellar:testnet` o `stellar:pubnet` |
| `decimals` | Decimales del token en que se cobra. Nunca se adivina: USDC tiene 7 en Stellar |
| `minLevel` | Nivel mínimo de conformidad aceptado. Por defecto 0 |
| `used` | Dónde se guardan los veredictos ya usados, para que uno pague una sola vez. Por defecto: memoria |
| `onAllowed` | Se llama con el veredicto y la transferencia cuando un pago pasa |

## Qué significan los rechazos

Todo rechazo es `{ code, message, hint }`.

| Código | Cuándo |
| ------ | ------ |
| `KYP_VERDICT_MISSING` | Un pago sin encabezado `KYP-Verdict` |
| `KYP_VERDICT_UNREADABLE` | El encabezado no es JSON en base64url |
| `KYP_PAYMENT_UNREADABLE` | La credencial no se puede leer, o la transacción no es una sola transferencia SEP-41 |
| `KYP_PUSH_UNSUPPORTED` | Un pago en modo push: se transmitió antes de que el servidor lo viera |
| `KYP_PAYMENT_MISMATCH` | El veredicto es para otro pagador, destinatario, monto, token, riel o red |
| `KYP_REPLAYED` | Ese veredicto ya dejó pasar un pago |
| `KYP_HOLD_PENDING`, `KYP_BLOCKED` | El veredicto es una retención o un bloqueo |
| `KYP_UNTRUSTED_EVALUATOR`, `KYP_BAD_SIGNATURE`, `KYP_HASH_MISMATCH`, `KYP_EXPIRED`, `KYP_NOT_YET_VALID`, `KYP_LEVEL_TOO_LOW`, `KYP_MALFORMED` | Como en `kyp-protocol` |

En el lado que paga, `KypPaymentRefused.code` es la revisión que falló en el evaluador
(`ABOVE_PAYMENT_CAP`, `ABOVE_REVIEW_THRESHOLD`, `PAYEE_NOT_ALLOWED`…), un error de verificación,
la razón por la que no se obtuvo veredicto (`EVALUATOR_UNREACHABLE`, `EVALUATOR_TIMEOUT`…),
`MPP_METHOD_UNSUPPORTED` o `MPP_CHALLENGE_UNREADABLE`.

## Probarlo en testnet

Desde un clon del repositorio, sin configurar nada:

```sh
pnpm install
pnpm demo:mpp
```

Crea dos cuentas de testnet, levanta un evaluador y un vendedor MPP como procesos separados, y
corre cinco escenas: permitido, retenido y luego aprobado por el dueño, bloqueado, pagar
esquivando a KYP de tres formas, y el evaluador caído. Ver
[`examples/mpp-charge`](../../examples/mpp-charge/README.es.md).

Corrida del 2026-12-22, 13 de 13 comprobaciones, dos pagos liquidados:

| Compra | Transacción en testnet |
| ------ | ---------------------- |
| 1 USDC, permitido | [`1758cd3a…cf6cd77`](https://stellar.expert/explorer/testnet/tx/1758cd3a5c9e15a203725c72f4bae5775e27f58a5ce931c194dadadb3cf6cd77) |
| 3 USDC, retenido y luego aprobado por el dueño | [`a9c6b7ca…5d39209`](https://stellar.expert/explorer/testnet/tx/a9c6b7cafa897562b1f619618fd21b37118870d05c0af8d82bbb3c5655d39209) |

## Pasar a mainnet

Todavía no lo hemos hecho. Lo que cambia, en orden:

1. `network: "stellar:pubnet"` en la puerta, en `stellar.charge` de ambos lados y en la política
   del evaluador (`rails` y el id del activo). El contrato de USDC en mainnet es
   `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75`.
2. Un almacén `used` compartido por todas las instancias del servidor, con comparación y
   escritura atómicas. El que viene por defecto guarda los ids en memoria: dos instancias
   aceptarían cada una el mismo veredicto una vez. El `Store.memory()` de MPP tiene el mismo
   límite y necesita la misma respuesta.
3. La llave del evaluador en un proceso que el modelo del agente no pueda alcanzar, y su llave
   pública entregada al vendedor por otro canal.
4. Un primer pago de monto pequeño con fondos propios, revisado en un explorador de bloques,
   antes de cualquier otra cosa.

## Costos y qué puede salir mal

- **Dinero.** KYP no cobra nada. Cada cobro es una transacción: en testnet, el 2026-12-22, la
  comisión de red fue de 7.244 stroops (0,0007244 XLM), pagada por quien paga. El vendedor puede
  pagarla con el `feePayer` de MPP; ese modo no se corrió con esta puerta.
- **Tiempo.** Una ida y vuelta más al evaluador antes de firmar. La demo completa, con dos pagos
  liquidados, tardó 20 segundos.
- **Aquí la revisión no está en la cadena.** Con `@stellar/mpp` quien paga es una cuenta común
  que firma con su propia llave. Lo que detiene un pago es el gancho del cliente y la puerta del
  vendedor. A una billetera que se salta el gancho y le paga a un vendedor sin puerta no la
  detiene nada. En x402 con una cuenta inteligente de OpenZeppelin, el contrato de política de
  KYP hace que el ledger rechace; MPP todavía no tiene ese camino.
- **Un veredicto se gasta cuando la puerta deja pasar el pago**, antes de que MPP lo liquide. Si
  después la liquidación falla, quien paga vuelve a preguntarle al evaluador.
- **Solo modo pull.** El modo push se rechaza. El modo Session (canal de pagos) de MPP no está
  cubierto: el gancho del cliente lo rechaza con `MPP_METHOD_UNSUPPORTED`.
- **La oferta.** El veredicto queda atado al `request` del desafío tal como lo entrega el cliente
  MPP, vuelto a escribir como JSON. La puerta del vendedor no vuelve a revisar ese hash: revisa
  el pago mismo.
- **Las dependencias se mueven.** Probado con `@stellar/mpp` 0.7.1 y `mppx` 0.6.31. El formato
  de credencial que este paquete lee (`Authorization: Payment <JSON en base64url>`) es el
  transporte HTTP de MPP.

## Pruebas

```sh
pnpm --filter kyp-mpp test
```

116 pruebas contra un evaluador real en memoria: cada rechazo de arriba, veredictos alterados y
repetidos, veredictos para otro monto, destinatario, pagador, token, riel y red, credenciales y
transacciones mal formadas, y el lado que paga sin firmar nada a menos que el veredicto sea un
permiso verificado.

## Licencia

Apache-2.0.
