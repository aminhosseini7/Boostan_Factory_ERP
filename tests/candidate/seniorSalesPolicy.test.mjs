import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
test('migration changes only sale operator selection and preserves the deployed function',()=>{
 const sql=read('supabase/migrations/202612200002_senior_operator_unrestricted_sales.sql');
 const old=sql.match(/\$old\$([\s\S]*?)\$old\$/)[1], next=sql.match(/\$new\$([\s\S]*?)\$new\$/)[1];
 assert.match(next,/if v_actor_role='SENIOR_OPERATOR' then\s+v_operator:=p_actor;\s+else\s+v_operator := boostan_operator_for_time\(v_sold_at\)/);
 const gate="if v_operator is null or v_operator<>p_actor then raise exception 'زمان ثبت فروش خارج از شیفت شماست'; end if;";
 assert.ok(old.includes(gate)&&next.includes(gate));
 assert.match(next,/if v_actor_role<>'MANAGER' then/);
 assert.match(next,/if v_operator is null then v_operator:=p_actor; end if;/);
 assert.match(sql,/pg_get_functiondef\('public.boostan_create_sale\(jsonb,uuid\)'::regprocedure\)/);
 assert.match(sql,/EXECUTE replace\(definition,old_block,new_block\)/);
 assert.match(sql,/perform public.boostan_workforce_lock\(\);/);
 assert.doesNotMatch(sql,/INSERT INTO|UPDATE public\.|DELETE FROM/i);
 assert.match(sql,/BEGIN;[\s\S]*COMMIT;/);
});
test('workforce link appears inside Users, not the sidebar, and remains manager-only',()=>{
 const layout=read('frontend/src/components/Layout.jsx'),users=read('frontend/src/pages/Users.jsx'),workforce=read('frontend/src/pages/Workforce.jsx'),app=read('frontend/src/App.jsx');
 assert.doesNotMatch(layout,/'\/workforce'/);
 assert.match(users,/to="\/workforce">مدیریت کارکنان و شیفت‌ها/);
 assert.match(workforce,/to="\/users">بازگشت به کاربران/);
 assert.match(app,/path="workforce" element=\{<ProtectedRoute role="MANAGER">/);
});
