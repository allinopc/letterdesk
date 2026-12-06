import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
const root=resolve(dirname(fileURLToPath(import.meta.url)),".."),dir=await mkdtemp(join(tmpdir(),"email-security-db-import-bench-")),url=`file:${join(dir,"bench.db").replaceAll("\\","/")}`,run=promisify(execFile);
process.env.DATABASE_URL=url;process.env.DOTENV_CONFIG_PATH=join(dir,"absent.env");process.env.SEND_QUEUE_DISABLED="1";
await writeFile(join(dir,"schema.prisma"),(await readFile(join(root,"prisma/schema.sqlite.prisma"),"utf8")).replace(/output\s*=\s*"\.\.\/src\/generated\/prisma"/,'output = "./client"'));
await writeFile(join(dir,"config.mjs"),`export default ${JSON.stringify({schema:join(dir,"schema.prisma"),datasource:{url}})}`);
for(const args of [["generate"],["db","push"]])await run(process.execPath,[join(root,"node_modules/prisma/build/index.js"),...args,"--config",join(dir,"config.mjs")],{cwd:dir,env:process.env,timeout:60000,maxBuffer:2*1024*1024});
const {PrismaClient}=await import(pathToFileURL(join(dir,"client/client.ts")).href),db=new PrismaClient({adapter:new PrismaBetterSqlite3({url,timeout:100})});globalThis.__securityDb=db;globalThis.__securityUser={id:"benchmark"};
try{await db.user.create({data:{id:"benchmark",email:"benchmark@example.invalid",password:"synthetic"}});const route=await import("../src/app/api/contacts/import/route.ts"),preview=await import("../src/app/api/contacts/import/preview/route.ts"),size=Number(process.env.IMPORT_BENCH_ROWS||1000),rows=Array.from({length:size},(_,i)=>({email:`person${i}@example.invalid`,name:`合成${i}`,tags:["基准"],variables:{code:String(i).padStart(5,"0")}})),req=()=>new Request("http://localhost/api/contacts/import",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(rows)}),results={};
for(const [name,handler]of [["previewNew",preview],["create",route],["previewExisting",preview],["unchanged",route]]){const start=performance.now(),response=await handler.POST(req()),body=await response.json();if(response.status!==200||body.failed||body.invalidCount)throw Error(JSON.stringify({status:response.status,body}));results[name]={ms:Math.round(performance.now()-start),created:body.created,unchanged:body.unchanged,newCount:body.newCount};}
const report={rows:size,sqlite:true,syntheticOnly:true,results,count:await db.contact.count(),completedAt:new Date().toISOString()};if(process.env.IMPORT_BENCH_REPORT)await writeFile(resolve(root,process.env.IMPORT_BENCH_REPORT),JSON.stringify(report,null,2));console.log(JSON.stringify(report));}finally{await db.$disconnect();}
