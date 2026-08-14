# Distribuidora do Batata — imagem mínima (somente biblioteca padrão do Python)
FROM python:3.11-slim

WORKDIR /app

# Copia o código (sem build — é tudo stdlib)
COPY server.py db.py db_postgres.py distribuidora.db* ./
COPY static ./static
COPY requirements.txt ./

# Instala dependencias opcionais (psycopg2 para Postgres; inofensivo para SQLite)
RUN pip install --no-cache-dir -r requirements.txt

EXPOSE 8000

# Em produção, recomenda-se usar atrás de um proxy reverso (nginx) com HTTPS.
# O servidor escuta em 127.0.0.1:8000 dentro do container; o mapeamento de porta
# do Docker encaminha para o host.
CMD ["python", "server.py"]
