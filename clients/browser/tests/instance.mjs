// A fictional instance: only the Table API calls that README.md lists, each for a signed-in developer.
export const origin='https://acmedev.service-now.com';
export const ids={record:'1'.repeat(32),user:'2'.repeat(32),set:'3'.repeat(32),scope:'4'.repeat(32),other:'5'.repeat(32)};
export const token='fictional-token';
export class Instance {
  signedIn=true;
  user={sys_id:ids.user,name:'Dev Example',user_name:'dev.example'};
  tables={
    sys_user_preference:[
      {name:'sys_update_set',value:ids.set,user:ids.user},{name:'apps.current_app',value:ids.scope,user:ids.user},
      {name:'sys_update_set',value:ids.other,user:ids.other}],
    sys_update_set:[{sys_id:ids.set,name:'Greeting work',state:'in progress',is_default:'false',
      application:ids.scope,'application.name':'Acme App','application.scope':'x_acme_app',sys_updated_on:'2026-01-02 03:04:05'}],
    sys_scope:[{sys_id:ids.scope,name:'Acme App',scope:'x_acme_app'}],
    sys_properties:[{name:'glide.installation.production',value:'false'}],
    sys_script_include:[{sys_id:ids.record,name:'Greeting',script:'// saved\r\nvar λ = "<b>";',sys_scope:ids.scope,'sys_scope.scope':'x_acme_app',
      sys_mod_count:'7',sys_updated_on:'2026-01-02 03:04:05',sys_updated_by:'dev.example',active:'true'}],
  };
  hidden=new Set(); // "table.field" that the user may not read
  withheld=new Set(); // sys_ids that are counted, but left out of every list
  ignored=new Set(); // fields that a query does not know, so the instance drops their conditions without an error
  broken; // {table, offset} of the one page that fails
  denied=new Set(); // tables or 'concoursepicker'
  shown={}; // "table.field" to its display value, where that differs
  links={}; // "table.field" to its reference link URL, when sysparm_exclude_reference_link=false
  calls=[];
  unavailableScopes=new Set();
  lastSet=new Map();
  before=()=>{}; // called with each request; a returned reply replaces the normal one
  get record() { return this.tables.sys_script_include[0]; }
  #pref(name,value) {
    const prefs=this.tables.sys_user_preference;
    const existing=prefs.find(p=>p.user===this.user.sys_id && p.name===name);
    if (value===undefined) return existing?.value;
    if (existing) existing.value=value;
    else prefs.push({name,value,user:this.user.sys_id});
  }
  // Returns {status, type, body} for a path with its query.
  reply(path,userToken=token,method='GET',body) {
    this.calls.push(method==='GET'?path:`${method} ${path} ${body}`);
    const special=this.before(path,method,body);
    if (special) return special;
    const json=(status,value)=>({status,type:'application/json;charset=UTF-8',body:JSON.stringify(value)});
    const failure=(status,message)=>json(status,{error:{message,detail:'secret detail'},status:'failure'});
    if (!this.signedIn || userToken!==token) return failure(401,'User Not Authenticated');
    const url=new URL(path,origin);
    if (url.pathname.startsWith('/api/now/ui/concoursepicker/')) {
      if (this.denied.has('concoursepicker')) return failure(403,'Insufficient rights');
      const action=url.pathname.slice('/api/now/ui/concoursepicker/'.length);
      const scopes=[{sys_id:'global',name:'Global',scope:'global'},...this.tables.sys_scope];
      const offered=scopes.filter(s=>!this.unavailableScopes.has(s.sys_id));
      const sets=this.tables.sys_update_set;
      const setRow=sets.find(s=>s.sys_id===this.#pref('sys_update_set'));
      const scopeId=setRow?.application ?? 'global';
      const scopeRow=scopes.find(s=>s.sys_id===scopeId);
      if (method==='GET' && action==='application') {
        const list=offered.map(s=>({sysId:s.sys_id,name:s.name,scopeName:s.scope,className:'sys_app',protectionPolicyReadOnly:false}));
        return json(200,{result:{current:scopeId,list}});
      }
      if (method==='GET' && action==='current') {
        if (!scopeRow || !setRow) return failure(404,'No Record found');
        return json(200,{result:{
          currentUpdateSet:{name:`${setRow.name} [${scopeRow.name}]`,sysId:setRow.sys_id},
          currentApplication:{name:scopeRow.name,scopeName:scopeRow.scope,sysId:scopeRow.sys_id}
        }});
      }
      if (method==='PUT' && action==='application') {
        const {app_id}=JSON.parse(body);
        const app=offered.find(s=>s.sys_id===app_id);
        if (!app) return json(403,{error:{message:'ApplicationProcessor',detail:'Access to application denied'},status:'failure'});
        if (setRow) this.lastSet.set(scopeId,setRow.sys_id);
        const open=sets.filter(s=>s.application===app_id && s.state==='in progress');
        let next=open.find(s=>s.sys_id===this.lastSet.get(app_id)) ?? open.find(s=>s.is_default==='true');
        if (!next) {
          next={sys_id:crypto.randomUUID().replaceAll('-',''),name:'Default',is_default:'true',state:'in progress',
            application:app_id,'application.name':app.name,'application.scope':app.scope};
          sets.push(next);
        }
        // apps.current_app lags behind the picker.
        this.#pref('sys_update_set',next.sys_id);
        return json(200,{result:{app_id}});
      }
      if (method==='PUT' && action==='updateset') {
        const {sysId,name}=JSON.parse(body);
        const next=sets.find(s=>s.sys_id===sysId);
        if (!next) return failure(404,'No Record found');
        if (next.application!==scopeId || next.state!=='in progress' || name!==`${next.name} [${scopeRow.name}]`) return failure(400,'Invalid update set');
        this.#pref('sys_update_set',sysId);
        return json(200,{result:{success:true}});
      }
      return failure(404,'Not found');
    }
    const [,,,,table,id]=url.pathname.split('/');
    if (this.denied.has(table)) return failure(403,'Insufficient rights');
    const rows=table==='sys_user'?[this.user]:this.tables[table];
    if (!Array.isArray(rows)) return json(400,{error:{message:`Invalid table ${table}`,detail:null},status:'failure'});
    if (method==='PATCH') {
      const row=rows.find(r=>r.sys_id===id);
      if (!row) return failure(404,'No Record found');
      Object.assign(row,JSON.parse(body));
      row.sys_mod_count=String(Number(row.sys_mod_count)+1);
      row.sys_updated_on='2026-01-02 03:05:06';
      row.sys_updated_by=this.user.user_name;
      return json(200,{result:row});
    }
    const fields=url.searchParams.get('sysparm_fields')?.split(',');
    const all=url.searchParams.get('sysparm_display_value')==='all';
    const includeLinks=url.searchParams.get('sysparm_exclude_reference_link')==='false';
    const cut=row=>Object.fromEntries((fields ?? Object.keys(row)).filter(f=>f in row && !this.hidden.has(table+'.'+f))
      .map(f=>[f,all?{display_value:this.shown[table+'.'+f] ?? row[f],value:row[f],
        ...(includeLinks && this.links[table+'.'+f] ? {link:this.links[table+'.'+f]} : {})}:row[f]]));
    if (id) {
      const row=rows.find(r=>r.sys_id===id);
      return row?json(200,{result:cut(row)}):failure(404,'No Record found');
    }
    const query=url.searchParams.get('sysparm_query').split('^'), terms=query.filter(term=>!term.startsWith('ORDERBY') && !this.ignored.has(term.match(/^[\w.]+?(?=!=|=|LIKE|IN)/)?.[0]));
    const matchTerm=(row,term)=>{
      if (term==='sys_id=javascript:gs.getUserID()') return row.sys_id===this.user.sys_id;
      const [,name,op,value]=term.match(/^([\w.]+?)(!=|=|LIKE|IN)(.*)$/);
      if (op==='!=') return row[name]!==value;
      if (op==='LIKE') return String(row[name] ?? '').includes(value);
      return op==='='?row[name]===value:value.split(',').includes(row[name]);
    };
    // Group ^OR clauses with the preceding term.
    const groups=[];
    for (const term of terms) {
      if (term.startsWith('OR') && groups.length) groups.at(-1).push(term.slice(2));
      else groups.push([term]);
    }
    // Parent lists include child records unless the query restricts the class.
    const child=table==='sp_widget'?'sp_header_footer':table==='sys_script_client'?'catalog_script_client':undefined;
    const candidates=child && !this.denied.has(child)?rows.concat(this.tables[child] ?? []):rows;
    const found=candidates.filter(row=>groups.every(group=>group.some(term=>matchTerm(row,term))));
    if (url.pathname.startsWith('/api/now/stats/')) {
      const by=url.searchParams.get('sysparm_group_by');
      if (!by) return json(200,{result:{stats:{count:String(found.length)}}});
      return json(200,{result:Object.entries(Object.groupBy(found,row=>row[by])).map(([value,rows])=>
        ({stats:{count:String(rows.length)},groupby_fields:[{field:by,value}]}))});
    }
    if (query.includes('ORDERBYsys_id')) found.sort((a,b)=>a.sys_id<b.sys_id?-1:1);
    if (query.includes('ORDERBYname')) found.sort((a,b)=>a.name<b.name?-1:1);
    if (query.includes('ORDERBYDESCsys_updated_on')) found.sort((a,b)=>(b.sys_updated_on??'')<(a.sys_updated_on??'')?-1:1);
    const offset=Number(url.searchParams.get('sysparm_offset') ?? 0);
    if (this.broken?.table===table && this.broken.offset===offset) return failure(500,'Transaction cancelled');
    // As on a real instance, the page is cut first and access is checked afterwards.
    return json(200,{result:found.slice(offset,offset+Number(url.searchParams.get('sysparm_limit'))).filter(row=>!this.withheld.has(row.sys_id)).map(cut)});
  }
}
