# kyp-agent

KYP para el lado que paga. Antes de un pago, tu agente le pregunta al revisor del dueño; este
paquete hace la llamada, comprueba la respuesta y deja que el pago ocurra solo cuando un veredicto
verificado lo permite. Todo lo demás es un bloqueo, con un código que dice por qué.

> **En simple.** A un agente que puede pagar se lo puede convencer de pagar. Con este paquete la
> billetera del agente le pregunta primero a un segundo programa, independiente, y tampoco le cree
> de palabra: comprueba la firma y que la respuesta habla de este pago exacto.

English: [README.md](README.md).

## Instalar

```sh
npm install kyp-agent
```

Node 22.5 o superior.

## Tres líneas en un cliente x402

```ts
import { createKypClient, payWithKyp, withVerdict, x402Payment } from "kyp-agent";

const kyp = createKypClient({
  evaluatorUrl: "https://evaluator.example/mcp", // el revisor del dueño, por MCP
  trustedKeys: ["<la llave pública del revisor>"], // las únicas llaves a las que esta billetera les cree
});

// `accepted` es la opción que elegiste de la respuesta 402 de la tienda.
const payment = x402Payment({ payer: myAccount, accepted, decimals: 7 });

const result = await payWithKyp(kyp, payment, async ({ verdict }) => {
  const payload = withVerdict(await buildX402Payload(accepted), verdict); // tu cliente x402, sin cambios
  return send(payload);
});

if (result.outcome === "held") remember(result.review); // decide el dueño; se vuelve a preguntar con eso
if (result.outcome === "blocked") report(result.code); // no se pagó nada
```

`pay` nunca se llama ante una retención o un bloqueo. Si `pay` falla, el resultado es `blocked` con
código `PAY_FAILED`: no se informa como pagado nada que no haya vuelto.

## Una línea en un cliente que no escribiste

La mayoría de los clientes x402 reciben el fetch por el que envían. Con este, ningún pago sale sin
el `allow` del revisor:

```ts
import { wrapFetchWithPayment } from "@x402/fetch";
import { createKypClient, kypX402Fetch, KypPaymentRefused } from "kyp-agent";

const kyp = createKypClient({ evaluatorUrl, trustedKeys: [evaluatorKey] });
const pay = wrapFetchWithPayment(kypX402Fetch({ kyp, payer: myAccount, decimals: 7 }), x402client);

try {
  await pay("https://store.example/checkout", { method: "POST" });
} catch (error) {
  if (error instanceof KypPaymentRefused) report(error.decision, error.code); // "hold" o "block": el pago no se envió
}
```

El cliente lee el 402, firma y reintenta. `kypX402Fetch` detiene ese reintento, pregunta al revisor
por el pago que el encabezado `PAYMENT-SIGNATURE` realmente lleva, y lo envía solo con un `allow`
verificado, con el veredicto adjunto. Tras una retención, pagar lo mismo otra vez pregunta qué
decidió el dueño; el fetch recuerda la referencia, o la toma de `reviewFor`. Falla cerrado: un
encabezado que no puede leer, un pago x402 v1 o un revisor ausente, y no se envía nada.
[`examples/agentpos-buyer`](../../examples/agentpos-buyer/README.es.md) lo pone delante del
comprador de AgentPOS, sin modificarlo, en testnet.

## Partir en cinco minutos

Hace falta un revisor. En una terminal:

```sh
npx kyp-evaluator init mi-revisor        # escribe evaluator.seed y policy.json, muestra la llave pública
# edita mi-revisor/policy.json: la cuenta que paga y la cuenta a la que puede pagar
KYP_EVALUATOR_SEED_FILE=mi-revisor/evaluator.seed KYP_POLICY_FILE=mi-revisor/policy.json npx kyp-evaluator
```

En otra, con [`examples/quickstart.ts`](examples/quickstart.ts):

```sh
node quickstart.ts http://127.0.0.1:4810/mcp <llave pública> <cuenta que paga> <cuenta que cobra>
```

Responde `allow` para 1 USDC, `held ABOVE_REVIEW_THRESHOLD` para 3 y `blocked ABOVE_PAYMENT_CAP`
para 8.

## Costos y riesgos, antes de depender de esto

- **Costo.** Una llamada HTTP al revisor por pago, sin comisión y sin tocar la cadena. El paquete
  no guarda llaves ni mueve dinero.
- **Protege a una billetera honesta de un modelo engañado.** La comprobación corre en el proceso de
  la billetera. Un proceso comprometido puede saltársela; ese caso se cubre donde está el dinero,
  con una cuenta o un facilitador que rechaza un pago sin veredicto. Se usan los dos.
- **El revisor corre donde el agente no alcance su llave**, por HTTP.
- **Disponibilidad.** Si el revisor está caído, los pagos se detienen. Es la falla buscada.
- **Mainnet.** Nada aquí depende de la red: la red va en el pago que describes. El protocolo es un
  borrador v0 sin revisión externa.

## Pruebas

`pnpm --filter kyp-agent test`: 108 pruebas (33 sobre `kypX402Fetch`) contra el revisor real y contra revisores ausentes,
rotos o que mienten, en memoria y por HTTP.

Licencia: Apache-2.0.
