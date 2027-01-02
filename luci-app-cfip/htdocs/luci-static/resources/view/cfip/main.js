'use strict';
'require view';
'require form';
'require uci';
'require rpc';
'require ui';
'require poll';

var callGetStatus = rpc.declare({
	object: 'luci.cfip',
	method: 'get_status',
	expect: {}
});

var callGetResults = rpc.declare({
	object: 'luci.cfip',
	method: 'get_results',
	expect: {}
});

var callGetLog = rpc.declare({
	object: 'luci.cfip',
	method: 'get_log',
	expect: {}
});

var callRunNow = rpc.declare({
	object: 'luci.cfip',
	method: 'run_now',
	expect: {}
});

var callStopNow = rpc.declare({
	object: 'luci.cfip',
	method: 'stop_now',
	expect: {}
});

var callSyncGithub = rpc.declare({
	object: 'luci.cfip',
	method: 'sync_github',
	expect: {}
});

var callDownloadCfst = rpc.declare({
	object: 'luci.cfip',
	method: 'download_cfst',
	params: ['arch'],
	expect: {}
});

var callClearLog = rpc.declare({
	object: 'luci.cfip',
	method: 'clear_log',
	expect: {}
});

var callCheckUpdate = rpc.declare({
	object: 'luci.cfip',
	method: 'check_update',
	expect: {}
});

var callGetUpdateStatus = rpc.declare({
	object: 'luci.cfip',
	method: 'get_update_status',
	expect: {}
});

var callSelfUpdate = rpc.declare({
	object: 'luci.cfip',
	method: 'self_update',
	expect: {}
});

var WORKER_CODE = [
	"// Cloudflare Workers 測速端點（免改代碼版：所有設定皆透過 Worker 環境變數注入）",
	"// 必填環境變數 (Settings -> Variables and Secrets):",
	"//   SECRET_PATH  : 專屬私密路徑（例如 /cfip-speed-9a7c2e1b）",
	"// 選填環境變數:",
	"//   DEFAULT_MB   : 預設測速檔案大小 MiB（預設 200）",
	"//   MAX_MB       : ?bytes= 參數允許上限 MiB（預設 1024）",
	"",
	"const CHUNK_SIZE = 1024 * 1024; // 1 MiB 靜態分塊",
	"",
	"// Isolate 冷啟動時一次性生成 1 MiB 不可壓縮偽隨機資料（避免全 0 資料被壓縮導致測速失真）",
	"const STATIC_CHUNK = new Uint8Array(CHUNK_SIZE);",
	"(() => {",
	"  const view = new Uint32Array(STATIC_CHUNK.buffer);",
	"  let x = 0x9e3779b9;",
	"  for (let i = 0; i < view.length; i++) {",
	"    x ^= x << 13;",
	"    x ^= x >>> 17;",
	"    x ^= x << 5;",
	"    view[i] = x;",
	"  }",
	"})();",
	"",
	"function normalizeSecretPath(raw) {",
	"  const trimmed = String(raw || '').trim();",
	"  if (!trimmed) return null;",
	"  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;",
	"}",
	"",
	"function parsePositiveInt(raw, fallback) {",
	"  const n = Number(raw);",
	"  if (!Number.isFinite(n) || n <= 0) return fallback;",
	"  return Math.floor(n);",
	"}",
	"",
	"function parseTotalBytes(url, defaultBytes, maxBytes) {",
	"  const raw = url.searchParams.get('bytes');",
	"  if (!raw) return defaultBytes;",
	"  const n = Number(raw);",
	"  if (!Number.isFinite(n) || n <= 0) return defaultBytes;",
	"  return Math.min(Math.max(Math.floor(n), 1024), maxBytes);",
	"}",
	"",
	"function parseRange(rangeHeader, totalBytes) {",
	"  if (!rangeHeader) return null;",
	"  const match = /^bytes=(\\d*)-(\\d*)$/i.exec(rangeHeader.trim());",
	"  if (!match) return null;",
	"",
	"  const startStr = match[1];",
	"  const endStr = match[2];",
	"  if (startStr === '' && endStr === '') return null;",
	"",
	"  let start;",
	"  let end;",
	"  if (startStr === '') {",
	"    const suffixLen = Number(endStr);",
	"    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return { invalid: true };",
	"    start = Math.max(0, totalBytes - suffixLen);",
	"    end = totalBytes - 1;",
	"  } else {",
	"    start = Number(startStr);",
	"    end = endStr === '' ? totalBytes - 1 : Math.min(Number(endStr), totalBytes - 1);",
	"  }",
	"",
	"  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalBytes || start > end) {",
	"    return { invalid: true };",
	"  }",
	"  return { invalid: false, start, end };",
	"}",
	"",
	"function createSliceStream(startByte, lengthBytes) {",
	"  let pos = startByte;",
	"  let remaining = lengthBytes;",
	"  let cancelled = false;",
	"",
	"  return new ReadableStream({",
	"    pull(controller) {",
	"      if (cancelled || remaining <= 0) {",
	"        controller.close();",
	"        return;",
	"      }",
	"      const offsetInChunk = pos % CHUNK_SIZE;",
	"      const take = Math.min(remaining, CHUNK_SIZE - offsetInChunk);",
	"      const slice = (offsetInChunk === 0 && take === CHUNK_SIZE)",
	"        ? STATIC_CHUNK",
	"        : STATIC_CHUNK.subarray(offsetInChunk, offsetInChunk + take);",
	"",
	"      controller.enqueue(slice);",
	"      pos += take;",
	"      remaining -= take;",
	"",
	"      if (remaining <= 0) {",
	"        controller.close();",
	"      }",
	"    },",
	"    cancel() {",
	"      cancelled = true;",
	"    }",
	"  });",
	"}",
	"",
	"export default {",
	"  async fetch(request, env) {",
	"    if (request.method !== 'GET' && request.method !== 'HEAD') {",
	"      return new Response('Method Not Allowed', { status: 405 });",
	"    }",
	"",
	"    const secretPath = normalizeSecretPath(env && env.SECRET_PATH);",
	"    if (!secretPath) {",
	"      return new Response('Missing SECRET_PATH environment variable', { status: 503 });",
	"    }",
	"",
	"    const url = new URL(request.url);",
	"    if (url.pathname !== secretPath) {",
	"      return new Response('Not Found', { status: 404 });",
	"    }",
	"",
	"    const maxMb = parsePositiveInt(env && env.MAX_MB, 1024);",
	"    const defaultMb = Math.min(parsePositiveInt(env && env.DEFAULT_MB, 200), maxMb);",
	"    const maxBytes = maxMb * 1024 * 1024;",
	"    const defaultBytes = defaultMb * 1024 * 1024;",
	"",
	"    const totalBytes = parseTotalBytes(url, defaultBytes, maxBytes);",
	"    const range = parseRange(request.headers.get('Range'), totalBytes);",
	"",
	"    if (range && range.invalid) {",
	"      return new Response('Range Not Satisfiable', {",
	"        status: 416,",
	"        headers: {",
	"          'Content-Range': `bytes */${totalBytes}`,",
	"          'Cache-Control': 'no-store, no-transform'",
	"        }",
	"      });",
	"    }",
	"",
	"    const start = range ? range.start : 0;",
	"    const end = range ? range.end : totalBytes - 1;",
	"    const contentLength = end - start + 1;",
	"    const status = range ? 206 : 200;",
	"",
	"    const headers = {",
	"      'Content-Type': 'application/octet-stream',",
	"      'Content-Length': String(contentLength),",
	"      'Accept-Ranges': 'bytes',",
	"      'Cache-Control': 'no-store, no-transform',",
	"      'X-Content-Type-Options': 'nosniff'",
	"    };",
	"    if (range) {",
	"      headers['Content-Range'] = `bytes ${start}-${end}/${totalBytes}`;",
	"    }",
	"",
	"    if (request.method === 'HEAD') {",
	"      return new Response(null, { status, headers });",
	"    }",
	"",
	"    const body = createSliceStream(start, contentLength);",
	"    return new Response(body, { status, headers });",
	"  }",
	"};"
].join('\n');

var AI_UNSUPPORTED_COLOS = [
	'HKG', 'MFM', 'DME', 'LED', 'MSQ',
	'PKX', 'SHA', 'CAN', 'SZX', 'FUO', 'FOC', 'HAK', 'SJW', 'TNA', 'TAO',
	'KHN', 'KWE', 'HGH', 'CZX', 'KMG', 'CGO', 'TYN', 'CSX', 'DLC', 'CKG',
	'XFN', 'JXG', 'XIY', 'TEN', 'HYN', 'ACX', 'LYA', 'AVA', 'LHW', 'WUH', 'CGD'
];

var COLO_GROUPS = [
	{
		region: '亞太地區（含台灣/日本/韓國/東南亞/南亞/港澳/中國大陸）',
		items: [
			['HKG', '香港'], ['MFM', '澳門'], ['TPE', '台北'], ['KHH', '高雄'],
			['NRT', '東京'], ['KIX', '大阪'], ['FUK', '福岡'], ['OKA', '沖繩'],
			['ICN', '首爾'], ['SIN', '新加坡'], ['KUL', '吉隆坡'], ['JHB', '新山'],
			['KCH', '古晉'], ['BKK', '曼谷'], ['CNX', '清邁'], ['URT', '素叻他尼'],
			['MNL', '馬尼拉'], ['CEB', '宿霧'], ['CRK', '克拉克'], ['CGY', '卡加延德奧羅'],
			['CGK', '雅加達'], ['DPS', '峇里島'], ['JOG', '日惹'], ['MLG', '瑪琅'],
			['HAN', '河內'], ['SGN', '胡志明市'], ['DAD', '峴港'], ['PNH', '金邊'],
			['VTE', '永珍'], ['BWN', '斯里巴加灣'], ['GUM', '關島'], ['ULN', '烏蘭巴托'],
			['DEL', '新德里'], ['BOM', '孟買'], ['BLR', '班加羅爾'], ['MAA', '清奈'],
			['HYD', '海得拉巴'], ['CCU', '加爾各答'], ['AMD', '艾哈邁達巴德'], ['PNQ', '浦那'],
			['COK', '柯枝'], ['CNN', '坎努爾'], ['CJB', '哥印拜陀'], ['IXC', '昌迪加爾'],
			['JAI', '齋浦爾'], ['LKO', '勒克瑙'], ['PAT', '巴特那'], ['BBI', '布巴內什瓦爾'],
			['AGR', '阿格拉'], ['KNU', '坎普爾'], ['NAG', '那格浦爾'], ['BDQ', '巴羅達'],
			['UDR', '烏代浦'], ['AIP', '賈朗達爾'], ['LUH', '盧迪亞納'], ['JRG', '桑巴爾普爾'],
			['TEZ', '提茲普爾'], ['DAC', '達卡'], ['CGP', '吉大港'], ['CMB', '可倫坡'],
			['MLE', '馬列'], ['KTM', '加德滿都'], ['PBH', '廷布'], ['ISB', '伊斯蘭馬巴德'],
			['KHI', '喀拉蚩'], ['LHE', '拉合爾'], ['NQZ', '阿斯塔納'], ['FRU', '比什凱克'],
			['DYU', '杜尚別'], ['PKX', '北京'], ['SHA', '上海'], ['CAN', '廣州'],
			['SZX', '深圳'], ['FUO', '佛山'], ['FOC', '福州'], ['HAK', '海口'],
			['SJW', '衡水'], ['TNA', '濟南'], ['TAO', '青島'], ['KHN', '南昌'],
			['KWE', '貴陽'], ['HGH', '紹興'], ['CZX', '常州'], ['KMG', '昆明'],
			['CGO', '鄭州'], ['TYN', '陽泉'], ['CSX', '長沙'], ['DLC', '大連'],
			['CKG', '重慶'], ['XFN', '襄陽'], ['JXG', '嘉興'], ['XIY', '寶雞'],
			['TEN', '銅仁'], ['HYN', '台州'], ['ACX', '興義'], ['LYA', '洛陽'],
			['AVA', '安順'], ['LHW', '蘭州'], ['WUH', '武漢'], ['CGD', '常德']
		]
	},
	{
		region: '北美洲（美國/加拿大/墨西哥/加勒比）',
		items: [
			['SJC', '聖荷西'], ['LAX', '洛杉磯'], ['SFO', '舊金山'], ['SMF', '沙加緬度'],
			['SAN', '聖地牙哥'], ['SEA', '西雅圖'], ['PDX', '波特蘭'], ['LAS', '拉斯維加斯'],
			['PHX', '鳳凰城'], ['DEN', '丹佛'], ['SLC', '鹽湖城'], ['ABQ', '阿爾伯克基'],
			['HNL', '檀香山'], ['ANC', '安克拉治'], ['ORD', '芝加哥'], ['DFW', '達拉斯'],
			['IAH', '休士頓'], ['AUS', '奧斯汀'], ['SAT', '聖安東尼奧'], ['OKC', '奧克拉荷馬市'],
			['MCI', '堪薩斯城'], ['STL', '聖路易斯'], ['OMA', '奧馬哈'], ['MSP', '明尼阿波利斯'],
			['FSD', '蘇福爾斯'], ['MEM', '孟菲斯'], ['BNA', '納許維爾'], ['IAD', '華盛頓'],
			['EWR', '紐瓦克'], ['JFK', '紐約'], ['BOS', '波士頓'], ['PHL', '費城'],
			['PIT', '匹茲堡'], ['CLE', '克里夫蘭'], ['CMH', '哥倫布'], ['CVG', '辛辛那提'],
			['DTW', '底特律'], ['IND', '印第安納波利斯'], ['CLT', '夏洛特'], ['RDU', '羅利達勒姆'],
			['ATL', '亞特蘭大'], ['MIA', '邁阿密'], ['TPA', '坦帕'], ['JAX', '傑克遜維爾'],
			['TLH', '塔拉哈西'], ['BGR', '班戈'], ['ORF', '諾福克'], ['RIC', '里奇蒙'],
			['YYZ', '多倫多'], ['YUL', '蒙特婁'], ['YVR', '溫哥華'], ['YYC', '卡加利'],
			['YWG', '溫尼伯'], ['YXE', '薩斯卡通'], ['YHZ', '哈利法克斯'], ['MEX', '墨西哥城'],
			['GDL', '瓜達拉哈拉'], ['QRO', '克雷塔羅'], ['MTY', '蒙特雷'], ['GUA', '瓜地馬拉市'],
			['SJU', '聖胡安'], ['KIN', '京斯敦'], ['SDQ', '聖多明哥'], ['STI', '聖地牙哥(多)'],
			['BGI', '布里奇敦']
		]
	},
	{
		region: '歐洲地區（含西歐/北歐/東歐/俄/白俄）',
		items: [
			['LHR', '倫敦'], ['MAN', '曼徹斯特'], ['DUB', '都柏林'], ['AMS', '阿姆斯特丹'],
			['BRU', '布魯塞爾'], ['LUX', '盧森堡'], ['CDG', '巴黎'], ['LYS', '里昂'],
			['MRS', '馬賽'], ['BOD', '波爾多'], ['FRA', '法蘭克福'], ['MUC', '慕尼黑'],
			['DUS', '杜塞道夫'], ['TXL', '柏林'], ['HAM', '漢堡'], ['STR', '斯圖加特'],
			['ZRH', '蘇黎世'], ['GVA', '日內瓦'], ['VIE', '維也納'], ['BTS', '布拉提斯拉瓦'],
			['PRG', '布拉格'], ['WAW', '華沙'], ['WRO', '弗羅茨瓦夫'], ['BUD', '布達佩斯'],
			['OTP', '布加勒斯特'], ['SOF', '索菲亞'], ['BEG', '貝爾格萊德'], ['ZAG', '薩格勒布'],
			['LJU', '盧比安納'], ['SKP', '斯科普里'], ['TIA', '地拉那'], ['PRN', '普里斯提納'],
			['ATH', '雅典'], ['SKG', '塞薩洛尼基'], ['MAD', '馬德里'], ['BCN', '巴塞隆納'],
			['LIS', '里斯本'], ['MXP', '米蘭'], ['FCO', '羅馬'], ['PMO', '巴勒莫'],
			['MLA', '瓦萊塔'], ['LCA', '尼科西亞'], ['CPH', '哥本哈根'], ['ARN', '斯德哥爾摩'],
			['GOT', '哥德堡'], ['OSL', '奧斯陸'], ['HEL', '赫爾辛基'], ['KEF', '雷克雅維克'],
			['TLL', '塔林'], ['RIX', '里加'], ['VNO', '維爾紐斯'], ['KBP', '基輔'],
			['KIV', '基希涅夫'], ['IST', '伊斯坦堡'], ['ADB', '伊茲密爾'], ['TBS', '第比利斯'],
			['ALA', '阿拉木圖'], ['AKX', '阿克托貝'], ['DME', '莫斯科'], ['LED', '聖彼得堡'],
			['MSQ', '明斯克']
		]
	},
	{
		region: '拉丁美洲與加勒比',
		items: [
			['GRU', '聖保羅'], ['GIG', '里約熱內盧'], ['VCP', '坎皮納斯'], ['BSB', '巴西利亞'],
			['CNF', '貝洛奧里藏特'], ['CWB', '庫里提巴'], ['POA', '阿雷格里港'], ['FLN', '弗洛里亞諾波利斯'],
			['FOR', '福塔雷薩'], ['REC', '勒西菲'], ['SSA', '薩爾瓦多'], ['BEL', '貝倫'],
			['MAO', '馬瑙斯'], ['GYN', '戈亞尼亞'], ['VIX', '維多利亞'], ['CGB', '庫亞巴'],
			['PMW', '帕爾馬斯'], ['UDI', '烏貝蘭迪亞'], ['RAO', '里貝朗普雷圖'], ['SJP', '聖若澤杜里奧普雷圖'],
			['SJK', '聖若澤杜斯坎普斯'], ['SOD', '索羅卡巴'], ['QWJ', '亞美利加納'], ['ARU', '阿拉薩圖巴'],
			['CFC', '卡薩多爾'], ['XAP', '沙佩科'], ['JOI', '若因維利'], ['NVT', '廷博'],
			['JDO', '北茹阿澤魯'], ['CAW', '坎普斯'], ['EZE', '布宜諾斯艾利斯'], ['COR', '哥多華'],
			['NQN', '內烏肯'], ['SCL', '聖地牙哥(智)'], ['ARI', '阿里卡'], ['ASU', '亞松森'],
			['BOG', '波哥大'], ['MDE', '麥德林'], ['CLO', '卡利'], ['BAQ', '巴蘭基亞'],
			['LIM', '利馬'], ['UIO', '基多'], ['GYE', '瓜亞基爾'], ['LPB', '拉巴斯'],
			['PTY', '巴拿馬城'], ['SJO', '聖荷西(哥)'], ['TGU', '德古西加巴'], ['SAP', '聖佩德羅蘇拉'],
			['GEO', '喬治敦'], ['PBM', '帕拉馬里博'], ['POS', '西班牙港'], ['GND', '聖喬治']
		]
	},
	{
		region: '中東地區',
		items: [
			['DXB', '杜拜'], ['DOH', '杜哈'], ['BAH', '麥納瑪'], ['KWI', '科威特城'],
			['MCT', '馬斯喀特'], ['DMM', '達曼'], ['RUH', '利雅德'], ['JED', '吉達'],
			['AMM', '安曼'], ['BEY', '貝魯特'], ['TLV', '特拉維夫'], ['HFA', '海法'],
			['ZDM', '拉馬拉'], ['BGW', '巴格達'], ['BSR', '巴斯拉'], ['EBL', '艾比爾'],
			['ISU', '蘇萊曼尼亞'], ['NJF', '納傑夫'], ['XNH', '納西里耶'], ['GYD', '巴庫'],
			['LLK', '阿斯塔拉'], ['EVN', '葉里溫']
		]
	},
	{
		region: '非洲地區',
		items: [
			['JNB', '約翰尼斯堡'], ['CPT', '開普敦'], ['DUR', '德班'], ['GBE', '嘉柏隆里'],
			['WDH', '溫荷克'], ['HRE', '哈拉雷'], ['MPM', '馬布多'], ['LUN', '路沙卡'],
			['LLW', '里朗威'], ['TNR', '安塔那那利佛'], ['MRU', '路易港'], ['RUN', '聖但尼'],
			['NBO', '奈洛比'], ['MBA', '蒙巴薩'], ['DAR', '三蘭港'], ['KGL', '吉佳利'],
			['EBB', '坎帕拉'], ['ADD', '阿迪斯阿貝巴'], ['JIB', '吉布地'], ['CAI', '開羅'],
			['ALG', '阿爾及爾'], ['ORN', '瓦赫蘭'], ['AAE', '安納巴'], ['CZL', '君士坦丁'],
			['TUN', '突尼斯'], ['ACC', '阿克拉'], ['LOS', '拉哥斯'], ['DKR', '達卡'],
			['ABJ', '阿比讓'], ['ASK', '雅穆蘇克羅'], ['OUA', '瓦加杜古'], ['DLA', '杜阿拉'],
			['FIH', '金夏沙'], ['LAD', '羅安達']
		]
	},
	{
		region: '大洋洲',
		items: [
			['SYD', '雪梨'], ['MEL', '墨爾本'], ['BNE', '布里斯本'], ['PER', '伯斯'],
			['ADL', '阿德萊德'], ['CBR', '坎培拉'], ['HBA', '荷巴特'], ['AKL', '奧克蘭'],
			['CHC', '基督城'], ['SUV', '蘇瓦'], ['PPT', '大溪地'], ['NOU', '努美阿']
		]
	}
];

function generateRandomSecretPath() {
	var chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
	var out = '/cfip-speed-';
	var i;
	if (window.crypto && window.crypto.getRandomValues) {
		var buf = new Uint8Array(12);
		window.crypto.getRandomValues(buf);
		for (i = 0; i < buf.length; i++)
			out += chars.charAt(buf[i] % chars.length);
		return out;
	}
	for (i = 0; i < 12; i++)
		out += chars.charAt(Math.floor(Math.random() * chars.length));
	return out;
}

function copyTextWithFeedback(text, targetEl, btnEl, origLabel) {
	function onSuccess() {
		if (btnEl) {
			btnEl.textContent = _('已複製！');
			window.setTimeout(function() {
				btnEl.textContent = origLabel;
			}, 2000);
		}
	}
	function fallbackCopy() {
		if (!targetEl)
			return false;
		targetEl.focus();
		targetEl.select();
		if (typeof targetEl.setSelectionRange === 'function')
			targetEl.setSelectionRange(0, text.length);
		try {
			if (document.execCommand('copy')) {
				onSuccess();
				return true;
			}
		} catch (e) {}
		ui.addNotification(null, E('p', _('自動複製受限，已全選文字，請按 Ctrl+C 手動複製。')), 'info');
		return false;
	}
	if (navigator.clipboard && window.isSecureContext) {
		navigator.clipboard.writeText(text).then(onSuccess).catch(fallbackCopy);
	} else {
		fallbackCopy();
	}
}

function showWorkerModal() {
	var secretPathInput = E('input', {
		'type': 'text',
		'class': 'cbi-input-text',
		'readonly': 'readonly',
		'style': 'flex:1 1 auto; min-width:180px; font-family:monospace;',
		'value': generateRandomSecretPath()
	});

	var testCmdPre = E('pre', {
		'style': 'margin:6px 0 0 0; padding:8px 10px; background:#1e1e1e; color:#d4d4d4; border-radius:4px; font-size:12px; line-height:1.45; white-space:pre-wrap; overflow-wrap:anywhere;'
	}, '');

	function updateTestCmd() {
		var p = secretPathInput.value;
		testCmdPre.textContent =
			'curl -sS -D - -o /dev/null -r 0-65535 "https://speed.yourdomain.com' + p + '"\n' +
			'# 預期應回傳 HTTP 206 及 content-range: bytes 0-65535/209715200';
	}
	updateTestCmd();

	var copyPathBtn = E('button', {
		'type': 'button',
		'class': 'btn cbi-button cbi-button-action',
		'click': function(ev) {
			ev.preventDefault();
			copyTextWithFeedback(secretPathInput.value, secretPathInput, copyPathBtn, _('複製路徑'));
		}
	}, _('複製路徑'));

	var regenPathBtn = E('button', {
		'type': 'button',
		'class': 'btn cbi-button cbi-button-neutral',
		'click': function(ev) {
			ev.preventDefault();
			secretPathInput.value = generateRandomSecretPath();
			updateTestCmd();
		}
	}, _('換一組'));

	var codeArea = E('textarea', {
		'readonly': 'readonly',
		'rows': '15',
		'style': 'width:100%; box-sizing:border-box; font-family:monospace; font-size:12px; line-height:1.45; padding:10px; background:#1e1e1e; color:#d4d4d4; border:1px solid #444; border-radius:4px; resize:vertical; white-space:pre;'
	}, WORKER_CODE);

	var copyCodeBtn = E('button', {
		'type': 'button',
		'class': 'btn cbi-button cbi-button-positive',
		'click': function(ev) {
			ev.preventDefault();
			copyTextWithFeedback(WORKER_CODE, codeArea, copyCodeBtn, _('一鍵複製 Worker 代碼'));
		}
	}, _('一鍵複製 Worker 代碼'));

	ui.showModal(_('自建 Cloudflare Workers 測速端點（免改代碼版・免費額度教學）'), [
		E('div', { 'style': 'max-height:70vh; overflow-y:auto; padding-right:4px; overscroll-behavior:contain;' }, [
			E('div', { 'style': 'margin:0 0 10px 0; padding:8px 10px; border-left:4px solid #c82333; background:rgba(200,35,51,0.1); border-radius:3px; line-height:1.55;' }, [
				E('strong', { 'style': 'color:#dc3545;' }, _('⚠️ 風險提示（封網域風險自行承擔）：')),
				E('span', {}, _('透過 Cloudflare Workers 傳輸大量非 HTML 二進制測速串流（尤其搭配 *.dpdns.org 等免費二級域名）可能觸發 Cloudflare 條款（Section 2.8）或網路濫用風控，導致該網域或端點遭 HTTP 403 封鎖（Website Access Blocked）。請勿綁定重要主力網域；採用自建測速即代表相關封鎖風險由使用者自行承擔，日常建議優先使用內建的 Parallels / 社群 CDN 測速源。'))
			]),
			E('p', { 'style': 'margin-top:0; margin-bottom:8px;' },
				_('此 Worker 腳本所有設定皆改為讀取 Cloudflare 環境變數，貼上部署一次後代碼永遠不用修改。本插件已將「延遲 / HTTPing / 網域 WS 探測」與「大檔下載測速」完全分離：前段探測一律走 Cloudflare 官方端點，最後僅抽取延遲最低的少量候選 IP 呼叫你的 Worker 下載（無論是否開啟「自動展開 /24」，每次都只消耗約 25–60 次請求，免費額度每日 10 萬次完全夠用）。')),
			E('h4', { 'style': 'margin:10px 0 6px 0;' }, _('部署步驟（4 步完成）')),
			E('ol', { 'style': 'margin:0 0 10px 18px; padding:0; line-height:1.6;' }, [
				E('li', {}, _('登入 Cloudflare Dashboard → Workers & Pages → Create → Start with Hello World! → Deploy → 點擊 Edit code，清空並貼上下方 worker.js 代碼後點擊 Deploy。')),
				E('li', {}, [
					_('進入該 Worker 的 '),
					E('strong', {}, 'Settings → Variables and Secrets → Add'),
					_('，新增變數 '),
					E('code', {}, 'SECRET_PATH'),
					_('（建議類型選 Secret），貼入隨機私密路徑（可選另加 '),
					E('code', {}, 'DEFAULT_MB'),
					_(' 預設 200、'),
					E('code', {}, 'MAX_MB'),
					_(' 預設 1024）：')
				]),
				E('div', { 'style': 'display:flex; gap:6px; align-items:center; flex-wrap:wrap; margin:6px 0 8px 0;' }, [
					secretPathInput, copyPathBtn, regenPathBtn
				]),
				E('li', {}, [
					_('進入 '),
					E('strong', {}, 'Settings → Domains & Routes → Add → Custom Domain'),
					_('，綁定獨立測速子網域（例如 '),
					E('code', {}, 'speed.yourdomain.com'),
					_('，切勿使用 *.workers.dev，亦勿使用主力網域或 *.dpdns.org 等高風控免費域名）。')
				]),
				E('li', {}, [
					_('回到本插件：將「下載測速 URL 來源」設為「自定義測速 URL」，填入 '),
					E('code', {}, 'https://speed.yourdomain.com' + _('（加上你的 SECRET_PATH）')),
					_(' 即可（已內建分離測速保護，無論是否展開 /24 皆不會消耗多餘額度）。')
				])
			]),
			E('div', { 'style': 'display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin:10px 0 6px 0;' }, [
				E('strong', {}, _('Worker 完整代碼（worker.js，直接貼上即可）')),
				copyCodeBtn
			]),
			codeArea,
			E('h4', { 'style': 'margin:12px 0 4px 0;' }, _('SSH 快速驗證指令（部署後執行）')),
			testCmdPre
		]),
		E('div', { 'class': 'right', 'style': 'margin-top:12px;' }, [
			E('button', {
				'type': 'button',
				'class': 'btn cbi-button cbi-button-apply',
				'click': ui.hideModal
			}, _('關閉視窗'))
		])
	]);
}

function getAllSupportedAiColos() {
	var all = [];
	COLO_GROUPS.forEach(function(grp) {
		grp.items.forEach(function(pair) {
			if (AI_UNSUPPORTED_COLOS.indexOf(pair[0]) === -1 && all.indexOf(pair[0]) === -1)
				all.push(pair[0]);
		});
	});
	return all;
}

function parseColoList(val) {
	return String(val || '')
		.toUpperCase()
		.split(',')
		.map(function(s) { return s.replace(/[^A-Z]/g, ''); })
		.filter(function(s) { return s.length > 0; });
}

function setInputValue(inputEl, newVal) {
	if (!inputEl)
		return;
	inputEl.value = newVal;
	inputEl.dispatchEvent(new Event('input', { bubbles: true }));
	inputEl.dispatchEvent(new Event('change', { bubbles: true }));
}

function getFormOptionValue(formMap, sectionId, optionName, fallbackVal) {
	if (formMap && typeof formMap.lookupOption === 'function') {
		var opts = formMap.lookupOption(optionName, sectionId);
		if (opts && opts[0] && typeof opts[0].formvalue === 'function') {
			var fv = opts[0].formvalue(sectionId);
			if (fv !== undefined && fv !== null && fv !== '')
				return String(fv);
		}
	}
	var el = document.getElementById('widget.cbid.cfip.' + sectionId + '.' + optionName);
	if (el) {
		if (el.value !== undefined && el.value !== '')
			return String(el.value);
		var inner = el.querySelector('select, input[type="hidden"], input');
		if (inner && inner.value !== undefined && inner.value !== '')
			return String(inner.value);
	}
	var saved = uci.get('cfip', sectionId, optionName);
	if (saved !== undefined && saved !== null && saved !== '')
		return String(saved);
	return fallbackVal;
}

function getCurrentColoMode(formMap) {
	return getFormOptionValue(formMap, 'main', 'colo_mode', 'blacklist');
}

function showColoModal(inputEl, formMap) {
	var mode = getCurrentColoMode(formMap);
	var isBlacklist = (mode === 'blacklist');
	var badgeEls = [];
	var groupContainers = [];

	function refreshBadges() {
		var selected = parseColoList(inputEl ? inputEl.value : '');
		badgeEls.forEach(function(entry) {
			var active = selected.indexOf(entry.code) !== -1;
			entry.btn.style.background = active ? (isBlacklist ? '#c82333' : '#0069d9') : '';
			entry.btn.style.color = active ? '#fff' : '';
			entry.btn.style.borderColor = active ? (isBlacklist ? '#bd2130' : '#0062cc') : '#555';
		});
	}

	var searchInput = E('input', {
		'type': 'text',
		'class': 'cbi-input-text',
		'style': 'width:100%; box-sizing:border-box; margin-bottom:10px;',
		'placeholder': _('搜尋機房代碼或城市名稱（例如 NRT、東京、HKG、倫敦）...'),
		'input': function() {
			var q = String(searchInput.value || '').trim().toUpperCase();
			groupContainers.forEach(function(gc) {
				var visibleCount = 0;
				gc.items.forEach(function(item) {
					var match = !q || item.searchKey.indexOf(q) !== -1;
					item.btn.style.display = match ? '' : 'none';
					if (match)
						visibleCount++;
				});
				gc.el.style.display = (visibleCount > 0) ? '' : 'none';
			});
		}
	});

	var groupNodes = COLO_GROUPS.map(function(grp) {
		var itemRefs = [];
		var btns = grp.items.map(function(pair) {
			var code = pair[0];
			var city = pair[1];
			var label = code + ' ' + city;
			var btn = E('button', {
				'type': 'button',
				'class': 'btn cbi-button',
				'style': 'margin:0; padding:5px 10px; font-size:13px; line-height:1.4; border:1px solid #555; transition:none; transform:none; box-shadow:none;',
				'click': function() {
					var list = parseColoList(inputEl ? inputEl.value : '');
					var idx = list.indexOf(code);
					if (idx === -1)
						list.push(code);
					else
						list.splice(idx, 1);
					setInputValue(inputEl, list.join(','));
					refreshBadges();
				}
			}, label);
			badgeEls.push({ code: code, btn: btn });
			itemRefs.push({ btn: btn, searchKey: label.toUpperCase() });
			return btn;
		});

		var grpDiv = E('div', { 'style': 'margin-bottom:14px;' }, [
			E('h4', { 'style': 'margin:6px 0 8px 0;' }, _(grp.region) + ' (' + grp.items.length + ')'),
			E('div', { 'style': 'display:flex; flex-wrap:wrap; gap:6px;' }, btns)
		]);
		groupContainers.push({ el: grpDiv, items: itemRefs });
		return grpDiv;
	});

	refreshBadges();

	var quickBtns = [];
	if (isBlacklist) {
		quickBtns.push(E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-negative',
			'click': function() {
				setInputValue(inputEl, AI_UNSUPPORTED_COLOS.join(','));
				refreshBadges();
			}
		}, _('一鍵排除不支援 AI 地區 (港/澳/中/俄/白)')));
		quickBtns.push(E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function() {
				setInputValue(inputEl, 'HKG,MFM');
				refreshBadges();
			}
		}, _('僅排除港澳 (HKG,MFM)')));
	} else {
		quickBtns.push(E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function() {
				setInputValue(inputEl, 'NRT,KIX,ICN,SIN,TPE,SJC,LAX,ORD');
				refreshBadges();
			}
		}, _('填入常用非香港 (日/韓/新/台/美)')));
		quickBtns.push(E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-positive',
			'click': function() {
				setInputValue(inputEl, getAllSupportedAiColos().join(','));
				refreshBadges();
			}
		}, _('一鍵勾選全球支援 AI 地區')));
	}
	quickBtns.push(E('button', {
		'type': 'button',
		'class': 'btn cbi-button cbi-button-reset',
		'click': function() {
			setInputValue(inputEl, '');
			refreshBadges();
		}
	}, _('清空全部')));

	ui.showModal(_('Cloudflare 全球機房代碼表 (-cfcolo)'), [
		E('p', { 'style': 'margin-bottom:8px;' },
			isBlacklist
				? _('目前為【黑名單模式】：紅色標記的機房將被排除，其餘全球機房全數收錄（留空代表全部允許）。')
				: _('目前為【白名單模式】：藍色標記的機房將被保留（留空代表全部允許）。')),
		searchInput,
		E('div', { 'style': 'margin-bottom:10px; display:flex; gap:8px; flex-wrap:wrap;' }, quickBtns),
		E('div', {
			'style': 'max-height:52vh; overflow-y:auto; padding:6px 8px 6px 2px; overscroll-behavior:contain; transform:translateZ(0); backface-visibility:hidden;'
		}, groupNodes),
		E('div', { 'class': 'right', 'style': 'margin-top:12px;' }, [
			E('button', {
				'type': 'button',
				'class': 'btn cbi-button cbi-button-positive',
				'click': ui.hideModal
			}, _('完成並關閉'))
		])
	]);
}

function formatPhase(phase) {
	var map = {
		idle: _('空閒待命'),
		collecting_sources: _('正在抓取與合併 IP 源...'),
		probing: _('正在進行延遲與下載測速...'),
		syncing: _('正在上傳至 GitHub...')
	};
	return map[phase] || phase || _('未知');
}

function formatSyncStatus(st) {
	var map = {
		never: _('尚未執行'),
		success: _('上傳成功'),
		unchanged: _('內容無變化（已略過）'),
		failed: _('上傳失敗（請檢視日誌）'),
		disabled: _('未啟用遠端同步'),
		skipped_empty: _('已觸發熔斷保護（保留舊清單）')
	};
	return map[st] || st || _('未知');
}

function formatDirectText(st) {
	if (!st || !st.direct_connect)
		return _('已關閉（跟隨系統預設路由）');
	var wan = st.wan_dev ? st.wan_dev : _('自動偵測');
	return _('已啟用強制直連（WAN: %s + cgroupv2/nft 旁路）').format(wan);
}

function formatVersionText(curVer, latestVer, hasUpdate) {
	var curStr = (curVer && curVer !== 'unknown') ? ('v' + curVer) : _('未知');
	if (hasUpdate && latestVer)
		return curStr + ' → ' + _('發現新版 v%s').format(latestVer);
	if (latestVer)
		return curStr + ' (' + _('已是最新') + ')';
	return curStr;
}

function formatUpdateProgress(st) {
	var map = {
		checking: _('正在檢查版本...'),
		downloading: _('正在下載更新包...'),
		installing: _('正在安裝更新...')
	};
	return map[st] || _('正在更新...');
}

function renderResultsRows(tbody, data) {
	while (tbody.firstChild)
		tbody.removeChild(tbody.firstChild);

	var items = (data && Array.isArray(data.items)) ? data.items : [];
	if (items.length === 0) {
		tbody.appendChild(E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td center', 'colspan': '6' }, _('尚無優選結果，請點擊上方「立即執行優選並同步」按鈕。'))
		]));
		return;
	}

	items.forEach(function(item) {
		tbody.appendChild(E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td' }, String(item.rank || '')),
			E('td', { 'class': 'td' }, E('code', {}, String(item.ip || ''))),
			E('td', { 'class': 'td' }, String(item.latency_ms || '-') + ' ms'),
			E('td', { 'class': 'td' }, String(item.loss || '-')),
			E('td', { 'class': 'td' }, String(item.speed_mbs || '-') + ' MB/s'),
			E('td', { 'class': 'td' }, String(item.colo || '-'))
		]));
	});
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('cfip'),
			callGetStatus(),
			callGetResults(),
			callGetLog(),
			callGetUpdateStatus()
		]);
	},

	render: function(data) {
		var statusData = data[1] || {};
		var resultsData = data[2] || {};
		var logData = data[3] || {};
		var updData = data[4] || {};

		var isRunning = !!statusData.running;
		var isStopping = false;
		var optimisticUntil = 0;
		var cachedLatestVer = '';
		var cachedHasUpdate = false;
		var updatePollTimer = null;

		var statusStateEl = E('strong', {}, formatPhase(statusData.phase));
		var pkgVerEl = E('span', {}, formatVersionText(statusData.pkg_version, '', false));
		var engineEl = E('span', {}, statusData.cfst_ready ? _('CloudflareST 就緒') : _('未安裝 cfst（將自動使用 curl 備援）'));
		var directEl = E('span', {}, formatDirectText(statusData));
		var lastRunEl = E('span', {}, statusData.last_run || _('尚未執行'));
		var countEl = E('span', {}, String(statusData.last_count || 0));
		var syncEl = E('span', {}, formatSyncStatus(statusData.last_sync_status) + (statusData.last_sync_time ? (' (' + statusData.last_sync_time + ')') : ''));
		var errEl = E('span', { 'style': 'color:#c00;' }, statusData.last_error || '');

		var lastLogText = (logData && logData.log) || '';
		var logBoxEl = E('pre', {
			'style': 'max-height:320px; overflow:auto; padding:12px; background:#1e1e1e; color:#d4d4d4; border-radius:4px; font-size:14px; line-height:1.5; margin:0; white-space:pre-wrap; overflow-wrap:anywhere;'
		}, lastLogText || _('（目前尚無日誌紀錄）'));

		var tbody = E('tbody', {});
		renderResultsRows(tbody, resultsData);

		var runBtn, syncBtn, checkUpdBtn, doUpdBtn, m, s, o;

		function warnUnsavedProxy(actionLabel) {
			var curProxyPreset = getFormOptionValue(m, 'main', 'github_proxy_preset', '');
			var savedProxyPreset = String(uci.get('cfip', 'main', 'github_proxy_preset') || '');
			var curApiProxy = getFormOptionValue(m, 'main', 'github_api_proxy', '');
			var savedApiProxy = String(uci.get('cfip', 'main', 'github_api_proxy') || '');
			if (curProxyPreset !== savedProxyPreset || curApiProxy !== savedApiProxy) {
				ui.addNotification(null, E('p', _('提醒：GitHub 下載反代鏡像變更尚未「儲存並套用」，本次%s仍會使用已儲存的設定。').format(actionLabel)), 'warning');
			}
		}

		function startUpdatePolling() {
			if (updatePollTimer)
				return;
			updatePollTimer = window.setInterval(function() {
				callGetUpdateStatus().then(function(st) {
					if (!st)
						return;
					if (st.updating) {
						doUpdBtn.style.display = '';
						doUpdBtn.disabled = true;
						checkUpdBtn.disabled = true;
						doUpdBtn.textContent = formatUpdateProgress(st.status);
						return;
					}
					window.clearInterval(updatePollTimer);
					updatePollTimer = null;
					checkUpdBtn.disabled = false;
					if (st.status === 'done') {
						doUpdBtn.style.display = 'none';
						pkgVerEl.textContent = formatVersionText(st.latest_version || st.current_version, st.latest_version, false);
						pkgVerEl.style.color = '';
						pkgVerEl.style.fontWeight = '';
						ui.addNotification(null, E('p', _('已成功更新至 v%s，頁面將在 2 秒後自動重新載入...').format(st.latest_version || st.current_version)), 'info');
						window.setTimeout(function() {
							window.location.reload();
						}, 1800);
					} else if (st.status === 'failed') {
						doUpdBtn.disabled = false;
						doUpdBtn.textContent = cachedLatestVer ? _('立即更新 (v%s)').format(cachedLatestVer) : _('重試更新');
						ui.addNotification(null, E('p', String(st.message || _('更新失敗'))), 'error');
					}
				}).catch(function() {});
			}, 1500);
		}

		function syncRunButtonState() {
			if (isRunning) {
				runBtn.textContent = isStopping ? _('正在停止...') : _('停止優選任務');
				runBtn.className = 'btn cbi-button cbi-button-negative';
				runBtn.style.backgroundColor = '#c82333';
				runBtn.style.borderColor = '#bd2130';
				runBtn.style.color = '#fff';
				runBtn.disabled = isStopping;
				if (syncBtn)
					syncBtn.disabled = true;
			} else {
				runBtn.textContent = _('立即執行優選並同步');
				runBtn.className = 'btn cbi-button cbi-button-apply';
				runBtn.style.backgroundColor = '';
				runBtn.style.borderColor = '';
				runBtn.style.color = '';
				runBtn.disabled = false;
				if (syncBtn)
					syncBtn.disabled = false;
			}
		}

		function applyStatusUpdate(st, r, lg) {
			var nextLog = (lg && lg.log) || '';
			statusStateEl.textContent = formatPhase(st.phase);
			if (st.pkg_version && !cachedHasUpdate)
				pkgVerEl.textContent = formatVersionText(st.pkg_version, cachedLatestVer, false);
			engineEl.textContent = st.cfst_ready ? _('CloudflareST 就緒') : _('未安裝 cfst（將自動使用 curl 備援）');
			directEl.textContent = formatDirectText(st);
			lastRunEl.textContent = st.last_run || _('尚未執行');
			countEl.textContent = String(st.last_count || 0);
			syncEl.textContent = formatSyncStatus(st.last_sync_status) + (st.last_sync_time ? (' (' + st.last_sync_time + ')') : '');
			errEl.textContent = st.last_error || '';

			if (st.running) {
				isRunning = true;
				optimisticUntil = 0;
			} else if (Date.now() >= optimisticUntil) {
				isRunning = false;
				isStopping = false;
			}
			syncRunButtonState();

			renderResultsRows(tbody, r);
			if (nextLog !== lastLogText) {
				var wasAtBottom = (logBoxEl.scrollHeight - logBoxEl.scrollTop - logBoxEl.clientHeight) < 40;
				lastLogText = nextLog;
				logBoxEl.textContent = nextLog || _('（目前尚無日誌紀錄）');
				if (wasAtBottom)
					logBoxEl.scrollTop = logBoxEl.scrollHeight;
			}
		}

		runBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-apply',
			'click': function(ev) {
				ev.preventDefault();
				if (isRunning) {
					if (isStopping)
						return;
					isStopping = true;
					optimisticUntil = 0;
					syncRunButtonState();
					callStopNow().then(function() {
						ui.addNotification(null, E('p', _('已停止背景優選任務。')), 'info');
						isRunning = false;
						isStopping = false;
						syncRunButtonState();
						return Promise.all([callGetStatus(), callGetResults(), callGetLog()]).then(function(res) {
							applyStatusUpdate(res[0] || {}, res[1] || {}, res[2] || {});
						});
					}).catch(function(err) {
						isStopping = false;
						syncRunButtonState();
						ui.addNotification(null, E('p', _('停止失敗: ') + String((err && err.message) || err)), 'error');
					});
				} else {
					isRunning = true;
					isStopping = false;
					optimisticUntil = Date.now() + 3000;
					syncRunButtonState();
					callRunNow().then(function() {
						ui.addNotification(null, E('p', _('已啟動背景優選任務，可隨時點擊紅色「停止優選任務」按鈕中止。')), 'info');
					}).catch(function(err) {
						isRunning = false;
						optimisticUntil = 0;
						syncRunButtonState();
						ui.addNotification(null, E('p', _('啟動失敗: ') + String((err && err.message) || err)), 'error');
					});
				}
			}
		}, _('立即執行優選並同步'));

		syncBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-action',
			'click': function(ev) {
				ev.preventDefault();
				if (isRunning)
					return;
				isRunning = true;
				isStopping = false;
				optimisticUntil = Date.now() + 3000;
				syncRunButtonState();
				callSyncGithub().then(function() {
					ui.addNotification(null, E('p', _('已啟動 GitHub 上傳任務。')), 'info');
				}).catch(function(err) {
					isRunning = false;
					optimisticUntil = 0;
					syncRunButtonState();
					ui.addNotification(null, E('p', _('啟動失敗: ') + String((err && err.message) || err)), 'error');
				});
			}
		}, _('僅上傳現有清單至 GitHub'));

		syncRunButtonState();

		var dlBtn = E('button', {
			'class': 'btn cbi-button cbi-button-positive',
			'click': ui.createHandlerFn(this, function() {
				var arch = getFormOptionValue(m, 'main', 'cfst_arch', 'amd64');
				var curBin = getFormOptionValue(m, 'main', 'cfst_bin', '/usr/bin/cfst');
				var savedBin = String(uci.get('cfip', 'main', 'cfst_bin') || '/usr/bin/cfst');
				warnUnsavedProxy(_('下載'));
				if (curBin !== savedBin) {
					ui.addNotification(null, E('p', _('提醒：CloudflareST 路徑變更尚未「儲存並套用」，本次下載仍會安裝到已儲存的路徑。')), 'warning');
				}
				ui.addNotification(null, E('p', _('正在下載 CloudflareST (%s)...').format(arch)), 'info');
				return callDownloadCfst(arch).then(function(res) {
					if (res && res.ok)
						ui.addNotification(null, E('p', String(res.message)), 'info');
					else
						ui.addNotification(null, E('p', String((res && res.message) || _('下載失敗'))), 'error');
				});
			})
		}, _('下載 / 更新 CloudflareST'));

		checkUpdBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-neutral',
			'click': function(ev) {
				ev.preventDefault();
				warnUnsavedProxy(_('檢查更新'));
				checkUpdBtn.disabled = true;
				checkUpdBtn.textContent = _('正在檢查...');
				callCheckUpdate().then(function(res) {
					checkUpdBtn.disabled = false;
					checkUpdBtn.textContent = _('檢查更新');
					if (!res || !res.ok) {
						ui.addNotification(null, E('p', String((res && res.message) || _('檢查更新失敗'))), 'error');
						return;
					}
					cachedLatestVer = String(res.latest_version || '');
					cachedHasUpdate = !!res.has_update;
					pkgVerEl.textContent = formatVersionText(res.current_version, cachedLatestVer, cachedHasUpdate);
					var viaText = res.mirror ? _('（透過鏡像 %s）').format(res.mirror) : _('（直連 GitHub）');
					if (cachedHasUpdate) {
						pkgVerEl.style.color = '#28a745';
						pkgVerEl.style.fontWeight = 'bold';
						doUpdBtn.textContent = _('立即更新 (v%s)').format(cachedLatestVer);
						doUpdBtn.disabled = false;
						doUpdBtn.style.display = '';
						ui.addNotification(null, E('p', _('發現新版本 v%s（目前 v%s）%s，請點擊「立即更新」按鈕。').format(cachedLatestVer, res.current_version, viaText)), 'info');
					} else {
						pkgVerEl.style.color = '';
						pkgVerEl.style.fontWeight = '';
						doUpdBtn.style.display = 'none';
						ui.addNotification(null, E('p', _('目前已是最新版本 v%s %s。').format(res.current_version, viaText)), 'info');
					}
				}).catch(function(err) {
					checkUpdBtn.disabled = false;
					checkUpdBtn.textContent = _('檢查更新');
					ui.addNotification(null, E('p', _('檢查更新失敗: ') + String((err && err.message) || err)), 'error');
				});
			}
		}, _('檢查更新'));

		doUpdBtn = E('button', {
			'type': 'button',
			'class': 'btn cbi-button cbi-button-positive',
			'style': 'display:none;',
			'click': function(ev) {
				ev.preventDefault();
				warnUnsavedProxy(_('更新'));
				doUpdBtn.disabled = true;
				checkUpdBtn.disabled = true;
				doUpdBtn.textContent = _('正在啟動更新...');
				callSelfUpdate().then(function() {
					ui.addNotification(null, E('p', _('已啟動背景更新任務，安裝完成後將自動重整頁面...')), 'info');
					startUpdatePolling();
				}).catch(function(err) {
					doUpdBtn.disabled = false;
					checkUpdBtn.disabled = false;
					doUpdBtn.textContent = cachedLatestVer ? _('立即更新 (v%s)').format(cachedLatestVer) : _('立即更新');
					ui.addNotification(null, E('p', _('啟動更新失敗: ') + String((err && err.message) || err)), 'error');
				});
			}
		}, _('立即更新'));

		if (updData && updData.updating) {
			cachedLatestVer = String(updData.latest_version || '');
			doUpdBtn.style.display = '';
			doUpdBtn.disabled = true;
			checkUpdBtn.disabled = true;
			doUpdBtn.textContent = formatUpdateProgress(updData.status);
			startUpdatePolling();
		}

		var clearLogBtn = E('button', {
			'class': 'btn cbi-button cbi-button-reset',
			'click': ui.createHandlerFn(this, function() {
				return callClearLog().then(function() {
					lastLogText = '';
					logBoxEl.textContent = _('（日誌已清空）');
				});
			})
		}, _('清空日誌'));

		var statusSection = E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('即時運行狀態')),
			E('div', { 'class': 'table' }, [
				E('div', { 'class': 'tr' }, [
					E('div', { 'class': 'td left', 'style': 'width:25%' }, _('目前階段')),
					E('div', { 'class': 'td left' }, statusStateEl)
				]),
				E('div', { 'class': 'tr' }, [
					E('div', { 'class': 'td left' }, _('套件版本')),
					E('div', { 'class': 'td left' }, pkgVerEl)
				]),
				E('div', { 'class': 'tr' }, [
					E('div', { 'class': 'td left' }, _('測速引擎狀態')),
					E('div', { 'class': 'td left' }, engineEl)
				]),
				E('div', { 'class': 'tr' }, [
					E('div', { 'class': 'td left' }, _('直連防代理繞過')),
					E('div', { 'class': 'td left' }, directEl)
				]),
				E('div', { 'class': 'tr' }, [
					E('div', { 'class': 'td left' }, _('上次優選時間 / 數量')),
					E('div', { 'class': 'td left' }, [ lastRunEl, ' / ', countEl, ' IPs' ])
				]),
				E('div', { 'class': 'tr' }, [
					E('div', { 'class': 'td left' }, _('GitHub 同步狀態')),
					E('div', { 'class': 'td left' }, [ syncEl, ' ', errEl ])
				])
			]),
			E('div', { 'style': 'margin-top:12px; display:flex; gap:8px; flex-wrap:wrap;' }, [
				runBtn, syncBtn, dlBtn, checkUpdBtn, doUpdBtn
			])
		]);

		m = new form.Map('cfip', _('Cloudflare IP 優選與 GitHub 同步'),
			_('自動收集官方與自訂 IP 源進行延遲/速度篩選，輸出優選清單並定時推送至 GitHub 倉庫。'));

		s = m.section(form.NamedSection, 'main', 'cfip', _('參數設定'));
		s.anonymous = true;
		s.addremove = false;

		s.tab('general', _('基礎與測速設定'));
		s.tab('sources', _('IP 源管理'));
		s.tab('schedule', _('定時任務'));
		s.tab('github', _('GitHub 自動上傳'));

		o = s.taboption('general', form.Flag, 'enabled', _('啟用優選插件'));
		o.rmempty = false;

		o = s.taboption('general', form.Flag, 'direct_connect', _('強制直連測速（繞過本機代理插件）'),
			_('強烈建議開啟：清除代理環境變數、綁定 WAN 實體出口，避免經由 OpenClash / Passwall / HomeProxy 測速導致失真。'));
		o.default = '1';
		o.rmempty = false;

		o = s.taboption('general', form.Flag, 'direct_nft_bypass', _('啟用 cgroupv2 + nftables 代理鏈旁路'),
			_('僅對測速進程生效（不影響 LAN 設備），自動對代理插件 output 鏈插入臨時 return 並繞過 TUN。'));
		o.depends('direct_connect', '1');
		o.default = '1';

		o = s.taboption('general', form.Value, 'direct_iface', _('指定直連 WAN 介面名稱（留空自動偵測）'),
			_('預設留空會自動取得 network.interface.wan 實體介面（如 pppoe-wan、eth1）。'));
		o.depends('direct_connect', '1');
		o.placeholder = 'auto';

		o = s.taboption('general', form.ListValue, 'probe_mode', _('測速引擎模式'));
		o.value('auto', _('自動（優先 CloudflareST，無二進制則自動用 curl）'));
		o.value('cfst', _('強制使用 CloudflareST'));
		o.value('curl', _('僅使用內建輕量 curl'));

		o = s.taboption('general', form.ListValue, 'cfst_arch', _('CloudflareST 目標架構'));
		o.value('amd64', 'x86_64 (amd64)');
		o.value('arm64', 'ARM64 (aarch64)');
		o.value('armv7', 'ARMv7');
		o.value('armv6', 'ARMv6');
		o.value('armv5', 'ARMv5');
		o.value('386', 'x86 (32-bit)');
		o.value('mips', 'MIPS (Big-Endian)');
		o.value('mipsle', 'MIPS (Little-Endian)');
		o.value('mips64', 'MIPS64 (Big-Endian)');
		o.value('mips64le', 'MIPS64 (Little-Endian)');

		o = s.taboption('general', form.ListValue, 'github_proxy_preset', _('GitHub 下載反代鏡像（用於下載 CloudflareST 與檢查/更新本插件）'),
			_('若路由器直連 github.com 緩慢或失敗，可選擇鏡像加速；此反代將同時套用於 CloudflareST 下載與 LuCI 檢查更新（不會用於傳送 PAT Token）。'));
		o.value('', _('不使用反代（直連 / 走路由器預設網路）'));
		o.value('https://ghfast.top', 'ghfast.top（韓國首爾節點）');
		o.value('https://gh-proxy.org', 'gh-proxy.org（gh-proxy 官方新網域）');
		o.value('https://gh-proxy.com', 'gh-proxy.com（高穩定公益鏡像）');
		o.value('https://ghproxy.net', 'ghproxy.net（高可用公益鏡像）');
		o.value('https://cdn.gh-proxy.com', 'cdn.gh-proxy.com（CDN 加速節點）');
		o.value('https://ghfile.geekertao.top', 'ghfile.geekertao.top（通用加速鏡像）');
		o.value('custom', _('自定義反代地址'));

		o = s.taboption('general', form.Value, 'github_api_proxy', _('自定義 GitHub 下載反代地址'));
		o.depends('github_proxy_preset', 'custom');
		o.placeholder = 'https://your-gh-proxy.example.com';

		o = s.taboption('general', form.Value, 'cfst_bin', _('CloudflareST 執行檔路徑'));
		o.default = '/usr/bin/cfst';

		o = s.taboption('general', form.Flag, 'httping', _('啟用 HTTPing 延遲測速（支援機房黑/白名單過濾）'),
			_('開啟後改用 HTTP 協定測速。HTTPing 與機房過濾一律走 Cloudflare 官方 0 流量端點（speed.cloudflare.com/__down?bytes=0），不會消耗自建 Worker 或下載測速源的請求額度。'));
		o.default = '0';

		o = s.taboption('general', form.ListValue, 'colo_mode', _('機房過濾模式'));
		o.depends('httping', '1');
		o.value('blacklist', _('黑名單模式（排除下方填入的機房，其餘全球機房全部允許）'));
		o.value('whitelist', _('白名單模式（僅保留下方填入的機房）'));
		o.default = 'blacklist';

		o = s.taboption('general', form.Value, 'cfcolo', _('機房代碼列表 (-cfcolo，留空不限地區)'),
			_('點擊右側「?」按鈕可開啟全球 300+ 機房表並一鍵排除不支援 AI 的地區；多個代碼以英文逗號分隔。'));
		o.depends('httping', '1');
		o.placeholder = 'HKG,MFM,DME,LED,MSQ';
		o.renderWidget = function(section_id, option_index, cfgvalue) {
			var widget = form.Value.prototype.renderWidget.apply(this, [section_id, option_index, cfgvalue]);
			var inputEl = (widget.tagName === 'INPUT') ? widget : (widget.querySelector('input') || widget);
			var helpBtn = E('button', {
				'type': 'button',
				'class': 'btn cbi-button cbi-button-neutral',
				'style': 'margin-left:6px; min-width:30px; font-weight:bold; flex:0 0 auto;',
				'title': _('檢視 Cloudflare 全球機房代碼表'),
				'click': function(ev) {
					ev.preventDefault();
					showColoModal(inputEl, m);
				}
			}, '?');
			return E('div', { 'style': 'display:flex; align-items:center; flex-wrap:nowrap;' }, [
				widget,
				helpBtn
			]);
		};

		o = s.taboption('general', form.Value, 'verify_domain', _('自訂驗證網域 / URL（過濾 403 不可用 IP）'),
			_('填入你自己的網域或 WebSocket 端點（如 https://your.domain.com/ws）。會在進入下載測速前先以真實 TLS SNI 實測，自動剔除回傳 403 的 IP。'));
		o.placeholder = 'https://your.domain.com/ws';

		o = s.taboption('general', form.Flag, 'verify_ws', _('驗證時模擬 WebSocket Upgrade 握手'),
			_('所有候選 IP 皆會在延遲篩選階段優先完成網域連通性與 WebSocket 驗證，通過後才抽取最低延遲節點進行下載測速，不需在下載後重複驗證以大幅提速。'));
		o.default = '1';

		o = s.taboption('general', form.Value, 'top_n', _('輸出優選 IP 數量'));
		o.datatype = 'range(1,200)';
		o.default = '10';

		o = s.taboption('general', form.Flag, 'auto_expand_24', _('自動展開命中 /24 子網深度優選（3 輪精篩）'),
			_('開啟後執行三輪分離管線（Pass 1 初篩 /24 子網並做 WS 預驗 → Pass 2 展開 /24 全量 254 IP 走官方端點精測 HTTPing 與機房 → Pass 3 抽取最低延遲 Top 候選下載測速）；關閉時則執行兩輪分離管線（Pass 1 直接走官方端點測延遲與 WS 驗證 → Pass 2 抽取最低延遲 Top 候選下載測速）。兩種模式皆只對最終候選 IP 發起下載請求，全面保護測速源與 Worker 額度。'));
		o.default = '1';

		o = s.taboption('general', form.Value, 'pass2_delay', _('各輪啟動前冷卻延遲 (秒，防限流)'),
			_('在進入第 2 輪全量精篩或下載測速輪次前各暫停指定秒數，建議設為 10–20 秒避免短時高頻限流（0 表示不延遲）。'));
		o.datatype = 'range(0,300)';
		o.default = '15';

		o = s.taboption('general', form.Flag, 'auto_save_24', _('自動將新發現的黃金 /24 網段加入「自訂 IP 源」'),
			_('開啟後每次掃描若有新的 /24 網段通過所有驗證，會自動去重並全部新增至「IP 源管理 → 自訂 IP 源」。'));
		o.default = '0';

		o = s.taboption('general', form.ListValue, 'output_format', _('本地與上傳清單格式'));
		o.value('ip_only', _('純 IP（每行一個）'));
		o.value('ip_comment', _('IP#節點(城市):延遲 | 速度（如 104.21.231.10#SEA(西雅圖):348ms | 27.76 MB/s）'));
		o.value('csv', _('完整 CSV（含排名/延遲/丟包/速度）'));

		o = s.taboption('general', form.Value, 'output_file', _('本地輸出檔案路徑'));
		o.default = '/etc/cfip/best_ips.txt';

		o = s.taboption('general', form.Value, 'min_latency', _('最小平均延遲下限 (ms，過濾本機代理迴環)'),
			_('設為 1 可自動過濾小於 1 ms 的本機代理迴環假延遲；設為 0 則不限制。'));
		o.datatype = 'uinteger';
		o.default = '1';

		o = s.taboption('general', form.Value, 'max_latency', _('最大平均延遲上限 (ms)'));
		o.datatype = 'uinteger';
		o.default = '250';

		o = s.taboption('general', form.Value, 'min_speed', _('最低下載速度下限 (MB/s，0 表示不限)'));
		o.datatype = 'ufloat';
		o.default = '0';

		o = s.taboption('general', form.Flag, 'filter_zero_speed', _('過濾下載失敗（0.00 MB/s / N/A）節點'),
			_('開啟後只要有有效下載測速結果，會自動排除下載速度為 0.00 MB/s 的失敗 IP。'));
		o.default = '1';

		o = s.taboption('general', form.Value, 'threads', _('延遲測速並發線程數'));
		o.datatype = 'range(1,1000)';
		o.default = '200';

		o = s.taboption('general', form.ListValue, 'speed_url_preset', _('下載測速 URL 來源（須為 Cloudflare CDN）'),
			_('僅可使用套用 Cloudflare CDN 的網址（Steam / Microsoft / Apple 不走 Cloudflare CDN 會回 403）。推薦 Parallels 或社群 200MB 源；若欲自建 Worker 請點擊右側「?」查看教學與腳本（有封鎖網域風險，請自行承擔）。'));
		o.value('https://download.parallels.com/desktop/v17/17.1.1-51537/ParallelsDesktop-17.1.1-51537.dmg', _('Parallels v17 官方 DMG (Cloudflare CDN 300MB・推薦)'));
		o.value('https://download.parallels.com/desktop/v18/18.0.1-53056/ParallelsDesktop-18.0.1-53056.dmg', _('Parallels v18 官方 DMG (Cloudflare CDN ~300MB+)'));
		o.value('https://download.parallels.com/desktop/v15/15.1.5-47309/ParallelsDesktop-15.1.5-47309.dmg', _('Parallels v15 官方 DMG (Cloudflare CDN 200MB)'));
		o.value('https://w.7rs.net/speedtest/200MiB.test', _('CloudflareST 官方收錄 Workers 測速 (w.7rs.net 200MiB)'));
		o.value('https://down2.178965.xyz/download/200MB.zip', _('CloudflareST 官方收錄 CDN 測速 (down2.178965.xyz 200MB)'));
		o.value('https://cfspeed.520131420.xyz/200mb.bin', _('CloudflareST 官方收錄 CDN 測速 (cfspeed 200MB)'));
		o.value('https://speed.cloudflare.com/__down?bytes=99999999', _('Cloudflare 官方測速 (95MB，有每日總流量配額限制)'));
		o.value('custom', _('自定義測速 URL'));
		o.default = 'https://download.parallels.com/desktop/v17/17.1.1-51537/ParallelsDesktop-17.1.1-51537.dmg';
		o.renderWidget = function(section_id, option_index, cfgvalue) {
			var widget = form.ListValue.prototype.renderWidget.apply(this, [section_id, option_index, cfgvalue]);
			var helpBtn = E('button', {
				'type': 'button',
				'class': 'btn cbi-button cbi-button-neutral',
				'style': 'margin-left:6px; min-width:30px; font-weight:bold; flex:0 0 auto;',
				'title': _('檢視自建 Cloudflare Workers 測速端點代碼與教學'),
				'click': function(ev) {
					ev.preventDefault();
					showWorkerModal();
				}
			}, '?');
			return E('div', { 'style': 'display:flex; align-items:center; flex-wrap:nowrap;' }, [
				widget,
				helpBtn
			]);
		};

		o = s.taboption('general', form.Value, 'speed_url', _('自定義下載測速 URL'));
		o.depends('speed_url_preset', 'custom');
		o.default = 'https://download.parallels.com/desktop/v17/17.1.1-51537/ParallelsDesktop-17.1.1-51537.dmg';

		o = s.taboption('general', form.Flag, 'auto_switch_speed_url', _('出現 0 MB/s 或配額滿時智慧換源重測'),
			_('建議開啟：偵測到 0.00 MB/s 或 429/403 配額限制時，自動跳過同主機網址並優先切換至不同來源（先預檢可用性再針對失敗 IP 重測，最多輪替 3 個跨源備援）。'));
		o.default = '1';

		o = s.taboption('sources', form.Flag, 'include_cf_v4', _('包含 Cloudflare 官方即時 IPv4 段'),
			_('優先從官方 https://www.cloudflare.com/ips-v4 即時抓取最新列表，離線或失敗時自動降級內建清單。'));
		o.default = '1';

		o = s.taboption('sources', form.Flag, 'include_cf_v6', _('包含 Cloudflare 官方即時 IPv6 段'),
			_('優先從官方 https://www.cloudflare.com/ips-v6 即時抓取最新列表，離線或失敗時自動降級內建清單。'));
		o.default = '0';

		o = s.taboption('sources', form.TextValue, 'custom_ips', _('自訂 IP 源（自動識別 IP / CIDR / 訂閱 URL）'),
			_('每行輸入一筆，可自由混用 IP（1.1.1.1 / 1.1.1.1:443#備註）、CIDR 網段或遠端訂閱網址（https://...），支援以 # 開頭的註解。'));
		o.rows = 10;
		o.placeholder = '104.16.0.0/13\n1.1.1.1\nhttps://example.com/cf_ips.txt';

		o = s.taboption('schedule', form.Flag, 'cron_enabled', _('啟用定時自動優選'));
		o.rmempty = false;

		o = s.taboption('schedule', form.ListValue, 'cron_preset', _('執行週期'));
		o.value('*/30 * * * *', _('每 30 分鐘一次'));
		o.value('0 * * * *', _('每 1 小時一次'));
		o.value('0 */3 * * *', _('每 3 小時一次'));
		o.value('0 */6 * * *', _('每 6 小時一次'));
		o.value('0 */12 * * *', _('每 12 小時一次'));
		o.value('0 4 * * *', _('每天凌晨 04:00'));
		o.value('custom', _('自訂 Cron 表達式'));

		o = s.taboption('schedule', form.Value, 'cron_expr', _('自訂 Cron 表達式'));
		o.depends('cron_preset', 'custom');
		o.placeholder = '0 */4 * * *';

		o = s.taboption('github', form.Flag, 'github_enabled', _('優選後自動上傳至 GitHub'));
		o.rmempty = false;

		o = s.taboption('github', form.Value, 'github_repo', _('目標倉庫 (owner/repo)'));
		o.placeholder = 'yourname/cf-best-ips';

		o = s.taboption('github', form.Value, 'github_branch', _('目標分支 (Branch)'));
		o.default = 'main';

		o = s.taboption('github', form.Value, 'github_path', _('倉庫內目標檔案路徑'));
		o.default = 'best_ips.txt';

		o = s.taboption('github', form.Value, 'github_token', _('GitHub Fine-grained PAT Token'),
			_('需具備目標倉庫 Contents Read & Write 權限；儲存在 /etc/config/cfip (0600)。'));
		o.password = true;

		o = s.taboption('github', form.Value, 'commit_message', _('Git Commit 訊息'));
		o.default = 'chore(cfip): update best Cloudflare IPs';

		o = s.taboption('github', form.Value, 'github_upload_proxy', _('自建 GitHub API 反代地址 (可選)'),
			_('僅建議填寫自建的 api.github.com 反代（如 Cloudflare Workers）。切勿將 PAT Token 傳送給第三方公開下載站。'));
		o.placeholder = 'https://your-api-proxy.example.com';

		o = s.taboption('github', form.Flag, 'skip_unchanged', _('內容無變化時略過提交'));
		o.default = '1';

		var resultsSection = E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('最新優選 IP 清單（依下載速度由高到低排序）')),
			E('table', { 'class': 'table' }, [
				E('thead', {}, [
					E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th' }, _('排名')),
						E('th', { 'class': 'th' }, _('IP 位址')),
						E('th', { 'class': 'th' }, _('平均延遲')),
						E('th', { 'class': 'th' }, _('丟包率')),
						E('th', { 'class': 'th' }, _('下載速度')),
						E('th', { 'class': 'th' }, _('節點 / 來源'))
					])
				]),
				tbody
			])
		]);

		var logSection = E('div', { 'class': 'cbi-section' }, [
			E('div', { 'style': 'display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:8px;' }, [
				E('h3', { 'style': 'margin:0;' }, _('運行日誌（超過 5MB 自動清除 / 機密 Token 已遮罩）')),
				clearLogBtn
			]),
			logBoxEl
		]);

		poll.add(function() {
			return Promise.all([
				callGetStatus(),
				callGetResults(),
				callGetLog()
			]).then(function(res) {
				applyStatusUpdate(res[0] || {}, res[1] || {}, res[2] || {});
			});
		}, 3);

		return m.render().then(function(formEl) {
			var container = E('div', { 'class': 'cbi-map' }, [
				statusSection,
				formEl,
				resultsSection,
				logSection
			]);
			window.requestAnimationFrame(function() {
				logBoxEl.scrollTop = logBoxEl.scrollHeight;
			});
			return container;
		});
	}
});
