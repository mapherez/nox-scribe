# Plano de melhoria do nox-scribe

> Lê `nox-scribe/Docs/PLANO.md` e implementa o plano até ao fim.

Se já estás na raiz do repositório, o caminho é `Docs/PLANO.md`. Este ficheiro é o ponto de entrada. Lê também [os testes de aceitação](ACEITACAO.md), incluindo o ensaio com [o original](amostras/original-en.txt) e [a tradução para rever](amostras/revisao-pt-PT.txt). Todos os requisitos necessários estão nesta pasta. Não é preciso recuperar a conversa ou a auditoria.

## Resultado pretendido

Uma pessoa sem experiência em tradução carrega um documento, confirma as línguas e a finalidade, escolhe **Traduzir e rever** e recebe um rascunho e uma lista de problemas explicados em português. Consegue comparar cada problema com o original, aceitar apenas as correções úteis, ler o texto seguido e saber o que falta para entregar. Se já tiver uma tradução, pode importá-la com o original e começar pela comparação.

A inferência fica na máquina do utilizador. O primeiro servidor suportado é o oMLX. As regras que detetam perda de texto, variáveis ou alterações de números funcionam mesmo com o modelo desligado. **A IA propõe. Só uma pessoa pode aprovar a versão que vai entregar.**

## Como executar e retomar

1. Trabalha no repositório `nox-scribe`. Lê as instruções locais aplicáveis, [README](../README.md), [DEVELOPMENT](../DEVELOPMENT.md) e o estado do Git. A base da auditoria é `ec06ef1` (v1.0.6). Se o código evoluiu, confirma cada problema antes de alterar. Preserva trabalho local e integra soluções já existentes.
2. Implementa **E0 a E7**, pela ordem abaixo, incluindo código, migrações, interface, testes e documentação necessários. Começa pela primeira etapa por concluir. Avança pelas restantes sem esperar por autorização entre etapas. A secção «Evoluções posteriores» fica fora deste pedido.
3. Para cada correção, cria primeiro o teste que demonstra o problema, confirma a falha relevante e corrige-a. Executa os testes afetados. Deixa a aplicação utilizável ao terminar cada etapa. Evita reescritas globais, formatação alheia à alteração e mudanças de stack.
4. Atualiza as caixas e o registo abaixo à medida que avanças. Só marca uma etapa depois de verificar os critérios obrigatórios correspondentes em [ACEITACAO.md](ACEITACAO.md). Um teste com resposta simulada valida a aplicação. Regista em separado qualquer ensaio real.
5. Se faltar uma ferramenta ou uma credencial, conclui o que for independente. Em caso de interrupção, guarda aqui os testes executados, a falha precisa e a próxima ação concreta. Ao retomar, verifica o estado em disco antes de confiar nas caixas.
6. No fim, resume em português europeu o que mudou, como testar o percurso principal, os resultados, as limitações e os cuidados de atualização. Deixa as alterações locais. Publicação, commits, push, release e alterações à instalação em uso exigem um pedido próprio.

### Progresso da implementação

- [x] E0 — Reproduzir os problemas e preparar testes isolados.
- [x] E1 — Fixar línguas e versões e impedir uma entrega indevida.
- [x] E2 — Proteger ficheiros e confirmar o alinhamento de traduções externas.
- [x] E3 — Unificar as verificações e as decisões sobre avisos.
- [x] E4 — Dar contexto útil, terminologia e memória ao modelo.
- [x] E5 — Rever problema a problema e facilitar a leitura humana.
- [x] E6 — Isolar o oMLX e encadear tradução e revisão com retoma.
- [x] E7 — Validar o percurso completo, desempenho e atualização.

**Registo de execução** —

- E0 · 2026-12-21 · 8a4293b (v1.0.6). Árvore limpa. `npm run prepush` e Chrome (14/14) passaram com acesso às caches. Base temporária anterior à migração, dois projetos, papéis, recursos, simulador e edição durante inferência. Antes das correções, aprovação, troca de par e aplicação destrutiva devolveram 200, versão final 201, vizinho apenas com quebras de linha e DOCX vazio exportado. Segue E1.
- Medição inicial · `python3 -B worker/benchmark.py`, mediana de três passagens para 100, 500, 1000 e 2000 segmentos, respetivamente 0,026 / 0,602 / 2,360 / 9,350 s e 2 824 350 / 71 221 750 / 287 191 500 / 1 153 383 000 bytes. `SCRIBE_BENCH=1 go test -count=1 -v -run TestDocumentReadCost ./internal/app`, mediana de 31 listagens de um documento em base temporária 101 / 358 / 691 / 1417 µs, resposta 304 com 0 bytes em todos os casos.
- E1 · 2026-12-21 · Migração transacional, línguas por documento, revisões, decisões justificadas e entregas separadas. A1 exercitado em Go e Python, incluindo restauro, interrupção, retoma, anulação, edição concorrente, revisão de regras durante a escrita e proposta antiga. Chrome confirmou o tipo e a revisão enviados. Segue E2.
- E2 · 2026-12-21 · TXT/Markdown protegidos, regiões DOCX e pré-visualização externa com confirmação. Passaram testes de CRLF, listas após edição, proposta e anulação, estilos desligados, entidades, âncoras, tabelas, exclusões, pares trocados em Chrome e preservação da ordem no destino. A primeira diferença estrutural é indicada e o teste da API confirmou que guardar uma lacuna, reabrir e corrigir os pares mantém as posições. O ensaio adicional de campo DOCX com vários parágrafos e cores diferentes passou. Segue E3. Word e LibreOffice não encontrados em `/Applications`.
- E3 · 2026-12-21 · Em curso. Contrato partilhado, controlos na importação, aprovação e entrega, verificação sem IA e ligações entre repetições. A amostra deteta 6, 7, 8, 10 e 14 sem falsos alertas nos controlos. Falta individualizar ocorrências múltiplas, ampliar os casos ambíguos, nomes e tratamento e concluir a matriz de decisões. Dos casos iniciais de E4/E5, passaram a vizinhança útil e a pré-visualização dos riscos da proposta. E4–E7 continuam por concluir.
- Medição intermédia · 2026-12-21 · Mesmos comandos de E0. 0,027 / 0,618 / 2,438 / 9,690 s e 2 596 050 / 65 480 250 / 264 208 500 / 1 061 417 000 bytes. Listagens 104 / 388 / 864 / 1707 µs, resposta inalterada com 0 bytes. A lista ainda lê os blocos. Inferência simulada, sem ensaio linguístico real. Passaram `npm run prepush`, `go vet ./...`, testes Go sem cache, 38 testes Python, 14 da interface, 16 no Chrome e `git diff --check`. Compose validado com dados fictícios. Imagem construída e worker `--once` iniciado sem rede, com fila sintética vazia. A integração completa API → SQLite → Python foi testada localmente fora do contentor.

- E3 · 2026-12-22 · Contrato Go/Python por ocorrência, incluindo valores ambíguos, limites de palavra, decisões específicas e variações intencionais. A3 passou com as duas amostras e com uma dispensa criada na API e conservada na exportação Python. Nomes e tratamento são indícios heurísticos.
- E4 · 2026-12-22 · Esquema 2. A4 com pedidos simulados de tradução e revisão, vizinhos Markdown, referência aprovada, memória validada por par, conflito terminológico, instruções no texto e recuperação de limites. Testes Go das permissões, alteração de termos e conflitos de versão. Chrome confirmou validação e criação no glossário. Orçamento estimado em bytes, sem contador de tokens do servidor.
- E5 · 2026-12-22 · A5 com respostas simuladas, correções independentes, decisão individual, revisão repetida, edição concorrente, pedido de contexto, falhas e anulação seletiva. A amostra de revisão mantém os cinco alertas após a revisão e reconhece as propostas simuladas de sentido. Leitura corrida e regresso por teclado em duas larguras no Chrome. Passaram prepush, vet, testes Go sem cache e Chrome (18/18). Sem ensaio linguístico real.
- E6 · 2026-12-22 · A6 em Go, Python e Chrome. Modelos e Thinking por fase, diagnóstico sintético, recusa de chave e memória insuficiente simuladas, cancelamento e interrupções. Seleção por ID, pausa aos cinco, retoma, duplo clique, falha ao criar a revisão, reinício e edição concorrente. A tarefa seguinte e o fecho da anterior partilham a transação. No ensaio das 16 passagens, a API e o worker fizeram 16 traduções e 16 revisões locais simuladas, com dez propostas e seis controlos. A aplicação individual das propostas manteve a aprovação separada. A versão final reimportada conservou a ordem, os valores e as variáveis.
- E7 · 2026-12-22 · Listagem com contadores e worker com releitura por revisão. A primeira medição com contexto por segmento chegou a 13,111 s para 2 000 segmentos. Após a otimização, as medianas nas mesmas condições de E0 foram 0,023 / 0,373 / 1,458 / 5,870 s e 2 596 050 / 65 480 250 / 264 208 500 / 1 061 417 000 bytes. Listagens 77 / 78 / 76 / 80 µs, resposta 304 com 0 bytes nos quatro tamanhos. A escrita completa da lista de blocos continua a ter custo acumulado quadrático.

- Fecho · 2026-12-22 · Passaram `npm run prepush`, `go vet ./...`, `go test -count=1 ./cmd/... ./internal/...`, 55 testes Python, 14 da interface, 18 no Chrome e `git diff --check`. Compose validado com configuração fictícia. A imagem final criou o esquema 2 e processou uma importação e uma exportação com `--once` sem rede. A cópia foi reposta noutro diretório temporário do contentor, mantendo o caminho interno. Conferidos o original, a versão final, a integridade SQLite, as chaves externas e o novo arranque do worker. Migrações sintéticas de versões 0 e 1 verificadas em Go. Nenhum volume real ou serviço de autenticação foi utilizado. Ficam para validação humana o oMLX real, a qualidade linguística e a abertura dos DOCX em Word ou LibreOffice.

## O que já existe e deve continuar a funcionar

| Área                        | Onde começar                                                                                                                                       | Proteções a manter                                                                                                                 |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| API Go e SQLite             | [api.go](../internal/app/api.go), [store.go](../internal/app/store.go), [editor.go](../internal/app/editor.go), [undo.go](../internal/app/undo.go) | nox-auth, proprietário, editor e leitor, permissões por projeto, lixo e restauro, histórico e anulação seletiva                    |
| Importação, IA e exportação | [scribe_worker.py](../worker/scribe_worker.py), [Dockerfile](../Dockerfile), [compose.yaml](../compose.yaml)                                       | Uma fila persistente, um processo de trabalho, cancelamento, retoma, progresso e pré-visualização durante a geração                |
| Interface React/TypeScript  | [Editor.tsx](../web/src/Editor.tsx), [drafts.ts](../web/src/drafts.ts), [workspace.ts](../web/src/workspace.ts), [api.ts](../web/src/api.ts)       | Gravação automática, conflitos, recuperação de rascunhos, histórico, atalhos, pesquisa, filtros, capítulos, intervalos e telemóvel |
| Recursos                    | [resources.go](../internal/app/resources.go), [excerpts.go](../internal/app/excerpts.go), [Resources.tsx](../web/src/Resources.tsx)                | Excertos bilingues, memórias de projeto e partilha deliberada, com acesso limitado aos recursos autorizados e ativos               |

Mantém **Só importar** como predefinição, a tradução das lacunas e as operações independentes de tradução e revisão. O utilizador pode trabalhar manualmente. Segue a linguagem visual existente, usa PT-PT na interface, rótulos explícitos, teclado e foco previsível. O par EN → pt-PT serve apenas para os testes.

Usa bases, pastas e serviços de teste temporários. Não abras nem migres o volume real, não uses `docker compose down -v` e não alteres o nox-auth ou outros repositórios. Não envies documentos para serviços externos. Mantém as chaves no servidor, fora de pedidos do navegador, diagnósticos e exemplos.

## E0 — Testes de partida

- Regista a versão inicial e executa as verificações indicadas em [ACEITACAO.md](ACEITACAO.md). Distingue falhas já presentes de regressões introduzidas.
- Reutiliza [translation_test.go](../internal/app/translation_test.go) para o caminho real API → SQLite → Python `--once` → API com servidor local simulado, [test_scribe_worker.py](../worker/test_scribe_worker.py) para os formatos e [navigation.browser.mjs](../web/tests/navigation.browser.mjs) para a interface. O teste de navegador atual simula a API.
- Prepara dados sintéticos, um servidor que capture pedidos e devolva respostas parametrizáveis, e uma base de teste representativa do esquema antigo. Gera os pequenos DOCX de teste em memória. Cria o ensaio de desempenho antes de alterar a persistência.
- Reproduz pelo menos a aprovação com variável em falta, a mudança de língua, o contexto vazio e a proposta que estraga uma tradução. Converte cada reprodução numa regressão permanente ao corrigir o caso. Evita fixar o comportamento errado como resultado desejado.

**Concluir com** os cenários A0 e a medição inicial de A7 reproduzíveis sem chave de IA.

## E1 — O que pode ser entregue

A versão auditada permitiu aprovar «Enviar 43 artigos.» para «Send 42 items to {name}.» e exportar `Livro_pt-PT.txt`. Mudar o destino do projeto para francês produziu `Livro_fr.txt` com o mesmo conteúdo. Corrige os dois caminhos na API e no processo Python.

### Identidade e migrações

- Em `openDB`, acrescenta migrações SQLite versionadas e transacionais. A API prepara o esquema antes do processamento de tarefas. Mantém compatibilidade com bases existentes, vistas `live_*`, lixo, `changes`, `job_effects`, exportações e tarefas pendentes. Sincroniza o esquema usado nos testes Python. Um processo incompatível deve falhar de forma explícita antes de escrever.
- Fixa `source_lang` e `target_lang` por documento ao importar. Valida códigos de língua e variantes regionais na API e em [ProjectSettings.tsx](../web/src/ProjectSettings.tsx). Com documentos existentes, oferece criar outro projeto para o novo par, sem copiar conteúdos ou associações incompatíveis. Protege também `updateProject` contra pedidos diretos.
- Para documentos antigos, incluindo os que estão no Lixo, cruza os dados do projeto com o histórico disponível, incluindo `jobs.options.project`. Quando não houver evidência segura, conserva o par como provisório, mostra o motivo e pede confirmação antes de inferência, promoção para memória ou entrega. Preserva as permissões e o estado de cada documento. Evita inferir a língua a partir do texto ou só do nome do ficheiro.
- Usa o par fixo em criação e execução de tarefas, pesquisa de recursos, `readExcerptSegment`, histórico e nome das exportações, listagem e descarga. Guarda o par efetivo de cada nova exportação. Em ficheiros antigos preserva o nome conhecido e identifica os de origem incerta.
- Separa a versão do texto por segmento da revisão global do documento. A primeira muda quando muda o conteúdo, incluindo marcas. A segunda identifica o estado confirmado para entrega, incluindo aprovações, decisões, alinhamento, exclusões e versões dos recursos e regras aplicáveis. Usa versões monotónicas e comparação transacional para impedir escritas concorrentes, mesmo se o texto voltar a um valor anterior. Inclui operações de anulação.

### Regra comum de aprovação e exportação

Aplica a mesma política em `updateBlock`, `createJob`, `export_document` e [ExportSheet.tsx](../web/src/ExportSheet.tsx). A API devolve motivos estruturados com código, segmento e ação possível. A interface leva ao primeiro bloqueio. Uma chamada direta à API fica sujeita às mesmas condições.

| Situação na versão atual                                                                                                        | Comportamento                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Texto visível em falta, mesmo se só contiver espaços ou `<b></b>`                                                               | Permitir guardar para continuar. Recusar aprovação e qualquer exportação com lacunas.                                                      |
| Estrutura impossível de reconstruir ou ficheiro inválido                                                                        | Preservar dados e explicar o problema. Recusar a exportação afetada.                                                                       |
| Variável obrigatória perdida, duplicada ou alterada, ou marcador protegido danificado                                           | Exigir correção antes de aprovar ou entregar. Sem dispensa. Permitir rascunho apenas se a estrutura for válida e o texto estiver completo. |
| Diferença importante de sinal, quantidade, unidade, nome, ligação ou termo obrigatório, ou problema de sentido grave ou crítico | Exigir correção ou decisão humana explícita e justificada sobre a ocorrência. A decisão fica no histórico.                                 |
| Preferência ou questão ligeira                                                                                                  | Mostrar sem bloquear. Não reescrever automaticamente.                                                                                      |
| Falta de aprovação humana atual, par provisório, alinhamento pendente ou exclusão por confirmar                                 | Impedir entrega final. Permitir rascunho identificável se for possível reconstruir o documento completo.                                   |

- Recalcula os controlos sobre o resultado pretendido **antes** de aprovar. Só uma ação explícita de aprovação pode aprovar. Aplicar uma sugestão, incluindo pela ação antiga `accept_suggestion`, deixa o texto por aprovar. Editar retira a aprovação da versão anterior. Mantém o rascunho se uma aprovação for recusada. Distingue «traduzido», «verificado por regras», «revisto pela IA» e «aprovado por uma pessoa».
- Apresenta **Exportar rascunho** e **Exportar versão final**. Guarda o tipo explícito na tarefa, marca o primeiro com `_rascunho` e trata pedidos antigos sem tipo como pedidos de rascunho. A versão final exige todos os segmentos editáveis aprovados na versão atual e todos os bloqueios resolvidos. A revisão pela IA é opcional. Depois de uma correção humana, assinala a alteração de versão e permite a aprovação sem nova chamada ao modelo.
- Ao enfileirar, regista a revisão confirmada. O processo Python volta a conferir a versão e os controlos do documento inteiro antes de gerar e, em transação curta, antes de publicar o registo. Se o estado mudou, rejeita o pedido desatualizado, limpa o ficheiro temporário e pede reconfirmação. Usa `409` para conflitos síncronos e um código equivalente na tarefa assíncrona. Preserva exportações anteriores.
- Em cada entrega, guarda e mostra um resumo com línguas, versão, cobertura, exceções justificadas, itens não processados, decisões pendentes de baixa gravidade e data. Mostra-o também nas exportações anteriores quando existirem dados. Não atribuas retroativamente garantias a versões antigas.

**Concluir com** A1, incluindo a exportação em fila e o restauro de uma base anterior.

## E2 — Ficheiros fiéis e comparação externa

Em `text_blocks`, `docx_blocks`, `paragraph_content`, `import_document`, `write_paragraph` e `export_docx` separa texto editável, marcação e estrutura imutável. Conserva uma correspondência estável entre segmento e localização no ficheiro. Mantém leitura dos documentos antigos sem obrigar a nova importação ou perder edições.

1. **TXT e Markdown.** Guarda separadores, prefixos, indentação, finais de linha e delimitadores fora do texto que o modelo e o editor podem substituir. Protege código em linha e blocos cercados por acentos graves ou tils, destinos de ligações, imagens e estrutura das tabelas. Permite traduzir o rótulo da ligação. Reconstrói pelo mesmo caminho após tradução, edição, sugestão e anulação. Perante sintaxe desconhecida, conserva o trecho e avisa.
2. **DOCX.** Parte do original para tradução e da tradução importada para revisão externa. Deixa parágrafos protegidos e inalterados intactos. Preserva estilos, tabelas, espaços, quebras e referências. Representa ligações, notas e campos por âncoras protegidas. Valida presença e posição permitida. Interpreta valores explícitos de estilo e trata entidades uma só vez. Compara ênfase na origem, destino e proposta. Se um trecho misto não puder ser reconstruído fielmente, conserva-o e identifica a limitação antes da entrega.
3. **Exclusões.** Mostra no início e no fim texto em cabeçalhos, rodapés, notas, caixas e outras partes fora do processamento. Indica se a cópia inclui comentários, revisões ou propriedades. Regista a decisão sobre os trechos excluídos. Não os contes como traduzidos. Explica perdas inevitáveis de conversão entre formatos.
4. **Revisão externa.** Em [WorkspaceViews.tsx](../web/src/WorkspaceViews.tsx), acrescenta uma pré-visualização bilingue antes da primeira revisão. Mesmo com contagens iguais, pede confirmação dos pares. Realça divergências de títulos, números, extensão e estrutura como indícios. Permite corrigir pares trocados e assinalar lacunas sem deslocar o restante texto. Guarda a correspondência separada das posições do ficheiro de destino. Não descartes blocos, não inventes pares para diferenças estruturais e não inicies a revisão dos pares incertos. Mostra o primeiro desacordo e como o corrigir se exigir preparação externa.

**Concluir com** A2, primeiro com o conteúdo original inalterado, depois com uma edição e uma revisão.

## E3 — Verificações independentes da IA

Hoje [qa.go](../internal/app/qa.go) e `qa` em Python produzem mensagens diferentes para o mesmo erro e a dispensa depende da mensagem. Define um contrato único com casos de teste partilhados pelos dois executores. Uma alteração de idioma da interface não pode alterar uma decisão editorial.

- Guarda uma identidade estável por problema com regra e versão, documento, segmento, ocorrência e valores comparados. Separa o texto apresentado da identidade. Associa a decisão ao conteúdo relevante, autor, data, motivo e versão. Uma nova verificação conserva a decisão se a ocorrência e a regra continuarem iguais. Reabre-a se mudarem. Migra dispensas antigas apenas com correspondência inequívoca. Impede a dispensa de falhas de integridade.
- Analisa texto visível, variáveis nomeadas, posicionais e repetidas, endereços, números com sinais, separadores locais, percentagens, moedas, unidades coladas ou separadas e identificadores. Compara valores normalizados mantendo os originais e a associação ao rótulo ou unidade. Evita interpretar códigos como quantidades ou validar só a lista ordenada de números. Sinaliza ambiguidades para conferência.
- Faz correspondência terminológica por palavras e expressões, com limites Unicode, alternativas autorizadas e regras do projeto. Distingue preferido, obrigatório, manter original e proibido. Preserva o modo antigo `translate` como preferido e `preserve` como manter original. Uma regra nova não deve endurecer retroativamente todas as preferências.
- Corre os controlos na importação de uma tradução externa, geração, edição, pré-visualização e aplicação de propostas, aprovação, anulação e exportação. Expõe **Verificar documento** sem IA. Invalida resultados afetados por mudanças de glossário ou regras. Nunca uses avisos em cache como única prova de que o ficheiro está pronto.
- Compara o documento inteiro para encontrar traduções divergentes de passagens repetidas, nomes, termos e formas de tratamento. Agrupa ocorrências com ligações e contexto. Permite variação intencional. Trata indícios como avisos, evitando substituições globais automáticas.

**Concluir com** A3 em Go e Python e o ensaio das duas amostras sem depender do modelo.

## E4 — Contexto, glossário e memória antes de gerar

Em `process_ai`, o vizinho de «It was rusty.» podia ser só uma quebra de linha e `memory_matches` era consultado depois da tradução. Constrói um contexto comum para `translate_text` e `review_text`, com instruções próprias para cada operação.

1. Mostra na preparação a variante linguística, finalidade, público, tom, tratamento, ortografia e instruções do projeto. Preserva os cinco perfis atuais. Orienta o perfil literário para voz, nomes e relações, o técnico para termos e unidades, o científico para rigor e grau de certeza e o de marketing para público e alegações. O perfil geral deve funcionar sem configuração avançada.
2. Procura os segmentos editáveis úteis mais próximos dos dois lados, ignorando separadores, código e vazios. Respeita a secção, inclui o título e, em tabelas, cabeçalho e linha pertinentes. Acrescenta traduções vizinhas já validadas, lidas do estado efetivamente guardado. Limita o que é enviado sem ampliar a seleção a alterar.
3. Permite criar e editar um termo a partir de uma seleção, respeitando permissões. Guarda o par linguístico, as variantes aceites, o modo e a versão. Deteta conflitos, incluindo glossários antigos partilhados por pares diferentes, e mostra-os antes de aplicar. Envia `alternatives` como lista. Guarda nomes recorrentes e decisões de tratamento no perfil ou no glossário.
4. Distingue **guardar excerto** de **validar para reutilização**. Consulta a memória antes de ambas as chamadas. Usa apenas entradas validadas, ativas, do par exato e de coleções autorizadas associadas ao projeto. Começa por correspondências exatas e excertos relevantes. Não promociones memórias antigas sem evidência de validação. Dá prioridade ao glossário explícito, mostra conflitos e a proveniência dos exemplos. Ao eliminar um documento, identifica separadamente os excertos partilhados que possam permanecer.
5. Separa instruções de dados. Trata documento, vizinhos e exemplos como texto a processar, mesmo se contiverem ordens. Pede ao tradutor apenas o segmento atual, com factos, negações, modalidade, condições, ambiguidades, nomes e marcas preservados. Pede ao revisor que confronte as duas línguas e aponte problemas demonstráveis com a menor correção necessária. Permite uma resposta sem problemas. Não uses o texto da revisão da amostra como referência para traduzir o original.
6. Reserva espaço para instruções, segmento, resposta e raciocínio quando ativo. Remove primeiro os exemplos de menor relevância. Se for preciso dividir, usa limites de frase seguros, protege marcas e guarda a correspondência para recomposição. Se a revisão perder o alinhamento, pede contexto ou intervenção. Nunca cortes texto silenciosamente.

**Concluir com** A4, inspecionando os pedidos simulados nas duas operações.

## E5 — Revisão bilingue e aprovação humana

Substitui a proposta única por uma lista de ocorrências por versão em `review_text`, `review_suggestion`, `save_block`, `updateBlock`, [Segments.tsx](../web/src/Segments.tsx) e [Editor.tsx](../web/src/Editor.tsx). Mantém leitura das propostas antigas e o histórico de cada execução.

- Define um contrato JSON estrito com resultado «sem problemas», «problemas» ou «preciso de contexto». Para cada problema pede trecho original, trecho traduzido, substituição mínima, categoria, gravidade e explicação curta em PT-PT. Usa uma âncora adjacente para inserções ou omissões. O servidor associa identificador, tarefa e versão de base. As categorias e um exemplo constam de [A5](ACEITACAO.md#a5-revisão-por-problema).
- Valida tipos, limites, categorias, gravidade, existência e unicidade dos trechos, sobreposições e alterações efetivas. Faz no máximo uma tentativa de reparação da resposta inválida. Se falhar, assinala falha de revisão. Se faltar contexto, mostra a dúvida e encaminha para leitura humana. Nenhum destes casos conta como «sem problemas».
- Calcula as diferenças e os avisos **da proposta** antes de oferecer aplicação. Mostra separadamente os do texto atual. Impede aplicar alterações que violem marcas protegidas. Mantém o texto se uma proposta for inválida.
- Dá ações individuais de aceitar, rejeitar e editar. Regista autor, motivo quando exigido, data, versão e resultado. Ao aceitar uma de duas correções independentes, volta a localizar e validar a outra. Se houver conflito, exige reconfirmação. Uma edição manual invalida a cobertura anterior. Uma nova revisão conserva propostas pendentes e decisões anteriores, sem duplicar o mesmo problema aberto. Anular respeita trabalho posterior.
- Mostra primeiro os riscos críticos e graves. Deixa preferências recolhidas. Acrescenta filtros para pendentes, alterações desde a revisão, segmentos sem revisão válida e divergências. Distingue no progresso as aprovações humanas das versões efetivamente revistas pela IA. Uma leitura sem erros detetados não aprova o segmento.
- Acrescenta **Leitura corrida** da tradução por secção, com títulos e parágrafos. Permite voltar ao mesmo segmento bilingue sem perder seleção, posição ou rascunho. Garante uso por teclado, em ecrã largo e em telemóvel.

**Concluir com** A5, incluindo duas correções no mesmo segmento, uma segunda passagem sem propostas e uma edição concorrente.

## E6 — Servidor do LLM e percurso «Traduzir e rever»

### Integração com o servidor do LLM

- Isola a listagem e o diagnóstico em [models.go](../internal/app/models.go) e a geração, leitura incremental, cancelamento e limites em torno de `chat` no Python. Define operações pequenas com um adaptador para oMLX. Começa com o URL e a chave vazios. Usa exclusivamente a ligação guardada pelo proprietário nas Definições da aplicação. Aceita servidores HTTP e HTTPS por nome ou IP, na mesma máquina ou noutra. Usa `/v1` quando falta o caminho e respeita a base indicada pelo proprietário. Mantém o bloqueio de proxies de ambiente e de redirecionamentos. Ao mudar o destino, exige a chave desse servidor. Preserva as ligações já guardadas nas Definições.
- Adiciona **Testar ligação** nas definições com um pedido sintético explícito. Distingue API da app disponível, servidor acessível, autenticação válida, modelo disponível e geração válida. Mostra ações concretas para chave recusada, modelo ausente, limite de contexto, falta de memória, interrupção e JSON inválido quando identificáveis. Mantém `/healthz` leve. Mostra falhas de listagem nas definições.
- Configura a ligação, os modelos e o raciocínio exclusivamente nas definições da aplicação. Obtém os modelos pelo URL e chave de API. A revisão pode usar o mesmo modelo da tradução ou outro escolhido na lista. Mantém o modelo durante cada fase e lê as definições globais ao iniciar ou retomar. Preserva os três estados de **Thinking**, omitindo o parâmetro quando a opção é a predefinição do modelo. Usa esquema JSON e contagem de tokens do servidor só quando suportados. Mantém validação local, limites, cancelamento e respostas com e sem streaming.
- Regista por execução modelo, versões disponíveis, parâmetros pedidos e confirmados, versões das instruções e recursos, tempos e classes de erro. Sinaliza parâmetros desconhecidos. Evita duplicar texto privado, instruções completas e respostas brutas em diagnósticos. Não adiciones telemetria externa.

### Orquestração

1. Em [JobControls.tsx](../web/src/JobControls.tsx) e no importador oferece **Traduzir e rever** para documento, capítulo ou intervalo. Mostra seleção e contagem antes de iniciar. Permite uma amostra opcional dos primeiros cinco segmentos elegíveis, parar para avaliar e continuar pelos restantes.
2. Usa tarefas persistentes relacionadas na fila existente. Guarda a seleção por identificadores e a fase atual. Traduz apenas as lacunas, preserva edições e aprovações, verifica a seleção e cria a revisão sobre o texto realmente guardado. Se não houver lacunas, passa diretamente à verificação. Exige texto preenchido e pares alinhados para rever. Os avisos sobre uma tradução podem ser investigados na revisão e continuam sujeitos às regras de entrega de E1.
3. Cria a tarefa seguinte uma única vez, após sucesso e cobertura da seleção. Garante a unicidade na base de dados, mesmo após reinício ou duplo clique. Uma falha, cancelamento, eliminação ou alteração concorrente impede avanço indevido. Permite retomar a fase incompleta sem repetir resultados válidos. Revê a validade dos resultados no reinício. Anular uma fase invalida dependências incompatíveis e conserva alterações humanas posteriores.
4. Faz `save_block` devolver o resultado efetivo. Guarda em conjunto texto, histórico, resultado e cursor. Mostra aplicados, revistos sem propostas, com propostas, preservados por aprovação, desatualizados, por processar e falhados. O cursor técnico pode avançar quando a gravação perde uma corrida. A cobertura da nova versão não avança. Se nada for elegível, explica porquê sem criar uma tarefa fictícia de 0/0.

**Concluir com** A6, incluindo falha entre fases, reinício, retoma, cancelamento e indisponibilidade do oMLX.

## E7 — Preparar a entrega do refactor

- Executa a matriz de aceitação completa. Compara o desempenho com E0. Evita carregar todos os blocos para mostrar contadores na lista de documentos e evita retransmissões quando o estado não mudou. Conserva a paginação e os ETags. Documenta o custo que permanecer na escrita por segmento.
- Ao extrair módulos de `scribe_worker.py`, inclui-os na imagem final. O Dockerfile original copia apenas esse ficheiro. Verifica a execução de `--once` numa base temporária com o esquema novo, os caminhos de Compose e a disponibilidade dos contratos necessários em produção.
- Atualiza README e documentação de desenvolvimento com o fluxo real, opções, limitações de formato, configuração local, cópia, atualização e restauro. Ensaia migração e recuperação apenas em dados sintéticos. Se alguma operação exigir um ambiente ausente, regista o que ficou por verificar.
- Corre A7 e revê as alterações no Git. Não deixes capturas, caches, documentos privados, bases de teste, segredos ou resultados de compilação como ficheiros do projeto.

**Concluir com** um percurso testado nas duas entradas, resultados registados e uma lista honesta do que requer validação humana ou equipamento adicional.

## Evoluções posteriores

Estas decisões ficam para um pedido posterior, consoante o uso observado.

| Necessidade                                       | Próxima alteração e critério                                                                                                                                                                                                                                                 |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Livros longos e gravações dispendiosas            | Migrar `documents.blocks` para registos SQLite por segmento com ordem, ID e versão, separar estrutura, guardar apenas alterações e obter diferenças desde a última revisão. Uma única fonte de verdade. Repetir A7 e verificar anulação, retoma e exportação antes e depois. |
| Muitas traduções externas com divisões diferentes | Expandir a pré-visualização para juntar, dividir e relacionar um ou vários parágrafos de cada lado. Conservar posições de exportação e testar lacunas sem deslocação em cadeia.                                                                                              |
| Reutilização noutras ferramentas                  | Exportar e importar glossários e memórias com pré-visualização de conflitos, começando por CSV e TMX. Avaliar XLIFF quando existir um fluxo de intercâmbio.                                                                                                                  |
| Trabalho de equipa ou formatos adicionais         | Avaliar atribuição a segundo revisor, cópia DOCX de distribuição com remoção explícita de metadados, PDF/OCR e EPUB separadamente. Manter um único processo de trabalho até existir um protocolo seguro de reserva de tarefas.                                               |
