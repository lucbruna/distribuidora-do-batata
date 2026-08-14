# -*- coding: utf-8 -*-
"""Distribuidora do Batata - backend Postgres (opcional).

Espelha a API de db.py. Para usar: instale psycopg2-binary e rode com
DB_BACKEND=postgres (veja docker-compose.yml). O app em server.py troca
`import db` por este modulo quando DB_BACKEND=postgres.

Requer: psycopg2-binary, e um servidor Postgres acessivel (variaveis PG*).
"""
import os
import shutil
import glob
import secrets
import hashlib
import subprocess
from datetime import datetime

# Reaproveita a logica de senha (backend-agnostica)
from db import hash_senha, verificar_senha  # noqa


def _dsn():
    return os.environ.get('DB_DSN') or (
        'postgresql://{user}:{pw}@{host}:{port}/{db}'.format(
            user=os.environ.get('PGUSER', 'postgres'),
            pw=os.environ.get('PGPASSWORD', 'postgres'),
            host=os.environ.get('PGHOST', '127.0.0.1'),
            port=os.environ.get('PGPORT', '5432'),
            db=os.environ.get('PGDATABASE', 'distribuidora'),
        )
    )


class Conn:
    """Wrapper para que o codigo do app (feito p/ sqlite) funcione com psycopg2."""
    def __init__(self, conn):
        self._conn = conn
        self._cur = conn.cursor()

    def execute(self, q, args=()):
        # psycopg2 usa %s (e nao ?); convertemos placeholders ? -> %s
        q = q.replace('?', '%s')
        self._cur.execute(q, tuple(args))
        return self._cur

    def commit(self):
        self._conn.commit()

    def rollback(self):
        self._conn.rollback()

    def close(self):
        try:
            self._cur.close()
        except Exception:
            pass
        self._conn.close()


def conectar():
    import psycopg2
    import psycopg2.extras
    conn = psycopg2.connect(_dsn())
    conn.autocommit = False
    return Conn(conn)


def criar_schema(conn):
    conn.execute('''
    CREATE TABLE IF NOT EXISTS usuarios (
        id SERIAL PRIMARY KEY,
        usuario TEXT UNIQUE NOT NULL,
        senha TEXT NOT NULL,
        nome TEXT NOT NULL,
        perfil TEXT NOT NULL DEFAULT 'vendedor',
        totp_secret TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS produtos (
        id SERIAL PRIMARY KEY,
        nome TEXT NOT NULL,
        preco NUMERIC(12,2) NOT NULL DEFAULT 0,
        custo NUMERIC(12,2) NOT NULL DEFAULT 0,
        estoque INTEGER NOT NULL DEFAULT 0,
        minimo INTEGER NOT NULL DEFAULT 5,
        categoria TEXT DEFAULT 'Bebidas',
        codigo_barras TEXT DEFAULT '',
        icms NUMERIC(5,2) DEFAULT 0,
        imagem TEXT DEFAULT '',
        ativo INTEGER DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS clientes (
        id SERIAL PRIMARY KEY,
        nome TEXT NOT NULL,
        telefone TEXT DEFAULT '',
        endereco TEXT DEFAULT '',
        pontos INTEGER DEFAULT 0,
        criado_em TIMESTAMP DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS fornecedores (
        id SERIAL PRIMARY KEY,
        nome TEXT NOT NULL,
        contato TEXT DEFAULT '',
        telefone TEXT DEFAULT '',
        email TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS vendas (
        id SERIAL PRIMARY KEY,
        numero TEXT UNIQUE NOT NULL,
        data TIMESTAMP DEFAULT now(),
        cliente_id INTEGER,
        cliente_nome TEXT DEFAULT 'Consumidor Final',
        tipo TEXT DEFAULT 'Varejo',
        subtotal NUMERIC(12,2) DEFAULT 0,
        desconto NUMERIC(12,2) DEFAULT 0,
        desconto_pontos NUMERIC(12,2) DEFAULT 0,
        icms NUMERIC(12,2) DEFAULT 0,
        pontos_resgatados INTEGER DEFAULT 0,
        total NUMERIC(12,2) DEFAULT 0,
        pagamento TEXT DEFAULT 'Dinheiro',
        valor_recebido NUMERIC(12,2) DEFAULT 0,
        troco NUMERIC(12,2) DEFAULT 0,
        usuario TEXT DEFAULT 'admin'
    );
    CREATE TABLE IF NOT EXISTS venda_itens (
        id SERIAL PRIMARY KEY,
        venda_id INTEGER NOT NULL,
        produto_id INTEGER,
        produto_nome TEXT NOT NULL,
        quantidade NUMERIC(12,3) NOT NULL,
        preco NUMERIC(12,2) NOT NULL,
        desconto_item NUMERIC(12,2) DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS caixa (
        id SERIAL PRIMARY KEY,
        aberto INTEGER DEFAULT 0,
        saldo_inicial NUMERIC(12,2) DEFAULT 0,
        total_dinheiro NUMERIC(12,2) DEFAULT 0,
        total_pix NUMERIC(12,2) DEFAULT 0,
        total_cartao NUMERIC(12,2) DEFAULT 0,
        aberto_em TIMESTAMP,
        fechado_em TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS movimentacoes (
        id SERIAL PRIMARY KEY,
        tipo TEXT NOT NULL,
        valor NUMERIC(12,2) NOT NULL,
        descricao TEXT DEFAULT '',
        caixa_id INTEGER DEFAULT 0,
        data TIMESTAMP DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS entregas (
        id SERIAL PRIMARY KEY,
        cliente TEXT NOT NULL,
        endereco TEXT DEFAULT '',
        status TEXT DEFAULT 'Pendente',
        motorista TEXT DEFAULT '',
        criado_em TIMESTAMP DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS combos (
        id SERIAL PRIMARY KEY,
        nome TEXT NOT NULL,
        preco NUMERIC(12,2) NOT NULL,
        ativo INTEGER DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS combo_itens (
        id SERIAL PRIMARY KEY,
        combo_id INTEGER NOT NULL,
        produto_id INTEGER NOT NULL,
        quantidade NUMERIC(12,3) DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS config (
        chave TEXT PRIMARY KEY,
        valor TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS mensagens (
        id SERIAL PRIMARY KEY,
        nome TEXT NOT NULL,
        texto TEXT NOT NULL,
        ativo INTEGER DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS notas_fiscais (
        id SERIAL PRIMARY KEY,
        venda_id INTEGER,
        numero TEXT,
        chave TEXT DEFAULT '',
        xml TEXT DEFAULT '',
        status TEXT DEFAULT 'rascunho',
        ambiente TEXT DEFAULT 'homologacao',
        data TIMESTAMP DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS auditoria (
        id SERIAL PRIMARY KEY,
        usuario_id INTEGER,
        usuario TEXT DEFAULT '',
        acao TEXT NOT NULL,
        detalhe TEXT DEFAULT '',
        data TIMESTAMP DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_vendas_data ON vendas(LEFT(data::text, 10));
    CREATE INDEX IF NOT EXISTS idx_vendas_numero ON vendas(numero);
    CREATE INDEX IF NOT EXISTS idx_produtos_nome ON produtos(nome);
    CREATE INDEX IF NOT EXISTS idx_produtos_codigo ON produtos(codigo_barras);
    CREATE INDEX IF NOT EXISTS idx_clientes_nome ON clientes(nome);
    CREATE INDEX IF NOT EXISTS idx_auditoria_id ON auditoria(id DESC);
    ''')


def _seed(conn):
    usuarios_seed = [
        ('admin', 'admin', 'Administrador', 'admin'),
        ('vendedor', 'vendedor', 'Vendedor', 'vendedor'),
        ('estoquista', 'estoquista', 'Estoquista', 'estoquista'),
    ]
    for u, s, n, p in usuarios_seed:
        conn.execute(
            'INSERT INTO usuarios (usuario, senha, nome, perfil) VALUES (%s,%s,%s,%s) '
            'ON CONFLICT (usuario) DO NOTHING', (u, hash_senha(s), n, p))
    produtos = [
        ('Cerveja Heineken 600ml', 9.50, 6.20, 60, 10, 'Cerveja', '7891999001119', 12, ''),
        ('Cerveja Brahma 600ml', 8.50, 5.40, 90, 10, 'Cerveja', '7891999002226', 12, ''),
        ('Cerveja Skol 600ml', 8.50, 5.20, 5, 10, 'Cerveja', '7891999003333', 12, ''),
        ('Refrigerante Coca-Cola 2L', 12.90, 8.10, 8, 12, 'Refrigerante', '7894900011517', 7, ''),
        ('Refrigerante Guaraná Antarctica 2L', 11.50, 7.20, 45, 12, 'Refrigerante', '7891991002227', 7, ''),
        ('Refrigerante Pepsi 2L', 10.90, 6.90, 30, 12, 'Refrigerante', '7892840800074', 7, ''),
        ('Energético Red Bull 250ml', 9.90, 6.50, 6, 8, 'Energético', '6112699910017', 7, ''),
        ('Energético Monster 473ml', 12.50, 8.30, 25, 8, 'Energético', '6112699950012', 7, ''),
        ('Água Mineral 500ml', 2.50, 1.20, 12, 20, 'Água', '7894900111118', 0, ''),
        ('Água Mineral 1,5L', 4.50, 2.10, 40, 15, 'Água', '7894900111125', 0, ''),
        ('Vinho Tinto Suave 750ml', 24.90, 16.00, 18, 6, 'Vinhos', '7891991003334', 18, ''),
        ('Vodka Smirnoff 1L', 45.90, 32.00, 14, 6, 'Destilados', '7891150001116', 18, ''),
        ('Whisky Red Label 1L', 119.90, 88.00, 10, 4, 'Destilados', '7891150002223', 18, ''),
        ('Cerveja Antarctica Pilsen 350ml', 4.90, 3.10, 200, 50, 'Cerveja', '7891991004445', 12, ''),
        ('Cerveja Original 600ml', 12.90, 8.50, 35, 8, 'Cerveja', '7891991005552', 12, ''),
        ('Suco Del Valle Uva 1L', 8.90, 5.60, 22, 8, 'Sucos', '7894900113334', 7, ''),
        ('Isotônico Gatorade 500ml', 7.50, 4.80, 50, 15, 'Bebidas Esportivas', '7894900114441', 7, ''),
    ]
    for nome, preco, custo, est, minimo, cat, cb, icms, img in produtos:
        conn.execute(
            'INSERT INTO produtos (nome, preco, custo, estoque, minimo, categoria, codigo_barras, icms, imagem) '
            'VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)', (nome, preco, custo, est, minimo, cat, cb, icms, img))
    mensagens = [
        ('Promoção da Semana', 'Olá {nome}! A {empresa} está com promoção imperdível esta semana!'),
        ('Cobrança', 'Olá {nome}! Passando para lembrar do seu pedido em aberto com a {empresa}.'),
        ('Entrega a Caminho', 'Olá {nome}! Sua entrega está a caminho.'),
        ('Bem-vindo', 'Olá {nome}! Seja bem-vindo(a) à {empresa}!'),
        ('Aniversário', 'Olá {nome}! A {empresa} deseja um feliz aniversário!'),
        ('Produto Novo', 'Olá {nome}! Chegaram novidades na {empresa}.'),
        ('Mensagem Livre', 'Olá {nome}! Escreva aqui a sua mensagem personalizada.'),
    ]
    for n, t in mensagens:
        conn.execute('INSERT INTO mensagens (nome, texto, ativo) VALUES (%s,%s,1)', (n, t))
    defaults = [
        ('nome_empresa', 'Distribuidora do Batata'),
        ('telefone', '(93) 99123-4567'),
        ('endereco', 'Av. Tancredo Neves, 1000 - Santarém/PA'),
        ('whatsapp_ddi', '55'),
        ('chave_pix', '93991234567'),
        ('cidade', 'SANTAREM PA'),
        ('pontos_valor', '0.05'),
        ('comissao_pct', '5'),
    ]
    for k, v in defaults:
        conn.execute('INSERT INTO config (chave, valor) VALUES (%s,%s) ON CONFLICT (chave) DO NOTHING', (k, v))
    conn.execute('INSERT INTO caixa (aberto) VALUES (0)')


def inicializar():
    conn = conectar()
    criar_schema(conn)
    existe = conn.execute('SELECT COUNT(*) c FROM usuarios').fetchone()['c']
    if existe == 0:
        _seed(conn)
    else:
        # migracao de seguranca: senhas em texto puro -> hash (uma vez)
        for row in conn.execute('SELECT id, senha FROM usuarios').fetchall():
            if ':' not in row['senha']:
                conn.execute('UPDATE usuarios SET senha=%s WHERE id=%s', (hash_senha(row['senha']), row['id']))
        for col, tabela, def_ in [('valor_recebido', 'vendas', 'NUMERIC(12,2) DEFAULT 0'), ('troco', 'vendas', 'NUMERIC(12,2) DEFAULT 0'), ('pontos_resgatados', 'vendas', 'INTEGER DEFAULT 0'), ('desconto_pontos', 'vendas', 'NUMERIC(12,2) DEFAULT 0'), ('caixa_id', 'movimentacoes', 'INTEGER DEFAULT 0')]:
            ex = conn.execute("SELECT 1 FROM information_schema.columns WHERE table_name=%s AND column_name=%s", (tabela, col)).fetchone()
            if not ex:
                conn.execute(f'ALTER TABLE {tabela} ADD COLUMN {col} {def_}')
        conn.execute("INSERT INTO config (chave, valor) VALUES (%s,%s) ON CONFLICT (chave) DO NOTHING", ('pontos_valor', '0.05'))
        conn.execute("INSERT INTO config (chave, valor) VALUES (%s,%s) ON CONFLICT (chave) DO NOTHING", ('comissao_pct', '5'))
    conn.commit()
    conn.close()


def backup(reter=7):
    """Backup via pg_dump (requer pg_dump no PATH)."""
    import psycopg2
    pasta = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'backups')
    os.makedirs(pasta, exist_ok=True)
    ts = datetime.now().strftime('%Y%m%d_%H%M%S')
    dest = os.path.join(pasta, 'distribuidora_' + ts + '.sql')
    try:
        subprocess.run(['pg_dump', _dsn(), '-f', dest], check=True)
    except Exception:
        # fallback: copia o dump de connection string nao disponivel
        dest = ''
    arqs = sorted(glob.glob(os.path.join(pasta, 'distribuidora_*.sql')))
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
    return sorted(os.path.basename(f) for f in glob.glob(os.path.join(pasta, 'distribuidora_*.sql')))


def registrar_auditoria(usuario_id, usuario, acao, detalhe=''):
    try:
        conn = conectar()
        conn.execute('INSERT INTO auditoria (usuario_id, usuario, acao, detalhe) VALUES (%s,%s,%s,%s)',
                     (usuario_id, usuario, acao, detalhe))
        conn.commit()
        conn.close()
    except Exception:
        pass


def listar_auditoria(limite=200):
    conn = conectar()
    rows = conn.execute(
        'SELECT id, usuario, acao, detalhe, data FROM auditoria ORDER BY id DESC LIMIT %s', (limite,)).fetchall()
    conn.close()
    return [dict(r) for r in rows]
