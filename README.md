# nox-scribe

Webapp local para tradução e revisão bilingue com modelos servidos pelo oMLX no Mac. Tradução e revisão são fluxos independentes. Os documentos, decisões, glossários e memórias ficam num volume Docker local.

## Requisitos

- Docker Desktop com Compose no mesmo Mac que executa o [nox-auth](https://github.com/mapherez/nox-auth) e o oMLX.
- nox-auth instalado e a correr, com o email do proprietário em `NOX_AUTH_ALLOWED_EMAILS`. Os volumes partilhados `nox-suite-local` e `nox-auth-admin` têm de existir.
- oMLX a servir pelo menos um modelo de texto na API `/v1`, acessível aos contentores pelo host `host.docker.internal`. Configure uma chave de API no oMLX quando o servidor escutar fora de `127.0.0.1`. **Não exponha a porta do oMLX no Twingate nem num tunnel público.**

## Instalação

1. Copie `.env.example` para `.env`.
2. Configure `NOX_SCRIBE_PUBLIC_URL` com o endereço exato usado no browser, `NOX_AUTH_PUBLIC_URL` com o endereço HTTPS do Auth, `NOX_SCRIBE_OWNER_EMAIL`, `OMLX_API_KEY` e `OMLX_DEFAULT_MODEL` (ID apresentado pelo oMLX).
3. Se o acesso for pelo Twingate, configure `NOX_SCRIBE_BIND_ADDRESS` com o IP local do Mac acessível ao Twingate e publique apenas essa combinação IP/porta como recurso privado. Para uso apenas no próprio Mac, use `127.0.0.1` e `http://127.0.0.1:8097` como origem.
4. Execute `docker compose up -d --build` e abra `NOX_SCRIBE_PUBLIC_URL`. O serviço pontual `auth-setup` regista a callback privada no nox-auth; a sua saída com código 0 é normal.

### Entrada de um colaborador

1. Na instalação do **nox-auth**, acrescente o email Google da pessoa a `NOX_AUTH_ALLOWED_EMAILS` no `.env`, mantendo os emails existentes. Aplique a configuração recriando o serviço Auth com o volume de dados existente. Esta autorização é válida para a suite. [Configuração do NoX Login](https://github.com/mapherez/nox-auth#update-or-change-allowed-accounts)
2. No **nox-scribe**, abra **Colaboradores** na barra principal e adicione o email. Pode fazê-lo antes de criar projetos. Em **Gerir projetos**, escolha **Editor** ou **Leitor** para cada projeto. As atribuições existentes aparecem nesta lista após a atualização.
3. No ecrã de entrada, a pessoa pode escolher **Escolher outra conta Google**. Com uma sessão aberta, **Definições → Mudar de conta** abre o seletor de contas. **Último acesso ao Scribe** regista a abertura da aplicação com uma sessão autenticada a partir desta versão.

### Acesso exclusivo ao Scribe

A autorização atual do NoX Login abrange a suite. Para permitir que um proprietário convide alguém exclusivamente para o Scribe, seria preciso alterar o contrato entre os dois serviços.

| Componente                     | Alteração necessária                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Política e sessões do NoX Auth | Guardar concessões e revogações por aplicação e conta. Consultar a concessão do cliente que iniciou o login na callback Google, na reutilização da sessão e na revalidação das credenciais. A lista global continuaria a representar o acesso à suite. [Admissão durante o login](https://github.com/mapherez/nox-auth/blob/v0.0.1/internal/auth/server.go#L347) · [Persistência e admissão](https://github.com/mapherez/nox-auth/blob/v0.0.1/internal/auth/store.go#L201)                                                                                 |
| Credenciais e cliente Go       | Distinguir a admissão no Scribe do privilégio administrativo da suite. Hoje, a emissão de identidade atribui `nox_admin` e o cliente Go exige esse sinal tanto na entrada como na revalidação. Uma conta convidada precisa de uma credencial limitada ao cliente Scribe. [Emissão](https://github.com/mapherez/nox-auth/blob/v0.0.1/internal/auth/store.go#L404) · [Validação no cliente](https://github.com/mapherez/nox-auth/blob/v0.0.1/client/client.go#L154)                                                                                          |
| Comunicação do Scribe com Auth | Após autorização do proprietário, o servidor do Scribe teria de pedir a concessão ou revogação por uma operação privada limitada ao próprio cliente e confirmar o resultado na página **Colaboradores**. Uma falha entre os serviços precisaria de permitir nova tentativa. O endpoint de admissão documentado a partir do serviço Auth v0.0.2 apenas consulta o estado para credenciais independentes. [Contrato da integração](https://github.com/mapherez/nox-auth/blob/main/docs/integration.md#independent-application-credentials-account-admission) |

## Fluxo de trabalho

1. Crie um projeto com línguas explícitas e um perfil de tom, público e domínio. Pode associar glossários e coleções de memória reutilizáveis.
2. Em **Novo documento**, selecione **Traduzir um original** ou **Rever uma tradução existente**. Pode importar TXT, Markdown e DOCX. Na revisão externa, confira os pares antes de iniciar a revisão. Pode trocar originais ou assinalar lacunas e guardar para continuar. A tradução conserva a ordem do ficheiro de destino. Se as divisões não coincidirem, corrija os ficheiros e volte a importar.
3. Por predefinição, **Só importar** abre o editor para escolher onde trabalhar. Em **Trabalhar em**, selecione um capítulo, um intervalo de segmentos ou **Documento inteiro**. A tradução preenche os segmentos em falta. A revisão fica disponível assim que a seleção tem tradução e preserva os segmentos aprovados. Para iniciar o documento inteiro logo na importação, selecione essa opção em **Depois de importar**.
4. Edite na coluna da tradução. O editor guarda o rascunho automaticamente. **Aplicar alteração** incorpora uma proposta e **Manter a minha versão** conserva o texto editado. **Aprovar e avançar** confirma o segmento no documento. Para reutilizar uma passagem, selecione-a no original ou na tradução e clique em **Adicionar à memória** junto à seleção. Selecione a passagem correspondente na outra língua e confirme **Guardar excerto**. Para guardar o segmento inteiro, use **Guardar na memória…**. Os filtros permitem encontrar traduções em falta, sugestões e avisos. O proprietário pode partilhar as entradas que escolher com outra memória nos recursos do projeto.
5. Escolha **Verificar documento** para consultar os avisos locais e abrir passagens repetidas com traduções diferentes. O glossário distingue termos preferidos, obrigatórios, proibidos e expressões a manter no original. Reveja números, unidades, códigos e ligações assinalados. Justifique as diferenças intencionais. A perda de variáveis exige correção.
6. Em **Exportar**, escolha **Exportar rascunho** ou **Exportar versão final**. Ambas exigem texto visível em todos os segmentos editáveis e estrutura válida. O rascunho recebe o sufixo `_rascunho`. A versão final requer aprovação humana atual e resolução dos impedimentos. A revisão pelo modelo é opcional. Se o documento mudar durante a preparação, confirme novamente a exportação. Cada novo ficheiro tem um resumo das verificações.

Para anular trabalho automático, use **Anular tradução ou revisão…** junto aos controlos da tarefa. Escolha a execução pela secção e data. Antes de confirmar, o editor mostra quantos segmentos vão ser repostos, quantos voltam a ficar por traduzir e quais têm alterações posteriores a preservar. Também pode repor os segmentos concluídos de uma tarefa interrompida. Para tarefas de versões anteriores, a disponibilidade depende do histórico guardado.

No telemóvel e no tablet, o botão **☰** abre a navegação pela esquerda. No desktop, a barra lateral está visível por defeito e pode ser recolhida. **Tradução**, **Revisão**, **Colaboradores** e **Definições** mantêm a mesma posição em todos os ecrãs. **Definições** reúne a sessão, o tamanho do texto e, para o proprietário, o modelo predefinido da área de trabalho. O modelo escolhido para uma tarefa tem prioridade sobre o do projeto, seguido da predefinição da aplicação e de `OMLX_DEFAULT_MODEL`.

Durante uma tarefa, o editor mostra a secção, o segmento em curso e quantos segmentos ficaram concluídos. A estimativa de tempo restante usa a duração dos segmentos já processados e aparece a partir do segundo. Quando o oMLX transmite a tradução em streaming, o editor mostra um excerto provisório. Cada tradução ou proposta de revisão fica disponível para edição depois de o segmento terminar. Pode sair do editor e regressar à tarefa em curso.

O seletor **Thinking** aplica-se à tarefa que vai iniciar. **Predefinição do modelo** usa a configuração do oMLX. **Ativado** e **Desativado** enviam `chat_template_kwargs.enable_thinking` em cada pedido de tradução ou revisão. O efeito depende do modelo e das opções fixadas no servidor. [Parâmetros do oMLX](https://github.com/jundot/omlx/blob/main/omlx/api/openai_models.py)

Nas novas importações TXT e Markdown, os separadores, a indentação e as quebras de linha ficam protegidos. Em Markdown, listas, cercas de código, código em linha, ligações e tabelas simples são tratados por fragmentos. Confirme construções aninhadas ou invulgares. O importador DOCX separa zonas editáveis do corpo e de tabelas em torno de hiperligações, campos e referências. Os elementos protegidos ficam no ficheiro. Verifique a ênfase e os estilos complexos após editar. A conversão entre formatos pode perder estrutura e formatação. Comentários e propriedades podem continuar presentes no DOCX. PDF e EPUB ficam fora desta versão.

**Atualização local.** Faça primeiro a cópia consistente descrita abaixo. Atualize API e worker em conjunto. O arranque do serviço de configuração ou da API migra a base SQLite. O worker verifica a versão antes de aceitar tarefas. As línguas ficam associadas ao documento. Confirme as línguas dos documentos antigos quando o histórico for insuficiente ou contraditório. Para mudar o par de um projeto com documentos, crie outro projeto nas definições. Os ficheiros exportados antes da migração continuam acessíveis sem um resumo retroativo. Para regressar à versão anterior use a cópia num volume separado.

**Eliminar e restaurar.** A ação **Eliminar** move o item para o **Lixo**, acessível na navegação principal. Antes de eliminar um projeto, o Scribe mostra os documentos e ficheiros abrangidos e identifica os recursos partilhados que continuam disponíveis. No Lixo, **Restaurar** devolve o item ao local de origem. **Eliminar definitivamente** remove os registos e ficheiros da aplicação.

## Dados e operação

- O volume `nox-scribe-data` contém a base de dados SQLite, originais e exportações. Preserve-o nas atualizações; não use `docker compose down -v`.
- Para uma cópia consistente, pare `api` e `worker`, copie o volume e volte a iniciar os serviços. Exemplo: `docker compose stop api worker`, seguido de `docker run --rm -v nox-scribe-data:/data:ro -v "$PWD":/backup busybox tar -czf /backup/nox-scribe-backup.tgz -C /data .`, e `docker compose up -d`.
- Para repor, pare `api` e `worker`, crie um volume novo com `docker volume create nox-scribe-restored` e extraia a cópia: `docker run --rm -v nox-scribe-restored:/data -v "$PWD":/backup busybox tar -xzf /backup/nox-scribe-backup.tgz -C /data`. Aponte `NOX_SCRIBE_DATA_VOLUME_NAME` para esse volume antes de reiniciar. Mantenha o volume anterior até confirmar o restauro e guarde a cópia em privado: contém sessões e documentos.
- O nox-auth controla sessões e acesso à suite. Se estiver indisponível depois do prazo de revalidação, a API recusa pedidos protegidos até recuperar. A inferência nunca muda para um fornecedor cloud.

## Desenvolvimento e verificações

O [plano de melhoria](Docs/PLANO.md) reúne a sequência de implementação, os critérios de aceitação e as amostras de tradução e revisão.

A interface usa [Vite+](https://viteplus.dev/) 1.6.0 para build, testes, formatação, lint e verificação de tipos. Na raiz do projeto, instale as ferramentas com `npm ci` e as dependências da interface com `npm ci --prefix web`. Os comandos de verificação também se executam na raiz.

```sh
npm run format   # formata a interface com Vite+ e o Go com gofmt
npm run check    # formatação, lint e tipos da interface; formato Go
npm test         # testes da interface, API, worker e política de release
npm run prepush  # check, todos os testes e build da interface
```

`npm run format` altera os ficheiros; `npm run prepush` apenas verifica. O Vite+ cobre a interface, enquanto os testes Go e Python continuam nos respetivos runtimes. O Docker faz o build da interface com a mesma versão de Vite+ definida no lockfile.

Depois de gerar o build em `web/dist`, `npm run test:browser --prefix web` verifica a navegação no Google Chrome com um perfil temporário. Os testes usam os ficheiros do build e simulam os pedidos de rede em memória.

`docker compose config --quiet` valida a configuração do Compose. Para validar o sistema completo, use um nox-auth e um oMLX ativos: entre com uma conta permitida, crie um projeto, importe uma amostra curta, traduza, reveja uma tradução externa e exporte. Teste também uma conta recusada e um colaborador com acesso apenas de leitura.

## CI e release

Cada push de código executa [CI](.github/workflows/ci.yml): `npm run prepush` e build da imagem Docker. A aprovação exige que todos esses passos passem. Um commit criado pelo script de release altera apenas a versão em `package.json`; o CI desse push reconhece-o e salta os trabalhos de validação. Não cancela o CI anterior.

Depois de fazer commit e push do código e de o CI desse push passar, execute `npm run release` na raiz (ou `npm run release -- 0.2.0`). O script exige uma árvore Git limpa, o commit de código já presente em `origin` e uma versão nova. Cria um commit só de versão, uma tag anotada e publica ambos num push atómico. A versão de release vive no `package.json` da raiz; `web/package.json` identifica apenas o pacote interno da interface.

O [workflow Release](.github/workflows/release.yml) só publica quando confirma que o **commit imediatamente anterior** teve um CI de push bem-sucedido com os jobs de validação e aprovação completos. Se esse CI ainda estiver a correr, espera por ele. Não repete testes nem o build de validação: constrói a imagem de publicação multi-arquitetura com a cache do CI, envia-a para `ghcr.io/<owner>/nox-scribe:vX.Y.Z` e cria a GitHub Release. Se não houver aprovação válida, para antes do build e da publicação. Para usar uma imagem publicada, defina `NOX_SCRIBE_IMAGE` no `.env` e execute `docker compose pull && docker compose up -d --no-build`.

## Atribuição

A interface usa o pacote oficial [Lucide React](https://lucide.dev/guide/packages/lucide-react). [Licenças Lucide e Feather](web/public/licenses/lucide-react.txt).

Este projeto usa o cliente Go de [nox-auth](https://github.com/mapherez/nox-auth), por mapherez, distribuído sob [CC BY-NC-SA 4.0](https://github.com/mapherez/nox-auth/blob/main/LICENSE). O nox-auth é um serviço separado e não está incluído na imagem do nox-scribe.
