"use strict";
var cards = [];
var store = null;       // {save, remove}
var query = "", sectorFilter = "", view = "cartes";
var layer = document.getElementById("layer");

function norm(s){return String(s||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();}
function el(tag, attrs, kids){
  var e=document.createElement(tag);
  for(var k in (attrs||{})){
    if(k==="text") e.textContent=attrs[k];
    else if(k.slice(0,2)==="on") e.addEventListener(k.slice(2),attrs[k]);
    else if(k==="class") e.className=attrs[k];
    else e.setAttribute(k,attrs[k]);
  }
  (kids||[]).forEach(function(c){ if(c) e.appendChild(typeof c==="string"?document.createTextNode(c):c); });
  return e;
}
function haystack(c){
  return norm([c.nom,c.entreprise,c.poste,c.secteur,(c.telephones||[]).join(" "),c.email,c.site,c.adresse,c.rencontre,c.notes].join(" "));
}

/* ---------- stockage : IndexedDB (sur ce téléphone) ---------- */
function idbOpen(){
  return new Promise(function(res,rej){
    var r=indexedDB.open("cartes-visite",1);
    r.onupgradeneeded=function(){ r.result.createObjectStore("cards",{keyPath:"id"}); };
    r.onsuccess=function(){ res(r.result); };
    r.onerror=function(){ rej(r.error); };
  });
}
function idbReq(req){ return new Promise(function(res,rej){ req.onsuccess=function(){res(req.result);}; req.onerror=function(){rej(req.error);}; }); }
async function initStore(){
  var db=await idbOpen();
  function os(mode){ return db.transaction("cards",mode).objectStore("cards"); }
  cards=await idbReq(os("readonly").getAll());
  store={
    save:async function(c){
      await idbReq(os("readwrite").put(c));
      var i=cards.findIndex(function(x){return x.id===c.id;});
      if(i>=0) cards[i]=c; else cards.push(c);
      render();
    },
    remove:async function(id){
      await idbReq(os("readwrite").delete(id));
      cards=cards.filter(function(x){return x.id!==id;});
      render();
    }
  };
  render();
  if(navigator.storage && navigator.storage.persist){ try{ navigator.storage.persist(); }catch(e){} }
}

/* ---------- lecture automatique via le petit serveur (Cloudflare Worker) ---------- */
function blobToBase64(b){
  return new Promise(function(res,rej){
    var fr=new FileReader();
    fr.onload=function(){ res(String(fr.result).split(",")[1]); };
    fr.onerror=function(){ rej(new Error("Image illisible")); };
    fr.readAsDataURL(b);
  });
}
function readerConfigured(){ return !!(window.APP_CONFIG && APP_CONFIG.workerUrl); }
async function askWorker(prompt,blobs){
  var code=""; try{ code=localStorage.getItem("code_acces")||""; }catch(e){}
  if(!code){ code=window.prompt("Code d’accès de la lecture automatique (une seule fois) :")||""; code=code.trim(); }
  if(!code) throw new Error("code d’accès manquant");
  var images=[]; for(var i=0;i<blobs.length;i++) images.push({media_type:"image/jpeg",data:await blobToBase64(blobs[i])});
  var r=await fetch(APP_CONFIG.workerUrl,{method:"POST",headers:{"content-type":"application/json","x-code":code},body:JSON.stringify({prompt:prompt,images:images})});
  var j=null; try{ j=await r.json(); }catch(e){}
  if(r.status===401){ try{localStorage.removeItem("code_acces");}catch(e){} throw new Error("code d’accès refusé"); }
  if(!r.ok||!j||j.error) throw new Error((j&&j.error)||("erreur serveur "+r.status));
  try{ localStorage.setItem("code_acces",code); }catch(e){}
  return j.text||"";
}

/* ---------- suggestions de secteurs proches ---------- */
var GROUPS=[
 "plombier chauffagiste sanitaire plomberie chauffage climatisation depannage zingueur",
 "electricien electricite domotique alarme antenniste climatisation depannage",
 "macon maconnerie facadier terrassier carreleur plaquiste platrier peintre couvreur charpentier menuisier batiment renovation",
 "peintre decorateur platrier plaquiste vitrier sols",
 "menuisier ebeniste charpentier agenceur cuisiniste serrurier vitrier",
 "serrurier vitrier depannage menuisier",
 "paysagiste jardinier espaces verts elagueur pepinieriste",
 "agent immobilier immobilier notaire diagnostiqueur syndic courtier banquier",
 "comptable expert-comptable comptabilite fiscaliste avocat juriste notaire assureur courtier banquier",
 "avocat juriste notaire huissier assureur",
 "assureur assurance courtier banquier banque credit",
 "coiffeur barbier estheticienne esthetique massage spa institut",
 "kine kinesitherapeute osteopathe medecin dentiste infirmier sante coach",
 "restaurateur restaurant traiteur boulangerie boucher cuisinier",
 "photographe videaste graphiste imprimeur communication webdesigner developpeur informatique",
 "informaticien developpeur webdesigner informatique depannage",
 "garagiste mecanicien carrosserie automobile controle technique",
 "demenageur transporteur livraison taxi",
 "nettoyage menage femme de menage entretien proprete",
 "coach sport preparateur nutrition dieteticien diet sante",
 "recrutement rh formation consultant"
].map(function(s){return s.split(" ");});
function lev(a,b){
  var m=a.length,n=b.length,d=[],i,j;
  for(i=0;i<=m;i++){d[i]=[i];}
  for(j=0;j<=n;j++){d[0][j]=j;}
  for(i=1;i<=m;i++)for(j=1;j<=n;j++)
    d[i][j]=Math.min(d[i-1][j]+1,d[i][j-1]+1,d[i-1][j-1]+(a[i-1]===b[j-1]?0:1));
  return d[m][n];
}
function similarWord(t,w){
  if(!t||!w) return false;
  if(t.length>=3 && (w.indexOf(t)===0 || t.indexOf(w)===0)) return true;
  if(t.length>=4 && w.indexOf(t)>=0) return true;
  if(t.length>=4 && lev(t,w)<=(t.length>=7?2:1)) return true;
  return false;
}
function relatedSectors(q){
  var terms=norm(q).split(/\s+/).filter(function(x){return x.length>=3;});
  if(!terms.length) return [];
  var words={}; terms.forEach(function(t){words[t]=1;});
  // élargir avec les groupes de métiers proches
  GROUPS.forEach(function(g){
    var hit=terms.some(function(t){return g.some(function(w){return similarWord(t,w)||similarWord(w,t);});});
    if(hit) g.forEach(function(w){words[w]=1;});
  });
  var secs={}; cards.forEach(function(c){var s=(c.secteur||"").trim(); if(s) secs[s]=1;});
  var out=[];
  Object.keys(secs).forEach(function(s){
    if(s===sectorFilter) return;
    var sw=norm(s).split(/[\s'’\-\/]+/).filter(Boolean);
    var ok=Object.keys(words).some(function(w){return sw.some(function(x){return similarWord(w,x)||similarWord(x,w);});});
    if(ok) out.push(s);
  });
  return out.sort(function(a,b){return a.localeCompare(b,"fr");}).slice(0,8);
}
function renderSugg(){
  var box=document.getElementById("sugg"); box.textContent="";
  var sg=relatedSectors(query);
  if(!sg.length) return;
  box.appendChild(el("span",{class:"s",text:"Secteurs proches :",style:"align-self:center;font-size:13px;color:var(--mute);flex:none"}));
  sg.forEach(function(s){
    box.appendChild(el("button",{class:"chip",text:"🔎 "+s,onclick:function(){
      query=""; document.getElementById("q").value=""; tree={cat:catOf(s),sec:s}; render();
    }}));
  });
}

/* ---------- arborescence : familles > secteurs > cartes ---------- */
var CATS=[
 ["🔧 Bâtiment & dépannage","plombier plomberie chauffagiste chauffage sanitaire electricien electricite macon maconnerie facadier terrassier carreleur plaquiste platrier peintre couvreur charpentier menuisier ebeniste serrurier vitrier isolation renovation batiment climatisation domotique zingueur artisan"],
 ["🌿 Jardin & extérieur","paysagiste jardinier jardin elagueur pepinieriste piscine cloture"],
 ["🏠 Immobilier & finance","immobilier immobiliere notaire diagnostiqueur syndic courtier banquier banque credit assureur assurance comptable comptabilite expert-comptable patrimoine fiscaliste"],
 ["⚖️ Juridique","avocat juriste huissier juridique"],
 ["💪 Sport, santé & bien-être","coach sport sportif preparateur kine kinesitherapeute osteopathe medecin dentiste infirmier sante dieteticien nutrition pharmacien sophrologue psychologue"],
 ["💇 Beauté","coiffeur barbier estheticienne esthetique massage spa institut manucure"],
 ["🍽️ Restauration & commerce","restaurateur restaurant traiteur boulanger boulangerie boucher boucherie cuisinier fleuriste commerce commercant epicerie cave"],
 ["💻 Numérique & communication","photographe videaste graphiste imprimeur imprimerie communication marketing webdesigner developpeur informatique informaticien web site digital"],
 ["🚗 Auto & transport","garagiste mecanicien carrosserie automobile auto transporteur transport taxi livraison demenageur"],
 ["🧹 Services","nettoyage menage proprete entretien conciergerie"],
 ["🤝 Business & formation","recrutement rh formation formateur consultant conseil bni reseau"]
].map(function(c){return {name:c[0],words:c[1].split(" ")};});
var OTHER="📁 Autres";
function catOf(sector){
  var sw=norm(sector).split(/[\s'’\-\/&,]+/).filter(function(x){return x.length>=3;});
  for(var i=0;i<CATS.length;i++){
    var ok=sw.some(function(x){return CATS[i].words.some(function(w){
      return x===w || (x.length>=4 && w.length>=4 && (x.indexOf(w)===0 || w.indexOf(x)===0));});});
    if(ok) return CATS[i].name;
  }
  return OTHER;
}
var tree={cat:null,sec:null};
function cardGrid(arr){
  var g=el("div",{class:"grid"});
  arr.forEach(function(c){
    var im=el("img",{alt:""}); if(c.recto) im.src=c.recto;
    g.appendChild(el("div",{class:"gcard",onclick:function(){showDetail(c.id);}},[im,el("div",{class:"g"},[
      el("div",{class:"t",text:c.nom||c.entreprise||"Sans nom"}),
      el("div",{class:"s",text:[c.secteur,c.rencontre].filter(Boolean).join(" · ")})])]));
  });
  return g;
}
function renderFilterTree(box){
  box.textContent="";
  var by={};
  cards.forEach(function(c){
    var sec=(c.secteur||"").trim()||"Sans secteur", k=catOf(sec);
    by[k]=by[k]||{}; (by[k][sec]=by[k][sec]||[]).push(c);
  });
  if(tree.cat && !by[tree.cat]) tree={cat:null,sec:null};
  if(tree.sec && (!tree.cat || !by[tree.cat][tree.sec])) tree.sec=null;
  function total(o){return Object.keys(o).reduce(function(n,k){return n+o[k].length;},0);}
  function chip(t,on,fn){box.appendChild(el("button",{class:"chip"+(on?" on":""),text:t,onclick:fn}));}
  if(!cards.length) return;
  if(!tree.cat){
    chip("Tout ("+cards.length+")",true,function(){});
    CATS.map(function(c){return c.name;}).concat([OTHER]).filter(function(k){return by[k];}).forEach(function(k){
      chip(k+" ("+total(by[k])+")",false,function(){tree={cat:k,sec:null};render();});
    });
    return;
  }
  chip("🌳 Tout",false,function(){tree={cat:null,sec:null};render();});
  chip("› "+tree.cat,!tree.sec,function(){tree.sec=null;render();});
  if(tree.sec){ chip("› "+tree.sec+" ("+by[tree.cat][tree.sec].length+")",true,function(){}); return; }
  Object.keys(by[tree.cat]).sort(function(a,b){return a.localeCompare(b,"fr");}).forEach(function(sec){
    chip(sec+" ("+by[tree.cat][sec].length+")",false,function(){tree.sec=sec;render();});
  });
}

/* ---------- liste ---------- */
function render(){
  var chips=document.getElementById("chips"); chips.textContent="";
  renderFilterTree(chips);
  sectorFilter=tree.sec||"";
  renderSugg();
  var terms=norm(query).split(/\s+/).filter(Boolean);
  var res=cards.filter(function(c){
    var sec=(c.secteur||"").trim()||"Sans secteur";
    if(tree.sec && sec!==tree.sec) return false;
    if(tree.cat && !tree.sec && catOf(sec)!==tree.cat) return false;
    var h=haystack(c); return terms.every(function(t){return h.indexOf(t)>=0;});
  }).sort(function(a,b){return (norm(a.nom||a.entreprise)).localeCompare(norm(b.nom||b.entreprise));});
  var list=document.getElementById("list"); list.textContent="";
  if(!res.length){
    list.appendChild(el("div",{class:"empty",text: cards.length ? "Aucune carte ne correspond. Essaie les secteurs proches proposés plus haut." : "Aucune carte pour l’instant. Appuie sur « Scanner » pour ajouter la première."}));
    return;
  }
  document.getElementById("vgrid").className="chip"+(view==="cartes"?" on":"");
  document.getElementById("vlist").className="chip"+(view==="liste"?" on":"");
  if(view==="cartes"){ list.appendChild(cardGrid(res)); return; }
  res.forEach(function(c){
    var img = el("img",{class:"thumb",alt:""}); if(c.recto) img.src=c.recto;
    var info = el("div",{},[
      el("div",{class:"t",text:c.nom||c.entreprise||"Sans nom"}),
      el("div",{class:"s",text:[c.nom?c.entreprise:"",(c.telephones||[])[0]].filter(Boolean).join(" · ")}),
      c.secteur?el("span",{class:"tag",text:c.secteur}):null
    ]);
    list.appendChild(el("div",{class:"item",onclick:function(){showDetail(c.id);}},[img,info]));
  });
}
document.getElementById("q").addEventListener("input",function(e){query=e.target.value;render();});
document.getElementById("vgrid").addEventListener("click",function(){view="cartes";render();});
document.getElementById("vlist").addEventListener("click",function(){view="liste";render();});
document.getElementById("vexp").addEventListener("click",function(){
  var m=document.getElementById("expmsg");
  if(!cards.length){m.textContent="Aucune carte à exporter.";return;}
  exportContacts(cards,"cartes-de-visite.csv",function(t,err){m.className=err?"err":"note";m.style.margin="6px 0 0";m.textContent=t||"";});
});
document.getElementById("add").addEventListener("click",function(){openEditor(null);});

/* ---------- export vers Contacts (vCard .vcf) ---------- */
function vEsc(v){ return String(v==null?"":v).replace(/\\/g,"\\\\").replace(/\n/g,"\\n").replace(/,/g,"\\,").replace(/;/g,"\\;"); }
function toVcf(list){
  return list.map(function(c){
    var parts=(c.nom||"").trim().split(/\s+/), first=parts.shift()||"", last=parts.join(" ");
    var full=(c.nom||c.entreprise||"Sans nom");
    var L=["BEGIN:VCARD","VERSION:3.0","N:"+vEsc(last)+";"+vEsc(first)+";;;","FN:"+vEsc(full)];
    if(c.entreprise) L.push("ORG:"+vEsc(c.entreprise));
    if(c.poste) L.push("TITLE:"+vEsc(c.poste));
    (c.telephones||[]).forEach(function(t){ L.push("TEL;TYPE=WORK,VOICE:"+vEsc(t)); });
    if(c.email) L.push("EMAIL;TYPE=INTERNET:"+vEsc(c.email));
    if(c.site) L.push("URL:"+vEsc(c.site));
    if(c.adresse) L.push("ADR;TYPE=WORK:;;"+vEsc(c.adresse)+";;;;");
    var notes=[c.rencontre?("Connu(e) : "+c.rencontre):"",c.secteur?("Secteur : "+c.secteur):"",c.notes||""].filter(Boolean).join(" | ");
    if(notes) L.push("NOTE:"+vEsc(notes));
    L.push("CATEGORIES:Cartes de visite"+(c.secteur?","+vEsc(c.secteur):""));
    L.push("END:VCARD");
    return L.join("\r\n");
  }).join("\r\n")+"\r\n";
}
async function exportContacts(list,filename,setMsg){
  var text=toVcf(list), name=filename.replace(/\.csv$/,".vcf");
  try{
    var file=new File([text],name,{type:"text/vcard"});
    if(navigator.canShare && navigator.canShare({files:[file]})){
      await navigator.share({files:[file],title:name});
      setMsg("Choisis « Contacts » dans la fenêtre de partage pour ajouter la fiche."); return;
    }
  }catch(e){ if(e&&e.name==="AbortError"){ setMsg("Export annulé."); return; } }
  try{
    var url=URL.createObjectURL(new Blob([text],{type:"text/vcard"}));
    var a=document.createElement("a"); a.href=url; a.download=name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function(){URL.revokeObjectURL(url);},4000);
    setMsg("Fichier "+name+" téléchargé : ouvre-le pour l’ajouter à tes contacts.");
  }catch(e){ setMsg("Export impossible.",true); }
}

/* ---------- scan : détection des bords, redressement, netteté ---------- */
function otsu(hist,total){
  var sum=0,i; for(i=0;i<256;i++) sum+=i*hist[i];
  var sB=0,wB=0,max=-1,t=0;
  for(i=0;i<256;i++){
    wB+=hist[i]; if(!wB) continue;
    var wF=total-wB; if(!wF) break;
    sB+=i*hist[i];
    var mB=sB/wB, mF=(sum-sB)/wF, v=wB*wF*(mB-mF)*(mB-mF);
    if(v>max){max=v;t=i;}
  }
  return t;
}
function defaultQuad(w,h){ var a=0.05; return [[a*w,a*h],[(1-a)*w,a*h],[(1-a)*w,(1-a)*h],[a*w,(1-a)*h]]; }
function median(a){ a.sort(function(x,y){return x-y;}); return a[a.length>>1]; }
// img = {width,height,data(RGBA)} ; renvoie [TL,TR,BR,BL] dans le repère de img
function detectQuadData(img){
  var w=img.width,h=img.height,d=img.data,x,y,i;
  var ring=Math.max(3,Math.round(0.05*Math.min(w,h))), R=[],G=[],B=[];
  for(y=0;y<h;y++)for(x=0;x<w;x++){
    if(x<ring||x>=w-ring||y<ring||y>=h-ring){ i=(y*w+x)*4; R.push(d[i]);G.push(d[i+1]);B.push(d[i+2]); }
  }
  var br=median(R),bg=median(G),bb=median(B);
  var dist=new Uint8Array(w*h), hist=new Array(256).fill(0);
  for(i=0;i<w*h;i++){
    var v=Math.round((Math.abs(d[i*4]-br)+Math.abs(d[i*4+1]-bg)+Math.abs(d[i*4+2]-bb))/3);
    dist[i]=v>255?255:v; hist[dist[i]]++;
  }
  // lissage 3x3
  var sm=new Uint8Array(w*h);
  for(y=1;y<h-1;y++)for(x=1;x<w-1;x++){
    var s=0; for(var dy=-1;dy<=1;dy++)for(var dx=-1;dx<=1;dx++) s+=dist[(y+dy)*w+x+dx];
    sm[y*w+x]=Math.round(s/9);
  }
  hist.fill(0); for(i=0;i<w*h;i++) hist[sm[i]]++;
  var thr=Math.max(18,otsu(hist,w*h));
  var mask=new Uint8Array(w*h); for(i=0;i<w*h;i++) mask[i]=sm[i]>thr?1:0;
  // dilatation 3x3 pour refermer les trous
  var dm=new Uint8Array(w*h);
  for(y=1;y<h-1;y++)for(x=1;x<w-1;x++){
    if(mask[y*w+x]||mask[y*w+x-1]||mask[y*w+x+1]||mask[(y-1)*w+x]||mask[(y+1)*w+x]) dm[y*w+x]=1;
  }
  // plus grande composante connexe
  var seen=new Uint8Array(w*h), q=new Int32Array(w*h), best=null;
  for(i=0;i<w*h;i++){
    if(!dm[i]||seen[i]) continue;
    var head=0,tail=0; q[tail++]=i; seen[i]=1;
    var cnt=0, tl=null,tr=null,brc=null,bl=null, mnS=1e9,mxS=-1e9,mnD=1e9,mxD=-1e9;
    while(head<tail){
      var p=q[head++], px=p%w, py=(p-px)/w; cnt++;
      var s2=px+py, d2=px-py;
      if(s2<mnS){mnS=s2;tl=[px,py];} if(s2>mxS){mxS=s2;brc=[px,py];}
      if(d2>mxD){mxD=d2;tr=[px,py];} if(d2<mnD){mnD=d2;bl=[px,py];}
      if(px>0&&dm[p-1]&&!seen[p-1]){seen[p-1]=1;q[tail++]=p-1;}
      if(px<w-1&&dm[p+1]&&!seen[p+1]){seen[p+1]=1;q[tail++]=p+1;}
      if(py>0&&dm[p-w]&&!seen[p-w]){seen[p-w]=1;q[tail++]=p-w;}
      if(py<h-1&&dm[p+w]&&!seen[p+w]){seen[p+w]=1;q[tail++]=p+w;}
    }
    if(!best||cnt>best.cnt) best={cnt:cnt,quad:[tl,tr,brc,bl]};
  }
  if(!best) return defaultQuad(w,h);
  var ratio=best.cnt/(w*h);
  if(ratio<0.08||ratio>0.93) return defaultQuad(w,h);
  var qd=best.quad;
  // rétrécir très légèrement vers le centre pour couper le liseré
  var cx=(qd[0][0]+qd[1][0]+qd[2][0]+qd[3][0])/4, cy=(qd[0][1]+qd[1][1]+qd[2][1]+qd[3][1])/4, k=0.012;
  return qd.map(function(p){return [p[0]+(cx-p[0])*k,p[1]+(cy-p[1])*k];});
}
function solveH(dst,src){ // homographie dst(rectangle) -> src
  var A=[],b=[],i;
  for(i=0;i<4;i++){
    var u=dst[i][0],v=dst[i][1],X=src[i][0],Y=src[i][1];
    A.push([u,v,1,0,0,0,-u*X,-v*X]); b.push(X);
    A.push([0,0,0,u,v,1,-u*Y,-v*Y]); b.push(Y);
  }
  var n=8,r,c,k;
  for(i=0;i<n;i++){
    var piv=i; for(r=i+1;r<n;r++) if(Math.abs(A[r][i])>Math.abs(A[piv][i])) piv=r;
    var t=A[i];A[i]=A[piv];A[piv]=t; var tb=b[i];b[i]=b[piv];b[piv]=tb;
    for(r=i+1;r<n;r++){
      var f=A[r][i]/A[i][i]; if(!f) continue;
      for(c=i;c<n;c++) A[r][c]-=f*A[i][c]; b[r]-=f*b[i];
    }
  }
  var x=new Array(n).fill(0);
  for(i=n-1;i>=0;i--){ var s=b[i]; for(k=i+1;k<n;k++) s-=A[i][k]*x[k]; x[i]=s/A[i][i]; }
  return x;
}
function warpData(src,quad,W,H,out){
  var h=solveH([[0,0],[W,0],[W,H],[0,H]],quad), sw=src.width,sh=src.height,sd=src.data,x,y;
  for(y=0;y<H;y++)for(x=0;x<W;x++){
    var den=h[6]*x+h[7]*y+1, sx=(h[0]*x+h[1]*y+h[2])/den, sy=(h[3]*x+h[4]*y+h[5])/den;
    if(sx<0)sx=0; if(sy<0)sy=0; if(sx>sw-1.001)sx=sw-1.001; if(sy>sh-1.001)sy=sh-1.001;
    var x0=sx|0,y0=sy|0,fx=sx-x0,fy=sy-y0,i00=(y0*sw+x0)*4,i10=i00+4,i01=i00+sw*4,i11=i01+4,o=(y*W+x)*4;
    for(var ch=0;ch<3;ch++){
      out[o+ch]=(sd[i00+ch]*(1-fx)+sd[i10+ch]*fx)*(1-fy)+(sd[i01+ch]*(1-fx)+sd[i11+ch]*fx)*fy;
    }
    out[o+3]=255;
  }
}
function enhanceData(img){ // étire le contraste puis accentue légèrement
  var w=img.width,h=img.height,d=img.data,i,hist=new Array(256).fill(0);
  for(i=0;i<w*h;i++){ hist[Math.round(0.299*d[i*4]+0.587*d[i*4+1]+0.114*d[i*4+2])]++; }
  var tot=w*h,acc=0,lo=0,hi=255;
  for(i=0;i<256;i++){acc+=hist[i]; if(acc>=tot*0.01){lo=i;break;}}
  acc=0; for(i=255;i>=0;i--){acc+=hist[i]; if(acc>=tot*0.01){hi=i;break;}}
  if(hi-lo<40){lo=0;hi=255;}
  var sc=255/(hi-lo);
  for(i=0;i<w*h;i++) for(var c=0;c<3;c++){ var v=(d[i*4+c]-lo)*sc; d[i*4+c]=v<0?0:v>255?255:v; }
  var cp=new Uint8ClampedArray(d), a=0.35, x,y;
  for(y=1;y<h-1;y++)for(x=1;x<w-1;x++){
    var o=(y*w+x)*4;
    for(var ch=0;ch<3;ch++){
      var v2=cp[o+ch]*(1+4*a)-a*(cp[o-4+ch]+cp[o+4+ch]+cp[o-w*4+ch]+cp[o+w*4+ch]);
      d[o+ch]=v2<0?0:v2>255?255:v2;
    }
  }
}
function scanSize(quad){
  function dd(a,b){return Math.hypot(a[0]-b[0],a[1]-b[1]);}
  var W=Math.max(dd(quad[0],quad[1]),dd(quad[3],quad[2])), H=Math.max(dd(quad[0],quad[3]),dd(quad[1],quad[2]));
  var long=1000, s=long/Math.max(W,H); W*=s; H*=s;
  // recaler sur un format carte (85×55 ou 3,5×2 po) si on en est proche
  var r=Math.max(W,H)/Math.min(W,H), best=null;
  [1.545,1.75].forEach(function(t){ if(Math.abs(r-t)/t<0.07 && (!best||Math.abs(r-t)<Math.abs(r-best))) best=t; });
  if(best){ if(W>=H) H=W/best; else W=H/best; }
  return [Math.max(80,Math.round(W)),Math.max(80,Math.round(H))];
}
function canvasToBlobUrl(cv){
  return new Promise(function(resolve,reject){
    cv.toBlob(function(b){
      if(!b) return reject(new Error("image"));
      var fr=new FileReader(); fr.onload=function(){resolve({blob:b,dataUrl:fr.result});}; fr.readAsDataURL(b);
    },"image/jpeg",0.78);
  });
}
function makeScan(srcCv,quad){
  var sctx=srcCv.getContext("2d"), src=sctx.getImageData(0,0,srcCv.width,srcCv.height);
  var wh=scanSize(quad), W=wh[0], H=wh[1];
  var cv=document.createElement("canvas"); cv.width=W; cv.height=H;
  var ctx=cv.getContext("2d"), out=ctx.createImageData(W,H);
  warpData(src,quad,W,H,out.data); enhanceData(out); ctx.putImageData(out,0,0);
  return canvasToBlobUrl(cv);
}
function loadCanvas(file){
  return new Promise(function(res,rej){
    var url=URL.createObjectURL(file), im=new Image();
    im.onload=function(){
      var r=Math.min(1,1800/Math.max(im.naturalWidth,im.naturalHeight));
      var cv=document.createElement("canvas"); cv.width=Math.round(im.naturalWidth*r); cv.height=Math.round(im.naturalHeight*r);
      cv.getContext("2d").drawImage(im,0,0,cv.width,cv.height); URL.revokeObjectURL(url); res(cv);
    };
    im.onerror=function(){rej(new Error("Image illisible"));};
    im.src=url;
  });
}
function rotateCanvas(cv){
  var o=document.createElement("canvas"); o.width=cv.height; o.height=cv.width;
  var x=o.getContext("2d"); x.translate(o.width,0); x.rotate(Math.PI/2); x.drawImage(cv,0,0); return o;
}
function autoQuad(cv){
  var r=Math.min(1,360/Math.max(cv.width,cv.height)), w=Math.round(cv.width*r), h=Math.round(cv.height*r);
  var s=document.createElement("canvas"); s.width=w; s.height=h;
  var cx=s.getContext("2d"); cx.drawImage(cv,0,0,w,h);
  var q=detectQuadData(cx.getImageData(0,0,w,h));
  return q.map(function(p){return [p[0]/r,p[1]/r];});
}
function dataUrlToBlob(u){
  var m=/^data:([^;]+);base64,(.*)$/.exec(u||""); if(!m) return null;
  var bin=atob(m[2]), arr=new Uint8Array(bin.length); for(var i=0;i<bin.length;i++) arr[i]=bin.charCodeAt(i);
  return new Blob([arr],{type:m[1]});
}
function openCrop(startCv,onDone){
  var cur=startCv, quad=autoQuad(cur), busy=false;
  var stage=el("div",{class:"stage"}), msg=el("div",{class:"note",text:"Ajuste les 4 points sur les coins de la carte, puis valide."});
  var svg=document.createElementNS("http://www.w3.org/2000/svg","svg"); svg.setAttribute("class","ov");
  var poly=document.createElementNS("http://www.w3.org/2000/svg","polygon");
  poly.setAttribute("fill","rgba(31,79,216,.15)"); poly.setAttribute("stroke","#1f4fd8"); poly.setAttribute("stroke-width","2"); svg.appendChild(poly);
  var disp=null, handles=[];
  function scale(){ return stage.clientWidth/cur.width; }
  function layout(){
    var s=scale(), pts=[];
    quad.forEach(function(p,i){ handles[i].style.left=(p[0]*s)+"px"; handles[i].style.top=(p[1]*s)+"px"; pts.push((p[0]*s)+","+(p[1]*s)); });
    poly.setAttribute("points",pts.join(" "));
  }
  function mount(){
    if(disp) disp.remove();
    disp=cur; disp.className="srcv"; stage.insertBefore(disp,stage.firstChild);
    layout();
  }
  [0,1,2,3].forEach(function(i){
    var hd=el("div",{class:"hd"}); handles.push(hd);
    hd.addEventListener("pointerdown",function(e){ e.preventDefault(); hd.setPointerCapture(e.pointerId); hd._on=true; });
    hd.addEventListener("pointermove",function(e){
      if(!hd._on) return;
      var r=stage.getBoundingClientRect(), s=scale();
      quad[i]=[Math.max(0,Math.min(cur.width,(e.clientX-r.left)/s)),Math.max(0,Math.min(cur.height,(e.clientY-r.top)/s))];
      layout();
    });
    function up(){hd._on=false;}
    hd.addEventListener("pointerup",up); hd.addEventListener("pointercancel",up);
  });
  stage.appendChild(svg); handles.forEach(function(h){stage.appendChild(h);});
  function finish(q,b1,b2){
    if(busy) return; busy=true; b1.disabled=true; b2.disabled=true; msg.className="note"; msg.textContent="Traitement…";
    setTimeout(function(){
      makeScan(cur,q).then(function(r){ sheet.remove(); onDone(r); })
        .catch(function(){ busy=false; b1.disabled=false; b2.disabled=false; msg.className="err"; msg.textContent="Échec du traitement, réessaie."; });
    },30);
  }
  var ok=el("button",{class:"btn p",text:"✓ Valider le scan"}), full=el("button",{class:"btn",text:"Garder la photo entière"});
  ok.addEventListener("click",function(){finish(quad,ok,full);});
  full.addEventListener("click",function(){finish([[0,0],[cur.width,0],[cur.width,cur.height],[0,cur.height]],ok,full);});
  var sheet=el("div",{class:"sheet",style:"z-index:40"},[el("div",{class:"in"},[
    el("div",{class:"bar"},[el("button",{class:"btn",text:"← Annuler",onclick:function(){sheet.remove();}}),
      el("button",{class:"btn",text:"↻ Pivoter",onclick:function(){cur=rotateCanvas(cur);quad=autoQuad(cur);mount();}}),
      el("button",{class:"btn",text:"Détecter",onclick:function(){quad=autoQuad(cur);layout();}})]),
    msg,stage,el("div",{class:"row"},[ok,full])
  ])]);
  layer.appendChild(sheet);
  mount();
  window.addEventListener("resize",layout);
}

/* ---------- images ---------- */
function shrink(file){
  return new Promise(function(resolve,reject){
    var url=URL.createObjectURL(file), im=new Image();
    im.onload=function(){
      var max=1000, r=Math.min(1,max/Math.max(im.width,im.height));
      var cv=document.createElement("canvas"); cv.width=Math.round(im.width*r); cv.height=Math.round(im.height*r);
      cv.getContext("2d").drawImage(im,0,0,cv.width,cv.height);
      URL.revokeObjectURL(url);
      cv.toBlob(function(b){
        if(!b) return reject(new Error("image"));
        var fr=new FileReader(); fr.onload=function(){resolve({blob:b,dataUrl:fr.result});}; fr.readAsDataURL(b);
      },"image/jpeg",0.7);
    };
    im.onerror=function(){reject(new Error("Image illisible"));};
    im.src=url;
  });
}

/* ---------- fiche ---------- */
function showDetail(id){
  var c=cards.find(function(x){return x.id===id;}); if(!c) return;
  layer.textContent="";
  var confirmDel=false;
  var delBtn=el("button",{class:"btn d",text:"Supprimer",onclick:async function(){
    if(!confirmDel){confirmDel=true;delBtn.textContent="Confirmer la suppression";return;}
    await store.remove(c.id); closeLayer();
  }});
  var detMsg=el("div",{class:"note"});
  function setDetMsg(t,err){detMsg.className=err?"err":"note";detMsg.textContent=t||"";}
  var rows=[];
  function add(k,v,href){ if(!v) return; rows.push(el("div",{class:"k",text:k}));
    rows.push(el("div",{class:"v"},[href?el("a",{href:href,text:v}):v])); }
  add("Entreprise",c.entreprise); add("Poste",c.poste); add("Secteur",c.secteur);
  (c.telephones||[]).forEach(function(t){add("Téléphone",t,"tel:"+t.replace(/[^\d+]/g,""));});
  add("E-mail",c.email,c.email?"mailto:"+c.email:null);
  add("Site",c.site,/^https:\/\//.test(c.site||"")?c.site:null);
  add("Adresse",c.adresse); add("Connu(e) grâce à / où",c.rencontre); add("Notes",c.notes);
  var tel=(c.telephones||[])[0];
  var sheet=el("div",{class:"sheet"},[el("div",{class:"in"},[
    el("div",{class:"bar"},[el("button",{class:"btn",text:"← Retour",onclick:closeLayer}),el("button",{class:"btn",text:"Modifier",onclick:function(){openEditor(c);}})]),
    el("h2",{text:c.nom||c.entreprise||"Sans nom"}),
    tel?el("div",{class:"row"},[el("a",{class:"btn p",href:"tel:"+tel.replace(/[^\d+]/g,""),text:"📞 Appeler"}),c.email?el("a",{class:"btn",href:"mailto:"+c.email,text:"✉️ Écrire"}):null]):null,
    el("div",{class:"row"},[el("button",{class:"btn",text:"👤 Enregistrer dans Contacts",onclick:function(){
      exportContacts([c],"contact-"+norm(c.nom||c.entreprise||"carte").replace(/[^a-z0-9]+/g,"-")+".csv",setDetMsg);}})]),
    detMsg,
    el("div",{class:"big"},[c.recto?el("img",{src:c.recto,alt:"Recto"}):null,c.verso?el("img",{src:c.verso,alt:"Verso"}):null])
  ].concat(rows).concat([el("div",{class:"row"},[delBtn])]))]);
  layer.appendChild(sheet);
}
function closeLayer(){layer.textContent="";}

/* ---------- scan + édition ---------- */
function openEditor(existing){
  layer.textContent="";
  var c = existing ? JSON.parse(JSON.stringify(existing)) : {id:"c"+Date.now().toString(36)+Math.random().toString(36).slice(2,6),telephones:[]};
  var busy=false;

  function drop(label,key){
    var inp=el("input",{type:"file",accept:"image/*",capture:"environment"});
    var box=el("label",{class:"drop"},[inp]);
    function paint(){ box.querySelectorAll("img,span").forEach(function(n){n.remove();});
      if(c[key]) box.appendChild(el("img",{src:c[key],alt:label})); else box.appendChild(el("span",{text:"📷 "+label+"\n(appuyer)"})); }
    inp.addEventListener("change",async function(){
      var f=inp.files&&inp.files[0]; if(!f) return;
      try{
        var cv=await loadCanvas(f); inp.value="";
        openCrop(cv,function(r){ c[key]=r.dataUrl; c["_blob_"+key]=r.blob; paint(); setMsg(""); });
      }catch(e){ setMsg("Image illisible, réessaie.",true); }
    });
    paint(); return box;
  }
  var msg=el("div",{class:"note"});
  function setMsg(t,err){msg.className=err?"err":"note";msg.textContent=t||"";}

  var f={};
  function field(label,key,opts){
    opts=opts||{};
    var i = opts.area ? el("textarea",{class:"fi"}) : el("input",{class:"fi",type:opts.type||"text"});
    if(opts.list) i.setAttribute("list",opts.list);
    if(opts.ph) i.setAttribute("placeholder",opts.ph);
    i.value = key==="telephones" ? (c.telephones||[]).join(" / ") : (c[key]||"");
    f[key]=i;
    return el("div",{},[el("label",{class:"f",text:label}),i]);
  }
  var dl=el("datalist",{id:"secs"});
  Array.from(new Set(cards.map(function(x){return (x.secteur||"").trim();}).filter(Boolean))).forEach(function(s){dl.appendChild(el("option",{value:s}));});

  var analyse=el("button",{class:"btn p",text:"✨ Lire la carte automatiquement",onclick:async function(){
    if(busy) return;
    if(!c._blob_recto && !c._blob_verso && !c.recto && !c.verso){ setMsg("Ajoute d’abord une photo (recto et/ou verso).",true); return; }
    if(!readerConfigured()){ setMsg("La lecture automatique n’est pas encore branchée : remplis les champs à la main.",true); return; }
    busy=true; analyse.disabled=true; setMsg("Lecture en cours…");
    try{
      var blobs=[c._blob_recto||dataUrlToBlob(c.recto),c._blob_verso||dataUrlToBlob(c.verso)].filter(Boolean);
      if(!blobs.length) throw new Error("Reprends la photo pour lancer la lecture.");
      var prompt="Voici le recto"+(blobs.length>1?" puis le verso":"")+" d’une carte de visite. Extrais les informations et réponds UNIQUEMENT par un objet JSON, sans texte autour, avec ces clés : "+
        "nom (prénom et nom de la personne), entreprise, poste, telephones (tableau de chaînes, format français lisible), email, site (URL complète en https si possible), adresse, "+
        "secteur (le métier ou domaine en 1 à 3 mots, en français, au singulier, comme on le chercherait : « Plombier », « Électricien », « Agent immobilier », « Expert-comptable »…), "+
        "notes (autres infos utiles : horaires, spécialités, zone d’intervention, courte phrase). Mets une chaîne vide ou un tableau vide si une info est absente. N’invente rien.";
      var out={text:await askWorker(prompt,blobs)};
      var raw=String(out.text||""); var d=null; var m=raw.match(/\{[\s\S]*\}/); if(m){ try{ d=JSON.parse(m[0]); }catch(e){} }
      if(!d){ d={}; ["nom","entreprise","poste","email","site","adresse","secteur","notes"].forEach(function(k){ var mm=raw.match(new RegExp('"'+k+'"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"')); if(mm) d[k]=mm[1]; }); var tm=raw.match(/"telephones"\s*:\s*\[([^\]]*)\]/); if(tm){ d.telephones=(tm[1].match(/"([^"]*)"/g)||[]).map(function(s){return s.slice(1,-1);}); } if(!d.nom && !d.entreprise && !d.email && !(d.telephones&&d.telephones.length)) throw new Error("Réponse illisible. Claude a répondu : "+(raw.slice(0,200)||"(rien)")); }
      ["nom","entreprise","poste","email","site","adresse","secteur","notes"].forEach(function(k){ if(typeof d[k]==="string" && d[k].trim()){ f[k].value=d[k].trim(); } });
      if(Array.isArray(d.telephones) && d.telephones.length) f.telephones.value=d.telephones.map(String).join(" / ");
      setMsg("Carte lue. Vérifie les champs puis enregistre.");
    }catch(e){
      setMsg((e && e.message) ? "Lecture impossible : "+e.message : "Lecture impossible, remplis à la main.",true);
    }
    busy=false; analyse.disabled=false;
  }});

  var save=el("button",{class:"btn p",text:"Enregistrer",onclick:async function(){
    var out={id:c.id,recto:c.recto||"",verso:c.verso||"",createdAt:c.createdAt||Date.now()};
    ["nom","entreprise","poste","email","site","adresse","secteur","rencontre","notes"].forEach(function(k){out[k]=f[k].value.trim();});
    out.telephones=f.telephones.value.split(/[\/;,\n]+/).map(function(s){return s.trim();}).filter(Boolean);
    if(!out.nom && !out.entreprise && !out.telephones.length && !out.recto){ setMsg("Ajoute au moins une photo ou un nom.",true); return; }
    save.disabled=true; setMsg("Enregistrement…");
    try{ await store.save(out); closeLayer(); }
    catch(e){ save.disabled=false; setMsg("Échec de l’enregistrement ("+(e&&e.message||"erreur")+"). Réessaie.",true); }
  }});

  layer.appendChild(el("div",{class:"sheet"},[el("div",{class:"in"},[
    el("div",{class:"bar"},[el("button",{class:"btn",text:"← Annuler",onclick:closeLayer}),el("strong",{text:existing?"Modifier":"Nouvelle carte"})]),
    el("div",{class:"snap"},[drop("Recto","recto"),drop("Verso (optionnel)","verso")]),
    el("div",{class:"row"},[analyse]),
    msg,
    field("Nom","nom"),field("Entreprise","entreprise"),field("Poste","poste"),
    field("Secteur d’activité","secteur",{list:"secs",ph:"ex. Plombier"}),dl,
    field("Téléphone(s) — sépare par /","telephones",{type:"tel"}),
    field("E-mail","email",{type:"email"}),field("Site web","site"),field("Adresse","adresse"),
    field("Où / comment je l’ai connu(e) (optionnel)","rencontre",{ph:"ex. BNI, recommandé par Kevin, salon…"}),
    field("Notes","notes",{area:true}),
    el("div",{class:"row"},[save])
  ])]));
}

initStore();
render();
if("serviceWorker" in navigator){ window.addEventListener("load",function(){ navigator.serviceWorker.register("sw.js").catch(function(){}); }); }
