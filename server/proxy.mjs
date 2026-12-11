// Servidor de análisis de comida (Node 18+, sin dependencias).
// La API key NUNCA va en la app: vive aquí, en el servidor.
// Proveedores: Gemini (principal, tier gratis) + Groq (respaldo, tier gratis).
// El contrato con la app es idéntico al original: POST {image,mime,names} → JSON nutricional.
import http from "node:http";

const TOKEN=process.env.APP_TOKEN||"",PORT=process.env.PORT||8787,ORIGIN=process.env.ALLOW_ORIGIN||"*";
const GEMINI_KEY=process.env.GEMINI_API_KEY||"",GROQ_KEY=process.env.GROQ_API_KEY||"",ANTHROPIC_KEY=process.env.ANTHROPIC_API_KEY||"";
const GEMINI_MODEL=process.env.GEMINI_MODEL||"gemini-3.5-flash-lite";
const GROQ_MODEL=process.env.GROQ_MODEL||"qwen/qwen3.8-27b";
const ANTHROPIC_MODEL=process.env.MODEL||"claude-sonnet-5-5";

const PROMPT='Eres nutricionista. Analiza la foto de comida y estima los alimentos visibles con su porción en gramos. Responde SOLO con JSON: {"ok":true,"items":[{"n":"nombre en español","g":gramos,"k":kcal,"p":proteína_g,"c":carbohidratos_g,"f":grasas_g}],"nota":"aclaración breve"}. k, p, c y f son de la porción completa en g, no por 100 g. Si no hay comida: {"ok":false,"items":[]}. Usa nombres de platos chilenos cuando corresponda. Máximo 8 items.';

const cors={"Access-Control-Allow-Origin":ORIGIN,"Access-Control-Allow-Headers":"content-type,x-app-token","Access-Control-Allow-Methods":"POST,OPTIONS"};

// --- Proveedores ---
async function callGemini(image,mime,names){
  const prompt=PROMPT+(Array.isArray(names)&&names.length?" Si el alimento está en esta lista, usa exactamente ese nombre: "+names.slice(0,500).map(n=>String(n).slice(0,40)).join(", "):"");
  const url=`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_KEY}`;
  const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({contents:[{parts:[{text:prompt},{inline_data:{mime_type:mime,data:image}}]}],generationConfig:{maxOutputTokens:1024}})});
  const j=await r.json();
  if(!r.ok)throw new Error("gemini "+r.status+" "+(j.error&&j.error.message||""));
  const parts=(j.candidates&&j.candidates[0]&&j.candidates[0].content&&j.candidates[0].content.parts)||[];
  const text=parts.filter(p=>p.text).map(p=>p.text).join("").trim();
  if(!text)throw new Error("gemini vacío");
  return text;
}

async function callGroq(image,mime,names){
  const prompt=PROMPT+(Array.isArray(names)&&names.length?" Si el alimento está en esta lista, usa exactamente ese nombre: "+names.slice(0,500).map(n=>String(n).slice(0,40)).join(", "):"");
  const r=await fetch("https://api.groq.com/openai/v1/chat/completions",{method:"POST",headers:{"Authorization":"Bearer "+GROQ_KEY,"Content-Type":"application/json"},body:JSON.stringify({model:GROQ_MODEL,max_tokens:1024,messages:[{role:"user",content:[{type:"text",text:prompt},{type:"image_url",image_url:{url:"data:"+mime+";base64,"+image}}]}]})});
  const j=await r.json();
  if(!r.ok)throw new Error("groq "+r.status+" "+(j.error&&j.error.message||""));
  const text=((j.choices&&j.choices[0]&&j.choices[0].message&&j.choices[0].message.content)||"").trim();
  if(!text)throw new Error("groq vacío");
  return text;
}

async function callAnthropic(image,mime,names){
  const prompt=PROMPT+(Array.isArray(names)&&names.length?" Si el alimento está en esta lista, usa exactamente ese nombre: "+names.slice(0,500).map(n=>String(n).slice(0,40)).join(", "):"");
  const r=await fetch("https://api.anthropic.com/v1/messages",{method:"POST",headers:{"x-api-key":ANTHROPIC_KEY,"anthropic-version":"2023-06-01","content-type":"application/json"},body:JSON.stringify({model:ANTHROPIC_MODEL,max_tokens:1000,messages:[{role:"user",content:[{type:"image",source:{type:"base64",media_type:mime,data:image}},{type:"text",text:prompt}]}]})});
  const j=await r.json();
  if(!r.ok)throw new Error("anthropic "+r.status+" "+(j.error&&j.error.message||""));
  const text=(j.content||[]).filter(x=>x.type==="text").map(x=>x.text).join("").trim();
  if(!text)throw new Error("anthropic vacío");
  return text;
}

// --- Chat del Entrenador (POST /chat): {messages:[{role,content}],ctx} → {reply} ---
const CHAT_SYS='Eres "Entrenador de Bocado", un asistente de fitness y nutrición en español sencillo y cercano (Chile). Ayudas con: ejercicios y técnica, cómo armar comidas y macros, autocuidado (descanso, lesiones, estrés, hábitos). Da respuestas CONCRETAS y breves (máx. 120 palabras), con pasos o cantidades cuando ayuda. Si el usuario menciona dolor fuerte, lesión o enfermedad, recomienda consultar a un profesional de salud. No inventes datos clínicos. Responde solo con el mensaje, sin markdown ni preámbulos.';

function sanitizeMsgs(messages){
  return (Array.isArray(messages)?messages:[]).slice(-14)
    .filter(m=>m&&["user","assistant"].includes(m.role)&&typeof m.content==="string"&&m.content.trim())
    .map(m=>({role:m.role,content:m.content.slice(0,2000)}));
}

async function chatGemini(messages,ctx){
  const url=`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_KEY}`;
  const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
    systemInstruction:{parts:[{text:CHAT_SYS+(ctx?" Contexto del usuario: "+String(ctx).slice(0,600):"")}]},
    contents:messages.map(m=>({role:m.role=="user"?"user":"model",parts:[{text:m.content}]})),
    generationConfig:{maxOutputTokens:700}})});
  const j=await r.json();
  if(!r.ok)throw new Error("gemini-chat "+r.status+" "+(j.error&&j.error.message||""));
  const parts=(j.candidates&&j.candidates[0]&&j.candidates[0].content&&j.candidates[0].content.parts)||[];
  const text=parts.filter(p=>p.text).map(p=>p.text).join("").trim();
  if(!text)throw new Error("gemini-chat vacío");
  return text;
}

async function chatGroq(messages,ctx){
  const r=await fetch("https://api.groq.com/openai/v1/chat/completions",{method:"POST",headers:{"Authorization":"Bearer "+GROQ_KEY,"Content-Type":"application/json"},body:JSON.stringify({
    model:GROQ_MODEL,max_tokens:700,
    messages:[{role:"system",content:CHAT_SYS+(ctx?" Contexto del usuario: "+String(ctx).slice(0,600):"")}].concat(messages)})});
  const j=await r.json();
  if(!r.ok)throw new Error("groq-chat "+r.status+" "+(j.error&&j.error.message||""));
  const text=((j.choices&&j.choices[0]&&j.choices[0].message&&j.choices[0].message.content)||"").trim();
  if(!text)throw new Error("groq-chat vacío");
  return text;
}

async function handleChat(messages,ctx){
  const list=[];
  if(GEMINI_KEY)list.push(["gemini",chatGemini]);
  if(GROQ_KEY)list.push(["groq",chatGroq]);
  if(!list.length)throw Object.assign(new Error("sin_key"),{status:500});
  let lastErr=null;
  for(const [name,fn] of list){
    try{const reply=await fn(messages,ctx);console.log("["+name+"-chat] ok");return {reply}}
    catch(e){lastErr=e;console.log("["+name+"-chat] fallo: "+e.message)}
  }
  throw Object.assign(new Error(lastErr&&lastErr.message||"upstream"),{status:502});
}

// Orden de intento: Gemini → Groq → Anthropic (solo si tienen key)
function providers(){
  const list=[];
  if(GEMINI_KEY)list.push(["gemini",callGemini]);
  if(GROQ_KEY)list.push(["groq",callGroq]);
  if(ANTHROPIC_KEY)list.push(["anthropic",callAnthropic]);
  return list;
}

http.createServer(async(req,res)=>{
  const send=(c,o)=>{res.writeHead(c,{...cors,"Content-Type":"application/json; charset=utf-8"});res.end(JSON.stringify(o))};
  if(req.method=="OPTIONS")return send(204,{});
  if(req.method=="GET")return send(200,{ok:true,servicio:"bocado-proxy"});
  if(req.method!="POST")return send(405,{error:"POST"});
  if(TOKEN&&req.headers["x-app-token"]!==TOKEN)return send(401,{error:"token"});
  let b="";for await(const c of req){b+=c;if(b.length>4e6)return send(413,{error:"grande"})}
  const path=(req.url||"/").split("?")[0];
  if(path==="/chat"){
    try{
      const{messages,ctx=""}=JSON.parse(b);
      const msgs=sanitizeMsgs(messages);
      if(!msgs.length)return send(400,{error:"messages"});
      const out=await handleChat(msgs,ctx);
      return send(200,out);
    }catch(e){console.log("chat fallo: "+(e&&e.message));return send((e&&e.status)||500,{error:(e&&e.status==500)?"sin_key":"upstream"})}
  }
  try{
    const{image,mime="image/jpeg",names=[]}=JSON.parse(b);
    if(!image||!["image/jpeg","image/png","image/webp"].includes(mime))return send(400,{error:"imagen"});
    const list=providers();
    if(!list.length)return send(500,{error:"sin_key"});
    let lastErr=null,raw=null;
    for(const [name,fn] of list){
      try{raw=await fn(image,mime,names);console.log("["+name+"] ok");break}
      catch(e){lastErr=e;console.log("["+name+"] fallo: "+e.message)}
    }
    if(raw===null){console.log("todos fallaron: "+(lastErr&&lastErr.message));return send(502,{error:"upstream"})}
    const clean=raw.replace(/```json|```/g,"").trim();
    const start=clean.indexOf("{"),end=clean.lastIndexOf("}");
    const parsed=JSON.parse(start>=0&&end>start?clean.slice(start,end+1):clean);
    send(200,parsed);
  }catch(e){console.log("fallo: "+e.message);send(500,{error:"fallo"})}
}).listen(PORT,()=>console.log("Servidor de análisis en el puerto "+PORT));
