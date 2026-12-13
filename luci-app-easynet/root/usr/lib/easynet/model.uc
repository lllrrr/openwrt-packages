'use strict';
import { cursor } from 'uci';
import { readfile, writefile, popen, access, open } from 'fs';
const u = cursor(), dir='/etc/easynet/', op=ARGV[0];
function cmd(s) {
    let p=popen(s+' 2>/dev/null');
    if (!p) return '';
    let out=p.read('all'); p.close(); return trim(out || '');
}
function read(p){return trim(readfile(dir+p)||'');}
function check(ok,why){if(!ok) die(why);}
function put(p,s){check(writefile(dir+p,s)==length(s),'不能写入 '+p);}
function out(v){print(sprintf('%J\n',v));}
function rows(s){return length(s)?split(s,'\n'):[];}
const transports={etudp:'udp',etws:'tcp',etwss:'tcp',etquic:'udp',etwg:'udp'};
function current(){
    let c=u.get_all('easynet','main')||{};
    for(let k in keys(c)) if(substr(k,0,1)=='.') delete c[k];
    c.lan = c.lan || '';
    c.mode='side'; c.port='lan'; c.gateway=c.gateway||'';
    c.pool = c.pool || '';
    c.compact = c.compact || '0';
    c.endpoint = c.endpoint || '';
    c.endpoint6 = c.endpoint6 || '';
    c.secure=c.secure||'0';
    for(let k in keys(transports))c[k]=c[k]||'';
    c.branches=[];
    u.foreach('easynet','branch',function(b){
        push(c.branches,{name:b.name,ip:b.ip,key:b.key,nets:b.nets||[],via6:b.via6||'0'});
    });
    return c;
}
function parse(s,role){
    check(type(s)=='string','缺少地址');
    let m=match(s,/^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\/([0-9]{1,2})$/);
    check(m,'地址格式应为 IPv4/掩码位数：'+s);
    let ip=0;
    for(let i=1;i<=4;i++){
        let n=int(m[i],10);
        check(n<=255 && ''+n==m[i],'IPv4 格式错误：'+s);
        ip=ip*256+n;
    }
    let bits=int(m[5],10);
    check(bits<=32 && ''+bits==m[5],'无效前缀：'+s);
    if(role!='route'){
        check((+m[1]==10 || (+m[1]==172 && +m[2]>=16 && +m[2]<32) || (+m[1]==192 && +m[2]==168)),'只支持 RFC1918 私有网段：'+s);
        check(bits>=8 && bits<=30 && (+m[1]==10 || bits>=(+m[1]==172?12:16)),'掩码超出范围：'+s);
    }
    let block=1<<(32-bits),lo=ip-(ip%block),hi=lo+block-1;
    if(role=='net') check(ip==lo,'请填网络地址：'+s);
    if(role=='iface') check(ip>lo && ip<hi,'请填可用接口地址：'+s);
    return {ip,lo,hi,cidr:sprintf('%d.%d.%d.%d/%d',(lo>>24)&255,(lo>>16)&255,(lo>>8)&255,lo&255,bits)};
}
function lanInfo(){
    let r=cmd('ubus call network.interface.lan status');
    let a=r?json(r)?.['ipv4-address']?.[0]:null;
    return a?parse(a.address+'/'+a.mask,'route').cidr:'';
}
function uplink(){
    let port='lan';
    let raw=cmd('ubus call network.interface.'+port+' status');
    let a=raw?json(raw):{}, v=a?.['ipv4-address']?.[0];
    let gw=u.get('network',port,'gateway')||'';
    return {addr:v?v.address:'',mask:v?v.mask:0,gw:gw,dev:a?.l3_device||''};
}
// Only project public, useful fields. The verbose CLI also returns transport
// addresses, identity and handshake material that must never reach the UI.
function etPeers(){
    let data=json(cmd('/usr/lib/easynet/easytier-cli -p 127.0.0.1:15889 -o json -v peer'));
    let items=[];
    for(let item in data){
        let route=item.route, ip=route?.ipv4_addr?.address?.addr;
        if(!route || route.cost==0 || ip==null || length(items)>=128)continue;
        let addr=sprintf('%d.%d.%d.%d',(ip>>24)&255,(ip>>16)&255,(ip>>8)&255,ip&255);
        let p={ip:addr,name:substr(route.hostname||addr,0,80),via:'',direct:false,
            rx:null,tx:null,ms:route.path_latency,loss:null};
        for(let c in (item.peer?.conns||[])){
            if(c.is_closed || !c.stats || c.peer_id!=route.peer_id)continue;
            p.direct=true;
            p.rx=(p.rx||0)+c.stats.rx_bytes;
            p.tx=(p.tx||0)+c.stats.tx_bytes;
            p.via=c.tunnel?.tunnel_type||'p2p';
            p.ms=c.stats.latency_us/1000.0;
            p.loss=c.loss_rate;
        }
        push(items,p);
    }
    return items;
}
// Sample only routed inner IPv4 connections. No addresses of individual LAN
// hosts, port numbers, connection payloads or raw conntrack records leave here.
function publicEndpoints(c){
    let services={tcp:'tcp://'+c.endpoint+':'+c.tcp};
    for(let k in keys(transports))if(c[k]){
        let p=substr(k,2);
        services[p]=p+'://'+c.endpoint+':'+c[k];
    }
    return services;
}
function showIP(x){return sprintf('%d.%d.%d.%d',(x>>24)&255,(x>>16)&255,(x>>8)&255,x&255);}
function credentials(args){
    let data;
    try { data=json(cmd('/usr/lib/easynet/easytier-cli -p 127.0.0.1:15889 -o json credential '+args)); }
    catch(e){die('凭证服务未就绪，请检查 EasyTier 版本和运行状态');}
    return data;
}
function enrollment(op,q){
    let c=current(), net=parse(c.et,'iface'), prefix=split(c.et,'/')[1];
    check(c.enabled=='1' && access('/sys/class/net/ezet'),'请先启用并应用总部 EasyTier 入口');
    check(c.endpoint && match(c.endpoint,/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/),'请在总部设置中填写 IPv4 地址或域名');
    check(match(c.group,/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,47}$/),'请核查网络名');
    let offers=publicEndpoints(c), endpoints=etPeers(), members=[], reserved={}, devices={};
    check(length(endpoints)<128,'在线终端数量达到采集上限，暂不分配地址');
    for(let x in endpoints){reserved[x.ip]=true;devices[lc(x.name)]=true;}
    let stored=read('issued.json'), fixed=stored?json(stored):{};
    function remember(id,name,ip,mode,until){
        reserved[ip]=true;devices[lc(name)]=true;
        push(members,{id,name,ip,mode,until});
    }
    for(let id,r in fixed)remember(id,r.name,r.ip,'shared',0);
    if(c.secure=='1'){
        let list=credentials('list').credentials;
        check(type(list)=='array','无法读取独立凭证列表');
        for(let r in list){
            let m=match(r.credential_id,/^en_([0-9.]{7,15})_([a-f0-9-]{36})_([A-Za-z0-9][A-Za-z0-9_.-]{0,31})$/);
            if(m)remember(r.credential_id,m[3],m[1],'device',r.expiry_unix);
        }
    }
    let next=net.lo+1;
    while(next<net.hi && (next==net.ip||reserved[showIP(next)]))next++;
    let ip=next<net.hi?showIP(next):'';
    let profile={group:c.group,secure:c.secure,et:c.et,mtu:c.etmtu,offers,mobile:c.mobile,lan:c.lan};
    if(op=='inventory')return {ok:true,profile,version:sprintf('%J',profile),members,ip,online:length(endpoints)};
    check(type(q)=='object','无效的请求');
    function save(){
        put('issued.next',sprintf('%J',fixed));
        check(cmd('mv /etc/easynet/issued.next /etc/easynet/issued.json && echo saved')=='saved','不能保存地址预留');
    }
    if(op=='retire'){
        let item;
        for(let member in members)if(member.id===q.id)item=member;
        check(item,'设备记录已变化，请刷新');
        if(item.mode=='shared'){
            check(q.release===true,'共享密钥设备只能释放地址');
            for(let e in endpoints)check(e.ip!=item.ip,'设备仍在线，请先断开连接');
            delete fixed[item.id];save();
        } else {
            check(credentials('revoke '+item.id).success,'撤销失败，请重新核对');
        }
        return {ok:true};
    }
    check(q.profile===sprintf('%J',profile),'总部参数已变化，请重新打开接入窗口');
    check(length(members)<128,'请先释放不再使用的设备地址');
    check(type(q.name)=='string' && match(q.name,/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,31}$/),'设备名限 1 至 32 位英文、数字、点、短横线和下划线');
    check(!devices[lc(q.name)] && lc(q.name)!='easynet-hq','设备名已使用，请换一个名称');
    check(type(q.ip)=='string' && length(q.ip)<=15,'请检查终端地址');
    let addr=parse(q.ip+'/'+prefix,'iface');
    check(addr.cidr==net.cidr && addr.ip!=net.ip && !reserved[q.ip],'地址不在终端网段内，或已被占用');
    check(index(['shared','device'],q.mode)>=0,'请选择接入方式');
    let id='en_'+q.ip+'_'+trim(readfile('/proc/sys/kernel/random/uuid'))+'_'+q.name;
    check(match(id,/^en_[0-9.]+_[a-f0-9-]{36}_[a-zA-Z0-9_.-]+$/),'无法生成设备编号');
    let result={ok:true,ip:q.ip+'/'+prefix,name:q.name,id,mode:q.mode};
    if(q.mode=='device'){
        check(c.secure=='1','请先启用安全握手');
        check(type(q.days)=='string' && index(['1','7','30','90','365'],q.days)>=0,'有效期不正确');
        let ttl=int(q.days,10)*86400;
        let res=credentials('generate --ttl '+ttl+' --reusable false --credential-id '+id);
        check(res.credential_id==id && match(res.credential_secret||'',/^[A-Za-z0-9+\/]{43}=$/),'签发失败，请刷新凭证列表');
        let good=false;
        try{
            let file=read('access-'+cmd('{ uci -q get easynet.main.group; cat /etc/easynet/network.secret; } | sha256sum | cut -c1-24')+'.json');
            let record=json(file)[id];
            good=record && record.secret==res.credential_secret && record.reusable===false;
            if(good)result.until=record.expiry_unix;
        }catch(e){}
        if(!good){credentials('revoke '+id);die('凭证没有持久保存，已取消签发，请重启 EasyTier');}
        result.token=res.credential_secret;
    } else {
        check(op=='sharedprofile' && q.confirm==='include-network-secret','标准配置含完整网络密钥，请先确认授权范围');
        let k=read('network.secret');
        check(match(k,/^[a-f0-9]{64}$/),'总部密钥格式不正确');
        if(c.secure=='1'){
            let keys=cmd('umask 077; k=$(wg genkey) && echo "$k" && echo "$k" | wg pubkey');
            let parts=split(keys,'\n');
            check(length(parts)==2 && length(parts[0])==44 && length(parts[1])==44,'设备密钥生成失败');
            result.localKey=parts[0];result.localPub=parts[1];
        }
        fixed[id]={name:q.name,ip:q.ip};save();
        result.token=k;
    }
    return result;
}

function siteFlows(c,clients,local){
    let prefixes={}, exact={}, pairs={}, n=0, cnt=0, sampled=0;
    // Short-lived connection IDs for deltas, salted at boot. This is a
    // counter index, never an identity or a permission check.
    function fold(h,txt){
        for(let i=0;i<length(txt);i++)h=((h^ord(txt,i))*16777619)&0xffffffff;
        return h;
    }
    let seed=fold(2166136261,readfile('/proc/sys/kernel/random/boot_id')||'');
    function register(s,id){
        let a=parse(s,'net'), size=a.hi-a.lo+1, k=''+size;
        if(!prefixes[k]) prefixes[k]={};
        prefixes[k][''+a.lo]=id;
    }
    if(c.lan)register(c.lan,'lan');
    for(let b in c.branches)for(let net in b.nets)register(net,'w'+b.ip);
    let sizes=keys(prefixes);
    for(let p in clients)exact[p.ip]='e'+p.ip;
    function owner(s){
        if(s==local || s=='127.0.0.1')return null;
        if(exact[s])return exact[s];
        let x=0;
        for(let b in split(s,'.'))x=x*256+int(b,10);
        for(let sz in sizes){
            let id=prefixes[sz][''+(x-x%int(sz))];
            if(id)return id;
        }
        return null;
    }
    if(trim(readfile('/proc/sys/net/netfilter/nf_conntrack_acct')||'')!='1')return null;
    let file=open('/proc/net/nf_conntrack','r');
    if(!file)return null;
    let line;
    while((line=file.read('line'))!=null){
        if(++n>4096 || cnt>=256)break;
        if(substr(line,0,4)!='ipv4' || index(line,'[UNREPLIED]')>=0)continue;
        let m=match(line,/src=([0-9.]+) dst=([0-9.]+) [^\n]*bytes=([0-9]+) src=[0-9.]+ dst=[0-9.]+ [^\n]*bytes=([0-9]+)/);
        if(!m)continue;
        let a=owner(m[1]);
        if(!a)continue;
        let b=owner(m[2]);
        if(!b || a==b)continue;
        let key=a+'>'+b;
        if(!pairs[key]){pairs[key]={from:a,to:b,forward:0,reply:0,sessions:0,entries:{}};cnt++;}
        let p=pairs[key];
        let fw=int(m[3]),rv=int(m[4]);
        p.forward+=fw;p.reply+=rv;p.sessions++;
        // Keep the response bounded on routers with many concurrent sessions.
        // Beyond this budget we use the pair totals and mark them approximate.
        if(++sampled<=384){
            let offset=index(line,'src='),end=index(line,' packets=');
            let id=''+fold(seed,substr(line,offset,end-offset));
            if(end<=offset || !p.entries || p.entries[id])p.entries=null;
            else p.entries[id]=[fw,rv];
        }else p.entries=null;
    }
    file.close();
    return {pairs,limited:n>4096||cnt>=256||sampled>384};
}
function status(){
    let wg={},now=time();
    for(let v in rows(cmd('wg show ezwg latest-handshakes'))){
        let a=split(v,'\t');
        wg[a[0]]={last:+a[1],age:+a[1]?now-int(a[1]):-1};
    }
    for(let v in rows(cmd('wg show ezwg transfer'))){
        let a=split(v,'\t');
        if (wg[a[0]]){wg[a[0]].rx=+a[1]; wg[a[0]].tx=+a[2];}
    }
    for(let v in rows(cmd('wg show ezwg endpoints'))){
        let a=split(v,'\t');
        if(wg[a[0]] && a[1] && a[1]!='(none)')wg[a[0]].transport=substr(a[1],0,1)=='['?'IPv6':'IPv4';
    }
    let et=access('/sys/class/net/ezet');
    let clients=[], summary=[], flow=null, lan=null, et_error=false;
    if(et){
        try{clients=etPeers();}catch(e){et_error=true;}
    }
    for(let p in clients)push(summary,sprintf('%s  %s  %s  %s ms  RX %s  TX %s',p.ip,p.name,p.via||'relay',''+p.ms,''+(p.rx??'-'),''+(p.tx??'-')));
    let local=uplink();
    if(local.dev && match(local.dev,/^[a-zA-Z0-9_.-]+$/)){
        let path='/sys/class/net/'+local.dev+'/statistics/';
        if(access(path+'rx_bytes'))lan={rx:int(readfile(path+'rx_bytes')),tx:int(readfile(path+'tx_bytes'))};
    }
    try{let cfg=current();if(cfg.enabled=='1')flow=siteFlows(cfg,clients,local.addr);}catch(e){}
    return {ok:true,et:!!et,wg:!!access('/sys/class/net/ezwg'),peers:wg,et_info:join('\n',summary),now:now,
        clients,flow,lan,et_error,tick:+split(readfile('/proc/uptime'),' ')[0],
        routes:cmd('ip -4 route show | grep -E "dev (ezwg|ezet)( |$)| via |^blackhole "'),
        previous:!!access(dir+'previous.json')};
}
function sidecheck(c){
    let wan=uplink();
    if(c.port=='lan'){
        check(!u.get('network','wan')&&!u.get('network','wan6'),'单口版仅适用于无独立 WAN 的旁挂网关，请检查接口');
        check(u.get('dhcp','lan','ignore')=='1','请先停用本机 LAN 的 DHCP 服务');
    }
    check(c.lan && c.gateway && wan.addr && wan.dev,'旁挂需要总部业务网、前置网关及已连接的LAN');
    check(u.get('network',c.port,'proto')=='static','请将LAN设置为独立的静态LAN 接口');
    let w=parse(wan.addr+'/'+wan.mask,'iface'),g=parse(c.gateway+'/32','route');
    check(g.ip>w.lo && g.ip<w.hi && g.ip!=w.ip,'飞塔网关必须是LAN 内另一个有效地址');
    check(wan.gw==c.gateway && index(cmd('ip -4 route show default')+' ','via '+c.gateway+' dev '+wan.dev+' ')>=0,'前置网关地址必须与当前 LAN 默认网关一致');
    let h=parse(c.lan,'net');
    check(h.cidr==w.cidr,'发布的总部网段必须等于本机 LAN：'+w.cidr);
    let yes=['1','on','yes','true'],ok=false;
    u.foreach('firewall','zone',function(z){
        if(z.name!=c.port) return;
        let networks=type(z.network)=='array'?z.network:split(z.network||'',' ');
        check(index(networks,c.port)>=0,'LAN 接口未加入对应防火墙区');
        for(let k in networks)check(k==c.port||k==c.port+'6','旁挂需要独立LAN 区域，请移出其他公网或非可信接口');
        check(!z.device && !z.subnet,'请使用仅按网络绑定的独立LAN 区域');
        check(index(yes,z.masq)<0 && index(yes,z.fullcone)<0,'旁挂要求关闭 LAN IPv4 地址伪装和全锥形 NAT');
        check((z.input=='REJECT'||z.input=='DROP') && (z.forward=='REJECT'||z.forward=='DROP'),'请将 LAN 区域输入和转发策略设为拒绝或丢弃');
        ok=true;
    });
    check(ok,'找不到独立的LAN 防火墙区域');
    u.foreach('firewall','defaults',function(z){check(index(yes,z.fullcone)<0,'请先关闭防火墙的全锥形 NAT');});
    return wan;
}
function valid(c){
    check(type(c)=='object' && type(c.branches)=='array' && length(c.branches)<=64,'最多 64 家分公司');
    let conf={branches:[]};
    for(let k in ['endpoint','lan','group','wg','et','tcp','udp','mtu','etmtu','enabled','share','mobile']){
        check(type(c[k])=='string' && length(c[k])<=253,'检查字段 '+k);
        conf[k]=trim(c[k]);
    }
    check(c.pool==null || (type(c.pool)=='string' && length(c.pool)<=253),'地址池格式错误');
    check(c.endpoint6==null || (type(c.endpoint6)=='string' && length(c.endpoint6)<=253),'IPv6 入口太长');
    conf.secure=c.secure==null?'0':c.secure;
    check(conf.secure==='1'||conf.secure==='0','安全模式无效');
    let bound={tcp:[conf.tcp,'15889'],udp:[conf.udp]};
    for(let k,proto in transports){
        let v=c[k]==null?'':c[k];
        check(type(v)=='string','端口类型错误');
        conf[k]=v;
        if(!v)continue;
        check(match(v,/^[1-9][0-9]{3,4}$/) && +v>=1024 && +v<=65535 && index(bound[proto],v)<0,'请检查附加入口端口或重复监听 '+k);
        push(bound[proto],v);
    }
    conf.endpoint6=trim(c.endpoint6||'');
    if(conf.endpoint6){
        let h=conf.endpoint6;
        if(index(h,':')>=0){
            let a=iptoarr(h);
            check(a && length(a)==16 && (a[0]&224)==32,'请输入全球单播 IPv6 地址，不带端口、方括号或前缀长度');
        }else{
            check(index(h,'.')>0 && !match(h,/^[0-9.]+$/),'请输入 IPv6 或仅解析 AAAA 的域名');
            for(let part in split(h,'.'))check(match(part,/^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/),'请检查 IPv6 域名');
        }
    }
    conf.pool=trim(c.pool||'');
    conf.compact=c.compact==null?'0':c.compact;
    check(type(conf.compact)=='string' && (conf.compact=='0'||conf.compact=='1'),'请选择有效的汇总模式');
    check(!c.mode||c.mode=='side','仅支持同网段单口旁挂');
    check(!c.port||c.port=='lan','仅支持 LAN 接口');
    conf.port='lan';conf.mode='side';
    check(c.gateway==null||type(c.gateway)=='string','请检查中转网关');
    conf.gateway=trim(c.gateway||'');
    if(conf.gateway)parse(conf.gateway+'/32','route');
    c=conf;
    return c;
}
function validate(input){
    let c=valid(input),used=[],routes=[],pub=[read('wg.pub')],names=[],ips=[],allnets=[];
    for(let k in ['enabled','share','mobile']) check(c[k]=='0'||c[k]=='1','开关值无效');
    check(match(c.group,/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,47}$/),'网络名限英文、数字、点、下划线或短横线');
    check(!c.endpoint || match(c.endpoint,/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/),'公网入口填 IPv4 或域名，不要加协议与端口');
    for(let k in ['tcp','udp','mtu','etmtu']){
        let port=k=='tcp'||k=='udp';
        check(match(c[k],/^[1-9][0-9]{2,4}$/) && +c[k]>=(port?1024:1280) && +c[k]<=(port?65535:1500),'端口 1024–65535，MTU 1280–1500');
    }
    check(+c.tcp!=15889,'15889 保留给本机 RPC');
    if(c.endpoint){
        if(match(c.endpoint,/^[0-9.]+$/))parse(c.endpoint+'/32','route');
        else for(let piece in split(c.endpoint,'.')) check(match(piece,/^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/),'请检查域名格式');
    }
    let live=lanInfo(),wan=null;
    if(c.enabled=='1'){
        check(index(cmd('ubus call network get_proto_handlers'),'"wireguard"')>=0,'netifd 尚未载入 WireGuard。请在维护窗口重启路由器后再启用。');
        let old=current(),ports=rows(cmd('netstat -lntu'));
        for(let l in ports) {
            let v=split(trim(l),/[[:space:]]+/),k=v[0];
            if(k!='udp' && k!='tcp')continue;
            let seg=split(v[3],':'),port=seg[length(seg)-1];
            let mine=old.enabled=='1' && old[k]==port && access('/sys/class/net/'+(k=='udp'?'ezwg':'ezet'));
            for(let t,proto in transports)if(proto==k){
                if(old.enabled=='1' && old[t]==port && access('/sys/class/net/ezet'))mine=true;
            }
            if(!mine)for(let t,proto in transports)if(proto==k)check(port!=c[t],'额外端口已占用 '+k+' '+port);
            if(!mine)check(port!=c[k],'端口已占用：'+k+' '+port);
            if(k=='tcp' && port=='15889')check(old.enabled=='1' && access('/sys/class/net/ezet'),'管理端口 15889 已占用');
        }
        wan=sidecheck(c);
        check(cmd('cat /proc/sys/net/ipv4/ip_forward')=='1','请先启用 IPv4 转发');
        let zones=[];
        let active=read('owned.json')||'[]';
        u.foreach('network','wireguard_ezwg',function(p){check(index(active,'"'+p['.name']+'"')>=0,'ezwg 已有手动添加的 Peer，停止接管');});
        if(old.enabled=='1')check(index(active,'"ezwg"')>=0 && index(active,'"ezet"')>=0,'缺少插件的托管记录，请从备份恢复');
        if(old.enabled!='1'){
            check(!u.get('network','ezet') && !u.get('network','ezwg') && !access('/sys/class/net/ezwg') && !access('/sys/class/net/ezet'),'ezwg 或 ezet 已被其他配置占用');
        }
        u.foreach('firewall','zone',function(z){if(z.name=='ezwg'||z.name=='ezet') check(z['.name']==z.name && old.enabled=='1','VPN 防火墙区域名已占用'); push(zones,z.name);});
        check(index(zones,'lan')>=0,'缺少 LAN 防火墙区域');
        for(let line in rows(cmd('ip -4 route show'))){
            if(match(line,/ dev (ezwg|ezet)( |$)/)) continue;
            let x=match(line,/^([0-9.]+(\/[0-9]+)?) /);
            if(x && x[1]!='0.0.0.0/0') push(routes,parse(x[1]+(index(x[1],'/')<0?'/32':''),'route'));
        }
    }
    function add(s,role,hq){
        let n=parse(s,role);
        for(let old in used) check(n.lo>old.hi || n.hi<old.lo,'网段冲突：'+s+' 与 '+old.cidr);
        if(!hq) for(let old in routes) check(n.lo>old.hi||n.hi<old.lo,'与本机路由冲突：'+old.cidr);
        push(used,n); return n;
    }
    if(c.lan) add(c.lan,'net',true);
    let w=add(c.wg,'iface',false), et=add(c.et,'iface',false);
    let outside=[],pools=[],prefixes=[];
    if(c.pool){
        for(let s in split(c.pool,/[[:space:],]+/)){
            let pool=parse(s,'net');
            for(let n in used)check(pool.lo>n.hi || pool.hi<n.lo,'地址池与总部或隧道冲突：'+n.cidr);
            for(let n in routes)check(pool.lo>n.hi || pool.hi<n.lo,'地址池与已有路由冲突：'+n.cidr);
            for(let n in pools)check(pool.lo>n.hi || pool.hi<n.lo,'地址池重叠：'+n.cidr);
            push(pools,pool); push(prefixes,pool.cidr);
        }
        check(length(pools)<=8,'最多可设 8 个分公司地址池');
        c.pool=join(',',prefixes);
    }
    for(let b in input.branches){
        check(type(b)=='object' && type(b.name)=='string' && length(trim(b.name)) && length(b.name)<=72 && !match(b.name,/[[:cntrl:]]/),'分公司名称无效');
        let title=trim(b.name);
        check(index(names,title)<0,'分公司名称重复'); push(names,title);
        check(type(b.key)=='string' && match(b.key,/^[A-Za-z0-9+\/]{43}=$/) && b64enc(b64dec(b.key))==b.key && !match(b.key,/^A{43}=$/) && index(pub,b.key)<0,'公钥无效或重复：'+title);
        push(pub,b.key);
        let a=parse(b.ip+'/32','route');
        check(a.ip>w.lo && a.ip<w.hi && a.ip!=w.ip && index(ips,b.ip)<0,'隧道地址超出范围或重复：'+title);
        push(ips,b.ip);
        check(type(b.nets)=='array' && length(b.nets)>0 && length(b.nets)<=16,'每站应有 1–16 个 LAN');
        for(let s in b.nets){
            let n=add(s,'net',false);
            let covered=false;
            for(let pool in pools){
                if(pool.lo>n.hi || pool.hi<n.lo) continue;
                check(n.lo>=pool.lo && n.hi<=pool.hi,'站点网段必须完全位于池内或池外：'+s);
                covered=true;
            }
            if(!covered)push(outside,s);
            push(allnets,s);
        }
        let via6=b.via6==null?'0':b.via6;
        check(type(via6)=='string' && (via6=='0'||via6=='1'),'无效的站点接入类型');
        check(via6!='1'||length(c.endpoint6)>0,'请先设置总部 WireGuard IPv6 入口：'+title);
        push(c.branches,{name:title,ip:b.ip,key:b.key,nets:b.nets,via6:via6});
    }
    check(length(allnets)<=128,'总计最多 128 个 LAN');
    return {config:c,et:et.cidr,wg:w.cidr,nets:allnets,outside:outside,pools:pools,wan:wan};
}
// Only the branch's peer for HQ may use the reserved range. The server
// always binds each branch to its own /32 and its exact registered LANs.
function poolSlices(lo,bits,local,dst){
    let span=1<<(32-bits), hi=lo+span-1;
    for(let net in local){
        if(net.lo>hi||net.hi<lo) continue;
        if(net.lo<=lo && net.hi>=hi) return;
        poolSlices(lo,bits+1,local,dst);
        poolSlices(lo+(span>>1),bits+1,local,dst);
        return;
    }
    push(dst,sprintf('%d.%d.%d.%d/%d',(lo>>24)&255,(lo>>16)&255,(lo>>8)&255,lo&255,bits));
}
function branchPlans(v){
    let c=v.config, plans=[];
    for (let b in c.branches){
        let dst=[split(c.wg,'/')[0]+'/32'];
        if(c.lan)push(dst,c.lan);
        if(c.mobile=='1')push(dst,v.et);
        if(c.share=='1'){
            for(let s in v.outside)if(index(b.nets,s)<0)push(dst,s);
            for(let pool in v.pools){
                if(c.compact=='1'){push(dst,pool.cidr);continue;}
                let local=[];
                for(let s in b.nets)push(local,parse(s,'net'));
                poolSlices(pool.lo,int(split(pool.cidr,'/')[1]),local,dst);
            }
        }
        push(plans,dst);
    }
    return plans;
}
function wgReady(){
    let c=current(), actual={}, routes=[];
    if(c.mode=='side'){
        check(lanInfo()==c.lan,'直连总部网段未就绪');
        for(let p in split(c.pool||'',','))if(p)check(index(cmd('ip -4 route show type blackhole'),'blackhole '+p+' ')>=0,'地址池丢弃路由未就绪');
    }
    check(cmd('wg show ezwg public-key')==read('wg.pub') && cmd('wg show ezwg listen-port')==c.udp,'WG 端口或公钥未就绪');
    check(index(cmd('ip -4 addr show dev ezwg'),'inet '+c.wg+' ')>=0 && trim(readfile('/sys/class/net/ezwg/mtu')||'')==c.mtu,'WG 地址或 MTU 未就绪');
    for(let line in rows(cmd('wg show ezwg allowed-ips'))){
        let fields=split(line,/[[:space:],]+/);
        let key=shift(fields); actual[key]=fields;
    }
    check(length(keys(actual))==length(c.branches),'WG 对端数量未同步');
    for(let line in rows(cmd('ip -4 route show dev ezwg'))) push(routes,split(line,' ')[0]);
    for(let b in c.branches){
        let nets=actual[b.key];
        check(nets && length(nets)==length(b.nets)+1 && index(nets,b.ip+'/32')>=0,'WG 对端未同步');
        for(let net in b.nets)check(index(nets,net)>=0 && index(routes,net)>=0,'分公司路由未同步');
    }
}
function render(v){
    let c=v.config,owned=[],before=read('owned.json');
    let touched={easynet:true};
    function set(pkg,id,t,opts) {
        touched[pkg]=true;
        check(!u.get(pkg,id),'保留配置冲突：'+pkg+'.'+id);
        check(u.set(pkg,id,t),'无法创建 '+id);
        for(let k,val in opts){
            if(val==null || val==='' || (type(val)=='array' && !length(val))) continue;
            check(u.set(pkg,id,k,val),'写入失败 '+id+'.'+k);
        }
        if(pkg!='easynet') push(owned,[pkg,id,t]);
    }
    if(before) for(let item in json(before)){
        let pkg=item[0],id=item[1];
        check((pkg=='network'||pkg=='firewall') && match(id,/^ez[a-z_0-9]+$/),'异常的托管记录');
        if(u.get(pkg,id)){
            check(u.get(pkg,id)==item[2],'托管配置被外部修改：'+id);
            check(u.delete(pkg,id),'清理失败 '+id);
            touched[pkg]=true;
        }
    }
    let ids=[];
    u.foreach('easynet',null,function(b){push(ids,b['.name']);});
    for(let id in ids) u.delete('easynet',id);
    let main={};
    for(let k,x in c) if(k!='branches') main[k]=x;
    set('easynet','main','main',main);
    let idx=0;
    for(let b in c.branches) set('easynet','site'+(idx++),'branch',b);
    let args=[];
    if(c.enabled=='1'){
        check(length(read('wg.key'))==44 && length(read('network.secret'))==64,'缺少本机密钥');
        set('network','ezwg','interface',{proto:'wireguard',addresses:[c.wg],mtu:c.mtu,listen_port:c.udp,private_key:read('wg.key')});
        idx=0;
        for(let b in c.branches){
            let allowed=[b.ip+'/32'];
            for(let n in b.nets) push(allowed,n);
            set('network','ezpeer_'+(idx++),'wireguard_ezwg',{public_key:b.key,allowed_ips:allowed,route_allowed_ips:'1'});
        }
        for(let dev in ['ezwg','ezet']){
            let z={name:dev,input:'REJECT',output:'ACCEPT',forward:'REJECT',mtu_fix:'1',masq:'0'};
            if(dev=='ezwg') z.network=[dev]; else z.device=[dev];
            set('firewall',dev,'zone',z);
        }
        function rule(id,opts){
            opts.name='EasyNet-'+id;opts.family=opts.family||'ipv4';
            if(!opts.target) opts.target='ACCEPT';
            set('firewall','ez_'+id,'rule',opts);
        }
        let ingress='lan';
        rule('wg_in',{src:ingress,proto:'udp',dest_port:c.udp});
        if(c.endpoint6)rule('wg6_in',{src:ingress,family:'ipv6',proto:'udp',dest_port:c.udp});
        rule('et_in',{src:ingress,proto:'tcp',dest_port:c.tcp});
        for(let t,proto in transports)if(c[t])rule(t+'_in',{src:ingress,proto:proto,dest_port:c[t]});
        rule('wg_ping',{src:'ezwg',proto:'icmp',icmp_type:['echo-request']});
        rule('et_ping',{src:'ezet',proto:'icmp',icmp_type:['echo-request']});
        function pair(id,src,dst,from,to){
            if(!length(from)||!length(to))return;
            rule(id,{src:src,dest:dst,src_ip:from,dest_ip:to,proto:'all'});
            if(src!=dst) rule(id+'_rev',{src:dst,dest:src,src_ip:to,dest_ip:from,proto:'all'});
        }
        let hq='lan';
        if(c.mode=='side'){
            hq=c.port;
            let ri=0;
            for(let n in v.pools)
                set('network','ez_guard_'+(ri++),'route',{interface:'loopback',type:'blackhole',target:n.cidr,metric:'32000'});
            // Do not send unmatched corporate traffic back up the default route.
            let blocked=[v.et,v.wg];
            for(let p in v.pools)push(blocked,p.cidr);
            for(let n in v.outside)push(blocked,n);
            rule('loop_guard',{src:hq,dest:hq,dest_ip:blocked,proto:'all',target:'REJECT'});
        }
        pair('hqwg',hq,'ezwg',[c.lan],v.nets);
        pair('hqet',hq,'ezet',[c.lan],[v.et]);
        if(c.share=='1')pair('sites','ezwg','ezwg',v.nets,v.nets);
        if(c.mobile=='1')pair('mobile','ezet','ezwg',[v.et],v.nets);
        args=['--hostname','EasyNet-HQ','--ipv4',c.et,'--dev-name','ezet','--listeners','tcp://0.0.0.0:'+c.tcp,
          '--network-name',c.group,'--mtu',c.etmtu,'--proxy-networks',c.lan];
        for(let t in keys(transports))if(c[t]) push(args,'--listeners',substr(t,2)+'://0.0.0.0:'+c[t]);
        if(c.mobile=='1')for(let net in v.nets)push(args,'--proxy-networks',net);
        push(args,'--proxy-forward-by-system','--private-mode','true','--relay-network-whitelist',c.group,
          '--disable-upnp','--disable-ipv6','--disable-udp-hole-punching','--disable-tcp-hole-punching',
          '--stun-servers','--stun-servers-v6','--rpc-portal','127.0.0.1:15889','--console-log-level','error');
    }
    put('et.args',length(args)?join('\n',args)+'\n':'');
    put('owned.json',sprintf('%J',owned));
    for(let p in ['easynet','network','firewall']) if(touched[p]) check(u.commit(p),'提交失败 '+p);
}
try {
    if(index(['inventory','issue','sharedprofile','retire'],op)>=0){
        try{out(enrollment(op,op=='inventory'?{}:json(b64dec(ARGV[1]))));}
        catch(e){out({ok:false,error:substr(e.message||'终端服务暂不可用',0,118)});}
    }
    else if(op=='wg-ready') wgReady();
    else if(op=='get') out({ok:true,config:current(),pub:read('wg.pub'),lan:lanInfo(),local:uplink(),previous:!!access(dir+'previous.json')});
    else if(op=='status') out(status());
    else if(op=='export') out(current());
    else {
        let c=op=='rollback'?json(read('previous.json')):json(b64dec(ARGV[1]));
        let v=validate(c);
        if(op=='apply'||op=='rollback')render(v);
        let result={ok:true,networks:v.nets,et:v.et,wg:v.wg};
        if(op=='validate'){
            result.targets=branchPlans(v);
            if(v.config.mode=='side'){
                result.next_hop=uplink().addr;
                result.routes=[v.et];
                for(let p in v.pools)push(result.routes,p.cidr);
                for(let p in v.outside)push(result.routes,p);
            }
            result.outside=v.outside;
            result.pool=v.config.pool;
        }
        out(result);
    }
} catch(e) {
    out({ok:false,error:e.message||'请求格式有误'});
    exit(1);
}
