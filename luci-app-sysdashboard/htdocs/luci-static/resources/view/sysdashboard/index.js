
'use strict';
'require view';
'require rpc';
'require poll';
'require fs';
'require ui';
'require firewall';
'require sysdashboard.storage as storage';
'require sysdashboard.theme as theme';

var devicesRPC = rpc.declare({object:'luci-rpc',method:'getNetworkDevices',expect:{'':{}}});
var interfacesRPC = rpc.declare({object:'network.interface',method:'dump',expect:{interface:[]}});
var infoRPC = rpc.declare({object:'system',method:'info',expect:{'':{}}});
var boardRPC = rpc.declare({object:'system',method:'board',expect:{'':{}}});
var rebootRPC = rpc.declare({object:'system',method:'reboot',expect:{result:0}});
var mountsRPC = rpc.declare({object:'luci',method:'getMountPoints',expect:{result:[]}});
function loadStorage(){return Promise.all([fs.exec('/bin/cat',['/proc/self/mountinfo']).then(function(r){if(r.code!==0)throw new Error('Cannot read mount table');return r.stdout;}),mountsRPC()]).then(function(d){return storage.discover(d[0],d[1]);});}
var builtinPortsRPC=rpc.declare({object:'luci',method:'getBuiltinEthernetPorts',expect:{result:[]},reject:true});
function portNames(ports,board){
 var names=(ports||[]).map(function(p){return p.device;}).filter(function(n){return typeof n==='string'&&n;});
 if(!names.length)['lan','wan'].forEach(function(role){
  var entry=board&&board.network&&board.network[role];if(!entry)return;
  names=names.concat(Array.isArray(entry.ports)?entry.ports:typeof entry.device==='string'?[entry.device]:[]);
 });
 return Array.from(new Set(names.filter(function(n){return typeof n==='string'&&n;}))).sort(function(a,b){return a.localeCompare(b,'en',{numeric:true});});
}
function loadPorts(){
 return L.resolveDefault(builtinPortsRPC(),[]).then(function(ports){
  if(ports.length)return portNames(ports,null);
  return L.resolveDefault(fs.read('/etc/board.json'),'{}').then(function(raw){
   var board;try{board=JSON.parse(raw);}catch(e){board={};}return portNames([],board);
  });
 });
}
var dockerWebPorts=[80,443,8080,8081,8000,3000,5000,9000,9080,8090,8888,8443,8181,10000,8123,32400];
function dockerPortNumber(key){
 var match=/^([0-9]+)\/(tcp|udp)$/.exec(key||'');
 return match&&match[2]==='tcp'?parseInt(match[1],10):0;
}
function dockerPortRank(port){
 var index=dockerWebPorts.indexOf(port);
 return index<0?dockerWebPorts.length:index;
}
function dockerPublished(item){
 var best=null;
 [item.ports,item.bindings].forEach(function(map){
  if(!map||typeof map!=='object')return;
  Object.keys(map).forEach(function(key){
   var port=dockerPortNumber(key);
   if(!port||!Array.isArray(map[key]))return;
   map[key].forEach(function(binding){
    var host=binding&&parseInt(binding.HostPort,10);
    if(!host)return;
    var rank=dockerPortRank(port),loopback=binding.HostIp==='127.0.0.1'||binding.HostIp==='::1';
    if(!best||(best.loopback&&!loopback)||(best.loopback===loopback&&(rank<best.rank||(rank===best.rank&&host<best.host))))best={port:port,host:host,rank:rank,loopback:loopback};
   });
  });
 });
 return best;
}
function dockerExposedPort(item){
 var exposed=item.exposedPorts;
 if(!exposed||typeof exposed!=='object')return 0;
 var ports=[];
 Object.keys(exposed).forEach(function(key){
  var port=dockerPortNumber(key);
  if(port)ports.push(port);
 });
 ports.sort(function(a,b){return dockerPortRank(a)-dockerPortRank(b)||a-b;});
 return ports[0]||0;
}
function dockerContainerAddress(item){
 var networks=item.networks,address='',ipv6='';
 if(!networks||typeof networks!=='object')return '';
 Object.keys(networks).forEach(function(name){
  var entry=networks[name]||{};
  if(!address&&typeof entry.IPAddress==='string'&&entry.IPAddress)address=entry.IPAddress;
  else if(!ipv6&&typeof entry.GlobalIPv6Address==='string'&&entry.GlobalIPv6Address)ipv6=entry.GlobalIPv6Address;
 });
 return address||ipv6;
}
function dockerUrlHost(host){
 return host.indexOf(':')>=0&&host.charAt(0)!=='['?'['+host+']':host;
}
function dockerWebUrl(item){
 if(item.kind!=='running'||!location.hostname)return '';
 var published=dockerPublished(item),port=0,secure=false,host=dockerUrlHost(location.hostname);
 if(published){
  port=published.host;
  secure=published.port===443||published.port===8443;
 }else{
  port=dockerExposedPort(item);
  if(!port)return '';
  if(item.networkMode!=='host'){
   var address=dockerContainerAddress(item);
   if(!address)return '';
   host=dockerUrlHost(address);
  }
  secure=port===443||port===8443;
 }
 if(!port)return '';
 return (secure?'https://':'http://')+host+':'+port+'/';
}
function parseDocker(output){
 var lines=output.trim().split('\n'),state=lines.shift();
 if(state==='absent'||state==='unavailable')return {state:state,containers:[]};
 if(state!=='ok')throw new Error('Invalid Docker response');
 var containers=lines.filter(Boolean).map(function(line){
  var item=JSON.parse(line);
  if(typeof item.name!=='string'||typeof item.state!=='string'||typeof item.status!=='string')throw new Error('Invalid container');
  var name=item.name.charAt(0)==='/'?item.name.slice(1):item.name;
  var health=typeof item.health==='string'?item.health:'';
  var stopped=['created','exited','paused','removing'].includes(item.state);
  var kind=stopped?'stopped':item.state==='running'&&health!=='unhealthy'&&health!=='starting'?'running':'error';
  var label={created:_('Created','sysdashboard'),exited:_('Stopped','sysdashboard'),paused:_('Paused','sysdashboard'),removing:_('Removing','sysdashboard'),restarting:_('Restarting','sysdashboard'),dead:_('Error','sysdashboard')}[item.state];
  if(item.state==='running')label=health==='unhealthy'?_('Unhealthy','sysdashboard'):health==='starting'?_('Starting','sysdashboard'):_('Running','sysdashboard');
  var container={name:name,kind:kind,label:label||_('Unknown state','sysdashboard'),status:item.status};
  container.url=dockerWebUrl({kind:kind,networkMode:item.networkMode,networks:item.networks,exposedPorts:item.exposedPorts,ports:item.ports,bindings:item.bindings});
  return container;
 }).sort(function(a,b){return a.name.localeCompare(b.name,'en',{numeric:true});});
 return {state:'ok',containers:containers};
}
var dockerCache=null,dockerFetched=0,dockerPending=null;
function loadDocker(){
 if(dockerPending)return dockerPending;
 if(dockerCache&&Date.now()-dockerFetched<10000)return Promise.resolve(dockerCache);
 dockerPending=fs.exec('/usr/libexec/sysdashboard-docker',[]).then(function(result){
  if(result.code!==0)throw new Error('Docker query failed');
  return parseDocker(result.stdout||'');
 }).catch(function(){return {state:'unavailable',containers:[]};}).then(function(result){
  dockerCache=result;dockerFetched=Date.now();dockerPending=null;return result;
 });
 return dockerPending;
}
// rpcd-mod-luci wraps network.wireless status and attaches iwinfo to each
// interface. Calling network.wireless directly fails because rpcd injects the
// session argument, which that ubus object rejects.
var wirelessRPC=rpc.declare({object:'luci-rpc',method:'getWirelessDevices',expect:{'':{}}});
// The stations array returned by luci-rpc is empty on some mac80211 drivers
// (including MT7996), so ask iwinfo directly for each AP's associated clients.
var assoclistRPC=rpc.declare({object:'iwinfo',method:'assoclist',params:['device','mac'],expect:{results:[]}});
var hintsRPC=rpc.declare({object:'luci-rpc',method:'getHostHints',expect:{'':{}}});
var leasesRPC=rpc.declare({object:'luci-rpc',method:'getDHCPLeases',params:['family'],expect:{'':{}}});
var clientsRPC=rpc.declare({object:'sysdashboard',method:'clients',expect:{'':{}},reject:true});
var wirelessCache=null,wirelessFetched=0,wirelessPending=null;
function loadWireless(){
 if(wirelessPending)return wirelessPending;
 if(wirelessCache&&Date.now()-wirelessFetched<5000)return Promise.resolve(wirelessCache);
 wirelessPending=wirelessRPC().then(function(status){
  var interfaces=[];
  Object.keys(status||{}).forEach(function(name){
   var radio=status[name]||{},radioCfg=radio.config||{},radioDown=!!(radio.disabled||radioCfg.disabled||radio.up===false);
   (radio.interfaces||[]).forEach(function(iface){
    var cfg=iface.config||{},info=iface.iwinfo||null,stations=Array.isArray(iface.stations)?iface.stations.length:null;
    interfaces.push({radio:name,section:iface.section||'',ifname:iface.ifname||'',ssid:(info&&info.ssid)||cfg.ssid||cfg.mesh_id||'',mode:cfg.mode||'ap',encryption:cfg.encryption||'',network:Array.isArray(cfg.network)?cfg.network:[],band:radioCfg.band||'',channel:(info&&info.channel)||radioCfg.channel||'',htmode:radioCfg.htmode||'',stations:stations,up:!radioDown&&!cfg.disabled,info:info,clients:stations});
   });
  });
  return Promise.all(interfaces.map(function(entry){
   if(!entry.up||entry.mode!=='ap'||!entry.ifname)return Promise.resolve(entry);
   return L.resolveDefault(assoclistRPC(entry.ifname),null).then(function(result){
    if(Array.isArray(result)){entry.stations=result.length;entry.clients=result.length;}
    else entry.clients=null;
    return entry;
   });
  })).then(function(list){return {state:'ok','interfaces':list};});
 }).catch(function(){return {state:'unavailable','interfaces':[]};}).then(function(result){wirelessCache=result;wirelessFetched=Date.now();wirelessPending=null;return result;});
 return wirelessPending;
}
var zoneRequest=null;
function loadZones(){
 if(!zoneRequest)zoneRequest=L.resolveDefault(firewall.getZones().then(function(zones){
  return zones.map(function(zone){return {name:zone.getName(),networks:zone.getNetworks(),style:firewall.getZoneColorStyle(zone)};});
 }),[]);
 return zoneRequest;
}
function networkBadges(names,zones){
 return names.map(function(name){
  var matches=(zones||[]).filter(function(zone){return zone.networks.includes(name);});
  if(!matches.length)return E('span',{class:'hd-network-tag hd-network-unassigned'},name);
  return E('span',{class:'hd-network-tag-group'},matches.map(function(zone){
   return E('span',{class:'hd-network-tag',style:zone.style,'aria-label':_('%s, firewall zone %s','sysdashboard').format(name,zone.name)},name);
  }));
 });
}
var trafficRPC=rpc.declare({object:'sysdashboard',method:'history',params:['device','window'],expect:{'':{}},reject:true});
// Restore preferences once; active tabs keep independent interface selections.
function loadTraffic(data,choice,window){
 var names=visibleDeviceNames(data[0]);
 var device=names.includes(choice)?choice:defaultDevice(names,data[1]);
 return Promise.all([L.resolveDefault(trafficRPC(device,typeof window==='number'?window:TRAFFIC_WINDOW_MS),null),loadDocker(),loadZones(),loadWireless()]).then(function(results){return data.slice(0,10).concat(results);});
}
// Generated from Makefile; generate-version.sh refreshes this on build/deploy.
var VERSION='1.1.2'; // @sysdashboard-version
var NS='http://www.w3.org/2000/svg', WINDOW_MS=5*60*1000, TRAFFIC_WINDOW_MS=1*60*1000;
var TRAFFIC_WINDOWS=[[60000,_('1 min','sysdashboard')],[300000,_('5 min','sysdashboard')],[600000,_('10 min','sysdashboard')],[1800000,_('30 min','sysdashboard')],[3600000,_('1 hour','sysdashboard')]];
function savedWindow(){
 try{
  var v=parseInt(localStorage.getItem('sysdashboard.window'),10);
  if(v===0)v=3600000;
  return TRAFFIC_WINDOWS.some(function(w){return w[0]===v;})?v:TRAFFIC_WINDOW_MS;
 }catch(e){return TRAFFIC_WINDOW_MS;}
}
function svg(tag, attrs) { var n=document.createElementNS(NS,tag); Object.keys(attrs||{}).forEach(function(k){n.setAttribute(k,attrs[k]);}); return n; }
function bytes(v) { if(v==null||!isFinite(v)) return '—'; var u=['B','KB','MB','GB','TB'],i=0; while(v>=1024&&i<4){v/=1024;i++;} return (v<10&&i?v.toFixed(2):v<100&&i?v.toFixed(1):Math.round(v))+' '+u[i]; }
function num(v){return v==null?'—':Number(v).toLocaleString(document.documentElement.lang||undefined);}
function rate(v){return v==null?_('Sampling','sysdashboard'):bytes(v)+'/s';}
function mean(a,key){var b=a.map(function(x){return x[key];}).filter(function(x){return x!=null;});return b.length?b.reduce(function(a,b){return a+b;},0)/b.length:0;}
function max(a,key){return Math.max.apply(null,[0].concat(a.map(function(x){return x[key]||0;})));}
function clock(t){return new Date(t).toLocaleTimeString(document.documentElement.lang||undefined,{hour12:false});}
function text(n,v){n.textContent=v;}
function prefs(){
 try{
  var current=localStorage.getItem('sysdashboard.device');
  return current||'';
 }catch(e){return '';}
}
function visibleDeviceNames(devices) {
 return Object.keys(devices).filter(function(n){return n!=='lo'&&!/^veth/i.test(n);})
  .sort(function(a,b){return a.localeCompare(b,'en',{numeric:true});});
}
function defaultDevice(names, interfaces) {
 var candidates=interfaces.map(function(i){
  var name=(i.interface||'').toLowerCase();
  var device=[i.l3_device,i.device].find(function(n){return names.includes(n);});
  var route=(i.route||[]).some(function(r){return (r.target==='0.0.0.0'||r.target==='::')&&Number(r.mask)===0;});
  return {device:device,rank:name==='wan'?0:name.startsWith('wan')?1:route?2:3};
 }).filter(function(i){return i.device&&i.rank<3;});
 candidates.sort(function(a,b){return a.rank-b.rank;});
 return candidates.length?candidates[0].device:names[0]||'';
}
function deviceNetworks(name, devices, interfaces) {
 function contains(device, seen) {
  if(device===name)return true;
  if(!device||seen.has(device))return false;
  seen.add(device);
  var d=devices[device]||{},children=Array.isArray(d.ports)?d.ports.slice():[];
  // DSA parent is the CPU conduit, not another user-facing port.
  if(d.parent&&d.devtype!=='dsa')children.push(d.parent);
  return children.some(function(child){return contains(child,seen);});
 }
 return Array.from(new Set(interfaces.filter(function(i){
  return contains(i.device,new Set())||contains(i.l3_device,new Set());
 }).map(function(i){return i.interface;}).filter(Boolean)));
}
function deviceAddresses(name, devices, interfaces, version) {
 var entries=[],byAddress=new Map(),field=version===6?'ip6addrs':'ipaddrs';
 function add(address,network) {
  if(!address)return;
  var entry=byAddress.get(address);
  if(!entry){entry={address:address,networks:[]};byAddress.set(address,entry);entries.push(entry);}
  if(network&&!entry.networks.includes(network))entry.networks.push(network);
 }
 ((devices[name]||{})[field]||[]).forEach(function(a){add(a.address);});
 var networks=deviceNetworks(name,devices,interfaces);
 interfaces.filter(function(i){return networks.includes(i.interface);}).forEach(function(i){
  var addresses=i[version===6?'ipv6-address':'ipv4-address']||[];
  // The L3 device owns protocol addresses; the lower device may belong to another WAN.
  if(!addresses.length)addresses=((devices[i.l3_device||i.device]||{})[field]||[]);
  addresses.forEach(function(a){add(a.address,i.interface);});
 });
 if(version===6){
  function rank(a){return /^[23]/i.test(a.address)?0:/^f[cd]/i.test(a.address)?1:/^fe[89ab]/i.test(a.address)?3:2;}
  entries.sort(function(a,b){return rank(a)-rank(b);});
 }
 return entries;
}
function sortPorts(names,devices,interfaces) {
 var ranks={};
 names.forEach(function(name){
  var networks=deviceNetworks(name,devices,interfaces).map(function(n){return n.toLowerCase();});
  ranks[name]=networks.includes('wan')?0:networks.some(function(n){return n.startsWith('wan');})?1:2;
 });
 return names.slice().sort(function(a,b){return ranks[a]-ranks[b]||a.localeCompare(b,'en',{numeric:true});});
}
function trafficScale(peak) {
 var units=['B/s','KB/s','MB/s','GB/s','TB/s'];
 if(!(Number.isFinite(peak)&&peak>0))return {ceiling:1024,step:256,ticks:4,unit:units[0]};
 var basis=peak*1.12,unit=0,divisor=1;
 while(basis/divisor>=1024&&unit<units.length-1){divisor*=1024;unit++;}
 var value=basis/divisor,raw=value/5,power=Math.pow(10,Math.floor(Math.log10(raw)));
 var step=( [1,2,2.5,5,10].find(function(n){return n*power>=raw;})||10)*power;
 var ticks=Math.max(4,Math.ceil(value/step));
 return {ceiling:step*ticks*divisor,step:step,ticks:ticks,unit:units[unit]};
}
function visualTraffic(samples) {
 var result=samples.map(function(s){return Object.assign({},s);});
 ['up','down'].forEach(function(key){
  function valid(s){return Number.isFinite(s[key])&&s[key]>=0;}
  function connected(a,b){return b.t>a.t&&b.t-a.t<=Math.min(2500,(b.interval||1)*1000+1000);}
  samples.forEach(function(sample,i){
   if(!valid(sample)){result[i][key]=null;return;}
   var total=sample[key]*2,weight=2;
   [-1,1].forEach(function(direction){
    var j=i+direction;
    if(j<0||j>=samples.length||!valid(samples[j]))return;
    if(!connected(samples[Math.min(i,j)],samples[Math.max(i,j)]))return;
    total+=samples[j][key];weight++;
   });
   result[i][key]=total/weight;
  });
 });
 return result;
}
function trafficPeak(samples,key) {
 var peak=null;
 samples.forEach(function(s){
  if(Number.isFinite(s[key])&&s[key]>=0&&(!peak||s[key]>=peak.value))peak={t:s.t,key:key,value:s[key]};
 });
 return peak;
}
function markTrafficPeak(host,samples,ceiling,span) {
 span=span||TRAFFIC_WINDOW_MS;
 if(!samples.length)return;
 var last=samples[samples.length-1].t,width=host.clientWidth||650,height=host.clientHeight||180;
 var labelWidth=130,labelHeight=18,gap=9;
 var placed=['up','down'].map(function(key){return trafficPeak(samples,key);}).filter(Boolean).map(function(peak){
  return {peak:peak,x:width*(1-(last-peak.t)/span),y:height*(175-165*peak.value/ceiling)/180};
 });
 placed.sort(function(a,b){return a.y-b.y;});
 // Try an above slot, then the matching below slot, then progressively further
 // rows on either side. This keeps both values readable when the two peaks are
 // at the same instant or are pinched against the top / bottom of the plot.
 var boxes=[],rows=[0,1,2,3,4];
 placed.forEach(function(entry){
  var left=Math.max(0,Math.min(width-labelWidth,entry.x-labelWidth/2)),chosen=null;
  rows.some(function(row){
   [{below:false,top:entry.y-gap-labelHeight-row*(labelHeight+2)},{below:true,top:entry.y+gap+row*(labelHeight+2)}].some(function(candidate){
    if(candidate.top<1||candidate.top+labelHeight>height-1)return false;
    var box={left:left,right:left+labelWidth,top:candidate.top,bottom:candidate.top+labelHeight};
    if(boxes.some(function(other){return box.left<other.right+2&&box.right>other.left-2&&box.top<other.bottom+2&&box.bottom>other.top-2;}))return false;
    chosen=candidate;chosen.left=left;return true;
   });
   return !!chosen;
  });
  if(!chosen){chosen={below:true,top:Math.max(1,Math.min(height-labelHeight-1,entry.y+gap)),left:left};}
  boxes.push({left:left,right:left+labelWidth,top:chosen.top,bottom:chosen.top+labelHeight});
  var peak=entry.peak,color=peak.key==='up'?'var(--hd-secondary)':'var(--hd-blue)';
  host.appendChild(E('span',{class:'hd-peak-dot',style:'left:'+entry.x+'px;top:'+entry.y+'px;background:'+color,'aria-hidden':'true'}));
  host.appendChild(E('span',{class:'hd-peak-label hd-peak-'+(chosen.below?'below':'above'),style:'left:'+left+'px;top:'+chosen.top+'px;color:'+color+';transform:none'},(peak.key==='up'?'↑ ':'↓ ')+rate(peak.value)));
 });
}
function linkRate(speed){
 return speed>=1000?(speed/1000)+' Gbit/s':speed+' Mbit/s';
}
function connectionState(device) {
 if(!device)return {kind:'unavailable',label:_('Device unavailable','sysdashboard')};
 var carrier=device.link&&device.link.carrier;
 if(carrier===true)return {kind:'connected',label:_('Connected','sysdashboard')};
 if(carrier===false||!device.up)return {kind:'disconnected',label:_('Disconnected','sysdashboard')};
 return {kind:'enabled',label:_('Device enabled','sysdashboard')};
}
function smoothPath(points) {
 if(!points.length)return '';
 var slopes=[],tangents=[],path='M'+points[0][0].toFixed(2)+','+points[0][1].toFixed(2);
 for(var i=1;i<points.length;i++){
  var dx=points[i][0]-points[i-1][0];
  slopes.push(dx>0?(points[i][1]-points[i-1][1])/dx:0);
 }
 for(var i=0;i<points.length;i++){
  var left=slopes[i-1],right=slopes[i];
  tangents[i]=i===0?(right||0):i===points.length-1?(left||0):left*right>0?2*left*right/(left+right):0;
 }
 for(var i=1;i<points.length;i++){
  var a=points[i-1],b=points[i],step=(b[0]-a[0])/3;
  path+=' C'+(a[0]+step).toFixed(2)+','+(a[1]+step*tangents[i-1]).toFixed(2)+' '+(b[0]-step).toFixed(2)+','+(b[1]-step*tangents[i]).toFixed(2)+' '+b[0].toFixed(2)+','+b[1].toFixed(2);
 }
 return path;
}
function plot(host, samples, keys, colors, id, percent, span){
 host.replaceChildren();var w=800,h=180, ceiling=percent?100:Math.max(1,Math.max.apply(null,keys.map(function(k){return max(samples,k);}))*1.15),xspan=id==='hd-main'?(span||TRAFFIC_WINDOW_MS):WINDOW_MS;
 var root=svg('svg',{viewBox:'0 0 '+w+' '+h,preserveAspectRatio:'none','aria-hidden':'true'}),defs=svg('defs');root.appendChild(defs);
 var scale=null;if(keys.length>1){scale=trafficScale(Math.max.apply(null,keys.map(function(k){return max(samples,k);})) );ceiling=scale.ceiling;}
 if(keys.length>1)for(var j=0;j<=scale.ticks;j++)root.appendChild(svg('line',{x1:0,y1:10+j*165/scale.ticks,x2:w,y2:10+j*165/scale.ticks,stroke:'var(--hd-line)','stroke-dasharray':'3 5','stroke-width':1}));
 keys.forEach(function(k,idx){var g=svg('linearGradient',{id:id+idx,x1:0,y1:0,x2:0,y2:1});g.appendChild(svg('stop',{offset:'0%','stop-color':colors[idx],'stop-opacity':'.27'}));g.appendChild(svg('stop',{offset:'100%','stop-color':colors[idx],'stop-opacity':'.015'}));defs.appendChild(g);
 var segments=[],seg=[];samples.forEach(function(s,i){if(s[k]==null){if(seg.length)segments.push(seg);seg=[];return;}seg.push([w*(1-(samples[samples.length-1].t-s.t)/xspan),h-5-(h-15)*Math.min(1,s[k]/ceiling)]);});if(seg.length)segments.push(seg);
 segments.forEach(function(a){var d=id==='hd-main'?smoothPath(a):a.map(function(p,i){return(i?'L':'M')+p[0].toFixed(1)+','+p[1].toFixed(1);}).join(' ');root.appendChild(svg('path',{d:d+' L'+a[a.length-1][0]+','+h+' L'+a[0][0]+','+h+' Z',fill:'url(#'+id+idx+')'}));root.appendChild(svg('path',{d:d,fill:'none',stroke:colors[idx],'stroke-width':1.7,'vector-effect':'non-scaling-stroke','stroke-linejoin':'round'}));});
 });host.appendChild(root);return scale||ceiling;
}
return view.extend({
 handleSaveApply:null,handleSave:null,handleReset:null,
 load:function(){var choice=this.deviceChoice=prefs();return Promise.all([devicesRPC(),interfacesRPC(),infoRPC(),boardRPC(),Promise.resolve(''),L.resolveDefault(fs.read('/etc/resolv.conf'),''),L.resolveDefault(loadStorage(),null),Promise.resolve({}),Promise.resolve(null),loadPorts()]).then(function(data){return loadTraffic(data,choice,savedWindow());});},
 render:function(data){
 theme.init();
 var history=[],flow=[],drawFlow=[],choice=this.deviceChoice,selected='',latest=data, refs={},storageFetched=Date.now(),optionSignature='';
 var trafficWindow=savedWindow(),chartSpan=TRAFFIC_WINDOW_MS,rangeButtons=[];
 var select=E('select',{'aria-label':_('Monitored network device','sysdashboard')});
 var rangeControl=E('div',{class:'hd-range',role:'group','aria-label':_('Traffic time range','sysdashboard')},TRAFFIC_WINDOWS.map(function(option){
  var button=E('button',{type:'button',class:'hd-range-btn','aria-pressed':option[0]===trafficWindow?'true':'false'},option[1]);
  rangeButtons.push({value:option[0],button:button});
  button.addEventListener('click',function(){setWindow(option[0]);});
  return button;
 }));
 function setWindow(value){
  if(value===trafficWindow)return;
  trafficWindow=value;try{localStorage.setItem('sysdashboard.window',String(value));}catch(e){}
  rangeButtons.forEach(function(entry){entry.button.setAttribute('aria-pressed',entry.value===value?'true':'false');});
  hideHover();loadTraffic(latest,choice,trafficWindow).then(function(d){latest=d;update(d);});
 }
 function syncSelection(devices,interfaces) {
  var names=visibleDeviceNames(devices);
  if(choice&&!names.includes(choice)){choice='';try{localStorage.removeItem('sysdashboard.device');}catch(e){}}
  var next=choice||defaultDevice(names,interfaces);
  if(next!==selected){flow=[];hideHover();selected=next;}
  function deviceLabel(n){var members=deviceNetworks(n,devices,interfaces);return n+(members.length?' / '+members.join(', '):'');}
  var automatic=defaultDevice(names,interfaces);
  var options=[['',_('Auto · %s','sysdashboard').format(automatic?deviceLabel(automatic):_('No device available','sysdashboard'))]].concat(names.map(function(n){return [n,deviceLabel(n)];})),signature=JSON.stringify(options);
  if(signature!==optionSignature){select.replaceChildren();options.forEach(function(o){select.appendChild(E('option',{value:o[0]},o[1]));});optionSignature=signature;}
  select.value=choice;select.title=choice?deviceLabel(selected):_('Auto · %s','sysdashboard').format(selected?deviceLabel(selected):_('No device available','sysdashboard'));
 }
 function field(key,cls,value){refs[key]=E('div',{class:cls},value||'—');return refs[key];}
 function meter(key){
  refs[key+'Segments']=Array.from({length:20},function(){return E('span',{'aria-hidden':'true'});});
  refs[key+'Meter']=E('div',{class:'hd-resource-meter',role:'img','aria-label':_('Collecting samples','sysdashboard')},refs[key+'Segments']);
  return E('div',{class:'hd-meter-row'},refs[key+'Meter']);
 }
 function heatColor(at){
  return at<25?'var(--hd-heat-1)':at<50?'var(--hd-heat-2)':at<65?'var(--hd-heat-3)':at<80?'var(--hd-heat-4)':at<90?'var(--hd-heat-5)':'var(--hd-heat-6)';
 }
 function updateCpuMeter(sample){
  var parts=sample.cpuParts,valid=parts&&['user','system','steal'].every(function(k){return Number.isFinite(parts[k])&&parts[k]>=0;});
  var used=valid?parts.user+parts.system+parts.steal:0;
  refs.cpuSegments.forEach(function(segment,i){
   var fill=Math.max(0,Math.min(100,(used-i*5)*20));
   segment.style.background='linear-gradient(to right,'+heatColor(i*5)+' 0 '+fill+'%,var(--hd-meter-empty) '+fill+'% 100%)';
  });
  var label=valid?_('User (including nice): %s; system (including interrupts): %s; steal: %s','sysdashboard').format(parts.user.toFixed(1)+' %',parts.system.toFixed(1)+' %',parts.steal.toFixed(1)+' %'):_('Collecting CPU statistics','sysdashboard');
  refs.cpuMeter.setAttribute('aria-label',label);
 }
 function updateTemperatureMeter(value){
  var valid=Number.isFinite(value);
  var percent=valid?Math.max(0,Math.min(100,value)):0;
  var color=value>=85?'var(--hd-heat-6)':value>=75?'var(--hd-heat-5)':value>=60?'var(--hd-heat-4)':value>=45?'var(--hd-heat-2)':'var(--hd-heat-1)';
  refs.temperatureSegments.forEach(function(segment,i){
   var fill=Math.max(0,Math.min(100,(percent-i*5)*20));
   segment.style.background='linear-gradient(to right,'+color+' 0 '+fill+'%,var(--hd-meter-empty) '+fill+'% 100%)';
  });
  refs.temperatureMeter.setAttribute('aria-label',valid?_('Temperature %s','sysdashboard').format(value.toFixed(1)+' °C'):_('Collecting samples','sysdashboard'));
 }
 function updateMemoryMeter(sample){
  var percent=Number.isFinite(sample.mem)?Math.max(0,Math.min(100,sample.mem)):0;
  refs.memSegments.forEach(function(segment,i){
   var fill=Math.max(0,Math.min(100,(percent-i*5)*20));
   segment.style.background='linear-gradient(to right,'+heatColor(i*5)+' 0 '+fill+'%,var(--hd-meter-empty) '+fill+'% 100%)';
  });
  refs.memMeter.setAttribute('aria-label',Number.isFinite(sample.mem)?_('Memory usage','sysdashboard')+' '+sample.mem.toFixed(1)+' %':_('Collecting samples','sysdashboard'));
 }
 function updateConnectionsMeter(count,limit){
  var ratio=Number.isFinite(count)&&Number.isFinite(limit)&&limit>0?Math.max(0,Math.min(100,count/limit*100)):0;
  refs.connectionsSegments.forEach(function(segment,i){
   var fill=Math.max(0,Math.min(100,(ratio-i*5)*20));
   segment.style.background='linear-gradient(to right,'+heatColor(i*5)+' 0 '+fill+'%,var(--hd-meter-empty) '+fill+'% 100%)';
  });
  refs.connectionsMeter.setAttribute('aria-label',Number.isFinite(count)&&limit>0?_('Limit %s · Used %s','sysdashboard').format(num(limit),ratio.toFixed(1)+' %'):_('Collecting samples','sysdashboard'));
 }
 function metricIcon(kind){
  var icon=svg('svg',{viewBox:'0 0 24 24',width:19,height:19,style:'display:block;width:19px;height:19px',fill:'none',stroke:'currentColor','stroke-width':1.7,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'});
  if(kind==='temperature'){
   icon.appendChild(svg('path',{d:'M10 13.6V5.5a2 2 0 0 1 4 0v8.1a4.2 4.2 0 1 1-4 0Z'}));
   icon.appendChild(svg('path',{d:'M12 8.5v8.2'}));
   icon.appendChild(svg('circle',{cx:12,cy:17.2,r:1.35,fill:'currentColor',stroke:'none'}));
  }else if(kind==='cpu'){
   icon.appendChild(svg('rect',{x:6.5,y:6.5,width:11,height:11,rx:2.2}));
   icon.appendChild(svg('rect',{x:10,y:10,width:4,height:4,rx:1,fill:'currentColor',stroke:'none',opacity:'.9'}));
   icon.appendChild(svg('path',{d:'M9 3.2v3.3M15 3.2v3.3M9 17.5v3.3M15 17.5v3.3M3.2 9h3.3M3.2 15h3.3M17.5 9h3.3M17.5 15h3.3'}));
  }else if(kind==='mem'){
   icon.appendChild(svg('rect',{x:3.5,y:6.5,width:17,height:10,rx:2}));
   icon.appendChild(svg('path',{d:'M8 9.5v4M12 9.5v4M16 9.5v4M6 16.5v3M12 16.5v3M18 16.5v3'}));
  }else if(kind==='connections'){
   icon.appendChild(svg('circle',{cx:6.2,cy:12,r:2.7}));
   icon.appendChild(svg('circle',{cx:17.8,cy:12,r:2.7}));
   icon.appendChild(svg('path',{d:'M8.9 12h6.2M14 10.6l1.5 1.4-1.5 1.4'}));
  }else if(kind==='disk'){
   icon.appendChild(svg('rect',{x:3,y:5,width:18,height:14,rx:2.5}));
   icon.appendChild(svg('path',{d:'M3 13h18'}));
   icon.appendChild(svg('circle',{cx:7,cy:16,r:1,fill:'currentColor',stroke:'none'}));
   icon.appendChild(svg('path',{d:'M14.5 16h3.5'}));
  }else if(kind==='wireless'){
   icon.appendChild(svg('path',{d:'M3.2 8.8a14.5 14.5 0 0 1 17.6 0'}));
   icon.appendChild(svg('path',{d:'M6.2 12.4a9.6 9.6 0 0 1 11.6 0'}));
   icon.appendChild(svg('path',{d:'M9.1 16a5 5 0 0 1 5.8 0'}));
   icon.appendChild(svg('circle',{cx:12,cy:19.1,r:1.2,fill:'currentColor',stroke:'none'}));
  }else if(kind==='ports'){
   icon.appendChild(svg('path',{d:'M3.5 5.5h17v12h-4.5v2.5h-8v-2.5H3.5Z'}));
   icon.appendChild(svg('path',{d:'M7.5 5.5v5M10.5 5.5v5M13.5 5.5v5M16.5 5.5v5'}));
  }else if(kind==='docker'){
   icon.appendChild(svg('rect',{x:6.6,y:9.4,width:3,height:3,rx:.4}));
   icon.appendChild(svg('rect',{x:10.2,y:9.4,width:3,height:3,rx:.4}));
   icon.appendChild(svg('rect',{x:13.8,y:9.4,width:3,height:3,rx:.4}));
   icon.appendChild(svg('rect',{x:10.2,y:5.8,width:3,height:3,rx:.4}));
   icon.appendChild(svg('path',{d:'M3.6 13.2h16.8v2.8a4.6 4.6 0 0 1-4.6 4.6H8.2a4.6 4.6 0 0 1-4.6-4.6Z'}));
  }else{
   icon.appendChild(svg('circle',{cx:12,cy:12,r:9}));
   icon.appendChild(svg('circle',{cx:12,cy:12,r:3,fill:'currentColor',stroke:'none'}));
  }
  return E('span',{class:'hd-icon hd-icon-'+kind},icon);
 }
 function tile(key,label,icon,unit){
  return E('section',{class:'hd-card hd-metric-card'+(key==='mem'?' hd-memory-card':key==='cpu'?' hd-cpu-card':'')},[
   E('div',{class:'hd-tile-head'},[metricIcon(icon),E('span',{class:'hd-tile-title'},label)]),
   E('div',{class:'hd-value'},[field(key,'','—'),key==='mem'?field('memDetail','hd-memory-capacity',_('Loading','sysdashboard')):'',unit?E('span',{class:'hd-unit'},unit):'']),
   key==='cpu'||key==='mem'||key==='temperature'||key==='connections'?meter(key):'',
   E('div',{class:'hd-tile-foot'},[field(key+'Mean','',_('Avg —','sysdashboard')),field(key+'Peak','',_('Peak —','sysdashboard'))])]);
 }

 function diskCard(key, isRoot) {
  var label=field(key+'Mount','hd-label',isRoot?_('Root filesystem /','sysdashboard'):'');
  refs[key+'Ring']=E('div',{class:'hd-disk-ring',role:'img','aria-label':_('Loading disk capacity','sysdashboard')},[field(key+'Percent','hd-disk-percent')]);
  refs[key+'Card']=E('section',{class:'hd-card hd-disk-card'+(isRoot?'':' hd-extra-disk')},[
   E('div',{class:'hd-tile-head'},[metricIcon('disk'),E('span',{class:'hd-tile-title'},_('Disk usage','sysdashboard'))]),
   E('div',{class:'hd-disk-body'},[refs[key+'Ring'],E('div',{class:'hd-disk-details'},[
    label,field(key+'Used','hd-disk-used'),field(key+'Free','hd-sub'),field(key+'Total','hd-sub')])])]);
  return refs[key+'Card'];
 }
 function diskGradient(percent){
  var bands=[[60,'var(--hd-heat-1)'],[75,'var(--hd-heat-3)'],[85,'var(--hd-heat-4)'],[95,'var(--hd-heat-5)'],[100,'var(--hd-heat-6)']],stops=[],last=0;
  bands.forEach(function(band){var end=Math.min(percent,band[0]);if(end>last){stops.push(band[1]+' '+last+'%',band[1]+' '+end+'%');last=end;}});
  stops.push('var(--hd-line) '+last+'%','var(--hd-line) 100%');
  return 'conic-gradient('+stops.join(',')+')';
 }
 function updateDisk(key,disk,label) {
  var total=disk&&disk.total,used=disk&&disk.used,free=disk&&disk.free;
  var valid=Number.isFinite(total)&&total>0&&Number.isFinite(used)&&used>=0;
  var percent=valid?Math.max(0,Math.min(100,used/total*100)):null,ring=refs[key+'Ring'];
  ring.style.setProperty('--disk-fill',diskGradient(valid?percent:0));
  ring.setAttribute('aria-label',valid?_('%s: %s used, %s of %s','sysdashboard').format(label,percent.toFixed(1)+' %',bytes(used),bytes(total)):_('%s: capacity unavailable','sysdashboard').format(label));
  text(refs[key+'Percent'],valid?percent.toFixed(1)+' %':'—');text(refs[key+'Mount'],label);refs[key+'Mount'].title=label;
  text(refs[key+'Used'],valid?_('Used %s','sysdashboard').format(bytes(used)):_('Capacity unavailable','sysdashboard'));text(refs[key+'Free'],valid&&Number.isFinite(free)?_('Free %s','sysdashboard').format(bytes(free)):_('Free —','sysdashboard'));text(refs[key+'Total'],valid?_('Total %s','sysdashboard').format(bytes(total)):_('Total —','sysdashboard'));
 }
 function updateExtraDisks(disks) {
  var card=refs.extra0Card,disk=Array.isArray(disks)?disks[0]:null;
  var empty=Array.isArray(disks)&&!disk;
  card.hidden=empty;
  card.setAttribute('aria-hidden',empty?'true':'false');
  card.title=disk?disk.device+' · '+disk.type+' · '+disk.mount:'';
  if(!empty)updateDisk('extra0',disk,disk?disk.mount:_('Mount information unavailable','sysdashboard'));
 }
 var copyNotice=E('div',{class:'hd-copy-notice',role:'status','aria-live':'polite',hidden:''}),copyTimer;
 var addressMoreMenu=E('div',{class:'hd-address-menu',role:'menu',hidden:''}),addressMoreKey=null,addressMoreAnchor=null;
 function closeAddressMore(){
  if(addressMoreMenu.hidden)return;
  addressMoreMenu.hidden=true;
  if(addressMoreKey&&addressCells[addressMoreKey])addressCells[addressMoreKey].more.setAttribute('aria-expanded','false');
  if(addressMoreAnchor&&addressMoreMenu.contains(document.activeElement))addressMoreAnchor.focus({preventScroll:true});
  addressMoreKey=null;addressMoreAnchor=null;
 }
 function openAddressMore(key,anchor){
  var cell=addressCells[key],hidden=cell&&Array.isArray(cell.addresses)?cell.addresses.slice(1):[];
  if(!hidden.length)return;
  closeAddressMore();addressMoreMenu.replaceChildren();
  hidden.forEach(function(entry){
   var tag=entry.networks.length?entry.networks.join(', ')+' · ':'',label=tag+entry.address;
   addressMoreMenu.appendChild(E('button',{type:'button',class:'hd-address-menu-item',role:'menuitem',title:label,'aria-label':_('Copy IP address %s','sysdashboard').format(entry.address),click:function(event){copyAddress(entry.address,event.currentTarget);closeAddressMore();}},label));
  });
  addressMoreKey=key;addressMoreAnchor=anchor;addressMoreMenu.hidden=false;anchor.setAttribute('aria-expanded','true');
  var box=anchor.getBoundingClientRect(),menu=addressMoreMenu.getBoundingClientRect();
  addressMoreMenu.style.left=Math.max(8,Math.min(box.left,window.innerWidth-menu.width-8))+'px';
  addressMoreMenu.style.top=(box.bottom+6+menu.height<=window.innerHeight-8?box.bottom+6:Math.max(8,box.top-menu.height-6))+'px';
  var first=addressMoreMenu.firstElementChild;if(first)first.focus({preventScroll:true});
 }
 function toggleAddressMore(key,anchor){
  if(!addressMoreMenu.hidden&&addressMoreKey===key){closeAddressMore();return;}
  openAddressMore(key,anchor);
 }
 document.addEventListener('pointerdown',function(event){
  if(addressMoreMenu.hidden)return;
  if(addressMoreMenu.contains(event.target)||(event.target.closest&&event.target.closest('.hd-address-more')))return;
  closeAddressMore();
 },true);
 document.addEventListener('keydown',function(event){if(event.key==='Escape')closeAddressMore();});
 window.addEventListener('scroll',function(event){if(addressMoreMenu.hidden||event.target===addressMoreMenu)return;closeAddressMore();},true);
 window.addEventListener('resize',closeAddressMore);
 function copyAddress(address,anchor){
  function fallback(){
   var focus=document.activeElement,input=E('textarea',{class:'hd-copy-input',readonly:'',tabindex:'-1'});
   input.value=address;document.body.appendChild(input);
   try{input.select();if(!document.execCommand('copy'))throw new Error('Copy failed');}
   finally{input.remove();if(focus&&focus.focus)focus.focus({preventScroll:true});}
  }
  var copying;
  try{copying=navigator.clipboard&&navigator.clipboard.writeText?navigator.clipboard.writeText(address).catch(fallback):Promise.resolve(fallback());}
  catch(e){copying=Promise.reject(e);}
  function feedback(message){
   clearTimeout(copyTimer);text(copyNotice,message);copyNotice.hidden=false;
   var box=anchor.getBoundingClientRect(),notice=copyNotice.getBoundingClientRect();
   copyNotice.style.left=Math.max(8,Math.min(box.left,window.innerWidth-notice.width-8))+'px';
   copyNotice.style.top=Math.max(8,box.bottom+6+notice.height<=window.innerHeight-8?box.bottom+6:box.top-notice.height-6)+'px';
   copyTimer=setTimeout(function(){copyNotice.hidden=true;},2000);
  }
  copying.then(function(){feedback(_('IP address copied','sysdashboard'));},function(){feedback(_('Copy failed. Select and copy the address manually.','sysdashboard'));});
 }
 var addressState={};
 function updateAddresses(key,device,addresses,emptyLabel){
  var previous=addressState[key]||{},host=refs[key],cell=addressCells[key];
  var signature=JSON.stringify([selected,!!device,addresses]);if(signature===previous.signature)return;
  if(addressMoreKey===key)closeAddressMore();
  var scrollTop=previous.device===selected?host.scrollTop:0;
  addressState[key]={signature:signature,device:selected};if(cell)cell.addresses=addresses;host.replaceChildren();
  host.classList.add('hd-address-list');
  if(!addresses.length)text(host,emptyLabel||(device?_('Not assigned','sysdashboard'):_('Device unavailable','sysdashboard')));
  addresses.forEach(function(entry,index){
   var tag=entry.networks.length?entry.networks.join(', ')+' · ':'',label=tag+entry.address;
   host.appendChild(E('div',{class:index?'hd-address-extra':'',title:label},[
    tag?E('span',{class:'hd-address-net'},tag):'',
    E('button',{type:'button',class:'hd-copy-address',title:label,'aria-label':_('Copy IP address %s','sysdashboard').format(entry.address),click:function(event){copyAddress(entry.address,event.currentTarget);}},entry.address)
   ]));
  });
  if(cell){
   var hiddenCount=Math.max(addresses.length-1,0);
   cell.more.hidden=!hiddenCount;
   cell.more.textContent=hiddenCount?'+'+hiddenCount:'';
   if(hiddenCount)cell.more.title=addresses.slice(1).map(function(entry){return (entry.networks.length?entry.networks.join(', ')+' · ':'')+entry.address;}).join('\n');
   else cell.more.removeAttribute('title');
  }
  host.scrollTop=scrollTop;
 }
 function updateDns(servers,resolverLabel){
  var entries=servers.map(function(address){return {address:address,networks:resolverLabel?[resolverLabel]:[]};});
  updateAddresses('dns',true,entries,_('Unavailable','sysdashboard'));
 }
var publicIPv4=null,publicIPv4Pending=null,publicIPv4Fetched=0,publicIPv4State='';
function applyPublicIPv4(address){
 var signature=address||'N/A';if(signature===publicIPv4State)return;
 publicIPv4State=signature;
 var host=refs.wanipv4;if(!host)return;
 host.replaceChildren();host.classList.add('hd-address-list');
 if(!address){text(host,_('Unavailable','sysdashboard'));return;}
 host.appendChild(E('button',{type:'button',class:'hd-copy-address','aria-label':_('Copy IP address %s','sysdashboard').format(address),click:function(event){copyAddress(address,event.currentTarget);}},address));
}
function refreshPublicIPv4(){
 if(typeof fetch!=='function'||publicIPv4Pending||Date.now()-publicIPv4Fetched<300000)return;
 publicIPv4Fetched=Date.now();
 var controller=typeof AbortController==='function'?new AbortController():null;
 var timer=setTimeout(function(){if(controller)controller.abort();},4000);
 var options={cache:'no-store'};
 if(controller)options.signal=controller.signal;
 publicIPv4Pending=fetch('https://ipv4.icanhazip.com/',options).then(function(response){if(!response.ok)throw new Error('HTTP '+response.status);return response.text();}).catch(function(){
  return fetch('https://api.ipify.org?format=json',options).then(function(response){if(!response.ok)throw new Error('HTTP '+response.status);return response.json();}).then(function(data){return data&&data.ip;});
 }).then(function(value){
  var ip=String(value||'').trim();
  publicIPv4=/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)?ip:null;
 },function(){publicIPv4=null;}).then(function(){
  clearTimeout(timer);publicIPv4Pending=null;publicIPv4State='';
  if(latest)renderPublicIPv4();
 });
}
function renderPublicIPv4(){
 refreshPublicIPv4();
 applyPublicIPv4(publicIPv4);
}
 var temperatureCard=tile('temperature',_('Temperature','sysdashboard'),'temperature');
 var big=E('div',{class:'hd-chart'}),canvas=E('div',{class:'hd-plot'}),yaxis=E('div',{class:'hd-y-axis','aria-label':_('Traffic rate scale','sysdashboard')}),tooltip=E('div',{class:'hd-tooltip',hidden:''}),guide=E('div',{class:'hd-pointer-guide',hidden:'','aria-hidden':'true'});var hoverTime=null,hoverCeiling=1,hoverDots=['up','down'].map(function(key){return E('span',{class:'hd-hover-dot hd-hover-'+key,hidden:'','aria-hidden':'true'});});big.append(yaxis,canvas,guide,hoverDots[0],hoverDots[1],tooltip);
 function hideHover(){hoverTime=null;tooltip.hidden=true;guide.hidden=true;hoverDots.forEach(function(dot){dot.hidden=true;});}
 function renderHover(){
  if(hoverTime==null)return;
  var sample=drawFlow.find(function(s){return s.t===hoverTime;});
  if(!sample||!['up','down'].some(function(k){return Number.isFinite(sample[k]);})){hideHover();return;}
  var box=canvas.getBoundingClientRect(),outer=big.getBoundingClientRect();
  var x=box.left-outer.left+box.width*(1-(flow[flow.length-1].t-sample.t)/chartSpan);
  guide.hidden=false;guide.style.left=x+'px';
  ['up','down'].forEach(function(key,i){var dot=hoverDots[i];dot.hidden=!Number.isFinite(sample[key]);if(dot.hidden)return;
   dot.style.left=x+'px';dot.style.top=(box.top-outer.top+box.height*(175-165*sample[key]/hoverCeiling)/180)+'px';
  });
  tooltip.hidden=false;text(tooltip,clock(sample.t)+(sample.interval>6?' '+_('(%s-second peak)','sysdashboard').format(Math.round(sample.interval)):'')+'\n↑ '+_('Up','sysdashboard')+' '+rate(sample.up)+'\n↓ '+_('Down','sysdashboard')+' '+rate(sample.down));
  tooltip.style.left=Math.max(0,Math.min(outer.width-190,x+12))+'px';tooltip.style.top='12px';
 }

 function portIcon(up){
  var icon=svg('svg',{viewBox:'0 0 24 24',width:16,height:16,style:'width:16px;height:16px',fill:'none',stroke:'currentColor','stroke-width':1.6,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'});
  icon.appendChild(svg('path',{d:'M4 5h16v11h-4v3H8v-3H4Z'}));
  icon.appendChild(svg('path',{d:'M7.5 5v5M10.5 5v5M13.5 5v5M16.5 5v5'}));
  return E('div',{class:'hd-port-icon'+(up?'':' hd-down')},icon);
 }
 function statusIcon(kind){
  var icon=svg('svg',{width:19,height:19,style:'width:19px;height:19px;flex:0 0 19px',viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':1.7,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true',class:'hd-status-icon hd-status-icon-'+kind});
  if(kind==='dns')icon.appendChild(svg('path',{d:'M12 3 4 6v6c0 4 4 7 8 9 4-2 8-5 8-9V6Z'}));
  else if(kind==='status')icon.appendChild(svg('path',{d:'M3 12h4l2.5-6 4 12 2.5-6H21'}));
  else if(kind==='model'){
   icon.appendChild(svg('rect',{x:3.5,y:11.5,width:17,height:8,rx:2}));
   icon.appendChild(svg('path',{d:'M7 15.5h.01M10 15.5h.01M17 15.5h.01'}));
   icon.appendChild(svg('path',{d:'M7.5 11.5V7M16.5 11.5V7'}));
   icon.appendChild(svg('circle',{cx:7.5,cy:5.5,r:1.3}));
   icon.appendChild(svg('circle',{cx:16.5,cy:5.5,r:1.3}));
  }
  else if(kind==='kernel'){
   icon.appendChild(svg('path',{d:'M12 3.2 19.6 7.6V16.4L12 20.8 4.4 16.4V7.6Z'}));
   icon.appendChild(svg('circle',{cx:12,cy:12,r:2.8}));
  }
  else{
   icon.appendChild(svg('circle',{cx:12,cy:12,r:9}));
   if(kind==='clock')icon.appendChild(svg('path',{d:'M12 6v6l4 2'}));
   else{icon.appendChild(svg('ellipse',{cx:12,cy:12,rx:4,ry:9}));icon.appendChild(svg('path',{d:'M3 12h18M5 7h14M5 17h14'}));}
  }
  return icon;
 }
 var dockerCard=E('section',{class:'hd-card hd-docker-card',hidden:''},[
  E('div',{class:'hd-card-head'},[E('div',{class:'hd-card-title'},[metricIcon('docker'),E('h3',{},'Docker')]),field('dockerCount','hd-label')]),field('dockerList','hd-docker-list')
 ]);
 var wirelessHeading=E('h3',{},_('Wireless status','sysdashboard'));
 var wirelessBack=E('button',{type:'button',class:'hd-back',hidden:'',title:_('Back','sysdashboard'),'aria-label':_('Back','sysdashboard'),click:function(){closeWirelessDetail();}},backArrow());
 var wirelessCard=E('section',{class:'hd-card hd-wireless-card',hidden:''},[
  E('div',{class:'hd-card-head'},[E('div',{class:'hd-card-title'},[wirelessBack,metricIcon('wireless'),wirelessHeading]),field('wirelessCount','hd-label')]),field('wirelessList','hd-wireless-list')
 ]);
 var dockerSignature='';
 function makeNameObserver(){return typeof ResizeObserver==='function'?new ResizeObserver(function(entries){
  entries.forEach(function(entry){
   var host=entry.target,track=host.firstElementChild;
   if(!track.classList.contains('hd-name-track')){
    var original=track;
    track=E('span',{class:'hd-name-track'});
    host.replaceChildren(track);track.appendChild(original);
   }
   var label=track.firstElementChild,width=label.getBoundingClientRect().width,scrolling=width-host.clientWidth>1;
   if(scrolling&&track.children.length===1){
    var copy=label.cloneNode(true);copy.classList.add('hd-name-copy');copy.setAttribute('aria-hidden','true');track.appendChild(copy);
   }else if(!scrolling&&track.children.length>1)track.lastElementChild.remove();
   var distance=width+24;
   host.style.setProperty('--hd-name-shift',-distance+'px');
   host.style.setProperty('--hd-name-duration',distance/50+'s');
   host.classList.toggle('hd-name-scrolling',scrolling);
  });
 }):null;}
 var dockerNameObserver=makeNameObserver(),portNameObserver=makeNameObserver(),portSignature='';
 function updateDocker(data){
  data=data||{state:'unavailable',containers:[]};
  var visible=data.state!=='absent';dockerCard.hidden=!visible;
  root.querySelector('.hd-middle').classList.toggle('hd-with-docker',visible);
  var signature=JSON.stringify(data);if(signature===dockerSignature)return;dockerSignature=signature;
  if(dockerNameObserver)dockerNameObserver.disconnect();
  text(refs.dockerCount,data.state==='ok'?(data.containers.length===1?_('%s container','sysdashboard'):_('%s containers','sysdashboard')).format(data.containers.length):'');refs.dockerList.replaceChildren();
  if(data.state!=='ok'){text(refs.dockerList,_('Docker service unavailable','sysdashboard'));return;}
  if(!data.containers.length){text(refs.dockerList,_('No containers','sysdashboard'));return;}
  data.containers.forEach(function(container){
   var label=container.label||(container.kind==='running'?_('Running','sysdashboard'):container.kind==='stopped'?_('Not running','sysdashboard'):_('Error','sysdashboard'));
   var state=container.url?E('a',{class:'hd-container-state hd-container-link',href:container.url,target:'_blank',rel:'noopener noreferrer',title:container.url,'aria-label':container.name+': '+label},[label,E('span',{class:'hd-container-external','aria-hidden':'true'},'↗')]):E('span',{class:'hd-container-state'},label);
   refs.dockerList.appendChild(E('div',{class:'hd-container hd-container-'+container.kind,'aria-label':container.name+': '+label},[
    E('span',{class:'hd-container-name',tabindex:'0','aria-label':container.name},[E('span',{class:'hd-container-name-text'},container.name)]),state
   ]));
  });
  if(dockerNameObserver)refs.dockerList.querySelectorAll('.hd-container-name').forEach(function(name){dockerNameObserver.observe(name);});
 }
 function wifiBandLabel(band){return band==='2g'?'2.4 GHz':band==='5g'?'5 GHz':band==='6g'?'6 GHz':'';}
 function wifiModeLabel(mode){
  switch(mode){case 'ap':return _('Access point','sysdashboard');case 'sta':return _('Client','sysdashboard');case 'mesh':return _('Mesh','sysdashboard');case 'adhoc':return _('Ad-hoc','sysdashboard');default:return mode||'';}
 }
 function wifiSecurity(entry){
  var enc=entry.info&&entry.info.encryption;
  if(enc){
   if(!enc.enabled)return _('Open','sysdashboard');
   var auth=(enc.authentication||[]).map(function(value){return String(value).toLowerCase();});
   if(auth.includes('sae')&&auth.includes('psk'))return 'WPA2/WPA3';
   if(auth.includes('sae'))return 'WPA3';
   if(auth.includes('psk'))return 'WPA2';
   if(auth.includes('owe'))return 'OWE';
   return auth.length?auth.join('/').toUpperCase():'WPA';
  }
  var raw=String(entry.encryption||'').toLowerCase();
  if(!raw||raw==='none'||raw==='open')return _('Open','sysdashboard');
  if(raw.includes('mixed'))return 'WPA2/WPA3';
  if(raw.includes('sae')||raw.includes('wpa3'))return 'WPA3';
  if(raw.includes('psk')||raw.includes('wpa2'))return 'WPA2';
  if(raw.includes('wep'))return 'WEP';
  return raw.toUpperCase();
 }
 var wirelessSignature='';
var wirelessDetail=null,wirelessDetailRows=null,wirelessDetailPending=null;
var portDetail=null,portDetailRows=null,portDetailPending=null;
var hostInfo=null,hostInfoFetched=0,hostInfoPending=null;
var lastWirelessData=null,portRenderArgs=null;
function loadHostInfo(){
 if(hostInfoPending)return hostInfoPending;
 if(hostInfo&&Date.now()-hostInfoFetched<5000)return Promise.resolve(hostInfo);
 hostInfoPending=Promise.all([L.resolveDefault(hintsRPC(),{}),L.resolveDefault(leasesRPC(4),{})]).then(function(results){
  var hints=results[0]||{},leases=results[1]&&Array.isArray(results[1].dhcp_leases)?results[1].dhcp_leases:[],map={};
  Object.keys(hints).forEach(function(mac){
   var entry=hints[mac]||{},v4=Array.isArray(entry.ipaddrs)?entry.ipaddrs:[],v6=Array.isArray(entry.ip6addrs)?entry.ip6addrs:[];
   map[mac.toLowerCase()]={name:entry.name||'',ip:v4[0]||v6[0]||''};
  });
  leases.forEach(function(lease){
   if(!lease||!lease.macaddr)return;
   var mac=lease.macaddr.toLowerCase(),entry=map[mac]||(map[mac]={});
   if(lease.hostname)entry.name=lease.hostname;
   if(lease.ipaddr)entry.ip=lease.ipaddr;
  });
  hostInfo=map;hostInfoFetched=Date.now();hostInfoPending=null;return map;
 },function(){hostInfoPending=null;return hostInfo||{};});
 return hostInfoPending;
}
function hostLookup(map,mac){
 var entry=(map||{})[String(mac).toLowerCase()]||null;
 return {name:entry&&entry.name?String(entry.name).replace(/\.lan$/i,''):'',ip:entry&&entry.ip?String(entry.ip).replace(/\/.*$/,''):''};
}
function duration(seconds){
 if(seconds==null||!isFinite(seconds))return '—';
 seconds=Math.max(0,Math.floor(seconds));
 if(seconds>=86400)return _('%sd %sh %sm','sysdashboard').format(Math.floor(seconds/86400),Math.floor(seconds%86400/3600),Math.floor(seconds%3600/60));
 if(seconds>=3600)return _('%sh %sm','sysdashboard').format(Math.floor(seconds/3600),Math.floor(seconds%3600/60));
 if(seconds>=60)return _('%sm %ss','sysdashboard').format(Math.floor(seconds/60),seconds%60);
 return _('%ss','sysdashboard').format(seconds);
}
function sortClients(a,b){return (b.seconds||0)-(a.seconds||0);}
function clientRow(row){
 var name=row.name||_('Unknown device','sysdashboard'),ip=row.ip||_('No IP address','sysdashboard'),time=duration(row.seconds);
 return E('div',{class:'hd-client'},[
  E('div',{class:'hd-client-text'},[
   E('span',{class:'hd-client-name',title:name},name),
   E('span',{class:'hd-client-meta'},[ip,row.mac].filter(Boolean).join(' · '))
  ]),
  E('span',{class:'hd-client-time',title:_('Connected for %s','sysdashboard').format(time)},time)
 ]);
}
function backArrow(){
 var icon=svg('svg',{viewBox:'0 0 24 24',width:16,height:16,fill:'none',stroke:'currentColor','stroke-width':2,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'});
 icon.appendChild(svg('path',{d:'m15 18-6-6 6-6'}));return icon;
}
function renderWirelessDetail(){
 refs.wirelessList.replaceChildren();
 if(wirelessDetailRows==null){refs.wirelessList.appendChild(E('div',{class:'hd-detail-empty'},_('Loading','sysdashboard')));return;}
 if(!wirelessDetailRows.length){refs.wirelessList.appendChild(E('div',{class:'hd-detail-empty'},_('No connected clients','sysdashboard')));return;}
 wirelessDetailRows.forEach(function(row){refs.wirelessList.appendChild(clientRow(row));});
}
function renderPortDetail(){
 refs.ports.replaceChildren();
 if(portDetailRows==null){refs.ports.appendChild(E('div',{class:'hd-detail-empty'},_('Loading','sysdashboard')));return;}
 if(!portDetailRows.length){refs.ports.appendChild(E('div',{class:'hd-detail-empty'},_('No connected devices','sysdashboard')));return;}
 portDetailRows.forEach(function(row){refs.ports.appendChild(clientRow(row));});
}
function refreshWirelessDetail(){
 if(!wirelessDetail||wirelessDetailPending)return;
 var ifname=wirelessDetail.ifname;
 wirelessDetailPending=Promise.all([L.resolveDefault(assoclistRPC(ifname),[]),loadHostInfo()]).then(function(results){
  wirelessDetailPending=null;
  if(!wirelessDetail||wirelessDetail.ifname!==ifname)return;
  var stations=Array.isArray(results[0])?results[0]:[],hosts=results[1]||{};
  wirelessDetailRows=stations.map(function(station){
   var host=hostLookup(hosts,station.mac);
   return {mac:String(station.mac||'').toLowerCase(),name:host.name,ip:host.ip,seconds:typeof station.connected_time==='number'?station.connected_time:null};
  }).sort(sortClients);
  text(refs.wirelessCount,wirelessDetailRows.length===1?_('%s client','sysdashboard').format(1):_('%s clients','sysdashboard').format(wirelessDetailRows.length));
  renderWirelessDetail();
 },function(){
  wirelessDetailPending=null;
  if(!wirelessDetail||wirelessDetail.ifname!==ifname)return;
  wirelessDetailRows=[];renderWirelessDetail();
 });
}
function refreshPortDetail(){
 if(!portDetail||portDetailPending)return;
 var device=portDetail.device;
 portDetailPending=Promise.all([L.resolveDefault(clientsRPC(),{}),loadHostInfo()]).then(function(results){
  portDetailPending=null;
  if(!portDetail||portDetail.device!==device)return;
  var data=results[0]||{},hosts=results[1]||{},now=Number(data.now)||Math.floor(Date.now()/1000);
  var bridged=!!(data.ports&&Object.prototype.hasOwnProperty.call(data.ports,device)),rows=[],seen={};
  if(bridged){
   Object.keys(data.clients||{}).forEach(function(mac){
    var entry=data.clients[mac]||{};
    if(entry.port!==device||!Number.isFinite(Number(entry.last))||now-Number(entry.last)>60)return;
    var key=mac.toLowerCase();if(seen[key])return;seen[key]=true;
    rows.push({mac:key,seconds:Number.isFinite(Number(entry.first))?now-Number(entry.first):null});
   });
  }else{
   (Array.isArray(data.neighbors)?data.neighbors:[]).forEach(function(entry){
    if(!entry||entry.device!==device||!Number.isFinite(Number(entry.last))||now-Number(entry.last)>120)return;
    var key=String(entry.mac||'').toLowerCase();if(!key||seen[key])return;seen[key]=true;
    rows.push({mac:key,ip:entry.ip||'',seconds:Number.isFinite(Number(entry.first))?now-Number(entry.first):null});
   });
  }
  portDetailRows=rows.map(function(row){
   var host=hostLookup(hosts,row.mac);
   return {mac:row.mac,name:host.name,ip:host.ip||row.ip||'',seconds:row.seconds};
  }).sort(sortClients);
  text(refs.portCount,portDetailRows.length===1?_('%s device','sysdashboard').format(1):_('%s devices','sysdashboard').format(portDetailRows.length));
  renderPortDetail();
 },function(){
  portDetailPending=null;
  if(!portDetail||portDetail.device!==device)return;
  portDetailRows=[];renderPortDetail();
 });
}
function openWirelessDetail(entry){
 wirelessDetail={ifname:entry.ifname,ssid:entry.ssid||entry.ifname};
 wirelessDetailRows=null;wirelessSignature='';
 wirelessBack.hidden=false;wirelessHeading.textContent=wirelessDetail.ssid;
 if(entry.clients!=null)text(refs.wirelessCount,(entry.clients===1?_('%s client','sysdashboard'):_('%s clients','sysdashboard')).format(entry.clients));
 refs.wirelessList.replaceChildren(E('div',{class:'hd-detail-empty'},_('Loading','sysdashboard')));
 refreshWirelessDetail();
}
function closeWirelessDetail(){
 wirelessDetail=null;wirelessDetailRows=null;
 wirelessBack.hidden=true;wirelessHeading.textContent=_('Wireless status','sysdashboard');
 wirelessSignature='';
 if(lastWirelessData)updateWireless(lastWirelessData);
}
function openPortDetail(name){
 portDetail={device:name};portDetailRows=null;portSignature='';
 portBack.hidden=false;portHeading.textContent=name;
 text(refs.portCount,_('Loading','sysdashboard'));
 refs.ports.replaceChildren(E('div',{class:'hd-detail-empty'},_('Loading','sysdashboard')));
 refreshPortDetail();
}
function closePortDetail(){
 portDetail=null;portDetailRows=null;portSignature='';
 portBack.hidden=true;portHeading.textContent=_('Physical interfaces','sysdashboard');
 if(portRenderArgs)updatePorts.apply(null,portRenderArgs);
}
function updatePorts(names,devices,ifs,zones){
 portRenderArgs=[names,devices,ifs,zones];
 if(portDetail&&!names.includes(portDetail.device)){portDetail=null;portDetailRows=null;}
 if(portDetail){
  portBack.hidden=false;portHeading.textContent=portDetail.device;
  text(refs.portCount,portDetailRows==null?_('Loading','sysdashboard'):(portDetailRows.length===1?_('%s device','sysdashboard'):_('%s devices','sysdashboard')).format(portDetailRows.length));
  renderPortDetail();
  refreshPortDetail();
  return;
 }
 portBack.hidden=true;portHeading.textContent=_('Physical interfaces','sysdashboard');
 var portKey=JSON.stringify([zones,names.map(function(n){var link=(devices[n]||{}).link||{};return [n,link.carrier,link.speed,deviceNetworks(n,devices,ifs)];})]);
 if(portKey!==portSignature){
  portSignature=portKey;if(portNameObserver)portNameObserver.disconnect();
  text(refs.portCount,(names.length===1?_('%s device','sysdashboard'):_('%s devices','sysdashboard')).format(names.length));refs.ports.replaceChildren();
  names.forEach(function(n){
   var link=(devices[n]||{}).link||{},members=deviceNetworks(n,devices,ifs),up=link.carrier===true,known=typeof link.carrier==='boolean';
   var badge=up&&link.speed>0?linkRate(link.speed):up?_('Unknown','sysdashboard'):known?_('No link','sysdashboard'):_('Unknown','sysdashboard');
   var badgeNode=up&&link.speed>0?E('button',{type:'button',class:'hd-badge hd-badge-action',title:_('Show connected devices','sysdashboard'),'aria-label':_('Show connected devices','sysdashboard'),click:function(){openPortDetail(n);}},badge):E('span',{class:'hd-badge'+(up?'':' hd-down')},badge);
   refs.ports.appendChild(E('div',{class:'hd-port'+(known&&!up?' hd-port-offline':'')},[
    E('div',{class:'hd-port-heading'},[
     portIcon(up),
     E('div',{class:'hd-sub hd-port-summary',tabindex:'0','aria-label':n+(members.length?' '+members.join(', '):'')},[
      E('span',{class:'hd-container-name-text'},[E('span',{class:'hd-port-name'},n),E('span',{class:'hd-network-tags'},networkBadges(members,zones))])
     ]),
     badgeNode
    ])
   ]));
  });
  if(!names.length)text(refs.ports,_('No native port information found','sysdashboard'));
  if(portNameObserver)refs.ports.querySelectorAll('.hd-port-summary').forEach(function(label){portNameObserver.observe(label);});
 }
}
 function updateWireless(data){
  data=data||{state:'unavailable','interfaces':[]};
  lastWirelessData=data;
  var list=Array.isArray(data.interfaces)?data.interfaces:[];
  var visible=data.state==='ok'&&list.length>0;
  wirelessCard.hidden=!visible;wirelessCard.setAttribute('aria-hidden',visible?'false':'true');
  if(!visible)return;
  if(wirelessDetail){
   var current=list.filter(function(entry){return entry.ifname===wirelessDetail.ifname;})[0];
   if(current){
    wirelessBack.hidden=false;wirelessHeading.textContent=wirelessDetail.ssid;
    if(current.clients!=null)text(refs.wirelessCount,(current.clients===1?_('%s client','sysdashboard'):_('%s clients','sysdashboard')).format(current.clients));
    renderWirelessDetail();
    return;
   }
   wirelessDetail=null;wirelessDetailRows=null;
  }
  wirelessBack.hidden=true;wirelessHeading.textContent=_('Wireless status','sysdashboard');
  var signature=JSON.stringify(list);if(signature===wirelessSignature)return;wirelessSignature=signature;
  var count=String(list.length);
  text(refs.wirelessCount,_('%s devices','sysdashboard').format(count));
  refs.wirelessList.replaceChildren();
  list.forEach(function(entry){
   var info=entry.info||{},ssid=entry.ssid||entry.ifname||entry.section,mode=wifiModeLabel(entry.mode);
   var band=wifiBandLabel(entry.band),channel=info.channel||entry.channel,htmode=info.htmode||entry.htmode;
   var meta=[mode,band?(band+(channel?' · '+'Ch '+channel:'')):channel?'Ch '+channel:'',htmode].filter(Boolean).join(' · ');
   var security=wifiSecurity(entry),clients=entry.clients;
   var badge=!entry.up?_('Disabled','sysdashboard'):clients!=null?(clients===1?_('%s client','sysdashboard'):_('%s clients','sysdashboard')).format(clients):_('Connected','sysdashboard');
   var badgeNode=clients!=null&&clients>0&&entry.up?E('button',{type:'button',class:'hd-badge hd-badge-action',title:_('Show connected clients','sysdashboard'),'aria-label':_('Show connected clients','sysdashboard'),click:function(){openWirelessDetail(entry);}},badge):E('span',{class:'hd-badge'+(entry.up?'':' hd-down')},badge);
   refs.wirelessList.appendChild(E('div',{class:'hd-wifi'+(entry.up?'':' hd-wifi-off')},[
    E('div',{class:'hd-wifi-text'},[E('span',{class:'hd-wifi-ssid',tabindex:'0',title:ssid+' · '+meta},ssid),E('span',{class:'hd-wifi-meta'},[meta,security].filter(Boolean).join(' · '))]),
    badgeNode
   ]));
  });
 }
 var githubIcon=svg('svg',{viewBox:'0 0 24 24',width:12,height:12,style:'display:block;width:1em;height:1em;flex:none',fill:'currentColor','aria-hidden':'true'});
 githubIcon.appendChild(svg('path',{d:'M12 .297C5.37.297 0 5.67 0 12.297c0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.043-1.61-4.043-1.61-.546-1.387-1.333-1.756-1.333-1.756-1.09-.745.083-.73.083-.73 1.205.084 1.838 1.237 1.838 1.237 1.07 1.835 2.809 1.305 3.495.998.108-.776.418-1.305.762-1.605-2.665-.305-5.467-1.334-5.467-5.93 0-1.31.469-2.381 1.236-3.221-.124-.303-.536-1.524.117-3.176 0 0 1.008-.322 3.301 1.23A11.52 11.52 0 0 1 12 6.097c1.02.005 2.045.138 3.003.405 2.291-1.552 3.297-1.23 3.297-1.23.655 1.652.243 2.873.12 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.621-5.479 5.921.43.372.823 1.102.823 2.222 0 1.606-.015 2.898-.015 3.293 0 .322.216.694.825.576C20.565 22.092 24 17.597 24 12.297c0-6.627-5.373-12-12-12'}));
 var sysdashboardVersion=E('small',{class:'hd-version'},E('a',{href:'https://github.com/Arthur97172/luci-app-sysdashboard',target:'_blank',rel:'noopener noreferrer','aria-label':'GitHub · System Dashboard v'+VERSION},[githubIcon,E('span',{},'System Dashboard v'+VERSION)]));
 function hideThemeFooter(){
  var footer=document.querySelector('footer');
  if(!footer||!footer.querySelector('.footer-content'))return;
  footer.style.display='none';footer.setAttribute('aria-hidden','true');
 }
 var actionModalToken=0;
 function showRouterActionModal(title,message){
  var token=++actionModalToken;
  ui.showModal(title,[E('p',{},message)]);
  // The action modal has no controls; dismiss it if the page does not disconnect.
  setTimeout(function(){
   if(token===actionModalToken)ui.hideModal();
  },15000);
 }
 function showFailure(title,message){
  ++actionModalToken;
  ui.showModal(title,[E('p',{},message),E('div',{class:'right'},[E('button',{class:'cbi-button',click:ui.hideModal},_('Close','sysdashboard'))])]);
 }
 function rebootRouter(){
  showRouterActionModal(_('Reboot router','sysdashboard'),_('The router is rebooting. The page will disconnect shortly.','sysdashboard'));
  rebootRPC().then(function(result){
   if(result!==0)showFailure(_('Reboot failed','sysdashboard'),_('The reboot command failed with code %s.','sysdashboard').format(result));
  },function(error){
   if(error&&/timed out|aborted by browser/i.test(error.message||''))return;
   showFailure(_('Reboot failed','sysdashboard'),(error&&error.message)||String(error));
  });
 }
 function powerOffRouter(){
  showRouterActionModal(_('Power off router','sysdashboard'),_('The router is shutting down. The page will disconnect shortly.','sysdashboard'));
  fs.exec('/sbin/poweroff').then(function(result){
   if(!result||result.code!==0)showFailure(_('Power off failed','sysdashboard'),_('Power off failed with code %s.','sysdashboard').format(result?result.code:'?'));
  },function(error){
   if(error&&/timed out|aborted by browser/i.test(error.message||''))return;
   showFailure(_('Power off failed','sysdashboard'),(error&&error.message)||String(error));
  });
 }
 function confirmAction(title,message,confirmLabel,action){
  ui.showModal(title,[E('p',{},message),E('div',{class:'right'},[
   E('button',{class:'cbi-button',click:ui.hideModal},_('Cancel','sysdashboard')),' ',
   E('button',{class:'cbi-button cbi-button-negative',click:function(){ui.hideModal();action();}},confirmLabel)
  ])]);
 }
 var controlCell=E('div',{class:'hd-control'},[
  E('div',{class:'hd-control-actions'},[
   E('button',{type:'button',class:'hd-control-btn',click:function(){confirmAction(_('Reboot router','sysdashboard'),_('Reboot the router? All network connections will be interrupted.','sysdashboard'),_('Reboot','sysdashboard'),rebootRouter);}},_('Reboot router','sysdashboard')),
   E('button',{type:'button',class:'hd-control-btn hd-control-danger',click:function(){confirmAction(_('Power off router','sysdashboard'),_('Power off the router? The device must be turned on manually afterwards.','sysdashboard'),_('Power off','sysdashboard'),powerOffRouter);}},_('Power off router','sysdashboard'))
  ])
 ]);
 var pageVersion=E('div',{class:'hd-page-version'},[sysdashboardVersion]);
 hideThemeFooter();
 var glance=E('span',{class:'hd-status-glance'});
 var chevron=svg('svg',{viewBox:'0 0 24 24',width:16,height:16,style:'width:16px;height:16px',fill:'none',stroke:'currentColor','stroke-width':1.8,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'});
 chevron.appendChild(svg('path',{d:'m6 9 6 6 6-6'}));
 var hiddenAddresses={},addressCells={};
 function setAddressHidden(key,hidden){
  var cell=addressCells[key];if(!cell)return;
  hiddenAddresses[key]=hidden;
  cell.value.hidden=hidden;cell.mask.hidden=!hidden;
  cell.button.setAttribute('aria-pressed',hidden?'true':'false');
 }
 function addressCell(key,icon,label,value){
  var mask=E('div',{class:'hd-address hd-address-mask',hidden:''},'********');
  var button=E('button',{type:'button',class:'hd-address-toggle',title:_('Show or hide','sysdashboard'),'aria-pressed':'false',click:function(){setAddressHidden(key,!hiddenAddresses[key]);}},[statusIcon(icon),E('span',{class:'hd-label'},label)]);
  var more=E('button',{type:'button',class:'hd-address-more',hidden:'','aria-haspopup':'true','aria-expanded':'false','aria-label':_('More addresses','sysdashboard'),click:function(event){event.preventDefault();event.stopPropagation();toggleAddressMore(key,event.currentTarget);}});
  addressCells[key]={value:value,mask:mask,button:button,more:more};
  return E('div',{},[E('div',{class:'hd-address-heading'},[button,more]),value,mask]);
 }
 var statusDetails=E('details',{class:'hd-status',open:''},[
  E('summary',{class:'hd-status-summary'},[statusIcon('status'),E('span',{class:'hd-status-title'},_('System status','sysdashboard')),glance,E('span',{class:'hd-status-chevron','aria-hidden':'true'},chevron)]),
  E('div',{class:'hd-strip'},[
   E('div',{class:'hd-model'},[statusIcon('model'),E('div',{class:'hd-label'},_('Device model','sysdashboard')),field('model','hd-stat')]),
   E('div',{class:'hd-kernel'},[statusIcon('kernel'),E('div',{class:'hd-label'},_('Kernel version','sysdashboard')),field('kernel','hd-stat')]),
   E('div',{class:'hd-uptime'},[statusIcon('clock'),E('div',{class:'hd-label'},_('System uptime','sysdashboard')),field('uptime','hd-stat')]),
   E('div',{class:'hd-connection'},[
    E('div',{class:'hd-connection-row'},[field('connection','hd-stat'),select]),
    E('div',{class:'hd-connection-totals'},[E('span',{class:'hd-label'},_('Device totals','sysdashboard')),E('span',{class:'hd-transfer-total'},['↑ ',field('sent','','—')]),E('span',{class:'hd-transfer-total'},['↓ ',field('received','','—')])])
   ]),
   E('div',{class:'hd-network-addresses'},[
    addressCell('ipv4','globe','IPv4',field('ipv4','hd-address')),
    addressCell('ipv6','globe','IPv6',field('ipv6','hd-address')),
    addressCell('dns','dns','DNS',field('dns','hd-address')),
    addressCell('wanipv4','globe',_('Public IPv4','sysdashboard'),field('wanipv4','hd-address',_('Loading','sysdashboard')))
   ]),
   controlCell
  ])
 ]);
 var wideStatus=typeof matchMedia==='function'?matchMedia('(min-width: 720px)'):null;
 function syncStatus(){ if(wideStatus)statusDetails.open=wideStatus.matches; }
 if(wideStatus){ if(wideStatus.addEventListener)wideStatus.addEventListener('change',syncStatus); else if(wideStatus.addListener)wideStatus.addListener(syncStatus); }
 syncStatus();
 var portHeading=E('h3',{},_('Physical interfaces','sysdashboard'));
 var portBack=E('button',{type:'button',class:'hd-back',hidden:'',title:_('Back','sysdashboard'),'aria-label':_('Back','sysdashboard'),click:function(){closePortDetail();}},backArrow());
 var SHORTCUT_FILE='/etc/sysdashboard/sysdashboard-shortcuts.json',SHORTCUT_MAX=16,SHORTCUT_COLLAPSED_KEY='sysdashboard.shortcuts.collapsed';
 var GEAR_PATH='M18.37 9.36L20.96 9.93L20.96 14.07L18.37 14.64L19.8 16.88L16.88 19.8L14.64 18.37L14.07 20.96L9.93 20.96L9.36 18.37L7.12 19.8L4.2 16.88L5.63 14.64L3.04 14.07L3.04 9.93L5.63 9.36L4.2 7.12L7.12 4.2L9.36 5.63L9.93 3.04L14.07 3.04L14.64 5.63L16.88 4.2L19.8 7.12Z';
 function toolIcon(paths){
  var icon=svg('svg',{viewBox:'0 0 24 24',width:12,height:12,fill:'none',stroke:'currentColor','stroke-width':2,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'});
  paths.forEach(function(path){icon.appendChild(svg('path',{d:path}));});
  return icon;
 }
 function plusIcon(){return toolIcon(['M12 5v14M5 12h14']);}
 function pencilIcon(){return toolIcon(['M4 20l4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10Z','M13.5 6.5l3 3']);}
 function trashIcon(){return toolIcon(['M4 7h16','M9 7V5h6v2','M6.5 7l1 13h9l1-13','M10 11v5','M14 11v5']);}
 function lockIcon(locked){
  var icon=svg('svg',{viewBox:'0 0 24 24',width:14,height:14,fill:'none',stroke:'currentColor','stroke-width':1.9,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'});
  icon.appendChild(svg('rect',{x:5,y:11,width:14,height:9,rx:2}));
  icon.appendChild(svg('path',{d:locked?'M8.5 11V7.5a3.5 3.5 0 0 1 7 0V11':'M8.5 11V7.5a3.5 3.5 0 0 1 6.7-1.5'}));
  return icon;
 }
 function navIcon(direction){
  var icon=svg('svg',{viewBox:'0 0 24 24',width:14,height:14,fill:'none',stroke:'currentColor','stroke-width':2,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'});
  icon.appendChild(svg('path',{d:direction<0?'M15 6l-6 6 6 6':'M9 6l6 6-6 6'}));
  return icon;
 }
 function shortcutIcon(href){
  var path=String(href||'').toLowerCase();
  var icon=svg('svg',{viewBox:'0 0 24 24',width:20,height:20,fill:'none',stroke:'currentColor','stroke-width':1.7,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'});
  function add(tag,attrs){icon.appendChild(svg(tag,attrs));}
  if(path.indexOf('/sysdashboard')>=0){
   add('path',{d:'M4.5 15.5a7.5 7.5 0 1 1 15 0'});
   add('path',{d:'M12 15.5l3.6-4.4'});
   add('circle',{cx:12,cy:15.5,r:1.1,fill:'currentColor',stroke:'none'});
  }else if(/log/.test(path)){
   add('path',{d:'M8 6h12M8 12h12M8 18h12'});
   add('circle',{cx:4,cy:6,r:1,fill:'currentColor',stroke:'none'});
   add('circle',{cx:4,cy:12,r:1,fill:'currentColor',stroke:'none'});
   add('circle',{cx:4,cy:18,r:1,fill:'currentColor',stroke:'none'});
  }else if(/firewall|nftables/.test(path)){
   add('path',{d:'M12 3 4 6v6c0 4 4 7 8 9 4-2 8-5 8-9V6Z'});
  }else if(/wireless|wifi/.test(path)){
   add('path',{d:'M3.2 8.8a14.5 14.5 0 0 1 17.6 0'});
   add('path',{d:'M6.2 12.4a9.6 9.6 0 0 1 11.6 0'});
   add('path',{d:'M9.1 16a5 5 0 0 1 5.8 0'});
   add('circle',{cx:12,cy:19.1,r:1.2,fill:'currentColor',stroke:'none'});
  }else if(/dns/.test(path)){
   add('rect',{x:4,y:4,width:16,height:7,rx:1.5});
   add('rect',{x:4,y:13,width:16,height:7,rx:1.5});
   add('path',{d:'M7.5 7.5h.01M7.5 16.5h.01'});
  }else if(/terminal|ttyd/.test(path)){
   add('rect',{x:3.5,y:4.5,width:17,height:15,rx:2});
   add('path',{d:'M7.5 9.5 10.5 12.5 7.5 15.5'});
   add('path',{d:'M13 15.5h4'});
  }else if(/package|plugin/.test(path)){
   add('path',{d:'M12 3 20 7.5v9L12 21 4 16.5v-9Z'});
   add('path',{d:'M4 7.5l8 4.5 8-4.5'});
   add('path',{d:'M12 12v9'});
  }else if(/\/status/.test(path)){
   add('path',{d:'M3 12h4l2.5-6 4 12 2.5-6H21'});
  }else if(/\/network/.test(path)){
   add('circle',{cx:12,cy:12,r:9});
   add('ellipse',{cx:12,cy:12,rx:4,ry:9});
   add('path',{d:'M3 12h18M5 7h14M5 17h14'});
  }else if(/\/system/.test(path)){
   add('path',{d:GEAR_PATH});
   add('circle',{cx:12,cy:12,r:3.1});
  }else{
   add('path',{d:'M9 3v4M15 3v4'});
   add('path',{d:'M6.5 7h11v3.5a5.5 5.5 0 0 1-11 0Z'});
   add('path',{d:'M12 16v5'});
  }
  return icon;
 }
 var shortcutState={items:[],locked:false,loaded:false};
 var shortcutsCount=E('span',{class:'hd-label'});
 var shortcutsList=E('div',{class:'hd-shortcut-list'});
 var shortcutNavRaf=0;
 function shortcutNav(direction){
  var label=direction<0?_('Scroll left','sysdashboard'):_('Scroll right','sysdashboard');
  var button=E('button',{type:'button',class:'hd-shortcut-nav '+(direction<0?'hd-shortcut-prev':'hd-shortcut-next'),title:label,'aria-label':label,click:function(){shortcutsList.scrollBy({left:direction*Math.max(120,Math.round(shortcutsList.clientWidth*0.8)),behavior:'smooth'});}},[navIcon(direction)]);
  button.hidden=true;
  return button;
 }
 var shortcutsPrev=shortcutNav(-1),shortcutsNext=shortcutNav(1);
 var shortcutsScroller=E('div',{class:'hd-shortcut-scroll'},[shortcutsPrev,shortcutsList,shortcutsNext]);
 var shortcutsBody=E('div',{class:'hd-shortcuts-body'},[shortcutsScroller]);
 function updateShortcutNavButtons(){
  if(shortcutsPrev.hidden)return;
  var max=shortcutsList.scrollWidth-shortcutsList.clientWidth;
  shortcutsPrev.disabled=shortcutsList.scrollLeft<=1;
  shortcutsNext.disabled=shortcutsList.scrollLeft>=max-1;
 }
 function updateShortcutNav(){
  var extra=shortcutsPrev.hidden?0:shortcutsPrev.offsetWidth+shortcutsNext.offsetWidth+12;
  var over=!shortcutsBody.hidden&&shortcutsList.scrollWidth>shortcutsList.clientWidth+extra+1;
  shortcutsPrev.hidden=!over;
  shortcutsNext.hidden=!over;
  if(!over)shortcutsList.scrollLeft=0;
  updateShortcutNavButtons();
 }
 function scheduleShortcutNav(){
  if(shortcutNavRaf)return;
  shortcutNavRaf=requestAnimationFrame(function(){shortcutNavRaf=0;updateShortcutNav();});
 }
 shortcutsList.addEventListener('scroll',updateShortcutNavButtons);
 window.addEventListener('resize',scheduleShortcutNav);
 var shortcutsCollapsed=false;
 try{
  var collapsedValue=localStorage.getItem(SHORTCUT_COLLAPSED_KEY);
  shortcutsCollapsed=collapsedValue==='1';
 }catch(e){}
 var shortcutsChevron=svg('svg',{viewBox:'0 0 24 24',width:14,height:14,fill:'none',stroke:'currentColor','stroke-width':1.8,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'});
 shortcutsChevron.appendChild(svg('path',{d:'m6 9 6 6 6-6'}));
 var shortcutsToggle=E('button',{type:'button',class:'hd-shortcuts-toggle',title:_('Show or hide','sysdashboard'),click:function(){setShortcutsCollapsed(!shortcutsCollapsed);}},[shortcutsChevron]);
 var shortcutsAdd=E('button',{type:'button',class:'hd-shortcuts-add',click:function(){openShortcutPicker(null);}},[plusIcon(),E('span',{},_('Add shortcut','sysdashboard'))]);
 var shortcutsLock=E('button',{type:'button',class:'hd-shortcuts-lock',title:_('Lock shortcuts','sysdashboard'),'aria-label':_('Lock shortcuts','sysdashboard'),'aria-pressed':'false',click:function(){setShortcutsLocked(!shortcutState.locked);}},[lockIcon(false)]);
 var shortcutsCard=E('section',{class:'hd-card hd-shortcuts-card'},[
  E('div',{class:'hd-card-head hd-shortcuts-head'},[
   E('div',{class:'hd-card-title'},[E('span',{class:'hd-icon hd-icon-shortcuts'},shortcutIcon('/cgi-bin/luci/admin/services/')),E('h3',{},_('Plugin shortcuts','sysdashboard')),shortcutsCount]),
   E('div',{class:'hd-shortcuts-actions'},[shortcutsAdd,shortcutsLock,shortcutsToggle])
  ]),
  shortcutsBody
 ]);
 function setShortcutsCollapsed(collapsed){
  shortcutsCollapsed=!!collapsed;
  shortcutsBody.hidden=shortcutsCollapsed;
  shortcutsCard.classList.toggle('is-collapsed',shortcutsCollapsed);
  shortcutsToggle.setAttribute('aria-expanded',shortcutsCollapsed?'false':'true');
  try{localStorage.setItem(SHORTCUT_COLLAPSED_KEY,shortcutsCollapsed?'1':'0');}catch(e){}
  if(!shortcutsCollapsed)scheduleShortcutNav();
 }
 function renderLockState(){
  shortcutsLock.replaceChildren(lockIcon(shortcutState.locked));
  shortcutsLock.classList.toggle('is-locked',shortcutState.locked);
  shortcutsLock.setAttribute('aria-pressed',shortcutState.locked?'true':'false');
  var label=shortcutState.locked?_('Unlock shortcuts','sysdashboard'):_('Lock shortcuts','sysdashboard');
  shortcutsLock.title=label;
  shortcutsLock.setAttribute('aria-label',label);
 }
 function setShortcutsLocked(locked){
  locked=!!locked;
  if(locked===shortcutState.locked)return;
  var previous=shortcutState.locked;
  shortcutState.locked=locked;
  renderLockState();
  renderShortcuts();
  saveShortcuts().catch(function(){
   shortcutState.locked=previous;
   renderLockState();
   renderShortcuts();
   ui.addNotification(null,E('p',{},_('Failed to save shortcuts.','sysdashboard')),'error');
  });
 }
 function normalizeShortcuts(data){
  var raw=data&&Array.isArray(data.shortcuts)?data.shortcuts:[],out=[],seen={};
  raw.forEach(function(item){
   if(!item||typeof item.href!=='string'||!/^\/cgi-bin\/luci\/[A-Za-z0-9_.\/-]+$/.test(item.href)||item.href.indexOf('..')>=0)return;
   if(seen[item.href]||out.length>=SHORTCUT_MAX)return;
   var label=typeof item.label==='string'?item.label.replace(/\s+/g,' ').trim():'';
   if(!label)label=item.href.replace(/\/$/,'').split('/').pop()||item.href;
   seen[item.href]=true;out.push({href:item.href,label:label.slice(0,60)});
  });
  return out;
 }
 function saveShortcuts(){
  return fs.write(SHORTCUT_FILE,JSON.stringify({shortcuts:shortcutState.items,locked:shortcutState.locked},null,2)+'\n',420);
 }
 function renderShortcuts(){
  shortcutsList.replaceChildren();
  var items=shortcutState.items;
  text(shortcutsCount,items.length+'/'+SHORTCUT_MAX);
  shortcutsAdd.disabled=shortcutState.locked||items.length>=SHORTCUT_MAX;
  if(!shortcutState.loaded)return;
  if(!items.length){
   shortcutsList.appendChild(E('div',{class:'hd-shortcut-empty'},_('No shortcuts yet. Add an installed LuCI plugin for one-click access.','sysdashboard')));
   scheduleShortcutNav();
   return;
  }
  items.forEach(function(item,index){shortcutsList.appendChild(shortcutTile(item,index));});
  if(!shortcutState.locked&&items.length<SHORTCUT_MAX)shortcutsList.appendChild(shortcutAddTile());
  scheduleShortcutNav();
 }
 function shortcutTile(item,index){
  var tile=E('button',{type:'button',class:'hd-shortcut-tile',title:item.label,'aria-label':_('Open %s','sysdashboard').format(item.label),click:function(){location.href=item.href;}},[
   E('span',{class:'hd-shortcut-icon'},shortcutIcon(item.href)),
   E('span',{class:'hd-shortcut-label'},item.label)
  ]);
  var children=[tile];
  if(!shortcutState.locked)children.push(E('div',{class:'hd-shortcut-tools'},[
   E('button',{type:'button',class:'hd-shortcut-tool',title:_('Replace %s','sysdashboard').format(item.label),'aria-label':_('Replace %s','sysdashboard').format(item.label),click:function(event){event.stopPropagation();openShortcutPicker(index);}},pencilIcon()),
   E('button',{type:'button',class:'hd-shortcut-tool hd-shortcut-remove',title:_('Delete %s','sysdashboard').format(item.label),'aria-label':_('Delete %s','sysdashboard').format(item.label),click:function(event){event.stopPropagation();applyShortcuts(shortcutState.items.filter(function(_,i){return i!==index;}));}},trashIcon())
  ]));
  return E('div',{class:'hd-shortcut'},children);
 }
 function shortcutAddTile(){
  return E('button',{type:'button',class:'hd-shortcut-add',click:function(){openShortcutPicker(null);}},[
   E('span',{class:'hd-shortcut-icon'},plusIcon()),
   E('span',{class:'hd-shortcut-label'},_('Add shortcut','sysdashboard'))
  ]);
 }
 function applyShortcuts(next){
  if(shortcutState.locked)return;
  var previous=shortcutState.items.slice();
  shortcutState.items=next;renderShortcuts();
  saveShortcuts().catch(function(){
   shortcutState.items=previous;renderShortcuts();
   ui.addNotification(null,E('p',{},_('Failed to save shortcuts.','sysdashboard')),'error');
  });
 }
 function installedPlugins(){
  var root=document.getElementById('mainmenu')||document;
  var links=[].slice.call(root.querySelectorAll('a[href*="/cgi-bin/luci/"]')),seen={},out=[];
  links.forEach(function(anchor){
   var href=anchor.getAttribute('href')||'';
   if(!/^\/cgi-bin\/luci\/[A-Za-z0-9_.\/-]+$/.test(href)||href.indexOf('..')>=0)return;
   if(href==='/cgi-bin/luci/admin'||href==='/cgi-bin/luci/admin/sysdashboard'||/\/(logout|reboot|poweroff)$/.test(href))return;
   if(seen[href])return;
   var label=(anchor.textContent||'').replace(/\s+/g,' ').trim();
   if(!label)return;
   seen[href]=true;out.push({href:href,label:label});
  });
  return out;
 }
 function openShortcutPicker(replaceIndex){
  if(shortcutState.locked)return;
  var plugins=installedPlugins(),used={};
  shortcutState.items.forEach(function(item,index){if(index!==replaceIndex)used[item.href]=true;});
  var search=E('input',{type:'text',class:'cbi-input-text hd-plugin-search',placeholder:_('Search plugins','sysdashboard'),'aria-label':_('Search plugins','sysdashboard')});
  var list=E('div',{class:'hd-plugin-list'});
  function choose(plugin){
   var next=shortcutState.items.slice();
   if(replaceIndex==null){if(next.length>=SHORTCUT_MAX)return;next.push(plugin);}
   else next[replaceIndex]=plugin;
   ui.hideModal();
   applyShortcuts(next);
  }
  function renderList(){
   var query=(search.value||'').trim().toLowerCase(),shown=0;
   list.replaceChildren();
   plugins.forEach(function(plugin){
    if(query&&plugin.label.toLowerCase().indexOf(query)<0&&plugin.href.toLowerCase().indexOf(query)<0)return;
    var added=!!used[plugin.href];
    shown++;
    var row=E('button',{type:'button',class:'hd-plugin'+(added?' hd-plugin-used':''),click:function(){if(!added)choose(plugin);}},[
     E('span',{class:'hd-plugin-icon'},shortcutIcon(plugin.href)),
     E('span',{class:'hd-plugin-text'},[E('span',{class:'hd-plugin-label'},plugin.label),E('span',{class:'hd-plugin-path'},plugin.href.replace('/cgi-bin/luci/',''))]),
     added?E('span',{class:'hd-plugin-badge'},_('Added','sysdashboard')):''
    ]);
    if(added)row.disabled=true;
    list.appendChild(row);
   });
   if(!shown)list.appendChild(E('div',{class:'hd-plugin-empty'},_('No matching plugins','sysdashboard')));
  }
  search.addEventListener('input',renderList);
  ui.showModal(replaceIndex==null?_('Add shortcut','sysdashboard'):_('Replace shortcut','sysdashboard'),[
   search,list,
   E('div',{class:'right'},[E('button',{class:'cbi-button',click:ui.hideModal},_('Cancel','sysdashboard'))])
  ]);
  renderList();
  setTimeout(function(){try{search.focus();}catch(e){}},0);
 }
 function loadShortcuts(){
  L.resolveDefault(fs.read(SHORTCUT_FILE),'').then(function(raw){
   var data={};try{data=JSON.parse(raw||'{}');}catch(e){data={};}
   shortcutState.items=normalizeShortcuts(data);
   shortcutState.locked=!!data.locked;
  }).then(function(){
   shortcutState.loaded=true;renderLockState();renderShortcuts();
  });
 }
 setShortcutsCollapsed(shortcutsCollapsed);
 renderLockState();
 renderShortcuts();
 loadShortcuts();

 var root=E('div',{class:'hd'},[
 E('section',{class:'hd-card hd-status-card'},[statusDetails]),
 E('div',{class:'hd-grid hd-vitals'},[tile('cpu',_('CPU usage','sysdashboard'),'cpu'),tile('mem',_('Memory usage','sysdashboard'),'mem'),tile('connections',_('Connections','sysdashboard'),'connections'),diskCard('disk',true),diskCard('extra0',false)]),
 E('div',{class:'hd-grid hd-middle'},[
 E('section',{class:'hd-card hd-flow-card'},[
  E('div',{class:'hd-card-head'},[
   E('div',{class:'hd-flow-heading'},[E('h3',{},_('Network traffic','sysdashboard')),rangeControl]),
   E('div',{class:'hd-flow-summary'},[
    E('div',{class:'hd-legend'},[E('span',{class:'hd-gray'},['↑ '+_('Up','sysdashboard')+' ',field('upLegend','','—')]),E('span',{class:'hd-blue'},['↓ '+_('Down','sysdashboard')+' ',field('downLegend','','—')])])])
  ]),big,E('div',{class:'hd-axis'},[field('start','',_('Sampling started','sysdashboard')),field('end','',_('Now','sysdashboard'))])]),
 E('div',{class:'hd-side-cards'},[
  E('section',{class:'hd-card hd-ports-card'},[E('div',{class:'hd-card-head'},[E('div',{class:'hd-card-title'},[portBack,metricIcon('ports'),portHeading]),field('portCount','hd-label')]),field('ports','hd-ports',_('Loading ports','sysdashboard'))]),
  wirelessCard
 ]),dockerCard]),
 shortcutsCard,
 pageVersion,
 ]);
 root.appendChild(copyNotice);root.appendChild(addressMoreMenu);
 var style=E('link',{rel:'stylesheet',href:L.resource('sysdashboard/sysdashboard.css')+'?v='+encodeURIComponent(VERSION)});root.prepend(style);
 function update(d){
 updateDocker(d[11]);updateWireless(d[13]);refreshWirelessDetail();
 latest=d;syncSelection(d[0],d[1]);var devices=d[0],ifs=d[1],info=d[2],dev=devices[selected],now=Date.now();
 var traffic=d[10],flowNow=traffic&&traffic.now||now;
 var rawFlow=traffic&&traffic.device===selected&&Array.isArray(traffic.samples)?traffic.samples:[];
 flow=trafficWindow?rawFlow.filter(function(s){return s.t>=flowNow-trafficWindow;}):rawFlow.slice();
 chartSpan=trafficWindow||Math.max(TRAFFIC_WINDOW_MS,rawFlow.length?flowNow-rawFlow[0].t:TRAFFIC_WINDOW_MS);
 var live=rawFlow.length&&flowNow-rawFlow[rawFlow.length-1].t<=10000?rawFlow[rawFlow.length-1]:{};
 history=traffic&&Array.isArray(traffic.vitals)?traffic.vitals.filter(function(s){return s.t>=flowNow-WINDOW_MS;}):[];
 var sample=history.length&&flowNow-history[history.length-1].t<=10000?history[history.length-1]:{};
 var mem={total:sample.memoryTotal},sensor=Number.isFinite(sample.temperature)?{value:sample.temperature}:null;
 updateCpuMeter(sample);
 updateMemoryMeter(sample);

 var vitals=root.querySelector('.hd-vitals');
 if(sensor){
  if(temperatureCard.parentNode!==vitals){vitals.prepend(temperatureCard);}
 }else if(temperatureCard.parentNode===vitals){temperatureCard.remove();}

 ['cpu','mem'].forEach(function(k){var known=history.some(function(s){return Number.isFinite(s[k]);});text(refs[k],sample[k]==null?'—':sample[k].toFixed(1)+' %');text(refs[k+'Mean'],_('Avg %s','sysdashboard').format(known?mean(history,k).toFixed(1)+' %':'—'));text(refs[k+'Peak'],_('Peak %s','sysdashboard').format(known?max(history,k).toFixed(1)+' %':'—'));});
 if(sensor){
  text(refs.temperature,sensor.value.toFixed(1)+' °C');
  updateTemperatureMeter(sensor.value);
  text(refs.temperatureMean,_('Avg %s','sysdashboard').format(mean(history,'temperature').toFixed(1)+' °C'));
  var readings=history.map(function(s){return s.temperature;}).filter(function(v){return v!=null;});
  text(refs.temperaturePeak,_('Peak %s','sysdashboard').format(Math.max.apply(null,readings).toFixed(1)+' °C'));
 }
 var count=sample.connections,limit=sample.connectionMax;
 text(refs.connections,num(count));
 updateConnectionsMeter(count,limit);
 var knownConnections=history.some(function(s){return s.connections!=null;});
 text(refs.connectionsMean,_('Avg %s','sysdashboard').format(knownConnections?num(Math.round(mean(history,'connections'))):'—'));
 text(refs.connectionsPeak,_('Peak %s','sysdashboard').format(knownConnections?num(max(history,'connections')):'—'));
 var disk=info.root||{};updateDisk('disk',{total:disk.total*1024,used:disk.used*1024,free:disk.free*1024},_('Root filesystem /','sysdashboard'));
 updateExtraDisks(d[6]);
 vitals.style.setProperty('--hd-card-count',Array.from(vitals.children).filter(function(card){return !card.hidden;}).length);
 text(refs.memDetail,bytes(mem.total*(sample.mem||0)/100)+' / '+bytes(mem.total));
 ['down','up'].forEach(function(k){text(refs[k+'Legend'],live[k]==null?'—':rate(live[k]));});
 drawFlow=visualTraffic(flow);
 var scale=plot(canvas,drawFlow,['up','down'],['var(--hd-secondary)','var(--hd-blue)'],'hd-main',false,chartSpan);if(!flow.some(function(s){return s.up!=null;}))canvas.appendChild(E('div',{class:'hd-chart-empty'},!traffic?_('Traffic sampling service unavailable','sysdashboard'):dev?_('Waiting for traffic samples…','sysdashboard'):_('Selected device unavailable','sysdashboard')));
 yaxis.replaceChildren();for(var level=0;level<=scale.ticks;level++)yaxis.appendChild(E('span',{style:'top:'+((10+level*165/scale.ticks)/180*100)+'%'},Number((scale.step*(scale.ticks-level)).toPrecision(12))+' '+scale.unit));
 markTrafficPeak(canvas,drawFlow,scale.ceiling,chartSpan);hoverCeiling=scale.ceiling;renderHover();text(refs.start,clock((flow.length?flow[flow.length-1].t:flowNow)-chartSpan));text(refs.end,clock(flow.length?flow[flow.length-1].t:flowNow));text(refs.sent,bytes(dev&&dev.stats&&dev.stats.tx_bytes));text(refs.received,bytes(dev&&dev.stats&&dev.stats.rx_bytes));
 var names=sortPorts(d[9]||[],devices,ifs);
 updatePorts(names,devices,ifs,d[12]);

 var networks=deviceNetworks(selected,devices,ifs),related=ifs.filter(function(i){return networks.includes(i.interface);});var dns=[];related.forEach(function(i){dns=dns.concat(i['dns-server']||[]);});dns=dns.filter(Boolean);var dnsLabel='';if(!dns.length){dns=d[5].split('\n').filter(function(l){return /^\s*nameserver\s/.test(l);}).map(function(l){return l.trim().split(/\s+/)[1];}).filter(Boolean);dnsLabel=dns.length?_('(system resolver)','sysdashboard'):'';}
 updateAddresses('ipv4',dev,deviceAddresses(selected,devices,ifs,4));updateAddresses('ipv6',dev,deviceAddresses(selected,devices,ifs,6));updateDns(Array.from(new Set(dns)),dnsLabel);renderPublicIPv4();
 var sec=info.uptime||0,uptimeText=sec>=86400?_('%sd %sh %sm','sysdashboard').format(Math.floor(sec/86400),Math.floor(sec%86400/3600),Math.floor(sec%3600/60)):_('%sh %sm','sysdashboard').format(Math.floor(sec/3600),Math.floor(sec%3600/60));
 text(refs.uptime,uptimeText);var board=d[3]||{},model=typeof board.model==='string'?board.model.replace(/\s*\([^)]*\)\s*$/,'').trim():'';text(refs.model,model||_('Unavailable','sysdashboard'));refs.model.title=board.model||model;var kernel=typeof board.kernel==='string'?board.kernel.trim():'';text(refs.kernel,kernel||_('Unavailable','sysdashboard'));var state=connectionState(dev);text(refs.connection,state.label);refs.connection.className='hd-stat hd-connection-status hd-status-'+state.kind;text(glance,state.label);
 }
 select.addEventListener('change',function(){choice=select.value;try{if(choice)localStorage.setItem('sysdashboard.device',choice);else localStorage.removeItem('sysdashboard.device');}catch(e){}hideHover();update(latest);loadTraffic(latest,choice,trafficWindow).then(update);});
 big.addEventListener('pointermove',function(e){
  var box=canvas.getBoundingClientRect();
  if(!flow.length||e.clientX<box.left||e.clientX>box.right){hideHover();return;}
  var target=flow[flow.length-1].t-chartSpan+(e.clientX-box.left)/box.width*chartSpan;
  var sample=flow.reduce(function(a,b){return Math.abs(b.t-target)<Math.abs(a.t-target)?b:a;});
  if(Math.abs(sample.t-target)>3000){hideHover();return;}
  hoverTime=sample.t;renderHover();
 });
 big.addEventListener('pointerleave',hideHover);

 update(data);
 poll.add(function(){var diskRequest=Date.now()-storageFetched>=15000?L.resolveDefault(loadStorage(),null).then(function(disks){storageFetched=Date.now();return disks;}):Promise.resolve(latest[6]);return Promise.all([devicesRPC(),interfacesRPC(),infoRPC(),Promise.resolve(latest[3]),Promise.resolve(''),L.resolveDefault(fs.read('/etc/resolv.conf'),''),diskRequest,Promise.resolve({}),Promise.resolve(null),loadPorts()]).then(function(data){return loadTraffic(data,choice,trafficWindow);}).then(update).catch(function(){text(refs.upLegend,'—');text(refs.downLegend,'—');});},2);
 return root;
 }
});
