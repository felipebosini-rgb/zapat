-- migrate:up

-- Fatia 2.5b-1 (financeiro, telas do dia a dia): a chave do pedido.
--
-- "Entrou dinheiro" e "Saiu dinheiro" feitos à mão não têm vínculo (atendimento, conta fixa, conta
-- avulsa), então a proteção da coluna `vez` não os alcança e um toque duplo gravaria duas vezes.
-- Cada formulário leva um número único (`pedido`) gerado pelo servidor ao abrir a página; o banco
-- recusa o segundo lançamento com o mesmo número na mesma empresa (23505, `lancamentos_pedido_key`),
-- e o serviço devolve `ja_lancado`. Só o banco garante isso contra toques simultâneos e contra o
-- reinício do servidor.
--
-- Só ACRESCENTA (coluna anulável, um CHECK e um índice): nenhum dado é convertido, nenhum privilégio
-- muda (o GRANT SELECT, INSERT de `lancamentos` já cobre a coluna nova; a tabela segue sem UPDATE) e
-- o código anterior continua valendo (ele não conhece a coluna e a deixa nula). O estorno (desfazer)
-- não copia o `pedido`: o trigger não o atribui e o CHECK abaixo o recusaria.

ALTER TABLE public.lancamentos ADD COLUMN pedido uuid;

-- Só o lançamento manual tem pedido; o desfazer, a taxa e os pagamentos com vínculo nunca.
ALTER TABLE public.lancamentos ADD CONSTRAINT lancamentos_pedido_so_manual
  CHECK (pedido IS NULL OR (origem = 'manual' AND estorno_de IS NULL));

-- Um pedido por empresa. Linhas sem pedido (a imensa maioria) ficam fora do índice.
CREATE UNIQUE INDEX lancamentos_pedido_key ON public.lancamentos (empresa_id, pedido)
  WHERE pedido IS NOT NULL;

-- migrate:down
-- Migrações só para frente (premissas, seção 8): sem reversão. A coluna e o índice são inofensivos
-- se ficarem (anuláveis, ignorados pelo código anterior); em desenvolvimento, recrie o banco.
