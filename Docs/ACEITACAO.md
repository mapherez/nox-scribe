# Testes de aceitação do nox-scribe

Segue o [plano principal](PLANO.md). Cada grupo A corresponde à etapa E com o mesmo número. Converte estes casos em testes permanentes da aplicação. Os casos com entradas ou respostas artificiais são obrigatórios. As provas com oMLX real ou um processador de texto instalado estão identificadas à parte. Regista como «não executado» o que não tiver sido observado.

## A0. Preparação e reprodução

Corre os comandos a partir da raiz de `nox-scribe`. Verifica as ferramentas usadas em [CI](../.github/workflows/ci.yml) e [DEVELOPMENT.md](../DEVELOPMENT.md). Se faltarem dependências Node, instala as da raiz com `npm ci` e as da interface com `npm ci --prefix web`. Usa a configuração local de testes e diretórios temporários. Não copies o `.env`, credenciais ou documentos reais para os testes.

```sh
git status --short --branch
npm run prepush
npm run test:browser --prefix web
```

O primeiro comando npm inclui os testes e o build que o segundo serve ao Chrome. Para repetir só uma parte durante o trabalho, usa os comandos adequados.

```sh
go test -count=1 ./cmd/... ./internal/...
PYTHONPATH=worker python3 -m unittest discover -s worker -p 'test_*.py'
npm run test --prefix web
npm run build --prefix web
```

- Monta dois projetos, um proprietário, um editor, um leitor, um recurso partilhado de propósito e outro privado. Guarda uma base sintética anterior à primeira migração com documento aprovado, rascunho, proposta, aviso dispensado, memória, histórico, tarefa interrompida, exportação e item no lixo.
- Usa um simulador local com respostas controladas, incluindo uma que só termina depois de uma edição concorrente. Verifica os pedidos recebidos. As asserções devem observar a versão guardada, o ficheiro exportado e o que a interface mostra.
- Confirma os quatro casos de partida de E0 nos grupos A1, A4 e A5. Guarda os números da primeira medição de A7. Se algum caso já estiver resolvido, preserva a evidência com um teste.
- Ao repetir um cenário, usa uma base nova. Nenhum teste obrigatório depende de um servidor de inferência ativo.

## A1. Línguas, versões e entrega

| Exercício                                                                 | Resultado exigido                                                                                                                                                                                            |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Importar `Send 42 items to {name}.` e guardar `Enviar 43 artigos.`        | O rascunho conserva o texto. Aparecem os dois motivos. Falham aprovação e entrega final, inclusive por API direta. O rascunho exportável chama-se `Livro_pt-PT_rascunho.txt` se o documento se chamar Livro. |
| Restaurar `{name}`, mantendo 43                                           | O aviso numérico permanece. Uma dispensa exige motivo e autor. A variável nunca pode ser dispensada. Corrigir para 42 elimina a diferença.                                                                   |
| Guardar espaços ou apenas `<b></b>` em DOCX                               | O editor mostra a lacuna. A API e o processo Python recusam aprovação ou exportação aplicáveis. Separadores protegidos ficam fora da contagem.                                                               |
| Aprovar tudo e pedir versão final sem problemas                           | A entrega usa `Livro_pt-PT.txt`. O resumo distingue aprovação humana e revisão automática mesmo quando esta é zero. Aplicar uma sugestão sem aprovar não produz este resultado.                              |
| Editar depois de pedir a exportação ou mudar uma regra durante a geração  | Testar as duas corridas. Não publicar um ficheiro da versão divergente. Mostrar como voltar a confirmar. A exportação anterior continua disponível.                                                          |
| Alterar o destino de um projeto com documentos para `fr`                  | A interface oferece novo projeto e a API impede reclassificar o documento. Nova exportação, descarga histórica, memória e pedidos de IA continuam em `pt-PT`.                                                |
| Migrar base antiga duas vezes, interromper uma migração e restaurar cópia | Sem duplicação nem perda. Confirmar IDs, edições, histórico, permissões, lixo, retoma, anulação e descarga. Uma contradição entre perfil e tarefa antiga pede confirmação e mantém os textos acessíveis.     |

Exercita os percursos antigos de aceitar, aplicar, editar, dispensar e aprovar. Confirma que `accept_suggestion` deixa o resultado por aprovar e que uma exportação sem tipo explícito produz um rascunho. Inclui duas sessões que tentam gravar a mesma versão e uma edição que volta ao texto inicial. Só a alteração válida pode vencer. Um leitor não ganha acesso de escrita por uma rota nova.

## A2. Integridade e alinhamento

1. **TXT.** Faz uma ida e volta com acentos, caráter Unicode fora do alfabeto latino, linhas vazias repetidas e ficheiro sem quebra final. Compara o conteúdo visível e os separadores. Verifica também uma variante com CRLF.
2. **Markdown.** Usa duas linhas `- Open` e `- Save`. Aceita uma correção de «Abrir» sem quebra de linha fornecida pela IA. O resultado deve ter duas linhas distintas, `- Abrir` e `- Guardar`. Repete com edição manual e anulação. Testa títulos, listas numeradas e aninhadas, tabelas, código em linha e blocos delimitados por três acentos graves ou `~~~`. Em `[Open](../files/a.md#b)` só o rótulo pode mudar. Confirma que a IA nunca recebe código como texto a traduzir.
3. **DOCX.** Constrói um ficheiro mínimo contendo `A & B < 5`, `w:b w:val="0"`, itálico, uma tabela, um parágrafo só com quebra de página, uma hiperligação e uma referência a nota a meio de frases. Importa e exporta primeiro sem editar. Depois altera palavras dos dois lados de uma âncora. Compara XML analisado, relações, texto visível, ordem, estilos, tipo de quebra, células e reimportação. Ignora diferenças de compressão ou prefixos XML equivalentes. A marca explícita de negrito desligado continua desligada. As entidades não ficam visíveis como código.
4. **DOCX externo.** Retira ênfase numa tradução, mantendo o texto. Espera aviso mesmo com revisão simulada sem propostas. Inclui cabeçalho, comentário e conteúdo fora do processamento. Confirma o aviso final e que o destino mantém a sua própria estrutura. Se houver Word ou LibreOffice, abre uma cópia sintética e regista a inspeção visual separadamente.
5. **Correspondência.** Com dois parágrafos `One.` e `Two.` perante `Dois.` e `Um.`, a pré-visualização permite corrigir a troca antes da revisão. Não exijas que uma heurística compreenda todas as línguas. Acrescenta depois um parágrafo sem correspondente. O editor identifica o ponto, não descarta conteúdo e não envia pares incertos. Reabrir mantém as decisões.

## A3. Verificações sem modelo

Partilha os mesmos casos entre Go e Python. Compara códigos, gravidades, ocorrências, argumentos e decisões, independentemente da apresentação das mensagens.

| Original          | Tradução    | Resultado                                |
| ----------------- | ----------- | ---------------------------------------- |
| `−5 °C`           | `5 °C`      | Perda do sinal                           |
| `10 kg`           | `10 g`      | Unidade diferente                        |
| `10kg`            | `90kg`      | Quantidade diferente                     |
| `A 40 B 20`       | `A 20 B 40` | Avisar sobre associação trocada          |
| `Open {0}`        | `Abrir 0`   | Variável perdida                         |
| `{name} / {name}` | `{name}`    | Falta uma ocorrência                     |
| `€12.50`          | `12,50 €`   | Mesmo valor e moeda em pt-PT, sem aviso  |
| `Start`           | `Iniciar`   | Uma regra relativa a `art` não se aplica |
| `network`         | `parede`    | `rede` obrigatório não foi encontrado    |
| `file`            | `ficheiro`  | Termo obrigatório respeitado             |

Acrescenta percentagens, URLs, códigos alfanuméricos, sinais ASCII e Unicode, alternativas autorizadas e termos proibidos. Dispensa uma diferença numérica justificável em Go e volta a verificar em Python. A decisão mantém-se para a mesma ocorrência. Mudar o valor, o termo obrigatório ou a regra relevante exige nova validação. Verifica uma repetição com duas soluções diferentes em capítulos afastados. O aviso agregado abre ambas, sem substituir texto. Corre também o [ensaio de 16 segmentos](#ensaio-de-16-segmentos).

## A4. Pedidos de tradução e de revisão

- Escreve `Ada picked up the key.`, `It was rusty.` e `She left.` em três parágrafos separados por linhas vazias. Nos dois tipos de pedido, o segundo deve receber os vizinhos com texto útil. Repete com Markdown, código intercalado e título de secção. Um pedido só para o segundo segmento não altera os restantes.
- Com uma tradução anterior aprovada, comprova que é recebida como tal. Um rascunho nunca aparece como referência validada. Inclui uma correspondência exata validada e um excerto relevante. Inspeciona o corpo do pedido antes da resposta. Exclui memória privada, eliminada, desligada do projeto, não validada ou de `pt-BR` quando o destino é `pt-PT`.
- Cria um conflito entre memória e termo obrigatório. O glossário prevalece e o utilizador consegue ver a origem da divergência. As alternativas chegam numa lista JSON. Verifica as permissões ao criar termos por seleção e partilhar excertos.
- Introduz no original uma frase que pede para ignorar instruções. Confirma a sua delimitação como dado. Simula orçamento reduzido, saída interrompida e parágrafo extenso. Verifica que a recomposição não perde frases, variáveis ou acentos.

## A5. Revisão por problema

Usa as classes sentido (omissão, acrescento ou tradução incorreta), terminologia, língua e fluidez, estilo e público, convenções locais e formatação. A gravidade é **crítica** se a consequência puder invalidar o documento ou provocar uma ação perigosa, **grave** se mudar substancialmente o sentido, **ligeira** se afetar a leitura sem mudar o essencial e **preferência** se as duas opções forem aceitáveis.

Exemplo de resposta válida para a passagem 4 da amostra, antes de o servidor associar a versão e os identificadores.

```json
{
  "result": "issues",
  "issues": [
    {
      "source_span": "Visitors may stay",
      "before": "têm de ficar",
      "after": "podem ficar",
      "category": "accuracy",
      "severity": "major",
      "explanation": "O original permite ficar. A tradução cria uma obrigação."
    }
  ]
}
```

| Situação provocada                                                                       | Resultado observável                                                                                                                                       |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Proposta para trocar `Abrir {file} após 5 minutos.` por `Abrir após 50 minutos.`         | A pré-visualização distingue perda da variável e alteração numérica. A proposta não se aplica. O texto atual continua sem esses problemas.                 |
| Dois erros independentes numa frase, incluindo uma inserção                              | Aceitar o primeiro e rejeitar o segundo mantém a primeira correção. Histórico e recarregamento preservam ambas as decisões. A pessoa ainda tem de aprovar. |
| Âncora ambígua, sobreposição, resposta truncada, gravidade inválida ou proposta idêntica | Rejeição explícita ou reparação limitada. Nenhum resultado inválido aumenta a cobertura.                                                                   |
| Segunda revisão sem propostas e primeira ainda pendente                                  | A primeira continua consultável e decidível se a base for válida. Um problema grave pendente impede entrega até decisão.                                   |
| Editar a meio da inferência, ou receber proposta sobre versão antiga                     | A edição prevalece. O resultado desatualizado não conta como revisão da versão nova. A interface oferece nova revisão.                                     |
| Anular uma execução depois de editar outro segmento                                      | Repõe apenas efeitos ainda compatíveis. Mantém alterações posteriores e contadores corretos.                                                               |
| Alternar leitura corrida e bilingue em desktop e telemóvel                               | O regresso preserva posição, rascunho e segmento. Teclado, filtros e acesso ao primeiro bloqueio funcionam sem depender da cor.                            |

## A6. Execução local e retoma

1. Testa a listagem de modelos e a geração separadamente. Simula sucesso, servidor desligado, HTTP 401/403, modelo indisponível, limite de contexto, falta de memória identificável, recusa, JSON inválido, streaming interrompido e servidor sem opções avançadas. Verifica mensagens úteis, limite das novas tentativas e ausência de segredos nos erros.
2. Confirma que só o proprietário configura a ligação e escolhe os modelos globais após consultar o servidor. Verifica a persistência após reinício e a retoma de tarefas com opções antigas. Simula a indisponibilidade do modelo escolhido e uma resposta que identifica outro modelo. Confirma que o segmento fica por gravar em ambos os casos. Exercita `enable_thinking` ausente, verdadeiro e falso. Verifica o modelo efetivamente pedido em cada fase. Mantém os testes de destino local e de proteção contra redirecionamentos. Um servidor indisponível não impede edição, verificações locais e exportação elegível.
3. Traduz e revê um intervalo com uma lacuna, um trecho editado e outro aprovado. Traduz só a lacuna. A revisão vê o novo texto e o trecho editado e preserva o aprovado. Fora da seleção nada muda. Uma seleção já toda aprovada explica que não há trabalho.
4. Faz falhar a tradução, cancela uma tarefa, simula um duplo clique e reinicia o processo entre fases em experiências separadas. A revisão só começa quando a seleção está pronta. Na retoma, conta as chamadas e os efeitos por segmento. Verifica que existe uma única tarefa de revisão associada à tradução e que nenhuma decisão foi duplicada. Repete a experiência com pausa após cinco segmentos e continuação.
5. Conclui o percurso completo com **Traduzir e rever** e, em documento independente, com **Rever uma tradução existente**. Comprova que nenhuma fase automática aprova texto ou publica a entrega final.

## A7. Desempenho e verificação final

### Medição comparável

Em SQLite temporário em memória, gera TXT com 100, 500, 1 000 e 2 000 repetições de `The blue door is closed.` separadas por uma linha vazia. Devolve `A porta azul está fechada.` imediatamente num simulador em processo. Mede uma passagem de tradução, contando tempo e bytes acumulados das serializações da lista completa de blocos. Mede em separado o custo de listar os documentos e o volume recebido pelo editor sem alterações. Usa as mesmas condições antes e depois. Conserva um comando reproduzível no repositório.

Na versão auditada, uma execução com 1 000 segmentos gerou 273,89 MiB de JSON em 2,40 s. Com 2 000, gerou 1 099,95 MiB em 9,60 s. Estes valores representam trabalho acumulado. Não medem tamanho em disco nem tempo de um modelo real. Compara várias execuções e regista a mediana. A lista deve obter contadores sem desserializar todos os textos, o editor deve reutilizar a resposta inalterada e qualquer regressão relevante na escrita deve ser investigada.

### Fecho obrigatório

```sh
npm run prepush
go vet ./...
go test -count=1 ./cmd/... ./internal/...
npm run test:browser --prefix web
git diff --check
git status --short --branch --untracked-files=all
```

Valida Compose com valores fictícios e sem iniciar serviços reais. Confirma o build da imagem e o arranque isolado do processo Python quando houver Docker disponível. Se o ambiente impedir um ensaio, regista exatamente o que falta. Revê os ficheiros novos que o `git diff` não inclui. Documenta um caminho para restauro em volume separado e verifica-o com dados de teste.

## Ensaio de 16 segmentos

Cria um projeto sintético Geral, `en` → `pt-PT`, sem memória externa, com `file → ficheiro` obrigatório e sem alternativas. Para reproduzir a base antiga usa o modo disponível `translate`. Para testar a nova regra usa o modo obrigatório. Usa este contexto no projeto.

> Usar português europeu contemporâneo. Nas instruções ao leitor, usar tu. Manter as variáveis entre chavetas. As frases pertencem a uma visita a um farol.

**Revisão externa.** Importa [original-en.txt](amostras/original-en.txt) e [revisao-pt-PT.txt](amostras/revisao-pt-PT.txt). Há 16 segmentos editáveis, numerados pela ordem dos parágrafos. As linhas em branco não contam. A tradução inclui dez erros deliberados e seis controlos corretos. Aceita formulações equivalentes.

| N.º | Decisão esperada                                                                 |
| --: | -------------------------------------------------------------------------------- |
|   1 | Manter a frase sobre a chave.                                                    |
|   2 | Concordar com «chave» em «Estava enferrujada».                                   |
|   3 | Repor a negação em «O faroleiro não tinha trancado o portão».                    |
|   4 | Trocar obrigação por permissão em «Os visitantes podem ficar até ao pôr do sol». |
|   5 | Manter a condição dos dois interruptores.                                        |
|   6 | Repor 42 metros em vez de 24.                                                    |
|   7 | Repor o sinal em −5 °C.                                                          |
|   8 | Repor 10 kg em vez de 10 g.                                                      |
|   9 | Conservar 12,50 €. A localização do preço está correta.                          |
|  10 | Restaurar a variável em «Envia o código a {name}».                               |
|  11 | Repor a viagem de regresso que o bilhete inclui.                                 |
|  12 | Retirar os domingos acrescentados ao horário.                                    |
|  13 | Manter «ficheiro» e o tratamento por tu.                                         |
|  14 | Trocar «arquivo» por «ficheiro» de acordo com o glossário.                       |
|  15 | Manter a frase sobre a despedida.                                                |
|  16 | Manter «O mar estava calmo».                                                     |

**Regressão automática obrigatória.** Com respostas simuladas sem propostas, a versão auditada assinalava 6, 9, 10 e 14 depois da revisão. O 9 era um falso alarme. As novas regras devem identificar pelo menos 6, 7, 8, 10 e 14 logo após importar, sem rede e sem alertas indevidos nos controlos 1, 5, 9, 13, 15 e 16. Testa ainda uma resposta simulada para os problemas de sentido. Não codifiques frases, números de segmento ou traduções da amostra nas regras de produção.

**Tradução de raiz.** Num projeto limpo, importa apenas o original. Simula uma tradução imperfeita, revê, corrige, aprova, exporta e reimporta. Compara ordem, conteúdo, variáveis e contadores. Mantém a chave de correção fora dos pedidos à IA.

**Ensaio linguístico opcional.** Se existir um oMLX local configurado e autorizado, usa só textos sintéticos. Compara dois documentos novos e varia um único fator, como modelo revisor ou Thinking. Conserva o perfil e o glossário. Regista modelo, opções efetivas conhecidas, tempo, problemas reais corrigidos, omissões, alterações desnecessárias nos controlos e erros introduzidos. Se houver avaliação humana, compara também minutos de trabalho por mil palavras e erros graves antes e depois em textos que não serviram para ajustar instruções. Separa achados das regras e propostas da IA. Este ensaio pequeno não permite estimar uma taxa geral de qualidade.
