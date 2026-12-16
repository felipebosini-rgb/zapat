-- migrate:up

-- Fatia 1.3b: link publico de horarios. Uma requisicao SEM sessao precisa achar a empresa pelo
-- codigo do link, antes de saber qual e a empresa. Por isso a tabela mora no schema "plataforma"
-- (fora da RLS por empresa, no mesmo padrao do login) e o app nao tem NENHUM privilegio nela: so
-- chama as funcoes SECURITY DEFINER estreitas abaixo (regras 1 a 6 de docs/banco.md; o teste C2 de
-- test/plataforma-catalogo.test.ts confere o catalogo). Daqui em diante, tudo roda em
-- comEmpresa(empresa_id) com a RLS normal.
--
-- D1: o codigo fica em CLARO, numa tabela que o app nao le: o endereco e feito para ser publicado e
--     so com ele em claro o dono pode copiar de novo.
-- D2: religar volta o MESMO codigo; so gerar_link troca.

CREATE TABLE plataforma.links_agendamento (
  -- Um link por empresa.
  empresa_id uuid PRIMARY KEY REFERENCES public.empresas (id),
  -- 16 bytes aleatorios em base64url sem preenchimento (128 bits = 22 caracteres), gerados no Node.
  codigo text NOT NULL,
  ativo boolean NOT NULL DEFAULT true,
  mostrar_precos boolean NOT NULL DEFAULT false,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT links_agendamento_codigo_key UNIQUE (codigo),
  CONSTRAINT links_agendamento_codigo_formato CHECK (codigo ~ '^[A-Za-z0-9_-]{22}$')
);
-- Sem GRANT para zapat_app nem para PUBLIC (teste C2a).

-- ---------------------------------------------------------------------------------------------
-- Funcao interna (sem EXECUTE para zapat_app)
-- ---------------------------------------------------------------------------------------------

-- Quem pode mexer no link: dono da empresa (a empresa dele) ou administrador Axiordos atuando
-- numa empresa (empresa_atuacao_id). Funcionario, sessao invalida e administrador sem atuacao: 42501.
-- Devolve a conta (o ator da auditoria) e a empresa.
CREATE FUNCTION plataforma.gestor_da_sessao(
  p_sessao_hash bytea, OUT o_conta uuid, OUT o_empresa uuid)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  SELECT sv.conta_id,
         CASE sv.papel
           WHEN 'dono' THEN sv.empresa_id
           WHEN 'admin_axiordos' THEN sv.empresa_atuacao_id
         END
    INTO o_conta, o_empresa
    FROM plataforma.sessao_valida(p_sessao_hash) sv;
  IF o_conta IS NULL OR o_empresa IS NULL THEN
    RAISE EXCEPTION 'sem_permissao' USING ERRCODE = '42501';
  END IF;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Funcoes de interface (EXECUTE para zapat_app)
-- ---------------------------------------------------------------------------------------------

-- Rota publica: o codigo do link leva a no maximo (empresa_id, mostrar_precos). 1 linha so se o
-- codigo existe, o link esta ativo E a empresa esta ativa. Inexistente, desligado, empresa inativa
-- e codigo antigo (trocado por gerar_link) seguem o MESMO caminho de comandos: procura, guarda o
-- contexto, define o contexto com o id achado (ou um UUID nulo fixo), le empresas.ativo, restaura.
-- public.empresas tem FORCE RLS, por isso o contexto; ele e restaurado antes de sair (regra 5).
CREATE FUNCTION plataforma.empresa_do_link(p_codigo text)
  RETURNS TABLE (empresa_id uuid, mostrar_precos boolean)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
#variable_conflict use_column
DECLARE
  v_antes text := coalesce(pg_catalog.current_setting('app.empresa_id', true), '');
  v_emp uuid;
  v_precos boolean;
  v_ativa boolean;
BEGIN
  SELECT l.empresa_id, l.mostrar_precos INTO v_emp, v_precos
    FROM plataforma.links_agendamento l
   WHERE l.codigo = p_codigo AND l.ativo;
  PERFORM pg_catalog.set_config(
    'app.empresa_id',
    coalesce(v_emp, '00000000-0000-0000-0000-000000000000'::uuid)::text, true);
  SELECT e.ativo INTO v_ativa
    FROM public.empresas e
   WHERE e.id = coalesce(v_emp, '00000000-0000-0000-0000-000000000000'::uuid);
  PERFORM pg_catalog.set_config('app.empresa_id', v_antes, true);
  IF coalesce(v_ativa, false) THEN
    RETURN QUERY SELECT v_emp, v_precos;
  END IF;
END
$$;

-- Painel: o link da empresa do gestor (codigo em claro). Nenhuma linha = ainda nao ha link.
CREATE FUNCTION plataforma.link_da_empresa(p_sessao_hash bytea)
  RETURNS TABLE (codigo text, ativo boolean, mostrar_precos boolean)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
#variable_conflict use_column
DECLARE
  v_emp uuid;
BEGIN
  SELECT g.o_empresa INTO v_emp FROM plataforma.gestor_da_sessao(p_sessao_hash) g;
  RETURN QUERY
    SELECT l.codigo, l.ativo, l.mostrar_precos
      FROM plataforma.links_agendamento l
     WHERE l.empresa_id = v_emp;
END
$$;

-- Painel: cria o link (ligado, sem precos) ou, se ja existe, TROCA o codigo (o antigo deixa de
-- valer na hora; ativo e mostrar_precos ficam como estavam). O codigo vem do Node (128 bits).
-- Auditoria em public.auditoria (ator = a conta da sessao); antes/depois = {ativo, mostrar_precos,
-- codigo_trocado}, SEM o codigo.
CREATE FUNCTION plataforma.gerar_link(p_sessao_hash bytea, p_codigo text)
  RETURNS TABLE (codigo text, ativo boolean, mostrar_precos boolean)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
#variable_conflict use_column
DECLARE
  v_antes text := coalesce(pg_catalog.current_setting('app.empresa_id', true), '');
  v_conta uuid;
  v_emp uuid;
  v_n integer;
  v_ativo boolean;
  v_precos boolean;
BEGIN
  SELECT g.o_conta, g.o_empresa INTO v_conta, v_emp FROM plataforma.gestor_da_sessao(p_sessao_hash) g;
  IF p_codigo IS NULL OR p_codigo !~ '^[A-Za-z0-9_-]{22}$' THEN
    RAISE EXCEPTION 'codigo_invalido' USING ERRCODE = '22023';
  END IF;
  INSERT INTO plataforma.links_agendamento (empresa_id, codigo) VALUES (v_emp, p_codigo)
    ON CONFLICT (empresa_id) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN
    v_ativo := true;
    v_precos := false;
    PERFORM pg_catalog.set_config('app.empresa_id', v_emp::text, true);
    INSERT INTO public.auditoria (empresa_id, ator_id, tabela, registro_id, acao, antes, depois)
      VALUES (v_emp, v_conta, 'links_agendamento', v_emp, 'inserir', NULL,
              pg_catalog.jsonb_build_object(
                'ativo', v_ativo, 'mostrar_precos', v_precos, 'codigo_trocado', true));
    PERFORM pg_catalog.set_config('app.empresa_id', v_antes, true);
  ELSE
    SELECT l.ativo, l.mostrar_precos INTO v_ativo, v_precos
      FROM plataforma.links_agendamento l WHERE l.empresa_id = v_emp FOR UPDATE;
    UPDATE plataforma.links_agendamento l SET codigo = p_codigo, atualizado_em = now()
     WHERE l.empresa_id = v_emp;
    PERFORM pg_catalog.set_config('app.empresa_id', v_emp::text, true);
    INSERT INTO public.auditoria (empresa_id, ator_id, tabela, registro_id, acao, antes, depois)
      VALUES (v_emp, v_conta, 'links_agendamento', v_emp, 'alterar',
              pg_catalog.jsonb_build_object(
                'ativo', v_ativo, 'mostrar_precos', v_precos, 'codigo_trocado', false),
              pg_catalog.jsonb_build_object(
                'ativo', v_ativo, 'mostrar_precos', v_precos, 'codigo_trocado', true));
    PERFORM pg_catalog.set_config('app.empresa_id', v_antes, true);
  END IF;
  RETURN QUERY SELECT p_codigo, v_ativo, v_precos;
END
$$;

-- Painel: liga ou desliga o link. O codigo NAO muda (D2: religar volta o mesmo endereco).
-- Sem link ainda: nenhuma linha. Salvar sem mudar nada nao gera linha de auditoria.
CREATE FUNCTION plataforma.definir_link_ativo(p_sessao_hash bytea, p_ativo boolean)
  RETURNS TABLE (codigo text, ativo boolean, mostrar_precos boolean)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
#variable_conflict use_column
DECLARE
  v_antes text := coalesce(pg_catalog.current_setting('app.empresa_id', true), '');
  v_conta uuid;
  v_emp uuid;
  v_codigo text;
  v_ativo boolean;
  v_precos boolean;
BEGIN
  SELECT g.o_conta, g.o_empresa INTO v_conta, v_emp FROM plataforma.gestor_da_sessao(p_sessao_hash) g;
  IF p_ativo IS NULL THEN
    RAISE EXCEPTION 'dado_invalido' USING ERRCODE = '22023';
  END IF;
  SELECT l.codigo, l.ativo, l.mostrar_precos INTO v_codigo, v_ativo, v_precos
    FROM plataforma.links_agendamento l WHERE l.empresa_id = v_emp FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF v_ativo <> p_ativo THEN
    UPDATE plataforma.links_agendamento l SET ativo = p_ativo, atualizado_em = now()
     WHERE l.empresa_id = v_emp;
    PERFORM pg_catalog.set_config('app.empresa_id', v_emp::text, true);
    INSERT INTO public.auditoria (empresa_id, ator_id, tabela, registro_id, acao, antes, depois)
      VALUES (v_emp, v_conta, 'links_agendamento', v_emp, 'alterar',
              pg_catalog.jsonb_build_object(
                'ativo', v_ativo, 'mostrar_precos', v_precos, 'codigo_trocado', false),
              pg_catalog.jsonb_build_object(
                'ativo', p_ativo, 'mostrar_precos', v_precos, 'codigo_trocado', false));
    PERFORM pg_catalog.set_config('app.empresa_id', v_antes, true);
  END IF;
  RETURN QUERY SELECT v_codigo, p_ativo, v_precos;
END
$$;

-- Painel: "mostrar precos no link". Mesmas regras de definir_link_ativo.
CREATE FUNCTION plataforma.definir_precos_link(p_sessao_hash bytea, p_mostrar boolean)
  RETURNS TABLE (codigo text, ativo boolean, mostrar_precos boolean)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
#variable_conflict use_column
DECLARE
  v_antes text := coalesce(pg_catalog.current_setting('app.empresa_id', true), '');
  v_conta uuid;
  v_emp uuid;
  v_codigo text;
  v_ativo boolean;
  v_precos boolean;
BEGIN
  SELECT g.o_conta, g.o_empresa INTO v_conta, v_emp FROM plataforma.gestor_da_sessao(p_sessao_hash) g;
  IF p_mostrar IS NULL THEN
    RAISE EXCEPTION 'dado_invalido' USING ERRCODE = '22023';
  END IF;
  SELECT l.codigo, l.ativo, l.mostrar_precos INTO v_codigo, v_ativo, v_precos
    FROM plataforma.links_agendamento l WHERE l.empresa_id = v_emp FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF v_precos <> p_mostrar THEN
    UPDATE plataforma.links_agendamento l SET mostrar_precos = p_mostrar, atualizado_em = now()
     WHERE l.empresa_id = v_emp;
    PERFORM pg_catalog.set_config('app.empresa_id', v_emp::text, true);
    INSERT INTO public.auditoria (empresa_id, ator_id, tabela, registro_id, acao, antes, depois)
      VALUES (v_emp, v_conta, 'links_agendamento', v_emp, 'alterar',
              pg_catalog.jsonb_build_object(
                'ativo', v_ativo, 'mostrar_precos', v_precos, 'codigo_trocado', false),
              pg_catalog.jsonb_build_object(
                'ativo', v_ativo, 'mostrar_precos', p_mostrar, 'codigo_trocado', false));
    PERFORM pg_catalog.set_config('app.empresa_id', v_antes, true);
  END IF;
  RETURN QUERY SELECT v_codigo, v_ativo, p_mostrar;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Privilegios: PUBLIC fora de tudo; EXECUTE so nas funcoes de interface.
-- ---------------------------------------------------------------------------------------------

REVOKE ALL ON FUNCTION
  plataforma.gestor_da_sessao(bytea),
  plataforma.empresa_do_link(text),
  plataforma.link_da_empresa(bytea),
  plataforma.gerar_link(bytea, text),
  plataforma.definir_link_ativo(bytea, boolean),
  plataforma.definir_precos_link(bytea, boolean)
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  plataforma.empresa_do_link(text),
  plataforma.link_da_empresa(bytea),
  plataforma.gerar_link(bytea, text),
  plataforma.definir_link_ativo(bytea, boolean),
  plataforma.definir_precos_link(bytea, boolean)
  TO zapat_app;

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao.
