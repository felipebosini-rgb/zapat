-- migrate:up

-- Fatia 2.5b-2 (financeiro, tela de Ajustes): a chave do pedido em "Conta para pagar".
--
-- Criar uma conta para pagar não tem nada único além do id, então um toque duplo (ou o reenvio do
-- formulário pela rede do celular) criaria duas contas iguais. Cada formulário leva um número único
-- (`pedido`) gerado pelo servidor ao abrir a página; o banco recusa a segunda conta com o mesmo
-- número na mesma empresa (23505, `contas_avulsas_pedido_key`) e o serviço devolve a conta que já
-- existe, marcada como repetida. Só o banco garante isso contra toques simultâneos e contra o
-- reinício do servidor (mesma ideia de `lancamentos_pedido_key`, migração 20261227000001).
--
-- Só ACRESCENTA (coluna anulável e um índice): nenhum dado é convertido, nenhum privilégio muda (o
-- GRANT INSERT de `contas_avulsas` já cobre a coluna nova; ela nunca se altera depois) e o código
-- anterior continua valendo (ele não conhece a coluna e a deixa nula).

ALTER TABLE public.contas_avulsas ADD COLUMN pedido uuid;

-- Um pedido por empresa. Linhas sem pedido (as antigas) ficam fora do índice.
CREATE UNIQUE INDEX contas_avulsas_pedido_key ON public.contas_avulsas (empresa_id, pedido)
  WHERE pedido IS NOT NULL;

-- migrate:down
-- Migrações só para frente (premissas, seção 8): sem reversão. A coluna e o índice são inofensivos
-- se ficarem (anuláveis, ignorados pelo código anterior); em desenvolvimento, recrie o banco.
