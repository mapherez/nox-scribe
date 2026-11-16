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

O nox-scribe **não** recebe as credenciais Google. Para permitir uma nova conta, adicione o email a `NOX_AUTH_ALLOWED_EMAILS` no `.env` do nox-auth e recrie esse serviço. Depois, o proprietário atribui à conta um projeto e o papel de editor ou leitor no nox-scribe. A página de projetos só gere estas permissões locais.

## Fluxo de trabalho

1. Crie um projeto com línguas explícitas e um perfil de tom, público e domínio. Pode associar glossários e coleções de memória reutilizáveis.
2. Importe um original para **Tradução** ou um par original/tradução para **Revisão**. Formatos: TXT, Markdown e DOCX. Em revisão, ambos os ficheiros devem ter a mesma divisão de parágrafos e tabelas.
3. Inicie a tarefa. A fila processa um trabalho de inferência de cada vez e mostra progresso por segmento. Pode fechar a página e voltar depois.
4. Edite e aprove segmentos. Sugestões de revisão podem ser aceites ou rejeitadas. Avisos de integridade podem ser dispensados com justificação. Traduções aprovadas entram na memória do projeto; o proprietário pode promovê-las a uma coleção reutilizável.
5. Crie uma exportação TXT, Markdown ou DOCX e descarregue a versão guardada.

Os ficheiros DOCX incluem texto do corpo e de tabelas e mantêm estilos de parágrafo e negrito/itálico simples. Se houver texto em cabeçalhos, rodapés, notas, caixas, hiperligações ou outros elementos não suportados, a importação mostra o que não será processado e pede uma decisão. Em Markdown, blocos de código cercados por ``` são protegidos; confirme a sintaxe de elementos Markdown mais complexos antes de entregar. PDF e EPUB ficam fora desta versão.

## Dados e operação

- O volume `nox-scribe-data` contém a base de dados SQLite, originais e exportações. Preserve-o nas atualizações; não use `docker compose down -v`.
- Para uma cópia consistente, pare `api` e `worker`, copie o volume e volte a iniciar os serviços. Exemplo: `docker compose stop api worker`, seguido de `docker run --rm -v nox-scribe-data:/data:ro -v "$PWD":/backup busybox tar -czf /backup/nox-scribe-backup.tgz -C /data .`, e `docker compose up -d`.
- Para repor, pare `api` e `worker`, crie um volume novo com `docker volume create nox-scribe-restored` e extraia a cópia: `docker run --rm -v nox-scribe-restored:/data -v "$PWD":/backup busybox tar -xzf /backup/nox-scribe-backup.tgz -C /data`. Aponte `NOX_SCRIBE_DATA_VOLUME_NAME` para esse volume antes de reiniciar. Mantenha o volume anterior até confirmar o restauro e guarde a cópia em privado: contém sessões e documentos.
- O nox-auth controla sessões e acesso à suite. Se estiver indisponível depois do prazo de revalidação, a API recusa pedidos protegidos até recuperar. A inferência nunca muda para um fornecedor cloud.

## Desenvolvimento e verificações

```sh
GOCACHE=/private/tmp/nox-scribe-go-cache go test ./...
PYTHONPATH=worker python3 -m unittest discover -s worker -p 'test_*.py'
cd web && npm ci && npm run build
```

`docker compose config --quiet` valida a configuração do Compose. Para validar o sistema completo, use um nox-auth e um oMLX ativos: entre com uma conta permitida, crie um projeto, importe uma amostra curta, traduza, reveja uma tradução externa e exporte. Teste também uma conta recusada e um colaborador com acesso apenas de leitura.

## Atribuição

Este projeto usa o cliente Go de [nox-auth](https://github.com/mapherez/nox-auth), por mapherez, distribuído sob [CC BY-NC-SA 4.0](https://github.com/mapherez/nox-auth/blob/main/LICENSE). O nox-auth é um serviço separado e não está incluído na imagem do nox-scribe.
