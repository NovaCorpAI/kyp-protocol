# Agrega un riel

Un riel es una forma de pagar: x402, MPP, la API propia de una billetera, una red de tarjetas. El
veredicto de KYP no conoce ninguno. Dice quién le paga a quién, cuánto y por qué riel, y va
firmado. Poner KYP sobre un riel nuevo es responder cuatro preguntas sobre ese riel y escribir el
poco código que sale de las respuestas.

Esta guía usa [`packages/mpp`](../packages/mpp/README.es.md) como caso resuelto: KYP sobre MPP
(Machine Payments Protocol, cobro en Stellar) se agregó en un día, el 2026-12-22, sin tocar el
veredicto, el verificador ni las reglas del revisor.

Inglés: [ADD-A-RAIL.md](ADD-A-RAIL.md).

## Las cuatro preguntas

### 1. ¿Cómo se convierte un pago de este riel en un pago KYP?

Al revisor se le pregunta por `payer` (quién paga), `payee` (quién recibe), `amount` (monto) y
`rail` (riel). Escribe una función que los arme a partir de lo que el riel le entrega al pagador
antes de pagar.

- Las cuentas van en CAIP-10 (`stellar:testnet:G...`), los activos en CAIP-19, o `iso4217:CODE`
  en rieles fiat.
- `amount.value` es un entero como texto, en la unidad mínima del activo, con los decimales que el
  activo tiene en esa red. Si el riel cotiza "1.50", convierte de forma exacta o rechaza: nunca
  redondees.
- `rail` es `{ protocol: "<el nombre de tu riel>", network }`. El nombre lo eliges tú; tiene que
  ser el mismo en los dos lados.

En MPP esa función es `mppPayment`: lee el `request` del desafío (`amount`, `currency`,
`recipient`, `methodDetails.network`) y devuelve el pago por el que hay que preguntar. Unas 25 líneas.

### 2. ¿Cuál es la oferta, como texto?

Si quien cobra declara su precio antes del pago, el veredicto se puede atar a esa declaración: el
revisor calcula el hash del texto de la oferta (`offerHash`) y quien cobra rechaza un veredicto
emitido para otra oferta. Decide qué bytes son "la oferta" y usa los mismos en los dos lados.

En x402 es el `PaymentRequired` que envió quien cobra. En MPP es el objeto `request` del desafío
como texto JSON. Un revisor que además deba comparar el pago con la oferta tiene que saber leer
tu formato: el revisor de referencia lee ofertas x402 y MPP, y responde `OFFER_FORMAT_UNSUPPORTED`
para las demás (`offerMatch` en [`apps/evaluator-mcp/src/check.ts`](../apps/evaluator-mcp/src/check.ts)).
Un riel sin oferta se salta esta pregunta.

### 3. ¿Por dónde viaja el veredicto?

El pagador tiene un veredicto, y quien cobra o liquida tiene que recibirlo junto con el pago.
Busca el lugar que el riel deja para datos adicionales.

| Riel | Dónde va el veredicto |
| ---- | --------------------- |
| x402 | El miembro `extensions.kyp` del pago (especificación 7.2) |
| MPP | La cabecera `KYP-Verdict` de la solicitud, el JSON del veredicto en base64url (especificación 7.5) |
| API de una billetera | Un campo de la solicitud de retiro, o el cuerpo que se le envía a una compuerta puesta delante de la billetera |

### 4. ¿Quién rechaza un pago sin veredicto, y qué lee?

Esta es la pregunta que decide qué tan fuerte queda el resultado. Alguien que no sea el agente
tiene que pararse entre la firma y el dinero, y negarse. Ese alguien debe leer el pago desde
**lo que de verdad va a mover el dinero**, nunca desde lo que el agente dice sobre él:

- En x402 con una cuenta inteligente de Stellar, el contrato de política de la propia cuenta
  rechaza una transferencia que el revisor no cofirmó. Lo hace cumplir la cadena (especificación
  7.3). Es la forma más fuerte.
- En x402 en general, el facilitador verifica el veredicto contra la transferencia firmada antes
  de liquidar ([`apps/facilitator`](../apps/facilitator/README.md)).
- En MPP no hay facilitador, así que lo hace quien cobra: `createChargeGate` decodifica la
  transacción firmada de la credencial, saca de ahí pagador, destino, monto y token, y corre
  `verifyVerdict` con eso.
- En una billetera con custodia, una compuerta que guarda la credencial de la billetera paga solo
  lo que un veredicto válido permite ([`apps/fystack-gate`](../apps/fystack-gate)).

Después llama a `verifyVerdict` de `kyp-protocol` con el pago que leíste y las llaves de revisor
en las que confías, y recuerda qué veredictos ya dejaste pasar (`hasSettled`), para que un
veredicto pague una sola vez.

## Qué hay que escribir

| Pieza | En MPP | Tamaño |
| ----- | ------ | ------ |
| Conversión del pago | `mppPayment` | unas 25 líneas |
| Lado que paga: preguntar antes de firmar, adjuntar el veredicto | `kypMppClient` (`onChallenge`, `fetch`) | unas 90 líneas |
| Leer el pago desde lo firmado | `readTransfer` | unas 70 líneas |
| Lado que cobra: rechazar sin un veredicto que coincida | `createChargeGate`, `requireVerdict` | unas 75 líneas |
| Lector de ofertas en el revisor, si quieres que compare con la oferta | `offerMatch` | unas 15 líneas |
| Pruebas, con cada forma de pagar esquivándolo | `packages/mpp/test` | 116 pruebas |
| Una corrida que liquide dinero de prueba real | `pnpm demo:mpp` | 15 comprobaciones en la testnet de Stellar |

Errores tipados en cada rechazo (`{ code, message, hint }`), para que un agente pueda razonar
sobre por qué lo rechazaron. Agrega códigos propios para las fallas que solo tiene tu riel: MPP
agregó `KYP_VERDICT_MISSING`, `KYP_VERDICT_UNREADABLE`, `KYP_PAYMENT_UNREADABLE` y
`KYP_PUSH_UNSUPPORTED`.

## Las formas de esquivarlo, como pruebas

Un riel no está listo cuando el pago permitido pasa. Está listo cuando estos no pasan:

1. Un pago firmado sin veredicto.
2. Un veredicto que ya pagó una vez, enviado de nuevo.
3. Un veredicto válido por un monto menor, adjunto a un pago mayor.
4. Un veredicto válido para otro destinatario, otro pagador, otro activo u otra red.
5. Un veredicto firmado por una llave en la que quien cobra no confía.
6. Un veredicto vencido, y un veredicto `hold` o `block` presentado como si permitiera.
7. El revisor inalcanzable: el agente no debe pagar.
8. Un pago que la compuerta no puede leer (forma incorrecta, varias operaciones, una transacción
   envuelta para pagar la comisión): rechazar, no adivinar.
9. Cualquier modo del riel en que el dinero se mueve antes de que la compuerta lo vea: rechazarlo
   por su nombre, como se rechaza el modo "push" de MPP.

`pnpm demo:mpp` corre 1, 2, 3 y 7 contra la testnet de Stellar y comprueba en el libro contable
que no se movió dinero; las pruebas unitarias cubren el resto.

## Di qué tan fuerte es

Declara sin adornos, en el perfil que escribas, quién hace cumplir el veredicto en tu riel y qué
no detiene nada. La sección 7.5 dice de MPP que es más débil que el perfil de cuenta inteligente
de Stellar: ningún contrato revisa el veredicto, así que a un pagador que se salta al revisor y a
un cobrador que no pide veredicto no los detiene nada. Un perfil que exagera esto es peor que no
tener perfil.

Marca un perfil nuevo como provisional hasta que alguien de fuera del proyecto lo haya implementado.

## Lista de comprobación

- [ ] Conversión del pago, montos enteros exactos, identificadores CAIP
- [ ] El texto de la oferta definido, igual en los dos lados
- [ ] El lugar del veredicto en el mensaje
- [ ] Una compuerta que lee el pago desde lo firmado, no desde el agente
- [ ] `verifyVerdict` con llaves de confianza, y un registro de veredictos ya liquidados
- [ ] Las nueve formas de esquivarlo como pruebas
- [ ] Una corrida en una red de pruebas con hashes de transacción
- [ ] Una sección de perfil para la especificación que diga quién hace cumplir y qué no
- [ ] Pasos de testnet y de mainnet, y cuánto cuesta un pago, en el README del paquete
