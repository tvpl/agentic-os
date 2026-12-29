# Segurança: execuções e avisos que um dispositivo ou um agente não pode ver

## Problem

O que o dono escondeu de um dispositivo pareado ou dos agentes ainda chega a eles, ou ainda pode ser acionado por eles.
Reproduzido em 23/12/2026 no HEAD `e7c1228`, com um servidor de teste, uma pasta escondida e as credenciais reais:

- **Push entrega o texto ao celular.** Uma falha numa pasta escondida dos dispositivos envia à inscrição do dispositivo o
  título e o corpo inteiros (`core/src/channels/pushChannel.ts:31-83` envia toda linha a toda inscrição).
- **O MCP lê a caixa de entrada do dono.** `GET /api/notifications` com o principal `mcp` devolve título, corpo e link de
  uma execução em pasta escondida dos agentes (é a ferramenta `inbox_unread`).
- **Um dispositivo cancela uma execução que não pode ver.** `cancel` responde `{ "cancelled": true }`; o `GET` responde 404.
- **Um dispositivo refaz uma execução que não pode ver.** Quando só um arquivo das entradas é escondido, `retry` responde 200.

Quando isto sair: o conteúdo escondido não chega ao dispositivo nem ao agente, mas **nada some em silêncio** (decisão do dono
em 27/12/2026, "transparência sempre"): no lugar do aviso vai um aviso oculto, sem texto, link nem nome; uma ação recusada diz
que o motivo é a pasta oculta; e o `journal_append` do MCP passa a obedecer às pastas. O dono não percebe diferença nenhuma.

## Flow

Reusa a decisão que as rotas de execução já tomam (`deviceRedactor` em `apps/api/src/access.ts`), sem uma segunda regra.

1. `notification.created` -> `pushChannel` (exists) - pergunta, por inscrição de dispositivo, o que enviar (door 1)
2. a resposta vem do redator do público `devices` (exists), instalado pelo `AppContext` (exists) no motor; o aviso escondido vira o aviso oculto (door 2), que o fluxo `GET /api/events` (exists) também envia
3. `GET /api/notifications` (exists) - dispositivo e principal `mcp` passam pelo redator do seu público (door 3)
4. `POST /api/runs/:id/cancel`, `/retry` e `/children` (exist) - perguntam `hiddenRun` (exists) antes de agir
5. `POST /api/memory/journal/append` (exists) - o principal `mcp` passa pela checagem de pasta que a credencial de execução já tem

## Impact

| Front               | What changes                                                                                                                                                                                                                                                                                                                                             |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| dispositivo pareado | push, caixa de entrada e eventos de algo escondido dele chegam como aviso oculto, sem conteúdo; antes a lista e os eventos omitiam (emenda 5 da C7, substituída pelo dono) e o push mandava o texto; nos avisos visíveis, um caminho escondido vira `(pasta oculta)`; `cancel`, `retry` e `children` de execução escondida respondem `403 folder_hidden` |
| `mordomo mcp`       | `inbox_unread` mostra o aviso oculto no lugar do escondido dos agentes; `journal_append` recebe `403` quando o diário está oculto ou só leitura para agentes                                                                                                                                                                                             |
| testes antigos      | os da C7 que afirmam que o aviso escondido não aparece na lista ou nos eventos do dispositivo passam a afirmar o aviso oculto; nenhuma afirmação sobre o conteúdo é retirada                                                                                                                                                                             |
| dono                | nada muda                                                                                                                                                                                                                                                                                                                                                |
| dados               | nada a migrar; nenhuma rota, tabela ou configuração nova                                                                                                                                                                                                                                                                                                 |

## Relations

None - no stored-data shape change (a inscrição de push já guarda `deviceId`).

## Surface

Nenhuma rota nova; mudam quem recebe o quê e os códigos de recusa.

| Route                             | In  | Out | Status                            |
| --------------------------------- | --- | --- | --------------------------------- |
| `POST /api/runs/:id/cancel`       | -   | -   | `200`, `403`, `404`               |
| `POST /api/runs/:id/retry`        | -   | -   | `200`, `202`, `403`, `404`, `409` |
| `POST /api/runs/:id/children`     | -   | -   | `200`, `202`, `403`, `404`        |
| `GET /api/notifications`          | -   | -   | `200`, `403`                      |
| `POST /api/memory/journal/append` | -   | -   | `200`, `403`                      |

## Landing

| One-way door                                                  | Literal shape                                                                                                                                                                                                                                                                                            | Alternative rejected                                                                                                |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 1. O motor pergunta o que um dispositivo recebe por push      | o canal ganha a dependência `forDevice(row, deviceId): NotificationRecord \| null`; `null` = não enviar (dispositivo revogado); a inscrição do dono não passa por ela; se faltar ou lançar erro, a de dispositivo não recebe (falha fechada)                                                             | filtrar na inscrição: a pasta pode ser escondida depois                                                             |
| 2. O aviso oculto                                             | mantém `id`, `kind`, `tone`, `ts`, `read`; `title` = `Hidden notification`, `body` = `This notice is about a hidden folder. Open MordomoOS on the computer to read it.`, `messageKey` = `notification.hidden` (a interface traduz), `messageParams`, `href`, `approvalId`, `runId`, `dedupeKey` = `null` | omitir o aviso: recusado pelo dono; incluir o nome da pasta ou o link: revela o que foi escondido                   |
| 3. A caixa de entrada é julgada também para o principal `mcp` | o redator existente aceita o público `agents`; `notifications.list` o usa para `mcp`                                                                                                                                                                                                                     | tirar a rota de `MCP_ROUTES`: a ferramenta deixaria de existir; um segundo filtro na rota: duas regras que divergem |

- Nada mais aqui é difícil de reverter.

## Criteria

### S1: o push de um dispositivo (P1)

**Acceptance Criteria**

1. IF uma linha da caixa de entrada é de uma execução, aprovação ou pasta escondida dos dispositivos THEN o sistema SHALL enviar a cada inscrição de dispositivo o aviso oculto, sem texto, link ou id da linha original além do `id` do aviso
2. WHEN a linha é visível ao dispositivo mas o texto cita um caminho escondido THEN o sistema SHALL enviar o push com o caminho escrito como `(pasta oculta)`
3. WHEN há uma linha qualquer THEN o sistema SHALL enviar às inscrições do dono o mesmo título, corpo e link de antes
4. IF o julgamento de um dispositivo falha com erro THEN o sistema SHALL NOT enviar a ele, e SHALL enviar ao dono
5. IF o dispositivo da inscrição foi revogado THEN o sistema SHALL NOT enviar a ele

### S2: a caixa de entrada (P1)

**Acceptance Criteria**

6. WHEN um dispositivo pede `GET /api/notifications` THEN o sistema SHALL devolver cada notificação escondida dele como aviso oculto e contá-la em `unread` se não lida
7. WHEN o principal `mcp` pede `GET /api/notifications` THEN o sistema SHALL devolver cada notificação escondida dos agentes como aviso oculto
8. WHEN o texto de uma notificação visível cita um caminho escondido dos agentes THEN o sistema SHALL devolver ao `mcp` o caminho como `(pasta oculta)`
9. WHEN o dono pede a lista sem o cabeçalho `x-mordomo-as` THEN o sistema SHALL devolver todas as notificações como antes
10. WHEN um evento `notification.created` de uma notificação escondida vai ao fluxo de um dispositivo THEN o sistema SHALL enviar o aviso oculto como carga
11. WHEN a interface em pt-BR mostra o aviso oculto THEN o sistema SHALL escrever `Aviso oculto` e `Este aviso é sobre uma pasta oculta. Abra o MordomoOS no computador para ler.`

### S3: cancelar, refazer e criar filhas (P1)

**Acceptance Criteria**

12. IF um dispositivo pede `cancel` de uma execução escondida dele THEN o sistema SHALL responder `403 folder_hidden` e a execução SHALL continuar como estava
13. IF um dispositivo pede `retry` ou `children` de uma execução escondida dele THEN o sistema SHALL responder `403 folder_hidden` sem criar execução nenhuma
14. WHEN o dono, ou um dispositivo que vê a execução, pede `cancel`, `retry` ou `children` THEN o sistema SHALL responder como antes

### S4: o diário pelo MCP (P2)

**Acceptance Criteria**

15. IF o diário está oculto para agentes THEN `POST /api/memory/journal/append` com o principal `mcp` SHALL responder `403 folder_hidden` sem escrever
16. IF o diário é só leitura para agentes THEN o sistema SHALL responder ao `mcp` `403 folder_read_only` sem escrever
17. WHEN o diário é escrevível por agentes THEN o sistema SHALL acrescentar a linha do `mcp` como antes

### S5: o que cita o escondido (P1, achado pela verificação e pela construção)

**Acceptance Criteria**

18. WHEN um evento `session.*` de uma conversa em pasta escondida, ou de uma conversa que já não existe havendo pasta escondida, vai ao fluxo de um dispositivo THEN o sistema SHALL escrever o título como `(pasta oculta)` e SHALL NOT dizer um `lastRunId` escondido
19. WHEN há uma pasta escondida do público THEN o sistema SHALL mostrar a linha de indexação concluída sem corpo nem parâmetros (as contagens incluem os arquivos escondidos), em vez de omiti-la
20. IF uma linha cita o texto de uma execução escondida (falha repetida, "você fez isso duas vezes"), de uma nota escondida (lembrete) ou de uma rotina de pasta escondida (alerta, rotina calada) THEN o sistema SHALL tratá-la como aviso escondido no push, na lista, nos eventos e no `mcp`
21. IF o achado de uma sentinela cita uma execução escondida THEN o sistema SHALL NOT mandá-lo à triagem

22. IF há uma pasta escondida do público e uma linha cita prompt ou rotina sem dizer qual (gravada antes desta feature) THEN o sistema SHALL tratá-la como aviso escondido
23. IF há uma pasta escondida do público THEN o sistema SHALL tratar como escondidas as execuções de triagem e os avisos delas

**Independent test:** com uma pasta escondida, falhar uma execução nela: o celular recebe "Hidden notification" sem o texto; `cancel` pelo celular responde 403.

## Out of scope

| Excluded                                                                       | Why                                                                               |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `GET /api/metrics` e `x-total-count` contarem execuções escondidas             | só números, sem texto nem id; limite já escrito em `docs/security.md`             |
| Telegram e webhooks                                                            | canais que o dono configura para si                                               |
| `GET /api/settings` mostrar nomes de área; nomes recusados em `known`          | perguntas 7 e 6 da C11, mantidas                                                  |
| listas e `GET` de execuções escondidas continuarem omitindo ou respondendo 404 | esta feature muda avisos e ações; mudar as telas de leitura é uma feature própria |

## Assumptions

| Assumption                        | Chosen default                                                                         | Rationale                                                                                           | Confirmed? |
| --------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------- |
| O que "transparência sempre" muda | o aviso escondido vira aviso oculto, sem conteúdo; as pastas ocultas continuam ocultas | leitura da resposta do dono à pergunta sobre o push; acabar com as pastas ocultas seria outro plano | n          |
| Perguntas 3 (C10), 6 e 7 (C11)    | a 3 entra (S4); 6 e 7 ficam                                                            | o dono delegou em 27/12/2026                                                                        | y          |

**Open questions:** none - all resolved or logged above.

## Observable

| Surface                           | Decision                       | Landing                                                      |
| --------------------------------- | ------------------------------ | ------------------------------------------------------------ |
| aviso push no dispositivo         | conteúdo e quando não vem      | AC 1, AC 2, AC 4, AC 5                                       |
| aviso na interface                | texto em pt-BR                 | AC 11                                                        |
| API `cancel`, `retry`, `children` | formato e código do erro       | AC 12, AC 13                                                 |
| API `GET /api/notifications`      | o que a resposta leva          | AC 6, AC 7, AC 8                                             |
| todas                             | versionamento e limite de taxa | n/a - rotas existentes, comportamento de `api-v1` inalterado |

## Sources

- `.specs/STATE.md`, Perguntas ao dono, cerebro-entidades-resumos 8 - os pontos relatados
- `docs/security.md` - a regra de pastas escondidas que as rotas de execução já seguem
