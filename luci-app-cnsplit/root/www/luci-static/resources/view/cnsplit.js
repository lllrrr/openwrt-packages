'use strict';
'require view';
'require form';
'require fs';
'require poll';
'require ui';

const helper = '/usr/libexec/cnsplit';

function checkDomain(section, value) {
    if (!value) return true;
    const s = value.toLowerCase().replace(/\.$/, '');
    return (s.length <= 253 && /[a-z]/.test(s) && s.includes('.') &&
        s.split('.').every(x => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(x))) ||
        '请输入域名，例如 example.com。中文域名请使用 Punycode。';
}

function checkNet(section, value) {
    if (!value) return true;
    const [ip, bits = '32', ...rest] = value.split('/');
    const bytes = ip.split('.');
    if (rest.length || !/^[1-9][0-9]?$/.test(bits) || Number(bits) > 32 || bytes.length !== 4 ||
        bytes.some(x => !/^(0|[1-9][0-9]?[0-9]?)$/.test(x) || Number(x) > 255))
        return '请输入 IPv4 地址或 /1 至 /32 的网段。';
    return bytes.reduce((n, x) => n * 256 + Number(x), 0) % Math.pow(2, 32 - Number(bits)) === 0 ||
        '网段请使用网络地址，例如 192.168.8.0/24。';
}

return view.extend({
    render() {
        const m = new form.Map('cnsplit', 'IPv4 国内分流');
        const s = m.section(form.NamedSection, 'main', 'cnsplit');
        s.addremove = false;
        s.tab('basic', '基本设置');
        s.tab('dns', 'DNS 分流');
        s.tab('ips', '自定义 IPv4');
        s.tab('domains', '需要添加的域名');
        s.tab('rules', '规则更新');

        function flag(tab, key, title, desc) {
            const o = s.taboption(tab, form.Flag, key, title, desc);
            o.rmempty = false;
            return o;
        }
        flag('basic', 'enabled', '启用分流', '国内 IPv4 使用原路由，其他公网 IPv4 转给代理网关。');
        let o = s.taboption('basic', form.Value, 'network', '客户端逻辑接口');
        o.default = 'lan';
        o.datatype = 'uciname';
        o.rmempty = false;
        o = s.taboption('basic', form.Value, 'gateway', '代理网关 IPv4', '必须与主路由 LAN 在同一网段，且不能是主路由自身。');
        o.default = '192.168.1.4';
        o.datatype = 'ip4addr("nomask")';
        o.rmempty = false;
        flag('basic', 'failopen', '网关离线时回退直连', '依据邻居表判断，无法检测代理进程。开启后，海外流量也可能直连。');

        o = flag('dns', 'dns_split', '启用 DNS 分流', '只处理 LAN 客户端发往主路由的 DNS 查询，不劫持外部 DNS。国内、内网由主路由解析，国外交给代理网关的 53 端口。网关 DNS 连续两次无应答时自动回退。');
        o.default = '1';
        o = s.taboption('dns', form.ListValue, 'dns_unknown', '未收录的公网域名', '默认按国内库排除后转发公网域名。选主路由时，仅内置国外清单和自定义代理域名交给旁路由。');
        o.value('proxy', '旁路由解析（推荐）');
        o.value('direct', '主路由解析');
        o.default = 'proxy'; o.rmempty = false;
        o.depends('dns_split', '1');
        o = s.taboption('dns', form.DynamicList, 'preserve_domain', '保留原有解析的内网域名', '用于自建内网、ZeroTier 等私有域名；不改变其 IPv4 路由。已保留本地后缀、反向查询和 ts.net。');
        o.placeholder = 'office.example.com'; o.validate = checkDomain;
        o.depends('dns_split', '1');

        for (const [key, title] of [['direct', '直连'], ['proxy', '代理']]) {
            o = s.taboption('ips', form.DynamicList, key, title + '地址或网段', key === 'direct' ? '直连优先于代理。私网、组网和已有专用路由优先保留。' : '可覆盖国内地址库。');
            o.placeholder = key === 'direct' ? '8.8.8.8' : '1.2.4.0/24';
            o.validate = checkNet;
            const name = key === 'direct' ? 'direct_domain' : 'proxy_domain';
            o = s.taboption('domains', form.DynamicList, name, title + '域名', key === 'direct' ?
                '包含子域名。需要支持 nftset 的 dnsmasq-full，客户端 DNS 须经过主路由。' :
                '启用 DNS 分流时由旁路由解析。解析得到的 IPv4 走代理，共用同一 IP 的其他域名也会受影响。');
            o.placeholder = 'example.com';
            o.validate = checkDomain;
        }
        flag('rules', 'auto_update', '每日自动更新', '分流启用期间每 24 小时检查一次，更新不修改自定义列表。');
        o = s.taboption('rules', form.ListValue, 'mirror', 'IPv4 与域名库下载通道');
        o.value('github', 'GitHub');
        o.value('cdn', 'jsDelivr');
        o.rmempty = false;
        o = s.taboption('rules', form.Button, '_update', '在线检查');
        o.inputtitle = '立即更新';
        o.inputstyle = 'apply';
        o.onclick = () => fs.exec(helper, ['update']).then(r => {
            if (r.code) throw new Error(r.stderr || '更新请求失败');
            ui.addNotification(null, E('p', {}, '已提交更新请求，结果将显示在运行状态中。'), 'info');
        }).catch(err => ui.addNotification(null, E('p', {}, err.message), 'error'));

        const state = E('div', { 'style': 'white-space:pre-line;overflow-wrap:anywhere;line-height:1.8', 'role': 'status' }, '正在读取状态…');
        const refresh = () => fs.exec(helper, ['status']).then(r => {
            state.textContent = r.stdout || '服务状态不可用';
        }).catch(() => { state.textContent = '无法读取状态，请检查服务与 RPC 权限。'; });
        poll.add(refresh, 5);
        return Promise.all([m.render(), refresh()]).then(([node]) => {
            const section = node.querySelector('.cbi-section');
            const box = E('div', { 'class': 'cbi-section' }, [E('h3', {}, '运行状态'), state]);
            if (section) section.parentNode.insertBefore(box, section);
            else node.appendChild(box);
            return node;
        });
    }
});
