# Segurança: execuções e avisos que um dispositivo ou um agente não pode ver

## Problem

O que o dono escondeu de um dispositivo pareado ou dos agentes ainda chega a eles, ou ainda pode ser acionado por eles,
por caminhos que as telas de execução já fecham. Reproduzido em 23/12/2026 no HEAD `e7c1228`, com um servidor de teste,
uma pasta escondida e as credenciais reais de dispositivo e de `mordomo mcp`:

- **Push entrega o texto ao celular.** Uma execução que falha numa pasta escondida dos dispositivos gera um aviso push para a
  inscrição do dispositivo com o título e o corpo inteiros (no teste, o texto do prompt). O canal
  (`core/src/channels/pushChannel.ts:31-83`) envia toda linha da caixa de entrada a toda inscrição. A lista
  `GET /api/notifications` do mesmo dispositivo vem vazia.
- **O MCP lê a caixa de entrada do dono.** `GET /api/notifications` com o principal `mcp` devolve o título, o corpo e o link
  de uma execução cuja pasta está escondida dos agentes (`apps/api/src/routes/notifications.ts` só filtra dispositivo). É a
  ferramenta `inbox_unread`.
- **Um dispositivo cancela uma execução que não pode ver.** `POST /api/runs/:id/cancel` de uma execução em andamento numa pasta
  escondida responde `{ "cancelled": true }` e a execução fica `cancelled`; o `GET` da mesma execução responde 404.
- **Um dispositivo refaz uma execução que não pode ver.** Quando o que está escondido é só um arquivo citado nas entradas (a
  pasta de trabalho é visível), `POST /api/runs/:id/retry` responde 200 e inicia uma execução nova que lê o arquivo de novo.

Quando isto sair: o que um dispositivo ou um agente não pode ver não chega a ele por push nem pela caixa de entrada, e ele não
cancela nem refaz essas execuções. O dono não percebe diferença nenhuma.

## Flow

Reusa a decisão que as rotas de execução já tomam (`deviceRedactor` em `apps/api/src/access.ts`: `hiddenRun`,
`hiddenApproval`, `hiddenNotification`, `value`), sem escrever uma segunda regra de "o que está escondido".

1. `notification.created` -> `pushChannel` (exists) - pergunta, por inscrição de dispositivo, o que enviar (door 1)
2. a resposta vem do redator do público `devices` (exists, `access.ts`), instalado pelo `AppContext` (exists) no motor
3. `GET /api/notifications` (exists) - o principal `mcp` passa pelo mesmo redator, para o público `agents` (door 2)
4. `POST /api/runs/:id/cancel`, `/retry` e `/children` (exist) - passam pela guarda `visibleRun` (exists), a mesma do `GET`

## Impact

| Front               | What changes                                                                                                                                                                                                            |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| dispositivo pareado | deixa de receber push de execuções, aprovações e avisos escondidos dele; nos avisos que recebe, um caminho escondido no texto vira `(pasta oculta)`; `cancel`, `retry` e `children` de execução escondida respondem 404 |
| `mordomo mcp`       | `inbox_unread` deixa de listar o que está escondido dos agentes                                                                                                                                                         |
| dono                | nada muda: mesmas listas, mesmos avisos push nas inscrições dele, mesmas rotas                                                                                                                                          |
| dados               | nada a migrar; nenhuma rota, tabela ou configuração nova                                                                                                                                                                |

## Relations

None - no stored-data shape change (a inscrição de push já guarda `deviceId`).

## Surface

Nenhuma rota nova e nenhuma assinatura muda; mudam quem recebe o quê.

| Route                         | In  | Out | Status                            |
| ----------------------------- | --- | --- | --------------------------------- |
| `POST /api/runs/:id/cancel`   | -   | -   | `200`, `403`, `404`               |
| `POST /api/runs/:id/retry`    | -   | -   | `200`, `202`, `403`, `404`, `409` |
| `POST /api/runs/:id/children` | -   | -   | `200`, `202`, `403`, `404`        |
| `GET /api/notifications`      | -   | -   | `200`, `403`                      |

## Landing

| One-way door                                                   | Literal shape                                                                                                                                                                                                                                                                | Alternative rejected                                                                                                                                                                                                     |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. O motor pergunta o que um dispositivo pode receber por push | o canal de push ganha a dependência `forDevice(row, deviceId): NotificationRecord \| null`; `null` = não enviar; uma inscrição sem `deviceId` (do dono) não passa por ela; se a dependência faltar ou lançar erro, a inscrição de dispositivo **não** recebe (falha fechada) | filtrar só na hora de inscrever: a pasta pode ser escondida depois da inscrição; filtrar pelo texto no canal: não pega a execução cuja pasta não aparece no texto                                                        |
| 2. A caixa de entrada é julgada também para o principal `mcp`  | o redator existente passa a aceitar o público `agents`; `notifications.list` o usa para `mcp` como já usa para dispositivo (itens, contagem `unread` e texto)                                                                                                                | tirar `GET /api/notifications` de `MCP_ROUTES`: a ferramenta `inbox_unread` deixaria de existir, e o `rc_` continuaria sendo o único caminho; um segundo filtro escrito na rota: duas regras de "escondido" que divergem |

- Nada mais aqui é difícil de reverter.

## Criteria

### S1: o push de um dispositivo (P1)

**Acceptance Criteria**

1. IF uma linha da caixa de entrada é de uma execução, aprovação ou pasta escondida dos dispositivos THEN o sistema SHALL NOT enviar push dela a nenhuma inscrição de dispositivo
2. WHEN a linha é visível ao dispositivo mas o texto cita um caminho escondido THEN o sistema SHALL enviar o push com o caminho escrito como `(pasta oculta)`
3. WHEN há uma linha qualquer THEN o sistema SHALL enviar às inscrições do dono o mesmo título, corpo e link de antes
4. IF o julgamento de um dispositivo falha com erro THEN o sistema SHALL NOT enviar a ele, e SHALL enviar ao dono
5. IF o dispositivo da inscrição foi revogado THEN o sistema SHALL NOT enviar a ele

### S2: a caixa de entrada pelo MCP (P1)

**Acceptance Criteria**

6. IF uma notificação é de uma execução, aprovação ou pasta escondida dos agentes THEN `GET /api/notifications` com o principal `mcp` SHALL NOT listá-la nem contá-la em `unread`
7. WHEN o texto de uma notificação visível cita um caminho escondido dos agentes THEN o sistema SHALL devolver ao `mcp` o caminho como `(pasta oculta)`
8. WHEN o dono pede a lista sem o cabeçalho `x-mordomo-as` THEN o sistema SHALL devolver todas as notificações como antes

### S3: cancelar, refazer e criar filhas (P1)

**Acceptance Criteria**

9. IF um dispositivo pede `cancel` de uma execução escondida dele THEN o sistema SHALL responder `404 not_found` e a execução SHALL continuar como estava
10. IF um dispositivo pede `retry` ou `children` de uma execução escondida dele THEN o sistema SHALL responder `404 not_found` sem criar execução nenhuma
11. The system SHALL responder a uma execução escondida e a um id inexistente com o mesmo status e o mesmo corpo em `cancel`, `retry` e `children`
12. WHEN o dono, ou um dispositivo que vê a execução, pede `cancel`, `retry` ou `children` THEN o sistema SHALL responder como antes

**Independent test:** com uma pasta escondida, falhar uma execução nela e ver que o push do celular não sai; `inbox_unread` vem sem ela; `cancel` e `retry` pelo celular dão 404.

## Out of scope

| Excluded                                                                       | Why                                                                                    |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `GET /api/metrics` e o cabeçalho `x-total-count` contarem execuções escondidas | só números, sem texto nem id; limite já escrito em `docs/security.md`                  |
| Telegram e webhooks                                                            | são canais que o dono configura para si                                                |
| `GET /api/settings` mostrar nomes de área                                      | pergunta 7 da C11; configuração, não conteúdo                                          |
| `journal_append` pelo MCP e os nomes recusados em `known`                      | perguntas 3 da C10 e 6 da C11; não são leitura de conteúdo escondido                   |
| `GET /api/sessions`                                                            | o relato não se confirmou: a lista do dispositivo vem filtrada pelo gancho de resposta |

## Assumptions

| Assumption                     | Chosen default                                 | Rationale                                                                               | Confirmed? |
| ------------------------------ | ---------------------------------------------- | --------------------------------------------------------------------------------------- | ---------- |
| Perguntas 3 (C10), 6 e 7 (C11) | ficam como estão, fora desta feature           | "segurança primeiro": entram os quatro pontos com vazamento ou ação reproduzidos        | n          |
| Push de aviso escondido        | não enviar, em vez de enviar um texto genérico | é o que a lista do mesmo dispositivo já faz; um "há algo oculto" confirmaria que existe | n          |

**Open questions:** none - all resolved or logged above.

## Observable

| Surface                           | Decision                       | Landing                                                      |
| --------------------------------- | ------------------------------ | ------------------------------------------------------------ |
| aviso push no dispositivo         | conteúdo e quando não vem      | AC 1, AC 2                                                   |
| API `cancel`, `retry`, `children` | formato e código do erro       | AC 9 a 11                                                    |
| API `GET /api/notifications`      | o que a resposta leva          | AC 6 a 8                                                     |
| todas                             | versionamento e limite de taxa | n/a - rotas existentes, comportamento de `api-v1` inalterado |

## Sources

- `.specs/STATE.md`, Perguntas ao dono, cerebro-entidades-resumos 8 - os quatro pontos relatados
- `docs/security.md` - a regra de pastas escondidas que as rotas de execução já seguem
