-- How often the Android and Windows (QEMU/KVM) sandboxes run. Read-only: run against production's hot standby on .3,
--   ssh -p 1522 root@10.66.0.3 'kubectl -n orbit-pg-standby exec -i pg-standby-0 -c postgres -- psql -U orbit -d orbit -At' < kvm-sandbox-usage.sql
select 'recovery', pg_is_in_recovery()::text, now()::text;
select 'kinds', kind::text, count(*)::text, min(created_at)::text, max(created_at)::text, sum(has_run::int)::text
from managed_sandbox group by kind;
select 'runs', s.kind::text, count(r.*)::text, count(distinct s.account_id)::text,
  round(sum(extract(epoch from (coalesce(r.ended_at, now()) - r.started_at)))/3600.0, 2)::text,
  min(r.started_at)::text, max(r.started_at)::text
from managed_sandbox s join managed_sandbox_run r on r.sandbox_id = s.id group by s.kind;
select 'perday', s.kind::text, date_trunc('day', r.started_at)::date::text, count(*)::text,
  round(sum(extract(epoch from (coalesce(r.ended_at, now()) - r.started_at)))/3600.0, 2)::text
from managed_sandbox s join managed_sandbox_run r on r.sandbox_id = s.id where s.kind <> 'LINUX' group by 2, 3 order by 2, 3;
select 'purpose', kind::text, left(coalesce(purpose, '(none)'), 60), count(*)::text
from managed_sandbox where kind <> 'LINUX' group by 2, 3 order by 2, 4 desc;
select 'max_kvm_concurrent', max(c)::text from (
  select (select count(*) from managed_sandbox_run r2 join managed_sandbox s2 on s2.id = r2.sandbox_id
          where s2.kind <> 'LINUX' and r2.started_at <= r.started_at and coalesce(r2.ended_at, now()) > r.started_at) c
  from managed_sandbox_run r join managed_sandbox s on s.id = r.sandbox_id where s.kind <> 'LINUX') x;
