import assert from "node:assert/strict";
import { test } from "node:test";
import { detectProxyImportFormat, parseProxyImportMatrix, parseProxyImportText } from "../src/lib/proxy-import-parser.ts";
await test("proxy CSV and TSV preserve quoted credentials, IPv6 and multiline notes",async()=>{
 const csv='name,protocol,host,port,username,password,note,enabled\r\n"合成,代理",http,proxy.example.invalid,3128,user," pass,:""quoted"" ","第一行\n第二行",true\r\n';
 const result=await parseProxyImportText(csv,"csv");assert.deepEqual(result.issues,[]);assert.equal(result.rows[0].password,' pass,:"quoted" ');assert.equal(result.rows[0].note,"第一行\n第二行");assert.equal(result.rows[0].enabled,true);
 const tsv=await parseProxyImportText("名称\t协议\tIP\t端口\t用户名\t密码\t备注\t启用状态\n合成\tsocks5\t2001:db8::1\t1080\tuser\t00123\t备注\t否","tsv");assert.deepEqual(tsv.issues,[]);assert.equal(tsv.rows[0].host,"2001:db8::1");assert.equal(tsv.rows[0].password,"00123");assert.equal(tsv.rows[0].enabled,false);
});
await test("proxy parser auto-detects pasted separators and accepts Chinese headers",async()=>{
 assert.equal(detectProxyImportFormat("名称\t协议\t主机/IP\t端口\n代理\thttp\tproxy.example.invalid\t3128"), "tsv");
 assert.equal(detectProxyImportFormat("名称,协议,主机/IP,端口\n代理,http,proxy.example.invalid,3128"), "csv");
 const chinese=await parseProxyImportText("名称,协议,主机/IP,端口,用户名,密码,备注,启用状态\n代理,socks5,2001:db8::1,1080,user,00123,备注,false","csv");assert.deepEqual(chinese.issues,[]);assert.equal(chinese.rows[0].password,"00123");
});
await test("proxy parser accepts minimal protocol host port headers and has safe enabled default",async()=>{
 const result=await parseProxyImportText("protocol,host,port\nhttp,proxy.example.invalid,3128","csv");assert.deepEqual(result.issues,[]);assert.equal(result.rows[0].enabled,true);
 const raw=parseProxyImportMatrix([["普通代理","http","proxy.example.invalid",3128,"host","password","",true]]);assert.deepEqual(raw.issues,[]);assert.equal(raw.rows[0].username,"host");
});
await test("proxy parser rejects numeric credentials, ambiguous headers, oversized rows and invalid syntax without echoing secrets",async()=>{
 const header=["name","protocol","host","port","username","password","note","enabled"];
 assert.ok(parseProxyImportMatrix([header,["合成","http","proxy.example.invalid",3128,"u",1234,"",true]]).issues.length);
 assert.ok(parseProxyImportMatrix([["name","protocol","host","port","password","password"]]).issues.length);
 const malformed=await parseProxyImportText('name,protocol,host,port,password\n"synthetic-secret-unclosed',"csv");assert.ok(malformed.issues.length);assert.equal(JSON.stringify(malformed.issues).includes("synthetic-secret"),false);
 assert.ok(parseProxyImportMatrix([header,...Array(1001).fill(["x","http","proxy.example.invalid",3128,"","","",true])]).issues.length);
});
