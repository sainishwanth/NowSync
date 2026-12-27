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
    sys_update_set:[{sys_id:ids.set,name:'Greeting work',state:'in progress',is_default:'false'}],
    sys_scope:[{sys_id:ids.scope,name:'Acme App',scope:'x_acme_app'}],
    sys_properties:[{name:'glide.installation.production',value:'false'}],
    sys_script_include:[{sys_id:ids.record,name:'Greeting',script:'// saved\r\nvar λ = "<b>";',sys_scope:ids.scope,'sys_scope.scope':'x_acme_app',
      sys_mod_count:'7',sys_updated_on:'2026-01-02 03:04:05',sys_updated_by:'dev.example',active:'true'}],
  };
  hidden=new Set(); // "table.field" that the user may not read
  denied=new Set(); // tables
  shown={}; // "table.field" to its display value, where that differs
  calls=[];
  before=()=>{}; // called with each request; a returned reply replaces the normal one
  get record() { return this.tables.sys_script_include[0]; }
  // Returns {status, type, body} for a path with its query.
  reply(path,userToken=token,method='GET',body) {
    this.calls.push(method==='GET'?path:`${method} ${path} ${body}`);
    const special=this.before(path,method,body);
    if (special) return special;
    const json=(status,value)=>({status,type:'application/json;charset=UTF-8',body:JSON.stringify(value)});
    const failure=(status,message)=>json(status,{error:{message,detail:'secret detail'},status:'failure'});
    if (!this.signedIn || userToken!==token) return failure(401,'User Not Authenticated');
    const url=new URL(path,origin), [,,,,table,id]=url.pathname.split('/');
    if (this.denied.has(table)) return failure(403,'Insufficient rights');
    const rows=table==='sys_user'?[this.user]:(this.tables[table] ?? []);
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
    const cut=row=>Object.fromEntries((fields ?? Object.keys(row)).filter(f=>f in row && !this.hidden.has(table+'.'+f))
      .map(f=>[f,all?{display_value:this.shown[table+'.'+f] ?? row[f],value:row[f]}:row[f]]));
    if (id) {
      const row=rows.find(r=>r.sys_id===id);
      return row?json(200,{result:cut(row)}):failure(404,'No Record found');
    }
    const query=url.searchParams.get('sysparm_query').split('^'), terms=query.filter(term=>!term.startsWith('ORDERBY'));
    const found=rows.filter(row=>terms.every(term=>{
      if (term==='sys_id=javascript:gs.getUserID()') return row.sys_id===this.user.sys_id;
      const [,name,op,value]=term.match(/^([\w.]+?)(=|LIKE|IN)(.*)$/);
      if (op==='LIKE') return row[name].includes(value);
      return op==='='?row[name]===value:value.split(',').includes(row[name]);
    }));
    if (url.pathname.startsWith('/api/now/stats/')) {
      const by=url.searchParams.get('sysparm_group_by');
      if (!by) return json(200,{result:{stats:{count:String(found.length)}}});
      return json(200,{result:Object.entries(Object.groupBy(found,row=>row[by])).map(([value,rows])=>
        ({stats:{count:String(rows.length)},groupby_fields:[{field:by,value}]}))});
    }
    if (query.includes('ORDERBYsys_id')) found.sort((a,b)=>a.sys_id<b.sys_id?-1:1);
    if (query.includes('ORDERBYname')) found.sort((a,b)=>a.name<b.name?-1:1);
    const offset=Number(url.searchParams.get('sysparm_offset') ?? 0);
    return json(200,{result:found.slice(offset,offset+Number(url.searchParams.get('sysparm_limit'))).map(cut)});
  }
}
