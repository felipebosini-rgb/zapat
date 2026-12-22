-- migrate:up

-- Fatia A1 (PR A, personalizacao): aparencia da empresa. O padrao (estilo 'firme', cor nula) e o visual de hoje:
-- nenhuma empresa muda de cara ao rodar esta migracao. A cor (cor_principal) e nula quando o dono nao escolheu uma;
-- o formato e conferido no banco, alem de conferido no app (lerCor), por R21: nunca vira CSS sem validacao.
ALTER TABLE public.empresas ADD COLUMN estilo text NOT NULL DEFAULT 'firme'
  CONSTRAINT empresas_estilo_valido CHECK (estilo IN ('firme', 'delicado'));
ALTER TABLE public.empresas ADD COLUMN cor_principal text
  CONSTRAINT empresas_cor_principal_valida CHECK (cor_principal ~ '^#[0-9a-f]{6}$');

-- Concessao por coluna, como nas outras colunas editaveis do painel (ver 20261218000002). O gatilho de
-- auditoria ja grava toda coluna (to_jsonb), entao nada muda na auditoria.
GRANT UPDATE (estilo, cor_principal) ON public.empresas TO zapat_app;

-- migrate:down
-- Migracoes so para frente (premissas, secao 8): sem reversao. Reverter e recriar o banco de desenvolvimento.
