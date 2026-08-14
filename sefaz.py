# -*- coding: utf-8 -*-
"""Distribuidora do Batata - integracao NFC-e com a Sefaz (camada de envio).

AVISO: a emissao real na Sefaz exige:
  * Certificado digital A1 (arquivo .pfx) + senha
  * CNPJ da empresa (emitente) e dados de configuracao (razao social, etc.)
  * Biblioteca `cryptography` (pip install cryptography) para assinar o XML

O app ja gera a chave de acesso (44 d) e o XML estrutural em server.py
(App.emitir_nota). Este modulo e a "ponta" que assina e transmite o XML
para a Sefaz (homologacao ou producao). Sem certificado, nada e transmitido.

Uso:
  export SEFAZ_CERT=caminho.pfx
  export SEFAZ_CERT_SENHA=******
  export SEFAZ_AMBIENTE=homologacao   # ou 'producao'
"""
import os
import base64
import hashlib
import datetime
import urllib.request
import urllib.error
import ssl

try:
    from cryptography.hazmat.primitives.serialization import pkcs12, Encoding, PrivateFormat, BestAvailableEncryption
    from cryptography.hazmat.primitives.asymmetric import padding
    from cryptography.hazmat.primitives import hashes
    from cryptography import x509
    _CRYPTO_OK = True
except Exception:  # cryptography ausente
    _CRYPTO_OK = False


# Endpoints oficiais NFC-e (NFeAutorizacao4). Confira a URL vigente por UF.
SEFAZ_ENDPOINTS = {
    'homologacao': 'https://www.nfce.fazenda.gov.br/ws/services/NfeAutorizacao4',
    'producao': 'https://www.nfce.fazenda.gov.br/ws/services/NfeAutorizacao4',
}


def certificado_disponivel():
    return bool(os.environ.get('SEFAZ_CERT')) and _CRYPTO_OK


def carregar_certificado(caminho=None, senha=None):
    """Carrega um certificado A1 (.pfx) e retorna (cert_obj, key_obj)."""
    if not _CRYPTO_OK:
        raise RuntimeError('Biblioteca "cryptography" ausente. Instale com: pip install cryptography')
    caminho = caminho or os.environ.get('SEFAZ_CERT')
    senha = senha if senha is not None else os.environ.get('SEFAZ_CERT_SENHA', '')
    if not caminho or not os.path.isfile(caminho):
        raise RuntimeError('Certificado nao encontrado: ' + str(caminho))
    with open(caminho, 'rb') as f:
        pfx = f.read()
    # cryptography >= 42 retorna (private_key, certificate, [additional_certs])
    res = pkcs12.load_key_and_certificates(pfx, senha.encode('utf-8'))
    key, cert = res[0], res[1]
    if key is None or cert is None:
        raise RuntimeError('Nao foi possivel extrair chave/certificado do PFX.')
    return cert, key


def _canonicalizar(elem):
    """Canonicalizacao simplificada (exclusive c14n). Para producao, prefira lxml.c14n.

    Ordena atributos e remove espacos/declaracoes conforme exigido pela assinatura.
    """
    from xml.etree.ElementTree import tostring
    # Implementacao basica: re-serializa. Em producao, use lxml.etree.tostring(..., c14n=True).
    return tostring(elem, encoding='unicode', method='xml')


def assinar_xml(xml_str, cert, key):
    """Assina um XML NFC-e (enveloped signature, RSA-SHA1) e retorna o XML assinado.

    Observacao: a canonicalizacao usada aqui e simplificada. Em ambiente de producao,
    valide a assinatura contra o schema da Sefaz (recomenda-se lxml para c14n exclusivo).
    """
    import re
    from xml.etree.ElementTree import fromstring, tostring, SubElement, Element
    ns = 'http://www.w3.org/2000/09/xmldsig#'
    raiz = fromstring(xml_str.encode('utf-8'))
    # localiza o elemento a assinar (infNFe)
    inf = None
    for el in raiz.iter():
        if el.tag.endswith('infNFe'):
            inf = el
            break
    if inf is None:
        raise RuntimeError('Elemento infNFe nao encontrado para assinar.')
    inf_c14n = _canonicalizar(inf).encode('utf-8')
    digest = base64.b64encode(hashlib.sha1(inf_c14n).digest()).decode('ascii')

    # monta o no Signature
    sig = Element('{%(ns)s}Signature' % {'ns': ns})
    sig.set('xmlns:xsi', 'http://www.w3.org/2000/09/xmldsig#')
    signed_info = SubElement(sig, '{%s}SignedInfo' % ns)
    SubElement(signed_info, '{%s}CanonicalizationMethod' % ns).set('Algorithm', 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315')
    SubElement(signed_info, '{%s}SignatureMethod' % ns).set('Algorithm', 'http://www.w3.org/2000/09/xmldsig#rsa-sha1')
    ref = SubElement(signed_info, '{%s}Reference' % ns)
    ref.set('URI', '#' + inf.get('Id'))
    transforms = SubElement(ref, '{%s}Transforms' % ns)
    SubElement(transforms, '{%s}Transform' % ns).set('Algorithm', 'http://www.w3.org/2000/09/xmldsig#enveloped-signature')
    SubElement(transforms, '{%s}Transform' % ns).set('Algorithm', 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315')
    digest_method = SubElement(ref, '{%s}DigestMethod' % ns)
    digest_method.set('Algorithm', 'http://www.w3.org/2000/09/xmldsig#sha1')
    SubElement(ref, '{%s}DigestValue' % ns).text = digest
    # assina o SignedInfo
    signed_info_c14n = _canonicalizar(signed_info).encode('utf-8')
    assinatura = key.sign(signed_info_c14n, padding.PKCS1v15(), hashes.SHA1())
    SubElement(sig, '{%s}SignatureValue' % ns).text = base64.b64encode(assinatura).decode('ascii')
    key_info = SubElement(sig, '{%s}KeyInfo' % ns)
    x509data = SubElement(key_info, '{%s}X509Data' % ns)
    SubElement(x509data, '{%s}X509Certificate' % ns).text = base64.b64encode(cert.public_bytes(Encoding.PEM)).decode('ascii').replace('-----BEGIN CERTIFICATE-----\n', '').replace('-----END CERTIFICATE-----\n', '').replace('\n', '')
    # insere a assinatura como primeiro filho de infNFe? Sefaz exige dentro de NFe, apos infNFe
    raiz.append(sig)
    return tostring(raiz, encoding='unicode')


def enviar(ambiente, xml_assinado, cert, key):
    """Transmite o lote para a Sefaz e retorna o texto da resposta."""
    url = SEFAZ_ENDPOINTS.get(ambiente or os.environ.get('SEFAZ_AMBIENTE', 'homologacao'), SEFAZ_ENDPOINTS['homologacao'])
    soap = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/">'
        '<soapenv:Body><nfeAutorizacaoLote xmlns="http://www.portalfiscal.inf.br/nfe">'
        '<enviNFe versao="4.00"><idLote>1</idLote><indSinc>1</indSinc>'
        + xml_assinado +
        '</enviNFe></nfeAutorizacaoLote></soapenv:Body></soapenv:Envelope>'
    )
    ctx = ssl.create_default_context()
    ctx.load_cert_chain(certfile=_cert_pem_temp(cert), keyfile=_key_pem_temp(key))
    req = urllib.request.Request(url, data=soap.encode('utf-8'), headers={'Content-Type': 'text/xml; charset=utf-8'})
    try:
        with urllib.request.urlopen(req, context=ctx, timeout=30) as resp:
            return resp.read().decode('utf-8')
    except urllib.error.URLError as e:
        raise RuntimeError('Falha ao transmitir para a Sefaz: ' + str(e))


def _cert_pem_temp(cert):
    import tempfile
    p = tempfile.NamedTemporaryFile('wb', suffix='.pem', delete=False)
    p.write(cert.public_bytes(Encoding.PEM)); p.close()
    return p.name


def _key_pem_temp(key):
    import tempfile
    p = tempfile.NamedTemporaryFile('wb', suffix='.pem', delete=False)
    p.write(key.private_bytes(Encoding.PEM, PrivateFormat.PKCS8, BestAvailableEncryption(b'temp')))
    p.close()
    return p.name


def emitir(xml_estrutural, ambiente=None):
    """Orquestra: carrega cert, assina e transmite. Retorna a resposta da Sefaz.

    xml_estrutural: XML gerado por App._xml_nfce (ou similar) contendo o infNFe.
    """
    if not certificado_disponivel():
        raise RuntimeError('Sem certificado Sefaz configurado (SEFAZ_CERT/SEFAZ_CERT_SENHA). Nada foi transmitido.')
    cert, key = carregar_certificado()
    xml_assinado = assinar_xml(xml_estrutural, cert, key)
    return enviar(ambiente, xml_assinado, cert, key)
