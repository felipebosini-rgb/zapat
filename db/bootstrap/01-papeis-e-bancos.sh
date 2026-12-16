#!/bin/bash
# Executado uma unica vez pelo entrypoint da imagem postgres (volume vazio),
# como superusuario. Cria papeis e bancos. Senhas vem do ambiente; nunca do repositorio.
set -euo pipefail

: "${ZAPAT_OWNER_PASSWORD:?ZAPAT_OWNER_PASSWORD nao definida}"
: "${ZAPAT_APP_PASSWORD:?ZAPAT_APP_PASSWORD nao definida}"

# As senhas entram como variaveis do psql (:'nome' faz o quoting correto de literal)
# e o script vai por stdin, para nao aparecerem na lista de processos.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v owner_pw="$ZAPAT_OWNER_PASSWORD" -v app_pw="$ZAPAT_APP_PASSWORD" <<'SQL'
-- Dono do schema e das tabelas; roda as migracoes. Sem superpoderes.
CREATE ROLE zapat_owner LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE
  PASSWORD :'owner_pw';

-- Papel da aplicacao: nao e dono de nada nem membro de zapat_owner;
-- so recebe USAGE nos schemas e DML por tabela (nas migracoes).
CREATE ROLE zapat_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT
  PASSWORD :'app_pw';
ALTER ROLE zapat_app SET idle_in_transaction_session_timeout = '30s';

CREATE DATABASE zapat OWNER zapat_owner;
CREATE DATABASE zapat_teste OWNER zapat_owner;

-- Bancos de manutencao: ninguem alem de superusuarios conecta por heranca de PUBLIC.
REVOKE CONNECT ON DATABASE postgres, template1 FROM PUBLIC;
SQL

for banco in zapat zapat_teste; do
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$banco" \
    -v banco="$banco" <<'SQL'
-- Nada de acesso implicito: so os dois papeis conectam.
REVOKE ALL ON DATABASE :"banco" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"banco" TO zapat_owner, zapat_app;
-- Ninguem cria objetos em public por heranca de PUBLIC (USAGE para a app vem nas migracoes).
REVOKE ALL ON SCHEMA public FROM PUBLIC;
SQL
done
