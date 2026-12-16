-- migrate:up

-- Modulo de varios funcionarios (login do profissional). Premissas, secao 14.
-- O profissional cuida da PROPRIA agenda: ve, marca, remarca e cancela so os horarios dele e cria
-- compromissos pessoais. Nao ve os colegas, nem a configuracao, nem o financeiro.
--   1. app.profissional_atual(): o profissional do contexto da transacao (NULL = sem escopo, o dono).
--   2. A politica isolamento_empresa das 4 tabelas da agenda e ESTREITADA no lugar (ALTER POLICY):
--      os testes de catalogo exigem uma unica politica FOR ALL com app.empresa_atual().
--   3. Cinto: com profissional no contexto, a configuracao recusa escrita (42501 so_dono).
--   4. plataforma.contas.profissional_id liga a conta de funcionario a um profissional.
--   5. A sessao passa a devolver profissional_id.
--   6. Funcoes do cofre: dono_da_sessao (interna), convidar_profissional, acesso_dos_profissionais
--      e alterar_acesso_profissional (interface), no mesmo padrao do schema plataforma.
-- Limite (docs/banco.md): app.profissional_id e variavel de transacao como app.empresa_id. Se uma
-- rota do profissional esquecer o escopo, o banco nao restringe. Mitigacoes: prefixo separado,
-- escopo vindo so da guarda, teste A/B em cada rota e o cinto.

-- ---------------------------------------------------------------------------------------------
-- 1. Profissional do contexto
-- ---------------------------------------------------------------------------------------------
-- Sem contexto (ou vazio) devolve NULL: e o dono, que ve a empresa inteira. UUID invalido da erro
-- (falha fechada). Definida por comEmpresa() quando recebe um escopo de profissional.
CREATE FUNCTION app.profissional_atual() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(pg_catalog.current_setting('app.profissional_id', true), '')::uuid $$;
REVOKE ALL ON FUNCTION app.profissional_atual() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.profissional_atual() TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- 2. Politica estreitada nas 4 tabelas da agenda (sem escopo, nada muda para o dono)
-- ---------------------------------------------------------------------------------------------
ALTER POLICY isolamento_empresa ON public.profissionais
  USING (empresa_id = (SELECT app.empresa_atual())
         AND ((SELECT app.profissional_atual()) IS NULL OR id = (SELECT app.profissional_atual())))
  WITH CHECK (empresa_id = (SELECT app.empresa_atual())
         AND ((SELECT app.profissional_atual()) IS NULL OR id = (SELECT app.profissional_atual())));

ALTER POLICY isolamento_empresa ON public.profissionais_servicos
  USING (empresa_id = (SELECT app.empresa_atual())
         AND ((SELECT app.profissional_atual()) IS NULL
              OR profissional_id = (SELECT app.profissional_atual())))
  WITH CHECK (empresa_id = (SELECT app.empresa_atual())
         AND ((SELECT app.profissional_atual()) IS NULL
              OR profissional_id = (SELECT app.profissional_atual())));

ALTER POLICY isolamento_empresa ON public.agendamentos
  USING (empresa_id = (SELECT app.empresa_atual())
         AND ((SELECT app.profissional_atual()) IS NULL
              OR profissional_id = (SELECT app.profissional_atual())))
  WITH CHECK (empresa_id = (SELECT app.empresa_atual())
         AND ((SELECT app.profissional_atual()) IS NULL
              OR profissional_id = (SELECT app.profissional_atual())));

ALTER POLICY isolamento_empresa ON public.bloqueios
  USING (empresa_id = (SELECT app.empresa_atual())
         AND ((SELECT app.profissional_atual()) IS NULL
              OR profissional_id = (SELECT app.profissional_atual())))
  WITH CHECK (empresa_id = (SELECT app.empresa_atual())
         AND ((SELECT app.profissional_atual()) IS NULL
              OR profissional_id = (SELECT app.profissional_atual())));

-- ---------------------------------------------------------------------------------------------
-- 3. Cinto: configuracao so com o dono
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.recusar_com_profissional() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF nullif(pg_catalog.current_setting('app.profissional_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'so_dono' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.recusar_com_profissional() FROM PUBLIC;

CREATE TRIGGER profissionais_0_recusar_profissional
  BEFORE INSERT OR UPDATE OR DELETE ON public.profissionais
  FOR EACH ROW EXECUTE FUNCTION app.recusar_com_profissional();
CREATE TRIGGER profissionais_servicos_0_recusar_profissional
  BEFORE INSERT OR UPDATE OR DELETE ON public.profissionais_servicos
  FOR EACH ROW EXECUTE FUNCTION app.recusar_com_profissional();
CREATE TRIGGER servicos_0_recusar_profissional
  BEFORE INSERT OR UPDATE OR DELETE ON public.servicos
  FOR EACH ROW EXECUTE FUNCTION app.recusar_com_profissional();
CREATE TRIGGER horarios_funcionamento_0_recusar_profissional
  BEFORE INSERT OR UPDATE OR DELETE ON public.horarios_funcionamento
  FOR EACH ROW EXECUTE FUNCTION app.recusar_com_profissional();
CREATE TRIGGER empresas_0_recusar_profissional
  BEFORE UPDATE ON public.empresas
  FOR EACH ROW EXECUTE FUNCTION app.recusar_com_profissional();

-- ---------------------------------------------------------------------------------------------
-- 4. Vinculo da conta com o profissional
-- ---------------------------------------------------------------------------------------------
ALTER TABLE plataforma.contas ADD COLUMN profissional_id uuid;
-- Um profissional tem no maximo uma conta.
ALTER TABLE plataforma.contas ADD CONSTRAINT contas_profissional_key UNIQUE (profissional_id);
-- So funcionario se liga a profissional.
ALTER TABLE plataforma.contas ADD CONSTRAINT contas_profissional_so_funcionario
  CHECK (profissional_id IS NULL OR papel = 'funcionario');
-- FK composta: o profissional e da mesma empresa da conta (nunca de outra).
ALTER TABLE plataforma.contas ADD CONSTRAINT contas_profissional_fk
  FOREIGN KEY (empresa_id, profissional_id) REFERENCES public.profissionais (empresa_id, id);

-- Contagem dos convites por empresa (10 por hora e 30 por dia) sem varrer os eventos.
CREATE INDEX eventos_acesso_convite_idx ON plataforma.eventos_acesso (empresa_id, momento)
  WHERE tipo = 'convite_profissional';

-- ---------------------------------------------------------------------------------------------
-- 5. A sessao devolve o profissional da conta (coluna final)
-- ---------------------------------------------------------------------------------------------
DROP FUNCTION plataforma.sessao_por_token(bytea);
DROP FUNCTION plataforma.sessao_valida(bytea);

CREATE FUNCTION plataforma.sessao_valida(p_token_hash bytea)
  RETURNS TABLE (
    sessao_id uuid, conta_id uuid, email text, nome text, papel text, empresa_id uuid,
    empresa_atuacao_id uuid, criada_em timestamptz, ultimo_uso_em timestamptz,
    expira_em timestamptz, profissional_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
    SELECT s.id, c.id, c.email, c.nome, c.papel, c.empresa_id, s.empresa_atuacao_id,
           s.criada_em, s.ultimo_uso_em, s.expira_em, c.profissional_id
      FROM plataforma.sessoes s
      JOIN plataforma.contas c ON c.id = s.conta_id
      CROSS JOIN LATERAL plataforma.limites_sessao(c.papel) l
     WHERE s.token_hash = p_token_hash
       AND s.revogada_em IS NULL
       AND c.ativo
       AND now() < s.expira_em
       AND now() < s.ultimo_uso_em + l.ocioso
  $$;

CREATE FUNCTION plataforma.sessao_por_token(p_token_hash bytea)
  RETURNS TABLE (
    sessao_id uuid, conta_id uuid, email text, nome text, papel text, empresa_id uuid,
    empresa_atuacao_id uuid, criada_em timestamptz, expira_em timestamptz, profissional_id uuid)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
#variable_conflict use_column
DECLARE
  v record;
BEGIN
  SELECT * INTO v FROM plataforma.sessao_valida(p_token_hash);
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF v.ultimo_uso_em < now() - interval '5 minutes' THEN
    UPDATE plataforma.sessoes s SET ultimo_uso_em = now() WHERE s.id = v.sessao_id;
  END IF;
  RETURN QUERY SELECT v.sessao_id, v.conta_id, v.email, v.nome, v.papel, v.empresa_id,
                      v.empresa_atuacao_id, v.criada_em, v.expira_em, v.profissional_id;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. Interna: o dono da sessao
-- ---------------------------------------------------------------------------------------------
-- Exige sessao valida de DONO (conta ativa, papel dono). Devolve a conta e a empresa. Administrador
-- (atuando ou nao), funcionario, sessao revogada ou inexistente: 42501. So o dono convida.
CREATE FUNCTION plataforma.dono_da_sessao(p_sessao_hash bytea, OUT conta_id uuid, OUT empresa_id uuid)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
#variable_conflict use_column
DECLARE
  v record;
BEGIN
  SELECT sv.conta_id AS conta, sv.empresa_id AS empresa INTO v
    FROM plataforma.sessao_valida(p_sessao_hash) sv
   WHERE sv.papel = 'dono';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'sem_permissao' USING ERRCODE = '42501';
  END IF;
  conta_id := v.conta;
  empresa_id := v.empresa;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- 7. Interface: convite e acesso dos profissionais (so o dono)
-- ---------------------------------------------------------------------------------------------

-- Convida o profissional para o painel. Devolve (conta_id, situacao):
--   'convidada': conta nova de funcionario, sem senha, ligada ao profissional, com o token do link
--                de "definir senha" (30 minutos, uso unico; o token chega so como HASH);
--   'ligada':    o e-mail ja e de um funcionario ATIVO da mesma empresa e ainda sem vinculo: so liga
--                (sem token novo);
--   'email_em_uso': o e-mail ja e de outra conta (outra empresa, dono, inativa ou ja ligada). Sem
--                erro: grava o evento 'recusada' (conta no limite) e devolve conta_id NULL.
-- Regras: sessao de dono conferida no banco (42501); e-mail valido (22023, e o CHECK da tabela);
-- trava de advisory por empresa (os convites da empresa se enfileiram); no maximo 10 por hora e 30
-- por dia por empresa, contados em eventos_acesso (54000 limite_convites); so profissional ATIVO da
-- empresa do dono (P0002 profissional_inexistente, 55000 profissional_inativo); um profissional
-- tem so uma conta (23505 profissional_ja_tem_conta); e-mail de outra conta: situacao
-- 'email_em_uso' (sem erro, para a tentativa contar no limite). Os eventos guardam ids, nunca o e-mail.
-- public.profissionais tem FORCE RLS: a funcao define a empresa do dono e tira o escopo de
-- profissional so durante a leitura e RESTAURA os dois valores antes de sair (padrao C4).
CREATE FUNCTION plataforma.convidar_profissional(
  p_sessao_hash bytea, p_profissional_id uuid, p_email text, p_convite_token_hash bytea)
  RETURNS TABLE (conta_id uuid, situacao text)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
#variable_conflict use_column
DECLARE
  v_dono record;
  v_email text := pg_catalog.lower(pg_catalog.btrim(p_email));
  v_emp_antes text := coalesce(pg_catalog.current_setting('app.empresa_id', true), '');
  v_prof_antes text := coalesce(pg_catalog.current_setting('app.profissional_id', true), '');
  v_existe boolean;
  v_ativo boolean;
  v_nome text;
  v_conta plataforma.contas;
  v_id uuid;
BEGIN
  SELECT d.conta_id, d.empresa_id INTO v_dono FROM plataforma.dono_da_sessao(p_sessao_hash) d;

  IF v_email IS NULL OR v_email NOT LIKE '_%@_%' OR pg_catalog.length(v_email) > 254 THEN
    RAISE EXCEPTION 'email_invalido' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('zapat:convite:empresa:' || v_dono.empresa_id::text, 0));
  IF (SELECT pg_catalog.count(*) FROM plataforma.eventos_acesso e
       WHERE e.tipo = 'convite_profissional' AND e.empresa_id = v_dono.empresa_id
         AND e.momento > pg_catalog.now() - interval '1 hour') >= 10
     OR (SELECT pg_catalog.count(*) FROM plataforma.eventos_acesso e
          WHERE e.tipo = 'convite_profissional' AND e.empresa_id = v_dono.empresa_id
            AND e.momento > pg_catalog.now() - interval '1 day') >= 30 THEN
    RAISE EXCEPTION 'limite_convites' USING ERRCODE = '54000';
  END IF;

  PERFORM pg_catalog.set_config('app.empresa_id', v_dono.empresa_id::text, true);
  PERFORM pg_catalog.set_config('app.profissional_id', '', true);
  SELECT p.ativo, p.nome INTO v_ativo, v_nome
    FROM public.profissionais p
   WHERE p.empresa_id = v_dono.empresa_id AND p.id = p_profissional_id;
  v_existe := FOUND;
  PERFORM pg_catalog.set_config('app.empresa_id', v_emp_antes, true);
  PERFORM pg_catalog.set_config('app.profissional_id', v_prof_antes, true);

  IF NOT v_existe THEN
    RAISE EXCEPTION 'profissional_inexistente' USING ERRCODE = 'P0002';
  END IF;
  IF NOT v_ativo THEN
    RAISE EXCEPTION 'profissional_inativo' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT 1 FROM plataforma.contas c WHERE c.profissional_id = p_profissional_id) THEN
    RAISE EXCEPTION 'profissional_ja_tem_conta'
      USING ERRCODE = '23505', CONSTRAINT = 'contas_profissional_key';
  END IF;

  SELECT * INTO v_conta FROM plataforma.contas c WHERE c.email = v_email FOR UPDATE;
  IF FOUND THEN
    -- Ramo "ligar": funcionario ativo desta empresa, ainda sem vinculo.
    IF v_conta.empresa_id = v_dono.empresa_id AND v_conta.papel = 'funcionario'
       AND v_conta.ativo AND v_conta.profissional_id IS NULL THEN
      UPDATE plataforma.contas c
         SET profissional_id = p_profissional_id, atualizado_em = pg_catalog.now()
       WHERE c.id = v_conta.id;
      INSERT INTO plataforma.eventos_acesso (tipo, conta_id, empresa_id, detalhe)
        VALUES ('convite_profissional', v_dono.conta_id, v_dono.empresa_id,
                pg_catalog.jsonb_build_object('conta_id', v_conta.id,
                  'profissional_id', p_profissional_id, 'situacao', 'ligada'));
      RETURN QUERY SELECT v_conta.id, 'ligada'::text;
      RETURN;
    END IF;
    -- E-mail de outra empresa, de dono, inativo ou ja ligado: NAO levanta erro (o RAISE desfaria o
    -- evento e a tentativa nao contaria no limite, abrindo enumeracao de e-mails sem teto).
    -- Grava o evento recusado (so ids, nunca o e-mail) e devolve 'email_em_uso'.
    INSERT INTO plataforma.eventos_acesso (tipo, conta_id, empresa_id, detalhe)
      VALUES ('convite_profissional', v_dono.conta_id, v_dono.empresa_id,
              pg_catalog.jsonb_build_object('profissional_id', p_profissional_id,
                'situacao', 'recusada'));
    RETURN QUERY SELECT NULL::uuid, 'email_em_uso'::text;
    RETURN;
  END IF;

  IF p_convite_token_hash IS NULL THEN
    RAISE EXCEPTION 'token_obrigatorio' USING ERRCODE = '22023';
  END IF;
  INSERT INTO plataforma.contas (email, nome, papel, empresa_id, profissional_id)
    VALUES (v_email, v_nome, 'funcionario', v_dono.empresa_id, p_profissional_id)
    RETURNING id INTO v_id;
  INSERT INTO plataforma.tokens_redefinicao (conta_id, token_hash, expira_em)
    VALUES (v_id, p_convite_token_hash, pg_catalog.now() + interval '30 minutes');
  INSERT INTO plataforma.eventos_acesso (tipo, conta_id, empresa_id, detalhe)
    VALUES ('convite_profissional', v_dono.conta_id, v_dono.empresa_id,
            pg_catalog.jsonb_build_object('conta_id', v_id,
              'profissional_id', p_profissional_id, 'situacao', 'convidada'));
  INSERT INTO plataforma.eventos_acesso (tipo, conta_id, detalhe)
    VALUES ('redefinicao_pedida', v_id, pg_catalog.jsonb_build_object('origem', 'convite'));
  RETURN QUERY SELECT v_id, 'convidada'::text;
END
$$;

-- Quem tem acesso ao painel entre os profissionais da empresa do dono: so os que TEM conta ligada.
-- situacao: suspenso (conta inativa), convite_pendente (sem senha ainda) ou ativo.
CREATE FUNCTION plataforma.acesso_dos_profissionais(p_sessao_hash bytea)
  RETURNS TABLE (profissional_id uuid, email text, situacao text)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
#variable_conflict use_column
DECLARE
  v_empresa uuid;
BEGIN
  SELECT d.empresa_id INTO v_empresa FROM plataforma.dono_da_sessao(p_sessao_hash) d;
  RETURN QUERY
    SELECT c.profissional_id, c.email,
           CASE WHEN NOT c.ativo THEN 'suspenso'
                WHEN c.senha_hash IS NULL THEN 'convite_pendente'
                ELSE 'ativo' END
      FROM plataforma.contas c
     WHERE c.empresa_id = v_empresa AND c.profissional_id IS NOT NULL
     ORDER BY c.email;
END
$$;

-- Tira (p_ativo = false) ou devolve (true) o acesso ao painel. Tirar: conta inativa, sessoes
-- revogadas e tokens de link invalidados. Devolver: so reativa a conta; as sessoes antigas
-- continuam mortas. O vinculo permanece. false = o profissional nao tem conta nesta empresa.
CREATE FUNCTION plataforma.alterar_acesso_profissional(
  p_sessao_hash bytea, p_profissional_id uuid, p_ativo boolean) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
#variable_conflict use_column
DECLARE
  v_dono record;
  v_conta uuid;
BEGIN
  SELECT d.conta_id, d.empresa_id INTO v_dono FROM plataforma.dono_da_sessao(p_sessao_hash) d;
  IF p_ativo IS NULL THEN
    RAISE EXCEPTION 'ativo_obrigatorio' USING ERRCODE = '22023';
  END IF;
  SELECT c.id INTO v_conta
    FROM plataforma.contas c
   WHERE c.profissional_id = p_profissional_id AND c.empresa_id = v_dono.empresa_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  UPDATE plataforma.contas c SET ativo = p_ativo, atualizado_em = pg_catalog.now()
   WHERE c.id = v_conta;
  IF NOT p_ativo THEN
    UPDATE plataforma.sessoes s SET revogada_em = pg_catalog.now()
     WHERE s.conta_id = v_conta AND s.revogada_em IS NULL;
    UPDATE plataforma.tokens_redefinicao t SET invalidado_em = pg_catalog.now()
     WHERE t.conta_id = v_conta AND t.usado_em IS NULL AND t.invalidado_em IS NULL;
  END IF;
  INSERT INTO plataforma.eventos_acesso (tipo, conta_id, empresa_id, detalhe)
    VALUES (CASE WHEN p_ativo THEN 'acesso_profissional_devolvido'
                 ELSE 'acesso_profissional_tirado' END,
            v_dono.conta_id, v_dono.empresa_id,
            pg_catalog.jsonb_build_object('conta_id', v_conta, 'profissional_id', p_profissional_id));
  RETURN true;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Privilegios: PUBLIC fora de tudo; EXECUTE so nas funcoes de interface.
-- ---------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION
  plataforma.sessao_valida(bytea),
  plataforma.sessao_por_token(bytea),
  plataforma.dono_da_sessao(bytea),
  plataforma.convidar_profissional(bytea, uuid, text, bytea),
  plataforma.acesso_dos_profissionais(bytea),
  plataforma.alterar_acesso_profissional(bytea, uuid, boolean)
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  plataforma.sessao_por_token(bytea),
  plataforma.convidar_profissional(bytea, uuid, text, bytea),
  plataforma.acesso_dos_profissionais(bytea),
  plataforma.alterar_acesso_profissional(bytea, uuid, boolean)
  TO zapat_app;

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao.
