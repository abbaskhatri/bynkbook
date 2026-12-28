// Run with node scripts/recovery-drill.mjs from infra-sst. No project environment files.
import { execFileSync, spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { mkdtempSync, readFileSync, writeFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { strict as assert } from "node:assert";

const root = fileURLToPath(new URL("../", import.meta.url));
const cwd = mkdtempSync(join(tmpdir(), "bynkbook-drill-"));
const config = join(cwd, "offline.config.ts");
const run = (program, args, input) => execFileSync(program, args, {
  cwd, input, encoding: "utf8", timeout: 60000, maxBuffer: 16 * 1024 * 1024,
  env: { ...process.env, CHECKPOINT_DISABLE: "1" },
}).trim();
const docker = (...args) => run("docker", args);
let id;
try {
  writeFileSync(config, 'export default { datasource: { url: "postgresql://127.0.0.1:1/unused" } };');
  const ddl = run(process.execPath, [join(root,"node_modules/prisma/build/index.js"), "migrate","diff",
    "--config",config,"--from-empty","--to-schema",join(root,"prisma/schema.prisma"),"--script"]);
  for (const table of ["business","account","transfer","entry","closed_period","check_archive"]) {
    assert.ok(ddl.includes('CREATE TABLE "' + table + '"'), "Incomplete schema for " + table);
  }
  console.log("Offline schema generated");
  if (!process.argv.includes("--schema-only")) {
    const endpoint = process.env.DOCKER_HOST || docker("context","inspect","--format","{{.Endpoints.docker.Host}}");
    assert.match(endpoint, /^(npipe|unix):/, "Use a local Docker engine");
    id = docker("run","--pull=never","--rm","--network=none","-d","-e","POSTGRES_HOST_AUTH_METHOD=trust","postgres:16");
    assert.match(id,/^[0-9a-f]{64}$/);
    const exec = (...args) => docker("exec",id,...args);
    exec("sh","-ec","until pg_isready -U postgres -h 127.0.0.1 -q; do sleep 1; done");
    for (const db of ["source_drill","restore_drill"]) exec("createdb","-U","postgres",db);
    const psql = db => ["exec","-i",id,"psql","-X","-U","postgres","-v","ON_ERROR_STOP=1","-Atq","-d",db];
    const sql = (db,input) => run("docker",psql(db),input).replaceAll("\r\n","\n");
    // Simulate the pre-archive database and apply the release migration in isolation.
    sql("source_drill", ddl + "\nDROP TABLE check_archive;");
    const key = n => "'00000000-0000-4000-8000-" + String(n).padStart(12,"0") + "'";
    const b = key(1), a = key(2), c = key(3), t = key(4);
    sql("source_drill", [
      "BEGIN;",
      "INSERT INTO business(id,name,owner_user_id) VALUES ("+b+",'Synthetic','owner');",
      ...[a,c].map((account,i) => "INSERT INTO account(id,business_id,name,type,opening_balance_cents,opening_balance_date) VALUES ("+account+","+b+",'Demo "+i+"','CHECKING',0,now());"),
      "INSERT INTO transfer(id,business_id,from_account_id,to_account_id) VALUES ("+[t,b,a,c].join(",")+");",
      ...[a,c].map((account,i) => "INSERT INTO entry(id,business_id,account_id,transfer_id,date,amount_cents,type) VALUES ("+
        [key(5+i),b,account,t,"'2024-02-29'",i?1250:-1250,"'TRANSFER'"].join(",")+");"),
      "INSERT INTO closed_period(business_id,month,closed_by_user_id) VALUES ("+b+",'2024-02','owner');",
      "INSERT INTO check_payment(id,business_id,account_id,check_number,issued_date,payee_name,amount_cents,created_by_user_id) VALUES ("+
        [key(7),b,a,"'0007'","'2024-03-01'","'Synthetic'",1250,"'owner'"].join(",")+");",
      "COMMIT;"
    ].join("\n"));
    sql("source_drill", readFileSync(join(root,"prisma/migrations/20261226_check_archive/migration.sql"),"utf8"));
    const sample = "255044462d312e340a00ff2525454f46";
    const archiveInsert = "INSERT INTO check_archive(check_id,pdf,saved_at) VALUES ("+key(7)+",decode('"+sample+"','hex'),now());";
    sql("source_drill", "BEGIN; UPDATE check_payment SET status='PRINTED',confirmed_at=now(); "+archiveInsert+" COMMIT;");
    const archiveQuery = "SELECT status,encode(pdf,'hex'),saved_at=confirmed_at FROM check_payment JOIN check_archive ON check_id=id;";
    assert.equal(sql("source_drill",archiveQuery),"PRINTED|"+sample+"|t");
    const snapshot = db => sql(db,[
      "SELECT count(*),sum(amount_cents),sum(abs(amount_cents)),count(DISTINCT account_id),count(DISTINCT transfer_id) FROM entry;",
      "SELECT month FROM closed_period;",
      "SELECT id,account_id,date,transfer_id,amount_cents FROM entry ORDER BY id;",
      archiveQuery,
    ].join("\n"));
    const before = snapshot("source_drill");
    assert.ok(before.startsWith("2|0|2500|2|1\n2024-02\n"));
    exec("pg_dump","-U","postgres","-Fc","-f","/tmp/drill.dump","source_drill");
    exec("pg_restore","-U","postgres","--exit-on-error","--single-transaction","-d","restore_drill","/tmp/drill.dump");
    assert.equal(snapshot("restore_drill"),before);
    console.log("Synthetic transfer, closed period and check archive restored successfully");
    const verify = input => sql("restore_drill", input);
    // Require genuine overlap. Do not count a sequential replay as a race.
    function session(name) {
      const child = spawn("docker", psql("restore_drill"), {cwd, timeout: 45000});
      let stdout = "", stderr = "";
      child.stdout.on("data", data => { stdout += data; });
      child.stderr.on("data", data => { stderr += data; });
      child.stdin.on("error", () => {}); // report command failures via the exit status
      const done = new Promise(resolve => {
        child.on("error", error => resolve({code:-1,stderr:error.message,stdout}));
        child.on("close", code => resolve({code,stderr,stdout:stdout.trim()}));
      });
      child.stdin.write("SET application_name = '"+name+"'; SET statement_timeout = '30s'; BEGIN;\n");
      return {child, done};
    }
    async function waitFor(name, condition) {
      const until = Date.now()+12000;
      while (Date.now()<until) {
        const ready = verify("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND application_name='"+name+"' AND "+condition+";");
        if (ready==="1") return;
        await sleep(100);
      }
      throw Error("No verified overlap for "+name);
    }
    async function race(firstSQL, secondSQL) {
      const first = session("drill_first");
      let second;
      try {
        first.child.stdin.write(firstSQL+"\n");
        await waitFor("drill_first","state='idle in transaction' AND query LIKE '%drill_ready%'");
        second = session("drill_second");
        second.child.stdin.end(secondSQL+"\nCOMMIT;\n");
        await waitFor("drill_second","wait_event_type='Lock' AND cardinality(pg_blocking_pids(pid)) > 0");
        first.child.stdin.end("COMMIT;\n");
        const [winner, contender] = await Promise.all([first.done,second.done]);
        assert.equal(winner.code,0,winner.stderr);
        return contender;
      } finally {
        if (!first.child.stdin.writableEnded) first.child.stdin.end("ROLLBACK;\n");
        await Promise.all([first.done,second?.done]);
      }
    }
    const ready = " SELECT 'drill_ready';";
    const transfer = key(7);
    const insert = "INSERT INTO transfer(id,business_id,from_account_id,to_account_id) VALUES ("+[transfer,b,a,c].join(",")+");";
    const legs = [a,c].map((account,i) =>
      "INSERT INTO entry(id,business_id,account_id,transfer_id,date,amount_cents,type) VALUES ("+
      [key(8+i),b,account,transfer,"'2024-03-01'",i?2500:-2500,"'TRANSFER'"].join(",")+");").join("\n");
    const replay = await race(insert+legs+ready,insert+legs);
    assert.notEqual(replay.code,0);
    assert.match(replay.stderr,/duplicate key.*transfer_pkey/i);
    assert.equal(verify("SELECT count(*),sum(amount_cents),count(DISTINCT account_id) FROM entry WHERE transfer_id="+transfer+";"),"2|0|2");
    console.log("Concurrent transfer replay blocked, both legs balanced");
    const row = key(10);
    verify("INSERT INTO entry(id,business_id,account_id,date,amount_cents,type,updated_at) VALUES ("+
      [row,b,a,"'2024-03-01'",-500,"'EXPENSE'","'2024-03-01 00:00:00.000123+00'"].join(",")+");");
    const guard = " WHERE id="+row+" AND business_id="+b+" AND account_id="+a+
      " AND deleted_at IS NULL AND updated_at >= '2024-03-01 00:00:00+00' AND updated_at < '2024-03-01 00:00:00.001+00'";
    const edit = label => "UPDATE entry SET payee='"+label+"', updated_at=now()"+guard+" RETURNING id;";
    const stale = await race(edit("winner")+ready,edit("stale"));
    assert.equal(stale.code,0,stale.stderr);
    assert.equal(stale.stdout,"");
    assert.equal(verify("SELECT payee FROM entry WHERE id="+row+";"),"winner");
    const duplicate = session("duplicate_archive");
    duplicate.child.stdin.end("UPDATE check_payment SET status='VOIDED'; "+archiveInsert+" COMMIT;\n");
    const rejected = await duplicate.done;
    assert.notEqual(rejected.code,0);
    assert.match(rejected.stderr,/duplicate key.*check_archive_pkey/i);
    assert.equal(verify(archiveQuery),"PRINTED|"+sample+"|t");
    verify("UPDATE check_payment SET print_count=print_count+1; UPDATE check_payment SET status='VOIDED',voided_at=now();");
    assert.equal(verify(archiveQuery),"VOIDED|"+sample+"|t");
    console.log("Duplicate archive rolled back and original bytes retained after reprint and void");
    console.log("Stale concurrent edit blocked at millisecond precision");
    const rollback = session("drill_rollback");
    rollback.child.stdin.end("UPDATE entry SET payee='discarded' WHERE id="+row+"; "+insert+" COMMIT;\n");
    const failed = await rollback.done;
    assert.notEqual(failed.code,0);
    assert.match(failed.stderr,/duplicate key.*transfer_pkey/i);
    assert.equal(verify("SELECT payee FROM entry WHERE id="+row+";"),"winner");
    assert.equal(snapshot("source_drill"),before);
    console.log("Failed transaction rolled back. Source unchanged.");
  }
} finally {
  unlinkSync(config);
  rmdirSync(cwd);
  if (id && /^[0-9a-f]{64}$/.test(id)) dockerCleanup(id);
}

function dockerCleanup(container) {
  execFileSync("docker",["stop","-t","3",container],{timeout:15000});
}
