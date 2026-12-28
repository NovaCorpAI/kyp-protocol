# Compruébalo tú

Cada afirmación de este repositorio, junto al comando o al enlace que la confirma y la respuesta
que debe aparecer. Nada aquí pide creer en nuestra palabra. Inglés: [VERIFY.md](VERIFY.md).

Última corrida desde un clon limpio el 2026-12-28 (Windows 11, Node 24.14, pnpm 11.23): todos los
comandos de la sección 3 terminaron como se indica abajo.

## 1. En Stellar mainnet, con un navegador

Fondos reales del dueño, de 2 a 6 USDC cada vez. **Ninguno de los dos contratos está auditado.**

| Afirmación | Abrir |
| ---------- | ----- |
| El contrato de política está desplegado | [`CDV4TB…QB2F`](https://stellar.expert/explorer/public/contract/CDV4TBUAMTG62VGGDPWLDH23YNHU5RSIEMTM46XWQMO2WGOOEOLQQB2F) |
| Su código es el mismo que este repositorio despliega en testnet | en esa página, el hash del WASM es `1bb675ac96a52f51cf9894d95357194b49c7443fa3c34496e906cd1dd11d65fd`, la constante `POLICY_WASM_HASH` de `examples/testnet-probe/probe.ts` |
| Una cuenta inteligente con una regla con tope de 5 USD | [`CCWQOV…47TD`](https://stellar.expert/explorer/public/contract/CCWQOVMC64DN742I3UQQWBWUSA4MTWSAAIU2PCVWP2ECOI6JLYO647TD) |
| 1 USDC pagado con un veredicto (2026-12-14) | [`75261be7…65d1e8`](https://stellar.expert/explorer/public/tx/75261be74d10a80eee3ecf641eb69675776e05012bd58d2f2f817a60d565d1e8) |
| 1 USDC pagado por el facilitador x402 de KYP (2026-12-14) | [`985349bf…9e0a80`](https://stellar.expert/explorer/public/tx/985349bf758baf7371f78cebfe9baa651db8f1f2cf87640551d3dc663c9e0a80) |
| Los 4 USDC restantes volvieron al dueño | [`d3bec727…f6bdc2`](https://stellar.expert/explorer/public/tx/d3bec72731b7a703ed402dd936077ffea9ecd8f0c8680a3d74f1f46bd6f6bdc2) |
| Una cuenta creada con una passkey (2026-12-20) | [`CCTI7I…UX4T`](https://stellar.expert/explorer/public/contract/CCTI7IKCYPQ6SXG56VU4DAUBJUO42NVMTMQFEMU2BPO3KD3IODI2UX4T), desplegada en [`9f94a70a…690c`](https://stellar.expert/explorer/public/tx/9f94a70a859892c21f74fb51d75024d3586022a9079ee10692881407e338690c) |
| La passkey delegó una regla al agente | [`78445a1a…18e5`](https://stellar.expert/explorer/public/tx/78445a1acd2305e988cbb455bfb9cd111dfb608e8430713fe830d2b5bb9318e5) |
| El agente pagó 1 USDC bajo esa regla | [`511adc5a…51c7`](https://stellar.expert/explorer/public/tx/511adc5a8c8771e7c46de5cf6ff7b6e1838240c374d4ea6b036f8df87d1651c7) |
| La passkey revocó la regla | [`b208d5ee…d2c7`](https://stellar.expert/explorer/public/tx/b208d5ee4936246e09ed6618695aad449d28b50b45aa56d7e7e339b1507dd2c7) |
| La passkey recuperó los 4 USDC restantes | [`430a1b34…cc6b`](https://stellar.expert/explorer/public/tx/430a1b34fe1816a9bb365a1930ee8a2b02f4c5e4100996c1531a0c6d3fb6cc6b) |
| Una compra de 1 USDC en la tienda demo pública de AgentPOS, protegida por `kypX402Fetch` (2026-12-26; AgentPOS es del mismo equipo) | [`ae9d8a79…a303`](https://stellar.expert/explorer/public/tx/ae9d8a795b319bb8f3ad06aebb806acd9985f0dec3ade190f334a42fd6e7a303) |
| El contrato del techo diario está desplegado (2026-12-28) | [`CDCFQM…FKLF`](https://stellar.expert/explorer/public/contract/CDCFQMCKVOZ4UEUJTM7EPUJZWS2HUVNXAZZZBRCPLTGJVKYDLSAPFKLF), desplegado en [`c8309190…ca8a`](https://stellar.expert/explorer/public/tx/c830919025d533db8dc28b53e6452c81d1fd078c8a9d46df12a0fc4a5a00ca8a) |
| Su código es el mismo que este repositorio despliega en testnet | en esa página, el hash del WASM es `ecbf676af3e27193a7d41a9c1943d80f43a8497b245cc398cbbd08160f34975e`, la constante `DAILY_LIMIT_WASM_HASH` de `examples/testnet-probe/probe.ts`; subido en [`db6f2d98…dcb8`](https://stellar.expert/explorer/public/tx/db6f2d98179bde0464d46f34a4a72b5ed01784c05620595aa0ef65b545f1dcb8) |
| El dueño lo agregó a la regla de USDC con un techo de 1 USDC por día móvil | [`4021b0d6…2a3d`](https://stellar.expert/explorer/public/tx/4021b0d691dfc58c61f4ba4b9c33136889b2c8cf655747eff7054584d4462a3d) |
| 1 USDC pagado bajo ese techo | [`c5839fea…97ed`](https://stellar.expert/explorer/public/tx/c5839feab0dfb8377dcd7ce467874d11bbaad41614f1ecfcd9f1e4e0c6a497ed) |
| El USDC que la red no dejó pasar volvió al dueño | [`e4a0e79a…69ef`](https://stellar.expert/explorer/public/tx/e4a0e79aff2db2e6c1888564737fc9f7090f4485ef02d474afb53123ffd669ef) |

Los rechazos de esas corridas (sobre el tope `#4211`, sin el evaluador `#4205`, después de la
revocación `#3000`, sobre el techo del día `#3221`, el mismo pago dos veces `KYP_REPLAYED`) se detuvieron antes de llegar al
libro, así que no hay transacción que abrir. Los mismos rechazos ocurren frente a ti en testnet
en la sección 3, pasos 3, 4, 7 y 10 de `pnpm demo`.

## 2. Paquetes publicados, con un comando cada uno

```bash
npm view kyp-protocol version     # 0.0.3   el veredicto: emisor y verificador
npm view kyp-agent version        # 0.0.2   el lado que paga
npm view kyp-mpp version          # 0.0.2   KYP sobre MPP
npm view kyp-evaluator version    # 0.0.6   el evaluador como comando
pip index versions kyp-verify     # 0.0.4   el verificador en Python
```

`npx kyp-evaluator init` en una carpeta vacía escribe un archivo de política y una llave, y dice
cómo iniciarlo. La integración continua empaqueta cada paquete, lo instala en una carpeta vacía y
lo ejecuta en cada push.

## 3. Desde un clon limpio, sin llaves ni cuentas

Node 22.18 o posterior, pnpm y conexión a la red. Las demos crean cuentas desechables de testnet
e imprimen un enlace al explorador por cada pago liquidado.

```bash
git clone https://github.com/NovaCorpAI/kyp-protocol.git
cd kyp-protocol
pnpm install
```

| Afirmación | Comando | Termina con |
| ---------- | ------- | ----------- |
| La red rechaza un pago que el evaluador no firmó, uno sobre el tope y uno sobre el techo del día; una tienda rechaza un veredicto ausente, ajeno o repetido | `pnpm demo` (unos 2 minutos, testnet) | `10 of 10 steps did what KYP says they do.` |
| Un agente es permitido, retenido, aprobado, rechazado, engañado, vigilado y detenido | `pnpm demo:agent` (unos 2 minutos, testnet) | `21 of 21 checks did what KYP says they do` |
| El mismo veredicto funciona en un segundo riel, MPP | `pnpm demo:mpp` (testnet) | `18 of 18 checks passed` |
| KYP protege a un comprador que no escribió, el comprador publicado de AgentPOS (mismo equipo) | `pnpm demo:agentpos` (testnet) | `18 of 18 checks passed` |
| 1.329 pruebas, ninguna fallida ni omitida | `pnpm test` | cada paquete informa sus pruebas aprobadas: 628, 262, 116, 108, 64, 37, 31, 30, 20, 18 y 15 |
| El código pasa la revisión de tipos | `pnpm typecheck` | sin errores |
| 25 formas en que una tienda miente o un agente es convencido de pagar, ninguna termina en un pago | `pnpm attacks` (sin red) | `25 of 25 attacks answered as the owner's rules say; 3 of 3 honest payments went through` |
| El verificador TypeScript pasa los 205 vectores de conformidad | `pnpm conformance` | `205 of 205 vectors pass (reference verifier)` |
| El verificador Python pasa los mismos 205 (Python 3 y `pip install cryptography`) | `pnpm conformance:python` | `205 of 205 vectors pass (python …kyp_verify.py)` |
| Un evaluador propio es un solo archivo | `pnpm check:evaluator` | `the custom evaluator answers as KYP says` |
| Un evaluador de nivel 2 que consulta a SafePay falla cerrado (contra un doble local) | `pnpm check:safepay` (sin red) | `the SafePay evaluator answers as KYP says` |

## 4. Con una herramienta más o con más tiempo

| Afirmación | Comando | Necesita |
| ---------- | ------- | -------- |
| El verificador Rust pasa los 205 vectores | `cargo build --release --manifest-path implementations/rust/Cargo.toml` y luego `pnpm conformance:rust` | Rust instalado |
| Los tres verificadores coinciden en veredictos al azar | `pnpm cross:python --count 5000`, `pnpm cross:rust --count 5000` | Python; Rust |
| Las pruebas unitarias de los contratos: 28 y 26 | `cargo test -p kyp-policy -p kyp-daily-limit` | Rust instalado |
| Puntaje de mutación de 94,6% en el paquete del protocolo | `pnpm mutation` | unos tres minutos |
| 99,7% de sus líneas cubiertas | `pnpm coverage` | nada más |
| 8.000 solicitudes, cada veredicto verificado, ninguno errado; 429 con `Retry-After` sobre el límite | `pnpm load` | nada más |
| Los catálogos de dos tiendas de Impulsa (mismo equipo) comprados a través de KYP en testnet | `pnpm demo:impulsa` | que esas dos tiendas estén en línea |

Sin instalar Rust ni Python: las
[corridas de integración continua](https://github.com/NovaCorpAI/kyp-protocol/actions) de cada
push compilan el verificador Rust, corren los vectores contra las tres implementaciones, las
comparan en 5.000 veredictos al azar y corren las pruebas de los contratos. Abre la última
corrida de `main`.

## 5. En el sitio, con botones

| Afirmación | Abrir |
| ---------- | ----- |
| Un veredicto firmado se revisa en tu navegador con el verificador publicado, y ocho formas de hacer trampa con él se rechazan cada una con su código | [kyp-protocol.agentposhq.com/es/try](https://kyp-protocol.agentposhq.com/es/try) |
| Cada pieza conectada responde desde la red pública | los botones de [/es/integrations](https://kyp-protocol.agentposhq.com/es/integrations) |
| Una passkey crea una cuenta en testnet, delega una regla y la revoca | [/owner](https://kyp-protocol.agentposhq.com/owner) |

## 6. Lo que no se puede confirmar desde afuera

Esto se ejecutó, y está descrito donde se ejecutó, pero necesita una llave o una cuenta que no
está en este repositorio. Lo decimos en vez de pedir que se crea.

- Pagos retenidos mediante un escrow de Trustless Work y el facilitador alojado de OpenZeppelin:
  una llave de API cada uno. Los escrows nombrados en `docs/BUILDING-BLOCKS.md` están en testnet
  y se pueden abrir.
- La billetera de Fystack pagando a través de KYP: una cuenta del sandbox de Fystack. Un pago en
  testnet, `d594cff8…2c47`, en `examples/fystack-pay`.
- El evaluador de nivel 2 contra SafePay mismo (2026-12-26): una llave de agente de SafePay. La
  sección 3 lo corre contra un doble que copia el formato y la firma de SafePay.
- `pnpm demo:agent --claude`: Claude Code instalado. Sin esa opción las mismas escenas corren con
  un agente guionado.
- Los 200.000 veredictos al azar del 2026-12-27: se repiten con `--count 200000`.

## 7. Qué se construyó cuándo

```bash
git log --date=iso --reverse | head            # primer commit: 2026-12-01
git log --oneline --until="2026-12-14T13:00:00-03:00" | wc -l    # 15 commits antes del período
git log --oneline --since="2026-12-14T13:00:00-03:00" | wc -l    # el resto
```

El README detalla qué contiene cada grupo en "What was built when".
