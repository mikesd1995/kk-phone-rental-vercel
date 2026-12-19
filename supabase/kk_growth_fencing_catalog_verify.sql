-- Read-only aggregate checks. Never emit row data or credentials.
select
  c.relrowsecurity as rls_enabled,
  exists (select 1 from pg_attribute where attrelid = c.oid and attname = 'queue_revision'
    and atttypid = 'uuid'::regtype and not attisdropped) as revision_column,
  exists (select 1 from pg_trigger t join pg_proc p on p.oid = t.tgfoid
    where t.tgrelid = c.oid and t.tgname = 'kk_growth_fence_v1' and t.tgenabled = 'O'
    and t.tgtype = 23 and p.oid = 'public.kk_growth_fence_v1()'::regprocedure
    and not p.prosecdef and p.proconfig @> array['search_path=pg_catalog']) as invoker_fence,
  not exists (select 1 from (values ('anon'), ('authenticated')) roles(name)
    where has_table_privilege(name,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       or has_any_column_privilege(name,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
       or has_function_privilege(name,'public.kk_growth_fence_v1()','EXECUTE')) as client_isolation,
  has_table_privilege('service_role',c.oid,'SELECT')
    and has_table_privilege('service_role',c.oid,'INSERT')
    and has_table_privilege('service_role',c.oid,'UPDATE')
    and not has_table_privilege('service_role',c.oid,'DELETE,TRUNCATE,REFERENCES,TRIGGER')
    and not has_function_privilege('service_role','public.kk_growth_fence_v1()','EXECUTE')
    as service_grants
from pg_class c where c.oid = 'public.kk_growth_queue'::regclass;
