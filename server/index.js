import "dotenv/config";
import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import cors from "cors";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const app=express(), port=Number(process.env.PORT||8787);
const url=process.env.METRICOOL_MCP_URL||"https://ai.metricool.com/mcp";
const key=process.env.METRICOOL_API_KEY||"", admin=process.env.WARKA_ADMIN_TOKEN||"";
app.disable("x-powered-by"); app.use(helmet({contentSecurityPolicy:false})); app.use(express.json({limit:"1mb"}));
app.use(cors({ origin: process.env.WARKA_ALLOWED_ORIGIN || false }));
app.use("/api/",rateLimit({windowMs:60000,limit:90}));
function auth(req,res,next){const token=(req.headers.authorization||"").replace(/^Bearer\s+/i,"");if(!admin)return res.status(503).json({error:"WARKA_ADMIN_TOKEN não configurado."});if(token!==admin)return res.status(401).json({error:"Não autorizado."});next();}
async function metricool(fn){if(!key)throw Object.assign(new Error("Configure METRICOOL_API_KEY no backend."),{status:503});const c=new Client({name:"warka-operations",version:"0.2.0"});const t=new StreamableHTTPClientTransport(new URL(url),{requestInit:{headers:{"X-Mc-Auth":key}}});try{await c.connect(t);return await fn(c);}finally{try{await c.close();}catch{}try{await t.close();}catch{}}}
app.get("/api/health",(_,r)=>r.json({ok:true}));
app.get("/api/metricool/status",auth,async(_,r)=>{try{const x=await metricool(async c=>{const {tools=[]}=await c.listTools();return {connected:true,toolCount:tools.length,tools:tools.map(v=>({name:v.name,description:v.description||""}))};});r.json({configured:true,...x});}catch(e){r.status(e.status||502).json({connected:false,error:e.message});}});
app.get("/api/metricool/brands",auth,async(_,r)=>{try{const x=await metricool(async c=>{const {tools=[]}=await c.listTools();const t=tools.find(v=>/get[_-]?brands|brands/i.test(v.name));if(!t)throw Error("Ferramenta de marcas não anunciada pelo MCP.");return c.callTool({name:t.name,arguments:{}});});r.json({ok:true,result:x});}catch(e){r.status(e.status||502).json({ok:false,error:e.message});}});
app.post("/api/metricool/call",auth,async(q,r)=>{const {name,arguments:args={}}=q.body||{};if(typeof name!=="string"||!args||typeof args!=="object"||Array.isArray(args))return r.status(400).json({error:"Nome e argumentos inválidos."});try{const x=await metricool(async c=>{const {tools=[]}=await c.listTools();if(!tools.some(v=>v.name===name))throw Error("Ferramenta não disponível.");return c.callTool({name,arguments:args});});r.json({ok:true,result:x});}catch(e){r.status(e.status||502).json({ok:false,error:e.message});}});
app.listen(port,()=>console.log("Warka backend listening on "+port));
