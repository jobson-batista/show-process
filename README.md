# ShowProcess

Extensão para Google Chrome (Manifest V3) que mostra o número CNJ dos processos listados nas páginas de pessoa física ou jurídica do JusBrasil, por exemplo:
`https://www.jusbrasil.com.br/nome/<nome>/cnpj-<id>`.

O número real vem do campo `lawsuitId` das respostas GraphQL (`polaris-processos/graphql/apollo-batch`) e dos dados embutidos no HTML (Next.js). O trecho de 20 dígitos é convertido para o padrão CNJ:

```
a9f8585c-automatic:0-15716817420238260090-lawsuit  →  1571681-74.2023.8.26.0090
```

## Estrutura

```
showprocess/
├── manifest.json     # Manifest V3: content script em world MAIN, document_start
├── showprocess.js    # interceptação de fetch/XHR, varredura de <script> e painel
├── icons/            # ícone da extensão: olho do Lucide (licença ISC) sobre o azul do painel
│   ├── icon.svg      # original editável
│   └── icon16/32/48/128.png
└── README.md
```

Sem permissões extras, popup ou service worker. A extensão só roda em `https://www.jusbrasil.com.br/*`.

## Instalação no Chrome

1. Abra `chrome://extensions` na barra de endereço.
2. Ative o **Modo do desenvolvedor** (chave no canto superior direito).
3. Clique em **Carregar sem compactação**.
4. Selecione a pasta `showprocess` (a que contém o `manifest.json`).
5. A extensão **ShowProcess** aparece na lista. Confira se ela está ativada.
6. Abra (ou recarregue com F5) uma página de pessoa ou empresa no JusBrasil.
7. O painel azul **ShowProcess** aparece no canto inferior direito, com o contador de processos.
8. Role a página ou clique em "carregar mais": os processos novos entram na lista sozinhos.

## Como usar o painel

- **Copiar** (em cada linha): copia aquele número CNJ.
- **Copiar todos**: copia todos os números, um por linha.
- **Baixar CSV**: salva `showprocess-AAAA-MM-DD.csv` (UTF-8 com BOM, separador `;`), com as colunas `numero_cnj; numero_20_digitos; tribunal; titulo; url; lawsuitId`. Abre direto no Excel.
- **Reescanear**: lê de novo os dados embutidos na página.
- Use o botão de seta no cabeçalho azul (ou Tab + Enter) para minimizar ou expandir o painel.

## Depois de mudar o código

1. Em `chrome://extensions`, clique em **↻** (recarregar) no cartão da ShowProcess.
2. Recarregue a página do JusBrasil (F5). Abas que já estavam abertas continuam com a versão antiga até serem recarregadas.

## Solução de problemas

| Problema | O que fazer |
|---|---|
| O painel não aparece | Confira se a extensão está ativada e se o endereço começa com `https://www.jusbrasil.com.br/`. Recarregue a página com F5. Em `chrome://extensions`, veja se aparece o botão **Erros** no cartão da extensão. |
| "Erro ao carregar manifest" | Você selecionou a pasta errada. Escolha a pasta onde está o `manifest.json`, e não uma pasta acima dela. Use o Chrome 111 ou mais novo (é preciso para `world: "MAIN"`). |
| A lista está vazia | Role até a lista de processos ou clique em "carregar mais" para o site buscar os dados. Depois clique em **Reescanear**. Se continuar vazia, a página pode não ter processos ou o JusBrasil pode ter mudado o formato. |
| Aparece só o número, sem título ou link | O processo foi encontrado no texto bruto, sem os dados completos. Ao rolar a página, a resposta GraphQL costuma completar o título, o tribunal e o link. |
| "Copiar" não funciona | Clique dentro da página antes, para ela ficar em foco. A extensão tenta `navigator.clipboard` e, se ele falhar, usa `execCommand('copy')`. |
| Depurar pelo console | Abra o DevTools (F12) → Console e digite `__showprocess.processos` para ver o que foi capturado. |

A interceptação fica toda dentro de `try/catch` e só lê uma cópia das respostas (`resp.clone()`), então o site funciona normalmente mesmo se algo falhar na extensão.
