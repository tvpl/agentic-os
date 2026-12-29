# Segurança das execuções e avisos checks

Profile: ui
Plan: `.specs/features/seguranca-execucoes/plan.md`

31 checks em 5 fatias · 3 portas · nenhuma pergunta aberta

## Checks

Os testes novos ficam em `tests/seguranca.execucoes.test.ts`, salvo C11.

### S1 - push · 4 files · 75 KB · ~19k

**C1** - Uma falha de execução numa pasta escondida dos dispositivos envia à inscrição do dispositivo `title` `Hidden notification` e o corpo do aviso oculto, `href` `/`, sem o texto do prompt nem o id da execução (AC 1)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C1 "`

**C2** - Uma linha visível cujo texto cita o caminho de um arquivo escondido chega ao dispositivo com `(pasta oculta)` e sem o caminho (AC 2)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C2 "`

**C3** - Na mesma falha de C1 a inscrição do dono recebe `Run failed`, o texto do prompt e o link `/runs/<id>` (AC 3)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C3 "`

**C4** - `deliverPush` com `forDevice` ausente, ou que lança, não envia à inscrição com `deviceId` e envia à sem `deviceId` (AC 4, door 1)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C4 "`

**C5** - Depois de revogar o dispositivo, uma linha nova não é enviada à inscrição dele e é enviada à do dono (AC 5)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C5 "`

### S2 - caixa de entrada · 6 files · 90 KB · ~23k

**C6** - `GET /api/notifications` do dispositivo devolve a linha escondida como aviso oculto, com `id`, `kind`, `tone`, `ts`, `read` da original, `href`, `approvalId`, `runId`, `dedupeKey`, `messageParams` nulos, e `unread` 1 (AC 6, door 2)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C6 "`

**C7** - Com a pasta escondida dos agentes depois da execução, o `GET` com o principal `mcp` devolve o aviso oculto e nenhum texto do prompt (AC 7, door 3)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C7 "`

**C8** - Uma linha visível que cita um caminho escondido dos agentes chega ao `mcp` com `(pasta oculta)` (AC 8)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C8 "`

**C9** - O dono sem `x-mordomo-as` recebe a linha escondida inteira, com `runId` e corpo (AC 9)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C9 "`

**C10** - O fluxo `GET /api/events` de um dispositivo entrega `notification.created` de uma linha escondida com o aviso oculto como carga, sem texto nem `runId` (AC 10)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C10 "`

**C11** - `notificationText` em `pt-BR` para `messageKey` `notification.hidden` devolve `Aviso oculto` e a frase do AC 11; em `en` devolve o título e o corpo do servidor (AC 11)
Proof: `npm run test -w apps/command-centre -- src/hooks/notificationHidden.test.ts -t "C11 "`

**C17** - No fluxo `GET /api/events` de um dispositivo, o `session.created` de uma conversa em pasta escondida traz `title` `(pasta oculta)`, e nada do fluxo contém o texto do prompt (AC 18)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C17 "`

**C18** - Com uma pasta escondida dos dispositivos, a lista do dispositivo traz a linha de indexação com `body` e `messageParams` nulos (AC 19)
Proof: `npx vitest run tests/memoria.access-round2.test.ts -t "C176 "`

### S3 - ações · 3 files · 60 KB · ~15k

**C12** - `cancel` por um dispositivo de uma execução escondida aberta responde `403 folder_hidden` e o status continua o mesmo (AC 12)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C12 "`

**C13** - `retry` e `children` por um dispositivo de uma execução cuja entrada é escondida (pasta de trabalho visível) respondem `403 folder_hidden` e a contagem de execuções não muda (AC 13)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C13 "`

**C14** - O dono refaz a execução de C13 e cancela a de C12, e o dispositivo refaz, cancela e cria filhas de uma execução visível, todos aceitos (AC 14)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C14 "`

### S4 - diário · 2 files · 35 KB · ~9k

**C15** - `journal/append` com o principal `mcp` responde `403 folder_hidden` com o diário oculto e `403 folder_read_only` com ele só leitura; o arquivo do dia não muda (AC 15, AC 16)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C15 "`

**C16** - Com o diário escrevível, o `mcp` recebe `200` e a linha entra (AC 17)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C16 "`

### S5 - o que cita o escondido · 8 files · 100 KB · ~25k

**C19** - Duas falhas numa pasta escondida: a linha de falha repetida existe para o dono e nenhum texto do prompt chega à lista, ao push do dispositivo nem ao `mcp` (AC 20)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C19 "`

**C20** - A linha "você fez isso duas vezes" de prompts escondidos existe para o dono e não leva o texto a ninguém mais (AC 20)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C20 "`

**C21** - Um lembrete cujo link abre uma nota escondida não leva o texto a ninguém mais (AC 20)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C21 "`

**C22** - O alerta de uma rotina de pasta escondida não leva o nome, o id nem o resumo (AC 20)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C22 "`

**C23** - Com pasta escondida dos agentes, o `mcp` lê a linha de indexação sem as contagens (AC 19)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C23 "`

**C24** - O replay de uma conversa apagada não diz o título, e um `lastRunId` escondido não é dito (AC 18)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C24 "`

**C25** - A triagem não é iniciada para um achado que cita uma execução escondida, e é para uma visível (AC 21)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C25 "`

**C26** - As quatro linhas no formato antigo chegam como aviso oculto havendo pasta escondida, e inteiras sem nenhuma (AC 22)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C26 "`

**C27** - Uma execução de triagem feita antes de a pasta ser escondida, e o aviso dela, ficam escondidos do dispositivo e do `mcp` (AC 23)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C27 "`

**C28** - Um lembrete de nota que saiu do índice é aviso oculto havendo pasta escondida (AC 20)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C28 "`

**C29** - O fluxo do dispositivo mantém o `lastRunId` visível e não diz o título novo de uma conversa escondida (AC 18)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C29 "`

**C30** - A linha de rotina calada de uma pasta escondida, e a de uma rotina que já não existe, são avisos ocultos (AC 20)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C30 "`

**C31** - A repetição, pelo dono, de uma execução de triagem fica escondida do dispositivo e do `mcp` como a original (AC 23)
Proof: `npx vitest run tests/seguranca.execucoes.test.ts -t "C31 "`

## Binding sources

Nenhuma: o plano não marca fonte como obrigatória.

## Coverage

| Set (size)                                                                                     | Member -> proof                                                   | Unproven |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | -------- |
| canais que levam a caixa de entrada a quem não é dono (4)                                      | push C1 · lista do dispositivo C6 · lista do mcp C7 · eventos C10 | -        |
| inscrições (3)                                                                                 | dono C3 · dispositivo C1 · revogada C5                            | -        |
| `POST /api/runs/:id/cancel` recusa (1)                                                         | 403 C12                                                           | -        |
| `POST /api/runs/:id/retry`, `/api/runs/:id/children`, `/api/memory/journal/append` recusas (3) | retry C13 · children C13 · diário C15                             | -        |
| `retry` e `children` recusa (2)                                                                | retry C13 · children C13                                          | -        |
| diário pelo mcp (3)                                                                            | oculto C15 · só leitura C15 · escrevível C16                      | -        |
| públicos de `GET /api/notifications` (3)                                                       | dono C9 · dispositivo C6 · mcp C7                                 | -        |

## Swept

- validation: n/a - nenhuma entrada nova
- failure modes: C4
- idempotency: C13
- authorization: C12, C13, C15
- concurrency: n/a - nenhum estado novo
- data lifecycle: C5
- dependency failure: existing - falhas do serviço de push já são contadas e a inscrição sai depois de várias
- state transitions: C12
- observability: n/a - o log de requisições existente registra quem chamou e o status

## Handoff

- S1-S5 = ~91k, abaixo do orçamento de 150k: um construtor, sem pergunta
