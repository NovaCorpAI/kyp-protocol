# Un agente paga por MPP, bajo un veredicto de KYP

El mismo veredicto, en un segundo riel. Un agente le compra a un vendedor por el
[Machine Payments Protocol](https://mpp.dev) (método de cobro de Stellar) en testnet. Antes de
firmar le pregunta al evaluador del dueño de la cuenta; el vendedor no transmite nada sin ese
veredicto.

English: [README.md](README.md).

## Correrlo

```bash
pnpm install
pnpm demo:mpp
```

Sin llaves de API y sin configurar nada. La primera corrida crea dos cuentas de testnet con
friendbot, le da a la que paga 20 USDC de prueba comprados en el exchange de testnet, y guarda
ambas en `.state.json`, que git ignora. Cada corrida gasta 4 USDC de prueba.

## Quién corre dónde

| Proceso | Qué es | Llaves que tiene |
| --- | --- | --- |
| `apps/evaluator-mcp` | El evaluador del dueño, un servidor MCP. Política: solo este vendedor, USDC, 5 por pago como máximo, una persona decide sobre 2, y sobre 6 en un día | la llave del evaluador |
| `seller.ts` | Un servidor MPP de `mppx` y `@stellar/mpp`, con `requireVerdict` de [`kyp-mpp`](../../packages/mpp/README.es.md) delante de cada ruta pagada | ninguna que mueva fondos |
| `run.ts` | El agente: un cliente `mppx` con `kypMppClient` incorporado | la llave de la cuenta que paga |

Toda la integración de KYP del vendedor es un middleware por ruta. La del agente es una línea en
`Mppx.create`.

## Qué muestra

| Escena | Qué pasa | Dinero movido |
| --- | --- | --- |
| 1. El informe, 1 USDC | El evaluador permite, el agente firma, el vendedor liquida | 1 USDC, leído del ledger |
| 2. El conjunto de datos, 3 USDC | Retenido para el dueño, nada firmado. El dueño aprueba desde la línea de comandos del evaluador, el agente vuelve a preguntar y la compra se liquida | 0, después 3 USDC |
| 3. El archivo, 8 USDC | Bloqueado, `ABOVE_PAYMENT_CAP`, nada firmado | 0 |
| 4. Pagar esquivando a KYP | Un cliente MPP común con un pago bien firmado y sin veredicto: `403 KYP_VERDICT_MISSING`. El veredicto de la escena 1 enviado otra vez: `403 KYP_REPLAYED`. Un veredicto real por 1 USDC pegado a un pago de 1,5 USDC: `403 KYP_PAYMENT_MISMATCH` | 0 |
| 5. El presupuesto del día: las notas, 1,5 USDC | El evaluador ya permitió 5 de los 6 USDC del día (las compras 1 y 2, y el veredicto de 1 USDC de la escena 4, que cuenta mientras es válido): retenido, `ABOVE_DAILY_BUDGET`, nada firmado. El dueño lo rechaza | 0 |
| 6. Lo que se permitió y nunca se pagó | La consulta que hace el evaluador cuando un veredicto venció, corrida aquí contra el libro contable: encuentra la transferencia que pagó la compra 1, y ninguna para el veredicto de 1 USDC de la escena 4, cuyo monto volvería al día | 0 |
| 7. El evaluador está caído | `EVALUATOR_UNREACHABLE`, nada firmado | 0 |

Dieciocho comprobaciones. Cada saldo se lee de Horizon antes y después, no se calcula.

Corrida del 2026-12-25, con las siete escenas: 18 de 18. Liquidado en testnet:
[`99e104cd…4917005`](https://stellar.expert/explorer/testnet/tx/99e104cd61c19984a5de222eb00212707f5f3c1afdc524f4d34ccf2d14917005)
(1 USDC) y
[`f1e0cdab…ef54f95`](https://stellar.expert/explorer/testnet/tx/f1e0cdab9a0cfa271afedc0b07081fff1b208924e25f249fb3bfd834aef54f95)
(3 USDC).

Corrida del 2026-12-22, con las primeras cinco escenas: 13 de 13. Liquidado en testnet:
[`1758cd3a…cf6cd77`](https://stellar.expert/explorer/testnet/tx/1758cd3a5c9e15a203725c72f4bae5775e27f58a5ce931c194dadadb3cf6cd77)
(1 USDC) y
[`a9c6b7ca…5d39209`](https://stellar.expert/explorer/testnet/tx/a9c6b7cafa897562b1f619618fd21b37118870d05c0af8d82bbb3c5655d39209)
(3 USDC).

## Qué no muestra

La cuenta que paga aquí es una cuenta común de Stellar, porque con eso firma `@stellar/mpp`. La
escena 4 la rechaza la puerta del vendedor, no el ledger: a un vendedor sin puerta se le habría
pagado. En x402, `pnpm demo:agent` muestra el caso más fuerte, donde quien paga es una cuenta
inteligente y el propio ledger rechaza. Ver "Costos y qué puede salir mal" en
[`kyp-mpp`](../../packages/mpp/README.es.md).

Con `KYP_DEMO_VERBOSE=1` se ven los registros del evaluador y del vendedor.

Este ejemplo fija `@stellar/stellar-sdk` 15 porque `@stellar/mpp` 0.7 lo exige; el resto del
repositorio usa la 17.
