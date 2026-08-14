# -*- coding: utf-8 -*-
"""Distribuidora do Batata - servidor HTTP (API + estaticos) usando apenas a biblioteca padrao."""
import json
import os
import base64
import struct
import hmac
import hashlib
import secrets
import random
import sqlite3
import threading
import uuid
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

import db
import sefaz  # integracao Sefaz (opcional; requer certificado + cryptography)

# ---------------- selecao de backend (SQLite padrao; Postgres opcional) ----------------
BACKEND = os.environ.get('DB_BACKEND', 'sqlite').lower()
if BACKEND == 'postgres':
    import db_postgres as db  # psycopg2 + servidor Postgres (veja docker-compose.yml)


def _now():
    return 'now()' if BACKEND == 'postgres' else "datetime('now','localtime')"


def _today():
    return 'CURRENT_DATE' if BACKEND == 'postgres' else "date('now','localtime')"


def _day(expr):
    return f'LEFT({expr},10)' if BACKEND == 'postgres' else f"substr({expr},1,10)"


def _last_id(cur):
    if BACKEND == 'postgres':
        return cur.fetchone()[0]
    return cur.lastrowid


# ---------------- TOTP (2FA) - implementacao padrao com a biblioteca padrao ----------------
def totp_gerar_segredo():
    return base64.b32encode(secrets.token_bytes(20)).decode('ascii').rstrip('=')


def _b32dec(segredo):
    segredo = segredo.upper().replace(' ', '')
    pad = '=' * ((8 - len(segredo) % 8) % 8)
    return base64.b32decode(segredo + pad)


def totp_gerar(segredo, tempo=None, digitos=6, passo=30):
    tempo = int(time.time()) if tempo is None else tempo
    contador = tempo // passo
    msg = struct.pack('>Q', contador)
    h = hmac.new(_b32dec(segredo), msg, hashlib.sha1).digest()
    offset = h[-1] & 0x0F
    binario = struct.unpack('>I', h[offset:offset + 4])[0] & 0x7FFFFFFF
    return str(binario % (10 ** digitos)).zfill(digitos)


def totp_verificar(segredo, codigo, janela=1):
    codigo = (codigo or '').strip()
    if not codigo:
        return False
    agora = int(time.time())
    return any(totp_gerar(segredo, agora + d * 30) == codigo for d in range(-janela, janela + 1))

BASE = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE, 'static')
PORT = 8000

SESSIONS = {}  # token -> {'uid': int, 'exp': float}
LOCK = threading.Lock()
EXPIRACAO_TOKEN = 8 * 3600  # 8 horas
LOGIN_TENTATIVAS = {}  # ip -> [timestamps]

MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
}

# Permissoes: perfil -> conjunto de rotas/acoes permitidas
PERFIS = {
    'admin': {'*'},
    'vendedor': {'vendas', 'clientes', 'produtos', 'estoque', 'promocoes', 'relatorios', 'entregas', 'caixa_ver', 'caixa_abrir', 'resumo', 'whatsapp'},
    'estoquista': {'produtos', 'estoque', 'fornecedores', 'entregas', 'promocoes', 'resumo', 'caixa_ver', 'caixa_abrir', 'relatorios'},
}


def permitido(perfil, escopo):
    p = PERFIS.get(perfil, set())
    return '*' in p or escopo in p


class App:
    def __init__(self):
        db.inicializar()

    # ---------------- helpers ----------------
    def linha(self, conn, q, args=()):
        r = conn.execute(q, args).fetchone()
        return dict(r) if r else None

    def todas(self, conn, q, args=()):
        return [dict(r) for r in conn.execute(q, args).fetchall()]

    # ---------------- auth ----------------
    def login(self, body, ip=''):
        # protecao contra forca bruta: 10 tentativas por IP em 5 min
        agora = time.time()
        tent = [t for t in LOGIN_TENTATIVAS.get(ip, []) if agora - t < 300]
        if len(tent) >= 10:
            return 429, {'erro': 'Muitas tentativas. Tente novamente em alguns minutos.'}
        tent.append(agora)
        LOGIN_TENTATIVAS[ip] = tent
        conn = db.conectar()
        u = self.linha(conn, 'SELECT * FROM usuarios WHERE usuario=?', (body.get('usuario', ''),))
        conn.close()
        if not u or not db.verificar_senha(body.get('senha', ''), u['senha']):
            return 401, {'erro': 'Usuário ou senha inválidos'}
        # 2FA (TOTP) - opcional por usuario
        if u['totp_secret']:
            if not totp_verificar(u['totp_secret'], body.get('codigo_2fa', '')):
                db.registrar_auditoria(u['id'], u['usuario'], 'login_2fa_falhou', ip)
                return 401, {'erro': 'Código de verificação inválido', 'precisa_2fa': True}
        token = uuid.uuid4().hex
        SESSIONS[token] = {'uid': u['id'], 'exp': time.time() + EXPIRACAO_TOKEN}
        db.registrar_auditoria(u['id'], u['usuario'], 'login', ip)
        return 200, {'token': token, 'usuario': {'id': u['id'], 'usuario': u['usuario'], 'nome': u['nome'], 'perfil': u['perfil']}, 'precisa_2fa': bool(u['totp_secret'])}

    def usuario_por_token(self, token):
        s = SESSIONS.get(token)
        if not s:
            return None
        if s['exp'] < time.time():
            SESSIONS.pop(token, None)
            return None
        conn = db.conectar()
        u = self.linha(conn, 'SELECT id, usuario, nome, perfil FROM usuarios WHERE id=?', (s['uid'],))
        conn.close()
        return u

    # ---------------- resumo / dashboard ----------------
    def resumo(self):
        conn = db.conectar()
        hoje = self.todas(conn, f"SELECT * FROM vendas WHERE {_day('data')}={_today()}")
        v_hoje = sum(v['total'] for v in hoje)
        n_hoje = len(hoje)
        ticket = round(v_hoje / n_hoje, 2) if n_hoje else 0.0
        clientes = (self.linha(conn, 'SELECT COUNT(*) c FROM clientes') or {}).get('c', 0)
        est_baixo = (self.linha(conn, 'SELECT COUNT(*) c FROM produtos WHERE ativo=1 AND estoque<=minimo') or {}).get('c', 0)
        caixa = self.linha(conn, 'SELECT * FROM caixa ORDER BY id DESC LIMIT 1')

        # vendas 7 dias (varejo/atacado)
        vendas7 = self.todas(conn, """
            SELECT %s dia, tipo, SUM(total) total
            FROM vendas WHERE data >= %s
            GROUP BY dia, tipo ORDER BY dia""" % (
            _day('data'),
            "now() - interval '6 days'" if BACKEND == 'postgres' else "datetime('now','localtime','-6 days')"))
        top = self.todas(conn, """
            SELECT vi.produto_nome nome, SUM(vi.quantidade) qtd, p.imagem imagem, p.preco preco
            FROM venda_itens vi LEFT JOIN produtos p ON p.id=vi.produto_id
            GROUP BY vi.produto_nome ORDER BY qtd DESC LIMIT 5
        """)
        ultimos = self.todas(conn, 'SELECT * FROM vendas ORDER BY data DESC, id DESC LIMIT 4')
        destaques = self.todas(conn, "SELECT * FROM produtos WHERE ativo=1 ORDER BY id LIMIT 6")
        alertas = self.todas(conn, "SELECT * FROM produtos WHERE ativo=1 AND estoque<=minimo ORDER BY estoque ASC")
        conn.close()
        return {
            'vendas_hoje': round(v_hoje, 2), 'pedidos_hoje': n_hoje, 'ticket_medio': ticket,
            'clientes_ativos': clientes, 'estoque_baixo': est_baixo,
            'vendas7': vendas7, 'top_produtos': top, 'ultimos_pedidos': ultimos,
            'destaques': destaques, 'alertas': alertas, 'caixa': caixa,
        }

    # ---------------- CRUD generico ----------------
    def crud_lista(self, tabela, extra='1=1', args=()):
        conn = db.conectar()
        r = self.todas(conn, f'SELECT * FROM {tabela} WHERE {extra} ORDER BY id DESC', args)
        conn.close()
        return r

    def lista_usuarios(self):
        conn = db.conectar()
        r = self.todas(conn, 'SELECT id, usuario, nome, perfil FROM usuarios ORDER BY id DESC')
        conn.close()
        return r

    def crud_insert(self, tabela, dados, campos):
        conn = db.conectar()
        sql = f'INSERT INTO {tabela} ({",".join(campos)}) VALUES ({",".join("?"*len(campos))})'
        if BACKEND == 'postgres':
            sql += ' RETURNING id'
        cur = conn.execute(sql, [dados.get(c) for c in campos])
        conn.commit(); conn.close()
        return _last_id(cur)

    def crud_update(self, tabela, id_, dados, campos):
        conn = db.conectar()
        sets = ','.join(f'{c}=?' for c in campos)
        conn.execute(f'UPDATE {tabela} SET {sets} WHERE id=?', [dados.get(c) for c in campos] + [id_])
        conn.commit(); conn.close()

    def crud_delete(self, tabela, id_):
        conn = db.conectar()
        conn.execute(f'DELETE FROM {tabela} WHERE id=?', (id_,))
        conn.commit(); conn.close()

    # ---------------- vendas ----------------
    def nova_venda(self, body, usuario):
        itens = body.get('itens') or []
        if not itens:
            return 400, {'erro': 'Carrinho vazio'}
        tipo = body.get('tipo', 'Varejo')
        pagamento = body.get('pagamento', 'Dinheiro')
        try:
            desconto = float(body.get('desconto') or 0)
        except (TypeError, ValueError):
            desconto = 0.0
        if desconto < 0:
            desconto = 0.0
        cliente_nome = body.get('cliente_nome', 'Consumidor Final')
        cliente_id = body.get('cliente_id')
        try:
            pontos_resgate = int(float(body.get('pontos_resgate') or 0))
        except (TypeError, ValueError):
            pontos_resgate = 0
        if pontos_resgate < 0:
            pontos_resgate = 0
        try:
            valor_recebido = float(body.get('valor_recebido') or 0)
        except (TypeError, ValueError):
            valor_recebido = 0.0
        if valor_recebido < 0:
            valor_recebido = 0.0
        with LOCK:  # serializa vendas: evita corrida de estoque/numero
            conn = db.conectar()
            try:
                # valida estoque (servidor eh fonte autoritativa de preco/estoque)
                for it in itens:
                    if not isinstance(it, dict) or 'produto_id' not in it:
                        conn.rollback(); conn.close(); return 400, {'erro': 'Item de venda inválido'}
                    p = self.linha(conn, 'SELECT * FROM produtos WHERE id=?', (it['produto_id'],))
                    if not p:
                        conn.rollback(); conn.close(); return 400, {'erro': 'Produto não encontrado'}
                    qtd = float(it.get('quantidade', 0))
                    if p['estoque'] < qtd:
                        conn.rollback(); conn.close(); return 400, {'erro': f'Estoque insuficiente de {p["nome"]} (tem {p["estoque"]})'}
                ultimo = self.linha(conn, 'SELECT numero FROM vendas ORDER BY id DESC LIMIT 1')
                numero = str(int(ultimo['numero']) + 1) if ultimo else '1001'
                subtotal = 0.0
                icms_total = 0.0
                for it in itens:
                    p = self.linha(conn, 'SELECT * FROM produtos WHERE id=?', (it['produto_id'],))
                    qtd = float(it.get('quantidade', 0))
                    # preco autoritativo do servidor (cliente pode ter sido manipulado)
                    preco = round(float(p['preco']) * (0.92 if tipo == 'Atacado' else 1.0), 2)
                    linha_total = round(preco * qtd, 2)
                    subtotal += linha_total
                    icms_pct = float(p.get('icms') or 0)
                    icms_total += round(linha_total * icms_pct / 100.0, 2)
                try:
                    pv = self.linha(conn, "SELECT valor FROM config WHERE chave='pontos_valor'")
                    pontos_valor = float(pv['valor']) if pv else 0.05
                except Exception:
                    pontos_valor = 0.05
                desconto_pontos = round(pontos_resgate * pontos_valor, 2)
                if desconto_pontos > round(subtotal - desconto, 2):
                    desconto_pontos = round(max(subtotal - desconto, 0.0), 2)
                    pontos_resgate = int(desconto_pontos / pontos_valor) if pontos_valor else 0
                total = round(subtotal - desconto - desconto_pontos, 2)
                if total < 0:
                    total = 0.0
                troco = 0.0
                if pagamento == 'Dinheiro' and valor_recebido > 0:
                    troco = round(valor_recebido - total, 2)
                    if troco < 0:
                        troco = 0.0
                sql = ('INSERT INTO vendas (numero, cliente_id, cliente_nome, tipo, subtotal, desconto, desconto_pontos, icms, pontos_resgatados, total, pagamento, valor_recebido, troco, usuario) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
                if BACKEND == 'postgres':
                    sql += ' RETURNING id'
                cur = conn.execute(sql, (numero, cliente_id, cliente_nome, tipo, round(subtotal, 2), round(desconto, 2), round(desconto_pontos, 2), round(icms_total, 2), pontos_resgate, total, pagamento, round(valor_recebido, 2), round(troco, 2), usuario['usuario']))
                vid = _last_id(cur)
                for it in itens:
                    if not isinstance(it, dict):
                        continue
                    p = self.linha(conn, 'SELECT * FROM produtos WHERE id=?', (it['produto_id'],))
                    qtd = float(it.get('quantidade', 0))
                    preco = round(float(p['preco']) * (0.92 if tipo == 'Atacado' else 1.0), 2)
                    conn.execute('INSERT INTO venda_itens (venda_id, produto_id, produto_nome, quantidade, preco, desconto_item) VALUES (?,?,?,?,?,0)',
                                 (vid, it['produto_id'], p['nome'], qtd, preco))
                    conn.execute('UPDATE produtos SET estoque = estoque - ? WHERE id=?', (qtd, it['produto_id']))
                caixa = self.linha(conn, 'SELECT * FROM caixa WHERE aberto=1 ORDER BY id DESC LIMIT 1')
                if caixa:
                    col = {'Dinheiro': 'total_dinheiro', 'PIX': 'total_pix', 'Cartão': 'total_cartao'}.get(pagamento, 'total_dinheiro')
                    conn.execute(f'UPDATE caixa SET {col} = {col} + ? WHERE id=?', (total, caixa['id']))
                if cliente_id and pontos_resgate > 0:
                    conn.execute('UPDATE clientes SET pontos = pontos - ? WHERE id=? AND pontos >= ?', (pontos_resgate, cliente_id, pontos_resgate))
                conn.commit()
            except Exception:
                conn.rollback(); conn.close(); return 500, {'erro': 'Erro ao registrar venda'}
            venda = self.linha(conn, 'SELECT * FROM vendas WHERE id=?', (vid,)) or {}
            venda['itens'] = self.todas(conn, 'SELECT * FROM venda_itens WHERE venda_id=?', (vid,))
            conn.close()
            db.registrar_auditoria(usuario['id'], usuario['usuario'], 'venda', f"#{venda.get('numero','')} R$ {venda.get('total',0)}")
            return 200, {'ok': True, 'venda': venda}

    def venda_detalhe(self, id_):
        conn = db.conectar()
        v = self.linha(conn, 'SELECT * FROM vendas WHERE id=?', (id_,))
        if not v:
            conn.close(); return None
        v['itens'] = self.todas(conn, 'SELECT * FROM venda_itens WHERE venda_id=?', (id_,))
        conn.close()
        return v

    # ---------------- caixa ----------------
    def abrir_caixa(self, body):
        conn = db.conectar()
        if self.linha(conn, 'SELECT * FROM caixa WHERE aberto=1'):
            conn.close(); return 400, {'erro': 'Já existe um caixa aberto'}
        conn.execute("INSERT INTO caixa (aberto, saldo_inicial, aberto_em) VALUES (1, ?, " + _now() + ")", (float(body.get('saldo_inicial') or 0),))
        conn.commit(); conn.close()
        return 200, {'ok': True}

    def fechar_caixa(self):
        conn = db.conectar()
        caixa = self.linha(conn, 'SELECT * FROM caixa WHERE aberto=1 ORDER BY id DESC LIMIT 1')
        if not caixa:
            conn.close(); return 400, {'erro': 'Não há caixa aberto'}
        total = round(caixa['saldo_inicial'] + caixa['total_dinheiro'] + caixa['total_pix'] + caixa['total_cartao'], 2)
        conn.execute("UPDATE caixa SET aberto=0, fechado_em=" + _now() + " WHERE id=?", (caixa['id'],))
        conn.execute("INSERT INTO movimentacoes (tipo, valor, descricao, caixa_id) VALUES ('Fechamento', ?, ?, ?)", (total, 'Fechamento de caixa', caixa['id']))
        conn.commit()
        res = dict(caixa); res['total'] = total
        conn.close()
        return 200, {'ok': True, 'caixa': res}

    def lista_movimentacoes(self, caixa_id=None):
        conn = db.conectar()
        if caixa_id:
            r = self.todas(conn, 'SELECT * FROM movimentacoes WHERE caixa_id=? ORDER BY data DESC, id DESC LIMIT 200', (caixa_id,))
        else:
            r = self.todas(conn, 'SELECT * FROM movimentacoes ORDER BY data DESC, id DESC LIMIT 100')
        conn.close(); return r

    def nova_movimentacao(self, body):
        conn = db.conectar()
        caixa = self.linha(conn, 'SELECT * FROM caixa WHERE aberto=1 ORDER BY id DESC LIMIT 1')
        caixa_id = caixa['id'] if caixa else 0
        conn.execute("INSERT INTO movimentacoes (tipo, valor, descricao, caixa_id) VALUES (?,?,?,?)",
                     (body.get('tipo', 'Saída'), float(body.get('valor') or 0), body.get('descricao', ''), caixa_id))
        conn.commit(); conn.close()
        return 200, {'ok': True}

    def sangria(self, body):
        try:
            valor = float(body.get('valor') or 0)
        except (TypeError, ValueError):
            valor = 0.0
        if valor <= 0:
            return 400, {'erro': 'Informe um valor positivo'}
        conn = db.conectar()
        caixa = self.linha(conn, 'SELECT * FROM caixa WHERE aberto=1 ORDER BY id DESC LIMIT 1')
        if not caixa:
            conn.close(); return 400, {'erro': 'Não há caixa aberto'}
        if caixa['total_dinheiro'] < valor:
            conn.close(); return 400, {'erro': 'Saldo em dinheiro insuficiente para a sangria'}
        conn.execute('UPDATE caixa SET total_dinheiro = total_dinheiro - ? WHERE id=?', (valor, caixa['id']))
        conn.execute("INSERT INTO movimentacoes (tipo, valor, descricao, caixa_id) VALUES ('Sangria', ?, ?, ?)",
                     (valor, body.get('descricao', '') or 'Sangria de caixa', caixa['id']))
        conn.commit(); conn.close()
        return 200, {'ok': True}

    def suprimento(self, body):
        try:
            valor = float(body.get('valor') or 0)
        except (TypeError, ValueError):
            valor = 0.0
        if valor <= 0:
            return 400, {'erro': 'Informe um valor positivo'}
        conn = db.conectar()
        caixa = self.linha(conn, 'SELECT * FROM caixa WHERE aberto=1 ORDER BY id DESC LIMIT 1')
        if not caixa:
            conn.close(); return 400, {'erro': 'Não há caixa aberto'}
        conn.execute('UPDATE caixa SET total_dinheiro = total_dinheiro + ? WHERE id=?', (valor, caixa['id']))
        conn.execute("INSERT INTO movimentacoes (tipo, valor, descricao, caixa_id) VALUES ('Suprimento', ?, ?, ?)",
                     (valor, body.get('descricao', '') or 'Suprimento de caixa', caixa['id']))
        conn.commit(); conn.close()
        return 200, {'ok': True}

    # ---------------- relatorios ----------------
    def rel_vendas(self, de, ate):
        conn = db.conectar()
        q = "SELECT * FROM vendas WHERE 1=1"
        args = []
        if de: q += f' AND {_day("data")}>=?'; args.append(de)
        if ate: q += f' AND {_day("data")}<=?'; args.append(ate)
        q += ' ORDER BY data DESC'
        rows = self.todas(conn, q, args)
        total = round(sum(r['total'] for r in rows), 2)
        por_pagamento = {}
        for r in rows:
            por_pagamento[r['pagamento']] = round(por_pagamento.get(r['pagamento'], 0) + r['total'], 2)
        por_dia = {}
        for r in rows:
            d = r['data'][:10]
            por_dia[d] = round(por_dia.get(d, 0) + r['total'], 2)
        conn.close()
        return {'vendas': rows, 'total': total, 'por_pagamento': por_pagamento, 'por_dia': por_dia}

    def rel_produtos(self, de, ate):
        conn = db.conectar()
        q = """SELECT vi.produto_nome nome, SUM(vi.quantidade) qtd, ROUND(SUM(vi.quantidade*vi.preco),2) total
               FROM venda_itens vi JOIN vendas v ON v.id=vi.venda_id WHERE 1=1"""
        args = []
        if de: q += f' AND {_day("v.data")}>=?'; args.append(de)
        if ate: q += f' AND {_day("v.data")}<=?'; args.append(ate)
        q += ' GROUP BY vi.produto_nome ORDER BY qtd DESC'
        r = self.todas(conn, q, args)
        conn.close(); return r

    def rel_clientes(self, de, ate):
        conn = db.conectar()
        q = """SELECT v.cliente_nome nome, COUNT(*) n_vendas, ROUND(SUM(v.total),2) total
               FROM vendas v WHERE 1=1"""
        args = []
        if de: q += f' AND {_day("v.data")}>=?'; args.append(de)
        if ate: q += f' AND {_day("v.data")}<=?'; args.append(ate)
        q += ' GROUP BY v.cliente_nome ORDER BY total DESC'
        r = self.todas(conn, q, args)
        conn.close(); return r

    def rel_comissao(self, de, ate):
        conn = db.conectar()
        q = "SELECT usuario, COUNT(*) n, ROUND(SUM(total),2) total FROM vendas WHERE 1=1"
        args = []
        if de: q += f' AND {_day("data")}>=?'; args.append(de)
        if ate: q += f' AND {_day("data")}<=?'; args.append(ate)
        q += ' GROUP BY usuario ORDER BY total DESC'
        rows = self.todas(conn, q, args)
        cfg = self.linha(conn, "SELECT valor FROM config WHERE chave='comissao_pct'")
        pct = float(cfg['valor']) if cfg else 5.0
        for r in rows:
            r['comissao'] = round((r.get('total') or 0) * pct / 100.0, 2)
        conn.close()
        return {'vendedores': rows, 'comissao_pct': pct}

    def rel_fechamentos(self):
        conn = db.conectar()
        rows = self.todas(conn, 'SELECT id, aberto, aberto_em, fechado_em, saldo_inicial, total_dinheiro, total_pix, total_cartao FROM caixa ORDER BY id DESC LIMIT 50')
        for r in rows:
            r['total_geral'] = round((r.get('saldo_inicial') or 0) + (r.get('total_dinheiro') or 0) + (r.get('total_pix') or 0) + (r.get('total_cartao') or 0), 2)
        conn.close()
        return {'fechamentos': rows}

    # ---------------- config / dados ----------------
    def get_config(self):
        conn = db.conectar()
        r = {c['chave']: c['valor'] for c in self.todas(conn, 'SELECT * FROM config')}
        conn.close(); return r

    def set_config(self, body, usuario=None):
        conn = db.conectar()
        for k, v in body.items():
            conn.execute('INSERT INTO config (chave, valor) VALUES (?,?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor', (k, str(v)))
        conn.commit(); conn.close()
        if usuario:
            db.registrar_auditoria(usuario['id'], usuario['usuario'], 'config_alterada')
        return {'ok': True}

    def exportar(self):
        conn = db.conectar()
        dados = {}
        for t in ['usuarios', 'produtos', 'clientes', 'fornecedores', 'vendas', 'venda_itens', 'caixa', 'movimentacoes', 'entregas', 'combos', 'combo_itens', 'config']:
            dados[t] = self.todas(conn, f'SELECT * FROM {t}')
        conn.close()
        return dados

    def importar(self, dados):
        conn = db.conectar()
        for t in ['usuarios', 'produtos', 'clientes', 'fornecedores', 'vendas', 'venda_itens', 'caixa', 'movimentacoes', 'entregas', 'combos', 'combo_itens', 'config']:
            if t not in dados:
                continue
            conn.execute(f'DELETE FROM {t}')
            rows = dados[t]
            if not rows:
                continue
            campos = list(rows[0].keys())
            for r in rows:
                try:
                    conn.execute(f'INSERT INTO {t} ({",".join(campos)}) VALUES ({",".join("?"*len(campos))})',
                                 [r.get(c) for c in campos])
                except Exception:
                    pass
        conn.commit(); conn.close()
        return {'ok': True}

    def resetar(self):
        if BACKEND == 'postgres':
            conn = db.conectar()
            for t in ['auditoria', 'notas_fiscais', 'combo_itens', 'combos', 'entregas',
                      'movimentacoes', 'caixa', 'venda_itens', 'vendas', 'fornecedores',
                      'clientes', 'produtos', 'mensagens', 'config', 'usuarios']:
                try:
                    conn.execute(f'DROP TABLE IF EXISTS {t} CASCADE')
                except Exception:
                    pass
            conn.commit(); conn.close()
        elif os.path.exists(db.DB_PATH):
            os.remove(db.DB_PATH)
        db.inicializar()
        return {'ok': True}

    # ---------------- notas fiscais (NFC-e) ----------------
    def emitir_nota(self, venda_id, usuario=None):
        conn = db.conectar()
        v = self.linha(conn, 'SELECT * FROM vendas WHERE id=?', (venda_id,))
        if not v:
            conn.close(); return 404, {'erro': 'Venda não encontrada'}
        itens = self.todas(conn, 'SELECT * FROM venda_itens WHERE venda_id=?', (venda_id,))
        xml = self._xml_nfce(v, itens)
        chave = self._gerar_chave_nfce(v['numero'])
        sql = 'INSERT INTO notas_fiscais (venda_id, numero, chave, xml, status) VALUES (?,?,?,?,?)'
        if BACKEND == 'postgres':
            sql += ' RETURNING id'
        cur = conn.execute(sql, (venda_id, v['numero'], chave, xml, 'rascunho'))
        nid = _last_id(cur)
        nota = self.linha(conn, 'SELECT * FROM notas_fiscais WHERE id=?', (nid,))
        conn.commit(); conn.close()
        if usuario:
            db.registrar_auditoria(usuario['id'], usuario['usuario'], 'nota_emitida', chave)
        return 200, {'ok': True, 'nota': nota}

    @staticmethod
    def _gerar_chave_nfce(numero):
        # Chave de acesso NFC-e (44 dígitos): UF+AAMM+CNPJ+mod+serie+nnf+tpEmis+cNF+DV
        uf = '41'; aamm = '2508'; cnpj = '00000000000195'; mod = '65'
        serie = '001'; nnf = str(numero).zfill(9); tp = '1'
        cnf = '%08d' % random.randint(0, 99999999); dv = '1'
        return uf + aamm + cnpj + mod + serie + nnf + tp + cnf + dv

    def _xml_nfce(self, v, itens):
        dets = []
        for i in itens:
            dets.append('    <det nItem="%s"><prod><cProd>%s</cProd><xProd>%s</xProd><qCom>%s</qCom><vUnCom>%s</vUnCom></prod></det>' % (
                i['id'], i['produto_id'], i['produto_nome'], i['quantidade'], i['preco']))
        return ('<?xml version="1.0" encoding="UTF-8"?>\n'
                '<nfeProc versao="4.00">\n'
                '  <infNFe Id="NFCe-%s">\n%s\n    <total><vNF>%s</vNF></total>\n  </infNFe>\n'
                '  <!-- Envio real a Sefaz (homologacao/producao) requer certificado A1/A3 e assinatura. -->\n'
                '</nfeProc>') % (v['numero'], '\n'.join(dets), v['total'])


APP = App()


def caminho_estatico(path):
    if path == '/':
        return os.path.join(STATIC_DIR, 'index.html')
    if path.startswith('/static/'):
        rel = path[len('/static/'):]
        caminho = os.path.normpath(os.path.join(STATIC_DIR, rel))
        base = os.path.normpath(STATIC_DIR)
        if caminho == base or caminho.startswith(base + os.sep):
            return caminho
    nome = path.lstrip('/')
    if nome in ('sw.js', 'manifest.webmanifest', 'robots.txt'):
        caminho = os.path.normpath(os.path.join(BASE, nome))
        base = os.path.normpath(BASE)
        if caminho == base or caminho.startswith(base + os.sep):
            return caminho
    return None


class Handler(BaseHTTPRequestHandler):
    server_version = 'Distribuidora/1.0'

    def _send(self, code, obj):
        data = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(data)

    def _servir_arquivo(self, caminho):
        if not os.path.isfile(caminho):
            self._send(404, {'erro': 'Arquivo não encontrado'})
            return
        ext = os.path.splitext(caminho)[1].lower()
        with open(caminho, 'rb') as f:
            corpo = f.read()
        self.send_response(200)
        self.send_header('Content-Type', MIME.get(ext, 'application/octet-stream'))
        self.send_header('Content-Length', str(len(corpo)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(corpo)

    def _ler_json(self):
        n = int(self.headers.get('Content-Length') or 0)
        if n == 0:
            return {}
        return json.loads(self.rfile.read(n).decode('utf-8'))

    def _usuario(self):
        auth = self.headers.get('Authorization') or ''
        token = auth.replace('Bearer ', '') if auth.startswith('Bearer ') else ''
        return APP.usuario_por_token(token)

    def _rota_api(self):
        parsed = urlparse(self.path)
        partes = [p for p in parsed.path.split('/') if p]
        if not partes or partes[0] != 'api':
            return None
        args = parse_qs(parsed.query)
        return partes[1:], {k: v[0] for k, v in args.items()}

    def do_GET(self):
        rota = self._rota_api()
        if rota is None:
            caminho = caminho_estatico(self.path)
            if caminho:
                self._servir_arquivo(caminho)
            else:
                self._send(404, {'erro': 'Não encontrado'})
            return
        partes, query = rota
        usuario = self._usuario()
        try:
            self._handle_get(partes, query, usuario)
        except Exception:  # noqa
            import traceback; traceback.print_exc()
            self._send(500, {'erro': 'Erro interno. Consulte o administrador.'})

    def do_POST(self):
        rota = self._rota_api()
        if rota is None:
            self._send(404, {'erro': 'Não encontrado'})
            return
        partes, query = rota
        body = self._ler_json()
        try:
            self._handle_post(partes, query, body)
        except Exception:  # noqa
            import traceback; traceback.print_exc()
            self._send(500, {'erro': 'Erro interno. Consulte o administrador.'})

    # ---------------- GET ----------------
    def _handle_get(self, p, q, usuario):
        if not p:
            return self._send(404, {'erro': 'Não encontrado'})
        esc = p[0]
        if esc == 'me':
            if not usuario: return self._send(401, {'erro': 'Não autenticado'})
            return self._send(200, {'usuario': usuario})
        if esc == 'resumo':
            if not usuario: return self._send(401, {'erro': 'Não autenticado'})
            return self._send(200, APP.resumo())
        if esc == 'produtos':
            if not usuario or not permitido(usuario['perfil'], 'produtos'): return self._send(403, {'erro': 'Sem permissão'})
            term = q.get('term', '')
            extra, args = '1=1', []
            if term:
                # autocomplete por prefixo: nome ou codigo que COMECAM com o termo digitado
                extra = "(nome LIKE ? OR codigo_barras LIKE ?)"; args = [f'{term}%', f'{term}%']
            return self._send(200, {'produtos': APP.crud_lista('produtos', extra, args)})
        if esc == 'clientes':
            if not usuario: return self._send(401, {'erro': 'Não autenticado'})
            return self._send(200, {'clientes': APP.crud_lista('clientes')})
        if esc == 'fornecedores':
            if not usuario or not permitido(usuario['perfil'], 'fornecedores'): return self._send(403, {'erro': 'Sem permissão'})
            return self._send(200, {'fornecedores': APP.crud_lista('fornecedores')})
        if esc == 'usuarios':
            if not usuario or not permitido(usuario['perfil'], 'usuarios'): return self._send(403, {'erro': 'Sem permissão'})
            return self._send(200, {'usuarios': APP.lista_usuarios()})
        if esc == 'auditoria':
            if not usuario or not permitido(usuario['perfil'], 'admin'): return self._send(403, {'erro': 'Sem permissão'})
            return self._send(200, {'auditoria': db.listar_auditoria()})
        if esc == 'vendas' and len(p) > 1:
            if not usuario: return self._send(401, {'erro': 'Não autenticado'})
            v = APP.venda_detalhe(int(p[1]))
            return self._send(200 if v else 404, v if v else {'erro': 'Venda não encontrada'})
        if esc == 'vendas':
            if not usuario: return self._send(401, {'erro': 'Não autenticado'})
            r = APP.rel_vendas(q.get('de', ''), q.get('ate', ''))
            return self._send(200, {'vendas': r['vendas'], 'total': r['total']})
        if esc == 'caixa':
            if not usuario or not permitido(usuario['perfil'], 'caixa_ver'): return self._send(403, {'erro': 'Sem permissão'})
            conn = db.conectar()
            caixa = APP.linha(conn, 'SELECT * FROM caixa ORDER BY id DESC LIMIT 1')
            conn.close()
            return self._send(200, {'caixa': caixa})
        if esc == 'movimentacoes':
            if not usuario or not permitido(usuario['perfil'], 'caixa_ver'): return self._send(403, {'erro': 'Sem permissão'})
            cid = q.get('caixa_id')
            return self._send(200, {'movimentacoes': APP.lista_movimentacoes(int(cid)) if cid else APP.lista_movimentacoes()})
        if esc == 'entregas':
            if not usuario or not permitido(usuario['perfil'], 'entregas'): return self._send(403, {'erro': 'Sem permissão'})
            return self._send(200, {'entregas': APP.crud_lista('entregas')})
        if esc == 'combos':
            if not usuario or not permitido(usuario['perfil'], 'promocoes'): return self._send(403, {'erro': 'Sem permissão'})
            return self._send(200, {'combos': APP.crud_lista('combos')})
        if esc == 'mensagens':
            if not usuario or not permitido(usuario['perfil'], 'whatsapp'): return self._send(403, {'erro': 'Sem permissão'})
            return self._send(200, {'mensagens': APP.crud_lista('mensagens')})
        if esc == 'relatorios' and len(p) > 1:
            if not usuario or not permitido(usuario['perfil'], 'relatorios'): return self._send(403, {'erro': 'Sem permissão'})
            de, ate = q.get('de', ''), q.get('ate', '')
            if p[1] == 'vendas': return self._send(200, APP.rel_vendas(de, ate))
            if p[1] == 'produtos': return self._send(200, {'produtos': APP.rel_produtos(de, ate)})
            if p[1] == 'clientes': return self._send(200, {'clientes': APP.rel_clientes(de, ate)})
            if p[1] == 'comissao': return self._send(200, APP.rel_comissao(de, ate))
            if p[1] == 'fechamentos': return self._send(200, APP.rel_fechamentos())
            return self._send(404, {'erro': 'Relatório não encontrado'})
        if esc == 'config':
            if not usuario: return self._send(401, {'erro': 'Não autenticado'})
            return self._send(200, {'config': APP.get_config()})
        if esc == 'notas':
            if not usuario or not permitido(usuario['perfil'], 'vendas'): return self._send(403, {'erro': 'Sem permissão'})
            vid = q.get('venda_id')
            if vid:
                conn = db.conectar()
                n = APP.todas(conn, 'SELECT * FROM notas_fiscais WHERE venda_id=? ORDER BY id DESC', (vid,))
                conn.close()
                return self._send(200, {'notas': n})
            return self._send(200, {'notas': APP.crud_lista('notas_fiscais')})
        self._send(404, {'erro': 'Não encontrado'})

    # ---------------- POST ----------------
    def _handle_post(self, p, q, body):
        if not p:
            return self._send(404, {'erro': 'Não encontrado'})
        esc = p[0]
        if esc == 'login':
            return self._send(*APP.login(body, self.client_address[0]))
        if esc == 'logout':
            token = (self.headers.get('Authorization') or '').replace('Bearer ', '')
            SESSIONS.pop(token, None)
            return self._send(200, {'ok': True})
        usuario = self._usuario()
        if not usuario:
            return self._send(401, {'erro': 'Não autenticado'})

        if esc == 'produtos':
            if not permitido(usuario['perfil'], 'produtos'): return self._send(403, {'erro': 'Sem permissão'})
            if len(p) > 1:
                APP.crud_update('produtos', int(p[1]), body, ['nome', 'preco', 'custo', 'estoque', 'minimo', 'categoria', 'codigo_barras', 'icms', 'imagem', 'ativo'])
            else:
                campos = ['nome', 'preco', 'custo', 'estoque', 'minimo', 'categoria', 'codigo_barras', 'icms', 'imagem', 'ativo']
                APP.crud_insert('produtos', body, campos)
            return self._send(200, {'ok': True})
        if esc == 'produtos_del':
            if not permitido(usuario['perfil'], 'produtos'): return self._send(403, {'erro': 'Sem permissão'})
            APP.crud_delete('produtos', int(p[1])); return self._send(200, {'ok': True})
        if esc == 'estoque':
            if not permitido(usuario['perfil'], 'estoque'): return self._send(403, {'erro': 'Sem permissão'})
            conn = db.conectar()
            conn.execute('UPDATE produtos SET estoque = estoque + ? WHERE id=?', (int(body.get('delta') or 0), int(p[1])))
            conn.commit(); conn.close()
            return self._send(200, {'ok': True})
        if esc == 'clientes':
            campos = ['nome', 'telefone', 'endereco', 'pontos']
            if len(p) > 1:
                APP.crud_update('clientes', int(p[1]), body, campos)
            else:
                APP.crud_insert('clientes', body, campos)
            return self._send(200, {'ok': True})
        if esc == 'clientes_del':
            APP.crud_delete('clientes', int(p[1])); return self._send(200, {'ok': True})
        if esc == 'fornecedores':
            if not permitido(usuario['perfil'], 'fornecedores'): return self._send(403, {'erro': 'Sem permissão'})
            campos = ['nome', 'contato', 'telefone', 'email']
            if len(p) > 1:
                APP.crud_update('fornecedores', int(p[1]), body, campos)
            else:
                APP.crud_insert('fornecedores', body, campos)
            return self._send(200, {'ok': True})
        if esc == 'fornecedores_del':
            if not permitido(usuario['perfil'], 'fornecedores'): return self._send(403, {'erro': 'Sem permissão'})
            APP.crud_delete('fornecedores', int(p[1])); return self._send(200, {'ok': True})
        if esc == '2fa':
            if not usuario: return self._send(401, {'erro': 'Não autenticado'})
            if len(p) > 1 and p[1] == 'iniciar':
                segredo = totp_gerar_segredo()
                uri = ('otpauth://totp/Distribuidora%20do%20Batata:' + usuario['usuario'] +
                       '?secret=' + segredo + '&issuer=Distribuidora%20do%20Batata&digits=6&period=30')
                return self._send(200, {'segredo': segredo, 'uri': uri})
            if len(p) > 1 and p[1] == 'confirmar':
                segredo = body.get('segredo', '')
                if not segredo or not totp_verificar(segredo, body.get('codigo', '')):
                    return self._send(400, {'erro': 'Código inválido. Gere um novo QR Code e tente de novo.'})
                conn = db.conectar()
                conn.execute('UPDATE usuarios SET totp_secret=? WHERE id=?', (segredo, usuario['id']))
                conn.commit(); conn.close()
                db.registrar_auditoria(usuario['id'], usuario['usuario'], '2fa_ativado')
                return self._send(200, {'ok': True})
            if len(p) > 1 and p[1] == 'desativar':
                conn = db.conectar()
                u = APP.linha(conn, 'SELECT totp_secret FROM usuarios WHERE id=?', (usuario['id'],))
                if u and u['totp_secret'] and not totp_verificar(u['totp_secret'], body.get('codigo', '')):
                    conn.close(); return self._send(400, {'erro': 'Código inválido'})
                conn.execute('UPDATE usuarios SET totp_secret=? WHERE id=?', ('', usuario['id']))
                conn.commit(); conn.close()
                db.registrar_auditoria(usuario['id'], usuario['usuario'], '2fa_desativado')
                return self._send(200, {'ok': True})
            return self._send(404, {'erro': 'Não encontrado'})
        if esc == 'usuarios':
            if not permitido(usuario['perfil'], 'usuarios'): return self._send(403, {'erro': 'Sem permissão'})
            campos = ['usuario', 'senha', 'nome', 'perfil']
            if len(p) > 1:
                APP.crud_update('usuarios', int(p[1]), body, campos)
            else:
                APP.crud_insert('usuarios', body, campos)
            return self._send(200, {'ok': True})
        if esc == 'usuarios_del':
            if not permitido(usuario['perfil'], 'usuarios'): return self._send(403, {'erro': 'Sem permissão'})
            if int(p[1]) == usuario['id']: return self._send(400, {'erro': 'Não é possível excluir o próprio usuário'})
            APP.crud_delete('usuarios', int(p[1])); return self._send(200, {'ok': True})
        if esc == 'vendas':
            if not permitido(usuario['perfil'], 'vendas'): return self._send(403, {'erro': 'Sem permissão'})
            return self._send(*APP.nova_venda(body, usuario))
        if esc == 'caixa':
            if len(p) > 1 and p[1] == 'abrir':
                if not permitido(usuario['perfil'], 'caixa_abrir'): return self._send(403, {'erro': 'Sem permissão'})
                return self._send(*APP.abrir_caixa(body))
            if len(p) > 1 and p[1] == 'fechar':
                if not permitido(usuario['perfil'], 'caixa_abrir'): return self._send(403, {'erro': 'Sem permissão'})
                return self._send(*APP.fechar_caixa())
            if len(p) > 1 and p[1] == 'sangria':
                if not permitido(usuario['perfil'], 'caixa_abrir'): return self._send(403, {'erro': 'Sem permissão'})
                return self._send(*APP.sangria(body))
            if len(p) > 1 and p[1] == 'suprimento':
                if not permitido(usuario['perfil'], 'caixa_abrir'): return self._send(403, {'erro': 'Sem permissão'})
                return self._send(*APP.suprimento(body))
            return self._send(404, {'erro': 'Não encontrado'})
        if esc == 'movimentacoes':
            if not permitido(usuario['perfil'], 'caixa_abrir'): return self._send(403, {'erro': 'Sem permissão'})
            return self._send(*APP.nova_movimentacao(body))
        if esc == 'entregas':
            if not permitido(usuario['perfil'], 'entregas'): return self._send(403, {'erro': 'Sem permissão'})
            if len(p) > 1:
                campos = ['cliente', 'endereco', 'status', 'motorista']
                sets = ','.join(f'{c}=?' for c in campos if c in body)
                if sets:
                    conn = db.conectar()
                    conn.execute(f'UPDATE entregas SET {sets} WHERE id=?', [body[c] for c in campos if c in body] + [int(p[1])])
                    conn.commit(); conn.close()
            else:
                APP.crud_insert('entregas', body, ['cliente', 'endereco', 'status', 'motorista'])
            return self._send(200, {'ok': True})
        if esc == 'entregas_del':
            if not permitido(usuario['perfil'], 'entregas'): return self._send(403, {'erro': 'Sem permissão'})
            APP.crud_delete('entregas', int(p[1])); return self._send(200, {'ok': True})
        if esc == 'combos':
            if not permitido(usuario['perfil'], 'promocoes'): return self._send(403, {'erro': 'Sem permissão'})
            if len(p) > 1:
                APP.crud_update('combos', int(p[1]), body, ['nome', 'preco', 'ativo'])
            else:
                cid = APP.crud_insert('combos', body, ['nome', 'preco', 'ativo'])
                for it in body.get('itens', []):
                    conn = db.conectar()
                    conn.execute('INSERT INTO combo_itens (combo_id, produto_id, quantidade) VALUES (?,?,?)', (cid, it['produto_id'], it['quantidade']))
                    conn.commit(); conn.close()
            return self._send(200, {'ok': True})
        if esc == 'combos_del':
            if not permitido(usuario['perfil'], 'promocoes'): return self._send(403, {'erro': 'Sem permissão'})
            conn = db.conectar()
            conn.execute('DELETE FROM combo_itens WHERE combo_id=?', (int(p[1]),))
            conn.execute('DELETE FROM combos WHERE id=?', (int(p[1]),))
            conn.commit(); conn.close()
            return self._send(200, {'ok': True})
        if esc == 'mensagens':
            if not permitido(usuario['perfil'], 'whatsapp'): return self._send(403, {'erro': 'Sem permissão'})
            if len(p) > 1:
                APP.crud_update('mensagens', int(p[1]), body, ['nome', 'texto', 'ativo'])
            else:
                APP.crud_insert('mensagens', body, ['nome', 'texto', 'ativo'])
            return self._send(200, {'ok': True})
        if esc == 'mensagens_del':
            if not permitido(usuario['perfil'], 'whatsapp'): return self._send(403, {'erro': 'Sem permissão'})
            APP.crud_delete('mensagens', int(p[1])); return self._send(200, {'ok': True})
        if esc == 'notas':
            if not permitido(usuario['perfil'], 'vendas'): return self._send(403, {'erro': 'Sem permissão'})
            if len(p) > 1 and p[1] == 'emitir':
                return self._send(*APP.emitir_nota(int(body.get('venda_id') or 0), usuario))
            if len(p) > 1 and p[1] == 'enviar_sefaz':
                vid = int(body.get('venda_id') or 0)
                conn = db.conectar()
                nota = APP.linha(conn, 'SELECT * FROM notas_fiscais WHERE venda_id=? ORDER BY id DESC LIMIT 1', (vid,))
                conn.close()
                if not nota:
                    return self._send(400, {'erro': 'Emita a NFC-e localmente antes de transmitir'})
                try:
                    resposta = sefaz.emitir(nota['xml'])
                    return self._send(200, {'ok': True, 'sefaz': resposta})
                except Exception as e:
                    return self._send(400, {'erro': 'Transmissao Sefaz: ' + str(e)})
            return self._send(404, {'erro': 'Não encontrado'})
        if esc == 'config':
            if not permitido(usuario['perfil'], 'config'): return self._send(403, {'erro': 'Sem permissão'})
            return self._send(200, APP.set_config(body, usuario))
        if esc == 'dados' and len(p) > 1 and p[1] == 'exportar':
            if not permitido(usuario['perfil'], 'config'): return self._send(403, {'erro': 'Sem permissão'})
            return self._send(200, APP.exportar())
        if esc == 'dados' and len(p) > 1 and p[1] == 'importar':
            if not permitido(usuario['perfil'], 'config'): return self._send(403, {'erro': 'Sem permissão'})
            return self._send(200, APP.importar(body))
        if esc == 'dados' and len(p) > 1 and p[1] == 'resetar':
            if not permitido(usuario['perfil'], 'config'): return self._send(403, {'erro': 'Sem permissão'})
            return self._send(200, APP.resetar())
        if esc == 'dados' and len(p) > 1 and p[1] == 'backup':
            if not permitido(usuario['perfil'], 'config'): return self._send(403, {'erro': 'Sem permissão'})
            arq = db.backup()
            db.registrar_auditoria(usuario['id'], usuario['usuario'], 'backup', arq)
            return self._send(200, {'arquivo': arq, 'backups': db.listar_backups()})
        self._send(404, {'erro': 'Não encontrado'})


def _agendar_backup(intervalo=24 * 3600):
    """Backup automatico diario do banco (rotaciona dentro de db.backup)."""
    def rodar():
        try:
            db.backup()
        except Exception:  # noqa
            pass
        threading.Timer(intervalo, rodar).start()
    threading.Timer(intervalo, rodar).start()


def main():
    db.inicializar()
    _agendar_backup()
    server = ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
    cert = os.path.join(BASE, 'cert.pem')
    key = os.path.join(BASE, 'key.pem')
    proto = 'http'
    if os.path.isfile(cert) and os.path.isfile(key):
        import ssl
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert, key)
        server.socket = ctx.wrap_socket(server.socket, server_side=True)
        proto = 'https'
    print(f'Distribuidora do Batata rodando em {proto}://localhost:{PORT}')
    print('Pressione Ctrl+C para parar.')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\nEncerrando...')
        server.shutdown()


if __name__ == '__main__':
    main()
