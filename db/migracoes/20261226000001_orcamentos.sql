-- migrate:up

-- Fatia 2.1a (PR A): orcamentos e descontos, so banco e regras (nenhuma rota). So ACRESCENTA: nao
-- exige tabela vazia, nao converte dado e o codigo anterior continua funcionando com ela.
-- Pecas:
--   1. servicos: tipo de preco, desconto maximo do servico e perguntas do orcamento;
--   2. regras_orcamento (uma linha por empresa; sem linha = padrao);
--   3. orcamentos (cifrados, nunca apagados) e o trigger de transicao app.orcamentos_transicao;
--   4. fotos_orcamento (o arquivo cifrado mora fora do banco; aqui so a linha) e seu trigger;
--   5. avisos_dono: tipo novo 'orcamento' (os nomes dos CHECK ficam: a ordem alfabetica nao muda);
--   6. conversas.orcamentos_ligados (congelado na abertura) e propostas_agendamento.orcamento_id.
-- Regras de sempre: empresa_id NOT NULL, RLS com app.aplicar_rls_empresa, UNIQUE (empresa_id, id),
-- chaves estrangeiras compostas (a FK simples nao passa pela RLS), um GRANT por tabela, nunca
-- DELETE nem TRUNCATE para o app, funcoes de trigger SECURITY INVOKER com search_path = pg_catalog
-- e sem EXECUTE para PUBLIC nem para o app. Todo CHECK que compara coluna anulavel traz IS NOT NULL
-- explicito (um CHECK que da NULL PASSA).
-- Os atores de sistema '...0001' (link publico) e '...0002' (secretaria) sao os literais de
-- src/dominio/atores.ts (o teste OA4 confere que batem).
-- Descricao, respostas, motivo de cancelamento e o arquivo da foto ficam CIFRADOS pela aplicacao
-- (padrao da 1.3c: byte 0 = 0x01, 33 bytes de sobrecarga, fator 3 por caractere); o banco so
-- confere o formato. O telefone nunca aparece em claro aqui: so o indice cego.

-- ---------------------------------------------------------------------------------------------
-- 1. public.servicos: tipo de preco, desconto do servico e perguntas do orcamento
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.servicos
  ADD COLUMN tipo_preco text NOT NULL DEFAULT 'fixo',
  -- NULL = usa o desconto maximo da empresa.
  ADD COLUMN desconto_maximo_pct smallint,
  -- Texto do negocio (nao e dado pessoal), em claro, como informacoes_negocio.
  ADD COLUMN perguntas_orcamento text[] NOT NULL DEFAULT '{}';
ALTER TABLE public.servicos
  ADD CONSTRAINT servicos_tipo_preco_valido
    CHECK (tipo_preco IN ('fixo', 'a_partir_de', 'sob_orcamento')),
  ADD CONSTRAINT servicos_desconto_maximo_valido
    CHECK (desconto_maximo_pct IS NULL OR desconto_maximo_pct BETWEEN 0 AND 100),
  -- O banco so confere a forma; o conteudo de cada pergunta (1 a 200 letras, sem espaco nas
  -- pontas, sem caractere de controle) e conferido no backend, como na 1.3c.
  ADD CONSTRAINT servicos_perguntas_orcamento_forma CHECK (
    cardinality(perguntas_orcamento) <= 5
    AND array_position(perguntas_orcamento, NULL) IS NULL
    AND octet_length(array_to_string(perguntas_orcamento, '')) <= 3000);
-- O GRANT UPDATE de servicos ja e da tabela inteira; a auditoria leva as colunas novas sozinha.

-- ---------------------------------------------------------------------------------------------
-- 2. public.regras_orcamento (uma linha por empresa; sem linha = padrao)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.regras_orcamento (
  empresa_id uuid PRIMARY KEY REFERENCES public.empresas (id),
  desconto_maximo_pct smallint NOT NULL DEFAULT 0,
  -- Acima deste valor, todo desconto vai ao dono. NULL = sem limite.
  limite_dono_centavos integer,
  validade_dias smallint NOT NULL DEFAULT 7,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT regras_orcamento_desconto_valido CHECK (desconto_maximo_pct BETWEEN 0 AND 100),
  CONSTRAINT regras_orcamento_limite_valido CHECK (
    limite_dono_centavos IS NULL OR limite_dono_centavos BETWEEN 0 AND 100000000),
  CONSTRAINT regras_orcamento_validade_valida CHECK (validade_dias BETWEEN 1 AND 90)
);

SELECT app.aplicar_rls_empresa('public.regras_orcamento');
GRANT SELECT, INSERT ON public.regras_orcamento TO zapat_app;
GRANT UPDATE (desconto_maximo_pct, limite_dono_centavos, validade_dias)
  ON public.regras_orcamento TO zapat_app;

CREATE TRIGGER regras_orcamento_0_exigir_ator
  BEFORE INSERT OR UPDATE OR DELETE ON public.regras_orcamento
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
-- A secretaria nunca mexe nas regras de dinheiro (a mesma funcao da secretaria_config).
CREATE TRIGGER regras_orcamento_1_ator
  BEFORE INSERT OR UPDATE OR DELETE ON public.regras_orcamento
  FOR EACH ROW EXECUTE FUNCTION app.secretaria_config_ator();
CREATE TRIGGER regras_orcamento_2_atualizado_em BEFORE UPDATE ON public.regras_orcamento
  FOR EACH ROW EXECUTE FUNCTION app.tocar_atualizado_em();
CREATE TRIGGER regras_orcamento_auditoria
  AFTER INSERT OR UPDATE OR DELETE ON public.regras_orcamento
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

-- ---------------------------------------------------------------------------------------------
-- 3. public.orcamentos
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.orcamentos (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  -- Onde o pedido nasceu.
  conversa_id uuid NOT NULL,
  -- O cliente: o mesmo HMAC de conversas.telefone_indice e clientes.telefone_indice. E por ele que
  -- a guarda da R4 libera valores; nunca ha telefone em claro aqui.
  telefone_indice bytea NOT NULL,
  -- Copiado da conversa (selo "teste" na lista do painel).
  teste boolean NOT NULL,
  -- 'pedido' (pedir_orcamento) ou 'desconto' (aplicar_desconto).
  origem text NOT NULL,
  -- NULL = pedido especial, sem servico (ex.: "pacote para casamento").
  servico_id uuid,
  -- Copiados do servico no momento do pedido (R13; mudar o servico depois nao muda o orcamento).
  tipo_preco text,
  preco_tabela_centavos integer,
  -- So na origem 'desconto': o percentual que o cliente pediu (inteiro).
  percentual_pedido smallint,
  -- Cifrados pela aplicacao: descricao (ate 1.000 letras) e respostas as perguntas (JSON
  -- [{pergunta, resposta}], ate 5, com a pergunta copiada para o historico nao mudar).
  descricao bytea,
  respostas bytea,
  estado text NOT NULL,
  -- O valor que o cliente ouve (R13). Nulo enquanto espera o dono.
  valor_centavos integer,
  -- Exclusivo: o primeiro instante em que o orcamento NAO vale mais (fim do ultimo dia, no fuso).
  valido_ate timestamptz,
  enviado_em timestamptz,
  -- Conta (dono ou administrador atuando) que aprovou. NULL num 'enviado' = aprovado pela regra.
  aprovado_por uuid,
  -- A conversa em que a mensagem com o valor foi gravada, quando foi entregue.
  entregue_conversa_id uuid,
  entregue_em timestamptz,
  -- Aceite ou recusa do cliente.
  respondido_em timestamptz,
  cancelado_por uuid,
  cancelado_em timestamptz,
  -- Cifrado, opcional, escrito pelo dono ao "nao orcar" ou cancelar (ate 300 letras).
  motivo_cancelamento bytea,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT orcamentos_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT orcamentos_conversa_fk FOREIGN KEY (empresa_id, conversa_id)
    REFERENCES public.conversas (empresa_id, id),
  CONSTRAINT orcamentos_entregue_fk FOREIGN KEY (empresa_id, entregue_conversa_id)
    REFERENCES public.conversas (empresa_id, id),
  CONSTRAINT orcamentos_servico_fk FOREIGN KEY (empresa_id, servico_id)
    REFERENCES public.servicos (empresa_id, id),
  CONSTRAINT orcamentos_origem_valida CHECK (origem IN ('pedido', 'desconto')),
  CONSTRAINT orcamentos_estado_valido CHECK (estado IN
    ('esperando_dono', 'enviado', 'aceito', 'recusado', 'vencido', 'cancelado')),
  CONSTRAINT orcamentos_telefone_indice_32 CHECK (octet_length(telefone_indice) = 32),
  CONSTRAINT orcamentos_tipo_preco_valido CHECK (
    tipo_preco IS NULL OR tipo_preco IN ('fixo', 'a_partir_de', 'sob_orcamento')),
  CONSTRAINT orcamentos_servico_e_tipo CHECK ((servico_id IS NULL) = (tipo_preco IS NULL)),
  CONSTRAINT orcamentos_forma_da_origem CHECK (
    (origem = 'pedido' AND descricao IS NOT NULL AND percentual_pedido IS NULL)
    OR (origem = 'desconto' AND servico_id IS NOT NULL AND tipo_preco IS NOT NULL
        AND tipo_preco = 'fixo' AND preco_tabela_centavos IS NOT NULL
        AND percentual_pedido IS NOT NULL AND percentual_pedido BETWEEN 1 AND 100)),
  CONSTRAINT orcamentos_preco_tabela_valido CHECK (
    preco_tabela_centavos IS NULL OR preco_tabela_centavos BETWEEN 0 AND 100000000),
  CONSTRAINT orcamentos_valor_valido CHECK (
    valor_centavos IS NULL OR valor_centavos BETWEEN 0 AND 100000000),
  CONSTRAINT orcamentos_forma_do_estado CHECK (
    (estado = 'esperando_dono' AND valor_centavos IS NULL AND valido_ate IS NULL
       AND enviado_em IS NULL AND aprovado_por IS NULL)
    OR (estado IN ('enviado', 'aceito', 'vencido', 'recusado') AND valor_centavos IS NOT NULL
       AND valido_ate IS NOT NULL AND enviado_em IS NOT NULL)
    OR estado = 'cancelado'),
  -- R13: o desconto pela regra e sempre preco - piso(preco * percentual / 100), em inteiros (bigint,
  -- sem estouro mesmo com R$ 1.000.000,00 e 100 %).
  CONSTRAINT orcamentos_desconto_coerente CHECK (
    NOT (origem = 'desconto' AND aprovado_por IS NULL AND valor_centavos IS NOT NULL)
    OR (preco_tabela_centavos IS NOT NULL AND percentual_pedido IS NOT NULL
        AND valor_centavos = preco_tabela_centavos
                             - (preco_tabela_centavos::bigint * percentual_pedido / 100))),
  CONSTRAINT orcamentos_validade_depois_do_envio CHECK (
    valido_ate IS NULL OR (enviado_em IS NOT NULL AND valido_ate > enviado_em)),
  CONSTRAINT orcamentos_resposta_coerente CHECK (
    (estado NOT IN ('aceito', 'recusado') OR respondido_em IS NOT NULL)
    AND (respondido_em IS NULL OR estado IN ('aceito', 'recusado', 'cancelado'))),
  CONSTRAINT orcamentos_cancelamento_completo CHECK (
    (estado = 'cancelado') = (cancelado_em IS NOT NULL)
    AND (cancelado_em IS NULL) = (cancelado_por IS NULL)),
  CONSTRAINT orcamentos_motivo_so_cancelado CHECK (motivo_cancelamento IS NULL OR estado = 'cancelado'),
  CONSTRAINT orcamentos_entrega_completa CHECK ((entregue_conversa_id IS NULL) = (entregue_em IS NULL)),
  CONSTRAINT orcamentos_descricao_cifrada CHECK (descricao IS NULL OR (
    octet_length(descricao) BETWEEN 34 AND 3033 AND substring(descricao FROM 1 FOR 1) = '\x01'::bytea)),
  CONSTRAINT orcamentos_respostas_cifradas CHECK (respostas IS NULL OR (
    octet_length(respostas) BETWEEN 34 AND 12033 AND substring(respostas FROM 1 FOR 1) = '\x01'::bytea)),
  CONSTRAINT orcamentos_motivo_cifrado CHECK (motivo_cancelamento IS NULL OR (
    octet_length(motivo_cancelamento) BETWEEN 34 AND 933
    AND substring(motivo_cancelamento FROM 1 FOR 1) = '\x01'::bytea))
);

CREATE INDEX orcamentos_telefone_idx ON public.orcamentos (empresa_id, telefone_indice, estado);
CREATE INDEX orcamentos_estado_idx ON public.orcamentos (empresa_id, estado, criado_em DESC);
CREATE INDEX orcamentos_conversa_idx ON public.orcamentos (empresa_id, conversa_id, criado_em);
-- Um desconto pela regra valendo por cliente e servico: um novo substitui o anterior na mesma
-- transacao (o codigo cancela o antigo antes de inserir o novo).
CREATE UNIQUE INDEX orcamentos_um_desconto_valendo_idx
  ON public.orcamentos (empresa_id, telefone_indice, servico_id)
  WHERE origem = 'desconto' AND estado = 'enviado' AND aprovado_por IS NULL;

SELECT app.aplicar_rls_empresa('public.orcamentos');
-- R10: sem DELETE. UPDATE so nas colunas de estado, valor da aprovacao, entrega, resposta e
-- cancelamento; o trigger abaixo decide QUEM muda O QUE.
GRANT SELECT, INSERT ON public.orcamentos TO zapat_app;
GRANT UPDATE (estado, valor_centavos, valido_ate, enviado_em, aprovado_por, entregue_conversa_id,
              entregue_em, respondido_em, cancelado_por, cancelado_em, motivo_cancelamento)
  ON public.orcamentos TO zapat_app;

-- Quem pode o que (ver a tabela em docs/banco.md, "Orcamentos (fatia 2.1a)"). Recusas por "quem"
-- sao 42501; recusas por "o que" (transicao que nao existe, estado final, coluna imutavel, regra do
-- desconto) sao 23514. O ator do link ('...0001') e recusado em tudo.
CREATE FUNCTION app.orcamentos_transicao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  c_link CONSTANT uuid := '00000000-0000-4000-8000-000000000001';
  c_secretaria CONSTANT uuid := '00000000-0000-4000-8000-000000000002';
  v_ator uuid := nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid;
  v_secretaria boolean;
  v_pessoa boolean;
  v_agora timestamptz := pg_catalog.clock_timestamp();
  v_max integer;
  v_limite integer;
  v_congelados boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'orcamento_nao_se_apaga' USING ERRCODE = '42501';
  END IF;
  IF v_ator IS NOT DISTINCT FROM c_link THEN
    RAISE EXCEPTION 'link_nao_mexe_em_orcamento' USING ERRCODE = '42501';
  END IF;
  v_secretaria := v_ator IS NOT DISTINCT FROM c_secretaria;
  v_pessoa := v_ator IS NOT NULL AND v_ator <> c_link AND v_ator <> c_secretaria;

  IF TG_OP = 'INSERT' THEN
    IF NOT v_secretaria THEN
      RAISE EXCEPTION 'orcamento_nasce_pela_secretaria' USING ERRCODE = '42501';
    END IF;
    -- Nasce limpo: sem entrega, resposta nem cancelamento.
    IF NEW.entregue_conversa_id IS NOT NULL OR NEW.entregue_em IS NOT NULL
       OR NEW.respondido_em IS NOT NULL OR NEW.cancelado_por IS NOT NULL
       OR NEW.cancelado_em IS NOT NULL OR NEW.motivo_cancelamento IS NOT NULL THEN
      RAISE EXCEPTION 'orcamento_nasce_limpo' USING ERRCODE = '23514';
    END IF;
    IF NEW.estado = 'esperando_dono' THEN
      RETURN NEW;
    END IF;
    IF NEW.estado <> 'enviado' OR NEW.origem <> 'desconto' OR NEW.aprovado_por IS NOT NULL THEN
      RAISE EXCEPTION 'orcamento_nasce_esperando_dono' USING ERRCODE = '23514';
    END IF;
    -- Desconto pela regra, ja "enviado": o banco confere a regra de novo (defesa em profundidade
    -- da R4 e da R18): servico ativo, fixo e com o preco copiado; percentual ate o maximo efetivo;
    -- valor ate o limite; validade no futuro.
    SELECT COALESCE(s.desconto_maximo_pct, r.desconto_maximo_pct, 0), r.limite_dono_centavos
      INTO v_max, v_limite
      FROM public.servicos s
      LEFT JOIN public.regras_orcamento r ON r.empresa_id = s.empresa_id
     WHERE s.empresa_id = NEW.empresa_id AND s.id = NEW.servico_id AND s.ativo
       AND s.tipo_preco = 'fixo' AND s.preco_centavos = NEW.preco_tabela_centavos;
    IF NOT FOUND OR NEW.percentual_pedido > v_max
       OR (v_limite IS NOT NULL AND NEW.valor_centavos > v_limite)
       OR NEW.valido_ate <= v_agora THEN
      RAISE EXCEPTION 'desconto_fora_da_regra' USING ERRCODE = '23514';
    END IF;
    NEW.enviado_em := v_agora;
    RETURN NEW;
  END IF;

  -- UPDATE: estados finais, "sem transicao", imutabilidade e a tabela de quem pode o que.
  IF OLD.estado IN ('recusado', 'vencido', 'cancelado') THEN
    RAISE EXCEPTION 'orcamento_estado_final' USING ERRCODE = '23514';
  END IF;
  IF NEW.estado = OLD.estado THEN
    RAISE EXCEPTION 'orcamento_sem_transicao' USING ERRCODE = '23514';
  END IF;
  -- O resto da linha e imutavel (como em propostas_transicao).
  IF (pg_catalog.to_jsonb(NEW) - ARRAY['estado', 'valor_centavos', 'valido_ate', 'enviado_em',
        'aprovado_por', 'entregue_conversa_id', 'entregue_em', 'respondido_em', 'cancelado_por',
        'cancelado_em', 'motivo_cancelamento', 'atualizado_em'])
     IS DISTINCT FROM
     (pg_catalog.to_jsonb(OLD) - ARRAY['estado', 'valor_centavos', 'valido_ate', 'enviado_em',
        'aprovado_por', 'entregue_conversa_id', 'entregue_em', 'respondido_em', 'cancelado_por',
        'cancelado_em', 'motivo_cancelamento', 'atualizado_em']) THEN
    RAISE EXCEPTION 'orcamento_imutavel' USING ERRCODE = '23514';
  END IF;
  -- Valor, validade, envio, aprovacao e entrega so mudam na passagem de 'esperando_dono' para
  -- 'enviado' (a entrega, gravada na mesma instrucao).
  v_congelados := (NEW.valor_centavos, NEW.valido_ate, NEW.enviado_em, NEW.aprovado_por,
                   NEW.entregue_conversa_id, NEW.entregue_em)
                  IS NOT DISTINCT FROM
                  (OLD.valor_centavos, OLD.valido_ate, OLD.enviado_em, OLD.aprovado_por,
                   OLD.entregue_conversa_id, OLD.entregue_em);

  IF OLD.estado = 'esperando_dono' AND NEW.estado = 'enviado' THEN
    -- So uma pessoa aprova, e se declara como aprovadora.
    IF NOT v_pessoa THEN
      RAISE EXCEPTION 'so_uma_pessoa_aprova' USING ERRCODE = '42501';
    END IF;
    IF NEW.aprovado_por IS DISTINCT FROM v_ator THEN
      RAISE EXCEPTION 'aprovado_por_nao_e_o_ator' USING ERRCODE = '42501';
    END IF;
    IF NEW.valor_centavos IS NULL OR NEW.valido_ate IS NULL OR NEW.valido_ate <= v_agora THEN
      RAISE EXCEPTION 'validade_no_passado' USING ERRCODE = '23514';
    END IF;
    IF NEW.respondido_em IS NOT NULL OR NEW.cancelado_por IS NOT NULL
       OR NEW.cancelado_em IS NOT NULL OR NEW.motivo_cancelamento IS NOT NULL THEN
      RAISE EXCEPTION 'orcamento_transicao_suja' USING ERRCODE = '23514';
    END IF;
    NEW.enviado_em := v_agora;
    NEW.entregue_em := CASE WHEN NEW.entregue_conversa_id IS NULL THEN NULL ELSE v_agora END;
    RETURN NEW;
  END IF;

  IF NOT v_congelados THEN
    RAISE EXCEPTION 'orcamento_so_muda_ao_enviar' USING ERRCODE = '23514';
  END IF;

  IF OLD.estado = 'esperando_dono' AND NEW.estado = 'cancelado' THEN
    -- "Nao vou orcar": so uma pessoa.
    IF NOT v_pessoa OR NEW.cancelado_por IS DISTINCT FROM v_ator THEN
      RAISE EXCEPTION 'so_uma_pessoa_cancela' USING ERRCODE = '42501';
    END IF;
    IF NEW.respondido_em IS DISTINCT FROM OLD.respondido_em THEN
      RAISE EXCEPTION 'orcamento_transicao_suja' USING ERRCODE = '23514';
    END IF;
    NEW.cancelado_em := v_agora;
    RETURN NEW;
  END IF;

  IF OLD.estado = 'enviado' AND NEW.estado IN ('aceito', 'recusado') THEN
    -- Quem responde e o cliente, pela secretaria.
    IF NOT v_secretaria THEN
      RAISE EXCEPTION 'so_a_secretaria_responde' USING ERRCODE = '42501';
    END IF;
    IF NEW.estado = 'aceito' AND OLD.valido_ate <= v_agora THEN
      RAISE EXCEPTION 'orcamento_vencido' USING ERRCODE = '23514';
    END IF;
    NEW.respondido_em := v_agora;
    RETURN NEW;
  END IF;

  IF OLD.estado = 'enviado' AND NEW.estado = 'vencido' THEN
    -- Qualquer ator (menos o do link), mas so depois do prazo.
    IF OLD.valido_ate > v_agora THEN
      RAISE EXCEPTION 'orcamento_ainda_valido' USING ERRCODE = '23514';
    END IF;
    IF NEW.respondido_em IS DISTINCT FROM OLD.respondido_em THEN
      RAISE EXCEPTION 'orcamento_transicao_suja' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.estado IN ('enviado', 'aceito') AND NEW.estado = 'cancelado' THEN
    -- Uma pessoa; ou a secretaria, so num desconto pela regra que esta sendo substituido (sem
    -- motivo).
    IF NOT (v_pessoa
            OR (v_secretaria AND OLD.estado = 'enviado' AND OLD.origem = 'desconto'
                AND OLD.aprovado_por IS NULL AND NEW.motivo_cancelamento IS NULL))
       OR NEW.cancelado_por IS DISTINCT FROM v_ator THEN
      RAISE EXCEPTION 'so_uma_pessoa_cancela' USING ERRCODE = '42501';
    END IF;
    IF NEW.respondido_em IS DISTINCT FROM OLD.respondido_em THEN
      RAISE EXCEPTION 'orcamento_transicao_suja' USING ERRCODE = '23514';
    END IF;
    NEW.cancelado_em := v_agora;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'orcamento_transicao_invalida' USING ERRCODE = '23514';
END
$$;
REVOKE ALL ON FUNCTION app.orcamentos_transicao() FROM PUBLIC;

CREATE TRIGGER orcamentos_0_exigir_ator BEFORE INSERT OR UPDATE OR DELETE ON public.orcamentos
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER orcamentos_1_transicao BEFORE INSERT OR UPDATE OR DELETE ON public.orcamentos
  FOR EACH ROW EXECUTE FUNCTION app.orcamentos_transicao();
CREATE TRIGGER orcamentos_2_atualizado_em BEFORE UPDATE ON public.orcamentos
  FOR EACH ROW EXECUTE FUNCTION app.tocar_atualizado_em();
-- A auditoria leva a linha inteira: os campos cifrados aparecem em hexadecimal e o telefone so como
-- indice cego (como ja acontece com agendamentos).
CREATE TRIGGER orcamentos_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.orcamentos
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

-- ---------------------------------------------------------------------------------------------
-- 4. public.fotos_orcamento (o arquivo cifrado mora fora do banco)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.fotos_orcamento (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  conversa_id uuid NOT NULL,
  -- A mensagem do cliente que trouxe a foto (UNIQUE mensagens_seq_key ja existe).
  mensagem_seq integer NOT NULL,
  orcamento_id uuid,
  tipo_mime text NOT NULL,
  -- Tamanho da foto original, antes de cifrar.
  tamanho_bytes integer NOT NULL,
  -- Nome do arquivo cifrado no armazenamento: UUID aleatorio do Node, sem nada pessoal.
  arquivo text NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  expira_em timestamptz NOT NULL DEFAULT now() + interval '12 months',
  CONSTRAINT fotos_orcamento_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT fotos_orcamento_arquivo_key UNIQUE (arquivo),
  CONSTRAINT fotos_orcamento_mensagem_fk FOREIGN KEY (empresa_id, conversa_id, mensagem_seq)
    REFERENCES public.mensagens (empresa_id, conversa_id, seq),
  CONSTRAINT fotos_orcamento_orcamento_fk FOREIGN KEY (empresa_id, orcamento_id)
    REFERENCES public.orcamentos (empresa_id, id),
  CONSTRAINT fotos_orcamento_tipo_valido CHECK (tipo_mime IN ('image/jpeg', 'image/png', 'image/webp')),
  CONSTRAINT fotos_orcamento_tamanho_valido CHECK (tamanho_bytes BETWEEN 1 AND 5242880),
  CONSTRAINT fotos_orcamento_arquivo_valido CHECK (
    arquivo ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  CONSTRAINT fotos_orcamento_validade_12_meses CHECK (expira_em = criado_em + interval '12 months')
);
CREATE INDEX fotos_orcamento_conversa_idx
  ON public.fotos_orcamento (empresa_id, conversa_id, mensagem_seq);
CREATE INDEX fotos_orcamento_orcamento_idx ON public.fotos_orcamento (empresa_id, orcamento_id);

SELECT app.aplicar_rls_empresa('public.fotos_orcamento');
GRANT SELECT, INSERT ON public.fotos_orcamento TO zapat_app;
GRANT UPDATE (orcamento_id) ON public.fotos_orcamento TO zapat_app;

-- A foto nunca se apaga; o vinculo ao orcamento so vai de NULL para um valor, uma vez; nada mais
-- muda (nem para o dono do banco, enquanto o trigger existir).
CREATE FUNCTION app.fotos_orcamento_transicao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'foto_nao_se_apaga' USING ERRCODE = '42501';
  END IF;
  IF OLD.orcamento_id IS NOT NULL THEN
    RAISE EXCEPTION 'foto_ja_ligada' USING ERRCODE = '23514';
  END IF;
  IF NEW.orcamento_id IS NULL THEN
    RAISE EXCEPTION 'foto_sem_ligacao' USING ERRCODE = '23514';
  END IF;
  IF (pg_catalog.to_jsonb(NEW) - 'orcamento_id') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'orcamento_id') THEN
    RAISE EXCEPTION 'foto_imutavel' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.fotos_orcamento_transicao() FROM PUBLIC;

-- Sem auditoria (volume; o vinculo da foto aparece no detalhe do orcamento).
CREATE TRIGGER fotos_orcamento_0_exigir_ator
  BEFORE INSERT OR UPDATE OR DELETE ON public.fotos_orcamento
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER fotos_orcamento_1_transicao BEFORE UPDATE OR DELETE ON public.fotos_orcamento
  FOR EACH ROW EXECUTE FUNCTION app.fotos_orcamento_transicao();

-- ---------------------------------------------------------------------------------------------
-- 5. public.avisos_dono: tipo novo 'orcamento', reaproveitando os motivos
-- ---------------------------------------------------------------------------------------------

-- Por que NAO usar 'precisa_do_dono' com motivo 'orcamento': esse tipo tem o indice "um aberto por
-- conversa" e e resolvido em bloco por liberarConversa. Um segundo orcamento na mesma conversa, ou
-- uma reclamacao depois de um orcamento, bateria no indice unico, e liberar a conversa resolveria
-- o aviso do orcamento sem o dono ter dado o valor.
ALTER TABLE public.avisos_dono ADD COLUMN orcamento_id uuid;
ALTER TABLE public.avisos_dono ADD CONSTRAINT avisos_dono_orcamento_fk
  FOREIGN KEY (empresa_id, orcamento_id) REFERENCES public.orcamentos (empresa_id, id);
-- Os nomes ficam iguais: a ordem dos CHECK (alfabetica) nao muda.
ALTER TABLE public.avisos_dono DROP CONSTRAINT avisos_dono_tipo_valido;
ALTER TABLE public.avisos_dono ADD CONSTRAINT avisos_dono_tipo_valido
  CHECK (tipo IN ('precisa_do_dono', 'cota_80', 'cota_100', 'orcamento'));
ALTER TABLE public.avisos_dono DROP CONSTRAINT avisos_dono_forma_do_tipo;
ALTER TABLE public.avisos_dono ADD CONSTRAINT avisos_dono_forma_do_tipo CHECK (
  (tipo = 'precisa_do_dono' AND conversa_id IS NOT NULL AND motivo IS NOT NULL
     AND referencia_mes IS NULL AND orcamento_id IS NULL)
  OR (tipo IN ('cota_80', 'cota_100') AND referencia_mes IS NOT NULL AND resumo IS NULL
     AND orcamento_id IS NULL)
  OR (tipo = 'orcamento' AND conversa_id IS NOT NULL AND orcamento_id IS NOT NULL
     AND motivo IS NOT NULL AND motivo IN ('orcamento', 'desconto')
     AND referencia_mes IS NULL AND resumo IS NULL));
CREATE UNIQUE INDEX avisos_dono_um_por_orcamento_idx ON public.avisos_dono (empresa_id, orcamento_id)
  WHERE tipo = 'orcamento';
-- Nenhum trigger novo e nenhum GRANT novo em avisos_dono.

-- ---------------------------------------------------------------------------------------------
-- 6. conversas.orcamentos_ligados e propostas_agendamento.orcamento_id
-- ---------------------------------------------------------------------------------------------

-- Congelado na abertura da conversa (como contexto_empresa); sem GRANT UPDATE.
ALTER TABLE public.conversas ADD COLUMN orcamentos_ligados boolean NOT NULL DEFAULT false;

ALTER TABLE public.propostas_agendamento ADD COLUMN orcamento_id uuid;
ALTER TABLE public.propostas_agendamento ADD CONSTRAINT propostas_orcamento_fk
  FOREIGN KEY (empresa_id, orcamento_id) REFERENCES public.orcamentos (empresa_id, id);
ALTER TABLE public.propostas_agendamento ADD CONSTRAINT propostas_orcamento_so_marcar
  CHECK (orcamento_id IS NULL OR tipo = 'marcar');
-- Um orcamento aceito serve para um agendamento so.
CREATE UNIQUE INDEX propostas_orcamento_usado_idx
  ON public.propostas_agendamento (empresa_id, orcamento_id)
  WHERE estado = 'confirmada' AND orcamento_id IS NOT NULL;

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao. So acrescenta; reverter e recriar o
-- banco de desenvolvimento. Nao reverter o codigo mantendo orcamentos 'enviado' ou 'aceito': o
-- codigo antigo nao conhece o tipo de aviso 'orcamento' nem o preco vindo do orcamento.
