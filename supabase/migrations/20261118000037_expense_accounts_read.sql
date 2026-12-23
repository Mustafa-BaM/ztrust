-- Recording an expense is open to roles (and packages) that cannot see the books.
-- They still need the names of the expense accounts to choose one; balances and every other account stay hidden.
drop policy if exists accounts_read on public.accounts;
create policy accounts_read on public.accounts for select to authenticated
  using (public.has_perm(tenant_id, 'finance.view')
      or (type = 'expense' and public.has_perm(tenant_id, 'expenses.create')));
