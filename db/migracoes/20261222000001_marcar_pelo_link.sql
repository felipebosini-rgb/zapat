-- migrate:up

-- Fatia 1.3d (PR A): marcar pelo link publico. So ACRESCENTA: nao exige tabela vazia, nao converte
-- dado e e compativel com o codigo anterior (os DEFAULT e as restricoes aceitam o que ele grava).
-- Quatro pecas:
--   1. plataforma.links_agendamento.permitir_marcar (desligado por padrao), gestao_valida_desde
--      (a invalidacao dos links de gestao) e as 3 funcoes novas de plataforma (regras 1 a 6 de
--      docs/banco.md; o teste C2 confere o catalogo);
--   2. agendamentos: origem 'link', cliente_id opcional (FK composta) e a remarcacao que mantem
--      cliente e origem;
--   3. o ator de sistema "link publico" e o trigger que o prende ao proprio link;
--   4. public.agendamentos_gestao: o hash do token secreto de gestao de cada agendamento do link.

-- ---------------------------------------------------------------------------------------------
-- 1. plataforma
-- ---------------------------------------------------------------------------------------------

-- Links que ja existem continuam so mostrando horarios (D3). As funcoes antigas nao mudam.
ALTER TABLE plataforma.links_agendamento
  ADD COLUMN permitir_marcar boolean NOT NULL DEFAULT false;

-- Invalidacao dos links de gestao (cancelar e remarcar pelo cliente). O endereco de gestao e
-- amarrado ao codigo do link; gerar endereco novo, desligar o link ou desligar "permitir marcar"
-- mata de vez TODOS os codigos de gestao que ja existem, e religar NAO os revive. Como: o token de
-- gestao so vale se agendamentos_gestao.criado_em for POSTERIOR a este instante (comparacao
-- estrita: se os dois instantes coincidirem, a invalidacao vence). Os dois instantes vem do
-- relogio do banco. O instante so avanca nas tres mudancas acima (trigger abaixo, que cobre
-- tambem uma alteracao feita direto no banco); religar nao o mexe.
ALTER TABLE plataforma.links_agendamento
  ADD COLUMN gestao_valida_desde timestamptz NOT NULL DEFAULT now();

CREATE FUNCTION app.link_invalidar_gestao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NEW.codigo IS DISTINCT FROM OLD.codigo
     OR (OLD.ativo AND NOT NEW.ativo)
     OR (OLD.permitir_marcar AND NOT NEW.permitir_marcar) THEN
    NEW.gestao_valida_desde := pg_catalog.clock_timestamp();
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.link_invalidar_gestao() FROM PUBLIC;

CREATE TRIGGER links_agendamento_invalidar_gestao BEFORE UPDATE ON plataforma.links_agendamento
  FOR EACH ROW EXECUTE FUNCTION app.link_invalidar_gestao();

-- Rota publica de marcar e de gestao: o codigo leva a no maximo (empresa_id, mostrar_precos,
-- gestao_valida_desde), e SO se o codigo existe, o link esta ativo, "permitir marcar" esta ligado E
-- a empresa esta ativa.
-- Mesmo caminho de comandos de empresa_do_link (procura, guarda o contexto, define o contexto com o
-- id achado ou com um UUID nulo fixo, le empresas.ativo, restaura); public.empresas tem FORCE RLS,
-- por isso o contexto, restaurado antes de sair (regra 5).
CREATE FUNCTION plataforma.marcacao_do_link(p_codigo text)
  RETURNS TABLE (empresa_id uuid, mostrar_precos boolean, gestao_valida_desde timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
#variable_conflict use_column
DECLARE
  v_antes text := coalesce(pg_catalog.current_setting('app.empresa_id', true), '');
  v_emp uuid;
  v_precos boolean;
  v_desde timestamptz;
  v_ativa boolean;
BEGIN
  SELECT l.empresa_id, l.mostrar_precos, l.gestao_valida_desde INTO v_emp, v_precos, v_desde
    FROM plataforma.links_agendamento l
   WHERE l.codigo = p_codigo AND l.ativo AND l.permitir_marcar;
  PERFORM pg_catalog.set_config(
    'app.empresa_id',
    coalesce(v_emp, '00000000-0000-0000-0000-000000000000'::uuid)::text, true);
  SELECT e.ativo INTO v_ativa
    FROM public.empresas e
   WHERE e.id = coalesce(v_emp, '00000000-0000-0000-0000-000000000000'::uuid);
  PERFORM pg_catalog.set_config('app.empresa_id', v_antes, true);
  IF coalesce(v_ativa, false) THEN
    RETURN QUERY SELECT v_emp, v_precos, v_desde;
  END IF;
END
$$;

-- Painel, leitura: "permitir marcar" da empresa do gestor. NULL = ainda nao ha link. Funcionario e
-- sessao invalida: 42501 (gestor_da_sessao).
CREATE FUNCTION plataforma.permite_marcar_link(p_sessao_hash bytea)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_emp uuid;
  v_permite boolean;
BEGIN
  SELECT g.o_empresa INTO v_emp FROM plataforma.gestor_da_sessao(p_sessao_hash) g;
  SELECT l.permitir_marcar INTO v_permite
    FROM plataforma.links_agendamento l WHERE l.empresa_id = v_emp;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN v_permite;
END
$$;

-- Painel: liga ou desliga "permitir marcar". Devolve o valor novo, ou NULL sem link. Auditoria em
-- public.auditoria (tabela links_agendamento, registro = a empresa, acao 'alterar', antes/depois =
-- {permitir_marcar}, ator = a conta da sessao, NUNCA o codigo). Salvar o mesmo valor nao gera linha.
CREATE FUNCTION plataforma.definir_marcar_link(p_sessao_hash bytea, p_permitir boolean)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_antes text := coalesce(pg_catalog.current_setting('app.empresa_id', true), '');
  v_conta uuid;
  v_emp uuid;
  v_atual boolean;
BEGIN
  SELECT g.o_conta, g.o_empresa INTO v_conta, v_emp FROM plataforma.gestor_da_sessao(p_sessao_hash) g;
  IF p_permitir IS NULL THEN
    RAISE EXCEPTION 'dado_invalido' USING ERRCODE = '22023';
  END IF;
  SELECT l.permitir_marcar INTO v_atual
    FROM plataforma.links_agendamento l WHERE l.empresa_id = v_emp FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_atual <> p_permitir THEN
    UPDATE plataforma.links_agendamento l SET permitir_marcar = p_permitir, atualizado_em = now()
     WHERE l.empresa_id = v_emp;
    PERFORM pg_catalog.set_config('app.empresa_id', v_emp::text, true);
    INSERT INTO public.auditoria (empresa_id, ator_id, tabela, registro_id, acao, antes, depois)
      VALUES (v_emp, v_conta, 'links_agendamento', v_emp, 'alterar',
              pg_catalog.jsonb_build_object('permitir_marcar', v_atual),
              pg_catalog.jsonb_build_object('permitir_marcar', p_permitir));
    PERFORM pg_catalog.set_config('app.empresa_id', v_antes, true);
  END IF;
  RETURN p_permitir;
END
$$;

REVOKE ALL ON FUNCTION
  plataforma.marcacao_do_link(text),
  plataforma.permite_marcar_link(bytea),
  plataforma.definir_marcar_link(bytea, boolean)
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  plataforma.marcacao_do_link(text),
  plataforma.permite_marcar_link(bytea),
  plataforma.definir_marcar_link(bytea, boolean)
  TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- 2. public.agendamentos: origem 'link' e cliente_id
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.agendamentos DROP CONSTRAINT agendamentos_origem_valida;
ALTER TABLE public.agendamentos ADD CONSTRAINT agendamentos_origem_valida
  CHECK (origem IN ('painel', 'link'));

-- cliente_id e OPCIONAL: os agendamentos do painel continuam validos, porque a FK composta com
-- MATCH SIMPLE ignora NULL. A FK composta impede apontar para cliente de outra empresa (23503): FK
-- nao passa pela RLS (docs/banco.md, "Armadilhas").
ALTER TABLE public.agendamentos ADD COLUMN cliente_id uuid;
ALTER TABLE public.agendamentos ADD CONSTRAINT agendamentos_cliente_fk
  FOREIGN KEY (empresa_id, cliente_id) REFERENCES public.clientes (empresa_id, id);
ALTER TABLE public.agendamentos ADD CONSTRAINT agendamentos_link_tem_cliente
  CHECK (origem <> 'link' OR cliente_id IS NOT NULL);
CREATE INDEX agendamentos_cliente_idx ON public.agendamentos (empresa_id, cliente_id)
  WHERE cliente_id IS NOT NULL;
CREATE INDEX agendamentos_link_criado_idx ON public.agendamentos (empresa_id, criado_em)
  WHERE origem = 'link';

-- Nenhum GRANT novo: o INSERT ja vale para a tabela inteira e o UPDATE continua so em
-- (status, motivo_cancelamento). A imutabilidade (agendamento_transicao: to_jsonb sem as colunas
-- livres) cobre as colunas novas automaticamente.

-- Remarcacao: mantem tambem cliente e origem. Um agendamento do link remarcado no painel continua
-- "pelo link" e continua contando no limite do telefone. O resto da funcao e igual ao original
-- (20261219000002_agenda.sql); so a conferencia de remarcacao_inconsistente ganhou as duas linhas.
CREATE OR REPLACE FUNCTION app.agendamento_antes_de_inserir() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_origem public.agendamentos;
  v_motivo text;
BEGIN
  PERFORM 1 FROM public.empresas e WHERE e.id = NEW.empresa_id FOR SHARE;
  PERFORM 1 FROM public.profissionais p
   WHERE p.empresa_id = NEW.empresa_id AND p.id = NEW.profissional_id FOR UPDATE;
  IF NOT FOUND THEN
    -- Profissional inexistente ou de outra empresa: a FK composta recusa (23503).
    RETURN NEW;
  END IF;

  IF NEW.status NOT IN ('proposto', 'confirmado') THEN
    RAISE EXCEPTION 'agendamento_status_inicial_invalido' USING ERRCODE = '23514';
  END IF;

  IF NEW.remarcado_de_id IS NOT NULL THEN
    SELECT a.* INTO v_origem FROM public.agendamentos a
     WHERE a.empresa_id = NEW.empresa_id AND a.id = NEW.remarcado_de_id;
    IF NOT FOUND THEN
      RETURN NEW;  -- a FK composta recusa (23503)
    END IF;
    IF v_origem.status <> 'remarcado' THEN
      RAISE EXCEPTION 'remarcacao_origem_invalida' USING ERRCODE = '23514';
    END IF;
    -- Remarcar mantem servico, cliente, preco original e duracao (e, desde a 1.3d, o cliente
    -- cadastrado e a origem).
    IF v_origem.servico_id <> NEW.servico_id OR v_origem.cliente_nome <> NEW.cliente_nome
       OR v_origem.preco_centavos <> NEW.preco_centavos
       OR (pg_catalog.upper(v_origem.periodo) - pg_catalog.lower(v_origem.periodo))
          <> (pg_catalog.upper(NEW.periodo) - pg_catalog.lower(NEW.periodo))
       OR v_origem.cliente_id IS DISTINCT FROM NEW.cliente_id
       OR v_origem.origem <> NEW.origem THEN
      RAISE EXCEPTION 'remarcacao_inconsistente' USING ERRCODE = '23514';
    END IF;
  END IF;

  v_motivo := app.motivo_fora_da_agenda(NEW.profissional_id, NEW.periodo, NULL);
  IF v_motivo IN ('profissional_inativo', 'fora_do_funcionamento') THEN
    RAISE EXCEPTION '%', v_motivo USING ERRCODE = '23514';
  ELSIF v_motivo = 'sobre_bloqueio' THEN
    RAISE EXCEPTION '%', v_motivo USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. Ator de sistema "link publico" e o trigger agendamentos_1_ator_link
-- ---------------------------------------------------------------------------------------------

-- O ator '00000000-0000-4000-8000-000000000001' (src/dominio/atores.ts, ATOR_LINK_PUBLICO) NAO e
-- conta: nao existe em plataforma.contas, nao loga, nao tem senha. Nao colide com conta real porque
-- toda conta nasce com uuidv7() (versao 7). auditoria.ator_id nao tem FK, entao o historico aceita
-- esse id. O '...0002' fica reservado para a secretaria da 1.5 (sem uso).
--
-- Defesa em profundidade, alem do codigo (BEFORE, depois de agendamentos_0_exigir_ator, na ordem
-- alfabetica dos triggers):
--   - o ator link nao insere agendamento que nao seja origem 'link';
--   - o ator link nao altera (cancela, remarca) agendamento que nao seja origem 'link';
--   - ninguem alem do ator link FABRICA uma marcacao "pelo link" (origem 'link' sem
--     remarcado_de_id); a remarcacao feita no painel (com remarcado_de_id) passa, e a origem dela
--     tem de ser igual a do original (agendamento_antes_de_inserir).
CREATE FUNCTION app.agendamento_ator_link() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  c_link CONSTANT uuid := '00000000-0000-4000-8000-000000000001';
  v_ator uuid := nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF v_ator IS NOT DISTINCT FROM c_link AND NEW.origem <> 'link' THEN
      RAISE EXCEPTION 'ator_link_fora_do_link' USING ERRCODE = '42501';
    END IF;
    IF NEW.origem = 'link' AND NEW.remarcado_de_id IS NULL
       AND v_ator IS DISTINCT FROM c_link THEN
      RAISE EXCEPTION 'origem_link_sem_ator_link' USING ERRCODE = '42501';
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF v_ator IS NOT DISTINCT FROM c_link AND OLD.origem <> 'link' THEN
      RAISE EXCEPTION 'ator_link_fora_do_link' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.agendamento_ator_link() FROM PUBLIC;

CREATE TRIGGER agendamentos_1_ator_link BEFORE INSERT OR UPDATE ON public.agendamentos
  FOR EACH ROW EXECUTE FUNCTION app.agendamento_ator_link();

-- ---------------------------------------------------------------------------------------------
-- 4. public.agendamentos_gestao: o hash do token secreto de gestao (cancelar e remarcar)
-- ---------------------------------------------------------------------------------------------

-- Tabela separada (e nao uma coluna em agendamentos): o hash nao entra na auditoria nem no
-- to_jsonb da imutabilidade, as telas do painel nunca o leem e o privilegio fica minimo (so
-- SELECT e INSERT: sem UPDATE e sem DELETE). O token tem 128 bits aleatorios e so o SHA-256 dele
-- (32 bytes) vem para ca. Sem app.auditar() de proposito: o nascimento do agendamento ja e
-- auditado e a tabela e de credencial, como as sessoes, que tambem nao tem auditoria.
-- O token nao "expira" por linha: quem invalida e o estado do agendamento (nao confirmado, ou
-- passada a antecedencia). O antigo de uma remarcacao vira 'remarcado'.
CREATE TABLE public.agendamentos_gestao (
  agendamento_id uuid PRIMARY KEY,
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  token_hash bytea NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agendamentos_gestao_hash_tamanho CHECK (octet_length(token_hash) = 32),
  CONSTRAINT agendamentos_gestao_token_key UNIQUE (empresa_id, token_hash),
  CONSTRAINT agendamentos_gestao_agendamento_fk FOREIGN KEY (empresa_id, agendamento_id)
    REFERENCES public.agendamentos (empresa_id, id)
);

SELECT app.aplicar_rls_empresa('public.agendamentos_gestao');
GRANT SELECT, INSERT ON public.agendamentos_gestao TO zapat_app;

-- So o link cria gestao, e so de agendamento da mesma empresa, de origem 'link' e confirmado.
CREATE FUNCTION app.agendamento_gestao_valida() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  c_link CONSTANT uuid := '00000000-0000-4000-8000-000000000001';
  v_ator uuid := nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid;
BEGIN
  IF v_ator IS DISTINCT FROM c_link OR NOT EXISTS (
    SELECT 1 FROM public.agendamentos a
     WHERE a.empresa_id = NEW.empresa_id AND a.id = NEW.agendamento_id
       AND a.origem = 'link' AND a.status = 'confirmado'
  ) THEN
    RAISE EXCEPTION 'gestao_invalida' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.agendamento_gestao_valida() FROM PUBLIC;

CREATE TRIGGER agendamentos_gestao_0_exigir_ator
  BEFORE INSERT OR UPDATE OR DELETE ON public.agendamentos_gestao
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER agendamentos_gestao_valida BEFORE INSERT ON public.agendamentos_gestao
  FOR EACH ROW EXECUTE FUNCTION app.agendamento_gestao_valida();

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao. Para desligar a funcao, o dono
-- desmarca "Permitir marcar" (ou, no PR B, reverte-se o codigo); o schema fica.
