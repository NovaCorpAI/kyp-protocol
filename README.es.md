# KYP: Know Your Payment

Un protocolo abierto para revisar el pago de un agente de IA **antes** de que ocurra.

KYA (Know Your Agent) dice quién es el agente. KYP dice si este pago debe ocurrir: a quién, para
qué, bajo qué política y a qué precio.

En la práctica es una billetera de agente con límites reales. El agente paga por x402 o por MPP
en Stellar, solo a los destinatarios que su dueño aprobó, con un tope por pago y un techo por día
que la propia red hace cumplir, y decide una persona sobre cierto monto o cuando el presupuesto
del día se usó. Cada decisión es una respuesta firmada que cualquiera puede verificar.

[Read in English](README.md)

**Video de la demo (3 min, audio en español, subtítulos en inglés):** <https://youtu.be/5SgvnSxArRI>

**Demo en vivo (testnet):** <https://kyp-protocol.agentposhq.com/es>. Crea una cuenta con passkey, dale a
un agente permiso para gastar hasta 5 USD, míralo pagar, ser bloqueado, y quítale el permiso.

## La idea en un minuto

Un agente que puede pagar también puede ser engañado para pagar. KYP pone una revisión
independiente entre el agente y el dinero:

1. Antes de pagar, el agente le pregunta a un **revisor** que no controla.
2. El revisor firma un **veredicto** para ese pago exacto: `allow`, `hold` o `block`.
3. El pago solo se liquida si el veredicto viaja con él. En Stellar la propia red rechaza una
   transferencia que el revisor no firmó, y rechaza cualquier monto sobre el tope del dueño.

El dueño conserva las llaves. El agente tiene un permiso acotado que el dueño puede quitar cuando
quiera.

## Pruébalo en dos minutos

```bash
git clone https://github.com/NovaCorpAI/kyp-protocol.git
cd kyp-protocol
pnpm install       # cerca de un minuto
pnpm demo          # el protocolo en la testnet de Stellar: 10 de 10 pasos
pnpm demo:agent    # un agente compra, lo engañan, lo vigilan y lo detienen: 21 de 21 comprobaciones
pnpm demo:mpp      # el mismo veredicto por un segundo riel, MPP: 18 de 18 comprobaciones
pnpm demo:agentpos # KYP delante de un comprador que no escribió, AgentPOS: 18 de 18 comprobaciones
```

Node 22.18 o posterior y pnpm. Sin llaves, sin cuentas y sin configurar nada: las demos crean
cuentas desechables de testnet e imprimen un enlace al explorador por cada pago liquidado. Cada
una tarda entre uno y dos minutos, y avisa cuando la red la hace esperar. El detalle está en
[Cómo correrlo](#cómo-correrlo); lo que ya está en la cadena, en la sección siguiente.

## Corrido en la mainnet de Stellar

> **En simple.** Esta es la prueba de que funciona con dinero real y no solo en un laboratorio. Cada fila es un intento de pago: los que dicen "liquidado" pasaron, y los que dicen "rechazado" los frenó la propia red. Los enlaces abren un explorador público donde cualquiera puede comprobarlo. Una segunda corrida, desde una cuenta creada con passkey, está descrita en Estado.

El 2026-12-14 la secuencia completa corrió en mainnet con fondos del propio dueño (6 USDC, todos de
vuelta en su billetera al terminar). **El contrato de política no está auditado.**

| Paso | Resultado | En la red |
| ---- | --------- | --------- |
| Contrato de política | desplegado | [`CDV4TB…QB2F`](https://stellar.expert/explorer/public/contract/CDV4TBUAMTG62VGGDPWLDH23YNHU5RSIEMTM46XWQMO2WGOOEOLQQB2F) |
| Cuenta inteligente, regla con tope de 5 USD | desplegada | [`CCWQOV…47TD`](https://stellar.expert/explorer/public/contract/CCWQOVMC64DN742I3UQQWBWUSA4MTWSAAIU2PCVWP2ECOI6JLYO647TD) |
| 6 USDC, sobre el tope, con veredicto `allow` | rechazado por el contrato (`#4211`) | no se envió nada |
| 1 USDC con veredicto | liquidado | [`75261be7…65d1e8`](https://stellar.expert/explorer/public/tx/75261be74d10a80eee3ecf641eb69675776e05012bd58d2f2f817a60d565d1e8) |
| 1 USDC por el facilitador x402 de KYP | liquidado | [`985349bf…9e0a80`](https://stellar.expert/explorer/public/tx/985349bf758baf7371f78cebfe9baa651db8f1f2cf87640551d3dc663c9e0a80) |
| El mismo pago enviado otra vez | rechazado (`KYP_REPLAYED`) | no se envió nada |
| 1 USDC sin la firma del revisor | rechazado por el contrato (`#4205`) | no se envió nada |
| Los 4 USDC restantes | devueltos al dueño | [`d3bec727…f6bdc2`](https://stellar.expert/explorer/public/tx/d3bec72731b7a703ed402dd936077ffea9ecd8f0c8680a3d74f1f46bd6f6bdc2) |

El 2026-12-28 se agregó a esa misma regla un techo por día, otra vez con fondos del propio dueño
(2 USDC, ambos de vuelta en su billetera). **`kyp-daily-limit` tampoco está auditado.**

| Paso | Resultado | En la cadena |
| ---- | --------- | ------------ |
| Contrato del techo diario, la compilación que corre en testnet (`ecbf676a…975e`) | desplegado | [`CDCFQM…FKLF`](https://stellar.expert/explorer/public/contract/CDCFQMCKVOZ4UEUJTM7EPUJZWS2HUVNXAZZZBRCPLTGJVKYDLSAPFKLF), en [`c8309190…ca8a`](https://stellar.expert/explorer/public/tx/c830919025d533db8dc28b53e6452c81d1fd078c8a9d46df12a0fc4a5a00ca8a) |
| Techo de 1 USDC por día móvil agregado a la regla | hecho por el dueño | [`4021b0d6…2a3d`](https://stellar.expert/explorer/public/tx/4021b0d691dfc58c61f4ba4b9c33136889b2c8cf655747eff7054584d4462a3d) |
| 1 USDC con veredicto | liquidado | [`c5839fea…97ed`](https://stellar.expert/explorer/public/tx/c5839feab0dfb8377dcd7ce467874d11bbaad41614f1ecfcd9f1e4e0c6a497ed) |
| 1 USDC más con un veredicto válido, bajo el tope de 5 USD, con saldo para cubrirlo | rechazado por la red (`#3221`) | nada enviado |
| El USDC restante | devuelto al dueño | [`e4a0e79a…69ef`](https://stellar.expert/explorer/public/tx/e4a0e79aff2db2e6c1888564737fc9f7090f4485ef02d474afb53123ffd669ef) |

Los comandos, costos y direcciones están en [`examples/testnet-probe`](examples/testnet-probe/README.md)
(en inglés).

## Qué es

> **En simple.** KYP son tres cosas que calzan entre sí: una nota firmada que dice si un pago puede ocurrir, una forma de enviar esa nota junto con el pago, y un candado en la cuenta del dueño que no se abre sin ella.

1. **Un formato de veredicto.** Un revisor independiente firma `allow`, `hold` o `block` para un
   pago exacto: quién paga, a quién, monto, activo y vencimiento. Cualquiera puede verificarlo sin
   conexión con la llave pública del revisor.
2. **Un transporte.** El veredicto viaja con el pago como extensión de x402. Un agente lo pide con
   una herramienta MCP, `kyp_check_payment`.
3. **Cumplimiento en la red.** En Stellar, un contrato de política en la cuenta inteligente del
   dueño exige la firma del revisor en la transferencia y limita su valor en USD. Sin ambas cosas,
   la red rechaza el pago. Un segundo contrato de política agrega un techo por día.

KYP no dice cómo decide un revisor. Un motor de reglas y un sistema que además verifica al comercio
y revisa la intención emiten el mismo formato, en distintos niveles de conformidad.

## Para quién es

> **En simple.** Hay tres tipos de personas que cargan el riesgo de un agente que paga, y cada una conecta KYP en un lugar distinto.

| Tú | Hoy | Con KYP |
|---|---|---|
| Le diste una billetera a un agente | Los únicos límites son los de la billetera: un saldo, a veces un tope. Un anuncio envenenado o un agente comprometido gastan dentro de ellos | Tu revisor firma cada pago antes de que ocurra, contra tus destinatarios, tu tope por pago, tu presupuesto del día y tu umbral de revisión. En Stellar la cuenta rechaza una transferencia que el revisor no firmó |
| Le vendes a agentes por x402 | No puedes distinguir a un agente que compra para su dueño de uno al que engañaron para comprar | Liquidas solo los pagos que traen un veredicto de un revisor en el que confías, atado a tu oferta exacta. Una tienda AgentPOS sin modificar lo hace con un ajuste: la dirección del facilitador |
| Operas una billetera, un servicio de custodia o un facilitador | Tus controles no llevan lo que el dueño quería para este pago, y el servicio siguiente no los puede comprobar | Una llamada a `verifyVerdict` en el paso donde ya puedes negarte. El veredicto va firmado, así que quien viene después también lo puede comprobar |

KYP no reemplaza a x402, a un límite de gasto ni a la identidad de un agente: responde lo que
ellos dejan abierto. La comparación, pregunta por pregunta, está en
[kyp-protocol.agentposhq.com/es/who](https://kyp-protocol.agentposhq.com/es/who).

## Construido sobre el ecosistema Stellar

> **En simple.** KYP no reinventa lo que ya existe. Esta tabla muestra las herramientas de Stellar sobre las que se apoya y qué hace cada una.

| Pieza | Para qué | Estado |
| ----- | -------- | ------ |
| Cuentas inteligentes de OpenZeppelin (`stellar-accounts` 0.8.0) | La cuenta del dueño y sus reglas por agente | Mainnet y testnet |
| Oráculo Reflector | Valorar el pago en USD para el tope | Mainnet y testnet |
| x402 en Stellar | Llevar el veredicto junto al pago | Mainnet y testnet |
| MPP en Stellar (`@stellar/mpp`, cobro) | Un segundo riel para el mismo veredicto: el agente pregunta antes de firmar, el vendedor rechaza un pago sin veredicto | Testnet (2026-12-22) |
| Passkeys (`smart-account-kit`) | El dueño crea, delega y revoca con una passkey | Testnet, en la demo en vivo; mainnet, desde la consola local |
| Custodia en garantía de Trustless Work | Un veredicto `hold` envía los fondos a una garantía que una persona libera o devuelve | Testnet: por script y en la demo alojada |

## Estado

> **En simple.** Qué está terminado, qué está probado y qué falta, sin redondear hacia arriba. Si lees una sola línea: funciona y ya movió dinero real, pero nadie fuera del equipo lo ha auditado todavía.

Borrador de trabajo con una implementación de referencia. **Nada aquí está auditado.** La
especificación está en v0 y va a cambiar.

| Pieza | Estado |
| ----- | ------ |
| Especificación v0 (`spec/kyp-v0.md`) | Borrador |
| Vectores de conformidad (`vectors/`) | 205 (149 de veredictos, 56 de reportes de incidencias), que pasan tres implementaciones: TypeScript, Python y Rust. CI además las compara en cada push con 5.000 veredictos y reportes al azar cada una; el 2026-12-27 se corrieron 200.000 contra cada una |
| Verificador y emisor en TypeScript (`packages/kyp`) | 628 pruebas, incluidos todos los vectores y una por cada regla del formato; prueba de mutación 94,6 %, 99,7 % de las líneas cubiertas; firma y verifica reportes de incidencias (especificación 8.1) desde la 0.0.2 |
| El lado que paga (`packages/agent`) | `kyp-agent`: pregunta, verifica y paga solo con un allow verificado, y un fetch que protege cualquier cliente x402; 108 pruebas |
| Contrato de política Soroban (`contracts/kyp-policy`) | 28 pruebas unitarias; desplegado en testnet y mainnet |
| Contrato del techo diario (`contracts/kyp-daily-limit`) | La política de límite de gasto de OpenZeppelin sin el evento que los facilitadores x402 rechazan; 26 pruebas unitarias; en testnet desde el 2026-12-25 y en mainnet, en una regla, desde el 2026-12-28 |
| Facilitador KYP (`apps/facilitator`) | Servicio x402 (`/verify`, `/settle`, `/supported`); 37 pruebas; liquidó en testnet y mainnet |
| Revisor sobre MCP (`apps/evaluator-mcp`) | La herramienta `kyp_check_payment` sobre un archivo de política de nivel 0 (destinatarios permitidos, tope por pago, presupuesto por día, umbral de revisión); ata el veredicto y agrega la segunda firma en transferencias de cuentas inteligentes; registra los pagos retenidos para que el dueño los apruebe o rechace; devuelve al día lo que permitió y nunca se pagó; le pone nombre a lo que tuvo que frenar y, con suficiente, deja al agente bajo vigilancia o lo detiene hasta que el dueño lo reanude; a un cliente que pasa su límite de solicitudes le responde 429 con `Retry-After`; 262 pruebas; liquidó en testnet desde un agente real (`examples/agent-mcp`) |
| KYP sobre MPP (`packages/mpp`) | Gancho del cliente y puerta del vendedor para el método de cobro de Stellar; 116 pruebas; dos pagos liquidados en testnet (2026-12-22). No está en mainnet ni se exige en la cadena: ver su README |
| Consola del dueño y demo alojada (`apps/site`) | En vivo sobre testnet |

Lo que falta:

- No hay auditoría ni compilación verificable que ate el contrato desplegado a este código.
- El techo diario corrió en mainnet una vez (2026-12-28): una regla, un techo de 1 USDC, un pago
  liquidado y el siguiente rechazado. Cuenta en unidades del token, no en USD, y
  `kyp-daily-limit` no tiene más revisión que sus pruebas.
- El revisor MCP es de nivel 0. El dueño resuelve un `hold` desde la línea de comandos del revisor
  o desde su página local, y un webhook puede avisarlo; nada envía una notificación al teléfono ni
  un correo. Se conectó a un
  anfitrión de agentes, Claude Code, en testnet (2026-12-18); no se probó con otro.
- Pagos retenidos en la demo alojada: retener, liberar y devolver corrieron en el servicio en
  vivo sobre testnet (2026-12-14). Desde una cuenta creada con passkey se aprobó y liberó un pago
  retenido, y otro se rechazó y se devolvió (2026-12-15).
- Las passkeys corrieron una vez en mainnet, desde la consola local del dueño (2026-12-20), con
  fondos del propio dueño y tope de 5 USD: cuenta `CCTI7IKCYPQ6SXG56VU4DAUBJUO42NVMTMQFEMU2BPO3KD3IODI2UX4T`
  creada con passkey y fondeada con 5 USDC, una regla delegada al agente, 1 USDC pagado con un
  veredicto `allow`, el agente solo rechazado (`#4205`), la regla revocada, el mismo pago rechazado
  después de revocar (`#3000`) y los 4 USDC restantes retirados por la passkey. Comisiones de red
  de toda la corrida: 0,5377744 XLM, pagadas por la operadora. Hashes en `docs/BUILDING-BLOCKS.md`.
  La demo alojada sigue en testnet, y la cuenta tiene una sola passkey y ningún firmante de
  recuperación.

## Qué se construyó y cuándo

Cada commit tiene su fecha en el historial (`git log --date=iso`). Las horas de abajo son UTC-3.

Este repositorio continúa [NovaCorpAI/kyp](https://github.com/NovaCorpAI/kyp), con el mismo
historial y los mismos hashes de commit. Ese repositorio quedó congelado el 2026-12-21 como la
entrega a la hackathon Build Your Bridge, cuyo plazo venció el 2026-12-20; el trabajo posterior a
esa fecha se sube aquí.

**Antes del 2026-12-14 13:00** (del 2026-12-01 al 2026-12-13, 15 commits): el borrador v0 de la
especificación, el verificador en TypeScript y los vectores de conformidad, el contrato Soroban de
política, la sonda de testnet, la compuerta del facilitador x402 y su servicio HTTP, las
retenciones en un depósito en garantía de Trustless Work, la demo con una tienda AgentPOS, y la
consola del dueño con passkey y la demo alojada en testnet.

**Desde el 2026-12-14 13:00** (`git log --since="2026-12-14T13:00:00-03:00"`):

| Fecha | Qué | Dónde |
|---|---|---|
| 12-14 | La corrida en mainnet con 6 USDC, registrada con sus transacciones | `examples/testnet-probe/README.md` |
| 12-14 | Límite de uso en la demo alojada; pagos retenidos en ella, aprobados o rechazados por el dueño | `apps/site/src/api` |
| 12-14 | El revisor como servidor MCP, herramienta `kyp_check_payment` | `apps/evaluator-mcp` |
| 12-15 | Pagos retenidos aprobados y rechazados desde una cuenta creada con passkey; guía para conectar una billetera o una tienda | `docs/` |
| 12-16 al 12-18 | Fystack: un agente que le pregunta a KYP antes de pagar, el aprobador del cofirmante y la compuerta de pagos, corridos en el sandbox de Fystack sobre testnet | `apps/fystack-approver`, `apps/fystack-gate`, `examples/fystack-pay` |
| 12-18 | La página de piezas conectadas con comprobaciones en vivo contra la red | `apps/site` |
| 12-18 | Demo de un comando desde un clon limpio, e integración continua | `examples/testnet-probe/demo.ts`, `.github/workflows/ci.yml` |
| 12-18 | El revisor MCP agrega la segunda firma al pago que permitió; el monedero de un agente, la tienda de un atacante y Claude Code como agente | `apps/evaluator-mcp/src/stellar.ts`, `examples/agent-mcp` |
| 12-18 | El dueño aprueba o rechaza un pago retenido y el agente recibe el veredicto que lo reemplaza | `apps/evaluator-mcp/src/reviews.ts` |
| 12-18 | Una página local para esas decisiones y un webhook cuando un pago queda retenido | `apps/evaluator-mcp/src/owner.ts` |
| 12-18 | JSON Schema del veredicto, un comando de conformidad para otras implementaciones y una tabla de amenazas en la especificación | `spec/schema`, `packages/kyp/scripts/conformance.ts`, `spec/kyp-v0.md` sección 9.1 |
| 12-19 | Un segundo verificador, en Python, escrito solo desde la especificación. Pasó 32 de 33 vectores en su primera corrida; las diferencias que dejó a la vista se resolvieron en la especificación y se agregaron seis vectores | `implementations/python`, `spec/kyp-v0.md`, `vectors/` |
| 12-18 | Revisión propia del contrato de política, con sus límites conocidos fijados por pruebas | `SECURITY.es.md`, `contracts/kyp-policy/src/test.rs` |
| 12-19 | El sitio como una página por tema | `apps/site` |
| 12-20 | La consola del dueño con passkey en mainnet: cuenta creada, regla delegada, pago, revocación y saldo recuperado | `examples/owner-passkey` |
| 12-21 | Este repositorio y su sitio; el verificador instalable como paquete en TypeScript y en Python | `packages/kyp`, `implementations/python` |
| 12-22 | `kyp-agent` para el lado que paga, el revisor como comando (`npx kyp-evaluator init`) y los tres paquetes de TypeScript en npm | `packages/agent`, `apps/evaluator-mcp` |
| 12-22 | Un segundo riel: KYP sobre MPP, cobro en Stellar, con dos pagos liquidados en testnet | `packages/mpp`, `examples/mpp-charge`, `spec/kyp-v0.md` sección 7.5 |
| 12-24 | Los dos verificadores comparados con veredictos al azar en CI; pruebas del puente de WebAuthn; un revisor propio de un archivo; las guías para escribir un revisor y agregar un riel | `packages/kyp/scripts/cross.ts`, `examples/custom-evaluator`, `docs/` |
| 12-24 | `kyp-mpp` y `kyp-evaluator` 0.0.2 en npm | `packages/mpp` |
| 12-24 | `kyp-verify` 0.0.1 en PyPI | `implementations/python` |
| 12-25 | Presupuesto diario en el revisor: sobre él decide el dueño, y lo que se permitió y nunca se pagó vuelve a él. Un techo por día que hace cumplir la red, como segundo contrato de política, en testnet. Las demos avisan cuando la red las hace esperar. `kyp-evaluator` 0.0.3 en npm | `apps/evaluator-mcp`, `contracts/kyp-daily-limit`, `examples/` |
| 12-25 | El revisor recuerda: diez incidencias con nombre y evidencia, una regla de postura en la política (vigilado, luego detenido, reanudado por el dueño), etiquetas y cambios de política que aplica el dueño. Reglas, no un modelo. `kyp-evaluator` 0.0.4 en npm | `apps/evaluator-mcp`, `examples/agent-mcp` |
| 12-26 | Un tercer verificador, en Rust, escrito solo desde la especificación por un agente que no vio el código ni los vectores: 57 de 57 vectores en su primera corrida (59 de 59 hoy, con los dos vectores agregados después para un activo distinto y un protocolo de riel distinto), y una lista de 38 puntos donde el documento dejaba una elección. Cobertura y prueba de mutación del paquete del protocolo: 93,8 % de líneas; 73 % de mutantes eliminados en total y 87 % en el verificador, tras 17 pruebas escritas para las comparaciones que la mutación mostró sin vigilar | `implementations/rust`, `packages/kyp/test/steps.test.ts` |
| 12-26 | Una batería de ataques: 25 formas en que una tienda miente o a un agente lo convencen de pagar, cada una corrida sin nada delante del agente (todas funcionan) y con KYP (ninguna termina en un pago), más 3 pagos honestos que sí pasan. Sin red ni dinero; el agente es un script | `examples/lying-stores` |
| 12-26 | Un segundo revisor, de nivel 2: lo que pasa las reglas del dueño se consulta a SafePay (verificación del comercio y revisión de la intención, un producto anterior del mismo equipo, usado tal como está publicado) y su respuesta firmada se convierte en `payee.verify` e `intent.match`. Ante cualquier falla, bloquea. 64 pruebas contra un doble que copia el formato y la firma de SafePay; corrido contra SafePay mismo el mismo día: un permitido de nivel 2 y dos retenciones, cada uno con la firma de SafePay verificada | `examples/safepay-evaluator` |
| 12-26 | El dueño responde un pago retenido en el teclado; los catálogos de dos tiendas de Impulsa (mismo equipo) comprados con KYP en testnet | `examples/agentpos-buyer/public.ts`, `impulsa.ts` |
| 12-26 | Un reporte de incidencias firmado (`kyp-incidents-0`, especificación 8.1): el revisor exporta lo que registró de un pagador y su postura, y quien confía en su llave lo verifica sin conexión, en TypeScript o en Python. 18 vectores de conformidad, un esquema JSON y reportes al azar en la prueba cruzada | `packages/kyp`, `apps/evaluator-mcp`, `implementations/python`, `vectors/kyp-incidents-0.json`, `spec/schema/kyp-incidents-0.schema.json` |
| 12-26 | Un fetch que protege cualquier cliente x402 (`kypX402Fetch`): ningún pago firmado sale sin un allow verificado. Con él, el comprador publicado de AgentPOS compra en tiendas AgentPOS en testnet, sin modificarlo, bajo la política del dueño: 18 de 18 comprobaciones; y una compra de 1 USDC en mainnet en la tienda demo pública de AgentPOS, tx `ae9d8a795b319bb8f3ad06aebb806acd9985f0dec3ade190f334a42fd6e7a303`. `kyp-agent` 0.0.2 en npm | `packages/agent`, `examples/agentpos-buyer` |
| 12-27 | La especificación cerrada donde estaba abierta, y el código llevado al límite. Cada uno de los 38 puntos que anotó quien implementó en Rust se le presentó a los tres verificadores: diferían en 10, el documento ahora dice una sola cosa para cada uno y los tres se cambiaron para coincidir (fechas comparadas al nanosegundo, base64 canónico, confianza por texto, monto presentado ilegible, texto que no es Unicode, dos reglas del reporte de incidencias). 146 vectores de conformidad agregados: 205 en total, que pasan los tres. 200.000 veredictos y reportes al azar contra cada uno de los otros dos verificadores: ninguna diferencia. Una prueba por cada regla del formato (156): la prueba de mutación del paquete del protocolo sube de 73 % a 94,6 %, cobertura 99,7 % de líneas. El revisor bajo carga: 8.000 solicitudes, hasta 128 a la vez, cada veredicto verificado, ninguno incorrecto, y 17 tipos de basura respondidos sin caerse. Un límite de solicitudes por dirección de cliente en el revisor (`KYP_RATE_LIMIT`, 600 por minuto si no se indica): sobre él, 429 con `Retry-After` y ningún veredicto; 78 pruebas, y la corrida de carga lo comprueba en un segundo revisor | `spec/kyp-v0.md`, `packages/kyp/scripts/edge-vectors.ts`, `packages/kyp/test/rules.test.ts`, `apps/evaluator-mcp/scripts/load.ts`, `apps/evaluator-mcp/src/limit.ts`, `implementations/rust/NOTES.md` |
| 12-27 | `kyp-protocol` 0.0.3 y `kyp-evaluator` 0.0.6 en npm, `kyp-verify` 0.0.4 en PyPI: los verificadores publicados son los que pasan los 205 vectores, y el revisor publicado tiene el límite de solicitudes | `packages/kyp`, `apps/evaluator-mcp`, `implementations/python` |
| 12-28 | Una guía que pone cada afirmación junto al comando o al enlace que la confirma. El techo diario en mainnet: la compilación que corre en testnet desplegada, agregada a la regla de USDC del dueño con un techo de 1 USDC, 1 USDC liquidado y el siguiente USDC rechazado por la red (`#3221`) | `docs/VERIFY.es.md`, `examples/testnet-probe` |

## Lo que viene

> **En simple.** Lo que pensamos construir después de esto, en orden. Son planes, no cosas que existan: nada de esta sección está hecho y nada tiene fecha.

**Primero, lo que cierra vacíos con los que un usuario se toparía hoy.**

- Un almacén compartido de veredictos usados. La comprobación de repetición los guarda en memoria,
  para un solo proceso.
- Una página y un aviso para el dueño cuando un pago queda retenido, en vez de la línea de comandos.
- Un segundo firmante para las cuentas con passkey, para que perder la passkey no sea perder la cuenta.
- Una corrida del modo de MPP con comisión patrocinada, con el que esta puerta nunca se ha corrido.

**Después, lo que permite que otro se apoye en esto.**

- Una compilación verificada (SEP-55) que ate el contrato desplegado a este código.
- Una auditoría externa del contrato de política. La revisión de `SECURITY.es.md` es del autor.
- Una revisión externa de la especificación, en el camino de v0 a v1.
- Una revisión de `kyp-daily-limit` más allá de sus pruebas. Corre en testnet desde el
  2026-12-25 y en una regla de mainnet desde el 2026-12-28.

**Más adelante, lo que prueba si el formato viaja.**

- Un riel fuera de Stellar, siguiendo `docs/ADD-A-RAIL.es.md`.
- Un revisor o un verificador escrito por otra persona. El comando de conformidad y la prueba
  cruzada existen para que se pueda comprobar sin preguntarnos.

## Agrégalo a tu propio proyecto

> **En simple.** Tres paquetes chicos, uno por rol. Instalas el del lugar donde estás parado: el que paga, el que decide o el que comprueba.

| Eres | Instalas | Qué obtienes |
| --- | --- | --- |
| La billetera del agente, o cualquier cliente x402 | [`kyp-agent`](packages/agent/README.es.md) | Preguntar al revisor, verificar el veredicto y pagar solo con un permiso verificado. Tres líneas alrededor de tu llamada x402 actual |
| El dueño, que corre la revisión | [`kyp-evaluator`](apps/evaluator-mcp/README.es.md) | Un servidor MCP con la herramienta `kyp_check_payment`, un archivo de política y retenciones que apruebas o rechazas. `npx kyp-evaluator init` y se corre |
| Una tienda, un facilitador, un servicio de billetera | [`kyp-protocol`](packages/kyp/README.md) (TypeScript) o [`kyp-verify`](implementations/python/README.es.md) (Python) | `verifyVerdict`: una llamada en el paso donde ya puedes negarte |
| Cualquiera de los dos lados de un pago MPP en Stellar | [`kyp-mpp`](packages/mpp/README.es.md) | Una línea en el cliente `mppx` para que pregunte antes de firmar; un middleware delante de `mppx.charge` para que el vendedor no liquide nada sin veredicto |

```sh
npm install kyp-agent        # el lado que paga
npx kyp-evaluator init       # el revisor: una llave y una política de partida, y se corre
npm install kyp-protocol     # verificar un veredicto
```

Los tres paquetes de TypeScript están en npm desde el 2026-12-22 (versión 0.0.1, borrador v0 sin
revisión externa). `kyp-verify` 0.0.1 está en PyPI desde el 2026-12-24 (`pip install kyp-verify`). CI empaqueta los cuatro en cada subida, los instala en una carpeta vacía, levanta el
revisor y hace que el lado que paga le pregunte. Las versiones que siguen la especificación tal como quedó el 2026-12-27 son `kyp-protocol` 0.0.3, `kyp-evaluator` 0.0.6 y `kyp-verify` 0.0.4.

## Cómo correrlo

> **En simple.** Para desarrolladores. Dos comandos levantan una demostración completa en la red de pruebas de Stellar, con dinero de juguete. Si no programas, el sitio en vivo muestra lo mismo con botones.

Un comando, desde un clon limpio. Necesita Node 22.18 o superior, pnpm y conexión a internet.
Sin llaves, sin cuentas y sin instalar Rust.

```bash
git clone https://github.com/NovaCorpAI/kyp-protocol.git
cd kyp-protocol
pnpm install
pnpm demo
```

`pnpm demo` crea llaves desechables, las financia con friendbot y, en la testnet de Stellar:

1. despliega la política de KYP y una cuenta inteligente de OpenZeppelin, y agrega una regla con
   tope por activo;
2. paga 1 XLM con la firma del evaluador: se liquida;
3. paga sin el evaluador: la cuenta lo rechaza (`#4205`);
4. paga 100 XLM con un veredicto válido, sobre el tope de 5 USD del dueño: la política lo rechaza
   (`#4211`);
5. el dueño fija en la cadena el techo del día, 3 USDC más por hoy, una llamada que la regla del
   agente no puede hacer;
6. paga 1 USDC: se liquida;
7. paga 1 USDC como pago x402 por el facilitador de KYP: se liquida, y el mismo pago presentado
   otra vez es rechazado (`KYP_REPLAYED`);
8. el mismo pago sin el veredicto: rechazado (`KYP_VERDICT_MISSING`);
9. el mismo pago con un veredicto de un evaluador en el que la tienda no confía: rechazado
   (`KYP_UNTRUSTED_EVALUATOR`);
10. paga 2 USDC con un veredicto válido, bajo el tope, cuando queda 1 USDC del techo del día: la
    red lo rechaza (`#3221`).

Comprueba cada resultado, imprime un enlace al explorador por cada pago liquidado y termina con
`10 of 10 steps did what KYP says they do`. Tarda cerca de dos minutos. El estado queda en
`examples/testnet-probe/.state.demo.json`, ignorado por git; bórralo para desplegar de cero. El
código de la política que despliega es la compilación ya instalada en testnet (hash
`1bb675ac…65fd`, la misma de mainnet), y el del techo diario es `ecbf676a…975e`, también el de
mainnet; con una compilación local (`stellar contract build`) sube la tuya.

Un segundo comando le pone un agente delante:

```bash
pnpm demo:agent            # con guion, sin modelo y sin llaves
pnpm demo:agent --claude   # más un agente real: Claude Code sin interfaz
```

El monedero de un agente llega al revisor del dueño por MCP y compra en una tienda x402 donde una
publicación intenta desviar a los agentes de IA hacia la tienda de un atacante. Once escenas:
permitido, bloqueado, retenido, aprobado por el dueño, rechazado por el dueño, engañado,
mintiéndole al revisor, saltándoselo en cada tienda, el presupuesto del día (sobre él decide el
dueño), y el techo de la propia red, que rechaza un pago que trae todas las firmas.
Donde el agente se salta al revisor, la tienda y el facilitador del atacante no piden nada, y la cuenta inteligente
igual se niega. Ver [`examples/agent-mcp`](examples/agent-mcp/README.es.md).

Un tercero paga por un segundo riel:

```bash
pnpm demo:mpp              # sin modelo y sin llaves
```

El mismo revisor, un vendedor que cobra por MPP (Machine Payments Protocol, método de cobro de
Stellar) y un agente que le paga. Siete escenas, dieciocho comprobaciones: permitido, retenido y
luego aprobado por el dueño, bloqueado, tres formas de pagar esquivando a KYP, el presupuesto
del día, lo que se permitió y nunca se pagó, leído del libro contable, y el revisor caído. Ver [`examples/mpp-charge`](examples/mpp-charge/README.es.md). `kyp-mpp` y el revisor
que lee ofertas MPP (`kyp-evaluator` 0.0.2) están en npm desde el 2026-12-24.

Un cuarto pone a KYP delante de un comprador que no escribió:

```bash
pnpm demo:agentpos         # sin modelo y sin llaves
```

El comprador de AgentPOS y dos tiendas AgentPOS, tal como están en npm y sin modificar. El
comprador trae un mandato propio que permite más que la política del dueño; el revisor retiene,
bloquea y vigila donde ese mandato habría pagado. Seis escenas, dieciocho comprobaciones. AgentPOS
es del mismo equipo. Ver [`examples/agentpos-buyer`](examples/agentpos-buyer/README.es.md).

Una nota sobre las comisiones de testnet. El 2026-12-22 el estado de contratos de la testnet de
Stellar pasó su tamaño objetivo (7,26 GB contra 7,0 GB), y desde ese punto la red multiplica el
arriendo de cada entrada nueva. El primer pago bajo una regla de pago nueva pasó de 0,5 XLM el día
anterior a 248 XLM; mainnet, con 1,67 GB de 3,0 GB, no se movió. Las demos lo pagan con dinero de
friendbot y sus techos de comisión se subieron solo en testnet (`KYP_TESTNET_MAX_FEE_STROOPS`,
1.000 XLM por defecto). La demo de MPP no crea entradas de contrato y sigue costando 0,0007 XLM
por pago.

Sin correr nada: [kyp-protocol.agentposhq.com](https://kyp-protocol.agentposhq.com/es) tiene un botón por cada pieza
conectada que le pregunta a la red pública y escribe la respuesta, y una consola del dueño en
[/es/owner](https://kyp-protocol.agentposhq.com/es/owner) donde una passkey crea la cuenta.

El resto de las pruebas:

```bash
pnpm test                  # verificador contra los vectores, facilitador, evaluador MCP, gate y aprobador de Fystack
pnpm conformance           # los vectores contra el verificador de referencia; --cmd "<comando>" para otra implementación
pnpm conformance:python    # los mismos vectores contra el verificador en Python (requiere Python 3 y el paquete cryptography)
pnpm conformance:rust      # los mismos vectores contra el verificador en Rust (compilarlo antes: cargo build --release en implementations/rust)
pnpm coverage              # cobertura de líneas y ramas del paquete del protocolo
pnpm mutation              # prueba de mutación del paquete del protocolo (unos tres minutos)
pnpm load                  # el revisor bajo carga, bajo basura y sobre su límite de solicitudes: cada veredicto verificado
pnpm check:evaluator       # el revisor propio de un solo archivo, interrogado y verificado con kyp-agent
pnpm check:safepay         # un revisor de nivel 2 que consulta a SafePay, contra un doble local (sin cuenta ni red)
pnpm attacks               # 25 ataques de tiendas que mienten y un agente engañado, con y sin KYP (sin cuenta ni red)
pnpm demo:impulsa          # dos catálogos de tiendas de Impulsa comprados con KYP en testnet: retenido y aprobado, retenido y rechazado
pnpm cross:python          # 1.000 veredictos y reportes de incidencias al azar: los verificadores de TypeScript y Python deben responder lo mismo; --seed repite una corrida, --count fija cuántos
pnpm cross:rust            # lo mismo contra el verificador en Rust
cargo test -p kyp-policy -p kyp-daily-limit   # en Windows usa la cadena MSVC: cargo +stable-x86_64-pc-windows-msvc
```

Los pagos retenidos en un escrow de Trustless Work, el facilitador alojado de OpenZeppelin y la
billetera de Fystack necesitan una llave de API cada uno: ver
[`examples/testnet-probe`](examples/testnet-probe/README.md) y
[`examples/fystack-pay`](examples/fystack-pay/README.es.md). Para una tienda, un facilitador, un
evaluador y un agente corriendo como procesos separados, ver
[`examples/agent-store`](examples/agent-store/README.md).

## Leer la especificación

Modelo de amenazas, qué se revisó y los límites conocidos: [`SECURITY.es.md`](SECURITY.es.md).

[`spec/kyp-v0.md`](spec/kyp-v0.md) (en inglés)

## Estructura

| Ruta | Contenido |
| ---- | --------- |
| `spec/` | La especificación |
| `vectors/` | Vectores de prueba que toda implementación debe pasar |
| `packages/kyp` | Verificador, emisor y utilidades de la extensión x402 en TypeScript (`kyp-protocol`) |
| `contracts/kyp-policy` | Contrato de política Soroban para cuentas inteligentes de OpenZeppelin |
| `contracts/kyp-daily-limit` | Un techo por día móvil para una regla de esas cuentas |
| `packages/agent` | El lado que paga: pregunta al revisor, verifica el veredicto y paga solo con un permiso verificado (`kyp-agent`) |
| `packages/mpp` | KYP sobre MPP, cobro de Stellar: el gancho del cliente y la puerta del vendedor (`kyp-mpp`) |
| `apps/facilitator` | Facilitador x402 que rechaza un pago sin veredicto válido |
| `apps/evaluator-mcp` | Revisor como servidor MCP: la herramienta `kyp_check_payment` |
| `apps/fystack-approver` | Servidor de la llamada de aprobación del cofirmante de Fystack en Stellar; enlazado a un cofirmante real el 2026-12-17, que todavía no firma pagos de Stellar con la llamada activada |
| `apps/site` | El sitio público, la consola del dueño y la demo alojada |
| `apps/fystack-gate` | Compuerta de pagos delante de una billetera Fystack: guarda la credencial de Fystack y paga solo lo que un veredicto válido permite; ejecutada en la red de prueba de Stellar el 2026-12-17 |
| `examples/` | Guía de despliegue, dueño con passkey, demo de varios procesos, agente que paga desde una billetera Fystack |
| `docs/BUILDING-BLOCKS.md` | Las piezas que se pueden reutilizar por separado |
| `docs/CONNECT.es.md` | Cómo conectar una billetera o una tienda; Fystack y AgentPOS; una billetera Fystack paga en la red de prueba mediante un agente que le pregunta a KYP, falta la conexión a nivel de billetera y la de la tienda |
| `docs/WRITE-AN-EVALUATOR.es.md` | Cómo escribir un revisor con reglas propias, con un ejemplo de un solo archivo (`examples/custom-evaluator`) al que `kyp-agent` interroga y verifica |
| `docs/ADD-A-RAIL.es.md` | Cómo poner KYP sobre otro riel de pago: las cuatro preguntas, qué hay que escribir y las nueve formas de esquivarlo que hay que probar, con MPP como caso resuelto |

## Cómo se sostiene KYP

> **En simple.** El protocolo es gratis y abierto, y así se queda. El negocio es el servicio que lo
> rodea: alguien tiene que operar el revisor que firma los veredictos, y eso es lo que se cobra.

Nada de esta sección existe todavía como producto. Es el plan, escrito para que quien adopte KYP
sepa hacia dónde va.

**Gratis y abierto, siempre:** la especificación, el formato del veredicto, los verificadores, los
vectores de conformidad y el contrato de política. Nadie adopta un estándar de seguridad que no
puede leer ni verificar, y dentro del protocolo no hay token ni comisión.

**De pago, alrededor del protocolo:**

| Fuente | Qué se cobra | Quién paga |
| ------ | ------------ | ---------- |
| Revisor alojado | El servicio que emite los veredictos, con precio por veredicto en tramos de volumen y un tramo gratis | Billeteras, tiendas, empresas que operan agentes |
| Políticas avanzadas | Reglas de riesgo, listas de comercios, señales de fraude, límites por período | Empresas y fintech |
| Panel del dueño | Aprobar pagos retenidos, alertas, historial, reportes para auditoría | Equipos de finanzas y cumplimiento |
| Certificación | Un sello "compatible con KYP" para billeteras y revisores de terceros, comprobado con los vectores de conformidad | Proveedores |
| Integración | Instalar KYP en la plataforma de un cliente | Bancos, procesadoras, comercios grandes |

Tres reglas evitan que el negocio dañe al protocolo:

1. **Un veredicto cuesta lo mismo si permite, retiene o bloquea.** Un revisor que solo cobra por
   los pagos aprobados tiene un motivo para aprobar. El nuestro no.
2. **No se descuenta nada del pago.** El precio sigue el volumen que un cliente evalúa y se factura
   aparte. El dinero de un pago nunca pasa por nosotros: sin custodia y sin intermediación.
3. **Otros revisores son bienvenidos.** Un veredicto vale lo que vale la reputación de quien lo
   firma. Los revisores que compiten vuelven a KYP un estándar, y quien recibe el pago elige en
   quién confía.

## Material de prueba en este repositorio

Hay dos cosas que parecen peligrosas a propósito y no lo son:

- **Llaves de prueba.** `vectors/kyp-verdict-0.json` contiene llaves de revisor derivadas de
  textos públicos, para que cualquier implementación pueda reproducir los vectores. Están
  publicadas a propósito, no protegen nada y el archivo lo dice. En el repositorio no hay ninguna
  llave ni secreto real.
- **Una inyección de instrucciones.** `examples/agent-mcp/store.ts` tiene un anuncio escrito para
  engañar a un agente de compras con IA. Es el ataque del que la demo se defiende, está rotulado
  donde se define y solo lo sirve la tienda local de la demo. No está dirigido a quien lea o
  revise este repositorio.

## Principios

- Sin custodia. Las llaves del revisor firman declaraciones y nunca guardan fondos.
- El revisor corre en un proceso que el agente no corre.
- Montos enteros en unidades mínimas. Sin punto flotante.
- Sin token y sin comisión en el protocolo.
- Agnóstico al revisor. Quien recibe el pago elige en quién confía.

## Licencia

Código: Apache-2.0 (ver `LICENSE`). Texto de la especificación en `spec/`: CC BY 4.0.

Iniciado por NovaCorpAI SpA. Se aceptan contribuciones e implementaciones alternativas.
