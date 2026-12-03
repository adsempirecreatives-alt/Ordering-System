const { randomUUID } = require('node:crypto');
const URL_BASE = process.env.SUPABASE_URL?.replace(/\/$/, '');
const ANON = process.env.SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const statuses = ['Request Received','For Quotation','Quotation Sent','Order Confirmed','For Production','Ready for Pickup / Delivery','Completed','Cancelled'];
const fail = (status,message) => {throw Object.assign(new Error(message),{status});};
const str = (v,max=500) => typeof v==='string' ? v.trim().slice(0,max) : '';
const uuid = v => typeof v==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
async function call(path,{key=ANON,token=key,method='GET',body,headers={}}={}) {
  const r=await fetch(URL_BASE+path,{method,headers:{apikey:key,Authorization:'Bearer '+token,...(body!==undefined?{'Content-Type':'application/json'}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
  if(!r.ok) { console.error('Supabase request failed',r.status,path.split('?')[0]); fail(r.status===401||r.status===403?403:502,'Database or authentication request failed.'); }
  const t=await r.text(); return t?JSON.parse(t):null;
}
function rest(table,query='',opts={}){return call('/rest/v1/'+table+query,opts)}
async function catalog(token=ANON,admin=false){
  const rows=await rest('products','?select=*,categories(name)&order=name.asc'+(admin?'':'&active=eq.true'),{token});
  return rows.map(({categories,...p})=>({...p,category:categories?.name||'Other Corporate Giveaways'}));
}
function cookie(req){return (req.headers.cookie||'').match(/(?:^|;\s*)ae_session=([^;]+)/)?.[1];}
function setCookie(res,token='',age=0){res.setHeader('Set-Cookie',`ae_session=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}`);}
async function adminToken(req){const token=cookie(req);if(!token)fail(401,'Please sign in.');const ok=await call('/rest/v1/rpc/is_admin',{token,method:'POST',body:{}});if(ok!==true)fail(403,'Administrator access required.');return token;}
async function readBody(req){if(req.body!==undefined && req.body!==null && typeof req.body==='object'&&!Buffer.isBuffer(req.body))return req.body;const parts=[];let n=0; if(typeof req.body==='string'||Buffer.isBuffer(req.body)){parts.push(Buffer.from(req.body));n=parts[0].length;}else for await(const c of req){n+=c.length;if(n>4*1024*1024)fail(413,'Request too large.');parts.push(c);}if(n>4*1024*1024)fail(413,'Request too large.');const raw=Buffer.concat(parts);try{return JSON.parse(raw.toString());}catch{fail(400,'Invalid JSON.');}}
async function form(req){const parts=[];let n=0; if(Buffer.isBuffer(req.body)||typeof req.body==='string'){parts.push(Buffer.from(req.body));n=parts[0].length;}else for await(const c of req){n+=c.length;if(n>4*1024*1024)fail(413,'Request too large.');parts.push(c);}if(n>4*1024*1024)fail(413,'Request too large.');try{return await new Response(Buffer.concat(parts),{headers:{'Content-Type':req.headers['content-type']||''}}).formData();}catch{fail(400,'Invalid form data.');}}
module.exports = async function handler(req,res){
 res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
 try{
  if(!URL_BASE||!ANON||!SERVICE)fail(503,'Server configuration missing.');
  const action=new URL(req.url,'https://local.invalid').searchParams.get('action');
  if(req.method==='POST') {const origin=req.headers.origin; if(origin){let host;try{host=new URL(origin).host;}catch{fail(403,'Invalid origin.');}if(host!==req.headers.host)fail(403,'Invalid origin.');}else fail(403,'Origin required.');}
  if(req.method==='GET'&&action==='products')return res.status(200).json(await catalog());
  if(req.method==='POST'&&action==='login'){
   const b=await readBody(req); if(!str(b.email)||typeof b.password!=='string')fail(400,'Email and password required.');
   const auth=await call('/auth/v1/token?grant_type=password',{method:'POST',body:{email:b.email,password:b.password}});
   if(await call('/rest/v1/rpc/is_admin',{token:auth.access_token,method:'POST',body:{}})!==true)fail(403,'Administrator access required.');
   setCookie(res,auth.access_token,Math.min(auth.expires_in||3600,3600));return res.status(200).json({ok:true});
  }
  if(req.method==='POST'&&action==='logout'){setCookie(res);return res.status(200).json({ok:true});}
  if(req.method==='POST'&&action==='submit'){
   const f=await form(req),get=(k,m)=>str(f.get(k),m);let items;try{items=JSON.parse(f.get('items'));}catch{fail(400,'Invalid cart.');}
   const name=get('name',150),email=get('email',254),phone=get('phone',50),fulfillment=get('fulfillment',20),deadline=get('deadline',10);
   if(!name||!/^\S+@\S+\.\S+$/.test(email)||!phone||!['Pickup','Delivery'].includes(fulfillment)||!f.get('consent')||!Array.isArray(items)||!items.length||items.length>30)fail(400,'Complete all required fields.');
   if(deadline&&!/^\d{4}-\d{2}-\d{2}$/.test(deadline))fail(400,'Invalid deadline.');
   items=items.map(i=>{if(!i||!uuid(i.product_id)||!Number.isSafeInteger(i.quantity)||i.quantity<1||i.quantity>1000000)fail(400,'Invalid product or quantity.');return {product_id:i.product_id,quantity:i.quantity,color:str(i.color,100),branding:str(i.branding,100),notes:str(i.notes,1000)};});
   const file=f.get('artwork');let path=null,artworkName=null;
   if(file&&typeof file!=='string'&&file.size){if(file.size>3*1024*1024)fail(413,'Artwork must be under 3 MB.');const buf=Buffer.from(await file.arrayBuffer());const types={'application/pdf':['pdf',buf.subarray(0,5).toString()==='%PDF-'],'image/png':['png',buf.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))],'image/jpeg':['jpg',buf[0]===255&&buf[1]===216&&buf[2]===255]};const kind=types[file.type];if(!kind||!kind[1])fail(400,'Invalid artwork format.');path=randomUUID()+'.'+kind[0];artworkName=str(file.name,255);const upload=await fetch(URL_BASE+'/storage/v1/object/customer-artworks/'+path,{method:'POST',headers:{apikey:SERVICE,Authorization:'Bearer '+SERVICE,'Content-Type':file.type},body:buf});if(!upload.ok)fail(502,'Artwork upload failed.');}
   try{const reference=await call('/rest/v1/rpc/submit_order_request',{key:SERVICE,method:'POST',body:{payload:{name,email,phone,company:get('company',150),fulfillment,deadline:deadline||null,notes:get('notes',3000),artwork_name:artworkName,artwork_path:path,items}}});return res.status(200).json({reference});}catch(e){if(path)await call('/storage/v1/object/customer-artworks',{key:SERVICE,method:'DELETE',body:{prefixes:[path]}}).catch(()=>{});throw e;}
  }
   // Secure customer artwork viewing and download
if (req.method === 'GET' && action === 'artwork') {

    const token = await adminToken(req);

    const params = new URL(
        req.url,
        'https://local.invalid'
    ).searchParams;

    const id = params.get('id');
    const download = params.get('download') === '1';

    if (!uuid(id)) {
        fail(400, 'Invalid order ID.');
    }

    const orders = await rest(
        'order_requests',
        '?select=artwork_path,artwork_name&id=eq.' + id,
        { token }
    );

    if (!orders.length || !orders[0].artwork_path) {
        fail(404, 'Artwork not found.');
    }

    const order = orders[0];

    const path = order.artwork_path
        .split('/')
        .map(encodeURIComponent)
        .join('/');

    const response = await fetch(
        URL_BASE +
        '/storage/v1/object/authenticated/customer-artworks/' +
        path,
        {
            headers: {
                apikey: ANON,
                Authorization: 'Bearer ' + token
            }
        }
    );

    if (!response.ok) {
        fail(404, 'Unable to retrieve artwork.');
    }

    const mime = (
        response.headers.get('content-type') || ''
    ).split(';')[0].trim().toLowerCase();

    const allowedTypes = [
        'image/jpeg',
        'image/png',
        'image/webp',
        'application/pdf'
    ];

    const safeType = allowedTypes.includes(mime);

    const filename = encodeURIComponent(
        order.artwork_name || 'artwork'
    ).replace(/['()*]/g, c =>
        '%' + c.charCodeAt(0).toString(16).toUpperCase()
    );

    const disposition =
        download || !safeType ? 'attachment' : 'inline';

    res.setHeader(
        'Content-Type',
        safeType ? mime : 'application/octet-stream'
    );

    res.setHeader(
        'Content-Disposition',
        disposition + "; filename*=UTF-8''" + filename
    );

    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const buffer = Buffer.from(
        await response.arrayBuffer()
    );

    return res.status(200).send(buffer);
}
  if(req.method==='GET'&&action==='admin'){
   const token=await adminToken(req);const [rows,products]=await Promise.all([rest('order_requests','?select=*,customers(name,company,email,phone),order_items(*)&order=created_at.desc',{token}),catalog(token,true)]);
   const requests=rows.map(({customers,order_items,...r})=>({...r,...customers,items:order_items}));return res.status(200).json({requests,products});
  }
  if(req.method==='POST'&&action==='status'){
   const token=await adminToken(req),b=await readBody(req);if(!uuid(b.id)||!statuses.includes(b.status))fail(400,'Invalid order status.');const r=await rest('order_requests','?id=eq.'+b.id,{token,method:'PATCH',body:{status:b.status},headers:{Prefer:'return=representation'}});if(!r.length)fail(404,'Order not found.');return res.status(200).json({ok:true});
  }
  if(req.method==='POST'&&action==='product'){
   const token=await adminToken(req),b=await readBody(req);const name=str(b.name,150),category=str(b.category,150),image=str(b.image_url,2000);if(!uuid(b.id)||!name||!category||!Number.isSafeInteger(b.moq)||b.moq<1||typeof b.active!=='boolean')fail(400,'Invalid product.');if(image){try{if(new URL(image).protocol!=='https:')throw Error();}catch{fail(400,'Invalid image URL.');}}
   const cats=await rest('categories','?on_conflict=name',{token,method:'POST',body:{name:category},headers:{Prefer:'resolution=merge-duplicates,return=representation'}});
   await rest('products','?on_conflict=id',{token,method:'POST',body:{id:b.id,name,category_id:cats[0].id,description:str(b.description,3000),moq:b.moq,image_url:image||null,active:b.active},headers:{Prefer:'resolution=merge-duplicates'}});return res.status(200).json({ok:true});
  }
  fail(404,'Unknown endpoint.');
 }catch(e){if(!e.status)console.error('Ordering API unexpected error',e.name);return res.status(e.status||500).json({error:e.status?e.message:'Server error.'});}
};
module.exports.config={api:{bodyParser:false}};
