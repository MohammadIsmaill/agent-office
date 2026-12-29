// Two or more people in one office map, driven through a real browser.
// node test/map.mjs <page url> <api url> <width> <height> <people> <name for screenshots>
// Set X to a Chromium path to use your own browser.
import {mkdirSync} from 'node:fs'; import {randomBytes} from 'node:crypto';
import {chromium} from 'playwright-core';
mkdirSync('test/out',{recursive:true});
const [page,api,w,h,n,tag]=process.argv.slice(2); const W=+w,H=+h,N=+n;
const sec=()=>randomBytes(18).toString('base64url'),room=sec(); let bad=0; const ok=(t,v,x='')=>{if(!v)bad++;console.log(v?'PASS':'FAIL',t,x)};
const post=(p,b)=>fetch(api+p,{method:'POST',headers:{'content-type':'text/plain'},body:JSON.stringify(b)}).then(r=>r.json().catch(()=>r.status));
const st=['working','working','idle','needs','working'];
const mk=(k,who)=>Array.from({length:k},(_,i)=>({id:i+1,name:`${who} ${i+1}`,task:`Task ${i+1} of ${who}`,state:st[i%5],status:st[i%5]==='needs'?'Needs you':st[i%5]==='idle'?'Taking a break':'Working',update:'Fixing the checkout total',asleep:false}));
const names=['Peter','Rana','Omar','Lea','Karim','Nour','Ziad','Tala','Jad','Mira','Sami'],sizes=[5,9,3,7,2,6,15,4,5,8,1]; const fr=names.slice(0,N-1).map((name,i)=>({name,key:sec(),i,x:0.2,z:0.9,at:0,say:'',said:0,bonk:'',since:0}));
const errs=[]; let b,t;
const beat=async f=>{const o=await post('/api/sync',{room,key:f.key,name:f.name,look:f.i+2,at:f.at,x:f.x,z:f.z,say:f.say,said:f.said,bonk:f.bonk,since:f.since,seen:0});f.bonk='';if(o?.you){f.you=o.you;f.last=o;f.at||=o.you}return o};
try{ b=await chromium.launch({executablePath:process.env.X,args:process.platform==="darwin"?["--use-angle=metal","--enable-gpu"]:[]});
 const c=await b.newContext({viewport:{width:W,height:H},deviceScaleFactor:W<600?2:1,hasTouch:W<600}); const p=await c.newPage(); p.on('pageerror',e=>errs.push(e.message)); p.on('console',m=>m.type()==='error'&&errs.push(m.text()));
 await p.goto(page+'#'+room); await p.fill('#name','Maya'); await p.keyboard.press('Enter'); await p.waitForTimeout(1500);
 const key=await p.evaluate(()=>localStorage.getItem('office-key')?.replace(/"/g,'')); const mine=mk(5,'Mine'); 
 console.log('agents post',JSON.stringify(await post('/api/agents',{room,key,agents:mine})).slice(0,80));
 await p.waitForTimeout(2500); ok('one office alone',await p.locator('.plate').count()===1,await p.locator('#count').textContent()); await p.screenshot({path:`test/out/${tag}-1.png`});
 for(const f of fr){await beat(f);await post('/api/agents',{room,key:f.key,agents:mk(sizes[f.i],f.name)});}
 t=setInterval(()=>{fr.forEach(beat);post('/api/agents',{room,key,agents:mine});fr.forEach(f=>post('/api/agents',{room,key:f.key,agents:mk(sizes[f.i],f.name)}))},2000);
 await p.waitForTimeout(6000); await p.screenshot({path:`test/out/${tag}-2.png`});
 const plates=await p.locator('.plate:not(.off)').allTextContents(); ok('every office is on the map',plates.length===N,plates.join(' / '));
 ok('no office switcher',await p.locator('#doors').count()===0);
 const f0=await p.evaluate(()=>officeFrames); await p.waitForTimeout(2000); const f1=await p.evaluate(()=>[officeFrames,officeDraws]); console.log('fps',(f1[0]-f0)/2,'draw calls',f1[1]);
 const hid=await p.evaluate(()=>{const T=[...document.querySelectorAll('.tag')];return [T.length,T.filter(t=>+getComputedStyle(t).opacity<.5||getComputedStyle(t).visibility==='hidden'||t.hidden).length]}); console.log('tags total/hidden',hid.join('/'));
 if(N>1){ const f=fr[0];
  // friend walks into my office
  f.at=f.last.people.find(q=>q.name==='Maya').id; f.x=.3; f.z=.85; await beat(f); await p.waitForTimeout(6500); 
  const gt=await p.locator('.tag[data-state=guest]').allTextContents(); ok('friend walked into my office',gt.some(s=>/Peter/.test(s)),gt.join('|')); await p.screenshot({path:`test/out/${tag}-3.png`});
  // I zoom to Peter's office by its name
  await p.locator('.plate',{hasText:'Peter'}).click(); await p.waitForTimeout(1800); await p.screenshot({path:`test/out/${tag}-4.png`}); ok('office names stay visible when zoomed in',(await p.locator('.plate:not(.off)').count())>=1,(await p.locator('.plate:not(.off)').allTextContents()).join(' / ')); ok('Whole map button shows after zooming',await p.locator('#all').isVisible());
  // walk there by clicking the ground
  let there=false; for(const [dx,dy] of (W<600?[[.62,.6],[.75,.58],[.55,.655]]:[[.62,.7],[.45,.72],[.7,.62],[.55,.8]])){await p.mouse.click(W*dx,H*dy);await p.waitForTimeout(900);if(await p.locator('#back').isVisible()){await p.keyboard.press('Escape');await p.locator('.plate',{hasText:'Peter'}).click();await p.waitForTimeout(1500)}await beat(f);const me=f.last.people.find(q=>q.name==='Maya');if(me.at===f.you){there=true;console.log('at',me.at,me.x.toFixed(2),me.z.toFixed(2));break}} ok('I walked to the friend’s office',there); await p.waitForTimeout(5000); await p.screenshot({path:`test/out/${tag}-5.png`});
  await p.locator('#all').click(); await p.waitForTimeout(1500); ok('Whole map returns',!(await p.locator('#all').isVisible()));
  // friend bonks one of my agents
  const mid=f.last.people.find(q=>q.name==='Maya').id; console.log('bonk target format', (await p.evaluate(()=>document.querySelector('.tag:not([data-state=guest])').dataset.id)));
  f.bonk=`${mid}:1`; await beat(f); await p.waitForTimeout(700); await p.screenshot({path:`test/out/${tag}-6.png`});
  // I bonk Peter's agent
  await p.evaluate(()=>0); const tg=p.locator(`.tag[data-id="${f.you}:1"]`); await p.locator('.plate',{hasText:'Peter'}).click();await p.waitForTimeout(1600);await tg.click(); await p.waitForTimeout(1300); await p.screenshot({path:`test/out/${tag}-7.png`}); ok('panel opens for a friend’s agent',(await p.locator('#panel').textContent()).includes('Peter 1')); await p.locator('#hit').click(); await p.waitForTimeout(1500); await beat(f); ok('the hit reaches everyone',f.last.bonks.some(q=>q.target===`${f.you}:1`),JSON.stringify(f.last.bonks)); await p.keyboard.press('Escape'); await p.waitForTimeout(500); await p.keyboard.press('Escape');
  await p.waitForTimeout(800);
 }
 if(process.env.LEAVE&&N>1){ const at=()=>p.evaluate(()=>[...document.querySelectorAll('.plate')].map(e=>e.style.transform).join());
  const a=await at(); await p.mouse.move(W*.5,H*.45); await p.mouse.down(); await p.mouse.move(W*.6,H*.5,{steps:6}); await p.mouse.up(); await p.waitForTimeout(400); ok('dragging moves the map',a!==await at());
  clearInterval(t); t=setInterval(()=>post('/api/agents',{room,key,agents:mine}),2000); const s=Date.now(); let c=N; while(c>1&&Date.now()-s<45000){await p.waitForTimeout(1000);c=await p.locator('.plate').count()} ok('offices close when friends leave',c===1,((Date.now()-s)/1000|0)+'s'); await p.waitForTimeout(1500); await p.screenshot({path:`test/out/${tag}-8.png`}); }
 ok('no errors',!errs.length,errs.slice(0,3).join(' | '));
}catch(e){bad++;console.log('STOP',e.message.slice(0,500),errs.slice(0,3))}finally{clearInterval(t);await b?.close();console.log(tag,bad?`${bad} failed`:'all passed')}
