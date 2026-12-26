# Un revisor de nivel 2 que consulta a SafePay

El revisor propio de KYP trabaja en nivel 0: a quién se paga y cuánto. Este ejemplo es un
segundo revisor que llega a nivel 2 (especificación 5) consultando a
[SafePay](https://safepay.agentposhq.com) lo que el nivel 0 no ve: si el comercio es quien dice
ser, y si el pago sirve a la tarea que se le encargó al agente.

En simple: primero deciden la lista y el tope del dueño. Lo que pasa se consulta a SafePay. La
respuesta firmada de SafePay queda dentro de un veredicto normal de KYP, así que la billetera,
la tienda y la cuenta lo verifican igual que cualquier otro.

**SafePay es un producto anterior del mismo equipo de KYP** (público, MIT, construido en
noviembre de 2026, antes de este hackathon). Aquí se usa tal como está publicado y no es parte
del trabajo hecho en el período de postulación. Lo escrito en el período es este conector y este
revisor.

## Cómo correrlo

```bash
pnpm check:safepay          # contra un doble local: sin cuenta ni red
pnpm --filter kyp-safepay-evaluator-example test    # 64 pruebas
```

**El doble no es SafePay.** Copia el formato y la forma de firmar de SafePay (de
`safepay/connector.py` y `safepay/receipt.py`), con una llave desechable, y responde con tres
reglas fijas. Prueba que el conector verifica lo que recibe; no dice nada sobre qué tan bien
juzga SafePay. Para eso se corre contra SafePay mismo:

```bash
SAFEPAY_AGENT_KEY_FILE=/ruta/a/safepay.key node check.ts --live
```

La llave de agente se obtiene en <https://safepay.agentposhq.com/connect>. Se guarda en un
archivo fuera del repositorio; se lee de ese archivo y nunca se imprime.

## Qué verifica el conector antes de creerle a SafePay

1. La atestación está firmada por la llave que el dueño fijó (por omisión, la llave publicada
   de SafePay).
2. Su hash es el hash de su cuerpo, calculado como lo calcula SafePay.
3. Nombra el mismo monto en centavos, la misma moneda y el mismo beneficiario consultados.
4. Su veredicto es el que la respuesta declara, no movió dinero y no ha vencido.

Si algo de esto falla, o SafePay no responde, el veredicto es un **bloqueo** con un código que
dice por qué (`SAFEPAY_UNREACHABLE`, `SAFEPAY_REFUSED`, `SAFEPAY_MALFORMED`,
`SAFEPAY_ATTESTATION_INVALID`, `SAFEPAY_ATTESTATION_MISMATCH`). El nivel queda en 0: el
veredicto nunca declara una revisión que no corrió.

## Costos y límites, antes de usarlo

- **Cada consulta le cuesta a SafePay una búsqueda web y una llamada a un modelo:** entre 0,003
  y 0,009 dólares por decisión según su propia medición. El nivel 0 corre primero para que los
  pagos rechazados no cuesten nada.
- **Disponibilidad:** mientras SafePay esté caído, este revisor bloquea todos los pagos.
- **Solo centavos enteros.** SafePay trabaja en centavos. Un monto con fracción de centavo se
  rechaza, nunca se redondea.
- **Una retención no se resuelve aquí.** El veredicto lleva como referencia el identificador de
  la consulta de SafePay; la aprobación y el veredicto que la reemplaza, de `kyp-evaluator`, no
  están conectados a este ejemplo.
- **El estado propio de SafePay es solo sandbox** y no tiene clientes; ver su README.
- **Se corrió contra SafePay mismo el 2026-12-26** (`node check.ts --live`), con este resultado:
  el revisor llegó al servicio y la atestación firmada de cada respuesta verificó contra la llave
  publicada. La primera corrida dio `block` en los tres pagos que decide SafePay, porque sus
  reglas permitían solo `USD`; SafePay, un producto del mismo equipo, agregó entonces `USDC` a
  sus reglas y reparó su revisión de intención. La segunda corrida, el mismo día, dio: `allow` de
  nivel 2 para la tienda listada y el encargo dado, `hold MERCHANT_NOT_VERIFIED` para un
  destinatario que SafePay no pudo verificar, y `hold INTENT_NOT_MATCHED` para una compra que el
  dueño nunca pidió. SafePay decide esos tres con una búsqueda web y un modelo de lenguaje, así
  que otra corrida puede responder distinto; la prueba los imprime como `seen`, no como `ok`.
