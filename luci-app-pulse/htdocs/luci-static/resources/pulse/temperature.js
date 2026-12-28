'use strict';
'require baseclass';
'require fs';

function temperatureRank(name) {
 if (/^(coretemp|k10temp|k8temp|x86_pkg_temp|tctl|tdie|package id [0-9]+)$/i.test(name)) return 0;
 if (/^cpu[0-9]*([_-](big|little))?([ _-]?(thermal|temp|temperature|package|die))?$/i.test(name)) return 0;
 if (/^soc[0-9]*([ _-]?(thermal|temp|temperature))?$/i.test(name)) return 1;
 return null;
}
return baseclass.extend({
 parse: function(output) {
  var sensor = null, bestRank = null;
  output.split('\n').forEach(function(line) {
   var parts = line.split('\t'), raw = (parts[1] || '').trim();
   if (parts.length < 3 || !/^-?\d+$/.test(raw)) return;
   // 与后台采样器保持一致, 分别识别驱动名和通道标签.
   var names = parts[2].split(' · '), rank = temperatureRank(names[0].trim());
   if (rank == null && names[1]) rank = temperatureRank(names[1].trim());
   if (rank == null) return;
   var value = Number(raw) / 1000;
   if (!Number.isFinite(value) || value < -40 || value > 150) return;
   if (!sensor || rank < bestRank || (rank === bestRank && parts[0] < sensor.id)) {
    sensor = { id:parts[0], value:value, label:parts[2] };
    bestRank = rank;
   }
  });
  return sensor;
 },
 read: function() {
  return fs.exec('/usr/libexec/pulse-temperature',[]).then(function(result){
   return result.code===0?this.parse(result.stdout||''):null;
  }.bind(this)).catch(function(){return null;});
 }
});
