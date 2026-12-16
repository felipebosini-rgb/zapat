-- migrate:up

-- Fatia 1.2b: configuracao da empresa pelo painel (servicos, horarios de funcionamento, endereco).

-- ---------------------------------------------------------------------------------------------
-- Empresa: endereco opcional
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.empresas ADD COLUMN endereco text;

-- O app so altera as colunas editaveis pelo painel. `id` fica na lista para a RLS (WITH CHECK)
-- continuar sendo quem recusa a troca de empresa; `ativo` e `criado_em` ficam fora.
REVOKE UPDATE ON public.empresas FROM zapat_app;
GRANT UPDATE (id, nome, endereco, fuso_horario) ON public.empresas TO zapat_app;
ALTER TABLE public.empresas ADD CONSTRAINT empresas_endereco_valido
  CHECK (endereco IS NULL OR (endereco = btrim(endereco) AND endereco <> '' AND length(endereco) <= 300));

CREATE TRIGGER empresas_atualizado_em BEFORE UPDATE ON public.empresas
  FOR EACH ROW EXECUTE FUNCTION app.tocar_atualizado_em();
CREATE TRIGGER empresas_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.empresas
  FOR EACH ROW EXECUTE FUNCTION app.auditar('id');

-- ---------------------------------------------------------------------------------------------
-- Servicos: nunca apagados (so desativados, para nao quebrar historico nem agenda futura)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.servicos (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  nome text NOT NULL,
  descricao text,
  duracao_min integer NOT NULL,
  -- Dinheiro sempre em centavos inteiros, nunca ponto flutuante (R13).
  preco_centavos integer NOT NULL,
  ativo boolean NOT NULL DEFAULT true,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  -- Base das FKs compostas da agenda (fatia 1.3): ver docs/banco.md.
  CONSTRAINT servicos_empresa_id_key UNIQUE (empresa_id, id),
  CONSTRAINT servicos_nome_valido CHECK (nome = btrim(nome) AND nome <> '' AND length(nome) <= 120),
  CONSTRAINT servicos_descricao_valida CHECK (
    descricao IS NULL OR (descricao = btrim(descricao) AND descricao <> '' AND length(descricao) <= 500)),
  CONSTRAINT servicos_duracao_valida CHECK (duracao_min BETWEEN 5 AND 720),
  -- De R$ 0,00 a R$ 1.000.000,00.
  CONSTRAINT servicos_preco_valido CHECK (preco_centavos BETWEEN 0 AND 100000000)
);
-- Nome unico por empresa, sem diferenciar maiusculas (inclui os desativados: reativar nao colide).
CREATE UNIQUE INDEX servicos_empresa_nome_idx ON public.servicos (empresa_id, lower(nome));

SELECT app.aplicar_rls_empresa('public.servicos');

-- Sem DELETE: servico nao se apaga.
GRANT SELECT, INSERT, UPDATE ON public.servicos TO zapat_app;

CREATE TRIGGER servicos_atualizado_em BEFORE UPDATE ON public.servicos
  FOR EACH ROW EXECUTE FUNCTION app.tocar_atualizado_em();
CREATE TRIGGER servicos_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.servicos
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

-- ---------------------------------------------------------------------------------------------
-- Horarios de funcionamento: a semana inteira e substituida de uma vez (DELETE + INSERT)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.horarios_funcionamento (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  empresa_id uuid NOT NULL REFERENCES public.empresas (id),
  -- 0 = domingo ... 6 = sabado.
  dia_semana smallint NOT NULL CHECK (dia_semana BETWEEN 0 AND 6),
  inicio time NOT NULL,
  fim time NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT horarios_inicio_antes_do_fim CHECK (inicio < fim)
);
CREATE INDEX horarios_empresa_dia_idx ON public.horarios_funcionamento (empresa_id, dia_semana, inicio);

SELECT app.aplicar_rls_empresa('public.horarios_funcionamento');

-- Sem UPDATE: a semana e substituida (DELETE + INSERT), e cada passo fica na auditoria.
GRANT SELECT, INSERT, DELETE ON public.horarios_funcionamento TO zapat_app;

-- Defesa em profundidade: dois intervalos do mesmo dia nunca se sobrepoem (a aplicacao valida
-- antes e serializa as gravacoes da empresa; aqui o banco recusa o que passar). Intervalos que so
-- se encostam (12:00 e 12:00) nao se sobrepoem. Roda como quem grava, entao a RLS limita a leitura
-- a propria empresa.
CREATE FUNCTION app.horarios_sem_sobreposicao() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog
  AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.horarios_funcionamento h
     WHERE h.empresa_id = NEW.empresa_id AND h.dia_semana = NEW.dia_semana
       AND h.id <> NEW.id AND h.inicio < NEW.fim AND h.fim > NEW.inicio
  ) THEN
    RAISE EXCEPTION 'horarios_sobrepostos' USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.horarios_sem_sobreposicao() FROM PUBLIC;

CREATE TRIGGER horarios_sobreposicao BEFORE INSERT OR UPDATE ON public.horarios_funcionamento
  FOR EACH ROW EXECUTE FUNCTION app.horarios_sem_sobreposicao();
CREATE TRIGGER horarios_auditoria AFTER INSERT OR UPDATE OR DELETE ON public.horarios_funcionamento
  FOR EACH ROW EXECUTE FUNCTION app.auditar();

-- migrate:down
-- Migrações só para frente (premissas, seção 8): sem reversão.
