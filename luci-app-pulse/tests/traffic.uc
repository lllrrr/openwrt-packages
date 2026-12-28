'use strict';
import { readfile } from 'fs';

// 只加载采样和查询函数, 用模拟时钟跳过实际等待和 ubus 连接.
let src = readfile('root/usr/libexec/pulse-traffic');
let start = index(src, 'const PERIOD ='), end = index(src, '\ninit();');
assert(start >= 0 && end > start, '找不到采样器入口');
let create = loadstring('return function(readfile, glob, time) {\n' +
 substr(src, start, end - start) + '\nreturn { collect, history }; };')();

let seconds = 0, sensor = 'acpitz';
function read(path) {
 if (path == '/zone/type') return sensor;
 if (path == '/zone/temp') return '43000';
 if (path == '/proc/uptime') return seconds + ' 0';
 if (path == '/proc/net/dev') return sprintf('eth0: %d 0 0 0 0 0 0 0 %d 0 0 0 0 0 0 0\n', seconds, seconds * 2);
 if (path == '/proc/meminfo') return 'MemTotal: 1000 kB\nMemAvailable: 600 kB\n';
 return null;
}
let sampler = create(read, pattern => index(pattern, 'thermal_zone') >= 0 ? ['/zone/temp'] : [], () => seconds);
while (seconds < 303) {
 seconds++;
 sampler.collect();
}

let page = sampler.history({ device:'eth0', traffic_window_ms:60000, compact_vitals:true });
let full = sampler.history({ device:'eth0' });
assert(length(full.samples) == 301 && length(page.samples) == 61, '完整历史或一分钟窗口异常');
assert(page.samples[0].t == page.now - 60000 && page.samples[-1].up == 2, '时间或速率异常');
assert(length(page.vitals) == 151 && page.vitals[0].mem == 40, '系统曲线缺少历史读数');
assert(page.vitals[-1].temperature === null, '不应将 ACPI 温度显示为 CPU 温度');
assert(!exists(page.vitals[0], 'memoryParts') && page.vitals[-1].memoryTotal == 1024000, '精简响应应保留最新明细');
assert(full.vitals[0].memoryTotal == 1024000, '精简请求不应改变完整历史');

sensor = 'cpu-thermal';
seconds += 301;
sampler.collect();
let resumed = sampler.history({ device:'eth0' });
assert(resumed.vitals[-1].temperature == 43, '应识别 CPU 温度');
assert(length(resumed.samples) == 1 && resumed.samples[0].up == null, '采样中断后应清理过期数据并重新计算速率');
