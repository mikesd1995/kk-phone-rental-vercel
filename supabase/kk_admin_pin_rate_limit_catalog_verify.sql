-- KK Phone Rental — Persistent Admin PIN Rate Store catalog verification.
-- READ ONLY: no rows are read or mutated; no RPC is executed.
-- Run inside one connection after applying supabase/kk_admin_pin_rate_limit_v1.sql.
-- ROLLBACK ends the read-only transaction cleanly.

begin transaction read only;

-- gate: environment
select 'environment' as gate,
       current_database() as database_name,
       current_setting('server_version') as server_version;

-- gate: table_rls
select 'table_rls' as gate,
       'kk_admin_pin_rate_buckets' as table_name,
       c.oid is not null as present,
       c.relrowsecurity as rls_enabled,
       c.relforcerowsecurity as rls_forced
from (select 1) anchor
left join pg_namespace n on n.nspname = 'public'
left join pg_class c on c.relnamespace = n.oid and c.relname = 'kk_admin_pin_rate_buckets';

-- gate: table_privileges
select 'table_privileges' as gate,
       'kk_admin_pin_rate_buckets' as table_name,
       roles.role_name,
       privileges.privilege,
       case when c.oid is null or roles.role_oid is null then null
            else has_table_privilege(roles.role_oid, c.oid, privileges.privilege) end as effective,
       (roles.role_name = 'service_role'
        and privileges.privilege in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')) as expected
from (
  select v.role_name, r.oid as role_oid
  from (values ('anon'), ('authenticated'), ('service_role')) v(role_name)
  left join pg_roles r on r.rolname = v.role_name
) roles
cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) privileges(privilege)
left join pg_namespace n on n.nspname = 'public'
left join pg_class c on c.relnamespace = n.oid and c.relname = 'kk_admin_pin_rate_buckets'
order by roles.role_name, privileges.privilege;

-- gate: table_public_acl
select 'table_public_acl' as gate,
       c.oid is not null as present,
       exists(
         select 1
         from aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
         where a.grantee = 0
       ) as public_has_any_acl
from (select 1) anchor
left join pg_namespace n on n.nspname = 'public'
left join pg_class c on c.relnamespace = n.oid and c.relname = 'kk_admin_pin_rate_buckets';

-- gate: policies
-- Service-only rate store defines zero browser RLS policies.
select 'policies' as gate,
       'kk_admin_pin_rate_buckets' as table_name,
       count(p.policyname)::integer as policy_count
from pg_policies p
where p.schemaname = 'public' and p.tablename = 'kk_admin_pin_rate_buckets';

-- gate: functions
with expected(signature) as (
  values ('public.kk_admin_pin_attempt_v1(text,boolean,integer,integer,integer)')
)
select 'functions' as gate,
       e.signature,
       p.oid is not null as present,
       not p.prosecdef as security_invoker,
       p.proconfig = ARRAY['search_path=""']::text[] as exact_empty_search_path,
       l.lanname as language_name,
       pg_get_function_result(p.oid) as return_shape,
       md5(p.prosrc) as body_md5,
       case when p.oid is null then null else has_function_privilege('service_role', p.oid, 'EXECUTE') end as service_execute,
       case when p.oid is null then null else has_function_privilege('anon', p.oid, 'EXECUTE') end as anon_execute,
       case when p.oid is null then null else has_function_privilege('authenticated', p.oid, 'EXECUTE') end as authenticated_execute,
       exists(
         select 1
         from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
         where a.grantee = 0 and a.privilege_type = 'EXECUTE'
       ) as public_execute
from expected e
left join pg_proc p on p.oid = to_regprocedure(e.signature)
left join pg_language l on l.oid = p.prolang
order by e.signature;

-- gate: function_inventory
select 'function_inventory' as gate,
       p.proname as function_name,
       pg_get_function_identity_arguments(p.oid) as identity_arguments,
       p.prokind as function_kind
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname like 'kk_admin_pin_%'
order by p.proname, pg_get_function_identity_arguments(p.oid);

rollback;
