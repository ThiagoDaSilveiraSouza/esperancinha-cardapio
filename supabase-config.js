/* Configuração pública do Supabase — Esperancinha
   ------------------------------------------------------------------
   Preencha DEPOIS de criar o projeto na conta do cliente e rodar o
   schema.sql (passo a passo no README.md desta pasta).

   url:            Project URL (ex.: https://abcdefgh.supabase.co)
   publishableKey: chave publishable (sb_publishable_...) ou, em projeto
                   antigo, a chave anon. Ela é pública por desenho e só
                   alcança o que o RLS permite.
   restauranteSlug: slug gravado no seed ('esperancinha').

   NUNCA coloque aqui a chave secreta (sb_secret_...), a service_role
   nem a senha do banco: elas ignoram o RLS e dariam acesso total a
   qualquer visitante que abrisse o código da página.

   Com url/chave vazios, cardápio e painel funcionam no modo local
   (localStorage), igual à versão atual publicada. */
window.ESPERANCINHA_SUPABASE_CONFIG = {
  url: 'https://wapwuiaghsuwjtqcnvtl.supabase.co',
  publishableKey: 'sb_publishable_t5NCzERId4f4aaPdZ8CZbw_90QYCdyP',
  restauranteSlug: 'esperancinha'
};
