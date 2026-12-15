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

// Valoración de físico: UNA SOLA POSE siempre igual (de frente, de la cadera
// a la cabeza) para que el puntaje sea objetivo y comparable semana a semana.
const FISICO_PROMPT='Eres entrenador personal. Valora el físico de la persona de la ÚLTIMA imagen usando UNA SOLA POSE, siempre idéntica, para que las comparaciones semanales sean objetivas: DE FRENTE al cámara, encuadre exacto desde la CADERA hasta la CABEZA (sin piernas ni pies), brazos relajados a los lados del cuerpo, hombros rectos, sin girar ni flexionar, buena luz frontal y sin objetos tapando el torso. Evalúa SOLO esa pose: definición muscular, proporciones, postura y simetría. Sé constructivo y concreto. Prohibido: juicios de valor sobre la persona, datos clínicos ni adivinar peso, edad o condiciones de salud. Responde SOLO con JSON: {"ok":true,"score":0-100,"titulo":"etiqueta corta del estado","fortalezas":["máx 3 breves"],"mejora":["máx 3 breves"],"comentario":"2-3 frases en español sencillo de Chile"}. Escala del score: 85+ muy definido; 70-84 muy buena forma; 55-69 buena forma; 40-54 con margen de mejora; 0-39 etapa inicial. RECHAZA con {"ok":false,"motivo":"frase breve diciendo qué corregir"} si la imagen NO cumple exactamente esa pose: de lado, de espalda, de cuerpo completo (con piernas), recortada fuera de la cadera o la cabeza, brazos distintos a los lados (cruzados, arriba, en la cintura), girada o inclinada, sentada, o sin una persona nítida de frente.';

const cors={"Access-Control-Allow-Origin":ORIGIN,"Access-Control-Allow-Headers":"content-type,x-app-token","Access-Control-Allow-Methods":"POST,OPTIONS"};

// --- Proveedores ---
// imgs: array de imágenes en base64 (la última es la foto ACTUAL).
async function callGemini(imgs,mime,names,prompt){
  const P=(prompt||PROMPT)+(Array.isArray(names)&&names.length?" Si el alimento está en esta lista, usa exactamente ese nombre: "+names.slice(0,500).map(n=>String(n).slice(0,40)).join(", "):"");
  const url=`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_KEY}`;
  const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({contents:[{parts:[{text:P},...imgs.map(d=>({inline_data:{mime_type:mime,data:d}}))]}],generationConfig:{maxOutputTokens:1024}})});
  const j=await r.json();
  if(!r.ok)throw new Error("gemini "+r.status+" "+(j.error&&j.error.message||""));
  const parts=(j.candidates&&j.candidates[0]&&j.candidates[0].content&&j.candidates[0].content.parts)||[];
  const text=parts.filter(p=>p.text).map(p=>p.text).join("").trim();
  if(!text)throw new Error("gemini vacío");
  return text;
}

async function callGroq(imgs,mime,names,prompt){
  const P=(prompt||PROMPT)+(Array.isArray(names)&&names.length?" Si el alimento está en esta lista, usa exactamente ese nombre: "+names.slice(0,500).map(n=>String(n).slice(0,40)).join(", "):"");
  const r=await fetch("https://api.groq.com/openai/v1/chat/completions",{method:"POST",headers:{"Authorization":"Bearer "+GROQ_KEY,"Content-Type":"application/json"},body:JSON.stringify({model:GROQ_MODEL,max_tokens:900,messages:[{role:"user",content:[{type:"text",text:P},...imgs.map(d=>({type:"image_url",image_url:{url:"data:"+mime+";base64,"+d}}))]}]})});
  const j=await r.json();
  if(!r.ok)throw new Error("groq "+r.status+" "+(j.error&&j.error.message||""));
  const text=((j.choices&&j.choices[0]&&j.choices[0].message&&j.choices[0].message.content)||"").trim();
  if(!text)throw new Error("groq vacío");
  return text;
}

async function callAnthropic(imgs,mime,names,prompt){
  const P=(prompt||PROMPT)+(Array.isArray(names)&&names.length?" Si el alimento está en esta lista, usa exactamente ese nombre: "+names.slice(0,500).map(n=>String(n).slice(0,40)).join(", "):"");
  const r=await fetch("https://api.anthropic.com/v1/messages",{method:"POST",headers:{"x-api-key":ANTHROPIC_KEY,"anthropic-version":"2023-06-01","content-type":"application/json"},body:JSON.stringify({model:ANTHROPIC_MODEL,max_tokens:1000,messages:[{role:"user",content:[...imgs.map(d=>({type:"image",source:{type:"base64",media_type:mime,data:d}})),{type:"text",text:P}]}]})});
  const j=await r.json();
  if(!r.ok)throw new Error("anthropic "+r.status+" "+(j.error&&j.error.message||""));
  const text=(j.content||[]).filter(x=>x.type==="text").map(x=>x.text).join("").trim();
  if(!text)throw new Error("anthropic vacío");
  return text;
}

// --- Chat del Entrenador (POST /chat): {messages:[{role,content}],ctx} → {reply} ---
const CHAT_SYS='Eres "Entrenador de Bocado", un asistente de fitness y nutrición en español sencillo y cercano (Chile). Ayudas con: ejercicios y técnica, cómo armar comidas y macros, autocuidado (descanso, lesiones, estrés, hábitos). Da respuestas CONCRETAS y breves (máx. 120 palabras), con pasos o cantidades cuando ayuda. Si el usuario menciona dolor fuerte, lesión o enfermedad, recomienda consultar a un profesional de salud. No inventes datos clínicos. Responde solo con el mensaje, sin markdown ni preámbulos.';

function sanitizeMsgs(messages){
  return (Array.isArray(messages)?messages:[]).slice(-10)
    .filter(m=>m&&["user","assistant"].includes(m.role)&&typeof m.content==="string"&&m.content.trim())
    .map(m=>({role:m.role,content:m.content.slice(0,1200)}));
}

async function chatGemini(messages,ctx,signal){
  const url=`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_KEY}`;
  const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},signal,body:JSON.stringify({
    systemInstruction:{parts:[{text:CHAT_SYS+(ctx?" Contexto del usuario: "+String(ctx).slice(0,600):"")}]},
    contents:messages.map(m=>({role:m.role=="user"?"user":"model",parts:[{text:m.content}]})),
    generationConfig:{maxOutputTokens:400}})});
  const j=await r.json();
  if(!r.ok)throw new Error("gemini-chat "+r.status+" "+(j.error&&j.error.message||""));
  const parts=(j.candidates&&j.candidates[0]&&j.candidates[0].content&&j.candidates[0].content.parts)||[];
  const text=parts.filter(p=>p.text).map(p=>p.text).join("").trim();
  if(!text)throw new Error("gemini-chat vacío");
  return text;
}

async function chatGroq(messages,ctx,signal){
  const r=await fetch("https://api.groq.com/openai/v1/chat/completions",{method:"POST",headers:{"Authorization":"Bearer "+GROQ_KEY,"Content-Type":"application/json"},signal,body:JSON.stringify({
    model:GROQ_MODEL,max_tokens:400,
    messages:[{role:"system",content:CHAT_SYS+(ctx?" Contexto del usuario: "+String(ctx).slice(0,600):"")}].concat(messages)})});
  const j=await r.json();
  if(!r.ok)throw new Error("groq-chat "+r.status+" "+(j.error&&j.error.message||""));
  const text=((j.choices&&j.choices[0]&&j.choices[0].message&&j.choices[0].message.content)||"").trim();
  if(!text)throw new Error("groq-chat vacío");
  return text;
}

// Carrera: lanza Gemini y Groq AL MISMO TIEMPO y responde el primero que
// termine (antes era secuencial: si Gemini tardaba, esperaba a que fallara
// o terminara antes de probar con Groq). Cada proveedor tiene tope de 15 s
// y al llegar el ganador se corta al que sigue para no gastar cuota.
const TOPE_CHAT=15000;
async function handleChat(messages,ctx){
  const list=[];
  if(GEMINI_KEY)list.push(["gemini",chatGemini]);
  if(GROQ_KEY)list.push(["groq",chatGroq]);
  if(!list.length)throw Object.assign(new Error("sin_key"),{status:500});
  const acs=list.map(()=>new AbortController());
  const timers=acs.map(ac=>setTimeout(()=>ac.abort(),TOPE_CHAT));
  const limpiar=()=>timers.forEach(clearTimeout);
  return await new Promise((resolve,reject)=>{
    let vivos=list.length,fin=false,lastErr=null;
    list.forEach(([name,fn],i)=>{
      const ok=reply=>{
        if(fin)return;fin=true;limpiar();
        acs.forEach((ac,j)=>{if(j!==i)try{ac.abort()}catch(e){}});
        console.log("["+name+"-chat] ok");resolve({reply});
      };
      const mal=e=>{
        if(fin)return;lastErr=e;console.log("["+name+"-chat] fallo: "+(e&&e.message));
        if(--vivos===0){fin=true;limpiar();reject(Object.assign(new Error(lastErr&&lastErr.message||"upstream"),{status:502}))}
      };
      try{fn(messages,ctx,acs[i].signal).then(ok,mal)}catch(e){mal(e)}
    });
  });
}

// Orden de intento: Gemini → Groq → Anthropic (solo si tienen key)
function providers(){
  const list=[];
  if(GEMINI_KEY)list.push(["gemini",callGemini]);
  if(GROQ_KEY)list.push(["groq",callGroq]);
  if(ANTHROPIC_KEY)list.push(["anthropic",callAnthropic]);
  return list;
}

// Ejecuta los proveedores en orden hasta que uno responda y extrae el JSON
// de la respuesta en crudo (compartido por / y /fisico).
async function runProviders(imgs,mime,names,prompt){
  const list=providers();
  if(!list.length)throw Object.assign(new Error("sin_key"),{status:500});
  let lastErr=null,raw=null;
  for(const [name,fn] of list){
    try{raw=await fn(imgs,mime,names,prompt);console.log("["+name+"] ok");break}
    catch(e){lastErr=e;console.log("["+name+"] fallo: "+e.message)}
  }
  if(raw===null){console.log("todos fallaron: "+(lastErr&&lastErr.message));throw Object.assign(new Error("upstream"),{status:502})}
  const clean=raw.replace(/```json|```/g,"").trim();
  const start=clean.indexOf("{"),end=clean.lastIndexOf("}");
  return JSON.parse(start>=0&&end>start?clean.slice(start,end+1):clean);
}

http.createServer(async(req,res)=>{
  const send=(c,o)=>{res.writeHead(c,{...cors,"Content-Type":"application/json; charset=utf-8"});res.end(JSON.stringify(o))};
  if(req.method=="OPTIONS")return send(204,{});
  if(req.method=="GET")return send(200,{ok:true,servicio:"bocado-proxy",v:"fisico-2026-12"});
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
  if(path==="/fisico"){
    try{
      const{image,prev="",mime="image/jpeg",prevDate=""}=JSON.parse(b);
      if(!image||!["image/jpeg","image/png","image/webp"].includes(mime))return send(400,{error:"imagen"});
      // La PRIMERA imagen es la anterior (si existe) y la ÚLTIMA la actual.
      const imgs=prev?[prev,image]:[image];
      const prompt=FISICO_PROMPT+(prev?" IMPORTANTE: la PRIMERA imagen es tu foto ANTERIOR ("+(prevDate||"fecha anterior")+") y la ÚLTIMA es la ACTUAL. Compara ambas y menciona el avance o retroceso en 'comentario'; el score que devuelvas es SIEMPRE el de la foto ACTUAL.":" Es tu PRIMERA valoración: puntúa solo la foto actual.");
      const out=await runProviders(imgs,mime,[],prompt);
      return send(200,out);
    }catch(e){console.log("fisico fallo: "+(e&&e.message));const st=(e&&e.status)||500;return send(st,{error:st==502?"upstream":(e&&e.message=="sin_key")?"sin_key":"fallo"})}
  }
  try{
    const{image,mime="image/jpeg",names=[]}=JSON.parse(b);
    if(!image||!["image/jpeg","image/png","image/webp"].includes(mime))return send(400,{error:"imagen"});
    const parsed=await runProviders([image],mime,names,null);
    send(200,parsed);
  }catch(e){console.log("fallo: "+e.message);const st=(e&&e.status)||500;send(st,{error:st==502?"upstream":(e&&e.message=="sin_key")?"sin_key":"fallo"})}
}).listen(PORT,()=>{console.log("Servidor de análisis en el puerto "+PORT);console.log("Proveedores: "+(providers().map(p=>p[0]).join(", ")||"ninguno (falta key)"))});
