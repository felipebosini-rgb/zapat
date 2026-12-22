-- migrate:up

-- Fatia 2.1c-1 (PR B, D34): app.empresas_para_avisos() passa a listar tambem a empresa cujo UNICO dono
-- esta desativado (conta de papel dono, ativa ou nao). Sem isso o aviso dessa empresa ficaria pendente
-- para sempre, e a tela diria "o sistema continua tentando", o que nao e verdade: a linha termina
-- falhou/destinatario_inativo (teste AV-25). Empresa so com funcionario continua fora. So troca o
-- corpo da funcao (CREATE OR REPLACE: mesmo nome, mesma assinatura, mesmo dono, mesmo search_path);
-- a migracao 20261230000001 nao muda. O REVOKE/GRANT e repetido aqui.

CREATE OR REPLACE FUNCTION app.empresas_para_avisos() RETURNS TABLE (empresa_id uuid)
  LANGUAGE sql SECURITY DEFINER STABLE
  SET search_path = pg_catalog
  AS $$
  SELECT DISTINCT c.empresa_id
    FROM plataforma.contas c
   WHERE c.papel = 'dono' AND c.empresa_id IS NOT NULL
   ORDER BY 1
$$;
REVOKE ALL ON FUNCTION app.empresas_para_avisos() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.empresas_para_avisos() TO zapat_app;

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao. Reverter e recriar o banco de
-- desenvolvimento.
