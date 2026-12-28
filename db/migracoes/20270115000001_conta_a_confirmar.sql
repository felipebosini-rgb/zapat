-- migrate:up

-- Fatia B2a (PR A): conta autorizada, a espera de confirmacao. A espera mora na propria tentativa
-- (mp_autorizacoes): nenhum caminho de cobranca le esta tabela, entao conta nao confirmada nunca
-- cobra. So soma e alarga. Regras em docs/banco.md ("Cobranca na reserva").

-- ---------------------------------------------------------------------------------------------
-- 1. mp_autorizacoes: a conta a confirmar e o desfecho (colunas nulas nas linhas antigas)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.mp_autorizacoes
  -- A conta que o MP autorizou.
  ADD COLUMN mp_usuario text,
  ADD COLUMN ambiente text,
  -- Chaves cifradas por campo (mesmo formato de mp_chaves). Apagadas em todo desfecho.
  ADD COLUMN acesso bytea,
  ADD COLUMN renovacao bytea,
  ADD COLUMN chave_expira_em timestamptz,
  -- Nome da conta para mostrar, cifrado. Nulo se o MP nao informou.
  ADD COLUMN conta_rotulo bytea,
  -- Prazo da confirmacao. Quem grava os dois e o gatilho, com o relogio do banco.
  ADD COLUMN autorizada_em timestamptz,
  ADD COLUMN confirmar_ate timestamptz,
  ADD COLUMN resolvida_em timestamptz,
  ADD COLUMN desfecho text,
  ADD CONSTRAINT mp_autorizacoes_usuario_valido CHECK (mp_usuario ~ '^[0-9]{1,20}$'),
  ADD CONSTRAINT mp_autorizacoes_ambiente_valido CHECK (ambiente IN ('teste', 'producao')),
  ADD CONSTRAINT mp_autorizacoes_acesso_cifrado CHECK (
    octet_length(acesso) BETWEEN 34 AND 4096 AND substring(acesso FROM 1 FOR 1) = '\x01'::bytea),
  ADD CONSTRAINT mp_autorizacoes_renovacao_cifrada CHECK (
    octet_length(renovacao) BETWEEN 34 AND 4096
    AND substring(renovacao FROM 1 FOR 1) = '\x01'::bytea),
  ADD CONSTRAINT mp_autorizacoes_rotulo_cifrado CHECK (
    octet_length(conta_rotulo) BETWEEN 34 AND 4096
    AND substring(conta_rotulo FROM 1 FOR 1) = '\x01'::bytea),
  ADD CONSTRAINT mp_autorizacoes_chaves_juntas CHECK ((acesso IS NULL) = (renovacao IS NULL)),
  ADD CONSTRAINT mp_autorizacoes_chaves_completas CHECK (
    acesso IS NULL OR (mp_usuario IS NOT NULL AND ambiente IS NOT NULL
      AND chave_expira_em IS NOT NULL AND autorizada_em IS NOT NULL AND confirmar_ate IS NOT NULL)),
  ADD CONSTRAINT mp_autorizacoes_rotulo_com_chaves CHECK (
    conta_rotulo IS NULL OR acesso IS NOT NULL),
  ADD CONSTRAINT mp_autorizacoes_prazo_confirmar CHECK (
    (autorizada_em IS NULL) = (confirmar_ate IS NULL)
    AND (autorizada_em IS NULL OR confirmar_ate = autorizada_em + interval '15 minutes')),
  ADD CONSTRAINT mp_autorizacoes_desfecho_valido CHECK (
    desfecho IN ('confirmada', 'descartada', 'substituida', 'vencida')),
  ADD CONSTRAINT mp_autorizacoes_desfecho_com_hora CHECK (
    (desfecho IS NULL) = (resolvida_em IS NULL)),
  -- Resolver apaga as chaves e o nome na mesma gravacao.
  ADD CONSTRAINT mp_autorizacoes_desfecho_sem_chaves CHECK (
    desfecho IS NULL OR (acesso IS NULL AND renovacao IS NULL AND conta_rotulo IS NULL));

-- Uma conta a espera por empresa: a ultima a voltar do MP substitui a outra.
CREATE UNIQUE INDEX mp_autorizacoes_uma_pendente ON public.mp_autorizacoes (empresa_id)
  WHERE acesso IS NOT NULL;

GRANT UPDATE (mp_usuario, ambiente, acesso, renovacao, chave_expira_em, conta_rotulo,
              autorizada_em, confirmar_ate, resolvida_em, desfecho)
  ON public.mp_autorizacoes TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- 2. Quem muda o que na autorizacao
-- ---------------------------------------------------------------------------------------------

-- O ator de pagamento passa por aqui para vencer a espera; o que ele pode fazer fica limitado na
-- funcao de transicao. A funcao antiga (recusa_link_secretaria_pagamento) continua em uso em
-- respostas_guardadas e perguntas_ao_dono.
CREATE OR REPLACE TRIGGER mp_autorizacoes_1_ator BEFORE INSERT OR UPDATE ON public.mp_autorizacoes
  FOR EACH ROW EXECUTE FUNCTION app.recusa_link_e_secretaria();

-- criada -> usada -> autorizada (com chaves) -> desfecho. Nada volta atras.
CREATE OR REPLACE FUNCTION app.mp_autorizacao_transicao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  c_pagamento CONSTANT uuid := '00000000-0000-4000-8000-000000000004';
  c_autoriza CONSTANT text[] := ARRAY['mp_usuario', 'ambiente', 'acesso', 'renovacao',
    'chave_expira_em', 'conta_rotulo', 'autorizada_em', 'confirmar_ate'];
  c_resolve CONSTANT text[] := ARRAY['acesso', 'renovacao', 'conta_rotulo', 'resolvida_em',
    'desfecho'];
  v_ator uuid := nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid;
  v_agora CONSTANT timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF v_ator = c_pagamento THEN
      RAISE EXCEPTION 'ator_nao_permitido' USING ERRCODE = '42501';
    END IF;
    -- Ninguem cria uma tentativa ja usada, autorizada ou resolvida.
    IF NEW.conta_id IS DISTINCT FROM v_ator
       OR pg_catalog.num_nonnulls(NEW.usada_em, NEW.mp_usuario, NEW.ambiente, NEW.acesso,
            NEW.renovacao, NEW.chave_expira_em, NEW.conta_rotulo, NEW.autorizada_em,
            NEW.confirmar_ate, NEW.resolvida_em, NEW.desfecho) > 0 THEN
      RAISE EXCEPTION 'autorizacao_invalida' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.desfecho IS NOT NULL THEN
    RAISE EXCEPTION 'autorizacao_invalida' USING ERRCODE = '23514';
  END IF;

  -- criada -> usada: so a propria pessoa, so usada_em, antes de expirar.
  IF OLD.usada_em IS NULL THEN
    IF NEW.conta_id IS DISTINCT FROM v_ator OR NEW.usada_em IS NULL
       OR (pg_catalog.to_jsonb(NEW) - 'usada_em')
            IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'usada_em')
       OR v_agora >= OLD.expira_em THEN
      RAISE EXCEPTION 'autorizacao_invalida' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- usada -> autorizada: so a propria pessoa. O prazo e do banco: o que veio e ignorado.
  IF OLD.acesso IS NULL THEN
    IF NEW.conta_id IS DISTINCT FROM v_ator OR NEW.acesso IS NULL
       OR (pg_catalog.to_jsonb(NEW) - c_autoriza)
            IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - c_autoriza) THEN
      RAISE EXCEPTION 'autorizacao_invalida' USING ERRCODE = '23514';
    END IF;
    NEW.autorizada_em := v_agora;
    NEW.confirmar_ate := v_agora + interval '15 minutes';
    RETURN NEW;
  END IF;

  -- autorizada -> desfecho (os CHECKs exigem as chaves e o nome nulos).
  IF NEW.desfecho IS NULL
     OR (pg_catalog.to_jsonb(NEW) - c_resolve)
          IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - c_resolve) THEN
    RAISE EXCEPTION 'autorizacao_invalida' USING ERRCODE = '23514';
  END IF;
  -- Confirmar e descartar sao da propria pessoa; substituir, de qualquer pessoa.
  IF (NEW.desfecho IN ('confirmada', 'descartada') AND NEW.conta_id IS DISTINCT FROM v_ator)
     OR (NEW.desfecho = 'substituida' AND v_ator = c_pagamento)
     OR (NEW.desfecho = 'vencida' AND v_agora < OLD.confirmar_ate) THEN
    RAISE EXCEPTION 'autorizacao_invalida' USING ERRCODE = '23514';
  END IF;
  IF NEW.desfecho = 'confirmada' THEN
    -- Nome proprio: o prazo pode acabar enquanto a confirmacao espera uma trava, e o codigo
    -- precisa distinguir isso de um defeito.
    IF v_agora >= OLD.confirmar_ate THEN
      RAISE EXCEPTION 'autorizacao_invalida'
        USING ERRCODE = '23514', CONSTRAINT = 'mp_autorizacoes_confirmar_no_prazo';
    END IF;
    -- Esta conta tem de ter sido ligada por esta pessoa depois da autorizacao: a ligacao antiga da
    -- mesma conta nao serve, porque ficaria com as chaves velhas.
    IF NOT EXISTS (
         SELECT 1 FROM public.mp_conexoes c
          WHERE c.empresa_id = NEW.empresa_id AND c.estado = 'ligada'
            AND c.mp_usuario = NEW.mp_usuario AND c.ambiente = NEW.ambiente
            AND c.ligada_por = v_ator AND c.ligada_em >= OLD.autorizada_em) THEN
      RAISE EXCEPTION 'autorizacao_invalida' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.mp_autorizacao_transicao() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 3. mp_conexoes: o nome da conta ligada (cifrado; a auditoria guarda o texto cifrado)
-- ---------------------------------------------------------------------------------------------

-- Antes de tarefas_pagamento (secao 4), de proposito: o programa trava a conexao e so depois grava a
-- tarefa, pelo gatilho. Na ordem inversa, a migracao e uma renovacao de chave em andamento se esperam
-- (40P01), e a chave nova se perde.
ALTER TABLE public.mp_conexoes
  ADD COLUMN rotulo bytea,
  ADD CONSTRAINT mp_conexoes_rotulo_cifrado CHECK (
    octet_length(rotulo) BETWEEN 34 AND 4096 AND substring(rotulo FROM 1 FOR 1) = '\x01'::bytea);
GRANT UPDATE (rotulo) ON public.mp_conexoes TO zapat_app;

CREATE OR REPLACE FUNCTION app.mp_conexao_transicao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_livres text[] := ARRAY['estado', 'ligada_por', 'ligada_em', 'problema', 'apagar_chave_em',
                           'atualizado_em', 'rotulo'];
BEGIN
  IF (pg_catalog.to_jsonb(NEW) - v_livres) IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - v_livres) THEN
    RAISE EXCEPTION 'conexao_imutavel' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.mp_conexao_transicao() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 4. Vencer a espera sem depender do dono (tarefa do laco)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE plataforma.tarefas_pagamento
  DROP CONSTRAINT tarefas_pagamento_tarefa_valida,
  ADD CONSTRAINT tarefas_pagamento_tarefa_valida CHECK (
    tarefa IN ('liberar', 'conferir', 'devolver', 'renovar', 'apagar_chave',
               'descartar_autorizacao'));

-- Com chaves, a tarefa vence em confirmar_ate; sem chaves, nao ha tarefa. So usa NEW (FORCE RLS).
CREATE FUNCTION app.pagamento_espelho_autorizacao() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NEW.acesso IS NOT NULL THEN
    INSERT INTO plataforma.tarefas_pagamento (tarefa, id, empresa_id, vence_em)
    VALUES ('descartar_autorizacao', NEW.id, NEW.empresa_id, NEW.confirmar_ate)
    ON CONFLICT (tarefa, id) DO UPDATE
      SET empresa_id = EXCLUDED.empresa_id, vence_em = EXCLUDED.vence_em;
  ELSE
    DELETE FROM plataforma.tarefas_pagamento t
     WHERE t.tarefa = 'descartar_autorizacao' AND t.id = NEW.id;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.pagamento_espelho_autorizacao() FROM PUBLIC;

CREATE TRIGGER mp_autorizacoes_espelho AFTER INSERT OR UPDATE ON public.mp_autorizacoes
  FOR EACH ROW EXECUTE FUNCTION app.pagamento_espelho_autorizacao();

-- ---------------------------------------------------------------------------------------------
-- 5. plataforma: evento da senha pedida de novo
-- ---------------------------------------------------------------------------------------------

-- Conta e empresa sao as da sessao; o IP e o da tentativa reservada (com um cookie roubado, o IP da
-- sessao seria o do login do dono). Sessao invalida ou tentativa inexistente: nao grava.
CREATE FUNCTION plataforma.registrar_senha_de_novo(
  p_sessao_hash bytea, p_tentativa_id uuid, p_ok boolean) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_conta uuid;
  v_empresa uuid;
  v_ip inet;
BEGIN
  SELECT sv.conta_id, sv.empresa_id INTO v_conta, v_empresa
    FROM plataforma.sessao_valida(p_sessao_hash) sv;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT t.ip INTO v_ip FROM plataforma.tentativas_login t WHERE t.id = p_tentativa_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  INSERT INTO plataforma.eventos_acesso (tipo, conta_id, empresa_id, ip)
  VALUES (CASE WHEN p_ok IS TRUE THEN 'senha_de_novo_ok' ELSE 'senha_de_novo_falhou' END,
          v_conta, v_empresa, v_ip);
END
$$;
REVOKE ALL ON FUNCTION plataforma.registrar_senha_de_novo(bytea, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION plataforma.registrar_senha_de_novo(bytea, uuid, boolean) TO zapat_app;

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao.
