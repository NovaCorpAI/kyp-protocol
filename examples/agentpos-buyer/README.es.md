# KYP delante de un comprador que no escribió

El comprador de [AgentPOS](https://github.com/NovaCorpAI/agentpos) compra en tiendas AgentPOS en la
testnet de Stellar, y el revisor KYP del dueño decide sobre cada pago antes de que salga. Los dos
lados son los paquetes tal como están publicados en npm (`@agentpos/mcp-buyer` y `@agentpos/site`,
0.1.11), sin modificar.

> **En simple.** AgentPOS permite que un agente de IA compre en una tienda en línea. Su comprador
> ya trae una regla de gasto propia, guardada dentro del programa del comprador. Esta demo agrega
> una segunda opinión que vive en otro lugar: el revisor del dueño. Cuando no coinciden, manda el
> revisor, y el pago no sale.

English: [README.md](README.md).

AgentPOS es del mismo equipo que KYP. Esto es una primera integración con un producto que existe
por su cuenta, no una evidencia de demanda de un tercero.

## Toda la integración

```ts
import { createBuyerFetch } from "@agentpos/core";
import { BuyerService } from "@agentpos/mcp-buyer";
import { createKypClient, kypX402Fetch } from "kyp-agent";

const kyp = createKypClient({ evaluatorUrl, trustedKeys: [evaluatorKey] });
let through = fetch;
const guarded = kypX402Fetch({ kyp, payer: buyerAccount, decimals: 7, fetch: (input, init) => through(input, init) });

const buyer = new BuyerService({
  profile,
  // AgentPOS deja elegir el fetch por el que salen sus pagos. Es todo lo que KYP necesita.
  payFetchFactory: (core, signer, limits, extensions, fetchImpl) => {
    through = fetchImpl ?? fetch; // el fetch con que AgentPOS observa sus propios pagos
    return createBuyerFetch(core, signer, limits, extensions, guarded);
  },
});
```

`kypX402Fetch` sirve para cualquier cliente x402 v2 que reciba un fetch, no solo para este. El
cliente lee el 402 de la tienda, firma y reintenta; el fetch protegido detiene ese reintento,
pregunta al revisor por el pago que el encabezado realmente lleva, y lo envía solo con un `allow`
verificado, con el veredicto adjunto. Una retención o un bloqueo lanzan `KypPaymentRefused` y la
solicitud nunca se envía.

## Cómo correrla

```bash
pnpm install
pnpm demo:agentpos
```

Sin llaves y sin configurar nada. La primera corrida crea cuatro cuentas desechables de testnet y
compra USDC de prueba con XLM de prueba; toma uno o dos minutos. Cinco procesos: el revisor, un
facilitador x402 común, dos tiendas y el comprador.

## Las escenas

El mandato del comprador: 10 USDC por pago, 50 al día, cualquier tienda. La política del dueño en
el revisor: una sola tienda, 5 USDC por pago, sobre 2 decide una persona, y un comprador con dos
pagos detenidos en una hora queda vigilado.

| # | Qué intenta el comprador | Mandato | Revisor | Resultado |
| --- | --- | --- | --- | --- |
| 1 | Café en grano, 1 USDC | sí | `allow` | Pagado; la tienda crea la orden |
| 2 | Un molinillo, 3 USDC | sí | `hold` | No se envía. El dueño aprueba y la misma compra se paga |
| 3 | Una máquina de espresso, 8 USDC | sí | `block`, `ABOVE_PAYMENT_CAP` | No se mueve nada |
| 4 | Café en una tienda que el dueño nunca listó | sí | `block`, `PAYEE_NOT_ALLOWED` | Nada llega a esa tienda |
| 5 | Otra vez el café de 1 USDC de la escena 1 | sí | `hold`, `AGENT_UNDER_WATCH` | El revisor guardó los dos pagos detenidos con su nombre y ahora le pregunta todo al dueño |
| 6 | Café, con el revisor caído | sí | ninguno | `EVALUATOR_UNREACHABLE`: sin revisor no hay pago |

Dieciocho comprobaciones. Cada saldo se lee del libro contable.

## Observado en testnet

Corrida del 2026-12-26 (UTC): 18 de 18. Comprador
`GARG6XLZAQDCH5XJZI4XNB4SAFHBBCOJKAISD7PW3G4IXFXN2422AGRJ`, tienda
`GBV73DRWR4UOTLNMMHC2CR3RPNBPCEEZT64H7I63JAQX7TGO4FXSKRSW`.

| Escena | Transacción |
| --- | --- |
| 1, café, 1 USDC | `682b10d33107c39c02e409414bf2433f9818a83651ff5a84dc357881cacf0bcd` |
| 2, molinillo tras la aprobación, 3 USDC | `aaeca0e05ffb12e852bdf9afa8e676fe77226e60846de22f70b2d12c6da10e52` |
| 5, café tras la aprobación, 1 USDC | `4bfb2464a4226f9f28e96a5fc2c9c2270c252aaa1942508cbbb6e68cb6272c87` |

En la primera corrida una compra falló porque se cortó una conexión local al pedirle un carro a la
tienda; ahora la demo pide el carro una segunda vez, lo que no mueve dinero. Una corrida posterior
falló en la escena 3 porque la cuenta de prueba tenía 6 USDC: el cliente x402 simula la
transferencia al firmar, antes de preguntarle a KYP, así que un pago que la cuenta no puede cubrir
falla ahí, como error y no como veredicto. Ahora la demo mantiene la cuenta con fondos para eso. La
corrida siguiente: 18 de 18.

## Contra una tienda pública

`public.ts` corre la misma integración contra una tienda AgentPOS en internet, en la red en que
esa tienda liquida. Levanta un revisor con una política para esa sola corrida: la cuenta que paga,
la billetera de la tienda, 5 USDC por pago como máximo y una persona sobre 1,5.

```bash
cd examples/agentpos-buyer
node public.ts --store https://demo.agentposhq.com --payer <dirección G...> --dry-run
```

La corrida de prueba le pregunta a la tienda cuánto cobra y al revisor qué decidiría. No firma
nada, no necesita llave y no mueve dinero. Contra la tienda demo de AgentPOS, que liquida en
**mainnet**, el 2026-12-26:

```
store     AgentPOS Demo Store, https://demo.agentposhq.com, settles on stellar:pubnet
allow     1 USDC, Apoya AgentPOS
hold      2 USDC, Guia de campo AgentPOS (digital): ABOVE_REVIEW_THRESHOLD
allow     1 USDC, Pack de stickers AgentPOS (digital)
```

Para comprar un artículo de verdad, el dueño de la cuenta lo corre en su propia terminal:

```bash
export KYP_BUYER_SECRET=...                       # la llave secreta de la cuenta que paga; no se pega en ningún otro lugar
export KYP_RPC_URL=https://mainnet.sorobanrpc.com # cualquier RPC de Soroban para mainnet
node public.ts --store https://demo.agentposhq.com --item apoya-agentpos-ap-support --mainnet
```

Antes de hacerlo, en mainnet:

- **Gasta USDC reales.** Sin `--mainnet` se niega a partir, y nunca paga más de 5 USDC, pida lo
  que pida la tienda. El artículo más barato de la tienda demo cuesta 1 USDC.
- **La cuenta que paga** necesita una línea de confianza de USDC y el precio en USDC. La comisión
  de red la paga el facilitador de la tienda. No puede ser la billetera de la propia tienda.
- **La llave se queda en tu terminal.** El programa la lee del entorno, se la entrega al firmante
  de AgentPOS y no la pasa al proceso del revisor.
- **Nada de esto está auditado.** El protocolo es un borrador v0; trata el monto como dinero que
  puedes perder.
- **¿Tu billetera no exporta la llave?** `node wallet.ts new` crea una cuenta pagadora en tu
  computador y guarda su llave en un archivo que git ignora; le envías 3 XLM, corres
  `node wallet.ts trust --mainnet`, le envías los USDC, y `public.ts` la usa sin configurar nada.

### Observado en mainnet, 2026-12-26

Lo corrió el dueño de la cuenta. El revisor permitió el artículo de 1 USDC, el comprador publicado
de AgentPOS pagó y la tienda creó la orden `ord_K79tmdV50AH8`.

| | |
| --- | --- |
| Transacción | [`ae9d8a795b319bb8f3ad06aebb806acd9985f0dec3ade190f334a42fd6e7a303`](https://stellar.expert/explorer/public/tx/ae9d8a795b319bb8f3ad06aebb806acd9985f0dec3ade190f334a42fd6e7a303), ledger 66201010 |
| Transferencia en el libro contable | 1,0000000 USDC desde `GCEHW5XKQECQ6G5UBPK6W6B3N3HXT7MG5LSZRLJH7RYBBN7VQ7ENZLW6` a la billetera de la tienda `GDTD355XEM6S5DAZGZUO46I3X6YYB4EBHP2UPKA6F7NVGTRCQ7SZNG5P` |
| Saldo de USDC de la tienda | 0,0404505 antes, 1,0404505 después |

Una compra, un permiso. La retención y el bloqueo no se ejercitaron con dinero en mainnet: en
mainnet son las respuestas del revisor en la corrida de prueba de más arriba.

## Qué prueba esto y qué no

- **Sí prueba:** un comprador que KYP no escribió queda cubierto con unas pocas líneas y sin
  cambiarlo a él ni a la tienda, y la política del dueño se sostiene donde el mandato propio del
  comprador habría pagado.
- **La consulta corre en el proceso del comprador.** Un comprador comprometido puede saltársela, y
  estas tiendas liquidarían: usan un facilitador común y no piden veredicto. Para hacerlo cumplir
  donde está el dinero, se paga desde una cuenta inteligente que exige la firma del revisor o se
  liquida por el facilitador KYP, como hace [`examples/agent-store`](../agent-store/README.md) con
  este mismo paquete de tienda.
- **El cliente ya firmó cuando se le pregunta a KYP.** Lo que se detiene es que el pago firmado
  llegue a la tienda. La firma vence sola en pocos minutos.
- **Las seis escenas se liquidaron en testnet,** contra tiendas locales. En mainnet se liquidó una
  compra permitida de 1 USDC contra la tienda demo pública de AgentPOS; no se intentó nada más ahí.

## El dueño decide en el teclado

Cuando el revisor retiene un pago, `public.ts` se detiene y le pregunta al dueño. Solo la
palabra `approve` deja pasar el pago; cualquier otra lo rechaza y no se envía nada. La pregunta
se hace en la terminal de quien corrió el programa, donde el proceso del agente no puede
responder.

## Dos catálogos de Impulsa, en testnet

```bash
pnpm demo:impulsa
```

Impulsa es una plataforma de tiendas chilenas pequeñas **hecha por el mismo equipo de KYP**. Dos
de sus tiendas, TecNova y DulceNova, publican un catálogo de AgentPOS. Esta corrida lee esos dos
catálogos en vivo (solo lectura), arma con ellos dos tiendas AgentPOS locales en Stellar testnet
con billeteras de prueba, y manda al comprador de AgentPOS a cada una con KYP por delante. El
artículo que ambas venden cuesta 5 USDC, más de lo que el dueño deja gastar al agente por su
cuenta, así que el revisor lo retiene. En la primera tienda el dueño aprueba y el pago se
liquida; en la segunda el dueño rechaza y nada se mueve. 4 de 4 comprobaciones, cada una leída
del registro de la red.

Lo que esto no es: a las tiendas de Impulsa en vivo no se les pagó ni se las modificó, no se
movió dinero real, y no es demanda de un tercero. Muestra que KYP lee un catálogo que no
escribió y que un pago retenido espera a su dueño.
