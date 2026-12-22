-- ============================================================================
-- Esperancinha — schema Supabase/Postgres do cardápio digital
-- ----------------------------------------------------------------------------
-- Como usar: cole este arquivo inteiro no SQL Editor do projeto Supabase
-- (criado na conta/organização do cliente) e execute uma vez.
--
-- Segurança por desenho:
--   * RLS ligado em TODAS as tabelas públicas deste arquivo.
--   * Visitante (anon, chave publishable/anon) só lê restaurante/categorias/
--     produtos ativos e só INSERE eventos validados, sem dado pessoal.
--   * Escrita de produtos/categorias e leitura de eventos/clientes só para
--     usuário autenticado vinculado ao restaurante em restaurante_usuarios.
--   * Nenhuma chave secreta (sb_secret_/service_role) vai para o site.
--     Ela ignora RLS e só pode existir em servidor controlado.
--
-- O seed no fim é idempotente (ON CONFLICT DO NOTHING): rodar de novo não
-- apaga edições feitas pelo dono no painel.
-- ============================================================================

begin;

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- Tabelas
-- ----------------------------------------------------------------------------

create table if not exists public.restaurantes (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique
    check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) between 2 and 80),
  nome text not null check (char_length(btrim(nome)) between 1 and 120),
  whatsapp text check (whatsapp is null or whatsapp ~ '^[0-9]{10,15}$'),
  endereco text check (endereco is null or char_length(endereco) <= 240),
  ativo boolean not null default true,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

-- Quem pode administrar cada restaurante. Sem escrita pelo site:
-- o vínculo é criado pelo SQL Editor (ver vincular-dono.sql).
create table if not exists public.restaurante_usuarios (
  restaurante_id uuid not null references public.restaurantes(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  papel text not null default 'dono' check (papel in ('dono', 'admin')),
  criado_em timestamptz not null default now(),
  primary key (restaurante_id, user_id)
);

create table if not exists public.categorias (
  id uuid primary key default gen_random_uuid(),
  restaurante_id uuid not null references public.restaurantes(id) on delete cascade,
  external_id text check (external_id is null or char_length(external_id) <= 80),
  titulo text not null check (char_length(btrim(titulo)) between 1 and 120),
  rotulo_preco text not null default '' check (char_length(rotulo_preco) <= 40),
  ordem integer not null default 0 check (ordem between 0 and 10000),
  ativa boolean not null default true,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  unique (restaurante_id, id)
);

create unique index if not exists categorias_restaurante_external_uidx
  on public.categorias (restaurante_id, external_id)
  where external_id is not null;

create table if not exists public.produtos (
  id uuid primary key default gen_random_uuid(),
  restaurante_id uuid not null,
  categoria_id uuid not null,
  external_id text check (external_id is null or char_length(external_id) <= 80),
  nome text not null check (char_length(btrim(nome)) between 1 and 160),
  descricao text not null default '' check (char_length(descricao) <= 1000),
  preco numeric(10,2) not null check (preco >= 0 and preco <= 100000),
  filtro text not null default 'outro'
    check (filtro in ('frango', 'carne', 'massa', 'outro')),
  imagem_url text not null default ''
    check (
      char_length(imagem_url) <= 1000
      and (imagem_url = '' or imagem_url ~* '^(https://|imagens/|\.\./imagens/)')
    ),
  ativo boolean not null default true,          -- ativo = aparece no cardápio
  confirmar_com_casa boolean not null default false,
  ordem integer not null default 0 check (ordem between 0 and 10000),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  unique (restaurante_id, id),
  -- FK composta: produto e categoria são obrigatoriamente do mesmo restaurante.
  foreign key (restaurante_id, categoria_id)
    references public.categorias(restaurante_id, id) on delete restrict
);

create unique index if not exists produtos_restaurante_external_uidx
  on public.produtos (restaurante_id, external_id)
  where external_id is not null;

-- Eventos de relatório. Propositalmente SEM nome, telefone, endereço,
-- IP, user-agent ou campo livre de metadados: nada de dado pessoal aqui.
create table if not exists public.eventos (
  id bigint generated always as identity primary key,
  restaurante_id uuid not null references public.restaurantes(id) on delete cascade,
  produto_id uuid,
  produto_nome text check (produto_nome is null or char_length(produto_nome) <= 160),
  tipo text not null check (tipo in (
    'acesso',
    'visualizou_produto',
    'adicionou_carrinho',
    'abriu_sacola',
    'finalizou_whatsapp'
  )),
  quantidade integer check (quantidade is null or quantidade between 1 and 99),
  valor numeric(10,2) check (valor is null or (valor >= 0 and valor <= 100000)),
  demonstracao boolean not null default false,
  criado_em timestamptz not null default now(),
  foreign key (restaurante_id, produto_id)
    references public.produtos(restaurante_id, id) on delete set null (produto_id)
);

-- OPCIONAL e FECHADA por padrão: base de clientes da casa.
-- Não há política pública nesta tabela. Só o dono vinculado lê/escreve.
-- Não ligue coleta de cadastro sem consentimento claro, finalidade escrita,
-- aviso de privacidade e prazo de retenção (LGPD — ver README.md).
create table if not exists public.clientes (
  id uuid primary key default gen_random_uuid(),
  restaurante_id uuid not null references public.restaurantes(id) on delete cascade,
  nome text check (nome is null or char_length(nome) <= 160),
  telefone text check (telefone is null or char_length(telefone) <= 32),
  endereco text check (endereco is null or char_length(endereco) <= 240),
  complemento text check (complemento is null or char_length(complemento) <= 160),
  bairro text check (bairro is null or char_length(bairro) <= 120),
  finalidade text check (finalidade is null or char_length(finalidade) <= 500),
  consentimento_em timestamptz,
  origem text not null default 'manual' check (char_length(origem) <= 80),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  -- Dado de contato/endereço só entra com consentimento e finalidade.
  check (
    (telefone is null and endereco is null)
    or (consentimento_em is not null and finalidade is not null and char_length(btrim(finalidade)) >= 10)
  )
);

create index if not exists restaurante_usuarios_user_idx
  on public.restaurante_usuarios (user_id);
create index if not exists categorias_restaurante_ordem_idx
  on public.categorias (restaurante_id, ordem);
create index if not exists produtos_restaurante_categoria_idx
  on public.produtos (restaurante_id, categoria_id, ordem);
create index if not exists eventos_restaurante_criado_idx
  on public.eventos (restaurante_id, criado_em desc);
create index if not exists eventos_restaurante_tipo_idx
  on public.eventos (restaurante_id, tipo, criado_em desc);
create index if not exists clientes_restaurante_idx
  on public.clientes (restaurante_id, criado_em desc);

-- ----------------------------------------------------------------------------
-- Funções auxiliares
-- ----------------------------------------------------------------------------

create or replace function public.tocar_atualizado_em()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.atualizado_em := now();
  return new;
end;
$$;

-- SECURITY DEFINER para consultar o vínculo sem recursão de RLS.
-- Retorna só um boolean sobre o próprio usuário logado (auth.uid()).
create or replace function public.usuario_e_dono(p_restaurante_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.restaurante_usuarios ru
    where ru.restaurante_id = p_restaurante_id
      and ru.user_id = auth.uid()
  );
$$;

-- Normaliza evento inserido pela página:
--   * carimbo de hora é do servidor (não dá para retroagir);
--   * nome do produto vem do cadastro, não do texto enviado;
--   * visitante não marca evento como demonstração.
create or replace function public.normalizar_evento()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_nome text;
begin
  new.criado_em := now();
  if auth.uid() is null then
    new.demonstracao := false;
  end if;
  if new.produto_id is not null then
    select p.nome into v_nome
    from public.produtos p
    where p.id = new.produto_id
      and p.restaurante_id = new.restaurante_id;
    if v_nome is null then
      raise exception 'produto nao pertence ao restaurante';
    end if;
    new.produto_nome := v_nome;
  end if;
  return new;
end;
$$;

revoke all on function public.tocar_atualizado_em() from public, anon, authenticated;
revoke all on function public.normalizar_evento() from public, anon, authenticated;
revoke all on function public.usuario_e_dono(uuid) from public, anon;
grant execute on function public.usuario_e_dono(uuid) to authenticated;

drop trigger if exists restaurantes_atualizado_em on public.restaurantes;
create trigger restaurantes_atualizado_em
  before update on public.restaurantes
  for each row execute function public.tocar_atualizado_em();

drop trigger if exists categorias_atualizado_em on public.categorias;
create trigger categorias_atualizado_em
  before update on public.categorias
  for each row execute function public.tocar_atualizado_em();

drop trigger if exists produtos_atualizado_em on public.produtos;
create trigger produtos_atualizado_em
  before update on public.produtos
  for each row execute function public.tocar_atualizado_em();

drop trigger if exists clientes_atualizado_em on public.clientes;
create trigger clientes_atualizado_em
  before update on public.clientes
  for each row execute function public.tocar_atualizado_em();

drop trigger if exists eventos_normalizar on public.eventos;
create trigger eventos_normalizar
  before insert on public.eventos
  for each row execute function public.normalizar_evento();

-- ----------------------------------------------------------------------------
-- RLS: ligado em todas + privilégios mínimos (grants antes das políticas)
-- ----------------------------------------------------------------------------

alter table public.restaurantes enable row level security;
alter table public.restaurante_usuarios enable row level security;
alter table public.categorias enable row level security;
alter table public.produtos enable row level security;
alter table public.eventos enable row level security;
alter table public.clientes enable row level security;

revoke all on public.restaurantes from anon, authenticated;
revoke all on public.restaurante_usuarios from anon, authenticated;
revoke all on public.categorias from anon, authenticated;
revoke all on public.produtos from anon, authenticated;
revoke all on public.eventos from anon, authenticated;
revoke all on public.clientes from anon, authenticated;

-- Visitante: leitura pública enxuta (colunas) + inserir evento.
grant select (id, slug, nome, whatsapp, endereco, ativo)
  on public.restaurantes to anon;
grant select (id, restaurante_id, external_id, titulo, rotulo_preco, ordem, ativa)
  on public.categorias to anon;
grant select (id, restaurante_id, categoria_id, external_id, nome, descricao,
              preco, filtro, imagem_url, ativo, confirmar_com_casa, ordem)
  on public.produtos to anon;
grant insert (restaurante_id, produto_id, produto_nome, tipo, quantidade, valor, demonstracao)
  on public.eventos to anon;

-- Autenticado: os grants são amplos, quem filtra linha a linha é o RLS.
-- Sem vínculo de dono, ele enxerga o mesmo que o visitante (políticas abaixo).
grant select, update on public.restaurantes to authenticated;
grant select on public.restaurante_usuarios to authenticated;
grant select, insert, update, delete on public.categorias to authenticated;
grant select, insert, update, delete on public.produtos to authenticated;
grant select, insert, delete on public.eventos to authenticated;
grant select, insert, update, delete on public.clientes to authenticated;

-- ----------------------------------------------------------------------------
-- Políticas
-- ----------------------------------------------------------------------------

-- Restaurantes: público lê ativo; dono lê e atualiza o seu.
drop policy if exists restaurantes_leitura_publica on public.restaurantes;
create policy restaurantes_leitura_publica
  on public.restaurantes for select to anon
  using (ativo);

drop policy if exists restaurantes_leitura_publica_logado on public.restaurantes;
create policy restaurantes_leitura_publica_logado
  on public.restaurantes for select to authenticated
  using (ativo);

drop policy if exists restaurantes_dono_le on public.restaurantes;
create policy restaurantes_dono_le
  on public.restaurantes for select to authenticated
  using (public.usuario_e_dono(id));

drop policy if exists restaurantes_dono_atualiza on public.restaurantes;
create policy restaurantes_dono_atualiza
  on public.restaurantes for update to authenticated
  using (public.usuario_e_dono(id))
  with check (public.usuario_e_dono(id));

-- Vínculos: cada usuário só vê os próprios. Escrita só pelo SQL Editor.
drop policy if exists restaurante_usuarios_proprio on public.restaurante_usuarios;
create policy restaurante_usuarios_proprio
  on public.restaurante_usuarios for select to authenticated
  using (user_id = auth.uid());

-- Categorias: público lê ativa de restaurante ativo; dono faz tudo no seu.
drop policy if exists categorias_leitura_publica on public.categorias;
create policy categorias_leitura_publica
  on public.categorias for select to anon
  using (
    ativa
    and exists (
      select 1 from public.restaurantes r
      where r.id = categorias.restaurante_id and r.ativo
    )
  );

drop policy if exists categorias_leitura_publica_logado on public.categorias;
create policy categorias_leitura_publica_logado
  on public.categorias for select to authenticated
  using (
    ativa
    and exists (
      select 1 from public.restaurantes r
      where r.id = categorias.restaurante_id and r.ativo
    )
  );

drop policy if exists categorias_dono_tudo on public.categorias;
create policy categorias_dono_tudo
  on public.categorias for all to authenticated
  using (public.usuario_e_dono(restaurante_id))
  with check (public.usuario_e_dono(restaurante_id));

-- Produtos: público lê só ativo, em categoria ativa, de restaurante ativo.
drop policy if exists produtos_leitura_publica on public.produtos;
create policy produtos_leitura_publica
  on public.produtos for select to anon
  using (
    ativo
    and exists (
      select 1
      from public.categorias c
      join public.restaurantes r on r.id = c.restaurante_id
      where c.id = produtos.categoria_id
        and c.restaurante_id = produtos.restaurante_id
        and c.ativa
        and r.ativo
    )
  );

drop policy if exists produtos_leitura_publica_logado on public.produtos;
create policy produtos_leitura_publica_logado
  on public.produtos for select to authenticated
  using (
    ativo
    and exists (
      select 1
      from public.categorias c
      join public.restaurantes r on r.id = c.restaurante_id
      where c.id = produtos.categoria_id
        and c.restaurante_id = produtos.restaurante_id
        and c.ativa
        and r.ativo
    )
  );

drop policy if exists produtos_dono_tudo on public.produtos;
create policy produtos_dono_tudo
  on public.produtos for all to authenticated
  using (public.usuario_e_dono(restaurante_id))
  with check (public.usuario_e_dono(restaurante_id));

-- Eventos: visitante insere evento válido de restaurante ativo.
-- Tipo/quantidade/valor já são validados pelos CHECKs da tabela.
-- Leitura e limpeza só do dono. Sem UPDATE para ninguém via site.
drop policy if exists eventos_insercao_publica on public.eventos;
create policy eventos_insercao_publica
  on public.eventos for insert to anon
  with check (
    demonstracao = false
    and exists (
      select 1 from public.restaurantes r
      where r.id = eventos.restaurante_id and r.ativo
    )
    and (
      produto_id is null
      or exists (
        select 1 from public.produtos p
        where p.id = eventos.produto_id
          and p.restaurante_id = eventos.restaurante_id
      )
    )
  );

drop policy if exists eventos_insercao_logado on public.eventos;
create policy eventos_insercao_logado
  on public.eventos for insert to authenticated
  with check (
    exists (
      select 1 from public.restaurantes r
      where r.id = eventos.restaurante_id and r.ativo
    )
    and (
      produto_id is null
      or exists (
        select 1 from public.produtos p
        where p.id = eventos.produto_id
          and p.restaurante_id = eventos.restaurante_id
      )
    )
    and (demonstracao = false or public.usuario_e_dono(restaurante_id))
  );

drop policy if exists eventos_dono_le on public.eventos;
create policy eventos_dono_le
  on public.eventos for select to authenticated
  using (public.usuario_e_dono(restaurante_id));

drop policy if exists eventos_dono_apaga on public.eventos;
create policy eventos_dono_apaga
  on public.eventos for delete to authenticated
  using (public.usuario_e_dono(restaurante_id));

-- Clientes: nenhuma política pública. Só dono vinculado.
drop policy if exists clientes_dono_tudo on public.clientes;
create policy clientes_dono_tudo
  on public.clientes for all to authenticated
  using (public.usuario_e_dono(restaurante_id))
  with check (public.usuario_e_dono(restaurante_id));

-- ----------------------------------------------------------------------------
-- Seed: restaurante, categorias e os 9 pratos do cardápio impresso
-- (preços/descrições exatamente como na foto; escalopinho a confirmar)
-- ----------------------------------------------------------------------------

insert into public.restaurantes (id, slug, nome, whatsapp, endereco, ativo)
values (
  '5e1a0000-0000-4000-8000-000000000001',
  'esperancinha',
  'Esperancinha Bar e Restaurante',
  '5521984444046',
  'Av. Lúcio Meira, 531 — Várzea, Teresópolis/RJ',
  true
)
on conflict (id) do nothing;

insert into public.categorias
  (id, restaurante_id, external_id, titulo, rotulo_preco, ordem, ativa)
values
  ('5e1a0000-0000-4000-8000-000000000101', '5e1a0000-0000-4000-8000-000000000001', 'secao-2990', 'Pratos tradicionais', 'R$ 29,90', 1, true),
  ('5e1a0000-0000-4000-8000-000000000102', '5e1a0000-0000-4000-8000-000000000001', 'secao-3990', 'Pratos tradicionais', 'R$ 39,90', 2, true),
  ('5e1a0000-0000-4000-8000-000000000103', '5e1a0000-0000-4000-8000-000000000001', 'secao-bebidas', 'Bebidas', '', 3, true),
  ('5e1a0000-0000-4000-8000-000000000104', '5e1a0000-0000-4000-8000-000000000001', 'secao-sobremesas', 'Sobremesas', '', 4, true),
  ('5e1a0000-0000-4000-8000-000000000105', '5e1a0000-0000-4000-8000-000000000001', 'secao-extras', 'Acompanhamentos extras', '', 5, true)
on conflict (id) do nothing;

insert into public.produtos
  (id, restaurante_id, categoria_id, external_id, nome, descricao, preco,
   filtro, imagem_url, ativo, confirmar_com_casa, ordem)
values
  ('5e1a0000-0000-4000-8000-000000000201', '5e1a0000-0000-4000-8000-000000000001', '5e1a0000-0000-4000-8000-000000000101', 'p1',
   'Filé de frango grelhado', 'Arroz, feijão, batata frita e farofa de alho', 29.90,
   'frango', 'imagens/file-frango-grelhado.webp', true, false, 1),
  ('5e1a0000-0000-4000-8000-000000000202', '5e1a0000-0000-4000-8000-000000000001', '5e1a0000-0000-4000-8000-000000000101', 'p2',
   'Filé de frango empanado', 'Arroz, feijão vermelho, farofa de alho e batata frita', 29.90,
   'frango', 'imagens/file-frango-empanado.webp', true, false, 2),
  ('5e1a0000-0000-4000-8000-000000000203', '5e1a0000-0000-4000-8000-000000000001', '5e1a0000-0000-4000-8000-000000000101', 'p3',
   'Strogonoff de frango', 'Arroz e batata frita', 29.90,
   'frango', 'imagens/strogonoff-frango.webp', true, false, 3),
  ('5e1a0000-0000-4000-8000-000000000204', '5e1a0000-0000-4000-8000-000000000001', '5e1a0000-0000-4000-8000-000000000101', 'p4',
   'Fetuccini à carbonara', 'Creme de leite, ovos e bacon', 29.90,
   'massa', 'imagens/fetuccini-carbonara.webp', true, false, 4),
  ('5e1a0000-0000-4000-8000-000000000205', '5e1a0000-0000-4000-8000-000000000001', '5e1a0000-0000-4000-8000-000000000101', 'p5',
   'Filé de frango à parmegiana', 'Arroz e batata frita', 29.90,
   'frango', 'imagens/file-frango-parmegiana.webp', true, false, 5),
  ('5e1a0000-0000-4000-8000-000000000206', '5e1a0000-0000-4000-8000-000000000001', '5e1a0000-0000-4000-8000-000000000102', 'p6',
   'Contra filé à Osvaldo Aranha', 'Arroz, farofa de ovos, feijão e batata frita', 39.90,
   'carne', 'imagens/contra-file-osvaldo-aranha.webp', true, false, 6),
  ('5e1a0000-0000-4000-8000-000000000207', '5e1a0000-0000-4000-8000-000000000001', '5e1a0000-0000-4000-8000-000000000102', 'p7',
   'Contra filé ao bafo de onça', 'Arroz, feijão vermelho, farofa de alho e batata frita', 39.90,
   'carne', 'imagens/contra-file-bafo-de-onca.webp', true, false, 7),
  ('5e1a0000-0000-4000-8000-000000000208', '5e1a0000-0000-4000-8000-000000000001', '5e1a0000-0000-4000-8000-000000000102', 'p8',
   'Contra filé à parmegiana', 'Arroz e batata frita', 39.90,
   'carne', 'imagens/contra-file-parmegiana.webp', true, false, 8),
  ('5e1a0000-0000-4000-8000-000000000209', '5e1a0000-0000-4000-8000-000000000001', '5e1a0000-0000-4000-8000-000000000102', 'p9',
   'Escalopinho ao molho madeira', 'Arroz à piamontese e batata frita', 39.90,
   'carne', 'imagens/escalopinho-molho-madeira.webp', true, true, 9)
on conflict (id) do nothing;

commit;

-- Conferência rápida (opcional, rode depois):
-- select slug, nome, ativo from public.restaurantes;
-- select titulo, rotulo_preco, ordem from public.categorias order by ordem;
-- select nome, preco, ativo from public.produtos order by ordem;
-- select relname, relrowsecurity from pg_class
--  where relnamespace = 'public'::regnamespace and relkind = 'r' order by relname;
