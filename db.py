# -*- coding: utf-8 -*-
"""Distribuidora do Batata - camada de banco de dados (SQLite)."""
import os
import sqlite3
import random
import secrets
import hashlib
import shutil
import glob
from datetime import datetime, timedelta

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'distribuidora.db')


def conectar():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys = ON')
    return conn


# ---------------- seguranca: senhas ----------------
ITERACOES = 200000

def hash_senha(senha):
    """Retorna 'salt_hex:hash_hex' (PBKDF2-HMAC-SHA256). Nunca armazenar texto puro."""
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac('sha256', senha.encode('utf-8'), salt, ITERACOES)
    return salt.hex() + ':' + dk.hex()

def verificar_senha(senha, armazenado):
    try:
        salt_hex, hash_hex = armazenado.split(':', 1)
        salt = bytes.fromhex(salt_hex)
        dk = hashlib.pbkdf2_hmac('sha256', senha.encode('utf-8'), salt, ITERACOES)
        return secrets.compare_digest(dk.hex(), hash_hex)
    except Exception:
        return False


def criar_schema(conn):
    conn.executescript('''
    CREATE TABLE IF NOT EXISTS usuarios (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        usuario TEXT UNIQUE NOT NULL,
        senha TEXT NOT NULL,
        nome TEXT NOT NULL,
        perfil TEXT NOT NULL DEFAULT 'vendedor',
        totp_secret TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS produtos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nome TEXT NOT NULL,
        preco REAL NOT NULL DEFAULT 0,
        custo REAL NOT NULL DEFAULT 0,
        estoque INTEGER NOT NULL DEFAULT 0,
        minimo INTEGER NOT NULL DEFAULT 5,
        categoria TEXT DEFAULT 'Bebidas',
        codigo_barras TEXT DEFAULT '',
        icms REAL DEFAULT 0,
        imagem TEXT DEFAULT '',
        ativo INTEGER DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS clientes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nome TEXT NOT NULL,
        telefone TEXT DEFAULT '',
        endereco TEXT DEFAULT '',
        pontos INTEGER DEFAULT 0,
        criado_em TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS fornecedores (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nome TEXT NOT NULL,
        contato TEXT DEFAULT '',
        telefone TEXT DEFAULT '',
        email TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS vendas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        numero TEXT UNIQUE NOT NULL,
        data TEXT DEFAULT (datetime('now','localtime')),
        cliente_id INTEGER,
        cliente_nome TEXT DEFAULT 'Consumidor Final',
        tipo TEXT DEFAULT 'Varejo',
        subtotal REAL DEFAULT 0,
        desconto REAL DEFAULT 0,
        desconto_pontos REAL DEFAULT 0,
        icms REAL DEFAULT 0,
        pontos_resgatados INTEGER DEFAULT 0,
        total REAL DEFAULT 0,
        pagamento TEXT DEFAULT 'Dinheiro',
        valor_recebido REAL DEFAULT 0,
        troco REAL DEFAULT 0,
        usuario TEXT DEFAULT 'admin'
    );
    CREATE TABLE IF NOT EXISTS venda_itens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        venda_id INTEGER NOT NULL,
        produto_id INTEGER,
        produto_nome TEXT NOT NULL,
        quantidade REAL NOT NULL,
        preco REAL NOT NULL,
        desconto_item REAL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS caixa (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        aberto INTEGER DEFAULT 0,
        saldo_inicial REAL DEFAULT 0,
        total_dinheiro REAL DEFAULT 0,
        total_pix REAL DEFAULT 0,
        total_cartao REAL DEFAULT 0,
        aberto_em TEXT,
        fechado_em TEXT
    );
    CREATE TABLE IF NOT EXISTS movimentacoes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tipo TEXT NOT NULL,
        valor REAL NOT NULL,
        descricao TEXT DEFAULT '',
        caixa_id INTEGER DEFAULT 0,
        data TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS entregas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        cliente TEXT NOT NULL,
        endereco TEXT DEFAULT '',
        status TEXT DEFAULT 'Pendente',
        motorista TEXT DEFAULT '',
        criado_em TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS combos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nome TEXT NOT NULL,
        preco REAL NOT NULL,
        ativo INTEGER DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS combo_itens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        combo_id INTEGER NOT NULL,
        produto_id INTEGER NOT NULL,
        quantidade REAL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS config (
        chave TEXT PRIMARY KEY,
        valor TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS mensagens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nome TEXT NOT NULL,
        texto TEXT NOT NULL,
        ativo INTEGER DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS notas_fiscais (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        venda_id INTEGER,
        numero TEXT,
        chave TEXT DEFAULT '',
        xml TEXT DEFAULT '',
        status TEXT DEFAULT 'rascunho',
        ambiente TEXT DEFAULT 'homologacao',
        data TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS auditoria (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        usuario_id INTEGER,
        usuario TEXT DEFAULT '',
        acao TEXT NOT NULL,
        detalhe TEXT DEFAULT '',
        data TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE INDEX IF NOT EXISTS idx_auditoria_data ON auditoria(id DESC);
    CREATE INDEX IF NOT EXISTS idx_vendas_data ON vendas(substr(data,1,10));
    CREATE INDEX IF NOT EXISTS idx_vendas_numero ON vendas(numero);
    CREATE INDEX IF NOT EXISTS idx_produtos_nome ON produtos(nome);
    CREATE INDEX IF NOT EXISTS idx_produtos_codigo ON produtos(codigo_barras);
    CREATE INDEX IF NOT EXISTS idx_clientes_nome ON clientes(nome);
    ''')


def _seed_produtos():
    return [
        ('Cerveja Heineken 600ml', 9.50, 6.20, 60, 10, 'Cerveja', '7891999001119', 12, 'https://storage.googleapis.com/uxpilot-auth.appspot.com/gen_c2dc5ea9ec_941f59e6082de15f.png'),
        ('Cerveja Brahma 600ml', 8.50, 5.40, 90, 10, 'Cerveja', '7891999002226', 12, 'https://storage.googleapis.com/uxpilot-auth.appspot.com/gen_f2e3086655_a65f9b9cd4da9f6d.png'),
        ('Cerveja Skol 600ml', 8.50, 5.20, 5, 10, 'Cerveja', '7891999003333', 12, 'https://storage.googleapis.com/uxpilot-auth.appspot.com/gen_fb9328ab0e_3a4aaac99534ab11.png'),
        ('Refrigerante Coca-Cola 2L', 12.90, 8.10, 8, 12, 'Refrigerante', '7894900011517', 7, 'https://storage.googleapis.com/uxpilot-auth.appspot.com/gen_8e73163f3a_601a28f6840dc77b.png'),
        ('Refrigerante Guaraná Antarctica 2L', 11.50, 7.20, 45, 12, 'Refrigerante', '7891991002227', 7, ''),
        ('Refrigerante Pepsi 2L', 10.90, 6.90, 30, 12, 'Refrigerante', '7892840800074', 7, ''),
        ('Energético Red Bull 250ml', 9.90, 6.50, 6, 8, 'Energético', '6112699910017', 7, 'https://storage.googleapis.com/uxpilot-auth.appspot.com/gen_3bca73d238_7afbdd8a3c111264.png'),
        ('Energético Monster 473ml', 12.50, 8.30, 25, 8, 'Energético', '6112699950012', 7, ''),
        ('Água Mineral 500ml', 2.50, 1.20, 12, 20, 'Água', '7894900111118', 0, 'https://storage.googleapis.com/uxpilot-auth.appspot.com/gen_f9515c0f58_e0b1ddb02ca51da3.png'),
        ('Água Mineral 1,5L', 4.50, 2.10, 40, 15, 'Água', '7894900111125', 0, ''),
        ('Vinho Tinto Suave 750ml', 24.90, 16.00, 18, 6, 'Vinhos', '7891991003334', 18, ''),
        ('Vodka Smirnoff 1L', 45.90, 32.00, 14, 6, 'Destilados', '7891150001116', 18, ''),
        ('Whisky Red Label 1L', 119.90, 88.00, 10, 4, 'Destilados', '7891150002223', 18, ''),
        ('Cerveja Antarctica Pilsen 350ml', 4.90, 3.10, 200, 50, 'Cerveja', '7891991004445', 12, ''),
        ('Cerveja Original 600ml', 12.90, 8.50, 35, 8, 'Cerveja', '7891991005552', 12, ''),
        ('Suco Del Valle Uva 1L', 8.90, 5.60, 22, 8, 'Sucos', '7894900113334', 7, ''),
        ('Isotônico Gatorade 500ml', 7.50, 4.80, 50, 15, 'Bebidas Esportivas', '7894900114441', 7, ''),
    ]


def _seed(conn):
    # Usuarios (senhas hasheadas)
    usuarios_seed = [
        ('admin', 'admin', 'Administrador', 'admin'),
        ('vendedor', 'vendedor', 'Vendedor', 'vendedor'),
        ('estoquista', 'estoquista', 'Estoquista', 'estoquista'),
    ]
    conn.executemany('INSERT INTO usuarios (usuario, senha, nome, perfil) VALUES (?,?,?,?)',
                     [(u, hash_senha(s), n, p) for (u, s, n, p) in usuarios_seed])
    # Produtos
    for p in _seed_produtos():
        conn.execute('INSERT INTO produtos (nome, preco, custo, estoque, minimo, categoria, codigo_barras, icms, imagem) VALUES (?,?,?,?,?,?,?,?,?)', p)
    # Clientes
    conn.executemany('INSERT INTO clientes (nome, telefone, endereco, pontos) VALUES (?,?,?,?)', [
        ('Bar do Zé', '(93) 99111-2233', 'Av. Tancredo Neves, 1500 - Santarém/PA', 120),
        ('Mercadinho São Jorge', '(93) 99222-3344', 'Rua dos Ipês, 85 - Altamira/PA', 350),
        ('Padaria Pão Dourado', '(93) 99333-4455', 'Travessa 12, 45 - Santarém/PA', 80),
        ('Restaurante Sabor Caseiro', '(93) 99444-5566', 'Av. Cuiabá, 320 - Santarém/PA', 210),
        ('Consumidor Final', '(93) 99555-6677', '', 0),
    ])
    # Fornecedores
    conn.executemany('INSERT INTO fornecedores (nome, contato, telefone, email) VALUES (?,?,?,?)', [
        ('Ambev Santarém', 'Carlos', '(93) 99666-7788', 'vendas@ambev.com'),
        ('Coca-Cola FEMSA', 'Marcos', '(93) 99777-8899', 'compras@cocacolafemsa.com'),
        ('Red Bull Brasil', 'Ana', '(93) 99888-9900', 'pedidos@redbull.com'),
        ('Bebidas do Norte', 'João', '(93) 99999-0011', 'contato@bebidasdonorte.com'),
    ])
    # Combos
    conn.execute('INSERT INTO combos (nome, preco, ativo) VALUES (?,?,?)', ('Kit Premium (Heineken + Brahma)', 55.90, 1))
    conn.execute('INSERT INTO combos (nome, preco, ativo) VALUES (?,?,?)', ('Combo Festa (Skol + Água)', 39.90, 1))
    conn.execute('INSERT INTO combos (nome, preco, ativo) VALUES (?,?,?)', ('Promo Red Bull (Leve 3)', 25.00, 1))
    combo_itens = [
        (1, 1, 3), (1, 2, 3),     # Kit Premium
        (2, 3, 6), (2, 9, 6),     # Combo Festa
        (3, 7, 3),                # Promo Red Bull
    ]
    conn.executemany('INSERT INTO combo_itens (combo_id, produto_id, quantidade) VALUES (?,?,?)', combo_itens)
    # Entregas
    conn.executemany('INSERT INTO entregas (cliente, endereco, status, motorista) VALUES (?,?,?,?)', [
        ('Bar do Zé', 'Av. Tancredo Neves, 1500', 'Entregue', 'Moto Boy 1'),
        ('Mercadinho São Jorge', 'Rua dos Ipês, 85', 'Em Rota', 'Moto Boy 2'),
        ('Padaria Pão Dourado', 'Travessa 12, 45', 'Pendente', ''),
        ('Restaurante Sabor Caseiro', 'Av. Cuiabá, 320', 'Pendente', ''),
    ])
    conn.execute("INSERT OR IGNORE INTO config (chave, valor) VALUES ('nome_empresa', 'Distribuidora do Batata')")
    conn.execute("INSERT OR IGNORE INTO config (chave, valor) VALUES ('telefone', '(93) 99123-4567')")
    conn.execute("INSERT OR IGNORE INTO config (chave, valor) VALUES ('endereco', 'Av. Tancredo Neves, 1000 - Santarém/PA')")
    conn.execute("INSERT OR IGNORE INTO config (chave, valor) VALUES ('whatsapp_ddi', '55')")
    conn.execute("INSERT OR IGNORE INTO config (chave, valor) VALUES ('pontos_valor', '0.05')")
    conn.execute("INSERT OR IGNORE INTO config (chave, valor) VALUES ('comissao_pct', '5')")
    # Mensagens pre-prontas do WhatsApp
    conn.executemany('INSERT INTO mensagens (nome, texto, ativo) VALUES (?,?,1)', [
        ('Promoção da Semana', 'Olá {nome}! 🍺 A {empresa} está com promoção imperdível esta semana! Confira nossas ofertas e garanta a sua. Gelada no copo, alegria na mesa! 🥤'),
        ('Cobrança', 'Olá {nome}! Passando para lembrar do seu pedido em aberto com a {empresa}. Qualquer dúvida estamos à disposição. Obrigado!'),
        ('Entrega a Caminho', 'Olá {nome}! Sua entrega está a caminho 🚚. Qualquer imprevisto avisamos. Obrigado pela preferência!'),
        ('Bem-vindo', 'Olá {nome}! Seja bem-vindo(a) à {empresa}! 🎉 A partir de agora você recebe nossas ofertas e novidades. Gelada no copo, alegria na mesa!'),
        ('Aniversário', 'Olá {nome}! 🎂 A {empresa} deseja um feliz aniversário cheio de alegria! Aproveite nosso desconto especial de aniversário: -10% nas suas bebidas favoritas. Parabéns!'),
        ('Produto Novo', 'Olá {nome}! Chegaram novidades na {empresa}: produtos novos, preços especiais e muito mais. Venha conferir!'),
        ('Mensagem Livre', 'Olá {nome}! Escreva aqui a sua mensagem personalizada.'),
    ])
    # Historico de vendas (14 dias) para dashboard/relatorios
    produtos = conn.execute('SELECT id, nome, preco FROM produtos').fetchall()
    pagamentos = ['Dinheiro', 'Dinheiro', 'PIX', 'PIX', 'Cartão']
    random.seed(42)
    numero = 1000
    hoje = datetime.now()
    for d in range(13, -1, -1):
        dia = hoje - timedelta(days=d)
        n_vendas = random.randint(2, 6)
        for _ in range(n_vendas):
            numero += 1
            tipo = random.choice(['Varejo', 'Varejo', 'Varejo', 'Atacado'])
            pagamento = random.choice(pagamentos)
            qtd_itens = random.randint(1, 5)
            subtotal = 0.0
            itens = []
            escolhidos = random.sample(produtos, min(qtd_itens, len(produtos)))
            for pr in escolhidos:
                q = random.randint(1, 8)
                preco = pr['preco']
                if tipo == 'Atacado':
                    preco = round(preco * 0.92, 2)
                linha_total = preco * q
                subtotal += linha_total
                itens.append((pr['id'], pr['nome'], q, preco))
            desconto = round(random.choice([0, 0, 0, 2, 5]), 2)
            total = round(subtotal - desconto, 2)
            icms = round(total * 0.07, 2)
            data_str = dia.strftime('%Y-%m-%d %H:%M:%S')
            cur = conn.execute(
                'INSERT INTO vendas (numero, data, cliente_nome, tipo, subtotal, desconto, icms, total, pagamento, usuario) VALUES (?,?,?,?,?,?,?,?,?,?)',
                (str(numero), data_str, random.choice(['Bar do Zé', 'Mercadinho São Jorge', 'Padaria Pão Dourado', 'Consumidor Final', 'Restaurante Sabor Caseiro']),
                 tipo, round(subtotal, 2), desconto, icms, total, pagamento, 'vendedor'))
            vid = cur.lastrowid
            for pid, pnome, q, preco in itens:
                conn.execute('INSERT INTO venda_itens (venda_id, produto_id, produto_nome, quantidade, preco) VALUES (?,?,?,?,?)',
                             (vid, pid, pnome, q, preco))
    # Caixa fechado
    conn.execute('INSERT INTO caixa (aberto) VALUES (0)')


def inicializar():
    conn = conectar()
    criar_schema(conn)
    existe = conn.execute("SELECT COUNT(*) c FROM usuarios").fetchone()['c']
    if existe == 0:
        _seed(conn)
    else:
        # migracao de seguranca: senhas em texto puro -> hash (uma vez)
        for row in conn.execute("SELECT id, senha FROM usuarios").fetchall():
            if ':' not in row['senha']:
                conn.execute("UPDATE usuarios SET senha=? WHERE id=?", (hash_senha(row['senha']), row['id']))
        # migracao para bancos existentes (mensagens + config)
        if conn.execute('SELECT COUNT(*) c FROM mensagens').fetchone()['c'] == 0:
            conn.execute("INSERT OR IGNORE INTO config (chave, valor) VALUES ('whatsapp_ddi', '55')")
            conn.executemany('INSERT INTO mensagens (nome, texto, ativo) VALUES (?,?,1)', [
                ('Promoção da Semana', 'Olá {nome}! 🍺 A {empresa} está com promoção imperdível esta semana! Confira nossas ofertas e garanta a sua. Gelada no copo, alegria na mesa! 🥤'),
                ('Cobrança', 'Olá {nome}! Passando para lembrar do seu pedido em aberto com a {empresa}. Qualquer dúvida estamos à disposição. Obrigado!'),
                ('Entrega a Caminho', 'Olá {nome}! Sua entrega está a caminho 🚚. Qualquer imprevisto avisamos. Obrigado pela preferência!'),
                ('Bem-vindo', 'Olá {nome}! Seja bem-vindo(a) à {empresa}! 🎉 A partir de agora você recebe nossas ofertas e novidades. Gelada no copo, alegria na mesa!'),
                ('Aniversário', 'Olá {nome}! 🎂 A {empresa} deseja um feliz aniversário cheio de alegria! Aproveite nosso desconto especial de aniversário: -10% nas suas bebidas favoritas. Parabéns!'),
                ('Produto Novo', 'Olá {nome}! Chegaram novidades na {empresa}: produtos novos, preços especiais e muito mais. Venha conferir!'),
                ('Mensagem Livre', 'Olá {nome}! Escreva aqui a sua mensagem personalizada.'),
            ])
        conn.execute("INSERT OR IGNORE INTO config (chave, valor) VALUES ('whatsapp_ddi', '55')")
        conn.execute("INSERT OR IGNORE INTO config (chave, valor) VALUES ('chave_pix', '93991234567')")
        conn.execute("INSERT OR IGNORE INTO config (chave, valor) VALUES ('cidade', 'SANTAREM PA')")
        # migracao: novas colunas (vendas / movimentacoes) e config de pontos/comissao
        for col, tabela, def_ in [('valor_recebido', 'vendas', 'REAL DEFAULT 0'), ('troco', 'vendas', 'REAL DEFAULT 0'), ('pontos_resgatados', 'vendas', 'INTEGER DEFAULT 0'), ('desconto_pontos', 'vendas', 'REAL DEFAULT 0'), ('caixa_id', 'movimentacoes', 'INTEGER DEFAULT 0')]:
            cols = [r['name'] for r in conn.execute(f'PRAGMA table_info({tabela})').fetchall()]
            if col not in cols:
                conn.execute(f'ALTER TABLE {tabela} ADD COLUMN {col} {def_}')
        conn.execute("INSERT OR IGNORE INTO config (chave, valor) VALUES ('pontos_valor', '0.05')")
        conn.execute("INSERT OR IGNORE INTO config (chave, valor) VALUES ('comissao_pct', '5')")
    conn.commit()
    conn.close()


def backup(reter=7):
    """Copia o banco para backups/ com timestamp e rotaciona (mantem 'reter' copias)."""
    pasta = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'backups')
    os.makedirs(pasta, exist_ok=True)
    ts = datetime.now().strftime('%Y%m%d_%H%M%S')
    dest = os.path.join(pasta, 'distribuidora_' + ts + '.db')
    shutil.copy2(DB_PATH, dest)
    arqs = sorted(glob.glob(os.path.join(pasta, 'distribuidora_*.db')))
    for f in arqs[:-reter]:
        try:
            os.remove(f)
        except OSError:
            pass
    return dest


def listar_backups():
    pasta = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'backups')
    if not os.path.isdir(pasta):
        return []
    return sorted(os.path.basename(f) for f in glob.glob(os.path.join(pasta, 'distribuidora_*.db')))


def registrar_auditoria(usuario_id, usuario, acao, detalhe=''):
    try:
        conn = conectar()
        conn.execute('INSERT INTO auditoria (usuario_id, usuario, acao, detalhe) VALUES (?,?,?,?)',
                     (usuario_id, usuario, acao, detalhe))
        conn.commit()
        conn.close()
    except Exception:
        pass


def listar_auditoria(limite=200):
    conn = conectar()
    rows = conn.execute('SELECT id, usuario, acao, detalhe, data FROM auditoria ORDER BY id DESC LIMIT ?',
                        (limite,)).fetchall()
    conn.close()
    return [dict(r) for r in rows]


if __name__ == '__main__':
    inicializar()
    print('Banco criado: ' + DB_PATH)
