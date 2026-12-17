-- migrate:up

-- Fatia 2.5a: financeiro simples (banco e regras, sem telas). So ACRESCENTA: nenhuma tabela
-- existente muda, nenhum dado e convertido e o codigo anterior continua funcionando com ela.
-- Pecas:
--   1. categorias_financeiras (so as criadas pelo dono; as prontas sao chaves fixas nos CHECK);
--   2. contas_fixas (molde: nada e gravado antes do "Paguei");
--   3. contas_avulsas ("Conta para pagar"; o estado e derivado dos lancamentos);
--   4. financeiro_config (taxas do cartao, em pontos-base);
--   5. lancamentos (R13: centavos inteiros; R14: so INSERT, imutavel ate para o dono do banco);
--   6. as 5 funcoes de trigger novas (SECURITY INVOKER, search_path = pg_catalog, sem EXECUTE para
--      PUBLIC nem para o app).
-- Regras de sempre: empresa_id NOT NULL, RLS com app.aplicar_rls_empresa, UNIQUE (empresa_id, id),
-- chaves estrangeiras compostas (a FK simples nao passa pela RLS), um GRANT por tabela, nunca
-- DELETE nem TRUNCATE para o app. Todo CHECK que compara coluna anulavel traz IS NOT NULL
-- explicito (um CHECK que da NULL PASSA).
-- Os atores de sistema barrados no financeiro ('...0001' link publico e '...0002' secretaria) sao
-- os literais de src/dominio/atores.ts (o teste FB10 confere que batem).
-- A descricao do lancamento e da conta avulsa fica em bytea CIFRADO pela aplicacao (padrao da
-- 1.3c: byte 0 = 0x01, 33 bytes de sobrecarga, fator 3 por caractere); o banco so confere o formato.

-- ---------------------------------------------------------------------------------------------
-- 1. public.categorias_financeiras (as do dono; nunca se apaga: desativa)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.categorias_financeiras (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  tipo text NOT NULL,
  nome text NOT NULL,
  ativa boolean NOT NULL DEFAULT true,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  -- Base da FK com tipo: categoria de entrada nunca entra numa saida.
  CONSTRAINT categorias_financeiras_empresa_id_tipo_key UNIQUE (empresa_id, id, tipo),
  CONSTRAINT categorias_financeiras_tipo_valido CHECK (tipo IN ('entrou', 'saiu')),
  CONSTRAINT categorias_financeiras_nome_valido CHECK (
    nome = btrim(nome) AND nome <> '' AND char_length(nome) <= 40)
);
CREATE UNIQUE INDEX categorias_financeiras_nome_idx
  ON public.categorias_financeiras (empresa_id, lower(nome));

SELECT app.aplicar_rls_empresa('public.categorias_financeiras');
GRANT SELECT, INSERT ON public.categorias_financeiras TO zapat_app;
-- O tipo nunca muda; so o nome e se esta ativa.
GRANT UPDATE (nome, ativa) ON public.categorias_financeiras TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- 2. public.contas_fixas (molde)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.contas_fixas (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  nome text NOT NULL,
  -- So para reaproveitar a FK composta com tipo: conta fixa e sempre saida.
  tipo text NOT NULL DEFAULT 'saiu',
  categoria_padrao text,
  categoria_id uuid,
  dia_vencimento smallint NOT NULL,
  valor_aproximado_centavos integer,
  ativa boolean NOT NULL DEFAULT true,
  -- Mes (dia 1) em que o molde passa a valer.
  inicio_mes date NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contas_fixas_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT contas_fixas_categoria_fk FOREIGN KEY (empresa_id, categoria_id, tipo)
    REFERENCES public.categorias_financeiras (empresa_id, id, tipo),
  CONSTRAINT contas_fixas_nome_valido CHECK (
    nome = btrim(nome) AND nome <> '' AND char_length(nome) <= 60),
  CONSTRAINT contas_fixas_tipo_saida CHECK (tipo = 'saiu'),
  CONSTRAINT contas_fixas_uma_categoria CHECK ((categoria_padrao IS NULL) <> (categoria_id IS NULL)),
  CONSTRAINT contas_fixas_categoria_padrao_valida CHECK (categoria_padrao IS NULL
    OR categoria_padrao IN ('aluguel', 'luz_agua_internet', 'produtos_material', 'funcionarios',
                            'impostos_taxas', 'taxa_cartao', 'retirada_dono', 'outras_saidas')),
  CONSTRAINT contas_fixas_dia_valido CHECK (dia_vencimento BETWEEN 1 AND 31),
  CONSTRAINT contas_fixas_valor_valido CHECK (
    valor_aproximado_centavos IS NULL OR valor_aproximado_centavos BETWEEN 1 AND 100000000),
  CONSTRAINT contas_fixas_inicio_dia_1 CHECK (extract(day FROM inicio_mes) = 1)
);
CREATE UNIQUE INDEX contas_fixas_nome_idx ON public.contas_fixas (empresa_id, lower(nome));

SELECT app.aplicar_rls_empresa('public.contas_fixas');
GRANT SELECT, INSERT ON public.contas_fixas TO zapat_app;
GRANT UPDATE (nome, categoria_padrao, categoria_id, dia_vencimento, valor_aproximado_centavos, ativa)
  ON public.contas_fixas TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- 3. public.contas_avulsas ("Conta para pagar")
-- ---------------------------------------------------------------------------------------------
-- O estado e DERIVADO: paga = existe lancamento ativo (nao desfeito) com conta_avulsa_id; cancelada
-- = cancelada_em nao nulo; senao aberta (atrasada se o vencimento passou). Nao ha coluna de status
-- para ficar fora de sincronia: desfazer o pagamento reabre a conta sozinho.

CREATE TABLE public.contas_avulsas (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  -- Ate 120 caracteres cifrados: 33 + 3 * 120 = 393 bytes.
  descricao bytea NOT NULL,
  tipo text NOT NULL DEFAULT 'saiu',
  categoria_padrao text,
  categoria_id uuid,
  valor_centavos integer NOT NULL,
  vencimento date NOT NULL,
  cancelada_em timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contas_avulsas_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT contas_avulsas_categoria_fk FOREIGN KEY (empresa_id, categoria_id, tipo)
    REFERENCES public.categorias_financeiras (empresa_id, id, tipo),
  CONSTRAINT contas_avulsas_descricao_cifrada CHECK (
    octet_length(descricao) BETWEEN 34 AND 393 AND substring(descricao FROM 1 FOR 1) = '\x01'::bytea),
  CONSTRAINT contas_avulsas_tipo_saida CHECK (tipo = 'saiu'),
  CONSTRAINT contas_avulsas_uma_categoria CHECK ((categoria_padrao IS NULL) <> (categoria_id IS NULL)),
  CONSTRAINT contas_avulsas_categoria_padrao_valida CHECK (categoria_padrao IS NULL
    OR categoria_padrao IN ('aluguel', 'luz_agua_internet', 'produtos_material', 'funcionarios',
                            'impostos_taxas', 'taxa_cartao', 'retirada_dono', 'outras_saidas')),
  CONSTRAINT contas_avulsas_valor_valido CHECK (valor_centavos BETWEEN 1 AND 100000000)
);
CREATE INDEX contas_avulsas_vencimento_idx ON public.contas_avulsas (empresa_id, vencimento);

SELECT app.aplicar_rls_empresa('public.contas_avulsas');
GRANT SELECT, INSERT ON public.contas_avulsas TO zapat_app;
GRANT UPDATE (descricao, categoria_padrao, categoria_id, valor_centavos, vencimento, cancelada_em)
  ON public.contas_avulsas TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- 4. public.financeiro_config (taxas do cartao, em pontos-base: 1,99 % = 199)
-- ---------------------------------------------------------------------------------------------
-- Sem linha ou com NULL: taxa em branco, nada e descontado. Zero tambem nao desconta. A taxa usada
-- fica gravada no proprio lancamento (taxa_bp): mudar a taxa depois nao altera lancamentos antigos.

CREATE TABLE public.financeiro_config (
  empresa_id uuid PRIMARY KEY REFERENCES public.empresas (id),
  taxa_debito_bp integer,
  taxa_credito_bp integer,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT financeiro_config_taxa_debito_valida CHECK (
    taxa_debito_bp IS NULL OR taxa_debito_bp BETWEEN 0 AND 2000),
  CONSTRAINT financeiro_config_taxa_credito_valida CHECK (
    taxa_credito_bp IS NULL OR taxa_credito_bp BETWEEN 0 AND 2000)
);

SELECT app.aplicar_rls_empresa('public.financeiro_config');
GRANT SELECT, INSERT ON public.financeiro_config TO zapat_app;
GRANT UPDATE (taxa_debito_bp, taxa_credito_bp) ON public.financeiro_config TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- 5. public.lancamentos (R13 e R14)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.lancamentos (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  tipo text NOT NULL,
  -- R13: centavos inteiros, de R$ 0,01 a R$ 1.000.000,00.
  valor_centavos integer NOT NULL,
  -- Dia LOCAL (fuso da empresa) em que o dinheiro entrou ou saiu. O fuso so serve para saber qual
  -- e o "hoje" da empresa: mudar o fuso depois nao muda o mes de nenhum lancamento.
  data date NOT NULL,
  forma text NOT NULL,
  -- Categoria pronta (chave fixa) OU criada pelo dono: exatamente uma das duas.
  categoria_padrao text,
  categoria_id uuid,
  descricao bytea,
  origem text NOT NULL,
  -- "Desfazer": aponta o original (uma linha de estorno copia o original).
  estorno_de uuid,
  agendamento_id uuid,
  conta_fixa_id uuid,
  referencia_mes date,
  conta_avulsa_id uuid,
  -- 1o, 2o... pagamento do mesmo vinculo; quem define e o banco (trigger).
  vez smallint,
  taxa_de uuid,
  taxa_bp integer,
  -- Quem preenche e o banco, com app.ator_id.
  autor_id uuid NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT lancamentos_empresa_id_key UNIQUE (empresa_id, id),
  -- Nao se desfaz duas vezes.
  CONSTRAINT lancamentos_estorno_de_key UNIQUE (empresa_id, estorno_de),
  CONSTRAINT lancamentos_estorno_de_fk FOREIGN KEY (empresa_id, estorno_de)
    REFERENCES public.lancamentos (empresa_id, id),
  CONSTRAINT lancamentos_taxa_de_fk FOREIGN KEY (empresa_id, taxa_de)
    REFERENCES public.lancamentos (empresa_id, id),
  CONSTRAINT lancamentos_agendamento_fk FOREIGN KEY (empresa_id, agendamento_id)
    REFERENCES public.agendamentos (empresa_id, id),
  CONSTRAINT lancamentos_conta_fixa_fk FOREIGN KEY (empresa_id, conta_fixa_id)
    REFERENCES public.contas_fixas (empresa_id, id),
  CONSTRAINT lancamentos_conta_avulsa_fk FOREIGN KEY (empresa_id, conta_avulsa_id)
    REFERENCES public.contas_avulsas (empresa_id, id),
  -- Categoria do tipo errado nao entra (a FK leva o tipo junto).
  CONSTRAINT lancamentos_categoria_fk FOREIGN KEY (empresa_id, categoria_id, tipo)
    REFERENCES public.categorias_financeiras (empresa_id, id, tipo),
  CONSTRAINT lancamentos_tipo_valido CHECK (tipo IN ('entrou', 'saiu')),
  CONSTRAINT lancamentos_valor_valido CHECK (valor_centavos BETWEEN 1 AND 100000000),
  CONSTRAINT lancamentos_forma_valida CHECK (
    forma IN ('dinheiro', 'pix', 'cartao_debito', 'cartao_credito', 'boleto')),
  CONSTRAINT lancamentos_origem_valida CHECK (
    origem IN ('manual', 'atendimento', 'conta_fixa', 'conta_avulsa', 'taxa_cartao')),
  CONSTRAINT lancamentos_uma_categoria CHECK ((categoria_padrao IS NULL) <> (categoria_id IS NULL)),
  CONSTRAINT lancamentos_categoria_padrao_valida CHECK (categoria_padrao IS NULL
    OR (tipo = 'entrou' AND categoria_padrao IN ('atendimentos', 'venda_produtos', 'outras_entradas'))
    OR (tipo = 'saiu' AND categoria_padrao IN ('aluguel', 'luz_agua_internet', 'produtos_material',
        'funcionarios', 'impostos_taxas', 'taxa_cartao', 'retirada_dono', 'outras_saidas'))),
  -- Ate 200 caracteres cifrados: 33 + 3 * 200 = 633 bytes.
  CONSTRAINT lancamentos_descricao_cifrada CHECK (descricao IS NULL OR (
    octet_length(descricao) BETWEEN 34 AND 633 AND substring(descricao FROM 1 FOR 1) = '\x01'::bytea)),
  CONSTRAINT lancamentos_estorno_outro CHECK (estorno_de IS NULL OR estorno_de <> id),
  -- Uma alternativa por origem; cada vinculo que nao pertence a origem fica NULL.
  CONSTRAINT lancamentos_origem_coerente CHECK (
    (origem = 'manual'
      AND agendamento_id IS NULL AND conta_fixa_id IS NULL AND referencia_mes IS NULL
      AND conta_avulsa_id IS NULL AND vez IS NULL AND taxa_de IS NULL AND taxa_bp IS NULL)
    OR (origem = 'atendimento' AND tipo = 'entrou'
      AND agendamento_id IS NOT NULL AND vez IS NOT NULL AND vez >= 1
      AND conta_fixa_id IS NULL AND referencia_mes IS NULL AND conta_avulsa_id IS NULL
      AND taxa_de IS NULL AND taxa_bp IS NULL)
    OR (origem = 'conta_fixa' AND tipo = 'saiu'
      AND conta_fixa_id IS NOT NULL AND referencia_mes IS NOT NULL
      AND extract(day FROM referencia_mes) = 1 AND vez IS NOT NULL AND vez >= 1
      AND agendamento_id IS NULL AND conta_avulsa_id IS NULL
      AND taxa_de IS NULL AND taxa_bp IS NULL)
    OR (origem = 'conta_avulsa' AND tipo = 'saiu'
      AND conta_avulsa_id IS NOT NULL AND vez IS NOT NULL AND vez >= 1
      AND agendamento_id IS NULL AND conta_fixa_id IS NULL AND referencia_mes IS NULL
      AND taxa_de IS NULL AND taxa_bp IS NULL)
    OR (origem = 'taxa_cartao' AND tipo = 'saiu'
      AND categoria_padrao IS NOT NULL AND categoria_padrao = 'taxa_cartao'
      AND forma IN ('cartao_debito', 'cartao_credito')
      AND taxa_de IS NOT NULL AND taxa_bp IS NOT NULL AND taxa_bp BETWEEN 1 AND 2000
      AND vez IS NULL AND agendamento_id IS NULL AND conta_fixa_id IS NULL
      AND referencia_mes IS NULL AND conta_avulsa_id IS NULL))
);

-- Balanco e lista do mes.
CREATE INDEX lancamentos_mes_idx ON public.lancamentos (empresa_id, data);
-- Um pagamento ATIVO por vinculo: a garantia de concorrencia e destes indices (a trigger so calcula
-- a vez). As linhas de estorno ficam fora (copiam a vez do original).
CREATE UNIQUE INDEX lancamentos_atendimento_vez_key
  ON public.lancamentos (empresa_id, agendamento_id, vez)
  WHERE origem = 'atendimento' AND estorno_de IS NULL;
CREATE UNIQUE INDEX lancamentos_conta_fixa_vez_key
  ON public.lancamentos (empresa_id, conta_fixa_id, referencia_mes, vez)
  WHERE origem = 'conta_fixa' AND estorno_de IS NULL;
CREATE UNIQUE INDEX lancamentos_conta_avulsa_vez_key
  ON public.lancamentos (empresa_id, conta_avulsa_id, vez)
  WHERE origem = 'conta_avulsa' AND estorno_de IS NULL;
-- Uma taxa por entrada.
CREATE UNIQUE INDEX lancamentos_taxa_de_key
  ON public.lancamentos (empresa_id, taxa_de)
  WHERE origem = 'taxa_cartao' AND estorno_de IS NULL;
CREATE INDEX lancamentos_categoria_idx
  ON public.lancamentos (empresa_id, categoria_id) WHERE categoria_id IS NOT NULL;

SELECT app.aplicar_rls_empresa('public.lancamentos');
-- R14: so SELECT e INSERT. Nenhum UPDATE (nem por coluna), nenhum DELETE, nenhum TRUNCATE.
GRANT SELECT, INSERT ON public.lancamentos TO zapat_app;

-- ---------------------------------------------------------------------------------------------
-- 6. Funcoes de trigger (SECURITY INVOKER, search_path = pg_catalog, sem EXECUTE para o app)
-- ---------------------------------------------------------------------------------------------

-- O financeiro e do dono (R15): o link publico e a secretaria nunca gravam nele. Vale para as 5
-- tabelas. (O banco nao conhece o papel da conta, entao o papel e conferido no servico.)
CREATE FUNCTION app.financeiro_ator_pessoa() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid IN (
       '00000000-0000-4000-8000-000000000001'::uuid,
       '00000000-0000-4000-8000-000000000002'::uuid) THEN
    RAISE EXCEPTION 'ator_de_sistema_no_financeiro' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.financeiro_ator_pessoa() FROM PUBLIC;

-- R14: lancamento nao se edita nem se apaga, nem pelo dono do banco (como agendamento_sem_apagar).
CREATE FUNCTION app.lancamento_imutavel() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  RAISE EXCEPTION 'lancamento_imutavel' USING ERRCODE = '42501';
END
$$;
REVOKE ALL ON FUNCTION app.lancamento_imutavel() FROM PUBLIC;

-- Antes de inserir um lancamento (BEFORE INSERT), nesta ordem:
--   1. autor: sempre o ator da transacao (o que o app mandar e ignorado);
--   2. desfazer (estorno_de nao nulo): confere o original e COPIA dele tudo, inclusive a data
--      (decisao 1 da 2.5a); so a descricao (motivo) vem do app; depois retorna;
--   3. vinculo e "vez" (atendimento, conta fixa no mes, conta avulsa): um pagamento ativo por
--      vinculo; a vez e a contagem de linhas que nao sao estorno, mais 1. Dois pedidos simultaneos
--      calculam a mesma vez e o indice unico recusa o segundo (a garantia e do indice);
--   4. taxa do cartao: a entrada precisa ser de cartao e ativa, e o valor tem de ser exatamente
--      (valor * taxa_bp + 5000) / 10000 (meio para cima, igual ao pct do TypeScript).
-- Toda recusa leva CONSTRAINT = '<nome>' para o servico mapear o motivo pelo nome.
CREATE FUNCTION app.lancamento_antes_de_inserir() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
DECLARE
  v_orig public.lancamentos%ROWTYPE;
  v_ent public.lancamentos%ROWTYPE;
  v_total integer;
  v_ativos integer;
  v_cancelada timestamptz;
BEGIN
  -- 1. autor
  NEW.autor_id := nullif(pg_catalog.current_setting('app.ator_id', true), '')::uuid;
  -- O momento da gravação é do banco, nunca do app (o dia em que se desfez fica aqui).
  NEW.criado_em := pg_catalog.now();

  -- 2. desfazer
  IF NEW.estorno_de IS NOT NULL THEN
    SELECT * INTO v_orig FROM public.lancamentos l
     WHERE l.empresa_id = NEW.empresa_id AND l.id = NEW.estorno_de;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'lancamentos_estorno_de_fk'
        USING ERRCODE = '23503', CONSTRAINT = 'lancamentos_estorno_de_fk';
    END IF;
    IF v_orig.estorno_de IS NOT NULL THEN
      RAISE EXCEPTION 'lancamentos_estorno_de_original'
        USING ERRCODE = '23514', CONSTRAINT = 'lancamentos_estorno_de_original';
    END IF;
    IF v_orig.origem = 'taxa_cartao' AND NOT EXISTS (
         SELECT 1 FROM public.lancamentos e
          WHERE e.empresa_id = v_orig.empresa_id AND e.estorno_de = v_orig.taxa_de) THEN
      RAISE EXCEPTION 'lancamentos_taxa_com_a_entrada'
        USING ERRCODE = '23514', CONSTRAINT = 'lancamentos_taxa_com_a_entrada';
    END IF;
    NEW.tipo := v_orig.tipo;
    NEW.valor_centavos := v_orig.valor_centavos;
    NEW.data := v_orig.data;
    NEW.forma := v_orig.forma;
    NEW.categoria_padrao := v_orig.categoria_padrao;
    NEW.categoria_id := v_orig.categoria_id;
    NEW.origem := v_orig.origem;
    NEW.agendamento_id := v_orig.agendamento_id;
    NEW.conta_fixa_id := v_orig.conta_fixa_id;
    NEW.referencia_mes := v_orig.referencia_mes;
    NEW.conta_avulsa_id := v_orig.conta_avulsa_id;
    NEW.vez := v_orig.vez;
    NEW.taxa_de := v_orig.taxa_de;
    NEW.taxa_bp := v_orig.taxa_bp;
    RETURN NEW;
  END IF;

  -- 3. vinculo e vez
  IF NEW.origem = 'atendimento' THEN
    SELECT pg_catalog.count(*)::integer,
           (pg_catalog.count(*) FILTER (WHERE NOT EXISTS (
              SELECT 1 FROM public.lancamentos e
               WHERE e.empresa_id = l.empresa_id AND e.estorno_de = l.id)))::integer
      INTO v_total, v_ativos
      FROM public.lancamentos l
     WHERE l.empresa_id = NEW.empresa_id AND l.origem = 'atendimento'
       AND l.agendamento_id = NEW.agendamento_id AND l.estorno_de IS NULL;
  ELSIF NEW.origem = 'conta_fixa' THEN
    SELECT pg_catalog.count(*)::integer,
           (pg_catalog.count(*) FILTER (WHERE NOT EXISTS (
              SELECT 1 FROM public.lancamentos e
               WHERE e.empresa_id = l.empresa_id AND e.estorno_de = l.id)))::integer
      INTO v_total, v_ativos
      FROM public.lancamentos l
     WHERE l.empresa_id = NEW.empresa_id AND l.origem = 'conta_fixa'
       AND l.conta_fixa_id = NEW.conta_fixa_id AND l.referencia_mes = NEW.referencia_mes
       AND l.estorno_de IS NULL;
  ELSIF NEW.origem = 'conta_avulsa' THEN
    -- A trava faz "pagar" e "cancelar" ao mesmo tempo ficarem em fila: quem chegar depois ve o
    -- resultado do outro (o UPDATE da conta tambem confere se ja ha pagamento ativo).
    SELECT c.cancelada_em INTO v_cancelada FROM public.contas_avulsas c
     WHERE c.empresa_id = NEW.empresa_id AND c.id = NEW.conta_avulsa_id FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'lancamentos_conta_avulsa_fk'
        USING ERRCODE = '23503', CONSTRAINT = 'lancamentos_conta_avulsa_fk';
    END IF;
    IF v_cancelada IS NOT NULL THEN
      RAISE EXCEPTION 'lancamentos_conta_indisponivel'
        USING ERRCODE = '23514', CONSTRAINT = 'lancamentos_conta_indisponivel';
    END IF;
    SELECT pg_catalog.count(*)::integer,
           (pg_catalog.count(*) FILTER (WHERE NOT EXISTS (
              SELECT 1 FROM public.lancamentos e
               WHERE e.empresa_id = l.empresa_id AND e.estorno_de = l.id)))::integer
      INTO v_total, v_ativos
      FROM public.lancamentos l
     WHERE l.empresa_id = NEW.empresa_id AND l.origem = 'conta_avulsa'
       AND l.conta_avulsa_id = NEW.conta_avulsa_id AND l.estorno_de IS NULL;
  END IF;
  IF NEW.origem IN ('atendimento', 'conta_fixa', 'conta_avulsa') THEN
    IF v_ativos > 0 THEN
      RAISE EXCEPTION 'lancamentos_vinculo_ativo'
        USING ERRCODE = '23505', CONSTRAINT = 'lancamentos_vinculo_ativo';
    END IF;
    NEW.vez := v_total + 1;
  END IF;

  -- 4. taxa do cartao
  IF NEW.origem = 'taxa_cartao' THEN
    SELECT * INTO v_ent FROM public.lancamentos l
     WHERE l.empresa_id = NEW.empresa_id AND l.id = NEW.taxa_de;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'lancamentos_taxa_de_fk'
        USING ERRCODE = '23503', CONSTRAINT = 'lancamentos_taxa_de_fk';
    END IF;
    IF v_ent.tipo IS DISTINCT FROM 'entrou'
       OR v_ent.forma NOT IN ('cartao_debito', 'cartao_credito')
       OR v_ent.estorno_de IS NOT NULL
       OR v_ent.origem = 'taxa_cartao'
       OR EXISTS (SELECT 1 FROM public.lancamentos e
                   WHERE e.empresa_id = v_ent.empresa_id AND e.estorno_de = v_ent.id)
       OR NEW.forma IS DISTINCT FROM v_ent.forma
       OR NEW.data IS DISTINCT FROM v_ent.data
       OR NEW.valor_centavos IS DISTINCT FROM
          ((v_ent.valor_centavos::bigint * NEW.taxa_bp + 5000) / 10000) THEN
      RAISE EXCEPTION 'lancamentos_taxa_exata'
        USING ERRCODE = '23514', CONSTRAINT = 'lancamentos_taxa_exata';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.lancamento_antes_de_inserir() FROM PUBLIC;

-- Desfazer a entrada tambem desfaz a taxa (AFTER INSERT): quando a linha nova e estorno de algo que
-- nao e taxa, grava o estorno da taxa ativa ligada ao original. O INSERT passa de novo pelos
-- triggers 0, 1 e 2 (na etapa 2 a entrada ja aparece como desfeita, porque o trigger AFTER enxerga
-- a linha recem-inserida). Quem tenta desfazer so a taxa e recusado pela etapa 2.
CREATE FUNCTION app.lancamento_estornar_taxa() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF NEW.estorno_de IS NOT NULL AND NEW.origem <> 'taxa_cartao' THEN
    INSERT INTO public.lancamentos
      (empresa_id, tipo, valor_centavos, data, forma, categoria_padrao, categoria_id, descricao,
       origem, estorno_de, taxa_de, taxa_bp, autor_id)
    SELECT t.empresa_id, t.tipo, t.valor_centavos, t.data, t.forma, t.categoria_padrao,
           t.categoria_id, NEW.descricao, t.origem, t.id, t.taxa_de, t.taxa_bp, NEW.autor_id
      FROM public.lancamentos t
     WHERE t.empresa_id = NEW.empresa_id AND t.origem = 'taxa_cartao'
       AND t.taxa_de = NEW.estorno_de AND t.estorno_de IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.lancamentos e
                        WHERE e.empresa_id = t.empresa_id AND e.estorno_de = t.id);
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.lancamento_estornar_taxa() FROM PUBLIC;

-- Conta avulsa com pagamento ativo nao muda nem e cancelada (para mudar, primeiro desfaz o
-- pagamento). VOLATILE (o padrao do plpgsql): depois da trava da linha, enxerga o pagamento que
-- uma transacao concorrente acabou de confirmar. Junto com o FOR SHARE da etapa 3, pagar e
-- cancelar ao mesmo tempo terminam em um so dos dois.
CREATE FUNCTION app.conta_avulsa_sem_pagamento() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.lancamentos l
     WHERE l.empresa_id = OLD.empresa_id AND l.origem = 'conta_avulsa'
       AND l.conta_avulsa_id = OLD.id AND l.estorno_de IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.lancamentos e
                        WHERE e.empresa_id = l.empresa_id AND e.estorno_de = l.id)
  ) THEN
    RAISE EXCEPTION 'contas_avulsas_paga'
      USING ERRCODE = '23514', CONSTRAINT = 'contas_avulsas_paga';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.conta_avulsa_sem_pagamento() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 7. Triggers (a ordem alfabetica e a ordem de execucao: 0, 1, 2, 3)
-- ---------------------------------------------------------------------------------------------

-- categorias_financeiras
CREATE TRIGGER categorias_financeiras_0_exigir_ator
  BEFORE INSERT OR UPDATE OR DELETE ON public.categorias_financeiras
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER categorias_financeiras_1_ator_pessoa
  BEFORE INSERT OR UPDATE ON public.categorias_financeiras
  FOR EACH ROW EXECUTE FUNCTION app.financeiro_ator_pessoa();
CREATE TRIGGER categorias_financeiras_2_atualizado_em
  BEFORE UPDATE ON public.categorias_financeiras
  FOR EACH ROW EXECUTE FUNCTION app.tocar_atualizado_em();
CREATE TRIGGER categorias_financeiras_auditoria
  AFTER INSERT OR UPDATE OR DELETE ON public.categorias_financeiras
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

-- contas_fixas
CREATE TRIGGER contas_fixas_0_exigir_ator
  BEFORE INSERT OR UPDATE OR DELETE ON public.contas_fixas
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER contas_fixas_1_ator_pessoa
  BEFORE INSERT OR UPDATE ON public.contas_fixas
  FOR EACH ROW EXECUTE FUNCTION app.financeiro_ator_pessoa();
CREATE TRIGGER contas_fixas_2_atualizado_em
  BEFORE UPDATE ON public.contas_fixas
  FOR EACH ROW EXECUTE FUNCTION app.tocar_atualizado_em();
CREATE TRIGGER contas_fixas_auditoria
  AFTER INSERT OR UPDATE OR DELETE ON public.contas_fixas
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

-- contas_avulsas
CREATE TRIGGER contas_avulsas_0_exigir_ator
  BEFORE INSERT OR UPDATE OR DELETE ON public.contas_avulsas
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER contas_avulsas_1_ator_pessoa
  BEFORE INSERT OR UPDATE ON public.contas_avulsas
  FOR EACH ROW EXECUTE FUNCTION app.financeiro_ator_pessoa();
CREATE TRIGGER contas_avulsas_2_atualizado_em
  BEFORE UPDATE ON public.contas_avulsas
  FOR EACH ROW EXECUTE FUNCTION app.tocar_atualizado_em();
CREATE TRIGGER contas_avulsas_3_sem_pagamento
  BEFORE UPDATE ON public.contas_avulsas
  FOR EACH ROW EXECUTE FUNCTION app.conta_avulsa_sem_pagamento();
CREATE TRIGGER contas_avulsas_auditoria
  AFTER INSERT OR UPDATE OR DELETE ON public.contas_avulsas
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

-- financeiro_config
CREATE TRIGGER financeiro_config_0_exigir_ator
  BEFORE INSERT OR UPDATE OR DELETE ON public.financeiro_config
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER financeiro_config_1_ator_pessoa
  BEFORE INSERT OR UPDATE ON public.financeiro_config
  FOR EACH ROW EXECUTE FUNCTION app.financeiro_ator_pessoa();
CREATE TRIGGER financeiro_config_2_atualizado_em
  BEFORE UPDATE ON public.financeiro_config
  FOR EACH ROW EXECUTE FUNCTION app.tocar_atualizado_em();
CREATE TRIGGER financeiro_config_auditoria
  AFTER INSERT OR UPDATE OR DELETE ON public.financeiro_config
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

-- lancamentos (so INSERT na pratica: UPDATE e DELETE sao recusados por lancamentos_3_imutavel)
CREATE TRIGGER lancamentos_0_exigir_ator
  BEFORE INSERT OR UPDATE OR DELETE ON public.lancamentos
  FOR EACH ROW EXECUTE FUNCTION app.exigir_ator();
CREATE TRIGGER lancamentos_1_ator_pessoa
  BEFORE INSERT OR UPDATE ON public.lancamentos
  FOR EACH ROW EXECUTE FUNCTION app.financeiro_ator_pessoa();
CREATE TRIGGER lancamentos_2_inserir
  BEFORE INSERT ON public.lancamentos
  FOR EACH ROW EXECUTE FUNCTION app.lancamento_antes_de_inserir();
CREATE TRIGGER lancamentos_3_imutavel
  BEFORE UPDATE OR DELETE ON public.lancamentos
  FOR EACH ROW EXECUTE FUNCTION app.lancamento_imutavel();
-- A auditoria guarda a linha como esta: a descricao em hexadecimal CIFRADO, nunca o texto.
CREATE TRIGGER lancamentos_auditoria
  AFTER INSERT ON public.lancamentos
  FOR EACH ROW EXECUTE FUNCTION app.auditar();
CREATE TRIGGER lancamentos_estornar_taxa
  AFTER INSERT ON public.lancamentos
  FOR EACH ROW EXECUTE FUNCTION app.lancamento_estornar_taxa();

-- migrate:down
-- Migrações só para frente.
