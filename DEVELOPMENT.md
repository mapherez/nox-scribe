# Desenvolvimento, CI e release

O contrato é o mesmo em todos os projetos: commit/push de código → CI completo → pedido explícito de release → reutilização da aprovação → build/empacotamento/publicação.

## Uso

```sh
npm run hooks:install
# Editar, fazer commit e push do código na branch main.
# Aguardar o CI de origem, ou deixar a release aguardar pela sua conclusão.
npm run release
# Ou indicar a versão diretamente:
npm run release -- X.Y.Z
```

O script de release exige uma árvore limpa. Prepara apenas os campos de versão permitidos; alterações de código ou de dependências externas obrigam a novo CI. O pedido de release não volta a executar os testes de origem. Se a aprovação estiver pendente, o publisher aguarda; se falhar ou não existir, para antes de construir/publicar. Para recuperar, corrige ou repete o CI do commit de origem e volta a executar o workflow de release que falhou.

A aprovação pertence ao commit de origem exato; não basta existir outro CI verde no repositório.

## Hooks e verificações locais

Os hooks ficam ativos com `npm run hooks:install` e são reinstalados no prepare npm. Os frontends com instalação separada também fazem a instalação quando os scripts da raiz estão presentes. Os builds de distribuição sem esses scripts saltam esta configuração.

- Antes do commit, o hook formata os ficheiros preparados com Vite+, gofmt e Ruff e atualiza o stage.
- Antes do push: `npm run prepush`, com as verificações próprias da stack. Um push composto apenas pelo pedido de release é reconhecido e deixa a aprovação para o GitHub, sem repetir os checks locais.
- `npm run check`: `npm run check --prefix web && test -z "$(gofmt -l cmd internal)"`.
- `NOX_SKIP_HOOKS=1` permite desativar os hooks num processo local; a aprovação obrigatória no GitHub continua ativa.

## CI e distribuição

[CI](.github/workflows/ci.yml) · [Release](.github/workflows/release.yml)

Mantém o fluxo original: commit só de versão, tag anotada, aprovação do commit anterior, imagem multi-arquitetura e GitHub Release.

Os builds de publicação continuam necessários para incorporar a nova versão, plataformas e assinatura. Smoke checks do artefacto final não equivalem a repetir a suite de testes de origem.

## Vite+ e formatação

O Vite+ formata a interface e verifica lint e tipos. Go e Python usam os seus próprios executores de testes.

- Formatar: `npm run format --prefix web`.
- Verificar formato/lint/tipos JS/TS: `npm run check:code --prefix web`.
- O hook formata o stage com Vite+ e as ferramentas nativas, incluindo CSS/SCSS e Go; push e CI verificam a mesma configuração.
- Oxfmt usa espaços, LF e `insertFinalNewline: true`. Ficheiros gerados, dependências e outputs ficam excluídos.
- A configuração VS Code na pasta `web` recomenda o Vite Plus Extension Pack e ativa formatação ao guardar. Instalar a extensão recomendada permite usar essa integração; os hooks funcionam pela CLI.

Os checks bloqueiam erros, avisos de lint na interface e problemas de formatação. [Vite+](https://viteplus.dev/guide/) · [Hooks](https://viteplus.dev/guide/commit-hooks)

## Automatic formatting

`npm run format` formats all tracked source and text files. `npm run format:check`
checks the same files with the same configuration, without changing them.
The pre-commit hook formats staged contents and updates the index automatically,
including native languages. Unstaged edits stay unstaged; overlapping edits cause
an explicit error before any file or index change. Push reads the committed blobs (uncommitted fixes cannot mask an invalid commit).
Source CI verifies the same formatting; the push hook never rewrites an existing commit.

Vite+ formats JS/TS, JSX/TSX, CSS/SCSS/Less, HTML, JSON, YAML, TOML, Markdown and
Svelte where used. Go uses gofmt and go mod edit -fmt, Rust uses rustfmt, Python uses pinned Ruff via
uv, Prisma uses its CLI, and complementary formatters cover shell/Dockerfile,
PowerShell, SQL, XML/SVG and nginx configuration. Other UTF-8 text receives LF,
trailing-space cleanup and a final newline (Makefile tabs are preserved).
Install Node dependencies before committing, plus Go/Rust/uv for the native
languages present in the repository. Missing formatters fail with an error.

Binary assets, vendored code, licenses, machine-generated lockfiles and historical
SQL migrations are preserved. The exact immutable migration list is documented
in `format-policy.json` next to the formatter; new migration files are formatted.
Generated source must be formatted by its generator. Formatting options are shared
between Vite+ and the hooks through `format-options.json`. For standalone frontend
builds this JSON lives inside frontend/web and format-policy.json selects its path.

## Regressões de tradução e entrega

Execute a partir da raiz com dados sintéticos. Os testes Go exercitam a migração de uma base anterior, a recuperação de tarefas, a anulação e o percurso API → SQLite → Python `--once` → descarga. O simulador de inferência usa apenas a máquina local. A bateria Python lê as duas amostras de `Docs/amostras`. O contrato de expressões em `internal/app/quality.json` é incorporado no binário Go e copiado para junto do worker na imagem.

```sh
go test -count=1 ./cmd/... ./internal/...
PYTHONPATH=worker python3 -B -m unittest discover -s worker -p 'test_*.py'
python3 -B worker/benchmark.py
SCRIBE_BENCH=1 go test -count=1 -v -run TestDocumentReadCost ./internal/app
```

O primeiro ensaio de desempenho mede a mediana de três traduções simuladas por tamanho e o volume acumulado de JSON da lista de blocos. O segundo mede 31 listagens e verifica a resposta HTTP 304. A listagem consulta `document_counts`. Uma alteração de blocos invalida esses contadores. O worker guarda os novos totais na transação do segmento. Na ausência de totais, SQLite faz a contagem uma vez e a API guarda o resultado apenas se a revisão ainda coincidir. O worker reutiliza os blocos em memória enquanto a revisão coincidir e volta a conferi-la dentro da transação. A gravação ainda serializa a lista completa por segmento, com custo acumulado quadrático.

A versão do esquema é guardada em `PRAGMA user_version`. Altere a migração Go, a verificação no worker e a base sintética Python em conjunto. Para experimentar recuperação use uma cópia sintética num diretório temporário. Nunca aponte os testes para a instalação em utilização.

### Revisão, memória e fila no esquema 2

- `worker/prompt_context.py` prepara referências por secção e tabela. Limita exemplos e contexto com um orçamento aproximado em bytes. Os limites reais dependem do modelo. O segmento atual é preservado. Uma divisão sem alinhamento seguro requer intervenção.
- `worker/review_contract.py` valida as respostas `no_issues`, `needs_context` e `issues`. A API decide ocorrências por `issue_id` e `base_version`. As propostas antigas de segmento completo continuam legíveis. O histórico de efeitos por tarefa permite anulações seletivas.
- `worker/omlx.py` trata pedidos ao servidor do LLM, respostas completas e incrementais e a repetição sem `response_format` se a opção for recusada. Os diagnósticos registam a versão das instruções, o modelo pedido, a temperatura, a opção Thinking, uma impressão digital dos recursos do último segmento e a classe de erro quando disponível. As opções de retoma e os documentos são privados. Evite incluí-los em registos de diagnóstico.
- `worker/pipeline.py` termina a tradução e cria a revisão na mesma transação. O índice único sobre `parent_job` impede uma segunda revisão automática. `job_results` distingue o cursor técnico da gravação efetiva. Uma tarefa em pausa só prossegue por ação explícita. Mantenha um único worker.
- `TestLighthouseRoundTrip` usa um servidor de teste na interface local. Exercita as 16 traduções, a revisão independente, as decisões, a aprovação humana, a exportação final e a reimportação. O ensaio externo em Python verifica também as regras com o modelo desligado. Nenhum destes testes mede qualidade linguística real.

Para atualizar, siga **Dados e operação** no README. Depois da cópia com os dois serviços parados, arranque a mesma versão da API e do worker. Verifique a abertura de um documento e a descarga de uma exportação antiga. Para regressar à versão anterior use a cópia pré-migração num volume diferente. `TestUpgradeAndRestore` e `TestUpgradeVersionOneResources` exercitam interrupção, restauro e migração de bases sintéticas. O teste de imagem pode criar a base numa pasta temporária sem rede nem volumes montados. A API efetua a migração antes de exigir a configuração de autenticação. Confirme o esquema, insira uma tarefa de importação sintética e execute `python /srv/nox-scribe/scribe_worker.py --once` nesse mesmo diretório de dados.
