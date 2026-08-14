# Distribuidora do Batata — Sistema de Gestão Comercial

Painel comercial completo para distribuidora de bebidas, com PDV, estoque, clientes, financeiro, entregas, promoções e relatórios. Todos os dados são armazenados em banco **SQLite**.

## Como rodar

1. Instale o [Python 3.11+](https://www.python.org/downloads/) (marcar "Add to PATH").
2. Duplo clique em **`iniciar.bat`** — ele abre o navegador em `http://localhost:8000`.
3. Ou rode manualmente: `python server.py` e abra `http://localhost:8000`.

> Requer conexão com a internet na primeira carga (Tailwind, Font Awesome e Plotly vêm de CDN).

## Usuários padrão

| Usuário     | Senha      | Perfil       | Acesso                                                      |
|-------------|------------|--------------|-------------------------------------------------------------|
| `admin`     | `admin`    | Administrador| Tudo                                                        |
| `vendedor`  | `vendedor` | Vendedor     | PDV, Pedidos, Clientes, Produtos, Estoque, Entregas, Promoções, WhatsApp, Relatórios |
| `estoquista`| `estoquista`| Estoquista  | Produtos, Estoque, Compras, Entregas, Promoções, Relatórios |

## Arquivos

| Arquivo            | Função                                                        |
|--------------------|---------------------------------------------------------------|
| `server.py`        | Servidor HTTP + API REST (biblioteca padrão do Python, sem dependências) |
| `db.py`            | Criação do banco SQLite, tabelas e dados iniciais (seed)      |
| `distribuidora.db` | Banco de dados (criado automaticamente no 1º uso)             |
| `static/index.html`| Interface (painel, PDV, telas de módulos)                     |
| `static/app.js`    | Lógica do frontend (rotas, CRUDs, PDV, gráficos)              |
| `static/styles.css`| Estilos extras                                                |
| `iniciar.bat`      | Inicia o servidor e abre o navegador                         |
| `sw.js`            | Service worker (PWA / modo offline)                          |
| `manifest.webmanifest`| Manifest do PWA (instalável)                              |
| `test_server.py`   | Testes de fumaça do backend (sem dependências)               |
| `Dockerfile`       | Imagem mínima para deploy (apenas stdlib)                    |
| `requirements.txt` | (vazio — roda só com a biblioteca padrão)                    |
| `LICENSE`          | MIT                                                           |

## Módulos (menu lateral)

- **Dashboard** — KPIs do dia, gráfico de vendas (7 dias), mais vendidos, últimos pedidos, destaques e alertas de estoque.
- **PDV (Vendas)** — busca por nome/código de barras, Varejo/Atacado (Atacado com -8%), desconto manual, pagamento Dinheiro/PIX/Cartão e comprovante imprimível. Ao finalizar no **PIX**, abre o QR Code (código EMV copiável) para o cliente pagar.
- **Pedidos** — histórico completo com filtro e detalhe por pedido.
- **Clientes** — cadastro, telefone, endereço e pontos.
- **Produtos** — preço, custo, estoque, mínimo, categoria, ICMS, código de barras e imagem.
- **Estoque** — entrada/saída rápida e alerta de estoque baixo/crítico.
- **Compras (Fornecedores)** — cadastro de fornecedores.
- **Financeiro** — abertura/fechamento de caixa (Dinheiro/PIX/Cartão) e movimentações de entrada/saída.
- **Entregas / Rotas** — cadastro e status (Pendente → Em Rota → Entregue).
- **Promoções** — combos com itens e preço promocional.
- **Relatórios** — vendas, produtos e clientes por período, com gráfico e exportação **CSV**.
- **WhatsApp** — envio de mensagens pré-prontas para clientes selecionados via link `wa.me` (sem custo), com pré-visualização personalizada e configuração de DDI e mensagens.
- **Usuários** — gestão de usuários e perfis (admin).
- **Configurações** — dados da empresa, exportar/importar backup JSON e resetar banco.

## WhatsApp (integração gratuita)

O sistema usa o **wa.me** (click-to-chat, sem custo e sem API token). Basta que o destinatário tenha o WhatsApp instalado.

- **Módulo WhatsApp (menu lateral)** — selecione clientes (com busca e "selecionar todos"), escolha uma mensagem pré-pronta e envie. O sistema abre o WhatsApp com a mensagem já personalizada (placeholders `{nome}`, `{empresa}` e `{telefone}` são substituídos) — é só apertar enviar.
- **Configurar WhatsApp** — define o **DDI** (padrão `55`), testa o envio para um número e gerencia as mensagens pré-prontas (criar, editar, excluir, ativar/desativar).
- **Por registro**: Clientes, Fornecedores, Entregas, Promoções e Pedidos têm um ícone do WhatsApp na linha para enviar mensagem direta (clientes/fornecedores vão para o telefone do cadastro; demais abrem conversa com a empresa).
- **Envio de resumo/catálogo**:
  - Produtos → *Enviar Catálogo* (lista de ativos com preços)
  - Estoque → *Alertar Estoque* (itens abaixo do mínimo)
  - Financeiro → *Enviar Resumo* (resumo do caixa)
  - Relatórios → *Enviar Resumo* (relatório gerado)
  - PDV → *Enviar Orçamento* (carrinho atual)
- O cabeçalho e o telefone do hero também abrem conversa com a empresa.

## PIX, NFC-e e Modo Offline

- **PIX (QR Code EMV)** — no PDV, ao escolher a forma de pagamento *PIX* e finalizar, o sistema gera o **código EMV do Pix** (CRC16-CCITT) a partir da chave cadastrada em *Configurações → Chave PIX* e exibe o QR Code. Funciona com qualquer banco (copia-e-cola incluso).
- **NFC-e** — em *Pedidos → detalhe*, o administrador pode **Emitir NFC-e**. O sistema gera a chave de acesso (44 dígitos) e o XML (`<infNFe>`) da nota e faz o download. Há também o módulo `sefaz.py` (camada de transmissão real): com um **certificado digital A1 (.pfx)** configurado via `SEFAZ_CERT` / `SEFAZ_CERT_SENHA` / `SEFAZ_AMBIENTE`, o botão *Transmitir Sefaz* assina o XML e envia à Sefaz (homologação/produção). Requer `pip install cryptography`. *Sem certificado, a transmissão não ocorre — o XML estrutural ainda é gerado e baixado.*
- **Modo Offline (PWA)** — o app é instalável (manifest + service worker) e, se a conexão cair durante uma venda, o PDV **enfileira a venda localmente** (`localStorage`) e a envia automaticamente ao reconectar, com um banner avisando a quantidade na fila.

## Segurança

- Senhas armazenadas com **PBKDF2-HMAC-SHA256** (salt + 200k iterações); nunca em texto puro.
- Sessão por token com **expiração de 8h** e **limite de tentativas de login** por IP.
- **Preço da venda é sempre calculado no servidor** (o preço enviado pelo navegador é ignorado), evitando fraude de valor.
- `/api/usuarios` **não expõe a senha**; `/api/config` é público para leitura (apenas dados de empresa, sem segredos).
- **Proteção contra path traversal** nos arquivos estáticos e respostas de erro genéricas (sem vazamento de stack trace).
- **HTTPS** — duas opções: (1) coloque `cert.pem` + `key.pem` na raiz e o servidor sobe em HTTPS automaticamente; ou (2) use o proxy reverso de exemplo em `nginx.conf.example` (recomendado para produção, com Let's Encrypt + HSTS).
- **2FA (TOTP)** — verificação em duas etapas opcional por usuário (compatível com Google Authenticator / Authy), implementada só com a biblioteca padrão. Ative em *Configurações → Segurança da Conta*.
- **Trilha de auditoria** — registro das ações sensíveis (login, vendas, notas, backups, alterações de config) em `auditoria`; visível em *Configurações → Ver Auditoria* (admin).

## Banco de dados: SQLite ou Postgres

O padrão é **SQLite** (arquivo `distribuidora.db`, zero dependências). Para ambientes multi-caixa ou maior concorrência, há suporte opcional a **Postgres**:

1. Instale o driver: `pip install psycopg2-binary`
2. Suba o banco (ex.: `docker compose up -d db`) e defina as variáveis `PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE` (ou `DB_DSN`)
3. Rode o app com `DB_BACKEND=postgres python server.py`

O app troca `db.py` por `db_postgres.py` automaticamente. O `docker-compose.yml` já monta a stack completa (Postgres + app). Backup no Postgres usa `pg_dump`.

## Banco de dados

Tabelas: `usuarios`, `produtos`, `clientes`, `fornecedores`, `vendas`, `venda_itens`, `caixa`, `movimentacoes`, `entregas`, `combos`, `combo_itens`, `mensagens`, `config`.

O banco é criado e populado automaticamente no primeiro uso (produtos, clientes, fornecedores, combos, entregas e 14 dias de histórico de vendas para os gráficos). Para recomeçar do zero: **Configurações → Resetar Banco** (ou apague `distribuidora.db`).
