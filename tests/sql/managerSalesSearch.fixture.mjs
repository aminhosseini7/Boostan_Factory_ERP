// Isolated PostgreSQL WASM fixture: npm install --prefix <temp> @electric-sql/pglite
// node tests/sql/managerSalesSearch.fixture.mjs <absolute path to pglite/dist/index.js>
// NO production credentials or network database connections.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const {PGlite}=await import(pathToFileURL(process.argv[2]).href);
const db=new PGlite();
const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
const op='11111111-1111-4111-8111-111111111111',senior='22222222-2222-4222-8222-222222222222',manager='33333333-3333-4333-8333-333333333333',shift='44444444-4444-4444-8444-444444444444',version='55555555-5555-4555-8555-555555555555',customer='66666666-6666-4666-8666-666666666666';
try{
await db.exec(`
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE users(id uuid PRIMARY KEY,full_name text,role text,is_active bool);
CREATE TABLE customers(id uuid PRIMARY KEY,phone text);
CREATE TABLE shifts(id uuid PRIMARY KEY,code text,name text);
CREATE TABLE shift_schedule_versions(id uuid PRIMARY KEY,shift_id uuid,effective_from date,start_time time,end_time time,enabled boolean,cleaning_initial_zone smallint);
CREATE TABLE shift_responsibility_plans(id uuid DEFAULT gen_random_uuid(),shift_id uuid,user_id uuid,kind text,valid_from date,valid_to date,cancelled_at timestamptz,created_at timestamptz DEFAULT now());
CREATE TABLE operator_shifts(id uuid DEFAULT gen_random_uuid(),shift_id uuid,user_id uuid,is_active bool,valid_from date,valid_to date,created_at timestamptz DEFAULT now());
CREATE TABLE shift_runs(id uuid DEFAULT gen_random_uuid(),shift_id uuid,operator_id uuid,shift_date date,started_at timestamptz,schedule_version_id uuid,scheduled_start_at timestamptz,scheduled_end_at timestamptz);
CREATE TABLE sales(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),customer_id uuid,operator_id uuid NOT NULL,entered_by uuid NOT NULL,sold_at timestamptz NOT NULL,total_amount numeric);
CREATE VIEW v_sales_summary AS SELECT s.*,u.full_name AS operator_name,e.full_name AS entered_by_name FROM sales s JOIN users u ON u.id=s.operator_id JOIN users e ON e.id=s.entered_by;
INSERT INTO users VALUES ('${op}','Ordinary','OPERATOR',true),('${senior}','Senior','SENIOR_OPERATOR',true),('${manager}','Manager','MANAGER',true);
INSERT INTO customers VALUES ('${customer}','09123456789');
INSERT INTO shifts VALUES ('${shift}','NIGHT','Night');
INSERT INTO shift_schedule_versions VALUES ('${version}','${shift}','2026-01-01','22:00','06:00',true,1);
INSERT INTO shift_responsibility_plans(shift_id,user_id,kind,valid_from) VALUES ('${shift}','${op}','PERMANENT','2026-01-01');
INSERT INTO shift_runs(shift_id,operator_id,shift_date,started_at,schedule_version_id,scheduled_start_at,scheduled_end_at)
 VALUES ('${shift}','${op}','2026-12-20','2026-12-20 22:00+03:30','${version}','2026-12-20 22:00+03:30','2026-12-21 06:00+03:30');
INSERT INTO sales(customer_id,operator_id,entered_by,sold_at,total_amount) VALUES
 ('${customer}','${senior}','${senior}','2026-12-21 02:00+03:30',100),
 ('${customer}','${senior}','${senior}','2026-12-19 02:00+03:30',200);
`);
const workforce=read('supabase/migrations/202612200001_workforce_planning.sql');
await db.exec(workforce.slice(workforce.indexOf('CREATE FUNCTION public.boostan_workforce_lock()'),workforce.indexOf('CREATE FUNCTION public.boostan_start_occurrence(')));
await db.exec(read('supabase/migrations/202612260001_manager_sales_search.sql'));
const result=async amount=>(await db.query('SELECT * FROM v_manager_sales_search WHERE total_amount=$1',[amount])).rows[0];
assert.equal((await result(100)).shift_operator_id,op);assert.equal((await result(100)).operator_id,senior);assert.equal((await result(100)).entered_by,senior);
assert.equal((await result(200)).shift_operator_status,'UNVERIFIED');
await db.exec(`INSERT INTO sales(customer_id,operator_id,entered_by,sold_at,total_amount) VALUES
 ('${customer}','${senior}','${senior}','2026-12-22 02:00+03:30',300),
 ('${customer}','${op}','${manager}','2026-12-22 05:59:59+03:30',400),
 ('${customer}','${senior}','${senior}','2026-12-22 06:00+03:30',500);
`);
assert.equal((await result(300)).shift_operator_id,op);assert.equal((await result(300)).entered_by,senior);
assert.equal((await result(400)).shift_operator_id,op);assert.equal((await result(400)).entered_by,manager);
assert.equal((await result(500)).shift_operator_status,'NO_OPERATOR');
await db.exec(`UPDATE shift_responsibility_plans SET user_id='${senior}'; INSERT INTO sales(customer_id,operator_id,entered_by,sold_at,total_amount) VALUES ('${customer}','${senior}','${senior}','2026-12-23 02:00+03:30',600)`);
assert.equal((await result(300)).shift_operator_id,op);assert.equal((await result(600)).shift_operator_status,'NO_OPERATOR');
const grants=(await db.query("SELECT has_table_privilege('anon','v_manager_sales_search','SELECT') AS anon,has_table_privilege('authenticated','v_manager_sales_search','SELECT') AS auth,has_table_privilege('service_role','v_manager_sales_search','SELECT') AS service")).rows[0];
assert.deepEqual(grants,{anon:false,auth:false,service:true});
console.log('PASS: actual migration and production resolver functions on isolated PostgreSQL fixture; historical recovery, overnight bounds, senior/manager attribution, no shift, frozen snapshot and permissions.');
}finally{await db.close()}
