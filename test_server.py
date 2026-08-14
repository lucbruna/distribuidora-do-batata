#!/usr/bin/env python3
"""Smoke test do backend da Distribuidora do Batata (apenas biblioteca padrão).

Inicia o servidor em uma porta de teste e valida os pontos críticos de
segurança e as novas funcionalidades (PIX, NFC-e, PWA, offline).
"""
import json
import os
import base64
import struct
import hmac
import hashlib
import threading
import time
import urllib.error
import urllib.request
import sys

import db
import server

PORTA = 8099
server.PORT = PORTA
URL = f'http://127.0.0.1:{PORTA}'

falhas = []


def req(method, path, token=None, body=None):
    data = json.dumps(body).encode('utf-8') if body is not None else None
    r = urllib.request.Request(URL + path, data=data, method=method)
    if token:
        r.add_header('Authorization', 'Bearer ' + token)
    if data is not None:
        r.add_header('Content-Type', 'application/json')
    try:
        with urllib.request.urlopen(r, timeout=5) as resp:
            return resp.status, resp.read().decode('utf-8')
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode('utf-8')


def ok(nome, cond):
    print(('PASS' if cond else 'FAIL') + ' - ' + nome)
    if not cond:
        falhas.append(nome)


def main():
    # 1) hashing de senha (pbkdf2)
    h = db.hash_senha('admin')
    ok('senha armazenada com hash (pbkdf2, contem salt)', ':' in h and not h.startswith('admin'))
    ok('verificar_senha confere', db.verificar_senha('admin', h))

    # 2) sobe o servidor em thread
    threading.Thread(target=server.main, daemon=True).start()
    for _ in range(50):
        try:
            req('GET', '/')
            break
        except Exception:
            time.sleep(0.1)

    # 3) login
    st, body = req('POST', '/api/login', body={'usuario': 'admin', 'senha': 'admin'})
    ok('login retorna 200', st == 200)
    token = (json.loads(body).get('token') or '') if st == 200 else ''
    ok('login retorna token', bool(token))

    # 4) /api/usuarios nao vaza senha
    st, body = req('GET', '/api/usuarios', token=token)
    ok('/api/usuarios 200', st == 200)
    if st == 200:
        usus = json.loads(body).get('usuarios', [])
        ok('/api/usuarios nao expoe campo "senha"', all('senha' not in u for u in usus))

    # 5) /api/config exige autenticacao, mas e liberado para qualquer perfil (nao so admin)
    st, _ = req('GET', '/api/config')
    ok('/api/config exige token (401 sem token)', st == 401)
    st_code, st_body = req('POST', '/api/login', body={'usuario': 'vendedor', 'senha': 'vendedor'})
    tok_v = json.loads(st_body).get('token') if st_code == 200 else ''
    st, _ = req('GET', '/api/config', token=tok_v)
    ok('/api/config liberado para vendedor (200, nao 403)', st == 200)

    # 6) /api/notas existe
    st, _ = req('GET', '/api/notas', token=token)
    ok('/api/notas 200', st == 200)

    # 7) app.js servido e contem PIX
    st, body = req('GET', '/static/app.js')
    ok('/static/app.js 200', st == 200)
    ok('app.js contem gerarPixEMV (PIX)', 'gerarPixEMV' in body)

    # 8) path traversal bloqueado
    st, _ = req('GET', '/static/../server.py')
    ok('path traversal retorna 404', st == 404)

    # 9) sw.js e manifest servidos da raiz
    st, _ = req('GET', '/sw.js')
    ok('/sw.js 200', st == 200)
    st, _ = req('GET', '/manifest.webmanifest')
    ok('/manifest.webmanifest 200', st == 200)

    # 10) preco e calculado no servidor (ignora preco enviado pelo cliente) + NFC-e
    _, corpo = req('GET', '/api/produtos', token=token)
    prods = json.loads(corpo).get('produtos', [])
    v = None
    if prods:
        p = prods[0]
        # cliente tenta fraudar o preco para 0.01
        st, corpo = req('POST', '/api/vendas', token=token,
                        body={'itens': [{'produto_id': p['id'], 'quantidade': 2, 'preco': 0.01}],
                              'tipo': 'Varejo', 'pagamento': 'PIX', 'desconto': 0,
                              'cliente_nome': 'Teste'})
        ok('venda criada 200', st == 200)
        if st == 200:
            v = json.loads(corpo)['venda']
            esperado = round(p['preco'] * 2, 2)
            ok('preco ignorado do cliente (servidor calcula)', abs(v['total'] - esperado) < 0.02)
            # emite NFC-e
            st, corpo = req('POST', '/api/notas/emitir', token=token, body={'venda_id': v['id']})
            ok('NFC-e emitida 200', st == 200)
            if st == 200:
                nota = json.loads(corpo).get('nota', {})
                ok('NFC-e retorna chave', bool(nota.get('chave')))
                ok('NFC-e retorna XML', '<infNFe' in (nota.get('xml') or ''))
    else:
        ok('produtos semeados para teste de venda', False)

    # 11) backup automatico do banco (on-demand)
    st, corpo = req('POST', '/api/dados/backup', token=token)
    ok('backup do banco 200', st == 200)
    if st == 200:
        arq = json.loads(corpo).get('arquivo', '')
        ok('backup gerou arquivo .db', arq.endswith('.db') and os.path.isfile(arq))

    # 12) 2FA (TOTP) - ativar, exigir no login, desativar
    def totp(segredo, tempo=None, digitos=6, passo=30):
        segredo = segredo.upper().replace(' ', '')
        chave = base64.b32decode(segredo + '=' * ((8 - len(segredo) % 8) % 8))
        tempo = int(time.time()) if tempo is None else tempo
        contador = tempo // passo
        h = hmac.new(chave, struct.pack('>Q', contador), hashlib.sha1).digest()
        offset = h[-1] & 0x0F
        binario = struct.unpack('>I', h[offset:offset + 4])[0] & 0x7FFFFFFF
        return str(binario % (10 ** digitos)).zfill(digitos)

    st, corpo = req('POST', '/api/2fa/iniciar', token=token)
    ok('2fa iniciar 200', st == 200)
    segredo = json.loads(corpo).get('segredo', '') if st == 200 else ''
    if segredo:
        codigo = totp(segredo)
        st, _ = req('POST', '/api/2fa/confirmar', token=token, body={'segredo': segredo, 'codigo': codigo})
        ok('2fa confirmar com codigo valido 200', st == 200)
        # login sem codigo deve exigir 2fa
        st, corpo = req('POST', '/api/login', body={'usuario': 'admin', 'senha': 'admin'})
        ok('login sem 2fa retorna 401 precisa_2fa', st == 401 and json.loads(corpo).get('precisa_2fa') is True)
        # login com codigo valido
        st, _ = req('POST', '/api/login', body={'usuario': 'admin', 'senha': 'admin', 'codigo_2fa': totp(segredo)})
        ok('login com 2fa valido 200', st == 200)
        # desativar
        st, corpo = req('POST', '/api/2fa/desativar', token=token, body={'codigo': totp(segredo)})
        ok('2fa desativar 200', st == 200)
        st, _ = req('POST', '/api/login', body={'usuario': 'admin', 'senha': 'admin'})
        ok('apos desativar login sem codigo 200', st == 200)

    # 13) trilha de auditoria (admin)
    st, corpo = req('GET', '/api/auditoria', token=token)
    ok('auditoria 200', st == 200)
    if st == 200:
        ok('auditoria retorna registros', len(json.loads(corpo).get('auditoria', [])) > 0)

    # 14) endpoint Sefaz sem certificado configurado retorna erro claro (nao quebra)
    if v:
        st, corpo = req('POST', '/api/notas/enviar_sefaz', token=token, body={'venda_id': v['id']})
        ok('enviar_sefaz sem cert retorna 400', st == 400)

    print()
    if falhas:
        print(f'{len(falhas)} falha(s): ' + ', '.join(falhas))
        sys.exit(1)
    print('Todos os testes passaram.')


if __name__ == '__main__':
    main()
