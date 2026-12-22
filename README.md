# nox-scribe

Webapp local para tradução e revisão bilingue com um servidor de modelos no próprio computador ou noutra máquina. Tradução e revisão são fluxos independentes. Os documentos, decisões, glossários e memórias ficam num volume Docker local.

## Requisitos

- Docker Desktop com Compose no mesmo Mac que executa o [nox-auth](https://github.com/mapherez/nox-auth).
- nox-auth instalado e a correr, com o email do proprietário em `NOX_AUTH_ALLOWED_EMAILS`. Os volumes partilhados `nox-suite-local` e `nox-auth-admin` têm de existir.
- Servidor de modelos com chave de API e rotas compatíveis com o oMLX para listar modelos e gerar texto. Os contentores da API e do worker precisam de conseguir chegar ao servidor.

## Instalação

1. Copie `.env.example` para `.env`.
2. Configure `NOX_SCRIBE_PUBLIC_URL` com o endereço exato usado no browser, `NOX_AUTH_PUBLIC_URL` com o endereço HTTPS do Auth e `NOX_SCRIBE_OWNER_EMAIL`.
3. Se o acesso for pelo Twingate, configure `NOX_SCRIBE_BIND_ADDRESS` com o IP local do Mac acessível ao Twingate e publique apenas essa combinação IP/porta como recurso privado. Para uso apenas no próprio Mac, use `127.0.0.1` e `http://127.0.0.1:8097` como origem.
4. Execute `docker compose up -d --build` e abra `NOX_SCRIBE_PUBLIC_URL`. O serviço pontual `auth-setup` regista a callback privada no nox-auth; a sua saída com código 0 é normal.

### Configuração do servidor do LLM

1. Como proprietário, abra **Definições → Servidor do LLM**. Indique o URL base e a chave de API. Pode usar um IP de rede como `http://192.168.1.50:8000/v1`, um endereço DNS como `https://llm.example.com/equipa/v1` ou o nome de um serviço Docker. Para um servidor no próprio Mac com Docker Desktop, pode usar `http://host.docker.internal:8000/v1`. O Scribe acrescenta `/v1` se indicar apenas a origem. Quando indicar um caminho, o Scribe usa-o como base para `/models` e `/chat/completions`.
2. Clique em **Carregar modelos**. Escolha um modelo de tradução da lista. Para a revisão, mantenha **Usar o mesmo da tradução** ou escolha outro modelo da lista. Pode definir o raciocínio separadamente para cada fase.
3. Use **Testar ligação** para fazer um pedido sem documentos. Clique em **Guardar configuração** para aplicar as escolhas a todos os projetos. A aplicação volta a validar a lista ao guardar. Para mudar o endereço, introduza a chave do novo servidor.

O servidor configurado recebe o texto e o contexto das tarefas. Escolha um servidor de confiança e prefira HTTPS. Indique o endereço direto da API. O Scribe recusa redirecionamentos e não reutiliza a chave guardada ao mudar de servidor ou de caminho.

A escolha global já guardada é preservada. Os modelos de projetos, tarefas antigas e variáveis de ambiente deixam de participar na seleção. Nas instalações existentes, `OMLX_BASE_URL` e `OMLX_API_KEY` fornecem a ligação inicial até guardar as definições. Depois disso, a API e o worker leem a configuração da mesma base SQLite local. A chave fica nessa base e nunca é devolvida ao navegador. Proteja o volume e as cópias de segurança.

Cada fase usa a mesma ligação e modelo do primeiro ao último segmento. Tarefas em fila, retomadas e revisões automáticas leem a escolha global ao iniciar. Se o modelo desaparecer da lista ou se o servidor identificar outro modelo na resposta, a tarefa para. Confira as definições e use **Retomar tarefa** para continuar a partir do último segmento gravado.

### Entrada de um colaborador

1. Na instalação do **nox-auth**, acrescente o email Google da pessoa a `NOX_AUTH_ALLOWED_EMAILS` no `.env`, mantendo os emails existentes. Aplique a configuração recriando o serviço Auth com o volume de dados existente. Esta autorização é válida para a suite. [Configuração do NoX Login](https://github.com/mapherez/nox-auth#update-or-change-allowed-accounts)
2. No **nox-scribe**, abra **Colaboradores** na barra principal e adicione o email. Pode fazê-lo antes de criar projetos. Em **Gerir projetos**, escolha **Editor** ou **Leitor** para cada projeto. As atribuições existentes aparecem nesta lista após a atualização.
3. No ecrã de entrada, a pessoa pode escolher **Escolher outra conta Google**. Com uma sessão aberta, use **Definições → Sair** para regressar ao ecrã de entrada. **Último acesso ao Scribe** regista a abertura da aplicação com uma sessão autenticada a partir desta versão.

### Acesso exclusivo ao Scribe

A autorização atual do NoX Login abrange a suite. Para permitir que um proprietário convide alguém exclusivamente para o Scribe, seria preciso alterar o contrato entre os dois serviços.

| Componente                     | Alteração necessária                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Política e sessões do NoX Auth | Guardar concessões e revogações por aplicação e conta. Consultar a concessão do cliente que iniciou o login na callback Google, na reutilização da sessão e na revalidação das credenciais. A lista global continuaria a representar o acesso à suite. [Admissão durante o login](https://github.com/mapherez/nox-auth/blob/v0.0.1/internal/auth/server.go#L347) · [Persistência e admissão](https://github.com/mapherez/nox-auth/blob/v0.0.1/internal/auth/store.go#L201)                                                                                 |
| Credenciais e cliente Go       | Distinguir a admissão no Scribe do privilégio administrativo da suite. Hoje, a emissão de identidade atribui `nox_admin` e o cliente Go exige esse sinal tanto na entrada como na revalidação. Uma conta convidada precisa de uma credencial limitada ao cliente Scribe. [Emissão](https://github.com/mapherez/nox-auth/blob/v0.0.1/internal/auth/store.go#L404) · [Validação no cliente](https://github.com/mapherez/nox-auth/blob/v0.0.1/client/client.go#L154)                                                                                          |
| Comunicação do Scribe com Auth | Após autorização do proprietário, o servidor do Scribe teria de pedir a concessão ou revogação por uma operação privada limitada ao próprio cliente e confirmar o resultado na página **Colaboradores**. Uma falha entre os serviços precisaria de permitir nova tentativa. O endpoint de admissão documentado a partir do serviço Auth v0.0.2 apenas consulta o estado para credenciais independentes. [Contrato da integração](https://github.com/mapherez/nox-auth/blob/main/docs/integration.md#independent-application-credentials-account-admission) |

## Fluxo de trabalho

1. Crie um projeto e confirme o par linguístico, incluindo a variante de destino. Em **Definições** do projeto pode escolher o perfil, indicar público, tom, tratamento, ortografia e instruções ou manter o perfil geral.
2. Escolha **Traduzir um original** ou **Rever uma tradução existente**. Pode importar TXT, Markdown e DOCX. Na revisão externa, confira os pares. Pode trocar originais ou assinalar lacunas e guardar para continuar. O ficheiro de destino determina a ordem da exportação. Se as divisões não coincidirem, corrija os ficheiros e volte a importar.
3. **Só importar** abre o editor. Em **Trabalhar em**, selecione um capítulo, um intervalo ou o documento inteiro. **Traduzir e rever** preenche as lacunas e depois revê a tradução guardada, incluindo os segmentos editados. Preserva as aprovações. Se não houver lacunas, passa diretamente à revisão. Também pode iniciar o percurso na importação ou usar cada tarefa em separado.
4. Pode pedir uma pausa após os primeiros cinco segmentos elegíveis da primeira fase, se houver mais trabalho. Use **Continuar pelos restantes** para retomar. Se o texto mudar entretanto, confira a nova versão e volte a selecionar as lacunas quando indicado.
5. Cada proposta mostra o trecho, a alteração mínima, a explicação e os avisos que a mudança introduziria. Pode aplicar, editar ou rejeitar cada alteração. Justifique a rejeição de uma proposta grave ou crítica. Uma proposta desatualizada precisa de nova revisão. O editor distingue as versões revistas pela IA das aprovadas por uma pessoa. **Leitura corrida** apresenta a seleção em parágrafos. Passe o rato sobre o texto para identificar o segmento. Clique, toque ou use Tab e Enter para voltar ao editor nesse ponto. **Aprovar e avançar** confirma o texto junto ao botão. Com o cursor na tradução, use Ctrl+Enter ou Cmd+Enter para aprovar. A barra inferior permite saltar para um segmento pelo número.
6. Selecione uma passagem e use **Adicionar à memória** para escolher o par de excertos. **Guardar excerto** permite consulta manual. **Validar para reutilização** autoriza a sua utilização como exemplo pelo modelo. Só entram exemplos de coleções ativas associadas ao projeto e do par linguístico exato. Um termo obrigatório prevalece sobre exemplos em conflito. O proprietário também pode criar ou atualizar termos a partir da seleção e partilhar excertos com outras coleções.
7. **Ver avisos e divergências** funciona com o oMLX desligado. Confira números, sinais, unidades, códigos, variáveis e ligações. O glossário distingue termos preferidos, obrigatórios, proibidos e expressões a manter no original. Reveja os indícios de divergências de nomes, tratamento e passagens repetidas. Justifique as variações intencionais. A perda de variáveis exige correção.
8. Em **Exportar**, escolha **Exportar rascunho** ou **Exportar versão final**. Ambas exigem texto visível em todos os segmentos editáveis e estrutura válida. O rascunho recebe o sufixo `_rascunho`. A versão final requer aprovação humana atual e resolução dos impedimentos. A revisão pelo modelo é opcional. Se o documento mudar durante a preparação, confirme novamente a exportação. Cada novo ficheiro tem um resumo das verificações.

Para anular trabalho automático, use **Anular tradução ou revisão…** junto aos controlos da tarefa. Escolha a execução pela secção e data. Antes de confirmar, o editor mostra quantos segmentos vão ser repostos, quantos voltam a ficar por traduzir e quais têm alterações posteriores a preservar. Também pode repor os segmentos concluídos de uma tarefa interrompida. Para tarefas de versões anteriores, a disponibilidade depende do histórico guardado.

No telemóvel e no tablet, o botão **☰** abre a navegação pela esquerda. No desktop, a barra lateral está visível por defeito e pode ser recolhida. **Tradução**, **Revisão**, **Colaboradores** e **Definições** mantêm a mesma posição em todos os ecrãs. **Definições** reúne a sessão, o tamanho do texto e, para o proprietário, a ligação ao servidor do LLM e os modelos de tradução e revisão.

Durante uma tarefa, o editor mostra a secção, o segmento em curso e quantos segmentos ficaram concluídos. A estimativa de tempo restante usa a duração dos segmentos já processados e aparece a partir do segundo. Quando o oMLX transmite a tradução em streaming, o editor mostra um excerto provisório. Cada tradução ou proposta de revisão fica disponível para edição depois de o segmento terminar. Pode sair do editor e regressar à tarefa em curso.

Em **Definições**, o proprietário pode usar **Testar ligação**. A aplicação consulta a lista de modelos do servidor e envia um pedido sintético de geração. O diagnóstico distingue disponibilidade da API, ligação ao servidor, autenticação, presença do modelo e geração. A temperatura pedida é 0,2. A aplicação assinala os parâmetros cujo efeito o servidor não confirmou.

Em **Definições → Servidor do LLM**, escolha **Raciocínio na tradução** e **Raciocínio na revisão**. **Predefinição do modelo** usa a configuração do oMLX. **Ativado** e **Desativado** enviam `chat_template_kwargs.enable_thinking` em cada pedido de tradução ou revisão. O efeito depende do modelo e das opções fixadas no servidor. [Parâmetros do oMLX](https://github.com/jundot/omlx/blob/main/omlx/api/openai_models.py)

O tradutor recebe o texto a traduzir e, quando há espaço, até três passagens da mesma secção de cada lado. As traduções de referência de vizinhos exigem aprovação. O Scribe agrupa fragmentos contíguos separados pela formatação e verifica a correspondência da resposta antes de guardar. Os limites da seleção, as edições manuais e as aprovações são respeitados. Para refazer traduções antigas use **Voltar a traduzir rascunhos**.

Nas novas importações TXT e Markdown, o Scribe junta linhas que parecem continuar a mesma frase. Na exportação repõe essas quebras junto à palavra mais próxima da posição proporcional, quando há espaços suficientes. Confira os textos em que a posição das quebras é importante, como poesia. Em Markdown, listas, cercas de código, código em linha, ligações e tabelas simples são tratados por fragmentos. Confirme construções aninhadas ou invulgares. O importador DOCX separa zonas editáveis do corpo e de tabelas em torno de hiperligações, campos e referências. Os elementos protegidos ficam no ficheiro. Verifique a ênfase e os estilos complexos após editar. A conversão entre formatos pode perder estrutura e formatação. Comentários e propriedades podem continuar presentes no DOCX. PDF e EPUB ficam fora desta versão.

**Atualização local.** Faça primeiro a cópia consistente descrita abaixo. Atualize API e worker em conjunto. O arranque do serviço de configuração ou da API migra a base SQLite. O worker verifica a versão antes de aceitar tarefas. O esquema 2 mantém as memórias antigas para consulta até validação explícita. Os termos antigos com um único par possível recebem esse par. Confira termos sem par em glossários partilhados antes de os utilizar. As propostas antigas mantêm-se acessíveis. As línguas ficam associadas ao documento. Confirme as línguas dos documentos antigos quando o histórico for insuficiente ou contraditório. Para mudar o par de um projeto com documentos, crie outro projeto nas definições. Os ficheiros exportados antes da migração continuam acessíveis sem um resumo retroativo. Para regressar à versão anterior use a cópia num volume separado.

**Eliminar e restaurar.** A ação **Eliminar** move o item para o **Lixo**, acessível na navegação principal. Antes de eliminar um projeto, o Scribe mostra os documentos e ficheiros abrangidos e identifica os recursos partilhados que continuam disponíveis. No Lixo, **Restaurar** devolve o item ao local de origem. **Eliminar definitivamente** remove os registos e ficheiros da aplicação. **Apagar tudo** pede confirmação e abrange todos os itens do Lixo a que tem acesso, mesmo os ocultos pela pesquisa.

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
