'use strict';
'require view';
'require rpc';
'require ui';
'require poll';

const call = (method, args) => rpc.declare({object:'easynet',method:method,params:args || [],expect:{'':{}}});
const getCfg=call('get'), getLive=call('status'), validate=call('validate',['config']), applyCfg=call('apply',['config']), undo=call('rollback');
/* QRCode.js (c) 2012 davidshimjs, MIT. See LICENSE.QRCode. */
function renderQR(zone,data){var QRCode;!function(){function t(t){this.mode=r.MODE_8BIT_BYTE,this.data=t,this.parsedData=[];for(var e=0,o=this.data.length;e<o;e++){var i=[],n=this.data.charCodeAt(e);n>65536?(i[0]=240|(1835008&n)>>>18,i[1]=128|(258048&n)>>>12,i[2]=128|(4032&n)>>>6,i[3]=128|63&n):n>2048?(i[0]=224|(61440&n)>>>12,i[1]=128|(4032&n)>>>6,i[2]=128|63&n):n>128?(i[0]=192|(1984&n)>>>6,i[1]=128|63&n):i[0]=n,this.parsedData.push(i)}this.parsedData=Array.prototype.concat.apply([],this.parsedData),this.parsedData.length!=this.data.length&&(this.parsedData.unshift(191),this.parsedData.unshift(187),this.parsedData.unshift(239))}function e(t,e){this.typeNumber=t,this.errorCorrectLevel=e,this.modules=null,this.moduleCount=0,this.dataCache=null,this.dataList=[]}t.prototype={getLength:function(t){return this.parsedData.length},write:function(t){for(var e=0,r=this.parsedData.length;e<r;e++)t.put(this.parsedData[e],8)}},e.prototype={addData:function(e){var r=new t(e);this.dataList.push(r),this.dataCache=null},isDark:function(t,e){if(t<0||this.moduleCount<=t||e<0||this.moduleCount<=e)throw new Error(t+","+e);return this.modules[t][e]},getModuleCount:function(){return this.moduleCount},make:function(){this.makeImpl(!1,this.getBestMaskPattern())},makeImpl:function(t,r){this.moduleCount=4*this.typeNumber+17,this.modules=new Array(this.moduleCount);for(var o=0;o<this.moduleCount;o++){this.modules[o]=new Array(this.moduleCount);for(var i=0;i<this.moduleCount;i++)this.modules[o][i]=null}this.setupPositionProbePattern(0,0),this.setupPositionProbePattern(this.moduleCount-7,0),this.setupPositionProbePattern(0,this.moduleCount-7),this.setupPositionAdjustPattern(),this.setupTimingPattern(),this.setupTypeInfo(t,r),this.typeNumber>=7&&this.setupTypeNumber(t),null==this.dataCache&&(this.dataCache=e.createData(this.typeNumber,this.errorCorrectLevel,this.dataList)),this.mapData(this.dataCache,r)},setupPositionProbePattern:function(t,e){for(var r=-1;r<=7;r++)if(!(t+r<=-1||this.moduleCount<=t+r))for(var o=-1;o<=7;o++)e+o<=-1||this.moduleCount<=e+o||(this.modules[t+r][e+o]=0<=r&&r<=6&&(0==o||6==o)||0<=o&&o<=6&&(0==r||6==r)||2<=r&&r<=4&&2<=o&&o<=4)},getBestMaskPattern:function(){for(var t=0,e=0,r=0;r<8;r++){this.makeImpl(!0,r);var o=g.getLostPoint(this);(0==r||t>o)&&(t=o,e=r)}return e},createMovieClip:function(t,e,r){var o=t.createEmptyMovieClip(e,r);this.make();for(var i=0;i<this.modules.length;i++)for(var n=1*i,a=0;a<this.modules[i].length;a++){var s=1*a;this.modules[i][a]&&(o.beginFill(0,100),o.moveTo(s,n),o.lineTo(s+1,n),o.lineTo(s+1,n+1),o.lineTo(s,n+1),o.endFill())}return o},setupTimingPattern:function(){for(var t=8;t<this.moduleCount-8;t++)null==this.modules[t][6]&&(this.modules[t][6]=t%2==0);for(var e=8;e<this.moduleCount-8;e++)null==this.modules[6][e]&&(this.modules[6][e]=e%2==0)},setupPositionAdjustPattern:function(){for(var t=g.getPatternPosition(this.typeNumber),e=0;e<t.length;e++)for(var r=0;r<t.length;r++){var o=t[e],i=t[r];if(null==this.modules[o][i])for(var n=-2;n<=2;n++)for(var a=-2;a<=2;a++)this.modules[o+n][i+a]=-2==n||2==n||-2==a||2==a||0==n&&0==a}},setupTypeNumber:function(t){for(var e=g.getBCHTypeNumber(this.typeNumber),r=0;r<18;r++){var o=!t&&1==(e>>r&1);this.modules[Math.floor(r/3)][r%3+this.moduleCount-8-3]=o}for(r=0;r<18;r++){o=!t&&1==(e>>r&1);this.modules[r%3+this.moduleCount-8-3][Math.floor(r/3)]=o}},setupTypeInfo:function(t,e){for(var r=this.errorCorrectLevel<<3|e,o=g.getBCHTypeInfo(r),i=0;i<15;i++){var n=!t&&1==(o>>i&1);i<6?this.modules[i][8]=n:i<8?this.modules[i+1][8]=n:this.modules[this.moduleCount-15+i][8]=n}for(i=0;i<15;i++){n=!t&&1==(o>>i&1);i<8?this.modules[8][this.moduleCount-i-1]=n:i<9?this.modules[8][15-i-1+1]=n:this.modules[8][15-i-1]=n}this.modules[this.moduleCount-8][8]=!t},mapData:function(t,e){for(var r=-1,o=this.moduleCount-1,i=7,n=0,a=this.moduleCount-1;a>0;a-=2)for(6==a&&a--;;){for(var s=0;s<2;s++)if(null==this.modules[o][a-s]){var h=!1;n<t.length&&(h=1==(t[n]>>>i&1)),g.getMask(e,o,a-s)&&(h=!h),this.modules[o][a-s]=h,-1==--i&&(n++,i=7)}if((o+=r)<0||this.moduleCount<=o){o-=r,r=-r;break}}}},e.PAD0=236,e.PAD1=17,e.createData=function(t,r,o){for(var i=m.getRSBlocks(t,r),n=new _,a=0;a<o.length;a++){var s=o[a];n.put(s.mode,4),n.put(s.getLength(),g.getLengthInBits(s.mode,t)),s.write(n)}var h=0;for(a=0;a<i.length;a++)h+=i[a].dataCount;if(n.getLengthInBits()>8*h)throw new Error("code length overflow. ("+n.getLengthInBits()+">"+8*h+")");for(n.getLengthInBits()+4<=8*h&&n.put(0,4);n.getLengthInBits()%8!=0;)n.putBit(!1);for(;!(n.getLengthInBits()>=8*h||(n.put(e.PAD0,8),n.getLengthInBits()>=8*h));)n.put(e.PAD1,8);return e.createBytes(n,i)},e.createBytes=function(t,e){for(var r=0,o=0,i=0,n=new Array(e.length),a=new Array(e.length),s=0;s<e.length;s++){var h=e[s].dataCount,l=e[s].totalCount-h;o=Math.max(o,h),i=Math.max(i,l),n[s]=new Array(h);for(var u=0;u<n[s].length;u++)n[s][u]=255&t.buffer[u+r];r+=h;var f=g.getErrorCorrectPolynomial(l),d=new p(n[s],f.getLength()-1).mod(f);a[s]=new Array(f.getLength()-1);for(u=0;u<a[s].length;u++){var c=u+d.getLength()-a[s].length;a[s][u]=c>=0?d.get(c):0}}var m=0;for(u=0;u<e.length;u++)m+=e[u].totalCount;var _=new Array(m),v=0;for(u=0;u<o;u++)for(s=0;s<e.length;s++)u<n[s].length&&(_[v++]=n[s][u]);for(u=0;u<i;u++)for(s=0;s<e.length;s++)u<a[s].length&&(_[v++]=a[s][u]);return _};for(var r={MODE_NUMBER:1,MODE_ALPHA_NUM:2,MODE_8BIT_BYTE:4,MODE_KANJI:8},o={L:1,M:0,Q:3,H:2},i=0,n=1,a=2,s=3,h=4,l=5,u=6,f=7,g={PATTERN_POSITION_TABLE:[[],[6,18],[6,22],[6,26],[6,30],[6,34],[6,22,38],[6,24,42],[6,26,46],[6,28,50],[6,30,54],[6,32,58],[6,34,62],[6,26,46,66],[6,26,48,70],[6,26,50,74],[6,30,54,78],[6,30,56,82],[6,30,58,86],[6,34,62,90],[6,28,50,72,94],[6,26,50,74,98],[6,30,54,78,102],[6,28,54,80,106],[6,32,58,84,110],[6,30,58,86,114],[6,34,62,90,118],[6,26,50,74,98,122],[6,30,54,78,102,126],[6,26,52,78,104,130],[6,30,56,82,108,134],[6,34,60,86,112,138],[6,30,58,86,114,142],[6,34,62,90,118,146],[6,30,54,78,102,126,150],[6,24,50,76,102,128,154],[6,28,54,80,106,132,158],[6,32,58,84,110,136,162],[6,26,54,82,110,138,166],[6,30,58,86,114,142,170]],G15:1335,G18:7973,G15_MASK:21522,getBCHTypeInfo:function(t){for(var e=t<<10;g.getBCHDigit(e)-g.getBCHDigit(g.G15)>=0;)e^=g.G15<<g.getBCHDigit(e)-g.getBCHDigit(g.G15);return(t<<10|e)^g.G15_MASK},getBCHTypeNumber:function(t){for(var e=t<<12;g.getBCHDigit(e)-g.getBCHDigit(g.G18)>=0;)e^=g.G18<<g.getBCHDigit(e)-g.getBCHDigit(g.G18);return t<<12|e},getBCHDigit:function(t){for(var e=0;0!=t;)e++,t>>>=1;return e},getPatternPosition:function(t){return g.PATTERN_POSITION_TABLE[t-1]},getMask:function(t,e,r){switch(t){case i:return(e+r)%2==0;case n:return e%2==0;case a:return r%3==0;case s:return(e+r)%3==0;case h:return(Math.floor(e/2)+Math.floor(r/3))%2==0;case l:return e*r%2+e*r%3==0;case u:return(e*r%2+e*r%3)%2==0;case f:return(e*r%3+(e+r)%2)%2==0;default:throw new Error("bad maskPattern:"+t)}},getErrorCorrectPolynomial:function(t){for(var e=new p([1],0),r=0;r<t;r++)e=e.multiply(new p([1,d.gexp(r)],0));return e},getLengthInBits:function(t,e){if(1<=e&&e<10)switch(t){case r.MODE_NUMBER:return 10;case r.MODE_ALPHA_NUM:return 9;case r.MODE_8BIT_BYTE:case r.MODE_KANJI:return 8;default:throw new Error("mode:"+t)}else if(e<27)switch(t){case r.MODE_NUMBER:return 12;case r.MODE_ALPHA_NUM:return 11;case r.MODE_8BIT_BYTE:return 16;case r.MODE_KANJI:return 10;default:throw new Error("mode:"+t)}else{if(!(e<41))throw new Error("type:"+e);switch(t){case r.MODE_NUMBER:return 14;case r.MODE_ALPHA_NUM:return 13;case r.MODE_8BIT_BYTE:return 16;case r.MODE_KANJI:return 12;default:throw new Error("mode:"+t)}}},getLostPoint:function(t){for(var e=t.getModuleCount(),r=0,o=0;o<e;o++)for(var i=0;i<e;i++){for(var n=0,a=t.isDark(o,i),s=-1;s<=1;s++)if(!(o+s<0||e<=o+s))for(var h=-1;h<=1;h++)i+h<0||e<=i+h||0==s&&0==h||a==t.isDark(o+s,i+h)&&n++;n>5&&(r+=3+n-5)}for(o=0;o<e-1;o++)for(i=0;i<e-1;i++){var l=0;t.isDark(o,i)&&l++,t.isDark(o+1,i)&&l++,t.isDark(o,i+1)&&l++,t.isDark(o+1,i+1)&&l++,0!=l&&4!=l||(r+=3)}for(o=0;o<e;o++)for(i=0;i<e-6;i++)t.isDark(o,i)&&!t.isDark(o,i+1)&&t.isDark(o,i+2)&&t.isDark(o,i+3)&&t.isDark(o,i+4)&&!t.isDark(o,i+5)&&t.isDark(o,i+6)&&(r+=40);for(i=0;i<e;i++)for(o=0;o<e-6;o++)t.isDark(o,i)&&!t.isDark(o+1,i)&&t.isDark(o+2,i)&&t.isDark(o+3,i)&&t.isDark(o+4,i)&&!t.isDark(o+5,i)&&t.isDark(o+6,i)&&(r+=40);var u=0;for(i=0;i<e;i++)for(o=0;o<e;o++)t.isDark(o,i)&&u++;return r+=10*(Math.abs(100*u/e/e-50)/5)}},d={glog:function(t){if(t<1)throw new Error("glog("+t+")");return d.LOG_TABLE[t]},gexp:function(t){for(;t<0;)t+=255;for(;t>=256;)t-=255;return d.EXP_TABLE[t]},EXP_TABLE:new Array(256),LOG_TABLE:new Array(256)},c=0;c<8;c++)d.EXP_TABLE[c]=1<<c;for(c=8;c<256;c++)d.EXP_TABLE[c]=d.EXP_TABLE[c-4]^d.EXP_TABLE[c-5]^d.EXP_TABLE[c-6]^d.EXP_TABLE[c-8];for(c=0;c<255;c++)d.LOG_TABLE[d.EXP_TABLE[c]]=c;function p(t,e){if(void 0==t.length)throw new Error(t.length+"/"+e);for(var r=0;r<t.length&&0==t[r];)r++;this.num=new Array(t.length-r+e);for(var o=0;o<t.length-r;o++)this.num[o]=t[o+r]}function m(t,e){this.totalCount=t,this.dataCount=e}function _(){this.buffer=[],this.length=0}p.prototype={get:function(t){return this.num[t]},getLength:function(){return this.num.length},multiply:function(t){for(var e=new Array(this.getLength()+t.getLength()-1),r=0;r<this.getLength();r++)for(var o=0;o<t.getLength();o++)e[r+o]^=d.gexp(d.glog(this.get(r))+d.glog(t.get(o)));return new p(e,0)},mod:function(t){if(this.getLength()-t.getLength()<0)return this;for(var e=d.glog(this.get(0))-d.glog(t.get(0)),r=new Array(this.getLength()),o=0;o<this.getLength();o++)r[o]=this.get(o);for(o=0;o<t.getLength();o++)r[o]^=d.gexp(d.glog(t.get(o))+e);return new p(r,0).mod(t)}},m.RS_BLOCK_TABLE=[[1,26,19],[1,26,16],[1,26,13],[1,26,9],[1,44,34],[1,44,28],[1,44,22],[1,44,16],[1,70,55],[1,70,44],[2,35,17],[2,35,13],[1,100,80],[2,50,32],[2,50,24],[4,25,9],[1,134,108],[2,67,43],[2,33,15,2,34,16],[2,33,11,2,34,12],[2,86,68],[4,43,27],[4,43,19],[4,43,15],[2,98,78],[4,49,31],[2,32,14,4,33,15],[4,39,13,1,40,14],[2,121,97],[2,60,38,2,61,39],[4,40,18,2,41,19],[4,40,14,2,41,15],[2,146,116],[3,58,36,2,59,37],[4,36,16,4,37,17],[4,36,12,4,37,13],[2,86,68,2,87,69],[4,69,43,1,70,44],[6,43,19,2,44,20],[6,43,15,2,44,16],[4,101,81],[1,80,50,4,81,51],[4,50,22,4,51,23],[3,36,12,8,37,13],[2,116,92,2,117,93],[6,58,36,2,59,37],[4,46,20,6,47,21],[7,42,14,4,43,15],[4,133,107],[8,59,37,1,60,38],[8,44,20,4,45,21],[12,33,11,4,34,12],[3,145,115,1,146,116],[4,64,40,5,65,41],[11,36,16,5,37,17],[11,36,12,5,37,13],[5,109,87,1,110,88],[5,65,41,5,66,42],[5,54,24,7,55,25],[11,36,12,7,37,13],[5,122,98,1,123,99],[7,73,45,3,74,46],[15,43,19,2,44,20],[3,45,15,13,46,16],[1,135,107,5,136,108],[10,74,46,1,75,47],[1,50,22,15,51,23],[2,42,14,17,43,15],[5,150,120,1,151,121],[9,69,43,4,70,44],[17,50,22,1,51,23],[2,42,14,19,43,15],[3,141,113,4,142,114],[3,70,44,11,71,45],[17,47,21,4,48,22],[9,39,13,16,40,14],[3,135,107,5,136,108],[3,67,41,13,68,42],[15,54,24,5,55,25],[15,43,15,10,44,16],[4,144,116,4,145,117],[17,68,42],[17,50,22,6,51,23],[19,46,16,6,47,17],[2,139,111,7,140,112],[17,74,46],[7,54,24,16,55,25],[34,37,13],[4,151,121,5,152,122],[4,75,47,14,76,48],[11,54,24,14,55,25],[16,45,15,14,46,16],[6,147,117,4,148,118],[6,73,45,14,74,46],[11,54,24,16,55,25],[30,46,16,2,47,17],[8,132,106,4,133,107],[8,75,47,13,76,48],[7,54,24,22,55,25],[22,45,15,13,46,16],[10,142,114,2,143,115],[19,74,46,4,75,47],[28,50,22,6,51,23],[33,46,16,4,47,17],[8,152,122,4,153,123],[22,73,45,3,74,46],[8,53,23,26,54,24],[12,45,15,28,46,16],[3,147,117,10,148,118],[3,73,45,23,74,46],[4,54,24,31,55,25],[11,45,15,31,46,16],[7,146,116,7,147,117],[21,73,45,7,74,46],[1,53,23,37,54,24],[19,45,15,26,46,16],[5,145,115,10,146,116],[19,75,47,10,76,48],[15,54,24,25,55,25],[23,45,15,25,46,16],[13,145,115,3,146,116],[2,74,46,29,75,47],[42,54,24,1,55,25],[23,45,15,28,46,16],[17,145,115],[10,74,46,23,75,47],[10,54,24,35,55,25],[19,45,15,35,46,16],[17,145,115,1,146,116],[14,74,46,21,75,47],[29,54,24,19,55,25],[11,45,15,46,46,16],[13,145,115,6,146,116],[14,74,46,23,75,47],[44,54,24,7,55,25],[59,46,16,1,47,17],[12,151,121,7,152,122],[12,75,47,26,76,48],[39,54,24,14,55,25],[22,45,15,41,46,16],[6,151,121,14,152,122],[6,75,47,34,76,48],[46,54,24,10,55,25],[2,45,15,64,46,16],[17,152,122,4,153,123],[29,74,46,14,75,47],[49,54,24,10,55,25],[24,45,15,46,46,16],[4,152,122,18,153,123],[13,74,46,32,75,47],[48,54,24,14,55,25],[42,45,15,32,46,16],[20,147,117,4,148,118],[40,75,47,7,76,48],[43,54,24,22,55,25],[10,45,15,67,46,16],[19,148,118,6,149,119],[18,75,47,31,76,48],[34,54,24,34,55,25],[20,45,15,61,46,16]],m.getRSBlocks=function(t,e){var r=m.getRsBlockTable(t,e);if(void 0==r)throw new Error("bad rs block @ typeNumber:"+t+"/errorCorrectLevel:"+e);for(var o=r.length/3,i=[],n=0;n<o;n++)for(var a=r[3*n+0],s=r[3*n+1],h=r[3*n+2],l=0;l<a;l++)i.push(new m(s,h));return i},m.getRsBlockTable=function(t,e){switch(e){case o.L:return m.RS_BLOCK_TABLE[4*(t-1)+0];case o.M:return m.RS_BLOCK_TABLE[4*(t-1)+1];case o.Q:return m.RS_BLOCK_TABLE[4*(t-1)+2];case o.H:return m.RS_BLOCK_TABLE[4*(t-1)+3];default:return}},_.prototype={get:function(t){var e=Math.floor(t/8);return 1==(this.buffer[e]>>>7-t%8&1)},put:function(t,e){for(var r=0;r<e;r++)this.putBit(1==(t>>>e-r-1&1))},getLengthInBits:function(){return this.length},putBit:function(t){var e=Math.floor(this.length/8);this.buffer.length<=e&&this.buffer.push(0),t&&(this.buffer[e]|=128>>>this.length%8),this.length++}};var v=[[17,14,11,7],[32,26,20,14],[53,42,32,24],[78,62,46,34],[106,84,60,44],[134,106,74,58],[154,122,86,64],[192,152,108,84],[230,180,130,98],[271,213,151,119],[321,251,177,137],[367,287,203,155],[425,331,241,177],[458,362,258,194],[520,412,292,220],[586,450,322,250],[644,504,364,280],[718,560,394,310],[792,624,442,338],[858,666,482,382],[929,711,509,403],[1003,779,565,439],[1091,857,611,461],[1171,911,661,511],[1273,997,715,535],[1367,1059,751,593],[1465,1125,805,625],[1528,1190,868,658],[1628,1264,908,698],[1732,1370,982,742],[1840,1452,1030,790],[1952,1538,1112,842],[2068,1628,1168,898],[2188,1722,1228,958],[2303,1809,1283,983],[2431,1911,1351,1051],[2563,1989,1423,1093],[2699,2099,1499,1139],[2809,2213,1579,1219],[2953,2331,1663,1273]];function C(){var t=!1,e=navigator.userAgent;if(/android/i.test(e)){t=!0;var r=e.toString().match(/android ([0-9]\.[0-9])/i);r&&r[1]&&(t=parseFloat(r[1]))}return t}var w=function(){var t=function(t,e){this._el=t,this._htOption=e};return t.prototype.draw=function(t){var e=this._htOption,r=this._el,o=t.getModuleCount();Math.floor(e.width/o),Math.floor(e.height/o);function i(t,e){var r=document.createElementNS("http://www.w3.org/2000/svg",t);for(var o in e)e.hasOwnProperty(o)&&r.setAttribute(o,e[o]);return r}this.clear();var n=i("svg",{viewBox:"0 0 "+String(o)+" "+String(o),width:"100%",height:"100%",fill:e.colorLight});n.setAttributeNS("http://www.w3.org/2000/xmlns/","xmlns:xlink","http://www.w3.org/1999/xlink"),r.appendChild(n),n.appendChild(i("rect",{fill:e.colorLight,width:"100%",height:"100%"})),n.appendChild(i("rect",{fill:e.colorDark,width:"1",height:"1",id:"template"}));for(var a=0;a<o;a++)for(var s=0;s<o;s++)if(t.isDark(a,s)){var h=i("use",{x:String(s),y:String(a)});h.setAttributeNS("http://www.w3.org/1999/xlink","href","#template"),n.appendChild(h)}},t.prototype.clear=function(){for(;this._el.hasChildNodes();)this._el.removeChild(this._el.lastChild)},t}(),D="svg"===document.documentElement.tagName.toLowerCase()?w:"undefined"==typeof CanvasRenderingContext2D?function(){var t=function(t,e){this._el=t,this._htOption=e};return t.prototype.draw=function(t){for(var e=this._htOption,r=this._el,o=t.getModuleCount(),i=Math.floor(e.width/o),n=Math.floor(e.height/o),a=['<table style="border:0;border-collapse:collapse;">'],s=0;s<o;s++){a.push("<tr>");for(var h=0;h<o;h++)a.push('<td style="border:0;border-collapse:collapse;padding:0;margin:0;width:'+i+"px;height:"+n+"px;background-color:"+(t.isDark(s,h)?e.colorDark:e.colorLight)+';"></td>');a.push("</tr>")}a.push("</table>"),r.innerHTML=a.join("");var l=r.childNodes[0],u=(e.width-l.offsetWidth)/2,f=(e.height-l.offsetHeight)/2;u>0&&f>0&&(l.style.margin=f+"px "+u+"px")},t.prototype.clear=function(){this._el.innerHTML=""},t}():function(){function t(){this._elImage.src=this._elCanvas.toDataURL("image/png"),this._elImage.style.display="block",this._elCanvas.style.display="none"}if(false){var e=1/window.devicePixelRatio,r=CanvasRenderingContext2D.prototype.drawImage;CanvasRenderingContext2D.prototype.drawImage=function(t,o,i,n,a,s,h,l,u){if("nodeName"in t&&/img/i.test(t.nodeName))for(var f=arguments.length-1;f>=1;f--)arguments[f]=arguments[f]*e;else void 0===l&&(arguments[1]*=e,arguments[2]*=e,arguments[3]*=e,arguments[4]*=e);r.apply(this,arguments)}}var o=function(t,e){this._bIsPainted=!1,this._android=C(),this._htOption=e,this._elCanvas=document.createElement("canvas"),this._elCanvas.width=e.width,this._elCanvas.height=e.height,t.appendChild(this._elCanvas),this._el=t,this._oContext=this._elCanvas.getContext("2d"),this._bIsPainted=!1,this._elImage=document.createElement("img"),this._elImage.alt="Scan me!",this._elImage.style.display="none",this._el.appendChild(this._elImage),this._bSupportDataURI=null};return o.prototype.draw=function(t){var e=this._elImage,r=this._oContext,o=this._htOption,i=t.getModuleCount(),n=o.width/i,a=o.height/i,s=Math.round(n),h=Math.round(a);e.style.display="none",this.clear();for(var l=0;l<i;l++)for(var u=0;u<i;u++){var f=t.isDark(l,u),g=u*n,d=l*a;r.strokeStyle=f?o.colorDark:o.colorLight,r.lineWidth=1,r.fillStyle=f?o.colorDark:o.colorLight,r.fillRect(g,d,n,a),r.strokeRect(Math.floor(g)+.5,Math.floor(d)+.5,s,h),r.strokeRect(Math.ceil(g)-.5,Math.ceil(d)-.5,s,h)}this._bIsPainted=!0},o.prototype.makeImage=function(){this._bIsPainted&&function(t,e){var r=this;if(r._fFail=e,r._fSuccess=t,null===r._bSupportDataURI){var o=document.createElement("img"),i=function(){r._bSupportDataURI=!1,r._fFail&&r._fFail.call(r)};return o.onabort=i,o.onerror=i,o.onload=function(){r._bSupportDataURI=!0,r._fSuccess&&r._fSuccess.call(r)},void(o.src="data:image/gif;base64,iVBORw0KGgoAAAANSUhEUgAAAAUAAAAFCAYAAACNbyblAAAAHElEQVQI12P4//8/w38GIAXDIBKE0DHxgljNBAAO9TXL0Y4OHwAAAABJRU5ErkJggg==")}!0===r._bSupportDataURI&&r._fSuccess?r._fSuccess.call(r):!1===r._bSupportDataURI&&r._fFail&&r._fFail.call(r)}.call(this,t)},o.prototype.isPainted=function(){return this._bIsPainted},o.prototype.clear=function(){this._oContext.clearRect(0,0,this._elCanvas.width,this._elCanvas.height),this._bIsPainted=!1},o.prototype.round=function(t){return t?Math.floor(1e3*t)/1e3:t},o}();function A(t,e){for(var r=1,i=function(t){var e=encodeURI(t).toString().replace(/\%[0-9a-fA-F]{2}/g,"a");return e.length+(e.length!=t.length?3:0)}(t),n=0,a=v.length;n<=a;n++){var s=0;switch(e){case o.L:s=v[n][0];break;case o.M:s=v[n][1];break;case o.Q:s=v[n][2];break;case o.H:s=v[n][3]}if(i<=s)break;r++}if(r>v.length)throw new Error("Too long data");return r}(QRCode=function(t,e){if(this._htOption={width:256,height:256,typeNumber:4,colorDark:"#000000",colorLight:"#ffffff",correctLevel:o.H},"string"==typeof e&&(e={text:e}),e)for(var r in e)this._htOption[r]=e[r];"string"==typeof t&&(t=document.getElementById(t)),this._htOption.useSVG&&(D=w),this._android=C(),this._el=t,this._oQRCode=null,this._oDrawing=new D(this._el,this._htOption),this._htOption.text&&this.makeCode(this._htOption.text)}).prototype.makeCode=function(t){this._oQRCode=new e(A(t,this._htOption.correctLevel),this._htOption.correctLevel),this._oQRCode.addData(t),this._oQRCode.make(),this._el.title=t,this._oDrawing.draw(this._oQRCode),this.makeImage()},QRCode.prototype.makeImage=function(){"function"==typeof this._oDrawing.makeImage&&(!this._android||this._android>=3)&&this._oDrawing.makeImage()},QRCode.prototype.clear=function(){this._oDrawing.clear()},QRCode.CorrectLevel=o}();return new QRCode(zone,{text:data,width:300,height:300,correctLevel:QRCode.CorrectLevel.M,colorDark:'#0e233b',colorLight:'#ffffff'});}
function h(tag,attrs,...kids) {
    const e=document.createElement(tag);
    for (const [k,v] of Object.entries(attrs||{})){
        if(k.startsWith('on'))e.addEventListener(k.slice(2),v);
        else if(k==='class')e.className=v;
        else if(k==='checked')e.checked=v;
        else e.setAttribute(k,v);
    }
    for (const k of kids.flat(Infinity)) if(k!=null)e.append(k instanceof Node?k:document.createTextNode(String(k)));
    return e;
}
const box=(cls,...c)=>h('div',{class:cls},...c);
const label=(t)=>h('small',{},t);
const btn=(t,fn,c='')=>h('button',{type:'button',class:'enBtn '+c,onclick:fn},t);
const bytes=x=>{
    if(x==null||!Number.isFinite(+x))return '—';
    let i=0;while(x>=1024&&i<5){i++;x/=1024;}
    return (+x).toFixed(i?1:0)+' '+['B','KiB','MiB','GiB','TiB','PiB'][i];
};
function glyph(name,size=17){
    const icons={
        grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
        slider:'M3 6h5m4 0h9M3 12h12m4 0h2M3 18h2m4 0h12M8 4h4v4H8zM15 10h4v4h-4zM5 16h4v4H5z',
        site:'M3 21h18M5 21V4h10v17M15 9h4v12M8 8h1m3 0h.1M8 12h1m3 0h.1M8 16h1m3 0h.1',
        list:'M7 3h10v3H7zM7 4H4v17h16V4h-3M8 11h8M8 16h6',
        route:'M3 19h9a3 3 0 0 0 3-3V8a3 3 0 0 1 3-3h3m-3-3 3 3-3 3M3 19l4-4M3 19l4 3M5 4v3a4 4 0 0 0 4 4h2',
        copy:'M9 8h11v13H9zM15 8V3H4v13h5',
        down:'M12 3v14m-6-6 6 6 6-6M4 21h16',up:'M12 17V3m-6 6 6-6 6 6M4 21h16',
        lan:'M3 4h18v11H3zM12 15v5M7 20h10 M6 8h4',
        lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 4v3',
        nodes:'M9 6a3 3 0 1 0 6 0 3 3 0 1 0-6 0M2 18a3 3 0 1 0 6 0 3 3 0 1 0-6 0M16 18a3 3 0 1 0 6 0 3 3 0 1 0-6 0M7 15l4-6m2 0 4 6M8 18h8',
        swap:'M3 8h18l-5-5M21 16H3l5 5',
        router:'M2 8h20v10H2zM5 13h1m3 0h1m4 0h5M6 8V3M18 8V3',
        sync:'M4 12a8 8 0 0 1 14-5l2 2m0-5v5h-5M20 12a8 8 0 0 1-14 5l-2-2m0 5v-5h5',
        shield:'M12 2 4 5v6q0 7 8 11 8-4 8-11V5zM8 12l3 3 5-6',
        add:'M12 4v16M4 12h16',ok:'M4 12l5 5L20 6',back:'M19 12H5m6-6-6 6 6 6',
        info:'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18M12 11v5m0-9v.5',
        trash:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
        filter:'M3 5h18l-7 8v6l-4 2v-8z',sort:'M8 20V4L4 8m12-4v16l4-4',
        terminal:'M3 4h18v16H3zM7 9l3 3-3 3m6 0h4',save:'M4 3h13l4 4v14H4zM8 3v6h8V3M8 21v-7h9v7',
        undo:'M4 4v6h6M4 10a8 8 0 1 1 2 9',key:'M14 12a5 5 0 1 0-2-2L3 19v2h4l1-3 3-1zM17 7h.1',
        warn:'M12 3 2 20h20zM12 9v5m0 3v.3'
    };
    if(!icons[name])return icon(name,size);
    return S('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':1.7,'stroke-linejoin':'round','stroke-linecap':'round','aria-hidden':'true'},S('path',{d:icons[name]}));
}

function subnet(ip) {
    const [a,b]=ip.split('/'),mask=+b;
    if(!mask||mask>30)return '';
    const n=a.split('.').reduce((n,x)=>n*256+Number(x),0);
    const start=Math.floor(n/(2**(32-mask)))*2**(32-mask);
    return [24,16,8,0].map(x=>(start>>>x)&255).join('.')+'/'+b;
}
// All symbols are drawn locally. No network resources or untrusted markup.
const S=(name,attrs,...kids)=>{
    const n=document.createElementNS('http://www.w3.org/2000/svg',name);
    for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);
    n.append(...kids);return n;
};
const paths={
    search:'M17 17l4 4M19 10.5A8 8 0 1 1 3 10.5a8 8 0 1 1 16 0',
    expand:'M3 9V3h6m6 0h6v6m0 6v6h-6M9 21H3v-6',
    pause:'M8 5v14M16 5v14',play:'M6 4l13 8-13 8z',
    close:'M5 5l14 14M19 5L5 19',next:'M9 5l7 7-7 7',prev:'M15 5l-7 7 7 7',
    flow:'M2 12h5l3-8 4 16 3-8h5',arrow:'M3 12h18m-5-5 5 5-5 5',
    map:'M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4',
    edit:'M4 16 16 4q1-1 2 0l2 2q1 1 0 2L8 20l-5 1zM14 6l4 4'
};
const icon=(name,w=16)=>S('svg',{viewBox:'0 0 24 24',width:w,height:w,'aria-hidden':'true'},S('path',{d:paths[name],fill:'none',stroke:'currentColor','stroke-width':name==='pause'?3:1.85,'stroke-linecap':'round','stroke-linejoin':'round'}));
function markLogo(){
    return S('svg',{width:34,height:34,viewBox:'0 0 36 36','aria-hidden':'true'},
        S('rect',{x:0,y:0,width:36,height:36,rx:10,fill:'#1469df'}),
        S('path',{d:'M9 12l9-5 9 5-9 5zM9 23l9 5 9-5M9 17.5l9 5 9-5',stroke:'#fff','stroke-width':2.3,'stroke-linejoin':'round','stroke-linecap':'round',fill:'none'}));
}
function device(kind,w=47){
    const svg=S('svg',{width:w,height:w,viewBox:'0 0 72 72','aria-hidden':'true'});
    const p=(d,fill,stroke='none',width=1)=>svg.append(S('path',{d,fill,stroke,'stroke-width':width,'stroke-linejoin':'round','stroke-linecap':'round'}));
    const r=(x,y,width,height,fill,rx=1)=>svg.append(S('rect',{x,y,width,height,fill,rx}));
    const dot=(cx,cy,r,fill)=>svg.append(S('circle',{cx,cy,r,fill}));
    const line=(d,color,width)=>p(d,'none',color,width);
    svg.append(S('ellipse',{cx:36,cy:58,rx:29,ry:5,fill:'#264a7920'}));
    if(kind==='edge'){
        p('M8 17h49l6 5v34H14l-6-5z','#829ab3');
        r(8,15,50,37,'#f1f5fb',3);
        for(let j=0;j<4;j++)for(let x=9;x<56;x+=16){
            let offset=(j%2)*8;
            if(x===9&&offset)r(9,16+j*9,6.5,7.5,'#5e789b');
            r(x+offset,16+j*9,Math.min(14.7,57-x-offset),'7.5',j%2?'#6886a9':'#506e94');
        }
        p('M49 28l15 6v9q0 13-15 20-15-7-15-20v-9z','#216cd7','#fff',2.6);
        line('M42.5 44l4.5 5 8-9','#fff',3.1);
    }else if(kind==='lan'){
        p('M9 17L32 9l13 6v42H9z','#6094bf');
        p('M9 17L32 9v48H9z','#2265a2');
        for(let i=0;i<3;i++)for(let j=0;j<4;j++)r(13+i*6,20-i*2+j*8,3.1,4.7,'#bde6fa',.7);
        p('M36 30l17-6 10 4v29H36z','#77b8db');
        p('M36 30l17-6v33H36z','#4582b1');
        for(let j=0;j<3;j++)line('M40 '+(33+j*7)+'l9-3','#c1eafd',2.5);
        r(6,56,60,3,'#2c5375');
    }else if(kind==='et'){
        r(7,12,57,38,'#443583',4);r(10,15,51,31,'#9879e6',2);
        p('M10 44L45 15H12Q10 15 10 17z','#c2b3ff');
        p('M7 49h57l6 8q1 3-4 3H6q-5 0-4-3z','#7054bd');
        p('M7 49h57l6 7H2z','#d1c6fe');
        r(28,52,16,2,'#9585cc');
        line('M25 34l10-11 10 9-8 7z','#fff',1.6);
        for(const [x,y] of [[25,34],[35,23],[45,32],[37,39]])dot(x,y,3.4,'#fff');
    }else{
        const hub=kind==='hq',top=hub?'#3c91f5':'#dbeafe',face=hub?'#185bb9':'#5980ae',side=hub?'#11458c':'#385f90';
        function rack(y){
            p('M4 '+y+'l32 10 32-10v11l-32 11L4 '+(y+11)+'z',face);
            p('M36 '+(y+10)+'l32-10v11L36 '+(y+22)+'z',side);
            p('M4 '+y+'l32-10 32 10-32 11z',top);
            line('M4 '+y+'l32 11 32-11','#ffffffaa',.9);
            for(let i=0;i<5;i++){
                p('M'+(8+5*i)+' '+(y+4+1.65*i)+'l3 1v4l-3-1z','#112f55');
                line('M'+(42+4*i)+' '+(y+12-1.25*i)+'v3','#0d3058',1.35);
            }
            dot(63,y+6,1.6,'#78ffe1');
        }
        if(hub)rack(37);
        rack(hub?23:30);
        const y=hub?23:30,c=hub?'white':'#2c63a7';
        line('M22 '+y+'h28m-5-2 5 2-5 2m-18-4-5 2 5 2M36 '+(y-6)+'v12m-4-2 4 2 4-2m-8-8 4-2 4 2',c,1.8);
    }
    return svg;
}
const fmtRate=n=>!(n>=0)||n==null?'—':n>=1e9?(n/1e9).toFixed(1)+' Gb/s':n>=1e6?(n/1e6).toFixed(1)+' Mb/s':n>=1e3?(n/1e3).toFixed(1)+' kb/s':Math.round(n)+' b/s';
const rateText=(rx,tx)=>[h('span',{class:'nt-rx'},'↓ '+fmtRate(rx)),h('span',{class:'nt-tx'},'↑ '+fmtRate(tx))];
function historyChart(series){
    const tail=series.slice(-21),max=Math.max(1,...tail.map(x=>Math.max(x.rx||0,x.tx||0)));
    const svg=S('svg',{viewBox:'0 0 300 74',preserveAspectRatio:'none','aria-hidden':'true'});
    for(let y of [5,37,69])svg.append(S('path',{d:'M0 '+y+'h300',stroke:'#d7e4f1','stroke-dasharray':'4 4'}));
    for(const [k,color] of [['tx','#276de6'],['rx','#109485']]){
        let d='',last=false;
        tail.forEach((v,i)=>{
            if(v[k]!=null){
                const x=298-(tail.length-1-i)*14.8,y=69-v[k]*62/max;
                d+=(last?'L':'M')+x+' '+y.toFixed(2);
                if(i===tail.length-1)svg.append(S('circle',{cx:x,cy:y,r:k==='tx'?3.1:2,fill:color}));
            }
            last=v[k]!=null;
        });
        svg.append(S('path',{d,stroke:color,fill:'none','stroke-width':2,'stroke-linejoin':'round','stroke-dasharray':k==='rx'?'6 4':'none'}));
    }
    const latest=tail[tail.length-1]||{};
    return box('nt-chart',box('nt-inline',...rateText(latest.rx,latest.tx)),svg,box('nt-inline nt-note','最近 '+tail.length+' 次采样','刻度上限 '+fmtRate(max)));
}

const styles=`
#enApp{--ac:#087669;--txt:#16324c;--soft:#5b7287;--line:#dce6ee;--bg:#f1f6f9;font:14px/1.65 system-ui,"Microsoft YaHei",sans-serif;color:var(--txt);padding:0 0 18px;text-align:left;max-width:1260px;margin:auto}
#enApp *{box-sizing:border-box;text-shadow:none}
#enApp h2,#enApp h3,#enApp h4,#enApp p{color:inherit;margin:0;padding:0;border:none;background:none;line-height:1.55;box-shadow:none}
#enApp h2{font-size:27px;font-weight:750;color:#fff;letter-spacing:.3px}
#enApp h3{font-size:18px;font-weight:700}
#enApp h4{font-size:15px;font-weight:650}
#enApp small{font-size:12px;line-height:1.6;color:var(--soft);display:block;margin:2px 0}
#enApp .enHero{padding:23px 25px;background:radial-gradient(circle at 77% 30%,#1e5266,transparent 50%),linear-gradient(120deg,#12243a,#123047);color:#c9dce9;border-radius:17px;margin-bottom:13px;display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
#enApp .enMark{letter-spacing:2px;color:#7fe9cd;font-size:11px;font-weight:bold}
#enApp .enPill{font:600 12px/1.5 system-ui,sans-serif;display:inline-block;background:#e7f7f2;color:#087869;border-radius:30px;padding:4px 11px;white-space:nowrap}
#enApp .enGray{background:#e8eff4;color:var(--soft)}
#enApp .enHero .enPill{background:#75f6d31c;border:1px solid #76e9cf47;color:#90ffdc}
#enApp .enGrid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}
#enApp .enCard,#enApp .enStat{background:white;border:1px solid var(--line);border-radius:13px;padding:19px 20px;min-width:0;overflow-wrap:anywhere;color:var(--txt)}
#enApp .enStat{padding:14px 16px}
#enApp .enStat b{font-weight:700;font-size:22px;letter-spacing:-.5px}
#enApp .enRow,#enApp .enActions,#enApp .enTabs{display:flex;gap:9px;flex-wrap:wrap;align-items:center}
#enApp .enRow{justify-content:space-between;margin:0 0 14px}
#enApp .enTabs{margin:16px 0 10px;gap:4px;padding:5px;background:#e5edf3;border-radius:12px}
#enApp .enBtn{font:600 13px/1.5 system-ui,sans-serif;border:1px solid #ccdbe4;color:#24516c;background:white;padding:8px 13px;cursor:pointer;box-shadow:none;border-radius:8px;width:auto;min-height:0;height:auto;margin:0}
#enApp .enBtn:hover{color:#006456;border-color:#279a8b;background:#f3fffa}
#enApp .enPrimary{color:white;background:#087669;border-color:#087669}
#enApp .enBtn:disabled{opacity:.45;cursor:not-allowed}
#enApp .enDel{color:#a33b3b}
#enApp .enTabs .enBtn{background:none;border:0;color:#50687b;flex:1;white-space:nowrap}
#enApp .enTabs .enActive{color:#056557;background:white;box-shadow:0 2px 6px #18384e14}
#enApp .enFields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:13px;margin:13px 0}
#enApp label{font:600 13px/1.5 system-ui,sans-serif;display:block;margin:0;min-width:0;color:var(--txt)}
#enApp .enFull{grid-column:1/-1}
#enApp input:not([type=checkbox]),#enApp textarea{display:block;width:100%;max-width:none;padding:9px 11px;border:1px solid #c8d9e2;background:#fbfdff;color:#193650;font:14px/1.55 ui-monospace,Consolas,monospace;border-radius:8px;margin:5px 0 0;height:auto;box-shadow:none}
#enApp .enToggle{display:flex;align-items:center;gap:9px;padding:9px 0}
#enApp input[type=checkbox]{height:17px;width:17px;accent-color:var(--ac);margin:0;cursor:pointer}
#enApp .enSite{background:#f3f7fa;padding:15px;border:1px solid #e0eaf1;border-radius:12px;margin-top:14px}
#enApp .enSite .enRow{margin:0}
#enApp pre{font:13px/1.7 ui-monospace,Consolas,monospace;color:#dce8f1;background:#13273c;border:none;border-radius:10px;padding:15px;margin:11px 0;overflow:auto;text-align:left;white-space:pre;max-height:320px}
#enApp .enGuide{background:#eef8f6;color:#166258;padding:12px 14px;border-radius:9px;line-height:1.7;margin:12px 0;overflow-wrap:anywhere}
#enApp .enBad{color:#93531a;background:#fff3df}
#enApp .enFoot{margin-top:14px;border-radius:11px;background:#fff;padding:12px 15px;border:1px solid var(--line);display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap;color:#36556b}
#enApp .enMono{font:13px/1.7 ui-monospace,Consolas,monospace;overflow-wrap:anywhere}
#enApp [hidden]{display:none!important}
#enApp .enTr{display:grid;grid-template-columns:1.3fr 1.7fr 1fr 1fr;gap:10px;align-items:center;padding:13px 4px;border-bottom:1px solid var(--line);overflow-wrap:anywhere}
#enApp .enTr:last-child{border:0}
#enApp .enTr span{min-width:0}
@media(max-width:850px){#enApp .enGrid,#enApp .enTr{grid-template-columns:1fr 1fr}#enApp .enFields{grid-template-columns:1fr}#enApp .enCard{padding:14px}#enApp .enHero{padding:15px}#enApp .enStat b{font-size:19px}#enApp .enStat{padding:11px}#enApp .enTabs .enBtn{padding:7px 9px}}
#enApp{--ac:#1062d6;--txt:#142e4b;--soft:#607690;--line:#dfe7ef;--bg:#f3f7fb;--rx:#097e74;--tx:#2464d4;--et:#7855c7;font-family:Inter,"Segoe UI","Microsoft YaHei",system-ui,sans-serif;line-height:1.5}
#enApp .enPrimary{background:var(--ac);border-color:var(--ac);color:white}
#enApp .enPrimary:hover{background:#094daf;color:white}
#enApp .enBtn:not(.enPrimary):hover{color:var(--ac);border-color:#a8c7f8;background:#f3f8ff}
#enApp .enTabs{background:none;border-bottom:1px solid var(--line);border-radius:0;gap:23px;padding:0;margin:8px 0 15px}
#enApp .enTabs .enBtn{flex:0 0 auto;font-size:14px;font-weight:550;padding:12px 4px;border-radius:0;border-bottom:3px solid transparent;box-shadow:none;background:none}
#enApp .enTabs .enActive{color:#095cd6;border-color:#146ce8}
#enApp .enTabs .enBtn:hover{background:transparent}
#enApp .enHero{background:none;color:#142d4b;padding:3px 0;margin:0;gap:8px}
#enApp .enHero h2{color:inherit;font-weight:720;font-size:20px;letter-spacing:-.4px}
#enApp .enHero .enPill{background:#ebf9f3;border:none;color:#06775a}
#enApp .enHero .enGray{background:#fff4e5;color:#9b5e12}
#enApp .nt-version{color:#596f88;font-weight:600;font-size:12px;padding:2px 6px;border:1px solid var(--line);border-radius:5px}
#enApp svg{overflow:visible;display:block;flex-shrink:0}
#enApp .nt-shell{background:white;position:relative;padding:0;border-radius:14px;overflow:hidden;box-shadow:0 4px 20px #304e7910;isolation:isolate;container-type:inline-size}
#enApp .nt-shell:fullscreen{border:none;border-radius:0;overflow:auto;max-height:100vh}
#enApp .nt-shell:fullscreen .nt-plane{min-height:max(510px,calc(100vh - 250px))}
#enApp .nt-bar,#enApp .nt-tools,#enApp .nt-legend,#enApp .nt-inline,#enApp .nt-ident,#enApp .nt-foot,#enApp .nt-pair,#enApp .nt-formbar{display:flex;align-items:center;gap:9px}
#enApp .nt-bar,#enApp .nt-foot{justify-content:space-between;gap:10px;flex-wrap:wrap;padding:14px 19px}
#enApp .nt-tools{gap:7px;flex-wrap:wrap}
#enApp .nt-bar h3{font-size:17px;letter-spacing:.15px}
#enApp .nt-tag{font-size:12px;background:#eff4fa;color:#45617f;border-radius:6px;padding:4px 8px;white-space:nowrap}
#enApp .nt-search{display:flex;align-items:center;gap:6px;padding:0 10px;border:1px solid #cfdae8;border-radius:7px;color:#6c8096;background:white}
#enApp .nt-search:focus-within{outline:2px solid #a7cffa}
#enApp .nt-search input:not([type=checkbox]){font:13px/1.5 inherit;font-family:inherit;font-size:13px;padding:6px 0;margin:0;width:154px;background:none;outline:0;border:0;min-width:0;box-shadow:none}
#enApp .nt-ic{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:34px;min-width:34px;padding:5px 8px;font-weight:500;margin:0}
#enApp .nt-shell button{transition:box-shadow .17s,border-color .17s,color .16s,background-color .16s}
#enApp .nt-shell button:focus-visible{outline:3px solid #8ab8fa;outline-offset:2px}
#enApp .nt-layout{position:relative;display:grid;grid-template-columns:minmax(0,1fr);border-block:1px solid var(--line)}
#enApp .nt-wrap{min-width:0;container-type:inline-size}
#enApp .nt-graph{position:relative;background:radial-gradient(#b4c9df70 .9px,transparent 1.1px) 0 0/18px 18px,#f6f9fd;isolation:isolate}
#enApp .nt-plane{position:relative;min-height:478px;display:flex;align-items:center;justify-content:space-between;padding:26px 3.5%;gap:0}
#enApp .nt-grid{position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;z-index:-1}
#enApp .nt-left,#enApp .nt-right{display:flex;flex-direction:column;align-items:stretch;gap:14px}
#enApp .nt-left{width:22%;gap:48px}
#enApp .nt-right{width:31.5%;gap:14px}
#enApp .nt-mid{position:absolute;left:41.5%;top:50%;transform:translate(-50%,-50%);width:156px}
#enApp .nt-node{display:flex;align-items:center;text-align:left;gap:11px;cursor:pointer;background:#fff;white-space:normal;font:inherit;color:#152f4d;width:100%;height:74px;padding:10px 14px;border-radius:12px;box-shadow:0 2px 4px #284c7d06,0 5px 14px #284c7d09;border:1px solid #d5e1ee;position:relative;margin:0;min-width:0;max-width:none;text-transform:none}
#enApp .nt-left .nt-node{height:82px}
@container (min-width:685.01px){
#enApp .nt-left.nt-multi{gap:12px}
#enApp .nt-left.nt-multi .nt-node{height:64px;padding-block:6px}
#enApp .nt-left.nt-multi .nt-node[data-node="lan"]{margin-bottom:8px}
#enApp .nt-left.nt-multi .nt-device svg{max-width:40px;max-height:40px}
#enApp .nt-left.nt-multi .nt-node[data-node^="e"]:not([data-node="edge"]) .nt-sub{color:#6a5294}
}
#enApp .nt-node:hover,#enApp .nt-node.hi{border-color:#4989ea;box-shadow:0 0 0 3px #418df318,0 4px 14px #2e52841c}
#enApp .nt-node.chosen{border-color:#2465de;box-shadow:0 0 0 2px #2465de38}
#enApp .nt-node.dim{opacity:.54}
#enApp .nt-node .nt-name{display:flex;align-items:center;gap:6px;line-height:1.4;font-size:15px;font-weight:660}
#enApp .nt-name>span:first-child,#enApp .nt-sub,#enApp .nt-ellip{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
#enApp .nt-desc{min-width:0;flex:1}
#enApp .nt-sub{display:block;margin-top:4px;color:#596f88;font:12px/1.4 "Cascadia Mono",Consolas,monospace}
#enApp .nt-type{font:600 10px/1.55 system-ui;border-radius:4px;padding:1px 5px;white-space:nowrap;background:#eaf2ff;color:#295fae}
#enApp .nt-type.v6{background:#efeaff;color:#6940bc}
#enApp .nt-status{background:#13af82;border-radius:50%;width:10px;height:10px;position:absolute;right:-2px;bottom:3px;border:2px solid white;box-shadow:0 0 0 1px #fff}
#enApp .nt-status.wait{background:#e7a338}
#enApp .nt-status.cfg{background:#94a7bc}
#enApp .nt-device{position:relative;display:block;flex:none}
#enApp .nt-rates{font:12px/1.7 "Cascadia Mono",Consolas,monospace;display:flex;flex-direction:column;align-items:flex-end;white-space:nowrap;font-variant-numeric:tabular-nums;min-width:82px}
#enApp .nt-rx{color:var(--rx)}
#enApp .nt-tx{color:var(--tx)}
#enApp .nt-mid .nt-node{flex-direction:column;gap:4px;border:0;box-shadow:none;background:none;text-align:center;height:auto;padding:0}
#enApp .nt-mid .nt-device{display:grid;place-items:center;width:124px;height:124px;border-radius:50%;border:1px solid #a3c9ff;background:linear-gradient(140deg,#fff,#e9f3ff);box-shadow:0 0 0 8px #e7f1ff,0 0 0 9px #d4e6ff,0 6px 25px #4675c72b;transition:box-shadow .2s;margin:9px auto 0}
#enApp .nt-mid .nt-node:hover .nt-device,#enApp .nt-mid .nt-node.hi .nt-device,#enApp .nt-mid .nt-node.chosen .nt-device{box-shadow:0 0 0 8px #d5e9ff,0 0 0 10px #6ca7fb,0 6px 28px #4675c72b}
#enApp .nt-mid .nt-status{width:16px;height:16px;bottom:6px;right:11px;border-width:3px}
#enApp .nt-mid .nt-desc{position:absolute;top:calc(100% + 19px);width:100%}
#enApp .nt-mid .nt-name{justify-content:center;font-size:17px}
#enApp .nt-mid .nt-sub{font-size:13px}
#enApp .nt-caption{position:absolute;bottom:calc(100% + 10px);font-size:11px;color:#3f689b;letter-spacing:1.2px;font-weight:650;white-space:nowrap}
#enApp .nt-wire{fill:none;stroke-width:1.75;stroke:#84afe8;stroke-linecap:round;vector-effect:non-scaling-stroke}
#enApp .nt-wire.et{stroke:#ac94db}
#enApp .nt-wire.lan{stroke:#78b9b4}
#enApp .nt-wire.wait,#enApp .nt-wire.edge{stroke:#9dabbc;stroke-dasharray:5 6}
#enApp .nt-wire.hi{stroke-width:2.7;stroke:#226dec}
#enApp .nt-grid g.dim{opacity:.24}
#enApp .nt-run{fill:none;stroke-width:4.2;stroke-linecap:round;stroke-dasharray:3 97;stroke:var(--tx);animation:ent-run 2s linear infinite}
#enApp .nt-run.in{stroke:#00a285;animation-direction:reverse;animation-delay:-.4s}
@keyframes ent-run{to{stroke-dashoffset:-100}}
@media(prefers-reduced-motion:reduce){#enApp .nt-run{animation:none;stroke-dashoffset:-37}#enApp .nt-run.in{stroke-dashoffset:-60}}
#enApp .nt-legend{font-size:12px;color:#546c84;gap:13px;justify-content:space-between;padding:10px 18px;background:#ffffffbf;border-top:1px solid #e3ebf4;flex-wrap:wrap}
#enApp .nt-key{display:flex;align-items:center;gap:6px;white-space:nowrap}
#enApp .nt-key i{height:0;width:19px;border-top:2px solid #84afe8}
#enApp .nt-legend .nt-inline{gap:15px;flex-wrap:wrap}
#enApp .nt-stamp{font-size:12px;color:#506d87;white-space:nowrap}
#enApp .nt-stamp:before{content:'';display:inline-block;width:7px;height:7px;border-radius:100%;background:#12ae83;margin-right:6px}
#enApp .nt-stamp.stopped:before{background:#e39c24}
#enApp .nt-foot{padding:13px 18px 9px}
#enApp .nt-foot h4{font-size:14px}
#enApp .nt-pairs{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(295px,100%),1fr));gap:9px;padding:2px 18px 16px}
#enApp .nt-pair{justify-content:space-between;text-align:left;white-space:normal;padding:9px 11px;gap:6px;min-width:0;width:100%;border:1px solid #dce6f0;background:#f8fbfe;font-size:13px}
#enApp .nt-pair.sel{border-color:#377de2;background:#f1f7ff}
#enApp .nt-pair .nt-inline{min-width:0}
#enApp .nt-pair .nt-rates{font-weight:500;line-height:1.4;font-size:11px}
#enApp .nt-panel{background:#fff;z-index:4;overflow:auto;overscroll-behavior:contain;border-left:1px solid var(--line);position:absolute;right:0;top:0;bottom:0;width:min(380px,100%);padding:17px 18px;box-shadow:-10px 5px 30px #20365218;scrollbar-width:thin}
#enApp .nt-panel .enRow{margin-bottom:8px;flex-wrap:nowrap;gap:6px}
#enApp .nt-panel .nt-ident{min-width:0}
#enApp .nt-section{display:flex;gap:3px;padding:3px;border-radius:8px;background:#edf2f9;margin:13px 0}
#enApp .nt-section button{background:transparent;flex:1;border:0;padding:6px;color:#546c84;border-radius:6px}
#enApp .nt-section button.sel{color:var(--ac);background:white;box-shadow:0 1px 4px #1736611f}
#enApp .nt-kv{display:flex;justify-content:space-between;align-items:flex-start;gap:15px;font-size:13px;padding:8px 0;border-bottom:1px solid #edf2f7}
#enApp .nt-kv span:first-child{color:#597086;white-space:nowrap}
#enApp .nt-kv span:last-child{font-weight:550;min-width:0;text-align:right}
#enApp .nt-panel .nt-chart{border-radius:9px;border:1px solid var(--line);margin:12px 0 7px;padding:10px;background:#fafcfe}
#enApp .nt-chart svg{width:100%;height:72px;margin:7px 0}
#enApp .nt-panel .nt-chart .nt-inline{justify-content:space-between;font-size:12px}
#enApp .nt-panel .nt-note{display:block;margin-top:5px}
#enApp .nt-panel .nt-chart{margin:7px 0;padding:8px}
#enApp .nt-panel .nt-chart svg{height:58px;margin:4px 0}
#enApp .nt-panel .nt-kv{padding:6px 0}
#enApp .nt-panel .nt-section{margin:8px 0}
#enApp .nt-panel .nt-bigbtn{margin-top:7px;padding:6px 10px}
#enApp .nt-panel .nt-edit{gap:8px}
#enApp .nt-panel .nt-edit input:not([type=checkbox]),#enApp .nt-panel .nt-edit textarea{font-size:13px;margin-top:3px;padding:6px 8px}
#enApp .nt-panel .nt-edit{display:grid;gap:10px}
#enApp .nt-edit label.enToggle{padding:4px 0}
#enApp .nt-panel small{margin:5px 0}
#enApp .nt-formbar{position:sticky;bottom:-17px;background:white;padding:12px 0;border-top:1px solid var(--line);flex-wrap:wrap;margin-top:6px}
#enApp .nt-formbar .enGuide{margin:0 0 2px;flex:0 0 100%;font-size:12px;padding:8px}
#enApp .nt-bigbtn{margin-top:12px;width:100%;display:flex;gap:7px;align-items:center;justify-content:center}
#enApp .nt-pages{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--soft)}
#enApp .nt-noresult{padding:12px;font-size:13px;color:var(--soft);text-align:center;border-radius:10px;border:1px dashed #adc3db;background:#ffffffc9}
#enApp .nt-note{font-size:12px;color:#5b7188}
@container (min-width:1075px){#enApp .nt-layout.open{grid-template-columns:minmax(0,1fr) 346px}#enApp .nt-panel{position:relative;inset:auto;width:auto;height:0;min-height:100%;box-shadow:none}}
@container (max-width:980px){#enApp .nt-left{width:24%}#enApp .nt-right{width:34.5%}#enApp .nt-plane{padding-inline:2.5%}#enApp .nt-mid{left:41%}#enApp .nt-node{gap:8px;padding-inline:9px}#enApp .nt-device svg{width:36px}#enApp .nt-mid .nt-device svg{width:79px}#enApp .nt-mid .nt-device{height:103px;width:103px}#enApp .nt-node .nt-name{font-size:14px}#enApp .nt-node .nt-sub{font-size:11px}#enApp .nt-rates{font-size:11px;min-width:70px}}
@container (max-width:815px){#enApp .nt-right{width:37%}#enApp .nt-left{width:25.5%}#enApp .nt-mid{left:40.8%}#enApp .nt-mid .nt-device{height:88px;width:88px}#enApp .nt-mid .nt-name{font-size:15px}#enApp .nt-version{display:none}#enApp .nt-node{gap:6px}#enApp .nt-key{font-size:11px}#enApp .nt-legend .nt-inline{gap:9px}}
@container (max-width:685px){
#enApp .nt-plane{display:grid;grid-template-columns:1fr;gap:30px;padding:16px 11px 18px}
#enApp .nt-left{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));width:100%;gap:5px}
#enApp .nt-left .nt-node{flex-direction:column;justify-content:center;text-align:center;height:100px;gap:2px;padding:6px 1px}
#enApp .nt-left .nt-desc{min-width:0;max-width:100%;flex:none}
#enApp .nt-left .nt-sub{font-size:10px;letter-spacing:-.5px}
#enApp .nt-left .nt-name{font-size:12px;justify-content:center}
#enApp .nt-mid{position:relative;left:auto;top:auto;width:70%;transform:none;justify-self:center}
#enApp .nt-mid .nt-node{flex-direction:row;justify-content:center;gap:10px;padding:5px 10px;background:#eff6ff;border:1px solid #a8c9f4;border-radius:12px}
#enApp .nt-mid .nt-device{width:54px;height:54px;margin:0;box-shadow:none;border:0;background:none}
#enApp .nt-mid .nt-device svg{width:55px;height:54px}
#enApp .nt-mid .nt-status{width:11px;height:11px;bottom:0;right:3px;border-width:2px}
#enApp .nt-mid .nt-desc{position:static;flex:none;width:auto}
#enApp .nt-caption{display:none}
#enApp .nt-right{width:90%;justify-self:end;gap:10px}
#enApp .nt-right .nt-node{height:60px}
#enApp .nt-legend{padding:9px 11px;gap:6px}
#enApp .nt-legend .nt-inline{gap:6px}
#enApp .nt-panel{position:absolute;top:0;max-height:100%;padding:12px}
#enApp .nt-search{flex:1}
#enApp .nt-search input:not([type=checkbox]){width:100%}
#enApp .nt-bar{padding:12px;gap:8px}
#enApp .nt-tools{width:100%;flex-wrap:nowrap}
#enApp .nt-tools .nt-search{width:0}
#enApp .nt-pairs{padding:0 12px 12px}
#enApp .nt-foot{padding:12px}
}
@media(max-width:850px){#enApp .enTabs{gap:5px 10px;margin-top:3px}#enApp .enTabs .enBtn{font-size:13px;padding:7px 2px}#enApp .enHero h2{font-size:17px}#enApp .enHero .enPill{padding:4px 7px;font-size:11px}#enApp .nt-version{display:none}}

#enApp{--ec-ink:#142d49;--ec-hint:#61748a;--ec-light:#f6f9fd;--ec-blue:#155dc5;--ec-border:#dce5f0;--ec-shadow:0 2px 5px #1e446008;font-family:Inter,"Segoe UI","Microsoft YaHei",system-ui,sans-serif;font-size:14px;font-variant-numeric:tabular-nums}
#enApp .enHero{margin:2px 0 5px}
#enApp .enHero h2{font-size:20px}
#enApp .enTabs{margin:8px 0 20px;gap:23px;flex-wrap:nowrap;overflow-x:auto;scrollbar-width:thin}
#enApp .enTabs .enBtn{display:inline-flex;align-items:center;gap:7px;margin:0;padding:12px 2px 13px;color:#52667d;font-size:14px}
#enApp .enTabs .enBtn.enActive{color:var(--ac)}
#enApp .ec-page{display:grid;grid-template-columns:minmax(0,1fr);gap:15px;color:var(--ec-ink);min-width:0;overflow-wrap:anywhere}
#enApp .ec-stack,#enApp .ec-leftcol{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;align-content:start;min-width:0}
#enApp .ec-page h3,#enApp .ec-modal h3{font-size:21px;font-weight:680;letter-spacing:-.4px}
#enApp .ec-page h4,#enApp .ec-modal h4{font-size:16px;font-weight:650}
#enApp .ec-page small,#enApp .ec-modal small{font-size:13px;color:var(--ec-hint);font-weight:400;margin:2px 0;line-height:1.55}
#enApp .ec-page strong,#enApp .ec-modal strong{font-weight:630}
#enApp .ec-row,#enApp .ec-between,#enApp .ec-title,#enApp .ec-apply,#enApp .ec-dactions,#enApp .ec-dhead{display:flex;align-items:center;gap:10px;min-width:0;flex-wrap:wrap}
#enApp .ec-between,#enApp .ec-title,#enApp .ec-dhead{justify-content:space-between}
#enApp .ec-title{padding:1px 1px 3px}
#enApp .ec-row>*:not(svg){min-width:0}
#enApp .ec-title small{margin:4px 0 0}
#enApp .ec-page button,#enApp .ec-modal button,#enApp .ec-act,#enApp .enFoot button{display:inline-flex;align-items:center;justify-content:center;gap:6px;font-weight:550;padding:8px 13px;border-radius:7px;min-height:35px;transition:background .16s,color .16s,border-color .16s;text-transform:none;white-space:normal}
#enApp button:focus-visible,#enApp summary:focus-visible{outline:3px solid #8eb9fa;outline-offset:2px}
#enApp .ec-link,#enApp .ec-icon,#enApp .ec-sort,#enApp .ec-remove{margin:0;border:1px solid transparent;background:transparent;color:var(--ec-blue);min-height:30px;padding:4px 6px;box-shadow:none}
#enApp button.ec-link:hover,#enApp button.ec-icon:hover,#enApp button.ec-sort:hover{border-color:transparent;background:#edf5ff;color:#114fad}
#enApp .ec-icon{padding:5px;color:#647d95;flex:none;min-width:28px;min-height:28px}
#enApp .ec-remove{margin-right:auto;color:#b62b3b}
#enApp .ec-remove:hover{border-color:#f1c5c9;background:#fff2f3;color:#af1827}
#enApp .ec-danger,#enApp .ec-danger:hover{color:white;border-color:#ad2330;background:#bb2533}
#enApp .ec-pending{background:#fff5de;color:#976000;border:0;font-size:12px;min-height:28px;padding:4px 9px}
#enApp .ec-block,#enApp .ec-stat,#enApp .ec-subnav{background:white;border:1px solid var(--ec-border);border-radius:12px;box-shadow:var(--ec-shadow);padding:19px 21px;min-width:0}
#enApp .ec-block{display:flex;flex-direction:column;gap:13px;align-items:stretch}
#enApp .ec-block>.enBtn{align-self:flex-start}
#enApp .ec-glyph{border-radius:9px;display:grid;place-items:center;width:35px;height:35px;flex:none;background:#ecf4ff;color:#2465c1}
#enApp .ec-chip{display:inline-flex;align-items:center;gap:6px;background:#eff3f8;border:1px solid transparent;color:#46617c;border-radius:5px;line-height:1.55;padding:2px 7px;font-size:12px;font-weight:550}
#enApp .ec-dot{white-space:nowrap}
#enApp .ec-dot:before{content:"";display:inline-block;width:6px;height:6px;background:currentColor;border-radius:50%;vertical-align:middle;flex-shrink:0}
#enApp .enHero .ec-dot{display:flex;gap:7px;align-items:center;background:#edf9f4;color:#02785e}
#enApp .enHero .ec-dot.enGray{background:#fff4e0;color:#965300}
#enApp .ec-chip.blue,#enApp .ec-glyph.blue{color:#1d5ec3;background:#edf4ff}
#enApp .ec-chip.green,#enApp .ec-glyph.green{color:#04725e;background:#e8f8f3}
#enApp .ec-chip.purple,#enApp .ec-glyph.purple{color:#6841ac;background:#f1ecfd}
#enApp .ec-chip.orange,#enApp .ec-note.orange{background:#fff7e6;color:#935716}
#enApp .ec-chip.red,#enApp .ec-note.red{background:#fff1f1;color:#b32433}
#enApp .ec-note,#enApp .ec-help{display:flex;align-items:flex-start;gap:8px;font-size:13px;line-height:1.7;font-weight:400}
#enApp .ec-note{padding:12px 14px;border-radius:8px;color:#285486;background:#eef5ff}
#enApp .ec-note svg,#enApp .ec-help svg{margin-top:3px}
#enApp .ec-help,#enApp .ec-note-count,#enApp .ec-timestamp{color:var(--ec-hint);font-size:12px}
#enApp .ec-mono{font:13px/1.5 "Cascadia Mono",Consolas,ui-monospace,monospace;overflow-wrap:anywhere}
#enApp .ec-chip .ec-mono{font-size:12px}
#enApp .ec-tags{display:flex;align-items:center;gap:4px;flex-wrap:wrap;max-width:245px}
#enApp .ec-split{display:grid;grid-template-columns:245px minmax(0,1fr);gap:16px;align-items:start}
#enApp .ec-subnav{padding:7px;display:flex;flex-direction:column;gap:3px}
#enApp button.ec-navbtn{background:transparent;color:#38516a;border:1px solid transparent;box-shadow:none;border-radius:8px;padding:12px 11px;justify-content:space-between;text-align:left;flex:none;width:100%;font-weight:500}
#enApp button.ec-navbtn .ec-row{flex-wrap:nowrap;gap:11px}
#enApp button.ec-navbtn .ec-row>div{overflow-wrap:anywhere}
#enApp button.ec-navbtn:hover{background:#f4f8fd;border-color:transparent}
#enApp button.ec-navbtn[aria-current=page],#enApp button.ec-navbtn[aria-current=true]{background:#edf5ff;color:#115ac3;border-color:#dceafe}
#enApp .ec-navbtn small,#enApp .ec-leftcol small{font-size:12px;line-height:1.45;margin:3px 0 0}
#enApp .ec-page .ec-navbtn strong{font-size:14px;font-weight:610}
#enApp .ec-leftcol .ec-block{padding:16px;gap:10px}
#enApp .ec-leftcol h4{font-size:14px}
#enApp .ec-leftcol .ec-kv{padding:5px 0 0;font-size:12px;border:0}
#enApp .ec-leftcol .ec-mono{font-size:12px}
#enApp .ec-form{gap:19px;padding:23px 25px}
#enApp .ec-form .enFields{margin:0;gap:20px 22px}
#enApp .ec-block hr{border:0;background:#e4ebf3;height:1px;margin:4px 0;width:100%}
#enApp .ec-page label,#enApp .ec-modal label{font-size:13px;line-height:1.6;font-weight:580}
#enApp .ec-page label>small,#enApp .ec-modal label>small{margin:5px 0 0;font-size:12px}
#enApp .ec-page input:not([type=checkbox]),#enApp .ec-page textarea,#enApp .ec-modal input:not([type=checkbox]),#enApp .ec-modal textarea{width:100%;min-width:0;color:#16324c;font-family:"Cascadia Mono",Consolas,"Microsoft YaHei",monospace;font-size:14px;line-height:1.6;padding:8px 11px;background:white;border-radius:7px;border-color:#c9d6e6;margin-top:6px;transition:border-color .15s}
#enApp .ec-page input:not([type=checkbox]):focus,#enApp .ec-modal input:not([type=checkbox]):focus,#enApp .ec-modal textarea:focus,#enApp .ec-page textarea:focus{border-color:#3683ee;outline:0;box-shadow:0 0 0 3px #1667d819}
#enApp .ec-page .ec-toggle{display:flex;align-items:center;justify-content:space-between;gap:14px;cursor:pointer;font-size:14px;font-weight:500}
#enApp .ec-title .ec-toggle{margin-right:8px;gap:9px}
#enApp .ec-toggle small{margin:2px 0 0;font-size:12px}
#enApp .ec-switch{flex:none;position:relative;display:inline-flex}
#enApp .ec-switch input[type=checkbox]{position:absolute;inset:0;opacity:0;width:100%;height:100%;z-index:1}
#enApp .ec-switch i{width:36px;height:21px;background:#9faebe;border-radius:20px;padding:3px;transition:background .17s}
#enApp .ec-switch i:before{content:"";display:block;width:15px;height:15px;background:white;border-radius:50%;box-shadow:0 1px 3px #10365b25;transition:transform .17s}
#enApp .ec-switch input:checked+i{background:#1767d8}
#enApp .ec-switch input:checked+i:before{transform:translateX(15px)}
#enApp .ec-switch input:focus-visible+i{outline:3px solid #9dc8ff}
#enApp .ec-token{background:var(--ec-light);border:1px solid #e0e9f3;border-radius:8px;padding:15px}
#enApp details summary{cursor:pointer;font-weight:550;line-height:1.65;font-size:13px;color:#365679}
#enApp details[open] summary{margin-bottom:10px;color:#134d9a}
#enApp details p{font-size:13px;color:var(--ec-hint);line-height:1.7}
#enApp details.ec-block{display:block}
#enApp .ec-columns{display:grid;grid-template-columns:1fr 1fr;column-gap:28px}
#enApp .ec-kv{display:flex;align-items:center;gap:10px;justify-content:space-between;padding:10px 0;font-size:13px;border-bottom:1px solid #e8eef5;min-width:0}
#enApp .ec-kv>span:first-child{color:#586f86;white-space:nowrap}
#enApp .ec-val{display:flex;align-items:center;min-width:0;gap:5px;text-align:right}
#enApp .ec-targets{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(190px,100%),1fr));gap:7px;max-height:325px;overflow:auto}
#enApp .ec-targets>div{background:#f5f8fc;border:1px solid #e4ebf3;padding:4px 6px 4px 11px;border-radius:7px;gap:3px}
#enApp .ec-params{grid-template-columns:275px minmax(0,1fr)}
#enApp .ec-selector{padding:15px;gap:12px}
#enApp .ec-pick{display:flex;flex-direction:column;gap:2px;max-height:510px;overflow:auto;scrollbar-width:thin;position:relative}
#enApp .ec-pick button.ec-navbtn{padding:9px 8px}
#enApp .ec-pick .ec-chip{flex:none}
#enApp .ec-pick .ec-navbtn small{font:12px/1.4 Consolas,monospace}
#enApp .ec-hops{display:flex;justify-content:space-around;align-items:center;gap:20px;padding:0 8px}
#enApp .ec-hops>.ec-row{flex-wrap:nowrap}
#enApp .ec-hops .ec-mono{font:600 15px/1.6 Consolas,"Microsoft YaHei",monospace}
#enApp .ec-hopline{flex:1;position:relative;text-align:center;color:#6183af;border-bottom:1px dashed #7fa7d7;margin-bottom:10px}
#enApp .ec-hopline svg{position:absolute;bottom:-9px;right:-3px}
#enApp .ec-hopline small{font-size:12px;margin-bottom:4px}
#enApp .ec-search{display:flex;align-items:center;border:1px solid #cdd9e7;background:white;border-radius:7px;color:#74889d;min-width:0;width:min(310px,100%);padding:0 10px;gap:8px}
#enApp .ec-search:focus-within{border-color:#4386de;box-shadow:0 0 0 3px #1667d815}
#enApp .ec-page .ec-search input[type=search],#enApp .ec-page .ec-search input[type=search]:focus{border:none;outline:0;box-shadow:none;background:none;margin:0;font:13px/1.6 inherit;font-family:inherit;font-size:13px;padding:7px 0;height:auto}
#enApp .ec-seg{display:inline-flex;flex-wrap:wrap;align-items:center;gap:2px;border-radius:8px;background:#edf2f8;padding:3px}
#enApp .ec-seg button{min-height:29px;border-color:transparent;padding:4px 12px;background:transparent;color:#566d86;border-radius:6px}
#enApp .ec-seg button[aria-pressed=true]{background:#fff;color:#115abd;border-color:#dce6f1;box-shadow:0 1px 3px #21354f0f}
#enApp .ec-table{min-width:0;max-width:100%;overflow:auto;border:1px solid #e1e9f2;border-radius:9px}
#enApp .ec-table table{border:0;background:none;border-spacing:0;width:100%;margin:0;border-collapse:collapse;box-shadow:none;table-layout:auto;font-size:13px;color:#19334f;text-align:left}
#enApp .ec-table tr{background:white;display:table-row;box-shadow:none}
#enApp .ec-table th,#enApp .ec-table td{display:table-cell;padding:11px 14px;height:auto;background:none;color:inherit;text-align:left;vertical-align:middle;border:0;border-bottom:1px solid #e5edf5;line-height:1.55;text-transform:none;word-break:normal;white-space:normal}
#enApp .ec-table tr:last-child td{border-bottom:0}
#enApp .ec-table th{background:#f4f7fb;color:#536981;font-size:12px;font-weight:600;padding-block:10px;white-space:nowrap}
#enApp .ec-table tbody tr:hover{background:#f8fbff}
#enApp .ec-table .ec-row{flex-wrap:nowrap;gap:6px}
#enApp .ec-table .ec-link{padding:3px;white-space:nowrap}
#enApp .ec-table td:first-child{max-width:235px}
#enApp .ec-table td:first-child .ec-link{white-space:normal;text-align:left;font-size:14px;font-weight:610;overflow-wrap:anywhere}
#enApp .ec-table td .ec-chip{white-space:nowrap}
#enApp .ec-table td small{font-size:12px}
#enApp .ec-sort{font-size:12px;margin:0;padding:0;min-height:18px;color:#536981;flex-direction:row-reverse}
#enApp .ec-sort svg{width:13px;height:13px}
#enApp .ec-sort.selected{color:var(--ec-blue)}
#enApp .ec-empty{display:grid;gap:7px;justify-items:center;text-align:center;padding:35px 12px}
#enApp .ec-summary{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px}
#enApp .ec-stat{padding:16px 17px}
#enApp .ec-stat .ec-row{gap:13px;flex-wrap:nowrap}
#enApp .ec-stat strong{font-size:22px;line-height:1.3;letter-spacing:-.5px}
#enApp .ec-stat>small{font-size:12px;margin:10px 0 0}
#enApp .ec-plots{display:grid;grid-template-columns:1.35fr 1fr;gap:14px}
#enApp .ec-plots .nt-chart{display:flex;flex-direction:column;gap:4px;padding:0}
#enApp .ec-plots .nt-chart .nt-inline{justify-content:space-between;gap:15px;font-size:13px}
#enApp .ec-plots .nt-chart .nt-note small{font-size:12px}
#enApp .ec-plots .nt-chart svg{width:100%;height:69px;overflow:visible}
#enApp .ec-plots .ec-block{gap:8px}
#enApp .ec-clients{max-height:154px;overflow:auto}
#enApp .ec-clients>.ec-between{padding:10px;background:#f8fafe;border-radius:8px;margin-bottom:6px}
#enApp .ec-end{text-align:right}
#enApp .ec-meter{min-width:80px;max-width:164px}
#enApp .ec-meter>div{border-radius:4px;overflow:hidden;background:#edf2f9;height:5px}
#enApp .ec-meter i{display:block;height:100%;background:#568eed;border-radius:4px}
#enApp .ec-volume span{display:block;font-size:12px;white-space:nowrap}
#enApp .ec-risk{border-color:#eed9da}
#enApp .ec-risk .ec-remove{border-color:#efc3ca;padding:7px 12px}
#enApp .enFoot{position:sticky;bottom:12px;z-index:10;background:#fff;border:1px solid #accdf5;border-radius:11px;box-shadow:0 8px 28px #173d7524;padding:13px 17px;margin:15px 0}
#enApp .ec-draft svg{color:var(--ac)}
#enApp .ec-draft small{font-size:12px}
#enApp .ec-modal{position:fixed;inset:0;box-sizing:border-box;background:white;color:var(--ec-ink);border:1px solid var(--line);padding:0;margin:auto;width:min(520px,94vw);max-height:90vh;max-height:90dvh;max-width:100vw;border-radius:14px;box-shadow:0 20px 80px #10254230;overflow:hidden;font:inherit;text-align:left}
#enApp .ec-modal[open]{display:flex;flex-direction:column}
#enApp .ec-modal::backdrop{background:#162e4c54;backdrop-filter:blur(2px)}
#enApp .ec-drawer{margin:0 0 0 auto;width:min(480px,100vw);height:100vh;height:100dvh;max-height:100dvh;border-radius:0;border:0}
#enApp .ec-review{width:min(800px,95vw)}
#enApp .ec-dhead,#enApp .ec-dactions{padding:18px 22px;border-bottom:1px solid var(--line);flex-shrink:0;flex-wrap:nowrap}
#enApp .ec-dactions{justify-content:flex-end;border-bottom:0;border-top:1px solid var(--line);flex-wrap:wrap}
#enApp .ec-dialogbody{display:flex;flex-direction:column;min-height:0;gap:16px;flex:1;overflow:auto;overscroll-behavior:contain;padding:18px 22px}
#enApp .ec-dialogbody>*{flex-shrink:0}
#enApp .ec-dialogbody>div:first-child.ec-between{background:#f4f8fc;border-radius:9px;padding:12px}
#enApp .ec-alert{padding:0 20px 12px}
#enApp .ec-delta td{max-width:245px;overflow-wrap:anywhere}
#enApp .ec-delta td:last-child{color:#0c7762;background:#f5fcfa}
#enApp .ec-delta .ec-mono{font-size:12px}
#enApp .ec-sitefields{display:grid;gap:15px}
#enApp .ec-mode{display:flex;gap:12px;align-items:center;justify-content:space-between;font-size:13px}
#enApp .ec-mode+small{margin:-11px 0 0;font-size:12px}
#enApp .ec-sitefields input[aria-invalid],#enApp .ec-sitefields textarea[aria-invalid]{border-color:#ce3742!important}
#enApp .ec-inputerror{color:#ac2332!important}
#enApp .ec-toast{position:fixed;bottom:26px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:10px;padding:10px 14px 10px 18px;background:#17354c;color:white;border-radius:10px;max-width:94vw;width:max-content;line-height:1.6;box-shadow:0 6px 28px #11274430;z-index:6000;font-size:13px}
#enApp .ec-toast.ec-err{background:#902e3b}
#enApp .ec-toast .ec-icon{color:white}
#enApp .ec-toast .ec-icon:hover{background:#ffffff26}
@media(max-width:1100px){
#enApp .enTabs{gap:15px}
#enApp .ec-split{grid-template-columns:215px minmax(0,1fr)}
#enApp .ec-params{grid-template-columns:232px minmax(0,1fr)}
#enApp .ec-table th,#enApp .ec-table td{padding-inline:10px}
#enApp .ec-stat strong{font-size:19px}
#enApp .ec-stat{padding:13px}
#enApp .ec-meter{min-width:60px}
#enApp .ec-table .ec-row>svg{display:none}
}
@media(max-width:900px){
#enApp .enTabs .enBtn{font-size:13px;gap:5px}
#enApp .enTabs{gap:12px}
#enApp .enTabs .enBtn svg{display:none}
#enApp .ec-split{grid-template-columns:minmax(0,1fr)}
#enApp .ec-subnav{display:grid;grid-template-columns:repeat(auto-fit,minmax(125px,1fr));gap:4px;padding:5px}
#enApp .ec-subnav button.ec-navbtn{justify-content:center;padding:9px 5px}
#enApp .ec-subnav small,#enApp .ec-subnav button>svg{display:none}
#enApp .ec-leftcol .ec-block{flex-direction:row;flex-wrap:wrap;align-items:center;gap:12px}
#enApp .ec-leftcol .ec-kv{padding:0}
#enApp .ec-form{padding:18px}
#enApp .ec-summary{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
#enApp .ec-pick{max-height:152px}
#enApp .ec-hops{gap:9px;padding:0}
#enApp .ec-hops .ec-mono{font-size:13px}
#enApp .ec-hopline small{font-size:11px}
#enApp .ec-plots{grid-template-columns:minmax(0,1fr)}
#enApp .ec-table .ec-row{flex-wrap:wrap}
}
@media(max-width:760px){
#enApp .ec-table{border:0;border-radius:0}
#enApp .ec-table table,#enApp .ec-table tbody{display:block;width:100%}
#enApp .ec-table thead{display:none}
#enApp .ec-table tbody{display:grid;grid-template-columns:minmax(0,1fr);gap:10px}
#enApp .ec-table tbody tr{display:flex;flex-direction:column;border:1px solid var(--ec-border);border-radius:9px;overflow:hidden}
#enApp .ec-table tbody td,#enApp .ec-table tbody td:first-child{padding:7px 12px;border:none;display:flex;max-width:none;width:100%;justify-content:space-between;align-items:center;gap:10px;text-align:right;min-width:0;min-height:34px}
#enApp .ec-table td:first-child{background:#f5f8fc;padding-block:9px}
#enApp .ec-table td:first-child .ec-row>svg{display:block}
#enApp .ec-table td:before{content:attr(data-label);color:var(--soft);font-size:12px;flex:none}
#enApp .ec-table .ec-tags{justify-content:flex-end}
#enApp .ec-table .ec-mono{white-space:normal}
#enApp .ec-table .ec-meter{width:65%}
#enApp .ec-search{width:100%}
#enApp .ec-columns{grid-template-columns:minmax(0,1fr)}
#enApp .ec-hops{align-items:stretch;flex-direction:column;gap:5px}
#enApp .ec-hopline{display:flex;align-items:center;border:0;margin:0 0 0 13px;gap:15px}
#enApp .ec-hopline svg{position:static;transform:rotate(90deg);order:-1}
#enApp .ec-page .ec-block{padding:14px}
#enApp .ec-title{gap:10px}
#enApp .ec-title h3{font-size:19px}
#enApp .ec-title small{font-size:12px}
#enApp .ec-stat .ec-row{gap:6px}
#enApp .ec-stat strong{font-size:17px}
#enApp .ec-stat small{font-size:11px}
#enApp .ec-stat .ec-glyph{width:28px;height:28px}
#enApp .ec-timestamp{font-size:11px}
#enApp .ec-subnav .ec-navbtn .ec-row{gap:6px}
#enApp .ec-navbtn .ec-row strong{font-size:13px}
#enApp .ec-seg .enBtn{padding:4px 8px;font-size:12px}
#enApp .ec-dactions,#enApp .ec-dhead,#enApp .ec-dialogbody{padding:13px}
#enApp .ec-dactions button,#enApp .enFoot button{font-size:12px;padding:6px 9px}
#enApp .enHero h2{font-size:17px}
#enApp .enHero .nt-inline svg{width:28px;height:28px}
#enApp .enHero .ec-pending{display:none}
#enApp .enFoot{padding:10px;bottom:5px;gap:6px}
#enApp .enFoot>.ec-row{gap:5px;justify-content:space-between;width:100%}
#enApp .enTabs{flex-wrap:wrap;gap:3px 16px;margin:5px 0 13px}
#enApp .enTabs .enBtn{padding:6px 1px}
#enApp .ec-title .ec-toggle{margin-right:0}
}
#enApp .ec-sparks{display:grid;grid-template-columns:minmax(0,1fr);gap:8px}
#enApp .ec-spark{display:grid;grid-template-columns:108px minmax(0,1fr);align-items:center;gap:12px}
#enApp .ec-spark svg{width:100%;height:40px}
#enApp .ec-spark strong{font-size:15px}
#enApp .ec-sparks small{font-size:12px}
#enApp .ec-toast{bottom:auto;top:65px;right:24px;left:auto;transform:none;box-shadow:0 6px 24px #11325325}
#enApp .ec-toast[hidden]{display:none}
#enApp .ec-page .ec-title .enPrimary{white-space:nowrap}
#enApp .ec-review .ec-table{overflow:auto;min-height:60px}
#enApp .ec-alert{overflow-wrap:anywhere}
#enApp .ec-draft{font-size:13px}
#enApp .ec-modal .ec-dialogbody{overflow-wrap:anywhere}
@media(max-width:760px){
#enApp .ec-siteTable tbody tr{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:stretch}
#enApp .ec-siteTable tbody td{grid-column:1/-1;min-height:27px;padding:4px 11px}
#enApp .ec-siteTable tbody td:nth-child(1),#enApp .ec-siteTable tbody td:nth-child(2){grid-column:auto;background:#f4f8fc;justify-content:flex-start}
#enApp .ec-siteTable tbody td:nth-child(1):before,#enApp .ec-siteTable tbody td:nth-child(2):before,#enApp .ec-siteTable tbody td:last-child:before{display:none}
#enApp .ec-siteTable tbody td:nth-child(1){max-width:none}
#enApp .ec-siteTable tbody td:nth-child(1) .ec-link{text-align:left}
#enApp .ec-siteTable tbody td:nth-child(1) .ec-row{flex-wrap:nowrap}
#enApp .ec-siteTable tbody td:nth-child(2){justify-content:flex-end}
#enApp .ec-siteTable tbody td:last-child{border-top:1px solid #e5edf5;justify-content:flex-end;margin-top:4px}
#enApp .ec-siteTable tbody td:last-child .ec-row{gap:16px}
#enApp .ec-params .ec-pick{max-height:126px}
#enApp .ec-toast{top:45px;right:3vw}
}

#enApp .et-dialog{width:min(660px,95vw);letter-spacing:0}
#enApp .et-dialog [hidden]{display:none!important}
#enApp .et-dialog .ec-dialogbody{gap:14px;padding:18px 24px 20px}
#enApp .et-dialog .ec-dhead h3{font-size:19px;margin-bottom:3px}
#enApp .et-grow{flex:1;min-width:0}
#enApp .et-profile,#enApp .et-member{display:flex;align-items:center;gap:12px;padding:12px 15px;background:#f3f7fe;border-radius:12px}
#enApp .et-profile strong,#enApp .et-member strong{font-size:15px}
#enApp .et-member{border:1px solid #dfE7f1;background:white;padding:12px;flex-wrap:wrap}
#enApp .et-about{flex:1}
#enApp .et-options,#enApp .et-form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
#enApp .et-form:has(>:nth-child(3)){grid-template-columns:1.12fr 1fr .83fr}
#enApp .et-dialog .et-choice{padding:13px 12px;border-radius:12px;white-space:normal;text-align:left;display:block;width:100%;height:auto}
#enApp .et-choice[aria-pressed="true"]{background:#f4f8ff;border-color:#3172ee;box-shadow:inset 0 0 0 1px #3172ee}
#enApp .et-choice .et-option{display:flex;align-items:center;gap:11px}
#enApp .et-choice strong{font-size:14px;font-weight:650}
#enApp .et-choice small,#enApp .et-profile small,#enApp .et-member small{display:block;font-size:12px;line-height:1.5;margin-top:3px}
#enApp .et-field{display:flex;flex-direction:column;gap:6px}
#enApp .et-field select,#enApp .et-field input:not([type=checkbox]){height:39px;width:100%;max-width:100%;margin:0;border:1px solid #ccd9e9;border-radius:8px;padding:7px 10px;font-size:14px;line-height:1.4;font-weight:400;color:#163658}
#enApp .et-dialog .et-check{display:flex;align-items:flex-start;gap:10px;font-weight:500;padding:12px 14px;border-radius:10px;background:#fff6e8;color:#854506}
#enApp .et-check input{margin:3px 0;width:16px;height:16px;flex-shrink:0;accent-color:#2060c8}
#enApp .et-warnings,#enApp .et-result{display:flex;flex-direction:column;gap:10px}
#enApp .et-result .ec-seg{align-self:flex-start;flex-wrap:wrap;max-width:100%}
#enApp .et-how{font-size:13px;color:#496280;line-height:1.65}
#enApp .et-code textarea{font:12.5px/1.55 Consolas,monospace;height:clamp(145px,24vh,280px);background:#112a45;color:#e5efff;border-radius:10px;resize:vertical;white-space:pre;overflow:auto;padding:13px 16px}
#enApp .et-qr,#enApp .et-cover{text-align:center;padding:18px;border:1px solid #dce6f3;border-radius:10px}
#enApp .et-qr img,#enApp .et-qr canvas{margin:auto;max-width:100%;height:auto;image-rendering:pixelated}
#enApp .et-cover{padding:38px 15px;display:grid;justify-items:center;gap:12px;background:#f7faff}
#enApp .et-dialog .ec-dialogbody>div:empty{display:none}
#enApp .et-extras summary{font-weight:600;color:#285dba;margin-bottom:8px}
#enApp .et-extras .enFields{margin-top:12px}
#enApp .nt-tools .et-add{height:34px;font-size:13px;white-space:nowrap;padding-inline:10px}
@media(max-width:570px){
#enApp .et-dialog .ec-dialogbody{padding:13px;gap:12px}
#enApp .et-dialog .et-choice{padding:10px}
#enApp .et-choice .ec-glyph,#enApp .et-profile>.ec-chip{display:none}
#enApp .et-dialog .et-form:has(>:nth-child(3)){grid-template-columns:repeat(2,minmax(0,1fr))}
#enApp .et-dialog .et-form:has(>:nth-child(3))>label:first-child{grid-column:1/-1}
#enApp .et-field select,#enApp .et-field input:not([type=checkbox]){font-size:13px}
#enApp .et-dialog .ec-dactions{gap:6px}
#enApp .et-dialog .ec-dactions .ec-act{gap:4px;padding-inline:8px}
#enApp .nt-tools .et-add svg{display:none}
}
#enApp .et-dialog .ec-dactions .ec-link{padding-inline:0}
@media(max-width:410px){#enApp .et-dialog .ec-dactions .ec-act svg{display:none}#enApp .et-dialog .ec-dactions{flex-wrap:nowrap}#enApp .et-dialog .ec-dactions button{white-space:nowrap}}
#enApp .et-preview{border-top:1px solid #e3eaf4; padding-top:12px}
#enApp .et-preview summary{font-weight:600;color:#275cae;cursor:pointer;font-size:13px}
#enApp .et-preview .et-field{margin:12px 0;max-width:240px}
#enApp .et-draft{padding:12px;background:#f1f6fe;color:#274568;border-radius:8px;max-height:170px;overflow:auto;font:12px/1.6 Consolas,monospace;margin:8px 0 0}


`;
return view.extend({
 handleSave:null,handleSaveApply:null,handleReset:null,
 load:function(){return Promise.all([getCfg(),getLive()]);},
 render:function(initial){
    if(!initial[0].ok)return h('p',{},initial[0].error||'无法载入 EasyNet。检查 rpcd。');
    let setup=initial[0],live=initial[1],cfg=setup.config,tab=6,busy=false,changed=false;
    const root=h('div',{id:'enApp'}),tabs=box('enTabs'),body=box('enCard'),msg=box('enGuide'),flag=box('enPill'),draft=box(''),footer=box('enFoot');
    const names=['运行概览','总部设置','分公司','爱快参数','诊断与备份','前置路由','网络拓扑'];
    function msgSet(text,bad){msg.textContent=text;msg.hidden=!text;msg.className='enGuide'+(bad?' enBad':'');const local=body.querySelector('.nt-notice');if(local){local.hidden=msg.hidden;local.textContent=text;local.className=msg.className+' nt-notice';}}
    const words={enabled:'双入口',gateway:'前置网关',lan:'总部子网代理',endpoint:'公网 IPv4 / 域名',endpoint6:'WireGuard 公网 IPv6',wg:'WireGuard 地址',udp:'UDP 端口',mtu:'WireGuard MTU',et:'EasyTier 地址',tcp:'TCP 端口',etmtu:'EasyTier MTU',group:'EasyTier 网络名',pool:'预留地址池',compact:'汇总直填',share:'分公司互访',mobile:'终端跨站互访',secure:'安全握手',etudp:'EasyTier UDP',etws:'WebSocket',etwss:'WSS',etquic:'QUIC',etwg:'EasyTier WG',name:'站点名称',ip:'隧道 IPv4',key:'WireGuard 公钥',via6:'外层接入',nets:'业务网段'};
    const jq=JSON.stringify,clone=v=>JSON.parse(jq(v)),recent=v=>v&&v.age>=0&&v.age<=180;
    let repaint=null,lastLiveAt=new Date(),failed=false,activeBranch=null,base,planId=0,imported=false,toastTimer;
    const chip=(t,cls='')=>h('span',{class:'ec-chip '+cls},t);
    const mono=t=>h('span',{class:'ec-mono'},t||'—');
    const row=(...c)=>box('ec-row',...c);
    const pair=(...c)=>box('ec-between',...c);
    const block=(...c)=>box('ec-block',...c);
    const stack=(...c)=>box('ec-stack',...c);
    const note=(t,kind='')=>box('ec-note '+kind,glyph(kind==='orange'||kind==='red'?'warn':'info'),h('span',{},t));
    const title=(text,sub,actions)=>box('ec-title',box('',h('h3',{},text),sub?label(sub):null),actions);
    const act=(text,ic,fn,c='')=>{
        const el=btn('',fn,'ec-act '+c);
        if(ic)el.append(glyph(ic));if(text)el.append(text);return el;
    };
    const sym=(name,text,fn)=>{
        const el=act('',name,fn,'ec-icon');
        el.title=text;el.setAttribute('aria-label',text);return el;
    };
    const markIcon=(name,kind='')=>box('ec-glyph '+kind,glyph(name,19));
    function notice(t,bad=false){
        let activeDialog=root.querySelector('dialog[open]');
        if(activeDialog){const line=activeDialog.querySelector('.ec-alert');if(line){line.hidden=false;line.replaceChildren(note(t,bad?'red':''));return;}}
        const f=root.querySelector('.ec-toast');if(!f)return;
        f.replaceChildren(glyph(bad?'warn':'ok',19),h('span',{},t),sym('close','关闭通知',()=>f.hidden=true));
        f.hidden=false;f.classList.toggle('ec-err',bad);
        clearTimeout(toastTimer);toastTimer=setTimeout(()=>f.hidden=true,bad?10000:4200);
    }
    async function copy(text){
        if(!text)return;
        try{
            if(navigator.clipboard&&window.isSecureContext)await navigator.clipboard.writeText(text);
            else{
                const el=h('textarea',{style:'position:fixed;left:0;top:0;opacity:0;pointer-events:none'},text);
                (root.querySelector('dialog[open]')||root).append(el);
                try{el.select();if(!document.execCommand('copy'))throw Error();}finally{el.remove();}
            }
            notice('已复制到剪贴板');
        }catch(e){notice('复制失败，请手动选择并复制。',true);}
    }
    const cp=(t,what)=>sym('copy','复制'+what,()=>copy(t));
    const kv=(name,value,withCopy=false)=>box('ec-kv',h('span',{},name),box('ec-val',typeof value==='string'?mono(value):value,withCopy&&value?cp(value,name):null));
    function lookup(placeholder,fn,val=''){
        const i=h('input',{type:'search',placeholder,'aria-label':placeholder,autocomplete:'off'});
        i.value=val;i.oninput=()=>fn(i.value.trim().toLowerCase());
        return box('ec-search',glyph('search',16),i);
    }
    function pills(options,selected,change){
        const el=box('ec-seg');
        for(const [v,s] of options){
            const b=btn(s,()=>{for(const x of el.children)x.setAttribute('aria-pressed',String(x===b));change(v);});
            b.setAttribute('aria-pressed',String(v===selected));el.append(b);
        }
        return el;
    }
    const blank=(title,why,action)=>box('ec-empty',markIcon('search'),h('h4',{},title),label(why),action);
    function table(headers,rows,cls=''){
        return box('ec-table '+cls,h('table',{},h('thead',{},h('tr',{},headers.map(x=>h('th',{scope:'col'},x)))),
            h('tbody',{},rows.map(items=>h('tr',{},items.map((x,i)=>h('td',{'data-label':typeof headers[i]==='string'?headers[i]:headers[i].textContent},x)))))));
    }
    const dot=(state,caption)=>chip(caption,'ec-dot '+state);
    const proto=x=>chip(x,x==='IPv6'?'purple':'blue');
    const nameCell=(b,go)=>row(device('wg',36),go?btn(b.name||'未命名',go,'ec-link'):h('strong',{},b.name||'未命名'));
    const matches=(b,v)=>[b.name,b.ip,...b.nets].join(' ').toLowerCase().includes(v);
    const tags=nets=>box('ec-tags',nets.map(x=>chip(mono(x))));
    const emptyVal=v=>v==null||v===''?'未设置':Array.isArray(v)?v.join('、'):v;
    function display(k,v){
        if(['enabled','compact','share','mobile','secure'].includes(k))return v==='1'?'开启':'关闭';
        if(k==='via6')return v==='1'?'IPv6':'IPv4';
        return emptyVal(v);
    }
    function changes(){
        const found=[];
        function compare(scope,a,b,fields){
            for(const k of fields)if(jq(a[k]??'')!==jq(b[k]??''))found.push([scope,words[k],display(k,a[k]),display(k,b[k])]);
        }
        compare('总部',base,cfg,Object.keys(words).slice(0,22));
        const old=base.branches,used=new Set();
        cfg.branches.forEach((b,i)=>{
            let j=sourceSites.indexOf(b);
            if(j<0&&imported)j=old.findIndex((o,k)=>!used.has(k)&&o.key===b.key);
            if(j<0)found.push([b.name,'新增站点','—',[b.ip,b.via6==='1'?'IPv6':'IPv4',...b.nets,b.key].join(' · ')]);
            else{
                used.add(j);compare(old[j].name,old[j],b,['name','ip','key','nets','via6']);
                if(i!==j)found.push([b.name,'参数表接口编号','wg'+(j+1),'wg'+(i+1)]);
            }
        });
        old.forEach((b,i)=>{if(!used.has(i))found.push([b.name,'移除站点',[b.ip,...b.nets].join(' · '),'解除授权']);});
        return found;
    }
    function mark(){
        const delta=changes();changed=delta.length>0;msgSet('');
        footer.hidden=!changed;
        draft.replaceChildren(glyph('edit'),h('strong',{},delta.length+' 项修改待应用'),label('当前仅保存在此页面'));
        root.querySelectorAll('[data-dirty]').forEach(el=>el.hidden=!changed);
        root.querySelectorAll('.nt-formbar .enPrimary').forEach(el=>el.disabled=!changed);
    }
    function overlay(heading,sub,kind=''){
        const previousNotice=root.querySelector('.ec-toast');if(previousNotice)previousNotice.hidden=true;
        const dlg=h('dialog',{class:'ec-modal '+kind,'aria-label':heading});
        const area=box('ec-dialogbody'),alert=box('ec-alert'),actions=box('ec-dactions');
        alert.hidden=true;
        const exit=()=>{if(!busy)dlg.close();};
        const x=sym('close','关闭窗口',exit);
        dlg.append(box('ec-dhead',box('',h('h3',{},heading),label(sub)),x),area,alert,actions);
        dlg.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
        dlg.addEventListener('close',()=>dlg.remove());
        root.append(dlg);dlg.showModal();
        return {dlg,area,actions,alert,exit};
    }
    function ask(heading,explain,yes,fn){
        const o=overlay(heading,'请核对操作范围');
        o.area.append(note(explain,'orange'));
        o.actions.append(btn('取消',o.exit),btn(yes,()=>{o.exit();fn();},'ec-danger'));
    }
    function controlsDisabled(scope,state){
        scope.querySelectorAll('button,input,textarea,select').forEach(el=>{
            if(state&&!el.disabled){el.dataset.busy='1';el.disabled=true;}
            else if(!state&&el.dataset.busy){delete el.dataset.busy;el.disabled=false;}
        });
    }

    function field(obj,k,title,help,full){
        let area=k==='nets',input=h(area?'textarea':'input',area?{rows:2}:{type:'text',autocomplete:'off'});
        input.value=area?obj[k].join('\n'):obj[k]||'';
        input.oninput=()=>{obj[k]=area?input.value.split(/[\s,，]+/).filter(Boolean):k==='pool'?input.value.trim().replace(/，/g,','):input.value.trim();mark(true);};
        return h('label',{class:full?'enFull':''},title,input,help?label(help):null);
    }
    function toggle(k,title,owner=cfg){
        return h('label',{class:'enToggle'},h('input',{type:'checkbox',checked:owner[k]==='1',onchange:e=>{owner[k]=e.target.checked?'1':'0';mark(true);}}),title);
    }
    let rateHistory=[],lastCounters=null;
    function metrics(){
        flag.classList.toggle('enGray',failed||!live.ok||!live.wg||!live.et);
        flag.textContent=failed?'状态更新失败':!live.ok?'状态未知':live.wg&&live.et?'双入口已启动':live.wg||live.et?'部分运行':'未启动';
        const p=Object.values(live.peers||{}),sum=k=>p.reduce((n,v)=>n+(v[k]||0),0);
        const point={t:live.tick,rx:sum('rx'),tx:sum('tx')},age=point.t-lastCounters?.t;
        if(!lastCounters||age<0||age>16||point.rx<lastCounters.rx||point.tx<lastCounters.tx)rateHistory=[];
        if(age>=.25&&age<=16&&point.rx>=lastCounters.rx&&point.tx>=lastCounters.tx){
            rateHistory.push({t:point.t,rx:(point.rx-lastCounters.rx)*8/age,tx:(point.tx-lastCounters.tx)*8/age});
            rateHistory=rateHistory.slice(-40);
        }
        lastCounters=point;
    }
    const liveLabel=()=>h('span',{class:'ec-timestamp'},failed?'更新失败 · 显示上次采样':'更新于 '+lastLiveAt.toLocaleTimeString('zh-CN',{hour12:false}));
    function stat(name,ic,value,foot,kind){
        return box('ec-stat',row(markIcon(ic,kind),box('',label(name),h('strong',{},value))),label(foot));
    }
    function launchCard(b){
        if(!b||!cfg.branches.includes(b)){notice('此站点已从草稿移除，请先核对分公司列表。',true);return;}
        activeBranch=b;goto(3);
    }
    function trafficLines(samples){
        const max=Math.max(1,...samples.map(x=>Math.max(x.rx,x.tx)));
        function render(k,color,title){
            const g=S('svg',{viewBox:'0 0 420 40',preserveAspectRatio:'none','aria-hidden':'true'});
            const start=samples[0]?.t||0,span=Math.max(1,(samples.at(-1)?.t||0)-start);
            for(let x=0;x<=420;x+=70)g.append(S('path',{d:'M'+x+' 0v40',stroke:'#ebf0f7','vector-effect':'non-scaling-stroke'}));
            g.append(S('path',{d:'M0 39H420 M0 20H420',stroke:'#e0e9f5','stroke-dasharray':'4 4'}));
            const d=samples.map((v,i)=>(i?'L':'M')+((v.t-start)*420/span).toFixed(1)+' '+(38-32*v[k]/max).toFixed(2)).join('');
            if(samples.length>1)g.append(S('path',{d:d+' L420 40H0Z',fill:color,'fill-opacity':.10}),S('path',{d,fill:'none',stroke:color,'stroke-width':1.8,'vector-effect':'non-scaling-stroke'}));
            return box('ec-spark',box('',label(title),h('strong',{style:'color:'+color},fmtRate(samples.at(-1)?.[k]))),samples.length>1?g:label('正在采集流量变化…'));
        }
        return box('ec-sparks',render('rx','#087e72','↓ 总部接收'),render('tx','#2464d4','↑ 总部发送'),
            pair(label(samples.length>1?'最近 '+Math.round(samples.at(-1).t-samples[0].t)+' 秒':'每 3 秒更新'),label(samples.length?'峰值 '+fmtRate(max):'等待采样')));
    }


    const guide=s=>box('enGuide',s);
    let topo=null, sourceSites=[], pending=false, lastFetch=0;
    function topology(){
        const nodes=new Map(), rendered=new Map(), links=new Map(), series=new Map();
        let snap=null, flowData=[], page=0, clientPage=0, active=null, focusPair=null, hover=null;
        let stopped=false,failed=false,edit=false,drawId=0,pageCount=1,shown=[],signature='',stale=false;
        let lastLive=0, stampTime='—', allPairs=false;
        const button=(name,title,fn,caption='')=>{
            const b=btn(icon(name),fn,'nt-ic');
            b.title=title;b.setAttribute('aria-label',title);
            if(caption)b.append(caption);
            return b;
        };
        const search=h('input',{type:'search',placeholder:'搜索站点、IP 或网段','aria-label':'搜索站点、IP 或网段',oninput:()=>{page=clientPage=0;focusPair=null;close();rebuild();}});
        const counts=box('nt-tag'), stamp=box('nt-stamp');
        const pause=button('pause','暂停采样',()=>{
            stopped=!stopped;
            pause.replaceChildren(icon(stopped?'play':'pause'));
            pause.title=stopped?'继续采样':'暂停采样';pause.setAttribute('aria-label',pause.title);
            if(!stopped){snap=null;refresh(true);}
            statusLine();lines();
        });
        const expand=button('expand','切换全屏',async()=>{
            try{if(document.fullscreenElement)await document.exitFullscreen();else await body.requestFullscreen();}
            catch(e){msgSet('浏览器不支持全屏，建议按 F11。',true);}
        });
        const bar=box('nt-bar',box('nt-inline',icon('map',20),h('h3',{},'全网视图'),counts),
            box('nt-tools',addDevice(),box('nt-search',icon('search'),search),pause,expand));
        const svg=S('svg',{class:'nt-grid','aria-hidden':'true'});
        const left=box('nt-left'),right=box('nt-right'),mid=box('nt-mid'),plane=box('nt-plane',svg,left,mid,right);
        const key=(s,c)=>box('nt-key',h('i',{style:'border-top:'+c}),s);
        const legends=box('nt-inline',key('WireGuard','2px solid #75a3de'),key('EasyTier','2px solid #a584dd'),key('LAN','2px solid #63b4a8'),key('前置路由','2px dashed #9dabbc'));
        const pager=box('nt-pages'),clientPager=box('nt-pages');
        const legend=box('nt-legend',legends,box('nt-inline',h('span',{class:'nt-rx'},'↓ 总部接收'),h('span',{class:'nt-tx'},'↑ 总部发送')),clientPager,pager,stamp);
        const panel=box('nt-panel'),graph=box('nt-graph',plane,legend),layout=box('nt-layout',box('nt-wrap',graph),panel);
        panel.hidden=true;
        const flowHead=box('nt-foot'),flowBody=box('nt-pairs');
        const flowWrap=box('nt-flows',flowHead,flowBody);
        body.classList.add('nt-shell');
        body.replaceChildren(bar,layout,flowWrap);
        let perPage=plane.getBoundingClientRect().width>685?4:1;
        const observer=new ResizeObserver(()=>{
            const per=plane.getBoundingClientRect().width>685?4:1;
            if(per!==perPage){
                clientPage=Math.floor(clientPage*perPage/per);perPage=per;
                if(nodes.size)rebuild();
            }
            schedule();
        });
        observer.observe(plane);
        function schedule(){cancelAnimationFrame(drawId);drawId=requestAnimationFrame(lines);}
        function statusLine(){
            stamp.textContent=failed?'采样失败 · 等待重试':stopped?'已暂停 · '+stampTime:stale?'等待采样':'每 3 秒 · '+stampTime;
            stamp.classList.toggle('stopped',stopped||failed||stale);
        }
        function sample(d){
            if(stopped||!body.isConnected&&snap)return;
            failed=!d.ok;
            if(failed){statusLine();lines();return;}
            const dt=d.tick-(snap?.tick||0);
            const ok=snap&&dt>0.15&&dt<12;
            if(!ok)series.clear();
            function diff(a,b){
                return ok&&Number.isFinite(a)&&Number.isFinite(b)&&a>=b?(a-b)*8/dt:null;
            }
            function store(id,cur,prev){
                const list=series.get(id)||[];
                list.push({rx:diff(cur?.rx,prev?.rx),tx:diff(cur?.tx,prev?.tx)});
                if(list.length>21)list.shift();
                series.set(id,list);
            }
            const old=new Map((snap?.clients||[]).map(e=>[e.ip,e]));
            nodes.clear();
            const cfg0=setup.config,sites=cfg0.branches||[],w=d.peers||{};
            const add=(id,kind,name,sub,state,data,extra={})=>nodes.set(id,{id,kind,name,sub,state,data,...extra});
            add('edge','edge','前置网关',cfg0.gateway||setup.local?.gw||'未设置','cfg',null);
            add('lan','lan','总部办公网',setup.lan||cfg0.lan||'未连接',d.lan?'ok':'wait',d.lan);
            store('lan',d.lan,snap?.lan);
            let seen=0,rx=0,tx=0;
            sites.forEach((b,i)=>{
                const k='w'+b.ip,v=w[b.key],up=d.wg&&v&&v.age>=0&&v.age<=180;
                if(up)seen++;
                rx+=v?.rx||0;tx+=v?.tx||0;
                add(k,'wg',b.name,b.nets[0]+(b.nets.length>1?' +'+(b.nets.length-1):''),up?'ok':'wait',v,{b,i,proto:v?.transport||(b.via6==='1'?'IPv6':'IPv4')});
                store(k,v,snap?.peers?.[b.key]);
            });
            const clients=d.clients||[];
            for(const c of clients){
                const k='e'+c.ip;
                add(k,'et',c.name||c.ip,c.ip,'ok',c,{client:c});
                store(k,c,old.get(c.ip));
            }
            if(!clients.length)add('et','et','EasyTier',d.et_error?'采集失败':d.et?'暂无终端':'未启动','wait',null);
            const wgTotals={rx,tx};
            add('hq','hq','总部网关',setup.local?.addr||'未就绪',d.et&&d.wg?'ok':'wait',wgTotals);
            store('hq',wgTotals,snap?.wgTotals);
            for(const id of series.keys())if(!nodes.has(id))series.delete(id);
            counts.textContent=seen+'/'+sites.length+' 分公司 · '+clients.length+' 终端';
            flowData=[];
            for(const [k,f] of Object.entries(d.flow?.pairs||{})){
                if(!nodes.has(f.from)||!nodes.has(f.to))continue;
                const prior=snap?.flow?.pairs?.[k];
                let a=diff(f.forward,prior?.forward),b=diff(f.reply,prior?.reply);
                if(ok&&f.entries&&prior?.entries){
                    a=0;b=0;
                    for(const [id,values] of Object.entries(f.entries)){
                        const prev=prior.entries[id]||[0,0];
                        a+=diff(values[0],prev[0])||0;
                        b+=diff(values[1],prev[1])||0;
                    }
                }
                if(a>0||b>0)flowData.push({...f,k,a,b});
            }
            flowData.sort((x,y)=>(y.a+y.b)-(x.a+x.b));
            snap={...d,wgTotals};
            lastLive=Date.now();stale=false;stampTime=new Date(lastLive).toLocaleTimeString('zh-CN',{hour12:false});
            statusLine();
            if(active&&!nodes.has(active))close();
            if(focusPair&&!focusPair.every(id=>nodes.has(id)))focusPair=null;
            rebuild();updatePanel();
        }
        function rates(id){const a=series.get(id);return a?.[a.length-1]||{};}
        function node(n){
            const dot=h('span',{class:'nt-status '+n.state});
            const ttl=n.state==='cfg'?'仅配置':n.kind==='wg'?(n.state==='ok'?'180 秒内握手':'无近期握手'):n.state==='ok'?'已连接':'待确认';
            const title=n.name+' · '+n.sub+' · '+ttl;
            const el=h('button',{class:'nt-node',type:'button','data-node':n.id,title,'aria-label':title,
                onclick:()=>select(n.id),onpointerenter:()=>{hover=n.id;highlight();},onpointerleave:()=>{hover=null;highlight();}});
            if(n.kind==='hq')el.append(h('span',{class:'nt-caption'},'EASYNET  /  HQ'));
            el.append(h('span',{class:'nt-device'},device(n.kind,n.kind==='hq'?91:47),dot),
                h('span',{class:'nt-desc'},h('span',{class:'nt-name'},h('span',{},n.name),
                n.proto?h('span',{class:'nt-type'+(n.proto==='IPv6'?' v6':'')},n.proto):null),h('span',{class:'nt-sub'},n.sub)));
            if(n.kind==='wg')el.append(h('span',{class:'nt-rates'}));
            rendered.set(n.id,el);return el;
        }
        function pagination(target,index,total,change,prefix){
            target.hidden=total<=1;
            if(target.hidden)return;
            const prev=button('prev','上一页'+prefix,()=>change(index-1)),next=button('next','下一页'+prefix,()=>change(index+1));
            prev.disabled=index===0;next.disabled=index>=total-1;
            target.replaceChildren(prev,prefix+' '+(index+1)+' / '+total,next);
        }
        function rebuild(){
            const q=search.value.trim().toLowerCase(),items=[...nodes.values()];
            const matches=n=>[n.name,n.sub,n.b?.ip,n.proto,...(n.b?.nets||[])].join(' ').toLowerCase().includes(q);
            const sites=items.filter(n=>n.kind==='wg'&&matches(n));
            const clients=items.filter(n=>n.kind==='et').sort((a,b)=>a.sub.localeCompare(b.sub,undefined,{numeric:true}));
            const wanted=clients.filter(matches);
            const clientList=wanted.length?wanted:clients;
            const clientPages=Math.max(1,Math.ceil(clientList.length/perPage));
            const focusIndex=clientList.findIndex(n=>focusPair?.includes(n.id)||active===n.id);
            clientPage=focusIndex>=0?Math.floor(focusIndex/perPage):Math.min(clientPages-1,clientPage);
            pageCount=Math.max(1,Math.ceil(sites.length/6));page=Math.min(page,pageCount-1);
            shown=focusPair&&sites.length>6?sites.filter(n=>focusPair.includes(n.id)):sites.slice(6*page,6*page+6);
            const visibleClients=clientList.slice(clientPage*perPage,(clientPage+1)*perPage);
            const leftNodes=[nodes.get('edge'),nodes.get('lan'),...visibleClients];
            const group=[...leftNodes,nodes.get('hq'),...shown];
            const code=JSON.stringify([focusPair,perPage,clientPages,clientPage,pageCount,group.map(n=>[n.id,n.state,n.name,n.sub,n.proto]),q]);
            if(code!==signature){
                signature=code;rendered.clear();hover=null;
                left.classList.toggle('nt-multi',visibleClients.length>1);
                left.replaceChildren(...leftNodes.map(node));
                mid.replaceChildren(node(nodes.get('hq')));
                right.replaceChildren(...shown.map(node));
                if(!shown.length)right.append(box('nt-noresult',focusPair?'当前路径不经过分公司':q?'没有匹配的分公司':'尚未添加分公司',!q&&!focusPair?btn('管理分公司',()=>goto(2)):null));
                pagination(pager,page,focusPair?1:pageCount,i=>{page=i;signature='';rebuild();},'分公司');
                pagination(clientPager,clientPage,focusPair?1:clientPages,i=>{if(active&&nodes.get(active)?.kind==='et')close();clientPage=i;signature='';rebuild();},'终端');
                schedule();
            }
            for(const n of shown){
                const v=rates(n.id);rendered.get(n.id).querySelector('.nt-rates').replaceChildren(...rateText(v.rx,v.tx));
            }
            renderFlow();highlight();animate();
        }
        function highlight(){
            const keep=focusPair||(hover?[hover]:active?[active]:[]);
            const on=keep.length&&!keep.includes('hq');
            for(const [id,el] of rendered){
                const hi=keep.includes(id)||(id==='lan'&&keep.includes('edge'))||id==='hq';
                el.classList.toggle('chosen',active===id);
                el.classList.toggle('hi',!!on&&hi);
                el.classList.toggle('dim',!!on&&!hi);
                el.setAttribute('aria-expanded',String(active===id));
            }
            for(const [id,l] of links){
                const hi=keep.includes(id)||(id==='lan'&&keep.includes('edge'));
                l.g.classList.toggle('dim',!!on&&!hi);l.path.classList.toggle('hi',!!on&&hi);
            }
        }
        function animate(){
            for(const [id,l] of links){
                const v=rates(id);
                for(const [key,line] of [['rx',l.rx],['tx',l.tx]]){
                    const value=v[key];
                    if(!value||stopped||failed||stale){line.style.display='none';continue;}
                    line.style.display='';line.style.animationDuration=(value>1e6?1.05:value>1e4?1.65:2.5)+'s';
                }
            }
        }
        function lines(){
            if(!plane.isConnected)return;
            const b=plane.getBoundingClientRect();
            if(!b.width||!b.height)return;
            const mobile=b.width<=685,fragment=document.createDocumentFragment();
            function bounds(id){
                const e=rendered.get(id),r=(id==='hq'&&!mobile?e.querySelector('.nt-device'):e).getBoundingClientRect();
                return {x:r.left-b.left,y:r.top-b.top,r:r.right-b.left,b:r.bottom-b.top,cx:r.left-b.left+r.width/2,cy:r.top-b.top+r.height/2};
            }
            const hub=bounds('hq'),lan=bounds('lan');
            links.clear();
            for(const [id] of rendered){
                if(id==='hq')continue;
                const n=nodes.get(id),t=bounds(id);
                let d;
                if(id==='edge'){
                    d=mobile?'M'+lan.x+' '+lan.cy+'H'+t.r:'M'+lan.cx+' '+lan.y+'V'+t.b;
                }else if(mobile&&n.kind==='wg'){
                    const x=t.x-17;
                    d='M'+hub.x+' '+hub.cy+' H'+(x+8)+' q-8 0 -8 8 V'+(t.cy-8)+' q0 8 8 8 H'+t.x;
                }else if(mobile){
                    d='M'+hub.cx+' '+hub.y+' C'+hub.cx+' '+(hub.y-20)+' '+t.cx+' '+(t.b+20)+' '+t.cx+' '+t.b;
                }else{
                    const rightward=n.kind==='wg',x0=rightward?hub.r:hub.x,x1=rightward?t.x:t.r;
                    const span=x1-x0,dy=t.cy-hub.cy;
                    const y0=hub.cy+Math.min(35,Math.max(-35,dy*.23));
                    d='M'+(x0+(rightward?-1:1)*Math.abs(y0-hub.cy)*.5)+' '+y0+' C'+(x0+span*.49)+' '+y0+' '+(x0+span*.50)+' '+t.cy+' '+x1+' '+t.cy;
                }
                const path=S('path',{class:'nt-wire '+n.kind+' '+n.state,d});
                const rx=S('path',{class:'nt-run in',pathLength:100,d});
                const tx=S('path',{class:'nt-run',pathLength:100,d});
                const g=S('g',{'data-link':id},path,tx,rx);
                fragment.append(g);links.set(id,{g,path,rx,tx});
            }
            svg.replaceChildren(fragment);highlight();animate();
        }
        function renderFlow(){
            const info=focusPair?focusPair.map(id=>nodes.get(id).name).join(' → 总部网关 → '):!snap?.flow?'无可用连接计数':snap?.flow.limited?'仅显示采样估算，部分连接已汇总或截取':'按连接跟踪估算 · 点击高亮路径';
            const reset=btn('显示全网',()=>{focusPair=null;rebuild();},'nt-ic');
            const extra=flowData.length>3?btn(allPairs?'收起':'全部 '+flowData.length,()=>{allPairs=!allPairs;renderFlow();},'nt-ic'):null;
            const head=box('nt-inline',icon('flow',18),h('h4',{},'站点间业务流'),h('span',{class:'nt-note'},info));
            flowHead.replaceChildren(head,box('nt-inline',focusPair?reset:null,extra));
            const list=focusPair?flowData.filter(f=>f.k===focusPair.join('>')):flowData.slice(0,allPairs?undefined:3);
            const els=list.map(f=>{
                const a=nodes.get(f.from).name,b=nodes.get(f.to).name;
                const chosen=focusPair?.join('>')===f.k;
                const x=btn(box('nt-inline',h('span',{class:'nt-ellip'},a),icon('arrow',14),h('span',{class:'nt-ellip'},b)),()=>{
                    close();search.value='';focusPair=chosen?null:[f.from,f.to];rebuild();
                },'nt-pair'+(chosen?' sel':''));
                x.title=a+' → '+b+' · '+f.sessions+' 条已应答连接 · 正向 / 回程';
                x.append(box('nt-rates',h('span',{class:'nt-tx'},'→ '+fmtRate(f.a)),h('span',{class:'nt-rx'},'← '+fmtRate(f.b))));
                return x;
            });
            flowBody.replaceChildren(...(els.length?els:[label(!snap?.flow?'未启用组网或连接跟踪计数不可用。':failed?'采样失败':series.get('hq')?.length<2?'正在比较两次采样…':'本次未观测到站点间双向连接的流量变化。')]));
        }

        const kv=(a,b)=>box('nt-kv',h('span',{},a),h('span',{},b||'—'));
        const content=box('nt-content');
        function select(id,editing=false){
            active=id;edit=editing;hover=null;focusPair=null;
            const n=nodes.get(id);
            panel.hidden=false;layout.classList.add('open');
            const title=box('nt-ident',device(n.kind,37),h('h3',{class:'nt-ellip'},n.name));
            const tabs=box('nt-section',btn('运行详情',()=>select(id),edit?'':'sel'),
              btn(n.kind==='et'?'接入设置':n.kind==='edge'?'网关设置':'节点配置',()=>select(id,true),edit?'sel':''));
            panel.replaceChildren(box('enRow',title,button('close','关闭详情',()=>{close();rendered.get(id)?.focus({preventScroll:true});})),tabs,content);
            if(edit)form(n);else updatePanel();
            panel.scrollTop=0;rebuild();schedule();
            if(window.innerWidth<760)layout.scrollIntoView({block:'start',behavior:'instant'});
        }
        function close(){
            active=null;edit=false;panel.hidden=true;panel.replaceChildren();content.replaceChildren();layout.classList.remove('open');highlight();schedule();
        }
        function detailButton(text,fn){return btn(text,fn,'nt-bigbtn');}
        function updatePanel(){
            if(!active||edit)return;
            const n=nodes.get(active),c=setup.config,v=n.data||{},rows=[];
            let scope='总部网关视角 · 接口收发';
            if(n.kind==='wg'){
                rows.push(kv('最近握手',v.age>=0?v.age+' 秒前':'尚无握手'),kv('外层传输',v.transport||'未确认'),kv('隧道地址',n.b.ip),kv('业务网段',n.b.nets.join(' · ')));
                scope='WireGuard · 含隧道心跳，握手不代表业务一定可达';
            }else if(n.kind==='hq'){
                rows.push(kv('单口旁挂',n.sub),kv('WireGuard',snap.wg?c.wg+' · UDP '+c.udp:'未启动'),kv('EasyTier',snap.et?c.et+' · TCP '+c.tcp:'未启动'),kv('分公司互访',c.share==='1'?'允许':'关闭'));
                scope='总部视角 · 全部 WireGuard 对端合计';
            }else if(n.kind==='edge'){
                rows.push(kv('前置网关',n.sub),kv('下一跳',setup.local?.addr),kv('WireGuard 映射','UDP '+c.udp),kv('EasyTier 映射','TCP '+c.tcp),
                    kv('公网 IPv4 / 域名',c.endpoint),kv('IPv6 入口',c.endpoint6||'未设置'),guide('仅显示总部登记的前置网关。未连接飞塔管理接口，无法读取运行状态或下发策略。'),
                    detailButton('查看静态路由与映射清单 →',()=>goto(5)));
            }else if(n.kind==='lan'){
                rows.push(kv('本机接口',setup.local?.dev),kv('实际网段',setup.lan),kv('代理网段',c.lan),kv('默认网关',setup.local?.gw));
                scope='LAN 接口总流量 · 包含管理访问与隧道外层';
            }else{
                rows.push(kv('网络名',c.group),kv('终端地址',v.ip),kv('路径',n.client?v.direct?'直连 · '+v.via:'经中继':'未连接'),kv('延迟',v.ms!=null?Number(v.ms).toFixed(2)+' ms':'—'),kv('丢包率',v.loss!=null?(v.loss*100).toFixed(2)+'%':'—'));
                scope='EasyTier · 仅直连提供独立计数，中继不推算速率';
            }
            if(n.kind!=='edge'){
                if(v.rx!=null&&v.tx!=null){
                    rows.push(historyChart(series.get(n.id)||[]),kv('累计接收 / 发送',bytes(v.rx)+' / '+bytes(v.tx)));
                }
                rows.push(label(scope));
            }
            rows.push(detailButton(n.kind==='et'?'配置总部 EasyTier 入口':n.kind==='edge'?'编辑总部登记参数':'编辑节点配置',()=>select(n.id,true)));
            if(n.kind==='wg')rows.push(detailButton('查看该站爱快参数 →',()=>{launchCard(sourceSites[n.i]);}));
            content.replaceChildren(...rows);
        }
        function form(n){
            const f=(k,t,help)=>field(cfg,k,t,help),forms=box('nt-edit');
            if(n.kind==='wg'){
                const b=sourceSites[n.i];
                if(!b||!cfg.branches.includes(b)){
                    content.replaceChildren(guide('草稿中已移除此站或已导入其他配置，请到分公司页核对。'),detailButton('管理分公司',()=>goto(2)));return;
                }
                forms.append(field(b,'name','站点名称'),field(b,'ip','隧道 IPv4'),toggle('via6','使用 IPv6 接入总部',b),
                    field(b,'nets','本站 LAN / VLAN','每行一个 CIDR'),field(b,'key','分公司 WireGuard 公钥','仅编辑总部记录。爱快端需另行同步。'));
            }else if(n.kind==='et'){
                forms.append(label('此处管理总部接入设置，远端客户端需单独配置。'),
                    f('group','EasyTier 网络名'),f('et','总部 EasyTier 地址'),f('tcp','TCP 端口'),f('etmtu','EasyTier MTU'),toggle('mobile','允许终端与分公司双向互访'));
            }else if(n.kind==='edge'){
                forms.append(label('编辑 EasyNet 中的前置参数。静态路由与端口映射需在前置路由器上配置。'),f('gateway','前置网关'),f('endpoint','公网 IPv4 或域名'),f('endpoint6','IPv6 地址或 AAAA 域名'),detailButton('查看静态路由与映射清单 →',()=>goto(5)));
            }else if(n.kind==='lan'){
                forms.append(label('代理网段应与实际 LAN 一致。修改物理接口地址需先停用插件。'),f('lan','总部子网代理'),f('gateway','前置网关'),f('pool','分公司预留池'),toggle('share','允许分公司 LAN 互访'));
            }else{
                forms.append(toggle('enabled','启用 WireGuard 与 EasyTier'),f('wg','WireGuard 地址'),f('udp','WireGuard UDP 端口'),f('mtu','WireGuard MTU'),f('et','EasyTier 地址'),f('tcp','EasyTier TCP 端口'),detailButton('全部总部设置 →',()=>goto(1)));
            }
            const notice=box('enGuide nt-notice');notice.hidden=true;
            const actions=box('nt-formbar',notice,btn('检查配置',()=>submit('test')),btn('保存并应用',()=>submit('apply'),'enPrimary'));
            actions.querySelector('.enPrimary').disabled=!changed;content.replaceChildren(forms,label('修改进入同一份草稿。应用会提交所有修改并重载网关。'),actions);
        }
        function esc(e){if(e.key==='Escape'&&!busy&&!root.querySelector('dialog[open]')){if(active)close();else if(focusPair){focusPair=null;rebuild();}}}
        document.addEventListener('keydown',esc);
        sample(live);
        return {
            sample, get paused(){return stopped;},
            tick(){if(!stopped&&lastLive&&Date.now()-lastLive>12000&&!stale){stale=true;statusLine();animate();}},
            dispose(){observer.disconnect();cancelAnimationFrame(drawId);document.removeEventListener('keydown',esc);body.classList.remove('nt-shell');}
        };
    }
    const inventory=call('inventory'),issueDevice=call('issue',['config']),issueStandard=call('sharedprofile',['config']),retireDevice=call('retire',['config']);
    const extPorts=[['etudp','UDP','UDP',11010],['etws','WS','TCP',11011],['etwss','WSS','TCP',11012],['etquic','QUIC','UDP',11013],['etwg','WG','UDP',11014]];
    const addDevice=(text='接入设备')=>act(text,'add',()=>joinDialog(),'enPrimary et-add');
    const fmtUntil=x=>x?new Date(x*1000).toLocaleString('zh-CN',{hour12:false}):'长期';
    function offerSettings(){
        const fields=box('enFields');
        for(const [k,proto,transport,hint] of extPorts){
            const x=field(cfg,k,proto+' · '+transport,'');
            x.querySelector('input').placeholder='关闭 · 建议 '+hint;fields.append(x);
        }
        return h('details',{class:'et-extras'},h('summary',{},'更多接入协议 · '+extPorts.filter(([k])=>cfg[k]).length+' 项已选'),
            label('填端口启用，留空关闭。应用后请同步飞塔的端口映射与策略。WG 是 EasyTier 节点协议，爱快仍使用原生 WireGuard。'),fields);
    }
    function terminalRoster(){
        const d=overlay('设备授权','查看已签发的配置与预留地址。','et-dialog');
        const load=async()=>{
            d.alert.hidden=true;
            d.area.replaceChildren(label('正在读取设备…'));
            try{
                const r=await inventory();
                if(!r.ok)throw Error(r.error);
                const entries=r.members.sort((a,b)=>a.ip.localeCompare(b.ip,undefined,{numeric:true}));
                const cards=entries.map(m=>{
                    const single=m.mode==='device',verb=single?'撤销凭证':'释放地址';
                    const remove=()=>ask(verb+' · '+m.name,single?'撤销后该设备将无法使用原凭证重新连接。已连接的会话可能需要片刻才会断开。':'仅移除本条预留记录，无法阻止持有共享密钥的设备再次连接。请确认该配置不再使用。',verb,async()=>{
                        try{
                            const a=await retireDevice(jq({id:m.id,release:!single}));
                            if(!a.ok)throw Error(a.error);
                            await load();notice(single?'已撤销设备凭证':'已释放预留地址');
                        }catch(e){notice(e.message||'无法处理，请刷新后重试',true);}
                    });
                    return box('et-member',device('et',34),box('et-about',row(h('strong',{},m.name),chip(single?'独立凭证':'共享密钥',single?'purple':'blue')),label(m.ip+'　·　'+(single?'到期 '+fmtUntil(m.until):'长期预留'))),btn(verb,remove,'ec-remove'));
                });
                d.area.replaceChildren(pair(h('strong',{},'已登记 '+entries.length+' 台'),chip('在线 '+r.online+' 台','green')),
                    ...(cards.length?cards:[blank('暂无签发记录','通过接入向导生成的设备会出现在这里。',null)]),
                    note('在线数量包含手动接入的设备。地址预留只用于防止重复分配，不绑定设备身份。'));
            }catch(e){d.area.replaceChildren(note(e.message||'读取失败','orange'));}
        };
        d.actions.append(btn('关闭',d.exit),act('新增设备','add',()=>{d.exit();joinDialog();},'enPrimary'));load();
    }
    function joinDialog(){
        if(changed){notice('请先应用或撤销当前草稿，再生成设备配置。',true);return;}
        if(!window.isSecureContext&&!['localhost','127.0.0.1','[::1]'].includes(location.hostname)){
            notice('接入配置包含敏感信息，请使用 HTTPS 或本机回环地址登录。',true);return;
        }
        const w=overlay('接入 EasyTier 设备','使用总部当前生效的网络参数。','et-dialog');
        let pendingIssue=false,secretText='',timer=0,qrEl=null;
        const clean=()=>{secretText='';clearTimeout(timer);w.area.replaceChildren();w.actions.replaceChildren();};
        w.dlg.addEventListener('close',clean,{once:true});
        w.dlg.addEventListener('cancel',e=>{if(pendingIssue)e.preventDefault()});
        w.dlg.addEventListener('click',e=>{if(pendingIssue){e.preventDefault(); e.stopPropagation();}},true);
        const goSettings=()=>{w.exit();jumpHQ(2);};
        const select=(name,choices,value)=>{
            const e=h('select',{'aria-label':name},choices.map(([val,t])=>h('option',{value:val},t)));
            e.value=value;return e;
        };
        const input=(name,max=32)=>h('input',{type:'text','aria-label':name,autocomplete:'off',maxlength:max,spellcheck:'false'});
        const line=(title,control)=>h('label',{class:'et-field'},title,control);
        w.area.append(label('正在查询可用地址…'));
        inventory().then(r=>{
            if(!w.dlg.open)return;
            if(!r.ok)throw Error(r.error||'请使用有写入权限的管理员账号。');
            const p=r.profile,secure=p.secure==='1',methods=Object.keys(p.offers);
            const nm=input('设备名称'),ip=input('虚拟 IPv4',15),other=input('节点地址',512);
            ip.value=r.ip;nm.placeholder='例如 Shanghai-Laptop';
            nm.value=r.ip?'Device-'+r.ip.split('.').slice(-2).join('-'):'';
            const term=select('有效期',[['1','1 天'],['7','7 天'],['30','30 天'],['90','90 天'],['365','365 天']],'30');
            const route=select('接入路径',[['direct','总部直连'],['multi','总部 + 备用节点'],['manual','自定义节点'],['public','共享节点'],['solo','独立运行'],['web','Web 控制台']],'direct');
            const proto=select('连接协议',methods.map(k=>[k,k.toUpperCase()+(k==='tcp'?' · 默认':'')]),'tcp');
            const consent=h('input',{type:'checkbox','aria-label':'确认导出共享密钥'});
            let kind='shared';
            const choose=(n,icon,t,s)=>btn(box('et-option',markIcon(icon),box('',h('strong',{},t),label(s))),()=>{kind=n;update();},'et-choice');
            const a=choose('device','shield','独立凭证','限时授权，可单独撤销'),b=choose('shared','nodes','标准 TOML','粘贴到 GUI 或导入文件');
            a.disabled=!secure;
            const pathHint=box(''),fields=box('et-form',line('设备名称',nm),line('虚拟 IPv4',ip)),options=box('et-form'),extra=box('et-more'),warnings=box('et-warnings');
            const advMtu=input('终端 MTU',4);advMtu.value=p.mtu;
            const draftText=h('pre',{class:'et-draft','aria-label':'实时 TOML 预览'});
            const previewBox=h('details',{class:'et-preview'},h('summary',{},'高级选项与实时预览'),line('终端 MTU · 1280–1500',advMtu),label('预览不签发凭证，密钥位置用占位符表示。'),draftText);
            function draftPreview(){
                const k=route.value,solo=k==='solo';
                previewBox.hidden=k==='web';
                const peers=['direct','multi'].includes(k)?[p.offers[proto.value]]:[];
                if(!['direct','solo','web'].includes(k))peers.push(...other.value.trim().split(/[\s,，]+/).filter(Boolean));
                const name=nm.value.trim()||'Device';
                draftText.textContent=(!solo&&kind==='device'?'# 启动时还需 ET_CREDENTIAL\n':'')+deviceFile({
                    name,ip:ip.value.trim()+'/'+p.et.split('/')[1],mode:solo?'solo':kind,localKey:'<签发时生成>',localPub:'<签发时生成>',token:'<生成时填入>'
                },{...p,group:solo?name+'-net':p.group,secure:solo?'0':p.secure,mtu:advMtu.value},[...new Set(peers)],k);
            }
            for(const f of [nm,ip,other,advMtu])f.addEventListener('input',draftPreview);
            const generate=act('生成配置','next',()=>submitJoin(false)),fast=act('生成并复制','copy',()=>submitJoin(true),'enPrimary');
            const row1=box('et-options',b,a),registry=act('设备授权','list',()=>{w.exit();terminalRoster();},'ec-link');
            const address=box('et-profile',device('hq',40),box('et-grow',h('strong',{},p.group),label(p.et+'　·　MTU '+p.mtu)),dot('green',p.mobile==='1'?'总部与分公司':'总部办公网'));
            function update(){
                w.alert.hidden=true;
                const k=route.value,web=k==='web',solo=k==='solo',local=web||solo;
                if(k==='public')kind='shared';
                if(kind==='device'&&proto.value==='wg')proto.value='tcp';
                for(const opt of proto.options)opt.disabled=opt.value==='wg'&&kind==='device';
                a.disabled=!secure||k==='public';a.setAttribute('aria-pressed',String(kind==='device'));b.setAttribute('aria-pressed',String(kind==='shared'));
                row1.hidden=local;fields.hidden=web;address.hidden=local;
                options.replaceChildren(line('接入路径',route));
                if(['direct','multi'].includes(k))options.append(line('连接协议',proto));
                if(kind==='device'&&!local)options.append(line('有效期',term));
                const warn=[];
                if(!secure&&!local)warn.push(note('总部使用兼容模式。独立凭证要求所有设备启用安全握手。','orange'));
                extra.replaceChildren();
                if(!['direct','solo'].includes(k)){
                    other.placeholder=web?'udp://controller.example.com:22020/your-account':'tcp://node.example.com:11010';
                    extra.append(line(web?'已部署的控制台地址':k==='public'?'可信共享节点':k==='multi'?'备用入口，可用逗号分隔':'节点 URL，可用逗号分隔',other));
                }
                if(!local){
                    if(kind==='shared')warn.push(h('label',{class:'et-check'},consent,h('span',{},'允许在配置中包含总部网络共享密钥。持有者可加入网络，无法单独撤销。')));
                    else warn.push(label('仅供一台设备同时使用，到期后需重新签发。2.6.4 请用生成的启动命令。'));
                }
                if(web)warn.push(note('生成 -w 启动命令。控制台需另外部署并配置网络，不会向控制台传送总部密钥。'));
                if(solo)warn.push(note('生成新的独立网络，监听本机 TCP 11010。不会自动接入总部，也不占用总部地址。'));
                if(k==='public')warn.push(note('共享节点只负责发现或中继。总部需接入同一共享节点才能经它互访。','orange'));
                if(k==='manual'||k==='multi')warn.push(label('仅使用你信任的入口。同一网络可配置多个节点，客户端会同时尝试连接。'));
                warnings.replaceChildren(...warn);
                pathHint.replaceChildren(...(['direct','multi'].includes(k)?[pair(mono(p.offers[proto.value]),act('协议设置','slider',goSettings,'ec-link'))]:[]));
                draftPreview();fast.disabled=generate.disabled=kind==='shared'&&!local&&!consent.checked;
            }
            consent.onchange=update;proto.onchange=update;route.onchange=()=>{other.value='';update();};
            w.area.replaceChildren(address,row1,fields,options,pathHint,extra,previewBox,warnings);
            w.actions.replaceChildren(registry,box('et-grow'),generate,fast);update();
            function validURL(v,web){
                if(!/^(tcp|udp|ws|wss|quic|wg):\/\/(\[[a-fA-F0-9:.]+\]|[a-zA-Z0-9.-]+):[1-9][0-9]{0,4}(\/[a-zA-Z0-9_.-]+)?$/.test(v))return false;
                try{const x=new URL(v);if(web)return ['tcp:','udp:','ws:','wss:'].includes(x.protocol)&&x.pathname.length>1;
                    return !x.pathname.replace('/','')&&(kind!=='device'||x.protocol!=='wg:');}catch(e){return false;}
            }
            async function submitJoin(fastCopy){
                if(pendingIssue||generate.disabled)return;
                const k=route.value,web=k==='web',solo=k==='solo',name=nm.value.trim();
                if(!web&&!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,31}$/.test(name))return notice('设备名请用 1–32 位英文、数字、点、短横线或下划线。',true);
                let peers=['direct','multi'].includes(k)?[p.offers[proto.value]]:[];
                if(!['direct','solo'].includes(k)){
                    const list=other.value.trim().split(/[\s,，]+/);
                    if(list.length>(web||k==='public'?1:6)||!list.every(v=>validURL(v,web)))return notice(web?'请输入带账号路径的控制台 URL。':'请输入有效的节点 URL。WG 传输只适用于标准配置。',true);
                    peers=[...new Set([...peers,...list])];
                }
                if(web)return result({name:'EasyTier-Web',mode:'web'},p,peers,k,fastCopy);
                if(!/^[0-9]{4}$/.test(advMtu.value)||+advMtu.value<1280||+advMtu.value>1500)return notice('终端 MTU 请填 1280 至 1500。',true);
                const picked={...p,mtu:advMtu.value};
                if(solo){
                    const octets=ip.value.split('.'),size=2**(32-Number(p.et.split('/')[1])),off=octets.reduce((s,x)=>s*256+Number(x),0)%size;if(octets.length!==4||octets.some(t=>!/^\d{1,3}$/.test(t)||+t>255||String(+t)!==t)||!off||off===size-1||!(octets[0]==='10'||octets[0]==='172'&&+octets[1]>=16&&+octets[1]<=31||octets[0]==='192'&&octets[1]==='168'))return notice('请填写私有虚拟 IPv4 地址。',true);
                    const token=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('');
                    return result({name,ip:ip.value+'/'+p.et.split('/')[1],mode:'solo',token},{...picked,group:name+'-net',secure:'0'},[],k,fastCopy);
                }
                pendingIssue=true;controlsDisabled(w.dlg,true);w.alert.hidden=true;
                try{
                    const fn=kind==='shared'?issueStandard:issueDevice;
                    const answer=await fn(jq({name,ip:ip.value.trim(),mode:kind,days:term.value,profile:r.version,confirm:kind==='shared'&&consent.checked?'include-network-secret':''}));
                    if(!answer.ok)throw Error(answer.error||'签发失败，请检查管理权限');
                    if(w.dlg.open)result(answer,picked,peers,k,fastCopy);
                }catch(e){notice(e.message||'网络请求失败，请检查设备授权记录。',true);}
                finally{pendingIssue=false;controlsDisabled(w.dlg,false);}
            }
        }).catch(e=>{
            w.area.replaceChildren(note(e.message||'无法读取网关参数','orange'));w.actions.replaceChildren(btn('关闭',w.exit),act('总部设置','slider',goSettings,'enPrimary'));
        });        function deviceFile(r,p,peers,path){
            const name=r.name,solo=r.mode==='solo',regular=r.mode!=='device',quote=s=>JSON.stringify(s);
            const content=['instance_name = '+quote(name),'hostname = '+quote(name),'ipv4 = '+quote(r.ip),'dhcp = false',
                'listeners = '+(solo?'["tcp://0.0.0.0:11010"]':'[]'),'stun_servers = []','stun_servers_v6 = []','',
                '[network_identity]','network_name = '+quote(p.group)];
            if(regular)content.push('network_secret = '+quote(r.token));
            if(regular&&p.secure==='1')content.push('','[secure_mode]','enabled = true','local_private_key = '+quote(r.localKey),'local_public_key = '+quote(r.localPub));
            for(const peer of peers)content.push('','[[peer]]','uri = '+quote(peer));
            content.push('','[flags]','mtu = '+Number(p.mtu),'enable_ipv6 = '+peers.some(x=>x.includes('://[')),'disable_upnp = true','disable_udp_hole_punching = true','disable_tcp_hole_punching = true','private_mode = '+(path!=='public'));
            const toml=content.join('\n')+'\n';
            return toml;
        }

        function result(r,p,peers,path,fastCopy){
            const web=r.mode==='web',limited=r.mode==='device',solo=r.mode==='solo',regular=!web&&!limited;
            const quote=s=>JSON.stringify(s),name=r.name,host=peers[0]||'独立运行 · TCP 11010';
            const toml=web?'':deviceFile(r,p,peers,path);
            const env=limited?"ET_CREDENTIAL='"+r.token+"' ":'';
            const sh=web?"easytier-core -w '"+host+"'":env+"easytier-core -c - <<'EASYNET_TOML'\n"+toml+'EASYNET_TOML\n';
            const ps=web?".\\easytier-core.exe -w '"+host+"'":(limited?"$env:ET_CREDENTIAL = '"+r.token+"'\ntry {\n":'')+"@'\n"+toml+"'@ | & .\\easytier-core.exe -c -"+(limited?'\n} finally { Remove-Item Env:ET_CREDENTIAL -ErrorAction SilentlyContinue }':'')+'\n';
            const docker=env+'docker run --rm -i --network host --cap-add NET_ADMIN --device /dev/net/tun '+(limited?'--env ET_CREDENTIAL ':'')+'--entrypoint easytier-core easytier/easytier:v2.6.4 '+(web?"-w '"+host+"'":"-c - <<'EASYNET_TOML'\n"+toml+'EASYNET_TOML\n');
            const formats=[];
            if(regular)formats.push(['toml','TOML',toml,'toml','在 EasyTier GUI 中打开 TOML 编辑器，粘贴完整内容并保存。也可下载文件后用 easytier-core -c '+name+'.toml 启动。']);
            formats.push(['sh','Linux / macOS',sh,'sh','在已安装 easytier-core 的终端执行。需有创建 TUN 接口的权限。'],
                ['ps','Windows',ps,'ps1','用管理员 PowerShell 打开 easytier-core.exe 所在目录，粘贴并执行。'],
                ['docker','Docker',docker,'sh','适用于 Linux 主机，使用宿主网络和 TUN。请先核对镜像标签与网段。']);
            if(regular)formats.push(['qr','二维码',toml,'toml','离线生成，扫码得到 TOML 文本。请使用可信的本地扫码工具，再粘贴到支持 TOML 的客户端。']);
            w.dlg.querySelector('h3').textContent=web?'托管命令已生成':solo?'独立配置已生成':'设备配置已生成';
            w.dlg.querySelector('.ec-dhead small').textContent=web?'请核对控制台和账号。':'请妥善保存，关闭后本页不再显示凭证。';
            const tabBox=box('et-result'),hint=box('et-how'),out=box('et-code'),actions=box('ec-row');
            const preview=h('textarea',{readonly:'',spellcheck:'false',autocomplete:'off','aria-label':'配置预览'});
            const warning=label(web?'请仅使用受信任的控制台。':limited?'含独立设备凭证。命令可能保存在终端历史中。':'配置含网络密钥。请勿公开转发或使用在线扫码网站。');
            const copyMain=act('复制配置','copy',()=>copy(secretText),'enPrimary');
            const file=act('下载文件','down',()=>{
                const url=URL.createObjectURL(new Blob([secretText],{type:'text/plain;charset=utf-8'}));
                const a=h('a',{href:url,download:name+'.'+file.dataset.ext});a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
            });
            function change(f){
                w.alert.hidden=true;
                const [id,,data,ext,guide]=formats.find(t=>t[0]===f);
                secretText=data;file.dataset.ext=ext;
                file.lastChild.textContent='下载 .'+ext;
                copyMain.lastChild.textContent=ext==='toml'?'复制 TOML':'复制命令';
                hint.textContent=guide;
                let visible=false;
                const show=act('显示明文','lock',()=>{visible=!visible;redraw();},'ec-link');
                function redraw(){
                    preview.value='';out.replaceChildren();
                    show.lastChild.textContent=visible?'隐藏明文':id==='qr'?'显示二维码':'显示明文';
                    if(id==='qr'){
                        if(!visible)out.append(box('et-cover',markIcon('lock'),label('二维码含设备密钥，确认周围环境安全后显示。')));
                        else{
                            const zone=box('et-qr');out.append(zone);
                            try{
                                renderQR(zone,data);
                                zone.removeAttribute('title');
                            }catch(e){out.replaceChildren(note('内容超出二维码容量，请改用 TOML 文件。','orange'));}
                        }
                    }else{
                        preview.value=visible?data:data.split('\n').map(line=>/network_secret|local_private_key|local_public_key|ET_CREDENTIAL/.test(line)?line.replace(/(["'])[A-Za-z0-9+\/=]{40,}\1/g,'$1••••••••••••$1'):line).join('\n');
                        preview.readOnly=true;out.append(preview);
                    }
                }
                show.hidden=web;
                actions.replaceChildren(chip(id==='qr'?'本地生成':'预览'),box('et-grow'),show);
                redraw();
            }
            const card=box('et-profile',device('et',40),box('et-grow',h('strong',{},web?'Web 控制台':name),label((r.ip?r.ip+'　·　':'')+host)),chip(limited?'独立凭证':web?'托管':solo?'独立网络':'共享密钥',limited?'purple':'blue'));
            const nav=pills(formats.map(x=>[x[0],x[1]]),formats[0][0],change);
            tabBox.append(nav,hint,actions,out,warning);
            w.area.replaceChildren(card,...(limited?[label('有效期至 '+fmtUntil(r.until)+' · 2.6.4 需使用含凭证的启动命令。')]:[]),tabBox);
            w.actions.replaceChildren(btn('完成',w.exit),box('et-grow'),file,copyMain);
            change(formats[0][0]);w.area.scrollTop=0;if(fastCopy)copy(secretText);
            timer=setTimeout(()=>{if(w.dlg.open){w.dlg.close();notice('配置窗口已超时关闭。');}},300000);
        }
    }


    function overview(){
        const metricsArea=box('ec-summary'),content=box(''),stamp=box('ec-row');
        const charts=box('ec-plots');
        const orders=btn('管理分公司',()=>goto(2));
        let sort='original';
        body.replaceChildren(title('运行概览','展示设备当前生效的配置和接口计数。',row(stamp,act('刷新','sync',()=>refresh(true)))),
            metricsArea,charts,block(pair(h('h4',{},'WireGuard 站点'),row(pills([['original','默认顺序'],['traffic','按流量'],['old','按握手时间']],'original',v=>{sort=v;repaint();}),orders)),content));
        repaint=()=>{
            const c=setup.config,peers=live.peers||{},rows=c.branches.map(b=>({b,w:peers[b.key]}));
            const count=rows.filter(x=>recent(x.w)).length,com=x=>(x.w?.rx||0)+(x.w?.tx||0);
            const total=rows.reduce((n,x)=>n+com(x),0),peak=Math.max(1,...rows.map(com));
            if(sort==='traffic')rows.sort((a,b)=>com(b)-com(a));
            if(sort==='old')rows.sort((a,b)=>(b.w?.last||0)-(a.w?.last||0));
            stamp.replaceChildren(liveLabel());
            metricsArea.replaceChildren(
                stat('近期握手','site',count+' / '+rows.length,'近 180 秒 · WireGuard','blue'),
                stat('EasyTier 终端','lan',live.et_error?'—':String(live.clients?.length||0),live.et_error?'读取失败':live.et?'运行中 · TCP '+c.tcp:'接口未启动','purple'),
                stat('总部接收','down',bytes(lastCounters?.rx),'WireGuard 累计接收','green'),
                stat('总部发送','up',bytes(lastCounters?.tx),'WireGuard 累计发送','blue'));
            const plot=trafficLines(rateHistory.slice(-21));
            const clients=live.clients||[];
            charts.replaceChildren(block(pair(h('h4',{},'WireGuard 速率'),chip('3 秒采样')),plot),
                block(pair(h('h4',{},'EasyTier 连接'),row(addDevice('新增'),act('查看诊断','next',()=>goto(4),'ec-link'))),
                clients.length?box('ec-clients',clients.map(x=>pair(row(device('et',31),box('',h('strong',{},x.name),label(x.ip))),box('ec-end',h('strong',{},x.ms!=null?(+x.ms).toFixed(2)+' ms':'—'),label(x.direct?'直连 · '+x.via:'中继'))))):label(live.et_error?'终端信息读取失败':'暂无终端连接')));
            const go=b=>{const i=c.branches.indexOf(b),item=sourceSites[i];if(!item||!cfg.branches.includes(item)){goto(2);return;}editSite(item);};
            content.replaceChildren(rows.length?table(['分公司','业务网段','实际接入','最近握手','累计收发','相对流量'],rows.map(({b,w})=>[
                nameCell(b,()=>go(b)),tags(b.nets),w?.transport?proto(w.transport):'—',
                dot(recent(w)?'green':'orange',w?.age>=0?w.age+' 秒前':'未握手'),
                box('ec-volume',h('span',{class:'nt-rx'},'↓ '+bytes(w?.rx)),h('span',{class:'nt-tx'},'↑ '+bytes(w?.tx))),
                box('ec-meter',h('div',{},h('i',{style:'width:'+com({w})/peak*100+'%'})),label(bytes(com({w}))))
            ])):blank('还没有分公司','登记一个站点后可查看连接状态。',act('新增站点','add',()=>editSite(null),'enPrimary')),
            label('共 '+rows.length+' 家 · 收发合计 '+bytes(total)+'。接口重建会重置计数，近期握手不代表业务可达。'));
        };
        repaint();
    }

    let hqPart=0;
    function sideNav(items,index,onselect){
        return box('ec-subnav',items.map(([ic,t,v],i)=>{
            const b=btn(row(glyph(ic,18),box('',h('strong',{},t),v?label(v):null)),()=>onselect(i),'ec-navbtn');
            b.setAttribute('aria-current',i===index?'page':'false');b.append(glyph('next',14));return b;
        }));
    }
    function jumpHQ(n){hqPart=n;goto(1);}
    function switchRow(k,t,sub,obj=cfg,notify=mark){
        const inp=h('input',{type:'checkbox',role:'switch',checked:obj[k]==='1','aria-label':t,onchange:e=>{obj[k]=e.target.checked?'1':'0';notify();}});
        return h('label',{class:'ec-toggle'},box('',h('strong',{},t),sub?label(sub):null),h('span',{class:'ec-switch'},inp,h('i',{})));
    }
    const sectionTitle=(ic,t,right)=>pair(row(markIcon(ic),h('h4',{},t)),right);
    function editHQ(){
        const loc=setup.local||{},part=hqPart;
        const f=(k,t,help,full)=>field(cfg,k,t||words[k],help,full);
        const nav=sideNav([['router','网络接入','单口 LAN 与公网入口'],['shield','WireGuard','分公司隧道与公钥'],['nodes','EasyTier','终端网络与连接'],['swap','路由与互访','地址池与访问策略']],part,jumpHQ);
        const area=box('ec-block ec-form');
        const actual=block(pair(h('h4',{},'本机接口'),chip(loc.dev||'未连接',loc.addr?'green':'')),kv('本机地址',loc.addr?loc.addr+'/'+loc.mask:''),kv('默认网关',loc.gw));
        const status=switchRow('enabled','启用双入口','');
        body.replaceChildren(title('总部设置','单口旁挂模式，前置路由器负责上网和 DHCP。',row(status,act('检查配置','shield',()=>submit('test')))),
          box('ec-split',box('ec-leftcol',nav,actual),area));
        if(part===0){
            area.append(sectionTitle('router','总部局域网',act('同步 LAN 参数','sync',()=>{
                if(!loc.gw||!setup.lan){notice('未检测到完整的 LAN 和网关信息。',true);return;}
                cfg.lan=setup.lan;cfg.gateway=loc.gw;mark();editHQ();notice('已将接口参数填入草稿。');
            },'ec-link')),
            box('enFields',f('gateway','前置网关','与本机 LAN 的默认网关一致。'),f('lan','总部子网代理','向分公司和终端发布本机直连网段。')),
            h('hr'),sectionTitle('route','公网入口',act('查看前置路由','next',()=>goto(5),'ec-link')),
            box('enFields',f('endpoint','IPv4 或域名','用于爱快与 EasyTier，不含协议和端口。'),
                f('endpoint6','IPv6 或 AAAA 域名（选填）','仅用于 WireGuard，不填方括号或端口。')),
            note('登记 IPv6 入口并应用后，网关将允许从 LAN 上的公网 IPv6 接入 WireGuard。清空后关闭放行。'),
            h('details',{},h('summary',{},'如何修改旁挂路由器的实际地址？'),h('p',{},'先停用双入口并应用，再前往 LuCI 的“网络 → 接口 → LAN”修改静态地址、掩码、网关和 DNS。重新登录后同步 LAN 参数。')));
        }else if(part===1){
            area.append(sectionTitle('shield','WireGuard 接口',dot(live.wg?'green':'',live.wg?'接口已启动':'未启动')),
                box('enFields',f('wg','隧道地址','填写总部隧道 IPv4 和前缀长度。'),f('udp','UDP 监听端口','1024 至 65535，与前置映射一致。'),f('mtu','接口 MTU','1280 至 1500 字节。')),
                h('hr'),sectionTitle('key','总部公钥',act('复制公钥','copy',()=>copy(setup.pub),'ec-link')),
                box('ec-token',mono(setup.pub)),label('爱快设备使用此公钥识别总部。每家分公司的本地公钥在分公司页登记。'),
                note('更改地址、端口或 MTU 后，请核对各分公司的爱快参数。'),act('查看爱快参数','next',()=>goto(3),'ec-link'));
        }else if(part===2){
            area.append(sectionTitle('nodes','EasyTier 终端网络',dot(live.et?'green':'',live.et?'接口已启动':'未启动')),
                box('enFields',f('group','网络名称','允许英文、数字、点、短横线和下划线。'),f('et','接口地址','为每个终端分配网段内唯一的 IP。'),
                    f('tcp','TCP 监听端口','1024 至 65535，15889 留给本机 RPC。'),f('etmtu','接口 MTU','1280 至 1500 字节。加密时实际 MTU 可能更低。')),
                offerSettings(),h('hr'),sectionTitle('lock','设备接入',addDevice()),
                switchRow('secure','安全握手','独立凭证需要开启。切换会断开旧模式终端，请同时调整客户端。'),
                note('标准 TOML 包含总部网络密钥，适用于可信管理员。独立凭证可按设备撤销。'),
                act('设备授权','list',terminalRoster,'ec-link'),
                act('查看终端与路由','next',()=>goto(4),'ec-link'));
        }else{
            area.append(sectionTitle('route','分公司地址池'),box('enFields',f('pool','预留网段（选填）','最多 8 个互不重叠的私网 CIDR，用逗号分隔。清空后按各站实际网段生成路由。',true)),
                switchRow('compact','直接填写汇总网段','允许目标包含本站 LAN，需确认分公司直连路由优先。关闭时自动扣除本站。'),
                h('hr'),sectionTitle('swap','访问策略'),
                switchRow('share','允许分公司互访','允许不同分公司的业务网段通过总部双向访问。'),
                switchRow('mobile','允许终端跨站互访','允许 EasyTier 终端与分公司 LAN 双向访问。'),
                note('总部业务网始终允许双向访问。关闭互访后，既有连接可能持续到跟踪记录过期。'));
        }
    }

    function editSite(original){
        const item=original?clone(original):{name:'',ip:'',key:'',nets:[],via6:'0'};
        const o=overlay(original?'编辑分公司':'新增分公司',original?original.name+' · 总部 WireGuard 对端':'为每台路由器登记独立的隧道地址与公钥。','ec-drawer');
        const errors=new Map(),inputs={};
        function input(k,title,help,placeholder){
            const area=k==='nets',el=h(area?'textarea':'input',{'data-param':k,autocomplete:'off',placeholder:placeholder||'',...(area?{rows:3}:{type:'text'})});
            el.value=area?item[k].join('\n'):item[k];
            const error=label('');error.className='ec-inputerror';error.hidden=true;
            el.oninput=()=>{item[k]=area?el.value.split(/[\s,，]+/).filter(Boolean):el.value.trim();error.hidden=true;el.removeAttribute('aria-invalid');o.alert.hidden=true;};
            inputs[k]=el;errors.set(k,error);
            return h('label',{},title,el,help?label(help):null,error);
        }
        function flagInput(k,reason){
            const el=inputs[k],e=errors.get(k);if(!el)return;
            el.setAttribute('aria-invalid','true');e.hidden=false;e.textContent=reason;el.focus();
        }
        const heads=pair(row(device('wg',40),box('',h('h4',{},original?.name||'WireGuard 对端'),label('总部接口 '+cfg.wg))),chip('UDP '+cfg.udp,'blue'));
        const mode=box('ec-mode',h('strong',{},'公网接入方式'),pills([['0','IPv4'],['1','IPv6']],item.via6,v=>{item.via6=v;o.alert.hidden=true;renderEndpoint();}));
        const ep=label('');
        function renderEndpoint(){const text=item.via6==='1'?cfg.endpoint6:cfg.endpoint;ep.textContent=text?'总部入口 '+text+' · 业务隧道使用 IPv4':'请在总部设置中补齐公网入口。';}
        renderEndpoint();
        o.area.append(heads,box('ec-sitefields',input('name','站点名称',null,'例如 上海分公司'),mode,ep,
            input('ip','隧道 IPv4','使用总部 WireGuard 网段内的独立地址，不填掩码。','例如 10.236.2.20'),
            input('nets','业务网段 LAN / VLAN','每行一个 CIDR，每站最多 16 个网段。','例如 10.237.20.0/24'),
            input('key','分公司 WireGuard 公钥','粘贴爱快设备生成的 44 位本地公钥，切勿粘贴私钥。','Base64 公钥')));
        if(original)o.actions.append(act('移除','trash',()=>{
            ask('从草稿移除 '+original.name+'？','应用后该站点将断开，关联业务网段的路由和授权将被移除。','移除站点',()=>{
                const index=cfg.branches.indexOf(original);if(index<0)return;
                cfg.branches.splice(index,1);if(activeBranch===original)activeBranch=null;
                o.exit();mark();goto(2);notice('已从草稿移除站点，尚未应用。');
            });
        },'ec-remove'));
        o.actions.append(btn('取消',o.exit),act('保存到草稿','ok',async()=>{
            if(busy)return;
            for(const [k,txt] of [['name','填写站点名称'],['ip','填写隧道 IPv4'],['nets','至少填写一个 LAN 网段'],['key','填写分公司公钥']])if(!item[k].length)return flagInput(k,txt);
            const others=cfg.branches.filter(x=>x!==original);
            for(const [k,txt] of [['name','站点名称重复'],['ip','隧道地址已被占用'],['key','公钥已被其他站点使用']])if(others.some(x=>x[k]===item[k]))return flagInput(k,txt);
            if(!/^[A-Za-z0-9+/]{43}=$/.test(item.key))return flagInput('key','公钥应为 44 位 Base64 字符。');
            if(item.via6==='1'&&!cfg.endpoint6){notice('请先在总部设置中填写 IPv6 入口。',true);return;}
            const proposed=clone(cfg);if(original)proposed.branches[cfg.branches.indexOf(original)]=item;else proposed.branches.push(item);
            busy=true;controlsDisabled(o.dlg,true);
            let result;
            try{result=await validate(jq(proposed));}catch(e){result={error:e.message};}
            finally{busy=false;controlsDisabled(o.dlg,false);}
            if(!result.ok){
                const reason=result.error||'无法校验该站点。';
                if(/网段冲突|本站|站点网段/.test(reason))return flagInput('nets',reason);
                if(/隧道地址/.test(reason))return flagInput('ip',reason);
                if(/公钥/.test(reason))return flagInput('key',reason);
                return notice(reason,true);
            }
            if(original)Object.assign(original,item);else cfg.branches.push(item);
            activeBranch=original||item;
            o.exit();mark();siteFilter.query='';siteFilter.mode='all';siteFilter.page=0;
            if(!original){siteFilter.sort='default';siteFilter.page=Math.floor((cfg.branches.length-1)/10);}
            goto(2);if(changed)notice('已保存到草稿，应用前可核对修改。');
        },'enPrimary'));
        inputs.name.focus();
    }
    const siteFilter={query:'',mode:'all',sort:'default',page:0,rev:false};
    function editSites(){
        const list=box('ec-block ec-list'),result=box(''),count=box('ec-note-count'),pages=box('ec-row'),f=siteFilter;
        const query=lookup('搜索名称、隧道 IP 或网段',v=>{f.query=v;f.page=0;draw();},f.query);
        const filters=pills([['all','全部'],['0','IPv4'],['1','IPv6'],['missing','无近期握手']],f.mode,v=>{f.mode=v;f.page=0;draw();});
        const add=act('新增站点','add',()=>editSite(null),'enPrimary');add.disabled=cfg.branches.length>=64;
        const ordered=(k,name)=>act(name,f.sort===k?(f.rev?'down':'up'):'sort',()=>{f.rev=f.sort===k&&!f.rev;f.sort=k;draw();},'ec-sort'+(f.sort===k?' selected':''));
        function draw(){
            const items=cfg.branches.map(b=>({b,w:live.peers?.[b.key],index:sourceSites.indexOf(b)}))
                .filter(({b,w})=>matches(b,f.query)&&(f.mode==='all'||f.mode===b.via6||f.mode==='missing'&&!recent(w)));
            if(f.sort!=='default')items.sort((a,b)=>a.b[f.sort].localeCompare(b.b[f.sort],'zh-CN',{numeric:true})*(f.rev?-1:1));
            const len=items.length,max=Math.max(1,Math.ceil(len/10));
            f.page=Math.min(f.page,max-1);
            const rows=items.slice(f.page*10,f.page*10+10).map(({b,w,index})=>{
                const dirty=index<0||['name','ip','key','nets','via6'].some(k=>jq(base.branches[index][k])!==jq(b[k]));
                return [row(nameCell(b,()=>editSite(b)),dirty?chip(index<0?'新增':'修改','orange'):null),proto(b.via6==='1'?'IPv6':'IPv4'),mono(b.ip),tags(b.nets),
                    w?.age>=0?dot(recent(w)?'green':'orange',w.age+' 秒前'):chip('未握手'),
                    row(act('编辑','edit',()=>editSite(b),'ec-link'),btn('爱快参数',()=>launchCard(b),'ec-link'))];
            });
            result.replaceChildren(len?table([ordered('name','站点名称'),'接入',ordered('ip','隧道 IPv4'),'业务网段','最近握手','操作'],rows,'ec-siteTable'):
                blank(cfg.branches.length?'未找到匹配站点':'暂无分公司',cfg.branches.length?'尝试其他名称、IP 或筛选条件。':'点击右上方新增站点，登记第一家分公司。'));
            count.textContent='显示 '+len+' / '+cfg.branches.length+' 家 · 最多 64 家';
            pages.replaceChildren();if(max>1){
                const prev=sym('prev','上一页',()=>{f.page--;draw();}),next=sym('next','下一页',()=>{f.page++;draw();});
                prev.disabled=!f.page;next.disabled=f.page===max-1;pages.append(prev,(f.page+1)+' / '+max,next);
            }
        }
        list.append(pair(query,filters),result,pair(count,pages));
        const n=cfg.branches.length,v6=cfg.branches.filter(b=>b.via6==='1').length;
        body.replaceChildren(title('分公司管理',n+' 家分公司  ·  '+cfg.branches.reduce((n,b)=>n+b.nets.length,0)+' 个业务网段  ·  '+v6+' 家使用 IPv6 接入',add),list,
            box('ec-help',glyph('info',15),'接入方式与网段取自草稿，握手时间来自当前网关。应用后需在爱快端同步变更。'));
        repaint=()=>{if(!result.contains(document.activeElement))draw();};draw();
    }

    async function plan(which){
        const seq=++planId,payload=jq(cfg);
        body.replaceChildren(block(label('正在核对配置与路由…')));
        let r;
        try{r=await validate(payload);}catch(e){r={error:e.message};}
        if(seq!==planId||tab!==which||payload!==jq(cfg))return;
        if(!r.ok||!cfg.lan||!r.targets||!r.routes||which===5&&(!r.next_hop||!cfg.gateway)){
            body.replaceChildren(title(which===3?'爱快接入参数':'前置路由','生成清单前需校验配置。'),
              block(note(r.error||'请先连接总部 LAN，补齐网关和代理网段。','orange'),row(act('总部设置','slider',()=>jumpHQ(0)),act('分公司管理','site',()=>goto(2)))));return;
        }
        return which===3?cards(r):edgePlan(r);
    }
    function planState(){
        return changed?chip('草稿预览 · 请勿下发','orange'):cfg.enabled!=='1'?chip('双入口未启用','orange'):chip('已核对当前配置','green');
    }
    function cards(r){
        const sites=cfg.branches;
        const heading=title('爱快接入参数','选择分公司，按爱快 WireGuard 配置项逐项填写。',planState());
        if(!sites.length){body.replaceChildren(heading,blank('尚无接入参数','先登记分公司和业务网段。',act('新增站点','add',()=>editSite(null),'enPrimary')));return;}
        if(!sites.includes(activeBranch))activeBranch=sites[0];
        const list=box('ec-pick'),detail=box('ec-stack');
        const choose=lookup('搜索站点或网段',v=>{term=v;renderList();});
        let term='';
        const side=box('ec-block ec-selector',pair(h('h4',{},'分公司'),chip(sites.length+' 家')),choose,list);
        function renderList(){
            const filtered=sites.filter(b=>matches(b,term));
            const opts=filtered.map(b=>{
                const choice=btn(row(device('wg',31),box('',h('strong',{},b.name),label(b.ip))),()=>{
                    activeBranch=b;renderList();renderParams();
                },'ec-navbtn');
                choice.append(proto(b.via6==='1'?'IPv6':'IPv4'));
                choice.setAttribute('aria-current',String(b===activeBranch));return choice;
            });
            list.replaceChildren(...(opts.length?opts:[label('未找到匹配站点')]));
            const chosen=list.querySelector('[aria-current="true"]');
            if(chosen&&chosen.offsetTop>list.clientHeight)list.scrollTop=chosen.offsetTop-45;
        }
        function renderParams(){
            const b=activeBranch,i=sites.indexOf(b),dst=r.targets[i];
            const endpoint=b.via6==='1'?cfg.endpoint6:cfg.endpoint,ipv=b.via6==='1'?'IPv6':'IPv4';
            const local=b.ip+'/'+cfg.wg.split('/')[1];
            const entries=[['服务接口','wg'+(i+1)],['本地地址',local],['接入方式',ipv],['对端地址',endpoint||'请填写总部公网地址'],['对端 UDP 端口',cfg.udp],['对端公钥',setup.pub],['MTU',cfg.mtu],['心跳间隔','15 秒'],['预共享密钥','两端留空']];
            const text=[...entries.map(([key,v])=>key+'  '+v),'','允许目标网段',...dst].join('\n');
            const all=act('复制全部参数','copy',()=>copy(text),'enPrimary');all.disabled=!endpoint;
            const summary=block(pair(row(device('wg',43),box('',h('h3',{},b.name),label('WireGuard  ·  '+ipv+' 接入'))),row(act('编辑站点','edit',()=>editSite(b),'ec-link'),all)),
                box('ec-columns',kv('服务接口',entries[0][1]),kv('本地地址',local,true),kv('对端地址',endpoint,!!endpoint),kv('对端端口',cfg.udp+' / UDP'),kv('MTU',cfg.mtu),kv('心跳间隔','15 秒')),kv('对端公钥',setup.pub,true),kv('预共享密钥','两端留空'));
            const hint=cfg.share!=='1'?'分公司互访已关闭，只包含总部和获准访问的终端网段。':!r.pool?'按实际网段逐条生成。':cfg.compact==='1'?'汇总目标包含本站 LAN，请确认爱快的本地直连路由优先。':'已从预留池扣除本站直连网段。';
            const targets=block(pair(row(h('h4',{},'允许目标网段'),chip(dst.length+' 条','blue')),act('复制允许目标','copy',()=>copy(dst.join('\n')),'ec-link')),
                label(hint),box('ec-targets',dst.map(x=>pair(mono(x),cp(x,x)))),r.outside?.length?label('池外网段单独列出 · '+r.outside.join('、')):null);
            detail.replaceChildren(summary);
            if(!endpoint)detail.append(note('请先在总部设置中填写 IPv4 地址或域名。','orange'));
            detail.append(targets,h('details',{class:'ec-block'},h('summary',{},'EasyTier 终端参数'),addDevice(),kv('连接地址',cfg.endpoint?'tcp://'+cfg.endpoint+':'+cfg.tcp:'未填写 IPv4 入口'),kv('网络名',cfg.group),kv('终端网段',subnet(cfg.et))));
        }
        body.replaceChildren(heading,box('ec-split ec-params',side,detail));renderList();renderParams();
    }
    function edgePlan(r){
        const via=r.next_hop,txt=r.routes.map(d=>d+'    →    '+via+'    LAN').join('\n');
        const hop=(d,n,addr)=>row(device(d,42),box('',label(n),mono(addr)));
        const edge=block(box('ec-hops',hop('edge','前置网关',cfg.gateway),box('ec-hopline',label('同一 LAN'),glyph('arrow',18)),hop('hq','旁挂路由 · 下一跳',via),
            box('ec-hopline',label('按目的网段转发'),glyph('arrow',18)),hop('wg','分公司网段',r.networks.length+' 个')));
        const lines=table(['目的网段','用途','下一跳','出接口','操作'],r.routes.map(d=>[
            mono(d),d===r.et?chip('EasyTier','purple'):r.outside.includes(d)?chip('独立网段'):chip('分公司地址池','blue'),mono(via),'LAN',act('复制','copy',()=>copy(d+'    →    '+via+'    LAN'),'ec-link')]));
        const steps=block(pair(row(markIcon('route'),h('h4',{},'静态路由'),chip(r.routes.length+' 条')),act('复制静态路由','copy',()=>copy(txt))),
            lines,label('总部办公网 '+cfg.lan+'。仅访问业务网段时，无需在前置设备添加 WireGuard 隧道传输网段。'));
        const dest=cfg.endpoint||'待填写公网地址';
        const ports=block(sectionTitle('shield','端口映射与放行'),
            table(['类型','服务','公网地址 / 域名','协议与端口','目标'],[
                [proto('IPv4'),'WireGuard',mono(dest),mono('UDP '+cfg.udp),mono(via)],
                [proto('IPv4'),'EasyTier',mono(dest),mono('TCP '+cfg.tcp),mono(via)],
                ...extPorts.filter(([k])=>cfg[k]).map(([k,t,p])=>[proto('IPv4'),'EasyTier · '+t,mono(dest),mono(p+' '+cfg[k]),mono(via)]),
                ...(cfg.endpoint6?[[proto('IPv6'),'WireGuard',mono(cfg.endpoint6),mono('UDP '+cfg.udp),'仅放行旁挂设备的公网 IPv6']]:[])
            ]),
            label('IPv4 需配置端口映射和入站策略。IPv6 使用放行策略。管理端口不对公网开放。'));
        const extra=block(h('details',{},h('summary',{},'同口转发与回程不对称'),h('p',{},'总部与分公司之间关闭源 NAT。如果前置设备不支持同口转发或出现回程不对称，可使用 DHCP 选项 121 或主机路由，让办公电脑直接将目的网段发往 '+via+'。')),
            h('details',{},h('summary',{},'预留地址池与黑洞路由'),h('p',{},r.pool?'未分配的预留网段由旁挂路由器丢弃，已登记的具体路由优先。可在前置设备增加同前缀、高管理距离的黑洞备份路由。':'尚未设置预留地址池。')));
        body.replaceChildren(title('前置路由','按当前参数生成清单，请在飞塔或其他前置路由器上手动配置。',planState()),edge,steps,ports,extra);
    }

    let diagPart=0,routeSearch='',routeKind='all';
    function exportFile(){
        const uri=URL.createObjectURL(new Blob([jq(cfg)],{type:'application/json'}));
        const a=h('a',{href:uri,download:'easynet-sites.json'});a.click();setTimeout(()=>URL.revokeObjectURL(uri),5000);
    }
    function importFile(){
        const input=h('input',{type:'file',accept:'.json'});
        input.onchange=async()=>{
            const f=input.files[0];if(!f)return;
            const old=jq(cfg);
            try{
                if(f.size>24000)throw Error('文件过大，最大支持 24,000 字节。');
                const obj=JSON.parse(await f.text());
                if(!obj||!Array.isArray(obj.branches))throw Error('文件中没有站点列表。');
                const a=await validate(jq(obj));if(!a.ok)throw Error(a.error||'配置检查失败');
                if(old!==jq(cfg))throw Error('草稿已变化，请重新选择文件。');
                const incoming={...clone(base),pool:'',endpoint6:'',compact:'0',gateway:'',secure:'0',etudp:'',etws:'',etwss:'',etquic:'',etwg:''};
                for(const k of Object.keys(incoming))if(typeof obj[k]==='string'&&k!=='branches')incoming[k]=obj[k].trim();
                incoming.branches=obj.branches.map(b=>({name:b.name.trim(),ip:b.ip,key:b.key,nets:b.nets.slice(),via6:b.via6||'0'}));
                const normalized=await validate(jq(incoming));if(!normalized.ok)throw Error(normalized.error);
                if(old!==jq(cfg))throw Error('草稿已变化，请重新选择文件。');
                ask('导入 '+incoming.branches.length+' 家分公司？',f.name+' 将替换页面中的全部草稿。导入后可查看差异，设备配置暂时保持不变。','载入草稿',()=>{
                    cfg=incoming;imported=true;sourceSites=base.branches.map(b=>cfg.branches.find(x=>x.key===b.key));mark();goto(2);notice(changed?'草稿已载入，请核对更改。':'文件与当前配置一致。');
                });
            }catch(e){notice(e.message||'导入失败，请检查文件。',true);}
        };input.click();
    }
    function diag(){
        const c=box('ec-stack'),st=box('ec-row'),nav=sideNav([['nodes','EasyTier 终端'],['route','生效路由'],['save','配置与备份']],diagPart,i=>{diagPart=i;diag();});
        body.replaceChildren(title('诊断与备份','查看网关运行数据，管理站点配置文件。',row(st,act('刷新','sync',()=>refresh(true)))),box('ec-split',nav,c));
        let src=null,results=null,raw=null;
        if(diagPart===1){
            results=box('');raw=h('pre',{});src=box('ec-block',pair(h('h4',{},'IPv4 路由'),act('复制原文','copy',()=>copy(live.routes||''),'ec-link')),
                pair(lookup('搜索网段或接口',v=>{routeSearch=v;repaint();},routeSearch),pills([['all','全部'],['ezwg','WireGuard'],['ezet','EasyTier'],['blackhole','黑洞']],routeKind,v=>{routeKind=v;repaint();})),results,
                h('details',{},h('summary',{},'查看路由原文'),raw));c.append(src);
        }
        if(diagPart===2){
            const rollback=act('恢复上次配置','undo',()=>submit('rollback'),'ec-remove');
            rollback.disabled=!live.previous;
            c.append(block(sectionTitle('save','配置文件'),kv('导出范围',cfg.branches.length+' 家分公司 · '+(changed?'包含页面草稿':'当前配置')),
                label('文件包含总部设置、分公司网段和公钥。导入后先核对变更，再手动应用。'),
                row(act('导出配置','down',exportFile,'enPrimary'),act('导入草稿','up',importFile)),
                note('文件不含总部私钥或 EasyTier 网络密钥。迁移设备时应另外加密备份 /etc/easynet 和 /etc/config/easynet。')),
                box('ec-block ec-risk',pair(h('h4',{},'恢复上次配置'),dot(live.previous?'green':'',live.previous?'可恢复':'暂无备份')),
                    label('恢复插件上次成功应用前的配置，将替换当前草稿并重载网关。'),rollback));
        }
        repaint=()=>{
            st.replaceChildren(liveLabel());
            if(diagPart===0){
                const list=live.clients||[];
                c.replaceChildren(block(pair(row(h('h4',{},'EasyTier 终端'),act('设备授权','list',terminalRoster,'ec-link'),addDevice()),dot(live.et&&!live.et_error?'green':'orange',live.et_error?'读取失败':live.et?'接口已启动':'未启动')),
                    list.length?table(['终端','连接','延迟','丢包率','接收 / 发送'],list.map(x=>[row(device('et',31),box('',h('strong',{},x.name),label(x.ip))),chip(x.direct?'直连 · '+x.via:'中继','purple'),
                        x.ms==null?'—':Number(x.ms).toFixed(2)+' ms',x.loss==null?'—':(x.loss*100).toFixed(2)+'%',bytes(x.rx)+' / '+bytes(x.tx)])):
                        blank('暂无连接',live.et_error?'无法读取终端信息，请检查 EasyTier 服务。':'客户端接入后将在此显示。'),
                        label('显示总部视角的接收和发送量，中继连接可能没有独立计数。')));
            }else if(diagPart===1){
                const lines=(live.routes||'').trim().split('\n').filter(Boolean);
                raw.textContent=live.routes||'暂无路由';
                const rows=lines.filter(l=>l.toLowerCase().includes(routeSearch)&&(routeKind==='all'||l.split(/\s+/).includes(routeKind))).map(line=>{
                    const t=line.split(/\s+/),val=k=>t.includes(k)?t[t.indexOf(k)+1]:'—',black=t[0]==='blackhole';
                    return [mono(t[black?1:0]),black?chip('黑洞','orange'):mono(val('dev')),mono(val('via')),val('proto')];
                });
                results.replaceChildren(rows.length?table(['目的网段','接口','下一跳','来源'],rows):blank('没有匹配的路由','请检查筛选条件或组网状态。'));
            }
        };
        repaint();
    }

    function goto(n){
        if(busy)return;
        const prev=tab;msgSet('');
        if(topo){topo.dispose();topo=null;}
        if(n!==6&&document.fullscreenElement===body)document.exitFullscreen().catch(()=>{});
        repaint=null;tab=n;planId++;
        body.className=n===6?'enCard':'ec-page';
        tabs.replaceChildren(...[6,0,1,2,3,5,4].map(i=>{
            const el=act(names[i],['grid','slider','site','list','terminal','route','map'][i],()=>goto(i),tab===i?'enActive':'');
            el.setAttribute('aria-current',tab===i?'page':'false');return el;
        }));
        if(n===6)topo=topology();else [overview,editHQ,editSites,()=>plan(3),diag,()=>plan(5)][n]();
        if(prev!==n&&root.isConnected&&root.getBoundingClientRect().top<-100)root.scrollIntoView({block:'start'});
    }
    function loadCfg(x){
        setup=x;cfg=clone(x.config);
        if(!cfg.lan)cfg.lan=setup.lan||'';if(!cfg.gateway)cfg.gateway=setup.local?.gw||'';
        sourceSites=cfg.branches.slice();base=clone(cfg);activeBranch=null;imported=false;mark();
    }
    async function refresh(force=false){
        if(busy||pending||!root.isConnected||topo?.paused)return;
        topo?.tick();
        if(force!==true&&tab!==6&&tab!==0&&Date.now()-lastFetch<9000)return;
        const initialSetup=setup;
        pending=true;
        try{
            const result=await getLive();
            if(busy||topo?.paused||setup!==initialSetup)return;
            if(!result.ok)throw Error('读取失败');
            failed=false;live=result;lastFetch=Date.now();lastLiveAt=new Date();
            metrics();if(topo)topo.sample(live);if(repaint)repaint();
        }catch(e){
            failed=true;flag.classList.add('enGray');flag.textContent='状态更新失败';
            if(topo)topo.sample({ok:false});
            if(force===true)notice('状态读取失败，保留上次采样。',true);
        }finally{pending=false;}
    }
    function discard(){
        ask('放弃所有页面的修改？','将重新加载本次打开页面时的配置，未应用的修改会丢失。','放弃修改',()=>{
            loadCfg(setup);goto(tab);notice('草稿已清除。');
        });
    }
    function review(mode){
        if(busy)return;
        const isUndo=mode==='rollback',delta=changes();
        if(!isUndo&&!delta.length){notice('当前没有待应用的修改。');return;}
        const o=overlay(isUndo?'恢复上次配置':'核对待应用的修改',isUndo?'仅恢复 EasyNet 的配置。':'共 '+delta.length+' 项变更，包含所有页面和拓扑中的草稿。','ec-review');
        if(!isUndo)o.area.append(table(['范围','项目','原值','新值'],delta.map(([scope,k,a,b])=>[h('strong',{},scope),k,mono(a),mono(b)]),'ec-delta'));
        o.area.append(note(isUndo?'上次配置将替换当前站点设置和草稿。设备将重载网络、VPN 和防火墙。':'应用时将重载 VPN、系统网络和防火墙，连接可能短暂中断。请确认在总部 LAN 操作并保留备份。','orange'));
        if(!isUndo&&delta.some(([,k])=>['公网 IPv4 / 域名','WireGuard 公网 IPv6','UDP 端口','TCP 端口','外层接入','WireGuard 地址','WireGuard MTU','业务网段','新增站点','移除站点','分公司互访','预留地址池','汇总直填','终端跨站互访'].includes(k)))
            o.area.append(note('应用后请核对爱快接入参数和前置路由。系统不会自动修改远端设备。'));
        const ok=act(isUndo?'确认恢复':'确认应用',isUndo?'undo':'ok',()=>commit(isUndo,o),isUndo?'ec-danger':'enPrimary');
        o.actions.append(btn('返回',o.exit),ok);
    }
    function report(t,bad){
        const local=body.querySelector('.nt-notice');
        if(local&&!root.querySelector('dialog[open]'))msgSet(t,bad);
        else notice(t,bad);
    }
    async function submit(mode){
        if(busy)return;
        if(mode!=='test'){review(mode);return;}
        const payload=jq(cfg);busy=true;controlsDisabled(root,true);
        try{
            const r=await validate(payload);
            if(!r.ok)throw Error(r.error||'配置检查未通过');
            report('检查通过 · '+r.networks.length+' 个分公司网段。'+(r.pool&&cfg.share==='1'?'池内 '+(r.networks.length-r.outside.length)+' 个，池外 '+r.outside.length+' 个。':'')+'尚未修改设备。');
        }catch(e){report(e.message||'请求失败，请核对连接。',true);}
        finally{busy=false;controlsDisabled(root,false);}
    }
    function equivalent(a,b){
        const ordered=c=>Array.isArray(c)?c.map(ordered):c&&typeof c==='object'?Object.fromEntries(Object.keys(c).sort().map(k=>[k,ordered(c[k])])):c;
        return jq(ordered(a))===jq(ordered(b));
    }
    async function commit(isUndo,o){
        if(busy)return;
        busy=true;controlsDisabled(root,true);
        let saved=false;
        try{
            const payload=jq(cfg),current=await getCfg();
            if(!current.ok||!equivalent(current.config,setup.config))throw Error('设备配置已变化或无法读取，请导出草稿并刷新后核对。');
            if(!isUndo){const v=await validate(payload);if(!v.ok)throw Error(v.error||'检查未通过');}
            o.alert.hidden=false;o.alert.replaceChildren(note('正在重载网关，请保持当前管理连接。'));
            const r=await (isUndo?undo():applyCfg(payload));
            if(!r.ok)throw Error(r.error||'操作失败，请查看系统日志。');
            saved=true;
            const x=await getCfg();if(!x.ok)throw Error('无法重新获取配置');
            loadCfg(x);lastCounters=null;
            busy=false;controlsDisabled(root,false);o.exit();goto(tab);
            notice(isUndo?'已恢复上一份配置。':'配置已应用，请核对站点连接。');await refresh(true);
        }catch(e){notice(saved?'设备已接受修改，读取新状态失败，请刷新后核对。':e.message||'无法确认设备状态，请重新加载。',true);}
        finally{busy=false;controlsDisabled(root,false);}
    }
    const toast=h('div',{class:'ec-toast',role:'status','aria-live':'polite'});toast.hidden=true;
    flag.className='enPill ec-dot';
    draft.className='ec-row ec-draft';
    footer.append(draft,row(btn('放弃修改',discard,'ec-link'),act('检查配置','shield',()=>submit('test')),act('核对并应用','next',()=>submit('apply'),'enPrimary')));
    const dirty=act('待应用','edit',()=>review('apply'),'ec-pending');dirty.setAttribute('data-dirty','1');
    root.append(h('style',{},styles),box('enHero',box('nt-inline',markLogo(),h('h2',{},'EasyNet 组网中心'),h('span',{class:'nt-version'},'v1.5.0')),row(dirty,flag)),tabs,body,footer,toast);
    function leave(e){if(changed){e.preventDefault();e.returnValue='';}}
    window.addEventListener('beforeunload',leave);
    const removal=new MutationObserver(()=>{if(!root.isConnected){window.removeEventListener('beforeunload',leave);removal.disconnect();topo?.dispose();}});
    requestAnimationFrame(()=>{if(root.isConnected)removal.observe(document.body,{childList:true,subtree:true});});
    loadCfg(setup);metrics();goto(6);poll.add(refresh,3);
    return root;
 }
});
