-- migrate:up

CREATE TABLE public.empresas (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  nome text NOT NULL,
  fuso_horario text NOT NULL DEFAULT 'America/Sao_Paulo',
  ativo boolean NOT NULL DEFAULT true,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

-- Aqui a chave e id (nao empresa_id), entao a politica e escrita a mao.
ALTER TABLE public.empresas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.empresas FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_empresa ON public.empresas FOR ALL
  USING (id = (SELECT app.empresa_atual()))
  WITH CHECK (id = (SELECT app.empresa_atual()));

-- A aplicacao so le e atualiza a propria empresa; nao cria, nao apaga, nao trunca.
GRANT SELECT, UPDATE ON public.empresas TO zapat_app;

-- migrate:down
-- Migrações só para frente (premissas, seção 8): sem reversão.
